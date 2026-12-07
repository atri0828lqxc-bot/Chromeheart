/* ===== 通用工具 ===== */
const Util = {
  /* 构建标识：首页 logo 下方常显，用于确认电脑端跑的是哪一版（改动代码时同步更新） */
  VER: 'v2026.12.07 · r346',
  uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 9); },
  now() { return Date.now(); },

  /* ===== 画图定位器：把 /画 与 draw_image 的每一步追加到 bootlog/img-trace.log =====
     · 只记结构化摘要（模型、参数、引用图、接口返回形态、耗时、错误），不记图片字节
     · 走桌面版的本地写文件接口（允许目录 C:\ChromeHeart\bootlog），失败就静默丢掉 */
  imgTrace: {
    t0: 0, tag: '', lines: [],
    begin(tag) { this.t0 = Date.now(); this.tag = tag; this.lines = []; this.add('BEGIN ' + tag); },
    add(msg, extra) {
      const dt = this.t0 ? ((Date.now() - this.t0) / 1000).toFixed(2) + 's ' : '';
      let s = dt + msg;
      if (extra !== undefined) {
        try {
          const j = JSON.stringify(extra);
          s += ' ' + (j && j.length > 1200 ? j.slice(0, 1200) + '…' : j);
        } catch (e) { s += ' [unserializable]'; }
      }
      this.lines.push(s);
    },
    async end(ok, note) {
      if (note) this.add('END ' + (ok ? 'OK' : 'FAIL') + ' ' + note);
      else this.add('END ' + (ok ? 'OK' : 'FAIL'));
      const head = '===== ' + new Date().toISOString() + '  ' + this.tag + '  ' + (ok ? 'OK' : 'FAIL') +
        '  (' + ((Date.now() - this.t0) / 1000).toFixed(2) + 's) =====';
      const body = head + '\n' + this.lines.join('\n') + '\n\n';
      /* 桌面版本地接口只放行 桌面 / E:\Gallery 两个目录，先桌面，写不进去再换一个 */
      const targets = this.file ? [this.file] : [
        { p: 'img-trace.log', r: [] },   // 路径脱敏：日志里把具体目录抹成占位
        { p: 'E:\\Gallery\\img-trace.log', r: ['E:\\Gallery'] },
      ];
      for (const t of targets) {
        try {
          if (typeof API === 'undefined' || !API.localWrite) return;
          const res = await API.localWrite(t.p, body, true, t.r);
          if (res && res.ok) { this.file = t; return; }
        } catch (e) { /* 试下一个 */ }
      }
    },
  },

  fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts), n = new Date();
    const sameDay = d.toDateString() === n.toDateString();
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    if (sameDay) return hm;
    if (d.getFullYear() === n.getFullYear()) return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  },
  fmtDate(ts) {
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${d.getDate()}`;
  },
  fmtNum(n) {
    if (n == null) return '0';
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(Math.round(n));
  },

  /** 错误分类：超时 / 余额不足 / 密钥无效 / 限流 / 服务故障 / 网络不通 */
  errKind(err) {
    if (err && (err.name === 'AbortError' || err.name === 'TimeoutError')) return '超时';
    const m = String((err && err.message) || '');
    /* 余额不足也会回 429，但含义完全不同，必须先判 */
    if (/insufficient[\s_-]*(balance|quota|credit)|balance is|余额|欠费|quota exceeded/i.test(m)) return '余额不足';
    if (/HTTP 40[13]/.test(m)) return '密钥无效';
    if (/HTTP 402/.test(m)) return '余额不足';
    if (/HTTP 429/.test(m)) return '触发限流';
    if (/HTTP 5\d\d/.test(m)) return '服务故障';
    if (/Failed to fetch|NetworkError|ERR_CONNECTION|ERR_.*/.test(m)) return '网络不通';
    /* 兜底不再截断：API 层已经把上游回包限在 400 字，这里再切 50 字只会把
       关键原因（比如 Gemini 的 400 说明）切掉，用户看到的就剩半句 "You can" */
    return m || '未知错误';
  },

  /** 给人看的一句话：错在哪 + 该动哪里 */
  errAdvice(err) {
    const kind = this.errKind(err);
    const map = {
      '余额不足': '通道账号没钱了 —— 去「模型簇」给这个通道充值，或在底部把模型换成别的通道',
      '密钥无效': 'Key 无效或没有这个模型的权限 —— 换一张 Key，或换通道',
      '触发限流': '请求被限流 —— 等一分钟再来，或换一个通道/模型',
      '服务故障': '上游服务异常 —— 稍等重试，或换通道',
      '网络不通': '连不上这个通道 —— 检查网络/代理，或换通道',
      '超时': '太久没有响应 —— 换个快一点的模型，或把超时调大',
    };
    return map[kind] ? kind + '：' + map[kind] : kind;
  },

  /** 粗略估算 token：CJK 字符约 1 token/字，其他约 4 字符/token */
  estTokens(text) {
    if (!text) return 0;
    const cjk = (String(text).match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
    const other = String(text).length - cjk;
    return cjk + Math.ceil(other / 4);
  },

  /** 默认头像：名字首字符（中文取首字，英文取首字母大写） */
  avatarChar(name) {
    const s = (name || '?').trim();
    const ch = s ? [...s][0] : '?';
    return /[a-z]/.test(ch) ? ch.toUpperCase() : ch;
  },
  /** 首字符渐变圆底样式（基于主题色派生明暗两档） */
  avatarGrad(color) {
    const c = (color || '#5b8cff').replace('#', '');
    const n = parseInt(c.length === 3 ? c.split('').map(x => x + x).join('') : c, 16) || 0x5b8cff;
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    const mix = (v, t) => Math.round(v + (255 - v) * t);
    const lite = `rgb(${mix(r, .38)},${mix(g, .38)},${mix(b, .38)})`;
    const base = `rgb(${mix(r, .06)},${mix(g, .06)},${mix(b, .06)})`;
    return { background: `linear-gradient(135deg, ${lite}, ${base})`, color: '#fff' };
  },
  pluginColor(plugin) {
    const key = String(plugin && (plugin.id || plugin.name) || 'plugin');
    let h = 0;
    for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) % 360;
    return {
      background: `hsla(${h}, 78%, 88%, .9)`,
      color: `hsl(${h}, 62%, 30%)`,
      accent: `hsl(${h}, 72%, 58%)`,
    };
  },
  /**
   * AstrBot 同款上下文截断：从最新往回在 token 预算内保留消息，
   * 丢弃最旧内容；至少保留最近一轮（2 条），并去掉开头不成对的 assistant。
   * @param {Array} all 按时间正序的消息列表
   * @param {number} budget 历史可用 token 预算
   * @param {Function} cost 单条消息 token 成本
   */
  trimHistory(all, budget, cost) {
    const history = [];
    let acc = 0;
    for (let i = all.length - 1; i >= 0; i--) {
      const m = all[i];
      const t = cost ? cost(m) : (m.tokens || Util.estTokens(m.content || ''));
      if (acc + t > budget && history.length >= 2) break;
      acc += t;
      history.unshift(m);
    }
    if (history.length && history[0].role === 'assistant') history.shift();
    return history;
  },

  escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  },

  /** 轻量 Markdown 渲染（标题/粗斜体/行内码/代码块/列表/引用/表格/链接/分隔线） */
  md(src) {
    if (!src) return '';
    src = String(src);
    // 1. 抽出围栏代码块
    const codeBlocks = [];
    src = src.replace(/```([\w+-]*)[ \t]*\r?\n?([\s\S]*?)(?:```|$)/g, (m, lang, code) => {
      codeBlocks.push({ lang, code });
      return '\x00CB' + (codeBlocks.length - 1) + '\x00';
    });

    // 2. 行级解析
    const lines = src.split(/\r?\n/);
    let html = '', listStack = null, para = [], inQuote = false, tableBuf = null;

    const flushPara = () => {
      if (para.length) { html += '<p>' + para.map(Util._inline).join('<br>') + '</p>'; para = []; }
    };
    const closeList = () => { if (listStack) { html += `</${listStack.tag}>`; listStack = null; } };
    const closeQuote = () => { if (inQuote) { html += '</blockquote>'; inQuote = false; } };
    const flushTable = () => {
      if (!tableBuf) return;
      const rows = tableBuf.filter(r => !/^\s*\|?[\s:|-]+\|?\s*$/.test(r));
      const cells = rows.map(r => r.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(c => c.trim()));
      if (cells.length) {
        html += '<table><thead><tr>' + cells[0].map(c => `<th>${Util._inline(c)}</th>`).join('') + '</tr></thead><tbody>';
        for (let i = 1; i < cells.length; i++)
          html += '<tr>' + cells[i].map(c => `<td>${Util._inline(c)}</td>`).join('') + '</tr>';
        html += '</tbody></table>';
      }
      tableBuf = null;
    };
    const openList = (tag) => {
      if (listStack && listStack.tag !== tag) closeList();
      if (!listStack) { html += `<${tag}>`; listStack = { tag }; }
    };

    for (const rawLine of lines) {
      const line = rawLine;
      const trimmed = line.trim();

      if (/^\s*\|.*\|\s*$/.test(line)) { flushPara(); closeQuote(); tableBuf = tableBuf || []; tableBuf.push(line); continue; }
      flushTable();

      if (!trimmed) { flushPara(); closeList(); closeQuote(); continue; }

      let m;
      if ((m = trimmed.match(/^(#{1,6})\s+(.+)$/))) {
        flushPara(); closeList(); closeQuote();
        const lv = m[1].length;
        html += `<h${lv} style="font-size:${18 - lv * 1.6}px;margin:10px 0 6px">${Util._inline(m[2])}</h${lv}>`;
        continue;
      }
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) { flushPara(); closeList(); closeQuote(); html += '<hr>'; continue; }
      if ((m = trimmed.match(/^>\s?(.*)$/))) {
        flushPara(); closeList();
        if (!inQuote) { html += '<blockquote>'; inQuote = true; }
        html += '<p>' + Util._inline(m[1]) + '</p>';
        continue;
      }
      closeQuote();
      if ((m = trimmed.match(/^[-*+]\s+(.+)$/))) { flushPara(); openList('ul'); html += `<li>${Util._inline(m[1])}</li>`; continue; }
      if ((m = trimmed.match(/^\d+[.)]\s+(.+)$/))) { flushPara(); openList('ol'); html += `<li>${Util._inline(m[1])}</li>`; continue; }
      closeList();
      para.push(trimmed);
    }
    flushPara(); closeList(); closeQuote(); flushTable();

    // 3. 回填代码块
    html = html.replace(/\x00CB(\d+)\x00/g, (m, i) => {
      const b = codeBlocks[+i];
      return `<pre><code data-lang="${b.lang || ''}">${Util.escapeHtml(b.code.replace(/\n$/, ''))}</code></pre>`;
    });
    return html;
  },

  _inline(s) {
    s = Util.escapeHtml(s);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    /* 图片先行：模型自己画的图常常以「裸图片直链」或「[图片](url)」形式返回，
     * 不处理的话界面上只是一串可点的链接、点一下浏览器直接下载。这里统一转成 <img>：
     * ① ![alt](url|data:) ② [文字](图片直链) ③ 裸的图片直链 ④ 其余才是普通链接 */
    const IMG_EXT = String.raw`\.(?:jpg|jpeg|png|webp|gif|avif|bmp)(?:\?[^\s)]*)?(?:#[^\s)]*)?`;
    const isImgUrl = (u) => new RegExp(IMG_EXT + '$', 'i').test(u);
    const imgTag = (src, alt) => `<img class="md-img" src="${src}" alt="${alt || ''}"${src.startsWith('data:') ? '' : ' loading="lazy"'} title="点开看大图">`;

    /* 上游会在图片后面附一个 `_957` 之类的编号（同一数字会出现在不同时间的多条上，
       与尺寸/token 都无关），渲染时顺手吃掉，别让它变成正文里的一串乱码 */
    s = s.replace(/!\[([^\]]*)\]\(((?:https?:\/\/|data:image\/)[^)\s]+)\)(?:_\d{1,6})?/g, (m0, alt, src) => imgTag(src, alt));
    /* 上游也会用不带感叹号的 `[image](url)_956` 返回图片，尾缀同样要吃掉；
       但普通链接后面跟的数字可能是有意义的，所以只在「渲染成图片」时剥离 */
    s = s.replace(/\[([^\]]*)\]\(((?:https?:\/\/)[^)\s]+)\)(?:_(\d{1,6}))?/g,
      (m0, alt, src, tail) => isImgUrl(src)
        ? imgTag(src, alt)
        : `<a href="${src}" target="_blank" rel="noopener">${alt || src}</a>` + (tail ? '_' + tail : ''));
    s = s.replace(/(^|[\s(])((?:https?:\/\/)[^\s<)]+)/g, (m0, pre, url) => {
      const clean = url.replace(/[.,;:!?、]+$/, '');
      return pre + (isImgUrl(clean)
        ? imgTag(clean, '')
        : `<a href="${clean}" target="_blank" rel="noopener">${clean}</a>`);
    });
    return s;
  },

  download(filename, text, mime = 'application/json') {
    const blob = new Blob([text], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  },

  copy(text) {
    if (navigator.clipboard && window.isSecureContext !== false) {
      return navigator.clipboard.writeText(text).catch(() => Util._copyFallback(text));
    }
    return Promise.resolve(Util._copyFallback(text));
  },
  _copyFallback(text) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    ta.remove();
  },

  debounce(fn, ms) {
    let t = null, ctx = null, args = null, queued = null, inflight = Promise.resolve();
    const runQueued = () => {
      if (!queued) return;
      const job = queued;
      queued = null;
      const callCtx = ctx, callArgs = args;
      ctx = args = null;
      inflight = inflight.catch(() => {}).then(() => fn.apply(callCtx, callArgs));
      inflight.then(job.resolve, job.reject);
    };
    const debounced = function (...nextArgs) {
      ctx = this;
      args = nextArgs;
      if (!queued) {
        let resolve, reject;
        const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
        queued = { promise, resolve, reject };
      }
      clearTimeout(t);
      t = setTimeout(() => { t = null; runQueued(); }, ms);
      return queued.promise;
    };
    debounced.pending = () => !!t || !!queued;
    debounced.flush = function () {
      if (t) { clearTimeout(t); t = null; runQueued(); }
      return inflight;
    };
    return debounced;
  },

  truncate(s, n = 30) {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n) + '…' : s;
  },

  /* ================= 本地媒体库（边下边听） =================
     E:\MusicLibrary\media_vault.py 常驻 8085。
     远端直链先交给它：它起线程把字节写本地盘，同时按 Range 往回吐。
     播放器读的是 127.0.0.1 —— 没有防盗链、没有跨域、没有 24h 过期。
     下载完自动转正成「歌手 - 歌名.ext」，下次直接播本地文件。

     id = FNV-1a 32bit(utf8 url)，跟服务端同一套算法，
     所以前端不用等 /pull 的回包，自己就能算出 id 去查进度。 */
  VAULT_PORT: 8085,
  _vaultAlive: null,        // null 未探测 / true 可用 / false 不可用
  _vaultChecked: 0,

  fnv(s) {
    const bytes = new TextEncoder().encode(String(s || ''));
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) {
      h ^= bytes[i];
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
  },
  b64u(s) {
    const bytes = new TextEncoder().encode(String(s == null ? '' : s));
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  /* 这个地址值不值得进本地库：HLS 清单 / 内联数据 / 已是本机服务都不走 */
  vaultWants(url) {
    if (!url || !/^https?:\/\//i.test(url)) return false;
    if (/\.m3u8(\?|#|$)/i.test(url)) return false;
    if (/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/i.test(url)) return false;
    return true;
  },
  vaultOn() {
    const now = Date.now();
    /* 刚确认挂了就先别用，1 分钟后再探一次，避免每条消息都白等一次连接失败 */
    if (this._vaultAlive === false && now - this._vaultChecked < 60000) return false;
    if (this._vaultAlive == null || now - this._vaultChecked > 300000) this.probeVault();
    return this._vaultAlive !== false;
  },
  probeVault() {
    this._vaultChecked = Date.now();
    fetch('http://127.0.0.1:' + this.VAULT_PORT + '/health', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => { this._vaultAlive = !!(j && j.ok); })
      .catch(() => { this._vaultAlive = false; });
  },
  vaultDead() {
    this._vaultAlive = false;
    this._vaultChecked = Date.now();
  },
  vaultStreamUrl(url, meta) {
    const m = meta || {};
    const q = ['u=' + this.b64u(url)];
    /* 防盗链：页面地址当 Referer 最准（B站/QQ音乐认这个）；没有就让服务端按域名猜 */
    const ref = m.page || m.referer || '';
    if (ref) q.push('r=' + this.b64u(ref));
    if (m.title) q.push('t=' + this.b64u(m.title));
    if (m.artist) q.push('a=' + this.b64u(m.artist));
    const n = m.filename || m.name || '';
    if (n) q.push('n=' + this.b64u(n));
    return 'http://127.0.0.1:' + this.VAULT_PORT + '/stream?' + q.join('&');
  },
  vaultStatus(url) {
    return fetch('http://127.0.0.1:' + this.VAULT_PORT + '/status?id=' + this.fnv(url), { cache: 'no-store' })
      .then((r) => r.json());
  },

  /* ---- 媒体装载：给 <audio>/<video> 一个地址，HLS 清单走 hls.js，其余直接赋 src ----
     Chromium（WebView2）原生不认 .m3u8，直接用 src 只会报「格式不支持」；
     这里在 vendor/hls.min.js 存在时接管，缺失则退回原生 src 并交由调用方处理错误。

     远端普通直链优先走本地媒体库（边下边听）：先落盘再播放，
     元素上记下 _vaultSrc 原始地址，出错时调用方可以一键退回直连。 */
  attachMedia(el, url, meta) {
    if (!el || !url) return false;
    this.detachMedia(el);
    const isHls = /\.m3u8(\?|#|$)/i.test(url);
    if (isHls && window.Hls && window.Hls.isSupported()) {
      try {
        const hls = new window.Hls({ enableWorker: false, lowLatencyMode: false });
        hls.loadSource(url);
        hls.attachMedia(el);
        el._hls = hls;
        el._hlsUrl = url;
        return true;
      } catch (e) { /* 落到下面的原生 src */ }
    }
    if (this.vaultWants(url) && this.vaultOn()) {
      el._vaultSrc = url;
      el._vaultMeta = meta || null;
      el.src = this.vaultStreamUrl(url, meta);
      el._hlsUrl = url;
      return true;
    }
    el.src = url;
    el._hlsUrl = url;
    return false;
  },
  detachMedia(el) {
    if (!el) return;
    if (el._hls) {
      try { el._hls.destroy(); } catch (e) { /* 已销毁 */ }
      el._hls = null;
    }
    // 释放旧的媒体句柄：attachMedia 会把 src 换成 blob:，不清理会一直占着连接
    try { el.removeAttribute('src'); el.load && el.load(); } catch (e) { /* 非媒体元素 */ }
  },

  /* ===== 带图访问：画图命名 + 按文件名搜图 =====
     画好的图由角色起一个文件名存进附件；之后角色想「带着这张图去访问」别人时，
     只给文件名，这里负责在「所有会话的图片附件 + 心核画墙」里把它找出来。 */
  /* ===== 墓碑删除 =====
     删一条消息不再从数组里拿走，只盖一个墓碑（m._del）。
     数据还躺在盘上，误删/写坏都还有窗口可救；真正抹掉要等落库时
     攒够门槛（DEAD_GATE）才动手，而且一次只清一批（DEAD_BATCH）——
     逐步覆盖，不是一刀切掉。清之前必须确认它已经在废纸篓里。 */
  DEAD_GATE: 15,     // 待清墓碑攒到这个数才允许物理覆盖
  DEAD_BATCH: 5,     // 每次最多覆盖这么多条
  DEAD_TTL: 24 * 60 * 60 * 1000,   // 攒不满门槛时，最老的墓碑过这个时间也放行（别永远赖着）
  isDead(m) { return !!(m && m._del); },
  liveOf(convOrMsgs) {
    const ms = Array.isArray(convOrMsgs) ? convOrMsgs : ((convOrMsgs && convOrMsgs.messages) || []);
    return ms.filter(m => m && !m._del);
  },
  liveCount(convOrMsgs) { return this.liveOf(convOrMsgs).length; },
  /** 给一批消息盖墓碑；已被盖过的跳过。返回本次新盖的数量 */
  markDead(msgs, ids, by) {
    const set = ids instanceof Set ? ids : new Set(ids || []);
    const at = Date.now();
    let n = 0;
    for (const m of msgs || []) {
      if (!m || !m.id || !set.has(m.id) || m._del) continue;
      m._del = { at, by: String(by || '') };
      n++;
    }
    return n;
  },
  /** 渐进物理覆盖。读不到废纸篓就一律不动——宁可留着，也不冒永久丢失的险 */
  async sweepDead(conv) {
    if (!conv || !Array.isArray(conv.messages)) return 0;
    const dead = conv.messages.filter(m => m && m._del);
    /* 攒够门槛，或者最老的那条已经躺够久（不然删剩十几条就永远清不掉、数据只涨不落） */
    const oldest = dead.reduce((a, m) => Math.min(a, (m._del && m._del.at) || Date.now()), Infinity);
    const dueByAge = dead.length > 0 && (Date.now() - oldest) > this.DEAD_TTL;
    if (dead.length < this.DEAD_GATE && !dueByAge) return 0;
    let inTrash;
    try { inTrash = new Set(((await DB.trashAll()) || []).map(t => t && t.msg && t.msg.id)); }
    catch (e) { return 0; }
    const miss = dead.filter(m => !inTrash.has(m.id));
    if (miss.length) {
      try { await DB.trashAdd(conv, miss.map(m => ({ idx: -1, msg: m }))); }
      catch (e) { return 0; }
      for (const m of miss) inTrash.add(m.id);
    }
    const drop = new Set(dead.filter(m => inTrash.has(m.id)).slice(0, this.DEAD_BATCH).map(m => m.id));
    if (!drop.size) return 0;
    /* 原地移除，不换数组引用：别的地方可能正拿着 conv.messages 的句柄 */
    for (let i = conv.messages.length - 1; i >= 0; i--) {
      if (drop.has(conv.messages[i] && conv.messages[i].id)) conv.messages.splice(i, 1);
    }
    return drop.size;
  },

  imgFileName(name, prompt) {
    let n = String(name || '').trim().replace(/[\\/:*?"<>|\r\n\t]/g, '').slice(0, 40);
    if (!n) n = String(prompt || '').trim().replace(/[\\/:*?"<>|\r\n\t]/g, '').slice(0, 16);
    if (!n) n = '画';
    if (!/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(n)) n += '.png';
    return n;
  },
  _imgKey(s) {
    return String(s || '').trim().toLowerCase()
      .replace(/\.(png|jpe?g|webp|gif|bmp|avif)$/i, '')
      .replace(/\s+/g, '');
  },
  /* 画墙原图的同步缓存：'seq:hash' → dataURL。
     画墙条目在 localStorage 里只存资源库引用（refSeq/refId），字节在 IndexedDB——
     不预热的话 allVisitImages 里画墙的图全是空 url，带图串门/画图引用永远「找不到图」。
     warmVisitImages 负责按需把字节搬进来（启动 + 每次发消息 + 挂墙后各预热一次） */
  _mcWallCache: new Map(),
  async warmVisitImages() {
    try {
      if (typeof DB === 'undefined' || !DB || !DB.assetBySeq) return;
      const pics = JSON.parse(localStorage.getItem('ae.mindcore.pic.v1') || '[]');
      for (const p of (Array.isArray(pics) ? pics : [])) {
        if (!p || p.url) continue;   // 有直链的条目不需要预热
        for (const [seq, hash] of [[p.refSeq, p.refId], [p.thumbSeq, p.thumbHash]]) {
          if (!seq && !hash) continue;
          const k = (seq || '') + ':' + (hash || '');
          if (this._mcWallCache.has(k)) break;   // 原图没了就退缩略图，缩略图命中即止
          let data = '';
          try {
            if (seq && DB.assetBySeq) { const a = await DB.assetBySeq(seq); data = (a && a.data) || ''; }
            if (!data && hash && DB._assetByHash) { const a = await DB._assetByHash(hash); data = (a && a.data) || ''; }
          } catch (e) { /* 取不到就当没有 */ }
          if (data) {
            if (this._mcWallCache.size > 300) this._mcWallCache.clear();   // 防胀：满了整体清一轮
            this._mcWallCache.set(k, data);
            break;
          }
        }
      }
    } catch (e) { /* 预热失败不影响主流程 */ }
  },
  _mcWallUrl(p) {
    for (const [seq, hash] of [[p.refSeq, p.refId], [p.thumbSeq, p.thumbHash]]) {
      if (!seq && !hash) continue;
      const v = this._mcWallCache.get((seq || '') + ':' + (hash || ''));
      if (v) return v;
    }
    return '';
  },
  allVisitImages() {
    const out = [];
    try {
      const convs = (typeof store !== 'undefined' && store.conversations) || [];
      for (const cv of convs) {
        for (const m of (cv.messages || [])) {
          for (const a of (m.attachments || [])) {
            if (!a || a.type !== 'image' || !a.name) continue;
            const url = a.sendUrl || a.dataUrl || a.url || '';
            if (!url) continue;
            out.push({ name: a.name, url, dataUrl: a.dataUrl || '', from: cv.title || '会话附件', ts: m.ts || 0 });
          }
        }
      }
    } catch (e) { /* 会话数据异常时不影响其他图源 */ }
    try {
      const pics = JSON.parse(localStorage.getItem('ae.mindcore.pic.v1') || '[]');
      for (const p of (Array.isArray(pics) ? pics : [])) {
        if (!p) continue;
        let url = p.url || '';
        let dataUrl = /^data:/i.test(url) ? url : '';
        if (!url || !dataUrl) {
          const cached = this._mcWallUrl(p);   // 预热过的画墙图：从缓存里补直链
          if (cached) {
            if (!url) url = cached;
            if (!dataUrl && /^data:/i.test(cached)) dataUrl = cached;
          }
        }
        if (!url) continue;
        out.push({ name: p.title || p.name || '', url, dataUrl, from: '心核画墙', ts: p.createdAt || 0 });
      }
    } catch (e) { /* 画墙未启用或数据异常 */ }
    return out;
  },
  /* 按文件名找图：精确 > 包含；同名取最新一张。找不到返回 null */
  findImageByName(name) {
    const q = this._imgKey(name);
    if (!q) return null;
    const norm = this.allVisitImages()
      .map(it => ({ it, k: this._imgKey(it.name) }))
      .filter(x => x.k);
    if (!norm.length) return null;
    let hit = norm.find(x => x.k === q) || norm.find(x => x.k.includes(q) || q.includes(x.k));
    if (!hit) return null;
    const same = norm.filter(x => x.k === hit.k).sort((a, b) => (b.it.ts || 0) - (a.it.ts || 0));
    return same.length ? same[0].it : hit.it;
  },
  /* 给工具描述用：列出最近可带去访问的图名 */
  listImageNames(limit) {
    const seen = Object.create(null), out = [];
    for (const it of this.allVisitImages().sort((a, b) => (b.ts || 0) - (a.ts || 0))) {
      if (!it.name || seen[it.name]) continue;
      seen[it.name] = 1;
      out.push(it.name);
      if (out.length >= (limit || 12)) break;
    }
    return out;
  },
};
