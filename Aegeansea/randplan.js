/* Aegeansea/randplan.js — 每日随机时刻表（共享模块）
 * 供 clockwork / mindcore 等插件共用，挂在 window.RandPlan。
 *
 * 两族语义（对应设置里「随机种子团」的两种备注）：
 *   概率型 poisson / sine
 *     先按概率模型在全天撒「想写」的时刻，主机没在线的那些**直接丢弃**；
 *     期望 N 次，实际不一定够 N 次（有几天多、有几天少）。
 *   定额型 strat / shaped
 *     只在**在线时段内**采样，主机在线就一定执行满 N 次；适合搭配作息。
 *
 * 所有时刻都是「相对用户日起点」的 0~24 小时（用户日起点 = 睡眠窗口中点，
 * 见 clockwork 的 rolloverMin）。这样跨零点作息不会把一天劈成两半。
 *
 * 确定性：同 (dayKey, taskId, algo, N, λ) → 同一张表，断电/重启可重算。
 */
(function () {
  'use strict';

  var VERSION = '1.1.0';

  var ALGOS = [
    {
      key: 'poisson', name: '泊松事件流', short: '泊松', kind: 'prob',
      note: '期望 N 次，主机在线时不一定执行满 N 次 —— 没在线的时刻按概率丢弃。',
      detail: '把「想写」当成独立随机事件，相邻两次的间隔服从指数分布。真实感最强，但一天可能多也可能少。'
    },
    {
      key: 'sine', name: '正弦伪随机', short: '正弦', kind: 'prob',
      note: '期望 N 次，最密的地方是你作息时段的中点；未在线的时刻同样被丢弃，实际次数会少于 N。',
      detail: '用 sin² 概率密度采样，峰落在清醒窗口的中点（不是固定 12 点），向两端递减。'
    },
    {
      key: 'strat', name: '分层抖动', short: '分层', kind: 'fixed',
      note: '主机在线就一定执行满 N 次（适合搭配作息）—— 把时段切成 N 份各取一点。',
      detail: '间隔最均匀、不会两封贴在一起；想把时刻压进作息窗口又不想少次数时用它。'
    },
    {
      key: 'shaped', name: '双峰形状', short: '双峰', kind: 'fixed',
      note: '主机在线就一定执行满 N 次（适合搭配作息）—— 作息前段与后段各一个高峰，最像人写的。',
      detail: '高峰放在清醒窗口的 18% 与 78% 处，其余时段稀疏；次数仍然保满。'
    }
  ];
  var ALGO_MAP = {};
  ALGOS.forEach(function (a) { ALGO_MAP[a.key] = a; });

  /* ---------- 确定性随机 ---------- */
  function seedOf() {
    var h = 2166136261;
    for (var i = 0; i < arguments.length; i++) {
      var s = String(arguments[i] == null ? '' : arguments[i]);
      for (var j = 0; j < s.length; j++) { h ^= s.charCodeAt(j); h = Math.imul(h, 16777619); }
      h ^= 0x9e3779b9;
    }
    return h >>> 0;
  }
  /* mulberry32：比 LCG 的短程相关弱得多，间隔序列不会成串 */
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  /* ---------- 时间小工具 ---------- */
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function dayKeyOf(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  /* 用户日起点 = 最近一个更替点（rollMin 为分钟） */
  function userDay0(now, rollMin) {
    var d = new Date(now);
    var mid = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() + (rollMin || 0) * 60000;
    return now >= mid ? mid : mid - 86400000;
  }
  /* 钟点（分钟 0~1439）→ 相对用户日起点的偏移小时 0~24 */
  function relHour(minuteOfDay, rollMin) {
    return (((Number(minuteOfDay) || 0) - (rollMin || 0)) % 1440 + 1440) % 1440 / 60;
  }
  function fmtHour(h) {
    var m = Math.round(h * 60) % 1440;
    return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60);
  }

  /* ---------- 在线时段：[[a,b],...]（相对小时，已按用户日对齐，不跨零点）---------- */
  function normSegs(segs) {
    var out = [];
    (segs || []).forEach(function (g) {
      var a = Math.max(0, Math.min(24, Number(g[0])));
      var b = Math.max(0, Math.min(24, Number(g[1])));
      if (isFinite(a) && isFinite(b) && b - a > 0.01) out.push([a, b]);
    });
    if (!out.length) out.push([0, 24]);
    out.sort(function (p, q) { return p[0] - q[0]; });
    return out;
  }
  function inside(segs, t) {
    for (var i = 0; i < segs.length; i++) if (t >= segs[i][0] && t < segs[i][1]) return true;
    return false;
  }
  /* 在线总长 / 把「在线进度 s」映射回钟点 */
  function segsLen(segs) {
    var n = 0;
    segs.forEach(function (g) { n += g[1] - g[0]; });
    return n;
  }
  function sToHour(segs, s) {
    var acc = 0;
    for (var i = 0; i < segs.length; i++) {
      var len = segs[i][1] - segs[i][0];
      if (s <= acc + len) return segs[i][0] + (s - acc);
      acc += len;
    }
    return segs[segs.length - 1][1] - 1e-6;
  }
  function clampHours(arr) {
    return arr.map(function (t) { return Math.max(0, Math.min(23.9997, Math.round(t * 3600) / 3600)); });
  }
  function minGapFilter(times, gapMin) {
    if (!(gapMin > 0)) return times;
    var gap = gapMin / 60, out = [];
    times.forEach(function (t) {
      if (!out.length || t - out[out.length - 1] >= gap) out.push(t);
    });
    return out;
  }
  /* 定额型必须保 N：挤在一起的往后推，推到尾巴越界就整体回压 */
  function spread(times, gapMin, hi) {
    if (!(gapMin > 0)) return times;
    var gap = gapMin / 60, out = times.slice();
    for (var i = 1; i < out.length; i++) if (out[i] - out[i - 1] < gap) out[i] = out[i - 1] + gap;
    var over = out.length ? out[out.length - 1] - (hi == null ? 24 : hi) : 0;
    if (over > 0) {
      for (var j = out.length - 1; j >= 0; j--) out[j] -= over;
      for (var k = 1; k < out.length; k++) if (out[k] - out[k - 1] < gap) out[k] = out[k - 1] + gap;
    }
    return out;
  }

  /* ---------- 权重（形状）---------- */
  function shapeWeight(t, peaks, sigma) {
    var s = sigma > 0 ? sigma : 2.4, w = 0;
    for (var i = 0; i < peaks.length; i++) {
      w += peaks[i][1] * Math.exp(-Math.pow(t - peaks[i][0], 2) / (2 * s * s));
    }
    return w || 1e-6;
  }
  /* 正弦：峰位 peak 默认取作息中点（不再固定 12:00） */
  function sineWeight(t, peak) {
    var p = (peak == null) ? 12 : peak;
    return Math.pow(Math.sin(Math.PI * (t - p + 12) / 24), 2) + 1e-6;
  }

  /* 定额型：在在线时段内按（可选）权重分层取 N 个点 */
  function sampleFixed(n, segs, rand, weightFn, gapMin) {
    var total = segsLen(segs);
    if (!(total > 0) || n <= 0) return [];
    var M = 720, pts = [], acc = 0, step = total / M;
    for (var i = 0; i <= M; i++) {
      var s = i * step, t = sToHour(segs, s);
      acc += (weightFn ? weightFn(t) : 1) * step;
      pts.push([s, acc]);
    }
    var totalW = acc || 1;
    function inv(u) {
      var target = Math.max(0, Math.min(totalW, u * totalW));
      var lo = 0, hi = M;
      while (lo < hi) {
        var mid = (lo + hi) >> 1;
        if (pts[mid][1] < target) lo = mid + 1; else hi = mid;
      }
      return sToHour(segs, pts[lo][0]);
    }
    var times = [];
    for (var k = 0; k < n; k++) times.push(inv((k + rand()) / n));
    times.sort(function (a, b) { return a - b; });
    return spread(times, gapMin, total >= 24 ? 24 : segs[segs.length - 1][1]);
  }

  /* 概率型：全天撒点（可按权重），落在在线时段外的一律丢弃 */
  function sampleProb(o, rand) {
    var n = Math.max(0, Math.round(Number(o.will) || 0));
    var lam = Number(o.lam);
    var want = [], i;
    if (o.algo === 'poisson') {
      var L = lam > 0 ? lam : (n > 0 ? n / 24 : 1);
      var t = 0;
      for (;;) {
        t += -Math.log(1 - rand() + 1e-12) / L;
        if (t >= 24) break;
        want.push(t);
        if (want.length > 4000) break;
      }
    } else {
      /* 正弦：拒绝采样凑够 N 个「意愿」时刻（全天，不看在线） */
      var guard = 0;
      while (want.length < n && guard++ < 200000) {
        var x = rand() * 24;
        if (rand() < sineWeight(x, o.mid)) want.push(x);
      }
      want.sort(function (a, b) { return a - b; });
    }
    return want;
  }

  /* ---------- 主入口 ---------- */
  /* opts: { dayKey, taskId, algo, will, lam, online:[[a,b]], minGapMin, peaks, sigma } */
  function planDay(opts) {
    var o = opts || {};
    var key = ALGO_MAP[o.algo] ? o.algo : 'shaped';
    var algo = ALGO_MAP[key];
    var will = Math.max(0, Math.round(Number(o.will) || 0));
    var lam = Number(o.lam) > 0 ? Number(o.lam) : (will > 0 ? will / 24 : 0);
    var segs = normSegs(o.online);
    var gapMin = Math.max(0, Number(o.minGapMin) || 0);
    /* 峰位跟着用户作息走：正弦峰=清醒窗口中点，双峰=窗口前/后段（18% 与 78%），
     * 带宽按窗口长度缩放 —— 作息不是 07:00~23:00 时，密度高的地方也跟着挪 */
    var a0 = segs[0][0], b0 = segs[segs.length - 1][1];
    var winLen = Math.max(0.5, b0 - a0);
    var mid = (a0 + b0) / 2;
    var peaks = (Array.isArray(o.peaks) && o.peaks.length)
      ? o.peaks
      : [[a0 + winLen * 0.18, 1], [a0 + winLen * 0.78, 1.25]];
    var sigma = Number(o.sigma) > 0 ? Number(o.sigma) : Math.max(0.8, winLen * 0.15);
    /* 种子：日期 + 任务/角色 + 算法 + 意愿参数（不含作息，改作息不会重排整表） */
    var rand = mulberry32(seedOf(o.dayKey, o.taskId, key, will, lam.toFixed(4)));

    var want, times;
    if (algo.kind === 'prob') {
      want = sampleProb({ algo: key, will: will, lam: lam, mid: mid }, rand);
      times = want.filter(function (t) { return inside(segs, t); });   // ← 未在线：丢弃
      times = minGapFilter(clampHours(times), gapMin);
    } else {
      var wf = key === 'shaped' ? function (t) { return shapeWeight(t, peaks, sigma); } : null;
      times = sampleFixed(will, segs, rand, wf, gapMin);
      times = clampHours(times);
      want = times.slice();                                            // 定额型：意愿 = 实际
    }
    times.sort(function (a, b) { return a - b; });
    return {
      algo: key, kind: algo.kind, name: algo.name,
      want: want.length, dropped: Math.max(0, want.length - times.length),
      times: times
    };
  }

  /* 从 now 起最近的一个计划时刻（时间戳）；rollMin = 用户日更替点分钟 */
  function nextAfter(opts, now, rollMin) {
    now = Number(now) || Date.now();
    var r = Number(rollMin) || 0;
    var base = userDay0(now, r);
    var best = null;
    for (var d = 0; d <= 2; d++) {
      var day0 = base + d * 86400000;
      var p = planDay(Object.assign({}, opts, { dayKey: dayKeyOf(day0 + 60000) }));
      for (var i = 0; i < p.times.length; i++) {
        var ts = day0 + Math.round(p.times[i] * 3600000);
        if (ts > now + 2000 && (best === null || ts < best)) best = ts;
      }
      if (best !== null) break;   // 今天还有就先用，没有才看后面
    }
    return best;
  }

  /* 整天的时刻表（给面板预览用） */
  function dayPlan(opts, now, rollMin) {
    var r = Number(rollMin) || 0;
    var day0 = userDay0(Number(now) || Date.now(), r);
    return planDay(Object.assign({}, opts, { dayKey: dayKeyOf(day0 + 60000) }));
  }

  window.RandPlan = {
    VERSION: VERSION,
    ALGOS: ALGOS,
    algoOf: function (k) { return ALGO_MAP[k] || ALGO_MAP.shaped; },
    isFixed: function (k) { return (ALGO_MAP[k] || ALGO_MAP.shaped).kind === 'fixed'; },
    seedOf: seedOf,
    mulberry32: mulberry32,
    planDay: planDay,
    nextAfter: nextAfter,
    dayPlan: dayPlan,
    userDay0: userDay0,
    relHour: relHour,
    fmtHour: fmtHour,
    dayKeyOf: dayKeyOf
  };
})();
