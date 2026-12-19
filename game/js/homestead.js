/* p70：家园 P0 客户端
   - 960 弹窗：概览 / 布置（9×9 编辑器）/ 访客 / 奖励
   - 协议：homeGet / homeSaveDraft / homeValidate / homePublish / homeUnpublish
           homeEnter / homeLeave / homeClaim；服务端推送 homeState / homeProgress
   - 访客进入后复用联机地图与回合制战斗，本模块只补家园 HUD 与结算
   所有校验与扣费都在服务端，客户端仅展示与提交布局。 */
const Homestead = {
  open: false, tab: 'overview', home: null, caps: null, wallet: null,
  draft: null, errors: [], budget: null, visits: [], list: [],
  tool: 'monster', tplId: '', monLevel: 1, chestKind: 'gold', chestAmount: 500,
  visit: null, got: { gold: 0, diamond: 0 }, busy: false, saveTimer: 0, locked: false
};

Homestead.MON_COLOR = { 0: '#d8b46a', 1: '#c58cff' };
Homestead.DAY = function () {
  const d = new Date();
  return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
};
/* p73：等级门槛统一走服务端下发的 caps（默认发布 Lv3 / 访问 Lv1），面板直接显示要求与未达标态 */
Homestead.publishNeed = function () { return Math.max(1, Number(Homestead.caps && Homestead.caps.publishLevel) || 3); };
Homestead.visitNeed = function () { return Math.max(1, Number(Homestead.caps && Homestead.caps.visitLevel) || 1); };
Homestead.level = function () {
  const a = typeof MP !== 'undefined' ? Number(MP.level) : 0;
  const b = typeof S !== 'undefined' ? Number(S.level) : 0;
  return Math.max(1, a || b || 1);
};
Homestead.canPublish = function () { return Homestead.level() >= Homestead.publishNeed(); };
Homestead.canVisit = function () { return Homestead.level() >= Homestead.visitNeed(); };
Homestead.lockTip = function () {
  return '布置家园需要 Lv.' + Homestead.publishNeed() + '（当前 Lv.' + Homestead.level() + '），先去单人模式升级';
};

/* ---------- 面板 ---------- */
Homestead.openPanel = function () {
  if (typeof Net === 'undefined' || !Net.connected) { toast('联机未连接，无法打开家园', '#ff8a6a'); return; }
  if (typeof S !== 'undefined' && (!S.started || !S.name)) { toast('先去单人模式创建角色', '#ffb08a'); return; }
  Homestead.open = true;
  Homestead.tab = 'overview';
  Homestead.home = null;
  Homestead.errors = [];
  Net.send({ t: 'homeGet' });
  Homestead.render();
};
Homestead.closePanel = function () {
  Homestead.open = false;
  const mask = document.querySelector('.hs-mask');
  if (mask) mask.remove();
  if (Homestead.locked) { Homestead.locked = false; try { unlockUI(); } catch (e) {} }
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
  const tabs = [['overview', '概 览'], ['edit', '布 置'], ['visit', '访 客'], ['reward', '奖 励']]
    .map(function (t) {
      const need = t[0] === 'edit' && !Homestead.canPublish()
        ? '<i class="hs-tab-need">需 Lv.' + Homestead.publishNeed() + '</i>' : '';
      return '<button class="hs-tab' + (Homestead.tab === t[0] ? ' on' : '') + (need ? ' locked' : '') + '" data-tab="' + t[0] + '">' + t[1] + need + '</button>';
    }).join('');
  mask.innerHTML =
    '<div class="panel modal hs-panel">' +
      '<div class="hs-head">' +
        '<div class="hs-title"><span class="k">HOMESTEAD</span>' +
          '<b>家 园</b><span class="hs-name">' + MP.escName(h ? h.name : '我的家园') + '</span>' +
          '<span class="hs-badge">' + statusText + '</span></div>' +
        '<div class="hs-wallet"><span>金币 <b>' + fmt(w.gold || 0) + '</b></span>' +
          '<span>钻石 <b>' + (w.diamond || 0) + '</b></span></div>' +
        '<button class="hs-close" id="homeClose">×</button>' +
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
      Homestead.refresh();
      if (Homestead.tab === 'edit' && !Homestead.canPublish()) toast(Homestead.lockTip(), '#ffb08a');
      if (Homestead.tab === 'visit') { Net.send({ t: 'homeVisits' }); Net.send({ t: 'homeList' }); }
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
};

/* ---------- 概览 ---------- */
Homestead.previewHTML = function (layout, cols, rows) {
  const spawn = (layout && layout.spawn) || { x: 4, y: 7 };
  const exit = (layout && layout.exit) || { x: 4, y: 1 };
  const marks = {};
  for (const m of (layout && layout.monsters) || []) marks[m.x + ',' + m.y] = '<i class="hc-mon">凶</i>';
  for (const t of (layout && layout.traps) || []) marks[t.x + ',' + t.y] = '<i class="hc-trap">陷</i>';
  for (const r of (layout && layout.rewards) || []) {
    marks[r.x + ',' + r.y] = '<i class="hc-' + (r.kind === 'diamond' ? 'dia' : 'gold') + '">' + (r.kind === 'diamond' ? '钻' : '金') + '</i>';
  }
  let html = '';
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const edge = x === 0 || y === 0 || x === cols - 1 || y === rows - 1;
      let cls = 'hs-cell' + (edge ? ' wall' : '');
      let inner = '';
      if (x === spawn.x && y === spawn.y) { cls += ' spawn'; inner = '生'; }
      else if (x === exit.x && y === exit.y) { cls += ' exit'; inner = '出'; }
      else if (marks[x + ',' + y]) inner = marks[x + ',' + y];
      html += '<div class="' + cls + '" data-x="' + x + '" data-y="' + y + '">' + inner + '</div>';
    }
  }
  return html;
};
Homestead.overviewHTML = function () {
  const h = Homestead.home, caps = Homestead.caps;
  if (!h) return '<div class="hs-empty">正在读取家园…</div>';
  const lay = h.draft || { monsters: [], traps: [], rewards: [] };
  const lv = h.level || MP.level || 1;
  const esc = h.escrow || {};
  const counts = h.counts || { monsters: 0, traps: 0, rewards: 0 };
  const status = h.status === 'published'
    ? '<span class="ok">已发布 · 访客可进入</span>'
    : h.status === 'disabled' ? '<span class="bad">已下架 · 剩余托管已退回</span>'
      : '<span class="warn">草稿 · 发布后访客才可进入</span>';
  const pub = h.status === 'published'
    ? '<button class="btn gold" id="homePreview">预 演 家 园</button>'
    : (Homestead.canPublish()
      ? '<button class="btn gold" id="homeGoEdit">去 布 置</button>'
      : '<button class="btn gold" id="homeGoEdit" disabled>布 置 需 Lv.' + Homestead.publishNeed() + '</button>');
  const gate = '<div class="hs-gate' + (Homestead.canPublish() ? ' ok' : ' bad') + '">' +
    (Homestead.canPublish()
      ? '布置已解锁 · 发布需 Lv.' + Homestead.publishNeed() + ' · 进入他人家园需 Lv.' + Homestead.visitNeed()
      : '布置与发布需要 Lv.' + Homestead.publishNeed() + '（当前 Lv.' + Homestead.level() + '）· 先去单人模式升级') +
    '</div>';
  return '<div class="hs-overview">' +
      '<div class="hs-ov-left"><div class="hs-grid view">' + Homestead.previewHTML(lay, caps.cols, caps.rows) + '</div></div>' +
      '<div class="hs-ov-right">' +
        '<div class="hs-kv"><span>家园状态</span><b>' + status + '</b></div>' +
        '<div class="hs-kv"><span>园主等级</span><b>Lv.' + lv + '</b></div>' +
        '<div class="hs-kv"><span>怪物 / 机关 / 宝箱</span><b>' + counts.monsters + ' · ' + counts.traps + ' · ' + counts.rewards + '</b></div>' +
        '<div class="hs-kv"><span>怪物点数</span><b>' + Homestead.usedPoints(lay) + ' / ' + (h.budgetPoints || 0) + '</b></div>' +
        '<div class="hs-kv"><span>托管奖励</span><b class="gold-text">金币 ' + fmt(esc.remainingGold || 0) + ' · 钻石 ' + (esc.remainingDiamond || 0) + '</b></div>' +
        '<div class="hs-kv"><span>访客 / 通关 / 领取</span><b>' + (h.stats.visitsTotal || 0) + ' · ' + (h.stats.clearsTotal || 0) + ' · ' + (h.stats.claimsTotal || 0) + '</b></div>' +
        '<div class="hs-note">通关规则：击败全部怪物后才能领取通关宝箱；奖励由园主发布时预先托管，领取只做转移。</div>' +
        gate +
        '<div class="hs-ov-btns">' + pub +
          '<button class="btn" id="homeBrowse">去 逛 逛</button></div>' +
      '</div>' +
    '</div>';
};

/* ---------- 布置 ---------- */
Homestead.usedPoints = function (lay) {
  let n = 0;
  for (const m of (lay && lay.monsters) || []) n += 10 + 2 * (m.level || 1) + 20 * (m.tier || 0);
  return n;
};
Homestead.editHTML = function () {
  const h = Homestead.home, caps = Homestead.caps;
  if (!h) return '<div class="hs-empty">正在读取家园…</div>';
  const lay = Homestead.draft || { monsters: [], traps: [], rewards: [] };
  const maxMon = h.maxMonsters || 3, maxTrap = h.maxTraps || 1;
  const gold = (lay.rewards || []).filter(function (r) { return r.kind === 'gold'; }).reduce(function (a, r) { return a + r.amount; }, 0);
  const dia = (lay.rewards || []).filter(function (r) { return r.kind === 'diamond'; }).reduce(function (a, r) { return a + r.amount; }, 0);
  const used = Homestead.usedPoints(lay);
  const budget = h.budgetPoints || 0;
  const tools = [['monster', '怪 物'], ['trap', '陷 阱'], ['reward', '宝 箱'], ['erase', '橡 皮'], ['clear', '清 空']]
    .map(function (t) {
      return '<button class="hs-tool' + (Homestead.tool === t[0] ? ' on' : '') + '" data-tool="' + t[0] + '">' + t[1] + '</button>';
    }).join('');
  const monOpts = (caps.monsters || []).map(function (m) {
    return '<option value="' + m.tplId + '"' + (Homestead.tplId === m.tplId ? ' selected' : '') + '>' +
      m.name + ' · ' + (m.tier ? '精英' : '普通') + '</option>';
  }).join('');
  const maxLv = Math.min(60, (h.level || 1) + 5);
  const errs = Homestead.errors.length
    ? '<div class="hs-errors">' + Homestead.errors.slice(0, 6).map(function (e) {
      return '<span>' + MP.escName(e.msg || e.code) + '</span>';
    }).join('') + '</div>' : '';
  /* p73：未达发布等级时锁定编辑器，并直接展示门槛 */
  const locked = !Homestead.canPublish();
  const gate = '<div class="hs-gate' + (locked ? ' bad' : ' ok') + '">' +
    (locked
      ? '布置需要 Lv.' + Homestead.publishNeed() + '（当前 Lv.' + Homestead.level() + '）· 去单人模式升级后再来布置'
      : '布置已解锁 · 发布家园需 Lv.' + Homestead.publishNeed() + '（当前 Lv.' + Homestead.level() + '）') +
    '</div>';
  return '<div class="home-edit">' +
      gate +
      '<div class="hs-toolbar">' + tools + '</div>' +
      '<div class="hs-toolcfg">' +
        (Homestead.tool === 'monster'
          ? '<label>怪物 <select id="homeTpl">' + monOpts + '</select></label>' +
            '<label>等级 <input id="homeMonLv" type="number" min="1" max="' + maxLv + '" value="' + Homestead.monLevel + '"> <em>上限 ' + maxLv + '</em></label>'
          : Homestead.tool === 'reward'
            ? '<label>类型 <select id="homeChestKind"><option value="gold"' + (Homestead.chestKind === 'gold' ? ' selected' : '') + '>金币</option>' +
              '<option value="diamond"' + (Homestead.chestKind === 'diamond' ? ' selected' : '') + '>钻石</option></select></label>' +
              '<label>数量 <input id="homeChestAmt" type="number" min="1" max="' + (Homestead.chestKind === 'diamond' ? 20 : 5000) + '" value="' + Homestead.chestAmount + '"></label>'
            : '<label class="home-tip">点击格子放置 / 移除；出生点与出口固定。</label>') +
      '</div>' +
      '<div class="hs-grid edit' + (locked ? ' locked' : '') + '" id="homeGrid">' + Homestead.previewHTML(lay, caps.cols, caps.rows) + '</div>' +
      '<div class="hs-budget">' +
        '<span' + (used > budget ? ' class="bad"' : '') + '>怪物点数 <b>' + used + ' / ' + budget + '</b></span>' +
        '<span' + ((lay.monsters || []).length > maxMon ? ' class="bad"' : '') + '>怪物 <b>' + (lay.monsters || []).length + ' / ' + maxMon + '</b></span>' +
        '<span' + ((lay.traps || []).length > maxTrap ? ' class="bad"' : '') + '>机关 <b>' + (lay.traps || []).length + ' / ' + maxTrap + '</b></span>' +
        '<span' + ((lay.rewards || []).length > 6 ? ' class="bad"' : '') + '>宝箱 <b>' + (lay.rewards || []).length + ' / 6</b></span>' +
        '<span' + (gold > 50000 ? ' class="bad"' : '') + '>金币池 <b>' + fmt(gold) + ' / 50,000</b></span>' +
        '<span' + (dia > 200 ? ' class="bad"' : '') + '>钻石池 <b>' + dia + ' / 200</b></span>' +
      '</div>' + errs +
      '<div class="hs-note">怪物与机关数量按园主等级解锁；发布时会从钱包扣除奖励总额并托管，下架退回剩余。</div>' +
    '</div>';
};

/* ---------- 访客 / 奖励 ---------- */
Homestead.visitHTML = function () {
  const rows = Homestead.visits.length
    ? Homestead.visits.map(function (v) {
      return '<div class="hs-vrow"><span class="vn">' + MP.escName(v.visitorName || '旅人') + '</span>' +
        '<span class="vt">' + Homestead.time(v.at) + '</span>' +
        '<span class="vr ' + (v.result === 'cleared' ? 'ok' : '') + '">' +
          (v.result === 'cleared' ? '通关' : v.result === 'left' ? '离开' : v.result === 'expired' ? '过期' : '进行中') +
          ' · ' + (v.killed || 0) + '/' + (v.total || 0) + '</span>' +
        '<span class="vg">' + (v.reward && v.reward.gold ? '金币 +' + fmt(v.reward.gold) : '') +
          (v.reward && v.reward.diamond ? ' 钻石 +' + v.reward.diamond : '') +
          (!(v.reward && (v.reward.gold || v.reward.diamond)) ? '—' : '') + '</span></div>';
    }).join('')
    : '<div class="hs-empty">还没有访客。发布家园后，其他玩家通关会出现在这里。</div>';
  const canVisit = Homestead.canVisit();
  const list = Homestead.list.length
    ? Homestead.list.map(function (x) {
      return '<div class="hs-lrow"><div class="hl-name">' + MP.escName(x.name) + '<em>园主 ' + MP.escName(x.ownerName) + ' · Lv.' + x.level + '</em></div>' +
        '<div class="hl-meta">怪物 ' + x.monsters + ' · 宝箱 ' + x.rewards + ' · 待领金币 ' + fmt(x.gold) + ' · 钻石 ' + x.diamond + '</div>' +
        '<button class="btn gold small" data-enter="' + x.pid + '"' + (canVisit ? '' : ' disabled') + '>' +
          (canVisit ? '进 入' : '需 Lv.' + Homestead.visitNeed()) + '</button></div>';
    }).join('')
    : '<div class="hs-empty">暂时没有已发布的家园，先去发布一个吧。</div>';
  return '<div class="home-visitwrap">' +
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
  const lay = h.draft || {};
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
Homestead.bodyHTML = function () {
  if (!Homestead.home) return '<div class="hs-empty">正在读取家园…</div>';
  if (Homestead.tab === 'edit') return Homestead.editHTML();
  if (Homestead.tab === 'visit') return Homestead.visitHTML();
  if (Homestead.tab === 'reward') return Homestead.rewardHTML();
  return Homestead.overviewHTML();
};
Homestead.footHTML = function () {
  const h = Homestead.home;
  if (!h) return '<span class="hs-foot-tip">连接中…</span>';
  if (Homestead.tab === 'edit') {
    const locked = !Homestead.canPublish();
    return '<div class="hs-foot-btns">' +
      '<button class="btn ghost" id="homeReset">重 置</button>' +
      '<button class="btn" id="homeValidate">校 验</button>' +
      '<button class="btn gold" id="homePublish"' + (locked ? ' disabled title="需要 Lv.' + Homestead.publishNeed() + '"' : '') + '>' +
        (locked ? '发 布 · 需 Lv.' + Homestead.publishNeed() : '发 布') + '</button>' +
      '</div>';
  }
  if (Homestead.tab === 'reward') {
    return '<div class="hs-foot-btns">' +
      '<button class="btn ghost" id="homeUnpublish"' + (h.status === 'published' ? '' : ' disabled') + '>下 架 退 回</button>' +
      '</div>';
  }
  return '<span class="hs-foot-tip">通关宝箱需击败全部怪物后才能领取 · 每日领取有上限</span>';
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
  const grid = mask.querySelector('#homeGrid');
  if (grid) {
    grid.querySelectorAll('.hs-cell').forEach(function (cell) {
      cell.onclick = function () { Homestead.place(parseInt(cell.dataset.x, 10), parseInt(cell.dataset.y, 10)); };
    });
  }
  mask.querySelectorAll('.hs-tool').forEach(function (b) {
    b.onclick = function () { Audio2.click(); Homestead.tool = b.dataset.tool; if (b.dataset.tool === 'clear') Homestead.clearAll(); else Homestead.refresh(); };
  });
  const tpl = mask.querySelector('#homeTpl');
  if (tpl) tpl.onchange = function () { Homestead.tplId = tpl.value; };
  const mlv = mask.querySelector('#homeMonLv');
  if (mlv) mlv.onchange = function () { Homestead.monLevel = Math.max(1, Math.round(Number(mlv.value) || 1)); };
  const ck = mask.querySelector('#homeChestKind');
  if (ck) ck.onchange = function () {
    Homestead.chestKind = ck.value === 'diamond' ? 'diamond' : 'gold';
    Homestead.chestAmount = Homestead.chestKind === 'diamond' ? 5 : 500;
    Homestead.refresh();
  };
  const ca = mask.querySelector('#homeChestAmt');
  if (ca) ca.onchange = function () { Homestead.chestAmount = Math.max(1, Math.round(Number(ca.value) || 1)); };
  const goEdit = mask.querySelector('#homeGoEdit');
  if (goEdit) goEdit.onclick = function () { Audio2.click(); Homestead.tab = 'edit'; Homestead.refresh(); };
  const preview = mask.querySelector('#homePreview');
  if (preview) preview.onclick = function () { Audio2.click(); Homestead.enterHome(Homestead.home.pid); };
  const browse = mask.querySelector('#homeBrowse');
  if (browse) browse.onclick = function () {
    Audio2.click(); Homestead.tab = 'visit'; Homestead.refresh();
    Net.send({ t: 'homeVisits' }); Net.send({ t: 'homeList' });
  };
  const reload = mask.querySelector('#homeReload');
  if (reload) reload.onclick = function () { Audio2.click(); Net.send({ t: 'homeList' }); Net.send({ t: 'homeVisits' }); };
  mask.querySelectorAll('[data-enter]').forEach(function (b) {
    b.onclick = function () { Audio2.click(); Homestead.enterHome(b.dataset.enter); };
  });
  const reset = mask.querySelector('#homeReset');
  if (reset) reset.onclick = function () { Audio2.click(); Homestead.clearAll(true); };
  const val = mask.querySelector('#homeValidate');
  if (val) val.onclick = function () { Homestead.validate(); };
  const pub = mask.querySelector('#homePublish');
  if (pub) pub.onclick = function () { Homestead.publish(); };
  const unpub = mask.querySelector('#homeUnpublish');
  if (unpub) unpub.onclick = function () { Homestead.unpublish(); };
};

Homestead.draftOf = function () {
  const h = Homestead.home;
  if (!h) return null;
  if (!Homestead.draft) {
    const d = h.draft || {};
    Homestead.draft = {
      spawn: d.spawn || { x: 4, y: 7 }, exit: d.exit || { x: 4, y: 1 },
      monsters: (d.monsters || []).map(function (m) { return Object.assign({}, m); }),
      traps: (d.traps || []).map(function (t) { return Object.assign({}, t); }),
      rewards: (d.rewards || []).map(function (r) { return Object.assign({}, r); })
    };
  }
  return Homestead.draft;
};
Homestead.occupied = function (x, y) {
  const lay = Homestead.draftOf();
  if (!lay) return null;
  if (lay.spawn && lay.spawn.x === x && lay.spawn.y === y) return { kind: 'spawn' };
  if (lay.exit && lay.exit.x === x && lay.exit.y === y) return { kind: 'exit' };
  let i = lay.monsters.findIndex(function (m) { return m.x === x && m.y === y; });
  if (i >= 0) return { kind: 'monster', i: i };
  i = lay.traps.findIndex(function (t) { return t.x === x && t.y === y; });
  if (i >= 0) return { kind: 'trap', i: i };
  i = lay.rewards.findIndex(function (r) { return r.x === x && r.y === y; });
  if (i >= 0) return { kind: 'reward', i: i };
  return null;
};
Homestead.place = function (x, y) {
  /* p73：未达发布等级禁止布置，点击即提示去升级 */
  if (!Homestead.canPublish()) { toast(Homestead.lockTip(), '#ff8a6a'); return; }
  const lay = Homestead.draftOf();
  const h = Homestead.home;
  if (!lay || !h) return;
  if (x <= 0 || y <= 0 || x >= 8 || y >= 8) { toast('边界是墙，不能放置', '#ffb08a'); return; }
  const cur = Homestead.occupied(x, y);
  if (Homestead.tool === 'erase') {
    if (!cur || cur.kind === 'spawn' || cur.kind === 'exit') return;
    Homestead.removeAt(cur);
    Homestead.edited();
    return;
  }
  if (cur) {
    if (cur.kind === 'spawn' || cur.kind === 'exit') { toast('出生点 / 出口不能占用', '#ffb08a'); return; }
    toast('这一格已经有物件，先用橡皮移除', '#ffb08a');
    return;
  }
  if (Homestead.tool === 'monster') {
    if ((lay.monsters || []).length >= (h.maxMonsters || 3)) {
      toast('怪物数量已达上限 ' + (h.maxMonsters || 3) + ' 只，升级后解锁更多', '#ffb08a'); return;
    }
    const caps = Homestead.caps || {};
    const tpl = (caps.monsters || []).find(function (m) { return m.tplId === Homestead.tplId; });
    const tplId = (tpl && tpl.tplId) || ((caps.monsters || [])[0] || {}).tplId || 'n0';
    const maxLv = Math.min(60, (h.level || 1) + 5);
    const level = Math.max(1, Math.min(maxLv, Homestead.monLevel || 1));
    lay.monsters.push({ x: x, y: y, tplId: tplId, level: level, tier: (tpl && tpl.tier) || 0 });
    Audio2.beep && Audio2.beep(420, 0.05, 'square', 0.05);
  } else if (Homestead.tool === 'trap') {
    if ((lay.traps || []).length >= (h.maxTraps || 1)) {
      toast('机关数量已达上限 ' + (h.maxTraps || 1) + ' 个，升级后解锁更多', '#ffb08a'); return;
    }
    lay.traps.push({ x: x, y: y });
  } else if (Homestead.tool === 'reward') {
    if ((lay.rewards || []).length >= 6) { toast('通关宝箱最多 6 个', '#ffb08a'); return; }
    const kind = Homestead.chestKind === 'diamond' ? 'diamond' : 'gold';
    const max = kind === 'diamond' ? 20 : 5000;
    const amount = Math.max(1, Math.min(max, Math.round(Homestead.chestAmount || 1)));
    lay.rewards.push({ x: x, y: y, kind: kind, amount: amount });
  }
  Homestead.edited();
};
Homestead.removeAt = function (cur) {
  const lay = Homestead.draftOf();
  if (cur.kind === 'monster') lay.monsters.splice(cur.i, 1);
  else if (cur.kind === 'trap') lay.traps.splice(cur.i, 1);
  else if (cur.kind === 'reward') lay.rewards.splice(cur.i, 1);
  Audio2.beep && Audio2.beep(220, 0.05, 'square', 0.05);
};
Homestead.clearAll = function (confirmFirst) {
  const doClear = function () {
    Homestead.draft = { spawn: { x: 4, y: 7 }, exit: { x: 4, y: 1 }, monsters: [], traps: [], rewards: [] };
    Homestead.errors = [];
    Homestead.edited();
  };
  if (confirmFirst) {
    Screens.confirm({
      title: '清空布置', sub: '只清空草稿，已发布版本不受影响',
      body: '<div style="text-align:center;font-size:26px;color:#e8d8bd">确定移除所有怪物、机关与宝箱吗？</div>',
      ok: '清 空', cancel: '取 消',
      onOk: doClear
    });
    return;
  }
  doClear();
};
Homestead.edited = function () {
  Homestead.refresh();
  Homestead.errors = [];
  if (Homestead.saveTimer) clearTimeout(Homestead.saveTimer);
  Homestead.saveTimer = setTimeout(function () {
    Homestead.saveTimer = 0;
    if (!Homestead.draft) return;
    Net.send({ t: 'homeSaveDraft', layout: Homestead.draft });
  }, 1200);
};

/* ---------- 校验 / 发布 / 下架 ---------- */
Homestead.validate = function (silent) {
  if (!Homestead.draft) return;
  Homestead.busy = true;
  Net.send({ t: 'homeValidate', layout: Homestead.draft });
  if (silent) toast('正在校验布局…', '#ffe0a0');
};
Homestead.publish = function () {
  if (!Homestead.canPublish()) { toast(Homestead.lockTip(), '#ff8a6a'); return; }
  const lay = Homestead.draftOf();
  if (!lay) return;
  const gold = lay.rewards.filter(function (r) { return r.kind === 'gold'; }).reduce(function (a, r) { return a + r.amount; }, 0);
  const dia = lay.rewards.filter(function (r) { return r.kind === 'diamond'; }).reduce(function (a, r) { return a + r.amount; }, 0);
  if (!lay.monsters.length || !lay.rewards.length) { Homestead.validate(true); return; }
  Screens.confirm({
    title: '发 布 家 园',
    sub: '发布后会从钱包扣除奖励并托管',
    body: '<div style="text-align:center;font-size:26px;line-height:1.9;color:#e8d8bd">' +
      '怪物 ' + lay.monsters.length + ' 只 · 机关 ' + lay.traps.length + ' 个 · 宝箱 ' + lay.rewards.length + ' 个<br>' +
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
  /* p73：进入他人家园按服务端门槛校验（自己的家园预演不受限） */
  if (String(homePid) !== String(MP.pid) && !Homestead.canVisit()) {
    toast('进入他人家园需要 Lv.' + Homestead.visitNeed() + '（当前 Lv.' + Homestead.level() + '）', '#ff8a6a');
    return;
  }
  if (Homestead.busy) return;
  Homestead.busy = true;
  Homestead.got = { gold: 0, diamond: 0 };
  try { sessionStorage.setItem('qm_home_pid', String(homePid)); } catch (e) {}
  Net.send({ t: 'homeEnter', homePid: homePid });
  setTimeout(function () { Homestead.busy = false; }, 2500);
};
Homestead.leaveVisit = function () {
  const left = Object.values(MP.monHP || {}).filter(function (m) { return !m.dead; }).length;
  const go = function () {
    /* p70：先清掉自动重连标记，避免回大厅时又被拉回家园 */
    try { sessionStorage.removeItem('qm_home_pid'); } catch (e) {}
    MP._homeReconnect = false;
    Net.send({ t: 'homeLeave' });
  };
  if (left > 0) {
    Screens.confirm({
      title: '离 开 家 园', sub: '还有 ' + left + ' 只怪物未击败',
      body: '<div style="text-align:center;font-size:26px;line-height:1.8;color:#e8d8bd">现在离开不会丢失进度，<br>今日再次进入可以继续挑战。</div>',
      ok: '离 开', cancel: '继续挑战', onOk: go
    });
  } else go();
};
Homestead.visitHud = function () {
  const old = document.querySelector('.hs-hud');
  if (old) old.remove();
  if (!MP.home || !MP.active) return;
  const hud = el('div', 'hs-hud');
  hud.innerHTML =
    '<div class="hh-left"><span class="hh-k">HOMESTEAD</span>' +
      '<b>' + MP.escName((MP.home.ownerName || '旅人') + '的家园') + '</b>' +
      (MP.home.preview ? '<em class="hh-pre">预演 · 无奖励</em>' : '') +
    '</div>' +
    '<div class="hh-prog" id="hhProg"></div>' +
    '<button class="hh-exit" id="hhExit">离 开 家 园</button>';
  document.getElementById('ui').appendChild(hud);
  hud.querySelector('#hhExit').onclick = function (e) { e.stopPropagation(); Audio2.click(); Homestead.leaveVisit(); };
  Homestead.updateHud();
};
Homestead.updateHud = function () {
  const node = document.querySelector('#hhProg');
  if (!node) return;
  const total = Object.keys(MP.monHP || {}).length;
  const dead = Object.values(MP.monHP || {}).filter(function (m) { return m.dead; }).length;
  const p = Homestead.visit && Homestead.visit.progress ? Homestead.visit.progress : null;
  const killed = p ? p.killed : dead;
  const all = p ? p.total : total;
  const rewards = p && p.rewards ? p.rewards : [];
  const claimed = rewards.filter(function (r) { return r.claimed; }).length;
  node.innerHTML = '已击败 <b>' + killed + ' / ' + all + '</b> · 宝箱 <b>' + claimed + ' / ' + rewards.length + '</b>' +
    (killed >= all && all > 0 ? '<em class="ok">已清怪 · 可领取</em>' : '<em>清怪后可领取</em>');
};
Homestead.settle = function (progress, result) {
  const p = progress || (Homestead.visit && Homestead.visit.progress) || {};
  const rewards = p.rewards || [];
  const claimed = rewards.filter(function (r) { return r.claimed; });
  const mask = el('div', 'modal-mask hs-settle-mask show');
  mask.innerHTML =
    '<div class="panel modal hs-settle-panel">' +
      '<div class="hs-kicker">HOMESTEAD · RESULT</div>' +
      '<div class="hs-title gold-text">' + (result === 'cleared' || p.cleared ? '通 关 结 算' : '家 园 结 束') + '</div>' +
      '<div class="hs-rows">' +
        '<div class="hs-row"><span>击败怪物</span><b>' + (p.killed || 0) + ' / ' + (p.total || 0) + '</b></div>' +
        '<div class="hs-row"><span>领取宝箱</span><b>' + claimed.length + ' / ' + rewards.length + '</b></div>' +
        '<div class="hs-row"><span>本次获得</span><b class="gold-text">金币 ' + fmt(Homestead.got.gold || 0) + ' · 钻石 ' + (Homestead.got.diamond || 0) + '</b></div>' +
      '</div>' +
      '<div class="hs-note">' + (p.cleared ? '奖励已进入服务端钱包；同一家园每天只能领取一轮。' : '未清完的怪物进度会保留，今日可再次进入继续挑战。') + '</div>' +
      '<div class="hs-btns">' +
        '<button class="btn ghost" id="hsHall">返 回 大 厅</button>' +
        '<button class="btn gold" id="hsMore">再 逛 一 家</button>' +
      '</div>' +
    '</div>';
  document.getElementById('ui').appendChild(mask);
  lockUI();
  const close = function () { mask.remove(); unlockUI(); };
  mask.querySelector('#hsHall').onclick = function () { Audio2.click(); close(); if (MP.mode === 'hall') MP.renderHall(); else Screens.home(); };
  mask.querySelector('#hsMore').onclick = function () {
    Audio2.click(); close();
    Homestead.open = true; Homestead.tab = 'visit';
    Net.send({ t: 'homeGet' }); Net.send({ t: 'homeVisits' }); Net.send({ t: 'homeList' });
    Homestead.render();
  };
};

/* ---------- 协议 ---------- */
Homestead.onState = function (m) {
  if (!m || !m.ok) return;
  Homestead.home = m.home;
  Homestead.caps = m.caps;
  Homestead.wallet = m.wallet;
  Homestead.draft = null;
  if (Homestead.open) {
    if (m.mine && Homestead.home && Homestead.home.draft) Homestead.draft = Homestead.home.draft;
    Homestead.render();
    if (Homestead.tab === 'visit') { Net.send({ t: 'homeVisits' }); Net.send({ t: 'homeList' }); }
  }
};
Homestead.onDraftAck = function (m) {
  if (!m || !m.ok) return;
  Homestead.budget = m.budget;
  if (m.draft) Homestead.draft = m.draft;
  if (m.errors && m.errors.length) Homestead.errors = m.errors;
};
Homestead.onValidateAck = function (m) {
  if (!m) return;
  Homestead.busy = false;
  Homestead.errors = (m.errors || []).slice();
  Homestead.budget = m.budget || Homestead.budget;
  if (Homestead.open) Homestead.refresh();
  if (m.ok) toast('布局校验通过 · 可以发布', '#7fe0b0');
  else toast('布局校验未通过：' + ((m.errors && m.errors[0] && m.errors[0].msg) || '请检查布置'), '#ff8a6a');
};
Homestead.onPublishAck = function (m) {
  if (!m) return;
  if (!m.ok) { toast(m.msg || '发布失败', '#ff8a6a'); return; }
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
    try { sessionStorage.removeItem('qm_home_pid'); } catch (e) {}
    return;
  }
  Homestead.visit = { visitId: m.visitId, homePid: m.homePid, preview: m.preview, progress: m.progress };
  Homestead.got = { gold: 0, diamond: 0 };
  Homestead.closePanel();
  toast((m.preview ? '预演自己的家园' : '进入 ' + (m.ownerName || '旅人') + ' 的家园') + ' · 点击怪物开战', '#ffe0a0');
};
Homestead.onProgress = function (m) {
  if (!m) return;
  /* p70：重连后没有 enterAck 也能凭进度消息恢复访客状态 */
  if (!Homestead.visit && MP.home) {
    Homestead.visit = { visitId: MP.home.visitId, homePid: MP.home.ownerPid, preview: MP.home.preview, progress: null };
  }
  if (Homestead.visit) Homestead.visit.progress = m;
  Homestead.updateHud();
  if (MP.home) MP.home.progress = m;
};
Homestead.onClaimAck = function (m) {
  if (!m) return;
  if (!m.ok) { toast(m.msg || '领取失败', '#ff8a6a'); return; }
  const r = m.reward || {};
  if (r.kind === 'diamond') Homestead.got.diamond += r.amount || 0;
  else Homestead.got.gold += r.amount || 0;
  toast('领取成功 · ' + (r.kind === 'diamond' ? '钻石 +' + r.amount : '金币 +' + fmt(r.amount)) +
    (r.capped ? '（今日上限，只发剩余额度）' : ''), '#ffe0a0');
  if (m.wallet) { Homestead.wallet = m.wallet; MP.applyWallet(Object.assign({ t: 'walletState' }, m.wallet)); }
  if (m.progress) Homestead.onProgress(m.progress);
  if (Homestead.open) Homestead.refresh();
};
Homestead.onLeft = function (m) {
  const progress = (m && m.progress) || (Homestead.visit && Homestead.visit.progress) || {};
  Homestead.visit = null;
  try { sessionStorage.removeItem('qm_home_pid'); } catch (e) {}
  const hud = document.querySelector('.hs-hud');
  if (hud) hud.remove();
  Homestead.settle(progress, m && m.result);
};
Homestead.onVisits = function (m) {
  if (!m || !m.ok) return;
  Homestead.visits = m.rows || [];
  if (Homestead.open && Homestead.tab === 'visit') Homestead.refresh();
};
Homestead.onList = function (m) {
  if (!m || !m.ok) return;
  Homestead.list = m.rows || [];
  if (Homestead.open && Homestead.tab === 'visit') Homestead.refresh();
};
Homestead.onTrap = function (m) {
  if (!m) return;
  toast('触发机关 · 受到 ' + (m.dmg || 0) + ' 点伤害', '#ff9b6a');
  if (typeof S !== 'undefined' && m.hp > 0) { S.hp = m.hp; if (typeof updateHUD === 'function') updateHUD(); }
};
