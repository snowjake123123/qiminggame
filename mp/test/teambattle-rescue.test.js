/* p75：团队战斗救援链路集成测试（node mp/test/teambattle-rescue.test.js）
   用真实 TeamBattle 结算链路覆盖：
   1) 队友 A 倒地，B 用「回春诀」救起：消耗次数、距离校验、未习得拦截
   2) 还魂丹只能由持有人使用：B 救 A、A 自救；不消耗他人库存
   3) AI 用自己背包里的还魂丹自救，并写回 AI 档案（用完即无） */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-tbrescue-'));
process.env.QM_DATA_DIR = tmp;

const store = require('../store');
store.load();
const aiProfiles = require('../aiprofiles');
aiProfiles.save('ai_click_1_0', { revive: 1 });
const { TeamBattle } = require('../teambattle');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }

const sent = [];
const STATS = { hpMax: 1000, atkMin: 10, atkMax: 20, defMin: 5, defMax: 8, spd: 10, crit: 0.05, luk: 0 };
function mkPlayer(pid, opts) {
  opts = opts || {};
  return {
    pid: pid, name: opts.name || pid, hero: 'sheng', level: 10,
    ws: opts.bot ? null : {}, bot: !!opts.bot, profId: opts.profId || '',
    hp: 1000, hpMax: 1000, revivePills: opts.pills || 0, learnSpring: !!opts.learn,
    stats: Object.assign({}, STATS), skill: { power: 0, name: '全力一击', mult: 1.2, cd: 12, equipped: true, list: [] },
    send: function (o) { sent.push({ pid: pid, msg: o }); }
  };
}
const A = mkPlayer('p75_a', { name: '甲' });
const B = mkPlayer('p75_b', { name: '乙', learn: true, pills: 2 });
const C = mkPlayer('p75_c', { name: '陪练AI', bot: true, profId: 'ai_click_1_0', pills: 1 });

const hall = {
  players: new Map([[A.pid, A], [B.pid, B], [C.pid, C]]),
  teams: new Map(),
  wallet: { credit: function () { return { ok: true }; } },
  grantExp: function () { return { gain: 0 }; },
  cycleNow: function () { return 1; },
  broadcastTeam: function () {}, notify: function () {},
  mail: { system: function () {} }
};
const monEnt = {
  id: 'm1', hp: 999999, maxHp: 999999,
  mon: { name: '测试魔物', level: 5, tier: 0, stats: { hpMax: 999999, atkMin: 1, atkMax: 2, defMin: 0, defMax: 0, spd: 1 } }
};
const floor = { floor: 5, mode: 'turn', home: false, mons: new Map([['m1', monEnt]]) };
const mgr = {
  hall: hall, seq: 0, byPid: new Map(), battles: new Map(),
  remove: function () {}, forceEnd: function () {}, promote: function () {},
  rememberEnd: function () {}, notifyWaitUpdate: function () {}, notifyWaitClosed: function () {}
};
const battle = new TeamBattle(mgr, floor, 't1', [A, B, C], monEnt, A);
battle.broadcastState = function () {};   // 只测服务端结算链路，不依赖客户端状态包
mgr.battles.set(battle.id, battle);
for (const mm of battle.members) mgr.byPid.set(mm.pid, battle);

function mm(pid) { return battle.member(pid); }
function setTurn(pid) {
  battle.cur = { kind: 'p', pid: pid };
  battle.turnIdx = battle.order.findIndex(function (x) { return x.kind === 'p' && x.pid === pid; });
  battle.turnSeq++;
  battle.phase = 'turn';
  mm(pid).acted = false;
}
function down(pid) {
  const x = mm(pid);
  x.down = true; x.hp = 0; x.downAt = Date.now(); x.rescueImmuneUntil = 0;
}
function denies() { return sent.filter(function (x) { return x.msg && x.msg.t === 'tbDenied'; }); }
function lastDeny() { const d = denies(); return d.length ? d[d.length - 1].msg : null; }
function clearSent() { sent.length = 0; }

/* 站位：B 前排左，A 后排右（距离 3 > 回春诀 2），C 后排左 */
const bm = mm('p75_b'), am = mm('p75_a'), cm = mm('p75_c');
bm.row = 'front'; bm.col = 0; bm.slot = 0;
am.row = 'back'; am.col = 1; am.slot = 3;
cm.row = 'back'; cm.col = 0; cm.slot = 2;

/* 1. 回春诀：距离过远拦截 */
down('p75_a');
bm.rescueCd = 0;
setTurn('p75_b');
clearSent();
battle.action('p75_b', { action: 'rescue', method: 'skill', target: { kind: 'member', pid: 'p75_a' }, turnSeq: battle.turnSeq });
eq(lastDeny() && lastDeny().code, 'RESCUE_OUT_OF_RANGE', '回春诀距离过远被拦截');
eq(mm('p75_a').down, true, '距离不足时目标仍倒地');
eq(bm.reviveSkills, 2, '距离不足不消耗回春诀次数');

/* 2. 回春诀：相邻站位成功救起 */
bm.row = 'front'; bm.col = 0; bm.slot = 0;
am.row = 'front'; am.col = 1; am.slot = 1;
down('p75_a');
bm.rescueCd = 0;
setTurn('p75_b');
clearSent();
battle.action('p75_b', { action: 'rescue', method: 'skill', target: { kind: 'member', pid: 'p75_a' }, turnSeq: battle.turnSeq });
eq(denies().length, 0, '回春诀救援无拒绝');
eq(mm('p75_a').down, false, '队友被回春诀救起');
eq(mm('p75_a').hp, Math.round(1000 * 0.25), '回春诀恢复 25% 生命');
eq(bm.reviveSkills, 1, '回春诀消耗 1 次（每场 2 次）');
eq(bm.stat.rescue, 1, '救援统计 +1');
eq(bm.rescueCd, 4, '回春诀进入 4 回合冷却（cdMax 3 + 1）');
ok(mm('p75_a').lastRescueBy === 'p75_b', '记录救援者');

/* 3. 未习得回春诀不能救援 */
down('p75_a');
bm.learnSpring = false;
bm.reviveSkills = 0;
bm.rescueCd = 0;
setTurn('p75_b');
clearSent();
battle.action('p75_b', { action: 'rescue', method: 'skill', target: { kind: 'member', pid: 'p75_a' }, turnSeq: battle.turnSeq });
eq(lastDeny() && lastDeny().code, 'NOT_LEARNED', '未习得回春诀被拦截');
bm.learnSpring = true;
bm.reviveSkills = 1;

/* 4. 还魂丹：B 用本人丹药救 A，只扣 B 的库存 */
down('p75_a');
B.revivePills = 2;
bm.reviveItems = 1;
am.reviveItems = 0;
setTurn('p75_b');
clearSent();
battle.action('p75_b', { action: 'rescue', method: 'item', target: { kind: 'member', pid: 'p75_a' }, turnSeq: battle.turnSeq });
eq(denies().length, 0, '还魂丹救援队友无拒绝');
eq(mm('p75_a').down, false, '队友被还魂丹救起');
eq(mm('p75_a').hp, Math.round(1000 * 0.35), '还魂丹恢复 35% 生命');
eq(bm.reviveItems, 0, '消耗 B 自己的丹药');
eq(B.revivePills, 1, 'B 的持久库存 -1');
eq(store.profile('p75_b').revive, 1, 'B 的库存已落服务端档案');
eq(am.reviveItems, 0, '不会消耗被救者 A 的丹药');
eq(A.revivePills, 0, 'A 的持久库存不变');

/* 5. 丹药用完后不能再救 */
down('p75_a');
bm.reviveItems = 0;
setTurn('p75_b');
clearSent();
battle.action('p75_b', { action: 'rescue', method: 'item', target: { kind: 'member', pid: 'p75_a' }, turnSeq: battle.turnSeq });
eq(lastDeny() && lastDeny().code, 'NO_REVIVE_ITEM', '丹药用完被拦截');
eq(mm('p75_a').down, true, '无丹药时目标仍倒地');

/* 6. 本人使用还魂丹自救（不占回合、不看当前行动者） */
down('p75_a');
A.revivePills = 1;
am.reviveItems = 1;
B.revivePills = 0;
bm.reviveItems = 0;
setTurn('p75_b');
clearSent();
battle.action('p75_a', { action: 'rescue', method: 'item', target: { kind: 'member', pid: 'p75_a' } });
eq(denies().length, 0, '倒地自救未被拒绝');
eq(mm('p75_a').down, false, '自救成功站起');
eq(mm('p75_a').hp, Math.round(1000 * 0.35), '自救恢复 35% 生命');
eq(am.reviveItems, 0, '自救消耗自己的丹药');
eq(A.revivePills, 0, '自救后持久库存清零');
eq(store.profile('p75_a').revive, 0, 'A 的库存落服务端档案');

/* 7. AI 用自己背包里的还魂丹自救，不碰真人库存 */
down('p75_c');
C.revivePills = 1;
cm.reviveItems = 1;
A.revivePills = 2;
am.reviveItems = 2;
clearSent();
battle.action('p75_c', { action: 'rescue', method: 'item', target: { kind: 'member', pid: 'p75_c' } });
eq(denies().length, 0, 'AI 自救未被拒绝');
eq(mm('p75_c').down, false, 'AI 自救站起');
eq(cm.reviveItems, 0, 'AI 消耗自己的丹药');
eq(C.revivePills, 0, 'AI 玩家对象库存清零');
eq(aiProfiles.get('ai_click_1_0').revive, 0, 'AI 档案库存 1 → 0（用完即无）');
eq(am.reviveItems, 2, 'AI 不会消耗真人 A 的丹药');
eq(A.revivePills, 2, '真人 A 的持久库存不变');

console.log('teambattle-rescue 集成测试通过：' + n + ' 项');
