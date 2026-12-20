/* p89：摆摊增强单测（node mp/test/stalls-p2.test.js）
   覆盖：地图热点（摊主 / 品类 / 不重叠 / 实时增删）、
        议价（下限 / 上限 / 次数 / 重复 / 拒绝 / 60 秒超时 / 接受成交 5% 税）、
        批量上架（同类合并 / 逐件 / 防复制 / 超量裁剪 / 单价与倍率）、
        离线时长（30 / 120 / 240 分钟 / 到点收摊退回 / 上线汇总） */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-stall-p2-'));
process.env.QM_DATA_DIR = tmp;
process.env.QM_GAME_DATA = path.join(__dirname, '..', '..', 'game', 'data');

const store = require('../store');
store.load();
const inventory = require('../inventory');
const items = require('../items');
const { Wallet } = require('../wallet');
const { Mail } = require('../mail');
const { Keys } = require('../keys');
const { Social } = require('../social');
const {
  StallManager, MAX_ITEMS, MIN_PRICE, SPOTS, OFFER_MIN_RATE,
  OFFER_PER_ENTRY, OFFER_TIMEOUT_MS, DURATION_OPTIONS
} = require('../stalls');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }
function near(a, b, tol, label) { n++; assert.ok(Math.abs(a - b) <= tol, label + ' -> ' + a + ' !~ ' + b); }

function makeHall() {
  const hall = { players: new Map(), wallet: new Wallet(), keys: new Keys(), social: null, mail: null, items: items, arena: null };
  hall.mail = new Mail(hall);
  hall.social = new Social(hall);
  hall.social.attachSessions(function () { return []; });
  return hall;
}
function player(hall, pid) {
  const out = [];
  const p = { pid: pid, name: pid, ws: { send: function (o) { out.push(o); } }, send: function (o) { out.push(o); }, out: out };
  hall.players.set(pid, p);
  return p;
}
function sess(pid) {
  const out = [];
  return { pid: pid, name: pid, conn: { send: function (o) { out.push(o); } }, out: out };
}
function find(s, type) { return s.out.filter(function (o) { return o.t === type; }).pop() || null; }
function gold(pid, hall) { return hall.wallet.state(pid).gold; }
function profile(pid, g, rep) {
  store.updateProfile(pid, {
    name: pid, level: 20, walletImportedAt: Date.now(), walletVersion: 1, gold: g || 0,
    stallRep: rep == null ? 60 : rep
  });
}
function newItem(pid, tplId) {
  const created = inventory.createShopItem(pid, tplId);
  const tpl = items.tplOf(created.tplId);
  inventory.merge(pid, [{
    uid: created.uid, tplId: created.tplId, enh: 0, slot: '',
    stats: {
      hp: tpl.hp.min, atkMin: tpl.atk.min, atkMax: tpl.atk.max,
      defMin: tpl.def.min, defMax: tpl.def.max,
      spd: tpl.spd.min, crit: tpl.crit.min, luk: tpl.luk.min
    }, affixes: []
  }], []);
  return inventory.snapshot(pid).items.find(function (x) { return String(x.uid) === String(created.uid); });
}
function req(tag) { return tag + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e6); }
function openStall(pid, opts) {
  const s = sess(pid);
  stalls.open(s, Object.assign({ reqId: req('open') }, opts || {}));
  const ack = find(s, 'stallAck');
  ok(ack && ack.ok, pid + ' 开业成功');
  return { s: s, ack: ack, id: ack.stall.id };
}
function addItem(pid, stallId, body) {
  const s = sess(pid);
  stalls.add(s, Object.assign({ reqId: req('add'), stallId: stallId }, body));
  return { s: s, ack: find(s, 'stallAck'), err: find(s, 'stallErr') };
}

const hall = makeHall();
const stalls = new StallManager(hall, { notify: function () {} });
const pushes = [];
stalls.notifier = function (pid, p) { pushes.push({ pid: pid, p: p }); };
['seller', 'buyer', 'buyer2', 'buyer3', 'seller3', 'owner4', 'buyer4', 'dur'].forEach(function (p) { player(hall, p); });
['seller', 'buyer', 'buyer2', 'buyer3'].forEach(function (p) { profile(p, 100000); });
profile('seller', 5000);

/* ---------- 1. 地图热点：摊主 / 品类 / 不重叠 / 实时增删 ---------- */
profile('seller', 5000);
const A = openStall('seller', { name: '老王杂货', stacks: { 'potion:1': 10, 'forge:1': 20 } });
const mapSess = sess('buyer');
stalls.map(mapSess);
let mapMsg = find(mapSess, 'stallMap');
ok(mapMsg && mapMsg.stalls.length === 1, '地图热点下发 1 个在营摊位');
let row = mapMsg.stalls[0];
eq(row.ownerName, 'seller', '热点携带摊主名');
eq(row.category, '空摊', '空摊品类');
ok(SPOTS.some(function (s) { return s.x === row.x && s.y === row.y; }), '热点使用固定摊位格');

addItem('seller', A.id, { kind: 'potion', itemId: 1, count: 2, price: 300 });
stalls.map(mapSess);
mapMsg = find(mapSess, 'stallMap');
eq(mapMsg.stalls[0].category, '药水', '单一品类显示「药水」');
eq(mapMsg.stalls[0].itemCount, 1, '热点显示在售件数');

addItem('seller', A.id, { kind: 'forge', itemId: 1, count: 1, price: 100 });
stalls.map(mapSess);
eq(find(mapSess, 'stallMap').stalls[0].category, '杂货', '多品类显示「杂货」');

/* 第二个摊位坐标不与第一个重叠 */
profile('buyer3', 100000);
const B = openStall('buyer3', { name: '阿三药铺', stacks: { 'potion:2': 5 } });
const map2 = stalls.mapRows();
eq(map2.length, 2, '两个在营摊位');
ok(map2[0].x !== map2[1].x || map2[0].y !== map2[1].y, '热点位置不重叠');
const spots = {};
for (const r of map2) spots[r.x + ',' + r.y] = (spots[r.x + ',' + r.y] || 0) + 1;
ok(Object.keys(spots).every(function (k) { return spots[k] === 1; }), '热点坐标唯一');

/* 收摊后热点实时移除 */
const cs = sess('buyer3');
stalls.close(cs, { reqId: req('closeB'), stallId: B.id });
eq(stalls.mapRows().length, 1, '收摊后热点实时移除');
ok(!stalls.mapRows().some(function (r) { return r.id === B.id; }), '已收摊摊位不再出现在热点');

/* ---------- 2. 议价：下限 / 上限 / 重复 / 次数 ---------- */
profile('buyer3', 100000); /* 已用过一次开业，信誉仍够 */
const equip = newItem('seller', 0); /* 报价上限 500 */
let r = addItem('seller', A.id, { kind: 'equip', uid: equip.uid, price: 500 });
ok(r.ack && r.ack.ok, '议价用装备上架');
const offerEntry = r.ack.entry.id;

let os1 = sess('buyer');
stalls.offer(os1, { reqId: req('olow'), stallId: A.id, itemId: offerEntry, price: Math.floor(500 * OFFER_MIN_RATE) - 1 });
eq(find(os1, 'stallErr').code, 'E_OFFER_LOW', '低于议价下限拒绝');

let os2 = sess('buyer');
stalls.offer(os2, { reqId: req('ohigh'), stallId: A.id, itemId: offerEntry, price: 500 });
eq(find(os2, 'stallErr').code, 'E_OFFER_HIGH', '不低于标价拒绝');

let os3 = sess('buyer');
stalls.offer(os3, { reqId: req('o1'), stallId: A.id, itemId: offerEntry, price: 300 });
let oack = find(os3, 'stallAck');
ok(oack && oack.ok && oack.op === 'offer', '议价提交成功');
const offerId = oack.offer.id;
eq(oack.offer.status, 'pending', '议价待处理');
const sellerPush = pushes.filter(function (x) { return x.pid === 'seller' && x.p.t === 'stallOffer'; }).pop();
ok(sellerPush && sellerPush.p.offerId === offerId && sellerPush.p.price === 300, '卖家收到议价请求');
ok(sellerPush.p.timeoutMs === 60000, '议价超时 60 秒');

let os4 = sess('buyer');
stalls.offer(os4, { reqId: req('odup'), stallId: A.id, itemId: offerEntry, price: 320 });
eq(find(os4, 'stallErr').code, 'E_OFFER_DUP', '同一商品不能有两条待回应议价');

/* 卖家拒绝 */
let rs = sess('seller');
stalls.rejectOffer(rs, { reqId: req('rej'), stallId: A.id, offerId: offerId });
let rack = find(rs, 'stallAck');
ok(rack && rack.ok && rack.op === 'offerReject', '卖家拒绝议价');
let bres = pushes.filter(function (x) { return x.pid === 'buyer' && x.p.t === 'stallOfferResult'; }).pop();
ok(bres && bres.p.status === 'rejected', '买家收到拒绝结果');
eq(store.stallOf(A.id).items.find(function (e) { return e.id === offerEntry; }).status, 'active', '拒绝后商品仍在售');

/* 60 秒超时 */
let os5 = sess('buyer');
stalls.offer(os5, { reqId: req('o2'), stallId: A.id, itemId: offerEntry, price: 300 });
const offer2 = find(os5, 'stallAck').offer.id;
stalls.tick(Date.now() + OFFER_TIMEOUT_MS + 1000);
eq(store.stallOf(A.id).offers.find(function (o) { return o.id === offer2; }).status, 'expired', '议价 60 秒超时');
bres = pushes.filter(function (x) { return x.pid === 'buyer' && x.p.t === 'stallOfferResult'; }).pop();
ok(bres && bres.p.status === 'expired', '买家收到超时通知');

/* 卖家接受：按出价成交，5% 税与托管交割沿用原逻辑 */
const goldBuyer = gold('buyer', hall);
const goldSeller = gold('seller', hall);
let os6 = sess('buyer');
stalls.offer(os6, { reqId: req('o3'), stallId: A.id, itemId: offerEntry, price: 400 });
const offer3 = find(os6, 'stallAck').offer.id;
let as1 = sess('seller');
stalls.acceptOffer(as1, { reqId: req('acc'), stallId: A.id, offerId: offer3 });
let aack = find(as1, 'stallAck');
ok(aack && aack.ok && aack.op === 'offerAccept', '卖家接受议价');
eq(aack.price, 400, '按出价成交');
eq(gold('buyer', hall), goldBuyer - 400, '买家按出价扣款');
eq(gold('seller', hall), goldSeller + 380, '卖家实收 380（5% 税）');
eq(aack.tax, 20, '成交税 20');
const soldEntry = store.stallOf(A.id).items.find(function (e) { return e.id === offerEntry; });
eq(soldEntry.status, 'sold', '议价成交后商品 sold');
eq(soldEntry.buyerPid, 'buyer', '记录买家');
ok(String(soldEntry.delivery && soldEntry.delivery.channel) === 'bag', '装备走背包交割');
eq(store.stallOf(A.id).offers.find(function (o) { return o.id === offer3; }).status, 'accepted', '议价状态 accepted');
ok(!hall.social.locks.has(hall.social.lockKey('seller', equip.uid)), '成交后释放托管锁');
ok(store.walletTxOf('buyer', 10).some(function (t) { return t.type === 'stall_buy' && t.gold === -400; }), '买家钱包流水');
ok(store.walletTxOf('seller', 10).some(function (t) { return t.type === 'stall_sale' && t.gold === 380; }), '卖家钱包流水');
ok(store.walletTxOf('__stall_sink__', 10).some(function (t) { return t.type === 'stall_tax' && t.gold === 20; }), '税费入税金流水');
const buyPush = pushes.filter(function (x) { return x.pid === 'buyer' && x.p.t === 'stallBuyAck'; }).pop();
ok(buyPush && buyPush.p.price === 400 && buyPush.p.via === 'offer', '买家收到议价成交通知');

/* 次数限制：同一买家同一商品最多 3 次 */
const ore = addItem('seller', A.id, { kind: 'potion', itemId: 1, count: 1, price: 500 });
const limitEntry = ore.ack.entry.id;
for (let i = 0; i < OFFER_PER_ENTRY; i++) {
  const so = sess('buyer2');
  stalls.offer(so, { reqId: req('lim' + i), stallId: A.id, itemId: limitEntry, price: 300 + i });
  const ak = find(so, 'stallAck');
  ok(ak && ak.ok, '第 ' + (i + 1) + ' 次议价成功');
  const rj = sess('seller');
  stalls.rejectOffer(rj, { reqId: req('limr' + i), stallId: A.id, offerId: ak.offer.id });
}
const so4 = sess('buyer2');
stalls.offer(so4, { reqId: req('limx'), stallId: A.id, itemId: limitEntry, price: 301 });
eq(find(so4, 'stallErr').code, 'E_OFFER_LIMIT', '超过议价次数拒绝');

/* 余额不足时接受失败，不产生半成交 */
profile('poor', 10);
const poorItem = addItem('seller', A.id, { kind: 'potion', itemId: 1, count: 1, price: 200 });
let pops = sess('poor');
stalls.offer(pops, { reqId: req('poorOffer'), stallId: A.id, itemId: poorItem.ack.entry.id, price: 120 });
const poorOffer = find(pops, 'stallAck').offer.id;
let pas = sess('seller');
stalls.acceptOffer(pas, { reqId: req('poorAcc'), stallId: A.id, offerId: poorOffer });
eq(find(pas, 'stallErr').code, 'E_BALANCE', '买家余额不足，接受失败');
eq(store.stallOf(A.id).items.find(function (e) { return e.id === poorItem.ack.entry.id; }).status, 'active', '失败后商品保持在售');
eq(store.stallOf(A.id).offers.find(function (o) { return o.id === poorOffer; }).status, 'failed', '议价标记失败');

/* ---------- 3. 批量上架：合并 / 逐件 / 防复制 / 裁剪 ---------- */
profile('seller3', 100000);
const C = openStall('seller3', { name: '批量摊', stacks: { 'potion:1': 20, 'forge:1': 10 } });
hall.keys.add('seller3', 2, 5);
const eq1 = newItem('seller3', 0);
const eq2 = newItem('seller3', 1);
let bs = sess('seller3');
stalls.addBatch(bs, {
  reqId: req('batch'), stallId: C.id, priceMode: 'multiplier', multiplier: 1, mergeSame: true,
  items: [
    { kind: 'potion', itemId: 1, count: 5, base: 500 },
    { kind: 'potion', itemId: 1, count: 7, base: 500 },
    { kind: 'potion', itemId: 1, count: 999, base: 500 },
    { kind: 'forge', itemId: 1, count: 4, base: 400 },
    { kind: 'key', itemId: 2, count: 9, base: 800 },
    { kind: 'equip', uid: eq1.uid, base: 400 },
    { kind: 'equip', uid: eq1.uid, base: 400 }
  ]
});
let back = find(bs, 'stallAck');
ok(back && back.ok && back.op === 'addBatch', '批量上架成功');
eq(back.addedCount, 4, '同类合并后 4 条（药水 / 材料 / 钥匙 / 装备）');
ok(back.clipped >= 2, '超量条目被裁剪');
ok(back.skipped.some(function (s) { return s.code === 'E_ITEM_LOCKED'; }), '同一装备重复提交被跳过');
const potionRow = back.added.find(function (e) { return e.kind === 'potion'; });
eq(potionRow.count, 20, '药水按真实可用数量裁剪到 20');
eq(potionRow.price, 500, '倍率模式价格 = 基准 × 1');
eq(store.profile('seller3').stallStacks['potion:1'] || 0, 0, '药水托管账本扣净');
eq(store.profile('seller3').stallStacks['forge:1'], 6, '材料剩余 6');
const keyRow = back.added.find(function (e) { return e.kind === 'key'; });
eq(keyRow.count, 5, '钥匙按服务端账本裁剪到 5');
eq(hall.keys.state('seller3').keys[2], 0, '钥匙账本扣净');
eq(inventory.snapshot('seller3').items.some(function (x) { return String(x.uid) === String(eq1.uid); }), false, '批量上架的装备已移出背包');
ok(items.isEscrowedOrigin('seller3', String(eq1.uid)), '装备写入托管索引');
eq(store.stallOf(C.id).items.filter(function (e) { return e.kind === 'equip' && e.originUid === String(eq1.uid); }).length, 1, '同一装备只上架一次');

/* 再提交同一装备：直接跳过，不复制 */
let bs2 = sess('seller3');
stalls.addBatch(bs2, {
  reqId: req('batch2'), stallId: C.id, priceMode: 'unit', unitPrice: 100,
  items: [{ kind: 'equip', uid: eq1.uid }, { kind: 'forge', itemId: 1, count: 2 }]
});
back = find(bs2, 'stallAck');
ok(back && back.ok, '第二次批量上架成功（部分跳过）');
eq(back.addedCount, 1, '只上架 1 条材料');
eq(back.skipped[0].code, 'E_ITEM_LOCKED', '已托管装备被跳过');
eq(back.added[0].count, 2, '材料数量 2');
eq(back.added[0].price, 200, '单价模式按件计价 100 × 2');
eq(store.profile('seller3').stallStacks['forge:1'], 4, '材料继续扣减到 4');
eq(store.stallOf(C.id).items.filter(function (e) { return e.kind === 'equip' && e.originUid === String(eq1.uid); }).length, 1, '重复提交不产生复制');

/* 逐件模式：mergeSame=false 时同类拆成多条；服务端逐件校验 */
profile('seller5', 100000);
player(hall, 'seller5');
const G = openStall('seller5', { name: '逐件摊', stacks: { 'forge:1': 4 } });
hall.keys.add('seller5', 1, 3);
let bs3 = sess('seller5');
stalls.addBatch(bs3, {
  reqId: req('batch3'), stallId: G.id, priceMode: 'unit', unitPrice: 50, mergeSame: false,
  items: [{ kind: 'forge', itemId: 1, count: 2 }, { kind: 'forge', itemId: 1, count: 99 }]
});
back = find(bs3, 'stallAck');
ok(back && back.ok, '逐件批量上架成功');
eq(back.addedCount, 2, '逐件模式不合并');
eq(back.added[0].price, 100, '第一条按单价 50 × 2');
eq(back.added[1].count, 2, '第二条按剩余 2 件裁剪');
eq(back.added[1].price, 100, '裁剪后重新按件计价');
eq(store.profile('seller5').stallStacks['forge:1'] || 0, 0, '材料全部托管');

/* 上架价格超上限时夹到品类上限，不产生离谱价格 */
let bs4 = sess('seller5');
stalls.addBatch(bs4, {
  reqId: req('batch4'), stallId: G.id, priceMode: 'multiplier', multiplier: 10,
  items: [{ kind: 'key', itemId: 1, count: 1, base: 999999 }]
});
back = find(bs4, 'stallAck');
ok(back && back.ok, '钥匙批量上架成功');
eq(back.added[0].price, 50000, '倍率价格被服务端夹到品类上限');
eq(hall.keys.state('seller5').keys[1], 2, '钥匙按服务端账本扣减');

/* 商品上限：超过 6 件时剩余条目跳过而不是越界 */
const fill = [];
for (let i = 0; i < 8; i++) fill.push({ kind: 'equip', uid: newItem('seller3', 2).uid, base: 300 });
let bs5 = sess('seller3');
stalls.addBatch(bs5, { reqId: req('batch5'), stallId: C.id, priceMode: 'multiplier', multiplier: 1, items: fill });
back = find(bs5, 'stallAck');
if (back && back.ok) {
  ok(store.stallOf(C.id).items.filter(function (e) { return e.status === 'active'; }).length <= MAX_ITEMS, '在售商品不超过上限');
  ok(back.skipped.some(function (s) { return s.code === 'E_ITEM_FULL'; }), '超出上限的条目被跳过');
}

/* ---------- 4. 离线摆摊时长 / 到点收摊 / 上线汇总 ---------- */
profile('owner4', 100000);
const D = openStall('owner4', { name: '长摊', durationMin: 240, stacks: { 'potion:3': 6 } });
const dmin = Math.round((store.stallOf(D.id).expireAt - Date.now()) / 60000);
near(dmin, 240, 1, '支持 4 小时营业时长');
let dadd = addItem('owner4', D.id, { kind: 'potion', itemId: 3, count: 3, price: 300 });
const retEntry = dadd.ack.entry.id;
const deq = newItem('owner4', 0);
dadd = addItem('owner4', D.id, { kind: 'equip', uid: deq.uid, price: 500 });
const retEquip = dadd.ack.entry.id;

/* 摊主离线（无会话）仍可被购买 */
profile('buyer4', 100000);
const offlineBuy = sess('buyer4');
stalls.buy(offlineBuy, { reqId: req('offbuy'), stallId: D.id, itemId: retEntry });
const oback = find(offlineBuy, 'stallBuyAck');
ok(oback && oback.ok, '摊主离线时仍可成交');
eq(gold('owner4', hall), 100285, '离线摊主实收 285（扣 5% 税）');

/* 到点自动收摊：栈商品退回可用账本，装备走邮件退回 */
store.stallOf(D.id).expireAt = Date.now() - 1;
stalls.tick(Date.now());
eq(store.stallOf(D.id).status, 'expired', '到点自动收摊');
eq(store.profile('owner4').stallStacks['potion:3'], 3, '未售药水退回背包账本');
const retMail = store.mailList('owner4').find(function (m) {
  return m.attach && (m.attach.items || []).some(function (it) { return it.kind === 'equip'; });
});
ok(!!retMail, '未售装备进入退回邮件');
const endedPush = pushes.filter(function (x) { return x.pid === 'owner4' && x.p.t === 'stallEnded'; }).pop();
ok(endedPush && endedPush.p.reason === 'expired', '摊主收到到期收摊推送');
ok(endedPush.p.returned >= 1, '推送包含退回件数');

/* 上线汇总：成交 + 退还，确认后不重复 */
const sum = stalls.summaryOnLogin('owner4');
ok(sum && sum.stallId === D.id, '上线可拉取摊位汇总');
eq(sum.reason, 'expired', '汇总标记到期收摊');
eq(sum.soldCount, 1, '汇总包含 1 笔成交');
eq(sum.sold[0].price, 300, '汇总成交价 300');
eq(sum.sold[0].net, 285, '汇总实收 285');
ok(sum.returnedCount >= 1, '汇总包含退还商品');
eq(store.stallOf(D.id).items.find(function (e) { return e.id === retEquip; }).status, 'returned', '装备已退回');
let ackS = sess('owner4');
stalls.ackSummary(ackS, { reqId: req('sumack'), stallId: D.id });
ok(find(ackS, 'stallSummaryAck'), '汇总确认回包');
eq(stalls.summaryOnLogin('owner4'), null, '确认后不再重复推送汇总');

/* 营业时长档位与下限 / 上限裁剪 */
eq(DURATION_OPTIONS.join(','), '30,120,240', '营业时长档位 30 分钟 / 2 小时 / 4 小时');
profile('dur', 100000);
const E = openStall('dur', { durationMin: 15 });
near(Math.round((store.stallOf(E.id).expireAt - Date.now()) / 60000), 30, 1, '低于下限按 30 分钟');
const es = sess('dur');
stalls.close(es, { reqId: req('durClose'), stallId: E.id });
const F = openStall('dur', { durationMin: 999 });
near(Math.round((store.stallOf(F.id).expireAt - Date.now()) / 60000), 240, 1, '超过上限按 240 分钟');
const me = stalls.me('dur');
eq(me.durations.join(','), '30,120,240', 'me 下发营业时长档位');
eq(me.offerTimeoutMs, OFFER_TIMEOUT_MS, 'me 下发议价超时');

console.log('stalls-p2.test.js ok assertions=' + n);
