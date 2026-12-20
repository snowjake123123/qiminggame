/* p94：拍卖行 P2 单测（node mp/test/p94-auction-p2.test.js）
   覆盖四件事：
   1. 求购放宽匹配：同品质 + 同部位/同类武器可供货，不同品质 / 不同部位拒绝，严格匹配优先
   2. 离线提醒改邮件：关注即将结束 / 出价被超越 / 求购被满足，离线写邮件且不重复，在线只推送
   3. 寄卖历史：上架 / 成交 / 到期退回 / 取消事件流，倒序、分页、最近 50 条、买家昵称
   4. P2 回归：求购结束后不再显示倒计时与重复状态；未选装备时价格区间为「—」且禁用提交 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-auction-p2-'));
process.env.QM_DATA_DIR = tmp;
process.env.QM_GAME_DATA = path.join(ROOT, 'game', 'data');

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
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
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
const hall = makeHall();
const auction = new Auction(hall, { notify: function () {} });
auction.recover();

const pushes = [];
auction.notifier = function (pid, p) { pushes.push({ pid: pid, p: p }); };

function profile(pid, gold) {
  store.updateProfile(pid, {
    name: pid, level: 20, walletImportedAt: Date.now(), walletVersion: 1, gold: gold || 0
  });
}
function online(pid) { hall.players.set(pid, { pid: pid, name: pid, ws: true }); }
function offline(pid) { hall.players.delete(pid); }
function sess(pid) {
  const out = [];
  return { pid: pid, name: pid, conn: { send: function (o) { out.push(o); } }, out: out };
}
function find(s, type) { return s.out.filter(function (o) { return o.t === type; }).pop() || null; }
function gold(pid) { return hall.wallet.state(pid).gold; }
function req(tag) { return tag + '-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6); }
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
function sellFixed(s, uid, price, hours) {
  const before = s.out.length;
  auction.sell(s, { reqId: req('sell'), uid: uid, mode: 'fixed', price: price, hours: hours || 24 });
  return s.out[before] || null;
}
function sellBid(s, uid, start, step, buyout, hours) {
  const before = s.out.length;
  auction.sell(s, {
    reqId: req('sellbid'), uid: uid, mode: 'bid', startPrice: start, step: step,
    buyout: buyout || 0, hours: hours || 6
  });
  return s.out[before] || null;
}
function mailOf(pid, refId) {
  return hall.mail.list(pid).filter(function (m) { return String(m.refId) === String(refId); });
}

/* ============================================================
   1. 求购放宽匹配
   ============================================================ */
profile('p94_buyer', 10000);
profile('p94_seller', 10000);
const sBuyer = sess('p94_buyer');
auction.wantedCreate(sBuyer, { reqId: req('want'), tplId: 0, qty: 3, unitPrice: 300, hours: 6 });
const wantAck = find(sBuyer, 'auctionWantedAck');
eq(wantAck.ok, true, '求购发布成功');
const orderA = store.wantedOf(wantAck.order.id);
eq(orderA.rarity, 0, '求购品质 0');
eq(orderA.slot, 'weapon', '求购部位 weapon');
ok(wantAck.order.match && wantAck.order.match.slotGroup === 'weapon', '求购回传放宽匹配口径');
eq(gold('p94_buyer'), 10000 - 900, '求购资金预托管 900');

/* 背包：严格同模板 / 同品质其他武器 / 不同品质武器 / 同品质防具 */
const itemExact = makeItem('p94_seller', 0, 0);
const itemRelax = makeItem('p94_seller', 6, 0);
const itemRarity = makeItem('p94_seller', 36, 0);
const itemSlot = makeItem('p94_seller', 1, 0);
const sSeller = sess('p94_seller');
auction.supplyCandidates(sSeller, { reqId: req('cand'), wantedId: orderA.id });
const cand = find(sSeller, 'auctionSupplyView');
eq(cand.wantedId, orderA.id, '候选回执带求购单号');
eq(cand.total, 2, '只返回同品质同部位 / 同类武器两件');
eq(cand.rows[0].uid, String(itemExact.uid), '严格匹配排第一');
eq(cand.rows[0].matchPct, 100, '严格匹配度 100');
eq(cand.rows[0].exact, true, '严格匹配标记');
eq(cand.rows[1].uid, String(itemRelax.uid), '放宽匹配排第二');
eq(cand.rows[1].matchPct, 70, '同类武器放宽匹配度 70');
eq(cand.rows[1].priceDiff, 300 - 80, '差价 = 求购单价 - 参考价');
eq(cand.rows[1].unitPrice, 300, '候选回传求购单价');
eq(cand.rows[1].tax, 15, '候选回传 5% 税');
eq(cand.rows[1].net, 285, '候选回传到手');

/* 品质不同不得混配 */
const sBad1 = sess('p94_seller');
auction.wantedSupply(sBad1, { reqId: req('sup-rarity'), wantedId: orderA.id, uids: [String(itemRarity.uid)] });
eq(find(sBad1, 'auctionErr').code, 'E_ITEM_MISMATCH', '不同品质拒绝供货');
/* 同品质不同部位（防具）不得混配 */
const sBad2 = sess('p94_seller');
auction.wantedSupply(sBad2, { reqId: req('sup-slot'), wantedId: orderA.id, uids: [String(itemSlot.uid)] });
eq(find(sBad2, 'auctionErr').code, 'E_ITEM_MISMATCH', '不同部位拒绝供货');

/* 放宽匹配供货成功，税与托管不变 */
const sellerGold0 = gold('p94_seller');
const sSup1 = sess('p94_seller');
auction.wantedSupply(sSup1, { reqId: req('sup-relax'), wantedId: orderA.id, uids: [String(itemRelax.uid)] });
const supAck1 = find(sSup1, 'auctionSupplyAck');
eq(supAck1.ok, true, '同品质放宽供货成功');
eq(supAck1.gross, 300, '放宽供货成交额 300');
eq(supAck1.tax, 15, '放宽供货 5% 税 15');
eq(supAck1.net, 285, '放宽供货实收 285');
eq(gold('p94_seller'), sellerGold0 + 285, '放宽供货到账 285');
eq(supAck1.matches[0].exact, false, '回执标记放宽匹配');
eq(supAck1.matches[0].priceDiff, 220, '回执差价 220');
eq(store.wantedOf(orderA.id).filled, 1, '求购进度 +1');
eq(store.wantedOf(orderA.id).escrowGold, 600, '剩余托管 600');
ok(store.wantedOf(orderA.id).supplies[0].matches, '供货记录落匹配口径');
/* 严格匹配供货仍可用 */
const sSup2 = sess('p94_seller');
auction.wantedSupply(sSup2, { reqId: req('sup-exact'), wantedId: orderA.id, uids: [String(itemExact.uid)] });
eq(find(sSup2, 'auctionSupplyAck').matches[0].exact, true, '严格匹配供货成功');

/* 价格上下限校验不变 */
profile('p94_cap_buyer', 100000);
const sCap = sess('p94_cap_buyer');
auction.wantedCreate(sCap, { reqId: req('want-cap'), tplId: 0, qty: 1, unitPrice: 501, hours: 6 });
eq(find(sCap, 'auctionErr').code, 'E_PRICE_RANGE', '超过品质价格上限拒绝');
const sCap2 = sess('p94_cap_buyer');
auction.wantedCreate(sCap2, { reqId: req('want-min'), tplId: 0, qty: 1, unitPrice: 99, hours: 6 });
eq(find(sCap2, 'auctionErr').code, 'E_PRICE_RANGE', '低于最低价拒绝');

/* ============================================================
   2. 离线提醒改邮件
   ============================================================ */
/* 2.1 关注即将结束 */
profile('p94_watch_seller', 10000);
profile('p94_watch_off', 10000);
profile('p94_watch_on', 10000);
offline('p94_watch_off');
online('p94_watch_on');
const wItem = makeItem('p94_watch_seller', 0, 0);
const sWSell = sess('p94_watch_seller');
const ackW = sellFixed(sWSell, String(wItem.uid), 200);
const lWatch = store.auctionOf(ackW.listingId);
lWatch.expireAt = Date.now() + 5 * 60000;
store.auctionSave(lWatch);
auction.watch(sess('p94_watch_off'), { reqId: req('watch-off'), target: 'listing', id: lWatch.id, on: true });
auction.watch(sess('p94_watch_on'), { reqId: req('watch-on'), target: 'listing', id: lWatch.id, on: true });
pushes.length = 0;
auction.remindWatches(Date.now());
const watchMailOff = mailOf('p94_watch_off', lWatch.id);
eq(watchMailOff.length, 1, '离线关注提醒写 1 封邮件');
eq(watchMailOff[0].title, '关注的拍卖即将结束', '关注提醒邮件标题');
ok(watchMailOff[0].body.indexOf('尘铁') >= 0, '关注提醒邮件带物品摘要');
ok(watchMailOff[0].action && watchMailOff[0].action.type === 'auction' && watchMailOff[0].action.tab === 'bid',
  '关注提醒邮件带交易所链接');
eq(watchMailOff[0].action.id, lWatch.id, '关注提醒链接指向挂单');
eq(mailOf('p94_watch_on', lWatch.id).length, 0, '在线玩家只推送不写邮件');
ok(pushes.some(function (x) { return x.pid === 'p94_watch_on' && x.p.t === 'auctionWatchEnding'; }), '在线玩家收到即时推送');
auction.remindWatches(Date.now());
eq(mailOf('p94_watch_off', lWatch.id).length, 1, '重复 tick 不重复写邮件');

/* 2.2 出价被超越 */
profile('p94_bid_seller', 10000);
profile('p94_bid_off', 10000);
profile('p94_bid_on', 10000);
offline('p94_bid_off');
online('p94_bid_on');
const bidItem1 = makeItem('p94_bid_seller', 0, 0);
const sBSell = sess('p94_bid_seller');
const ackB1 = sellBid(sBSell, String(bidItem1.uid), 500, 50, 0, 6);
auction.bid(sess('p94_bid_off'), { reqId: req('bid-off'), listingId: ackB1.listingId, amount: 500 });
const lBid = store.auctionOf(ackB1.listingId);
const prevOff = { pid: 'p94_bid_off', amount: 500, at: lBid.bids[0].at };
auction.bid(sess('p94_bid_on'), { reqId: req('bid-on'), listingId: ackB1.listingId, amount: 550 });
const outbidMail = mailOf('p94_bid_off', ackB1.listingId).filter(function (m) { return m.title === '拍卖出价退回'; });
eq(outbidMail.length, 1, '离线被超越写 1 封邮件');
ok(outbidMail[0].body.indexOf('500') >= 0, '被超越邮件带金额');
ok(outbidMail[0].action && outbidMail[0].action.id === ackB1.listingId, '被超越邮件带挂单链接');
eq(mailOf('p94_bid_on', ackB1.listingId).length, 0, '在线被超越不写邮件');
auction.outbidNotice(prevOff, store.auctionOf(ackB1.listingId), '重复回调');
eq(mailOf('p94_bid_off', ackB1.listingId).filter(function (m) { return m.title === '拍卖出价退回'; }).length, 1,
  '同一笔出价重复通知不重复写邮件');

/* 2.3 求购被满足 */
profile('p94_want_off', 10000);
profile('p94_want_on', 10000);
profile('p94_want_seller', 10000);
offline('p94_want_off');
online('p94_want_on');
function publishWanted(pid, tag) {
  const s = sess(pid);
  auction.wantedCreate(s, { reqId: req(tag), tplId: 0, qty: 1, unitPrice: 300, hours: 6 });
  return find(s, 'auctionWantedAck');
}
const wOff = publishWanted('p94_want_off', 'want-off');
const itemOff = makeItem('p94_want_seller', 0, 0);
const sSupOff = sess('p94_want_seller');
const supOffReq = req('sup-off');
auction.wantedSupply(sSupOff, { reqId: supOffReq, wantedId: wOff.order.id, uids: [String(itemOff.uid)] });
const filledMail = mailOf('p94_want_off', wOff.order.id);
eq(filledMail.length, 1, '离线求购被满足写 1 封邮件');
eq(filledMail[0].title, '求购已完成', '求购完成邮件标题');
ok(filledMail[0].body.indexOf('尘铁') >= 0, '求购邮件带物品摘要');
ok(filledMail[0].action && filledMail[0].action.tab === 'wanted', '求购邮件链接指向求购页');
eq(find(sSupOff, 'auctionSupplyAck').ok, true, '求购供货成功');
/* 重放同一 reqId 不重复提醒 */
const sSupOff2 = sess('p94_want_seller');
auction.wantedSupply(sSupOff2, { reqId: supOffReq, wantedId: wOff.order.id, uids: [String(itemOff.uid)] });
eq(find(sSupOff2, 'auctionErr').code, 'E_REQ_DUP', '重复供货 reqId 幂等');
eq(mailOf('p94_want_off', wOff.order.id).length, 1, '重复请求不重复写求购邮件');

const wOn = publishWanted('p94_want_on', 'want-on');
const itemOn = makeItem('p94_want_seller', 0, 0);
const sSupOn = sess('p94_want_seller');
auction.wantedSupply(sSupOn, { reqId: req('sup-on'), wantedId: wOn.order.id, uids: [String(itemOn.uid)] });
eq(mailOf('p94_want_on', wOn.order.id).length, 0, '在线求购被满足不写邮件');
ok(pushes.some(function (x) { return x.pid === 'p94_want_on' && x.p.t === 'auctionWantedFilled'; }), '在线求购收到即时推送');

/* ============================================================
   3. 寄卖历史
   ============================================================ */
profile('p94_hist', 10000);
profile('p94_hist_buyer', 10000);
const sHist = sess('p94_hist');
/* 成交 */
const hSold = makeItem('p94_hist', 0, 0);
const ackSold = sellFixed(sHist, String(hSold.uid), 200);
auction.buy(sess('p94_hist_buyer'), { reqId: req('hist-buy'), listingId: ackSold.listingId });
/* 取消 */
const hCancel = makeItem('p94_hist', 0, 0);
const ackCancel = sellFixed(sHist, String(hCancel.uid), 200);
auction.cancel(sess('p94_hist'), { reqId: req('hist-cancel'), listingId: ackCancel.listingId });
/* 到期退回 */
const hExpire = makeItem('p94_hist', 0, 0);
const ackExpire = sellFixed(sHist, String(hExpire.uid), 200);
const lExpire = store.auctionOf(ackExpire.listingId);
lExpire.expireAt = Date.now() - 1;
store.auctionSave(lExpire);
auction.tick(Date.now());

const sHistList = sess('p94_hist');
auction.history(sHistList, { reqId: req('hist'), page: 1 });
const hist = find(sHistList, 'auctionHistoryState');
eq(hist.tab, 'history', '历史页签标识');
eq(hist.total, 6, '3 件寄卖共 6 条事件（上架 + 结束）');
eq(hist.pageSize, 10, '历史每页 10 条');
eq(hist.rows.length, 6, '首页返回全部 6 条');
let sortedDesc = true;
for (let i = 1; i < hist.rows.length; i++) if (hist.rows[i - 1].at < hist.rows[i].at) sortedDesc = false;
ok(sortedDesc, '历史按事件时间倒序');
const types = hist.rows.map(function (r) { return r.type; });
ok(types.indexOf('listed') >= 0, '含上架事件');
ok(types.indexOf('sold') >= 0, '含成交事件');
ok(types.indexOf('cancelled') >= 0, '含取消事件');
ok(types.indexOf('expired') >= 0, '含到期退回事件');
const soldRow = hist.rows.find(function (r) { return r.type === 'sold' && r.listingId === ackSold.listingId; });
eq(soldRow.price, 200, '成交价 200');
eq(soldRow.tax, 10, '成交税 5%');
eq(soldRow.net, 190, '卖家到手 190');
ok(String(soldRow.buyerName).indexOf('p94_hist_buy') === 0, '买家展示昵称（服务端截断 12 字）');
ok(soldRow.item && soldRow.item.name, '成交事件带物品摘要');
const cancelRow = hist.rows.find(function (r) { return r.type === 'cancelled'; });
eq(cancelRow.buyerName, '', '取消事件无买家');
const expireRow = hist.rows.find(function (r) { return r.type === 'expired'; });
eq(expireRow.listingId, ackExpire.listingId, '到期事件对应挂单');
eq(expireRow.detail, '到期退回', '到期退回文案');

/* 分页 + 最近 50 条上限：直接灌 60 件已成交挂单 */
profile('p94_hist_many', 10000);
const base = Date.now() - 3600000;
for (let i = 0; i < 60; i++) {
  store.auctionSave({
    id: 'au_fake_' + i, mode: 'fixed', sellerPid: 'p94_hist_many',
    snapshot: { name: '测试装备' + i, tplId: 0, slot: 'weapon', rarity: 0, enh: 0, power: i, stats: null, affixes: [] },
    price: 100, startPrice: 100, fee: 10, tax: 5, net: 95, status: 'sold',
    createdAt: base + i * 1000, soldAt: base + i * 1000 + 500,
    buyerPid: 'p94_hist_buyer', buyerName: '买家' + i,
    settlement: { buyerPaid: 100, tax: 5, sellerNet: 95, at: base + i * 1000 + 500 }
  });
}
const sMany = sess('p94_hist_many');
auction.history(sMany, { reqId: req('hist-many'), page: 1 });
const many1 = find(sMany, 'auctionHistoryState');
eq(many1.total, 50, '历史只保留最近 50 条');
eq(many1.pages, 5, '50 条分 5 页');
eq(many1.rows.length, 10, '每页 10 条');
eq(many1.rows[0].type, 'sold', '最新事件是最近一次成交');
eq(many1.rows[0].buyerName, '买家59', '倒序首条为最新买家');
eq(many1.rows[0].listingId, 'au_fake_59', '倒序首条为最新挂单');
const sManyLast = sess('p94_hist_many');
auction.history(sManyLast, { reqId: req('hist-many-5'), page: 5 });
const many5 = find(sManyLast, 'auctionHistoryState');
eq(many5.page, 5, '第 5 页');
eq(many5.rows.length, 10, '第 5 页 10 条');
const sManyOver = sess('p94_hist_many');
auction.history(sManyOver, { reqId: req('hist-many-9'), page: 9 });
eq(find(sManyOver, 'auctionHistoryState').page, 5, '越界页码收敛到最后一页');
const sEmpty = sess('p94_hist_empty');
auction.history(sEmpty, { reqId: req('hist-empty'), page: 1 });
const empty = find(sEmpty, 'auctionHistoryState');
eq(empty.total, 0, '无记录时 total 0');
eq(empty.pages, 1, '无记录时仍 1 页');

/* ============================================================
   4. P2 回归（客户端源码断言）
   ============================================================ */
const auctionSrc = fs.readFileSync(path.join(ROOT, 'game', 'js', 'auction.js'), 'utf8');
const wantedStart = auctionSrc.indexOf('Auction.wantedRowHtml = function');
const wantedEnd = auctionSrc.indexOf('/* ---------- 详情');
const wantedBlock = auctionSrc.slice(wantedStart, wantedEnd);
ok(wantedStart > 0 && wantedEnd > wantedStart, '定位求购行渲染块');
ok(/const live = o\.status === 'active'/.test(wantedBlock), '求购行按状态区分渲染');
eq((wantedBlock.match(/剩余 <span data-cd/g) || []).length, 1, '倒计时只出现一次');
ok(/live\s*\?/.test(wantedBlock), '结束的求购不再渲染倒计时');
ok(/<span class="ar-ro">只读<\/span>/.test(wantedBlock), '结束的求购操作位只显示「只读」，不再重复状态');
ok(wantedBlock.indexOf("esc(o.reason || o.status)") < 0, '状态不再出现两次');

ok(/const capText = cap > 0 \? String\(cap\) : '—'/.test(auctionSrc), '未选装备时价格区间用「—」');
ok(/价格区间 100 ~ ' \+ capText/.test(auctionSrc), '价格区间拼接 capText');
ok(auctionSrc.indexOf("100 ~ ' + (cap || 0)") < 0, '不再出现「100 ~ 0」');
ok(/const bad = !sel \|\|/.test(auctionSrc), '未选装备时上架校验为坏值');
ok(/id="sellOk" ' \+ \(bad \? 'disabled' : ''\)/.test(auctionSrc), '未选装备时提交按钮禁用');
ok(/Auction.gotoMail = function/.test(auctionSrc), '客户端提供邮件跳转入口');
ok(/auctionSupplyCandidates/.test(auctionSrc) && /auctionSupplyView/.test(auctionSrc), '客户端接入放宽匹配候选协议');
ok(/'history'\s*,\s*label: '寄卖历史'/.test(auctionSrc), '导航新增寄卖历史页签');

const mpSrc = fs.readFileSync(path.join(ROOT, 'game', 'js', 'mp.js'), 'utf8');
ok(/m\.action\.type === 'auction'/.test(mpSrc) && /MP\.auction\.gotoMail/.test(mpSrc), '邮件详情提供「前往交易所」链接');
const serverSrc = fs.readFileSync(path.join(ROOT, 'mp', 'server.js'), 'utf8');
ok(/case 'auctionSupplyCandidates'/.test(serverSrc), 'server 注册供货候选路由');
ok(/case 'auctionHistory'/.test(serverSrc), 'server 注册寄卖历史路由');
const cssSrc = fs.readFileSync(path.join(ROOT, 'game', 'css', 'style.css'), 'utf8');
ok(/\.supply-tag\.exact/.test(cssSrc), '供货匹配度标签样式');
ok(/\.ah-buyer/.test(cssSrc), '历史买家列样式');

console.log('p94-auction-p2.test PASS · assertions=' + n);
