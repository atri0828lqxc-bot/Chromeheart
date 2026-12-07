/* ===== 伙伴页：我的资料（上传头像）+ AI 伙伴列表 + 功能入口 ===== */
window.Pages = window.Pages || {};
Pages.Contacts = {
  data() {
    return {
      showEdit: false,
      colorOpen: false,
      colorDraft: '#5b8cff',
      showSeqManager: false, // 序列管理弹窗
      capEdit: null,
      capIsMain: false,   // 「模型能力」弹窗当前是不是在主模型上（决定要不要显示备用模型区）
      editing: null, // 正在编辑的伙伴（拷贝）
      isNew: false,
      showProfile: false, // 我的资料编辑弹窗
      profile: null,
      colors: ['#5b8cff', '#34c778', '#f0a542', '#f5566b', '#a78bfa', '#22b8cf', '#e8739e', '#8bc34a'],
      /* 多模态分工：每个能力槽独立绑一个模型，与主对话/备用链互不干扰 */
      routeOpen: false,  // 多模态分工折叠栏
      modelOpen: true,   // 主模型折叠栏（默认展开，主模型是必配项）
      routeCaps: [
        { id: 'vision', name: '看图', ico: 'eye', live: true },
        { id: 'asr', name: '听写', ico: 'mic', live: false },
        { id: 'tts', name: '朗读', ico: 'chat', live: false },
        { id: 'image', name: '画图', ico: 'image', live: true },
      ],
      paramFields: [
        { key: 'temperature', label: '温度', min: 0, max: 2, step: 0.05, dft: 0.8, hint: '越高越有创造力，越低越严谨' },
        { key: 'topP', label: 'Top P（核采样概率）', min: 0, max: 1, step: 0.01, dft: 0.9, hint: '从累计概率前 P 的词中采样' },
        { key: 'topK', label: 'Top K（候选词数）', min: 1, max: 200, step: 1, dft: 40, hint: '每步只从概率最高的 K 个词里选' },
        { key: 'frequencyPenalty', label: '频率惩罚', min: -2, max: 2, step: 0.1, dft: 0, hint: '越大越不爱重复用词' },
        { key: 'presencePenalty', label: '存在惩罚', min: -2, max: 2, step: 0.1, dft: 0, hint: '越大越倾向聊新话题' },
      ],
    };
  },
  computed: {
    s() { return this.store; },
    /* 已配置的能力槽数量：折叠头用它决定是否展开、显示「N 项已启用」 */
    routeFilled() {
      const r = this.editing && this.editing.route;
      if (!r) return 0;
      return (this.routeCaps || []).filter(c => r[c.id] && r[c.id].providerId).length;
    },
    /* 会话绑定列表：勾选 = 该伙伴加入会话（可给导入的会话分配伙伴） */
    convBindings() {
      if (!this.editing) return [];
      const cid = this.editing.id || '__new__';
      return this.s.conversations.map(v => ({
        id: v.id, title: v.title || '(未命名)',
        bound: cid !== '__new__' && (v.memberIds || []).includes(cid),
        members: (v.memberIds || []).length + ' 伙伴 · ' + (v.messages || []).length + ' 条',
      }));
    },
  },
  methods: {
    /* 主模型通道的协议：思考控制按它决定露哪一排，不把别家的项留在这里。
       必须放 methods —— 模板里是按函数调用的，computed 只能当属性读 */
    editFmt() {
      const e = this.editing;
      if (!e) return 'openai';
      const chain = (e.chain && e.chain.length) ? e.chain : [{ providerId: e.providerId }];
      const pid = chain[0] && chain[0].providerId;
      const p = (this.s.providers || []).find(x => x.id === pid);
      let f = String((p && (p.format || p.fmt)) || 'openai');
      if (f === 'gemini' || f === 'anthropic') f = 'openai';   // 老假格式按兼容层算
      return f;
    },
    avatarStyle(c) {
      return Util.avatarGrad(c.color);
    },
    providerName(c) {
      const chain = c.chain && c.chain.length ? c.chain : [{ providerId: c.providerId, model: c.modelOverride }];
      const p = this.s.providers.find(p => p.id === chain[0].providerId);
      if (!p) return '未绑定模型';
      const extra = chain.length > 1 ? ` · +${chain.length - 1} 备用` : '';
      const mdl = chain[0].model || ((p.models || []).find(m => m.enable !== false) || {}).id || p.model;
      return p.name + (mdl ? ' · ' + mdl : '') + extra;
    },
    convCount(c) {
      return this.s.conversations.filter(v => (v.memberIds || []).includes(c.id)).length;
    },

    /* ---- 图片压缩：最长边 256px，转 jpeg dataUrl ---- */
    _resizeImg(file, max, quality) {
      return new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => {
          const img = new Image();
          img.onload = () => {
            const MAX = Number(max) || 320;   // 头像小图 320：聊天里那些 20~40px 的位置够用
            const scale = Math.min(1, MAX / Math.max(img.width, img.height));
            const w = Math.max(1, Math.round(img.width * scale));
            const h = Math.max(1, Math.round(img.height * scale));
            const cv = document.createElement('canvas');
            cv.width = w; cv.height = h;
            cv.getContext('2d').drawImage(img, 0, 0, w, h);
            res(cv.toDataURL('image/jpeg', Number(quality) || 0.85));
          };
          img.onerror = () => rej(new Error('图片解析失败'));
          img.src = r.result;
        };
        r.onerror = () => rej(new Error('文件读取失败'));
        r.readAsDataURL(file);
      });
    },

    /* ---- 上传头像：先开一个「瞄准取景框」，自己选哪一块当头像 ----
       返回 { thumb, big, side }：thumb 给聊天里的小头像，big 给画墙的原图；
       用户取消返回 null。任何异常都返回 null，调用方退回整图压缩那条老路。 */
    pickAvatarRegion(file, opt) {
      const opts = opt || {};
      const bigCap = Number(opts.big) || 1200;
      const thumbCap = Number(opts.thumb) || 320;
      return new Promise((resolve) => {
        const url = URL.createObjectURL(file);
        const im = new Image();
        let settled = false;
        let mask = null;
        let onKey = null;

        const finish = (val) => {
          if (settled) return;
          settled = true;
          try { URL.revokeObjectURL(url); } catch (e) { }
          try { if (onKey) document.removeEventListener('keydown', onKey, true); } catch (e) { }
          try { if (mask && mask.parentNode) mask.parentNode.removeChild(mask); } catch (e) { }
          resolve(val);
        };

        im.onerror = () => finish(null);
        im.onload = () => {
          try { build(im); } catch (e) { finish(null); }
        };
        im.src = url;

        function build(imgEl) {
          const MAXW = Math.min(window.innerWidth * 0.84, 1040);
          const MAXH = Math.min(window.innerHeight * 0.70, 640);
          const sc = Math.min(MAXW / imgEl.naturalWidth, MAXH / imgEl.naturalHeight, 1);
          const dw = Math.max(40, Math.round(imgEl.naturalWidth * sc));
          const dh = Math.max(40, Math.round(imgEl.naturalHeight * sc));
          const short = Math.min(dw, dh);
          let s = Math.min(short, Math.max(88, short * 0.6));   // 取景框边长（显示像素）
          let cx = dw / 2, cy = dh / 2;

          mask = document.createElement('div');
          mask.className = 'av-crop-mask';
          mask.innerHTML =
            '<div class="av-crop-box">' +
              '<div class="av-crop-head"><b>选头像取景</b><span>拖动取景框瞄准要用的位置 · 滚轮缩放</span></div>' +
              '<div class="av-crop-stage" style="width:' + dw + 'px;height:' + dh + 'px">' +
                '<img src="' + url + '" alt="" draggable="false">' +
                '<div class="av-scrim"></div><div class="av-scrim"></div><div class="av-scrim"></div><div class="av-scrim"></div>' +
                '<div class="av-scope">' +
                  '<i class="av-corner tl"></i><i class="av-corner tr"></i><i class="av-corner bl"></i><i class="av-corner br"></i>' +
                  '<i class="av-ring"></i><i class="av-line h"></i><i class="av-line v"></i>' +
                  '<span class="av-size"></span>' +
                '</div>' +
              '</div>' +
              '<div class="av-crop-foot">' +
                '<span class="av-crop-note">取景框只决定聊天里那个方形头像；画墙用的是整张原图，不裁</span>' +
                '<button type="button" class="btn sm" data-a="cancel">取消</button>' +
                '<button type="button" class="btn sm primary" data-a="ok">就用这块</button>' +
              '</div>' +
            '</div>';
          document.body.appendChild(mask);

          const stage = mask.querySelector('.av-crop-stage');
          const scope = mask.querySelector('.av-scope');
          const scr = mask.querySelectorAll('.av-scrim');
          const sizeEl = mask.querySelector('.av-size');

          const clampS = () => { s = Math.max(48, Math.min(s, short)); };
          const clampC = () => {
            cx = Math.max(s / 2, Math.min(dw - s / 2, cx));
            cy = Math.max(s / 2, Math.min(dh - s / 2, cy));
          };
          const sync = () => {
            clampS(); clampC();
            const l = cx - s / 2, t = cy - s / 2;
            scope.style.cssText = 'left:' + l + 'px;top:' + t + 'px;width:' + s + 'px;height:' + s + 'px';
            /* 四块遮罩围着取景框，框外压暗——像瞄准镜里那圈暗角 */
            scr[0].style.cssText = 'left:0;top:0;width:100%;height:' + Math.max(0, t) + 'px';
            scr[1].style.cssText = 'left:0;top:' + (t + s) + 'px;width:100%;height:' + Math.max(0, dh - (t + s)) + 'px';
            scr[2].style.cssText = 'left:0;top:' + Math.max(0, t) + 'px;width:' + Math.max(0, l) + 'px;height:' + s + 'px';
            scr[3].style.cssText = 'left:' + (l + s) + 'px;top:' + Math.max(0, t) + 'px;width:' + Math.max(0, dw - (l + s)) + 'px;height:' + s + 'px';
            const side = Math.round(s / sc);
            sizeEl.textContent = side + '×' + side + ' px';
          };

          let drag = null;
          stage.addEventListener('pointerdown', (ev) => {
            ev.preventDefault();
            const r = stage.getBoundingClientRect();
            const px = ev.clientX - r.left, py = ev.clientY - r.top;
            const inside = px > cx - s / 2 && px < cx + s / 2 && py > cy - s / 2 && py < cy + s / 2;
            drag = { ox: inside ? px - cx : 0, oy: inside ? py - cy : 0 };
            if (!inside) { cx = px; cy = py; sync(); }     // 点哪儿，取景框就移到哪儿
            try { stage.setPointerCapture(ev.pointerId); } catch (e) { }
          });
          stage.addEventListener('pointermove', (ev) => {
            if (!drag) return;
            const r = stage.getBoundingClientRect();
            cx = ev.clientX - r.left - drag.ox;
            cy = ev.clientY - r.top - drag.oy;
            sync();
          });
          stage.addEventListener('pointerup', () => { drag = null; });
          stage.addEventListener('pointercancel', () => { drag = null; });
          stage.addEventListener('wheel', (ev) => {
            ev.preventDefault();
            s = s * (ev.deltaY > 0 ? 0.9 : 1.11);
            sync();
          }, { passive: false });

          /* 弹窗里滚轮只用来缩放取景框，别让后面的页面跟着滚 */
          mask.addEventListener('wheel', (ev) => ev.preventDefault(), { passive: false });

          const cut = (out) => {
            const cv = document.createElement('canvas');
            cv.width = cv.height = out;
            const g = cv.getContext('2d');
            try { g.imageSmoothingQuality = 'high'; } catch (e) { }
            const side = s / sc;
            const sx = Math.max(0, Math.min(imgEl.naturalWidth - side, (cx - s / 2) / sc));
            const sy = Math.max(0, Math.min(imgEl.naturalHeight - side, (cy - s / 2) / sc));
            g.drawImage(imgEl, sx, sy, side, side, 0, 0, out, out);
            return cv.toDataURL('image/jpeg', out >= 900 ? 0.92 : 0.87);
          };
          /* 整张原图（不裁）：画墙上要看完整的人，不能只是取景框里那一小块 */
          const whole = (cap) => {
            const w0 = imgEl.naturalWidth, h0 = imgEl.naturalHeight;
            const k = Math.min(1, cap / Math.max(w0, h0));
            const w = Math.max(1, Math.round(w0 * k)), h = Math.max(1, Math.round(h0 * k));
            const cv = document.createElement('canvas');
            cv.width = w; cv.height = h;
            const g = cv.getContext('2d');
            try { g.imageSmoothingQuality = 'high'; } catch (e) { }
            g.drawImage(imgEl, 0, 0, w, h);
            return cv.toDataURL('image/jpeg', 0.9);
          };
          const ok = () => {
            try {
              const side = Math.round(s / sc);
              const bigSide = Math.round(Math.min(bigCap, Math.max(256, side)));
              const thumbSide = Math.min(thumbCap, bigSide);
              finish({ big: cut(bigSide), thumb: cut(thumbSide), side, full: whole(1400) });
            } catch (e) { finish(null); }
          };

          mask.querySelector('[data-a="ok"]').addEventListener('click', ok);
          mask.querySelector('[data-a="cancel"]').addEventListener('click', () => finish(null));
          onKey = (ev) => {
            if (ev.key === 'Escape') { ev.preventDefault(); finish(null); }
            else if (ev.key === 'Enter') { ev.preventDefault(); ok(); }
          };
          document.addEventListener('keydown', onKey, true);

          /* 取景框样式只注入一次 */
          if (!document.getElementById('av-crop-style')) {
            const st = document.createElement('style');
            st.id = 'av-crop-style';
            st.textContent = [
              '.av-crop-mask{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(5,8,13,.74);-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px)}',
              '.av-crop-box{display:flex;flex-direction:column;gap:10px;padding:14px;border-radius:16px;background:var(--bg-2,#171c25);border:1px solid var(--line,rgba(255,255,255,.12));box-shadow:0 30px 90px rgba(0,0,0,.62)}',
              '.av-crop-head{display:flex;align-items:baseline;gap:12px;color:var(--text,#e8eef8);font-size:13px}',
              '.av-crop-head b{white-space:nowrap}',
              '.av-crop-head b{font-weight:700}',
              '.av-crop-head span{font-size:11.5px;opacity:.58}',
              '.av-crop-stage{position:relative;overflow:hidden;border-radius:10px;background:#000;touch-action:none;cursor:crosshair;user-select:none;-webkit-user-select:none}',
              '.av-crop-stage img{display:block;width:100%;height:100%;pointer-events:none}',
              '.av-scrim{position:absolute;background:rgba(3,5,9,.66);pointer-events:none}',
              /* 取景框：外面一圈暗线 + 里面一圈白线，浅色深色照片上都看得清 */
              '.av-scope{position:absolute;box-sizing:border-box;cursor:grab;box-shadow:0 0 0 1px rgba(0,0,0,.62),inset 0 0 0 1px rgba(255,255,255,.95),0 0 30px rgba(0,0,0,.55)}',
              '.av-scope:active{cursor:grabbing}',
              '.av-ring{position:absolute;inset:15%;border:1px solid rgba(255,255,255,.55);border-radius:50%;box-shadow:0 0 0 1px rgba(0,0,0,.35),inset 0 0 0 1px rgba(0,0,0,.3)}',
              '.av-line{position:absolute;background:rgba(255,255,255,.62);box-shadow:0 0 2px rgba(0,0,0,.65)}',
              '.av-line.h{left:12%;right:12%;top:50%;height:1px}',
              '.av-line.v{top:12%;bottom:12%;left:50%;width:1px}',
              '.av-corner{position:absolute;width:16px;height:16px;border:2px solid #fff;filter:drop-shadow(0 0 2px rgba(0,0,0,.85))}',
              '.av-corner.tl{left:-1px;top:-1px;border-right:0;border-bottom:0}',
              '.av-corner.tr{right:-1px;top:-1px;border-left:0;border-bottom:0}',
              '.av-corner.bl{left:-1px;bottom:-1px;border-right:0;border-top:0}',
              '.av-corner.br{right:-1px;bottom:-1px;border-left:0;border-top:0}',
              '.av-size{position:absolute;left:6px;bottom:6px;font-size:10.5px;color:#fff;background:rgba(0,0,0,.5);padding:1px 6px;border-radius:99px;letter-spacing:.3px}',
              '.av-crop-foot{display:flex;align-items:center;gap:8px}',
              '.av-crop-note{flex:1;font-size:11.5px;opacity:.72;color:var(--text,#e8eef8)}',
            ].join('\n');
            document.head.appendChild(st);
          }

          sync();
        }
      });
    },

    /* ---- 我的资料 ---- */
    myAvatar() { return this.s.settings.userAvatar || ''; },
    openProfile() {
      this.profile = {
        userNick: this.s.settings.userNick || '我',
        userAvatar: this.s.settings.userAvatar || '',
      };
      this.showProfile = true;
    },
    pickMyAvatar() { this.$refs.myAvaEl.click(); },
    async onMyAvatarPicked(e) {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      try {
        const r = await this.pickAvatarRegion(f, { thumb: 320, big: 640 });
        if (r) this.profile.userAvatar = r.thumb;
      }
      catch (err) { this.$toast('图片处理失败：' + err.message, 'err'); }
    },
    clearMyAvatar() { this.profile.userAvatar = ''; },
    saveProfile() {
      const p = this.profile;
      if (!p.userNick.trim()) { this.$toast('昵称不能为空'); return; }
      this.s.settings.userNick = p.userNick.trim().slice(0, 20);
      this.s.settings.userAvatar = p.userAvatar;
      this.s.saveSettings();
      this.showProfile = false;
      this.$toast('资料已更新', 'ok');
    },

    /* ---- 伙伴管理 ---- */
    openNew() {
      this.isNew = true;
      this.editing = {
        id: Util.uid(), name: '', emoji: '', avatar: '', avatarBig: '', avatarFull: '', color: '#5b8cff',
        providerId: this.s.providers[0] ? this.s.providers[0].id : '',
        systemPrompt: '', greeting: '', temperature: 0.8, modelOverride: '', reasoningEffort: '', thinkingLevel: '', thinkingDepth: '',
        topP: '', topK: '', frequencyPenalty: '', presencePenalty: '',
        canSelfEdit: false, plugins: [], localTools: false, containerId: '',
        chain: [{ providerId: this.s.providers[0] ? this.s.providers[0].id : '', model: '', vision: false, tools: true }],
        /* 备用模型的小全局：一项不用每个模型单独去配（null / '' = 跟随模型自己的声明） */
        backupCfg: this.blankBackupCfg(),
        route: this.blankRoute(),
      };
      this.routeOpen = false;
      this.modelOpen = true;
      this.showEdit = true;
    },
    openSeqManager() {
      this.showSeqManager = true;
    },
    moveCompanion(index, direction) {
      const list = this.s.companions;
      const target = index + direction;
      if (target < 0 || target >= list.length) return;
      const temp = list[index];
      list.splice(index, 1);
      list.splice(target, 0, temp);
      this.s.saveCompanions();
    },
    openEdit(c) {
      this.isNew = false;
      this.editing = Object.assign({ topP: '', topK: '', frequencyPenalty: '', presencePenalty: '', localTools: false, memoryOn: false, reasoningEffort: '', thinkingLevel: '', thinkingDepth: '', since: '' }, JSON.parse(JSON.stringify(c)));
      if (!this.editing.reasoningEffort) this.editing.reasoningEffort = '';
      if (!this.editing.thinkingLevel) this.editing.thinkingLevel = '';
      if (!this.editing.thinkingDepth) this.editing.thinkingDepth = '';
      if (this.editing.localTools === undefined) this.editing.localTools = false;
      if (this.editing.memoryOn === undefined) this.editing.memoryOn = false;
      if (!this.editing.avatar) this.editing.avatar = '';
      if (!this.editing.avatarBig) this.editing.avatarBig = '';
      if (!this.editing.avatarFull) this.editing.avatarFull = '';
      if (!Array.isArray(this.editing.plugins)) this.editing.plugins = [];
      if (this.editing.containerId === undefined) this.editing.containerId = '';
      this.editing.route = Object.assign(this.blankRoute(), this.editing.route || {});
      if (!Array.isArray(this.editing.route.imageMore)) this.editing.route.imageMore = [];
      this.editing.backupCfg = this.blankBackupCfg(this.editing.backupCfg);
      // 旧数据迁移：单提供商 → 模型链
      if (!this.editing.chain || !this.editing.chain.length) {
        this.editing.chain = [{ providerId: this.editing.providerId || '', model: this.editing.modelOverride || '', vision: false, tools: true }];
      }
      this.showEdit = true;
    },
    addChain() {
      const p = this.s.providers[0];
      this.editing.chain.push({ providerId: p ? p.id : '', model: '', vision: false, tools: true });
    },
    removeBackup(i) { this.editing.chain.splice(i + 1, 1); },
    /* 打开「模型能力」弹窗：主模型（有备用模型区） */
    openCapMain() {
      this.capIsMain = true;
      this.capEdit = this.editing.chain[0];
      if (this.capEdit.prompt == null) this.capEdit.prompt = '';
      /* 听觉默认跟着模型簇里那枚「听觉」徽章走，用户点了才在伙伴这一层覆盖 */
      if (this.capEdit.audio == null) this.capEdit.audio = this.modelAudio(this.capEdit.providerId, this.capEdit.model);
    },
    /* 打开「模型能力」弹窗：多模态某一行的模型。
       优先复用 chain 里同簇同模型的那条（备用链里配过就跟着它），
       否则给这个槽位单独存一份能力配置（跟着 route 一起保存） */
    openCap(capId) {
      const slot = this.editing.route && this.editing.route[capId];
      if (!slot || !slot.providerId) { this.$toast('先在左边给这一行选一个模型簇'); return; }
      const hit = this.editing.chain.find(e =>
        e.providerId === slot.providerId && (e.model || '') === (slot.model || ''));
      if (hit) {
        this.capIsMain = hit === this.editing.chain[0];
        this.capEdit = hit;
        if (this.capEdit.audio == null) this.capEdit.audio = this.modelAudio(hit.providerId, hit.model);
        return;
      }
      const stale = !slot.cap || slot.cap.providerId !== slot.providerId || slot.cap.model !== slot.model;
      if (stale) {
        slot.cap = { providerId: slot.providerId, model: slot.model,
                     vision: false, audio: this.modelAudio(slot.providerId, slot.model),
                     tools: true, timeout: '', retries: '', prompt: '' };
      }
      if (slot.cap.prompt == null) slot.cap.prompt = '';
      this.capIsMain = false;
      this.capEdit = slot.cap;
    },
    /* 一键去模型簇：带上要调的簇与模型，那边会自动选中并高亮。
       页面会被重建，所以先把没保存的编辑草稿寄存在 store 里，回来接着填 */
    openProviders(providerId, modelId) {
      if (!providerId) { this.$toast('先在「模型配置」里选一个簇'); return; }
      if (this.editing) this.store.compDraft = JSON.parse(JSON.stringify(this.editing));
      this.store.focusProvider = { providerId, modelId: modelId || '' };
      this.store.page = 'providers';
    },
    /* 备用模型统设骨架：vision/audio/tools 三态（null 跟随 / true 开 / false 关），超时与重试留空即跟随 */
    blankBackupCfg(src) {
      const d = { vision: null, audio: null, tools: null, timeout: '', retries: '' };
      return Object.assign(d, src || {});
    },
    /* 能力槽骨架：四个键都先建好，模板里才能直接 v-model */
    blankRoute() {
      return { vision: { providerId: '', model: '' }, asr: { providerId: '', model: '' }, tts: { providerId: '', model: '' }, image: { providerId: '', model: '' }, imageMore: [] };
    },
    /* 画图槽可以挂多个模型：1 号是主槽，后面依次 2 号、3 号（不同场景用不同画风） */
    addImageMore() {
      if (!Array.isArray(this.editing.route.imageMore)) this.editing.route.imageMore = [];
      if (this.editing.route.imageMore.length >= 4) { this.$toast('最多 5 个画图模型', 'err'); return; }
      this.editing.route.imageMore.push({ providerId: '', model: '' });
    },
    provModels(id) { const p = this.s.providers.find(x => x.id === id); return p ? (p.models || []).filter(m => m.enable !== false).map(m => m.id) : []; },
    provModel(id) { const p = this.s.providers.find(x => x.id === id); const m = (p && p.models || []).find(x => x.enable !== false); return m ? m.id : ''; },
    /* 模型名像不像生图模型：不像的在「画图」那一行的下拉里标出来，避免绑错通道白跑一次 */
    modelImage(providerId, modelId) {
      return /image|dall-?e|flux|stable|sd[0-9x]|banana|imagen|seedream|kling|grok-imagine|jimeng|kolors|recraft|ideogram|qwen-image|gpt-image/i.test(String(modelId || ''));
    },
    /* 看图槽的「自动」会落到哪个模型：优先簇里勾了视觉的那个 */
    visionModel(id) {
      const p = this.s.providers.find(x => x.id === id);
      const m = (p && p.models || []).find(x => x.enable !== false && x.vision);
      return m ? m.id : '';
    },
    /* 这个模型在簇里有没有勾「听觉」：伙伴编辑里打开弹窗时用它做默认值 */
    modelAudio(providerId, modelId) {
      const p = this.s.providers.find(x => x.id === providerId);
      if (!p) return false;
      const id = modelId || this.provModel(providerId);
      const m = (p.models || []).find(x => x.id === id);
      return !!(m && m.audio);
    },
    /* 备用小全局里的三态开关：null（跟随）→ true（开）→ false（关）→ null */
    bdCycle(k) {
      const b = this.editing.backupCfg;
      b[k] = b[k] === null || b[k] === undefined ? true : (b[k] === true ? false : null);
    },
    bdText(k) {
      const v = this.editing.backupCfg[k];
      return v === true ? '开' : (v === false ? '关' : '跟随');
    },
    /* 这个模型在簇里有没有勾「视觉」：看图槽挑到没勾的，上游多半吃不进图（返回空内容） */
    modelVision(providerId, modelId) {
      const p = this.s.providers.find(x => x.id === providerId);
      if (!p) return false;
      const id = modelId || this.provModel(providerId);
      const m = (p.models || []).find(x => x.id === id);
      return !!(m && m.vision);
    },
    /* ---- 会话绑定（导入会话分配伙伴入口；新建未保存的伙伴也用临时 id） ---- */
    toggleBind(v, on) {
      const conv = this.s.conversations.find(x => x.id === v.id);
      if (!conv || !this.editing) return;
      // 新建未保存的伙伴：先落库拿到真实 id 再绑
      let cid = this.editing.id;
      if (!cid) { this.save(); cid = this.editing.id; if (!cid) { this.$toast('请先保存伙伴'); return; } }
      conv.memberIds = conv.memberIds || [];
      const i = conv.memberIds.indexOf(cid);
      if (on && i < 0) { conv.memberIds.push(cid); DB.putConv(conv); this.$toast(`已加入「${conv.title}」`); }
      if (!on && i >= 0) { conv.memberIds.splice(i, 1); DB.putConv(conv); this.$toast(`已移出「${conv.title}」`); }
    },
    pickCompAvatar() { this.$refs.compAvaEl.click(); },
    /** 主题色 RGB 三位调节 */
    rgbOf(hex) {
      const h = (hex || '').replace('#', '');
      if (/^[0-9a-fA-F]{6}$/.test(h)) { const n = parseInt(h, 16); return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }; }
      return { r: 91, g: 140, b: 255 };
    },
    setCh(ch, v) {
      const c = this.rgbOf(this.editing.color);
      c[ch] = Math.max(0, Math.min(255, parseInt(v, 10) || 0));
      this.editing.color = '#' + ((1 << 24) + (c.r << 16) + (c.g << 8) + c.b).toString(16).slice(1);
    },
    /* 主题色弹窗（草稿制） */
    openColor() { this.colorDraft = this.editing.color || '#5b8cff'; this.colorOpen = true; },
    colorCancel() { this.colorOpen = false; },
    colorOk() {
      const h = (this.colorDraft || '').trim();
      this.editing.color = /^#[0-9a-fA-F]{6}$/.test(h) ? h : '#5b8cff';
      this.colorOpen = false;
    },
    setDraftCh(ch, v) {
      const c = this.rgbOf(this.colorDraft);
      c[ch] = Math.max(0, Math.min(255, parseInt(v, 10) || 0));
      this.colorDraft = '#' + ((1 << 24) + (c.r << 16) + (c.g << 8) + c.b).toString(16).slice(1);
    },
    async onCompAvatarPicked(e) {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      try {
        /* 先开取景框：自己框哪一块当头像，再按选区裁两份 */
        const r = await this.pickAvatarRegion(f, { thumb: 320, big: 1400 });
        if (!r) return;                     // 取消了就什么都不改
        this.editing.avatar = r.thumb;      // 聊天里的小头像（方图）
        this.editing.avatarBig = r.big;     // 画墙预览用的方图（老字段，兼容）
        this.editing.avatarFull = r.full || '';   // 整张原图：画墙上按原样显示，不裁
      } catch (err) {
        /* 取景框出问题就退回整图压缩，别让人传不了头像 */
        try {
          this.editing.avatar = await this._resizeImg(f, 320, 0.85);
          this.editing.avatarBig = await this._resizeImg(f, 1400, 0.92);
          this.editing.avatarFull = await this._resizeImg(f, 1400, 0.92);
        } catch (e2) { this.$toast('图片处理失败：' + e2.message, 'err'); }
      }
    },
    clearCompAvatar() { this.editing.avatar = ''; this.editing.avatarBig = ''; this.editing.avatarFull = ''; },
    save() {
      const e = this.editing;
      if (!e.name.trim()) { this.$toast('请填写名字'); return; }
      if (!e.chain || !e.chain.length || !e.chain[0].providerId) { this.$toast('请至少绑定一个主力模型提供商', 'err'); return; }
      // 向后兼容：providerId/modelOverride 跟随主力模型
      e.providerId = e.chain[0].providerId;
      e.modelOverride = e.chain[0].model || '';
      if (this.isNew) this.s.companions.push(e);
      else {
        const i = this.s.companions.findIndex(c => c.id === e.id);
        if (i >= 0) this.s.companions.splice(i, 1, e);
      }
      this.s.saveCompanions();
      this.closeEdit();
      this.$toast(this.isNew ? '伙伴已创建' : '已保存');
    },
    /* 关掉编辑弹窗。这次若是从聊天页「常用工具 → 角色资料」进来的，直接回原会话，
       不把人留在伙伴列表上再点一次返回 */
    closeEdit() {
      this.showEdit = false;
      if (this.s._toolBack) { this.s._toolBack = false; this.s.page = 'chat'; }
    },
    async del(c) {
      const n = this.convCount(c);
      if (!(await this.$confirm(`删除伙伴「${c.name}」？${n ? `它参与的 ${n} 个会话中该伙伴将沉默（消息保留）。` : ''}`))) return;
      this.s.companions = this.s.companions.filter(x => x.id !== c.id);
      this.s.saveCompanions();
      this.$toast('已删除');
    },

    /* ---- 回收箱 ---- */
    restoreTrash(t, i) {
      this.s.trash.splice(i, 1);
      this.s.saveTrash();
      this.s.conversations.push(t.conv);
      DB.putConv(t.conv);
      this.$toast(`已还原「${t.conv.title}」`);
    },
    async purgeTrash(i) {
      if (!(await this.$confirm('彻底删除这条聊天？不可恢复。'))) return;
      this.s.trash.splice(i, 1);
      this.s.saveTrash();
    },
    async emptyTrash() {
      if (!(await this.$confirm(`清空回收箱（${this.s.trash.length} 条）？不可恢复。`))) return;
      this.s.trash = [];
      this.s.saveTrash();
    },
    startChat(c) {
      // 复用现有单聊会话，没有则创建
      let conv = this.s.conversations.find(v => v.mode === 'single' && (v.memberIds || []).length === 1 && v.memberIds[0] === c.id);
      if (!conv) {
        conv = {
          id: Util.uid(), seq: this.s.nextSeq(), title: c.name, mode: 'single', memberIds: [c.id],
          messages: c.greeting ? [{ id: Util.uid(), role: 'assistant', companionId: c.id, content: c.greeting, ts: Util.now(), tokens: Util.estTokens(c.greeting) }] : [],
          createdAt: Util.now(), updatedAt: Util.now(), source: 'local',
        };
        this.s.conversations.unshift(conv);
        DB.putConv(conv);
      }
      this.s.activeConvId = conv.id;
      this.s.page = 'chat';
    },
  },
  mounted() {
    // 从模型簇页「插头」跳回来：把没保存的编辑草稿接上，弹窗原样打开
    const d = this.store.compDraft;
    if (d) {
      this.store.compDraft = null;
      this.editing = d;
      this.isNew = !this.s.companions.some(c => c.id === d.id);
      if (!this.editing.route) this.editing.route = this.blankRoute();
      this.routeOpen = this.routeFilled > 0;
      this.modelOpen = true;
      this.showEdit = true;
      return;
    }
    /* 从聊天页「常用工具 → 角色资料」跳进来：直接打开这个角色的编辑弹窗 */
    const pc = this.s.pendingCompOpen;
    if (pc) {
      this.s.pendingCompOpen = '';
      const c = (this.s.companions || []).find(x => x.id === pc);
      if (c) { this.openEdit(c); return; }
    }
    // 从其他页面跳转来的"快速开聊"
    if (this.s.pendingChat) {
      const c = this.s.companions.find(x => x.id === this.s.pendingChat);
      this.s.pendingChat = null;
      if (c) this.startChat(c);
    }
  },
  template: `
  <div class="page page-narrow">
    <div class="page-head">
      <div>
        <div class="page-title">伙伴</div>
        <div class="page-sub">管理你的资料与 AI 伙伴们</div>
      </div>
      <button class="btn primary" @click="openNew"><ico name="plus" :size="14"/> 添加伙伴</button>
    </div>

    <!-- 我的资料卡片 -->
    <div class="card my-card" @click="openProfile">
      <span class="avatar" :style="Util.avatarGrad('#4f8cff')">
        <img v-if="myAvatar()" :src="myAvatar()">
        <template v-else>{{ Util.avatarChar(s.settings.userNick || '我') }}</template>
      </span>
      <div>
        <div class="nick">{{ s.settings.userNick || '我' }}</div>
        <div class="sub">这是你 · 点击编辑昵称和头像</div>
      </div>
      <span class="edit-hint"><ico name="pen" :size="13"/> 编辑</span>
    </div>

    <!-- 功能入口 -->
    <div class="section-label">功能</div>
    <div class="entry-tiles">
      <div class="entry-tile" @click="s.page='market'">
        <span class="ic"><ico name="puzzle" :size="21"/></span>
        <div><div class="tt">插件市场</div><div class="dd">兼容 AstrBot 插件生态，一键安装</div></div>
      </div>
      <div class="entry-tile" @click="s.page='providers'">
        <span class="ic"><ico name="plug" :size="21"/></span>
        <div><div class="tt">模型管理</div><div class="dd">{{ s.providers.length }} 个提供商 · 接入 API</div></div>
      </div>
      <div class="entry-tile" @click="s.page='importer'">
        <span class="ic"><ico name="download" :size="21"/></span>
        <div><div class="tt">对话迁移</div><div class="dd">导入 AstrBot 的历史对话，一键"复活"</div></div>
      </div>
    </div>

    <!-- AI 伙伴列表 -->
    <div class="section-label" style="display:flex;justify-content:space-between;align-items:center">
      <span>AI 伙伴（{{ s.companions.length }}）</span>
      <button class="btn sm ghost" @click="openSeqManager" title="序列管理" style="background:transparent;border:none;color:var(--text-2);display:flex;align-items:center;gap:4px;padding:2px 8px">
        <ico name="seq" :size="14"/> 序列管理
      </button>
    </div>
    <div v-if="!s.companions.length" class="card empty" style="padding:34px 20px">
      <div class="big" style="color:var(--text-3);opacity:.5"><ico name="robot" :size="44"/></div>
      <div>还没有 AI 伙伴</div>
      <button class="btn primary" style="margin-top:14px" @click="openNew"><ico name="plus" :size="14"/> 添加第一个伙伴</button>
    </div>
    <div v-else class="card" style="padding:6px">
      <div v-for="c in s.companions" :key="c.id" class="contact-row" :style="{borderLeftColor: c.color || '#5b8cff'}" @click="startChat(c)">
        <span class="avatar" :style="avatarStyle(c)">
          <img v-if="c.avatar" :src="c.avatar">
          <template v-else>{{ Util.avatarChar(c.name) }}</template>
        </span>
        <div class="info">
          <div class="nm" :style="{color: c.color || ''}">{{ c.name }}<span v-if="c.canSelfEdit" class="self-flag"><ico name="sparkle" :size="11"/> 可自我修改</span></div>
          <div class="sub">{{ providerName(c) }} · {{ convCount(c) }} 个会话</div>
        </div>
        <div class="ops" @click.stop>
          <button class="btn sm primary" @click="startChat(c)"><ico name="chat" :size="14"/> 开聊</button>
          <button class="btn sm" @click="openEdit(c)">编辑</button>
          <button class="btn sm danger" @click="del(c)">删除</button>
        </div>
      </div>
    </div>

    <!-- 回收箱 -->
    <div class="section-label">回收箱（{{ s.trash.length }}）</div>
    <div class="card" style="padding:10px">
      <div v-if="!s.trash.length" style="color:var(--text-3);font-size:12px;padding:8px 6px">空的 — 在聊天页右键会话 → 更多 → 删除聊天，会移到这里</div>
      <template v-else>
        <div v-for="(t, i) in s.trash" :key="i" class="trash-row">
          <div class="info">
            <div class="nm">{{ t.conv.title }}</div>
            <div class="sub">{{ (t.conv.messages || []).length }} 条消息 · {{ Util.fmtTime(t.deletedAt) }} 删除</div>
          </div>
          <div class="ops" @click.stop>
            <button class="btn sm primary" @click="restoreTrash(t, i)"><ico name="refresh" :size="13"/> 还原</button>
            <button class="btn sm danger" @click="purgeTrash(i)">彻底删除</button>
          </div>
        </div>
        <div style="text-align:right;margin-top:8px">
          <button class="btn sm danger" @click="emptyTrash">清空回收箱</button>
        </div>
      </template>
    </div>

    <!-- 我的资料编辑弹窗 -->
    <div v-if="showProfile" class="modal-mask" @click.self="showProfile=false">
      <div class="modal" style="width:420px">
        <div class="modal-head"><span class="t">我的资料</span><button class="btn ghost sm" @click="showProfile=false"><ico name="x" :size="14"/></button></div>
        <div class="modal-body" v-if="profile">
          <div style="display:flex;flex-direction:column;align-items:center;gap:10px;margin-bottom:18px">
            <span class="ava-upload" @click="pickMyAvatar" title="点击上传头像图片">
              <img v-if="profile.userAvatar" :src="profile.userAvatar">
              <template v-else><ico name="camera" :size="26"/></template>
            </span>
            <div style="display:flex;gap:8px;align-items:center">
              <button class="btn sm" @click="pickMyAvatar"><ico name="upload" :size="13"/> {{ profile.userAvatar ? '更换图片' : '上传头像' }}</button>
              <button v-if="profile.userAvatar" class="btn sm ghost" @click="clearMyAvatar">移除图片</button>
            </div>
            <input ref="myAvaEl" type="file" accept="image/*" style="display:none" @change="onMyAvatarPicked">
          </div>
          <div class="field">
            <label>昵称</label>
            <input class="input" v-model="profile.userNick" maxlength="20" placeholder="别人在聊天中看到的你的名字" v-focus>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn" @click="showProfile=false">取消</button>
          <button class="btn primary" @click="saveProfile">保存</button>
        </div>
      </div>
    </div>

    <!-- 序列管理弹窗 -->
    <div v-if="showSeqManager" class="modal-mask" @click.self="showSeqManager=false">
      <div class="modal" style="width:460px">
        <div class="modal-head">
          <span class="t" style="display:flex;align-items:center;gap:6px"><ico name="seq" :size="15"/> 伙伴序列与排序管理</span>
          <button class="btn ghost sm" @click="showSeqManager=false"><ico name="x" :size="14"/></button>
        </div>
        <div class="modal-body" style="max-height:360px;overflow-y:auto">
          <div v-if="!s.companions.length" style="color:var(--text-3);text-align:center;padding:20px">暂无伙伴可调整顺序</div>
          <div v-for="(c, idx) in s.companions" :key="c.id" style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;margin-bottom:6px;background:var(--bg-2);border-radius:6px">
            <div style="display:flex;align-items:center;gap:10px">
              <span style="font-size:12px;color:var(--text-3);width:20px">#{{ idx + 1 }}</span>
              <span class="avatar" :style="avatarStyle(c)" style="width:28px;height:28px;font-size:12px">
                <img v-if="c.avatar" :src="c.avatar">
                <template v-else>{{ Util.avatarChar(c.name) }}</template>
              </span>
              <span style="font-weight:500;font-size:13px">{{ c.name }}</span>
            </div>
            <div style="display:flex;gap:4px">
              <button class="btn sm ghost" :disabled="idx === 0" @click="moveCompanion(idx, -1)" title="上移"><ico name="arrowUp" :size="12"/></button>
              <button class="btn sm ghost" :disabled="idx === s.companions.length - 1" @click="moveCompanion(idx, 1)" title="下移"><ico name="arrowDown" :size="12"/></button>
            </div>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn primary" @click="showSeqManager=false">完成</button>
        </div>
      </div>
    </div>
    <!-- 伙伴编辑弹窗 -->
    <div v-if="showEdit" class="modal-mask" @click.self="closeEdit">
      <div class="modal lg comp-edit" :style="{ '--accent': editing.color || '#5b8cff', backdropFilter: 'blur(22px) saturate(1.8)', WebkitBackdropFilter: 'blur(22px) saturate(1.8)', background: 'var(--bg-2)', border: '1px solid var(--glass-brd)', boxShadow: '0 24px 64px rgba(0, 0, 0, 0.25), 0 0 0 2.5px var(--accent)' }">
        <div class="modal-head" :style="{ borderBottomColor: 'color-mix(in srgb, var(--accent) 30%, transparent)' }">
          <span class="t" style="display:flex;align-items:center;gap:8px">
            <span>{{ isNew ? '添加伙伴' : '编辑伙伴：' + editing.name }}</span>
          </span>
          <button class="btn ghost sm" @click="closeEdit"><ico name="x" :size="14"/></button>
        </div>
        <div class="modal-body" v-if="editing">
          <!-- 左：头像 + 昵称（伙伴的身份）｜右：主模型 + 多模态分工（它用什么脑子） -->
          <div class="cmp-top" :class="{ 'route-open': routeOpen }">
            <div class="cmp-left">
              <div class="field">
                <label>头像</label>
                <span class="ava-upload cmp-ava" @click="pickCompAvatar" title="点击上传头像图片">
                  <img v-if="editing.avatar" :src="editing.avatar">
                  <template v-else><ico name="camera" :size="24"/></template>
                </span>
                <div class="cmp-ava-ops">
                  <button class="btn sm" @click="pickCompAvatar">{{ editing.avatar ? '更换' : '上传' }}</button>
                  <button v-if="editing.avatar" class="btn sm ghost" @click="clearCompAvatar">移除</button>
                  <button class="btn sm ghost" @click="openColor" title="编辑角色主题色" :style="{ color: editing.color || '' }">主题色</button>
                </div>
                <input ref="compAvaEl" type="file" accept="image/*" style="display:none" @change="onCompAvatarPicked">
              </div>
              <div class="field">
                <label>昵称 *</label>
                <input class="input" v-model="editing.name" placeholder="例如：小助手">
              </div>
              <div class="field" style="margin-bottom:0">
                <label>相识日期</label>
                <input class="input" type="date" v-model="editing.since">
              </div>
            </div>

            <div class="cmp-right">
              <!-- 主模型：和多模态同款折叠栏；标题右边 插座=去模型板、推子=打开「模型能力」弹窗 -->
              <div class="rt-box" :class="{ open: modelOpen }">
                <div class="rt-head" @click="modelOpen = !modelOpen" :title="modelOpen ? '收起主模型' : '展开主模型'">
                  <span class="rt-hico"><ico name="crystal" :size="13"/></span>
                  <span class="rt-title">主模型</span>
                  <button class="rt-go cap" @click.stop="openCapMain()"
                          title="模型能力：文本 / 视觉 / 工具 / 超时 / 重试 / 备用模型">
                    <span class="si" style="width:16px;height:16px">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
                           stroke-linecap="round" stroke-linejoin="round">
                        <path d="M6.6 3.6v16.8" stroke-width="2"/>
                        <path d="M12 3.6v16.8" stroke-width="2"/>
                        <path d="M17.4 3.6v16.8" stroke-width="2"/>
                        <rect x="3.8" y="12.3" width="5.6" height="3.8" rx="1.9" fill="currentColor" stroke="none"/>
                        <rect x="9.2" y="6.4" width="5.6" height="3.8" rx="1.9" fill="currentColor" stroke="none"/>
                        <rect x="14.6" y="15" width="5.6" height="3.8" rx="1.9" fill="currentColor" stroke="none"/>
                      </svg>
                    </span>
                  </button>
                  <button class="rt-go" :disabled="!editing.chain[0].providerId"
                          @click.stop="openProviders(editing.chain[0].providerId, editing.chain[0].model)"
                          title="去模型板：调整这个模型的启用能力"><ico name="plug" :size="12"/></button>
                  <span class="rt-count">{{ editing.chain[0].model || provModel(editing.chain[0].providerId) || '未选择' }}</span>
                  <span class="rt-arrow"><ico name="back" :size="12"/></span>
                </div>
                <div class="rt-body">
                  <div class="mm-step">
                    <span class="msn">1</span>
                    <select class="select glass-select" v-model="editing.chain[0].providerId" @change="editing.chain[0].model = ''">
                      <option value="" disabled>自定义名称（簇）</option>
                      <option v-for="p in s.providers" :key="p.id" :value="p.id">{{ p.name }}</option>
                    </select>
                  </div>
                  <div class="mm-step" style="margin-bottom:0">
                    <span class="msn">2</span>
                    <select class="select glass-select" :disabled="!editing.chain[0].providerId" v-model="editing.chain[0].model">
                      <option value="">自动（启用首个：{{ provModel(editing.chain[0].providerId) || '无' }}）</option>
                      <option v-for="m in provModels(editing.chain[0].providerId)" :key="m" :value="m">{{ m }}</option>
                    </select>
                  </div>
                </div>
              </div>

              <!-- 多模态分工：折叠栏；标题右边那颗「插座」就是去模型板的入口 -->
              <div class="rt-box" :class="{ open: routeOpen }">
                <div class="rt-head" @click="routeOpen = !routeOpen" :title="routeOpen ? '收起多模态分工' : '展开多模态分工'">
                  <span class="rt-hico"><ico name="plug" :size="13"/></span>
                  <span class="rt-title">多模态分工</span>
                  <button class="rt-go" :disabled="!editing.chain[0].providerId"
                          @click.stop="openProviders(editing.chain[0].providerId, editing.chain[0].model)"
                          title="去模型板：逐项调整每个模型的启用能力"><ico name="plug" :size="12"/></button>
                  <span class="rt-count" v-if="routeFilled">{{ routeFilled }} 项</span>
                  <span class="rt-tag" v-else>可选</span>
                  <span class="rt-arrow"><ico name="back" :size="12"/></span>
                </div>
                <div class="rt-body">
                  <div class="rt-row" v-for="c in routeCaps" :key="c.id" :class="{ idle: editing.route[c.id].providerId === '' }">
                    <span class="rt-ico"><ico :name="c.ico" :size="13"/></span>
                    <span class="rt-name">{{ c.name }}</span>
                    <select class="select glass-select rt-p" v-model="editing.route[c.id].providerId" @change="editing.route[c.id].model = ''">
                      <option value="">不指定</option>
                      <option v-for="p in s.providers" :key="p.id" :value="p.id">{{ p.name }}</option>
                    </select>
                    <select class="select glass-select rt-m" :disabled="!editing.route[c.id].providerId" v-model="editing.route[c.id].model">
                      <option value="">自动（{{ (c.id === 'vision' ? (visionModel(editing.route[c.id].providerId) || provModel(editing.route[c.id].providerId)) : provModel(editing.route[c.id].providerId)) || '无' }}）</option>
                      <option v-for="m in provModels(editing.route[c.id].providerId)" :key="m" :value="m">{{ m }}<template v-if="c.id === 'vision' && !modelVision(editing.route[c.id].providerId, m)"> · 无视觉</template><template v-if="c.id === 'image' && !modelImage(editing.route[c.id].providerId, m)"> · 不像生图模型</template></option>
                    </select>
                    <!-- 行内入口：鼠标落到这一行才浮出来，平时不占视觉；点开的是这一行模型的能力 -->
                    <button class="rt-plug" :disabled="!editing.route[c.id].providerId"
                            @click="openCap(c.id)"
                            title="模型能力：这一行模型的视觉 / 工具 / 超时 / 重试">
                      <span class="si" style="width:14px;height:14px">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
                             stroke-linecap="round" stroke-linejoin="round">
                          <path d="M6.6 3.6v16.8" stroke-width="2"/>
                          <path d="M12 3.6v16.8" stroke-width="2"/>
                          <path d="M17.4 3.6v16.8" stroke-width="2"/>
                          <rect x="3.8" y="12.3" width="5.6" height="3.8" rx="1.9" fill="currentColor" stroke="none"/>
                          <rect x="9.2" y="6.4" width="5.6" height="3.8" rx="1.9" fill="currentColor" stroke="none"/>
                          <rect x="14.6" y="15" width="5.6" height="3.8" rx="1.9" fill="currentColor" stroke="none"/>
                        </svg>
                      </span>
                    </button>
                  </div>
                  <template v-if="editing.route.image.providerId">
                    <div class="rt-row" v-for="(m, i) in editing.route.imageMore" :key="'im' + i">
                      <span class="rt-ico"><ico name="image" :size="13"/></span>
                      <span class="rt-name">{{ i + 2 }}号</span>
                      <select class="select glass-select rt-p" v-model="m.providerId" @change="m.model = ''">
                        <option value="">不指定</option>
                        <option v-for="p in s.providers" :key="p.id" :value="p.id">{{ p.name }}</option>
                      </select>
                      <select class="select glass-select rt-m" :disabled="!m.providerId" v-model="m.model">
                        <option value="">自动（{{ provModel(m.providerId) || '无' }}）</option>
                        <option v-for="mm in provModels(m.providerId)" :key="mm" :value="mm">{{ mm }}<template v-if="!modelImage(m.providerId, mm)"> · 不像生图模型</template></option>
                      </select>
                      <button class="rt-plug" title="去掉这个画图模型" @click="editing.route.imageMore.splice(i, 1)">×</button>
                    </div>
                    <div class="rt-row rt-add">
                      <span class="rt-ico"><ico name="image" :size="13"/></span>
                      <span class="rt-name">备选</span>
                      <button class="btn sm ghost" @click="addImageMore()">+ 加一个画图模型（{{ editing.route.imageMore.length + 2 }}号）</button>
                    </div>
                    <div class="rt-note" style="margin:2px 0 4px">画图可以配多个模型：聊天里用「/画 2号 …」指定，模型自己也能看到「1号 xxx、2号 yyy」并挑一个画</div>
                  </template>
                  <div v-if="editing.route.vision.providerId && !modelVision(editing.route.vision.providerId, editing.route.vision.model)" class="rt-warn">
                    <ico name="alert" :size="11"/> 这个「看图」模型没在模型簇里勾「视觉」：它本身支持看图的话去勾上，不支持就换一个视觉模型（qwen-vl、glm-4v 之类）。否则图发过去只会换回一个空字符串。
                  </div>
                  <div class="rt-note">启用后主模型的同类原生能力会<strong>自动关闭</strong>（例：配了「看图」就不再直接收原图，改由它转述）。听写 / 朗读 / 画图先保存配置，接口接上即生效。</div>
                </div>
              </div>
            </div>
          </div>

          <div class="field" style="margin-bottom:0">
            <label>使用容器</label>
            <select class="select glass-select" v-model="editing.containerId">
              <option value="">默认（跟随全局配置中心）</option>
              <option v-for="c in s.settings.containers" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
            <div class="hint" style="margin-top:6px">
              <template v-if="(s.settings.containers || []).length">容器 = Agent 与工具 + 上下文管理 + 本地能力 + 插件配置 的命名快照，不同伙伴可用不同容器。在「配置中心 → 容器」创建/编辑。</template>
              <template v-else>还没有容器 — 到「配置中心 → 容器」把当前配置保存为容器后，即可在这里为不同伙伴选择不同配置。</template>
            </div>
          </div>

          <div class="field">
            <label>人设提示词（System Prompt）</label>
            <textarea class="textarea" rows="4" v-model="editing.systemPrompt" placeholder="描述这个伙伴的性格、说话方式、擅长的事情…"></textarea>
          </div>

          <div class="field">
            <label>开场白（可选）</label>
            <input class="input" v-model="editing.greeting" placeholder="新会话里它主动说的第一句话">
          </div>

          <div class="field" v-for="f in paramFields" :key="f.key">
            <label style="display:flex;align-items:center;justify-content:space-between">
              <span>{{ f.label }}：<b style="color:var(--accent)">{{ editing[f.key] === '' || editing[f.key] == null ? '跟随提供商' : editing[f.key] }}</b></span>
              <button v-if="editing[f.key] !== '' && editing[f.key] != null" class="btn sm ghost" @click="editing[f.key] = ''">重置</button>
            </label>
            <fine-range><input type="range" style="width:100%" :min="f.min" :max="f.max" :step="f.step"
                   :value="editing[f.key] === '' || editing[f.key] == null ? f.dft : editing[f.key]"
                   @input="editing[f.key] = Number($event.target.value)"></fine-range>
            <div class="hint">{{ f.hint }}</div>
          </div>

          <div class="field" v-if="editFmt() === 'openai'">
            <label>思考强度（reasoning_effort）</label>
            <select class="select glass-select" v-model="editing.reasoningEffort">
              <option value="">跟随模型默认</option>
              <option value="none">关闭思考</option>
              <option value="minimal">最低</option>
              <option value="low">低</option>
              <option value="medium">中</option>
              <option value="high">高</option>
            </select>
            <div class="hint">这是 OpenAI 兼容格式的 <code>reasoning_effort</code>。换到别的渠道时会自动翻译成那家的等价参数，翻不了的直接丢弃。<b>伙伴无法通过自我修改调整此项</b>。</div>
          </div>

          <div class="field" v-if="editFmt() === 'gemini-native'">
            <label>思考等级（Gemini 原生）</label>
            <select class="select glass-select" v-model="editing.thinkingLevel">
              <option value="">跟随通道默认</option>
              <option value="LOW">LOW · 省 token</option>
              <option value="HIGH">HIGH · 想得更久</option>
            </select>
            <div class="hint">只对 Gemini 原生通道的 3/4 代模型生效（thinkingLevel）；走 OpenAI 兼容层时不会发送。会话里也可以右键顶部栏临时改。</div>
          </div>

          <div class="field" v-if="editFmt() === 'anthropic-native'">
            <label>思考深度（Anthropic 原生）</label>
            <select class="select glass-select" v-model="editing.thinkingDepth">
              <option value="">跟随通道默认</option>
              <option value="low">low · 能省则省</option>
              <option value="medium">medium</option>
              <option value="high">high</option>
              <option value="max">max · 不设上限</option>
            </select>
            <div class="hint">对应 <code>output_config.effort</code>，只对 Anthropic 原生通道生效，且优先于通道设置。会话里右键顶部栏也能临时改。</div>
          </div>

          <div class="field comp-sw-card">
            <label style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
              <b style="color:var(--accent)"><ico name="users" :size="14"/> 会话绑定</b>
              <span class="hint" style="margin:0">勾选 = 该伙伴加入会话（可给导入的会话分配伙伴）</span>
            </label>
            <div style="max-height:180px;overflow:auto;display:flex;flex-direction:column;gap:6px">
              <label v-for="v in convBindings" :key="v.id" style="display:flex;align-items:center;gap:8px;font-size:12.5px;cursor:pointer">
                <input type="checkbox" :checked="v.bound" @change="toggleBind(v, $event.target.checked)" style="accent-color:var(--accent);width:14px;height:14px;flex-shrink:0">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ v.title }}</span>
                <span class="hint" style="margin:0 0 0 auto;flex-shrink:0">{{ v.members }}</span>
              </label>
              <div v-if="!convBindings.length" class="hint">暂无会话</div>
            </div>
          </div>

          <div class="field comp-sw-card">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
              <input type="checkbox" v-model="editing.localTools" style="accent-color:var(--accent);width:15px;height:15px">
              <b style="color:var(--accent)"><ico name="terminal" :size="14"/> 允许使用本地能力</b>
            </label>
            <div class="hint" style="margin-top:6px">开启后，且配置中心「本地能力」总开关打开时，这个伙伴可以执行 PowerShell 命令、读写允许的目录（shell/写入首次使用会向你确认）。</div>
          </div>

          <div class="field comp-sw-card">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
              <input type="checkbox" v-model="editing.canSelfEdit" style="accent-color:var(--accent);width:15px;height:15px">
              <b style="color:var(--accent)"><ico name="sparkle" :size="14"/> 允许自我修改</b>
            </label>
            <div class="hint" style="margin-top:6px">开启后，这个伙伴在聊天中能看到并（按你的要求）修改自己的头像 / 昵称 / 主题色，还能调整自己的温度、Top P、Top K、频率/存在惩罚等推理参数，以及重写自己的系统提示词（改动会真实生效并保存）。</div>
          </div>

          <div class="field comp-sw-card">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-bottom:0">
              <input type="checkbox" v-model="editing.memoryOn" style="accent-color:var(--accent);width:15px;height:15px">
              <b style="color:var(--accent)"><ico name="sparkle" :size="14"/> 千籽草·长期记忆</b>
            </label>
            <div class="hint" style="margin-top:6px">点亮后，这个伙伴每轮对话会先从自己的记忆池里捞出最相关的几段往事（事件卡）放在上下文开头，并按洛伦兹曲线自然遗忘——常被想起的记得久，无人问津的慢慢淡去。需要本机千籽草服务（8082）在线，服务不在时对话照常、只是不想往事。</div>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn" @click="closeEdit">取消</button>
          <button class="btn primary" @click="save">保存</button>
        </div>
      </div>
    </div>

    <!-- 角色主题色编辑弹窗（草稿制：取消不动，确定写回） -->
    <div v-if="colorOpen" class="modal-mask" style="z-index:130" @click.self="colorCancel">
      <div class="modal" style="width:340px">
        <div class="modal-head"><span class="t">角色主题色</span><button class="btn ghost sm" @click="colorCancel"><ico name="x" :size="13"/></button></div>
        <div class="modal-body" style="display:flex;flex-direction:column;gap:12px">
          <div style="display:flex;align-items:center;gap:12px">
            <span :style="{ width: '44px', height: '44px', borderRadius: '12px', background: colorDraft, display: 'inline-block', border: '1px solid var(--border)', flex: 'none' }"></span>
            <input type="color" v-model="colorDraft" style="width:52px;height:38px;padding:2px;border:1px solid var(--border);border-radius:8px;background:var(--bg-2);cursor:pointer;flex:none">
            <input class="input" style="flex:1;font-family:monospace" v-model="colorDraft" placeholder="#5b8cff" spellcheck="false">
          </div>
          <div v-for="ch in ['r','g','b']" :key="ch" style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text-2)">
            <span style="width:16px;font-weight:700">{{ ch.toUpperCase() }}</span>
            <input type="range" min="0" max="255" :value="rgbOf(colorDraft)[ch]" @input="setDraftCh(ch, $event.target.value)" style="flex:1">
            <span style="width:34px;text-align:right;font-variant-numeric:tabular-nums">{{ rgbOf(colorDraft)[ch] }}</span>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <span v-for="p in ['#5b8cff','#7c5cff','#e05c8f','#d8622e','#c9a227','#3aa76d','#4aa8b8','#8a8f9a']" :key="p"
                  @click="colorDraft = p" title="点击使用"
                  :style="{ width: '24px', height: '24px', borderRadius: '7px', background: p, cursor: 'pointer', border: colorDraft && colorDraft.toLowerCase() === p ? '2px solid var(--text)' : '1px solid var(--border)', boxSizing: 'border-box' }"></span>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn" @click="colorCancel">取消</button>
          <button class="btn primary" @click="colorOk">确定</button>
        </div>
      </div>
    </div>

    <!-- 模型能力与调用设置弹窗 -->
    <div v-if="capEdit" class="modal-mask" style="z-index:120" @click.self="capEdit=null">
      <div class="modal" style="width:420px">
        <div class="modal-head"><span class="t">模型能力<i class="cap-which" v-if="capEdit.model"> · {{ capEdit.model }}</i></span><button class="btn ghost sm" @click="capEdit=null"><ico name="x" :size="14"/></button></div>
        <div class="modal-body">
          <div class="cap-pills">
            <span class="cap-pill locked">文本</span>
            <span class="cap-pill" :class="{on: capEdit.vision}" @click="capEdit.vision = !capEdit.vision">视觉</span>
            <span class="cap-pill" :class="{on: capEdit.audio}" @click="capEdit.audio = !capEdit.audio"
                  title="打开后，这个伙伴能收语音消息和视频里的声音（全模态模型才支持；默认跟随模型簇里的「听觉」徽章）">听觉</span>
            <span class="cap-pill" :class="{on: capEdit.tools}" @click="capEdit.tools = !capEdit.tools">工具</span>
          </div>
          <div class="field" style="margin-top:16px">
            <label>调用超时（秒）</label>
            <input class="input" type="number" min="5" max="600" v-model="capEdit.timeout" placeholder="默认 60">
          </div>
          <div class="field">
            <label>最多尝试次数</label>
            <input class="input" type="number" min="1" max="5" v-model="capEdit.retries" placeholder="默认 1">
          </div>

          <template v-if="capIsMain">
          <div class="cap-sep">
            <b>备用模型</b>
            <span class="cs-sub">主力失败时自动切换</span>
            <button class="btn sm" style="margin-left:auto" @click="addChain"><ico name="plus" :size="13"/> 添加</button>
          </div>
          <div v-if="editing.chain.length <= 1" class="cs-empty">暂无备用模型</div>

          <!-- 小全局：一套参数管所有备用，不必每个模型回模型簇单独勾 -->
          <div v-if="editing.chain.length > 1" class="bd-cfg">
            <div class="bd-cfg-h">
              <b>备用统设</b><span>对所有备用生效，单个不另设</span>
            </div>
            <div class="bd-cfg-row">
              <span class="cap-pill bd-p" :class="{on: editing.backupCfg.vision === true, off: editing.backupCfg.vision === false}"
                    @click="bdCycle('vision')">视觉 · {{ bdText('vision') }}</span>
              <span class="cap-pill bd-p" :class="{on: editing.backupCfg.audio === true, off: editing.backupCfg.audio === false}"
                    @click="bdCycle('audio')">听觉 · {{ bdText('audio') }}</span>
              <span class="cap-pill bd-p" :class="{on: editing.backupCfg.tools === true, off: editing.backupCfg.tools === false}"
                    @click="bdCycle('tools')">工具 · {{ bdText('tools') }}</span>
            </div>
            <div class="bd-cfg-row">
              <label class="bd-lab">超时
                <input class="input bd-inp" type="number" min="5" max="600" v-model="editing.backupCfg.timeout" placeholder="跟随">
              </label>
              <label class="bd-lab">重试
                <input class="input bd-inp" type="number" min="1" max="5" v-model="editing.backupCfg.retries" placeholder="跟随">
              </label>
            </div>
          </div>

          <div v-for="(e, i) in editing.chain.slice(1)" :key="i" class="cap-backup">
            <div class="cb-head">
              <span class="chain-tag">备用 {{ i + 1 }}</span>
              <button class="btn sm ghost" @click="removeBackup(i)" title="移除"><ico name="trash" :size="13"/></button>
            </div>
            <div class="mm-step">
              <span class="msn">1</span>
              <select class="select" v-model="e.providerId" @change="e.model = ''">
                <option value="" disabled>自定义名称（簇）</option>
                <option v-for="p in s.providers" :key="p.id" :value="p.id">{{ p.name }}</option>
              </select>
            </div>
            <div class="mm-step">
              <span class="msn">2</span>
              <select class="select" :disabled="!e.providerId" v-model="e.model">
                <option value="">自动（启用首个：{{ provModel(e.providerId) || '无' }}）</option>
                <option v-for="m in provModels(e.providerId)" :key="m" :value="m">{{ m }}</option>
              </select>
            </div>
          </div>
          </template>
          <div v-else class="cap-note">这一行的模型只负责「{{ capEdit.model || '该能力' }}」，超时与重试只对它生效，不改动主模型的备用链。</div>

          <div class="field cap-prompt">
            <label>自定义提示词</label>
            <textarea class="input cp-ta" v-model="capEdit.prompt" rows="3"
              :placeholder="capIsMain
                ? '例如：回答保持简短口语化，不要罗列条目。留空则用默认提示词。'
                : '例如：重点描述画面里的人物动作与表情；图里的台词逐字抄；没有文字就描述场景与氛围。留空则用默认转述提示。'"></textarea>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn primary" @click="capEdit=null">完成</button>
        </div>
      </div>
    </div>
  </div>
  `,
};
