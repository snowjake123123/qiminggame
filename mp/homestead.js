/* p70：家园（Homestead）P0
   - 每个账号一个 9×9 家园，首次访问生成默认空地
   - 园主布置怪物 / 陷阱 / 通关宝箱，服务端校验连通性、预算、数量与等级
   - 发布时从园主服务端钱包扣除奖励并托管；访客通关后领取只做转移，系统不增发
   - 每日次数与收益上限全部服务端校验；家园、访客与流水落盘，重连保持
   本模块只处理数据与事务，地图/战斗复用 hall.Floor + teambattle。 */
const crypto = require('crypto');
const store = require('./store');
const G = require('./gamedata');
const leveling = require('./leveling');

const COLS = 9, ROWS = 9;
const SPAWN = { x: 4, y: 7 };
const EXIT = { x: 4, y: 1 };

function envInt(name, def) {
  const n = parseInt(process.env[name] || '', 10);
  return Number.isFinite(n) ? n : def;
}
/* p73：新号 Lv1 也能体验家园，默认门槛降到发布 Lv3 / 访问 Lv1（环境变量仍可覆盖） */
const PUBLISH_LEVEL = envInt('QM_HOME_PUBLISH_LEVEL', 3);
const VISIT_LEVEL = envInt('QM_HOME_VISIT_LEVEL', 1);
const MAX_REWARDS = 6;
const CHEST_GOLD_MAX = 5000;
const CHEST_DIAMOND_MAX = 20;
const POOL_GOLD_MAX = 50000;
const POOL_DIAMOND_MAX = 200;
const VISITS_PER_DAY = 3;
const DAILY_GOLD = 10000;
const DAILY_DIAMOND = 50;
const HOME_VISITORS_PER_DAY = 50;
const PUBLISH_COOLDOWN_MS = 60000;
const VISIT_EXPIRE_MS = 2 * 3600 * 1000;

function int(v) { return Math.round(Number(v) || 0); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function today() {
  const d = new Date();
  return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
}
function err(code, msg, extra) { return Object.assign({ ok: false, code: code, msg: msg }, extra || {}); }

/* 等级解锁：怪物与陷阱数量随园主等级提升 */
function maxMonsters(level) {
  return clamp(3 + Math.floor((Math.max(1, int(level)) - PUBLISH_LEVEL) / 10), 3, 8);
}
function maxTraps(level) {
  return clamp(1 + Math.floor((Math.max(1, int(level)) - PUBLISH_LEVEL) / 15), 1, 3);
}
function monsterCost(level, tier) {
  return 10 + 2 * clamp(int(level), 1, 60) + 20 * clamp(int(tier), 0, 1);
}
function monsterBudget(prof) {
  const floor = clamp(int(prof && prof.maxFloor) || 1, 1, 100);
  return Math.min(400, 40 + 4 * floor);
}

function defaultLayout() {
  return {
    spawn: { x: SPAWN.x, y: SPAWN.y },
    exit: { x: EXIT.x, y: EXIT.y },
    monsters: [], traps: [], rewards: []
  };
}
function cloneLayout(l) {
  return JSON.parse(JSON.stringify(l || defaultLayout()));
}
function hashLayout(layout, ownerLevel) {
  const body = {
    spawn: layout.spawn, exit: layout.exit,
    monsters: (layout.monsters || []).map(m => [m.id, m.x, m.y, m.tplId, m.level]),
    traps: (layout.traps || []).map(t => [t.id, t.x, t.y]),
    rewards: (layout.rewards || []).map(r => [r.id, r.x, r.y, r.kind, r.amount]),
    lv: int(ownerLevel)
  };
  return crypto.createHash('sha1').update(JSON.stringify(body)).digest('hex').slice(0, 16);
}

/* ---------- 布局规范化与校验 ---------- */
function normalize(raw, ownerLevel, opt) {
  opt = opt || {};
  const src = (raw && typeof raw === 'object') ? raw : {};
  const errors = [];
  const maxMon = maxMonsters(ownerLevel);
  const maxTrap = maxTraps(ownerLevel);
  const budget = monsterBudget(store.profile(opt.pid || ''));
  const used = { x: {} };
  const key = (x, y) => x + ',' + y;
  const layout = defaultLayout();
  const takeCell = (x, y, field) => {
    if (!(x >= 1 && x <= COLS - 2 && y >= 1 && y <= ROWS - 2)) {
      errors.push({ field: field, code: 'OUT_OF_BOUNDS', msg: '位置超出家园范围' });
      return false;
    }
    if ((x === SPAWN.x && y === SPAWN.y) || (x === EXIT.x && y === EXIT.y)) {
      errors.push({ field: field, code: 'CELL_RESERVED', msg: '出生点 / 出口不能放置物件' });
      return false;
    }
    if (used.x[key(x, y)]) {
      errors.push({ field: field, code: 'CELL_TAKEN', msg: '同一格不能放置多个物件' });
      return false;
    }
    used.x[key(x, y)] = 1;
    return true;
  };

  const mons = Array.isArray(src.monsters) ? src.monsters.slice(0, 40) : [];
  if (mons.length > maxMon) {
    errors.push({ field: 'monsters', code: 'OVER_COUNT', msg: '怪物数量超出上限 ' + maxMon + ' 只（当前 ' + mons.length + '）' });
  }
  let mIdx = 0;
  let points = 0;
  for (const m of mons) {
    if (mIdx >= maxMon) break;
    const x = int(m && m.x), y = int(m && m.y);
    const field = 'monsters[' + mIdx + ']';
    if (!takeCell(x, y, field)) continue;
    const tpl = G.homeTemplate(m && m.tplId);
    if (!tpl) { errors.push({ field: field, code: 'MONSTER_INVALID', msg: '怪物模板不存在' }); continue; }
    const cap = Math.min(60, int(ownerLevel) + 5);
    const level = clamp(int(m && m.level) || 1, 1, cap);
    if (int(m && m.level) > cap) {
      errors.push({ field: field, code: 'MONSTER_LEVEL', msg: '怪物等级不能超过 ' + cap });
      continue;
    }
    mIdx++;
    m.id = 'hm' + mIdx;
    points += monsterCost(level, tpl.tier);
    layout.monsters.push({ id: 'hm' + mIdx, x: x, y: y, tplId: tpl.tplId, level: level, tier: tpl.tier });
  }
  if (opt.publish) {
    if (layout.monsters.length < 3) errors.push({ field: 'monsters', code: 'MONSTER_COUNT', msg: '至少放置 3 只怪物' });
    if (points > budget) errors.push({ field: 'budget', code: 'OVER_BUDGET', msg: '怪物点数 ' + points + '/' + budget + '，请降低等级或数量' });
  }

  const traps = Array.isArray(src.traps) ? src.traps.slice(0, 10) : [];
  if (traps.length > maxTrap) {
    errors.push({ field: 'traps', code: 'OVER_COUNT', msg: '机关数量超出上限 ' + maxTrap + ' 个（当前 ' + traps.length + '）' });
  }
  let tIdx = 0;
  for (const t of traps) {
    if (tIdx >= maxTrap) break;
    const x = int(t && t.x), y = int(t && t.y);
    const field = 'traps[' + tIdx + ']';
    if (!takeCell(x, y, field)) continue;
    tIdx++;
    layout.traps.push({ id: 'ht' + tIdx, x: x, y: y });
  }

  const rewards = Array.isArray(src.rewards) ? src.rewards.slice(0, 20) : [];
  if (rewards.length > MAX_REWARDS) {
    errors.push({ field: 'rewards', code: 'OVER_COUNT', msg: '通关宝箱最多 ' + MAX_REWARDS + ' 个' });
  }
  let rIdx = 0, poolGold = 0, poolDiamond = 0;
  for (const r of rewards) {
    if (rIdx >= MAX_REWARDS) break;
    const x = int(r && r.x), y = int(r && r.y);
    const field = 'rewards[' + rIdx + ']';
    if (!takeCell(x, y, field)) continue;
    const kind = (r && r.kind === 'diamond') ? 'diamond' : 'gold';
    const amount = int(r && r.amount);
    if (amount <= 0) { errors.push({ field: field, code: 'REWARD_AMOUNT', msg: '奖励数量必须大于 0' }); continue; }
    if (kind === 'gold' && amount > CHEST_GOLD_MAX) {
      errors.push({ field: field, code: 'REWARD_AMOUNT', msg: '单个金币箱最多 ' + CHEST_GOLD_MAX });
      continue;
    }
    if (kind === 'diamond' && amount > CHEST_DIAMOND_MAX) {
      errors.push({ field: field, code: 'REWARD_AMOUNT', msg: '单个钻石箱最多 ' + CHEST_DIAMOND_MAX });
      continue;
    }
    rIdx++;
    if (kind === 'gold') poolGold += amount; else poolDiamond += amount;
    layout.rewards.push({ id: 'hr' + rIdx, x: x, y: y, kind: kind, amount: amount });
  }
  if (opt.publish) {
    if (!layout.rewards.length) errors.push({ field: 'rewards', code: 'REWARD_COUNT', msg: '至少放置 1 个通关宝箱' });
    if (poolGold > POOL_GOLD_MAX) errors.push({ field: 'rewards', code: 'REWARD_POOL', msg: '金币奖励总额不能超过 ' + POOL_GOLD_MAX });
    if (poolDiamond > POOL_DIAMOND_MAX) errors.push({ field: 'rewards', code: 'REWARD_POOL', msg: '钻石奖励总额不能超过 ' + POOL_DIAMOND_MAX });
  }

  /* 连通性：只把墙（边界）视为阻挡，出生点必须能走到出口与每个宝箱 */
  const passable = (x, y) => x >= 0 && y >= 0 && x < COLS && y < ROWS && !(x === 0 || y === 0 || x === COLS - 1 || y === ROWS - 1);
  const reach = new Set();
  const q = [[SPAWN.x, SPAWN.y]];
  reach.add(key(SPAWN.x, SPAWN.y));
  while (q.length) {
    const cur = q.shift();
    for (const d of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cur[0] + d[0], ny = cur[1] + d[1], k = key(nx, ny);
      if (reach.has(k) || !passable(nx, ny)) continue;
      reach.add(k); q.push([nx, ny]);
    }
  }
  if (!reach.has(key(EXIT.x, EXIT.y))) {
    errors.push({ field: 'exit', code: 'EXIT_UNREACHABLE', msg: '出生点到出口不可达' });
  }
  for (let i = 0; i < layout.rewards.length; i++) {
    const r = layout.rewards[i];
    if (!reach.has(key(r.x, r.y))) {
      errors.push({ field: 'rewards[' + i + ']', code: 'REWARD_UNREACHABLE', msg: '宝箱不可达（出生点到宝箱被挡住）' });
    }
  }

  return {
    ok: errors.length === 0,
    layout: layout, errors: errors,
    budget: {
      points: budget, used: points, maxMonsters: maxMon, maxTraps: maxTrap,
      monsters: layout.monsters.length, traps: layout.traps.length, rewards: layout.rewards.length,
      gold: poolGold, diamond: poolDiamond,
      chestGoldMax: CHEST_GOLD_MAX, chestDiamondMax: CHEST_DIAMOND_MAX,
      poolGoldMax: POOL_GOLD_MAX, poolDiamondMax: POOL_DIAMOND_MAX
    }
  };
}

class HomeManager {
  constructor(hall) {
    this.hall = hall;
    this.floors = new Map();      // visitId -> Floor（访客个人实例）
    this.seq = 0;
  }
  wallet() { return this.hall.wallet; }
  ownerLevel(pid) { return Math.max(1, int(leveling.ensureProfile(pid).level)); }

  /* 读取或创建家园记录（首次访问生成默认空地） */
  ensure(pid) {
    let home = store.homeOf(pid);
    if (home) {
      if (!home.draft) home.draft = defaultLayout();
      if (!home.escrow) home.escrow = { gold: 0, diamond: 0, remainingGold: 0, remainingDiamond: 0, fundedAt: 0 };
      return home;
    }
    const prof = store.profile(pid);
    const now = Date.now();
    home = {
      pid: pid,
      name: (prof.name || '旅人') + '的家园',
      status: 'draft',
      version: 0,
      draft: defaultLayout(),
      layout: null,
      escrow: { gold: 0, diamond: 0, remainingGold: 0, remainingDiamond: 0, fundedAt: 0 },
      rules: { minLevel: VISIT_LEVEL, clearRule: 'all' },
      stats: { visitsTotal: 0, clearsTotal: 0, claimsTotal: 0 },
      publishedAt: 0, updatedAt: now, createdAt: now
    };
    store.homeSave(home);
    return home;
  }
  view(home, viewerPid) {
    const mine = home.pid === viewerPid;
    const lv = this.ownerLevel(home.pid);
    const prof = store.profile(home.pid);
    const shown = (mine ? (home.draft || defaultLayout()) : home.layout) || defaultLayout();
    const mon = Array.isArray(shown.monsters) ? shown.monsters.length : 0;
    return {
      pid: home.pid, name: home.name, status: home.status, version: home.version,
      ownerName: prof.name || '旅人', level: lv,
      budgetPoints: monsterBudget(prof), maxMonsters: maxMonsters(lv), maxTraps: maxTraps(lv),
      escrow: {
        gold: int(home.escrow.gold), diamond: int(home.escrow.diamond),
        remainingGold: int(home.escrow.remainingGold), remainingDiamond: int(home.escrow.remainingDiamond)
      },
      stats: home.stats || { visitsTotal: 0, clearsTotal: 0, claimsTotal: 0 },
      counts: { monsters: mon, traps: (shown.traps || []).length, rewards: (shown.rewards || []).length },
      layoutHash: hashLayout(shown, lv),
      // 完整布局只给园主本人；他人只看概览
      draft: mine ? cloneLayout(shown) : null,
      publishedAt: home.publishedAt || 0, updatedAt: home.updatedAt || 0,
      mine: mine
    };
  }
  caps(viewerPid) {
    const prof = store.profile(viewerPid);
    const day = today();
    const same = prof.homeDay === day;
    return {
      publishLevel: PUBLISH_LEVEL, visitLevel: VISIT_LEVEL,
      chestGoldMax: CHEST_GOLD_MAX, chestDiamondMax: CHEST_DIAMOND_MAX,
      poolGoldMax: POOL_GOLD_MAX, poolDiamondMax: POOL_DIAMOND_MAX,
      visitsPerDay: VISITS_PER_DAY,
      dailyGold: DAILY_GOLD, dailyDiamond: DAILY_DIAMOND,
      used: {
        visits: same ? Object.keys(prof.homeVisitHomes || {}).length : 0,
        gold: same ? int(prof.homeGoldDay) : 0,
        diamond: same ? int(prof.homeDiamondDay) : 0
      },
      monsters: G.HOME_TPL.map(t => ({ tplId: t.tplId, name: t.name, tier: t.tier, level: t.level })),
      spawn: SPAWN, exit: EXIT, cols: COLS, rows: ROWS
    };
  }
  touchDay(prof) {
    const day = today();
    if (prof.homeDay !== day) {
      prof.homeDay = day;
      prof.homeVisitHomes = {};
      prof.homeClaimHomes = {};
      prof.homeGoldDay = 0;
      prof.homeDiamondDay = 0;
      prof.homePublishCount = 0;
    }
    return day;
  }

  /* ---------- 园主：草稿 / 校验 / 发布 / 下架 ---------- */
  saveDraft(pid, raw) {
    const home = this.ensure(pid);
    const lv = this.ownerLevel(pid);
    const r = normalize(raw, lv, { pid: pid, publish: false });
    home.draft = r.layout;
    home.updatedAt = Date.now();
    store.homeSave(home);
    return { ok: true, budget: r.budget, errors: r.errors, draft: cloneLayout(home.draft) };
  }
  validate(pid, raw) {
    const home = this.ensure(pid);
    const lv = this.ownerLevel(pid);
    const src = raw || home.draft;
    const r = normalize(src, lv, { pid: pid, publish: true });
    if (leveling.ensureProfile(pid).level < PUBLISH_LEVEL) {
      r.errors.unshift({ field: 'level', code: 'E_HOME_LEVEL', msg: '发布家园需要等级 ≥ ' + PUBLISH_LEVEL });
      r.ok = false;
    }
    return { ok: r.ok, errors: r.errors, budget: r.budget };
  }
  publish(pid, raw, name) {
    const home = this.ensure(pid);
    const prof = leveling.ensureProfile(pid);
    if (prof.level < PUBLISH_LEVEL) return err('E_HOME_LEVEL', '发布家园需要等级 ≥ ' + PUBLISH_LEVEL);
    const st = store.profile(pid);
    if (!st.walletImportedAt) return err('E_WALLET', '钱包尚未迁移到服务端，请重新登录后再试');
    const now = Date.now();
    const day = this.touchDay(st);
    if (st.homePublishAt && now - st.homePublishAt < PUBLISH_COOLDOWN_MS) {
      return err('E_RATE', '发布过于频繁，请 ' + Math.ceil((PUBLISH_COOLDOWN_MS - (now - st.homePublishAt)) / 1000) + ' 秒后再试');
    }
    if (int(st.homePublishCount) >= 10) return err('E_RATE', '今日发布次数已用完');
    const lv = this.ownerLevel(pid);
    const r = normalize(raw || home.draft, lv, { pid: pid, publish: true });
    if (!r.ok) {
      return err(r.errors.some(e => e.code === 'OVER_BUDGET') ? 'E_HOME_BUDGET' : 'E_HOME_LAYOUT',
        r.errors[0] ? r.errors[0].msg : '布局校验未通过', { errors: r.errors, budget: r.budget });
    }
    const poolGold = r.budget.gold, poolDiamond = r.budget.diamond;
    // 重新发布：先扣本次托管，成功后再退回旧版本剩余托管，避免扣款失败把旧托管也清掉
    const debit = this.wallet().debit(pid, { gold: poolGold, diamond: poolDiamond }, 'home_fund', home.pid);
    if (!debit.ok) {
      return err('E_HOME_ESCROW', debit.code === 'NO_DIAMOND' ? '钻石余额不足（需 ' + poolDiamond + '）' : '金币余额不足（需 ' + poolGold + '）',
        { wallet: debit.state });
    }
    if (home.status === 'published') {
      this.refund(home, 'republish');
    }
    home.name = String(name || home.name || (st.name || '旅人') + '的家园').slice(0, 12);
    home.status = 'published';
    home.version = int(home.version) + 1;
    home.layout = cloneLayout(r.layout);
    home.draft = cloneLayout(r.layout);
    home.layoutHash = hashLayout(home.layout, lv);
    home.escrow = {
      gold: poolGold, diamond: poolDiamond,
      remainingGold: poolGold, remainingDiamond: poolDiamond, fundedAt: now
    };
    home.publishedAt = now;
    home.updatedAt = now;
    store.homeSave(home);
    store.updateProfile(pid, { homePublishAt: now, homePublishCount: int(st.homePublishCount) + 1, homeDay: day });
    store.homeJournalAdd({
      type: 'publish', homePid: pid, version: home.version, gold: poolGold, diamond: poolDiamond,
      monsters: r.budget.monsters, rewards: r.budget.rewards
    });
    store.flush();
    console.log('[home] publish pid=' + pid + ' v' + home.version + ' gold=' + poolGold + ' diamond=' + poolDiamond);
    return { ok: true, home: this.view(home, pid), wallet: this.wallet().state(pid), escrow: home.escrow };
  }
  refund(home, reason) {
    if (!home || !home.escrow) return { gold: 0, diamond: 0 };
    const gold = Math.max(0, int(home.escrow.remainingGold));
    const diamond = Math.max(0, int(home.escrow.remainingDiamond));
    home.escrow.remainingGold = 0;
    home.escrow.remainingDiamond = 0;
    if (gold || diamond) {
      this.wallet().credit(home.pid, { gold: gold, diamond: diamond }, 'home_refund', home.pid);
      store.homeJournalAdd({ type: 'refund', homePid: home.pid, reason: reason || '', gold: gold, diamond: diamond });
    }
    return { gold: gold, diamond: diamond };
  }
  unpublish(pid) {
    const home = this.ensure(pid);
    if (home.status !== 'published') return err('E_HOME_NOT_FOUND', '家园尚未发布');
    const refund = this.refund(home, 'unpublish');
    home.status = 'disabled';
    home.updatedAt = Date.now();
    store.homeSave(home);
    store.homeJournalAdd({ type: 'unpublish', homePid: pid, gold: refund.gold, diamond: refund.diamond });
    store.flush();
    return { ok: true, refund: refund, home: this.view(home, pid), wallet: this.wallet().state(pid) };
  }

  /* ---------- 访客：进入 / 离开 ---------- */
  enter(session, homePid) {
    const pid = session && session.pid;
    if (!pid) return err('E_BUSY', '尚未登录');
    const target = String(homePid || '');
    const home = store.homeOf(target);
    const mine = target === pid;
    if (!home) return err('E_HOME_NOT_FOUND', '家园不存在');
    if (!mine && home.status !== 'published') return err('E_HOME_DISABLED', '该家园未发布或已下架');
    const lv = this.ownerLevel(pid);
    if (!mine && lv < VISIT_LEVEL) return err('E_HOME_LEVEL', '进入他人家园需要等级 ≥ ' + VISIT_LEVEL);
    const p = this.hall.players.get(pid) || this.hall.makePlayer(session, {});
    if (!p) return err('E_BUSY', '请先进入联机大厅');
    if (p.battleId) return err('E_BUSY', '战斗中无法进入家园');

    const st = store.profile(pid);
    const day = this.touchDay(st);
    if (!mine) {
      const homes = st.homeVisitHomes || (st.homeVisitHomes = {});
      if (!homes[target] && Object.keys(homes).length >= VISITS_PER_DAY) {
        return err('E_HOME_VISIT_LIMIT', '今日已逛 ' + VISITS_PER_DAY + ' 个家园，明天再来吧');
      }
      homes[target] = 1;
      store.updateProfile(pid, { homeDay: day, homeVisitHomes: homes });
    }
    // 园主每日访客上限
    if (!mine) {
      let count = 0;
      for (const v of store.homeVisitsAll()) {
        if (v && v.homePid === target && v.day === day) count++;
      }
      if (count >= HOME_VISITORS_PER_DAY) return err('E_HOME_LIMIT', '该家园今日访客已满，明天再来吧');
    }
    // 同日同家园复用未结束的访客实例（断线重连保持击杀/领取进度）
    let visit = store.homeVisitsOf(pid).find(function (v) {
      return v && v.homePid === target && v.day === day && v.state === 'active';
    }) || null;
    if (!visit) {
      this.seq++;
      const id = 'hv_' + Date.now().toString(36) + '_' + this.seq;
      const shown = mine ? (home.draft || home.layout || defaultLayout()) : home.layout;
      visit = {
        id: id, homePid: target, visitorPid: pid, visitorName: st.name || p.name || '旅人',
        day: day, version: int(home.version), layoutHash: home.layoutHash || '',
        enteredAt: Date.now(), leftAt: 0, state: 'active',
        killed: [], claimed: {}, claimedRound: false,
        rewardGranted: { gold: 0, diamond: 0 }, result: '',
        preview: !!mine,
        snapshot: {
          name: home.name, ownerName: store.profile(target).name || '旅人',
          layout: cloneLayout(shown)
        }
      };
      store.homeVisitAdd(visit);
      home.stats = home.stats || { visitsTotal: 0, clearsTotal: 0, claimsTotal: 0 };
      if (!mine) {
        home.stats.visitsTotal = int(home.stats.visitsTotal) + 1;
        store.homeSave(home);
      }
      store.homeJournalAdd({ type: 'enter', homePid: target, visitId: id, visitorPid: pid, preview: !!mine });
      store.flush();
    }
    // 已存在实例：直接复用；否则新建家园楼层
    let floor = this.floors.get(visit.id);
    if (!floor) {
      floor = new this.hall.FloorCtor(this.hall, 1, this.hall.cycleNow(), 'turn', { home: this.floorHome(home, visit) });
      floor.key = 'home:' + visit.id;
      this.floors.set(visit.id, floor);
    }
    if (p.teamId) this.hall.leaveTeam(p, true);
    this.hall.detach(session);
    this.hall.moveInto(p, floor);
    p.mode = 'turn';
    session.mode = 'turn';
    const progress = this.progressOf(home, visit, floor);
    return {
      ok: true, visitId: visit.id, homePid: target, preview: !!mine,
      name: home.name, ownerName: store.profile(target).name || '旅人',
      progress: progress, you: { x: p.x, y: p.y }
    };
  }
  floorHome(home, visit) {
    const snap = visit.snapshot || {};
    const layout = snap.layout || home.layout || defaultLayout();
    return {
      ownerPid: home.pid, ownerName: snap.ownerName || store.profile(home.pid).name || '旅人',
      name: home.name, visitId: visit.id, preview: !!visit.preview,
      layout: layout, layoutHash: visit.layoutHash || home.layoutHash || '',
      killed: visit.killed.slice(), claimed: Object.assign({}, visit.claimed),
      progress: this.progressOf(home, visit, null)
    };
  }
  progressOf(home, visit, floor) {
    const snap = visit.snapshot || {};
    const layout = snap.layout || {};
    const total = (layout.monsters || []).length;
    const rewards = (layout.rewards || []).flatMap(function (r) {
      return [{ id: r.id, kind: r.kind, amount: r.amount, claimed: !!visit.claimed[r.id] }];
    });
    const claimedCount = Object.keys(visit.claimed || {}).length;
    return {
      visitId: visit.id, killed: (visit.killed || []).length, total: total,
      cleared: total > 0 && (visit.killed || []).length >= total,
      rewards: rewards, claimed: claimedCount, preview: !!visit.preview
    };
  }
  leave(pid, result) {
    const p = this.hall.players.get(pid);
    const session = p && p.session;
    if (!p || !p.floor || !p.floor.home) return err('E_HOME_NOT_FOUND', '你不在家园中');
    const visitId = p.floor.home.visitId;
    const visit = store.homeVisitOf(visitId);
    const home = store.homeOf(p.floor.home.ownerPid);
    if (visit && visit.state === 'active') {
      const total = ((visit.snapshot && visit.snapshot.layout && visit.snapshot.layout.monsters) || []).length;
      const cleared = total > 0 && (visit.killed || []).length >= total;
      visit.state = cleared ? 'cleared' : 'left';
      visit.leftAt = Date.now();
      visit.result = result || (cleared ? 'cleared' : 'left');
      store.homeVisitUpdate(visitId, visit);
      if (home && cleared && !visit.preview) {
        home.stats = home.stats || { visitsTotal: 0, clearsTotal: 0, claimsTotal: 0 };
        home.stats.clearsTotal = int(home.stats.clearsTotal) + 1;
        store.homeSave(home);
      }
      store.homeJournalAdd({ type: 'leave', homePid: visit.homePid, visitId: visitId, result: visit.result });
      store.flush();
    }
    const floor = this.floors.get(visitId);
    this.floors.delete(visitId);
    if (session) this.hall.leaveFloor(session);
    if (floor) { try { floor.destroy(); } catch (e) {} }
    return { ok: true, visitId: visitId, progress: visit ? this.progressOf(home || {}, visit, null) : null };
  }
  /* 掉线/换层等非主动离开：保留实例，允许 30 秒内重连回到原进度 */
  keepVisit(visitId) {
    const floor = this.floors.get(visitId);
    if (!floor) return;
    if (!floor.players.size) {
      this.floors.delete(visitId);
      try { floor.destroy(); } catch (e) {}
    }
  }
  /* 实例回收：无人在线且超过 2 小时的访客实例标记过期并销毁 */
  tick(now) {
    for (const entry of Array.from(this.floors.entries())) {
      const visitId = entry[0], floor = entry[1];
      let online = false;
      for (const p of floor.players.values()) {
        if (p.ws && !p.ws.closed) { online = true; break; }
      }
      if (online) {
        // 有人在线：推进楼层心跳（快照/倒地恢复），与大厅楼层一致
        try { floor.tick(now); } catch (e) {}
        continue;
      }
      const visit = store.homeVisitOf(visitId);
      if (visit && visit.state === 'active' && now - (visit.enteredAt || 0) <= VISIT_EXPIRE_MS) continue;
      this.floors.delete(visitId);
      if (visit && visit.state === 'active') {
        store.homeVisitUpdate(visitId, { state: 'expired', leftAt: now, result: 'expired' });
      }
      // 清理挂在这层上的离线玩家，避免大厅残留
      for (const p of floor.players.values()) {
        if (p.bot) continue;
        this.hall.players.delete(p.pid);
        const s = p.session;
        if (s && s.floorRef === floor) { s.floorRef = null; s.inHall = true; }
        p.floor = null;
      }
      try { floor.destroy(); } catch (e) {}
    }
  }

  /* ---------- 战斗击杀 / 领取 ---------- */
  onKill(visitId, monsterId) {
    const visit = store.homeVisitOf(visitId);
    if (!visit || visit.state !== 'active') return null;
    if (!Array.isArray(visit.killed)) visit.killed = [];
    if (visit.killed.indexOf(monsterId) < 0) visit.killed.push(monsterId);
    const total = ((visit.snapshot && visit.snapshot.layout && visit.snapshot.layout.monsters) || []).length;
    const cleared = (visit.killed || []).length >= total;
    store.homeVisitUpdate(visitId, visit);
    store.homeJournalAdd({ type: 'kill', homePid: visit.homePid, visitId: visitId, monster: monsterId, killed: visit.killed.length, total: total });
    const floor = this.floors.get(visitId);
    const payload = {
      t: 'homeProgress', visitId: visitId,
      killed: (visit.killed || []).length, total: total, cleared: cleared,
      rewards: this.progressOf({}, visit, null).rewards
    };
    if (floor) {
      floor.home.progress = payload;
      floor.broadcast(payload);
    }
    return payload;
  }
  claim(pid, visitId, rewardId) {
    const visit = store.homeVisitOf(visitId);
    if (!visit || visit.visitorPid !== pid) return err('E_HOME_NOT_FOUND', '访客实例不存在');
    if (visit.preview) return err('E_HOME_OWN', '不能领取自己家园的奖励');
    if (visit.state !== 'active' && visit.state !== 'cleared') return err('E_HOME_NOT_FOUND', '本次挑战已结束');
    const layout = (visit.snapshot && visit.snapshot.layout) || {};
    const monsters = layout.monsters || [];
    const rewards = layout.rewards || [];
    const reward = rewards.find(function (r) { return r.id === rewardId; });
    if (!reward) return err('E_HOME_NOT_FOUND', '奖励箱不存在');
    if ((visit.killed || []).length < monsters.length) {
      return err('E_HOME_NOT_CLEARED', '还有 ' + (monsters.length - (visit.killed || []).length) + ' 只怪物未击败');
    }
    visit.claimed = visit.claimed || {};
    if (visit.claimed[rewardId]) return err('E_HOME_CLAIMED', '这个宝箱已经领取过了');
    const home = store.homeOf(visit.homePid);
    if (!home || (home.status !== 'published' && home.status !== 'disabled')) return err('E_HOME_DISABLED', '该家园已下架');
    const st = store.profile(pid);
    const day = this.touchDay(st);
    const claims = st.homeClaimHomes || (st.homeClaimHomes = {});
    // 同一家园每天只能领一轮（本轮可领多个宝箱）
    if (claims[visit.homePid] && !visit.claimedRound) {
      return err('E_HOME_VISIT_LIMIT', '今日已领取过这个家园的奖励，明天再来');
    }
    const escrow = home.escrow || {};
    const isGold = reward.kind === 'gold';
    const remainTotal = isGold ? int(escrow.remainingGold) : int(escrow.remainingDiamond);
    if (remainTotal < int(reward.amount)) {
      return err('E_HOME_ESCROW', '奖励已被其他访客领完');
    }
    // 每日收益上限：超出部分不发，托管只扣实际发放
    const usedDay = isGold ? int(st.homeGoldDay) : int(st.homeDiamondDay);
    const capDay = isGold ? DAILY_GOLD : DAILY_DIAMOND;
    let grant = Math.min(int(reward.amount), Math.max(0, capDay - usedDay));
    const capped = grant < int(reward.amount);
    if (grant <= 0) {
      return err('E_HOME_VISIT_LIMIT', '今日家园' + (isGold ? '金币' : '钻石') + '收益已达上限 ' + capDay);
    }
    const amount = isGold ? { gold: grant, diamond: 0 } : { gold: 0, diamond: grant };
    const credit = this.wallet().credit(pid, amount, 'home_reward', visitId + ':' + rewardId);
    if (!credit.ok) return err('E_HOME_ESCROW', '领取失败，请稍后重试');
    // 扣减托管 + 记录领取（先发后扣，失败已在上一步返回）
    if (isGold) escrow.remainingGold = Math.max(0, int(escrow.remainingGold) - grant);
    else escrow.remainingDiamond = Math.max(0, int(escrow.remainingDiamond) - grant);
    home.stats = home.stats || { visitsTotal: 0, clearsTotal: 0, claimsTotal: 0 };
    home.stats.claimsTotal = int(home.stats.claimsTotal) + 1;
    home.updatedAt = Date.now();
    store.homeSave(home);
    visit.claimed[rewardId] = Date.now();
    visit.claimedRound = true;
    visit.rewardGranted = visit.rewardGranted || { gold: 0, diamond: 0 };
    if (isGold) visit.rewardGranted.gold = int(visit.rewardGranted.gold) + grant;
    else visit.rewardGranted.diamond = int(visit.rewardGranted.diamond) + grant;
    store.homeVisitUpdate(visitId, visit);
    claims[visit.homePid] = 1;
    const patch = { homeDay: day, homeClaimHomes: claims };
    if (isGold) patch.homeGoldDay = usedDay + grant; else patch.homeDiamondDay = usedDay + grant;
    store.updateProfile(pid, patch);
    store.homeJournalAdd({
      type: 'claim', homePid: visit.homePid, visitId: visitId, rewardId: rewardId,
      kind: reward.kind, amount: grant, full: int(reward.amount), capped: capped,
      remainingGold: int(escrow.remainingGold), remainingDiamond: int(escrow.remainingDiamond)
    });
    store.flush();
    const floor = this.floors.get(visitId);
    if (floor) {
      const it = floor.items.get(rewardId);
      if (it) it.taken = true;
    }
    const progress = this.progressOf(home, visit, floor);
    if (floor) {
      floor.home.progress = progress;
      floor.broadcast({ t: 'homeProgress', visitId: visitId, killed: progress.killed, total: progress.total, cleared: progress.cleared, rewards: progress.rewards });
    }
    return {
      ok: true, reward: { id: rewardId, kind: reward.kind, amount: grant, full: int(reward.amount), capped: capped },
      wallet: this.wallet().state(pid), remaining: { gold: int(escrow.remainingGold), diamond: int(escrow.remainingDiamond) },
      progress: progress
    };
  }

  /* ---------- 查询 ---------- */
  visitsOf(pid) {
    const rows = [];
    for (const v of store.homeVisitsAll()) {
      if (!v || v.homePid !== pid || v.preview) continue;
      rows.push({
        visitorName: v.visitorName || '旅人', at: v.enteredAt || 0, leftAt: v.leftAt || 0,
        result: v.result || v.state, killed: (v.killed || []).length,
        total: ((v.snapshot && v.snapshot.layout && v.snapshot.layout.monsters) || []).length,
        reward: v.rewardGranted || { gold: 0, diamond: 0 }
      });
    }
    rows.sort(function (a, b) { return b.at - a.at; });
    return rows.slice(0, 50);
  }
  list(viewerPid) {
    const out = [];
    for (const h of store.homesAll()) {
      if (!h || h.status !== 'published' || h.pid === viewerPid) continue;
      const prof = store.profile(h.pid);
      const lv = this.ownerLevel(h.pid);
      const lay = h.layout || {};
      out.push({
        pid: h.pid, name: h.name, ownerName: prof.name || '旅人', level: lv,
        monsters: (lay.monsters || []).length,
        rewards: (lay.rewards || []).length,
        gold: int(h.escrow && h.escrow.remainingGold),
        diamond: int(h.escrow && h.escrow.remainingDiamond),
        visits: int(h.stats && h.stats.visitsTotal),
        publishedAt: h.publishedAt || 0
      });
    }
    out.sort(function (a, b) { return b.publishedAt - a.publishedAt; });
    return out.slice(0, 30);
  }

  /* 启动恢复：负托管修正、超时实例过期、旧实例清理 */
  recover() {
    let fixed = 0;
    for (const h of store.homesAll()) {
      if (!h || !h.escrow) continue;
      if (int(h.escrow.remainingGold) < 0) { h.escrow.remainingGold = 0; fixed++; }
      if (int(h.escrow.remainingDiamond) < 0) { h.escrow.remainingDiamond = 0; fixed++; }
    }
    if (fixed) store.flush();
    const now = Date.now();
    for (const v of store.homeVisitsAll()) {
      if (v && v.state === 'active' && now - (v.enteredAt || 0) > VISIT_EXPIRE_MS) {
        store.homeVisitUpdate(v.id, { state: 'expired', leftAt: now, result: 'expired' });
      }
    }
    store.homeVisitsPrune(now);
    const homes = store.homesAll().filter(function (h) { return h && h.status === 'published'; });
    console.log('[home] recover homes=' + homes.length + ' fixed=' + fixed);
  }
}

module.exports = {
  HomeManager, normalize, maxMonsters, maxTraps, monsterCost, monsterBudget,
  PUBLISH_LEVEL, VISIT_LEVEL, SPAWN, EXIT, COLS, ROWS
};
