/* ===== AstrBot 对话迁移页 ===== */
window.Pages = window.Pages || {};
Pages.Importer = {
  data() {
    return {
      drag: false,
      parsing: false,
      parseError: '',
      parseInfo: '',
      detected: [],      // [{id, title, messages:[{role,content}], ts, from}]
      picked: {},        // idx -> bool
      importing: false,
      importProgress: '',
      importedCount: 0,
      importCompId: '',   // 复活目标伙伴
      dbTables: [],      // 调试信息：db 里发现了哪些表
    };
  },
  computed: {
    s() { return this.store; },
    pickedCount() { return this.detected.filter((_, i) => this.picked[i]).length; },
    hasProvider() { return this.s.providers.length > 0; },
  },
  methods: {
    reset() {
      this.detected = []; this.picked = {}; this.parseError = ''; this.parseInfo = ''; this.dbTables = []; this.importedCount = 0; this._pkg = null;
    },
    pickFile() { this.$refs.fileEl.click(); },
    onFileChange(e) {
      const f = e.target.files && e.target.files[0];
      if (f) this.handleFile(f);
      e.target.value = '';
    },
    onDrop(e) {
      this.drag = false;
      const f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) this.handleFile(f);
    },

    async handleFile(file) {
      this.reset();
      this.parsing = true;
      try {
        const name = file.name.toLowerCase();
        if (name.endsWith('.db') || name.endsWith('.sqlite') || name.endsWith('.sqlite3') || file.type === 'application/x-sqlite3') {
          await this.parseSqlite(file);
        } else if (name.endsWith('.json') || file.type === 'application/json') {
          const text = await file.text();
          this.parseJsonText(text);
        } else {
          // 尝试按文本解析，失败则报错
          const text = await file.text();
          if (text.startsWith('SQLite format 3')) await this.parseSqlite(file);
          else this.parseJsonText(text);
        }
      } catch (e) {
        console.error(e);
        this.parseError = '解析失败：' + e.message;
      } finally {
        this.parsing = false;
      }
    },

    /* ---------- JSON / JSONL ---------- */
    parseJsonText(text) {
      let data;
      let fromTag = 'AstrBot JSON';
      try { data = JSON.parse(text); } catch (e) {
        // 尝试 JSONL：每行一个 JSON 对象（AstrBot 会话导出格式）
        const objs = [];
        const lines = text.split(/\r?\n/);
        for (const line of lines) {
          const s = line.trim();
          if (!s) continue;
          try { objs.push(JSON.parse(s)); } catch (_) { throw new Error('不是有效的 JSON / JSONL 文件'); }
        }
        if (!objs.length) throw new Error('不是有效的 JSON 文件');
        data = objs;
        fromTag = 'AstrBot JSONL';
      }

      const convs = [];
      // 迁移包（format: chat-migration-package）：角色设定 / 用户偏好 / 长期记忆随文件带入伙伴
      if (data && !Array.isArray(data) && typeof data === 'object' && data.format === 'chat-migration-package') {
        const ac = (data.participants && data.participants.assistant_character) || {};
        const up = (data.participants && data.participants.user) || {};
        this._pkg = {
          charName: ac.name || '',
          role: ac.role || '',
          style: Array.isArray(ac.style) ? ac.style : [],
          context: ac.context || '',
          userPrefs: Array.isArray(up.style_preferences) ? up.style_preferences : [],
          memory: Array.isArray(data.memory_notes) ? data.memory_notes : [],
        };
      }
      // 单个会话对象（AstrBot JSONL 单行 / 单条导出）：包装成数组走列表逻辑
      if (data && !Array.isArray(data) && typeof data === 'object'
        && (Array.isArray(data.content) || Array.isArray(data.messages) || Array.isArray(data.history))) {
        data = [data];
      }
      const asConv = (obj, idx) => {
        // 兼容多种字段命名
        let history = obj.history || obj.messages || obj.content || obj.records;
        if (typeof history === 'string') { try { history = JSON.parse(history); } catch (e) { history = null; } }
        if (!Array.isArray(history)) return null;
        const msgs = this.normMsgs(history);
        if (!msgs.length) return null;
        const title = obj.title || obj.name || (msgs.find(m => m.role === 'user') ? Util.truncate(msgs.find(m => m.role === 'user').content, 24) : `对话 ${idx + 1}`);
        let ts = obj.updated_at || obj.updatedAt || obj.created_at || obj.createdAt || 0;
        if (ts > 1e12) ts = Math.floor(ts / 1000); // ms → s 统一存秒
        return { id: obj.id || obj.cid || Util.uid(), title, messages: msgs, ts, from: fromTag };
      };

      if (Array.isArray(data)) {
        // 数组：可能是对话列表，也可能直接是一组消息（OpenAI messages 导出）
        if (data.length && data.every(m => m && (m.role || m.type) && !m.history && !m.messages)) {
          const msgs = this.normMsgs(data);
          if (msgs.length) {
            const firstUser = msgs.find(m => m.role === 'user');
            const lastTs = msgs.reduce((a, m) => Math.max(a, m.ts || 0), 0);
            convs.push({
              id: Util.uid(),
              title: firstUser ? Util.truncate(firstUser.content, 24) : '导入的对话',
              messages: msgs, ts: lastTs ? Math.floor(lastTs / 1000) : 0, from: 'OpenAI 消息数组',
            });
          }
        } else {
          data.forEach((item, i) => { const c = asConv(item, i); if (c) convs.push(c); });
        }
      } else if (data && typeof data === 'object') {
        const list = data.conversations || data.data || data.items || data.history;
        if (Array.isArray(list)) {
          list.forEach((item, i) => { const c = asConv(item, i); if (c) convs.push(c); });
          // map 形式：{id: {history: ...}}
        } else {
          for (const k of Object.keys(data)) {
            const v = data[k];
            if (v && typeof v === 'object') {
              const c = asConv(Object.assign({ id: k }, v), convs.length);
              if (c) convs.push(c);
            }
          }
        }
      }
      if (!convs.length) throw new Error('未能从 JSON 中识别出对话（需要包含 history/messages 字段）');
      this.detected = convs;
      this.parseInfo = `识别到 ${convs.length} 个对话，共 ${convs.reduce((a, c) => a + c.messages.length, 0)} 条消息`;
      convs.forEach((_, i) => this.picked[i] = true);
    },

    normMsgs(arr) {
      const out = [];
      let lastTs = 0;
      const RM = /<system_reminder>([\s\S]*?)<\/system_reminder>/i;
      const grabTs = (block) => {
        const d = block.match(/Current datetime:\s*([\d]{4}-[\d]{2}-[\d]{2}[ T][\d]{2}:[\d]{2}(?::[\d]{2})?)/);
        if (d) { const p = Date.parse(d[1].replace(' ', 'T')); if (!isNaN(p)) return p; }
        return null;
      };
      for (const m of arr) {
        if (m == null) continue;
        if (typeof m === 'string') { out.push({ role: 'user', content: m, ts: null }); continue; }
        let role = String(m.role || m.type || m.sender || 'user').toLowerCase();
        if (role === 'bot' || role === 'ai' || role === 'astrbot') role = 'assistant';
        if (role === 'member' || role === 'human') role = 'user';
        if (!['user', 'assistant', 'system'].includes(role)) role = 'user';
        let content = m.content ?? m.text ?? m.message ?? m.data ?? '';
        let ts = null;
        const eatReminder = (t) => {
          // 从 system_reminder 提取时间戳与用户昵称，并从正文剔除
          const mm = String(t).match(RM);
          if (!mm) return t;
          if (!ts) ts = grabTs(mm[1]);
          const nk = mm[1].match(/Nickname:\s*(.+)/);
          if (nk && !this._userNick) this._userNick = nk[1].trim();
          return String(t).replace(RM, '').trim();
        };
        if (Array.isArray(content)) {
          const parts = [];
          for (const c of content) {
            let t = '';
            if (typeof c === 'string') t = c;
            else if (c && typeof c === 'object') t = c.text || c.content || (c.type === 'text' ? (c.data || c.text || '') : '');
            if (!t) continue;
            t = eatReminder(t);
            if (t) parts.push(t);
          }
          content = parts.join('\n');
        } else if (content && typeof content === 'object') {
          content = content.text || content.content || JSON.stringify(content);
        }
        content = eatReminder(String(content || '')).trim();
        if (!content) continue;
        if (role === 'system') continue; // 系统提示词不迁移
        if (ts) lastTs = ts;
        out.push({ role, content, ts: ts || lastTs || null });
      }
      return out;
    },

    /* 迁移包角色资料 → 伙伴系统提示词 */
    pkgPrompt(pkg) {
      const lines = [];
      lines.push(`你是「${pkg.charName}」。${pkg.role || ''}`.trim());
      if (pkg.context) lines.push('背景：' + pkg.context);
      if (pkg.style.length) lines.push('表达风格：\n' + pkg.style.map(s => '- ' + s).join('\n'));
      if (pkg.userPrefs.length) lines.push('用户偏好：\n' + pkg.userPrefs.map(s => '- ' + s).join('\n'));
      if (pkg.memory.length) lines.push('长期记忆：\n' + pkg.memory.map(s => '- ' + s).join('\n'));
      return lines.join('\n\n');
    },

    /* ---------- SQLite ---------- */
    async parseSqlite(file) {
      if (typeof initSqlJs === 'undefined') throw new Error('sql.js 未加载');
      const cfg = {};
      if (window.SQL_WASM_B64) {
        const bin = atob(window.SQL_WASM_B64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        cfg.wasmBinary = bytes.buffer;
      } else {
        cfg.locateFile = f => 'js/vendor/' + f;
      }
      const SQL = await initSqlJs(cfg);
      const buf = new Uint8Array(await file.arrayBuffer());
      const db = new SQL.Database(buf);

      // 列出所有表
      const tables = [];
      const res = db.exec("SELECT name FROM sqlite_master WHERE type='table'");
      if (res.length) {
        for (const row of res[0].values) tables.push(row[0]);
      }
      this.dbTables = tables;

      const convs = [];
      for (const t of tables) {
        let cols = [];
        try {
          const ci = db.exec(`PRAGMA table_info("${t.replace(/"/g, '""')}")`);
          if (ci.length) cols = ci[0].values.map(r => r[1]);
        } catch (e) { continue; }
        const colLower = cols.map(c => c.toLowerCase());

        // 模式 A：行内带 history JSON 列
        const historyCol = cols.find(c => c.toLowerCase() === 'history')
          || cols.find(c => c.toLowerCase().includes('history'));
        const isConvTable = /conversation|webchat/i.test(t) || !!historyCol;

        if (historyCol) {
          const rows = this._rows(db, t, cols);
          rows.forEach((r, i) => {
            let hist = r[historyCol];
            if (typeof hist === 'string') { try { hist = JSON.parse(hist); } catch (e) { return; } }
            if (!Array.isArray(hist) || !hist.length) return;
            const msgs = this.normMsgs(hist);
            if (!msgs.length) return;
            const firstUser = msgs.find(m => m.role === 'user');
            const title = (r.title || r.name) ? String(r.title || r.name) : (firstUser ? Util.truncate(firstUser.content, 24) : `${t} #${i + 1}`);
            let ts = r.updated_at || r.created_at || 0;
            if (typeof ts === 'string') ts = Date.parse(ts) / 1000 || 0;
            if (ts > 1e12) ts = Math.floor(ts / 1000);
            convs.push({ id: String(r.id || Util.uid()), title, messages: msgs, ts: ts || 0, from: `SQLite · ${t}` });
          });
          continue;
        }

        // 模式 B：消息流水表（role/content 按会话分组）
        const roleCol = cols.find(c => ['role', 'sender', 'type'].includes(c.toLowerCase()));
        const contentCol = cols.find(c => ['content', 'text', 'message'].includes(c.toLowerCase()));
        if (isConvTable && roleCol && contentCol) {
          const groupCol = cols.find(c => ['conversation_id', 'conv_id', 'session_id', 'thread_id', 'user_id'].includes(c.toLowerCase()));
          const rows = this._rows(db, t, cols);
          const groups = {};
          for (const r of rows) {
            const g = groupCol ? String(r[groupCol]) : 'default';
            (groups[g] = groups[g] || []).push(r);
          }
          for (const [g, rs] of Object.entries(groups)) {
            const msgs = this.normMsgs(rs.map(r => ({ role: r[roleCol], content: r[contentCol] })));
            if (!msgs.length) continue;
            const firstUser = msgs.find(m => m.role === 'user');
            convs.push({
              id: g, title: firstUser ? Util.truncate(firstUser.content, 24) : `${t} · ${g}`,
              messages: msgs, ts: 0, from: `SQLite · ${t}`,
            });
          }
        }
      }

      if (!convs.length) {
        throw new Error(`未在该数据库中识别出对话数据（发现表：${tables.join(', ') || '无'}）`);
      }
      // 去重（同 id 保留消息最多的）
      const map = {};
      for (const c of convs) {
        if (!map[c.id] || map[c.id].messages.length < c.messages.length) map[c.id] = c;
      }
      this.detected = Object.values(map).sort((a, b) => (b.ts || 0) - (a.ts || 0));
      this.parseInfo = `识别到 ${this.detected.length} 个对话，共 ${this.detected.reduce((a, c) => a + c.messages.length, 0)} 条消息`;
      this.detected.forEach((_, i) => this.picked[i] = true);
    },

    _rows(db, table, cols) {
      const out = [];
      try {
        const r = db.exec(`SELECT * FROM "${table.replace(/"/g, '""')}"`);
        if (r.length) {
          const tcols = r[0].columns;
          for (const vals of r[0].values) {
            const obj = {};
            tcols.forEach((c, i) => obj[c] = vals[i]);
            out.push(obj);
          }
        }
      } catch (e) { console.warn('读取表失败', table, e); }
      return out;
    },

    /* ---------- 导入 ---------- */
    async doImport() {
      const list = this.detected.filter((_, i) => this.picked[i]);
      if (!list.length) { this.$toast('请至少勾选一个对话'); return; }
      this.importing = true;
      try {
        // 复活目标：优先用户选择的伙伴 → 迁移包同名伙伴 → 第一个伙伴 → 自动创建
        let comp = this.s.companions.find(c => c.id === this.importCompId) || null;
        const pkg = this._pkg;
        if (!comp && pkg && pkg.charName) comp = this.s.companions.find(c => c.name === pkg.charName) || null;
        if (!comp) comp = this.s.companions[0] || null;
        if (!comp) {
          if (!this.s.providers.length) {
            this.$toast('请先在「模型管理」添加提供商，迁移的对话才能继续聊天', 'err');
            this.importing = false;
            return;
          }
          comp = {
            id: Util.uid(), name: (pkg && pkg.charName) || 'AstrBot 迁移', emoji: '', color: '#a78bfa',
            providerId: this.s.providers[0].id,
            systemPrompt: pkg ? this.pkgPrompt(pkg) : '你是一个从 AstrBot 迁移过来的 AI 助手，延续之前的对话风格。',
            greeting: '', temperature: 0.8, modelOverride: '',
          };
          this.s.companions.push(comp);
          this.s.saveCompanions();
        }
        // 昵称恢复：导入记录里的用户昵称 → 我的资料（没设置过时）
        if (this._userNick && !this.s.settings.userNick) {
          this.s.settings.userNick = this._userNick;
          this.s.saveSettings();
        }
        let n = 0, skipped = 0;
        for (const c of list) {
          let lastTs = c.ts ? c.ts * 1000 : 0;
          const conv = {
            id: c.id || Util.uid(),   // 沿用源会话 id（cid），重复导入可去重
            seq: this.s.nextSeq(),
            title: c.title || 'AstrBot 对话',
            mode: 'single',
            memberIds: [comp.id],
            messages: c.messages.map(m => {
              const ts = m.ts || (c.ts ? c.ts * 1000 : null);
              if (ts && ts > lastTs) lastTs = ts;
              return {
                id: Util.uid(), role: m.role, companionId: m.role === 'assistant' ? comp.id : null,
                content: m.content, ts, tokens: Util.estTokens(m.content),
              };
            }),
            createdAt: c.ts ? c.ts * 1000 : Util.now(),
            updatedAt: lastTs || Util.now(),
            source: 'astrbot',
          };
          // 同 id 会话跳过，防止重复导入产生副本
          if (this.s.conversations.some(x => x.id === conv.id)) { skipped++; continue; }
          await DB.putConv(conv);
          this.s.conversations.push(conv);
          n++;
          this.importProgress = `${n}/${list.length}`;
        }
        this.importedCount = n;
        this.$toast(`成功复活 ${n} 个对话，绑定伙伴「${comp.name}」${this._userNick ? '，昵称已恢复' : ''}${skipped ? `（${skipped} 个已存在，跳过）` : ''}`, 'ok');
      } finally {
        this.importing = false;
      }
    },

    goChat() {
      const target = this.s.conversations.filter(c => c.source === 'astrbot').sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
      if (target) this.s.activeConvId = target.id;
      this.s.page = 'chat';
    },

    fmtTs(ts) {
      if (!ts) return '时间未知';
      return new Date(ts * 1000).toLocaleString('zh-CN');
    },
  },
  template: `
  <div class="page page-narrow">
    <div class="page-head">
      <div>
        <div class="page-title">对话迁移</div>
        <div class="page-sub">把 AstrBot 的对话数据（data 目录下的 SQLite 数据库或 JSON 导出）导入本前端，实现「复活」</div>
      </div>
      <button class="btn" @click="s.page='dashboard'"><ico name="back" :size="14"/> 返回数据概况</button>
    </div>

    <div class="card" style="margin-bottom:14px">
      <div class="dropzone" :class="{drag}" @click="pickFile"
           @dragover.prevent="drag=true" @dragleave.prevent="drag=false" @drop.prevent="onDrop">
        <div style="color:var(--text-3);opacity:.5;margin-bottom:10px"><ico name="download" :size="44"/></div>
        <div style="font-size:15px;color:var(--text);font-weight:600">{{ parsing ? '解析中…' : '拖入文件，或点击选择' }}</div>
        <div style="font-size:12px;margin-top:6px">支持 AstrBot 的 <b>.db</b> / <b>.json</b> / <b>.jsonl</b> 导出，以及 <b>OpenAI messages 格式</b>对话</div>
        <div style="font-size:11px;margin-top:8px;color:var(--text-3)">
          文件只在你的浏览器里解析，不会上传到任何地方
        </div>
        <input ref="fileEl" type="file" accept=".db,.sqlite,.sqlite3,.json,.jsonl,application/json" style="display:none" @change="onFileChange">
      </div>
      <div style="margin-top:10px;font-size:12px;color:var(--text-3);line-height:1.7">
        <ico name="bulb" :size="12"/> <b>如何找到 AstrBot 的对话数据？</b>在 AstrBot 的 <code>data/</code> 目录下找到 <code>data_v3.db</code>（或类似名称的 SQLite 数据库文件），直接拖进来即可；所有解析都在本地完成。
      </div>
    </div>

    <div v-if="parseError" class="card" style="border-color:var(--red);color:var(--red);margin-bottom:14px">
      <ico name="alert" :size="14"/> {{ parseError }}
      <div v-if="dbTables.length" style="color:var(--text-3);font-size:12px;margin-top:6px">该数据库包含的表：{{ dbTables.join('、') }}</div>
    </div>

    <div v-if="detected.length" class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;flex-wrap:wrap;gap:8px">
        <div>
          <b>{{ parseInfo }}</b>
          <span v-if="!hasProvider" style="color:var(--orange);font-size:12px;display:block;margin-top:2px"><ico name="alert" :size="12"/> 尚未配置模型提供商，迁移后可浏览历史，但需配置后才能继续对话</span>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <select v-if="s.companions.length" class="select" style="width:auto;max-width:200px" v-model="importCompId">
            <option value="">复活到：{{ s.companions[0].name }}（默认）</option>
            <option v-for="c in s.companions" :key="c.id" :value="c.id">复活到：{{ c.name }}</option>
          </select>
          <button class="btn primary" @click="doImport" :disabled="importing || !pickedCount">
            {{ importing ? \`导入中 \${importProgress}…\` : \`导入选中 (\${pickedCount})\` }}
          </button>
        </div>
      </div>
      <div style="max-height:420px;overflow-y:auto">
        <div v-for="(c, i) in detected" :key="i" class="imp-item">
          <input type="checkbox" v-model="picked[i]">
          <div style="flex:1;min-width:0">
            <div class="t">{{ c.title }}</div>
            <div class="s">{{ c.from }} · {{ c.messages.length }} 条消息 · {{ fmtTs(c.ts) }}</div>
            <div class="prev">
              <div v-for="(m, j) in c.messages.slice(0, 3)" :key="j">
                <b>{{ m.role === 'user' ? '用户' : 'AI' }}{{ m.ts ? ' · ' + new Date(m.ts).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '' }}:</b> {{ Util.truncate(m.content, 80) }}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div v-if="importedCount" class="card" style="border-color:var(--green);margin-top:14px">
      <ico name="check" :size="14"/> 已成功迁移 <b>{{ importedCount }}</b> 个对话！
      <button class="btn sm primary" style="margin-left:12px" @click="goChat">去查看 →</button>
    </div>
  </div>
  `,
};
