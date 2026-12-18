/* p28 锻造：熔炼多余装备换精铁/魂屑；重铸消耗精铁重随词条，可锁定、可预览、放弃退还 50%
   词条只存 {id,v}，所有文案由 BuffEngine 的 12 条定义反查，保证存档体积与旧档兼容 */
const Forge = {
  tab: 'smelt', selUid: null, locks: [], checks: new Set(), _refresh: null,

  cfg() { return (typeof DB !== 'undefined' && DB.forge) ? DB.forge : null; },
  reforgeCfg() { const c = this.cfg(); return (c && c.reforge) || { base: 20, perRarity: 16, perLock: 12, lockMax: [0, 0, 1, 1, 2, 2], pity: 10, refundPct: 0.5 }; },
  smeltCfg() { const c = this.cfg(); return (c && c.smelt) || { ironBase: [2, 4, 6, 8, 10, 13], ironPerEnh: 0.5, ironPerAffix: 1, soulBase: [0, 0, 1, 1, 2, 3], soulPerAffix: 1, soulPerEnh: 0.25 }; },

  ensure() {
    if (typeof S === 'undefined') return null;
    if (!S.sys || typeof S.sys !== 'object') S.sys = (typeof defaultSys === 'function') ? defaultSys() : { ver: 3, uid: 0, forge: {} };
    if (!S.sys.forge || typeof S.sys.forge !== 'object') S.sys.forge = { iron: 0, soul: 0, pity: 0, abandon: 0, preview: null };
    const f = S.sys.forge;
    for (const k of ['iron', 'soul', 'pity', 'abandon']) if (!Number.isFinite(f[k]) || f[k] < 0) f[k] = 0;
    if (f.preview !== null && typeof f.preview !== 'object') f.preview = null;
    if (f.preview) {
      const p = f.preview;
      if (!p.uid || !Array.isArray(p.new)) f.preview = null;
      else {
        p.old = Array.isArray(p.old) ? p.old.map(a => a ? this.norm(a) : null) : [];
        p.new = p.new.map(a => this.norm(a)).filter(Boolean);
        p.locks = Array.isArray(p.locks) ? p.locks.map(Boolean) : [];
        if (!Number.isFinite(p.cost) || p.cost < 0) p.cost = 0;
        if (!p.new.length) f.preview = null;
      }
    }
    return f;
  },
  norm(a) { return (typeof BuffEngine !== 'undefined' && BuffEngine.affixNorm) ? BuffEngine.affixNorm(a) : null; },
  state() { return this.ensure(); },
  materials() { const f = this.ensure(); return { iron: f.iron, soul: f.soul }; },
  touch() {
    if (typeof touch === 'function') touch();
    // p28：材料/预览必须立即落盘，刷新页面不能丢已支付的精铁
    if (typeof save === 'function') save();
  },

  tplOf(it) { return (it && it.tplId != null) ? eqTpl(it.tplId) : null; },
  affixList(it) { return (it && Array.isArray(it.affixes)) ? it.affixes : []; },
  equippedUid(uid) {
    for (const slot of SLOTS) {
      const it = S.equipped[slot];
      if (it && String(it.uid) === String(uid)) return true;
    }
    return false;
  },
  tradingUid(uid) {
    if (typeof Social === 'undefined' || !Social.trade || !Social.tradeMe) return false;
    try {
      const mine = Social.tradeMe().mine;
      return !!(mine && (mine.items || []).some(x => String(x.uid) === String(uid)));
    } catch (e) { return false; }
  },
  previewUid(uid) {
    const f = this.ensure();
    return !!(f.preview && String(f.preview.uid) === String(uid));
  },

  /* ---------- 熔炼 ---------- */
  smeltValue(it) {
    const tpl = this.tplOf(it);
    if (!tpl) return { iron: 0, soul: 0 };
    const c = this.smeltCfg(), r = clamp(tpl.rarity || 0, 0, 5), n = this.affixList(it).length;
    const iron = Math.max(1, Math.floor((c.ironBase[r] || 0) + (it.enh || 0) * c.ironPerEnh + n * c.ironPerAffix));
    const soul = Math.max(0, Math.floor((c.soulBase[r] || 0) + n * c.soulPerAffix + (it.enh || 0) * c.soulPerEnh));
    return { iron: iron, soul: soul };
  },
  canSmelt(it) {
    if (!it || it.kind !== 'equip' || it.tplId == null) return { ok: false, reason: '不是装备' };
    if (this.equippedUid(it.uid)) return { ok: false, reason: '已装备' };
    if (this.tradingUid(it.uid)) return { ok: false, reason: '交易中' };
    if (this.previewUid(it.uid)) return { ok: false, reason: '有未完成重铸' };
    return { ok: true, reason: '' };
  },
  smelt(uids) {
    const f = this.ensure();
    const list = Array.isArray(uids) ? uids.slice() : [];
    let iron = 0, soul = 0, count = 0;
    for (const uid of list) {
      const idx = S.bag.findIndex(x => x && x.kind === 'equip' && String(x.uid) === String(uid));
      if (idx < 0) continue;
      const it = S.bag[idx];
      const chk = this.canSmelt(it);
      if (!chk.ok) return { ok: false, msg: (this.tplOf(it) || {}).name + '：' + chk.reason };
      const v = this.smeltValue(it);
      iron += v.iron; soul += v.soul; count++;
      S.bag.splice(idx, 1);
      this.checks.delete(String(uid));
    }
    if (!count) return { ok: false, msg: '没有可熔炼的装备' };
    f.iron += iron; f.soul += soul;
    this.touch();
    return { ok: true, iron: iron, soul: soul, count: count };
  },

  /* ---------- 重铸 ---------- */
  lockMax(rarity) {
    const a = this.reforgeCfg().lockMax || [0, 0, 1, 1, 2, 2];
    return a[clamp(rarity || 0, 0, 5)] || 0;
  },
  reforgeCost(it, locks) {
    const tpl = this.tplOf(it);
    if (!tpl) return 0;
    const c = this.reforgeCfg();
    const n = (locks || []).filter(Boolean).length;
    return c.base + c.perRarity * (tpl.rarity || 0) + c.perLock * n;
  },
  reforgeSlots(it) {
    const tpl = this.tplOf(it);
    if (!tpl) return 0;
    const std = (typeof BuffEngine !== 'undefined') ? BuffEngine.affixCount(tpl.rarity || 0) : 0;
    return Math.max(std, this.affixList(it).length);
  },
  canReforge(it) {
    if (!it || it.kind !== 'equip' || it.tplId == null) return { ok: false, reason: '不是装备' };
    if (this.previewUid(it.uid)) return { ok: false, reason: '请先处理当前预览' };
    if (this.tradingUid(it.uid)) return { ok: false, reason: '交易中' };
    const r = this.tplOf(it).rarity || 0;
    if (!this.reforgeSlots(it)) return { ok: false, reason: '该品质没有可重铸词条' };
    if (this.lockMax(r) === 0 && r >= 1) return { ok: true, reason: '' };
    return { ok: true, reason: '' };
  },
  affixValue(def, rarity) {
    if (def.buff) return (def.procBonus || 0) + (rarity >= 4 ? 2 : rarity >= 2 ? 1 : 0);
    return def.value || 0;
  },
  pickByScore(pool, rarity) {
    let best = null, bs = -1;
    for (const d of pool) {
      const sc = (d.minRarity || 1) * 100 + (d.buff ? this.affixValue(d, rarity) : (d.value || 0) * 100);
      if (sc > bs) { bs = sc; best = d; }
    }
    return best;
  },
  /* 预览生成：锁定槽保留，未锁定槽按品质与保底重随，词条 id 不重复 */
  rollForge(oldArr, n, rarity, locks, pity) {
    const defs = BuffEngine.affixDefs.filter(d => (d.minRarity || 1) <= rarity);
    const out = [], used = new Set();
    for (let i = 0; i < n; i++) {
      if (locks[i] && oldArr[i]) {
        out.push({ id: oldArr[i].id, v: oldArr[i].v });
        used.add(oldArr[i].id);
        continue;
      }
      let pool = defs.filter(d => !used.has(d.id));
      if (!pool.length) pool = defs.slice();
      if (pity && oldArr[i]) {
        const curSc = BuffEngine.affixScore(oldArr[i]);
        const good = pool.filter(d => ((d.minRarity || 1) * 100 + (d.buff ? this.affixValue(d, rarity) : (d.value || 0) * 100)) >= curSc);
        if (good.length) pool = good;
      } else if (oldArr[i]) {
        const diff = pool.filter(d => d.id !== oldArr[i].id);
        if (diff.length) pool = diff;
      }
      let d = pool[Math.floor(Rng.next() * pool.length)] || this.pickByScore(pool, rarity);
      if (!d) { if (oldArr[i]) out.push({ id: oldArr[i].id, v: oldArr[i].v }); continue; }
      used.add(d.id);
      out.push({ id: d.id, v: Math.round(this.affixValue(d, rarity) * 1000) / 1000 });
    }
    return out;
  },
  preview(it, locks) {
    const f = this.ensure(), chk = this.canReforge(it);
    if (!chk.ok) return { ok: false, msg: chk.reason };
    if (f.preview) return { ok: false, msg: '请先处理当前预览' };
    const tpl = this.tplOf(it), rarity = tpl.rarity || 0;
    const max = this.lockMax(rarity);
    let lk = Array.isArray(locks) ? locks.map(Boolean) : [];
    while (lk.length < this.reforgeSlots(it)) lk.push(false);
    if (lk.filter(Boolean).length > max) return { ok: false, msg: '该品质最多锁定 ' + max + ' 条' };
    const slots = this.reforgeSlots(it);
    for (let i = 0; i < slots; i++) if (lk[i] && !this.affixList(it)[i]) return { ok: false, msg: '空词条不能锁定' };
    const cost = this.reforgeCost(it, lk);
    if (f.iron < cost) return { ok: false, msg: '精铁不足（需要 ' + cost + '）' };
    const oldArr = this.affixList(it).map(a => this.norm(a)).filter(Boolean);
    while (oldArr.length < slots) oldArr.push(null);
    const usePity = f.pity > 0;
    const rolled = this.rollForge(oldArr, slots, rarity, lk, usePity);
    f.iron -= cost;
    if (usePity) f.pity = 0;
    f.preview = {
      uid: String(it.uid), tplId: it.tplId, old: oldArr, new: rolled,
      locks: lk, cost: cost, pity: usePity ? 1 : 0, ts: Date.now()
    };
    this.touch();
    return { ok: true, preview: f.preview };
  },
  findItem(uid) {
    for (const slot of SLOTS) {
      const it = S.equipped[slot];
      if (it && String(it.uid) === String(uid)) return it;
    }
    return S.bag.find(x => x && x.kind === 'equip' && String(x.uid) === String(uid)) || null;
  },
  adopt() {
    const f = this.ensure(), p = f.preview;
    if (!p) return { ok: false, msg: '没有待处理的重铸' };
    const it = this.findItem(p.uid);
    if (!it) {
      const refund = Math.floor((p.cost || 0) * (this.reforgeCfg().refundPct || 0.5));
      f.iron += refund; f.preview = null; f.abandon = 0;
      this.touch();
      return { ok: false, msg: '装备已不在背包，已退还 ' + refund + ' 精铁' };
    }
    it.affixes = p.new.map(a => this.norm(a)).filter(Boolean);
    f.preview = null; f.abandon = 0;
    this.touch();
    return { ok: true, item: it, affixes: it.affixes };
  },
  abandon() {
    const f = this.ensure(), p = f.preview;
    if (!p) return { ok: false, msg: '没有待处理的重铸' };
    const refund = Math.floor((p.cost || 0) * (this.reforgeCfg().refundPct || 0.5));
    f.iron += refund;
    f.preview = null;
    f.abandon = (f.abandon || 0) + 1;
    let pity = false;
    if (f.abandon >= (this.reforgeCfg().pity || 10)) { f.pity = 1; f.abandon = 0; pity = true; }
    this.touch();
    return { ok: true, refund: refund, pity: pity, abandon: f.abandon };
  },

  /* ---------- 页面 ---------- */
  open(fromHome, fromBag) {
    if (typeof Screens === 'undefined') return;
    /* p57：锻造是覆盖层，不能再 clearUI ——否则会清掉底下的行囊/地图 HUD，
       关闭时无界面可回，直接黑屏 */
    const state = this.ensure();
    const cfg = this.cfg() || { materials: { iron: { name: '精铁' }, soul: { name: '魂屑' } } };
    const body =
      '<div id="forgeMats" style="display:flex;gap:14px;align-items:center;margin-bottom:14px;font-size:23px"></div>' +
      '<div class="tabbar" id="forgeTabs" style="margin-bottom:10px">' +
        '<div class="tab' + (this.tab === 'smelt' ? ' on' : '') + '" data-ft="smelt">熔 炼</div>' +
        '<div class="tab' + (this.tab === 'reforge' ? ' on' : '') + '" data-ft="reforge">重 铸</div>' +
      '</div>' +
      '<div id="forgeBody" style="flex:1;min-height:0;overflow:auto;padding-right:6px"></div>';
    const wrap = sheet('锻 造', '精 铁 与 魂 屑 · 重 铸 词 条', body, {
      parent: fromHome ? 'home' : '',
      /* p57：从行囊进入时只弹掉锻造层，行囊原样保留（覆盖层栈），避免重复渲染或黑屏 */
      onClose: fromBag ? () => {} : () => { if (!fromHome) Screens.bag(false); }
    });
    const mats = wrap.querySelector('#forgeMats');
    const bodyEl = wrap.querySelector('#forgeBody');
    const self = this;
    function matLine() {
      const f = self.ensure();
      mats.innerHTML =
        '<span style="color:' + ((cfg.materials.iron || {}).color || '#cfd8e4') + '">精铁 <b>' + fmt(f.iron) + '</b></span>' +
        '<span style="color:' + ((cfg.materials.soul || {}).color || '#b98cff') + '">魂屑 <b>' + fmt(f.soul) + '</b></span>' +
        '<span style="margin-left:auto;color:#8a7356;font-size:19px">连续放弃 ' + (f.abandon || 0) + '/' + (self.reforgeCfg().pity || 10) + (f.pity ? ' · 保底已触发' : '') + '</span>';
    }
    wrap.querySelector('#forgeTabs').onclick = (e) => {
      const t = e.target.closest('[data-ft]'); if (!t) return;
      Audio2.click(); self.tab = t.dataset.ft; self.locks = [];
      wrap.querySelectorAll('#forgeTabs .tab').forEach(x => x.classList.toggle('on', x.dataset.ft === self.tab));
      render();
    };
    function itemRow(it, withCheck) {
      const tpl = self.tplOf(it);
      const r = RARITY[tpl.rarity] || RARITY[0];
      const row = el('div', 'forge-row');
      row.style.cssText = 'display:flex;align-items:center;gap:12px;padding:10px 12px;border-bottom:1px solid rgba(206,154,80,.14);min-height:88px';
      if (withCheck) {
        const cb = document.createElement('input');
        cb.type = 'checkbox'; cb.checked = self.checks.has(String(it.uid));
        cb.style.cssText = 'width:44px;height:44px;flex:0 0 auto';
        cb.onchange = () => {
          if (cb.checked) self.checks.add(String(it.uid)); else self.checks.delete(String(it.uid));
          render();
        };
        row.appendChild(cb);
      }
      const ic = iconEl('equip', equipIconMeta(tpl), 56);
      ic.style.flex = '0 0 auto'; row.appendChild(ic);
      const tx = el('div', '');
      tx.style.cssText = 'flex:1;min-width:0';
      tx.innerHTML = '<div style="font-size:24px;color:' + r.color + ';white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + tpl.name + (it.enh ? ' <span style="color:#8ee67e">+' + it.enh + '</span>' : '') + '</div>' +
        '<div style="font-size:20px;color:#8a7356">' + r.name + ' · 词条 ' + self.affixList(it).length + ' 条</div>';
      row.appendChild(tx);
      return row;
    }

    function renderSmelt() {
      const f = self.ensure();
      const items = S.bag.filter(x => x && x.kind === 'equip');
      for (const uid of Array.from(self.checks)) {
        if (!items.some(x => String(x.uid) === String(uid))) self.checks.delete(uid);
      }
      bodyEl.innerHTML = '';
      if (!items.length) {
        bodyEl.innerHTML = '<div style="text-align:center;color:#6a5a46;font-size:24px;padding:60px 0">背包里没有可熔炼的装备</div>';
        return;
      }
      const list = el('div', ''); list.style.cssText = 'border:1px solid rgba(206,154,80,.16);border-radius:10px;overflow:hidden';
      items.forEach(it => {
        const row = itemRow(it, true);
        const chk = self.canSmelt(it);
        const v = self.smeltValue(it);
        const out = el('div', '');
        out.style.cssText = 'flex:0 0 150px;text-align:right;font-size:22px;line-height:1.55';
        if (chk.ok) {
          out.innerHTML = '<div style="color:#cfd8e4">精铁 +' + v.iron + '</div>' + (v.soul ? '<div style="color:#b98cff">魂屑 +' + v.soul + '</div>' : '');
          const cb = row.querySelector('input');
          if (cb && !cb.checked) row.style.opacity = '0.95';
        } else {
          out.innerHTML = '<div style="color:#ef5f42">' + chk.reason + '</div>';
          row.style.opacity = '0.45';
          const cb = row.querySelector('input'); if (cb) cb.disabled = true;
        }
        row.appendChild(out);
        list.appendChild(row);
      });
      /* p57：全选 / 取消全选（只勾可熔炼装备），底部计数随勾选实时同步 */
      const okItems = items.filter(it => self.canSmelt(it).ok);
      const allSel = okItems.length > 0 && okItems.every(it => self.checks.has(String(it.uid)));
      const bar = el('div', '');
      bar.style.cssText = 'display:flex;align-items:center;gap:14px;margin-bottom:10px;font-size:20px;color:#b69c78';
      bar.innerHTML = '<span style="flex:1">可熔炼 <b style="color:#f0c478">' + okItems.length + '</b> 件 · 已选 <b style="color:#f0c478">' + self.checks.size + '</b> 件</span>';
      const sa = el('button', 'btn sm ghost', allSel ? '取 消 全 选' : '全 选 可 熔 炼');
      sa.id = 'forgeSelAll';
      sa.style.minWidth = '196px';
      sa.disabled = !okItems.length;
      sa.onclick = () => {
        Audio2.click();
        if (allSel) self.checks.clear();
        else okItems.forEach(it => self.checks.add(String(it.uid)));
        render();
      };
      bar.appendChild(sa);
      bodyEl.appendChild(bar);
      bodyEl.appendChild(list);
      let iron = 0, soul = 0, n = 0;
      for (const uid of self.checks) {
        const it = items.find(x => String(x.uid) === String(uid));
        if (!it) continue;
        const chk = self.canSmelt(it); if (!chk.ok) continue;
        const v = self.smeltValue(it); iron += v.iron; soul += v.soul; n++;
      }
      const foot = el('div', '');
      foot.style.cssText = 'position:sticky;bottom:0;margin-top:14px;padding:14px 16px;background:rgba(12,8,6,.96);border:1px solid rgba(206,154,80,.3);border-radius:10px;display:flex;align-items:center;gap:16px';
      foot.innerHTML = '<div style="flex:1;font-size:21px;color:#e8d8bd">已选 <b>' + n + '</b> 件 · <span style="color:#cfd8e4">精铁 +' + iron + '</span> · <span style="color:#b98cff">魂屑 +' + soul + '</span></div>';
      const btn = el('button', 'btn gold', '熔 炼');
      btn.style.minWidth = '200px';
      btn.disabled = n === 0;
      btn.onclick = () => {
        if (!n) return;
        const rows = [];
        for (const uid of self.checks) {
          const it = items.find(x => String(x.uid) === String(uid));
          if (it && self.canSmelt(it).ok) rows.push(it);
        }
        const total = rows.reduce((a, it) => { const v = self.smeltValue(it); a.iron += v.iron; a.soul += v.soul; return a; }, { iron: 0, soul: 0 });
        Screens.confirm({
          title: '熔 炼 确 认', sub: '装 备 将 永 久 消 失 · 不 返 还 金 币', ok: '确 认 熔 炼', cancel: '再 想 想',
          body: '<div style="font-size:21px;line-height:1.9;max-height:520px;overflow:auto">' +
            rows.map(it => { const t = self.tplOf(it), v = self.smeltValue(it); return '<div style="display:flex;justify-content:space-between;gap:14px"><span style="color:' + RARITY[t.rarity].color + '">' + t.name + (it.enh ? ' +' + it.enh : '') + '</span><span style="color:#cfd8e4">精铁 +' + v.iron + (v.soul ? ' · 魂屑 +' + v.soul : '') + '</span></div>'; }).join('') +
            '<div style="margin-top:14px;padding-top:12px;border-top:1px solid rgba(206,154,80,.3);color:#f0c478">合计：精铁 +' + total.iron + ' · 魂屑 +' + total.soul + '</div></div>',
          onOk: () => {
            const r = self.smelt(Array.from(self.checks));
            if (!r.ok) { toast(r.msg); return; }
            Audio2.magic(); toast('熔炼完成 · 精铁 +' + r.iron + (r.soul ? ' · 魂屑 +' + r.soul : ''));
            self.checks.clear(); self.refresh();
          }
        });
      };
      foot.appendChild(btn);
      bodyEl.appendChild(foot);
    }

    function affixRow(a, lockable, locked, onToggle, idx) {
      const d = el('div', '');
      d.style.cssText = 'display:flex;align-items:center;gap:10px;padding:8px 10px;border-bottom:1px solid rgba(206,154,80,.12);font-size:21px';
      const txt = a ? (BuffEngine.affixText(a) || ('未知词条 ' + a.id)) : '空词条';
      d.innerHTML = '<span style="color:#c58cff;flex:1">' + txt + '</span>';
      if (lockable) {
        const b = el('button', 'btn sm ' + (locked ? 'gold' : 'ghost'), locked ? '已锁定' : '锁定');
        b.style.minWidth = '116px';
        b.onclick = (e) => { e.stopPropagation(); onToggle(idx); };
        d.appendChild(b);
      } else if (locked) {
        d.innerHTML += '<span style="color:#f0c478;font-size:17px">锁定</span>';
      }
      return d;
    }

    function renderPreview(p, item) {
      const box = el('div', '');
      box.style.cssText = 'margin-top:12px;padding:12px;border:1px solid rgba(206,154,80,.3);border-radius:10px;background:rgba(24,16,11,.8)';
      box.innerHTML = '<div style="font-size:23px;color:#f0c478;margin-bottom:6px">未完成重铸 · 已支付 ' + p.cost + ' 精铁' + (p.pity ? ' · 保底' : '') + '</div>' +
        '<div style="font-size:18px;color:#8a7356;margin-bottom:10px">刷新页面不会丢失；放弃退还 ' + Math.floor(p.cost * (self.reforgeCfg().refundPct || 0.5)) + ' 精铁</div>';
      const cols = el('div', '');
      cols.style.cssText = 'display:flex;gap:12px';
      const oldBox = el('div', ''); oldBox.style.cssText = 'flex:1;min-width:0';
      oldBox.innerHTML = '<div style="font-size:19px;color:#8a7356;margin-bottom:4px">当前词条</div>';
      const newBox = el('div', ''); newBox.style.cssText = 'flex:1;min-width:0';
      newBox.innerHTML = '<div style="font-size:19px;color:#8ed178;margin-bottom:4px">预览词条</div>';
      for (let i = 0; i < p.new.length; i++) {
        oldBox.appendChild(affixRow(p.old[i], false, p.locks[i], null, i));
        const nrow = affixRow(p.new[i], false, p.locks[i], null, i);
        const oldId = p.old[i] && p.old[i].id, newId = p.new[i] && p.new[i].id;
        if (p.locks[i]) nrow.style.borderLeft = '3px solid #f0c478';
        else if (oldId !== newId) nrow.style.color = '#8ed178';
        newBox.appendChild(nrow);
      }
      cols.appendChild(oldBox); cols.appendChild(newBox);
      box.appendChild(cols);
      const btns = el('div', '');
      btns.style.cssText = 'display:flex;gap:14px;margin-top:12px';
      const ok = el('button', 'btn gold', '采 用 新 词 条');
      ok.style.flex = '1';
      ok.onclick = () => {
        const r = self.adopt();
        if (!r.ok) { toast(r.msg); }
        else { Audio2.magic(); toast('重铸完成 · 强化 +' + (r.item.enh || 0) + ' 保持不变'); }
        self.refresh();
      };
      const no = el('button', 'btn ghost', '放 弃 · 退 50%');
      no.style.flex = '1';
      no.onclick = () => {
        const r = self.abandon();
        if (!r.ok) { toast(r.msg); return; }
        toast('已放弃 · 退还 ' + r.refund + ' 精铁' + (r.pity ? ' · 保底已触发' : ''));
        self.refresh();
      };
      btns.appendChild(ok); btns.appendChild(no);
      box.appendChild(btns);
      return box;
    }

    function renderReforge() {
      const f = self.ensure();
      bodyEl.innerHTML = '';
      if (f.preview) {
        const it = self.findItem(f.preview.uid);
        bodyEl.appendChild(renderPreview(f.preview, it));
        return;
      }
      const items = S.bag.filter(x => x && x.kind === 'equip' && self.reforgeSlots(x) > 0);
      if (!items.length) {
        bodyEl.innerHTML = '<div style="text-align:center;color:#6a5a46;font-size:24px;padding:60px 0">没有可重铸词条的装备</div>';
        return;
      }
      if (!self.selUid || !items.some(x => String(x.uid) === String(self.selUid))) self.selUid = String(items[0].uid);
      const wrap2 = el('div', '');
      wrap2.style.cssText = 'display:flex;gap:14px;align-items:flex-start';
      const list = el('div', '');
      list.style.cssText = 'flex:0 0 46%;border:1px solid rgba(206,154,80,.16);border-radius:10px;overflow:hidden;max-height:1050px;overflow-y:auto';
      items.forEach(it => {
        const row = itemRow(it, false);
        row.style.cursor = 'pointer';
        if (String(it.uid) === String(self.selUid)) row.style.background = 'rgba(206,154,80,.14)';
        row.onclick = () => { Audio2.click(); self.selUid = String(it.uid); self.locks = []; render(); };
        list.appendChild(row);
      });
      wrap2.appendChild(list);
      const detail = el('div', '');
      detail.style.cssText = 'flex:1;min-width:0;padding:12px;border:1px solid rgba(206,154,80,.22);border-radius:10px;background:rgba(20,13,9,.72)';
      const it = items.find(x => String(x.uid) === String(self.selUid));
      const tpl = self.tplOf(it), rarity = tpl.rarity || 0, slots = self.reforgeSlots(it);
      if (self.locks.length !== slots) self.locks = new Array(slots).fill(false);
      const cur = self.affixList(it);
      const max = self.lockMax(rarity);
      const lockedCount = self.locks.filter(Boolean).length;
      const cost = self.reforgeCost(it, self.locks);
      detail.innerHTML = '<div style="font-size:26px;color:' + RARITY[rarity].color + ';margin-bottom:2px">' + tpl.name + (it.enh ? ' <span style="color:#8ee67e;font-size:20px">+' + it.enh + '</span>' : '') + '</div>' +
        '<div style="font-size:18px;color:#8a7356;margin-bottom:8px">' + RARITY[rarity].name + ' · 可锁 ' + max + ' 条 · 强化等级不变</div>';
      const affBox = el('div', ''); affBox.style.cssText = 'border:1px solid rgba(206,154,80,.14);border-radius:8px;overflow:hidden';
      for (let i = 0; i < slots; i++) {
        affBox.appendChild(affixRow(cur[i], true, self.locks[i], (idx) => {
          if (!cur[idx]) { toast('空词条不能锁定'); return; }
          if (!self.locks[idx] && lockedCount >= max) { toast('该品质最多锁定 ' + max + ' 条'); return; }
          self.locks[idx] = !self.locks[idx];
          Audio2.click(); render();
        }, i));
      }
      detail.appendChild(affBox);
      const info = el('div', '');
      info.style.cssText = 'margin-top:12px;font-size:20px;line-height:1.8;color:#b69c78';
      info.innerHTML = '本次消耗：<span style="color:#cfd8e4">' + cost + ' 精铁</span>（' + self.reforgeCfg().base + ' + ' + self.reforgeCfg().perRarity + '×' + rarity + ' + ' + self.reforgeCfg().perLock + '×' + lockedCount + '）<br>' +
        '连续放弃：' + (f.abandon || 0) + '/' + (self.reforgeCfg().pity || 10) + (f.pity ? ' · <span style="color:#f0c478">下次必出不低于当前品质</span>' : '') + '<br>' +
        '<span style="color:#8a7356;font-size:17px">预览生成后先扣材料，采用才替换词条；放弃退 50%</span>';
      detail.appendChild(info);
      const go = el('button', 'btn gold', '重 铸 预 览 · ' + cost + ' 精铁');
      go.style.cssText = 'width:100%;margin-top:12px;min-height:70px';
      go.disabled = f.iron < cost;
      if (go.disabled) go.textContent = '精铁不足（需要 ' + cost + '）';
      go.onclick = () => {
        const r = self.preview(it, self.locks);
        if (!r.ok) { toast(r.msg); return; }
        Audio2.magic(); render();
      };
      detail.appendChild(go);
      wrap2.appendChild(detail);
      bodyEl.appendChild(wrap2);
    }

    function render() {
      matLine();
      if (self.tab === 'smelt') renderSmelt(); else renderReforge();
    }
    self.refresh = render;
    render();
    return wrap;
  }
};
