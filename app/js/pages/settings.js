/* ===== 设置页 ===== */
window.Pages = window.Pages || {};
Pages.Settings = {
  data() {
    return {
      importing: false,
      resetting: false,
      fontOver: false,
      fontData: null,
      patchOver: false,
      patchData: null,
      algoList: (window.RandPlan && window.RandPlan.ALGOS) || [],
    };
  },
  computed: {
    s() { return this.store; },
    uiScale() { return Math.min(1.4, Math.max(0.8, Number(this.s.settings.uiFontScale) || 1)); },
  },
  mounted() {
    /* 插件模块（Aegeansea/randplan.js）可能晚于本页创建，稍后再取一次 */
    if (!this.algoList.length) {
      setTimeout(() => { this.algoList = (window.RandPlan && window.RandPlan.ALGOS) || []; }, 600);
    }
    this.fontData = (this.s.settings && this.s.settings.uiFontData) || null;
    this.patchData = (this.s.settings && this.s.settings.uiGlyphPatch) || null;
  },
  methods: {
    saveSettings() { this.s.saveSettings(); this.$toast('已保存'); },
    /* 字号/间距：拖动就落地（不弹 toast，免得刷屏），松手时才存 */
    applyTuning() { try { this.store.applyUiTuning(); } catch (e) { /* 忽略 */ } },
    resetTuning() {
      this.s.settings.uiFontScale = 1;
      this.s.settings.uiPadX = 0;
      this.s.settings.uiPadY = 0;
      this.applyTuning();
      this.s.saveSettings();
      this.$toast('字号与间距已恢复默认', 'ok');
    },

    /* 全局字体：应用并持久化（设置>设置） */
    applyFont() {
      this.s.applyGlobalFont();
      this.s.saveSettings();
      this.$toast('字体已应用，整个应用生效');
    },

    /* 字体拼图：拖文件 / 点选，二进制进 IndexedDB，FontFace 注册 */
    async onFontDrop(e) {
      this.fontOver = false;
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) await this.loadFontFile(f);
    },
    async onFontPick(e) {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) await this.loadFontFile(f);
    },
    async loadFontFile(f) {
      if (!/\.(ttf|otf|woff2?|ttc)$/i.test(f.name || '')) return this.$toast('只认 .ttf / .otf / .woff / .woff2', true);
      try {
        const buf = await f.arrayBuffer();
        await DB.kvSet('uiFontData', { name: f.name, data: buf });
        this.s.settings.uiFontData = { name: f.name, size: f.size };
        this.fontData = this.s.settings.uiFontData;
        this.s._fontReady = false;   // 让 applyGlobalFont 重新读库并注册
        await this.s.applyGlobalFont();
        this.s.saveSettings();
        this.$toast('拼图装好了：' + f.name);
      } catch (err) { this.$toast('读取字体失败：' + (err.message || err), true); }
    },
    async clearFont() {
      try { await DB.kvSet('uiFontData', null); } catch (e) { /* 忽略 */ }
      this.s.settings.uiFontData = null;
      this.fontData = null;
      this.s._fontReady = false;
      await this.s.applyGlobalFont();
      this.s.saveSettings();
      this.$toast('拼图已拿掉');
    },

    /* 字符补丁：缺字拓展，和上面字体拼图同一套逻辑（二进制进 IndexedDB，FontFace 注册） */
    async onPatchDrop(e) {
      this.patchOver = false;
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) await this.loadPatchFile(f);
    },
    async onPatchPick(e) {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) await this.loadPatchFile(f);
    },
    async loadPatchFile(f) {
      if (!/\.(ttf|otf|woff2?|ttc)$/i.test(f.name || '')) return this.$toast('只认 .ttf / .otf / .woff / .woff2', true);
      try {
        const buf = await f.arrayBuffer();
        await DB.kvSet('uiGlyphPatchData', { name: f.name, data: buf });
        this.s.settings.uiGlyphPatch = { name: f.name, size: f.size };
        this.patchData = this.s.settings.uiGlyphPatch;
        this.s._patchReady = false;   // 让 applyGlyphPatch 重新读库并注册
        await this.s.applyGlyphPatch();
        this.s.saveSettings();
        this.$toast('字符补丁已装好：' + f.name);
      } catch (err) { this.$toast('读取补丁失败：' + (err.message || err), true); }
    },
    async clearPatch() {
      try { await DB.kvSet('uiGlyphPatchData', null); } catch (e) { /* 忽略 */ }
      this.s.settings.uiGlyphPatch = null;
      this.patchData = null;
      this.s._patchReady = false;
      await this.s.applyGlyphPatch();
      this.s.saveSettings();
      this.$toast('字符补丁已拿掉');
    },

    /* 随机种子团：Clockwork 作息随机 / 心核日记被动提醒共用 */
    pickAlgo(k) {
      if (!k) return;
      this.s.settings.randAlgo = k;
      this.s.saveSettings();
      const a = (this.algoList || []).find(x => x.key === k);
      this.$toast('随机种子团已改为「' + (a ? a.name : k) + '」');
    },

    toggleTheme() {
      this.s.settings.theme = this.s.settings.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.className = this.s.settings.theme;
      this.s.saveSettings();
    },

    toggleDev() {
      this.s.settings.devTools = !this.s.settings.devTools;
      this.s.saveSettings();
      this.$toast(this.s.settings.devTools ? '开发者模式已开启：右键任意处试试' : '开发者模式已关闭');
    },

    /* 思考链 / 工具调用：消息内 ↔ 消息左侧栏 */
    toggleThinkDock() {
      const left = this.s.settings.thinkDock === 'left';
      this.s.settings.thinkDock = left ? 'inline' : 'left';
      this.s.saveSettings();
      this.$toast(left ? '思考链 / 工具调用已回到消息内' : '已改为消息左侧栏，回聊天页看看');
    },
    /* 左侧栏默认是否展开；用户手动收起时由聊天页回写这里 */
    toggleThinkAutoOpen() {
      this.s.settings.thinkAutoOpen = !this.s.settings.thinkAutoOpen;
      this.s.saveSettings();
      this.$toast(this.s.settings.thinkAutoOpen ? '左侧栏默认展开' : '左侧栏不再主动展开');
    },

    /* 开发者工具：源码根目录 / 编辑器命令 */
    saveDevCfg() {
      this.s.settings.devSrcRoot = String(this.s.settings.devSrcRoot || '').trim();
      this.s.settings.devEditor = String(this.s.settings.devEditor || '').trim();
      this.s.saveSettings();
      this.$toast('已保存开发者工具配置');
    },

    exportBackup() {
      const data = {
        app: 'ChromeHeart', version: 1, exportedAt: Util.now(),
        settings: this.s.settings,
        providers: this.s.providers,
        companions: this.s.companions,
        conversations: this.s.conversations,
      };
      Util.download(`astrweb-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data));
      this.$toast('备份文件已导出');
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

    async clearAll() {
      if (!(await this.$confirm('将删除全部本地数据（对话、伙伴、提供商、设置），且不可恢复！确定继续？'))) return;
      if (!(await this.$confirm('再次确认：真的要清空所有数据吗？建议先导出备份。'))) return;
      this.resetting = true;   // 重置进度条：清空期间一直滑动
      try {
        await new Promise(r => setTimeout(r, 420));
        await DB.clearConvs();
        await DB.kvSet('providers', []);
        await DB.kvSet('companions', []);
        await DB.kvSet('settings', null);
        location.reload();
      } catch (e) {
        this.resetting = false;
        this.$toast('重置失败：' + e.message, 'err');
      }
    },
  },
  template: `
  <div class="page page-narrow">
    <div v-if="resetting" class="reset-mask">
      <div class="reset-box">
        <div class="reset-title">正在重置</div>
        <div class="reset-bar"><i></i></div>
        <div class="reset-tip">清空本地数据并重新载入…</div>
      </div>
    </div>
    <div class="page-head">
      <div>
        <div class="page-title">设置</div>
        <div class="page-sub">外观、备份与手机遥控</div>
      </div>
    </div>

    <div class="grid" style="grid-template-columns:1fr 1fr; align-items:stretch">
      <!-- 外观 -->
      <div class="card">
        <div style="font-weight:700;margin-bottom:14px"><ico name="palette" :size="15"/> 外观</div>
        <div class="field">
          <label>主题</label>
          <button class="btn" @click="toggleTheme"><ico :name="s.settings.theme === 'dark' ? 'moon' : 'sun'" :size="14"/> {{ s.settings.theme === 'dark' ? '深色（点击切换为浅色）' : '浅色（点击切换为深色）' }}</button>
        </div>
        <div class="field">
          <label>思考链 / 工具调用位置</label>
          <button class="btn" @click="toggleThinkDock">
            <ico :name="s.settings.thinkDock === 'left' ? 'wings' : 'chat'" :size="14"/>
            {{ s.settings.thinkDock === 'left' ? '消息左侧栏（点击改回消息内）' : '消息内（点击改为左侧栏）' }}
          </button>
          <div class="hint">左侧栏：每条消息的气泡左边单独一列，放翅膀（思考链）与锤子（工具调用）卡片，可整列收起成一条细条。</div>
        </div>
        <div class="dev-row" style="margin-top:12px">
          <div style="flex:1;min-width:0">
            <div style="font-size:13px">左侧栏默认展开</div>
            <div class="hint" style="margin:4px 0 0">关闭后，新出现的思考链 / 工具调用不再主动展开；手动收起过一次也会自动记住。</div>
          </div>
          <span class="sw" :class="{ on: s.settings.thinkAutoOpen }" @click="toggleThinkAutoOpen" title="开启 / 关闭"></span>
        </div>

        <div class="field" style="margin-top:14px;border-top:1px solid var(--border);padding-top:14px">
          <label>全局字体（字体名称）</label>
          <input class="input" v-model.trim="s.settings.uiFont" @change="applyFont"
                 placeholder="已安装字体的名称，如 霞鹜文楷 / 思源黑体，留空用默认">
          <div class="hint">填 Windows 里已安装字体的名称（双击字体文件 → 安装，名称见字体详情页）。对整个应用生效，聊天、菜单、记忆册全部跟着换。</div>
        </div>
        <div class="field">
          <label>全局字体（拖进拼图）</label>
          <div class="font-drop" :class="{ over: fontOver, has: !!fontData }"
               title="把字体文件拖到这里，或点击选择"
               @click="$refs.fontEl.click()"
               @dragover.prevent="fontOver = true"
               @dragleave.prevent="fontOver = false"
               @drop.prevent="onFontDrop">
            <!-- 拼图块里放一间小房子：装字体 = 往屋里添一件东西；装好之后整个拼图转 45° -->
            <svg class="font-drop-puzzle" viewBox="0 0 100 100" aria-hidden="true">
              <path class="puz-ring" d="M20,20 h25 c-5,-15 20,-15 15,0 h25 v25 c15,-5 15,20 0,15 v25 h-25 c5,15 -20,15 -15,0 h-25 v-25 c-15,5 -15,-20 0,-15 z"/>
              <g class="puz-house">
                <path d="M34 63 V47 L50 34 L66 47 V63 Z"/>
                <path d="M44 63 V53 h12 v10"/>
              </g>
            </svg>
            <div class="font-drop-text">
              <template v-if="fontData"><b>{{ fontData.name }}</b><span>{{ Math.round((fontData.size || 0) / 1024) }} KB · 再拖一个可替换</span></template>
              <template v-else><b>把字体文件拖到这里</b><span>.ttf / .otf / .woff2 · 点击也可选择</span></template>
            </div>
            <button type="button" class="font-drop-clear" v-if="fontData" @click.stop="clearFont">拿掉</button>
          </div>
          <input ref="fontEl" type="file" accept=".ttf,.otf,.woff,.woff2" style="display:none" @change="onFontPick">
          <div class="hint">拖进来的字体直接装进拼图，不用安装到系统；下次启动自动生效。想换就再拖一个，想用系统字体就填上面的名称（拼图优先）。</div>
        </div>
        <div class="field">
          <label>字符补丁（缺字拓展）</label>
          <div class="font-drop" :class="{ over: patchOver, has: !!patchData }"
               title="把补丁字体拖到这里，或点击选择"
               @click="$refs.patchEl.click()"
               @dragover.prevent="patchOver = true"
               @dragleave.prevent="patchOver = false"
               @drop.prevent="onPatchDrop">
            <!-- 同一枚拼图：补丁也是往槽位里嵌一块，装好后转正 -->
            <svg class="font-drop-puzzle" viewBox="0 0 100 100" aria-hidden="true">
              <path class="puz-ring" d="M20,20 h25 c-5,-15 20,-15 15,0 h25 v25 c15,-5 15,20 0,15 v25 h-25 c5,15 -20,15 -15,0 h-25 v-25 c-15,5 -15,-20 0,-15 z"/>
              <g class="puz-house">
                <path d="M34 63 V47 L50 34 L66 47 V63 Z"/>
                <path d="M44 63 V53 h12 v10"/>
              </g>
            </svg>
            <div class="font-drop-text">
              <template v-if="patchData"><b>{{ patchData.name }}</b><span>{{ Math.round((patchData.size || 0) / 1024) }} KB · 再拖一个可替换</span></template>
              <template v-else><b>把补丁字体拖到这里</b><span>.ttf / .otf / .woff2 · 点击也可选择</span></template>
            </div>
            <button type="button" class="font-drop-clear" v-if="patchData" @click.stop="clearPatch">拿掉</button>
          </div>
          <input ref="patchEl" type="file" accept=".ttf,.otf,.woff,.woff2" style="display:none" @change="onPatchPick">
          <div class="hint">Win10 缺 🩵 🤍 🩷 🩶 这类新字符，装一份补丁字体就能显示。它只补主字体没有的字，不替换全局字体；下面预览里的四个心就是效果。</div>
        </div>
        <div class="field">
          <label>预览</label>
          <div class="font-preview">记忆册 · Memory Book —— 汉字显示效果。🩵 🤍 🩷 🩶 The quick brown fox jumps over the lazy dog. 0123456789</div>
        </div>
      </div>

      <!-- 右列：会话 + 界面两张卡叠在一起，正好填满「外观」右边那块高度 -->
      <div class="card-col">
      <!-- 会话：聊天行为类设置（不是外观，也不是备份） -->
      <div class="card">
        <div style="font-weight:700;margin-bottom:14px"><ico name="chat" :size="15"/> 会话</div>
        <div class="field">
          <label>群聊每条消息默认回复伙伴数</label>
          <input class="input" type="number" min="1" max="10" v-model.number="s.settings.groupMaxReplies" @change="saveSettings">
          <div class="hint">群聊中未 @ 指定时，由前 N 个伙伴依次回复（勾选「全员回复」时不受此限制）</div>
        </div>
        <div class="field">
          <label>图片保留条数（消费制）</label>
          <input class="input" type="number" min="0" max="20" v-model.number="s.settings.imgKeepCount" @change="saveSettings">
          <div class="hint">每轮最多带 N 条「这个角色还没看过」的带图消息（N 含本轮刚发的那条），一次回复里只送一次原图（工具循环不再重复送）；成功回复后打消费戳，之后再出现只留 <code>#图片编号</code> 占位。「重新生成」会清掉该角色的戳，让它重新看一次。0 = 只带本轮刚发的那条，不追加更早的图。想每轮固定带最近 N 条，右键顶部会话胶囊开「图片常驻」。</div>
        </div>
        <div class="field">
          <label>看图转述输出上限</label>
          <input class="input" type="number" min="0" max="65536" step="256" v-model.number="s.settings.visionMaxTokens" @change="saveSettings">
          <div class="hint">看图槽转述图片时的 max_tokens 上限。0 = 不限（推荐）——thinking 模型（Gemini 等）的思考预算也算输出 token，设小了它想没想完就交白卷（报 finish_reason=max_tokens）。</div>
        </div>
      </div>

      <!-- 界面：字号 + 左右/上下间距（放在「会话」下面那块空白里，实时生效） -->
      <div class="card">
        <div style="font-weight:700;margin-bottom:14px"><ico name="sliders" :size="15"/> 界面</div>
        <div class="field">
          <label>字体大小 <b class="ui-val">{{ Math.round(uiScale * 100) }}%</b></label>
          <fine-range>
            <input type="range" min="0.8" max="1.4" step="0.05" v-model.number="s.settings.uiFontScale"
                   @input="applyTuning" @change="saveSettings" style="width:100%;accent-color:var(--primary)">
          </fine-range>
          <div class="hint">只放大缩小文字本身，不动布局。100% 是原始大小，改完立刻全站生效。</div>
        </div>
        <div class="field">
          <label>左右间距 <b class="ui-val">{{ s.settings.uiPadX || 0 }} px</b></label>
          <fine-range>
            <input type="range" min="-20" max="60" step="1" v-model.number="s.settings.uiPadX"
                   @input="applyTuning" @change="saveSettings" style="width:100%;accent-color:var(--primary)">
          </fine-range>
          <div class="hint">消息区两侧的额外留白；负值让气泡更贴边，正值更居中。</div>
        </div>
        <div class="field">
          <label>上下间距 <b class="ui-val">{{ s.settings.uiPadY || 0 }} px</b></label>
          <fine-range>
            <input type="range" min="-12" max="40" step="1" v-model.number="s.settings.uiPadY"
                   @input="applyTuning" @change="saveSettings" style="width:100%;accent-color:var(--primary)">
          </fine-range>
          <div class="hint">相邻两条消息之间的距离；话密的时候往左收，句子少的时候往右放。</div>
        </div>
        <div class="field" style="margin-bottom:10px">
          <label>预览</label>
          <div class="ui-preview">夜把灯拧暗了一点，你说话的声音就落在地毯上。</div>
        </div>
        <button class="btn sm" @click="resetTuning">恢复默认</button>
      </div>
      </div><!-- /card-col -->

      <!-- 随机种子团：Aegeansea 插件（Clockwork / 心核日记）共用的每日时刻表算法 -->
      <div class="card" style="grid-column:1/-1">
        <div style="font-weight:700;margin-bottom:6px"><ico name="clock" :size="15"/> 随机种子团</div>
        <div class="hint" style="margin-bottom:12px;line-height:1.7">
          Clockwork 的「作息随机」按这里的算法生成每天的时刻表。同一天、同一任务的时刻是确定的 —— 断电重启、重开应用都不会重置。
        </div>
        <div class="algo-grid">
          <div v-for="a in algoList" :key="'sa'+a.key" class="algo-card"
               :class="{ on: (s.settings.randAlgo || 'shaped') === a.key, prob: a.kind === 'prob' }"
               @click="pickAlgo(a.key)">
            <div class="algo-top">
              <b>{{ a.name }}</b>
              <em>{{ a.kind === 'prob' ? '概率 · 期望 N 次' : '定额 · 一定满 N 次' }}</em>
            </div>
            <div class="algo-note">{{ a.note }}</div>
            <div class="algo-detail">{{ a.detail }}</div>
          </div>
          <div v-if="!algoList.length" class="hint">插件模块还没加载，稍后回到这一页再选。</div>
        </div>
        <div class="hint" style="margin-top:10px">
          单个定时任务可以在任务编辑里单独覆盖。
        </div>
      </div>

      <!-- 备份 -->
      <div class="card">
        <div style="font-weight:700;margin-bottom:14px"><ico name="database" :size="15"/> 数据备份</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button class="btn" @click="exportBackup"><ico name="upload" :size="14"/> 导出全部数据</button>
          <button class="btn" @click="$refs.backupEl.click()" :disabled="importing"><ico name="download" :size="14"/> 导入备份</button>
          <input ref="backupEl" type="file" accept=".json" style="display:none" @change="importBackup">
        </div>
        <div class="hint" style="font-size:11px;color:var(--text-3);margin-top:10px;line-height:1.6">
          备份包含全部对话、伙伴、提供商（含 API Key）与设置，请妥善保管备份文件。
        </div>
        <div style="border-top:1px solid var(--border);margin-top:14px;padding-top:14px">
          <button class="btn danger" @click="clearAll"><ico name="trash" :size="14"/> 清空所有本地数据</button>
        </div>
      </div>

      <!-- 开发者工具 -->
      <div class="card" data-src="js/pages/settings.js:159">
        <div style="font-weight:700;margin-bottom:14px"><ico name="bolt" :size="15"/> 开发者工具</div>
        <div class="dev-row">
          <div style="flex:1;min-width:0">
            <div style="font-size:13px">开启开发者模式</div>
            <div class="hint" style="margin:4px 0 0">右键任意处出现「更多」：可修改这条消息的内容、头像、名称、归属角色，也能直接打开对应界面或插件的源码目录；插件里的测试功能也跟随这个开关</div>
          </div>
          <span class="sw" :class="{ on: s.settings.devTools }" @click="toggleDev" title="开启 / 关闭"></span>
        </div>
        <div class="field" style="margin-top:14px">
          <label>源码根目录（可选）</label>
          <input class="input mono" v-model="s.settings.devSrcRoot" placeholder="留空 = 运行中的 C:\ChromeHeart\app" @change="saveDevCfg">
          <div class="hint">填开发树目录（如 <code>C:/Users/.../temp_20261103_01</code>），右键「打开渲染源码」就会跳到可编辑的那一份；插件目录始终指向 <code>Aegeansea/</code>。</div>
        </div>
        <div class="field">
          <label>编辑器命令（可选）</label>
          <input class="input mono" v-model="s.settings.devEditor" placeholder="留空 = 系统默认打开方式；如 code / notepad" @change="saveDevCfg">
          <div class="hint">填 <code>code</code> 时会自动带上 <code>-g 文件:行号</code> 直接跳到对应行。</div>
        </div>
      </div>

      <!-- 更多 -->
      <div class="card" style="grid-column:1/-1">
        <div style="font-weight:700;margin-bottom:12px"><ico name="box" :size="15"/> 更多功能</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button class="btn" @click="s.page='contacts'"><ico name="users" :size="14"/> 联系人 / 我的资料</button>
          <button class="btn" @click="s.page='importer'"><ico name="download" :size="14"/> 对话迁移</button>
          <button class="btn" @click="s.page='providers'"><ico name="plug" :size="14"/> 模型管理</button>
        </div>
        <div class="hint" style="font-size:11px;color:var(--text-3);margin-top:10px;line-height:1.6">
          修改自己的昵称与头像、添加 AI 伙伴，都在「联系人」页。
        </div>
      </div>
    </div>

    <div class="card" style="margin-top:14px">
      <div style="font-weight:700;margin-bottom:8px"><ico name="info" :size="15"/> 关于</div>
      <div class="muted" style="font-size:12px;line-height:1.9">
        Chrome Heart — 一个完全本地化的 AI 桌面工作台。<br>
        · 纯静态页面，双击 index.html 即可运行，无需后端<br>
        · 数据保存在浏览器 IndexedDB，API Key 不出本地<br>
        · 自有三协议通道（OpenAI 兼容 / Gemini 原生 / Anthropic 原生）与插件体系<br>
        · 技术栈：Vue 3 + sql.js（均已本地化，离线可用）
      </div>
    </div>

  </div>
  `,
};
