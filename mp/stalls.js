/* p83：摆摊（竞技场小额即时交易 · 服务端托管）
   - 开业：信誉 / 等级 / 每日次数校验；摊位落在竞技场地图的固定空位（互不重叠）
   - 上架：装备走 items 托管（新 uid 交割），钥匙走服务端钥匙账本，
           药水 / 卷轴 / 精铁魂屑走 p91 服务端堆叠账本（上架冻结，成交扣减，撤销返还；
           客户端上报的数量只允许调低，不能凭空增加；p89 批量上架同样逐件冻结裁剪）
   - 购买：服务端原子结算，5% 成交税与拍卖行一致，写三方钱包流水，写摊位流水
   - 收摊 / 超时：商品走邮件退回；邮件满则标 returnPending 定时重试
   - 防复制：装备 originUid 托管索引 + 新 uid；栈商品按 key 记账，托管量不可重复上架
   p89 摆摊增强：
   - 地图热点：mapRows 带摊主 / 品类 / 余量，开业收摊实时增删（broadcastMap）
   - 议价：买家出价低于标价且有下限与次数限制，卖家接受 / 拒绝，60 秒超时；
           接受后复用同一套成交结算（5% 税 + 托管交割 + 账本流水）
   - 批量上架：一次多选，同类合并或逐件，服务端逐件校验 / 裁剪 / 防复制
   - 离线时长：30 分钟 / 2 小时 / 4 小时，到点自动收摊退回，上线看成交与退还汇总 */
const fs = require('fs');
const path = require('path');
const store = require('./store');
const leveling = require('./leveling');
const inventory = require('./inventory');
const items = require('./items');
const auction = require('./auction');
/* p91：药水 / 卷轴 / 锻造材料改由服务端账本保管（上架冻结、成交扣减、撤销返还） */
const stacks = require('./stacks');

const GAME_DATA = process.env.QM_GAME_DATA || path.join(__dirname, '..', 'game', 'data');
const MAX_ITEMS = 6;
const TAX_RATE = 0.05;
const MIN_PRICE = 10;
const DEFAULT_DURATION_MIN = 30;
const MIN_DURATION_MIN = 30;
const MAX_DURATION_MIN = 240;
const DURATION_OPTIONS = [30, 120, 240];
const OPEN_PER_DAY = 3;
const LEVEL_MIN = Math.max(1, parseInt(process.env.QM_STALL_MIN_LEVEL || '', 10) || 5);
const REP_BASE = 60;
const REP_MIN = 30;
const REP_MAX = 100;
const REP_WIN = 1;
const REP_EXPIRE = 5;
const BUY_PER_MIN = 30;
const OPEN_PER_MIN = 3;
const REQ_KEEP_MS = 10 * 60 * 1000;
const RETURN_RETRY_MS = 60000;
const STACK_CAP = 999;
const SINK_PID = '__stall_sink__';
/* p89 议价 / 批量上架 */
const OFFER_TIMEOUT_MS = 60 * 1000;
const OFFER_MIN_RATE = 0.5;
const OFFER_PER_ENTRY = 3;
const OFFER_PER_MIN = 6;
const OFFER_KEEP = 40;
const BATCH_MAX = 80;
const SUMMARY_WINDOW_MS = 7 * 86400000;

/* 竞技场 15×13 地图上的固定摊位点（避开柱子、出生点与看台） */
/* 位于竞技场镜头可视区（避开顶部 HUD、右侧玩家列表、底部操作栏与四周看台） */
/* p89：3 列 × 2 行（x 5/7/9，y 5/9），避开中央拱门与 HUD，招牌按两行排版保证互不重叠 */
const SPOTS = [
  { x: 5, y: 5 }, { x: 7, y: 5 }, { x: 9, y: 5 },
  { x: 5, y: 9 }, { x: 7, y: 9 }, { x: 9, y: 9 }
];

const POTION_CAP = [3000, 9000, 24000, 60000, 120000, 240000];
const SCROLL_CAP = 50000;
const KEY_CAP = 50000;
const FORGE_CAP = 50000;
const STACK_KINDS = {
  potion: { max: 99, cap: function (id) { return POTION_CAP[id] || POTION_CAP[0]; } },
  scroll: { max: 99, cap: function () { return SCROLL_CAP; } },
  forge: { max: 999, cap: function () { return FORGE_CAP; } }
};

let potions = null;
function potionDefs() {
  if (potions) return potions;
  try {
    const d = JSON.parse(fs.readFileSync(path.join(GAME_DATA, 'potions.json'), 'utf8'));
    potions = Array.isArray(d.items) ? d.items : [];
  } catch (e) { potions = []; }
  return potions;
}
function instName(id) {
  let names = [];
  try { names = require('./gamedata').INST_NAMES || []; } catch (e) {}
  return names[Math.max(0, Math.min(names.length - 1, Math.round(id) - 1))] || '囚笼';
}

const ERR_MSG = {
  E_NO_WALLET: '请先完成资产迁移',
  E_LEVEL: '摆摊需 Lv.' + LEVEL_MIN,
  E_REP: '信誉不足，暂时无法摆摊',
  E_DAY: '今日摆摊次数已用完',
  E_EXISTS: '你已有正在营业的摊位',
  E_NO_STALL: '摊位不存在或已收摊',
  E_NOT_OWNER: '只有摊主可以操作',
  E_STALL_FULL: '摊位位已满，请稍后再试',
  E_ITEM_FULL: '摊位商品已达上限',
  E_ITEM_NOT_FOUND: '物品已变化，请刷新',
  E_ITEM_EQUIPPED: '请先卸下装备',
  E_ITEM_LOCKED: '物品正在其他交易中',
  E_ITEM_INVALID: '物品数据异常，无法上架',
  E_STACK_SHORT: '背包数量不足',
  E_PRICE_RANGE: '价格超出允许区间',
  E_SELF_BUY: '不能购买自己的商品',
  E_SOLD: '该商品已不可购买',
  E_BALANCE: '金币不足',
  E_BAG_FULL: '背包与邮箱已满',
  E_RATE: '操作太频繁',
  E_REQ_DUP: '已处理，请勿重复提交',
  E_BAD_REQ: '请求参数有误',
  E_IN_BATTLE: '战斗中无法摆摊',
  E_PLACE: '只能在竞技场地图或大厅摆摊',
  E_OFFER_LOW: '出价低于允许下限',
  E_OFFER_HIGH: '出价需低于标价',
  E_OFFER_DUP: '这件商品已有待回应的议价',
  E_OFFER_LIMIT: '这件商品的议价次数已用完',
  E_OFFER_GONE: '议价已超时或已处理',
  E_BATCH_EMPTY: '没有可上架的商品',
  E_PRICE_MODE: '价格设置超出允许区间'
};

function int(v) { return Math.round(Number(v) || 0); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function dayKey(ts) {
  const d = new Date(ts || Date.now());
  return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
}
function cleanName(v, max) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>&"'`\\/|{}[\]()*#@$%^+=~!?;:,.]/g, '')
    .trim()
    .slice(0, max || 12);
}
function stackKey(kind, id) { return String(kind) + ':' + String(int(id)); }
function stackName(kind, id) {
  if (kind === 'potion') {
    const p = potionDefs()[int(id)];
    return p ? p.name : '生命药水';
  }
  if (kind === 'scroll') return instName(id) + '卷轴';
  if (kind === 'forge') return int(id) === 2 ? '魂屑' : '精铁';
  if (kind === 'key') return ['白色', '绿色', '蓝色', '紫色', '橙色', '彩虹'][clamp(int(id), 1, 6) - 1] + '钥匙';
  return '物品';
}
function stackIcon(kind, id) {
  if (kind === 'potion') return { kind: 'potion', meta: { id: clamp(int(id), 0, 5) } };
  if (kind === 'scroll') return { kind: 'scroll', meta: {} };
  if (kind === 'forge') return { kind: 'material', meta: {} };
  if (kind === 'key') return { kind: 'key', meta: { id: clamp(int(id), 1, 6) } };
  return { kind: 'bag', meta: {} };
}
function stackAllowed(kind, id) {
  if (kind === 'potion') return int(id) >= 0 && int(id) <= 5;
  if (kind === 'scroll') return int(id) >= 1 && int(id) <= 10;
  if (kind === 'forge') return int(id) === 1 || int(id) === 2;
  return false;
}
function equipCap(snapshot) {
  return auction.priceCap(snapshot && snapshot.rarity, snapshot && snapshot.enh);
}
function priceCapFor(entry) {
  if (!entry) return 0;
  if (entry.kind === 'equip') return equipCap(entry.snapshot);
  if (entry.kind === 'key') return KEY_CAP;
  if (entry.kind === 'forge') return FORGE_CAP;
  const def = STACK_KINDS[entry.kind];
  return def ? def.cap(entry.itemId) : 0;
}
function taxOf(price) { return Math.max(0, Math.round(int(price) * TAX_RATE)); }
/* p89：地图热点上的简短品类 */
function categoryOf(kind) {
  return { equip: '装备', potion: '药水', scroll: '卷轴', key: '钥匙', forge: '材料' }[kind] || '杂货';
}
function offerFloor(price) { return Math.max(MIN_PRICE, Math.ceil(int(price) * OFFER_MIN_RATE)); }

class StallManager {
  constructor(hall, opts) {
    opts = opts || {};
    this.hall = hall;
    this.notifier = opts.notify || null;
    this.reqs = new Map();
    this.openTimes = new Map();
    this.buyTimes = new Map();
    this.offerTimes = new Map();
    this.lastPrune = 0;
    this.startedAt = Date.now();
    const lv = opts.minLevel != null ? int(opts.minLevel) : LEVEL_MIN;
    this.levelMin = clamp(lv, 1, 99);
  }

  /* ---------- 基础 ---------- */
  now() { return Date.now(); }
  send(session, payload) {
    if (session && session.conn) { try { session.conn.send(payload); } catch (e) {} }
  }
  push(pid, payload) {
    if (!pid) return;
    try {
      if (this.notifier) this.notifier(pid, payload);
      else if (this.hall.social) this.hall.social.sendPid(pid, payload);
    } catch (e) { console.error('[stall] push failed', e.message); }
  }
  err(session, reqId, code, extra) {
    this.send(session, Object.assign({
      t: 'stallErr', reqId: reqId || '', code: code, msg: ERR_MSG[code] || '操作失败'
    }, extra || {}));
  }
  journal(entry) {
    try { store.stallJournalAdd(Object.assign({ ownerPid: '', buyerPid: '', stallId: '', itemId: '' }, entry || {})); } catch (e) {}
  }
  profileName(pid) {
    const p = this.hall.players && this.hall.players.get(pid);
    if (p && p.name) return cleanName(p.name) || '玩家';
    const prof = store.profile(pid);
    return cleanName(prof.name) || ('游侠' + String(pid || '').slice(-3));
  }
  beginReq(session, msg) {
    const pid = session && session.pid;
    const reqId = String((msg && msg.reqId) || '');
    if (!pid || !reqId) { this.err(session, reqId, 'E_BAD_REQ'); return ''; }
    const key = pid + '|' + reqId;
    if (this.reqs.has(key)) { this.err(session, reqId, 'E_REQ_DUP'); return ''; }
    this.reqs.set(key, this.now());
    this.cleanReqs();
    return reqId;
  }
  cleanReqs() {
    const now = this.now();
    for (const [k, ts] of this.reqs) if (now - ts > REQ_KEEP_MS) this.reqs.delete(k);
  }
  rateOk(map, pid, limit, now) {
    let arr = map.get(pid);
    if (!arr) { arr = []; map.set(pid, arr); }
    const cut = now - 60000;
    while (arr.length && arr[0] < cut) arr.shift();
    if (arr.length >= limit) return false;
    arr.push(now);
    return true;
  }
  gate(session, reqId) {
    const pid = session && session.pid;
    if (!pid) { this.err(session, reqId, 'E_BAD_REQ'); return false; }
    const prof = leveling.ensureProfile(pid);
    if (!prof.walletImportedAt || !this.hall.wallet.state(pid).imported) {
      this.err(session, reqId, 'E_NO_WALLET');
      return false;
    }
    if ((prof.level || 1) < this.levelMin) {
      this.err(session, reqId, 'E_LEVEL', { msg: '摆摊需 Lv.' + this.levelMin + '（开业 / 上架 / 购买）' });
      return false;
    }
    return true;
  }
  repOf(pid) {
    const p = store.profile(pid);
    const v = Number(p.stallRep);
    return Number.isFinite(v) ? clamp(Math.round(v), 0, REP_MAX) : REP_BASE;
  }
  addRep(pid, delta) {
    const next = clamp(this.repOf(pid) + int(delta), 0, REP_MAX);
    store.updateProfile(pid, { stallRep: next });
    return next;
  }
  dayReset(prof) {
    const day = dayKey(this.now());
    if (prof.stallDay !== day) {
      prof.stallDay = day;
      prof.stallDayCount = 0;
    }
    return prof;
  }
  myStall(pid) {
    return store.stallsAll().find(function (s) { return s && s.status === 'open' && s.ownerPid === pid; }) || null;
  }
  openStalls() {
    return store.stallsAll().filter(function (s) { return s && s.status === 'open'; });
  }
  activeEntries(stall) {
    return (stall && stall.items || []).filter(function (it) { return it && it.status === 'active'; });
  }
  escrowedStack(pid, key) {
    let n = 0;
    for (const s of this.openStalls()) {
      if (s.ownerPid !== pid) continue;
      for (const it of (s.items || [])) {
        if (it.status !== 'active') continue;
        if (['potion', 'scroll', 'forge'].indexOf(it.kind) < 0) continue;
        if (stackKey(it.kind, it.itemId) === key) n += int(it.count);
      }
    }
    return n;
  }
  stackAvailable(pid, kind, id) {
    try { return stacks.available(pid, kind, id); }
    catch (e) { return 0; }
  }
  /* p91：不再接受客户端覆盖服务端档案；只在首次迁移时导入一次，之后只减不增
     p96：首次迁移放在“首次进入摆摊 / 开业”，按当时背包真实数量建立权威账本 */
  syncStacks(pid, reported) {
    try {
      const imp = stacks.importOnce(pid, reported);
      const sync = stacks.syncClient(pid, reported);
      return Object.assign({ imported: !!imp.imported, from: imp.from || '' }, sync);
    } catch (e) {
      console.error('[stall] stack sync failed', e.message);
      return { ok: false, lowered: {}, imported: false, from: '' };
    }
  }

  /* ---------- 地图 / 视图 ---------- */
  spotFree(x, y) {
    return !this.openStalls().some(function (s) { return s.x === x && s.y === y; });
  }
  pickSpot(p) {
    const free = SPOTS.filter(s => this.spotFree(s.x, s.y));
    if (!free.length) return null;
    return free[0];
  }
  mapRows() {
    const self = this;
    return this.openStalls().map(function (s) {
      const active = self.activeEntries(s);
      const kinds = {};
      for (const it of active) kinds[it.kind] = 1;
      const kindKeys = Object.keys(kinds);
      const category = !kindKeys.length ? '空摊' : (kindKeys.length > 1 ? '杂货' : categoryOf(kindKeys[0]));
      return {
        id: s.id, ownerPid: s.ownerPid, ownerName: s.ownerName, name: s.name,
        x: s.x, y: s.y, remainMs: Math.max(0, s.expireAt - Date.now()),
        itemCount: active.length, category: category
      };
    });
  }
  broadcastMap() {
    const payload = { t: 'stallMap', stalls: this.mapRows(), ts: Date.now() };
    try {
      const list = this.hall.social ? this.hall.social.sessions() : [];
      for (const s of list) if (s && s.pid && s.conn) s.conn.send(payload);
    } catch (e) {}
  }
  entryView(entry, stall, pid) {
    const mine = stall.ownerPid === pid;
    const out = {
      id: entry.id, kind: entry.kind, count: int(entry.count || 1), price: int(entry.price),
      status: entry.status, mine: mine, createdAt: entry.createdAt || 0
    };
    if (entry.kind === 'equip') {
      out.name = (entry.snapshot && entry.snapshot.name) || '装备';
      out.item = items.viewOf(entry.snapshot);
      out.rarity = (entry.snapshot && entry.snapshot.rarity) || 0;
      out.slot = (entry.snapshot && entry.snapshot.slot) || '';
      out.power = (entry.snapshot && entry.snapshot.power) || 0;
    } else {
      out.name = stackName(entry.kind, entry.itemId);
      out.itemId = int(entry.itemId);
      out.icon = stackIcon(entry.kind, entry.itemId);
      if (entry.kind === 'key') out.count = int(entry.count || 1);
    }
    /* p89：议价下限（低于标价，且不低于标价 50% / 最低价） */
    out.offerMin = offerFloor(out.price);
    out.canOffer = !mine && entry.status === 'active' && out.offerMin < out.price;
    out.offerTimeoutMs = OFFER_TIMEOUT_MS;
    return out;
  }
  offerView(offer, stall, pid) {
    if (!offer) return null;
    const now = this.now();
    const entry = (stall.items || []).find(function (it) { return it && it.id === offer.entryId; });
    return {
      id: offer.id, entryId: offer.entryId, buyerPid: offer.buyerPid, buyerName: offer.buyerName,
      price: int(offer.price), status: offer.status,
      createdAt: offer.createdAt || 0, remainMs: offer.status === 'pending' ? Math.max(0, (offer.expireAt || 0) - now) : 0,
      mine: offer.buyerPid === pid,
      itemName: entry ? (entry.kind === 'equip' ? ((entry.snapshot && entry.snapshot.name) || '装备') : stackName(entry.kind, entry.itemId)) : '商品',
      count: entry ? int(entry.count || 1) : 1,
      listPrice: entry ? int(entry.price) : 0
    };
  }
  stallView(stall, pid) {
    if (!stall) return null;
    const now = this.now();
    const mine = stall.ownerPid === pid;
    const rows = (stall.items || []).filter(function (it) {
      return it && (mine || it.status === 'active');
    }).map(it => this.entryView(it, stall, pid));
    const offers = (stall.offers || []).filter(function (o) {
      if (!o) return false;
      if (mine) return o.status === 'pending' || now - (o.resultAt || o.createdAt || 0) < 600000;
      return o.buyerPid === pid;
    }).slice(-OFFER_KEEP).map(o => this.offerView(o, stall, pid)).filter(Boolean);
    const view = {
      id: stall.id, name: stall.name, ownerPid: stall.ownerPid, ownerName: stall.ownerName,
      x: stall.x, y: stall.y, status: stall.status,
      createdAt: stall.createdAt, expireAt: stall.expireAt,
      remainMs: Math.max(0, stall.expireAt - now),
      itemCount: this.activeEntries(stall).length,
      maxItems: MAX_ITEMS, items: rows, offers: offers, mine: mine,
      offerTimeoutMs: OFFER_TIMEOUT_MS, offerMinRate: OFFER_MIN_RATE
    };
    if (mine) {
      view.totals = Object.assign({ sold: 0, gross: 0, tax: 0, net: 0 }, stall.totals || {});
      view.reputation = this.repOf(stall.ownerPid);
      view.pendingOffers = offers.filter(function (o) { return o.status === 'pending'; }).length;
    }
    return view;
  }
  /* p102：任意回包都能携带的堆叠账本快照（登录 / 商店购买后同步行囊显示） */
  stackState(pid) {
    const prof = store.profile(pid);
    return {
      stacks: stacks.summary(pid),
      stacksReady: !!prof.stackImportedAt
    };
  }
  me(pid) {
    const prof = this.dayReset(leveling.ensureProfile(pid));
    const stall = this.myStall(pid);
    const state = this.hall.wallet.state(pid);
    return {
      reputation: this.repOf(pid), minRep: REP_MIN, maxRep: REP_MAX,
      level: Math.max(1, int(prof.level) || 1), minLevel: this.levelMin,
      dayCount: Math.max(0, int(prof.stallDayCount)), dayMax: OPEN_PER_DAY,
      maxItems: MAX_ITEMS, taxRate: TAX_RATE,
      durations: DURATION_OPTIONS.slice(), offerTimeoutMs: OFFER_TIMEOUT_MS,
      offerMinRate: OFFER_MIN_RATE,
      stall: stall ? this.stallView(stall, pid) : null,
      wallet: { gold: state.gold, diamond: state.diamond, imported: state.imported },
      /* p91：服务端权威堆叠数量，客户端只做展示 */
      stacks: stacks.summary(pid),
      /* p100：首次迁移完成后，客户端可按 me.stacks 全量校准背包显示 */
      stacksReady: !!prof.stackImportedAt,
      serverTs: this.now()
    };
  }

  /* ---------- 开业 / 收摊 ---------- */
  open(session, msg) {
    const pid = session && session.pid;
    const reqId = this.beginReq(session, msg);
    if (!reqId) return;
    if (!this.gate(session, reqId)) return;
    msg = msg || {};
    if (this.myStall(pid)) return this.err(session, reqId, 'E_EXISTS');
    const p = this.hall.players.get(pid);
    if (p && (p.battleId || p.pkBusy || (this.hall.arena && this.hall.arena.inBattle(pid)))) {
      return this.err(session, reqId, 'E_IN_BATTLE');
    }
    /* 只允许大厅（尚未落地图）或竞技场共享地图；普通楼层 / 洞窟 / 家园不允许 */
    if (p && p.floor && !(p.floor.mode === 'arena' || (p.floor.layout && p.floor.layout.arena))) {
      return this.err(session, reqId, 'E_PLACE');
    }
    const now = this.now();
    if (this.repOf(pid) < REP_MIN) return this.err(session, reqId, 'E_REP');
    const prof = this.dayReset(leveling.ensureProfile(pid));
    if (int(prof.stallDayCount) >= OPEN_PER_DAY) return this.err(session, reqId, 'E_DAY');
    if (!this.rateOk(this.openTimes, pid, OPEN_PER_MIN, now)) return this.err(session, reqId, 'E_RATE');
    const spot = this.pickSpot(p);
    if (!spot) return this.err(session, reqId, 'E_STALL_FULL');
    const dur = clamp(int(msg.durationMin) || DEFAULT_DURATION_MIN, MIN_DURATION_MIN, MAX_DURATION_MIN);
    const name = cleanName(msg.name, 12) || (this.profileName(pid).slice(0, 8) + '的摊位');
    const mig = this.syncStacks(pid, msg.stacks);
    const stall = {
      id: store.stallSeqNext(),
      ownerPid: pid,
      ownerName: this.profileName(pid),
      name: name,
      x: spot.x, y: spot.y,
      status: 'open',
      createdAt: now,
      expireAt: now + dur * 60000,
      closedAt: 0,
      closeReason: '',
      itemSeq: 0,
      offerSeq: 0,
      offers: [],
      items: [],
      totals: { sold: 0, gross: 0, tax: 0, net: 0 }
    };
    store.stallSave(stall);
    store.updateProfile(pid, {
      stallDay: prof.stallDay, stallDayCount: int(prof.stallDayCount) + 1, stallLastAt: now
    });
    this.journal({ kind: 'open', state: 'open', ownerPid: pid, stallId: stall.id, name: name, x: spot.x, y: spot.y, durationMin: dur });
    /* p96：记录首次账本迁移来源，便于对账（只审计，不参与客户端展示） */
    if (mig && mig.imported) {
      this.journal({ kind: 'migrate', state: 'done', ownerPid: pid, stallId: stall.id, from: mig.from, stacks: stacks.summary(pid) });
    }
    try { store.flush(); } catch (e) {}
    this.send(session, {
      t: 'stallAck', op: 'open', reqId: reqId, ok: true,
      stall: this.stallView(stall, pid), me: this.me(pid)
    });
    this.broadcastMap();
    return stall;
  }

  close(session, msg) {
    const pid = session && session.pid;
    const reqId = this.beginReq(session, msg);
    if (!reqId) return;
    const stall = store.stallOf(String((msg && msg.stallId) || ''));
    if (!stall || stall.status !== 'open') return this.err(session, reqId, 'E_NO_STALL');
    if (stall.ownerPid !== pid) return this.err(session, reqId, 'E_NOT_OWNER');
    const r = this.endStall(stall, 'manual');
    this.send(session, {
      t: 'stallAck', op: 'close', reqId: reqId, ok: true,
      stallId: stall.id, pending: r.pending, returned: r.returned,
      msg: r.pending ? '已收摊；邮箱已满，部分商品暂存摊位，清出邮箱后自动退回' : '已收摊，商品已通过邮件退回',
      me: this.me(pid)
    });
  }

  endStall(stall, reason) {
    if (!stall || stall.status !== 'open') return { ok: false, returned: 0, pending: 0 };
    const now = this.now();
    stall.status = reason === 'expired' ? 'expired' : 'closed';
    stall.closedAt = now;
    stall.closeReason = reason;
    store.stallSave(stall);
    /* p89：收摊即取消所有待回应议价，避免买家一直等到超时 */
    this.cancelOffers(stall, null, '', reason === 'expired' ? 'expired' : 'closed');
    let returned = 0;
    let pending = 0;
    for (const entry of (stall.items || [])) {
      if (!entry || entry.status !== 'active') continue;
      const r = this.returnEntry(stall, entry, reason);
      if (r.ok) returned++; else pending++;
    }
    if (reason === 'expired') {
      this.addRep(stall.ownerPid, -REP_EXPIRE);
      this.journal({ kind: 'expire', state: 'done', ownerPid: stall.ownerPid, stallId: stall.id, reason: reason });
    } else {
      this.journal({ kind: 'close', state: 'done', ownerPid: stall.ownerPid, stallId: stall.id, reason: reason });
    }
    try { store.flush(); } catch (e) {}
    this.push(stall.ownerPid, {
      t: 'stallEnded', stallId: stall.id, reason: reason,
      returned: returned, pending: pending,
      totals: Object.assign({ sold: 0, gross: 0, tax: 0, net: 0 }, stall.totals || {})
    });
    if (stall.ownerPid) {
      try {
        this.hall.mail.system(stall.ownerPid, {
          title: reason === 'expired' ? '摊位已到期收摊' : '摊位已收摊',
          body: '摊位「' + stall.name + '」已结束。' +
            '成交 ' + int(stall.totals && stall.totals.sold) + ' 件 · 实收 ' + int(stall.totals && stall.totals.net) +
            ' 金币 · 退回商品 ' + returned + ' 件' + (pending ? ' · ' + pending + ' 件待邮箱腾空后自动退回' : '') + '。',
          refId: stall.id
        });
      } catch (e) {}
    }
    this.broadcastMap();
    return { ok: true, returned: returned, pending: pending };
  }

  /* ---------- 商品上架 ---------- */
  add(session, msg) {
    const pid = session && session.pid;
    const reqId = this.beginReq(session, msg);
    if (!reqId) return;
    if (!this.gate(session, reqId)) return;
    msg = msg || {};
    const stall = store.stallOf(String(msg.stallId || ''));
    if (!stall || stall.status !== 'open' || stall.expireAt <= this.now()) {
      return this.err(session, reqId, 'E_NO_STALL');
    }
    if (stall.ownerPid !== pid) return this.err(session, reqId, 'E_NOT_OWNER');
    if (this.activeEntries(stall).length >= MAX_ITEMS) return this.err(session, reqId, 'E_ITEM_FULL');
    const kind = String(msg.kind || 'equip');
    const price = int(msg.price);
    if (price < MIN_PRICE) return this.err(session, reqId, 'E_PRICE_RANGE', { min: MIN_PRICE });
    let entry = null;
    if (kind === 'equip') {
      entry = this.escrowEquip(session, reqId, stall, msg, price);
    } else if (kind === 'key') {
      entry = this.escrowKey(session, reqId, stall, msg, price);
    } else if (STACK_KINDS[kind]) {
      entry = this.escrowStack(session, reqId, stall, msg, price);
    } else {
      return this.err(session, reqId, 'E_ITEM_INVALID');
    }
    if (!entry) return;
    entry.id = 'si' + (++stall.itemSeq);
    entry.status = 'active';
    entry.createdAt = this.now();
    entry.soldAt = 0;
    stall.items.push(entry);
    store.stallSave(stall);
    this.journal({
      kind: 'add', state: 'active', ownerPid: pid, stallId: stall.id, itemId: entry.id,
      itemKind: entry.kind, stackId: entry.itemId, count: int(entry.count || 1), price: price
    });
    try { store.flush(); } catch (e) {}
    this.send(session, {
      t: 'stallAck', op: 'add', reqId: reqId, ok: true,
      stall: this.stallView(stall, pid), entry: this.entryView(entry, stall, pid)
    });
    this.broadcastMap();
  }

  /* 装备托管预检：只读快照，不改变任何账本 */
  equipPreview(pid, uid) {
    if (!uid || uid === '0' || uid === 'undefined') return { ok: false, code: 'E_ITEM_NOT_FOUND' };
    if (items.isEscrowedOrigin(pid, uid)) return { ok: false, code: 'E_ITEM_LOCKED' };
    const social = this.hall.social;
    if (social && social.locks.has(social.lockKey(pid, uid))) return { ok: false, code: 'E_ITEM_LOCKED' };
    const invItem = inventory.snapshot(pid).items.find(function (it) { return String(it.uid) === uid; });
    if (!invItem) return { ok: false, code: 'E_ITEM_NOT_FOUND' };
    if (invItem.slot || (social && social.inv.get(pid) && social.inv.get(pid).equipped.has(uid))) {
      return { ok: false, code: 'E_ITEM_EQUIPPED' };
    }
    const check = items.snapshotOfItem(invItem);
    if (!check.ok) return { ok: false, code: check.code || 'E_ITEM_INVALID' };
    return { ok: true, snapshot: check.snapshot };
  }
  takeEquip(pid, uid, price, stall) {
    const pre = this.equipPreview(pid, uid);
    if (!pre.ok) return pre;
    const cap = equipCap(pre.snapshot);
    if (price > cap) return { ok: false, code: 'E_PRICE_RANGE', extra: { min: MIN_PRICE, max: cap } };
    const reg = items.registerEscrow(pid, uid, pre.snapshot, stall.id);
    if (!reg.ok) return { ok: false, code: reg.code || 'E_ITEM_LOCKED' };
    try { inventory.merge(pid, [], [uid]); } catch (e) { console.error('[stall] inv remove failed', e.message); }
    this.removeTracked(pid, uid);
    this.addLock(pid, uid, stall.id);
    return {
      ok: true,
      entry: {
        kind: 'equip', escrowId: reg.item.itemId, originUid: uid,
        snapshot: pre.snapshot, count: 1, price: price
      }
    };
  }
  escrowEquip(session, reqId, stall, msg, price) {
    const r = this.takeEquip(session.pid, String(msg.uid == null ? '' : msg.uid), price, stall);
    if (!r.ok) { this.err(session, reqId, r.code, r.extra); return null; }
    return r.entry;
  }

  takeKey(pid, id, want, price) {
    const st = this.hall.keys.state(pid);
    const have = int(st.keys[id]);
    const take = Math.min(Math.max(1, int(want)), have, 99);
    if (have <= 0 || take <= 0) return { ok: false, code: 'E_STACK_SHORT', extra: { itemId: id, have: have } };
    const r = this.hall.keys.takeMany(pid, id, take);
    if (!r.ok) return { ok: false, code: 'E_STACK_SHORT', extra: { itemId: id, have: have } };
    return {
      ok: true,
      entry: { kind: 'key', itemId: id, count: take, price: price },
      clipped: take < int(want)
    };
  }
  escrowKey(session, reqId, stall, msg, price) {
    const pid = session.pid;
    const id = clamp(int(msg.itemId), 1, 6);
    const count = clamp(int(msg.count) || 1, 1, 99);
    const st = this.hall.keys.state(pid);
    if (int(st.keys[id]) < count) { this.err(session, reqId, 'E_STACK_SHORT', { itemId: id, have: int(st.keys[id]) }); return null; }
    if (price > KEY_CAP) { this.err(session, reqId, 'E_PRICE_RANGE', { min: MIN_PRICE, max: KEY_CAP }); return null; }
    const r = this.takeKey(pid, id, count, price);
    if (!r.ok) { this.err(session, reqId, r.code, r.extra); return null; }
    return r.entry;
  }

  takeStack(pid, kind, id, want, price) {
    const def = STACK_KINDS[kind];
    if (!def || !stackAllowed(kind, id)) return { ok: false, code: 'E_ITEM_INVALID' };
    const have = this.stackAvailable(pid, kind, id);
    const take = Math.min(Math.max(1, int(want)), have, def.max);
    if (have <= 0 || take <= 0) return { ok: false, code: 'E_STACK_SHORT', extra: { itemId: id, have: have } };
    /* p91：按服务端账本冻结实际入托数量，批量上架也走同一入口 */
    const frozen = stacks.freeze(pid, kind, id, take);
    if (!frozen.ok) return { ok: false, code: frozen.code || 'E_STACK_SHORT', extra: { itemId: id, have: frozen.have } };
    return {
      ok: true,
      entry: { kind: kind, itemId: id, count: take, price: price },
      clipped: take < int(want)
    };
  }
  escrowStack(session, reqId, stall, msg, price) {
    const pid = session.pid;
    const kind = String(msg.kind);
    const id = int(msg.itemId);
    const count = clamp(int(msg.count) || 1, 1, STACK_KINDS[kind].max);
    if (!stackAllowed(kind, id)) { this.err(session, reqId, 'E_ITEM_INVALID'); return null; }
    const cap = priceCapFor({ kind: kind, itemId: id });
    if (price > cap) { this.err(session, reqId, 'E_PRICE_RANGE', { min: MIN_PRICE, max: cap }); return null; }
    const have = this.stackAvailable(pid, kind, id);
    if (have < count) { this.err(session, reqId, 'E_STACK_SHORT', { itemId: id, have: have }); return null; }
    /* p91：上架冻结 —— 按服务端账本 a -> f，客户端无法重复上架同一批数量 */
    const frozen = stacks.freeze(pid, kind, id, count);
    if (!frozen.ok) { this.err(session, reqId, frozen.code || 'E_STACK_SHORT', { itemId: id, have: frozen.have }); return null; }
    return { kind: kind, itemId: id, count: count, price: price };
  }

  /* ---------- p89：批量上架 ----------
     一次多选：装备逐件，堆叠物可按 kind:itemId 合并；统一单价（按件）或统一倍率。
     服务端逐件校验 / 裁剪：数量以服务端权威账本为准，超出部分跳过而不是整批失败；
     同一装备 uid 第二次会出现托管锁 → 直接跳过，避免复制。 */
  addBatch(session, msg) {
    const pid = session && session.pid;
    const reqId = this.beginReq(session, msg);
    if (!reqId) return;
    if (!this.gate(session, reqId)) return;
    msg = msg || {};
    const stall = store.stallOf(String(msg.stallId || ''));
    if (!stall || stall.status !== 'open' || stall.expireAt <= this.now()) {
      return this.err(session, reqId, 'E_NO_STALL');
    }
    if (stall.ownerPid !== pid) return this.err(session, reqId, 'E_NOT_OWNER');
    const list = Array.isArray(msg.items) ? msg.items.slice(0, BATCH_MAX) : [];
    if (!list.length) return this.err(session, reqId, 'E_BATCH_EMPTY');
    const mode = msg.priceMode === 'multiplier' ? 'multiplier' : 'unit';
    const unitPrice = int(msg.unitPrice);
    let mult = Number(msg.multiplier);
    if (!Number.isFinite(mult) || mult <= 0) mult = 1;
    mult = clamp(mult, 0.1, 10);
    if (mode === 'unit' && unitPrice < MIN_PRICE) {
      return this.err(session, reqId, 'E_PRICE_RANGE', { min: MIN_PRICE });
    }
    const mergeSame = msg.mergeSame !== false;
    /* 归一化：非法条目丢弃，重复堆叠条目合并，数量先夹到单条上限 */
    const picks = [];
    for (const raw of list) {
      if (!raw) continue;
      const kind = String(raw.kind || '');
      if (kind === 'equip') {
        picks.push({ kind: 'equip', uid: String(raw.uid == null ? '' : raw.uid), count: 1, base: int(raw.base) || int(raw.price) });
        continue;
      }
      if (kind !== 'key' && !STACK_KINDS[kind]) continue;
      const id = int(raw.itemId);
      if (kind !== 'key' && !stackAllowed(kind, id)) continue;
      if (kind === 'key' && !(id >= 1 && id <= 6)) continue;
      const max = kind === 'key' ? 99 : STACK_KINDS[kind].max;
      const count = clamp(int(raw.count) || 1, 1, max);
      const base = int(raw.base) || int(raw.price);
      const hit = mergeSame ? picks.find(function (p) { return p.kind === kind && p.itemId === id; }) : null;
      if (hit) { hit.count = Math.min(max, hit.count + count); hit.base = Math.max(hit.base || 0, base); }
      else picks.push({ kind: kind, itemId: id, count: count, base: base });
    }
    if (!picks.length) return this.err(session, reqId, 'E_BATCH_EMPTY');
    const added = [];
    const skipped = [];
    let clipped = 0;
    let room = MAX_ITEMS - this.activeEntries(stall).length;
    for (const pick of picks) {
      if (room <= 0) { skipped.push({ key: pick.kind + ':' + (pick.uid || pick.itemId), code: 'E_ITEM_FULL' }); continue; }
      let entry = null;
      let clip = false;
      if (pick.kind === 'equip') {
        const pre = this.equipPreview(pid, pick.uid);
        if (!pre.ok) { skipped.push({ key: 'equip:' + pick.uid, code: pre.code }); continue; }
        const cap = equipCap(pre.snapshot);
        const price = mode === 'unit' ? unitPrice : Math.round((pick.base || 0) * mult);
        if (price < MIN_PRICE) { skipped.push({ key: 'equip:' + pick.uid, code: 'E_PRICE_RANGE' }); continue; }
        const r = this.takeEquip(pid, pick.uid, Math.min(price, cap), stall);
        if (!r.ok) { skipped.push({ key: 'equip:' + pick.uid, code: r.code }); continue; }
        entry = r.entry;
      } else {
        const cap = priceCapFor({ kind: pick.kind, itemId: pick.itemId });
        const perUnit = mode === 'unit' ? unitPrice : null;
        const price = perUnit == null
          ? Math.round((pick.base || 0) * mult)
          : perUnit * pick.count;
        if (price < MIN_PRICE) { skipped.push({ key: pick.kind + ':' + pick.itemId, code: 'E_PRICE_RANGE' }); continue; }
        const finalPrice = Math.min(price, cap);
        const r = pick.kind === 'key'
          ? this.takeKey(pid, pick.itemId, pick.count, finalPrice)
          : this.takeStack(pid, pick.kind, pick.itemId, pick.count, finalPrice);
        if (!r.ok) { skipped.push({ key: pick.kind + ':' + pick.itemId, code: r.code }); continue; }
        entry = r.entry;
        clip = !!r.clipped || finalPrice < price;
        /* 单价模式：服务端按实际件数重新计价，裁剪后不许多收 */
        if (perUnit != null) entry.price = Math.min(cap, perUnit * int(entry.count));
      }
      entry.id = 'si' + (++stall.itemSeq);
      entry.status = 'active';
      entry.createdAt = this.now();
      entry.soldAt = 0;
      stall.items.push(entry);
      added.push(entry);
      room--;
      if (clip) clipped++;
      this.journal({
        kind: 'add', state: 'active', ownerPid: pid, stallId: stall.id, itemId: entry.id,
        itemKind: entry.kind, stackId: entry.itemId, count: int(entry.count || 1),
        price: int(entry.price), batch: true
      });
    }
    if (!added.length) {
      this.journal({
        kind: 'batch', state: 'empty', ownerPid: pid, stallId: stall.id,
        added: 0, skipped: skipped.length
      });
      try { store.flush(); } catch (e) {}
      return this.send(session, {
        t: 'stallAck', op: 'addBatch', reqId: reqId, ok: false,
        code: 'E_BATCH_EMPTY', msg: '没有可上架的商品（可能数量不足或已被锁定）',
        stall: this.stallView(stall, pid), added: [], skipped: skipped, me: this.me(pid)
      });
    }
    store.stallSave(stall);
    this.journal({
      kind: 'batch', state: 'done', ownerPid: pid, stallId: stall.id,
      added: added.length, clipped: clipped, skipped: skipped.length
    });
    try { store.flush(); } catch (e) {}
    this.send(session, {
      t: 'stallAck', op: 'addBatch', reqId: reqId, ok: true,
      stall: this.stallView(stall, pid),
      added: added.map(e => this.entryView(e, stall, pid)),
      addedCount: added.length, clipped: clipped, skipped: skipped,
      me: this.me(pid)
    });
    this.broadcastMap();
  }

  /* ---------- 下架 ---------- */
  remove(session, msg) {
    const pid = session && session.pid;
    const reqId = this.beginReq(session, msg);
    if (!reqId) return;
    const stall = store.stallOf(String(msg && msg.stallId || ''));
    if (!stall || stall.status !== 'open') return this.err(session, reqId, 'E_NO_STALL');
    if (stall.ownerPid !== pid) return this.err(session, reqId, 'E_NOT_OWNER');
    const entry = (stall.items || []).find(function (it) { return it && it.id === String(msg.itemId || '') && it.status === 'active'; });
    if (!entry) return this.err(session, reqId, 'E_ITEM_NOT_FOUND');
    const r = this.returnEntry(stall, entry, 'remove');
    this.send(session, {
      t: 'stallAck', op: 'remove', reqId: reqId, ok: true,
      stallId: stall.id, itemId: entry.id, pending: !r.ok,
      msg: r.ok ? '已下架，商品通过邮件退回' : '已下架；邮箱已满，商品暂存摊位稍后重试',
      stall: this.stallView(stall, pid)
    });
    this.journal({ kind: 'remove', state: r.ok ? 'returned' : 'return_pending', ownerPid: pid, stallId: stall.id, itemId: entry.id });
    try { store.flush(); } catch (e) {}
    this.broadcastMap();
  }

  /* 退回单件：装备 / 堆叠物 / 钥匙都走邮件；邮件满则标记重试 */
  returnEntry(stall, entry, reason) {
    if (!entry || entry.status !== 'active') return { ok: false };
    const now = this.now();
    const titleMap = { expire: '摆摊到期退回', remove: '摆摊下架退回', manual: '摆摊收摊退回', expired: '摆摊到期退回' };
    const title = titleMap[reason] || '摆摊退回';
    const name = entry.kind === 'equip'
      ? ((entry.snapshot && entry.snapshot.name) || '装备')
      : stackName(entry.kind, entry.itemId);
    const count = int(entry.count || 1);
    const attachItems = entry.kind === 'equip'
      ? [Object.assign({ kind: 'equip' }, entry.snapshot)]
      : [{ kind: entry.kind, id: int(entry.itemId), count: count }];
    if (entry.kind === 'forge') attachItems[0] = { kind: 'forge', id: int(entry.itemId), count: count };
    /* p91：药水/卷轴/锻造材料在收摊时已即时退回服务端账本，邮件附件只做展示，
       领取时不再入账（granted=true），避免双发；钥匙仍由 Mail.claim 写钥匙账本 */
    if (entry.kind === 'potion' || entry.kind === 'scroll' || entry.kind === 'forge') attachItems[0].granted = true;
    /* 钥匙附件由 Mail.claim 写入钥匙账本，这里不能再 add，避免双发 */
    const mr = this.hall.mail.system(stall.ownerPid, {
      title: title,
      body: '你的「' + name + (count > 1 ? ' ×' + count : '') + '」已退回，请到邮箱领取。',
      attach: { items: attachItems },
      refId: stall.id + ':' + entry.id
    });
    if (!mr.ok) {
      entry.returnPending = true;
      entry.returnReason = reason;
      entry.nextReturnAt = now + RETURN_RETRY_MS;
      store.stallSave(stall);
      this.journal({
        kind: 'return', state: 'return_pending', ownerPid: stall.ownerPid, stallId: stall.id,
        itemId: entry.id, reason: mr.code || 'MAIL_FULL'
      });
      return { ok: false, code: mr.code || 'MAIL_FULL' };
    }
    entry.status = 'returned';
    entry.returnedAt = now;
    entry.returnPending = false;
    entry.nextReturnAt = 0;
    entry.returnMailId = mr.mail.id;
    store.stallSave(stall);
    if (entry.kind === 'equip') {
      try { items.markReturned(entry.escrowId, stall.ownerPid); } catch (e) {}
      this.releaseLock(stall.ownerPid, entry.originUid, stall.id);
    } else if (entry.kind === 'potion' || entry.kind === 'scroll' || entry.kind === 'forge') {
      /* 撤销/收摊：冻结量退回可用账本 */
      stacks.release(stall.ownerPid, entry.kind, entry.itemId, count);
    }
    this.journal({
      kind: 'return', state: 'returned', ownerPid: stall.ownerPid, stallId: stall.id,
      itemId: entry.id, count: count
    });
    return { ok: true, mailId: mr.mail.id };
  }

  /* ---------- 购买 / 成交结算 ----------
     p89：一口价与议价接受共用同一套结算，保证 5% 税、托管交割与三方账本一致 */
  settleEntry(stall, entry, buyerPid, price, source) {
    const now = this.now();
    const state = this.hall.wallet.state(buyerPid);
    if (state.gold < price) return { ok: false, code: 'E_BALANCE', extra: { price: price, gold: state.gold } };
    const bagOk = inventory.hasRoom(buyerPid);
    const mailOk = this.mailRoom(buyerPid);
    if (entry.kind === 'equip' && !bagOk && !mailOk) return { ok: false, code: 'E_BAG_FULL' };
    /* 单进程临界区：先锁商品，再扣款 / 入账 / 交割 */
    entry.status = 'locked';
    entry.lockedAt = now;
    const deb = this.hall.wallet.debit(buyerPid, { gold: price }, 'stall_buy', stall.id);
    if (!deb.ok) { entry.status = 'active'; entry.lockedAt = 0; return { ok: false, code: 'E_BALANCE' }; }
    const tax = taxOf(price);
    const net = Math.max(0, price - tax);
    const credit = this.hall.wallet.credit(stall.ownerPid, { gold: net }, 'stall_sale', stall.id);
    if (!credit.ok) {
      this.hall.wallet.credit(buyerPid, { gold: price }, 'stall_refund', stall.id);
      entry.status = 'active';
      entry.lockedAt = 0;
      return { ok: false, code: 'E_SOLD' };
    }
    if (tax > 0) {
      try {
        store.addWalletTx({
          id: 'wst' + now.toString(36) + '-' + entry.id,
          pid: SINK_PID, type: 'stall_tax', gold: tax, diamond: 0,
          balanceGold: 0, balanceDiamond: 0, refId: stall.id, at: now
        });
      } catch (e) {}
    }
    let delivered = null;
    let channel = 'bag';
    let mailId = '';
    try {
      if (entry.kind === 'equip') {
        if (bagOk) delivered = items.materialize(buyerPid, entry.snapshot);
        if (!delivered) {
          channel = 'mail';
          const mr = this.hall.mail.system(buyerPid, {
            title: '摆摊成交',
            body: '你购买的「' + ((entry.snapshot && entry.snapshot.name) || '装备') + '」已送达。背包已满，暂存邮箱。',
            attach: { items: [Object.assign({ kind: 'equip' }, entry.snapshot)] },
            refId: stall.id + ':' + entry.id
          });
          if (!mr.ok) throw new Error('MAIL_FULL');
          mailId = mr.mail.id;
        }
      } else if (entry.kind === 'key') {
        this.hall.keys.add(buyerPid, entry.itemId, int(entry.count || 1));
      } else {
        /* 药水 / 卷轴 / 精铁魂屑：服务端记账后把物品并入 loot，由客户端本地背包落地 */
        const loot = {
          kind: entry.kind, id: int(entry.itemId), count: int(entry.count || 1)
        };
        const p = this.hall.players.get(buyerPid);
        if (p && p.send) p.send({ t: 'loot', from: 'stall', items: [loot] });
        else {
          channel = 'mail';
          const mr = this.hall.mail.system(buyerPid, {
            title: '摆摊成交',
            body: '你购买的「' + stackName(entry.kind, entry.itemId) + ' ×' + int(entry.count || 1) + '」已送达。',
            /* p91：成交时服务端已给买家账本入账，邮件附件只展示，避免重复入账 */
            attach: { items: [Object.assign({ granted: true }, loot)] },
            refId: stall.id + ':' + entry.id
          });
          if (!mr.ok) throw new Error('MAIL_FULL');
          mailId = mr.mail.id;
        }
      }
    } catch (e) {
      this.hall.wallet.credit(buyerPid, { gold: price }, 'stall_refund', stall.id);
      this.hall.wallet.debit(stall.ownerPid, { gold: net }, 'stall_refund', stall.id);
      entry.status = 'active';
      entry.lockedAt = 0;
      this.journal({
        kind: source === 'offer' ? 'offer_accept' : 'buy', state: 'failed',
        ownerPid: stall.ownerPid, buyerPid: buyerPid, stallId: stall.id,
        itemId: entry.id, reason: String(e && e.message || 'deliver')
      });
      try { store.flush(); } catch (e2) {}
      return { ok: false, code: 'E_BAG_FULL' };
    }
    entry.status = 'sold';
    entry.soldAt = now;
    entry.soldPrice = price;
    entry.lockedAt = 0;
    entry.buyerPid = buyerPid;
    entry.buyerName = this.profileName(buyerPid);
    entry.delivery = { channel: channel, mailId: mailId || '' };
    /* p91：栈商品成交 —— 卖家冻结量扣减，买家可用量入账（服务端权威） */
    if (entry.kind === 'potion' || entry.kind === 'scroll' || entry.kind === 'forge') {
      stacks.settle(stall.ownerPid, entry.kind, entry.itemId, int(entry.count || 1));
      stacks.grant(buyerPid, entry.kind, entry.itemId, int(entry.count || 1));
    }
    if (entry.kind === 'equip') {
      try { items.markSold(entry.escrowId, buyerPid); } catch (e) {}
      this.releaseLock(stall.ownerPid, entry.originUid, stall.id);
    }
    return {
      ok: true, now: now, tax: tax, net: net, delivered: delivered,
      channel: channel, mailId: mailId || '',
      txBuyer: deb.tx && deb.tx.id, txSeller: credit.tx && credit.tx.id
    };
  }
  finishSale(stall, entry, buyerPid, price, trade) {
    stall.totals = Object.assign({ sold: 0, gross: 0, tax: 0, net: 0 }, stall.totals || {});
    stall.totals.sold += 1;
    stall.totals.gross += price;
    stall.totals.tax += trade.tax;
    stall.totals.net += trade.net;
    store.stallSave(stall);
    this.addRep(stall.ownerPid, REP_WIN);
    this.journal({
      kind: 'buy', state: 'done', ownerPid: stall.ownerPid, buyerPid: buyerPid, stallId: stall.id,
      itemId: entry.id, itemKind: entry.kind, count: int(entry.count || 1),
      price: price, tax: trade.tax, net: trade.net, channel: trade.channel,
      txBuyer: trade.txBuyer, txSeller: trade.txSeller
    });
    try { store.flush(); } catch (e) {}
    const itemName = entry.kind === 'equip'
      ? ((entry.snapshot && entry.snapshot.name) || '装备')
      : stackName(entry.kind, entry.itemId);
    this.push(stall.ownerPid, {
      t: 'stallSold', stallId: stall.id, itemId: entry.id, name: itemName,
      price: price, tax: trade.tax, net: trade.net, buyerName: entry.buyerName,
      totals: stall.totals
    });
    try {
      this.hall.mail.system(stall.ownerPid, {
        title: '摆摊成交通知',
        body: '你的「' + itemName + (int(entry.count) > 1 ? ' ×' + int(entry.count) : '') +
          '」以 ' + price + ' 金币成交，扣除 5% 成交税后实收 ' + trade.net + ' 金币。',
        refId: stall.id + ':' + entry.id
      });
    } catch (e) {}
    return itemName;
  }
  buyAckFor(stall, entry, buyerPid, price, trade, itemName) {
    return {
      t: 'stallBuyAck', ok: true, stallId: stall.id, itemId: entry.id,
      name: itemName, count: int(entry.count || 1), price: price,
      item: entry.kind === 'equip' ? Object.assign({ uid: trade.delivered ? trade.delivered.uid : 0 }, items.viewOf(entry.snapshot)) : null,
      channel: trade.channel, mailId: trade.mailId || '',
      wallet: this.hall.wallet.state(buyerPid),
      /* p100：购买后返回服务端权威堆叠，客户端据此校准背包显示 */
      me: this.me(buyerPid)
    };
  }
  buy(session, msg) {
    const pid = session && session.pid;
    const reqId = this.beginReq(session, msg);
    if (!reqId) return;
    if (!this.gate(session, reqId)) return;
    msg = msg || {};
    const now = this.now();
    const stall = store.stallOf(String(msg.stallId || ''));
    if (!stall || stall.status !== 'open') return this.err(session, reqId, 'E_SOLD');
    if (now >= stall.expireAt) { this.endStall(stall, 'expired'); return this.err(session, reqId, 'E_SOLD'); }
    const entry = (stall.items || []).find(function (it) { return it && it.id === String(msg.itemId || '') && it.status === 'active'; });
    if (!entry) return this.err(session, reqId, 'E_SOLD');
    if (stall.ownerPid === pid) return this.err(session, reqId, 'E_SELF_BUY');
    if (!this.rateOk(this.buyTimes, pid, BUY_PER_MIN, now)) return this.err(session, reqId, 'E_RATE');
    const price = int(entry.price);
    const trade = this.settleEntry(stall, entry, pid, price, 'buy');
    if (!trade.ok) return this.err(session, reqId, trade.code, trade.extra);
    const itemName = this.finishSale(stall, entry, pid, price, trade);
    const ack = this.buyAckFor(stall, entry, pid, price, trade, itemName);
    ack.reqId = reqId;
    this.send(session, ack);
    this.broadcastMap();
  }

  /* ---------- p89：议价 ----------
     买家出价 < 标价，且 >= 标价 50%（不低于最低价）；同一买家对同一商品最多 3 次，
     同一商品同时只能有 1 条待回应议价；60 秒未处理自动超时。 */
  findOffer(stall, offerId) {
    return (stall && stall.offers || []).find(function (o) { return o && o.id === String(offerId || ''); }) || null;
  }
  trimOffers(stall) {
    if (!stall || !Array.isArray(stall.offers)) return;
    if (stall.offers.length <= OFFER_KEEP) return;
    const pending = stall.offers.filter(function (o) { return o && o.status === 'pending'; });
    const rest = stall.offers.filter(function (o) { return o && o.status !== 'pending'; }).slice(-(OFFER_KEEP - pending.length));
    stall.offers = rest.concat(pending).sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
  }
  offerErrMsg(code) { return ERR_MSG[code] || '议价失败'; }
  offer(session, msg) {
    const pid = session && session.pid;
    const reqId = this.beginReq(session, msg);
    if (!reqId) return;
    if (!this.gate(session, reqId)) return;
    msg = msg || {};
    const now = this.now();
    const stall = store.stallOf(String(msg.stallId || ''));
    if (!stall || stall.status !== 'open') return this.err(session, reqId, 'E_NO_STALL');
    if (now >= stall.expireAt) { this.endStall(stall, 'expired'); return this.err(session, reqId, 'E_NO_STALL'); }
    if (stall.ownerPid === pid) return this.err(session, reqId, 'E_SELF_BUY');
    const entry = (stall.items || []).find(function (it) { return it && it.id === String(msg.itemId || '') && it.status === 'active'; });
    if (!entry) return this.err(session, reqId, 'E_SOLD');
    const listPrice = int(entry.price);
    const price = int(msg.price);
    const floor = offerFloor(listPrice);
    if (price <= 0) return this.err(session, reqId, 'E_BAD_REQ');
    if (price >= listPrice) return this.err(session, reqId, 'E_OFFER_HIGH', { price: price, listPrice: listPrice });
    if (price < floor) return this.err(session, reqId, 'E_OFFER_LOW', { min: floor, max: listPrice - 1 });
    if (!this.rateOk(this.offerTimes, pid, OFFER_PER_MIN, now)) return this.err(session, reqId, 'E_RATE');
    stall.offers = Array.isArray(stall.offers) ? stall.offers : [];
    const same = stall.offers.filter(function (o) { return o.buyerPid === pid && o.entryId === entry.id; });
    if (same.some(function (o) { return o.status === 'pending'; })) return this.err(session, reqId, 'E_OFFER_DUP');
    if (same.length >= OFFER_PER_ENTRY) return this.err(session, reqId, 'E_OFFER_LIMIT');
    const offer = {
      id: 'of' + (++stall.offerSeq), entryId: entry.id,
      buyerPid: pid, buyerName: this.profileName(pid),
      price: price, listPrice: listPrice,
      status: 'pending', createdAt: now, expireAt: now + OFFER_TIMEOUT_MS,
      resultAt: 0
    };
    stall.offers.push(offer);
    this.trimOffers(stall);
    store.stallSave(stall);
    this.journal({
      kind: 'offer', state: 'pending', ownerPid: stall.ownerPid, buyerPid: pid,
      stallId: stall.id, itemId: entry.id, offerId: offer.id, price: price
    });
    try { store.flush(); } catch (e) {}
    this.send(session, {
      t: 'stallAck', op: 'offer', reqId: reqId, ok: true,
      stallId: stall.id, offer: this.offerView(offer, stall, pid),
      stall: this.stallView(stall, pid), me: this.me(pid)
    });
    this.push(stall.ownerPid, {
      t: 'stallOffer', role: 'seller', stallId: stall.id, offerId: offer.id,
      entryId: entry.id, price: price, listPrice: listPrice,
      buyerName: offer.buyerName, itemName: this.offerView(offer, stall, pid).itemName,
      expireAt: offer.expireAt, timeoutMs: OFFER_TIMEOUT_MS
    });
  }
  rejectOffer(session, msg) {
    const pid = session && session.pid;
    const reqId = this.beginReq(session, msg);
    if (!reqId) return;
    const stall = store.stallOf(String(msg && msg.stallId || ''));
    if (!stall || stall.status !== 'open') return this.err(session, reqId, 'E_NO_STALL');
    if (stall.ownerPid !== pid) return this.err(session, reqId, 'E_NOT_OWNER');
    const offer = this.findOffer(stall, msg && msg.offerId);
    if (!offer || offer.status !== 'pending') return this.err(session, reqId, 'E_OFFER_GONE');
    offer.status = 'rejected';
    offer.resultAt = this.now();
    store.stallSave(stall);
    this.journal({
      kind: 'offer', state: 'rejected', ownerPid: pid, buyerPid: offer.buyerPid,
      stallId: stall.id, itemId: offer.entryId, offerId: offer.id, price: int(offer.price)
    });
    try { store.flush(); } catch (e) {}
    this.send(session, {
      t: 'stallAck', op: 'offerReject', reqId: reqId, ok: true,
      stallId: stall.id, offerId: offer.id, stall: this.stallView(stall, pid), me: this.me(pid)
    });
    this.push(offer.buyerPid, {
      t: 'stallOfferResult', status: 'rejected', stallId: stall.id, offerId: offer.id,
      entryId: offer.entryId, price: int(offer.price), msg: '卖家拒绝了你的议价'
    });
  }
  acceptOffer(session, msg) {
    const pid = session && session.pid;
    const reqId = this.beginReq(session, msg);
    if (!reqId) return;
    const stall = store.stallOf(String(msg && msg.stallId || ''));
    if (!stall || stall.status !== 'open') return this.err(session, reqId, 'E_NO_STALL');
    if (stall.ownerPid !== pid) return this.err(session, reqId, 'E_NOT_OWNER');
    if (this.now() >= stall.expireAt) { this.endStall(stall, 'expired'); return this.err(session, reqId, 'E_NO_STALL'); }
    const offer = this.findOffer(stall, msg && msg.offerId);
    if (!offer || offer.status !== 'pending') return this.err(session, reqId, 'E_OFFER_GONE');
    if (this.now() >= offer.expireAt) {
      this.expireOffer(stall, offer, 'timeout');
      return this.err(session, reqId, 'E_OFFER_GONE');
    }
    const entry = (stall.items || []).find(function (it) { return it && it.id === offer.entryId && it.status === 'active'; });
    if (!entry) {
      offer.status = 'failed';
      offer.resultAt = this.now();
      store.stallSave(stall);
      this.push(offer.buyerPid, {
        t: 'stallOfferResult', status: 'failed', stallId: stall.id, offerId: offer.id,
        entryId: offer.entryId, msg: '商品已不可购买'
      });
      return this.err(session, reqId, 'E_SOLD');
    }
    const price = int(offer.price);
    const trade = this.settleEntry(stall, entry, offer.buyerPid, price, 'offer');
    if (!trade.ok) {
      offer.status = 'failed';
      offer.resultAt = this.now();
      store.stallSave(stall);
      this.journal({
        kind: 'offer_accept', state: 'failed', ownerPid: pid, buyerPid: offer.buyerPid,
        stallId: stall.id, itemId: entry.id, offerId: offer.id, price: price, reason: trade.code
      });
      try { store.flush(); } catch (e) {}
      this.push(offer.buyerPid, {
        t: 'stallOfferResult', status: 'failed', stallId: stall.id, offerId: offer.id,
        entryId: offer.entryId, price: price, msg: this.offerErrMsg(trade.code)
      });
      return this.err(session, reqId, trade.code, trade.extra);
    }
    offer.status = 'accepted';
    offer.resultAt = this.now();
    offer.acceptedPrice = price;
    const itemName = this.finishSale(stall, entry, offer.buyerPid, price, trade);
    this.cancelOffers(stall, entry.id, offer.id, 'sold');
    this.journal({
      kind: 'offer_accept', state: 'done', ownerPid: pid, buyerPid: offer.buyerPid,
      stallId: stall.id, itemId: entry.id, offerId: offer.id,
      price: price, tax: trade.tax, net: trade.net
    });
    store.stallSave(stall);
    try { store.flush(); } catch (e) {}
    this.send(session, {
      t: 'stallAck', op: 'offerAccept', reqId: reqId, ok: true,
      stallId: stall.id, offerId: offer.id, itemId: entry.id, itemName: itemName,
      price: price, tax: trade.tax, net: trade.net,
      stall: this.stallView(stall, pid), me: this.me(pid)
    });
    const ack = this.buyAckFor(stall, entry, offer.buyerPid, price, trade, itemName);
    ack.offerId = offer.id;
    ack.via = 'offer';
    this.push(offer.buyerPid, ack);
    this.push(offer.buyerPid, {
      t: 'stallOfferResult', status: 'accepted', stallId: stall.id, offerId: offer.id,
      entryId: offer.entryId, price: price, name: itemName,
      msg: '卖家接受了你的议价，已按 ' + price + ' 金币成交'
    });
    this.broadcastMap();
  }
  cancelOffers(stall, entryId, keepId, reason) {
    if (!stall || !Array.isArray(stall.offers)) return 0;
    let n = 0;
    for (const o of stall.offers) {
      if (!o || o.status !== 'pending') continue;
      if (String(o.entryId) !== String(entryId)) continue;
      if (keepId && o.id === keepId) continue;
      o.status = 'cancelled';
      o.resultAt = this.now();
      n++;
      this.push(o.buyerPid, {
        t: 'stallOfferResult', status: 'cancelled', stallId: stall.id, offerId: o.id,
        entryId: o.entryId, price: int(o.price),
        msg: reason === 'sold' ? '商品已被他人买走' : '摊位已结束，议价取消'
      });
    }
    if (n) store.stallSave(stall);
    return n;
  }
  expireOffer(stall, offer, why) {
    offer.status = 'expired';
    offer.resultAt = this.now();
    store.stallSave(stall);
    this.journal({
      kind: 'offer', state: 'expired', ownerPid: stall.ownerPid, buyerPid: offer.buyerPid,
      stallId: stall.id, itemId: offer.entryId, offerId: offer.id, price: int(offer.price),
      reason: why || 'timeout'
    });
    this.push(offer.buyerPid, {
      t: 'stallOfferResult', status: 'expired', stallId: stall.id, offerId: offer.id,
      entryId: offer.entryId, price: int(offer.price),
      msg: '议价 60 秒未获回应，已自动失效'
    });
    this.push(stall.ownerPid, {
      t: 'stallOffer', role: 'seller', stallId: stall.id, offerId: offer.id, expired: true
    });
  }

  /* ---------- p89：离线摆摊汇总 ---------- */
  summaryOf(stall) {
    if (!stall) return null;
    const sold = [];
    const returned = [];
    let pending = 0;
    for (const e of (stall.items || [])) {
      if (!e) continue;
      const name = e.kind === 'equip'
        ? ((e.snapshot && e.snapshot.name) || '装备')
        : stackName(e.kind, e.itemId);
      if (e.status === 'sold') {
        const price = int(e.soldPrice || e.price);
        sold.push({
          name: name, count: int(e.count || 1), price: price,
          tax: taxOf(price), net: Math.max(0, price - taxOf(price)),
          buyerName: e.buyerName || ''
        });
      } else if (e.status === 'returned') {
        returned.push({ name: name, count: int(e.count || 1) });
      }
      if (e.returnPending) pending++;
    }
    return {
      stallId: stall.id, name: stall.name, reason: stall.closeReason || 'closed',
      closedAt: stall.closedAt || 0, createdAt: stall.createdAt || 0,
      totals: Object.assign({ sold: 0, gross: 0, tax: 0, net: 0 }, stall.totals || {}),
      sold: sold.slice(-50), soldCount: sold.length,
      returned: returned.slice(-50), returnedCount: returned.length,
      pending: pending
    };
  }
  summaryOnLogin(pid) {
    if (!pid) return null;
    const prof = store.profile(pid);
    const seen = int(prof.stallSummarySeen);
    let best = null;
    for (const s of store.stallsAll()) {
      if (!s || s.ownerPid !== pid) continue;
      if (s.status === 'open') continue;
      if (!s.closedAt) continue;
      if (this.now() - s.closedAt > SUMMARY_WINDOW_MS) continue;
      if (int(s.closedAt) <= seen) continue;
      if (!best || int(s.closedAt) > int(best.closedAt)) best = s;
    }
    return best ? this.summaryOf(best) : null;
  }
  ackSummary(session, msg) {
    const pid = session && session.pid;
    if (!pid) return;
    const stall = store.stallOf(String(msg && msg.stallId || ''));
    if (!stall || stall.ownerPid !== pid) return;
    store.updateProfile(pid, { stallSummarySeen: int(stall.closedAt) || this.now() });
    try { store.flush(); } catch (e) {}
    this.send(session, { t: 'stallSummaryAck', reqId: String(msg && msg.reqId || ''), stallId: stall.id, ok: true });
  }

  /* ---------- 查询 ---------- */
  browse(session, msg) {
    const pid = session && session.pid;
    if (!pid) return this.err(session, '', 'E_BAD_REQ');
    msg = msg || {};
    const now = this.now();
    for (const s of this.openStalls()) if (now >= s.expireAt) this.endStall(s, 'expired');
    const pageSize = 8;
    const rows = [];
    for (const s of this.openStalls()) {
      for (const e of (s.items || [])) {
        if (e.status !== 'active') continue;
        rows.push({
          stallId: s.id, stallName: s.name, ownerPid: s.ownerPid, ownerName: s.ownerName,
          x: s.x, y: s.y, remainMs: Math.max(0, s.expireAt - now),
          entry: this.entryView(e, s, pid)
        });
      }
    }
    const total = rows.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = clamp(int(msg.page) || 1, 1, pages);
    const slice = rows.slice((page - 1) * pageSize, page * pageSize);
    this.send(session, {
      t: 'stallBrowse', reqId: String(msg.reqId || ''), rows: slice,
      total: total, page: page, pages: pages, me: this.me(pid), serverTs: now
    });
  }

  get(session, msg) {
    const pid = session && session.pid;
    if (!pid) return this.err(session, '', 'E_BAD_REQ');
    const stall = store.stallOf(String(msg && msg.stallId || ''));
    if (!stall) return this.err(session, String(msg && msg.reqId || ''), 'E_NO_STALL');
    if (stall.status === 'open' && this.now() >= stall.expireAt) this.endStall(stall, 'expired');
    this.send(session, {
      t: 'stallState', reqId: String(msg && msg.reqId || ''), ok: true,
      stall: this.stallView(stall, pid), me: this.me(pid)
    });
  }

  mine(session, msg) {
    const pid = session && session.pid;
    if (!pid) return this.err(session, '', 'E_BAD_REQ');
    /* p96：首次进入摆摊面板即按当前背包建立权威账本（与开业共用同一迁移入口） */
    const mig = this.syncStacks(pid, msg && msg.stacks);
    if (mig && mig.imported) {
      this.journal({ kind: 'migrate', state: 'done', ownerPid: pid, from: mig.from, stacks: stacks.summary(pid) });
    }
    const stall = this.myStall(pid);
    this.send(session, {
      t: 'stallState', reqId: String(msg && msg.reqId || ''), ok: true,
      stall: stall ? this.stallView(stall, pid) : null,
      me: this.me(pid), mine: true
    });
  }

  ledger(session, msg) {
    const pid = session && session.pid;
    if (!pid) return this.err(session, '', 'E_BAD_REQ');
    const kinds = ['buy', 'open', 'close', 'expire', 'offer_accept'];
    const rows = store.stallJournalAll().filter(function (e) {
      return e && e.ownerPid === pid && kinds.indexOf(e.kind) >= 0;
    }).slice(-20).reverse();
    this.send(session, { t: 'stallLedger', reqId: String(msg && msg.reqId || ''), rows: rows });
  }

  map(session) {
    this.send(session, { t: 'stallMap', stalls: this.mapRows(), ts: this.now() });
  }

  /* ---------- 定时 ---------- */
  tick(now) {
    now = Number(now) || this.now();
    try {
      for (const s of this.openStalls()) {
        if (now >= s.expireAt) { this.endStall(s, 'expired'); continue; }
        /* p89：议价 60 秒超时 */
        for (const o of (s.offers || [])) {
          if (o && o.status === 'pending' && now >= (o.expireAt || 0)) this.expireOffer(s, o, 'timeout');
        }
      }
      for (const s of store.stallsAll()) {
        for (const e of (s.items || [])) {
          if (e && e.status === 'active' && e.returnPending && (!e.nextReturnAt || now >= e.nextReturnAt)) {
            if (s.status === 'open') e.returnPending = false;
            else this.returnEntry(s, e, e.returnReason || 'manual');
          }
        }
      }
    } catch (e) { console.error('[stall] tick failed', e.message); }
    this.cleanReqs();
    if (now - this.lastPrune > 3600000) {
      this.lastPrune = now;
      try { store.stallPrune(now); } catch (e) {}
    }
  }

  /* ---------- 启动恢复 ---------- */
  recover() {
    const now = this.now();
    let closed = 0;
    let moved = 0;
    /* p89：恢复时把旧坐标 / 重复坐标的摊位迁到当前热点网格，保证不重叠 */
    const used = {};
    for (const s of this.openStalls()) {
      const key = s.x + ',' + s.y;
      const legal = SPOTS.some(function (sp) { return sp.x === s.x && sp.y === s.y; });
      if (!legal || used[key]) {
        const free = SPOTS.find(function (sp) { return !used[sp.x + ',' + sp.y]; });
        if (free) { s.x = free.x; s.y = free.y; store.stallSave(s); moved++; }
      }
      used[s.x + ',' + s.y] = 1;
    }
    for (const s of this.openStalls()) {
      if (now >= s.expireAt) { this.endStall(s, 'expired'); closed++; continue; }
      for (const e of (s.items || [])) {
        if (e && e.status === 'locked' && now - (e.lockedAt || 0) > 120000) {
          e.status = 'active'; e.lockedAt = 0;
        }
        if (e && e.kind === 'equip' && e.status === 'active' && e.originUid != null) {
          this.addLock(s.ownerPid, e.originUid, s.id);
        }
        if (e && e.status === 'active' && e.returnPending && now >= (e.nextReturnAt || 0)) {
          this.returnEntry(s, e, e.returnReason || 'manual');
        }
      }
    }
    if (closed || moved) {
      console.log('[stall] recover closed=' + closed + ' moved=' + moved + ' open=' + this.openStalls().length);
    }
    try { store.flush(); } catch (e) {}
  }

  /* ---------- 锁 / 背包归属 ---------- */
  addLock(pid, uid, stallId) {
    const s = this.hall.social;
    if (!s || !pid || uid == null) return;
    s.locks.set(s.lockKey(pid, uid), 'stall:' + stallId);
  }
  releaseLock(pid, uid, stallId) {
    const s = this.hall.social;
    if (!s || !pid || uid == null) return;
    const key = s.lockKey(pid, uid);
    if (s.locks.get(key) === 'stall:' + stallId) s.locks.delete(key);
  }
  removeTracked(pid, uid) {
    const s = this.hall.social;
    if (!s) return;
    const iv = s.inv.get(pid);
    if (!iv) return;
    const k = String(uid);
    iv.uids.delete(k);
    iv.meta.delete(k);
    iv.equipped.delete(k);
  }
  mailRoom(pid) {
    const box = store.mailbox(pid);
    const cap = (this.hall.mail && this.hall.mail.cap) || 50;
    return box.list.length < cap;
  }

  /* ---------- 观测 ---------- */
  stats() {
    const now = this.now();
    let open = 0, items = 0, sold24h = 0, tax24h = 0, pending = 0, offers = 0, offline = 0;
    for (const s of store.stallsAll()) {
      if (!s) continue;
      if (s.status === 'open') { open++; items += this.activeEntries(s).length; }
      for (const e of (s.items || [])) if (e && e.returnPending) pending++;
      for (const o of (s.offers || [])) if (o && o.status === 'pending') offers++;
      if (s.status !== 'open' && (s.closeReason === 'expired' || s.closeReason === 'manual')) offline++;
    }
    for (const e of store.stallJournalAll()) {
      if (!e || e.kind !== 'buy' || e.state !== 'done') continue;
      if (now - (e.at || 0) <= 86400000) { sold24h++; tax24h += int(e.tax); }
    }
    return {
      open: open, items: items, sold24h: sold24h, tax24h: tax24h, pending: pending,
      offers: offers, closed: offline, journal: store.stats().stallJournal
    };
  }
}

module.exports = {
  StallManager, MAX_ITEMS, TAX_RATE, MIN_PRICE, OPEN_PER_DAY, LEVEL_MIN,
  REP_BASE, REP_MIN, DEFAULT_DURATION_MIN, MIN_DURATION_MIN, MAX_DURATION_MIN, DURATION_OPTIONS,
  SPOTS, ERR_MSG, taxOf, priceCapFor, stackKey, stackName, stackAllowed, categoryOf, offerFloor,
  OFFER_TIMEOUT_MS, OFFER_MIN_RATE, OFFER_PER_ENTRY, BATCH_MAX
};
