/* ===== 资源库（Assets）：IndexedDB 统一资源库的可视化管理 =====
 * 字节都在 astrweb.assets（主键 = 内容哈希），会话 / 画墙 / 头像只存引用。
 * 这里负责：浏览、预览、按「是否被引用 / 大小」筛选、批量删除。
 * 删除被引用的资源会让对应的图变空白，所以会二次确认。
 */
window.Pages = window.Pages || {};
Pages.Assets = {
  data() {
    return {
      rows: [],              // { seq, hash, len, at, refs, kind, thumb, loaded }
      loading: false, busy: false,
      filter: 'all',         // all | free | big
      sort: 'new',           // new | size | old
      sel: {},
      msg: '', err: false,
      preview: null,         // { seq, hash, kind, len, at, data }
    };
  },
  computed: {
    archived() {
      try { return (typeof store !== 'undefined' && store.archive) ? store.archive : []; } catch (e) { return []; }
    },
    shown() {
      let a = this.rows.slice();
      if (this.filter === 'free') a = a.filter(x => !x.refs);
      else if (this.filter === 'big') a = a.filter(x => (x.len || 0) > 1024 * 1024);
      if (this.sort === 'size') a.sort((x, y) => (y.len || 0) - (x.len || 0));
      else if (this.sort === 'old') a.sort((x, y) => (x.at || 0) - (y.at || 0));
      else a.sort((x, y) => (y.at || 0) - (x.at || 0));
      return a;
    },
    stats() {
      const total = this.rows.length;
      const bytes = this.rows.reduce((s, r) => s + (r.len || 0), 0);
      const free = this.rows.filter(r => !r.refs);
      return { total, bytes, freeN: free.length, freeBytes: free.reduce((s, r) => s + (r.len || 0), 0) };
    },
    selN() { return this.rows.filter(r => this.sel[r.hash]).length; },
  },
  mounted() { this.refresh(); },
  methods: {
    fmtSize(n) {
      n = Number(n) || 0;
      if (n < 1024) return n + ' B';
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
      if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
      return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    },
    fmtTime(t) {
      if (!t) return '—';
      const d = new Date(Number(t));
      const p = n => String(n).padStart(2, '0');
      return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    },
    async refresh() {
      if (typeof DB === 'undefined' || !DB || !DB.assetMap) { this.msg = '资源库接口不可用'; this.err = true; return; }
      this.loading = true; this.msg = '';
      try {
        const map = await DB.assetMap(100000);
        const refs = this.buildRefs();
        this.rows = (map || []).map(x => ({
          seq: x.seq || 0, hash: x.hash || '', len: x.len || 0, at: x.at || 0,
          refs: refs[x.hash] || 0, kind: '', thumb: '', loaded: false,
        })).filter(x => x.hash);
        this.sel = {};
        await this.hydrate(120);
      } catch (e) {
        this.msg = '读取失败：' + (e && e.message ? e.message : e); this.err = true;
      }
      this.loading = false;
    },
    /* ===== 归档会话：正文在 archive 表，这里只读索引，点开才取正文 ===== */
    async loadArchived(id) {
      const conv = await DB.archiveGet(id);
      if (!conv) { this.msg = '归档正文读不出来'; this.err = true; return null; }
      const i = (store.archive || []).findIndex(x => x.id === id);
      if (i >= 0) store.archive.splice(i, 1);
      store.saveArchive();
      if (!(store.conversations || []).some(x => x.id === conv.id)) store.conversations.unshift(conv);
      await DB.putConv(conv);
      await DB.archiveDel(id);
      return conv;
    },
    async openArchived(t) {
      const conv = await this.loadArchived(t.id);
      if (!conv) return;
      try { store.activeConvId = conv.id; } catch (e) { }
      try { store.page = 'chat'; } catch (e) { }
    },
    async restoreArchived(t) {
      const conv = await this.loadArchived(t.id);
      if (!conv) return;
      this.msg = '已恢复「' + (conv.title || conv.id) + '」';
      this.err = false;
    },
    async purgeArchived(t) {
      if (!await this.$confirm('彻底删除这个归档会话？不可恢复。')) return;
      const i = (store.archive || []).findIndex(x => x.id === t.id);
      if (i >= 0) store.archive.splice(i, 1);
      store.saveArchive();
      await DB.archiveDel(t.id);
      this.msg = '已彻底删除';
      this.err = false;
    },

    /* 谁在用这些字节：会话附件（refId / sendRefId，老数据直接拿 dataUrl 现算哈希）、
       画墙条目（refId / thumbHash）、伙伴头像、会话背景。只统计次数，不读字节 */
    buildRefs() {
      const out = {};
      const add = h => { if (h) out[h] = (out[h] || 0) + 1; };
      const bk = s => { try { return /^(data:|blob:|https?:)/i.test(String(s || '')) ? DB._bkey(String(s)) : ''; } catch (e) { return ''; } };
      let S = {};
      try { S = (typeof store !== 'undefined' && store) ? store : (window.store || {}); } catch (e) { S = {}; }
      for (const c of (S.conversations || [])) {
        for (const m of (c.messages || [])) {
          for (const a of (m.attachments || [])) {
            if (!a) continue;
            add(a.refId || bk(a.dataUrl));
            add(a.sendRefId || bk(a.sendUrl));
          }
        }
      }
      try {
        const list = JSON.parse(localStorage.getItem('ae.mindcore.pic.v1') || '[]');
        for (const p of (Array.isArray(list) ? list : [])) { add(p.refId); add(p.thumbHash); }
      } catch (e) { /* 画墙没数据 */ }
      for (const c of (S.companions || [])) {
        for (const k of ['avatar', 'avatarBig', 'avatarFull']) add(bk(c[k]));
      }
      try {
        const bgs = S.chatBg || {};
        for (const k in bgs) {
          const v = bgs[k];
          if (typeof v === 'string') add(bk(v));
          else if (v && v.url) add(bk(v.url));
        }
      } catch (e) { /* 没有背景 */ }
      return out;
    },
    kindOf(data) {
      const s = String(data || '');
      if (/^data:image\//i.test(s)) return 'image';
      if (/^data:video\//i.test(s)) return 'video';
      if (/^data:audio\//i.test(s)) return 'audio';
      return 'file';
    },
    /* 缩略图只留 160px 的小图，读完就把原字节丢掉，避免整库塞进内存 */
    thumbOf(data) {
      const s = String(data || '');
      if (!/^data:image\//i.test(s)) return Promise.resolve('');
      return new Promise(resolve => {
        const img = new Image();
        img.onload = () => {
          try {
            const w = 160, h = Math.max(1, Math.round((img.height || 1) * (w / (img.width || 1))));
            const cv = document.createElement('canvas');
            cv.width = w; cv.height = Math.min(h, 160);
            cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
            resolve(cv.toDataURL('image/jpeg', 0.72));
          } catch (e) { resolve(''); }
        };
        img.onerror = () => resolve('');
        img.src = s;
      });
    },
    async hydrate(n) {
      const todo = this.rows.filter(r => !r.loaded).slice(0, n || 40);
      if (!todo.length) return;
      this.busy = true;
      for (const r of todo) {
        try {
          const a = await DB._assetByHash(r.hash);
          const data = (a && a.data) || '';
          r.kind = data ? this.kindOf(data) : '缺失';
          r.thumb = data ? await this.thumbOf(data) : '';
        } catch (e) { r.kind = '缺失'; }
        r.loaded = true;
      }
      this.busy = false;
    },
    async open(r) {
      if (!r) return;
      if (r.kind && r.kind !== 'image') { this.msg = '#' + r.seq + ' 不是图片，没有可预览的画面'; this.err = false; return; }
      try {
        const a = await DB._assetByHash(r.hash);
        if (!a || !a.data) { this.msg = '这个资源已经取不到字节了'; this.err = true; return; }
        this.preview = { seq: r.seq, hash: r.hash, len: r.len, at: r.at, kind: this.kindOf(a.data), data: a.data };
      } catch (e) { this.msg = '读取失败：' + e.message; this.err = true; }
    },
    async del(list) {
      const arr = (list || []).filter(Boolean);
      if (!arr.length) return;
      const used = arr.filter(r => r.refs > 0);
      if (used.length && !window.confirm('其中有 ' + used.length + ' 个资源仍被会话 / 画墙 / 头像引用，删掉后那些图会变空白。确定继续？')) return;
      this.busy = true;
      try {
        const n = await DB.delAssets(arr.map(r => r.hash));
        const gone = {};
        for (const r of arr) gone[r.hash] = 1;
        this.rows = this.rows.filter(r => !gone[r.hash]);
        this.msg = '已删除 ' + n + ' 个资源'; this.err = false;
      } catch (e) { this.msg = '删除失败：' + e.message; this.err = true; }
      this.busy = false;
    },
    delSel() { this.del(this.rows.filter(r => this.sel[r.hash])); },
    delFree() {
      const arr = this.rows.filter(r => !r.refs);
      if (!arr.length) { this.msg = '没有未引用的资源'; this.err = false; return; }
      if (!window.confirm('删除全部未引用的 ' + arr.length + ' 个资源（约 ' + this.fmtSize(arr.reduce((s, r) => s + (r.len || 0), 0)) + '）？')) return;
      this.del(arr);
    },
    toggleAll(on) { for (const r of this.shown) this.sel[r.hash] = !!on; },
    iconOf(r) {
      if (r.kind === 'audio') return 'mic';
      if (r.kind === 'video' || r.kind === 'image') return 'image';
      return 'file';
    },
  },
  template: `
  <div class="page page-narrow">
    <div class="page-head">
      <div>
        <div class="page-title">资源库</div>
        <div class="page-sub">IndexedDB 里的图片 / 音频 / 文件字节。会话、画墙、头像都只存引用，这里可以直接看、直接删</div>
      </div>
      <div class="asset-ops">
        <button class="btn" @click="refresh()" :disabled="loading || busy">刷新</button>
        <button class="btn" @click="hydrate(120)" :disabled="busy || loading">补读缩略图</button>
        <button class="btn danger" @click="delFree()" :disabled="busy || loading || !stats.freeN">清理未引用（{{ stats.freeN }}）</button>
      </div>
    </div>

    <div class="asset-stat">
      <span>共 <b>{{ stats.total }}</b> 个</span>
      <span>占用 <b>{{ fmtSize(stats.bytes) }}</b></span>
      <span>未引用 <b>{{ stats.freeN }}</b> 个 / {{ fmtSize(stats.freeBytes) }}</span>
      <span v-if="busy" class="asset-hint">处理中…</span>
      <span v-if="msg" :class="['asset-hint', err ? 'err' : 'ok']">{{ msg }}</span>
    </div>

    <div class="asset-bar">
      <div class="asset-tabs">
        <button :class="{ on: filter === 'all' }" @click="filter = 'all'">全部</button>
        <button :class="{ on: filter === 'free' }" @click="filter = 'free'">仅未引用</button>
        <button :class="{ on: filter === 'big' }" @click="filter = 'big'">大于 1MB</button>
        <button :class="{ on: filter === 'archive' }" @click="filter = 'archive'">归档会话（{{ archived.length }}）</button>
      </div>
      <div class="asset-tabs">
        <button :class="{ on: sort === 'new' }" @click="sort = 'new'">最新</button>
        <button :class="{ on: sort === 'size' }" @click="sort = 'size'">最大</button>
      </div>
      <span class="asset-grow"></span>
      <span v-if="selN" class="asset-seln">已选 {{ selN }} 个
        <button class="btn tiny danger" @click="delSel()" :disabled="busy">删除</button>
      </span>
      <label class="asset-check"><input type="checkbox" @change="toggleAll($event.target.checked)"> 全选当前</label>
    </div>

    <div v-if="filter === 'archive'" class="asset-list">
      <div v-for="t in archived" :key="t.id" class="asset-row">
        <span class="asset-thumb"><ico name="inbox" :size="18"/></span>
        <div class="asset-meta">
          <div class="asset-name">{{ t.title }}</div>
          <div class="asset-sub">{{ t.msgs }} 条 · {{ fmtTime(t.at) }} 归档 · 正文在库里，不占内存</div>
        </div>
        <button class="btn tiny" @click="openArchived(t)">打开</button>
        <button class="btn tiny" @click="restoreArchived(t)">恢复</button>
        <button class="btn tiny danger" @click="purgeArchived(t)">删除</button>
      </div>
      <div v-if="!archived.length" class="asset-empty">归档里还没有会话</div>
    </div>

    <div v-else class="asset-list">
      <div v-for="r in shown" :key="r.hash" class="asset-row" :class="{ used: r.refs > 0 }">
        <input type="checkbox" v-model="sel[r.hash]">
        <div class="asset-thumb" @click="open(r)">
          <img v-if="r.thumb" :src="r.thumb" alt="">
          <ico v-else :name="iconOf(r)" :size="18"/>
        </div>
        <div class="asset-meta" @click="open(r)">
          <div class="asset-name">#{{ r.seq }} <em>{{ r.kind || '读取中' }}</em></div>
          <div class="asset-sub">{{ fmtSize(r.len) }} · {{ fmtTime(r.at) }} ·
            <span :class="{ red: r.refs > 0 }">{{ r.refs ? ('被引用 ' + r.refs + ' 处') : '未引用' }}</span>
          </div>
        </div>
        <button class="btn tiny danger" @click="del([r])" :disabled="busy">删除</button>
      </div>
      <div v-if="loading" class="asset-empty">正在读取资源清单…</div>
      <div v-else-if="!shown.length" class="asset-empty">这一栏里还没有资源</div>
    </div>

    <div v-if="preview" class="asset-pv" @click="preview = null">
      <img :src="preview.data" alt="" @click.stop>
      <div class="asset-pv-cap" @click.stop>#{{ preview.seq }} · {{ fmtSize(preview.len) }} · {{ fmtTime(preview.at) }}</div>
    </div>
  </div>
  `,
};
