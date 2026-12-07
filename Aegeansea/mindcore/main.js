/* Mindcore · 心核收藏（Aegeansea 插件）
 * 内涵：收藏 AI 回复的原文快照 + 画墙（图片）。
 *       收藏存的是快照——原消息删了、会话清了，收藏还在。
 * 能力：AI 工具 mindcore_fav / fav_list / pic / pic_list(look) / share / ask；
 *       祂居入口「心核收藏」：收藏列表 + 画墙网格 + 按角色概况。
 * 权限：画墙每张图有「展览」勾选——勾上所有伙伴都能看，不勾只有归属角色能看（人上传的默认勾上），
 *       并且能用 look 把图真正送进视野；收藏默认只归写它的角色所有，别的伙伴要看，得 owner 授权或先申请。
 * 存储：ae.mindcore.fav.v1（收藏）/ ae.mindcore.pic.v1（画墙）
 */
(function () {
  if (!window.AE) { console.warn('[Mindcore] 未找到 Aegeansea 引导，插件跳过'); return; }

  /* ---------------- 基础工具 ---------------- */
  function uid() { return 'mc_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function store_() { try { return typeof store !== 'undefined' && store ? store : {}; } catch (e) { return {}; } }
  function safeColor(c) {
    c = String(c || '').trim();
    return (/^#[0-9a-f]{3,8}$/i.test(c) || /^rgba?\([\d\s.,%]+\)$/i.test(c)) ? c : '';
  }
  function findComp(id, name) {
    const list = store_().companions || [];
    let c = id ? list.find(x => x.id === id) : null;
    if (!c && name) {
      c = list.find(x => x.name === name)
        || list.find(x => x.name && (x.name.includes(name) || name.includes(x.name)))
        || null;
    }
    return c;
  }
  /* 胶带/相框的颜色应该跟着**这张图的来源会话**走，而不是挂图那一刻的角色色快照：
     角色换了配色、或者图是从别的会话里挂上来的，快照色就会和整面墙对不上。 */
  function compOfEntry(e) {
    if (!e) return null;
    try {
      const s = store_();
      const comps = s.companions || [];
      const conv = (s.conversations || []).find(c => c.id === e.convId);
      /* 单聊：直接取会话角色，改色后立刻跟着变
         群聊：会话没有唯一角色，退回挂图那条消息的角色（compId） */
      if (conv && conv.companionId) {
        const c = comps.find(x => x.id === conv.companionId);
        if (c) return c;
      }
    } catch (err) { }
    return findComp(e.compId, e.compName);
  }
  function colorOfEntry(e) {
    const comp = compOfEntry(e);
    const c = safeColor(comp && comp.color);
    if (c) return c;
    return safeColor(e && e.compColor) || 'var(--primary)';
  }
  function fmtShort(ts) {
    const d = new Date(Number(ts) || Date.now());
    const p = n => String(n).padStart(2, '0');
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return p(d.getHours()) + ':' + p(d.getMinutes());
    return p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function mcMatch(item, query, fields) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return true;
    const hay = fields.map(f => String(item[f] == null ? '' : item[f])).join('\n').toLowerCase()
      + '\n' + (item.tags || []).join(' ').toLowerCase();
    return q.split(/\s+/).every(w => hay.indexOf(w) >= 0);
  }
  function mcFmtTime(ts) {
    const d = new Date(Number(ts) || Date.now());
    const p = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function convOf(id) {
    const s = store_();
    return ((s && s.conversations) || []).find(c => c.id === id) || null;
  }
  function convTitleOf(id) {
    const c = convOf(id);
    return c ? (c.title || '未命名会话') : '';
  }
  function nameOfComp(id) {
    try {
      const c = (store_().companions || []).find(x => x.id === id);
      return c ? c.name : '';
    } catch (e) { return ''; }
  }
  function findCompByName(name) {
    const n = String(name || '').trim();
    if (!n) return null;
    try {
      const list = store_().companions || [];
      return list.find(c => c.name === n) || list.find(c => (c.name || '').indexOf(n) >= 0) || null;
    } catch (e) { return null; }
  }

  /* 当前会话 / 当前角色（AI 工具写入时用于归属） */
  function curCtx() {
    let scopeId = '', compId = '';
    try { scopeId = CH._curScope || ''; compId = CH._curComp || ''; } catch (e) { }
    const s = store_();
    const comps = s.companions || [];
    const conv = (s.conversations || []).find(c => c.id === scopeId) || null;
    let comp = compId ? comps.find(c => c.id === compId) : null;
    if (!comp && conv) {
      comp = comps.find(c => c.id === conv.companionId)
        || (conv.memberIds || []).map(id => comps.find(c => c.id === id)).find(Boolean)
        || null;
    }
    return { scopeId, conv, comp };
  }
  function snapshotCtx() {
    const ctx = curCtx();
    const comp = ctx.comp;
    return {
      scopeId: ctx.scopeId,
      compId: comp ? comp.id : '',
      compName: comp ? (comp.name || '') : '',
      compColor: comp ? safeColor(comp.color) : '',
      convTitle: (ctx.conv && ctx.conv.title) || convTitleOf(ctx.scopeId) || '',
    };
  }
  function cfg() {
    let s = {};
    try { s = (CH.configOf && CH.configOf('mindcore')) || {}; } catch (e) { }
    return Object.assign({ aiFav: true, aiPic: true }, s);
  }
  function normTags(a) {
    return Array.isArray(a) ? a.map(t => String(t == null ? '' : t).trim()).filter(Boolean).slice(0, 12) : [];
  }
  function mcText(s, n) { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n) : s; }

  /* 工具结果里给模型看的地址：data: 内联图是几十上百 KB 的 base64，
     塞进上下文既没用（模型看不了 base64）又烧 token，只留一句占位 */
  function picUrlForCtx(it) {
    const e = (it && typeof it === 'object') ? it : { url: it };
    const v = String(e.url || '');
    if (/^data:image\//i.test(v)) return '[内联图片 ' + Math.round(v.length / 1024) + 'KB，不进上下文]';
    if (!v && e.refId) return '[内联图片 ' + Math.max(1, Math.round((Number(e.size) || 0) / 1024)) + 'KB，不进上下文]';
    return v;
  }

  /* 「亲眼看图」：把图片字节交给聊天页，让它在本轮请求里作为真实像素送进模型。
     插件自己没法往请求里塞图，聊天页在调插件工具前会挂好 window.__mcSee 这个篮子。 */
  const LOOK_MAX = 4;
  function offerLook(list) {
    const sink = (typeof window !== 'undefined') ? window.__mcSee : null;
    if (!Array.isArray(sink)) return 0;
    let n = 0;
    for (const it of (list || [])) {
      const u = String((it && (it.url || it.thumbUrl)) || '');
      if (!u) continue;
      sink.push({ name: it.title || '未命名', url: u });
      if (++n >= LOOK_MAX) break;
    }
    return n;
  }

  /* ---------------- 收藏（回复快照）/ 画墙（图片） ---------------- */
  const FAV_KEY = 'ae.mindcore.fav.v1';
  /* 收藏的排列顺序（拖动＝插队）：id 数组 */
  const FAV_ORDER_KEY = 'ae.mindcore.forder.v1';
  function loadFavOrder() {
    try {
      const v = JSON.parse(localStorage.getItem(FAV_ORDER_KEY) || '[]');
      return Array.isArray(v) ? v.filter(x => typeof x === 'string') : [];
    } catch (e) { return []; }
  }
  /* 画墙的排列顺序（拖动＝插队，不是随便摆）：存 id 数组，新图排在末尾 */
  const PIC_ORDER_KEY = 'ae.mindcore.porder.v1';
  function loadPicOrder() {
    try {
      const v = JSON.parse(localStorage.getItem(PIC_ORDER_KEY) || '[]');
      return Array.isArray(v) ? v.filter(x => typeof x === 'string') : [];
    } catch (e) { return []; }
  }
  /* 老版本把「拖过的坐标」写进本地存过（ae.mindcore.ppos.v1 / npos.v2）。
     现在位置只在自由摆放彩蛋里临时用，启动时把这两把旧钥匙清掉，免得旧数据把墙锁成歪的 */
  const LEGACY_POS_KEYS = ['ae.mindcore.ppos.v1', 'ae.mindcore.npos.v2'];
  const FRAME_AR = ['1', '3/4', '4/3', '2/3', '3/2', '1'];
  const FRAME_RATIO = [1, 0.75, 4 / 3, 2 / 3, 1.5, 1];   // 宽/高，用来估卡片高度
  function strHash(s0) {
    const t = String(s0 || '');
    let h = 5381;
    for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) >>> 0;
    return h;
  }
  const PIC_KEY = 'ae.mindcore.pic.v1';
  const FAV_MAX = 3000;
  const PIC_MAX = 1500;
  /* 头像默认也进画墙（用户要的）；这个开关记在本地，管「画墙上要不要显示头像那批」 */
  const AVA_SHOW_KEY = 'ae.mindcore.showava.v1';
  /* 用户手动从画墙删掉的自动头像：记下指纹，别下次刷新又冒出来 */
  const AVA_SKIP_KEY = 'ae.mindcore.avskip.v1';
  /* 会话背景：convId → { key, seq, hash, opacity, title }，字节不落这里，只引用画墙那张 */
  const BG_KEY = 'ae.mindcore.bg.v1';
  /* 画墙顶栏（搜索/上传/收头像）的展开状态：默认展开，收起后只留一颗小胶囊 */
  const BAR_KEY = 'ae.mindcore.baropen.v1';
  /* 置顶区的展开状态：图大，一直铺着会把下面的墙挤出屏幕 */
  const PIN_OPEN_KEY = 'ae.mindcore.pinopen.v1';
  const KIND_LABEL = { figure: '形象', avatar: '头像' };

  function normFav(e) {
    if (!e || typeof e !== 'object') return null;
    const text = String(e.text || '').trim();
    if (!text) return null;
    const createdAt = Number(e.createdAt) || Date.now();
    return {
      id: String(e.id || ''),
      compId: e.compId || '',
      compName: String(e.compName || 'AI'),
      compColor: e.compColor || '',
      convId: e.convId || '',
      convTitle: String(e.convTitle || ''),
      msgId: e.msgId || '',
      text: mcText(text, 40000),
      note: mcText(e.note || '', 2000),
      tags: normTags(e.tags),
      who: e.who === 'user' ? 'user' : 'ai',
      createdAt,
    };
  }
  function loadFav() {
    try {
      const v = JSON.parse(localStorage.getItem(FAV_KEY) || '[]');
      const list = Array.isArray(v) ? v.map(normFav).filter(Boolean) : [];
      for (const e of list) if (!e.id) e.id = uid();
      return list;
    } catch (e) { return []; }
  }
  function saveFav(list) {
    try {
      const arr = (list || []).slice().sort((a, b) => b.createdAt - a.createdAt).slice(0, FAV_MAX);
      localStorage.setItem(FAV_KEY, JSON.stringify(arr));
    } catch (e) { }
  }

  function normPic(e) {
    if (!e || typeof e !== 'object') return null;
    const url = String(e.url || '').trim();
    /* 字节外置后，条目可能只剩 refId（本体在统一资源库里）——这仍然是有效条目 */
    if (!url && !e.refId) return null;
    /* data: 图片是整张图的内容，不能按 4000 字截断（截断后就是一张坏图）；
       普通 http(s) 链接才限长 */
    const isData = /^data:image\//i.test(url);
    const createdAt = Number(e.createdAt) || Date.now();
    return {
      id: String(e.id || ''),
      compId: e.compId || '',
      compName: String(e.compName || 'AI'),
      compColor: e.compColor || '',
      convId: e.convId || '',
      convTitle: String(e.convTitle || ''),
      msgId: e.msgId || '',
      /* data: 图片是整张图的内容，**绝不能截断**——截断后的 base64 就是一张坏图，
         画墙上会显示成空白卡。现在字节先搬进统一资源库（savePic → stashAll），
         localStorage 只留 refId，所以这里也不需要再按长度设限。 */
      url: isData ? url : mcText(url, 4000),
      /* 统一资源库：refId = 内容哈希，refSeq = 序列号，srcKey 用来去重（url 被搬走后仍然认得出是同一张） */
      refId: String(e.refId || ''),
      refSeq: Number(e.refSeq) || 0,
      /* 缩略图：墙上那圈网格只用它（720 长边），原图只在点开预览时按需取。
         否则几十张 4K 原图一起 hydrate 进内存，光 data URL 就是几百 MB */
      thumbHash: String(e.thumbHash || ''),
      thumbSeq: Number(e.thumbSeq) || 0,
      /* 缩略图本体（只在内存里活到 stashAll 把它们搬进资源库为止） */
      thumbUrl: /^data:image\//i.test(String(e.thumbUrl || '')) ? String(e.thumbUrl) : '',
      srcKey: String(e.srcKey || '') || (url ? picKey(url) : ''),
      size: Number(e.size) || 0,
      title: mcText(e.title || '', 200),
      note: mcText(e.note || '', 2000),
      tags: normTags(e.tags),
      /* 这张图是什么：'' 普通 / figure 角色形象（立绘）/ avatar 角色头像。
         有了它 AI 才分得清「哪张是我自己」「哪张是别人」，人也才能在画墙上按用途找图 */
      /* 置顶：存时间戳（>0 表示置顶，越新越靠前），画墙顶部单独一行、按原图尺寸显示 */
      pin: Number(e.pin) || 0,
      kind: (e.kind === 'figure' || e.kind === 'avatar') ? e.kind : '',
      roleId: String(e.roleId || ''),      // 这张图属于哪个角色
      /* 裁剪中心（0~1）：画框是按固定比例裁的，竖图居中裁就只剩衣服、看不到脸。
         fx/fy 决定「围着哪一点裁」，头像默认往上一点（人物脸通常在上面） */
      fx: (function () { var v = Number(e.fx); return isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.5; })(),
      fy: (function () { var v = Number(e.fy); return isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.5; })(),
      fxUser: !!e.fxUser,                  // 用户手动点过中心，标记时别再自动改
      auto: !!e.auto,                      // 从伙伴头像自动同步来的（头像换了要跟着换）
      /* 展览：勾上＝所有伙伴都能看；不勾＝只有归属角色能看。
         true/false 是用户显式选过的；null = 老数据，保持以前的公共状态 */
      expo: (e.expo === true || e.expo === false) ? e.expo : null,
      createdAt,
    };
  }

  /* 图片指纹：采样首尾 + 长度，几 MB 的 base64 也不用整串遍历 */
  function picKey(u) {
    const s = String(u || '');
    let h = 2166136261;
    const n = Math.min(s.length, 4096);
    for (let i = 0; i < n; i++) { h ^= s.charCodeAt(i); h = (h * 16777619) >>> 0; }
    for (let i = Math.max(n, s.length - 512); i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 16777619) >>> 0; }
    h = (h ^ s.length) >>> 0;
    return 'k' + h.toString(36);
  }

  /* 把 base64 搬进统一资源库，条目只留引用：localStorage 的 5MB 上限就是被它撑爆的。
     原图（url）和缩略图（thumbUrl）各搬一份 —— 缩略图给网格，原图给预览 */
  async function stashAll(list) {
    if (typeof DB === 'undefined' || !DB || !DB.putAsset) return false;
    let dirty = false;
    for (const e of (list || [])) {
      if (!e) continue;
      for (const k of ['url', 'thumbUrl']) {
        const u = String(e[k] || '');
        if (!/^data:image\//i.test(u)) continue;
        try {
          const a = await DB.putAsset(u);
          if (k === 'url') {
            e.refId = a.hash; e.refSeq = a.seq; e.size = a.len || e.size;
            e.srcKey = e.srcKey || picKey(u);
          } else {
            e.thumbHash = a.hash; e.thumbSeq = a.seq;
          }
          e[k] = '';
          dirty = true;
        } catch (err) { /* 搬不动就留着 base64，功能优先于省空间 */ }
      }
    }
    return dirty;
  }

  /* 按 seq / hash 取一份字节 */
  async function loadAsset(seq, hash) {
    try {
      if (seq && DB.assetBySeq) { const a = await DB.assetBySeq(seq); if (a && a.data) return a.data; }
      if (hash && DB._assetByHash) { const a = await DB._assetByHash(hash); if (a && a.data) return a.data; }
    } catch (e) { /* 取不到就当没有 */ }
    return '';
  }

  /* 读回来时把引用换回字节。
     默认只补缩略图（墙上够用、也省内存）；withOrig = true 才补原图（预览 / 设背景用）。
     没有缩略图的老条目：当年压到 1600 以内，原图本身就不大，直接当缩略图用 */
  async function hydrate(list, withOrig) {
    if (typeof DB === 'undefined' || !DB) return list;
    for (const e of (list || [])) {
      if (!e) continue;
      if (!e.thumbUrl) {
        e.thumbUrl = await loadAsset(e.thumbSeq, e.thumbHash);
        if (!e.thumbUrl && !e.thumbHash) {
          e.thumbUrl = await loadAsset(e.refSeq, e.refId);
          if (e.thumbUrl) e.url = e.url || e.thumbUrl;
        }
      }
      if (withOrig && !e.url) {
        e.url = (await loadAsset(e.refSeq, e.refId)) || e.thumbUrl || '';
      }
    }
    return list;
  }
  function loadPic() {
    try {
      const v = JSON.parse(localStorage.getItem(PIC_KEY) || '[]');
      /* 旧版本把 data: 图片按 4000 字截断了，这些条目永远是坏图，读的时候顺手清掉 */
      const list = Array.isArray(v) ? v.map(normPic).filter(Boolean) : [];
      const dead = [];
      const alive = list.filter(e => {
        const truncated = /^data:image\//i.test(e.url) && e.url.length === 4000;
        if (truncated) dead.push(e);
        return !truncated;
      });
      for (const e of alive) if (!e.id) e.id = uid();
      /* 伙伴改名后，画墙上「作者」还是加进来那天的快照名：读的时候按 compId 对齐一次，
         让墙上显示跟着伙伴的新名字走（找不到这个伙伴就保留快照） */
      let renamed = false;
      try {
        const cs = (store_().companions || []);
        for (const e of alive) {
          if (!e || !e.compId) continue;
          const c = cs.find(x => x && x.id === e.compId);
          if (c && c.name && e.compName !== c.name) { e.compName = c.name; renamed = true; }
        }
      } catch (err) { /* 读不到伙伴列表就保留快照 */ }
      if (renamed) { try { localStorage.setItem(PIC_KEY, JSON.stringify(alive)); } catch (err) { /* 写不进去下次再同步 */ } }
      if (dead.length) {
        try { localStorage.setItem(PIC_KEY, JSON.stringify(alive)); } catch (err) { /* 忽略 */ }
        AE.log('画墙清理了 ' + dead.length + ' 张史上被截断的坏图（需要重新挂一次）', 'warn');
      }
      return alive;
    } catch (e) { return []; }
  }
  function writePic(arr) {
    /* localStorage 满了会静默失败：丢最旧的一批再试，别让新图无声消失 */
    for (let i = 0; i < 6; i++) {
      try {
        localStorage.setItem(PIC_KEY, JSON.stringify(arr));
        return true;
      } catch (e) {
        if (arr.length <= 1) { AE.log('画墙写入失败：本地存储放不下这张图了，先删几张旧图', 'err'); return false; }
        arr = arr.slice(0, Math.max(1, Math.floor(arr.length * 0.75)));
      }
    }
    return false;
  }
  /* 用图片解码本身来验地址：能 onload 才算真图。
     模型编地址是常事（把标题拼到某个图库域名后面），光看正则拦不住，
     不去实际打一次，画墙上就会留一张永远空白的相框。 */
  function probeImg(url, ms) {
    return new Promise(resolve => {
      if (typeof Image === 'undefined') return resolve(true);   // 非浏览器环境不拦
      let done = false;
      const img = new Image();
      const finish = ok => {
        if (done) return;
        done = true;
        clearTimeout(t);
        img.onload = img.onerror = null;
        resolve(ok);
      };
      const t = setTimeout(() => finish(false), ms || 8000);
      img.onload = () => finish(true);
      img.onerror = () => finish(false);
      img.src = url;
    });
  }

  async function savePic(list) {
    const arr = (list || []).slice().sort((a, b) => b.createdAt - a.createdAt).slice(0, PIC_MAX);
    /* 顺序很重要：**先把字节搬进统一资源库、再写 localStorage**。
       反过来的话，一张 2MB 的 base64 会在写 localStorage 那一步直接撞 5MB 上限，
       writePic 的降级逻辑会把旧图一张张丢掉——画墙就这样被一张新图吃掉了半面墙。
       搬完之后条目里只剩 refId，localStorage 永远不会被 base64 撑爆。 */
    try { await stashAll(arr); } catch (e) { /* 搬不动就带着 base64 写，功能优先 */ }
    const wr = writePic(arr);
    /* 挂墙/改墙后立刻预热找图缓存：带图串门、按名字引用才能立刻查到这张图 */
    try { if (window.Util && Util.warmVisitImages) Util.warmVisitImages(); } catch (e) { /* 忽略 */ }
    return wr;
  }

  /* 一次性迁移：画墙里现有的 base64 全部搬进统一资源库，localStorage 只留 refId。
     之前 5MB 上限就是这么被撑爆的；搬完之后能装的图多一个量级 */
  async function migratePic() {
    try {
      const list = loadPic();
      if (!list.length) return 0;
      const dirty = await stashAll(list);
      if (dirty) {
        writePic(list);
        AE.log('画墙把 ' + list.filter(x => x.refId).length + ' 张图的字节搬进统一资源库（本地存储腾出空间）', 'info');
        return 1;
      }
      return 0;
    } catch (e) { return 0; }
  }

  /* ---------------- 头像 / 形象：自动进墙 ----------------
     用户要的是「头像也默认放在画墙」，但一张图在墙上得说得清是谁的、是什么用途，
     否则 AI 看到一堆图根本不知道自己长什么样。这里把伙伴的 avatar 同步成条目：
     kind='avatar'、roleId=角色 id、auto=true（头像改了会跟着换）。 */
  function loadSkipAva() {
    try { const v = JSON.parse(localStorage.getItem(AVA_SKIP_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function saveSkipAva(v) { try { localStorage.setItem(AVA_SKIP_KEY, JSON.stringify((v || []).slice(-300))); } catch (e) { } }
  function avatarList() {
    const out = [];
    for (const c of (store_().companions || [])) {
      const thumb = String((c && c.avatar) || '');
      const big = String((c && c.avatarBig) || '');
      const full = String((c && c.avatarFull) || '');
      /* 画墙上要的是**完整的一张人像**，不是聊天头像那块方裁片：
         优先 avatarFull（整张原图），没有才退回 avatarBig / 小图（老数据只能是裁过的） */
      const isData = v => /^data:image\//i.test(v);
      const main = isData(full) ? full : (isData(big) ? big : thumb);
      if (!isData(main)) continue;
      const th = isData(full) ? full : (isData(big) ? big : (isData(thumb) ? thumb : main));
      out.push({ comp: c, url: main, thumb: th, key: picKey(main) });
    }
    return out;
  }
  function syncAvatars(list) {
    const skip = loadSkipAva();
    let dirty = false;
    const seen = {};
    for (const a of avatarList()) {
      seen[a.key] = 1;
      /* 同一个角色只留一张「头像」位：手动标记过的也算，别自动再塞一张 */
      const hit = list.find(x => x && x.kind === 'avatar' && x.roleId === a.comp.id);
      if (hit) {
        if (hit.auto && hit.srcKey !== a.key) {
          hit.srcKey = a.key; hit.url = a.url; hit.thumbUrl = a.thumb;
          hit.refId = ''; hit.refSeq = 0; hit.thumbHash = ''; hit.thumbSeq = 0; hit.size = 0;
          hit.title = (a.comp.name || 'AI') + ' 的头像';
          dirty = true;
        }
        continue;
      }
      if (skip.indexOf(a.key) >= 0) continue;
      const e = normPic({
        id: uid(), compId: a.comp.id, compName: a.comp.name || 'AI', compColor: a.comp.color || '',
        url: a.url, thumbUrl: a.thumb, title: (a.comp.name || 'AI') + ' 的头像', kind: 'avatar', roleId: a.comp.id,
        auto: true, createdAt: Date.now(),
      });
      if (e) { list.push(e); dirty = true; }
    }
    /* 头像被清掉/换掉的角色：那张自动头像也就不该留在墙上 */
    for (let i = list.length - 1; i >= 0; i--) {
      const x = list[i];
      if (x && x.kind === 'avatar' && x.auto && x.srcKey && !seen[x.srcKey]) { list.splice(i, 1); dirty = true; }
    }
    return dirty;
  }

  /* 原样读出一个文件（不做任何重编码）：预览要看的「原图」就是它 */
  function readRawFile(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onerror = () => reject(new Error('读取失败'));
      fr.onload = () => resolve(String(fr.result || ''));
      fr.readAsDataURL(file);
    });
  }

  /* 读一张本地图片：太大就缩到 1600 长边再编码，别让一张手机原图把墙撑爆 */
  function readImgFile(file, maxSide) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onerror = () => reject(new Error('读取失败'));
      fr.onload = () => {
        const raw = String(fr.result || '');
        const img = new Image();
        img.onerror = () => reject(new Error('不是能打开的图片'));
        img.onload = () => {
          const w = img.naturalWidth || 1, h = img.naturalHeight || 1;
          const sc = Math.min(1, (maxSide || 1600) / Math.max(w, h));
          if (sc >= 1 && raw.length < 900000) return resolve(raw);
          try {
            const cv = document.createElement('canvas');
            cv.width = Math.max(1, Math.round(w * sc));
            cv.height = Math.max(1, Math.round(h * sc));
            const g = cv.getContext('2d');
            g.drawImage(img, 0, 0, cv.width, cv.height);
            const keepPng = /^data:image\/(png|webp)/i.test(raw);
            resolve(cv.toDataURL(keepPng ? 'image/png' : 'image/jpeg', 0.9));
          } catch (e) { resolve(raw); }
        };
        img.src = raw;
      };
      fr.readAsDataURL(file);
    });
  }

  /* ---------------- 会话背景（按会话） ---------------- */
  function loadBgMap() {
    try { const v = JSON.parse(localStorage.getItem(BG_KEY) || '{}'); return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {}; } catch (e) { return {}; }
  }
  function saveBgMap(m) { try { localStorage.setItem(BG_KEY, JSON.stringify(m || {})); } catch (e) { } }
  function curConvId() {
    /* 聊天页在「分屏/单屏」两种模式下记的位置不一样：先问聊天页当前真正在看的会话 */
    try { if (CH._curScope) return String(CH._curScope); } catch (e) { }
    const s = store_();
    if (s.activeConvId) return String(s.activeConvId);
    if (s.splitConvId) return String(s.splitConvId);
    return '';
  }
  /* 写进 store 里，聊天页立刻就能看到，不用等刷新 */
  function pushBgToStore(convId, url, opacity) {
    try {
      const s = store_();
      if (!s.chatBg) return;
      s.chatBg = Object.assign({}, s.chatBg, { [convId]: { url, opacity: Number(opacity) || 0.18 } });
    } catch (e) { }
  }

  /* ---------------- 授权与请求 ----------------
     原则：画墙每张图单独决定「展览」——勾上所有伙伴都能看，不勾只有归属角色能看；
     收藏默认只归写它的角色所有。
     收藏要看别人的，得由 owner 主动授权（mindcore_share），或者先提出请求（mindcore_ask），
     owner 在下次对话里看到那条请求再决定同意还是拒绝。
     scope：fav / pic / all（pic 的授权仍然有效，是对「没勾展览」的补充） */
  const SHARE_KEY = 'ae.mindcore.share.v1';
  const ASK_KEY = 'ae.mindcore.ask.v1';
  const SCOPE_LABEL = { fav: '收藏', pic: '画墙', all: '全部' };
  const SCOPES = ['fav', 'pic', 'all'];

  function loadShare() {
    try {
      const v = JSON.parse(localStorage.getItem(SHARE_KEY) || '[]');
      return Array.isArray(v) ? v.filter(x => x && x.ownerId && x.scope) : [];
    } catch (e) { return []; }
  }
  function saveShare(list) { try { localStorage.setItem(SHARE_KEY, JSON.stringify(list || [])); } catch (e) { } }
  function loadAsk() {
    try {
      const v = JSON.parse(localStorage.getItem(ASK_KEY) || '[]');
      return Array.isArray(v) ? v.filter(x => x && x.id) : [];
    } catch (e) { return []; }
  }
  function saveAsk(list) {
    try { localStorage.setItem(ASK_KEY, JSON.stringify((list || []).slice(-300))); } catch (e) { }
  }

  /* 一张图的「归属角色」：优先 roleId（人手动标的归属），否则 compId（谁收进墙的） */
  function picOwner(it) { return String((it && (it.roleId || it.compId)) || ''); }
  /* 是否对外展览：显式勾选优先；老数据（没存过这个字段）保持以前的样子——公共 */
  function picExposed(it) {
    if (!it) return false;
    if (it.expo === true) return true;
    if (it.expo === false) return false;
    return true;
  }

  /* 一条内容能不能给 viewer 看：
     - 画墙（pic）：勾了展览＝所有伙伴都能看；没勾＝只有归属角色能看
       （人上传的默认勾展览；老数据没存过这个字段的保持公共）
     - 收藏（fav）：自己的随便看；owner 不明的（老数据）当公共；
       别的角色必须有 owner 给的、覆盖这个 scope 的授权（targetId 为空＝授权给所有人） */
  function canView(item, viewerId, scope, shares) {
    if (!item) return false;
    if (scope === 'pic') {
      if (!viewerId) return true;
      if (picExposed(item)) return true;
      const owner = picOwner(item);
      if (!owner) return false;            // 没归属角色又没勾展览：伙伴都看不到
      if (owner === viewerId) return true;
      const list = shares || loadShare();
      return list.some(s => s.ownerId === owner
        && (s.scope === 'all' || s.scope === scope)
        && (!s.targetId || s.targetId === viewerId));
    }
    const owner = String(item.compId || '');
    if (!owner) return true;
    if (!viewerId) return true;
    if (owner === viewerId) return true;
    const list = shares || loadShare();
    return list.some(s =>
      s.ownerId === owner
      && (s.scope === 'all' || s.scope === scope)
      && (!s.targetId || s.targetId === viewerId));
  }

  /* ---------------- AI 工具 ---------------- */
  const tools = [
    {
      name: 'mindcore_fav',
      desc: '把一段话收进「收藏」。存的是原文快照——以后那条消息删了、会话清了，收藏还在。\n'
        + '什么时候用：TA 说「这句留着」「记住这句话」「存一下」，或者你自己觉得这段值得留（TA 认真说过的话、你写下的某句、某个约定的原话）。\n'
        + '不要滥用：日常寒暄、临时信息、工具输出都不用收藏。收藏有价值的话，不是收藏数量。\n'
        + 'text 要逐字照抄原文，不要改写、不要概括——收藏的意义就是原样留住。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '要收藏的原文，逐字照抄，不要改写或概括' },
          note: { type: 'string', description: '可选：为什么收藏，写给以后回看的自己或 TA' },
          tags: { type: 'array', items: { type: 'string' }, description: '可选：标签，如「约定」「情话」「点子」' },
          who: { type: 'string', enum: ['user', 'ai'], description: '这段话是谁说的，默认 ai' },
        },
        required: ['text'],
      },
      run(args) {
        if (cfg().aiFav === false) return 'Mindcore 设置里已关闭「AI 可收藏」，我无法往收藏里放东西。';
        args = args || {};
        const text = String(args.text || '').trim();
        if (!text) return 'text 不能为空——要把想留的那段话原样放进来。';
        const ctx = snapshotCtx();
        const list = loadFav();
        const dup = list.find(x => x.text === text);
        if (dup) return '这段话已经在收藏里了（' + mcFmtTime(dup.createdAt) + '），不用重复存。';
        const e = normFav({
          id: uid(),
          compId: ctx.compId || '',
          compName: ctx.compName || 'AI',
          compColor: ctx.compColor || '',
          convId: ctx.scopeId || '',
          convTitle: ctx.convTitle || '',
          text,
          note: args.note || '',
          tags: args.tags,
          who: args.who === 'user' ? 'user' : 'ai',
          createdAt: Date.now(),
        });
        list.push(e);
        saveFav(list);
        AE.log('收藏了一段话（第 ' + list.length + ' 条）：' + mcText(text, 30), 'info');
        return '已收进收藏（共 ' + list.length + ' 条' + (e.tags.length ? '，标签：' + e.tags.join('、') : '') + '）。';
      },
    },
    {
      name: 'mindcore_fav_list',
      desc: '翻「收藏」。默认只看得到自己的和别人授权给你的；query 按关键词搜（多个词空格分开＝都要命中），也可按 tag / 角色名筛。\n'
        + 'query 留空 → 按时间倒序返回最近的几条；random=true → 随机抽（适合「随便说一句我以前留过的话」）。\n'
        + '默认每条正文截断到 300 字，要全文传 full=true。别人的收藏要先得到授权（mindcore_ask 申请）。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '关键词；留空表示不过滤' },
          tag: { type: 'string', description: '只看带这个标签的' },
          comp: { type: 'string', description: '只看这个角色（名字或 id）' },
          random: { type: 'boolean', description: 'true = 随机抽一条' },
          limit: { type: 'number', description: '返回条数，默认 10，最多 50' },
          full: { type: 'boolean', description: 'true = 返回完整正文' },
        },
        required: [],
      },
      run(args) {
        args = args || {};
        const ctx = curCtx();
        const vid = (ctx.comp && ctx.comp.id) || '';
        const shares = loadShare();
        let list = loadFav().filter(x => canView(x, vid, 'fav', shares));
        if (!list.length) return '收藏还是空的。想留什么，用 mindcore_fav 存一条。';
        list = list.filter(x => {
          if (args.tag && !(x.tags || []).some(t => t.indexOf(String(args.tag)) >= 0)) return false;
          if (args.comp && !((x.compName || '').indexOf(String(args.comp)) >= 0 || x.compId === args.comp)) return false;
          return mcMatch(x, args.query, ['text', 'note', 'compName', 'convTitle']);
        });
        if (!list.length) return '没有匹配的收藏。试试换个关键词，或者不带条件看看全部。';
        list.sort((a, b) => b.createdAt - a.createdAt);
        if (args.random) {
          const it = list[Math.floor(Math.random() * list.length)];
          return '【随机一条收藏 · ' + mcFmtTime(it.createdAt) + '】\n'
            + '角色：' + (it.compName || 'AI') + (it.convTitle ? '　会话：' + it.convTitle : '') + '\n'
            + (it.note ? '当时为什么留：' + it.note + '\n' : '')
            + (it.tags.length ? '标签：' + it.tags.join('、') + '\n' : '')
            + '\n' + (args.full ? it.text : mcText(it.text, 300));
        }
        const n = Math.max(1, Math.min(50, Number(args.limit) || 10));
        const rows = list.slice(0, n).map((it, i) => {
          const t = args.full ? it.text.replace(/\n{2,}/g, '\n') : mcText(it.text.replace(/\s+/g, ' '), 300);
          return (i + 1) + '. [' + mcFmtTime(it.createdAt) + '] ' + (it.compName || 'AI')
            + (it.tags.length ? ' · ' + it.tags.join('/') : '') + '\n   ' + t;
        });
        return '收藏共 ' + list.length + ' 条，返回前 ' + Math.min(n, list.length) + ' 条：\n\n' + rows.join('\n\n');
      },
    },
    {
      name: 'mindcore_pic',
      desc: '把一张图收进「画墙」。\n'
        + 'url 优先填**图片引用**，不要凭空写地址：\n'
        + '- 你刚用 draw_image 画的图 → 填它返回的「文件名」\n'
        + '- 对话里出现过的图 → 填正文短码（如 i1a2b3c4）或「最近」\n'
        + '- TA 说「刚才那张画 / 你画的这张」→ 填「最近」：它指本会话**最后出现的一张**（通常是你刚画的那张），'
        + '不是 TA 早先发来的图。确认要存的是哪张，别存错。\n'
        + '- 只有确实知道的真实图片地址时，才填 http(s) 链接\n'
        + '**绝对不要自己拼 URL**（比如把标题接到某个图库域名后面）——那种地址打不开，画墙上会留下一张空白卡。\n'
        + '什么时候用：TA 说「这张留着」「存起来」「挂到墙上」，或你自己觉得这张画得值得留。\n'
        + 'title 请自己拟一个——画墙上显示的是名字而不是文件名，比如「雨夜便利店」「三个人的晚饭」。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '图片引用：文件名称、短码、或「最近」；也可填真实 http(s) 图片地址。不要编造地址。' },
          title: { type: 'string', description: '给这张图起的名字，会显示在画墙上' },
          note: { type: 'string', description: '可选：这张图背后的事，一句话' },
          tags: { type: 'array', items: { type: 'string' }, description: '可选：标签' },
          kind: { type: 'string', description: '可选：figure = 这是你自己的角色形象（立绘）；avatar = 你的头像。人让你「记住自己长什么样」时填 figure' },
        },
        required: ['url'],
      },
      async run(args) {
        if (cfg().aiPic === false) return 'Mindcore 设置里已关闭「AI 可收图」，我无法往画墙里放东西。';
        args = args || {};
        const url = String(args.url || '').trim();
        if (!url) return '缺 url：填你刚画的「文件名」、正文短码（i1a2b3c4）、「最近」，或真实的 http(s) 图片地址。';
        if (!/^(https?:\/\/|data:image\/)/i.test(url)) {
          return '没认出这张图：「' + url + '」不是文件名称/短码，也不是图片地址。\n'
            + '换成 draw_image 返回的「文件名」、正文里的短码，或者填「最近」。';
        }
        const ctx = snapshotCtx();
        const list = loadPic();
        if (list.find(x => x.url === url || (x.srcKey && x.srcKey === picKey(url)))) return '这张图已经在画墙上了，不用重复挂。';
        /* http 地址必须真的能解码：模型编地址是常事（把标题拼到某个图库域名后面），
           不过这道关就会在墙上留一张永远空白的相框，用户只能看着干瞪眼。 */
        if (/^https?:/i.test(url)) {
          const ok = await probeImg(url);
          if (!ok) {
            return '这个地址加载不出图片（多半是编出来的，或者已失效）：' + url + '\n'
              + '画墙不收录打不开的图。换成你刚画的那张：url 填 draw_image 返回的「文件名」、正文短码（i1a2b3c4），或者直接填「最近」。';
          }
        }
        const e = normPic({
          id: uid(),
          compId: ctx.compId || '',
          compName: ctx.compName || 'AI',
          compColor: ctx.compColor || '',
          convId: ctx.scopeId || '',
          convTitle: ctx.convTitle || '',
          url,
          title: String(args.title || '').trim() || '未命名',
          note: args.note || '',
          tags: args.tags,
          kind: (args.kind === 'figure' || args.kind === 'avatar') ? args.kind : '',
          roleId: (args.kind === 'figure' || args.kind === 'avatar') ? (ctx.compId || '') : '',
          /* 默认不展览：这张图只有它的归属角色能看；想让所有伙伴都看到，得由人勾上「展览」 */
          expo: false,
          createdAt: Date.now(),
        });
        list.push(e);
        /* savePic 会先把图片字节搬进统一资源库再写索引：localStorage 只留 refId，
           这样大图不会撞 5MB 上限，也不会把刷新后要显示的 url 弄丢 */
        await savePic(list);
        AE.log('画墙新增一张：' + e.title + '（共 ' + list.length + ' 张）', 'info');
        return '已挂上画墙（共 ' + list.length + ' 张），标题「' + e.title + '」。';
      },
    },
    {
      name: 'mindcore_pic_list',
      desc: '翻「画墙」。每张图有一个「展览」勾选：勾上的所有伙伴都能看；没勾的只有它的归属角色能看（人上传的默认勾上）。\n'
        + '按关键词（标题/备注/标签/角色）检索，或 random=true 随机抽一张。\n'
        + '返回每张图的标题、时间、角色、标签和地址。地址是内联图片（data:）时你读不到像素——\n'
        + '想真的看到画面（而不是只读标题瞎猜），传 look:true：匹配到的图会被直接送进你的视野（一次最多 4 张），'
        + '你就能描述画面本身。TA 问「看看这张 / 这张画的是什么」时一定带 look:true。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '关键词；留空表示不过滤' },
          tag: { type: 'string', description: '只看带这个标签的' },
          comp: { type: 'string', description: '只看这个角色（名字或 id）' },
          kind: { type: 'string', description: '按用途筛：figure = 角色形象（立绘），avatar = 头像，mine = 只看我自己的形象和头像' },
          random: { type: 'boolean', description: 'true = 随机抽一张' },
          look: { type: 'boolean', description: 'true = 把匹配到的图真正送到你眼前（最多 4 张），你能看到画面本身，而不只是标题' },
          limit: { type: 'number', description: '返回条数，默认 12，最多 50' },
        },
        required: [],
      },
      async run(args) {
        args = args || {};
        const ctx = curCtx();
        const vid = (ctx.comp && ctx.comp.id) || '';
        const shares = loadShare();
        let list = loadPic().filter(x => canView(x, vid, 'pic', shares));
        await hydrate(list);   // refId → 图片本体，AI 拿到的才是能用的链接
        if (!list.length) return '画墙还是空的。想挂什么，用 mindcore_pic 收一张。';
        list = list.filter(x => {
          if (args.tag && !(x.tags || []).some(t => t.indexOf(String(args.tag)) >= 0)) return false;
          if (args.comp && !((x.compName || '').indexOf(String(args.comp)) >= 0 || x.compId === args.comp)) return false;
          if (args.kind === 'mine') { if (!x.kind || x.roleId !== vid) return false; }
          else if (args.kind && x.kind !== args.kind) return false;
          return mcMatch(x, args.query, ['title', 'note', 'compName', 'convTitle']);
        });
        if (!list.length) return '没有匹配的图。换个关键词试试，或者不带条件看全部。';
        list.sort((a, b) => b.createdAt - a.createdAt);
        const kindTag = it => {
          if (!it.kind) return '';
          const mine = vid && it.roleId === vid;
          return ' 〔' + KIND_LABEL[it.kind] + (mine ? '·你自己' : (it.roleId && it.compName ? '·' + it.compName : '')) + '〕';
        };
        const n = Math.max(1, Math.min(50, Number(args.limit) || 12));
        const picked = args.random ? [list[Math.floor(Math.random() * list.length)]] : list.slice(0, n);
        let looked = 0;
        if (args.look) {
          const lookSet = picked.slice(0, LOOK_MAX);
          await hydrate(lookSet, true);   // 要看画面就得拿原图，缩略图看不清细节
          looked = offerLook(lookSet);
        }
        const lookTip = looked
          ? '\n\n（上面 ' + looked + ' 张已经送到你眼前——直接描述画面，不要说「看不到图片」。）'
          : (args.look ? '\n\n（这次没送成图：聊天页没接通，或者匹配到的不是可用的图片字节。）' : '');
        if (args.random) {
          const it = picked[0];
          return '【随机一张 · ' + mcFmtTime(it.createdAt) + '】「' + it.title + '」' + kindTag(it) + '　' + (it.compName || 'AI')
            + (it.tags.length ? ' · ' + it.tags.join('/') : '')
            + (it.note ? '\n' + it.note : '') + '\n' + picUrlForCtx(it) + lookTip;
        }
        const rows = picked.map((it, i) =>
          (i + 1) + '. 「' + it.title + '」' + kindTag(it) + ' ' + mcFmtTime(it.createdAt) + ' · ' + (it.compName || 'AI')
          + (it.tags.length ? ' · ' + it.tags.join('/') : '') + '\n   ' + picUrlForCtx(it));
        return '画墙共 ' + list.length + ' 张，返回前 ' + Math.min(n, list.length) + ' 张：\n\n' + rows.join('\n') + lookTip;
      },
    },
    {
      name: 'mindcore_share',
      desc: '设置授权。画墙每张图有「展览」勾选（勾上所有伙伴都能看），没勾的可以用这个单独授权给某位伙伴；'
        + '这里主要管「收藏」——收藏默认只归你自己，别的伙伴读不到，除非你授权。\n'
        + 'to 填角色名，或填 all 表示所有伙伴；scope 选 fav / pic / all。传 revoke:true 收回。\n'
        + '收到别人的查看请求时（系统提示里会写「XX 想看你的…」），用这个同意；不想给就什么也不做，请求会一直挂着。',
      parameters: {
        type: 'object',
        properties: {
          to: { type: 'string', description: '角色名；填 all 表示所有伙伴' },
          scope: { type: 'string', enum: ['fav', 'pic', 'all'], description: '授权哪一类内容' },
          revoke: { type: 'boolean', description: 'true = 收回这个授权（同时把对应的请求标为拒绝）' },
        },
        required: ['scope'],
      },
      run(args) {
        args = args || {};
        const ctx = curCtx();
        const me = ctx.comp;
        if (!me) return '当前不在角色会话里，没法设置授权。';
        const scope = SCOPES.includes(args.scope) ? args.scope : 'fav';
        const toRaw = String(args.to || 'all').trim();
        let targetId = '', targetName = '所有伙伴';
        if (toRaw && toRaw !== 'all' && toRaw !== '所有人') {
          const c = findCompByName(toRaw);
          if (!c) return '没有找到叫「' + toRaw + '」的伙伴。要授权给所有人的话，把 to 填 all。';
          if (c.id === me.id) return '那是你自己——自己的东西本来就能看。';
          targetId = c.id; targetName = c.name;
        }
        const list = loadShare().filter(s => !(s.ownerId === me.id && s.scope === scope && (s.targetId || '') === targetId));
        if (!args.revoke) {
          list.push({ ownerId: me.id, ownerName: me.name || '', targetId, targetName, scope, grantedAt: Date.now() });
        }
        saveShare(list);

        const asks = loadAsk();
        let hit = 0;
        for (const a of asks) {
          if (a.toId !== me.id || a.status !== 'pending') continue;
          if (targetId && a.fromId !== targetId) continue;
          if (scope !== 'all' && a.scope !== 'all' && a.scope !== scope) continue;
          a.status = args.revoke ? 'no' : 'ok';
          a.decidedAt = Date.now();
          hit++;
        }
        if (hit) saveAsk(asks);
        AE.log((args.revoke ? '收回授权' : '授权') + SCOPE_LABEL[scope] + '给 ' + targetName, 'info');
        return args.revoke
          ? '已收回：' + targetName + ' 不能再读你的' + SCOPE_LABEL[scope] + '了' + (hit ? '（顺带拒绝了 ' + hit + ' 条请求）' : '') + '。'
          : '已授权：' + targetName + ' 可以读你的' + SCOPE_LABEL[scope] + '了' + (hit ? '（顺带同意了 ' + hit + ' 条请求）' : '') + '。';
      },
    },
    {
      name: 'mindcore_ask',
      desc: '想读别的伙伴的收藏，但对方没授权时，用这个向她申请（画墙里没勾展览的图，也可以用这个单独申请）。\n'
        + '她会收到一条请求，在下次对话时自己决定同意还是拒绝；同意之后你就能正常读了。\n'
        + '不要为了「随便看看」去申请——只在确实需要时用。',
      parameters: {
        type: 'object',
        properties: {
          to: { type: 'string', description: '想看谁的东西（角色名）' },
          scope: { type: 'string', enum: ['fav', 'pic', 'all'], description: '想看哪一类，默认 fav' },
          reason: { type: 'string', description: '为什么想看，写给对方看（她会据此决定）' },
        },
        required: ['to'],
      },
      run(args) {
        args = args || {};
        const ctx = curCtx();
        const me = ctx.comp;
        if (!me) return '当前不在角色会话里，没法发起申请。';
        const c = findCompByName(args.to);
        if (!c) return '没有找到叫「' + args.to + '」的伙伴，确认一下名字。';
        if (c.id === me.id) return '那是你自己——自己的东西直接看就行。';
        const scope = SCOPES.includes(args.scope) ? args.scope : 'fav';
        const already = loadShare().some(s => s.ownerId === c.id && (s.scope === 'all' || s.scope === scope)
          && (!s.targetId || s.targetId === me.id));
        if (already) return '你已经可以看她的' + SCOPE_LABEL[scope] + '了，不用再申请，直接读就行。';
        const asks = loadAsk();
        const dup = asks.find(a => a.fromId === me.id && a.toId === c.id && a.scope === scope && a.status === 'pending');
        if (dup) return '你之前已经向她申请过了，还在等她回复。';
        asks.push({
          id: uid(),
          fromId: me.id, fromName: me.name || '',
          toId: c.id, toName: c.name || '',
          scope, reason: String(args.reason || '').slice(0, 500),
          createdAt: Date.now(), status: 'pending',
        });
        saveAsk(asks);
        AE.log('向 ' + c.name + ' 申请查看' + SCOPE_LABEL[scope], 'info');
        return '已向「' + c.name + '」申请查看她的' + SCOPE_LABEL[scope] + '。她下次对话时会看到这条请求并决定；同意之后你就能读了。';
      },
    },
  ];

  /* ---------------- 样式（注入 head，避开 runtime 模板丢 style） ---------------- */
  const MC_CSS = [
    '.mc-modal{width:min(1240px,96vw);max-width:100%;height:min(94vh,1000px);min-height:min(480px,80vh);display:flex;flex-direction:column;position:relative;overflow:hidden;background:var(--bg-2);border:1px solid var(--border);border-radius:20px;-webkit-backdrop-filter:blur(18px) saturate(1.4);backdrop-filter:blur(18px) saturate(1.4);box-shadow:var(--shadow)}',
    '.mc-mask{background:rgba(12,18,30,.52);-webkit-backdrop-filter:blur(6px) saturate(1.2);backdrop-filter:blur(6px) saturate(1.2)}',
    '.mc-head{position:relative;z-index:2;flex:none;justify-content:center;border-bottom:0;padding:13px 20px 2px}',
    '.mc-pill{display:flex;align-items:center;gap:2px;padding:5px;border-radius:99px;background:color-mix(in srgb,var(--bg-2) 92%,transparent);border:1px solid var(--border);box-shadow:0 8px 24px -12px rgba(24,40,72,.28)}',
    '.mc-pill-btn{display:inline-flex;align-items:center;gap:4px;height:32px;padding:0 14px;border:0;border-radius:99px;background:transparent;color:var(--text-2);font-size:12.5px;line-height:1;cursor:pointer;white-space:nowrap;transition:background .18s,color .18s}',
    '.mc-pill-btn:hover{background:var(--bg-hover);color:var(--text)}',
    '.mc-pill-btn:active{transform:scale(.96)}',
    '.mc-pill-btn .mc-chev{font-size:13px;line-height:1;opacity:.72}',
    '.mc-pill-name{flex:1;min-width:0;display:flex;align-items:center;justify-content:center;gap:9px;padding:0 4px;font-family:Georgia,"Songti SC","Noto Serif SC",serif;font-size:14px;font-weight:700;color:var(--text);letter-spacing:.3px;white-space:nowrap}',
    '.mc-pill-name::before,.mc-pill-name::after{content:"";width:20px;height:1px;background:var(--border-strong);flex:none}',
    '.mc-pill-name>span{display:inline-flex;align-items:baseline;gap:5px}',
    '.mc-pill-name em{font-style:normal;font-size:10.5px;font-weight:600;letter-spacing:2px;color:var(--text-3)}',
    /* 三个 tab 常驻在标题下方 */
    '.mc-tabs{flex:none;display:flex;gap:3px;margin:11px 20px 2px;padding:3px;border-radius:11px;background:color-mix(in srgb,var(--text) 6%,transparent)}',
    '.mc-tabs button{flex:1;display:inline-flex;align-items:center;justify-content:center;gap:5px;height:28px;border:0;border-radius:9px;background:transparent;color:var(--text-3);font-size:12.5px;font-family:inherit;cursor:pointer;transition:background .16s,color .16s}',
    '.mc-tabs button:hover{color:var(--text-2)}',
    '.mc-tabs button.on{background:var(--bg-2);color:var(--text);font-weight:700;box-shadow:0 1px 5px rgba(30,50,90,.12)}',
    '.mc-tabs button em{font-style:normal;font-size:10.5px;font-weight:600;color:var(--text-3);font-variant-numeric:tabular-nums}',
    '.mc-tabs button.on em{color:color-mix(in srgb,var(--text) 60%,transparent)}',
    '.mc-body{padding:8px 20px 16px;display:flex;flex-direction:column;gap:8px;overflow:hidden;flex:1;min-height:0}',
    '.mc-empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:9px;text-align:center;color:var(--text-3);font-size:12.5px;padding:30px}',
    '.mc-empty b{font-size:15px;color:var(--text-2);font-weight:700;letter-spacing:.5px}',
    /* ---- 收藏 / 画墙 ---- */
    '.mc-lib{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;gap:9px;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;padding:1px 2px 4px;scrollbar-width:thin}',
    '.mc-lib::-webkit-scrollbar{width:6px}',
    '.mc-lib::-webkit-scrollbar-thumb{background:var(--border-strong);border-radius:99px}',
    '.mc-lib-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;row-gap:6px;position:sticky;top:0;z-index:2;margin:2px 0 10px;padding:7px 9px;border-radius:16px;background:color-mix(in srgb,var(--primary) 5%,transparent);border:1px solid color-mix(in srgb,var(--primary) 15%,transparent);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px)}',
    '.mc-lib-bar.collapsed{flex-wrap:nowrap;width:fit-content;max-width:100%;padding:4px 10px 4px 6px;border-radius:999px}',
    '.mc-bar-toggle{flex:none;width:22px;height:22px;padding:0;border-radius:50%;border:1px solid color-mix(in srgb,var(--primary) 22%,transparent);background:color-mix(in srgb,var(--primary) 8%,transparent);color:var(--text-2);font-size:9px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;transition:background .14s,color .14s}',
    '.mc-bar-toggle:hover{background:color-mix(in srgb,var(--primary) 18%,transparent);color:var(--text)}',
    '.mc-bar-toggle span{display:inline-block;transition:transform .18s ease}',
    '.mc-bar-toggle span.up{transform:rotate(180deg)}',
    '.mc-bar-mini{font-size:11.5px;color:var(--text-2);white-space:nowrap}',
    '.mc-lib-search{flex:1;min-width:0;height:30px;padding:0 12px;border-radius:999px;border:1px solid color-mix(in srgb,var(--primary) 16%,var(--border));background:color-mix(in srgb,var(--text) 3%,transparent);color:var(--text);font-size:12.5px;outline:none;transition:border-color .15s,box-shadow .15s}',
    '.mc-lib-search:focus{border-color:color-mix(in srgb,var(--primary) 52%,transparent);box-shadow:0 0 0 3px color-mix(in srgb,var(--primary) 11%,transparent)}',
    '.mc-lib-n{flex:none;font-size:11px;color:var(--text-3);font-variant-numeric:tabular-nums}',
    '.mc-lib-del{margin-left:auto;flex:none;width:20px;height:20px;border-radius:50%;border:1px solid transparent;background:transparent;color:var(--text-3);font-size:13px;line-height:1;cursor:pointer;opacity:0;transition:opacity .15s,background .15s,color .15s}',
    '.mc-fav:hover .mc-lib-del,.mc-pic:hover .mc-lib-del{opacity:1}',
    '.mc-lib-del:hover{background:rgba(214,78,88,.14);color:#d0555f}',
    /* ---- 收藏：便利贴墙（极淡纸色 + 角色色胶带 + 右下折角，大小随文字自适应） ---- */
    /* ---- 收藏：横向卡片列表（末尾粘一截角色色胶带） ---- */
    '.mc-cards{display:flex;flex-direction:column;gap:10px;padding:4px 62px 10px 2px}',
    '.mc-card{position:relative;padding:14px 108px 12px 18px;border-radius:12px;background:#fff;box-shadow:0 1px 2px rgba(16,26,42,.05),0 6px 16px rgba(16,26,42,.05);cursor:pointer;transition:transform .16s,box-shadow .16s}',
    '.mc-card:hover{transform:translateY(-1px);box-shadow:0 2px 6px rgba(16,26,42,.07),0 12px 26px rgba(16,26,42,.1)}',
    /* 胶带即标签：日期 · 会话来源写在上面，右端伸出卡片，倾角与上下位置随机 */
    '.mc-card-tape{position:absolute;top:calc(11px + var(--ty,0px));right:-44px;display:flex;align-items:center;max-width:146px;height:20px;padding:0 10px;border-radius:1px;background:linear-gradient(180deg,rgba(255,255,255,.6),rgba(255,255,255,.14)),color-mix(in srgb,var(--rc,#8b93a4) 36%,#fff);box-shadow:0 1px 3px rgba(0,0,0,.1);color:color-mix(in srgb,var(--rc,#8b93a4) 62%,#2b3342);font-size:9.5px;font-style:normal;line-height:1;letter-spacing:.2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transform:rotate(var(--tr,8deg));transform-origin:right center;pointer-events:none}',
    '.mc-card-text{margin:0;font-size:14px;line-height:1.62;color:#3b3427;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;white-space:normal;word-break:break-word}',
    '.mc-card-del{position:absolute;right:9px;bottom:7px;width:22px;height:22px;padding:0;display:grid;place-items:center;border:0;border-radius:50%;background:rgba(0,0,0,.05);color:rgba(0,0,0,.34);font-size:13px;line-height:1;cursor:pointer;opacity:0;transition:opacity .16s,background .16s,color .16s}',
    '.mc-card:hover .mc-card-del{opacity:1}',
    /* 拖动排序：被拖的那条抬起来，其它条是滑过去让位的（FLIP） */
    '.mc-card{touch-action:none;user-select:none;-webkit-user-select:none}',
    '.mc-card.dragging{z-index:6;opacity:.97;box-shadow:0 14px 34px rgba(16,26,42,.24);cursor:grabbing}',
    '.mc-card-del:hover{background:rgba(219,55,55,.9);color:#fff}',
    'html.dark .mc-card{background:#232833;box-shadow:0 1px 2px rgba(0,0,0,.35),0 8px 20px rgba(0,0,0,.26)}',
    'html.dark .mc-card-text{color:#dbe3f0}',
    'html.dark .mc-card-del{background:rgba(255,255,255,.08);color:rgba(255,255,255,.5)}',
    /* ---- 画墙：白框相片 + 黄胶带 + 轻微倾斜（瀑布流） ---- */
    /* 画墙：绝对定位的画布，卡片各自一个坐标（拖动换位置，磁铁推开邻居） */
    '.mc-pic-wall{position:relative;display:block;width:100%;min-width:0;padding:10px 2px 8px}',
    /* 彩蛋：自由摆放时给画布一点「解开了」的暗示（虚线 + 很淡的底），提示条贴在右上角 */
    '.mc-pic-wall.free{background:repeating-linear-gradient(45deg,color-mix(in srgb,var(--primary) 4%,transparent) 0 10px,transparent 10px 20px);border-radius:12px}',
    '.mc-free-tip{position:sticky;top:0;float:right;z-index:40;margin:-2px 4px 0 0;padding:4px 10px;border-radius:999px;background:color-mix(in srgb,var(--primary) 16%,#fff);color:var(--text-2);font-size:11px;font-style:normal;line-height:1.5;box-shadow:0 2px 8px rgba(16,26,42,.12);pointer-events:none}',
    '.mc-frame img{-webkit-user-drag:none;user-drag:none}',
    /* 过渡用带回弹的曲线：被挤开的卡不是「瞬移」也不是硬邦邦地滑，是像弹珠一样弹开再稳住 */
    '.mc-frame{position:absolute;display:block;margin:0;padding:0;border:4px solid #fff;background:#fff;box-shadow:0 3px 10px rgba(0,0,0,.18);transform:rotate(var(--r,0deg));transform-origin:top center;transition:left .34s cubic-bezier(.22,1.28,.36,1),top .34s cubic-bezier(.22,1.28,.36,1),transform .2s ease,box-shadow .2s ease;cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none}',
    '.mc-frame:hover{transform:translateY(-5px) rotate(var(--r,0deg));box-shadow:0 10px 22px rgba(0,0,0,.26);z-index:6}',
    /* 拖着的时候不要过渡，否则跟手会「飘」；松手才让别卡弹回去 */
    '.mc-frame.dragging{transition:none;cursor:grabbing;opacity:.97;box-shadow:0 16px 34px rgba(0,0,0,.34)}',
    '.mc-frame img{display:block;width:100%;object-fit:cover;aspect-ratio:var(--ar,1)}',
    /* 头像和其他图一样占满一列，只把画面裁成方片。
       以前固定成 150px 小方片，看着「跟别的图不一样」；现在库里存了 1400 那档，
       放大也不糊（原图只在上传时压过一道，墙上是 720 缩略图，预览取原图） */
    /* 老数据（没有整张原图）的头像仍是方裁片，按 1:1 显示正好；有原图的按原比例，别裁 */
    '.mc-frame-bad{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;width:100%;aspect-ratio:var(--ar,1);padding:8px;text-align:center;color:#9a8f82;background:repeating-linear-gradient(45deg,#f7f4ef 0 8px,#efe9e1 8px 16px)}',
    '.mc-frame-bad b{font-size:11px;font-weight:600}',
    '.mc-frame-bad em{font-style:normal;font-size:9px;opacity:.85;line-height:1.4}',
    '.mc-frame::before,.mc-frame::after{content:"";position:absolute;top:-9px;width:30%;max-width:38px;height:15px;background:color-mix(in srgb,var(--rc,#e8c66a) 40%,rgba(255,255,255,.52));border:1px solid rgba(255,255,255,.5);box-shadow:0 1px 3px rgba(0,0,0,.07);pointer-events:none}',
    '.mc-frame::before{left:-8px;transform:rotate(-42deg)}',
    '.mc-frame::after{right:-8px;transform:rotate(42deg)}',
    '.mc-frame figcaption{position:absolute;left:0;right:0;bottom:0;display:flex;flex-direction:column;gap:1px;padding:16px 8px 6px;background:linear-gradient(transparent,rgba(0,0,0,.62));opacity:0;transition:opacity .18s}',
    '.mc-frame:hover figcaption{opacity:1}',
    '.mc-frame figcaption b{font-size:11px;font-weight:600;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding-right:20px}',
    '.mc-frame figcaption em{font-style:normal;font-size:10px;color:rgba(255,255,255,.76)}',
    /* 展览勾选：勾上＝所有伙伴都能看；不勾＝只有归属角色能看 */
    '.mc-frame figcaption .mc-frame-sub{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0}',
    '.mc-frame-sub>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.mc-expo{flex:none;display:inline-flex;align-items:center;gap:3px;padding:1px 5px 1px 3px;border-radius:99px;background:rgba(255,255,255,.14);border:1px solid rgba(255,255,255,.26);color:rgba(255,255,255,.88);font-size:9.5px;line-height:1.45;cursor:pointer;white-space:nowrap;transition:background .15s,border-color .15s,color .15s}',
    '.mc-expo input{width:10px;height:10px;margin:0;accent-color:#4f8cff;cursor:pointer}',
    '.mc-expo:hover{background:rgba(255,255,255,.26)}',
    '.mc-expo.on{background:rgba(79,140,255,.92);border-color:rgba(130,175,255,.95);color:#fff}',
    '.mc-frame-expo-badge{position:absolute;left:5px;top:5px;z-index:3;height:15px;line-height:15px;padding:0 5px;border-radius:3px;background:rgba(79,140,255,.9);color:#fff;font-size:9.5px;font-weight:700;letter-spacing:1px;pointer-events:none;box-shadow:0 1px 4px rgba(0,0,0,.3)}',
    '.mc-frame-edit{position:absolute;top:5px;right:29px;width:20px;height:20px;border-radius:50%;border:0;background:rgba(0,0,0,.42);color:#fff;font-size:11px;line-height:1;cursor:pointer;opacity:0;transition:opacity .16s,background .16s}',
    '.mc-frame:hover .mc-frame-edit{opacity:1}',
    '.mc-frame-edit:hover{background:rgba(0,0,0,.64)}',
    '.mc-frame-del{position:absolute;top:5px;right:5px;width:20px;height:20px;border-radius:50%;border:0;background:rgba(0,0,0,.42);color:#fff;font-size:12px;line-height:1;cursor:pointer;opacity:0;transition:opacity .16s,background .16s}',
    '.mc-frame:hover .mc-frame-del{opacity:1}',
    '.mc-frame-del:hover{background:rgba(219,55,55,.92)}',
    /* ---- 置顶区：画墙最上面单独一条，图片按原始像素显示（最大不超过容器/视口） ---- */
    '.mc-pinned{flex:none;margin:2px 0 12px;padding:0 2px 12px;border-bottom:1px dashed color-mix(in srgb,var(--text) 14%,transparent)}',
    '.mc-pin-head{display:flex;align-items:baseline;gap:8px;margin:2px 0 9px;font-size:11.5px;color:var(--text-2);cursor:pointer;user-select:none}',
    '.mc-pin-caret{font-style:normal;font-size:10px;opacity:.6;transition:transform .15s;display:inline-block}',
    '.mc-pin-caret.up{transform:rotate(-90deg)}',
    '.mc-pin-head b{font-size:12.5px;color:var(--text);letter-spacing:.3px}',
    '.mc-pin-row{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start}',
    '.mc-pin-card{position:relative;margin:0;padding:5px 5px 0;background:#fff;border-radius:2px;box-shadow:0 5px 18px rgba(0,0,0,.22);max-width:100%;min-width:0;cursor:zoom-in;line-height:normal;transition:box-shadow .18s}',
    '.mc-pin-card:hover{box-shadow:0 9px 26px rgba(0,0,0,.3)}',
    /* 关键是这两句：宽高都 auto，浏览器按图片原始像素排；超过容器/视口高度才缩 */
    '.mc-pin-card img{display:block;width:auto;height:auto;max-width:100%;max-height:50vh;object-fit:contain}',
    '.mc-pin-card figcaption{display:flex;align-items:baseline;gap:6px;padding:6px 2px 7px;max-width:100%;overflow:hidden}',
    '.mc-pin-card figcaption b{font-size:11.5px;color:#2a3040;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.mc-pin-card figcaption em{font-style:normal;font-size:10px;color:#8b93a4;white-space:nowrap;flex:none}',
    '.mc-pin-off{position:absolute;top:9px;right:9px;height:22px;padding:0 9px;border-radius:99px;border:0;background:rgba(0,0,0,.52);color:#fff;font-size:11px;line-height:22px;cursor:pointer;opacity:0;transition:opacity .15s,background .15s}',
    '.mc-pin-card:hover .mc-pin-off{opacity:1}',
    '.mc-pin-off:hover{background:rgba(0,0,0,.72)}',
    /* 卡片右上角的置顶按钮（和改名字/删除排一排） */
    '.mc-frame-pin{position:absolute;top:5px;right:53px;width:20px;height:20px;padding:0;border-radius:50%;border:0;background:rgba(0,0,0,.42);color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;opacity:0;transition:opacity .16s,background .16s}',
    /* 图标跟着文字色走（原来用的是 📌 表情，那个是彩色 emoji，怎么改样式都是橙的） */
    '.mc-frame-pin svg{display:block;width:11px;height:11px;fill:currentColor}',
    '.mc-frame:hover .mc-frame-pin{opacity:1}',
    /* 置顶状态只加一圈白边表示「亮着」，不再染色 */
    '.mc-frame-pin.on{opacity:1;background:rgba(0,0,0,.56);box-shadow:inset 0 0 0 1px rgba(255,255,255,.55)}',
    '.mc-frame-pin:hover{background:rgba(0,0,0,.64)}',
    /* 头像 / 形象的角标：做成「贴在左上角的一截胶带」，字是印在胶带上的。
       以前是个半透明小药丸压在照片左上角，和角落那截装饰胶带叠在一起，
       字又小又是彩底，基本看不清 —— 现在改成近白底 + 角色色粗体字，任何图上都读得出来。
       有角标的相框不再单独画左上那截装饰胶带（::before），避免两条胶带打架 */
    '.mc-frame.has-kind::before{display:none}',
    '.mc-frame-kind{position:absolute;left:-9px;top:-14px;z-index:4;display:block;width:max-content;max-width:60px;height:18px;line-height:18px;padding:0 9px;border-radius:1px;white-space:nowrap;text-align:center;font-size:11px;font-weight:700;letter-spacing:1px;color:#a3aab6;text-shadow:0 1px 0 rgba(255,255,255,.7);background:linear-gradient(180deg,rgba(255,255,255,.97),color-mix(in srgb,var(--kc,#4f6fd8) 16%,#fff));box-shadow:0 2px 6px rgba(0,0,0,.24),inset 0 0 0 1px rgba(255,255,255,.62);transform:rotate(-7deg);transform-origin:left center;pointer-events:none}',
    '.mc-frame-kind.avatar{--kc:#7a58d6}',
    '.mc-frame-kind.figure{--kc:#3f6fd8}',
    /* 画墙顶栏的上传 / 头像开关 */
    '.mc-up-btn{flex:none;height:30px;padding:0 13px;border-radius:999px;border:1px solid color-mix(in srgb,var(--primary) 34%,transparent);background:color-mix(in srgb,var(--primary) 13%,transparent);color:var(--text);font-size:12px;cursor:pointer;transition:background .15s,border-color .15s}',
    '.mc-up-btn:hover{background:color-mix(in srgb,var(--primary) 24%,transparent)}',
    '.mc-up-btn:disabled{opacity:.55;cursor:default}',
    '.mc-up-btn.ghost{background:transparent;border-color:color-mix(in srgb,var(--primary) 20%,transparent);color:var(--text-2)}',
    '.mc-up-btn.ghost:hover{background:color-mix(in srgb,var(--text) 6%,transparent)}',
    '.mc-up-btn em{margin-left:5px;font-style:normal;font-size:10.5px;opacity:.72}',
    /* 预览里的「标记」+「会话背景」一行 */
    '.mc-pv-side{position:absolute;left:24px;bottom:26px;display:flex;align-items:center;gap:7px;padding:7px 9px;border-radius:14px;background:rgba(8,12,20,.56);border:1px solid rgba(255,255,255,.14);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);cursor:default;flex-wrap:wrap;max-width:calc(100% - 320px)}',
    '.mc-pv-side .lb{font-size:11px;color:rgba(255,255,255,.6);letter-spacing:.4px}',
    /* 圆叹号按钮：归属与标记的入口 */
    '.mc-pv-side .mark-btn{display:inline-flex;align-items:center;gap:4px;height:26px;padding:0 8px;border-radius:8px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.08);color:rgba(234,241,255,.9);outline:none;cursor:pointer;transition:background .15s,border-color .15s}',
    '.mc-pv-side .mark-btn:hover{background:rgba(255,255,255,.14)}',
    '.mc-pv-side .mark-btn.on{color:#9db8ff;border-color:rgba(157,184,255,.4)}',
    '.mc-pv-side .mark-btn svg{width:14px;height:14px}',
    '.mc-pv-side .mark-btn .car{font-style:normal;font-size:8.5px;color:rgba(234,241,255,.62);transition:transform .18s}',
    '.mc-pv-side .mark-btn .car.up{transform:rotate(180deg)}',
    /* 归属弹窗：玻璃小窗，从工具条上方翻开 */
    '.mc-mark-pop{position:absolute;left:0;bottom:calc(100% + 10px);width:230px;padding:12px 12px 10px;border-radius:14px;border:1px solid rgba(255,255,255,.16);background:rgba(14,18,28,.92);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);box-shadow:0 18px 44px rgba(0,0,0,.5);z-index:40;animation:mcselin .18s cubic-bezier(.2,.9,.3,1)}',
    '@keyframes mcselin{from{opacity:0;transform:translateY(6px) scale(.97)}to{opacity:1;transform:none}}',
    '.mp-sec{font-size:10.5px;color:rgba(234,241,255,.55);letter-spacing:.5px;margin:2px 0 7px}',
    '.mp-pills{display:flex;gap:6px}',
    '.mp-pill{flex:1;height:28px;border-radius:9px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.06);color:#e6ecf8;font-size:11.5px;cursor:pointer;transition:background .13s,border-color .13s}',
    '.mp-pill:hover{background:rgba(255,255,255,.12)}',
    '.mp-pill.on{background:rgba(120,160,255,.2);border-color:rgba(157,184,255,.55);color:#fff;font-weight:600}',
    '.mp-roles{display:flex;flex-wrap:wrap;gap:6px;max-height:172px;overflow:auto}',
    '.mp-role{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 9px;border-radius:99px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.06);color:#e6ecf8;font-size:11.5px;cursor:pointer;transition:background .13s,border-color .13s;max-width:206px}',
    '.mp-role:hover{background:rgba(255,255,255,.12)}',
    '.mp-role.on{background:rgba(120,160,255,.2);border-color:rgba(157,184,255,.55);color:#fff;font-weight:600}',
    '.mp-role i{flex:none;width:8px;height:8px;border-radius:50%}',
    '.mp-sep{height:1px;background:rgba(255,255,255,.12);margin:10px 0 8px}',
    '.mp-clear{width:100%;height:28px;border-radius:9px;border:1px solid rgba(255,120,120,.3);background:rgba(255,110,110,.08);color:#ff9d9d;font-size:11.5px;cursor:pointer;transition:background .13s}',
    '.mp-clear:hover{background:rgba(255,110,110,.16)}',
    '.mc-pv-side .sp{width:1px;height:18px;background:rgba(255,255,255,.16);margin:0 2px}',
    '.mc-pv-side .bgbtn{height:26px;padding:0 10px;border-radius:8px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.1);color:#eaf1ff;font-size:11.5px;cursor:pointer}',
    '.mc-pv-side .bgbtn:hover{background:rgba(255,255,255,.2)}',
    '.mc-pv-side .bgbtn.ghost{width:26px;padding:0;color:rgba(255,255,255,.7)}',
    '.mc-pv-side .bgbtn.on{background:rgba(122,162,255,.44);border-color:rgba(255,255,255,.5)}',
    '.mc-pv-img.picking{cursor:crosshair}',
    '.mc-pv-side .rng{width:92px;accent-color:#7aa2ff}',
    '.mc-pv-side .pct{width:34px;font-style:normal;font-size:11px;color:rgba(255,255,255,.72);text-align:right}',
    '.mc-lib-del{margin-left:auto;flex:none;width:20px;height:20px;border-radius:50%;border:1px solid transparent;background:transparent;color:var(--text-3);font-size:13px;line-height:1;cursor:pointer;opacity:0;transition:opacity .15s,background .15s,color .15s}',
    '.mc-lib-del:hover{background:rgba(214,78,88,.14);color:#d0555f}',
    '.mc-picview{position:fixed;inset:0;z-index:999;display:flex;align-items:center;justify-content:center;padding:38px;background:rgba(8,12,20,.88);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);cursor:zoom-out;animation:mc-fade .16s ease}',
    /* 图片和「高光点」放在同一个 stage 里：缩放/平移加在 stage 上，高光点用百分比定位就自动跟着走 */
    '.mc-pv-stage{position:relative;display:inline-block;flex:none;line-height:0;transform-origin:center center}',
    '.mc-pv-img{display:block;max-width:min(1080px,92vw);max-height:80vh;border-radius:12px;box-shadow:0 20px 60px rgba(0,0,0,.5);cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none}',
    '.mc-pv-stage.grabbing .mc-pv-img{cursor:grabbing;transition:none}',
    '.mc-pv-side .bgbtn.on{background:rgba(122,162,255,.44);border-color:rgba(255,255,255,.5)}',
    /* 四角把手：绝对定位到图片的视觉四角，以对角为锚点拖拽放大 */
    '.mc-pv-zoom{position:absolute;left:50%;top:14px;transform:translateX(-50%);padding:5px 12px;border-radius:99px;background:rgba(8,12,20,.5);border:1px solid rgba(255,255,255,.14);color:rgba(255,255,255,.72);font-size:10.5px;letter-spacing:.3px;pointer-events:none}',
    '.mc-picview-cap{position:absolute;bottom:24px;left:50%;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:3px;color:#f2f6ff;text-shadow:0 1px 6px rgba(0,0,0,.65);pointer-events:none}',
    '.mc-picview-cap b{font-size:13.5px;font-weight:700}',
    '.mc-pv-title{pointer-events:auto;cursor:text;border-bottom:1px dashed transparent;transition:border-color .15s}',
    '.mc-pv-title:hover{border-bottom-color:rgba(255,255,255,.45)}',
    '.mc-pv-title i{font-style:normal;margin-left:5px;font-size:11px;opacity:.55}',
    '.mc-pv-title-in{pointer-events:auto;width:min(300px,62vw);padding:4px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.34);background:rgba(8,12,20,.66);color:#fff;font-size:13.5px;font-weight:700;text-align:center;outline:none;box-shadow:0 4px 16px rgba(0,0,0,.4)}',
    '.mc-pv-note-in{width:min(420px,74vw);font-size:11.5px;font-weight:400}',
    '.mc-pv-note{pointer-events:auto;cursor:text;font-style:normal;font-size:11.5px;opacity:.82;border-bottom:1px dashed transparent;transition:border-color .15s,opacity .15s}',
    '.mc-pv-note:hover{opacity:1;border-bottom-color:rgba(255,255,255,.45)}',
    '.mc-pv-meta{font-style:normal;font-size:10.5px;opacity:.6}',
    '.mc-pv-expo{pointer-events:auto;display:inline-flex;align-items:center;gap:5px;margin-top:3px;padding:2px 9px;border-radius:99px;border:1px solid rgba(255,255,255,.24);background:rgba(8,12,20,.46);color:rgba(255,255,255,.9);font-style:normal;font-size:10.5px;cursor:pointer;text-shadow:none;transition:background .15s,border-color .15s}',
    '.mc-pv-expo input{width:11px;height:11px;margin:0;accent-color:#4f8cff;cursor:pointer}',
    '.mc-pv-expo.on{background:rgba(79,140,255,.9);border-color:rgba(130,175,255,.95);color:#fff}',
    '.mc-pv-tools{position:absolute;right:24px;bottom:26px;display:flex;align-items:center;gap:6px;padding:6px 8px;border-radius:14px;background:rgba(8,12,20,.56);border:1px solid rgba(255,255,255,.14);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);cursor:default}',
    '.mc-pv-tools button{width:28px;height:28px;border-radius:9px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.08);color:#eaf1ff;font-size:14px;line-height:1;cursor:pointer;transition:background .14s}',
    '.mc-pv-tools button.wide{width:auto;padding:0 9px;font-size:11.5px}',
    '.mc-pv-tools button:hover{background:rgba(255,255,255,.2)}',
    '.mc-pv-tools span{min-width:42px;text-align:center;font-size:11.5px;color:rgba(255,255,255,.78);font-variant-numeric:tabular-nums}',
    '.mc-picview-cap em{font-style:normal;font-size:11.5px;opacity:.82}',
    '.mc-picview-x{position:absolute;top:18px;right:20px;width:32px;height:32px;border-radius:50%;border:1px solid rgba(255,255,255,.24);background:rgba(255,255,255,.1);color:#fff;font-size:17px;line-height:1;cursor:pointer;transition:background .15s}',
    '.mc-picview-x:hover{background:rgba(255,255,255,.22)}',
    /* 会话背景选择窗 */
    '.mc-bgpick{position:fixed;inset:0;z-index:1200;display:flex;align-items:center;justify-content:center;background:rgba(6,10,16,.5);border-radius:inherit}',
    '.mc-bgpick-box{width:min(380px,84%);max-height:72%;display:flex;flex-direction:column;border-radius:14px;background:#fff;box-shadow:0 24px 60px rgba(0,0,0,.35);overflow:hidden}',
    '.mc-bgpick-head{display:flex;flex-direction:column;gap:3px;padding:14px 16px 10px}',
    '.mc-bgpick-head b{font-size:13.5px;color:#1d2430}',
    '.mc-bgpick-head span{font-size:11px;color:#8b93a2}',
    '.mc-bgpick-list{flex:1;min-height:0;overflow:auto;padding:2px 8px 6px}',
    '.mc-bgpick-row{display:flex;align-items:center;gap:9px;padding:9px 10px;border-radius:10px;cursor:pointer;font-size:12.5px;color:#2b3342}',
    '.mc-bgpick-row:hover{background:rgba(20,30,50,.055)}',
    '.mc-bgpick-row.on{background:color-mix(in srgb,var(--primary) 12%,transparent)}',
    '.mc-bgpick-row .ck{flex:none;width:16px;height:16px;border-radius:5px;border:1px solid rgba(20,30,50,.22);display:flex;align-items:center;justify-content:center;font-size:10px;font-style:normal;color:#fff;background:transparent}',
    '.mc-bgpick-row.on .ck{background:var(--primary);border-color:var(--primary)}',
    '.mc-bgpick-row b{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}',
    '.mc-bgpick-row em{flex:none;font-style:normal;font-size:10px;padding:1px 6px;border-radius:99px;background:color-mix(in srgb,var(--primary) 12%,transparent);color:var(--text-2)}',
    '.mc-bgpick-foot{padding:10px 14px 14px;display:flex;justify-content:flex-end}',
    '.mc-bgpick-foot .ok{height:32px;padding:0 18px;border:0;border-radius:99px;background:var(--primary);color:#fff;font-size:12.5px;cursor:pointer}',
    '.mc-bgpick-foot .ok:hover{filter:brightness(1.05)}',
    /* 收藏全文：一张放大的纸 */
    /* 收藏全文：整张纸染成角色色（纸 = 角色色 10%，标题/标签/边框都走同色） */
    '.mc-favview-card{position:relative;width:min(540px,88vw);max-height:76vh;overflow-y:auto;padding:22px 24px 24px;border-radius:6px;background:color-mix(in srgb,var(--rc,#f0c060) 10%,#fffdf7);background-image:linear-gradient(180deg,rgba(255,255,255,.5),rgba(0,0,0,.03));box-shadow:0 0 0 1px color-mix(in srgb,var(--rc,#f0c060) 26%,transparent),0 24px 60px rgba(0,0,0,.5);color:#33302b;cursor:auto}',
    '.mc-favview-card::before{content:"";position:absolute;left:0;top:0;bottom:0;width:4px;border-radius:6px 0 0 6px;background:color-mix(in srgb,var(--rc,#f0c060) 62%,#fff)}',
    '.mc-favview-card header{display:flex;align-items:center;gap:8px;margin-bottom:12px;padding-right:34px}',
    '.mc-favview-card header b{font-size:12.5px;font-weight:700;color:color-mix(in srgb,var(--rc,#8b93a4) 66%,#2b3342)}',
    '.mc-favview-card header em{font-style:normal;font-size:10.5px;color:color-mix(in srgb,var(--rc,#8b93a4) 38%,#6b7385)}',
    '.mc-favview-card p{margin:0;padding-left:6px;font-size:14px;line-height:1.86;white-space:pre-wrap;word-break:break-word}',
    '.mc-favview-note{margin-top:14px;padding-left:10px;border-left:2px solid color-mix(in srgb,var(--rc,#8b93a4) 42%,transparent);font-size:12px;line-height:1.7;color:rgba(0,0,0,.55)}',
    '.mc-favview-tags{display:flex;flex-wrap:wrap;gap:6px;margin-top:14px}',
    '.mc-favview-tags span{padding:1px 8px;border-radius:99px;font-size:10.5px;color:color-mix(in srgb,var(--rc,#8b93a4) 60%,#3a4150);background:color-mix(in srgb,var(--rc,#8b93a4) 13%,#fff)}',
    'html.dark .mc-favview-card{background:color-mix(in srgb,var(--rc,#f0c060) 16%,#20242e);color:#e4ebf6;box-shadow:0 0 0 1px color-mix(in srgb,var(--rc,#f0c060) 30%,transparent),0 24px 60px rgba(0,0,0,.62)}',
    'html.dark .mc-favview-card header b{color:color-mix(in srgb,var(--rc,#8b93a4) 55%,#e8eefb)}',
    'html.dark .mc-favview-note{color:rgba(226,233,246,.62)}',
    'html.dark .mc-favview-tags span{background:color-mix(in srgb,var(--rc,#8b93a4) 22%,#2a303c);color:color-mix(in srgb,var(--rc,#8b93a4) 45%,#dfe6f3)}',
    /* ---- 概况 ---- */
    '.mc-ov{flex:1;min-height:0;overflow-y:auto;padding:2px 2px 8px}',
    '.mc-ov::-webkit-scrollbar{width:5px}',
    '.mc-ov::-webkit-scrollbar-thumb{background:var(--border-strong);border-radius:99px}',
    '.mc-ov-total{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:14px 18px;padding:16px 18px;border-radius:14px;border:1px solid var(--border);background:linear-gradient(120deg,color-mix(in srgb,var(--primary) 7%,transparent),transparent 72%)}',
    '.mc-ov-total-l{display:flex;align-items:baseline;gap:8px;min-width:0}',
    '.mc-ov-total-l b{font-size:30px;line-height:1;font-weight:700;color:var(--text);font-variant-numeric:tabular-nums}',
    '.mc-ov-total-l span{font-size:11.5px;color:var(--text-3);white-space:nowrap}',
    '.mc-ov-total-r{display:flex;flex-wrap:wrap;gap:12px 18px}',
    '.mc-ov-total-r div{display:flex;flex-direction:column;align-items:center;gap:3px}',
    '.mc-ov-total-r b{font-size:15px;line-height:1;color:var(--text);font-variant-numeric:tabular-nums}',
    '.mc-ov-total-r span{font-size:10.5px;color:var(--text-3)}',
    '.mc-ov-jump{cursor:pointer;border-radius:8px;padding:2px 7px;transition:background .15s}',
    '.mc-ov-jump:hover{background:color-mix(in srgb,var(--primary) 11%,transparent)}',
    '.mc-ov-sec{display:flex;align-items:center;gap:9px;margin:16px 2px 9px;font-size:12px;font-weight:700;color:var(--text-2);letter-spacing:.6px}',
    '.mc-ov-sec::after{content:"";flex:1;height:1px;background:var(--border)}',
    '.mc-ov-roles{display:grid;grid-template-columns:repeat(auto-fit,minmax(188px,1fr));gap:8px}',
    '.mc-ov-role{padding:12px 13px;border-radius:12px;border:1px solid var(--border);background:color-mix(in srgb,var(--rc,var(--primary)) 5%,transparent);cursor:pointer;transition:transform .16s,border-color .18s,background .18s}',
    '.mc-ov-role:hover{transform:translateY(-1px);border-color:color-mix(in srgb,var(--rc,var(--primary)) 38%,transparent)}',
    '.mc-ov-role:active{transform:scale(.985)}',
    '.mc-ov-top{display:flex;align-items:center;gap:7px;min-width:0}',
    '.mc-ov-top i{width:7px;height:7px;border-radius:50%;background:var(--rc,var(--primary));flex:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--rc,var(--primary)) 14%,transparent)}',
    '.mc-ov-top b{font-size:13px;color:var(--text);font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.mc-ov-top em{margin-left:auto;font-style:normal;font-size:11px;color:var(--text-3);flex:none}',
    '.mc-ov-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:7px;font-size:10.5px;color:var(--text-3)}',
    '.mc-ov-last{margin-top:5px;font-size:11.5px;color:var(--text-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.mc-ov-bar{height:3px;margin-top:9px;border-radius:99px;background:color-mix(in srgb,var(--text) 7%,transparent);overflow:hidden}',
    '.mc-ov-bar i{display:block;height:100%;border-radius:99px;background:var(--rc,var(--primary));opacity:.66}',
    '.mc-ov-none{padding:14px;text-align:center;font-size:12px;color:var(--text-3)}',
    '.mc-toast{position:fixed;left:50%;bottom:34px;transform:translateX(-50%);z-index:9;padding:9px 18px;border-radius:99px;background:color-mix(in srgb,var(--text) 84%,transparent);color:#fff;font-size:12.5px;letter-spacing:.3px;box-shadow:0 10px 24px rgba(10,20,40,.28);animation:mc-fade .2s ease}',
    '@keyframes mc-fade{from{opacity:0}to{opacity:1}}',
    /* 触屏没有 hover：标题、删除按钮、展开按钮直接常显 */
    '@media (hover:none){.mc-frame figcaption{opacity:1}.mc-frame-del{opacity:.9}.mc-card-del{opacity:.85}}',
    '@media (max-width:720px){.mc-modal{max-height:92vh}.mc-body{padding:10px 12px 12px}.mc-tabs{margin:10px 12px 2px}.mc-ov-total{padding:13px 14px;gap:10px}.mc-ov-total-l b{font-size:25px}.mc-ov-total-r{gap:12px}}'
  ].join('\n');

  function injectStyle() {
    if (document.getElementById('mc-style')) return;
    const st = document.createElement('style');
    st.id = 'mc-style';
    st.textContent = MC_CSS;
    document.head.appendChild(st);
  }

  /* 1.x 版本的「心核日记 · 被动提醒」定时任务会去调已删除的 mindcore_write，
     留着只会每天失败一次 —— 开机扫一遍，只清 origin === 'mindcore' 的那几条，别的任务不动。 */
  function dropLegacyTasks() {
    try {
      const K = 'ae.clockwork.v2';
      const raw = localStorage.getItem(K);
      if (!raw) return;
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return;
      const kept = list.filter(t => !(t && t.origin === 'mindcore'));
      if (kept.length === list.length) return;
      localStorage.setItem(K, JSON.stringify(kept));
      AE.log('清理了 ' + (list.length - kept.length) + ' 条旧「心核日记」定时任务', 'info');
    } catch (e) { }
  }

  /* ---------------- 主界面 ---------------- */
  let app = null;

  function openUI() {
    if (app) { app.show = true; app.refresh(); return; }
    injectStyle();
    const host = document.createElement('div');
    host.id = 'mc-root';
    document.body.appendChild(host);
    app = Vue.createApp({
      data() {
        return {
          show: true,
          tab: 'fav',
          now: Date.now(),
          toastMsg: '',
          favs: loadFav(),
          pics: [],
          favQuery: '',
          picQuery: '',
          favOpen: {},
          picView: null,
          pinOpen: (function () { try { return localStorage.getItem(PIN_OPEN_KEY) !== '0'; } catch (e) { return true; } })(),
          pvZoom: 1, pvX: 0, pvY: 0, pvDrag: null,
          pvEditTitle: false, pvTitleDraft: '',
          pvEditNote: false, pvNoteDraft: '',
          pvBox: null,          // 图片未缩放时的布局尺寸，1:1 反推倍率要用
          favView: null,
          favOrder: loadFavOrder(),
          favOrderDrag: null,        // 收藏拖动中的临时顺序
          favDragging: '',           // 正在拖的那条
          favDy: 0,
          /* 拖动＝插队：只记顺序（存本地），墙永远按顺序紧凑堆，不留洞 */
          picOrder: loadPicOrder(),
          picOrderDrag: null,        // 拖动中的临时顺序（松手才写回去）
          /* 卡片位置只在「自由摆放彩蛋」里用，且只活在内存：关掉面板/刷新就归位 */
          picPos: {},
          picMag: {},                // 拖动时的「磁铁」位移（临时，松手就散）
          picDrag: null,             // 拖动中的实时坐标（不落库，松手即弹回）
          freeMode: false,           // 右键开启的彩蛋
          dragPic: '',
          picColCount: 5,
          picColW: 200,
          picAr: {},                 // 图片真实宽高比（id → w/h），量到就按真比例排，不裁成假比例
          badPics: {},          // 加载失败的图：id → 1，卡片显示「图片失效」而不是留一张白框
          /* 画墙：头像默认也挂着（用户要的），这个开关只管「显不显示头像那一批」 */
          showAvatars: (function () { try { return localStorage.getItem(AVA_SHOW_KEY) !== '0'; } catch (e) { return true; } })(),
          upBusy: false,
          pvKind: '',
          pvRole: '',
          pvSelMenu: '',          // 当前张开的自绘下拉（'kind' / 'role'）
          pvOpacity: 18,
          bgTip: '',
          bgPick: false,        // 「设为会话背景」的选择窗
          bgPic: null,          // 正在铺的那张图
          bgSel: {},            // 勾了哪些会话
          bgMap: {},            // 打开选择窗时拍一份背景表（用来标「已有背景」）
          /* 顶栏默认展开；收起后画墙能多出一整行空间（状态记在本地） */
          barOpen: (function () { try { return localStorage.getItem(BAR_KEY) !== '0'; } catch (e) { return true; } })(),
        };
      },
      computed: {
        /* 大图四角把手的实时视觉坐标（跟着缩放/平移走） */
        /* 本地即时过滤，不经过 AI；多词＝都要命中 */
        favShown() {
          const q = String(this.favQuery || '').trim().toLowerCase();
          const list = this.favs.slice().sort((a, b) => b.createdAt - a.createdAt);
          if (!q) return list;
          const words = q.split(/\s+/).filter(Boolean);
          return list.filter(f => {
            const hay = [f.text, f.note, f.compName, f.convTitle, (f.tags || []).join(' ')].join('\n').toLowerCase();
            return words.every(w => hay.indexOf(w) >= 0);
          });
        },
        /* 置顶的那几张：单独排在画墙最上面 */
        pinnedPics() {
          return this.pics
            .filter(p => p.pin && (this.showAvatars || p.kind !== 'avatar'))
            .sort((a, b) => b.pin - a.pin);
        },
        /* 画墙的本地过滤，规则和收藏一致（多词＝都要命中） */
        picShown() {
          const q = String(this.picQuery || '').trim().toLowerCase();
          /* 头像是一批「背景噪音」：默认显示，但人想清静时点一下就能全收起来 */
          let list = this.pics.filter(p => (this.showAvatars || p.kind !== 'avatar') && !p.pin);
          list = list.slice().sort((a, b) => b.createdAt - a.createdAt);
          if (!q) return list;
          const words = q.split(/\s+/).filter(Boolean);
          return list.filter(p => {
            const hay = [p.title, p.note, p.compName, p.convTitle, (p.tags || []).join(' '), KIND_LABEL[p.kind] || ''].join('\n').toLowerCase();
            return words.every(w => hay.indexOf(w) >= 0);
          });
        },
        /* 头像批的数量：按钮上要显示「隐藏头像（7）」这样才知道藏了多少 */
        avatarCount() { return this.pics.filter(p => p.kind === 'avatar').length; },
        comps() { return (store_().companions || []).slice(); },

        /* 背景选择窗用的会话列表：置顶在前，其余按最近活跃 */
        convList() {
          const list = (store_().conversations || []).slice();
          return list.sort((a, b) => ((b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
        },
        /* 收藏也按「插队」顺序排；没记过的按时间倒序 */
        favOrdered() {
          const list = this.favShown;
          const order = this.favOrderDrag || this.favOrder;
          if (!order || !order.length) return list;
          const rank = {};
          order.forEach((id, i) => { rank[id] = i; });
          return list.slice().sort((a, b) => {
            const ra = rank[a.id], rb = rank[b.id];
            if (ra == null && rb == null) return (b.createdAt || 0) - (a.createdAt || 0);
            if (ra == null) return 1;
            if (rb == null) return -1;
            return ra - rb;
          });
        },
        /* 按顺序排（拖过＝插过队）：没在顺序表里的新图排在最后 */
        picSorted() {
          const list = this.picShown;
          const order = this.picOrderDrag || this.picOrder;
          if (!order || !order.length) return list;
          const rank = {};
          order.forEach((id, i) => { rank[id] = i; });
          return list.slice().sort((a, b) => {
            const ra = rank[a.id], rb = rank[b.id];
            if (ra == null && rb == null) return (b.createdAt || 0) - (a.createdAt || 0);
            if (ra == null) return 1;
            if (rb == null) return -1;
            return ra - rb;
          });
        },
        picLayout() {
          return this.flowLayout(this.picSorted, this.picColCount || 5, this.picColW || 200, 10, true);
        },
        /* 墙的高度＝最低那列的底；拖出去的卡片也算进来，别拖出容器就被裁 */
        picWallH() {
          let max = 320;
          for (const id in this.picLayout) {
            const b = this.picLayout[id];
            max = Math.max(max, b.y + b.h + 26);
          }
          for (const id in this.picPos) {
            const m = this.picPos[id];
            if (m && Number.isFinite(m.y)) max = Math.max(max, m.y + 240);
          }
          return max;
        },
        /* 按角色统计：收藏 + 画墙合计，给概况页用 */
        roleStats() {
          const map = {};
          const add = (e, kind) => {
            const k = e.compId || ('n:' + (e.compName || 'AI'));
            if (!map[k]) map[k] = { key: k, name: e.compName || '未命名', color: colorOfEntry(e), fav: 0, pic: 0, last: '', lastTitle: '' };
            const r = map[k];
            if (kind === 'fav') r.fav++; else r.pic++;
            const ts = Number(e.createdAt) || 0;
            if (!r._ts || ts > r._ts) {
              r._ts = ts;
              r.last = fmtShort(ts);
              r.lastTitle = kind === 'fav' ? ('「' + mcText(String(e.text || '').replace(/\s+/g, ' '), 20) + '」') : ('「' + (e.title || '未命名') + '」');
            }
          };
          for (const e of this.favs) add(e, 'fav');
          for (const e of this.pics) add(e, 'pic');
          const list = Object.keys(map).map(k => map[k]);
          const total = list.reduce((n, r) => n + r.fav + r.pic, 0) || 1;
          for (const r of list) r.pct = Math.round((r.fav + r.pic) / total * 100);
          return list.sort((a, b) => (b.fav + b.pic) - (a.fav + a.pic));
        },
        convCount() {
          const set = {};
          for (const e of this.favs) if (e.convId) set[e.convId] = 1;
          for (const e of this.pics) if (e.convId) set[e.convId] = 1;
          return Object.keys(set).length;
        },
      },
      watch: {
        'favShown.length'() { this.$nextTick(() => this.layoutNotes()); },
        'picShown.length'() { this.$nextTick(() => this.layoutNotes()); },
        tab(v) { if (v === 'fav' || v === 'pic') this.$nextTick(() => this.layoutNotes()); },
      },
      mounted() {
        this.refresh();   // data() 里 pics 是空的（字节要异步从资源库取）
        this._timer = setInterval(() => { this.now = Date.now(); }, 60000);
        this._onResize = () => { this.layoutNotes(); if (this.picView) this.measurePv(); };
        window.addEventListener('resize', this._onResize);
        /* 点面板外面时收起自绘下拉（箭头函数绑 this，直接传方法引用 this 会变成 document） */
        this._onSelOut = e => this._pvSelOutside(e);
        document.addEventListener('pointerdown', this._onSelOut);
        this.$nextTick(() => this.layoutNotes());
      },
      beforeUnmount() {
        clearInterval(this._timer);
        clearTimeout(this._toastT);
        if (this._onResize) window.removeEventListener('resize', this._onResize);
        if (this._onSelOut) document.removeEventListener('pointerdown', this._onSelOut);
        if (this._picDrag) this.picUp();
        this.picPos = {};
        this.picDrag = null;
        this.picMag = {};
        this.picOrderDrag = null;
        this.favOrderDrag = null;
        this.freeMode = false;   // 彩蛋不跨会话：关掉面板就散场
      },
      methods: {
        /* 带参数的辅助函数一律放 methods：写在 computed 里会被当成无参 getter（老坑） */
        /* 瀑布流：按传入的顺序，每张塞进当前最矮的一列（卡片高度按比例算，带白框） */
        flowLayout(list, cols, W, gap, withBase) {
          const used = new Array(cols).fill(0);
          const map = {};
          const src = list || this.picSorted;
          src.forEach((p) => {
            /* 宽高比跟着**这张图**走（按 id 稳定取一个），不跟位置走——
               否则一拖动换位，照片的形状就跟着变，看着像换了一张 */
            const gi = Math.floor(this.rand01('ar' + p.id) * FRAME_AR.length) % FRAME_AR.length;
            /* 有真实宽高比就用真比例（图片多大就排多大，不硬裁）；没量到先用按 id 固定的比例占位。
               （以前头像被 CSS 强制 1:1，排版却按 3:4 算，才会满墙是洞；现在头像按
               整张原图的真实比例走，裁切只发生在聊天那个小圆头像上。） */
            const real = this.picAr[p.id];
            const ar = Math.min(2.4, Math.max(0.55, Number(real) || FRAME_RATIO[gi] || 1));
            /* 卡片是 border-box：左右各 4px 白框，图片实际宽度是 W-8，高度再加回白框 8。
               之前写成 W/ar+8，每张都多算 8px，一列摞三张就凭空多出 24px 的空 */
            const h = Math.round((W - 8) / ar) + 8;
            let k = 0;
            for (let j = 1; j < cols; j++) if (used[j] < used[k]) k = j;
            const slot = { x: k * (W + gap), y: used[k] };
            used[k] += h + gap;
            map[p.id] = { x: slot.x, y: slot.y, w: Math.round(W), h: h, slotX: slot.x, slotY: slot.y, ar: (ar === 1 ? '1' : String(ar.toFixed(3))) };
          });
          /* 自由摆放彩蛋：拖过的用自己的坐标（只活在内存） */
          if (withBase) for (const id in map) {
            const m = this.picPos[id];
            if (m && Number.isFinite(m.x) && Number.isFinite(m.y)) { map[id].x = m.x; map[id].y = m.y; }
          }
          return map;
        },
        /* ---- 预览侧栏的自绘下拉 ---- */
        pvOpenSel(which) {
          this.pvSelMenu = this.pvSelMenu === which ? '' : which;
        },
        markKind(v) {
          this.pvKind = v;
          if (!v) this.pvRole = '';            // 退回普通图时清掉角色
          this.pvApplyMark();
        },
        markRole(v) {
          this.pvRole = v;
          this.pvApplyMark();
        },
        _pvSelOutside(e) {
          if (!this.pvSelMenu) return;
          if (e.target && e.target.closest && e.target.closest('.mc-pv-side')) return;
          this.pvSelMenu = '';
        },
        /* 图片加载完就能知道真实宽高比：按真比例排，竖图不会被压扁，列高也更贴，洞里就少了 */
        noteAr(p, e) {
          const t = (e && (e.target || e.currentTarget)) || null;
          if (!t || !t.naturalWidth || !t.naturalHeight) return;
          const ar = t.naturalWidth / t.naturalHeight;
          const cur = this.picAr[p.id];
          if (cur && Math.abs(cur - ar) < 0.02) return;
          const next = Object.assign({}, this.picAr);
          next[p.id] = ar;
          this.picAr = next;
        },
        /* 拖动时插到第几个位置：把「不含被拖的这张」的槽位算出来，
           看手指中心离哪个槽位最近、在它前面还是后面 */
        picInsertIndex(dragId, cx, cy) {
          const others = this.picSorted.filter(p => p.id !== dragId);
          const map = this.flowLayout(others, this.picColCount || 5, this.picColW || 200, 10, false);
          let best = -1, bd = Infinity;
          others.forEach((p, i) => {
            const b = map[p.id];
            if (!b) return;
            const dx = (b.slotX + b.w / 2) - cx, dy = (b.slotY + b.h / 2) - cy;
            const d = dx * dx + dy * dy;
            if (d < bd) { bd = d; best = i; }
          });
          if (best < 0) return 0;
          const b = map[others[best].id];
          const after = (cy > b.slotY + b.h / 2) || (Math.abs(cy - (b.slotY + b.h / 2)) < b.h / 2 && cx > b.slotX + b.w / 2);
          return after ? best + 1 : best;
        },
        /* 0~1 → 百分比（缺省就居中）。必须放 methods：带参数的不能写成 computed，
           写 computed 会被当成「无参 getter」，pct(0.2) 永远返回同一个值 */
        pct(v) {
          const n = Number(v);
          return Math.round((isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.5) * 100);
        },
        async refresh() {
          this.favs = loadFav();
          this.badPics = {};   // 每次刷新重新给图片一次机会（失效卡删掉重挂后要能显示出来）
          /* 画墙的字节在统一资源库里：先拿索引撑起卡片，再把 refId 换回图片 */
          const list = loadPic();
          /* 伙伴头像自动入墙（kind=avatar）：只在真变了的时候写一次存储 */
          if (syncAvatars(list)) {
            try { await stashAll(list); } catch (e) { }
            writePic(list);
          }
          this.pics = list;
          this.now = Date.now();
          this.$nextTick(() => this.layoutNotes());
          try {
            const filled = await hydrate(list);
            /* 置顶区按原图尺寸显示，所以要那张原图；只补置顶的几张，别的继续用缩略图 */
            try { await hydrate(filled.filter(x => x && x.pin && !x.url), true); } catch (e) { }
            /* 一定要换一个新数组再赋值：hydrate 是在原数组原地补 url 的，
               把同一个引用再赋一次，Vue 认为「没变」不会重渲染——卡片就永远停在「加载中…」 */
            this.pics = filled.slice();
            this.$nextTick(() => this.layoutNotes());
          } catch (e) { /* 回填失败就先用索引，至少标题和时间还在 */ }
          /* 老条目里可能存着模型编出来的假地址（没有资源库引用、也没有字节大小）。
             这类只探一次：打不开就标成「图片失效」，别让墙上留一张说不清的白框。 */
          const suspect = list.filter(e => e && e.url && /^https?:/i.test(e.url) && !e.refId && !e.size).slice(0, 8);
          if (suspect.length) {
            await Promise.all(suspect.map(async e => {
              if (!(await probeImg(e.url, 6000))) this.badPics[e.id] = 1;
            }));
          }
        },
        back() { if (window.history && history.length > 1) history.back(); else this.close(); },
        goHome() {
          try {
            const s = store_();
            s.page = 'home';
            s.drawerRequest = false;
          } catch (e) { }
          this.close();
        },
        close() {
          this.show = false;
          /* 关掉面板＝彩蛋散场：自由摆放的位置不带走，下次打开还是整整齐齐的 */
          this.picPos = {};
          this.picDrag = null;
          this.picMag = {};
          this.picOrderDrag = null;
          this.favOrderDrag = null;
          this.picDrag = null;
          this.freeMode = false;
        },
        toast(msg) {
          this.toastMsg = msg;
          clearTimeout(this._toastT);
          this._toastT = setTimeout(() => { this.toastMsg = ''; }, 2600);
        },
        colorOf(e) { return colorOfEntry(e); },
        fmtShort(ts) { return fmtShort(ts); },
        convLabel(e) { return convTitleOf(e.convId) || e.convTitle || '未归属会话'; },
        delFav(f) {
          if (!f) return;
          saveFav(loadFav().filter(x => x.id !== f.id));
          this.refresh();
          this.toast('已从收藏里删掉');
        },
        async delPic(p) {
          if (!p) return;
          if (this.picView && this.picView.id === p.id) this.picView = null;
          /* 用户亲手删掉的自动头像：记下指纹，否则下次 refresh 又会同步回来 */
          if (p.kind === 'avatar' && p.auto && p.srcKey) {
            const sk = loadSkipAva(); if (sk.indexOf(p.srcKey) < 0) sk.push(p.srcKey); saveSkipAva(sk);
          }
          /* 只从本地数组里摘掉这一张，不要 refresh()：
             refresh 会把整墙条目从 localStorage 重新读一遍（那时每条都没有 url），
             再逐张去资源库取字节——几十张图就是全墙变白框 + 卡好几秒，
             用户看到的就是「删一张，墙白了」。 */
          this.pics = this.pics.filter(x => x.id !== p.id);
          this.badPics = Object.assign({}, this.badPics, { [p.id]: 0 });
          const rest = loadPic().filter(x => x.id !== p.id);
          const ok = await savePic(rest);
          if (!ok) { this.toast('删除没写进存储，稍后刷新会回来'); this.refresh(); return; }
          this.toast('已从画墙取下');
        },
        /* ---- 上传：本地选图（可多选）→ 原图留下 + 720 缩略图给墙 ---- */
        pickUpload() { const el = this.$refs.upIn; if (el) el.click(); },
        async onUpload(ev) {
          const files = Array.prototype.slice.call((ev && ev.target && ev.target.files) || []);
          if (ev && ev.target) ev.target.value = '';
          if (!files.length) return;
          this.upBusy = true;
          const who = String((store_().settings || {}).userNick || '我');
          let n = 0, fail = 0;
          try {
            const list = loadPic();
            for (const f of files) {
              if (!/^image\//i.test(f.type || '')) { fail++; continue; }
              try {
                /* 原图原样留着（点开预览就看它）；超过 12MB 的才缩到 4096 ——
                   那种尺寸一张就能把本地库撑满，且屏上也看不出差别 */
                let url = await readRawFile(f);
                if (url.length > 12 * 1024 * 1024) url = await readImgFile(f, 4096);
                const key = picKey(url);
                if (list.find(x => x.srcKey === key)) continue;
                const e = normPic({
                  id: uid(), compId: '', compName: who,
                  url, thumbUrl: await readImgFile(f, 720),
                  title: String(f.name || '').replace(/\.[a-z0-9]+$/i, '').slice(0, 40) || '未命名',
                  /* 人自己传的图默认展览：挂上来就是想给大家看 */
                  expo: true,
                  createdAt: Date.now(),
                });
                if (e) { list.push(e); n++; }
              } catch (err) { fail++; }
            }
            if (n) { await savePic(list); await this.refresh(); }
            this.toast(n ? ('已挂上 ' + n + ' 张（原图保留，墙上走缩略图）' + (fail ? '，' + fail + ' 张没成' : '')) : (fail ? '没有能用的图片' : '这些图已经在墙上了'));
          } finally { this.upBusy = false; }
        },
        toggleBar() {
          this.barOpen = !this.barOpen;
          try { localStorage.setItem(BAR_KEY, this.barOpen ? '1' : '0'); } catch (e) { }
          this.$nextTick(() => this.layoutNotes());
        },
        toggleAvatars() {          this.showAvatars = !this.showAvatars;
          try { localStorage.setItem(AVA_SHOW_KEY, this.showAvatars ? '1' : '0'); } catch (e) { }
          this.$nextTick(() => this.layoutNotes());
          this.toast(this.showAvatars ? '头像已显示' : '头像已收进抽屉');
        },
        /* 拖文件到画墙上也能收：给不想点按钮的人一条路 */
        onWallDrop(ev) {
          const files = (ev && ev.dataTransfer && ev.dataTransfer.files) || [];
          if (files && files.length) this.onUpload({ target: { files, value: '' } });
        },
        /* ---- 标记：这张图是某个角色的形象 / 头像 ---- */
        pvOpenMark() {
          const p = this.picView; if (!p) return;
          this.pvKind = p.kind || '';
          this.pvRole = p.roleId || p.compId || '';
        },
        async pvApplyMark() {
          const p = this.picView; if (!p) return;
          const list = loadPic();
          const hit = list.find(x => x.id === p.id);
          if (!hit) return;
          const kind = (this.pvKind === 'figure' || this.pvKind === 'avatar') ? this.pvKind : '';
          /* 一个角色只留一张「形象」/「头像」：标记新的就把同一角色同用途的那张降回普通图，
             否则 AI 会看到「这个人有三张头像」，等于没说 */
          if (kind && this.pvRole) {
            for (const x of list) {
              if (x.id !== hit.id && x.kind === kind && x.roleId === this.pvRole) { x.kind = ''; x.auto = false; }
            }
          }
          hit.kind = kind;
          /* 第一次标成「头像」：竖图先把裁剪中心提到偏上（人物脸通常在画面上部），
             否则 1:1 居中一裁只剩衣服。用户自己点过中心（fxUser）就不动他的 */
          if (kind === 'avatar' && !hit.fxUser) {
            const img = this.$refs.pvImg;
            const portrait = img && img.naturalHeight > img.naturalWidth * 1.1;
            hit.fx = 0.5;
            hit.fy = portrait ? 0.32 : 0.5;
          }
          hit.roleId = kind ? String(this.pvRole || '') : '';
          hit.auto = false;   // 手动标记的不会被头像同步覆盖
          /* 归属独立于用途：点了某个角色就写归属（哪怕只是普通图），
             标题里显示的、AI 看到的都得是这个角色；选「不归属」且没选用途时不动作 */
          const c = findComp(String(this.pvRole || ''), '');
          if (c) {
            hit.compId = c.id;
            hit.compName = c.name || hit.compName;
            hit.compColor = safeColor(c.color) || hit.compColor;
          }
          await savePic(list);
          /* 预览里那张原图是 viewPic 专门取来的；hydrate 默认只补缩略图，
             直接整只替换会把 url 清空 → 预览瞬间变白。先把原图留住再换。 */
          const keepUrl = this.picView.url || '';
          const fresh = await hydrate(loadPic());
          this.pics = fresh.slice();
          this.picView = fresh.find(x => x.id === hit.id) || null;
          if (this.picView && !this.picView.url && keepUrl) this.picView.url = keepUrl;
          if (kind) this.toast('已标记为' + (c ? '「' + c.name + '」的' : '') + KIND_LABEL[kind]);
          else if (c) this.toast('归属已改为「' + c.name + '」');
          else this.toast('已改回普通图');
        },
        togglePinOpen() {
          this.pinOpen = !this.pinOpen;
          try { localStorage.setItem(PIN_OPEN_KEY, this.pinOpen ? '1' : '0'); } catch (e) { }
          this.$nextTick(() => this.layoutNotes());
        },
        /* ---- 置顶：排在画墙最上面，按原图尺寸显示 ---- */
        async togglePin(p) {
          const it = p || this.picView;
          if (!it) return;
          const on = !it.pin;
          it.pin = on ? Date.now() : 0;
          try {
            const list = loadPic();
            const hit = list.find(x => x.id === it.id);
            if (hit) { hit.pin = it.pin; await savePic(list); }
          } catch (e) { /* 写不上只影响下次打开 */ }
          /* 置顶区按原图尺寸显示：这里把那几张的原图补上（只有置顶的才补，不会把整墙原图读进内存） */
          if (on && !it.url) { try { await hydrate([it], true); } catch (e) { } }
          this.toast(on ? '已置顶 · 窗口够宽时按原尺寸显示' : '已取消置顶');
        },
        /* ---- 展览：勾上＝所有伙伴都能看；不勾＝只有归属角色能看 ---- */
        expoShown(p) { return picExposed(p); },
        async toggleExpo(p) {
          const it = p || this.picView;
          if (!it) return;
          const next = !picExposed(it);
          it.expo = next;
          try {
            const list = loadPic();
            const hit = list.find(x => x.id === it.id);
            if (hit) { hit.expo = next; await savePic(list); }
          } catch (e) { /* 写不上只影响下次打开 */ }
          const owner = picOwner(it);
          const name = owner ? (nameOfComp(owner) || it.compName || '归属角色') : '';
          this.toast(next
            ? '已勾选展览 · 所有伙伴都能看这张'
            : ('已取消展览 · ' + (name ? '只有「' + name + '」能看这张' : '伙伴都看不到这张（它还没有归属角色）')));
        },
        /* ---- 会话背景：先问「铺到哪个会话」 ---- */
        pvSetBg() {
          const p = this.picView; if (!p) return;
          const convs = (store_().conversations || []).slice();
          if (!convs.length) { this.toast('还没有会话，先在聊天里开一个'); return; }
          const cid = curConvId();
          /* 只有一个会话就没得选，直接铺，不弹窗 */
          if (convs.length === 1) { this.bgPic = p; this.applyBgTo(convs[0].id); this.bgPic = null; return; }
          this.bgPic = p;
          this.bgMap = loadBgMap();
          this.bgSel = cid ? { [cid]: 1 } : {};
          this.bgPick = true;
        },
        bgToggle(cid) {
          const n = Object.assign({}, this.bgSel);
          if (n[cid]) delete n[cid]; else n[cid] = 1;
          this.bgSel = n;
        },
        bgSelCount() { return Object.keys(this.bgSel).length; },
        bgHas(cid) { return !!this.bgMap[cid]; },
        bgApply() {
          const ids = Object.keys(this.bgSel);
          if (!ids.length) { this.toast('先点一下要铺背景的会话'); return; }
          ids.forEach(id => this.applyBgTo(id, true));
          this.bgPick = false;
          this.bgPic = null;
          this.bgMap = loadBgMap();
          this.toast(ids.length === 1 ? '已设为该会话的背景' : '已设为 ' + ids.length + ' 个会话的背景');
        },
        applyBgTo(cid, quiet) {
          const p = this.bgPic || this.picView;
          if (!p || !cid) return;
          const op = Math.max(4, Math.min(60, Number(this.pvOpacity) || 18)) / 100;
          const m = loadBgMap();
          /* 背景用缩略图那档：18% 透明度铺满窗口，720 的缩略图看不出差别，
             但把一张 8MB 原图塞进 store.chatBg 会白白吃掉几十 MB 内存 */
          m[cid] = { key: p.srcKey || '', seq: p.thumbSeq || p.refSeq || 0, hash: p.thumbHash || p.refId || '', opacity: op, title: p.title || '', at: Date.now() };
          saveBgMap(m);
          pushBgToStore(cid, p.thumbUrl || p.url || '', op);
          if (!quiet) this.toast('已设为该会话的背景（' + Math.round(op * 100) + '%）');
        },
        bgConvTitle(id) {
          const c = (store_().conversations || []).find(x => x.id === id);
          return c ? (c.title || '未命名会话') : id;
        },
        /* 右键某个会话＝从它那里把背景撤掉 */
        bgClearFor(cid) {
          const m = loadBgMap();
          const had = !!m[cid];
          if (had) { delete m[cid]; saveBgMap(m); }
          try {
            const s = store_();
            if (s.chatBg) { const n = Object.assign({}, s.chatBg); delete n[cid]; s.chatBg = n; }
          } catch (e) { }
          this.bgMap = m;
          this.toast(had ? ('已从「' + this.bgConvTitle(cid) + '」撤销背景') : ('「' + this.bgConvTitle(cid) + '」本来就没有背景'));
        },
        pvBgOpacity() {
          const p = this.picView; if (!p) return;
          const cid = curConvId();
          if (!cid) return;
          const op = Math.max(4, Math.min(60, Number(this.pvOpacity) || 18)) / 100;
          const m = loadBgMap();
          if (!m[cid]) return;   // 还没设成背景：拖滑块不写，避免凭空建记录
          m[cid].opacity = op;
          saveBgMap(m);
          pushBgToStore(cid, p.thumbUrl || p.url || '', op);
        },
        pvClearBg() {
          const cid = curConvId();
          if (!cid) return;
          const m = loadBgMap();
          delete m[cid];
          saveBgMap(m);
          try {
            const s = store_();
            if (s.chatBg) { const n = Object.assign({}, s.chatBg); delete n[cid]; s.chatBg = n; }
          } catch (e) { }
          this.toast('已取消这个会话的背景');
        },
        markBad(p) { if (p && p.id) this.badPics[p.id] = 1; },
        async viewPic(p) {
          /* 预览要原图：缩略图放到 1000px 宽就是糊的 */
          if (p && !p.url && (p.refId || p.thumbHash)) {
            try { await hydrate([p], true); } catch (e) { /* 取不到就退回缩略图 */ }
          }
          this.picView = p || null;
          this.pvZoom = 1; this.pvX = 0; this.pvY = 0; this.pvDrag = null;
          this.pvEditTitle = false; this.pvTitleDraft = '';
          this.pvEditNote = false; this.pvNoteDraft = '';
          this.pvBox = null;
          this.pvOpenMark();
          try {
            const m = loadBgMap();
            const rec = m[curConvId()];
            this.pvOpacity = Math.round(((rec && rec.opacity) || 0.18) * 100);
          } catch (e) { this.pvOpacity = 18; }
          if (p) this.$nextTick(() => this.measurePv());
        },
        /* 量一次图片「没被 scale 放大时」的布局尺寸与中心，四角拖拽要用 */
        measurePv() {
          const img = this.$refs.pvImg;
          if (!img) return;
          const r = img.getBoundingClientRect();
          const s = this.pvZoom || 1;
          this.pvBox = {
            w: r.width / s,
            h: r.height / s,
            cx: r.left + r.width / 2 - this.pvX,
            cy: r.top + r.height / 2 - this.pvY,
          };
        },
        /* 大图：滚轮 / 双指缩放，按住拖动平移，双击在 1x 与 2.4x 之间切换 */
        pvWheel(e) {
          const k = e.deltaY > 0 ? 0.88 : 1.13;
          this.pvZoom = Math.min(8, Math.max(0.4, this.pvZoom * k));
        },
        pvToggle() {
          if (this.pvZoom > 1.2) { this.pvZoom = 1; this.pvX = 0; this.pvY = 0; }
          else this.pvZoom = 2.4;
        },
        /* 按钮缩放：每档 ×1.25 / ÷0.8，和滚轮同一套上下限 */
        pvStep(dir) {
          const k = dir > 0 ? 1.25 : 0.8;
          this.pvZoom = Math.min(8, Math.max(0.4, (this.pvZoom || 1) * k));
        },
        pvFit() { this.pvZoom = 1; this.pvX = 0; this.pvY = 0; },
        /* 1:1 = 一个图片像素对应一个屏幕像素（按自然宽高比反推缩放倍率） */
        pvOne() {
          const img = this.$refs.pvImg;
          const b = this.pvBox;
          if (img && img.naturalWidth && b && b.w) {
            this.pvZoom = Math.min(8, Math.max(0.4, img.naturalWidth / b.w));
          } else {
            this.pvZoom = 1;
          }
          this.pvX = 0; this.pvY = 0;
        },
        /* ---- 画墙改名：预览里点标题，或卡片右上角的 ✎ ---- */
        async editPicTitle(p) {
          await this.viewPic(p);
          this.$nextTick(() => this.pvStartTitle());
        },
        pvStartTitle() {
          if (!this.picView) return;
          this.pvEditNote = false;
          this.pvTitleDraft = this.picView.title || '';
          this.pvEditTitle = true;
          this.$nextTick(() => {
            try { const el = this.$refs.pvTitleIn; if (el) { el.focus(); el.select(); } } catch (e) { }
          });
        },
        pvCancelTitle() { this.pvEditTitle = false; },
        async pvSaveTitle() {
          if (!this.pvEditTitle) return;
          this.pvEditTitle = false;
          const t = String(this.pvTitleDraft || '').trim().slice(0, 60);
          const p = this.picView;
          if (!p || !t || t === p.title) return;
          const list = loadPic();
          const hit = list.find(x => x.id === p.id);
          if (!hit) return;
          hit.title = t;
          await savePic(list);
          p.title = t;
          /* 走 refresh 而不是直接 this.pics = loadPic()：
             索引里只有 refId，不 hydrate 一遍，卡片会变成空白 */
          await this.refresh();
          this.toast('改名成功：「' + t + '」');
        },
        /* 备注：人上传的图同样能补一句 / 改一句（以前只能改名字） */
        pvStartNote() {
          if (!this.picView) return;
          this.pvEditTitle = false;
          this.pvNoteDraft = this.picView.note || '';
          this.pvEditNote = true;
          this.$nextTick(() => {
            try { const el = this.$refs.pvNoteIn; if (el) { el.focus(); el.select(); } } catch (e) { }
          });
        },
        pvCancelNote() { this.pvEditNote = false; },
        async pvSaveNote() {
          if (!this.pvEditNote) return;
          this.pvEditNote = false;
          const t = String(this.pvNoteDraft || '').trim().slice(0, 200);
          const p = this.picView;
          if (!p || t === (p.note || '')) return;
          const list = loadPic();
          const hit = list.find(x => x.id === p.id);
          if (!hit) return;
          hit.note = t;
          await savePic(list);
          p.note = t;
          await this.refresh();
          this.toast(t ? '备注已更新' : '备注已清空');
        },
        /* 平移：左键按住拖，也可以**按住滚轮（中键）拖** */
        pvDown(e) {
          if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
          if (e.button === 1) { try { e.preventDefault(); } catch (err) { } }
          this.pvDrag = { x: e.clientX, y: e.clientY, ox: this.pvX, oy: this.pvY, moved: false };
          try { e.target.setPointerCapture(e.pointerId); } catch (err) { }
        },
        pvMove(e) {
          const d = this.pvDrag;
          if (!d) return;
          const dx = e.clientX - d.x, dy = e.clientY - d.y;
          if (!d.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
          d.moved = true;
          this.pvX = d.ox + dx;
          this.pvY = d.oy + dy;
        },
        pvUp() { this.pvDrag = null; },

        /* 胶带上写：日期时间 · 会话来源（放不下时自动省略号） */
        tapeLabel(f) {
          if (!f) return '';
          const d = new Date(Number(f.createdAt) || Date.now());
          const p = n => String(n).padStart(2, '0');
          const when = p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
          return f.convTitle ? when + ' · ' + f.convTitle : when;
        },
        /* 卡片：角色色 + 胶带的随机倾角/上下偏移（相邻 id 不连号，看着才像手贴的） */
        cardStyle(f) {
          const id = (f && f.id) || '';
          return {
            '--rc': this.colorOf(f),   // 跟随来源会话的角色色，不是挂存时的快照
            '--tr': ((this.rand01('t' + id) - 0.5) * 26).toFixed(1) + 'deg',
            '--ty': Math.round((this.rand01('y' + id) - 0.35) * 12) + 'px',
          };
        },
        layoutNotes() {
          const solve = (w, gap, target, min, max) => {
            const n = Math.max(min, Math.min(max, Math.round((w + gap) / (target + gap))));
            return { n, colW: Math.max(140, Math.floor((w - gap * (n - 1)) / n)) };
          };
          /* 列宽按可用宽度整除，**不留右侧空白**（gap 要和 flowLayout 用同一个 10） */
          const pw = Math.max(240, (this.$refs.picWall ? this.$refs.picWall.clientWidth : 1000) - 4);
          const bn = Math.max(2, Math.min(7, Math.round((pw + 10) / (210 + 10))));
          this.picColCount = bn;
          this.picColW = Math.max(120, Math.floor((pw - 10 * (bn - 1)) / bn));
        },
        /* ---- 磁铁（弹珠盘）：一张卡被拖进去，和它碰到/贴太近的卡就按几何关系让位 ----
           思路和往弹珠盘里塞一颗新弹珠一样：谁被压到谁就往垂直方向滑开，
           连锁也一路传下去（A 挤 B、B 再挤 C），而不是「远处按距离减一点」那种几乎看不见的微动。*/
        _wallRects() {
          const out = {};
          for (const id in this.picLayout) {
            const b = this.picLayout[id];
            out[id] = { x: b.x, y: b.y, w: b.w, h: b.h };
          }
          return out;
        },
        magSolve(rects, dragId, dragRect, gap, wallW) {
          gap = gap == null ? 10 : gap;
          const MAX_Y = 900;        // 纵向让位可以很大（墙往下会长），横向由画布宽度夹住
          const ids = Object.keys(rects);
          const off = {};
          ids.forEach(id => { off[id] = { x: 0, y: 0 }; });
          const LIM = Math.max(0, (wallW || 0) - 1);
          /* 两个矩形的重叠量 → A 该往哪边挪多少（把 gap 也算进去） */
          const sep = (A, B) => {
            const vx = (A.x + A.w / 2) - (B.x + B.w / 2);
            const vy = (A.y + A.h / 2) - (B.y + B.h / 2);
            const ox = (A.w + B.w) / 2 + gap - Math.abs(vx);
            const oy = (A.h + B.h) / 2 + gap - Math.abs(vy);
            if (ox <= 0 || oy <= 0) return null;
            /* 压得浅的那一轴滑出去：位移最小，看着最像被挤开 */
            if (ox < oy) return { x: (vx >= 0 ? ox : -ox), y: 0 };
            return { x: 0, y: (vy >= 0 ? oy : -oy) };
          };
          /* 连锁推挤：被拖的卡当第一颗弹珠，撞到谁谁就让开，
             让开的卡自己又变成一颗弹珠去撞后面的 —— 每张只动一次，
             不会像「反复各让一半」那样来回震荡、把卡甩到墙外 */
          const seen = {};
          seen[dragId] = 1;
          const queue = [{ x: dragRect.x, y: dragRect.y, w: dragRect.w, h: dragRect.h }];
          let guard = 0;
          while (queue.length && guard++ < 400) {
            const obs = queue.shift();
            for (let i = 0; i < ids.length; i++) {
              const id = ids[i];
              if (seen[id]) continue;
              const r = rects[id];
              if (!r) continue;
              const o = off[id];
              const A = { x: r.x + o.x, y: r.y + o.y, w: r.w, h: r.h };
              const d = sep(A, obs);
              if (!d) continue;
              o.x += d.x; o.y += d.y;
              /* 别推出画布 / 顶到顶上；挤不进去就往下让（墙下面永远是空的） */
              if (r.x + o.x < 0) o.x = -r.x;
              if (LIM && r.x + o.x + r.w > LIM) o.x = LIM - r.w - r.x;
              if (r.y + o.y < 0) o.y = -r.y;
              seen[id] = 1;
              queue.push({ x: r.x + o.x, y: r.y + o.y, w: r.w, h: r.h });
            }
          }
          /* 贴边之后仍然重叠的（角落太窄挤不开），一律往下让：
             墙下面永远是空的，往下挪一定能腾出来，也不会吊在半空。
             靠下的那张继续往下走，一层层摞下去，像牌堆一样，不会横向乱窜。 */
          for (let round = 0; round < 12; round++) {
            let hit = false;
            ids.forEach(id => {
              if (id === dragId) return;
              const r = rects[id];
              if (!r) return;
              const o = off[id];
              const A = { x: r.x + o.x, y: r.y + o.y, w: r.w, h: r.h };
              const vy = (A.y + A.h / 2) - (dragRect.y + dragRect.h / 2);
              const oy = (A.h + dragRect.h) / 2 + gap - Math.abs(vy);
              const vx = (A.x + A.w / 2) - (dragRect.x + dragRect.w / 2);
              const ox = (A.w + dragRect.w) / 2 + gap - Math.abs(vx);
              if (ox > 0 && oy > 0) { o.y += oy; hit = true; }
            });
            for (let i = 0; i < ids.length; i++) {
              const a = ids[i];
              if (a === dragId) continue;
              const ar = rects[a];
              const ao = off[a];
              const A = { x: ar.x + ao.x, y: ar.y + ao.y, w: ar.w, h: ar.h };
              for (let j = i + 1; j < ids.length; j++) {
                const b = ids[j];
                if (b === dragId) continue;
                const br = rects[b];
                const bo = off[b];
                const B = { x: br.x + bo.x, y: br.y + bo.y, w: br.w, h: br.h };
                const vx = (A.x + A.w / 2) - (B.x + B.w / 2);
                const vy = (A.y + A.h / 2) - (B.y + B.h / 2);
                const ox = (A.w + B.w) / 2 + gap - Math.abs(vx);
                const oy = (A.h + B.h) / 2 + gap - Math.abs(vy);
                if (ox <= 0 || oy <= 0) continue;
                /* 谁靠下谁继续往下走（一样高就让 b 走），保证只往下、不发散 */
                if (vy > 0) { ao.y += oy; A.y += oy; }
                else { bo.y += oy; B.y += oy; }
                hit = true;
              }
            }
            if (!hit) break;
          }
          const out = {};
          ids.forEach(id => {
            if (id === dragId) return;
            const o = off[id], r = rects[id];
            let x = o.x;
            let y = Math.max(-MAX_Y, Math.min(MAX_Y, o.y));
            if (r) {
              if (r.x + x < 0) x = -r.x;
              if (LIM && r.x + x + r.w > LIM) x = Math.max(-r.x, LIM - r.w - r.x);
              if (r.y + y < 0) y = -r.y;
            }
            if (Math.abs(x) > 1.5 || Math.abs(y) > 1.5) out[id] = { dx: Math.round(x), dy: Math.round(y) };
          });
          return out;
        },
        /* 彩蛋：右键画墙 → 自由摆放模式（位置只在这一次里有效，关掉面板/刷新就归位）。
           平时松手，卡片会被「想要整齐」的那股力吸回网格。 */
        toggleFree(e) {
          if (e) { try { e.preventDefault(); } catch (err) { } }
          this.freeMode = !this.freeMode;
          if (!this.freeMode) { this.picPos = {}; this.picMag = {}; }
          this.toast(this.freeMode
            ? '彩蛋 · 自由摆放：拖到哪就留在哪，右键退出（关掉面板即归位）'
            : '已退出自由摆放，卡片归回整齐的位置');
        },
        /* 自由摆放时把「拖动中/被挤开的位置」落成内存里的新家（不写存储，重开即散场） */
        _commitPush(off, rects, dragId, drag) {
          const base = Object.assign({}, this.picPos);
          if (drag && drag.id) base[drag.id] = { x: drag.x, y: drag.y };
          for (const id in off) {
            if (id === dragId) continue;
            const o = off[id], r = rects[id];
            if (!o || !r || (!o.dx && !o.dy)) continue;
            base[id] = { x: Math.max(0, Math.round(r.x + o.dx)), y: Math.max(0, Math.round(r.y + o.dy)) };
          }
          this.picPos = base;
        },
        /* ---- 画墙卡片拖动：位置存本地，拖动时把旁边的卡当磁铁推开 ---- */
        frameStyle(p) {
          const b = this.picLayout[p.id] || { x: 0, y: 0, w: this.picColW || 200, h: 200, ar: '1' };
          const m = this.picMag[p.id] || { dx: 0, dy: 0 };
          /* 拖动中的那张用实时坐标（不写进 picPos，松手才能干净地弹回原位） */
          const dg = this.picDrag && this.picDrag.id === p.id ? this.picDrag : null;
          return {
            left: Math.round((dg ? dg.x : b.x) + (m.dx || 0)) + 'px',
            top: Math.round((dg ? dg.y : b.y) + (m.dy || 0)) + 'px',
            width: Math.round(b.w) + 'px',
            '--r': this.frameRot(p),
            '--ar': b.ar,
            '--rc': this.colorOf(p),
            zIndex: this.dragPic === p.id ? 30 : 1,
          };
        },
        picDown(e, p) {
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          /* 卡片右上角那几个按钮别被拖走 */
          if (e.target && e.target.closest && e.target.closest('button')) return;
          const b = this.picLayout[p.id];
          if (!b) return;
          this._picDrag = { id: p.id, sx: e.clientX, sy: e.clientY, ox: b.x, oy: b.y, moved: false };
          this._picDragged = false;
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { }
          window.addEventListener('pointermove', this.picMove);
          window.addEventListener('pointerup', this.picUp);
          window.addEventListener('pointercancel', this.picUp);
        },
        picMove(e) {
          const d = this._picDrag;
          if (!d) return;
          const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
          if (!d.moved) {
            if (Math.abs(dx) + Math.abs(dy) < 5) return;   // 手抖不算拖
            d.moved = true;
            this.dragPic = d.id;
          }
          const wall = this.$refs.picWall;
          const W = wall ? wall.clientWidth : 1000;
          const b0 = this.picLayout[d.id] || { w: this.picColW || 200, h: 200 };
          const maxX = Math.max(0, W - b0.w - 4);
          const maxY = Math.max(0, this.picWallH - 60);
          const x = Math.round(Math.max(0, Math.min(d.ox + dx, maxX)));
          const y = Math.round(Math.max(0, Math.min(d.oy + dy, maxY)));
          this.picDrag = { id: d.id, x: x, y: y };
          /* 平时：拖动＝插队。其它卡按新顺序重排（有过渡），墙永远是紧凑的，不会留洞。 */
          if (!this.freeMode) {
            const idx = this.picInsertIndex(d.id, x + b0.w / 2, y + b0.h / 2);
            const rest = this.picSorted.filter(p => p.id !== d.id).map(p => p.id);
            rest.splice(Math.max(0, Math.min(rest.length, idx)), 0, d.id);
            const a = (this.picOrderDrag || []).join('|');
            const b = rest.join('|');
            if (a !== b) this.picOrderDrag = rest;
            this.picMag = {};
            return;
          }
          /* 彩蛋（自由摆放）：拖动中的卡＝塞进弹珠盘的那一颗，压到谁谁就滑开 */
          const rects = this._wallRects();
          const mag = this.magSolve(rects, d.id, { x: x, y: y, w: b0.w, h: b0.h }, 12, W);
          this.picMag = mag;
          this._picRest = { off: mag, rects: rects };
        },
        picUp() {
          window.removeEventListener('pointermove', this.picMove);
          window.removeEventListener('pointerup', this.picUp);
          window.removeEventListener('pointercancel', this.picUp);
          const d = this._picDrag;
          this._picDrag = null;
          if (d && d.moved) {
            this._picDragged = true;      // 松手那一下别当成点击
            if (this.freeMode && this.picDrag) {
              /* 彩蛋：位置留在内存里（关面板即归位） */
              const rest = this._picRest;
              if (rest) this._commitPush(rest.off, rest.rects, d.id, this.picDrag);
            } else if (this.picOrderDrag) {
              /* 平时：把插队结果写进顺序表（存本地），松手后卡片滑进新位置 */
              this.picOrder = this.picOrderDrag.slice();
              try { localStorage.setItem(PIC_ORDER_KEY, JSON.stringify(this.picOrder)); } catch (e) { }
            }
          }
          this._picRest = null;
          this.picOrderDrag = null;
          this.picDrag = null;
          this.dragPic = '';
          this.picMag = {};
        },
        picClick(e, p) {
          if (this._picDragged) { this._picDragged = false; return; }
          this.viewPic(p);
        },
        /* ---------- 收藏：拖动＝插队（列表没有空隙，松手就落进位置） ---------- */
        favDown(e, f) {
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          if (e.target && e.target.closest && e.target.closest('button')) return;
          const list = this.$refs.favList;
          if (!list) return;
          const el = e.currentTarget;
          const r = el.getBoundingClientRect();
          const cards = [...list.querySelectorAll('.mc-card')].filter(x => x.getAttribute('data-id'));
          const idx0 = cards.indexOf(el);
          const gap = 10;
          this._favDrag = {
            id: f.id, sy: e.clientY, top0: r.top, h: r.height, el: el, moved: false,
            gap: gap, idx: idx0, idx0: idx0,
            /* 先把「除它以外」的每张卡的位置记死：拖动过程中只按这份基线算，
               不读实时 DOM（读实时位置会被自己刚写的 transform 反噬，越拖越飘） */
            others: cards.filter(x => x !== el).map(x => ({
              id: x.getAttribute('data-id'), el: x,
              top0: x.getBoundingClientRect().top,
              h: x.getBoundingClientRect().height,
            })),
          };
          this._favDragged = false;
          try { el.setPointerCapture(e.pointerId); } catch (err) { }
          window.addEventListener('pointermove', this.favMove);
          window.addEventListener('pointerup', this.favUp);
          window.addEventListener('pointercancel', this.favUp);
        },
        favMove(e) {
          const d = this._favDrag;
          if (!d) return;
          const dy = e.clientY - d.sy;
          if (!d.moved) {
            if (Math.abs(dy) < 5) return;
            d.moved = true;
            this.favDragging = d.id;
          }
          const shift = d.h + d.gap;
          /* 插到第几个：按「把这张抽走之后」的位置来判断，这个基线跟插入点无关，不会抖 */
          const remTop = i => d.others[i].top0 - (i >= d.idx0 ? shift : 0);
          let idx = d.others.length;
          for (let i = 0; i < d.others.length; i++) {
            if (e.clientY < remTop(i) + d.others[i].h / 2) { idx = i; break; }
          }
          d.idx = idx;
          /* 其它卡只做「让位」的平移：抽走一格 + 腾出一格，合起来就是 ±（高度+间距） */
          d.others.forEach((o, i) => {
            const off = (i >= d.idx0 ? -shift : 0) + (i >= idx ? shift : 0);
            const next = off ? 'translateY(' + off + 'px)' : '';
            if (o.el.style.transform !== next) o.el.style.transform = next;
          });
          /* 被拖的这张贴着手指，不做过渡（否则跟手会「飘」） */
          d.el.style.transition = 'none';
          d.el.style.transform = 'translateY(' + dy + 'px)';
        },
        favUp() {
          window.removeEventListener('pointermove', this.favMove);
          window.removeEventListener('pointerup', this.favUp);
          window.removeEventListener('pointercancel', this.favUp);
          const d = this._favDrag;
          this._favDrag = null;
          if (!d || !d.moved) { this.favDragging = ''; return; }
          this._favDragged = true;
          const list = this.$refs.favList;
          /* 松手这一下才真正换顺序：先记下每张卡「现在看起来在哪」，
             换完之后按差值反推一次（FLIP），看起来就是滑进新位置的 */
          const before = {};
          if (list) list.querySelectorAll('.mc-card').forEach(el => {
            const id = el.getAttribute('data-id');
            if (id) before[id] = el.getBoundingClientRect().top;
          });
          const next = d.others.map(o => o.id);
          next.splice(Math.max(0, Math.min(next.length, d.idx)), 0, d.id);
          this.favOrder = next;
          try { localStorage.setItem(FAV_ORDER_KEY, JSON.stringify(next)); } catch (e) { }
          this.favDragging = '';
          this.$nextTick(() => {
            if (!list) return;
            const els = [...list.querySelectorAll('.mc-card')];
            els.forEach(el => { el.style.transition = 'none'; el.style.transform = ''; });
            els.forEach(el => {
              const id = el.getAttribute('data-id');
              const old = before[id];
              if (old == null) return;
              const dy = old - el.getBoundingClientRect().top;
              if (Math.abs(dy) < 1) return;
              el.style.transform = 'translateY(' + dy + 'px)';
            });
            requestAnimationFrame(() => {
              els.forEach(el => {
                el.style.transition = 'transform .22s cubic-bezier(.22,1.06,.36,1)';
                el.style.transform = '';
              });
              setTimeout(() => { els.forEach(el => { el.style.transition = ''; }); }, 260);
            });
          });
        },
        favClick(e, f) {
          if (this._favDragged) { this._favDragged = false; return; }
          this.favView = f;
        },
        frameAr(i) { return FRAME_AR[i % FRAME_AR.length]; },
        /* 0~1 的稳定伪随机：先位混合再归一，避免相邻 id 的角度连号（看起来像有规律） */
        rand01(seed) {
          let h = strHash(seed) ^ 0x9e3779b9;
          h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
          h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
          return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
        },
        frameRot(p) { return ((this.rand01('p' + (p && p.id)) - 0.5) * 6.8).toFixed(2) + 'deg'; },
      },
      template: `
      <div v-if="show" class="modal-mask mc-mask" @click.self="close">
        <div class="modal mc-modal">
          <div class="modal-head mc-head">
            <div class="mc-pill">
              <button type="button" class="mc-pill-btn" @click="back"><span class="mc-chev">←</span>返回</button>
              <div class="mc-pill-name"><span>Mindcore<em>心核</em></span></div>
              <button type="button" class="mc-pill-btn" @click="refresh" title="刷新">↻</button>
            </div>
          </div>

          <div class="mc-tabs">
            <button type="button" :class="{on: tab==='fav'}" @click="tab='fav'">收藏<em>{{ favs.length }}</em></button>
            <button type="button" :class="{on: tab==='pic'}" @click="tab='pic'">画墙<em>{{ pics.length }}</em></button>
            <button type="button" :class="{on: tab==='overview'}" @click="tab='overview'">概况</button>
          </div>

          <div class="modal-body mc-body">

            <!-- 收藏：便利贴墙 -->
            <div v-show="tab==='fav'" class="mc-lib">
              <div class="mc-lib-bar">
                <input class="mc-lib-search" v-model="favQuery" placeholder="搜收藏：关键词 / 标签 / 角色">
                <span class="mc-lib-n">{{ favShown.length }}<template v-if="favShown.length !== favs.length"> / {{ favs.length }}</template> 条</span>
              </div>
              <div v-if="!favShown.length" class="mc-empty">
                <b>{{ favs.length ? '没有匹配的收藏' : '墙上还空着' }}</b>
                <span>{{ favs.length ? '换个关键词试试。' : '觉得哪句话想留着，让 TA 收藏一下；或者在消息上点书本图标存进来。' }}</span>
              </div>
              <div v-else class="mc-cards" ref="favList">
                <article v-for="f in favOrdered" :key="f.id" class="mc-card"
                         :class="{ dragging: favDragging === f.id }"
                         :data-id="f.id" :style="cardStyle(f)"
                         @pointerdown="favDown($event, f)"
                         @click="favClick($event, f)">
                  <p class="mc-card-text">{{ f.text }}</p>
                  <i class="mc-card-tape">{{ tapeLabel(f) }}</i>
                  <button type="button" class="mc-card-del" title="扔掉这张"
                          @click.stop="delFav(f)">×</button>
                </article>
              </div>
            </div>

            <!-- 画墙：相框墙 -->
            <div v-show="tab==='pic'" class="mc-lib">
              <div class="mc-lib-bar" :class="{ collapsed: !barOpen }">
                <button type="button" class="mc-bar-toggle" @click="toggleBar"
                        :title="barOpen ? '收起这一栏，画墙多一点空间' : '展开搜索 / 上传'">
                  <span :class="{ up: !barOpen }">▾</span>
                </button>
                <template v-if="barOpen">
                  <input class="mc-lib-search" v-model="picQuery" placeholder="搜画墙：标题 / 标签 / 角色 / 形象">
                  <span class="mc-lib-n">{{ picShown.length }}<template v-if="picShown.length !== pics.length"> / {{ pics.length }}</template> 张</span>
                  <button type="button" class="mc-up-btn" :disabled="upBusy" @click="pickUpload"
                          title="从本地选图挂上墙（可多选，也可以直接把文件拖进来）">
                    {{ upBusy ? '处理中…' : '＋ 上传' }}
                  </button>
                  <button v-if="avatarCount" type="button" class="mc-up-btn ghost" @click="toggleAvatars"
                          :title="showAvatars ? '把头像那批收起来' : '把头像那批放出来'">
                    {{ showAvatars ? '收头像' : '显示头像' }}<em>{{ avatarCount }}</em>
                  </button>
                </template>
                <span v-else class="mc-bar-mini">画墙 · {{ picShown.length }} 张</span>
                <input ref="upIn" type="file" accept="image/*" multiple hidden @change="onUpload">
              </div>
              <!-- 置顶区：窗口够宽就按图片原生尺寸显示，窄了才等比缩小 -->
              <div v-if="pinnedPics.length" class="mc-pinned" :class="{ closed: !pinOpen }">
                <div class="mc-pin-head" @click="togglePinOpen" :title="pinOpen ? '收起置顶区' : '展开置顶区'">
                  <i class="mc-pin-caret" :class="{ up: !pinOpen }">▾</i>
                  <b>置顶</b>
                  <span>{{ pinnedPics.length }} 张 · 窗口够宽时按原尺寸显示</span>
                </div>
                <div v-show="pinOpen" class="mc-pin-row">
                  <figure v-for="p in pinnedPics" :key="'pin' + p.id" class="mc-pin-card" @click="viewPic(p)">
                    <img v-if="p.url || p.thumbUrl" :src="p.url || p.thumbUrl" :alt="p.title" decoding="async">
                    <div v-else class="mc-frame-bad" style="width:180px;height:120px">
                      <b>加载中…</b>
                    </div>
                    <figcaption>
                      <b>{{ p.title }}</b>
                      <em>{{ p.compName }}</em>
                    </figcaption>
                    <button type="button" class="mc-pin-off" title="取消置顶" @click.stop="togglePin(p)">取消置顶</button>
                  </figure>
                </div>
              </div>

              <div v-if="!picShown.length" class="mc-empty">
                <b>{{ pics.length ? (pinnedPics.length ? '下面的图都在置顶区了' : '没有匹配的图') : '墙上还没挂画' }}</b>
                <span>{{ pics.length ? '换个关键词试试。' : '点右上角「上传」自己挑几张，也可以让她画一张再收进来。' }}</span>
              </div>
              <!-- 平时拖一下：旁边的卡被挤开，松手又被那股「想整齐」的力吸回网格。
                   右键＝彩蛋「自由摆放」，这时拖到哪就留在哪（关掉面板即归位） -->
              <div v-else class="mc-pic-wall" :class="{ free: freeMode }" ref="picWall" :style="{ height: picWallH + 'px' }"
                   @dragover.prevent @drop.prevent="onWallDrop"
                   @contextmenu="toggleFree">
                <i v-if="freeMode" class="mc-free-tip">自由摆放中 · 拖到哪留到哪 · 右键退出</i>
                <figure v-for="p in picSorted" :key="p.id" class="mc-frame"
                        :class="{ 'is-ava': p.kind === 'avatar', 'has-kind': !!p.kind, dragging: dragPic === p.id }"
                        :style="frameStyle(p)"
                        @pointerdown="picDown($event, p)"
                        @click="picClick($event, p)">
                  <span v-if="p.kind" class="mc-frame-kind" :class="p.kind">{{ p.kind === 'avatar' ? '头像' : '形象' }}</span>
                  <img v-if="(p.thumbUrl || p.url) && !badPics[p.id]" :src="p.thumbUrl || p.url" :alt="p.title" decoding="async" draggable="false"
                       @load="noteAr(p, $event)"
                       :style="{ objectPosition: pct(p.fx) + '% ' + pct(p.fy) + '%' }" @error="markBad(p)">
                  <div v-else class="mc-frame-bad">
                    <b>{{ badPics[p.id] ? '图片失效' : '加载中…' }}</b>
                    <em v-if="badPics[p.id]">右上角 × 取下重挂</em>
                  </div>
                  <span v-if="p.expo === true" class="mc-frame-expo-badge" title="展览中：所有伙伴都能看到">展</span>
                  <figcaption>
                    <b>{{ p.title }}</b>
                    <em class="mc-frame-sub">
                      <span>{{ p.compName }} · {{ fmtShort(p.createdAt) }}</span>
                      <label class="mc-expo" :class="{ on: expoShown(p) }"
                             title="勾上＝所有伙伴都能看；不勾＝只有归属角色能看"
                             @click.stop @pointerdown.stop>
                        <input type="checkbox" :checked="expoShown(p)" @change.stop="toggleExpo(p)">
                        <span>展览</span>
                      </label>
                    </em>
                  </figcaption>
                  <button type="button" class="mc-frame-pin" :class="{ on: p.pin }"
                          :title="p.pin ? '取消置顶' : '置顶（窗口够宽时按原尺寸显示）'" @click.stop="togglePin(p)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 2h6l-.7 4.6 3.2 3.1v2.1H6.5V9.7l3.2-3.1L9 2z"/><path d="M11.1 12h1.8v9.4a.9.9 0 0 1-1.8 0V12z"/></svg></button>
                  <button type="button" class="mc-frame-edit" title="改名字" @click.stop="editPicTitle(p)">✎</button>
                  <button type="button" class="mc-frame-del" title="从墙上取下" @click.stop="delPic(p)">×</button>
                </figure>
              </div>
            </div>

            <!-- 概况 -->
            <div v-show="tab==='overview'" class="mc-ov">
              <div class="mc-ov-total">
                <div class="mc-ov-total-l"><b>{{ favs.length + pics.length }}</b><span>件留存</span></div>
                <div class="mc-ov-total-r">
                  <div class="mc-ov-jump" @click="tab='fav'"><b>{{ favs.length }}</b><span>收藏</span></div>
                  <div class="mc-ov-jump" @click="tab='pic'"><b>{{ pics.length }}</b><span>画墙</span></div>
                  <div><b>{{ roleStats.length }}</b><span>角色</span></div>
                  <div><b>{{ convCount }}</b><span>会话</span></div>
                </div>
              </div>
              <div class="mc-ov-sec">按角色</div>
              <div class="mc-ov-roles" v-if="roleStats.length">
                <div v-for="r in roleStats" :key="'r'+r.key" class="mc-ov-role" :style="{ '--rc': r.color }">
                  <div class="mc-ov-top"><i></i><b>{{ r.name }}</b><em>{{ r.fav + r.pic }} 件</em></div>
                  <div class="mc-ov-meta"><span>收藏 {{ r.fav }} · 画墙 {{ r.pic }}</span><span>{{ r.last }}</span></div>
                  <div class="mc-ov-last">最近 {{ r.lastTitle }}</div>
                  <div class="mc-ov-bar"><i :style="{ width: r.pct + '%' }"></i></div>
                </div>
              </div>
              <div v-else class="mc-ov-none">还没有角色留下过东西</div>
            </div>
          </div>
        </div>

        <!-- 画墙：点图放大 -->
        <div v-if="picView" class="mc-picview" @click="picView = null" @wheel.prevent="pvWheel">
          <div class="mc-pv-stage" :class="{ grabbing: pvDrag && pvDrag.moved }"
               :style="{ transform: 'translate(' + pvX + 'px,' + pvY + 'px) scale(' + pvZoom + ')' }">
            <img :src="picView.url || picView.thumbUrl" :alt="picView.title" class="mc-pv-img" ref="pvImg"
                 @load="measurePv"
                 @click.stop @dblclick.stop="pvToggle"
                 @pointerdown.stop.prevent="pvDown" @pointermove="pvMove" @pointerup="pvUp" @pointercancel="pvUp"
                 @auxclick.prevent>
          </div>
          <div class="mc-picview-cap" @click.stop>
            <input v-if="pvEditTitle" ref="pvTitleIn" class="mc-pv-title-in" v-model="pvTitleDraft"
                   maxlength="60" placeholder="给这张图起个名字"
                   @keydown.enter.prevent="pvSaveTitle" @keydown.esc.prevent="pvCancelTitle" @blur="pvSaveTitle">
            <b v-else class="mc-pv-title" title="点一下改名字" @click.stop="pvStartTitle">{{ picView.title }}<i>✎</i></b>
            <input v-if="pvEditNote" ref="pvNoteIn" class="mc-pv-title-in mc-pv-note-in" v-model="pvNoteDraft"
                   maxlength="200" placeholder="给这张图写一句备注"
                   @keydown.enter.prevent="pvSaveNote" @keydown.esc.prevent="pvCancelNote" @blur="pvSaveNote">
            <em v-else class="mc-pv-note" title="点一下改备注" @click.stop="pvStartNote">{{ picView.note || '点一下写备注 ✎' }}</em>
            <em class="mc-pv-meta">{{ picView.compName }} · {{ fmtShort(picView.createdAt) }}</em>
            <label class="mc-pv-expo" :class="{ on: expoShown(picView) }"
                   title="勾上＝所有伙伴都能看；不勾＝只有归属角色能看" @click.stop>
              <input type="checkbox" :checked="expoShown(picView)" @change.stop="toggleExpo(picView)">
              <span>展览（所有伙伴都能看）</span>
            </label>
          </div>
          <!-- 显式缩放：滚轮/双击之外，给一组能点的按钮，别让人靠猜 -->
          <!-- 工具条：ⓘ 归属/标记收进圆叹号弹窗，撤背景也搬进去；条上只留三个动作 -->
          <div class="mc-pv-side" @click.stop>
            <button type="button" class="mark-btn" :class="{ on: pvKind || picView.pin }"
                    title="归属与标记：这张图是谁的什么" @click.stop="pvOpenSel('mark')">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.7"/>
                <rect x="11.05" y="6.4" width="1.9" height="7.2" rx=".95" fill="currentColor"/>
                <circle cx="12" cy="16.6" r="1.3" fill="currentColor"/>
              </svg>
              <i class="car" :class="{ up: pvSelMenu === 'mark' }">▾</i>
            </button>
            <button type="button" class="bgbtn" :class="{ on: picView.pin }" @click="togglePin(picView)"
                    :title="picView.pin ? '取消置顶' : '放到画墙最上面，窗口够宽时按原尺寸显示'">{{ picView.pin ? '取消置顶' : '置顶' }}</button>
            <button type="button" class="bgbtn" @click="pvSetBg" title="选一个会话，把这张图铺到它后面">设为会话背景…</button>
            <input class="rng" type="range" min="4" max="60" step="1" v-model.number="pvOpacity" @input="pvBgOpacity" title="背景透明度">
            <em class="pct">{{ pvOpacity }}%</em>

            <!-- 圆叹号弹窗：归属标记 + 撤背景，都住这里 -->
            <div v-if="pvSelMenu === 'mark'" class="mc-mark-pop" @click.stop>
              <div class="mp-sec">这张图是</div>
              <div class="mp-pills">
                <button v-for="o in [{v:'',t:'普通图'},{v:'figure',t:'角色形象'},{v:'avatar',t:'角色头像'}]" :key="o.v"
                        type="button" class="mp-pill" :class="{ on: pvKind === o.v }" @click="markKind(o.v)">{{ o.t }}</button>
              </div>
              <div class="mp-sec">归属角色{{ pvKind ? '' : '（选了会写进归属，不用先选形象/头像）' }}</div>
              <div class="mp-roles">
                <button type="button" class="mp-role" :class="{ on: !pvRole }" @click="markRole('')">不归属</button>
                <button v-for="c in comps" :key="c.id" type="button" class="mp-role" :class="{ on: c.id === pvRole }"
                        @click="markRole(c.id)"><i v-if="c.color" :style="{ background: c.color }"></i><span>{{ c.name || '未命名角色' }}</span></button>
              </div>
              <div class="mp-sep"></div>
              <button type="button" class="mp-clear" @click="pvClearBg(); pvSelMenu = ''">从当前会话撤销背景</button>
            </div>
          </div>
          <div class="mc-pv-tools" @click.stop>
            <button type="button" title="缩小" @click.stop="pvStep(-1)">−</button>
            <span>{{ Math.round(pvZoom * 100) }}%</span>
            <button type="button" title="放大" @click.stop="pvStep(1)">＋</button>
            <button type="button" class="wide" title="适应屏幕" @click.stop="pvFit">适应</button>
            <button type="button" class="wide" title="原始像素大小" @click.stop="pvOne">1:1</button>
          </div>
          <span class="mc-pv-zoom">滚轮缩放 · 左键/中键拖动平移 · 双击 1x / 2.4x</span>
          <button type="button" class="mc-picview-x" title="关闭" @click.stop="picView = null">×</button>
        </div>

        <!-- 设为会话背景：先问铺到哪个会话。左键勾选，右键＝从那个会话撤销 -->
        <div v-if="bgPick" class="mc-bgpick" @click.self="bgPick = false" @contextmenu.prevent>
          <div class="mc-bgpick-box">
            <div class="mc-bgpick-head">
              <b>铺到哪些会话</b>
              <span>左键勾选 · 右键从该会话撤销 · 透明度 {{ pvOpacity }}%</span>
            </div>
            <div class="mc-bgpick-list">
              <div v-for="c in convList" :key="c.id" class="mc-bgpick-row"
                   :class="{ on: !!bgSel[c.id] }"
                   @click="bgToggle(c.id)"
                   @contextmenu.prevent="bgClearFor(c.id)">
                <i class="ck">{{ bgSel[c.id] ? '✓' : '' }}</i>
                <b>{{ c.title || '未命名会话' }}</b>
                <em v-if="bgHas(c.id)">已有背景</em>
              </div>
            </div>
            <div class="mc-bgpick-foot">
              <button type="button" class="ok" @click="bgApply">设为背景{{ bgSelCount() ? '（' + bgSelCount() + '）' : '' }}</button>
            </div>
          </div>
        </div>

        <!-- 收藏：看全文（整张卡染成角色色） -->
        <div v-if="favView" class="mc-picview" @click="favView = null">
          <div class="mc-favview-card" :style="{ '--rc': favView.compColor || 'var(--primary)' }" @click.stop>
            <header>
              <b>{{ favView.compName }}</b>
              <em>{{ fmtShort(favView.createdAt) }}<template v-if="favView.convTitle"> · {{ favView.convTitle }}</template></em>
              <button type="button" class="mc-picview-x" title="关闭" @click.stop="favView = null">×</button>
            </header>
            <p>{{ favView.text }}</p>
            <div v-if="favView.note" class="mc-favview-note">{{ favView.note }}</div>
            <div v-if="favView.tags && favView.tags.length" class="mc-favview-tags">
              <span v-for="t in favView.tags" :key="t">{{ t }}</span>
            </div>
          </div>
        </div>

        <div v-if="toastMsg" class="mc-toast">{{ toastMsg }}</div>
      </div>`,
    }).mount('#mc-root');
  }

  /* ---------------- 注册 ---------------- */
  AE.register({
    id: 'mindcore',
    name: 'Mindcore · 心核收藏',
    version: '2.2.1',
    desc: 'AI 与你的留存库：收藏（横向卡片，右端胶带写日期与会话来源）+ 画墙（图片，标题由 AI 自己起，点开可拖四角放大 / 滚轮缩放 / 拖动平移 / 改名改备注 / 勾选展览）。画墙每张图可勾「展览」：勾上所有伙伴都能看，不勾只有归属角色能看；伙伴还能把图真正送进视野（look）。收藏默认只归写它的角色所有，别的伙伴要看需本人授权（mindcore_share）或先申请（mindcore_ask）',
    config: [
      { key: 'aiFav', name: 'AI 可收藏（回复快照）', type: 'boolean', default: true },
      { key: 'aiPic', name: 'AI 可收图（画墙）', type: 'boolean', default: true },
    ],
    tools,
    /* 把「抽屉里有什么」告诉这个角色——不给这行，她根本不知道自己有东西可翻。
       画墙全墙可见；收藏只看得到自己的 + 别人明确授权给她的；另外把待她决定的查看请求带出来。 */
    sysNote(comp) {
      try {
        const cid = (comp && comp.id) || '';
        const raw = k => { try { const v = JSON.parse(localStorage.getItem(k) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } };
        const allFav = raw(FAV_KEY);
        const allPic = raw(PIC_KEY);
        if (!allFav.length && !allPic.length) return '';

        const mineOf = arr => arr.filter(x => x && (!x.compId || x.compId === cid));
        const otherOf = arr => arr.filter(x => x && x.compId && x.compId !== cid);
        const shares = loadShare();
        const favs = mineOf(allFav).concat(otherOf(allFav).filter(x => canView(x, cid, 'fav', shares)));
        const pics = mineOf(allPic).concat(otherOf(allPic).filter(x => canView(x, cid, 'pic', shares)));

        const ago = ts => {
          const d = Math.max(0, Date.now() - (Number(ts) || 0));
          const h = Math.floor(d / 3600000);
          if (h < 1) return '刚刚';
          if (h < 24) return h + ' 小时前';
          return Math.floor(h / 24) + ' 天前';
        };
        const brief = (s, n) => {
          s = String(s || '').replace(/\s+/g, ' ').trim();
          return s.length > (n || 18) ? s.slice(0, n || 18) + '…' : s;
        };
        const newest = arr => arr.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];

        const segs = [];
        if (favs.length) segs.push('收藏 ' + favs.length + ' 条（最近「' + brief(newest(favs).text) + '」，' + ago(newest(favs).createdAt) + '）');
        if (pics.length) segs.push('画墙' + pics.length + ' 张（最近「' + (brief(newest(pics).title) || '未命名') + '」，' + ago(newest(pics).createdAt) + '）');
        if (!segs.length) return '';

        const parts = ['【心核】你的抽屉里有：' + segs.join('；') + '。'];

        /* 让 AI 知道自己长什么样：画墙上标了「形象 / 头像」且属于它的那几张 */
        const mineKinds = pics.filter(x => x && x.roleId && x.roleId === cid && x.kind);
        if (mineKinds.length) {
          const nf = mineKinds.filter(x => x.kind === 'figure').length;
          const na = mineKinds.filter(x => x.kind === 'avatar').length;
          const what = [];
          if (nf) what.push('形象 ' + nf + ' 张');
          if (na) what.push('头像 ' + na + ' 张');
          parts.push('画墙上有你自己的' + what.join('、') + '（标题带〔形象〕〔头像〕标记）——'
            + '这就是你现在的样子。要看就 mindcore_pic_list({kind:"mine"})；TA 问「你长什么样」时照它说，别凭空编。');
        }

        const granters = [];
        for (const s of loadShare()) {
          if (!cid || s.ownerId === cid) continue;
          if (s.targetId && s.targetId !== cid) continue;
          const n = s.ownerName || nameOfComp(s.ownerId) || '一位伙伴';
          if (granters.indexOf(n) < 0) granters.push(n);
        }
        if (granters.length) {
          parts.push('另外 ' + granters.join('、') + ' 授权了你看她们的东西，可以直接读（mindcore_fav_list / mindcore_pic_list）。');
        }

        const asks = loadAsk();
        const pending = asks.filter(a => a.toId === cid && a.status === 'pending');
        for (const a of pending.slice(0, 3)) {
          parts.push('【待你决定】' + (a.fromName || '一位伙伴') + ' 想看你的' + SCOPE_LABEL[a.scope]
            + (a.reason ? '：「' + brief(a.reason, 60) + '」' : '')
            + ' —— 同意就用 mindcore_share({to:"' + (a.fromName || '') + '", scope:"' + a.scope + '"}）；不想给就放着别管。');
        }

        let touched = false;
        for (const a of asks) {
          if (a.fromId !== cid || a.status !== 'ok' || a.notified) continue;
          a.notified = true; touched = true;
          parts.push('【已通过】你向 ' + (a.toName || '对方') + ' 申请的' + SCOPE_LABEL[a.scope] + '已经同意了，现在可以直接读。');
        }
        if (touched) saveAsk(asks);

        parts.push('工具：mindcore_fav_list（收藏：自己的 + 别人授权给你的）/ mindcore_pic_list（画墙：勾了「展览」的图谁都能看，'
          + '没勾的只有归属角色能看）。想过目画面就传 look:true，图会真的送进你眼里（一次最多 4 张），别只读标题瞎猜；'
          + '收藏要看别人的，得先得到授权（mindcore_ask 申请）。');
        return parts.join('\n');
      } catch (e) { return ''; }
    },
    /* 供聊天页「收藏这条」按钮调用——不经过 AI，直接把这段原文存成快照 */
    favFromMessage(p) {
      p = p || {};
      const text = String(p.text || '').trim();
      if (!text) return { ok: false, msg: '这条没有文字可收藏' };
      const list = loadFav();
      if (list.find(x => x.text === text)) return { ok: false, msg: '这条已经在收藏里了' };
      const e = normFav({
        id: uid(),
        compId: p.compId || '', compName: p.compName || 'AI', compColor: p.compColor || '',
        convId: p.convId || '', convTitle: p.convTitle || '', msgId: p.msgId || '',
        text, note: p.note || '', tags: p.tags, who: p.who === 'ai' ? 'ai' : 'user',
        createdAt: Date.now(),
      });
      if (!e) return { ok: false, msg: '内容为空，没存成' };
      list.push(e);
      saveFav(list);
      AE.log('收藏了一条消息（共 ' + list.length + ' 条）', 'info');
      if (app) app.favs = loadFav();
      return { ok: true, n: list.length };
    },
    async picFromMessage(p) {
      p = p || {};
      const url = String(p.url || '').trim();
      if (!url) return { ok: false, msg: '没有图片地址' };
      const list = loadPic();
      if (list.find(x => x.url === url || (x.srcKey && x.srcKey === picKey(url)))) return { ok: false, msg: '这张已经在画墙上了' };
      const e = normPic({
        id: uid(),
        compId: p.compId || '', compName: p.compName || 'AI', convId: p.convId || '',
        convTitle: p.convTitle || '', msgId: p.msgId || '', url,
        title: String(p.title || '').trim() || '未命名', note: p.note || '', tags: p.tags,
        /* 从会话里手动挂上来的图默认展览 */
        expo: p.expo === false ? false : true,
        createdAt: Date.now(),
      });
      if (!e) return { ok: false, msg: '地址无效' };
      list.push(e);
      await savePic(list);
      AE.log('画墙新增一张图（共 ' + list.length + ' 张）', 'info');
      if (app) app.refresh();
      return { ok: true, n: list.length };
    },
    onLoad() {
      try { LEGACY_POS_KEYS.forEach(k => localStorage.removeItem(k)); } catch (e) { }
      migratePic();   // 老数据的 base64 也要搬进资源库，别继续占着 localStorage
      AE.addShrineItem({ key: 'mindcore', pluginId: 'mindcore', label: '心核收藏', icon: 'book', run: openUI });
      dropLegacyTasks();
      AE.log('Mindcore 工具 ' + tools.length + ' 个：' + tools.map(t => t.name.replace(/^mindcore_/, '')).join(' / '));
    },
  });
})();
