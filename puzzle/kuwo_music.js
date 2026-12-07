/* ============================================================
 * Kuwo · 酷我点歌（ChromeHeart 插件 v1.0.0）
 *
 * 音源走本机 8085（E:\MusicLibrary\media_vault.py，v1.2.0 起带酷我搜索）：
 *   搜索 /search?kw=          -> 一次请求，约 1 秒
 *   取址 /resolve?kw=&idx=    -> 2~3 条第三方通道，约 1.5 秒，缓存 6 小时
 * 引擎是 musicdl 2.14.2（AstrBot 那个 astrbot_plugin_musicdl 插件的底层库）。
 *
 * 为什么值得换过来（实测，不是估）：
 *   * 会员曲（PAY≠0）照样给完整 FLAC，不像汽水只给 29 秒
 *   * 周杰伦全系在酷我有完整 FLAC（汽水没有版权）
 *   * 起风了 69.9MB/325s、孤勇者 50.8MB/256s、晴天 52.8MB/269s
 *
 * 播放卡里放的是 CDN 直链，所以 MediaVault 会照旧接过去边下边存，
 * 24 小时后再点可能过期（重新点一次即可）。
 * ============================================================ */
(function () {
  'use strict';
  if (window.__KUWO_MUSIC_LOADED__) return;
  window.__KUWO_MUSIC_LOADED__ = true;

  var ID = 'kuwo_music';
  var DEF_PORT = 8085;
  var CACHE_TTL = 180000;          // 搜索结果 3 分钟内复用，点序号就不用再搜
  var _cache = { kw: '', items: [], at: 0 };

  /* ---------- 配置 ---------- */
  function cfg(key, dft) {
    try {
      var c = CH.configOf(ID);
      var v = c && c[key];
      return (v === undefined || v === null || v === '') ? dft : v;
    } catch (e) { return dft; }
  }
  function port() {
    var p = parseInt(cfg('port', DEF_PORT), 10);
    return p > 0 ? p : DEF_PORT;
  }
  function topN() {
    var n = parseInt(cfg('n', 6), 10);
    return (n >= 1 && n <= 15) ? n : 6;
  }

  /* ---------- HTTP ---------- */
  function api(path, params, ms) {
    var q = [];
    for (var k in (params || {})) {
      if (params[k] === undefined || params[k] === null || params[k] === '') continue;
      q.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
    }
    var url = 'http://127.0.0.1:' + port() + path + (q.length ? '?' + q.join('&') : '');
    var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, ms || 30000);
    var opt = ctl ? { signal: ctl.signal } : {};
    return fetch(url, opt).then(function (r) {
      return r.text().then(function (t) {
        clearTimeout(timer);
        var j = null;
        try { j = JSON.parse(t); } catch (e) { j = null; }
        if (!j) throw new Error('服务返回了非 JSON（HTTP ' + r.status + '）');
        if (j.ok === false) throw new Error(j.error || '服务返回失败');
        return j;
      });
    }, function (e) {
      clearTimeout(timer);
      throw new Error('连不上本地媒体服务（127.0.0.1:' + port() + '）' +
        (e && e.message ? '：' + e.message : ''));
    });
  }

  function b64u(s) {
    return btoa(unescape(encodeURIComponent(String(s))))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  /* ---------- 格式化 ---------- */
  function mmss(sec) {
    var s = Math.max(0, Math.round(sec || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  function fmtSize(b) {
    if (!b) return '';
    return b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.round(b / 1024) + ' KB';
  }

  /* ---------- 播放卡（与 windchimes / 汽水插件同一套写法） ---------- */
  function palette() {
    var n = 3 + Math.floor(Math.random() * 2), h0 = Math.floor(Math.random() * 360);
    var step = 360 / n, out = [];
    for (var i = 0; i < n; i++) {
      out.push({
        h: (h0 + Math.round(i * step + (Math.random() * 40 - 20)) + 360) % 360,
        s: 72 + Math.floor(Math.random() * 12),
        l: 79 + Math.floor(Math.random() * 8),
      });
    }
    return out;
  }
  function pushMedia(info) {
    var media = {
      url: info.url,
      title: info.title || '音频',
      kind: 'audio',
      source: info.source || '酷我音乐',
      artist: info.artist || '',
      cover: info.cover || '',
      trial: false,
      hue: Math.floor(Math.random() * 360),
      colors: palette(),
    };
    var conv = null;
    try { conv = (store.conversations || []).find(function (c) { return c.id === CH._curScope; }); } catch (e) { conv = null; }
    var cur = CH._curMsg;
    if (cur && cur.role === 'assistant') {
      if (cur.streaming) cur._mediaPending = media; else cur.media = media;
      if (conv) { conv.updatedAt = Date.now(); try { DB.putConv(conv); } catch (e) { /* 存储不可用不影响播放 */ } }
      return true;
    }
    if (!conv) return false;
    var comp = null;
    try { comp = (store.companions || []).find(function (c) { return c.id === CH._curComp; }); } catch (e) { comp = null; }
    conv.messages = conv.messages || [];
    conv.messages.push({
      id: Util.uid(),
      role: 'assistant',
      companionId: comp ? comp.id : undefined,
      ts: Date.now(),
      content: '',
      media: media,
    });
    conv.updatedAt = Date.now();
    try { DB.putConv(conv); } catch (e) { /* 同上 */ }
    return true;
  }

  /* ---------- 搜索 ---------- */
  function search(kw) {
    kw = String(kw || '').trim();
    if (!kw) return Promise.reject(new Error('没有关键词'));
    var now = Date.now();
    if (_cache.kw === kw && _cache.items.length && now - _cache.at < CACHE_TTL) {
      return Promise.resolve(_cache.items);
    }
    return api('/search', { kw: kw, n: topN() }, 40000).then(function (j) {
      var items = j.items || [];
      _cache = { kw: kw, items: items, at: now };
      return items;
    });
  }

  function listText(kw, items) {
    if (!items.length) {
      return '酷我曲库里没搜到「' + kw + '」。换个写法试试：只给歌名，或者带上歌手。';
    }
    var lines = ['🎵 酷我 ·「' + kw + '」', ''];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      lines.push('  ' + (i + 1) + '. ' + it.name + ' — ' + (it.artist || '未知歌手') +
        '  ' + mmss(it.duration));
    }
    lines.push('');
    lines.push('点播：/放 <序号>');
    return lines.join('\n');
  }

  /* ---------- 取址 + 出卡 ---------- */
  function playOne(kw, idx, hint) {
    return api('/resolve', { kw: b64u(kw), idx: idx }, 90000).then(function (j) {
      var d = j.item || {};
      if (!d.url) throw new Error('取不到播放地址');
      var name = d.name || hint.name || '音频';
      var artist = d.artist || hint.artist || '';
      /* 卡片模板会自己拼「artist - title」，所以 title 只放歌名，
         否则会显示成「陈奕迅 - 陈奕迅 - 孤勇者」，落盘文件名也会重复。 */
      var human = artist ? artist + ' - ' + name : name;
      var ok = pushMedia({
        url: d.url,
        title: name,
        artist: artist,
        cover: d.cover || hint.cover || '',
        source: '酷我音乐',
      });
      var tail = '（' + (d.ext || '').toUpperCase() +
        (d.bytes ? ' ' + fmtSize(d.bytes) : '') +
        (d.duration ? ' · ' + mmss(d.duration) : '') + '）';
      if (!ok) {
        return '取到地址了但当前没有打开的会话，放不进播放卡。\n' + d.url;
      }
      return '已放进播放器：' + human + tail;
    });
  }

  /* ---------- 注册 ---------- */
  /* puzzle 目录扫进来的非内置插件默认停用；这个是我点名要的，注册即用。
     只在用户从没设过时写一次，之后完全尊重插件管理里的开关。 */
  try {
    var ps = store.settings.plugins || (store.settings.plugins = {});
    if (ps[ID] === undefined || ps[ID] === null) {
      ps[ID] = { enable: true, config: {}, cmdOff: {}, cmdAlias: {} };
      if (store.saveSettings) store.saveSettings();
    }
  } catch (e) { /* 存储不可用时手动开也一样 */ }

  CH.register({
    id: ID,
    name: 'Kuwo · 酷我点歌',
    version: '1.0.0',
    desc: '酷我点歌：会员曲也给完整 FLAC，周杰伦全系可搜。出播放卡，播放时走本地库边下边存。',
    config: [
      { key: 'port', type: 'number', label: '本地媒体服务端口（E:\\MusicLibrary\\media_vault.py）', default: DEF_PORT },
      { key: 'n', type: 'number', label: '搜索结果条数（1~15）', default: 6 },
    ],
    commands: [
      {
        name: '点歌',
        alias: ['kuwo', 'kw'],
        desc: '搜索酷我曲库',
        run: function (args) {
          var kw = String(args || '').trim();
          if (!kw) return '用法：/点歌 <歌名或歌手>\n例：/点歌 孤勇者 陈奕迅';
          return search(kw).then(function (items) { return listText(kw, items); })
            .catch(function (e) { return '搜索失败：' + e.message; });
        },
      },
      {
        name: '放',
        alias: ['kwplay'],
        desc: '播放上次搜索里的第 N 首',
        run: function (args) {
          var s = String(args || '').trim();
          var idx = parseInt(s, 10);
          if (!_cache.items.length) return '先搜一首：/点歌 <歌名>';
          if (!idx || idx < 1 || idx > _cache.items.length) {
            return '序号要在 1~' + _cache.items.length + ' 之间';
          }
          return playOne(_cache.kw, idx - 1, _cache.items[idx - 1])
            .catch(function (e) { return '点播失败：' + e.message; });
        },
      },
    ],
    tools: [{
      name: 'kuwo_music',
      desc: '【酷我点歌】搜索并点播酷我曲库，点播后在会话里出现一张播放卡。\n'
        + '什么时候用：TA 说「放首歌」「听 XX」「来首 XX」「换一首」时用这个，别只用嘴说。\n'
        + '用法：先只给 keyword 搜索，把列表给 TA 选；TA 已经说清要哪首就带 index 直接放。\n'
        + 'index 从 0 开始：0 是第一首。\n'
        + '这个源很全：周杰伦等独家曲目也有完整版，会员曲同样是整首 FLAC，不是片段。',
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '歌名或歌手关键词' },
          index: { type: 'number', description: '第几首（从 0 开始）；-1 或省略表示只搜索' },
        },
        required: ['keyword'],
      },
      run: async function (args) {
        var kw = String((args && args.keyword) || '').trim();
        if (!kw) return '没有收到关键词。';
        var idx = (args && typeof args.index === 'number') ? args.index : -1;
        var items;
        try { items = await search(kw); }
        catch (e) { return '搜索失败：' + e.message; }
        if (!items.length) {
          return '酷我曲库里没有「' + kw + '」。换个写法试试：只给歌名，或者带上歌手。';
        }
        if (idx < 0) {
          var rows = items.map(function (it, i) {
            return {
              index: i,
              name: it.name,
              artist: it.artist,
              duration: mmss(it.duration),
            };
          });
          return '搜索结果（' + items.length + ' 首）：\n' + JSON.stringify(rows) +
            '\n（要点播就带 index 再调一次，index 从 0 开始）';
        }
        if (idx >= items.length) return '序号 ' + idx + ' 超了，一共 ' + items.length + ' 首';
        try { return await playOne(kw, idx, items[idx]); }
        catch (e) { return '点播失败：' + e.message; }
      },
    }],
  });
})();
