/* ===== 千籽草·伙伴长期记忆 =====
   向量检索走本机 8082 嵌入服务（F:\memtrain\embed_server.py），
   存储走 IndexedDB corpus 表（db.js putCorpus/getCorpusByComp/delCorpus）。
   铁律：一切失败静默降级，绝不阻塞对话主流程。
   衰减：洛伦兹分 score = γ²/(γ²+age²)，γ=half_life_days(秒)，每次召回巩固。 */
const Mem = {
  URL: 'http://127.0.0.1:8082',
  BUDGET: 5 * 1024 * 1024,   // 每伙伴 5MB 硬上限
  DIM: 768,
  COS_MIN: 0.35,             // 召回阈值

  /* 文本 → 向量（批量，5s 超时，失败返回 null） */
  async embed(texts) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 5000);
      const r = await fetch(this.URL + '/v1/embeddings', {
        method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'chiyicao-ch1', input: texts }),
      });
      clearTimeout(timer);
      if (!r.ok) return null;
      const j = await r.json();
      if (!j.data || j.data.length !== texts.length) return null;
      return j.data.map(d => d.embedding);
    } catch (e) { return null; }
  },

  /* ===== 存取 ===== */
  f32ToB64(v) {
    const f = Float32Array.from(v);
    const bytes = new Uint8Array(f.buffer);
    let bin = ''; for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  },
  b64ToF32(b) {
    const bin = atob(b), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new Float32Array(u.buffer);
  },

  /* 写入一条事件记忆（自动算向量 + 预算淘汰）
     doc: { companionId, day, title, summary, anchors[], persons[], topics[], emotion, importance, half_life_days } */
  async add(doc) {
    if (!doc || !doc.companionId || !doc.title) return { ok: false, error: '缺 companionId / title' };
    const cardText = `事件：${doc.title}。${doc.summary || ''} 话题：${(doc.topics || []).join('、')}`;
    const vecs = await this.embed([cardText]);
    if (!vecs) return { ok: false, error: '千籽草服务不在线（8082）' };
    const now = Date.now();
    const rec = {
      id: 'mem' + now.toString(36) + Math.random().toString(36).slice(2, 7),
      companionId: doc.companionId,
      day: doc.day || new Date().toISOString().slice(0, 10),
      title: String(doc.title).slice(0, 120),
      summary: String(doc.summary || '').slice(0, 2000),
      anchors: (doc.anchors || []).slice(0, 8).map(a => String(a).slice(0, 300)),
      persons: (doc.persons || []).slice(0, 20),
      topics: (doc.topics || []).slice(0, 20),
      emotion: doc.emotion || '',
      importance: Math.min(5, Math.max(1, +doc.importance || 3)),
      half_life_days: +doc.half_life_days || 14,
      createdTs: now, lastHitTs: now, hits: 0,
      vec: this.f32ToB64(vecs[0]),
    };
    rec.chars = JSON.stringify(rec).length;
    await DB.putCorpus(rec);
    const budget = await this.enforceBudget(rec.companionId);
    return { ok: true, id: rec.id, budget };
  },

  async del(id) {
    await DB.delCorpus(id);
    return { ok: true };
  },

  /* 5MB 预算：超限按衰减分最低者淘汰（碎的先扫走） */
  async enforceBudget(compId) {
    const list = await DB.getCorpusByComp(compId);
    let total = list.reduce((s, d) => s + (d.chars || JSON.stringify(d).length), 0);
    const now = Date.now();
    if (total <= this.BUDGET) return { count: list.length, bytes: total, dropped: 0 };
    const scored = list.map(d => ({ id: d.id, sc: this.decay(d, now) }))
      .sort((a, b) => a.sc - b.sc);
    let dropped = 0;
    for (const s of scored) {
      if (total <= this.BUDGET) break;
      const d = list.find(x => x.id === s.id);
      total -= (d.chars || 4200);
      await DB.delCorpus(s.id);
      dropped++;
    }
    return { count: list.length - dropped, bytes: total, dropped };
  },

  /* 洛伦兹衰减分：age=距上次巩固的天数 */
  decay(doc, now) {
    const g = Math.max(0.5, +doc.half_life_days || 14);
    const age = Math.max(0, ((now || Date.now()) - (doc.lastHitTs || doc.createdTs || now)) / 86400000);
    return (g * g) / (g * g + age * age);
  },

  /* ===== 召回：query → top-k 事件卡（命中即巩固） ===== */
  async recall(compId, queryText, k = 4) {
    try {
      const list = await DB.getCorpusByComp(compId);
      if (!list || !list.length) return [];
      const qv = await this.embed([queryText]);
      if (!qv) return [];
      const q = Float32Array.from(qv[0]);
      const now = Date.now();
      const hits = [];
      for (const d of list) {
        let cos = 0;
        try {
          const v = this.b64ToF32(d.vec);
          let dot = 0; for (let i = 0; i < q.length; i++) dot += q[i] * v[i];
          cos = dot;
        } catch (e) { continue; }
        if (cos < this.COS_MIN) continue;
        const sc = this.decay(d, now);
        hits.push({ doc: d, cos, rank: cos * (0.4 + 0.6 * sc), clarity: sc });
      }
      hits.sort((a, b) => b.rank - a.rank);
      const top = hits.slice(0, k);
      for (const h of top) {  // 巩固：召回一次，lastHitTs 刷新
        try {
          const d = h.doc; d.lastHitTs = now; d.hits = (d.hits || 0) + 1;
          d.chars = JSON.stringify(d).length;
          DB.putCorpus(d);  // 不 await，赢了也不该让对话等
        } catch (e) { /* 巩固失败无妨 */ }
      }
      return top;
    } catch (e) { return []; }
  },

  /* 注入文本（定稿模板） */
  renderCards(hits) {
    const lines = hits.map(h => {
      const d = h.doc;
      const an = (d.anchors || []).slice(0, 2).map(a => `「${a}」`).join('');
      return `- ${d.title}（${d.day}）：${d.summary}${an ? ' 关键原话：' + an : ''}[清晰度 ${Math.round(h.clarity * 100) / 100}]`;
    });
    return '【TA的记忆碎片】（按重要度衰减，越清晰越近）\n' + lines.join('\n')
      + '\n（这些是 TA 记得的往事碎片，自然地流露即可，不要复述清单本身。）';
  },

  /* 每周巩固：高 hits 条目半衰期 ×1.5（上限 180 天） */
  async consolidate(compId) {
    const ids = compId ? [compId] : ((window.CH && CH.companions) || []).map(c => c.id);
    let checked = 0, bumped = 0;
    for (const cid of ids) {
      const list = await DB.getCorpusByComp(cid);
      checked += list.length;
      for (const d of list) {
        if ((d.hits || 0) >= 3 && d.half_life_days < 180) {
          d.half_life_days = Math.min(180, d.half_life_days * 1.5);
          d.chars = JSON.stringify(d).length;
          await DB.putCorpus(d);
          bumped++;
        }
      }
    }
    return { checked, bumped };
  },

  /* 概览（memList 不带 companionId 时用） */
  async stats() {
    const comps = ((window.CH && CH.companions) || []).map(c => c.id);
    const out = [];
    for (const id of comps) {
      const list = await DB.getCorpusByComp(id);
      if (!list.length) continue;
      const bytes = list.reduce((s, d) => s + (d.chars || 0), 0);
      out.push({ comp: id, count: list.length, kb: Math.round(bytes / 1024 * 10) / 10 });
    }
    return out;
  },
};
window.Mem = Mem;
