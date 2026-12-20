/* p63：界面与表现打磨（本地版）
   1) 宝箱开箱：主题光柱 + 掉落卡片翻出
   2) 洞窟入口与进入面板统一主题
   3) 倒地尘土/光点、名字变灰、复活渐入
   4) 行囊角色待机呼吸、换装武器与光效区分
   5) 头顶名牌走屏幕坐标，跟随相机不跑到界面顶部 */
const P63 = {
  chestmask: null,
  bagTimer: 0
};

/* ---------- 通用小工具 ---------- */
P63.clamp01 = function (v) { return Math.max(0, Math.min(1, v)); };
P63.icon = function (kind, meta, size) {
  const c = document.createElement('canvas');
  c.width = c.height = size || 64;
  try { Art.drawItem(c.getContext('2d'), kind, meta, size || 64); } catch (e) {}
  return c;
};
P63.sfx = function (name) {
  try { if (typeof Audio2 !== 'undefined' && Audio2[name]) Audio2[name](); } catch (e) {}
};
/* 宝箱主题色：随等级从白 → 绿 → 蓝 → 紫 → 橙 → 彩 */
P63.chestTheme = function (lv) {
  const t = Math.max(1, Math.min(99, Number(lv) || 1));
  const tier = t <= 10 ? 0 : t <= 25 ? 1 : t <= 45 ? 2 : t <= 65 ? 3 : t <= 85 ? 4 : 5;
  const col = ['#cfe0f2', '#8ee67e', '#6fb8ff', '#c58cff', '#ffb45a', '#ff8de0'][tier];
  const col2 = ['#7f95ad', '#3f8a4b', '#2f6199', '#7043a8', '#a3622a', '#a83b86'][tier];
  return { tier: tier, c: col, c2: col2, name: ['素白', '苍绿', '幽蓝', '紫电', '熔金', '虹彩'][tier] };
};
/* 把奖励描述转成卡片数据（图标 + 标题 + 副标题 + 颜色） */
P63.rewardCards = function (r, lv) {
  const cards = [];
  if (!r) return cards;
  if (r.gold) cards.push({ kind: 'gold', meta: {}, label: '金币 +' + fmt(r.gold), color: '#f0c070' });
  if (r.diamond) cards.push({ kind: 'diamond', meta: {}, label: '钻石 +' + fmt(r.diamond), color: '#7fe8ff' });
  (r.potions || []).forEach(function (p) {
    const def = potionDef(p.id || 0);
    cards.push({ kind: 'potion', meta: { id: p.id || 0, color: ['#e8ecf2', '#5fe07a', '#4aa8ff', '#b46cff', '#ff9b45', '#ff6ad5'][p.id || 0] }, label: def.name + ' ×' + (p.count || 1), color: '#8ed178' });
  });
  (r.keys || []).forEach(function (k) {
    cards.push({ kind: 'key', meta: { id: k.id, color: keyColorOf(k.id) }, label: keyLabel(k.id) + ' ×' + (k.count || 1), color: keyColorOf(k.id) });
  });
  (r.equips || []).forEach(function (id) {
    let tpl = null;
    try { tpl = eqTpl(id); } catch (e) {}
    if (!tpl) return;
    cards.push({
      kind: 'equip', meta: equipIconMeta(tpl), label: tpl.name,
      sub: rarityName(tpl.rarity) + (tpl.type === 'weapon' ? ' · ' + WEAPON_KIND_NAME[weaponKindOf(tpl)] : ''),
      color: RARITY[tpl.rarity].color, rarity: tpl.rarity
    });
  });
  (r.items || []).forEach(function (it) {
    if (!it) return;
    if (it.kind === 'equip') {
      let tpl = null;
      try { tpl = eqTpl(it.tplId); } catch (e) {}
      if (!tpl) return;
      cards.push({ kind: 'equip', meta: equipIconMeta(tpl), label: tpl.name, sub: rarityName(tpl.rarity), color: RARITY[tpl.rarity].color, rarity: tpl.rarity });
    } else if (it.kind === 'potion') {
      const def = potionDef(it.id || 0);
      cards.push({ kind: 'potion', meta: { id: it.id || 0, color: ['#e8ecf2', '#5fe07a', '#4aa8ff', '#b46cff', '#ff9b45', '#ff6ad5'][it.id || 0] }, label: def.name + ' ×' + (it.count || 1), color: '#8ed178' });
    } else if (it.kind === 'key') {
      cards.push({ kind: 'key', meta: { id: it.id || 1, color: keyColorOf(it.id || 1) }, label: keyLabel(it.id || 1) + ' ×' + (it.count || 1), color: keyColorOf(it.id || 1) });
    } else if (it.kind === 'chest') {
      cards.push({ kind: 'chest', meta: { level: it.level || 1 }, label: '宝箱 Lv' + (it.level || 1), color: P63.chestTheme(it.level).c });
    } else if (it.kind === 'diamond') {
      cards.push({ kind: 'diamond', meta: {}, label: '钻石 +' + fmt(it.count || 0), color: '#7fe8ff' });
    } else if (it.kind === 'gold') {
      cards.push({ kind: 'gold', meta: {}, label: '金币 +' + fmt(it.count || 0), color: '#f0c070' });
    }
  });
  return cards;
};
function keyColorOf(id) {
  return ({ 1: '#e8ecf2', 2: '#5fe07a', 3: '#4aa8ff', 4: '#b46cff', 5: '#ff9b45', 6: '#ff6ad5' })[id] || '#e8ecf2';
}

/* ---------- 宝箱开箱动画 ---------- */
P63.chestReveal = function (opt) {
  opt = opt || {};
  const ui = document.getElementById('ui');
  if (!ui) return null;
  const lv = Math.max(1, Math.min(99, Number(opt.level) || 1));
  const th = P63.chestTheme(opt.themeLevel != null ? opt.themeLevel : lv);
  const mask = document.createElement('div');
  mask.className = 'p63-chestmask';
  mask.style.setProperty('--p63c', th.c);
  mask.style.setProperty('--p63c2', th.c2);
  mask.innerHTML =
    '<div class="p63-cheststage">' +
      '<div class="p63-beam"></div>' +
      '<div class="p63-rings"></div>' +
      '<div class="p63-rays"></div>' +
      '<div class="p63-sparks" id="p63Sparks"></div>' +
      '<div class="p63-embers" id="p63Embers"></div>' +
      '<div class="p63-flash" id="p63Flash"></div>' +
      '<div class="p63-tierbadge">' + th.name + '<i>' + th.tier + '</i></div>' +
      '<div class="p63-chestwrap" id="p63Chest"><div class="p63-chestglow"></div><div class="p63-chestbox" id="p63ChestBox"></div></div>' +
      '<div class="p63-chesthead"><b>' + (opt.title || '宝 箱 开 启') + '</b><i>' + (opt.sub || ('Lv.' + lv + ' · ' + th.name + '宝箱')) + '</i></div>' +
      '<div class="p63-cards" id="p63Cards"></div>' +
      '<div class="p63-note" id="p63Note"></div>' +
      '<button class="btn gold p63-ok" id="p63Ok">收 下</button>' +
    '</div>';
  Screens.pushOverlay(mask);
  /* p72：开箱层打开时隐藏引导气泡，避免引导压在演出上方 */
  document.body.classList.add('p63-chest-open');
  requestAnimationFrame(function () { mask.classList.add('show'); });
  const box = mask.querySelector('#p63ChestBox');
  box.appendChild(P63.icon('chest', { level: lv, rarity: th.tier }, 300));
  const wrap = mask.querySelector('#p63Chest');
  const cardsEl = mask.querySelector('#p63Cards');
  const noteEl = mask.querySelector('#p63Note');
  const okBtn = mask.querySelector('#p63Ok');
  const cards = opt.cards || [];
  let closed = false;
  let escFn = null;
  const close = function () {
    if (closed) return;
    closed = true;
    if (escFn) Screens.removeEsc(escFn);
    if (P63.chestmask === mask) P63.chestmask = null;
    document.body.classList.remove('p63-chest-open');
    hideLayer(mask);
    /* p67：从覆盖层栈移除本层，避免行囊随后 pop 到已销毁的开箱层 */
    if (!Screens.removeOverlay(mask)) unlockUI();
    if (opt.onClose) { try { opt.onClose(); } catch (e) {} }
  };
  okBtn.onclick = function (e) { e.stopPropagation(); P63.sfx('click'); close(); };
  mask.onclick = function (e) {
    if (e.target === mask) close();
  };
  escFn = Screens.pushEsc(function () { close(); return true; });
  P63.chestmask = mask;

  P63.sfx('gate');
  setTimeout(function () { wrap.classList.add('shake'); }, 60);
  setTimeout(function () {
    wrap.classList.add('open');
    mask.classList.add('openall', 'burst');
    P63.sfx('magic');
    const sparks = mask.querySelector('#p63Sparks');
    if (sparks) {
      for (let i = 0; i < 18; i++) {
        const d = document.createElement('i');
        d.style.setProperty('--a', (i / 18 * 360).toFixed(1) + 'deg');
        d.style.setProperty('--r', (120 + (i % 5) * 26) + 'px');
        d.style.setProperty('--dl', (i % 6) * 40 + 'ms');
        sparks.appendChild(d);
      }
    }
    /* p68：开箱爆闪 + 上升余烬，让演出更有仪式感 */
    const flash = mask.querySelector('#p63Flash');
    if (flash) { flash.classList.add('go'); setTimeout(function () { flash.classList.remove('go'); }, 620); }
    const embers = mask.querySelector('#p63Embers');
    if (embers) {
      for (let i = 0; i < 26; i++) {
        const e = document.createElement('i');
        e.style.setProperty('--x', (Math.random() * 460 - 230).toFixed(0) + 'px');
        e.style.setProperty('--dl', (Math.random() * 500).toFixed(0) + 'ms');
        e.style.setProperty('--du', (1500 + Math.random() * 1400).toFixed(0) + 'ms');
        e.style.setProperty('--sz', (2 + Math.random() * 4).toFixed(1) + 'px');
        embers.appendChild(e);
      }
    }
    /* 高稀有度再补一次金色冲击波 */
    if ((th.tier || 0) >= 4) {
      setTimeout(function () { mask.classList.add('legend'); P63.sfx('levelup'); }, 220);
    }
  }, 700);
  setTimeout(function () {
    if (!cards.length) {
      noteEl.textContent = opt.emptyText || '只有一层薄灰…';
      cardDone();
      return;
    }
    cards.forEach(function (c, i) {
      const d = document.createElement('div');
      d.className = 'p63-card';
      d.style.setProperty('--c', c.color || '#e8d8bd');
      d.style.setProperty('--d', (i * 95) + 'ms');
      const ic = document.createElement('div');
      ic.className = 'p63-cic';
      ic.appendChild(P63.icon(c.kind, c.meta, 96));
      const tx = document.createElement('div');
      tx.className = 'p63-ctx';
      tx.innerHTML = '<b>' + c.label + '</b>' + (c.sub ? '<i>' + c.sub + '</i>' : '');
      const shine = document.createElement('span');
      shine.className = 'p63-shine';
      d.appendChild(ic);
      d.appendChild(tx);
      d.appendChild(shine);
      cardsEl.appendChild(d);
      setTimeout(function () { d.classList.add('in'); if (i < 4) P63.sfx('coin'); }, i * 95 + 30);
    });
    setTimeout(cardDone, cards.length * 95 + 160);
  }, 1020);
  function cardDone() {
    cardsEl.classList.add('done');
    if (opt.note) noteEl.innerHTML = opt.note;
    okBtn.classList.add('show');
  }
  return mask;
};

/* ---------- 洞窟主题面板 ---------- */
P63.caveArch = function (size) {
  const c = document.createElement('canvas');
  c.width = c.height = size || 260;
  const g = c.getContext('2d');
  const s = (size || 260) / 260;
  g.save();
  g.translate(130 * s, 130 * s);
  g.scale(s, s);
  // 背景光晕
  const halo = g.createRadialGradient(0, 0, 10, 0, 0, 128);
  halo.addColorStop(0, 'rgba(150,215,255,.5)');
  halo.addColorStop(0.5, 'rgba(80,150,220,.16)');
  halo.addColorStop(1, 'rgba(20,40,80,0)');
  g.fillStyle = halo;
  g.beginPath(); g.arc(0, 0, 128, 0, 7); g.fill();
  // 拱门主体（石框）
  const arch = function (w, top, bottom, r) {
    g.beginPath();
    g.moveTo(-w, bottom);
    g.lineTo(-w, top + r);
    g.quadraticCurveTo(-w, top, 0, top);
    g.quadraticCurveTo(w, top, w, top + r);
    g.lineTo(w, bottom);
    g.closePath();
  };
  arch(72, -68, 100, 62);
  const stone = g.createLinearGradient(0, -68, 0, 100);
  stone.addColorStop(0, '#4c5563');
  stone.addColorStop(0.55, '#333a46');
  stone.addColorStop(1, '#20252e');
  g.fillStyle = stone;
  g.fill();
  g.strokeStyle = 'rgba(12,16,22,.95)';
  g.lineWidth = 3;
  g.stroke();
  // 门洞
  arch(50, -50, 94, 44);
  const inner = g.createLinearGradient(0, -50, 0, 94);
  inner.addColorStop(0, 'rgba(196,238,255,.55)');
  inner.addColorStop(0.5, 'rgba(80,158,232,.34)');
  inner.addColorStop(1, 'rgba(16,44,80,.1)');
  g.fillStyle = inner;
  g.fill();
  // 门洞边缘高光
  g.strokeStyle = 'rgba(168,222,255,.7)';
  g.lineWidth = 2;
  g.stroke();
  // 拱圈石块
  for (let i = 0; i < 11; i++) {
    const a = Math.PI * (0.06 + i / 10 * 0.88);
    const rx = Math.cos(a) * 62, ry = Math.sin(a) * -74 + 4;
    g.save();
    g.translate(rx, ry);
    g.rotate(a - Math.PI / 2);
    const gg = g.createLinearGradient(-12, -8, 12, 8);
    gg.addColorStop(0, i % 2 ? '#727d8d' : '#5d6675');
    gg.addColorStop(1, '#3a424e');
    g.fillStyle = gg;
    g.strokeStyle = 'rgba(14,18,25,.9)';
    g.lineWidth = 2;
    g.beginPath(); g.rect(-13, -9, 26, 18); g.fill(); g.stroke();
    g.restore();
  }
  // 立柱
  [-70, 70].forEach(function (px, i) {
    const pg = g.createLinearGradient(px - 14, 0, px + 14, 0);
    pg.addColorStop(0, i ? '#59616f' : '#68717f');
    pg.addColorStop(1, '#2f353f');
    g.fillStyle = pg;
    g.strokeStyle = 'rgba(14,18,25,.9)';
    g.lineWidth = 2;
    g.beginPath(); g.rect(px - 13, 52, 26, 52); g.fill(); g.stroke();
    g.fillStyle = 'rgba(120,130,146,.9)';
    g.beginPath(); g.rect(px - 18, 42, 36, 12); g.fill(); g.stroke();
    g.beginPath(); g.rect(px - 17, 102, 34, 8); g.fill(); g.stroke();
  });
  // 门内符文
  g.save();
  g.strokeStyle = 'rgba(214,244,255,.86)';
  g.lineWidth = 2.4;
  g.shadowColor = 'rgba(150,220,255,.9)';
  g.shadowBlur = 12;
  for (let i = 0; i < 3; i++) {
    const yy = -18 + i * 26;
    g.beginPath();
    g.moveTo(-16, yy); g.lineTo(16, yy);
    g.moveTo(0, yy - 7); g.lineTo(0, yy + 7);
    g.moveTo(-9, yy - 4); g.lineTo(9, yy + 4);
    g.stroke();
  }
  g.restore();
  // 地面辉光
  const gl = g.createRadialGradient(0, 112, 4, 0, 112, 84);
  gl.addColorStop(0, 'rgba(178,230,255,.65)');
  gl.addColorStop(1, 'rgba(60,120,190,0)');
  g.fillStyle = gl;
  g.beginPath(); g.ellipse(0, 112, 84, 24, 0, 0, 7); g.fill();
  g.restore();
  return c;
};
/* 洞窟 / 副本进入面板：与地图入口同一套石青色主题 */
P63.cavePanel = function (opt) {
  opt = opt || {};
  const ui = document.getElementById('ui');
  if (!ui) return null;
  const mask = document.createElement('div');
  mask.className = 'p63-cavemask';
  const themeC = opt.color || '#8fd0ff';
  mask.innerHTML =
    '<div class="p63-cavepanel" style="--cc:' + themeC + '">' +
      '<div class="p63-cavex" id="p63CaveX">✕</div>' +
      '<div class="p63-caveart" id="p63CaveArt"></div>' +
      '<div class="p63-cavetitle">' + (opt.title || '洞 窟') + '</div>' +
      '<div class="p63-cavesub">' + (opt.sub || '') + '</div>' +
      '<div class="p63-cavebody">' + (opt.body || '') + '</div>' +
      '<div class="p63-cavecost" id="p63CaveCost"></div>' +
      '<div class="p63-cavebtns">' +
        '<button class="btn ghost" id="p63CaveNo">' + (opt.cancel || '再准备一下') + '</button>' +
        '<button class="btn gold" id="p63CaveYes">' + (opt.ok || '进 入') + '</button>' +
      '</div>' +
    '</div>';
  Screens.pushOverlay(mask);
  /* p72：开箱层打开时隐藏引导气泡，避免引导压在演出上方 */
  document.body.classList.add('p63-chest-open');
  requestAnimationFrame(function () { mask.classList.add('show'); });
  mask.querySelector('#p63CaveArt').appendChild(P63.caveArch(250));
  const cost = mask.querySelector('#p63CaveCost');
  if (opt.cost) {
    const kc = document.createElement('span');
    kc.className = 'p63-keychip';
    kc.appendChild(P63.icon(opt.cost.kind || 'key', { id: opt.cost.id || 1, color: opt.cost.color || themeC }, 44));
    const t = document.createElement('b');
    t.textContent = opt.cost.label || '';
    kc.appendChild(t);
    cost.appendChild(kc);
  }
  if (opt.hint) {
    const h = document.createElement('span');
    h.className = 'p63-cavehint';
    h.innerHTML = opt.hint;
    cost.appendChild(h);
  }
  let closed = false;
  let escFn = null;
  const close = function () {
    if (closed) return;
    closed = true;
    if (escFn) Screens.removeEsc(escFn);
    hideLayer(mask);
    unlockUI();
    if (opt.onClose) { try { opt.onClose(); } catch (e) {} }
  };
  mask.querySelector('#p63CaveX').onclick = function () { P63.sfx('click'); close(); };
  mask.querySelector('#p63CaveNo').onclick = function () { P63.sfx('click'); close(); };
  mask.querySelector('#p63CaveYes').onclick = function (e) {
    e.stopPropagation();
    P63.sfx('gate');
    close();
    if (opt.onOk) { try { opt.onOk(); } catch (err) {} }
  };
  mask.onclick = function (e) { if (e.target === mask) close(); };
  escFn = Screens.pushEsc(function () { close(); return true; });
  mask._p63close = close;
  return mask;
};

/* ---------- 洞窟入口绘制（地图） ---------- */
/* 统一单机洞窟门与联机洞窟入口的画法：石拱 + 旋转符文 + 光柱 + 浮尘 */
P63.drawCaveGate = function (ctx, px, py, opts) {
  opts = opts || {};
  const t = opts.t || 0;
  const cx = px + 60, cy = py + 66;
  const color = opts.color || '#8fd0ff';
  const rgb = opts.rgb || '140,205,255';
  const pulse = 0.5 + Math.sin(t * 2.1) * 0.18;
  ctx.save();
  // 地面光池
  const gl = ctx.createRadialGradient(cx, cy + 42, 4, cx, cy + 42, 78);
  gl.addColorStop(0, 'rgba(' + rgb + ',' + (0.3 + pulse * 0.18).toFixed(2) + ')');
  gl.addColorStop(1, 'rgba(' + rgb + ',0)');
  ctx.fillStyle = gl;
  ctx.beginPath(); ctx.ellipse(cx, cy + 42, 78, 24, 0, 0, 7); ctx.fill();
  // 向上光柱
  const beam = ctx.createLinearGradient(cx, cy - 150, cx, cy + 30);
  beam.addColorStop(0, 'rgba(' + rgb + ',0)');
  beam.addColorStop(0.55, 'rgba(' + rgb + ',' + (0.1 + pulse * 0.08).toFixed(2) + ')');
  beam.addColorStop(1, 'rgba(' + rgb + ',0)');
  ctx.fillStyle = beam;
  ctx.beginPath();
  ctx.moveTo(cx - 26, cy + 26); ctx.lineTo(cx - 42, cy - 146);
  ctx.lineTo(cx + 42, cy - 146); ctx.lineTo(cx + 26, cy + 26);
  ctx.closePath(); ctx.fill();
  // 石拱
  ctx.fillStyle = '#0a0d13';
  ctx.beginPath();
  ctx.moveTo(cx - 38, cy + 36);
  ctx.quadraticCurveTo(cx - 44, cy - 42, cx, cy - 46);
  ctx.quadraticCurveTo(cx + 44, cy - 42, cx + 38, cy + 36);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(' + rgb + ',0.55)';
  ctx.lineWidth = 2.6;
  ctx.stroke();
  // 内部传送光
  const inner = ctx.createRadialGradient(cx, cy - 8, 3, cx, cy - 8, 34);
  inner.addColorStop(0, 'rgba(236,250,255,' + (0.82 + pulse * 0.16).toFixed(2) + ')');
  inner.addColorStop(0.4, 'rgba(' + rgb + ',0.5)');
  inner.addColorStop(1, 'rgba(20,50,90,0)');
  ctx.fillStyle = inner;
  ctx.beginPath(); ctx.ellipse(cx, cy - 8, 27, 31, 0, 0, 7); ctx.fill();
  // 石块拱圈（提亮，保证在暗色地图上能看出石门结构）
  for (let i = 0; i < 9; i++) {
    const a = Math.PI + i / 8 * Math.PI;
    const rx = cx + Math.cos(a) * 40, ry = cy - 10 + Math.sin(a) * 40;
    ctx.save();
    ctx.translate(rx, ry);
    ctx.rotate(a + Math.PI / 2);
    ctx.fillStyle = i % 2 ? 'rgba(126,136,154,.98)' : 'rgba(102,111,128,.98)';
    ctx.strokeStyle = 'rgba(18,22,30,.95)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.rect(-10, -7, 20, 14); ctx.fill(); ctx.stroke();
    ctx.fillStyle = 'rgba(180,190,206,.35)';
    ctx.fillRect(-8, -5, 16, 3);
    ctx.restore();
  }
  // 立柱与底座
  [-39, 39].forEach(function (ox, i) {
    ctx.fillStyle = i ? 'rgba(104,113,130,.98)' : 'rgba(118,127,144,.98)';
    ctx.strokeStyle = 'rgba(18,22,30,.95)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.rect(cx + ox - 10, cy + 2, 20, 36); ctx.fill(); ctx.stroke();
    ctx.fillStyle = 'rgba(150,160,178,.55)';
    ctx.fillRect(cx + ox - 7, cy + 5, 5, 28);
    ctx.fillStyle = 'rgba(120,129,146,.98)';
    ctx.beginPath(); ctx.rect(cx + ox - 14, cy + 34, 28, 9); ctx.fill(); ctx.stroke();
  });
  // 旋转符文环
  ctx.save();
  ctx.translate(cx, cy - 8);
  ctx.rotate(t * 0.5);
  ctx.strokeStyle = 'rgba(' + rgb + ',0.85)';
  ctx.lineWidth = 2.6;
  ctx.setLineDash([8, 9]);
  ctx.beginPath(); ctx.arc(0, 0, 29, 0, Math.PI * 2); ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(' + rgb + ',0.4)';
  ctx.lineWidth = 1.4;
  ctx.beginPath(); ctx.arc(0, 0, 20, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
  // 浮尘光点
  for (let i = 0; i < 6; i++) {
    const ph = (t * 0.45 + i * 0.37) % 1;
    const ang = i * 1.7 + t * 0.6;
    const rr = 18 + (i % 3) * 10;
    const dx = Math.cos(ang) * rr;
    const dy = -ph * 92 - 6;
    ctx.globalAlpha = (1 - ph) * 0.75;
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(cx + dx, cy + dy + 12, 1.6 + (i % 3) * 0.7, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
  // 名牌（两行：名称 + 说明，避免副标题被裁切）
  const label = opts.label || '洞窟入口';
  const sub = opts.sub || '';
  ctx.font = 'bold 18px "Noto Serif CJK SC",serif';
  const wLabel = ctx.measureText(label).width;
  let wSub = 0;
  if (sub) {
    ctx.font = 'bold 14px "Noto Serif CJK SC",serif';
    wSub = ctx.measureText(sub).width;
  }
  const w = Math.max(110, Math.max(wLabel, wSub) + 28);
  const ph = sub ? 46 : 30;
  const ly = py + 108;
  ctx.fillStyle = 'rgba(6,10,16,.86)';
  rrect(ctx, cx - w / 2, ly - 16, w, ph, 8); ctx.fill();
  ctx.strokeStyle = 'rgba(' + rgb + ',0.75)'; ctx.lineWidth = 1.6;
  rrect(ctx, cx - w / 2, ly - 16, w, ph, 8); ctx.stroke();
  ctx.textAlign = 'center';
  ctx.font = 'bold 18px "Noto Serif CJK SC",serif';
  ctx.fillStyle = color;
  ctx.fillText(label, cx, ly + 1);
  if (sub) {
    ctx.font = 'bold 14px "Noto Serif CJK SC",serif';
    ctx.fillStyle = 'rgba(205,224,242,.82)';
    ctx.fillText(sub, cx, ly + 22);
  }
  ctx.restore();
};

/* ---------- 倒地 / 复活表现 ---------- */
/* 倒地：地面灰尘缓缓升起 + 少量金色光点（世界或屏幕坐标，由调用方决定） */
P63.downFx = function (ctx, x, y, s, seed, t) {
  const scale = (s || 160) / 160;
  ctx.save();
  for (let i = 0; i < 7; i++) {
    const ph = (t * 0.5 + i * 0.143 + (seed || 0) * 0.11) % 1;
    const side = i % 2 ? 1 : -1;
    const dx = side * (10 + (i % 4) * 9) * scale + Math.sin(t * 1.6 + i) * 4;
    const dy = -ph * 44 * scale;
    ctx.globalAlpha = (1 - ph) * 0.3;
    ctx.fillStyle = '#a39684';
    ctx.beginPath();
    ctx.ellipse(x + dx, y + dy, (5 + (i % 3) * 3) * scale * (0.6 + ph * 0.7), (3 + (i % 2) * 2) * scale * (0.6 + ph * 0.8), 0, 0, 7);
    ctx.fill();
  }
  for (let i = 0; i < 5; i++) {
    const ph = (t * 0.66 + i * 0.2 + (seed || 0) * 0.07) % 1;
    const a = i * 1.9 + t * 0.7;
    const rr = (14 + (i % 3) * 12) * scale;
    ctx.globalAlpha = (1 - ph) * 0.65;
    ctx.fillStyle = '#ffe0a0';
    ctx.beginPath();
    ctx.arc(x + Math.cos(a) * rr, y - 24 * scale - ph * 54 * scale, (1.6 + (i % 3)) * scale, 0, 7);
    ctx.fill();
  }
  ctx.restore();
};
/* 复活渐入：k=0→1，光柱升起 + 地面光环扩散 */
P63.reviveFx = function (ctx, x, y, s, k) {
  if (k == null || k >= 1) return;
  const scale = (s || 160) / 160;
  const e = P63.clamp01(k);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const ring = 18 + e * 62;
  ctx.globalAlpha = (1 - e) * 0.75;
  ctx.strokeStyle = 'rgba(255,228,160,.9)';
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.ellipse(x, y, ring * scale, ring * 0.34 * scale, 0, 0, 7); ctx.stroke();
  const beam = ctx.createLinearGradient(x, y - 150 * scale, x, y);
  beam.addColorStop(0, 'rgba(255,240,190,0)');
  beam.addColorStop(1, 'rgba(255,236,170,' + ((1 - e) * 0.4).toFixed(2) + ')');
  ctx.fillStyle = beam;
  ctx.beginPath();
  ctx.moveTo(x - 16 * scale, y);
  ctx.lineTo(x - 30 * scale, y - 150 * scale);
  ctx.lineTo(x + 30 * scale, y - 150 * scale);
  ctx.lineTo(x + 16 * scale, y);
  ctx.closePath(); ctx.fill();
  for (let i = 0; i < 9; i++) {
    const a = i * 1.4;
    const rr = (12 + (i % 4) * 10) * scale;
    const ry = y - e * (56 + (i % 5) * 12) * scale;
    ctx.globalAlpha = (1 - e) * 0.85;
    ctx.fillStyle = i % 2 ? '#fff2c8' : '#ffd88a';
    ctx.beginPath(); ctx.arc(x + Math.cos(a) * rr, ry, 2 + (i % 3), 0, 7); ctx.fill();
  }
  ctx.restore();
};

/* ---------- 头顶名牌（屏幕坐标） ---------- */
/* o: {x, headY, view, name, color, mate, bot, down, hp, hpMax, self, used} */
P63.drawNamePlate = function (ctx, o) {
  const view = o.view;
  if (!view) return null;
  const isBot = !!o.bot;
  const self = !!o.self;
  const down = !!o.down;
  const baseColor = down ? '#9a9288' : (o.color || '#e8d8bd');
  const tagH = isBot && !self ? 28 : 34;
  const label = (self ? '你 · ' : '') + (o.name || '玩家') + (isBot ? ' · Lv.' + (o.level || 1) : '');
  ctx.save();
  ctx.font = (isBot && !self ? 'bold 14px ' : 'bold 16px ') + '"Noto Serif CJK SC",serif';
  const w = Math.max(ctx.measureText(label).width + (isBot && !self ? 16 : 22), self ? 110 : 96);
  const minY = (view.vy != null ? view.vy : 150) + 8;
  const maxY = (view.vy != null ? view.vy : 150) + (view.vh != null ? view.vh : 1446) - tagH - 8;
  let x = o.x;
  let y = o.headY - tagH - 6;
  if (y < minY) y = minY;
  if (y > maxY) y = maxY;
  const used = o.used || [];
  const clash = function (tx, ty) {
    const l = tx - w / 2, r = tx + w / 2, b = ty + tagH;
    return used.some(function (u) { return !(r < u.l || l > u.r || b < u.t || ty > u.b); });
  };
  let tries = 0;
  while (clash(x, y) && tries < 5) {
    tries++;
    y -= tagH + 3;
    if (y < minY) {
      y = Math.min(maxY, o.headY - tagH - 6 + tries * (tagH + 3));
      x += (tries % 2 ? 1 : -1) * (w * 0.55);
    }
  }
  x = Math.max(w / 2 + 8, Math.min(1080 - w / 2 - 8, x));
  y = Math.max(minY, Math.min(maxY, y));
  used.push({ l: x - w / 2, r: x + w / 2, t: y, b: y + tagH });
  ctx.fillStyle = down ? 'rgba(14,12,10,.72)' : 'rgba(8,6,4,.8)';
  rrect(ctx, x - w / 2, y, w, tagH, 7); ctx.fill();
  if (self) {
    ctx.strokeStyle = 'rgba(255,228,160,.7)'; ctx.lineWidth = 1.6;
    rrect(ctx, x - w / 2, y, w, tagH, 7); ctx.stroke();
  }
  ctx.fillStyle = down ? baseColor : (self ? '#ffe6b0' : (o.mate ? '#ffd88a' : baseColor));
  ctx.textAlign = 'center';
  ctx.fillText((o.mate && !self ? '◆ ' : '') + label, x, y + (isBot && !self ? 19 : 23));
  const ratio = Math.max(0, Math.min(1, (o.hp || 0) / Math.max(1, o.hpMax || 1)));
  ctx.fillStyle = 'rgba(0,0,0,.6)';
  ctx.fillRect(x - w / 2 + 8, y + tagH - 8, w - 16, 7);
  ctx.fillStyle = down ? '#7a2a22' : (ratio > 0.4 ? '#5fd07a' : '#e8b03c');
  ctx.fillRect(x - w / 2 + 9, y + tagH - 7, (w - 18) * ratio, 5);
  ctx.restore();
  return { x: x, y: y, w: w, h: tagH };
};

/* ---------- 行囊角色动画 ---------- */
P63.weaponVisual = function () {
  const w = (typeof S !== 'undefined' && S.equipped) ? S.equipped.weapon : null;
  if (!w) return null;
  let tpl = null;
  try { tpl = eqTpl(w.tplId); } catch (e) { return null; }
  if (!tpl) return null;
  const kind = weaponKindOf(tpl);
  const colors = ['#cfd8e6', '#7ce08a', '#63b6ff', '#b57cff', '#ff9f45', '#ff6ad5'];
  const glow = ['rgba(190,210,235,.5)', 'rgba(110,225,140,.5)', 'rgba(90,175,255,.55)', 'rgba(185,120,255,.55)', 'rgba(255,160,70,.55)', 'rgba(255,110,215,.55)'][tpl.rarity] || 'rgba(200,180,140,.4)';
  return { tpl: tpl, kind: kind, color: colors[tpl.rarity] || '#cfd8e6', glow: glow, enh: w.enh || 0, rarity: tpl.rarity };
};
/* p82：行囊展示态 —— 只做待机/持握/光效，不做攻击轨迹 */
P63.BAG_HOLD = ['blade', 'blade', 'axe', 'spear', 'bow', 'staff'];
P63.bagLowFx = function () {
  return typeof S !== 'undefined' && S.quality === 'low';
};
P63.bagHeroState = function () {
  const equipped = (typeof S !== 'undefined' && S.equipped) ? S.equipped : {};
  const slots = ['weapon', 'armor', 'helmet', 'shoe', 'necklace', 'ring'];
  let maxRarity = 0, enhMax = 0, pieces = 0, weight = 0, topColor = '#cfd8e6';
  for (const slot of slots) {
    const it = equipped[slot];
    if (!it || it.tplId == null) continue;
    let tpl = null;
    try { tpl = eqTpl(it.tplId); } catch (e) { continue; }
    if (!tpl) continue;
    pieces++;
    const r = Number(tpl.rarity) || 0;
    if (r >= maxRarity) {
      maxRarity = r;
      topColor = (typeof RARITY !== 'undefined' && RARITY[r] && RARITY[r].color) || topColor;
    }
    enhMax = Math.max(enhMax, Number(it.enh) || 0);
    if (slot === 'armor') weight += 1;
    if (slot === 'helmet' || slot === 'shoe') weight += 0.4;
  }
  let best = null;
  try {
    const sets = (typeof equipSetCounts === 'function') ? equipSetCounts() : [];
    best = sets.sort(function (a, b) { return b.count - a.count; })[0] || null;
  } catch (e) { best = null; }
  const wv = P63.weaponVisual();
  const heroId = (typeof S !== 'undefined' && S.hero) || 'sheng';
  const power = Math.max(0, Math.min(1, maxRarity / 5 * 0.78 + enhMax / 10 * 0.22));
  return {
    heroId: heroId, wv: wv, maxRarity: maxRarity, enhMax: enhMax, pieces: pieces,
    weight: weight, power: power, set: best, topColor: topColor,
    sig: [heroId, wv ? (wv.tpl.id + ':' + wv.enh + ':' + wv.kind) : '-', maxRarity, enhMax, best ? best.name + best.count : '-'].join('|')
  };
};
P63.setHue = function (name) {
  let h = 0;
  const s = String(name || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
  return h;
};
P63.hexSVG = function (color) {
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const a = -Math.PI / 2 + i * Math.PI / 3;
    pts.push((100 + Math.cos(a) * 86).toFixed(1) + ',' + (100 + Math.sin(a) * 86).toFixed(1));
  }
  return '<svg viewBox="0 0 200 200" aria-hidden="true">' +
    '<polygon points="' + pts.join(' ') + '" fill="none" stroke="' + color + '" stroke-width="1.4" opacity=".55"/>' +
    '<polygon points="' + pts.filter(function (_, i) { return i % 2 === 0; }).join(' ') + '" fill="none" stroke="' + color + '" stroke-width="1.1" opacity=".38"/>' +
    '<polygon points="' + pts.filter(function (_, i) { return i % 2 === 1; }).join(' ') + '" fill="none" stroke="' + color + '" stroke-width="1.1" opacity=".38"/>' +
    '</svg>';
};
P63.bagHero = function (wrap) {
  if (!wrap) return;
  const hero = wrap.querySelector('.bag-hero');
  if (!hero) return;
  const img = wrap.querySelector('#bagHeroImg');
  const fb = wrap.querySelector('#bagHeroFallback');
  const low = P63.bagLowFx();
  hero.classList.add('p82-baghero');
  if (low) hero.classList.add('p82-low');
  [img, fb].forEach(function (node) {
    if (!node) return;
    node.classList.add('p63-breathe', 'p82-idle');
  });
  let aura = hero.querySelector('.p82-aura');
  if (!aura) { aura = document.createElement('div'); aura.className = 'p82-aura'; hero.insertBefore(aura, hero.firstChild); }
  let ring = hero.querySelector('.p82-setring');
  if (!ring) { ring = document.createElement('div'); ring.className = 'p82-setring'; hero.appendChild(ring); }
  let hex = hero.querySelector('.p82-hex');
  if (!hex) { hex = document.createElement('div'); hex.className = 'p82-hex'; hero.appendChild(hex); }
  let sparks = hero.querySelector('.p82-sparks');
  if (!sparks) { sparks = document.createElement('div'); sparks.className = 'p82-sparks'; hero.appendChild(sparks); }
  let weap = hero.querySelector('.p82-wpn');
  if (!weap) {
    weap = document.createElement('div');
    weap.className = 'p82-wpn';
    weap.innerHTML = '<i class="p82-trail"></i><div class="p82-wpbox"></div>';
    hero.appendChild(weap);
  }
  let setTag = hero.querySelector('.p82-settag');
  if (!setTag) { setTag = document.createElement('div'); setTag.className = 'p82-settag'; hero.appendChild(setTag); }
  let lastSig = '';
  const refresh = function (force) {
    if (!hero.isConnected) return;
    const st = P63.bagHeroState();
    const changed = st.sig !== lastSig;
    if (!changed && !force) return;
    lastSig = st.sig;
    const hold = st.wv ? (P63.BAG_HOLD[st.wv.kind] || 'blade') : 'none';
    const setIdle = function (id) {
      ['sheng', 'jin', 'wu', 'li'].forEach(function (h) { hero.classList.remove('p82-h-' + h); });
      hero.classList.add('p82-h-' + (id || 'sheng'));
    };
    setIdle(st.heroId);
    hero.classList.remove('p82-r0', 'p82-r1', 'p82-r2', 'p82-r3', 'p82-r4', 'p82-r5');
    hero.classList.add('p82-r' + Math.max(0, Math.min(5, st.maxRarity)));
    hero.className = hero.className.replace(/\bp82-hold-\w+\b/g, '').trim();
    hero.classList.add('p82-hold-' + hold);
    hero.style.setProperty('--p82-power', st.power.toFixed(2));
    /* 角色基础待机节奏 + 装备重量/品质微调，低画质统一放慢减负 */
    const base = { sheng: 4.2, jin: 3.5, wu: 3.1, li: 4.8 }[st.heroId] || 4.2;
    const dur = base + st.weight * 0.35 - st.maxRarity * 0.08 + (low ? 0.6 : 0);
    const amp = 3 + st.power * 5 + (low ? -1 : 0);
    hero.style.setProperty('--p82-idle-dur', Math.max(2.6, dur).toFixed(2) + 's');
    hero.style.setProperty('--p82-idle-amp', amp.toFixed(1) + 'px');
    hero.style.setProperty('--p82-idle-rot', (0.6 + st.power * 1.2).toFixed(2) + 'deg');
    /* 品质光效 */
    const v = st.wv;
    if (v) {
      aura.style.opacity = (0.45 + Math.min(5, v.rarity) * 0.11).toFixed(2);
      aura.style.background = 'radial-gradient(circle at 50% 64%,' + v.glow + ',rgba(20,14,9,0) 70%)';
      aura.dataset.rarity = String(v.rarity);
    } else {
      aura.style.opacity = st.maxRarity > 0 ? '0.55' : '0';
      aura.style.background = 'radial-gradient(circle at 50% 64%,' + st.topColor + '44,transparent 70%)';
    }
    /* 套装环 / 六芒 */
    const setN = st.set ? st.set.count : 0;
    const hue = P63.setHue(st.set ? st.set.name : '');
    ring.style.opacity = setN >= 2 ? '1' : '0';
    ring.style.setProperty('--set-c', 'hsl(' + hue + ' 70% 66%)');
    hex.style.opacity = setN >= 4 ? '1' : '0';
    hex.innerHTML = setN >= 4 ? P63.hexSVG('hsl(' + hue + ' 70% 70%)') : '';
    hero.classList.toggle('p82-hexspin', setN >= 6);
    setTag.style.opacity = setN >= 2 ? '1' : '0';
    setTag.style.color = 'hsl(' + hue + ' 72% 72%)';
    setTag.innerHTML = setN >= 2 ? (st.set.name + '套 · ' + setN + ' 件' + (setN >= 6 ? ' · 六芒共鸣' : setN >= 4 ? ' · 套装环' : '')) : '';
    /* 强化火花 / 武器拖尾：低画质直接减载 */
    sparks.innerHTML = '';
    const sparkN = low || st.maxRarity < 2 ? 0 : Math.min(16, Math.round(st.maxRarity * 2.2 + st.enhMax * 0.9));
    for (let i = 0; i < sparkN; i++) {
      const s = document.createElement('i');
      s.style.left = (28 + Math.random() * 44).toFixed(1) + '%';
      s.style.bottom = (8 + Math.random() * 52).toFixed(1) + '%';
      s.style.animationDelay = (-Math.random() * 3.2).toFixed(2) + 's';
      s.style.animationDuration = (1.6 + Math.random() * 1.8).toFixed(2) + 's';
      s.style.setProperty('--sx', (Math.random() * 26 - 13).toFixed(1) + 'px');
      sparks.appendChild(s);
    }
    weap.classList.toggle('p82-trailon', !low && !!v && v.rarity >= 3);
    weap.style.setProperty('--trail-c', v ? v.color : 'rgba(200,180,140,.5)');
    weap.className = weap.className.replace(/\bp82-w\d+\b/g, '').trim();
    weap.classList.add('p82-w' + (v ? v.kind : 0));
    const box = weap.querySelector('.p82-wpbox');
    box.innerHTML = '';
    if (!v) {
      box.innerHTML = '<div class="p63-wpnone">未装备武器</div>';
    } else {
      const cv = P63.icon('equip', equipIconMeta(v.tpl), 110);
      box.appendChild(cv);
      const tag = document.createElement('div');
      tag.className = 'p63-wptag';
      tag.style.color = v.color;
      tag.innerHTML = '<b>' + WEAPON_KIND_NAME[v.kind] + '</b>' + (v.enh ? '<i>+' + v.enh + '</i>' : '');
      box.appendChild(tag);
    }
    if (changed) {
      hero.classList.remove('p82-swap');
      void hero.offsetWidth;
      hero.classList.add('p82-swap');
      setTimeout(function () { if (hero.classList) hero.classList.remove('p82-swap'); }, 480);
    }
  };
  refresh(true);
  const onDocClick = function (e) {
    if (!hero.isConnected) { document.removeEventListener('click', onDocClick); return; }
    if (!e.target || !e.target.closest) return;
    if (!e.target.closest('#mdFoot .btn, .bag-slot, #equipBest, .bag-actions .btn')) return;
    setTimeout(function () { refresh(true); }, 90);
  };
  document.addEventListener('click', onDocClick);
};

/* 供地图 / 回合制复用：倒地名字统一变灰 */
P63.downNameColor = '#9a9288';
