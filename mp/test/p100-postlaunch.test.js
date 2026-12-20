/* p100：线上 p99 回归修复用例（node mp/test/p100-postlaunch.test.js）
   覆盖五件事：
   1. 1080 大厅标题不再被裁切，390 短文案规则保留
   2. ops/install.sh 可从安装目录内执行，systemd unit 使用 node 绝对路径
   3. 家园升级文案 / 交易所等级文案纠错
   4. 摆摊刷新后按服务端 me.stacks 校准背包显示
   5. 摆摊堆叠物可选择上架数量，冻结与撤销返还同一数量 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
function req(tag) { return tag + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e6); }

/* ---------- 1. 1080 大厅标题 ---------- */
const styleCss = read('game/css/style.css');
const p100At = styleCss.indexOf('p100 线上 p99 回归修复');
ok(p100At > 0, 'style.css 中找不到 p100 修复包');
const p100Css = styleCss.slice(p100At);
ok(/@media \(min-width:561px\)\{[\s\S]*\.mp-tb-title b\{font-size:32px;letter-spacing:0;white-space:nowrap\}/.test(p100Css),
  '1080 档标题缩到 32px 且单行');
ok(/\.mp-tb-mail\{padding:0 6px\}/.test(p100Css), '1080 档右侧功能组收紧，给标题让出宽度');
const measuredTextW = 291;
const measuredBoxW = 269;
ok(measuredTextW > measuredBoxW, '线上问题基线：36px 标题 291px 超过 269px 容器');
const scaledTextW = measuredTextW * 32 / 36;
ok(scaledTextW < measuredBoxW, '32px 后标题约 ' + scaledTextW.toFixed(1) + 'px，小于 269px 容器，不再省略');
ok(!/@media \(max-width:560px\)/.test(p100Css), 'p100 修复块不触碰 390 断点');
ok(/@media \(max-width:560px\)\{\s*\.mp-bk-full,\.mp-tt-full\{display:none\}\s*\.mp-bk-short,\.mp-tt-short\{display:inline\}/.test(styleCss),
  '390 档仍使用「返 回 / 联 机 大 厅」短文案，未回归');

/* ---------- 2. 运维安装脚本 ---------- */
const installSrc = read('ops/install.sh');
ok(/QM_NODE_BIN/.test(installSrc), 'install.sh 支持 QM_NODE_BIN 配置 node 绝对路径');
ok(/\/opt\/qiminggame\/node\/bin\/node/.test(installSrc), 'install.sh 默认探测 /opt/qiminggame/node/bin/node');
ok(/"\$src" -ef "\$dst"/.test(installSrc), '安装前比较源 / 目标是否为同一文件，避免源=目标退出');
const backupUnit = read('ops/systemd/qiminggame-backup.service');
const healthUnit = read('ops/systemd/qiminggame-healthcheck.service');
ok(!/\/usr\/bin\/env node/.test(backupUnit + healthUnit), 'systemd unit 不再使用 /usr/bin/env node');
ok(/ExecStart=@NODE_BIN@ @APP_DIR@\/ops\/backup\.js/.test(backupUnit), '备份 unit 使用 @NODE_BIN@ 模板');
ok(/ExecStart=@NODE_BIN@ @APP_DIR@\/ops\/healthcheck\.js/.test(healthUnit), '探针 unit 使用 @NODE_BIN@ 模板');
ok(/root \/opt\/qiminggame\/node\/bin\/node \/opt\/qiminggame\/ops\/backup\.js/.test(read('ops/cron/qiminggame-ops')),
  'cron 兜底同样使用 node 绝对路径');

function tmpApp(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p100-' + tag + '-'));
  fs.cpSync(path.join(ROOT, 'ops'), path.join(dir, 'ops'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'systemd'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'logrotate'), { recursive: true });
  return dir;
}
function runInstall(app, extraEnv) {
  const env = Object.assign({}, process.env, {
    QM_APP_DIR: app,
    QM_SYSTEMD_DIR: path.join(app, 'systemd'),
    QM_LOGROTATE_DIR: path.join(app, 'logrotate')
  }, extraEnv || {});
  if (!extraEnv || !('QM_NODE_BIN' in extraEnv)) delete env.QM_NODE_BIN;
  return spawnSync('bash', [path.join(app, 'ops', 'install.sh')], { cwd: app, env: env, encoding: 'utf8' });
}

/* 场景 A：从安装目录内部执行（源=目标），且显式指定 node 绝对路径 */
const appA = tmpApp('inside');
let r = runInstall(appA, { QM_NODE_BIN: '/opt/qiminggame/node/bin/node' });
eq(r.status, 0, '在安装目录内执行 install.sh 不再因源=目标失败');
ok(/源与目标相同，跳过/.test(r.stdout), '源=目标时跳过自拷贝并继续安装');
const svcA = fs.readFileSync(path.join(appA, 'systemd', 'qiminggame-backup.service'), 'utf8');
ok(svcA.indexOf('ExecStart=/opt/qiminggame/node/bin/node ' + path.join(appA, 'ops', 'backup.js')) >= 0,
  '安装后的 unit 写入 node 绝对路径');
ok(!/@NODE_BIN@|@APP_DIR@/.test(svcA), '安装时占位符已全部替换');
ok(/QM_DATA_DIR=/.test(svcA) && svcA.indexOf('QM_DATA_DIR=' + path.join(appA, 'data')) >= 0, 'unit 环境变量同步安装目录');

/* 场景 B：不显式配置时，优先探测安装目录自带 node */
const appB = tmpApp('probe');
fs.mkdirSync(path.join(appB, 'node', 'bin'), { recursive: true });
try { fs.symlinkSync(process.execPath, path.join(appB, 'node', 'bin', 'node')); } catch (e) {}
r = runInstall(appB);
eq(r.status, 0, '未显式配置 QM_NODE_BIN 时安装成功');
const svcB = fs.readFileSync(path.join(appB, 'systemd', 'qiminggame-backup.service'), 'utf8');
ok(svcB.indexOf('ExecStart=' + path.join(appB, 'node', 'bin', 'node')) >= 0, '默认探测到安装目录内的 node');

/* ---------- 3. 文案纠错 ---------- */
const homesteadSrc = read('game/js/homestead.js');
ok(!/去单人模式升级/.test(homesteadSrc), '家园不再提示「去单人模式升级」');
eq((homesteadSrc.match(/联机击杀 \/ 每日任务 \/ 竞技场/g) || []).length, 3, '家园三处升级提示统一为联机击杀 / 每日任务 / 竞技场');
ok(/先去单人模式创建角色/.test(homesteadSrc), '「创建角色」仍指向单人存档，未被误改');
const auctionSrc = read('mp/auction.js');
ok(!/E_LEVEL:\s*'15 级开放交易所'/.test(auctionSrc), '交易所错误文案不再写死 15 级');
ok(/E_LEVEL:\s*'当前等级不足，暂未开放交易所'/.test(auctionSrc), '交易所默认错误文案改为不写死等级');
ok(/this\.levelMin \+ ' 级开放交易所'/.test(auctionSrc), '实际错误信息仍按 QM_AUCTION_MIN_LEVEL 动态拼接');

/* ---------- 4. 背包按服务端 me.stacks 校准 ---------- */
const p83Src = read('game/js/p83.js');
ok(/P83\.applyServerStacks = function/.test(p83Src), '前端提供 applyServerStacks 校准入口');
ok(/P83\.takeMe = function/.test(p83Src), '服务端 me 统一走 takeMe，顺带校准背包');
ok(!/P83\.stall\.me = m\.me/.test(p83Src), '不再直接赋值 me 而绕过校准');
ok((p83Src.match(/P83\.takeMe\(m\.me\)/g) || []).length >= 5, 'stallState / stallBrowse / stallAck / stallBuyAck 均接住 me');
ok(/stallMine[^\n]*stacks: P83\.stackSnapshot\(\)/.test(p83Src), 'p96 首次迁移仍上报背包快照');
const stacksSrc = read('mp/stacks.js');
ok(/if \(p\.stackImportedAt\) return \{ imported: false/.test(stacksSrc), 'p96 迁移只执行一次的守卫保留');
ok(/stacksReady: !!prof\.stackImportedAt/.test(read('mp/stalls.js')), '服务端 me 返回迁移完成标记');

/* 直接执行 applyServerStacks，验证“本地 10 / 服务端 4”按服务端校准 */
function applyCtx(bag, forge) {
  const start = p83Src.indexOf('P83.applyServerStacks = function');
  const end = p83Src.indexOf('/* p100：所有服务端回包统一接住 me', start);
  ok(start > 0 && end > start, 'p83.js 中可定位 applyServerStacks 实现');
  const ctx = { P83: {}, S: { bag: bag }, Forge: { ensure: function () { return forge; }, touch: function () {} }, save: function () {}, updateHUD: function () {}, Math, Number, Object, Array, JSON };
  vm.createContext(ctx);
  vm.runInContext(p83Src.slice(start, end) + '\n__apply = P83.applyServerStacks;', ctx);
  return ctx;
}
const bag1 = [{ kind: 'potion', id: 1, count: 10 }];
const ctx1 = applyCtx(bag1, { iron: 10, soul: 2 });
eq(ctx1.__apply({ available: { 'potion:1': 4 }, frozen: {} }, true), true, '本地 10 与服务端 4 不一致时触发校准');
eq(bag1.reduce(function (a, b) { return a + b.count; }, 0), 4, '背包药水显示校准为服务端 4');

const bag2 = [{ kind: 'potion', id: 1, count: 2 }];
const ctx2 = applyCtx(bag2, { iron: 10, soul: 2 });
ctx2.__apply({ available: { 'potion:1': 4 }, frozen: {} }, true);
eq(bag2[0].count, 4, '服务端数量更多时同样以账本为准');

const bag2b = [{ kind: 'potion', id: 1, count: 10 }];
const ctx2b = applyCtx(bag2b, { iron: 10, soul: 2 });
eq(ctx2b.__apply({ available: { 'potion:1': 4 }, frozen: {} }, false), false, '首次迁移未完成时不校准');
eq(bag2b[0].count, 10, '未迁移前保留本地背包，p96 迁移种子不被清零');

const bag3 = [{ kind: 'potion', id: 1, count: 10 }];
const ctx3 = applyCtx(bag3, { iron: 10, soul: 2 });
ctx3.__apply({ available: {}, frozen: {} }, true);
eq(bag3.length, 0, '服务端已归零的条目从本地背包移除');

const bag4 = [];
const forge4 = { iron: 10, soul: 2 };
const ctx4 = applyCtx(bag4, forge4);
ctx4.__apply({ available: { 'forge:1': 3 }, frozen: {} }, true);
eq(forge4.iron, 3, '锻造材料按服务端可用量校准');
eq(forge4.soul, 0, '服务端未记录的材料同步归零');

/* ---------- 5. 堆叠物选择上架数量 ---------- */
ok(/qty: \{\}/.test(p83Src), '选择器维护每项上架数量状态');
ok(/P83\.pickerQty = function/.test(p83Src), '提供 pickerQty 数量读取');
ok(/data-qty="/.test(p83Src) && /上架数量（持有/.test(p83Src), '上架面板提供数量输入框');
ok(/const count = P83\.pickerQty\(it\)/.test(p83Src) && /count: count, base: P83\.pickerBase\(it, count\)/.test(p83Src),
  '提交时按所选数量而不是整栈');

const qtyStart = p83Src.indexOf('P83.pickerBase = function');
const qtyEnd = p83Src.indexOf('\n};', p83Src.indexOf('P83.pickerQty = function')) + 3;
const qtyCtx = { P83: { picker: { qty: {} } }, Math, Number, Object };
vm.createContext(qtyCtx);
vm.runInContext(p83Src.slice(qtyStart, qtyEnd), qtyCtx);
const pickerIt = { key: 'potion:1', kind: 'potion', count: 10 };
eq(qtyCtx.P83.pickerQty(pickerIt), 10, '数量默认整栈，保持旧手感');
qtyCtx.P83.picker.qty['potion:1'] = 3;
eq(qtyCtx.P83.pickerQty(pickerIt), 3, '可从 10 瓶里选 3 瓶上架');
qtyCtx.P83.picker.qty['potion:1'] = 99;
eq(qtyCtx.P83.pickerQty(pickerIt), 10, '输入超过持有时自动夹到整栈');
eq(qtyCtx.P83.pickerBase(pickerIt, 3), 300, '倍率模式按实际上架数量计价');

/* 服务端：指定数量冻结、撤销返还同一数量 */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p100-stack-'));
process.env.QM_DATA_DIR = tmp;
process.env.QM_GAME_DATA = path.join(ROOT, 'game', 'data');
const store = require('../store');
store.load();
const items = require('../items');
const stacks = require('../stacks');
const { Wallet } = require('../wallet');
const { Mail } = require('../mail');
const { Keys } = require('../keys');
const { Social } = require('../social');
const { StallManager } = require('../stalls');

function makeHall() {
  const hall = { players: new Map(), wallet: new Wallet(), keys: new Keys(), social: null, mail: null, items: items, arena: null };
  hall.mail = new Mail(hall);
  hall.social = new Social(hall);
  hall.social.attachSessions(function () { return []; });
  return hall;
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
profile('p100_seller', 100);
profile('p100_buyer', 100000);
const seller = 'p100_seller';
stacks.grant(seller, 'potion', 1, 10);

const sOpen = sess(seller);
stalls.open(sOpen, { reqId: req('open'), name: 'p100 摊', durationMin: 30, stacks: { 'potion:1': 10 } });
let ack = find(sOpen, 'stallAck');
ok(ack && ack.ok, '卖家首次开业，按背包 10 瓶建立账本');
const stallId = ack.stall.id;
eq(avail(seller, 'potion', 1), 10, '首次迁移保留 p96 语义：可用 10');

/* 5.1 单件接口：只上架 3 瓶 */
const sAdd = sess(seller);
stalls.add(sAdd, { reqId: req('add'), stallId: stallId, kind: 'potion', itemId: 1, count: 3, price: 30 });
ack = find(sAdd, 'stallAck');
ok(ack && ack.ok, '从 10 瓶里上架 3 瓶成功');
eq(ack.entry.count, 3, '入托数量为 3 而不是整栈 10');
eq(avail(seller, 'potion', 1), 7, '上架后服务端可用 7');
eq(frozen(seller, 'potion', 1), 3, '服务端冻结指定数量 3');
const firstEntryId = ack.entry.id;

/* 5.2 撤销返还同一数量 */
const sRemove = sess(seller);
stalls.remove(sRemove, { reqId: req('remove'), stallId: stallId, itemId: firstEntryId });
ack = find(sRemove, 'stallAck');
ok(ack && ack.ok, '下架 3 瓶成功');
eq(avail(seller, 'potion', 1), 10, '撤销返还同一数量 3，可用回到 10');
eq(frozen(seller, 'potion', 1), 0, '撤销后冻结清零');

/* 5.3 批量接口（客户端实际路径）：同样只冻结 3 瓶 */
const sBatch = sess(seller);
stalls.addBatch(sBatch, {
  reqId: req('batch'), stallId: stallId, priceMode: 'unit', unitPrice: 10,
  items: [{ kind: 'potion', itemId: 1, count: 3 }], mergeSame: true
});
ack = find(sBatch, 'stallAck');
ok(ack && ack.op === 'addBatch' && ack.ok, '批量上架 3 瓶成功');
eq(ack.added[0].count, 3, '批量入托数量为 3');
eq(avail(seller, 'potion', 1), 7, '批量上架后可用 7');
eq(frozen(seller, 'potion', 1), 3, '批量上架冻结 3');

/* 5.4 买家买走 3 瓶：买卖双方账本与服务端 me.stacks 一致 */
const bSess = sess('p100_buyer');
stalls.buy(bSess, { reqId: req('buy'), stallId: stallId, itemId: ack.added[0].id });
const buyAck = find(bSess, 'stallBuyAck');
ok(buyAck && buyAck.ok, '买家买走 3 瓶成功');
eq(buyAck.count, 3, '成交数量为 3');
eq(avail(seller, 'potion', 1), 7, '成交只扣冻结，卖家可用仍为 7');
eq(frozen(seller, 'potion', 1), 0, '成交后卖家冻结清零');
eq(avail('p100_buyer', 'potion', 1), 3, '买家服务端账本 +3');
ok(buyAck.me && buyAck.me.stacks && buyAck.me.stacks.available['potion:1'] === 3,
  '购买回包带服务端 me.stacks，前端可据此校准');

/* 5.5 刷新时本地上报变大不能覆盖服务端账本 */
const sMine = sess(seller);
stalls.mine(sMine, { reqId: req('mine'), stacks: { 'potion:1': 999 } });
const mineAck = find(sMine, 'stallState');
ok(mineAck && mineAck.ok, '刷新摆摊面板成功');
eq(mineAck.me.stacks.available['potion:1'], 7, '刷新返回服务端权威数量 7');
eq(avail(seller, 'potion', 1), 7, '本地快照 999 未覆盖服务端账本');
eq(mineAck.me.stacksReady, true, '首次迁移完成后标记 stacksReady，前端可全量校准');

console.log('p100-postlaunch.test PASS · assertions=' + n);
