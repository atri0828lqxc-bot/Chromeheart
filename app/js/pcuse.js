/* ===== 原生 computer use · 未装载 =============================================
   自我实现的 computer use 前端：截图 → 模型出动作 → 执行 → 再截图，直到结束。

   和 OpenAI computer-use-preview 的区别：
   · 协议是我们自己定的（一个 JSON 动作对象），走现有的 chat/completions；
   · 坐标换算是我们做（shot 返回 scale，模型给的是缩小图上的点）；
   · 模型用普通视觉模型即可，不必上那个又贵又慢的 preview 模型。

   为什么「未装载」：
   互动产品的重心是「看」而不是「操作」，这套东西现阶段只做留档。
   它一旦挂进工具集，模型就有能力点任何地方——权限面太大，得等 aware() 那套
   「在场感知」先跑顺、边界想清楚了再开。

   装载方式（三步，将来要开时再做）：
   1. app/index.html 加一行：<script src="js/pcuse.js?v=..."></script>
   2. 把 PCUSE_ENABLED 改成 true
   3. 在 chat.js / cli.js 的工具集里加 pc_shot / pc_act 两个工具，
      实现直接转 PCUse.shot() / PCUse.act() 即可（它们已经处理了编码与容错）。
   ========================================================================== */

const PCUSE_ENABLED = false;   // ← 操作总闸：false 时点击/输入/截图全禁用
const PCUSE_AWARE = true;      // ← 感知开关：只读时间/窗口/空闲，与操作权限无关

const PCUse = {
  ENABLED: PCUSE_ENABLED,
  AWARE: PCUSE_AWARE,
  /* Python 驱动的位置：允许目录内、随项目走 */
  SCRIPT: 'C:\\ChromeHeart\\Pedicel\\pcuse.py',

  /* 把动作对象塞进 Python 驱动执行。参数走 base64，避免中文和引号在两层转义里打转。
     raw=true 时不看总闸——「感知」和「操作」是两件事：看一眼屏幕不需要开点击权限。 */
  async _call(action, timeoutSec, raw) {
    if (!this.ENABLED && !raw) return { ok: false, error: 'computer use 未装载（PCUSE_ENABLED=false）' };
    const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(action || {}))));
    const code = [
      'import sys',
      'sys.argv = ["pcuse", ' + JSON.stringify(b64) + ']',
      'p = r"' + this.SCRIPT + '"',
      'src = open(p, encoding="utf-8").read()',
      'exec(compile(src, p, "exec"), {"__name__": "__main__", "__file__": p})',
    ].join('\n');
    let r;
    try {
      r = await API.localPy(code, timeoutSec || 30);
    } catch (e) {
      return { ok: false, error: '驱动调用失败：' + ((e && e.message) || e) };
    }
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || '驱动执行失败' };
    const line = String(r.stdout || '').trim().split('\n').pop();
    try {
      return JSON.parse(line);
    } catch (e) {
      return { ok: false, error: '驱动输出无法解析：' + line.slice(0, 200) };
    }
  },

  /* 屏幕信息：分辨率、前台窗口、窗口矩形 */
  info() { return this._call({ action: 'info' }, 15); },

  /* ---- 在场感知（这条不受总闸限制）----
     只读取「时间 / 前台窗口标题 / 空闲时长 / 锁屏 / 电量」，不截屏、不留存。
     这是互动场景真正需要的那一层：知道她几点还在、在用什么、是不是刚离开。 */
  aware() {
    if (!this.AWARE) return Promise.resolve({ ok: false, error: '在场感知已关闭' });
    return this._call({ action: 'aware' }, 12, true);
  },

  /* 拍一帧。maxw 控制长边上限（越小越省 token，越小坐标越粗）。
     window=true 只截当前窗口——比全屏少一大半无关像素，模型更容易定位 */
  shot(opt) {
    const o = opt || {};
    return this._call({ action: 'shot', maxw: o.maxw || 1280, window: !!o.window, quality: o.quality || 72 }, 30);
  },

  /* 执行单个动作。坐标必须是「物理像素」——调用方负责用 shot 返回的 scale 换算 */
  act(action) { return this._call(action, 30); },

  /* ---- 坐标换算：模型看的是缩小图，点的是物理屏 ---- */
  toScreen(x, y, meta) {
    const s = (meta && meta.scale) || 1;
    return { x: Math.round(Number(x) * s), y: Math.round(Number(y) * s) };
  },

  /* ---- 主循环 ----
     与 OpenAI 的差别：我们每步只发「当前截图 + 动作历史摘要」，
     而不是把前面所有截图都留着（那会把上下文撑爆，也很贵）。
     opts: { goal, provider, model, maxSteps, maxw, window, onStep, onThought } */
  async run(opts) {
    const o = opts || {};
    if (!this.ENABLED) return { ok: false, error: 'computer use 未装载' };
    const maxSteps = Math.max(1, Math.min(30, o.maxSteps || 12));
    const maxw = o.maxw || 1280;
    const history = [];          // 只留文字：做过什么、结果如何
    let shot = await this.shot({ maxw, window: !!o.window });
    if (!shot || !shot.ok) return { ok: false, error: (shot && shot.error) || '截屏失败' };

    for (let step = 0; step < maxSteps; step++) {
      const past = history.length
        ? '\n\n【已经做过的步骤】\n' + history.map((h, i) => (i + 1) + '. ' + h).join('\n')
        : '';
      const sys = [
        '你正在直接操作一台 Windows 电脑。每一轮我会给你一张屏幕截图和任务，',
        '你只输出一个 JSON 动作，不要解释、不要代码块标记：',
        '{"thought":"一句话说明你为什么这么做","action":{"type":"click","x":120,"y":340},"done":false}',
        '',
        '可用动作：',
        '  {"type":"click","x":..,"y":..,"button":"left|right","double":true|false}',
        '  {"type":"type","text":"要输入的文本"}',
        '  {"type":"key","keys":["CTRL","L"]}',
        '  {"type":"scroll","x":..,"y":..,"dy":-3}',
        '  {"type":"drag","path":[[x,y],[x,y]]}',
        '  {"type":"wait","ms":800}',
        '  {"type":"screenshot"}      // 只想重新看一眼，不动手',
        '',
        '规则：',
        '1) 坐标是这张截图的像素，左上角为 (0,0)，直接照图上量；',
        '2) 一次只做一个动作，做完等我给你新的截图；',
        '3) 任务完成时输出 {"thought":"...","done":true,"summary":"做完了什么"}，不要再带 action；',
        '4) 看不到目标元素就先 {"type":"screenshot"} 或者滚动，不要盲点；',
        '5) 绝不臆测屏幕上没有的东西。',
      ].join('\n');

      const userContent = [
        { type: 'text', text: '【任务】' + (o.goal || '') + past + '\n\n【当前屏幕】' + (shot.win ? '窗口：' + shot.win : '') },
        { type: 'image_url', image_url: { url: 'data:' + (shot.mime || 'image/jpeg') + ';base64,' + shot.b64 } },
      ];

      let r;
      try {
        r = await API.chatStream(o.provider, [
          { role: 'system', content: sys },
          { role: 'user', content: userContent },
        ], { model: o.model, temperature: 0.1, maxTokens: 600 });
      } catch (e) {
        return { ok: false, error: '模型调用失败：' + ((e && e.message) || e), step, history };
      }
      const txt = String((r && r.content) || '').trim();
      const actPlan = this._parse(txt);
      if (!actPlan) {
        /* 模型没按格式来：把它的原话当成答案收掉，别死循环 */
        return { ok: true, done: true, answer: txt.slice(0, 2000), step, history, raw: true };
      }
      if (actPlan.done) {
        return { ok: true, done: true, answer: actPlan.summary || actPlan.thought || '', step, history };
      }
      const act = actPlan.action || {};
      if (o.onThought && actPlan.thought) { try { o.onThought(actPlan.thought, step); } catch (e) { /* ignore */ } }

      /* 坐标换算：模型在缩小图上量的点，乘 scale 才是物理像素 */
      let note = act.type || '?';
      if (act.type === 'click' || act.type === 'move' || act.type === 'scroll') {
        if (act.x != null && act.y != null) {
          const p = this.toScreen(act.x, act.y, shot);
          note += ' (' + p.x + ',' + p.y + ')';
          act.x = p.x; act.y = p.y;
        }
      } else if (act.type === 'drag' && Array.isArray(act.path)) {
        act.path = act.path.map(q => { const p = this.toScreen(q[0], q[1], shot); return [p.x, p.y]; });
        note += ' ' + act.path.length + ' 点';
      } else if (act.type === 'type') {
        note += ' "' + String(act.text || '').slice(0, 24) + '"';
      } else if (act.type === 'key') {
        note += ' ' + (act.keys || []).join('+');
      }

      let exec = { ok: true };
      if (act.type && act.type !== 'screenshot') {
        exec = await this.act(act);
        if (!exec.ok) note += ' → 失败：' + (exec.error || '');
      }
      history.push(note);
      if (o.onStep) { try { o.onStep({ step, thought: actPlan.thought, note, exec }); } catch (e) { /* ignore */ } }

      /* 动作之后重新看一眼。wait 类动作给系统一点时间 */
      const settle = act.type === 'wait' ? 200 : 260;
      await new Promise(res => setTimeout(res, settle));
      shot = await this.shot({ maxw, window: !!o.window });
      if (!shot || !shot.ok) return { ok: false, error: '重新截图失败：' + ((shot && shot.error) || ''), step, history };
    }
    return { ok: false, error: '步数用尽（' + maxSteps + ' 步）还没完成', history };
  },

  /* 从模型输出里抠出动作 JSON：容忍代码块、前后废话、单引号 */
  _parse(txt) {
    let s = String(txt || '').trim();
    s = s.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try {
      const o = JSON.parse(s.slice(a, b + 1));
      if (o && typeof o === 'object' && (o.done || o.action)) return o;
    } catch (e) { /* 不是 JSON，交给调用方当答案 */ }
    return null;
  },
};

/* 挂到 window 供将来取用，但不进 Pages、不进工具集、也不在 index.html 引用 */
if (typeof window !== 'undefined') window.PCUse = PCUse;
