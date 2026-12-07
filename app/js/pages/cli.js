/* ===== CLI Studio：编排者拆任务 · workers 并行 · 结果回收 ==========================
   设计目标（与聊天的分工）：
   · 聊天 = 一个角色在自己的会话里自己调工具，人格、上下文、记忆都在那一条会话里；
   · 这里 = 一条命令发起，编排者把目标拆成任务树，交给多个 worker 各自跑一次性会话，
     跑完汇总回来。每个 worker 可以「继承人设」——用人设的语气和立场干活。
   · 审计不另起一套：工具调用仍走 Octopus 的 grant / record / run，命令行 `log` / `runs` 直接读。
   对外两套接口：
   · window.CliEngine.run(goal, opts) —— 供插件（角色代理）调用，返回 {ok, summary, tasks}
   · Pages.Cli —— 终端界面，所有命令最终都落到 CliEngine
   ============================================================================= */
(function () {
  'use strict';
  const St = () => (typeof store !== 'undefined' && store) ? store : {};

  const ENG = window.CliEngine = {
    stage: 'idle',
    running: false,
    abort: null,
    tasks: [],
    logs: [],
    tokens: 0,
    summary: '',
    runLog: [],            // 本次运行的事件流（终端所有行 + 任务结果），结束时由系统落盘
    goal: '',
    startedAt: 0,
    endedAt: 0,
    by: '',
    _h: null,

    on(fn) { this._h = fn; },
    emit(type, payload) { try { if (this._h) this._h(type, payload); } catch (e) { /* UI 出错不影响执行 */ } },
    log(t, k) {
      const s = String(t == null ? '' : t);
      this.runLog.push({ at: Date.now(), k: k || 'log', t: s });
      if (this.runLog.length > 2000) this.runLog.splice(0, this.runLog.length - 1500);
      this.logs.push(s);
      if (this.logs.length > 500) this.logs.splice(0, this.logs.length - 400);
      this.emit('line', { t: s, k: k || 'log' });
    },
    setStage(s) { this.stage = s; this.emit('stage', s); },

    /* ---------- 配置 ---------- */
    cfg() {
      try { return JSON.parse(localStorage.getItem('ch.cli') || '{}') || {}; } catch (e) { return {}; }
    },
    save(patch) {
      try {
        const c = Object.assign(this.cfg(), patch || {});
        localStorage.setItem('ch.cli', JSON.stringify(c));
      } catch (e) { /* 存不下不影响运行 */ }
    },
    defaultAgents() {
      return [
        { id: 'a1', name: '执行者', role: '按任务说明动手，用工具产出可验证的结果。' },
        { id: 'a2', name: '调研者', role: '查资料、读文件、跑命令，找出完成任务需要的事实。' },
        { id: 'a3', name: '审阅者', role: '检查产出，指出缺口与错误，给出能直接照做的修正。' },
      ];
    },
    agents() {
      const c = this.cfg();
      return (c.agents && c.agents.length) ? c.agents : this.defaultAgents();
    },
    setAgents(list) { this.save({ agents: list }); },

    modelOptions() {
      const out = [];
      for (const p of (St().providers || [])) {
        for (const m of (p.models || [])) {
          const id = m.id || m.model;
          if (!id) continue;
          out.push({ key: p.id + '::' + id, label: (p.name || p.id) + ' / ' + id, providerId: p.id, model: id });
        }
      }
      return out;
    },
    optFor(agentName) {
      const c = this.cfg();
      const key = (agentName && c.agentModels && c.agentModels[agentName]) || c.modelKey || '';
      const opts = this.modelOptions();
      return opts.find(o => o.key === key) || opts[0] || null;
    },
    prov(opt) { return (St().providers || []).find(p => p.id === (opt && opt.providerId)) || null; },
    /* 单次输出上限：写文件是靠模型「一口气吐出来」的，3000 token 根本装不下一个页面。
       优先用模型条目里配的 maxTokens，没配给 8000（约 500 行代码），上限 16000 防跑飞 */
    _roots() {
      return String((((St().settings || {}).ai || {}).localTools || {}).roots || '')
        .split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    },
    outTokens(opt) {
      const p = this.prov(opt) || {};
      const me = (p.models || []).find(m => m.id === (opt && opt.model)) || {};
      return Math.min(16000, Math.max(4000, Number(me.maxTokens) || 8000));
    },

    /* ---------- 人设继承：让 worker 用某个角色的立场和语气干活 ---------- */
    personaOf(who) {
      if (!who) return '';
      const list = St().companions || [];
      const c = list.find(x => x.name === who || x.id === who);
      if (!c) return '';
      const body = String(c.systemPrompt || c.desc || c.persona || '').slice(0, 900);
      return '你以「' + c.name + '」的身份工作，保持这个角色的人格、立场与语气' + (body ? '：\n' + body : '。') + '\n';
    },

    /* ---------- 工具集：本地五件套 + 已启用插件的工具，上限 40（定义吃 token） ---------- */
    tools() {
      const out = [], seen = {};
      const push = (name, desc, params) => {
        if (!name || seen[name]) return;
        seen[name] = 1;
        out.push({ type: 'function', function: { name, description: String(desc || '').slice(0, 900), parameters: params || undefined } });
      };
      /* 本地工具先入列：插件工具可能很多，40 个上限会把 file_* / shell_exec 挤掉；
         worker 少了文件工具就只剩嘴，表现就是「只说打算做什么，什么都没做」 */
      try {
        const lt = (St().settings && St().settings.ai && St().settings.ai.localTools) || {};
        if (lt.enable) {
          const roots = String(lt.roots || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
          const ws = String((this.cfg() || {}).workspace || '').trim() || roots[0] || '';
          const tip = (roots.length ? '允许目录：' + roots.join('、') : '未配置允许目录，读写会被拒绝')
            + (ws ? '；当前工作区：' + ws : '');
          push('file_read', '读文本文件（≤2MB）。大文件分段读：默认从 offset 起取 12000 字符，结尾会回总长度和下一次的 offset。' + tip, { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'number' }, limit: { type: 'number' } }, required: ['path'] });
          push('file_write', '写文本文件（UTF-8 无 BOM，目录自动创建）。追加用 append:true。'
            + '单次输出有长度上限：超过约 120 行的文件必须分段——第一段不带 append，之后每段 append:true 续写。' + tip, { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' }, append: { type: 'boolean' } }, required: ['path', 'content'] });
          push('file_list', '列目录内容；不传 path 就列当前工作区。' + tip, { type: 'object', properties: { path: { type: 'string' } } });
          push('shell_exec', '执行系统命令，返回 stdout/stderr/exit。写文件优先用 file_write。', { type: 'object', properties: { command: { type: 'string' }, timeout: { type: 'number' } }, required: ['command'] });
          push('py_run', '执行 Python 3 代码并返回输出。适合算数、文本处理、批量改名、跑脚本。', { type: 'object', properties: { code: { type: 'string' }, timeout: { type: 'number' } }, required: ['code'] });
        }
      } catch (e) { /* 配置缺失 */ }
      try {
        const defs = (typeof CH !== 'undefined' && CH.defs) || [];
        defs.forEach(d => {
          if (!d || !d.tools) return;
          let on = true;
          try { on = CH.isEnabled(d.id) !== false; } catch (e) { /* 判定失败按启用 */ }
          if (!on) return;
          d.tools.forEach(t => { if (t && t.name) push(t.name, (t.desc || '') + (d.name ? '（来自「' + d.name + '」）' : ''), t.parameters); });
        });
      } catch (e) { /* 插件未就绪 */ }
      return out.slice(0, 40);
    },

    /* ---------- 主流程 ---------- */
    stop() {
      if (this.abort) { try { this.abort.abort(); } catch (e) { /* 已断 */ } }
      this.running = false;
      this.setStage('idle');
      this.log('⏹ 已停止', 'warn');
    },

    async run(goal, opts) {
      opts = opts || {};
      goal = String(goal || '').trim();
      if (!goal) return { ok: false, error: '目标为空' };
      if (this.running) return { ok: false, error: '已经有一条在跑，先 stop' };
      const opt = this.optFor(opts.agent);
      if (!opt || !this.prov(opt)) return { ok: false, error: '没有可用模型（先去模型簇配一个）' };

      const cfg = this.cfg();
      const maxSteps = Number(opts.maxSteps || cfg.maxSteps) || 10;
      const maxParallel = Number(opts.maxParallel || cfg.maxParallel) || 2;

      this.running = true;
      this.abort = new AbortController();
      this.tasks = [];
      this.logs = [];
      this.runLog = [];
      this.tokens = 0;
      this.summary = '';
      this.goal = goal;
      this.by = opts.inherit || opts.by || '';
      this.startedAt = Date.now();
      this.endedAt = 0;
      this.setStage('planning');
      this.log('[目标] ' + goal, 'cmd');
      if (this.by) this.log('🎭 继承人设：' + this.by, 'dim');
      this.log('编排模型：' + opt.label, 'dim');
      this.log('工具集：' + this.tools().length + ' 个可用', this.tools().length ? 'dim' : 'err');
      this.log('执行模式：' + (this.modeFor(opt) === 'text'
        ? '文本指令（通道不转发 tools，由系统解析并执行）' : '原生工具调用'), 'dim');

      try {
        const plan = await this._plan(goal, opt);
        this.tasks = plan.map((t, i) => ({
          id: 't' + i, idx: i,
          title: t.title || ('任务 ' + (i + 1)),
          prompt: t.prompt || t.title || '',
          agent: t.agent || '',
          deps: Array.isArray(t.deps) ? t.deps.filter(n => Number.isInteger(n) && n >= 0 && n < plan.length) : [],
          status: 'pending', result: '', stream: '', ms: 0, tokens: 0, tools: 0, steps: 0,
        }));
        this.log('🧭 拆出 ' + this.tasks.length + ' 个任务');
        this.emit('tasks', this.tasks);
        this.setStage('running');
        await this._runAll(goal, opt, { maxSteps, maxParallel, inherit: this.by });
        if (this.abort.signal.aborted) throw Object.assign(new Error('stopped'), { name: 'AbortError' });

        this.setStage('summarizing');
        this.summary = await this._summarize(goal, opt);
        this.setStage('done');
        this.endedAt = Date.now();
        const ms = this.endedAt - this.startedAt;
        this.log('[完成] ' + (ms / 1000).toFixed(1) + 's · ' + (this.tokens / 1000).toFixed(1) + 'k tok', 'ok');
        /* 运行记录由系统落盘：不等模型、不占工具账本，失败也不影响这次运行的结果 */
        const rec = await this.writeRunLog(true, this.summary);
        return {
          ok: true, summary: this.summary, tasks: this.tasks, tokens: this.tokens, ms, by: this.by,
          logFile: (rec && rec.file) || '', logId: (rec && rec.id) || '',
        };
      } catch (e) {
        const abort = e && e.name === 'AbortError';
        this.setStage(abort ? 'idle' : 'error');
        this.endedAt = Date.now();
        if (!abort) this.log('[失败] ' + Util.errAdvice(e), 'err');
        await this.writeRunLog(false, '', abort ? '已停止' : ((e && e.message) || String(e)));
        return { ok: false, error: abort ? '已停止' : Util.errAdvice(e), tasks: this.tasks };
      } finally {
        this.running = false;
        this.emit('tasks', this.tasks);
        this.emit('hist');      // 一次运行落地了：让「工作」列表立刻多出一条，不用等重开页面
      }
    },

    async _plan(goal, opt) {
      const prov = this.prov(opt);
      const names = this.agents().map(a => a.name).join('、');
      const sys = (this.by ? this.personaOf(this.by) + '\n' : '')
        + '你是任务编排器。把 TA 的目标拆成 2~6 个可独立执行的任务。\n'
        + '只输出 JSON，不要解释，不要代码块标记：\n'
        + '{"tasks":[{"title":"短标题","prompt":"给执行者的完整说明","agent":"成员名","deps":[依赖的任务序号]}]}\n'
        + '规则：\n'
        + '1) prompt 必须自包含——执行者看不到这里，只能看到这段说明和依赖任务的结果；\n'
        + '2) 能并行的 deps 留空数组，有先后的写依赖序号（从 0 开始）；\n'
        + '3) agent 只能从这里选：' + names + '；\n'
        + '4) 不要安排需要人确认的步骤，所有任务必须在这次运行内完成；\n'
        + '5) 写进 prompt 的文件路径必须落在下面这些目录里，不确定具体文件就让执行者先列目录。\n\n'
        + this.envBlock();
      const r = await API.chatStream(prov, [
        { role: 'system', content: sys },
        { role: 'user', content: goal },
      ], { model: opt.model, temperature: 0.2, maxTokens: 2000, signal: this.abort.signal, firstByteMs: 90000, idleMs: 60000 });
      if (r && r.usage) this.tokens += Number(r.usage.total_tokens) || 0;
      const txt = String((r && r.content) || '');
      const plan = this.parseJson(txt);
      if (!plan || !Array.isArray(plan.tasks) || !plan.tasks.length) {
        throw new Error('编排者没有给出可用计划：' + txt.slice(0, 160));
      }
      return plan.tasks.slice(0, 8);
    },

    parseJson(txt) {
      let s = String(txt || '').trim();
      s = s.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
      const a = s.indexOf('{'), b = s.lastIndexOf('}');
      if (a < 0 || b <= a) return null;
      try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
    },

    /* 动态队列：每一轮都从 this.tasks 里重新取「依赖已满足的 pending」。
       这样运行中途往里面 push 任务，也会被自动接上执行（工作流的「添加框」靠它）。 */
    async _runAll(goal, opt, o) {
      let guard = 0;
      while (guard++ < 400) {
        if (this.abort.signal.aborted) throw Object.assign(new Error('stopped'), { name: 'AbortError' });
        const pend = this.tasks.filter(t => t.status === 'pending');
        if (!pend.length) break;
        const ready = pend.filter(t => t.deps.every(d => {
          const up = this.tasks[d];
          return !up || up.status === 'done';
        }));
        if (!ready.length) {
          /* 有 pending 但都不 ready：上游全都跑完/失败了才会走到这里，此时按跳过处理 */
          const busy = this.tasks.some(t => t.status === 'running');
          if (busy) { await new Promise(r => setTimeout(r, 300)); continue; }
          pend.forEach(t => { t.status = 'skip'; t.result = '上游未完成，已跳过'; });
          this.log('[跳过] 有任务因上游失败被跳过', 'warn');
          break;
        }
        const batch = ready.slice(0, Math.max(1, o.maxParallel));
        await Promise.all(batch.map(t => this._execTask(t, goal, opt, o)));
        this.emit('tasks', this.tasks);
      }
    },

    /* 泳道：按成员分组，形成「每个人一条工作流」 */
    lanes() {
      const by = {};
      const out = [];
      (this.tasks || []).forEach(t => {
        const k = t.agent || '未指派';
        if (!by[k]) { by[k] = { name: k, tasks: [] }; out.push(by[k]); }
        by[k].tasks.push(t);
      });
      out.forEach(l => {
        l.done = l.tasks.filter(t => t.status === 'done').length;
        l.all = l.tasks.length;
        l.running = l.tasks.some(t => t.status === 'running');
        l.model = (this.cfg().agentModels || {})[l.name] || '';
      });
      return out;
    },

    /* 成员各自的模型：空 = 跟随编排模型 */
    optForLane(agentName) {
      const m = (this.cfg().agentModels || {})[agentName];
      const opts = this.modelOptions();
      return (m && opts.find(o => o.key === m)) || this.optFor(agentName);
    },
    setAgentModel(agentName, key) {
      const c = this.cfg();
      const map = Object.assign({}, c.agentModels || {});
      if (key) map[agentName] = key; else delete map[agentName];
      this.save({ agentModels: map });
      this.emit('tasks', this.tasks);
    },

    /* 往工作流里加活：
       mode = 'serial' → 接在这条泳道最后一个任务后面（串行）
       mode = 'split'  → 让编排者把这句话拆成几个任务，作为新泳道并行（新增一条工作流） */
    async appendGoal(text, laneName, mode) {
      text = String(text || '').trim();
      if (!text) return { ok: false, error: '空目标' };
      const base = this.tasks.length;
      if (mode === 'split') {
        const opt = this.optFor(null);
        if (!opt) return { ok: false, error: '没有可用模型' };
        this.setStage('planning');
        const plan = await this._plan(text, opt);
        const added = plan.map((x, i) => ({
          id: 't' + (base + i), idx: base + i,
          title: x.title || ('任务 ' + (base + i + 1)),
          prompt: x.prompt || x.title || '',
          agent: x.agent || laneName || (this.agents()[0] && this.agents()[0].name) || '执行者',
          deps: Array.isArray(x.deps) ? x.deps.filter(n => Number.isInteger(n) && n >= 0 && n < plan.length).map(n => n + base) : [],
          status: 'pending', result: '', stream: '', ms: 0, tokens: 0, tools: 0, steps: 0,
        }));
        this.tasks.push(...added);
        this.log('[新增] 拆出 ' + added.length + ' 个任务，成为新的工作流分支', 'ok');
        this.emit('tasks', this.tasks);
        this.setStage(this.running ? 'running' : 'idle');
        if (!this.running) this.runPending();
        return { ok: true, added: added.length };
      }
      /* 串行：接在该泳道末尾（依赖它最后一个任务），没有泳道就新开一条 */
      const laneTasks = this.tasks.filter(t => (t.agent || '') === (laneName || ''));
      const last = laneTasks.length ? laneTasks[laneTasks.length - 1] : null;
      const t = {
        id: 't' + base, idx: base,
        title: text.length > 40 ? text.slice(0, 40) + '…' : text,
        prompt: text,
        agent: laneName || (this.agents()[0] && this.agents()[0].name) || '执行者',
        deps: last ? [last.idx] : [],
        status: 'pending', result: '', stream: '', ms: 0, tokens: 0, tools: 0, steps: 0,
      };
      this.tasks.push(t);
      this.log('[新增] 已接到「' + t.agent + '」末尾：' + t.title, 'ok');
      this.emit('tasks', this.tasks);
      if (!this.running) this.runPending();
      return { ok: true, added: 1 };
    },

    /* 只跑 pending 的（中途加任务时用）；已在跑就什么都不做，队列会自己接上 */
    async runPending() {
      if (this.running) return;
      const opt = this.optFor(null);
      if (!opt) { this.log('[失败] 没有可用模型', 'err'); return; }
      const cfg = this.cfg();
      const maxSteps = Number(cfg.maxSteps) || 10;
      const maxParallel = Number(cfg.maxParallel) || 2;
      this.running = true;
      /* 之前 stop 过的话 abort 已经是 aborted，必须换一个新的，否则新任务一启动就自杀 */
      if (!this.abort || this.abort.signal.aborted) this.abort = new AbortController();
      if (!this.goal) this.goal = this.tasks.map(t => t.title).join('；');
      this.setStage('running');
      try {
        await this._runAll(this.goal, opt, { maxSteps, maxParallel, inherit: this.by });
        if (!this.abort.signal.aborted) this.setStage('done');
      } catch (e) {
        if (!(e && e.name === 'AbortError')) this.log('[失败] ' + Util.errAdvice(e), 'err');
      } finally {
        this.running = false;
        this.emit('tasks', this.tasks);
      }
    },

    async _execTask(t, goal, opt, o) {
      t.status = 'running';
      t.startedAt = Date.now();
      t.stream = '';
      this.emit('tasks', this.tasks);
      const agents = this.agents();
      const agent = agents.find(a => a.name === t.agent) || agents[0] || { name: '执行者', role: '' };
      /* 成员可以有自己的模型（审阅者用小模型、执行者用大模型），没配就跟随编排模型 */
      opt = this.optForLane(agent.name) || opt;
      const run = (window.Octopus && Octopus.runStart)
        ? Octopus.runStart({ convId: 'cli', comp: agent.name }) : null;
      const deps = t.deps.map(d => {
        const up = this.tasks[d];
        return up ? ('【上游 ' + (d + 1) + ' · ' + up.title + '】\n' + String(up.result || '').slice(0, 6000)) : '';
      }).filter(Boolean).join('\n\n');
      const sys = (o.inherit ? this.personaOf(o.inherit) : '')
        + '你是「' + agent.name + '」，' + (agent.role || '按任务说明完成任务。') + '\n\n'
        + this.envBlock() + '\n'
        + '【项目目标】\n' + goal + '\n\n'
        + (deps ? '【依赖任务的结果】\n' + deps + '\n\n' : '')
        + '【你的任务】\n' + t.title + '\n' + t.prompt + '\n\n'
        + '【硬性规则】\n'
        + '1) 你的第一个动作必须是调用工具，不允许只回复计划、步骤、或者「好的/我将/开始…」这类开场白；\n'
        + '2) 每一步只做一件事，看到工具返回的真实内容再决定下一步；\n'
        + '3) 全部所需数据拿到之后，才用纯文本给结论与产出（文件路径、数字、清单）；\n'
        + '4) 工具报错就换一种做法重试（换工具、缩小范围、分段读），不允许在什么都没做的情况下宣布完成；\n'
        + '5) 绝不编造工具结果、文件内容或数字。\n'
        + '可用工具：' + (this.tools().map(x => x.function.name).join('、') || '（无）');
      const tools = this.tools();
      let final = '';
      let nudged = false;   // 第一次只回话不动手时，追加一句「现在就调工具」再给一次机会
      if (!tools.length) {
        t.status = 'error';
        t.result = '没有可用工具：本地工具没启用（设置 → AI → 本地工具），插件也没提供工具，worker 只能空谈';
        t.ms = Date.now() - t.startedAt;
        this.log('[失败] ' + t.title + '：工具集为空', 'err');
        this.emit('tasks', this.tasks);
        return;
      }
      /* 执行模式由系统决定：通道确认转发 tools 走原生，否则系统自己解析文本指令执行 */
      const mode = this.modeFor(opt);
      t.mode = mode;
      try {
        if (mode === 'text') {
          t.steps = 0;
          final = await this._textLoop(t, goal, opt, o, agent, tools);
        } else {
        const msgs = [{ role: 'system', content: sys }, { role: 'user', content: t.prompt || t.title }];
        for (let step = 0; step < o.maxSteps; step++) {
          if (this.abort.signal.aborted) throw Object.assign(new Error('stopped'), { name: 'AbortError' });
          /* 最后一步强制收尾：不然模型习惯性再探一轮，步数用尽后什么结论都没有，
             汇总层只能拿到空字符串，看上去像「跑完了但其实什么都没交」 */
          if (step === o.maxSteps - 1 && t.tools > 0) {
            msgs.push({ role: 'user', content: '这是最后一步：不要再调用任何工具，立刻用已经拿到的数据给出结论（数字、文件:行号、清单）。不确定的地方就写「未取到」，不要编。' });
          }
          const r = await API.chatStream(this.prov(opt), msgs, {
            model: opt.model, tools, temperature: 0.3, maxTokens: this.outTokens(opt),
            signal: this.abort.signal, firstByteMs: 90000, idleMs: 120000,
          }, (d) => {
            if (d && d.content) { t.stream += d.content; this.emit('stream', t); }
          });
          t.steps = step + 1;
          if (r && r.usage) {
            const tk = Number(r.usage.total_tokens) || 0;
            t.tokens += tk; this.tokens += tk;
          }
          const tcs = (r && r.tool_calls) || [];
          if (!tcs.length) {
            /* 模型只回了一段「我将…/开始…」的说明就停了：这在任务台是最常见的空转，
               追加一句明确的催办，把这一轮当成同一次执行继续，而不是直接收下这句话当产出 */
            if (!nudged && !t.finalNudge) {
              nudged = true; t.finalNudge = true;
              this.log('[督促] ' + t.title + '：模型只回话没动手，已要求立即调用工具', 'warn');
              msgs.push({ role: 'assistant', content: String((r && r.content) || '') });
              msgs.push({ role: 'user', content: '不要描述计划，也不要开场白。现在立刻调用工具开始执行：第一个动作应该是 file_list / file_read / py_run 中的一个。' });
              continue;
            }
            final = String((r && r.content) || '');
            break;
          }
          const assistantTc = tcs.map(tc => ({
            id: tc.id || Util.uid(), type: 'function',
            function: { name: tc.name, arguments: tc.arguments || '{}' },
          }));
          msgs.push({ role: 'assistant', content: (r && r.content) || null, tool_calls: assistantTc });
          for (let i = 0; i < tcs.length; i++) {
            let args = {};
            try { args = JSON.parse(tcs[i].arguments || '{}'); } catch (e) { args = {}; }
            const fix = this._argFix(t, tcs[i].name, args);
            if (fix) this.log('    （参数补全：' + fix + '）', 'dim');
            t.tools += 1;
            const out = await this._runTool(tcs[i].name, args, agent);
            this.log('[工具] [' + agent.name + '] ' + tcs[i].name + (t.title ? ' · ' + t.title : ''));
            if (tcs[i].name === 'file_write' && /^已写入/.test(String(out))) {
              t.wrote = true;
              t.files = t.files || [];
              if (args && args.path) { t.lastWrite = args.path; if (t.files.indexOf(args.path) < 0) t.files.push(args.path); }
            }
            const __out = String(out);
            msgs.push({ role: 'tool', tool_call_id: assistantTc[i].id, content: __out.slice(0, 14200) });
            /* 终端里给几行结果预览：卡住时能看出是工具报错还是模型没继续 */
            if (__out.length) {
              const rows = __out.replace(/\r/g, '').split('\n').filter(x => x.trim());
              if (rows.length > 1) {
                rows.slice(0, 8).forEach(r => this.log('    ' + r.slice(0, 180), 'dim'));
                if (rows.length > 8) this.log('    … 共 ' + rows.length + ' 行，其余已交给模型', 'dim');
              } else {
                this.log('    ' + rows.join(' ').slice(0, 300), 'dim');
              }
            }
          }
        }
        }
        /* 走原生模式但一次工具都没调起来（通道偷偷丢 tools / 模型不按格式）：
           不要就这么收下一个空答案，改用系统解析的文本指令再跑一遍 */
        if (mode === 'native' && t.tools === 0 && !t.retriedText) {
          t.retriedText = true;
          this.log('[回退] ' + t.title + '：原生工具没被调用，改用文本指令重试', 'warn');
          t.stream = ''; t.steps = 0; t.mode = 'text';
          final = await this._textLoop(t, goal, opt, o, agent, tools);
        }
        const txt = String(final || t.stream || '').trim();
        /* 闸门：没调过任何工具、又只给了开场白式的短回复 —— 这不是「完成」，
           必须标出来，否则汇总层会把「什么都没做」写成一份漂亮的空报告 */
        const talkOnly = t.tools === 0 && txt.length > 0 && txt.length < 400
          && /^(好的|收到|明白|我将|我会|我先|开始|正在|接下来)/.test(txt);
        if (!txt) {
          t.status = 'error';
          t.result = '没有产出（' + t.steps + ' 步、' + t.tools + ' 次工具）——可能没拿到工具或模型没按格式调用';
          this.log('[失败] ' + t.title + '：没有产出（0 内容）', 'err');
        } else if (talkOnly) {
          /* 分清两种「0 次工具」：真的只聊了两句，还是把动作写成了系统不认识的格式
             （DSML / 半截 JSON）——后者不是模型的错，是协议没接住，得说清楚 */
          const looksAct = /DSML/.test(txt) || /"tool"\s*:/.test(txt);
          t.status = 'error';
          t.result = (looksAct
            ? '[动作格式没被识别] 模型输出了工具调用但没有执行（' + (t.mode === 'text' ? '文本协议' : '原生协议') + '）：'
            : '只回了话、没有调用任何工具：') + txt.slice(0, 200);
          this.log('[失败] ' + t.title + '：' + (looksAct ? '动作格式未被识别' : '只说不做') + '（0 次工具）', 'err');
        } else {
          /* 任务描述里点名了要写某个文件，但整轮没有一次成功的 file_write：
             落盘是系统该保证的事，不能只凭模型说「已生成」就算完成 */
          /* 「要不要落盘」不能只看任务里出没出现路径：审阅/检查类任务也会点名文件，
             那样会被误判成「没写文件=失败」（第一次跑就踩了）。
             现在要求同时出现写入动词、且不是纯审阅口吻 */
          const pr = String(t.prompt || '');
          const hasPath = /[A-Za-z]:[\\/][^\n]*\.(html?|js|mjs|cjs|ts|tsx|jsx|css|scss|py|md|txt|json|jsonl|csv|tsv|log|svg|xml|ya?ml|sql|sh|ps1|bat|java|c|cpp|h|go|rs|php|rb)\b/i.test(pr);
          const hasWriteVerb = /(写入|写到|写入到|保存到|保存至|保存为|生成|创建|落盘|输出到|修复|补全|重写)/.test(pr);
          const reviewOnly = /(审阅|检查|审查|核对|验证|review)/.test(pr) && !/(写入|保存到|创建|生成)/.test(pr);
          /* 编排者常把「写文件 + 给结论」写进最后那个「给结论」任务的 prompt 里，
             结果报告任务因为「没落盘」被判失败——它本来就不该落盘，写文件是上游的事 */
          const reportOnly = /(给出结论|给结论|最终结论|总结|汇总|最终答复)/.test(String(t.title || ''))
            && !/(写入|保存到|创建|生成|重写)/.test(String(t.title || ''));
          const wantsFile = hasPath && hasWriteVerb && !reviewOnly && !reportOnly;
          /* 写了但没闭合（HTML 停在半句）同样算没做成，不能只看「有没有写过」 */
          if (t.files && t.files.length) {
            const roots2 = this._roots();
            for (const fp of t.files) {
              if (!/\.html?$/i.test(fp)) continue;
              try {
                const rd = await API.localRead(fp, roots2);
                if (rd && rd.ok && !/<\/html\s*>/i.test(String(rd.content || '').slice(-600))) t.incomplete = fp;
              } catch (e) { /* 读不到就不下结论 */ }
            }
          }
          const missing = (wantsFile && !t.wrote) || !!t.incomplete;
          t.result = (t.tools === 0 ? '[无工具调用] ' : '')
            + (t.incomplete ? '[未写完] 文件停在半句，缺少 </html>：' + t.incomplete + '。'
              : (wantsFile && !t.wrote ? '[未落盘] 任务要求写文件，但没有任何一次成功的 file_write。' : ''))
            + txt;
          t.status = missing ? 'error' : 'done';
          if (missing) this.log('[失败] ' + t.title + '：' + (t.incomplete ? '文件未闭合（停在半句）' : '要求写文件但没有落盘'), 'err');
        }
        if (run && Octopus.runEnd) {
          try { Octopus.runEnd(run.id, { status: 'ok', t: run.t, comp: agent.name, convId: 'cli', rounds: t.steps, tools: t.tools, tokens: t.tokens }); } catch (e) { }
        }
        this.log('[完成] ' + t.title + ' · ' + ((Date.now() - t.startedAt) / 1000).toFixed(1) + 's · ' + t.tools + ' 次工具', 'ok');
      } catch (e) {
        if (e && e.name === 'AbortError') {
          t.status = 'error'; t.result = '已停止';
          if (run && Octopus.runEnd) { try { Octopus.runEnd(run.id, { status: 'abort', t: run.t, comp: agent.name, convId: 'cli', rounds: t.steps, tools: t.tools }); } catch (er) { } }
          throw e;
        }
        t.status = 'error';
        t.result = '执行失败：' + Util.errAdvice(e);
        if (run && Octopus.runEnd) { try { Octopus.runEnd(run.id, { status: 'error', t: run.t, comp: agent.name, convId: 'cli', rounds: t.steps, tools: t.tools }); } catch (er) { } }
        this.log('[失败] ' + t.title + '：' + Util.errAdvice(e), 'err');
      } finally {
        t.ms = Date.now() - t.startedAt;
        this.emit('tasks', this.tasks);
      }
    },

    async _summarize(goal, opt) {
      const parts = this.tasks.map((t, i) =>
        '【任务 ' + (i + 1) + '：' + t.title + '】\n' + String(t.result || '（无产出）').slice(0, 2500)
      ).join('\n\n');
      const r = await API.chatStream(this.prov(opt), [
        { role: 'system', content: (this.by ? this.personaOf(this.by) + '\n' : '')
          + '你是任务编排者。把各 worker 的结果汇总成给 TA 的最终答复：先说结论，再列关键产出'
          + '（文件路径 / 命令结果 / 数据），最后列没做成的事和原因。不要复述过程，不要编造。'
          + '特别注意：标记 [无工具调用] 或明确写「没有产出 / 只回了话」的任务，必须在「没做成」里逐条列出，'
          + '不许把它们写成已完成，也不许替它们补内容。' },
        { role: 'user', content: '项目目标：' + goal + '\n\n各方结果：\n' + parts },
      ], { model: opt.model, temperature: 0.3, maxTokens: 3000, signal: this.abort.signal, firstByteMs: 90000, idleMs: 90000 });
      if (r && r.usage) this.tokens += Number(r.usage.total_tokens) || 0;
      this.log('📝 汇总完成', 'ok');
      return String((r && r.content) || '');
    },

    /* ---------- 运行记录：系统自己写 ----------
       这是系统能力，不是模型能力：模型有没有本地工具授权、通不通道转发 tools，都不影响它。
       每次运行结束，系统把「目标 / 计划 / 每一行输出 / 每个任务的结果与耗时」写成一份 Markdown，
       优先落到允许目录（允许目录第一条下 ChromeHeart-runs/），写不进磁盘就退回 localStorage，
       两条路都不经过模型、不占用工具账本。 */
    async writeRunLog(ok, summary, err) {
      const t0 = this.startedAt || Date.now();
      const d = new Date(t0);
      const pad = n => (n < 10 ? '0' + n : '' + n);
      const stamp = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
      const ms = (this.endedAt || Date.now()) - t0;
      const head = [
        '# 任务台运行记录',
        '',
        '- 时间：' + d.toLocaleString(),
        '- 结果：' + (ok ? '完成' : ('未完成' + (err ? '（' + err + '）' : ''))),
        '- 目标：' + String(this.goal || ''),
        '- 人设：' + (this.by || '不继承'),
        '- 耗时：' + (ms / 1000).toFixed(1) + 's · token ' + this.tokens,
        '- 任务：' + this.tasks.length + ' 个',
        '',
        '## 任务结果',
        '',
      ].join('\n');
      const taskLines = this.tasks.map(t =>
        '### #' + (t.idx + 1) + ' ' + t.title + '\n'
        + '- 状态：' + t.status + (t.mode ? ' · 模式：' + t.mode : '')
        + ' · 成员：' + (t.agent || '-')
        + ' · ' + ((t.ms / 1000).toFixed(1)) + 's'
        + ' · ' + (t.tools || 0) + ' 次工具\n'
        + (t.prompt ? '\n**任务说明**\n\n```\n' + String(t.prompt).slice(0, 1200) + '\n```\n' : '')
        + '\n**产出**\n\n' + String(t.result || '（无）').slice(0, 4000) + '\n'
      ).join('\n');
      const body = '## 执行流水\n\n```\n'
        + this.runLog.map(x => '[' + new Date(x.at).toLocaleTimeString() + '] ' + x.t).join('\n').slice(0, 60000)
        + '\n```\n\n## 最终答复\n\n' + String(summary || '（无）').slice(0, 8000) + '\n';
      const md = head + taskLines + '\n' + body;

      /* 先落本地：磁盘写不进去也有完整记录可查 */
      const KEY = 'ch.cli.runlogs';
      let arr = [];
      try { arr = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (e) { arr = []; }
      if (!Array.isArray(arr)) arr = [];
      const rec = {
        id: 'r' + Date.now().toString(36), at: t0, ms, ok: !!ok,
        goal: String(this.goal || '').slice(0, 200),
        by: this.by || '', tokens: this.tokens,
        tasks: this.tasks.map(t => ({ title: t.title, status: t.status, tools: t.tools || 0, mode: t.mode || '' })),
        summary: String(summary || '').slice(0, 1500),
        file: '',
      };
      arr.unshift(rec);
      arr = arr.slice(0, 50);

      /* 再落盘：系统直接写文件，不经过模型、不调用任何工具。
         注意：本地写接口不会帮你建子目录（报告能写成功是因为直接落在根目录），
         所以这里「先试子目录、失败就写到根目录」，保证日志一定有个位置。 */
      try {
        const lt = ((St().settings || {}).ai || {}).localTools || {};
        const roots = String(lt.roots || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
        const base = String(this.cfg().logRoot || roots[0] || '').replace(/[\\/]+$/, '');
        if (base) {
          const tries = [];
          const custom = String(this.cfg().logRoot || '').replace(/[\\/]+$/, '');
          if (custom) tries.push(custom + '\\run-' + stamp + '.md');
          tries.push(base + '\\ChromeHeart-runs\\run-' + stamp + '.md');
          tries.push(base + '\\ChromeHeart-run-' + stamp + '.md');
          let done = '';
          let lastErr = '';
          for (const path of tries) {
            let r = null;
            try { r = await API.localWrite(path, md, false, roots.length ? roots : [base]); }
            catch (e) { r = { ok: false, error: (e && e.message) || String(e) }; }
            if (r && r.ok) { done = path; rec.file = path; break; }
            lastErr = (r && r.error) || '未知';
          }
          if (done) this.log('[日志] 已写入 ' + done + '（' + Math.round(md.length / 1024) + 'KB）', 'ok');
          else this.log('[日志] 落盘失败（' + lastErr + '），已存在本地记录里', 'warn');
        } else {
          this.log('[日志] 没有可写目录（允许目录为空），只保留本地记录', 'warn');
        }
      } catch (e) {
        this.log('[日志] 落盘异常：' + ((e && e.message) || e), 'warn');
      }
      try { arr[0] = rec; localStorage.setItem(KEY, JSON.stringify(arr)); } catch (e) { /* 配额满也不影响 */ }
      return rec;
    },
    runLogs() {
      try {
        const a = JSON.parse(localStorage.getItem('ch.cli.runlogs') || '[]');
        return Array.isArray(a) ? a : [];
      } catch (e) { return []; }
    },
    /* 删一条运行记录（只删本地索引，不动已落盘的 .md 文件）。
       老记录可能没有 id，退回用 at 时间戳匹配，别让「删了没反应」再出现一次 */
    delRunLog(id, at) {
      try {
        const arr = this.runLogs().filter(x => {
          if (!x) return false;
          if (id) return String(x.id) !== String(id);
          return Number(x.at) !== Number(at);
        });
        localStorage.setItem('ch.cli.runlogs', JSON.stringify(arr));
      } catch (e) { /* 存储异常不影响界面 */ }
    },
    clearRunLogs() {
      try { localStorage.setItem('ch.cli.runlogs', '[]'); } catch (e) { }
    },

    /* ---------- 执行模式：原生 function calling / 文本指令协议 ----------
       很多中转会把 tools 丢掉，只回一段普通文本。能不能动手不该由通道决定，
       所以这里有一套「系统自己执行」的兜底：让模型把动作写成一行 JSON，
       系统解析后自己调用工具，再把结果回灌给它。两条路走的是同一批工具、同一本账。 */
    modeFor(opt) {
      const pr = ((this.cfg() || {}).probes || {})[opt && opt.key];
      return (pr && pr.ok) ? 'native' : 'text';
    },
    /* 扫出文本里所有平衡的 JSON 对象（含嵌套），字符串里的花括号不算 */
    jsonBlocks(s) {
      const out = []; let depth = 0, start = -1, inStr = false, esc = false;
      for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (inStr) {
          if (esc) esc = false;
          else if (c === '\\') esc = true;
          else if (c === '"') inStr = false;
          continue;
        }
        if (c === '"') { inStr = true; continue; }
        if (c === '{') { if (depth === 0) start = i; depth++; }
        else if (c === '}') {
          depth--;
          if (depth === 0 && start >= 0) { out.push(s.slice(start, i + 1)); start = -1; }
        }
      }
      return out;
    },
    /* 从一段回复里取出动作：{name, args}；取不到返回 null（那就是最终答案） */
    parseAct(txt) {
      const s = String(txt || '');
      const blocks = this.jsonBlocks(s);
      for (let i = blocks.length - 1; i >= 0; i--) {
        try {
          const j = JSON.parse(blocks[i]);
          if (!j || typeof j !== 'object') continue;
          const name = j.tool || j.name || j.tool_name || j.function;
          if (!name || typeof name !== 'string') continue;
          let args = j.args != null ? j.args : (j.arguments != null ? j.arguments : (j.parameters != null ? j.parameters : {}));
          if (typeof args === 'string') { try { args = JSON.parse(args) || {}; } catch (e) { args = {}; } }
          if (!args || typeof args !== 'object') args = {};
          return { name: String(name).trim(), args };
        } catch (e) { /* 不是合法 JSON，继续往前找 */ }
      }
      const m = /(?:^|\n)\s*(?:TOOL|工具)\s*[:：]\s*([A-Za-z0-9_.\-]+)/i.exec(s);
      if (m) {
        let args = {};
        const after = s.slice(m.index + m[0].length);
        const bb = this.jsonBlocks(after);
        if (bb.length) { try { args = JSON.parse(bb[0]) || {}; } catch (e) { args = {}; } }
        return { name: m[1], args };
      }
      return null;
    },
    /* ---- DSML 兜底协议 ----
       有些模型（DeepSeek 系）根本不按我们的 JSON 约定写，直接吐它自带的标记语言：
       <｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke name="file_write">
       <｜｜DSML｜｜ parameter name="args" string="false">{...}</｜｜DSML｜｜ parameter>
       </｜｜DSML｜｜ invoke></｜｜DSML｜｜ calls>
       竖线可能一条也可能两条；参数值可能是纯文本（string="true"）或一段 JSON（string="false"）。
       以前这种输出解析不出动作，整段被当成「最终答案」，对应文件一个字都没写。
       这里统一转成 [{name, args}]，和 JSON 协议走同一条执行链。 */
    parseDsml(txt) {
      const s = String(txt || '');
      if (s.indexOf('DSML') < 0) return [];
      const B = '[｜|]{1,3}';
      const openRe = new RegExp('<' + B + '\\s*DSML\\s*' + B + '\\s*invoke\\s+name\\s*=\\s*["\']([^"\']+)["\'][^>]*>', 'g');
      const marks = [];
      let m;
      while ((m = openRe.exec(s))) marks.push({ name: m[1], from: openRe.lastIndex });
      if (!marks.length) return [];
      const paramRe = new RegExp('<' + B + '\\s*DSML\\s*' + B + '\\s*parameter\\s+name\\s*=\\s*["\']([^"\']+)["\'][^>]*>([\\s\\S]*?)<\\/' + B + '\\s*DSML\\s*' + B + '\\s*parameter\\s*>', 'g');
      const out = [];
      for (let i = 0; i < marks.length; i++) {
        const end = i + 1 < marks.length ? marks[i + 1].from : s.length;
        const body = s.slice(marks[i].from, end);
        const args = {};
        let pm;
        paramRe.lastIndex = 0;
        while ((pm = paramRe.exec(body))) {
          const k = pm[1];
          let v = pm[2].replace(/^\r?\n/, '');
          const t = v.trim();
          /* args / arguments 里通常是一整段 JSON；其它参数也可能是 JSON 或裸文本 */
          if (k === 'args' || k === 'arguments') {
            try { const o = JSON.parse(t); if (o && typeof o === 'object') { Object.assign(args, o); continue; } } catch (e) { /* 裸文本 */ }
          }
          if (/^[\[{]/.test(t)) { try { args[k] = JSON.parse(t); continue; } catch (e) { /* 当文本 */ } }
          args[k] = v.replace(/\s+$/, '');
        }
        out.push({ name: marks[i].name, args });
      }
      return out;
    },
    /* 把 DSML 标记从正文里清掉，免得它们出现在最终答复/汇总里 */
    stripDsml(txt) {
      let s = String(txt || '');
      if (s.indexOf('DSML') < 0) return s;
      const B = '[｜|]{1,3}';
      s = s.replace(new RegExp('<' + B + '\\s*DSML\\s*' + B + '\\s*[a-zA-Z]+[^>]*>', 'g'), '');
      s = s.replace(new RegExp('<\\/' + B + '\\s*DSML\\s*' + B + '\\s*[a-zA-Z]+\\s*>', 'g'), '');
      return s.replace(/\n{3,}/g, '\n\n').trim();
    },
    /* 一次回复里的所有动作：先认 DSML，再认 JSON（一次可以带多个 invoke） */
    parseActions(txt) {
      const d = this.parseDsml(txt);
      if (d.length) return d;
      const one = this.parseAct(txt);
      return one ? [one] : [];
    },
    /* 给模型的工具签名（文本协议用）：name(必填, 可选?) — 说明 */
    toolSignature(tools) {
      return (tools || []).map(t => {
        const f = t.function || {};
        const pr = (f.parameters && f.parameters.properties) || {};
        const need = (f.parameters && f.parameters.required) || [];
        const ps = Object.keys(pr).map(k => k + (need.indexOf(k) >= 0 ? '' : '?')).join(', ');
        return '- ' + f.name + '(' + ps + ') ' + String(f.description || '').replace(/\s+/g, ' ').slice(0, 140);
      }).join('\n');
    },
    /* 环境事实：worker 不知道自己在哪、能碰哪里，就会去猜路径然后被拒。
       这里把「工作区 + 允许目录」直接写进系统提示，它第一步就知道该列哪个目录 */
    envBlock() {
      const c = this.cfg() || {};
      const ws = String(c.workspace || '').trim();
      const lt = ((St().settings || {}).ai || {}).localTools || {};
      const roots = String(lt.roots || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
      const list = roots.length ? roots.join('  |  ') : '（没有配置，读写都会被拒绝）';
      const first = roots[0] || '';
      let s = '【运行环境】\n';
      s += '当前工作区：' + (ws || first || '（未选择）') + '\n';
      s += '允许访问的目录：' + list + '\n';
      s += '所有文件路径必须是上面某个目录下的绝对路径（含子目录），越界会被系统直接拒绝。\n';
      s += '不知道文件在哪时，先用 file_list 列「当前工作区」这个目录，再按返回的真实名字一层层往下；'
         + '严禁凭印象拼路径（例如凭空写出 C:\\某项目\\app 这种）。\n';
      s += '要统计、搜索、批量处理大文件（几万字符以上），直接用 shell_exec（findstr / Select-String / grep）或 py_run 跑一段脚本，'
         + '不要整份 file_read——那样会被分段截断，既慢又容易数错；只有需要看具体某一段内容时才用 file_read + offset。\n';
      if (!lt.enable) s += '注意：本地工具当前未启用，读写会失败。\n';
      return s;
    },
    /* 文本指令循环：模型写 JSON → 系统执行 → 结果回灌。返回最终文本 */
    async _textLoop(t, goal, opt, o, agent, tools) {
      const sys = (o.inherit ? this.personaOf(o.inherit) : '')
        + '你是「' + agent.name + '」，' + (agent.role || '按任务说明完成任务。') + '\n\n'
        + this.envBlock() + '\n'
        + '【项目目标】\n' + goal + '\n\n'
        + '【你的任务】\n' + t.title + '\n' + t.prompt + '\n\n'
        + '【怎么动手】用下面两种格式之一调用工具（系统都认，一次只调一个，其余什么都不要写）：\n'
        + 'A) 一行 JSON：{"tool":"工具名","args":{...}}\n'
        + 'B) 如果你只有原生工具标记可用：<｜DSML｜ invoke name="工具名"><｜DSML｜ parameter name="args" string="false">{...}</｜DSML｜ parameter></｜DSML｜ invoke>\n'
        + '输出这行 JSON 后立刻停下，等系统把 [工具结果] 回给你，再决定下一步。\n'
        + '写大文件（HTML/长脚本）必须分段：单次输出有长度上限，一次吐整份会被截断、系统根本不会执行。'
        + '第一段 file_write 不写 append（约 100 行），之后每段 file_write 带 "append": true 续写 100 行左右，最后一段以 </html> 或文件结尾收束。\n'
        + '任务全部做完后，用「结束：」开头给出最终结论，并且不要再输出 JSON。\n'
        + '规则：第一个动作必须是调用工具，不许只写计划或开场白；工具报错就换做法重试；绝不编造结果。\n\n'
        + '【可用工具】\n' + this.toolSignature(tools);
      const msgs = [{ role: 'system', content: sys }, { role: 'user', content: t.prompt || t.title }];
      let final = '';
      let lastText = '';
      let nudged = false;
      let chunkNudge = 0;      // 「输出被截断」的纠正次数：教它分段写，而不是把半截 JSON 当结论
      for (let step = 0; step < o.maxSteps; step++) {
        if (this.abort.signal.aborted) throw Object.assign(new Error('stopped'), { name: 'AbortError' });
        if (step === o.maxSteps - 1 && t.tools > 0) {
          msgs.push({ role: 'user', content: '这是最后一步：不要再调用工具，直接用「结束：」开头给结论，用已经拿到的数据。' });
        }
        const r = await API.chatStream(this.prov(opt), msgs, {
          model: opt.model, temperature: 0.2, maxTokens: this.outTokens(opt),
          signal: this.abort.signal, firstByteMs: 90000, idleMs: 120000,
        }, (d) => { if (d && d.content) { t.stream += d.content; this.emit('stream', t); } });
        t.steps = step + 1;
        if (r && r.usage) {
          const tk = Number(r.usage.total_tokens) || 0;
          t.tokens += tk; this.tokens += tk;
        }
        const txt = String((r && r.content) || '').trim();
        const truncated = !!(r && r.finish === 'length');
        const acts = this.parseActions(txt);
        const act = acts[0] || null;
        if (!act && (truncated || /"tool"\s*:/.test(txt) || /^\s*\{/.test(txt) || /DSML/.test(txt))) {
          /* 半截 JSON：模型想把整份文件塞进一次调用，撞上输出上限被切断。
             以前这段残缺 JSON 会被当成「最终产出」收走——文件其实一个字都没写。
             这里给两次明确纠正：分段写。 */
          if (chunkNudge < 2 && step < o.maxSteps - 1) {
            chunkNudge++;
            this.log('[截断] ' + t.title + '：动作 JSON 被输出上限切断（' + (truncated ? 'finish=length' : '括号不闭合') + '），系统没有执行，已要求分段写', 'warn');
            msgs.push({ role: 'assistant', content: txt.slice(0, 1200) });
            msgs.push({ role: 'user', content: '上一段没执行：工具调用被输出长度切断了（JSON/DSML 括号不闭合）。写大文件请分段，每段只输出一次调用：\n'
              + '1) 第一次 file_write：只写开头约 100 行，路径照旧，不要带 append；\n'
              + '2) 之后每次 file_write：同样路径 + "append": true，追加下一段约 100 行；\n'
              + '3) 最后一段写到 </html> 结束。\n'
              + '现在从第一段开始。' });
            continue;
          }
        }
        if (!act) {
          /* 没解析出动作：要么是最终答案，要么是模型又在写计划。给一次明确的改正机会 */
          const looksPlan = /^(好的|收到|明白|我将|我会|我先|开始|正在|接下来|计划)/.test(txt) || txt.length < 120;
          if (!nudged && looksPlan && step < o.maxSteps - 1) {
            nudged = true;
            this.log('[督促] ' + t.title + '：没有给出工具指令，已要求只输出 JSON', 'warn');
            msgs.push({ role: 'assistant', content: txt || '（空）' });
            msgs.push({ role: 'user', content: '只回一次工具调用，不要任何说明文字。格式二选一：{"tool":"工具名","args":{...}} 或 <｜DSML｜ invoke name="工具名"><｜DSML｜ parameter name="args" string="false">{...}</｜DSML｜ parameter></｜DSML｜ invoke>' });
            continue;
          }
          /* 半截 JSON 无论如何不能当结论交上去：明确标「没执行」，
             否则汇总层会把它当成产出，读起来像「给了代码」其实文件不存在 */
          if (/"tool"\s*:/.test(txt)) {
            final = '[未执行的动作 · 输出被切断] 文件没有写入。原始片段：' + txt.slice(0, 160);
            break;
          }
          final = this.stripDsml(txt);
          break;
        }
        /* 一条回复里可能带多个动作（DSML 的 <calls> 就是这样）：按顺序全跑掉，
           总比每个动作单占一步、几步就把 maxSteps 耗光强 */
        msgs.push({ role: 'assistant', content: txt });
        for (const a of acts) {
          t.tools += 1;
          const fix = this._argFix(t, a.name, a.args);
          this.log('[文本工具] [' + agent.name + '] ' + a.name + (fix ? '（' + fix + '）' : ''));
          const out = await this._runTool(a.name, a.args, agent);
          if (a.name === 'file_write' && /^已写入/.test(String(out))) {
            t.wrote = true;
            t.files = t.files || [];
            if (a.args && a.args.path) { t.lastWrite = a.args.path; if (t.files.indexOf(a.args.path) < 0) t.files.push(a.args.path); }
          }
          /* 工具输出常常是几十行：只压成一行 140 字，等于什么都没看见。
             多行就按行铺开前几行，剩下的折起来并说清楚「完整结果已回给模型」 */
          const raw = String(out == null ? '' : out).replace(/\r/g, '');
          const rows = raw.split('\n').filter(x => x.trim());
          if (rows.length > 1) {
            rows.slice(0, 8).forEach(r => this.log('    ' + r.slice(0, 180), 'dim'));
            if (rows.length > 8) this.log('    … 共 ' + rows.length + ' 行，其余已交给模型', 'dim');
          } else {
            this.log('    ' + raw.replace(/\s+/g, ' ').slice(0, 300), 'dim');
          }
          msgs.push({ role: 'user', content: '[工具结果 ' + a.name + ']\n' + String(out).slice(0, 14200) });
        }
        lastText = txt;
      }
      /* 步数用尽还差一个结尾：如实标出来，别让中间那段 JSON 被当成结论 */
      if (!final) final = lastText ? ('[步数用尽] ' + String(lastText).slice(0, 600)) : '';
      return this.stripDsml(final);
    },

    /* 参数补全：模型经常「接着上一次的文件继续写」却只给 content、不给 path，
       或者把 py_run 的代码塞进 source/script/内容字段。这一类调用必然失败、
       白白烧掉一步，还要等它自己发现——这里按常识补默认值，返回补了什么 */
    _argFix(t, name, args) {
      if (!args || typeof args !== 'object') return '';
      const note = [];
      if (name === 'file_write') {
        const p = String(args.path || '').trim();
        if (!p && t && t.lastWrite) { args.path = t.lastWrite; note.push('沿用上次 path'); }
        if (args.content == null) {
          if (args.text != null) { args.content = args.text; note.push('content←text'); }
          else if (args.body != null) { args.content = args.body; note.push('content←body'); }
          else if (args.data != null) { args.content = args.data; note.push('content←data'); }
        }
        if (typeof args.append === 'string') args.append = /^(true|1|yes|是)$/i.test(args.append);
      }
      if (name === 'py_run' && !args.code) {
        const alt = args.source || args.script || args.content || args.cmd;
        if (alt) { args.code = alt; note.push('code←' + (args.source ? 'source' : args.script ? 'script' : args.content ? 'content' : 'cmd')); }
      }
      if (name === 'shell_exec' && !args.command) {
        const alt = args.cmd || args.code || args.script;
        if (alt) { args.command = alt; note.push('command←' + (args.cmd ? 'cmd' : 'code')); }
      }
      if (name === 'file_read' && !args.path && t && t.lastWrite) { args.path = t.lastWrite; note.push('沿用上次 path'); }
      return note.join('，');
    },

    async _runTool(name, args, agent) {
      const pseudo = { id: 'cli-' + (agent.name || 'worker'), name: agent.name || 'worker', localTools: true };
      let gate = null;
      if (window.Octopus && Octopus.grant) {
        try { gate = Octopus.grant({ who: pseudo.name, comp: pseudo, action: name, args, convId: 'cli' }); } catch (e) { gate = null; }
      }
      if (gate && gate.ok === false) {
        this.record(name, args, 'deny', gate, 0);
        return '【系统拒绝】' + (gate.reason || '这次调用不被允许');
      }
      const t0 = Date.now();
      let out = '';
      try {
        const roots = String((((St().settings || {}).ai || {}).localTools || {}).roots || '')
          .split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        if (name === 'file_read') {
          const r = await API.localRead(args.path || '', roots);
          if (!r.ok) { out = '读取失败：' + (r.error || ''); }
          else {
            const all = String(r.content || '');
            const off = Math.max(0, Number(args.offset) || 0);
            const lim = Math.min(40000, Math.max(500, Number(args.limit) || 12000));
            const seg = all.slice(off, off + lim);
            const tail = off + seg.length;
            out = tail < all.length
              ? seg + '\n\n[本段 ' + (off + 1) + '-' + tail + ' 字符，全文 ' + all.length + ' 字符；继续读用 offset=' + tail + ']'
              : seg;
          }
        } else if (name === 'file_write') {
          const body = args.content == null ? '' : String(args.content);
          /* 参数被截断时 JSON.parse 会退化成 {}，这里再写一次就等于「用空内容把文件清掉」。
             宁可明确拒绝，也不能悄悄毁掉已写好的前几段 */
          if (!String(args.path || '').trim()) out = '写入失败：缺少 path';
          else if (!body.length) out = '写入失败：content 是空的（多半是上一次输出被长度上限截断）。大文件请分段：先写 100 行，之后带 "append": true 续写';
          else {
            const r = await API.localWrite(args.path, body, !!args.append, roots);
            out = r.ok ? '已写入 ' + r.bytes + ' 字节：' + args.path : '写入失败：' + (r.error || '');
            /* 分段写的最后一刀经常「差一点点」：模型以为写完了，其实停在半句。
               落盘成功不等于文件完整——这里当场看一眼结尾，没闭合就让它接着 append */
            if (r.ok && /\.(html?|htm)$/i.test(String(args.path))) {
              try {
                const chk = await API.localRead(args.path, roots);
                if (chk && chk.ok) {
                  const tail = String(chk.content || '').slice(-400);
                  if (!/<\/html\s*>/i.test(tail)) {
                    out += '\n（文件尚未写完：结尾没有 </html>，现在 ' + r.bytes + ' 字节。请继续用 file_write + "append": true 追加剩余部分，直到 </html> 结束）';
                  }
                }
              } catch (e) { /* 自检失败不影响写入本身 */ }
            }
          }
        } else if (name === 'file_list') {
          /* 模型经常忘了自己在哪：不给路径就默认从当前工作区开始列 */
          const ws = String((this.cfg() || {}).workspace || '').trim() || roots[0] || '';
          const r = await API.localList(args.path || ws, roots);
          out = r.ok ? ((r.entries || []).map(e => (e.dir ? e.name + '\\' : '· ' + e.name)).join('\n') || '（空目录）') : '列目录失败：' + (r.error || '');
        } else if (name === 'shell_exec') {
          const r = await API.localShell(args.command || '', args.timeout || 120);
          out = r.ok ? ((r.stdout || '') + (r.stderr ? '\n[stderr] ' + r.stderr : '')) : '执行失败：' + (r.error || '');
        } else if (name === 'py_run') {
          if (!String(args.code || '').trim()) out = '执行失败：code 是空的（这次调用没带代码）。请把完整 Python 代码放进 code 字段再调一次';
          else {
            const r = await API.localPy(args.code, args.timeout || 120);
            out = r.ok ? ((r.stdout || '') + (r.stderr ? '\n[stderr] ' + r.stderr : '')) : '执行失败：' + (r.error || '');
          }
        } else {
          out = await CH.execTool(name, args);
        }
      } catch (e) {
        out = '工具调用失败：' + ((e && e.message) || e);
      }
      const ms = Date.now() - t0;
      const bad = /失败|出错|不可用|没有权限|不在允许目录|工具调用失败/.test(String(out).slice(0, 120));
      this.record(name, args, bad ? 'error' : 'allow', gate, ms);
      return out;
    },
    record(name, args, decision, gate, ms) {
      if (!(window.Octopus && Octopus.record)) return;
      try {
        Octopus.record({
          who: this.by || 'CLI', compId: 'cli', action: name,
          target: Octopus.targetOf ? Octopus.targetOf(args, name) : '',
          decision, rule: (gate && gate.rule) || '', reason: (gate && gate.reason) || '',
          ms, convId: 'cli',
        });
      } catch (e) { /* 记账失败不影响任务 */ }
    },

    /* 分工树：给 CLI 的 tree 命令用 */
    treeText() {
      if (!this.tasks.length) return '（还没有任务）';
      return this.tasks.map(t => {
        const st = { pending: '等待', running: '执行中', done: '完成', error: '失败', skip: '跳过' }[t.status] || '等待';
        const dur = t.ms ? (' ' + (t.ms / 1000).toFixed(1) + 's') : '';
        const dep = t.deps.length ? (' 依赖#' + t.deps.map(d => (d + 1)).join(',')) : '';
        return '#' + (t.idx + 1) + ' [' + st + '] ' + (t.agent || '未指派') + ' - ' + t.title
          + dur + (t.tools ? (' ' + t.tools + '次工具') : '')
          + (t.mode === 'text' ? ' 文本执行' : '') + dep;
      }).join('\n');
    },
  };

  /* ===== 终端界面 ===== */
  Pages.Cli = {
    data() {
      return {
        lines: [], input: '', busy: false, stage: 'idle',
        tasks: [], hist: [], histIdx: -1, treeOn: true, modelKey: '', agentsCache: [],
        /* 配置版本号：ENG.cfg() 每次从 localStorage 现读，本身没有响应性。
           任何改配置的动作 bump 一次，读配置的 computed 才会重算，下拉里的 ✓ 和名字才会跟着变 */
        cfgRev: 0,
        /* 图形化操作：角色继承 = 下拉，先拆解 = 开关。命令仍然可用，但不是必须的 */
        who: '', planMode: false,
        /* 工作区：左侧资源管理器 + 底部「中途加活」 */
        resOn: true, resRoots: [], resRoot: '', resTree: [], resLoading: false,
        resDead: {}, resErr: '', resTrunc: false, agentPanel: false,
        wsInput: '', agentPop: false, resRail: false, wsSet: false, wsRestore: true, wsDefPath: '',
        preview: '', previewName: '', previewText: '',
        addText: '', addLane: '', addMode: 'serial',
        view: 'lanes',
        menu: '', homeOn: false, menuX: 0, menuY: 0, menuDown: false, history: [],
        pv: { open: false, kind: '', name: '', path: '', src: '', text: '', err: '', info: '' },
        dirOpen: false, dirPath: '', dirSubs: [],
        /* 工作台三栏：上拉框（0/1/2 级）、思考、拼图、栏位开关 */
        pop: '', popX: 0, popY: 0, popW: 180, popUp: true,
        sub: '', subX: 0, subY: 0, subW: 220,
        sub2: '', sub2X: 0, sub2Y: 0, sub2W: 220,
        think: { global: '中', audit: '中', split: '中', exec: '中' },
        lpOff: false, rpOff: false, trayOff: false, dragId: '', histId: '',
        /* 上一单的结果：失败时在结论正文左下角给一个「重做」，原样重跑同一个目标 */
        redo: null,
        /* 台账/运次/运行记录这类「翻出来看」的视图：和任务流水共用一屏，
           有这个标记才显示关闭钮，免得用户在里面出不来 */
        logView: false,
      };
    },
    computed: {
      modelOptions() { return ENG.modelOptions(); },
      /* 上一次「探测模型」的结果：{ key: {ok, detail, at} }，用来在下拉里标 ✓ / ✗ */
      /* 这两个都读 localStorage，没有自己的响应性：靠 cfgRev 建立依赖 */
      probes() { this.cfgRev; return (ENG.cfg() || {}).probes || {}; },
      cfg0() { this.cfgRev; return ENG.cfg() || {}; },
      doneCount() { return this.tasks.filter(t => t.status === 'done').length; },
      /* 首页：还没任务，或者用户主动点了「新建」 */
      showHome() { return !this.tasks.length || this.homeOn; },
      wsName() {
        const p = String(this.resRoot || '');
        const seg = p.split(/[\\/]/).filter(Boolean);
        return seg.length ? seg[seg.length - 1] : '工作区';
      },
      modelShort() {
        const o = this.modelOptions.find(x => x.key === this.modelKey);
        if (!o) return '选择模型';
        const t = String(o.label).split('/').pop().trim();
        return t.length > 18 ? t.slice(0, 18) + '…' : t;
      },
      modeLabel() { return this.planMode ? '只拆解' : '并行执行'; },
      menuStyle() { return { left: this.menuX + 'px', top: this.menuY + 'px' }; },
      /* 只显示真的能打开的根：服务端会过滤日志/备份目录，把它们列出来只是噪音 */
      usableRoots() { return this.resRoots.filter(r => !this.resDead[r]); },
      /* 底部「加到哪」的选项：有泳道就列泳道（带进度），没有就列成员——否则下拉是空的，看着像点不开 */
      laneChoices() {
        const ls = this.lanes.map(l => ({ name: l.name, label: l.name + '  ' + l.done + '/' + l.all }));
        if (ls.length) return ls;
        return (this.agentsCache || []).map(a => ({ name: a.name, label: a.name }));
      },
      deadRoots() { return this.resRoots.filter(r => !!this.resDead[r]); },
      agentModelsSummary() {
        const m = this.cfg0.agentModels || {};
        const n = Object.keys(m).length;
        return n ? (n + ' 个已指定') : '都跟随编排';
      },
      lanes() {
        /* 依赖 tasks：引擎是纯 JS 对象，Vue 观察不到；带上长度/完成数让计算属性跟着重算 */
        const _sig = (this.tasks || []).length + ':' + (this.tasks || []).filter(t => t.status === 'done').length;
        return ENG.lanes();
      },
      companions() { return (St().companions || []).filter(c => !c.ghost); },
      prompt() { return this.busy ? '…' : '>'; },
      treeText() { return this.treeOn ? ENG.treeText() : ''; },
      stageText() {
        return { idle: '就绪', planning: '拆任务', running: '执行中', summarizing: '汇总', done: '完成', error: '出错' }[this.stage] || this.stage;
      },
      popS() {
        return {
          left: this.popX + 'px', top: this.popY + 'px', minWidth: this.popW + 'px',
          zIndex: 150,
          transform: this.popUp ? 'translateY(-100%)' : 'none',
        };
      },
      subS() { return { left: this.subX + 'px', top: this.subY + 'px', minWidth: this.subW + 'px', zIndex: 160 }; },
      sub2S() { return { left: this.sub2X + 'px', top: this.sub2Y + 'px', minWidth: this.sub2W + 'px', zIndex: 170 }; },
      roleRows() {
        return [{ k: 'audit', n: '审计模型' }, { k: 'split', n: '拆分模型' }, { k: 'exec', n: '执行模型' }];
      },
    },
    mounted() {
      ENG.on((type, payload) => {
        if (type === 'line') this.push(payload.t, payload.k);
        else if (type === 'stage') this.stage = payload;
        else if (type === 'tasks') this.tasks = (payload || []).slice();
        else if (type === 'hist') this.loadHistory();
        else if (type === 'stream') {
          const t = payload;
          const hit = t && this.tasks.find(x => x.id === t.id);
          if (hit) hit.stream = t.stream;
        }
      });
      this.stage = ENG.stage;
      this.modelKey = ENG.cfg().modelKey || (this.modelOptions[0] && this.modelOptions[0].key) || '';
      this.agentsCache = ENG.agents().slice();
      try { this.think = Object.assign({ global: '中', audit: '中', split: '中', exec: '中' }, ENG.cfg().think || {}); } catch (e) { /* 旧配置 */ }
      this.banner();
      /* 切走再回来：引擎可能还在跑，把已有输出接上，别让界面像断线 */
      this.busy = !!ENG.running;
      /* 默认继承当前会话的角色：从聊天页跳过来时，多半就是想让她带人设去干这活 */
      try {
        const st = St();
        const cv = (st.conversations || []).find(c => c.id === st.activeConvId);
        const id = cv ? ((Array.isArray(cv.memberIds) && cv.memberIds[0]) || cv.companionId || '') : '';
        const c = id ? (St().companions || []).find(x => x.id === id) : null;
        this.who = c ? c.name : '';
      } catch (e) { /* 忽略 */ }
      if (ENG.logs.length) {
        this.push('（接上次输出，最近 ' + Math.min(120, ENG.logs.length) + ' 行）', 'dim');
        ENG.logs.slice(-120).forEach(l => this.push(l));
      }
      const c0 = ENG.cfg() || {};
      this.wsRestore = c0.wsRestore !== false;
      this.wsDefPath = String(c0.workspace || '');
      this.resInit();
      this.loadHistory();
      /* 泳道实时刷新：引擎是纯 JS 对象，Vue 观察不到它的内部变化，
         这里按拍拉取快照（浅拷贝触发重算），执行中 400ms、空闲时停 */
      this._live = setInterval(() => {
        if (ENG.running || this.busy) {
          this.tasks = (ENG.tasks || []).map(t => Object.assign({}, t));
        }
      }, 400);
      this.$nextTick(() => { this.focus(); if (!this.addLane) this.addLane = (this.laneChoices[0] && this.laneChoices[0].name) || ''; });
    },
    beforeUnmount() { ENG.on(null); if (this._live) clearInterval(this._live); },
    methods: {
      /* 菜单贴在触发按钮上方：位置由按钮实际坐标算，不再固定一个角落 */
      openMenu(name, ev) {
        if (this.menu === name) { this.menu = ''; return; }
        const el = ev && ev.currentTarget;
        const r = el ? el.getBoundingClientRect() : { left: 40, top: 300 };
        const w = (name === 'model' || name === 'people') ? 320 : 264;
        this.menuX = Math.max(8, Math.min(r.left, window.innerWidth - w - 12));
        /* 按钮在上半屏 → 菜单向下弹；在下半屏（底部输入栏）→ 向上弹。
           这样任何位置的按钮都不会把菜单顶出屏幕 */
        this.menuDown = r.top < 300;
        this.menuY = this.menuDown ? (r.bottom + 8) : (r.top - 8);
        this.menu = name;
        if (name === 'people') this.agentsCache = ENG.agents().slice();
        if (name === 'lane') this.loadHistory();
      },
      closeMenus() { this.menu = ''; this.agentPop = false; },
      /* 底部输入栏：没有任务 = 起一单（拆解并行）；有任务 = 中途加活 */
      compose() {
        const txt = String(this.input || '').trim();
        if (!txt) return;
        this.input = '';
        this.logView = false;
        if (!ENG.tasks.length) { this.doRun(txt, this.who); return; }
        this.addText = txt;
        this.submitAdd();
      },
      loadHistory() { this.history = ENG.runLogs(); },
      /* 删一条历史：先确认（不可撤销），再从本地索引里摘掉；正在看的那条被删就退回新工作 */
      async delHist(h) {
        const ok = await this.$confirm('删除这条历史记录？\n「' + String((h && h.goal) || '(无目标)').slice(0, 40) + '」\n只删本地索引，已落盘的日志文件不受影响。');
        if (!ok) return;
        ENG.delRunLog(h.id, h.at);
        this.history = ENG.runLogs();
        if (this.histId === h.id) {
          this.histId = '';
          this.lines = [];
          this.banner();
        }
        this.$toast('已删除');
      },
      async clearHist() {
        const ok = await this.$confirm('清空全部 ' + this.history.length + ' 条历史记录？只删本地索引，已落盘的日志文件不受影响。');
        if (!ok) return;
        ENG.clearRunLogs();
        this.history = [];
        this.histId = '';
        this.$toast('历史已清空');
      },
      histTime(h) {
        const d = new Date(h.at || Date.now());
        const p = n => (n < 10 ? '0' + n : '' + n);
        return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
      },
      openHist(h) {
        this.logView = true;
        this.push('— 历史运行 · ' + new Date(h.at).toLocaleString() + ' —', 'head');
        this.push('目标：' + (h.goal || '(无)'), 'log');
        this.push('结果：' + (h.ok ? '完成' : '未完成') + ' · ' + (h.tasks || []).length + ' 任务 · ' + (h.tokens || 0) + ' tok', 'log');
        (h.tasks || []).forEach((t, i) => this.push('  #' + (i + 1) + ' [' + t.status + '] ' + t.title + (t.tools ? ' · ' + t.tools + '次工具' : '')));
        if (h.file) this.push('日志：' + h.file, 'dim');
        if (h.summary) this.push(String(h.summary).slice(0, 800), 'dim');
        this.view = 'term';
        this.menu = '';
      },
      wsPick(r) { this.menu = ''; this.wsInput = r; this.wsGo(); },
      pickModelKey(k) {
        this.menu = '';
        this.modelKey = k;
        ENG.save({ modelKey: k });
        this.cfgRev++;
        this.push('[模型] ' + ((this.modelOptions.find(o => o.key === k) || {}).label || k), 'ok');
      },
      goHome() { this.homeOn = true; this.input = ''; this.menu = ''; },
      /* ===== 工作区资源管理器 ===== */
      /* 按扩展名给一个小色块标签，扫一眼就能分出 js / md / 图片 */
      ftype(name) {
        const m = /\.([A-Za-z0-9]+)$/.exec(String(name || ''));
        const e = m ? m[1].toLowerCase() : '';
        if (['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx'].indexOf(e) >= 0) return 'js';
        if (['md', 'markdown'].indexOf(e) >= 0) return 'md';
        if (['json', 'jsonl'].indexOf(e) >= 0) return 'json';
        if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'ico', 'svg', 'tif', 'tiff', 'psd'].indexOf(e) >= 0) return 'img';
        if (['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac', 'wma', 'opus', 'aiff'].indexOf(e) >= 0) return 'aud';
        if (['mp4', 'mkv', 'mov', 'avi', 'webm', 'flv', 'wmv', 'm4v', 'ts'].indexOf(e) >= 0) return 'vid';
        if (['css', 'scss', 'less'].indexOf(e) >= 0) return 'css';
        if (['html', 'htm', 'vue'].indexOf(e) >= 0) return 'html';
        if (['py'].indexOf(e) >= 0) return 'py';
        if (['exe', 'dll', 'msi', 'bat', 'cmd', 'ps1'].indexOf(e) >= 0) return 'exe';
        if (['pdf'].indexOf(e) >= 0) return 'pdf';
        if (['zip', 'rar', '7z', 'gz', 'tar', 'xz'].indexOf(e) >= 0) return 'zip';
        if (['doc', 'docx', 'rtf', 'odt'].indexOf(e) >= 0) return 'doc';
        if (['xls', 'xlsx', 'csv'].indexOf(e) >= 0) return 'sheet';
        if (['ppt', 'pptx'].indexOf(e) >= 0) return 'ppt';
        if (['lnk', 'url', 'webloc'].indexOf(e) >= 0) return 'lnk';
        if (['ttf', 'otf', 'woff', 'woff2'].indexOf(e) >= 0) return 'font';
        if (['db', 'sqlite', 'db3'].indexOf(e) >= 0) return 'db';
        if (['txt', 'log', 'ini', 'conf', 'yml', 'yaml', 'toml', 'env', 'cfg'].indexOf(e) >= 0) return 'txt';
        return 'file';
      },
      ftxt(name) {
        const t = this.ftype(name);
        return {
          js: 'JS', md: 'MD', json: '{}', img: 'IMG', css: 'CSS', html: '<>', py: 'PY',
          exe: 'EXE', aud: '♪', vid: '▶', pdf: 'PDF', zip: 'ZIP', doc: 'DOC', sheet: 'XLS', ppt: 'PPT',
          lnk: '↗', font: 'Aa', db: 'DB', txt: 'TXT', file: '·',
        }[t] || '·';
      },
      isUnder(r) {
        const p = String(this.resRoot || '').toLowerCase();
        const b = String(r || '').toLowerCase().replace(/[\\/]+$/, '');
        return !!p && (p === b || p.indexOf(b + '\\') === 0 || p.indexOf(b + '/') === 0);
      },
      /* 打开工作区路径（可以是允许目录里的任意子目录） */
      async wsGo() {
        const v = String(this.wsInput || '').trim().replace(/[\\/]+$/, '');
        if (!v) return;
        if (!/^[A-Za-z]:/.test(v) && !/^\\\\/.test(v)) {
          this.resErr = '要写绝对路径，例如 C:\\ChromeHeart\\app';
          return;
        }
        this.resErr = '';
        this.resTree = [];
        this.resRoot = v;
        this.preview = ''; this.previewName = ''; this.previewText = '';
        await this.resList(v, 0);
        if (this.resErr) return;
        this.saveWorkRoot(v);
      },
      saveWorkRoot(v) { ENG.save({ workspace: v }); },
      async saveWsSet() {
        const v = String(this.wsDefPath || '').trim().replace(/[\\/]+$/, '');
        ENG.save({ workspace: v, wsRestore: !!this.wsRestore });
        this.wsSet = false;
        if (v) { this.wsInput = v; await this.wsGo(); }
        else { this.push('[工作区] 已保存（默认路径为空，下次打开用第一个允许目录）', 'ok'); }
      },
      async wsGo2() {
        const first = this.usableRoots[0];
        if (first) { this.wsInput = first; await this.wsGo(); }
      },
      shortPath(p) {
        return String(p || '').replace(/^[A-Za-z]:\\Users\\[^\\]+\\?/, '~\\') || p;
      },
      /* 每个允许目录先探一次：服务端会过滤掉日志/备份类目录，
         打不开的就标灰，别让人点了以为坏了 */
      async resInit() {
        const lt = (((St().settings || {}).ai || {}).localTools) || {};
        this.resRoots = String(lt.roots || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
        if (!this.resRoots.length) { this.resErr = '没配允许目录（配置中心 → 本地能力）'; return; }
        const cfg = ENG.cfg() || {};
        const saved = cfg.wsRestore === false ? '' : String(cfg.workspace || '');
        const start = saved || this.resRoots[0];
        /* 先把起点目录打开，别让用户对着空气等探测；其余目录的可用性后台跑 */
        if (start) { this.wsInput = start; this.resPickRoot(start); }
        const dead = {};
        for (const r of this.resRoots) {
          if (r === start) continue;
          try {
            const j = await API.localList(r, this.resRoots);
            if (!j.ok) dead[r] = (j.error || '打不开');
          } catch (e) { dead[r] = (e && e.message) || '打不开'; }
        }
        this.resDead = dead;
        if (start && this.resErr) {
          const alt = this.resRoots.find(r => !dead[r] && r !== start);
          if (alt) { this.wsInput = alt; this.resPickRoot(alt); }
        }
      },
      async resPickRoot(r) {
        this.wsInput = r;
        if (this.resDead[r]) {
          const msg = r + ' 打不开：' + this.resDead[r];
          this.push('[资源] ' + msg, 'warn');
          try { this.$toast(msg, 'warn'); } catch (e) { /* 没有 toast 就只看流水 */ }
          return;
        }
        this.resRoot = r;
        this.resTree = [];
        this.preview = ''; this.previewName = ''; this.previewText = '';
        this.resErr = '';
        await this.resList(r, 0);
        if (!this.resErr) this.saveWorkRoot(r);
      },
      async resList(dir, depth, write) {
        this.resLoading = true;
        try {
          const r = await API.localList(dir, this.resRoots);
          if (!r.ok) {
            if (depth === 0) this.resErr = '列目录失败：' + (r.error || '');
            else this.push('[资源] 展开失败：' + (r.error || ''), 'warn');
            return [];
          }
          const all = r.entries || [];
          const rows = all.slice(0, 400).map(e => ({
            name: e.name, dir: !!e.dir, depth, open: false,
            path: dir.replace(/[\\/]+$/, '') + '\\' + e.name, loaded: false,
          }));
          rows.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : (a.dir ? -1 : 1)));
          if (depth === 0) this.resTrunc = all.length > 400;
          if (write !== false) this.resTree.push(...rows);
          return rows;
        } catch (e) {
          if (depth === 0) this.resErr = '读取异常：' + ((e && e.message) || e);
          return [];
        } finally { this.resLoading = false; }
      },
      async resToggle(n) {
        if (!n.dir) return;
        n.open = !n.open;
        const at = this.resTree.indexOf(n);
        if (!n.open) {
          /* 收起：把紧跟其后的所有更深层级行一起摘掉，子项先存进 n.kids。
             原来只改 open 标记、孩子还留在列表里，看起来就是「关不上」 */
          let j = at + 1;
          while (j < this.resTree.length && this.resTree[j].depth > n.depth) j++;
          n.kids = this.resTree.slice(at + 1, j);
          this.resTree.splice(at + 1, j - at - 1);
          this.resTree = this.resTree.slice();
          return;
        }
        /* 展开：有缓存就贴回来，没有才读盘 */
        let kids = n.kids;
        if (!kids || !kids.length) {
          kids = await this.resList(n.path, n.depth + 1, false);
          n.kids = kids;
        }
        const i2 = this.resTree.indexOf(n);
        this.resTree.splice((i2 < 0 ? at : i2) + 1, 0, ...kids);
        this.resTree = this.resTree.slice();
      },
      /* 打开文件：图片/音频/视频直接播，其它显示文本。都进弹窗，不挤在左栏里 */
      fileKind(name) {
        const t = this.ftype(name);
        if (t === 'img') return 'image';
        if (t === 'vid') return 'video';
        if (t === 'aud') return 'audio';
        return 'text';
      },
      mimeOf(name) {
        const e = (String(name).match(/\.([A-Za-z0-9]+)$/) || ['', ''])[1].toLowerCase();
        const map = {
          png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
          bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml',
          mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac',
          mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', mov: 'video/quicktime', m4v: 'video/mp4',
        };
        return map[e] || 'application/octet-stream';
      },
      async resOpenFile(n) { await this.openFile(n.path, n.name); },
      async openFile(path, name) {
        this.preview = path; this.previewName = name;
        const kind = this.fileKind(name);
        this.pv = { open: true, kind, name, path, src: '', text: '', err: '', info: '' };
        if (kind === 'text') {
          const r = await API.localRead(path, this.resRoots);
          this.pv.text = r.ok ? String(r.content || '').slice(0, 60000) : '';
          if (!r.ok) this.pv.err = '读取失败：' + (r.error || '');
          return;
        }
        /* 媒体：把原始字节按 base64 取回来做 data URL（服务端读文件有大小上限，超了就提示用系统播放器） */
        const j = await API.localRead(path, this.resRoots);
        if (j && j.ok && j.contentB64) {
          this.pv.src = 'data:' + this.mimeOf(name) + ';base64,' + j.contentB64;
          this.pv.info = Math.round((j.contentB64.length * 0.75) / 1024) + ' KB';
        } else {
          this.pv.err = '这个文件太大或读不出来（' + ((j && j.error) || '未知') + '），可以点右上角「用系统打开」直接播放。';
        }
      },
      pvClose() { this.pv = { open: false, kind: '', name: '', path: '', src: '', text: '', err: '', info: '' }; },
      pvSysOpen() {
        if (!this.pv.path) return;
        const cmd = 'Start-Process -FilePath "' + this.pv.path + '"';
        API.localShell(cmd, 30).catch(() => { });
      },
      /* 添加工作目录：浏览 + 写进允许目录，并同步给服务端 */
      async dirList() {
        const v = String(this.dirPath || '').trim();
        if (!v) return;
        const r = await API.localList(v, this.resRoots);
        if (!r.ok) { this.push('[目录] 列举失败：' + (r.error || ''), 'warn'); this.dirSubs = []; return; }
        this.dirSubs = (r.entries || []).filter(e => e.dir).map(e => ({
          name: e.name, path: v.replace(/[\\/]+$/, '') + '\\' + e.name,
        })).slice(0, 200);
      },
      async dirAdd() {
        const v = String(this.dirPath || '').trim().replace(/[\\/]+$/, '');
        if (!v) return;
        if (!/^[A-Za-z]:/.test(v) && !/^\\\\/.test(v)) { this.push('[目录] 要绝对路径', 'warn'); return; }
        const st = St();
        const lt = (((st.settings || {}).ai || {}).localTools) || {};
        const cur = String(lt.roots || '');
        if (cur.split(/\r?\n/).map(x => x.trim()).filter(Boolean).indexOf(v) >= 0) {
          this.push('[目录] 已经在这个列表里了', 'warn'); this.dirOpen = false; return;
        }
        const next = (cur ? cur.replace(/[\r\n]+$/, '') + '\n' : '') + v;
        st.settings.ai.localTools.roots = next;
        try { await DB.kvSet('settings', JSON.parse(JSON.stringify(st.settings))); } catch (e) { /* 存不下也不影响本次 */ }
        API.localSetRoots(next).catch(() => { });
        this.dirOpen = false;
        this.dirSubs = [];
        this.resDead = {};
        this.resRoots = next.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
        this.push('[目录] 已添加允许目录：' + v, 'ok');
        this.wsInput = v;
        this.wsGo();
      },
      async openPath(p) {
        if (!p) return;
        const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
        const name = i > 0 ? p.slice(i + 1) : p;
        this.resOn = true;
        this.preview = p; this.previewName = name;
        const inWs = this.resRoot && p.toLowerCase().startsWith(this.resRoot.toLowerCase());
        const hit = this.resRoots.find(r => p.toLowerCase().startsWith(r.toLowerCase()));
        if (!inWs && hit) {
          this.resRoot = hit; this.wsInput = hit; this.resTree = [];
          await this.resList(hit, 0);
        }
        await this.openFile(p, name);
      },
      /* 输出里的路径变链接：点了就打开左边资源管理器并预览 */
      linkify(t) {
        const esc = String(t == null ? '' : t)
          .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        return esc.replace(/([A-Za-z]:[^\s"'<>|，。；、（）()]+)/g,
          m => '<a class="ws-lnk" data-p="' + m + '">' + m + '</a>');
      },
      onOutClick(e) {
        const a = e.target && e.target.closest ? e.target.closest('.ws-lnk') : null;
        if (!a) return;
        e.preventDefault();
        this.openPath(a.getAttribute('data-p'));
      },

      /* ===== 泳道 ===== */
      stText(t) {
        const st = { pending: '等待', running: '执行中', done: '完成', error: '失败', skip: '跳过' }[t.status] || t.status;
        /* 运行中按开始时间实时算，泳道上的秒数会自己走 */
        const live = t.status === 'running' && t.startedAt ? (Date.now() - t.startedAt) : 0;
        const ms = t.ms || live;
        const sec = ms ? (' ' + (ms / 1000).toFixed(1) + 's') : '';
        const tl = t.tools ? (' · ' + t.tools + '次工具') : '';
        return st + sec + tl + (t.mode === 'text' ? ' · 文本执行' : '');
      },
      focusTask(t) {
        if (!t) return;
        this.push('— ' + t.title + ' —', 'head');
        this.push('状态：' + this.stText(t) + ' · 成员：' + (t.agent || '-'), 'dim');
        if (t.prompt) this.push('说明：' + String(t.prompt).slice(0, 300), 'dim');
        if (t.result) this.push(String(t.result).slice(0, 1200));
      },
      setLaneModel(name, e) {
        const k = e && e.target ? e.target.value : '';
        ENG.setAgentModel(name, k);
        this.cfgRev++;
        this.agentsCache = ENG.agents().slice();
        this.push('[模型] ' + name + ' → ' + (k ? (this.modelOptions.find(o => o.key === k) || {}).label : '跟随编排'), 'ok');
      },

      /* ===== 中途添加 ===== */
      async submitAdd() {
        const txt = String(this.addText || '').trim();
        if (!txt) return;
        this.addText = '';
        /* 一条任务都还没有：这句话就是「目标」，走完整流程（编排拆解 → 多泳道并行） */
        if (!ENG.tasks.length) { this.doRun(txt, this.who); return; }
        const lane = this.addLane || (this.lanes[0] && this.lanes[0].name) || (this.agentsCache[0] && this.agentsCache[0].name) || '';
        this.push('> 添加（' + (this.addMode === 'split' ? '并行拆分' : '串行追加') + '）' + (lane ? ' · ' + lane : '') + '：' + txt, 'cmd');
        this.busy = true;
        try {
          const r = await ENG.appendGoal(txt, lane, this.addMode);
          if (!r.ok) this.push('[添加失败] ' + (r.error || ''), 'err');
          this.tasks = ENG.tasks.slice();
        } catch (e) {
          this.push('[添加失败] ' + ((e && e.message) || e), 'err');
        } finally {
          this.busy = false;
          this.$nextTick(() => this.focus());
        }
      },

      /* 进来不给说明话，流水从空白开始，只留中间那行极简引导 */
      banner() {},
      probeMark(o) {
        const r = this.probes[o.key];
        if (!r) return '';
        return r.ok ? '  (支持工具)' : '  (不支持工具)';
      },
      /* 逐条探测所有模型：只有真的转发 function calling 的通道，任务台才能动手。
         结果存 localStorage，下拉里标出「支持工具 / 不支持工具」，选模型不用再猜。 */
      async probeAll() {
        const opts = this.modelOptions;
        if (!opts.length) { this.push('没有可选模型（先去模型簇添加通道）', 'err'); return; }
        this.busy = true;
        this.push('-- 逐个探测：这些通道到底转不转发 function calling --', 'head');
        const res = Object.assign({}, this.probes);
        for (const o of opts) {
          const prov = ENG.prov(o);
          if (!prov) { this.push('[' + o.label + '] 通道配置缺失', 'err'); continue; }
          let r;
          try { r = await API.probeToolOnce(prov, o.model); }
          catch (e) { r = { ok: false, detail: (e && e.message) || String(e) }; }
          res[o.key] = { ok: !!r.ok, detail: String(r.detail || ''), at: Date.now() };
          this.push((r.ok ? '[支持] ' : '[不支持] ') + o.label + ' — ' + (r.detail || ''), r.ok ? 'ok' : 'err');
        }
        ENG.save({ probes: res });
        const okList = opts.filter(o => res[o.key] && res[o.key].ok);
        this.push(okList.length
          ? '能用的模型：' + okList.map(o => o.label).join('、')
          : '一条都不支持：这些通道都丢掉了 tools，任务台无法动手，得换个通道/模型',
          okList.length ? 'ok' : 'err');
        this.cfgRev++;
        this.busy = false;
        this.$nextTick(() => this.focus());
      },
      /* 自检：任务台「什么都没做」时报这个，一眼看是工具没开、还是通道不转发 tools */
      async doctor() {
        this.push('-- 自检 --', 'head');
        const tools = ENG.tools();
        this.push('工具集：' + (tools.length ? (tools.length + ' 个 — ' + tools.map(t => t.function.name).join('、')) : '空（worker 无法动手）'),
          tools.length ? 'log' : 'err');
        const lt = (((St().settings || {}).ai || {}).localTools) || {};
        this.push('本地工具开关：' + (lt.enable ? '已启用' : '未启用（设置 → AI → 本地工具）'), lt.enable ? 'log' : 'err');
        const roots = String(lt.roots || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
        this.push('允许目录：' + (roots.length ? roots.join('、') : '（空，读写会被拒绝）'), roots.length ? 'log' : 'warn');
        const opt = ENG.optFor(null);
        this.push('编排模型：' + (opt ? opt.label : '（没有可用模型）'), opt ? 'log' : 'err');
        this.push('Octopus：' + (window.Octopus ? '已加载（授权与账本生效）' : '未加载'), window.Octopus ? 'log' : 'warn');
        if (!opt) return;
        this.busy = true;
        this.push('探测通道是否真的转发 tools…', 'dim');
        try {
          const r = await API.probeToolOnce(ENG.prov(opt), opt.model);
          this.push('通道工具转发：' + (r.ok ? '正常 — ' + r.detail : '异常 — ' + r.detail), r.ok ? 'ok' : 'err');
          if (!r.ok) this.push('这条通道不转发 tools —— 不要紧，任务台会自动改用「文本指令」执行：模型写一行 JSON，系统解析后自己调用工具。', 'log');
        } catch (e) {
          this.push('探测失败：' + ((e && e.message) || e), 'err');
        } finally { this.busy = false; this.$nextTick(() => this.focus()); }
      },
      /* 图形化操作落到同一套引擎：所有按钮最终都调这里的方法，不另走一套逻辑 */
      quick(what) {
        if (what === 'tree') { this.logView = true; return this.push(ENG.treeText(), 'tree'); }
        if (what === 'agents') return this.printAgents();
        if (what === 'log') { this.logView = true; return this.printLog(30); }
        if (what === 'runs') { this.logView = true; return this.printRuns(10); }
        if (what === 'runlogs') { this.logView = true; return this.printRunLogs(); }
        if (what === 'stop') { ENG.stop(); return; }
        if (what === 'clear') { this.lines = []; this.logView = false; this.banner(); return; }
      },
      /* 重做：目标原样再跑一遍（换了模型/修了提示之后，最常用的就是这一个动作） */
      redoRun() {
        const r = this.redo;
        if (!r) return;
        if (this.busy || ENG.running) { this.$toast('上一单还在跑，先等它结束', 'warn'); return; }
        this.redo = null;
        this.logView = false;
        this.push('【重做】' + String(r.goal || '').slice(0, 80), 'head');
        this.doRun(r.goal, r.who || '');
      },
      /* 关掉账本/运次/运行记录这类「翻出来看的」内容，回到工作区本身。
         它们和任务流水共用一屏，没有返回值就等于没有出口——所以给一个明确的关闭钮 */
      closeLogView() {
        this.logView = false;
        this.lines = [];
        this.banner();
      },
      pickWho(e) { this.who = e && e.target ? e.target.value : ''; },
      pickModel(e) {
        const k = e && e.target ? e.target.value : '';
        if (k) this.setModel(k);
      },
      push(t, k) {
        this.lines.push({ t: String(t == null ? '' : t), k: k || 'log' });
        if (this.lines.length > 800) this.lines.splice(0, this.lines.length - 600);
        this.$nextTick(() => {
          const b = this.$refs.box;
          if (b) b.scrollTop = b.scrollHeight;
        });
      },
      focus() { try { if (this.$refs.inp) this.$refs.inp.focus(); } catch (e) { /* ignore */ } },
      histPrev() {
        if (!this.hist.length) return;
        this.histIdx = Math.min(this.hist.length - 1, (this.histIdx < 0 ? this.hist.length : this.histIdx) - 1);
        this.input = this.hist[this.histIdx] || '';
      },
      histNext() {
        if (this.histIdx < 0) return;
        this.histIdx++;
        if (this.histIdx >= this.hist.length) { this.histIdx = -1; this.input = ''; }
        else this.input = this.hist[this.histIdx] || '';
      },

      async exec() {
        const raw = String(this.input || '').trim();
        if (!raw) return;
        this.input = '';
        this.hist.push(raw);
        this.histIdx = -1;
        this.push('> ' + raw, 'cmd');
        if (raw === 'clear') { this.lines = []; this.banner(); return; }
        if (raw === 'help' || raw === '?') return this.help();
        if (raw === 'stop') { ENG.stop(); return; }
        if (raw === 'tree') { this.push(ENG.treeText(), 'tree'); return; }
        if (raw === 'agents') return this.printAgents();
        if (raw.startsWith('agent ')) return this.agentCmd(raw.slice(6).trim());
        if (raw === 'log' || raw.startsWith('log ')) return this.printLog(raw.split(/\s+/)[1]);
        if (raw === 'runs' || raw.startsWith('runs ')) return this.printRuns(raw.split(/\s+/)[1]);
        if (raw === 'status') return this.printStatus();
        if (raw.startsWith('plan ')) return this.doPlan(raw.slice(5).trim());
        if (raw.startsWith('as ')) {
          const rest = raw.slice(3).trim();
          const sp = rest.indexOf(' ');
          const who = sp < 0 ? rest : rest.slice(0, sp);
          const goal = sp < 0 ? '' : rest.slice(sp + 1).trim();
          if (!who || !goal) { this.push('用法：as 角色名 目标…', 'err'); return; }
          return this.doRun(goal, who);
        }
        if (raw.startsWith('run ')) return this.doRun(raw.slice(4).trim(), this.who);
        if (raw.startsWith('model ')) return this.setModel(raw.slice(6).trim());
        if (raw === 'model') return this.setModel('');
        /* 没有匹配到命令：当成目标。勾了「先拆解」就只拆不跑 */
        if (this.planMode) return this.doPlan(raw);
        return this.doRun(raw, this.who);
      },

      help() {
        [
          'run <目标>            拆任务并执行（默认，直接输入目标也一样）',
          'plan <目标>           只拆任务，看分工树，不执行',
          'as <角色> <目标>      以某个角色的人设执行（workers 继承其语气与立场）',
          'tree                 打印分工树（含耗时、工具次数、依赖）',
          'agents               列出 worker 成员',
          'agent add <名> <职责> 加一个成员',
          'agent del <名>        删一个成员',
          'model                查看模型列表；model 2 切换',
          'log [n]              看 Octopus 动作账本（最近 n 条）',
          'runs [n]             看最近的 Run（耗时/轮数/工具数）',
          'status               当前运行状态与 token 消耗',
          'stop                 停止当前运行',
          'clear                清屏',
        ].forEach(l => this.push(l, 'dim'));
      },
      printRunLogs() {
        const arr = ENG.runLogs();
        if (!arr.length) { this.push('还没有运行记录。每跑一次，系统都会写一份到「允许目录/ChromeHeart-runs/」。', 'dim'); return; }
        this.push('-- 最近运行（系统写入，不经过模型）--', 'head');
        arr.slice(0, 10).forEach(r => {
          const t = new Date(r.at).toLocaleString();
          this.push(t + '  ' + (r.ok ? '[完成]' : '[未完成]') + '  ' + String(r.goal || '').slice(0, 60));
          this.push('   ' + (r.tasks || []).length + ' 任务 · ' + (r.tokens || 0) + ' tok · '
            + (r.file || '仅本地记录（磁盘没写成）'), r.file ? 'dim' : 'warn');
        });
      },
      printAgents() {
        ENG.agents().forEach(a => this.push('· ' + a.name + ' — ' + (a.role || '（无职责说明）')));
      },
      agentCmd(rest) {
        const list = ENG.agents().slice();
        const m = /^(add|del)\s+(.+)$/i.exec(rest);
        if (!m) { this.push('用法：agent add 名字 职责 / agent del 名字', 'err'); return; }
        const name = m[2].trim().split(/\s+/)[0];
        if (m[1].toLowerCase() === 'add') {
          const role = m[2].slice(name.length).trim();
          list.push({ id: 'a' + Date.now(), name, role });
          this.push('已加成员：' + name, 'ok');
        } else {
          const i = list.findIndex(a => a.name === name);
          if (i < 0) { this.push('没有这个成员：' + name, 'err'); return; }
          list.splice(i, 1);
          this.push('已删成员：' + name, 'ok');
        }
        ENG.setAgents(list);
        this.agentsCache = list;
      },
      setModel(arg) {
        const opts = this.modelOptions;
        if (!arg) {
          opts.forEach((o, i) => this.push('  ' + (i + 1) + '. ' + o.label + (o.key === this.modelKey ? '  ← 当前' : '')));
          return;
        }
        const byIdx = opts[Number(arg) - 1];
        const hit = byIdx || opts.find(o => o.label === arg || o.model === arg || o.key === arg);
        if (!hit) { this.push('没找到这个模型：' + arg, 'err'); return; }
        this.modelKey = hit.key;
        ENG.save({ modelKey: hit.key });
        this.push('编排模型：' + hit.label, 'ok');
      },
      printLog(n) {
        const rows = (window.Octopus && Octopus.tail) ? Octopus.tail(Number(n) || 20, {}) : [];
        if (!rows.length) { this.push('账本里还没有记录。', 'dim'); return; }
        rows.forEach(r => this.push((Octopus.fmtRow ? Octopus.fmtRow(r) : JSON.stringify(r))));
      },
      printRuns(n) {
        const arr = (window.Octopus && Octopus.runs) ? Octopus.runs(Number(n) || 10) : [];
        if (!arr.length) { this.push('还没有 Run 记录。', 'dim'); return; }
        arr.forEach(r => this.push((Octopus.fmtRun ? Octopus.fmtRun(r) : JSON.stringify(r))));
      },
      printStatus() {
        this.push('阶段：' + this.stageText + ' · token ' + ENG.tokens + ' · 用时 '
          + (ENG.startedAt ? ((Date.now() - ENG.startedAt) / 1000).toFixed(1) + 's' : '—'));
        this.push(ENG.treeText(), 'tree');
      },

      async doPlan(goal) {
        if (goal) this.homeOn = false;
        if (!goal) { this.push('先说要做什么，再勾「先拆解」', 'err'); return; }
        if (ENG.running) { this.push('已经有任务在跑，先 stop', 'err'); return; }
        const opt = ENG.optFor(null);
        if (!opt) { this.push('没有可用模型', 'err'); return; }
        this.busy = true; this.stage = 'planning';
        this.push('🧭 正在拆任务…', 'dim');
        try {
          ENG.abort = new AbortController();
          const plan = await ENG._plan(goal, opt);
          ENG.tasks = plan.map((t, i) => ({
            id: 't' + i, idx: i, title: t.title || ('任务 ' + (i + 1)),
            prompt: t.prompt || '', agent: t.agent || '', deps: Array.isArray(t.deps) ? t.deps : [],
            status: 'pending', result: '', stream: '', ms: 0, tools: 0,
          }));
          this.tasks = ENG.tasks.slice();
          this.push(ENG.treeText(), 'tree');
          this.push('（只是计划，没有执行。要跑：run <同样的目标>）', 'dim');
        } catch (e) {
          this.push('拆任务失败：' + ((e && e.message) || e), 'err');
        } finally {
          this.busy = false; this.stage = 'idle';
        }
      },

      async doRun(goal, who) {
        if (goal) this.homeOn = false;
        if (!goal) { this.push('先说要做什么（下面输入框写一句就行）', 'err'); return; }
        if (ENG.running) { this.push('已经有一条在跑。先 stop，或等它结束。', 'err'); return; }
        const pk = this.modelKey || (ENG.cfg().modelKey || '');
        const pr = this.probes[pk];
        if (pr && !pr.ok) this.push('[注意] 当前模型上次探测不转发工具（' + pr.detail + '），worker 很可能只空谈。可点「探测模型支持」换一个。', 'warn');
        this.busy = true;
        this.redo = null;          // 开跑就收掉上一单的重做，免得两单的结果混在一起
        const r = await ENG.run(goal, { inherit: who });
        this.busy = false;
        this.tasks = (r.tasks || []).slice();
        this.push(ENG.treeText(), 'tree');
        if (r.ok && r.summary) {
          this.push('── 最终答复 ──', 'head');
          this.push(r.summary, 'sum');
        } else if (!r.ok) {
          this.push('执行未完成：' + (r.error || ''), 'err');
        }
        if (r.logFile) this.push('[日志] ' + r.logFile, 'dim');
        else if (r.logId) this.push('[日志] 已存本地记录（磁盘未写入），点「运行记录」查看', 'dim');
        /* 只有「有任务没做成」才给重做按钮：全成的时候它只会碍事 */
        const bad = (r.tasks || []).filter(t => t && t.status === 'error');
        /* 整单没跑起来（连拆解都没成）也给它一个重做，否则网络抖一下就只剩重说一遍 */
        const failed = bad.length
          ? bad.map(t => '#' + (t.idx + 1) + ' ' + (t.title || '')).join('、')
          : (!r.ok ? ('整单失败：' + (r.error || '未知原因')) : '');
        this.redo = failed ? { goal, who, at: Date.now(), failed } : null;
        this.$nextTick(() => this.focus());
      },

      /* ===== 工作台：上拉框（0 / 1 / 2 级） ===== */
      closePop() { this.pop = ''; this.sub = ''; this.sub2 = ''; },
      openPop(name, ev) {
        if (this.pop === name) { this.closePop(); return; }
        this.pop = name; this.sub = ''; this.sub2 = '';
        const r = ev.currentTarget.getBoundingClientRect();
        const w = name === 'model' ? 214 : 178;
        this.popW = w;
        /* 底栏里的 chip：横向上尽量右对齐触发按钮，但不越出输入卡；
           纵向上永远贴着输入卡上沿，避免悬在画面中间 */
        const comp = this.$el && this.$el.querySelector('.ws-composer');
        const cr = comp ? comp.getBoundingClientRect() : null;
        let x = r.right - w;
        if (cr) x = Math.max(cr.left + 4, Math.min(x, cr.right - w - 4));
        this.popX = Math.max(8, Math.min(x, window.innerWidth - w - 8));
        if (name === 'fab' || !cr) {
          this.popUp = r.top > 280;
          this.popY = this.popUp ? (r.top - 8) : (r.bottom + 8);
        } else {
          this.popUp = true;
          this.popY = cr.top - 6;
        }
        this.fitPop(0);
      },
      openSub(name, ev) {
        ev.stopPropagation();
        this.sub = name; this.sub2 = '';
        const r = ev.currentTarget.getBoundingClientRect();
        const w = 224;
        this.subW = w;
        let x = r.right + 6;
        if (x + w > window.innerWidth - 8) x = r.left - w - 6;
        this.subX = Math.max(8, x);
        this.subY = Math.max(8, r.top - 6);
        this.fitPop(1);
      },
      /* 第三级不再另开一列：窗口窄的时候它无处可放，翻到左边正好压在二级上，
         看起来就是「点了没反应」。改成原位钻取：三级顶掉二级的位置，顶部给「‹ 返回」。 */
      openSub2(name, ev) {
        ev.stopPropagation();
        this.sub2 = name;
        this.sub2W = this.subW || 224;
        this.sub2X = this.subX;
        this.sub2Y = this.subY;
        this.fitPop(2);
      },
      backSub2(ev) {
        if (ev) ev.stopPropagation();
        this.sub2 = '';
      },
      /* 碰壁自动让位：等它真的渲染出来，量到真实宽高再夹一次坐标。
         撞到底边整体往上顶，撞到右边往左挪，绝不出现「显示不全」。 */
      fitPop(lv) {
        this.$nextTick(() => {
          const el = this.$el && this.$el.querySelector('.pop[data-lv="' + lv + '"]');
          if (!el) return;
          const vw = window.innerWidth - 8, vh = window.innerHeight - 8;
          const w = el.offsetWidth, h = el.offsetHeight;
          if (lv === 0) {
            /* popY 是视觉底边（translateY(-100%)）：保证顶端不越过 8px */
            this.popY = Math.max(this.popY, h + 8);
            this.popX = Math.max(8, Math.min(this.popX, vw - w));
          } else if (lv === 1) {
            this.subX = Math.max(8, Math.min(this.subX, vw - w));
            this.subY = Math.max(8, Math.min(this.subY, vh - h));
          } else {
            this.sub2X = Math.max(8, Math.min(this.sub2X, vw - w));
            this.sub2Y = Math.max(8, Math.min(this.sub2Y, vh - h));
          }
        });
      },
      pickRootPop(r) { this.closePop(); this.resPickRoot(r); },
      pickModelPop(k) { this.closePop(); this.pickModelKey(k); },
      setThink(v) {
        this.think.global = v;
        ENG.save({ think: Object.assign({}, this.think) });
        this.cfgRev++;
        this.closePop();
      },
      setThinkRole(k, v) {
        this.think[k] = v;
        ENG.save({ think: Object.assign({}, this.think) });
        this.cfgRev++;
      },
      agentModelKey(name) { return (this.cfg0.agentModels || {})[name] || ''; },
      agentModelName(name) {
        const k = this.agentModelKey(name);
        if (!k) return '跟随编排';
        const o = (this.modelOptions || []).find(x => x.key === k);
        return o ? String(o.label).split('/').pop().trim() : k;
      },
      setAgentModelPop(key, ev) {
        ev.stopPropagation();
        const nm = this.sub2.slice(11);
        ENG.setAgentModel(nm, key);
        this.cfgRev++;
        /* 回到成员列表，方便接着给下一个成员配，不用重新点一遍 */
        this.sub2 = '';
        this.$nextTick(() => this.fitPop(1));
        this.push('[模型] ' + nm + ' → ' + (key ? this.agentModelName(nm) : '跟随编排'), 'ok');
      },
      openHistAndMark(h) { this.histId = h.id || ''; this.openHist(h); },
      goHomeNew() { this.histId = ''; this.input = ''; this.logView = false; this.push('-- 新的工作 --', 'head'); },

      /* ===== 任务树：按执行者分列，跨列依赖自然交叉 ===== */
      laneColor(i) {
        return ['#3f7ff0', '#2f9e6e', '#8a6bf0', '#e08b2f', '#d1697c'][i % 5];
      },
      nodePos() {
        const m = {};
        (this.lanes || []).forEach((l, li) => l.tasks.forEach((t, ri) => { m[t.id] = { li: li, ri: ri }; }));
        return m;
      },
      treeEdges() {
        const ls = this.lanes || [];
        const n = ls.length || 1;
        const m = this.nodePos();
        const byIdx = {};
        (this.tasks || []).forEach(t => { byIdx[t.idx] = t; });
        const out = [];
        ls.forEach((l, li) => l.tasks.forEach((t, ri) => {
          const toX = (li + 0.5) * (100 / n);
          const toY = 30 + ri * 54;
          (t.deps || []).forEach(di => {
            const dep = byIdx[di];
            if (!dep) return;
            const p = m[dep.id];
            if (!p) return;
            const fx = (p.li + 0.5) * (100 / n);
            const fy = 30 + p.ri * 54 + 24;
            const mid = (fy + toY) / 2;
            out.push({
              c: this.laneColor(p.li),
              d: 'M' + fx + ' ' + fy + ' C ' + fx + ' ' + mid + ', ' + toX + ' ' + mid + ', ' + toX + ' ' + toY,
            });
          });
        }));
        return out;
      },
      treeH() {
        const rows = (this.lanes || []).reduce((a, l) => Math.max(a, l.tasks.length), 0);
        return Math.max(240, 30 + rows * 54 + 36);
      },
      /* 拼图 = 已经跑完、有产出的任务；拖到某条泳道末尾就接在它后面 */
      pieces() {
        return (this.tasks || [])
          .filter(t => t.status === 'done' && t.result)
          .slice(-4)
          .map(t => ({ id: t.id, title: t.title }));
      },
      dropPiece(laneName) {
        const t = (this.tasks || []).find(x => x.id === this.dragId);
        this.dragId = '';
        if (!t) return;
        this.push('[拼图] ' + t.title + ' → ' + laneName, 'log');
        const p = ENG.appendGoal('继续：' + t.title + '（复用它的产出）', laneName, 'serial');
        Promise.resolve(p).then(() => { this.tasks = (ENG.tasks || []).slice(); });
      },
    },
    template: `
  <div class="page page-ws" @click="closePop">
    <div class="ws-top">
      <span class="sp"></span>
      <span class="cli-stat" :class="stage">状态：{{ stageText }}</span>
      <span class="cli-stat" v-if="tasks.length">进度 {{ doneCount }}/{{ tasks.length }}</span>
      <button class="ws-tb danger" v-if="busy" @click.stop="quick('stop')">停止</button>
    </div>

    <div class="ws-grid">
      <div class="ws-leftcol" v-if="!lpOff">
      <aside class="wsp ws-card ws-workcard">
        <div class="wh">工作<span class="sp"></span>
          <button v-if="history.length" class="ib" @click.stop="clearHist" title="清空全部历史">⌫</button>
          <button class="ib" @click.stop="goHomeNew" title="新的工作">＋</button>
        </div>
        <div class="ws-works">
          <div v-for="h in history" :key="h.id" class="wsw" :class="{on: histId === h.id}" @click="openHistAndMark(h)">
            <span class="wsw-d" :class="{ok: h.ok}"></span>
            <span class="wsw-t">{{ h.goal || '(无目标)' }}</span>
            <span class="wsw-n">{{ histTime(h) }}</span>
            <button class="wsw-x" @click.stop="delHist(h)" title="删除这条历史">×</button>
          </div>
          <div v-if="!history.length" class="ws-empty">还没有历史工作</div>
        </div>

      </aside>

      <aside class="wsp ws-card ws-dircard">
        <div class="wh">当前任务的目录<span class="sp"></span>
          <button class="ib" @click.stop="wsSet = true" title="工作区设置"><ico name="gear" :size="11"/></button>
        </div>
        <div class="ws-pathro" :title="(resRoot || '') + '（跟随底部「工作区」选择，这里只显示）'">
          <ico name="folder" :size="11"/>
          <span>{{ resRoot || '还没有选择工作区' }}</span>
        </div>
        <div class="ws-files">
          <div v-for="n in resTree" :key="n.path" class="wsf" :class="{dir: n.dir}"
               :style="{ paddingLeft: (4 + n.depth * 12) + 'px' }"
               @click.stop="n.dir ? resToggle(n) : resOpenFile(n)">
            <span v-if="n.dir" class="wsf-fold"><ico name="folder" :size="12"/></span>
            <span v-else class="ftag" :class="ftype(n.name)">{{ ftxt(n.name) }}</span>
            <span class="nm" :title="n.path">{{ n.name }}</span>
          </div>
          <div v-if="resErr" class="ws-empty err">{{ resErr }}</div>
          <div v-else-if="!resTree.length" class="ws-empty">{{ resLoading ? '读取中…' : '输入路径后打开' }}</div>
        </div>
      </aside>
      </div>

      <main class="ws-main">
        <button class="ws-cbt l" @click.stop="lpOff = !lpOff" :title="lpOff ? '展开左栏' : '收起左栏'">
          <ico :name="lpOff ? 'external' : 'back'" :size="10"/>
        </button>
        <button class="ws-cbt r" @click.stop="rpOff = !rpOff" :title="rpOff ? '展开右栏' : '收起右栏'">
          <ico :name="rpOff ? 'back' : 'external'" :size="10"/>
        </button>

        <div class="ws-stream" ref="box">
          <button v-if="logView" class="ws-logx" @click.stop="closeLogView" title="关掉这屏，回到工作区">×</button>
          <div v-for="(l, i) in lines" :key="i" class="ws-line" :class="l.k">{{ l.t }}</div>          <div class="ws-line busy" v-if="busy">▋</div>
          <!-- 失败时贴在结论正文左下角：一键原样重跑 -->
          <div v-if="redo" class="ws-redo">
            <button class="ws-redo-b" :disabled="busy" @click.stop="redoRun" title="用同一个目标重新跑一遍">
              <ico name="refresh" :size="12"/> 重做
            </button>
            <span class="ws-redo-t">没做成：{{ redo.failed }}</span>
          </div>
          <div v-if="!lines.length" class="ws-blank">
            <b>工作区内容</b>
            <span>说一件事，它会拆成几步、并行跑、把结果拼回来</span>
          </div>
        </div>


        <div class="ws-composer" @click.stop>
          <textarea class="wc-ta" ref="inp" v-model="input" @keydown.enter.exact.prevent="compose"
                    placeholder="今天帮你做些什么？ @ 添加上下文，/ 调用技能与指令" spellcheck="false"></textarea>
          <div class="wc-bar">
            <button class="wc-ib" @click="dirOpen = true" title="添加上下文"><ico name="plus" :size="12"/></button>
            <span class="sp"></span>
            <button class="wc-chip" @click="openPop('ws', $event)"><ico name="folder" :size="11"/> {{ wsName }} <b>▾</b></button>
            <button class="wc-chip" @click="openPop('think', $event)"><ico name="bulb" :size="11"/> 思考 <b>{{ think.global }}</b></button>
            <button class="wc-chip" @click="openPop('model', $event)"><ico name="robot" :size="11"/> {{ modelShort }} <b>▾</b></button>
            <button class="wc-send" :class="{off: !input.trim()}" @click="compose" title="发送"><ico name="send" :size="12"/></button>
          </div>

          <div class="pop" v-if="pop === 'ws'" data-lv="0" :style="popS">
            <div class="pop-h">工作区</div>
            <div class="pop-row" v-for="r in usableRoots" :key="r" @click="pickRootPop(r)">
              <span class="sp">{{ shortPath(r) }}</span><span class="ck" v-if="isUnder(r)">✓</span>
            </div>
            <div class="pop-sep"></div>
            <div class="pop-row" @click="dirOpen = true; closePop()"><span class="sp">添加目录…</span></div>
            <div class="pop-row" @click="wsSet = true; closePop()"><span class="sp">工作区设置…</span></div>
          </div>

          <div class="pop" v-if="pop === 'think'" data-lv="0" :style="popS">
            <div class="pop-h">思考强度 · 全局</div>
            <div class="pop-row" v-for="v in ['低', '中', '高']" :key="v" @click="setThink(v)">
              <span class="sp">{{ v }}</span><span class="ck" v-if="think.global === v">✓</span>
            </div>
            <div class="pop-sep"></div>
            <div class="pop-row" @click="openSub('thinkRole', $event)">
              <span class="sp">分别设置</span><span class="ar">审计 / 拆分 / 执行 ›</span>
            </div>
          </div>

          <div class="pop wide" v-if="pop === 'model'" data-lv="0" :style="popS">
            <div class="pop-h">全局模型</div>
            <div class="pop-row" @click="openSub('modelList', $event)">
              <span class="sp">编排模型</span><b>{{ modelShort }}</b><span class="ar">›</span>
            </div>
            <div class="pop-row" @click="openSub('execList', $event)">
              <span class="sp">执行模型</span><b>{{ agentsCache.length }} 位</b><span class="ar">›</span>
            </div>
            <div class="pop-sep"></div>
            <div class="pop-row" @click="openSub('thinkRole', $event)">
              <span class="sp">思考强度</span><b>{{ think.global }}</b><span class="ar">›</span>
            </div>
          </div>

          <div class="pop wide" v-if="sub === 'thinkRole'" data-lv="1" :style="subS">
            <div class="pop-h">按角色单独设置</div>
            <div class="pop-row" v-for="r in roleRows" :key="r.k">
              <span class="sp">{{ r.n }}</span>
              <span class="segs">
                <button v-for="v in ['低', '中', '高']" :key="v" :class="{on: think[r.k] === v}"
                        @click="setThinkRole(r.k, v)">{{ v }}</button>
              </span>
            </div>
          </div>

          <div class="pop wide" v-if="sub === 'modelList'" data-lv="1" :style="subS">
            <div class="pop-h">编排模型（拆任务 + 汇总）</div>
            <div class="pop-row" v-for="o in modelOptions" :key="o.key" @click="pickModelPop(o.key)">
              <span class="sp">{{ o.label }}</span><span class="ck" v-if="o.key === modelKey">✓</span>
            </div>
            <div class="pop-sep"></div>
            <div class="pop-row" @click="probeAll(); closePop()"><span class="sp">探测模型支持…</span></div>
          </div>

          <div class="pop wide" v-if="sub === 'execList' && !sub2" data-lv="1" :style="subS">
            <div class="pop-h">执行模型 · 按成员</div>
            <div class="pop-row" v-for="a in agentsCache" :key="a.id" @click="openSub2('agentModel:' + a.name, $event)">
              <span class="sp">{{ a.name }}</span><b>{{ agentModelName(a.name) }}</b><span class="ar">›</span>
            </div>
            <div v-if="!agentsCache.length" class="pop-row"><span class="sp">还没有成员</span></div>
          </div>

          <div class="pop wide" v-if="sub2.indexOf('agentModel:') === 0" data-lv="2" :style="sub2S">
            <div class="pop-h pop-back" @click="backSub2($event)">‹ 返回<span>{{ sub2.slice(11) }} · 模型</span></div>
            <div class="pop-row" @click="setAgentModelPop('', $event)">
              <span class="sp">跟随编排</span><span class="ck" v-if="!agentModelKey(sub2.slice(11))">✓</span>
            </div>
            <div class="pop-row" v-for="o in modelOptions" :key="o.key" @click="setAgentModelPop(o.key, $event)">
              <span class="sp">{{ o.label }}</span>
              <span class="ck" v-if="agentModelKey(sub2.slice(11)) === o.key">✓</span>
            </div>
          </div>
        </div>
      </main>

      <aside class="wsp ws-right" v-if="!rpOff">
        <div class="wh">任务树<span class="sp"></span>
          <button class="ib" @click.stop="loadHistory" title="刷新"><ico name="refresh" :size="11"/></button>
        </div>

        <div class="ws-tray" v-if="pieces.length">
          <div class="wst-h">拼图产物<span class="wst-t" @click="trayOff = !trayOff">{{ trayOff ? '展开 ⌄' : '收起 ⌃' }}</span></div>
          <div class="wst-p" v-if="!trayOff">
            <div class="ws-piece" v-for="p in pieces" :key="p.id" draggable="true" @dragstart="dragId = p.id">
              <i></i>{{ p.title }}
            </div>
          </div>
        </div>

        <div class="ws-tree" :style="{ minHeight: treeH + 'px' }">
          <svg class="ws-wire" :viewBox="'0 0 100 ' + treeH" preserveAspectRatio="none">
            <path v-for="(e, i) in treeEdges" :key="i" :d="e.d" :stroke="e.c" fill="none"
                  stroke-width="1" vector-effect="non-scaling-stroke"/>
          </svg>
          <div class="wslane" v-for="(l, li) in lanes" :key="l.name"
               :style="{ left: (li * (100 / lanes.length)) + '%', width: (100 / lanes.length) + '%' }">
            <div class="wslane-h" :style="{ color: laneColor(li) }">
              <i :style="{ background: laneColor(li) }"></i>{{ l.name }}
            </div>
            <div class="wslane-b">
              <div class="wsnode" v-for="t in l.tasks" :key="t.id" :class="t.status"
                   :style="{ '--c': laneColor(li) }" :title="t.title" @click.stop="focusTask(t)">
                <i></i><span>{{ t.title }}</span>
              </div>
              <div class="wsslot" @dragover.prevent @drop.prevent="dropPiece(l.name)">＋ 拖拼图</div>
            </div>
          </div>
          <div v-if="!lanes.length" class="ws-blank right"><b>还没有任务树</b><span>写一句目标并回车</span></div>
        </div>
      </aside>
    </div>

    <button class="ws-fab" @click.stop="openPop('fab', $event)" title="账本与工具">
      <ico name="hammer" :size="15"/>
    </button>

    <div class="pop wide" v-if="pop === 'fab'" data-lv="0" :style="popS">
      <div class="pop-h">账本与工具</div>
      <div class="pop-row" @click="quick('log'); closePop()"><span class="sp">账本</span><span class="ar">最近工具调用</span></div>
      <div class="pop-row" @click="quick('runs'); closePop()"><span class="sp">运次</span><span class="ar">每轮耗时与 token</span></div>
      <div class="pop-row" @click="quick('runlogs'); closePop()"><span class="sp">运行记录</span><span class="ar">落盘日志</span></div>
      <div class="pop-sep"></div>
      <div class="pop-row" @click="quick('tree'); closePop()"><span class="sp">分工树</span></div>
      <div class="pop-row" @click="doctor(); closePop()"><span class="sp">自检</span></div>
      <div class="pop-row" @click="probeAll(); closePop()"><span class="sp">探测模型</span></div>
      <div class="pop-sep"></div>
      <div class="pop-row" @click="quick('clear'); closePop()"><span class="sp">清屏</span></div>
    </div>

    <div class="pv-mask" v-if="pv.open" @click.self="pvClose">
      <div class="pv">
        <div class="pv-h">
          <ico :name="pv.kind === 'image' ? 'image' : (pv.kind === 'video' ? 'video' : (pv.kind === 'audio' ? 'music' : 'file'))" :size="14"/>
          <span class="pv-n" :title="pv.path">{{ pv.name }}</span>
          <span class="pv-sz">{{ pv.info }}</span>
          <span class="pv-grow"></span>
          <button class="pv-b" @click="pvSysOpen">用系统打开</button>
          <button class="pv-x" @click="pvClose">×</button>
        </div>
        <div class="pv-body">
          <img v-if="pv.kind === 'image' && pv.src" :src="pv.src" class="pv-img" alt="">
          <video v-else-if="pv.kind === 'video' && pv.src" :src="pv.src" class="pv-vid" controls></video>
          <audio v-else-if="pv.kind === 'audio' && pv.src" :src="pv.src" class="pv-aud" controls></audio>
          <div v-else-if="pv.err" class="pv-err">{{ pv.err }}</div>
          <pre v-else class="pv-txt">{{ pv.text || '（空文件或不支持预览）' }}</pre>
        </div>
      </div>
    </div>

    <div class="wss-mask" v-if="dirOpen" @click.self="dirOpen = false">
      <div class="wss">
        <div class="wss-h">添加工作目录<span>加进允许目录之后，读文件/写文件才生效</span></div>
        <div class="wss-row">
          <label>目录</label>
          <input class="wss-inp" v-model="dirPath" placeholder="C:\Users\<你的用户名>\Desktop"
                 spellcheck="false" @keydown.enter="dirList">
          <button class="wp-btn" @click="dirList">浏览</button>
        </div>
        <div class="dir-list">
          <div v-for="d in dirSubs" :key="d.path" class="dir-row" @click="dirPath = d.path; dirList()">
            <ico name="folder" :size="12" class="fold-ico"/><span>{{ d.name }}</span>
          </div>
          <div v-if="!dirSubs.length" class="res-empty">输入路径后点「浏览」逐级进，也可以直接添加</div>
        </div>
        <div class="wss-f">
          <span class="wss-grow"></span>
          <button class="btn sm ghost" @click="dirOpen = false">取消</button>
          <button class="btn sm primary" @click="dirAdd">添加为允许目录</button>
        </div>
      </div>
    </div>

    <div class="wss-mask" v-if="wsSet" @click.self="wsSet = false">
      <div class="wss">
        <div class="wss-h">工作区设置<span>和允许目录是两件事</span></div>
        <div class="wss-row">
          <label>默认路径</label>
          <input class="wss-inp" v-model="wsDefPath" placeholder="C:\ChromeHeart\app" spellcheck="false">
        </div>
        <div class="wss-row">
          <label>打开时</label>
          <label class="wss-chk"><input type="checkbox" v-model="wsRestore"> 恢复上次看的位置</label>
        </div>
        <p class="wss-note">工作区只决定先看哪个目录；能不能读写，仍由配置中心里的允许目录决定。</p>
        <div class="wss-f">
          <button class="btn sm ghost" @click="wsDefPath = ''; wsGo2(); wsSet = false">用允许目录第一个</button>
          <span class="wss-grow"></span>
          <button class="btn sm ghost" @click="wsSet = false">取消</button>
          <button class="btn sm primary" @click="saveWsSet">保存</button>
        </div>
      </div>
    </div>
  </div>
  `,
  };
})();
