/* p81：拍卖行 P1 本地单测（node mp/test/auction-p1.test.js）
   覆盖：加价校验 / 被超越退款 / 一口价结束竞价 / 到期成交与流拍 /
        求购托管与供货 / 撤销退款 / 信誉计算与低信誉限制 / 关注与提醒 /
        重启恢复 / 并发重复出价与重复供货幂等 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-auction-p1-'));
process.env.QM_DATA_DIR = tmp;
process.env.QM_GAME_DATA = path.join(__dirname, '..', '..', 'game', 'data');

const store = require('../store');
store.load();
const inventory = require('../inventory');
const items = require('../items');
const { Auction } = require('../auction');
const { Wallet } = require('../wallet');
const { Mail } = require('../mail');
const { Keys } = require('../keys');
const { Social } = require('../social');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + a + ' != ' + b); }
function ok(v, label) { n++; assert.ok(v, label); }

function makeHall() {
  const hall = {
    players: new Map(), wallet: new Wallet(), keys: new Keys(), social: null, mail: null, items: items
  };
  hall.mail = new Mail(hall);
  hall.social = new Social(hall);
  hall.social.attachSessions(function () { return []; });
  return hall;
}
let hall = makeHall();
let auction = new Auction(hall, { notify: function () {} });
auction.recover();

const pushes = [];
auction.notifier = function (pid, p) { pushes.push({ pid: pid, p: p }); };

function profile(pid, gold, level) {
  store.updateProfile(pid, {
    name: pid, level: level || 20, walletImportedAt: Date.now(), walletVersion: 1, gold: gold || 0
  });
}
function sess(pid) {
  const out = [];
  return { pid: pid, name: pid, conn: { send: function (o) { out.push(o); } }, out: out };
}
function find(s, type) { return s.out.filter(function (o) { return o.t === type; }).pop() || null; }
function gold(pid) { return hall.wallet.state(pid).gold; }
function makeItem(pid, tplId, enh) {
  const created = inventory.createShopItem(pid, tplId == null ? 0 : tplId);
  ok(created, '创建装备');
  const tpl = items.tplOf(created.tplId);
  const stats = {
    hp: tpl.hp.min, atkMin: tpl.atk.min, atkMax: tpl.atk.max,
    defMin: tpl.def.min, defMax: tpl.def.max,
    spd: tpl.spd.min, crit: tpl.crit.min, luk: tpl.luk.min
  };
  inventory.merge(pid, [{
    uid: created.uid, tplId: created.tplId, enh: enh || 0,
    stats: stats, affixes: [], slot: ''
  }], []);
  return inventory.snapshot(pid).items.find(function (x) { return String(x.uid) === String(created.uid); });
}
function sellFixed(s, uid, price, req) {
  const before = s.out.length;
  auction.sell(s, { reqId: req || ('f-' + Date.now() + '-' + Math.random()), uid: uid, mode: 'fixed', price: price });
  return s.out[before] || null;
}
function sellBid(s, uid, start, step, buyout, hours, req) {
  const before = s.out.length;
  auction.sell(s, {
    reqId: req || ('b-' + Date.now() + '-' + Math.random()), uid: uid,
    mode: 'bid', startPrice: start, step: step, buyout: buyout || 0, hours: hours || 6
  });
  return s.out[before] || null;
}
function bid(s, id, amount, req) {
  const before = s.out.length;
  auction.bid(s, { reqId: req || ('bid-' + Date.now() + '-' + Math.random()), listingId: id, amount: amount });
  return s.out[before] || null;
}
function wanted(s, tplId, qty, unitPrice, hours, req) {
  const before = s.out.length;
  auction.wantedCreate(s, {
    reqId: req || ('w-' + Date.now() + '-' + Math.random()),
    tplId: tplId, qty: qty, unitPrice: unitPrice, hours: hours || 6
  });
  return s.out[before] || null;
}
function supply(s, id, uids, req) {
  const before = s.out.length;
  auction.wantedSupply(s, {
    reqId: req || ('s-' + Date.now() + '-' + Math.random()), wantedId: id, uids: uids
  });
  return s.out[before] || null;
}

/* ---------- 1. 竞价：起拍 / 加价 / 自买 / 同价 / 被超越退款 ---------- */
profile('sellerA', 10000);
profile('bidderA', 10000);
profile('bidderB', 10000);
profile('buyerC', 10000);
const itemA = makeItem('sellerA', 36, 0);
const sA = sess('sellerA');
const ackA = sellBid(sA, String(itemA.uid), 500, 50, 1000, 6, 'sell-bid-A');
eq(ackA.t, 'auctionSellAck', '竞价上架回执');
eq(ackA.ok, true, '竞价上架成功');
const LA = store.auctionOf(ackA.listingId);
eq(LA.mode, 'bid', '挂单模式 bid');
eq(LA.startPrice, 500, '起拍价');
eq(LA.step, 50, '加价幅度');
eq(LA.buyoutPrice, 1000, '一口价');
eq(LA.expireAt - LA.createdAt, 6 * 3600000, '时长 6 小时');
eq(gold('sellerA'), 9990, '上架费按起拍价 1%（最低 10）');

const sAA = sess('sellerA');
const selfBid = bid(sAA, LA.id, 500, 'self-bid');
eq(selfBid.code, 'E_SELF_BUY', '卖家不能出价');

const sA1 = sess('bidderA');
const lowBid = bid(sA1, LA.id, 499, 'low');
eq(lowBid.code, 'E_BID_LOW', '低于起拍价拒绝');
eq(lowBid.min, 500, '返回最低出价');
const b1 = bid(sA1, LA.id, 500, 'bid-1');
eq(b1.t, 'auctionBidAck', '首次出价成功');
eq(b1.ok, true, '首次出价 ok');
eq(gold('bidderA'), 9500, '出价资金托管扣款');
eq(store.auctionOf(LA.id).currentPrice, 500, '当前价 500');
eq(store.auctionOf(LA.id).bidCount, 1, '出价次数 1');

const topAgain = bid(sA1, LA.id, 600, 'bid-top-again');
eq(topAgain.code, 'E_BID_TOP', '最高出价者不能连续加价');

const sB1 = sess('bidderB');
const lowStep = bid(sB1, LA.id, 520, 'bid-low-step');
eq(lowStep.code, 'E_BID_LOW', '未达到当前价 + 幅度拒绝');
const b2 = bid(sB1, LA.id, 550, 'bid-2');
eq(b2.t, 'auctionBidAck', '第二位出价成功');
eq(b2.refunded, 500, '前一位出价退回 500');
eq(gold('bidderA'), 10000, '前一位出价者全额退回');
eq(gold('bidderB'), 9450, '新最高价者扣 550');
const outbid = pushes.filter(function (x) { return x.pid === 'bidderA' && x.p.t === 'auctionOutbid'; });
eq(outbid.length, 1, '被超越推送一次');
const mailOut = hall.mail.list('bidderA').find(function (m) { return m.title === '拍卖出价退回'; });
ok(mailOut && mailOut.body.indexOf('500') >= 0, '被超越写邮件通知');

/* ---------- 2. 一口价直接成交并结束竞价，前一位出价退款 ---------- */
const sC = sess('buyerC');
auction.buy(sC, { reqId: 'buyout-C', listingId: LA.id });
const buyC = find(sC, 'auctionBuyAck');
eq(buyC.ok, true, '一口价成交成功');
eq(buyC.mode, 'bid', '回执模式 bid');
eq(buyC.channel, 'bag', '一口价走背包');
ok(buyC.item && Number(buyC.item.uid) >= 900000000, '一口价新 uid 交割');
eq(gold('bidderB'), 10000, '一口价后前一位出价 550 全额退回');
eq(gold('buyerC'), 9000, '一口价买家扣 1000');
eq(gold('sellerA'), 9990 + 950, '卖家到账 950（扣 5% 税）');
eq(store.auctionOf(LA.id).status, 'sold', '一口价后挂单 sold');
eq(store.auctionOf(LA.id).settlement.by === undefined, true, '正常成交标记');
eq(store.walletTotals().auction_tax.gold, 50, '成交税 50 入回收账');
/* 同一 reqId 重放 */
const sC2 = sess('buyerC');
auction.buy(sC2, { reqId: 'buyout-C', listingId: LA.id });
eq(find(sC2, 'auctionErr').code, 'E_REQ_DUP', '一口价重复 reqId 幂等');
eq(gold('buyerC'), 9000, '重复请求不重复扣款');

/* ---------- 3. 到期：最高价成交 / 无人出价流拍 ---------- */
profile('sellerD', 10000);
profile('bidderD', 10000);
const itemD = makeItem('sellerD', 0, 0);
const sD = sess('sellerD');
const ackD = sellBid(sD, String(itemD.uid), 300, 10, 0, 1, 'sell-bid-D');
const sDD = sess('bidderD');
bid(sDD, ackD.listingId, 300, 'bid-D');
eq(gold('bidderD'), 9700, '到期前出价已托管');
const LD = store.auctionOf(ackD.listingId);
LD.expireAt = Date.now() - 1;
store.auctionSave(LD);
auction.tick(Date.now());
eq(store.auctionOf(LD.id).status, 'sold', '到期最高价成交');
eq(store.auctionOf(LD.id).buyerPid, 'bidderD', '买家为最高出价者');
eq(gold('bidderD'), 9700, '到期结算不再扣买家');
eq(gold('sellerD'), 9990 + 285, '卖家实收 285');
ok(inventory.snapshot('bidderD').items.some(function (x) { return x.tplId === itemD.tplId; }), '到期成交物品已交割');
const won = pushes.filter(function (x) { return x.pid === 'bidderD' && x.p.t === 'auctionWon'; });
eq(won.length, 1, '到期成交推送赢家');

profile('sellerE', 10000);
const itemE = makeItem('sellerE', 0, 0);
const sE = sess('sellerE');
const ackE = sellBid(sE, String(itemE.uid), 300, 10, 0, 1, 'sell-bid-E');
const LE = store.auctionOf(ackE.listingId);
LE.expireAt = Date.now() - 1;
store.auctionSave(LE);
auction.tick(Date.now());
eq(store.auctionOf(LE.id).status, 'returned', '无人出价到期退回');
ok(items.escrowOf(store.auctionOf(LE.id).itemId).status === 'returned', '托管物品标记退回');
ok(hall.mail.list('sellerE').some(function (m) { return m.refId === LE.id; }), '流拍邮件退回卖家');

/* ---------- 4. 求购：资金托管 / 部分供货 / 完成 / 税 ---------- */
profile('wantBuyer', 10000);
profile('wantSeller', 10000);
const sWB = sess('wantBuyer');
const wAck = wanted(sWB, 0, 2, 400, 6, 'wanted-A');
eq(wAck.t, 'auctionWantedAck', '求购发布回执');
eq(wAck.ok, true, '求购发布成功');
eq(gold('wantBuyer'), 9200, '求购全款预托管 800');
const OW = store.wantedOf(wAck.order.id);
eq(OW.status, 'active', '求购 active');
eq(OW.escrowGold, 800, '托管余额 800');

const itemS1 = makeItem('wantSeller', 0, 0);
const sWS = sess('wantSeller');
const sup1 = supply(sWS, OW.id, [String(itemS1.uid)], 'sup-1');
eq(sup1.t, 'auctionSupplyAck', '供货回执');
eq(sup1.ok, true, '部分供货成功');
eq(sup1.gross, 400, '供货成交额 400');
eq(sup1.tax, 20, '供货税 20');
eq(sup1.net, 380, '卖家实收 380');
eq(gold('wantSeller'), 10380, '卖家到账 380');
eq(store.wantedOf(OW.id).filled, 1, '求购已成交 1 件');
eq(store.wantedOf(OW.id).escrowGold, 400, '剩余托管 400');
ok(inventory.snapshot('wantBuyer').items.some(function (x) { return x.tplId === 0; }), '买家收到 1 件');

/* 模板不符 / 超量 / 重复 reqId */
const badItem = makeItem('wantSeller', 1, 0);
const sWS2 = sess('wantSeller');
const mismatch = supply(sWS2, OW.id, [String(badItem.uid)], 'sup-bad');
eq(mismatch.code, 'E_ITEM_MISMATCH', '模板不符拒绝供货');
const itemS2 = makeItem('wantSeller', 0, 0);
const itemS3 = makeItem('wantSeller', 0, 0);
const sWS3 = sess('wantSeller');
const over = supply(sWS3, OW.id, [String(itemS2.uid), String(itemS3.uid)], 'sup-over');
eq(over.code, 'E_WANTED_REMAIN', '超过剩余数量拒绝');
const itemS4 = makeItem('wantSeller', 0, 0);
const sup2 = supply(sWS3, OW.id, [String(itemS4.uid)], 'sup-2');
eq(sup2.ok, true, '最后一件供货成功');
eq(store.wantedOf(OW.id).status, 'done', '求购完成');
eq(store.wantedOf(OW.id).escrowGold, 0, '完成后托管清零');
eq(gold('wantBuyer'), 9200, '求购完成不再额外扣款');
eq(store.walletTotals().auction_tax.gold, 65 + 40, '求购累计税 40（含此前竞价税 65）');
/* 重复供货 reqId：只成交一次 */
const sWS4 = sess('wantSeller');
const dupSup = supply(sWS4, OW.id, [String(itemS2.uid)], 'sup-2');
eq(dupSup.code, 'E_REQ_DUP', '重复供货 reqId 幂等');
eq(store.wantedOf(OW.id).filled, 2, '重复供货不增加进度');
/* 同一件已供货装备再次上报不能复活 */
inventory.merge('wantSeller', [{
  uid: itemS4.uid, tplId: 0, enh: 0, stats: itemS4.stats, affixes: [], slot: ''
}], []);
ok(!inventory.snapshot('wantSeller').items.some(function (x) { return String(x.uid) === String(itemS4.uid); }), '已交割 uid 不回流');

/* ---------- 5. 求购撤销退款 ---------- */
profile('cancelBuyer', 10000);
profile('cancelSeller', 10000);
const sCB = sess('cancelBuyer');
const cw = wanted(sCB, 0, 3, 300, 6, 'wanted-cancel');
eq(cw.ok, true, '撤销用例求购发布');
eq(gold('cancelBuyer'), 9100, '撤销用例托管 900');
const itemCS = makeItem('cancelSeller', 0, 0);
const sCS = sess('cancelSeller');
supply(sCS, cw.order.id, [String(itemCS.uid)], 'sup-cancel');
eq(gold('cancelBuyer'), 9100, '部分成交不退回买家（已消费）');
eq(store.wantedOf(cw.order.id).escrowGold, 600, '剩余托管 600');
const sCB2 = sess('cancelBuyer');
auction.wantedCancel(sCB2, { reqId: 'wc-1', wantedId: cw.order.id });
const cwAck = find(sCB2, 'auctionWantedCancelAck');
eq(cwAck.ok, true, '求购撤销成功');
eq(cwAck.refund, 600, '撤销退回剩余 600');
eq(gold('cancelBuyer'), 9700, '买家余额 9700');
eq(store.wantedOf(cw.order.id).status, 'cancelled', '求购状态 cancelled');
/* 重复撤销 */
const sCB3 = sess('cancelBuyer');
auction.wantedCancel(sCB3, { reqId: 'wc-2', wantedId: cw.order.id });
eq(find(sCB3, 'auctionErr').code, 'E_AUCTION_ENDED', '已撤销求购不可重复撤销');

/* ---------- 6. 撤销带出价的拍卖：退款 + 物品邮件退回 ---------- */
profile('cancelAuctionSeller', 10000);
profile('cancelAuctionBidder', 10000);
const itemCA = makeItem('cancelAuctionSeller', 0, 0);
const sCA = sess('cancelAuctionSeller');
const ackCA = sellBid(sCA, String(itemCA.uid), 500, 50, 0, 6, 'sell-cancel-auction');
const sCAB = sess('cancelAuctionBidder');
bid(sCAB, ackCA.listingId, 500, 'bid-cancel-auction');
eq(gold('cancelAuctionBidder'), 9500, '撤销前出价托管 500');
const sCA2 = sess('cancelAuctionSeller');
auction.cancel(sCA2, { reqId: 'cancel-auction-1', listingId: ackCA.listingId });
const caAck = find(sCA2, 'auctionCancelAck');
eq(caAck.ok, true, '带出价拍卖撤销成功');
eq(caAck.refunded, 500, '撤销退回最高出价 500');
eq(gold('cancelAuctionBidder'), 10000, '出价者全额退款');
ok(hall.mail.list('cancelAuctionSeller').some(function (m) { return m.refId === ackCA.listingId; }), '撤销后物品邮件退回');

/* ---------- 7. 信誉计算与低信誉限制 ---------- */
const repBuyer = auction.reputation('wantBuyer');
eq(repBuyer.deals, 1, '求购完成计 1 次成交');
ok(repBuyer.score > 100, '成交提升信誉');
const repCancel = auction.reputation('cancelBuyer');
eq(repCancel.cancels, 1, '求购撤销计 1 次撤销');
ok(repCancel.score < 100, '撤销降低信誉');
const repSeller = auction.reputation('sellerA');
eq(repSeller.deals, 1, '卖家成交计 1 次');
const meWant = auction.me('wantBuyer');
ok(meWant.rep && meWant.rep.score > 0, 'me 返回信誉');
/* 构造低信誉：连续上架并撤销 7 次（每次 -6，100 - 42 = 58 进入低信誉档） */
profile('lowRep', 100000);
const sLR = sess('lowRep');
for (let i = 0; i < 7; i++) {
  const it = makeItem('lowRep', 0, 0);
  const a = sellFixed(sLR, String(it.uid), 100, 'lr-sell-' + i);
  auction.cancel(sLR, { reqId: 'lr-cancel-' + i, listingId: a.listingId });
  auction.dayReset(store.profile('lowRep'), Date.now());
  store.updateProfile('lowRep', { auctionCancelDayCount: 0, auctionDayCount: 0 });
  auction.sellTimes.clear();
}
const repLow = auction.reputation('lowRep');
ok(repLow.cancels >= 7, '低信誉撤销次数累计');
ok(repLow.score < 60, '低信誉分数低于 60');
eq(repLow.limits.maxActive, 2, '低信誉在售上限 2');
eq(repLow.limits.sellDay, 5, '低信誉每日上架 5');
eq(auction.me('lowRep').max, 2, 'me 返回低信誉上限');

/* ---------- 8. 关注 / 搜索 / 排序 / 过滤 ---------- */
profile('watchSeller', 10000);
profile('watchUser', 10000);
const itemW = makeItem('watchSeller', 0, 0);
const sWSell = sess('watchSeller');
const ackW = sellBid(sWSell, String(itemW.uid), 300, 20, 450, 6, 'sell-watch');
const sWU = sess('watchUser');
auction.watch(sWU, { reqId: 'watch-1', target: 'listing', id: ackW.listingId, on: true });
eq(find(sWU, 'auctionWatchAck').ok, true, '关注拍卖成功');
auction.watch(sWU, { reqId: 'watch-2', target: 'tpl', id: 0, on: true });
eq(auction.watchCounts('watchUser').tpls, 1, '关注模板计数');
const sWList = sess('watchUser');
auction.list(sWList, { reqId: 'list-watch', tab: 'watch', page: 1 });
const wState = find(sWList, 'auctionState');
ok(wState.rows.some(function (r) { return r.id === ackW.listingId; }), '关注页签包含已关注拍卖');
eq(wState.rows.find(function (r) { return r.id === ackW.listingId; }).watched, true, '列表回传 watched');
/* 到期前提醒：5 分钟后到期，只提醒一次 */
const LW = store.auctionOf(ackW.listingId);
LW.expireAt = Date.now() + 5 * 60000;
store.auctionSave(LW);
pushes.length = 0;
auction.remindWatches(Date.now());
eq(pushes.filter(function (x) { return x.p.t === 'auctionWatchEnding'; }).length, 1, '到期前提醒一次');
pushes.length = 0;
auction.remindWatches(Date.now());
eq(pushes.filter(function (x) { return x.p.t === 'auctionWatchEnding'; }).length, 0, '同一挂单不重复提醒');
/* 搜索 / 类型 / 排序 */
profile('filterSeller', 10000);
const f1 = makeItem('filterSeller', 0, 0);
const fs1 = sess('filterSeller');
sellFixed(fs1, String(f1.uid), 400, 'filter-fixed');
const f2 = makeItem('filterSeller', 0, 0);
const fs2 = sess('filterSeller');
sellBid(fs2, String(f2.uid), 400, 10, 450, 6, 'filter-bid');
const sF = sess('watchUser');
auction.list(sF, { reqId: 'list-type-fixed', tab: 'all', type: 'fixed', page: 1 });
const fixedState = find(sF, 'auctionState');
ok(fixedState.rows.length > 0 && fixedState.rows.every(function (r) { return r.mode === 'fixed'; }), '只看一口价过滤');
const sF2 = sess('watchUser');
auction.list(sF2, { reqId: 'list-type-buyout', tab: 'all', type: 'buyout', page: 1 });
const buyoutState = find(sF2, 'auctionState');
ok(buyoutState.rows.length > 0 && buyoutState.rows.every(function (r) { return r.mode === 'bid' && r.buyoutPrice > 0; }), '只看可一口价过滤');
const sF3 = sess('watchUser');
auction.list(sF3, { reqId: 'list-keyword', tab: 'all', keyword: 'filterSeller', page: 1 });
const kwState = find(sF3, 'auctionState');
ok(kwState.rows.length >= 2 && kwState.rows.every(function (r) { return r.sellerName === 'filterSeller'; }), '关键词搜索卖家');
const sF4 = sess('watchUser');
auction.list(sF4, { reqId: 'list-sort', tab: 'all', sort: 'price', order: 'asc', page: 1 });
const sortState = find(sF4, 'auctionState');
let sorted = true;
for (let i = 1; i < sortState.rows.length; i++) {
  const a = sortState.rows[i - 1].mode === 'bid' ? sortState.rows[i - 1].currentPrice : sortState.rows[i - 1].price;
  const b = sortState.rows[i].mode === 'bid' ? sortState.rows[i].currentPrice : sortState.rows[i].price;
  if (a > b) sorted = false;
}
ok(sorted, '价格升序排序');

/* ---------- 9. 并发重复出价幂等 ---------- */
profile('raceSeller', 10000);
profile('raceA', 10000);
profile('raceB', 10000);
const raceItem = makeItem('raceSeller', 0, 0);
const sRS = sess('raceSeller');
const ackRace = sellBid(sRS, String(raceItem.uid), 500, 50, 0, 6, 'race-sell');
const sRA = sess('raceA');
const r1 = bid(sRA, ackRace.listingId, 500, 'race-req');
eq(r1.ok, true, '并发出价首个成功');
const sRA2 = sess('raceA');
const r1dup = bid(sRA2, ackRace.listingId, 500, 'race-req');
eq(r1dup.code, 'E_REQ_DUP', '同一 reqId 重复出价只生效一次');
eq(gold('raceA'), 9500, '重复请求不重复扣款');
const sRB = sess('raceB');
const r2 = bid(sRB, ackRace.listingId, 550, 'race-b');
eq(r2.ok, true, '第二位并发出价成功');
eq(r2.refunded, 500, '第一位退回');
eq(gold('raceA'), 10000, '重复请求后仍正确退回');
eq(gold('raceB'), 9450, '第二位扣款');

/* ---------- 10. 重启恢复：未结束竞价 / 到期竞价 / 求购托管 ---------- */
profile('restartSeller', 10000);
profile('restartBidder', 10000);
profile('restartBidder2', 10000);
profile('restartBuyer', 10000);
const restartItem = makeItem('restartSeller', 0, 0);
const sRt = sess('restartSeller');
const ackRt = sellBid(sRt, String(restartItem.uid), 300, 10, 0, 6, 'restart-sell');
const sRtB = sess('restartBidder');
bid(sRtB, ackRt.listingId, 300, 'restart-bid');
const sRtW = sess('restartBuyer');
const rw = wanted(sRtW, 0, 2, 500, 6, 'restart-wanted');
store.flush();

for (const key of Object.keys(require.cache)) {
  if (key.indexOf(path.join(__dirname, '..')) === 0) delete require.cache[key];
}
const store2 = require('../store');
store2.load();
const inventory2 = require('../inventory');
const items2 = require('../items');
const Auction2 = require('../auction').Auction;
const Wallet2 = require('../wallet').Wallet;
const Mail2 = require('../mail').Mail;
const Keys2 = require('../keys').Keys;
const Social2 = require('../social').Social;
const hall2 = { players: new Map(), wallet: new Wallet2(), keys: new Keys2(), social: null, mail: null, items: items2 };
hall2.mail = new Mail2(hall2);
hall2.social = new Social2(hall2);
hall2.social.attachSessions(function () { return []; });
const auction2 = new Auction2(hall2, { notify: function () {} });
auction2.recover();
const L2 = store2.auctionOf(ackRt.listingId);
eq(L2.status, 'active', '重启后竞价仍在售');
eq(L2.topBid.amount, 300, '重启后最高出价保留');
eq(L2.bidCount, 1, '重启后出价次数保留');
ok(hall2.social.locks.has(hall2.social.lockKey('restartSeller', String(restartItem.uid))), '重启后拍卖锁恢复');
eq(hall2.wallet.state('restartBidder').gold, 9700, '重启后托管资金仍已扣');
const O2 = store2.wantedOf(rw.order.id);
eq(O2.status, 'active', '重启后求购仍在挂');
eq(O2.escrowGold, 1000, '重启后求购托管金额一致');
/* 重启后继续出价 */
const sRt2 = sess('restartBidder2');
const beforeRt2 = sRt2.out.length;
auction2.bid(sRt2, { reqId: 'restart-bid-2', listingId: L2.id, amount: 320 });
const rb2 = sRt2.out[beforeRt2] || null;
eq(rb2.ok, true, '重启后继续出价成功');
/* 重启后到期结算 */
const L2b = store2.auctionOf(ackRt.listingId);
L2b.expireAt = Date.now() - 1;
store2.auctionSave(L2b);
auction2.tick(Date.now());
eq(store2.auctionOf(L2b.id).status, 'sold', '重启后到期成交');
eq(hall2.wallet.state('restartBidder').gold, 10000, '重启后前一位出价退回');
eq(hall2.wallet.state('restartBidder2').gold, 10000 - 320, '重启后新最高价扣款 320');
eq(hall2.wallet.state('restartSeller').gold, 9990 + 304, '重启后卖家实收 304');

console.log('auction-p1.test OK · ' + n + ' 项');
