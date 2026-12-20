/* p82：家园 P1 + 守卫战快速结算单测（node mp/test/p82-home-p1.test.js）
   覆盖：11×11 门槛与预算放大 / 9×9 与 11×11 共用校验 / 星屑地宫・镜影回廊套用 /
        9×9 与 11×11 各发布一次并访客通关领取 / 完整回合制与 3 回合快速结算开关 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p82home-'));
process.env.QM_DATA_DIR = tmp;

const store = require('../store');
store.load();
const H = require('../homestead');
const { TeamBattle } = require('../teambattle');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }
function codes(r) { return (r.errors || []).map(function (e) { return e.code; }); }

/* ---------- 1. 尺寸门槛与预算放大 ---------- */
{
  const small = H.capsFor(10, 9), large = H.capsFor(10, 11);
  ok(large.points > small.points, '11×11 预算大于 9×9');
  ok(large.maxMonsters > small.maxMonsters, '11×11 怪物上限放大');
  ok(large.maxTraps > small.maxTraps, '11×11 机关上限放大');
  ok(large.maxChests > small.maxChests, '11×11 宝箱上限放大');
  eq(small.points, 100, 'Lv10 9×9 预算 100');
  eq(large.points, Math.round(H.budgetFor(10) * 1.3), 'Lv10 11×11 预算 +30%');
}
{
  const lay = H.applyTemplateLayout('bamboo', 10).layout;
  lay.size = 10;
  const r = H.normalize(lay, 10, { publish: true });
  ok(codes(r).indexOf('SIZE_INVALID') >= 0, '10×10 非法尺寸被拦截');
}
{
  const l = H.normalize(H.applyTemplateLayout('stardust', 10).layout, 9, { publish: true });
  ok(codes(l).indexOf('SIZE_LOCKED') >= 0, 'Lv9 不能使用 11×11');
  eq(l.layout.size, 11, '锁定后仍保留 11×11 渲染尺寸');
}
{
  const l = H.normalize(H.applyTemplateLayout('stardust', 10).layout, 10, { publish: true });
  eq(codes(l).filter(function (c) { return c === 'SIZE_LOCKED'; }).length, 0, 'Lv10 解锁 11×11');
}

/* ---------- 2. 两套 11×11 新模板 ---------- */
for (const id of ['stardust', 'mirror']) {
  const r = H.applyTemplateLayout(id, 10);
  ok(r.ok, id + ' Lv10 可套用');
  eq(r.layout.size, 11, id + ' 为 11×11');
  const v = H.normalize(r.layout, 10, { publish: true });
  ok(v.ok, id + ' 套用后通过发布校验：' + JSON.stringify(codes(v)));
  const spec = id === 'stardust' ? { m: 5, t: 8 } : { m: 4, t: 6 };
  eq(r.layout.monsters.length, spec.m, id + ' 守卫数量符合规格');
  eq(r.layout.traps.length, spec.t, id + ' 机关数量符合规格');
  eq(r.layout.rewards.length, 3, id + ' 通关宝箱为 3');
  eq(r.trimmed.length, 0, id + ' 满级套用不需要裁剪');
}
ok(!H.applyTemplateLayout('mirror', 8).ok, '镜影回廊 Lv8 未解锁（需 Lv10）');
{
  const G = require('../gamedata');
  const hb = G.buildHome({ layout: H.applyTemplateLayout('stardust', 10).layout });
  eq(hb.cols, 11, 'buildHome 输出 11 列');
  eq(hb.rows, 11, 'buildHome 输出 11 行');
  ok(hb.entities.filter(function (e) { return e.kind === 'monster'; }).length >= 4, 'buildHome 生成守卫实体');
  ok(hb.entities.filter(function (e) { return e.kind === 'homeTrap'; }).length >= 5, 'buildHome 生成机关实体');
}

/* ---------- 3. 监听草丛 / 起点终点一致性 ---------- */
{
  const lay = H.applyTemplateLayout('mirror', 10).layout;
  lay.spawn = { x: 0, y: 5 };
  const r = H.normalize(lay, 10, { publish: true });
  ok(codes(r).indexOf('START_INVALID') >= 0, '11×11 起点不能放外圈');
  lay.spawn = lay.exit;
  const r2 = H.normalize(lay, 10, { publish: true });
  ok(codes(r2).indexOf('START_INVALID') >= 0, '11×11 起点与终点不能同格');
  lay.spawn = H.applyTemplateLayout('mirror', 10).layout.spawn;
  const tiles = H.applyTemplateLayout('stardust', 10).layout.tiles;
  tiles[2][2] = 3;
  eq(H.revealedAt(tiles, 2, 2, 4, 2), false, '11×11 离草丛 2 格不显形');
  eq(H.revealedAt(tiles, 2, 2, 1, 2), true, '11×11 草丛邻 1 格显形规则一致');
}

/* ---------- 4. 家园发布 / 访客通关（9×9 与 11×11 各一次） ---------- */
const credits = [];
const wallet = {
  debit() { return { ok: true, state: { gold: 999999, diamond: 9999 } }; },
  credit(pid, amount, type, ref) {
    credits.push({ pid: pid, gold: amount.gold || 0, diamond: amount.diamond || 0, type: type, ref: ref });
    return { ok: true, state: { gold: 999999, diamond: 9999 } };
  },
  state() { return { gold: 999999, diamond: 9999 }; }
};
const players = new Map();
const hall = {
  wallet: wallet, players: players, teams: new Map(),
  FloorCtor: function (hallRef, floor, cycle, mode, opts) {
    this.home = (opts && opts.home) || null;
    this.players = new Map();
    this.items = new Map();
    this.mons = new Map();
    this.key = 'home:test';
    this.broadcast = function () {};
    this.destroy = function () {};
    this.tick = function () {};
  },
  cycleNow: function () { return 1; },
  makePlayer: function (session) {
    const p = {
      pid: session.pid, name: (store.profile(session.pid).name || '旅人'), hero: 'sheng', level: 10,
      hp: 1000, hpMax: 1000, x: 1, y: 1, floor: null, battleId: null, teamId: null,
      session: session, send: function () {}
    };
    players.set(p.pid, p);
    return p;
  },
  detach: function (s) { if (s) s.floorRef = null; },
  moveInto: function (p, floor) { p.floor = floor; floor.players.set(p.pid, p); },
  leaveFloor: function (s) { if (s && s.floorRef) s.floorRef.players.delete(s.pid); if (s) s.floorRef = null; },
  leaveTeam: function () {}
};
store.profile('p82_owner');
store.updateProfile('p82_owner', { name: '园主', level: 10, levelVersion: 1, walletImportedAt: 1, gold: 500000, diamond: 5000 });
store.profile('p82_guest');
store.updateProfile('p82_guest', { name: '访客', level: 10, levelVersion: 1, walletImportedAt: 1, gold: 1000, diamond: 10 });
const mgr = new H.HomeManager(hall);

function publishAndClear(layout, label, expectedSize, guestPid) {
  const guest = guestPid || 'p82_guest';
  const val = mgr.validate('p82_owner', layout);
  ok(val.ok, label + ' 发布校验通过：' + JSON.stringify(codes(val)));
  /* 测试内连续发布两次，清掉 30 秒冷却与当日计数 */
  store.updateProfile('p82_owner', { homePublishAt: 0, homePublishCount: 0 });
  const pub = mgr.publish('p82_owner', layout, label);
  ok(pub.ok, label + ' 发布成功');
  const session = { pid: guest };
  const enter = mgr.enter(session, 'p82_owner');
  ok(enter.ok, label + ' 访客进入成功');
  eq(enter.progress.total, layout.monsters.length, label + ' 访客进度包含全部守卫');
  const home = store.homeOf('p82_owner');
  eq(home.layout.size, expectedSize, label + ' 发布快照尺寸正确');
  for (const m of home.layout.monsters) mgr.onKill(enter.visitId, m.id);
  const left = mgr.leave(guest, 'cleared');
  ok(left.ok, label + ' 访客通关离开成功');
  eq(left.result, 'cleared', label + ' 结算为通关');
  const claim = mgr.claim(guest, enter.visitId, home.layout.rewards[0].id);
  ok(claim.ok, label + ' 通关后可领取宝箱：' + (claim.code || ''));
  return claim;
}
{
  store.profile('p82_guest2');
  store.updateProfile('p82_guest2', { name: '访客二', level: 10, levelVersion: 1, walletImportedAt: 1, gold: 1000, diamond: 10 });
  publishAndClear(H.applyTemplateLayout('bamboo', 10).layout, '九宫别院', 9);
  publishAndClear(H.applyTemplateLayout('stardust', 10).layout, '星屑大宅', 11, 'p82_guest2');
  ok(credits.length >= 2, '两次访客通关各入账一次');
}

/* ---------- 5. 快速结算开关：低等级可用，高等级走完整回合制 ---------- */
{
  store.profile('p82_lv5');
  store.updateProfile('p82_lv5', { name: '新手', level: 5, levelVersion: 1 });
  store.profile('p82_lv10');
  store.updateProfile('p82_lv10', { name: '老手', level: 10, levelVersion: 1 });
  ok(mgr.caps('p82_lv5').quickUnlocked, 'Lv5 及以下开放快速结算');
  ok(!mgr.caps('p82_lv10').quickUnlocked, 'Lv10 只能完整回合制');
  eq(mgr.caps('p82_lv5').sizeUnlocked, false, 'Lv5 未解锁 11×11');
  eq(mgr.caps('p82_lv10').sizeUnlocked, true, 'Lv10 已解锁 11×11');
}

/* ---------- 6. 真实 TeamBattle 快速结算：3 回合内击杀 ---------- */
function battleHarness(monHp, opts) {
  opts = opts || {};
  const sent = [];
  const killed = [];
  const player = {
    pid: 'p82_fighter', name: '挑战者', hero: 'sheng', level: 10, ws: {},
    hp: 5000, hpMax: 5000, revivePills: 0, learnSpring: false,
    stats: { hpMax: 5000, atkMin: 300, atkMax: 360, defMin: 20, defMax: 30, spd: 12, crit: 0, luk: 0 },
    skill: { power: 0, name: '全力一击', mult: 2.4, cd: 12, equipped: true, list: [] },
    send: function (o) { sent.push(o); }
  };
  const monEnt = {
    id: 'h1', hp: monHp, maxHp: monHp, x: 1, y: 1, dead: false, damage: {},
    claim: null, wait: { seq: 0, tickets: [], lastPromoteAt: 0 }, revision: 0,
    mon: { name: '星屑守卫', level: 5, tier: 0, stats: { hpMax: monHp, atkMin: 1, atkMax: 3, defMin: 0, defMax: 0, spd: 1 } }
  };
  const floor = {
    floor: 1, mode: 'turn', home: { visitId: 'hv_p82', ownerPid: 'p82_owner', preview: false },
    mons: new Map([['h1', monEnt]]), items: new Map(),
    broadcast: function () {}, checkStairsOpen: function () {},
    homeOnKill: function (id) { killed.push(id); }
  };
  const hallRef = {
    players: new Map([[player.pid, player]]), teams: new Map(),
    wallet: { credit: function () { return { ok: true }; } },
    grantExp: function () { return { gain: 0 }; }, cycleNow: function () { return 1; },
    broadcastTeam: function () {}
  };
  const mgrRef = {
    hall: hallRef, seq: 0, byPid: new Map([[player.pid, null]]), battles: new Map(),
    remove: function () {}, forceEnd: function () {},
    promote: function () {}, rememberEnd: function () {},
    notifyWaitUpdate: function () {}, notifyWaitClosed: function () {}
  };
  const b = new TeamBattle(mgrRef, floor, null, [player], monEnt, player);
  mgrRef.byPid.set(player.pid, b);
  mgrRef.battles.set(b.id, b);
  b.broadcastState = function () {};
  if (opts.quick) {
    b.quick = true;
    b.maxRounds = 3;
    for (const mm of b.members) mm.ai = true;
  }
  return { b: b, floor: floor, monEnt: monEnt, killed: killed, player: player, mgr: mgrRef };
}
function runToEnd(b, limitMs) {
  let now = Date.now();
  const until = now + (limitMs || 8000);
  b.begin();
  while (!b.ended && now < until) {
    now += 100;
    b.tick(now);
  }
  return b;
}
{
  const h = battleHarness(600, { quick: true });
  runToEnd(h.b);
  ok(h.b.ended, '快速结算战斗能自动结束');
  eq(h.killed.length, 1, '快速结算击杀守卫并推进家园进度');
  ok(h.monEnt.dead, '守卫在结算中倒下');
  ok(h.b.round <= 3, '快速结算不超过 3 回合');
}
{
  /* 完整回合制：玩家逐回合出手（含一次技能），守卫行动；默认可正常打通 */
  const h = battleHarness(5000, {});
  h.b.member('p82_fighter').skillPower = 100;
  h.b.begin();
  let now = Date.now();
  let guard = 0;
  let usedSkill = false;
  while (!h.b.ended && guard++ < 100) {
    if (h.b.phase === 'turn' && h.b.cur && h.b.cur.kind === 'p') {
      const cur = h.b.member(h.b.cur.pid);
      if (cur && !usedSkill && cur.skillPower > 0) {
        h.b.action(h.b.cur.pid, { action: 'skill', turnSeq: h.b.turnSeq });
        usedSkill = true;
      } else if (cur) {
        h.b.action(h.b.cur.pid, { action: 'attack', turnSeq: h.b.turnSeq });
      }
    }
    now += 250;
    h.b.tick(now);
  }
  ok(h.b.ended, '完整回合制守卫战能正常结束');
  ok(!h.b.quick, '完整回合制不启用快速结算');
  ok(usedSkill, '完整回合制可释放技能');
  eq(h.killed.length, 1, '完整回合制击杀守卫并推进家园进度');
  ok(h.b.round >= 2, '完整回合制按回合推进');
}
{
  const h = battleHarness(999999, { quick: true });
  runToEnd(h.b);
  ok(h.b.ended, '打不满 3 回合也会结束');
  eq(h.b.round, 3, '快速结算打满 3 回合');
  ok(!h.monEnt.dead, '守卫未被击杀');
  ok(h.monEnt.hp < h.monEnt.maxHp, '快速结算保留守卫已损失血量，便于立刻再战');
}

console.log('p82 家园 P1 单测通过：' + n + ' 项');
