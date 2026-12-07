/* MediaRef · 媒体地址抽取器
 * 目的：一条消息不管把音频藏在哪个容器里，都还原成一个能直接赋给 <audio>/<video> 的地址。
 * 为什么要这一层：AstrBot 各家音乐插件的产出形态完全不同——
 *   多音源点歌  → {"type":"music","data":{"audio":直链,"url":页面,"content":歌手,...}}
 *   Meting      → {"type":"json","data":{"data":"<Ark JSON 字符串>"}} / File(url=直链)
 *   QQ音乐       → {"type":"record","data":{"file":"base64://..."}}
 *   酷狗概念版    → Comp.File(file="C:\\...\\x.mp3")  ← 本地路径，只能标记不能播
 * 统一在这里收：结构化段 → CQ 码 → 嵌在正文里的 JSON → base64 → 裸 URL。
 *
 * 出口：window.MediaRef.extract(input) → [{url,kind,title,artist,cover,source,trial,weak,local}]
 * 纯函数、零依赖，可直接在 node 里跑 fixture。
 */
(function (root) {
  'use strict';

  /* 媒体后缀：m4s 是 B 站 DASH 分片，weba 是 WebM 音频，mp4a 是 ISO 音频轨 */
  var AUDIO_EXT = /\.(mp3|m4a|m4b|mp4a|m4s|aac|flac|wav|ogg|oga|opus|weba|amr|wma|ape|aiff?)(\?|#|$)/i;
  var VIDEO_EXT = /\.(mp4|webm|ogv|mov|m4v|mkv|avi|flv|3gp)(\?|#|$)/i;
  var STREAM_EXT = /\.(m3u8|mpd)(\?|#|$)/i;

  /* 音频字段优先级：musicUrl(Ark) 与 audio(music 段) 是硬直链，
     url/jumpUrl 只是页面，只能当弱候选交给页面解析，不能直接播 */
  var AUDIO_KEYS = ['musicUrl', 'audio', 'soundUrl', 'playUrl', 'audioUrl'];
  var PAGE_KEYS = ['jumpUrl', 'url', 'pageUrl', 'jumpurl'];
  var FILE_KEYS = ['file'];
  var TITLE_KEYS = ['title', 'name', 'songName', 'songname', 'musicTitle'];
  var ARTIST_KEYS = ['content', 'desc', 'singer', 'singerName', 'artist', 'artists', 'performer'];
  var COVER_KEYS = ['preview', 'image', 'pic', 'cover', 'picUrl', 'imgurl'];
  var SOURCE_KEYS = ['tag', 'source', 'platform'];

  var MAX_ITEMS = 6;
  var MAX_JSON_TRIES = 24;
  var MAX_BASE64 = 30 * 1024 * 1024;   // base64 原串上限，超了不碰（防止一坨文本把页面卡死）

  /* ---------- 小工具 ---------- */

  function str(v) { return typeof v === 'string' ? v.trim() : ''; }

  function kindOf(u) {
    if (!u) return '';
    if (STREAM_EXT.test(u)) return 'stream';
    if (VIDEO_EXT.test(u)) return 'video';
    if (AUDIO_EXT.test(u)) return 'audio';
    return '';
  }

  /* CQ 码把逗号/方括号转义成实体，取值前还原 */
  function cqUnescape(s) {
    return String(s || '')
      .replace(/&#44;/g, ',')
      .replace(/&#91;/g, '[')
      .replace(/&#93;/g, ']')
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&');
  }

  function parseCQParams(body) {
    var out = {};
    String(body || '').split(',').forEach(function (pair) {
      var i = pair.indexOf('=');
      if (i <= 0) return;
      var k = pair.slice(0, i).trim().toLowerCase();
      var v = cqUnescape(pair.slice(i + 1));
      if (k) out[k] = v;
    });
    return out;
  }

  /* base64:// 没有 mime，只能从容器魔数反推。解码前 64 个字符（24 字节）足够认头，
     比硬编码 base64 前缀可靠——ftyp 那类前缀换一个封装就变，魔数不会。 */
  function sniffAudioMime(b64) {
    var head = '';
    try {
      head = (typeof atob === 'function') ? atob(b64.slice(0, 64)) : '';
    } catch (e) { head = ''; }
    if (head.indexOf('ftyp') >= 0) return 'audio/mp4';    // m4a / mp4 容器
    if (head.indexOf('ID3') === 0) return 'audio/mpeg';
    if (head.indexOf('OggS') === 0) return 'audio/ogg';
    if (head.indexOf('fLaC') === 0) return 'audio/flac';
    if (head.indexOf('RIFF') === 0) return 'audio/wav';
    /* 无标签 mp3 从帧同步字开头（FF FB / FF F3），base64 呈现为 //u */
    if (/^\/\/[uv]/.test(b64)) return 'audio/mpeg';
    return 'audio/mpeg';
  }

  function isLocalPath(u) {
    return /^[a-zA-Z]:[\\/]/.test(u) || /^file:\/\//i.test(u) || /^\\\\[^\\]/.test(u);
  }

  /* 把一个原始地址归一化成播放器能吃的形态 */
  function normaliseUrl(raw) {
    var u = str(raw);
    if (!u) return null;
    if (/^base64:\/\//i.test(u)) {
      var b = u.slice(9).replace(/\s+/g, '');
      if (!b || b.length > MAX_BASE64) return null;
      return { url: 'data:' + sniffAudioMime(b) + ';base64,' + b, inline: true };
    }
    if (/^data:(audio|video)\//i.test(u)) return { url: u, inline: true };
    if (isLocalPath(u)) return { url: u, local: true };
    if (/^https?:\/\//i.test(u)) return { url: u };
    if (/^\/\//.test(u)) return { url: 'https:' + u };   // 协议相对
    return null;
  }

  /* ---------- 树遍历：从任意 JSON 结构里捞媒体字段 ---------- */

  function walk(node, acc, depth) {
    if (node == null || depth > 8) return;
    if (typeof node === 'string') {
      /* Ark 外层常把整张卡再塞成一个字符串，长度可控才继续解 */
      var s = node.trim();
      if (s.length > 1 && s.length < 200000 && (s.charAt(0) === '{' || s.charAt(0) === '[')) {
        var parsed = tryParse(s);
        if (parsed) walk(parsed, acc, depth + 1);
      }
      return;
    }
    if (typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length && i < 40; i++) walk(node[i], acc, depth + 1);
      return;
    }

    var strong = '', page = '', file = '', title = '', artist = '', cover = '', source = '', trial = false;
    Object.keys(node).forEach(function (k) {
      var v = node[k];
      var lk = k.toLowerCase();
      if (typeof v === 'string') {
        if (!strong && AUDIO_KEYS.indexOf(k) >= 0) strong = v;
        else if (!file && FILE_KEYS.indexOf(lk) >= 0) file = v;
        else if (!page && PAGE_KEYS.indexOf(lk) >= 0) page = v;
        else if (!title && TITLE_KEYS.indexOf(lk) >= 0) title = v;
        else if (!artist && ARTIST_KEYS.indexOf(lk) >= 0) artist = v;
        else if (!cover && COVER_KEYS.indexOf(lk) >= 0) cover = v;
        else if (!source && SOURCE_KEYS.indexOf(lk) >= 0) source = v;
      } else if (v && typeof v === 'object') {
        if (!trial && (lk === 'freetrialinfo' || lk === 'freetrial')) trial = true;
      }
    });

    /* 同一个对象里既有直链又有元信息：直接结成一候选，元信息跟着走 */
    if (strong || file) {
      acc.push({
        url: strong || file,
        page: page,
        title: title,
        artist: artist,
        cover: cover,
        source: source,
        trial: trial,
        from: strong ? 'json.audio' : 'json.file'
      });
    }
    Object.keys(node).forEach(function (k) {
      var v = node[k];
      if (v && typeof v === 'object') walk(v, acc, depth + 1);
      else if (typeof v === 'string' && v.length > 1) walk(v, acc, depth + 1);
    });
  }

  function tryParse(s) {
    try { return JSON.parse(s); } catch (e) { return null; }
  }

  /* 正文里可能同时有正文文字和多个 JSON 片段：
     从每个 { 位置试解析，解成功就跳过该段继续往下找，
     这样一条消息里塞两三首（插件合并转发常见）不会只认出第一首。 */
  function fromJsonText(text) {
    var acc = [];
    var tries = 0;
    var i = 0;
    while (i < text.length && tries < MAX_JSON_TRIES) {
      var c = text.charAt(i);
      if (c !== '{' && c !== '[') { i++; continue; }
      tries++;
      var slice = text.slice(i, i + 200000);
      var parsed = tryParse(slice);
      if (parsed) { walk(parsed, acc, 0); i += slice.length; continue; }
      /* 整段解析不上（后面还跟着正文/别的 JSON）：向右找最近的 } 再试，
         最多试 8 个右括号，避免在超长文本里反复全量 parse */
      var pos = -1, guard = 0, done = false;
      while (guard++ < 8) {
        pos = slice.indexOf('}', pos + 1);
        if (pos < 3) break;
        var p2 = tryParse(slice.slice(0, pos + 1));
        if (p2) { walk(p2, acc, 0); i += pos + 1; done = true; break; }
      }
      if (done) continue;
      i++;
    }
    /* 正则兜底：结构坏了但字段还在（插件日志、截断的卡片常见） */
    if (!acc.length) {
      ['musicUrl', 'audio', 'soundUrl', 'playUrl'].forEach(function (key) {
        var re = new RegExp('"' + key + '"\\s*:\\s*"([^"]{8,})"', 'i');
        var m = re.exec(text);
        if (m && acc.length < MAX_ITEMS) {
          acc.push({ url: m[1].replace(/\\\//g, '/'), from: 'json.regex' });
        }
      });
    }
    return acc;
  }

  /* ---------- CQ 码 ---------- */

  function fromCQ(text) {
    var out = [];
    var re = /\[CQ:(music|record|file|video),([^\]]*)\]/gi;
    var m;
    while ((m = re.exec(text)) !== null) {
      var type = m[1].toLowerCase();
      var kv = parseCQParams(m[2]);
      var url = '';
      var from = 'cq.' + type;
      if (type === 'music') {
        url = kv.audio || kv.url || '';
        out.push({
          url: url,
          page: kv.url || '',
          title: kv.title || '',
          artist: kv.content || '',
          cover: kv.image || '',
          source: kv.type || '',
          from: from
        });
      } else {
        url = kv.file || kv.url || '';
        if (url) out.push({ url: url, title: kv.name || '', from: from });
      }
    }
    return out;
  }

  /* ---------- 结构化消息段（将来桥接层给数组时直接用） ---------- */

  function fromSegments(segs) {
    var out = [];
    if (!Array.isArray(segs)) return out;
    segs.forEach(function (s) {
      if (!s || typeof s !== 'object') return;
      var type = String(s.type || s.kind || '').toLowerCase();
      var d = s.data && typeof s.data === 'object' ? s.data : s;
      if (type === 'music') {
        out.push({
          url: d.audio || d.url || '',
          page: d.url || '',
          title: d.title || '',
          artist: d.content || '',
          cover: d.image || '',
          source: d.type || '',
          from: 'seg.music'
        });
      } else if (type === 'json') {
        var inner = d.data != null ? d.data : d;
        walk(inner, out, 0);
      } else if (/^(record|file|video|audio)$/.test(type)) {
        var f = d.file || d.url || '';
        if (f) out.push({ url: f, title: d.name || '', from: 'seg.' + type });
      }
    });
    return out;
  }

  /* ---------- 裸 URL ---------- */

  var URL_RE = /https?:\/\/(?:[^\s<>"'`）)】\]]|\n(?=[A-Za-z0-9+/=_?#&.-]))+/g;

  function fromUrls(text) {
    var out = [];
    var seen = {};
    var m;
    URL_RE.lastIndex = 0;
    while ((m = URL_RE.exec(text)) !== null) {
      var u = m[0].replace(/\n/g, '').replace(/[.,;:!?、]+$/, '');
      if (seen[u]) continue;
      seen[u] = 1;
      out.push({ url: u, from: 'text.url' });
    }
    return out;
  }

  /* ---------- 归一化 + 汇总 ---------- */

  function push(list, seen, item, opts) {
    if (!item || !item.url) return;
    var n = normaliseUrl(item.url);
    if (!n) return;

    var kind = kindOf(n.url) || kindOf(item.url) || '';
    /* 无扩展名的 CDN 地址：只有元信息明确说是音频（来自 music 段/Ark/file 段）才收，
       纯正文里的裸链接不乱猜，避免把普通接口地址塞进播放器 */
    if (!kind) {
      var trusted = /^(seg\.|cq\.|json\.)/.test(item.from || '');
      if (!trusted) return;
      kind = /record|file|audio/.test(item.from || '') ? 'audio' : 'audio';
    }
    /* 页面地址不进播放器，只留给页面解析那一支 */
    if (!kind) return;

    var key = (n.url || '').slice(0, 160);
    if (seen[key]) return;
    seen[key] = 1;

    var title = str(item.title);
    var artist = str(item.artist);
    /* 内联 base64 没有文件名可言，拿它当标题只会显示一串乱码 */
    if (!title && !n.inline) {
      try {
        title = decodeURIComponent((item.url.split('/').pop() || '').split('?')[0]);
      } catch (e) { title = ''; }
    }

    /* 信号强弱决定要不要自动接进播放卡：
       来自容器（music 段 / CQ / JSON 字段）＝插件已经声明「这是音频」，算强，
       哪怕地址是无扩展名的 CDN 或 base64；正文里的裸链接必须有扩展名才算强。
       本地路径一律算弱——接了也播不了，不该自动冒出一张坏卡。 */
    var trusted = /^(seg\.|cq\.|json\.)/.test(item.from || '');
    var hasExt = /\.(mp3|m4a|m4b|mp4a|m4s|aac|flac|wav|ogg|oga|opus|weba|amr|wma|ape|mp4|webm|ogv|mov|m4v|m3u8|mpd)(\?|#|$)/i.test(item.url);

    list.push({
      url: n.url,
      kind: kind,
      title: title || (kind === 'video' ? '视频' : kind === 'stream' ? '流媒体' : '音频'),
      artist: artist,
      cover: str(item.cover),
      source: str(item.source),
      page: str(item.page),
      trial: !!item.trial,
      weak: n.local || (!trusted && !hasExt),
      local: !!n.local,
      inline: !!n.inline,
      from: item.from || ''
    });
  }

  /* 对外主入口。input 可以是字符串，也可以是 {content, chain|segments|card} */
  function extract(input) {
    var text = typeof input === 'string' ? input : str(input && input.content);
    var list = [];
    var seen = {};

    if (input && typeof input === 'object') {
      if (Array.isArray(input.chain)) fromSegments(input.chain).forEach(function (x) { push(list, seen, x); });
      if (Array.isArray(input.segments)) fromSegments(input.segments).forEach(function (x) { push(list, seen, x); });
      if (input.card) fromSegments(Array.isArray(input.card) ? input.card : [input.card]).forEach(function (x) { push(list, seen, x); });
    }

    if (text) {
      fromCQ(text).forEach(function (x) { push(list, seen, x); });
      if (text.indexOf('base64://') >= 0) {
        var bm = /base64:\/\/[A-Za-z0-9+\/=]{32,}/.exec(text);
        if (bm) push(list, seen, { url: bm[0], from: 'inline.base64' });
      }
      fromJsonText(text).forEach(function (x) { push(list, seen, x); });
      fromUrls(text).forEach(function (x) { push(list, seen, x); });
    }

    /* 强信号（有明确音频来源）排前面，弱的裸链接垫后 */
    list.sort(function (a, b) { return (a.weak ? 1 : 0) - (b.weak ? 1 : 0); });
    return list.slice(0, MAX_ITEMS);
  }

  /* 只想知道「这条消息有没有可播的东西」时用这个，省掉构造整个数组 */
  function has(input) {
    return extract(input).some(function (x) { return !x.local; });
  }

  var api = { extract: extract, has: has, kindOf: kindOf, normaliseUrl: normaliseUrl, cqUnescape: cqUnescape };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MediaRef = api;
})(typeof window !== 'undefined' ? window : this);
