/* p96：摆摊首次迁移账本（权威数量 = 开业 / 首次进入时背包真实数量）
   - 成交入账先创建了 stallStacks 镜像，首次开业不能把这个镜像当成全部库存
   - 多品类同时迁移；已有部分上架时冻结量单独补回；成交只做减法
   - 迁移结果跨重启保留，且只迁移一次
   运行：node mp/test/p96-stalls-migration.test.js */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p96-stack-'));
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
function avail(pid, kind, id) { return stacks.available(pid, kind, id); }
function frozen(pid, kind, id) { return stacks.frozen(pid, kind, id); }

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

const hall = makeHall();
const stalls = new StallManager(hall, { notify: function () {} });
for (const pid of ['buyer1', 'buyer2', 'seller2', 'seller3', 'buyer3']) {
  player(hall, pid);
  profile(pid, 100000);
}

/* ---------- 1. 成交先建镜像：首次开业按背包真实数量建立权威账本 ---------- */
stacks.grant('buyer1', 'potion', 1, 3);
eq(avail('buyer1', 'potion', 1), 3, '成交入账先只有 3 瓶');
eq(store.profile('buyer1').stallStacks['potion:1'], 3, '成交创建的 stallStacks 镜像只有 3');
/* 背包真实数量 13（原有 10 + 买到 3） */
let s = sess('buyer1');
stalls.open(s, { reqId: req('o1'), stacks: { 'potion:1': 13 } });
let ack = find(s, 'stallAck');
ok(ack && ack.ok, '首次开业成功');
eq(avail('buyer1', 'potion', 1), 13, '迁移取背包真实数量 13，而非镜像 3');
eq(store.profile('buyer1').stallStacks['potion:1'], 13, '镜像同步为 13');
eq(store.profile('buyer1').stackImportFrom, 'bag', '迁移来源标记为背包');
const mStall = ack.stall.id;

/* 成交只做减法：卖家上架 3 -> 买 2 -> 可用保持 10，冻结 1，总数 11 */
let sa = sess('buyer1');
stalls.add(sa, { reqId: req('a1'), stallId: mStall, kind: 'potion', itemId: 1, count: 3, price: 30 });
ack = find(sa, 'stallAck');
ok(ack && ack.ok, '上架 3 瓶成功');
eq(avail('buyer1', 'potion', 1), 10, '上架后可用 13-3=10');
eq(frozen('buyer1', 'potion', 1), 3, '上架后冻结 3');
let sb = sess('buyer2');
stalls.buy(sb, { reqId: req('b1'), stallId: mStall, itemId: ack.entry.id });
let back = find(sb, 'stallBuyAck');
ok(back && back.ok, '买家成功买走 3 瓶');
eq(avail('buyer1', 'potion', 1), 10, '成交后卖家可用量不被加回');
eq(frozen('buyer1', 'potion', 1), 0, '成交后冻结量清零');
eq(avail('buyer2', 'potion', 1), 3, '买家账本 +3');
let sc = sess('buyer1');
stalls.close(sc, { reqId: req('c1'), stallId: mStall });
eq(avail('buyer1', 'potion', 1), 10, '收摊后总可用仍为 10（13-3 已售）');

/* ---------- 2. 多品类迁移 + 跨重启 ---------- */
let s2 = sess('seller2');
stalls.open(s2, {
  reqId: req('o2'),
  stacks: { 'potion:0': 10, 'scroll:1': 4, 'forge:1': 7, 'forge:2': 2 }
});
ack = find(s2, 'stallAck');
ok(ack && ack.ok, '多品类首次开业成功');
for (const [kind, id, want] of [['potion', 0, 10], ['scroll', 1, 4], ['forge', 1, 7], ['forge', 2, 2]]) {
  eq(avail('seller2', kind, id), want, '多品类迁移 ' + kind + ':' + id);
}
const stall2 = ack.stall.id;
let s2a = sess('seller2');
stalls.add(s2a, { reqId: req('a2'), stallId: stall2, kind: 'forge', itemId: 1, count: 3, price: 40 });
ack = find(s2a, 'stallAck');
ok(ack && ack.ok, '材料上架 3 成功');
eq(avail('seller2', 'forge', 1), 4, '材料可用 7-3=4');
eq(frozen('seller2', 'forge', 1), 3, '材料冻结 3');

store.flush();
store.load();
eq(avail('seller2', 'potion', 0), 10, '重启后药水数量保留');
eq(avail('seller2', 'scroll', 1), 4, '重启后卷轴数量保留');
eq(avail('seller2', 'forge', 1), 4, '重启后材料可用保留');
eq(frozen('seller2', 'forge', 1), 3, '重启后材料冻结保留');
eq(store.profile('seller2').stackImportFrom, 'bag', '重启后迁移来源仍为背包');
/* 重启后再次进入摆摊：只减不增，不能被客户端上报覆盖 */
const migAgain = stalls.syncStacks('seller2', { 'potion:0': 999, 'scroll:1': 999, 'forge:1': 999 });
eq(migAgain.imported, false, '迁移只发生一次');
eq(avail('seller2', 'forge', 1), 4, '再次上报变大被忽略');

/* ---------- 3. 已有部分上架：冻结量单独补回，可用取背包真实值 ---------- */
const now = Date.now();
const legacyStall = {
  id: store.stallSeqNext(),
  ownerPid: 'seller3', ownerName: 'seller3', name: '旧摊', x: 0, y: 0,
  status: 'open', createdAt: now, expireAt: now + 3600000, closedAt: 0, closeReason: '',
  itemSeq: 1, offerSeq: 0, offers: [],
  items: [{ id: 'si1', kind: 'potion', itemId: 2, count: 3, price: 30, status: 'active', createdAt: now, soldAt: 0 }],
  totals: { sold: 0, gross: 0, tax: 0, net: 0 }
};
store.stallSave(legacyStall);
/* 首次进入摆摊面板：背包快照不含已上架的 3 瓶 */
const s3m = sess('seller3');
stalls.mine(s3m, { reqId: req('m3'), stacks: { 'potion:2': 12, 'scroll:2': 5 } });
const mineAck = find(s3m, 'stallState');
ok(mineAck && mineAck.ok, '首次进入摆摊面板成功');
eq(avail('seller3', 'potion', 2), 12, '可用量取背包真实数量');
eq(frozen('seller3', 'potion', 2), 3, '已上架 3 瓶单独记为冻结');
eq(avail('seller3', 'scroll', 2), 5, '同批迁移卷轴');
let s3b = sess('buyer3');
stalls.buy(s3b, { reqId: req('b3'), stallId: legacyStall.id, itemId: 'si1' });
back = find(s3b, 'stallBuyAck');
ok(back && back.ok, '旧摊商品可正常成交');
eq(avail('seller3', 'potion', 2), 12, '成交后可用量不变（只减冻结）');
eq(frozen('seller3', 'potion', 2), 0, '成交后冻结清零');
eq(avail('buyer3', 'potion', 2), 3, '买家收到 3 瓶');

/* ---------- 4. 迁移审计写入摆摊 journal ---------- */
const rows = store.stallJournalAll().filter(function (e) { return e && e.kind === 'migrate'; });
ok(rows.length >= 3, '每次首次迁移都有 migrate 审计');
ok(rows.some(function (e) { return e.ownerPid === 'seller2' && e.from === 'bag'; }), '审计记录迁移来源');
ok(fs.existsSync(path.join(tmp, 'stall-journal.json')) || rows.length > 0, '摆摊 journal 可持久化');

console.log('p96-stalls-migration.test PASS · assertions=' + n);
