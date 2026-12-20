/* p83：摆摊服务端单测（node mp/test/stalls.test.js）
   覆盖：托管移出背包 / 新 uid 交割 / 5% 税 / 幂等 / 下架与收摊退款 /
        背包满走邮件 / 邮箱满重试 / 超时收摊扣信誉 / 每日次数 / 信誉门槛 / 栈与钥匙 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-stall-'));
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
const { StallManager, MAX_ITEMS, MIN_PRICE } = require('../stalls');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + a + ' != ' + b); }
function ok(v, label) { n++; assert.ok(v, label); }

function makeHall() {
  const players = new Map();
  const hall = { players: players, wallet: new Wallet(), keys: new Keys(), social: null, mail: null, items: items, arena: null };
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

let hall = makeHall();
let stalls = new StallManager(hall, { notify: function () {} });
const pushes = [];
stalls.notifier = function (pid, p) { pushes.push({ pid: pid, p: p }); };
player(hall, 'seller'); player(hall, 'buyer');
profile('seller', 5000); profile('buyer', 100000);

/* ---------- 1. 开业：每日次数 / 信誉 / 地图位 ---------- */
const ss = sess('seller');
stalls.open(ss, { reqId: req('open'), name: '老王杂货', durationMin: 30, stacks: { 'potion:1': 10, 'forge:1': 50 } });
let ack = find(ss, 'stallAck');
ok(ack && ack.ok, '开业成功');
eq(ack.stall.status, 'open', '摊位营业中');
eq(ack.stall.items.length, 0, '初始无商品');
ok(ack.stall.x >= 0 && ack.stall.y >= 0, '摊位落在竞技场地图坐标');
eq(store.profile('seller').stallDayCount, 1, '每日开业次数 +1');
const stallId = ack.stall.id;
/* 摊主离线（无会话心跳）时摊位保留，直到营业时长到期 */
stalls.tick(Date.now() + 1000);
eq(store.stallOf(stallId).status, 'open', '摊主离线摊位保留');

/* ---------- 2. 上架栈商品：服务端记账，超量拒绝 ---------- */
const s2 = sess('seller');
stalls.add(s2, { reqId: req('add'), stallId: stallId, kind: 'potion', itemId: 1, count: 4, price: 300 });
ack = find(s2, 'stallAck');
ok(ack && ack.ok, '药水上架成功');
eq(store.profile('seller').stallStacks['potion:1'], 6, '上架后可用数量 10-4=6');
const potionEntryId = ack.entry.id;

const s3 = sess('seller');
stalls.add(s3, { reqId: req('add'), stallId: stallId, kind: 'potion', itemId: 1, count: 99, price: 300 });
let err = find(s3, 'stallErr');
eq(err && err.code, 'E_STACK_SHORT', '超过剩余数量拒绝上架');

/* ---------- 3. 上架装备：托管移出背包 + 锁 + 重复上架拒绝 ---------- */
const sellItem = newItem('seller', 0);
const s4 = sess('seller');
stalls.add(s4, { reqId: req('eq'), stallId: stallId, kind: 'equip', uid: sellItem.uid, price: 400 });
ack = find(s4, 'stallAck');
ok(ack && ack.ok, '装备上架成功');
eq(inventory.snapshot('seller').items.some(function (x) { return String(x.uid) === String(sellItem.uid); }), false, '装备已移出服务端背包');
ok(hall.social.locks.has(hall.social.lockKey('seller', sellItem.uid)), '装备写入交易锁');
const equipEntryId = ack.entry.id;

const s5 = sess('seller');
stalls.add(s5, { reqId: req('eq2'), stallId: stallId, kind: 'equip', uid: sellItem.uid, price: 400 });
err = find(s5, 'stallErr');
eq(err && err.code, 'E_ITEM_LOCKED', '同一件装备不能重复上架');

/* ---------- 4. 上架钥匙：走钥匙账本 ---------- */
hall.keys.add('seller', 2, 5);
const s6 = sess('seller');
stalls.add(s6, { reqId: req('key'), stallId: stallId, kind: 'key', itemId: 2, count: 2, price: 800 });
ack = find(s6, 'stallAck');
ok(ack && ack.ok, '钥匙上架成功');
eq(hall.keys.state('seller').keys[2], 3, '钥匙账本扣减 5-2=3');

/* ---------- 5. 购买：钱包 / 5% 税 / 新 uid / 幂等 ---------- */
const bs = sess('buyer');
const bid = req('buy');
stalls.buy(bs, { reqId: bid, stallId: stallId, itemId: equipEntryId });
let back = find(bs, 'stallBuyAck');
ok(back && back.ok, '购买装备成功');
eq(gold('buyer', hall), 99600, '买家扣 400');
eq(gold('seller', hall), 5380, '卖家实收 380（5% 税）');
eq(store.profile('seller').stallTotals, undefined, '不污染档案');
eq(store.stallOf(stallId).totals.tax, 20, '摊位记账税 20');
ok(back.channel === 'bag' && back.item && back.item.tplId === sellItem.tplId, '买家回包携带装备快照');
ok(String(back.item.uid) !== String(sellItem.uid), '交割使用新 uid');
ok(back.item.uid >= items.UID_BASE, '新 uid 进入 9 亿段');
eq(store.stallOf(stallId).items.find(x => x.id === equipEntryId).status, 'sold', '商品状态 sold');
const soldPush = pushes.filter(x => x.pid === 'seller' && x.p.t === 'stallSold').pop();
ok(soldPush && soldPush.p.net === 380, '摊主收到成交通知与实收');
ok(store.walletTxOf('seller', 5).some(t => t.type === 'stall_sale' && t.gold === 380), '卖家钱包流水 stall_sale');
ok(store.walletTxOf('buyer', 5).some(t => t.type === 'stall_buy' && t.gold === -400), '买家钱包流水 stall_buy');

const bs2 = sess('buyer');
stalls.buy(bs2, { reqId: bid, stallId: stallId, itemId: potionEntryId });
err = find(bs2, 'stallErr');
eq(err && err.code, 'E_REQ_DUP', '重复 reqId 幂等拒绝');

/* ---------- 6. 购买药水：栈商品按 loot 交割 ---------- */
const bs3 = sess('buyer');
stalls.buy(bs3, { reqId: req('buy2'), stallId: stallId, itemId: potionEntryId });
back = find(bs3, 'stallBuyAck');
ok(back && back.ok, '购买药水成功');
eq(gold('buyer', hall), 99300, '买家再扣 300');
eq(gold('seller', hall), 5665, '卖家再收 285');
const potionLoot = find(hall.players.get('buyer'), 'loot');
eq(potionLoot.items[0].kind, 'potion', '药水走 loot');
eq(potionLoot.items[0].count, 4, '数量 4');

/* ---------- 7. 背包满：装备改走邮件 ---------- */
const buyer2 = 'buyer2';
player(hall, buyer2);
profile(buyer2, 100000);
for (let i = 0; i < 240; i++) inventory.createShopItem(buyer2, 1);
const item2 = newItem('seller', 1);
const s7 = sess('seller');
stalls.add(s7, { reqId: req('eq3'), stallId: stallId, kind: 'equip', uid: item2.uid, price: 500 });
ack = find(s7, 'stallAck');
ok(ack && ack.ok, '第二件装备上架');
const s8 = sess(buyer2);
stalls.buy(s8, { reqId: req('buy3'), stallId: stallId, itemId: ack.entry.id });
back = find(s8, 'stallBuyAck');
ok(back && back.ok && back.channel === 'mail', '背包满时走邮件交割');
eq(store.mailList(buyer2).length, 1, '买家邮箱收到成交邮件');
eq(store.mailList(buyer2)[0].attach.items[0].kind, 'equip', '邮件附件为装备快照');

/* ---------- 8. 每日次数：第 4 次开业被拒 ---------- */
const s9 = sess('seller');
stalls.close(s9, { reqId: req('close'), stallId: stallId });
ack = find(s9, 'stallAck');
ok(ack && ack.ok, '手动收摊成功');
eq(store.stallOf(stallId).status, 'closed', '摊位状态 closed');
ok(store.mailList('seller').length >= 2, '退回商品进入邮箱');
eq(store.profile('seller').stallStacks['potion:1'], 6, '未售出的 6 瓶药水回到可用账本');
eq(hall.keys.state('seller').keys[2], 3, '钥匙先随退回邮件暂存，领取前不入账');
const keyMail = store.mailList('seller').find(function (m) { return m.attach && (m.attach.items || []).some(function (it) { return it.kind === 'key'; }); });
ok(!!keyMail, '未售出的钥匙进入退回邮件');
const claimed = hall.mail.claim('seller', keyMail.id);
ok(claimed.ok, '领取钥匙退回邮件');
eq(hall.keys.state('seller').keys[2], 5, '领取后钥匙回到钥匙账本且不双发');

for (let i = 0; i < 2; i++) {
  const sx = sess('seller');
  stalls.open(sx, { reqId: req('openx'), stacks: {} });
  ok(find(sx, 'stallAck'), '第 ' + (i + 2) + ' 次开业成功');
  const sl = store.stallsAll().find(function (x) { return x.ownerPid === 'seller' && x.status === 'open'; });
  if (sl) stalls.close(sx, { reqId: req('closex'), stallId: sl.id });
}
const s10 = sess('seller');
stalls.open(s10, { reqId: req('open4'), stacks: {} });
err = find(s10, 'stallErr');
eq(err && err.code, 'E_DAY', '每日 3 次用完后拒绝开业');

/* ---------- 9. 信誉门槛 ---------- */
profile('lowrep', 1000, 10);
player(hall, 'lowrep');
const s11 = sess('lowrep');
stalls.open(s11, { reqId: req('openrep'), stacks: {} });
err = find(s11, 'stallErr');
eq(err && err.code, 'E_REP', '信誉不足拒绝开业');

/* ---------- 10. 超时收摊：扣信誉 + 商品退回 ---------- */
profile('expire', 1000, 60);
player(hall, 'expire');
const s12 = sess('expire');
stalls.open(s12, { reqId: req('openExp'), stacks: { 'potion:2': 3 } });
ack = find(s12, 'stallAck');
const expStall = ack.stall.id;
const s13 = sess('expire');
stalls.add(s13, { reqId: req('expAdd'), stallId: expStall, kind: 'potion', itemId: 2, count: 3, price: 500 });
store.stallOf(expStall).expireAt = Date.now() - 1;
stalls.tick(Date.now());
eq(store.stallOf(expStall).status, 'expired', '超时自动收摊');
eq(store.profile('expire').stallRep, 55, '超时扣 5 信誉');
eq(store.profile('expire').stallStacks['potion:2'], 3, '超时退回栈商品');
const ended = pushes.filter(x => x.pid === 'expire' && x.p.t === 'stallEnded').pop();
ok(ended && ended.p.reason === 'expired', '摊主收到超时收摊通知');

/* ---------- 11. 邮箱满：退回标记 pending，腾空后重试成功 ---------- */
profile('mailfull', 1000, 60);
player(hall, 'mailfull');
const s14 = sess('mailfull');
stalls.open(s14, { reqId: req('openMf'), stacks: { 'potion:3': 2 } });
ack = find(s14, 'stallAck');
const mfStall = ack.stall.id;
const s15 = sess('mailfull');
stalls.add(s15, { reqId: req('mfAdd'), stallId: mfStall, kind: 'potion', itemId: 3, count: 2, price: 500 });
/* 填满邮箱 */
for (let i = 0; i < 50; i++) {
  store.mailAdd('mailfull', { kind: 'system', title: '填充 ' + i, body: '', attach: null });
}
const s16 = sess('mailfull');
stalls.close(s16, { reqId: req('mfClose'), stallId: mfStall });
ack = find(s16, 'stallAck');
ok(ack && ack.ok && ack.pending, '邮箱满时收摊标记 pending');
const mfEntry = store.stallOf(mfStall).items[0];
ok(mfEntry.returnPending, '商品标记 returnPending');
/* 腾空一封邮件后到点重试 */
store.mailDelete('mailfull', [store.mailList('mailfull')[0].id]);
mfEntry.nextReturnAt = Date.now() - 1;
stalls.tick(Date.now());
eq(store.stallOf(mfStall).items[0].status, 'returned', '邮箱腾空后自动退回');
eq(store.profile('mailfull').stallStacks['potion:3'], 2, '退回后栈账本恢复');

/* ---------- 12. 价格区间与自己的商品 ---------- */
profile('price', 1000, 60);
player(hall, 'price');
const s17 = sess('price');
stalls.open(s17, { reqId: req('openP'), stacks: { 'potion:0': 2 } });
ack = find(s17, 'stallAck');
const pStall = ack.stall.id;
const s18 = sess('price');
stalls.add(s18, { reqId: req('low'), stallId: pStall, kind: 'potion', itemId: 0, count: 1, price: MIN_PRICE - 1 });
err = find(s18, 'stallErr');
eq(err && err.code, 'E_PRICE_RANGE', '低于最低价拒绝');
const s19 = sess('price');
stalls.add(s19, { reqId: req('okp'), stallId: pStall, kind: 'potion', itemId: 0, count: 1, price: 20 });
ack = find(s19, 'stallAck');
const s20 = sess('price');
stalls.buy(s20, { reqId: req('self'), stallId: pStall, itemId: ack.entry.id });
err = find(s20, 'stallErr');
eq(err && err.code, 'E_SELF_BUY', '不能购买自己的商品');

/* ---------- 13. 商品上限 ---------- */
profile('full', 1000, 60);
player(hall, 'full');
const s21 = sess('full');
stalls.open(s21, { reqId: req('openF'), stacks: { 'potion:0': 99 } });
ack = find(s21, 'stallAck');
const fStall = ack.stall.id;
for (let i = 0; i < MAX_ITEMS; i++) {
  const sx = sess('full');
  stalls.add(sx, { reqId: req('fadd' + i), stallId: fStall, kind: 'potion', itemId: 0, count: 1, price: 20 });
  ok(find(sx, 'stallAck'), '上架第 ' + (i + 1) + ' 件');
}
const s22 = sess('full');
stalls.add(s22, { reqId: req('faddX'), stallId: fStall, kind: 'potion', itemId: 0, count: 1, price: 20 });
err = find(s22, 'stallErr');
eq(err && err.code, 'E_ITEM_FULL', '超过同时商品上限拒绝');

/* ---------- 14. 重启恢复：在售摊位重新加锁，过期自动收摊 ---------- */
profile('reboot', 1000, 60);
player(hall, 'reboot');
const s23 = sess('reboot');
stalls.open(s23, { reqId: req('openR'), stacks: {} });
ack = find(s23, 'stallAck');
const rItem = newItem('reboot', 2);
const s24 = sess('reboot');
stalls.add(s24, { reqId: req('rAdd'), stallId: ack.stall.id, kind: 'equip', uid: rItem.uid, price: 400 });
ok(find(s24, 'stallAck'), '恢复用装备上架');
store.flush();
store.stallOf(ack.stall.id).expireAt = Date.now() - 5;
store.flush();
const stalls2 = new StallManager(hall, { notify: function () {} });
stalls2.recover();
eq(store.stallOf(ack.stall.id).status, 'expired', '重启后过期摊位收摊');
ok(store.mailList('reboot').length >= 1, '重启后退回邮件已生成');

console.log('stalls.test.js ok assertions=' + n);
