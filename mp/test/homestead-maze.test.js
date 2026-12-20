/* p76：迷宫家园单测（node mp/test/homestead-maze.test.js）
   覆盖：双层瓦片校验 / 起终点唯一与占位 / 墙上禁放 / 可达性与封死高亮 /
        数量预算等级 / 死路警告 / 三套模板裁剪 / 草丛邻 1 格显形 /
        发布托管与奖励幂等 / 园主预演不发奖 / 断线 10 分钟恢复窗口 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-home-'));
process.env.QM_DATA_DIR = tmp;

const store = require('../store');
store.load();
const H = require('../homestead');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + a + ' != ' + b); }
function ok(v, label) { n++; assert.ok(v, label); }
function codes(r) { return (r.errors || []).map(function (e) { return e.code; }); }

function baseLayout() { return JSON.parse(JSON.stringify(H.applyTemplateLayout('bamboo', 10).layout)); }

/* ---------- 1. 双层瓦片与起终点 ---------- */
{
  const l = baseLayout();
  l.tiles[7][1] = 1; // 起点改成墙
  let r = H.normalize(l, 10, { publish: true });
  ok(codes(r).indexOf('START_INVALID') >= 0, '起点在墙上被拦截');
  eq(r.layout.spawn.x, 1, '起点坐标保留供高亮');
}
{
  const l = baseLayout();
  l.exit = { x: 1, y: 7 }; // 与起点重合
  const r = H.normalize(l, 10, { publish: true });
  ok(codes(r).indexOf('START_INVALID') >= 0, '起点=终点被拦截');
}
{
  const l = baseLayout();
  l.tiles[1][1] = 1;
  l.monsters[0].x = 1; l.monsters[0].y = 1;
  const r = H.normalize(l, 10, { publish: true });
  ok(codes(r).indexOf('OBJECT_ON_WALL') >= 0, '墙上放怪物被拦截');
}
{
  const l = baseLayout();
  l.monsters[0].x = l.spawn.x; l.monsters[0].y = l.spawn.y;
  const r = H.normalize(l, 10, { publish: true });
  ok(codes(r).indexOf('CELL_RESERVED') >= 0, '起点格放物件被拦截');
}

/* ---------- 2. 可达性：封死终点精确报错并给出高亮格 ---------- */
{
  const l = baseLayout();
  for (let x = 1; x <= 7; x++) l.tiles[6][x] = 1; // 用墙封死下半区
  const r = H.normalize(l, 10, { publish: true });
  const e = (r.errors || []).find(function (x) { return x.code === 'END_UNREACHABLE'; });
  ok(!!e, '终点不可达报 END_UNREACHABLE');
  ok(e && e.cells && e.cells.length > 1, '附带「打通这里」高亮格');
  ok(e && e.sealed && e.sealed.length > 0, '返回封死墙格 sealed');
}
{
  const l = baseLayout();
  l.rewards[0].x = 1; l.rewards[0].y = 1;
  l.tiles[1][1] = 1; // 宝箱被墙占
  let r = H.normalize(l, 10, { publish: true });
  ok(codes(r).indexOf('OBJECT_ON_WALL') >= 0, '宝箱在墙上被拦截');
}
{
  const l = baseLayout();
  // 把草丛中的宝箱关进四面墙（(4,6) 周围）
  l.tiles[5][4] = 1; l.tiles[7][4] = 1; l.tiles[6][3] = 1; l.tiles[6][5] = 1;
  const r = H.normalize(l, 10, { publish: true });
  ok(codes(r).indexOf('CHEST_UNREACHABLE') >= 0, '宝箱被封死报 CHEST_UNREACHABLE');
}

/* ---------- 3. 数量 / 预算 / 等级 ---------- */
{
  const l = baseLayout();
  l.monsters = [{ x: 3, y: 3, tplId: 'n0' }, { x: 5, y: 3, tplId: 'n0' }];
  const r = H.normalize(l, 1, { publish: true });
  ok(codes(r).indexOf('COUNT_LIMIT') >= 0, 'Lv1 怪物数量超限被拦截');
  eq(r.budget.maxMonsters, 1, 'Lv1 怪物上限 1');
}
{
  const l = baseLayout();
  l.tiles[3][3] = 2; // 隐形墙
  const r = H.normalize(l, 1, { publish: true });
  ok(codes(r).indexOf('LEVEL_LOCKED') >= 0, 'Lv1 隐形墙未解锁');
}
{
  const l = baseLayout();
  l.tiles[3][3] = 1; l.tiles[3][4] = 1; l.tiles[3][5] = 1;
  const r = H.normalize(l, 1, { publish: true });
  eq(r.budget.points, 60, 'Lv1 预算 60');
  ok(r.budget.used > 0, '预算按瓦片与物件累计');
}

/* ---------- 4. 死路只警告 ---------- */
{
  const l = baseLayout();
  l.tiles[1][2] = 1; l.tiles[2][1] = 1; // 把 (1,1) 封成死角
  const r = H.normalize(l, 10, { publish: true });
  ok((r.warnings || []).some(function (w) { return w.code === 'DEAD_END'; }), '死路产生 DEAD_END 警告');
  ok(r.ok, '死路不拦截发布');
}

/* ---------- 5. 三套模板与裁剪 ---------- */
{
  const b = H.applyTemplateLayout('bamboo', 1);
  ok(b.ok, 'Lv1 可套用竹林迷径');
  eq(b.layout.monsters.length, 1, 'Lv1 竹林怪物裁剪到 1');
  eq(b.layout.traps.length, 2, 'Lv1 竹林机关裁剪到 2');
  eq(b.layout.rewards.length, 1, 'Lv1 竹林宝箱裁剪到 1');
  ok(b.trimmed.length > 0, '返回裁剪明细');
  ok(b.layout.spawn && b.layout.exit, '裁剪不删起点/终点');
  const ruinLow = H.applyTemplateLayout('ruin', 2);
  ok(!ruinLow.ok && ruinLow.code === 'LEVEL_LOCKED', 'Lv2 不能套用残垣回廊');
  const mistLow = H.applyTemplateLayout('mist', 4);
  ok(!mistLow.ok && mistLow.needLevel === 5, 'Lv4 不能套用雾隐花园');
  for (const id of ['bamboo', 'ruin', 'mist']) {
    const r = H.applyTemplateLayout(id, 10);
    ok(r.ok, id + ' 高等级可套用');
    const v = H.normalize(r.layout, 10, { publish: true });
    ok(v.ok, id + ' 套用后可通过发布校验');
  }
}

/* ---------- 6. 草丛邻 1 格显形 ---------- */
{
  const tiles = [];
  for (let y = 0; y < 9; y++) {
    const row = [];
    for (let x = 0; x < 9; x++) row.push((x === 0 || y === 0 || x === 8 || y === 8) ? 1 : 0);
    tiles.push(row);
  }
  tiles[3][3] = 3;
  eq(H.revealedAt(tiles, 3, 3, 1, 1), false, '离草丛 2 格不显形');
  eq(H.revealedAt(tiles, 3, 3, 2, 2), true, '斜邻 1 格显形');
  eq(H.revealedAt(tiles, 3, 3, 3, 3), true, '站在草丛内显形');
  const vis = H.visibilityAt(tiles, { x: 2, y: 3 });
  eq(vis['3,3'], true, 'visibilityAt 邻格可见');
  eq(vis['6,6'], true, '地面物件不受草丛规则限制');
}

/* ---------- 7. 发布托管与奖励幂等 ---------- */
const credits = [];
const wallet = {
  debit(pid, amount) { return { ok: true, state: { gold: 99999, diamond: 999 } }; },
  credit(pid, amount, type, ref) {
    credits.push({ pid: pid, gold: amount.gold || 0, diamond: amount.diamond || 0, type: type, ref: ref });
    return { ok: true, state: { gold: 99999, diamond: 999 } };
  },
  state() { return { gold: 99999, diamond: 999 }; }
};
const hall = {
  wallet: wallet, players: new Map(), teams: new Map(),
  FloorCtor: function () {}, cycleNow: function () { return 0; }
};
store.profile('owner');
store.updateProfile('owner', { name: '园主', level: 10, levelVersion: 1, walletImportedAt: 1, gold: 100000, diamond: 1000 });
store.profile('guest');
store.updateProfile('guest', { name: '访客', level: 10, levelVersion: 1, walletImportedAt: 1 });
const mgr = new H.HomeManager(hall);

{
  const save = mgr.saveDraft('owner', baseLayout());
  ok(save.ok, '草稿保存成功');
  const val = mgr.validate('owner', baseLayout());
  ok(val.ok, '发布校验通过');
  const pub = mgr.publish('owner', baseLayout(), '云栖小筑');
  ok(pub.ok, '发布成功并托管奖励');
  const home = store.homeOf('owner');
  ok(home.escrow.gold > 0, '托管金币写入');
  eq(home.status, 'published', '家园状态 published');

  /* 未清怪不能领奖 */
  const vid = 'hv_test_1';
  store.homeVisitAdd({
    id: vid, homePid: 'owner', visitorPid: 'guest', visitorName: '访客', day: '20261219',
    state: 'active', killed: [], claimed: {}, preview: false,
    snapshot: { name: '云栖小筑', ownerName: '园主', layout: home.layout }
  });
  const early = mgr.claim('guest', vid, home.layout.rewards[0].id);
  ok(!early.ok && early.code === 'E_HOME_NOT_CLEARED', '未清怪终点封印，不能开箱');

  /* 清怪后领取一次，重复领取拦截 */
  const visit = store.homeVisitOf(vid);
  visit.killed = home.layout.monsters.map(function (m) { return m.id; });
  store.homeVisitUpdate(vid, visit);
  const first = mgr.claim('guest', vid, home.layout.rewards[0].id);
  ok(first.ok, '清怪后可领取宝箱');
  const again = mgr.claim('guest', vid, home.layout.rewards[0].id);
  ok(!again.ok && again.code === 'E_HOME_CLAIMED', '重复领取被幂等拦截');
  eq(credits.length, 1, '钱包只入账一次');

  /* 园主预演不发奖 */
  const pv = 'hv_test_preview';
  store.homeVisitAdd({
    id: pv, homePid: 'owner', visitorPid: 'owner', day: '20261219',
    state: 'active', killed: home.layout.monsters.map(function (m) { return m.id; }),
    claimed: {}, preview: true, snapshot: { layout: home.layout }
  });
  const preview = mgr.claim('owner', pv, home.layout.rewards[1].id);
  ok(!preview.ok && preview.code === 'E_HOME_OWN', '园主预演不发奖');
}

/* ---------- 8. 断线恢复窗口 10 分钟 ---------- */
eq(H.VISIT_EXPIRE_MS, 10 * 60 * 1000, '断线恢复窗口为 10 分钟');

console.log('homestead-maze 单测通过：' + n + ' 项');
