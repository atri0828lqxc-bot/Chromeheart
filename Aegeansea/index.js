/* Aegeansea · 引导注册（bootstrap）
 * 职责：读取同目录 manifest.json → 按清单顺序注入各插件脚本 → 插件统一用 AE.register 注册。
 * 插件写法（在各自 main.js 里）：
 *   AE.register({ id, name, version, desc, onLoad(){} })
 * 可选能力：
 *   AE.addShrineItem({ key, label, icon, run })  → 在聊天页「祂居」折叠栏里加一个入口
 *   AE.log(msg, kind)                            → 写运行日志
 * 目录约定：Aegeansea/<manifest.plugins[].dir>/<entry>，通过 /Aegeansea/ 静态路由访问。
 */
(function () {
  const AE = window.AE = window.AE || {};
  AE.version = '1.0.0';
  AE.defs = [];
  AE.shrineItems = [];
  AE.base = '/Aegeansea/';

  AE.log = function (msg, kind) {
    try { store.log('Aegeansea · ' + msg, kind || 'info'); } catch (e) { /* 应用未就绪时忽略 */ }
  };

  /* 核心是否就绪：注意 CH / store 是主程序脚本里的顶层 const，
   * 只存在于全局词法环境，不会挂到 window 上，所以必须用 typeof 探测而不是 window.CH */
  AE.coreReady = function () {
    try { return typeof CH !== 'undefined' && typeof store !== 'undefined' && !!store; }
    catch (e) { return false; }
  };

  /* 统一注册入口：同一 id 重复注册时后者覆盖前者
   * 同时接入主程序 CH：让插件具备 tools（模型可调用）/ onReply 等钩子能力。 */
  AE.register = function (def) {
    if (!def || !def.id) return;
    AE.defs = AE.defs.filter(d => d.id !== def.id);
    AE.defs.push(def);
    if (!AE.coreReady()) {
      AE.log('插件已注册：' + (def.name || def.id));
      try { def.onLoad && def.onLoad(); } catch (e) { console.error('[Aegeansea] onLoad 出错', def.id, e); }
      return;
    }
    try {
      // 主程序按 settings.plugins[id].enable 判定插件是否启用；缺省会被当成“未启用”而屏蔽工具，
      // 这里直接补一条启用记录（不写入 store.plugins，避免污染插件板列表）
      store.settings.plugins = store.settings.plugins || {};
      if (store.settings.plugins[def.id] === undefined || store.settings.plugins[def.id] === null) {
        store.settings.plugins[def.id] = { enable: true, config: {}, cmdOff: {}, cmdAlias: {} };
      } else if (typeof store.settings.plugins[def.id] === 'boolean') {
        store.settings.plugins[def.id] = { enable: store.settings.plugins[def.id], config: {}, cmdOff: {}, cmdAlias: {} };
      }
      CH.register(def);   // 复用主程序注册：统一日志 + onLoad + 工具/钩子可被调用
    } catch (e) {
      console.error('[Aegeansea] 接入 CH 失败', def.id, e);
      try { def.onLoad && def.onLoad(); } catch (e2) { }
    }
  };
  AE.defOf = function (id) { return AE.defs.find(d => d.id === id) || null; };

  /* 祂居入口：注册后通知聊天页刷新列表 */
  AE.addShrineItem = function (item) {
    if (!item || !item.key) return;
    AE.shrineItems = AE.shrineItems.filter(x => x.key !== item.key);
    AE.shrineItems.push(item);
    AE.notifyShrine();
  };
  AE.notifyShrine = function () {
    let list = AE.shrineItems.slice();
    // 配置中心关掉某个 Aegeansea 插件后，它挂的入口一并隐藏
    try {
      if (AE.coreReady() && typeof CH !== 'undefined') {
        list = list.filter(it => !it.pluginId || CH.isEnabled(it.pluginId));
      }
    } catch (e) { /* 忽略 */ }
    // 首页收起栏读的是全局 store，不依赖聊天页是否挂载过
    try { if (AE.coreReady()) store.shrineItems = list; } catch (e) { }
    try { if (typeof AE.onShrine === 'function') AE.onShrine(list); } catch (e) { }
  };

  /* 注入插件脚本：按清单顺序，逐个 append，保证依赖顺序 */
  function inject(plugin) {
    const dir = String(plugin.dir || plugin.id || '').replace(/^\/+|\/+$/g, '');
    const entry = plugin.entry || 'main.js';
    if (!dir) return;
    const s = document.createElement('script');
    // 缓存穿透：exe 只扫一次目录，插件文件改了 WebView2 仍可能用旧副本 —— 每次引导带时间戳
    s.src = AE.base + dir + '/' + entry + '?t=' + Date.now();
    s.async = false;
    s.onerror = () => AE.log('加载失败：' + s.src, 'error');
    document.body.appendChild(s);
  }

  /* 注入任意脚本并回调（用于共享模块先于插件就绪） */
  function injectScript(src, cb) {
    const s = document.createElement('script');
    s.src = src;
    s.async = false;
    s.onload = () => { try { cb && cb(); } catch (e) { console.error('[Aegeansea] 共享模块回调出错', e); } };
    s.onerror = () => { AE.log('加载失败：' + src, 'error'); try { cb && cb(); } catch (e) { } };
    document.body.appendChild(s);
  }

  function boot() {
    fetch(AE.base + 'manifest.json', { cache: 'no-store' })
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(m => {
        AE.manifest = m || {};            // 供开发者模式反查插件目录（右键「更多」→ 打开插件目录）
        const list = (m && m.plugins) || [];
        if (!list.length) { AE.log('清单为空，未加载任何插件'); return; }
        if (m.version) AE.version = m.version;
        /* 共享随机模块必须先于插件执行：插件 onLoad 时会直接读 window.RandPlan */
        injectScript(AE.base + 'randplan.js?t=' + Date.now(), () => {
          if (!window.RandPlan) AE.log('共享模块 randplan.js 未就绪，随机时刻表会回落到默认算法', 'error');
          list.forEach(p => { if (!p || p.enable === false) return; inject(p); });
          AE.log('引导完成，待加载 ' + list.length + ' 个插件');
          setTimeout(() => AE.notifyShrine(), 300);   // 插件晚于页面加载时，补一次祂居刷新
        });
      })
      .catch(e => AE.log('读取 manifest.json 失败：' + (e && e.message ? e.message : e), 'error'));
  }

  /* 等 CH / store 就绪后再加载（本脚本可能先于 app.js 完成初始化） */
  function waitReady(tries) {
    if (AE.coreReady()) { boot(); return; }
    if ((tries || 0) > 100) { AE.log('应用未就绪，Aegeansea 放弃加载', 'error'); return; }
    setTimeout(() => waitReady((tries || 0) + 1), 50);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => waitReady(0));
  else waitReady(0);
})();
