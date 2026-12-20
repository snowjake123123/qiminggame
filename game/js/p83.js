/* p83：摆摊 + 观战客户端（960 宽面板，390 窄屏适配）
   - 客户端只发意图：摊位开业 / 上架 / 下架 / 购买 / 观战加入全部由服务端校验
   - 摆摊入口在竞技场地图（地图热点 + 左侧浮钮），大厅不再注入市集入口
   - p89：地图热点带摊主 / 品类并实时增删；议价 60 秒；批量上架；30 分 / 2 时 / 4 时营业
   - 摆摊：竞技场地图摊位实体 + 地图悬浮入口；商品分页、属性与价格、一口价购买
   - 观战：战斗列表 + 3.5 秒延迟只读面板（立绘 / 血条 / 行动条 / 技能 / 日志），
           断线重连由服务端补发，结束显示结算并可退出 */
var P83 = {};

P83.stall = {
  open: false, tab: 'mine', me: null, my: null, loading: false,
  browse: { rows: [], page: 1, pages: 1, total: 0, loading: false },
  view: null, viewPage: 1, viewLoading: false,
  name: '', duration: 30, pending: false, pendingAdd: null, ledger: [],
  summary: null, summaryOpen: false
};
P83.picker = {
  open: false, kind: 'equip', sel: [], count: 1, price: 0,
  priceMode: 'unit', unitPrice: 100, multiplier: 1, mergeSame: true,
  /* p100：堆叠物按 key 记录本次上架数量（默认整栈，可手动改小） */
  qty: {}
};
P83.spec = {
  open: false, listOpen: false, rows: [], data: null, ended: null, meta: null, waiting: false, spectators: 0,
  /* p99：帧协议 v2 —— 已收到的最大 seq / 关键帧 seq / 缺口重同步状态 */
  lastSeq: 0, kseq: 0, syncing: false, gaps: 0
};
P83.stalls = [];
P83._fabTimer = 0;
P83._escStall = null;
P83._escView = null;
P83._escSpecList = null;
P83._escSpec = null;
P83._escPick = null;
P83._escOffer = null;
P83._escSummary = null;

P83.esc = function (v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
};
P83.fmt = function (n) { return (typeof fmt === 'function') ? fmt(n || 0) : String(n || 0); };
P83.now = function () { return Date.now(); };
P83.req = function () {
  P83._seq = (P83._seq || 0) + 1;
  return 'p83-' + Date.now().toString(36) + '-' + P83._seq;
};
P83.icon = function (kind, meta, size) {
  try { return Art.iconCanvas(kind, meta || {}, size || 72); } catch (e) { return null; }
};
P83.paintIcons = function (root) {
  if (!root) return;
  root.querySelectorAll('[data-p83icon]').forEach(function (n) {
    const parts = String(n.dataset.p83icon || '').split('|');
    const kind = parts[0] || 'bag';
    const meta = {};
    if (kind === 'equip') {
      meta.tplId = Number(parts[1]);
      if (parts[2]) meta.rarity = Number(parts[2]);
    } else {
      if (parts[1]) meta.id = Number(parts[1]);
      if (parts[2]) meta.level = Number(parts[2]);
    }
    const c = P83.icon(kind, meta, Number(n.dataset.size) || 64);
    if (c) { c.className = 'p83-canvas'; n.appendChild(c); }
  });
};
P83.affixName = function (id) {
  try {
    const defs = (typeof BuffEngine !== 'undefined' && BuffEngine.affixDefs) || [];
    const def = defs.find(function (a) { return String(a.id) === String(id); });
    return def ? def.name : ('词条 ' + id);
  } catch (e) { return '词条 ' + id; }
};
P83.hpBar = function (hp, max, cls) {
  const r = Math.max(0, Math.min(1, (Number(hp) || 0) / Math.max(1, Number(max) || 1)));
  return '<div class="p83-hp ' + (cls || '') + '"><i style="width:' + (r * 100).toFixed(1) + '%"></i>' +
    '<em>' + P83.fmt(hp) + ' / ' + P83.fmt(max) + '</em></div>';
};
P83.avatar = function (hero, name, cls) {
  const hd = (typeof heroDef === 'function') ? heroDef(hero) : { art: 'hero_sheng', tone: '#f4c474', name: name || '旅人' };
  return '<div class="p83-avatar ' + (cls || '') + '" style="background-image:url(art/' + hd.art + '.jpg);border-color:' + hd.tone + '">' +
    '<span>' + P83.esc(name || hd.name || '旅人') + '</span></div>';
};

/* p99：观战帧序判定，规则与服务端 mp/spectate.js 的 seqState 一致
   ok = 连续或合并帧；gap = 真丢帧，需发 spectateSync 请求快照；stale = 迟到帧直接丢弃 */
P83.specSeqCheck = function (lastSeq, m) {
  if (!m || m.seq == null || m.resync || m.snapshot) return 'ok';
  const last = Math.max(0, Number(lastSeq) || 0);
  if (Number(m.seq) <= last) return 'stale';
  if (Number(m.prevSeq) > last) return 'gap';
  return 'ok';
};
/* p99：战斗列表 / 面板的模式与比分文案 */
P83.specKindLabel = function (r) {
  r = r || {};
  if (r.kind === 'arena-team') return '团队战 ' + (r.mode || '2v2');
  if (r.kind === 'teambattle') return '组队战斗';
  if (r.kind === 'arena') return r.kof ? '队伍 PK' : '竞技场 1v1';
  return '战斗';
};
P83.specStatBits = function (r, live) {
  r = r || {};
  const bits = ['回合 ' + (r.round || 1) + (r.maxRounds ? ' / ' + r.maxRounds : '')];
  if (r.mode && (r.kind === 'arena-team')) bits.push('模式 ' + r.mode);
  /* KOF 显示双方胜场；团队战 / 组队战显示双方存活人数 */
  const score = (r.score && r.score.length ? r.score : (r.kof && r.kof.scores)) || null;
  if (r.kof && score) bits.push('胜场 ' + (score[0] || 0) + ' : ' + (score[1] || 0));
  if (r.alive) bits.push('存活 ' + (r.alive[0] || 0) + ' : ' + (r.alive[1] || 0));
  bits.push('观战 ' + (r.spectators || 0) + ' / ' + (r.maxSpectators || 20));
  if (live) bits.push('延迟 ' + (((P83.spec.meta && P83.spec.meta.delayMs) || 3500) / 1000).toFixed(1) + ' 秒');
  return bits;
};

/* ============================================================
   摆摊：入口 / 地图热点
   ============================================================ */
P83.ensureFab = function () {
  if (document.getElementById('p83Fab')) return;
  const ui = document.getElementById('ui');
  if (!ui) return;
  const wrap = el('div', 'p83-fab');
  wrap.id = 'p83Fab';
  wrap.innerHTML =
    '<button class="p83-fabbtn" id="p83StallBtn"><b>摆 摊</b><span>竞技场地图</span></button>' +
    '<button class="p83-fabbtn spec" id="p83SpecBtn"><b>观 战</b><span>延迟 3.5 秒</span></button>';
  ui.appendChild(wrap);
  wrap.querySelector('#p83StallBtn').onclick = function () { Audio2.click(); P83.openStall(); };
  wrap.querySelector('#p83SpecBtn').onclick = function () { Audio2.click(); P83.openSpecList(); };
};
P83.tickFab = function () {
  P83.ensureFab();
  const wrap = document.getElementById('p83Fab');
  if (!wrap) return;
  /* 入口只在竞技场共享地图出现（大厅 / 普通楼层不显示） */
  /* 摆摊 / 观战只保留竞技场地图悬浮入口，大厅功能带不再注入卡片 */
  const show = (typeof MP !== 'undefined' && MP.helloDone && MP.pid) && MP.active && MP.arenaMap && !MP.inLobby && MP.floor > 0;
  wrap.style.display = show ? 'flex' : 'none';
  /* 进图瞬间 stallMap 可能早于 layout 到达，这里补一次本地注入 */
  if (show && P83.stalls.length && typeof MapScreen !== 'undefined' && MapScreen.entities &&
      !MapScreen.entities.some(function (e) { return e && e.kind === 'stall'; })) {
    P83.syncStallMap(P83.stalls);
  }
  /* 议价 60 秒倒计时：只在有待回应议价时轻量重绘 */
  if (P83._hasPendingOffers() && (P83.stall.open || P83.stall.view)) {
    if (P83.stall.open) P83.renderStall();
    if (P83.stall.view && !P83.stall.viewLoading) P83.renderStallView();
  }
  /* 上线汇总可能早于加载完成到达（随后 clearUI），这里补挂一次
     p102：统一走 maybeOpenSummary，避免在标题页/战斗中误弹或重复弹 */
  P83.maybeOpenSummary();
};
/* p102：离线成交 / 退还汇总延迟到大厅可见时再弹；同一摊位确认后不再重复 */
P83.maybeOpenSummary = function () {
  const m = P83.stall.summary;
  if (!m || !m.stallId) return false;
  if (P83.stall.summaryAcked === m.stallId) return false;
  if (document.querySelector('.p83-summary-mask')) return false;
  const hallReady = typeof MP === 'undefined' ||
    (!MP.active && (MP.inLobby || !!document.querySelector('.mp-hall')));
  if (!hallReady) return false;
  P83.openSummary(m);
  return true;
};
P83._hasPendingOffers = function () {
  const my = P83.stall.my && P83.stall.my.offers || [];
  if (my.some(function (o) { return o && o.status === 'pending'; })) return true;
  const view = P83.stall.view && P83.stall.view.offers || [];
  return view.some(function (o) { return o && o.status === 'pending'; });
};
P83.syncStallMap = function (rows) {
  P83.stalls = rows || [];
  if (typeof MapScreen === 'undefined' || !MapScreen.entities) return;
  /* 摊位只在竞技场共享地图上显示，普通楼层/洞窟/家园不注入 */
  if (typeof MP !== 'undefined' && MP.active && !MP.arenaMap) {
    for (let i = MapScreen.entities.length - 1; i >= 0; i--) {
      if (MapScreen.entities[i] && MapScreen.entities[i].kind === 'stall') MapScreen.entities.splice(i, 1);
    }
    return;
  }
  const keep = {};
  for (const r of P83.stalls) {
    if (!r || !r.id) continue;
    keep[r.id] = 1;
    const id = 'stall_' + r.id;
    let ent = MapScreen.entities.find(function (e) { return e && e.id === id; });
    if (!ent) {
      ent = { id: id, uid: 700000 + (P83.stalls.indexOf(r) + 1), kind: 'stall', x: r.x, y: r.y };
      MapScreen.entities.push(ent);
    }
    ent.stallId = r.id;
    ent.name = r.name || '摊位';
    ent.ownerName = r.ownerName || '';
    ent.category = r.category || '杂货';
    ent.itemCount = r.itemCount || 0;
    ent.remainMs = r.remainMs || 0;
    ent.x = r.x; ent.y = r.y;
  }
  for (let i = MapScreen.entities.length - 1; i >= 0; i--) {
    const e = MapScreen.entities[i];
    if (e && e.kind === 'stall' && !keep[String(e.stallId || '')]) MapScreen.entities.splice(i, 1);
  }
};
P83.drawStall = function (ctx, px, py, e, t) {
  const cx = px + 60, cy = py + 56;
  const bob = Math.sin((t || 0) * 2 + (e.uid || 0)) * 2;
  ctx.save();
  // 摊位木台
  ctx.fillStyle = 'rgba(60,36,16,.92)';
  ctx.strokeStyle = 'rgba(240,196,120,.65)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(px + 8, py + 44, 104, 54, 8) : ctx.rect(px + 8, py + 44, 104, 54);
  ctx.fill(); ctx.stroke();
  // 顶棚条纹
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 ? 'rgba(240,196,120,.8)' : 'rgba(96,44,30,.9)';
    ctx.fillRect(px + 8 + i * 26, py + 18 + bob, 26, 22);
  }
  // 摊位图标（货袋）+ 品类
  try {
    const ic = Art.iconCanvas('bag', {}, 30);
    if (ic) ctx.drawImage(ic, px + 14, py + 58, 30, 30);
  } catch (err) {}
  ctx.fillStyle = 'rgba(20,12,6,.92)';
  ctx.fillRect(px + 50, py + 60, 58, 26);
  ctx.font = 'bold 16px "Noto Serif CJK SC",serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffe0a0';
  ctx.fillText(P83.esc(e.category || '杂货').slice(0, 4), px + 79, py + 79);
  // 头顶招牌：图标 + 摊主名 + 品类（两行排版，热点间距 2 格也不重叠）
  const owner = String(e.ownerName || '旅人').slice(0, 6);
  const cat = String(e.category || '杂货').slice(0, 4);
  ctx.font = 'bold 15px "Noto Serif CJK SC",serif';
  const ow = ctx.measureText(owner).width;
  ctx.font = 'bold 12px "Noto Serif CJK SC",serif';
  const cw = ctx.measureText(cat).width;
  const w = Math.max(78, Math.min(124, Math.max(ow, cw + 24) + 16));
  const sy = py - 38 + bob;
  ctx.fillStyle = 'rgba(54,34,14,.94)';
  ctx.strokeStyle = 'rgba(240,196,120,.7)';
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(cx - w / 2, sy, w, 36, 7) : ctx.rect(cx - w / 2, sy, w, 36);
  ctx.fill(); ctx.stroke();
  try {
    const ic2 = Art.iconCanvas('bag', {}, 20);
    if (ic2) ctx.drawImage(ic2, cx - w / 2 + 5, sy + 8, 20, 20);
  } catch (err2) {}
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffe1a8';
  ctx.font = 'bold 15px "Noto Serif CJK SC",serif';
  ctx.fillText(owner, cx - w / 2 + 28, sy + 14);
  ctx.font = 'bold 12px "Noto Serif CJK SC",serif';
  ctx.fillStyle = '#e8c88c';
  ctx.fillText(cat, cx - w / 2 + 28, sy + 29);
  ctx.textAlign = 'center';
  ctx.font = 'bold 12px "Noto Serif CJK SC",serif';
  const sub = (e.itemCount ? e.itemCount + ' 件' : '空摊') +
    (e.remainMs ? ' · 剩 ' + Math.max(1, Math.ceil(e.remainMs / 60000)) + ' 分' : '');
  const sw = ctx.measureText(sub).width + 14;
  ctx.fillStyle = 'rgba(22,14,8,.82)';
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(cx - sw / 2, py + 104, sw, 19, 6) : ctx.rect(cx - sw / 2, py + 104, sw, 19);
  ctx.fill();
  ctx.fillStyle = '#d8c6a6';
  ctx.fillText(sub, cx, py + 118);
  ctx.restore();
};
P83.walkToStall = function (ent) {
  if (!ent || !ent.stallId) return;
  const me = MP.selfCell();
  if (Math.max(Math.abs(me.x - ent.x), Math.abs(me.y - ent.y)) <= 1) { P83.openStallView(ent.stallId); return; }
  const spot = MP.adjacentSpot(ent);
  if (spot) { walkTo(spot.x, spot.y, function () { P83.openStallView(ent.stallId); }); return; }
  toast('摊位被挡住了，换个方向靠近', '#ffb08a');
};

/* ============================================================
   摆摊面板
   ============================================================ */
P83.stackSnapshot = function () {
  const out = {};
  for (const b of (typeof S !== 'undefined' ? (S.bag || []) : [])) {
    if (!b || !b.kind) continue;
    if (b.kind === 'potion' || b.kind === 'scroll') {
      const k = b.kind + ':' + (b.id || 0);
      out[k] = Math.max(0, (out[k] || 0) + (b.count || 0));
    }
  }
  if (typeof Forge !== 'undefined') {
    const f = Forge.ensure();
    if (f) { out['forge:1'] = Math.max(0, f.iron || 0); out['forge:2'] = Math.max(0, f.soul || 0); }
  }
  return out;
};
P83.applyStackRemoval = function (kind, id, count) {
  if (kind === 'forge') {
    const f = Forge.ensure();
    if (f) { if (id === 2) f.soul = Math.max(0, f.soul - count); else f.iron = Math.max(0, f.iron - count); Forge.touch(); }
    return;
  }
  let left = count;
  for (let i = (S.bag || []).length - 1; i >= 0 && left > 0; i--) {
    const b = S.bag[i];
    if (!b || b.kind !== kind || (b.id || 0) !== (id || 0)) continue;
    const take = Math.min(left, b.count || 0);
    b.count -= take; left -= take;
    if (b.count <= 0) S.bag.splice(i, 1);
  }
  try { save(); } catch (e) {}
  if (typeof updateHUD === 'function') updateHUD();
};
/* p100：背包堆叠以服务端账本为准。
   买到 / 卖出 / 刷新后，本地旧快照可能还停在 10，而服务端 me.stacks.available 已是 4；
   这里按服务端可用量校准显示，不再用本地快照反向覆盖服务端。
   ready=true（首次迁移已完成）才全量校准；未迁移前保留本地背包，避免把 p96 的迁移种子清零。
   p102：未迁移时只做“补发”不做扣减，商店买到但本地丢了的物品刷新后也能补回显示。 */
P83.applyServerStacks = function (summary, ready) {
  if (!summary || typeof summary !== 'object') return false;
  if (!summary.available || typeof summary.available !== 'object') return false;
  if (typeof S === 'undefined' || !Array.isArray(S.bag)) return false;
  const avail = summary.available;
  const frozen = (summary.frozen && typeof summary.frozen === 'object') ? summary.frozen : {};
  const keys = {};
  const collect = function (k) { if (/^(potion|scroll):/.test(k)) keys[k] = true; };
  Object.keys(avail).forEach(collect);
  /* 未迁移时冻结量还不可信，避免把本地刚买的物品当成已上架扣掉 */
  if (ready) Object.keys(frozen).forEach(collect);
  for (const b of S.bag) {
    if (b && (b.kind === 'potion' || b.kind === 'scroll')) keys[b.kind + ':' + (b.id || 0)] = true;
  }
  let changed = false;
  for (const key of Object.keys(keys)) {
    const parts = key.split(':');
    const kind = parts[0];
    const id = Math.round(Number(parts[1]) || 0);
    const want = Math.max(0, Math.round(Number(avail[key]) || 0));
    let have = 0;
    for (const b of S.bag) {
      if (b && b.kind === kind && Math.round(Number(b.id) || 0) === id) have += Math.max(0, Math.round(Number(b.count) || 0));
    }
    const diff = want - have;
    if (!diff) continue;
    if (diff < 0) {
      /* p102：账本尚未建立迁移时，本地背包才是全量来源，只补不扣 */
      if (!ready) continue;
      let left = -diff;
      for (let i = S.bag.length - 1; i >= 0 && left > 0; i--) {
        const b = S.bag[i];
        if (!b || b.kind !== kind || Math.round(Number(b.id) || 0) !== id) continue;
        const take = Math.min(left, Math.max(0, Math.round(Number(b.count) || 0)));
        b.count = Math.max(0, Math.round(Number(b.count) || 0) - take);
        left -= take;
        if (b.count <= 0) S.bag.splice(i, 1);
      }
    } else {
      let target = null;
      for (const b of S.bag) {
        if (b && b.kind === kind && Math.round(Number(b.id) || 0) === id) { target = b; break; }
      }
      if (target) target.count = Math.max(0, Math.round(Number(target.count) || 0)) + diff;
      else S.bag.push({ kind: kind, id: id, count: diff });
    }
    changed = true;
  }
  if (typeof Forge !== 'undefined' && Forge.ensure) {
    const f = Forge.ensure();
    if (f) {
      for (const pair of [['forge:1', 'iron'], ['forge:2', 'soul']]) {
        const key = pair[0], field = pair[1];
        const want = Math.max(0, Math.round(Number(avail[key]) || 0));
        const have = Math.max(0, Math.round(Number(f[field]) || 0));
        /* 未迁移时同样只补不扣，避免把本地材料清零 */
        if (!ready && want < have) continue;
        if (have !== want) { f[field] = want; changed = true; }
      }
      if (changed) { try { Forge.touch(); } catch (e) {} }
    }
  }
  if (changed) {
    try { save(); } catch (e) {}
    if (typeof updateHUD === 'function') updateHUD();
  }
  return changed;
};
/* p100：所有服务端回包统一接住 me，顺带校准背包显示
   p102：hello / shopAck 只带 stacks，合并而不是覆盖已有摆摊面板数据 */
P83.takeMe = function (me) {
  if (!me || typeof me !== 'object') return;
  P83.stall.me = Object.assign({}, P83.stall.me || {}, me);
  P83.applyServerStacks(me.stacks, !!me.stacksReady);
};
P83.remainText = function (ms) {
  const s = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
  const m = Math.floor(s / 60);
  return m + ' 分 ' + (s % 60) + ' 秒';
};

P83.openStall = function () {
  if (typeof MP === 'undefined' || !MP.pid) { toast('请先进入联机大厅', '#ffb08a'); return; }
  P83.stall.open = true;
  P83.stall.tab = 'mine';
  P83.stall.loading = true;
  /* p96：首次进入摆摊就上报当前背包快照，服务端据此建立权威账本 */
  Net.send({ t: 'stallMine', reqId: P83.req(), stacks: P83.stackSnapshot() });
  P83.renderStall();
};
P83.closeStall = function () {
  P83.stall.open = false;
  const n = document.querySelector('.p83-stall-mask');
  if (n) n.remove();
  if (P83._escStall) { Screens.removeEsc(P83._escStall); P83._escStall = null; }
};
P83.durLabel = function (d) {
  const n = Number(d) || 30;
  return n >= 120 ? (n / 60) + ' 小时' : n + ' 分钟';
};
P83.stallRules = function () {
  const me = P83.stall.me || {};
  const min = Math.max(1, Number(me.minLevel) || 5);
  return '<div class="p83-rules">' +
    '<span>营业时长 30 分 / 2 时 / 4 时</span>' +
    '<span>同时最多 ' + (me.maxItems || 6) + ' 件商品</span>' +
    '<span>每日 ' + (me.dayMax || 3) + ' 次开业（今日 ' + (me.dayCount || 0) + ' / ' + (me.dayMax || 3) + '）</span>' +
    '<span>信誉 ' + (me.reputation == null ? 60 : me.reputation) + ' / 100 · 低于 ' + (me.minRep || 30) + ' 不可开业</span>' +
    '<span>开业 / 上架 / 购买均需 Lv.' + min + '</span>' +
    '<span>成交税 5%（与拍卖行一致）</span>' +
    '<span>议价 ' + Math.round((me.offerTimeoutMs || 60000) / 1000) + ' 秒超时 · 出价不低于标价 50%</span>' +
  '</div>';
};
P83.offersMineHtml = function () {
  const st = P83.stall.my || {};
  const rows = (st.offers || []).filter(function (o) { return o && o.status === 'pending'; });
  if (!rows.length) return '';
  return '<div class="p83-offers"><div class="p83-offers-hd"><b>待回应议价</b><span>' + rows.length + ' 条 · 60 秒内回应</span></div>' +
    rows.map(function (o) {
      return '<div class="p83-offerrow">' +
        '<span class="p83-offer-nm"><b>' + P83.esc(o.buyerName || '买家') + '</b> 想买 ' +
          P83.esc(o.itemName || '商品') + (o.count > 1 ? ' ×' + o.count : '') + '</span>' +
        '<span class="p83-offer-pr">出价 <b>' + P83.fmt(o.price) + '</b> <i>标价 ' + P83.fmt(o.listPrice) + '</i></span>' +
        '<span class="p83-offer-tm">剩 ' + P83.remainText(o.remainMs) + '</span>' +
        '<button class="btn sm gold p83-oacc" data-offer="' + P83.esc(o.id) + '">接 受</button>' +
        '<button class="btn sm ghost p83-orej" data-offer="' + P83.esc(o.id) + '">拒 绝</button>' +
      '</div>';
    }).join('') + '</div>';
};
/* p90：摆摊等级门槛统一由服务端 me.level / me.minLevel 驱动，客户端不再写死 5 级。
   未拿到等级数据前不置灰（服务端仍会校验），拿到后购买 / 开业一起按同一文案灰显。 */
P83.stallGate = function () {
  const me = P83.stall.me || {};
  const known = Number(me.level) > 0 && Number(me.minLevel) > 0;
  const level = Math.max(1, Number(me.level) || 1);
  const min = Math.max(1, Number(me.minLevel) || 5);
  return { known: known, ok: !known || level >= min, level: level, min: min };
};
P83.stallGateText = function (op) {
  const g = P83.stallGate();
  return '摆摊' + op + '需 Lv.' + g.min + '（当前 Lv.' + g.level + '）';
};
P83.stallLockHtml = function (op) {
  const g = P83.stallGate();
  if (g.ok) return '';
  return '<div class="p83-lock">' + P83.stallGateText(op) + '</div>';
};
P83.myStallHtml = function () {
  const me = P83.stall.me || {};
  const st = P83.stall.my;
  const gate = P83.stallGate();
  if (!st) {
    const durs = me.durations || [30, 120, 240];
    return '<div class="p83-create">' +
      '<div class="p83-create-hd"><b>开 设 摊 位</b><span>竞技场地图会显示摊主招牌与品类热点</span></div>' +
      P83.stallLockHtml('开业') +
      '<label class="p83-field"><span>摊位名</span><input id="p83StallName" maxlength="12" placeholder="例如：老王杂货" value="' + P83.esc(P83.stall.name) + '"></label>' +
      '<div class="p83-durs">' +
        durs.map(function (d) {
          return '<button class="p83-dur' + (P83.stall.duration === d ? ' on' : '') + '" data-dur="' + d + '">' + P83.durLabel(d) + '</button>';
        }).join('') +
      '</div>' +
      '<div class="p83-tip">营业时长内可离线，到点自动收摊并把未售商品退回；上线后弹出成交与退还汇总。</div>' +
      '<button class="btn gold p83-big" id="p83StallOpen"' + (P83.stall.pending || !gate.ok ? ' disabled' : '') + '>' +
        (P83.stall.pending ? '开 业 中…' : (gate.ok ? '开 业' : '需 Lv.' + gate.min)) + '</button>' +
      '<div class="p83-tip">' + (gate.ok
        ? '上架商品由服务端托管，收摊 / 到期自动邮件退回；背包满时走邮箱。'
        : P83.stallGateText('开业') + '，达到等级后即可开业与上架。') + '</div>' +
    '</div>';
  }
  const items = st.items || [];
  const rows = items.length ? items.map(function (it) {
    const name = P83.esc(it.name || '商品');
    const price = P83.fmt(it.price);
    const ic = it.kind === 'equip'
      ? 'equip|' + it.item.tplId + '|' + (it.rarity || 0)
      : (it.icon ? it.icon.kind + '|' + (it.itemId == null ? '' : it.itemId) : 'bag|');
    return '<div class="p83-item' + (it.status !== 'active' ? ' sold' : '') + '">' +
      '<span class="p83-ic" data-p83icon="' + ic + '"></span>' +
      '<div class="p83-item-tx"><b>' + name + (it.count > 1 ? ' ×' + it.count : '') + '</b>' +
        '<span>' + (it.kind === 'equip' ? (it.power ? '战力 ' + P83.fmt(it.power) : '装备') : ('单价 · 一口价')) + '</span></div>' +
      '<div class="p83-item-pr">' + price + '<i>金</i></div>' +
      (it.status === 'active'
        ? '<button class="btn sm ghost p83-remove" data-item="' + P83.esc(it.id) + '">下 架</button>'
        : '<span class="p83-soldtag">' + (it.status === 'sold' ? '已售' : '已退回') + '</span>') +
    '</div>';
  }).join('') : '<div class="p83-empty">还没有商品 · 点击下方「批量上架」</div>';
  const totals = st.totals || {};
  return '<div class="p83-mystall">' +
    '<div class="p83-mystall-hd"><b>' + P83.esc(st.name) + '</b>' +
      '<span>剩余 ' + P83.remainText(st.remainMs) + ' · 商品 ' + (st.itemCount || 0) + ' / ' + (st.maxItems || 6) + '</span></div>' +
    '<div class="p83-totals"><span>成交 <b>' + (totals.sold || 0) + '</b> 件</span>' +
      '<span>收入 <b>' + P83.fmt(totals.gross || 0) + '</b></span>' +
      '<span>税 <b>' + P83.fmt(totals.tax || 0) + '</b></span>' +
      '<span>实收 <b>' + P83.fmt(totals.net || 0) + '</b></span></div>' +
    P83.offersMineHtml() +
    '<div class="p83-items">' + rows + '</div>' +
    '<div class="p83-mystall-ft">' +
      '<button class="btn gold" id="p83AddItem"' + (st.itemCount >= (st.maxItems || 6) ? ' disabled' : '') + '>批 量 上 架</button>' +
      '<button class="btn ghost" id="p83CloseStall">收 摊</button>' +
    '</div>' +
  '</div>';
};
P83.browseHtml = function () {
  const b = P83.stall.browse;
  const gate = P83.stallGate();
  if (b.loading) return '<div class="p83-empty">正在同步摊位…</div>';
  if (!b.rows.length) return P83.stallLockHtml('购买') + '<div class="p83-empty">竞技场暂时没有在售商品 · 去摆个摊吧</div>';
  const rows = b.rows.map(function (r) {
    const it = r.entry || {};
    const ic = it.kind === 'equip' ? 'equip|' + it.item.tplId + '|' + (it.rarity || 0) : (it.icon ? it.icon.kind + '|' + (it.itemId == null ? '' : it.itemId) : 'bag|');
    return '<div class="p83-brow">' +
      '<span class="p83-ic" data-p83icon="' + ic + '"></span>' +
      '<div class="p83-brow-tx"><b>' + P83.esc(it.name || '商品') + (it.count > 1 ? ' ×' + it.count : '') + '</b>' +
        '<span>' + P83.esc(r.stallName || '摊位') + ' · ' + P83.esc(r.ownerName || '') + ' · 剩 ' + P83.remainText(r.remainMs) + '</span></div>' +
      '<div class="p83-brow-pr">' + P83.fmt(it.price) + '<i>金</i></div>' +
      '<button class="btn sm gold p83-buy" data-stall="' + P83.esc(r.stallId) + '" data-item="' + P83.esc(it.id) + '"' + (gate.ok ? '' : ' disabled') + '>' +
        (gate.ok ? '购 买' : '需 Lv.' + gate.min) + '</button>' +
    '</div>';
  }).join('');
  return '<div class="p83-browsing">' + P83.stallLockHtml('购买') + rows + '</div>' +
    '<div class="p83-pager"><button class="btn sm ghost" id="p83BPrev"' + (b.page <= 1 ? ' disabled' : '') + '>上 一 页</button>' +
      '<span>' + b.page + ' / ' + b.pages + ' · 共 ' + b.total + ' 件</span>' +
      '<button class="btn sm ghost" id="p83BNext"' + (b.page >= b.pages ? ' disabled' : '') + '>下 一 页</button></div>';
};
P83.ledgerHtml = function () {
  const rows = P83.stall.ledger || [];
  if (!rows.length) return '<div class="p83-empty">暂无成交账目</div>';
  const map = { buy: '成交', open: '开业', close: '收摊', expire: '到期' };
  return '<div class="p83-ledger">' + rows.map(function (r) {
    const title = map[r.kind] || r.kind;
    let detail = '';
    if (r.kind === 'buy') detail = P83.esc(r.itemKind || '') + ' · 成交 ' + P83.fmt(r.price) + ' · 税 ' + P83.fmt(r.tax) + ' · 实收 ' + P83.fmt(r.net);
    else if (r.kind === 'open') detail = P83.esc(r.name || '') + ' · ' + (r.durationMin || 30) + ' 分钟';
    else detail = r.reason === 'expired' ? '到期自动收摊' : '手动收摊';
    return '<div class="p83-lrow"><b>' + title + '</b><span>' + detail + '</span>' +
      '<i>' + new Date(r.at || Date.now()).toLocaleString('zh-CN', { hour12: false }) + '</i></div>';
  }).join('') + '</div>';
};
P83.renderStall = function () {
  if (!P83.stall.open) return;
  const old = document.querySelector('.p83-stall-mask');
  if (old) old.remove();
  const tab = P83.stall.tab;
  let body = '<div class="p83-empty">正在同步…</div>';
  if (tab === 'mine') body = (P83.stall.loading ? '<div class="p83-empty">正在同步摊位…</div>' : P83.myStallHtml());
  else if (tab === 'browse') body = P83.browseHtml();
  else body = P83.ledgerHtml();
  const me = P83.stall.me || {};
  const mask = el('div', 'modal-mask p83-stall-mask');
  mask.innerHTML =
    '<div class="panel modal p83-panel">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<button class="modal-x" id="p83StallX">×</button>' +
      '<div class="p83-head"><div><b>摆 摊</b><span class="p83-sub">竞技场地图 · 一口价 / 议价 · 成交税 5% · 服务端托管</span></div>' +
        '<div class="p83-wallet">钱包 <b>' + P83.fmt((me.wallet || {}).gold || 0) + '</b> 金币 · 信誉 <b>' + (me.reputation == null ? 60 : me.reputation) + '</b></div></div>' +
      '<div class="p83-tabs">' +
        '<button class="p83-tab' + (tab === 'mine' ? ' on' : '') + '" data-tab="mine">我的摊位</button>' +
        '<button class="p83-tab' + (tab === 'browse' ? ' on' : '') + '" data-tab="browse">逛 摊 位</button>' +
        '<button class="p83-tab' + (tab === 'ledger' ? ' on' : '') + '" data-tab="ledger">成 交 账 目</button>' +
      '</div>' +
      P83.stallRules() +
      '<div class="p83-body">' + body + '</div>' +
      '<div class="p83-foot"><span>装备由服务端发新 uid 交割 · 药水/卷轴/材料/钥匙独立托管 · 议价 60 秒 · 收摊与到期邮件退回</span>' +
        '<button class="btn sm ghost" id="p83StallClose">关 闭</button></div>' +
    '</div>';
  (document.getElementById('ui') || document.body).appendChild(mask);
  P83.paintIcons(mask);
  mask.onclick = function (e) { if (e.target === mask) P83.closeStall(); };
  mask.querySelector('#p83StallX').onclick = function () { Audio2.click(); P83.closeStall(); };
  mask.querySelector('#p83StallClose').onclick = function () { Audio2.click(); P83.closeStall(); };
  mask.querySelectorAll('.p83-tab').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      P83.stall.tab = b.dataset.tab;
      if (b.dataset.tab === 'browse') { P83.stall.browse.loading = true; Net.send({ t: 'stallBrowse', reqId: P83.req(), page: P83.stall.browse.page || 1 }); }
      if (b.dataset.tab === 'ledger') Net.send({ t: 'stallLedger', reqId: P83.req() });
      P83.renderStall();
    };
  });
  const nameEl = mask.querySelector('#p83StallName');
  if (nameEl) nameEl.oninput = function () { P83.stall.name = String(nameEl.value || '').slice(0, 12); };
  mask.querySelectorAll('.p83-dur').forEach(function (b) {
    b.onclick = function () { Audio2.click(); P83.stall.duration = Number(b.dataset.dur) || 30; P83.renderStall(); };
  });
  const openBtn = mask.querySelector('#p83StallOpen');
  if (openBtn) openBtn.onclick = function () {
    if (P83.stall.pending) return;
    const gate = P83.stallGate();
    if (!gate.ok) { toast(P83.stallGateText('开业'), '#ffb08a'); return; }
    Audio2.click();
    P83.stall.pending = true;
    P83.stall.name = nameEl ? String(nameEl.value || '').slice(0, 12) : P83.stall.name;
    Net.send({ t: 'stallOpen', reqId: P83.req(), name: P83.stall.name, durationMin: P83.stall.duration, stacks: P83.stackSnapshot() });
    P83.renderStall();
  };
  const addBtn = mask.querySelector('#p83AddItem');
  if (addBtn) addBtn.onclick = function () { Audio2.click(); P83.openPicker(); };
  const closeBtn = mask.querySelector('#p83CloseStall');
  if (closeBtn) closeBtn.onclick = function () {
    const st = P83.stall.my;
    if (!st) return;
    Screens.confirm({
      title: '收 摊', body: '确定结束「' + P83.esc(st.name) + '」？<br>未售商品会通过邮件退回。', ok: '确认收摊',
      onOk: function () { Net.send({ t: 'stallClose', reqId: P83.req(), stallId: st.id }); }
    });
  };
  mask.querySelectorAll('.p83-remove').forEach(function (b) {
    b.onclick = function () {
      const st = P83.stall.my;
      if (!st) return;
      Audio2.click();
      Net.send({ t: 'stallRemove', reqId: P83.req(), stallId: st.id, itemId: b.dataset.item });
    };
  });
  /* p89：卖家接受 / 拒绝议价 */
  mask.querySelectorAll('.p83-oacc').forEach(function (b) {
    b.onclick = function () {
      const st = P83.stall.my;
      if (!st) return;
      Audio2.click();
      Net.send({ t: 'stallOfferAccept', reqId: P83.req(), stallId: st.id, offerId: b.dataset.offer });
    };
  });
  mask.querySelectorAll('.p83-orej').forEach(function (b) {
    b.onclick = function () {
      const st = P83.stall.my;
      if (!st) return;
      Audio2.click();
      Net.send({ t: 'stallOfferReject', reqId: P83.req(), stallId: st.id, offerId: b.dataset.offer });
    };
  });
  mask.querySelectorAll('.p83-buy').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      const row = (P83.stall.browse.rows || []).find(function (x) {
        return x.stallId === b.dataset.stall && x.entry && x.entry.id === b.dataset.item;
      });
      if (!row) return;
      P83.confirmBuy(row.stallId, row.entry);
    };
  });
  const prev = mask.querySelector('#p83BPrev');
  if (prev) prev.onclick = function () {
    if (P83.stall.browse.page <= 1) return;
    Audio2.click();
    Net.send({ t: 'stallBrowse', reqId: P83.req(), page: P83.stall.browse.page - 1 });
  };
  const next = mask.querySelector('#p83BNext');
  if (next) next.onclick = function () {
    if (P83.stall.browse.page >= P83.stall.browse.pages) return;
    Audio2.click();
    Net.send({ t: 'stallBrowse', reqId: P83.req(), page: P83.stall.browse.page + 1 });
  };
  if (P83._escStall) Screens.removeEsc(P83._escStall);
  P83._escStall = Screens.pushEsc(function () { P83.closeStall(); return true; });
};
P83.confirmBuy = function (stallId, entry) {
  const gate = P83.stallGate();
  if (!gate.ok) { toast(P83.stallGateText('购买'), '#ffb08a'); return; }
  const name = entry.name || '商品';
  Screens.confirm({
    title: '确 认 购 买',
    body: '以 <b>' + P83.fmt(entry.price) + '</b> 金币购买「' + P83.esc(name) + '」？<br>' +
      '一口价 · 成交税 5% 由摊主承担 · 装备发新 uid 直接进背包（满则进邮箱）。',
    ok: '确认购买',
    onOk: function () {
      P83.stall.pending = true;
      Net.send({ t: 'stallBuy', reqId: P83.req(), stallId: stallId, itemId: entry.id });
    }
  });
};

/* ---------- p89：议价弹窗（60 秒等待服务端回应） ---------- */
P83.openOfferDialog = function (stallId, entry) {
  const old = document.querySelector('.p83-offer-mask');
  if (old) old.remove();
  const min = Math.max(10, Number(entry.offerMin) || Math.ceil(Number(entry.price) * 0.5));
  const max = Math.max(min, Number(entry.price) - 1);
  const start = Math.max(min, Math.min(max, Math.round(Number(entry.price) * 0.8)));
  const mask = el('div', 'modal-mask p83-offer-mask');
  mask.innerHTML =
    '<div class="panel modal p83-panel p83-offerbox">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<button class="modal-x" id="p83OfferX">×</button>' +
      '<div class="p83-head"><div><b>议 价</b><span class="p83-sub">「' + P83.esc(entry.name || '商品') +
        '」标价 ' + P83.fmt(entry.price) + ' · 出价需低于标价</span></div></div>' +
      '<label class="p83-field"><span>出价（金币）</span><input id="p83OfferPrice" type="number" min="' + min + '" max="' + max + '" value="' + start + '"></label>' +
      '<div class="p83-tip">可出价区间 ' + P83.fmt(min) + ' – ' + P83.fmt(max) + ' 金币 · 摊主 60 秒内未回应自动失效 · ' +
        '接受即按出价成交，成交税 5% 由摊主承担。</div>' +
      '<div class="p83-foot"><button class="btn ghost" id="p83OfferCancel">取 消</button>' +
        '<button class="btn gold" id="p83OfferSend">发 起 议 价</button></div>' +
    '</div>';
  (document.getElementById('ui') || document.body).appendChild(mask);
  mask.onclick = function (e) { if (e.target === mask) mask.remove(); };
  mask.querySelector('#p83OfferX').onclick = function () { mask.remove(); };
  mask.querySelector('#p83OfferCancel').onclick = function () { Audio2.click(); mask.remove(); };
  if (P83._escOffer) Screens.removeEsc(P83._escOffer);
  P83._escOffer = Screens.pushEsc(function () { mask.remove(); return true; });
  mask.querySelector('#p83OfferSend').onclick = function () {
    const input = mask.querySelector('#p83OfferPrice');
    const price = Math.round(Number(input && input.value) || 0);
    if (price < min || price > max) { toast('出价需在 ' + min + ' – ' + max + ' 金币之间', '#ffb08a'); return; }
    Audio2.click();
    Net.send({ t: 'stallOffer', reqId: P83.req(), stallId: String(stallId), itemId: entry.id, price: price });
    mask.remove();
    toast('议价已发出 · 等待摊主 60 秒内回应', '#ffe0a0');
  };
};

/* ---------- 逛单个摊位（点地图招牌 / 列表） ---------- */
P83.openStallView = function (stallId) {
  if (!stallId) return;
  P83.stall.view = { id: String(stallId) };
  P83.stall.viewPage = 1;
  P83.stall.viewLoading = true;
  Net.send({ t: 'stallGet', reqId: P83.req(), stallId: String(stallId) });
  P83.renderStallView();
};
P83.closeStallView = function () {
  const n = document.querySelector('.p83-view-mask');
  if (n) n.remove();
  if (P83._escView) { Screens.removeEsc(P83._escView); P83._escView = null; }
  P83.stall.view = null;
};
P83.renderStallView = function () {
  const st = P83.stall.view;
  if (!st) return;
  const old = document.querySelector('.p83-view-mask');
  if (old) old.remove();
  const per = 5;
  const items = st.items || [];
  const pages = Math.max(1, Math.ceil(items.length / per));
  const page = Math.max(1, Math.min(pages, P83.stall.viewPage || 1));
  const slice = items.slice((page - 1) * per, page * per);
  const gate = P83.stallGate();
  let body = '<div class="p83-empty">正在同步摊位…</div>';
  if (!P83.stall.viewLoading) {
    body = slice.length ? slice.map(function (it) {
      const ic = it.kind === 'equip' ? 'equip|' + it.item.tplId + '|' + (it.rarity || 0) : (it.icon ? it.icon.kind + '|' + (it.itemId == null ? '' : it.itemId) : 'bag|');
      let detail = '';
      if (it.kind === 'equip') {
        const line = (typeof statsLine === 'function' && it.item && it.item.stats) ? statsLine(it.item.stats, false) : '';
        detail = '<div class="p83-attr">' + P83.esc(line || '暂无属性') + '</div>' +
          '<div class="p83-affix">' + (it.item.affixes || []).map(function (a) {
            const nm = P83.affixName(a.id);
            return '<span>' + P83.esc(nm) + ' +' + a.v + '</span>';
          }).join('') + '</div>';
      } else {
        detail = '<div class="p83-attr">' + (it.kind === 'key' ? '洞窟钥匙' : (it.kind === 'forge' ? '锻造材料' : '可堆叠道具')) + '</div>';
      }
      const disabled = it.mine || it.status !== 'active' || !gate.ok;
      const myOff = (st.offers || []).filter(function (o) { return o && o.entryId === it.id; })
        .sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); })[0];
      let offerHtml = '';
      if (!it.mine && it.status === 'active' && it.canOffer && gate.ok) {
        if (myOff && myOff.status === 'pending') {
          offerHtml = '<span class="p83-offstate">议价 ' + P83.fmt(myOff.price) + ' · 待回应 ' + P83.remainText(myOff.remainMs) + '</span>';
        } else {
          const stateTxt = myOff && myOff.status === 'rejected' ? '上次议价被拒绝'
            : (myOff && myOff.status === 'expired' ? '上次议价已超时'
              : (myOff && myOff.status === 'cancelled' ? '上次议价已取消' : ''));
          offerHtml = (stateTxt ? '<span class="p83-offstate">' + stateTxt + '</span>' : '') +
            '<button class="btn sm ghost p83-voffer" data-item="' + P83.esc(it.id) + '" data-min="' + it.offerMin + '" data-max="' + (it.price - 1) + '">议 价</button>';
        }
      }
      return '<div class="p83-storeitem">' +
        '<span class="p83-ic big" data-p83icon="' + ic + '"></span>' +
        '<div class="p83-store-tx"><b>' + P83.esc(it.name) + (it.count > 1 ? ' ×' + it.count : '') + '</b>' + detail + '</div>' +
        '<div class="p83-store-pr">' + P83.fmt(it.price) + '<i>金</i></div>' +
        '<div class="p83-store-btns">' +
          offerHtml +
          '<button class="btn sm gold p83-vbuy" data-item="' + P83.esc(it.id) + '"' + (disabled ? ' disabled' : '') + '>' +
            (it.mine ? '自己的' : (it.status === 'active' ? (gate.ok ? '购 买' : '需 Lv.' + gate.min) : '已售')) + '</button>' +
        '</div>' +
      '</div>';
    }).join('') : '<div class="p83-empty">该摊位暂无在售商品</div>';
    if (!gate.ok) body = P83.stallLockHtml('购买') + body;
  }
  const mask = el('div', 'modal-mask p83-view-mask');
  mask.innerHTML =
    '<div class="panel modal p83-panel p83-store">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<button class="modal-x" id="p83ViewX">×</button>' +
      '<div class="p83-head"><div><b>' + P83.esc(st.name || '摊 位') + '</b>' +
        '<span class="p83-sub">摊主 ' + P83.esc(st.ownerName || '') + ' · 剩余 ' + P83.remainText(st.remainMs) +
        ' · 一口价 / 可议价 · 5% 税 · 商品 ' + (st.itemCount || 0) + ' 件</span></div></div>' +
      '<div class="p83-body">' + body + '</div>' +
      '<div class="p83-pager"><button class="btn sm ghost" id="p83VPrev"' + (page <= 1 ? ' disabled' : '') + '>上 一 页</button>' +
        '<span>' + page + ' / ' + pages + '</span>' +
        '<button class="btn sm ghost" id="p83VNext"' + (page >= pages ? ' disabled' : '') + '>下 一 页</button>' +
        '<button class="btn sm ghost" id="p83VClose">关 闭</button></div>' +
    '</div>';
  (document.getElementById('ui') || document.body).appendChild(mask);
  P83.paintIcons(mask);
  mask.onclick = function (e) { if (e.target === mask) P83.closeStallView(); };
  mask.querySelector('#p83ViewX').onclick = function () { Audio2.click(); P83.closeStallView(); };
  mask.querySelector('#p83VClose').onclick = function () { Audio2.click(); P83.closeStallView(); };
  mask.querySelector('#p83VPrev').onclick = function () { P83.stall.viewPage = page - 1; P83.renderStallView(); };
  mask.querySelector('#p83VNext').onclick = function () { P83.stall.viewPage = page + 1; P83.renderStallView(); };
  mask.querySelectorAll('.p83-vbuy').forEach(function (b) {
    b.onclick = function () {
      const it = items.find(function (x) { return x.id === b.dataset.item; });
      if (!it) return;
      Audio2.click();
      P83.confirmBuy(st.id, it);
    };
  });
  mask.querySelectorAll('.p83-voffer').forEach(function (b) {
    b.onclick = function () {
      const it = items.find(function (x) { return x.id === b.dataset.item; });
      if (!it) return;
      Audio2.click();
      P83.openOfferDialog(st.id, it);
    };
  });
  if (P83._escView) Screens.removeEsc(P83._escView);
  P83._escView = Screens.pushEsc(function () { P83.closeStallView(); return true; });
};

/* ---------- 上架商品选择器 ---------- */
P83.pickerItems = function (wantKind) {
  const kind = wantKind || P83.picker.kind;
  const out = [];
  if (kind === 'equip') {
    for (const b of (S.bag || [])) {
      if (!b || b.kind !== 'equip' || b.tplId == null || !b.uid) continue;
      const tpl = eqTpl(b.tplId);
      out.push({ key: 'e:' + b.uid, uid: b.uid, kind: 'equip', name: tpl.name + (b.enh ? ' +' + b.enh : ''), count: 1, tplId: b.tplId, rarity: tpl.rarity });
    }
    return out;
  }
  if (kind === 'forge') {
    const f = Forge.ensure();
    if (f && f.iron > 0) out.push({ key: 'forge:1', kind: 'forge', itemId: 1, name: '精铁', count: f.iron });
    if (f && f.soul > 0) out.push({ key: 'forge:2', kind: 'forge', itemId: 2, name: '魂屑', count: f.soul });
    return out;
  }
  const want = kind === 'potion' ? 'potion' : kind === 'scroll' ? 'scroll' : 'key';
  if (want === 'key') {
    const st = (typeof MP !== 'undefined' && MP.serverKeys) ? MP.serverKeys : null;
    for (let i = 1; i <= 6; i++) {
      const n = st ? Number(st[i] || 0) : (typeof countKey === 'function' ? countKey(i) : 0);
      if (n > 0) out.push({ key: 'key:' + i, kind: 'key', itemId: i, name: (typeof keyLabel === 'function' ? keyLabel(i) : ('钥匙 ' + i)), count: n });
    }
    return out;
  }
  for (const b of (S.bag || [])) {
    if (!b || b.kind !== want || !(b.count > 0)) continue;
    const id = b.id || 0;
    let name = want === 'potion' && typeof potionDef === 'function' ? potionDef(id).name : '';
    if (!name && typeof scrollName === 'function') name = scrollName(id);
    if (!name) name = want === 'potion' ? ('生命药水 ' + id) : ('卷轴 ' + id);
    const hit = out.find(function (x) { return x.itemId === id; });
    if (hit) hit.count += b.count; else out.push({ key: want + ':' + id, kind: want, itemId: id, name: name, count: b.count });
  }
  return out;
};
P83.openPicker = function () {
  const gate = P83.stallGate();
  if (!gate.ok) { toast(P83.stallGateText('上架'), '#ffb08a'); return; }
  P83.picker.open = true;
  P83.picker.kind = 'equip';
  P83.picker.sel = [];
  P83.picker.qty = {};
  P83.picker.priceMode = 'unit';
  P83.picker.unitPrice = 0;
  P83.picker.multiplier = 1;
  P83.picker.mergeSame = true;
  P83.renderPicker();
};
P83.closePicker = function () {
  P83.picker.open = false;
  const n = document.querySelector('.p83-picker-mask');
  if (n) n.remove();
  if (P83._escPick) { Screens.removeEsc(P83._escPick); P83._escPick = null; }
};
P83.PICK_KINDS = ['equip', 'potion', 'scroll', 'forge', 'key'];
P83.pickerAll = function () {
  const out = [];
  for (const k of P83.PICK_KINDS) out.push.apply(out, P83.pickerItems(k));
  return out;
};
/* 倍率模式的服务端基准价：100 金币 / 件（服务端仍会逐件夹到品类上限） */
P83.pickerBase = function (it, count) {
  const n = count == null ? (it && it.count) : count;
  return 100 * Math.max(1, Math.round(Number(n) || 1));
};
/* p100：堆叠物上架数量，默认整栈，允许从 10 瓶里只上架 3 瓶 */
P83.pickerQty = function (it) {
  const max = Math.max(1, Math.round(Number(it && it.count) || 1));
  const raw = P83.picker.qty && P83.picker.qty[it && it.key];
  const n = Math.round(Number(raw));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : max;
};
/* p102：单价模式必须显式填价；未填价不允许提交，绝不静默按 100 金上架 */
P83.pickerPriceOk = function () {
  if (P83.picker.priceMode === 'multiplier') return true;
  return Math.round(Number(P83.picker.unitPrice) || 0) >= 10;
};
P83.renderPicker = function () {
  if (!P83.picker.open) return;
  const old = document.querySelector('.p83-picker-mask');
  if (old) old.remove();
  const kind = P83.picker.kind;
  const items = P83.pickerItems();
  const sel = P83.picker.sel || [];
  const list = items.length ? items.map(function (it) {
    const ic = it.kind === 'equip' ? 'equip|' + it.tplId + '|' + (it.rarity || 0) : (it.kind === 'forge' ? 'material|' : it.kind + '|' + it.itemId);
    const on = sel.indexOf(it.key) >= 0;
    return '<button class="p83-pick' + (on ? ' on' : '') + '" data-key="' + P83.esc(it.key) + '">' +
      '<span class="p83-tick">' + (on ? '✓' : '') + '</span>' +
      '<span class="p83-ic" data-p83icon="' + ic + '"></span>' +
      '<b>' + P83.esc(it.name) + '</b><i>×' + it.count + '</i></button>';
  }).join('') : '<div class="p83-empty">背包里没有可上架的' + ({ equip: '装备', potion: '药水', scroll: '卷轴', forge: '材料', key: '钥匙' }[kind] || '物品') + '</div>';
  const all = P83.pickerAll();
  const chosen = all.filter(function (it) { return sel.indexOf(it.key) >= 0; });
  const pickerCount = function (it) { return it.kind === 'equip' ? 1 : P83.pickerQty(it); };
  const totalCount = chosen.reduce(function (a, it) { return a + pickerCount(it); }, 0);
  const qtyRows = chosen.filter(function (it) { return it.kind !== 'equip'; }).map(function (it) {
    return '<label class="p83-field p83-qty"><span>' + P83.esc(it.name) + ' · 上架数量（持有 ' + it.count + '）</span>' +
      '<input data-qty="' + P83.esc(it.key) + '" type="number" min="1" max="' + it.count + '" step="1" value="' + P83.pickerQty(it) + '"></label>';
  }).join('');
  const unit = Math.max(0, Number(P83.picker.unitPrice) || 0);
  const mult = Math.max(0.1, Number(P83.picker.multiplier) || 1);
  const priceOk = P83.pickerPriceOk();
  const form = chosen.length ? '<div class="p83-pickform">' +
      '<div class="p83-pmodes">' +
        '<button class="p83-pmode' + (P83.picker.priceMode === 'unit' ? ' on' : '') + '" data-mode="unit">统一单价</button>' +
        '<button class="p83-pmode' + (P83.picker.priceMode === 'multiplier' ? ' on' : '') + '" data-mode="multiplier">统一倍率</button>' +
        '<button class="p83-pmerge' + (P83.picker.mergeSame ? ' on' : '') + '" id="p83PickMerge">' +
          (P83.picker.mergeSame ? '同类合并' : '逐件上架') + '</button>' +
      '</div>' +
      qtyRows +
      (P83.picker.priceMode === 'unit'
        ? '<label class="p83-field"><span>单价（金币 / 件）</span><input id="p83PickPrice" type="number" min="10" max="5000000" value="' + (unit || '') + '" placeholder="请输入单价（至少 10）"></label>' +
          '<div class="p83-tip p83-price-warn" id="p83PriceWarn"' + (priceOk ? ' style="display:none"' : '') + '>请先填写单价（至少 10 金币），未填价不能上架</div>'
        : '<label class="p83-field"><span>倍率（× 参考价 100）</span><input id="p83PickMult" type="number" min="0.1" max="10" step="0.1" value="' + mult + '"></label>') +
      '<div class="p83-tip">已选 ' + chosen.length + ' 项 · 共 <b id="p83PickTotal">' + totalCount + '</b> 件 · 服务端逐件校验数量与价格，超出部分自动裁剪 / 跳过；' +
        '同一装备不会重复上架。最低 10 金币。</div>' +
    '</div>' : '<div class="p83-tip">先多选要上架的物品（可跨分类，已选 ' + chosen.length + ' 项）</div>';
  const mask = el('div', 'modal-mask p83-picker-mask');
  mask.innerHTML =
    '<div class="panel modal p83-panel p83-picker">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<button class="modal-x" id="p83PickX">×</button>' +
      '<div class="p83-head"><div><b>批 量 上 架</b><span class="p83-sub">多选背包物品 · 同类合并或逐件 · 统一单价 / 倍率 · 已选 ' + chosen.length + ' 项</span></div></div>' +
      '<div class="p83-ptabs">' +
        [['equip', '装备'], ['potion', '药水'], ['scroll', '卷轴'], ['forge', '材料'], ['key', '钥匙']].map(function (x) {
          return '<button class="p83-ptab' + (kind === x[0] ? ' on' : '') + '" data-kind="' + x[0] + '">' + x[1] + '</button>';
        }).join('') +
      '</div>' +
      '<div class="p83-picklist">' + list + '</div>' +
      form +
      '<div class="p83-foot"><button class="btn ghost" id="p83PickCancel">取 消</button>' +
        '<button class="btn gold" id="p83PickOk"' + (chosen.length && priceOk ? '' : ' disabled') + '>上 架（' + chosen.length + '）</button></div>' +
    '</div>';
  (document.getElementById('ui') || document.body).appendChild(mask);
  P83.paintIcons(mask);
  mask.onclick = function (e) { if (e.target === mask) P83.closePicker(); };
  mask.querySelector('#p83PickX').onclick = function () { Audio2.click(); P83.closePicker(); };
  mask.querySelector('#p83PickCancel').onclick = function () { Audio2.click(); P83.closePicker(); };
  if (P83._escPick) Screens.removeEsc(P83._escPick);
  P83._escPick = Screens.pushEsc(function () { P83.closePicker(); return true; });
  mask.querySelectorAll('.p83-ptab').forEach(function (b) {
    b.onclick = function () { Audio2.click(); P83.picker.kind = b.dataset.kind; P83.renderPicker(); };
  });
  mask.querySelectorAll('.p83-pick').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      const k = b.dataset.key;
      const i = P83.picker.sel.indexOf(k);
      if (i >= 0) P83.picker.sel.splice(i, 1); else P83.picker.sel.push(k);
      if (i >= 0 && P83.picker.qty) delete P83.picker.qty[k];
      P83.renderPicker();
    };
  });
  mask.querySelectorAll('.p83-pmode').forEach(function (b) {
    b.onclick = function () { Audio2.click(); P83.picker.priceMode = b.dataset.mode; P83.renderPicker(); };
  });
  const mergeBtn = mask.querySelector('#p83PickMerge');
  if (mergeBtn) mergeBtn.onclick = function () { Audio2.click(); P83.picker.mergeSame = !P83.picker.mergeSame; P83.renderPicker(); };
  const priceEl = mask.querySelector('#p83PickPrice');
  if (priceEl) priceEl.oninput = function () {
    P83.picker.unitPrice = Math.max(0, Math.round(Number(priceEl.value) || 0));
    const ok = P83.pickerPriceOk();
    const warn = mask.querySelector('#p83PriceWarn');
    if (warn) warn.style.display = ok ? 'none' : '';
    const btn = mask.querySelector('#p83PickOk');
    if (btn) btn.disabled = !P83.picker.sel.length || !ok;
  };
  const multEl = mask.querySelector('#p83PickMult');
  if (multEl) multEl.oninput = function () { P83.picker.multiplier = Math.max(0.1, Math.min(10, Number(multEl.value) || 1)); };
  /* p100：改数量只更新状态与合计，不重绘面板，避免输入框失焦 */
  mask.querySelectorAll('[data-qty]').forEach(function (inp) {
    inp.oninput = function () {
      const key = inp.dataset.qty;
      const it = P83.pickerAll().find(function (x) { return x.key === key; });
      const max = Math.max(1, Math.round(Number(it && it.count) || 1));
      const n = Math.round(Number(inp.value) || 1);
      P83.picker.qty[key] = Math.max(1, Math.min(max, n || 1));
      const totalEl = mask.querySelector('#p83PickTotal');
      if (totalEl) {
        const chosenNow = P83.pickerAll().filter(function (x) { return P83.picker.sel.indexOf(x.key) >= 0; });
        totalEl.textContent = chosenNow.reduce(function (a, x) { return a + (x.kind === 'equip' ? 1 : P83.pickerQty(x)); }, 0);
      }
    };
  });
  const okBtn = mask.querySelector('#p83PickOk');
  if (okBtn) okBtn.onclick = function () {
    const st = P83.stall.my;
    if (!st) return;
    const chosenNow = P83.pickerAll().filter(function (it) { return P83.picker.sel.indexOf(it.key) >= 0; });
    if (!chosenNow.length) { toast('请先选择要上架的物品', '#ffb08a'); return; }
    const mode = P83.picker.priceMode;
    const unitPrice = Math.round(Number(P83.picker.unitPrice) || 0);
    /* p102：单价模式未填价时留在面板并明确提示，不再静默按 100 金提交 */
    if (mode === 'unit' && unitPrice < 10) {
      const warn = mask.querySelector('#p83PriceWarn');
      if (warn) warn.style.display = '';
      if (priceEl) priceEl.focus();
      toast('请先填写单价（至少 10 金币），未填价不能上架', '#ffb08a');
      return;
    }
    const list = chosenNow.map(function (it) {
      if (it.kind === 'equip') return { kind: 'equip', uid: it.uid, base: P83.pickerBase(it, 1) };
      const count = P83.pickerQty(it);
      return { kind: it.kind, itemId: it.itemId, count: count, base: P83.pickerBase(it, count) };
    });
    Audio2.click();
    Net.send({
      t: 'stallAddBatch', reqId: P83.req(), stallId: st.id, items: list,
      priceMode: mode, unitPrice: unitPrice,
      multiplier: Math.max(0.1, Math.min(10, Number(P83.picker.multiplier) || 1)),
      mergeSame: !!P83.picker.mergeSame
    });
    P83.closePicker();
    toast('正在批量上架 · 服务端逐件校验中…', '#ffe0a0');
  };
};

/* ============================================================
   观战
   ============================================================ */
P83.openSpecList = function () {
  if (typeof MP === 'undefined' || !MP.pid) { toast('请先进入联机大厅', '#ffb08a'); return; }
  P83.spec.listOpen = true;
  Net.send({ t: 'spectateList', reqId: P83.req() });
  P83.renderSpecList();
};
P83.closeSpecList = function () {
  P83.spec.listOpen = false;
  const n = document.querySelector('.p83-spec-list-mask');
  if (n) n.remove();
  if (P83._escSpecList) { Screens.removeEsc(P83._escSpecList); P83._escSpecList = null; }
};
P83.renderSpecList = function () {
  if (!P83.spec.listOpen) return;
  const old = document.querySelector('.p83-spec-list-mask');
  if (old) old.remove();
  const rows = P83.spec.rows || [];
  const body = rows.length ? rows.map(function (r) {
    const ps = (r.participants || []).map(function (p) {
      return '<span class="p83-pchip"><i style="background:' + ((typeof heroDef === 'function' ? heroDef(p.hero) : {}).tone || '#f4c474') + '"></i>' +
        P83.esc(p.name || p.pid) + ' · Lv.' + (p.level || 1) + '</span>';
    }).join('');
    return '<div class="p83-srow">' +
      '<div class="p83-srow-hd"><b>' + P83.esc(r.title || '战斗') + '</b>' +
        '<span class="p83-skind' + (r.kind === 'arena-team' ? ' team' : '') + '">' + P83.esc(P83.specKindLabel(r)) + '</span></div>' +
      '<div class="p83-pchips">' + ps + '</div>' +
      '<div class="p83-srow-ft"><span>' + P83.esc(P83.specStatBits(r).join(' · ')) + '</span>' +
        '<button class="btn sm gold p83-sjoin" data-battle="' + P83.esc(r.battleId) + '">观 战</button></div>' +
    '</div>';
  }).join('') : '<div class="p83-empty">现在没有进行中的战斗<br><span>竞技场 1v1 / 队伍 PK / 同屏团队战 / 回合制组队战斗开始后即可观战</span></div>';
  const mask = el('div', 'modal-mask p83-spec-list-mask');
  mask.innerHTML =
    '<div class="panel modal p83-panel p83-spec-list">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<button class="modal-x" id="p83SpecListX">×</button>' +
      '<div class="p83-head"><div><b>观 战</b><span class="p83-sub">只读 · 3.5 秒延迟 · 每场最多 20 人 · 不显示背包与金币</span></div></div>' +
      '<div class="p83-body">' + body + '</div>' +
      '<div class="p83-foot"><span>观战中只能在世界 / 队伍频道发言，不能私聊对战双方</span>' +
        '<button class="btn sm ghost" id="p83SpecRefresh">刷 新</button>' +
        '<button class="btn sm ghost" id="p83SpecListClose">关 闭</button></div>' +
    '</div>';
  (document.getElementById('ui') || document.body).appendChild(mask);
  mask.onclick = function (e) { if (e.target === mask) P83.closeSpecList(); };
  mask.querySelector('#p83SpecListX').onclick = function () { Audio2.click(); P83.closeSpecList(); };
  mask.querySelector('#p83SpecListClose').onclick = function () { Audio2.click(); P83.closeSpecList(); };
  mask.querySelector('#p83SpecRefresh').onclick = function () { Audio2.click(); Net.send({ t: 'spectateList', reqId: P83.req() }); };
  mask.querySelectorAll('.p83-sjoin').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      P83.spec.data = null; P83.spec.ended = null; P83.spec.waiting = true;
      Net.send({ t: 'spectateJoin', reqId: P83.req(), battleId: b.dataset.battle });
    };
  });
  if (P83._escSpecList) Screens.removeEsc(P83._escSpecList);
  P83._escSpecList = Screens.pushEsc(function () { P83.closeSpecList(); return true; });
};
P83.openSpecPanel = function (meta) {
  P83.closeSpecList();
  P83.spec.open = true;
  P83.spec.meta = Object.assign({}, P83.spec.meta || {}, meta || {});
  P83.spec.ended = null;
  P83.spec.waiting = true;
  P83.spec.spectators = meta && meta.spectators || 0;
  /* p99：从服务端下发的 lastSeq 作为本地起点，避免把补发快照误判成缺口 */
  P83.spec.lastSeq = Math.max(0, Number(meta && meta.lastSeq != null ? meta.lastSeq : 0) || 0);
  P83.spec.kseq = Math.max(0, Number(meta && meta.kseq) || 0);
  P83.spec.syncing = false;
  P83.spec.gaps = 0;
  P83.renderSpec();
};
P83.closeSpec = function (silent) {
  if (!silent && P83.spec.meta && P83.spec.meta.battleId) {
    Net.send({ t: 'spectateLeave', battleId: P83.spec.meta.battleId });
  }
  P83.spec.open = false;
  P83.spec.data = null;
  P83.spec.ended = null;
  const n = document.querySelector('.p83-spec-mask');
  if (n) n.remove();
  if (P83._escSpec) { Screens.removeEsc(P83._escSpec); P83._escSpec = null;
P83._escPick = null; }
};
P83.specUnit = function (u, side) {
  if (!u) return '';
  const hpCls = side === 'b' ? 'foe' : '';
  const tags = (u.down ? '<em class="p83-tag down">倒地</em>' : '') +
    (u.guard ? '<em class="p83-tag">防御</em>' : '') +
    (u.isMonster ? '<em class="p83-tag foe">魔物</em>' : '');
  return '<div class="p83-unit' + (u.down ? ' down' : '') + (u.isMonster ? ' mon' : '') + '">' +
    (u.isMonster ? '<div class="p83-monavatar">' + P83.esc((u.name || '魔物').slice(0, 1)) + '</div>' : P83.avatar(u.hero, u.name)) +
    '<div class="p83-unit-tx"><div class="p83-unit-nm"><b>' + P83.esc(u.name || '') + '</b>' + tags +
      '<span>Lv.' + (u.level || 1) + ' · 战力 ' + P83.fmt(u.power || 0) + '</span></div>' +
      P83.hpBar(u.hp, u.hpMax, hpCls) +
      '<div class="p83-skills">' + (u.skills || []).filter(Boolean).map(function (sk) {
        return '<span class="p83-skill' + (sk.ready ? ' ready' : '') + '">' + P83.esc(sk.name || '技能') + (sk.cd > 0 ? ' · ' + sk.cd : '') + '</span>';
      }).join('') + '</div>' +
    '</div>' +
  '</div>';
};
P83.renderSpec = function () {
  if (!P83.spec.open) return;
  const old = document.querySelector('.p83-spec-mask');
  if (old) old.remove();
  const meta = P83.spec.meta || {};
  const d = P83.spec.data;
  const ended = P83.spec.ended;
  const title = (d && d.title) || meta.title || '观 战';
  const delay = (meta.delayMs || 3500) / 1000;
  let body = '';
  if (ended) {
    const win = ended.winner ? ended.winner.name : (ended.result === 'win' ? '队伍胜利' : (ended.result === 'lose' ? '队伍失败' : '平局'));
    body = '<div class="p83-end">' +
      '<b>战 斗 结 束</b>' +
      '<div class="p83-end-res">' + (ended.winner ? ('胜者：' + P83.esc(ended.winner.name)) : (ended.result === 'win' ? '队伍胜利' : (ended.result === 'lose' ? '队伍失败' : '平局'))) + '</div>' +
      '<div class="p83-end-sub">' + (ended.reasonText ? P83.esc(ended.reasonText) : '') + ' · 回合 ' + (ended.round || 0) +
        ' · 用时 ' + Math.max(1, Math.round((ended.durationMs || 0) / 1000)) + ' 秒' +
        (ended.alive ? ' · 存活 ' + (ended.alive[0] || 0) + ' : ' + (ended.alive[1] || 0) : '') + '</div>' +
      '<div class="p83-end-teams">' +
        '<div><span>左方</span>' + (ended.teamA || []).map(function (x) { return '<i>' + P83.esc(x.name) + ' · ' + P83.fmt(x.hp) + '/' + P83.fmt(x.hpMax) + '</i>'; }).join('') + '</div>' +
        '<div><span>右方</span>' + (ended.teamB || []).map(function (x) { return '<i>' + P83.esc(x.name) + ' · ' + P83.fmt(x.hp) + '/' + P83.fmt(x.hpMax) + '</i>'; }).join('') + '</div>' +
      '</div>' +
    '</div>';
  } else if (!d || P83.spec.waiting) {
    body = '<div class="p83-waiting"><b>正在接收延迟画面…</b><span>为避免偷看实时指令，战斗画面延迟 ' + delay.toFixed(1) + ' 秒</span></div>';
  } else {
    const order = (d.order || []).map(function (o) {
      const cur = d.turn && ((o.pid && d.turn.pid === o.pid) || (o.kind === 'm' && d.turn.kind === 'm'));
      return '<span class="p83-ochip' + (cur ? ' cur' : '') + '">' + P83.esc(o.name || '') + '<i>' + (o.spd || 0) + '</i></span>';
    }).join('');
    body =
      '<div class="p83-arena">' +
        '<div class="p83-side a">' + (d.teamA || []).map(function (u) { return P83.specUnit(u, 'a'); }).join('') + '</div>' +
        '<div class="p83-vs">VS<em>回合 ' + (d.round || 1) + ' / ' + (d.maxRounds || 20) + '</em></div>' +
        '<div class="p83-side b">' + (d.teamB || []).map(function (u) { return P83.specUnit(u, 'b'); }).join('') + '</div>' +
      '</div>' +
      '<div class="p83-order"><span>行动条</span><div>' + order + '</div></div>' +
      '<div class="p83-log">' + (d.log || []).slice(-12).map(function (l) {
        return '<div class="p83-ln"><i>' + (l.n || 0) + '</i><span>' + P83.esc(l.text || '') + '</span></div>';
      }).join('') + '</div>';
  }
  const mask = el('div', 'modal-mask p83-spec-mask');
  /* p99：模式 / 回合 / 比分（KOF 胜场）/ 存活人数 / 帧序号 / 延迟提示 */
  const statBits = P83.specStatBits(Object.assign({}, meta, d || {}, {
    spectators: P83.spec.spectators, maxSpectators: meta.maxSpectators
  }), false);
  const seqText = P83.spec.lastSeq ? ('帧 #' + P83.spec.lastSeq + (P83.spec.syncing ? ' · 同步中' : '')) : '等待首帧';
  mask.innerHTML =
    '<div class="panel modal p83-panel p83-spec">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<button class="modal-x" id="p83SpecX">×</button>' +
      '<div class="p83-head"><div><b>' + P83.esc(title) + '</b>' +
        '<span class="p83-sub">观战人数 ' + (P83.spec.spectators || 0) + ' / ' + (meta.maxSpectators || 20) +
        ' · 延迟 ' + delay.toFixed(1) + ' 秒 · 只读</span></div>' +
        '<div class="p83-live">延迟 ' + delay.toFixed(1) + ' 秒</div></div>' +
      '<div class="p83-specbar">' + statBits.map(function (s) {
        return '<span>' + P83.esc(s) + '</span>';
      }).join('') + '<span class="p83-seqn">' + P83.esc(seqText) + '</span></div>' +
      '<div class="p83-body">' + body + '</div>' +
      '<div class="p83-foot"><span>观战不可操作 · 延迟 ' + delay.toFixed(1) + ' 秒 · 不显示双方背包 / 金币 / 精确属性 · 只能在世界或队伍频道发言</span>' +
        '<button class="btn sm ghost" id="p83SpecExit">退 出 观 战</button></div>' +
    '</div>';
  (document.getElementById('ui') || document.body).appendChild(mask);
  const log = mask.querySelector('.p83-log');
  if (log) log.scrollTop = log.scrollHeight;
  mask.onclick = function (e) { if (e.target === mask) P83.closeSpec(); };
  mask.querySelector('#p83SpecX').onclick = function () { Audio2.click(); P83.closeSpec(); };
  mask.querySelector('#p83SpecExit').onclick = function () { Audio2.click(); P83.closeSpec(); };
  const exitEnd = mask.querySelector('#p83SpecExitEnd');
  if (exitEnd) exitEnd.onclick = function () { Audio2.click(); P83.closeSpec(); };
  if (P83._escSpec) Screens.removeEsc(P83._escSpec);
  P83._escSpec = Screens.pushEsc(function () { P83.closeSpec(); return true; });
};

/* ============================================================
   服务端推送
   ============================================================ */
Net.on('stallState', function (m) {
  if (!m || !m.ok) return;
  if (m.me) P83.takeMe(m.me);
  if (m.stall) {
    if (P83.stall.my && m.stall.id === P83.stall.my.id) P83.stall.my = m.stall;
    else if (P83.stall.view && m.stall.id === P83.stall.view.id) {
      P83.stall.view = Object.assign({}, P83.stall.view, m.stall);
      P83.stall.viewLoading = false;
      P83.renderStallView();
    } else if (m.mine) P83.stall.my = m.stall;
    else P83.stall.view = Object.assign({}, P83.stall.view || {}, m.stall);
  } else if (m.mine) {
    P83.stall.my = null;
  }
  P83.stall.loading = false;
  if (P83.stall.open) P83.renderStall();
  if (P83.stall.view && !P83.stall.viewLoading) P83.renderStallView();
});
Net.on('stallBrowse', function (m) {
  if (!m) return;
  P83.stall.browse.rows = m.rows || [];
  P83.stall.browse.page = m.page || 1;
  P83.stall.browse.pages = m.pages || 1;
  P83.stall.browse.total = m.total || 0;
  P83.stall.browse.loading = false;
  if (m.me) P83.takeMe(m.me);
  if (P83.stall.open) P83.renderStall();
});
Net.on('stallAck', function (m) {
  if (!m) return;
  if (m.op === 'open') {
    P83.stall.pending = false;
    P83.stall.my = m.stall || null;
    if (m.me) P83.takeMe(m.me);
    toast('摊位已开业 · 头顶招牌已出现在竞技场', '#7fe0b0');
    P83.syncStallMap(P83.stalls);
  } else if (m.op === 'add') {
    const pa = P83.stall.pendingAdd;
    if (pa) {
      if (pa.kind === 'equip' && pa.uid) {
        for (let i = (S.bag || []).length - 1; i >= 0; i--) {
          const b = S.bag[i];
          if (b && b.kind === 'equip' && String(b.uid) === String(pa.uid)) { S.bag.splice(i, 1); break; }
        }
        try { save(); } catch (e) {}
        if (typeof updateHUD === 'function') updateHUD();
        if (typeof MP !== 'undefined' && MP.syncInventory) MP.syncInventory();
      } else {
        P83.applyStackRemoval(pa.kind, pa.itemId, pa.count);
      }
      P83.stall.pendingAdd = null;
    }
    P83.stall.my = m.stall || P83.stall.my;
    toast('已上架 · 「' + P83.esc((m.entry && m.entry.name) || '商品') + '」由服务端托管', '#7fe0b0');
  } else if (m.op === 'addBatch') {
    /* p89：按服务端实际入托条目扣减本地背包，裁剪后的数量以服务端为准 */
    const added = m.added || [];
    if (!m.ok) {
      if (m.stall) P83.stall.my = m.stall;
      if (m.me) P83.takeMe(m.me);
      toast(m.msg || '没有可上架的商品', '#ffb08a');
    } else {
      for (const it of added) {
        if (it.kind === 'equip' && it.item) {
          const uid = it.item.uid;
          for (let i = (S.bag || []).length - 1; i >= 0; i--) {
            const b = S.bag[i];
            if (b && b.kind === 'equip' && String(b.uid) === String(uid)) { S.bag.splice(i, 1); break; }
          }
        } else {
          P83.applyStackRemoval(it.kind, it.itemId, it.count || 1);
        }
      }
      try { save(); } catch (e) {}
      if (typeof updateHUD === 'function') updateHUD();
      if (typeof MP !== 'undefined' && MP.syncInventory) MP.syncInventory();
      P83.stall.my = m.stall || P83.stall.my;
      if (m.me) P83.takeMe(m.me);
      const skip = (m.skipped || []).length;
      toast('批量上架 ' + added.length + ' 条' + (m.clipped ? ' · 裁剪 ' + m.clipped + ' 条' : '') +
        (skip ? ' · 跳过 ' + skip + ' 条' : '') + ' · 服务端已托管', '#7fe0b0');
    }
  } else if (m.op === 'offer') {
    if (m.me) P83.takeMe(m.me);
    if (m.stall && P83.stall.view && m.stall.id === P83.stall.view.id) P83.stall.view = m.stall;
    toast('议价已发出 · 等待摊主 60 秒内回应', '#ffe0a0');
  } else if (m.op === 'offerAccept') {
    if (m.me) P83.takeMe(m.me);
    P83.stall.my = m.stall || P83.stall.my;
    toast('已接受议价 · 「' + P83.esc(m.itemName || '商品') + '」按 ' + P83.fmt(m.price || 0) +
      ' 金币成交，实收 ' + P83.fmt(m.net || 0), '#7fe0b0');
  } else if (m.op === 'offerReject') {
    if (m.me) P83.takeMe(m.me);
    P83.stall.my = m.stall || P83.stall.my;
    toast('已拒绝该议价', '#ffe0a0');
  } else if (m.op === 'remove') {
    P83.stall.my = m.stall || P83.stall.my;
    toast(m.msg || '已下架', '#ffe0a0');
  } else if (m.op === 'close') {
    P83.stall.my = null;
    if (m.me) P83.takeMe(m.me);
    toast(m.msg || '已收摊', '#ffe0a0');
  }
  if (P83.stall.open) P83.renderStall();
});
Net.on('stallBuyAck', function (m) {
  P83.stall.pending = false;
  if (!m || !m.ok) return;
  /* p100：购买后按服务端 me.stacks 校准背包，避免本地旧快照（10）盖住账本（4） */
  if (m.me) P83.takeMe(m.me);
  if (m.channel === 'bag' && m.item && m.item.tplId != null) {
    const ex = { uid: m.item.uid, enh: m.item.enh || 0, affixes: m.item.affixes || [] };
    addEquip(m.item.tplId, m.item.stats || undefined, ex);
    try { save(); } catch (e) {}
    if (typeof updateHUD === 'function') updateHUD();
    if (typeof MP !== 'undefined' && MP.sendStats) MP.sendStats(true);
    if (typeof MP !== 'undefined' && MP.syncInventory) MP.syncInventory();
    toast('购买成功 · 「' + (m.name || '装备') + '」已放入背包', '#8ed178');
  } else if (m.channel === 'mail') {
    toast('购买成功 · 背包已满，商品已发送到邮箱', '#8ed178');
  } else {
    toast('购买成功 · 「' + (m.name || '商品') + '」已到账', '#8ed178');
  }
  if (P83.stall.view) { P83.stall.viewLoading = true; Net.send({ t: 'stallGet', reqId: P83.req(), stallId: P83.stall.view.id }); }
  if (P83.stall.tab === 'browse' && P83.stall.open) Net.send({ t: 'stallBrowse', reqId: P83.req(), page: P83.stall.browse.page });
});
Net.on('stallSold', function (m) {
  if (!m) return;
  toast('摊位成交 · 「' + (m.name || '商品') + '」实收 ' + P83.fmt(m.net || 0) + ' 金币', '#ffe0a0');
  Net.send({ t: 'stallMine', reqId: P83.req(), stacks: P83.stackSnapshot() });
});
Net.on('stallEnded', function (m) {
  P83.stall.my = null;
  toast((m.reason === 'expired' ? '摊位已到期收摊' : '摊位已收摊') +
    ' · 退回 ' + (m.returned || 0) + ' 件' + (m.pending ? ' · 部分暂存待邮箱腾空' : ''), '#ffe0a0');
  if (P83.stall.open) P83.renderStall();
  P83.syncStallMap(P83.stalls);
  Net.send({ t: 'stallMap' });
});
/* ---------- p89：离线摆摊汇总（上线弹一次，确认后不再重复） ---------- */
P83.openSummary = function (m) {
  if (!m || !m.stallId) return;
  if (P83.stall.summaryAcked === m.stallId) return;
  P83.stall.summary = m;
  const old = document.querySelector('.p83-summary-mask');
  if (old) old.remove();
  const totals = m.totals || {};
  const soldRows = (m.sold || []).length ? m.sold.map(function (x) {
    return '<div class="p83-sumrow"><b>' + P83.esc(x.name) + (x.count > 1 ? ' ×' + x.count : '') + '</b>' +
      '<span>' + (x.buyerName ? '买家 ' + P83.esc(x.buyerName) : '已成交') + '</span>' +
      '<i>' + P83.fmt(x.price) + ' 金 · 实收 ' + P83.fmt(x.net) + '</i></div>';
  }).join('') : '<div class="p83-empty">离线期间没有成交</div>';
  const retRows = (m.returned || []).length ? m.returned.map(function (x) {
    return '<span class="p83-retchip">' + P83.esc(x.name) + (x.count > 1 ? ' ×' + x.count : '') + '</span>';
  }).join('') : '<span class="p83-retchip">无退回商品</span>';
  const mask = el('div', 'modal-mask p83-summary-mask');
  mask.innerHTML =
    '<div class="panel modal p83-panel p83-summary">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<button class="modal-x" id="p83SumX">×</button>' +
      '<div class="p83-head"><div><b>摆 摊 汇 总</b><span class="p83-sub">「' + P83.esc(m.name || '摊位') + '」' +
        (m.reason === 'expired' ? '已到期收摊' : '已收摊') + ' · ' +
        (m.closedAt ? new Date(m.closedAt).toLocaleString('zh-CN', { hour12: false }) : '') + '</span></div>' +
        '<div class="p83-wallet">实收 <b>' + P83.fmt(totals.net || 0) + '</b> 金币</div></div>' +
      '<div class="p83-sum-totals"><span>成交 <b>' + (totals.sold || 0) + '</b> 件</span>' +
        '<span>成交额 <b>' + P83.fmt(totals.gross || 0) + '</b></span>' +
        '<span>成交税 <b>' + P83.fmt(totals.tax || 0) + '</b></span>' +
        '<span>退回 <b>' + (m.returnedCount || 0) + '</b> 件' + (m.pending ? ' · 暂存 ' + m.pending + ' 件' : '') + '</span></div>' +
      '<div class="p83-sum-hd">成交明细</div>' +
      '<div class="p83-sumlist">' + soldRows + '</div>' +
      '<div class="p83-sum-hd">退还明细（已退回背包 / 邮件）</div>' +
      '<div class="p83-sumrets">' + retRows + '</div>' +
      '<div class="p83-foot"><span>退回商品在邮箱中领取；未售商品不会丢失</span>' +
        '<button class="btn sm gold" id="p83SumOk">确 认</button></div>' +
    '</div>';
  (document.getElementById('ui') || document.body).appendChild(mask);
  let closed = false;
  const close = function () {
    if (closed) return;
    closed = true;
    P83.stall.summaryAcked = m.stallId;
    Net.send({ t: 'stallSummaryAck', reqId: P83.req(), stallId: m.stallId });
    mask.remove();
    if (P83._escSummary) { Screens.removeEsc(P83._escSummary); P83._escSummary = null; }
    P83.stall.summary = null;
  };
  mask.onclick = function (e) { if (e.target === mask) close(); };
  mask.querySelector('#p83SumX').onclick = function () { Audio2.click(); close(); };
  mask.querySelector('#p83SumOk').onclick = function () { Audio2.click(); close(); };
  if (P83._escSummary) Screens.removeEsc(P83._escSummary);
  P83._escSummary = Screens.pushEsc(function () { close(); return true; });
};
Net.on('stallSummary', function (m) {
  /* p102：先暂存，等大厅可见再弹；标题页/战斗中不打扰 */
  if (!m || !m.stallId) return;
  P83.stall.summary = m;
  P83.maybeOpenSummary();
});
/* 卖家收到议价 / 议价超时 */
Net.on('stallOffer', function (m) {
  if (!m) return;
  if (m.role === 'seller') {
    if (m.expired) toast('有一条议价已超时失效', '#c8b89a');
    else toast('收到议价 · 「' + P83.esc(m.itemName || '商品') + '」出价 ' + P83.fmt(m.price || 0) +
      ' 金币 · 60 秒内回应', '#ffe0a0');
    Net.send({ t: 'stallMine', reqId: P83.req(), stacks: P83.stackSnapshot() });
  }
});
/* 买家收到议价结果（接受 / 拒绝 / 超时 / 取消） */
Net.on('stallOfferResult', function (m) {
  if (!m) return;
  toast(m.msg || ('议价' + (m.status === 'accepted' ? '已成交' : (m.status === 'expired' ? '已超时' : '已结束'))), '#ffe0a0');
  if (P83.stall.view) {
    P83.stall.viewLoading = true;
    Net.send({ t: 'stallGet', reqId: P83.req(), stallId: P83.stall.view.id });
  }
  if (P83.stall.open) Net.send({ t: 'stallMine', reqId: P83.req(), stacks: P83.stackSnapshot() });
});
Net.on('stallLedger', function (m) {
  P83.stall.ledger = (m && m.rows) || [];
  if (P83.stall.open) P83.renderStall();
});
Net.on('stallMap', function (m) { P83.syncStallMap((m && m.stalls) || []); });
Net.on('stallErr', function (m) {
  P83.stall.pending = false;
  P83.stall.loading = false;
  P83.stall.browse.loading = false;
  P83.stall.viewLoading = false;
  P83.stall.pendingAdd = null;
  toast((m && m.msg) || '摆摊操作失败', '#ffb08a');
  if (P83.stall.open) P83.renderStall();
  if (P83.stall.view) P83.renderStallView();
});

/* ---------- 观战推送 ---------- */
Net.on('spectateList', function (m) {
  P83.spec.rows = (m && m.rows) || [];
  if (P83.spec.listOpen) P83.renderSpecList();
});
Net.on('spectateStart', function (m) {
  if (!m) return;
  P83.spec.meta = m;
  P83.spec.spectators = m.spectators || 0;
  P83.openSpecPanel(m);
});
Net.on('spectateResume', function (m) {
  if (!m) return;
  P83.spec.meta = Object.assign({}, P83.spec.meta || {}, m);
  P83.spec.spectators = m.spectators || 0;
  P83.spec.lastSeq = Math.max(0, Number(m.lastSeq != null ? m.lastSeq : P83.spec.lastSeq) || 0);
  if (!P83.spec.open) P83.openSpecPanel(m);
  toast('已重新连回观战 · ' + (m.title || ''), '#7fe0b0');
});
Net.on('spectateState', function (m) {
  if (!m) return;
  if (!P83.spec.open) return;
  /* p99：seq 连续性检查 —— 跳号（prevSeq > lastSeq）立即请求快照重同步 */
  const st = P83.specSeqCheck(P83.spec.lastSeq || 0, m);
  if (st === 'gap') {
    P83.spec.syncing = true;
    P83.spec.gaps = (P83.spec.gaps || 0) + 1;
    Net.send({
      t: 'spectateSync', reqId: P83.req(),
      battleId: (P83.spec.meta && P83.spec.meta.battleId) || m.battleId,
      seq: P83.spec.lastSeq || 0
    });
    if (P83.spec.gaps <= 2) toast('观战帧缺口，正在请求快照重同步…', '#9fd7ff');
    P83.renderSpec();
    return;
  }
  if (st === 'stale') return;
  if (m.resync || m.snapshot) P83.spec.syncing = false;
  if (m.seq != null) P83.spec.lastSeq = Math.max(0, Number(m.seq) || 0);
  if (m.kseq != null) P83.spec.kseq = Math.max(0, Number(m.kseq) || 0);
  if (m.waiting) { P83.spec.waiting = true; }
  else { P83.spec.data = m; P83.spec.waiting = false; }
  if (m.spectators != null) P83.spec.spectators = m.spectators;
  P83.renderSpec();
});
Net.on('spectateCount', function (m) {
  if (!m) return;
  P83.spec.spectators = m.spectators || 0;
  const elx = document.querySelector('.p83-spec .p83-sub');
  if (elx && P83.spec.meta) {
    elx.textContent = '观战人数 ' + P83.spec.spectators + ' / ' + (P83.spec.meta.maxSpectators || 20) +
      ' · 延迟 ' + (((P83.spec.meta.delayMs || 3500) / 1000).toFixed(1)) + ' 秒 · 只读';
  }
});
Net.on('spectateEnd', function (m) {
  if (!m) return;
  P83.spec.ended = m;
  P83.spec.waiting = false;
  if (!P83.spec.open) P83.openSpecPanel(m);
  P83.renderSpec();
});
Net.on('spectateLeft', function () {
  P83.closeSpec(true);
});
Net.on('spectateErr', function (m) {
  toast((m && m.msg) || '无法观战', '#ffb08a');
  if (P83.spec.open) P83.closeSpec(true);
});

/* ---------- 与现有系统对接 ---------- */
/* 装备 / 药水 / 卷轴 / 锻造材料：摆摊退回或成交后由 loot 下发 */
if (typeof MP !== 'undefined' && MP.applyLoot) {
  const origApplyLoot = MP.applyLoot;
  MP.applyLoot = function (items, from) {
    const forge = [];
    const rest = [];
    for (const it of (items || [])) {
      if (it && it.kind === 'forge') forge.push(it); else rest.push(it);
    }
    if (forge.length) {
      const f = Forge.ensure();
      let names = [];
      if (f) {
        for (const it of forge) {
          const n = Math.max(0, Math.round(Number(it.count) || 1));
          if (Number(it.id) === 2) { f.soul += n; names.push('魂屑 ×' + n); }
          else { f.iron += n; names.push('精铁 ×' + n); }
        }
        Forge.touch();
      }
      toast('获得 ' + names.join(' · '), '#ffd88a');
    }
    return origApplyLoot.call(MP, rest, from);
  };
}
/* p87/p89：大厅不再注入市集入口，摆摊入口统一在竞技场地图（热点 + 左侧浮钮） */
/* 进入竞技场 / 回到大厅时拉取摊位地图 */
if (typeof MP !== 'undefined' && MP.onLayout) {
  const origOnLayout = MP.onLayout;
  MP.onLayout = function (m) {
    origOnLayout.call(MP, m);
    if (MP.active && MP.arenaMap) Net.send({ t: 'stallMap' });
  };
}
P83._fabTimer = setInterval(P83.tickFab, 900);
P83.tickFab();
if (typeof window !== 'undefined') window.P83 = P83;
