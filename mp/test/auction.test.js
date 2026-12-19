/* p66：拍卖行本地单测（node mp/test/auction.test.js）
   覆盖：上架 / 上架费 / 一口价购买 / 5% 成交税 / 到期邮件退回 /
        防复制与重复上架 / 价格与频率限制 / 邮件满重试 / 重启持久化 / 半成交恢复 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-auction-'));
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

function makeItem(pid, tplId, enh, affixes, statsOverride) {
  const created = inventory.createShopItem(pid, tplId == null ? 0 : tplId);
  ok(created, '创建装备');
  const tpl = items.tplOf(created.tplId);
  const stats = statsOverride || {
    hp: tpl.hp.min, atkMin: tpl.atk.min, atkMax: tpl.atk.max,
    defMin: tpl.def.min, defMax: tpl.def.max,
    spd: tpl.spd.min, crit: tpl.crit.min, luk: tpl.luk.min
  };
  inventory.merge(pid, [{
    uid: created.uid, tplId: created.tplId, enh: enh || 0,
    stats: stats, affixes: affixes || [], slot: ''
  }], []);
  return inventory.snapshot(pid).items.find(function (x) { return String(x.uid) === String(created.uid); });
}
function sell(s, uid, price, req) {
  const before = s.out.length;
  auction.sell(s, { reqId: req || ('sell-' + Date.now() + '-' + Math.random()), uid: uid, price: price, hours: 24 });
  return s.out[before] || null;
}

/* ---------- 1. 上架：扣上架费、托管移出背包、写锁 ---------- */
profile('seller', 1000);
profile('buyer', 100000);
const item1 = makeItem('seller', 0, 0, []);
const s1 = sess('seller');
const ack1 = sell(s1, String(item1.uid), 300, 's1');
eq(ack1.t, 'auctionSellAck', '上架回执');
eq(ack1.ok, true, '上架成功');
eq(ack1.fee, 10, '上架费按 1% 且最低 10');
eq(gold('seller'), 990, '上架费已扣');
eq(inventory.snapshot('seller').count, 0, '托管后从背包账本移出');
const L1 = store.auctionOf(ack1.listingId);
eq(L1.status, 'active', '挂单 active');
eq(L1.tax, 15, '成交税 5%');
eq(L1.net, 285, '卖家净收 285');
ok(items.isEscrowedOrigin('seller', item1.uid), 'originUid 进入托管索引');
ok(hall.social.locks.has(hall.social.lockKey('seller', String(item1.uid))), '上架写入拍卖锁');

/* 重复上架同一 uid：必须报 E_ITEM_LOCKED */
const dup = sell(s1, String(item1.uid), 300, 's1-dup');
eq(dup.t, 'auctionErr', '重复上架失败');
eq(dup.code, 'E_ITEM_LOCKED', '重复上架报锁');
/* 客户端重新上报托管 uid：服务端不能复活 */
inventory.merge('seller', [{
  uid: item1.uid, tplId: item1.tplId, enh: 0, stats: item1.stats, affixes: [], slot: ''
}], []);
eq(inventory.snapshot('seller').count, 0, '重新上报不会复活托管装备');

/* ---------- 2. 价格与快照校验 ---------- */
const itemLow = makeItem('seller', 0, 0, []);
auction.sellTimes.clear();
const low = sell(s1, String(itemLow.uid), 50, 's-low');
eq(low.code, 'E_PRICE_RANGE', '低于 100 金币拒绝');
const itemBad = makeItem('seller', 0, 0, [], {
  hp: 999999, atkMin: 1, atkMax: 1, defMin: 0, defMax: 0, spd: 0, crit: 0, luk: 0
});
auction.sellTimes.clear();
const bad = sell(s1, String(itemBad.uid), 300, 's-bad');
eq(bad.code, 'E_ITEM_INVALID', '属性超区间拒绝上架');
/* 非法词条白名单 */
const itemAffix = makeItem('seller', 0, 0, [{ id: 'hack_affix', v: 999 }]);
auction.sellTimes.clear();
const badAffix = sell(s1, String(itemAffix.uid), 300, 's-affix');
eq(badAffix.code, 'E_ITEM_INVALID', '非法词条拒绝上架');
/* 同一 uid 改报高品质模板：服务端保持原模板 */
profile('forge', 1000);
const itemForge = makeItem('forge', 0, 0, []);
const tpl500 = items.tplOf(500);
inventory.merge('forge', [{
  uid: itemForge.uid, tplId: 500, enh: 0,
  stats: {
    hp: tpl500.hp.min, atkMin: tpl500.atk.min, atkMax: tpl500.atk.max,
    defMin: tpl500.def.min, defMax: tpl500.def.max,
    spd: tpl500.spd.min, crit: tpl500.crit.min, luk: tpl500.luk.min
  }, affixes: [], slot: ''
}], []);
const forgeSnap = inventory.snapshot('forge').items.find(function (x) { return x.uid === itemForge.uid; });
eq(forgeSnap.tplId, 0, 'uid 模板不可篡改');
const sForge = sess('forge');
auction.sellTimes.clear();
const forgeAck = sell(sForge, String(itemForge.uid), 300, 's-forge');
eq(forgeAck.t, 'auctionErr', '改报高品质模板后不能上架');
eq(forgeAck.code, 'E_ITEM_INVALID', '模板不可变，属性也不匹配新模板');

/* ---------- 3. 购买：双边结算、税、交割新 uid ---------- */
const sB = sess('buyer');
auction.buy(sB, { reqId: 'b1', listingId: L1.id });
const back1 = find(sB, 'auctionBuyAck');
eq(back1.ok, true, '购买成功');
eq(back1.channel, 'bag', '背包有空间走背包');
ok(back1.item && Number(back1.item.uid) >= 900000000, '交割 uid >= 900000000');
eq(gold('buyer'), 100000 - 300, '买家扣 300');
eq(gold('seller'), 990 + 285, '卖家到账 285');
eq(store.auctionOf(L1.id).status, 'sold', '挂单已售');
eq(inventory.snapshot('buyer').count, 1, '买家账本新增一件');
const bought1 = inventory.snapshot('buyer').items[0];
eq(String(bought1.uid), String(back1.item.uid), '买家账本 uid 与回执一致');
eq(bought1.enh, 0, '强化保留');
const sink = store.walletTotals().auction_tax;
ok(sink && sink.gold === 15, '成交税收 15 入回收账');
/* Δ买家 + Δ卖家 + 税 = 0 */
eq((-300) + 285 + 15, 0, '拍卖不新增金币');

/* 重复 reqId 与重复购买 */
const sB2 = sess('buyer');
auction.buy(sB2, { reqId: 'b1', listingId: L1.id });
eq(find(sB2, 'auctionErr').code, 'E_REQ_DUP', '重复 reqId 只成交一次');
const sB3 = sess('buyer');
auction.buy(sB3, { reqId: 'b1-second', listingId: L1.id });
eq(find(sB3, 'auctionErr').code, 'E_SOLD', '已售商品不可再买');

/* ---------- 4. 强化 / 词条完整交割 ---------- */
const itemEnh = makeItem('seller', 0, 3, [{ id: 'insight', v: 4 }]);
auction.sellTimes.clear();
const ackEnh = sell(s1, String(itemEnh.uid), 300, 's-enh');
auction.buy(sB, { reqId: 'b-enh', listingId: ackEnh.listingId });
const backEnh = find(sB, 'auctionBuyAck');
eq(backEnh.item.enh, 3, '强化 +3 保留');
eq(backEnh.item.affixes.length, 1, '词条保留');
eq(backEnh.item.affixes[0].id, 'insight', '词条 id 保留');

/* ---------- 5. 自买 / 余额不足 ---------- */
const itemSelf = makeItem('seller', 0, 0, []);
auction.sellTimes.clear();
const ackSelf = sell(s1, String(itemSelf.uid), 300, 's-self');
const sSelf = sess('seller');
auction.buy(sSelf, { reqId: 'b-self', listingId: ackSelf.listingId });
eq(find(sSelf, 'auctionErr').code, 'E_SELF_BUY', '不能购买自己的寄卖');
profile('poor', 50);
const sPoor = sess('poor');
auction.buy(sPoor, { reqId: 'b-poor', listingId: ackSelf.listingId });
eq(find(sPoor, 'auctionErr').code, 'E_BALANCE', '余额不足拒绝');

/* ---------- 6. 在售上限 ---------- */
profile('seller2', 5000);
const s2 = sess('seller2');
let lastLimit = null;
for (let i = 0; i < 6; i++) {
  const it = makeItem('seller2', 0, 0, []);
  auction.sellTimes.clear();
  lastLimit = sell(s2, String(it.uid), 300, 'limit-' + i);
}
eq(lastLimit.code, 'E_LISTING_LIMIT', '第 6 件在售被拒');
eq(auction.activeCountOf('seller2'), 5, '最多同时 5 件');

/* ---------- 7. 到期邮件退回 + 领取保快照 ---------- */
profile('expire', 1000);
const itemExp = makeItem('expire', 0, 2, [{ id: 'insight', v: 4 }]);
const sExp = sess('expire');
auction.sellTimes.clear();
const ackExp = sell(sExp, String(itemExp.uid), 100, 's-exp');
const LE = store.auctionOf(ackExp.listingId);
LE.expireAt = Date.now() - 1;
store.auctionSave(LE);
auction.tick(Date.now());
eq(store.auctionOf(LE.id).status, 'returned', '到期自动下架并退回');
ok(!items.isEscrowedOrigin('expire', itemExp.uid), '退回后 originUid 解除托管');
const mailList = hall.mail.list('expire');
const mailReturn = mailList.find(function (m) { return m.refId === LE.id; });
ok(mailReturn && mailReturn.attach && mailReturn.attach.items && mailReturn.attach.items.length === 1, '退回邮件带装备附件');
const beforeClaim = inventory.snapshot('expire').count;
const claim = hall.mail.claim('expire', mailReturn.id);
eq(claim.ok, true, '领取退回装备');
const afterClaim = inventory.snapshot('expire');
eq(afterClaim.count, beforeClaim + 1, '领取后进入服务端账本');
const returned = afterClaim.items.find(function (x) { return x.tplId === itemExp.tplId; });
ok(returned && Number(returned.uid) >= 900000000 && String(returned.uid) !== String(itemExp.uid), '退回发放新 uid');
eq(returned.enh, 2, '退回保留强化');
eq(returned.affixes.length, 1, '退回保留词条');

/* ---------- 8. 邮箱满：物品不丢，清邮箱后重试 ---------- */
profile('mailfull', 1000);
const itemMF = makeItem('mailfull', 0, 0, []);
const sMF = sess('mailfull');
auction.sellTimes.clear();
const ackMF = sell(sMF, String(itemMF.uid), 100, 's-mf');
for (let i = 0; i < 50; i++) hall.mail.add('mailfull', { title: '占位' + i, body: 'x' });
const LMF = store.auctionOf(ackMF.listingId);
LMF.expireAt = Date.now() - 1;
store.auctionSave(LMF);
auction.tick(Date.now());
eq(store.auctionOf(LMF.id).status, 'expired', '邮箱满时挂单保持 expired');
eq(items.escrowOf(store.auctionOf(LMF.id).itemId).status, 'escrow', '物品仍在托管表，不丢失');
ok(store.auctionOf(LMF.id).flags.returnPending, '标记退回待重试');
const ids = store.mailList('mailfull').map(function (m) { return m.id; });
hall.mail.remove('mailfull', ids);
auction.tick(Date.now() + 61000);
eq(store.auctionOf(LMF.id).status, 'returned', '清邮箱后自动退回');
eq(store.mailList('mailfull').length, 1, '收到退回邮件');

/* ---------- 9. 背包满时购买走邮件 ---------- */
profile('bagfull', 100000);
profile('seller3', 1000);
/* 把 buyer 服务端账本塞满 240 件 */
for (let i = 0; i < inventory.MAX_ITEMS; i++) inventory.createShopItem('bagfull', 0);
eq(inventory.hasRoom('bagfull'), false, '买家背包已满');
const itemMail = makeItem('seller3', 0, 0, []);
const s3 = sess('seller3');
auction.sellTimes.clear();
const ackMail = sell(s3, String(itemMail.uid), 100, 's-mail');
const sBF = sess('bagfull');
auction.buy(sBF, { reqId: 'b-mail', listingId: ackMail.listingId });
const backMail = find(sBF, 'auctionBuyAck');
eq(backMail.channel, 'mail', '背包满走邮件');
ok(backMail.mailId, '回执带 mailId');
const bm = store.mailOf('bagfull', backMail.mailId);
ok(bm && bm.attach && bm.attach.items.length === 1, '成交邮件带附件');
/* 清出一格后领取，属性不丢 */
const firstBag = inventory.snapshot('bagfull').items[0];
inventory.merge('bagfull', [], [firstBag.uid]);
const mailClaim = hall.mail.claim('bagfull', backMail.mailId);
eq(mailClaim.ok, true, '清背包后可领取');
ok(inventory.snapshot('bagfull').items.some(function (x) { return String(x.uid) === String(mailClaim.items[0].uid); }), '邮件装备进账本');

/* ---------- 10. 半成交恢复：只有买家扣款时补卖家到账 ---------- */
profile('crashseller', 1000);
profile('crashbuyer', 100000);
const itemCrash = makeItem('crashseller', 0, 0, []);
auction.sellTimes.clear();
const sCrash = sess('crashseller');
const ackCrash = sell(sCrash, String(itemCrash.uid), 300, 's-crash');
const LC = store.auctionOf(ackCrash.listingId);
/* 模拟：买家已扣款、卖家未到账、listing 仍是 active，journal 处于 committing */
const deb = hall.wallet.debit('crashbuyer', { gold: 300 }, 'auction_buy', LC.id);
LC.status = 'active';
LC.buyerPid = 'crashbuyer';
store.auctionSave(LC);
store.auctionJournalAdd({
  kind: 'buy', state: 'committing', listingId: LC.id, itemId: LC.itemId,
  sellerPid: 'crashseller', buyerPid: 'crashbuyer', price: 300, net: 285, tax: 15,
  txBuyer: deb.tx.id, txSeller: ''
});
store.flush();
auction.recover();
eq(store.auctionOf(LC.id).status, 'sold', '半成交恢复为已售');
eq(gold('crashseller'), 1000 - 10 + 285, '恢复时补卖家到账');
ok(inventory.snapshot('crashbuyer').items.some(function (x) { return x.tplId === itemCrash.tplId; }), '恢复时补交割');

/* ---------- 11. 重启持久化 + 恢复锁 ---------- */
profile('seller4', 1000);
profile('buyer4', 100000);
const itemRestart = makeItem('seller4', 0, 1, [{ id: 'insight', v: 4 }]);
const s4 = sess('seller4');
auction.sellTimes.clear();
const ackRestart = sell(s4, String(itemRestart.uid), 300, 's-restart');
store.flush();
const listingId = ackRestart.listingId;
const originUid = String(itemRestart.uid);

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
const L2 = store2.auctionOf(listingId);
eq(L2 && L2.status, 'active', '重启后在售挂单恢复');
ok(store2.escrowOf(L2.itemId), '重启后托管物品恢复');
ok(hall2.social.locks.has(hall2.social.lockKey('seller4', originUid)), '重启后拍卖锁恢复');
eq(inventory2.snapshot('seller4').count, 0, '重启后 originUid 不回到背包');
const sB4 = sess('buyer4');
auction2.buy(sB4, { reqId: 'b-restart', listingId: listingId });
const back4 = find(sB4, 'auctionBuyAck');
eq(back4.ok, true, '重启后仍可购买');
eq(store2.auctionOf(listingId).status, 'sold', '重启后成交落盘');
eq(hall2.wallet.state('seller4').gold, 990 + 285, '重启后卖家到账');

console.log('auction.test OK · ' + n + ' 项');
