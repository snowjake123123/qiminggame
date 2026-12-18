/* p58：战斗视觉升级（表现层）
   - 主题分层背景：远景 / 中景 / 地面 / 前景剪影 + 视差 + 雾气 + 环境粒子，竞技场独立背景
   - 攻击演出：近战突进刀光弧、远程弹道拖尾、技能蓄力光效
   - 命中反馈：闪白、火花、伤害数字（暴击更大）、震屏、死亡溶解余烬
   - 脚底：柔和阴影 + 主题光环灵纹（替代硬边圆圈）
   设计约束：不参与任何数值与回合推进；静态层预烘焙（810×1440，最多缓存 3 套）；
             粒子有硬上限；低配设备自动降级。两套战斗（battle.js / tbattle.js）与地图共用。 */
const P58 = {
  version: '20261219p58',
  MAXP: 150,              // 单场景粒子硬上限
  bakes: {}, order: [], cap: 4,
  low: false,
  _shadow: null, _fog: {}, _fogOrder: []
};

/* ---------- 主题配色：与 THEME_STYLE 对应的十档主题 + 竞技场 ---------- */
const P58_THEME = [
  { sky: ['#25150f', '#3a2318', '#0c0806'], far: '#150c08', mid: '#201310', grd: '#120b08', mist: '255,170,100', mote: '255,200,140', rune: '255,175,105', kind: 'tower' },
  { sky: ['#101a12', '#1c2a1a', '#070b07'], far: '#0a120c', mid: '#12200f', grd: '#0a1009', mist: '130,210,150', mote: '180,235,190', rune: '140,215,150', kind: 'rot' },
  { sky: ['#241a10', '#3a2a18', '#0d0a06'], far: '#171008', mid: '#241a10', grd: '#130d07', mist: '235,195,130', mote: '255,225,175', rune: '235,195,120', kind: 'dust' },
  { sky: ['#0a0d1c', '#161a33', '#05060c'], far: '#080a16', mid: '#101228', grd: '#080a14', mist: '130,170,250', mote: '180,210,255', rune: '150,185,255', kind: 'abyss' },
  { sky: ['#1e1210', '#331d16', '#0b0706'], far: '#120806', mid: '#20120e', grd: '#100908', mist: '225,130,80', mote: '255,175,115', rune: '225,140,80', kind: 'rust' },
  { sky: ['#12141a', '#22252e', '#070809'], far: '#0d0f14', mid: '#1a1d24', grd: '#0d0f12', mist: '190,200,215', mote: '220,235,245', rune: '205,215,230', kind: 'bone' },
  { sky: ['#2a0d06', '#43180a', '#0e0503'], far: '#1a0704', mid: '#2a0e07', grd: '#150705', mist: '255,120,60', mote: '255,170,90', rune: '255,120,55', kind: 'magma' },
  { sky: ['#0e1a11', '#1c2c18', '#060b07'], far: '#0a130c', mid: '#13200f', grd: '#0a110b', mist: '140,205,135', mote: '190,240,170', rune: '150,215,140', kind: 'moss' },
  { sky: ['#0b1220', '#1b2840', '#05070c'], far: '#0a1120', mid: '#121c30', grd: '#080c16', mist: '170,220,255', mote: '215,240,255', rune: '180,225,255', kind: 'frost' },
  { sky: ['#160a18', '#2a1030', '#08040a'], far: '#0f0612', mid: '#1c0c22', grd: '#0d060f', mist: '200,120,255', mote: '230,180,255', rune: '210,130,255', kind: 'apex' }
];
const P58_ARENA = {
  sky: ['#0a1024', '#16234a', '#05070f'], far: '#070b18', mid: '#0d1428', grd: '#0b0f1c',
  mist: '150,180,255', mote: '190,220,255', rune: '255,205,120', kind: 'arena'
};

P58.cfg = function (floor, arena) {
  if (arena) return P58_ARENA;
  let ti = 0;
  try { ti = typeof themeOf === 'function' ? themeOf(floor || 1) : 0; } catch (e) { ti = 0; }
  return P58_THEME[clamp(ti, 0, 9)] || P58_THEME[0];
};
/* 十六进制转 rgba：立柱等元素需要按高度渐隐，避免变成一排「栅栏」 */
P58.hexA = function (hex, a) {
  const h = String(hex || '#000').replace('#', '');
  const s = h.length === 3 ? h.split('').map(function (c) { return c + c; }).join('') : h;
  const n = parseInt(s, 16) || 0;
  return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
};

/* ---------- 静态层预烘焙 ----------
   性能取舍：远景 + 中景合成一张不透明底图（1104×1920，留 24px 视差余量），
   地面单独一张 1080×960 贴底。每帧只做两次 1:1 贴图，避免全屏半透明混合与缩放。 */
P58.baked = function (key, w, h, build, ox, oy) {
  const hit = this.bakes[key];
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.translate(ox || 0, oy || 0);
  try { build(g, w, h); } catch (e) {}
  this.bakes[key] = { c: c };
  this.order.push(key);
  while (this.order.length > this.cap) {
    const k = this.order.shift();
    delete this.bakes[k];
  }
  return this.bakes[key];
};
P58.buildScene = function (cfg) {
  return function (x, W, H) {
    P58.buildFar(cfg)(x, W, H);
    P58.buildMid(cfg)(x, W, H);
  };
};

/* 远景：天空 / 星点 / 天体 / 地标剪影 */
P58.buildFar = function (cfg) {
  return function (x, W, H) {
    const sky = x.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, cfg.sky[0]);
    sky.addColorStop(0.52, cfg.sky[1]);
    sky.addColorStop(1, cfg.sky[2]);
    x.fillStyle = sky; x.fillRect(0, 0, W, H);
    const kind = cfg.kind;
    const starN = (kind === 'frost' || kind === 'abyss' || kind === 'apex' || kind === 'arena') ? 76 : 28;
    for (let i = 0; i < starN; i++) {
      const sx = (i * 197.3) % W;
      const sy = (i * 271.7) % 760;
      const a = 0.10 + ((i * 37) % 55) / 100;
      x.fillStyle = 'rgba(226,238,255,' + a + ')';
      x.beginPath(); x.arc(sx, sy, 0.7 + (i % 3) * 0.7, 0, 7); x.fill();
    }
    // 天体：竞技场为双月，其余为残月/巨月
    if (kind === 'arena') {
      const mg = x.createRadialGradient(400, 360, 20, 400, 360, 260);
      mg.addColorStop(0, 'rgba(190,225,255,.42)');
      mg.addColorStop(0.35, 'rgba(140,180,255,.14)');
      mg.addColorStop(1, 'rgba(120,160,255,0)');
      x.fillStyle = mg; x.beginPath(); x.arc(400, 360, 260, 0, 7); x.fill();
      x.fillStyle = 'rgba(226,240,255,.66)'; x.beginPath(); x.arc(400, 360, 110, 0, 7); x.fill();
      const mg2 = x.createRadialGradient(800, 250, 10, 800, 250, 130);
      mg2.addColorStop(0, 'rgba(255,220,160,.34)'); mg2.addColorStop(1, 'rgba(255,200,120,0)');
      x.fillStyle = mg2; x.beginPath(); x.arc(800, 250, 130, 0, 7); x.fill();
      x.fillStyle = 'rgba(255,232,190,.5)'; x.beginPath(); x.arc(800, 250, 42, 0, 7); x.fill();
    } else {
      const cx = 540, cy = kind === 'apex' ? 330 : 440, rr = kind === 'apex' ? 190 : 120;
      const mg = x.createRadialGradient(cx, cy, 12, cx, cy, rr * 3.1);
      mg.addColorStop(0, 'rgba(' + cfg.mote + ',.30)');
      mg.addColorStop(0.3, 'rgba(' + cfg.mote + ',.10)');
      mg.addColorStop(1, 'rgba(' + cfg.mote + ',0)');
      x.fillStyle = mg; x.beginPath(); x.arc(cx, cy, rr * 3.1, 0, 7); x.fill();
      x.fillStyle = 'rgba(' + cfg.mote + ',.42)';
      x.beginPath(); x.arc(cx, cy, rr, 0, 7); x.fill();
      x.fillStyle = cfg.sky[1];
      x.beginPath(); x.arc(cx + rr * 0.42, cy - rr * 0.22, rr * 0.92, 0, 7); x.fill();
      if (kind === 'apex') { // 恶念之巅：巨月外一圈缓慢的暗环（静态烘焙）
        x.strokeStyle = 'rgba(' + cfg.rune + ',.22)'; x.lineWidth = 10;
        x.beginPath(); x.arc(cx, cy, rr * 1.55, 0, 7); x.stroke();
      }
    }
    // 远处地标剪影
    x.fillStyle = cfg.far;
    if (kind === 'arena') {
      // 竞技场：环形看台 + 拱廊 + 旗帜
      x.beginPath();
      x.moveTo(-40, 1180); x.lineTo(1120, 1180); x.lineTo(1120, 700);
      for (let i = 0; i < 13; i++) {
        const px = 1120 - i * 90;
        x.lineTo(px, 700);
        x.quadraticCurveTo(px - 45, 640 - (i % 3) * 18, px - 90, 700);
      }
      x.lineTo(-40, 700); x.closePath(); x.fill();
      // 拱廊
      x.fillStyle = '#03050b';
      for (let i = 0; i < 8; i++) {
        const ax = 30 + i * 136;
        x.beginPath();
        x.moveTo(ax, 700); x.lineTo(ax, 860);
        x.quadraticCurveTo(ax + 46, 920, ax + 92, 860);
        x.lineTo(ax + 92, 700); x.closePath(); x.fill();
      }
      // 看台上的旗帜
      x.fillStyle = 'rgba(220,180,90,.16)';
      for (let i = 0; i < 10; i++) {
        const bx = 60 + i * 108;
        x.beginPath(); x.moveTo(bx, 640); x.lineTo(bx + 62, 640); x.lineTo(bx + 31, 566); x.closePath(); x.fill();
      }
    } else if (kind === 'rot') {
      // 朽木：枯枝巨树
      for (let i = 0; i < 5; i++) {
        const bx = 90 + i * 235, hh = 380 + (i % 3) * 90;
        x.beginPath(); x.moveTo(bx - 26, 1080); x.lineTo(bx - 12, 1080 - hh); x.lineTo(bx + 14, 1080 - hh); x.lineTo(bx + 30, 1080); x.closePath(); x.fill();
        x.strokeStyle = cfg.far; x.lineWidth = 9;
        for (let b = 0; b < 3; b++) {
          const yy = 1080 - hh * (0.45 + b * 0.18);
          x.beginPath(); x.moveTo(bx, yy);
          x.quadraticCurveTo(bx + (b % 2 ? 96 : -96), yy - 60, bx + (b % 2 ? 168 : -168), yy - 128);
          x.stroke();
        }
      }
    } else if (kind === 'bone') {
      // 白骨：骨柱 + 落地肋骨拱，避免出现悬空圆环
      x.fillStyle = cfg.far;
      for (let i = 0; i < 5; i++) {
        const bx = 110 + i * 220, bh = 280 + (i % 3) * 68;
        x.fillRect(bx - 12, 1080 - bh, 24, bh);
        x.beginPath(); x.arc(bx, 1080 - bh - 12, 21, 0, 7); x.fill();
        x.beginPath(); x.arc(bx, 1080 - 20, 26, 0, 7); x.fill();
        for (let r = 0; r < 3; r++) {
          const yy = 1080 - bh * (0.32 + r * 0.21);
          x.fillRect(bx - 56, yy, 112, 8);
        }
      }
      x.strokeStyle = cfg.far; x.lineWidth = 22;
      for (let i = 0; i < 3; i++) {
        const cx2 = 250 + i * 290;
        x.beginPath();
        x.moveTo(cx2 - 195, 1080);
        x.quadraticCurveTo(cx2, 1080 - 430 - i * 40, cx2 + 195, 1080);
        x.stroke();
      }
    } else if (kind === 'magma') {
      // 熔岩：火山岩脊 + 地平线炽光
      x.beginPath(); x.moveTo(-40, 1080);
      for (let px = -40; px <= 1120; px += 70) {
        x.lineTo(px, 780 - Math.abs(Math.sin(px * 0.007)) * 190 - Math.sin(px * 0.021) * 40);
      }
      x.lineTo(1120, 1080); x.closePath(); x.fill();
      const lg = x.createLinearGradient(0, 900, 0, 1080);
      lg.addColorStop(0, 'rgba(255,110,40,0)'); lg.addColorStop(1, 'rgba(255,140,50,.30)');
      x.fillStyle = lg; x.fillRect(0, 900, W, 180);
    } else if (kind === 'frost' || kind === 'abyss') {
      // 霜峰 / 幽冥尖塔：三角冰峰与悬浮尖塔
      for (let i = 0; i < 7; i++) {
        const bx = 40 + i * 168, hh = 220 + (i % 4) * 110;
        x.beginPath(); x.moveTo(bx - 100, 1080); x.lineTo(bx, 1080 - hh); x.lineTo(bx + 100, 1080); x.closePath(); x.fill();
      }
      if (kind === 'abyss') {
        x.fillStyle = cfg.far;
        for (let i = 0; i < 4; i++) {
          const bx = 180 + i * 240;
          x.fillRect(bx - 26, 520 + (i % 2) * 60, 52, 300);
          x.beginPath(); x.moveTo(bx - 26, 520 + (i % 2) * 60); x.lineTo(bx, 440 + (i % 2) * 60); x.lineTo(bx + 26, 520 + (i % 2) * 60); x.closePath(); x.fill();
        }
      }
    } else {
      // 塔类：残塔剪影与山脊
      x.beginPath(); x.moveTo(-40, 1120);
      for (let px = -40; px <= 1120; px += 90) {
        x.lineTo(px, 880 - Math.sin(px * 0.011 + 1.2) * 120 - Math.sin(px * 0.031) * 36);
      }
      x.lineTo(1120, 1120); x.closePath(); x.fill();
      x.fillStyle = cfg.far;
      for (let i = 0; i < 5; i++) {
        const bx = 80 + i * 235, bh = 260 + (i % 3) * 90;
        x.fillRect(bx, 1040 - bh, 74, bh);
        x.beginPath(); x.moveTo(bx - 10, 1040 - bh); x.lineTo(bx + 37, 1040 - bh - 78); x.lineTo(bx + 84, 1040 - bh); x.closePath(); x.fill();
        if (kind === 'apex') {
          x.fillStyle = 'rgba(' + cfg.rune + ',.25)';
          x.fillRect(bx + 24, 1040 - bh + 40, 14, 30);
          x.fillStyle = cfg.far;
        }
      }
    }
    // 地平线雾带
    const hz = x.createLinearGradient(0, 940, 0, 1180);
    hz.addColorStop(0, 'rgba(' + cfg.mist + ',0)');
    hz.addColorStop(0.5, 'rgba(' + cfg.mist + ',.10)');
    hz.addColorStop(1, 'rgba(' + cfg.mist + ',0)');
    x.fillStyle = hz; x.fillRect(0, 940, W, 240);
    // 顶光：两道光柱从穹顶斜射下来，补足纵深
    x.save();
    x.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 2; i++) {
      const bx = 400 + i * 280;
      const bg2 = x.createLinearGradient(bx, 0, bx - 120 + i * 260, 980);
      bg2.addColorStop(0, 'rgba(' + cfg.mote + ',.13)');
      bg2.addColorStop(1, 'rgba(' + cfg.mote + ',0)');
      x.fillStyle = bg2;
      x.beginPath();
      x.moveTo(bx - 60, 0); x.lineTo(bx + 60, 0);
      x.lineTo(bx - 60 + (i ? 260 : 160), 980); x.lineTo(bx - 240 + (i ? 260 : 160), 980);
      x.closePath(); x.fill();
    }
    x.restore();
  };
};

/* 中景：立柱 / 拱券 / 火盆 / 垂挂物 */
P58.buildMid = function (cfg) {
  return function (x, W, H) {
    const kind = cfg.kind;
    /* 竞技场：两侧窄石柱 + 垂旗 + 火盆 + 看台栏杆，中央留空给对战双方 */
    if (kind === 'arena') {
      x.fillStyle = cfg.mid;
      for (let s = 0; s < 2; s++) {
        const cx2 = s ? 1034 : 46;
        x.fillRect(cx2 - 44, 260, 88, 820);
        x.fillRect(cx2 - 60, 238, 120, 30);
        x.fillStyle = 'rgba(' + cfg.rune + ',.16)';
        x.fillRect(cx2 - 44, 300, 88, 8);
        x.fillRect(cx2 - 44, 860, 88, 6);
        x.fillStyle = cfg.mid;
      }
      // 顶部垂旗
      for (let i = 0; i < 6; i++) {
        const bx = 120 + i * 168;
        x.fillStyle = i % 2 ? 'rgba(190,60,60,.16)' : 'rgba(70,110,200,.16)';
        x.beginPath();
        x.moveTo(bx, 110); x.lineTo(bx + 74, 110); x.lineTo(bx + 37, 400); x.closePath(); x.fill();
        x.fillStyle = 'rgba(' + cfg.rune + ',.20)';
        x.beginPath(); x.arc(bx + 37, 140, 7, 0, 7); x.fill();
      }
      // 火盆
      for (let i = 0; i < 2; i++) {
        const bx = i ? 884 : 196, by = 1050;
        const bg = x.createRadialGradient(bx, by - 40, 8, bx, by - 40, 250);
        bg.addColorStop(0, 'rgba(255,190,110,.26)');
        bg.addColorStop(0.45, 'rgba(255,160,80,.09)');
        bg.addColorStop(1, 'rgba(255,160,80,0)');
        x.fillStyle = bg; x.beginPath(); x.arc(bx, by - 40, 250, 0, 7); x.fill();
        x.fillStyle = cfg.mid;
        x.fillRect(bx - 15, by, 30, 90);
        x.beginPath(); x.ellipse(bx, by, 44, 15, 0, 0, 7); x.fill();
        x.fillStyle = 'rgba(255,205,130,.55)';
        x.beginPath(); x.ellipse(bx, by - 5, 28, 10, 0, 0, 7); x.fill();
      }
      // 看台栏杆
      x.fillStyle = 'rgba(6,9,18,.92)';
      x.fillRect(0, 1044, W, 44);
      x.strokeStyle = 'rgba(' + cfg.rune + ',.18)'; x.lineWidth = 3;
      for (let i = 0; i < 20; i++) { x.beginPath(); x.moveTo(i * 56, 1044); x.lineTo(i * 56, 1088); x.stroke(); }
      const mv = x.createLinearGradient(0, 1000, 0, 1320);
      mv.addColorStop(0, 'rgba(' + cfg.mist + ',0)');
      mv.addColorStop(0.6, 'rgba(' + cfg.mist + ',.07)');
      mv.addColorStop(1, 'rgba(' + cfg.mist + ',0)');
      x.fillStyle = mv; x.fillRect(0, 1000, W, 320);
      return;
    }
    // 火盆（左右各一，含烘焙好的暖光）
    const braziers = [[176, 1074], [904, 1074]];
    for (let i = 0; i < braziers.length; i++) {
      const bx = braziers[i][0], by = braziers[i][1];
      const bg = x.createRadialGradient(bx, by - 40, 8, bx, by - 40, 240);
      bg.addColorStop(0, 'rgba(' + cfg.mote + ',.24)');
      bg.addColorStop(0.45, 'rgba(' + cfg.mote + ',.08)');
      bg.addColorStop(1, 'rgba(' + cfg.mote + ',0)');
      x.fillStyle = bg; x.beginPath(); x.arc(bx, by - 40, 240, 0, 7); x.fill();
      x.fillStyle = cfg.mid;
      x.fillRect(bx - 16, by, 32, 96);
      x.beginPath(); x.ellipse(bx, by, 46, 16, 0, 0, 7); x.fill();
      x.fillStyle = 'rgba(' + cfg.mote + ',.5)';
      x.beginPath(); x.ellipse(bx, by - 6, 30, 11, 0, 0, 7); x.fill();
    }
    // 立柱 / 拱券：按主题换形
    x.fillStyle = cfg.mid;
    const columns = [[54, 206], [1026, 206], [236, 156], [844, 156]];
    for (let i = 0; i < columns.length; i++) {
      const cxp = columns[i][0], cw = columns[i][1];
      const cg = x.createLinearGradient(0, 220, 0, 1100);
      cg.addColorStop(0, P58.hexA(cfg.mid, 0));
      cg.addColorStop(0.42, P58.hexA(cfg.mid, 0.6));
      cg.addColorStop(1, P58.hexA(cfg.mid, 0.98));
      x.globalAlpha = 1;
      x.fillStyle = cg;
      x.fillRect(cxp - cw / 2, 220, cw, 860);
      // 柱础（柱头不画，让柱身自然隐入穹顶）
      x.fillStyle = P58.hexA(cfg.mid, 0.98);
      x.fillRect(cxp - cw / 2 - 8, 1058, cw + 16, 26);
      x.fillStyle = 'rgba(0,0,0,.16)';
      x.fillRect(cxp - cw / 2 + 9, 1040, cw - 18, 22);
      // 柱身明暗：内侧受光、外侧压暗，避免立柱与天空糊成一片
      x.fillStyle = 'rgba(' + cfg.mist + ',.06)';
      x.fillRect(cxp + cw / 2 - 6, 520, 6, 560);
      x.fillStyle = 'rgba(0,0,0,.30)';
      x.fillRect(cxp - cw / 2, 520, 8, 560);
      x.globalAlpha = 1;
      if (kind === 'bone') {
        x.fillStyle = 'rgba(' + cfg.mote + ',.09)';
        for (let r = 0; r < 5; r++) {
          x.fillRect(cxp - cw / 2 + 10, 600 + r * 100, cw - 20, 8);
          x.beginPath(); x.arc(cxp, 604 + r * 100, 4, 0, 7); x.fill();
        }
      } else if (kind === 'magma') {
        x.strokeStyle = 'rgba(255,110,40,.22)'; x.lineWidth = 5;
        x.beginPath(); x.moveTo(cxp - 20, 560); x.lineTo(cxp + 12, 760); x.lineTo(cxp - 14, 1000); x.stroke();
      } else if (kind === 'rot' || kind === 'moss') {
        x.strokeStyle = 'rgba(' + cfg.mote + ',.12)'; x.lineWidth = 7;
        for (let v = 0; v < 4; v++) {
          const vy = 590 + v * 130;
          x.beginPath(); x.moveTo(cxp - cw / 2, vy); x.quadraticCurveTo(cxp, vy + 40, cxp + cw / 2, vy - 10); x.stroke();
        }
      } else {
        x.strokeStyle = 'rgba(0,0,0,.20)'; x.lineWidth = 3;
        for (let r = 0; r < 5; r++) {
          x.beginPath(); x.moveTo(cxp - cw / 2 + 8, 600 + r * 96); x.lineTo(cxp + cw / 2 - 8, 600 + r * 96); x.stroke();
        }
      }
    }
    // 拱顶连接
    x.globalAlpha = 0.92;
    x.strokeStyle = cfg.mid; x.lineWidth = 40;
    x.beginPath(); x.moveTo(54, 330); x.quadraticCurveTo(540, 110, 1026, 330); x.stroke();
    x.globalAlpha = 1;
    x.strokeStyle = 'rgba(0,0,0,.22)'; x.lineWidth = 5;
    x.beginPath(); x.moveTo(54, 330); x.quadraticCurveTo(540, 110, 1026, 330); x.stroke();
    // 垂挂锁链
    x.strokeStyle = 'rgba(0,0,0,.35)'; x.lineWidth = 3;
    for (let i = 0; i < 6; i++) {
      const chx = 150 + i * 156;
      x.beginPath(); x.moveTo(chx, 96); x.lineTo(chx, 210 + (i % 3) * 46); x.stroke();
      x.fillStyle = 'rgba(' + cfg.mote + ',.16)';
      x.beginPath(); x.arc(chx, 214 + (i % 3) * 46, 5, 0, 7); x.fill();
    }
    // 中景薄雾
    const mv = x.createLinearGradient(0, 1000, 0, 1320);
    mv.addColorStop(0, 'rgba(' + cfg.mist + ',0)');
    mv.addColorStop(0.6, 'rgba(' + cfg.mist + ',.06)');
    mv.addColorStop(1, 'rgba(' + cfg.mist + ',0)');
    x.fillStyle = mv; x.fillRect(0, 1000, W, 320);
  };
};

/* 地面：石台 / 透视砖缝 / 中央灵纹 */
P58.buildGround = function (cfg) {
  return function (x, W, H) {
    const g = x.createLinearGradient(0, 980, 0, H);
    g.addColorStop(0, cfg.grd);
    g.addColorStop(0.45, '#0a0808');
    g.addColorStop(1, '#050404');
    x.fillStyle = g; x.fillRect(0, 980, W, H - 980);
    // 透视砖缝
    x.strokeStyle = 'rgba(' + cfg.mist + ',.055)'; x.lineWidth = 2;
    for (let i = 0; i < 13; i++) {
      const y = 1010 + i * 74;
      x.beginPath(); x.moveTo(0, y); x.lineTo(W, y); x.stroke();
    }
    for (let i = -6; i <= 6; i++) {
      x.beginPath(); x.moveTo(540 + i * 92, 980); x.lineTo(540 + i * 250, H); x.stroke();
    }
    // 中央灵纹台（角色站立区域）
    x.save();
    x.translate(540, 1272);
    x.scale(1, 0.30);
    const rg = x.createRadialGradient(0, 0, 40, 0, 0, 470);
    rg.addColorStop(0, 'rgba(' + cfg.mote + ',.10)');
    rg.addColorStop(0.55, 'rgba(' + cfg.mote + ',.035)');
    rg.addColorStop(1, 'rgba(' + cfg.mote + ',0)');
    x.fillStyle = rg; x.beginPath(); x.arc(0, 0, 470, 0, 7); x.fill();
    x.strokeStyle = 'rgba(' + cfg.rune + ',.16)'; x.lineWidth = 5;
    x.beginPath(); x.arc(0, 0, 400, 0, 7); x.stroke();
    x.strokeStyle = 'rgba(' + cfg.rune + ',.10)'; x.lineWidth = 3;
    x.beginPath(); x.arc(0, 0, 300, 0, 7); x.stroke();
    // 灵纹刻度
    x.strokeStyle = 'rgba(' + cfg.rune + ',.20)'; x.lineWidth = 6;
    for (let i = 0; i < 32; i++) {
      const a = i / 32 * Math.PI * 2;
      const r0 = i % 4 === 0 ? 340 : 368;
      x.beginPath();
      x.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      x.lineTo(Math.cos(a) * 396, Math.sin(a) * 396);
      x.stroke();
    }
    x.restore();
    // 裂纹
    x.strokeStyle = 'rgba(0,0,0,.42)'; x.lineWidth = 3;
    for (let i = 0; i < 7; i++) {
      const bx = 80 + i * 148;
      x.beginPath(); x.moveTo(bx, 1040);
      x.lineTo(bx + 36, 1160); x.lineTo(bx + 6, 1300); x.stroke();
    }
    // 地面压暗（越远越暗，制造纵深）
    const dk = x.createLinearGradient(0, 980, 0, 1220);
    dk.addColorStop(0, 'rgba(0,0,0,.45)'); dk.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = dk; x.fillRect(0, 980, W, 240);
  };
};

/* ---------- 动态层：雾气 / 环境粒子 / 前景剪影 ---------- */
P58.fogSprite = function (mist) {
  const key = mist;
  if (this._fog[key]) return this._fog[key];
  const c = document.createElement('canvas');
  c.width = 1080; c.height = 420;
  const g = c.getContext('2d');
  const lg = g.createLinearGradient(0, 0, 0, 420);
  lg.addColorStop(0, 'rgba(' + mist + ',0)');
  lg.addColorStop(0.45, 'rgba(' + mist + ',.11)');
  lg.addColorStop(0.62, 'rgba(' + mist + ',.07)');
  lg.addColorStop(1, 'rgba(' + mist + ',0)');
  g.fillStyle = lg; g.fillRect(0, 0, 1080, 420);
  for (let i = 0; i < 16; i++) {
    const bx = (i * 173) % 1080, by = 100 + (i % 5) * 52, r = 90 + (i % 4) * 40;
    const bg = g.createRadialGradient(bx, by, 4, bx, by, r);
    bg.addColorStop(0, 'rgba(' + mist + ',.07)');
    bg.addColorStop(1, 'rgba(' + mist + ',0)');
    g.fillStyle = bg; g.beginPath(); g.arc(bx, by, r, 0, 7); g.fill();
  }
  this._fog[key] = c;
  this._fogOrder.push(key);
  while (this._fogOrder.length > 4) delete this._fog[this._fogOrder.shift()];
  return c;
};

P58.mist = function (ctx, W, H, t, cfg, low) {
  const spr = this.fogSprite(cfg.mist);
  const n = low ? 1 : 2;
  for (let i = 0; i < n; i++) {
    const drift = ((t * (7 + i * 5) + i * 540) % 2160) - 1080;
    const y = 940 + i * 240 + Math.sin(t * 0.28 + i * 1.7) * 12;
    ctx.globalAlpha = 0.5 - i * 0.16;
    ctx.drawImage(spr, drift, y);
  }
  ctx.globalAlpha = 1;
};

/* 环境粒子：全部由时间推导，无状态、无累积 */
P58.motes = function (ctx, W, H, t, cfg, low) {
  const n = low ? 9 : 18;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < n; i++) {
    const sp = 5 + (i % 6) * 3.2;
    const x = ((i * 143.7 + t * sp) % (W + 120)) - 60;
    const baseY = 300 + ((i * 211.3) % 1220);
    const y = baseY + Math.sin(t * 0.55 + i * 1.3) * 24;
    const a = 0.10 + 0.24 * (0.5 + 0.5 * Math.sin(t * 1.15 + i));
    const r = 1.4 + (i % 4) * 1.1;
    ctx.globalAlpha = a;
    ctx.fillStyle = 'rgba(' + cfg.mote + ',.85)';
    ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
    if (i % 7 === 0) {
      ctx.globalAlpha = a * 0.32;
      ctx.beginPath(); ctx.arc(x, y, r * 4.2, 0, 7); ctx.fill();
    }
  }
  ctx.restore();
};

/* 前景剪影：左右石柱与底部压边，视差最强的一层 */
P58.fg = function (ctx, W, H, t, cfg) {
  const p = Math.sin(t * 0.036) * 20;
  ctx.save();
  ctx.fillStyle = 'rgba(2,2,3,.82)';
  ctx.beginPath();
  ctx.moveTo(-30, H); ctx.lineTo(-30, 1180 + Math.sin(t * 0.2) * 4);
  ctx.lineTo(56 + p * 0.2, 1060); ctx.lineTo(96 + p * 0.2, 1078);
  ctx.lineTo(132 + p * 0.2, H); ctx.closePath(); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(W + 30, H); ctx.lineTo(W + 30, 1160);
  ctx.lineTo(W - 62 - p * 0.2, 1040); ctx.lineTo(W - 104 - p * 0.2, 1064);
  ctx.lineTo(W - 142 - p * 0.2, H); ctx.closePath(); ctx.fill();
  // 底部压边
  const bg = ctx.createLinearGradient(0, H - 260, 0, H);
  bg.addColorStop(0, 'rgba(2,2,3,0)'); bg.addColorStop(1, 'rgba(2,2,3,.82)');
  ctx.fillStyle = bg; ctx.fillRect(0, H - 260, W, 260);
  ctx.restore();
};

/* 主入口：绘制整套主题背景。o={floor,t,arena,low}
   背景内容（视差 / 雾 / 环境粒子 / 前景）变化缓慢，按 ~11fps 重绘到离屏画布，
   每帧只做一次不透明 1:1 合成，把开销从战斗帧里让出来。 */
P58.bg = function (ctx, W, H, o) {
  o = o || {};
  const arena = !!o.arena;
  const cfg = this.cfg(o.floor, arena);
  const key = arena ? 'arena' : ('t' + clamp(typeof themeOf === 'function' ? themeOf(o.floor || 1) : 0, 0, 9));
  const t = o.t || 0;
  const low = !!o.low;
  if (!this._cv) {
    this._cv = document.createElement('canvas');
    this._cv.width = 1080; this._cv.height = 1920;
    this._cx = this._cv.getContext('2d');
    this._cacheT = -99;
    this._cacheKey = '';
  }
  if (this._cacheKey !== key || t - this._cacheT > 0.13 || t < this._cacheT) {
    this._cacheT = t; this._cacheKey = key;
    const cx = this._cx;
    const scene = this.baked(key + '|s', 1104, 1920, this.buildScene(cfg), 12, 0);
    const grd = this.baked(key + '|g', 1080, 960, this.buildGround(cfg), 0, -960);
    const px = Math.round(Math.sin(t * 0.05) * 10);
    cx.globalAlpha = 1;
    cx.drawImage(scene.c, -12 + px, 0);
    cx.drawImage(grd.c, 0, 960);
    this.mist(cx, W, H, t, cfg, low);
    this.motes(cx, W, H, t, cfg, low);
    this.fg(cx, W, H, t, cfg);
  }
  ctx.drawImage(this._cv, 0, 0, W, H);
  return cfg;
};

/* 独立背景画布：战斗层里低频重绘，主画布只画角色与特效。
   这样背景开销不占用战斗帧，30fps 目标更容易达成。 */
P58.bgDom = function (root, o) {
  if (!root || !root.insertBefore) return false;
  let cv = root.__p58bg;
  if (!cv || !cv.isConnected) {
    cv = document.createElement('canvas');
    cv.className = 'p58-bgcv';
    cv.width = 1080; cv.height = 1920;
    root.insertBefore(cv, root.firstChild);
    root.__p58bg = cv;
    cv.__t = 0; cv.__key = '';
  }
  const arena = !!o.arena;
  const key = arena ? 'arena' : ('t' + clamp(typeof themeOf === 'function' ? themeOf(o.floor || 1) : 0, 0, 9));
  const now = performance.now();
  if (cv.__key !== key || now - cv.__t > 130) {
    cv.__key = key; cv.__t = now;
    try { this.bg(cv.getContext('2d'), 1080, 1920, o); } catch (e) {}
  }
  return true;
};

/* ---------- 脚底：柔和阴影 + 主题光环灵纹 ---------- */
P58.shadowSprite = function () {
  if (this._shadow) return this._shadow;
  const c = document.createElement('canvas');
  c.width = 256; c.height = 128;
  const g = c.getContext('2d');
  const rg = g.createRadialGradient(128, 64, 6, 128, 64, 126);
  rg.addColorStop(0, 'rgba(0,0,0,.62)');
  rg.addColorStop(0.45, 'rgba(0,0,0,.34)');
  rg.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = rg;
  g.beginPath(); g.ellipse(128, 64, 126, 62, 0, 0, 7); g.fill();
  this._shadow = c;
  return c;
};
P58.shadow = function (ctx, x, y, rx, ry, a) {
  const spr = this.shadowSprite();
  ctx.save();
  ctx.globalAlpha = a == null ? 0.9 : a;
  ctx.drawImage(spr, x - rx, y - ry, rx * 2, ry * 2);
  ctx.restore();
};

/* 主题光环 / 灵纹：柔和、低速旋转，替代硬边圆圈 */
P58.aura = function (ctx, x, y, rx, ry, rgb, t, opt) {
  opt = opt || {};
  const k = opt.k == null ? 1 : opt.k;
  const col = rgb || '255,190,120';
  const tickN = opt.low ? 10 : 18;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  // 柔光底
  const g = ctx.createRadialGradient(x, y, 2, x, y, rx);
  g.addColorStop(0, 'rgba(' + col + ',' + (0.10 * k) + ')');
  g.addColorStop(0.6, 'rgba(' + col + ',' + (0.045 * k) + ')');
  g.addColorStop(1, 'rgba(' + col + ',0)');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, 7); ctx.fill();
  // 灵纹刻度
  for (let i = 0; i < tickN; i++) {
    const a = i / tickN * Math.PI * 2 + (t || 0) * 0.32;
    const px = x + Math.cos(a) * rx * 0.86;
    const py = y + Math.sin(a) * ry * 0.86;
    ctx.globalAlpha = (0.16 + 0.26 * Math.abs(Math.sin(a * 3 + (t || 0) * 0.9))) * k;
    ctx.fillStyle = 'rgba(' + col + ',.9)';
    ctx.beginPath(); ctx.ellipse(px, py, 3.2, 1.2, a, 0, 7); ctx.fill();
  }
  // 内圈细线
  ctx.globalAlpha = 0.26 * k;
  ctx.strokeStyle = 'rgba(' + col + ',.9)';
  ctx.lineWidth = 1.6;
  ctx.beginPath(); ctx.ellipse(x, y, rx * 0.66, ry * 0.66, 0, 0, 7); ctx.stroke();
  ctx.restore();
};

/* ---------- 攻击演出 ---------- */
/* 近战刀光弧：k 0→1 */
P58.slashArc = function (ctx, x, y, r, k, rgb, crit, dir) {
  if (k <= 0 || k >= 1) return;
  const col = rgb || '255,215,160';
  const d = dir == null ? 1 : dir;
  const a = Math.sin(Math.min(1, k) * Math.PI);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.translate(x, y);
  ctx.scale(d, 1);
  const rot = -1.15 + k * 1.5;
  // 外层色弧
  ctx.strokeStyle = 'rgba(' + col + ',' + (0.85 * a) + ')';
  ctx.lineWidth = r * 0.10 * a + 2;
  ctx.beginPath(); ctx.arc(0, 0, r, rot, rot + 1.5); ctx.stroke();
  // 中层白弧
  ctx.strokeStyle = 'rgba(255,255,255,' + (0.72 * a) + ')';
  ctx.lineWidth = r * 0.035 * a + 1;
  ctx.beginPath(); ctx.arc(0, 0, r * 0.99, rot + 0.08, rot + 1.34); ctx.stroke();
  // 残影
  if (crit) {
    ctx.strokeStyle = 'rgba(' + col + ',' + (0.34 * a) + ')';
    ctx.lineWidth = r * 0.16 * a;
    ctx.beginPath(); ctx.arc(0, 0, r * 1.08, rot - 0.2, rot + 1.7); ctx.stroke();
  }
  // 末端飞散
  for (let i = 0; i < 5; i++) {
    const ang = rot + 1.2 + i * 0.09;
    ctx.globalAlpha = a * 0.5;
    ctx.strokeStyle = 'rgba(' + col + ',.8)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(Math.cos(ang) * r * 0.9, Math.sin(ang) * r * 0.9);
    ctx.lineTo(Math.cos(ang) * r * (1.06 + i * 0.03), Math.sin(ang) * r * (1.06 + i * 0.03));
    ctx.stroke();
  }
  ctx.restore();
};

/* 命中：闪白 + 火花 + 冲击环 */
P58.hitBurst = function (ctx, x, y, size, k, rgb, crit) {
  if (k <= 0 || k >= 1) return;
  const col = rgb || '255,190,140';
  const a = 1 - k;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  // 闪白
  const rg = ctx.createRadialGradient(x, y, 2, x, y, size * (0.5 + k * 0.7));
  rg.addColorStop(0, 'rgba(255,255,255,' + (0.85 * a) + ')');
  rg.addColorStop(0.32, 'rgba(' + col + ',' + (0.42 * a) + ')');
  rg.addColorStop(1, 'rgba(' + col + ',0)');
  ctx.fillStyle = rg;
  ctx.beginPath(); ctx.arc(x, y, size * (0.5 + k * 0.7), 0, 7); ctx.fill();
  // 火花射线
  const n = crit ? 12 : 7;
  for (let i = 0; i < n; i++) {
    const ang = (i / n) * Math.PI * 2 + (crit ? 0.4 : 0);
    const r0 = size * (0.16 + k * 0.5);
    const r1 = r0 + size * 0.30 * a;
    ctx.strokeStyle = 'rgba(255,236,190,' + (0.75 * a) + ')';
    ctx.lineWidth = crit ? 3 : 2;
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(ang) * r0, y + Math.sin(ang) * r0 * 0.82);
    ctx.lineTo(x + Math.cos(ang) * r1, y + Math.sin(ang) * r1 * 0.82);
    ctx.stroke();
  }
  // 冲击环
  ctx.strokeStyle = 'rgba(' + col + ',' + (0.42 * a) + ')';
  ctx.lineWidth = 3 + 4 * a;
  ctx.beginPath(); ctx.ellipse(x, y, size * (0.3 + k * 0.85), size * (0.3 + k * 0.85) * 0.8, 0, 0, 7); ctx.stroke();
  ctx.restore();
};

/* 死亡溶解：余烬上升 + 轮廓抖动 */
P58.embers = function (ctx, x, y, w, h, k, rgb) {
  if (k < 0 || k >= 1) return;
  const col = rgb || '255,190,120';
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const n = 22;
  for (let i = 0; i < n; i++) {
    const seed = i * 1.7;
    const px = x + Math.sin(seed * 3.1 + k * 4) * w * 0.42;
    const py = y - k * (h * 0.9) - (i % 6) * h * 0.10 + Math.sin(seed + k * 6) * 10;
    const a = (1 - k) * (0.42 + 0.4 * Math.abs(Math.sin(seed + k * 7)));
    const r = 2 + (i % 4) * 1.6;
    ctx.globalAlpha = a;
    ctx.fillStyle = i % 3 ? 'rgba(' + col + ',.95)' : 'rgba(255,244,208,.95)';
    ctx.beginPath(); ctx.arc(px, py, r, 0, 7); ctx.fill();
  }
  // 溶解边缘烟
  ctx.globalAlpha = (1 - k) * 0.20;
  ctx.fillStyle = 'rgba(60,40,30,.9)';
  ctx.beginPath();
  ctx.ellipse(x, y - k * h * 0.25, w * (0.42 - k * 0.2), h * 0.30, 0, 0, 7);
  ctx.fill();
  ctx.restore();
};

/* ---------- 弹道 ---------- */
P58.proj = function (o) {
  return {
    x0: o.x0, y0: o.y0, x1: o.x1, y1: o.y1,
    x: o.x0, y: o.y0,
    t: 0, dur: o.dur || 0.16, arc: o.arc == null ? 42 : o.arc,
    rgb: o.rgb || '255,170,90', kind: o.kind || 'fire',
    crit: !!o.crit,
    trail: [{ x: o.x0, y: o.y0 }], dead: false
  };
};
P58.stepProj = function (p, dt) {
  p.t += dt;
  const k = clamp(p.t / p.dur, 0, 1);
  p.x = p.x0 + (p.x1 - p.x0) * k;
  p.y = p.y0 + (p.y1 - p.y0) * k - Math.sin(k * Math.PI) * p.arc;
  p.trail.push({ x: p.x, y: p.y });
  if (p.trail.length > 10) p.trail.shift();
  return k >= 1;
};
P58.drawProj = function (ctx, p) {
  const col = p.rgb;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  // 拖尾
  for (let i = 0; i < p.trail.length; i++) {
    const q = p.trail[i];
    const a = (i + 1) / p.trail.length;
    ctx.globalAlpha = a * 0.42;
    ctx.fillStyle = 'rgba(' + col + ',.85)';
    ctx.beginPath(); ctx.arc(q.x, q.y, 2 + a * 8, 0, 7); ctx.fill();
  }
  // 弹头
  ctx.globalAlpha = 1;
  const rg = ctx.createRadialGradient(p.x, p.y, 1, p.x, p.y, 34);
  rg.addColorStop(0, 'rgba(255,255,255,.95)');
  rg.addColorStop(0.35, 'rgba(' + col + ',.75)');
  rg.addColorStop(1, 'rgba(' + col + ',0)');
  ctx.fillStyle = rg;
  ctx.beginPath(); ctx.arc(p.x, p.y, 34, 0, 7); ctx.fill();
  if (p.kind === 'soul') {
    ctx.strokeStyle = 'rgba(' + col + ',.5)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(p.x, p.y, 16 + Math.sin(p.t * 30) * 4, 0, 7); ctx.stroke();
  }
  ctx.restore();
};

/* 蓄力光效：向内收束的光点 + 呼吸环，k 0→1 */
P58.charge = function (ctx, x, y, r, k, rgb) {
  const col = rgb || '255,210,140';
  const a = Math.sin(clamp(k, 0, 1) * Math.PI);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const g = ctx.createRadialGradient(x, y, 2, x, y, r * 0.9);
  g.addColorStop(0, 'rgba(' + col + ',' + (0.42 * a) + ')');
  g.addColorStop(1, 'rgba(' + col + ',0)');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(x, y, r * 0.9, 0, 7); ctx.fill();
  for (let i = 0; i < 14; i++) {
    const ang = (i / 14) * Math.PI * 2 + k * 2.4;
    const rr = r * (1.5 - k * 0.95);
    ctx.globalAlpha = a * (0.3 + 0.5 * (i % 3) / 2);
    ctx.fillStyle = 'rgba(' + col + ',.95)';
    ctx.beginPath(); ctx.arc(x + Math.cos(ang) * rr, y + Math.sin(ang) * rr * 0.7, 2.6, 0, 7); ctx.fill();
  }
  ctx.restore();
};

/* ---------- 粒子工具（带硬上限） ---------- */
P58.push = function (list, p) {
  if (list.length >= this.MAXP) list.splice(0, list.length - this.MAXP + 1);
  list.push(p);
};
P58.spark = function (list, x, y, n, rgb, speed, grav) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = (speed || 120) * (0.4 + Math.random() * 0.9);
    this.push(list, {
      x: x, y: y,
      vx: Math.cos(a) * sp,
      vy: Math.sin(a) * sp - (speed || 120) * 0.35,
      life: 0.3 + Math.random() * 0.35, max: 0.65,
      size: 1.6 + Math.random() * 2.6,
      color: 'rgba(' + (rgb || '255,200,140') + ',' + (0.55 + Math.random() * 0.4) + ')',
      grav: grav == null ? 300 : grav
    });
  }
};
P58.stepParticles = function (list, dt, grav) {
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i];
    p.x += p.vx * dt; p.y += p.vy * dt;
    p.vy += (p.grav == null ? (grav == null ? 280 : grav) : p.grav) * dt;
    p.life -= dt;
    if (p.life <= 0) list.splice(i, 1);
  }
};
P58.drawParticles = function (ctx, list) {
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    ctx.globalAlpha = clamp(p.life / p.max, 0, 1);
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
};

/* 伤害数字：暴击更大、带描边与轻微上浮 */
P58.damageText = function (ctx, x, y, text, color, size, a) {
  ctx.save();
  ctx.globalAlpha = clamp(a == null ? 1 : a, 0, 1);
  ctx.font = 'bold ' + size + 'px "Noto Serif CJK SC",serif';
  ctx.textAlign = 'center';
  ctx.lineWidth = Math.max(5, size * 0.14);
  ctx.strokeStyle = 'rgba(0,0,0,.78)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  ctx.restore();
};
