/* ===== 数据概况页：概况 / 会话管理 双标签 + 迁移导出入口 ===== */
window.Pages = window.Pages || {};
Pages.Dashboard = {
  data() {
    return {
      storage: null, now: Date.now(),
      tab: 'overview', importing: false,
      showEditor: false, editId: '', editJson: '', editErrors: [],
      codeBlocks: [], hotBlock: -1, codeScroll: 0, lineCount: 1, edIds: [], edCtxColor: '#5b8cff', edCtxIds: [], edCtxErr: '',
      /* 左栏（模型本轮所见）的快照：打开编辑器那一刻算好，之后不随 JSON 编辑变化 */
      edAllMsgs: [], edCtxMsgs: [], edCtxTok: 0, edSumText: '', edSumTok: 0, edSumCnt: 0, edSumLocal: false, edSumKeep: '',
      edSumEdit: false, edSumDraft: '', edKeepDraft: '', edCutCnt: 0, edTotal: 0,
      /* 左栏就地改正文：双击正文或点「改」进入，保存后直接写回右栏 JSON */
      edCtxEditId: '', edCtxDraft: '',
      /* 顶部勾选：可视化 / JSON，默认只看可视化；两个都勾才分栏 */
      showVis: true, showJson: false, hotMsgBi: -1,
      /* 导出面板（两栏共用一个内联面板） */
      exOpen: false, exSrc: '', exFrom: 1, exTo: 1, exPad: true, exFmt: 'md', exPreview: '',
      edTrash: [], showTrash: false, showBin: false,
      showIdModal: false, targetConv: null, newConvIdInput: '', idSaving: false,
      showSnaps: false, snapConvId: '', snapList: [], snapLoading: false,
    };
  },
  _ed: {
    /* ---- 会话消息裁剪编辑器：JSON + 左侧行号列，hover 一段即可裁掉 ---- */
    openEditor(c) {
      this.editId = c.id;
      this.editErrors = [];
      /* 图片/视频/文件的二进制不在这里摊开（一条 base64 几十上百 KB，编辑器会卡死），
         只给概要；保存时按 id 合并原记录，附件原样保留。
         空正文的消息（纯图 / 消费过的图）补一句占位：空字符串既过不了结构检查，
         进了模型上下文也只是一片空白，不如明确写一句"图片已被消费" */
      /* 墓碑消息（已删除、还在盘上等物理覆盖）不展示、不参与编辑：
         它们已经躺进废纸篓，展示出来只会让人误以为没删掉 */
      const msgs = (c.messages || []).filter(m => m && !m._del).map(m => {
        const atts = Array.isArray(m.attachments) ? m.attachments : [];
        const imgN = atts.filter(a => a.type === 'image').length;
        let content = String(m.content == null ? '' : m.content);
        if (!content.trim() && !m.duet && !m.media) {
          if (imgN) content = imgN > 1 ? '[' + imgN + ' 张图片已被消费]' : '[图片已被消费]';
          else if (atts.length) content = '[' + atts.length + ' 个附件已被消费]';
          else content = m.role === 'assistant' ? '[空回复]' : '[图片已被消费]';
        }
        const o = { id: m.id, role: m.role, content, ts: m.ts };
        if (atts.length) o.attachments = atts.map(a => ({ type: a.type, name: a.name || '' }));
        return o;
      });
      this.editJson = JSON.stringify(msgs, null, 2);
      this.edIds = msgs.map(m => m.id);
      /* 颜色跟着这个会话的角色走（和聊天页的浅重点色是同一个来源） */
      const _cp = (this.s.companions || []).find(x => x.id === c.companionId)
        || (this.s.companions || [])[0];
      this.edCtxColor = (_cp && _cp.color) || '#5b8cff';
      /* 上下文窗口内的消息：优先现场算（借聊天页挂在 store 上的同一套裁剪算法），
         算不出来再退回上次落库的 _ctxIds。两条都没有就老实留空，不猜。 */
      let _ids = [];
      try { if (typeof this.s.ctxRangeOf === 'function') _ids = this.s.ctxRangeOf(c) || []; } catch (e) { _ids = []; }
      if (!_ids.length) _ids = (c._ctxIds || []).slice();
      if (!_ids.length) {
        const rg = window.__ctxRange;
        if (rg && rg.convId === c.id && rg.ids) _ids = rg.ids.slice();
      }
      this.edCtxIds = _ids;
      /* 算不出来时把原因带出来（没有可用角色 / 成员表对不上 / 算法抛错），不要只显示一句笼统的话 */
      this.edCtxErr = _ids.length ? '' : (window.__ctxErr || '');
      /* 左栏快照：edCtxIds 对应的原文（按会话顺序）+ 摘要覆盖范围。
         纯展示，不改裁剪；序号用完整历史里的 1 起下标。 */
      const _all = msgs.map((m, i) => ({ i: i + 1, id: m.id, role: m.role, ts: m.ts, content: m.content }));
      this.edAllMsgs = _all;
      this.edTotal = _all.length;
      const _sum = (c.contextSummary && String(c.contextSummary.text || '').trim()) ? c.contextSummary : null;
      this.edSumText = _sum ? String(_sum.text) : '';
      this.edSumTok = _sum ? Util.estTokens(_sum.text) : 0;
      this.edSumLocal = !!(_sum && _sum.local);
      this.edSumKeep = String((c.contextSummary && c.contextSummary.keep) || '');   // 人工保留：用户手写、永不重压（摘要被自动清掉时也保留）
      this.edSumEdit = false;
      this.edSumCnt = 0;
      if (_sum && _sum.coversId) {
        const ci = _all.findIndex(m => m.id === _sum.coversId);
        if (ci >= 0) this.edSumCnt = ci + 1;   // 覆盖条数 = coversId 的下标 + 1
      }
      const _set = {};
      _ids.forEach(id => { _set[id] = 1; });
      this.edCtxMsgs = _all.filter(m => m.id && _set[m.id])
        .map(m => Object.assign({}, m, { tok: Util.estTokens(m.content) }));
      this.edCtxTok = this.edCtxMsgs.reduce((a, m) => a + m.tok, 0);
      this.edCutCnt = this.edCtxMsgs.length ? (this.edCtxMsgs[0].i - 1) : 0;
      this.exOpen = false;
      this.hotBlock = -1;
      this.codeScroll = 0;
      this.edTrash = [];
      DB.trashAll().then(l => { this.edTrash = l; });   // 全局废纸篓：含聊天页删的、别的会话裁的
      this.showTrash = false;
      this.refreshBlocks();
      this.syncCtxFromJson();   // 给左栏每条挂上右栏块号（行区间），之后跟着右栏走
      this.showVis = true; this.showJson = false;   // 每次打开先看可视化
      this.hotMsgBi = -1;
      this.showEditor = true;
    },
    _parse() {
      try { return { ok: true, data: JSON.parse(this.editJson) }; }
      catch (e) { return { ok: false, errors: ['JSON 语法错误：' + e.message] }; }
    },
    /* 扫描 JSON 文本，算出顶层数组里每个对象占哪几行（1 起算）。
       自己的小扫描器：字符串里的括号、转义引号都要跳过，否则块边界会歪 */
    refreshBlocks() {
      const text = String(this.editJson || '');
      const lines = text.split('\n');
      this.lineCount = Math.max(1, lines.length);
      const blocks = [];
      let depth = 0, start = -1, inStr = false, esc = false;
      for (let li = 0; li < lines.length; li++) {
        const L = lines[li];
        for (let ci = 0; ci < L.length; ci++) {
          const ch = L[ci];
          if (inStr) {
            if (esc) esc = false;
            else if (ch === '\\') esc = true;
            else if (ch === '"') inStr = false;
            continue;
          }
          if (ch === '"') { inStr = true; continue; }
          if (ch === '{' || ch === '[') {
            depth++;
            if (depth === 2 && ch === '{' && start < 0) start = li;
          } else if (ch === '}' || ch === ']') {
            if (depth === 2 && ch === '}' && start >= 0) {
              blocks.push({ i: blocks.length, a: start + 1, b: li + 1 });
              start = -1;
            }
            depth--;
            if (depth < 0) depth = 0;
          }
        }
      }
      this.codeBlocks = blocks;
      if (this.hotBlock >= blocks.length) this.hotBlock = -1;
    },
    blockTop(b) { return 10 + (b.a - 1) * 19; },
    blockH(b) { return Math.max(19, (b.b - b.a + 1) * 19); },
    /* ---- 左栏跟右栏联动：同一份数据，左改右同步、右改左同步 ---- */
    /* 右栏 JSON → 左栏：窗口内消息按 JSON 现有内容重建，顺带记下它在右栏占哪一块 */
    syncCtxFromJson() {
      const r = this._parse();
      if (!r.ok) return;
      const arr = Array.isArray(r.data) ? r.data : [];
      const set = {};
      (this.edCtxIds || []).forEach(id => { set[id] = 1; });
      const out = [];
      arr.forEach((m, i) => {
        if (!m || !set[m.id]) return;
        out.push({
          bi: i, i: i + 1, id: m.id, role: m.role, ts: m.ts,
          content: String(m.content == null ? '' : m.content),
          tok: Util.estTokens(m.content),
        });
      });
      this.edCtxMsgs = out;
      this.edCtxTok = out.reduce((a, m) => a + m.tok, 0);
      this.edCutCnt = out.length ? (out[0].i - 1) : 0;
      if (this.edCtxEditId && !out.some(m => m.id === this.edCtxEditId)) this.edCtxEditId = '';
    },
    /* 右栏每次输入：行号列先重算，正文同步慢半拍（避免每敲一个字就整段重解析） */
    onJsonInput() {
      this.refreshBlocks();
      clearTimeout(this._ctxTimer);
      this._ctxTimer = setTimeout(() => this.syncCtxFromJson(), 260);
    },
    /* 这条消息在右栏占哪几行（单击徽标跳过去） */
    edCtxLines(m) {
      const b = m && this.codeBlocks[m.bi];
      if (!b) return '';
      return b.a === b.b ? String(b.a) : (b.a + '–' + b.b);
    },
    edCtxEditStart(m) {
      if (!m || !m.id) return;
      this.edCtxEditId = m.id;
      this.edCtxDraft = m.content || '';
    },
    /* 编辑框高度：按草稿行数，3–14 行 */
    edCtxRows() {
      return Math.min(14, Math.max(3, String(this.edCtxDraft || '').split('\n').length));
    },
    edCtxEditCancel() { this.edCtxEditId = ''; this.edCtxDraft = ''; },
    /* 左栏保存：写回右栏 JSON（整体重新序列化，块边界随之重算） */
    edCtxEditSave(m) {
      const r = this._parse();
      const arr = r.ok && Array.isArray(r.data) ? r.data : null;
      if (!arr) { this.editErrors = ['右栏 JSON 有错，先修好再保存']; return; }
      const idx = arr.findIndex(x => x && x.id === m.id);
      if (idx < 0) { this.$toast('右栏里找不到这条消息', 'err'); return; }
      arr[idx].content = this.edCtxDraft;
      this.editJson = JSON.stringify(arr, null, 2);
      this.editErrors = [];
      this.edCtxEditId = ''; this.edCtxDraft = '';
      this.refreshBlocks();
      this.syncCtxFromJson();
      this.$toast('已保存 · 右栏同步');
    },
    edJumpLine(m) {
      const b = this.codeBlocks[m.bi];
      if (!b) return;
      if (!this.showJson) this.showJson = true;   // JSON 被收起时先摊开，别点了没反应
      const ta = this.$refs.edTa;
      if (!ta) return;
      ta.focus();
      this._syncLock = 1;
      ta.scrollTop = Math.max(0, 10 + (b.a - 1) * 19 - 10);
      this.codeScroll = ta.scrollTop;
      this.hotBlock = m.bi;
      setTimeout(() => { this._syncLock = 0; }, 80);
    },
    /* 卡片在滚动容器里的位置（offsetTop 不可靠：容器的 offsetParent 不是它自己） */
    _cardTop(box, el) {
      return el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    },
    /* 上下文窗口内的消息段：在 JSON 后面垫一层角色浅色底。
       数据来自聊天页算好的 window.__ctxRange（那边才有模型/预算），这里只负责画。
       段序号与消息顺序一一对应（JSON 顶层数组就是消息数组）。 */
    ctxRects() {
      const ids = this.edCtxIds || [];
      if (!ids.length) return [];
      const set = {};
      ids.forEach(id => { set[id] = 1; });
      const out = [];
      (this.codeBlocks || []).forEach((b, i) => {
        const id = (this.edIds || [])[i];
        if (!id || !set[id]) return;
        out.push({ k: 'c' + i, top: 10 + (b.a - 1) * 19 - this.codeScroll, height: Math.max(19, (b.b - b.a + 1) * 19) });
      });
      return out;
    },
    /* 右栏滚动只记位置；定位只在点击时发生（点哪一条才跳哪一条） */
    onCodeScroll(e) { this.codeScroll = e.target.scrollTop; },
    /* 点右栏某一行 → 左栏滚到那条并闪一下（不在窗口里的块不跳） */
    onCodeClick(e) {
      const ta = e.target;
      const y = e.offsetY + (ta.scrollTop || 0) - 10;
      const line = Math.floor(y / 19) + 1;
      const b = (this.codeBlocks || []).find(x => line >= x.a && line <= x.b);
      const box = this.$refs.ctxBody;
      if (!b || !box) return;
      const el = box.querySelector('.ed-row[data-bi="' + b.i + '"]');
      if (!el) return;   // 这一块不在上下文窗口里
      this.hotMsgBi = b.i;
      this.hotBlock = b.i;
      box.scrollTop = Math.max(0, this._cardTop(box, el) - 8);
      clearTimeout(this._hotTimer);
      this._hotTimer = setTimeout(() => { this.hotMsgBi = -1; }, 1200);
    },
    /* 顶部勾选：两个都勾 = 分栏；只勾一个 = 单页占满 */
    togglePane(k) {
      if (k === 'vis') this.showVis = !this.showVis; else this.showJson = !this.showJson;
      if (!this.showVis && !this.showJson) { if (k === 'vis') this.showJson = true; else this.showVis = true; }
    },
    /* hover 落在哪一行 → 命中哪一段 */
    onCodeMove(e) {
      const ta = e.target;
      const y = e.offsetY + (ta.scrollTop || 0) - 10;
      const line = Math.floor(y / 19) + 1;
      let hit = -1;
      for (const b of this.codeBlocks) { if (line >= b.a && line <= b.b) { hit = b.i; break; } }
      if (this.hotBlock !== hit) this.hotBlock = hit;
    },
    /* 裁掉 hover 的那一段：直接改 JSON 文本，块边界重算；原文进 edTrash 可恢复 */
    edDelBlock(i) {
      const r = this._parse();
      if (!r.ok) { this.editErrors = r.errors; return; }
      const arr = Array.isArray(r.data) ? r.data : [];
      if (i < 0 || i >= arr.length) return;
      const removed = arr.splice(i, 1)[0];
      this.editJson = JSON.stringify(arr, null, 2);
      const conv = this.s.conversations.find(c => c.id === this.editId);
      const entry = { k: 't' + Date.now() + Math.floor(Math.random() * 999), idx: i, msg: removed, convId: this.editId, convTitle: (conv && conv.title) || '', at: Date.now() };
      this.edTrash = [entry].concat(this.edTrash);
      DB.trashSet(this.edTrash);
      this.hotBlock = -1;
      this.editErrors = [];
      this.refreshBlocks();
      this.$toast('已裁掉第 ' + (i + 1) + ' 条 · 可回收');
    },
    /* ---- 废纸篓：一条条看得到、能单独放回 ---- */
    /* 会话管理页直接开垃圾箱：先刷新持久库，再显示 */
    async openBin() {
      this.showBin = !this.showBin;
      if (!this.showBin) return;
      try { this.edTrash = await DB.trashAll(); }
      catch (e) { console.warn('openBin', e); this.$toast('读取垃圾箱失败', 'err'); }
    },
    /* 已删会话（回收箱 store.trash）：放回会话列表 / 彻底删除 */
    binRestoreConv(t, i) {
      if (!t || !t.conv) return;
      this.s.trash.splice(i, 1);
      this.s.saveTrash();
      const c = t.conv;
      if (!(this.s.conversations || []).some(x => x.id === c.id)) this.s.conversations.unshift(c);
      DB.putConv(c);
      this.$toast('已放回「' + (c.title || c.id) + '」');
    },
    async binPurgeConv(i) {
      if (!await this.$confirm('彻底删除这个会话？不可恢复（消息废纸篓里也不再保留）。')) return;
      this.s.trash.splice(i, 1);
      this.s.saveTrash();
      this.$toast('已彻底删除');
    },
    /* 归档：正文搬进 archive 表，状态只留索引；点开时才读正文 */
    async archiveConv(c) {
      if (!c) return;
      const i = (this.s.conversations || []).findIndex(x => x.id === c.id);
      if (i < 0) return;
      this.s.conversations.splice(i, 1);
      try { await DB.archivePut(c); } catch (e) { }
      try { await DB.deleteConv(c.id); } catch (e) { }
      this.s.archive = this.s.archive || [];
      this.s.archive.unshift({
        id: c.id, title: c.title || c.id,
        msgs: (c.messages || []).length, at: Date.now(),
      });
      this.s.saveArchive();
      this.$toast('已归档「' + (c.title || c.id) + '」，正文已落库');
    },
    async restoreArchive(t, i) {
      if (!t || !t.id) return null;
      const conv = await DB.archiveGet(t.id);
      if (!conv) { this.$toast('归档正文读不出来'); return null; }
      this.s.archive.splice(i, 1);
      this.s.saveArchive();
      if (!(this.s.conversations || []).some(x => x.id === conv.id)) this.s.conversations.unshift(conv);
      try { await DB.putConv(conv); } catch (e) { }
      try { await DB.archiveDel(t.id); } catch (e) { }
      this.$toast('已恢复「' + (conv.title || conv.id) + '」');
      return conv;
    },
    async openArchive(t, i) {
      const conv = await this.restoreArchive(t, i);
      if (conv) this.openConv(conv.id);
    },
    async purgeArchive(i) {
      const t = (this.s.archive || [])[i];
      if (!await this.$confirm('彻底删除这个归档会话？不可恢复。')) return;
      this.s.archive.splice(i, 1);
      this.s.saveArchive();
      if (t && t.id) { try { await DB.archiveDel(t.id); } catch (e) { } }
      this.$toast('已彻底删除');
    },
    binRow(t) {
      const m = (t && t.msg) || {};
      const role = m.role === 'user' ? '我' : (m.role === 'system' ? '系统' : 'AI');
      const txt = String(m.content || '').replace(/\s+/g, ' ').trim();
      const tag = (t.convId && t.convId !== this.editId && t.convTitle) ? '【' + t.convTitle + '】' : '';
      return tag + role + ' · ' + (m.ts ? Util.fmtTime(m.ts) : '—') + ' · ' + (txt.length > 36 ? txt.slice(0, 36) + '…' : (txt || '（空）'));
    },
    /* 把某条按原位置插回去：本会话的插回 JSON；别的会话的直接写回那个会话 */
    async edRestoreOne(k) {
      const t = this.edTrash.find(x => x.k === k);
      if (!t) return;
      if (t.convId === this.editId) {
        const r = this._parse();
        if (!r.ok) { this.editErrors = r.errors; return; }
        const arr = Array.isArray(r.data) ? r.data : [];
        arr.splice(Math.min(Math.max(t.idx || 0, 0), arr.length), 0, t.msg);
        this.editJson = JSON.stringify(arr, null, 2);
        this.hotBlock = -1;
        this.refreshBlocks();
      } else {
        const c = this.s.conversations.find(c => c.id === t.convId);
        if (!c) { this.$toast('原会话已被删除，这条放不回去', 'err'); return; }
        const at = Math.min(Math.max(t.idx || 0, 0), (c.messages || []).length);
        c.messages.splice(at, 0, t.msg);
        DB.putConv(c);
      }
      this.edTrash = this.edTrash.filter(x => x.k !== k);
      DB.trashSet(this.edTrash);
      this.$toast('已放回' + (t.convId !== this.editId && t.convTitle ? '「' + t.convTitle + '」' : ''));
    },
    edDropTrash(k) {
      this.edTrash = this.edTrash.filter(t => t.k !== k);
      DB.trashSet(this.edTrash);
    },
    /* 全部放回：本会话的从后往前插进 JSON，别的会话的逐条写回各自会话 */
    async edRestoreAll() {
      const same = this.edTrash.filter(t => t.convId === this.editId);
      const other = this.edTrash.filter(t => t.convId !== this.editId);
      if (same.length) {
        const r = this._parse();
        if (!r.ok) { this.editErrors = r.errors; return; }
        let arr = Array.isArray(r.data) ? r.data : [];
        same.slice().sort((x, y) => y.idx - x.idx).forEach(it => arr.splice(Math.min(Math.max(it.idx || 0, 0), arr.length), 0, it.msg));
        this.editJson = JSON.stringify(arr, null, 2);
        this.hotBlock = -1;
        this.refreshBlocks();
      }
      let nOther = 0;
      for (const t of other) {
        const c = this.s.conversations.find(c => c.id === t.convId);
        if (!c) continue;
        const at = Math.min(Math.max(t.idx || 0, 0), (c.messages || []).length);
        c.messages.splice(at, 0, t.msg);
        DB.putConv(c);
        nOther++;
      }
      const n = this.edTrash.length;
      this.edTrash = [];
      DB.trashSet([]);
      this.$toast('已放回 ' + n + ' 条' + (nOther ? '（' + nOther + ' 条进了别的会话）' : ''));
    },
    edClearTrash() {
      const n = this.edTrash.length;
      this.edTrash = [];
      DB.trashSet([]);
      this.$toast(n ? '废纸篓已清空 · ' + n + ' 条彻底删除' : '废纸篓是空的');
    },
    edDropEmpty() {
      const r = this._parse();
      if (!r.ok) { this.editErrors = r.errors; return; }
      const arr = Array.isArray(r.data) ? r.data : [];
      const keep = [], dead = [];
      arr.forEach((m, i) => {
        const empty = m && typeof m === 'object' && !String(m.content || '').trim()
          && !(Array.isArray(m.attachments) && m.attachments.length);
        if (empty) dead.push({ k: 't' + Date.now() + Math.floor(Math.random() * 999), idx: i, msg: m, convId: this.editId, convTitle: (this.s.conversations.find(c => c.id === this.editId) || {}).title || '', at: Date.now() }); else keep.push(m);
      });
      this.editJson = JSON.stringify(keep, null, 2);
      this.edTrash = dead.reverse().concat(this.edTrash);
      DB.trashSet(this.edTrash);
      this.hotBlock = -1;
      this.refreshBlocks();
      this.$toast(dead.length ? '已裁掉 ' + dead.length + ' 条空消息 · 可回收' : '没有空消息');
    },
    /* 保存前只做结构性检查：能救的直接补，不再拿"content 为空"这种噪音拦人 */
    editorValidate() {
      const r = this._parse();
      if (!r.ok) return r.errors;
      if (!Array.isArray(r.data)) return ['顶层必须是消息数组 [ ... ]'];
      const errors = []; const ids = new Set();
      r.data.forEach((m, i) => {
        const at = '第 ' + (i + 1) + ' 条';
        if (!m || typeof m !== 'object') { errors.push(at + '：不是对象'); return; }
        if (!['user', 'assistant', 'system'].includes(m.role)) errors.push(at + '：role「' + (m.role === undefined ? '缺失' : m.role) + '」必须是 user / assistant / system');
        if (m.id) { if (ids.has(m.id)) errors.push(at + '：id「' + m.id + '」重复'); ids.add(m.id); }
        if (m.ts != null && !Number.isFinite(Number(m.ts))) errors.push(at + '：ts 必须是数字');
      });
      return errors;
    },
    async editorSave() {
      const errors = this.editorValidate();
      this.editErrors = errors;
      if (errors.length) { this.$toast('结构有 ' + errors.length + ' 处问题，不能保存', 'err'); return; }
      const conv = this.s.conversations.find(c => c.id === this.editId);
      if (!conv) return;
      const orig = new Map((conv.messages || []).map(m => [m.id, m]));
      const comp = this.s.companions.find(c => c.id === (conv.memberIds || [])[0]);
      const arr = JSON.parse(this.editJson);
      /* 手动删行也逃不掉：保存时少掉的消息先全部进废纸篓，进不去就不许保存 */
      const kept = new Set(arr.map(m => m.id).filter(Boolean));
      const gone = (conv.messages || [])
        .map((m, i) => ({ idx: i, msg: m }))
        .filter(d => d.msg.id && !d.msg._del && !kept.has(d.msg.id));
      if (gone.length) {
        try { await DB.trashAdd(conv, gone); }
        catch (e) { this.$toast('废纸篓写入失败，未保存', 'err'); return; }
        /* 编辑器里删掉的行也只盖墓碑：本体留在盘上，等门槛到了再渐进覆盖 */
        Util.markDead(conv.messages, gone.map(d => d.msg.id), 'dashboard:editorSave');
        /* 保存前先留一份「删之前」的快照（此时墓碑还在数组里，能完整还原） */
        try { await ConvSnap.snapshotNow(conv, 'editor'); } catch (e) { /* 留底失败不阻断保存 */ }
      }
      const graves = (conv.messages || []).filter(m => m && m._del);
      conv.messages = arr.map((m, i) => {
        /* 缺 id / ts 的（手写新增）在这里静默补齐，不逼用户点按钮 */
        if (!m.id) m.id = Util.uid();
        if (!m.ts) m.ts = Date.now() - (arr.length - i) * 1000;
        const o = orig.get(m.id);
        const base = o ? Object.assign({}, o) : { tokens: 0 };
        base.id = m.id; base.role = m.role; base.content = m.content;
        base.ts = Number(m.ts) || Date.now();
        base.companionId = base.role === 'assistant' ? (o && o.companionId) || (comp && comp.id) || null : null;
        base.tokens = Util.estTokens(base.content);
        delete base.streaming; delete base.error;
        /* 新加的消息没有原记录：编辑器里的 attachments 只是概要，不能当真附件存进去 */
        if (!o) delete base.attachments;
        return base;
      }).concat(graves);   // 墓碑原样并回去，别让「保存一次」把它变成物理删除
      conv.updatedAt = Util.now();
      try { await Util.sweepDead(conv); } catch (e) { /* 清理失败不影响保存 */ }
      DB.putConv(conv);
      this.closeEditor();
      this.$toast('已保存' + (gone.length ? ' · 删掉的 ' + gone.length + ' 条在废纸篓' : '') + '，共 ' + arr.length + ' 条消息');
    },
    /* 关掉裁剪编辑器：从聊天页「常用工具 → 消息可视化」进来时，关掉就直接回原会话 */
    closeEditor() {
      this.showEditor = false;
      if (this.s._toolBack) { this.s._toolBack = false; this.s.page = 'chat'; }
    },
    /* 清掉前情摘要：上一份如果是模型胡说 / 本地兜底，可以用这个重来。
       原文历史一条不动，下一轮会按「最近 K 轮 + 预算」重新压一次。 */
    async edClearSummary() {
      const conv = this.s.conversations.find(c => c.id === this.editId);
      if (!conv || !conv.contextSummary) return;
      if (!await this.$confirm('清除这份前情摘要？旧消息会重新进入上下文，下一轮再按原文重压。')) return;
      conv.contextSummary = null;
      try { DB.putConv(conv); } catch (e) { /* 写盘失败也只是下次重开还在 */ }
      this.edSumText = ''; this.edSumTok = 0; this.edSumCnt = 0; this.edSumLocal = false; this.edSumKeep = '';
      this.edSumEdit = false;
      this.$toast('已清除前情摘要 · 原文没动，下一轮会重新压');
    },
    /* 手动改写摘要 / 补「人工保留」：压缩模型常常漏掉工具调用逻辑这类要点，用户手写的部分单独存，
       buildSystemPrompt 里以【人工保留】注入；_compressContext 每次重压都会把它原样带回来 */
    edStartSumEdit() {
      this.edSumDraft = this.edSumText;
      this.edKeepDraft = this.edSumKeep;
      this.edSumEdit = true;
    },
    edCancelSumEdit() { this.edSumEdit = false; },
    async edSaveSum() {
      const conv = this.s.conversations.find(c => c.id === this.editId);
      if (!conv) return;
      const text = String(this.edSumDraft || '').trim();
      const keep = String(this.edKeepDraft || '').trim();
      if (!text && !keep) { this.$toast('摘要和人工保留都是空的 —— 想整段删掉请点「清除」', 'err'); return; }
      const base = conv.contextSummary || {};
      conv.contextSummary = Object.assign({}, base, { text, keep, edited: true });
      try { DB.putConv(conv); } catch (e) { this.$toast('写入失败，没保存', 'err'); return; }
      this.edSumText = text; this.edSumKeep = keep;
      this.edSumTok = Util.estTokens(text);
      this.edSumLocal = false; this.edSumEdit = false;
      this.$toast('已保存 · 人工保留每次压缩都会原样带着');
    },
    /* ---- 导出：左栏读快照，右栏读当前 editJson（所见即所导） ---- */
    edRoleName(role) {
      return role === 'user' ? '用户' : (role === 'system' ? '系统' : '助手');
    },
    _exList(src) {
      if (src === 'hist') {
        const r = this._parse();
        return (r.ok && Array.isArray(r.data)) ? r.data : null;
      }
      return this.edAllMsgs || [];
    },
    /* 自动补齐：起点若在 assistant 上，往前补到那条 user；终点若在 user 上，带上紧随的 assistant */
    _exPad(table, from, to) {
      let a = from, b = to;
      if (!this.exPad) return { a, b, padded: false };
      if (table[a - 1] && table[a - 1].role === 'assistant') {
        for (let i = a - 2; i >= 0; i--) {
          if (table[i] && table[i].role === 'user') { a = i + 1; break; }
        }
      }
      if (table[b - 1] && table[b - 1].role === 'user' && table[b] && table[b].role === 'assistant') b = b + 1;
      return { a, b, padded: a !== from || b !== to };
    },
    _exRange() {
      const table = this._exList(this.exSrc);
      if (!table || !table.length) return null;
      let from = Math.floor(Number(this.exFrom) || 0);
      let to = Math.floor(Number(this.exTo) || 0);
      if (from < 1) from = 1;
      if (to < 1) to = 1;
      if (from > table.length) from = table.length;
      if (to > table.length) to = table.length;
      if (from > to) { const t = from; from = to; to = t; }
      const p = this._exPad(table, from, to);
      return { table, from, to, a: p.a, b: p.b, padded: p.padded, total: table.length };
    },
    exCalc() {
      const rg = this._exRange();
      if (!rg) { this.exPreview = this.exSrc === 'hist' ? '当前 JSON 解析失败，无法导出' : '没有可导出的消息'; return; }
      const bits = [];
      if (rg.padded) bits.push('已补齐到完整轮次');
      if (rg.a > 1) bits.push(this.edSumText ? '前置摘要' : '前置省略 ' + (rg.a - 1) + ' 条');
      if (rg.b < rg.total) bits.push('省略 ' + (rg.total - rg.b) + ' 条说明');
      this.exPreview = '将导出 #' + rg.a + '–#' + rg.b + (bits.length ? '（' + bits.join('，') + '）' : '');
    },
    openExport(src) {
      const table = this._exList(src);
      this.exSrc = src;
      this.exFmt = 'md';
      this.exPad = true;
      if (src === 'ctx' && this.edCtxMsgs.length) {
        this.exFrom = this.edCtxMsgs[0].i;
        this.exTo = this.edCtxMsgs[this.edCtxMsgs.length - 1].i;
      } else {
        this.exFrom = 1;
        this.exTo = table ? Math.max(1, table.length) : Math.max(1, this.edTotal);
      }
      this.exOpen = true;
      this.exCalc();
    },
    exDo() {
      const rg = this._exRange();
      if (!rg) {
        if (this.exSrc === 'hist') {
          const r = this._parse();
          this.editErrors = r.ok ? ['顶层必须是消息数组 [ ... ]'] : r.errors;
          this.$toast('JSON 无法解析，已拒绝导出', 'err');
        } else {
          this.$toast('没有可导出的消息', 'err');
        }
        return;
      }
      const picked = rg.table.slice(rg.a - 1, rg.b);
      const conv = this.s.conversations.find(c => c.id === this.editId) || {};
      const name = String(conv.title || conv.id || '会话').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 60);
      const base = '会话-' + name + '-' + rg.a + '-' + rg.b;
      if (this.exFmt === 'json') {
        const out = picked.map(m => ({ id: m.id, role: m.role, ts: m.ts, content: m.content }));
        Util.download(base + '.json', JSON.stringify(out, null, 2), 'application/json');
      } else {
        const parts = [];
        if (rg.a > 1) {
          parts.push(this.edSumText
            ? '【前情摘要（自动补齐）】\n' + this.edSumText
            : '【以上省略 ' + (rg.a - 1) + ' 条】');
        }
        picked.forEach((m, j) => {
          const ts = m.ts ? Util.fmtTime(m.ts) : '—';
          parts.push('## #' + (rg.a + j) + ' ' + this.edRoleName(m.role) + ' · ' + ts
            + '\n\n' + String(m.content == null ? '' : m.content));
        });
        if (rg.b < rg.total) parts.push('【以下省略 ' + (rg.total - rg.b) + ' 条】');
        Util.download(base + '.md', parts.join('\n\n') + '\n', 'text/markdown');
      }
      this.exOpen = false;
      this.$toast('已导出 ' + picked.length + ' 条消息');
    },
    /* ---- 历史快照：读回来、能回退（以前只写不读，等于白记） ---- */
    async openSnaps(c) {
      if (!c) return;
      this.snapConvId = c.id;
      this.snapList = [];
      this.snapLoading = true;
      this.showSnaps = true;
      try { this.snapList = await ConvSnap.list(c.id); }
      catch (e) { this.snapList = []; }
      this.snapLoading = false;
    },
    async refreshSnaps(convId) {
      try { this.snapList = await ConvSnap.list(convId); } catch (e) { this.snapList = []; }
    },
    async snapRestore(s) {
      const conv = this.s.conversations.find(c => c.id === this.snapConvId);
      if (!conv || !s) return;
      const picked = await ConvSnap.pick(conv.id, s.i);
      if (!picked || !picked.messages.length) { this.$toast('这份快照是空的，没法恢复', 'err'); return; }
      /* 恢复本身也是一次覆盖：当前版本先整份进废纸篓，再记一份快照。
         恢复错了还能退回来，别让「救数据」变成新的丢数据入口 */
      try {
        const cur = Util.liveOf(conv);
        if (cur.length) await DB.trashAdd(conv, cur.map((m, i) => ({ idx: i, msg: m })));
      } catch (e) { this.$toast('废纸篓写入失败，已取消恢复', 'err'); return; }
      try { await ConvSnap._record(conv, ConvSnap.roundsOf(conv)); } catch (e) { /* 废纸篓已有，记不上也继续 */ }
      conv.messages = picked.messages;
      conv.updatedAt = Util.now();
      try { await Util.sweepDead(conv); } catch (e) { /* ignore */ }
      DB.putConv(conv);
      this.showSnaps = false;
      this.$toast('已恢复到 ' + Util.fmtTime(picked.ts) + ' 的版本 · ' + picked.messages.length + ' 条（恢复前的版本在废纸篓和快照里）');
    },
    async changeConvId(c) {
      this.targetConv = c;
      this.newConvIdInput = c.id || '';
      this.showIdModal = true;
    },
    async saveNewConvId() {
      const c = this.targetConv;
      if (!c) return;
      const trimmed = String(this.newConvIdInput || '').trim();
      if (!trimmed) { this.$toast('ID 不能为空', 'err'); return; }
      /* id 是要当 key 用的：空格、斜杠、中文标点都会让「按 id 找人」变得不可靠，
         干脆一开始就挡住，只留字母数字和 . _ - */
      if (!/^[A-Za-z0-9._-]{2,64}$/.test(trimmed)) {
        this.$toast('ID 只能用字母 / 数字 / . _ -（2–64 位）', 'err'); return;
      }
      if (trimmed === c.id) { this.showIdModal = false; return; }
      /* 只在大小写上不同的两个 id，找起来就是灾难，按重复处理 */
      const lower = trimmed.toLowerCase();
      if (this.s.conversations.some(x => x !== c && String(x.id).toLowerCase() === lower)) {
        this.$toast('该 ID 已存在，请换一个', 'err'); return;
      }
      if (this.idSaving) return;
      this.idSaving = true;
      const oldId = c.id;
      try {
        /* 不能只换主键：影子日志 / 快照 / 废纸篓都按 convId 挂着，
           以前 deleteConv + putConv 会把快照和废纸篓变成孤儿（再也打不开、放不回） */
        const rec = await DB.renameConv(oldId, trimmed);
        if (!rec) throw new Error('会话不在库里，可能刚被删掉');
        try { if (window.ConvSnap && ConvSnap.rename) await ConvSnap.rename(oldId, trimmed); }
        catch (e) { console.warn('[改 ID] 快照搬迁失败', e); }
        this.moveConvRefs(oldId, trimmed);
        c.id = trimmed;
        c.updatedAt = Util.now();
        this.showIdModal = false;
        this.$toast('会话 ID 已改：' + oldId + ' → ' + trimmed + '（快照 / 废纸篓 / 背景一起跟过来了）');
      } catch (e) {
        this.$toast('改 ID 失败：' + ((e && e.message) || e), 'err');
      } finally { this.idSaving = false; }
    },
    /* 还有一批「按 convId 记在别处」的引用：聊天背景（store.chatBg + 画墙那条记录）、
       正在看的会话、分屏、待编辑。id 换了它们也要跟着换，否则背景和状态全丢 */
    moveConvRefs(oldId, newId) {
      const s = this.s;
      if (s.chatBg && s.chatBg[oldId]) {
        const next = Object.assign({}, s.chatBg);
        next[newId] = next[oldId];
        delete next[oldId];
        s.chatBg = next;
      }
      if (s.activeConvId === oldId) s.activeConvId = newId;
      if (s.splitConvId === oldId) s.splitConvId = newId;
      if (s.pendingConvEdit === oldId) s.pendingConvEdit = newId;
      try {
        const raw = localStorage.getItem('ae.mindcore.bg.v1');
        if (raw) {
          const map = JSON.parse(raw);
          if (map && typeof map === 'object' && map[oldId]) {
            map[newId] = map[oldId];
            delete map[oldId];
            localStorage.setItem('ae.mindcore.bg.v1', JSON.stringify(map));
          }
        }
      } catch (e) { /* 画墙背景搬不动只是少张底图，不影响会话本身 */ }
    },
  },
  computed: {
    s() { return this.store; },
    /* hover 段的底色块：贴在 textarea 里对应行上，随滚动一起走 */
    hlStyle() {
      const b = this.codeBlocks[this.hotBlock];
      if (!b) return null;
      return { top: (10 + (b.a - 1) * 19 - this.codeScroll) + 'px', height: ((b.b - b.a + 1) * 19) + 'px' };
    },
    totalMsgs() { return this.s.conversations.reduce((a, c) => a + Util.liveCount(c), 0); },
    totalTokens() {
      return this.s.conversations.reduce((a, c) => a + c.messages.reduce((x, m) => x + (m.tokens || 0), 0), 0);
    },
    migratedCount() { return this.s.conversations.filter(c => c.source === 'astrbot').length; },

    /** 近 14 天每日消息数 */
    daily() {
      const days = [];
      const base = new Date(); base.setHours(0, 0, 0, 0);
      for (let i = 13; i >= 0; i--) {
        const start = base.getTime() - i * 86400000;
        const end = start + 86400000;
        let n = 0;
        for (const c of this.s.conversations)
          for (const m of c.messages)
            if (m.ts >= start && m.ts < end) n++;
        days.push({ label: Util.fmtDate(start), n });
      }
      return days;
    },
    dailyMax() { return Math.max(1, ...this.daily.map(d => d.n)); },

    /** 今日 0:00 的时间戳（依赖 this.now，跨零点后自动刷新） */
    todayStart() {
      const d = new Date(this.now);
      d.setHours(0, 0, 0, 0);
      return d.getTime();
    },

    /** 今日（0 点起）各伙伴的回复条数，覆盖所有角色 */
    byCompanion() {
      const start = this.todayStart;
      const m = {};
      for (const c of this.s.conversations)
        for (const msg of c.messages) {
          if (msg.role !== 'assistant') continue;
          if (!(Number(msg.ts) >= start)) continue;
          const cid = msg.companionId || (c.memberIds && c.memberIds[0]);
          const comp = this.s.companions.find(x => x.id === cid);
          const key = comp ? comp.name : (msg.name || '未知');
          const color = comp ? comp.color : '#6b7385';
          if (!m[key]) m[key] = { name: key, n: 0, color };
          m[key].n++;
        }
      const list = Object.values(m).sort((a, b) => b.n - a.n);
      const max = Math.max(1, ...list.map(x => x.n));
      list.forEach(x => x.pct = Math.round(x.n / max * 100));
      return list;
    },

    /** Provider 使用占比 */
    byProvider() {
      const m = {};
      for (const comp of this.s.companions) {
        const p = this.s.providers.find(x => x.id === comp.providerId);
        const key = p ? p.name : '未绑定';
        if (!m[key]) m[key] = { name: key, n: 0, color: '#5b8cff' };
        m[key].n++;
      }
      const list = Object.values(m).sort((a, b) => b.n - a.n);
      const max = Math.max(1, ...list.map(x => x.n));
      list.forEach(x => x.pct = Math.round(x.n / max * 100));
      return list;
    },

    recent() {
      return [...this.s.conversations].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 6);
    },
    allConvs() {
      return [...this.s.conversations].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    },

    barWidth() {
      // 简单柱状图几何
      const n = this.daily.length;
      const W = 560, H = 140, pad = 24;
      const bw = (W - pad * 2) / n * 0.62;
      return { W, H, pad, bw };
    },
  },
  /* 导出面板的预览跟着输入实时重算（面板关着就跳过） */
  watch: {
    exFrom() { if (this.exOpen) this.exCalc(); },
    exTo() { if (this.exOpen) this.exCalc(); },
    exPad() { if (this.exOpen) this.exCalc(); },
    exFmt() { if (this.exOpen) this.exCalc(); },
    exSrc() { if (this.exOpen) this.exCalc(); },
  },
  async mounted() {
    this.storage = await DB.storageUsage();
    // 每分钟刷新一次 now：跨过 0 点后“今日回复量”自动归零重算
    this._dayTimer = setInterval(() => { this.now = Date.now(); }, 60000);
    /* 从聊天页「常用工具 → 消息可视化」跳进来：直接把那个会话的裁剪编辑器打开，
       不用用户自己再在一堆会话里找 */
    const _pid = this.s && this.s.pendingConvEdit;
    if (_pid) {
      this.s.pendingConvEdit = '';
      const conv = (this.s.conversations || []).find(c => c.id === _pid);
      if (conv) this.$nextTick(() => { try { this.openEditor(conv); } catch (e) { /* 打不开不影响页面 */ } });
    }
  },
  beforeUnmount() {
    if (this._dayTimer) clearInterval(this._dayTimer);
  },
  methods: {
    fmtSize(b) {
      if (!b) return '—';
      if (b > 1e9) return (b / 1e9).toFixed(2) + ' GB';
      if (b > 1e6) return (b / 1e6).toFixed(1) + ' MB';
      return Math.max(1, Math.round(b / 1024)) + ' KB';
    },
    openConv(id) { this.s.activeConvId = id; this.s.page = 'chat'; },
    /* 取会话首个伙伴的主题色（群聊取第一个成员） */
    convColor(c) {
      const ids = (c && c.memberIds) || [];
      const comp = this.s.companions.find(x => x.id === ids[0]);
      return (comp && comp.color) || '#5b8cff';
    },
    /* ---- 数据迁移与导出 ---- */
    exportAll() {
      const data = {
        app: 'ChromeHeart', version: 1, exportedAt: Util.now(),
        settings: this.s.settings, providers: this.s.providers,
        companions: this.s.companions, conversations: this.s.conversations,
      };
      Util.download(`chromeheart-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data));
      this.$toast('全部数据已导出');
    },
    exportConv(c) {
      Util.download(`conv-${c.seq || c.id}.json`, JSON.stringify({ app: 'ChromeHeart-conv', version: 1, conversation: c }));
      this.$toast('会话已导出');
    },
    async importBackup(e) {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      this.importing = true;
      try {
        const data = JSON.parse(await f.text());
        if (!data || (data.app !== 'ChromeHeart' && data.app !== 'AstrWeb')) throw new Error('不是 Chrome Heart 的备份文件');
        if (!(await this.$confirm('导入备份将覆盖当前的全部数据，继续？'))) return;
        if (data.settings) { this.s.settings = Object.assign({}, this.s.settings, data.settings); this.s.saveSettings(); document.documentElement.className = this.s.settings.theme; }
        if (Array.isArray(data.providers)) { this.s.providers = data.providers; this.s.saveProviders(); }
        if (Array.isArray(data.companions)) { this.s.companions = data.companions; this.s.saveCompanions(); }
        if (Array.isArray(data.conversations)) {
          await DB.clearConvs();
          this.s.conversations = data.conversations;
          for (const c of this.s.conversations) await DB.putConv(c);
        }
        this.s.activeConvId = null;
        this.$toast('备份已恢复', 'ok');
      } catch (err) {
        this.$toast('导入失败：' + err.message, 'err');
      } finally { this.importing = false; }
    },
    barGeom() {
      const { W, H, pad, bw } = this.barWidth;
      const step = (W - pad * 2) / this.daily.length;
      return this.daily.map((d, i) => {
        const h = (d.n / this.dailyMax) * (H - 34);
        return { x: pad + i * step + (step - bw) / 2, y: H - 22 - h, w: bw, h, label: d.label, n: d.n };
      });
    },
  },
  template: `
  <div class="page page-narrow">
    <div class="page-head">
      <div>
        <div class="page-title">数据概况</div>
        <div class="page-sub">本地数据总览与会话管理 · 迁移与导出都在这里</div>
      </div>
    </div>

    <div class="mode-tabs">
      <button class="btn" :class="{on: tab==='overview'}" @click="tab='overview'"><ico name="chart" :size="14"/> 概况</button>
      <button class="btn" :class="{on: tab==='convs'}" @click="tab='convs'"><ico name="inbox" :size="14"/> 会话管理</button>
    </div>

    <template v-if="tab==='overview'">
    <!-- 统计卡片 -->
    <div class="grid cols-4" style="margin-bottom:14px">
      <div class="card stat-card"><span class="i"><ico name="chat" :size="24"/></span><span class="v">{{ Util.fmtNum(totalMsgs) }}</span><span class="k">总消息数</span></div>
      <div class="card stat-card"><span class="i"><ico name="inbox" :size="24"/></span><span class="v">{{ Util.fmtNum(s.conversations.length) }}</span><span class="k">会话数 <span v-if="migratedCount" class="muted" style="font-size:11px">（含迁移 {{migratedCount}}）</span></span></div>
      <div class="card stat-card"><span class="i"><ico name="target" :size="24"/></span><span class="v">{{ Util.fmtNum(totalTokens) }}</span><span class="k">Token 用量（估算）</span></div>
      <div class="card stat-card"><span class="i"><ico name="users" :size="24"/></span><span class="v">{{ s.companions.length }} / {{ s.providers.length }}</span><span class="k">AI 伙伴 / 模型提供商</span></div>
    </div>

    <div class="grid" style="grid-template-columns: 1.6fr 1fr; align-items:stretch">
      <!-- 活跃度图 -->
      <div class="card">
        <div style="font-weight:700;margin-bottom:14px;display:flex;align-items:center;gap:6px"><ico name="chart" :size="15"/> 近 14 天消息活跃度</div>
        <svg viewBox="0 0 560 140" style="width:100%">
          <g v-for="(b, i) in barGeom()" :key="i">
            <rect :x="b.x" :y="b.y" :width="b.w" :height="Math.max(b.h, b.n ? 2 : 0)" rx="3"
                  :fill="b.n ? 'var(--primary)' : 'var(--bg-3)'">
              <title>{{ b.label }}：{{ b.n }} 条消息</title>
            </rect>
            <text v-if="b.n" :x="b.x + b.w/2" :y="b.y - 4" text-anchor="middle" font-size="9" fill="var(--text-3)">{{ b.n }}</text>
            <text :x="b.x + b.w/2" y="136" text-anchor="middle" font-size="8.5" fill="var(--text-3)">{{ b.label }}</text>
          </g>
        </svg>
        <div v-if="!totalMsgs" class="muted" style="font-size:12px;text-align:center;margin-top:-6px">还没有消息记录，去聊两句吧</div>
      </div>

      <!-- 存储 -->
      <div class="card">
        <div style="font-weight:700;margin-bottom:14px;display:flex;align-items:center;gap:6px"><ico name="database" :size="15"/> 本地存储</div>
        <template v-if="storage">
          <div class="hbar-row">
            <div class="lbl">已用</div>
            <div class="track"><div class="fill" :style="{width: Math.min(100, storage.usage / Math.max(storage.quota,1) * 100 * 50) + '%'}"></div></div>
            <div class="val">{{ fmtSize(storage.usage) }}</div>
          </div>
          <div class="hbar-row">
            <div class="lbl">配额</div>
            <div class="track"></div>
            <div class="val">{{ fmtSize(storage.quota) }}</div>
          </div>
        </template>
        <div v-else class="muted" style="font-size:12px">当前浏览器不支持存储估算</div>
        <div class="muted" style="font-size:12px;margin-top:14px;line-height:1.7">
          全部数据（对话、伙伴、密钥）都保存在浏览器 IndexedDB 中。<br>建议定期到「设置」页导出备份。
        </div>
      </div>
    </div>

    <div class="grid" style="grid-template-columns: 1fr 1fr; margin-top:14px; align-items:stretch">
      <!-- 伙伴占比 -->
      <div class="card">
        <div style="font-weight:700;margin-bottom:14px;display:flex;align-items:center;gap:6px"><ico name="robot" :size="15"/> 今日伙伴回复量<span class="muted" style="font-weight:400;font-size:11.5px;margin-left:auto">00:00 起</span></div>
        <template v-if="byCompanion.length">
          <div v-for="c in byCompanion" :key="c.name" class="hbar-row">
            <div class="lbl">{{ c.name }}</div>
            <div class="track"><div class="fill" :style="{width: c.pct + '%', background: c.color}"></div></div>
            <div class="val">{{ Util.fmtNum(c.n) }}</div>
          </div>
        </template>
        <div v-else class="muted" style="font-size:12px">今日暂无回复</div>
      </div>

      <!-- Provider 占比 -->
      <div class="card">
        <div style="font-weight:700;margin-bottom:14px;display:flex;align-items:center;gap:6px"><ico name="plug" :size="15"/> 提供商绑定的伙伴数</div>
        <template v-if="byProvider.length">
          <div v-for="c in byProvider" :key="c.name" class="hbar-row">
            <div class="lbl">{{ c.name }}</div>
            <div class="track"><div class="fill" :style="{width: c.pct + '%', background: c.color}"></div></div>
            <div class="val">{{ c.n }}</div>
          </div>
        </template>
        <div v-else class="muted" style="font-size:12px">暂无数据</div>
      </div>
    </div>

    <!-- 数据迁移与备份 -->
    <div class="card" style="margin-top:14px">
      <div style="font-weight:700;margin-bottom:12px;display:flex;align-items:center;gap:6px"><ico name="database" :size="15"/> 数据迁移与备份</div>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn" @click="exportAll"><ico name="upload" :size="14"/> 导出全部数据</button>
        <button class="btn" @click="$refs.backupEl.click()" :disabled="importing"><ico name="download" :size="14"/> 导入备份</button>
        <input ref="backupEl" type="file" accept=".json" style="display:none" @change="importBackup">
        <button class="btn" @click="s.page='importer'"><ico name="radar" :size="14"/> 对话迁移（AstrBot）</button>
      </div>
      <div class="hint" style="margin-top:10px;font-size:11px;color:var(--text-3);line-height:1.7">
        数据实时镜像到 <b>daily</b> 目录；在「插件花园 → 插件管理 → Daily」可设置每日自动备份到第二块盘。
      </div>
    </div>
    </template>

    <!-- 会话管理标签 -->
    <template v-else>
      <div class="card">
        <div style="font-weight:700;margin-bottom:12px;display:flex;align-items:center;gap:6px">
          <ico name="inbox" :size="15"/> 全部会话（{{ allConvs.length }}）
          <span style="flex:1"></span>
          <button class="btn sm" :class="{ on: showBin }" @click="openBin">
            <ico name="inbox" :size="12"/> 垃圾箱 · {{ (s.trash || []).length + edTrash.length }}
          </button>
        </div>
        <!-- 垃圾箱：已删会话（回收箱）+ 被删消息（废纸篓），都能在这里捞回 -->
        <div v-if="showBin" class="ed-bin bin-inline" style="margin-bottom:12px">
          <div class="ed-bin-head">
            <b>垃圾箱</b>
            <span class="ed-bin-cnt">{{ (s.trash || []).length }} 个会话 · {{ edTrash.length }} 条消息</span>
            <span class="ed-grow"></span>
            <button class="btn sm" v-if="edTrash.length" @click="edRestoreAll">消息全部放回</button>
            <button class="btn sm ghost" v-if="edTrash.length" @click="edClearTrash">清空消息</button>
            <button class="btn ghost sm" @click="showBin = false"><ico name="x" :size="13"/></button>
          </div>
          <!-- 已删除的整个会话（聊天页右键删除的） -->
          <div v-if="(s.trash || []).length" class="ed-bin-list" style="border-bottom:1px solid var(--line)">
            <div v-for="(t, i) in s.trash" :key="'c' + i" class="ed-bin-row">
              <span class="ed-bin-idx"><ico name="chat" :size="12"/></span>
              <span class="ed-bin-txt">{{ t.conv.title }} · {{ (t.conv.messages || []).length }} 条 · {{ Util.fmtTime(t.deletedAt) }} 删除</span>
              <button class="btn sm ghost" @click="binRestoreConv(t, i)" title="放回会话列表">放回</button>
              <button class="ed-bin-x" @click="binPurgeConv(i)" title="彻底删除"><ico name="x" :size="11"/></button>
            </div>
          </div>
          <div class="ed-bin-list">
            <div v-for="t in edTrash" :key="t.k" class="ed-bin-row">
              <span class="ed-bin-idx">#{{ t.idx + 1 }}</span>
              <span class="ed-bin-txt">{{ binRow(t) }}</span>
              <button class="btn sm ghost" @click="edRestoreOne(t.k)" title="放回原会话">放回</button>
              <button class="ed-bin-x" @click="edDropTrash(t.k)" title="彻底删除"><ico name="x" :size="11"/></button>
            </div>
            <div v-if="!(s.trash || []).length && !edTrash.length" class="ed-bin-empty">空的 —— 删掉的会话进这里，裁掉的消息也进这里，随时捞回</div>
          </div>
        </div>
        <div v-if="allConvs.length" style="display:flex;flex-direction:column;gap:8px">
          <div v-for="c in allConvs" :key="c.id"
               style="display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:8px;background:var(--bg-3)">
            <span><ico :name="c.mode==='group'?'users':'chat'" :size="15"/></span>
            <span v-if="c.seq" class="tag gray">#{{ String(c.seq).padStart(4, '0') }}</span>
            <span class="tag" :style="{cursor:'pointer',fontFamily:'monospace',borderRadius:'999px',color:convColor(c),background:'color-mix(in srgb, '+convColor(c)+' 14%, transparent)',border:'1px solid color-mix(in srgb, '+convColor(c)+' 45%, transparent)'}" @click="changeConvId(c)" title="点击修改会话 ID">id: {{ c.id }}</span>
            <span style="flex:1;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer" @click="openConv(c.id)">{{ c.title }}</span>
            <span v-if="c.source==='astrbot'" class="tag"><ico name="radar" :size="12"/> 迁移</span>
            <span class="muted" style="font-size:11px">{{ Util.liveCount(c) }} 条 · {{ Util.fmtTime(c.updatedAt) }}</span>
            <button class="btn sm" @click="openSnaps(c)" title="历史快照 · 可回退到之前某一份"><ico name="clock" :size="13"/></button>
            <button class="btn sm" @click="openEditor(c)" title="逐条查看、裁掉不需要的消息"><ico name="pen" :size="13"/> 裁剪</button>
            <button class="btn sm" @click="exportConv(c)" title="导出该会话"><ico name="upload" :size="13"/></button>
            <button class="btn sm" @click="archiveConv(c)" title="移入归档：不在会话列表，也不删除"><ico name="inbox" :size="13"/> 归档</button>
            <button class="btn sm danger" @click="editorDeleteConv(c)" title="移入回收箱"><ico name="trash" :size="13"/></button>
          </div>
        </div>
        <div v-else class="muted" style="font-size:12px">暂无会话</div>
      </div>
    </template>

    <!-- 历史快照：每会话独立 ring，留最近 5 份，可整份回退 -->
    <div v-if="showSnaps" class="modal-mask" @click.self="showSnaps=false">
      <div class="modal">
        <div class="modal-head">
          <span class="t">历史快照 · 可回退</span>
          <button class="btn ghost sm" @click="showSnaps=false"><ico name="x" :size="14"/></button>
        </div>
        <div class="modal-body">
          <div class="muted" style="font-size:12px;margin-bottom:10px;line-height:1.5">
            每 60 分钟巡检一次：新增满 10 轮记一份；删除后累计新增补记一份。只保留最近 5 份。<br>
            恢复是覆盖操作 —— 当前版本会先整份进废纸篓，并再记一份快照，退得回来。
          </div>
          <div v-if="snapLoading" class="muted" style="font-size:12px">读取中…</div>
          <div v-else-if="!snapList.length" class="muted" style="font-size:12px">还没有快照。会话聊够 10 轮、或等下一次整点巡检之后就有了。</div>
          <div v-for="s in snapList" :key="s.i"
               style="display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:8px;background:var(--bg-3);margin-bottom:6px">
            <span v-if="s.i===0" class="tag gray">最新</span>
            <span style="flex:1;font-size:12px">{{ Util.fmtTime(s.ts) }} · {{ s.count }} 条 · {{ s.rounds }} 轮</span>
            <button class="btn sm" @click="snapRestore(s)">恢复到这份</button>
          </div>
        </div>
      </div>
    </div>

    <!-- 会话消息裁剪弹窗：左 = 模型本轮所见（只读快照），右 = 完整历史 JSON -->
    <div v-if="showEditor" class="modal-mask" @click.self="closeEditor">
      <div class="modal lg ed-modal">
        <div class="modal-head">
          <span class="ed-head-l">
            <span class="t">会话消息 · 裁剪</span>
            <span class="ed-tabs">
              <button class="ed-tab" :class="{ on: showVis }" @click="togglePane('vis')"><i class="ed-tab-box"></i>可视化</button>
              <button class="ed-tab" :class="{ on: showJson }" @click="togglePane('json')"><i class="ed-tab-box"></i>JSON</button>
            </span>
          </span>
          <button class="btn ghost sm" @click="closeEditor"><ico name="x" :size="14"/></button>
        </div>
        <div class="modal-body">
          <div class="ed-split" :class="{ single: !(showVis && showJson) }">

            <!-- 左栏：上下文窗口（模型本轮实际收到的内容，可双击改） -->
            <section class="ed-col" v-show="showVis">
              <div class="ed-col-head">
                <b>上下文窗口 · 模型本轮所见</b>
                <span class="ed-col-sub" v-if="edCtxMsgs.length">{{ edCtxMsgs.length }} 条 · ≈{{ edCtxTok }} tokens</span>
                <span class="ed-grow"></span>
                <button class="btn sm" @click="openExport('ctx')"><ico name="download" :size="12"/> 导出</button>
              </div>
              <div class="ed-col-body ed-plain" ref="ctxBody">
                <!-- 已压缩的前情摘要：模型先看到它，再看下面的原文；可手改，人工保留段永不重压 -->
                <div class="ed-sum">
                  <div class="ed-sum-h">
                    <b>{{ edSumText ? '已压缩 · 前情摘要' : '前情摘要' }}</b>
                    <span class="ed-sum-meta" v-if="edSumText && edSumCnt > 0">覆盖前 {{ edSumCnt }} 条 · ≈{{ edSumTok }} tokens</span>
                    <span class="ed-sum-meta" v-else-if="edSumText">覆盖范围未知（原消息已不在）· ≈{{ edSumTok }} tokens</span>
                    <span class="ed-sum-tag" v-if="edSumLocal">本地兜底</span>
                    <span class="ed-sum-tag" v-if="edSumKeep">含人工保留</span>
                    <span class="ed-grow"></span>
                    <button v-if="!edSumEdit" class="btn sm ghost" title="手动改写摘要 / 补充模型不会写的要点" @click="edStartSumEdit"><ico name="pen" :size="12"/> {{ edSumText || edSumKeep ? '编辑' : '添加' }}</button>
                    <button v-if="!edSumEdit && (edSumText || edSumKeep)" class="btn sm ghost" title="清掉这段摘要，下一轮按原文重新压" @click="edClearSummary">清除</button>
                  </div>

                  <template v-if="edSumEdit">
                    <div class="ed-sum-lab">摘要正文</div>
                    <textarea class="ed-sum-ta" rows="6" v-model="edSumDraft" placeholder="模型写的前情摘要，可任意改写"></textarea>
                    <div class="ed-sum-lab">人工保留<span>（工具调用逻辑、约定、不能忘的要点；每次压缩都原样带着，不会被重写）</span></div>
                    <textarea class="ed-sum-ta" rows="4" v-model="edKeepDraft" placeholder="例如：内容生成必须先调 draw_image 再回话；称呼固定为「你」；每周日要提醒她吃药……"></textarea>
                    <div class="ed-sum-ops">
                      <button class="btn sm" @click="edCancelSumEdit">取消</button>
                      <button class="btn sm primary" @click="edSaveSum">保存</button>
                    </div>
                  </template>
                  <template v-else>
                    <div class="ed-sum-txt" v-if="edSumText">{{ edSumText }}</div>
                    <div class="ed-sum-keep" v-if="edSumKeep">
                      <div class="ed-sum-lab">人工保留<span>（永不重压）</span></div>
                      <div class="ed-sum-txt">{{ edSumKeep }}</div>
                    </div>
                    <div class="ed-sum-empty" v-if="!edSumText && !edSumKeep">还没有摘要 —— 压缩后会自动生成；也可以点「添加」先手写要点</div>
                  </template>
                </div>

                <!-- 窗口之前：进了摘要的 + 没进窗口被截断的 -->
                <div v-if="edCutCnt > 0" class="ed-fold">
                  <template v-if="edSumText">↑ 更早的 {{ edCutCnt }} 条：已压进摘要 / 已截断</template>
                  <template v-else>↑ 更早的 {{ edCutCnt }} 条已截断（未压缩）</template>
                </div>

                <div v-if="!edCtxMsgs.length" class="ed-empty">
                  <template v-if="edCtxIds.length">窗口内的消息不在可编辑列表里（可能已被删或为空）</template>
                  <template v-else>上下文窗口未算出<template v-if="edCtxErr">（{{ edCtxErr }}）</template></template>
                </div>

                <div v-for="m in edCtxMsgs" :key="m.id || m.i" class="ed-row"
                     :class="[m.role === 'user' ? 'human' : 'ai', { hot: hotMsgBi === m.bi }]" :data-bi="m.bi">
                  <span class="ed-row-ln" :title="'右栏 ' + (edCtxLines(m) || '—') + ' 行 · 点击定位'"
                        @click="edJumpLine(m)">{{ codeBlocks[m.bi] ? codeBlocks[m.bi].a : '' }}</span>
                  <div class="ed-row-c">
                    <textarea v-if="edCtxEditId === m.id" class="ed-row-ta" v-model="edCtxDraft" spellcheck="false"
                              :rows="edCtxRows()"
                              @keydown.ctrl.enter="edCtxEditSave(m)" @keydown.esc="edCtxEditCancel"></textarea>
                    <div v-else class="ed-row-t" title="双击改这条正文" @dblclick="edCtxEditStart(m)">{{ m.content || '（空正文）' }}</div>
                    <div v-if="edCtxEditId === m.id" class="ed-row-ops">
                      <span class="ed-msg-tip">Ctrl+Enter 保存 · Esc 取消</span>
                      <button class="btn sm" @click="edCtxEditCancel">取消</button>
                      <button class="btn sm primary" @click="edCtxEditSave(m)">保存</button>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            <!-- 右栏：历史总览（不压缩不截断）——原有 JSON 编辑器功能全部照旧 -->
            <section class="ed-col" v-show="showJson">
              <div class="ed-col-head">
                <b>历史总览 · 完整（不压缩）</b>
                <span class="ed-col-sub">{{ codeBlocks.length }} 条 · 共 {{ lineCount }} 行</span>
                <span class="ed-grow"></span>
                <button class="btn sm" @click="openExport('hist')"><ico name="download" :size="12"/> 导出</button>
              </div>
              <div class="ed-code">
                <div class="ed-gut">
                  <div class="ed-gut-in" :style="{ transform: 'translateY(' + (-codeScroll) + 'px)' }">
                    <span v-for="n in lineCount" :key="n" class="ed-ln">{{ n }}</span>
                    <div v-for="b in codeBlocks" :key="'b' + b.i" class="ed-blk"
                         :class="{ hot: hotBlock === b.i }"
                         :style="{ top: blockTop(b) + 'px', height: blockH(b) + 'px' }"
                         @mouseenter="hotBlock = b.i" @mouseleave="hotBlock = -1">
                      <span class="ed-blk-no">{{ b.a }}–{{ b.b }}</span>
                      <button class="ed-blk-del" title="裁掉这一段" @click.stop="edDelBlock(b.i)"><ico name="trash" :size="11"/></button>
                    </div>
                  </div>
                </div>
                <div class="ed-main">
                  <!-- 上下文窗口内的段落：角色浅重点色垫底（数据来自聊天页的 window.__ctxRange） -->
                  <div v-for="r in ctxRects" :key="r.k" class="ed-ctx-hl"
                       :style="{ top: r.top + 'px', height: r.height + 'px', '--cc': edCtxColor }"></div>
                  <div class="ed-hl" v-if="hlStyle" :style="hlStyle"></div>
                  <textarea class="ed-ta" ref="edTa" v-model="editJson" spellcheck="false" wrap="off"
                            @input="onJsonInput" @scroll="onCodeScroll" @click="onCodeClick"
                            @mousemove="onCodeMove" @mouseleave="hotBlock = -1"></textarea>
                </div>
              </div>

              <div class="ed-strip">
                <span class="ed-ctx-legend" v-if="ctxRects.length"><i :style="{ background: edCtxColor }"></i>浅色底 = 在上下文窗口内（{{ ctxRects.length }} 条）</span>
                <span class="ed-ctx-legend" v-else-if="!edCtxIds.length">上下文窗口未算出<template v-if="edCtxErr">（{{ edCtxErr }}）</template></span>
                <button class="btn sm" @click="edDropEmpty"><ico name="trash" :size="12"/> 清掉空消息</button>
                <span class="ed-grow"></span>
                <button class="btn sm" :class="{ on: showTrash }" @click="showTrash = !showTrash">
                  <ico name="inbox" :size="12"/> 废纸篓 · {{ edTrash.length }}
                </button>

                <div class="ed-bin" v-if="showTrash">
                  <div class="ed-bin-head">
                    <b>废纸篓</b>
                    <span class="ed-bin-cnt">{{ edTrash.length }} 条</span>
                    <span class="ed-grow"></span>
                    <button class="btn sm" v-if="edTrash.length" @click="edRestoreAll">全部放回</button>
                    <button class="btn sm ghost" v-if="edTrash.length" @click="edClearTrash">清空</button>
                    <button class="btn ghost sm" @click="showTrash = false"><ico name="x" :size="13"/></button>
                  </div>
                  <div class="ed-bin-list">
                    <div v-for="t in edTrash" :key="t.k" class="ed-bin-row">
                      <span class="ed-bin-idx">#{{ t.idx + 1 }}</span>
                      <span class="ed-bin-txt">{{ binRow(t) }}</span>
                      <button class="btn sm ghost" @click="edRestoreOne(t.k)" title="放回原来的位置">放回</button>
                      <button class="ed-bin-x" @click="edDropTrash(t.k)" title="彻底删除"><ico name="x" :size="11"/></button>
                    </div>
                    <div v-if="!edTrash.length" class="ed-bin-empty">空的 —— 任何删除的消息都先落在这里（含聊天页删的），随时捞回</div>
                  </div>
                </div>
              </div>
            </section>
          </div>

          <div v-if="editErrors.length" class="ed-errs">
            <div v-for="(e, i) in editErrors" :key="i" class="err-row"><ico name="alert" :size="11"/> {{ e }}</div>
          </div>
        </div>

        <!-- 导出面板：内联小浮层，两栏共用；「自动补齐」保证从半轮中间导出也有前因后果 -->
        <div v-if="exOpen" class="ed-ex">
          <div class="ed-ex-head">
            <b>导出 · {{ exSrc === 'ctx' ? '上下文窗口' : '历史总览' }}</b>
            <span class="ed-ex-src">{{ exSrc === 'ctx' ? '左栏快照' : '当前 JSON' }}</span>
            <span class="ed-grow"></span>
            <button class="btn ghost sm" @click="exOpen = false"><ico name="x" :size="12"/></button>
          </div>
          <div class="ed-ex-body">
            <div class="ed-ex-row">
              <label>起始序号</label>
              <input class="input" type="number" min="1" v-model.number="exFrom">
              <label>结束序号</label>
              <input class="input" type="number" min="1" v-model.number="exTo">
            </div>
            <div class="ed-ex-row">
              <label>格式</label>
              <label class="ed-ex-radio"><input type="radio" value="md" v-model="exFmt"> Markdown</label>
              <label class="ed-ex-radio"><input type="radio" value="json" v-model="exFmt"> JSON</label>
            </div>
            <label class="ed-ex-check"><input type="checkbox" v-model="exPad"> 自动补齐前后（补到完整轮次）</label>
            <div class="ed-ex-pv">{{ exPreview }}</div>
          </div>
          <div class="ed-ex-foot">
            <button class="btn" @click="exOpen = false">取消</button>
            <button class="btn primary" @click="exDo">导出</button>
          </div>
        </div>

        <div class="modal-foot" style="gap:8px;align-items:center">
          <span class="muted" style="font-size:11.5px;margin-right:auto">鼠标移到某一段上，左边会出现区间和删除按钮；附件二进制不展开，保存时按 id 合并</span>
          <button class="btn primary" @click="editorSave">保存修改</button>
        </div>
      </div>
    </div>

    <!-- 修改会话 ID 弹窗 -->
    <div v-if="showIdModal" class="modal-mask" @click.self="showIdModal=false">
      <div class="modal" style="width:420px">
        <div class="modal-head">
          <span class="t">修改会话 ID</span>
          <button class="btn ghost sm" @click="showIdModal=false"><ico name="x" :size="14"/></button>
        </div>
        <div class="modal-body">
          <div class="field">
            <label>新的自定义会话 ID（不能与其他会话重复）</label>
            <input class="input" v-model="newConvIdInput" placeholder="字母 / 数字 / . _ -" style="font-family:monospace" v-focus @keyup.enter="saveNewConvId">
          </div>
          <div class="muted" style="font-size:12px;line-height:1.6;margin-top:8px">
            当前：<code style="font-family:monospace">{{ targetConv ? targetConv.id : '' }}</code><br>
            改 ID 只是换钥匙 —— 消息一条不动，历史快照、废纸篓里的消息、这个会话的聊天背景会一起搬到新 ID 下。
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn" @click="showIdModal=false">取消</button>
          <button class="btn primary" :disabled="idSaving" @click="saveNewConvId">{{ idSaving ? '搬移中…' : '确认修改' }}</button>
        </div>
      </div>
    </div>
  </div>
  `,
};
// 合并编辑器方法进 methods（避免对象字面量出现重复 methods 键）
Object.assign(Pages.Dashboard.methods, Pages.Dashboard._ed);
delete Pages.Dashboard._ed;
