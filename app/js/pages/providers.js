/* ===== 模型簇管理页：一个簇 = 自定义名字 + 唯一地址 + 多个 Key（轮换）+ 一组可用模型 ===== */
window.Pages = window.Pages || {};
Pages.Providers = {
  data() {
    return {
      editing: null,
      isNew: false,
      testing: false,
      testingId: '',     // 正在单独检测的模型 id
      mstate: {},        // 单模型检测结果：id → { ok, text }
      toolProbing: '',   // 正在做「工具转发探测」的模型 id
      tstate: {},        // 工具探测结果：id → { ok, text }
      focusModel: '',    // 从伙伴页「插头」跳过来时，高亮要调的那个模型
      backToComp: false, // 这次是伙伴页跳过来的：顶部给一个「返回伙伴编辑」
      fetchingModels: false,
      keyInput: '',
      showCustom: false,
      customInput: '',
      mdlSearch: '',
      meEdit: null,      // 正在编辑的单模型参数
      showModelParams: false,
      showParams: false, // 簇级默认参数
      _saveT: null,      // 自动保存的防抖定时器（非响应式用途，放 data 里只是为了不丢引用）
      /* 高级配置里的折叠组：默认收起，避免一屏全是下拉 */
      gxFold: { safe: false, tools: false },
      gxSafeCats: [
        { k: 'civic', c: 'HARM_CATEGORY_CIVIC_INTEGRITY' },
        { k: 'hate', c: 'HARM_CATEGORY_HATE_SPEECH' },
        { k: 'sexual', c: 'HARM_CATEGORY_SEXUALLY_EXPLICIT' },
        { k: 'dangerous', c: 'HARM_CATEGORY_DANGEROUS_CONTENT' },
        { k: 'harassment', c: 'HARM_CATEGORY_HARASSMENT' },
      ],
      fmts: [
        /* 只有三种真协议：OpenAI 兼容（含各家自建的中转）、Gemini 原生、Anthropic 原生。
           原来那两个「Gemini 格式 / Anthropic 格式」其实只是 OpenAI 兼容层的地址预设，
           标签骗人，已删除；老簇按 openai 处理，行为完全一样（都是 /chat/completions） */
        { id: 'openai', name: 'OpenAI 兼容', url: 'https://api.openai.com/v1' },
        { id: 'gemini-native', name: 'Gemini 原生', url: 'https://generativelanguage.googleapis.com/v1beta' },
        { id: 'anthropic-native', name: 'Anthropic 原生', url: 'https://api.anthropic.com/v1' },
      ],
    };
  },
  computed: {
    s() { return this.store; },
    mdlFiltered() {
      const list = (this.editing && this.editing.models) || [];
      const q = (this.mdlSearch || '').toLowerCase();
      if (!q) return list;
      /* 历史数据里可能有 id 缺失的条目（老簇迁移），这里不能直接 .toLowerCase()，
         否则一个 undefined 就把整页渲染打断（白屏） */
      return list.filter(m => String((m && m.id) || '').toLowerCase().includes(q));
    },
    enabledCount() { return ((this.editing && this.editing.models) || []).filter(m => m.enable !== false).length; },
  },
  methods: {
    pickFmt(f) {
      this.editing.fmt = f.id;
      if (!this.editing.baseUrl) this.editing.baseUrl = f.url;
    },
    maskKey(k) { return k ? k.slice(0, 6) + '••••••' + k.slice(-4) : '（短密钥）'; },
    /* 折叠组右侧的小计数：已设置几项，不用展开也知道 */
    gxSafeCount() {
      const gx = (this.editing && this.editing.gx) || {};
      const n = this.gxSafeCats.filter(c => gx[c.k]).length;
      return n ? n + ' 项已设' : '未设';
    },
    gxToolCount() {
      const gx = (this.editing && this.editing.gx) || {};
      const n = [gx.codeExec, gx.search, gx.imageOut, gx.urlContext].filter(Boolean).length;
      return n ? n + ' 项开启' : '全关';
    },
    addKey() {
      const raw = (this.keyInput || '').trim().replace(/^["'\s]+|["'\s,;]+$/g, '');
      if (!raw) return;
      // 逗号/分号/换行分隔批量；零宽字符清洗（复制网页 Key 常见污染）
      const parts = raw.split(/[,;\n\r]+/).map(s => s.replace(/[\u200b-\u200f\ufeff]/g, '').trim()).filter(Boolean);
      for (const p of parts) if (!this.editing.keys.includes(p)) this.editing.keys.push(p);
      this.keyInput = '';
    },
    removeKey(i) { this.editing.keys.splice(i, 1); },
    /* ---- 模型集合 ---- */
    addModel(id) {
      const mid = (id || '').trim();
      if (!mid) { this.$toast('请输入模型 ID'); return; }
      if (this.editing.models.some(m => m.id === mid)) { this.$toast('该模型已在簇内'); return; }
      this.editing.models.push({ id: mid, enable: true, _manual: true, vision: false, audio: false, tools: true, contextWindow: '', temperature: '', maxTokens: '', timeout: '', retries: '' });
      this.$toast(`已添加「${mid}」`);
    },
    addCustom() { this.addModel(this.customInput); this.customInput = ''; this.showCustom = false; },
    /* 传对象而不是下标：列表可能是搜索过滤后的，下标对不上会删错模型 */
    removeModel(m) {
      const list = (this.editing && this.editing.models) || [];
      const i = (m && typeof m === 'object') ? list.indexOf(m) : Number(m);
      if (i >= 0) list.splice(i, 1);
    },
    toggleModel(m) { m.enable = m.enable === false; m._touched = true; },
    openModelParams(m) { m._touched = true; this.meEdit = m; this.showModelParams = true; },
    async fetchModels() {
      if (!this.editing.baseUrl) { this.$toast('请先填写 API 地址'); return; }
      /* 输入框里粘了 Key 但没点「添加」：拉列表前先收进来，否则请求不会带 Authorization */
      if (!(this.editing.keys || []).length && String(this.keyInput || '').trim()) this.addKey();
      if (!(this.editing.keys || []).length) { this.$toast('还没添加 API Key，拉取会被网关拒绝', 'err'); return; }
      this.fetchingModels = true;
      try {
        const before = this.editing.baseUrl;
        const list = await API.listModels(this.editing);
        const fixed = this.editing.baseUrl !== before ? '地址已补齐为 ' + this.editing.baseUrl + '，' : '';
        if (!list.length) { this.$toast(fixed + '该端点未返回模型列表'); return; }
        let added = 0;
        for (const id of list) {
          const mid = String(id || '').trim();
          if (!mid) continue;
          if (!this.editing.models.some(m => m && m.id === mid)) {
            // 拉取的模型默认停用，由用户手动启用挑选入列；_fetched 标记让它们这次留在列表里
            this.editing.models.push({ id: mid, enable: false, _fetched: true, vision: false, audio: false, tools: true, contextWindow: '', temperature: '', maxTokens: '', timeout: '', retries: '' });
            added++;
          }
        }
        this.$toast(fixed + `拉取 ${list.length} 个模型，新入簇 ${added} 个（默认停用，请自行启用）`);
      } catch (e) {
        this.$toast('获取模型列表失败：' + e.message, 'err');
      } finally { this.fetchingModels = false; }
    },
    /* ---- 簇 CRUD ---- */
    /** 抛弃当前编辑簇里未启用的拉取模型（不选中的不保留；_manual 手动添加的除外） */
    _dropDisabled() {
      if (this.editing && Array.isArray(this.editing.models)) {
        const before = this.editing.models.length;
        const kept = this.editing.models.filter(m => m.enable !== false || m._manual || m._touched);
        if (kept.length !== before) this.$toast(`已抛弃 ${before - kept.length} 个未启用模型`);
        this.editing.models = kept;
      }
    },
    select(p) {
      this.autoSave(true);      // 切簇前先把上一簇的改动落库
      this._dropDisabled();
      this.isNew = false;
      this.editing = JSON.parse(JSON.stringify(p));
      /* 老数据里那两个假格式（gemini / anthropic 其实是 OpenAI 兼容层）归到 openai，
         协议行为一致，只是标签不再骗人 */
      if (this.editing.fmt === 'gemini' || this.editing.fmt === 'anthropic') this.editing.fmt = 'openai';
      if (!this.editing.fmt) this.editing.fmt = 'openai';
      if (!this.editing.gx || typeof this.editing.gx !== 'object') this.editing.gx = {};
      if (!this.editing.ax || typeof this.editing.ax !== 'object') this.editing.ax = {};
      /* 预算与等级在 Gemini 3/4 上互斥：老配置两个都填过，
         打开时按「等级优先」裁掉预算，和发请求时的取舍保持一致 */
      if (this.editing.gx.thinkingLevel && this.editing.gx.thinkingBudget !== '' && this.editing.gx.thinkingBudget != null) {
        this.editing.gx.thinkingBudget = '';
      }
      this.mstate = {}; this.testingId = '';   // 换簇时清掉上一簇的检测结果
      if (!Array.isArray(this.editing.keys)) this.editing.keys = this.editing.apiKey ? [this.editing.apiKey] : [];
      /* 老簇没有这个字段：默认开（发送工具），行为与改动前一致 */
      if (this.editing.sendTools === undefined) this.editing.sendTools = true;
      if (!Array.isArray(this.editing.models)) this.editing.models = this.editing.model ? [{ id: this.editing.model, enable: true, _manual: true, vision: false, audio: false, tools: true, contextWindow: '', temperature: '', maxTokens: '', timeout: '', retries: '' }] : [];
      this.mdlSearch = '';
    },
    openNew() {
      this.autoSave(true);      // 正在编辑的簇先落库，别在新建时丢掉
      this.isNew = true;
      this.editing = { id: Util.uid(), name: '', baseUrl: '', keys: [], apiKey: '', model: '', models: [], fmt: 'openai', sendTools: true, temperature: 0.7, maxTokens: '', timeout: '', retries: '', contextWindow: '', gx: {}, ax: {} };
      this.mstate = {}; this.testingId = '';
    },
    async test() {
      const m = this.editing.models.find(x => x.enable !== false);
      if (!m) { this.$toast('簇内没有已启用的模型可测'); return; }
      this.testing = true;
      try {
        const reply = await API.testProvider(Object.assign({}, this.editing, { model: m.id }));
        this.$toast(`「${m.id}」连通成功：` + Util.truncate(reply, 40));
      } catch (e) {
        this.$toast('连接失败：' + e.message, 'err');
      } finally { this.testing = false; }
    },
    /* 从伙伴页的「插头」按钮跳过来：选中对应簇，并把要调的那行模型滚动到视野里闪一下 */
    consumeFocus() {
      const f = this.s.focusProvider;
      if (!f || !f.providerId) return;
      this.s.focusProvider = null;
      const p = this.s.providers.find(x => x.id === f.providerId);
      if (!p) { this.$toast('这个模型簇已经被删掉了'); return; }
      this.select(p);
      this.backToComp = true;
      if (!f.modelId) return;
      this.focusModel = f.modelId;
      setTimeout(() => {
        const rows = Array.prototype.slice.call(this.$el.querySelectorAll('.mrow'));
        const hit = rows.find(el => el.dataset.modelId === f.modelId);
        if (hit && hit.scrollIntoView) hit.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }, 80);
      setTimeout(() => { this.focusModel = ''; }, 2600);
    },
    /* 回伙伴页：草稿在 store.compDraft 里，伙伴页 mounted 会原样接上 */
    backToCompPage() {
      this.backToComp = false;
      this.store.page = 'contacts';
    },
    /* 单个模型检测：按钮就在模型名片上，结果（成功耗时 / 失败原因）记在那一行 */
    async testModel(m) {
      if (!m || this.testingId) return;
      if (!this.editing.baseUrl) { this.$toast('请先填写 API 地址'); return; }
      this.testingId = m.id;
      const t0 = Date.now();
      try {
        const reply = await API.testProvider(Object.assign({}, this.editing, { model: m.id }));
        const ms = Date.now() - t0;
        this.mstate[m.id] = { ok: true, text: (ms / 1000).toFixed(1) + 's', reply: Util.truncate(reply, 60) };
        this.$toast(`「${m.id}」连通成功 · ${(ms / 1000).toFixed(1)} 秒`);
      } catch (e) {
        this.mstate[m.id] = { ok: false, text: e.message || '连接失败', reply: '' };
        this.$toast(`「${m.id}」连接失败：` + e.message, 'err');
      } finally { this.testingId = ''; }
    },
    mstateTip(m) {
      const st = this.mstate[m.id];
      if (this.testingId === m.id) return '正在检测…';
      if (!st) return '检测这一个模型的连通性';
      return st.ok ? ('连通正常 · 首响应 ' + st.text + (st.reply ? ' · ' + st.reply : '')) : ('失败：' + st.text);
    },
    /* 工具转发探测（单发版）：强制模型调用一个占位函数，看响应里有没有 tool_calls。
       只发一次、输出压到 8 token，花费可忽略；判定直接看行为，不再靠 token 增量推断 */
    async probeToolSupport(m) {
      if (!m || this.toolProbing) return;
      if (!this.editing.baseUrl) { this.$toast('请先填写 API 地址'); return; }
      this.toolProbing = m.id;
      try {
        const r = await API.probeToolOnce(this.editing, m.id);
        this.tstate[m.id] = { ok: r.ok, text: r.detail };
        if (r.ok) this.$toast(`「${m.id}」会转发工具`, 'ok');
        else this.$toast(`「${m.id}」没转发工具 — ` + r.detail, 'err');
      } catch (e) {
        this.tstate[m.id] = { ok: false, text: e.message || '失败' };
        this.$toast('工具探测失败：' + (e.message || e), 'err');
      } finally { this.toolProbing = ''; }
    },
    tstateTip(m) {
      const st = this.tstate[m.id];
      if (this.toolProbing === m.id) return '正在单发一次探测（强制调用占位函数）…';
      if (!st) return '测这条通道认不认 tools：单发一次、强制调用占位函数，输出 8 token，花费可忽略';
      return (st.ok ? '会转发工具 · ' : '不转发 · ') + st.text
        + (st.ok ? '' : '（这条通道不认 tools；要么换通道，要么把上面的「发送工具定义」关掉省 token）');
    },
    save() {
      const e = this.editing;
      if (!e) return;
      // 输入框里还没点「添加」的 Key 也一并收割，避免丢第一个 Key
      if ((this.keyInput || '').trim()) this.addKey();
      if (!e.name.trim()) { this.$toast('请给簇起个名字'); return; }
      if (!e.baseUrl.trim()) { this.$toast('请填写 API 地址'); return; }
      this.autoSave(false);
    },
    /* 自动保存：改哪儿存哪儿，不用每次去点「保存配置」。
       - 静默（silent）时不弹 toast，免得每敲一个字跳一次
       - 名字 / 地址没填全就先不落库（新建簇半成品不该进列表）
       - 拉取后没启用、也没被动过的模型仍然丢弃，列表不膨胀；
         「动过」= 手动关掉或打开过参数，那种要留着，不然关一下就找不回来了 */
    autoSave(silent) {
      if (this._saveT) { clearTimeout(this._saveT); this._saveT = null; }
      const e = this.editing;
      if (!e) return false;
      if (!String(e.name || '').trim() || !String(e.baseUrl || '').trim()) return false;
      /* 新建簇：光有名字和地址还不算建好，至少得有个 Key 或模型才落库，
         否则打错一个字就留一堆空簇在列表里 */
      if (this.isNew && !(e.keys || []).length && !(e.models || []).length) return false;
      /* 刚拉下来、还没启用也没动过的模型这次要留住：否则「获取模型列表」拉完 700ms
         被这里滤掉，列表一闪就空，看着像闪退。真正丢弃发生在离开本页的 _dropDisabled */
      const kept = (e.models || []).filter(m => m.enable !== false || m._manual || m._touched || m._fetched);
      /* 只有真的少了条目才换数组：每次 filter 都赋新数组会让下面的 deep watch 再次触发，
         变成「自动保存 → 改数组 → 自动保存」的无限循环，几十个模型时能把界面拖死 */
      if (kept.length !== (e.models || []).length) e.models = kept;
      e.apiKey = (e.keys && e.keys.length) ? e.keys[0] : '';   // 向后兼容
      e.model = (e.models.find(m => m.enable !== false) || {}).id || (e.models[0] || {}).id || '';
      if (this.isNew) { this.s.providers.push(e); this.isNew = false; }
      else {
        const i = this.s.providers.findIndex(p => p.id === e.id);
        if (i >= 0) this.s.providers.splice(i, 1, e);
        else this.s.providers.push(e);
      }
      this.s.saveProviders();
      if (!silent) this.$toast('已保存');
      return true;
    },
    /* 打字时攒一下再存：连续输入只落一次库，也避免每字符一次 IndexedDB 写 */
    queueSave() {
      if (this._saveT) clearTimeout(this._saveT);
      this._saveT = setTimeout(() => { this._saveT = null; this.autoSave(true); }, 700);
    },
    async del(p) {
      const used = this.s.companions.filter(c => (c.chain || []).some(x => x.providerId === p.id) || c.providerId === p.id);
      if (used.length && !(await this.$confirm(`有 ${used.length} 个伙伴正在使用该簇，删除后它们将无法回复。确定删除「${p.name}」？`))) return;
      this.s.providers = this.s.providers.filter(x => x.id !== p.id);
      this.s.saveProviders();
      if (this.editing && this.editing.id === p.id) this.editing = null;
      this.$toast('已删除');
    },
    useCount(p) { return this.s.companions.filter(c => (c.chain || []).some(x => x.providerId === p.id) || c.providerId === p.id).length; },
    /* 每个簇一个稳定的随机色，半透明 */
    hueOf(p) {
      const str = String(p.id || p.name || '');
      let h = 0;
      for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) % 360;
      return h;
    },
    icoColor(p) {
      return { color: 'hsla(' + this.hueOf(p) + ', 78%, 58%, .55)' };
    },
    /* 名片配色：与左上角图标同色相，从左上角向右下角逐渐褪色 */
    cardTint(p) {
      const h = this.hueOf(p);
      return { backgroundImage: 'linear-gradient(135deg, hsla(' + h + ', 78%, 58%, .16), hsla(' + h + ', 78%, 58%, 0) 75%)' };
    },
  },
  mounted() { this.consumeFocus(); },
  beforeUnmount() { if (this._saveT) { clearTimeout(this._saveT); this._saveT = null; } },
  watch: {
    /* 改哪儿存哪儿：编辑区任何字段变化 → 700ms 后静默落库 */
    editing: {
      deep: true,
      handler() { this.queueSave(); },
    },
    /* 离开模型簇页：先把草稿存了，再清掉「拉了但没启用」的模型（这一步同样落库） */
    'store.page'(nv, ov) {
      if (ov === 'providers' && nv !== 'providers') {
        this._dropDisabled();
        this.autoSave(true);
      }
    },
  },
  template: `
  <div class="page page-narrow">
    <div class="page-head">
      <div>
        <div class="page-title">模型簇</div>
        <!-- 从伙伴页跳过来才有：紧贴标题正下方 -->
        <button v-if="backToComp" class="prov-back" @click="backToCompPage()">
          <ico name="back" :size="13"/> 返回伙伴编辑
        </button>
        <div class="page-sub">一个簇 = 自定义名字 + 唯一 API 地址 + 多个 Key（自动轮换）+ 一组可用模型</div>
      </div>
    </div>

    <div class="prov-layout">
      <!-- 左：簇列表 -->
      <div class="card prov-list">
        <div class="pl-item" v-for="p in s.providers" :key="p.id" :class="{active: editing && !isNew && editing.id===p.id}" :style="cardTint(p)" @click="select(p)">
          <span class="pl-ico" :style="icoColor(p)"><ico name="crystal" :size="15"/></span>
          <div class="pl-t">
            <div class="n">{{ p.name }}</div>
            <div class="m">{{ (p.baseUrl || '').replace(/^https?:\\/\\//, '') }}</div>
          </div>
          <span class="tag gray" v-if="useCount(p)">{{ useCount(p) }}</span>
        </div>
        <button class="btn" style="width:100%;justify-content:center;margin-top:8px" @click="openNew"><ico name="plus" :size="14"/> 新建模型簇</button>
      </div>

      <!-- 右：簇配置 -->
      <div class="card prov-form" v-if="editing" :style="isNew ? null : cardTint(editing)">
        <div class="pf-head">
          <b>{{ isNew ? '新建模型簇' : editing.name }}</b>
          <div style="display:flex;gap:8px">
            <button class="btn sm" @click="test" :disabled="testing">{{ testing ? '测试中…' : '测试' }}</button>
            <button class="btn primary sm" @click="save">保存配置</button>
            <button class="btn sm ghost danger" v-if="!isNew" @click="del(s.providers.find(x=>x.id===editing.id))"><ico name="trash" :size="13"/></button>
          </div>
        </div>
        <div class="pf-body">
          <div class="row2">
            <div class="field">
              <label>簇名字</label>
              <input class="input" v-model="editing.name" placeholder="自定义，例如：我的魔塔池">
            </div>
            <div class="field">
              <label>API 地址（簇内唯一）</label>
              <input class="input mono" v-model="editing.baseUrl" placeholder="https://api.deepseek.com/v1">
            </div>
          </div>

          <div class="fmt-item" v-for="f in fmts" :key="f.id">
            <div class="fmt-head" @click="pickFmt(f)">
              <span class="fmt-radio" :class="{on: editing.fmt === f.id}"></span>
              <span class="fmt-name">{{ f.name }}</span>
            </div>
          </div>

          <!-- Gemini 原生高级配置：只有原生通道才发这些字段，OpenAI 兼容层不认 -->
          <div v-if="editing.fmt === 'gemini-native'" class="gx-box">
            <div class="gx-t">Gemini 原生高级配置</div>

            <div class="gx-line">
              <span class="gx-lb">思考预算</span>
              <input class="input gx-num" type="number" min="0" max="65536" v-model="editing.gx.thinkingBudget"
                     :disabled="!!editing.gx.thinkingLevel" placeholder="不传">
              <span class="gx-hint">0 = 关闭思考</span>
              <span class="gx-mini">请求思考传递
                <span class="sw" :class="{ on: editing.gx.thoughts !== false }"
                      @click="editing.gx.thoughts = editing.gx.thoughts === false"
                      :title="editing.gx.thoughts === false ? '点击打开：让模型把思考摘要一起返回' : '点击关闭：只要正文，不要思考链'"></span>
              </span>
            </div>

            <!-- 预算与等级在 Gemini 3/4 上互斥，上游会直接 400；
                 所以填了一个就把另一个置灰，二选一 -->
            <div class="gx-line">
              <span class="gx-lb">思考等级</span>
              <select class="select gx-wide" v-model="editing.gx.thinkingLevel"
                      :disabled="editing.gx.thinkingBudget !== '' && editing.gx.thinkingBudget != null">
                <option value="">不传（跟随模型）</option>
                <option value="LOW">LOW · 省 token</option>
                <option value="HIGH">HIGH · 想得更久</option>
              </select>
              <span class="gx-hint">3/4 代专用 · 与预算二选一</span>
            </div>

            <div class="gx-sub" :class="{ open: gxFold.safe }">
              <div class="gx-fold" @click="gxFold.safe = !gxFold.safe">
                <span class="gx-fold-t">内容分拣器</span>
                <span class="gx-fold-n">{{ gxSafeCount() }}</span>
                <span class="caret">›</span>
              </div>
              <div class="gx-safe" v-show="gxFold.safe">
                <label v-for="c in gxSafeCats" :key="c.k">
                  <i>{{ c.c }}</i>
                  <select class="select gx-sel" v-model="editing.gx[c.k]">
                    <option value="">默认</option>
                    <option value="BLOCK_NONE">NONE</option>
                    <option value="BLOCK_ONLY_HIGH">ONLY HIGH</option>
                    <option value="BLOCK_MEDIUM_AND_ABOVE">MEDIUM AND ABOVE</option>
                    <option value="BLOCK_LOW_AND_ABOVE">LOW AND ABOVE</option>
                  </select>
                </label>
              </div>
            </div>

            <div class="gx-sub" :class="{ open: gxFold.tools }">
              <div class="gx-fold" @click="gxFold.tools = !gxFold.tools">
                <span class="gx-fold-t">原生能力</span>
                <span class="gx-fold-n">{{ gxToolCount() }}</span>
                <span class="caret">›</span>
              </div>
              <div class="gx-swlist" v-show="gxFold.tools">
                <div class="gx-swrow" @click="editing.gx.codeExec = !editing.gx.codeExec">
                  <span>内置代码编辑器</span>
                  <span class="sw" :class="{ on: !!editing.gx.codeExec }"></span>
                </div>
                <div class="gx-swrow" @click="editing.gx.search = !editing.gx.search">
                  <span>内置搜索工具</span>
                  <span class="sw" :class="{ on: !!editing.gx.search }"></span>
                </div>
                <div class="gx-swrow" @click="editing.gx.imageOut = !editing.gx.imageOut">
                  <span>绘图能力</span>
                  <span class="sw" :class="{ on: !!editing.gx.imageOut }"></span>
                </div>
                <div class="gx-swrow" @click="editing.gx.urlContext = !editing.gx.urlContext">
                  <span>URL 链接读取能力</span>
                  <span class="sw" :class="{ on: !!editing.gx.urlContext }"></span>
                </div>
              </div>
            </div>

            <div class="gx-hint gx-note">
              Gemini 3/4 允许内置工具与自定义函数同发（自动带上 includeServerSideToolInvocations），2.x 混发会 400，那种情况只发内置工具并告诉模型。
              绘图能力会让模型直接回图片，自动挂到这条消息上。
            </div>
          </div>

          <!-- Anthropic 原生高级配置：思考三件套（类型 / 预算 / 深度） -->
          <div v-if="editing.fmt === 'anthropic-native'" class="gx-box">
            <div class="gx-t">Anthropic 原生高级配置</div>

            <div class="gx-line">
              <span class="gx-lb">思考类型</span>
              <select class="select gx-wide" v-model="editing.ax.thinkingType">
                <option value="">不传（跟随模型）</option>
                <option value="adaptive">adaptive · 自适应</option>
                <option value="enabled">enabled · 固定预算</option>
                <option value="disabled">disabled · 关闭思考</option>
              </select>
            </div>

            <div class="gx-line" v-if="editing.ax.thinkingType === 'enabled'">
              <span class="gx-lb">思考预算</span>
              <input class="input gx-num" type="number" min="1024" step="1024" v-model="editing.ax.budget" placeholder="4096">
              <span class="gx-hint">最少 1024 · 只有 enabled 生效</span>
            </div>

            <div class="gx-line">
              <span class="gx-lb">思考深度</span>
              <span class="gx-hint">在「伙伴编辑」或会话右键里按角色调，不放在通道页</span>
            </div>

            <div class="gx-hint gx-note">
              新模型（Opus 4.6+ / Sonnet 4.6+ / 5 系列）用 adaptive，老模型（4.5 及更早）只能用 enabled + 预算；
              4.7 以后 manual 的 enabled 会直接 400。深度走 output_config.effort。
              这里是通道默认值，伙伴编辑里的「思考强度」会覆盖它。
            </div>
          </div>

          <!-- 工具转发总闸：整簇级别，关掉后请求体里完全不带 tools -->
          <div class="pf-tools" :class="{ off: editing.sendTools === false }">
            <div class="pf-tools-t">
              <b>向此通道发送工具定义</b>
              <span>{{ editing.sendTools === false
                ? '已关闭：请求里不带 tools。工具类插件对这个簇全部失效，但不会再有「说要调用却卡住」，也省下两三千输入 token。'
                : '开启中：每个模型是否真的带工具，还要看它那行的「工具」徽章。个别通道会静默丢掉 tools（「工具」自检显示红叉），那种情况建议关掉这里。' }}</span>
            </div>
            <span class="sw" :class="{ on: editing.sendTools !== false }"
                  @click="editing.sendTools = editing.sendTools === false"
                  :title="editing.sendTools === false ? '点击打开：请求会重新带上工具' : '点击关闭：请求不再带工具'"></span>
          </div>

          <div class="field" style="margin-top:12px">
            <label>API Key（可多个，请求时自动轮换分摊限流）</label>
            <div v-if="editing.keys.length" class="key-chips">
              <span v-for="(k, i) in editing.keys" :key="i" class="key-chip">
                <span class="mono">{{ maskKey(k) }}</span>
                <button class="kc-x" @click="removeKey(i)"><ico name="x" :size="11"/></button>
              </span>
            </div>
            <div style="display:flex;gap:8px;align-items:center">
              <input class="input mono" style="flex:1;min-width:0" v-model="keyInput" placeholder="粘贴 Key，支持逗号/分号分隔批量添加" @keyup.enter="addKey">
              <button class="btn sm" style="flex-shrink:0" @click="addKey"><ico name="plus" :size="13"/> 添加</button>
              <button class="btn sm ghost" style="flex-shrink:0" @click="showParams = true" title="簇级默认参数"><ico name="sliders" :size="14"/></button>
            </div>
          </div>

          <!-- 模型面板 -->
          <div class="mpanel">
            <div class="mp-head">
              <div class="mp-title">模型 <span class="mp-count">已配置 {{ editing.models.length }} · 启用 {{ enabledCount }}</span></div>
              <div class="mp-ops">
                <input class="input mp-search" v-model="mdlSearch" placeholder="搜索模型或 ID">
                <button class="btn sm" @click="fetchModels" :disabled="fetchingModels"><ico name="download" :size="13"/> {{ fetchingModels ? '获取中…' : '获取模型列表' }}</button>
                <button class="btn sm ghost" @click="showCustom = !showCustom"><ico name="pen" :size="13"/> 自定义模型</button>
              </div>
            </div>
            <div v-if="showCustom" class="mp-custom">
              <input class="input mono" style="flex:1;min-width:0" v-model="customInput" placeholder="输入不在列表中的模型 ID" @keyup.enter="addCustom" v-focus>
              <button class="btn sm primary" @click="addCustom">加入簇</button>
            </div>
            <div class="mp-list">
              <div v-for="(m, i) in mdlFiltered" :key="(m && m.id ? m.id : 'm') + '#' + i" class="mrow" :class="{off: m.enable === false, focus: focusModel === m.id}" :data-model-id="m.id">
                <div class="mid mono">{{ m.id }}</div>
                <span class="mbadge" :class="{on: m.vision}">视觉</span>
                <span class="mbadge" :class="{on: m.audio}" title="能直接听音频，以及视频里的声音（全模态模型，如 Gemini 3.5 / Qwen-Omni）">听觉</span>
                <span class="mbadge" :class="{on: m.tools !== false && editing.sendTools !== false, mute: m.tools !== false && editing.sendTools === false}"
                      :title="editing.sendTools === false ? '这个簇的「发送工具定义」已关闭，任何模型都不会带工具' : '这个模型是否发送工具定义'">工具</span>
                <span class="mbadge" v-if="m.contextWindow">{{ (m.contextWindow / 1000000) >= 1 ? Math.round(m.contextWindow / 1000000) + 'M' : Math.round(m.contextWindow / 1000) + 'K' }}</span>
                <span class="sw" :class="{on: m.enable !== false}" @click="toggleModel(m)" :title="m.enable === false ? '点击启用' : '点击停用'"></span>
                <button class="btn sm ghost mprobe"
                        :class="{ busy: testingId === m.id, ok: mstate[m.id] && mstate[m.id].ok, bad: mstate[m.id] && mstate[m.id].ok === false }"
                        :disabled="!!testingId" @click="testModel(m)" :title="mstateTip(m)">
                  <ico :name="testingId === m.id ? 'radar' : (mstate[m.id] ? (mstate[m.id].ok ? 'check' : 'x') : 'radar')" :size="13"/>
                </button>
                <button class="btn sm ghost mprobe"
                        :class="{ busy: toolProbing === m.id, ok: tstate[m.id] && tstate[m.id].ok, bad: tstate[m.id] && tstate[m.id].ok === false }"
                        :disabled="!!toolProbing || !!testingId" @click.stop="probeToolSupport(m)" :title="tstateTip(m)">
                  <ico :name="toolProbing === m.id ? 'radar' : (tstate[m.id] ? (tstate[m.id].ok ? 'check' : 'x') : 'hammer')" :size="13"/>
                </button>
                <button class="btn sm ghost" @click="openModelParams(m)" title="单模型参数"><ico name="sliders" :size="13"/></button>
                <button class="btn sm ghost" @click="removeModel(m)" title="移出簇"><ico name="trash" :size="13"/></button>
              </div>
              <div v-if="!editing.models.length" class="mp-empty">簇内还没有模型 — 点「获取模型列表」把该地址的全部可用模型拉进来，或「自定义模型」手动补录</div>
              <div v-else-if="!mdlFiltered.length" class="mp-empty">没有匹配「{{ mdlSearch }}」的模型</div>
            </div>
          </div>
        </div>
      </div>
      <div class="card prov-form" v-else style="display:flex;align-items:center;justify-content:center;color:var(--text-3);min-height:280px;flex-direction:column;gap:10px">
        <ico name="crystal" :size="36"/>
        <div style="font-size:13px">从左侧选择一个模型簇进行配置，或新建模型簇</div>
      </div>
    </div>

    <!-- 单模型参数弹窗 -->
    <div v-if="showModelParams && meEdit" class="modal-mask" style="z-index:120" @click.self="showModelParams=false">
      <div class="modal">
        <div class="modal-head"><span class="t mono">{{ meEdit.id }}</span><button class="btn ghost sm" @click="showModelParams=false"><ico name="x" :size="14"/></button></div>
        <div class="modal-body">
          <div class="cap-pills">
            <span class="cap-pill locked">文本</span>
            <span class="cap-pill" :class="{on: meEdit.vision}" @click="meEdit.vision = !meEdit.vision">视觉</span>
            <span class="cap-pill" :class="{on: meEdit.audio}" @click="meEdit.audio = !meEdit.audio" title="勾上后，语音消息与视频里的声音会送进模型（全模态模型才支持）">听觉</span>
            <span class="cap-pill" :class="{on: meEdit.tools !== false}" @click="meEdit.tools = meEdit.tools === false">工具</span>
          </div>
          <div class="field" style="margin-top:16px">
            <label>上下文窗口（Token）</label>
            <input class="input" type="number" min="2048" step="1024" v-model="meEdit.contextWindow" placeholder="留空跟随簇设置">
          </div>
          <div class="row2">
            <div class="field">
              <label>温度覆盖</label>
              <input class="input" type="number" min="0" max="2" step="0.05" v-model="meEdit.temperature" placeholder="跟随簇默认">
            </div>
            <div class="field">
              <label>最大生成 Tokens</label>
              <input class="input" type="number" v-model="meEdit.maxTokens" placeholder="跟随簇默认">
            </div>
          </div>
          <div class="row2">
            <div class="field">
              <label>调用超时（秒）</label>
              <input class="input" type="number" min="5" max="600" v-model="meEdit.timeout" placeholder="默认 60">
            </div>
            <div class="field">
              <label>最多尝试次数</label>
              <input class="input" type="number" min="1" max="5" v-model="meEdit.retries" placeholder="默认 1">
            </div>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn primary" @click="showModelParams=false">完成</button>
        </div>
      </div>
    </div>

    <!-- 簇级高级参数弹窗 -->
    <div v-if="showParams && editing" class="modal-mask" style="z-index:120" @click.self="showParams=false">
      <div class="modal">
        <div class="modal-head"><span class="t">簇级默认参数（模型未单独覆盖时生效）</span><button class="btn ghost sm" @click="showParams=false"><ico name="x" :size="14"/></button></div>
        <div class="modal-body">
          <div class="field">
            <label>温度：{{ editing.temperature }}（越高越发散）</label>
            <fine-range><input type="range" min="0" max="2" step="0.1" v-model.number="editing.temperature" style="width:100%"></fine-range>
          </div>
          <div class="field">
            <label>最大生成 Tokens</label>
            <input class="input" type="number" v-model="editing.maxTokens" placeholder="留空不限制">
          </div>
          <div class="field">
            <label>模型上下文窗口</label>
            <input class="input" type="number" min="2048" step="1024" v-model="editing.contextWindow" placeholder="默认 128000">
          </div>
          <div class="row2">
            <div class="field">
              <label>调用超时（秒）</label>
              <input class="input" type="number" min="5" max="600" v-model="editing.timeout" placeholder="默认 60">
            </div>
            <div class="field">
              <label>最多尝试次数</label>
              <input class="input" type="number" min="1" max="5" v-model="editing.retries" placeholder="默认 1">
            </div>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn primary" @click="showParams=false">完成</button>
        </div>
      </div>
    </div>
  </div>
  `,
};
