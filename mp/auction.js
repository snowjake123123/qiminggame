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
const CONFIG_LEVEL_MIN = (function () {
  const v = Math.round(Number(process.env.QM_AUCTION_MIN_LEVEL));
  return Number.isFinite(v) ? Math.max(1, Math.min(99, v)) : DEFAULT_LEVEL_MIN;
})();
const LEVEL_MIN = CONFIG_LEVEL_MIN;
const REQ_KEEP_MS = 10 * 60 * 1000;
const RETURN_RETRY_MS = 60000;
const PER_PAGE = 15;
const SINK_PID = '__auction_sink__';

const ERR_MSG = {
  E_NO_WALLET: '请先完成资产迁移',
  E_LEVEL: '15 级开放交易所',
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
  E_BAD_REQ: '请求参数有误'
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
  me(pid) {
    const now = this.now();
    const p = store.profile(pid);
    this.dayReset(p, now);
    const w = this.hall.wallet.state(pid);
    return {
      active: this.activeCountOf(pid),
      max: MAX_ACTIVE,
      dayCount: Math.max(0, int(p.auctionDayCount)),
      dayMax: SELL_PER_DAY,
      cancelCount: Math.max(0, int(p.auctionCancelDayCount)),
      cancelMax: CANCEL_PER_DAY,
      wallet: { gold: w.gold, diamond: w.diamond, imported: w.imported },
      level: Math.max(1, int(p.level) || 1),
      minLevel: this.levelMin,
      serverTs: now
    };
  }

  /* ---------- 列表 ---------- */
  listingView(l, pid) {
    const now = this.now();
    const mine = l.sellerPid === pid;
    let reason = '';
    let canBuy = false;
    if (l.status !== 'active') reason = l.status === 'sold' ? '已售' : (l.status === 'expired' ? '已过期' : '已下架');
    else if (now >= l.expireAt) reason = '已过期';
    else if (mine) reason = '自己的寄卖';
    else { canBuy = true; }
    return {
      id: l.id, sellerName: l.sellerName, price: l.price, fee: l.fee, tax: l.tax, net: l.net,
      status: l.status, createdAt: l.createdAt, expireAt: l.expireAt,
      remainMs: Math.max(0, l.expireAt - now),
      item: items.viewOf(l.snapshot),
      mine: mine, canBuy: canBuy, reason: reason
    };
  }
  list(session, msg) {
    const pid = session && session.pid;
    if (!pid) return this.err(session, '', 'E_BAD_REQ');
    msg = msg || {};
    const now = this.now();
    /* 懒过期：列表请求先结算已过期挂单，避免页面上出现“可买但已过期” */
    for (const l of this.activeListings()) {
      if (now >= l.expireAt) this.expireOne(l, now);
    }
    const tab = msg.tab === 'mine' ? 'mine' : 'all';
    const slot = String(msg.slot || '');
    const rarity = Array.isArray(msg.rarity) ? msg.rarity.map(int)
      : (msg.rarity != null && msg.rarity !== '' ? [int(msg.rarity)] : []);
    const sort = msg.sort === 'price' || msg.sort === 'power' ? msg.sort : 'time';
    const order = msg.order === 'asc' ? 'asc' : 'desc';
    let rows = store.auctionsAll().filter(function (l) { return !!l; });
    if (tab === 'mine') rows = rows.filter(function (l) { return l.sellerPid === pid; });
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
    const dir = order === 'asc' ? 1 : -1;
    rows.sort(function (a, b) {
      if (sort === 'price') return (a.price - b.price) * dir;
      if (sort === 'power') return ((a.snapshot && a.snapshot.power || 0) - (b.snapshot && b.snapshot.power || 0)) * dir;
      return ((a.createdAt || 0) - (b.createdAt || 0)) * -dir;
    });
    const total = rows.length;
    const pages = Math.max(1, Math.ceil(total / PER_PAGE));
    const page = clamp(int(msg.page) || 1, 1, pages);
    const slice = rows.slice((page - 1) * PER_PAGE, page * PER_PAGE);
    const self = this;
    this.send(session, {
      t: 'auctionState', reqId: String(msg.reqId || ''), tab: tab,
      rows: slice.map(function (l) { return self.listingView(l, pid); }),
      total: total, page: page, pages: pages,
      me: this.me(pid), serverTs: now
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
    const price = Math.round(Number(msg.price));
    if (!Number.isFinite(price) || price < MIN_PRICE) return this.err(session, reqId, 'E_PRICE_RANGE');
    const cap = priceCap(snapshot.rarity, snapshot.enh);
    if (price > cap) return this.err(session, reqId, 'E_PRICE_RANGE', { min: MIN_PRICE, max: cap });
    if (this.activeCountOf(pid) >= MAX_ACTIVE) return this.err(session, reqId, 'E_LISTING_LIMIT');
    const p = leveling.ensureProfile(pid);
    this.dayReset(p, now);
    if (int(p.auctionDayCount) >= SELL_PER_DAY) return this.err(session, reqId, 'E_RATE');
    if (!this.rateOk(this.sellTimes, pid, SELL_PER_MIN, now)) return this.err(session, reqId, 'E_RATE');
    const fee = feeOf(price);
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
    const tax = taxOf(price);
    const listing = {
      id: listingId,
      sellerPid: pid,
      sellerName: cleanName(session.name) || this.profileName(pid),
      itemId: reg.item.itemId,
      originUid: uid,
      snapshot: snapshot,
      price: price,
      fee: fee,
      taxRate: TAX_RATE,
      tax: tax,
      net: price - tax,
      status: 'active',
      createdAt: now,
      expireAt: now + EXPIRE_MS,
      version: 1,
      flags: price < Math.round(cap * 0.05) ? { suspect: true, reason: 'low-price' } : {}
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
    this.journal({
      kind: 'sell', state: 'active', pid: pid, sellerPid: pid, listingId: listingId,
      itemId: reg.item.itemId, originUid: uid, price: price, fee: fee, tax: tax, net: listing.net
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
      this.expireOne(listing, now);
      return this.err(session, reqId, 'E_SOLD');
    }
    if (listing.status !== 'active') return this.err(session, reqId, 'E_SOLD');
    if (listing.sellerPid === pid) return this.err(session, reqId, 'E_SELF_BUY');
    if (!this.rateOk(this.buyTimes, pid, BUY_PER_MIN, now)) return this.err(session, reqId, 'E_RATE');
    const price = int(listing.price);
    const state = this.hall.wallet.state(pid);
    if (state.gold < price) return this.err(session, reqId, 'E_BALANCE', { price: price, gold: state.gold });
    const bagOk = inventory.hasRoom(pid);
    const mailOk = this.mailRoom(pid);
    if (!bagOk && !mailOk) return this.err(session, reqId, 'E_BAG_FULL');
    /* 单进程临界区：只改内存状态，落盘只写 sold，避免重启后出现“已锁未售” */
    listing.status = 'locked';
    const deb = this.hall.wallet.debit(pid, { gold: price }, 'auction_buy', listing.id);
    if (!deb.ok) {
      listing.status = 'active';
      return this.err(session, reqId, 'E_BALANCE');
    }
    const net = Math.max(0, price - int(listing.tax));
    const credit = this.hall.wallet.credit(listing.sellerPid, { gold: net }, 'auction_sale', listing.id);
    if (!credit.ok) {
      this.hall.wallet.credit(pid, { gold: price }, 'auction_refund', listing.id);
      listing.status = 'active';
      return this.err(session, reqId, 'E_SOLD');
    }
    /* 成交税入回收账：写一条系统流水，三方流水相加为 0（只做审计，不创建玩家档案） */
    const tax = Math.max(0, int(listing.tax));
    if (tax > 0) {
      try {
        store.addWalletTx({
          id: 'wtax' + now.toString(36) + '-' + listing.id,
          pid: SINK_PID, type: 'auction_tax', gold: tax, diamond: 0,
          balanceGold: 0, balanceDiamond: 0, refId: listing.id, at: now
        });
      } catch (e) {}
    }
    /* 先写 committing，再交割；崩溃后由 recover() 按双边流水补齐或回滚 */
    this.journal({
      kind: 'buy', state: 'committing', sellerPid: listing.sellerPid, buyerPid: pid,
      listingId: listing.id, itemId: listing.itemId,
      price: price, net: net, tax: tax,
      txBuyer: deb.tx && deb.tx.id, txSeller: credit.tx && credit.tx.id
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
      this.hall.wallet.credit(pid, { gold: price }, 'auction_refund', listing.id);
      this.hall.wallet.debit(listing.sellerPid, { gold: net }, 'auction_refund', listing.id);
      listing.status = 'active';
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
    listing.delivery = { channel: channel, clientUid: delivered ? delivered.uid : undefined, mailId: mailId || undefined };
    listing.settlement = {
      buyerPaid: price, sellerNet: net, tax: tax,
      txBuyer: deb.tx && deb.tx.id, txSeller: credit.tx && credit.tx.id, at: now
    };
    store.auctionSave(listing);
    this.releaseLock(listing.sellerPid, listing.originUid, listing.id);
    this.touchProfile(pid, {
      auctionBuyDay: dayKey(now), auctionBuyCount: int(store.profile(pid).auctionBuyCount) + 1
    });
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
      listingId: listing.id, itemId: listing.itemId,
      price: price, net: net, tax: tax, channel: channel
    });
    try { store.flush(); } catch (e) {}
    this.push(listing.sellerPid, {
      t: 'auctionSold', listingId: listing.id, price: price, net: net, tax: tax
    });
    const outItem = delivered ? Object.assign({ uid: delivered.uid }, items.viewOf(listing.snapshot)) : null;
    this.send(session, {
      t: 'auctionBuyAck', reqId: reqId, ok: true, listingId: listing.id,
      item: outItem, channel: channel, mailId: mailId || '',
      wallet: this.hall.wallet.state(pid)
    });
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
    listing.status = 'cancelled';
    listing.cancelledAt = now;
    store.auctionSave(listing);
    const ret = this.returnItem(listing, 'cancel');
    this.touchProfile(pid, {
      auctionCancelDay: p.auctionCancelDay,
      auctionCancelDayCount: int(p.auctionCancelDayCount) + 1
    });
    this.journal({
      kind: 'cancel', state: ret.ok ? 'returned' : 'return_pending',
      sellerPid: pid, listingId: listing.id, itemId: listing.itemId,
      price: listing.price, fee: listing.fee, tax: listing.tax
    });
    try { store.flush(); } catch (e) {}
    this.send(session, {
      t: 'auctionCancelAck', reqId: reqId, ok: true, listingId: listing.id,
      mailId: ret.mailId || '', pending: !ret.ok,
      msg: ret.ok ? '已下架，物品已通过邮件退回' : '已下架；邮箱已满，物品暂存交易所，清出邮箱后自动退回'
    });
  }

  /* ---------- 退回 / 到期 ---------- */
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
        if (l.status === 'active' && now >= l.expireAt) this.expireOne(l, now);
        else if ((l.status === 'expired' || l.status === 'cancelled') &&
          l.flags && l.flags.returnPending && (!l.flags.nextReturnAt || now >= l.flags.nextReturnAt)) {
          this.returnItem(l, l.flags.returnReason || 'expire');
        } else if (l.status === 'sold' && l.flags && l.flags.deliveryPending && now >= (l.flags.nextDeliveryAt || 0)) {
          this.retryDelivery(l, now);
        }
      }
    } catch (e) { console.error('[auction] tick failed', e.message); }
    this.cleanReqs();
    if (now - this.lastPrune > 3600000) {
      this.lastPrune = now;
      try { store.auctionPrune(now); store.escrowPrune(now); } catch (e) {}
    }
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
    /* 2. 在售挂单：重新加锁；已过期立即退回 */
    for (const l of store.auctionsAll()) {
      if (!l || l.status !== 'active') continue;
      this.addLock(l.sellerPid, l.originUid, l.id);
      if (now >= l.expireAt) {
        const r = this.expireOne(l, now);
        expired++;
        if (r.ok) recovered++;
      }
    }
    if (recovered || expired) {
      console.log('[auction] recover ok=' + recovered + ' expired=' + expired + ' active=' + this.activeListings().length);
    }
    try { store.flush(); } catch (e) {}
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
    for (const l of all) {
      if (!l) continue;
      if (l.status === 'active') active++;
      if (l.status === 'sold' && now - (l.soldAt || 0) <= 86400000) {
        sold24h++;
        tax24h += int(l.settlement && l.settlement.tax);
      }
      if (l.flags && l.flags.returnPending) returnPending++;
    }
    for (const it of store.escrowAll()) if (it && it.status === 'escrow') escrow++;
    return {
      active: active, sold24h: sold24h, escrow: escrow, tax24h: tax24h,
      returnPending: returnPending, journal: store.stats().auctionJournal
    };
  }
}

module.exports = {
  Auction, MAX_ACTIVE, EXPIRE_MS, TAX_RATE, MIN_PRICE, MAX_PRICE,
  RARITY_CAP, LEVEL_MIN, PER_PAGE, priceCap, feeOf, taxOf, ERR_MSG
};
