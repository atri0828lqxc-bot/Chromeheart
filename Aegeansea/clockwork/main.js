/* Clockwork · 定时任务（Aegeansea 插件）
 * 两种来源：
 *   source: 'user' —— 用户在「祂居 → 定时任务」面板里设定
 *   source: 'ai'   —— AI 通过工具 clockwork_schedule 给自己设定
 * 到点或倒计时结束后：把一条「定时提醒」写进目标会话（含所属来源与可选范围上下文），
 * 再触发该会话角色正常回复，即“插件提醒 AI 该做什么了”。
 * 存储：localStorage 键 ae.clockwork.v2（v1 自动迁移）
 */
(function () {
  if (!window.AE) { console.warn('[Clockwork] 未找到 Aegeansea 引导，插件跳过'); return; }

  const KEY = 'ae.clockwork.v2';
  const OLD_KEY = 'ae.clockwork.v1';
  const TICK_MS = 15000;            // 调度检查间隔
  const SCOPE_LABEL = {
    none: '不附带上下文',
    recent: '最近若干条消息',
    infinite: '无穷（全部消息）',
    summary: '会话摘要',
    full: '全部会话（截断）',
  };

  /* "HH:MM" ↔ 分钟数（作息窗口用） */
  function hmToMin(v) {
    if (typeof v === 'number') return Math.min(1439, Math.max(0, Math.round(v)));
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || '').trim());
    if (!m) return -1;
    const h = Number(m[1]), mi = Number(m[2]);
    if (h < 0 || h > 23 || mi < 0 || mi > 59) return -1;
    return h * 60 + mi;
  }
  function minToHm(n) {
    n = Math.min(1439, Math.max(0, Math.round(Number(n) || 0)));
    return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
  }
  function dayMin(v, def) { const m = hmToMin(v); return m >= 0 ? m : def; }

  /* ---------------- 存储 ---------------- */
  function normalize(t) {
    return {
      id: t.id,
      title: t.title || '',
      prompt: t.prompt || '',
      source: t.source === 'ai' ? 'ai' : 'user',
      creatorName: t.creatorName || '',
      creatorId: t.creatorId || '',
      targetCompId: t.targetCompId || '',   // 目标角色：这条任务由会话里的哪个角色来执行（空=按到场角色自动）
      kind: t.kind === 'once' ? 'once' : 'interval',
      everyMode: t.everyMode === 'random' ? 'random' : 'fixed',   // 连续随机启用（fixed=固定分钟）
      dailyOn: !!t.dailyOn || t.randBase === 'daily',             // 作息随机启用（可与连续随机同时开）
      randBase: t.randBase === 'daily' ? 'daily' : 'continuous',  // 旧字段，仅存档兼容
      dayStart: dayMin(t.dayStart, 480),    // 作息起点（分钟数，默认 08:00）
      dayEnd: dayMin(t.dayEnd, 1380),       // 作息终点（分钟数，默认 23:00）
      everyMin: Math.max(1, Number(t.everyMin) || 30),
      randMin: Math.max(1, Number(t.randMin) || 5),
      randMax: Math.max(Math.max(1, Number(t.randMin) || 5), Math.max(1, Number(t.randMax) || 60)),
      randAlgo: validAlgo(t.randAlgo) ? t.randAlgo : '',   // 随机种子团：空=跟随全局设置
      nextAt: Number(t.nextAt) || 0,   // random 模式的下一次触发时刻
      retryAt: Number(t.retryAt) || 0, // 触发失败后的退避截止时刻
      netTries: Math.max(0, Number(t.netTries) || 0), // 到点探测网络连续不通的次数（1 次=已延后 45s，2 次=抛弃）
      onceMin: Math.max(1, Number(t.onceMin) || 0) || 0,
      at: Number(t.at) || 0,
      contextScope: SCOPE_LABEL[t.contextScope] ? t.contextScope : 'recent',
      contextCount: Math.max(1, Number(t.contextCount) || 1),
      maxRuns: Math.max(0, Number(t.maxRuns) || 0),
      runs: Math.max(0, Number(t.runs) || 0),
      targetTool: t.targetTool || '',
      silent: !!t.silent,
      convId: t.convId || '',
      enabled: t.enabled !== false,
      pinned: !!t.pinned,               // 置顶显示在列表顶部
      origin: String(t.origin || ''),   // 来源标记（如 mindcore），跨插件识别
      collapsed: !!t.collapsed,         // 卡片折叠
      done: !!t.done,
      createdAt: Number(t.createdAt) || Date.now(),
      lastRun: Number(t.lastRun) || 0,
      fails: Number(t.fails) || 0,
    };
  }
  function load() {
    try {
      let raw = localStorage.getItem(KEY);
      if (!raw) {
        // v1 → v2：旧任务全部视为用户设定、按间隔循环
        const old = JSON.parse(localStorage.getItem(OLD_KEY) || '[]');
        if (Array.isArray(old) && old.length) {
          const migrated = old.map(t => normalize(Object.assign({ source: 'user', kind: 'interval' }, t)));
          localStorage.setItem(KEY, JSON.stringify(migrated));
          localStorage.removeItem(OLD_KEY);
          return migrated;
        }
        return [];
      }
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v.map(normalize) : [];
    } catch (e) { return []; }
  }
  function save(list) { localStorage.setItem(KEY, JSON.stringify(list)); }
  function uid() { return 'cw_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  /* ---------------- 上下文 ---------------- */
  function msgName(m) {
    if (m.role === 'user') return (store.settings && store.settings.userNick) || 'TA';
    const c = (store.companions || []).find(x => x.id === m.companionId);
    return c ? c.name : 'AI';
  }
  function msgLine(m) {
    if (m.duet) {
      const rows = (m.duet.rounds || []).map(r => r.name + '：' + r.text).join(' / ');
      return '[AI 对话] ' + (m.duet.topic || '') + '｜' + rows;
    }
    if (m.media) return '[媒体] ' + (m.media.title || m.media.kind || '');
    const text = String(m.content || '').replace(/\s+/g, ' ').trim();
    return msgName(m) + '：' + (text.length > 200 ? text.slice(0, 200) + '…' : text);
  }
  /* 角色所属容器的上下文抛弃逻辑 → 该角色 0（跟随容器）时的实际携带量：
   * 截断策略 = maxContextLength 轮；-1 不限 / 压缩策略 = 0（全带，压缩与窗口封顶由主程序执行） */
  function containerCtxN(c) {
    let ai = null;
    try {
      ai = (typeof CTN !== 'undefined' && CTN.aiFor) ? CTN.aiFor(c) : (store.settings && store.settings.ai);
    } catch (e) { ai = (store.settings && store.settings.ai) || null; }
    if (!ai) return 0;
    if (ai.contextStrategy === 'compress') return 0;
    const m = Number(ai.maxContextLength);
    return (!isFinite(m) || m < 0) ? 0 : Math.max(0, Math.round(m));
  }
  function containerCtxInfo(c) {
    let ai = null;
    try {
      ai = (typeof CTN !== 'undefined' && CTN.aiFor) ? CTN.aiFor(c) : (store.settings && store.settings.ai);
    } catch (e) { ai = (store.settings && store.settings.ai) || null; }
    return { strat: (ai && ai.contextStrategy === 'compress') ? '压缩' : '截断', n: containerCtxN(c) };
  }
  const ROLE_DEF_N = 15;   // 单角色默认携带量
  /* 有效携带量：>0 用自定义；填 0 = 跟随容器继承值；从未配置 = 默认 15 */
  function roleN(id, perMap) {
    const has = perMap && Object.prototype.hasOwnProperty.call(perMap, id);
    const v = has ? Number(perMap[id]) : NaN;
    if (isFinite(v) && v > 0) return Math.round(v);
    if (has && v === 0) {
      const c = (store.companions || []).find(x => x.id === id);
      return c ? containerCtxN(c) : 0;
    }
    return ROLE_DEF_N;
  }
  /* 按角色挑选上下文：comps 参与的角色对象（空=全部角色）；perMap 每角色携带条数（0=全选，缺省继承容器）。
     用户消息视为「对话的另一方」始终带上，条数取所选角色携带量的最大值（有任一全选则不限）。 */
  function pickByRoles(msgs, comps, perMap) {
    const selIds = new Set(comps.map(c => c.id));
    let userN = 0, anyAll = comps.length === 0;
    for (const c of comps) {
      const n = roleN(c.id, perMap);
      if (n === 0) anyAll = true; else userN = Math.max(userN, n);
    }
    const seen = {};
    const take = [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      let key, n;
      if (m.role === 'user') {
        key = '\u0000user'; n = anyAll ? 0 : userN;
      } else if (m.role === 'assistant') {
        key = m.companionId || '\u0000ai';
        if (selIds.size && !selIds.has(key)) continue;
        n = roleN(key, perMap);
      } else continue;
      const c = seen[key] || 0;
      if (n > 0 && c >= n) continue;
      seen[key] = c + 1;
      take.push(m);
    }
    return take.reverse();
  }
  /* 返回 { text, n }：text 拼进提醒正文，n 是实际携带条数（卡片与详情只显示数量） */
  function ctxBlock(task, conv) {
    const scope = task.contextScope || 'recent';
    if (scope === 'none') return { text: '', n: 0 };
    const msgs = (conv.messages || []).filter(m => !m.streaming && (m.content || m.duet || m.media));
    if (!msgs.length) return { text: '', n: 0 };

    if (scope === 'summary') {
      const s = conv.contextSummary;
      if (s && s.text) return { text: '\n\n【上下文 · 会话摘要】' + s.text, n: -1 };
      // 没有摘要时回落到最近 20 条
    }
    // 无穷 = 不限条数（全部消息）；recent = 按设置里每角色的携带量挑选
    let picked, head;
    if (scope === 'infinite') {
      picked = msgs;
      head = '全部 ' + picked.length + ' 条';
    } else if (scope === 'full') {
      picked = msgs.slice(-80);
      head = '全部会话（最近 ' + picked.length + ' 条，单条已截断）';
    } else if (scope === 'summary') {
      picked = msgs.slice(-20);
      head = '摘要回落 · 最近 ' + picked.length + ' 条';
    } else {
      const s = setCfg();
      /* 只算这条任务所在会话的角色：别的会话的角色不该混进上下文（详情里那串名字就是它漏出来的） */
      const ids = new Set([...(conv.memberIds || []), conv.companionId].filter(Boolean));
      const all = (store.companions || []).filter(c => ids.has(c.id));
      const sel = (s.ctxRoles && s.ctxRoles.length)
        ? s.ctxRoles.map(id => all.find(c => c.id === id)).filter(Boolean)
        : all.slice();
      picked = pickByRoles(msgs, sel, s.ctxPerRole || {});
      head = '按角色携带 · 共 ' + picked.length + ' 条';
    }
    const body = picked.map(msgLine).join('\n');
    return { text: '\n\n【上下文 · ' + head + '】\n' + body, n: picked.length };
  }

  /* ---------------- 触发一条任务 ---------------- */
  function run(task) {
    const conv = (store.conversations || []).find(c => c.id === task.convId);
    if (!conv) { AE.log('任务「' + (task.title || task.id) + '」目标会话不存在，已跳过', 'error'); return false; }

    const tgtComp = task.targetCompId ? (store.companions || []).find(c => c.id === task.targetCompId) : null;
    const who = task.source === 'ai'
      ? '由你（' + (task.creatorName || 'AI') + '）此前自己设定'
      : '由 TA 设定';
    const ctx = ctxBlock(task, conv);
    const nowStr = new Date().toLocaleString('zh-CN', { hour12: false, weekday: 'short' });
    const text = '【Clockwork · 定时提醒】任务「' + (task.title || '未命名') + '」到点了（' + who + '）。\n'
      + '【触发时刻】' + nowStr + '（以下要求按此刻的会话现状执行，不要复述旧结果）\n'
      + (tgtComp ? '【点名角色】' + tgtComp.name + '（由 TA 来回应，其它角色不用抢答）\n' : '')
      + '【现在要做的】' + (task.prompt || '（未填写内容）')
      + (task.targetTool ? '\n【要调用的工具】' + task.targetTool + '（请优先用它来完成上面的任务）' : '')
      + ctx.text
      + '\n\n（系统定时提醒：请直接开始执行，不必再向 TA 确认。）';

    const msg = {
      id: Util.uid(), role: 'system', content: text, ts: Date.now(),
      from: 'clockwork', _remote: true, cw: true, cwTaskId: task.id, cwSource: task.source,
      cwTitle: task.title || '', cwPrompt: task.prompt || '', cwTool: task.targetTool || '',
      cwCtx: ctx.n > 0 ? ctx.n + ' 条' : (ctx.n === -1 ? '摘要' : '无上下文'), cwSilent: !!task.silent,
      // 胶囊主题色：用发起角色的颜色（用户设的任务回落开会话里第一个角色）
      companionId: task.targetCompId || task.creatorId || '',
    };
    conv.messages = conv.messages || [];
    conv.messages.push(msg);
    conv.updatedAt = Date.now();
    task.lastRun = Date.now();
    task.runs = (task.runs || 0) + 1;
    if (task.maxRuns > 0 && task.runs >= task.maxRuns) { task.done = true; task.enabled = false; }
    try { DB.putConv(conv); } catch (e) { }
    try { window.__remoteTrigger && window.__remoteTrigger(conv.id); } catch (e) { }
    AE.log('定时提醒已发出：' + (task.title || task.id), 'info');
    return true;
  }

  /* ---------------- 调度 ---------------- */
  /* 到点判定：'due' 正常触发 / 'miss' 错过了（停机、睡眠、断网期间）→ 不补发，直接重排
   * 宽限期 5 分钟：只容忍 tick 抖动，不容忍关机一整晚带来的「开机立刻全弹」 */
  const MISS_GRACE_MS = 5 * 60000;
  function dueState(t, now) {
    if (!t.enabled || t.done) return 'off';
    if (t.retryAt && now < t.retryAt) return 'off';          // 失败退避中
    if (t.kind === 'once') {
      if (!(t.at > 0) || now < t.at) return 'off';
      return now - t.at > 86400000 ? 'miss' : 'due';          // 一次性提醒超过一天就算过期
    }
    if ((t.everyMode || 'fixed') === 'random') {
      const nx = Number(t.nextAt) || 0;
      if (!nx) return now - (t.lastRun || 0) >= Math.max(1, t.randMin || 5) * 60000 ? 'due' : 'off';
      if (now < nx) return 'off';
      return now - nx > MISS_GRACE_MS ? 'miss' : 'due';
    }
    const due = (t.lastRun || 0) + Math.max(1, t.everyMin) * 60000;
    if (now < due) return 'off';
    return now - due > MISS_GRACE_MS ? 'miss' : 'due';
  }
  function isDue(t, now) { return dueState(t, now) === 'due'; }
  /* ---------------- 连通性探测 ----------------
   * 到点后不做时间盲等，直接真探测：GET(no-cors) 任一地址拿到响应即算链路通。
   * 不通 → 延后 45 秒再探一次；仍不通 → 放弃本次（提示用户，不补发）。
   * navigator.onLine 只当快速否定的前置判断：WebView2 里它常年为 true，不能当唯一依据。 */
  /* 探测地址：国内可达的放前面。原来把两个 gstatic 排在最前，
     在「没有代理 / 走无线」的网络里要各白等 4 秒才轮到百度——
     虽然 Promise.any 最终仍判通，但触发会被拖慢好几秒，看着像连不上 */
  const NET_PROBES = [
    'https://www.baidu.com/favicon.ico',
    'https://www.qq.com/favicon.ico',
    'https://www.gstatic.com/generate_204',
  ];
  const NET_TIMEOUT_MS = 4000;   // 单个探测地址的超时
  const NET_RETRY_MS = 45000;    // 不通时延后多久再试
  function probeOne(url, timeoutMs) {
    return new Promise(resolve => {
      let done = false, tid = null;
      const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      const finish = v => {
        if (done) return;
        done = true;
        if (tid) clearTimeout(tid);
        resolve(v);
      };
      tid = setTimeout(() => { try { ctrl && ctrl.abort(); } catch (e) { } finish(false); }, timeoutMs);
      try {
        fetch(url + (url.indexOf('?') >= 0 ? '&' : '?') + '_=' + Date.now(), {
          method: 'GET', mode: 'no-cors', cache: 'no-store',
          signal: ctrl ? ctrl.signal : undefined,
        }).then(() => finish(true), () => finish(false));
      } catch (e) { finish(false); }
    });
  }
  async function probeNet() {
    try { if (typeof navigator !== 'undefined' && navigator.onLine === false) return false; } catch (e) { }
    /* 并行探测：任一地址回包即通，最坏只等一个超时（4s）。
       老 WebView2 没有 Promise.any 时退回串行。 */
    if (typeof Promise.any === 'function') {
      try {
        await Promise.any(NET_PROBES.map(u =>
          probeOne(u, NET_TIMEOUT_MS).then(ok => ok ? true : Promise.reject(new Error('probe-fail')))));
        return true;
      } catch (e) { return false; }
    }
    for (const url of NET_PROBES) {
      if (await probeOne(url, NET_TIMEOUT_MS)) return true;
    }
    return false;
  }
  /* 解析任务生效的作息窗口：任务目标会话里有角色被「我的作息」勾选 → 实时读全局作息（只读绑定）；
   * 没有绑定 → 回落任务自带窗口（旧数据兼容） */
  function restWin(t) {
    const s = setCfg();
    const roles = s.restRoles || [];
    let bound = false;
    if (roles.length) {
      if (t.creatorId && roles.includes(t.creatorId)) bound = true;
      else {
        const conv = (store.conversations || []).find(x => x.id === t.convId);
        if (conv && (conv.memberIds || []).some(id => roles.includes(id))) bound = true;
      }
    }
    if (!bound) return null;
    return {
      ds: Math.min(1439, Math.max(0, Number(s.restStart) || 480)),
      de: Math.min(1439, Math.max(0, Number(s.restEnd) || 1380)),
    };
  }
  /* 窗口跨度（分钟）：终点<=起点 = 跨零点窗口（如 19:00~06:00 = 660 分钟） */
  function winSpan(ds, de) {
    const n = ((de - ds) + 1440) % 1440;
    return n > 0 ? n : 1440;
  }
  /* 日际更替点 = 睡眠窗口中点（用户的「一天」从更替点到下一个更替点）
   * 例：清醒 07:00~23:00 → 睡眠 23:00~07:00 → 中点 03:00 → 更替点 03:00；
   *     清醒 19:00~06:00 → 睡眠 06:00~19:00 → 中点 12:30 → 更替点 12:30。
   * 全天清醒（无睡眠）时退回 0 点。 */
  function rolloverMin(ds, de) {
    const awake = winSpan(ds, de);
    if (awake >= 1440) return 0;
    return Math.round((de + (1440 - awake) / 2) % 1440);
  }
  /* 用户日的起点：最近一个更替点时刻 */
  function userDay0(now, rollMin) {
    const d = new Date(now);
    const mid = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() + rollMin * 60000;
    return now >= mid ? mid : mid - 86400000;
  }
  /* 在每日窗口序列里掷出下一次触发时刻（支持跨零点窗口，如 19:00~次日06:00）
   * randOn=false：窗口内均匀随机；randOn=true：lo~hi 随机倒计时，受窗口约束（first=第一次钳到窗口终点） */
  function nextInWindow(ds, de, randOn, first, lo, hi, now) {
    const span = winSpan(ds, de);
    /* 用「日际更替点」做锚点枚举窗口：一个用户日（更替点→次更替点）恰含一个完整清醒窗口 */
    const rollMin = rolloverMin(ds, de);
    const base = userDay0(now, rollMin);
    const offAnchor = ((ds - rollMin) % 1440 + 1440) % 1440;
    const roll = () => Math.round((lo + Math.random() * (hi - lo)) * 60000);
    for (let off = 0; off <= 1; off++) {
      const ws = base + off * 86400000 + offAnchor * 60000;
      const we = ws + span * 60000;
      if (we <= now + 30000) continue;                            // 该窗口已结束（30 秒缓冲防立刻触发）
      if (now < ws) {                                             // 窗口未开始：从起点起随机
        return Math.round(randOn ? ws + roll() : ws + Math.random() * span * 60000);
      }
      if (!randOn) return Math.round(now + Math.random() * (we - now));   // 纯作息：剩余窗口均匀随机
      const cand = now + roll();
      if (cand <= we) return cand;                                // 窗口内：照常
      if (first) return we;                                       // 第一次一定触发：钳到窗口终点
      return ws + 86400000 + roll();                              // 后续越界：本窗口停止，下一用户日的窗口起点重新随机
    }
    return now + 60000;   // 兜底
  }
  /* ---------------- 随机种子团（共享模块 Aegeansea/randplan.js） ----------------
   * 概率型 poisson/sine：期望 N 次，未在线的时刻按概率丢弃（实际可能少于 N）
   * 定额型 strat/shaped：在线就执行满 N 次（适合搭配作息）
   */
  const ALGO_KEYS = ['poisson', 'sine', 'strat', 'shaped'];
  function validAlgo(k) { return ALGO_KEYS.indexOf(k) >= 0 ? k : ''; }
  function RP() { try { return window.RandPlan || null; } catch (e) { return null; } }
  /* 共享模块没就绪时的兜底描述（只影响界面文案，不影响算法） */
  const ALGO_FALLBACK = [
    { key: 'poisson', name: '泊松事件流', kind: 'prob', note: '期望 N 次，主机在线时不一定执行满 N 次 —— 没在线的时刻按概率丢弃。' },
    { key: 'sine', name: '正弦伪随机', kind: 'prob', note: '期望 N 次，最密的地方是作息时段的中点；未在线的时刻同样被丢弃。' },
    { key: 'strat', name: '分层抖动', kind: 'fixed', note: '主机在线就一定执行满 N 次 —— 时段切成 N 份各取一点，不扎堆。' },
    { key: 'shaped', name: '双峰形状', kind: 'fixed', note: '主机在线就一定执行满 N 次 —— 作息前段与后段各一个高峰，最像人写的。' },
  ];
  function algoListOf() {
    const R = RP();
    return (R && R.ALGOS && R.ALGOS.length) ? R.ALGOS : ALGO_FALLBACK;
  }
  function algoKeyOf(t) { return validAlgo(t && t.randAlgo) || validAlgo(setCfg().randAlgo) || 'shaped'; }
  /* 清醒窗口 → 相对用户日（更替点起算）的在线时段，跨零点拆两段 */
  function onlineSegs(ds, de) {
    const roll = rolloverMin(ds, de);
    const a = (((ds - roll) % 1440) + 1440) % 1440 / 60;
    const b = (((de - roll) % 1440) + 1440) % 1440 / 60;
    return b > a ? [[a, b]] : [[a, 24], [0, b]];
  }
  /* 每天打算触发几次：开了连续随机就按 MIN/MAX 的均值推密度，纯作息默认 2 小时一次 */
  function dailyWill(t, spanMin) {
    const randOn = (t.everyMode || 'fixed') === 'random';
    const avg = randOn
      ? Math.max(1, (Math.max(1, Number(t.randMin) || 5) + Math.max(1, Number(t.randMax) || 5)) / 2)
      : 120;
    return Math.max(1, Math.min(48, Math.round((spanMin || 720) / avg)));
  }
  /* 用日计划取下一次触发（没有共享模块时返回 0，由调用方回落旧逻辑） */
  function nextByPlan(t, now) {
    const R = RP();
    if (!R) return 0;
    const rw = restWin(t);
    const ds = rw ? rw.ds : Math.min(1439, Math.max(0, Number(t.dayStart) || 480));
    const de = rw ? rw.de : Math.min(1439, Math.max(0, Number(t.dayEnd) || 1380));
    const roll = rolloverMin(ds, de);
    const span = winSpan(ds, de);
    const nx = R.nextAfter({
      taskId: t.id,
      algo: algoKeyOf(t),
      will: dailyWill(t, span),
      online: onlineSegs(ds, de),
      minGapMin: 15,
    }, now, roll);
    return nx || 0;
  }
  /* 随机间隔任务：掷出下一次触发时刻（nextAt）
   * 三态：
   *   仅连续随机（randOn）：now + rand(min~max)
   *   仅作息（dailyOn）：当天窗口内均匀随机一个时刻
   *   二者同开（窗口随机）：在 [min~max] 里掷倒计时，但受当日窗口约束——
   *     第一次与每次掷出的值都不能越过当日终点（randMax 自动钳到窗口跨度内）；
   *     若掷出落在窗口外（当日剩余不够），今日停止，等下一日从起点重新随机 */
  function rollNext(t, now) {
    now = now || Date.now();
    const randOn = t.everyMode === 'random';
    const dailyOn = !!t.dailyOn;
    const d = new Date(now);
    const day0 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    if (randOn && !dailyOn) {
      const lo = Math.max(1, Number(t.randMin) || 5);
      const hi = Math.max(lo, Number(t.randMax) || lo);
      t.nextAt = now + Math.round((lo + Math.random() * (hi - lo)) * 60000);
      return;
    }
    const rw = restWin(t);   // 只读绑定：勾选角色的实时作息；未绑定回落任务自带
    const ds = rw ? rw.ds : Math.min(1439, Math.max(0, Number(t.dayStart) || 480));
    const de = rw ? rw.de : Math.min(1439, Math.max(0, Number(t.dayEnd) || 1380));
    /* 作息相关（纯作息 / 窗口随机）统一走「随机种子团」：
     * 按用户日生成整张时刻表，取 now 之后的下一个 —— 断电重启重算结果一致 */
    if (dailyOn) {
      const nx = nextByPlan(t, now);
      if (nx) { t.nextAt = nx; return; }
    }
    if (!randOn && dailyOn) {
      t.nextAt = nextInWindow(ds, de, false, false, 0, 0, now);   // 共享模块缺失时的回落
      return;
    }
    /* 窗口随机（二者同开）：randMax 钳到窗口跨度内（跨零点窗口取实际跨度） */
    const lo = Math.max(1, Number(t.randMin) || 5);
    const hi = Math.max(lo, Math.min(Number(t.randMax) || lo, winSpan(ds, de)));
    t.nextAt = nextInWindow(ds, de, true, !(Number(t.runs) > 0), lo, hi, now);
  }
  /* 「我的作息」：勾选角色创建的随机任务自动套用全局作息窗口（任务没显式指定时） */
  function applyRest(t, compId) {
    const s = setCfg();
    if (!compId || !(s.restRoles || []).includes(compId)) return false;
    if ((t.everyMode || 'fixed') !== 'random') return false;
    t.dailyOn = true;
    t.randBase = 'daily';
    t.dayStart = Math.min(1439, Math.max(0, Number(s.restStart) || 480));
    t.dayEnd = Math.min(1439, Math.max(0, Number(s.restEnd) || 1380));
    return true;
  }
  let timer = null;
  let ticking = false;

  /* 往会话里补一条系统提示（不带 _remote / cw，避免它又被当成触发源让模型再答一遍） */
  function pushSys(convId, text, compId) {
    try {
      const conv = (store.conversations || []).find(c => c.id === convId);
      if (!conv) return false;
      conv.messages = conv.messages || [];
      conv.messages.push({
        id: Util.uid(), role: 'system', content: text, ts: Date.now(),
        from: 'clockwork-tip', cwTip: true, companionId: compId || '',
      });
      conv.updatedAt = Date.now();
      try { DB.putConv(conv); } catch (e) { }
      return true;
    } catch (e) { return false; }
  }

  /* 任务变更通知：**会进模型上下文**（不带 cwTip），AI 下次对话能读到并自行审阅，
     需要调整就用 clockwork_update，需要执行就用对应工具 —— 保持自然语言理解，不写死动作 */
  function pushNotice(convId, text, compId) {
    try {
      const conv = (store.conversations || []).find(c => c.id === convId);
      if (!conv) return false;
      conv.messages = conv.messages || [];
      conv.messages.push({
        id: Util.uid(), role: 'system', content: text, ts: Date.now(),
        from: 'clockwork-task', companionId: compId || '',
      });
      conv.updatedAt = Date.now();
      try { DB.putConv(conv); } catch (e) { }
      return true;
    } catch (e) { return false; }
  }
  /* 任务节奏的人话描述（通知里用，让 AI 不用自己算） */
  function whenText(t) {
    if (!t) return '';
    if (t.kind === 'once') return Math.max(1, Math.round(Number(t.onceMin) || 1)) + ' 分钟后触发一次';
    if ((t.everyMode || 'fixed') === 'random') {
      return (t.randBase === 'daily' && t.dailyOn)
        ? ('每天 ' + minToHm(t.dayStart) + '~' + minToHm(t.dayEnd) + ' 之间随机一刻')
        : ('随机间隔（' + t.randMin + '~' + t.randMax + ' 分钟）');
    }
    return '每 ' + (t.everyMin || 30) + ' 分钟';
  }
  /* 用户每一次手动改动任务都通知 AI —— 新建 / 修改 / 启用 / 停用 / 删除。
     通知进模型上下文，AI 自行审阅：冲突就 clockwork_update 调，要干活就用对应工具 */
  function notifyTaskChanged(t, action) {
    if (!t || !t.convId) return;
    const who = t.targetCompId || t.creatorId || '';
    const name = '「' + (t.title || '未命名') + '」';
    const VERB = { create: '新建了', update: '改动了', enable: '启用了', disable: '停用了', remove: '删除了' };
    const verb = VERB[action] || '调整了';
    let body = '', tail = '';
    if (action === 'remove') {
      body = '【任务内容】' + (t.prompt || '（未填写内容）') + '\n';
      tail = '任务已删除，到点不要再执行它。如果这其实是你想要的长期安排，可以自己用 clockwork_schedule 重建。';
    } else if (action === 'disable') {
      body = '【原节奏】' + whenText(t) + '\n';
      tail = '已停用，到点不会再有提醒；这段时间不用主动执行它。';
    } else {
      body = '【节奏】' + whenText(t) + '\n【到点要做的】' + (t.prompt || '（未填写内容）') + '\n【任务 id】' + t.id + '\n';
      tail = action === 'create'
        ? '请审阅这条安排：时间或频率跟你的作息、手头的事冲突，就用 clockwork_update 按上面的 id 调整；'
          + '如果它其实是让你写日记 / 记录 / 做某件具体的事，到点直接用对应的工具完成即可，不用再向 TA 申请确认。'
        : '按新的安排来即可；觉得不合适就用 clockwork_update 调整。';
    }
    const text = '【Clockwork · TA' + verb + '定时任务】' + name + '。\n' + body + tail;
    if (pushNotice(t.convId, text, who)) AE.log('已通知 AI：用户' + verb + '任务' + name, 'info');
  }

  /* 放弃本次触发：提示用户 → 直接把下一次排到未来（不补发、不重试） */
  function dropRun(t, reason) {
    pushSys(t.convId, '⏱️ 定时任务「' + (t.title || t.id) + '」本次没有执行：' + reason + '。已放弃这一次，等下一个时刻再试。',
      t.targetCompId || t.creatorId || '');
    if (t.kind === 'once') { t.done = true; t.enabled = false; }
    else if ((t.everyMode || 'fixed') === 'random') rollNext(t);
    else t.lastRun = Date.now();
    t.retryAt = 0;
    t.netTries = 0;
    AE.log('定时任务「' + (t.title || t.id) + '」已放弃本次（' + reason + '）', 'warn');
  }

  /* 已经发出、还在等模型回来的任务：onReply 收到错误回复就判「模型失败」 */
  const pendRuns = new Map();
  function markPend(t) {
    const nowT = Date.now();
    for (const [k, v] of pendRuns) if (nowT - v.at > 15 * 60000) pendRuns.delete(k);
    pendRuns.set(t.id, { taskId: t.id, convId: t.convId, compId: t.targetCompId || t.creatorId || '', at: nowT });
  }

  function tick() {
    if (ticking) return;          // 探测是异步的，上一轮没走完就跳过这一轮
    ticking = true;
    tickOnce().catch(e => console.error('[Clockwork] tick 出错', e)).then(() => { ticking = false; });
  }
  async function tickOnce() {
    // 配置中心把 Clockwork 关掉后不再触发
    try { if (typeof CH !== 'undefined' && !CH.isEnabled('clockwork')) return; } catch (e) { }
    const list = load();
    let dirty = false;
    const now = Date.now();
    const dues = [];
    for (const t of list) {
      const st = dueState(t, now);
      /* 错过了（关机/睡眠期间的到点）：不补发，直接把下一次排到未来 */
      if (st === 'miss') {
        if (t.kind === 'once') { t.done = true; t.enabled = false; }
        else if ((t.everyMode || 'fixed') === 'random') rollNext(t, now);
        else t.lastRun = now;
        t.retryAt = 0;
        t.netTries = 0;
        dirty = true;
        AE.log('任务「' + (t.title || t.id) + '」错过了触发时刻（应用没开着），已跳过本次', 'info');
        continue;
      }
      if (st === 'due') dues.push(t);
    }
    if (!dues.length) { if (dirty) save(list); return; }

    /* 到点了 —— 先真探测一次连通性，通了才发，不通就等 */
    const online = await probeNet();
    const t2 = Date.now();
    if (!online) {
      for (const t of dues) {
        t.netTries = (Number(t.netTries) || 0) + 1;
        if (t.netTries <= 1) {
          t.retryAt = t2 + NET_RETRY_MS;                     // 第一次不通：延后 45 秒再探
          AE.log('网络未连接：任务「' + (t.title || t.id) + '」延后 45 秒重试', 'warn');
        } else {
          dropRun(t, '网络未连接（重试一次仍不通）');          // 第二次还不通：抛弃这次
        }
        dirty = true;
      }
      save(list);
      return;
    }

    for (const t of dues) {
      t.netTries = 0;
      if (run(t)) {
        t.fails = 0;
        t.retryAt = 0;
        markPend(t);                    // 等模型回包，失败时由 onReply 处置
        if (t.kind === 'once') { t.done = true; t.enabled = false; }
        else if ((t.everyMode || 'fixed') === 'random') rollNext(t);   // 随机：掷出下一次
        dirty = true;
      } else {
        // 目标会话不存在之类：一次性作废，循环任务退避后重试
        t.fails = (t.fails || 0) + 1;
        t.retryAt = t2 + 2 * 60000;
        dirty = true;
        if (t.kind === 'once') {
          t.done = true; t.enabled = false;
          AE.log('任务「' + (t.title || t.id) + '」触发失败（目标会话不存在？），已作废', 'error');
        } else if (t.fails >= 5) {
          t.enabled = false;
          AE.log('任务「' + (t.title || t.id) + '」连续 ' + t.fails + ' 次触发失败，已自动停用', 'error');
        }
      }
    }
    if (dirty) save(list);
  }
  function start() {
    if (timer) return;
    timer = setInterval(() => { tick(); }, TICK_MS);
    setTimeout(() => { tick(); }, 3000);   // 启动后先补一次
  }

  /* ---------------- 面版（用户设定） ---------------- */
  function convOptions() {
    return (store.conversations || []).map(c => {
      const comp = (c.memberIds || []).map(id => (store.companions || []).find(x => x.id === id)).find(Boolean);
      return {
        id: c.id,
        label: (c.seq ? '#' + String(c.seq).padStart(4, '0') + ' ' : '') + (c.title || '未命名会话'),
        color: (comp && comp.color) || '',
      };
    });
  }
  /* 全局设置：收纳栏点「设置」打开模态弹窗（样式同记忆册配置），持久化在 CH.configOf('clockwork')
   * ctxRoles：参与上下文的角色 id 数组，空 = 全部角色
   * ctxPerRole：{ 角色id: 携带条数 }，0 = 全选；未配置的角色继承其所属容器的上下文抛弃逻辑 */
  const SET_DEFAULTS = { defaultCtxCount: 40, ctxRoles: [], ctxPerRole: {}, aiCreate: true, allowEdit: true, allowDelete: true, silentDefault: false, restStart: 480, restEnd: 1380, restRoles: [], randAlgo: 'shaped' };
  function setCfg() {
    let s = {};
    try { s = (CH.configOf && CH.configOf('clockwork')) || {}; } catch (e) { }
    const out = Object.assign({}, SET_DEFAULTS, s);
    out.ctxRoles = Array.isArray(out.ctxRoles) ? out.ctxRoles : [];
    out.restRoles = Array.isArray(out.restRoles) ? out.restRoles : [];
    out.ctxPerRole = (out.ctxPerRole && typeof out.ctxPerRole === 'object' && !Array.isArray(out.ctxPerRole)) ? out.ctxPerRole : {};
    /* 随机种子团唯一入口在「设置 > 设置 > 随机种子团」；插件内 config 仅作旧数据兼容 */
    let g = '';
    try { g = (store.settings && store.settings.randAlgo) || ''; } catch (e) { }
    out.randAlgo = validAlgo(g) || validAlgo(out.randAlgo) || 'shaped';
    return out;
  }
  function blankForm() {
    return {
      id: '', title: '', prompt: '', everyMode: 'fixed', everyMin: 30, randMin: 5, randMax: 60,
      dailyOn: false, randBase: 'continuous', randAlgo: '', dayStart: 480, dayEnd: 1380,
      contextScope: 'recent', maxRuns: 1, targetTool: '', convId: '', targetCompId: '',
    };
  }

  let app = null;
  let cwStyleDone = false;
  const CW_CSS = [
    '.cw-form-title-row .cw-form-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.cw-title-btns{display:flex;align-items:center;gap:32px;flex:none}',
    '.cw-modal .cw-title-btns .btn{display:inline-flex;align-items:center;justify-content:center;height:36px;padding:0 22px;line-height:1;border-radius:10px;box-sizing:border-box}',
    '.cw-modal .cw-title-btns .btn.ghost{background:#e9edf2;border:1px solid #d6dbe3;color:#525b6a;box-shadow:0 1px 2px rgba(0,0,0,.05)}',
    '.cw-modal .cw-title-btns .btn.ghost:hover{background:#e0e5ec;color:#333a45}',
    'html.dark .cw-modal .cw-title-btns .btn.ghost{background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.14);color:var(--text-2)}',
    '.cw-form-title-row .btn.primary{padding:0 32px;letter-spacing:1px}',
    '.cw-detail.cw-cfg{background:var(--bg-2);border:1px solid var(--border);border-radius:var(--radius);-webkit-backdrop-filter:blur(18px) saturate(1.4);backdrop-filter:blur(18px) saturate(1.4);box-shadow:var(--shadow)}',
    '.cw-detail.cw-cfg{width:min(480px,100%)}',
    '.cw-del-mask{z-index:20}',
    /* 删除确认：对齐记忆册弹窗（页眉细线标题 + 内容区卡片 + 底栏按钮） */
    '.cw-del{position:relative;width:min(400px,100%);max-height:100%;overflow:hidden;display:flex;flex-direction:column;background:var(--bg-2);border:1px solid var(--border);border-radius:var(--radius);-webkit-backdrop-filter:blur(18px) saturate(1.4);backdrop-filter:blur(18px) saturate(1.4);box-shadow:var(--shadow);color:var(--text);text-align:left;animation:cw-pop-in .3s cubic-bezier(.22,1.15,.36,1)}',
    '.cw-del-head{flex:none;display:grid;grid-template-columns:1fr auto 1fr;align-items:center;padding:12px 16px;border-bottom:1px solid var(--border)}',
    '.cw-del-head b{display:flex;align-items:center;justify-content:center;gap:9px;font-size:14px;font-weight:700;white-space:nowrap}',
    '.cw-del-head b::before,.cw-del-head b::after{content:"";width:20px;height:1px;background:var(--border-strong);flex:none}',
    '.cw-del-body{padding:16px 16px 18px;display:flex;flex-direction:column;gap:10px}',
    '.cw-del-card{padding:12px 14px;border-radius:12px;border:1px solid var(--border);background:var(--bg-2);display:flex;flex-direction:column;align-items:center;gap:4px;text-align:center}',
    '.cw-del-lb{font-size:11px;letter-spacing:.5px;color:var(--text-3)}',
    '.cw-del-name{font-size:14px;font-weight:700;color:var(--text);word-break:break-word}',
    '.cw-del-meta{font-style:normal;font-size:11.5px;color:var(--text-3)}',
    '.cw-del-tip{margin:0;font-size:12px;line-height:1.7;color:var(--text-2);text-align:center}',
    '.cw-del-foot{flex:none;display:flex;gap:8px;padding:10px 16px 14px;border-top:1px solid var(--border)}',
    '.cw-del-foot .mb-btn{flex:1;text-align:center;padding:8px 0}',
    '.cw-del-foot .mb-btn.danger{background:transparent;border:1px solid color-mix(in srgb,var(--red) 40%,transparent);color:var(--red)}',
    '.cw-del-foot .mb-btn.danger:hover{background:color-mix(in srgb,var(--red) 9%,transparent)}',
    'html.dark .cw-del-foot .mb-btn.danger{color:#ff8a8f;border-color:color-mix(in srgb,#ff8a8f 42%,transparent)}',
    '.cw-mask,.cw-detail-mask{background:rgba(12,18,30,.42);-webkit-backdrop-filter:blur(6px) saturate(1.2);backdrop-filter:blur(6px) saturate(1.2)}',
    '.cw-modal > .modal-head .btn-refresh{left:18px;right:auto}',
    /* 随机间隔：下拉 + 固定输入框 / 随机范围按钮 */
    '.cw-int-min{margin-top:8px}',
    '.cw-rand-btn{margin-top:8px;cursor:pointer;text-align:center;font-size:13px;font-weight:600;color:var(--text);user-select:none}',
    '.cw-rand-btn:hover{border-color:var(--primary);color:var(--primary)}',
    '.cw-rand-row{display:flex;align-items:center;justify-content:space-between;gap:12px}',
    '.cw-rand-row>span{font-size:13px;color:var(--text-2);flex:none}',
    '.cw-rand-row .mb-input{width:120px;text-align:center}',
    '.cw-rand-modes{display:flex;flex-direction:column;gap:6px}',
    '.cw-rand-mode{display:flex;align-items:flex-start;gap:8px;cursor:pointer}',
    '.cw-rand-mode input{margin-top:3px;accent-color:var(--primary)}',
    '.cw-rand-mode b{font-size:13px;color:var(--text)}',
    '.cw-rand-mode small{display:block;font-size:12px;color:var(--text-2)}',
    '.cw-rand-note{padding:8px 10px;border-radius:8px;border:1px dashed var(--border);background:var(--bg-2);font-size:12px;color:var(--text-2)}',
    '.cw-rand-note.off{border-style:solid;color:var(--text-3)}',
    /* 随机种子团：四张可选卡（设置里）与胶囊行（任务编辑里） */
    '.cw-algo-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}',
    '.cw-algo-chips button{height:26px;padding:0 10px;border:1px solid var(--border);border-radius:99px;background:transparent;color:var(--text-2);font:inherit;font-size:11.5px;cursor:pointer;transition:.16s}',
    '.cw-algo-chips button:hover{background:var(--bg-hover);color:var(--text)}',
    '.cw-algo-chips button.on{border-color:color-mix(in srgb,var(--primary) 46%,transparent);background:color-mix(in srgb,var(--primary) 10%,transparent);color:var(--text)}',
    '.cw-algo-tag{font-style:normal;margin-left:5px;padding:0 5px;border-radius:5px;font-size:10px;letter-spacing:.2px;color:var(--text-3);border:1px solid var(--border)}',
    /* 任务卡片：折叠箭头与置顶徽标 */
    '.cw-fold{flex:none;width:14px;text-align:center;font-size:12px;color:var(--text-3);transition:transform .18s ease}',
    '.cw-fold.closed{transform:rotate(-90deg)}',
    '.cw-pin{flex:none;font-size:10px;letter-spacing:.5px;color:var(--primary);border:1px solid color-mix(in srgb, var(--primary) 40%, transparent);border-radius:99px;padding:1px 7px}',
    '.cw-item-top{cursor:pointer}'
  ].join('\n');
  function injectCwStyle() {
    if (cwStyleDone || document.getElementById('cw-style')) return;
    cwStyleDone = true;
    const st = document.createElement('style');
    st.id = 'cw-style';
    st.textContent = CW_CSS;
    document.head.appendChild(st);
  }
  function openUI() {
    if (app) { app.show = true; return; }
    injectCwStyle();
    const host = document.createElement('div');
    host.id = 'cw-root';
    document.body.appendChild(host);
    app = Vue.createApp({
      data() {
        return {
          show: true,
          list: load(),
          form: blankForm(),
          editing: false,
          detail: null,
          delTarget: null,
          countEdit: false,
          showAllTasks: false,   // 任务列表：false=只看当前目标会话（选了会话时）
          randEdit: false,
          randDraft: { randOn: true, dailyOn: false, min: 5, max: 60, algo: '', dayStart: '08:00', dayEnd: '23:00' },
          algoList: algoListOf(),
          restOpen: false,
          restDraft: null,
          set: setCfg(),
          cfgOpen: false,
          cfgDraft: null,
          tray: false,
          trayPos: null,
        };
      },
      computed: {
        convs() { return convOptions(); },
        comps() { return store.companions || []; },
        /* 已选会话里的角色：目标角色下拉与「附带上下文」卡片都用这一份，避免把别的会话角色带进来 */
        convRoles() {
          const conv = (store.conversations || []).find(c => c.id === this.form.convId);
          if (!conv) return [];
          const all = store.companions || [];
          const ids = new Set(conv.memberIds || []);
          if (conv.companionId) ids.add(conv.companionId);
          return [...ids].map(id => all.find(c => c.id === id)).filter(Boolean);
        },
        /* 任务列表：选了目标会话就只列它的任务（右上角可切「全部」） */
        sortedList() {
          const scoped = !this.showAllTasks && !!this.form.convId;
          const a = this.list.filter(t => !scoped || t.convId === this.form.convId);
          a.sort((x, y) => (y.pinned ? 1 : 0) - (x.pinned ? 1 : 0) || (y.createdAt || 0) - (x.createdAt || 0));
          return a;
        },
        /* 首页「附带上下文」：已选会话的 AI 角色逐个做成主题色卡片；未参与设置的标「无」 */
        ctxCards() {
          const s = this.set;
          const members = this.convRoles || [];
          if (!members.length) return null;
          const on = (s.ctxRoles && s.ctxRoles.length) ? s.ctxRoles : null;
          return members.map(c => {
            const off = !!(on && !on.includes(c.id));
            const v = roleN(c.id, s.ctxPerRole);
            return { id: c.id, name: c.name, color: c.color || '', txt: off ? '无' : (v > 0 ? v + ' 条' : '全带'), off };
          });
        },
      },
      methods: {
        convLabel(id) { const c = this.convs.find(x => x.id === id); return c ? c.label : '（会话已删除）'; },
        /* 目标会话下拉：选中项文字用该会话的角色重点色 */
        convColorStyle() {
          const c = this.convs.find(x => x.id === this.form.convId);
          return c && c.color ? { color: c.color, fontWeight: '600' } : {};
        },
        /* 发起人角色对象：先按 id、再按名字找；loose=true 时回落到会话里的第一个角色 */
        creatorComp(t, loose) {
          if (!t) return null;
          const comps = (store.companions || []);
          let c = t.creatorId ? comps.find(x => x.id === t.creatorId) : null;
          if (!c && t.creatorName) c = comps.find(x => x.name === t.creatorName);
          if (!c && loose) {
            const conv = (store.conversations || []).find(x => x.id === t.convId);
            if (conv) c = (conv.memberIds || []).map(id => comps.find(x => x.id === id)).find(Boolean);
          }
          return c || null;
        },
        /* 目标角色：这条任务点名由谁执行（空=不点名，按会话到场角色） */
        targetComp(t) {
          if (!t || !t.targetCompId) return null;
          return (store.companions || []).find(c => c.id === t.targetCompId) || null;
        },
        targetTint(t) { const c = this.targetComp(t); return (c && c.color) || 'var(--primary)'; },
        targetFace(t) {
          const c = this.targetComp(t);
          const n = String((c && c.name) || '').trim();
          return n ? n.slice(0, 1) : 'AI';
        },
        /* 卡片底色用发起角色的主题色，找不到就用会话里第一个角色的颜色 */
        cwAccent(t) { const c = this.creatorComp(t, true); return (c && c.color) || ''; },
        /* 发起人头像：AI 任务用角色的头像；用户自己建的任务用「我的头像」 */
        creatorAvatar(t) {
          if (t && t.source !== 'ai') {
            try { return (store.settings && store.settings.userAvatar) || ''; } catch (e) { return ''; }
          }
          const c = this.creatorComp(t);
          return (c && c.avatar) || '';
        },
        creatorFace(t) {
          if (t && t.source !== 'ai') {
            const n = String((store.settings && store.settings.userNick) || '我').trim();
            return n ? n.slice(0, 1) : '我';
          }
          const c = this.creatorComp(t);
          const n = String((t && (t.creatorName || (c && c.name))) || 'AI').trim();
          return n ? n.slice(0, 1) : 'AI';
        },
        /* 首字圆片的底色：AI 用角色主题色，用户用主题蓝 */
        creatorTint(t) {
          if (t && t.source !== 'ai') return 'var(--primary)';
          return this.cwAccent(t) || 'var(--primary)';
        },
        whoLabel(t) { return t.source === 'ai' ? 'AI · ' + (t.creatorName || 'AI') : '用户设定'; },
        timesLabel(t) {
          if (t.kind === 'once') return '单次';
          if ((t.everyMode || 'fixed') === 'random') {
            const dailyOn = !!t.dailyOn || t.randBase === 'daily';
            const ds = t.dayStart || 480, de = t.dayEnd || 1380;
            const win = '每天 ' + minToHm(ds) + '~' + (de <= ds ? '次日 ' : '') + minToHm(de);
            const base = dailyOn
              ? (t.everyMode === 'random' ? '窗口随机（' + win + ' · ' + (t.randMin || 5) + '~' + (t.randMax || 60) + ' 分钟）' : '作息随机（' + win + '）')
              : '随机 ' + (t.randMin || 5) + '~' + (t.randMax || 60) + ' 分钟';
            return t.maxRuns > 0 ? base + ' · ' + (t.runs || 0) + '/' + t.maxRuns + ' 次' : base + ' · 永久';
          }
          const base = '每 ' + t.everyMin + ' 分钟';
          return t.maxRuns > 0 ? base + ' · ' + (t.runs || 0) + '/' + t.maxRuns + ' 次' : base + ' · 永久';
        },
        openDetail(t) { this.detail = t; },
        /* 单击卡片标题行折叠/展开；重新 load 持久化，避免覆盖 tick 期间的其他变更 */
        toggleCollapse(t) { const list = load(); const x = list.find(z => z.id === t.id); if (!x) return; x.collapsed = !x.collapsed; save(list); t.collapsed = x.collapsed; },
        fmtTime(ts) {
          if (!ts) return '—';
          const d = new Date(ts);
          const p = n => String(n).padStart(2, '0');
          return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
        },
        nextTime(t) {
          if (t.done) return '已结束';
          if (t.kind === 'once') return t.at ? this.fmtTime(t.at) : '未设定';
          if ((t.everyMode || 'fixed') === 'random') {
            const nx = Number(t.nextAt) || 0;
            if (nx > 0) return this.fmtTime(nx);
            return this.fmtTime((t.lastRun || Date.now()) + Math.max(1, t.randMin || 5) * 60000) + '（约）';
          }
          return this.fmtTime((t.lastRun || Date.now()) + Math.max(1, t.everyMin) * 60000);
        },
        ctxLabel(t) {
          const sc = t.contextScope || 'recent';
          if (sc === 'none') return '不附带';
          if (sc === 'infinite') return '全部消息';
          if (sc === 'summary') return '会话摘要';
          if (sc === 'full') return '全部会话（截断）';
          const s = this.set;
          const conv = (store.conversations || []).find(c => c.id === t.convId);
          const ids = new Set([...(conv && conv.memberIds || []), conv && conv.companionId].filter(Boolean));
          const all = (store.companions || []).filter(c => ids.has(c.id));
          const sel = (s.ctxRoles && s.ctxRoles.length)
            ? s.ctxRoles.map(id => all.find(c => c.id === id)).filter(Boolean)
            : all.slice();
          if (!sel.length) return '无角色可携带';
          return sel.map(c => c.name + '·' + (roleN(c.id, s.ctxPerRole) > 0 ? roleN(c.id, s.ctxPerRole) : '全')).join(' ');
        },
        triggerLabel(t) {
          if (t.kind === 'once') {
            const d = new Date(t.at);
            return '倒计时 · ' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
              + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
          }
          if ((t.everyMode || 'fixed') === 'random') {
            const dailyOn = !!t.dailyOn || t.randBase === 'daily';
            return dailyOn
              ? '窗口随机 · 每天 ' + minToHm(t.dayStart || 480) + '~' + minToHm(t.dayEnd || 1380)
              : '随机间隔 · ' + (t.randMin || 5) + '~' + (t.randMax || 60) + ' 分钟';
          }
          return '每 ' + t.everyMin + ' 分钟';
        },
        stateLabel(t) {
          if (t.done) return '已结束';
          if (t.kind === 'once' && t.at) {
            const left = Math.max(0, Math.round((t.at - Date.now()) / 60000));
            if (t.enabled && left > 0) return '还剩约 ' + left + ' 分钟';
          }
          if (!t.enabled) return '已停用';
          return '上次 ' + this.ago(t.lastRun);
        },
        reset() { this.form = blankForm(); this.editing = false; this.countEdit = false; this.randEdit = false; },
        dayHm(t) { return minToHm(t); },
        /* 随机间隔：点按钮弹窗编辑（草稿制，确定才写回表单）。连续随机与作息随机是追加项，可同时启用 */
        openRandEdit() {
          const dailyOn = !!this.form.dailyOn || this.form.randBase === 'daily';
          const randOn = this.form.everyMode === 'random';
          this.randDraft = {
            randOn: randOn || !dailyOn,     // 都没开时默认勾连续
            dailyOn: dailyOn,
            min: Number(this.form.randMin) || 5,
            max: Number(this.form.randMax) || 60,
            algo: validAlgo(this.form.randAlgo),   // 空 = 跟随全局
            dayStart: minToHm(this.form.dayStart || 480),
            dayEnd: minToHm(this.form.dayEnd || 1380),
          };
          this.randEdit = true;
        },
        randOk() {
          const d = this.randDraft;
          let randOn = !!d.randOn, dailyOn = !!d.dailyOn;
          if (!randOn && !dailyOn) randOn = true;   // 至少保留一种随机方式
          const note = this.restNote();             // 作息窗口只读：来自「我的作息」绑定
          if (randOn) {
            const lo = Math.max(1, Math.round(Number(d.min) || 5));
            let hi = Math.max(lo, Math.round(Number(d.max) || lo));
            if (dailyOn && note.span > 0) hi = Math.min(hi, note.span);   // 同开：max 钳到作息窗口跨度内
            this.form.randMin = lo; this.form.randMax = hi;
          }
          this.form.everyMode = (randOn || dailyOn) ? 'random' : 'fixed';
          this.form.randBase = dailyOn ? 'daily' : 'continuous';
          this.form.dailyOn = dailyOn;
          this.form.randAlgo = validAlgo(d.algo);
          this.randEdit = false;
        },
        /* 任务卡上的随机种子团小标签（只对随机任务显示） */
        algoTag(t) {
          if (!t || t.kind !== 'interval' || (t.everyMode || 'fixed') !== 'random') return '';
          const k = validAlgo(t.randAlgo) || this.set.randAlgo || '';
          const a = (this.algoList || []).find(x => x.key === k);
          return a ? (a.short || a.name) : '';
        },
        /* 当前表单目标会话的作息绑定情况（只读）：span>0 = 有生效窗口 */
        restNote() {
          const s = setCfg();
          const roles = s.restRoles || [];
          const gds = Math.min(1439, Math.max(0, Number(s.restStart) || 480));
          const gde = Math.min(1439, Math.max(0, Number(s.restEnd) || 1380));
          const cross = gde <= gds;
          const winTxt = minToHm(gds) + ' ~ ' + (cross ? '次日 ' : '') + minToHm(gde);
          const comps = store.companions || [];
          const conv = (store.conversations || []).find(x => x.id === this.form.convId);
          const members = conv ? (conv.memberIds || []) : [];
          const names = roles.filter(id => members.includes(id))
            .map(id => { const c = comps.find(x => x.id === id); return c ? c.name : ''; })
            .filter(Boolean);
          if (!names.length) return { bound: false, span: winSpan(gds, gde), text: '该会话没有角色绑定作息，将按默认 ' + winTxt + ' 执行（可在托盘「我的作息」勾选角色）' };
          return { bound: true, span: winSpan(gds, gde), text: winTxt + '（来自「我的作息」· ' + names.join('、') + '）' };
        },
        randCancel() { this.randEdit = false; },
        /* 随机种子团说明：选「跟随全局」时展示全局那一档的备注 */
        algoHint() {
          const k = validAlgo(this.randDraft.algo) || this.set.randAlgo || 'shaped';
          const a = (this.algoList || []).find(x => x.key === k);
          return a ? (a.name + ' · ' + a.note) : '按全局设置的随机种子团生成每天的时刻表。';
        },
        /* 条数：双击才可编辑，并直接聚焦全选 */
        startCountEdit(e) {
          this.countEdit = true;
          this.$nextTick(() => { try { e.target.focus(); e.target.select(); } catch (err) { /* 忽略 */ } });
        },
        /* 换了目标会话：原来点名的目标角色若不在新会话里就清掉 */
        onConvChange() {
          if (this.form.targetCompId && !(this.convRoles || []).some(r => r.id === this.form.targetCompId)) this.form.targetCompId = '';
        },
        edit(t) {
          // 「触发方式」已合并进「总是」：编辑旧的 once 任务会转成间隔任务
          this.form = {
            id: t.id, title: t.title, prompt: t.prompt,
            everyMode: (t.everyMode === 'random') ? 'random' : 'fixed',
            everyMin: t.everyMin || 30,
            randMin: t.randMin || 5, randMax: t.randMax || 60,
            dailyOn: !!t.dailyOn || t.randBase === 'daily',
            randBase: (t.randBase === 'daily') ? 'daily' : 'continuous',
            randAlgo: validAlgo(t.randAlgo),
            dayStart: t.dayStart || 480, dayEnd: t.dayEnd || 1380,
            contextScope: t.contextScope, maxRuns: t.maxRuns, targetTool: t.targetTool || '', convId: t.convId,
            targetCompId: t.targetCompId || '',
          };
          this.editing = true;
          this.countEdit = false;
        },
        submit() {
          const f = this.form;
          if (!f.prompt || !f.prompt.trim()) { alert('请填写到点要做什么'); return; }
          if (!f.convId) { alert('请选择目标会话'); return; }
          const s = setCfg();
          const rand = f.everyMode === 'random';
          const rlo = Math.max(1, Math.round(Number(f.randMin) || 5));
          const rhi = Math.max(rlo, Math.round(Number(f.randMax) || rlo));
          const ds = Math.min(1439, Math.max(0, Number(f.dayStart) || 480));
          const de = Math.min(1439, Math.max(ds + 1, Number(f.dayEnd) || 1380));
          const convMembers = this.convRoles.map(r => r.id);
          const tgt = (f.targetCompId && convMembers.includes(f.targetCompId)) ? f.targetCompId : '';
          const base = {
            title: f.title || '', prompt: f.prompt, convId: f.convId, targetCompId: tgt,
            kind: 'interval',
            everyMode: rand ? 'random' : 'fixed',
            everyMin: rand ? 30 : Math.max(1, Number(f.everyMin) || 1),
            randMin: rlo, randMax: rhi,
            randBase: (f.randBase === 'daily') ? 'daily' : 'continuous',
            randAlgo: validAlgo(f.randAlgo),   // 随机种子团：空=跟随全局设置
            dailyOn: !!f.dailyOn || f.randBase === 'daily',
            dayStart: ds, dayEnd: de,
            nextAt: 0,
            at: 0,
            contextScope: 'recent', contextCount: s.defaultCtxCount,
            maxRuns: Math.max(0, Number(f.maxRuns) || 0),
            targetTool: f.targetTool || '', silent: !!s.silentDefault,
          };
          const list = load();
          if (f.id) {
            const i = list.findIndex(x => x.id === f.id);
            if (i >= 0) {
              // 改了间隔/模式/随机范围或从旧 once 转过来：重新起钟，避免按旧 lastRun 立刻触发
              const old = list[i];
              const resetClock = old.kind !== 'interval'
                || (old.everyMode || 'fixed') !== base.everyMode
                || (base.everyMode === 'fixed' && Number(old.everyMin) !== base.everyMin)
                || (base.everyMode === 'random' && (Number(old.randMin) !== base.randMin || Number(old.randMax) !== base.randMax
                  || !!old.dailyOn !== !!base.dailyOn || (old.randBase || 'continuous') !== base.randBase
                  || (old.randAlgo || '') !== (base.randAlgo || '')
                  || Number(old.dayStart) !== base.dayStart || Number(old.dayEnd) !== base.dayEnd))
                || !old.lastRun;
              list[i] = Object.assign(old, base, {
                enabled: old.done ? false : old.enabled,
                done: false,
                fails: 0,
                lastRun: resetClock ? Date.now() : old.lastRun,
              });
              if (base.everyMode === 'random' && resetClock) rollNext(list[i]);
              try { notifyTaskChanged(list[i], 'update'); } catch (e) { /* 通知失败不影响任务本身 */ }
            }
          } else {
            const nt = normalize(Object.assign({
              id: uid(), source: 'user', enabled: true, createdAt: Date.now(),
              lastRun: Date.now(),
            }, base));
            if (nt.everyMode === 'random') rollNext(nt);
            list.push(nt);
            /* 用户新建任务后，自动系统通知该角色审阅（进上下文，能用工具调整） */
            try { notifyTaskChanged(nt, 'create'); } catch (e) { /* 通知失败不影响任务本身 */ }
          }
          save(list);
          this.list = load();
          this.reset();
        },
        toggle(t) {
          const list = load();
          const i = list.findIndex(x => x.id === t.id);
          if (i < 0) return;
          if (list[i].done) {   // 已结束任务重新启用：once（旧遗留）按原倒计时时长重开，interval 重新起钟
            list[i].done = false; list[i].enabled = true;
            if (list[i].kind === 'once') {
              list[i].at = Date.now() + Math.max(1, list[i].onceMin || list[i].everyMin || 1) * 60000;
              list[i].lastRun = 0;
            } else {
              list[i].lastRun = Date.now();
              if ((list[i].everyMode || 'fixed') === 'random') rollNext(list[i]);
            }
          } else {
            list[i].enabled = !list[i].enabled;
            // 重新启用的周期任务重新起钟：停用期间 lastRun 不更新，否则开启瞬间立刻补发
            if (list[i].enabled && list[i].kind !== 'once') {
              list[i].lastRun = Date.now();
              if ((list[i].everyMode || 'fixed') === 'random') rollNext(list[i]);
            }
          }
          save(list); this.list = load();
          try { notifyTaskChanged(list[i], list[i].enabled ? 'enable' : 'disable'); } catch (e) { /* 忽略 */ }
        },
        remove(t) { this.delTarget = t; },
        doDelete() {
          const t = this.delTarget;
          if (!t) return;
          save(load().filter(x => x.id !== t.id));
          this.list = load();
          this.delTarget = null;
          try { notifyTaskChanged(t, 'remove'); } catch (e) { /* 忽略 */ }
        },
        runNow(t) {
          const list = load();
          const i = list.findIndex(x => x.id === t.id);
          if (i >= 0 && run(list[i])) { save(list); this.list = load(); }
        },
        ago(ts) {
          if (!ts) return '从未运行';
          const s = Math.floor((Date.now() - ts) / 1000);
          if (s < 60) return s + ' 秒前';
          if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
          return Math.floor(s / 3600) + ' 小时前';
        },
        /* ---------- 右下角悬浮收纳栏：点击出「设置」，长按可拖动（样式同记忆册） ---------- */
        trayStyle() {
          return this.trayPos
            ? { left: this.trayPos.x + 'px', top: this.trayPos.y + 'px', right: 'auto', bottom: 'auto' }
            : null;
        },
        trayDown(e) {
          const panel = this.$refs.panelEl, fab = this.$refs.trayEl;
          if (!panel || !fab || (e.button !== undefined && e.button !== 0)) return;
          const pr = panel.getBoundingClientRect(), fr = fab.getBoundingClientRect();
          const sx = e.clientX, sy = e.clientY;
          const l0 = fr.left - pr.left, t0 = fr.top - pr.top;
          this._trayMoved = false;
          let armed = false;
          const hold = setTimeout(() => { armed = true; fab.classList.add('dragging'); }, 260);
          const stop = () => {
            clearTimeout(hold);
            if (armed) {
              fab.classList.remove('dragging');
              if (this._trayMoved) { try { localStorage.setItem('ch.cwFabPos', JSON.stringify(this.trayPos)); } catch (err) { } }
            }
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', stop);
          };
          const move = (ev) => {
            if (!armed) {
              if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 8) stop();
              return;
            }
            this._trayMoved = true;
            const x = Math.min(pr.width - fr.width - 4, Math.max(4, l0 + ev.clientX - sx));
            const y = Math.min(pr.height - fr.height - 4, Math.max(4, t0 + ev.clientY - sy));
            this.trayPos = { x: Math.round(x), y: Math.round(y) };
          };
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', stop);
        },
        trayToggle() {
          if (this._trayMoved) { this._trayMoved = false; return; }
          this.tray = !this.tray;
        },
        /* ---------- 设置模态弹窗（草稿制：取消不动、保存才写回） ---------- */
        openCfg() {
          const s = setCfg();
          this.set = s;   // 全局设置页可能刚改过随机种子团，打开面板时刷新只读展示
          this.cfgDraft = {
            ctxRoles: (s.ctxRoles || []).slice(),
            ctxPerRole: Object.assign({}, s.ctxPerRole || {}),
            defaultCtxCount: s.defaultCtxCount,
            aiCreate: s.aiCreate, allowEdit: s.allowEdit, allowDelete: s.allowDelete,
            silentDefault: s.silentDefault,
            randAlgo: s.randAlgo || 'shaped',
          };
          this.tray = false;
          this.cfgOpen = true;
        },
        /* 只读展示：全局「设置 > 设置」里的随机种子团 */
        cfgAlgoName() {
          const k = this.set.randAlgo || 'shaped';
          const a = (this.algoList || []).find(x => x.key === k);
          return a ? a.name : k;
        },
        openRest() {
          const s = setCfg();
          this.restDraft = {
            dayStart: minToHm(s.restStart || 480),
            dayEnd: minToHm(s.restEnd || 1380),
            roles: (s.restRoles || []).slice(),
          };
          this.tray = false;
          this.restOpen = true;
        },
        restCancel() { this.restOpen = false; this.restDraft = null; },
        restRollTxt() {
          const d = this.restDraft; if (!d) return '';
          const s = hmToMin(d.dayStart), e = hmToMin(d.dayEnd);
          if (s < 0 || e < 0) return '';
          return '日际更替点 ' + minToHm(rolloverMin(s, e)) + ' —— 用户的「一天」从此刻起算到下一个更替点，随机的每日边界都按它走';
        },
        toggleRestRole(id) {
          const arr = this.restDraft.roles;
          const i = arr.indexOf(id);
          if (i >= 0) arr.splice(i, 1); else arr.push(id);
        },
        restSave() {
          const d = this.restDraft;
          const s = hmToMin(d.dayStart), e = hmToMin(d.dayEnd);
          const patch = {
            restStart: s >= 0 ? s : 480,
            restEnd: e >= 0 ? e : 1380,   // 终点可小于起点 = 跨零点窗口（如 19:00~06:00）
            restRoles: (d.roles || []).filter(Boolean),
          };
          this.set = Object.assign({}, this.set, patch);
          for (const k of Object.keys(patch)) { try { CH.setConfig('clockwork', k, patch[k]); } catch (err) { } }
          this.restOpen = false; this.restDraft = null;
          const cross = patch.restEnd <= patch.restStart;
          AE.log('我的作息已保存（' + minToHm(patch.restStart) + '~' + (cross ? '次日 ' : '') + minToHm(patch.restEnd) + '，对 ' + patch.restRoles.length + ' 个角色的任务生效）', 'info');
        },
        cfgCancel() { this.cfgOpen = false; this.cfgDraft = null; },
        cfgSave() {
          const d = this.cfgDraft;
          d.ctxRoles = (d.ctxRoles || []).filter(Boolean);
          const per = {};
          for (const id of d.ctxRoles) {
            const raw = d.ctxPerRole[id];
            if (raw === undefined || raw === null || raw === '' || !isFinite(Number(raw))) continue;  // 没填 → 走默认 15
            per[id] = Math.max(0, Math.round(Number(raw)));
          }
          const patch = {
            ctxRoles: d.ctxRoles, ctxPerRole: per,
            defaultCtxCount: Math.max(0, Number(d.defaultCtxCount) || 0),
            aiCreate: !!d.aiCreate, allowEdit: !!d.allowEdit, allowDelete: !!d.allowDelete,
            silentDefault: !!d.silentDefault,
          };
          this.set = Object.assign({}, this.set, patch);
          for (const k of Object.keys(patch)) { try { CH.setConfig('clockwork', k, patch[k]); } catch (e) { } }
          this.cfgOpen = false; this.cfgDraft = null;
          AE.log('全局设置已保存（上下文角色 ' + (patch.ctxRoles.length ? patch.ctxRoles.length + ' 个' : '全部') + '）', 'info');
        },
        containerN(c) { return containerCtxN(c); },
        inheritLabel(c) {
          const i = containerCtxInfo(c);
          return '上下文窗口=' + (i.n > 0 ? i.n + '条' : '全带') + '#' + i.strat + '逻辑#';
        },
        toggleRole(id) {
          const arr = this.cfgDraft.ctxRoles;
          const i = arr.indexOf(id);
          if (i >= 0) arr.splice(i, 1); else arr.push(id);
        },
        onCtxInput(id) {
          const d = this.cfgDraft;
          if (d && !d.ctxRoles.includes(id)) d.ctxRoles.push(id);   // 直接往卡片里填数 = 参与
        },
        /* 刷新：重新读盘，不退出界面 */
        refresh() {
          this.list = load();
          AE.log('定时任务列表已刷新（' + this.list.length + ' 项）', 'info');
        },
        /* 面板「退出」：关窗并回首页（首页 = 无选中会话的会话页 + 展开导航托盘） */
        quit() {
          this.show = false;
          try {
            store.page = 'chat';
            store.activeConvId = null;
            store.drawerRequest = true;
          } catch (e) { }
        },
      },
      mounted() {
        this.reset();
        try {
          const p = JSON.parse(localStorage.getItem('ch.cwFabPos') || 'null');
          if (p && typeof p.x === 'number' && typeof p.y === 'number') this.trayPos = p;
        } catch (e) { }
      },
      template: `
      <div v-if="show" class="modal-mask cw-mask" @click.self="show=false">
        <div class="modal cw-modal cw-modal-wide" :class="{ 'cw-solo': !form.convId }" ref="panelEl">
          <div class="modal-head">
            <span class="t">Clockwork · 定时任务</span>
            <button class="btn ghost sm btn-refresh" @click="refresh" title="重新读取任务列表，不退出界面">↻ 刷新</button>
            <button class="btn ghost sm" @click="quit">退出</button>
          </div>
          <div class="modal-body cw-cols" :class="{ solo: !form.convId }">
            <!-- 左：新建 / 编辑 -->
            <div class="cw-form">
              <div class="cw-form-title-row">
                <div class="cw-form-title">{{ editing ? '编辑任务（用户设定）' : '新建任务（用户设定）' }}</div>
                <div class="cw-title-btns">
                  <button v-if="editing" class="btn ghost sm cw-cancel" @click="reset">取消</button>
                  <button class="btn primary sm" @click="submit">{{ editing ? '保存修改' : '＋ 添加任务' }}</button>
                </div>
              </div>
              <!-- 目标会话放最顶：角色卡只在下面的「附带上下文」里出现，这里不再重复 -->
              <div class="field">
                <label>目标会话<span class="cw-note">选完才会带出该会话的角色</span></label>
                <select class="select" v-model="form.convId" :style="convColorStyle()" @change="onConvChange">
                  <option value="">请选择会话</option>
                  <option v-for="c in convs" :key="c.id" :value="c.id" :style="{ color: c.color || '' }">{{ c.color ? '● ' : '' }}{{ c.label }}</option>
                </select>
              </div>
              <div class="field" v-if="form.convId">
                <label>目标角色<span class="cw-note">这条任务点名由谁执行；留空＝到点按会话里的角色</span></label>
                <select class="select" v-model="form.targetCompId" :style="form.targetCompId ? {} : { opacity: .75 }">
                  <option value="">不点名（会话里的角色自动）</option>
                  <option v-for="r in convRoles" :key="r.id" :value="r.id" :style="{ color: r.color || '' }">{{ r.color ? '● ' : '' }}{{ r.name }}</option>
                </select>
              </div>
              <div class="field"><label>标题（可选）</label><input class="input" v-model="form.title" placeholder="例如：早安问候"></div>
              <div class="field"><label>到点要做什么（会作为提醒交给 AI）</label><textarea class="input" v-model="form.prompt" rows="3" placeholder="例如：看看现在几点，结合最近聊的内容，主动关心一下我"></textarea></div>
              <div class="cw-row even">
                <div class="field"><label>间隔<span class="cw-note">固定间隔按分钟；随机间隔每次在范围内掷点</span></label>
                  <select class="select" v-model="form.everyMode">
                    <option value="fixed">固定间隔</option>
                    <option value="random">随机间隔</option>
                  </select>
                  <input v-if="form.everyMode !== 'random'" class="input cw-num cw-int-min" type="number" min="1" v-model.number="form.everyMin" placeholder="间隔分钟">
                  <button v-else class="input cw-rand-btn" type="button" @click="openRandEdit"
                          title="点击编辑随机方式与范围">{{
                            (form.dailyOn || form.randBase === 'daily')
                              ? (form.everyMode === 'random'
                                  ? '每天 ' + dayHm(form.dayStart) + '~' + dayHm(form.dayEnd) + ' 内随机 ' + form.randMin + '~' + form.randMax + ' 分钟'
                                  : '每天 ' + dayHm(form.dayStart) + '~' + dayHm(form.dayEnd) + ' 随机')
                              : 'MIN（' + form.randMin + '）<ω<MAX（' + form.randMax + '）'
                          }}</button>
                </div>
                <div class="field"><label>总是<span class="cw-note">总执行次数 · 0=永久 · 双击可改</span></label>
                  <input class="input cw-num" :class="{ ro: !countEdit }" type="number" min="0"
                         v-model.number="form.maxRuns" :readonly="!countEdit"
                         @dblclick="startCountEdit" @blur="countEdit = false" title="跑满自动停用；0=每间隔一直执行">
                </div>
              </div>
              <div class="field"><label>附带上下文<span class="cw-note">每角色携带量 · 更改在右下角「设置」</span></label>
                <div class="cw-ctx-cards" v-if="ctxCards">
                  <div v-for="r in ctxCards" :key="r.id" class="cw-ctx-card" :class="{ off: r.off }"
                       :style="{ '--rc': r.color || 'var(--primary)' }">
                    <i></i><span class="cw-ctx-nm">{{ r.name }}</span><em>{{ r.txt }}</em>
                  </div>
                </div>
                <div class="input cw-ctx-view" v-else>选择会话后，这里按角色显示携带量卡片</div>
              </div>
              <div class="field"><label>目标工具</label>
                <select class="select" disabled>
                  <option>{{ form.targetTool || '由角色到点自行决定' }}</option>
                </select>
                <span class="cw-hint2">目标工具不可手动指定，到点由角色按任务内容自己选择</span>
              </div>
            </div>

            <!-- 右：任务展示栏 -->
            <div class="cw-side">
              <div class="cw-side-head">已有任务 · {{ sortedList.length }}<span class="cw-side-tip">双击卡片看详细</span>
                <button v-if="form.convId" type="button" class="cw-scope" :class="{ on: showAllTasks }" @click="showAllTasks = !showAllTasks">{{ showAllTasks ? '只看本会话' : '全部 ' + list.length }}</button></div>
              <div class="cw-list">
                <div v-for="t in sortedList" :key="t.id" class="cw-item" :class="{off: !t.enabled || t.done}"
                     :style="cwAccent(t) ? { '--cw-accent': cwAccent(t) } : null"
                     @dblclick="openDetail(t)" title="双击查看详细">
                  <div class="cw-item-top" @click.stop="toggleCollapse(t)">
                    <span class="cw-fold" :class="{closed: t.collapsed}">⌄</span>
                    <span class="cw-title">{{ t.title || '未命名任务' }}</span>
                    <span v-if="t.pinned" class="cw-pin">置顶</span>
                  </div>
                  <div class="cw-facts" v-show="!t.collapsed">
                    <span><i>时间</i>{{ nextTime(t) }}<em v-if="algoTag(t)" class="cw-algo-tag" title="随机种子团">{{ algoTag(t) }}</em></span>
                    <span class="cw-who">
                      <img v-if="creatorAvatar(t)" class="cw-who-av" :src="creatorAvatar(t)" alt="">
                      <b v-else class="cw-who-ph" :style="{ background: creatorTint(t) }">{{ creatorFace(t) }}</b>
                      <i>发起人</i>{{ whoLabel(t) }}
                    </span>
                    <span v-if="targetComp(t)" class="cw-who">
                      <img v-if="targetComp(t).avatar" class="cw-who-av" :src="targetComp(t).avatar" alt="">
                      <b v-else class="cw-who-ph" :style="{ background: targetTint(t) }">{{ targetFace(t) }}</b>
                      <i>目标</i>{{ targetComp(t).name }}
                    </span>
                    <span><i>次数</i>{{ timesLabel(t) }}</span>
                  </div>
                  <div class="cw-ops" v-show="!t.collapsed" @dblclick.stop>
                    <span class="sw" :class="{on: t.enabled && !t.done}" @click="toggle(t)" title="启用/停用"></span>
                    <button class="btn ghost sm" @click="runNow(t)">立即执行</button>
                    <button v-if="set.allowEdit" class="btn ghost sm" @click="edit(t)">编辑</button>
                    <button v-if="set.allowDelete" class="btn ghost sm" @click="remove(t)">删除</button>
                  </div>
                </div>
                <div v-if="!sortedList.length" class="cw-empty">{{ list.length ? '这个会话还没有任务；点右上角「全部」看其他会话的。' : '还没有任务，左边新建一个；也可以直接让某个角色给自己定一个。' }}</div>
              </div>
            </div>
          </div>

          <!-- 右下角悬浮收纳栏（样式同记忆册）：只留「设置」，长按可拖动 -->
          <div class="mb-fab cw-tray" ref="trayEl" :style="trayStyle()" @pointerdown="trayDown">
            <div class="mb-fab-menu" v-if="tray">
              <button class="mb-fab-item" @click="openRest">我的作息</button>
              <button class="mb-fab-item" @click="openCfg">设置</button>
            </div>
            <button class="mb-fab-btn" @click="trayToggle" title="长按可拖动">{{ tray ? '×' : '⋯' }}</button>
          </div>

          <!-- 全局设置模态弹窗（样式同记忆册配置：左标签右控件，取消/保存） -->
          <div v-if="cfgOpen && cfgDraft" class="cw-detail-mask" @click.self="cfgCancel">
            <div class="cw-detail cw-cfg">
              <div class="cw-detail-head">
                <b>Clockwork · 全局设置</b>
                <button class="mb-btn" @click="cfgCancel"><ico name="x" :size="13"/></button>
              </div>
              <div class="mb-cfg-row">
                <span>上下文角色与携带量<span class="mb-dim">点卡片参与/取消 · 填 0 = 跟随容器 · 默认 15 条</span></span>
              </div>
              <div class="cw-roles-cards">
                <div v-for="c in comps" :key="c.id" class="cw-rcard"
                     :class="{ on: cfgDraft.ctxRoles.includes(c.id) }"
                     :style="{ '--rc': c.color || 'var(--primary)' }"
                     @click="toggleRole(c.id)" :title="cfgDraft.ctxRoles.includes(c.id) ? '点击取消参与' : '点击参与上下文'">
                  <div class="cw-rc-top"><i></i><span class="cw-rc-name">{{ c.name }}</span></div>
                  <div class="cw-rc-cap">{{ inheritLabel(c) }}</div>
                  <div class="cw-rc-foot">
                    <span>带</span>
                    <input class="mb-input num" type="number" min="0" placeholder="15"
                           v-model.number="cfgDraft.ctxPerRole[c.id]"
                           @click.stop @change.stop="onCtxInput(c.id)">
                    <span>条</span>
                  </div>
                </div>
                <div v-if="!comps.length" class="cw-roles-none">还没有角色</div>
              </div>
              <div class="mb-cfg-row">
                <span>随机种子团<span class="mb-dim">全局设置 · 在「设置 &gt; 设置」里选；单个任务可在编辑里覆盖</span></span>
                <em class="cw-cfg-val">{{ cfgAlgoName() }}</em>
              </div>
              <div class="mb-cfg-row">
                <span>发出样式<span class="mb-dim">对所有提醒生效</span></span>
                <span class="cw-cfg-sw">
                  <em class="cw-cfg-val">{{ cfgDraft.silentDefault ? '静默发出（仅日志）' : '卡片显示' }}</em>
                  <span class="mb-sw" :class="{ on: cfgDraft.silentDefault }" @click="cfgDraft.silentDefault = !cfgDraft.silentDefault"></span>
                </span>
              </div>
              <div class="mb-cfg-row">
                <span>AI 可自设定时任务</span>
                <span class="mb-sw" :class="{ on: cfgDraft.aiCreate }" @click="cfgDraft.aiCreate = !cfgDraft.aiCreate"></span>
              </div>
              <div class="mb-cfg-row">
                <span>允许修改任务</span>
                <span class="mb-sw" :class="{ on: cfgDraft.allowEdit }" @click="cfgDraft.allowEdit = !cfgDraft.allowEdit"></span>
              </div>
              <div class="mb-cfg-row">
                <span>允许删除任务</span>
                <span class="mb-sw" :class="{ on: cfgDraft.allowDelete }" @click="cfgDraft.allowDelete = !cfgDraft.allowDelete"></span>
              </div>
              <div class="mb-actions">
                <button class="mb-btn" @click="cfgCancel">取消</button>
                <button class="mb-btn primary" @click="cfgSave">保存</button>
              </div>
            </div>
          </div>

          <!-- 我的作息：全局作息窗口 + 对哪些角色的任务启用 -->
          <div v-if="restOpen && restDraft" class="cw-detail-mask" @click.self="restCancel">
            <div class="cw-detail cw-cfg">
              <div class="cw-detail-head">
                <b>Clockwork · 我的作息</b>
                <button class="mb-btn" @click="restCancel"><ico name="x" :size="13"/></button>
              </div>
              <div class="mb-cfg-row">
                <span>作息窗口<span class="mb-dim">随随机触发的默认边界；终点早于起点 = 跨零点（如 19:00~06:00）；勾选的角色创建的随机任务自动按此窗口约束</span></span>
              </div>
              <div class="cw-rand-row"><span>起床 / 窗口起点</span><input class="mb-input num" type="time" v-model="restDraft.dayStart"></div>
              <div class="cw-rand-row"><span>休息 / 窗口终点</span><input class="mb-input num" type="time" v-model="restDraft.dayEnd"></div>
              <div class="cw-rand-note" v-if="restRollTxt()">{{ restRollTxt() }}</div>
              <div class="mb-cfg-row">
                <span>对哪些角色的任务启用<span class="mb-dim">点卡片选择；未勾选的角色任务不受影响</span></span>
              </div>
              <div class="cw-roles-cards">
                <div v-for="c in comps" :key="c.id" class="cw-rcard"
                     :class="{ on: restDraft.roles.includes(c.id) }"
                     :style="{ '--rc': c.color || 'var(--primary)' }"
                     @click="toggleRestRole(c.id)">
                  <div class="cw-rc-top"><i></i><span class="cw-rc-name">{{ c.name }}</span></div>
                  <div class="cw-rc-cap">{{ restDraft.roles.includes(c.id) ? '已启用 · 任务按作息窗口随机' : '未启用' }}</div>
                </div>
                <div v-if="!comps.length" class="cw-roles-none">还没有角色</div>
              </div>
              <div class="mb-actions">
                <button class="mb-btn" @click="restCancel">取消</button>
                <button class="mb-btn primary" @click="restSave">保存</button>
              </div>
            </div>
          </div>

          <!-- 随机间隔范围编辑（点 MIN<ω<MAX 按钮弹出） -->
          <div v-if="randEdit" class="cw-detail-mask" @click.self="randCancel">
            <div class="cw-del">
              <div class="cw-del-head"><b>随机间隔范围</b></div>
              <div class="cw-del-body">
                <p class="cw-del-tip">两种随机方式可单独开，也可同时启用——同开时在作息窗口内随机倒计时，越出当日窗口即停，次日重新随机。</p>
                <div class="cw-rand-modes">
                  <label class="cw-rand-mode"><input type="checkbox" v-model="randDraft.randOn">
                    <span><b>连续时间</b><small>执行一次后，在 MIN~MAX 分钟里随机倒计时</small></span></label>
                  <label class="cw-rand-mode"><input type="checkbox" v-model="randDraft.dailyOn">
                    <span><b>作息随机</b><small>限定在每天作息窗口内触发；与连续时间同开 = 窗口内随机倒计时</small></span></label>
                </div>
                <template v-if="randDraft.randOn">
                  <div class="cw-rand-row"><span>MIN（最小 · 分钟）</span><input class="mb-input num" type="number" min="1" v-model.number="randDraft.min"></div>
                  <div class="cw-rand-row"><span>MAX（最大 · 分钟）</span><input class="mb-input num" type="number" min="1" v-model.number="randDraft.max"
                    :title="randDraft.dailyOn ? '同开作息时 MAX 不会越过作息窗口' : ''"></div>
                </template>
                <template v-if="randDraft.dailyOn">
                  <div class="cw-rand-note" :class="{ off: !restNote().bound }">作息窗口（只读）：{{ restNote().text }}</div>
                </template>
                <div>
                  <div class="cw-rand-row"><span>随机种子团（本任务）</span></div>
                  <div class="cw-algo-chips">
                    <button type="button" :class="{ on: !randDraft.algo }" @click="randDraft.algo = ''">跟随全局</button>
                    <button type="button" v-for="a in algoList" :key="'ra'+a.key"
                            :class="{ on: randDraft.algo === a.key }" @click="randDraft.algo = a.key">{{ a.short || a.name }}</button>
                  </div>
                  <div class="cw-rand-note" style="margin-top:6px">{{ algoHint() }}</div>
                </div>
              </div>
              <div class="cw-del-foot">
                <button class="mb-btn" @click="randCancel">取消</button>
                <button class="mb-btn primary" @click="randOk">确定</button>
              </div>
            </div>
          </div>

          <!-- 删除确认（应用内弹窗，替代原生 confirm） -->
          <div v-if="delTarget" class="cw-detail-mask cw-del-mask" @click.self="delTarget = null">
            <div class="cw-del">
              <div class="cw-del-head"><b>删除任务</b></div>
              <div class="cw-del-body">
                <div class="cw-del-card">
                  <span class="cw-del-lb">目标任务</span>
                  <b class="cw-del-name">{{ delTarget.title || '未命名任务' }}</b>
                  <em class="cw-del-meta">{{ timesLabel(delTarget) }} · {{ whoLabel(delTarget) }}</em>
                </div>
                <p class="cw-del-tip">删除后不可恢复，该任务的定时提醒将不再执行。</p>
              </div>
              <div class="cw-del-foot">
                <button class="mb-btn" @click="delTarget = null">取消</button>
                <button class="mb-btn danger" @click="doDelete">删除</button>
              </div>
            </div>
          </div>

          <!-- 双击任务卡片：详细内容 -->
          <div v-if="detail" class="cw-detail-mask" @click.self="detail = null">
            <div class="cw-detail" :style="cwAccent(detail) ? { '--cw-accent': cwAccent(detail) } : null">
              <div class="cw-detail-head">
                <b>{{ detail.title || '未命名任务' }}</b>
                <button class="btn ghost sm" @click="detail = null">关闭</button>
              </div>
              <div class="cw-kv"><span>时间</span><em>{{ nextTime(detail) }}</em></div>
              <div class="cw-kv"><span>发起人</span><em class="cw-who">
                <img v-if="creatorAvatar(detail)" class="cw-who-av" :src="creatorAvatar(detail)" alt="">
                <b v-else class="cw-who-ph" :style="{ background: creatorTint(detail) }">{{ creatorFace(detail) }}</b>
                {{ whoLabel(detail) }}
              </em></div>
              <div class="cw-kv" v-if="targetComp(detail)"><span>目标角色</span><em class="cw-who">
                <img v-if="targetComp(detail).avatar" class="cw-who-av" :src="targetComp(detail).avatar" alt="">
                <b v-else class="cw-who-ph" :style="{ background: targetTint(detail) }">{{ targetFace(detail) }}</b>
                {{ targetComp(detail).name }}
              </em></div>
              <div class="cw-kv"><span>次数</span><em>{{ timesLabel(detail) }}</em></div>
              <div class="cw-kv"><span>触发</span><em>{{ triggerLabel(detail) }}</em></div>
              <div class="cw-kv"><span>会话</span><em>{{ convLabel(detail.convId) }}</em></div>
              <div class="cw-kv"><span>上下文</span><em>{{ ctxLabel(detail) }}</em></div>
              <div class="cw-kv"><span>发出方式</span><em>{{ detail.silent ? '静默（仅日志）' : '卡片显示' }}</em></div>
              <div class="cw-kv" v-if="detail.targetTool"><span>目标工具</span><em>{{ detail.targetTool }}</em></div>
              <div class="cw-kv"><span>状态</span><em>{{ stateLabel(detail) }}</em></div>
              <div class="cw-detail-body">{{ detail.prompt }}</div>
            </div>
          </div>
        </div>
      </div>`,
    }).mount('#cw-root');
  }

  /* ---------------- 注册 ---------------- */
  AE.register({
    id: 'clockwork',
    name: 'Clockwork · 定时任务',
    version: '2.12.0',
    desc: '用户或 AI 设定定时任务，到点带上下文提醒 AI 执行',
    /* 配置项必须在这里声明，CH.configOf 只认声明过的键（不声明=保存了也读不回来） */
    config: [
      { key: 'defaultCtxCount', name: '旧版默认条数', type: 'number', default: 40 },
      { key: 'ctxRoles', name: '上下文参与角色', type: 'array', default: [] },
      { key: 'ctxPerRole', name: '每角色携带量', type: 'object', default: {} },
      { key: 'aiCreate', name: 'AI 可自设定时任务', type: 'boolean', default: true },
      { key: 'allowEdit', name: '允许修改任务', type: 'boolean', default: true },
      { key: 'allowDelete', name: '允许删除任务', type: 'boolean', default: true },
      { key: 'silentDefault', name: '默认静默发出', type: 'boolean', default: false },
      { key: 'restStart', name: '我的作息·窗口起点（分钟）', type: 'number', default: 480 },
      { key: 'restEnd', name: '我的作息·窗口终点（分钟）', type: 'number', default: 1380 },
      { key: 'restRoles', name: '我的作息·启用角色', type: 'array', default: [] },
      { key: 'randAlgo', name: '随机种子团·默认算法', type: 'string', default: 'shaped' },
    ],
    tools: [
      {
        name: 'clockwork_schedule',
        desc: '给自己设定一个定时任务：到点后系统会带着指定范围的上下文提醒你去执行。适合“过 30 分钟再提醒我”“每隔一小时主动关心一下”等。随机间隔用法提示：不填 inMinutes、只给 randMinMinutes+randMaxMinutes 即为随机间隔（每次触发后在范围内随机倒计时）；想每天在某个时间段里随机提醒（如白天作息），再传 randBase:"daily" 并给 dayStart/dayEnd（如 "08:00"、"23:00"），此时不再按分钟范围。',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '任务标题（简短）' },
            prompt: { type: 'string', description: '到点后你要做的事，写给未来的自己' },
            inMinutes: { type: 'number', description: '一次性倒计时：多少分钟后触发' },
            everyMinutes: { type: 'number', description: '周期性：每隔多少分钟触发一次（与 inMinutes 二选一）' },
            randMinMinutes: { type: 'number', description: '可选：随机间隔的最小分钟数；与 randMaxMinutes 同时给出且不填 inMinutes 时，任务改为随机间隔——每次触发后在最小与最大之间随机掷出下一次间隔' },
            randMaxMinutes: { type: 'number', description: '可选：随机间隔的最大分钟数，需不小于最小值' },
            randBase: { type: 'string', enum: ['continuous', 'daily'], description: '可选：随机方式，默认 continuous（连续倒计时）；daily=每天在作息窗口内随机一个时刻触发（需给 dayStart/dayEnd）' },
            dayStart: { type: 'string', description: '可选：作息起点，"HH:MM" 格式（如 "08:00"），仅 randBase 为 daily 时生效' },
            dayEnd: { type: 'string', description: '可选：作息终点，"HH:MM" 格式（如 "23:00"），仅 randBase 为 daily 时生效' },
            randAlgo: { type: 'string', enum: ['poisson', 'sine', 'strat', 'shaped'], description: '可选：随机种子团，决定每天落在哪些时刻。poisson=泊松事件流 / sine=正弦伪随机（这两者：期望 N 次，主机未在线的时刻会被丢弃，实际可能少于 N）；strat=分层抖动 / shaped=双峰形状（这两者：主机在线就一定跑满 N 次，适合搭配作息）。省略 = 跟随 TA 全局设置' },
            contextScope: { type: 'string', enum: ['none', 'recent', 'infinite', 'summary', 'full'], description: '提醒时附带多少上下文，默认 recent；recent 的条数与角色由 TA 在「设置」里按角色配置；infinite = 全部消息不限条数' },
            contextCount: { type: 'number', description: '已废弃：recent 条数统一走全局「设置」的按角色配置，无需填写' },
            targetTool: { type: 'string', description: '可选：到点后希望优先调用的工具名（例如 memory_save、websearch），留空则由自己决定' },
            silent: { type: 'boolean', description: '可选：true=静默发出（提醒不进消息流，仅日志记录），默认跟随全局设置' },
            maxRuns: { type: 'number', description: '可选：总执行次数，跑满自动停用；0 或不填=永久（单次任务忽略此项）' },
            enabled: { type: 'boolean', description: '是否创建后立即启用；省略为 true。设为 false 创建“待生效”任务，之后由 clockwork_update 置 true 生效' },
            pin: { type: 'boolean', description: '是否置顶显示在任务列表顶部；省略为 false' },
            origin: { type: 'string', description: '来源标记（如 mindcore），用于跨插件识别；可省略' },
          },
          required: ['prompt'],
        },
        run(args) {
          if (!setCfg().aiCreate) return 'Clockwork 全局设置已关闭「AI 可自设定时任务」，我无法自行创建，请让 TA 在面板里设定。';
          // CH 是主程序顶层 const（不在 window 上），只能按名字取
          let scopeId = '', compId = '';
          try { scopeId = CH._curScope || ''; compId = CH._curComp || ''; } catch (e) { }
          if (!scopeId) return '当前不在会话中，无法设定定时任务。';
          const comp = compId ? (store.companions || []).find(c => c.id === compId) : null;
          const once = Number(args.inMinutes) > 0;
          const every = Number(args.everyMinutes) > 0;
          const rlo = Math.max(0, Math.round(Number(args.randMinMinutes) || 0));
          const rhi = Math.max(0, Math.round(Number(args.randMaxMinutes) || 0));
          const rand = !once && rlo > 0 && rhi > 0;
          const rb = args.randBase === 'daily' ? 'daily' : 'continuous';
          const ds = rb === 'daily' ? dayMin(args.dayStart, 480) : 480;
          const de = rb === 'daily' ? Math.max(ds + 1, dayMin(args.dayEnd, 1380)) : 1380;
          if (!once && !every && !rand) return '需要给出 inMinutes（倒计时）、everyMinutes（固定间隔）或 randMinMinutes+randMaxMinutes（随机间隔）之一。';
          const rlo2 = Math.min(rlo, rhi), rhi2 = Math.max(rlo, rhi);
          const t = normalize({
            id: uid(),
            title: args.title || '',
            prompt: args.prompt || '',
            source: 'ai',
            creatorId: comp ? comp.id : '',
            creatorName: comp ? comp.name : '',
            targetCompId: comp ? comp.id : '',   // AI 给自己定的任务：默认点名自己
            kind: once ? 'once' : 'interval',
            everyMode: rand ? 'random' : 'fixed',
            everyMin: every ? Math.max(1, Math.round(Number(args.everyMinutes))) : 30,
            randMin: rand ? rlo2 : 5,
            randMax: rand ? rhi2 : 60,
            randBase: rb, dayStart: ds, dayEnd: de, dailyOn: rb === 'daily',
            randAlgo: validAlgo(args.randAlgo),
            onceMin: once ? Math.max(1, Math.round(Number(args.inMinutes))) : 0,
            at: once ? Date.now() + Math.max(1, Math.round(Number(args.inMinutes))) * 60000 : 0,
            contextScope: args.contextScope,
            contextCount: Number(args.contextCount) || setCfg().defaultCtxCount,
            targetTool: args.targetTool || '',
            silent: args.silent === undefined ? setCfg().silentDefault : !!args.silent,
            maxRuns: Math.max(0, Number(args.maxRuns) || 0),
            convId: scopeId,
            enabled: args.enabled !== false,
            pinned: !!args.pin,
            origin: String(args.origin || ''),
            createdAt: Date.now(),
            lastRun: once ? 0 : Date.now(),
          });
          const list = load();
          if (t.kind === 'interval' && (t.everyMode || 'fixed') === 'random') {
            if (comp && !args.randBase && args.dayStart === undefined && args.dayEnd === undefined) applyRest(t, comp.id);   // 勾选角色自动套全局作息
            rollNext(t);
          }
          list.push(t);
          save(list);
          AE.log('AI 设定了定时任务：' + (t.title || t.id), 'info');
          const modeTxt = once ? Math.round(Number(args.inMinutes)) + ' 分钟后触发一次'
            : rand ? (rb === 'daily'
              ? '每天 ' + minToHm(t.dayStart) + '~' + minToHm(t.dayEnd) + ' 随机时刻触发'
              : '随机间隔（' + t.randMin + '~' + t.randMax + ' 分钟）触发')
            : '每 ' + t.everyMin + ' 分钟触发一次';
          return '已设定定时任务「' + (t.title || '未命名') + '」：' + modeTxt
            + '，提醒时会附带' + SCOPE_LABEL[t.contextScope]
            + (t.targetTool ? '，并提示优先调用工具 ' + t.targetTool : '') + '。';
        },
      },
      {
        name: 'clockwork_update',
        desc: '修改一个已存在的定时任务（TA 或 AI 设定的都行，需全局设置允许修改）。支持改标题/内容/触发时间——固定间隔、随机间隔、倒计时三种可互相转换。用 id 或 title 定位任务；不传时间参数则保持原有触发方式。',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '任务 id（clockwork_list 返回里可拿到；与 title 二选一）' },
            title: { type: 'string', description: '按标题定位要修改的任务；含 id 时忽略此项' },
            newTitle: { type: 'string', description: '可选：改成的新标题' },
            prompt: { type: 'string', description: '可选：到点后要做的事' },
            inMinutes: { type: 'number', description: '可选：改为一次性倒计时（多少分钟后触发），给出即覆盖原触发方式' },
            everyMinutes: { type: 'number', description: '可选：改为固定间隔（分钟）' },
            randMinMinutes: { type: 'number', description: '可选：改为随机间隔的最小分钟数，需与 randMaxMinutes 同给' },
            randMaxMinutes: { type: 'number', description: '可选：改为随机间隔的最大分钟数' },
            randBase: { type: 'string', enum: ['continuous', 'daily'], description: '可选：随机方式，continuous=连续倒计时 / daily=每天作息窗口内随机（需给 dayStart/dayEnd）' },
            dayStart: { type: 'string', description: '可选：作息起点 "HH:MM"（如 "08:00"）' },
            dayEnd: { type: 'string', description: '可选：作息终点 "HH:MM"（如 "23:00"）' },
            randAlgo: { type: 'string', enum: ['poisson', 'sine', 'strat', 'shaped', ''], description: '可选：换这个任务的随机种子团（poisson/sine=概率型，未在线会丢；strat/shaped=定额型，在线必满 N 次）；传空字符串 = 跟随 TA 全局设置' },
            contextScope: { type: 'string', enum: ['none', 'recent', 'infinite', 'summary', 'full'], description: '可选：提醒时附带多少上下文' },
            targetTool: { type: 'string', description: '可选：到点后优先调用的工具名' },
            silent: { type: 'boolean', description: '可选：是否静默发出' },
            maxRuns: { type: 'number', description: '可选：总执行次数，0=永久' },
            enabled: { type: 'boolean', description: '可选：启用/停用该任务' },
          },
          required: [],
        },
        run(args) {
          const cfg = setCfg();
          if (!cfg.allowEdit) return 'Clockwork 全局设置已关闭「允许修改任务」，我无法修改，请让 TA 在面板里操作。';
          const list = load();
          let t = null;
          if (args.id) t = list.find(x => x.id === args.id);
          if (!t && args.title) {
            t = list.find(x => (x.title || '') === args.title)
              || list.find(x => (x.title || '').includes(args.title));
          }
          if (!t) return '没找到要修改的任务：请先用 clockwork_list 查看 id 或确认标题。';
          if (t.done) return '任务「' + (t.title || '未命名') + '」已结束，不能修改。';
          const oldSig = t.kind + '|' + (t.everyMode || 'fixed') + '|' + t.everyMin + '|' + t.randMin + '|' + t.randMax + '|' + t.at;
          /* 标题/内容/杂项 */
          if (args.newTitle !== undefined && args.newTitle !== '') t.title = args.newTitle;
          if (args.prompt) t.prompt = args.prompt;
          if (args.contextScope && SCOPE_LABEL[args.contextScope]) t.contextScope = args.contextScope;
          if (args.targetTool !== undefined) t.targetTool = args.targetTool;
          if (args.silent !== undefined) t.silent = !!args.silent;
          if (args.maxRuns !== undefined) t.maxRuns = Math.max(0, Math.round(Number(args.maxRuns) || 0));
          if (args.enabled !== undefined) t.enabled = !!args.enabled;
          /* 随机种子团：只换算法也立刻按新算法重排下一次 */
          if (args.randAlgo !== undefined) {
            t.randAlgo = validAlgo(args.randAlgo);
            if (t.kind === 'interval' && (t.everyMode || 'fixed') === 'random') rollNext(t);
          }
          /* 触发方式：给了哪个参数就切到哪种模式 */
          const once = Number(args.inMinutes) > 0;
          const every = Number(args.everyMinutes) > 0;
          const rlo = Math.max(0, Math.round(Number(args.randMinMinutes) || 0));
          const rhi = Math.max(0, Math.round(Number(args.randMaxMinutes) || 0));
          const rand = rlo > 0 && rhi > 0;
          const rb = args.randBase === 'daily' ? 'daily' : 'continuous';
          const dsArg = args.dayStart !== undefined ? dayMin(args.dayStart, -1) : -1;
          const deArg = args.dayEnd !== undefined ? dayMin(args.dayEnd, -1) : -1;
          let timeTxt = '';
          if (once) {
            t.kind = 'once'; t.everyMode = 'fixed'; t.done = false; t.runs = 0; t.fails = 0;
            t.onceMin = Math.max(1, Math.round(Number(args.inMinutes)));
            t.at = Date.now() + t.onceMin * 60000;
            t.lastRun = 0;
            timeTxt = '一次性倒计时 ' + t.onceMin + ' 分钟';
          } else if (rand) {
            const lo = Math.min(rlo, rhi), hi = Math.max(rlo, rhi);
            t.kind = 'interval'; t.everyMode = 'random'; t.done = false; t.fails = 0;
            t.randMin = lo; t.randMax = hi;
            if (args.randBase !== undefined) { t.randBase = rb; t.dailyOn = rb === 'daily'; }
            else if (dsArg >= 0 || deArg >= 0) t.dailyOn = true;
            if (dsArg >= 0) t.dayStart = dsArg;
            if (deArg >= 0) t.dayEnd = Math.max((t.dayStart || 480) + 1, deArg);
            if ((t.randBase || 'continuous') === 'daily') t.dayEnd = Math.max((t.dayStart || 480) + 1, t.dayEnd || 1380);
            if (args.randBase === undefined && args.dayStart === undefined && args.dayEnd === undefined) applyRest(t, t.creatorId);   // 勾选角色自动套全局作息
            t.lastRun = Date.now(); rollNext(t);
            timeTxt = (t.randBase === 'daily')
              ? '作息随机（每天 ' + minToHm(t.dayStart || 480) + '~' + minToHm(t.dayEnd || 1380) + '）'
              : '随机间隔 ' + lo + '~' + hi + ' 分钟';
          } else if (every) {
            t.kind = 'interval'; t.everyMode = 'fixed'; t.done = false; t.fails = 0;
            t.everyMin = Math.max(1, Math.round(Number(args.everyMinutes)));
            t.nextAt = 0; t.lastRun = Date.now();
            timeTxt = '固定间隔 ' + t.everyMin + ' 分钟';
          } else if ((t.kind === 'interval' && (t.everyMode || 'fixed') === 'random')
            && (args.randBase !== undefined || dsArg >= 0 || deArg >= 0)) {
            /* 只调随机方式或作息窗口：范围不变 */
            t.done = false; t.fails = 0;
            if (args.randBase !== undefined) { t.randBase = rb; t.dailyOn = rb === 'daily'; }
            else if (dsArg >= 0 || deArg >= 0) t.dailyOn = true;
            if (dsArg >= 0) t.dayStart = dsArg;
            if (deArg >= 0) t.dayEnd = Math.max((t.dayStart || 480) + 1, deArg);
            if ((t.randBase || 'continuous') === 'daily') t.dayEnd = Math.max((t.dayStart || 480) + 1, t.dayEnd || 1380);
            t.lastRun = Date.now(); rollNext(t);
            timeTxt = (t.randBase === 'daily')
              ? '作息随机（每天 ' + minToHm(t.dayStart || 480) + '~' + minToHm(t.dayEnd || 1380) + '）'
              : '连续随机（' + (t.randMin || 5) + '~' + (t.randMax || 60) + ' 分钟）';
          } else if ((t.everyMode || 'fixed') === 'random' && (t.nextAt || 0) <= 0) {
            rollNext(t);   // 老的随机任务缺 nextAt：补掷一次
          }
          const sigChanged = oldSig !== (t.kind + '|' + (t.everyMode || 'fixed') + '|' + t.everyMin + '|' + t.randMin + '|' + t.randMax + '|' + t.at);
          if (sigChanged) t.runs = 0;   // 触发方式变了：执行计数清零重跑
          save(list);
          AE.log('AI 修改了定时任务：' + (t.title || t.id), 'info');
          const parts = [];
          if (timeTxt) parts.push('触发方式改为' + timeTxt);
          if (args.prompt) parts.push('内容已更新');
          if (args.newTitle) parts.push('标题改为「' + t.title + '」');
          if (args.enabled !== undefined) parts.push(t.enabled ? '已启用' : '已停用');
          if (args.maxRuns !== undefined) parts.push('总次数 ' + t.maxRuns);
          if (args.randAlgo !== undefined) parts.push(t.randAlgo ? ('随机种子团改为 ' + (algoListOf().find(a => a.key === t.randAlgo) || {}).name) : '随机种子团跟随全局');
          return '已修改任务「' + (t.title || '未命名') + '」：' + (parts.join('；') || '参数已更新')
            + (t.kind === 'interval' ? '，下次触发约 ' + new Date((t.everyMode === 'random' ? t.nextAt : (t.lastRun || 0) + t.everyMin * 60000) || Date.now()).toLocaleTimeString('zh-CN', { hour12: false }) : '');
        },
      },
      {
        name: 'clockwork_list',
        desc: '查看当前所有定时任务（含 TA 设定与自己设定的）',
        run() {
          const list = load();
          if (!list.length) return '当前没有任何定时任务。';
          return list.map(t => {
            const who = t.source === 'ai' ? 'AI设定·' + (t.creatorName || 'AI') : 'TA 设定';
            const when = t.kind === 'once'
              ? '倒计时至 ' + new Date(t.at).toLocaleString('zh-CN', { hour12: false })
              : (t.everyMode || 'fixed') === 'random'
                ? ((t.dailyOn || t.randBase === 'daily')
                  ? '窗口随机 ' + minToHm(t.dayStart || 480) + '~' + minToHm(t.dayEnd || 1380)
                  : '随机间隔 ' + (t.randMin || 5) + '~' + (t.randMax || 60) + ' 分钟')
                : '每 ' + t.everyMin + ' 分钟';
            return '· ' + (t.title || '未命名') + '（' + who + '，' + when + '，上下文：' + SCOPE_LABEL[t.contextScope] + '，' + (t.done ? '已结束' : t.enabled ? '启用' : '停用') + '）';
          }).join('\n');
        },
      },
    ],
    /* 模型回包：定时任务触发的回复若整轮失败（网络断/模型不可用），提示用户并放弃这一次。
     * 任务本身在发出时已经排好了下一次，这里只做告知 + 清掉等待标记，绝不重试。 */
    onReply(msg) {
      try {
        if (!msg || !msg.error) return;
        const tid = msg.cwTaskId || '';
        let p = tid ? pendRuns.get(tid) : null;
        if (!p) {
          // 旧数据/没有 cwTaskId：用「同一角色 + 3 分钟内」兜底匹配
          const nowT = Date.now();
          for (const [, v] of pendRuns) {
            if (nowT - v.at < 3 * 60000 && v.compId && msg.companionId === v.compId) { p = v; break; }
          }
        }
        if (!p) return;
        pendRuns.delete(p.taskId);
        const t = load().find(x => x.id === p.taskId);
        if (!t) return;
        pushSys(t.convId, '定时任务「' + (t.title || t.id) + '」执行失败：模型没有返回（网络或模型不可用）。已放弃这一次，不会重试。', p.compId);
        AE.log('定时任务「' + (t.title || t.id) + '」模型执行失败，已放弃本次', 'error');
      } catch (e) { /* 回包钩子不影响其它流程 */ }
    },
    onLoad() {
      start();
      AE.addShrineItem({ key: 'clockwork', pluginId: 'clockwork', label: '定时任务', icon: 'clock', run: openUI });
    },
  });
})();
