/* ===== 记忆册（Memoribook）：统一弹窗样式，记忆用左右滑动的卡片 =====
 * 无翻页动画、无笔记本装饰；只有左右滑动切换记忆。
 * 样式标记藏在 tags 里（@font: @color: @by:），不动数据库结构。
 * 数据全部走 Pedicel/memoribook 的 Python 宿主 HTTP 接口（不改任何数据文件）。
 */
window.Pages = window.Pages || {};
Pages.Memobook = {
  data() {
    return {
      view: 'toc',            // toc | read | books | write | find | trash | migrate | io | config
      scope: '',
      q: '',
      items: [],
      trash: [],
      findResults: [],
      findLoading: false,
      idx: 0,             // 当前记忆的逻辑索引（层叠卡片中间那张）
      openRoles: {},      // 按角色一览栏的折叠状态：compId → false 表示收起（默认展开）
      fabOpen: false,         // 右下角折叠导航
      fabPos: null,           // 折叠导航拖动后的位置（相对弹窗）
      newOpen: false,         // 新增记忆栏（从上方插入）
      newText: '',
      newKind: 'long',
      newStar: 0,
      newTime: '',
      findKind: '',
      bookItems: [],          // 首页选中某册后直接摊开的具体条目
      returnView: '',         // 编辑前所在的视图，保存后回到这里
      homeItems: [],          // 首页统计用
      tree: [],               // 所有会话的记忆分布（按角色分组）
      allItems: [],           // 所有会话的记忆条目（时间维度统计用）
      overview: { total: 0, today: 0, trash: 0, last: 0 },
      loading: false,
      msg: '',
      msgErr: false,
      stat: { long: 0, prompt: 0, trash: 0 },
      draft: { id: '', context: '', tags: '', kind: 'long', star: 0, font: '', color: '#1f2430', by: '' },
      picked: [],
      migrateTarget: '',
      ioText: '',
      cfg: {},
      aiCfg: { provider_id: '', prompt: '' },
      providers: [],
      keyHandler: null,
    };
  },
  computed: {
    s() { return this.store; },
    convs() {
      return (this.s.conversations || []).map(c => ({
        id: c.id,
        label: (c.seq ? '#' + String(c.seq).padStart(4, '0') + ' ' : '') + (c.title || '未命名会话'),
      }));
    },
    convTitle() {
      const c = (this.s.conversations || []).find(x => x.id === this.scope);
      return c ? (c.title || '未命名会话') : (this.scope || '未选择记忆册');
    },
    cur() { return this.items[this.idx] || null; },
    /* 会话胶囊：颜色取该会话首个成员的角色重点色 */
    convPills() {
      return (this.s.conversations || []).map(c => {
        const comp = (c.memberIds || []).map(id => (this.s.companions || []).find(x => x.id === id)).find(Boolean);
        return {
          id: c.id,
          label: c.title || '未命名会话',
          color: (comp && comp.color) || '',
        };
      });
    },
    pageTotal() { return this.overview.total; },
    todayCount() { return this.overview.today; },
    lastTimeText() {
      const mx = this.overview.last;
      if (!mx) return '—';
      const d = new Date(mx);
      const p = n => String(n).padStart(2, '0');
      return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    },
    scopeColor() {
      const pill = this.convPills.find(c => c.id === this.scope);
      return (pill && pill.color) || '';
    },
    /* 近 14 天每天的记忆条数 */
    dailyBars() {
      const days = 14;
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const counts = {};
      for (const x of this.allItems) {
        const t = new Date(x.time || 0);
        if (isNaN(t.getTime())) continue;
        const d = new Date(t); d.setHours(0, 0, 0, 0);
        const k = d.getTime();
        counts[k] = (counts[k] || 0) + 1;
      }
      let max = 1;
      for (let i = 0; i < days; i++) {
        const c = counts[today.getTime() - i * 864e5] || 0;
        if (c > max) max = c;
      }
      const out = [];
      for (let i = days - 1; i >= 0; i--) {
        const d = new Date(today.getTime() - i * 864e5);
        const c = counts[d.getTime()] || 0;
        out.push({
          key: d.getTime(),
          label: (d.getMonth() + 1) + '/' + d.getDate(),
          count: c,
          h: c ? Math.max(4, Math.round(c / max * 84)) : 2,
        });
      }
      return out;
    },
    /* 各记忆册排行（颜色取所属角色） */
    /* 按角色分组的一览：每组的册子、条数、最近时间，给折叠栏用 */
    roleRows() {
      return this.tree.map((g, i) => {
        const last = g.books.reduce((mx, b) => Math.max(mx, b.lastTs || 0), 0);
        return Object.assign({}, g, { idx: i, lastText: last ? this.fmt(last) : '' });
      });
    },
    curComp() {
      const conv = (this.s.conversations || []).find(x => x.id === this.scope);
      if (!conv) return null;
      return ((conv.memberIds || []).map(id => (this.s.companions || []).find(x => x.id === id)).find(Boolean)) || null;
    },
  },
  watch: {
    scope() { this.reset(); },
    view(v) { if (v === 'trash' || v === 'migrate') this.load(); },
  },
  mounted() {
    // 默认不选记忆册，首页只展示所有会话的统计
    this.scope = '';
    try {
      const p = JSON.parse(localStorage.getItem('ch.mbFabPos') || 'null');
      if (p && typeof p.x === 'number') this.fabPos = p;
    } catch (e) { /* 忽略 */ }
    this.loadCfg();
    this.loadOverview();
    /* 从聊天页「常用工具 → 角色记忆」跳进来：直接读这个会话的记忆册，
       不再从首页一路点「按角色 › 册 › 正文」 */
    const _sc = this.s && this.s.memobookScope;
    if (_sc) {
      this.s.memobookScope = '';
      this.scope = _sc;
      this.$nextTick(() => { try { this.startRead(); } catch (e) { /* 空册子会自己提示 */ } });
    }
    this.keyHandler = (e) => {
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); this.turn(-1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); this.turn(1); }
      if (e.key === 'Escape') { e.preventDefault(); this.closeBook(); }
    };
    window.addEventListener('keydown', this.keyHandler);
  },
  unmounted() {
    if (this.keyHandler) window.removeEventListener('keydown', this.keyHandler);
  },
  methods: {
    /* ---------- 宿主 HTTP ---------- */
    _alivePort() {
      try {
        const d = (typeof CH !== 'undefined') && CH.defOf('astrbot_plugin_memory');
        return (d && d._remote) || 0;
      } catch (e) { return 0; }
    },
    base() { return 'http://127.0.0.1:' + this._alivePort(); },
    unwrap(j) {
      if (!j || j.status !== 'ok') throw new Error((j && (j.message || j.error)) || '接口返回失败');
      return j.data;
    },
    async get(path, params) {
      if (!this._alivePort()) throw new Error('记忆宿主未运行（请确认 Memoribook 插件已启用）');
      const qs = new URLSearchParams(params || {}).toString();
      const r = await fetch(this.base() + '/api/' + path + (qs ? '?' + qs : ''));
      return this.unwrap(await r.json());
    },
    async post(path, body) {
      if (!this._alivePort()) throw new Error('记忆宿主未运行（请确认 Memoribook 插件已启用）');
      const r = await fetch(this.base() + '/api/' + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
      });
      return this.unwrap(await r.json());
    },
    tip(text, isErr) {
      this.msg = text; this.msgErr = !!isErr;
      clearTimeout(this._tipT);
      this._tipT = setTimeout(() => { this.msg = ''; }, 2600);
    },
    sleep(ms) { return new Promise(r => setTimeout(r, ms)); },

    /* ---------- 载入 ---------- */
    async waitHost(timeout) {
      if (this._alivePort()) return true;
      const t0 = Date.now();
      const limit = timeout || 6000;
      while (Date.now() - t0 < limit) {
        await this.sleep(200);
        if (this._alivePort()) return true;
      }
      return false;
    },
    async reset() {
      this.items = []; this.idx = 0; this.picked = [];
      await this.loadStat();
      if (this.view === 'read' || this.view === 'migrate') await this.load();
    },
    /* 所有会话的总览：总量 / 今日新增 / 待整理 / 最近一次 + 按角色的分布树 */
    async loadOverview() {
      if (!(await this.waitHost())) return;
      const books = this.s.conversations || [];
      const d0 = new Date(); d0.setHours(0, 0, 0, 0);
      const t0 = d0.getTime();
      let total = 0, today = 0, trash = 0, last = 0;
      const rows = [];
      const all = [];
      /* 一次只放 3 个并发：几十本会话时同时开上百个请求会把宿主和渲染都拖住 */
      let bookPtr = 0;
      const loadBook = async () => {
        while (bookPtr < books.length) {
        const c = books[bookPtr++];
        let live = [], dead = [];
        try {
          const [a, b] = await Promise.all([
            this.get('api/list', { scope: c.id, trash: 'false' }),
            this.get('api/list', { scope: c.id, trash: 'true' }),
          ]);
          live = a.items || []; dead = b.items || [];
        } catch (e) { /* 单本失败不影响整体 */ }
        total += live.length;
        trash += dead.length;
        let bookLast = 0;
        live.forEach(x => {
          const t = new Date(x.time || 0).getTime();
          if (t >= t0) today++;
          if (t > last) last = t;
          if (t > bookLast) bookLast = t;
          all.push(x);
        });
        /* 折叠项里直接摊开正文（时间 / 类型 / 标签 / 内容 / 级别），别只给个概况 */
        const memos = live.slice()
          .sort((a, b) => new Date(b.time || 0).getTime() - new Date(a.time || 0).getTime())
          .slice(0, 12)
          .map(x => ({
            row_id: x.row_id,
            text: String(x.context || '').trim(),
            time: x.time || '',
            kind: x.kind === 'prompt' ? 'prompt' : 'long',
            star: Number(x.star || 0),
            tags: (Array.isArray(x.tags) ? x.tags : [])
              .filter(t => !/^@(font|color|by):/i.test(String(t))).slice(0, 4),
          }));
        const comp = (c.memberIds || []).map(id => (this.s.companions || []).find(x => x.id === id)).find(Boolean);
        rows.push({
          compId: comp ? comp.id : '_',
          compName: comp ? comp.name : '未分组',
          color: (comp && comp.color) || '#5b8cff',
          bookId: c.id,
          title: c.title || '未命名会话',
          count: live.length,
          lastTs: bookLast,
          memos,
        });
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, books.length) }, loadBook));
      const groups = [];
      for (const r of rows) {
        let g = groups.find(x => x.compId === r.compId);
        if (!g) { g = { compId: r.compId, name: r.compName, color: r.color, books: [], total: 0 }; groups.push(g); }
        g.books.push(r); g.total += r.count;
      }
      groups.forEach(g => g.books.sort((a, b) => b.count - a.count));
      groups.sort((a, b) => b.total - a.total);
      this.tree = groups;
      this.allItems = all;
      this.overview = { total, today, trash, last };
    },
    /* 首页下拉只做选择，不自动进入；进入靠双击选中的记忆册 */
    onPickBook(id) {
      if (!id) { this.scope = ''; this.bookItems = []; return; }
      this.scope = id;
      this.loadBookView();
    },
    /* 选中某册后：概况让位，下面直接摊开这册的具体条目 */
    async loadBookView() {
      if (!this.scope) { this.bookItems = []; return; }
      if (!(await this.waitHost())) return;
      try {
        const d = await this.get('api/list', { scope: this.scope, trash: 'false' });
        this.bookItems = (d.items || []).slice()
          .sort((a, b) => new Date(b.time || 0).getTime() - new Date(a.time || 0).getTime());
      } catch (e) { this.bookItems = []; }
    },
    async loadStat() {
      if (!this.scope) { this.stat = { long: 0, prompt: 0, trash: 0 }; return; }
      if (!(await this.waitHost())) return;
      try {
        const [live, dead] = await Promise.all([
          this.get('api/list', { scope: this.scope, trash: 'false' }),
          this.get('api/list', { scope: this.scope, trash: 'true' }),
        ]);
        const l = live.items || [];
        this.stat = {
          long: l.filter(x => x.kind !== 'prompt').length,
          prompt: l.filter(x => x.kind === 'prompt').length,
          trash: (dead.items || []).length,
        };
        this.homeItems = l;
      } catch (e) { /* 宿主未就绪时静默 */ }
    },
    async load() {
      if (!this.scope) { this.items = []; this.trash = []; return; }
      if (!(await this.waitHost())) { this.tip('记忆宿主启动中，稍后再试', true); return; }
      this.loading = true;
      try {
        if (this.view === 'trash') {
          const d = await this.get('api/list', { scope: this.scope, trash: 'true' });
          this.trash = d.items || [];
        } else if (this.view === 'migrate') {
          const d = await this.get('api/list', { scope: this.scope, trash: 'false' });
          this.items = d.items || [];
          this.picked = [];
          this.idx = Math.min(this.idx, Math.max(0, this.items.length - 1));
        } else {
          const d = await this.get('api/list', { scope: this.scope, q: this.q || '', trash: 'false' });
          this.items = d.items || [];
          this.idx = Math.min(this.idx, Math.max(0, this.items.length - 1));
        }
      } catch (e) { this.tip(e.message, true); }
      finally { this.loading = false; }
    },

    /* ---------- 视图切换 ---------- */
    closeBook() {
      this.s.memobookOpen = false;
      this.s.page = 'chat';
      this.$nextTick(() => setTimeout(() => {
        try { window.dispatchEvent(new CustomEvent('ch-open-drawer')); } catch (e) { /* 忽略 */ }
      }, 80));
    },
    goHome() { this.view = this.view === 'toc' ? 'books' : 'toc'; },
    go(v) { this.msg = ''; this.view = v; if (v === 'books') this.loadOverview(); },
    pickBook(id) {
      if (id !== this.scope) this.scope = id;
      this.view = 'toc';
    },
    async startRead() {
      await this.load();
      this.idx = 0;
      this.view = 'read';
      if (!this.items.length) this.tip('这本记忆册还是空的，点「添加」写一条');
    },
    /* 双击选中的记忆册后进入（返回首页再双击同一本也能进） */
    /* 按角色一览：折叠状态按 compId 记住，默认展开 */
    /* 正文摊开后一屏放不下，默认只展开记忆最多的那个角色，其余收起 */
    isRoleOpen(g) {
      const v = this.openRoles[(g && g.compId) || '_'];
      if (v === true || v === false) return v;
      return !g || g.idx === 0;
    },
    toggleRole(g) {
      const k = (g && g.compId) || '_';
      this.openRoles = Object.assign({}, this.openRoles, { [k]: !this.isRoleOpen(g) });
    },
    enterBook() {
      if (!this.scope) return this.tip('先在下拉里选一本记忆册', true);
      this.startRead();
    },
    async pickAndRead(id) {
      if (id !== this.scope) this.scope = id;
      await this.startRead();
    },
    /* 一览栏里直接点某条正文：打开它所在的那本，并停在那一页 */
    async openMemo(bookId, rowId) {
      if (bookId !== this.scope) this.scope = bookId;
      await this.loadStat();
      await this.load();
      const i = this.items.findIndex(x => x.row_id === rowId);
      this.idx = i >= 0 ? i : 0;
      this.view = 'read';
      this.$nextTick(() => this.scrollToCard(this.idx, false));
    },
    /* 新增记忆：从上方插入输入栏，卡片区被挤压 */
    async openNewFromHome() {
      await this.load();
      this.view = 'read';
      this.newOpen = true;
      this.newText = ''; this.newKind = 'long'; this.newStar = 0; this.newTime = '';
      this.$nextTick(() => { if (this.items.length) this.scrollToCard(this.idx, false); });
    },
    openNewInline() {
      this.newText = ''; this.newKind = 'long'; this.newStar = 0; this.newTime = '';
      this.newOpen = true;
    },
    cancelNew() { this.newOpen = false; this.newText = ''; },
    async saveNew() {
      const ctx = String(this.newText || '').trim();
      if (!ctx) return this.tip('先写点内容', true);
      if (!this.scope) return this.tip('请先选择记忆册', true);
      const time = this.newTime ? new Date(this.newTime).toISOString() : '';
      try {
        await this.post('api/add', {
          scope: this.scope, context: ctx, tags: '', kind: this.newKind,
          star: Number(this.newStar) || 0, time,
        });
        this.newText = ''; this.newOpen = false;
        await this.loadStat();
        await this.load();
        this.idx = Math.max(0, this.items.length - 1);
        this.view = 'read';
        this.$nextTick(() => this.scrollToCard(this.idx, false));
        this.tip('已添加');
      } catch (e) { this.tip(e.message, true); }
    },
    async turn(d) {
      if (this.view === 'toc') { if (d > 0) this.startRead(); return; }
      if (this.view === 'read') {
        const n = this.items.length;
        if (!n) return;
        this.idx = (this.idx + d + n) % n;
        return;
      }
      if (this.view === 'migrate') {
        const n = this.items.length;
        if (!n) return;
        this.idx = (this.idx + d + n) % n;
      }
    },
    /* 定位到某一条（其余入口沿用旧调用） */
    scrollToCard(i) {
      const n = this.items.length;
      if (!n) return;
      this.idx = ((i % n) + n) % n;
    },
    /* 层叠卡片：中间正视，两侧逐步缩小 / 虚化 / 变淡，尾巴绕回另一侧 */
    cardStyle(i) {
      const n = this.items.length;
      if (!n) return { display: 'none' };
      let d = i - this.idx;
      if (n > 2) {
        if (d > n / 2) d -= n;
        if (d < -n / 2) d += n;
      }
      const ad = Math.abs(d);
      if (ad > 3) return { display: 'none' };
      const x = ad === 0 ? 0 : (d < 0 ? -1 : 1) * (92 + (ad - 1) * 54);
      return {
        transform: 'translate(-50%, -50%) translateX(' + x + 'px) scale(' + (1 - ad * 0.12).toFixed(3) + ')',
        opacity: ad === 0 ? 1 : Math.max(0, 0.62 - (ad - 1) * 0.2),
        zIndex: 20 - ad,
        filter: ad === 0 ? 'none' : 'blur(' + (2 + ad) + 'px)',
        pointerEvents: ad === 0 ? 'auto' : 'none',
      };
    },
    /* 拖一下 / 滚轮 / 方向键 都用来换一张 */
    onDeckDown(e) {
      if (e.target && e.target.closest && e.target.closest('button')) return;
      this._deckX = e.clientX;
    },
    onDeckUp(e) {
      if (this._deckX == null) return;
      const dx = e.clientX - this._deckX;
      this._deckX = null;
      if (Math.abs(dx) > 64) this.turn(dx < 0 ? 1 : -1);
    },
    onDeckWheel(e) {
      if (this._wheelLock) return;
      this._wheelLock = true;
      setTimeout(() => { this._wheelLock = false; }, 300);
      const d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (d) this.turn(d > 0 ? 1 : -1);
    },

    /* ---------- 右下角折叠导航：长按后可拖动 ---------- */
    fabStyle() {
      return this.fabPos
        ? { left: this.fabPos.x + 'px', top: this.fabPos.y + 'px', right: 'auto', bottom: 'auto' }
        : null;
    },
    fabDown(e) {
      const panel = this.$refs.panelEl, fab = this.$refs.fabEl;
      if (!panel || !fab || (e.button !== undefined && e.button !== 0)) return;
      const pr = panel.getBoundingClientRect(), fr = fab.getBoundingClientRect();
      const sx = e.clientX, sy = e.clientY;
      const l0 = fr.left - pr.left, t0 = fr.top - pr.top;
      this._fabMoved = false;
      let armed = false;
      const hold = setTimeout(() => {
        armed = true;
        fab.classList.add('dragging');
      }, 260);
      const stop = () => {
        clearTimeout(hold);
        if (armed) {
          fab.classList.remove('dragging');
          if (this._fabMoved) {
            try { localStorage.setItem('ch.mbFabPos', JSON.stringify(this.fabPos)); } catch (err) { }
          }
        }
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', stop);
      };
      const move = (ev) => {
        if (!armed) {
          if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 8) stop();
          return;
        }
        this._fabMoved = true;
        const x = Math.min(pr.width - fr.width - 4, Math.max(4, l0 + ev.clientX - sx));
        const y = Math.min(pr.height - fr.height - 4, Math.max(4, t0 + ev.clientY - sy));
        this.fabPos = { x: Math.round(x), y: Math.round(y) };
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', stop);
    },
    fabToggle() {
      if (this._fabMoved) { this._fabMoved = false; return; }
      this.fabOpen = !this.fabOpen;
    },

    /* ---------- 字体 / 墨色 / 落款（藏在 tags 里的标记） ---------- */
    styleOf(item) {
      let font = '', color = '', by = '';
      for (const t of (item && item.tags) || []) {
        if (typeof t !== 'string') continue;
        if (t.indexOf('@font:') === 0) font = t.slice(6);
        else if (t.indexOf('@color:') === 0) color = t.slice(7);
        else if (t.indexOf('@by:') === 0) by = t.slice(4);
      }
      return { font, color: /^#[0-9a-fA-F]{6}$/.test(color) ? color : '', by };
    },
    styleOfItem(it) {
      const st = this.styleOf(it);
      const out = {};
      if (st.color) out.color = st.color;
      return out;
    },
    byNameOf(it) {
      for (const t of (it && it.tags) || []) if (typeof t === 'string' && t.indexOf('@by:') === 0) return t.slice(4);
      return this.curComp ? this.curComp.name : '我';
    },
    byStyleOf() {
      return this.curComp && this.curComp.color ? { color: this.curComp.color } : null;
    },
    visibleTags(item) {
      return ((item && item.tags) || []).filter(t => typeof t === 'string' && t.charAt(0) !== '@');
    },

    /* ---------- 查找（全局） ---------- */
    async globalFind() {
      const q = String(this.q || '').trim();
      if (!q) return this.tip('先写下要查找的字', true);
      if (!(await this.waitHost())) return this.tip('记忆宿主启动中，稍后再试', true);
      this.findLoading = true;
      const out = [];
      try {
        await Promise.all((this.s.conversations || []).map(async c => {
          try {
            const d = await this.get('api/list', { scope: c.id, q, kind: this.findKind || '', trash: 'false' });
            for (const it of (d.items || [])) out.push(Object.assign({}, it, { _scope: c.id, _book: c.title || '未命名会话' }));
          } catch (e) { /* 单本失败不影响其它 */ }
        }));
      } catch (e) { this.tip(e.message, true); }
      this.findResults = out;
      this.findLoading = false;
      if (!out.length) this.tip('没有找到匹配的句子');
    },
    async openFound(r) {
      if (r._scope !== this.scope) { this.scope = r._scope; await this.loadStat(); }
      await this.load();
      const i = this.items.findIndex(x => x.row_id === r.row_id);
      this.idx = i >= 0 ? i : 0;
      this.view = 'read';
      this.$nextTick(() => this.scrollToCard(this.idx, false));
    },

    /* ---------- 写入 / 编辑 / 删除 ---------- */
    openWrite(item) {
      this.returnView = this.view === 'write' ? this.returnView : this.view;
      if (item) {
        const st = this.styleOf(item);
        this.draft = {
          id: item.id, context: item.context || '', tags: this.visibleTags(item).join(', '),
          kind: item.kind || 'long', star: item.star || 0, font: st.font, color: st.color || '#1f2430', by: st.by,
        };
      } else {
        this.draft = { id: '', context: '', tags: '', kind: 'long', star: 0, font: '', color: '#1f2430', by: '' };
      }
      this.view = 'write';
    },
    editItem(item, scopeId) {
      if (scopeId && scopeId !== this.scope) this.scope = scopeId;
      this.openWrite(item);
    },
    parseTags() {
      return String(this.draft.tags || '').split(/[,，]/).map(x => x.trim()).filter(Boolean);
    },
    defaultBy() { return this.curComp ? this.curComp.name : '我'; },
    styleTags() {
      const out = [];
      if (this.draft.color && this.draft.color !== '#1f2430') out.push('@color:' + this.draft.color);
      out.push('@by:' + (this.draft.by || this.defaultBy()));
      return out;
    },
    async saveDraft() {
      const ctx = String(this.draft.context || '').trim();
      if (!ctx) return this.tip('这一页还是空的', true);
      if (!this.scope) return this.tip('请先选择记忆册', true);
      const tags = this.parseTags().concat(this.styleTags());
      try {
        if (this.draft.id) {
          await this.post('api/update', {
            scope: this.scope, id: this.draft.id, context: ctx,
            tags, star: Number(this.draft.star) || 0,
          });
          this.tip('已保存');
        } else {
          const r = await this.post('api/add', {
            scope: this.scope, context: ctx, tags: tags.join(','),
            kind: this.draft.kind, star: Number(this.draft.star) || 0, time: '',
          });
          this.tip('已写下这一页' + (r && r.item ? ' #' + r.item.id : ''));
        }
        await this.loadStat();
        await this.load();
        this.idx = Math.max(0, this.items.length - 1);
        if (this.returnView === 'toc') {
          await this.loadBookView();
          this.loadOverview();
          this.view = 'toc';
        } else {
          this.view = 'read';
          this.$nextTick(() => this.scrollToCard(this.idx, false));
        }
      } catch (e) { this.tip(e.message, true); }
    },
    async delItem(item) {
      if (!item) return;
      if (!(await this.$confirm('把这一条记忆移入垃圾箱？'))) return;
      try {
        await this.post('api/delete', { scope: this.scope, id: item.id });
        this.tip('已移入垃圾箱');
        await this.load(); await this.loadStat();
        await this.loadBookView();
        this.loadOverview();
        this.idx = Math.min(this.idx, Math.max(0, this.items.length - 1));
        this.$nextTick(() => this.scrollToCard(this.idx, false));
      } catch (e) { this.tip(e.message, true); }
    },

    /* ---------- 垃圾箱 ---------- */
    togglePick(id) {
      const i = this.picked.indexOf(id);
      if (i >= 0) this.picked.splice(i, 1); else this.picked.push(id);
    },
    toggleAll() {
      const list = (this.view === 'trash' ? this.trash : this.items) || [];
      const ids = list.map(x => x.row_id);
      this.picked = this.picked.length >= ids.length && ids.length ? [] : ids;
    },
    async restore(item) {
      try {
        await this.post('api/restore', { scope: this.scope, id: item.id, row_id: item.row_id });
        this.tip('已恢复'); await this.load(); await this.loadStat();
      } catch (e) { this.tip(e.message, true); }
    },
    async restoreSelected() {
      if (!this.picked.length) return this.tip('先勾选要恢复的记忆', true);
      try {
        const r = await this.post('api/restore', { scope: this.scope, ids: this.picked.slice() });
        this.tip('已恢复 ' + ((r && r.restored) || 0) + ' 条');
        this.picked = []; await this.load(); await this.loadStat();
      } catch (e) { this.tip(e.message, true); }
    },
    async purgeSelected() {
      if (!this.picked.length) return this.tip('先勾选要永久删除的记忆', true);
      if (!(await this.$confirm('永久删除选中的 ' + this.picked.length + ' 条记忆？此操作不可撤销。'))) return;
      try {
        const r = await this.post('api/purge-selected', { scope: this.scope, row_ids: this.picked.slice() });
        this.tip('已永久删除 ' + ((r && r.deleted) || 0) + ' 条');
        this.picked = []; await this.load(); await this.loadStat();
      } catch (e) { this.tip(e.message, true); }
    },

    /* ---------- 迁移 ---------- */
    async migrateSelected() {
      if (!this.picked.length) return this.tip('先勾选要迁移的记忆', true);
      if (!this.migrateTarget) return this.tip('请选择搬到哪一本', true);
      try {
        const r = await this.post('api/migrate-selected', { scope: this.scope, target: this.migrateTarget, row_ids: this.picked.slice() });
        this.tip('已迁移 ' + ((r && r.moved) || 0) + ' 条');
        this.picked = []; await this.load(); await this.loadStat();
      } catch (e) { this.tip(e.message, true); }
    },

    /* ---------- 导入导出 ---------- */
    async exportJson() {
      if (!this.scope) return this.tip('请先选择记忆册', true);
      try {
        const d = await this.get('api/export', { scope: this.scope });
        const items = d.items || [];
        const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' }));
        a.download = 'memories-' + stamp + '.json';
        a.click();
        URL.revokeObjectURL(a.href);
        this.tip('已导出 ' + items.length + ' 条');
      } catch (e) { this.tip(e.message, true); }
    },
    async importJson() {
      const raw = String(this.ioText || '').trim();
      if (!raw) return this.tip('请先粘贴 JSON 内容', true);
      if (!this.scope) return this.tip('请先选择记忆册', true);
      try {
        const r = await this.post('api/import', { scope: this.scope, raw });
        this.tip('导入完成：成功 ' + ((r && r.imported) || 0) + ' 条，重复 ' + ((r && r.duplicates) || 0) + ' 条');
        this.ioText = ''; await this.load(); await this.loadStat();
      } catch (e) { this.tip(e.message, true); }
    },

    /* ---------- 配置 ---------- */
    loadCfg() {
      let c = {};
      try { c = (typeof CH !== 'undefined' && CH.cfg('astrbot_plugin_memory').config) || {}; } catch (e) { c = {}; }
      this.cfg = {
        enable_memory: c.enable_memory !== false,
        enable_prompt_memory: c.enable_prompt_memory !== false,
        prompt_interval: Number(c.prompt_interval) || 3,
        enable_ai_import: !!c.enable_ai_import,
      };
      this.providers = (this.s.providers || []).map(p => ({ id: p.name || p.id, model: '' }));
      this.get('api/ai_settings').then(d => {
        this.aiCfg = { provider_id: d.provider_id || '', prompt: d.prompt || '' };
        if (Array.isArray(d.providers) && d.providers.length) this.providers = d.providers;
      }).catch(() => { });
    },
    async saveCfg() {
      if (!this._alivePort()) return this.tip('记忆宿主未运行', true);
      try {
        const values = {
          enable_memory: !!this.cfg.enable_memory,
          enable_prompt_memory: !!this.cfg.enable_prompt_memory,
          prompt_interval: Number(this.cfg.prompt_interval) || 3,
          enable_ai_import: !!this.cfg.enable_ai_import,
        };
        await fetch(this.base() + '/config', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ values }),
        });
        try { for (const k in values) CH.setConfig('astrbot_plugin_memory', k, values[k]); } catch (e) { }
        await this.post('api/ai_settings/save', { provider_id: this.aiCfg.provider_id, prompt: this.aiCfg.prompt });
        this.tip('配置已保存');
      } catch (e) { this.tip(e.message, true); }
    },

    /* ---------- 小工具 ---------- */
    fmt(t) {
      if (!t) return '';
      const d = new Date(t);
      if (isNaN(d.getTime())) return String(t);
      return d.toLocaleString('zh-CN', { hour12: false });
    },
    fmtShort(t) {
      if (!t) return '';
      const d = new Date(t);
      if (isNaN(d.getTime())) return String(t);
      const p = n => String(n).padStart(2, '0');
      return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    },
  },
  template: `
  <div class="mb-wrap" @click.self="closeBook">
    <div class="mb-panel" ref="panelEl" :class="{ 'is-read': view === 'read' }">
      <div class="mb-head" data-src="js/pages/memobook.js:717">
        <button class="mb-back mb-back-l" @click="goHome"><ico name="arrowLeft" :size="13"/> 返回</button>
        <div class="mb-head-mid">
          <div class="mb-head-title">记忆册<span class="mb-head-en">Memory Book</span></div>
          <div class="mb-head-sub">{{ convTitle }}</div>
        </div>
        <button class="mb-back mb-back-r" @click="closeBook">退出</button>
      </div>

      <div class="mb-body">
        <!-- 首页：下拉选册 + 全局统计 + 分布树 -->
        <div v-if="view==='toc'" class="mb-home">
          <div class="mb-home-scroll">
            <div class="mb-select-row">
              <span class="mb-group">记忆册</span>
              <select class="mb-select select" :value="scope" :style="scopeColor ? { borderColor: scopeColor } : null"
                      @change="onPickBook($event.target.value)" @dblclick="enterBook">
                <option value="">全部记忆册（仅统计）</option>
                <option v-for="c in convPills" :key="c.id" :value="c.id" :style="{ color: c.color || '' }">{{ c.color ? '● ' : '' }}{{ c.label }}</option>
              </select>
              <button class="mb-enter" v-if="scope" @click="enterBook" title="双击选中的记忆册也可以进入">进入 ›</button>
              <button class="mb-txt" @click="go('books')" title="按角色浏览全部记忆册">按角色 ›</button>
            </div>
            <div class="mb-stats" v-if="!scope">
              <div class="mb-stat-card"><b>{{ pageTotal }}</b><span>记忆总量</span></div>
              <div class="mb-stat-card"><b>{{ todayCount }}</b><span>今日新增</span></div>
              <div class="mb-stat-card"><b>{{ overview.trash }}</b><span>待整理</span></div>
              <div class="mb-stat-card"><b class="sm">{{ lastTimeText }}</b><span>最近一次</span></div>
            </div>
            <div class="mb-card-box" v-if="!scope">
              <div class="mb-box-head">近 14 天记忆活跃度</div>
              <div class="mb-bars">
                <div class="mb-bar-col" v-for="b in dailyBars" :key="b.key">
                  <span class="mb-bar-num">{{ b.count || '' }}</span>
                  <i class="mb-bar" :style="{ height: b.h + 'px' }"></i>
                  <span class="mb-bar-lb">{{ b.label }}</span>
                </div>
              </div>
            </div>
            <div class="mb-dtl" v-else :style="{ '--rc': scopeColor || '#5b8cff' }">
              <div class="mb-row-title">
                <span>{{ convTitle }}</span>
                <span class="mb-dim">{{ bookItems.length }} 条 · 点文字进阅读</span>
              </div>
              <div class="mb-dtl-list">
                <div v-for="it in bookItems" :key="it.row_id" class="mb-dtl-item">
                  <div class="mb-dtl-meta">
                    <em>{{ fmtShort(it.time) }}</em>
                    <i class="k" :class="'k-' + (it.kind === 'prompt' ? 'prompt' : 'long')">{{ it.kind === 'prompt' ? '提示' : '长期' }}</i>
                    <i class="star" v-if="it.star"><ico name="star" :size="11"/>{{ it.star }}</i>
                    <i class="tg" v-for="t in visibleTags(it)" :key="t">{{ t }}</i>
                    <span class="mb-grow"></span>
                    <span class="mb-dtl-ops">
                      <button class="mb-txt red" @click.stop="delItem(it)">删除</button>
                      <button class="mb-txt" @click.stop="editItem(it)">编辑</button>
                    </span>
                  </div>
                  <p class="mb-dtl-text" @click="openMemo(scope, it.row_id)">{{ it.context }}</p>
                </div>
                <div v-if="!bookItems.length" class="mb-empty">这本还没有记忆</div>
              </div>
            </div>
            <div v-if="!tree.length && !scope" class="mb-empty">还没有记忆</div>
          </div>
          <div class="mb-fab" ref="fabEl" :style="fabStyle()" @pointerdown="fabDown">
            <div class="mb-fab-menu" v-if="fabOpen">
              <button class="mb-fab-item" @click="go('config')">配置</button>
              <button class="mb-fab-item" @click="go('io')">导入导出</button>
              <button class="mb-fab-item" @click="go('trash')">垃圾箱</button>
            </div>
            <button class="mb-fab-btn" @click="fabToggle" title="长按可拖动">{{ fabOpen ? '×' : '⋯' }}</button>
          </div>
        </div>

        <!-- 记忆：左右滑动 -->
        <div v-else-if="view==='read'" class="mb-read"
             :style="{ '--rc': curComp ? curComp.color : '#5b8cff' }">
          <transition name="mb-slide">
            <div v-if="newOpen" class="mb-newbar">
              <textarea class="mb-textarea" v-model="newText" rows="3" placeholder="写下新的记忆…"></textarea>
              <div class="mb-newbar-ops">
                <select class="mb-select select" v-model="newKind">
                  <option value="long">长期</option>
                  <option value="prompt">提示</option>
                </select>
                <button class="mb-btn" @click="newStar = (newStar + 1) % 6"><ico name="star" :size="12"/> {{ newStar }}</button>
                <input class="mb-input pill" type="datetime-local" v-model="newTime">
                <span class="mb-grow"></span>
                <button class="mb-txt" @click="cancelNew">取消</button>
                <button class="mb-btn primary" @click="saveNew">添加</button>
              </div>
            </div>
          </transition>
          <div class="mb-deck" @pointerdown="onDeckDown" @pointerup="onDeckUp" @wheel.prevent="onDeckWheel" data-src="js/pages/memobook.js:793">
            <div class="mb-card" v-for="(it, i) in items" :key="(it.row_id || 'c') + '_' + i"
                 :class="{ 'is-center': i === idx }" :style="cardStyle(i)">
              <div class="mb-card-head">
                <span class="mb-by" :style="byStyleOf(it)">—— {{ byNameOf(it) }}</span>
                <span class="mb-star" v-if="it.star"><ico v-for="n in it.star" :key="n" name="star" :size="11"/></span>
              </div>
              <div class="mb-card-text" :style="styleOfItem(it)">{{ it.context }}</div>
              <div class="mb-card-foot">
                <span class="mb-time">{{ fmt(it.time) }}</span>
                <span class="mb-mid">
                  <button class="mb-txt red" @click="delItem(it)">删除</button>
                  <button class="mb-txt" @click="openWrite(it)">编辑</button>
                </span>
              </div>
            </div>
            <div class="mb-empty" v-if="!items.length">这本记忆册还是空的</div>
          </div>
          <div class="mb-counter-line" v-if="items.length">{{ idx + 1 }} / {{ items.length }}</div>
          <div class="mb-read-bar three">
            <button class="mb-btn primary" @click="openNewInline">添加</button>
            <button class="mb-btn" @click="go('find')">查找</button>
            <button class="mb-btn" @click="go('migrate')">迁移</button>
          </div>
          <button class="mb-side left" :disabled="!items.length" @click="turn(-1)">‹</button>
          <button class="mb-side right" :disabled="!items.length" @click="turn(1)">›</button>
        </div>

        <!-- 写入 / 编辑 -->
        <div v-else-if="view==='write'" class="mb-sec mb-write"
             :style="{ '--rc': curComp ? curComp.color : '#5b8cff' }">
          <div class="mb-row-title">
            <span>{{ draft.id ? '修改第 #' + draft.id + ' 条' : '新的一条' }}</span>
            <span class="mb-dim">落款 {{ draft.by || defaultBy() }}</span>
          </div>
          <textarea class="mb-textarea" v-model="draft.context" rows="8" placeholder="写在这里……"></textarea>
          <!-- 标签 / 类型 / 等级：从笔具里搬出来，平时一直可见 -->
          <div class="mb-edit-fields">
            <input class="mb-input" v-model="draft.tags" placeholder="标签（逗号分隔）">
            <div class="mb-kindseg">
              <button type="button" :class="{ on: draft.kind !== 'prompt' }" @click="draft.kind = 'long'">长期</button>
              <button type="button" :class="{ on: draft.kind === 'prompt' }" @click="draft.kind = 'prompt'">提示</button>
            </div>
            <div class="mb-stars" :title="draft.star ? '级别 ' + draft.star : '未定级'">
              <button type="button" v-for="n in 5" :key="n" class="mb-star-btn" :class="{ on: n <= draft.star }"
                      @click="draft.star = draft.star === n ? 0 : n"><ico name="star" :size="14"/></button>
              <span class="mb-star-n">{{ draft.star || 0 }}</span>
            </div>
          </div>
          <div class="mb-actions">
            <button class="mb-btn" @click="go('toc')">取消</button>
            <button class="mb-btn primary" @click="saveDraft">{{ draft.id ? '保存' : '写下' }}</button>
          </div>
        </div>

        <!-- 选择记忆册：按角色 → 册 → 正文（折叠项即入口，不在首页） -->
        <div v-else-if="view==='books'" class="mb-sec">
          <div class="mb-row-title"><span>选择记忆册</span><span class="mb-dim">{{ convs.length }} 本</span></div>
          <div class="mb-roles" v-if="tree.length">
            <section v-for="g in roleRows" :key="g.compId" class="mb-role"
                     :class="{ open: isRoleOpen(g) }" :style="{ '--rc': g.color }">
              <button type="button" class="mb-role-head" @click="toggleRole(g)"
                      :title="g.lastText ? '最近一次 ' + g.lastText : '还没有记忆'">
                <i class="mb-role-dot"></i>
                <b>{{ g.name }}</b>
                <em>{{ g.books.length }} 册 · {{ g.total }} 条</em>
                <span class="mb-role-chev">▾</span>
              </button>
              <div class="mb-role-body" v-if="isRoleOpen(g)">
                <div v-for="b in g.books" :key="b.bookId" class="mb-role-group">
                  <button type="button" class="mb-role-book"
                          :title="'进入「' + b.title + '」'" @click="pickAndRead(b.bookId)">
                    <span class="mb-role-book-t">{{ b.title }}</span>
                    <span class="mb-role-book-n">{{ b.count }} 条</span>
                    <span class="mb-role-caret">›</span>
                  </button>
                  <div class="mb-role-memos" v-if="b.memos && b.memos.length">
                    <button type="button" v-for="m in b.memos" :key="m.row_id" class="mb-role-memo"
                            :title="m.text" @click="openMemo(b.bookId, m.row_id)">
                      <span class="mb-role-memo-meta">
                        <em>{{ fmtShort(m.time) }}</em>
                        <i class="k" :class="'k-' + m.kind">{{ m.kind === 'prompt' ? '提示' : '长期' }}</i>
                        <i class="star" v-if="m.star"><ico name="star" :size="11"/>{{ m.star }}</i>
                        <i class="tg" v-for="t in m.tags" :key="t">{{ t }}</i>
                      </span>
                      <p>{{ m.text }}</p>
                    </button>
                    <button type="button" class="mb-role-more" v-if="b.count > b.memos.length"
                            @click="pickAndRead(b.bookId)">还有 {{ b.count - b.memos.length }} 条 · 进入这本 ›</button>
                  </div>
                  <div v-else class="mb-role-none">这本还没有记忆</div>
                </div>
                <div v-if="!g.books.length" class="mb-role-none">还没有记忆册</div>
              </div>
            </section>
          </div>
          <div class="mb-list" v-else>
            <button v-for="c in convs" :key="c.id" class="mb-item" :class="{ on: c.id === scope }" @click="pickBook(c.id)">
              {{ c.label }}<span v-if="c.id === scope" class="mb-cur">当前</span>
            </button>
            <div v-if="!convs.length" class="mb-empty">还没有会话</div>
          </div>
        </div>

        <!-- 查找 -->
        <div v-else-if="view==='find'" class="mb-sec">
          <div class="mb-row-title"><span>查找 · 所有记忆册</span><span class="mb-dim">{{ findLoading ? '查找中…' : findResults.length + ' 条' }}</span></div>
          <div class="mb-tools-row">
            <input class="mb-input" v-model="q" placeholder="输入关键词后回车" @keydown.enter="globalFind">
            <select class="mb-select select" v-model="findKind" @change="q && globalFind()">
              <option value="">全部类型</option>
              <option value="long">长期</option>
              <option value="prompt">提示</option>
            </select>
          </div>
          <div class="mb-list">
            <button v-for="r in findResults" :key="r._scope + r.row_id" class="mb-item col" @click="openFound(r)">
              <span class="mb-item-text">{{ r.context }}</span>
              <span class="mb-dim">{{ r._book }}</span>
            </button>
            <div v-if="!findResults.length" class="mb-empty">{{ findLoading ? '查找中…' : '输入关键词后回车' }}</div>
          </div>
        </div>

        <!-- 垃圾箱 -->
        <div v-else-if="view==='trash'" class="mb-sec">
          <div class="mb-row-title">
            <span>垃圾箱 · {{ trash.length }} 条</span>
            <button class="mb-txt" @click="toggleAll">{{ picked.length ? picked.length + ' 条已选' : '全选' }}</button>
          </div>
          <button class="mb-item" @click="go('books')">记忆册：{{ convTitle }} <span class="mb-caret">›</span></button>
          <div class="mb-list">
            <label v-for="it in trash" :key="it.row_id" class="mb-check-row">
              <input type="checkbox" :checked="picked.includes(it.row_id)" @change="togglePick(it.row_id)">
              <span class="mb-item-text">{{ it.context }}</span>
              <button class="mb-txt" @click.prevent="restore(it)">恢复</button>
            </label>
            <div v-if="!trash.length" class="mb-empty">垃圾箱是空的</div>
          </div>
          <div class="mb-actions spread">
            <button class="mb-btn" :disabled="!picked.length" @click="restoreSelected">恢复所选</button>
            <button class="mb-btn danger" :disabled="!picked.length" @click="purgeSelected">永久删除</button>
          </div>
        </div>

        <!-- 迁移 -->
        <div v-else-if="view==='migrate'" class="mb-sec">
          <div class="mb-row-title">
            <span>迁移 · {{ items.length ? (idx + 1) + ' / ' + items.length : '0' }}</span>
            <button class="mb-txt" @click="toggleAll">{{ picked.length ? picked.length + ' 条已选' : '全选' }}</button>
          </div>
          <div class="mb-tools-row">
            <select class="mb-select select" v-model="migrateTarget">
              <option value="">搬到另一本记忆册…</option>
              <option v-for="c in convs.filter(x => x.id !== scope)" :key="c.id" :value="c.id">{{ c.label }}</option>
            </select>
            <button class="mb-txt" :disabled="idx <= 0" @click="turn(-1)">‹ 上一条</button>
            <button class="mb-txt" :disabled="idx >= items.length - 1" @click="turn(1)">下一条 ›</button>
          </div>
          <div class="mb-mig-card" v-if="cur">
            <div class="mb-card-text">{{ cur.context }}</div>
            <label class="mb-check-inline">
              <input type="checkbox" :checked="picked.includes(cur.row_id)" @change="togglePick(cur.row_id)"> 勾选这一条
            </label>
          </div>
          <div class="mb-empty" v-else>这本记忆册没有可迁移的记忆</div>
          <div class="mb-actions">
            <button class="mb-btn" @click="go('toc')">取消</button>
            <button class="mb-btn primary" :disabled="!picked.length || !migrateTarget" @click="migrateSelected">搬过去</button>
          </div>
        </div>

        <!-- 导入导出 -->
        <div v-else-if="view==='io'" class="mb-sec">
          <div class="mb-row-title"><span>导入导出</span></div>
          <button class="mb-btn" @click="exportJson">导出这本记忆册</button>
          <textarea class="mb-textarea" v-model="ioText" rows="7" placeholder="把导出得到的 JSON 粘贴在这里…"></textarea>
          <div class="mb-actions">
            <button class="mb-btn" @click="go('toc')">取消</button>
            <button class="mb-btn primary" @click="importJson">导入</button>
          </div>
        </div>

        <!-- 配置 -->
        <div v-else-if="view==='config'" class="mb-sec">
          <div class="mb-row-title"><span>配置</span><span class="mb-dim">改动立即生效</span></div>
          <div class="mb-cfg-row">
            <span>启用长期记忆</span>
            <span class="mb-sw" :class="{ on: cfg.enable_memory }" @click="cfg.enable_memory = !cfg.enable_memory"></span>
          </div>
          <div class="mb-cfg-row">
            <span>启用提示记忆</span>
            <span class="mb-sw" :class="{ on: cfg.enable_prompt_memory }" @click="cfg.enable_prompt_memory = !cfg.enable_prompt_memory"></span>
          </div>
          <div class="mb-cfg-row">
            <span>提示记忆注入间隔（轮）</span>
            <input class="mb-input num" type="number" min="1" max="99" v-model.number="cfg.prompt_interval">
          </div>
          <div class="mb-cfg-row">
            <span>启用 AI 语义导入</span>
            <span class="mb-sw" :class="{ on: cfg.enable_ai_import }" @click="cfg.enable_ai_import = !cfg.enable_ai_import"></span>
          </div>
          <div class="mb-cfg-row">
            <span>AI 导入供应商</span>
            <select class="mb-select select" v-model="aiCfg.provider_id">
              <option value="">跟随系统</option>
              <option v-for="p in providers" :key="p.id" :value="p.id">{{ p.id }}</option>
            </select>
          </div>
          <div class="mb-row-title"><span>AI 工作提示词</span></div>
          <textarea class="mb-textarea" v-model="aiCfg.prompt" rows="3" placeholder="留空使用内置默认"></textarea>
          <div class="mb-actions">
            <button class="mb-btn" @click="go('toc')">取消</button>
            <button class="mb-btn primary" @click="saveCfg">保存</button>
          </div>
        </div>
      </div>

      <div class="mb-toast" :class="{ err: msgErr }" v-if="msg">{{ msg }}</div>
    </div>
  </div>
  `,
};
