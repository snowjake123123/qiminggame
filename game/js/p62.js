/* p62：战斗表现包（纯表现层，不参与任何数值与回合推进）
   1) 装备搭配：按品质 / 强化 / 套装 / 武器类型（剑·枪·弓·法杖）区分
      待机光效、攻击轨迹、命中特效；装备越好越亮，但绘制范围被裁在舞台区，
      绝不遮挡顶部血条与底部操作区。
   2) 状态动画：流血（红滴/斩痕）、中毒（绿泡/毒雾）、麻痹（黄弧/僵直）、
      灼烧、冰冻；怪物给玩家挂负面时同样有动画、图标与跳字。
   3) 增益技能：护盾 / 攻击 / 防御 / 速度 / 回血 的释放光环、地面法阵、
      粒子，持续期间身上有光效，结束消散。
   4) 实时战斗（battle.js）、回合制（tbattle.js）、单机与联机共用本层。
   5) 性能：粒子上限、低画质降级、帧率采样；自动降级保 30fps。

   约定：所有状态图标文字遵循 p60 字号（正文 30 / 次要 28），
         额外粒子统一走 P62._push，硬上限 MAXP；低画质时数量减半。 */
const P62 = {
  version: '20261219p62',
  MAXP: 150,
  LOWP: 64,
  low: false,
  _budget: 150,
  _now: 0,
  _prof: null, _profSig: '',
  _tr: {},
  casts: [],
  fades: [],
  pulses: [],
  vfx: {},
  /* 帧率 / 粒子采样，供本地验收读取 */
  fps: 60, _f0: 0, _fn: 0, _lowRun: 0,
  peak: 0, peakMax: 0, _peakT: 0, frames: 0
};

const P62_WCAT_NAME = { sword: '剑', spear: '枪', bow: '弓', staff: '法杖' };
const P62_COL = {
  shield: '255,211,106', atk: '255,150,95', def: '130,190,255',
  speed: '120,235,220', heal: '140,235,170',
  poison: '130,224,106', burn: '255,140,74', paralyze: '255,224,102',
  bleed: '255,86,76', freeze: '150,220,255'
};

/* ---------- 通用 ---------- */
P62.now = function () { return performance.now() / 1000; };

P62.hexRgb = function (hex) {
  let h = String(hex || '#d9d9df').replace('#', '');
  if (h.length === 3) h = h.split('').map(function (c) { return c + c; }).join('');
  const n = parseInt(h, 16) || 0;
  return ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255);
};
P62.rgba = function (hex, a) {
  if (!hex) return 'rgba(220,220,220,' + a + ')';
  const s = String(hex);
  if (s.indexOf('rgba') === 0) return s;
  if (s.indexOf('rgb(') === 0) return s.replace('rgb(', 'rgba(').replace(')', ',' + a + ')');
  return 'rgba(' + this.hexRgb(s) + ',' + a + ')';
};
/* 七彩品质：用连续色相替代固定色，战斗中始终缓慢流动 */
P62.rainbow = function (t, a) {
  const p = t * 1.25;
  const r = Math.round(210 + 45 * Math.sin(p));
  const g = Math.round(210 + 45 * Math.sin(p + 2.094));
  const b = Math.round(210 + 45 * Math.sin(p + 4.188));
  return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
};
P62.rainbowRgb = function (t) {
  const p = t * 1.25;
  return Math.round(210 + 45 * Math.sin(p)) + ',' +
    Math.round(210 + 45 * Math.sin(p + 2.094)) + ',' +
    Math.round(210 + 45 * Math.sin(p + 4.188));
};

P62.setLow = function (v) {
  this.low = !!v;
  this._budget = this.low ? this.LOWP : this.MAXP;
};
P62.reset = function () {
  this._prof = null; this._profSig = '';
  this._tr = {}; this.casts = []; this.fades = []; this.pulses = []; this.vfx = {};
  this.peak = 0; this.peakMax = 0; this._peakT = 0; this.frames = 0;
  this._f0 = 0; this._fn = 0; this.fps = 60; this._lowRun = 0;
  this.setClip(540, 1590);
  let low = false;
  try { low = (typeof S !== 'undefined' && S.quality === 'low') || (window.innerWidth || 1080) < 900; } catch (e) {}
  this.setLow(low);
};

/* 帧率采样：每 0.5s 结算一次；连续 3 次低于 26fps 自动降级（仅本场） */
P62.frame = function () {
  const now = this.now();
  this.frames++;
  if (!this._f0) { this._f0 = now; this._fn = 0; return; }
  this._fn++;
  const span = now - this._f0;
  if (span >= 0.5) {
    const f = this._fn / span;
    this.fps = Math.round(f * 10) / 10;
    this._f0 = now; this._fn = 0;
    if (f < 26 && !this.low) {
      this._lowRun++;
      if (this._lowRun >= 3) {
        this.setLow(true);
        this._lowRun = 0;
        try { if (typeof toast === 'function') toast('战斗特效已自动降级 · 保持流畅', '#c8b89a'); } catch (e) {}
      }
    } else if (f >= 30) this._lowRun = 0;
  }
  if (now - this._peakT >= 1) {
    if (this.peak > this.peakMax) this.peakMax = this.peak;
    this.peak = 0; this._peakT = now;
  }
};
P62.sample = function (n) {
  if (n > this.peak) this.peak = n;
};
P62.stats = function () {
  return {
    fps: this.fps, peak: this.peakMax, low: this.low,
    budget: this._budget, frames: this.frames,
    casts: this.casts.length, pulses: this.pulses.length
  };
};

/* ---------- 装备画像 ----------
   品质取已装备最高稀有度，强化取最高等级，套装取同套装最大件数；
   武器类型映射到四类演出：剑（含刀/斧）/ 枪 / 弓 / 法杖。 */
P62.wcatOf = function (tpl) {
  if (!tpl) return 'sword';
  let k = 0;
  try { k = typeof weaponKindOf === 'function' ? weaponKindOf(tpl) : 0; } catch (e) { k = 0; }
  if (k === 3) return 'spear';
  if (k === 4) return 'bow';
  if (k === 5) return 'staff';
  return 'sword';
};
P62.heroWcat = function (heroId) {
  return { sheng: 'sword', jin: 'staff', wu: 'bow', li: 'spear' }[heroId] || 'sword';
};
P62.profile = function (opt) {
  opt = opt || {};
  let eq = null;
  try { eq = opt.equipped || ((typeof S !== 'undefined') ? S.equipped : null); } catch (e) { eq = null; }
  let sig = '';
  if (eq && typeof SLOTS !== 'undefined') {
    for (const slot of SLOTS) {
      const it = eq[slot];
      sig += slot + ':' + (it && it.tplId != null ? (it.tplId + '+' + (it.enh || 0)) : '-') + '|';
    }
  }
  if (!opt.force && this._prof && this._profSig === sig) return this._prof;
  let rarity = 0, enh = 0, count = 0, weapon = null;
  const sets = {};
  if (eq && typeof SLOTS !== 'undefined') {
    for (const slot of SLOTS) {
      const it = eq[slot];
      if (!it || it.tplId == null) continue;
      let tpl = null;
      try { tpl = eqTpl(it.tplId); } catch (e) { tpl = null; }
      if (!tpl) continue;
      count++;
      rarity = Math.max(rarity, tpl.rarity || 0);
      enh = Math.max(enh, it.enh || 0);
      if (tpl.setName) sets[tpl.setName] = (sets[tpl.setName] || 0) + 1;
      if (tpl.type === 'weapon') weapon = tpl;
    }
  }
  let setMax = 0;
  for (const k in sets) setMax = Math.max(setMax, sets[k]);
  const wcat = weapon ? this.wcatOf(weapon) : this.heroWcat(opt.heroId || (typeof S !== 'undefined' ? S.hero : 'sheng'));
  let rgb;
  try { rgb = this.hexRgb((typeof RARITY !== 'undefined' && RARITY[rarity]) ? RARITY[rarity].color : '#d9d9df'); }
  catch (e) { rgb = '217,217,223'; }
  const glow = clamp(0.34 + rarity * 0.15 + enh * 0.045 +
    (setMax >= 2 ? 0.12 : 0) + (setMax >= 4 ? 0.12 : 0) + (setMax >= 6 ? 0.2 : 0), 0.3, 1.55);
  const p = {
    rarity: rarity, enh: enh, setMax: setMax, count: count,
    wcat: wcat, wcatName: P62_WCAT_NAME[wcat] || '剑',
    rgb: rgb, color: '#' + this.hexRgb(rgb).split(',').map(function (v) {
      const s = Number(v).toString(16); return s.length < 2 ? '0' + s : s;
    }).join(''),
    glow: glow,
    weaponName: weapon ? weapon.name : ''
  };
  if (!opt.force) { this._prof = p; this._profSig = sig; }
  return p;
};
/* 联机队友 / 对手：服务端不下发完整装备，按角色给一套保守画像 */
P62.memberProfile = function (pid, heroId) {
  try {
    if (typeof TBB !== 'undefined' && pid && TBB.myPid && pid === TBB.myPid) return this.profile();
  } catch (e) {}
  const wcat = this.heroWcat(heroId);
  return {
    rarity: 2, enh: 0, setMax: 0, count: 6, wcat: wcat,
    wcatName: P62_WCAT_NAME[wcat] || '剑', rgb: '120,160,220',
    color: '#78a0dc', glow: 0.62, weaponName: ''
  };
};
/* 战斗坐标：与 battle.js 的站位保持一致，供技能 / 状态特效定位 */
P62.battlePos = function (B) {
  const stageY = 1260;
  const tier = (B && B.monInfo && B.monInfo.tier) || 0;
  const monH = tier >= 3 ? 690 : tier >= 2 ? 590 : tier >= 1 ? 530 : 455;
  return {
    hx: (B && B.heroX) || 300, hy: stageY + 48, hs: 620,
    mx: (B && B.monX) || 778, my: stageY + 34, ms: monH
  };
};

/* ---------- 舞台裁剪：特效不得进入顶部 HUD 与底部操作区 ----------
   实时战斗与回合制站位不同，开场时用 setClip 调整可视舞台范围。 */
P62._clip = [30, 540, 1020, 1050];
P62.setClip = function (y0, y1) {
  this._clip = [30, y0, 1020, Math.max(120, y1 - y0)];
};
P62.clipStage = function (ctx) {
  const c = this._clip || [30, 540, 1020, 1050];
  ctx.beginPath();
  ctx.rect(c[0], c[1], c[2], c[3]);
  ctx.clip();
};

/* ---------- 待机光效 ---------- */
P62.weaponIdle = function (ctx, x, y, s, t, p, low) {
  const a0 = clamp(0.34 + p.glow * 0.34, 0.3, 0.86);
  const col = p.rarity >= 5 ? this.rainbowRgb(t) : p.rgb;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.translate(x, y);
  if (p.wcat === 'sword') {
    ctx.rotate(-0.34 + Math.sin(t * 0.8) * 0.03);
    const len = s * 0.20;
    const g = ctx.createLinearGradient(0, -len, 0, len * 0.25);
    g.addColorStop(0, 'rgba(' + col + ',0)');
    g.addColorStop(0.45, 'rgba(' + col + ',' + (a0 * 0.9) + ')');
    g.addColorStop(1, 'rgba(255,255,255,' + (a0 * 0.7) + ')');
    ctx.strokeStyle = g; ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.moveTo(0, -len); ctx.lineTo(0, len * 0.22); ctx.stroke();
    // 剑格
    ctx.strokeStyle = 'rgba(' + col + ',' + (a0 * 0.8) + ')';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(-9, len * 0.22); ctx.lineTo(9, len * 0.22); ctx.stroke();
    // 下扫的流光
    const k = (t * 0.55) % 1;
    const gy = -len + len * 1.25 * k;
    ctx.fillStyle = 'rgba(255,255,255,' + (a0 * Math.sin(k * Math.PI)) + ')';
    ctx.beginPath(); ctx.arc(0, gy, 2.6, 0, 7); ctx.fill();
  } else if (p.wcat === 'spear') {
    ctx.rotate(-0.5);
    const len = s * 0.24;
    ctx.strokeStyle = 'rgba(' + col + ',' + (a0 * 0.6) + ')';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(0, len * 0.5); ctx.lineTo(0, -len); ctx.stroke();
    // 枪尖
    ctx.fillStyle = 'rgba(' + col + ',' + a0 + ')';
    ctx.beginPath(); ctx.moveTo(0, -len - 16); ctx.lineTo(7, -len + 2); ctx.lineTo(0, -len + 8); ctx.lineTo(-7, -len + 2); ctx.closePath(); ctx.fill();
    const pulse = 0.5 + 0.5 * Math.sin(t * 3.2);
    ctx.fillStyle = 'rgba(255,255,255,' + (a0 * pulse * 0.9) + ')';
    ctx.beginPath(); ctx.arc(0, -len - 8, 2 + pulse * 2.4, 0, 7); ctx.fill();
  } else if (p.wcat === 'bow') {
    const r = s * 0.13;
    ctx.strokeStyle = 'rgba(' + col + ',' + (a0 * 0.85) + ')';
    ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.arc(0, 0, r, -1.15, 1.15); ctx.stroke();
    // 弓弦
    const sx = Math.cos(1.15) * r, sy = Math.sin(1.15) * r;
    ctx.strokeStyle = 'rgba(255,255,255,' + (a0 * 0.4) + ')';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(sx, -sy); ctx.lineTo(sx, sy); ctx.stroke();
    const k = (t * 0.9) % 1;
    ctx.fillStyle = 'rgba(255,255,255,' + (a0 * Math.sin(k * Math.PI)) + ')';
    ctx.beginPath(); ctx.arc(sx, sy - 2 * sy * k, 2.2, 0, 7); ctx.fill();
  } else {
    // 法杖：悬浮法球 + 环绕符文
    const r = s * 0.062;
    const g = ctx.createRadialGradient(0, 0, 1, 0, 0, r * 2.4);
    g.addColorStop(0, 'rgba(255,255,255,' + (a0 * 0.95) + ')');
    g.addColorStop(0.35, 'rgba(' + col + ',' + (a0 * 0.75) + ')');
    g.addColorStop(1, 'rgba(' + col + ',0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, r * 2.4, 0, 7); ctx.fill();
    ctx.strokeStyle = 'rgba(' + col + ',' + (a0 * 0.55) + ')';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(0, r * 1.1); ctx.lineTo(0, s * 0.22); ctx.stroke();
    const n = low ? 2 : 3;
    for (let i = 0; i < n; i++) {
      const an = t * 1.7 + i * Math.PI * 2 / n;
      const rr = r * (1.7 + Math.sin(t * 2 + i) * 0.16);
      ctx.fillStyle = 'rgba(' + col + ',' + (a0 * 0.85) + ')';
      ctx.beginPath(); ctx.arc(Math.cos(an) * rr, Math.sin(an) * rr * 0.55, 2.4, 0, 7); ctx.fill();
    }
  }
  ctx.restore();
};

P62.idle = function (ctx, o) {
  o = o || {};
  const x = o.x, y = o.y, s = o.s || 620, t = o.t || 0;
  const p = o.p || this.profile();
  const low = this.low || o.low;
  if (!p || x == null || y == null) return;
  ctx.save();
  this.clipStage(ctx);
  ctx.globalCompositeOperation = 'lighter';
  const col = p.rarity >= 5 ? this.rainbowRgb(t) : p.rgb;
  const ringR = s * (0.24 + p.rarity * 0.012);
  const ringY = y + 4;
  const pulse = 0.78 + 0.22 * Math.sin(t * 1.8);
  // 品质柔光地环
  if (!low) {
    const g = ctx.createRadialGradient(x, ringY, 4, x, ringY, ringR * 1.15);
    g.addColorStop(0, 'rgba(' + col + ',' + (0.11 * p.glow * pulse) + ')');
    g.addColorStop(0.62, 'rgba(' + col + ',' + (0.05 * p.glow) + ')');
    g.addColorStop(1, 'rgba(' + col + ',0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.ellipse(x, ringY, ringR * 1.15, ringR * 0.27, 0, 0, 7); ctx.fill();
  }
  // 品质刻度：稀有度越高刻度越密
  const tickN = low ? 8 : 8 + p.rarity * 3;
  for (let i = 0; i < tickN; i++) {
    const an = i / tickN * Math.PI * 2 + t * 0.26;
    ctx.globalAlpha = (0.14 + 0.30 * Math.abs(Math.sin(an * 2 + t))) * clamp(p.glow, 0.4, 1.3);
    ctx.fillStyle = 'rgba(' + col + ',.95)';
    const px = x + Math.cos(an) * ringR;
    const py = ringY + Math.sin(an) * ringR * 0.24;
    ctx.beginPath(); ctx.ellipse(px, py, 2.6, 1.1, an, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
  // 套装：2 件单环 / 4 件双环 / 6 件金色六芒
  if (p.setMax >= 2) {
    ctx.strokeStyle = 'rgba(255,214,130,' + (0.16 + 0.12 * Math.sin(t * 1.4)) + ')';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(x, ringY, ringR * 1.06, ringR * 0.26, 0, 0, 7); ctx.stroke();
  }
  if (p.setMax >= 4) {
    ctx.strokeStyle = 'rgba(255,214,130,.14)';
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.ellipse(x, ringY, ringR * 1.24, ringR * 0.31, -t * 0.22, 0, 7); ctx.stroke();
  }
  if (p.setMax >= 6) {
    ctx.save();
    ctx.translate(x, ringY);
    ctx.scale(1, 0.26);
    ctx.rotate(t * 0.18);
    ctx.strokeStyle = 'rgba(255,224,150,' + (0.18 + 0.1 * Math.sin(t * 2)) + ')';
    ctx.lineWidth = 2;
    for (let i = 0; i < 6; i++) {
      const a1 = i / 6 * Math.PI * 2, a2 = a1 + Math.PI * 2 / 3;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a1) * ringR * 1.18, Math.sin(a1) * ringR * 1.18);
      ctx.lineTo(Math.cos(a2) * ringR * 0.94, Math.sin(a2) * ringR * 0.94);
      ctx.stroke();
    }
    ctx.restore();
  }
  // 强化：上升火花数量随等级增长，+7 / +10 额外光柱
  const sparks = Math.min(10, p.enh);
  if (sparks > 0) {
    const n = low ? Math.min(4, sparks) : sparks;
    for (let i = 0; i < n; i++) {
      const k = ((t * 0.32 + i * 0.137) % 1);
      const py = y - k * s * 0.78;
      const px = x + Math.sin(i * 2.7 + t * 1.3 + k * 4) * s * 0.20;
      ctx.globalAlpha = (1 - k) * 0.5;
      ctx.fillStyle = 'rgba(255,236,180,.95)';
      ctx.beginPath(); ctx.arc(px, py, 1.6 + (i % 3) * 0.7, 0, 7); ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (p.enh >= 7) {
      const g2 = ctx.createLinearGradient(x, y - s * 0.9, x, y);
      g2.addColorStop(0, 'rgba(' + col + ',0)');
      g2.addColorStop(0.6, 'rgba(' + col + ',' + (p.enh >= 10 ? 0.12 : 0.07) + ')');
      g2.addColorStop(1, 'rgba(' + col + ',0)');
      ctx.fillStyle = g2;
      const w = s * (p.enh >= 10 ? 0.07 : 0.045);
      ctx.fillRect(x - w / 2, y - s * 0.9, w, s * 0.9);
    }
  }
  // 悬浮兵器与品质光柱由 weaponGlow 在人物之后补画，避免被身体挡住
  ctx.restore();
};

/* 悬浮兵器：画在人物之后（前景层），品质越高越显眼 */
P62.weaponGlow = function (ctx, o) {
  o = o || {};
  const p = o.p || this.profile();
  const low = this.low || o.low;
  if (!p || o.x == null) return;
  if (low && p.rarity < 3) return;
  ctx.save();
  this.clipStage(ctx);
  this.weaponIdle(ctx, o.x + (o.s || 620) * 0.26, o.y - (o.s || 620) * 0.50, (o.s || 620) * 0.82, o.t || 0, p, low);
  ctx.restore();
};

/* ---------- 攻击轨迹 ---------- */
P62.attack = function (ctx, o) {
  o = o || {};
  const p = o.p || this.profile();
  const from = o.from || { x: 0, y: 0 };
  const to = o.to || { x: 0, y: 0 };
  const k = clamp(o.k == null ? 0 : o.k, 0, 1);
  const s = o.scale || 600;
  const col = p.rarity >= 5 ? this.rainbowRgb((o.t || 0)) : p.rgb;
  const crit = !!o.crit;
  ctx.save();
  this.clipStage(ctx);
  if (p.wcat === 'bow') {
    /* 弓：箭矢 + 细密拖尾，命中后箭羽散开 */
    const kk = clamp((k - 0.08) / 0.72, 0, 1);
    if (kk > 0 && kk < 1) {
      const x = from.x + (to.x - from.x) * kk;
      const y = from.y + (to.y - from.y) * kk - Math.sin(kk * Math.PI) * s * 0.08;
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 1; i <= 8; i++) {
        const k2 = Math.max(0, kk - i * 0.04);
        const tx = from.x + (to.x - from.x) * k2;
        const ty = from.y + (to.y - from.y) * k2 - Math.sin(k2 * Math.PI) * s * 0.08;
        ctx.globalAlpha = (1 - i / 9) * 0.36;
        ctx.strokeStyle = 'rgba(' + col + ',.85)';
        ctx.lineWidth = 2.4 - i * 0.18;
        ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(x, y); ctx.stroke();
      }
      ctx.globalAlpha = 1;
      const ang = Math.atan2(to.y - from.y, to.x - from.x);
      ctx.translate(x, y); ctx.rotate(ang);
      ctx.strokeStyle = 'rgba(255,244,214,.95)';
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(-18, 0); ctx.lineTo(16, 0); ctx.stroke();
      ctx.fillStyle = 'rgba(' + col + ',.95)';
      ctx.beginPath(); ctx.moveTo(24, 0); ctx.lineTo(10, -6); ctx.lineTo(10, 6); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(-18, 0); ctx.lineTo(-26, -7); ctx.moveTo(-18, 0); ctx.lineTo(-26, 7); ctx.stroke();
    }
    if (k > 0.74) this.hit(ctx, to.x, to.y, s * 0.18, (k - 0.74) / 0.26, crit, p, 'bow');
  } else if (p.wcat === 'staff') {
    /* 法杖：法球 + 螺旋拖尾，命中处扩散符文环 */
    const kk = clamp((k - 0.06) / 0.72, 0, 1);
    if (kk > 0 && kk < 1) {
      ctx.globalCompositeOperation = 'lighter';
      const wave = Math.sin(kk * Math.PI * 3) * s * 0.035;
      const x = from.x + (to.x - from.x) * kk;
      const y = from.y + (to.y - from.y) * kk - Math.sin(kk * Math.PI) * s * 0.10 + wave;
      for (let i = 1; i <= 10; i++) {
        const k2 = Math.max(0, kk - i * 0.035);
        const tx = from.x + (to.x - from.x) * k2;
        const ty = from.y + (to.y - from.y) * k2 - Math.sin(k2 * Math.PI) * s * 0.10 + Math.sin(k2 * Math.PI * 3) * s * 0.035;
        ctx.globalAlpha = (1 - i / 11) * 0.42;
        ctx.fillStyle = 'rgba(' + col + ',.9)';
        ctx.beginPath(); ctx.arc(tx, ty, 7 - i * 0.5, 0, 7); ctx.fill();
      }
      ctx.globalAlpha = 1;
      const g = ctx.createRadialGradient(x, y, 2, x, y, s * 0.07);
      g.addColorStop(0, 'rgba(255,255,255,.98)');
      g.addColorStop(0.4, 'rgba(' + col + ',.8)');
      g.addColorStop(1, 'rgba(' + col + ',0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, s * 0.07, 0, 7); ctx.fill();
    }
    if (k > 0.74) this.hit(ctx, to.x, to.y, s * 0.20, (k - 0.74) / 0.26, crit, p, 'staff');
  } else if (p.wcat === 'spear') {
    /* 枪：直线突刺，枪尖带穿透环 */
    const kk = clamp((k - 0.16) / 0.62, 0, 1);
    if (kk > 0 && kk < 1) {
      const x = from.x + (to.x - from.x) * kk;
      const y = from.y + (to.y - from.y) * kk;
      ctx.globalCompositeOperation = 'lighter';
      const ang = Math.atan2(to.y - from.y, to.x - from.x);
      ctx.save();
      ctx.translate(x, y); ctx.rotate(ang);
      const g = ctx.createLinearGradient(-s * 0.5, 0, 26, 0);
      g.addColorStop(0, 'rgba(' + col + ',0)');
      g.addColorStop(0.72, 'rgba(' + col + ',' + (0.55 + p.glow * 0.12) + ')');
      g.addColorStop(1, 'rgba(255,255,255,.9)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.moveTo(-s * 0.5, -3); ctx.lineTo(18, -5); ctx.lineTo(30, 0); ctx.lineTo(18, 5); ctx.lineTo(-s * 0.5, 3); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 1.4;
      for (let i = 0; i < 3; i++) {
        ctx.beginPath(); ctx.arc(10, 0, 10 + i * 7, -0.8, 0.8); ctx.stroke();
      }
      ctx.restore();
    }
    if (k > 0.68) this.hit(ctx, to.x, to.y, s * 0.16, (k - 0.68) / 0.32, crit, p, 'spear');
  } else {
    /* 剑：突进刀光弧 + 短残影，暴击双层（残影只留靠近目标的一段，避免拉成激光） */
    const kk = clamp((k - 0.22) / 0.56, 0, 1);
    if (kk > 0 && kk < 1) {
      if (typeof P58 !== 'undefined') P58.slashArc(ctx, to.x, to.y, s * 0.30, kk, col, crit, o.dir == null ? 1 : o.dir);
      ctx.globalCompositeOperation = 'lighter';
      const t0 = 0.52;
      const sx = from.x + (to.x - from.x) * t0, sy = from.y + (to.y - from.y) * t0;
      const a = 0.42 * Math.sin(kk * Math.PI);
      const g = ctx.createLinearGradient(sx, sy, to.x, to.y);
      g.addColorStop(0, 'rgba(' + col + ',0)');
      g.addColorStop(1, 'rgba(' + col + ',' + a + ')');
      ctx.strokeStyle = g;
      ctx.lineWidth = crit ? 9 : 5;
      ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(to.x, to.y); ctx.stroke();
      if (crit) {
        ctx.strokeStyle = 'rgba(255,255,255,' + (a * 0.8) + ')';
        ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.moveTo(sx, sy - 14); ctx.lineTo(to.x, to.y - 14); ctx.stroke();
      }
    }
    if (k > 0.32) this.hit(ctx, to.x, to.y, s * 0.20, clamp((k - 0.32) / 0.5, 0, 1), crit, p, 'sword');
  }
  ctx.restore();
};

/* ---------- 命中 ---------- */
P62.hit = function (ctx, x, y, size, k, crit, p, wcat) {
  if (k <= 0 || k >= 1) return;
  p = p || this.profile();
  const col = p.rarity >= 5 ? this.rainbowRgb(k * 2.6) : p.rgb;
  if (typeof P58 !== 'undefined') P58.hitBurst(ctx, x, y, size, k, col, crit);
  const a = 1 - k;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = a * 0.9;
  // 武器专属碎片：剑=刃片 / 枪=尖刺 / 弓=箭羽 / 法杖=符文
  const n = crit ? 10 : 6;
  for (let i = 0; i < n; i++) {
    const an = (i / n) * Math.PI * 2 + (crit ? 0.4 : 0);
    const r0 = size * (0.2 + k * 0.5);
    const r1 = r0 + size * (0.26 + p.glow * 0.12) * a;
    ctx.strokeStyle = i % 2 ? 'rgba(' + col + ',.85)' : 'rgba(255,246,220,.85)';
    ctx.lineWidth = wcat === 'staff' ? 2 : 3;
    ctx.beginPath();
    if (wcat === 'bow') {
      ctx.moveTo(x + Math.cos(an) * r0, y + Math.sin(an) * r0);
      ctx.lineTo(x + Math.cos(an) * r1, y + Math.sin(an) * r1 * 0.7);
      ctx.moveTo(x + Math.cos(an) * r1, y + Math.sin(an) * r1 * 0.7);
      ctx.lineTo(x + Math.cos(an + 0.3) * r1 * 0.92, y + Math.sin(an + 0.3) * r1 * 0.64);
    } else if (wcat === 'staff') {
      ctx.arc(x + Math.cos(an) * r0, y + Math.sin(an) * r0, 3 + (i % 3), an, an + 2.2);
    } else {
      ctx.moveTo(x + Math.cos(an) * r0, y + Math.sin(an) * r0);
      ctx.lineTo(x + Math.cos(an) * r1, y + Math.sin(an) * r1);
    }
    ctx.stroke();
  }
  ctx.restore();
};

/* ---------- 状态动画 ---------- */
P62.statusKind = function (b) {
  if (!b) return null;
  const id = String(b.id || '').toLowerCase();
  const name = String(b.name || '');
  if (id === 'vbleed' || /bleed|流血/.test(id + name)) return 'bleed';
  if (id === 'poison' || /poison|中毒|毒/.test(id + name)) return 'poison';
  if (id === 'burn' || /burn|灼烧|燃烧|火/.test(id + name)) return 'burn';
  if (id === 'paralysis' || /paralysis|麻痹|眩晕|stun/.test(id + name)) return 'paralyze';
  if (/freeze|frozen|冰冻|冻结/.test(id + name)) return 'freeze';
  return null;
};

P62.statuses = function (ctx, o) {
  o = o || {};
  const list = o.list || [];
  if (!list.length) return;
  const x = o.x, y = o.y, w = o.w || 240, h = o.h || 420, t = o.t || 0;
  const low = this.low || o.low;
  let drawn = 0;
  const maxDraw = low ? 2 : 3;
  ctx.save();
  this.clipStage(ctx);
  for (let idx = 0; idx < list.length && drawn < maxDraw; idx++) {
    const b = list[idx];
    const kind = this.statusKind(b);
    if (!kind) continue;
    drawn++;
    const col = P62_COL[kind] || '220,220,220';
    const ratio = b.ratio == null ? 1 : clamp(b.ratio, 0.15, 1);
    const stacks = Math.max(1, b.stacks || 1);
    const seed = (idx + 1) * 1.73;
    ctx.globalCompositeOperation = 'lighter';
    if (kind === 'bleed') {
      // 斩痕
      const marks = low ? 2 : 3;
      for (let i = 0; i < marks; i++) {
        const sx = x + Math.sin(seed + i * 2.1) * w * 0.32;
        const sy = y - h * (0.30 + i * 0.13);
        const len = w * (0.16 + (i % 3) * 0.05);
        ctx.strokeStyle = 'rgba(' + col + ',' + (0.35 + 0.35 * ratio) + ')';
        ctx.lineWidth = 3.4 - i * 0.5;
        ctx.beginPath();
        ctx.moveTo(sx - len, sy - len * 0.35);
        ctx.lineTo(sx + len * 0.6, sy + len * 0.28);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255,180,160,.35)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(sx - len * 0.9, sy - len * 0.28);
        ctx.lineTo(sx + len * 0.52, sy + len * 0.22);
        ctx.stroke();
      }
      // 滴落
      const drops = low ? 2 : 4;
      for (let i = 0; i < drops; i++) {
        const k = (t * 0.48 + i * 0.19) % 1;
        const dx = x + Math.sin(seed + i * 2.6) * w * 0.34;
        const dy = y - h * 0.24 + k * h * 0.34;
        ctx.globalAlpha = (1 - k) * 0.8 * ratio;
        ctx.fillStyle = 'rgba(' + col + ',.95)';
        ctx.beginPath(); ctx.arc(dx, dy, 2.6 + (i % 3), 0, 7); ctx.fill();
        ctx.beginPath(); ctx.ellipse(dx, dy + 5, 1.5, 3.4, 0, 0, 7); ctx.fill();
      }
      ctx.globalAlpha = 0.20 * ratio;
      ctx.fillStyle = 'rgba(' + col + ',.8)';
      ctx.beginPath(); ctx.ellipse(x, y, w * 0.30, h * 0.018, 0, 0, 7); ctx.fill();
    } else if (kind === 'poison') {
      // 毒雾
      if (!low) {
        const g = ctx.createRadialGradient(x, y - h * 0.34, 4, x, y - h * 0.34, w * 0.55);
        g.addColorStop(0, 'rgba(' + col + ',' + (0.10 * ratio) + ')');
        g.addColorStop(0.65, 'rgba(' + col + ',' + (0.05 * ratio) + ')');
        g.addColorStop(1, 'rgba(' + col + ',0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.ellipse(x, y - h * 0.34, w * 0.55, h * 0.32, 0, 0, 7); ctx.fill();
      }
      const n = (low ? 4 : 8) + Math.min(3, stacks);
      for (let i = 0; i < n; i++) {
        const k = (t * 0.30 + i * 0.127) % 1;
        const bx = x + Math.sin(seed + i * 1.9 + t * 1.2) * w * 0.34;
        const by = y - k * h * 0.62;
        const r = 5 + (i % 4) * 2.4 + Math.sin(t * 2 + i) * 1.4;
        ctx.globalAlpha = (1 - k) * 0.72 * ratio;
        ctx.strokeStyle = 'rgba(' + col + ',.95)';
        ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.arc(bx, by, r, 0, 7); ctx.stroke();
        ctx.globalAlpha = (1 - k) * 0.26 * ratio;
        ctx.fillStyle = 'rgba(' + col + ',.95)';
        ctx.beginPath(); ctx.arc(bx - r * 0.3, by - r * 0.3, r * 0.45, 0, 7); ctx.fill();
      }
    } else if (kind === 'paralyze') {
      // 电弧
      const arcs = low ? 1 : 2 + Math.min(2, stacks);
      for (let i = 0; i < arcs; i++) {
        const flick = 0.35 + 0.65 * Math.abs(Math.sin(t * 11 + i * 2.3));
        ctx.globalAlpha = flick * ratio * 0.85;
        ctx.strokeStyle = 'rgba(' + col + ',.9)';
        ctx.lineWidth = i % 2 ? 1.6 : 2.8;
        ctx.beginPath();
        const sx = x + Math.sin(seed + i * 2.7) * w * 0.30;
        const sy = y - h * (0.28 + (i % 4) * 0.12);
        ctx.moveTo(sx, sy);
        let px = sx, py = sy;
        for (let j = 1; j <= 5; j++) {
          px += (j % 2 ? 1 : -1) * (6 + (i + j) % 7) + Math.sin(t * 18 + j) * 3;
          py -= h * 0.045;
          ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,.85)';
        ctx.beginPath(); ctx.arc(px, py, 2.2, 0, 7); ctx.fill();
      }
      // 僵直：脚下裂纹状黄光
      ctx.globalAlpha = 0.22 * ratio;
      ctx.strokeStyle = 'rgba(' + col + ',.9)';
      ctx.lineWidth = 2;
      for (let i = 0; i < 3; i++) {
        const a = i * 2.1 + seed;
        ctx.beginPath();
        ctx.moveTo(x + Math.cos(a) * w * 0.16, y);
        ctx.lineTo(x + Math.cos(a) * w * 0.34, y + Math.sin(a) * h * 0.03);
        ctx.stroke();
      }
    } else if (kind === 'burn') {
      const n = (low ? 4 : 8) + Math.min(3, stacks);
      for (let i = 0; i < n; i++) {
        const k = (t * 0.85 + i * 0.16) % 1;
        const fx = x + Math.sin(seed + i * 2.3) * w * 0.30;
        const fy = y - k * h * 0.55;
        const r = (9 + (i % 4) * 3.4) * (1 - k * 0.55);
        ctx.globalAlpha = (1 - k) * 0.82 * ratio;
        const g = ctx.createRadialGradient(fx, fy, 1, fx, fy, r);
        g.addColorStop(0, 'rgba(255,246,210,.98)');
        g.addColorStop(0.38, 'rgba(255,168,74,.9)');
        g.addColorStop(1, 'rgba(255,88,36,0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.ellipse(fx, fy, r * 0.7, r * 1.45, 0, 0, 7); ctx.fill();
      }
      ctx.globalAlpha = 0.26 * ratio;
      ctx.fillStyle = 'rgba(255,120,60,.85)';
      ctx.beginPath(); ctx.ellipse(x, y, w * 0.34, h * 0.026, 0, 0, 7); ctx.fill();
    } else if (kind === 'freeze') {
      const n = low ? 2 : 4;
      for (let i = 0; i < n; i++) {
        const cx = x + Math.sin(seed + i * 2.4) * w * 0.32;
        const cy = y - h * (0.10 + (i % 3) * 0.12);
        const r = 7 + (i % 3) * 4;
        ctx.globalAlpha = 0.45 * ratio;
        ctx.fillStyle = 'rgba(' + col + ',.55)';
        ctx.beginPath();
        ctx.moveTo(cx, cy - r); ctx.lineTo(cx + r * 0.55, cy); ctx.lineTo(cx, cy + r); ctx.lineTo(cx - r * 0.55, cy);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = 'rgba(235,250,255,.7)'; ctx.lineWidth = 1.2; ctx.stroke();
      }
      ctx.globalAlpha = 0.14 * ratio;
      ctx.fillStyle = 'rgba(' + col + ',.8)';
      ctx.beginPath(); ctx.ellipse(x, y, w * 0.36, h * 0.03, 0, 0, 7); ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
  ctx.restore();
};

/* ---------- 增益 / 增益技能：释放法阵 + 持续光效 + 消散 ---------- */
P62.buffKind = function (b) {
  if (!b) return null;
  const id = String(b.id || '');
  const name = String(b.name || '');
  const kind = String(b.kind || '');
  if (kind === 'shield' || /shield|护盾|明镜/.test(id + name)) return 'shield';
  if (/speed|haste|疾行|加速|迅捷/.test(id + name)) return 'speed';
  if (/skAtk|战意|攻击提升/.test(id + name) || (kind === 'buff' && /atk/.test(id))) return 'atk';
  if (/skDef|铁壁|防御提升/.test(id + name) || (kind === 'buff' && /def/.test(id))) return 'def';
  if (kind === 'hot' || /regen|再生|回春|生生不息/.test(id + name)) return 'heal';
  return null;
};

P62.diff = function (key, list, now) {
  const tr = this._tr[key] || (this._tr[key] = { ids: {}, meta: {} });
  const seen = {};
  const added = [];
  for (const b of list) {
    if (!b || !b.id) continue;
    seen[b.id] = 1;
    tr.meta[b.id] = { color: b.color || '#e8d8bd', kind: this.buffKind(b) };
    if (!tr.ids[b.id]) {
      tr.ids[b.id] = now;
      added.push(b);
    }
  }
  for (const id in tr.ids) {
    if (!seen[id]) {
      const m = tr.meta[id] || {};
      this.fades.push({ key: key, id: id, at: now, dur: 0.55, color: m.color || '#e8d8bd', kind: m.kind || 'buff' });
      delete tr.ids[id];
      delete tr.meta[id];
    }
  }
  return added;
};

P62.castAt = function (key, kind, x, y, s, color, now) {
  if (!kind) return;
  this.casts.push({ key: key, kind: kind, x: x, y: y, s: s, color: color || '#e8d8bd', at: now, dur: 0.95 });
  if (this.casts.length > 16) this.casts.splice(0, this.casts.length - 16);
};

P62.buffs = function (ctx, o) {
  o = o || {};
  const key = o.key || 'hero';
  const x = o.x, y = o.y, s = o.s || 620, t = o.t || 0;
  const list = o.list || [];
  const now = this.now();
  const low = this.low || o.low;
  const added = this.diff(key, list, now);
  for (const b of added) {
    const k = this.buffKind(b);
    if (k) this.castAt(key, k, x, y, s, b.color, now);
  }
  ctx.save();
  this.clipStage(ctx);
  // 释放法阵
  for (let i = this.casts.length - 1; i >= 0; i--) {
    const c = this.casts[i];
    if (c.key !== key) continue;
    const age = now - c.at;
    /* p63：时钟异常（负年龄）时重置起点，避免在绘制里产生负半径 */
    if (!Number.isFinite(age) || age < 0) { c.at = now; continue; }
    if (age > c.dur) { this.casts.splice(i, 1); continue; }
    this.drawCast(ctx, c, age / c.dur, t, low);
  }
  // 持续光效
  let sustained = 0;
  for (const b of list) {
    const k = this.buffKind(b);
    if (!k) continue;
    sustained++;
    this.drawSustain(ctx, { kind: k, x: x, y: y, s: s, t: t, pool: b.pool, ratio: b.ratio, low: low });
    if (sustained >= (low ? 1 : 2)) break;
  }
  // 消散
  for (let i = this.fades.length - 1; i >= 0; i--) {
    const f = this.fades[i];
    if (f.key !== key) continue;
    const age = now - f.at;
    if (age > f.dur) { this.fades.splice(i, 1); continue; }
    this.drawFade(ctx, f, age / f.dur, x, y, s, t, low);
  }
  ctx.restore();
};

P62.drawCast = function (ctx, c, k, t, low) {
  if (!c) return;
  /* p63：钳制进度与尺寸，任何异常时间戳/坐标都不能让 ellipse 半径变成负数 */
  k = Math.max(0, Math.min(1, Number(k) || 0));
  const col = P62_COL[c.kind] || '255,211,106';
  const x = Number.isFinite(c.x) ? c.x : 540;
  const y = (Number.isFinite(c.y) ? c.y : 1040) + 4;
  const s = Math.max(1, Math.min(2400, Number(c.s) || 120));
  const a = Math.sin(Math.min(1, k) * Math.PI);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  // 地面法阵：快速扩张后收束
  const rr = s * (0.16 + k * 0.22);
  ctx.globalAlpha = a * 0.55;
  ctx.strokeStyle = 'rgba(' + col + ',.9)';
  ctx.lineWidth = 3 * (1 - k * 0.6);
  ctx.beginPath(); ctx.ellipse(x, y, rr, rr * 0.27, 0, 0, 7); ctx.stroke();
  ctx.globalAlpha = a * 0.35;
  ctx.beginPath(); ctx.ellipse(x, y, rr * 0.72, rr * 0.19, 0, 0, 7); ctx.stroke();
  // 法阵刻度
  const n = low ? 8 : 16;
  for (let i = 0; i < n; i++) {
    const an = i / n * Math.PI * 2 + k * 1.4 + t * 0.2;
    ctx.globalAlpha = a * 0.5;
    ctx.fillStyle = 'rgba(' + col + ',.9)';
    ctx.beginPath();
    ctx.ellipse(x + Math.cos(an) * rr, y + Math.sin(an) * rr * 0.27, 3.2, 1.2, an, 0, 7);
    ctx.fill();
  }
  // 上升光柱 / 环
  const g = ctx.createLinearGradient(x, y - s * 0.72, x, y);
  g.addColorStop(0, 'rgba(' + col + ',0)');
  g.addColorStop(0.55, 'rgba(' + col + ',' + (0.12 * a) + ')');
  g.addColorStop(1, 'rgba(' + col + ',' + (0.22 * a) + ')');
  ctx.fillStyle = g;
  const w = s * (c.kind === 'shield' ? 0.30 : 0.18);
  ctx.fillRect(x - w / 2, y - s * 0.72, w, s * 0.72);
  // 上升粒子
  const pn = low ? 5 : 12;
  for (let i = 0; i < pn; i++) {
    const kk = (k + i * 0.11) % 1;
    const px = x + Math.sin(i * 2.3 + c.at) * s * 0.22;
    const py = y - kk * s * 0.62;
    ctx.globalAlpha = (1 - kk) * a * 0.6;
    ctx.fillStyle = 'rgba(255,245,214,.95)';
    ctx.beginPath(); ctx.arc(px, py, 2 + (i % 3), 0, 7); ctx.fill();
  }
  ctx.restore();
};

P62.drawSustain = function (ctx, o) {
  const col = P62_COL[o.kind] || '255,211,106';
  const x = o.x, y = o.y, s = o.s, t = o.t;
  const pulse = 0.6 + 0.4 * Math.sin(t * 2.6);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  if (o.kind === 'shield') {
    // 护盾泡：躯干范围的半透明椭圆，双弧高光
    const cy = y - s * 0.42;
    const rx = s * 0.27, ry = s * 0.36;
    const g = ctx.createRadialGradient(x, cy, s * 0.06, x, cy, rx);
    g.addColorStop(0, 'rgba(' + col + ',0)');
    g.addColorStop(0.72, 'rgba(' + col + ',' + (0.055 * pulse) + ')');
    g.addColorStop(1, 'rgba(' + col + ',' + (0.16 * pulse) + ')');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.ellipse(x, cy, rx, ry, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = 'rgba(' + col + ',' + (0.28 * pulse) + ')';
    ctx.lineWidth = 2;
    for (let i = 0; i < 2; i++) {
      const st = t * 0.9 + i * Math.PI;
      ctx.beginPath(); ctx.ellipse(x, cy, rx * (0.96 - i * 0.06), ry * (0.96 - i * 0.06), 0, st, st + 1.4); ctx.stroke();
    }
  } else if (o.kind === 'atk') {
    // 攻击：脚下与外沿的赤色上升气流
    const n = o.low ? 5 : 10;
    for (let i = 0; i < n; i++) {
      const k = (t * 0.9 + i * 0.13) % 1;
      const px = x + Math.sin(i * 2.2 + t) * s * 0.24;
      const py = y - k * s * 0.56;
      ctx.globalAlpha = (1 - k) * 0.42;
      ctx.strokeStyle = 'rgba(' + col + ',.9)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + 3, py - 16); ctx.stroke();
    }
    ctx.globalAlpha = 0.08 * pulse;
    ctx.fillStyle = 'rgba(' + col + ',.9)';
    ctx.beginPath(); ctx.ellipse(x, y, s * 0.26, s * 0.07, 0, 0, 7); ctx.fill();
  } else if (o.kind === 'def') {
    // 防御：下半身环状石盾虚影
    ctx.globalAlpha = 0.24 * pulse;
    ctx.strokeStyle = 'rgba(' + col + ',.95)';
    ctx.lineWidth = 4;
    const cy = y - s * 0.28;
    for (let i = 0; i < 3; i++) {
      const an = t * 0.5 + i * Math.PI * 2 / 3;
      ctx.beginPath();
      ctx.ellipse(x, cy, s * 0.26, s * 0.10, 0, an, an + 0.9);
      ctx.stroke();
    }
    ctx.globalAlpha = 0.14;
    ctx.fillStyle = 'rgba(' + col + ',.9)';
    ctx.beginPath(); ctx.ellipse(x, y, s * 0.27, s * 0.07, 0, 0, 7); ctx.fill();
  } else if (o.kind === 'speed') {
    // 速度：绕腿的青色风环
    ctx.globalAlpha = 0.30 * pulse;
    ctx.strokeStyle = 'rgba(' + col + ',.95)';
    ctx.lineWidth = 2.2;
    for (let i = 0; i < 2; i++) {
      const an = t * (2.2 + i * 0.7) + i * 2.4;
      const cy = y - s * (0.14 + i * 0.10);
      ctx.beginPath();
      ctx.ellipse(x, cy, s * 0.20, s * 0.055, an * 0.12, an, an + 1.6);
      ctx.stroke();
    }
  } else if (o.kind === 'heal') {
    // 回血：持续上升的绿色光点
    const n = o.low ? 4 : 9;
    for (let i = 0; i < n; i++) {
      const k = (t * 0.55 + i * 0.11) % 1;
      const px = x + Math.sin(i * 1.9 + t * 1.2) * s * 0.22;
      const py = y - k * s * 0.66;
      ctx.globalAlpha = (1 - k) * 0.5 * pulse;
      ctx.fillStyle = 'rgba(' + col + ',.95)';
      ctx.beginPath(); ctx.arc(px, py, 2.2 + (i % 3) * 0.8, 0, 7); ctx.fill();
    }
    ctx.globalAlpha = 0.08 * pulse;
    ctx.fillStyle = 'rgba(' + col + ',.9)';
    ctx.beginPath(); ctx.ellipse(x, y, s * 0.24, s * 0.065, 0, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.restore();
};

P62.drawFade = function (ctx, f, k, x, y, s, t, low) {
  const col = P62_COL[f.kind] || '220,220,220';
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const a = 1 - k;
  const rr = s * (0.30 + k * 0.16);
  ctx.globalAlpha = a * 0.35;
  ctx.strokeStyle = 'rgba(' + col + ',.9)';
  ctx.lineWidth = 2.4 * a;
  ctx.beginPath(); ctx.ellipse(x, y + 4, rr, rr * 0.27, 0, 0, 7); ctx.stroke();
  const n = low ? 3 : 7;
  for (let i = 0; i < n; i++) {
    const an = i / n * Math.PI * 2 + k * 1.2;
    ctx.globalAlpha = a * 0.45;
    ctx.fillStyle = 'rgba(' + col + ',.9)';
    ctx.beginPath();
    ctx.arc(x + Math.cos(an) * rr * 0.9, y + 4 + Math.sin(an) * rr * 0.24 - k * 26, 2.4, 0, 7);
    ctx.fill();
  }
  ctx.restore();
};

/* ---------- DoT 每跳 / 回复脉冲 ---------- */
P62.addPulse = function (x, y, kind) {
  const now = this.now();
  this.pulses.push({ x: x, y: y, kind: kind || 'poison', at: now, dur: 0.5 });
  const cap = this.low ? 18 : 42;
  if (this.pulses.length > cap) this.pulses.splice(0, this.pulses.length - cap);
};
P62.dotPulse = function (x, y, idOrName) {
  const kind = this.statusKind({ id: idOrName, name: idOrName }) || 'poison';
  this.addPulse(x, y, kind);
};
P62.healPulse = function (x, y) { this.addPulse(x, y, 'heal'); };
P62.step = function (dt) {
  const now = this.now();
  for (let i = this.pulses.length - 1; i >= 0; i--) {
    if (now - this.pulses[i].at > this.pulses[i].dur) this.pulses.splice(i, 1);
  }
  if (this.fades.length > 24) this.fades.splice(0, this.fades.length - 24);
  /* 活跃特效数采样（法阵 + 脉冲 + 消散 + 图标），用于本地验收与降级判断 */
  let n = this.casts.length + this.pulses.length + this.fades.length;
  for (const k in this.vfx) n += Object.keys(this.vfx[k]).length;
  this.sample(n);
  this.frame();
};
P62.drawPulses = function (ctx) {
  if (!this.pulses.length) return;
  const now = this.now();
  ctx.save();
  this.clipStage(ctx);
  ctx.globalCompositeOperation = 'lighter';
  /* 同帧最多绘制本档预算内的脉冲，低画质时上限更低 */
  const cap = Math.min(this.pulses.length, this._budget);
  for (let pi = 0; pi < cap; pi++) {
    const p = this.pulses[pi];
    const k = clamp((now - p.at) / p.dur, 0, 1);
    const a = (1 - k) * 0.8;
    const col = P62_COL[p.kind] || '220,220,220';
    if (p.kind === 'heal') {
      ctx.globalAlpha = a;
      ctx.strokeStyle = 'rgba(' + col + ',.95)';
      ctx.lineWidth = 3;
      const r = 8 + k * 20;
      ctx.beginPath();
      ctx.moveTo(p.x - r * 0.3, p.y - r);
      ctx.lineTo(p.x - r * 0.3, p.y - r * 0.2);
      ctx.moveTo(p.x - r, p.y - r * 0.6);
      ctx.lineTo(p.x + r * 0.4, p.y - r * 0.6);
      ctx.stroke();
      continue;
    }
    const n = this.low ? 3 : 7;
    for (let i = 0; i < n; i++) {
      const an = i * 2.1 + p.at;
      const rr = 8 + k * (24 + (i % 4) * 6);
      const px = p.x + Math.cos(an) * rr;
      const py = p.y + Math.sin(an) * rr * 0.65 - k * 18;
      ctx.globalAlpha = a * 0.7;
      ctx.fillStyle = 'rgba(' + col + ',.9)';
      if (p.kind === 'burn') {
        ctx.beginPath(); ctx.ellipse(px, py, 3, 6, 0, 0, 7); ctx.fill();
      } else {
        ctx.beginPath(); ctx.arc(px, py, 2.6 + (i % 3), 0, 7); ctx.fill();
      }
    }
  }
  ctx.globalAlpha = 1;
  ctx.restore();
};

/* ---------- 负面状态（表现层） ----------
   怪物命中玩家时，按怪物档位给一个纯表现负面：图标、跳字、身上动画齐全，
   但不写入 BuffEngine，不改变任何伤害与回合结果（保证 p58–p61 回归不受影响）。 */
/* 物理命中留下的短暂斩痕 / 滴血（纯表现，不参与结算） */
P62.wound = function (key) {
  const now = this.now();
  const m = this.vfx[key] || (this.vfx[key] = {});
  const id = 'vBleed';
  const cur = m[id];
  if (cur && cur.until - now > 1.8) return false;
  m[id] = { id: id, name: '流血', icon: '🩸', color: '#ff5a4a', kind: 'debuff', until: now + 3.2, start: now, dur: 3.2, stacks: 1 };
  return true;
};

P62.monsterDebuff = function (key, tier) {
  tier = tier || 0;
  const chance = tier >= 3 ? 0.22 : tier >= 2 ? 0.17 : tier >= 1 ? 0.12 : 0.08;
  if (Math.random() > chance) return null;
  const now = this.now();
  const m = this.vfx[key] || (this.vfx[key] = {});
  const pool = [
    { id: 'vBleed', name: '流血', icon: '🩸', color: '#ff5a4a', dur: 5 },
    { id: 'vPoison', name: '中毒', icon: '☠', color: '#8ee06a', dur: 6 }
  ];
  const e = pool[Math.floor(Math.random() * pool.length)];
  const cur = m[e.id];
  if (cur && cur.until - now > 1.6) return null;
  m[e.id] = { id: e.id, name: e.name, icon: e.icon, color: e.color, kind: 'debuff', until: now + e.dur, start: now, dur: e.dur, stacks: 1 };
  return e;
};
P62.vfxList = function (key) {
  const now = this.now();
  const m = this.vfx[key];
  const out = [];
  if (!m) return out;
  for (const id in m) {
    const e = m[id];
    const remain = e.until - now;
    if (remain <= 0) { delete m[id]; continue; }
    out.push({
      id: e.id, name: e.name, icon: e.icon, color: e.color, kind: 'debuff',
      stacks: 1, remain: Math.round(remain * 10) / 10, duration: e.dur,
      ratio: clamp(remain / e.dur, 0, 1)
    });
  }
  return out;
};
P62.mergeStatus = function (list, key) {
  const out = (list || []).slice();
  const extra = this.vfxList(key);
  for (const e of extra) {
    let dup = false;
    for (const b of out) { if (b && (b.id === e.id)) { dup = true; break; } }
    if (!dup) out.push(e);
  }
  return out;
};

/* ---------- 技能释放钩子：战技释放瞬间补一层法阵（刷新已有 Buff 时也能看到） ---------- */
P62.onSkill = function (sk, B) {
  if (!sk || !B) return;
  const now = this.now();
  const pos = this.battlePos(B);
  let kind = null;
  if (sk.cat === 'buff' || sk.cat === 'heal') {
    kind = this.buffKind({ id: sk.buffId || '', name: '', kind: sk.cat === 'heal' ? 'hot' : 'buff' });
    if (!kind) kind = sk.cat === 'heal' ? 'heal' : 'atk';
  } else if (sk.cat === 'cleanse') {
    kind = 'heal';
  } else if (sk.cat === 'dmg' && sk.applyBuff) {
    const k2 = this.statusKind({ id: sk.applyBuff, name: sk.applyBuff });
    if (k2) this.addPulse(pos.mx, pos.my - pos.ms * 0.35, k2);
  }
  if (kind) {
    this.castAt('hero', kind, pos.hx, pos.hy, pos.hs, null, now);
    this.healPulse(pos.hx, pos.hy - 40);
  }
};

/* ---------- 联机回合制的 DOM 跳字 ---------- */
P62.tbbFloat = function (text, color, left, top) {
  try {
    if (typeof TBB === 'undefined' || !TBB.root) return;
    const node = document.createElement('div');
    node.className = 'tbx-float hurt';
    node.textContent = text;
    TBB.root.appendChild(node);
    node.style.left = left || '24%'; node.style.top = top || '40%';
    node.style.color = color || '#ff8a6a';
    setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 1200);
  } catch (e) {}
};

/* 兼容：给外部读取武器类型名 */
P62.wcatLabel = function (p) { return (p && p.wcatName) || '剑'; };
