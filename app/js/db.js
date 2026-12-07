/* ===== IndexedDB 存储层 ===== */
const DB = {
  _db: null,
  _pendingWrites: new Set(),

  _trackWrite(promise) {
    this._pendingWrites.add(promise);
    promise.then(() => this._pendingWrites.delete(promise), () => this._pendingWrites.delete(promise));
    return promise;
  },

  async flushPending() {
    while (this._pendingWrites.size) await Promise.all([...this._pendingWrites]);
  },

  open() {
    if (this._db) return Promise.resolve(this._db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('astrweb', 5);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains('conversations')) db.createObjectStore('conversations', { keyPath: 'id' });
        /* v3：媒体字节单独存。会话 JSON 里只留 refId，不再塞 base64——
           否则每次保存都要把几十 MB 的图重新序列化一遍 */
        if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');
        /* v4：统一资源库。所有二进制（图片 / 语音 / 文件）都进 assets，
           主键 = 内容哈希（同图天然去重），assetSeq 提供「序列号 ↔ 哈希」映射，
           会话里只引用 hash；序列号给人看、给排序用，哈希给寻址用 */
        if (!db.objectStoreNames.contains('assets')) db.createObjectStore('assets', { keyPath: 'hash' });
        if (!db.objectStoreNames.contains('assetSeq')) {
          const as = db.createObjectStore('assetSeq', { keyPath: 'seq', autoIncrement: true });
          as.createIndex('hash', 'hash', { unique: false });
        }
        /* v4：影子日志。每条新消息 / 每次删除写一行，删除行带完整副本；
           会话本身仍是唯一真相，日志只做取证与拯救（读路径不受影响） */
        if (!db.objectStoreNames.contains('msglog')) {
          const ml = db.createObjectStore('msglog', { keyPath: 'seq', autoIncrement: true });
          ml.createIndex('convId', 'convId', { unique: false });
        }
        if (!db.objectStoreNames.contains('corpus')) {
          const cs = db.createObjectStore('corpus', { keyPath: 'id' });
          cs.createIndex('companionId', 'companionId', { unique: false });
        }
        /* v5：归档会话正文单独存。状态里只留 {id,title,msgs,at} 索引，
           平时不占内存、不进 app.json，点开归档时才读正文 */
        if (!db.objectStoreNames.contains('archive')) db.createObjectStore('archive', { keyPath: 'id' });
      };
      req.onsuccess = () => { this._db = req.result; resolve(this._db); };
      req.onerror = () => reject(req.error);
    });
  },

  /* 请求 → Promise；事务 → Promise（事务内的写请求要一次性排好队，别在中途 await 非 IDB 的 Promise） */
  _req(r) {
    return new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  },
  _txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('事务中止'));
    });
  },

  _tx(store, mode) {
    return this.open().then(db => db.transaction(store, mode).objectStore(store));
  },

  _wrap(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  },

  async kvGet(key, defVal) {
    try {
      const s = await this._tx('kv', 'readonly');
      const v = await this._wrap(s.get(key));
      return v === undefined ? defVal : v;
    } catch (e) { console.warn('kvGet', key, e); return defVal; }
  },

  kvSet(key, val) {
    return this._trackWrite((async () => {
      const s = await this._tx('kv', 'readwrite');
      return this._wrap(s.put(val, key));
    })());
  },

  kvDel(key) {
    return this._trackWrite((async () => {
      const s = await this._tx('kv', 'readwrite');
      return this._wrap(s.delete(key));
    })());
  },

  /* 一次事务里删多个 key（快照淘汰用，别为每份开一个事务） */
  kvDelMany(keys) {
    if (!keys || !keys.length) return Promise.resolve(0);
    return this._trackWrite((async () => {
      const db = await this.open();
      const tx = db.transaction('kv', 'readwrite');
      const st = tx.objectStore('kv');
      for (const k of keys) st.delete(k);
      await this._txDone(tx);
      return keys.length;
    })());
  },

  /* ===== 媒体外置：会话里只留 refId，字节进 blobs 表 =====
     base64 图动辄几 MB，原来每条消息保存都要把整条会话（含全部图）重新序列化；
     拆出去之后会话 JSON 只剩文本 + refId，保存成本跟图片数量脱钩 */
  _bkey(s) {
    let h = 2166136261;
    const n = s.length;
    const step = Math.max(1, Math.floor(n / 4096));
    for (let i = 0; i < n; i += step) { h ^= s.charCodeAt(i); h = (h * 16777619) >>> 0; }
    h ^= n;
    h = (h * 16777619) >>> 0;
    return 'b' + h.toString(36) + '-' + n.toString(36);
  },
  /* 深拷贝（剥掉 Vue 的 proxy）+ 把大块 dataUrl/sendUrl 换成 refId；返回 { plain, pairs } */
  _slimMedia(obj) {
    const pairs = [];
    const walk = (v) => {
      if (v === null || typeof v !== 'object') return v;
      if (Array.isArray(v)) return v.map(walk);
      const o = {};
      for (const k of Object.keys(v)) {
        const val = v[k];
        if ((k === 'dataUrl' || k === 'sendUrl') && typeof val === 'string' && val.length > 512) {
          const key = this._bkey(val);
          pairs.push([key, val]);
          o[k] = '';
          o[k === 'dataUrl' ? 'refId' : 'sendRefId'] = key;
        } else {
          o[k] = walk(val);
        }
      }
      return o;
    };
    return { plain: walk(obj), pairs };
  },
  /* 写资源：只写 assets（新数据不再往 blobs 写，避免同一张图存两遍）。
     已存在的哈希直接跳过——同内容天然去重，引用副本不会占第二份 */
  async _putBlobs(pairs) {
    if (!pairs || !pairs.length) return;
    const uniq = new Map();
    for (const [k, v] of pairs) if (!uniq.has(k)) uniq.set(k, v);
    if (!uniq.size) return;
    const db = await this.open();
    const keys = [...uniq.keys()];
    /* 1) 先看哪些已经在库里（主键就是内容哈希，一次 getKey 就够） */
    let present;
    {
      const tx = db.transaction('assets', 'readonly');
      const st = tx.objectStore('assets');
      const got = await Promise.all(keys.map(k => this._req(st.getKey(k))));
      present = new Set(keys.filter((k, i) => got[i] !== undefined));
    }
    const miss = [...uniq.entries()].filter(([k]) => !present.has(k));
    if (!miss.length) return;
    /* 2) 一个事务里排好队：先领序列号，再按哈希落库（中途不 await 非 IDB 的 Promise） */
    const tx = db.transaction(['assets', 'assetSeq'], 'readwrite');
    const at = Date.now();
    for (const [hash, data] of miss) {
      const rq = tx.objectStore('assetSeq').add({ hash, at });
      rq.onsuccess = () => {
        // assets 是 inline keyPath（hash 就在记录里），不能再单独传 key，否则 DataError
        tx.objectStore('assets').put({ hash, seq: rq.result, at, len: data.length, data });
      };
    }
    await this._txDone(tx);
  },
  /* 读资源：新库在 assets，老库在 blobs —— 两处都认，旧会话不用迁移也能读 */
  async _getBlobs(keys) {
    const out = {};
    if (!keys || !keys.length) return out;
    const db = await this.open();
    const tx = db.transaction(['assets', 'blobs'], 'readonly');
    const A = tx.objectStore('assets'), B = tx.objectStore('blobs');
    await Promise.all(keys.map(k => new Promise((res) => {
      let row = null, old = null, done = 0;
      const fin = () => {
        if (++done < 2) return;
        if (row && typeof row.data === 'string') out[k] = row.data;
        else if (old != null) out[k] = old;
        res();
      };
      const ra = A.get(k); ra.onsuccess = () => { row = ra.result; fin(); }; ra.onerror = fin;
      const rb = B.get(k); rb.onsuccess = () => { old = rb.result; fin(); }; rb.onerror = fin;
    })));
    return out;
  },

  /* ===== 统一资源库：序列号 ↔ 哈希 ===== */
  async _assetByHash(hash) {
    const db = await this.open();
    const tx = db.transaction('assets', 'readonly');
    const r = await this._req(tx.objectStore('assets').get(hash));
    return r || null;
  },
  /** 存一份资源，返回 { hash, seq }；内容相同直接复用已有记录 */
  async putAsset(data) {
    if (typeof data !== 'string' || !data) return null;
    const hash = this._bkey(data);
    await this._putBlobs([[hash, data]]);
    const row = await this._assetByHash(hash);
    return { hash, seq: row ? row.seq : 0, len: data.length };
  },
  /** 按序列号取资源（图/音/文件都一样） */
  async assetBySeq(seq) {
    const db = await this.open();
    const tx = db.transaction(['assets', 'assetSeq'], 'readonly');
    const link = await this._req(tx.objectStore('assetSeq').get(Number(seq)));
    if (!link) return null;
    const row = await this._assetByHash(link.hash);
    return row ? { seq: row.seq, hash: row.hash, len: row.len, at: row.at, data: row.data } : null;
  },
  /** 资源清单（按序列号升序，不含字节），给「资源库」面板和 GC 用 */
  async assetMap(limit = 500) {
    const db = await this.open();
    const tx = db.transaction('assets', 'readonly');
    const all = await this._req(tx.objectStore('assets').getAll());
    return (all || [])
      .sort((a, b) => (a.seq || 0) - (b.seq || 0))
      .slice(0, limit)
      .map(x => ({ seq: x.seq, hash: x.hash, len: x.len, at: x.at }));
  },
  /** 删资源（按哈希）：assets 里的字节 + assetSeq 里的序列号映射一起清，
     调用方负责确认「这些资源没人引用」或接受图会变空白 */
  async delAssets(hashes) {
    const set = new Set((hashes || []).filter(Boolean));
    if (!set.size) return 0;
    const db = await this.open();
    const links = await this._req(db.transaction('assetSeq', 'readonly').objectStore('assetSeq').getAll());
    const seqKeys = (links || []).filter(l => set.has(l.hash)).map(l => l.seq);
    const tx = db.transaction(['assets', 'assetSeq'], 'readwrite');
    const as = tx.objectStore('assets'), sq = tx.objectStore('assetSeq');
    for (const h of set) as.delete(h);
    for (const k of seqKeys) sq.delete(k);
    await this._txDone(tx);
    return set.size;
  },
  /* 回填：把 refId 换回 dataUrl/sendUrl（读出来就是原来那份） */
  async _fillMany(list) {
    const need = [];
    const walk = (v) => {
      if (v === null || typeof v !== 'object') return;
      if (Array.isArray(v)) { for (const x of v) walk(x); return; }
      if (v.refId && !v.dataUrl) need.push({ o: v, k: v.refId, f: 'dataUrl' });
      if (v.sendRefId && !v.sendUrl) need.push({ o: v, k: v.sendRefId, f: 'sendUrl' });
      for (const k of Object.keys(v)) {
        const val = v[k];
        if (val && typeof val === 'object') walk(val);
      }
    };
    walk(list);
    if (!need.length) return list;
    const map = await this._getBlobs([...new Set(need.map(x => x.k))]);
    for (const x of need) { const s = map[x.k]; if (s) x.o[x.f] = s; }
    return list;
  },
  /* 给快照/废纸篓用：返回瘦身副本，字节一并写进 blobs */
  async slimMessages(msgs) {
    const { plain, pairs } = this._slimMedia(msgs || []);
    if (pairs.length) await this._putBlobs(pairs);
    return plain;
  },
  async fillMedia(obj) {
    await this._fillMany([obj]);
    return obj;
  },

  /* ===== 影子日志：第三层防误删 =====
     规则（都是确定性判断，不靠猜）：
     · 每条「新出现」的消息写一行 add（带瘦身副本：文本 + refId，不含字节）
     · 发现「上次见过、这次没了」的消息 → 先强制补进废纸篓，再写一行 del（带完整副本）
       —— 这一步不看删除是谁发起的：插件、编辑器、甚至写坏了，都会在这里被抓到
     · 删除之后累计新增 > 15 条，才「复写」：清掉该会话的旧日志行
       （此时内容已经在废纸篓里，日志只是备份的备份）
     会话记录本身仍是唯一真相，日志只做取证与拯救——读路径完全不受影响 */
  JSYNC_KEEP: 80,     // 每个会话保留的日志行数
  JREWRITE: 15,       // 删除后累计新增超过这个数才复写
  _jan: null,

  async _journalRows(convId) {
    const db = await this.open();
    const tx = db.transaction('msglog', 'readonly');
    const idx = tx.objectStore('msglog').index('convId');
    return new Promise((resolve) => {
      const out = [];
      const req = idx.openCursor(IDBKeyRange.only(convId));
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return resolve(out);
        out.push(c.value);
        c.continue();
      };
      req.onerror = () => resolve(out);
    });
  },

  async _journalAppend(convId, items, op) {
    if (!items.length) return;
    const { plain, pairs } = this._slimMedia(items.map(x => x.msg));
    if (pairs.length) await this._putBlobs(pairs);   // 极端情况：消息还没落过库就被删了
    const db = await this.open();
    const tx = db.transaction('msglog', 'readwrite');
    const st = tx.objectStore('msglog');
    const at = Date.now();
    for (let i = 0; i < items.length; i++) st.add({ convId, op, mid: items[i].id, msg: plain[i], at });
    await this._txDone(tx);
  },

  async _journalPrune(convId, keep) {
    const rows = await this._journalRows(convId);
    if (rows.length <= keep) return 0;
    const drop = rows.slice(0, rows.length - keep);
    const db = await this.open();
    const tx = db.transaction('msglog', 'readwrite');
    const st = tx.objectStore('msglog');
    for (const r of drop) st.delete(r.seq);
    await this._txDone(tx);
    return drop.length;
  },

  async _jmeta(convId, val) {
    const key = 'journal.meta.' + convId;
    this._jan = this._jan || {};
    if (val === undefined) {
      if (this._jan[convId]) return this._jan[convId];
      const v = await this.kvGet(key, { dels: 0, since: 0 });
      this._jan[convId] = v || { dels: 0, since: 0 };
      return this._jan[convId];
    }
    /* 值没变就不写：journalSync 每次落库都跑，一次聊天几百次落库，
       每个都写一遍这个 key 纯属浪费（内容还完全一样） */
    const prev = this._jan[convId];
    this._jan[convId] = val;
    if (prev && prev.dels === val.dels && prev.since === val.since) return;
    await this.kvSet(key, val);
  },

  /** 每次落库后调用：对照日志找出新增/消失，救回被删的，按 15 条规则折叠 */
  async journalSync(conv) {
    if (!conv || !conv.id) return { added: 0, rescued: 0, compacted: false };
    let rows = await this._journalRows(conv.id);
    /* 日志太长（这只会话从没删过东西）也要收一收，否则每次 sync 都要扫全部 */
    if (rows.length > this.JSYNC_KEEP * 4) {
      await this._journalPrune(conv.id, this.JSYNC_KEEP);
      rows = rows.slice(-this.JSYNC_KEEP);
    }
    /* 按 seq 顺序重放：add 记成「存在」，del 记成「已删」。
       不能只看 op !== 'del' 的行——否则一条消息删掉后，它早先那条 add 还在，
       每次同步都会被重新判成「又少了一条」，since 永远被清零，15 条规则也就永远不触发 */
    const known = new Map();
    const delSeen = new Set();
    for (const r of rows) {
      if (!r || !r.mid) continue;
      if (r.op === 'del') { known.delete(r.mid); delSeen.add(r.mid); }
      else { known.set(r.mid, r.msg); delSeen.delete(r.mid); }
    }

    /* 墓碑消息（_del）还留在数组里等物理覆盖 —— 对「消失」判断来说它算「还在」，
       否则每轮都会把它当新丢的再救一次。真正的「消失」只发生在覆盖之后 */
    const allIds = new Set((conv.messages || []).filter(m => m && m.id).map(m => m.id));
    const cur = (conv.messages || []).filter(m => m && m.id && !m._del);
    const gone = [...known.keys()].filter(id => !allIds.has(id));
    /* 墓碑：已删除、但还没物理覆盖。日志里补一条 del 供取证（废纸篓那边早就有了），
       之后靠 delSeen 去重，不会每轮重复写 */
    const buried = (conv.messages || []).filter(m => m && m.id && m._del && !delSeen.has(m.id));
    const added = cur.filter(m => !known.has(m.id));

    let rescued = 0;
    if (gone.length) {
      const trash = await this.trashAll();
      const inTrash = new Set((trash || []).map(t => t && t.msg && t.msg.id));
      const need = gone.filter(id => !inTrash.has(id) && known.get(id)).map(id => ({ id, msg: known.get(id) }));
      if (need.length) {
        await this.trashAdd(conv, need.map(x => ({ idx: -1, msg: x.msg })));
        rescued = need.length;
        try { store.log('[数据守护] 「' + (conv.title || conv.id) + '」少了 ' + need.length + ' 条消息，已强制补进废纸篓', 'warn'); } catch (e) { /* 日志失败不影响拯救 */ }
      }
      // 日志里再留一份（带副本），折叠前随时能捞
      await this._journalAppend(conv.id, gone.filter(id => known.get(id)).map(id => ({ id, msg: known.get(id) })), 'del');
    }
    if (buried.length) await this._journalAppend(conv.id, buried.map(m => ({ id: m.id, msg: m })), 'del');
    if (added.length) await this._journalAppend(conv.id, added.map(m => ({ id: m.id, msg: m })), 'add');

    let meta = await this._jmeta(conv.id);
    meta = { dels: meta.dels || 0, since: meta.since || 0 };
    const dels = gone.length + buried.length;
    if (dels) { meta.dels += dels; meta.since = 0; }
    if (meta.dels > 0) meta.since += added.length;   // 删除之后才开始数
    let compacted = false;
    if (meta.dels > 0 && meta.since > this.JREWRITE) {
      await this._journalPrune(conv.id, this.JREWRITE);
      meta = { dels: 0, since: 0 };
      compacted = true;
    }
    await this._jmeta(conv.id, meta);
    return { added: added.length, rescued, compacted };
  },

  /** 取某会话的日志行（给「数据概况」排查用） */
  async journalOf(convId, limit = 200) {
    const rows = await this._journalRows(convId);
    return rows.slice(-limit);
  },

  putConv(conv) {
    return this._trackWrite((async () => {
      const { plain, pairs } = this._slimMedia(conv);
      if (pairs.length) await this._putBlobs(pairs);
      const s = await this._tx('conversations', 'readwrite');
      const r = await this._wrap(s.put(plain));
      /* 落库成功后记影子日志。失败不影响主流程——会话已经是真相，
         日志是安全网，网破了不该拦着人正常聊天 */
      try { await this.journalSync(plain); } catch (e) { console.warn('[数据守护] 日志同步失败', e); }
      return r;
    })());
  },

  /* ===== 归档：正文留在库里，状态只存索引 ===== */
  archivePut(conv) {
    return this._trackWrite((async () => {
      const { plain, pairs } = this._slimMedia(conv);
      if (pairs.length) await this._putBlobs(pairs);
      const s = await this._tx('archive', 'readwrite');
      return this._wrap(s.put(plain));
    })());
  },
  async archiveGet(id) {
    const s = await this._tx('archive', 'readonly');
    return this._wrap(s.get(id));
  },
  archiveDel(id) {
    return this._trackWrite((async () => {
      const s = await this._tx('archive', 'readwrite');
      return this._wrap(s.delete(id));
    })());
  },

  deleteConv(id) {
    return this._trackWrite((async () => {
      const s = await this._tx('conversations', 'readwrite');
      const r = await this._wrap(s.delete(id));
      /* 会话没了，它的日志和计数也一起清掉，别留孤儿 */
      try { await this._journalPrune(id, 0); } catch (e) { /* 清不掉不影响删除 */ }
      try { await this.kvSet('journal.meta.' + id, { dels: 0, since: 0 }); } catch (e) { /* ignore */ }
      return r;
    })());
  },

  /* 改会话 id：换主键只是第一步。影子日志、快照、废纸篓都按 convId 挂着，
     只 delete + put 会让它们变成孤儿（快照再也打不开、废纸篓里的消息放不回原会话），
     deleteConv 还会顺手把 579 行日志清空。所以这里一次搬完，失败就抛错让调用方别报成功。 */
  async renameConv(oldId, newId) {
    if (!oldId || !newId || oldId === newId) return null;
    const db = await this.open();
    const rec = await new Promise((res, rej) => {
      const tx = db.transaction('conversations', 'readonly');
      const rq = tx.objectStore('conversations').get(oldId);
      rq.onsuccess = () => res(rq.result || null);
      rq.onerror = () => rej(rq.error || new Error('读取会话失败'));
    });
    if (!rec) return null;
    rec.id = newId;
    await new Promise((res, rej) => {
      const tx = db.transaction(['conversations', 'msglog'], 'readwrite');
      const cs = tx.objectStore('conversations');
      cs.delete(oldId);
      cs.put(rec);
      /* 日志行原地改 convId，不重建：几百行的会话重建一次就是几百次写 */
      const cur = tx.objectStore('msglog').index('convId').openCursor(IDBKeyRange.only(oldId));
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) return;
        const v = c.value;
        v.convId = newId;
        c.update(v);
        c.continue();
      };
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error || new Error('改 id 写入失败'));
      tx.onabort = () => rej(tx.error || new Error('改 id 写入被中止'));
    });
    try {
      /* 删除计数（dels/since）也跟着走，否则新 id 下会从 0 重新计 */
      const jm = await this.kvGet('journal.meta.' + oldId, null);
      if (jm) { await this.kvSet('journal.meta.' + newId, jm); await this.kvDel('journal.meta.' + oldId); }
    } catch (e) { /* 计数丢了不影响数据 */ }
    try { await this.renameTrashConv(oldId, newId); } catch (e) { /* 废纸篓搬不动也别拦着改 id */ }
    return rec;
  },

  /* 消息废纸篓里每条都记着 convId：id 换了它们也要跟着换，否则「放回原会话」找不到人 */
  async renameTrashConv(oldId, newId) {
    const list = await this.trashAll();
    let n = 0;
    for (const t of list) if (t && t.convId === oldId) { t.convId = newId; n++; }
    if (n) await this.kvSet('msg.trash.v1', list);
    return n;
  },

  async getAllConvs() {
    const s = await this._tx('conversations', 'readonly');
    const list = await this._wrap(s.getAll());
    /* 读出来把 refId 换回图片字节：外面拿到的会话结构和以前完全一样 */
    try { await this._fillMany(list); } catch (e) { console.warn('媒体回填失败', e); }
    return list;
  },

  clearConvs() {
    return this._trackWrite((async () => {
      const s = await this._tx('conversations', 'readwrite');
      return this._wrap(s.clear());
    })());
  },

  async storageUsage() {
    if (navigator.storage && navigator.storage.estimate) {
      try { const e = await navigator.storage.estimate(); return { usage: e.usage, quota: e.quota }; } catch (e) { /* ignore */ }
    }
    return null;
  },

  /* ===== 消息废纸篓（全局持久）：任何消息删除都必须先进这里，进不来就删不了 ===== */
  async trashAll() {
    try { return (await this.kvGet('msg.trash.v1', [])) || []; }
    catch (e) { console.warn('trashAll', e); return []; }
  },
  /* dead: [{ idx, msg }]；写入失败会抛错，调用方必须据此中止删除 */
  async trashAdd(conv, dead) {
    if (!Array.isArray(dead) || !dead.length) return;
    const list = await this.trashAll();
    const base = Date.now();
    const pairs = [];
    const added = dead.map((d, j) => {
      /* 废纸篓也是 kv 整条覆盖写：消息里的图同样外置，否则删十条消息就多存十张图的 base64 */
      const slim = this._slimMedia(d.msg || {});
      for (const p of slim.pairs) pairs.push(p);
      return {
        k: 't' + base + '-' + j + '-' + Math.floor(Math.random() * 9999),
        convId: (conv && conv.id) || '',
        convTitle: (conv && conv.title) || '',
        idx: Number.isInteger(d.idx) ? d.idx : -1,
        at: base,
        msg: slim.plain,
      };
    });
    if (pairs.length) await this._putBlobs(pairs);
    await this.kvSet('msg.trash.v1', added.concat(list));
  },
  async trashGet(k) {
    return (await this.trashAll()).find(t => t.k === k) || null;
  },
  async trashSet(list) {
    await this.kvSet('msg.trash.v1', Array.isArray(list) ? list : []);
  },

  /* ===== 记忆温床语料 ===== */
  async putCorpus(doc) {
    const s = await this._tx('corpus', 'readwrite');
    return this._wrap(s.put(doc));
  },

  async delCorpus(id) {
    const s = await this._tx('corpus', 'readwrite');
    return this._wrap(s.delete(id));
  },

  async getCorpusByComp(compId) {
    const s = await this._tx('corpus', 'readonly');
    const idx = s.index('companionId');
    return this._wrap(idx.getAll(compId));
  },
};
