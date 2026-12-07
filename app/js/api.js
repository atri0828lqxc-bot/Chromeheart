/* ===== API 层：LLM 调用 / 插件市场 / AstrBot 连接 ===== */
const API = {

  /* 簇内多 Key 轮换：每个 provider 记住上次用到的 Key，请求间轮转分摊限流 */
  _rr: {},
  _badKeys: {},     // Key → { until, status }：上游明确报错的 Key 先冷处理，别再被轮回去
  _keysOf(provider) {
    return provider && provider.keys && provider.keys.length
      ? provider.keys : (provider && provider.apiKey ? [provider.apiKey] : []);
  },
  /* 判定「这张 Key 本身不能用」：换一张大概率能过；超时/网络错误不算 */
  _keyErrorStatus(status) { return status === 401 || status === 402 || status === 403 || status === 429; },
  /* 建议问题（follow-up questions）：OpenAI 协议里没有这个字段，各家只能自己加。
     Vertex/Discovery Engine 叫 suggestedQueries，Gemini 原生叫 suggestedQueries，
     老约定叫 suggested_questions / suggestedQuestions。位置也不固定：顶层、message、
     delta、candidates[0]、甚至包一层 result/data。这里按「已知路径 + 两层兜底」捞。 */
  _suckSuggest(j, out) {
    if (!j || typeof j !== 'object') return;
    const names = ['suggestedQueries', 'suggested_queries', 'suggestedQuestions', 'suggested_questions', 'followupQuestions', 'follow_up_questions'];
    const eat = (v) => {
      if (!Array.isArray(v)) return;
      for (const x of v) {
        const s = typeof x === 'string' ? x : (x && (x.query || x.text || x.question || x.title));
        if (typeof s === 'string' && s.trim() && out.indexOf(s.trim()) < 0) out.push(s.trim());
      }
    };
    const scan = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 2) return;
      for (const n of names) if (o[n]) eat(o[n]);
      /* 已知的几个嵌套位置 */
      const list = [o.message, o.delta, o.result, o.data, o.response,
        (o.choices && o.choices[0]), (o.candidates && o.candidates[0])];
      for (const v of list) if (v && typeof v === 'object') scan(v, depth + 1);
    };
    scan(j, 0);
  },
  _keyOk(k) {
    const b = this._badKeys[k];
    if (!b) return true;
    if (b.until <= Date.now()) { delete this._badKeys[k]; return true; }
    return false;
  },
  _markBadKey(k, status, detail) {
    if (!k) return;
    /* 429 分两种：限流等一分钟就好；「余额不足」是账号级问题，跟 401/402/403 一样压久一点 */
    const poor = /insufficient|balance|quota|欠费|余额/i.test(String(detail || ''));
    const ttl = poor ? 1800000 : (status === 429 ? 60000 : 600000);
    this._badKeys[k] = { until: Date.now() + ttl, status };
  },
  _pickKey(provider) {
    const keys = this._keysOf(provider);
    if (!keys.length) return '';
    const n = keys.length;
    const prev = this._rr[provider.id];
    const from = prev == null ? 0 : (prev + 1) % n;
    for (let i = 0; i < n; i++) {
      const idx = (from + i) % n;
      if (this._keyOk(keys[idx])) { this._rr[provider.id] = idx; return keys[idx]; }
    }
    /* 全被标坏：清空标记重来（可能已恢复额度 / 换过 Key） */
    for (const k of keys) delete this._badKeys[k];
    this._rr[provider.id] = 0;
    return keys[0];
  },

  /**
   * OpenAI 兼容流式对话。
   * @param {object} provider {baseUrl, apiKey, model, temperature, maxTokens}
   * @param {Array} messages [{role, content}]
   * @param {object} opts {model, temperature, maxTokens, signal}
   * @param {Function} onDelta ({content?, reasoning?})
   * @returns {Promise<{content, reasoning, usage}>}
   */
  /* 簇的协议格式：存的是 fmt，运行时可能有 format，两处都要认。
     以前这里只看 provider.format，而 app 存的是 fmt，于是原生通道永远走不到，
     全部静默退回 OpenAI 兼容层——右键菜单显示成 open 就是这个原因。 */
  _fmtOf(provider) {
    if (!provider) return 'openai';
    let f = String(provider.format || provider.fmt || 'openai');
    if (f === 'gemini' || f === 'anthropic') f = 'openai';   // 老假格式
    return f;
  },
  /* 把各协议的思考设置归一成一个意图：none / minimal / low / medium / high / max。
     备用链换了格式时靠它转译：目标协议自己的字段优先，没设就用别家字段翻；
     目标协议表达不了的（比如 Gemini 3 关不掉思考、OpenAI 没有 max）就地降级或抛弃。 */
  _thinkIntent(o, fmt) {
    o = o || {};
    const low = (v) => String(v == null ? '' : v).toLowerCase();
    const lv = String(o.thinkingLevel || '').toUpperCase();
    const lvIntent = lv === 'LOW' ? 'low' : lv === 'HIGH' ? 'high' : (lv === 'NONE' || lv === 'OFF') ? 'none' : '';
    /* 目标协议自己的字段最准，先用它 */
    let raw = '';
    if (fmt === 'openai') raw = low(o.reasoningEffort);
    else if (fmt === 'anthropic-native') raw = low(o.thinkingDepth) || low(o.reasoningEffort);
    else if (fmt === 'gemini-native') raw = lvIntent;
    /* 目标协议没设 → 拿别的字段转译，这就是备用链跨格式的场面 */
    if (!raw) raw = low(o.thinkingDepth) || low(o.reasoningEffort) || lvIntent;
    if (raw === 'off' || raw === 'disabled' || raw === 'none') return 'none';
    if (raw === 'minimal' || raw === 'low' || raw === 'medium' || raw === 'high' || raw === 'max') return raw;
    return '';
  },
  async chatStream(provider, messages, opts = {}, onDelta = null) {
    const fmt = this._fmtOf(provider);
    /* 「Gemini 原生」通道直接走 generateContent，不再绕 OpenAI 兼容层 */
    if (fmt === 'gemini-native') return this.chatStreamNative(provider, messages, opts, onDelta);
    /* 「Anthropic 原生」走 /v1/messages */
    if (fmt === 'anthropic-native') return this.chatStreamClaude(provider, messages, opts, onDelta);
    const base = (provider.baseUrl || '').replace(/\/+$/, '');
    const url = /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
    const headers = { 'Content-Type': 'application/json' };

    const body = {
      model: opts.model || provider.model,
      messages,
      stream: true,
    };
    const temp = opts.temperature ?? provider.temperature;
    if (temp != null && temp !== '') body.temperature = Number(temp);
    const mt = opts.maxTokens ?? provider.maxTokens;
    if (mt) body.max_tokens = Number(mt);
    const tp = opts.topP ?? provider.topP;
    if (tp != null && tp !== '') body.top_p = Number(tp);
    const tk = opts.topK ?? provider.topK;
    if (tk != null && tk !== '') body.top_k = Number(tk);
    const fp = opts.frequencyPenalty ?? provider.frequencyPenalty;
    if (fp != null && fp !== '') body.frequency_penalty = Number(fp);
    const pp = opts.presencePenalty ?? provider.presencePenalty;
    if (pp != null && pp !== '') body.presence_penalty = Number(pp);
    /* reasoning_effort 只有推理系模型（o 系 / gpt-5 / deepseek-reasoner 等）认；
       gpt-4o、4.1 这类普通模型收到会直接 400 「Unrecognized request argument supplied」。
       值为 none / off 时本来也等于「不要思考」，干脆不发 */
    /* 备用链可能换到别家格式的簇：思考设置统一转成 reasoning_effort 再发。
       none/off 等于「不要思考」，干脆不发；max 在 OpenAI 这侧降成 high。 */
    const it = this._thinkIntent(opts, 'openai');
    if (it && it !== 'none') body.reasoning_effort = it === 'max' ? 'high' : it;
    if (opts.tools && opts.tools.length) body.tools = opts.tools;

    /* 双段超时：
     * ① 首字等待 firstByteMs —— 从请求发出开始计时，直到模型吐出第一个字符；
     * ② 字符间隔 idleMs —— 首字到达后启用，每出现一个新字符就重置，长时间没有新字符才终止。
     * 心跳/空增量不算字符，不会给连接续命。 */
    const idleMs = Number(opts.idleMs != null ? opts.idleMs : opts.timeoutMs) || 0;
    const firstMs = Number(opts.firstByteMs != null ? opts.firstByteMs : idleMs) || 0;
    const ctrl = new AbortController();
    let timedOut = '';      // '' | 'first' | 'idle'
    let watchdog = null;
    const disarm = () => { if (watchdog) { clearTimeout(watchdog); watchdog = null; } };
    const arm = (ms, kind) => {
      disarm();
      if (!ms) return;
      watchdog = setTimeout(() => { timedOut = kind; try { ctrl.abort(); } catch (e) { /* ignore */ } }, ms);
    };
    const timeoutError = () => {
      const e = new Error(timedOut === 'first'
        ? `等待首个字符超时（${Math.round(firstMs / 1000)} 秒）`
        : `输出中断：连续 ${Math.round(idleMs / 1000)} 秒没有新字符`);
      e.name = 'TimeoutError';
      e.timeoutKind = timedOut;
      return e;
    };
    let signal = opts.signal || undefined;
    if (firstMs || idleMs) {
      if (opts.signal) {
        if (opts.signal.aborted) ctrl.abort();
        else opts.signal.addEventListener('abort', () => ctrl.abort());
      }
      arm(firstMs || idleMs, 'first');
      signal = ctrl.signal;
    }
    /* 同一次请求里换 Key 重发：上游明确报错（401/402/403/429）才换，
       换过的那张写进 _badKeys，下一轮轮换直接跳过它；超时 / 网络错误直接抛，不换 Key。
       必须在流开始前换——已经吐字之后再换会重复输出 */
    const keys = this._keysOf(provider);
    const keyTries = Math.max(1, keys.length);
    const startIdx = keys.length
      ? (((this._rr[provider.id] == null ? -1 : Number(this._rr[provider.id])) + 1) % keys.length)
      : 0;
    let res = null;
    /* 被上游点名「不认识」而删掉的参数（top_k / reasoning_effort 这类非标准字段，
       各家网关容忍度不同）：删一次、重发一次，而不是让整轮对话死在一个字段上 */
    const triedDrop = {};
    for (let ki = 0; ki < keyTries; ki++) {
      const idx = keys.length ? (startIdx + ki) % keys.length : 0;
      const curKey = keys[idx] || '';
      /* 已知报错的 Key 直接跳过（最后一张仍会兜底试一次，避免全部标坏时连请求都不发） */
      if (curKey && ki < keyTries - 1 && !this._keyOk(curKey)) continue;
      if (curKey) headers['Authorization'] = 'Bearer ' + curKey;
      else delete headers['Authorization'];
      if (firstMs || idleMs) { timedOut = ''; arm(firstMs || idleMs, 'first'); }
      try {
        res = await fetch(url, {
          method: 'POST', headers,
          body: JSON.stringify(body),
          signal,
        });
      } catch (e) {
        disarm();
        if (timedOut) throw timeoutError();
        throw e;   // 超时 / 断网：不是 Key 的问题，不轮换
      }
      if (res.ok) { if (keys.length) this._rr[provider.id] = idx; break; }
      disarm();
      let detail = '';
      try { detail = (await res.text()).slice(0, 400); } catch (e) { /* ignore */ }
      /* 400 且上游点名了某个不认识的参数 → 从请求体里删掉它重发一次。
         例：{"error":{"message":"Unrecognized request argument supplied: reasoning_effort"}} */
      const badArg = res.status === 400
        ? ((detail.match(/(?:argument supplied|unknown parameter|unsupported[ _]?parameter)[^A-Za-z_]*([A-Za-z_][\w]*)/i) || [])[1] || '')
        : '';
      if (badArg && Object.prototype.hasOwnProperty.call(body, badArg) && !triedDrop[badArg]) {
        triedDrop[badArg] = 1;
        delete body[badArg];
        if (firstMs || idleMs) { timedOut = ''; arm(firstMs || idleMs, 'first'); }   // 重发也要有首字超时
        ki--;          // 同一个 Key 重发，不消耗换 Key 的次数
        continue;
      }
      const err = new Error(`HTTP ${res.status}${detail ? ' — ' + detail : ''}`);
      err.status = res.status;
      err.keyFails = true;
      if (keys.length > 1 && ki < keyTries - 1 && this._keyErrorStatus(res.status)) {
        this._markBadKey(curKey, res.status, detail);   // 换下一张
        continue;
      }
      throw err;
    }
    if (!res.body) { disarm(); throw new Error('当前环境不支持流式响应'); }

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '', full = '', reasoning = '', usage = null;
    let gotDone = false;   // 收到 [DONE] 或 finish_reason：上游已经说完了，剩下只是连接清理
    let finish = '';       // 上游给的结束原因：stop / tool_calls / length（length = 被 token 上限截断）
    const toolCalls = []; // [{id, name, arguments}] 按 index 累积流式分片
    let lastTc = -1;      // 上一片落在哪个工具上（网关不给 index/id 时靠它续接）
    const suggestions = [];  // 建议问题：字段名各家不同，见 _suckSuggest
    const seenKeys = {};     // 诊断用：响应里出现过哪些顶层字段名
    /* 首字耗时埋点：连接已建立到首个真实字符（reasoning/content）到达。
       用于区分「模型首字慢」与「首字后生成/工具慢」。只上报，不改变任何行为。 */
    const __reqAt = Date.now();
    let __firstReported = false;
    const reportFirst = () => {
      if (__firstReported) return;
      __firstReported = true;
      if (typeof opts.onTiming === 'function') opts.onTiming({ phase: 'firstByte', ms: Date.now() - __reqAt });
    };

    /* 出现新字符才重置计时：从首字等待切到字符间隔计时 */
    const noteChar = () => {
      if (!(firstMs || idleMs)) return;
      arm(idleMs, 'idle');
    };
    const handleLine = (line) => {
      const s = line.trim();
      if (!s.startsWith('data:')) return;
      const data = s.slice(5).trim();
      /* 上游说完了就立刻停表：很多中转/网关在 [DONE] 之后不关连接，
         reader.read() 会一直挂着，idle 计时继续走 → 30 秒后误判「输出中断」，
         明明整段都收完了还要重试一遍，界面上就成了「生成完了还显示生成中」。 */
      if (data === '[DONE]') { gotDone = true; disarm(); return; }
      let j;
      try { j = JSON.parse(data); } catch (e) { return; }
      if (j.usage) usage = j.usage;
      /* 建议问题：各家位置五花八门（Vertex/Gemini Enterprise 在顶层 suggestedQueries，
         有的网关塞进 message/delta，有的沿用 suggested_questions）——这里统一捞一遍，
         捞到什么算什么，界面上再决定怎么显示 */
      this._suckSuggest(j, suggestions);
      const choice = (j.choices && j.choices[0]) || null;
      /* 有的实现不发 [DONE]，只给 finish_reason（stop / tool_calls / length）：
         同样视为「说完了」，停表，别让 idle 计时把正常结束误判成超时 */
      if (choice && choice.finish_reason) { gotDone = true; finish = String(choice.finish_reason); disarm(); }
      const d = (choice && (choice.delta || choice.message)) || {};
      /* 思考正文的字段名各家不同：DeepSeek/多数中转叫 reasoning_content，
         OpenRouter 一类叫 reasoning。两个都认，否则通道换了字段名，界面上思考链就「凭空消失」 */
      const rsn = d.reasoning_content || d.reasoning || '';
      if (rsn) { reportFirst(); noteChar(); reasoning += rsn; onDelta && onDelta({ reasoning: rsn }); }
      if (d.content) { reportFirst(); noteChar(); full += d.content; onDelta && onDelta({ content: d.content }); }
      if (d.tool_calls) {
        noteChar();
        for (const tc of d.tool_calls) {
          /* 定位这一片属于第几个工具调用。
             坑：不少网关在「第一个之后」的分片里既不给你 index 也不给 id（只给 arguments），
             旧算法 toolCalls.length - 1 在还没有任何工具时是 -1，直接写出 toolCalls[-1]，
             被 return 里的 filter(Boolean) 丢掉 —— 表现就是「模型连发两个工具，只收到一个」。
             现在：index 优先 → id 精确匹配 → 靠 name 变化判断新工具 → 最后才回落到「上一片所属」。 */
          let i;
          if (tc.index != null) {
            i = Number(tc.index);
          } else if (tc.id) {
            const k = toolCalls.findIndex(x => x && x.id === tc.id);
            i = k >= 0 ? k : toolCalls.length;
          } else {
            const nm = tc.function && tc.function.name ? String(tc.function.name) : '';
            const prev = lastTc >= 0 ? toolCalls[lastTc] : null;
            if (!prev) i = 0;
            else if (nm && prev.name && prev.name !== nm) i = toolCalls.length;   // 名字变了 = 新工具开始
            else i = lastTc;
          }
          if (!(i >= 0)) i = 0;
          if (!toolCalls[i]) { toolCalls[i] = { id: tc.id || '', name: '', arguments: '' }; }
          if (tc.id) toolCalls[i].id = tc.id;
          if (tc.function) {
            if (tc.function.name) {
              /* 有的通道每个分片都重发整串名字（不是逐字），直接 += 会得到 draw_imagedraw_image */
              const nm = String(tc.function.name), cur = toolCalls[i].name;
              toolCalls[i].name = !cur ? nm : (nm === cur ? cur : (nm.startsWith(cur) ? nm : cur + nm));
            }
            if (tc.function.arguments) toolCalls[i].arguments += tc.function.arguments;
          }
          lastTc = i;
          onDelta && onDelta({ toolCall: toolCalls[i], index: i });
        }
      }
    };

    try {
      while (true) {
        if (gotDone) break;   // 已经拿到结束标记，不必再等连接关闭
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines) handleLine(line);
      }
      // 收尾：解码器残余 + 最后一行没有换行符的 data（否则长回复尾部 / 续答内容会被整段丢弃）
      buf += dec.decode();
      if (buf) handleLine(buf);
    } catch (e) {
      /* 已经收到结束标记的话，后面这些断连/取消都是正常收尾噪音，不能当失败——
         否则会白白重试一轮，把已经完整的内容再生成一遍 */
      if (!gotDone) {
        if (timedOut) throw timeoutError();
        throw e;
      }
    } finally {
      disarm();
      /* 关键：失败/超时/被打断之后必须把这条流真正掐断再放手。
         只 releaseLock() 不会中断底层连接——上游会继续往外吐，连接槽被占满，
         重试或换模型时就出现「同一轮收到多份结果 + 通道阻塞」。 */
      try {
        const p = reader.cancel();
        if (p && p.catch) p.catch(function () { /* 已关闭的流会 reject，忽略 */ });
      } catch (e) { /* ignore */ }
      try { reader.releaseLock(); } catch (e) { /* ignore */ }
      try { ctrl.abort(); } catch (e) { /* ignore */ }
    }

    return { content: full, reasoning, usage, finish, tool_calls: toolCalls.filter(Boolean), suggestions };
  },

  /* ================= Gemini 原生协议（generateContent / streamGenerateContent） =================
     「Gemini 格式」走的是 OpenAI 兼容层（所有请求都是 /chat/completions）；
     「Gemini 原生」这条通道直接说 Google 的话，好处是原生参数（thinkingBudget 等）能原样透传。
     为了不让上层改动，这里把它包成和 chatStream 一样的入参/返回值，只换协议。 */

  /** 基础地址归一：官方 /v1beta、兼容层 /v1beta/openai、自建网关 /gemini/v1 都认 */
  _geminiBase(baseUrl) {
    let b = String(baseUrl || '').trim().replace(/\/+$/, '');
    b = b.replace(/\/openai$/i, '');
    b = b.replace(/\/v1$/i, '/v1beta');
    if (!/\/(v1beta|v1alpha|v1)$/i.test(b)) b += '/v1beta';
    return b;
  },
  /* 模型 ID 归一：列表里带 gemini/ 或 models/ 前缀的写法在原生接口里不认 */
  _geminiModel(model) {
    return String(model || '').trim().replace(/^models\//i, '').replace(/^gemini\//i, '');
  },
  /* Gemini 只认 OpenAPI 的一个子集：additionalProperties / $schema / strict 这类一律要剔掉，
     否则整条请求 400（"Unknown name additionalProperties"）。const 也不认，转成单值 enum */
  _geminiSchema(s) {
    if (!s || typeof s !== 'object') return s;
    if (Array.isArray(s)) return s.map(x => this._geminiSchema(x));
    const out = {};
    for (const k of Object.keys(s)) {
      const v = s[k];
      if (k === 'additionalProperties' || k === '$schema' || k === 'strict'
        || k === '$defs' || k === 'definitions' || k === 'examples' || k === 'default') continue;
      if (k === 'type' && Array.isArray(v)) {
        const t = v.filter(x => x !== 'null');
        out.type = t[0] || 'string';
        if (v.indexOf('null') >= 0) out.nullable = true;
        continue;
      }
      if (k === 'const') { out.enum = [v]; continue; }
      if ((k === 'oneOf' || k === 'allOf' || k === 'anyOf') && Array.isArray(v)) {
        out.anyOf = v.map(x => this._geminiSchema(x));
        continue;
      }
      if (k === 'properties' && v && typeof v === 'object') {
        const props = {};
        for (const pk of Object.keys(v)) props[pk] = this._geminiSchema(v[pk]);
        out.properties = props;
        continue;
      }
      if (k === 'items') { out.items = this._geminiSchema(v); continue; }
      out[k] = v;
    }
    return out;
  },
  /** OpenAI 形状的 messages → Gemini 原生请求体 */
  _geminiBody(messages, opts, provider) {
    const o = opts || {};
    const sys = [];
    const contents = [];
    const idName = {};   // tool_call_id → 函数名：OpenAI 的 tool 回合只带 id，Gemini 要 name
    const push = (role, parts) => {
      if (!parts.length) return;
      const last = contents[contents.length - 1];
      /* Gemini 要求 role 交替；同一角色连续出现就并进上一条，别多发一个回合 */
      if (last && last.role === role) last.parts.push(...parts);
      else contents.push({ role, parts });
    };
    for (const m of messages || []) {
      if (!m) continue;
      if (m.role === 'system') { sys.push({ text: String(m.content || '') }); continue; }
      if (m.role === 'tool') {
        const nm = m.name || idName[m.tool_call_id] || m.tool_call_id || 'tool';
        push('user', [{ functionResponse: { name: nm, response: { content: String(m.content || '') } } }]);
        continue;
      }
      const parts = [];
      if (Array.isArray(m.content)) {
        for (const p of m.content) {
          if (!p) continue;
          if (typeof p === 'string') { parts.push({ text: p }); continue; }
          if (p.type === 'text' && p.text) { parts.push({ text: String(p.text) }); continue; }
          if (p.type === 'image_url') {
            const u = String((p.image_url && (p.image_url.url || p.image_url)) || '');
            const mm = /^data:([^;]+);base64,(.*)$/i.exec(u);
            if (mm) parts.push({ inlineData: { mimeType: mm[1], data: mm[2] } });
            else if (u) parts.push({ text: '（这张图是外链，Gemini 原生接口只收 base64，这张没能送出去）' });
            continue;
          }
          if (p.type === 'input_audio') {
            const ia = p.input_audio || {};
            const fmt = String(ia.format || 'wav').toLowerCase();
            const mime = fmt === 'mp3' ? 'audio/mp3' : (fmt === 'm4a' ? 'audio/mp4' : 'audio/' + fmt);
            const data = String(ia.data || '').replace(/^data:[^;]+;base64,/i, '');
            if (data) parts.push({ inlineData: { mimeType: mime, data } });
            continue;
          }
          /* 不认识的块明说，不静默丢——静默丢会让模型自己编「我看不到/格式不支持」 */
          parts.push({ text: '（有个附件类型「' + p.type + '」原生接口转不了，已跳过）' });
        }
      } else if (m.content != null && m.content !== '') {
        parts.push({ text: String(m.content) });
      }
      for (const tc of m.tool_calls || []) {
        const fn = (tc && tc.function) || {};
        if (!fn.name) continue;
        let args = {};
        try { args = typeof fn.arguments === 'string' ? JSON.parse(fn.arguments || '{}') : (fn.arguments || {}); } catch (e) { args = {}; }
        const part = { functionCall: { name: fn.name, args } };
        /* Gemini 3 要求把 functionCall 原样回传时带 thoughtSignature，缺了直接 400
           （"Function call is missing a thought_signature"）。这里按调用 id 找回流里收到的签名 */
        const sig = tc.thoughtSignature || (tc.id && this._sigCache && this._sigCache[tc.id]);
        if (sig) part.thoughtSignature = sig;
        if (tc.id && fn.name) idName[tc.id] = fn.name;
        parts.push(part);
      }
      push(m.role === 'assistant' ? 'model' : 'user', parts);
    }
    const body = { contents };
    if (sys.length) body.systemInstruction = { parts: sys };
    const gx = (provider && provider.gx) || {};
    const modelName = String(o.model || (provider && provider.model) || '');
    const gc = {};
    if (o.temperature != null && o.temperature !== '') gc.temperature = Number(o.temperature);
    if (o.maxTokens) gc.maxOutputTokens = Number(o.maxTokens);
    if (o.topP != null && o.topP !== '') gc.topP = Number(o.topP);
    if (o.topK != null && o.topK !== '') gc.topK = Number(o.topK);
    if (o.thinkingBudget != null && o.thinkingBudget !== '') gc.thinkingConfig = { thinkingBudget: Number(o.thinkingBudget) };
    /* 簇级高级配置：思考预算 / 思考级别 / 原生出图 */
    if (gx.thinkingBudget != null && gx.thinkingBudget !== '') {
      gc.thinkingConfig = Object.assign(gc.thinkingConfig || {}, { thinkingBudget: Number(gx.thinkingBudget) });
    }
    /* 思考等级：伙伴级（o.thinkingLevel）优先于簇级（gx.thinkingLevel） */
    const lvl = o.thinkingLevel || gx.thinkingLevel;
    if (lvl) {
      /* thinkingLevel 只有 Gemini 3/4 认，更早的带上会 400，所以按模型名筛一下 */
      if (/gemini-(3|4)/i.test(modelName)) {
        gc.thinkingConfig = Object.assign(gc.thinkingConfig || {}, { thinkingLevel: String(lvl) });
        /* 3/4 代里预算与等级互斥，同时发会 400：
           "You can only set only one of thinking budget and thinking level."
           等级更具体（伙伴级 > 簇级），保留等级、丢掉预算 */
        delete gc.thinkingConfig.thinkingBudget;
      }
    }
    /* 备用链换到 Gemini 时，把 OpenAI/Anthropic 那边的强度翻成 thinkingLevel（3/4 代才有）。
       已经有等级或预算就以 Gemini 自己的设置为准；none 在 3/4 代关不掉思考，丢掉 */
    if (!lvl && !gc.thinkingConfig && /gemini-(3|4)/i.test(modelName)) {
      const it = this._thinkIntent(o, 'gemini-native');
      if (it === 'minimal' || it === 'low') gc.thinkingConfig = { thinkingLevel: 'LOW' };
      else if (it === 'medium' || it === 'high' || it === 'max') gc.thinkingConfig = { thinkingLevel: 'HIGH' };
    }
    if (gx.imageOut) gc.responseModalities = ['TEXT', 'IMAGE'];
    /* 思考链必须显式要：不传 includeThoughts，Gemini 会把 thought 段整段吞掉，
       只给你正文——这就是「明明设了预算却看不到思考」的原因。
       3/4 代默认就会动态思考，所以即使没设预算也把思考链要出来，不然用户以为它没想。 */
    if (!gc.thinkingConfig && /gemini-(3|4)/i.test(modelName)) gc.thinkingConfig = { includeThoughts: true };
    if (gc.thinkingConfig) {
      const bud = gc.thinkingConfig.thinkingBudget;
      const lv = String(gc.thinkingConfig.thinkingLevel || '').toUpperCase();
      /* 「请求思考传递」开关：关掉就只要正文，不要思考摘要 */
      if (gx.thoughts === false) delete gc.thinkingConfig.includeThoughts;
      else if (bud !== 0 && lv !== 'NONE' && lv !== 'OFF') gc.thinkingConfig.includeThoughts = true;
      /* 关掉传递又没别的内容时，别发一个空对象上去 */
      if (!Object.keys(gc.thinkingConfig).length) delete gc.thinkingConfig;
    }
    if (Object.keys(gc).length) body.generationConfig = gc;
    /* 安全阈值：不设就走 Google 默认，很容易因为「安全策略」直接拒答 */
    const SAFE = {
      civic: 'HARM_CATEGORY_CIVIC_INTEGRITY',
      harassment: 'HARM_CATEGORY_HARASSMENT', hate: 'HARM_CATEGORY_HATE_SPEECH',
      sexual: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', dangerous: 'HARM_CATEGORY_DANGEROUS_CONTENT',
    };
    const safety = Object.keys(SAFE).filter(k => gx[k]).map(k => ({ category: SAFE[k], threshold: String(gx[k]) }));
    if (safety.length) body.safetySettings = safety;
    const nativeTools = [];
    if (gx.search) nativeTools.push({ googleSearch: {} });
    if (gx.codeExec) nativeTools.push({ codeExecution: {} });
    if (gx.urlContext) nativeTools.push({ urlContext: {} });
    const toolParts = [];
    if (Array.isArray(o.tools) && o.tools.length) {
      const decls = o.tools.filter(t => t && t.function && t.function.name).map(t => {
        const f = t.function;
        const d = { name: f.name, description: String(f.description || f.name) };
        const p = this._geminiSchema(f.parameters);
        if (p && p.properties) d.parameters = p;
        return d;
      });
      if (decls.length) {
        /* 内置工具与自定义函数能不能同发，看模型：Gemini 3 / 4 从 2026-03 起支持
           （tool combination，仍是 Preview）；2.x 及更早混发直接 400，只能二选一。
           二选一时保留内置工具——那是用户刚刚主动打开的功能，并把这件事告诉模型，
           省得它以为自己有工具却没有。 */
        const canMix = /gemini-(3|4)/i.test(modelName);
        if (!nativeTools.length || canMix) toolParts.push({ functionDeclarations: decls });
        else {
          const note = '（本通道开启了 Gemini 内置工具，当前模型不支持内置工具与自定义函数混用，所以这次没有提供自定义函数。）';
          if (body.systemInstruction) body.systemInstruction.parts.push({ text: note });
          else body.systemInstruction = { parts: [{ text: note }] };
        }
      }
    }
    body.tools = nativeTools.concat(toolParts);
    if (!body.tools.length) delete body.tools;
    /* 内置工具 + 自定义函数同发时必须显式打开这个开关，否则直接 400：
       "Please enable tool_config.include_server_side_tool_invocations to use
        Built-in tools with Function calling."（实测 gemini-3.5-flash-lite） */
    if (nativeTools.length && toolParts.length) body.toolConfig = { includeServerSideToolInvocations: true };
    return body;
  },
  _geminiUsage(u) {
    if (!u) return null;
    return {
      prompt_tokens: Number(u.promptTokenCount) || 0,
      completion_tokens: Number(u.candidatesTokenCount) || 0,
      total_tokens: Number(u.totalTokenCount) || 0,
    };
  },
  /** 原生流式：入参/返回与 chatStream 完全一致 */
  async chatStreamNative(provider, messages, opts = {}, onDelta = null) {
    const base = this._geminiBase(provider.baseUrl);
    const model = this._geminiModel(opts.model || provider.model);
    if (!model) throw new Error('没指定模型（模型簇里没有可用模型）');
    const url = base + '/models/' + encodeURIComponent(model) + ':streamGenerateContent?alt=sse';
    const body = this._geminiBody(messages, opts, provider);
    const headers = { 'Content-Type': 'application/json' };

    const idleMs = Number(opts.idleMs != null ? opts.idleMs : opts.timeoutMs) || 0;
    const firstMs = Number(opts.firstByteMs != null ? opts.firstByteMs : idleMs) || 0;
    const ctrl = new AbortController();
    let timedOut = '';
    let watchdog = null;
    const disarm = () => { if (watchdog) { clearTimeout(watchdog); watchdog = null; } };
    const arm = (ms, kind) => {
      disarm();
      if (!ms) return;
      watchdog = setTimeout(() => { timedOut = kind; try { ctrl.abort(); } catch (e) { /* ignore */ } }, ms);
    };
    const timeoutError = () => {
      const e = new Error(timedOut === 'first'
        ? '等待首个字符超时（' + Math.round(firstMs / 1000) + ' 秒）'
        : '输出中断：连续 ' + Math.round(idleMs / 1000) + ' 秒没有新字符');
      e.name = 'TimeoutError';
      e.timeoutKind = timedOut;
      return e;
    };
    if (firstMs || idleMs) {
      if (opts.signal) {
        if (opts.signal.aborted) ctrl.abort();
        else opts.signal.addEventListener('abort', () => ctrl.abort());
      }
      arm(firstMs || idleMs, 'first');
    }
    const signal = (firstMs || idleMs) ? ctrl.signal : (opts.signal || undefined);

    const keys = this._keysOf(provider);
    const keyTries = Math.max(1, keys.length);
    const startIdx = keys.length
      ? (((this._rr[provider.id] == null ? -1 : Number(this._rr[provider.id])) + 1) % keys.length)
      : 0;
    let res = null;
    for (let ki = 0; ki < keyTries; ki++) {
      const idx = keys.length ? (startIdx + ki) % keys.length : 0;
      const curKey = keys[idx] || '';
      if (curKey && ki < keyTries - 1 && !this._keyOk(curKey)) continue;
      if (curKey) headers['x-goog-api-key'] = curKey;
      else delete headers['x-goog-api-key'];
      if (firstMs || idleMs) { timedOut = ''; arm(firstMs || idleMs, 'first'); }
      try {
        res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
      } catch (e) {
        disarm();
        if (timedOut) throw timeoutError();
        throw e;
      }
      if (res.ok) { if (keys.length) this._rr[provider.id] = idx; break; }
      disarm();
      let detail = '';
      try { detail = (await res.text()).slice(0, 400); } catch (e) { /* ignore */ }
      const err = new Error('HTTP ' + res.status + (detail ? ' — ' + detail : ''));
      err.status = res.status;
      if (keys.length > 1 && ki < keyTries - 1 && this._keyErrorStatus(res.status)) {
        this._markBadKey(curKey, res.status, detail);
        continue;
      }
      throw err;
    }
    if (!res.body) { disarm(); throw new Error('当前环境不支持流式响应'); }

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '', full = '', reasoning = '', usage = null, finish = '', done = false;
    const toolCalls = [];
    const images = [];
    const __reqAt = Date.now();
    let __first = false;
    const reportFirst = () => {
      if (__first) return;
      __first = true;
      if (typeof opts.onTiming === 'function') opts.onTiming({ phase: 'firstByte', ms: Date.now() - __reqAt });
    };
    const noteChar = () => { if (firstMs || idleMs) arm(idleMs, 'idle'); };
    const handleLine = (line) => {
      const s = line.trim();
      if (!s.startsWith('data:')) return;
      const data = s.slice(5).trim();
      if (!data) return;
      let j = null;
      try { j = JSON.parse(data); } catch (e) { return; }
      if (j.usageMetadata) usage = this._geminiUsage(j.usageMetadata);
      if (j.error) { throw new Error('HTTP 200 但上游报错：' + (j.error.message || JSON.stringify(j.error).slice(0, 200))); }
      const cand = (j.candidates && j.candidates[0]) || null;
      if (!cand) return;
      if (cand.finishReason) {
        const fr = String(cand.finishReason).toUpperCase();
        finish = fr === 'MAX_TOKENS' ? 'length' : (fr === 'STOP' ? 'stop' : fr.toLowerCase());
        done = true;
        disarm();
      }
      for (const p of ((cand.content && cand.content.parts) || [])) {
        if (!p) continue;
        if (p.text) {
          reportFirst(); noteChar();
          /* thought:true 是思考链，不能混进正文（混了正文里会冒出英文分析） */
          if (p.thought) { reasoning += p.text; onDelta && onDelta({ reasoning: p.text }); }
          else { full += p.text; onDelta && onDelta({ content: p.text }); }
        }
        if (p.inlineData && p.inlineData.data) {
          /* 原生出图（responseModalities 带 IMAGE）时，图在 inlineData 里，不是文本 */
          const mime = String(p.inlineData.mimeType || 'image/png');
          if (/^image\//i.test(mime)) {
            noteChar();
            const url = 'data:' + mime + ';base64,' + p.inlineData.data;
            images.push(url);
            onDelta && onDelta({ image: url });
          }
        }
        if (p.functionCall) {
          noteChar();
          const tc = { id: 'call_' + Math.random().toString(36).slice(2, 10), name: p.functionCall.name || '', arguments: JSON.stringify(p.functionCall.args || {}) };
          /* 记下思考签名：工具结果回去时 Gemini 3 必须看到它，否则 400 */
          if (p.thoughtSignature) {
            tc.thoughtSignature = p.thoughtSignature;
            this._sigCache = this._sigCache || {};
            this._sigCache[tc.id] = p.thoughtSignature;
          }
          toolCalls.push(tc);
          onDelta && onDelta({ toolCall: tc, index: toolCalls.length - 1 });
        }
      }
    };
    try {
      while (true) {
        if (done) break;
        const step = await reader.read();
        if (step.done) break;
        buf += dec.decode(step.value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines) handleLine(line);
      }
      buf += dec.decode();
      if (buf) handleLine(buf);
    } catch (e) {
      if (!done) {
        if (timedOut) throw timeoutError();
        throw e;
      }
    } finally {
      disarm();
      try { const p = reader.cancel(); if (p && p.catch) p.catch(function () { /* ignore */ }); } catch (e) { /* ignore */ }
      try { reader.releaseLock(); } catch (e) { /* ignore */ }
      try { ctrl.abort(); } catch (e) { /* ignore */ }
    }
    if (toolCalls.length && !finish) finish = 'tool_calls';
    return { content: full, reasoning, usage, finish, tool_calls: toolCalls, suggestions: [], images };
  },

  /** 非流式一问一答：给「能力槽」（看图转述 / 听写 / 朗读）这类内部调用用 */
  async chatOnce(provider, messages, opts = {}) {
    const fmt = this._fmtOf(provider);
    if (fmt === 'gemini-native') return this.chatOnceNative(provider, messages, opts);
    if (fmt === 'anthropic-native') return this.chatOnceClaude(provider, messages, opts);
    const base = (provider.baseUrl || '').replace(/\/+$/, '');
    const url = /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
    const headers = { 'Content-Type': 'application/json' };
    const body = { model: opts.model || provider.model, messages, stream: false };
    if (opts.maxTokens) body.max_tokens = Number(opts.maxTokens);
    if (opts.temperature != null && opts.temperature !== '') body.temperature = Number(opts.temperature);
    const payload = JSON.stringify(body);
    /* 和流式请求一致：同一张 Key 报 401/402/403/429 就换下一张重发，换掉的标坏不再轮回去。
       能力槽（看图 / 听写）以前只取一张 Key，一旦那张失效就整条链路静默失败 */
    const keys = this._keysOf(provider);
    const keyTries = Math.max(1, keys.length);
    let res = null;
    for (let ki = 0; ki < keyTries; ki++) {
      const key = keys.length ? this._pickKey(provider) : '';
      if (key) headers['Authorization'] = 'Bearer ' + key;
      else delete headers['Authorization'];
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), Number(opts.timeoutMs) || 60000);
      try {
        res = await fetch(url, { method: 'POST', headers, body: payload, signal: ctrl.signal });
      } catch (e) {
        throw new Error(e.name === 'AbortError' ? '能力槽调用超时' : e.message);
      } finally { clearTimeout(timer); }
      if (res.ok) break;
      let detail = '';
      try { detail = (await res.text()).slice(0, 300); } catch (e) { /* ignore */ }
      const err = new Error(`HTTP ${res.status}${detail ? ' — ' + detail : ''}`);
      err.status = res.status;
      if (keys.length > 1 && ki < keyTries - 1 && this._keyErrorStatus(res.status)) {
        this._markBadKey(key, res.status, detail);
        continue;   // 换下一张 Key 重发
      }
      throw err;
    }
    const j = await res.json();
    const msg = (j.choices && j.choices[0] && j.choices[0].message) || {};
    return { content: msg.content || '', usage: j.usage || null };
  },

  /* ================= Anthropic 原生协议（/v1/messages） =================
     和 Gemini 原生同款包装：上层只调 chatStream / chatOnce，协议差异全在这里。
     注意 Anthropic 不收音频，也不让两个同角色回合相邻（必须 user/model 交替）。 */
  _claudeBase(baseUrl) {
    let b = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (/\/messages$/i.test(b)) b = b.replace(/\/messages$/i, '');
    if (!/\/v1$/i.test(b)) b += '/v1';
    return b;
  },
  _claudeHeaders(key) {
    const h = { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01' };
    /* 浏览器/WebView 直连 Anthropic 官方必须带这个头，否则 CORS 直接拒；
       自建中转会忽略它，无害 */
    h['anthropic-dangerous-direct-browser-access'] = 'true';
    if (key) {
      /* 两种传法同时发：官方只认 x-api-key，而很多「Anthropic 兼容」中游其实按
         OpenAI 的习惯读 Authorization: Bearer。官方会忽略多余的 Authorization，
         中游两种都能认——比只发一种少踩一次 401 */
      h['x-api-key'] = key;
      h['Authorization'] = 'Bearer ' + key;
    }
    return h;
  },
  /** OpenAI 形状的 messages → Anthropic 原生请求体 */
  _claudeBody(messages, opts, provider) {
    const o = opts || {};
    const sys = [];
    const out = [];
    const push = (role, blocks) => {
      if (!blocks.length) return;
      const last = out[out.length - 1];
      if (last && last.role === role) last.content.push(...blocks);
      else out.push({ role, content: blocks });
    };
    for (const m of messages || []) {
      if (!m) continue;
      if (m.role === 'system') { sys.push(String(m.content || '')); continue; }
      if (m.role === 'tool') {
        push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id || m.name || 'tool', content: String(m.content || '') }]);
        continue;
      }
      const blocks = [];
      if (Array.isArray(m.content)) {
        for (const p of m.content) {
          if (!p) continue;
          if (typeof p === 'string') { blocks.push({ type: 'text', text: p }); continue; }
          if (p.type === 'text' && p.text) { blocks.push({ type: 'text', text: String(p.text) }); continue; }
          if (p.type === 'image_url') {
            const u = String((p.image_url && (p.image_url.url || p.image_url)) || '');
            const mm = /^data:([^;]+);base64,(.*)$/i.exec(u);
            if (mm) blocks.push({ type: 'image', source: { type: 'base64', media_type: mm[1], data: mm[2] } });
            else if (u) blocks.push({ type: 'text', text: '（这张图是外链，Anthropic 原生接口只收 base64，这张没能送出去）' });
            continue;
          }
          if (p.type === 'input_audio') {
            blocks.push({ type: 'text', text: '（这条是语音消息，Anthropic 原生接口不支持音频输入，听不到里面的内容）' });
            continue;
          }
          blocks.push({ type: 'text', text: '（有个附件类型「' + p.type + '」原生接口转不了，已跳过）' });
        }
      } else if (m.content != null && m.content !== '') {
        blocks.push({ type: 'text', text: String(m.content) });
      }
      for (const tc of m.tool_calls || []) {
        const fn = (tc && tc.function) || {};
        if (!fn.name) continue;
        let input = {};
        try { input = typeof fn.arguments === 'string' ? JSON.parse(fn.arguments || '{}') : (fn.arguments || {}); } catch (e) { input = {}; }
        blocks.push({ type: 'tool_use', id: tc.id || ('call_' + Math.random().toString(36).slice(2, 10)), name: fn.name, input });
      }
      push(m.role === 'assistant' ? 'assistant' : 'user', blocks);
    }
    const body = { messages: out };
    if (sys.length) body.system = sys.join('\n\n');
    /* max_tokens 是 Anthropic 的必填项，不给直接 400 */
    body.max_tokens = Number(o.maxTokens) > 0 ? Number(o.maxTokens) : 4096;
    if (o.temperature != null && o.temperature !== '') body.temperature = Number(o.temperature);
    if (o.topP != null && o.topP !== '') body.top_p = Number(o.topP);
    if (o.topK != null && o.topK !== '') body.top_k = Number(o.topK);
    if (Array.isArray(o.tools) && o.tools.length) {
      const ts = o.tools.filter(t => t && t.function && t.function.name).map(t => ({
        name: t.function.name,
        description: String(t.function.description || ''),
        input_schema: t.function.parameters || { type: 'object', properties: {} },
      }));
      if (ts.length) body.tools = ts;
    }
    /* 思考配置（Anthropic 原生）：
       - adaptive：模型自己决定想多久，新模型（Opus 4.6+ / Sonnet 4.6+ / 5 系列）推荐
       - enabled + budget_tokens：老模型（4.5 及更早）唯一方式，>=1024
       - disabled：明确关掉
       effort 走 output_config.effort，high 是默认值；max 只有支持 adaptive 的模型认 */
    const ax = (provider && provider.ax) || {};
    const tt = String(ax.thinkingType || '');
    if (tt === 'adaptive') body.thinking = { type: 'adaptive', display: 'summarized' };
    else if (tt === 'enabled') {
      const bud = Math.max(1024, Number(ax.budget) || 4096);
      body.thinking = { type: 'enabled', budget_tokens: bud };
      /* Anthropic 要求 max_tokens > budget_tokens，不然直接 400 */
      if (body.max_tokens <= bud) body.max_tokens = bud + 1024;
    } else if (tt === 'disabled') body.thinking = { type: 'disabled' };
    if (ax.effort) body.output_config = { effort: String(ax.effort) };
    /* 伙伴级的思考设置按协议翻译：OpenAI 的 reasoning_effort、Gemini 的 thinkingLevel
       到 Anthropic 原生都归到 thinking / output_config.effort，伙伴当场的意思优先于通道默认。
       备过「最低」就翻成 low（这侧没有 minimal）；关掉就 thinking:disabled。 */
    const it = this._thinkIntent(o, 'anthropic-native');
    if (it === 'none') body.thinking = { type: 'disabled' };
    else if (it === 'minimal') body.output_config = { effort: 'low' };
    else if (it === 'low' || it === 'medium' || it === 'high' || it === 'max') body.output_config = { effort: it };
    return body;
  },
  /** Anthropic 原生流式：入参/返回与 chatStream 一致 */
  async chatStreamClaude(provider, messages, opts = {}, onDelta = null) {
    const base = this._claudeBase(provider.baseUrl);
    const url = base + '/messages';
    const body = this._claudeBody(messages, opts, provider);
    body.model = String(opts.model || provider.model || '');
    body.stream = true;
    const idleMs = Number(opts.idleMs != null ? opts.idleMs : opts.timeoutMs) || 0;
    const firstMs = Number(opts.firstByteMs != null ? opts.firstByteMs : idleMs) || 0;
    const ctrl = new AbortController();
    let timedOut = '';
    let watchdog = null;
    const disarm = () => { if (watchdog) { clearTimeout(watchdog); watchdog = null; } };
    const arm = (ms, kind) => {
      disarm();
      if (!ms) return;
      watchdog = setTimeout(() => { timedOut = kind; try { ctrl.abort(); } catch (e) { /* ignore */ } }, ms);
    };
    const timeoutError = () => {
      const e = new Error(timedOut === 'first'
        ? '等待首个字符超时（' + Math.round(firstMs / 1000) + ' 秒）'
        : '输出中断：连续 ' + Math.round(idleMs / 1000) + ' 秒没有新字符');
      e.name = 'TimeoutError';
      e.timeoutKind = timedOut;
      return e;
    };
    if (firstMs || idleMs) {
      if (opts.signal) {
        if (opts.signal.aborted) ctrl.abort();
        else opts.signal.addEventListener('abort', () => ctrl.abort());
      }
      arm(firstMs || idleMs, 'first');
    }
    const signal = (firstMs || idleMs) ? ctrl.signal : (opts.signal || undefined);
    const keys = this._keysOf(provider);
    const keyTries = Math.max(1, keys.length);
    const startIdx = keys.length
      ? (((this._rr[provider.id] == null ? -1 : Number(this._rr[provider.id])) + 1) % keys.length)
      : 0;
    let res = null;
    for (let ki = 0; ki < keyTries; ki++) {
      const idx = keys.length ? (startIdx + ki) % keys.length : 0;
      const curKey = keys[idx] || '';
      if (curKey && ki < keyTries - 1 && !this._keyOk(curKey)) continue;
      const headers = this._claudeHeaders(curKey);
      if (firstMs || idleMs) { timedOut = ''; arm(firstMs || idleMs, 'first'); }
      try {
        res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
      } catch (e) {
        disarm();
        if (timedOut) throw timeoutError();
        throw e;
      }
      if (res.ok) { if (keys.length) this._rr[provider.id] = idx; break; }
      disarm();
      let detail = '';
      try { detail = (await res.text()).slice(0, 400); } catch (e) { /* ignore */ }
      const err = new Error('HTTP ' + res.status + (detail ? ' — ' + detail : ''));
      err.status = res.status;
      if (keys.length > 1 && ki < keyTries - 1 && this._keyErrorStatus(res.status)) {
        this._markBadKey(curKey, res.status, detail);
        continue;
      }
      throw err;
    }
    if (!res.body) { disarm(); throw new Error('当前环境不支持流式响应'); }

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '', full = '', reasoning = '', finish = '', done = false;
    let usage = null;
    const toolCalls = [];
    const blocks = {};   // 工具参数是分片流进来的，按 content_block 的 index 攒
    const __reqAt = Date.now();
    let __first = false;
    const reportFirst = () => {
      if (__first) return;
      __first = true;
      if (typeof opts.onTiming === 'function') opts.onTiming({ phase: 'firstByte', ms: Date.now() - __reqAt });
    };
    const noteChar = () => { if (firstMs || idleMs) arm(idleMs, 'idle'); };
    const handleLine = (line) => {
      const s = line.trim();
      if (!s.startsWith('data:')) return;
      const data = s.slice(5).trim();
      if (!data || data === '[DONE]') return;
      let j = null;
      try { j = JSON.parse(data); } catch (e) { return; }
      const ty = String(j.type || '');
      if (ty === 'error') throw new Error('上游报错：' + ((j.error && j.error.message) || JSON.stringify(j).slice(0, 200)));
      if (ty === 'message_start') {
        if (j.message && j.message.usage) usage = { prompt_tokens: Number(j.message.usage.input_tokens) || 0, completion_tokens: 0, total_tokens: 0 };
        return;
      }
      if (ty === 'content_block_start') {
        const cb = j.content_block || {};
        if (cb.type === 'tool_use') blocks[j.index] = { id: cb.id || '', name: cb.name || '', json: '' };
        return;
      }
      if (ty === 'content_block_delta') {
        const d = j.delta || {};
        if (d.type === 'text_delta' && d.text) { reportFirst(); noteChar(); full += d.text; onDelta && onDelta({ content: d.text }); }
        else if (d.type === 'thinking_delta' && d.thinking) { reportFirst(); noteChar(); reasoning += d.thinking; onDelta && onDelta({ reasoning: d.thinking }); }
        else if (d.type === 'input_json_delta' && blocks[j.index]) blocks[j.index].json += (d.partial_json || '');
        return;
      }
      if (ty === 'content_block_stop') {
        const b = blocks[j.index];
        if (b) {
          const tc = { id: b.id, name: b.name, arguments: b.json || '{}' };
          toolCalls.push(tc);
          onDelta && onDelta({ toolCall: tc, index: toolCalls.length - 1 });
          delete blocks[j.index];
        }
        return;
      }
      if (ty === 'message_delta') {
        const d = j.delta || {};
        if (d.stop_reason) {
          const sr = String(d.stop_reason);
          finish = sr === 'max_tokens' ? 'length' : (sr === 'tool_use' ? 'tool_calls' : 'stop');
          done = true;
          disarm();
        }
        if (j.usage && j.usage.output_tokens != null) {
          usage = usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
          usage.completion_tokens = Number(j.usage.output_tokens) || 0;
          usage.total_tokens = (usage.prompt_tokens || 0) + usage.completion_tokens;
        }
        return;
      }
      if (ty === 'message_stop') { done = true; disarm(); }
    };
    try {
      while (true) {
        if (done) break;
        const step = await reader.read();
        if (step.done) break;
        buf += dec.decode(step.value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines) handleLine(line);
      }
      buf += dec.decode();
      if (buf) handleLine(buf);
    } catch (e) {
      if (!done) {
        if (timedOut) throw timeoutError();
        throw e;
      }
    } finally {
      disarm();
      try { const p = reader.cancel(); if (p && p.catch) p.catch(function () { /* ignore */ }); } catch (e) { /* ignore */ }
      try { reader.releaseLock(); } catch (e) { /* ignore */ }
      try { ctrl.abort(); } catch (e) { /* ignore */ }
    }
    if (toolCalls.length && !finish) finish = 'tool_calls';
    return { content: full, reasoning, usage, finish, tool_calls: toolCalls, suggestions: [] };
  },
  /** Anthropic 原生非流式：给能力槽用 */
  async chatOnceClaude(provider, messages, opts = {}) {
    const base = this._claudeBase(provider.baseUrl);
    const body = this._claudeBody(messages, opts, provider);
    body.model = String(opts.model || provider.model || '');
    const keys = this._keysOf(provider);
    const keyTries = Math.max(1, keys.length);
    let res = null;
    for (let ki = 0; ki < keyTries; ki++) {
      const key = keys.length ? this._pickKey(provider) : '';
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), Number(opts.timeoutMs) || 60000);
      try {
        res = await fetch(base + '/messages', { method: 'POST', headers: this._claudeHeaders(key), body: JSON.stringify(body), signal: ctrl.signal });
      } catch (e) {
        throw new Error(e.name === 'AbortError' ? '能力槽调用超时' : e.message);
      } finally { clearTimeout(timer); }
      if (res.ok) break;
      let detail = '';
      try { detail = (await res.text()).slice(0, 300); } catch (e) { /* ignore */ }
      const err = new Error('HTTP ' + res.status + (detail ? ' — ' + detail : ''));
      err.status = res.status;
      if (keys.length > 1 && ki < keyTries - 1 && this._keyErrorStatus(res.status)) {
        this._markBadKey(key, res.status, detail);
        continue;
      }
      throw err;
    }
    const j = await res.json();
    const arr = Array.isArray(j.content) ? j.content : [];
    const content = arr.filter(b => b && b.type === 'text').map(b => b.text).join('');
    const u = j.usage || {};
    return {
      content,
      usage: { prompt_tokens: Number(u.input_tokens) || 0, completion_tokens: Number(u.output_tokens) || 0, total_tokens: (Number(u.input_tokens) || 0) + (Number(u.output_tokens) || 0) },
    };
  },

  /** 原生非流式：给能力槽用（看图转述、听写等） */
  async chatOnceNative(provider, messages, opts = {}) {
    const base = this._geminiBase(provider.baseUrl);
    const model = this._geminiModel(opts.model || provider.model);
    const url = base + '/models/' + encodeURIComponent(model) + ':generateContent';
    const body = JSON.stringify(this._geminiBody(messages, opts, provider));
    const headers = { 'Content-Type': 'application/json' };
    const keys = this._keysOf(provider);
    const keyTries = Math.max(1, keys.length);
    let res = null;
    for (let ki = 0; ki < keyTries; ki++) {
      const key = keys.length ? this._pickKey(provider) : '';
      if (key) headers['x-goog-api-key'] = key;
      else delete headers['x-goog-api-key'];
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), Number(opts.timeoutMs) || 60000);
      try {
        res = await fetch(url, { method: 'POST', headers, body, signal: ctrl.signal });
      } catch (e) {
        throw new Error(e.name === 'AbortError' ? '能力槽调用超时' : e.message);
      } finally { clearTimeout(timer); }
      if (res.ok) break;
      let detail = '';
      try { detail = (await res.text()).slice(0, 300); } catch (e) { /* ignore */ }
      const err = new Error('HTTP ' + res.status + (detail ? ' — ' + detail : ''));
      err.status = res.status;
      if (keys.length > 1 && ki < keyTries - 1 && this._keyErrorStatus(res.status)) {
        this._markBadKey(key, res.status, detail);
        continue;
      }
      throw err;
    }
    const j = await res.json();
    const parts = ((((j.candidates || [])[0] || {}).content || {}).parts) || [];
    const content = parts.filter(p => p && p.text && !p.thought).map(p => p.text).join('');
    return { content, usage: j.usageMetadata ? this._geminiUsage(j.usageMetadata) : null };
  },

  /** 非流式连通性测试 */
  async testProvider(provider) {
    const tf = this._fmtOf(provider);
    if (tf === 'gemini-native') {
      const r = await this.chatOnceNative(provider, [{ role: 'user', content: 'hi，请回复"pong"' }], { maxTokens: 20 });
      return r.content || '(空回复)';
    }
    if (tf === 'anthropic-native') {
      const r = await this.chatOnceClaude(provider, [{ role: 'user', content: 'hi，请回复"pong"' }], { maxTokens: 20 });
      return r.content || '(空回复)';
    }
    const base = (provider.baseUrl || '').replace(/\/+$/, '');
    const url = /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
    const headers = { 'Content-Type': 'application/json' };
    const k2 = this._pickKey(provider); if (k2) headers['Authorization'] = 'Bearer ' + k2;
    const res = await fetch(url, {
      method: 'POST', headers,
      body: JSON.stringify({
        model: provider.model,
        messages: [{ role: 'user', content: 'hi，请回复"pong"' }],
        max_tokens: 20, stream: false,
      }),
    });
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.text()).slice(0, 300); } catch (e) { /* ignore */ }
      throw new Error(`HTTP ${res.status}${detail ? ' — ' + detail : ''}`);
    }
    const j = await res.json();
    const msg = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    return msg || '(空回复)';
  },

  /** 工具转发探测（单发版）：只发一次、max_tokens 压到 8、只带一个占位函数并强制调用。
   *  通道真转发 = 响应里出现 tool_calls；被丢 = 只回文本；报错 = 通道对 tools 处理有问题。
   *  比旧「两发比 token 增量」少一半请求，且判定直接看行为，不再靠推断。 */
  async probeToolOnce(provider, model) {
    const pf = this._fmtOf(provider);
    if (pf === 'anthropic-native') {
      const base = this._claudeBase(provider.baseUrl);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 45000);
      try {
        const r = await fetch(base + '/messages', {
          method: 'POST',
          headers: this._claudeHeaders(this._pickKey(provider) || ''),
          body: JSON.stringify({
            model: model || provider.model,
            max_tokens: 16,
            messages: [{ role: 'user', content: [{ type: 'text', text: '只回一个字：好' }] }],
            tools: [{ name: 'ch_probe', description: '探测通道是否转发工具的占位函数，不会真的执行。', input_schema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } }],
            tool_choice: { type: 'tool', name: 'ch_probe' },
          }),
          signal: ctrl.signal,
        });
        const txt = await r.text();
        let j = null; try { j = JSON.parse(txt); } catch (e) { /* 非 JSON 错误页 */ }
        if (!r.ok) {
          const m = (j && j.error && (j.error.message || j.error.type)) || txt.slice(0, 160) || ('HTTP ' + r.status);
          return { ok: false, detail: 'HTTP ' + r.status + ' — ' + m };
        }
        const arr = Array.isArray(j.content) ? j.content : [];
        const tu = arr.filter(b => b && b.type === 'tool_use')[0];
        if (tu) return { ok: true, detail: '响应带 tool_use（' + (tu.name || '?') + '）' };
        const content = arr.filter(b => b && b.type === 'text').map(b => b.text).join('').trim().slice(0, 60);
        return { ok: false, detail: '只回了文本「' + (content || '（空）') + '」，tools 被丢弃' };
      } finally { clearTimeout(timer); }
    }
    if (pf === 'gemini-native') {
      const base = this._geminiBase(provider.baseUrl);
      const mdl = this._geminiModel(model || provider.model);
      const url = base + '/models/' + encodeURIComponent(mdl) + ':generateContent';
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 45000);
      try {
        const r = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this._pickKey(provider) || '' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: '只回一个字：好' }] }],
            tools: [{ functionDeclarations: [{
              name: 'ch_probe',
              description: '探测通道是否转发函数工具的占位函数，不会真的执行。',
              parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
            }] }],
            generationConfig: { maxOutputTokens: 8 },
            toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['ch_probe'] } },
          }),
          signal: ctrl.signal,
        });
        const txt = await r.text();
        let j = null; try { j = JSON.parse(txt); } catch (e) { /* 非 JSON 错误页 */ }
        if (!r.ok) {
          const m = (j && j.error && (j.error.message || j.error.code)) || txt.slice(0, 160) || ('HTTP ' + r.status);
          return { ok: false, detail: 'HTTP ' + r.status + ' — ' + m };
        }
        const parts = ((((j.candidates || [])[0] || {}).content || {}).parts) || [];
        const fc = parts.filter(p => p && p.functionCall)[0];
        if (fc) return { ok: true, detail: '响应带 functionCall（' + (fc.functionCall.name || '?') + '）' };
        const content = parts.filter(p => p && p.text).map(p => p.text).join('').trim().slice(0, 60);
        return { ok: false, detail: '只回了文本「' + (content || '（空）') + '」，tools 被丢弃' };
      } finally { clearTimeout(timer); }
    }
    const base = (provider.baseUrl || '').replace(/\/+$/, '');
    const url = /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
    const headers = { 'Content-Type': 'application/json' };
    const k = this._pickKey(provider); if (k) headers['Authorization'] = 'Bearer ' + k;
    const body = {
      model: model || provider.model, stream: false, max_tokens: 8,
      messages: [{ role: 'user', content: '只回一个字：好' }],
      tools: [{ type: 'function', function: {
        name: 'ch_probe',
        description: '探测通道是否转发函数工具的占位函数，不会真的执行。',
        parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
      } }],
      tool_choice: { type: 'function', function: { name: 'ch_probe' } },
    };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    try {
      const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
      const txt = await r.text();
      let j = null; try { j = JSON.parse(txt); } catch (e) { /* 非 JSON 错误页 */ }
      if (!r.ok) {
        const m = (j && j.error && (j.error.message || j.error.code)) || txt.slice(0, 160) || ('HTTP ' + r.status);
        return { ok: false, detail: 'HTTP ' + r.status + ' — ' + m };
      }
      const msg = ((j.choices || [])[0] || {}).message || {};
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
        return { ok: true, detail: '响应带 tool_calls（' + ((msg.tool_calls[0].function || {}).name || '?') + '）' };
      }
      const content = String(msg.content || '').trim().slice(0, 60);
      return { ok: false, detail: '只回了文本「' + (content || '（空）') + '」，tools 被丢弃' };
    } finally { clearTimeout(timer); }
  },
  /** 画图：走 OpenAI 兼容的 /images/generations（gpt-image 系列、多数聚合站都认这个）。
   *  返回 { dataUrl, url, revised }：优先 base64（可永久存进附件），没有才回落到临时 URL。 */
  /* 尺寸归一：有的通道只认档位（Seedream 的 1K/2K/4K），有的只认像素（gpt-image 的
     1824x1024 之类）。按模型名把「4K」这类档位翻成像素，免得白白 400 一次 */
  _normImgSize(size, model) {
    const s = String(size || '').trim().replace(/×/g, 'x').replace(/\s+/g, '');
    if (!s) return '';
    const isGpt = /gpt-image|dall-?e/i.test(String(model || ''));
    const px = /^(\d+)x(\d+)$/i.exec(s);
    const k = Number((/^(\d+(?:\.\d+)?)\s*k$/i.exec(s) || [])[1] || 0);
    /* 档位 → 像素：2K=2048、4K=4096。gpt-image / dall-e 只认三档固定尺寸，
       写 2K/4K 也只能出约 1.5K——按横/竖/方挑最接近的一档，至少请求不报错 */
    if (!px && k > 0) return isGpt ? '1536x1024' : (Math.round(k * 1024) + 'x' + Math.round(k * 1024));
    if (isGpt && px) {
      const w = Number(px[1]), h = Number(px[2]);
      return h > w ? '1024x1536' : (w > h ? '1536x1024' : '1024x1024');
    }
    return s;
  },

  async imageGen(provider, model, prompt, opts) {
    const base = (provider.baseUrl || '').replace(/\/+$/, '');
    const url = /\/images\/generations$/.test(base) ? base : base + '/images/generations';
    const headers = { 'Content-Type': 'application/json' };
    const k = this._pickKey(provider);
    if (k) headers['Authorization'] = 'Bearer ' + k;
    const o = opts || {};
    const body = { model: model, prompt: String(prompt || ''), n: 1 };
    const rawSize = String(o.size || '').trim().replace(/×/g, 'x');
    if (rawSize) body.size = this._normImgSize(rawSize, model);
    if (o.quality) body.quality = o.quality;
    /* gpt-image 默认就回 b64_json 且不接受 response_format；老 dall-e 才要显式指定 */
    if (o.format) body.response_format = o.format;
    else if (/grok|imagine|xai/i.test(String(model || ''))) body.response_format = 'b64_json';
    const ctrl = new AbortController();
    /* 出图不设「到点就掐」：高分大图走中转 2~4 分钟很常见，掐断等于白花算力。
       · timeoutSec = 0 → 完全不主动 abort，请求一直挂到通道自己返回（画图工具用这个）
       · 不传 → 15 分钟兜底，防止某个通道彻底不回、连接永远占着 */
    const __sec = o.timeoutSec === 0 ? 0 : (Number(o.timeoutSec) > 0 ? Number(o.timeoutSec) : 900);
    const timer = __sec > 0 ? setTimeout(() => ctrl.abort(), Math.max(10, __sec) * 1000) : null;
    let sizeTry = 0;
    try {
      for (;;) {
        const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
        const txt = await r.text();
        let j = null;
        try { j = JSON.parse(txt); } catch (e) { /* 非 JSON 错误页 */ }
        if (!r.ok) {
          const m = (j && j.error && (j.error.message || j.error.code)) || txt.slice(0, 200) || ('HTTP ' + r.status);
          /* 尺寸被通道拒绝（各家认的写法不一样）：先退回原始写法，再不行去掉 size 重试。
             画一张图要几分钟，不该为了尺寸参数整张作废 */
          const sizeIssue = /size|dimension|resolution|width|height|尺寸|分辨率/i.test(String(m));
          if (body.size && sizeIssue && sizeTry < 2) {
            sizeTry++;
            if (sizeTry === 1 && rawSize && rawSize !== body.size) body.size = rawSize;
            else delete body.size;
            continue;
          }
          throw new Error('HTTP ' + r.status + ' — ' + m);
        }
        const d = ((j && j.data) || [])[0] || {};
        if (d.b64_json) return { dataUrl: 'data:image/png;base64,' + d.b64_json, revised: d.revised_prompt || '' };
        if (d.url) return { url: d.url, revised: d.revised_prompt || '' };
        throw new Error('返回里没有图片数据（该通道可能不支持 /images/generations）');
      }
    } finally { clearTimeout(timer); }
  },

  /* multipart 不被接受时的 JSON 兜底（xAI / Grok Imagine 实测 415）：
     依次试 image / images[] / image_url 三种字段，哪种能出图就用哪种 */
  async _imageEditJson(url, provider, model, prompt, list, o) {
    const headers = { 'Content-Type': 'application/json' };
    const k = this._pickKey(provider);
    if (k) headers['Authorization'] = 'Bearer ' + k;
    const opts = o || {};
    const first = String((list && list[0]) || '');
    if (!first) throw new Error('没有可用的原图数据');
    const size = this._normImgSize(opts.size || '', model);
    const shapes = [
      { model, prompt: String(prompt || ''), n: 1, image: first },
      { model, prompt: String(prompt || ''), n: 1, images: [first] },
      { model, prompt: String(prompt || ''), n: 1, image_url: first },
    ];
    /* xAI 默认回临时外链，国内加载慢还抓不到字节；要 b64 就当场落地、立刻显示 */
    if (/grok|imagine|xai/i.test(String(model || ''))) for (const s of shapes) s.response_format = 'b64_json';
    if (size) for (const s of shapes) s.size = size;
    let lastErr = '';
    for (const body of shapes) {
      try {
        const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
        const txt = await r.text();
        let j = null;
        try { j = JSON.parse(txt); } catch (e) { /* 非 JSON */ }
        if (!r.ok) {
          lastErr = 'HTTP ' + r.status + ' — ' + ((j && j.error && (j.error.message || j.error.code)) || txt.slice(0, 160));
          continue;
        }
        const d = ((j && j.data) || [])[0] || j || {};
        if (d.b64_json) return { dataUrl: 'data:image/png;base64,' + d.b64_json, revised: d.revised_prompt || '' };
        if (d.url) return { url: d.url, revised: d.revised_prompt || '' };
        lastErr = '返回里没有图片数据';
      } catch (e) { lastErr = e.message || String(e); }
    }
    throw new Error(lastErr || 'JSON 兜底也没能出图');
  },

  /** 修图 / 图生图：走 OpenAI 兼容的 /images/edits（multipart），原图和“要怎么改”一起发。
   *  opts: { image: dataURL | httpURL | Blob, images: [同上, …], size, mime, filename, timeoutSec }
   *  images 里多张图时用 image[]（gpt-image 系列的多图参考），单张仍用 image，兼容老通道。
   *  返回结构同 imageGen：{ dataUrl, url, revised } */
  async imageEdit(provider, model, prompt, opts) {
    const base = (provider.baseUrl || '').replace(/\/+$/, '');
    const url = /\/images\/edits$/.test(base) ? base : base + '/images/edits';
    const o = opts || {};
    const list = (Array.isArray(o.images) && o.images.length ? o.images.slice(0, 8) : (o.image ? [o.image] : []))
      .filter(v => !!v);
    if (!list.length) throw new Error('没有可用的原图数据（这张图既没有内嵌数据也取不到）');
    const multi = list.length > 1;
    const fd = new FormData();
    fd.append('model', model);
    fd.append('prompt', String(prompt || ''));
    fd.append('n', '1');
    if (o.size) fd.append('size', this._normImgSize(o.size, model));
    let added = 0;
    for (let i = 0; i < list.length; i++) {
      const blob = await this._imgBlob(list[i], o.mime);
      if (!blob) continue;
      fd.append(multi ? 'image[]' : 'image', blob, (i === 0 && o.filename) || ('image-' + (i + 1) + '.png'));
      added++;
    }
    if (!added) throw new Error('没有可用的原图数据（这张图既没有内嵌数据也取不到）');
    const headers = {};   // multipart 的 Content-Type 要带 boundary，交给浏览器自己写
    const k = this._pickKey(provider);
    if (k) headers['Authorization'] = 'Bearer ' + k;
    const ctrl = new AbortController();
    /* 同 imageGen：修图要多传原图 + 重绘，比纯生成更慢；默认只做 15 分钟兜底 */
    const __sec = o.timeoutSec === 0 ? 0 : (Number(o.timeoutSec) > 0 ? Number(o.timeoutSec) : 900);
    const timer = __sec > 0 ? setTimeout(() => ctrl.abort(), Math.max(10, __sec) * 1000) : null;
    try {
      const r = await fetch(url, { method: 'POST', headers, body: fd, signal: ctrl.signal });
      const txt = await r.text();
      let j = null;
      try { j = JSON.parse(txt); } catch (e) { /* 非 JSON 错误页 */ }
      if (!r.ok) {
        const m = (j && j.error && (j.error.message || j.error.code)) || txt.slice(0, 200) || ('HTTP ' + r.status);
        /* 有的通道（xAI / Grok Imagine 这类）的 edits 端点不收 multipart，直接 415。
           同一条 URL 换 JSON 再试：image / images / image_url 三种字段形状兜一下 */
        if (r.status === 415 || /\b415\b|media type|Unsupported Media/i.test(String(m))) {
          return await this._imageEditJson(url, provider, model, prompt, list, o);
        }
        /* 这个通道只认 imagen 系列：自动换成簇里第一个 imagen 模型重来一次，
           别让用户自己回去翻模型名 */
        if (/only imagen models/i.test(String(m)) && !(o && o._imagenRetry)) {
          const alt = ((provider && provider.models) || []).map(x => x.id).find(id => /imagen/i.test(String(id)));
          if (alt && alt !== model) {
            return await this.imageEdit(provider, alt, prompt, Object.assign({}, o, { _imagenRetry: true }));
          }
        }
        throw new Error('HTTP ' + r.status + ' — ' + m);
      }
      const d = ((j && j.data) || [])[0] || {};
      if (d.b64_json) return { dataUrl: 'data:image/png;base64,' + d.b64_json, revised: d.revised_prompt || '' };
      if (d.url) return { url: d.url, revised: d.revised_prompt || '' };
      throw new Error('返回里没有图片数据（该通道可能不支持 /images/edits 修图）');
    } finally { clearTimeout(timer); }
  },

  /** dataURL / http(s) / Blob → Blob（修图要二进制） */
  async _imgBlob(v, mimeHint) {
    if (!v) return null;
    if (typeof Blob !== 'undefined' && v instanceof Blob) return v;
    const s = String(v);
    if (/^data:/i.test(s)) {
      const comma = s.indexOf(',');
      if (comma < 0) return null;
      const head = s.slice(0, comma), b64 = s.slice(comma + 1);
      if (!/;base64/i.test(head)) return null;
      const mime = (head.match(/data:([^;]+)/i) || [])[1] || mimeHint || 'image/png';
      const bin = atob(b64);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return new Blob([u8], { type: mime });
    }
    if (/^https?:/i.test(s)) {
      const tries = [s, this._viaProxy(s)].filter(Boolean);
      for (const t of tries) {
        try {
          const r = await fetch(t);
          if (r.ok) return await r.blob();
        } catch (e) { /* 直连被墙/被 CORS 挡，换图片代理再试 */ }
      }
      throw new Error('取原图失败（直连和图片代理都取不到）');
    }
    return null;
  },
  /* 境外图床（x.ai / 火山 TOS）直连常被墙或没 CORS：走一层只取图片的公共代理，
     返回的字节带 CORS 头，能转成 dataURL 落本地 */
  _viaProxy(u) {
    const s = String(u || '').replace(/^https?:\/\//i, '');
    return s ? 'https://images.weserv.nl/?url=' + encodeURIComponent(s) : '';
  },

  /** 把 OpenAI 格式 tools 转成 Gemini 原生 functionDeclarations（纯函数，不发请求）。
   *  Gemini 的 Schema 只吃 OpenAPI 3.0 的精简子集：类型名大写，不认
   *  additionalProperties / $schema / default / anyOf / oneOf / allOf / $ref，
   *  且 properties:{} 空对象会被拒（400 INVALID_ARGUMENT）。
   *  这条消毒只在「原生 Gemini 通道」用；OpenAI 兼容通道继续原样发 tools。 */
  toGeminiTools(tools) {
    const TYPE = { object:'OBJECT', string:'STRING', number:'NUMBER', integer:'INTEGER', boolean:'BOOLEAN', array:'ARRAY' };
    const clean = (sc) => {
      if (!sc || typeof sc !== 'object') return { type: 'OBJECT' };
      const out = { type: TYPE[String(sc.type || 'object').toLowerCase()] || 'OBJECT' };
      if (typeof sc.description === 'string' && sc.description) out.description = sc.description;
      if (Array.isArray(sc.enum) && sc.enum.length) out.enum = sc.enum.map(String);
      if (out.type === 'ARRAY' && sc.items) out.items = clean(sc.items);
      if (sc.properties && typeof sc.properties === 'object') {
        const props = {};
        for (const k of Object.keys(sc.properties)) props[k] = clean(sc.properties[k]);
        if (Object.keys(props).length) out.properties = props;   // 空对象干脆不写
      }
      if (Array.isArray(sc.required) && sc.required.length) {
        out.required = sc.required.filter(r => !out.properties || out.properties[r]);
      }
      if (!out.required || !out.required.length) delete out.required;
      return out;
    };
    const decls = (tools || []).filter(t => t && t.type === 'function' && t.function && t.function.name)
      .map(t => {
        const f = t.function;
        const d = { name: f.name, description: String(f.description || f.name) };
        const p = clean(f.parameters);
        /* 无参数函数：Gemini 允许省略 parameters；带上 TYPE:OBJECT + 无 properties 反而容易被拒 */
        if (p.properties) d.parameters = p;
        return d;
      });
    return { tools: [{ functionDeclarations: decls }] };
  },

  /** 拉取模型列表（OpenAI 形状 /data 与 Gemini 原生 /models 两种都认）
   *  地址只填到域名时按「格式」自动补齐路径：写 /gemini/v1 还是 /v1beta/openai
   *  各家不一样，让用户自己记等于逼他背路由；这里试出来之后回写到 provider.baseUrl，
   *  界面上的地址栏会跟着变，聊天也就用同一个前缀了。 */
  async listModels(provider) {
    const raw = String(provider.baseUrl || '').trim().replace(/\/+$/, '');
    if (!raw) throw new Error('API 地址为空');
    const once = async (base, ms) => {
      const url = /\/models$/.test(base) ? base : base + '/models';
      const headers = {};
      const k3 = this._pickKey(provider); if (k3) headers['Authorization'] = 'Bearer ' + k3;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), ms);
      let res;
      try {
        res = await fetch(url, { headers, signal: ctrl.signal });
      } catch (e) {
        throw new Error(e.name === 'AbortError' ? '请求超时（' + Math.round(ms / 1000) + ' 秒），上游模型清单一直没回' : e.message);
      } finally { clearTimeout(timer); }
      if (!res.ok) {
        let detail = '';
        try { detail = (await res.text()).slice(0, 300); } catch (e) { /* ignore */ }
        const err = new Error(`HTTP ${res.status}${detail ? ' — ' + detail : ''}`);
        err.status = res.status;
        throw err;
      }
      const j = await res.json();
      /* Gemini 原生回 name:'models/xxx'，去掉前缀才和聊天时填的 ID 对得上 */
      return ((j.data || j.models || [])).map(m => String((m && (m.id || m.name)) || m || '').replace(/^models\//, '')).filter(Boolean);
    };
    /* 60 秒：中转网关冷启要现去上游拉一遍模型清单（实测 14 秒），
       免费层排队还会更久；15 秒会把「慢」误报成「用不了」 */
    try { return await once(raw, 60000); } catch (e) {
      if (e.status !== 404) throw e;
      /* 404：先看是不是只写了域名。带路径的 404 说明路径本身错了，不猜 */
      let bare = false;
      try { const u = new URL(raw); bare = (u.pathname === '/' || u.pathname === ''); } catch (e2) { bare = false; }
      if (!bare) throw new Error(e.message + '（地址里带了路径但没这个端点，检查一下 /v1 这类版本段）');
      const cands = {
        'gemini-native': ['/gemini/v1beta', '/v1beta'],
        'anthropic-native': ['/claude/v1', '/v1'],
        openai: ['/gpt/v1', '/v1'],
      }[provider.fmt || 'openai'] || ['/v1'];
      for (const suf of cands) {
        try {
          const list = await once(raw + suf, 20000);
          provider.baseUrl = raw + suf;   // 补齐结果回写，界面与聊天都跟着用
          return list;
        } catch (e3) { /* 换下一个候选路径 */ }
      }
      throw new Error(e.message + '（地址可能少了版本路径：一般要写到 /v1；走自建网关还要带入口，如 /gemini/v1、/gpt/v1、/claude/v1）');
    }
  },

  /* ---- 本地能力接口（桌面版 exe 提供 /local/*，参数与输出走 base64）---- */
  _b64e(s) { return btoa(unescape(encodeURIComponent(s))); },
  _b64d(s) { try { return decodeURIComponent(escape(atob(s))); } catch (e) { return ''; } },
  async local(api, body) {
    const r = await fetch('/local/' + api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return r.json();
  },
  async localShell(command, timeoutSec) {
    const j = await this.local('shell', { command: this._b64e(command), timeout: this._b64e(String(timeoutSec || 120)) });
    if (j.ok) { j.stdout = this._b64d(j.stdoutB64 || ''); j.stderr = this._b64d(j.stderrB64 || ''); }
    return j;
  },
  async localRead(path, roots) {
    const j = await this.local('read', { path: this._b64e(path), roots: this._b64e(roots.join('\n')) });
    if (j.ok) j.content = this._b64d(j.contentB64 || '');
    return j;
  },
  async localWrite(path, content, append, roots) {
    return this.local('write', { path: this._b64e(path), content: this._b64e(content), append: append ? '1' : '', roots: this._b64e(roots.join('\n')) });
  },
  async localList(path, roots) {
    const j = await this.local('list', { path: this._b64e(path), roots: this._b64e(roots.join('\n')) });
    if (j.ok) { try { j.entries = JSON.parse(this._b64d(j.entriesB64 || '[]')); } catch (e) { j.entries = []; } }
    return j;
  },
  /* 跑一段 Python 3：服务端落临时 .py 再执行，多行中文/引号不用转义 */
  async localPy(code, timeoutSec) {
    const j = await this.local('py', { code: this._b64e(code), timeout: this._b64e(String(timeoutSec || 120)) });
    if (j.ok) { j.stdout = this._b64d(j.stdoutB64 || ''); j.stderr = this._b64d(j.stderrB64 || ''); }
    return j;
  },
  /* 把允许目录同步到服务端上限文件 local-roots.txt */
  async localSetRoots(txt) {
    return this.local('roots', { roots: this._b64e(txt || '') });
  },


  /* ---- MCP 桥接口（exe /mcp/*，stdio 服务器）---- */
  async mcpStart(srv) {
    const r = await fetch('/mcp/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: srv.id, command: this._b64e(srv.command || ''), args: this._b64e(srv.args || '') }) });
    return r.json();
  },
  async mcpStop(id) {
    const r = await fetch('/mcp/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
    return r.json();
  },

  /* AstrBot Python 插件宿主（pyhost） */
  async pyStart(id) {
    const r = await fetch('/py/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
    return r.json();
  },
  async pyStop(id) {
    const r = await fetch('/py/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
    return r.json();
  },
  async mcpCall(id, tool, argsJson) {
    const r = await fetch('/mcp/call', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, tool: this._b64e(tool), args: this._b64e(argsJson) }) });
    return r.json();
  },


};
