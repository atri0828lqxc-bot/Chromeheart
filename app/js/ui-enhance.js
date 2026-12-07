/* ===== UI 增强：滑动条细准焦按钮 / 文本框自定义拖拽把手 =====
   两件事：
   1) <fine-range> 组件：包住一个 <input type="range">，右侧给一对 ‹ › 细准焦按钮（按住可连续微调）。
   2) 所有 textarea 的原生 resize 把手换成自己的把手：改用 pointer capture 拖拽，
      鼠标移出窗口也继续跟随；松手时吞掉那次 click，避免 .modal-mask 的 @click.self 把弹窗关掉。
*/
(function () {
  /* ---------- 1. 细准焦 ---------- */
  window.FineRange = {
    template: `
      <span class="fr">
        <slot></slot>
        <span class="fr-knob" title="细准焦：点一下走一步，按住连续微调">
          <button type="button" class="fr-b" @mousedown.prevent="start(-1)" @mouseup="stop" @mouseleave="stop" @blur="stop">‹</button>
          <button type="button" class="fr-b" @mousedown.prevent="start(1)" @mouseup="stop" @mouseleave="stop" @blur="stop">›</button>
        </span>
      </span>`,
    methods: {
      input() { return this.$el.querySelector('input[type="range"]'); },
      /* 细步长：整体步长 ≥1 时走 1；更细的（如 0.1）走它的 1/10 */
      stepOf(el) {
        const s = parseFloat(el.step);
        if (!s || isNaN(s)) return 1;
        return s >= 1 ? 1 : s / 10;
      },
      nudge(dir) {
        const el = this.input();
        if (!el) return;
        const min = el.min === '' ? 0 : parseFloat(el.min);
        const max = el.max === '' ? 100 : parseFloat(el.max);
        const d = this.stepOf(el);
        let v = (parseFloat(el.value) || 0) + dir * d;
        v = Math.min(max, Math.max(min, v));
        v = Math.round(v * 1e6) / 1e6;
        el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      },
      start(dir) {
        this.nudge(dir);
        clearTimeout(this._t); clearInterval(this._i);
        this._t = setTimeout(() => { this._i = setInterval(() => this.nudge(dir), 60); }, 320);
      },
      stop() {
        clearTimeout(this._t); clearInterval(this._i);
        const el = this.input();
        if (el) el.dispatchEvent(new Event('change', { bubbles: true }));
      },
    },
    beforeUnmount() { this.stop(); },
  };

  /* ---------- 2. textarea 拖拽把手 ---------- */
  const decorate = (t) => {
    if (!t || t.dataset.rz) return;
    const cs = getComputedStyle(t);
    if (!/both|vertical|horizontal/.test(cs.resize)) return;
    t.dataset.rz = '1';
    t.style.resize = 'none';                      // 关掉原生把手：它会在弹窗外松手时触发 mask 的 click
    const host = t.parentElement;
    if (!host) return;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';

    const g = document.createElement('span');
    g.className = 'rz-grip';
    g._ta = t;
    g.title = '拖拽调整大小（移出窗口也不会中断）';
    host.appendChild(g);

    const place = () => {
      if (!t.isConnected) { g.remove(); return; }
      const hr = host.getBoundingClientRect(), tr = t.getBoundingClientRect();
      g.style.left = (tr.right - hr.left - 13) + 'px';
      g.style.top = (tr.bottom - hr.top - 13) + 'px';
    };
    place();
    try { new ResizeObserver(place).observe(t); } catch (e) { /* 老内核忽略 */ }

    const canW = /both|horizontal/.test(cs.resize);
    g.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      const r0 = t.getBoundingClientRect();
      const y0 = e.clientY, x0 = e.clientX, h0 = r0.height, w0 = r0.width;
      const minH = parseFloat(cs.minHeight) || 48;
      document.body.classList.add('rz-dragging');
      try { g.setPointerCapture(e.pointerId); } catch (_) {}

      const mv = (ev) => {
        const h = Math.max(minH, Math.min(760, h0 + ev.clientY - y0));
        t.style.height = h + 'px';
        if (canW) t.style.width = Math.max(160, w0 + ev.clientX - x0) + 'px';
        place();
      };
      const up = () => {
        g.removeEventListener('pointermove', mv);
        g.removeEventListener('pointerup', up);
        g.removeEventListener('pointercancel', up);
        document.body.classList.remove('rz-dragging');
        try { g.releasePointerCapture(e.pointerId); } catch (_) {}
        /* 拖动结束浏览器会补一个 click，落到 .modal-mask 上就会 @click.self 收掉弹窗——吞掉它 */
        const swallow = (ce) => { ce.stopPropagation(); ce.preventDefault(); };
        document.addEventListener('click', swallow, true);
        setTimeout(() => document.removeEventListener('click', swallow, true), 80);
      };
      g.addEventListener('pointermove', mv);
      g.addEventListener('pointerup', up);
      g.addEventListener('pointercancel', up);
    });
  };

  const sweep = (root) => {
    (root || document).querySelectorAll('textarea').forEach(decorate);
  };

  const install = () => {
    sweep(document);
    const mo = new MutationObserver((muts) => {
      muts.forEach((m) => m.addedNodes.forEach((n) => {
        if (n.nodeType !== 1) return;
        if (n.tagName === 'TEXTAREA') decorate(n);
        else if (n.querySelector) n.querySelectorAll('textarea').forEach(decorate);
      }));
    });
    mo.observe(document.body, { childList: true, subtree: true });
    /* 弹窗关掉后把手会跟着 textarea 一起消失；这里兜底清掉可能残留的孤儿把手 */
    setInterval(() => {
      document.querySelectorAll('.rz-grip').forEach((g) => {
        if (!g._ta || !g._ta.isConnected) g.remove();
      });
    }, 2500);
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
  else install();
})();

/* ===== 3. 细准焦滚动条 =====
   给「会话列表 / 页面（数据概况、会话管理…）/ 弹窗正文（编辑）」换掉原生 7px 细条：
   - 滑块加粗到 12px，靠近时整条高亮；
   - 鼠标落在滑块上，滑块正上方 / 正下方紧贴着浮出两个圆按钮，点一下走 1.5px；
   - 按住不放，每次移动的刻度按 1.3 倍指数增长（1.5 → 2 → 2.6 → …上限 220），适合「先精调再快跑」；
   - 滑块与按钮之间留 260ms 宽限，鼠标从滑块移到按钮上不会掉吸附；
   - 鼠标靠近右边缘时，命中区从 16px 向左扩展到 34px（左右都算），滑轨整体上下各让出按钮大小的余量。*/
(function () {
  const BTN = 20, GAP = 3, BALL = 12, MIN_THUMB = 36;
  const PAD_B = BTN + GAP + 2;                    // 轨道下方让出按钮
  const PAD_T = BALL + 6 + BTN + GAP + 2;         // 轨道上方让出「小球 + 按钮」
  const STEP = 1.5, W_IDLE = 16, W_NEAR = 34;
  /* 会话列表 / 页面（数据概况、会话管理…）/ 弹窗正文 / 聊天消息区 / 弹窗里的多行文本框 */
  const SEL = '.conv-list, .page, .modal-body, .msgs, textarea.textarea';
  const hosts = new Map();

  /* 滑条离容器右缘的距离：按住顶部小球左右拖出来的，按容器类型分别记住 */
  const LSK = 'ch.fs.inset';
  let insets = {};
  try { insets = JSON.parse(localStorage.getItem(LSK)) || {}; } catch (_) { insets = {}; }
  const kindOf = (h) => h.classList.contains('msgs') ? 'msgs'
    : h.classList.contains('conv-list') ? 'conv'
    : (h.tagName === 'TEXTAREA') ? 'text' : 'page';
  const getInset = (k) => {
    const v = Number(insets[k]);
    return (v >= 0 && v <= 200) ? v : 2;
  };
  const saveInsets = () => { try { localStorage.setItem(LSK, JSON.stringify(insets)); } catch (_) {} };
  let raf = 0, topLayer = null;

  /* 盖在最上面的那层「浮层」：弹窗 / 抽屉 / 记忆册浮层。
     它一开，背后所有容器的滚动条都要收起来，否则会浮在浮层上面（之前导航抽屉上就多出一条）。*/
  const LAYERS = '.modal-mask, .drawer-mask, .mb-overlay';

  const schedule = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const ls = document.querySelectorAll(LAYERS);
      topLayer = ls.length ? ls[ls.length - 1] : null;   // 每帧只查一次
      hosts.forEach(sync);
    });
  };

  const chev = (up) => '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor"'
    + ' stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="'
    + (up ? '6 15 12 9 18 15' : '6 9 12 15 18 9') + '"/></svg>';

  function sync(s) {
    const h = s.host;
    if (!h.isConnected) { s.root.remove(); hosts.delete(h); h.__fs = false; return; }
    const layer = topLayer;
    const r = h.getBoundingClientRect();
    const sh = h.scrollHeight, ch = h.clientHeight;
    const ok = (!layer || layer.contains(h))
      && sh > ch + 2 && r.height > 70 && r.width > 90
      && r.bottom > 0 && r.top < window.innerHeight;
    if (!ok) { if (s.shown) { s.root.style.display = 'none'; s.shown = false; } return; }
    if (!s.shown) { s.root.style.display = ''; s.shown = true; }

    const topPad = s.ball ? PAD_T : PAD_B;          // 有小球的那条多让一截
    const railTop = r.top + topPad;
    const railH = Math.max(30, r.height - topPad - PAD_B);
    const thumbH = Math.max(MIN_THUMB, Math.min(railH, railH * (ch / sh)));
    const travel = Math.max(0, railH - thumbH);
    const max = sh - ch;
    const p = max > 0 ? Math.min(1, Math.max(0, h.scrollTop / max)) : 0;
    const ty = railTop + travel * p;
    const w = s.near ? W_NEAR : W_IDLE;
    const inset = getInset(s.kind);

    s.travel = travel; s.thumbH = thumbH; s.inset = inset;
    s.root.style.left = (r.right - w - inset) + 'px';
    s.root.style.width = w + 'px';
    s.root.style.top = r.top + 'px';
    s.root.style.height = r.height + 'px';
    s.rail.style.top = (railTop - r.top) + 'px';
    s.rail.style.height = railH + 'px';
    s.thumb.style.top = (ty - r.top) + 'px';
    s.thumb.style.height = thumbH + 'px';
    s.up.style.top = Math.max(1, (ty - r.top) - BTN - GAP) + 'px';
    s.dn.style.top = Math.min(r.height - BTN - 1, (ty - r.top) + thumbH + GAP) + 'px';

    /* 角色重点色：容器上挂了 --fs-cc 就透传过来（滑块 / 按钮 / 小球一起换色），没挂就退回主题色 */
    if (s.shown && Date.now() - (s.ccAt || 0) > 400) {
      s.ccAt = Date.now();
      const cc = getComputedStyle(h).getPropertyValue('--fs-cc').trim();
      if (cc && cc !== s.cc) { s.cc = cc; s.root.style.setProperty('--fs-cc', cc); }
      else if (!cc && s.cc) { s.cc = ''; s.root.style.removeProperty('--fs-cc'); }
    }
  }

  const holdOn = (s) => {
    clearTimeout(s.tHold);
    if (s.hold) return;
    s.hold = true; s.root.classList.add('hold');
  };
  const holdOff = (s) => {
    clearTimeout(s.tHold);
    s.tHold = setTimeout(() => {
      if (s.drag) return;
      s.hold = false; s.root.classList.remove('hold');
    }, 260);
  };
  /* 松手时如果鼠标还停在这个部件上，保持吸附；真的移开才收 */
  const releaseHold = (s, el) => {
    if (el && el.matches && el.matches(':hover')) { clearTimeout(s.tHold); return; }
    holdOff(s);
  };

  const scrollTo = (s, v) => {
    const max = s.host.scrollHeight - s.host.clientHeight;
    const n = Math.min(max, Math.max(0, v));
    if (Math.abs(n - s.host.scrollTop) < 0.5) return;
    /* 聊天区 .msgs 带 scroll-behavior:smooth，直接赋值会被动画吃掉，1.5px 的细调根本走不动 */
    const prev = s.host.style.scrollBehavior;
    s.host.style.scrollBehavior = 'auto';
    s.host.scrollTop = n;
    s.host.style.scrollBehavior = prev;
    schedule();
  };

  /* 按住连发：刻度指数增长 */
  function wireBtn(s, el, dir) {
    el.addEventListener('mouseenter', () => holdOn(s));
    el.addEventListener('mouseleave', () => holdOff(s));
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      holdOn(s);
      let step = STEP, carry = 0, to = 0, iv = 0;
      const go = (d) => {
        carry += d;
        const whole = carry > 0 ? Math.floor(carry) : Math.ceil(carry);
        if (!whole) return;
        carry -= whole;
        scrollTo(s, s.host.scrollTop + whole);
      };
      go(dir * step);
      to = setTimeout(() => {
        iv = setInterval(() => {
          step = Math.min(220, step * 1.3);      // 指数增长
          go(dir * step);
        }, 80);
      }, 240);
      const stop = () => {
        clearTimeout(to); clearInterval(iv);
        window.removeEventListener('pointerup', stop);
        window.removeEventListener('pointercancel', stop);
        releaseHold(s, el);
      };
      window.addEventListener('pointerup', stop);
      window.addEventListener('pointercancel', stop);
    });
  }

  function startDrag(s, e, el) {
    const max = s.host.scrollHeight - s.host.clientHeight;
    s.drag = { y0: e.clientY, st0: s.host.scrollTop, k: max / Math.max(1, s.travel) };
    try { el.setPointerCapture(e.pointerId); } catch (_) {}
    document.body.classList.add('fs-drag');
    holdOn(s);
  }

  function attach(host) {
    if (host.__fs || !host.matches || !host.matches(SEL)) return;
    host.__fs = true;
    host.classList.add('fs-on');

    const kind = kindOf(host);
    const root = document.createElement('div');
    root.className = 'fsc';
    root.style.display = 'none';                 // 首次 sync 之前不闪一下空白层
    root.innerHTML = '<div class="fsc-rail"></div><div class="fsc-thumb"></div>'
      + '<button type="button" class="fsc-btn up" tabindex="-1" title="细准焦：点一下移 1.5px，按住指数加速">' + chev(true) + '</button>'
      + '<button type="button" class="fsc-btn dn" tabindex="-1" title="细准焦：点一下移 1.5px，按住指数加速">' + chev(false) + '</button>'
      + (kind === 'text' ? '' : '<span class="fsc-ball" title="按住 0.2 秒再左右拖：把滑条挪个位置"></span>');
    document.body.appendChild(root);

    const s = {
      host, root, kind, shown: false, near: false, hold: false, drag: null,
      tHold: 0, travel: 1, thumbH: MIN_THUMB, inset: 2, cc: '', ccAt: 0,
      rail: root.querySelector('.fsc-rail'),
      thumb: root.querySelector('.fsc-thumb'),
      up: root.querySelector('.fsc-btn.up'),
      dn: root.querySelector('.fsc-btn.dn'),
      ball: root.querySelector('.fsc-ball'),
    };
    hosts.set(host, s);

    /* 顶部小球：按住 0.2s 进入「挪位置」，左右拖改滑条离右缘的距离，松手存本地 */
    if (s.ball) {
      let ready = false, x0 = 0, base = 0, tid = 0, pid = 0;
      const endMove = () => {
        clearTimeout(tid);
        s.ball.removeEventListener('pointermove', mv);
        s.ball.removeEventListener('pointerup', endMove);
        s.ball.removeEventListener('pointercancel', endMove);
        try { s.ball.releasePointerCapture(pid); } catch (_) {}
        if (ready) {
          saveInsets();
          root.classList.remove('moving');
          document.body.classList.remove('fs-drag');
        }
        ready = false;
      };
      const mv = (ev) => {
        if (!ready) return;
        insets[s.kind] = Math.min(200, Math.max(0, base + (x0 - ev.clientX)));
        schedule();
      };
      s.ball.addEventListener('pointerdown', (e) => {
        e.preventDefault(); e.stopPropagation();
        pid = e.pointerId; x0 = e.clientX; base = getInset(s.kind);
        try { s.ball.setPointerCapture(pid); } catch (_) {}
        s.ball.addEventListener('pointermove', mv);
        s.ball.addEventListener('pointerup', endMove);
        s.ball.addEventListener('pointercancel', endMove);
        clearTimeout(tid);
        tid = setTimeout(() => {
          ready = true;
          root.classList.add('moving');
          document.body.classList.add('fs-drag');
        }, 200);
      });
    }

    host.addEventListener('scroll', schedule, { passive: true });

    s.thumb.addEventListener('mouseenter', () => holdOn(s));
    s.thumb.addEventListener('mouseleave', () => holdOff(s));
    s.thumb.addEventListener('contextmenu', (e) => e.preventDefault());
    s.thumb.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      startDrag(s, e, s.thumb);
    });
    s.thumb.addEventListener('pointermove', (e) => {
      if (!s.drag) return;
      scrollTo(s, s.drag.st0 + (e.clientY - s.drag.y0) * s.drag.k);
    });
    const endDrag = (ev) => {
      if (!s.drag) return;
      s.drag = null;
      document.body.classList.remove('fs-drag');
      releaseHold(s, ev && ev.currentTarget);
    };
    s.thumb.addEventListener('pointerup', endDrag);
    s.thumb.addEventListener('pointercancel', endDrag);

    /* 点/拖滑轨：先跳到落点，再接着拖 */
    s.rail.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      const rr = s.rail.getBoundingClientRect();
      const max = host.scrollHeight - host.clientHeight;
      const t = Math.min(1, Math.max(0, (e.clientY - rr.top - s.thumbH / 2) / Math.max(1, s.travel)));
      scrollTo(s, t * max);
      startDrag(s, e, s.rail);
    });
    s.rail.addEventListener('pointermove', (e) => {
      if (!s.drag) return;
      scrollTo(s, s.drag.st0 + (e.clientY - s.drag.y0) * s.drag.k);
    });
    s.rail.addEventListener('pointerup', endDrag);
    s.rail.addEventListener('pointercancel', endDrag);
    s.rail.addEventListener('mouseenter', () => holdOn(s));
    s.rail.addEventListener('mouseleave', () => holdOff(s));

    wireBtn(s, s.up, -1);
    wireBtn(s, s.dn, 1);

    try { new ResizeObserver(schedule).observe(host); } catch (_) {}
    /* 抽屉滑入 / 弹窗弹出是带动画的，前 24 帧逐帧跟随，避免滚动条「跳」到终点 */
    let n = 0;
    const burst = () => { schedule(); if (++n < 24) requestAnimationFrame(burst); };
    burst();
  }

  /* 鼠标靠近右边缘：命中区左右延申 */
  window.addEventListener('mousemove', (e) => {
    if (!hosts.size) return;
    const x = e.clientX, y = e.clientY;
    let dirty = false;
    hosts.forEach((s) => {
      if (!s.shown) return;
      const r = s.host.getBoundingClientRect();
      const railX = r.right - (s.inset || 0);
      const near = y >= r.top - 6 && y <= r.bottom + 6 && x >= railX - 29 && x <= railX + 9;
      if (near === s.near) return;
      s.near = near;
      s.root.classList.toggle('near', near);
      dirty = true;
    });
    if (dirty) schedule();
  }, { passive: true });

  window.addEventListener('resize', schedule);
  document.addEventListener('scroll', schedule, true);

  const sweep = (root) => {
    if (!root || root.nodeType !== 1) return;
    if (root.classList && root.classList.contains('fsc')) return;   // 自己注入的覆盖层，不算
    if (root.matches && root.matches(SEL)) attach(root);
    if (root.querySelectorAll) root.querySelectorAll(SEL).forEach(attach);
  };

  const install = () => {
    sweep(document.body);
    new MutationObserver((muts) => {
      let dirty = false;
      muts.forEach((m) => {
        m.addedNodes.forEach((n) => {
          if (n.nodeType !== 1) return;
          if (n.classList && n.classList.contains('fsc')) return;
          dirty = true;
          sweep(n);
        });
        if (m.removedNodes.length) dirty = true;
      });
      if (dirty && hosts.size) schedule();
    }).observe(document.body, { childList: true, subtree: true });
    /* 抽屉滑入动画、页面切换等会短暂错位，定时校准一次 */
    setInterval(() => { if (hosts.size) schedule(); }, 700);
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
  else install();
})();

/* ===== Alt + 点击任意图片：显示像素 / 比例 / 格式 / 大小 =====
   画墙等外部插件自带的预览不显示元数据，这里用全局浮层补齐，不改插件代码。 */
(function () {
  var box = null;
  function close() { if (box) { box.remove(); box = null; } }
  function gcd(a, b) { while (b) { var t = a % b; a = b; b = t; } return a || 1; }
  function show(img) {
    close();
    var w = img.naturalWidth || 0, h = img.naturalHeight || 0;
    if (!w || !h) return;
    var src = img.currentSrc || img.src || '';
    var bytes = /^data:/.test(src) ? Math.round((src.length - src.indexOf(',') - 1) * 0.75) : 0;
    var d = gcd(w, h);
    var size = bytes ? (bytes >= 1048576 ? (bytes / 1048576).toFixed(2) + ' MB' : Math.round(bytes / 1024) + ' KB') : '外链（未知）';
    var mime = (src.match(/^data:([^;/]+)/) || [])[1] || (src.match(/\.(png|jpe?g|webp|gif|bmp)/i) || [])[1] || '未知';
    var row = function (k, v) {
      return '<div style="display:flex;justify-content:space-between;gap:10px"><span style="color:#94a4be">' + k + '</span><b style="color:#f4f8ff">' + v + '</b></div>';
    };
    box = document.createElement('div');
    box.style.cssText = 'position:fixed;z-index:99999;right:16px;top:50%;transform:translateY(-50%);width:212px;padding:12px 14px;border-radius:12px;background:rgba(14,20,32,.96);border:1px solid rgba(255,255,255,.16);color:#e8f0ff;font:12.5px/1.95 system-ui;box-shadow:0 12px 34px rgba(0,0,0,.55)';
    box.innerHTML = row('尺寸', w + ' × ' + h)
      + row('比例', (w / d) + ':' + (h / d) + ' · ' + (w / h).toFixed(3))
      + row('像素', ((w * h) / 1e6).toFixed(2) + ' MP')
      + row('格式', String(mime).toUpperCase())
      + row('大小', size);
    document.body.appendChild(box);
    setTimeout(close, 6000);
  }
  document.addEventListener('click', function (e) {
    if (!e.altKey) return;
    var t = e.target;
    if (!t || t.tagName !== 'IMG') return;
    e.preventDefault();
    e.stopPropagation();
    show(t);
  }, true);
  window.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
})();
