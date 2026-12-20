/* p91：摆摊堆叠账本防刷
   - 客户端 syncStacks 不能再把服务端档案覆盖成任意大
   - 上架冻结、成交扣减、撤销返还；可用量只能被服务端发放增加
   - 迁移只发生一次：有历史 stallStacks 时以历史为准，没有时才接受一次客户端上报
   运行：node mp/test/p91-stacks.test.js */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p91-stack-'));
process.env.QM_DATA_DIR = tmp;
process.env.QM_GAME_DATA = path.join(__dirname, '..', '..', 'game', 'data');

const store = require('../store');
store.load();
const items = require('../items');
const stacks = require('../stacks');
const { Wallet } = require('../wallet');
const { Mail } = require('../mail');
const { Keys } = require('../keys');
const { Social } = require('../social');
const { StallManager } = require('../stalls');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }
function req(tag) { return tag + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e6); }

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
function profile(pid, gold) {
  store.updateProfile(pid, {
    name: pid, level: 20, maxFloor: 20, levelVersion: 1, starterExpGranted: true,
    walletImportedAt: Date.now(), walletVersion: 1, gold: gold || 0, stallRep: 60
  });
}
function avail(pid, kind, id) { return stacks.available(pid, kind, id); }
function frozen(pid, kind, id) { return stacks.frozen(pid, kind, id); }

const hall = makeHall();
const stalls = new StallManager(hall, { notify: function () {} });
player(hall, 'cheat'); player(hall, 'buyer'); player(hall, 'seed');
profile('cheat', 5000); profile('buyer', 100000); profile('seed', 5000);

/* ---------- 1. 首次迁移：只接受一次客户端上报 ---------- */
let s = sess('cheat');
stalls.open(s, { reqId: req('open1'), stacks: { 'potion:0': 8, 'scroll:1': 2, 'forge:1': 5 } });
let ack = find(s, 'stallAck');
ok(ack && ack.ok, '首次开业成功');
let stallId = ack.stall.id;
eq(avail('cheat', 'potion', 0), 8, '迁移后药水可用 8');
eq(avail('cheat', 'scroll', 1), 2, '迁移后卷轴可用 2');
eq(avail('cheat', 'forge', 1), 5, '迁移后精铁可用 5');
eq(store.profile('cheat').stallStacks['potion:0'], 8, '旧 stallStacks 镜像同步');

/* ---------- 2. 再次开业时伪造超大数量：不生效 ---------- */
let s2 = sess('cheat');
stalls.close(s2, { reqId: req('close1'), stallId: stallId });
ok(find(s2, 'stallAck') && find(s2, 'stallAck').ok, '第一次收摊成功');

let s3 = sess('cheat');
stalls.open(s3, { reqId: req('open2'), stacks: { 'potion:0': 999999, 'scroll:1': 999999, 'forge:1': 999999 } });
ack = find(s3, 'stallAck');
ok(ack && ack.ok, '第二次开业成功');
stallId = ack.stall.id;
eq(avail('cheat', 'potion', 0), 8, '伪造上报不能增加药水');
eq(avail('cheat', 'scroll', 1), 2, '伪造上报不能增加卷轴');
eq(avail('cheat', 'forge', 1), 5, '伪造上报不能增加精铁');

/* ---------- 3. syncStacks 只减不增 ---------- */
let r = stacks.syncClient('cheat', { 'potion:0': 999, 'scroll:1': 2 });
eq(avail('cheat', 'potion', 0), 8, '上报变大被忽略');
r = stacks.syncClient('cheat', { 'potion:0': 3, 'scroll:1': 0 });
eq(avail('cheat', 'potion', 0), 3, '上报变小生效（同步本地消耗）');
eq(avail('cheat', 'scroll', 1), 0, '卷轴可降到 0');
eq(Object.keys(r.lowered).length, 2, '返回被调低的 key 便于审计');

/* ---------- 4. 上架冻结 + 超量拒绝 ---------- */
let s4 = sess('cheat');
stalls.add(s4, { reqId: req('add1'), stallId: stallId, kind: 'potion', itemId: 0, count: 2, price: 30 });
ack = find(s4, 'stallAck');
ok(ack && ack.ok, '上架 2 瓶成功');
const entryId = ack.entry.id;
eq(avail('cheat', 'potion', 0), 1, '上架后可用 3-2=1');
eq(frozen('cheat', 'potion', 0), 2, '上架后冻结 2');

let s5 = sess('cheat');
stalls.add(s5, { reqId: req('add2'), stallId: stallId, kind: 'potion', itemId: 0, count: 2, price: 30 });
let err = find(s5, 'stallErr');
eq(err && err.code, 'E_STACK_SHORT', '可用不足时不能重复上架');

/* ---------- 5. 成交：卖家冻结扣减，买家账本入账 ---------- */
eq(avail('buyer', 'potion', 0), 0, '买家初始药水 0');
let bs = sess('buyer');
stalls.buy(bs, { reqId: req('buy1'), stallId: stallId, itemId: entryId });
let back = find(bs, 'stallBuyAck');
ok(back && back.ok, '买家成交成功');
eq(frozen('cheat', 'potion', 0), 0, '成交后卖家冻结量清零');
eq(avail('cheat', 'potion', 0), 1, '成交不会把冻结量退回卖家');
eq(avail('buyer', 'potion', 0), 2, '买家服务端账本 +2');
ok(store.walletTxOf('buyer', 5).some(t => t.type === 'stall_buy' && t.gold === -30), '买家扣款流水正确');

/* ---------- 6. 撤销返还：冻结回到可用 ---------- */
let s6 = sess('cheat');
stalls.remove(s6, { reqId: req('rm1'), stallId: stallId, itemId: 'no-such' });
eq(find(s6, 'stallErr') && find(s6, 'stallErr').code, 'E_ITEM_NOT_FOUND', '不存在商品不能撤销');

let s7 = sess('cheat');
stalls.add(s7, { reqId: req('add3'), stallId: stallId, kind: 'potion', itemId: 0, count: 1, price: 30 });
ack = find(s7, 'stallAck');
ok(ack && ack.ok, '再上架 1 瓶');
eq(frozen('cheat', 'potion', 0), 1, '冻结 1');
eq(avail('cheat', 'potion', 0), 0, '可用 0');
let s8 = sess('cheat');
stalls.remove(s8, { reqId: req('rm2'), stallId: stallId, itemId: ack.entry.id });
eq(avail('cheat', 'potion', 0), 1, '撤销后冻结退回可用');
eq(frozen('cheat', 'potion', 0), 0, '撤销后冻结清零');
const returnMail = store.mailList('cheat').find(function (m) {
  return m.attach && (m.attach.items || []).some(function (it) { return it.kind === 'potion' && it.granted; });
});
ok(!!returnMail, '退回邮件附件标记 granted，领取不会双发');
const beforeClaim = avail('cheat', 'potion', 0);
hall.mail.claim('cheat', returnMail.id);
eq(avail('cheat', 'potion', 0), beforeClaim, '领取退回邮件不重复入账');

/* ---------- 7. 收摊后再次开业：数量仍不能凭空增加 ---------- */
let s9 = sess('cheat');
stalls.close(s9, { reqId: req('close2'), stallId: stallId });
let s10 = sess('cheat');
stalls.open(s10, { reqId: req('open3'), stacks: { 'potion:0': 999 } });
ack = find(s10, 'stallAck');
ok(ack && ack.ok, '第三次开业成功（每日上限内）');
eq(avail('cheat', 'potion', 0), 1, '开业上报 999 仍以账本 1 为准');
eq(store.profile('cheat').stallStacks['potion:0'], 1, 'stallStacks 镜像仍为 1');

/* ---------- 8. 历史 stallStacks 优先于客户端上报 ---------- */
store.updateProfile('seed', { stallStacks: { 'potion:1': 2 } });
let ss = sess('seed');
stalls.open(ss, { reqId: req('seedOpen'), stacks: { 'potion:1': 999 } });
ack = find(ss, 'stallAck');
ok(ack && ack.ok, 'seed 开业成功');
eq(avail('seed', 'potion', 1), 2, '迁移以历史服务端账本为准，不信任伪造上报');
let ss2 = sess('seed');
stalls.add(ss2, { reqId: req('seedAdd'), stallId: ack.stall.id, kind: 'potion', itemId: 1, count: 3, price: 30 });
err = find(ss2, 'stallErr');
eq(err && err.code, 'E_STACK_SHORT', '超过历史账本数量上架被拒');

/* ---------- 9. 底层 API 边界 ---------- */
const fz = stacks.freeze('cheat', 'forge', 1, 999);
ok(!fz.ok && fz.code === 'E_STACK_SHORT', 'freeze 不能超过可用量');
eq(stacks.settle('cheat', 'forge', 1, 999), 0, '没有冻结量时 settle 不产生负数');
eq(stacks.release('cheat', 'forge', 1, 999), 0, '没有冻结量时 release 不凭空增加');
const before = avail('cheat', 'forge', 1);
stacks.syncClient('cheat', { 'forge:1': 999 });
eq(avail('cheat', 'forge', 1), before, 'syncClient 永远不能增加');

console.log('p91-stacks.test PASS · assertions=' + n);
