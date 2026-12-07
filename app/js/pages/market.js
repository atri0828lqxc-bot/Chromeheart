/* ===== 插件板页：插件管理（启用开关 / 自定义插件 / MCP）+ 函数编辑（展示与层级） ===== */
window.Pages = window.Pages || {};
Pages.Market = {
  data() {
    return {
      tab: 'manage',
      urlInput: '',
      mName: '', mCmd: '', mArgs: '', mBusy: '',
      toolCtn: '',      // 函数展示：当前预览的容器（''=全部）
      toolRev: 0,       // 函数开关 / 层级变更后强制重算
      funcTab: 'show',  // 内页：show = 函数展示 / edit = 函数编辑（互斥，不同窗）
      fxZoom: 1,        // 图谱放大倍数（只放大右侧图谱，左栏不动）
    };
  },
  computed: {
    s() { return this.store; },
    /* 函数表：插件注册的 tools 按「函数」逐行铺开，选容器后只留该容器启用的插件 */
    toolRows() {
      void this.toolRev;
      const ctn = this.toolCtn ? CTN.get(this.toolCtn) : null;
      const out = [];
      const seen = new Set();
      const add = (p, d) => {
        if (!p || !d || seen.has(p.id)) return;
        seen.add(p.id);
        if (ctn && ctn.pluginOn && ctn.pluginOn[p.id] === false) return;
        const col = CH.colorOf(p.id);
        const kind = p.kind === 'shrine' ? '祂居' : (p.builtin ? '内置' : '插件');
        for (const t of (d.tools || [])) {
          const layer = CH.toolLayer(p.id, t.name);
          out.push({
            pid: p.id, pname: p.name || p.id, kind,
            name: t.name, desc: t.desc || t.description || '',
            layer: layer, off: layer === 'none', live: CH.isEnabled(p.id),
            bg: col.background, fg: col.color, accent: col.accent,
          });
        }
      };
      for (const p of (this.s.plugins || [])) add(p, CH.defOf(p.id));
      for (const d of (CH.defs || [])) {
        if (!(this.s.plugins || []).some(p => p.id === d.id)) add({ id: d.id, name: d.name, desc: d.desc, builtin: true, kind: 'shrine' }, d);
      }
      return out;
    },
    /* 函数编辑：按当前容器（或全局）的工具下发深度决定看几层 */
    curDepth() {
      const c = this.toolCtn ? CTN.get(this.toolCtn) : null;
      const d = c && c.ai && c.ai.toolsDepth != null
        ? c.ai.toolsDepth
        : (this.s.settings.ai && this.s.settings.ai.toolsDepth);
      return Number(d) || 1;
    },
    toolCtnName() {
      const c = this.toolCtn ? CTN.get(this.toolCtn) : null;
      return c ? c.name : '全局设置';
    },
    /* 添加函数：按来源工具聚合（带插件原色），工具名片用 */
    toolNames() {
      const m = new Map();
      for (const r of this.toolRows) {
        if (!m.has(r.pname)) m.set(r.pname, { name: r.pname, n: 0, bg: r.bg, fg: r.fg, accent: r.accent });
        m.get(r.pname).n++;
      }
      return [...m.values()];
    },
    /* 函数列表：未加入的置顶，已加入的排在后面 */
    fnPickRows() {
      return this.toolRows.slice().sort((a, b) => {
        const ao = a.layer === 'none' ? 0 : 1;
        const bo = b.layer === 'none' ? 0 : 1;
        if (ao !== bo) return ao - bo;
        return (a.pname + ' ' + a.name).localeCompare(b.pname + ' ' + b.name);
      });
    },
    /* 树状图：只显示已加入的工具，及该工具下已加入的函数 */
    treeRows() {
      return this.toolNames
        .filter(t => this.isToolOn(t.name))
        .map(t => ({
          name: t.name, bg: t.bg, fg: t.fg, accent: t.accent,
          fns: this.toolRows.filter(r => r.pname === t.name && r.layer !== 'none'),
        }));
    },
    /* 一段式：按工具分组，函数胶囊后面用大括号标归属 */
    flatGroups() {
      return this.toolNames
        .map(t => ({ name: t.name, fns: this.toolRows.filter(r => r.pname === t.name && r.layer !== 'none') }))
        .filter(g => g.fns.length);
    },
    depthHint() {
      const d = this.curDepth;
      if (d <= 1) return '一段：open 之后函数全部平铺';
      if (d === 2) return '两段：open 归属后整组下发，第二层是归属';
      return '三段：open → 工具名 → 函数，第二层是工具名';
    },
  },
  methods: {
    pluginCardStyle(p) { return { '--plugin-accent': Util.pluginColor(p).accent }; },
    /* ---- 下载插件到 puzzle 目录 ---- */
    async installUrl() {
      const u = (this.urlInput || '').trim();
      if (!u) return;
      const r = await CH.install(u);
      if (r.ok) { this.urlInput = ''; this.$toast('安装成功，正在重新扫描'); await CH.scan(); }
      else this.$toast('安装失败：' + (r.error || '未知错误'), 'err');
    },
    /* ---- MCP 服务器（保存后作为自定义插件） ---- */
    mcpRunning(id) { return this.s.mcpRunning.includes(id); },
    mcpToolsN(id) { return (this.s.mcpTools[id] || []).length; },
    async mcpAdd() {
      if (!this.mName.trim() || !this.mCmd.trim()) { this.$toast('请填写名称与命令'); return; }
      const srv = { id: Util.uid().replace(/[^a-zA-Z0-9]/g, '').slice(0, 8), name: this.mName.trim(), command: this.mCmd.trim(), args: this.mArgs.trim(), enable: true };
      this.s.settings.mcpServers = this.s.settings.mcpServers || [];
      this.s.settings.mcpServers.push(srv);
      this.s.saveSettings();
      this.mName = this.mCmd = this.mArgs = '';
      this.mcpStart(srv);
    },
    async mcpStart(srv) {
      this.mBusy = srv.id;
      try {
        const j = await MCP.start(srv);
        if (j.ok) this.$toast(`「${srv.name}」已启动，${this.mcpToolsN(srv.id)} 个工具`);
        else this.$toast('启动失败：' + (j.error || ''), 'err');
      } catch (e) { this.$toast('启动失败：' + e.message + '（需桌面版）', 'err'); }
      finally { this.mBusy = ''; }
    },
    async mcpStop(srv) { await MCP.stop(srv.id); this.$toast(`「${srv.name}」已停止`); },
    async mcpDel(srv) {
      if (!(await this.$confirm(`删除自定义插件「${srv.name}」？`))) return;
      if (this.mcpRunning(srv.id)) await MCP.stop(srv.id);
      this.s.settings.mcpServers = (this.s.settings.mcpServers || []).filter(x => x.id !== srv.id);
      this.s.saveSettings();
    },
    mcpToggle(srv) {
      srv.enable = srv.enable === false;
      this.s.saveSettings();
      if (srv.enable && !this.mcpRunning(srv.id)) this.mcpStart(srv);
      if (!srv.enable && this.mcpRunning(srv.id)) this.mcpStop(srv);
    },
    /* ---- 函数展示：单个函数开关 ---- */
    toggleTool(r) {
      if (!r.live) { this.$toast('插件本身已停用，先在插件列表里打开它'); return; }
      CH.setToolOff(r.pid, r.name, !r.off);
      this.s.saveSettings();
      this.toolRev++;
      this.$toast((r.off ? '已启用 ' : '已关闭 ') + r.name);
    },
    /* ---- 函数编辑：树状图（起点 → 工具 → 函数） ---- */
    permText(r) { return r.layer === 'none' ? '已关' : (r.layer === 'group' ? '组层' : '工具层'); },
    isFnOn(r) { return r.layer !== 'none'; },
    isToolOn(name) { return this.toolRows.some(r => r.pname === name && r.layer !== 'none'); },
    /* 工具名片：整组加入 / 移出 */
    toggleToolSet(name) {
      const on = this.isToolOn(name);
      for (const r of this.toolRows.filter(x => x.pname === name)) {
        CH.setToolLayer(r.pid, r.name, on ? 'none' : 'tool');
      }
      this.s.saveSettings();
      this.toolRev++;
      this.$toast((on ? '已移出工具 ' : '已加入工具 ') + name);
    },
    toggleFn(r) {
      const on = r.layer !== 'none';
      CH.setToolLayer(r.pid, r.name, on ? 'none' : 'tool');
      this.s.saveSettings();
      this.toolRev++;
    },
    /* 放大 / 还原图谱（左栏尺寸不变） */
    toggleFxZoom() {
      this.fxZoom = this.fxZoom > 1 ? 1 : 1.4;
    },
    /* 树状图连线：open 右侧平滑曲线连到每个工具节点 */
    drawTree() {
      if (!this.$el) return;
      this.$el.querySelectorAll('.fx-tree').forEach(wrap => {
        const svg = wrap.querySelector('.fx-lines');
        const start = wrap.querySelector('.fx-start');
        if (!svg || !start || !wrap.clientWidth) return;
        const base = wrap.getBoundingClientRect();
        const W = wrap.clientWidth, H = wrap.clientHeight;
        svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
        svg.setAttribute('width', W);
        svg.setAttribute('height', H);
        /* 图谱被 zoom 放大时，getBoundingClientRect 是放大后的尺寸，换算回 svg 的布局坐标 */
        const z = wrap.clientWidth ? (base.width / wrap.clientWidth) : 1;
        const rel = (el) => {
          const r = el.getBoundingClientRect();
          return { x: (r.left - base.left) / z, y: (r.top - base.top) / z, w: r.width / z, h: r.height / z };
        };
        const sr = rel(start);
        const sx = sr.x + sr.w, sy = sr.y + sr.h / 2;
        const curve = (x1, y1, x2, y2) => {
          const mx = (x1 + x2) / 2;
          return 'M ' + x1 + ' ' + y1 + ' C ' + mx + ' ' + y1 + ', ' + mx + ' ' + y2 + ', ' + x2 + ' ' + y2 + ' ';
        };
        let d = '';
        wrap.querySelectorAll('.fx-pill, .fx-branch').forEach(el => {
          const r = rel(el);
          d += curve(sx, sy, r.x, r.y + r.h / 2);
        });
        /* 三段式：open → 工具名，工具名 → 各自函数名 */
        wrap.querySelectorAll('.fx-tool-col').forEach(col => {
          const tool = col.querySelector('.fx-tool');
          if (!tool) return;
          const tr = rel(tool);
          const tx = tr.x + tr.w, ty = tr.y + tr.h / 2;
          d += curve(sx, sy, tr.x, ty);
          col.querySelectorAll('.fx-leaf').forEach(lf => {
            const lr = rel(lf);
            d += curve(tx, ty, lr.x, lr.y + lr.h / 2);
          });
        });
        svg.innerHTML = '<path d="' + d + '" fill="none" stroke="rgba(140,162,196,.6)" stroke-width="1.4" stroke-linecap="round"/>';
      });
    },
    /* 从配置中心跳来的，回到来源页 */
    goBack() {
      const p = this.s.toolCtnFrom || 'settings';
      this.s.page = p;
      this.s.toolCtnFrom = '';
    },
  },
  watch: {
    /* 容器页「工具」跳过来：切到函数编辑并选中该容器（页面可能是新挂载的，要立即执行） */
    's.toolCtnPreview': {
      immediate: true,
      handler(v) {
        if (!v) return;
        this.tab = 'func';
        this.funcTab = 'edit';
        this.toolCtn = v;
        this.s.toolCtnPreview = '';
        this.$nextTick(() => { if (this.$el) this.$el.scrollTop = 0; });
      },
    },
  },
  mounted() {
    this._fxOnResize = () => this.drawTree();
    window.addEventListener('resize', this._fxOnResize);
    this.$nextTick(() => this.drawTree());
  },
  updated() { this.$nextTick(() => this.drawTree()); },
  beforeUnmount() { window.removeEventListener('resize', this._fxOnResize); },
  template: `
  <div class="page">
    <div class="page-head">
      <div>
        <div class="page-title">插件板</div>
        <div class="page-sub">本机已安装 {{ s.plugins.length }} 个插件 · 函数可拖到不同层级</div>
      </div>
    </div>

    <div class="mode-tabs">
      <button class="btn" :class="{on: tab==='manage'}" @click="tab='manage'"><ico name="sliders" :size="14"/> 插件管理</button>
      <button class="btn" :class="{on: tab==='func'}" @click="tab='func'"><ico name="puzzle" :size="14"/> 函数编辑</button>
    </div>

    <template v-if="tab==='manage'">
      <plugin-admin :allow-settings="true" :allow-drag="true"/>

      <div class="hint" style="margin:-4px 0 14px">
        <b>把 .js 插件文件拖到上面那张卡片里</b>就能装；卡片右侧那根竖条上拖 = 重新加载，下拖 = 卸载。
      </div>

      <!-- 自定义插件：URL 下载 + MCP 服务器 -->
      <div class="card" style="margin-bottom:14px">
        <div style="font-weight:700;margin-bottom:6px"><ico name="plug" :size="15"/> 自定义插件（MCP）</div>
        <div class="hint" style="margin-bottom:10px">桌面版 exe 以子进程启动 stdio 型 MCP 服务器，保存后作为自定义插件，其工具以「mcp__服务器__工具」注入模型</div>
        <div v-for="srv in s.settings.mcpServers || []" :key="srv.id" class="lp-row">
          <div class="lp-info">
            <div class="lp-nm">{{ srv.name }} <span class="lp-tag mono">{{ srv.command }} {{ srv.args }}</span></div>
            <div class="lp-desc" :style="{color: mcpRunning(srv.id) ? 'var(--primary-2)' : ''}">{{ mcpRunning(srv.id) ? '● 运行中 · ' + mcpToolsN(srv.id) + ' 个工具' : '○ 未运行' }}</div>
          </div>
          <span class="sw" :class="{on: srv.enable !== false}" @click.stop="mcpToggle(srv)" title="启用后开机自动拉起"></span>
          <button class="btn sm" v-if="!mcpRunning(srv.id)" @click.stop="mcpStart(srv)" :disabled="mBusy===srv.id">{{ mBusy===srv.id ? '启动中…' : '启动' }}</button>
          <button class="btn sm ghost" v-else @click.stop="mcpStop(srv)">停止</button>
          <button class="btn sm ghost danger" @click.stop="mcpDel(srv)"><ico name="trash" :size="13"/></button>
        </div>
        <div v-if="!(s.settings.mcpServers || []).length" class="lp-none">还没有自定义插件 — 在下方添加</div>
        <div class="lp-install" style="margin-top:10px">
          <input class="input" v-model="mName" placeholder="名称" style="width:110px;flex:none">
          <input class="input mono" v-model="mCmd" placeholder="命令，如 npx" style="flex:1;min-width:0">
          <input class="input mono" v-model="mArgs" placeholder="参数，如 -y @modelcontextprotocol/server-filesystem D:/notes" style="flex:2;min-width:0">
          <button class="btn sm primary" style="flex-shrink:0" @click="mcpAdd"><ico name="plus" :size="13"/> 添加并启动</button>
        </div>
        <div class="lp-install" style="margin-top:8px">
          <input class="input mono" style="flex:1;min-width:0" v-model="urlInput" placeholder="粘贴插件 .js 的 URL，一键下载到 puzzle 目录" @keyup.enter="installUrl">
          <button class="btn sm" style="flex-shrink:0" @click="installUrl"><ico name="download" :size="13"/> 下载</button>
        </div>
      </div>
    </template>

    <template v-else>
      <!-- 工具条：内页切换 + 容器选择 + 返回配置中心 -->
      <div class="fx-bar">
        <div class="mode-tabs" style="margin:0">
          <button class="btn" :class="{on: funcTab==='show'}" @click="funcTab='show'"><ico name="eye" :size="14"/> 函数展示</button>
          <button class="btn" :class="{on: funcTab==='edit'}" @click="funcTab='edit'"><ico name="sliders" :size="14"/> 函数编辑</button>
        </div>
        <div class="fx-bar-right">
          <span class="fx-bar-lb">容器</span>
          <select class="select" v-model="toolCtn" style="width:auto;min-width:170px">
            <option value="">全局设置（{{ curDepth }} 段）</option>
            <option v-for="c in (s.settings.containers || [])" :key="c.id" :value="c.id">{{ c.name }}</option>
          </select>
          <button v-if="s.toolCtnFrom" class="btn sm" @click="goBack">← 返回配置中心</button>
        </div>
      </div>

      <!-- 页一：管理展示 + 开关 -->
      <div v-if="funcTab==='show'" class="card tf-card">
        <div class="tf-head">
          <div class="tf-title"><ico name="eye" :size="15"/> 函数展示</div>
          <span class="tf-badge">{{ toolCtnName }}</span>
          <span class="tf-badge">{{ curDepth }} 段</span>
          <span class="tf-note">{{ toolRows.length }} 个函数 · 关掉的函数不会下发给模型</span>
        </div>
        <div class="tf-table">
          <div class="tf-tr tf-th">
            <span>启用</span><span>函数工具</span><span>功能描述</span><span>来源</span><span>来源名称</span><span>权限</span>
          </div>
          <div v-for="r in toolRows" :key="r.pid + '/' + r.name" class="tf-tr" :class="{off: r.off, dead: !r.live}" :style="{'--accent': r.accent}">
            <span class="tf-sw"><span class="sw" :class="{on: r.live && !r.off}" @click="toggleTool(r)"></span></span>
            <span class="tf-fn mono">{{ r.name }}</span>
            <span class="tf-desc" :title="r.desc">{{ r.desc || '—' }}</span>
            <span><span class="tf-badge">{{ r.kind }}</span></span>
            <span class="tf-src" :style="{background: r.bg, color: r.fg}">{{ r.pname }}</span>
            <span class="tf-perm">{{ permText(r) }}</span>
          </div>
          <div v-if="!toolRows.length" class="lp-none">这个容器里没有已启用的插件工具</div>
        </div>
      </div>

      <!-- 页二：左添加区（工具名片 + 函数列表）+ 右树状图 -->
      <div v-else class="card fx-card">
        <div class="tf-head">
          <div class="tf-title"><ico name="sliders" :size="15"/> 函数编辑</div>
          <span class="tf-badge">{{ toolCtnName }}</span>
          <span class="tf-badge">{{ curDepth }} 段</span>
          <span class="tf-note">{{ depthHint }}</span>
        </div>
        <div class="fx-edit">
          <div class="fx-add">
            <div class="fx-add-sec">
              <div class="fx-add-title">工具 <span>点名片加入 / 移出</span></div>
              <button v-for="t in toolNames" :key="t.name" class="fx-toolcard" :class="{on: isToolOn(t.name)}" :style="{'--dot': t.accent}" @click="toggleToolSet(t.name)">
                <i class="fx-dot"></i>
                <span class="fx-toolcard-nm">{{ t.name }}</span>
                <em>{{ t.n }}</em>
              </button>
            </div>
            <div class="fx-add-sec fx-add-fns">
              <div class="fx-add-title">函数 <span>{{ fnPickRows.length }}</span></div>
              <div class="fx-pool">
                <button v-for="r in fnPickRows" :key="r.pid + '/' + r.name" class="fx-fn" :class="{on: isFnOn(r)}" :style="{background: r.bg, color: r.fg}" @click="toggleFn(r)">
                  <i class="fx-dot"></i>
                  <span class="fx-nm">{{ r.name }}</span>
                  <span class="fx-src" :style="{background: r.bg, color: r.fg}">{{ r.pname }}</span>
                </button>
                <div v-if="!fnPickRows.length" class="lp-none">没有函数</div>
              </div>
            </div>
          </div>

          <div class="fx-graph">
            <div class="fx-graph-bar">
              <button class="fx-zoom-btn" :title="fxZoom > 1 ? '恢复原始大小' : '放大图谱（左栏不变）'" @click="toggleFxZoom">{{ fxZoom > 1 ? '还原' : '放大' }}</button>
            </div>
            <div class="fx-graph-canvas" :style="{ zoom: String(fxZoom) }">
          <div v-if="curDepth <= 1" class="fx-tree fx-one">
            <svg class="fx-lines"></svg>
            <div class="fx-start">open</div>
            <div class="fx-one-list">
              <div v-for="g in flatGroups" :key="g.name" class="fx-one-group">
                <div class="fx-one-fns">
                  <button v-for="r in g.fns" :key="r.pid + '/' + r.name" class="fx-pill" :style="{background: r.bg, color: r.fg, borderColor: r.accent}" :title="'点击移出 ' + r.name" @click="toggleFn(r)">{{ r.name }}</button>
                </div>
                <div class="fx-one-owner">
                  <svg class="fx-brace" viewBox="0 0 10 100" preserveAspectRatio="none" aria-hidden="true"><path d="M1 1 C6 1 6 44 9 50 C6 56 6 99 1 99" fill="none" stroke="#9fb0c8" stroke-width="1.6" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>
                  <span class="fx-owner-nm">{{ g.name }}</span>
                </div>
              </div>
              <div v-if="!flatGroups.length" class="fx-empty">左边点工具加入</div>
            </div>
          </div>
          <div v-else-if="curDepth === 2" class="fx-tree">
            <svg class="fx-lines"></svg>
            <div class="fx-start">open</div>
            <div class="fx-branches">
              <div v-for="t in treeRows" :key="t.name" class="fx-branch" :style="{borderColor: t.accent}">
                <button class="fx-tool" :style="{'--accent': t.accent}" :title="'点击移出 ' + t.name" @click="toggleToolSet(t.name)">
                  <b>{{ t.name }}</b>
                  <span class="fx-tool-kind">归属</span>
                  <em>{{ t.fns.length }}</em>
                </button>
                <div class="fx-fns">
                  <button v-for="r in t.fns" :key="r.pid + '/' + r.name" class="fx-leaf" :style="{background: r.bg, color: r.fg, '--accent': r.accent}" :title="'点击移出 ' + r.name" @click="toggleFn(r)">{{ r.name }}</button>
                </div>
              </div>
              <div v-if="!treeRows.length" class="fx-empty">左边点一个工具，树会出现在这里</div>
            </div>
          </div>
          <!-- 三段式：open →(线)→ 工具名 →(线)→ 函数名 -->
          <div v-else class="fx-tree fx-three">
            <svg class="fx-lines"></svg>
            <div class="fx-start">open</div>
            <div class="fx-tool-cols">
              <div v-for="t in treeRows" :key="t.name" class="fx-tool-col">
                <button class="fx-tool" :style="{'--accent': t.accent}" :title="'点击移出 ' + t.name" @click="toggleToolSet(t.name)">
                  <b>{{ t.name }}</b>
                  <em>{{ t.fns.length }}</em>
                </button>
                <div class="fx-leaves">
                  <button v-for="r in t.fns" :key="r.pid + '/' + r.name" class="fx-leaf" :style="{background: r.bg, color: r.fg, '--accent': r.accent}" :title="'点击移出 ' + r.name" @click="toggleFn(r)">{{ r.name }}</button>
                </div>
              </div>
              <div v-if="!treeRows.length" class="fx-empty">左边点一个工具，树会出现在这里</div>
            </div>
          </div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>`,
};
