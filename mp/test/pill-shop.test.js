/* p72b：还魂丹服务端库存单测（node mp/test/pill-shop.test.js）
   覆盖：默认库存 / 报价与价格上限 / 购买入档持久化 / 上限拦截 / 钱包扣费流水 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-pill-'));
process.env.QM_DATA_DIR = tmp;
process.env.QM_REVIVE_PILL_PRICE = '800';
const store = require('../store');
store.load();
const { Wallet } = require('../wallet');
const pill = require('../pill-shop');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + a + ' != ' + b); }
function ok(v, label) { n++; assert.ok(v, label); }

const PID = 'p_pill_1';
/* 1. 默认库存与状态包 */
eq(pill.owned(PID), 1, '默认持有 1 颗（与 p68 首次进层一致）');
eq(pill.PRICE, 800, '价格可由环境变量配置');
const st = pill.stateOf(PID);
eq(st.t, 'reviveState', '状态包类型');
eq(st.name, '还魂丹', '名称');
eq(st.price.gold, 800, '下发价格');
eq(st.owned, 1, '下发持有数');
eq(st.max, 99, '下发上限');

/* 2. 报价 */
eq(pill.quote('potion', 1, 1), null, '其他商品不走本模块');
eq(pill.quote('revive', 2, 1), null, '错误 id 拒绝');
const q = pill.quote('revive', 1, 3);
eq(q.kind, 'revive', '报价 kind');
eq(q.count, 3, '报价数量');
eq(q.price.gold, 2400, '报价总价 = 单价 × 数量');
eq(pill.quote('revive', 1, 500).count, 99, '单次购买数量封顶 99');

/* 3. 购买入档 + 钱包扣费 */
store.updateProfile(PID, { gold: 5000 });
const wallet = new Wallet();
eq(wallet.state(PID).gold, 5000, '初始金币 5000');
let r = wallet.debit(PID, { gold: pill.PRICE }, 'shop', 'revive:1');
eq(r.ok, true, '钱包扣费成功');
eq(wallet.state(PID).gold, 4200, '扣费后余额 4200');
const add1 = pill.add(PID, 1);
eq(add1.ok, true, '入库成功');
eq(add1.owned, 2, '持有 2 颗');
eq(pill.owned(PID), 2, '库存落账号档案');
const tx = store.walletTxOf(PID, 5)[0];
eq(tx.type, 'shop', '钱包流水类型 shop');
eq(tx.refId, 'revive:1', '钱包流水 refId 可追溯');

/* 4. 购买多颗 */
const add2 = pill.add(PID, 3);
eq(add2.owned, 5, '一次购买 3 颗累计 5');

/* 5. 上限拦截 */
store.updateProfile(PID, { revive: 98 });
const near = pill.add(PID, 1);
eq(near.ok, true, '98 → 99 成功');
eq(near.owned, 99, '到达上限');
const over = pill.add(PID, 1);
eq(over.ok, false, '超过上限拒绝');
eq(over.code, 'MAX', '上限错误码');
eq(over.owned, 99, '拒绝后库存不变');
eq(pill.owned(PID), 99, '档案仍为 99');

/* 6. 持久化到 profiles.json */
store.flush();
const raw = JSON.parse(fs.readFileSync(path.join(tmp, 'profiles.json'), 'utf8'));
ok(raw && raw[PID] && raw[PID].revive === 99, '库存写入 profiles.json');

/* 7. 非法数量兜底 */
eq(pill.add('p_pill_2', 0).owned, 2, 'count=0 按 1 处理（默认 1 + 1）');
eq(pill.add('p_pill_2', -5).owned, 3, '负数按 1 处理');
eq(pill.stateOf('').owned, 0, '空 pid 不下发默认库存');

console.log('pill-shop 单测通过：' + n + ' 项');
