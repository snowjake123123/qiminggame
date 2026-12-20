/* p76：迷宫家园客户端
   p82：9×9 / 11×11 双尺寸（同一套瓦片与校验）、尺寸切换、3 回合快速结算开关
   - 960 弹窗：总览（牌坊/三宫格/访客/模板）· 布置（双层瓦片编辑器）· 模板 · 访客 · 奖励
   - 编辑器：108 网格调色板、拖拽放置/拆除、移动起终点、撤销重做、自动保存、预算六项、试玩、发布
   - 隐形墙编辑态青色斜纹 + 虚线 + ◌；试玩/访客态按地面渲染，只靠碰撞涟漪提示
   - 访客：迷雾三态、草丛邻 1 格显形、隐形墙三环涟漪、四类陷阱、宝箱光柱、终点封印、通关镜头与路线回顾
   所有校验、扣费、奖励与战斗结算都在服务端，客户端只做展示与提交。 */
const Homestead = {
  open: false, tab: 'overview', home: null, caps: null, wallet: null,
  draft: null, errors: [], warnings: [], budget: null, visits: [], list: [], templates: [],
  tool: 'wall', trapKind: 'spike', chestKind: 'gold', chestAmount: 300,
  selected: null, saveState: 'saved', saveTimer: 0, dragging: false, dirty: false,
  undoStack: [], redoStack: [],
  visit: null, got: { gold: 0, diamond: 0 }, route: [],
  busy: false, pendingPublish: false, locked: false, sealAt: 0, bumps: 0, bumpAt: 0,
  /* p82：11×11 大宅邸与守卫战结算方式 */
  quickPref: false,
  /* p88：点赞 / 留言 / 排行 */
  social: { likes: 0, myLike: false, commentCount: 0, rows: [], myComment: false, homePid: '' },
  lastVisitHome: '', lastVisitPreview: false,
  rank: { board: 'speed', rows: [], loading: false, at: 0 },
  /* p88：编辑器双指缩放（0.8–2.0） */
  zoom: { z: 1, tx: 0, ty: 0, pointers: {}, pinch: null, pending: 0, dirty: false, strokePainted: false }
};

/* 9 种瓦片元数据：编辑器/模板/预算共用 */
Homestead.TILES = [
  { kind: 'floor', name: '地面', glyph: '▤', cls: 'floor', cost: 0, tip: '默认铺满，可通行' },
  { kind: 'wall', name: '墙', glyph: '▩', cls: 'wall', cost: 1, tip: '阻挡通行与视野' },
  { kind: 'secret', name: '隐形墙', glyph: '◌', cls: 'hidden', cost: 2, tip: '访客看不见，撞上只出涟漪' },
  { kind: 'grass', name: '草丛', glyph: '≋', cls: 'grass', cost: 1, tip: '可通行，遮挡视野并藏物件' },
  { kind: 'trap', name: '陷阱', glyph: '▲', cls: 'trap', cost: 2, tip: '地刺 / 毒雾 / 传送 / 警报' },
  { kind: 'monster', name: '怪物', glyph: '✦', cls: 'mon', cost: 4, tip: '接触后进入守卫战' },
  { kind: 'chest', name: '宝箱', glyph: '▣', cls: 'chest', cost: 3, tip: '清怪后开启，奖励已托管' },
  { kind: 'start', name: '起点', glyph: '⚑', cls: 'start', cost: 0, tip: '访客出生点，可移动' },
  { kind: 'exit', name: '终点', glyph: '⛩', cls: 'exit', cost: 0, tip: '清怪后到达即通关' }
];
Homestead.TRAP_KINDS = {
  spike: { name: '地刺', glyph: '▲' }, poison: { name: '毒雾', glyph: '☣' },
  warp: { name: '传送', glyph: '✵' }, alarm: { name: '警报', glyph: '◉' }
};
Homestead.DAY = function () {
  const d = new Date();
  return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
};
Homestead.publishNeed = function () { return Math.max(1, Number(Homestead.caps && Homestead.caps.publishLevel) || 3); };
Homestead.visitNeed = function () { return Math.max(1, Number(Homestead.caps && Homestead.caps.visitLevel) || 1); };
Homestead.level = function () {
  const c = Number(Homestead.caps && Homestead.caps.level) || 0;
  const a = typeof MP !== 'undefined' ? Number(MP.level) : 0;
  const b = typeof S !== 'undefined' ? Number(S.level) : 0;
  return Math.max(1, c || a || b || 1);
};
Homestead.canPublish = function () { return Homestead.level() >= Homestead.publishNeed(); };
Homestead.canVisit = function () { return Homestead.level() >= Homestead.visitNeed(); };
Homestead.sizeNeed = function () { return Math.max(1, Number(Homestead.caps && Homestead.caps.sizeLevel) || 10); };
Homestead.sizeUnlocked = function () { return !!(Homestead.caps && Homestead.caps.sizeUnlocked); };
Homestead.quickUnlocked = function () { return !!(Homestead.caps && Homestead.caps.quickUnlocked); };
Homestead.quickLevel = function () { return Number(Homestead.caps && Homestead.caps.quickLevel) || 5; };
Homestead.loadQuickPref = function () {
  try {
    const v = localStorage.getItem('qm_home_quick');
    if (v === '1' || v === '0') Homestead.quickPref = v === '1';
  } catch (e) {}
  if (typeof MP !== 'undefined') MP.homeQuick = !!Homestead.quickPref;
};
Homestead.setQuick = function (on) {
  Homestead.quickPref = !!on;
  if (typeof MP !== 'undefined') MP.homeQuick = !!on;
  try { localStorage.setItem('qm_home_quick', on ? '1' : '0'); } catch (e) {}
};
Homestead.layerSize = function (lay) {
  const n = Number(lay && (lay.size || lay.cols || lay.rows)) || 9;
  return n === 11 ? 11 : 9;
};
/* 尺寸化预算：优先用服务端下发的 bySize，老服务端回退到 9×9 字段 */
Homestead.capsOf = function (size) {
  const c = Homestead.caps || {};
  const by = c.bySize || {};
  const pick = by[size] || null;
  return pick || {
    size: size, points: c.budget || 60, maxWalls: c.maxWalls || 35, maxSecrets: c.maxSecrets || 0,
    maxGrass: c.maxGrass || 24, maxMonsters: c.maxMonsters || 1, maxTraps: c.maxTraps || 2,
    maxChests: c.maxChests || 1
  };
};
Homestead.lockTip = function () {
  return '布置家园需要 Lv.' + Homestead.publishNeed() + '（当前 Lv.' + Homestead.level() + '），可通过联机击杀 / 每日任务 / 竞技场获取经验升级';
};

/* ---------- 面板 ---------- */
Homestead.openPanel = function () {
  if (typeof Net === 'undefined' || !Net.connected) { toast('联机未连接，无法打开家园', '#ff8a6a'); return; }
  if (typeof S !== 'undefined' && (!S.started || !S.name)) { toast('先去单人模式创建角色', '#ffb08a'); return; }
  Homestead.loadQuickPref();
  Homestead.open = true;
  Homestead.tab = 'overview';
  /* p102：打开面板一律从 100% 开始，避免上次异常缩放/平移带进来 */
  Homestead.resetZoom();
  Homestead.home = null;
  Homestead.errors = [];
  Homestead.warnings = [];
  Homestead.draft = null;
  Homestead.undoStack = [];
  Homestead.redoStack = [];
  Homestead.social = { likes: 0, myLike: false, commentCount: 0, rows: [], myComment: false, homePid: '' };
  Homestead.rank.loading = true;
  Net.send({ t: 'homeGet' });
  Net.send({ t: 'homeVisits' });
  Net.send({ t: 'homeList' });
  Net.send({ t: 'homeComments' });
  Net.send({ t: 'homeRank', board: Homestead.rank.board });
  Homestead.render();
};
Homestead.closePanel = function () {
  Homestead.open = false;
  Homestead.dragging = false;
  /* p88：退出编辑/关闭面板一律复位缩放，避免下次进 9×9 还停在上次视图 */
  Homestead.resetZoom();
  /* p79：拖拽幽灵格挂在 #ui 上，关闭面板时必须一起移除，否则会残留在主页/地图上 */
  Homestead.hideGhost();
  const ghost = document.querySelector('.hs-ghost');
  if (ghost) ghost.remove();
  const mask = document.querySelector('.hs-mask');
  if (mask) mask.remove();
  if (Homestead.locked) { Homestead.locked = false; try { unlockUI(); } catch (e) {} }
};
Homestead.tabList = function () {
  return [['overview', '概 览'], ['edit', '布 置'], ['template', '模 板'], ['visit', '访 客'], ['social', '留 言'], ['rank', '排 行'], ['reward', '奖 励']];
};
Homestead.render = function () {
  const old = document.querySelector('.hs-mask');
  if (old) old.remove();
  const mask = el('div', 'modal-mask hs-mask show');
  const h = Homestead.home;
  const w = Homestead.wallet || (MP.wallet && MP.wallet.ready ? MP.wallet : { gold: S.gold || 0, diamond: S.diamond || 0 });
  const statusText = !h ? '读取中…'
    : h.status === 'published' ? ('已发布 · v' + h.version)
      : h.status === 'disabled' ? '已下架' : '草稿 · 仅自己可见';
  const tabs = Homestead.tabList().map(function (t) {
    const need = t[0] === 'edit' && !Homestead.canPublish()
      ? '<i class="hs-tab-need">需 Lv.' + Homestead.publishNeed() + '</i>' : '';
    return '<button class="hs-tab' + (Homestead.tab === t[0] ? ' on' : '') + (need ? ' locked' : '') + '" data-tab="' + t[0] + '">' + t[1] + need + '</button>';
  }).join('');
  mask.innerHTML =
    '<div class="panel modal hs-panel hs-in">' +
      '<div class="hs-head">' +
        '<div class="hs-title"><span class="k">HOMESTEAD</span>' +
          '<b>家 园</b><span class="hs-name">' + MP.escName(h ? h.name : '我的家园') + '</span>' +
          '<span class="hs-badge">' + statusText + '</span></div>' +
        '<div class="hs-wallet"><span>金币 <b>' + fmt(w.gold || 0) + '</b></span>' +
          '<span>钻石 <b>' + (w.diamond || 0) + '</b></span></div>' +
        '<button class="hs-close" id="homeClose" aria-label="关闭家园">×</button>' +
      '</div>' +
      '<div class="hs-tabs">' + tabs + '</div>' +
      '<div class="hs-body" id="homeBody">' + Homestead.bodyHTML() + '</div>' +
      '<div class="hs-foot" id="homeFoot">' + Homestead.footHTML() + '</div>' +
    '</div>';
  document.getElementById('ui').appendChild(mask);
  if (!Homestead.locked) { Homestead.locked = true; lockUI(); }
  mask.querySelector('#homeClose').onclick = function () { Audio2.click(); Homestead.closePanel(); };
  mask.addEventListener('click', function (e) { if (e.target === mask) Homestead.closePanel(); });
  mask.querySelectorAll('.hs-tab').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      Homestead.tab = b.dataset.tab;
      Homestead.errors = [];
      /* p88：离开布置页复位缩放，避免缩放状态带到总览/模板 */
      if (Homestead.tab !== 'edit') Homestead.resetZoom();
      if (Homestead.tab === 'edit' && !Homestead.canPublish()) toast(Homestead.lockTip(), '#ffb08a');
      if (Homestead.tab === 'visit') { Net.send({ t: 'homeVisits' }); Net.send({ t: 'homeList' }); }
      if (Homestead.tab === 'template') Net.send({ t: 'homeTemplates' });
      if (Homestead.tab === 'social') { Net.send({ t: 'homeComments' }); Net.send({ t: 'homeGet' }); }
      if (Homestead.tab === 'rank') { Homestead.rank.loading = true; Net.send({ t: 'homeRank', board: Homestead.rank.board }); }
      Homestead.refresh();
    };
  });
  Homestead.bind();
};
Homestead.refresh = function () {
  const body = document.getElementById('homeBody');
  const foot = document.getElementById('homeFoot');
  if (body) body.innerHTML = Homestead.bodyHTML();
  if (foot) foot.innerHTML = Homestead.footHTML();
  Homestead.bind();
  /* p88：刷新会重建网格 DOM，缩放状态保存在 Homestead.zoom，这里重新贴回 transform */
  if (Homestead.open && Homestead.tab === 'edit') Homestead.applyZoom();
};
Homestead.bodyHTML = function () {
  if (!Homestead.home) return '<div class="hs-empty">正在读取家园…</div>';
  if (Homestead.tab === 'edit') return Homestead.editHTML();
  if (Homestead.tab === 'template') return Homestead.templateHTML();
  if (Homestead.tab === 'visit') return Homestead.visitHTML();
  if (Homestead.tab === 'social') return Homestead.socialHTML();
  if (Homestead.tab === 'rank') return Homestead.rankHTML();
  if (Homestead.tab === 'reward') return Homestead.rewardHTML();
  return Homestead.overviewHTML();
};

/* ---------- 牌坊 / 总览 ---------- */
Homestead.gateHTML = function () {
  const h = Homestead.home || {};
  const name = MP.escName((h.name || '我的家园').replace('的家园', '')).slice(0, 6) || '家园';
  let dust = '';
  for (let i = 0; i < 18; i++) {
    dust += '<i style="left:' + (4 + Math.random() * 92).toFixed(1) + '%;top:' + (30 + Math.random() * 55).toFixed(1) +
      '%;animation-delay:' + (Math.random() * 7).toFixed(2) + 's;animation-duration:' + (5.5 + Math.random() * 3.5).toFixed(2) + 's"></i>';
  }
  return '<div class="hs-hero">' +
      '<div class="hs-dust">' + dust + '</div>' +
      '<div class="hs-gate">' +
        '<i class="hs-pillar l"></i><i class="hs-pillar r"></i><i class="hs-lintel"></i>' +
        '<div class="hs-plaque">' + name + '</div>' +
        '<i class="hs-lantern l"></i><i class="hs-lantern r"></i><i class="hs-door"></i><i class="hs-steps"></i>' +
      '</div>' +
      '<div class="hs-heroinfo">' +
        '<div class="hrow"><span class="wow">园主 · ' + MP.escName(h.ownerName || (S && S.name) || '旅人') + '</span>' +
          '<span class="tag ok">' + (h.status === 'published' ? '已发布 v' + (h.version || 0) : h.status === 'disabled' ? '已下架' : '草稿') + '</span>' +
          '<span class="tag">主题 ' + Homestead.themeName(h.themeId) + '</span>' +
        '</div>' +
        '<div class="hstat"><b>' + (h.stats ? (h.stats.visitsTotal || 0) : 0) + '</b><span>累计访客</span></div>' +
      '</div>' +
    '</div>';
};
Homestead.themeName = function (id) {
  const map = {
    bamboo: '竹林迷径', ruin: '残垣回廊', mist: '雾隐花园', stardust: '星屑地宫', mirror: '镜影回廊',
    /* p88：新增两套高难模板 */
    frost: '霜庭迷阵', ember: '熔岩地窟'
  };
  return map[id] || '竹林迷径';
};
Homestead.lvlHTML = function () {
  const h = Homestead.home || {};
  const esc = h.escrow || {};
  const lv = h.level || Homestead.level();
  const caps = Homestead.caps || {};
  const stats = h.stats || {};
  const size = Homestead.layerSize(h.budget || h);
  const sizeTxt = size === 11 ? '11×11' : '9×9';
  const sizeNote = Homestead.sizeUnlocked() ? '已解锁 11×11 大宅邸' : ('11×11 需 Lv.' + Homestead.sizeNeed());
  return '<div class="hs-lvl">' +
      '<div class="hs-lvl-hd"><b>Lv.' + lv + '</b><span>解锁：怪物 ' + (caps.maxMonsters || 1) + ' · 机关 ' + (caps.maxTraps || 2) + ' · 网格 ' + sizeTxt + ' · ' + sizeNote + '</span></div>' +
      '<div class="hs-bar"><i style="right:' + Math.max(8, 100 - Math.min(100, lv * 8)) + '%"></i></div>' +
      '<div class="hs-esc">' +
        '<div class="it"><span>托管金币</span><b>' + fmt(esc.remainingGold || 0) + '<small>/ ' + fmt(esc.gold || 0) + '</small></b></div>' +
        '<div class="it"><span>托管钻石</span><b>' + (esc.remainingDiamond || 0) + '<small>/ ' + (esc.diamond || 0) + '</small></b></div>' +
        '<div class="it"><span>访客 / 通关</span><b>' + (stats.visitsTotal || 0) + ' / ' + (stats.clearsTotal || 0) + '</b></div>' +
      '</div>' +
    '</div>';
};
Homestead.dailyHTML = function () {
  const caps = Homestead.caps || {};
  const used = caps.used || {};
  return '<div class="hs-daily">' +
    '<div><span>今日访问</span><b>' + (used.visits || 0) + ' / ' + (caps.visitsPerDay || 3) + '</b></div>' +
    '<div><span>今日金币</span><b>' + fmt(used.gold || 0) + ' / ' + fmt(caps.dailyGold || 10000) + '</b></div>' +
    '<div><span>今日钻石</span><b>' + (used.diamond || 0) + ' / ' + (caps.dailyDiamond || 50) + '</b></div>' +
  '</div>';
};
Homestead.overviewHTML = function () {
  const h = Homestead.home;
  if (!h) return '<div class="hs-empty">正在读取家园…</div>';
  const canPublish = Homestead.canPublish();
  const canVisit = Homestead.canVisit();
  const gate = '<div class="hs-gatebar ' + (canPublish ? 'ok' : 'bad') + '">' +
    (canPublish
      ? '布置已解锁 · 发布需 Lv.' + Homestead.publishNeed() + ' · 进入他人家园需 Lv.' + Homestead.visitNeed()
      : '布置与发布需要 Lv.' + Homestead.publishNeed() + '（当前 Lv.' + Homestead.level() + '）· 联机击杀 / 每日任务 / 竞技场均可获得经验') +
    '</div>';
  const visitRows = (Homestead.visits || []).slice(0, 5).map(function (v) {
    const ok = v.result === 'cleared';
    const cls = ok ? 'ok' : (v.result === 'left' ? 'mid' : 'bad');
    const res = ok ? '通关' : v.result === 'left' ? '中途离开' : v.result === 'expired' ? '超时' : '进行中';
    return '<div class="hs-vrow"><span class="av">' + MP.escName((v.visitorName || '旅')[0]) + '</span>' +
      '<span class="nm">' + MP.escName(v.visitorName || '旅人') + '<em>' + Homestead.time(v.at) + ' · 击杀 ' + (v.killed || 0) + '/' + (v.total || 0) + '</em></span>' +
      '<span class="res ' + cls + '">' + res + '</span>' +
      '<span class="rw">' + (v.reward && v.reward.gold ? '+' + fmt(v.reward.gold) + ' 金' : v.reward && v.reward.diamond ? '+' + v.reward.diamond + ' 钻' : '—') + '</span></div>';
  }).join('') || '<div class="hs-empty small">还没有访客，发布后通关记录会出现在这里。</div>';
  const tpls = (Homestead.templates.length ? Homestead.templates : (Homestead.caps && Homestead.caps.templates) || []).slice(0, 4).map(function (t) {
    const size = Homestead.layerSize(t);
    return '<div class="hs-tplmini" data-tpl="' + t.id + '"><div class="mini' + (size === 11 ? ' m11' : '') + '">' + Homestead.miniHTML(t) + '</div>' +
      '<div class="nm">' + t.name + '</div><div class="mt">' + size + '×' + size + ' · 机关 ' + (t.traps || []).length + ' · 需 Lv.' + t.recommendedLevel + '</div></div>';
  }).join('');
  const soc = Homestead.social || {};
  const crows = (soc.rows || []).slice(0, 3).map(function (c) {
    const del = c.canDelete
      ? '<button class="hs-cdel" data-comment-del="' + c.id + '" title="删除这条留言">删 除</button>' : '';
    return '<div class="hs-crow"><span class="cn">' + MP.escName(c.name || '旅人') + '</span>' +
      '<span class="ct">' + (c.text || '') + '</span>' +
      '<span class="ca">' + Homestead.time(c.at) + '</span>' + del + '</div>';
  }).join('') || '<div class="hs-empty small">还没有留言，访客通关后可以点赞和留一句话。</div>';
  return Homestead.gateHTML() + Homestead.lvlHTML() + gate + Homestead.dailyHTML() +
    '<div class="hs-sect"><div class="hs-sect-title">访客留言 <em>点赞 ' + (soc.likes || 0) + ' · 留言 ' + (soc.commentCount || 0) + '</em>' +
      '<button class="btn ghost sm" id="homeGoSocial">全 部</button></div><div class="hs-clist">' + crows + '</div></div>' +
    '<div class="hs-sect"><div class="hs-sect-title">访客记录 <em>近 24 小时</em></div><div class="hs-vlist">' + visitRows + '</div></div>' +
    '<div class="hs-sect"><div class="hs-sect-title">主题模板 <em>套用后可微调</em></div><div class="hs-tplrow">' + tpls + '</div></div>' +
    '<div class="hs-cta">' +
      '<button class="btn gold" id="homeGoEdit"' + (canPublish ? '' : ' disabled') + '>' + (canPublish ? '进入编辑' : '布置需 Lv.' + Homestead.publishNeed()) + '</button>' +
      '<button class="btn ghost" id="homeBrowse"' + (canVisit ? '' : ' disabled') + '>访客视角</button>' +
      '<button class="btn ghost" id="homeGoRank">家园排行</button>' +
    '</div>';
};

/* ---------- 网格渲染 ---------- */
Homestead.draftOf = function () {
  if (!Homestead.draft && Homestead.home) {
    const d = Homestead.home.draft || {};
    const size = Homestead.layerSize(d.size ? d : Homestead.home);
    Homestead.draft = {
      size: size,
      themeId: d.themeId || Homestead.home.themeId || 'bamboo',
      clearMode: d.clearMode || 'all',
      tiles: d.tiles ? JSON.parse(JSON.stringify(d.tiles)) : null,
      spawn: d.spawn || (size === 11 ? { x: 1, y: 9 } : { x: 1, y: 7 }),
      exit: d.exit || (size === 11 ? { x: 9, y: 1 } : { x: 7, y: 1 }),
      monsters: (d.monsters || []).map(function (m) { return Object.assign({}, m); }),
      traps: (d.traps || []).map(function (t) { return Object.assign({}, t); }),
      rewards: (d.rewards || []).map(function (r) { return Object.assign({}, r); })
    };
    if (!Homestead.draft.tiles) {
      Homestead.draft.tiles = [];
      for (let y = 0; y < size; y++) {
        const row = [];
        for (let x = 0; x < size; x++) row.push((x === 0 || y === 0 || x === size - 1 || y === size - 1) ? 1 : 0);
        Homestead.draft.tiles.push(row);
      }
    }
  }
  return Homestead.draft;
};
Homestead.baseAt = function (lay, x, y) {
  if (!lay || !lay.tiles || !lay.tiles[y]) return 1;
  return Number(lay.tiles[y][x]) || 0;
};
Homestead.objectAt = function (lay, x, y) {
  if (!lay) return null;
  if (lay.spawn && lay.spawn.x === x && lay.spawn.y === y) return { kind: 'start' };
  if (lay.exit && lay.exit.x === x && lay.exit.y === y) return { kind: 'exit' };
  let i = (lay.monsters || []).findIndex(function (m) { return m.x === x && m.y === y; });
  if (i >= 0) return { kind: 'monster', i: i, obj: lay.monsters[i] };
  i = (lay.traps || []).findIndex(function (t) { return t.x === x && t.y === y; });
  if (i >= 0) return { kind: 'trap', i: i, obj: lay.traps[i] };
  i = (lay.rewards || []).findIndex(function (r) { return r.x === x && r.y === y; });
  if (i >= 0) return { kind: 'chest', i: i, obj: lay.rewards[i] };
  return null;
};
Homestead.cellErrorMap = function () {
  const bad = {}, warn = {};
  for (const e of (Homestead.errors || [])) for (const c of (e.cells || [])) bad[c.x + ',' + c.y] = 1;
  for (const e of (Homestead.warnings || [])) for (const c of (e.cells || [])) warn[c.x + ',' + c.y] = 1;
  return { bad: bad, warn: warn };
};
Homestead.gridHTML = function (lay, mode) {
  const maps = Homestead.cellErrorMap();
  const sel = Homestead.selected;
  const n = Homestead.layerSize(lay);
  let out = '';
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const base = Homestead.baseAt(lay, x, y);
      const obj = Homestead.objectAt(lay, x, y);
      let cls = 'hs-tile t-' + ['floor', 'wall', 'hidden', 'grass'][base];
      let inner = '', badge = '';
      if (obj) {
        if (obj.kind === 'start') { cls += ' o-start'; inner = '⚑'; }
        else if (obj.kind === 'exit') { cls += ' o-exit'; inner = '⛩'; }
        else if (obj.kind === 'monster') {
          cls += ' o-mon' + ((obj.obj.tier || 0) ? ' elite' : '');
          inner = '✦'; badge = '<i class="bdg">' + (obj.obj.level || 1) + '</i>';
        } else if (obj.kind === 'trap') {
          cls += ' o-trap'; inner = (Homestead.TRAP_KINDS[obj.obj.kind] || Homestead.TRAP_KINDS.spike).glyph;
        } else if (obj.kind === 'chest') {
          cls += ' o-chest' + (obj.obj.kind === 'diamond' ? ' dia' : '');
          inner = '▣';
          badge = '<i class="bdg">' + (obj.obj.kind === 'diamond' ? obj.obj.amount + '钻' : Homestead.shortNum(obj.obj.amount)) + '</i>';
        }
        if (base === 3 && mode !== 'visit') cls += ' in-grass';
      }
      if (mode === 'visit') {
        if (base === 2) cls = 'hs-tile t-floor';
        if (base === 3) cls += ' v-grass';
      }
      if (mode !== 'visit' && maps.bad[x + ',' + y]) cls += ' bad';
      if (mode !== 'visit' && maps.warn[x + ',' + y]) cls += ' warn';
      if (mode !== 'visit' && sel && sel.x === x && sel.y === y) cls += ' sel';
      if (mode !== 'visit' && base === 1) inner = inner || '';
      out += '<div class="' + cls + '" data-x="' + x + '" data-y="' + y + '">' +
        (inner ? '<b class="gly">' + inner + '</b>' : '') + badge +
        (obj && base === 3 && mode !== 'visit' ? '<i class="hid">隐</i>' : '') + '</div>';
    }
  }
  return out;
};
Homestead.shortNum = function (n) {
  n = Number(n) || 0;
  /* p78：预算数字统一用「万」口径，避免 50.0k 这类不易读的写法 */
  return Math.abs(n) >= 10000 && typeof fmt === 'function' ? fmt(n) : String(n);
};

/* ---------- 编辑器 ---------- */
Homestead.localBudget = function (lay) {
  const caps = Homestead.caps || {};
  const n = Homestead.layerSize(lay);
  const bySize = Homestead.capsOf(n);
  const costs = caps.costs || { wall: 1, secret: 2, grass: 1, trap: 2, monster: 4, chest: 3 };
  let walls = 0, secrets = 0, grass = 0;
  for (let y = 1; y < n - 1; y++) for (let x = 1; x < n - 1; x++) {
    const b = Homestead.baseAt(lay, x, y);
    if (b === 1) walls++; else if (b === 2) secrets++; else if (b === 3) grass++;
  }
  const gold = (lay.rewards || []).filter(function (r) { return r.kind !== 'diamond'; }).reduce(function (a, r) { return a + (r.amount || 0); }, 0);
  const dia = (lay.rewards || []).filter(function (r) { return r.kind === 'diamond'; }).reduce(function (a, r) { return a + (r.amount || 0); }, 0);
  const used = walls * (costs.wall || 1) + secrets * (costs.secret || 2) + grass * (costs.grass || 1) +
    (lay.traps || []).length * (costs.trap || 2) + (lay.monsters || []).length * (costs.monster || 4) + (lay.rewards || []).length * (costs.chest || 3);
  return {
    size: n, used: used, points: bySize.points, walls: walls, maxWalls: bySize.maxWalls,
    secrets: secrets, maxSecrets: bySize.maxSecrets, grass: grass, maxGrass: bySize.maxGrass,
    monsters: (lay.monsters || []).length, maxMonsters: bySize.maxMonsters,
    traps: (lay.traps || []).length, maxTraps: bySize.maxTraps,
    chests: (lay.rewards || []).length, maxChests: bySize.maxChests,
    gold: gold, diamond: dia
  };
};
Homestead.paletteHTML = function () {
  const lay = Homestead.draftOf();
  const b = Homestead.localBudget(lay);
  const counts = {
    floor: '不限', wall: b.walls + '/' + b.maxWalls, secret: b.secrets + '/' + b.maxSecrets,
    grass: b.grass + '/' + b.maxGrass, trap: b.traps + '/' + b.maxTraps, monster: b.monsters + '/' + b.maxMonsters,
    chest: b.chests + '/' + b.maxChests, start: '1', exit: '1'
  };
  const over = {
    wall: b.walls > b.maxWalls, secret: b.secrets > b.maxSecrets, grass: b.grass > b.maxGrass,
    trap: b.traps > b.maxTraps, monster: b.monsters > b.maxMonsters, chest: b.chests > b.maxChests
  };
  return Homestead.TILES.map(function (t) {
    const on = Homestead.tool === t.kind ? ' on' : '';
    return '<button class="hs-tool' + on + '" data-tool="' + t.kind + '" title="' + t.tip + '">' +
      '<span class="ico t-' + t.cls + '">' + t.glyph + '</span>' +
      '<span class="tinfo"><span class="tl">' + t.name + '</span><span class="ct' + (over[t.kind] ? ' bad' : '') + '">' + counts[t.kind] + '</span></span>' +
      '</button>';
  }).join('');
};
Homestead.editHTML = function () {
  const h = Homestead.home;
  if (!h) return '<div class="hs-empty">正在读取家园…</div>';
  const lay = Homestead.draftOf();
  const b = Homestead.localBudget(lay);
  const locked = !Homestead.canPublish();
  const gate = '<div class="hs-gatebar ' + (locked ? 'bad' : 'ok') + '">' +
    (locked ? '布置需要 Lv.' + Homestead.publishNeed() + '（当前 Lv.' + Homestead.level() + '）· 通过联机击杀 / 每日任务 / 竞技场升级后再来布置'
      : '已解锁布置 · 发布需 Lv.' + Homestead.publishNeed() + ' · 发布后布局锁定，访客按快照挑战') +
    '</div>';
  const errs = (Homestead.errors || []).slice(0, 6).map(function (e) {
    return '<span>' + MP.escName(e.msg || e.code) + '</span>';
  }).join('');
  const warns = (Homestead.warnings || []).slice(0, 3).map(function (e) {
    return '<span class="warn">' + MP.escName(e.msg || e.code) + '</span>';
  }).join('');
  const saveText = Homestead.saveState === 'saving' ? '保存中…' : Homestead.saveState === 'fail' ? '保存失败' : '已保存';
  const toolName = (Homestead.TILES.find(function (t) { return t.kind === Homestead.tool; }) || {}).name || '';
  const trapOpts = Object.keys(Homestead.TRAP_KINDS).map(function (k) {
    return '<button class="hs-chip' + (Homestead.trapKind === k ? ' on' : '') + '" data-trap="' + k + '">' + Homestead.TRAP_KINDS[k].name + '</button>';
  }).join('');
  const chestOpts = '<button class="hs-chip' + (Homestead.chestKind === 'gold' ? ' on' : '') + '" data-chest="gold">金币</button>' +
    '<button class="hs-chip' + (Homestead.chestKind === 'diamond' ? ' on' : '') + '" data-chest="diamond">钻石</button>';
  const size = Homestead.layerSize(lay);
  const sizeBtn = function (n) {
    const on = size === n ? ' on' : '';
    const locked = n === 11 && !Homestead.sizeUnlocked();
    return '<button class="hs-sizebtn' + on + (locked ? ' locked' : '') + '" data-size="' + n + '"' +
      (locked ? ' title="11×11 需要 Lv.' + Homestead.sizeNeed() + '"' : '') + '>' + n + '×' + n +
      (locked ? '<i>Lv.' + Homestead.sizeNeed() + '</i>' : '') + '</button>';
  };
  const quickOn = !!Homestead.quickPref && Homestead.quickUnlocked();
  return '<div class="hs-edit">' +
      '<div class="hs-edit-hd"><span class="hs-save ' + Homestead.saveState + '">' + saveText + '</span>' +
        '<span class="hs-size"><em>尺寸</em>' + sizeBtn(9) + sizeBtn(11) + '</span>' +
        '<span class="hs-budgetchip">点数 <b class="' + (b.used > b.points ? 'bad' : '') + '">' + b.used + '</b> / ' + b.points + '</span></div>' +
      '<div class="hs-battlemode"><em>守卫战</em>' +
        '<button class="hs-chip' + (!quickOn ? ' on' : '') + '" data-battle="full">完整回合制</button>' +
        '<button class="hs-chip' + (quickOn ? ' on' : '') + (Homestead.quickUnlocked() ? '' : ' locked') + '" data-battle="quick"' +
          (Homestead.quickUnlocked() ? '' : ' title="快速结算仅 Lv.' + Homestead.quickLevel() + ' 及以下可用"') + '>快速结算 · 3 回合' +
          (Homestead.quickUnlocked() ? '' : '<i>Lv.' + Homestead.quickLevel() + '</i>') + '</button>' +
      '</div>' +
      gate +
      '<div class="hs-zoomwrap">' +
        '<div class="hs-zoombox" id="homeZoomBox">' +
          '<div class="hs-grid9 hs-grid' + size + (locked ? ' locked' : '') + '" id="homeGrid">' + Homestead.gridHTML(lay, 'edit') + '</div>' +
        '</div>' +
        '<div class="hs-zoomctl">' +
          '<button class="hs-zbtn" data-zoom="out" aria-label="缩小">−</button>' +
          '<button class="hs-zbtn val" id="homeZoomVal" data-zoom="reset" title="点击复位">100%</button>' +
          '<button class="hs-zbtn" data-zoom="in" aria-label="放大">+</button>' +
          '<span class="hs-zoomtip">双指缩放 / 平移 · 单指继续布置</span>' +
        '</div>' +
      '</div>' +
      '<div class="hs-status">已选 <b>' + toolName + '</b> · 拖动可连续放置，点击已放置格可拆除' +
        (Homestead.tool === 'secret' ? ' · 访客看不到它' : '') + '</div>' +
      '<div class="hs-palette">' + Homestead.paletteHTML() + '</div>' +
      '<div class="hs-toolcfg">' +
        (Homestead.tool === 'trap' ? trapOpts : '') +
        (Homestead.tool === 'chest' ? chestOpts +
          '<input id="homeChestAmt" type="number" min="1" max="' + (Homestead.chestKind === 'diamond' ? 20 : 5000) + '" value="' + Homestead.chestAmount + '">' : '') +
        (Homestead.tool === 'start' || Homestead.tool === 'exit' ? '<span class="tip">点击任意地面格移动' + toolName + '</span>' : '') +
      '</div>' +
      '<div class="hs-budget6">' +
        Homestead.bdItem('点数', b.used, b.points) + Homestead.bdItem('怪物', b.monsters, b.maxMonsters) +
        Homestead.bdItem('机关', b.traps, b.maxTraps) + Homestead.bdItem('宝箱', b.chests, b.maxChests) +
        Homestead.bdItem('金币池', b.gold, (Homestead.caps && Homestead.caps.poolGoldMax) || 50000) +
        Homestead.bdItem('钻石池', b.diamond, (Homestead.caps && Homestead.caps.poolDiamondMax) || 200) +
      '</div>' +
      (errs ? '<div class="hs-errors">' + errs + '</div>' : '') +
      (warns ? '<div class="hs-errors warn">' + warns + '</div>' : '') +
    '</div>';
};
Homestead.bdItem = function (label, v, max) {
  const bad = Number(v) > Number(max);
  return '<span class="bd' + (bad ? ' bad' : '') + '">' + label + ' <b>' + Homestead.shortNum(v) + ' / ' + Homestead.shortNum(max) + '</b></span>';
};

/* ---------- 模板 ---------- */
Homestead.miniHTML = function (t) {
  if (!t || !t.tiles) return '';
  const n = Homestead.layerSize(t.size ? t : { size: (t.tiles && t.tiles.length) || 9 });
  const marks = {};
  for (const m of (t.monsters || [])) marks[m.x + ',' + m.y] = '✦';
  for (const tr of (t.traps || [])) marks[tr.x + ',' + tr.y] = '▲';
  for (const r of (t.rewards || [])) marks[r.x + ',' + r.y] = '▣';
  let out = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const b = Number(t.tiles[y] && t.tiles[y][x]) || 0;
    let inner = marks[x + ',' + y] || '';
    if (t.spawn && t.spawn.x === x && t.spawn.y === y) inner = '⚑';
    if (t.exit && t.exit.x === x && t.exit.y === y) inner = '⛩';
    out += '<i class="m' + b + '">' + inner + '</i>';
  }
  return out;
};
Homestead.templateHTML = function () {
  const rows = Homestead.templates.length ? Homestead.templates : ((Homestead.caps && Homestead.caps.templates) || []);
  const cards = rows.map(function (t) {
    const locked = !!t.locked;
    const size = Homestead.layerSize(t);
    return '<div class="hs-tpl' + (locked ? ' locked' : '') + '">' +
      '<div class="thumb' + (size === 11 ? ' m11' : '') + '">' + Homestead.miniHTML(t) + '</div>' +
      '<div class="info"><h5>' + t.name + '</h5><div class="ds">' + t.desc + '</div>' +
        '<div class="meta">' +
          '<span class="tag">' + size + '×' + size + '</span><span class="tag">机关 ' + (t.traps || []).length + '</span>' +
          '<span class="tag warn">' + (t.lockReason || ('需 Lv.' + t.recommendedLevel)) + '</span>' +
        '</div>' +
        '<div class="acts"><button class="btn ' + (locked ? 'ghost' : 'gold') + ' sm" data-apply="' + t.id + '"' + (locked ? ' disabled' : '') + '>' +
          (locked ? (t.lockReason || ('需 Lv.' + t.recommendedLevel)) : '套 用') + '</button></div>' +
      '</div></div>';
  }).join('') || '<div class="hs-empty">模板读取中…</div>';
  return '<div class="hs-tp page"><div class="hs-note">套用会覆盖当前草稿（可撤销），怪物与奖励按你的等级重算；超预算时自动裁剪 草丛 → 机关 → 可选怪 → 宝箱，不删起终点。</div>' +
    '<div class="hs-tpllist">' + cards + '</div>' +
    '<div class="hs-sect"><div class="hs-sect-title">布置小贴士</div><div class="hs-tips">' +
      '<div><b>地形</b><span>草丛会藏住物件，隐形墙只有撞上才暴露</span></div>' +
      '<div><b>机关</b><span>地刺扣血、毒雾持续、传送回起点、警报强化守卫</span></div>' +
      '<div><b>预算</b><span>超限先裁草丛，再裁机关与可选怪，起终点不动</span></div>' +
    '</div></div></div>';
};

/* ---------- 访客 / 奖励 ---------- */
Homestead.visitHTML = function () {
  const rows = Homestead.visits.length
    ? Homestead.visits.map(function (v) {
      const ok = v.result === 'cleared';
      const cls = ok ? 'ok' : (v.result === 'left' ? 'mid' : 'bad');
      const res = ok ? '通关' : v.result === 'left' ? '中途离开' : v.result === 'expired' ? '超时' : '进行中';
      return '<div class="hs-vrow"><span class="av">' + MP.escName((v.visitorName || '旅')[0]) + '</span>' +
        '<span class="nm">' + MP.escName(v.visitorName || '旅人') + '<em>' + Homestead.time(v.at) + ' · 触发陷阱 ' + (v.triggered || 0) + ' 次</em></span>' +
        '<span class="res ' + cls + '">' + res + ' · ' + (v.killed || 0) + '/' + (v.total || 0) + '</span>' +
        '<span class="rw">' + (v.reward && v.reward.gold ? '金币 +' + fmt(v.reward.gold) : '') +
          (v.reward && v.reward.diamond ? '钻石 +' + v.reward.diamond : '') +
          (!(v.reward && (v.reward.gold || v.reward.diamond)) ? '—' : '') + '</span></div>';
    }).join('')
    : '<div class="hs-empty">还没有访客。发布家园后，其他玩家通关会出现在这里。</div>';
  const canVisit = Homestead.canVisit();
  const list = Homestead.list.length
    ? Homestead.list.map(function (x) {
      return '<div class="hs-lrow"><div class="hl-name">' + MP.escName(x.name) + '<em>园主 ' + MP.escName(x.ownerName) + ' · Lv.' + x.level + ' · ' + Homestead.themeName(x.themeId) + '</em></div>' +
        '<div class="hl-meta">怪物 ' + x.monsters + ' · 宝箱 ' + x.rewards + ' · 待领金币 ' + fmt(x.gold) + ' · 钻石 ' + x.diamond + '</div>' +
        '<button class="btn gold small" data-enter="' + x.pid + '"' + (canVisit ? '' : ' disabled') + '>' +
          (canVisit ? '进 入' : '需 Lv.' + Homestead.visitNeed()) + '</button></div>';
    }).join('')
    : '<div class="hs-empty">暂时没有已发布的家园，先去发布一个吧。</div>';
  return '<div class="hs-visitwrap">' +
      '<div class="hs-sect"><div class="hs-sect-title">我的访客记录</div><div class="hs-vlist">' + rows + '</div></div>' +
      '<div class="hs-sect"><div class="hs-sect-title">家园广场 <em class="hs-need">进入需 Lv.' + Homestead.visitNeed() + '（当前 Lv.' + Homestead.level() + '）</em><button class="btn ghost small" id="homeReload">刷 新</button></div>' +
        '<div class="hs-lList">' + list + '</div></div>' +
    '</div>';
};
Homestead.rewardHTML = function () {
  const h = Homestead.home;
  if (!h) return '<div class="hs-empty">正在读取家园…</div>';
  const esc = h.escrow || {};
  const st = h.stats || {};
  const lay = Homestead.draftOf() || {};
  const rows = (lay.rewards || []).map(function (r, i) {
    return '<div class="hs-rrow"><span>宝箱 ' + (i + 1) + '</span><span class="rc">' +
      (r.kind === 'diamond' ? '钻石 ' + r.amount : '金币 ' + fmt(r.amount)) + '</span>' +
      '<span class="rp">位置 ' + (r.x + 1) + ',' + (r.y + 1) + '</span></div>';
  }).join('') || '<div class="hs-empty">还没有放置通关宝箱。</div>';
  return '<div class="hs-rewardwrap">' +
      '<div class="hs-escrow">' +
        '<div class="he"><span>本次托管</span><b>金币 ' + fmt(esc.gold || 0) + '</b><b>钻石 ' + (esc.diamond || 0) + '</b></div>' +
        '<div class="he"><span>剩余可领</span><b class="gold-text">金币 ' + fmt(esc.remainingGold || 0) + '</b><b class="gold-text">钻石 ' + (esc.remainingDiamond || 0) + '</b></div>' +
        '<div class="he"><span>累计领取</span><b>' + (st.claimsTotal || 0) + ' 次</b><b>通关 ' + (st.clearsTotal || 0) + ' 次</b></div>' +
        '<div class="he"><span>发布版本</span><b>v' + (h.version || 0) + '</b></div>' +
      '</div>' +
      '<div class="hs-sect"><div class="hs-sect-title">奖励箱明细</div><div class="hs-rlist">' + rows + '</div></div>' +
      '<div class="hs-note">下架会把「剩余可领」原路退回园主钱包，已经发出去的奖励不回收。</div>' +
    '</div>';
};
/* ---------- p88：留言 / 点赞 / 排行 ---------- */
Homestead.commentRowsHTML = function (rows, allowDelete) {
  if (!rows || !rows.length) return '<div class="hs-empty">还没有留言。访客通关后每天可以点赞一次、留一条 40 字以内的留言。</div>';
  return rows.map(function (c) {
    const del = allowDelete && c.canDelete
      ? '<button class="hs-cdel" data-comment-del="' + c.id + '" title="删除这条留言">删 除</button>' : '';
    return '<div class="hs-crow"><span class="cn">' + MP.escName(c.name || '旅人') + '</span>' +
      '<span class="ct">' + (c.text || '') + '</span>' +
      '<span class="ca">' + Homestead.time(c.at) + '</span>' + del + '</div>';
  }).join('');
};
Homestead.socialHTML = function () {
  const soc = Homestead.social || {};
  const max = Number(Homestead.caps && Homestead.caps.commentMax) || 40;
  const canComment = !!soc.canComment;
  return '<div class="hs-socwrap">' +
      '<div class="hs-socstat">' +
        '<div class="it"><span>获得点赞</span><b>' + (soc.likes || 0) + '</b></div>' +
        '<div class="it"><span>访客留言</span><b>' + (soc.commentCount || soc.rows.length || 0) + '</b></div>' +
        '<div class="it"><span>规则</span><b class="rule">每访客每日 1 赞 / 1 留言</b></div>' +
      '</div>' +
      (canComment
        ? '<div class="hs-socform"><input id="homeSocText" maxlength="' + max + '" placeholder="给园主留句话（' + max + ' 字以内）">' +
          '<button class="btn gold sm" id="homeSocSend">留 言</button></div>' : '') +
      '<div class="hs-sect"><div class="hs-sect-title">留言列表 <em>园主可删除</em>' +
        '<button class="btn ghost sm" id="homeSocReload">刷 新</button></div>' +
        '<div class="hs-clist">' + Homestead.commentRowsHTML(soc.rows || [], true) + '</div></div>' +
      '<div class="hs-note">点赞与留言都经过服务端校验：每访客每家园每天 1 次，单账号每日最多点赞 ' +
        ((Homestead.caps && Homestead.caps.likeDayMax) || 10) + ' 次；留言会过滤敏感词并转义 HTML。</div>' +
    '</div>';
};
Homestead.fmtMs = function (ms) {
  const v = Math.max(0, Math.round(Number(ms) || 0));
  const s = v / 1000;
  if (s < 60) return s.toFixed(1) + 's';
  const m = Math.floor(s / 60);
  return m + '分' + Math.round(s % 60) + '秒';
};
Homestead.rankHTML = function () {
  const r = Homestead.rank || { board: 'speed', rows: [] };
  const chip = function (id, label) {
    return '<button class="hs-chip' + (r.board === id ? ' on' : '') + '" data-rank="' + id + '">' + label + '</button>';
  };
  const rows = (r.rows || []).map(function (x) {
    const val = r.board === 'likes'
      ? '<b class="rk-v">' + (x.likes || 0) + ' 赞</b>'
      : '<b class="rk-v">' + Homestead.fmtMs(x.bestMs) + '</b>';
    return '<div class="hs-rkrow"><span class="rk-no' + (x.rank <= 3 ? ' top' : '') + '">' + x.rank + '</span>' +
      '<span class="rk-nm">' + MP.escName(x.name || '家园') + '<em>园主 ' + MP.escName(x.ownerName || '旅人') +
        ' · Lv.' + (x.level || 1) + ' · ' + Homestead.themeName(x.themeId) + ' · ' + (x.size === 11 ? '11×11' : '9×9') + '</em></span>' +
      '<span class="rk-meta">通关 ' + (x.clears || 0) + ' 次 · 赞 ' + (x.likes || 0) + ' · 留言 ' + (x.comments || 0) + '</span>' +
      val + '</div>';
  }).join('') || '<div class="hs-empty">' + (r.loading ? '榜单读取中…' : (r.board === 'likes' ? '还没有家园获得点赞。' : '还没有家园产生通关记录。')) + '</div>';
  return '<div class="hs-rankwrap">' +
      '<div class="hs-rankhd"><div class="hs-sect-title">家园排行 <em>前 20</em></div>' +
        '<div class="hs-rankchips">' + chip('speed', '通关用时') + chip('likes', '被点赞数') +
          '<button class="btn ghost sm" id="homeRankReload">刷 新</button></div></div>' +
      '<div class="hs-rklist">' + rows + '</div>' +
      '<div class="hs-note">用时榜取每个家园的最快一次访客通关（园主预演不计），点赞榜按累计被赞数排序；两榜都只统计已发布的家园。</div>' +
    '</div>';
};
Homestead.selectRank = function (board) {
  Homestead.rank.board = board === 'likes' ? 'likes' : 'speed';
  Homestead.rank.loading = true;
  Net.send({ t: 'homeRank', board: Homestead.rank.board });
  Homestead.refresh();
};
Homestead.footHTML = function () {
  const h = Homestead.home;
  if (!h) return '<span class="hs-foot-tip">连接中…</span>';
  if (Homestead.tab === 'edit') {
    const locked = !Homestead.canPublish();
    const noUndo = !(Homestead.undoStack && Homestead.undoStack.length);
    const noRedo = !(Homestead.redoStack && Homestead.redoStack.length);
    return '<div class="hs-foot-btns">' +
      '<button class="btn icon ghost" id="homeUndo" title="撤销"' + (noUndo ? ' disabled' : '') + ' aria-label="撤销">↶</button>' +
      '<button class="btn icon ghost" id="homeRedo" title="重做"' + (noRedo ? ' disabled' : '') + ' aria-label="重做">↷</button>' +
      '<button class="btn ghost" id="homePlay">试 玩</button>' +
      '<button class="btn gold" id="homePublish"' + (locked ? ' disabled title="需要 Lv.' + Homestead.publishNeed() + '"' : '') + '>' +
        (locked ? '发 布 · 需 Lv.' + Homestead.publishNeed() : '发 布') + '</button>' +
      '</div>';
  }
  if (Homestead.tab === 'reward') {
    return '<div class="hs-foot-btns">' +
      '<button class="btn ghost" id="homeUnpublish"' + (h.status === 'published' ? '' : ' disabled') + '>下 架 退 回</button>' +
      '</div>';
  }
  return '<span class="hs-foot-tip">通关宝箱需击败全部守卫后开启 · 每日领取有上限 · 园主预演不发奖</span>';
};
Homestead.time = function (at) {
  if (!at) return '—';
  const d = new Date(at);
  const p = function (n) { return String(n).padStart(2, '0'); };
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
};

/* ---------- 交互绑定 ---------- */
Homestead.bind = function () {
  const mask = document.querySelector('.hs-mask');
  if (!mask) return;
  mask.querySelectorAll('.hs-tool').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      Homestead.tool = b.dataset.tool;
      Homestead.selected = null;
      Homestead.refresh();
    };
  });
  mask.querySelectorAll('[data-trap]').forEach(function (b) {
    b.onclick = function () { Audio2.click(); Homestead.trapKind = b.dataset.trap; Homestead.refresh(); };
  });
  mask.querySelectorAll('[data-chest]').forEach(function (b) {
    b.onclick = function () {
      Audio2.click(); Homestead.chestKind = b.dataset.chest;
      Homestead.chestAmount = Homestead.chestKind === 'diamond' ? 5 : 300;
      Homestead.refresh();
    };
  });
  mask.querySelectorAll('[data-size]').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      Homestead.resizeDraft(Number(b.dataset.size));
    };
  });
  /* p88：编辑器缩放按钮（双指手势之外的桌面/辅助入口） */
  mask.querySelectorAll('[data-zoom]').forEach(function (b) {
    b.onclick = function (e) {
      e.stopPropagation();
      Audio2.click();
      Homestead.zoomStep(b.dataset.zoom);
    };
  });
  mask.querySelectorAll('[data-battle]').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      const wantQuick = b.dataset.battle === 'quick';
      if (wantQuick && !Homestead.quickUnlocked()) {
        toast('快速结算仅 Lv.' + Homestead.quickLevel() + ' 及以下可用，当前 Lv.' + Homestead.level(), '#ffb08a');
        return;
      }
      Homestead.setQuick(wantQuick);
      Homestead.refresh();
      toast(wantQuick ? '守卫战改为 3 回合快速结算' : '守卫战改为完整回合制', '#ffe0a0');
    };
  });
  const ca = mask.querySelector('#homeChestAmt');
  if (ca) ca.onchange = function () { Homestead.chestAmount = Math.max(1, Math.round(Number(ca.value) || 1)); };
  const grid = mask.querySelector('#homeGrid');
  if (grid) Homestead.bindGrid(grid);
  const goEdit = mask.querySelector('#homeGoEdit');
  if (goEdit) goEdit.onclick = function () {
    Audio2.click();
    if (!Homestead.canPublish()) { toast(Homestead.lockTip(), '#ffb08a'); return; }
    Homestead.tab = 'edit'; Homestead.refresh();
  };
  const browse = mask.querySelector('#homeBrowse');
  if (browse) browse.onclick = function () {
    Audio2.click(); Homestead.tab = 'visit'; Homestead.refresh();
    Net.send({ t: 'homeVisits' }); Net.send({ t: 'homeList' });
  };
  mask.querySelectorAll('[data-tpl]').forEach(function (c) {
    c.onclick = function () { Audio2.click(); Homestead.tab = 'template'; Homestead.refresh(); };
  });
  const reload = mask.querySelector('#homeReload');
  if (reload) reload.onclick = function () { Audio2.click(); Net.send({ t: 'homeList' }); Net.send({ t: 'homeVisits' }); };
  /* p88：留言 / 排行入口与操作 */
  const goSocial = mask.querySelector('#homeGoSocial');
  if (goSocial) goSocial.onclick = function () {
    Audio2.click(); Homestead.tab = 'social'; Homestead.resetZoom();
    Net.send({ t: 'homeComments' }); Homestead.refresh();
  };
  const goRank = mask.querySelector('#homeGoRank');
  if (goRank) goRank.onclick = function () {
    Audio2.click(); Homestead.tab = 'rank'; Homestead.resetZoom();
    Homestead.rank.loading = true; Net.send({ t: 'homeRank', board: Homestead.rank.board });
    Homestead.refresh();
  };
  mask.querySelectorAll('[data-rank]').forEach(function (b) {
    b.onclick = function () { Audio2.click(); Homestead.selectRank(b.dataset.rank); };
  });
  const rankReload = mask.querySelector('#homeRankReload');
  if (rankReload) rankReload.onclick = function () { Audio2.click(); Homestead.selectRank(Homestead.rank.board); };
  const socReload = mask.querySelector('#homeSocReload');
  if (socReload) socReload.onclick = function () { Audio2.click(); Net.send({ t: 'homeComments' }); };
  const socSend = mask.querySelector('#homeSocSend');
  const socText = mask.querySelector('#homeSocText');
  const sendComment = function () {
    const el0 = mask.querySelector('#homeSocText');
    const text = el0 ? el0.value : (socText ? socText.value : '');
    Homestead.sendComment(text);
  };
  if (socSend) socSend.onclick = function () { Audio2.click(); sendComment(); };
  if (socText) socText.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); sendComment(); } };
  mask.querySelectorAll('[data-comment-del]').forEach(function (b) {
    b.onclick = function () { Audio2.click(); Homestead.deleteComment(b.dataset.commentDel); };
  });
  mask.querySelectorAll('[data-enter]').forEach(function (b) {
    b.onclick = function () { Audio2.click(); Homestead.enterHome(b.dataset.enter); };
  });
  mask.querySelectorAll('[data-apply]').forEach(function (b) {
    b.onclick = function () { Audio2.click(); Homestead.confirmTemplate(b.dataset.apply); };
  });
  const undo = mask.querySelector('#homeUndo');
  if (undo) undo.onclick = function () { Audio2.click(); Homestead.undo(); };
  const redo = mask.querySelector('#homeRedo');
  if (redo) redo.onclick = function () { Audio2.click(); Homestead.redo(); };
  const play = mask.querySelector('#homePlay');
  if (play) play.onclick = function () { Audio2.click(); Homestead.playtest(); };
  const pub = mask.querySelector('#homePublish');
  if (pub) pub.onclick = function () { Homestead.publish(); };
  const unpub = mask.querySelector('#homeUnpublish');
  if (unpub) unpub.onclick = function () { Homestead.unpublish(); };
};
Homestead.ghostFor = function (kind) {
  const t = Homestead.TILES.find(function (x) { return x.kind === kind; });
  return t ? { glyph: t.glyph, cls: t.cls, name: t.name } : { glyph: '⌫', cls: 'erase', name: '拆除' };
};
Homestead.showGhost = function (cell) {
  if (!cell) { Homestead.hideGhost(); return; }
  let g = document.querySelector('.hs-ghost');
  if (!g) {
    g = el('div', 'hs-ghost');
    document.getElementById('ui').appendChild(g);
  }
  const r = cell.getBoundingClientRect();
  const sr = document.getElementById('stage').getBoundingClientRect();
  const scale = sr.width / 1080 || 1;
  const t = Homestead.ghostFor(Homestead.tool);
  g.style.left = ((r.left - sr.left) / scale) + 'px';
  g.style.top = ((r.top - sr.top) / scale) + 'px';
  g.style.width = (r.width / scale) + 'px';
  g.style.height = (r.height / scale) + 'px';
  g.innerHTML = '<span class="gh-gly">' + t.glyph + '</span><span class="gh-nm">' + t.name + '</span>';
  g.className = 'hs-ghost on gh-' + t.cls;
};
Homestead.hideGhost = function () {
  const g = document.querySelector('.hs-ghost');
  if (g) g.classList.remove('on');
};
Homestead.bindGrid = function (grid) {
  const zs = Homestead.zoom;
  const cellFrom = function (e) {
    const t = document.elementFromPoint(e.clientX, e.clientY);
    const c = t && t.closest ? t.closest('.hs-tile') : null;
    return (c && grid.contains(c)) ? c : null;
  };
  const wrap = function () { return document.getElementById('homeZoomBox'); };
  /* p103：入参是视口坐标点（双指中点），不是指针事件；统一换算成缩放盒内坐标 */
  const local = function (p) {
    const box = wrap();
    const r = box ? box.getBoundingClientRect() : { left: 0, top: 0 };
    return { x: p.x - r.left, y: p.y - r.top };
  };
  const dist = function (a, b) { return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
  const mid = function (a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
  /* p88：一次拖拽只压一次撤销栈，双指手势不落笔也就不压栈；
     标记挂在 Homestead.zoom 上，网格重绘后仍然有效 */
  const applyCell = function (c) {
    if (!c) return;
    if (!zs.strokePainted) { Homestead.pushUndo(); zs.strokePainted = true; }
    Homestead.applyTool(parseInt(c.dataset.x, 10), parseInt(c.dataset.y, 10), true);
  };
  const pointerCount = function () { return Object.keys(zs.pointers).length; };
  grid.addEventListener('pointerdown', function (e) {
    if (!Homestead.canPublish()) { toast(Homestead.lockTip(), '#ffb08a'); return; }
    if (e.pointerType === 'mouse' && e.button != null && e.button !== 0) return;
    e.preventDefault();
    zs.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    try { grid.setPointerCapture(e.pointerId); } catch (err) {}
    if (pointerCount() >= 2) {
      /* 第二根手指落下：取消单指待落笔与拖拽，进入双指缩放/平移 */
      if (zs.pending) { clearTimeout(zs.pending); zs.pending = 0; }
      Homestead.dragging = false;
      zs.strokePainted = false;
      Homestead.selected = null;
      Homestead.hideGhost();
      const ids = Object.keys(zs.pointers);
      const a = zs.pointers[ids[0]], b = zs.pointers[ids[1]];
      if (!a || !b) return;
      const d0 = dist(a, b);
      if (!(d0 > 0)) { zs.pinch = null; return; }
      const m = local(mid(a, b));
      /* p102：进入手势前先把历史状态收敛成有限值 */
      zs.z = Homestead.clampZoom(zs.z);
      zs.tx = Homestead.zoomNum(zs.tx, 0);
      zs.ty = Homestead.zoomNum(zs.ty, 0);
      zs.pinch = { d0: d0, z0: zs.z, tx0: zs.tx, ty0: zs.ty, mx0: Homestead.zoomNum(m.x, 0), my0: Homestead.zoomNum(m.y, 0) };
      return;
    }
    Homestead.dragging = true;
    Homestead.selected = null;
    zs.strokePainted = false;
    const c0 = cellFrom(e);
    Homestead.showGhost(c0);
    const startPaint = function () {
      zs.pending = 0;
      if (!Homestead.dragging || pointerCount() > 1) return;
      applyCell(cellFrom(e) || c0);
    };
    /* 触摸延迟 80ms 落笔：双指缩放不会误画一格；移动端拖动仍几乎即时 */
    if (e.pointerType === 'touch') zs.pending = setTimeout(startPaint, 80);
    else startPaint();
  });
  grid.addEventListener('pointermove', function (e) {
    if (zs.pointers[e.pointerId]) zs.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    if (zs.pinch && pointerCount() >= 2) {
      e.preventDefault();
      const ids = Object.keys(zs.pointers);
      const a = zs.pointers[ids[0]], b = zs.pointers[ids[1]];
      if (!a || !b) { zs.pinch = null; return; }
      const d = dist(a, b);
      if (!(d > 0) || !(zs.pinch.d0 > 0)) { zs.pinch = null; return; }
      const m = local(mid(a, b));
      if (!Number.isFinite(m.x) || !Number.isFinite(m.y)) return;
      const z1 = Homestead.clampZoom(zs.pinch.z0 * (d / zs.pinch.d0));
      /* 以捏合中心为锚点：中心下的内容保持不动，同时支持双指平移 */
      const px = (zs.pinch.mx0 - zs.pinch.tx0) / (zs.pinch.z0 || 1);
      const py = (zs.pinch.my0 - zs.pinch.ty0) / (zs.pinch.z0 || 1);
      const tx = m.x - px * z1, ty = m.y - py * z1;
      if (!Number.isFinite(z1) || !Number.isFinite(tx) || !Number.isFinite(ty)) {
        /* p102：任一数值异常就终止本次手势并复位，绝不把 NaN 写进面板 */
        zs.pinch = null;
        zs.z = Homestead.clampZoom(zs.z);
        zs.tx = Homestead.zoomNum(zs.tx, 0);
        zs.ty = Homestead.zoomNum(zs.ty, 0);
        Homestead.applyZoom();
        return;
      }
      zs.z = z1;
      zs.tx = tx;
      zs.ty = ty;
      Homestead.applyZoom();
      return;
    }
    const cell = cellFrom(e);
    if (cell) Homestead.showGhost(cell); else Homestead.hideGhost();
    if (!Homestead.dragging) return;
    e.preventDefault();
    if (zs.pending) { clearTimeout(zs.pending); zs.pending = 0; }
    applyCell(cell);
  });
  const finish = function (e, paint) {
    if (zs.pointers[e.pointerId]) delete zs.pointers[e.pointerId];
    if (zs.pinch) {
      if (pointerCount() < 2) zs.pinch = null;
      Homestead.dragging = false;
      Homestead.hideGhost();
      return;
    }
    if (!Homestead.dragging) return;
    if (zs.pending) {
      clearTimeout(zs.pending); zs.pending = 0;
      if (paint) applyCell(cellFrom(e));
    }
    Homestead.dragging = false;
    Homestead.hideGhost();
    if (zs.strokePainted) { zs.strokePainted = false; Homestead.touch(); }
  };
  grid.addEventListener('pointerup', function (e) { finish(e, true); });
  grid.addEventListener('pointercancel', function (e) { finish(e, false); });
  grid.addEventListener('pointerleave', function (e) {
    Homestead.hideGhost();
    if (Homestead.dragging) finish(e, false);
  });
};
/* ---------- p88：编辑器缩放（0.8–2.0，双指或按钮） ---------- */
Homestead.ZOOM_MIN = 0.8;
Homestead.ZOOM_MAX = 2.0;
/* p102：双指缩放/平移的数值保护：任何非有限值都回落到安全默认，避免 tx/ty 变 NaN */
Homestead.zoomNum = function (v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
Homestead.clampZoom = function (v) {
  const n = Math.max(Homestead.ZOOM_MIN, Math.min(Homestead.ZOOM_MAX, Homestead.zoomNum(v, 1) || 1));
  return Math.round(n * 100) / 100;
};
Homestead.resetZoom = function () {
  const zs = Homestead.zoom;
  if (zs.pending) { clearTimeout(zs.pending); zs.pending = 0; }
  zs.z = 1; zs.tx = 0; zs.ty = 0; zs.pinch = null; zs.pointers = {}; zs.strokePainted = false;
  const grid = document.getElementById('homeGrid');
  if (grid) grid.style.transform = 'none';
  const val = document.getElementById('homeZoomVal');
  if (val) val.textContent = '100%';
};
Homestead.applyZoom = function () {
  const zs = Homestead.zoom;
  const grid = document.getElementById('homeGrid');
  if (!grid) return;
  /* p102：先修正历史遗留的 NaN / 越界状态，再写 transform */
  zs.z = Homestead.clampZoom(zs.z);
  zs.tx = Homestead.zoomNum(zs.tx, 0);
  zs.ty = Homestead.zoomNum(zs.ty, 0);
  const box = document.getElementById('homeZoomBox');
  if (box) {
    const bw = Math.max(0, Homestead.zoomNum(box.clientWidth, 0));
    const bh = Math.max(0, Homestead.zoomNum(box.clientHeight, 0));
    const gw = Math.max(0, Homestead.zoomNum(grid.offsetWidth, 0));
    const gh = Math.max(0, Homestead.zoomNum(grid.offsetHeight, 0));
    const maxX = Math.max(0, gw * zs.z - bw), maxY = Math.max(0, gh * zs.z - bh);
    zs.tx = Math.max(-maxX, Math.min(0, zs.tx));
    zs.ty = Math.max(-maxY, Math.min(0, zs.ty));
  }
  grid.style.transformOrigin = '0 0';
  grid.style.transform = 'translate(' + zs.tx.toFixed(1) + 'px,' + zs.ty.toFixed(1) + 'px) scale(' + zs.z + ')';
  const val = document.getElementById('homeZoomVal');
  if (val) val.textContent = Math.round(zs.z * 100) + '%';
};
Homestead.zoomStep = function (dir) {
  const zs = Homestead.zoom;
  const box = document.getElementById('homeZoomBox');
  if (!box || !document.getElementById('homeGrid')) return;
  if (dir === 'reset') { Homestead.resetZoom(); return; }
  const z0 = Homestead.clampZoom(zs.z);
  const tx0 = Homestead.zoomNum(zs.tx, 0), ty0 = Homestead.zoomNum(zs.ty, 0);
  const z1 = Homestead.clampZoom(dir === 'in' ? z0 * 1.2 : z0 / 1.2);
  const bw = Math.max(0, Homestead.zoomNum(box.clientWidth, 0));
  const bh = Math.max(0, Homestead.zoomNum(box.clientHeight, 0));
  const cx = bw / 2, cy = bh / 2;
  const px = (cx - tx0) / (z0 || 1), py = (cy - ty0) / (z0 || 1);
  zs.z = z1;
  zs.tx = Homestead.zoomNum(cx - px * z1, 0);
  zs.ty = Homestead.zoomNum(cy - py * z1, 0);
  Homestead.applyZoom();
};
Homestead.pushUndo = function () {
  const lay = Homestead.draftOf();
  if (!lay) return;
  Homestead.undoStack.push(JSON.stringify(lay));
  if (Homestead.undoStack.length > 50) Homestead.undoStack.shift();
  Homestead.redoStack = [];
};
Homestead.undo = function () {
  if (!Homestead.undoStack.length) { toast('没有可撤销的操作', '#ffb08a'); return; }
  Homestead.redoStack.push(JSON.stringify(Homestead.draftOf()));
  Homestead.draft = JSON.parse(Homestead.undoStack.pop());
  Homestead.errors = [];
  Homestead.refresh();
  Homestead.touch();
};
Homestead.redo = function () {
  if (!Homestead.redoStack.length) { toast('没有可重做的操作', '#ffb08a'); return; }
  Homestead.undoStack.push(JSON.stringify(Homestead.draftOf()));
  Homestead.draft = JSON.parse(Homestead.redoStack.pop());
  Homestead.errors = [];
  Homestead.refresh();
  Homestead.touch();
};
Homestead.setBase = function (lay, x, y, code) {
  if (!lay.tiles[y]) return;
  lay.tiles[y][x] = code;
};
Homestead.clearObject = function (lay, x, y, keep) {
  if (keep !== 'monster') lay.monsters = (lay.monsters || []).filter(function (m) { return !(m.x === x && m.y === y); });
  if (keep !== 'trap') lay.traps = (lay.traps || []).filter(function (t) { return !(t.x === x && t.y === y); });
  if (keep !== 'chest') lay.rewards = (lay.rewards || []).filter(function (r) { return !(r.x === x && r.y === y); });
};
Homestead.applyTool = function (x, y, fromDrag) {
  const lay = Homestead.draftOf();
  if (!lay) return;
  const n = Homestead.layerSize(lay);
  if (x <= 0 || y <= 0 || x >= n - 1 || y >= n - 1) { if (!fromDrag) toast('外圈是墙，不能布置', '#ffb08a'); return; }
  const b = Homestead.localBudget(lay);
  const caps = Homestead.caps || {};
  const tool = Homestead.tool;
  const obj = Homestead.objectAt(lay, x, y);
  const base = Homestead.baseAt(lay, x, y);
  /* 起点 / 终点：移动 */
  if (tool === 'start' || tool === 'exit') {
    if ((x === lay.spawn.x && y === lay.spawn.y) || (x === lay.exit.x && y === lay.exit.y)) return;
    if (base !== 0) { if (!fromDrag) toast('起点 / 终点只能放在地面上', '#ffb08a'); return; }
    if (obj) Homestead.clearObject(lay, x, y);
    lay[tool === 'start' ? 'spawn' : 'exit'] = { x: x, y: y };
    Audio2.beep && Audio2.beep(520, 0.05, 'square', 0.05);
    Homestead.afterEdit();
    return;
  }
  /* 地形工具 */
  if (tool === 'floor' || tool === 'wall' || tool === 'secret' || tool === 'grass') {
    if (!fromDrag) Homestead.pushUndo();
    const code = tool === 'floor' ? 0 : tool === 'wall' ? 1 : tool === 'secret' ? 2 : 3;
    if (base === code) { Homestead.setBase(lay, x, y, 0); }
    else {
      if (tool === 'wall' && b.walls >= b.maxWalls) { toast('墙最多 ' + b.maxWalls + ' 格', '#ffb08a'); return; }
      if (tool === 'grass' && b.grass >= b.maxGrass) { toast('草丛最多 ' + b.maxGrass + ' 格', '#ffb08a'); return; }
      if (tool === 'secret' && b.maxSecrets <= 0) { toast('隐形墙需要家园 Lv.3 解锁', '#ffb08a'); return; }
      if (tool === 'secret' && b.secrets >= b.maxSecrets) { toast('隐形墙最多 ' + b.maxSecrets + ' 格', '#ffb08a'); return; }
      if ((x === lay.spawn.x && y === lay.spawn.y) || (x === lay.exit.x && y === lay.exit.y)) {
        toast('起点 / 终点格不能改成墙或草丛', '#ffb08a'); return;
      }
      Homestead.setBase(lay, x, y, code);
      if (code !== 3) Homestead.clearObject(lay, x, y);
    }
    Audio2.beep && Audio2.beep(360 + code * 40, 0.04, 'square', 0.04);
    Homestead.afterEdit();
    return;
  }
  /* 橡皮 */
  if (tool === 'erase') {
    if (!fromDrag) Homestead.pushUndo();
    if (obj) Homestead.clearObject(lay, x, y);
    if (base !== 0) Homestead.setBase(lay, x, y, 0);
    Homestead.afterEdit();
    return;
  }
  /* 物件工具 */
  if (base === 1 || base === 2) { if (!fromDrag) toast('墙 / 隐形墙上不能放物件', '#ffb08a'); return; }
  if ((x === lay.spawn.x && y === lay.spawn.y) || (x === lay.exit.x && y === lay.exit.y)) {
    if (!fromDrag) toast('起点 / 终点格不能放物件', '#ffb08a'); return;
  }
  if (obj && obj.kind !== tool) { if (!fromDrag) toast('这一格已有物件，先切换橡皮拆除', '#ffb08a'); return; }
  if (obj && obj.kind === tool) {
    Homestead.pushUndo();
    if (tool === 'monster') lay.monsters.splice(obj.i, 1);
    else if (tool === 'trap') lay.traps.splice(obj.i, 1);
    else if (tool === 'chest') lay.rewards.splice(obj.i, 1);
    Audio2.beep && Audio2.beep(220, 0.05, 'square', 0.05);
    Homestead.afterEdit();
    return;
  }
  Homestead.pushUndo();
  if (tool === 'monster') {
    if (b.monsters >= b.maxMonsters) { toast('怪物数量已达上限 ' + b.maxMonsters + ' 只，升级后解锁更多', '#ffb08a'); return; }
    const tplId = (caps.monsters && caps.monsters[0] && caps.monsters[0].tplId) || 'n0';
    lay.monsters.push({ x: x, y: y, tplId: tplId, tier: 0 });
  } else if (tool === 'trap') {
    if (b.traps >= b.maxTraps) { toast('机关数量已达上限 ' + b.maxTraps + ' 个，升级后解锁更多', '#ffb08a'); return; }
    lay.traps.push({ x: x, y: y, kind: Homestead.trapKind });
  } else if (tool === 'chest') {
    if (b.chests >= b.maxChests) { toast('宝箱数量已达上限 ' + b.maxChests + ' 个，升级后解锁更多', '#ffb08a'); return; }
    const kind = Homestead.chestKind === 'diamond' ? 'diamond' : 'gold';
    const max = kind === 'diamond' ? 20 : 5000;
    const amount = Math.max(1, Math.min(max, Math.round(Homestead.chestAmount || 1)));
    lay.rewards.push({ x: x, y: y, kind: kind, amount: amount });
  }
  Audio2.beep && Audio2.beep(420, 0.05, 'square', 0.05);
  Homestead.afterEdit();
};
Homestead.afterEdit = function () {
  Homestead.refresh();
  Homestead.touch();
};
Homestead.touch = function () {
  Homestead.dirty = true;
  Homestead.saveState = 'saving';
  const node = document.querySelector('.hs-save');
  if (node) { node.textContent = '保存中…'; node.className = 'hs-save saving'; }
  if (Homestead.saveTimer) clearTimeout(Homestead.saveTimer);
  Homestead.saveTimer = setTimeout(function () {
    Homestead.saveTimer = 0;
    if (!Homestead.draft) return;
    Net.send({ t: 'homeSaveDraft', layout: Homestead.draft });
  }, 1200);
};
/* p82：9×9 ↔ 11×11 拖拽编辑切换；共用瓦片与校验，越界物件按规格裁剪 */
Homestead.resizeDraft = function (size) {
  size = size === 11 ? 11 : 9;
  const lay = Homestead.draftOf();
  if (!lay) return;
  if (lay.size === size) return;
  if (size === 11 && !Homestead.sizeUnlocked()) {
    toast('11×11 大宅邸需要家园 Lv.' + Homestead.sizeNeed() + '（当前 Lv.' + Homestead.level() + '）', '#ffb08a');
    return;
  }
  Homestead.pushUndo();
  const old = lay, oldN = Homestead.layerSize(old);
  const tiles = [];
  for (let y = 0; y < size; y++) {
    const row = [];
    for (let x = 0; x < size; x++) {
      if (x === 0 || y === 0 || x === size - 1 || y === size - 1) row.push(1);
      else if (x < oldN - 1 && y < oldN - 1 && old.tiles[y]) row.push(Number(old.tiles[y][x]) || 0);
      else row.push(0);
    }
    tiles.push(row);
  }
  const fit = function (p) {
    return p && p.x >= 1 && p.y >= 1 && p.x < size - 1 && p.y < size - 1 ? { x: p.x, y: p.y } : null;
  };
  const keep = function (arr) {
    return (arr || []).filter(function (p) { return p && p.x >= 1 && p.y >= 1 && p.x < size - 1 && p.y < size - 1; });
  };
  const spawn = fit(old.spawn) || (size === 11 ? { x: 1, y: 9 } : { x: 1, y: 7 });
  const exit = fit(old.exit) || (size === 11 ? { x: 9, y: 1 } : { x: 7, y: 1 });
  lay.size = size;
  lay.tiles = tiles;
  lay.spawn = spawn;
  lay.exit = exit;
  lay.monsters = keep(old.monsters);
  lay.traps = keep(old.traps);
  lay.rewards = keep(old.rewards);
  lay.tiles[spawn.y][spawn.x] = 0;
  lay.tiles[exit.y][exit.x] = 0;
  Homestead.selected = null;
  Homestead.errors = [];
  Homestead.draft = lay;
  /* p88：尺寸切换后复位缩放，避免 11×11 的平移量带到 9×9 */
  Homestead.resetZoom();
  Homestead.refresh();
  Homestead.touch();
  toast('已切换到 ' + size + '×' + size + ' 网格' + (size === 9 ? ' · 越界物件已裁剪' : ''), '#ffe0a0');
};

/* ---------- 模板 / 试玩 / 校验 / 发布 ---------- */
Homestead.confirmTemplate = function (id) {
  const t = (Homestead.templates.length ? Homestead.templates : (Homestead.caps && Homestead.caps.templates) || []).find(function (x) { return x.id === id; });
  if (!t) return;
  Screens.confirm({
    title: '套 用 模 板', sub: t.name + ' · 需要 Lv.' + t.recommendedLevel,
    body: '<div style="text-align:center;font-size:26px;line-height:1.8;color:#e8d8bd">套用会覆盖当前草稿，可随时撤销。<br>' +
      '<span style="color:#b9a888;font-size:22px">超预算会按 草丛 → 机关 → 可选怪 → 宝箱 自动裁剪，不删起终点。</span></div>',
    ok: '套 用 · ' + t.name, cancel: '取 消',
    onOk: function () { Net.send({ t: 'homeTemplateApply', templateId: id }); }
  });
};
Homestead.playtest = function () {
  if (!Homestead.canPublish()) { toast(Homestead.lockTip(), '#ff8a6a'); return; }
  if (Homestead.saveTimer) {
    clearTimeout(Homestead.saveTimer); Homestead.saveTimer = 0;
    Net.send({ t: 'homeSaveDraft', layout: Homestead.draft });
  }
  setTimeout(function () { Homestead.enterHome(Homestead.home.pid); }, 260);
};
Homestead.publish = function () {
  if (!Homestead.canPublish()) { toast(Homestead.lockTip(), '#ff8a6a'); return; }
  Homestead.pendingPublish = true;
  Net.send({ t: 'homeValidate', layout: Homestead.draftOf() });
  toast('正在校验布局…', '#ffe0a0');
};
Homestead.confirmPublish = function () {
  const lay = Homestead.draftOf();
  const gold = (lay.rewards || []).filter(function (r) { return r.kind !== 'diamond'; }).reduce(function (a, r) { return a + r.amount; }, 0);
  const dia = (lay.rewards || []).filter(function (r) { return r.kind === 'diamond'; }).reduce(function (a, r) { return a + r.amount; }, 0);
  Screens.confirm({
    title: '发 布 家 园', sub: '发布后会从钱包扣除奖励并托管',
    body: '<div style="text-align:center;font-size:26px;line-height:1.9;color:#e8d8bd">' +
      '怪物 ' + (lay.monsters || []).length + ' 只 · 机关 ' + (lay.traps || []).length + ' 个 · 宝箱 ' + (lay.rewards || []).length + ' 个<br>' +
      '将托管 <span class="gold-text">金币 ' + fmt(gold) + ' · 钻石 ' + dia + '</span><br>' +
      '<span style="color:#b9a888;font-size:22px">下架时剩余托管原路退回；已领出的不回收。</span></div>',
    ok: '确认托管并发布', cancel: '再 改 改',
    onOk: function () { Net.send({ t: 'homePublish', layout: lay }); }
  });
};
Homestead.unpublish = function () {
  Screens.confirm({
    title: '下 架 家 园', sub: '剩余托管将退回钱包',
    body: '<div style="text-align:center;font-size:26px;line-height:1.8;color:#e8d8bd">下架后访客不能再进入，<br>已领出的奖励不回收。</div>',
    ok: '下 架', cancel: '取 消',
    onOk: function () { Net.send({ t: 'homeUnpublish' }); }
  });
};

/* ---------- 访客进入 / 离开 / 结算 ---------- */
Homestead.enterHome = function (homePid) {
  if (!homePid) return;
  if (String(homePid) !== String(MP.pid) && !Homestead.canVisit()) {
    toast('进入他人家园需要 Lv.' + Homestead.visitNeed() + '（当前 Lv.' + Homestead.level() + '）', '#ff8a6a');
    return;
  }
  if (Homestead.busy) return;
  Homestead.busy = true;
  Homestead.got = { gold: 0, diamond: 0 };
  Homestead.route = [];
  Homestead._hudVisitId = '';
  /* p79：进入请求发出前只记内存待进入目标，服务端确认后再写 sessionStorage，
     避免进入失败/名额已满时把用户永久锁在访客模式 */
  Homestead.pendingHome = String(homePid);
  Net.send({ t: 'homeEnter', homePid: homePid });
  setTimeout(function () { Homestead.busy = false; }, 2500);
};
Homestead.leftAlive = function () {
  const p = Homestead.visit && Homestead.visit.progress;
  if (p) return Math.max(0, (p.total || 0) - (p.killed || 0));
  return Object.values(MP.monHP || {}).filter(function (m) { return !m.dead; }).length;
};
Homestead.leaveVisit = function () {
  const left = Homestead.leftAlive();
  const go = function () {
    try { sessionStorage.removeItem('qm_home_pid'); sessionStorage.removeItem('qm_home_at'); } catch (e) {}
    MP._homeReconnect = false;
    Net.send({ t: 'homeLeave' });
  };
  if (left > 0) {
    Screens.confirm({
      title: '离 开 家 园', sub: '还有 ' + left + ' 只守卫未击败',
      body: '<div style="text-align:center;font-size:26px;line-height:1.8;color:#e8d8bd">现在离开不会丢失进度，<br>10 分钟内再次进入可以继续挑战。</div>',
      ok: '离 开', cancel: '继续挑战', onOk: go
    });
  } else go();
};
Homestead.trackStep = function (x, y) {
  if (!Homestead.route) Homestead.route = [];
  const last = Homestead.route[Homestead.route.length - 1];
  if (last && last.x === x && last.y === y) return;
  Homestead.route.push({ x: x, y: y });
  if (Homestead.route.length > 400) Homestead.route.shift();
};
Homestead.potionCount = function () {
  return (S.bag || []).filter(function (b) { return b && b.kind === 'potion' && (b.count || 0) > 0; })
    .reduce(function (a, b) { return a + (b.count || 0); }, 0);
};
/* p78：访客生命条（服务端血量为准）+ 药水入口 */
Homestead.renderHp = function () {
  const bar = document.getElementById('hvFill');
  const txt = document.getElementById('hvTxt');
  const pot = document.getElementById('hvPot');
  const st = typeof playerStats === 'function' ? playerStats() : { hpMax: 1 };
  const max = Math.max(1, Math.round(st.hpMax || 1));
  const hp = Math.max(0, Math.min(max, Math.round(Number(S.hp) || 0)));
  if (bar) bar.style.width = (hp / max * 100).toFixed(1) + '%';
  if (txt) txt.textContent = fmt(hp) + ' / ' + fmt(max);
  if (pot) pot.textContent = '×' + Homestead.potionCount();
};
Homestead.useHomePotion = function () {
  if (Homestead.healBusy) return;
  const st = typeof playerStats === 'function' ? playerStats() : { hpMax: 1 };
  const max = Math.max(1, Math.round(st.hpMax || 1));
  const need = max - Math.max(0, Math.round(Number(S.hp) || 0));
  if (need <= 0) { toast('生命已满，不需要用药', '#c8b89a'); return; }
  let best = -1, bestScore = Infinity;
  for (let i = 0; i < S.bag.length; i++) {
    const b = S.bag[i];
    if (!b || b.kind !== 'potion' || (b.count || 0) <= 0) continue;
    const p = potionDef(b.id || 0);
    const score = Math.abs((p.heal || 0) - need) < need * 0.25 ? -1e9 : Math.abs((p.heal || 0) - need);
    if (score < bestScore) { bestScore = score; best = i; }
  }
  if (best < 0) { toast('背包里没有药水，可去商店购买或打开背包查看', '#ffb08a'); return; }
  const r = usePotionAt(best);
  if (!r || r.healed <= 0) { toast('没有恢复生命', '#ffb08a'); return; }
  Homestead.healBusy = true;
  Homestead.renderHp();
  Net.send({ t: 'homeHeal', amount: r.healed });
  setTimeout(function () { Homestead.healBusy = false; }, 700);
};
Homestead.onHealAck = function (m) {
  if (!m) return;
  Homestead.healBusy = false;
  if (m.hp > 0) { S.hp = m.hp; if (typeof updateHUD === 'function') updateHUD(); }
  Homestead.renderHp();
  if (m.ok) toast('恢复 ' + fmt(m.healed || 0) + ' 生命', '#7fe0b0');
  else if (m.code === 'FULL') toast('生命已满', '#c8b89a');
  else if (m.code === 'RATE') toast('用药太快，稍等一下', '#ffb08a');
};
/* p78：顶部楼层牌改写为家园牌（修正 p76 选错的 .fl-n/.fl-t） */
Homestead.applyFloorTag = function () {
  if (!MP.home) return;
  const tag = document.querySelector('.map-top .floor-tag');
  if (!tag) return;
  const nodeN = tag.querySelector('.fl-n') || tag.querySelector('.fn');
  const nodeT = tag.querySelector('.fl-t') || tag.querySelector('.ft');
  const n = Homestead.layerSize(MP.layout || {});
  if (nodeN) nodeN.textContent = '家 园';
  if (nodeT) nodeT.textContent = '迷宫家园 · ' + Homestead.themeName(MP.home.themeId) + ' · ' + n + '×' + n + ' 访客模式';
};
/* p78：迷雾圆心跟随玩家，半径按地图视口高度自适应；圆外用实心底色遮死 */
Homestead.updateFog = function () {
  const fow = document.querySelector('.hs-fow');
  if (!fow) return;
  let x = 540, y = 960, r = 650;
  if (typeof mapView === 'function' && typeof MapScreen !== 'undefined' && MapScreen.fd) {
    const v = mapView();
    x = v.ox + MapScreen.hx * v.z;
    y = v.oy + MapScreen.hy * v.z;
    r = Math.max(300, Math.round(Math.min(v.vw || 1080, v.vh || 1446) * 0.34));
  }
  /* p84：390 档迷雾半径按真实视口高度取 34%，换算回设计 px；圆心仍跟随玩家 */
  if (window.innerWidth <= 560) {
    const sr0 = document.getElementById('stage');
    const s0 = sr0 ? sr0.getBoundingClientRect().width / 1080 : 1;
    r = Math.max(160, Math.round(window.innerHeight * 0.34 / (s0 || 1)));
  }
  /* p78：迷雾是画布层，圆心/半径换算成迷雾自身 CSS 坐标（390 舞台缩放后仍对准玩家） */
  const sr = document.getElementById('stage').getBoundingClientRect();
  const fr = fow.getBoundingClientRect();
  const scale = sr.width / 1080 || 1;
  const w = Math.max(1, Math.round(fr.width)), h = Math.max(1, Math.round(fr.height));
  const cx = (sr.left - fr.left) + x * scale;
  const cy = (sr.top - fr.top) + y * scale;
  /* p79：390 下 367×0.361≈132，旧的 150 下限会把规格半径顶大；只保留最小可见保护 */
  const rad = Math.max(60, r * scale);
  fow.style.setProperty('--fx', cx.toFixed(1) + 'px');
  fow.style.setProperty('--fy', cy.toFixed(1) + 'px');
  fow.style.setProperty('--fow-r', rad.toFixed(1) + 'px');
  if (fow.tagName !== 'CANVAS') return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const key = w + ',' + h + ',' + cx.toFixed(1) + ',' + cy.toFixed(1) + ',' + rad.toFixed(1) + ',' + dpr;
  if (Homestead._fogKey === key) return;
  Homestead._fogKey = key;
  if (fow.width !== Math.round(w * dpr) || fow.height !== Math.round(h * dpr)) {
    fow.width = Math.round(w * dpr);
    fow.height = Math.round(h * dpr);
  }
  const ctx = fow.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  /* 圆外实心遮死：先铺满夜色，再用 destination-out 在玩家周围挖出柔边雾洞 */
  ctx.fillStyle = '#030504';
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'destination-out';
  const g = ctx.createRadialGradient(cx, cy, rad * 0.30, cx, cy, rad);
  g.addColorStop(0, 'rgba(0,0,0,1)');
  g.addColorStop(0.62, 'rgba(0,0,0,.55)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, rad, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
};
/* p79：窗口尺寸/横竖屏变化后舞台缩放会变，迷雾画布必须按新尺寸重建，避免拉伸成椭圆 */
Homestead.bindFogResize = function () {
  if (Homestead._fogResizeBound) return;
  Homestead._fogResizeBound = true;
  const refresh = function () {
    setTimeout(function () {
      if (document.querySelector('.hs-fow') && typeof Homestead.updateFog === 'function') Homestead.updateFog();
    }, 60);
  };
  window.addEventListener('resize', refresh);
  window.addEventListener('orientationchange', function () { setTimeout(refresh, 220); });
};
Homestead.visitHud = function () {
  Homestead.bindFogResize();
  const old = document.querySelector('.hs-hud');
  if (old) old.remove();
  const oldFog = document.querySelector('.hs-fow');
  if (oldFog) oldFog.remove();
  /* 新画布默认 300×150，缓存键必须重置，否则下一帧会误判“尺寸没变”而不重建 */
  Homestead._fogKey = '';
  /* p79：提示条每次重进家园都会重建，先清掉旧节点，避免叠 2–3 层 */
  document.querySelectorAll('.hs-vhint').forEach(function (n) { if (n && n.parentNode) n.parentNode.removeChild(n); });
  if (Homestead.visitHintTimer) { clearTimeout(Homestead.visitHintTimer); Homestead.visitHintTimer = 0; }
  if (!MP.home || !MP.active) return;
  const hud = el('div', 'hs-hud');
  hud.innerHTML =
    '<div class="hh-left"><span class="hh-k">HOMESTEAD</span>' +
      '<b>' + MP.escName(MP.home.name || ((MP.home.ownerName || '旅人') + '的家园')) + '</b>' +
      '<em class="hh-owner">园主 ' + MP.escName(MP.home.ownerName || '旅人') + ' · ' + Homestead.themeName(MP.home.themeId) + '</em>' +
      (MP.home.preview ? '<em class="hh-pre">预演 · 无奖励</em>' : '') +
    '</div>' +
    '<div class="hh-prog" id="hhProg"></div>' +
    '<button class="hh-exit" id="hhExit">离 开</button>';
  document.getElementById('ui').appendChild(hud);
  document.body.classList.add('mp-home');
  /* p78：访客底部生命/药水/背包条（替代被隐藏的原生 HUD） */
  const oldBar = document.querySelector('.hs-visitbar');
  if (oldBar) oldBar.remove();
  const bar = el('div', 'hs-visitbar');
  bar.innerHTML =
    '<div class="hv-hp"><span class="hv-k">生命</span><div class="hv-track"><i id="hvFill"></i></div><b id="hvTxt">—</b></div>' +
    '<button class="hv-btn" id="hvPotion" title="使用最合适的药水">药 水 <em id="hvPot">×0</em></button>' +
    '<button class="hv-btn" id="hvBag" title="打开背包">背 包</button>' +
    '<button class="hv-btn ghost" id="hvLeave">离 开</button>';
  document.getElementById('ui').appendChild(bar);
  bar.querySelector('#hvPotion').onclick = function (e) { e.stopPropagation(); Audio2.click(); Homestead.useHomePotion(); };
  bar.querySelector('#hvBag').onclick = function (e) { e.stopPropagation(); Audio2.click(); Screens.bag(); };
  bar.querySelector('#hvLeave').onclick = function (e) { e.stopPropagation(); Audio2.click(); Homestead.leaveVisit(); };
  Homestead.applyFloorTag();
  const fow = el('canvas', 'hs-fow');
  document.getElementById('ui').appendChild(fow);
  const vn = Homestead.layerSize(MP.layout || {});
  const hint = el('div', 'hs-vhint');
  hint.innerHTML = vn + '×' + vn + ' 大宅邸　·　靠近草丛 1 格 → <b>显形</b>　·　撞到隐形墙 → <b>涟漪</b>　·　宝箱有<b>光柱</b>' +
    (Homestead.quickPref && Homestead.quickUnlocked() ? '　·　守卫战 <b>3 回合快速结算</b>' : '　·　守卫战 <b>完整回合制</b>');
  document.getElementById('ui').appendChild(hint);
  hud.querySelector('#hhExit').onclick = function (e) { e.stopPropagation(); Audio2.click(); Homestead.leaveVisit(); };
  Homestead.lastLayout = MP.layout || null;
  const hudVisitId = MP.home.visitId || '';
  if (Homestead._hudVisitId !== hudVisitId) {
    Homestead._hudVisitId = hudVisitId;
    Homestead.route = [{ x: (MP.selfPos && MP.selfPos.x) || 1, y: (MP.selfPos && MP.selfPos.y) || 7 }];
  }
  Homestead.visitHintTimer = setTimeout(function () {
    const n = document.querySelector('.hs-vhint'); if (n) n.classList.add('fade');
  }, 8000);
  Homestead.renderHp();
  Homestead.updateFog();
  Homestead.updateHud();
  /* p79：首次进入时舞台缩放可能还没落到布局上，下一帧再按真实尺寸校准一次 */
  if (window.requestAnimationFrame) requestAnimationFrame(function () { Homestead.updateFog(); });
};
Homestead.updateHud = function () {
  Homestead.applyFloorTag();
  Homestead.renderHp();
  Homestead.updateFog();
  const node = document.querySelector('#hhProg');
  if (!node) return;
  const p = Homestead.visit && Homestead.visit.progress ? Homestead.visit.progress : null;
  const killed = p ? p.killed : 0;
  const all = p ? p.total : 0;
  const rewards = p && p.rewards ? p.rewards : [];
  const claimed = rewards.filter(function (r) { return r.claimed; }).length;
  node.innerHTML = '已击败 <b>' + killed + ' / ' + all + '</b> · 宝箱 <b>' + claimed + ' / ' + rewards.length + '</b>' +
    (all > 0 && killed >= all ? '<em class="ok">封印解除 · 前往终点</em>' : '<em>清怪后终点解锁</em>');
};
Homestead.miniRouteHTML = function () {
  const lay = Homestead.lastLayout || null;
  const n = Homestead.layerSize(lay || { size: (MP.layout && MP.layout.cols) || 9 });
  const marks = {}, route = {};
  const rewards = (lay && lay.entities ? lay.entities.filter(function (e) { return e.kind === 'homeReward'; }) : (lay && lay.rewards) || []);
  for (const r of rewards) marks[r.x + ',' + r.y] = '▣';
  for (const p of (Homestead.route || [])) route[p.x + ',' + p.y] = 1;
  let out = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let b = 0;
    if (y === 0 || x === 0 || x === n - 1 || y === n - 1) b = 1;
    const k = x + ',' + y;
    out += '<i class="m' + b + (route[k] && b === 0 ? ' rt' : '') + '">' + (marks[k] || '') + '</i>';
  }
  return out;
};
Homestead.playClear = function () {
  const stage = document.getElementById('stage');
  if (stage) {
    stage.classList.add('hs-clear-zoom');
    setTimeout(function () { stage.classList.remove('hs-clear-zoom'); }, 1100);
  }
  Homestead.rollNumbers();
};
Homestead.rollNumbers = function () {
  const nodes = document.querySelectorAll('.hs-roll');
  const target = { gold: Homestead.got.gold || 0, diamond: Homestead.got.diamond || 0 };
  nodes.forEach(function (node) {
    const key = node.dataset.roll;
    const to = target[key] || 0;
    const t0 = performance.now();
    const dur = 900;
    const step = function (now) {
      const k = Math.min(1, (now - t0) / dur);
      const ease = 1 - Math.pow(1 - k, 3);
      node.textContent = key === 'gold' ? fmt(Math.round(to * ease)) : String(Math.round(to * ease));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
};
Homestead.confettiHTML = function () {
  const colors = ['#f7dfae', '#e8c17a', '#5fc9a8', '#b98cff'];
  let out = '';
  for (let i = 0; i < 30; i++) {
    out += '<i style="left:' + (Math.random() * 100).toFixed(1) + '%;animation-delay:' + (Math.random() * 3).toFixed(2) +
      's;background:' + colors[i % 4] + '"></i>';
  }
  return out;
};
Homestead.settle = function (progress, result) {
  document.body.classList.remove('mp-home');
  const p = progress || (Homestead.visit && Homestead.visit.progress) || {};
  const rewards = p.rewards || [];
  const claimed = rewards.filter(function (r) { return r.claimed; });
  const cleared = result === 'cleared' || p.cleared;
  Homestead.playClear();
  const mask = el('div', 'modal-mask hs-settle-mask show');
  mask.innerHTML =
    '<div class="hs-result">' +
      '<div class="hs-confetti">' + Homestead.confettiHTML() + '</div>' +
      '<div class="kk">' + (cleared ? 'MAZE CLEARED' : 'HOMESTEAD · END') + '</div>' +
      '<h2>' + (cleared ? '通 关' : '本 局 结 束') + '</h2>' +
      '<div class="tm">击败 ' + (p.killed || 0) + ' / ' + (p.total || 0) + ' · 开箱 ' + claimed.length + ' / ' + rewards.length + '</div>' +
      '<div class="div"></div>' +
      '<div class="rws">' +
        '<div class="rw"><span>金币</span><b class="hs-roll" data-roll="gold">0</b></div>' +
        '<div class="rw"><span>钻石</span><b class="hs-roll" data-roll="diamond">0</b></div>' +
        '<div class="rw"><span>' + (cleared ? '结果' : '进度') + '</span><b>' + (cleared ? '通关' : (p.killed || 0) + '/' + (p.total || 0)) + '</b></div>' +
      '</div>' +
      '<div class="recap"><div class="mapmini' + (Homestead.layerSize(Homestead.lastLayout || {}) === 11 ? ' m11' : '') + '">' + Homestead.miniRouteHTML() + '</div>' +
        '<div class="rc-info"><div class="kt">本 次 路 线</div>' +
          '<div class="row3"><div><span>击杀</span><b>' + (p.killed || 0) + '</b></div>' +
            '<div><span>开箱</span><b>' + claimed.length + '</b></div>' +
            '<div><span>步数</span><b>' + (Homestead.route ? Homestead.route.length : 0) + '</b></div></div>' +
          '<div class="line">' + (cleared ? '终点封印已解除 · 奖励已进入服务端钱包' : '进度保留 10 分钟，可从家园再次进入继续挑战') + '</div>' +
        '</div></div>' +
      '<div class="msg">' + (cleared ? '「灯还亮着，下次再来。」' : '「迷路也算走过一段。」') + '</div>' +
      Homestead.settleSocialHTML() +
      '<div class="acts">' +
        '<button class="btn ghost" id="hsHall">返 回 大 厅</button>' +
        '<button class="btn gold" id="hsMore">再 逛 一 家</button>' +
      '</div>' +
    '</div>';
  document.getElementById('ui').appendChild(mask);
  lockUI();
  const fow = document.querySelector('.hs-fow'); if (fow) fow.remove();
  const bar = document.querySelector('.hs-visitbar'); if (bar) bar.remove();
  const hint = document.querySelector('.hs-vhint'); if (hint) hint.remove();
  const close = function () { mask.remove(); unlockUI(); };
  const likeBtn = mask.querySelector('#hsLikeBtn');
  if (likeBtn) likeBtn.onclick = function () {
    Audio2.click();
    if (likeBtn.disabled) return;
    likeBtn.disabled = true;
    Homestead.sendLike(Homestead.lastVisitHome);
  };
  const socSend = mask.querySelector('#hsSocSend');
  const socInput = mask.querySelector('#hsSocMsg');
  if (socSend) socSend.onclick = function () {
    Audio2.click();
    if (socSend.disabled) return;
    Homestead.sendComment(socInput ? socInput.value : '', Homestead.lastVisitHome);
  };
  if (socInput) socInput.onkeydown = function (e) {
    if (e.key === 'Enter') { e.preventDefault(); if (socSend) socSend.onclick(); }
  };
  mask.querySelector('#hsHall').onclick = function () { Audio2.click(); close(); if (MP.mode === 'hall') MP.renderHall(); else Screens.home(); };
  mask.querySelector('#hsMore').onclick = function () {
    Audio2.click(); close();
    Homestead.open = true; Homestead.tab = 'visit';
    Net.send({ t: 'homeGet' }); Net.send({ t: 'homeVisits' }); Net.send({ t: 'homeList' });
    Homestead.render();
  };
  Homestead.rollNumbers();
};
/* p88：结算页的点赞 / 留言（园主预演不显示） */
Homestead.settleSocialHTML = function () {
  if (Homestead.lastVisitPreview || !Homestead.lastVisitHome) return '';
  const soc = Homestead.social || {};
  const max = Number(Homestead.caps && Homestead.caps.commentMax) || 40;
  return '<div class="hs-socsend">' +
      '<button class="hs-lk' + (soc.myLike ? ' on' : '') + '" id="hsLikeBtn"' + (soc.myLike ? ' disabled' : '') + '>' +
        (soc.myLike ? '♥ 已 点 赞' : '♡ 点 赞') + ' <b id="hsLikeNum">' + (soc.likes || 0) + '</b></button>' +
      '<div class="hs-socinput"><input id="hsSocMsg" maxlength="' + max + '" placeholder="给园主留句话（' + max + ' 字以内）">' +
        '<button class="btn gold sm" id="hsSocSend">留 言</button></div>' +
    '</div>';
};

/* ---------- 访客反馈：涟漪 / 陷阱 / 宝箱 / 封印 ---------- */
Homestead.fx = function (kind, x, y, dur, extra) {
  if (typeof MP === 'undefined') return;
  if (!MP.homeFx) MP.homeFx = [];
  if (MP.homeFx.length > 10) MP.homeFx.shift();
  MP.homeFx.push(Object.assign({ kind: kind, x: x, y: y, t0: (typeof MapScreen !== 'undefined' ? MapScreen.t : 0), dur: dur || 0.62 }, extra || {}));
};
Homestead.onBump = function (m) {
  if (!m) return;
  Homestead.fx(m.secret ? 'ripple' : 'dust', m.x, m.y, m.secret ? 0.62 : 0.2);
  Homestead.fx('shake', m.x, m.y, 0.18, { power: m.secret ? 4 : 2 });
  const now = Date.now();
  if (m.secret) {
    if (now - Homestead.bumpAt > 9000) Homestead.bumps = 0;
    Homestead.bumpAt = now;
    Homestead.bumps++;
    Audio2.beep && Audio2.beep(90, 0.16, 'sine', 0.09);
    if (Homestead.bumps === 1) toast('咚……这里好像有堵看不见的墙', '#9fe3c5');
    else if (Homestead.bumps === 3) toast('连续撞了三次，这里确实有一堵看不见的墙', '#9fe3c5');
  } else {
    Audio2.beep && Audio2.beep(140, 0.04, 'square', 0.03);
  }
};
Homestead.onReveal = function (m) {
  if (!m || typeof MapScreen === 'undefined' || !MapScreen.entities) return;
  const mark = function (ids, hidden) {
    for (const id of (ids || [])) {
      const e = MapScreen.entities.find(function (x) { return x.id === id; });
      if (e) { e.hidden = hidden; if (!hidden) Homestead.fx('grass', e.x, e.y, 0.4); }
    }
  };
  mark(m.show, false);
  mark(m.hide, true);
};
Homestead.onTrap = function (m) {
  if (!m) return;
  const kind = m.kind || 'spike';
  const glyph = (Homestead.TRAP_KINDS[kind] || Homestead.TRAP_KINDS.spike).name;
  if (kind === 'warp') {
    Homestead.fx('warp', m.x, m.y, 0.6);
    if (m.x != null && m.y != null) {
      S.px = m.x; S.py = m.y;
      if (typeof MapScreen !== 'undefined') {
        MapScreen.px = m.x; MapScreen.py = m.y;
        MapScreen.hx = (m.x + 0.5) * TILE; MapScreen.hy = (m.y + 0.5) * TILE;
        MapScreen.queue = []; MapScreen.walking = false;
      }
    }
    toast('触发传送陷阱 · 被送回起点', '#b98cff');
  } else if (kind === 'alarm') {
    Homestead.fx('alarm', m.x, m.y, 0.8);
    toast('触发警报 · 最近 2 只守卫进入警觉（攻击 +15%）', '#ff9b6a');
  } else if (kind === 'poison') {
    Homestead.fx('poison', m.x, m.y, 1.2);
    Homestead.showPoison(10000);
    toast('触发毒雾 · 持续 10 秒每秒掉血', '#7fe0b0');
  } else {
    Homestead.fx('trap', m.x, m.y, 0.52);
    toast('触发地刺 · 受到 ' + (m.dmg || 0) + ' 点伤害', '#ff9b6a');
  }
  if (m.hp > 0) { S.hp = m.hp; if (typeof updateHUD === 'function') updateHUD(); Homestead.renderHp(); }
};
Homestead.showPoison = function (ms) {
  const old = document.querySelector('.hs-poison');
  if (old) old.remove();
  const d = el('div', 'hs-poison');
  d.innerHTML = '☣ 中毒 <b>10s</b>';
  document.getElementById('ui').appendChild(d);
  setTimeout(function () { if (d && d.parentNode) d.remove(); }, ms || 10000);
};
Homestead.onPoison = function (m) {
  if (!m) return;
  if (m.hp > 0) { S.hp = m.hp; if (typeof updateHUD === 'function') updateHUD(); Homestead.renderHp(); }
};
Homestead.onSeal = function (m) {
  const ex = (m && m.x != null) ? m.x : (MP.selfPos && MP.selfPos.x) || 7;
  const ey = (m && m.y != null) ? m.y : (MP.selfPos && MP.selfPos.y) || 1;
  Homestead.fx('seal', ex, ey, 0.8);
};
Homestead.onCleared = function () {
  toast('守卫已清空 · 终点封印解除，前往终点通关', '#7fe0b0');
  Audio2.beep && Audio2.beep(660, 0.12, 'sine', 0.05);
};

/* ---------- 协议 ---------- */
Homestead.onState = function (m) {
  if (!m || !m.ok) return;
  Homestead.home = m.home;
  Homestead.caps = m.caps;
  Homestead.wallet = m.wallet;
  Homestead.draft = null;
  if (Homestead.caps && Homestead.caps.templates) Homestead.templates = Homestead.caps.templates;
  /* p88：园主首页直接拿到点赞数与留言列表 */
  if (m.home && m.home.social) {
    const s = m.home.social;
    Homestead.social = {
      homePid: m.home.pid || '',
      likes: s.likes || 0, myLike: !!s.myLike,
      commentCount: s.commentCount || 0,
      rows: (s.rows && s.rows.length) ? s.rows : (Homestead.social.rows || []),
      canComment: !!s.canComment
    };
  }
  if (Homestead.open) {
    if (m.mine && Homestead.home && Homestead.home.draft) Homestead.draft = m.home.draft;
    Homestead.render();
  }
};
Homestead.onDraftAck = function (m) {
  if (!m || !m.ok) { Homestead.saveState = 'fail'; return; }
  Homestead.budget = m.budget;
  Homestead.warnings = m.warnings || [];
  if (!Homestead.dragging) Homestead.errors = m.errors || [];
  if (m.draft && !Homestead.dragging) Homestead.draft = m.draft;
  Homestead.saveState = 'saved';
  const node = document.querySelector('.hs-save');
  if (node) { node.textContent = '已保存'; node.className = 'hs-save saved'; }
};
Homestead.onValidateAck = function (m) {
  if (!m) return;
  Homestead.busy = false;
  Homestead.errors = (m.errors || []).slice();
  Homestead.warnings = (m.warnings || []).slice();
  Homestead.budget = m.budget || Homestead.budget;
  const wantPublish = Homestead.pendingPublish;
  Homestead.pendingPublish = false;
  if (Homestead.open) Homestead.refresh();
  if (m.ok) {
    toast('布局校验通过', '#7fe0b0');
    if (wantPublish) Homestead.confirmPublish();
  } else {
    toast('布局校验未通过：' + ((m.errors && m.errors[0] && m.errors[0].msg) || '请检查布置'), '#ff8a6a');
  }
};
Homestead.onTemplates = function (m) {
  if (!m || !m.ok) return;
  Homestead.templates = m.rows || [];
  if (Homestead.open && Homestead.tab === 'template') Homestead.refresh();
};
Homestead.onTemplateAck = function (m) {
  if (!m) return;
  if (!m.ok) { toast(m.msg || '模板套用失败', '#ff8a6a'); return; }
  Homestead.home = m.home || Homestead.home;
  Homestead.draft = m.draft || m.layout;
  Homestead.errors = m.errors || [];
  Homestead.warnings = m.warnings || [];
  Homestead.undoStack = [];
  Homestead.redoStack = [];
  Homestead.tab = 'edit';
  if (m.trimmed && m.trimmed.length) {
    const text = m.trimmed.map(function (t) {
      const name = { grass: '草丛', trap: '机关', monster: '怪物', chest: '宝箱', secret: '隐形墙' }[t.type] || t.type;
      return name + ' ×' + t.count;
    }).join('、');
    toast('已套用 ' + ((m.source && m.source.name) || '模板') + ' · 超预算已裁剪：' + text, '#ffe0a0');
  } else {
    toast('已套用 ' + ((m.source && m.source.name) || '模板') + '，可继续微调', '#ffe0a0');
  }
  Homestead.refresh();
  Homestead.touch();
};
Homestead.onPublishAck = function (m) {
  if (!m) return;
  if (!m.ok) { toast(m.msg || '发布失败', '#ff8a6a'); if (m.errors) Homestead.errors = m.errors; Homestead.refresh(); return; }
  Homestead.home = m.home;
  Homestead.draft = null;
  Homestead.errors = [];
  if (m.wallet) Homestead.wallet = m.wallet;
  toast('家园已发布 · 托管金币 ' + fmt((m.escrow && m.escrow.gold) || 0) + ' · 钻石 ' + ((m.escrow && m.escrow.diamond) || 0), '#ffe0a0');
  if (Homestead.open) Homestead.render();
};
Homestead.onUnpublishAck = function (m) {
  if (!m) return;
  if (!m.ok) { toast(m.msg || '下架失败', '#ff8a6a'); return; }
  Homestead.home = m.home;
  Homestead.draft = null;
  if (m.wallet) Homestead.wallet = m.wallet;
  toast('家园已下架 · 退回金币 ' + fmt((m.refund && m.refund.gold) || 0) + ' · 钻石 ' + ((m.refund && m.refund.diamond) || 0), '#ffe0a0');
  if (Homestead.open) Homestead.render();
};
Homestead.onEnterAck = function (m) {
  Homestead.busy = false;
  if (!m || !m.ok) {
    toast((m && m.msg) || '进入家园失败', '#ff8a6a');
    Homestead.pendingHome = '';
    try { sessionStorage.removeItem('qm_home_pid'); sessionStorage.removeItem('qm_home_at'); } catch (e) {}
    return;
  }
  /* p79：确认进入后才落盘，供刷新/断线 10 分钟内回原访客实例 */
  try {
    const pid0 = String(m.homePid || Homestead.pendingHome || '');
    if (pid0) sessionStorage.setItem('qm_home_pid', pid0);
    sessionStorage.setItem('qm_home_at', String(Date.now()));
  } catch (e) {}
  Homestead.pendingHome = '';
  Homestead.visit = { visitId: m.visitId, homePid: m.homePid, preview: m.preview, progress: m.progress, layout: null };
  Homestead.got = { gold: 0, diamond: 0 };
  Homestead.route = [];
  /* p88：进入访客实例后重置点赞留言状态，并向服务端确认今天是否已赞过 */
  Homestead.lastVisitHome = String(m.homePid || '');
  Homestead.lastVisitPreview = !!m.preview;
  Homestead.social = { homePid: String(m.homePid || ''), likes: 0, myLike: false, commentCount: 0, rows: [], canComment: false };
  Net.send({ t: 'homeComments', homePid: m.homePid });
  Homestead.closePanel();
  Homestead.lastLayout = MP.layout || null;
};
Homestead.onProgress = function (m) {
  if (!m) return;
  if (!Homestead.visit && MP.home) {
    Homestead.visit = { visitId: MP.home.visitId, homePid: MP.home.ownerPid, preview: MP.home.preview, progress: null, layout: MP.layout };
  }
  if (Homestead.visit) Homestead.visit.progress = m;
  Homestead.updateHud();
  if (MP.home) MP.home.progress = m;
};
Homestead.onClaimAck = function (m) {
  if (!m) return;
  if (!m.ok) { if (m.msg) toast(m.msg, '#ff8a6a'); return; }
  const r = m.reward || {};
  if (typeof MP !== 'undefined' && MP.taken && r.id) MP.taken.add(r.id);
  if (r.kind === 'diamond') Homestead.got.diamond += r.amount || 0;
  else Homestead.got.gold += r.amount || 0;
  Homestead.fx('chest', r.x, r.y, 0.9);
  toast('开箱 · ' + (r.kind === 'diamond' ? '钻石 +' + r.amount : '金币 +' + fmt(r.amount)) +
    (r.capped ? '（今日上限，只发剩余额度）' : ''), '#ffe0a0');
  if (m.wallet) { Homestead.wallet = m.wallet; MP.applyWallet(Object.assign({ t: 'walletState' }, m.wallet)); }
  if (m.progress) Homestead.onProgress(m.progress);
  if (Homestead.open) Homestead.refresh();
};
Homestead.onLeft = function (m) {
  const progress = (m && m.progress) || (Homestead.visit && Homestead.visit.progress) || {};
  /* p88：结算页要能点赞/留言，先记住本次访客的家园 */
  if (Homestead.visit && Homestead.visit.homePid) Homestead.lastVisitHome = String(Homestead.visit.homePid);
  if (Homestead.visit) Homestead.lastVisitPreview = !!Homestead.visit.preview;
  Homestead.visit = null;
  Homestead._hudVisitId = '';
  try { sessionStorage.removeItem('qm_home_pid'); sessionStorage.removeItem('qm_home_at'); } catch (e) {}
  const hud = document.querySelector('.hs-hud');
  if (hud) hud.remove();
  const bar = document.querySelector('.hs-visitbar');
  if (bar) bar.remove();
  Homestead.settle(progress, m && m.result);
};
Homestead.onVisits = function (m) {
  if (!m || !m.ok) return;
  Homestead.visits = m.rows || [];
  if (Homestead.open && (Homestead.tab === 'visit' || Homestead.tab === 'overview')) Homestead.refresh();
};
Homestead.onList = function (m) {
  if (!m || !m.ok) return;
  Homestead.list = m.rows || [];
  if (Homestead.open && Homestead.tab === 'visit') Homestead.refresh();
};
/* ---------- p88：点赞 / 留言 / 排行协议 ---------- */
Homestead.socialHomePid = function () {
  if (Homestead.social && Homestead.social.homePid) return Homestead.social.homePid;
  if (Homestead.lastVisitHome) return Homestead.lastVisitHome;
  return (Homestead.home && Homestead.home.pid) || '';
};
Homestead.sendLike = function (homePid) {
  const pid = String(homePid || Homestead.socialHomePid());
  if (!pid) return;
  Net.send({ t: 'homeLike', homePid: pid });
};
Homestead.sendComment = function (text, homePid) {
  const pid = String(homePid || Homestead.socialHomePid());
  const body = String(text == null ? '' : text).trim();
  if (!pid) return;
  if (!body) { toast('留言不能为空', '#ffb08a'); return; }
  const max = Number(Homestead.caps && Homestead.caps.commentMax) || 40;
  if (Array.from(body).length > max) { toast('留言最多 ' + max + ' 字', '#ffb08a'); return; }
  Net.send({ t: 'homeComment', homePid: pid, text: body });
};
Homestead.deleteComment = function (id) {
  const homePid = (Homestead.home && Homestead.home.pid) || '';
  if (!homePid || !id) return;
  Screens.confirm({
    title: '删 除 留 言', sub: '删除后不可恢复',
    body: '<div style="text-align:center;font-size:26px;line-height:1.8;color:#e8d8bd">确定删除这条访客留言？</div>',
    ok: '删 除', cancel: '取 消',
    onOk: function () { Net.send({ t: 'homeCommentDelete', homePid: homePid, commentId: id }); }
  });
};
Homestead.onLikeAck = function (m) {
  if (!m) return;
  if (!m.ok) { toast(m.msg || '点赞失败', '#ff8a6a'); return; }
  Homestead.social.likes = m.likes || 0;
  Homestead.social.myLike = true;
  const num = document.getElementById('hsLikeNum');
  if (num) num.textContent = String(m.likes || 0);
  const btn = document.getElementById('hsLikeBtn');
  if (btn) { btn.classList.add('on'); btn.disabled = true; }
  toast('已点赞 · 这个家园今天 +1', '#ffe0a0');
};
Homestead.onCommentAck = function (m) {
  if (!m) return;
  if (!m.ok) { toast(m.msg || '留言失败', '#ff8a6a'); return; }
  Homestead.social.rows = m.rows || Homestead.social.rows;
  Homestead.social.commentCount = m.commentCount || Homestead.social.rows.length;
  Homestead.social.myComment = true;
  const input = document.getElementById('hsSocMsg');
  if (input) { input.value = ''; input.disabled = true; input.placeholder = '今天已留言，明天再来'; }
  const btn = document.getElementById('hsSocSend');
  if (btn) { btn.disabled = true; btn.textContent = '已 留 言'; }
  const socInput = document.getElementById('homeSocText');
  if (socInput) socInput.value = '';
  toast(m.truncated ? '留言已提交（超长部分已截断）' : '留言已提交', '#ffe0a0');
  if (Homestead.open) Homestead.refresh();
};
Homestead.onComments = function (m) {
  if (!m || !m.ok) return;
  Homestead.social = {
    homePid: m.homePid || '',
    likes: m.likes || 0, myLike: !!m.myLike,
    commentCount: m.commentCount || 0,
    rows: m.rows || [], canComment: !!m.canComment
  };
  const num = document.getElementById('hsLikeNum');
  if (num) num.textContent = String(Homestead.social.likes);
  const btn = document.getElementById('hsLikeBtn');
  if (btn && Homestead.social.myLike) { btn.classList.add('on'); btn.disabled = true; }
  if (Homestead.open && (Homestead.tab === 'social' || Homestead.tab === 'overview')) Homestead.refresh();
};
Homestead.onCommentDelete = function (m) {
  if (!m || !m.ok) { if (m && m.msg) toast(m.msg, '#ff8a6a'); return; }
  Homestead.social.rows = m.rows || [];
  Homestead.social.commentCount = m.commentCount || 0;
  toast('留言已删除', '#ffe0a0');
  if (Homestead.open) Homestead.refresh();
};
Homestead.onRank = function (m) {
  if (!m || !m.ok) return;
  Homestead.rank.board = m.board === 'likes' ? 'likes' : 'speed';
  Homestead.rank.rows = m.top || [];
  Homestead.rank.loading = false;
  Homestead.rank.at = Date.now();
  if (Homestead.open && Homestead.tab === 'rank') Homestead.refresh();
};
