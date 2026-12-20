/* p66：拍卖行 P0（一口价 · 服务端托管）
   - 上架：扣上架费 → 托管冻结快照 → 从背包账本移出 → 写拍卖锁
   - 购买：单进程原子结算，买家扣款、卖家净收入到账、5% 成交税入回收账
   - 下架 / 24 小时到期：走邮件退回，上架费不退；邮件满时物品留托管表重试
   - 防复制：originUid 托管索引 + 新 uid 交割 + inventory / social 双重过滤
   - 防刷：在售上限、每日上架/下架、每分钟上架/购买频率、价格区间
   - 可恢复：关键路径 store.flush；启动时按 journal 对账半成交 */
const store = require('./store');
const leveling = require('./leveling');
const inventory = require('./inventory');
const items = require('./items');

const MAX_ACTIVE = 5;
const EXPIRE_MS = 24 * 3600 * 1000;
const TAX_RATE = 0.05;
const MIN_PRICE = 100;
const MAX_PRICE = 5000000;
const RARITY_CAP = [500, 2000, 8000, 20000, 60000, 200000];
const SELL_PER_MIN = 3;
const SELL_PER_DAY = 10;
const CANCEL_PER_DAY = 10;
const BUY_PER_MIN = 30;
const DEFAULT_LEVEL_MIN = 1;
/* p81：竞价 / 求购 / 关注 */
const MODES = { FIXED: 'fixed', BID: 'bid' };
const DURATIONS = [1, 6, 12, 24];
const DEFAULT_HOURS = 24;
const BID_PER_MIN = 60;
const MAX_BID_HISTORY = 30;
const MAX_WANTED_ACTIVE = 3;
const WANTED_PER_DAY = 5;
const WANTED_QTY_MAX = 20;
const WANTED_PER_MIN = 3;
const WATCH_MAX = 100;
const WATCH_REMIND_MS = 10 * 60 * 1000;
const REP_CACHE_MS = 15000;
const CONFIG_LEVEL_MIN = (function () {
  const v = Math.round(Number(process.env.QM_AUCTION_MIN_LEVEL));
  return Number.isFinite(v) ? Math.max(1, Math.min(99, v)) : DEFAULT_LEVEL_MIN;
})();
const LEVEL_MIN = CONFIG_LEVEL_MIN;
const REQ_KEEP_MS = 10 * 60 * 1000;
const RETURN_RETRY_MS = 60000;
const PER_PAGE = 15;
const SINK_PID = '__auction_sink__';
/* p94：求购放宽匹配 / 离线邮件 / 寄卖历史 */
const MATCH_EXACT = 2;
const MATCH_RELAX = 1;
const SUPPLY_CAND_MAX = 40;
const HISTORY_MAX = 50;
const HISTORY_PER_PAGE = 10;

const ERR_MSG = {
  E_NO_WALLET: '请先完成资产迁移',
  E_LEVEL: '当前等级不足，暂未开放交易所',
  E_ITEM_NOT_FOUND: '装备已变化，请刷新',
  E_ITEM_EQUIPPED: '请先卸下装备',
  E_ITEM_LOCKED: '装备正在其他交易中',
  E_ITEM_INVALID: '装备数据异常，无法上架',
  E_LISTING_LIMIT: '最多同时寄卖 5 件',
  E_PRICE_RANGE: '价格超出允许区间',
  E_FEE: '金币不足，无法支付上架费',
  E_SELF_BUY: '不能购买自己的寄卖',
  E_SOLD: '该商品已不可购买',
  E_BALANCE: '金币不足',
  E_BAG_FULL: '背包与邮箱已满',
  E_RATE: '操作太频繁',
  E_REQ_DUP: '已处理，请勿重复提交',
  E_BAD_REQ: '请求参数有误',
  E_MODE: '交易方式有误',
  E_START_PRICE: '起拍价超出允许区间',
  E_STEP: '加价幅度需在 1 ~ 100000 之间',
  E_BUYOUT: '一口价必须高于起拍价 + 加价幅度',
  E_DURATION: '时长仅支持 1 / 6 / 12 / 24 小时',
  E_BID_LOW: '出价低于当前价 + 加价幅度',
  E_BID_TOP: '你已是最高出价者',
  E_NO_BUYOUT: '该拍卖未设置一口价',
  E_AUCTION_ENDED: '拍卖已结束',
  E_WANTED_FULL: '同时最多发布 3 条求购',
  E_WANTED_QTY: '数量需在 1 ~ 20 之间',
  E_WANTED_OWN: '不能给自己的求购供货',
  E_WANTED_REMAIN: '求购数量不足',
  E_ITEM_MISMATCH: '装备模板或品质与求购不符',
  E_WANTED_DUP: '已处理，请勿重复供货',
  E_REP_LIMIT: '信誉较低，发布数量受限'
};

function int(v) { return Math.round(Number(v) || 0); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function dayKey(ts) {
  const d = new Date(ts || Date.now());
  return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
}
function cleanName(v) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 12);
}
function priceCap(rarity, enh) {
  const base = RARITY_CAP[clamp(int(rarity), 0, 5)] || RARITY_CAP[0];
  return Math.min(MAX_PRICE, Math.round(base * (1 + 0.15 * clamp(int(enh), 0, 10))));
}
function feeOf(price) {
  return Math.max(10, Math.min(2000, Math.round(int(price) * 0.01)));
}
function taxOf(price) {
  return Math.max(0, Math.round(int(price) * TAX_RATE));
}
function modeOf(l) { return l && l.mode === MODES.BID ? MODES.BID : MODES.FIXED; }
function durationOf(v) {
  const h = int(v);
  return DURATIONS.indexOf(h) >= 0 ? h : DEFAULT_HOURS;
}
function bidFloor(l) {
  if (!l) return 0;
  const top = l.topBid && int(l.topBid.amount);
  if (top) return top + Math.max(1, int(l.step));
  return Math.max(MIN_PRICE, int(l.startPrice || l.price));
}
function repLabel(score) {
  if (score >= 120) return '信誉卓著';
  if (score >= 90) return '信誉良好';
  if (score >= 60) return '信誉一般';
  if (score >= 30) return '信誉较差';
  return '信誉极差';
}
function repLimits(score) {
  if (score < 30) return { maxActive: 1, sellDay: 2, wantedActive: 1, wantedDay: 1, low: true };
  if (score < 60) return { maxActive: 2, sellDay: 5, wantedActive: 1, wantedDay: 2, low: true };
  return { maxActive: MAX_ACTIVE, sellDay: SELL_PER_DAY, wantedActive: MAX_WANTED_ACTIVE, wantedDay: WANTED_PER_DAY, low: false };
}
/* p94：求购匹配 —— 品质必须一致；模板相同为严格匹配，否则同部位（武器按类别）可放宽 */
function slotGroupOf(slot) {
  const s = String(slot == null ? '' : slot);
  return s === 'weapon' ? 'weapon' : s;
}
function matchLevel(order, snapshot) {
  if (!order || !snapshot) return 0;
  if (int(snapshot.rarity) !== int(order.rarity)) return 0;
  if (int(snapshot.tplId) === int(order.tplId)) return MATCH_EXACT;
  if (slotGroupOf(snapshot.slot) === slotGroupOf(order.slot)) return MATCH_RELAX;
  return 0;
}
function matchPct(level, slot) {
  if (level === MATCH_EXACT) return 100;
  if (level === MATCH_RELAX) return slotGroupOf(slot) === 'weapon' ? 70 : 80;
  return 0;
}
function cleanWatch(v) {
  const out = { listings: {}, tpls: {} };
  if (!v || typeof v !== 'object') return out;
  const put = function (dst, src) {
    if (!src || typeof src !== 'object' || Array.isArray(src)) return;
    let n = 0;
    for (const k of Object.keys(src)) {
      if (n >= WATCH_MAX) break;
      dst[String(k)] = Math.max(0, int(src[k])) || Date.now();
      n++;
    }
  };
  put(out.listings, v.listings);
  put(out.tpls, v.tpls);
  return out;
}

class Auction {
  constructor(hall, opts) {
    opts = opts || {};
    this.hall = hall;
    this.notifier = opts.notify || null;
    /* p67：交易所开放等级可配置，默认 1 级；线上可按 QM_AUCTION_MIN_LEVEL 调整 */
    const cfgMin = opts.minLevel != null ? Math.round(Number(opts.minLevel)) : CONFIG_LEVEL_MIN;
    this.levelMin = Math.max(1, Math.min(99, Number.isFinite(cfgMin) ? cfgMin : DEFAULT_LEVEL_MIN));
    this.reqs = new Map();      // pid|reqId -> ts
    this.sellTimes = new Map(); // pid -> [ts]
    this.buyTimes = new Map();  // pid -> [ts]
    this.bidTimes = new Map();  // pid -> [ts]
    this.wantedTimes = new Map(); // pid -> [ts]
    this.repCache = new Map();  // pid -> { at, view }
    this.watchIndex = null;     // { listings: Map(id->Set), tpls: Map(tplId->Set) }
    this.lastPrune = 0;
    this.startedAt = Date.now();
    /* 启动即校验经济常量，配置异常直接 fail fast */
    if (feeOf(1000) !== 10 || taxOf(1000) !== 50 || priceCap(0, 0) !== 500) {
      throw new Error('[auction] 经济常量校验失败');
    }
  }

  /* ---------- 基础工具 ---------- */
  now() { return Date.now(); }
  profileName(pid) {
    const p = this.hall.players && this.hall.players.get(pid);
    if (p && p.name) return cleanName(p.name) || '玩家';
    const prof = store.profile(pid);
    return cleanName(prof.name) || ('游侠' + String(pid || '').slice(-3));
  }
  send(session, payload) {
    if (session && session.conn) {
      try { session.conn.send(payload); } catch (e) {}
    }
  }
  push(pid, payload) {
    if (!pid) return;
    try {
      if (this.notifier) this.notifier(pid, payload);
      else if (this.hall.social) this.hall.social.sendPid(pid, payload);
    } catch (e) { console.error('[auction] push failed', e.message); }
  }
  err(session, reqId, code, extra) {
    this.send(session, Object.assign({
      t: 'auctionErr', reqId: reqId || '', code: code, msg: ERR_MSG[code] || '操作失败'
    }, extra || {}));
  }
  journal(entry) {
    try { store.auctionJournalAdd(Object.assign({
      sellerPid: '', buyerPid: '', listingId: '', itemId: ''
    }, entry || {})); } catch (e) {}
  }
  /* ---------- p94：在线推送 / 离线邮件 ----------
     在线只走即时推送；离线写站内邮件（带 action 链接与物品摘要），避免同时收到两份提醒。
     noticeOnce 以落盘 flags.notices 去重，重启后不会重复补发同一事件。 */
  isOnline(pid) {
    if (!pid) return false;
    try {
      if (this.hall.social && typeof this.hall.social.isOnline === 'function') {
        return !!this.hall.social.isOnline(pid);
      }
    } catch (e) {}
    const p = this.hall.players && this.hall.players.get(pid);
    return !!(p && (p.ws || p.conn));
  }
  noticeOnce(container, key) {
    if (!container || !key) return true;
    container.flags = container.flags || {};
    const sent = (container.flags.notices && typeof container.flags.notices === 'object') ? container.flags.notices : {};
    if (sent[key]) return false;
    sent[key] = this.now();
    const keys = Object.keys(sent);
    if (keys.length > 30) {
      keys.sort(function (a, b) { return sent[a] - sent[b]; });
      for (let i = 0; i < keys.length - 30; i++) delete sent[keys[i]];
    }
    container.flags.notices = sent;
    return true;
  }
  auctionMail(pid, opts) {
    if (!pid) return { ok: false, code: 'NO_PID' };
    try {
      return this.hall.mail.add(pid, {
        kind: 'system',
        title: opts.title,
        body: opts.body,
        refId: opts.refId ? String(opts.refId) : '',
        action: { type: 'auction', tab: opts.tab || 'bid', id: String(opts.id || '') }
      });
    } catch (e) {
      return { ok: false, code: 'MAIL_FAILED' };
    }
  }
  notifyOrMail(pid, payload, mail) {
    if (!pid) return 'skip';
    /* 推送对离线玩家是空操作，保留可让测试与观测看到事件 */
    this.push(pid, payload);
    if (this.isOnline(pid)) return 'push';
    const r = this.auctionMail(pid, mail || {});
    return r && r.ok ? 'mail' : 'mail_failed';
  }
  matchInfo(order, snapshot) {
    const lv = matchLevel(order, snapshot);
    if (!lv) return { level: 0, label: '不匹配', pct: 0, exact: false };
    return {
      level: lv, exact: lv === MATCH_EXACT,
      label: lv === MATCH_EXACT ? '严格匹配' : '同品质放宽',
      pct: matchPct(lv, snapshot && snapshot.slot)
    };
  }
  beginReq(session, msg) {
    const pid = session && session.pid;
    const reqId = String((msg && msg.reqId) || '');
    if (!pid || !reqId) {
      this.err(session, reqId, 'E_BAD_REQ');
      return '';
    }
    const key = pid + '|' + reqId;
    if (this.reqs.has(key)) {
      this.err(session, reqId, 'E_REQ_DUP');
      return '';
    }
    this.reqs.set(key, this.now());
    this.cleanReqs();
    return reqId;
  }
  cleanReqs() {
    const now = this.now();
    for (const [k, ts] of this.reqs) if (now - ts > REQ_KEEP_MS) this.reqs.delete(k);
  }
  gate(session, reqId) {
    const pid = session && session.pid;
    if (!pid) { this.err(session, reqId, 'E_BAD_REQ'); return false; }
    const p = leveling.ensureProfile(pid);
    if (!p.walletImportedAt || !this.hall.wallet.state(pid).imported) {
      this.err(session, reqId, 'E_NO_WALLET');
      return false;
    }
    if ((p.level || 1) < this.levelMin) {
      this.err(session, reqId, 'E_LEVEL', { msg: this.levelMin + ' 级开放交易所' });
      return false;
    }
    return true;
  }
  dayReset(profile, now) {
    const day = dayKey(now);
    if (profile.auctionDay !== day) {
      profile.auctionDay = day;
      profile.auctionDayCount = 0;
      profile.auctionCancelDay = day;
      profile.auctionCancelDayCount = 0;
    }
    if (profile.auctionCancelDay !== day) {
      profile.auctionCancelDay = day;
      profile.auctionCancelDayCount = 0;
    }
    if (profile.auctionBuyDay !== day) {
      profile.auctionBuyDay = day;
      profile.auctionBuyCount = 0;
    }
    if (profile.auctionWantedDay !== day) {
      profile.auctionWantedDay = day;
      profile.auctionWantedDayCount = 0;
    }
  }
  touchProfile(pid, patch) {
    try { store.updateProfile(pid, patch || {}); } catch (e) {}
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
  activeListings() {
    return store.auctionsAll().filter(function (l) { return l && l.status === 'active'; });
  }
  activeCountOf(pid) {
    return store.auctionsAll().filter(function (l) {
      return l && l.status === 'active' && l.sellerPid === pid;
    }).length;
  }
  activeWantedCountOf(pid) {
    return store.wantedAll().filter(function (o) {
      return o && o.status === 'active' && o.buyerPid === pid;
    }).length;
  }
  me(pid) {
    const now = this.now();
    const p = store.profile(pid);
    this.dayReset(p, now);
    const w = this.hall.wallet.state(pid);
    const rep = this.reputation(pid);
    const lim = rep.limits;
    return {
      active: this.activeCountOf(pid),
      max: lim.maxActive,
      dayCount: Math.max(0, int(p.auctionDayCount)),
      dayMax: lim.sellDay,
      cancelCount: Math.max(0, int(p.auctionCancelDayCount)),
      cancelMax: CANCEL_PER_DAY,
      wantedActive: this.activeWantedCountOf(pid),
      wantedMax: lim.wantedActive,
      wantedDay: Math.max(0, int(p.auctionWantedDayCount)),
      wantedDayMax: lim.wantedDay,
      wallet: { gold: w.gold, diamond: w.diamond, imported: w.imported },
      level: Math.max(1, int(p.level) || 1),
      minLevel: this.levelMin,
      rep: rep,
      watch: this.watchCounts(pid),
      serverTs: now
    };
  }

  /* ---------- p81：信誉 ----------
     按历史成交 / 撤销 / 到期未履约动态统计，缓存 15 秒；重启后由落盘数据重算，无计数器漂移 */
  reputation(pid) {
    const now = this.now();
    const hit = this.repCache.get(pid);
    if (hit && now - hit.at < REP_CACHE_MS) return hit.view;
    let deals = 0, cancels = 0, unfulfilled = 0;
    for (const l of store.auctionsAll()) {
      if (!l) continue;
      if (l.status === 'sold') {
        if (l.sellerPid === pid) deals++;
        if (l.buyerPid === pid) deals++;
      } else if (l.sellerPid === pid && (l.status === 'cancelled' || l.cancelledAt)) {
        cancels++;
      } else if (l.sellerPid === pid && (l.status === 'expired' || l.status === 'returned') && !l.topBid) {
        unfulfilled++;
      }
    }
    for (const o of store.wantedAll()) {
      if (!o) continue;
      if (o.buyerPid === pid) {
        if (o.status === 'done') deals++;
        else if (o.status === 'cancelled') cancels++;
        else if (o.status === 'expired' && int(o.filled) < int(o.qty)) unfulfilled++;
      }
      for (const s of (o.supplies || [])) if (s && s.sellerPid === pid) deals++;
    }
    const score = clamp(100 + deals * 2 - cancels * 6 - unfulfilled * 3, 0, 200);
    const view = {
      score: score, label: repLabel(score),
      deals: deals, cancels: cancels, unfulfilled: unfulfilled,
      limits: repLimits(score)
    };
    this.repCache.set(pid, { at: now, view: view });
    return view;
  }
  invalidateRep(pid) {
    if (pid) this.repCache.delete(pid);
    else this.repCache.clear();
  }

  /* ---------- p81：关注索引 ---------- */
  ensureWatchIndex() {
    if (this.watchIndex) return this.watchIndex;
    const idx = { listings: new Map(), tpls: new Map() };
    const put = function (map, key, pid) {
      let set = map.get(key);
      if (!set) { set = new Set(); map.set(key, set); }
      set.add(pid);
    };
    try {
      const all = store.allProfiles();
      for (const pid of Object.keys(all)) {
        const w = cleanWatch(all[pid] && all[pid].auctionWatch);
        for (const id of Object.keys(w.listings)) put(idx.listings, id, pid);
        for (const t of Object.keys(w.tpls)) put(idx.tpls, String(int(t)), pid);
      }
    } catch (e) { console.error('[auction] watch index failed', e.message); }
    this.watchIndex = idx;
    return idx;
  }
  watchOf(pid) {
    const p = store.profile(pid);
    p.auctionWatch = cleanWatch(p.auctionWatch);
    return p.auctionWatch;
  }
  watchCounts(pid) {
    const w = this.watchOf(pid);
    return { listings: Object.keys(w.listings).length, tpls: Object.keys(w.tpls).length };
  }
  isWatched(pid, listing) {
    if (!pid || !listing) return false;
    const w = this.watchOf(pid);
    return !!w.listings[String(listing.id)] || !!w.tpls[String(int(listing.snapshot && listing.snapshot.tplId))];
  }
  watchersOf(listing) {
    const idx = this.ensureWatchIndex();
    const out = new Set();
    const a = idx.listings.get(String(listing.id));
    if (a) for (const pid of a) out.add(pid);
    const b = idx.tpls.get(String(int(listing.snapshot && listing.snapshot.tplId)));
    if (b) for (const pid of b) out.add(pid);
    return Array.from(out);
  }
  watch(session, msg) {
    const pid = session && session.pid;
    if (!pid) return this.err(session, '', 'E_BAD_REQ');
    msg = msg || {};
    const target = msg.target === 'tpl' ? 'tpl' : (msg.target === 'listing' ? 'listing' : '');
    const id = String(msg.id == null ? '' : msg.id);
    const on = msg.on !== false && msg.on !== 0 && msg.on !== '0';
    if (!target || !id) return this.err(session, msg.reqId, 'E_BAD_REQ');
    const w = this.watchOf(pid);
    const bucket = target === 'listing' ? w.listings : w.tpls;
    const key = target === 'tpl' ? String(int(id)) : id;
    if (target === 'listing' && !store.auctionOf(key)) return this.err(session, msg.reqId, 'E_SOLD');
    if (target === 'tpl' && !items.tplOf(int(key))) return this.err(session, msg.reqId, 'E_ITEM_INVALID');
    if (on) {
      if (!bucket[key] && Object.keys(bucket).length >= WATCH_MAX) return this.err(session, msg.reqId, 'E_RATE');
      bucket[key] = this.now();
    } else {
      delete bucket[key];
    }
    store.updateProfile(pid, { auctionWatch: w });
    const idx = this.ensureWatchIndex();
    const map = target === 'listing' ? idx.listings : idx.tpls;
    let set = map.get(key);
    if (!set) { set = new Set(); map.set(key, set); }
    if (on) set.add(pid); else set.delete(pid);
    this.send(session, {
      t: 'auctionWatchAck', reqId: String(msg.reqId || ''), ok: true,
      target: target, id: key, on: on, watch: this.watchCounts(pid)
    });
  }

  /* ---------- 列表 ---------- */
  listingView(l, pid) {
    const now = this.now();
    const mode = modeOf(l);
    const mine = l.sellerPid === pid;
    const startPrice = int(l.startPrice != null ? l.startPrice : l.price);
    const step = Math.max(1, int(l.step));
    const buyout = mode === MODES.BID ? Math.max(0, int(l.buyoutPrice)) : int(l.price);
    const topAmount = l.topBid ? int(l.topBid.amount) : 0;
    const currentPrice = mode === MODES.BID ? (topAmount || startPrice) : int(l.price);
    let reason = '';
    let canBuy = false;
    let canBid = false;
    if (l.status !== 'active') reason = l.status === 'sold' ? '已售' : (l.status === 'expired' ? '已过期' : '已下架');
    else if (now >= l.expireAt) reason = '已结束';
    else if (mine) reason = '自己的寄卖';
    else {
      if (mode === MODES.FIXED) canBuy = true;
      else {
        canBid = true;
        canBuy = buyout > 0;
      }
    }
    const bids = (l.bids || []).slice(-10).map(function (b) {
      return { name: b.name, amount: int(b.amount), at: b.at };
    });
    let myBid = 0;
    if (mode === MODES.BID && pid) {
      const list = l.bids || [];
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i] && list[i].pid === pid) { myBid = int(list[i].amount); break; }
      }
    }
    return {
      id: l.id, kind: 'listing', mode: mode,
      sellerPid: l.sellerPid, sellerName: l.sellerName,
      price: l.price, fee: l.fee, tax: l.tax, net: l.net,
      startPrice: startPrice, step: step, buyoutPrice: buyout,
      currentPrice: currentPrice, topBid: l.topBid ? {
        name: l.topBid.name, amount: topAmount, at: l.topBid.at
      } : null,
      bidCount: Math.max(0, int(l.bidCount)), bids: bids, myBid: myBid,
      status: l.status, createdAt: l.createdAt, expireAt: l.expireAt, endAt: l.expireAt,
      remainMs: Math.max(0, l.expireAt - now),
      item: items.viewOf(l.snapshot),
      sellerRep: this.reputation(l.sellerPid),
      watched: this.isWatched(pid, l),
      mine: mine, canBuy: canBuy, canBid: canBid, reason: reason
    };
  }
  wantedView(o, pid) {
    const now = this.now();
    const mine = o.buyerPid === pid;
    let reason = '';
    let canSupply = false;
    if (o.status !== 'active') reason = o.status === 'done' ? '已完成' : (o.status === 'expired' ? '已过期' : '已撤销');
    else if (now >= o.expireAt) reason = '已过期';
    else if (mine) reason = '自己的求购';
    else canSupply = int(o.qty) > int(o.filled);
    return {
      id: o.id, kind: 'wanted',
      buyerPid: o.buyerPid, buyerName: o.buyerName,
      tplId: o.tplId, name: o.itemName, slot: o.slot, rarity: o.rarity,
      /* p94：放宽匹配口径，客户端据此展示「严格 / 同品质放宽」 */
      match: {
        tplId: int(o.tplId), rarity: int(o.rarity),
        slot: String(o.slot || ''), slotGroup: slotGroupOf(o.slot)
      },
      qty: int(o.qty), filled: int(o.filled), remainQty: Math.max(0, int(o.qty) - int(o.filled)),
      unitPrice: int(o.unitPrice), total: int(o.total), escrowGold: int(o.escrowGold),
      status: o.status, createdAt: o.createdAt, expireAt: o.expireAt,
      remainMs: Math.max(0, o.expireAt - now),
      supplies: (o.supplies || []).slice(-10).map(function (s) {
        return { sellerName: s.sellerName, qty: int(s.qty), unitPrice: int(s.unitPrice), at: s.at };
      }),
      buyerRep: this.reputation(o.buyerPid),
      mine: mine, canSupply: canSupply, reason: reason
    };
  }
  list(session, msg) {
    const pid = session && session.pid;
    if (!pid) return this.err(session, '', 'E_BAD_REQ');
    msg = msg || {};
    const now = this.now();
    /* 懒过期：列表请求先结算已过期挂单 / 求购，避免页面上出现“可买但已过期” */
    for (const l of this.activeListings()) {
      if (now >= l.expireAt) {
        if (modeOf(l) === MODES.BID && l.topBid) this.settleBidWinner(l, now);
        else this.expireOne(l, now);
      }
    }
    for (const o of store.wantedAll()) {
      if (o && o.status === 'active' && now >= o.expireAt) this.wantedExpire(o, now);
    }
    const tab = ['mine', 'watch', 'wanted'].indexOf(msg.tab) >= 0 ? msg.tab : 'all';
    const slot = String(msg.slot || '');
    const type = ['fixed', 'bid', 'buyout'].indexOf(msg.type) >= 0 ? msg.type : 'all';
    const keyword = String(msg.keyword || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().toLowerCase().slice(0, 24);
    const rarity = Array.isArray(msg.rarity) ? msg.rarity.map(int)
      : (msg.rarity != null && msg.rarity !== '' ? [int(msg.rarity)] : []);
    const sort = ['price', 'power', 'remain', 'rarity'].indexOf(msg.sort) >= 0 ? msg.sort : 'time';
    const order = msg.order === 'asc' ? 'asc' : 'desc';
    let rows = store.auctionsAll().filter(function (l) { return !!l; });
    if (tab === 'mine') rows = rows.filter(function (l) { return l.sellerPid === pid; });
    else if (tab === 'watch') rows = rows.filter(function (l) {
      return l.status === 'active' && now < l.expireAt && this.isWatched(pid, l);
    }, this);
    else rows = rows.filter(function (l) { return l.status === 'active' && now < l.expireAt; });
    if (slot) {
      rows = rows.filter(function (l) {
        const s = l.snapshot && l.snapshot.slot;
        if (slot === 'defense') return s === 'armor' || s === 'helmet' || s === 'shoe';
        if (slot === 'jewel') return s === 'necklace' || s === 'ring';
        return s === slot;
      });
    }
    if (rarity.length) {
      rows = rows.filter(function (l) { return rarity.indexOf(int(l.snapshot && l.snapshot.rarity)) >= 0; });
    }
    if (type !== 'all') {
      rows = rows.filter(function (l) {
        const m = modeOf(l);
        if (type === 'fixed') return m === MODES.FIXED;
        if (type === 'bid') return m === MODES.BID;
        return m === MODES.BID && int(l.buyoutPrice) > 0;
      });
    }
    if (keyword) {
      rows = rows.filter(function (l) {
        const it = l.snapshot || {};
        return String(it.name || '').toLowerCase().indexOf(keyword) >= 0 ||
          String(l.sellerName || '').toLowerCase().indexOf(keyword) >= 0;
      });
    }
    const dir = order === 'asc' ? 1 : -1;
    rows.sort(function (a, b) {
      if (sort === 'price') {
        const pa = modeOf(a) === MODES.BID ? int((a.topBid && a.topBid.amount) || a.startPrice) : int(a.price);
        const pb = modeOf(b) === MODES.BID ? int((b.topBid && b.topBid.amount) || b.startPrice) : int(b.price);
        return (pa - pb) * dir;
      }
      if (sort === 'power') return (int(a.snapshot && a.snapshot.power) - int(b.snapshot && b.snapshot.power)) * dir;
      if (sort === 'remain') return ((a.expireAt || 0) - (b.expireAt || 0)) * dir;
      if (sort === 'rarity') return (int(a.snapshot && a.snapshot.rarity) - int(b.snapshot && b.snapshot.rarity)) * dir;
      return ((a.createdAt || 0) - (b.createdAt || 0)) * -dir;
    });
    /* 求购单：独立于装备挂单，按同一套分页 / 关键字 / 品质 / 排序处理 */
    let wantedRows = [];
    if (tab === 'wanted' || tab === 'mine') {
      wantedRows = store.wantedAll().filter(function (o) {
        if (!o) return false;
        if (tab === 'mine') return o.buyerPid === pid;
        return o.status === 'active' && now < o.expireAt;
      });
      if (rarity.length) wantedRows = wantedRows.filter(function (o) { return rarity.indexOf(int(o.rarity)) >= 0; });
      if (keyword) {
        wantedRows = wantedRows.filter(function (o) {
          return String(o.itemName || '').toLowerCase().indexOf(keyword) >= 0 ||
            String(o.buyerName || '').toLowerCase().indexOf(keyword) >= 0;
        });
      }
      wantedRows.sort(function (a, b) {
        if (sort === 'price') return (int(a.unitPrice) - int(b.unitPrice)) * dir;
        if (sort === 'remain') return ((a.expireAt || 0) - (b.expireAt || 0)) * dir;
        if (sort === 'rarity') return (int(a.rarity) - int(b.rarity)) * dir;
        return ((a.createdAt || 0) - (b.createdAt || 0)) * -dir;
      });
    }
    const self = this;
    if (tab === 'wanted') {
      const totalW = wantedRows.length;
      const pagesW = Math.max(1, Math.ceil(totalW / PER_PAGE));
      const pageW = clamp(int(msg.page) || 1, 1, pagesW);
      const sliceW = wantedRows.slice((pageW - 1) * PER_PAGE, pageW * PER_PAGE);
      this.send(session, {
        t: 'auctionState', reqId: String(msg.reqId || ''), tab: tab,
        rows: [], wantedRows: sliceW.map(function (o) { return self.wantedView(o, pid); }),
        total: totalW, page: pageW, pages: pagesW,
        me: this.me(pid), watch: this.watchCounts(pid), serverTs: now
      });
      return;
    }
    const total = rows.length;
    const pages = Math.max(1, Math.ceil(total / PER_PAGE));
    const page = clamp(int(msg.page) || 1, 1, pages);
    const slice = rows.slice((page - 1) * PER_PAGE, page * PER_PAGE);
    this.send(session, {
      t: 'auctionState', reqId: String(msg.reqId || ''), tab: tab,
      rows: slice.map(function (l) { return self.listingView(l, pid); }),
      wantedRows: tab === 'mine' ? wantedRows.slice(-PER_PAGE).map(function (o) { return self.wantedView(o, pid); }) : [],
      total: total, page: page, pages: pages,
      me: this.me(pid), watch: this.watchCounts(pid), serverTs: now
    });
  }

  /* ---------- p94：我的寄卖历史 ----------
     由挂单落盘数据推导事件流（上架 / 成交 / 到期退回 / 取消），不额外维护索引；
     按事件时间倒序，最多保留最近 50 条，分页下发。买家只展示昵称，不暴露内部 pid。 */
  historyOf(pid) {
    const out = [];
    for (const l of store.auctionsAll()) {
      if (!l || l.sellerPid !== pid) continue;
      const snap = l.snapshot || {};
      const item = {
        name: String(snap.name || '装备'), tplId: int(snap.tplId),
        rarity: int(snap.rarity), slot: String(snap.slot || ''),
        enh: int(snap.enh), power: int(snap.power)
      };
      const mode = modeOf(l);
      const listed = int(l.startPrice != null ? l.startPrice : l.price);
      out.push({
        type: 'listed', at: int(l.createdAt), listingId: l.id, mode: mode,
        item: item, price: listed, fee: int(l.fee), tax: 0, net: 0,
        buyerName: '', detail: mode === MODES.BID ? '竞拍上架' : '一口价上架'
      });
      if (l.soldAt) {
        const st = l.settlement || {};
        out.push({
          type: 'sold', at: int(l.soldAt), listingId: l.id, mode: mode,
          item: item,
          price: int(st.buyerPaid != null ? st.buyerPaid : l.price),
          fee: int(l.fee),
          tax: int(st.tax != null ? st.tax : l.tax),
          net: int(st.sellerNet != null ? st.sellerNet : l.net),
          buyerName: String(l.buyerName || (l.buyerPid ? this.profileName(l.buyerPid) : '')),
          detail: st.by === 'deadline' ? '竞价到期成交' : (mode === MODES.BID ? '竞价成交' : '一口价成交')
        });
      }
      if (l.cancelledAt) {
        out.push({
          type: 'cancelled', at: int(l.cancelledAt), listingId: l.id, mode: mode,
          item: item, price: int(l.price), fee: int(l.fee), tax: 0, net: 0,
          buyerName: '', detail: '卖家取消'
        });
      } else if (l.expiredAt || l.status === 'expired' || l.status === 'returned') {
        out.push({
          type: 'expired', at: int(l.expiredAt || l.returnedAt || l.createdAt), listingId: l.id, mode: mode,
          item: item, price: int(l.price), fee: int(l.fee), tax: 0, net: 0,
          buyerName: '', detail: '到期退回'
        });
      }
    }
    out.sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
    return out.slice(0, HISTORY_MAX);
  }
  history(session, msg) {
    const pid = session && session.pid;
    if (!pid) return this.err(session, '', 'E_BAD_REQ');
    msg = msg || {};
    const rows = this.historyOf(pid);
    const total = rows.length;
    const pages = Math.max(1, Math.ceil(total / HISTORY_PER_PAGE));
    const page = clamp(int(msg.page) || 1, 1, pages);
    this.send(session, {
      t: 'auctionHistoryState', reqId: String(msg.reqId || ''), tab: 'history',
      rows: rows.slice((page - 1) * HISTORY_PER_PAGE, page * HISTORY_PER_PAGE),
      total: total, page: page, pages: pages,
      pageSize: HISTORY_PER_PAGE, max: HISTORY_MAX,
      me: this.me(pid), serverTs: this.now()
    });
  }

  /* ---------- 上架 ---------- */
  sell(session, msg) {
    const pid = session && session.pid;
    const reqId = this.beginReq(session, msg);
    if (!reqId) return;
    if (!this.gate(session, reqId)) return;
    msg = msg || {};
    const now = this.now();
    const uid = String(msg.uid == null ? '' : msg.uid);
    if (!uid || uid === '0' || uid === 'undefined') return this.err(session, reqId, 'E_ITEM_NOT_FOUND');
    /* 托管索引优先：同 uid 第二次上架必须明确报锁，而不是“背包找不到” */
    if (items.isEscrowedOrigin(pid, uid)) return this.err(session, reqId, 'E_ITEM_LOCKED');
    const social = this.hall.social;
    if (social && social.locks.has(social.lockKey(pid, uid))) return this.err(session, reqId, 'E_ITEM_LOCKED');
    const snap = inventory.snapshot(pid);
    const invItem = snap.items.find(function (it) { return String(it.uid) === uid; });
    if (!invItem) return this.err(session, reqId, 'E_ITEM_NOT_FOUND');
    if (invItem.slot || (social && social.inv.get(pid) && social.inv.get(pid).equipped.has(uid))) {
      return this.err(session, reqId, 'E_ITEM_EQUIPPED');
    }
    const check = items.snapshotOfItem(invItem);
    if (!check.ok) return this.err(session, reqId, check.code || 'E_ITEM_INVALID');
    const snapshot = check.snapshot;
    const mode = msg.mode === MODES.BID ? MODES.BID : MODES.FIXED;
    if (msg.mode != null && msg.mode !== MODES.FIXED && msg.mode !== MODES.BID) {
      return this.err(session, reqId, 'E_MODE');
    }
    const startRaw = mode === MODES.BID ? (msg.startPrice != null ? msg.startPrice : msg.price) : msg.price;
    const startPrice = Math.round(Number(startRaw));
    if (!Number.isFinite(startPrice) || startPrice < MIN_PRICE) {
      return this.err(session, reqId, mode === MODES.BID ? 'E_START_PRICE' : 'E_PRICE_RANGE');
    }
    const cap = priceCap(snapshot.rarity, snapshot.enh);
    if (startPrice > cap) return this.err(session, reqId, 'E_PRICE_RANGE', { min: MIN_PRICE, max: cap });
    const hours = durationOf(msg.hours);
    if (msg.hours != null && DURATIONS.indexOf(int(msg.hours)) < 0) return this.err(session, reqId, 'E_DURATION');
    let step = 1;
    let buyoutPrice = 0;
    if (mode === MODES.BID) {
      step = Math.round(Number(msg.step));
      if (!Number.isFinite(step) || step < 1 || step > 100000) return this.err(session, reqId, 'E_STEP');
      if (msg.buyout != null && msg.buyout !== '' && int(msg.buyout) > 0) {
        buyoutPrice = int(msg.buyout);
        if (buyoutPrice < startPrice + step) return this.err(session, reqId, 'E_BUYOUT');
        if (buyoutPrice > cap) return this.err(session, reqId, 'E_PRICE_RANGE', { min: MIN_PRICE, max: cap });
      }
    }
    const p = leveling.ensureProfile(pid);
    this.dayReset(p, now);
    const rep = this.reputation(pid);
    if (this.activeCountOf(pid) >= rep.limits.maxActive) return this.err(session, reqId, 'E_LISTING_LIMIT');
    if (int(p.auctionDayCount) >= rep.limits.sellDay) {
      return this.err(session, reqId, rep.limits.low ? 'E_REP_LIMIT' : 'E_RATE');
    }
    if (!this.rateOk(this.sellTimes, pid, SELL_PER_MIN, now)) return this.err(session, reqId, 'E_RATE');
    const fee = feeOf(startPrice);
    const wallet = this.hall.wallet.state(pid);
    if (wallet.gold < fee) return this.err(session, reqId, 'E_FEE', { fee: fee, gold: wallet.gold });
    const deb = this.hall.wallet.debit(pid, { gold: fee }, 'auction_fee', '');
    if (!deb.ok) return this.err(session, reqId, 'E_FEE', { fee: fee, gold: deb.state && deb.state.gold });
    const listingId = store.auctionSeqNext();
    const reg = items.registerEscrow(pid, uid, snapshot, listingId);
    if (!reg.ok) {
      this.hall.wallet.credit(pid, { gold: fee }, 'auction_refund', listingId);
      return this.err(session, reqId, reg.code || 'E_ITEM_LOCKED');
    }
    const tax = taxOf(startPrice);
    const expireAt = mode === MODES.BID ? now + hours * 3600000 : now + EXPIRE_MS;
    const listing = {
      id: listingId,
      mode: mode,
      sellerPid: pid,
      sellerName: cleanName(session.name) || this.profileName(pid),
      itemId: reg.item.itemId,
      originUid: uid,
      snapshot: snapshot,
      price: startPrice,
      startPrice: startPrice,
      step: mode === MODES.BID ? step : 0,
      buyoutPrice: mode === MODES.BID ? buyoutPrice : startPrice,
      currentPrice: startPrice,
      topBid: null,
      bids: [],
      bidCount: 0,
      durationH: mode === MODES.BID ? hours : 24,
      fee: fee,
      taxRate: TAX_RATE,
      tax: tax,
      net: startPrice - tax,
      status: 'active',
      createdAt: now,
      expireAt: expireAt,
      version: 2,
      flags: startPrice < Math.round(cap * 0.05) ? { suspect: true, reason: 'low-price' } : {}
    };
    store.auctionSave(listing);
    /* 托管即移出背包：服务端账本与内存归属同时删除，并写拍卖锁 */
    try { inventory.merge(pid, [], [uid]); } catch (e) { console.error('[auction] inv remove failed', e.message); }
    this.removeTracked(pid, uid);
    this.addLock(pid, uid, listingId);
    this.touchProfile(pid, {
      auctionDay: p.auctionDay, auctionDayCount: int(p.auctionDayCount) + 1,
      auctionLastAt: now
    });
    this.invalidateRep(pid);
    this.journal({
      kind: 'sell', state: 'active', pid: pid, sellerPid: pid, listingId: listingId,
      itemId: reg.item.itemId, originUid: uid, price: startPrice, mode: mode,
      fee: fee, tax: tax, net: listing.net, hours: listing.durationH
    });
    try { store.flush(); } catch (e) {}
    this.send(session, {
      t: 'auctionSellAck', reqId: reqId, ok: true,
      listingId: listingId, itemId: reg.item.itemId, fee: fee,
      wallet: this.hall.wallet.state(pid),
      listing: this.listingView(listing, pid)
    });
  }

  /* ---------- 购买 ---------- */
  buy(session, msg) {
    const pid = session && session.pid;
    const reqId = this.beginReq(session, msg);
    if (!reqId) return;
    if (!this.gate(session, reqId)) return;
    msg = msg || {};
    const now = this.now();
    const listingId = String(msg.listingId || '');
    const listing = store.auctionOf(listingId);
    if (!listing) return this.err(session, reqId, 'E_SOLD');
    if (listing.status === 'active' && now >= listing.expireAt) {
      if (modeOf(listing) === MODES.BID && listing.topBid) this.settleBidWinner(listing, now);
      else this.expireOne(listing, now);
      return this.err(session, reqId, 'E_AUCTION_ENDED');
    }
    if (listing.status !== 'active') return this.err(session, reqId, 'E_SOLD');
    if (listing.sellerPid === pid) return this.err(session, reqId, 'E_SELF_BUY');
    if (!this.rateOk(this.buyTimes, pid, BUY_PER_MIN, now)) return this.err(session, reqId, 'E_RATE');
    const mode = modeOf(listing);
    const price = mode === MODES.BID ? int(listing.buyoutPrice) : int(listing.price);
    if (mode === MODES.BID && price <= 0) return this.err(session, reqId, 'E_NO_BUYOUT');
    const prev = mode === MODES.BID && listing.topBid ? listing.topBid : null;
    const held = prev ? int(prev.amount) : 0;
    const sameTop = !!(prev && prev.pid === pid);
    const cash = Math.max(0, price - (sameTop ? held : 0));
    const state = this.hall.wallet.state(pid);
    if (state.gold < cash) return this.err(session, reqId, 'E_BALANCE', { price: price, gold: state.gold });
    const bagOk = inventory.hasRoom(pid);
    const mailOk = this.mailRoom(pid);
    if (!bagOk && !mailOk) return this.err(session, reqId, 'E_BAG_FULL');
    /* 单进程临界区：只改内存状态，落盘只写 sold，避免重启后出现“已锁未售” */
    listing.status = 'locked';
    let refundTx = null;
    if (prev && !sameTop) {
      const rf = this.hall.wallet.credit(prev.pid, { gold: held }, 'auction_refund', listing.id);
      if (!rf.ok) {
        listing.status = 'active';
        return this.err(session, reqId, 'E_SOLD');
      }
      refundTx = rf.tx;
      this.outbidNotice(prev, listing, '一口价成交，你的出价已退回');
    }
    const deb = this.hall.wallet.debit(pid, { gold: cash }, 'auction_buy', listing.id);
    if (!deb.ok) {
      if (prev && !sameTop) this.hall.wallet.debit(prev.pid, { gold: held }, 'auction_refund', listing.id);
      listing.status = 'active';
      return this.err(session, reqId, 'E_BALANCE');
    }
    const tax = taxOf(price);
    const net = Math.max(0, price - tax);
    const credit = this.hall.wallet.credit(listing.sellerPid, { gold: net }, 'auction_sale', listing.id);
    if (!credit.ok) {
      this.hall.wallet.credit(pid, { gold: cash }, 'auction_refund', listing.id);
      if (prev && !sameTop) this.hall.wallet.debit(prev.pid, { gold: held }, 'auction_refund', listing.id);
      listing.status = 'active';
      return this.err(session, reqId, 'E_SOLD');
    }
    this.writeTax(listing.id, tax, now);
    /* 先写 committing，再交割；崩溃后由 recover() 按双边流水补齐或回滚 */
    this.journal({
      kind: 'buy', state: 'committing', sellerPid: listing.sellerPid, buyerPid: pid,
      listingId: listing.id, itemId: listing.itemId, mode: mode,
      price: price, net: net, tax: tax, cashPaid: cash, heldApplied: sameTop ? held : 0,
      txBuyer: deb.tx && deb.tx.id, txSeller: credit.tx && credit.tx.id,
      txBidRefund: refundTx && refundTx.id
    });
    let delivered = null;
    let channel = 'bag';
    let mailId = '';
    try {
      if (bagOk) delivered = items.materialize(pid, listing.snapshot);
      if (!delivered) {
        channel = 'mail';
        const mr = this.hall.mail.system(pid, {
          title: '交易所成交',
          body: '你购买的「' + (listing.snapshot && listing.snapshot.name || '装备') + '」已送达。背包已满，暂存邮箱。',
          attach: { items: [Object.assign({ kind: 'equip' }, listing.snapshot)] },
          refId: listing.id
        });
        if (!mr.ok) throw new Error('MAIL_FULL');
        mailId = mr.mail.id;
      }
    } catch (e) {
      /* 交割失败：双边钱包回滚，挂单回到 active，物品仍在托管表 */
      this.hall.wallet.credit(pid, { gold: cash }, 'auction_refund', listing.id);
      this.hall.wallet.debit(listing.sellerPid, { gold: net }, 'auction_refund', listing.id);
      if (prev && !sameTop) this.hall.wallet.debit(prev.pid, { gold: held }, 'auction_refund', listing.id);
      listing.status = 'active';
      listing.topBid = prev;
      this.journal({
        kind: 'buy', state: 'failed', sellerPid: listing.sellerPid, buyerPid: pid,
        listingId: listing.id, itemId: listing.itemId, reason: String(e && e.message || 'deliver')
      });
      try { store.flush(); } catch (e2) {}
      return this.err(session, reqId, 'E_BAG_FULL');
    }
    items.markSold(listing.itemId, pid);
    listing.status = 'sold';
    listing.soldAt = now;
    listing.buyerPid = pid;
    listing.buyerName = this.profileName(pid);
    listing.buyReqId = reqId;
    listing.tax = tax;
    listing.net = net;
    listing.delivery = { channel: channel, clientUid: delivered ? delivered.uid : undefined, mailId: mailId || undefined };
    listing.settlement = {
      buyerPaid: price, sellerNet: net, tax: tax, cashPaid: cash,
      heldApplied: sameTop ? held : 0, refundedBidder: prev && !sameTop ? prev.pid : '',
      txBuyer: deb.tx && deb.tx.id, txSeller: credit.tx && credit.tx.id,
      txBidRefund: refundTx && refundTx.id, at: now
    };
    store.auctionSave(listing);
    this.releaseLock(listing.sellerPid, listing.originUid, listing.id);
    this.touchProfile(pid, {
      auctionBuyDay: dayKey(now), auctionBuyCount: int(store.profile(pid).auctionBuyCount) + 1
    });
    this.invalidateRep(pid);
    this.invalidateRep(listing.sellerPid);
    /* 卖家成交通知：邮件满不影响成交，仅跳过通知 */
    try {
      this.hall.mail.system(listing.sellerPid, {
        title: '交易所成交通知',
        body: '你的「' + (listing.snapshot && listing.snapshot.name || '装备') + '」以 ' + price +
          ' 金币成交，扣除 5% 成交税后实收 ' + net + ' 金币。',
        refId: listing.id
      });
    } catch (e) {}
    this.journal({
      kind: 'buy', state: 'done', sellerPid: listing.sellerPid, buyerPid: pid,
      listingId: listing.id, itemId: listing.itemId, mode: mode,
      price: price, net: net, tax: tax, channel: channel
    });
    try { store.flush(); } catch (e) {}
    this.push(listing.sellerPid, {
      t: 'auctionSold', listingId: listing.id, price: price, net: net, tax: tax
    });
    const outItem = delivered ? Object.assign({ uid: delivered.uid }, items.viewOf(listing.snapshot)) : null;
    this.send(session, {
      t: 'auctionBuyAck', reqId: reqId, ok: true, listingId: listing.id, mode: mode,
      item: outItem, channel: channel, mailId: mailId || '',
      wallet: this.hall.wallet.state(pid)
    });
  }

  /* ---------- p81：出价 ---------- */
  bid(session, msg) {
    const pid = session && session.pid;
    const reqId = this.beginReq(session, msg);
    if (!reqId) return;
    if (!this.gate(session, reqId)) return;
    msg = msg || {};
    const now = this.now();
    const listing = store.auctionOf(String(msg.listingId || ''));
    if (!listing) return this.err(session, reqId, 'E_SOLD');
    if (modeOf(listing) !== MODES.BID) return this.err(session, reqId, 'E_MODE');
    if (listing.status === 'active' && now >= listing.expireAt) {
      if (listing.topBid) this.settleBidWinner(listing, now);
      else this.expireOne(listing, now);
      return this.err(session, reqId, 'E_AUCTION_ENDED');
    }
    if (listing.status !== 'active') return this.err(session, reqId, 'E_SOLD');
    if (listing.sellerPid === pid) return this.err(session, reqId, 'E_SELF_BUY');
    const amount = int(msg.amount);
    const top = listing.topBid;
    const floor = bidFloor(listing);
    if (amount < floor) return this.err(session, reqId, 'E_BID_LOW', { min: floor, current: int(listing.currentPrice) });
    const buyout = int(listing.buyoutPrice);
    /* 出价达到一口价：按一口价直接成交（多出部分不扣，最高出价者也可直接买断） */
    if (buyout > 0 && amount >= buyout) {
      return this.buy(session, Object.assign({}, msg, { reqId: reqId + '-buyout' }));
    }
    if (top && top.pid === pid) return this.err(session, reqId, 'E_BID_TOP');
    if (!this.rateOk(this.bidTimes, pid, BID_PER_MIN, now)) return this.err(session, reqId, 'E_RATE');
    const state = this.hall.wallet.state(pid);
    if (state.gold < amount) return this.err(session, reqId, 'E_BALANCE', { price: amount, gold: state.gold });
    const deb = this.hall.wallet.debit(pid, { gold: amount }, 'auction_buy', listing.id);
    if (!deb.ok) return this.err(session, reqId, 'E_BALANCE', { price: amount, gold: deb.state && deb.state.gold });
    let refundTx = null;
    if (top) {
      const rf = this.hall.wallet.credit(top.pid, { gold: int(top.amount) }, 'auction_refund', listing.id);
      if (!rf.ok) {
        this.hall.wallet.credit(pid, { gold: amount }, 'auction_refund', listing.id);
        return this.err(session, reqId, 'E_SOLD');
      }
      refundTx = rf.tx;
      this.outbidNotice(top, listing, '你的出价已被超越，金币已退回钱包');
    }
    const bidderName = this.profileName(pid);
    listing.topBid = { pid: pid, name: bidderName, amount: amount, at: now, txId: deb.tx && deb.tx.id };
    listing.currentPrice = amount;
    listing.bidCount = Math.max(0, int(listing.bidCount)) + 1;
    listing.bids = (listing.bids || []).concat([{ pid: pid, name: bidderName, amount: amount, at: now }]).slice(-MAX_BID_HISTORY);
    store.auctionSave(listing);
    this.journal({
      kind: 'bid', state: 'held', sellerPid: listing.sellerPid, bidderPid: pid,
      prevBidderPid: top ? top.pid : '', listingId: listing.id, itemId: listing.itemId,
      amount: amount, prevAmount: top ? int(top.amount) : 0,
      txBid: deb.tx && deb.tx.id, txRefund: refundTx && refundTx.id
    });
    try { store.flush(); } catch (e) {}
    this.push(listing.sellerPid, {
      t: 'auctionBidNew', listingId: listing.id, amount: amount, bidderName: bidderName,
      bidCount: listing.bidCount
    });
    this.send(session, {
      t: 'auctionBidAck', reqId: reqId, ok: true, listingId: listing.id,
      amount: amount, refunded: top ? int(top.amount) : 0,
      wallet: this.hall.wallet.state(pid), listing: this.listingView(listing, pid)
    });
  }
  outbidNotice(prev, listing, text) {
    if (!prev || !prev.pid) return;
    const name = listing.snapshot && listing.snapshot.name || '装备';
    /* p94：出价被超越 —— 在线只推送，离线写邮件；同一笔出价只提醒一次 */
    if (!this.noticeOnce(listing, 'outbid:' + prev.pid + ':' + int(prev.at) + ':' + int(prev.amount))) return;
    this.notifyOrMail(prev.pid, {
      t: 'auctionOutbid', listingId: listing.id, amount: int(prev.amount),
      current: int(listing.currentPrice), msg: text
    }, {
      title: '拍卖出价退回',
      body: '你在「' + name + '」的出价 ' + int(prev.amount) + ' 金币已被超越，金币已全额退回钱包。' + (text || ''),
      refId: listing.id, tab: 'bid', id: listing.id
    });
  }
  writeTax(refId, tax, now) {
    const n = Math.max(0, int(tax));
    if (!n) return null;
    try {
      const tx = {
        id: 'wtax' + now.toString(36) + '-' + refId,
        pid: SINK_PID, type: 'auction_tax', gold: n, diamond: 0,
        balanceGold: 0, balanceDiamond: 0, refId: refId, at: now
      };
      store.addWalletTx(tx);
      return tx;
    } catch (e) { return null; }
  }
  /* 竞价到期：最高出价者的钱已在托管，直接结算给卖家并交割 */
  settleBidWinner(listing, now) {
    if (!listing || listing.status !== 'active' || !listing.topBid) return { ok: false };
    now = Number(now) || this.now();
    const top = listing.topBid;
    const price = int(top.amount);
    const tax = taxOf(price);
    const net = Math.max(0, price - tax);
    listing.status = 'locked';
    listing.tax = tax;
    listing.net = net;
    const credit = this.hall.wallet.credit(listing.sellerPid, { gold: net }, 'auction_sale', listing.id);
    if (!credit.ok) {
      listing.status = 'active';
      this.journal({
        kind: 'bidSettle', state: 'failed', sellerPid: listing.sellerPid, buyerPid: top.pid,
        listingId: listing.id, itemId: listing.itemId, price: price, net: net, tax: tax, reason: 'seller-credit'
      });
      return { ok: false };
    }
    this.writeTax(listing.id, tax, now);
    this.journal({
      kind: 'bidSettle', state: 'committing', sellerPid: listing.sellerPid, buyerPid: top.pid,
      listingId: listing.id, itemId: listing.itemId, price: price, net: net, tax: tax,
      txSeller: credit.tx && credit.tx.id
    });
    let delivered = null;
    let channel = 'bag';
    let mailId = '';
    try {
      delivered = items.materialize(top.pid, listing.snapshot);
      if (!delivered) {
        channel = 'mail';
        const mr = this.hall.mail.system(top.pid, {
          title: '竞拍成功',
          body: '你以 ' + price + ' 金币拍得「' + (listing.snapshot && listing.snapshot.name || '装备') + '」，背包已满，暂存邮箱。',
          attach: { items: [Object.assign({ kind: 'equip' }, listing.snapshot)] },
          refId: listing.id
        });
        if (!mr.ok) throw new Error('MAIL_FULL');
        mailId = mr.mail.id;
      }
    } catch (e) {
      listing.flags = Object.assign({}, listing.flags, {
        deliveryPending: true, nextDeliveryAt: now + RETURN_RETRY_MS
      });
    }
    items.markSold(listing.itemId, top.pid);
    listing.status = 'sold';
    listing.soldAt = now;
    listing.buyerPid = top.pid;
    listing.buyerName = top.name || this.profileName(top.pid);
    listing.delivery = delivered || mailId
      ? { channel: channel, clientUid: delivered ? delivered.uid : undefined, mailId: mailId || undefined }
      : null;
    listing.settlement = {
      buyerPaid: price, sellerNet: net, tax: tax, cashPaid: 0, heldApplied: price,
      txSeller: credit.tx && credit.tx.id, at: now, by: 'deadline'
    };
    listing.flags = Object.assign({}, listing.flags, { bidSettled: true });
    store.auctionSave(listing);
    this.releaseLock(listing.sellerPid, listing.originUid, listing.id);
    this.invalidateRep(listing.sellerPid);
    this.invalidateRep(top.pid);
    try {
      this.hall.mail.system(listing.sellerPid, {
        title: '拍卖成交',
        body: '你的「' + (listing.snapshot && listing.snapshot.name || '装备') + '」以 ' + price +
          ' 金币成交，扣除 5% 成交税后实收 ' + net + ' 金币。',
        refId: listing.id
      });
    } catch (e) {}
    this.push(listing.sellerPid, {
      t: 'auctionSold', listingId: listing.id, price: price, net: net, tax: tax, by: 'bid'
    });
    this.push(top.pid, {
      t: 'auctionWon', listingId: listing.id, price: price,
      channel: listing.delivery ? listing.delivery.channel : 'pending',
      item: delivered ? Object.assign({ uid: delivered.uid }, items.viewOf(listing.snapshot)) : null
    });
    this.journal({
      kind: 'bidSettle', state: 'done', sellerPid: listing.sellerPid, buyerPid: top.pid,
      listingId: listing.id, itemId: listing.itemId,
      price: price, net: net, tax: tax, channel: listing.delivery ? listing.delivery.channel : 'pending'
    });
    try { store.flush(); } catch (e) {}
    return { ok: true, price: price, net: net, tax: tax };
  }

  /* ---------- 下架 ---------- */
  cancel(session, msg) {
    const pid = session && session.pid;
    const reqId = this.beginReq(session, msg);
    if (!reqId) return;
    if (!this.gate(session, reqId)) return;
    msg = msg || {};
    const now = this.now();
    const listing = store.auctionOf(String(msg.listingId || ''));
    if (!listing || listing.sellerPid !== pid) return this.err(session, reqId, 'E_SOLD');
    if (listing.status !== 'active' || now >= listing.expireAt) return this.err(session, reqId, 'E_SOLD');
    const p = leveling.ensureProfile(pid);
    this.dayReset(p, now);
    if (int(p.auctionCancelDayCount) >= CANCEL_PER_DAY) return this.err(session, reqId, 'E_RATE');
    const top = modeOf(listing) === MODES.BID ? listing.topBid : null;
    let refundTx = null;
    if (top) {
      const rf = this.hall.wallet.credit(top.pid, { gold: int(top.amount) }, 'auction_refund', listing.id);
      if (!rf.ok) return this.err(session, reqId, 'E_SOLD');
      refundTx = rf.tx;
      this.outbidNotice(top, listing, '卖家已撤销拍卖，金币已退回钱包');
    }
    listing.status = 'cancelled';
    listing.cancelledAt = now;
    listing.cancelRefund = top ? { pid: top.pid, amount: int(top.amount), txId: refundTx && refundTx.id } : null;
    store.auctionSave(listing);
    const ret = this.returnItem(listing, 'cancel');
    this.touchProfile(pid, {
      auctionCancelDay: p.auctionCancelDay,
      auctionCancelDayCount: int(p.auctionCancelDayCount) + 1
    });
    this.invalidateRep(pid);
    if (top) this.invalidateRep(top.pid);
    this.journal({
      kind: 'cancel', state: ret.ok ? 'returned' : 'return_pending',
      sellerPid: pid, listingId: listing.id, itemId: listing.itemId,
      price: listing.price, fee: listing.fee, tax: listing.tax,
      refundedBidder: top ? top.pid : '', refundedAmount: top ? int(top.amount) : 0,
      txRefund: refundTx && refundTx.id
    });
    try { store.flush(); } catch (e) {}
    this.send(session, {
      t: 'auctionCancelAck', reqId: reqId, ok: true, listingId: listing.id,
      mailId: ret.mailId || '', pending: !ret.ok,
      refunded: top ? int(top.amount) : 0,
      msg: (top ? '已撤销拍卖，最高出价 ' + int(top.amount) + ' 金币已退回。' : '') +
        (ret.ok ? '物品已通过邮件退回' : '邮箱已满，物品暂存交易所，清出邮箱后自动退回')
    });
  }

  /* ---------- p81：求购 ---------- */
  wantedCreate(session, msg) {
    const pid = session && session.pid;
    const reqId = this.beginReq(session, msg);
    if (!reqId) return;
    if (!this.gate(session, reqId)) return;
    msg = msg || {};
    const now = this.now();
    const tpl = items.tplOf(int(msg.tplId));
    if (!tpl) return this.err(session, reqId, 'E_ITEM_INVALID');
    const qty = int(msg.qty);
    if (qty < 1 || qty > WANTED_QTY_MAX) return this.err(session, reqId, 'E_WANTED_QTY');
    const unitPrice = int(msg.unitPrice);
    const cap = priceCap(tpl.rarity, 0);
    if (unitPrice < MIN_PRICE || unitPrice > cap) {
      return this.err(session, reqId, 'E_PRICE_RANGE', { min: MIN_PRICE, max: cap });
    }
    const hours = durationOf(msg.hours);
    if (msg.hours != null && DURATIONS.indexOf(int(msg.hours)) < 0) return this.err(session, reqId, 'E_DURATION');
    const p = leveling.ensureProfile(pid);
    this.dayReset(p, now);
    const rep = this.reputation(pid);
    if (this.activeWantedCountOf(pid) >= rep.limits.wantedActive) {
      return this.err(session, reqId, rep.limits.low ? 'E_REP_LIMIT' : 'E_WANTED_FULL');
    }
    if (int(p.auctionWantedDayCount) >= rep.limits.wantedDay) {
      return this.err(session, reqId, rep.limits.low ? 'E_REP_LIMIT' : 'E_RATE');
    }
    if (!this.rateOk(this.wantedTimes, pid, WANTED_PER_MIN, now)) return this.err(session, reqId, 'E_RATE');
    const total = qty * unitPrice;
    const state = this.hall.wallet.state(pid);
    if (state.gold < total) return this.err(session, reqId, 'E_BALANCE', { price: total, gold: state.gold });
    const id = store.wantedSeqNext();
    this.journal({
      kind: 'wantedCreate', state: 'intent', buyerPid: pid, wantedId: id,
      tplId: int(tpl.id), qty: qty, unitPrice: unitPrice, total: total, hours: hours
    });
    const deb = this.hall.wallet.debit(pid, { gold: total }, 'auction_buy', id);
    if (!deb.ok) return this.err(session, reqId, 'E_BALANCE', { price: total, gold: deb.state && deb.state.gold });
    this.journal({
      kind: 'wantedCreate', state: 'escrowed', buyerPid: pid, wantedId: id,
      tplId: int(tpl.id), qty: qty, unitPrice: unitPrice, total: total,
      txEscrow: deb.tx && deb.tx.id
    });
    const order = {
      id: id, kind: 'wanted',
      buyerPid: pid,
      buyerName: cleanName(session.name) || this.profileName(pid),
      tplId: int(tpl.id), itemName: String(tpl.name || '').slice(0, 24),
      slot: String(tpl.type || ''), rarity: int(tpl.rarity),
      qty: qty, filled: 0,
      unitPrice: unitPrice, total: total, escrowGold: total,
      status: 'active',
      createdAt: now, expireAt: now + hours * 3600000, durationH: hours,
      escrowTx: deb.tx && deb.tx.id,
      supplies: [],
      version: 1, flags: {}
    };
    store.wantedSave(order);
    this.touchProfile(pid, {
      auctionWantedDay: p.auctionWantedDay,
      auctionWantedDayCount: int(p.auctionWantedDayCount) + 1
    });
    this.invalidateRep(pid);
    this.journal({
      kind: 'wantedCreate', state: 'active', buyerPid: pid, wantedId: id,
      tplId: order.tplId, qty: qty, unitPrice: unitPrice, total: total,
      txEscrow: order.escrowTx, hours: hours
    });
    try { store.flush(); } catch (e) {}
    this.send(session, {
      t: 'auctionWantedAck', reqId: reqId, ok: true, order: this.wantedView(order, pid),
      wallet: this.hall.wallet.state(pid)
    });
  }
  /* ---------- p94：求购供货候选（放宽匹配 + 匹配度 + 差价） ---------- */
  supplyCandidates(session, msg) {
    const pid = session && session.pid;
    if (!pid) return this.err(session, '', 'E_BAD_REQ');
    msg = msg || {};
    const now = this.now();
    const order = store.wantedOf(String(msg.wantedId || msg.id || ''));
    if (!order) return this.err(session, msg.reqId, 'E_WANTED_REMAIN');
    if (order.status !== 'active' || now >= order.expireAt) return this.err(session, msg.reqId, 'E_AUCTION_ENDED');
    if (order.buyerPid === pid) return this.err(session, msg.reqId, 'E_WANTED_OWN');
    const social = this.hall.social;
    const equipped = social && social.inv.get(pid) ? social.inv.get(pid).equipped : null;
    const snap = inventory.snapshot(pid);
    const unitPrice = int(order.unitPrice);
    const tax = taxOf(unitPrice);
    const rows = [];
    for (const it of (snap.items || [])) {
      if (!it || it.tplId == null || it.uid == null) continue;
      if (it.slot) continue;
      const uid = String(it.uid);
      if (equipped && equipped.has(uid)) continue;
      if (items.isEscrowedOrigin(pid, uid)) continue;
      if (social && social.locks.has(social.lockKey(pid, uid))) continue;
      const check = items.snapshotOfItem(it);
      if (!check.ok) continue;
      const mi = this.matchInfo(order, check.snapshot);
      if (!mi.level) continue;
      const tpl = items.tplOf(check.snapshot.tplId);
      const refPrice = Math.max(0, int(tpl && tpl.price));
      rows.push({
        uid: uid, item: items.viewOf(check.snapshot),
        match: mi.label, matchPct: mi.pct, exact: mi.exact,
        refPrice: refPrice, priceDiff: unitPrice - refPrice,
        unitPrice: unitPrice, tax: tax, net: Math.max(0, unitPrice - tax),
        remainQty: Math.max(0, int(order.qty) - int(order.filled))
      });
    }
    /* 严格匹配优先；同档按差价绝对值、战力排序，贴合玩家「先卖最像的」直觉 */
    rows.sort(function (a, b) {
      if (a.exact !== b.exact) return a.exact ? -1 : 1;
      if (a.matchPct !== b.matchPct) return b.matchPct - a.matchPct;
      const da = Math.abs(a.priceDiff), db = Math.abs(b.priceDiff);
      if (da !== db) return da - db;
      return int(b.item && b.item.power) - int(a.item && a.item.power);
    });
    this.send(session, {
      t: 'auctionSupplyView', reqId: String(msg.reqId || ''), wantedId: order.id,
      order: this.wantedView(order, pid),
      rows: rows.slice(0, SUPPLY_CAND_MAX), total: rows.length,
      serverTs: now
    });
  }
  wantedSupply(session, msg) {
    const pid = session && session.pid;
    const reqId = this.beginReq(session, msg);
    if (!reqId) return;
    if (!this.gate(session, reqId)) return;
    msg = msg || {};
    const now = this.now();
    const order = store.wantedOf(String(msg.wantedId || msg.id || ''));
    if (!order) return this.err(session, reqId, 'E_WANTED_REMAIN');
    if (order.status === 'active' && now >= order.expireAt) {
      this.wantedExpire(order, now);
      return this.err(session, reqId, 'E_AUCTION_ENDED');
    }
    if (order.status !== 'active') return this.err(session, reqId, 'E_AUCTION_ENDED');
    if (order.buyerPid === pid) return this.err(session, reqId, 'E_WANTED_OWN');
    const remain = Math.max(0, int(order.qty) - int(order.filled));
    if (remain <= 0) return this.err(session, reqId, 'E_WANTED_REMAIN');
    const raw = Array.isArray(msg.uids) ? msg.uids : (msg.uid != null ? [msg.uid] : []);
    const uids = [];
    const seen = new Set();
    for (const v of raw) {
      const u = String(v == null ? '' : v);
      if (!u || seen.has(u)) continue;
      seen.add(u);
      uids.push(u);
    }
    if (!uids.length) return this.err(session, reqId, 'E_ITEM_NOT_FOUND');
    if (uids.length > remain) return this.err(session, reqId, 'E_WANTED_REMAIN', { remain: remain });
    const social = this.hall.social;
    const snap = inventory.snapshot(pid);
    const picks = [];
    for (const uid of uids) {
      if (items.isEscrowedOrigin(pid, uid)) return this.err(session, reqId, 'E_ITEM_LOCKED');
      if (social && social.locks.has(social.lockKey(pid, uid))) return this.err(session, reqId, 'E_ITEM_LOCKED');
      const invItem = snap.items.find(function (it) { return String(it.uid) === uid; });
      if (!invItem) return this.err(session, reqId, 'E_ITEM_NOT_FOUND');
      if (invItem.slot || (social && social.inv.get(pid) && social.inv.get(pid).equipped.has(uid))) {
        return this.err(session, reqId, 'E_ITEM_EQUIPPED');
      }
      const check = items.snapshotOfItem(invItem);
      if (!check.ok) return this.err(session, reqId, check.code || 'E_ITEM_INVALID');
      /* p94：品质必须一致；模板不同但同部位（武器按类别）允许放宽匹配 */
      const mi = this.matchInfo(order, check.snapshot);
      if (!mi.level) {
        return this.err(session, reqId, 'E_ITEM_MISMATCH', { tplId: order.tplId });
      }
      const refTpl = items.tplOf(check.snapshot.tplId);
      picks.push({
        uid: uid, snapshot: check.snapshot, match: mi,
        refPrice: Math.max(0, int(refTpl && refTpl.price))
      });
    }
    const gross = uids.length * int(order.unitPrice);
    if (int(order.escrowGold) < gross) return this.err(session, reqId, 'E_WANTED_REMAIN');
    const invSnap = inventory.snapshot(order.buyerPid);
    const bagFree = Math.max(0, int(invSnap.max) - int(invSnap.count));
    const mailFree = this.mailRoom(order.buyerPid) ? uids.length : 0;
    if (bagFree + mailFree < uids.length) return this.err(session, reqId, 'E_BAG_FULL');
    const tax = taxOf(gross);
    const net = Math.max(0, gross - tax);
    const sid = 'ws_' + now.toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const itemIds = [];
    for (const pick of picks) {
      const reg = items.registerEscrow(pid, pick.uid, pick.snapshot, order.id);
      if (!reg.ok) {
        for (const itemId of itemIds) items.markReturned(itemId, pid);
        return this.err(session, reqId, reg.code || 'E_ITEM_LOCKED');
      }
      pick.itemId = reg.item.itemId;
      itemIds.push(reg.item.itemId);
    }
    this.journal({
      kind: 'wantedSupply', state: 'committing', sid: sid,
      buyerPid: order.buyerPid, sellerPid: pid, wantedId: order.id,
      tplId: order.tplId, qty: uids.length, unitPrice: int(order.unitPrice),
      gross: gross, net: net, tax: tax, itemIds: itemIds
    });
    const credit = this.hall.wallet.credit(pid, { gold: net }, 'auction_sale', order.id);
    if (!credit.ok) {
      for (const itemId of itemIds) items.markReturned(itemId, pid);
      this.journal({
        kind: 'wantedSupply', state: 'failed', sid: sid, buyerPid: order.buyerPid, sellerPid: pid,
        wantedId: order.id, reason: 'seller-credit'
      });
      return this.err(session, reqId, 'E_SOLD');
    }
    this.writeTax(order.id, tax, now);
    this.journal({
      kind: 'wantedSupply', state: 'paid', sid: sid,
      buyerPid: order.buyerPid, sellerPid: pid, wantedId: order.id,
      qty: uids.length, gross: gross, net: net, tax: tax,
      itemIds: itemIds, txSeller: credit.tx && credit.tx.id
    });
    /* 物品移出卖家背包并交割给买家：背包优先，其余合并进一封邮件 */
    try { inventory.merge(pid, [], uids); } catch (e) { console.error('[auction] wanted inv remove failed', e.message); }
    for (const pick of picks) {
      this.removeTracked(pid, pick.uid);
      this.addLock(pid, pick.uid, order.id);
    }
    const delivered = [];
    const mailItems = [];
    for (const pick of picks) {
      items.markSold(pick.itemId, order.buyerPid);
      this.releaseLock(pid, pick.uid, order.id);
      const got = items.materialize(order.buyerPid, pick.snapshot);
      if (got) {
        delivered.push({ itemId: pick.itemId, channel: 'bag', uid: got.uid, snapshot: pick.snapshot, name: got.name });
      } else {
        mailItems.push(pick);
      }
    }
    let mailId = '';
    let pending = false;
    if (mailItems.length) {
      const mr = this.hall.mail.system(order.buyerPid, {
        title: '求购成交',
        body: '你求购的「' + order.itemName + '」已有 ' + mailItems.length + ' 件到货，背包已满，暂存邮箱。',
        attach: { items: mailItems.map(function (x) { return Object.assign({ kind: 'equip' }, x.snapshot); }) },
        refId: order.id
      });
      if (mr.ok) {
        mailId = mr.mail.id;
        for (const x of mailItems) delivered.push({ itemId: x.itemId, channel: 'mail', mailId: mailId, snapshot: x.snapshot });
      } else {
        pending = true;
        order.flags = Object.assign({}, order.flags, {
          wantedDeliveryPending: (order.flags && order.flags.wantedDeliveryPending || []).concat(mailItems.map(function (x) {
            return { itemId: x.itemId, snapshot: x.snapshot };
          }))
        });
        for (const x of mailItems) delivered.push({ itemId: x.itemId, channel: 'pending', snapshot: x.snapshot });
      }
    }
    order.filled = int(order.filled) + uids.length;
    order.escrowGold = Math.max(0, int(order.escrowGold) - gross);
    order.supplies = (order.supplies || []).concat([{
      sid: sid, sellerPid: pid, sellerName: this.profileName(pid),
      qty: uids.length, unitPrice: int(order.unitPrice),
      gross: gross, tax: tax, net: net, itemIds: itemIds,
      /* p94：记录本笔供货的匹配口径，便于对账与客服复核 */
      matches: picks.map(function (p) {
        return { uid: p.uid, pct: p.match.pct, label: p.match.label, priceDiff: int(order.unitPrice) - int(p.refPrice) };
      }),
      delivery: { bag: delivered.filter(function (x) { return x.channel === 'bag'; }).length, mail: mailId ? mailItems.length : 0 },
      at: now, txSeller: credit.tx && credit.tx.id
    }]).slice(-50);
    if (order.filled >= int(order.qty)) {
      order.status = 'done';
      order.closedAt = now;
      order.escrowGold = 0;
    }
    store.wantedSave(order);
    this.touchProfile(pid, {
      auctionBuyDay: dayKey(now), auctionBuyCount: int(store.profile(pid).auctionBuyCount) + 1
    });
    this.invalidateRep(pid);
    this.invalidateRep(order.buyerPid);
    this.journal({
      kind: 'wantedSupply', state: 'done', sid: sid,
      buyerPid: order.buyerPid, sellerPid: pid, wantedId: order.id,
      qty: uids.length, gross: gross, net: net, tax: tax,
      itemIds: itemIds, mailId: mailId, pending: pending,
      txSeller: credit.tx && credit.tx.id
    });
    try { store.flush(); } catch (e) {}
    /* p94：求购被满足 —— 在线即时推送，离线写站内邮件（同一次供货只提醒一次） */
    if (this.noticeOnce(order, 'filled:' + sid)) {
      const names = delivered.map(function (x) { return (x.snapshot && x.snapshot.name) || '装备'; });
      const brief = names.slice(0, 5).join('、') + (names.length > 5 ? ' 等' : '');
      this.notifyOrMail(order.buyerPid, {
        t: 'auctionWantedFilled', wantedId: order.id, qty: uids.length,
        filled: order.filled, status: order.status,
        items: delivered.map(function (x) {
          const snap = x.snapshot || {};
          return {
            channel: x.channel, uid: x.uid || 0, name: snap.name, tplId: snap.tplId,
            stats: snap.stats || null, enh: snap.enh || 0, affixes: snap.affixes || []
          };
        })
      }, {
        title: order.status === 'done' ? '求购已完成' : '求购已到货',
        body: '你求购的「' + order.itemName + '」到货 ' + uids.length + ' 件' +
          (brief ? '：' + brief : '') + '，进度 ' + int(order.filled) + '/' + int(order.qty) + '。',
        refId: order.id, tab: 'wanted', id: order.id
      });
    }
    this.send(session, {
      t: 'auctionSupplyAck', reqId: reqId, ok: true, wantedId: order.id,
      qty: uids.length, gross: gross, tax: tax, net: net,
      itemIds: itemIds, mailId: mailId, pending: pending,
      matches: picks.map(function (p) {
        return {
          uid: p.uid, match: p.match.label, matchPct: p.match.pct, exact: p.match.exact,
          priceDiff: int(order.unitPrice) - int(p.refPrice)
        };
      }),
      order: this.wantedView(order, pid),
      wallet: this.hall.wallet.state(pid)
    });
  }
  wantedCancel(session, msg) {
    const pid = session && session.pid;
    const reqId = this.beginReq(session, msg);
    if (!reqId) return;
    if (!this.gate(session, reqId)) return;
    msg = msg || {};
    const now = this.now();
    const order = store.wantedOf(String(msg.wantedId || msg.id || ''));
    if (!order || order.buyerPid !== pid) return this.err(session, reqId, 'E_BAD_REQ');
    if (order.status !== 'active') return this.err(session, reqId, 'E_AUCTION_ENDED');
    const refund = Math.max(0, int(order.escrowGold));
    if (refund > 0) this.hall.wallet.credit(pid, { gold: refund }, 'auction_refund', order.id);
    order.status = 'cancelled';
    order.cancelledAt = now;
    order.closedAt = now;
    order.escrowGold = 0;
    order.refundGold = refund;
    store.wantedSave(order);
    this.invalidateRep(pid);
    this.journal({
      kind: 'wantedCancel', state: 'done', buyerPid: pid, wantedId: order.id,
      refund: refund
    });
    try { store.flush(); } catch (e) {}
    this.send(session, {
      t: 'auctionWantedCancelAck', reqId: reqId, ok: true, wantedId: order.id,
      refund: refund, wallet: this.hall.wallet.state(pid)
    });
  }
  wantedExpire(order, now) {
    if (!order || order.status !== 'active') return { ok: false };
    now = Number(now) || this.now();
    const refund = Math.max(0, int(order.escrowGold));
    if (refund > 0) this.hall.wallet.credit(order.buyerPid, { gold: refund }, 'auction_refund', order.id);
    order.status = 'expired';
    order.expiredAt = now;
    order.closedAt = now;
    order.escrowGold = 0;
    order.refundGold = refund;
    store.wantedSave(order);
    this.invalidateRep(order.buyerPid);
    this.journal({
      kind: 'wantedExpire', state: 'done', buyerPid: order.buyerPid,
      wantedId: order.id, refund: refund
    });
    this.push(order.buyerPid, {
      t: 'auctionWantedExpired', wantedId: order.id, refund: refund
    });
    return { ok: true, refund: refund };
  }
  returnItem(listing, reason) {
    if (!listing) return { ok: false, code: 'E_SOLD' };
    const now = this.now();
    const title = reason === 'expire' ? '交易所到期退回' : '交易所下架退回';
    const body = '你的寄卖「' + (listing.snapshot && listing.snapshot.name || '装备') +
      '」已' + (reason === 'expire' ? '到期' : '下架') + '，装备随邮件退回。上架费不退。';
    const mr = this.hall.mail.system(listing.sellerPid, {
      title: title,
      body: body,
      attach: { items: [Object.assign({ kind: 'equip' }, listing.snapshot)] },
      refId: listing.id
    });
    if (!mr.ok) {
      listing.flags = Object.assign({}, listing.flags, {
        returnPending: true, returnReason: reason, nextReturnAt: now + RETURN_RETRY_MS
      });
      store.auctionSave(listing);
      this.journal({
        kind: reason === 'expire' ? 'expire' : 'return', state: 'return_pending',
        sellerPid: listing.sellerPid, listingId: listing.id, itemId: listing.itemId,
        reason: mr.code || 'MAIL_FULL'
      });
      return { ok: false, code: mr.code || 'MAIL_FULL' };
    }
    items.markReturned(listing.itemId, listing.sellerPid);
    listing.status = 'returned';
    listing.returnedAt = now;
    listing.returnMailId = mr.mail.id;
    listing.flags = Object.assign({}, listing.flags, { returnPending: false, nextReturnAt: 0 });
    store.auctionSave(listing);
    this.releaseLock(listing.sellerPid, listing.originUid, listing.id);
    return { ok: true, mailId: mr.mail.id };
  }
  expireOne(listing, now) {
    if (!listing || listing.status !== 'active') return { ok: false };
    listing.status = 'expired';
    listing.expiredAt = now || this.now();
    store.auctionSave(listing);
    const ret = this.returnItem(listing, 'expire');
    this.invalidateRep(listing.sellerPid);
    this.journal({
      kind: 'expire', state: ret.ok ? 'returned' : 'return_pending',
      sellerPid: listing.sellerPid, listingId: listing.id, itemId: listing.itemId,
      price: listing.price, fee: listing.fee
    });
    if (ret.ok) {
      this.push(listing.sellerPid, {
        t: 'auctionExpired', listingId: listing.id, sellerPid: listing.sellerPid, mailId: ret.mailId
      });
    }
    return ret;
  }

  /* ---------- 定时任务 ---------- */
  tick(now) {
    now = Number(now) || this.now();
    try {
      for (const l of store.auctionsAll()) {
        if (!l) continue;
        if (l.status === 'active' && now >= l.expireAt) {
          if (modeOf(l) === MODES.BID && l.topBid) this.settleBidWinner(l, now);
          else this.expireOne(l, now);
        } else if ((l.status === 'expired' || l.status === 'cancelled' || l.status === 'returned') &&
          l.flags && l.flags.returnPending && (!l.flags.nextReturnAt || now >= l.flags.nextReturnAt)) {
          this.returnItem(l, l.flags.returnReason || 'expire');
        } else if (l.status === 'sold' && l.flags && l.flags.deliveryPending && now >= (l.flags.nextDeliveryAt || 0)) {
          this.retryDelivery(l, now);
        }
      }
      for (const o of store.wantedAll()) {
        if (!o) continue;
        if (o.status === 'active' && now >= o.expireAt) this.wantedExpire(o, now);
        else if (o.status === 'active' && o.flags && o.flags.wantedDeliveryPending &&
          o.flags.wantedDeliveryPending.length) this.retryWantedDelivery(o);
      }
      this.remindWatches(now);
    } catch (e) { console.error('[auction] tick failed', e.message); }
    this.cleanReqs();
    if (now - this.lastPrune > 3600000) {
      this.lastPrune = now;
      try { store.auctionPrune(now); store.escrowPrune(now); store.wantedPrune(now); } catch (e) {}
    }
  }
  /* 关注到期前提醒：同一挂单对同一玩家只提醒一次，标记落盘避免重启重复 */
  remindWatches(now) {
    for (const l of this.activeListings()) {
      const remain = l.expireAt - now;
      if (remain <= 0 || remain > WATCH_REMIND_MS) continue;
      const watchers = this.watchersOf(l);
      if (!watchers.length) continue;
      l.flags = l.flags || {};
      l.flags.watchNotified = l.flags.watchNotified || {};
      let changed = false;
      for (const pid of watchers) {
        if (!pid || pid === l.sellerPid || l.flags.watchNotified[pid]) continue;
        l.flags.watchNotified[pid] = now;
        changed = true;
        const price = modeOf(l) === MODES.BID ? int((l.topBid && l.topBid.amount) || l.startPrice) : int(l.price);
        /* p94：关注的拍卖即将结束 —— 在线推送，离线邮件（同一挂单对同一玩家只提醒一次） */
        this.notifyOrMail(pid, {
          t: 'auctionWatchEnding', listingId: l.id, itemName: l.snapshot && l.snapshot.name,
          mode: modeOf(l), remainMs: remain, currentPrice: price
        }, {
          title: '关注的拍卖即将结束',
          body: '你关注的「' + ((l.snapshot && l.snapshot.name) || '装备') + '」将在 ' +
            Math.max(1, Math.round(remain / 60000)) + ' 分钟后结束，当前价 ' + price + ' 金币。',
          refId: l.id, tab: 'bid', id: l.id
        });
      }
      if (changed) store.auctionSave(l);
    }
  }
  retryWantedDelivery(order) {
    if (!order || !order.flags || !Array.isArray(order.flags.wantedDeliveryPending)) return;
    const left = [];
    for (const row of order.flags.wantedDeliveryPending) {
      if (!row || !row.snapshot) continue;
      const got = items.materialize(order.buyerPid, row.snapshot);
      if (got) continue;
      const mr = this.hall.mail.system(order.buyerPid, {
        title: '求购成交',
        body: '你求购的「' + order.itemName + '」已到货。',
        attach: { items: [Object.assign({ kind: 'equip' }, row.snapshot)] },
        refId: order.id
      });
      if (!mr.ok) left.push(row);
    }
    order.flags.wantedDeliveryPending = left;
    store.wantedSave(order);
    try { store.flush(); } catch (e) {}
  }
  retryDelivery(listing, now) {
    if (!listing || !listing.buyerPid || listing.delivery) return;
    const pid = listing.buyerPid;
    let delivered = items.materialize(pid, listing.snapshot);
    if (delivered) {
      listing.delivery = { channel: 'bag', clientUid: delivered.uid };
    } else {
      const mr = this.hall.mail.system(pid, {
        title: '交易所成交',
        body: '你购买的「' + (listing.snapshot && listing.snapshot.name || '装备') + '」已送达。',
        attach: { items: [Object.assign({ kind: 'equip' }, listing.snapshot)] },
        refId: listing.id
      });
      if (!mr.ok) {
        listing.flags = Object.assign({}, listing.flags, { nextDeliveryAt: now + RETURN_RETRY_MS });
        store.auctionSave(listing);
        return;
      }
      listing.delivery = { channel: 'mail', mailId: mr.mail.id };
    }
    listing.flags = Object.assign({}, listing.flags, { deliveryPending: false });
    store.auctionSave(listing);
    try { store.flush(); } catch (e) {}
  }

  /* ---------- 启动恢复 ---------- */
  recover() {
    const now = this.now();
    let recovered = 0;
    let expired = 0;
    /* 1. 先对账半成交：committing 的流水按钱包双边记录补齐或回滚 */
    try {
      for (const e of store.auctionJournalAll()) {
        if (!e || e.kind !== 'buy' || e.state !== 'committing') continue;
        const l = store.auctionOf(e.listingId);
        if (!l || l.status === 'sold' || l.status === 'returned') continue;
        const txB = store.walletTxFind(e.txBuyer);
        const txS = store.walletTxFind(e.txSeller);
        if (txB && !txS && l.sellerPid) {
          const cr = this.hall.wallet.credit(l.sellerPid, { gold: int(e.net) }, 'auction_sale', l.id);
          if (cr.ok) { this.finishRecovered(l, e, now); recovered++; }
          continue;
        }
        if (txB && txS) { this.finishRecovered(l, e, now); recovered++; continue; }
        /* 都没落盘：本次成交未发生，回到在售 */
        l.status = 'active';
        l.flags = Object.assign({}, l.flags, { recoveredRollback: true });
        store.auctionSave(l);
        this.journal({
          kind: 'buy', state: 'rollback', sellerPid: l.sellerPid || '', buyerPid: e.buyerPid || '',
          listingId: l.id, itemId: l.itemId, reason: 'wallet-tx-missing'
        });
      }
    } catch (e) { console.error('[auction] recover journal failed', e.message); }
    /* 1b. p81：竞价结算 / 求购托管对账 */
    try { this.recoverP1Journal(now); } catch (e) { console.error('[auction] recover p1 journal failed', e.message); }
    try { this.recoverWantedOrphans(now); } catch (e) { console.error('[auction] recover wanted orphans failed', e.message); }
    /* 2. 在售挂单：重新加锁；已过期按竞价 / 一口价分别结算 */
    for (const l of store.auctionsAll()) {
      if (!l || l.status !== 'active') continue;
      this.addLock(l.sellerPid, l.originUid, l.id);
      if (now >= l.expireAt) {
        if (modeOf(l) === MODES.BID && l.topBid) {
          const r = this.settleBidWinner(l, now);
          if (r.ok) recovered++;
        } else {
          const r = this.expireOne(l, now);
          if (r.ok) recovered++;
        }
        expired++;
      }
    }
    /* 3. 求购单：过期退款 */
    for (const o of store.wantedAll()) {
      if (o && o.status === 'active' && now >= o.expireAt) {
        const r = this.wantedExpire(o, now);
        if (r.ok) expired++;
      }
    }
    this.watchIndex = null;
    this.repCache.clear();
    if (recovered || expired) {
      const wantedActive = store.wantedAll().filter(function (o) { return o && o.status === 'active'; }).length;
      console.log('[auction] recover ok=' + recovered + ' expired=' + expired +
        ' active=' + this.activeListings().length + ' wanted=' + wantedActive);
    }
    try { store.flush(); } catch (e) {}
  }
  recoverP1Journal(now) {
    const entries = store.auctionJournalAll();
    const escrowed = new Map();
    const paidSids = new Set();
    for (const e of entries) {
      if (!e) continue;
      if (e.kind === 'wantedCreate' && e.state === 'escrowed') escrowed.set(e.wantedId, e);
      if (e.kind === 'wantedSupply' && (e.state === 'paid' || e.state === 'done')) paidSids.add(e.sid);
    }
    /* 求购已扣款但订单未落盘：退款 */
    for (const [id, e] of escrowed) {
      if (store.wantedOf(id)) continue;
      if (!store.walletTxFind(e.txEscrow)) continue;
      this.hall.wallet.credit(e.buyerPid, { gold: int(e.total) }, 'auction_refund', id);
      this.journal({
        kind: 'wantedCreate', state: 'refunded', buyerPid: e.buyerPid,
        wantedId: id, total: int(e.total), reason: 'order-missing'
      });
    }
    /* 求购供货：已付款则补齐交割，未付款则退回托管物品 */
    const seen = new Set();
    for (const e of entries) {
      if (!e || e.kind !== 'wantedSupply' || e.state !== 'committing' || seen.has(e.sid)) continue;
      seen.add(e.sid);
      const order = store.wantedOf(e.wantedId);
      if (!order) continue;
      if ((order.supplies || []).some(function (s) { return s && s.sid === e.sid; })) continue;
      const itemIds = Array.isArray(e.itemIds) ? e.itemIds : [];
      if (!paidSids.has(e.sid)) {
        for (const itemId of itemIds) {
          const it = store.escrowOf(itemId);
          if (it && it.status === 'escrow') items.markReturned(itemId, it.sellerPid);
        }
        this.journal({
          kind: 'wantedSupply', state: 'rollback', sid: e.sid,
          buyerPid: e.buyerPid, sellerPid: e.sellerPid, wantedId: e.wantedId,
          reason: 'seller-tx-missing'
        });
        continue;
      }
      const picks = [];
      for (const itemId of itemIds) {
        const it = store.escrowOf(itemId);
        if (it && it.status === 'escrow') picks.push(it);
      }
      const qty = Math.max(0, Math.min(int(e.qty), int(order.qty) - int(order.filled)));
      if (!qty) continue;
      const gross = qty * int(order.unitPrice);
      const tax = taxOf(gross);
      const net = Math.max(0, gross - tax);
      this.writeTax(order.id, tax, now);
      for (const it of picks) this.deliverWantedItem(order, it, now);
      order.filled = int(order.filled) + qty;
      order.escrowGold = Math.max(0, int(order.escrowGold) - gross);
      order.supplies = (order.supplies || []).concat([{
        sid: e.sid, sellerPid: e.sellerPid, sellerName: this.profileName(e.sellerPid),
        qty: qty, unitPrice: int(order.unitPrice), gross: gross, tax: tax, net: net,
        itemIds: itemIds, at: now, recovered: true
      }]).slice(-50);
      if (order.filled >= int(order.qty)) {
        order.status = 'done';
        order.closedAt = now;
        order.escrowGold = 0;
      }
      store.wantedSave(order);
      this.journal({
        kind: 'wantedSupply', state: 'recovered', sid: e.sid,
        buyerPid: order.buyerPid, sellerPid: e.sellerPid, wantedId: order.id, qty: qty
      });
    }
    /* 竞价到期结算：committing 但挂单未 sold，补交割 */
    for (const e of entries) {
      if (!e || e.kind !== 'bidSettle' || e.state !== 'committing') continue;
      const l = store.auctionOf(e.listingId);
      if (!l || l.status === 'sold') continue;
      if (!store.walletTxFind(e.txSeller)) {
        this.hall.wallet.credit(l.sellerPid, { gold: int(e.net) }, 'auction_sale', l.id);
      }
      this.finishBidRecovered(l, e, now);
    }
  }
  deliverWantedItem(order, item, now) {
    if (!item || !item.snapshot) return 'none';
    items.markSold(item.itemId, order.buyerPid);
    this.releaseLock(item.sellerPid, item.originUid, order.id);
    const got = items.materialize(order.buyerPid, item.snapshot);
    if (got) return 'bag';
    const mr = this.hall.mail.system(order.buyerPid, {
      title: '求购成交',
      body: '你求购的「' + order.itemName + '」已到货。',
      attach: { items: [Object.assign({ kind: 'equip' }, item.snapshot)] },
      refId: order.id
    });
    if (mr.ok) return 'mail';
    order.flags = Object.assign({}, order.flags, {
      wantedDeliveryPending: (order.flags && order.flags.wantedDeliveryPending || []).concat([{
        itemId: item.itemId, snapshot: item.snapshot
      }])
    });
    return 'pending';
  }
  recoverWantedOrphans(now) {
    const orders = new Map();
    for (const o of store.wantedAll()) if (o) orders.set(o.id, o);
    const used = new Set();
    for (const o of orders.values()) {
      for (const s of (o.supplies || [])) {
        for (const id of (s.itemIds || [])) used.add(id);
      }
    }
    for (const item of store.escrowAll()) {
      if (!item || item.status !== 'escrow') continue;
      const order = orders.get(String(item.listingId || ''));
      if (!order) continue;
      if (used.has(item.itemId)) {
        /* 已付款但未交割（崩溃点）：只补发，不重复付款 */
        this.deliverWantedItem(order, item, now);
        store.wantedSave(order);
        continue;
      }
      if (order.status === 'active' && int(order.escrowGold) >= int(order.unitPrice)) {
        const gross = int(order.unitPrice);
        const tax = taxOf(gross);
        const net = Math.max(0, gross - tax);
        this.hall.wallet.credit(item.sellerPid, { gold: net }, 'auction_sale', order.id);
        this.writeTax(order.id, tax, now);
        const channel = this.deliverWantedItem(order, item, now);
        order.filled = int(order.filled) + 1;
        order.escrowGold = Math.max(0, int(order.escrowGold) - gross);
        order.supplies = (order.supplies || []).concat([{
          sid: 'wor_' + item.itemId, sellerPid: item.sellerPid, sellerName: this.profileName(item.sellerPid),
          qty: 1, unitPrice: gross, gross: gross, tax: tax, net: net,
          itemIds: [item.itemId], at: now, recovered: true, channel: channel
        }]).slice(-50);
        if (order.filled >= int(order.qty)) {
          order.status = 'done';
          order.closedAt = now;
          order.escrowGold = 0;
        }
        store.wantedSave(order);
        this.journal({
          kind: 'wantedSupply', state: 'orphan-recovered', wantedId: order.id,
          buyerPid: order.buyerPid, sellerPid: item.sellerPid, itemId: item.itemId
        });
      } else {
        /* 订单已结束 / 托管资金不足：物品退回卖家邮箱 */
        const mr = this.hall.mail.system(item.sellerPid, {
          title: '求购供货退回',
          body: '求购单「' + order.itemName + '」已结束，装备随邮件退回。',
          attach: { items: [Object.assign({ kind: 'equip' }, item.snapshot)] },
          refId: order.id
        });
        if (mr.ok) items.markReturned(item.itemId, item.sellerPid);
        else {
          item.flags = Object.assign({}, item.flags, {
            returnPending: true, nextReturnAt: now + RETURN_RETRY_MS
          });
          store.escrowUpdate(item.itemId, { flags: item.flags });
        }
        this.journal({
          kind: 'wantedSupply', state: 'orphan-return', wantedId: order.id,
          buyerPid: order.buyerPid, sellerPid: item.sellerPid, itemId: item.itemId,
          reason: order.status
        });
      }
    }
  }
  finishBidRecovered(listing, entry, now) {
    if (!listing.delivery) {
      let delivered = items.materialize(entry.buyerPid, listing.snapshot);
      if (delivered) listing.delivery = { channel: 'bag', clientUid: delivered.uid };
      else {
        const mr = this.hall.mail.system(entry.buyerPid, {
          title: '竞拍成功',
          body: '你拍得的「' + (listing.snapshot && listing.snapshot.name || '装备') + '」已送达。',
          attach: { items: [Object.assign({ kind: 'equip' }, listing.snapshot)] },
          refId: listing.id
        });
        if (mr.ok) listing.delivery = { channel: 'mail', mailId: mr.mail.id };
        else listing.delivery = { channel: 'pending' };
      }
    }
    items.markSold(listing.itemId, entry.buyerPid);
    listing.status = 'sold';
    listing.soldAt = listing.soldAt || now;
    listing.buyerPid = listing.buyerPid || entry.buyerPid;
    listing.tax = int(entry.tax);
    listing.net = int(entry.net);
    listing.settlement = listing.settlement || {
      buyerPaid: int(entry.price), sellerNet: int(entry.net), tax: int(entry.tax),
      txSeller: entry.txSeller || '', at: now, by: 'recover-bid'
    };
    store.auctionSave(listing);
    this.releaseLock(listing.sellerPid, listing.originUid, listing.id);
    this.journal({
      kind: 'bidSettle', state: 'recovered', sellerPid: listing.sellerPid, buyerPid: entry.buyerPid,
      listingId: listing.id, itemId: listing.itemId, price: int(entry.price), net: int(entry.net), tax: int(entry.tax)
    });
  }
  finishRecovered(listing, entry, now) {
    if (!listing.delivery && listing.buyerPid) {
      let delivered = items.materialize(listing.buyerPid, listing.snapshot);
      if (delivered) listing.delivery = { channel: 'bag', clientUid: delivered.uid };
      else {
        const mr = this.hall.mail.system(listing.buyerPid, {
          title: '交易所成交',
          body: '你购买的「' + (listing.snapshot && listing.snapshot.name || '装备') + '」已送达。',
          attach: { items: [Object.assign({ kind: 'equip' }, listing.snapshot)] },
          refId: listing.id
        });
        if (mr.ok) listing.delivery = { channel: 'mail', mailId: mr.mail.id };
        else listing.flags = Object.assign({}, listing.flags, { deliveryPending: true, nextDeliveryAt: now + RETURN_RETRY_MS });
      }
    }
    items.markSold(listing.itemId, listing.buyerPid || entry.buyerPid);
    listing.status = 'sold';
    listing.soldAt = listing.soldAt || now;
    listing.settlement = listing.settlement || {
      buyerPaid: int(entry.price), sellerNet: int(entry.net), tax: int(entry.tax),
      txBuyer: entry.txBuyer || '', txSeller: entry.txSeller || '', at: now
    };
    store.auctionSave(listing);
    this.releaseLock(listing.sellerPid, listing.originUid, listing.id);
    this.journal({
      kind: 'buy', state: 'recovered', sellerPid: listing.sellerPid, buyerPid: listing.buyerPid || '',
      listingId: listing.id, itemId: listing.itemId, price: int(entry.price), net: int(entry.net), tax: int(entry.tax)
    });
  }

  /* ---------- 锁 / 背包归属 ---------- */
  addLock(pid, uid, listingId) {
    const s = this.hall.social;
    if (!s || !pid || uid == null) return;
    s.locks.set(s.lockKey(pid, uid), 'auction:' + listingId);
  }
  releaseLock(pid, uid, listingId) {
    const s = this.hall.social;
    if (!s || !pid || uid == null) return;
    const key = s.lockKey(pid, uid);
    if (s.locks.get(key) === 'auction:' + listingId) s.locks.delete(key);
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
    const all = store.auctionsAll();
    let active = 0, sold24h = 0, tax24h = 0, escrow = 0, returnPending = 0;
    let bidActive = 0, bidTop = 0, wantedActive = 0, wantedGold = 0;
    for (const l of all) {
      if (!l) continue;
      if (l.status === 'active') {
        active++;
        if (modeOf(l) === MODES.BID) {
          bidActive++;
          if (l.topBid) bidTop++;
        }
      }
      if (l.status === 'sold' && now - (l.soldAt || 0) <= 86400000) {
        sold24h++;
        tax24h += int(l.settlement && l.settlement.tax);
      }
      if (l.flags && l.flags.returnPending) returnPending++;
    }
    for (const o of store.wantedAll()) {
      if (o && o.status === 'active') {
        wantedActive++;
        wantedGold += int(o.escrowGold);
      }
    }
    for (const it of store.escrowAll()) if (it && it.status === 'escrow') escrow++;
    return {
      active: active, sold24h: sold24h, escrow: escrow, tax24h: tax24h,
      returnPending: returnPending, bidActive: bidActive, bidTop: bidTop,
      wantedActive: wantedActive, wantedGold: wantedGold,
      journal: store.stats().auctionJournal
    };
  }
}

module.exports = {
  Auction, MAX_ACTIVE, EXPIRE_MS, TAX_RATE, MIN_PRICE, MAX_PRICE,
  RARITY_CAP, LEVEL_MIN, PER_PAGE, priceCap, feeOf, taxOf, ERR_MSG,
  MODES, DURATIONS, MAX_WANTED_ACTIVE, WANTED_QTY_MAX, WATCH_REMIND_MS,
  MATCH_EXACT, MATCH_RELAX, HISTORY_MAX, HISTORY_PER_PAGE, slotGroupOf, matchLevel
};
