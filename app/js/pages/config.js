/* ===== 配置中心：仿 AstrBot provider_settings 行为配置，实时生效并本地保存 ===== */
window.Pages = window.Pages || {};
Pages.Config = {
  data() {
    // 双花括号占位符字面量（避免模板插值冲突）
    return {
      ph: '{{prompt}}',
      ctnName: '', ctnEdit: null,
      /* 自绘下拉弹窗：原生 <select> 的弹层在 WebView2 里会叠字、还会被面板裁掉，
         工具下发深度这种「选项名字长、还有解释」的字段改用应用自己的弹窗 */
      dd: null,   // { key, cur, x, y, w, items }
      /* 压缩模型：两级弹窗（先选提供商，再选该提供商下的具体模型），
         和「工具下发深度」同一套 dd-pop 渲染，不使用原生 select */
      cmp: null,  // { target:'ctn'|'ai', level:1|2, provId, x, y, w, x2, w2 }
    };
  },
  mounted() {
    /* 旧配置迁移：只有 toolsMode、没有 toolsDepth 的，按老值落成新深度，别让下拉空着 */
    const ai = this.s && this.s.settings && this.s.settings.ai;
    if (ai && !(Number(ai.toolsDepth) >= 1)) {
      ai.toolsDepth = ai.toolsMode === 'staged' ? 3 : 1;
      try { this.save(); } catch (e) { /* 保存失败就等下次改动 */ }
    }
  },
  computed: {
    s() { return this.store; },
    ai() { return this.s.settings.ai; },
    /* 全部插件（内置 + 下载）→ 容器编辑弹窗里只做启用勾选 */
    ctnAllPlugins() {
      const seen = new Set(); const out = [];
      for (const d of (CH.defs || [])) {
        if (!d || !d.id || seen.has(d.id)) continue;
        seen.add(d.id); out.push({ id: d.id, name: d.name || d.id });
      }
      for (const p of (this.s.plugins || [])) {
        if (!p || !p.id || seen.has(p.id)) continue;
        seen.add(p.id); out.push({ id: p.id, name: p.display_name || p.name || p.id });
      }
      return out;
    },
    /* 当前弹窗目标上已选的压缩模型（用于三级选中态） */
    cmpModel() {
      const c = this.cmp;
      const a = c ? this.cmpAiOf(c.target) : null;
      return (a && a.compressModel) || '';
    },
    /* 祂居插件（Aegeansea 引导注册的那些） */
    shrinePlugins() {
      try {
        return ((window.AE && window.AE.defs) || []).map(d => ({
          id: d.id, name: d.name || d.id, desc: d.desc || '', version: d.version || '',
        }));
      } catch (e) { return []; }
    },
  },
  methods: {
    save() { this.s.saveSettings(); },
    /* ---- 工具下发深度：自绘下拉（原生 select 弹层会叠字 / 被裁切） ---- */
    depthShort(v) {
      const d = Number(v) || 1;
      if (d >= 3) return '三次下发 · 收纳箱 → 归属 → 单个';
      if (d === 2) return '两次下发 · 归属 → 整组';
      return '一次下发 · 全部工具平铺';
    },
    openDepth(ev, key) {
      const btn = ev && ev.currentTarget;
      if (!btn) return;
      const r = btn.getBoundingClientRect();
      const cur = Number(key === 'ctn'
        ? (this.ctnEdit && this.ctnEdit.ai ? this.ctnEdit.ai.toolsDepth : 1)
        : this.ai.toolsDepth) || 1;
      const H = 208;                                  // 三行选项的大致高度：放不下就往上弹
      const up = r.bottom + H + 12 > window.innerHeight;
      this.dd = {
        key, cur,
        x: Math.max(8, Math.min(r.left, window.innerWidth - r.width - 8)),
        y: up ? Math.max(8, r.top - H - 6) : r.bottom + 6,
        w: Math.min(Math.max(r.width, 300), window.innerWidth - 16),
        items: [
          { v: 1, t: '一次下发 · 全部工具平铺', d: '每轮请求都带全量工具定义（约两三千 token），想用什么直接调。' },
          { v: 2, t: '两次下发 · 归属 → 整组', d: '常驻只有一个入口：先看「归属」（插件/能力分组），点开哪组就整组下发。' },
          { v: 3, t: '三次下发 · 收纳箱 → 归属 → 单个', d: '一层层点开，一次只下一件，最省 token，但用工具要多一拍。' },
        ],
      };
    },
    pickDepth(v) {
      const key = this.dd && this.dd.key;
      this.dd = null;
      if (!key) return;
      if (key === 'ctn') { if (this.ctnEdit && this.ctnEdit.ai) this.ctnEdit.ai.toolsDepth = Number(v) || 1; return; }
      this.ai.toolsDepth = Number(v) || 1;
      this.save();
    },
    /* ---- 压缩模型：提供商 → 具体模型，两级弹窗 ---- */
    cmpProvs() { return this.s.providers || []; },
    cmpAiOf(target) { return target === 'ctn' ? (this.ctnEdit && this.ctnEdit.ai) : this.ai; },
    cmpProvName(id) {
      const p = this.cmpProvs().find(x => x.id === id);
      return p ? p.name : (id || '');
    },
    cmpLabel(a) {
      if (!a || !a.compressProviderId) return '跟随当前对话模型';
      const p = this.cmpProvs().find(x => x.id === a.compressProviderId);
      return (p ? p.name : a.compressProviderId) + ' · ' + (a.compressModel || (p && p.model) || '未选模型');
    },
    cmpModels() {
      const p = this.cmpProvs().find(x => x.id === (this.cmp && this.cmp.provId));
      return ((p && p.models) || []).filter(m => m && m.id && m.enable !== false);
    },
    openCmp(ev, target) {
      const btn = ev && ev.currentTarget;
      if (!btn) return;
      const ai = this.cmpAiOf(target);
      if (!ai) return;
      const r = btn.getBoundingClientRect();
      const rows = this.cmpProvs().length + 1;
      const H = Math.min(360, rows * 46 + 34);
      const up = r.bottom + H + 12 > window.innerHeight;
      const w = Math.min(Math.max(r.width, 270), window.innerWidth - 16);
      this.cmp = {
        target, level: 1, provId: ai.compressProviderId || '',
        x: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)),
        y: up ? Math.max(8, r.top - H - 6) : r.bottom + 6,
        w,
      };
    },
    cmpPickProv(pid) {
      const c = this.cmp;
      const ai = c && this.cmpAiOf(c.target);
      if (!c || !ai) { this.cmp = null; return; }
      ai.compressProviderId = pid || '';
      ai.compressModel = '';
      if (!pid) { this.cmp = null; this.cmpDone(c.target); return; }
      /* 第二级弹在右侧；右边放不下就翻到左侧 */
      const w2 = Math.min(Math.max(c.w, 290), window.innerWidth - 16);
      let x2 = c.x + c.w + 8;
      if (x2 + w2 > window.innerWidth - 8) x2 = Math.max(8, c.x - w2 - 8);
      this.cmp = Object.assign({}, c, { level: 2, provId: pid, w2, x2 });
    },
    cmpPickModel(mid) {
      const c = this.cmp;
      const ai = c && this.cmpAiOf(c.target);
      if (!c || !ai) { this.cmp = null; return; }
      ai.compressModel = mid || '';
      const t = c.target;
      this.cmp = null;
      this.cmpDone(t);
    },
    /* 「跟随当前对话模型」和全局配置要立即落盘；容器编辑里的改动等「保存」按钮 */
    cmpDone(target) { if (target !== 'ctn') this.save(); },
    /* 只有用户亲手勾过，才算授权；之后即使配置里有 true 也放行 */
    toggleAware() {
      this.ai.awarenessExplicit = true;
      this.save();
    },
    /* ---- 祂居（Aegeansea）插件开关 ---- */
    aeEnabled(id) { try { return CH.isEnabled(id); } catch (e) { return true; } },
    /* 名牌按插件顺序取彩虹色相（与插件卡片同序） */
    aeHue(i) { return [0, 30, 55, 120, 180, 220, 280][i % 7]; },
    /* 卡片背景的 bit 圆：进入页面时随机生成一次并缓存，重渲染不再抖动 */
    aeDots(id) {
      this._aeDots = this._aeDots || {};
      if (this._aeDots[id]) return this._aeDots[id];
      const n = 3 + Math.floor(Math.random() * 15); // 3 ~ 17 个
      const list = [];
      for (let i = 0; i < n; i++) {
        list.push({
          x: Math.round(2 + Math.random() * 96),
          y: Math.round(10 + Math.random() * 80),
          r: Math.round(7 + Math.random() * 20), // 不规则大小 7~27px
          a: +(0.14 + Math.random() * 0.3).toFixed(2),
        });
      }
      this._aeDots[id] = list;
      return list;
    },
    aeToggle(d) {
      try {
        const on = !this.aeEnabled(d.id);
        CH.cfg(d.id).enable = on;
        store.saveSettings();
        try { window.AE && window.AE.notifyShrine && window.AE.notifyShrine(); } catch (e) { /* 忽略 */ }
        this.$toast((on ? '已启用「' : '已停用「') + d.name + '」');
      } catch (e) { this.$toast('操作失败：' + e.message, 'err'); }
    },
    /* ---- 容器颜色：有角色在用就继承角色色，否则按 id 稳定随机 ---- */
    ctnColor(c) {
      const comp = (this.s.companions || []).find(x => x.containerId === c.id && x.color);
      if (comp) return comp.color;
      const palette = ['#5b8cff', '#8b5cf6', '#f472b6', '#f59e0b', '#10b981', '#06b6d4', '#ef4444', '#84cc16'];
      let h = 0;
      const str = String(c.id || c.name || '');
      for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
      return palette[h % palette.length];
    },
    async saveLocalRoots() {
      this.s.saveSettings();
      /* 只同步「人用的目录」。日志目录（bootlog）和备份目录（…\boot、…\daily）是程序自己
         维护的，混进白名单只会让角色往日志/备份里写字，把排查用的东西搅乱——
         这里直接剔掉，免得每次保存又带回去。 */
      const isSys = p => /chromeheart/i.test(p) && /(^|[\\/])(bootlog|daily|boot)([\\/]|$)/i.test(p);
      const lines = String(this.ai.localTools.roots || '').split('\n').map(s => s.trim()).filter(Boolean);
      const keep = lines.filter(p => !isSys(p));
      const dropped = lines.length - keep.length;
      if (dropped) {
        this.ai.localTools.roots = keep.join('\n');
        this.s.saveSettings();
      }
      try {
        await API.localSetRoots(keep.join('\n'));
        this.$toast(dropped ? `已同步（自动跳过 ${dropped} 个日志/备份目录）` : '允许目录已同步到服务端（local-roots.txt）');
      }
      catch (e) { /* 非桌面版忽略 */ }
    },
    /* ---- 容器：Agent 与工具 + 上下文管理 + 本地能力 + 插件配置 的命名快照 ---- */
    ctnSave() {
      const name = (this.ctnName || '').trim() || CTN.defaultName();
      const c = { id: Util.uid(), name, ai: CTN.snapshot(), plugins: CTN.pluginSnapshot() };
      this.s.settings.containers = this.s.settings.containers || [];
      this.s.settings.containers.push(c);
      this.s.saveSettings();
      this.ctnName = '';
      this.$toast('已保存容器「' + name + '」');
    },
    ctnApply(c) {
      if (!c || !c.ai) return;
      for (const k of CTN_KEYS) this.s.settings.ai[k] = JSON.parse(JSON.stringify(c.ai[k]));
      if (c.plugins) {
        for (const pid in c.plugins) {
          const cfg = CH.cfg(pid);
          cfg.config = Object.assign({}, cfg.config, c.plugins[pid]);
          CH.pushRemoteConfig(pid);   // AstrBot 远端插件：同步配置到宿主
        }
      }
      this.s.saveSettings();
      this.$toast('已应用容器「' + c.name + '」到全局设置');
    },
    async ctnDelete(c) {
      if (!(await this.$confirm('删除容器「' + c.name + '」？'))) return;
      this.s.settings.containers = (this.s.settings.containers || []).filter(x => x.id !== c.id);
      this.s.saveSettings();
      this.$toast('已删除');
    },
    /* 跳到插件板，按这个容器看工具函数（哪些函数启用/关闭） */
    ctnPreview(c) {
      if (!c) return;
      this.s.toolCtnFrom = this.s.page || 'settings';
      this.s.toolCtnPreview = c.id;
      this.s.page = 'market';
    },
    ctnOpenEdit(c) {
      const e = JSON.parse(JSON.stringify(c));
      e.ai = e.ai || {};
      // 旧容器缺 localTools / plugins 字段 → 用当前全局值补齐
      if (!e.ai.localTools) e.ai.localTools = JSON.parse(JSON.stringify(this.s.settings.ai.localTools || { enable: false, roots: '' }));
      // 旧容器没有「最大规定次数」→ 落成全局值，输入框不空着
      if (e.ai.maxAgentGrants == null) e.ai.maxAgentGrants = Number(this.s.settings.ai.maxAgentGrants != null ? this.s.settings.ai.maxAgentGrants : 2);
      e.plugins = e.plugins || {};
      this.ctnEdit = e;
    },
    /* ---- 容器编辑弹窗内的插件配置读写（未覆盖项显示全局值） ---- */
    ctnCfgVal(pid, f) {
      const ov = (this.ctnEdit.plugins || {})[pid] || {};
      if (ov[f.key] !== undefined) return ov[f.key];
      return CH.configOf(pid)[f.key];
    },
    ctnCfgSet(pid, f, v) {
      this.ctnEdit.plugins = this.ctnEdit.plugins || {};
      this.ctnEdit.plugins[pid] = Object.assign({}, this.ctnEdit.plugins[pid], { [f.key]: v });
    },
    ctnConvChecked(pid, f, seq) {
      const v = this.ctnCfgVal(pid, f);
      const arr = Array.isArray(v) ? v : String(v || '').split(',');
      return arr.map(String).indexOf(String(seq)) >= 0;
    },
    ctnConvToggle(pid, f, seq, on) {
      const v = this.ctnCfgVal(pid, f);
      let arr = (Array.isArray(v) ? v : String(v || '').split(',')).map(s => String(s).trim()).filter(Boolean);
      const i = arr.indexOf(String(seq));
      if (on && i < 0) arr.push(String(seq));
      if (!on && i >= 0) arr.splice(i, 1);
      this.ctnCfgSet(pid, f, arr);
    },
    ctnPluginOn(id) { return !this.ctnEdit || !this.ctnEdit.pluginOn || this.ctnEdit.pluginOn[id] !== false; },
    ctnPluginToggle(id) {
      if (!this.ctnEdit) return;
      this.ctnEdit.pluginOn = this.ctnEdit.pluginOn || {};
      this.ctnEdit.pluginOn[id] = this.ctnPluginOn(id) ? false : true;
    },
    ctnSaveEdit() {
      if (!this.ctnEdit) return;
      const c = this.ctnEdit;
      const name = (c.name || '').trim();
      if (!name) { this.$toast('名称不能为空', 'err'); return; }
      const list = this.s.settings.containers || [];
      const i = list.findIndex(x => x.id === c.id);
      if (i >= 0) { c.name = name; list.splice(i, 1, c); this.s.settings.containers = list; }
      this.s.saveSettings();
      this.ctnEdit = null;
      this.$toast('容器已更新');
    },
  },
  template: `
  <div class="page page-narrow">
    <div class="page-head">
      <div>
        <div class="page-title">配置中心</div>
        <div class="page-sub">仿 AstrBot 行为配置，实时生效并本地保存</div>
      </div>
    </div>

    <!-- 容器：Agent 与工具 + 上下文管理 的命名快照 -->
    <div class="card" style="margin-bottom:14px">
      <div style="font-weight:700;margin-bottom:6px;display:flex;align-items:center;gap:6px"><ico name="box" :size="15"/> 容器</div>
      <div class="hint" style="margin-bottom:12px">
        容器 = <b>Agent 与工具 + 上下文管理 + 本地能力 + 插件配置</b> 的命名快照（不含时间感知/流式/安全/分段）。伙伴页选择「使用容器」后，该伙伴按容器生效。
      </div>
      <div v-if="(s.settings.containers || []).length" style="display:flex;flex-direction:column;gap:8px;margin-bottom:12px">
        <div v-for="c in s.settings.containers" :key="c.id" class="ctn-row" :style="{ '--ctn-accent': ctnColor(c) }">
          <span class="ctn-dot" :style="{ background: ctnColor(c) }"></span>
          <span class="mono ctn-name">#{{ String(c.id).slice(0,6) }}</span>
          <span style="flex:1;font-size:13px;font-weight:600">{{ c.name }}</span>
          <button class="btn sm" @click="ctnApply(c)"><ico name="download" :size="13"/> 应用</button>
          <button class="btn sm ghost" @click="ctnPreview(c)" title="到插件板查看这个容器的工具函数"><ico name="eye" :size="13"/> 工具</button>
          <button class="btn sm ghost" @click="ctnOpenEdit(c)"><ico name="pen" :size="13"/> 编辑</button>
          <button class="btn sm ghost danger" @click="ctnDelete(c)"><ico name="trash" :size="13"/></button>
        </div>
      </div>
      <div v-else class="lp-none" style="margin-bottom:12px">还没有容器 — 在下方保存当前配置为容器</div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <input class="input" v-model="ctnName" :placeholder="'容器名称（留空默认 ' + CTN.defaultName() + '）'" style="width:220px">
        <button class="btn primary" @click="ctnSave"><ico name="plus" :size="14"/> 保存当前为容器</button>
      </div>
    </div>

    <!-- 容器编辑弹窗 -->
    <div v-if="ctnEdit" class="modal-mask" @click.self="ctnEdit=null">
      <div class="modal lg">
        <div class="modal-head">
          <span class="t"><ico name="box" :size="15"/> 编辑容器</span>
          <button class="btn ghost sm" @click="ctnEdit=null"><ico name="x" :size="14"/></button>
        </div>
        <div class="modal-body">
          <div class="field">
            <label>名称</label>
            <input class="input" v-model="ctnEdit.name" maxlength="20">
          </div>
          <div class="ld-sec">Agent 与工具</div>
          <div class="row2">
            <div class="field">
              <label>单次规定最多轮数</label>
              <input class="input" type="number" min="1" max="32" v-model.number="ctnEdit.ai.maxAgentStep">
            </div>
            <div class="field">
              <label>最大规定次数</label>
              <input class="input" type="number" min="0" max="20" v-model.number="ctnEdit.ai.maxAgentGrants">
            </div>
          </div>
          <div class="field">
            <div class="hint" style="margin-top:-4px">每次 open / grant 由伙伴自己填这次要几轮；单次上限看左边的轮数，这里限制一轮回复里最多能规定几次（用完就不能再加）。</div>
          </div>
          <div class="field">
            <label>工具调用超时（秒）</label>
            <input class="input" type="number" min="1" v-model.number="ctnEdit.ai.toolCallTimeout">
            <div class="hint">画图 / 修图类按不低于 300 秒执行，不受这里的 120 秒限制</div>
          </div>
          <div class="field">
            <label>工具下发深度（这个容器里）</label>
            <button type="button" class="input dd-btn" @click.stop="openDepth($event, 'ctn')">
              <span class="dd-t">{{ depthShort(ctnEdit.ai.toolsDepth) }}</span>
              <ico name="back" :size="11" class="dd-ar"/>
            </button>
            <div class="hint">同一套角色在别的容器里可以走别的深度：日常闲聊用 3 省 token，重活容器用 1 免掉来回点。</div>
          </div>
          <div class="field">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
              <input type="checkbox" v-model="ctnEdit.ai.groupIdentifier" style="accent-color:var(--primary);width:15px;height:15px">
              <span>群聊注入伙伴名字前缀</span>
            </label>
          </div>
          <div class="ld-sec">上下文管理</div>
          <div class="row2">
            <div class="field">
              <label>上下文策略</label>
              <select class="select" v-model="ctnEdit.ai.contextStrategy">
                <option value="truncate">截断旧对话</option>
                <option value="compress">LLM 摘要压缩</option>
              </select>
            </div>
            <div class="field">
              <label>模型上下文窗口兜底值</label>
              <input class="input" type="number" min="2000" step="1000" v-model.number="ctnEdit.ai.contextWindowFallback">
            </div>
          </div>
        <transition name="ctx-fold">
          <div v-if="ctnEdit.ai.contextStrategy === 'truncate'" class="row2">
            <div class="field">
              <label>截断前最多保留对话轮数（-1 不限）</label>
              <input class="input" type="number" min="-1" v-model.number="ctnEdit.ai.maxContextLength">
            </div>
            <div class="field">
              <label>轮次超限一次丢弃轮数</label>
              <input class="input" type="number" min="1" v-model.number="ctnEdit.ai.dequeueContextLength">
            </div>
          </div>
        </transition>
        <transition name="ctx-fold">
          <div v-if="ctnEdit.ai.contextStrategy === 'compress'">
            <div class="row2">
              <div class="field">
                <label>压缩模型</label>
                <button type="button" class="input dd-btn" @click.stop="openCmp($event, 'ctn')">
                  <span class="dd-t">{{ cmpLabel(ctnEdit.ai) }}</span>
                  <ico name="back" :size="11" class="dd-ar"/>
                </button>
              </div>
              <div class="field">
                <label>压缩方式</label>
                <select class="select" v-model="ctnEdit.ai.compressMode">
                  <option value="drop">抛弃 + 压缩（摘要计入，总量锁在 N+X）</option>
                  <option value="merge">只压缩（摘要外挂，总量 = N+X+Z）</option>
                </select>
              </div>
            </div>
            <div class="row2">
              <div class="field">
                <label>上下文窗口 N（tokens，0 = 自动）</label>
                <input class="input" type="number" min="0" step="1000" v-model.number="ctnEdit.ai.compressN" placeholder="0">
              </div>
              <div class="field">
                <label>允许溢出 X（tokens）</label>
                <input class="input" type="number" min="0" step="500" v-model.number="ctnEdit.ai.compressX" placeholder="8000">
              </div>
            </div>
            <div class="field">
              <label>压缩后保留最近多少轮（K）</label>
              <input class="input" type="number" min="1" max="200" v-model.number="ctnEdit.ai.compressKeepRounds" placeholder="12">
            </div>
          </div>
        </transition>
          <div class="ld-sec">本地能力（模型操作电脑）</div>
          <div class="field">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
              <input type="checkbox" v-model="ctnEdit.ai.localTools.enable" style="accent-color:var(--primary);width:15px;height:15px">
              <span>启用 shell / 文件工具（还需在伙伴编辑里单独授权，仅桌面版可用）</span>
            </label>
          </div>
          <div class="field">
            <label>AI 可读写的目录（每行一个；日志/备份目录别填）</label>
            <textarea class="textarea" rows="3" v-model="ctnEdit.ai.localTools.roots" placeholder="C:\Users\<你的用户名>\Desktop"></textarea>
          </div>
          <div class="ld-sec">插件（勾选在该容器内启用；详细配置在各自插件设置里）</div>
          <div v-for="d in ctnAllPlugins" :key="d.id" class="pp-row" @click="ctnPluginToggle(d.id)">
            <span class="pp-check" :class="{on: ctnPluginOn(d.id)}"><ico v-if="ctnPluginOn(d.id)" name="check" :size="11"/></span>
            <span class="pp-nm">{{ d.name }}</span>
          </div>
          <div v-if="!ctnAllPlugins.length" class="lp-none">还没有可用的插件</div>
        </div>
        <div class="modal-foot">
          <button class="btn" @click="ctnEdit=null">取消</button>
          <button class="btn primary" @click="ctnSaveEdit">保存</button>
        </div>
      </div>
    </div>

    <div class="grid" style="grid-template-columns:1fr 1fr; align-items:stretch">
      <!-- AI 功能 -->
      <div class="card">
        <div style="font-weight:700;margin-bottom:14px"><ico name="robot" :size="15"/> AI 功能</div>
        <div class="field">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
            <input type="checkbox" v-model="ai.enable" @change="save" style="accent-color:var(--primary);width:15px;height:15px">
            <span>启用 AI 聊天</span>
          </label>
        </div>
        <div class="field">
          <label>默认提供商</label>
          <select class="select" v-model="ai.defaultProviderId" @change="save">
            <option value="">跟随伙伴绑定</option>
            <option v-for="p in s.providers" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
        </div>
        <div class="field">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
            <input type="checkbox" v-model="ai.streamingResponse" @change="save" style="accent-color:var(--primary);width:15px;height:15px">
            <span>流式输出</span>
          </label>
        </div>
        <div class="field">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
            <input type="checkbox" v-model="ai.displayReasoningText" @change="save" style="accent-color:var(--primary);width:15px;height:15px">
            <span>显示思考链</span>
          </label>
        </div>
        <div class="field">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
            <input type="checkbox" v-model="ai.showToolUseStatus" @change="save" style="accent-color:var(--primary);width:15px;height:15px">
            <span>显示工具调用实时状态</span>
          </label>
          <div class="hint">只管「正在调用 xxx…」这种生成中的过程；已经发生的工具调用卡片始终显示（不想要就在卡片右上角 × 掉）。</div>
        </div>
        <div class="field">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
            <input type="checkbox" v-model="ai.showSuggestedQuestions" @change="save" style="accent-color:var(--primary);width:15px;height:15px">
            <span>显示引导回复</span>
          </label>
          <div class="hint" style="margin:4px 0 0">模型回复末尾的 suggested_questions（建议问题）会收成正文下方一枚折叠条，点击条目复制。关闭后连折叠条一起隐藏。</div>
        </div>
        <div class="field">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
            <input type="checkbox" v-model="ai.datetimeSystemPrompt" @change="save" style="accent-color:var(--primary);width:15px;height:15px">
            <span>注入当前时间</span>
          </label>
        </div>
        <div class="field" style="margin-bottom:0">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
            <input type="checkbox" v-model="ai.awareness" @change="toggleAware" style="accent-color:var(--primary);width:15px;height:15px">
            <span>在场感知</span>
          </label>
          <div class="hint" style="margin:4px 0 0">默认关闭。打开后角色知道「此刻」：几点、当前前台窗口标题、你离开多久、电量。只读这几项，不截屏、不保存、不上传第三方；关闭后连读取动作都不会发生。</div>
        </div>
      </div>

      <!-- Agent 与工具 -->
      <div class="card">
        <div style="font-weight:700;margin-bottom:14px"><ico name="bolt" :size="15"/> Agent 与工具</div>
        <div class="row2">
          <div class="field">
            <label>工具下发深度</label>
            <button type="button" class="input dd-btn" @click.stop="openDepth($event, 'ai')">
              <span class="dd-t">{{ depthShort(ai.toolsDepth) }}</span>
              <ico name="back" :size="11" class="dd-ar"/>
            </button>
            <div class="hint">
              1 次：每轮请求带全量工具定义（约两三千 token），模型想用什么直接调。<br>
              2 次：常驻只有一个入口，模型先看「归属」（插件/能力分组），点开哪组就把那一组工具一起下发——适合「一个插件干一件事」的用法。<br>
              3 次：收纳箱 → 归属 → 单个工具，一层层点开，一次只下一件，最省 token、但用工具要多一拍。<br>
              2/3 都随时可用常驻的 self_switch 切模型；深度可在「容器」里按角色单独覆盖。
            </div>
          </div>
          <div class="field">
            <label>单次规定最多轮数</label>
            <input class="input" type="number" min="1" max="32" v-model.number="ai.maxAgentStep" @change="save">
            <div class="hint">伙伴每次 open 工具时要在 rounds 里自己填这次要几轮，单次不能超过这里。</div>
          </div>
          <div class="field">
            <label>最大规定次数</label>
            <input class="input" type="number" min="0" max="20" v-model.number="ai.maxAgentGrants" @change="save">
            <div class="hint">一轮回复里最多能追加几次轮数额度（open 定的轮数用完后再 grant），用完就不能继续调用工具。</div>
          </div>
          <div class="field">
            <label>工具调用超时（秒）</label>
            <input class="input" type="number" min="1" v-model.number="ai.toolCallTimeout" @change="save">
            <div class="hint">单个工具卡住超过这个时间就先给模型一条「超时」提示，不拖死整轮回复；若它后来还是成功返回了（常见于出图），结果会自动补回消息里。画图 / 修图类按不低于 300 秒算——高分大图本身就要几分钟，用 120 秒会把正在出的图误杀。</div>
          </div>
        </div>

        <div style="font-weight:700;margin:18px 0 14px"><ico name="users" :size="15"/> 群聊行为</div>
        <div class="field">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
            <input type="checkbox" v-model="ai.groupIdentifier" @change="save" style="accent-color:var(--primary);width:15px;height:15px">
            <span>群聊注入伙伴名字前缀</span>
          </label>
        </div>
        <div class="field" style="margin-bottom:0">
          <label>群聊每轮最多回复数</label>
          <input class="input" type="number" min="1" max="10" v-model.number="s.settings.groupMaxReplies" @change="save">
        </div>
      </div>

      <!-- 上下文管理 -->
      <div class="card" style="grid-column:1/-1">
        <div style="font-weight:700;margin-bottom:14px"><ico name="brain" :size="15"/> 上下文管理</div>
        <div class="row2">
          <div class="field">
            <label>上下文策略</label>
            <select class="select" v-model="ai.contextStrategy" @change="save">
              <option value="truncate">截断旧对话</option>
              <option value="compress">LLM 摘要压缩</option>
            </select>
          </div>
          <div class="field">
            <label>模型上下文窗口兜底值</label>
            <input class="input" type="number" min="2000" step="1000" v-model.number="ai.contextWindowFallback" @change="save">
          </div>
        </div>
        <transition name="ctx-fold">
          <div v-if="ai.contextStrategy === 'truncate'" class="row2">
            <div class="field">
              <label>截断前最多保留对话轮数（-1 不限）</label>
              <input class="input" type="number" min="-1" v-model.number="ai.maxContextLength" @change="save">
            </div>
            <div class="field">
              <label>轮次超限一次丢弃轮数</label>
              <input class="input" type="number" min="1" v-model.number="ai.dequeueContextLength" @change="save">
            </div>
          </div>
        </transition>
        <transition name="ctx-fold">
          <div v-if="ai.contextStrategy === 'compress'">
            <div class="row2">
              <div class="field">
                <label>压缩模型</label>
                <button type="button" class="input dd-btn" @click.stop="openCmp($event, 'ai')">
                  <span class="dd-t">{{ cmpLabel(ai) }}</span>
                  <ico name="back" :size="11" class="dd-ar"/>
                </button>
              </div>
              <div class="field">
                <label>压缩方式</label>
                <select class="select" v-model="ai.compressMode" @change="save">
                  <option value="drop">抛弃 + 压缩（摘要计入，总量锁在 N+X）</option>
                  <option value="merge">只压缩（摘要外挂，总量 = N+X+Z）</option>
                </select>
              </div>
            </div>
            <div class="row2">
              <div class="field">
                <label>上下文窗口 N（tokens，0 = 自动）</label>
                <input class="input" type="number" min="0" step="1000" v-model.number="ai.compressN" placeholder="0" @change="save">
                <div class="hint">原文超过 N+X 就压一次；压完保留最近 K 轮。0 = 按「模型窗口 − 输出预留 − 系统提示」自动算</div>
              </div>
              <div class="field">
                <label>允许溢出 X（tokens）</label>
                <input class="input" type="number" min="0" step="500" v-model.number="ai.compressX" placeholder="8000" @change="save">
                <div class="hint">压到 N 之后，再攒够 X 才压下一次；X 越大压得越少（最低按 2000 计）</div>
              </div>
            </div>
            <div class="field">
              <label>压缩后保留最近多少轮（K）</label>
              <input class="input" type="number" min="1" max="200" v-model.number="ai.compressKeepRounds" placeholder="12" @change="save">
              <div class="hint">最近 K 轮始终保持原文、不进摘要；K 轮本身已经超过 N+X 时会继续多压，保证请求不爆窗口</div>
            </div>
            <div class="field" style="margin-bottom:0">
              <label>上下文压缩提示词</label>
              <textarea class="textarea" rows="3" v-model="ai.compressPrompt" @change="save"
                        placeholder="留空使用内置默认：把对话历史压缩成一段摘要，保留关键事实、约定、情感进展与未完成话题"></textarea>
            </div>
          </div>
        </transition>
      </div>

      <!-- 调用超时 -->
      <div class="card" style="grid-column:1/-1">
        <div style="font-weight:700;margin-bottom:6px"><ico name="clock" :size="15"/> 调用超时</div>
        <div class="hint" style="margin-bottom:12px">优先级：模型簇/模型条目里填了「调用超时」就用它（首字与间隔都按该值）；只有都没填时，才用下面这两个兜底值。</div>
        <div class="row2">
          <div class="field">
            <label>首字等待超时（秒）</label>
            <input class="input" type="number" min="5" max="600" v-model.number="ai.firstByteTimeout" @change="save">
            <div class="hint">从用户发出问题开始计时，模型迟迟不输出第一个字符就终止</div>
          </div>
          <div class="field">
            <label>字符间隔超时（秒）</label>
            <input class="input" type="number" min="5" max="600" v-model.number="ai.streamIdleTimeout" @change="save">
            <div class="hint">首字到达后才启用；每出现一个新字符就重置，长时间没有新字符才终止</div>
          </div>
        </div>
      </div>

      <!-- 消息模板 -->
      <div class="card">
        <div style="font-weight:700;margin-bottom:14px"><ico name="pen" :size="15"/> 消息模板</div>
        <div class="field">
          <label>用户提示词模板</label>
          <input class="input mono" v-model="ai.promptPrefix" @change="save" :placeholder="ph">
          <div class="hint">用 {{ ph }} 占位用户输入；留空或仅占位符时不加工</div>
        </div>
        <div class="field" style="margin-bottom:0">
          <label>回复前缀</label>
          <input class="input" v-model="ai.replyPrefix" @change="save" placeholder="显示在每条 AI 回复前，如【小助手】">
        </div>
      </div>

      <!-- 分段回复 -->
      <div class="card">
        <div style="font-weight:700;margin-bottom:14px"><ico name="chat" :size="15"/> 分段回复</div>
        <div class="field">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
            <input type="checkbox" v-model="ai.segmentedReply.enable" @change="save" style="accent-color:var(--primary);width:15px;height:15px">
            <span>启用分段回复</span>
          </label>
        </div>
        <div class="field">
          <label>分隔正则</label>
          <input class="input mono" v-model="ai.segmentedReply.regex" @change="save">
        </div>
        <div class="field" style="margin-bottom:0">
          <label>字数上限（超过则不拆分）</label>
          <input class="input" type="number" min="1" v-model.number="ai.segmentedReply.wordsCountThreshold" @change="save">
        </div>
      </div>

      <!-- 内容安全 -->
      <div class="card">
        <div style="font-weight:700;margin-bottom:14px"><ico name="alert" :size="15"/> 内容安全</div>
        <div class="field">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
            <input type="checkbox" v-model="ai.safety.enable" @change="save" style="accent-color:var(--primary);width:15px;height:15px">
            <span>启用内容安全过滤</span>
          </label>
        </div>
        <div class="field">
          <label>违禁关键词（每行一个，支持正则）</label>
          <textarea class="textarea" rows="3" v-model="ai.safety.keywords" @change="save" placeholder="每行一个关键词或正则"></textarea>
        </div>
        <div class="field" style="margin-bottom:0">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
            <input type="checkbox" v-model="ai.safety.alsoUseInResponse" @change="save" style="accent-color:var(--primary);width:15px;height:15px">
            <span>同时检查 AI 回复</span>
          </label>
        </div>
      </div>
    </div>

    <!-- 本地能力 -->
    <div class="card" style="margin-top:14px">
      <div style="font-weight:700;margin-bottom:6px"><ico name="puzzle" :size="15"/> 本地能力（模型操作电脑）</div>
      <div class="field">
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
          <input type="checkbox" v-model="ai.localTools.enable" @change="save" style="accent-color:var(--primary);width:15px;height:15px">
          <span>全局启用 shell / 文件工具（还需在伙伴编辑里单独授权，仅桌面版可用）</span>
        </label>
      </div>
      <div class="field">
        <label>AI 可读写的目录（每行一个；含其下所有子目录）</label>
        <textarea class="textarea" rows="3" v-model="ai.localTools.roots" @change="saveLocalRoots" placeholder="C:\Users\<你的用户名>\Desktop"></textarea>
        <div class="hint">只填想让 AI 碰的目录（如桌面、某个作品文件夹、专门的信箱目录）。<b>日志目录和备份目录不要填进来</b>——bootlog、…\boot、…\daily 由程序自己维护，保存时会自动剔除。</div>
      </div>
      <div class="hint">shell 命中危险命令黑名单（删除/格式化/注册表/进程等）会被服务端直接拒绝；shell 与写入在每会话首次使用时弹确认；全部执行记录到 local-audit.log</div>
    </div>

    <!-- 插件管理（puzzle 目录，仅启用开关）；祂居插件由下方专用卡片渲染，这里不再重复列一遍 -->
    <plugin-admin no-shrine/>

    <!-- 祂居（Aegeansea）插件：与插件管理并排放在页面底部 -->
    <div class="card" style="margin-top:14px;margin-bottom:14px">
      <div class="lp-head2">
        <b><ico name="home" :size="15"/> 祂居插件</b>
        <span class="lp-dir mono">C:\ChromeHeart\Aegeansea</span>
        <span class="hint" style="margin-left:auto">关掉后记录入口隐藏，Clockwork 也不再触发</span>
      </div>
      <div v-for="(d, i) in shrinePlugins" :key="d.id" class="ae-row" :style="{ '--h': aeHue(i) }">
        <i class="ae-bits" aria-hidden="true">
          <b v-for="(b, k) in aeDots(d.id)" :key="k"
             :style="{ left: b.x + '%', top: b.y + '%', width: b.r + 'px', height: b.r + 'px', opacity: b.a }"></b>
        </i>
        <div style="flex:1;min-width:0">
          <div class="ae-name">
            <span class="ae-cap">{{ d.name }}</span>
            <span class="lp-tag" v-if="d.version">v{{ d.version }}</span>
          </div>
          <div class="hint" style="margin:3px 0 0">{{ d.desc }}</div>
        </div>
        <span class="sw" :class="{on: aeEnabled(d.id)}" @click="aeToggle(d)" :title="aeEnabled(d.id) ? '停用' : '启用'"></span>
      </div>
      <div v-if="!shrinePlugins.length" class="hint">还没有祂居插件</div>
    </div>

    <!-- 自绘下拉弹窗：贴着按钮弹，放不下就往上；点空白处收起 -->
    <Teleport to="body">
      <div v-if="dd" class="dd-mask" @click="dd = null" @contextmenu.prevent="dd = null"></div>
      <div v-if="dd" class="dd-pop" :style="{ left: dd.x + 'px', top: dd.y + 'px', width: dd.w + 'px' }">
        <button v-for="o in dd.items" :key="o.v" type="button" class="dd-i" :class="{ on: o.v === dd.cur }"
                @click.stop="pickDepth(o.v)">
          <div class="dd-i-t">{{ o.t }}<span v-if="o.v === dd.cur" class="dd-ck">✓</span></div>
          <div class="dd-i-d">{{ o.d }}</div>
        </button>
      </div>
    </Teleport>

    <!-- 压缩模型：提供商 → 具体模型（弹窗套弹窗，和上面的 dd-pop 同一套渲染） -->
    <Teleport to="body">
      <div v-if="cmp" class="dd-mask" @click="cmp = null" @contextmenu.prevent="cmp = null"></div>
      <div v-if="cmp" class="dd-pop" :style="{ left: cmp.x + 'px', top: cmp.y + 'px', width: cmp.w + 'px' }">
        <div class="dd-i-t" style="padding:4px 10px 6px;color:var(--text-3)">压缩模型 · 选择提供商</div>
        <button type="button" class="dd-i" :class="{ on: !cmp.provId }" @click.stop="cmpPickProv('')">
          <div class="dd-i-t">跟随当前对话模型<span v-if="!cmp.provId" class="dd-ck">✓</span></div>
          <div class="dd-i-d">不单独指定，用这条对话自己的模型来压缩</div>
        </button>
        <button v-for="p in cmpProvs()" :key="p.id" type="button" class="dd-i"
                :class="{ on: p.id === cmp.provId }" @click.stop="cmpPickProv(p.id)">
          <div class="dd-i-t">{{ p.name }}<span v-if="p.id === cmp.provId" class="dd-ck">✓</span></div>
          <div class="dd-i-d">{{ (p.models || []).filter(m => m && m.enable !== false).length }} 个可用模型</div>
        </button>
      </div>
      <div v-if="cmp && cmp.level === 2" class="dd-pop"
           :style="{ left: cmp.x2 + 'px', top: cmp.y + 'px', width: cmp.w2 + 'px', zIndex: 962 }">
        <div class="dd-i-t" style="padding:4px 10px 6px;color:var(--text-3)">{{ cmpProvName(cmp.provId) }} · 选择具体模型</div>
        <button type="button" class="dd-i" :class="{ on: !cmpModel }" @click.stop="cmpPickModel('')">
          <div class="dd-i-t">用该提供商的默认模型<span v-if="!cmpModel" class="dd-ck">✓</span></div>
        </button>
        <button v-for="m in cmpModels()" :key="m.id" type="button" class="dd-i"
                :class="{ on: m.id === cmpModel }" @click.stop="cmpPickModel(m.id)">
          <div class="dd-i-t">{{ m.id }}<span v-if="m.id === cmpModel" class="dd-ck">✓</span></div>
        </button>
      </div>
    </Teleport>
  </div>
  `,
};
