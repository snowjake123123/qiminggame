/* p83：摆摊（竞技场 / 大厅小额即时交易 · 服务端托管）
   - 开业：信誉 / 等级 / 每日次数校验；摊位落在竞技场地图的固定空位
   - 上架：装备走 items 托管（新 uid 交割），钥匙走服务端钥匙账本，
           药水 / 卷轴 / 精铁魂屑走 p91 服务端堆叠账本（上架冻结，成交扣减，撤销返还；
           客户端上报的数量只允许调低，不能凭空增加）
   - 购买：服务端原子结算，5% 成交税与拍卖行一致，写三方钱包流水，写摊位流水
   - 收摊 / 超时：商品走邮件退回；邮件满则标 returnPending 定时重试
   - 防复制：装备 originUid 托管索引 + 新 uid；栈商品按 key 记账，托管量不可重复上架 */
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
const MIN_DURATION_MIN = 10;
const MAX_DURATION_MIN = 120;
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

/* 竞技场 15×13 地图上的固定摊位点（顶排 / 底排，避开柱子与出生点） */
/* 位于竞技场镜头可视区（避开顶部 HUD、右侧玩家列表、底部操作栏与四周看台） */
const SPOTS = [
  { x: 5, y: 5 }, { x: 9, y: 5 }, { x: 5, y: 7 }, { x: 9, y: 7 },
  { x: 5, y: 9 }, { x: 9, y: 9 }, { x: 7, y: 5 }, { x: 7, y: 7 }, { x: 7, y: 9 },
  { x: 6, y: 6 }, { x: 8, y: 6 }, { x: 6, y: 8 }, { x: 8, y: 8 }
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
  E_PLACE: '只能在竞技场地图或大厅摆摊'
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

class StallManager {
  constructor(hall, opts) {
    opts = opts || {};
    this.hall = hall;
    this.notifier = opts.notify || null;
    this.reqs = new Map();
    this.openTimes = new Map();
    this.buyTimes = new Map();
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
  /* p91：不再接受客户端覆盖服务端档案；只在首次迁移时导入一次，之后只减不增 */
  syncStacks(pid, reported) {
    try {
      stacks.importOnce(pid, reported);
      return stacks.syncClient(pid, reported);
    } catch (e) {
      console.error('[stall] stack sync failed', e.message);
      return { ok: false, lowered: {} };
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
    return this.openStalls().map(function (s) {
      return {
        id: s.id, ownerPid: s.ownerPid, ownerName: s.ownerName, name: s.name,
        x: s.x, y: s.y, remainMs: Math.max(0, s.expireAt - Date.now()),
        itemCount: (s.items || []).filter(function (it) { return it.status === 'active'; }).length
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
    return out;
  }
  stallView(stall, pid) {
    if (!stall) return null;
    const now = this.now();
    const mine = stall.ownerPid === pid;
    const rows = (stall.items || []).filter(function (it) {
      return it && (mine || it.status === 'active');
    }).map(it => this.entryView(it, stall, pid));
    const view = {
      id: stall.id, name: stall.name, ownerPid: stall.ownerPid, ownerName: stall.ownerName,
      x: stall.x, y: stall.y, status: stall.status,
      createdAt: stall.createdAt, expireAt: stall.expireAt,
      remainMs: Math.max(0, stall.expireAt - now),
      itemCount: this.activeEntries(stall).length,
      maxItems: MAX_ITEMS, items: rows, mine: mine
    };
    if (mine) {
      view.totals = Object.assign({ sold: 0, gross: 0, tax: 0, net: 0 }, stall.totals || {});
      view.reputation = this.repOf(stall.ownerPid);
    }
    return view;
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
      stall: stall ? this.stallView(stall, pid) : null,
      wallet: { gold: state.gold, diamond: state.diamond, imported: state.imported },
      /* p91：服务端权威堆叠数量，客户端只做展示 */
      stacks: stacks.summary(pid),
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
    this.syncStacks(pid, msg.stacks);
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
      items: [],
      totals: { sold: 0, gross: 0, tax: 0, net: 0 }
    };
    store.stallSave(stall);
    store.updateProfile(pid, {
      stallDay: prof.stallDay, stallDayCount: int(prof.stallDayCount) + 1, stallLastAt: now
    });
    this.journal({ kind: 'open', state: 'open', ownerPid: pid, stallId: stall.id, name: name, x: spot.x, y: spot.y, durationMin: dur });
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

  escrowEquip(session, reqId, stall, msg, price) {
    const pid = session.pid;
    const uid = String(msg.uid == null ? '' : msg.uid);
    if (!uid || uid === '0' || uid === 'undefined') { this.err(session, reqId, 'E_ITEM_NOT_FOUND'); return null; }
    if (items.isEscrowedOrigin(pid, uid)) { this.err(session, reqId, 'E_ITEM_LOCKED'); return null; }
    const social = this.hall.social;
    if (social && social.locks.has(social.lockKey(pid, uid))) { this.err(session, reqId, 'E_ITEM_LOCKED'); return null; }
    const snap = inventory.snapshot(pid);
    const invItem = snap.items.find(function (it) { return String(it.uid) === uid; });
    if (!invItem) { this.err(session, reqId, 'E_ITEM_NOT_FOUND'); return null; }
    if (invItem.slot || (social && social.inv.get(pid) && social.inv.get(pid).equipped.has(uid))) {
      this.err(session, reqId, 'E_ITEM_EQUIPPED'); return null;
    }
    const check = items.snapshotOfItem(invItem);
    if (!check.ok) { this.err(session, reqId, check.code || 'E_ITEM_INVALID'); return null; }
    const cap = equipCap(check.snapshot);
    if (price > cap) { this.err(session, reqId, 'E_PRICE_RANGE', { min: MIN_PRICE, max: cap }); return null; }
    const reg = items.registerEscrow(pid, uid, check.snapshot, stall.id);
    if (!reg.ok) { this.err(session, reqId, reg.code || 'E_ITEM_LOCKED'); return null; }
    try { inventory.merge(pid, [], [uid]); } catch (e) { console.error('[stall] inv remove failed', e.message); }
    this.removeTracked(pid, uid);
    this.addLock(pid, uid, stall.id);
    return {
      kind: 'equip', escrowId: reg.item.itemId, originUid: uid,
      snapshot: check.snapshot, count: 1, price: price
    };
  }

  escrowKey(session, reqId, stall, msg, price) {
    const pid = session.pid;
    const id = clamp(int(msg.itemId), 1, 6);
    const count = clamp(int(msg.count) || 1, 1, 99);
    const st = this.hall.keys.state(pid);
    if (int(st.keys[id]) < count) { this.err(session, reqId, 'E_STACK_SHORT', { itemId: id, have: int(st.keys[id]) }); return null; }
    if (price > KEY_CAP) { this.err(session, reqId, 'E_PRICE_RANGE', { min: MIN_PRICE, max: KEY_CAP }); return null; }
    const take = this.hall.keys.takeMany(pid, id, count);
    if (!take.ok) { this.err(session, reqId, 'E_STACK_SHORT'); return null; }
    return { kind: 'key', itemId: id, count: count, price: price };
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
    /* 上架冻结：服务端账本 a -> f，客户端无法再重复上架同一批数量 */
    const frozen = stacks.freeze(pid, kind, id, count);
    if (!frozen.ok) { this.err(session, reqId, frozen.code || 'E_STACK_SHORT', { itemId: id, have: frozen.have }); return null; }
    return { kind: kind, itemId: id, count: count, price: price };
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

  /* ---------- 购买 ---------- */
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
    const state = this.hall.wallet.state(pid);
    if (state.gold < price) return this.err(session, reqId, 'E_BALANCE', { price: price, gold: state.gold });
    const bagOk = inventory.hasRoom(pid);
    const mailOk = this.mailRoom(pid);
    if (entry.kind === 'equip' && !bagOk && !mailOk) return this.err(session, reqId, 'E_BAG_FULL');
    /* 单进程临界区：先锁商品，再扣款 / 入账 / 交割 */
    entry.status = 'locked';
    entry.lockedAt = now;
    const deb = this.hall.wallet.debit(pid, { gold: price }, 'stall_buy', stall.id);
    if (!deb.ok) { entry.status = 'active'; entry.lockedAt = 0; return this.err(session, reqId, 'E_BALANCE'); }
    const tax = taxOf(price);
    const net = Math.max(0, price - tax);
    const credit = this.hall.wallet.credit(stall.ownerPid, { gold: net }, 'stall_sale', stall.id);
    if (!credit.ok) {
      this.hall.wallet.credit(pid, { gold: price }, 'stall_refund', stall.id);
      entry.status = 'active';
      entry.lockedAt = 0;
      return this.err(session, reqId, 'E_SOLD');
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
        if (bagOk) delivered = items.materialize(pid, entry.snapshot);
        if (!delivered) {
          channel = 'mail';
          const mr = this.hall.mail.system(pid, {
            title: '摆摊成交',
            body: '你购买的「' + ((entry.snapshot && entry.snapshot.name) || '装备') + '」已送达。背包已满，暂存邮箱。',
            attach: { items: [Object.assign({ kind: 'equip' }, entry.snapshot)] },
            refId: stall.id + ':' + entry.id
          });
          if (!mr.ok) throw new Error('MAIL_FULL');
          mailId = mr.mail.id;
        }
      } else if (entry.kind === 'key') {
        this.hall.keys.add(pid, entry.itemId, int(entry.count || 1));
      } else {
        /* 药水 / 卷轴 / 精铁魂屑：服务端记账后把物品并入 loot，由客户端本地背包落地 */
        const loot = {
          kind: entry.kind, id: int(entry.itemId), count: int(entry.count || 1)
        };
        const p = this.hall.players.get(pid);
        if (p && p.send) p.send({ t: 'loot', from: 'stall', items: [loot] });
        else {
          channel = 'mail';
          const mr = this.hall.mail.system(pid, {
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
      this.hall.wallet.credit(pid, { gold: price }, 'stall_refund', stall.id);
      this.hall.wallet.debit(stall.ownerPid, { gold: net }, 'stall_refund', stall.id);
      entry.status = 'active';
      entry.lockedAt = 0;
      this.journal({
        kind: 'buy', state: 'failed', ownerPid: stall.ownerPid, buyerPid: pid, stallId: stall.id,
        itemId: entry.id, reason: String(e && e.message || 'deliver')
      });
      try { store.flush(); } catch (e2) {}
      return this.err(session, reqId, 'E_BAG_FULL');
    }
    entry.status = 'sold';
    entry.soldAt = now;
    entry.lockedAt = 0;
    entry.buyerPid = pid;
    entry.buyerName = this.profileName(pid);
    entry.delivery = { channel: channel, mailId: mailId || '' };
    /* p91：栈商品成交 —— 卖家冻结量扣减，买家可用量入账（服务端权威） */
    if (entry.kind === 'potion' || entry.kind === 'scroll' || entry.kind === 'forge') {
      stacks.settle(stall.ownerPid, entry.kind, entry.itemId, int(entry.count || 1));
      stacks.grant(pid, entry.kind, entry.itemId, int(entry.count || 1));
    }
    if (entry.kind === 'equip') {
      try { items.markSold(entry.escrowId, pid); } catch (e) {}
      this.releaseLock(stall.ownerPid, entry.originUid, stall.id);
    }
    stall.totals = Object.assign({ sold: 0, gross: 0, tax: 0, net: 0 }, stall.totals || {});
    stall.totals.sold += 1;
    stall.totals.gross += price;
    stall.totals.tax += tax;
    stall.totals.net += net;
    store.stallSave(stall);
    this.addRep(stall.ownerPid, REP_WIN);
    this.journal({
      kind: 'buy', state: 'done', ownerPid: stall.ownerPid, buyerPid: pid, stallId: stall.id,
      itemId: entry.id, itemKind: entry.kind, count: int(entry.count || 1),
      price: price, tax: tax, net: net, channel: channel,
      txBuyer: deb.tx && deb.tx.id, txSeller: credit.tx && credit.tx.id
    });
    try { store.flush(); } catch (e) {}
    const itemName = entry.kind === 'equip'
      ? ((entry.snapshot && entry.snapshot.name) || '装备')
      : stackName(entry.kind, entry.itemId);
    this.push(stall.ownerPid, {
      t: 'stallSold', stallId: stall.id, itemId: entry.id, name: itemName,
      price: price, tax: tax, net: net, buyerName: entry.buyerName,
      totals: stall.totals
    });
    try {
      this.hall.mail.system(stall.ownerPid, {
        title: '摆摊成交通知',
        body: '你的「' + itemName + (int(entry.count) > 1 ? ' ×' + int(entry.count) : '') +
          '」以 ' + price + ' 金币成交，扣除 5% 成交税后实收 ' + net + ' 金币。',
        refId: stall.id + ':' + entry.id
      });
    } catch (e) {}
    this.send(session, {
      t: 'stallBuyAck', reqId: reqId, ok: true, stallId: stall.id, itemId: entry.id,
      name: itemName, count: int(entry.count || 1), price: price,
      item: entry.kind === 'equip' ? Object.assign({ uid: delivered ? delivered.uid : 0 }, items.viewOf(entry.snapshot)) : null,
      channel: channel, mailId: mailId || '',
      wallet: this.hall.wallet.state(pid)
    });
    this.broadcastMap();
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
    const rows = store.stallJournalAll().filter(function (e) {
      return e && e.ownerPid === pid && (e.kind === 'buy' || e.kind === 'open' || e.kind === 'close' || e.kind === 'expire');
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
        if (now >= s.expireAt) this.endStall(s, 'expired');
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
    if (closed) console.log('[stall] recover closed=' + closed + ' open=' + this.openStalls().length);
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
    let open = 0, items = 0, sold24h = 0, tax24h = 0, pending = 0;
    for (const s of store.stallsAll()) {
      if (!s) continue;
      if (s.status === 'open') { open++; items += this.activeEntries(s).length; }
      for (const e of (s.items || [])) if (e && e.returnPending) pending++;
    }
    for (const e of store.stallJournalAll()) {
      if (!e || e.kind !== 'buy' || e.state !== 'done') continue;
      if (now - (e.at || 0) <= 86400000) { sold24h++; tax24h += int(e.tax); }
    }
    return { open: open, items: items, sold24h: sold24h, tax24h: tax24h, pending: pending, journal: store.stats().stallJournal };
  }
}

module.exports = {
  StallManager, MAX_ITEMS, TAX_RATE, MIN_PRICE, OPEN_PER_DAY, LEVEL_MIN,
  REP_BASE, REP_MIN, DEFAULT_DURATION_MIN, MIN_DURATION_MIN, MAX_DURATION_MIN,
  SPOTS, ERR_MSG, taxOf, priceCapFor, stackKey, stackName, stackAllowed
};
