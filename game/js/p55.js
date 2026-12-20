/* p55：NPC 与地图细节视觉升级
   - 规格：/trae/shared/.../npc-map-redesign（1080×1920 设计稿）
   - NPC：648×940 半身立绘、508 身份牌、984×648 对话框；地图令牌 116×146 三态
   - 地图：120 网格、主题材质与氛围、统一交互标记、前景遮挡
   - HUD：顶部楼层牌 + 76 工具位、底部 1032×300 面板；商店 960×1424
   说明：不改变寻路 / 战斗 / 组队 / 洞窟逻辑，仅替换绘制与面板样式。 */
const P55 = {
  key: null, fg: [], promptEl: null, threatEl: null, promptTxt: '', threatTxt: '',
  sold: {}, texReady: {}, version: (typeof window !== 'undefined' && window.QM_BUILD) ? String(window.QM_BUILD) : '20261219p58'
};

/* ---------- 主题：四档样板（1/20/40/60 层）与其余六层 ---------- */
const P55_THEMES = [
  { tex: 'tex_tower', fog: '255,170,90', mote: '255,205,150', tint: '255,170,90', group: 'tower', threat: '' },
  { tex: 'tex_rot', fog: '120,210,150', mote: '170,240,190', tint: '120,200,140', group: 'rot', threat: '' },
  { tex: 'tex_tower', fog: '220,190,140', mote: '255,225,180', tint: '230,200,150', group: 'tower', threat: '' },
  { tex: 'tex_bone', fog: '170,130,255', mote: '200,170,255', tint: '180,140,255', group: 'bone', threat: '' },
  { tex: 'tex_tower', fog: '220,130,80', mote: '255,170,110', tint: '220,130,80', group: 'tower', threat: '' },
  { tex: 'tex_bone', fog: '130,180,255', mote: '180,220,255', tint: '130,180,255', group: 'bone', threat: '白骨卫队巡逻中 · 每 3 回合召唤骨仆' },
  { tex: 'tex_tower', fog: '255,120,60', mote: '255,160,90', tint: '255,120,60', group: 'tower', threat: '熔岩翻涌 · 站位会持续灼伤' },
  { tex: 'tex_rot', fog: '140,200,120', mote: '180,235,160', tint: '140,200,120', group: 'rot', threat: '' },
  { tex: 'tex_bone', fog: '180,225,255', mote: '210,240,255', tint: '180,225,255', group: 'bone', threat: '霜风穿廊 · 行动速度下降' },
  { tex: 'tex_tower', fog: '240,210,160', mote: '255,235,190', tint: '240,210,160', group: 'tower', threat: '恶念凝形 · 层主已苏醒' }
];
function p55Theme(floor) {
  const ti = (typeof themeOf === 'function') ? themeOf(floor || 1) : 0;
  return P55_THEMES[clamp(ti, 0, 9)] || P55_THEMES[0];
}

/* ---------- 占位美术：后台加载，不阻塞开场 ---------- */
const P55_ART = ['npc_laochen', 'npc_anian', 'npc_meiniang', 'npc_ruan', 'tex_tower', 'tex_rot', 'tex_bone'];
(function () {
  if (typeof Art === 'undefined' || !Art.loadImage) return;
  P55_ART.forEach(function (k) { Art.loadImage(k); });
})();

/* ---------- NPC 档案：立绘 / 身份 / 标签 / 档案卡 ---------- */
const P55_NPC = {
  chen: {
    art: 'npc_laochen', role: '塔底守门人 · 旧军械匠', en: 'TOWER WARDEN',
    tags: ['可交易', '已相识', '赠礼 1/1'], trust: 3,
    info: [['身份', '塔底守门人'], ['旧职', '第七队军械匠'], ['立场', '中立 · 可交易'], ['相识', '第 3 次']]
  },
  deng: {
    art: 'npc_laochen', role: '点灯人 · 守灯世家', en: 'LAMP KEEPER',
    tags: ['可交谈', '旧相识'], trust: 2,
    info: [['身份', '点灯人'], ['旧职', '守灯世家'], ['立场', '中立'], ['相识', '第 2 次']]
  },
  anian: {
    art: 'npc_anian', role: '拾荒少女 · 委托发布', en: 'SCAVENGER',
    tags: ['委托', '已相识'], trust: 2,
    info: [['身份', '拾荒少女'], ['旧职', '塔中向导'], ['立场', '友善'], ['相识', '第 4 次']]
  },
  anian2: {
    art: 'npc_anian', role: '守灯人 · 洞窟入口', en: 'LAMP WARDEN',
    tags: ['洞窟', '需净化骨灯'], trust: 3,
    info: [['身份', '守灯人'], ['旧职', '拾荒少女'], ['立场', '友善'], ['相识', '第 5 次']]
  },
  laotie: {
    art: 'npc_laochen', role: '退役老兵 · 铁匠', en: 'BLACKSMITH',
    tags: ['可交易'], trust: 1,
    info: [['身份', '铁匠'], ['旧职', '第七队老兵'], ['立场', '中立 · 可交易'], ['相识', '第 1 次']]
  },
  meiniang: {
    art: 'npc_meiniang', role: '行脚货郎 · 子时开张', en: 'PEDDLER',
    tags: ['可交易', '好感 3/5'], trust: 3,
    info: [['身份', '行脚货郎'], ['旧职', '塔外商队'], ['立场', '中立 · 可交易'], ['相识', '第 6 次']]
  },
  shoumen: {
    art: 'npc_ruan', role: '洞窟守门人 · 掌钥者', en: 'GATE KEEPER',
    tags: ['洞窟', '可交易'], trust: 2,
    info: [['身份', '洞窟守门人'], ['旧职', '掌钥者'], ['立场', '中立'], ['相识', '第 2 次']]
  },
  zhouduei: {
    art: 'npc_laochen', role: '第七队队长', en: 'CAPTAIN',
    tags: ['旧部'], trust: 4,
    info: [['身份', '第七队队长'], ['旧职', '登塔先遣'], ['立场', '中立'], ['相识', '第 3 次']]
  },
  laocui: {
    art: 'npc_laochen', role: '塔中伙夫', en: 'COOK',
    tags: ['可交谈'], trust: 1,
    info: [['身份', '伙夫'], ['旧职', '塔外厨子'], ['立场', '友善'], ['相识', '第 1 次']]
  },
  yuannp: {
    art: 'npc_ruan', role: '遗物兑换人 · 阮婆婆', en: 'RELIC KEEPER',
    tags: ['可交易', '遗物'], trust: 4,
    info: [['身份', '遗物兑换人'], ['旧职', '六队遗物看守'], ['立场', '中立 · 可交易'], ['相识', '第 4 次']]
  },
  /* p57：偶遇 NPC 的姓名 / 立绘 / 身份牌统一到数据表，农夫不再误用小女童立绘 */
  npctype0: {
    art: 'npc_laochen', role: '塔中农户 · 可交谈', en: 'FARMER',
    tags: ['可交谈', '赠礼'], trust: 1, info: null
  },
  npctype1: {
    art: 'npc_meiniang', role: '塔中少女 · 赠礼', en: 'MAIDEN',
    tags: ['可交谈', '赠礼'], trust: 2, info: null
  }
};
function p55NpcMeta(id) {
  return P55_NPC[id] || { art: 'npc_laochen', role: '塔中偶遇', en: 'TOWER FOLK', tags: ['可交谈'], trust: 1, info: null };
}
function p55NpcArt(npc, id) {
  const meta = P55_NPC[id];
  if (meta) return meta.art;
  if (npc && npc.artSet === 4) return 'npc_meiniang';
  if (npc && npc.artSet === 2) return 'npc_anian';
  /* artSet 0 / 未标注：统一用男性长者立绘（农夫等），不再落到小女孩 */
  return 'npc_laochen';
}

/* ---------- 地图视口：顶部 150 / 底部 1596（与楼层牌、HUD 对齐） ----------
   p57：固定瓦片缩放（1.15×），角色/怪物显示尺寸不再随地图大小变化；
   大地图靠相机移动，视口居中跟随主角并在地图边界内 clamp。 */
mapView = function () {
  const f = MapScreen.fd;
  if (!f) return { ox: 0, oy: 150, mapW: 1080, mapH: 1440, sw: 1080, sh: 1440, z: 1, vx: 0, vy: 150, vw: 1080, vh: 1446 };
  const mapW = f.cols * TILE, mapH = f.rows * TILE;
  const topM = 150, botM = 1596, availH = botM - topM;
  const z = 1.15;
  const sw = mapW * z, sh = mapH * z;
  const hx = (Number.isFinite(MapScreen.hx) && MapScreen.hx > 0) ? MapScreen.hx : mapW / 2;
  const hy = (Number.isFinite(MapScreen.hy) && MapScreen.hy > 0) ? MapScreen.hy : mapH / 2;
  let ox, oy;
  if (sw <= 1080) ox = (1080 - sw) / 2;
  else ox = clamp(540 - hx * z, 1080 - sw, 0);
  if (sh <= availH) oy = topM + (availH - sh) / 2;
  else oy = clamp(topM + availH / 2 - hy * z, botM - sh, topM);
  return { ox, oy, mapW, mapH, sw, sh, z, vx: 0, vy: topM, vw: 1080, vh: availH };
};

/* ---------- 地块：材质叠加 + 120 网格 ---------- */
/* 材质叠层预烘焙：每主题 6 个变体，避免每帧缩放整张素材图 */
Art.p55Overlay = function (themeIdx, v) {
  const th = P55_THEMES[themeIdx] || P55_THEMES[0];
  const key = themeIdx + ':' + v;
  const cache = Art._p55Flat || (Art._p55Flat = new Map());
  if (cache.has(key)) return cache.get(key);
  const c = document.createElement('canvas');
  c.width = 120; c.height = 120;
  const x = c.getContext('2d');
  const tex = Art.imgs[th.tex];
  if (tex && tex.width > 120 && tex.height > 120) {
    const sx = (v * 97) % (tex.width - 120);
    const sy = (v * 61) % (tex.height - 120);
    x.globalAlpha = 0.20;
    x.drawImage(tex, sx, sy, 120, 120, 0, 0, 120, 120);
    x.globalAlpha = 1;
  }
  // 120px 网格：细缝 + 顶部微弱受光
  x.fillStyle = 'rgba(0,0,0,.40)';
  x.fillRect(0, 118, 120, 2);
  x.fillRect(118, 0, 2, 120);
  x.fillStyle = 'rgba(255,225,180,.06)';
  x.fillRect(0, 0, 120, 2);
  cache.set(key, c);
  return c;
};
const p55_baseDrawTile = Art.drawTile;
Art.drawTile = function (ctx, kind, px, py, T, opt) {
  p55_baseDrawTile.apply(Art, arguments);
  if (kind === 'floor' || kind === 'water') {
    const ti = (typeof themeOf === 'function') ? themeOf(MapScreen.floorNum || S.floor || 1) : 0;
    const v = (opt && opt.v) || 0;
    const sprite = Art.p55Overlay(ti, (v % 6 + 6) % 6);
    if (sprite) ctx.drawImage(sprite, px, py, T, T);
  }
};

/* ---------- 通用绘制小工具 ---------- */
function p55Arch(ctx, x, y, w, h, rt, rb) {
  rt = Math.min(rt, w / 2); rb = Math.min(rb, w / 2);
  ctx.beginPath();
  ctx.moveTo(x + rt, y);
  ctx.lineTo(x + w - rt, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rt);
  ctx.lineTo(x + w, y + h - rb);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rb, y + h);
  ctx.lineTo(x + rb, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rb);
  ctx.lineTo(x, y + rt);
  ctx.quadraticCurveTo(x, y, x + rt, y);
  ctx.closePath();
}
function p55Near(x, y, d) {
  const dx = x - MapScreen.hx, dy = y - MapScreen.hy;
  return dx * dx + dy * dy <= (d || 180) * (d || 180);
}
/* p56：标签裁字，避免密集层横向压住相邻怪物名（超出宽度用省略号） */
function p55Clip(ctx, text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text;
  let s = String(text);
  while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
  return s + '…';
}
/* 标记标签胶囊：高 30、字号 15，距玩家 >180 不显示文字；宽度上限 116 防压邻格 */
function p55Tag(ctx, cx, y, text, rgb) {
  if (!p55Near(cx, y, 180)) return;
  ctx.save();
  ctx.font = '600 15px "Noto Serif CJK SC",serif';
  text = p55Clip(ctx, text, 112);
  const w = ctx.measureText(text).width + 20;
  const h = 30;
  const x = cx - w / 2;
  rrect(ctx, x, y, w, h, 99);
  ctx.fillStyle = 'rgba(14,9,6,.86)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(' + rgb + ',.45)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = 'rgba(' + rgb + ',1)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, cx, y + h / 2 + 1);
  ctx.restore();
}
function p55Plate(ctx, cx, top, name, role) {
  const w = 264, h = 64;
  const x = cx - w / 2;
  const g = ctx.createLinearGradient(0, top, 0, top + h);
  g.addColorStop(0, 'rgba(28,19,13,.94)');
  g.addColorStop(1, 'rgba(12,8,6,.96)');
  ctx.save();
  rrect(ctx, x, top, w, h, 12);
  ctx.fillStyle = g; ctx.fill();
  ctx.strokeStyle = 'rgba(206,154,80,.4)';
  ctx.lineWidth = 1; ctx.stroke();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '600 27px "Noto Serif CJK SC",serif';
  ctx.fillStyle = '#f8dc9c';
  ctx.fillText(name, cx, top + 23);
  ctx.font = '16px "Noto Serif CJK SC",serif';
  ctx.fillStyle = '#b69c78';
  ctx.fillText(role, cx, top + 48);
  ctx.restore();
}
function p55Pill(ctx, cx, y, text, fg, bg, rgb) {
  ctx.save();
  ctx.font = '600 16px "Noto Serif CJK SC",serif';
  const w = ctx.measureText(text).width + 24;
  rrect(ctx, cx - w / 2, y, w, 30, 99);
  if (bg === 'gold') {
    const g = ctx.createLinearGradient(0, y, 0, y + 30);
    g.addColorStop(0, '#f8dc9c'); g.addColorStop(1, '#d8a458');
    ctx.fillStyle = g;
  } else ctx.fillStyle = bg;
  ctx.fill();
  if (rgb) { ctx.strokeStyle = 'rgba(' + rgb + ',.5)'; ctx.lineWidth = 1; ctx.stroke(); }
  ctx.fillStyle = fg;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, cx, y + 16);
  ctx.restore();
}

/* ---------- NPC 令牌（116×146）+ 身份牌（264×64）+ 光圈 ---------- */
function p55DrawNpc(ctx, e) {
  const isStory = e.kind === 'storyNpc';
  const npc = isStory ? (DB.story.npcs.find(n => n.id === e.storyId) || {}) : npcDef(e.npcType || 0);
  const id = isStory ? e.storyId : ('npctype' + (e.npcType || 0));
  /* p57：偶遇 NPC 的立绘与身份牌优先取数据表字段，保证姓名/立绘/身份一致 */
  const meta = isStory ? p55NpcMeta(id)
    : { art: npc.art || p55NpcMeta(id).art, role: npc.role || p55NpcMeta(id).role };
  const done = isStory ? !!S.storyDone[e.storyId] : isPicked(MapScreen.mapKey, e.uid);
  if (done && !isStory) return;
  const t = MapScreen.t;
  const px = e.x * TILE, py = e.y * TILE;
  const cx = px + 60;
  const feet = py + 104;
  const locked = !!(isStory && npc.clearGate && liveMonsters().length > 0);
  const quest = isStory ? !done : !done;
  const near = p55Near(cx, py + 60, 180);
  const hl = near && !locked && !(isStory && done);
  const artKey = isStory ? p55NpcArt(npc, id) : (npc.art || p55NpcArt(npc, id));
  const img = Art.imgs[artKey];

  ctx.save();
  // 地面光圈：仅可交互时出现
  if (hl) {
    const pulse = 0.72 + Math.sin(t * 3.5) * 0.18;
    ctx.save();
    ctx.globalAlpha = pulse;
    ctx.strokeStyle = 'rgba(240,196,128,.75)';
    ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.ellipse(cx, feet + 2, 98, 32, 0, 0, 7); ctx.stroke();
    ctx.setLineDash([7, 8]);
    ctx.strokeStyle = 'rgba(240,196,128,.38)';
    ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.ellipse(cx, feet + 2, 110, 40, 0, 0, 7); ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }
  // 阴影
  const sh = ctx.createRadialGradient(cx, feet + 2, 4, cx, feet + 2, 44);
  sh.addColorStop(0, 'rgba(0,0,0,.6)'); sh.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = sh;
  ctx.beginPath(); ctx.ellipse(cx, feet + 2, 44, 14, 0, 0, 7); ctx.fill();
  if (hl) glow(ctx, cx, feet - 74, 92, 'rgba(240,190,110,ALPHA)', 0.22);

  // 令牌
  const w = 116, h = 146;
  const top = feet - h;
  const x = cx - w / 2;
  ctx.save();
  p55Arch(ctx, x, top, w, h, 60, 14);
  ctx.clip();
  const bg = ctx.createLinearGradient(0, top, 0, feet);
  bg.addColorStop(0, 'rgba(60,40,24,.9)');
  bg.addColorStop(1, 'rgba(10,7,5,.96)');
  ctx.fillStyle = bg; ctx.fillRect(x, top, w, h);
  if (img) {
    const is = img.width / img.height, ts = w / h;
    let dw, dh;
    if (is > ts) { dh = h; dw = h * is; } else { dw = w; dh = w / is; }
    const dy = top - (dh - h) * 0.12;
    ctx.drawImage(img, cx - dw / 2, dy, dw, dh);
  } else {
    // 缺图兜底：暖色剪影
    ctx.fillStyle = 'rgba(168,120,60,.5)';
    ctx.beginPath(); ctx.arc(cx, top + 62, 30, 0, 7); ctx.fill();
    ctx.beginPath(); ctx.ellipse(cx, feet - 34, 42, 54, 0, 0, 7); ctx.fill();
  }
  const fade = ctx.createLinearGradient(0, top + h * 0.46, 0, feet);
  fade.addColorStop(0, 'rgba(8,5,3,0)');
  fade.addColorStop(1, 'rgba(8,5,3,.92)');
  ctx.fillStyle = fade; ctx.fillRect(x, top, w, h);
  ctx.restore();
  // 外框
  p55Arch(ctx, x, top, w, h, 60, 14);
  ctx.strokeStyle = hl ? '#ffe0a0' : locked ? 'rgba(127,224,176,.4)' : 'rgba(224,170,84,.55)';
  ctx.lineWidth = 2;
  ctx.stroke();

  // 身份牌
  p55Plate(ctx, cx, feet + 16, npc.name || '路人', meta.role);

  // 三态标记：任务菱形 / 锁定条件 / 可交谈
  if (quest && !locked) {
    const qy = top - 84 + Math.sin(t * 3.2) * 4;
    ctx.save();
    ctx.translate(cx, qy);
    ctx.rotate(Math.PI / 4);
    const qg = ctx.createLinearGradient(0, -19, 0, 19);
    qg.addColorStop(0, '#ffe6b0'); qg.addColorStop(1, '#e0aa54');
    ctx.fillStyle = qg;
    ctx.fillRect(-13, -13, 26, 26);
    ctx.strokeStyle = 'rgba(120,72,20,.8)'; ctx.lineWidth = 1.2; ctx.strokeRect(-13, -13, 26, 26);
    ctx.rotate(-Math.PI / 4);
    ctx.fillStyle = '#1a1108';
    ctx.font = '600 22px "Noto Serif CJK SC",serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('!', 0, 1);
    ctx.restore();
  }
  if (locked) {
    p55Pill(ctx, cx, top - 46, '需清完本层魔物', '#ffd0a0', 'rgba(60,20,14,.92)', '255,150,100');
  } else if (hl) {
    p55Pill(ctx, cx, top - 46, '可交谈', '#1a1108', 'gold', '');
  }
  ctx.restore();
}

/* ---------- 统一交互标记：楼梯 / 宝箱 / 洞窟 / 传送门 ---------- */
drawStair = function (ctx, px, py, up, open) {
  const t = MapScreen.t;
  const cx = px + 60;
  if (up && open === false) {
    ctx.save();
    ctx.strokeStyle = 'rgba(190,160,110,.28)'; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(cx, py + 60, 34, 0, 7); ctx.stroke();
    ctx.setLineDash([7, 9]);
    ctx.beginPath(); ctx.arc(cx, py + 60, 23, 0, 7); ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 0.55 + Math.sin(t * 2) * 0.12;
    ctx.font = 'bold 17px "Noto Serif CJK SC",serif'; ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(200,178,140,.75)';
    ctx.fillText('石阶未现', cx, py + 112);
    ctx.restore();
    return;
  }
  const s = 124, x = px + (TILE - s) / 2, y = py + (TILE - s) / 2;
  ctx.save();
  glow(ctx, cx, py + 60, 62, up ? 'rgba(255,210,120,ALPHA)' : 'rgba(160,200,255,ALPHA)', 0.28 + Math.sin(t * 3) * 0.07);
  rrect(ctx, x, y, s, s, 4);
  const bg = ctx.createLinearGradient(0, y, 0, y + s);
  bg.addColorStop(0, '#2a2118'); bg.addColorStop(1, '#0c0806');
  ctx.fillStyle = bg; ctx.fill();
  ctx.strokeStyle = 'rgba(224,170,84,.32)'; ctx.lineWidth = 1; ctx.stroke();
  ctx.save();
  rrect(ctx, x + 8, y + 8, s - 16, s - 16, 2);
  ctx.clip();
  for (let i = 0; i < 5; i++) {
    const yy = y + 12 + i * 20;
    ctx.fillStyle = i % 2 ? '#5c4a38' : '#433427';
    ctx.fillRect(x + 8, yy, s - 16, 12);
    ctx.fillStyle = 'rgba(0,0,0,.45)';
    ctx.fillRect(x + 8, yy + 12, s - 16, 4);
  }
  ctx.restore();
  // 方向指示
  ctx.save();
  ctx.translate(cx, py + 62);
  ctx.rotate(up ? -Math.PI / 4 : Math.PI / 4);
  ctx.strokeStyle = '#ffe0a0'; ctx.lineWidth = 3.4;
  ctx.beginPath(); ctx.moveTo(-8, -8); ctx.lineTo(6, 6); ctx.moveTo(6, 6); ctx.lineTo(6, -5); ctx.moveTo(6, 6); ctx.lineTo(-5, 6); ctx.stroke();
  ctx.restore();
  ctx.restore();
  const n = MapScreen.floorNum || S.floor || 1;
  const target = up ? n + 1 : Math.max(1, n - 1);
  /* p56：标签收进楼梯格内，避免压住下一格怪物名称 */
  p55Tag(ctx, cx, y + s - 36, (up ? '↑ 上层 · ' : '↓ 下层 · ') + target + ' 层', '240,196,128');
};

function p55DrawChest(ctx, e) {
  const t = MapScreen.t;
  const px = e.x * TILE, py = e.y * TILE;
  const cx = px + 60, cy = py + 56;
  const lv = e.itemId || e.level || 1;
  ctx.save();
  const rg = ctx.createRadialGradient(cx, cy + 12, 6, cx, cy + 12, 110);
  rg.addColorStop(0, 'rgba(255,190,90,.20)');
  rg.addColorStop(.55, 'rgba(255,170,70,.07)');
  rg.addColorStop(1, 'rgba(255,160,60,0)');
  ctx.fillStyle = rg;
  ctx.beginPath(); ctx.ellipse(cx, cy + 16, 110, 54, 0, 0, 7); ctx.fill();
  glow(ctx, cx, cy, 54, 'rgba(255,190,90,ALPHA)', 0.32 + Math.sin(t * 2.4) * 0.08);
  const bob = Math.sin(t * 2.6 + e.uid) * 3;
  const x = cx - 48, y = cy - 42 + bob;
  // 箱体
  rrect(ctx, x, y + 28, 96, 50, 4);
  const bg = ctx.createLinearGradient(0, y + 28, 0, y + 78);
  bg.addColorStop(0, '#7a4d20'); bg.addColorStop(1, '#3a210c');
  ctx.fillStyle = bg; ctx.fill();
  ctx.strokeStyle = '#c08a44'; ctx.lineWidth = 1.4; ctx.stroke();
  // 箱盖
  ctx.beginPath();
  ctx.moveTo(x, y + 30); ctx.quadraticCurveTo(x, y, x + 16, y);
  ctx.lineTo(x + 80, y); ctx.quadraticCurveTo(x + 96, y, x + 96, y + 30);
  ctx.closePath();
  const lg = ctx.createLinearGradient(0, y, 0, y + 30);
  lg.addColorStop(0, '#9a6a30'); lg.addColorStop(1, '#5b3415');
  ctx.fillStyle = lg; ctx.fill();
  ctx.strokeStyle = '#c08a44'; ctx.stroke();
  // 锁
  ctx.fillStyle = '#ffe0a0';
  rrect(ctx, cx - 9, y + 30, 18, 22, 3); ctx.fill();
  ctx.restore();
  p55Tag(ctx, cx, y + 88, '宝箱 · 未开启', '240,196,128');
}

drawCaveDoor = function (ctx, px, py, level) {
  /* p63：地图上的洞窟门 / 联机洞窟入口统一由 P63 绘制（石拱 + 符文环 + 光柱 + 两行名牌） */
  if (typeof P63 !== 'undefined' && P63.drawCaveGate) {
    const lv = level || 1;
    const keyLv = clamp(Math.ceil(lv / 20), 1, 6);
    const c = (typeof keyColor === 'function') ? keyColor(keyLv) : '#7fe0b0';
    const rgb = (typeof rgbOfColor === 'function') ? rgbOfColor(c) : '127,224,176';
    P63.drawCaveGate(ctx, px, py, {
      t: MapScreen.t, level: lv, color: c, rgb: rgb,
      label: '洞窟 Lv.' + lv, sub: '需' + keyLabel(keyLv)
    });
    return;
  }
  const t = MapScreen.t;
  const keyLv = clamp(Math.ceil((level || 1) / 20), 1, 6);
  const c = (typeof keyColor === 'function') ? keyColor(keyLv) : '#7fe0b0';
  const cx = px + 60, cy = py + 62;
  ctx.save();
  glow(ctx, cx, cy, 86, 'rgba(127,224,176,ALPHA)', 0.30 + Math.sin(t * 2) * 0.08);
  // 洞窟轮廓 154×176
  const w = 154, h = 176;
  const x = cx - w / 2, y = py + 120 - h;
  ctx.beginPath();
  ctx.moveTo(x + 12, y + h);
  ctx.quadraticCurveTo(x + 2, y + h * 0.42, x + 30, y + 16);
  ctx.quadraticCurveTo(cx, y - 6, x + w - 30, y + 16);
  ctx.quadraticCurveTo(x + w - 2, y + h * 0.42, x + w - 12, y + h);
  ctx.closePath();
  const g = ctx.createRadialGradient(cx, y + h * 0.7, 6, cx, y + h * 0.6, 92);
  g.addColorStop(0, 'rgba(90,200,130,.22)');
  g.addColorStop(.5, 'rgba(10,20,14,.9)');
  g.addColorStop(1, 'rgba(3,6,4,.98)');
  ctx.fillStyle = g; ctx.fill();
  ctx.strokeStyle = 'rgba(140,200,150,.35)'; ctx.lineWidth = 2; ctx.stroke();
  // 洞口内光
  const ig = ctx.createRadialGradient(cx, y + h * 0.74, 4, cx, y + h * 0.74, 52);
  ig.addColorStop(0, 'rgba(160,255,190,.35)');
  ig.addColorStop(1, 'rgba(40,110,70,0)');
  ctx.fillStyle = ig;
  ctx.beginPath(); ctx.ellipse(cx, y + h * 0.76, 48, 58, 0, 0, 7); ctx.fill();
  // 岩壁纹理
  ctx.strokeStyle = 'rgba(90,70,40,.55)'; ctx.lineWidth = 5;
  ctx.beginPath(); ctx.moveTo(x + 26, y + h * 0.34); ctx.quadraticCurveTo(x + 8, y + h * 0.6, x + 18, y + h); ctx.stroke();
  ctx.restore();
  p55Tag(ctx, cx, y + h + 8, '洞窟 Lv.' + level + ' · 需' + keyLabel(keyLv), '127,224,176');
};

drawPortal = function (ctx, px, py, big, floorTag) {
  const t = MapScreen.t;
  const cx = px + 60, cy = py + 58;
  const w = 116, h = 158;
  ctx.save();
  glow(ctx, cx, cy, 92, 'rgba(180,140,255,ALPHA)', 0.40 + Math.sin(t * 2.4) * 0.1);
  const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, 70);
  g.addColorStop(0, '#f2e6ff');
  g.addColorStop(.18, '#b48cff');
  g.addColorStop(.44, '#5a2f9e');
  g.addColorStop(.72, 'rgba(30,12,60,.85)');
  g.addColorStop(1, 'rgba(10,5,20,0)');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.ellipse(cx, cy, w / 2, h / 2, 0, 0, 7); ctx.fill();
  ctx.strokeStyle = 'rgba(190,150,255,.55)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.ellipse(cx, cy, w / 2, h / 2, 0, 0, 7); ctx.stroke();
  ctx.setLineDash([9, 10]);
  ctx.strokeStyle = 'rgba(190,150,255,.4)';
  ctx.beginPath(); ctx.ellipse(cx, cy, w / 2 + 12, h / 2 + 10, 0, 0, 7); ctx.stroke();
  ctx.setLineDash([]);
  // 中心魂灯
  ctx.save();
  ctx.translate(cx, cy); ctx.rotate(Math.PI / 4 + t * 0.6);
  ctx.fillStyle = '#fff';
  ctx.shadowColor = '#d8c4ff'; ctx.shadowBlur = 26;
  ctx.fillRect(-9, -9, 18, 18);
  ctx.restore();
  ctx.restore();
  if (!floorTag) {
    const txt = (S.inDungeon ? '传送门 · 离开洞窟' : '传送门 · 需 3 盏魂灯');
    p55Tag(ctx, cx, cy + h / 2 + 8, txt, '180,140,255');
  }
};

/* ---------- 前景遮挡：残墙 / 树根 / 骨堆（z=1400） ---------- */
function p55EnsureFg() {
  const f = MapScreen.fd;
  if (!f) return;
  if (P55.key === MapScreen.mapKey) return;
  P55.key = MapScreen.mapKey;
  const arr = [];
  for (let y = 1; y < f.rows; y++) {
    for (let x = 0; x < f.cols; x++) {
      if (f.cells[y * f.cols + x] !== CELL.WALL) continue;
      if (f.cells[(y - 1) * f.cols + x] === CELL.WALL) continue;
      if (y < f.rows * 0.45) continue;
      if (hashXY(x, y, 77) > 0.55) continue;
      arr.push({ x, y });
    }
  }
  P55.fg = arr;
}
function p55DrawFg(ctx, view) {
  const th = p55Theme(MapScreen.floorNum);
  const f = MapScreen.fd;
  if (!f) return;
  const left = -view.ox / view.z, top = -view.oy / view.z;
  const right = left + 1080 / view.z, bottom = top + 1920 / view.z;
  ctx.save();
  for (const w of P55.fg) {
    const px = w.x * TILE, py = w.y * TILE;
    if (px > right + 120 || px + 120 < left - 120 || py > bottom + 160 || py + 120 < top - 160) continue;
    const y0 = py - 46, hgt = 64;
    ctx.beginPath();
    ctx.moveTo(px, y0 + 12);
    ctx.lineTo(px + 12, y0 + 2);
    ctx.lineTo(px + 26, y0 + 14);
    ctx.lineTo(px + 44, y0 + 4);
    ctx.lineTo(px + 62, y0 + 16);
    ctx.lineTo(px + 80, y0 + 6);
    ctx.lineTo(px + 98, y0 + 15);
    ctx.lineTo(px + 118, y0 + 5);
    ctx.lineTo(px + 120, y0 + hgt);
    ctx.lineTo(px, y0 + hgt);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, y0, 0, y0 + hgt);
    if (th.group === 'rot') {
      g.addColorStop(0, 'rgba(46,58,36,.96)');
      g.addColorStop(1, 'rgba(8,12,5,.98)');
    } else if (th.group === 'bone') {
      g.addColorStop(0, 'rgba(58,70,84,.96)');
      g.addColorStop(1, 'rgba(8,12,18,.98)');
    } else {
      g.addColorStop(0, 'rgba(58,45,33,.96)');
      g.addColorStop(1, 'rgba(10,7,5,.98)');
    }
    ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = 'rgba(255,220,170,.14)'; ctx.lineWidth = 1; ctx.stroke();
    // 主题装饰：树根 / 骨堆
    if (th.group === 'rot') {
      ctx.strokeStyle = 'rgba(74,56,32,.8)'; ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(px + 18, y0 + 6);
      ctx.quadraticCurveTo(px + 10, y0 + 40, px + 24, py + 70);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(px + 92, y0 + 4);
      ctx.quadraticCurveTo(px + 104, y0 + 42, px + 90, py + 66);
      ctx.stroke();
    } else if (th.group === 'bone') {
      ctx.fillStyle = 'rgba(220,215,190,.28)';
      ctx.beginPath(); ctx.ellipse(px + 34, py + 22, 24, 9, 0.2, 0, 7); ctx.fill();
      ctx.beginPath(); ctx.ellipse(px + 86, py + 30, 20, 8, -0.2, 0, 7); ctx.fill();
    }
  }
  ctx.restore();
}

/* ---------- 氛围：主题雾两层 + 粒子（同屏 ≤24） ---------- */
/* p56：主题雾层精灵（360×640 低分辨率，绘制时放大到可视区，成本远低于每帧建渐变） */
let p55FogCache = { key: '', c: null };
function p55FogSprite(color) {
  if (p55FogCache.key === color && p55FogCache.c) return p55FogCache.c;
  const c = document.createElement('canvas');
  c.width = 360; c.height = 640;
  const x = c.getContext('2d');
  const band = x.createLinearGradient(0, 0, 0, 640);
  band.addColorStop(0, 'rgba(' + color + ',0)');
  band.addColorStop(0.5, 'rgba(' + color + ',.05)');
  band.addColorStop(1, 'rgba(' + color + ',0)');
  x.fillStyle = band; x.fillRect(0, 0, 360, 640);
  const blob = function (cx, cy, r, a) {
    const g = x.createRadialGradient(cx, cy, r * 0.06, cx, cy, r);
    g.addColorStop(0, 'rgba(' + color + ',' + a + ')');
    g.addColorStop(1, 'rgba(' + color + ',0)');
    x.fillStyle = g; x.fillRect(cx - r, cy - r, r * 2, r * 2);
  };
  blob(180, 210, 150, 0.10);
  blob(115, 430, 130, 0.07);
  p55FogCache = { key: color, c: c };
  return c;
}
drawFog = function (ctx, view) {
  p55EnsureFg();
  const t = MapScreen.t;
  const th = p55Theme(MapScreen.floorNum);
  /* p56：低画质（设置页）与移动端一致，雾层与粒子减半；高画质仍保留双层雾 */
  const lowFx = MapScreen.mobile || (typeof S !== 'undefined' && S.quality === 'low');
  const left = -view.ox / view.z, top = -view.oy / view.z;
  const w = 1080 / view.z, h = 1920 / view.z;
  p55DrawFg(ctx, view);
  ctx.save();
  /* p56：雾层预烘焙成精灵，每帧只做 1–2 次 drawImage，避免每帧创建全屏渐变 */
  const fogSpr = p55FogSprite(th.fog);
  const layers = lowFx ? 1 : 2;
  for (let i = 0; i < layers; i++) {
    const ph = ((t + i * 13) % 26) / 26;
    const dx = Math.sin(ph * Math.PI * 2) * 90;
    const yy = top + h * (i ? 0.06 : -0.02) + Math.sin(ph * Math.PI * 2) * 24;
    ctx.globalAlpha = i ? 0.55 : 0.75;
    ctx.drawImage(fogSpr, left + dx, yy, w, h);
  }
  ctx.globalAlpha = 1;
  ctx.restore();
  // 主题粒子：9–14s 上升淡出，同屏上限 24（低画质 10）
  if (MapScreen.particles.length < (lowFx ? 10 : 24) && Math.random() < (lowFx ? 0.12 : 0.3)) {
    addParticle(left + Math.random() * w, top + h - Math.random() * h * 0.3, {
      vx: (Math.random() - 0.5) * 7,
      vy: -10 - Math.random() * 9,
      life: 9 + Math.random() * 5,
      size: 2 + Math.random() * 1.8,
      color: 'rgba(' + th.mote + ',' + (0.35 + Math.random() * 0.3) + ')'
    });
  }
  p55Tick();
};

/* ---------- 每帧轻量刷新：交互提示 / 威胁提示 ---------- */
function p55Tick() {
  const root = MapScreen.root;
  if (!root) return;
  // 最近可交互 NPC
  let near = null, best = 1e9;
  for (const e of MapScreen.entities) {
    if (e.kind !== 'storyNpc' && e.kind !== 'npc') continue;
    if (isGone(e)) continue;
    const d = Math.hypot(MapScreen.hx - (e.x * TILE + 60), MapScreen.hy - (e.y * TILE + 60));
    if (d < 180 && d < best) { best = d; near = e; }
  }
  let txt = '';
  if (near) {
    const npc = near.kind === 'storyNpc' ? (DB.story.npcs.find(n => n.id === near.storyId) || {}) : npcDef(near.npcType || 0);
    const locked = !!(near.kind === 'storyNpc' && npc.clearGate && liveMonsters().length > 0);
    txt = locked ? ('先清完本层魔物 · ' + (npc.name || 'NPC')) : ('与 ' + (npc.name || 'NPC') + ' 交谈');
  } else {
    for (const e of MapScreen.entities) {
      if (isGone(e)) continue;
      if (e.kind !== 'caveGate' && e.kind !== 'instDoor' && e.kind !== 'door') continue;
      const d = Math.hypot(MapScreen.hx - (e.x * TILE + 60), MapScreen.hy - (e.y * TILE + 60));
      if (d < 180) { txt = e.kind === 'caveGate' ? '进入 洞窟入口' : (e.kind === 'instDoor' ? '进入 囚笼' : '开启 洞窟'); break; }
    }
  }
  if (txt !== P55.promptTxt) {
    P55.promptTxt = txt;
    if (!P55.promptEl || !P55.promptEl.isConnected) P55.promptEl = root.querySelector('#p55Prompt');
    if (P55.promptEl) {
      P55.promptEl.classList.toggle('on', !!txt);
      const sp = P55.promptEl.querySelector('.pt');
      if (sp) sp.innerHTML = txt;
    }
  }
  // 威胁提示：本层精英 ≥2 或高危主题
  const th = p55Theme(MapScreen.floorNum);
  let elite = 0;
  for (const e of MapScreen.entities) {
    if (e.kind === 'monster' && e.mon && e.mon.tier >= 2 && !isMonsterDead(MapScreen.mapKey, e.uid)) elite++;
  }
  const danger = th.threat || (elite >= 2 ? ('本层精英 ×' + elite + ' · 小心围攻') : '');
  if (danger !== P55.threatTxt) {
    P55.threatTxt = danger;
    if (!P55.threatEl || !P55.threatEl.isConnected) P55.threatEl = root.querySelector('#p55Threat');
    if (P55.threatEl) {
      P55.threatEl.classList.toggle('on', !!danger);
      const b = P55.threatEl.querySelector('span');
      if (b) b.textContent = danger;
    }
  }
}
function p55Explore() {
  let total = 0, taken = 0;
  for (const e of MapScreen.entities) {
    if (e.kind === 'monster' || e.kind === 'warden') {
      total++;
      if (typeof isMonsterDead === 'function' && isMonsterDead(MapScreen.mapKey, e.uid)) taken++;
    } else if (['chest', 'equip', 'potion', 'key', 'gold', 'diamond', 'relic', 'tablet', 'scroll', 'npc', 'storyNpc'].indexOf(e.kind) >= 0) {
      total++;
      if (isPicked(MapScreen.mapKey, e.uid) || (e.kind === 'storyNpc' && S.storyDone[e.storyId])) taken++;
    }
  }
  return total ? Math.round(taken / total * 100) : 100;
}

/* ---------- drawEntity：NPC 令牌 / 宝箱统一风格，其余沿用原绘制 ---------- */
const p55_baseEntity = drawEntity;
drawEntity = function (ctx, e) {
  if (e.kind === 'storyNpc' || e.kind === 'npc') { p55DrawNpc(ctx, e); return; }
  if (e.kind === 'chest') { p55DrawChest(ctx, e); return; }
  if (e.kind === 'caveGate') {
    drawCaveDoor(ctx, e.x * TILE, e.y * TILE, e.level || e.caveLevel || MapScreen.floorNum || S.floor || 1);
    return;
  }
  p55_baseEntity(ctx, e);
};

/* ---------- HUD：顶部楼层牌 / 底部面板 ---------- */
buildMapDOM = function () {
  if (MapScreen.root) hideLayer(MapScreen.root);
  const root = document.createElement('div');
  root.className = 'screen map-screen show p55-map';
  const isDungeon = !!MapScreen.fd.isDungeon;
  /* p56：联机楼层牌以服务端当前楼层为准，避免 20/40/60 层显示成本地存档的「第 1 层」 */
  const mpOn = (typeof MP !== 'undefined' && MP.active);
  const mpFloor = mpOn ? ((MP.layout && MP.layout.floor) || MP.floor || 0) : 0;
  const curFloor = mpFloor || S.floor;
  const title = isDungeon
    ? (MapScreen.fd.instIdx != null ? INST_DUNGEONS[MapScreen.fd.instIdx].name : '洞窟 Lv.' + MapScreen.fd.caveLevel)
    : ('第 ' + curFloor + ' 层');
  const sub = isDungeon ? '精英洞窟 · 危机四伏' : (themeName(MapScreen.floorNum) + ' · ' + THEME_EN[themeOf(MapScreen.floorNum)]);
  root.innerHTML =
    '<div class="map-top">' +
      '<div class="floor-tag">' +
        '<div class="fl-n">' + title + '</div>' +
        '<div class="fl-t">' + sub + ' · 探索 <span id="p55Explore">0%</span></div>' +
        '<div class="explore"><div class="eb"><i id="p55ExploreBar"></i></div></div>' +
      '</div>' +
      '<div class="map-tools">' +
        (isDungeon
          ? '<button class="tool" data-act="leave"><span class="ti">离</span><i>开</i></button>'
          : '<button class="tool" data-act="floors"><span class="ti">图</span><i>地图</i></button>') +
        '<button class="tool" data-act="shop"><span class="ti">商</span><i>商店</i></button>' +
        /* p56/p57：背包统一放底栏、设置统一放顶栏，顶栏不再重复 */
        '<button class="tool" data-act="set"><span class="ti">设</span><i>设置</i></button>' +
      '</div>' +
    '</div>' +
    '<div class="p55-threat" id="p55Threat"><b>威胁</b><span></span></div>' +
    '<div class="p55-prompt" id="p55Prompt"><span class="key">空格</span><span class="pt"></span><span class="key">点击</span></div>' +
    '<div class="map-bottom"><div class="hud-panel">' +
      '<div class="hud-toprow">' +
        '<div class="hp-wrap p55-hp">' +
          '<div class="hp-label"><span>生命</span><span id="hpTxt"></span></div>' +
          '<div class="hp-bar"><i id="hpFill"></i></div>' +
        '</div>' +
        '<div class="gold-box"><span>金币</span><b id="p55Gold">0</b></div>' +
      '</div>' +
      '<div class="chips" id="hudStats"></div>' +
      '<div class="hud-btns">' +
        '<button class="hbtn" data-act="bag">背包</button>' +
        '<button class="hbtn" data-act="skills">技能</button>' +
        /* p56：联机共享楼层不可自动探索，直接移除该按钮；单机保留 */
        (mpOn ? '' : '<button class="hbtn auto" data-act="auto" id="autoBtn">自动探索</button>') +
        /* p57：设置已在顶栏保留一个入口，底栏不再重复 */
      '</div>' +
    '</div></div>';
  document.getElementById('ui').appendChild(root);
  MapScreen.root = root;
  P55.promptEl = root.querySelector('#p55Prompt');
  P55.threatEl = root.querySelector('#p55Threat');
  P55.promptTxt = ''; P55.threatTxt = '';
  root.addEventListener('click', function (e) {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    Audio2.click();
    const a = b.dataset.act;
    if (a === 'bag') Screens.bag();
    else if (a === 'shop') Screens.shop();
    else if (a === 'set') Screens.settings();
    else if (a === 'skills') { if (typeof Screens.skills === 'function') Screens.skills(); }
    else if (a === 'floors') { if (typeof MP !== 'undefined' && MP.active && MP.mode === 'hall') MP.openFloorSwitch(); else Screens.floorSelect(); }
    else if (a === 'leave') { if (typeof MP !== 'undefined' && MP.active) { MP.askExitCave(); } else leaveDungeon(); }
    else if (a === 'auto') { if (typeof MP !== 'undefined' && MP.active) { toast('联机共享楼层不可自动探索', '#e0aa3c'); return; } autoDialog(); }
  });
  root.addEventListener('pointerdown', function (e) {
    if (e.target.closest('[data-act],.hud-panel,.map-top,.map-bottom,#guideBox,.mp-hud')) return;
    onWorldTap(e);
  });
  window.HUDRefresh = updateHUD;
  updateHUD();
};
updateHUD = function () {
  if (!MapScreen.root) return;
  /* p56：楼层牌标题跟随服务端当前楼层实时刷新（map DOM 只在首层构建一次） */
  const flNode = MapScreen.root.querySelector('.fl-n');
  if (flNode) {
    /* p78：家园访客态固定显示家园牌，避免 updateHUD 把「第 1 层」写回来 */
    if (typeof MP !== 'undefined' && MP.home) {
      if (flNode.textContent !== '家 园') flNode.textContent = '家 园';
      const ftNode = MapScreen.root.querySelector('.fl-t');
      if (ftNode) {
        const t = '迷宫家园 · ' + (typeof Homestead !== 'undefined' ? Homestead.themeName(MP.home.themeId) : '') + ' · 访客模式';
        if (ftNode.textContent !== t) ftNode.textContent = t;
      }
    } else {
      const mpOn = (typeof MP !== 'undefined' && MP.active);
      const mpFloor = mpOn ? ((MP.layout && MP.layout.floor) || MP.floor || 0) : 0;
      const f = MapScreen.fd || {};
      const t = f.isDungeon
        ? (f.instIdx != null ? INST_DUNGEONS[f.instIdx].name : '洞窟 Lv.' + f.caveLevel)
        : ('第 ' + (mpFloor || S.floor) + ' 层');
      if (flNode.textContent !== t) flNode.textContent = t;
    }
  }
  const st = playerStats();
  const hp = hpNow();
  const cache = MapScreen.hudCache || (MapScreen.hudCache = {});
  const pct = clamp(st.hpMax ? hp / st.hpMax : 0, 0, 1);
  const fill = MapScreen.root.querySelector('#hpFill');
  const txt = MapScreen.root.querySelector('#hpTxt');
  const w = (pct * 100).toFixed(1) + '%';
  if (fill && fill.style.width !== w) fill.style.width = w;
  const hpText = fmt(hp) + ' / ' + fmt(st.hpMax);
  if (txt && txt.textContent !== hpText) txt.textContent = hpText;
  const hpBox = MapScreen.root.querySelector('.p55-hp');
  if (hpBox) hpBox.classList.toggle('low', pct < 0.3);
  const gold = MapScreen.root.querySelector('#p55Gold');
  if (gold && gold.textContent !== fmt(S.gold)) gold.textContent = fmt(S.gold);
  const stats = MapScreen.root.querySelector('#hudStats');
  if (stats) {
    const c = S.sys && S.sys.contract;
    const keyChips = [
      ['白钥', String(keyCountNow(1)), '#e8e0c8', 'ic'],
      ['绿钥', String(keyCountNow(2)), '#8ed178', 'ic g']
    ];
    const chips = [
      ['攻击', fmt(st.atkMin) + '~' + fmt(st.atkMax), '#ffb08a', ''],
      ['防御', fmt(st.defMin) + '~' + fmt(st.defMax), '#a8c8ff', '']
    ].concat(keyChips).concat([
      c && c.floor === S.floor
        ? ['契', (c.name || '层契') + ' ' + Math.min(c.progress || 0, (c.goal && c.goal.target) || 0) + '/' + ((c.goal && c.goal.target) || 0), '#ffc0a8', '']
        : (countTablets() > 0 ? ['石板', countTablets() + '/10', '#e8d8bd', ''] : ['蓝钥', String(keyCountNow(3)), '#bcd8ff', 'ic b']),
      ['战力', fmt(power()), '#e8d8bd', '']
    ]);
    /* p92：10Hz 快照不再无条件重建 HUD；chips 内容不变就不写 DOM */
    const chipsHtml = chips.map(function (x) {
      return '<div class="chip2"><i class="' + x[3] + '" style="display:' + (x[3] ? 'inline-block' : 'none') + '"></i>' + x[0] + ' <b style="color:' + x[2] + '">' + x[1] + '</b></div>';
    }).join('');
    if (cache.p55Chips !== chipsHtml) {
      stats.innerHTML = chipsHtml;
      cache.p55Chips = chipsHtml;
    }
  }
  const explore = p55Explore();
  const ex = MapScreen.root.querySelector('#p55Explore');
  const eb = MapScreen.root.querySelector('#p55ExploreBar');
  if (ex && ex.textContent !== explore + '%') ex.textContent = explore + '%';
  if (eb && eb.style.width !== explore + '%') eb.style.width = explore + '%';
  const ab = MapScreen.root.querySelector('#autoBtn');
  if (ab) {
    const on = !!MapScreen.auto;
    if (ab.classList.contains('auto-on') !== on) ab.classList.toggle('auto-on', on);
    const md = AUTO_MODES[MapScreen.autoMode || S.autoMode || 'steady'];
    const label = on ? ('自动中 · ' + md.name.replace(/\s/g, '')) : ('自动探索 · ' + md.name.replace(/\s/g, ''));
    if (ab.textContent !== label) ab.textContent = label;
  }
};

/* ---------- 对话：648×940 半身立绘 / 508 身份牌 / 984×648 对话框 ---------- */
function p55KeyLabel(k, i) {
  if (/^[A-D]$/.test(k || '')) return '一二三四'['ABCD'.indexOf(k)];
  return k || '一二三'[i] || '一';
}
function p55OptTag(o, i) {
  const t = o.text || '';
  if (/走|离开|算了|不必/.test(t)) return { t: '离开', c: '' };
  if (/换|买|商|货|东西|赠/.test(t)) return { t: '商店', c: '' };
  if (/线索|异动|塔|外面|怎么|为何|为什么/.test(t)) return { t: '线索', c: 'jade' };
  return { t: '', c: '' };
}
Story.dialog = function (opt) {
  const ui = document.getElementById('ui');
  const mask = document.createElement('div');
  mask.className = 'dlg-mask p55-dlg';
  const id = opt.npcId || opt.name;
  const meta = p55NpcMeta(id);
  const artKey = opt.artKey || p55NpcArt({}, id);
  const tags = (opt.tags || meta.tags || []).slice(0, 3);
  const info = opt.info || meta.info;
  const role = opt.role || meta.role || '塔中故人';
  const trust = opt.trust != null ? opt.trust : (meta.trust || 0);
  const infoHTML = info ? (
    '<div class="p55-info">' +
      '<h4>人物档案</h4>' +
      info.map(function (r) { return '<div class="p55-irow"><span>' + r[0] + '</span><b>' + r[1] + '</b></div>'; }).join('') +
      '<div class="p55-irow" style="display:block"><span>信任</span><div class="p55-trust">' +
        [0, 1, 2, 3, 4].map(function (i) { return '<i class="' + (i < trust ? 'on' : '') + '"></i>'; }).join('') +
      '</div></div>' +
    '</div>'
  ) : '';
  mask.innerHTML =
    '<div class="p55-ptag">' + (meta.en || 'TOWER FOLK') + ' · ' + role.replace(/ ·.*/, '') + '</div>' +
    '<div class="p55-portrait">' +
      '<img id="p55PortraitImg" src="art/' + artKey + '.jpg?v=' + P55.version + '" alt="' + (opt.name || '') + '">' +
      '<canvas id="p55PortraitCv" width="648" height="940" style="display:none"></canvas>' +
    '</div>' +
    '<i class="p55-corner tl"></i><i class="p55-corner tr"></i>' +
    infoHTML +
    '<div class="p55-nameplate">' +
      '<div class="np-name" id="p55Name">' + (opt.name || '') + '</div>' +
      '<div class="np-role">' + role + '</div>' +
      '<div class="np-tags">' + tags.map(function (t, i) {
        return '<span class="tag2' + (i === 1 ? ' jade' : '') + '">' + t + '</span>';
      }).join('') + '</div>' +
    '</div>' +
    '<div class="p55-dlg-panel">' +
      '<div class="p55-dp-head"><span class="dp-name" id="p55DpName">' + (opt.name || '') + '</span>' +
        '<span class="dp-role">' + role + '</span><i class="dp-line"></i>' +
        '<span class="dp-hint">点击继续</span></div>' +
      '<div class="p55-text" id="dlgText"></div>' +
      '<div class="p55-opts" id="dlgOpts"></div>' +
      '<div class="p55-dp-foot"><span>' + (opt.foot || '塔中交谈 · 每次登塔可再听一段') + '</span><span class="blink">▼ 选择一项</span></div>' +
    '</div>';
  ui.appendChild(mask);
  lockUI();
  if (typeof MapScreen !== 'undefined' && MapScreen.root) MapScreen.root.classList.add('p55-talking');
  const nameEl = mask.querySelector('#p55Name');
  nameEl.style.color = opt.color || '#f8dc9c';
  const dpName = mask.querySelector('#p55DpName');
  dpName.style.color = opt.color || '#f8dc9c';
  // 立绘：优先占位图，缺图退回程序化半身像
  const img = mask.querySelector('#p55PortraitImg');
  const cv = mask.querySelector('#p55PortraitCv');
  img.onerror = function () {
    img.style.display = 'none';
    cv.style.display = 'block';
    const g = cv.getContext('2d');
    const cg = g.createRadialGradient(324, 300, 20, 324, 470, 620);
    cg.addColorStop(0, hexA(opt.color || '#a8783c', 0.5));
    cg.addColorStop(.6, 'rgba(30,20,13,.95)');
    cg.addColorStop(1, 'rgba(8,5,3,1)');
    g.fillStyle = cg; g.fillRect(0, 0, 648, 940);
    Art.drawPortrait(g, { id: id, color: opt.color || '#a8783c' }, 648);
  };
  const textEl = mask.querySelector('#dlgText');
  const optsEl = mask.querySelector('#dlgOpts');
  const intro = (opt.lines || []).slice();
  let lines = intro;
  let idx = -1, stage = 'intro', chosen = false;
  let full = '', timer = null, optsAt = 0;
  function showLine() {
    const ln = lines[idx] || { n: '', t: '' };
    const nm = (ln.n === '笙' && typeof heroDef === 'function') ? heroDef(S.hero).name : ln.n;
    const speaker = nm ? ('<span class="n">' + nm + '：</span>') : '';
    full = speaker + ln.t;
    let shown = 0;
    textEl.innerHTML = '';
    clearInterval(timer);
    timer = setInterval(function () {
      shown += 2;
      if (shown >= full.length) {
        clearInterval(timer); timer = null;
        textEl.innerHTML = full;
      } else textEl.innerHTML = full.slice(0, shown);
    }, 20);
  }
  function complete() {
    if (timer) { clearInterval(timer); timer = null; }
    textEl.innerHTML = full;
  }
  function showOpts() {
    optsAt = performance.now();
    textEl.innerHTML = '<span style="color:#b69c78;font-size:25px">（选择你的回答）</span>';
    optsEl.innerHTML = '';
    (opt.opts || []).forEach(function (o, i) {
      const b = document.createElement('button');
      b.className = 'p55-opt';
      const tag = p55OptTag(o, i);
      b.innerHTML = '<span class="k">' + p55KeyLabel(o.key, i) + '</span><span class="ot">' + o.text + '</span>' +
        (tag.t ? '<span class="oe"><span class="tag2 ' + tag.c + '">' + tag.t + '</span></span>' : '');
      b.onclick = function (ev) {
        ev.stopPropagation();
        if (chosen) return;
        chosen = true;
        Audio2.beep(760, 0.08, 'triangle', 0.07);
        if (opt.onChoice) opt.onChoice(o.key, (performance.now() - optsAt) / 1000);
        optsEl.innerHTML = '';
        const reply = (o.reply || []).map(function (r) { return { n: r.n, t: r.t }; });
        if (reply.length) {
          stage = 'reply'; lines = reply; idx = 0; showLine();
        } else {
          stage = 'post'; lines = (opt.post || []).map(function (p) { return { n: p.n, t: p.t }; }); idx = -1;
          if (lines.length) { idx = 0; showLine(); } else done();
        }
      };
      optsEl.appendChild(b);
    });
  }
  function step() {
    if (stage === 'intro' || stage === 'reply' || stage === 'post') {
      if (idx + 1 < lines.length) { idx++; showLine(); return; }
      if (stage === 'intro' && !chosen && opt.opts && opt.opts.length) { showOpts(); return; }
      if (stage === 'intro') { stage = 'post'; lines = (opt.post || []).map(function (p) { return { n: p.n, t: p.t }; }); idx = -1; if (lines.length) { idx = 0; showLine(); } else done(); return; }
      if (stage === 'reply') { stage = 'post'; lines = (opt.post || []).map(function (p) { return { n: p.n, t: p.t }; }); idx = -1; if (lines.length) { idx = 0; showLine(); } else done(); return; }
      done();
    }
  }
  function advance() {
    if (timer) { complete(); return; }
    step();
  }
  function done() {
    clearInterval(timer);
    hideLayer(mask);
    unlockUI();
    if (typeof MapScreen !== 'undefined' && MapScreen.root) MapScreen.root.classList.remove('p55-talking');
    if (Story.keyHandler) { document.removeEventListener('keydown', Story.keyHandler); Story.keyHandler = null; }
    if (opt.onDone) opt.onDone();
  }
  mask.onclick = function (e) {
    if (e.target.closest('.p55-opt')) return;
    advance();
  };
  Story.keyHandler = function (e) {
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); advance(); }
  };
  document.addEventListener('keydown', Story.keyHandler);
  step();
};

/* 偶遇 NPC：改为对话三入口（赠礼 / 听他说 / 离开），不再弹通用 modal */
openNpc = function (ent) {
  const def = npcDef(ent.npcType || 0);
  const meta = p55NpcMeta('npctype' + (def.id || 0));
  MapScreen.dialogOpen = true;
  Story.dialog({
    name: def.name, color: def.color, npcId: 'npc' + (def.artSet != null ? def.artSet : 0), role: def.role || meta.role, tags: ['可交谈', '赠礼'],
    artKey: def.art || p55NpcArt(def, 'npctype' + (def.id || 0)),
    lines: [{ n: def.name, t: def.dialog }],
    opts: [
      { key: '一', text: '收下这份心意。', reply: [{ n: def.name, t: '拿好。往上走，别回头。' }] },
      { key: '二', text: '这塔里，还有活人吗？', reply: [{ n: def.name, t: '有。都在往上走，或者往下看。' }] },
      { key: '三', text: '我先走了。', reply: [] }
    ],
    onChoice: function (k) {
      if (k !== '一') return;
      if (isPicked(MapScreen.mapKey, ent.uid)) { toast('赠礼已收过'); return; }
      if (def.gift === 'randomEquip') { const id = randomEquipForFloor(MapScreen.floorNum, 2); addEquip(id); toast('获得 ' + eqTpl(id).name); }
      else { const lv = clamp(MapScreen.floorNum, 1, 99); addChest(lv, 1); toast('获得 宝箱 Lv' + lv); }
      markPicked(MapScreen.mapKey, ent.uid); save(); updateHUD(); Audio2.coin();
    },
    onDone: function () { MapScreen.dialogOpen = false; }
  });
};

/* ---------- 商店：960×1424（商店 / 委托 / 兑换） ---------- */
Screens.shop = function (fromHome) {
  const ui = document.getElementById('ui');
  const wrap = document.createElement('div');
  wrap.className = 'screen show p55-shop-screen';
  let tab = 'shop';
  let page = 0;
  const PAGE = 6;
  /* p57：货架刷新批次 —— 每次刷新重排货架顺序、清空售罄并重置分页 */
  let shelfSeq = 0;
  /* p56：兑换页恢复筛选/搜索/排序（对齐 p48 前商店） */
  let fType = 'all', fRarity = -1, fSort = 'rarity', fKey = '';
  wrap.innerHTML =
    '<div class="p55-shop-bg"></div>' +
    '<div class="p55-shop">' +
      '<i class="p55-corner tl"></i><i class="p55-corner tr"></i><i class="p55-corner bl"></i><i class="p55-corner br"></i>' +
      '<div class="p55-shop-head">' +
        '<div class="p55-ava"><img src="art/npc_meiniang.jpg?v=' + P55.version + '" alt="梅娘"></div>' +
        '<div class="p55-shop-tt"><h3>梅 娘 · 行 脚 货 郎</h3><div class="sub">第 ' + (S.floor || 1) + ' 层停留 · 只在子时开张</div></div>' +
        '<span class="p55-shop-lv">好感 3 / 5</span>' +
        '<button class="p55-close" id="p55ShopClose">×</button>' +
      '</div>' +
      '<div class="p55-tabs" id="p55Tabs">' +
        '<button class="p55-tab on" data-tab="shop">商 店<em></em></button>' +
        '<button class="p55-tab" data-tab="task">委 托<em></em></button>' +
        '<button class="p55-tab" data-tab="exchange">兑 换</button>' +
      '</div>' +
      '<div class="p55-cur">持有 <b id="p55ShopGold">' + fmt(S.gold) + '</b> 金币 <b style="color:#7fe8ff" id="p55ShopDia">' + S.diamond + '</b> 钻石' +
        '<span class="sp"></span><span class="shelf-tip">常驻货架 · 离开后刷新售罄</span></div>' +
      '<div class="p55-filter" id="p55Filter"></div>' +
      '<div class="p55-task" id="p55Task"></div>' +
      '<div class="p55-list" id="p55List"></div>' +
      '<div class="p55-pager" id="p55Pager"></div>' +
      '<div class="p55-shop-foot"><span class="quote"><b>梅娘：</b>塔里的东西都有价，命也是。想清楚了再开口。</span>' +
        '<button class="p55-refresh" id="p55Refresh">刷 新 货 架</button></div>' +
    '</div>';
  Screens.pushOverlay(wrap);
  const list = wrap.querySelector('#p55List');
  const pager = wrap.querySelector('#p55Pager');
  const taskBox = wrap.querySelector('#p55Task');
  const tabs = wrap.querySelector('#p55Tabs');
  const filterBox = wrap.querySelector('#p55Filter');
  const escFn = Screens.pushEsc(function () { close(); return true; });
  let shopClosed = false;
  function close() {
    if (shopClosed) return;
    shopClosed = true;
    Screens.removeEsc(escFn);
    Screens.popOverlay();
    if (fromHome) Screens.home(); else if (MapScreen.running) updateHUD();
  }
  wrap.querySelector('#p55ShopClose').onclick = function () { Audio2.click(); close(); };
  wrap.querySelector('#p55Refresh').onclick = function () {
    Audio2.click();
    if (typeof Sys !== 'undefined' && Sys.rollCommissions) Sys.rollCommissions(true);
    P55.sold = {};
    shelfSeq++;
    page = 0;
    const tip = wrap.querySelector('.p55-cur .shelf-tip');
    if (tip) tip.textContent = '第 ' + shelfSeq + ' 次刷新 · 售罄已重置';
    render();
    toast('货架已刷新 · 售罄状态已重置', '#f0c478');
  };
  tabs.onclick = function (e) {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    tab = b.dataset.tab; page = 0; Audio2.click();
    tabs.querySelectorAll('.p55-tab').forEach(function (x) { x.classList.toggle('on', x.dataset.tab === tab); });
    render();
  };
  function walletShop() { return typeof walletOnline === 'function' && walletOnline(); }
  function renderWallet() {
    const g = wrap.querySelector('#p55ShopGold'), d = wrap.querySelector('#p55ShopDia');
    if (g) g.textContent = fmt(S.gold);
    if (d) d.textContent = S.diamond;
  }
  function soldKey(k) { return tab + ':' + k; }
  function isSold(k) { return !!P55.sold[soldKey(k)]; }
  function markSold(k) { P55.sold[soldKey(k)] = 1; }
  /* 商品行 */
  function row(opt) {
    const d = document.createElement('div');
    d.className = 'p55-srow' + (opt.sold ? ' sold' : '') + (opt.onOpen ? ' clickable' : '');
    d.innerHTML =
      '<span class="p55-sicon ' + (opt.tone || '') + '">' + (opt.icon ? '' : opt.glyph) + '</span>' +
      '<div class="p55-stx"><b>' + opt.name + (opt.rar ? ' <span class="r" style="color:' + opt.rarColor + '">' + opt.rar + '</span>' : '') + '</b>' +
        '<span>' + opt.desc + '</span></div>' +
      '<div class="p55-sprice">' + opt.priceLabel + '<b>' + opt.price + '</b></div>' +
      '<button class="p55-sbuy"' + (opt.sold ? ' disabled' : '') + '>' + (opt.sold ? '今 日 售 罄' : (opt.btn || '购 买')) + '</button>';
    /* p56：装备图片直接放进图标位，保留 p48 前的视觉信息 */
    if (opt.icon) {
      const ic = d.querySelector('.p55-sicon');
      ic.innerHTML = '';
      ic.appendChild(opt.icon);
    }
    if (!opt.sold && opt.onBuy) d.querySelector('.p55-sbuy').onclick = function (ev) { ev.stopPropagation(); opt.onBuy(); };
    if (opt.disabled) d.querySelector('.p55-sbuy').disabled = true;
    if (opt.onOpen) d.onclick = function (ev) { if (ev.target.closest('.p55-sbuy')) return; opt.onOpen(); };
    list.appendChild(d);
    return d;
  }
  function buyPotion(p) {
    const key = 'potion' + p.id;
    if (walletShop()) { MP.buy('potion', p.id, 1, function (res) { if (!res || !res.ok) return; markSold(key); Audio2.coin(); renderWallet(); render(); }); return; }
    if (!spend(p.price, 0)) { toast('金币不足'); return; }
    addPotion(p.id, 1); markSold(key); toast('购得 ' + p.name); Audio2.coin(); renderWallet(); render();
  }
  function buyKey(k) {
    const key = 'key' + k.id;
    const diamond = !!KEY_DIAMOND[k.id], price = KEY_PRICES[k.id];
    if (walletShop()) { MP.buy('key', k.id, 1, function (res) { if (!res || !res.ok) return; markSold(key); Audio2.coin(); renderWallet(); render(); }); return; }
    if (diamond) { if (!spend(0, price)) { toast('钻石不足'); return; } }
    else if (!spend(price, 0)) { toast('金币不足'); return; }
    addKey(k.id, 1); markSold(key); toast('购得 ' + keyLabel(k.id)); Audio2.coin(); renderWallet(); render();
  }
  function buyScroll(idx, d0) {
    const key = 'scroll' + idx;
    if (walletShop()) { MP.buy('scroll', idx, 1, function (res) { if (!res || !res.ok) return; markSold(key); Audio2.coin(); renderWallet(); render(); }); return; }
    if (d0.diamond) { if (!spend(0, d0.price)) { toast('钻石不足'); return; } }
    else if (!spend(d0.price, 0)) { toast('金币不足'); return; }
    addScroll(idx, 1); markSold(key); toast('购得 ' + d0.name + '卷轴'); Audio2.coin(); renderWallet(); render();
  }
  function buyEquip(tpl) {
    const key = 'equip' + tpl.id;
    if (walletShop()) { MP.buy('equip', tpl.id, 1, function (res) { if (!res || !res.ok) return; markSold(key); Audio2.coin(); renderWallet(); render(); }); return; }
    if (tpl.useDiamond) { if (!spend(0, tpl.price)) { toast('钻石不足'); return; } }
    else if (!spend(tpl.price, 0)) { toast('金币不足'); return; }
    addEquip(tpl.id); markSold(key); toast('购得 ' + tpl.name); Audio2.coin(); renderWallet(); render();
  }
  /* p56：恢复 p48 前的装备详情：图标、与已装备对比、套装加成，保留 p55 弹窗外观 */
  function equipDetail(tpl) {
    const cur = S.equipped[tpl.type];
    const sCur = cur ? itemStats(cur) : null;
    const val = function (a, b) { return ((a || 0) + (b || 0)) / 2; };
    const rows = [
      ['生命', tpl.hp.max, sCur ? sCur.hp : 0],
      ['攻击', val(tpl.atk.min, tpl.atk.max), sCur ? val(sCur.atkMin, sCur.atkMax) : 0],
      ['防御', val(tpl.def.min, tpl.def.max), sCur ? val(sCur.defMin, sCur.defMax) : 0],
      ['攻速', tpl.spd.max, sCur ? sCur.spd : 0],
      ['暴击', tpl.crit.max, sCur ? sCur.crit : 0],
      ['幸运', tpl.luk.max, sCur ? sCur.luk : 0]
    ];
    const cmpTag = function (a, b) {
      const d = Math.round((a || 0) - (b || 0));
      return d === 0 ? '<span style="color:#8a7356">±0</span>' : d > 0 ? '<span style="color:#8ed178">+' + fmt(d) + '</span>' : '<span style="color:#ef5f42">' + fmt(d) + '</span>';
    };
    const body =
      '<div style="display:flex;gap:18px;align-items:center">' +
        '<div id="p55EqIc"></div>' +
        '<div style="flex:1;min-width:0">' +
          '<div style="font-size:34px;color:' + RARITY[tpl.rarity].color + '">' + tpl.name + '</div>' +
          '<div style="font-size:21px;color:#8a7356">' + rarityName(tpl.rarity) + ' · ' + SLOT_NAME[tpl.type] +
            (tpl.type === 'weapon' ? (' · ' + WEAPON_KIND_NAME[weaponKindOf(tpl)]) : '') + ' · ' + (tpl.setName || '散件') + '套</div>' +
          '<div style="font-size:20px;color:#b69c78;margin-top:6px">' +
            (cur ? ('对比已装备「' + eqTpl(cur.tplId).name + '」') : '当前部位未装备') + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="p55-sds">' +
        rows.map(function (r) {
          return '<div class="p55-sds-row"><span>' + r[0] + '</span><b>' + fmt(r[1]) + ' ' + cmpTag(r[1], r[2]) + '</b></div>';
        }).join('') +
      '</div>' +
      '<div style="font-size:20px;color:#b69c78;margin-top:12px">' + setBonusText(tpl.setName ? (((equipSetCounts().find(function (s) { return s.name === tpl.setName; }) || {}).count) || 0) : 0, tpl.skill) + '</div>' +
      '<div style="font-size:20px;color:#b69c78;margin-top:6px">套装：' + (tpl.setName || '—') + ' · 大招「' + (tpl.skill || '—') + '」</div>';
    const m = Screens.modal({
      title: '商 品 详 情', sub: SLOT_NAME[tpl.type] + ' · ' + rarityName(tpl.rarity), body,
      buttons: [{ label: '购 买 · ' + (tpl.useDiamond ? '◆ ' : '● ') + fmt(tpl.price), cls: 'gold', fn: function () { buyEquip(tpl); } }, { label: '关 闭', cls: 'ghost' }]
    });
    /* p57：商店整体在 2100 层，详情弹窗必须再高一层，否则会被货架整屏遮住 */
    m.style.zIndex = '2200';
    const box = m.querySelector('#p55EqIc');
    if (box) box.appendChild(iconEl('equip', equipIconMeta(tpl), 112));
  }
  /* p56：兑换页筛选（部位 / 品质 / 排序 / 模糊搜索） */
  function priceVal(tpl) { return tpl.useDiamond ? tpl.price * 10000 : tpl.price; }
  function sortEquips(arr) {
    const typeOrder = { weapon: 0, armor: 1, helmet: 2, shoe: 3, necklace: 4, ring: 5 };
    const cmp = {
      rarity: function (a, b) { return b.rarity - a.rarity || typeOrder[a.type] - typeOrder[b.type] || a.name.localeCompare(b.name); },
      priceAsc: function (a, b) { return priceVal(a) - priceVal(b) || b.rarity - a.rarity; },
      priceDesc: function (a, b) { return priceVal(b) - priceVal(a) || b.rarity - a.rarity; },
      type: function (a, b) { return typeOrder[a.type] - typeOrder[b.type] || b.rarity - a.rarity || a.name.localeCompare(b.name); },
      name: function (a, b) { return a.name.localeCompare(b.name, 'zh'); }
    };
    return arr.sort(cmp[fSort] || cmp.rarity);
  }
  function matchEquip(tpl) {
    if (fType !== 'all' && tpl.type !== fType) return false;
    if (fRarity >= 0 && tpl.rarity !== fRarity) return false;
    if (fKey) {
      const hay = (tpl.name + ' ' + (tpl.setName || '') + ' ' + SLOT_NAME[tpl.type] + ' ' + rarityName(tpl.rarity)).toLowerCase();
      if (hay.indexOf(fKey.toLowerCase()) < 0) return false;
    }
    return true;
  }
  function renderFilters() {
    if (!filterBox) return;
    filterBox.innerHTML = '';
    if (tab !== 'exchange') { filterBox.style.display = 'none'; return; }
    filterBox.style.display = '';
    const search = document.createElement('div');
    search.className = 'p55-search';
    search.innerHTML = '<span>搜</span>';
    const inp = document.createElement('input');
    inp.id = 'p55Search';
    inp.placeholder = '模糊搜索：名称 / 套装 / 部位';
    inp.value = fKey;
    inp.oninput = function () { fKey = inp.value.trim(); page = 0; render(); };
    search.appendChild(inp);
    filterBox.appendChild(search);
    const chipRow = function (label, items, cur, onPick, colorOf) {
      const rowEl = document.createElement('div');
      rowEl.className = 'p55-frow';
      if (label) {
        const lb = document.createElement('span');
        lb.className = 'p55-flabel';
        lb.textContent = label;
        rowEl.appendChild(lb);
      }
      items.forEach(function (it) {
        const b = document.createElement('button');
        b.className = 'p55-fchip' + (String(cur) === String(it[0]) ? ' on' : '');
        b.textContent = it[1];
        if (colorOf) b.style.color = colorOf(it[0], it[1]);
        b.onclick = function () { onPick(it[0]); Audio2.click(); renderFilters(); render(); };
        rowEl.appendChild(b);
      });
      filterBox.appendChild(rowEl);
    };
    chipRow('部位', [['all', '全部'], ['weapon', '武器'], ['armor', '衣服'], ['helmet', '帽子'], ['shoe', '鞋子'], ['necklace', '项链'], ['ring', '戒指']], fType, function (v) { fType = v; page = 0; });
    const rarities = [['-1', '全部']].concat(RARITY.map(function (r, i) { return [String(i), r.name]; }));
    chipRow('品质', rarities, String(fRarity), function (v) { fRarity = parseInt(v, 10); page = 0; }, function (v) {
      const r = parseInt(v, 10);
      return r < 0 ? '#b69c78' : RARITY[r].color;
    });
    chipRow('排序', [['rarity', '品质'], ['priceAsc', '价格↑'], ['priceDesc', '价格↓'], ['type', '部位'], ['name', '名称']], fSort, function (v) { fSort = v; page = 0; });
  }
  function renderTask() {
    const cs = (S.sys && S.sys.commissions && S.sys.commissions.list) || [];
    const c = cs[0];
    if (!c) { taskBox.innerHTML = ''; taskBox.style.display = 'none'; return; }
    taskBox.style.display = '';
    const tpl = (Sys.commissionTemplates() || []).find(function (t) { return t.id === c.id; }) || {};
    const done = c.progress >= c.target;
    taskBox.innerHTML =
      '<div class="p55-task-ic">令</div>' +
      '<div class="p55-task-tx"><b>' + c.name + ' · ' + String(tpl.desc || '').replace('{n}', c.target) + '</b>' +
        '<span>奖励：金币 ×' + Math.round((tpl.reward && tpl.reward.goldBase || 0) + (S.maxFloor || 1) * (tpl.reward && tpl.reward.goldPerFloor || 0)) + (tpl.reward && tpl.reward.diamond ? ' · 钻石 ×' + tpl.reward.diamond : '') + '</span>' +
        '<div class="p55-prog">' + [0, 1, 2].map(function (i) {
          const seg = c.target / 3;
          return '<i class="' + (c.progress >= seg * (i + 1) ? 'on' : '') + '"></i>';
        }).join('') + '</div></div>' +
      '<button class="p55-task-btn" ' + (done && !c.claimed ? '' : 'disabled') + '>' + (c.claimed ? '已领取' : done ? '领 取' : '进行中') + '</button>';
    const btn = taskBox.querySelector('.p55-task-btn');
    if (btn && done && !c.claimed) btn.onclick = function () {
      const r = Sys.claimCommission(0);
      if (!r.ok) { toast('尚未完成或已领取'); return; }
      Audio2.beep(880, 0.14, 'triangle', 0.06);
      toast('委托奖励：' + fmt(r.gold) + ' 金' + (r.diamond ? ' · ' + r.diamond + ' 钻' : '') + (r.refreshed ? ' · 委托已刷新' : ''), '#f0c478');
      renderWallet(); render();
    };
  }
  function pagerRender(total) {
    pager.innerHTML = '';
    if (total <= PAGE) return;
    const pages = Math.ceil(total / PAGE);
    if (page >= pages) page = pages - 1;
    if (page < 0) page = 0;
    const prev = document.createElement('button');
    prev.className = 'p55-pbtn'; prev.textContent = '上一页'; prev.disabled = page <= 0;
    prev.onclick = function () { if (page > 0) { page--; Audio2.click(); render(); } };
    const info = document.createElement('span');
    info.className = 'p55-pinfo'; info.textContent = '第 ' + (page + 1) + ' / ' + pages + ' 页 · 共 ' + total + ' 件';
    const next = document.createElement('button');
    next.className = 'p55-pbtn'; next.textContent = '下一页'; next.disabled = page >= pages - 1;
    next.onclick = function () { if (page < pages - 1) { page++; Audio2.click(); render(); } };
    pager.appendChild(prev); pager.appendChild(info); pager.appendChild(next);
  }
  function render() {
    renderTask();
    renderWallet();
    renderFilters();
    const cnt = wrap.querySelectorAll('.p55-tab em');
    const cs = (S.sys && S.sys.commissions && S.sys.commissions.list) || [];
    if (cnt[1]) cnt[1].textContent = cs.filter(function (c) { return !c.claimed && c.progress >= c.target; }).length || '';
    if (cnt[0]) cnt[0].textContent = '';
    list.innerHTML = '';
    if (tab === 'shop') {
      const goods = [];
      DB.potions.items.forEach(function (p) { goods.push({ type: 'potion', v: p }); });
      DB.keys.items.forEach(function (k) { goods.push({ type: 'key', v: k }); });
      INST_DUNGEONS.forEach(function (d, i) { goods.push({ type: 'scroll', v: d, idx: i + 1 }); });
      /* p57：刷新后重排货架，保证「刷新货架」有可见变化（价格仍以服务端/配置为准） */
      if (shelfSeq) {
        let s = shelfSeq * 9301 + 49297;
        const rnd = function () { s = (s * 9301 + 49297) % 233280; return s / 233280; };
        for (let i = goods.length - 1; i > 0; i--) {
          const j = Math.floor(rnd() * (i + 1));
          const t = goods[i]; goods[i] = goods[j]; goods[j] = t;
        }
      }
      pagerRender(goods.length);
      goods.slice(page * PAGE, page * PAGE + PAGE).forEach(function (g) {
        if (g.type === 'potion') {
          const p = g.v;
          const pColor = ['#e8ecf2', '#5fe07a', '#4aa8ff', '#b46cff', '#ff9b45', '#ff6ad5'][p.id] || '#e8ecf2';
          row({
            icon: iconEl('potion', { id: p.id, color: pColor }, 78), tone: '', name: p.name, rar: '凡品', rarColor: '#c8b89a',
            desc: '战斗外使用 · 恢复 ' + fmt(p.heal) + ' 生命 · 持有 ' + countOf('potion', p.id),
            priceLabel: '单价', price: fmt(p.price), sold: isSold('potion' + p.id),
            onBuy: function () { buyPotion(p); }
          });
        } else if (g.type === 'key') {
          const k = g.v, dia = !!KEY_DIAMOND[k.id];
          row({
            glyph: '钥', tone: k.id === 2 ? 'g' : k.id >= 4 ? 'p' : 'b', name: keyLabel(k.id), rar: dia ? '珍品' : '凡品', rarColor: dia ? '#d8c4ff' : '#c8b89a',
            desc: (k.id === 6 ? '塔顶之锁的备用钥匙' : '开启 ' + k.name + '之门') + ' · 持有 ' + keyCountNow(k.id),
            priceLabel: dia ? '钻石' : '单价', price: fmt(KEY_PRICES[k.id]), sold: isSold('key' + k.id),
            onBuy: function () { buyKey(k); }
          });
        } else {
          const d0 = g.v, idx = g.idx;
          row({
            icon: iconEl('scroll', { id: idx }, 78), tone: 'p', name: d0.name + '卷轴', rar: '副本', rarColor: '#d8c4ff',
            desc: '第 ' + d0.floor + ' 层使用 · ' + d0.desc,
            priceLabel: d0.diamond ? '钻石' : '单价', price: fmt(d0.price), sold: isSold('scroll' + idx),
            onBuy: function () { buyScroll(idx, d0); }
          });
        }
      });
    } else if (tab === 'task') {
      const cs2 = (S.sys && S.sys.commissions && S.sys.commissions.list) || [];
      pagerRender(cs2.length);
      cs2.forEach(function (c) {
        const tpl = (Sys.commissionTemplates() || []).find(function (t) { return t.id === c.id; }) || {};
        const done = c.progress >= c.target;
        const gold = Math.round((tpl.reward && tpl.reward.goldBase || 0) + (S.maxFloor || 1) * (tpl.reward && tpl.reward.goldPerFloor || 0));
        row({
          glyph: '令', tone: 'g', name: c.name + ' · ' + Math.min(c.progress, c.target) + ' / ' + c.target,
          rar: done ? '可领取' : '进行中', rarColor: done ? '#8ed178' : '#c8b89a',
          desc: String(tpl.desc || '').replace('{n}', c.target) + ' · 奖励 ' + fmt(gold) + ' 金' + (tpl.reward && tpl.reward.diamond ? ' + ' + tpl.reward.diamond + ' 钻' : ''),
          priceLabel: '进度', price: Math.min(c.progress, c.target) + '/' + c.target,
          sold: c.claimed, disabled: !done, btn: done ? '领 取' : '进行中',
          onBuy: function () {
            const r = Sys.claimCommission(cs2.indexOf(c));
            if (!r.ok) { toast('尚未完成或已领取'); return; }
            Audio2.beep(880, 0.14, 'triangle', 0.06);
            toast('委托奖励：' + fmt(r.gold) + ' 金' + (r.diamond ? ' · ' + r.diamond + ' 钻' : ''), '#f0c478');
            renderWallet(); render();
          }
        });
      });
      // 层契信息
      const ct = S.sys && S.sys.contract;
      if (ct && ct.floor === S.floor) {
        const d = document.createElement('div');
        d.className = 'p55-note';
        d.textContent = '本层已签「' + ct.name + '」 · 进度 ' + Math.min(ct.progress || 0, (ct.goal && ct.goal.target) || 0) + '/' + ((ct.goal && ct.goal.target) || 0);
        list.appendChild(d);
      }
    } else {
      // 兑换：恢复筛选/搜索/排序，默认按品质排列（对齐 p48 前商店）
      const allEq = DB.equips.items.slice();
      const eqs = sortEquips(allEq.filter(matchEquip));
      pagerRender(eqs.length);
      eqs.slice(page * PAGE, page * PAGE + PAGE).forEach(function (tpl) {
        row({
          icon: iconEl('equip', equipIconMeta(tpl), 78), tone: tpl.rarity >= 4 ? 'p' : tpl.rarity >= 2 ? 'b' : '',
          name: tpl.name, rar: rarityName(tpl.rarity), rarColor: RARITY[tpl.rarity].color,
          desc: SLOT_NAME[tpl.type] + ' · ' + (tpl.setName || '散件') + '套 · 战力 ' + fmt(Math.round((tpl.atk.max + tpl.def.max) * 0.6 + tpl.hp.max * 0.12)),
          priceLabel: tpl.useDiamond ? '钻石' : '单价', price: fmt(tpl.price),
          sold: isSold('equip' + tpl.id),
          onOpen: function () { equipDetail(tpl); },
          onBuy: function () { buyEquip(tpl); }
        });
      });
    }
  }
  render();
  return wrap;
};

/* ------------------------------------------------
   p55 样式在 css/style.css 末尾（.p55-* / .p55-map 等）
   ------------------------------------------------ */
