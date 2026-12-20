/* p83：观战服务端单测（node mp/test/spectate.test.js）
   覆盖：只读身份 / 3.5 秒延迟窗口 / 20 人上限 / 中途加入 / 断线重连 /
        战斗结束结算 / 结束后拒绝加入 / 公开字段白名单 / 私有信息隐藏 */
const assert = require('assert');
const { Spectate, MAX_VIEWERS, DELAY_MS, DELAY_MIN, DELAY_MAX } = require('../spectate');
const Arena = require('../arena');
const { TeamBattle } = require('../teambattle');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + a + ' != ' + b); }
function ok(v, label) { n++; assert.ok(v, label); }

const players = new Map();
const hall = { players: players, spectate: null };
hall.spectate = new Spectate(hall, { delayMs: 3500 });
const spec = hall.spectate;

function battle(id, pids) {
  return { id: id, members: pids.map(function (pid) { return { pid: pid, name: pid, hero: 'sheng', level: 10, power: 1000 }; }) };
}
function sess(pid) {
  const out = [];
  return { pid: pid, name: pid, conn: { send: function (o) { out.push(o); } }, out: out };
}
function find(s, type) { return s.out.filter(function (o) { return o.t === type; }).pop() || null; }

eq(DELAY_MS >= DELAY_MIN && DELAY_MS <= DELAY_MAX, true, '默认延迟在 3–5 秒');
eq(MAX_VIEWERS, 20, '默认观战上限 20');

/* ---------- 1. 登记与列表 ---------- */
const b1 = battle('ar1', ['a', 'b']);
spec.attach('arena', 'ar1', b1, {
  title: '竞技场 1v1 · a 对阵 b', round: 1, maxRounds: 20,
  participants: b1.members.map(function (m) { return { pid: m.pid, name: m.name }; })
});
const ls = sess('x');
spec.list(ls, {});
let list = find(ls, 'spectateList');
eq(list.rows.length, 1, '战斗列表 1 场');
eq(list.rows[0].battleId, 'ar1', '列表 battleId');
eq(list.rows[0].spectators, 0, '初始观战人数 0');
eq(list.delayMs, 3500, '列表下发延迟窗口');

/* ---------- 2. 加入：参与者不能观战自己 ---------- */
const self = sess('a');
spec.join(self, { battleId: 'ar1' });
let err = find(self, 'spectateErr');
eq(err && err.code, 'SPEC_SELF', '参与者不能观战自己的战斗');

/* ---------- 3. 加入与延迟窗口 ---------- */
const v1 = sess('v1');
spec.join(v1, { battleId: 'ar1' });
ok(find(v1, 'spectateStart'), '加入成功回执');
ok(find(v1, 'spectateState') && find(v1, 'spectateState').waiting, '首帧为等待态');
eq(spec.isViewer('v1'), true, '观战者只读身份');
eq(spec.isViewer('a'), false, '参战者不是观战者');
eq(spec.count('ar1'), 1, '观战人数 1');

const t0 = Date.now();
spec.push('ar1', function () {
  return { kind: 'arena', round: 1, teamA: [{ name: 'a', hp: 100, hpMax: 100 }], teamB: [{ name: 'b', hp: 90, hpMax: 100 }], log: [{ n: 1, text: '开战' }] };
});
spec.tick(t0 + 1000);
eq(find(v1, 'spectateState').waiting, true, '1 秒时仍只有等待帧（不泄漏实时指令）');
spec.tick(t0 + 3600);
const frame = find(v1, 'spectateState');
ok(frame && !frame.waiting && frame.teamA && frame.teamB, '延迟窗口后收到战斗帧');
eq(frame.spectators, 1, '帧内带观战人数');
eq(frame.delayMs, 3500, '帧内带延迟值');

/* ---------- 4. 人数上限：20 人，第 21 人拒绝 ---------- */
for (let i = 2; i <= 20; i++) {
  const s = sess('v' + i);
  spec.join(s, { battleId: 'ar1' });
  ok(find(s, 'spectateStart'), '第 ' + i + ' 位观战者加入');
}
const over = sess('v21');
spec.join(over, { battleId: 'ar1' });
err = find(over, 'spectateErr');
eq(err && err.code, 'SPEC_FULL', '第 21 位观战者被上限拒绝');
eq(spec.count('ar1'), 20, '观战人数上限 20');

/* ---------- 5. 断线重连：同一观战位恢复 ---------- */
spec.push('ar1', { kind: 'arena', round: 2, teamA: [{ name: 'a', hp: 80, hpMax: 100 }], teamB: [{ name: 'b', hp: 70, hpMax: 100 }] });
const bb = spec.battles.get('ar1');
bb.frames[bb.frames.length - 1].at = Date.now() - 1;
spec.onOffline('v1');
eq(spec.count('ar1'), 20, '断线 60 秒内保留观战位');
const v1b = sess('v1');
const resumed = spec.onOnline('v1', v1b.conn);
eq(resumed, true, '重连恢复观战');
ok(find(v1b, 'spectateResume'), '重连下发 spectateResume');
ok(find(v1b, 'spectateState') && find(v1b, 'spectateState').teamA, '重连补发最新延迟帧');
eq(spec.isViewer('v1'), true, '重连后仍为观战者');

/* ---------- 6. 战斗结束：结算下发并退出 ---------- */
spec.end('ar1', {
  arena: true, pvp: true, result: 'win', reason: 'down', reasonText: '对手倒下',
  round: 4, winner: { pid: 'a', name: 'a' },
  teamA: [{ name: 'a', hp: 30, hpMax: 100 }], teamB: [{ name: 'b', hp: 0, hpMax: 100 }],
  log: [{ n: 9, text: 'b 倒下' }]
});
const end = find(v1b, 'spectateEnd');
ok(end && end.result === 'win' && end.winner.name === 'a', '观战者收到结算');
const late = sess('late');
spec.join(late, { battleId: 'ar1' });
err = find(late, 'spectateErr');
eq(err && err.code, 'SPEC_GONE', '结束后拒绝新观战者');
spec.leave(v1b, { battleId: 'ar1' });
eq(spec.isViewer('v1'), false, '退出观战后只读身份解除');
ok(find(v1b, 'spectateLeft'), '退出观战回执');

/* ---------- 7. 中途加入：直接补发已过延迟窗口的帧 ---------- */
const b2 = battle('tb9', ['p1', 'p2']);
spec.attach('teambattle', 'tb9', b2, { title: '组队战斗', participants: [] });
spec.push('tb9', { kind: 'pve', round: 1, teamA: [{ name: 'p1', hp: 10, hpMax: 10 }], teamB: [{ name: '怪', hp: 5, hpMax: 9 }] });
const bb2 = spec.battles.get('tb9');
bb2.frames[bb2.frames.length - 1].at = Date.now() - 1;
const mid = sess('mid');
spec.join(mid, { battleId: 'tb9' });
const midState = find(mid, 'spectateState');
ok(midState && !midState.waiting, '中途加入立即补发最新延迟帧');

/* ---------- 8. 公开字段白名单：不含金币 / 背包 / 精确属性 ---------- */
const arena = new Arena(hall);
const fakeArena = {
  id: 'ar9', round: 3, phase: 'turn', deadline: Date.now() + 5000, turnSeq: 5, turnIdx: 0,
  cur: { pid: 'a', name: 'a' }, order: [{ pid: 'a', name: 'a', hero: 'sheng', spd: 9 }],
  log: [{ n: 1, text: '开打' }], kof: null,
  members: [
    { pid: 'a', name: 'a', hero: 'sheng', level: 20, power: 1200, hp: 500, hpMax: 800, down: false, guard: false, potions: 1, skillName: '斩', skills: [{ name: '斩', cd: 0 }], stats: { atkMin: 99 }, gold: 1234, bag: [] },
    { pid: 'b', name: 'b', hero: 'jin', level: 18, power: 1100, hp: 300, hpMax: 700, down: false, guard: false, potions: 1, skillName: '烧', skills: [{ name: '烧', cd: 1 }], stats: { atkMin: 88 }, gold: 999 }
  ]
};
const af = arena.spectatorFrame(fakeArena);
const ajson = JSON.stringify(af);
ok(ajson.indexOf('atkMin') < 0, '竞技场观战帧不含精确攻击');
ok(af.teamA.concat(af.teamB).every(function (u) { return !('gold' in u) && !('bag' in u) && !('stats' in u); }), '竞技场观战帧不含金币 / 背包 / 精确属性');
ok(af.teamA[0].hp === 500 && af.teamA[0].power === 1200, '保留血量与战力');

const fakeTb = Object.create(TeamBattle.prototype);
Object.assign(fakeTb, {
  hall: hall,
  id: 'tb9', kind: 'pve', round: 2, maxRounds: 20, phase: 'turn', turnSeq: 4, turnIdx: 0,
  cur: { kind: 'p', pid: 'p1' }, order: [{ kind: 'p', pid: 'p1', spd: 8 }, { kind: 'm', spd: 6 }],
  deadline: Date.now() + 5000, tSec: 10, monBuffs: [], hp: 400, maxHp: 900,
  mon: { name: '石像鬼', level: 12, tier: 1, bossLabel: '', stats: { atkMin: 777, spd: 6 } },
  members: [{
    pid: 'p1', name: 'p1', hero: 'sheng', level: 20, power: 1000, hp: 500, hpMax: 800,
    down: false, guard: false, row: 'front', col: 0, slot: 0, spd: 8, skillName: '斩',
    skills: [{ name: '斩', cd: 0 }], buffs: [], exp: 777, reviveItems: 3, stats: { defMin: 55 }, stat: { damage: 999 }
  }],
  log: [{ n: 1, text: '开打' }],
  member: TeamBattle.prototype.member
});
const tf = fakeTb.spectatorFrame();
const tjson = JSON.stringify(tf);
ok(tjson.indexOf('"exp"') < 0 && tjson.indexOf('atkMin') < 0, '组队观战帧不含经验 / 怪物精确攻击');
ok(tjson.indexOf('reviveItems') < 0 && tjson.indexOf('defMin') < 0, '组队观战帧不含私有资源与精确防御');
ok(tf.teamA[0].hp === 500 && tf.teamA[0].power === 1000, '组队观战帧保留血量与战力');
ok(tf.teamB[0].isMonster === true, '怪物作为右侧单位');

/* ---------- 9. 观测统计 ---------- */
const st = spec.stats();
eq(st.delayMs, 3500, 'stats 延迟');
eq(st.max, 20, 'stats 上限');
ok(st.battles >= 0, 'stats 战斗数');

console.log('spectate.test.js ok assertions=' + n);
