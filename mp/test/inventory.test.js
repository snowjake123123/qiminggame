/* p61.1：服务端装备账本单测（node mp/test/inventory.test.js）
   覆盖 P61-1：买→刷新仍在 / 买→卖回收 / 防复制 / 重启后仍在 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-inv-'));
process.env.QM_DATA_DIR = tmp;

let store = require('../store');
store.load();
const inventory = require('../inventory');

const PID = 'p_inv_test';
let n = 0;
function eq(actual, expected, label) {
  n++;
  assert.strictEqual(actual, expected, label + ' -> ' + actual + ' != ' + expected);
}

/* 1. 商店购买：服务端立即生成 uid 并落盘 */
const bought = [];
for (let i = 0; i < 6; i++) {
  const it = inventory.createShopItem(PID, 100 + i);
  assert(it && it.uid, '购买应返回带 uid 的装备');
  bought.push(it);
}
eq(new Set(bought.map(function (x) { return x.uid; })).size, 6, '6 件装备 uid 唯一');
eq(inventory.snapshot(PID).count, 6, '购买后账本 6 件');

/* 2. 客户端上报强化 / 词条 / 穿戴槽位 */
const first = bought[0];
inventory.merge(PID, [{
  uid: first.uid, tplId: first.tplId, enh: 7,
  stats: { hp: 120, atkMin: 10, atkMax: 16, defMin: 3, defMax: 5, spd: 2, crit: 4, luk: 1 },
  affixes: [{ id: 'atkPct', v: 8 }], slot: 'weapon'
}], []);
const snap1 = inventory.snapshot(PID);
const saved = snap1.items.find(function (x) { return x.uid === first.uid; });
eq(saved.enh, 7, '强化等级已写入');
eq(saved.affixes.length, 1, '词条已写入');
eq(saved.slot, 'weapon', '穿戴槽位已写入');

/* 3. 防复制：同一 uid 重复上报仍然只有一件 */
inventory.merge(PID, [{ uid: first.uid, tplId: first.tplId, enh: 7, stats: saved.stats, affixes: saved.affixes, slot: 'weapon' }], []);
eq(inventory.snapshot(PID).count, 6, '重复上报不复制装备');

/* 4. 买→卖回收：显式 removed 后账本删除 */
inventory.merge(PID, [], [bought[5].uid]);
eq(inventory.snapshot(PID).count, 5, '熔炼/出售后账本减一');

/* 5. 模拟重启：重新加载 store 与 inventory，装备仍在 */
store.flush();
delete require.cache[require.resolve('../store')];
delete require.cache[require.resolve('../inventory')];
store = require('../store');
store.load();
const inventory2 = require('../inventory');
const snap2 = inventory2.snapshot(PID);
eq(snap2.count, 5, '重启后装备仍在');
const after = snap2.items.find(function (x) { return x.uid === first.uid; });
eq(after && after.enh, 7, '重启后强化等级保留');
eq(after && after.slot, 'weapon', '重启后穿戴槽位保留');

/* 6. 旧客户端档案迁移：首次 hello 并入服务端账本 */
inventory2.importCard('p_legacy', {
  items: [{ uid: 501, tplId: 201, enh: 2, stats: { hp: 30 }, affixes: [] }],
  gear: [{ uid: 502, slot: 'armor', tplId: 202, enh: 0, stats: { defMin: 4 }, affixes: [] }]
});
const legacy = inventory2.snapshot('p_legacy');
eq(legacy.count, 2, '旧档案迁移 2 件');
eq(legacy.items.find(function (x) { return String(x.uid) === '502'; }).slot, 'armor', '旧档案穿戴槽位迁移');

/* 7. 交易转移：老 uid 删除、新 uid 落盘 */
inventory2.move(PID, 'p_other', [bought[0].uid], [{ uid: 't-new-1', tplId: 300, enh: 0, stats: null, affixes: [], slot: '' }]);
eq(inventory2.snapshot(PID).count, 4, '交易后原账号减少一件');
eq(inventory2.snapshot('p_other').count, 1, '交易后对方账本增加一件');

/* 8. 非法模板 / 空 uid 拒绝写入 */
inventory2.merge(PID, [{ uid: '', tplId: 999999 }, { uid: 'x-bad', tplId: 999999 }], []);
eq(inventory2.snapshot(PID).count, 4, '非法装备不写入');

store.flush();
console.log('inventory.test OK · ' + n + ' 项');
