/* ===== 根应用：底部 Tab 导航 / 数据装载 / 全局注入 ===== */

const DEFAULT_SETTINGS = {
  theme: 'light',
  userNick: '我',
  userEmoji: '',
  userAvatar: '',
  uiFont: '',                         // 全局字体：Windows 已安装字体的名称（设置>设置 里填）
  uiFontData: null,                   // 全局字体：拖进拼图的字体文件元信息 {name,size}（二进制在 IndexedDB）
  uiGlyphPatch: null,                 // 字符补丁：缺字拓展字体元信息 {name,size}（二进制在 IndexedDB）
  uiFontScale: 1,                     // 界面字号倍率（0.8~1.4）：只动字、不动布局
  uiPadX: 0,                          // 消息区左右额外留白（px，可负）
  uiPadY: 0,                          // 消息之间上下额外间距（px，可负）
  groupMaxReplies: 3,
  imgKeepCount: 2,                  // 最多保留最近 N 条带图消息携带原图，更早的进入消费制（省 token，靠看图槽转述兜底）
  visionMaxTokens: 0,               // 看图转述的输出上限；0 = 不限（thinking 模型的思考预算也算输出，固定上限会逼它交白卷）
  plugins: {},                      // 本地插件启用状态 {id: true/false}
  mcpServers: [],                   // MCP 服务器列表 [{id,name,command,args,enable}]
  pins: { items: [] },              // 第二窗口置顶栏，按序 [{type:'conv'|'page'|'shrine', id}]
  containers: [],                   // 容器：Agent 与工具 + 上下文管理 的命名快照 [{id,name,ai:{...}}]
  devTools: false,                    // 开发者模式：右键任意处出「更多」（检查消息 / 打开源码）
  randAlgo: 'shaped',                 // 随机种子团：Clockwork 作息随机 / 心核日记共用的每日时刻表算法
  devSrcRoot: '',                     // 源码根目录（留空 = 自动取运行中的 exe 旁 app\\）
  devEditor: '',                      // 打开源码用的编辑器命令（如 code / notepad，留空 = 系统默认）
  ai: {
    enable: true, defaultProviderId: '',
    contextStrategy: 'truncate',        // truncate=截断 | compress=LLM摘要压缩
    maxContextLength: -1,               // 最多保留对话轮数，-1 不限
    dequeueContextLength: 1,            // 轮数超限一次丢弃轮数
    contextWindowFallback: 128000,      // 窗口兜底值
    compressProviderId: '',             // 压缩模型提供商，空=当前对话模型
    compressModel: '',                  // 压缩模型（具体模型 id），空=用该提供商的默认模型
    compressKeepRatio: 0.15,            // 旧字段：已不参与计算（保留只为兼容老配置）
    /* 压缩方式：drop = 抛弃+压缩（摘要计入 N+X，量始终锁在 N+X）
       merge = 只压缩（摘要挂在预算外，量 = N+X+Z，Z 是摘要，越记越模糊但缓慢增长） */
    compressMode: 'drop',
    compressN: 0,                       // 上下文窗口 N（tokens，0 = 按模型窗口自动）
    compressX: 8000,                    // 允许溢出 X（tokens）：总 tokens 到 N+X 就压一次
    compressKeepRounds: 12,             // 压缩后保留最近多少轮原文（K）；超出预算时会继续多压
    compressPrompt: '',                 // 压缩提示词，空=内置默认
    maxAgentStep: 4,                    // 单次规定最多工具调用轮数（每次 open/grant 的上限）
    maxAgentGrants: 2,                  // 最大规定次数：一轮回复里最多能追加几次轮数额度
    toolsDepth: 1,                      // 工具下发深度：1=全量平铺 2=归属→整组 3=收纳箱→归属→单个
    toolsMode: 'bundle',                // 旧字段，仅为兼容（depth 有值时不读它）
    toolCallTimeout: 120,               // 工具调用超时（秒，预留）
    firstByteTimeout: 45,               // 首字等待超时（秒，从发出请求开始计时）
    streamIdleTimeout: 30,              // 流式字符间隔超时（秒，每出现新字符重置）
    streamingResponse: true,            // 流式输出
    displayReasoningText: true,         // 显示思考链
    showToolUseStatus: true,            // 显示工具调用详情
    showSuggestedQuestions: true,       // 显示引导回复（suggested_questions 建议条）
    /* 在场感知：把「此刻」送进系统提示（时间/前台窗口/空闲/电量）。
       代码已就绪但默认不装载——必须由用户在设置里亲手勾选（awarenessExplicit）才生效，
       否则历史配置里遗留的 true 会让它偷偷跑起来 */
    awareness: false,
    awarenessExplicit: false,           // 用户是否亲手开过这个开关
    thinkDock: 'inline',                // 思考链/工具调用位置：inline=消息内，left=消息左侧栏
    thinkAutoOpen: true,                // 左侧栏默认展开（手动收起后会记住，下次不再主动展开）
    thinkSideW: 232,                    // 左侧栏宽度（拖动头像中心虚线调整，120~420）
    thinkHidden: false,                 // 右键虚线/分割线：临时把思考链与工具调用藏起来
    datetimeSystemPrompt: true,         // 注入当前时间
    promptPrefix: '{{prompt}}',         // 用户提示词模板
    replyPrefix: '',                    // 回复前缀
    groupIdentifier: true,              // 群聊注入伙伴名字前缀
    segmentedReply: { enable: false, regex: '.*?[。？！~…]+|.+$', wordsCountThreshold: 150 },
    safety: { enable: false, keywords: '', alsoUseInResponse: false },
    localTools: {
      enable: false,                       // 本地能力总开关（shell / 文件，需桌面版 exe）
      roots: '',  // 文件工具允许的目录，每行一个（首次使用时在配置中心填写）
    },
  },
};

const store = Vue.reactive({
  page: 'chat',
  shrineItems: [],         // 祂居入口（Aegeansea 插件注册，跨页共享）
  memobookOpen: false,     // 记忆册浮层（不占页面路由，背后保留主界面）
  settings: Object.assign({}, DEFAULT_SETTINGS),
  providers: [],
  companions: [],
  conversations: [],
  trash: [],               // 回收箱：{conv, deletedAt}
  archive: [],             // 归档：{conv, archivedAt} 不在会话列表，但完整保留
  activeConvId: null,
  _toolBack: false,        // 从聊天「常用工具」跳到别的页面：那边的关闭动作直接回原会话
  pendingChat: null,
  focusProvider: null,     // 跨页定位：{ providerId, modelId }，模型簇页打开时消费一次
  compDraft: null,         // 伙伴编辑草稿：点插头跳去模型簇再回来时，把没保存的表单接上
  drawerRequest: false,   // 从导航点「首页」回来时，让会话页展开托盘
  devEditMsg: '',         // 开发者模式：待检查的消息 id
  toastMsg: null,
  confirmDlg: null,   // 应用内确认弹窗 {msg, resolve}
  toastTimer: null,
  loaded: false,
  // 插件系统（puzzle 目录）
  plugins: [],        // 服务端扫描结果
  /* 祂居插件（Aegeansea 那套）：脚本由 index.js + manifest 动态注入，不在 exe 的扫描列表里，
     但用户希望在插件管理里也能看见、能开关，所以注册时同步一份轻量摘要到这里 */
  shrinePlugins: [],
  toolCtnPreview: '',  // 容器页点「预览工具」时带到插件板的容器 id（消费后清空）
  toolCtnFrom: '',     // 从哪个页面跳来插件板（用于「返回」）
  loadedPlugins: {},  // 已注入脚本的插件 id
  // MCP 运行态
  mcpTools: {},       // serverId → [{name,description,inputSchema}]
  mcpRunning: [],     // 运行中的 serverId
  // 全局运行日志（console/fetch/未捕获错误自动汇入）
  logs: [],
  /* 会话背景：convId → { url, opacity }。图来自画墙（引用，不另存一份字节），
     由 Mindcore 写在 localStorage 的 ae.mindcore.bg.v1 里，这里只是渲染用的缓存 */
  chatBg: {},
  showLogs: false,
  // 第二窗口（分屏）：on 开关 / page 当前视图 / width 左侧宽度百分比（默认收起）
  split: { on: false, page: 'chat', width: 46 },
  log(msg, level = 'info') {
    this.logs.push({ t: Date.now(), level, msg: String(msg).slice(0, 500) });
    if (this.logs.length > 300) this.logs.splice(0, this.logs.length - 300);
  },

  async load() {
    const [settings, providers, companions, convs, trash, archive] = await Promise.all([
      DB.kvGet('settings', null),
      DB.kvGet('providers', []),
      DB.kvGet('companions', []),
      DB.getAllConvs().catch(() => []),
      DB.kvGet('trash', []),
      DB.kvGet('archive.index', []),
    ]);
    if (settings) Object.assign(this.settings, settings);
    // 嵌套 ai 配置深合并：默认值 + 已存配置 + 子对象逐项合并
    this.settings.ai = Object.assign({}, DEFAULT_SETTINGS.ai, settings && settings.ai ? settings.ai : {});
    this.settings.ai.segmentedReply = Object.assign({}, DEFAULT_SETTINGS.ai.segmentedReply, this.settings.ai.segmentedReply || {});
    this.settings.ai.safety = Object.assign({}, DEFAULT_SETTINGS.ai.safety, this.settings.ai.safety || {});
    this.settings.ai.localTools = Object.assign({}, DEFAULT_SETTINGS.ai.localTools, this.settings.ai.localTools || {});
    /* 在场感知暂不装载：老库里可能存着 awareness:true（默认值曾为 true），
       只要用户没亲手勾过，一律压回 false——避免"我没开它却在读我窗口" */
    if (!this.settings.ai.awarenessExplicit) this.settings.ai.awareness = false;
    if (!this.settings.pins || !Array.isArray(this.settings.pins.items)) this.settings.pins = { items: [] };
    this.providers = (providers || []).map(p => {
      // 簇化迁移：旧单 Key 提供商 → keys 数组；旧 model 字符串 → models 条目数组
      if (!Array.isArray(p.keys)) p.keys = p.apiKey ? [p.apiKey] : [];
      if (!Array.isArray(p.models)) {
        p.models = p.model ? [{ id: p.model, enable: true, vision: false, tools: true, contextWindow: '', temperature: '', maxTokens: '', timeout: '', retries: '' }] : [];
      }
      if (!p.name) p.name = p.model || '未命名簇';
      /* 一次性清理：历史遗留的未启用拉取模型直接抛弃（手动添加的不动） */
      const kept = (p.models || []).filter(m => m.enable !== false || m._manual);
      if (kept.length !== (p.models || []).length) { p.models = kept; this._providersDirty = true; }
      return p;
    });
    if (this._providersDirty) { this.saveProviders(); this._providersDirty = false; }
    this.companions = companions || [];
    // 按 id 去重（历史重复导入产生的同 id 会话只保留消息最多的一份），并清理库内冗余副本
    const seen = new Map();
    for (const c of convs || []) {
      const prev = seen.get(c.id);
      if (!prev) { seen.set(c.id, c); continue; }
      if ((c.messages || []).length > (prev.messages || []).length) {
        DB.deleteConv(prev.id); seen.set(c.id, c);
      } else DB.deleteConv(c.id);
    }
    this.conversations = [...seen.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    /* 一次性迁移：历史「重新生成」堆出的多层分支会把视图跳到被截断的短列表（看着像回到很多条以前）。
       启动时把每个会话的所有分支消息按 id 去重、按时间合并回主线，分支原件备份到 kv，
       然后清掉 branches/curBranch——会话从此是一条完整直线。 */
    try {
      const backup = (await DB.kvGet('branches.backup.v1', {})) || {};
      let fixed = 0;
      for (const c of this.conversations) {
        const bs = c.branches;
        if (!bs || !Object.keys(bs).length) continue;
        backup[c.id] = bs;                       // 原件留底，万一要翻旧版本
        const map = new Map();
        const add = ms => (ms || []).forEach(m => { const k = m.id || ('x' + (m.ts || 0) + Math.random()); if (!map.has(k)) map.set(k, m); });
        add(c.messages);
        for (const k in bs) add(bs[k].messages);
        c.messages = [...map.values()].sort((a, b) => (a.ts || 0) - (b.ts || 0));
        delete c.branches;
        delete c.curBranch;
        DB.putConv(c);
        fixed++;
      }
      if (fixed) { await DB.kvSet('branches.backup.v1', backup); store.log('[分支合并] ' + fixed + ' 个会话的分支已并回主线，原件已备份'); }
    } catch (e) { console.warn('[分支合并] 失败', e); }
    // 会话自定义顺序迁移：convOrder 缺失时按更新时间倒序初始化；新会话补入、已删会话移除
    let ord = this.settings.convOrder || [];
    const ids = this.conversations.map(c => c.id);
    ord = ord.filter(id => ids.includes(id));
    ids.forEach(id => { if (!ord.includes(id)) ord.push(id); });
    this.settings.convOrder = ord;
    this.saveSettings();
    // 序列号：为缺失 seq 的会话按创建时间顺序补号，并同步计数器
    let mx = Number(this.settings.seqCounter) || 0;
    [...this.conversations].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)).forEach(c => {
      if (!c.seq) { c.seq = ++mx; DB.putConv(c); }
    });
    if (mx !== (Number(this.settings.seqCounter) || 0)) { this.settings.seqCounter = mx; this.saveSettings(); }
    this.trash = trash || [];
    this.archive = archive || [];
    // 打开 exe 进入首页（首页 = 无选中会话的会话页），不自动拉起最近会话
    // 视图记忆：重载后停留在原页面，不回到首页
    try {
      const saved = localStorage.getItem('ch.page');
      if (saved === 'chat' || NAV.some(n => n.id === saved)) this.page = saved;
    } catch (e) { /* 忽略 */ }
    this.loaded = true;
    this.applyGlobalFont();
    this.applyGlyphPatch();
  },

  saveSettings() { return DB.kvSet('settings', JSON.parse(JSON.stringify(this.settings))); },
  /* ---------- 界面微调：字号倍率 + 左右/上下间距 ----------
     全站字号都是写死的 px（534 处），改根字号没用。这里直接按倍率重写每条规则里的 font-size，
     基准值第一次扫到时记在 WeakMap 里，之后都从基准乘法算——反复调不会越乘越小/越大。 */
  _fsBase: null,
  _scaleFontRules(k) {
    if (!this._fsBase) this._fsBase = new WeakMap();
    const base = this._fsBase;
    for (const ss of document.styleSheets) {
      let rules; try { rules = ss.cssRules; } catch (e) { continue; }   // 跨域表跳过
      if (!rules) continue;
      for (const r of rules) {
        const st = r && r.style;
        if (!st || !st.fontSize || !/px$/.test(st.fontSize)) continue;
        let f0 = base.get(r);
        if (f0 == null) { f0 = parseFloat(st.fontSize); if (!f0) continue; base.set(r, f0); }
        st.fontSize = (f0 * k).toFixed(2) + 'px';
      }
    }
  },
  /* 字号倍率 + 间距变量一起落地；设置页每次拖动都会调它 */
  applyUiTuning() {
    const st = this.settings || {};
    const k = Math.min(1.4, Math.max(0.8, Number(st.uiFontScale) || 1));
    const px = Math.max(-20, Math.min(60, Number(st.uiPadX) || 0));
    const py = Math.max(-12, Math.min(40, Number(st.uiPadY) || 0));
    const root = document.documentElement;
    root.style.setProperty('--ui-pad-x', px + 'px');
    root.style.setProperty('--ui-pad-y', py + 'px');
    try { this._scaleFontRules(k); } catch (e) { /* 样式表读不到就不缩放，别影响界面 */ }
  },
  /* 全局字体：设置>设置 里填系统字体名，或把字体文件拖进拼图（二进制存 IndexedDB），整个应用生效 */
  async applyGlobalFont() {
    try {
      const name = String(this.settings.uiFont || '').trim();
      const root = document.documentElement;
      const stack = [];
      /* 拖进拼图的字体文件：二进制存 IndexedDB，用 FontFace 注册（无 CORS 问题）。
         注册成功后立刻丢掉几 MB 的 ArrayBuffer 引用，别让它常驻内存。 */
      if (!this._fontReady) {
        const data = await DB.kvGet('uiFontData', null);
        if (data && data.data) {
          try {
            const face = new FontFace('CHUserFont', data.data);
            await face.load();
            document.fonts.add(face);
            this._fontReady = true;
          } catch (e) { /* 文件损坏 / 格式不支持则跳过 */ }
        }
      }
      if (this._fontReady) stack.push("'CHUserFont'");
      if (name) stack.push("'" + name.replace(/['"]/g, '') + "'");
      if (stack.length) root.style.setProperty('--ch-font', stack.join(', '));
      else root.style.removeProperty('--ch-font');
    } catch (e) { /* 字体失败不影响启动 */ }
  },
  /* 字符补丁：Win10 缺的新字符（🩵🤍🩷🩶）由一份补丁字体兜底。
     和全局字体同一套：二进制存 IndexedDB，FontFace 注册，靠 --ch-glyph 挂在字体栈末尾。 */
  async applyGlyphPatch() {
    try {
      const root = document.documentElement;
      if (!this._patchReady) {
        const data = await DB.kvGet('uiGlyphPatchData', null);
        if (data && data.data) {
          try {
            const face = new FontFace('CHGlyphPatch', data.data);
            await face.load();
            document.fonts.add(face);
            this._patchReady = true;
          } catch (e) { /* 文件损坏 / 格式不支持则跳过 */ }
        }
      }
      if (this._patchReady) root.style.setProperty('--ch-glyph', "'CHGlyphPatch'");
      else root.style.removeProperty('--ch-glyph');
    } catch (e) { /* 补丁失败不影响启动 */ }
  },
  saveProviders() { return DB.kvSet('providers', JSON.parse(JSON.stringify(this.providers))); },
  saveCompanions() { return DB.kvSet('companions', JSON.parse(JSON.stringify(this.companions))); },
  /* 会话背景：从 Mindcore 的记录里取（convId → 画墙那张图的引用），
     字节在统一资源库，按 seq/hash 回填成 data URL 后放进 store.chatBg 供渲染。
     取不到（图被删了）就什么都不画，不报错、不占位。 */
  async loadChatBg(convId) {
    if (!convId) return;
    if (this.chatBg[convId]) return;          // 已经有就不重复取
    let rec = null;
    try {
      const map = JSON.parse(localStorage.getItem('ae.mindcore.bg.v1') || '{}');
      rec = (map && typeof map === 'object') ? map[convId] : null;
    } catch (e) { rec = null; }
    if (!rec) return;
    let url = '';
    try {
      if (rec.seq && DB.assetBySeq) {
        const a = await DB.assetBySeq(rec.seq);
        url = (a && a.data) || '';
      }
      if (!url && rec.hash && DB._assetByHash) {
        const a = await DB._assetByHash(rec.hash);
        url = (a && a.data) || '';
      }
    } catch (e) { url = ''; }
    if (!url) return;
    this.chatBg = Object.assign({}, this.chatBg, { [convId]: { url, opacity: Number(rec.opacity) || 0.18 } });
  },
  saveTrash() { return DB.kvSet('trash', JSON.parse(JSON.stringify(this.trash))); },
  saveArchive() { return DB.kvSet('archive.index', JSON.parse(JSON.stringify(this.archive))); },
  // 分配下一个会话序列号（唯一、递增、持久）
  nextSeq() {
    this.settings.seqCounter = (Number(this.settings.seqCounter) || 0) + 1;
    this.saveSettings();
    return this.settings.seqCounter;
  },
});

/* ===== 插件系统：puzzle 目录（exe 端扫描识别），window.CH 为插件注册 API =====
 * 插件 API：CH.register({
 *   id, name, version, desc,
 *   config:   [{ key, label, type:'text|number|switch', default }],   // 声明配置项 → 插件页自动渲染表单
 *   commands: [{ name, alias:[], desc, run(args, ctx) }],             // 聊天指令 /name
 *   tools:    [{ name, desc, parameters, run(args) }],                // 模型可调用工具
 *   onSend(e), onReply(m), onLoad()
 * })
 * 管理数据存 settings.plugins[id] = { enable, config:{}, cmdOff:{}, cmdAlias:{} }
 */
const CH = {
  defs: [],
  register(def) {
    if (!def || !def.id) return;
    this.defs = this.defs.filter(d => d.id !== def.id);
    this.defs.push(def);
    /* 后端只扫描文件不解析 JS：把插件声明的版本号回填到扫描列表，供插件板显示 */
    if (def.version) {
      const meta = (store.plugins || []).find(p => p.id === def.id);
      /* 声明版本是活的（JS 是唯一真源，exe 扫描不解析 JS）：
         只要声明变了就覆盖扫描列表里的旧值，否则版本号永远卡在首次记录的那个 */
      if (meta && meta.version !== def.version) meta.version = def.version;
    }
    store.log(`插件已注册：${def.name || def.id} v${def.version || '?'}（配置项 ${(def.config || []).length}）`, 'info');
    /* 同步一份摘要给插件管理页：祂居插件（Aegeansea）不在 exe 扫描列表里，
       以前在「插件管理」里完全看不见，用户没法开关也没法确认它活着 */
    try {
      const list = store.shrinePlugins || (store.shrinePlugins = []);
      const row = {
        id: def.id,
        name: def.name || def.id,
        desc: def.desc || '',
        version: def.version || '',
        kind: 'shrine',
        builtin: true,
        ghost: true,
        entry: '',
        tools: (def.tools || []).length,
      };
      const i = list.findIndex(x => x.id === def.id);
      if (i >= 0) list.splice(i, 1, row); else list.push(row);
    } catch (e) { /* 插件板不可用时忽略 */ }
    try { def.onLoad && def.onLoad(); } catch (e) { console.error('插件 onLoad 出错', def.id, e); }
  },
  defOf(id) { return this.defs.find(d => d.id === id) || null; },
  /* 插件往系统提示里塞的话：只收启用中的插件，且插件自己要声明 sysNote(comp)。
     用途是告诉 AI「你手边有什么」——不知道有抽屉，就不会想起来去翻。 */
  sysNotes(comp) {
    const out = [];
    for (const d of this.defs) {
      if (!d || typeof d.sysNote !== 'function') continue;
      try {
        if (!this.isEnabled(d.id)) continue;
        const s = d.sysNote(comp);
        if (s && String(s).trim()) out.push(String(s).trim());
      } catch (e) { /* 单个插件出错不影响整段提示 */ }
    }
    return out.join('\n\n');
  },
  /* ---- 管理数据（旧布尔格式自动升级）---- */
  cfg(id) {
    store.settings.plugins = store.settings.plugins || {};
    let v = store.settings.plugins[id];
    if (v === true || v === false || v == null) {
      // 默认值：内置插件默认启用，下载插件默认停用；显式布尔值沿用用户选择
      const meta = (store.plugins || []).find(p => p.id === id);
      let defOn = !!(meta && meta.builtin);
      // Aegeansea 插件不在 ScanPuzzle 列表里，取不到 meta，按清单默认启用，
      // 否则 store.load() 覆盖 settings 后会被判成“未启用”而屏蔽工具
      if (!defOn) {
        try { defOn = !!(window.AE && (window.AE.defs || []).some(d => d.id === id)); } catch (e) { /* 忽略 */ }
      }
      v = { enable: v === false ? false : (v === true ? true : defOn) };
    }
    v.config = v.config || {}; v.cmdOff = v.cmdOff || {}; v.cmdAlias = v.cmdAlias || {};
    store.settings.plugins[id] = v;
    return v;
  },
  isEnabled(id) { return this.cfg(id).enable !== false; },
  setEnabled(p, on) {
    this.cfg(p.id).enable = on; store.saveSettings();
    /* 祂居插件：脚本由 Aegeansea 引导注入，这里只切开关。若走 inject 会拿空 entry 发请求 404 */
    if (p && p.ghost) return;
    if (on) {
      if (p.kind === 'astrbot') this.startRemote(p); else this.inject(p);
    } else if (p.kind === 'astrbot') {
      this.defs = this.defs.filter(d => d.id !== p.id);
      API.pyStop(p.id).catch(() => {});
    }
  },
  /* configOf(id[, comp])：传伙伴且该伙伴绑定了容器时，容器内保存的插件配置覆盖全局值 */
  configOf(id, comp) {
    const def = this.defOf(id); const out = {}; const c = this.cfg(id).config;
    for (const f of ((def && def.config) || [])) out[f.key] = c[f.key] !== undefined ? c[f.key] : f.default;
    if (comp && comp.containerId) {
      const ct = CTN.get(comp.containerId);
      const ov = ct && ct.plugins && ct.plugins[id];
      if (ov) for (const k in ov) out[k] = ov[k];
    }
    return out;
  },
  setConfig(id, key, val) { this.cfg(id).config[key] = val; store.saveSettings(); this.pushRemoteConfig(id); },
  toggleCmd(id, name) { const c = this.cfg(id); c.cmdOff[name] = !c.cmdOff[name]; store.saveSettings(); },
  setAlias(id, name, alias) { this.cfg(id).cmdAlias[name] = (alias || '').trim(); store.saveSettings(); },
  /* ---- 指令 ---- */
  commands(comp) {
    const list = [];
    for (const d of this.defs) {
      if (!this.isEnabled(d.id)) continue;
      if (comp && !this.allowedFor(comp, d.id)) continue;
      if (!this.enabledIn(comp, d.id)) continue;
      const c = this.cfg(d.id);
      for (const x of (d.commands || [])) {
        if (c.cmdOff[x.name]) continue;
        const alias = (c.cmdAlias[x.name] || x.alias || [])[0];
        list.push({ name: x.name, alias: x.alias || [], aliasOf: alias, desc: x.desc || '', hash: !!x.hash, run: x.run, _from: d.id, _plugin: d.name || d.id });
      }
    }
    return list;
  },
  /* ---- 伙伴白名单：comp.plugins 为空 = 全部启用插件可用 ---- */
  allowedFor(comp, pluginId) { return !comp || !comp.plugins || !comp.plugins.length || comp.plugins.includes(pluginId); },
  /* 容器级插件开关：伙伴所用容器里未勾选的插件不参与 */
  enabledIn(comp, id) {
    if (!comp || !comp.containerId) return true;
    let ct = null;
    try { ct = CTN.get(comp.containerId); } catch (e) { ct = null; }
    return !(ct && ct.pluginOn && ct.pluginOn[id] === false);
  },
  /* 单个函数的层级：group = 随归属下发 / tool = 三段式 open 工具时下发 / none = 不下发 */
  toolLayer(id, name) {
    const c = this.cfg(id);
    const v = (c.toolLayer || {})[name];
    if (v === 'group' || v === 'tool' || v === 'none') return v;
    return (c.toolOff || {})[name] ? 'none' : 'tool';
  },
  setToolLayer(id, name, layer) {
    const c = this.cfg(id);
    c.toolLayer = c.toolLayer || {};
    c.toolOff = c.toolOff || {};
    if (layer === 'group' || layer === 'tool') {
      c.toolLayer[name] = layer;
      delete c.toolOff[name];
    } else {
      c.toolLayer[name] = 'none';
      c.toolOff[name] = true;
    }
  },
  toolOff(id, name) { return this.toolLayer(id, name) === 'none'; },
  setToolOff(id, name, off) { this.setToolLayer(id, name, off ? 'none' : 'tool'); },
  /* 全站统一插件配色：按插件注册顺序取色，插件版与函数树共用同一份 */
  colorOf(id) {
    const list = [];
    const seen = new Set();
    const push = (pid) => { if (pid && !seen.has(pid)) { seen.add(pid); list.push(pid); } };
    for (const d of (this.defs || [])) push(d.id);
    for (const p of (store.plugins || [])) push(p.id);
    for (const p of (store.shrinePlugins || [])) push(p.id);
    let i = list.indexOf(id);
    if (i < 0) i = 0;
    const h = [0, 30, 55, 120, 180, 220, 280][i % 7];
    return {
      background: `hsla(${h}, 78%, 88%, .9)`,
      color: `hsl(${h}, 62%, 30%)`,
      accent: `hsl(${h}, 72%, 58%)`,
    };
  },
  tools(comp) {
    const t = [];
    for (const d of this.defs) {
      if (!this.isEnabled(d.id) || !this.allowedFor(comp, d.id) || !this.enabledIn(comp, d.id)) continue;
      for (const x of (d.tools || [])) {
        if (this.toolLayer(d.id, x.name) === 'none') continue;
        t.push(Object.assign({ _from: d.name || d.id, _layer: this.toolLayer(d.id, x.name) }, x));
      }
    }
    return t;
  },
  async execTool(name, args) {
    for (const d of this.defs) for (const x of (d.tools || [])) if (x.name === name) {
      if (this.toolOff(d.id, name)) return '插件工具已关闭：' + name;
      try { return String(await x.run(args || {})); }
      catch (e) { return '插件工具执行出错：' + e.message; }
    }
    return '插件工具不存在：' + name;
  },
  emit(hook, payload) {
    for (const d of this.defs) {
      try { const fn = d[hook]; if (fn) fn(payload); }
      catch (e) { console.error('插件 hook 出错', d.id, hook, e); }
    }
  },
  /* ---- 目录扫描与注入 ---- */
  async scan() {
    try {
      const r = await fetch('/puzzle/api/list');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const plugins = await r.json();
      if (!Array.isArray(plugins)) throw new Error('插件列表响应格式无效');
      store.log(`[插件诊断] 接口解析完成：${plugins.length} 项；类型=${plugins.map(p => p.kind || '?').join(',')}`, 'info');
      store.plugins = plugins;
      /* 反向补齐：插件先注册、列表后扫描时，也从已注册 def 拿版本号；
         声明与列表不一致时以声明为准（JS 声明是唯一真源），版本号才能随更新走 */
      plugins.forEach(p => { const d = this.defOf(p.id); if (d && d.version) p.version = d.version; });
      store.log(`[插件诊断] 全局状态已赋值：${store.plugins.length} 项`, 'info');
    } catch (e) {
      store.log('插件扫描失败（需桌面版 exe 提供 /puzzle 接口）：' + e.message, 'warn');
      throw e;
    }
    return store.plugins;
  },
  inject(p) {
    if (store.loadedPlugins[p.id]) return;
    const s = document.createElement('script');
    /* 缓存穿透用当前时间而不是扫描快照里的 mtime：exe 只在启动时扫描，
       之后文件改了它也不知道，?t 不变 WebView2 就一直喂缓存的旧插件——
       注册进来的 def 永远是启动那一刻的版本（改了功能也不生效） */
    s.src = p.entry + '?t=' + Date.now();
    s.onerror = () => store.log('插件脚本加载失败：' + p.id, 'error');
    s.onload = () => store.log(`插件脚本已加载：${p.id}（entry=${p.entry}）`, 'info');
    document.body.appendChild(s);
    store.loadedPlugins[p.id] = true;
  },
  async loadEnabled() {
    await this.scan();
    for (const p of store.plugins) {
      // AstrBot Python 插件：pyhost 宿主拉起 + 远端注册
      if (p.kind === 'astrbot') { if (this.isEnabled(p.id)) this.startRemote(p); continue; }
      // 内置插件（Synapse 目录）默认启用，除非显式停用
      if (p.builtin && store.settings.plugins[p.id] == null) { this.inject(p); continue; }
      if (this.isEnabled(p.id)) this.inject(p);
    }
  },
  /* ---- AstrBot Python 插件兼容层：exe 拉起 pyhost，前端连接其 HTTP 并注册为远端 def ---- */
  _curScope: null,          // 当前会话 id（工具/指令的作用域，unified_msg_origin）
  _pyStarting: {},
  async remoteApi(port, path, body) {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    return r.json();
  },
  async pushRemoteConfig(id) {
    const d = this.defOf(id);
    if (!d || !d._remote) return;
    try { await this.remoteApi(d._remote, '/config', { values: this.cfg(id).config }); } catch (e) { /* 宿主未运行时忽略 */ }
  },
  /* provider 簇 → AstrBot 插件的 provider 映射（text_chat 由宿主走 OpenAI 兼容接口）
   * id 传 ChromeHeart 簇 id，宿主会再映射成 AstrBot 风格 id（openai_<簇名>）以兼容旧配置 */
  mapProviders() {
    return (store.providers || []).filter(p => p.baseUrl).map(p => ({
      id: p.id, name: p.name || p.id,
      format: p.fmt || 'openai',
      enable: (p.keys || []).length > 0 && !!((p.models || []).find(m => m.enable !== false)),
      model: ((p.models || []).find(m => m.enable !== false) || {}).id || '',
      base_url: p.baseUrl || '',
      api_key: (p.keys && p.keys[0]) || '',
      temperature: (p.temperature === '' || p.temperature == null) ? '' : p.temperature,
    }));
  },
  /* ChromeHeart 会话注册表（id + 标题）：让插件能把记忆 scope 显示成真实会话名并可绑定 */
  sessionRegistry() {
    return (store.conversations || []).map(c => ({ id: c.id, title: c.title || c.name || '', seq: c.seq || 0 }));
  },
  async pushSessions(id) {
    const d = this.defOf(id);
    if (!d || !d._remote) return;
    try { await this.remoteApi(d._remote, '/sessions', { sessions: this.sessionRegistry() }); } catch (e) { /* 宿主未运行则忽略 */ }
  },
  async startRemote(p) {
    if (this.defOf(p.id) || this._pyStarting[p.id]) return;
    this._pyStarting[p.id] = true;
    try {
      const r = await API.pyStart(p.id);
      if (!r.ok) { store.log('AstrBot 插件「' + p.id + '」启动失败：' + (r.error || ''), 'error'); return; }
      const port0 = r.port;
      // 通用引导：provider 簇 + 已保存配置先于插件 __init__ 下发，再轮询 /info 直到加载完成
      await this.remoteApi(port0, '/bootstrap', { providers: this.mapProviders(), config: this.cfg(p.id).config || {}, sessions: this.sessionRegistry() });
      let info = null;
      for (let i = 0; i < 40; i++) {
        try {
          const j = await (await fetch(`http://127.0.0.1:${port0}/info`)).json();
          if (j.ok) { info = j; break; }
        } catch (e) { /* 宿主加载中 */ }
        await new Promise(res => setTimeout(res, 300));
      }
      if (!info) throw new Error('插件加载超时');
      if (!info.ok) throw new Error(info.error || 'info 获取失败');
      // 宿主侧配置值并入本地（含 schema 默认值），本地已有值优先
      const c = this.cfg(p.id);
      for (const k in (info.config || {})) if (c.config[k] === undefined) c.config[k] = info.config[k];
      store.saveSettings();
      const port = r.port;
      const def = {
        id: info.id, name: info.name || p.name, desc: info.desc, version: info.version,
        _remote: port,
        config: Object.entries(info.schema || {}).map(([key, f]) => {
          const label = (f && (f.hint || f.description)) || key;
          const options = (f && Array.isArray(f.options)) ? f.options : null;
          const labels = (f && Array.isArray(f.labels)) ? f.labels : null;
          // AstrBot schema 里带 options 的字段（如供应商 id）渲染为下拉，而不是把选项拼进文本
          const type = (options && options.length) ? 'select'
            : (f && (f.type === 'bool' ? 'switch' : ((f.type === 'int' || f.type === 'float') ? 'number' : 'text')));
          return {
            key, label, type,
            options, labels,
            default: f && f.default,
          };
        }),
        commands: (info.commands || []).map(cm => ({
          name: cm.name, alias: cm.alias || [], desc: cm.desc || '',
          run: async (args, ctx) => {
            const j = await this.remoteApi(port, '/cmd/' + cm.name, { args: args || '', scope: (ctx && ctx.conv && ctx.conv.id) || this._curScope || '' });
            return j.ok ? (j.result || '（无输出）') : '执行失败：' + (j.error || '');
          },
        })),
        tools: (info.tools || []).map(t => ({
          name: t.name, desc: t.desc || '', parameters: t.parameters || { type: 'object', properties: {} },
          run: async (args) => {
            const j = await this.remoteApi(port, '/tool/' + t.name, { args: args || {}, scope: this._curScope || '' });
            return j.ok ? (j.result || '（无返回）') : '工具执行失败：' + (j.error || '');
          },
        })),
        hooks: info.hooks || [],
        has_page: !!info.has_page,
        onLLMRequest: async (scope) => {
          const j = await this.remoteApi(port, '/hook/llm_request', { scope });
          return (j && j.ok && j.extra_parts && j.extra_parts.length) ? j.extra_parts : null;
        },
      };
      this.register(def);
      store.log(`AstrBot 插件已连接：「${info.name}」(${(info.tools || []).length} 工具 / ${(info.commands || []).length} 指令)`, 'info');
    } catch (e) { store.log('AstrBot 插件「' + p.id + '」连接失败：' + e.message, 'error'); }
    finally { delete this._pyStarting[p.id]; }
  },
  async install(url) {
    const r = await fetch('/puzzle/api/install', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
    return r.json();
  },
  async remove(id) {
    const r = await fetch('/puzzle/api/remove', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
    return r.json();
  },
};
window.CH = CH;

/* ===== MCP 客户端管理：exe stdio 桥，工具以 mcp__serverId__tool 注入模型 ===== */
const MCP = {
  async start(srv) {
    const j = await API.mcpStart(srv);
    if (j.ok) {
      store.mcpTools[srv.id] = ((j.raw && j.raw.result && j.raw.result.tools) || [])
        .map(t => ({ name: t.name, description: t.description || '', inputSchema: t.inputSchema }));
      if (!store.mcpRunning.includes(srv.id)) store.mcpRunning.push(srv.id);
    }
    return j;
  },
  async stop(id) {
    try { await API.mcpStop(id); } catch (e) { /* ignore */ }
    store.mcpRunning = store.mcpRunning.filter(x => x !== id);
    delete store.mcpTools[id];
  },
  async autoStart() {
    const list = (store.settings.mcpServers || []).filter(s => s.enable !== false);
    for (const s of list) {
      try {
        const j = await this.start(s);
        if (!j.ok) store.log('MCP 启动失败：' + s.name + ' — ' + (j.error || ''), 'warn');
        else store.log('MCP 已启动：' + s.name + '（' + (store.mcpTools[s.id] || []).length + ' 个工具）', 'info');
      } catch (e) { /* 非桌面版无 /mcp 接口，忽略 */ }
    }
  },
  tools() {
    const out = [];
    for (const srv of (store.settings.mcpServers || [])) {
      const ts = store.mcpTools[srv.id];
      if (!ts) continue;
      for (const t of ts) out.push({ id: srv.id, server: srv.name, name: 'mcp__' + srv.id + '__' + t.name, desc: t.description, schema: t.inputSchema });
    }
    return out;
  },
};
window.MCP = MCP;

/* ===== 容器：Agent 与工具 + 上下文管理 + 本地能力 + 插件配置 的命名快照 =====
 * 容器只装：maxAgentStep / toolCallTimeout / toolsDepth / groupIdentifier
 *          + contextStrategy / maxContextLength / dequeueContextLength / contextWindowFallback
 *          / compressProviderId / compressMode / compressN / compressX / compressPrompt
 *          + localTools（本地能力开关与允许目录）+ 各插件的配置项值
 * 不含：时间感知 / 流式输出 / 显示思考链 / 安全 / 分段（这些保持全局） */
const CTN_KEYS = ['maxAgentStep', 'maxAgentGrants', 'toolCallTimeout', 'toolsDepth', 'groupIdentifier',
  'contextStrategy', 'maxContextLength', 'dequeueContextLength', 'contextWindowFallback',
  'compressProviderId', 'compressModel', 'compressKeepRatio', 'compressPrompt',
  'compressMode', 'compressN', 'compressX', 'compressKeepRounds', 'localTools'];
const CTN = {
  greek: ['ena', 'dyo', 'tria', 'tetra', 'penta', 'exi', 'epta', 'okto', 'enea', 'deka'],
  list() { return store.settings.containers || []; },
  defaultName() {
    const n = this.list().length;
    return n < this.greek.length ? this.greek[n] : 'ctn-' + (n + 1);
  },
  get(id) { return this.list().find(c => c.id === id) || null; },
  snapshot() {
    const ai = {};
    for (const k of CTN_KEYS) ai[k] = JSON.parse(JSON.stringify(store.settings.ai[k]));
    return ai;
  },
  /* 插件配置快照：{pluginId: {key: value}}（仅声明了配置项的插件） */
  pluginSnapshot() {
    const out = {};
    for (const d of CH.defs) {
      if (!(d.config || []).length) continue;
      out[d.id] = JSON.parse(JSON.stringify(CH.cfg(d.id).config || {}));
    }
    return out;
  },
  /* 伙伴生效的 ai：有容器则把容器字段覆盖到全局 ai 之上（仅覆盖容器包含的键） */
  aiFor(comp) {
    const base = store.settings.ai;
    if (!comp || !comp.containerId) return base;
    const c = this.get(comp.containerId);
    if (!c || !c.ai) return base;
    return Object.assign({}, base, c.ai);
  },
};
window.CTN = CTN;


/* ===== 插件装 / 卸的公用通道（插件板与设置页共用，逻辑只写一份） =====
 * 全部走相对路径 —— 页面本身就是 exe 在 8766 托起来的，同源即同一个端口。
 * 不记端口、不探路、没有第二条通道：再多文件也只是同一端口上的 N 个请求。
 */
window.PZ = {
  _map: { '/inspect': '/puzzle/api/inspect', '/install': '/puzzle/api/upload', '/remove': '/puzzle/api/uninstall' },
  /* 同源 POST：成功返回后端 json，失败给一个能看懂的错误 */
  async _local(path, qs, body) {
    try {
      const r = await fetch(path + (qs || ''), { method: 'POST', body: body === undefined ? '' : body });
      if (!r.ok) return { ok: 0, error: '接口返回 HTTP ' + r.status };
      const j = await r.json();
      return (j && typeof j.ok !== 'undefined') ? j : { ok: 0, error: '返回格式不认识' };
    } catch (e) {
      return { ok: 0, error: '接口不通：' + e.message };
    }
  },
  async call(path, body) {
    body = body || {};
    const raw = typeof body.content === 'string' ? body.content : JSON.stringify(body);
    let qs = '';
    if (body.id) qs = '?id=' + encodeURIComponent(body.id);
    else if (body.name) qs = '?name=' + encodeURIComponent(body.name);
    return this._local(this._map[path] || path, qs, raw);
  },
  /* 文本 → 检查 → 落盘 → 注入。返回 {ok, id, name, version} 或 {ok:0, error, exists, ...} */
  async install(file, askOverwrite) {
    if (!/\.js$/i.test(file.name || '')) return { ok: 0, error: '只支持 .js 插件文件：' + file.name };
    const text = await file.text();
    if (!text || !text.trim()) return { ok: 0, error: '文件是空的：' + file.name };
    const ins = await this.call('/inspect', { name: file.name, content: text });
    if (!ins.ok) return { ok: 0, error: ins.error || '不是有效的 ChromeHeart 插件' };
    if (ins.exists) {
      const yes = askOverwrite ? await askOverwrite(ins) : true;
      if (!yes) return { ok: 0, cancelled: true };
    }
    const r = await this.call('/install', { name: file.name, content: text });
    return r;
  },
  async uninstall(id) { return this.call('/remove', { id }); },

  /* ================= 拖进来的「一坨东西」：单文件 / 文件夹 / zip =================
   * 插件本来就分两种：单文件 puzzle\<id>.js，和文件夹 puzzle\<id>\plugin.json + entry。
   * 文件夹那种才能带图片、css、多个 js、甚至 main.py（AstrBot 类型）。
   */
  async _readAll(reader) {
    const out = [];
    for (;;) {
      const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
      if (!batch || !batch.length) break;
      for (const e of batch) out.push(e);
    }
    return out;
  },
  async _walk(entry, base, out) {
    if (!entry) return;
    if (entry.isFile) {
      const f = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ path: base + entry.name, blob: f });
      return;
    }
    if (entry.isDirectory) {
      if (/^(__MACOSX|\.git|node_modules|\.idea)$/i.test(entry.name)) return;
      const kids = await this._readAll(entry.createReader());
      for (const k of kids) await this._walk(k, base + entry.name + '/', out);
    }
  },
  /* 从 DataTransfer 里拆出「每一项」：{kind:'file'|'dir', ...} */
  async gather(dt) {
    const items = dt && dt.items ? Array.from(dt.items) : [];
    const entries = [], plain = [];
    for (const it of items) {
      if (it.kind !== 'file') continue;
      let e = null;
      try { e = it.webkitGetAsEntry ? it.webkitGetAsEntry() : null; } catch (x) { e = null; }
      if (e) entries.push(e);
      else { const f = it.getAsFile(); if (f) plain.push(f); }
    }
    if (!entries.length && !plain.length) plain.push(...Array.from((dt && dt.files) || []));
    const out = [];
    for (const e of entries) {
      if (e.isFile) out.push({ kind: 'file', file: await new Promise((res, rej) => e.file(res, rej)) });
      else {
        const files = [];
        await this._walk(e, '', files);
        out.push({ kind: 'dir', name: e.name, files });
      }
    }
    for (const f of plain) out.push({ kind: 'file', file: f });
    return out;
  },
  /* ---- zip：中央目录 + DecompressionStream('deflate-raw')，不引第三方库 ---- */
  _zipList(buf) {
    const u8 = new Uint8Array(buf), dv = new DataView(buf);
    let eocd = -1;
    const floor = Math.max(0, u8.length - 65558);
    for (let i = u8.length - 22; i >= floor; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('不是有效的 zip 文件');
    const count = dv.getUint16(eocd + 10, true);
    let off = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder('utf-8');
    const out = [];
    for (let i = 0; i < count; i++) {
      if (off + 46 > u8.length || dv.getUint32(off, true) !== 0x02014b50) break;
      const method = dv.getUint16(off + 10, true);
      const csize = dv.getUint32(off + 20, true);
      const usize = dv.getUint32(off + 24, true);
      const nlen = dv.getUint16(off + 28, true);
      const elen = dv.getUint16(off + 30, true);
      const clen = dv.getUint16(off + 32, true);
      const lho = dv.getUint32(off + 42, true);
      const name = dec.decode(u8.subarray(off + 46, off + 46 + nlen));
      off += 46 + nlen + elen + clen;
      if (!name || name.endsWith('/')) continue;
      if (lho + 30 > u8.length || dv.getUint32(lho, true) !== 0x04034b50) continue;
      const lnlen = dv.getUint16(lho + 26, true);
      const lelen = dv.getUint16(lho + 28, true);
      const start = lho + 30 + lnlen + lelen;
      out.push({ path: name, method, raw: u8.subarray(start, start + (csize || usize)), size: usize });
    }
    return out;
  },
  async _unzip(buf, zipName) {
    const entries = this._zipList(buf);
    const files = [];
    for (const e of entries) {
      let data;
      if (e.method === 0) data = e.raw;
      else if (e.method === 8) {
        if (typeof DecompressionStream === 'undefined') throw new Error('当前内核不支持 zip 解压，请解压后拖文件夹');
        const st = new Blob([e.raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        data = new Uint8Array(await new Response(st).arrayBuffer());
      } else continue;
      files.push({ path: e.path.replace(/\\/g, '/'), blob: new Blob([data]) });
    }
    if (!files.length) throw new Error('zip 里没解出文件：' + zipName);
    /* zip 常见是整包套一层目录，plugin.json 在 my_plugin/ 下 —— 按它所在目录剥前缀 */
    return this._stripRoot(files);
  },
  _stripRoot(files) {
    const mf = files.find(x => /(^|\/)plugin\.json$/i.test(x.path));
    const root = mf ? mf.path.replace(/plugin\.json$/i, '') : '';
    if (!root) return files;
    return files.filter(x => x.path.startsWith(root))
      .map(x => ({ path: x.path.slice(root.length), blob: x.blob }));
  },
  /* 装一整个文件夹插件：同一个 uploadfile 接口，逐文件写 */
  async installDir(dirName, rawFiles, askOverwrite, onStep) {
    const files = this._stripRoot(rawFiles || []);
    if (!files.length) return { ok: 0, error: '文件夹是空的' };
    const mfEntry = files.find(x => /^plugin\.json$/i.test(x.path));
    /* 只有一个 js 又没 manifest：就是普通单文件插件，别为它建目录 */
    if (!mfEntry && files.length === 1 && /\.js$/i.test(files[0].path)) {
      const f = files[0].blob;
      return this.install(new File([f], files[0].path.split('/').pop()), askOverwrite);
    }
    let mf = {};
    if (mfEntry) {
      try { mf = JSON.parse(await mfEntry.blob.text()); }
      catch (e) { return { ok: 0, error: 'plugin.json 不是合法 JSON：' + e.message }; }
    } else if (!files.some(x => /^main\.js$/i.test(x.path))) {
      return { ok: 0, error: '包里既没有 plugin.json，也没有 main.js —— 不是 ChromeHeart 插件包' };
    }
    let id = String(mf.id || '').trim();
    if (!/^[A-Za-z0-9_\-]{1,64}$/.test(id)) {
      id = String(dirName || '').replace(/[^A-Za-z0-9_\-]/g, '_').replace(/^_+|_+$/g, '').slice(0, 64);
    }
    if (!/^[A-Za-z0-9_\-]{1,64}$/.test(id)) return { ok: 0, error: '认不出插件 id：plugin.json 里没写 id，文件夹名也不合法' };
    const entry = String(mf.entry || mf.main || 'main.js').replace(/\\/g, '/').replace(/^\//, '');
    if (!files.some(x => x.path === entry)) {
      return { ok: 0, error: 'plugin.json 声明的入口 ' + entry + ' 不在包里' };
    }
    /* 覆盖前问一句：已装列表里本来就有这个 id（扫描结果），不用再问后端 */
    const cur = (store.plugins || []).find(p => p.id === id);
    if (cur && askOverwrite) {
      const yes = await askOverwrite({ name: mf.name || id, version: mf.version || '', old_version: cur.version || '', exists: true });
      if (!yes) return { ok: 0, cancelled: true };
    }

    /* 一个接口，逐个文件写；第一个带 fresh=1 先把旧目录腾到桌面卸载区 */
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      if (onStep) onStep(f.path, i + 1, files.length);
      const qs = '?dir=' + encodeURIComponent(id) + '&path=' + encodeURIComponent(f.path)
        + (i === 0 ? '&fresh=1' : '');
      const r = await this._local('/puzzle/api/uploadfile' + qs, '', f.blob);
      if (!r || !r.ok) return { ok: 0, error: (r && r.error) || ('写入 ' + f.path + ' 失败') };
    }
    return { ok: 1, id, name: mf.name || id, version: mf.version || '', kind: 'dir',
             entry, files: files.length, dir: id };
  },
  /* 统一入口：一项东西（文件 / 文件夹 / zip）都能装 */
  async installAny(item, askOverwrite, onStep) {
    if (item.kind === 'dir') return this.installDir(item.name, item.files, askOverwrite, onStep);
    const f = item.file;
    if (!f) return { ok: 0, error: '没有文件' };
    if (/\.zip$/i.test(f.name)) {
      if (onStep) onStep(f.name + '（解压中）', 0, 1);
      let files;
      try { files = await this._unzip(await f.arrayBuffer(), f.name); }
      catch (e) { return { ok: 0, error: e.message }; }
      return this.installDir(f.name.replace(/\.zip$/i, ''), files, askOverwrite, onStep);
    }
    return this.install(f, askOverwrite);
  },
};

/* ===== 插件管理面板组件（配置中心 / 插件板共用）：<plugin-admin/> =====
 * 只保留启用开关：插件配置项随「容器」保存与编辑，下载入口在插件板页 */
window.PluginAdmin = {
  props: {
    /* 设置入口（齿轮 + 配置弹窗）只在「插件板」开放；配置中心按用户要求只放卡片与启用开关 */
    allowSettings: { type: Boolean, default: false },
    /* 配置中心自己下面还有一张「祂居插件」卡片，这里传 true 避免同一批插件渲染两遍 */
    noShrine: { type: Boolean, default: false },
    /* 拖拽安装 / 拖动条卸载：只有插件板开放，配置中心保持干净 */
    allowDrag: { type: Boolean, default: false },
  },
  data() {
    return {
      scanning: false, openId: '', pgTab: 'set', running: '',
      dropHot: false,          // 有文件悬停在卡片上
      installing: '',          // 正在装的文件名
      drag: null,              // {id, name, dy, mode:'reload'|'remove'|'', y}
    };
  },
  computed: {
    s() { return this.store; },
    /* Daily 专属：backup 动作内联到「会话镜像」组末尾，其余动作仍走「操作」区 */
    inlineBackup() {
      if (this.openId !== 'daily') return null;
      return ((this.openDef && this.openDef.actions) || []).find(a => a.name === 'backup') || null;
    },
    restActions() {
      const acts = (this.openDef && this.openDef.actions) || [];
      return this.inlineBackup ? acts.filter(a => a.name !== 'backup') : acts;
    },
    /* Memoribook 已迁到「祂居 → 记忆册」，插件板只留系统级与用户下载的插件 */
    builtinList() { return store.plugins.filter(p => p.builtin && p.id !== 'astrbot_plugin_memory'); },
    downloadList() { return store.plugins.filter(p => !p.builtin && p.id !== 'astrbot_plugin_memory'); },
    /* 分组顺序：内置 → 祂居 → 下载。noShrine 时跳过祂居（配置中心下方已有独立卡片，避免重复渲染） */
    groups() {
      const out = [{ t: '内置插件', list: this.builtinList }];
      if (!this.noShrine) out.push({ t: '祂居插件', list: this.shrineList });
      out.push({ t: '下载插件', list: this.downloadList });
      return out;
    },
    /* 祂居插件（Aegeansea 动态注入那批）：exe 扫描不到，靠 CH.register 时同步的摘要。
       过滤掉已被扫描到的同 id，避免同一插件出现两次 */
    shrineList() {
      const seen = new Set(store.plugins.map(p => p.id));
      const rows = (store.shrinePlugins || []).filter(p => !seen.has(p.id)).slice();
      /* AE.defs 才是祂居插件的真源：有些只注册到 Aegeansea、没走 CH.register，
         以前插件板里完全看不见，这里补一份摘要 */
      try {
        for (const d of ((window.AE && window.AE.defs) || [])) {
          if (!d || !d.id || seen.has(d.id) || rows.some(r => r.id === d.id)) continue;
          rows.push({ id: d.id, name: d.name || d.id, desc: d.desc || '', version: d.version || '',
            kind: 'shrine', builtin: true, ghost: true, entry: '', tools: (d.tools || []).length });
        }
      } catch (e) { /* AE 未就绪时忽略 */ }
      return rows;
    },
    openDef() { return this.openId ? CH.defOf(this.openId) : null; },
    /* 配置项分组：带 group 的字段会渲染成「小节标题 + 字段」，顺序按声明 */
    cfgGroups() {
      const list = (this.openDef && this.openDef.config) || [];
      const out = [];
      for (const f of list) {
        const g = f.group || '';
        let grp = out.find(x => x.title === g);
        if (!grp) { grp = { title: g, items: [] }; out.push(grp); }
        grp.items.push(f);
      }
      return out;
    },
    /* 搜索插件的公用返回条数（存插件配置里，资料库/A2A 两种方式公用） */
    wsMax: {
      get() {
        const c = CH.cfg('websearch');
        return (c.config && c.config.max_results) || 5;
      },
      set(v) { CH.setConfig('websearch', 'max_results', Number(v) || 5); },
    },
  },
  methods: {
    isSearchPlugin(p) { return !!p && p.id === 'websearch'; },
    searchMaxShow(p) { return this.isSearchPlugin(p) && this.isEnabled(p); },
    isEnabled(p) { return CH.isEnabled(p.id); },
    defOf(id) { return CH.defOf(id); },
    dispName(p) {
      const d = this.defOf(p.id);
      if (p.id === 'astrbot_plugin_memory') return !p.name || p.name === 'Memoribook' ? 'Memoribook · 会话记忆' : p.name;
      return (d && d.name) || p.name || p.id;
    },
    dispDesc(p) {
      const d = this.defOf(p.id);
      if (p.id === 'astrbot_plugin_memory') return !p.desc || p.desc === 'Memory plugin' ? '会话记忆管理' : p.desc;
      return (d && d.desc) || p.desc || p.entry;
    },
    /* 插件名拆解：英文主体 + 中文胶囊。内置插件按「En · 中文」拆，下载插件不拆 */
    nameParts(p) {
      const n = String(this.dispName(p) || '');
      const m = n.match(/^(.+?)\s*[·•]\s*(.+)$/);
      if (!m) return { en: n || p.id || '未命名插件', cn: '' };
      const label = m[2].trim();
      return label ? { en: m[1].trim(), cn: label } : { en: n, cn: '' };
    },
    /* 组内按显示顺序循环配色，卡片和胶囊共用色相 */
    capStyle(index) { const h = [0, 30, 55, 120, 180, 220, 280][index % 7]; return { background: `hsla(${h}, 78%, 88%, .9)`, color: `hsl(${h}, 62%, 30%)`, accent: `hsl(${h}, 72%, 58%)` }; },
    /* 与函数树共用同一份配色 */
    capStyleOf(p) { return CH.colorOf(p && p.id); },
    pluginCardStyle(p) { return { '--plugin-accent': this.capStyleOf(p).accent }; },
    /* 当前打开插件的主题色（与它在卡片上的色相一致） */
    openAccent() { return CH.colorOf(this.openId).accent; },
    /* 弹窗顶部栏：简洁胶囊，主题色轻传导；黑夜模式下作为光源发光 */
    headStyle() {
      const a = this.openAccent();
      const dark = (this.s.settings.theme || 'light') === 'dark';
      return {
        margin: '10px 12px', padding: '10px 18px',
        borderRadius: '14px',
        background: `color-mix(in srgb, ${a} ${dark ? 18 : 10}%, transparent)`,
        border: `1px solid color-mix(in srgb, ${a} ${dark ? 55 : 35}%, transparent)`,
        boxShadow: dark
          ? `0 0 18px color-mix(in srgb, ${a} 42%, transparent), 0 0 50px color-mix(in srgb, ${a} 18%, transparent)`
          : 'none',
      };
    },
    /* ---- 插件配置弹窗 ---- */
    hasCfg(id) { const d = this.defOf(id); return !!(d && ((d.config && d.config.length) || (d.actions && d.actions.length) || (d.commands && d.commands.length))); },
    toggleOpen(p) { if (!this.allowSettings) return; this.pgTab = 'set'; this.openId = this.openId === p.id ? '' : p.id; if (this.openId) CH.pushSessions(p.id); },
    cfgVal(key) {
      const c = CH.cfg(this.openId);
      const f = ((this.openDef && this.openDef.config) || []).find(f => f.key === key);
      return c.config[key] !== undefined ? c.config[key] : (f && f.default);
    },
    setCfgVal(key, val) { CH.setConfig(this.openId, key, val); },
    pushCfg(id) { CH.pushRemoteConfig(id); store.saveSettings(); },
    convChecked(key, id) { const v = CH.cfg(this.openId).config[key] || []; return v.indexOf(id) >= 0; },
    convToggle(key, id) {
      const c = CH.cfg(this.openId);
      const v = c.config[key] = c.config[key] || [];
      const i = v.indexOf(id);
      if (i >= 0) v.splice(i, 1); else v.push(id);
      this.pushCfg(this.openId);
    },
    /* 拼图卡片重点色：取会话首个成员伙伴的主题色，找不到回退默认蓝 */
    convAccent(v) {
      const ids = (v && v.memberIds) || [];
      for (const id of ids) {
        const c = store.companions.find(x => x.id === id);
        if (c && c.color) return c.color;
      }
      return '#5b8cff';
    },
    cmdOff(name) { return !!CH.cfg(this.openId).cmdOff[name]; },
    toggleCmd(name) { CH.toggleCmd(this.openId, name); },
    async runAction(a) {
      this.running = a.name;
      try { const r = await a.run(); this.$toast((typeof r === 'string' && r) ? r : '已执行', 'ok'); }
      catch (e) { this.$toast('执行失败：' + e.message, 'err'); }
      finally { this.running = ''; }
    },
    async rescan() {
      this.scanning = true;
      store.log(`[插件诊断] 手动重扫开始；当前页=${store.page}`, 'info');
      try {
        const list = await CH.scan();
        store.log(`[插件诊断] 重扫完成：总计=${list.length}，内置=${list.filter(p => p.builtin).length}，下载=${list.filter(p => !p.builtin).length}`, 'info');
        this.$toast(`已扫描插件目录，识别到 ${list.length} 个插件`);
      } catch (e) {
        store.log('[插件诊断] 手动重扫异常：' + (e.stack || e.message), 'error');
        this.$toast('插件扫描失败：' + e.message, 'err');
      } finally { this.scanning = false; }
    },
    toggleLocal(p) {
      const on = !this.isEnabled(p);
      CH.setEnabled(p, on);
      if (p.kind === 'astrbot') {
        this.$toast(on ? `已启动「${p.name}」AstrBot 宿主（工具/指令已接入）` : `已停止「${p.name}」AstrBot 宿主`, 'ok');
      } else {
        this.$toast(on ? `已启用「${p.name}」，脚本已注入；个别插件需重载页面才完全生效` : `已停用「${p.name}」，点「重载页面」彻底卸载`, 'ok');
      }
    },
    reloadApp() { location.reload(); },

    /* 通道在 window.PZ（同源相对路径），这里只做转发 */
    async hostCall(path, body) { return window.PZ.call(path, body); },
    /* exe 的 /puzzle/api/list 是启动时的目录快照，新拖进来的文件它不一定看得见，
       所以扫完再兜一层：没有就按 /puzzle/<id>.js 手工补一条，保证卡片出得来 */
    async refreshPlugin(id) {
      let list = [];
      try { list = await CH.scan(); } catch (e) { list = store.plugins || []; }
      let p = (list || []).find(x => x.id === id);
      if (!p) {
        const d = CH.defOf(id) || {};
        p = { id, name: d.name || id, version: d.version || '', builtin: false, kind: 'js', entry: '/puzzle/' + id + '.js' };
        store.plugins.push(p);
      }
      return p;
    },
    /* 一项东西：单文件 .js / 文件夹（带 plugin.json）/ .zip —— 都交给 PZ.installAny */
    async installItem(item) {
      const label = item.kind === 'dir' ? item.name + '/' : (item.file && item.file.name) || '?';
      this.installing = label;
      try {
        const r = await window.PZ.installAny(item, async (ins) =>
          this.$confirm(`「${ins.name}」已经在插件目录里（现版本 ${ins.old_version || '未知'}），用新的覆盖吗？`),
          (step, i, n) => { this.installing = n > 1 ? `${label} ${i}/${n}` : label; });
        if (r && r.cancelled) return;
        if (!r || !r.ok) { this.$toast((r && r.error) || '安装失败', 'err'); return; }
        delete store.loadedPlugins[r.id];
        const p = await this.refreshPlugin(r.id);
        const c = CH.cfg(r.id); c.enable = true; store.saveSettings();
        CH.inject(p);
        const extra = r.kind === 'dir' ? `（文件夹包，${r.files} 个文件）` : '';
        this.$toast(`已安装「${r.name || r.id}」v${r.version || '?'}${extra}，已注入生效`);
        store.log(`[插件] 安装 ${r.id} v${r.version || '?'} -> ${r.dir || r.file || ''}`, 'info');
      } catch (e) {
        this.$toast('安装出错：' + e.message, 'err');
      } finally {
        this.installing = '';
      }
    },
    async installFile(file) { return this.installItem({ kind: 'file', file }); },
    /* 备用入口：选多个文件（.js / .zip） */
    async onPickFiles(e) {
      const fs = Array.from((e.target && e.target.files) || []);
      if (e.target) e.target.value = '';
      for (const f of fs) await this.installItem({ kind: 'file', file: f });
    },
    /* 备用入口：选文件夹（webkitdirectory），顶层目录名当包名 */
    async onPickDir(e) {
      const fs = Array.from((e.target && e.target.files) || []);
      if (e.target) e.target.value = '';
      if (!fs.length) return;
      const top = ((fs[0].webkitRelativePath || '').split('/')[0]) || 'plugin';
      const esc = top.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const files = fs.map(f => ({
        path: (f.webkitRelativePath || f.name).replace(new RegExp('^' + esc + '/'), ''),
        blob: f,
      }));
      await this.installItem({ kind: 'dir', name: top, files });
    },
    onDragOver(e) {
      if (!this.allowDrag) return;
      const dt = e.dataTransfer;
      if (!dt || !dt.types || [...dt.types].indexOf('Files') < 0) return;
      e.preventDefault();
      dt.dropEffect = 'copy';
      this.dropHot = true;
    },
    onDragLeave(e) {
      if (!this.allowDrag) return;
      if (e.currentTarget && e.currentTarget.contains(e.relatedTarget)) return;
      this.dropHot = false;
    },
    async onDrop(e) {
      if (!this.allowDrag) return;
      e.preventDefault(); e.stopPropagation();
      this.dropHot = false;
      let items = [];
      try { items = await window.PZ.gather(e.dataTransfer); } catch (x) { items = []; }
      if (!items.length) {
        items = Array.from((e.dataTransfer && e.dataTransfer.files) || [])
          .map(f => ({ kind: 'file', file: f }));
      }
      if (!items.length) { this.$toast('没读到拖进来的内容（文件夹要整块拖，不要只拖里面的文件）', 'err'); return; }
      for (const it of items) await this.installItem(it);
    },
    /* 卡片右侧那根竖条：上拖 = 重新加载，下拖 = 卸载 */
    gripDown(e, p) {
      if (!this.allowDrag) return;
      e.preventDefault(); e.stopPropagation();
      const item = e.currentTarget.closest('.lp-item');
      this.drag = { id: p.id, name: p.name || p.id, dy: 0, mode: '', y: e.clientY };
      const move = (ev) => {
        if (!this.drag) return;
        const dy = ev.clientY - this.drag.y;
        this.drag.dy = dy;
        this.drag.mode = dy <= -26 ? 'reload' : (dy >= 26 ? 'remove' : '');
        if (item) {
          const capped = Math.max(-84, Math.min(84, dy));
          item.style.transform = 'translateY(' + capped + 'px)';
          item.style.zIndex = '5';
        }
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        const d = this.drag;
        this.drag = null;
        if (item) { item.style.transform = ''; item.style.zIndex = ''; }
        if (!d || !d.mode) return;
        if (d.mode === 'reload') this.reloadPlugin(d);
        else this.removePlugin(d);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    },
    async reloadPlugin(d) {
      const p = await this.refreshPlugin(d.id);
      if (!p || !p.entry) { this.$toast('这个插件没有可重新加载的入口', 'err'); return; }
      delete store.loadedPlugins[d.id];
      CH.defs = CH.defs.filter(x => x.id !== d.id);
      CH.inject(p);
      this.$toast(`已重新加载「${d.name}」`);
    },
    async removePlugin(d) {
      const ok = await this.$confirm(`卸载「${d.name}」？\n文件会挪到你桌面的「ChromeHeart-卸载插件\\日期」文件夹里，随时能拿回来。`);
      if (!ok) return;
      const r = await this.hostCall('/remove', { id: d.id });
      if (!r.ok) { this.$toast('卸载失败：' + (r.error || ''), 'err'); return; }
      delete store.loadedPlugins[d.id];
      CH.defs = CH.defs.filter(x => x.id !== d.id);
      store.plugins = store.plugins.filter(x => x.id !== d.id);
      try { await CH.scan(); } catch (e) { /* exe 快照里本来就没有也无所谓 */ }
      this.$toast(`已卸载「${d.name}」，重载页面后彻底消失`);
      store.log(`[插件] 卸载 ${d.id}`, 'info');
    },
    /* 可视面板地址：带上当前主题，让插件页跟随 ChromeHeart 明暗 */
    pluginPage(d) { return 'http://127.0.0.1:' + d._remote + '/page?theme=' + (this.s.settings.theme || 'light'); },
  },
  mounted() {
    this.$nextTick(() => {
      const root = this.$el;
      const rendered = root instanceof Element ? root.querySelectorAll('.lp-item').length : -1;
      store.log(`[插件诊断] plugin-admin 已挂载：数据=${store.plugins.length}，内置=${this.builtinList.length}，下载=${this.downloadList.length}，DOM条目=${rendered}`, 'info');
    });
    /* 拖放进来的默认导航已经在 app.js 末尾统一拦掉了，这里不用再挂一遍 */
  },
  beforeUnmount() {
    if (this._stopDropNav) {
      document.removeEventListener('dragover', this._stopDropNav);
      document.removeEventListener('drop', this._stopDropNav);
      this._stopDropNav = null;
    }
  },
  updated() {
    const root = this.$el;
    const rendered = root instanceof Element ? root.querySelectorAll('.lp-item').length : -1;
    store.log(`[插件诊断] plugin-admin 已更新：数据=${store.plugins.length}，DOM条目=${rendered}`, 'info');
  },
  template: `
  <div class="card" :class="{ 'pz-host': allowDrag, 'pz-hot': allowDrag && dropHot }" style="margin-top:14px;margin-bottom:14px"
       @dragover="onDragOver" @dragleave="onDragLeave" @drop="onDrop">
    <div class="lp-head2">
      <b><ico name="puzzle" :size="15"/> 插件管理</b>
      <span class="lp-dir mono">内置 C:\ChromeHeart\Pedicel</span>
      <div style="margin-left:auto;display:flex;gap:8px;align-items:center">
        <template v-if="allowDrag">
          <a href="javascript:;" class="lp-pick" @click.stop.prevent="$refs.pzFileEl.click()" title="选 .js 或 .zip">选文件</a>
          <a href="javascript:;" class="lp-pick" @click.stop.prevent="$refs.pzDirEl.click()" title="选含 plugin.json 的插件文件夹">选文件夹</a>
          <span class="lp-pick-sep">|</span>
        </template>
        <button class="btn sm" @click="rescan" :disabled="scanning">{{ scanning ? '扫描中…' : '重新扫描' }}</button>
        <button class="btn sm ghost" @click="reloadApp"><ico name="refresh" :size="13"/> 重载页面</button>
      </div>
    </div>
    <template v-for="grp in groups" :key="grp.t">
      <div v-if="grp.list.length" class="ld-sec lp-group-title">{{ grp.t }}</div>
      <div v-for="(p, index) in grp.list" :key="p.id" class="lp-item"
           :class="{ 'lp-builtin': p.builtin, 'lp-drag': drag && drag.id === p.id, 'lp-will-remove': drag && drag.id === p.id && drag.mode === 'remove' }"
           :style="pluginCardStyle(p)">
        <div class="lp-row">
          <div class="lp-info">
            <div class="lp-nm"><template v-if="nameParts(p).cn">{{ nameParts(p).en }} <span class="lp-cn" :style="capStyleOf(p)">{{ nameParts(p).cn }}</span></template><template v-else>{{ nameParts(p).en }}</template> <span class="lp-tag">{{ p.kind === 'dir' ? '文件夹插件' : (p.kind === 'astrbot' ? '多文件插件' : (p.kind === 'shrine' ? '祂居插件' : '单文件插件')) }}<template v-if="p.version"> · v{{ p.version }}</template><template v-if="p.tools"> · {{ p.tools }} 个工具</template></span></div>
            <div class="lp-desc">{{ dispDesc(p) }}</div>
          </div>
          <button v-if="allowSettings && hasCfg(p.id)" class="btn sm ghost" @click.stop="toggleOpen(p)" title="插件配置" style="margin-right:6px"><ico name="gear" :size="13"/></button>
          <span class="sw" :class="{on: isEnabled(p)}" @click.stop="toggleLocal(p)" :title="isEnabled(p) ? '停用' : '启用'"></span>
        </div>
        <!-- 拖动条：上拖重新加载 / 下拖卸载（只在插件板出现） -->
        <div v-if="allowDrag && !p.ghost" class="lp-grip" @pointerdown="gripDown($event, p)"
             :title="'上下拖动：上 = 重新加载，下 = 卸载'"><i></i><i></i><i></i></div>
        <div v-if="drag && drag.id === p.id && drag.mode" class="lp-dragtip" :class="drag.mode">
          {{ drag.mode === 'remove' ? '↓ 松手卸载' : '↑ 松手重新加载' }}
        </div>
      </div>
    </template>
    <div v-if="!s.plugins.length && !shrineList.length" class="lp-none">当前没有识别到插件。支持 <b>.js</b> 文件、含 <b>plugin.json + main.js</b> 的插件文件夹，以及含 <b>metadata.yaml + main.py</b> 的 AstrBot 插件目录。</div>

    <!-- 拖不动的备用入口：选文件 / 选文件夹，走同一套安装逻辑 -->
    <input v-if="allowDrag" ref="pzFileEl" type="file" accept=".js,.zip" multiple style="display:none" @change="onPickFiles">
    <input v-if="allowDrag" ref="pzDirEl" type="file" webkitdirectory directory multiple style="display:none" @change="onPickDir">

    <!-- 拖进来时的投放提示 -->
    <div v-if="allowDrag && dropHot" class="pz-mask">
      <div class="pz-mask-in"><b>松手安装插件</b><span>.js / 插件文件夹 / .zip 都收 · 同名先备份再覆盖</span></div>
    </div>
    <div v-if="installing" class="pz-mask pz-busy">
      <div class="pz-mask-in"><b>正在安装 {{ installing }}…</b></div>
    </div>

    <!-- 插件配置弹窗：配置项 / 会话勾选 / 操作按钮 / 指令开关 -->
    <div v-if="openId && openDef" class="modal-mask" :class="{wide: pgTab==='page'}" @click.self="openId=''">
      <div class="modal plug-modal" :class="{maxi: pgTab==='page'}">
        <div class="modal-head" :style="headStyle()">
          <span class="t"><ico name="gear" :size="14"/> {{ openDef.name || openId }} 插件配置</span>
          <button class="btn ghost sm" @click="openId=''"><ico name="x" :size="14"/></button>
        </div>
        <div style="display:flex;gap:6px;padding:10px 16px 0" v-if="openDef._remote && openDef.has_page">
          <button class="btn sm" :class="pgTab==='set' ? 'primary' : 'ghost'" @click="pgTab='set'">设置</button>
          <button class="btn sm" :class="pgTab==='page' ? 'primary' : 'ghost'" @click="pgTab='page'">可视面板</button>
        </div>
        <div class="modal-body" v-show="pgTab==='set'">
          <!-- 搜索插件：公用返回条数（资料库 / A2A 两种方式共用） -->
          <div v-if="isSearchPlugin({ id: openId })" class="field">
            <label style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <span>返回数目最大值（两种搜索方式公用）</span><b class="mono" style="font-size:12px">{{ wsMax }}</b>
            </label>
            <fine-range><input type="range" min="1" max="10" step="1" v-model.number="wsMax" style="width:100%;accent-color:var(--primary)"></fine-range>
          </div>
          <template v-if="openDef.config && openDef.config.length">
            <template v-for="grp in cfgGroups" :key="grp.title || 'default'">
            <div v-if="grp.title" class="ld-sec">{{ grp.title }}</div>
            <div v-for="f in grp.items" :key="f.key" class="field">
              <template v-if="f.type === 'convs'">
                <label>{{ f.label || f.key }}</label>
                <div class="puz-list">
                  <label v-for="v in store.conversations" :key="v.id" class="puz-card" :style="{ '--accent': convAccent(v) }">
                    <input type="checkbox" :checked="convChecked(f.key, v.id)" @change="convToggle(f.key, v.id)" :style="{ accentColor: convAccent(v) }">
                    <span class="puz-seq mono">#{{ v.seq ? String(v.seq).padStart(4, '0') : String(v.id || '').slice(0, 4) }}</span>
                    <span class="puz-nm">{{ v.title || v.name || '未命名会话' }}</span>
                  </label>
                  <div v-if="!store.conversations.length" class="hint" style="margin:0">暂无会话</div>
                </div>
              </template>
              <template v-else-if="f.type === 'select'">
                <label>{{ f.label || f.key }}</label>
                <select class="select" :value="cfgVal(f.key) || ''" @change="setCfgVal(f.key, $event.target.value)">
                  <option v-for="(o, oi) in f.options" :key="o || ('opt' + oi)" :value="o">{{ (f.labels && f.labels[oi]) || o || '（留空）' }}</option>
                </select>
              </template>
              <template v-else-if="f.type === 'range'">
                <label style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                  <span>{{ f.label || f.key }}</span>
                  <span class="hint" style="margin:0">{{ cfgVal(f.key) }}</span>
                </label>
                <fine-range><input type="range" :min="f.min != null ? f.min : 0" :max="f.max != null ? f.max : 100" :step="f.step || 1"
                       :value="Number(cfgVal(f.key)) || (f.min || 0)" @input="setCfgVal(f.key, Number($event.target.value))"
                       style="width:100%;accent-color:var(--primary)"></fine-range>
              </template>
              <template v-else-if="f.type === 'bool'">
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
                  <input type="checkbox" :checked="!!cfgVal(f.key)" @change="setCfgVal(f.key, $event.target.checked)" style="accent-color:var(--primary);width:15px;height:15px">
                  <span>{{ f.label || f.key }}</span>
                </label>
              </template>
              <template v-else-if="f.type === 'switch'">
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
                  <input type="checkbox" :checked="cfgVal(f.key)" @change="setCfgVal(f.key, $event.target.checked)" style="accent-color:var(--primary);width:15px;height:15px">
                  <span>{{ f.label || f.key }}</span>
                </label>
              </template>
              <template v-else>
                <label>{{ f.label || f.key }}</label>
                <input class="input" :type="f.type === 'number' ? 'number' : 'text'" :value="cfgVal(f.key)" @change="setCfgVal(f.key, f.type === 'number' ? Number($event.target.value) : $event.target.value)">
              </template>
            </div>
            <!-- Daily 专属：立即备份紧跟「会话镜像」组末尾（ctxKeep 之下） -->
            <div v-if="inlineBackup && grp.title === '会话镜像'" style="margin-top:10px">
              <button class="btn" :disabled="running==='backup'" @click="runAction(inlineBackup)">
                <span v-if="running==='backup'" class="spin"></span><ico name="save" :size="12"/> {{ inlineBackup.label }}
              </button>
            </div>
            </template>
          </template>
          <template v-if="restActions.length">
            <div class="ld-sec">操作</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
              <button v-for="a in restActions" :key="a.name" class="btn sm" @click="runAction(a)"><ico name="play" :size="12"/> {{ a.label || a.name }}</button>
            </div>
          </template>
          <template v-if="openDef.commands && openDef.commands.length">
            <div class="ld-sec">指令开关</div>
            <div v-for="c in openDef.commands" :key="c.name" style="display:flex;align-items:center;gap:10px;padding:5px 0">
              <code class="mono" style="font-size:12px">{{ c.hash ? '#' : '/' }}{{ c.name }}</code>
              <span class="hint" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ c.desc || '' }}</span>
              <span class="sw" :class="{on: !cmdOff(c.name)}" @click="toggleCmd(c.name)"></span>
            </div>
          </template>
          <div v-if="!((openDef.config||[]).length || (openDef.actions||[]).length || (openDef.commands||[]).length)" class="hint">该插件暂无可配置项</div>
        </div>
        <iframe v-if="pgTab==='page' && openDef._remote" :src="pluginPage(openDef)" class="panel-frame"></iframe>
        <div v-show="pgTab==='set'" style="display:flex;justify-content:flex-end;padding:10px 16px 14px;border-top:1px solid var(--line);margin-top:6px">
          <button class="btn sm primary" @click="openId=''"><ico name="check" :size="13"/> 确定</button>
        </div>
      </div>
    </div>
  </div>
  `,
};

/* 全站统一：顶部灵动岛 + 右侧展开/折叠导航抽屉（聊天页自带会话岛与抽屉） */
const NAV = [
  { id: 'chat', label: '首页', icon: 'home' },
  { id: 'cli', label: '任务台', icon: 'engine' },
  { id: 'contacts', label: '伙伴', icon: 'users' },
  { id: 'providers', label: '模型簇', icon: 'plug' },
  { id: 'market', label: '插件板', icon: 'puzzle' },
  { id: 'dashboard', label: '数据概况', icon: 'chart' },
  { id: 'assets', label: '资源库', icon: 'image' },
  { id: 'importer', label: '对话迁移', icon: 'download', hidden: true },
  { id: 'config', label: '配置中心', icon: 'sliders' },
  { id: 'settings', label: '设置', icon: 'gear' },
];

const App = {
  data() {
    return {
      drawer: false, pinEdit: false, devMenu: null,
      /* 无边框宿主（FormBorderStyle=None）才会画自绘标题栏「甲板」；
         有边框的 exe 里保持 false，界面和以前完全一样 */
      frameless: false,
    };
  },
  computed: {
    store() { return store; },
    currentComp() { return 'pg-' + store.page; },
    nav() { return NAV; },
    navVisible() { return NAV.filter(n => !n.hidden); },
    curNav() { return NAV.find(n => n.id === store.page) || NAV[0]; },
    /* 甲板色：只在「角色会话」里染色（其余页面用中性玻璃），取会话首位角色的主题色 */
    deckTint() {
      if (!store.loaded || store.page !== 'chat' || !store.activeConvId) return '';
      const cv = (store.conversations || []).find(c => c.id === store.activeConvId);
      if (!cv) return '';
      const ids = (cv.memberIds && cv.memberIds.length) ? cv.memberIds : (cv.companionId ? [cv.companionId] : []);
      const c = ids.map(id => (store.companions || []).find(x => x.id === id)).filter(Boolean)[0];
      return (c && c.color) || '';
    },
    deckTitle() {
      if (store.page !== 'chat' || !store.activeConvId) return 'Chrome Heart';
      const cv = (store.conversations || []).find(c => c.id === store.activeConvId);
      if (!cv) return 'Chrome Heart';
      const ids = (cv.memberIds && cv.memberIds.length) ? cv.memberIds : (cv.companionId ? [cv.companionId] : []);
      const names = ids.map(id => ((store.companions || []).find(x => x.id === id) || {}).name).filter(Boolean);
      return names.length ? names.join(' · ') : (cv.title || 'Chrome Heart');
    },
    /* ---- 第二窗口置顶栏 ---- */
    pinItems() {
      const items = (store.settings.pins && store.settings.pins.items) || [];
      const out = [];
      for (const it of items) {
        if (it.type === 'conv') {
          const c = store.conversations.find(x => x.id === it.id);
          if (!c) continue;
          out.push({
            key: 'conv:' + it.id, type: 'conv', id: it.id,
            label: c.title || '未命名会话',
            title: (c.seq ? '#' + String(c.seq).padStart(4, '0') + ' · ' : '') + (c.title || '未命名会话'),
            icon: 'chat', active: store.split.page === 'conv:' + it.id,
          });
        } else if (it.type === 'page') {
          const n = NAV.find(x => x.id === it.id);
          if (!n) continue;
          out.push({
            key: 'page:' + it.id, type: 'page', id: it.id,
            label: n.label, title: n.label, icon: n.icon,
            active: store.split.page === 'page:' + it.id || (it.id === 'market' && store.split.page === 'market'),
          });
        } else if (it.type === 'shrine') {
          const sh = (store.shrineItems || []).find(x => x.key === it.id);
          if (!sh) continue;
          out.push({
            key: 'shrine:' + it.id, type: 'shrine', id: it.id,
            label: sh.label || '插件', title: sh.label || '祂居插件',
            icon: sh.icon || 'sparkle', active: false,
          });
        }
      }
      return out;
    },
    splitKind() {
      const pg = store.split.page || 'chat';
      if (pg === 'chat' || pg === 'logs' || pg === 'market') return pg;
      return String(pg).split(':')[0];
    },
    splitArg() {
      const pg = String(store.split.page || '');
      const i = pg.indexOf(':');
      return i < 0 ? '' : pg.slice(i + 1);
    },
    splitPageId() { return this.splitKind === 'page' ? this.splitArg : (this.splitKind === 'market' ? 'market' : ''); },
  },
  watch: {
    'store.page'() {
      this.drawer = false;
      store.memobookOpen = false;
      if (store.page === 'chat') { store._navSel = ''; store._toolBack = false; }
      try { localStorage.setItem('ch.page', store.page); } catch (e) { /* 忽略 */ }
    },
  },
  mounted() {
    this._devCtx = (e) => this.devContext(e);
    document.addEventListener('contextmenu', this._devCtx);
  },
  mounted() {
    /* 无边框宿主会在页面加载前注入 window.__CH_FRAMELESS = 1；
       之后宿主也可以随时 postMessage({t:'frameless',on:true}) 切换 */
    try {
      /* 预览用：localStorage['ch.frameless']='1' 可以在有边框的 exe 里先看效果（三个按钮点了没反应，宿主没接） */
      if (window.__CH_FRAMELESS === true || localStorage.getItem('ch.frameless') === '1') this.frameless = true;
      const wv = window.chrome && window.chrome.webview;
      if (wv && wv.addEventListener) {
        wv.addEventListener('message', (e) => {
          const d = e && e.data;
          if (!d || typeof d !== 'object') return;
          if (d.t === 'frameless') this.frameless = !!d.on;
        });
      }
      /* 甲板颜色同步给宿主：无边框时宿主用它给窗口描边/阴影上色，避免和内部色带打架 */
      this.$watch('deckTint', (v) => {
        try { wv && wv.postMessage({ t: 'theme', c: v || '' }); } catch (err) { }
      }, { immediate: true });
      /* 甲板遮挡自检：正常时甲板在流里占 34px、.main 自然落在它下面，这里什么都不会改。
         万一样式没生效/被旧缓存顶掉（甲板变悬浮层），.main 会被压上去，头部胶囊被切掉一截——
         量到重叠就把 .main 推下去补足，宁可多一条兜底也不要出现「头部被甲板盖住」 */
      this.$watch('frameless', () => this.$nextTick(() => this.deckGuard()));
      this._deckGuardEvt = () => this.deckGuard();
      window.addEventListener('resize', this._deckGuardEvt);
      this.$nextTick(() => this.deckGuard());
    } catch (e) { /* 普通浏览器里没有宿主：保持有边框的样子 */ }
  },
  beforeUnmount() {
    if (this._devCtx) document.removeEventListener('contextmenu', this._devCtx);
    if (this._deckGuardEvt) window.removeEventListener('resize', this._deckGuardEvt);
  },
  methods: {
    /* ---- 开发者模式：右键任意处出「更多」，直接调起资源管理器 / 编辑器 ---- */
    devContext(e) {
      try { if (!store.settings.devTools) return; } catch (err) { return; }
      const el = e.target && e.target.closest ? e.target.closest('[data-src],[data-msg-id],[data-plugin-id]') : null;
      const src = el ? (el.getAttribute('data-src') || '') : '';
      const msgId = el ? (el.getAttribute('data-msg-id') || '') : '';
      const pluginId = el ? (el.getAttribute('data-plugin-id') || '') : '';
      const items = [];
      if (msgId) items.push({ label: '检查这条消息', icon: 'sliders', run: () => { store.devEditMsg = msgId; this.devMenu = null; } });
      if (pluginId) {
        const rel = this.devPluginRel(pluginId);
        items.push({ label: '打开插件目录', icon: 'home', run: () => this.devOpen(rel, 'open') });
        items.push({ label: '资源管理器中定位', icon: 'box', run: () => this.devOpen(rel, 'select') });
        items.push({ label: '打开插件脚本', icon: 'bolt', run: () => this.devOpen(rel + '/main.js', 'open') });
        items.push({ label: '复制插件路径', icon: 'copy', run: () => this.devCopyPath(rel) });
      }
      if (src) {
        items.push({ label: '打开渲染源码', icon: 'bolt', run: () => this.devOpen(src, 'open') });
        items.push({ label: '资源管理器中定位', icon: 'box', run: () => this.devOpen(src, 'select') });
        items.push({ label: '复制 文件:行号', icon: 'copy', run: () => this.devCopy(src) });
      }
      if (!items.length) {
        items.push({ label: '打开前端源码目录', icon: 'home', run: () => this.devOpen('', 'open') });
        items.push({ label: '复制元素路径', icon: 'copy', run: () => this.devCopy(this.devDomPath(e.target)) });
      }
      e.preventDefault();
      const w = 232, h = items.length * 32 + 40;
      this.devMenu = {
        x: Math.max(8, Math.min(e.clientX, window.innerWidth - w)),
        y: Math.max(8, Math.min(e.clientY, window.innerHeight - h)),
        items,
        tip: src ? src : (pluginId ? '插件 · ' + pluginId : this.devDomPath(e.target)),
      };
    },
    /* 插件 id → Aegeansea 下的目录（相对 Web 根） */
    devPluginRel(id) {
      try {
        const list = (window.AE && window.AE.manifest && window.AE.manifest.plugins) || [];
        const p = list.find(x => x && (x.id === id || x.dir === id));
        if (p) return 'Aegeansea/' + (p.dir || p.id);
      } catch (e) { /* 忽略 */ }
      return 'Aegeansea/' + id;
    },
    /* 桌面版 exe 所在目录（Web 根的上一级）；浏览器环境下取不到 */
    async devExeDir() {
      if (this._devExeDir !== undefined) return this._devExeDir;
      this._devExeDir = '';
      try {
        const j = await API.localShell('(Get-Process ChromeHeart | Where-Object { $_.Path } | Select-Object -First 1).Path', 20);
        if (j && j.ok) this._devExeDir = String(j.stdout || '').trim();
      } catch (e) { /* 非桌面版 */ }
      const i = this._devExeDir.lastIndexOf('\\');
      this._devExeDir = i > 0 ? this._devExeDir.slice(0, i) : '';
      return this._devExeDir;
    },
    /* 相对路径 → 磁盘绝对路径。插件目录（Aegeansea/*）在 exe 旁，其余在 exe\app 下；
     * 设置了 devSrcRoot 时，主程序源码改用该目录（便于直接改开发树）。 */
    async devAbs(rel, isPlugin) {
      const p = String(rel || '').replace(/\//g, '\\').replace(/^\\+/, '');
      const base = String(store.settings.devSrcRoot || '').trim();
      if (!isPlugin && base) return p ? base.replace(/[\\/]+$/, '') + '\\' + p : base;
      const dir = await this.devExeDir();
      if (!dir) return '';
      return p ? dir + '\\' + (isPlugin ? p : 'app\\' + p) : dir;
    },
    /** rel: 形如 js/app.js:120；mode: open = 编辑器/资源管理器打开，select = 资源管理器定位 */
    async devOpen(rel, mode) {
      this.devMenu = null;
      rel = String(rel || '');
      const cut = rel.lastIndexOf(':');
      const hasLine = cut > 0 && /^\d+$/.test(rel.slice(cut + 1));
      const line = hasLine ? Number(rel.slice(cut + 1)) : 0;
      const path = hasLine ? rel.slice(0, cut) : rel;
      const abs = await this.devAbs(path, /^Aegeansea([\\/]|$)/i.test(path));
      if (!abs) { this.$toast('取不到本地路径：开发者工具的「打开」需要桌面版（/local 接口）', 'err'); return; }
      const ed = String(store.settings.devEditor || '').trim();
      const q = (s) => String(s).replace(/'/g, "''");
      let cmd;
      if (mode === 'select') {
        cmd = `if (Test-Path -LiteralPath '${q(abs)}') { Start-Process explorer.exe -ArgumentList '/select,"${abs}"' } else { Write-Error '路径不存在：${q(abs)}' }`;
      } else if (ed && /(^|[\\/])code(\.cmd|\.exe)?$/i.test(ed) && line) {
        cmd = `& '${q(ed)}' -g "${abs}:${line}"`;
      } else if (ed) {
        cmd = `& '${q(ed)}' '${q(abs)}'`;
      } else {
        cmd = `if (Test-Path -LiteralPath '${q(abs)}') { Invoke-Item -LiteralPath '${q(abs)}' } else { Write-Error '路径不存在：${q(abs)}' }`;
      }
      try {
        const j = await API.localShell(cmd, 30);
        if (!j || !j.ok) this.$toast('调起失败：' + ((j && j.error) || '未知错误'), 'err');
        else if (j.exit !== 0 && j.stderr) this.$toast('调起失败：' + j.stderr.trim().slice(0, 120), 'err');
      } catch (e) {
        this.$toast('调起失败：' + e.message, 'err');
      }
    },
    async devCopyPath(rel) {
      this.devMenu = null;
      const abs = await this.devAbs(String(rel || '').replace(/:\d+$/, ''), /^Aegeansea([\\/]|$)/i.test(rel || ''));
      this.devCopy(abs || rel);
    },
    /* 目标元素在 DOM 里的简短路径，便于回头搜源码 */
    devDomPath(target) {
      const out = [];
      let n = target;
      while (n && n.nodeType === 1 && out.length < 5) {
        const cls = (typeof n.className === 'string' ? n.className.trim().split(/\s+/).slice(0, 2) : []).join('.');
        out.unshift(n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + (cls ? '.' + cls : ''));
        n = n.parentElement;
      }
      return out.join(' > ');
    },
    devCopy(text) {
      this.devMenu = null;
      const s = String(text || '');
      try { navigator.clipboard.writeText(s); } catch (e) { /* 忽略 */ }
      this.$toast('已复制：' + (s.length > 60 ? s.slice(0, 60) + '…' : s));
    },
    openSplitPage(pg) {
      store.split.on = true;
      store.split.page = pg;
      this.drawer = false;
    },
    /* ---- 置顶栏：点击跳转 / 编辑 ---- */
    pinClick(p) {
      if (p.type === 'shrine') {
        const sh = (store.shrineItems || []).find(x => x.key === p.id);
        if (sh && typeof sh.run === 'function') {
          try { sh.run(); } catch (e) { this.$toast('插件入口执行失败：' + e.message, 'err'); }
        } else this.$toast('该插件暂无面板');
        return;
      }
      store.split.on = true;
      store.split.page = p.key;
      // 双保险：确保第二窗口内真正切到该会话（key 未变化时不会重建组件）
      this.$nextTick(() => {
        const c = this.$refs.splitChatEl;
        if (c && p.type === 'conv' && c.splitConvId !== p.id) c.splitConvId = p.id;
      });
    },
    pinLabel(it) {
      if (it.type === 'conv') { const c = store.conversations.find(x => x.id === it.id); return c ? (c.title || '未命名会话') : it.id; }
      if (it.type === 'page') { const n = NAV.find(x => x.id === it.id); return n ? n.label : it.id; }
      if (it.type === 'shrine') { const sh = (store.shrineItems || []).find(x => x.key === it.id); return sh ? sh.label : it.id; }
      return it.id;
    },
    pinHas(type, id) {
      const items = (store.settings.pins && store.settings.pins.items) || [];
      return items.some(x => x.type === type && x.id === id);
    },
    pinToggle(type, id) {
      if (!store.settings.pins) store.settings.pins = { items: [] };
      const pins = store.settings.pins;
      if (!Array.isArray(pins.items)) pins.items = [];
      const i = pins.items.findIndex(x => x.type === type && x.id === id);
      if (i >= 0) pins.items.splice(i, 1); else pins.items.push({ type, id });
      store.saveSettings();
    },
    pinMove(index, dir) {
      const items = store.settings.pins && store.settings.pins.items;
      if (!items) return;
      const j = index + dir;
      if (j < 0 || j >= items.length) return;
      const t = items[index]; items[index] = items[j]; items[j] = t;
      store.saveSettings();
    },
    /* 导航里点「首页」：回会话页并展开会话托盘 */
    /* 工具页顶部的返回：有当前会话就直接回会话，不是回空首页 */
    backFromPage() {
      store._toolBack = false;
      store.page = 'chat';
    },
    goHomeNav() {
      store.page = 'chat';
      store.drawerRequest = true;
      this.drawer = false;
      try { localStorage.setItem('ch.page', 'chat'); } catch (e) { /* 忽略 */ }
    },
    reload() { try { localStorage.setItem('ch.page', store.page); } catch (e) { } location.reload(); },
    /* 拖拽分割条调整左右宽度 */
    startDrag(e) {
      e.preventDefault();
      const mv = ev => {
        const pct = Math.min(78, Math.max(15, Math.round(ev.clientX / window.innerWidth * 100)));
        store.split.width = pct;
      };
      const up = () => { window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up); document.body.style.cursor = ''; };
      document.body.style.cursor = 'col-resize';
      window.addEventListener('mousemove', mv);
      window.addEventListener('mouseup', up);
    },
    /* ---- 自绘标题栏（甲板）：最小化 / 最大化 / 关闭 / 拖动 ---- */
    /* 甲板遮挡自检：量甲板底边与 .main 顶边，重叠就把 .main 下推补足；
       不重叠就清掉内联 margin，绝不参与正常布局 */
    deckGuard() {
      try {
        const dk = document.querySelector('.app-deck');
        const mn = document.querySelector('.main');
        if (!dk || !mn) { if (mn) mn.style.marginTop = ''; return; }
        const db = dk.getBoundingClientRect().bottom;
        const mt = mn.getBoundingClientRect().top;
        mn.style.marginTop = (mt < db - 0.5) ? Math.round(db - mt) + 'px' : '';
      } catch (e) { /* 量不了就算了，不影响主流程 */ }
    },
    winAct(a) {
      try { window.chrome.webview.postMessage({ t: 'win', a }); } catch (e) { /* 不是宿主环境 */ }
    },
    deckDrag(e) {
      if (e && e.button !== 0) return;          // 只在左键按下时拖动
      try { window.chrome.webview.postMessage({ t: 'drag' }); } catch (err) { /* 同上 */ }
    },
  },
  template: `
  <div class="shell" :class="{ 'is-frameless': frameless }">
    <!-- 甲板 = 自绘标题栏：只有无边框宿主才出现；在角色会话里染成角色主题色 -->
    <div v-if="frameless" class="app-deck" :class="{ tinted: !!deckTint }"
         :style="deckTint ? { '--dk-c': deckTint } : null" @mousedown="deckDrag">
      <span class="dk-logo"><ico name="sparkle" :size="13"/></span>
      <span class="dk-t">{{ deckTitle }}</span>
      <span class="dk-drag"></span>
      <span class="dk-btns">
        <button class="dk-b" title="最小化" @mousedown.stop @click.stop="winAct('min')"><i class="dk-g min"></i></button>
        <button class="dk-b" title="最大化 / 还原" @mousedown.stop @click.stop="winAct('max')"><i class="dk-g max"></i></button>
        <button class="dk-b close" title="关闭" @mousedown.stop @click.stop="winAct('close')"><i class="dk-g close"></i></button>
      </span>
    </div>
    <!-- 顶部灵动岛（分屏时只悬浮在主窗口上方；消息页自带顶部，不显示） -->
    <div class="island" v-if="store.loaded && store.page !== 'chat'" :style="store.split.on ? {left: store.split.width + '%'} : null" data-src="js/app.js:1162">
      <div class="isl-capsule" data-src="js/app.js:1163">
        <button class="isl-burger" :title="store.activeConvId ? '返回会话' : '返回首页'" @click="backFromPage()"><ico name="back" :size="18"/></button>
        <span class="isl-ico"><ico :name="curNav.icon" :size="15"/></span>
        <span class="isl-title">{{ curNav.label }}</span>
        <button class="isl-burger" title="导航" @click="drawer = true"><ico name="menu" :size="18"/></button>
      </div>
    </div>

    <main class="main" v-if="store.loaded">
      <div class="split-wrap">
        <!-- 第二窗口（左侧，默认收起） -->
        <div class="split-pane split-left" v-if="store.split.on" :style="{width: store.split.width + '%'}">
          <div class="spl-head pin-bar" v-if="splitKind !== 'logs'">
            <div class="pin-scroll">
              <button v-for="p in pinItems" :key="p.key" class="pin-btn" :class="{active: p.active}" :title="p.title" @click="pinClick(p)"
                      :data-plugin-id="p.type === 'shrine' ? p.id : null" data-src="js/app.js:1178">
                <ico :name="p.icon" :size="13"/> <span class="pin-label">{{ p.label }}</span>
              </button>
              <div v-if="!pinItems.length" class="pin-empty">置顶栏为空 · 点右侧 ＋ 添加</div>
            </div>
            <button class="btn ghost sm" title="编辑置顶栏" @click="pinEdit = !pinEdit"><ico :name="pinEdit ? 'x' : 'plus'" :size="13"/></button>
            <button class="btn ghost sm" title="关闭第二窗口" @click="store.split.on=false"><ico name="x" :size="13"/></button>

            <!-- 置顶栏编辑：勾选会话 / 页面 / 祂居插件 -->
            <div v-if="pinEdit" class="pin-edit" @click.stop>
              <div class="pin-edit-head">
                <b>置顶栏</b>
                <button class="btn ghost sm" @click="pinEdit=false"><ico name="x" :size="12"/></button>
              </div>
              <div class="pin-edit-body">
                <div class="ld-sec">已置顶（上下调整顺序）</div>
                <div v-for="(it, i) in (store.settings.pins && store.settings.pins.items) || []" :key="i" class="pin-ord">
                  <span class="pin-ord-name">{{ pinLabel(it) }}</span>
                  <button class="btn ghost sm" title="上移" @click="pinMove(i, -1)"><ico name="arrowUp" :size="12"/></button>
                  <button class="btn ghost sm" title="下移" @click="pinMove(i, 1)"><ico name="arrowDown" :size="12"/></button>
                  <button class="btn ghost sm" title="移除" @click="pinToggle(it.type, it.id)"><ico name="x" :size="11"/></button>
                </div>
                <div v-if="!((store.settings.pins && store.settings.pins.items) || []).length" class="hint" style="margin:0 0 8px">还没有置顶项</div>
                <div class="ld-sec">页面</div>
                <label v-for="n in navVisible" :key="'pg' + n.id" class="pin-opt">
                  <input type="checkbox" :checked="pinHas('page', n.id)" @change="pinToggle('page', n.id)">
                  <ico :name="n.icon" :size="13"/> <span>{{ n.label }}</span>
                </label>
                <div class="ld-sec">会话</div>
                <label v-for="c in store.conversations" :key="'cv' + c.id" class="pin-opt">
                  <input type="checkbox" :checked="pinHas('conv', c.id)" @change="pinToggle('conv', c.id)">
                  <ico name="chat" :size="13"/> <span>{{ c.seq ? '#' + String(c.seq).padStart(4, '0') + ' · ' : '' }}{{ c.title || '未命名会话' }}</span>
                </label>
                <div v-if="!store.conversations.length" class="hint" style="margin:0 0 8px">暂无会话</div>
                <div class="ld-sec">祂居插件</div>
                <label v-for="sh in store.shrineItems" :key="'sh' + sh.key" class="pin-opt">
                  <input type="checkbox" :checked="pinHas('shrine', sh.key)" @change="pinToggle('shrine', sh.key)">
                  <ico :name="sh.icon || 'sparkle'" :size="13"/> <span>{{ sh.label }}</span>
                </label>
                <div v-if="!store.shrineItems.length" class="hint" style="margin:0">暂无插件入口</div>
              </div>
            </div>
          </div>
          <div class="spl-body">
            <pg-chat v-if="splitKind==='chat' || splitKind==='conv'" ref="splitChatEl" :key="'sp-' + splitArg" panel="split" :pin-conv="splitKind==='conv' ? splitArg : ''"></pg-chat>
            <div v-else-if="splitKind==='logs'" class="logs-pane">
              <div class="lp-head">
                <b>运行日志（{{ store.logs.length }}）</b>
                <div style="display:flex;gap:6px">
                  <button class="btn ghost sm" @click="store.logs.splice(0)">清空</button>
                  <button class="btn ghost sm" title="关闭第二窗口" @click="store.split.on=false"><ico name="x" :size="12"/></button>
                </div>
              </div>
              <div class="lp-body">
                <div v-for="(l, i) in store.logs" :key="i" class="lp-line" :class="l.level"><span class="lp-t">{{ new Date(l.t).toLocaleTimeString('zh-CN', { hour12: false }) }}</span>{{ l.msg }}</div>
                <div v-if="!store.logs.length" class="lp-line">暂无日志</div>
              </div>
            </div>
            <component v-else-if="splitPageId" :is="'pg-' + splitPageId"></component>
          </div>
        </div>
        <!-- 拖拽分割条 -->
        <div class="split-divider" v-if="store.split.on" @mousedown="startDrag" title="拖拽调整宽度"></div>
        <!-- 主窗口 -->
        <div class="split-pane split-main" :style="store.split.on ? {width: (100 - store.split.width) + '%'} : {width: '100%'}">
          <component :is="currentComp"></component>
        </div>
      </div>
    </main>
    <main class="main" v-else style="display:flex;align-items:center;justify-content:center;color:var(--text-3)">
      加载中…
    </main>

    <!-- 记忆册：浮层，背后保留主界面以便背景模糊透出 -->
    <pg-memobook v-if="store.loaded && store.memobookOpen" class="mb-overlay"></pg-memobook>

    <!-- 右侧导航抽屉 -->
    <transition name="dr">
      <div v-if="drawer" class="drawer-mask" @click="drawer = false"></div>
    </transition>
    <transition name="dr">
      <aside v-if="drawer" class="drawer">
        <div class="drawer-head">
          <span class="dt"><ico name="crystal" :size="15"/> Chrome Heart</span>
          <button class="btn ghost sm" @click="drawer = false"><ico name="x" :size="14"/></button>
        </div>
        <nav class="isl-nav">
          <div v-for="n in navVisible" :key="n.id" class="isl-nav-item" :class="{active: store.page === n.id}" @click="n.id === 'chat' ? goHomeNav() : (store.page = n.id)" data-src="js/app.js:1265">
            <ico :name="n.icon" :size="17"/><span>{{ n.label }}</span>
          </div>
          <div class="isl-nav-item" :class="{active: store.split.on && store.split.page==='logs'}" @click="openSplitPage('logs')">
            <ico name="info" :size="17"/><span>运行日志</span>
          </div>
          <div class="isl-nav-item" @click="reload()">
            <ico name="refresh" :size="17"/><span>重载页面</span>
          </div>
        </nav>
        <div class="rail-foot" style="margin-top:auto">纯本地运行<br>数据不出浏览器</div>
      </aside>
    </transition>

    <!-- 开发者模式：右键「更多」 -->
    <div v-if="devMenu" class="dev-mask" @click="devMenu = null" @contextmenu.prevent="devMenu = null"></div>
    <div v-if="devMenu" class="dev-menu" :style="{ left: devMenu.x + 'px', top: devMenu.y + 'px' }" @click.stop>
      <div class="dm-tip mono">{{ devMenu.tip }}</div>
      <button v-for="(it, i) in devMenu.items" :key="i" @click="it.run()"><ico :name="it.icon" :size="13"/> {{ it.label }}</button>
    </div>

    <!-- 应用内确认弹窗（内嵌浏览器会拦截原生 confirm） -->
    <div v-if="store.confirmDlg" class="modal-mask" style="z-index:300" @click.self="answerConfirm(false)">
      <div class="modal" style="width:400px">
        <div class="modal-head"><span class="t">确认操作</span></div>
        <div class="modal-body" style="white-space:pre-line;font-size:13px;line-height:1.7">{{ store.confirmDlg.msg }}</div>
        <div class="modal-foot">
          <button class="btn" @click="answerConfirm(false)">取消</button>
          <button class="btn primary" @click="answerConfirm(true)">确定</button>
        </div>
      </div>
    </div>

    <div v-if="store.toastMsg" class="toast" :class="store.toastMsg.type">{{ store.toastMsg.msg }}</div>
  </div>
  `,
};

/* ---- 全局日志采集：console / fetch / 未捕获错误 汇入日志面板 ---- */
(function () {
  ['log', 'info', 'warn', 'error'].forEach(lv => {
    const orig = console[lv].bind(console);
    console[lv] = (...args) => {
      orig(...args);
      store.log(args.map(a => { try { return typeof a === 'object' ? JSON.stringify(a) : String(a); } catch (e) { return String(a); } }).join(' '), lv);
    };
  });
  window.addEventListener('error', e => store.log('JS 错误: ' + (e.error && e.error.stack || e.message), 'error'));
  window.addEventListener('unhandledrejection', e => store.log('未处理 Promise: ' + (e.reason && e.reason.stack || e.reason), 'error'));
  const of = window.fetch;
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    const m = (init && init.method) || 'GET';
    const t0 = Date.now();
    try {
      const r = await of(input, init);
      store.log(`fetch ${m} ${url} → ${r.status}（${Date.now() - t0}ms）`, r.ok ? 'info' : 'warn');
      return r;
    } catch (e) {
      store.log(`fetch ${m} ${url} → 失败: ${e.message}（${Date.now() - t0}ms）`, 'error');
      throw e;
    }
  };
})();

const app = Vue.createApp(App);
app.config.errorHandler = (err, instance, info) => {
  const component = instance && (instance.$options.name || instance.$options.__name) || 'unknown';
  store.log(`[Vue错误] 组件=${component} 阶段=${info} 错误=${err && err.stack || err}`, 'error');
  /* 同时打到控制台：只写 store.logs 的话，出问题在浏览器里完全看不见，
     排查时像是「什么都没发生」，之前聊天页白屏就是这么被藏了两天 */
  try { console.error('[Vue错误]', component, info, (err && err.stack) || err); } catch (e) { /* ignore */ }
};

// 全局 SVG 图标组件
app.component('ico', window.IcoComponent);
app.component('fine-range', window.FineRange);

/* v-media="url"：把地址装进 <audio>/<video>，.m3u8 走 hls.js（WebView2 原生不支持 HLS），
   其余直接赋 src。卸载时销毁 Hls 实例并释放媒体句柄，避免切页后连接泄漏。 */
app.directive('media', {
  mounted(el, b) {
    const v = b.value;
    if (!v) return;
    /* 本地库没应答（服务没起 / 上游拒绝）就退回原始直连，别让元素停在坏状态 */
    if (!el._vaultFallback) {
      el._vaultFallback = true;
      el.addEventListener('error', () => {
        if (!el._vaultSrc) return;
        const back = el._vaultSrc;
        el._vaultSrc = '';
        Util.vaultDead();
        el.src = back;
        if (el.load) el.load();
      });
    }
    if (typeof v === 'object') Util.attachMedia(el, v.url, v);
    else Util.attachMedia(el, v);
  },
  updated(el, b) {
    if (b.value === b.oldValue) return;
    const v = b.value;
    const url = (v && typeof v === 'object') ? v.url : v;
    if (!url || el._hlsUrl === url) return;
    /* 走本地库时 el.src 是 8085 的地址，和原始 url 不同，必须比原始值才判得准 */
    Util.attachMedia(el, url, (typeof v === 'object') ? v : null);
  },
  unmounted(el) { Util.detachMedia(el); },
});

// 页面组件
app.component('pg-chat', Pages.Chat);
app.component('pg-cli', Pages.Cli);
app.component('pg-contacts', Pages.Contacts);
app.component('pg-providers', Pages.Providers);
app.component('pg-market', Pages.Market);
app.component('pg-importer', Pages.Importer);
app.component('pg-dashboard', Pages.Dashboard);
app.component('pg-assets', Pages.Assets);
app.component('pg-config', Pages.Config);
app.component('pg-settings', Pages.Settings);
app.component('pg-memobook', Pages.Memobook);
app.component('plugin-admin', window.PluginAdmin);

// 全局注入：所有页面通过 this.store / 模板中的 store 访问共享状态
app.mixin({
  computed: {
    store() { return store; },
  },
  methods: {
    $toast(msg, type = '') {
      store.toastMsg = { msg, type };
      clearTimeout(store.toastTimer);
      store.toastTimer = setTimeout(() => { store.toastMsg = null; }, 2600);
    },
    // 应用内确认框，用法：if (!(await this.$confirm('...'))) return;
    $confirm(msg) {
      return new Promise(res => { store.confirmDlg = { msg, resolve: res }; });
    },
    answerConfirm(v) {
      const d = store.confirmDlg;
      store.confirmDlg = null;
      if (d) d.resolve(v);
    },
  },
});

app.config.globalProperties.Util = Util;
app.config.globalProperties.CTN = CTN;
app.directive('focus', { mounted(el) { el.focus(); } });

/* ===== 会话数据两层更替 =====
   逻辑1（实时层）：发一句记一句——各处的 persistConv / putConv 即是，不变。
   逻辑2（快照层）：每 60 分钟巡一轮所有会话：
     · 距上次记录新增满 10 轮 → 给这个会话记一次快照（这轮只记这一次）；
     · 会话变少（删了消息）→ 只记「行为日志」，不记会话内容；
       累计减少轮数追上新增轮数时补记一次快照，然后回到 60 分钟循环。
   快照存 kv 'conv.snap.data.v1'（每会话一份最新），元数据 'conv.snap.meta.v1'，
   行为日志 'conv.snap.log.v1'（最近 200 条）。 */
const ConvSnap = {
  KEY_META: 'conv.snap.meta.v1',
  KEY_DATA: 'conv.snap.data.v1',      // v2 时代的大对象（含图片字节），只用于清空
  KEY_LOG: 'conv.snap.log.v1',
  VER: 'v4',
  VER_KEY: 'conv.snap.ver.v1',
  PERIOD: 60 * 60 * 1000,   // 巡检周期
  MIN_NEW: 10,              // 记一次的门槛：新增 10 轮以上
  KEEP: 5,                  // 每个会话留几份
  _meta: null,
  _metaDirty: false,

  /* 「轮」按用户消息数算：一轮对话以用户开口为锚（墓碑消息已被删，不算轮） */
  roundsOf(conv) {
    return (conv.messages || []).filter(m => m && !m._del && m.role === 'user').length;
  },

  /* key 布局：索引一份（几百字节）+ 每份快照各占一个 key。
     以前 5 份全文塞在一个数组里，加一份就要把 5 份一起序列化重写——
     「记一次」的写入量 = 5 倍会话大小。拆开之后只写新的一份，淘汰才删 key */
  idxKey(convId) { return 'conv.snap.v4.' + convId + '.idx'; },
  dataKey(convId, n) { return 'conv.snap.v4.' + convId + '.' + n; },
  legacyKey(convId) { return 'conv.snap.v3.' + convId; },

  async start() {
    try { this._meta = (await DB.kvGet(this.KEY_META, {})) || {}; }
    catch (e) { this._meta = {}; }
    await this.tick(true);                       // 启动先建基线，不记快照
    setInterval(() => this.tick(), this.PERIOD);
  },

  /* meta 攒着写：一次巡检里有 N 个会话要更新，就应该写 1 次，而不是 N 次 */
  async _flushMeta() {
    if (!this._metaDirty) return;
    this._metaDirty = false;
    try { await DB.kvSet(this.KEY_META, this._meta); }
    catch (e) { this._metaDirty = true; /* 写不上就留着下次再试 */ }
  },

  async _log(type, conv, rounds, why) {
    try {
      const log = (await DB.kvGet(this.KEY_LOG, [])) || [];
      log.unshift({ at: Date.now(), type, why: why || '', convId: conv.id, title: conv.title || '', rounds });
      await DB.kvSet(this.KEY_LOG, log.slice(0, 200));
    } catch (e) { /* 日志失败不阻断 */ }
  },

  async _readIdx(convId) {
    let idx = [];
    try { idx = (await DB.kvGet(this.idxKey(convId), [])) || []; } catch (e) { idx = []; }
    if (!Array.isArray(idx) || !idx.length) idx = await this._migrateV3(convId);
    return Array.isArray(idx) ? idx : [];
  },

  /* v3 把整个 ring 塞在一个 key 里：读的时候搬成「一份一个 key」，搬完删旧 key */
  async _migrateV3(convId) {
    const out = [];
    try {
      const ring = (await DB.kvGet(this.legacyKey(convId), [])) || [];
      if (!Array.isArray(ring) || !ring.length) return out;
      let n = 0;
      for (const s of ring.slice(0, this.KEEP)) {
        n++;
        const rec = {
          n, ts: s.ts || 0, rounds: s.rounds || 0,
          count: s.count || (s.messages || []).length, title: s.title || '',
          why: 'migrated', messages: s.messages || [],
        };
        await DB.kvSet(this.dataKey(convId, n), rec);
        out.push({ n, ts: rec.ts, rounds: rec.rounds, count: rec.count, title: rec.title, why: rec.why });
      }
      await DB.kvSet(this.idxKey(convId), out);
      await DB.kvDel(this.legacyKey(convId));
    } catch (e) { /* 迁移失败就当没有，下次再试 */ }
    return out;
  },

  /* 记一次：只写「这一份 + 索引」。opt.withGraves = 连墓碑一起存（删除前的完整状态） */
  async _record(conv, cur, opt) {
    const o = opt || {};
    try {
      const idx = await this._readIdx(conv.id);
      const src = o.withGraves ? (conv.messages || []) : Util.liveOf(conv);
      const msgs = await DB.slimMessages(src);
      const n = idx.reduce((a, x) => Math.max(a, Number(x.n) || 0), 0) + 1;
      const ts = Date.now();
      const rec = { n, ts, rounds: cur, title: conv.title || '', count: msgs.length, why: o.why || 'tick', messages: msgs };
      await DB.kvSet(this.dataKey(conv.id, n), rec);
      idx.unshift({ n, ts, rounds: cur, count: msgs.length, title: rec.title, why: rec.why });
      const drop = idx.slice(this.KEEP);
      await DB.kvSet(this.idxKey(conv.id), idx.slice(0, this.KEEP));
      if (drop.length) {
        try { await DB.kvDelMany(drop.map(d => this.dataKey(conv.id, d.n))); } catch (e) { /* 删不掉只是占空间 */ }
      }
      /* 旧版把全部会话塞进一个 KEY_DATA 大对象（含图片 base64、且无人读取）：第一次进来清空 */
      try {
        const ver = await DB.kvGet(this.VER_KEY, '');
        if (ver !== this.VER) {
          await DB.kvSet(this.KEY_DATA, {});
          await DB.kvSet(this.VER_KEY, this.VER);
        }
      } catch (e) { /* 清不掉不影响记录 */ }
      this._meta = this._meta || {};   // 恢复/删除留底会在 start() 之前手动记一份，别在这里炸
      this._meta[conv.id] = { prev: cur, accNew: 0, accDec: 0, ts };
      this._metaDirty = true;
      if (!o.noFlush) await this._flushMeta();
      await this._log('record', conv, cur, rec.why);
    } catch (e) { console.warn('[ConvSnap] 记录失败', e); }
  },

  /* 删除时立刻留一份「删之前」：墓碑还在数组里，所以这份能完整还原，
     不用等 60 分钟巡检才发现「少了几轮」——那时候删的东西早就不在内存里了 */
  async snapshotNow(conv, why) {
    if (!conv || !conv.id) return false;
    try {
      await this._record(conv, this.roundsOf(conv), { why: why || 'delete', withGraves: true });
      return true;
    } catch (e) { return false; }
  },

  /* 恢复入口用：列出某会话现有几份（不带正文，别把几 MB 拉进界面） */
  async list(convId) {
    try {
      const idx = await this._readIdx(convId);
      return idx.map((s, i) => ({
        i, n: s.n, ts: s.ts || 0, rounds: s.rounds || 0,
        count: s.count || 0, title: s.title || '', why: s.why || '',
      }));
    } catch (e) { return []; }
  },

  /* 取第 i 份（0 = 最近一份），refId 已换回图片字节 */
  async pick(convId, i) {
    const idx = await this._readIdx(convId);
    const s = idx[i];
    if (!s) return null;
    let rec = null;
    try { rec = await DB.kvGet(this.dataKey(convId, s.n), null); } catch (e) { rec = null; }
    if (!rec) return null;
    const messages = JSON.parse(JSON.stringify(rec.messages || []));
    try { await DB.fillMedia(messages); } catch (e) { /* 图回填失败就只回文本，别整份丢掉 */ }
    return { ts: rec.ts || 0, rounds: rec.rounds || 0, count: messages.length, messages, why: rec.why || '' };
  },

  /* 会话改了 id，快照也要跟着搬家：每份快照和索引都按 convId 建 key，
     只换会话主键的话，旧索引留在旧 id 下、新 id 下一份都看不见。 */
  async rename(oldId, newId) {
    if (!oldId || !newId || oldId === newId) return 0;
    let idx = [];
    try { idx = await this._readIdx(oldId); } catch (e) { idx = []; }
    idx = Array.isArray(idx) ? idx : [];
    for (const it of idx) {
      try {
        const rec = await DB.kvGet(this.dataKey(oldId, it.n), null);
        if (rec) await DB.kvSet(this.dataKey(newId, it.n), rec);
        await DB.kvDel(this.dataKey(oldId, it.n));
      } catch (e) { /* 单份搬不动就跳过，别让整个改 id 失败 */ }
    }
    if (idx.length) {
      try {
        await DB.kvSet(this.idxKey(newId), idx);
        await DB.kvDel(this.idxKey(oldId));
      } catch (e) { /* ignore */ }
    }
    /* 老版本的「整 ring 塞一个 key」也一起搬，免得下次打开又搬出来覆盖新的 */
    try {
      const legacy = await DB.kvGet(this.legacyKey(oldId), null);
      if (legacy) { await DB.kvSet(this.legacyKey(newId), legacy); await DB.kvDel(this.legacyKey(oldId)); }
    } catch (e) { /* ignore */ }
    /* 巡检的记账（上次基线 / 累计新增）跟着换，否则新 id 会被当成全新会话重记一份 */
    try {
      if (this._meta && this._meta[oldId]) {
        this._meta[newId] = this._meta[oldId];
        delete this._meta[oldId];
        this._metaDirty = true;
        await this._flushMeta();
      }
    } catch (e) { /* ignore */ }
    return idx.length;
  },

  async tick(first) {
    const convs = store.conversations || [];
    for (const conv of convs) {
      const cur = this.roundsOf(conv);
      const m = this._meta[conv.id];
      if (!m) {
        /* 首次见到：已有 10 轮以上的存量会话直接记一次，薄会话只建基线 */
        if (cur >= this.MIN_NEW) await this._record(conv, cur, { why: 'first', noFlush: true });
        else { this._meta[conv.id] = { prev: cur, accNew: 0, accDec: 0, ts: Date.now() }; this._metaDirty = true; }
        continue;
      }
      const d = cur - m.prev;                  // 距上次巡到的轮数差
      m.prev = cur;
      this._metaDirty = true;
      if (d < 0) {
        /* 会话减少：记录行为，不记录会话（真正的留底在删除那一刻已经做了） */
        await this._log('decrease', conv, d);
        m.accDec += -d;
        /* 累计减少轮数达到新增轮数：补记一次，然后循环回 60 分钟节奏 */
        if (m.accNew > 0 && m.accDec >= m.accNew) await this._record(conv, cur, { why: 'dec', noFlush: true });
      } else {
        m.accNew += d;
        if (m.accNew >= this.MIN_NEW) await this._record(conv, cur, { why: 'new', noFlush: true });
      }
    }
    /* meta 整轮只写一次：以前每个会话每个分支都写一遍同一个大对象（N 个会话 = N 次全量写） */
    this._metaDirty = true;
    await this._flushMeta();
  },
};
window.ConvSnap = ConvSnap;   // 供数据概况页/调试查看

store.load().then(() => {
  window.__chromeHeartReady = true;
  try { store.applyUiTuning(); } catch (e) { /* 界面微调失败不阻塞启动 */ }
  Util.warmVisitImages();   // 画墙原图预热：不预热的话「带图串门 / 按名字找图」查不到墙上的图
  window.__flushPendingChatSave = async () => {
    const flushers = Array.from(window.__chatSaveFlushers || []);
    for (const flush of flushers) await flush();
  };
  window.__flushIndexedDb = () => DB.flushPending();
  // 清理已废弃的「汽水音乐控制」MCP 条目（对应服务已删除）
  try {
    if (Array.isArray(store.settings.mcpServers)) {
      const before = store.settings.mcpServers.length;
      store.settings.mcpServers = store.settings.mcpServers.filter(s => {
        if (!s) return false;
        const blob = String(s.id || '') + ' ' + String(s.command || '') + ' ' + String(s.args || '');
        return !(s.id === 'qishui' || /Windchimes[\\/]+providers[\\/]+qishui/i.test(blob));
      });
      if (store.settings.mcpServers.length !== before) store.saveSettings();
    }
  } catch (e) { /* ignore */ }
  document.documentElement.className = store.settings.theme || 'light';
  CH.loadEnabled();
  MCP.autoStart();
  // 启动同步：把配置中心的允许目录写入服务端 local-roots.txt，避免两者漂移导致所有路径被拒
  const lt = store.settings.ai && store.settings.ai.localTools;
  if (lt && lt.roots) API.localSetRoots(lt.roots).catch(() => { /* 非桌面版忽略 */ });
  ConvSnap.start(); // 会话数据逻辑2：60 分钟快照层（新增满 10 轮才记，减少只记行为）
  app.mount('#app');
  // 挂载完成：启动/重载进度条至少可见 520ms 再淡出
  try {
    const bb = document.getElementById('bootbar');
    if (bb) {
      const since = Date.now() - (Number(window.__chBootAt) || Date.now());
      const wait = Math.max(0, 520 - since);
      setTimeout(() => {
        bb.style.transition = 'opacity .3s ease';
        bb.style.opacity = '0';
        setTimeout(() => bb.remove(), 340);
      }, wait);
    }
  } catch (e) { /* ignore */ }
}).catch(err => {
  console.error(err);
  document.body.innerHTML = '<div style="padding:40px;font-family:sans-serif">数据加载失败：' + err.message + '</div>';
});

/* ===== 拖文件进来时，别让 WebView2 把页面导航走 =====
 * 默认行为：把一个 .js 拖到页面任意处，宿主会当「打开这个文件」，整个应用直接跳走。
 * 表现就是「拖上去没反应，然后页面白了」。
 * 这里在 document 层兜住：谁都不许导航；真正要接文件的块自己 @drop.prevent 处理。
 */
document.addEventListener('dragover', (e) => { if (!e.defaultPrevented) e.preventDefault(); }, false);
document.addEventListener('drop', (e) => { if (!e.defaultPrevented) e.preventDefault(); }, false);
