# -*- coding: utf-8 -*-
"""AstrBot 插件兼容宿主（ChromeHeart puzzle）
用法: python host.py <plugin_dir> --port N
在进程内构建 astrbot.api 垫片，加载插件的 main.py，并通过本地 HTTP 暴露：
  GET  /info            → 元数据 + 配置 schema/值 + 工具/指令/钩子清单
  POST /config          {k:v,...} → 更新并持久化配置
  POST /tool/<name>     {args, scope} → 调用 llm_tool，返回 {ok,result}
  POST /cmd/<name>      {args, scope} → 调用 command，返回 {ok,result}
  POST /hook/llm_request {scope}      → on_llm_request，返回 {ok,extra_parts}
  ANY  /web/<route>                 → context.register_web_api 注册的路由
零第三方依赖（metadata.yaml 用内置极简解析）。"""
import sys, os, json, types, asyncio, inspect, threading, argparse, traceback, importlib.util, tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import logging

# ============ 启动参数 ============
ap = argparse.ArgumentParser()
ap.add_argument("plugin_dir")
ap.add_argument("--port", type=int, required=True)
args = ap.parse_args()
PLUGIN_DIR = os.path.abspath(args.plugin_dir)
PORT = args.port
sys.path.insert(0, PLUGIN_DIR)

# ============ 极简 metadata.yaml 解析（顶层 key: value） ============
def tiny_yaml(path):
    out = {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            for line in f:
                if line[:1] in (" ", "\t", "#", "") or ":" not in line:
                    continue
                k, v = line.split(":", 1)
                out[k.strip()] = v.strip().strip('"').strip("'")
    except Exception:
        pass
    return out

META = tiny_yaml(os.path.join(PLUGIN_DIR, "metadata.yaml"))
PLUGIN_ID = META.get("name") or os.path.basename(PLUGIN_DIR)

# ============ 日志（同时写 stderr 与临时文件，便于排查宿主异常）============
_log_file = os.path.join(tempfile.gettempdir(), "ch_pyhost_%s_%d.log" % (PLUGIN_ID, PORT))
logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s",
                    handlers=[logging.StreamHandler(sys.stderr),
                              logging.FileHandler(_log_file, mode="a", encoding="utf-8")])
logger = logging.getLogger("astrbot")

# ============ 垫片核心类 ============
class TextPart:
    def __init__(self, text="", **kw):
        self.text = text
        self.type = "text"

class AstrBotConfig(dict):
    """dict 子类：.schema 保留 _conf_schema.json，save_config 持久化到 data/ch_config.json"""
    def __init__(self, config=None, schema=None):
        super().__init__(config or {})
        self.schema = schema or {}

    def save_config(self):
        try:
            d = os.path.join(PLUGIN_DIR, "data")
            os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, "ch_config.json"), "w", encoding="utf-8") as f:
                json.dump(dict(self), f, ensure_ascii=False, indent=2)
        except Exception:
            logger.exception("save_config failed")

    def check_config_integrity(self):
        pass

class AstrMessageEvent:
    """最小事件对象：unified_msg_origin 充当会话作用域"""
    def __init__(self, message_str="", unified_msg_origin="", sender_id="user", sender_name="user"):
        self.message_str = message_str
        self.unified_msg_origin = unified_msg_origin
        self.message_chain = []
        self.sender = {"id": sender_id, "nickname": sender_name}
        self.self_id = "chromeheart"
        self.results = []
        self._stopped = False

    def plain_result(self, text=""):
        return MessageChain([{"type": "plain", "text": str(text)}])

    def chain_result(self, chain):
        return MessageChain(chain)

    async def send(self, mc):
        self.results.append(mc)
        return mc

    def stop_event(self):
        self._stopped = True

    def is_stopped(self):
        return self._stopped

    def get_self_id(self):
        return self.self_id

    def get_sender_id(self):
        return self.sender["id"]

    def get_sender_name(self):
        return self.sender["nickname"]

    def get_platform_name(self):
        return "webchat"

class MessageChain(list):
    def __init__(self, chain=None):
        super().__init__(chain or [])
        self.chain = chain or []

    @property
    def text(self):
        return "".join(seg.get("text", "") if isinstance(seg, dict) else getattr(seg, "text", "")
                       for seg in self.chain if (isinstance(seg, dict) and seg.get("type") == "plain")
                       or isinstance(seg, Plain))

class Plain:
    def __init__(self, text=""):
        self.text = str(text)

class Image:
    def __init__(self, url="", file="", **kw):
        self.url = url or file
        self.file = file or url

class At:
    def __init__(self, qq="", name=""):
        self.qq = qq
        self.name = name

class MessageEventResult:
    def __init__(self):
        self.chain = []

    def message(self, seg):
        self.chain.append(seg)
        return self

class ProviderRequest:
    def __init__(self):
        self.system_prompt = ""
        self.prompt = ""
        self.contexts = []
        self.messages = []
        self.image_urls = []
        self.func_tool = None
        self.extra_user_content_parts = []

# ---- Provider 桥：前端把 provider 簇映射进来，text_chat 走 OpenAI 兼容接口 ----
import urllib.request

class _LLMResp:
    def __init__(self, text):
        self.completion_text = text
        self.result_chain = []

# ---- provider 标识映射：ChromeHeart 簇 id → AstrBot 风格 id（<格式>_<簇名>）----
_AB_PREFIXES = ("openai_", "anthropic_", "gemini_", "google_", "azure_", "ollama_",
                "deepseek_", "siliconflow_", "modelscope_", "openrouter_")

def _ab_type(fmt):
    f = str(fmt or "").lower()
    if "anthropic" in f or "claude" in f:
        return "anthropic"
    if "gemini" in f or "google" in f:
        return "gemini"
    if "ollama" in f:
        return "ollama"
    return "openai"

def _strip_ab_prefix(pid):
    p = str(pid or "").strip()
    low = p.lower()
    for pre in _AB_PREFIXES:
        if low.startswith(pre):
            return p[len(pre):]
    return p

class ProviderStub:
    def __init__(self, cfg):
        cfg = dict(cfg or {})
        ch_id = str(cfg.get("ch_id") or cfg.get("id") or "").strip()
        name = str(cfg.get("name") or ch_id).strip()
        ab_id = str(cfg.get("ab_id") or "").strip()
        if not ab_id:
            t = _ab_type(cfg.get("format") or cfg.get("fmt"))
            ab_id = name if name.lower().startswith(t + "_") else "%s_%s" % (t, name)
        cfg["ch_id"] = ch_id          # ChromeHeart 会话/簇原始 id
        cfg["id"] = ab_id             # AstrBot 兼容 id（插件配置里保存的就是这个）
        cfg["name"] = name
        self.provider_config = cfg

    async def text_chat(self, prompt="", system_prompt="", context=None, image_urls=None, **kw):
        cfg = self.provider_config
        base = str(cfg.get("base_url", "") or "").strip().rstrip("/")
        key = str(cfg.get("api_key", "") or "").strip()
        model = str(cfg.get("model", "") or "").strip()
        if not base or not model:
            raise RuntimeError("provider 缺少 baseUrl 或模型（前端映射不完整）")
        msgs = []
        if system_prompt:
            msgs.append({"role": "system", "content": system_prompt})
        msgs.append({"role": "user", "content": prompt})
        body = {"model": model, "messages": msgs}
        if cfg.get("temperature") not in (None, ""):
            body["temperature"] = cfg.get("temperature")
        req = urllib.request.Request(
            base + "/chat/completions",
            data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json", "Authorization": "Bearer " + key},
            method="POST")

        def _do():
            with urllib.request.urlopen(req, timeout=180) as r:
                j = json.loads(r.read().decode("utf-8"))
            return j["choices"][0]["message"]["content"]

        text = await asyncio.to_thread(_do)
        return _LLMResp(text)

_providers = []   # [ProviderStub]

class Context:
    def __init__(self):
        self.web_routes = {}

    def register_web_api(self, route, handler, methods=None, desc=""):
        self.web_routes[route] = {"handler": handler, "methods": methods or ["GET"], "desc": desc}

    def get_all_providers(self):
        return list(_providers)

    def get_provider_by_id(self, pid):
        pid = str(pid or "").strip()
        if not pid:
            return None
        # 1) 精确匹配 AstrBot 兼容 id / ChromeHeart 簇 id
        for p in _providers:
            cfg = p.provider_config
            if pid in (str(cfg.get("id", "")), str(cfg.get("ch_id", ""))):
                return p
        # 2) 宽容匹配：去掉 openai_/anthropic_ 等前缀后比对簇名、模型
        bare = _strip_ab_prefix(pid).strip()
        loose = []
        for p in _providers:
            cfg = p.provider_config
            name = str(cfg.get("name", "")).strip()
            model = str(cfg.get("model", "")).strip()
            if bare and bare in (name, str(cfg.get("id", "")), str(cfg.get("ch_id", ""))):
                return p
            if name and (bare.startswith(name + "/") or bare.startswith(name + ":") or bare.startswith(name + "|")):
                loose.append(p)
                continue
            if model and (model == bare or bare.endswith("/" + model) or model in bare):
                loose.append(p)
                continue
            if len(name) >= 2 and (name in bare or bare in name):
                loose.append(p)
        return loose[0] if loose else None

    def get_using_provider(self):
        for p in _providers:
            if p.provider_config.get("enable", False):
                return p
        return _providers[0] if _providers else None

# ---- ChromeHeart 会话注册表：id → 标题，用于把记忆 scope 显示成真实会话名 ----
_registry = []
_registry_lk = threading.Lock()

def _set_registry(items):
    global _registry
    out, seen = [], set()
    for it in (items or []):
        if not isinstance(it, dict):
            continue
        cid = str(it.get("id") or it.get("scope") or "").strip()
        if not cid or cid in seen:
            continue
        seen.add(cid)
        try:
            seq = int(it.get("seq") or 0)
        except Exception:
            seq = 0
        out.append({"id": cid, "title": str(it.get("title") or it.get("name") or "").strip(), "seq": seq})
    with _registry_lk:
        _registry = out
    return len(out)

def _legacy_label(scope):
    """AstrBot 旧 scope（平台:类型:ID）给个可读别名，便于人工绑定到 ChromeHeart 会话"""
    s = str(scope or "").strip()
    if not s:
        return ""
    if ":" in s:
        parts = s.split(":")
        tail = parts[-1]
        if len(tail) > 18:
            tail = tail[:10] + "…"
        return "AstrBot · %s · %s" % (parts[0], tail)
    if s.startswith("chromeheart"):
        return "旧版 · " + s
    return ""

def _merge_sessions(payload):
    """把 ChromeHeart 现有会话并入插件会话列表：有记忆的保留，没记忆的也能选/能绑定"""
    if not isinstance(payload, dict):
        return payload
    listed = payload.get("sessions")
    if not isinstance(listed, list):
        return payload
    with _registry_lk:
        reg = list(_registry)
    if not reg:
        return payload
    by_scope = {}
    for it in listed:
        if isinstance(it, dict) and it.get("scope"):
            by_scope[str(it["scope"])] = dict(it)
    merged, seen = [], set()
    for r in reg:
        cid = r["id"]
        ent = by_scope.get(cid) or {"scope": cid, "alias": ""}
        if r.get("title"):
            ent["alias"] = r["title"]
        ent["ch"] = True
        ent["seq"] = r.get("seq") or 0
        merged.append(ent)
        seen.add(cid)
    for it in listed:
        if not isinstance(it, dict):
            continue
        sid = str(it.get("scope") or "")
        if not sid or sid in seen:
            continue
        ent = dict(it)
        if not str(ent.get("alias") or "").strip():
            ent["alias"] = _legacy_label(sid)
        merged.append(ent)
        seen.add(sid)
    payload["sessions"] = merged
    return payload

def _fix_ai_settings(payload):
    """插件里存的旧 AstrBot provider id 若能在当前簇里对上，回写为当前 id，避免页面误判“不在列表”"""
    if not isinstance(payload, dict):
        return payload
    pid = str(payload.get("provider_id") or "").strip()
    if not pid:
        return payload
    if pid in {str(p.provider_config.get("id", "")) for p in _providers}:
        return payload
    p = context.get_provider_by_id(pid)
    if p is None:
        return payload
    out = dict(payload)
    out["provider_id"] = str(p.provider_config.get("id", ""))
    out["provider_alias"] = pid
    return out

class Star:
    def __init__(self, context):
        self.context = context

    async def terminate(self):
        pass

def register(*args, **kwargs):
    """兼容 AstrBot 不同版本的 @register(...) 参数个数（含 repo 等额外参数）"""
    name = kwargs.get("name") or (args[0] if len(args) > 0 else "")
    author = kwargs.get("author") or (args[1] if len(args) > 1 else "")
    desc = kwargs.get("desc") or (args[2] if len(args) > 2 else "")
    version = kwargs.get("version") or (args[3] if len(args) > 3 else "")

    def deco(cls):
        cls._ab_meta = {"name": name, "author": author, "desc": desc, "version": version}
        return cls
    return deco

# ---- filter：记录 llm_tool / command / 钩子 ----
def _parse_doc_args(doc):
    """从 docstring 的 Args: 段解析 name(type): desc → JSON schema properties"""
    props, req = {}, []
    if not doc:
        return props, req
    in_args = False
    for line in doc.splitlines():
        s = line.strip()
        if s.lower() == "args:":
            in_args = True
            continue
        if not in_args:
            continue
        if not s:
            continue
        if s.startswith("Returns") or s.startswith("Raises") or s.startswith("Examples"):
            break
        if "(" in s and ":" in s:
            head, desc = s.split(":", 1)
            name, typ = head.split("(", 1)
            typ = typ.rstrip(")").strip().lower()
            name = name.strip()
            if typ in ("number", "float", "int", "integer"):
                jt = "number"
            elif typ in ("bool", "boolean"):
                jt = "boolean"
            elif typ in ("array", "list"):
                jt = "string"  # 简化：以逗号分隔字符串传递
            else:
                jt = "string"
            props[name] = {"type": jt, "description": desc.strip()}
    return props, req

class Filter:
    def __init__(self):
        self.llm_tools = {}   # name → {"fn": fn, "parameters": {...}}
        self.commands = {}    # name → {"fn": fn, "alias": []}
        self.hooks = {"llm_request": [], "llm_response": []}

    def llm_tool(self, name=None):
        def deco(fn):
            props, req = _parse_doc_args(fn.__doc__)
            self.llm_tools[name or fn.__name__] = {"fn": fn, "parameters": {"type": "object", "properties": props, "required": req}}
            return fn
        return deco

    def command(self, name, alias=None):
        def deco(fn):
            self.commands[name] = {"fn": fn, "alias": list(alias or [])}
            return fn
        return deco

    def on_llm_request(self, *a, **kw):
        def deco(fn):
            self.hooks["llm_request"].append(fn)
            return fn
        return deco

    def on_llm_response(self, *a, **kw):
        def deco(fn):
            self.hooks["llm_response"].append(fn)
            return fn
        return deco

    def __getattr__(self, item):
        # 未实现的其他装饰器：透传（不注册任何行为）
        def deco(*a, **kw):
            if len(a) == 1 and callable(a[0]) and not kw:
                return a[0]
            def d2(fn):
                return fn
            return d2
        return deco

filter_obj = Filter()

# ---- quart 风格 request（threading.local 支持并发）----
_req_local = threading.local()

class _QuartRequest:
    """兼容 Quart/Flask 常用接口：json()/get_json()/body()/args/query"""

    async def json(self, default=None, **kw):
        b = _req_local.body
        if isinstance(b, dict):
            return b
        return default if default is not None else {}

    async def get_json(self, silent=False):
        b = _req_local.body
        return b if isinstance(b, dict) else {}

    async def body(self):
        b = _req_local.body
        return json.dumps(b if isinstance(b, dict) else {}, ensure_ascii=False).encode("utf-8")

    @property
    def args(self):
        return _req_local.query or {}

    @property
    def query(self):
        # 插件普遍写 request.query.get("scope", "")，必须提供同名属性
        return _req_local.query or {}

    async def get_data(self):
        return await self.body()

quart_request = _QuartRequest()

# ============ 构建 astrbot 模块树 ============
def _mod(name, **attrs):
    m = types.ModuleType(name)
    for k, v in attrs.items():
        setattr(m, k, v)
    sys.modules[name] = m
    return m

pkg_ab = _mod("astrbot")
pkg_api = _mod("astrbot.api")
pkg_core = _mod("astrbot.core")
_mod("astrbot.api.event", filter=filter_obj, AstrMessageEvent=AstrMessageEvent, MessageChain=MessageChain, AstrBotConfig=AstrBotConfig, MessageEventResult=MessageEventResult)
_mod("astrbot.api.message_components", Plain=Plain, Image=Image, At=At)
_mod("astrbot.api.provider", ProviderRequest=ProviderRequest)
_mod("astrbot.api.star", Context=Context, Star=Star, register=register)
_mod("astrbot.api.web", request=quart_request)
_mod("astrbot.core.config", AstrBotConfig=AstrBotConfig)
_mod("astrbot.core.agent", message=types.ModuleType("astrbot.core.agent.message"))
_mod("astrbot.core.agent.message", TextPart=TextPart)
pkg_api.logger = logger
pkg_api.AstrBotConfig = AstrBotConfig
pkg_ab.api = pkg_api
pkg_ab.core = pkg_core
_mod("quart", request=quart_request)

# ============ 加载插件 ============
context = Context()
_boot = {"providers": [], "config": None}   # /bootstrap 下发（provider 簇 + 已保存配置）
_boot_done = threading.Event()

def _load_config():
    schema = {}
    try:
        with open(os.path.join(PLUGIN_DIR, "_conf_schema.json"), "r", encoding="utf-8") as f:
            schema = json.load(f)
    except Exception:
        pass
    saved = {}
    try:
        with open(os.path.join(PLUGIN_DIR, "data", "ch_config.json"), "r", encoding="utf-8") as f:
            saved = json.load(f)
    except Exception:
        pass
    # 默认值兜底
    vals = {}
    for k, fdef in (schema or {}).items():
        if isinstance(fdef, dict) and "default" in fdef:
            vals[k] = fdef["default"]
    vals.update(saved)
    return AstrBotConfig(vals, schema)

config = _load_config()

plugin = None
plugin_tools = []
plugin_commands = []
hooks_llm_req = []
hooks_llm_resp = []

def _load_plugin():
    """bootstrap 之后加载插件：保证 provider / config 在 __init__ 前就位（通用适配）"""
    global plugin, plugin_tools, plugin_commands, hooks_llm_req, hooks_llm_resp
    try:
        spec = importlib.util.spec_from_file_location(
            "abplugin_main", os.path.join(PLUGIN_DIR, "main.py"),
            submodule_search_locations=[PLUGIN_DIR])
        mod = importlib.util.module_from_spec(spec)
        sys.modules["abplugin_main"] = mod
        spec.loader.exec_module(mod)
        cls = None
        for obj in vars(mod).values():
            if inspect.isclass(obj) and hasattr(obj, "_ab_meta"):
                cls = obj
                break
        if not cls:
            raise RuntimeError("未找到 @register 注册的插件类")
        plugin = cls(context, config)
        logger.info("插件已加载: %s v%s" % (PLUGIN_ID, META.get("version", "?")))
    except Exception:
        logger.exception("插件加载失败")
        traceback.print_exc()
        sys.exit(1)

    # 收集插件能力（装饰器注册在函数上 → 实例化后换绑定为方法）
    for _name in list(filter_obj.llm_tools.keys()):
        filter_obj.llm_tools[_name]["fn"] = getattr(plugin, filter_obj.llm_tools[_name]["fn"].__name__)
    for _name in list(filter_obj.commands.keys()):
        filter_obj.commands[_name]["fn"] = getattr(plugin, filter_obj.commands[_name]["fn"].__name__)
    hooks_llm_req = [getattr(plugin, f.__name__) for f in filter_obj.hooks["llm_request"]]
    hooks_llm_resp = [getattr(plugin, f.__name__) for f in filter_obj.hooks["llm_response"]]
    for name, t in filter_obj.llm_tools.items():
        doc = (t["fn"].__doc__ or "").split("Args:")[0].strip()
        plugin_tools.append({"name": name, "desc": doc, "parameters": t["parameters"]})
    for name, c in filter_obj.commands.items():
        doc = (c["fn"].__doc__ or "").strip().split("\n")[0]
        plugin_commands.append({"name": name, "alias": c["alias"], "desc": doc})

# ============ 调度 ============
def _mk_event(scope):
    return AstrMessageEvent(unified_msg_origin=str(scope or "chromeheart:default"))

def _loop_run(coro):
    return asyncio.run(coro)

async def _call_tool(name, aargs, scope):
    fn = filter_obj.llm_tools[name]["fn"]
    ev = _mk_event(scope)
    r = fn(ev, **(aargs or {}))
    if inspect.isawaitable(r):
        r = await r
    return r if isinstance(r, str) else json.dumps(r, ensure_ascii=False, default=str) if r is not None else "（无返回）"

async def _call_cmd(name, aargs, scope):
    fn = filter_obj.commands[name]["fn"]
    ev = _mk_event(scope)
    ev.message_str = str(aargs or "")
    out = []
    r = fn(ev)   # 绑定方法；带参指令由插件从默认值/event.message_str 自行解析
    if inspect.isasyncgen(r):
        async for chunk in r:
            out.append(chunk.text if isinstance(chunk, MessageChain) else str(chunk))
    elif inspect.isawaitable(r):
        v = await r
        out.append(str(v or ""))
    elif r:
        out.append(str(r))
    return "\n".join(x for x in out if x) or "（无输出）"

async def _call_hook_llm_request(scope):
    ev = _mk_event(scope)
    pr = ProviderRequest()
    for fn in hooks_llm_req:
        r = fn(ev, pr)
        if inspect.isawaitable(r):
            await r
    return [getattr(p, "text", str(p)) for p in pr.extra_user_content_parts]

async def _call_hook_llm_response(scope, reply):
    ev = _mk_event(scope)
    for fn in hooks_llm_resp:
        try:
            r = fn(ev, reply)
            if inspect.isawaitable(r):
                await r
        except Exception:
            logger.exception("on_llm_response hook failed")

# ============ HTTP 服务 ============
def _json_body(r):
    ln = int(r.headers.get("Content-Length") or 0)
    raw = r.rfile.read(ln) if ln else b"{}"
    try:
        b = json.loads(raw.decode("utf-8") or "{}")
    except Exception:
        b = {}
    _req_local.body = b
    return b

def _unwrap(obj):
    """插件路由可能 return (payload, status_code)"""
    if isinstance(obj, tuple) and len(obj) == 2 and isinstance(obj[1], int):
        return obj[0], obj[1]
    return obj, 200

def _send(res, obj, code=200):
    # 兼容插件里 `return {"error": ...}, 400` 的元组返回
    if isinstance(obj, tuple) and len(obj) == 2 and isinstance(obj[1], int):
        obj, code = obj[0], obj[1]
    data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    res.send_response(code)
    res.send_header("Access-Control-Allow-Origin", "*")
    res.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    res.send_header("Access-Control-Allow-Headers", "Content-Type")
    res.send_header("Content-Type", "application/json; charset=utf-8")
    res.send_header("Content-Length", str(len(data)))
    res.end_headers()
    res.wfile.write(data)

# ============ 可视页面（pages/*/index.html + register_web_api 代理）============
def _page_html(theme=""):
    import glob as _glob
    cands = _glob.glob(os.path.join(PLUGIN_DIR, "pages", "*", "index.html"))
    if not cands:
        return "<h3 style='font-family:sans-serif'>该插件未提供可视页面</h3>"
    with open(cands[0], "r", encoding="utf-8") as f:
        html = f.read()
    # ChromeHeart 主题跟随：?theme=dark|light，未指定时跟随系统
    theme = "dark" if str(theme).lower() == "dark" else ("light" if str(theme).lower() == "light" else "")
    theme_js = ("<script>(function(){var t='" + theme + "';if(t!=='dark'&&t!=='light'){"
                "t=(window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches)?'dark':'light';}"
                "document.documentElement.className=t;})();</script>")
    bridge = ("<script>window.AstrBotPluginPage={"
              "ready(){return Promise.resolve();},"
              "async _req(url,opt){const r=await fetch(url,opt);const t=await r.text();let j=null;"
              "try{j=JSON.parse(t);}catch(e){throw new Error('接口返回非 JSON（HTTP '+r.status+'）');}"
              "if(j&&j.status==='failed')throw new Error(j.message||'请求失败');"
              "if(!r.ok)throw new Error((j&&(j.message||j.error))||('HTTP '+r.status));"
              "return (j&&j.status==='ok')?j.data:j;},"
              "async apiGet(p,params){const q=params?'?'+new URLSearchParams(params):'';"
              "return this._req('/api/'+p+q);},"
              "async apiPost(p,d){return this._req('/api/'+p,"
              "{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(d||{})});}"
              "};</script>")
    low = html.lower()
    inject = theme_js + bridge
    if "<head>" in low:
        i = low.index("<head>") + len("<head>")
        html = html[:i] + inject + html[i:]
    else:
        html = inject + html
    return html

class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *a):
        pass

    def _serve_html(self, html):
        data = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        res = self
        res.send_response(204)
        res.send_header("Access-Control-Allow-Origin", "*")
        res.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        res.send_header("Access-Control-Allow-Headers", "Content-Type")
        res.send_header("Content-Length", "0")
        res.end_headers()

    def do_GET(self):
        path = self.path.split("?")[0]
        try:
            if path == "/info":
                if plugin is None:
                    _send(self, {"ok": 0, "loading": True})
                    return
                _send(self, {
                    "ok": 1, "id": PLUGIN_ID, "name": META.get("display_name") or META.get("name", PLUGIN_ID),
                    "desc": META.get("desc", ""), "version": META.get("version", ""),
                    "schema": config.schema, "config": dict(config),
                    "tools": plugin_tools, "commands": plugin_commands,
                    "hooks": (["llm_request"] if hooks_llm_req else []) + (["llm_response"] if hooks_llm_resp else []),
                    "has_page": bool(__import__("glob").glob(os.path.join(PLUGIN_DIR, "pages", "*", "index.html"))),
                    "webroutes": list(context.web_routes.keys()),
                })
                return
            # web 路由：/web/astrbot_plugin_memory/api/list → /astrbot_plugin_memory/api/list
            if path.startswith("/web/"):
                from urllib.parse import urlparse as _up, parse_qs as _pq
                route = path[len("/web"):]
                ent = context.web_routes.get(route)
                if not ent:
                    _send(self, {"ok": 0, "error": "route not found"}, 404)
                    return
                _json_body(self)
                _req_local.query = {k: v[0] for k, v in _pq(_up(self.path).query).items()}
                out, code = _unwrap(_loop_run(ent["handler"]()))
                _send(self, out if out is not None else {"ok": 1}, code)
                return
            # 可视页面（iframe 用）：注入 AstrBotPluginPage 桥
            if path == "/page":
                from urllib.parse import urlparse as _up2, parse_qs as _pq2
                self._serve_html(_page_html((_pq2(_up2(self.path).query).get("theme") or [""])[0]))
                return
            # 插件 web 路由代理：/api/<plugin route> → register_web_api handler
            if path.startswith("/api/"):
                from urllib.parse import urlparse, parse_qs
                route2 = "/" + PLUGIN_ID + "/" + path[len("/api/"):]
                ent2 = context.web_routes.get(route2)
                if not ent2:
                    _send(self, {"status": "failed", "message": "route not found"}, 404)
                    return
                _req_local.query = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}
                _req_local.body = {}
                out2, code2 = _unwrap(_loop_run(ent2["handler"]()))
                # 注入 ChromeHeart 会话注册表 / 修正旧 AstrBot provider id
                if route2.endswith("/api/sessions"):
                    out2 = _merge_sessions(out2)
                elif route2.endswith("/api/ai_settings"):
                    out2 = _fix_ai_settings(out2)
                if code2 >= 400 or (isinstance(out2, dict) and out2.get("error")):
                    msg = out2.get("error") if isinstance(out2, dict) else "请求失败"
                    _send(self, {"status": "failed", "message": msg or "请求失败"},
                          code2 if code2 >= 400 else 400)
                    return
                _send(self, {"status": "ok", "data": out2 if out2 is not None else {}})
                return
            _send(self, {"ok": 0, "error": "not found"}, 404)
        except Exception as e:
            logger.exception("GET failed")
            _send(self, {"ok": 0, "error": str(e)}, 500)

    def do_POST(self):
        path = self.path.split("?")[0]
        try:
            body = _json_body(self)
            _req_local.query = {}
            scope = body.get("scope", "")
            if path == "/config":
                config.update(body.get("values") or {})
                config.save_config()
                _send(self, {"ok": 1})
                return
            if path == "/sessions":
                # ChromeHeart 会话注册表（id + 标题），用于会话记忆绑定与显示名
                n = _set_registry(body.get("sessions") or [])
                _send(self, {"ok": 1, "count": n})
                return
            if path == "/bootstrap":
                # 通用启动引导：provider 簇 + 会话注册表 + 已保存配置，先于插件 __init__ 就位
                _boot["providers"] = body.get("providers") or []
                _boot["config"] = body.get("config") or None
                _set_registry(body.get("sessions") or [])
                _boot_done.set()
                _send(self, {"ok": 1})
                return
            if path == "/providers":
                global _providers
                _providers = [ProviderStub(c) for c in (body.get("providers") or [])]
                _send(self, {"ok": 1, "count": len(_providers)})
                return
            if plugin is None and path != "/config":
                _send(self, {"ok": 0, "error": "插件尚未加载完成"}, 503)
                return
            # 插件 web 路由 POST 代理：/api/<route> → register_web_api handler（与 GET 对齐）
            if path.startswith("/api/"):
                route3 = "/" + PLUGIN_ID + "/" + path[len("/api/"):]
                ent3 = context.web_routes.get(route3)
                if not ent3:
                    _send(self, {"status": "failed", "message": "route not found"}, 404)
                    return
                out3, code3 = _unwrap(_loop_run(ent3["handler"]()))
                if code3 >= 400 or (isinstance(out3, dict) and out3.get("error")):
                    msg = out3.get("error") if isinstance(out3, dict) else "请求失败"
                    _send(self, {"status": "failed", "message": msg or "请求失败"},
                          code3 if code3 >= 400 else 400)
                    return
                _send(self, {"status": "ok", "data": out3 if out3 is not None else {}})
                return
            if path.startswith("/tool/"):
                name = path[len("/tool/"):]
                if name not in filter_obj.llm_tools:
                    _send(self, {"ok": 0, "error": "tool not found"}, 404)
                    return
                out = _loop_run(_call_tool(name, body.get("args") or {}, scope))
                _send(self, {"ok": 1, "result": out})
                return
            if path.startswith("/cmd/"):
                name = path[len("/cmd/"):]
                if name not in filter_obj.commands:
                    _send(self, {"ok": 0, "error": "command not found"}, 404)
                    return
                out = _loop_run(_call_cmd(name, body.get("args") or "", scope))
                _send(self, {"ok": 1, "result": out})
                return
            if path == "/hook/llm_request":
                parts = _loop_run(_call_hook_llm_request(scope))
                _send(self, {"ok": 1, "extra_parts": parts})
                return
            if path == "/hook/llm_response":
                _loop_run(_call_hook_llm_response(scope, body.get("reply", "")))
                _send(self, {"ok": 1})
                return
            _send(self, {"ok": 0, "error": "not found"}, 404)
        except Exception as e:
            logger.exception("POST failed")
            _send(self, {"ok": 0, "error": str(e)}, 500)

if __name__ == "__main__":
    import time
    # 先起 HTTP 等 bootstrap（provider/配置来自前端），再加载插件，最后常驻
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    logger.info("pyhost[%s] HTTP ready, waiting bootstrap on 127.0.0.1:%d" % (PLUGIN_ID, PORT))
    _boot_done.wait(timeout=20)
    for _c in _boot["providers"]:
        _providers.append(ProviderStub(_c))
    if _boot["config"]:
        config.update(_boot["config"])
        config.save_config()
    _load_plugin()
    logger.info("pyhost[%s] ready (%d providers) on 127.0.0.1:%d" % (PLUGIN_ID, len(_providers), PORT))
    while True:
        time.sleep(3600)
