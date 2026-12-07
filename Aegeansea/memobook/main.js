/* Memoribook · 记忆册（Aegeansea 插件）
 * 只做一件事：往「祂居」挂一个入口，点击打开主程序的记忆册浮层。
 * 记忆数据仍由 Pedicel/memoribook 的 Python 宿主提供，本插件不碰任何数据文件。
 */
(function () {
  const AE = window.AE;
  if (!AE) return;

  AE.register({
    id: 'memobook',
    name: 'Memoribook · 记忆册',
    version: '1.0.0',
    desc: '把会话记忆装订成册：目录、翻页浏览、写入、垃圾箱、迁移、导入导出、插件配置',
    onLoad() {
      if (typeof AE.addShrineItem !== 'function') return;
      AE.addShrineItem({
        key: 'memobook',
        pluginId: 'memobook',
        label: '记忆册',
        icon: 'book',
        run() {
          if (!AE.coreReady()) return;
          store.memobookOpen = true;
        },
      });
    },
  });
})();
