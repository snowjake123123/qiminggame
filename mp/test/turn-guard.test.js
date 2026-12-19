/* p79：回合制「卡死」回归测试（node mp/test/turn-guard.test.js）
   覆盖两类线上症状：
   1) 动作已结算（acted=true）但推进广播丢失 / 推进链路异常 —— 服务端必须有补偿推进
   2) 客户端重复提交同一 turnSeq（ack 丢失后重发）—— 服务端幂等回状态 + 客户端可解冻
   同时校验 statePayload 的 canAct 契约：轮到自己、未倒地、未行动时必须为 true */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-turnguard-'));
process.env.QM_DATA_DIR = tmp;

const store = require('../store');
store.load();
const { TeamBattle } = require('../teambattle');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }

const sent = [];
const STATS = { hpMax: 1000, atkMin: 10, atkMax: 20, defMin: 5, defMax: 8, spd: 10, crit: 0.05, luk: 0 };
const A = {
  pid: 'tg_a', name: '甲', hero: 'sheng', level: 10, ws: {}, bot: false,
  hp: 1000, hpMax: 1000, battleId: '',
  stats: Object.assign({}, STATS),
  skill: { power: 0, name: '全力一击', mult: 1.2, cd: 12, equipped: true, list: [] },
  send: function (o) { sent.push(o); }
};
const hall = {
  players: new Map([[A.pid, A]]),
  teams: new Map(),
  wallet: { credit: function () { return { ok: true }; } },
  grantExp: function () { return { gain: 0 }; },
  cycleNow: function () { return 1; },
  broadcastTeam: function () {}, notify: function () {},
  mail: { system: function () {} }
};
/* 怪物速度 1，保证玩家先手；血量足够大，测试中不会被打死 */
const monEnt = {
  id: 'm1', hp: 999999, maxHp: 999999,
  mon: { name: '测试魔物', level: 5, tier: 0, stats: { hpMax: 999999, atkMin: 1, atkMax: 2, defMin: 0, defMax: 0, spd: 1 } }
};
const floor = { floor: 5, mode: 'turn', home: false, mons: new Map([['m1', monEnt]]) };

function newBattle() {
  const mgr = {
    hall: hall, seq: 0, byPid: new Map(), battles: new Map(),
    remove: function () {}, forceEnd: function () {}, promote: function () {},
    rememberEnd: function () {}, notifyWaitUpdate: function () {}, notifyWaitClosed: function () {}
  };
  const b = new TeamBattle(mgr, floor, 'tg-team', [A], monEnt, A);
  b.broadcastState = function () {};      // 不测推送通道，只看服务端状态机
  b.begin();
  return b;
}
function mm(b) { return b.member(A.pid); }
function clearSent() { sent.length = 0; }

/* 1）基础契约：轮到自己且未行动 → canAct=true；战斗开始 turnSeq 已推进 */
{
  const b = newBattle();
  eq(b.cur.kind, 'p', '开局轮到玩家');
  eq(b.cur.pid, A.pid, '开局行动者是本人');
  const p = b.statePayload(A.pid).battle;
  eq(p.phase, 'turn', 'phase=turn');
  eq(p.me.canAct, true, '轮到自己未行动 canAct=true');
  eq(p.turn.pid, A.pid, 'turn.pid=本人');
  ok(p.turnSeq >= 1, 'turnSeq 已推进');
}

/* 2）正常行动：动作结算后必须立刻推进到下一个行动者 */
{
  const b = newBattle();
  const seq0 = b.turnSeq;
  b.action(A.pid, { action: 'attack', turnSeq: seq0 });
  ok(b.turnSeq > seq0, '行动后 turnSeq 推进');
  eq(b.cur.kind, 'm', '推进到怪物回合');
  eq(mm(b).acted, true, '本人本回合已行动');
}

/* 3）ack 丢失：动作已结算但推进广播没到达客户端（acted 卡住）→ tick 补偿推进 */
{
  const b = newBattle();
  const a = mm(b);
  a.acted = true;                       // 模拟：doAction 已写 acted，但 nextTurn 未生效
  b.lastProgressAt = Date.now() - 5000; // 已经过了一个动作窗口
  const seq0 = b.turnSeq;
  b.tick(Date.now());
  ok(b.turnSeq > seq0, 'acted 卡住时 tick 自行推进 turnSeq');
  eq(b.cur.kind, 'm', '补偿推进后进入怪物回合');
}

/* 4）重复 turnSeq：客户端重发同一回合 → 幂等回状态 + 拒绝，不产生二次结算 */
{
  const b = newBattle();
  const a = mm(b);
  a.acted = true;
  b.lastProgressAt = Date.now() - 1000;
  const seq0 = b.turnSeq;
  clearSent();
  b.action(A.pid, { action: 'attack', turnSeq: seq0 });
  const deny = sent.find(function (x) { return x.t === 'tbDenied'; });
  ok(!!deny, '重复 turnSeq 收到 tbDenied');
  eq(deny && deny.code, 'NOT_YOUR_TURN', '重复 turnSeq 拒绝码');
  const st = sent.find(function (x) { return x.t === 'tbState'; });
  ok(!!st, '重复 turnSeq 同时回权威状态');
  eq(st && st.battle.turnSeq, seq0, '回包带当前 turnSeq，客户端可对齐 sentTurn');
  eq(b.turnSeq, seq0, '重复提交不重复推进');
  b.lastProgressAt = Date.now() - 5000;
  b.tick(Date.now());
  ok(b.turnSeq > seq0, '随后由 tick 补偿推进，不会永久卡住');
}

/* 5）turnStartedAt 丢失（旧看门狗用 now-0 得到负数）：仍必须强制推进 */
{
  const b = newBattle();
  const seq0 = b.turnSeq;
  b.turnStartedAt = 0;
  b.deadline = Date.now() + 60000;
  b.lastProgressAt = Date.now();
  b.tick(Date.now() + 20000);
  ok(b.turnSeq > seq0, 'turnStartedAt=0 时看门狗仍强制推进');
}

/* 6）契约复核：任何下发状态下，只要 turn.pid=本人且未倒地未行动，canAct 必须为 true */
{
  const b = newBattle();
  for (let i = 0; i < 6; i++) {
    const p = b.statePayload(A.pid).battle;
    const mineTurn = p.turn && p.turn.pid === A.pid && p.phase === 'turn';
    const canActExpected = !!(mineTurn && !p.me.down);
    eq(p.me.canAct, canActExpected, 'canAct 与权威状态一致 #' + i);
    if (canActExpected) {
      b.action(A.pid, { action: 'defend', turnSeq: b.turnSeq });
    } else {
      b.tick(Date.now() + (b.nextAt ? 700 : 100));
      if (b.ended) break;
      if (b.cur && b.cur.kind === 'm') b.tick(Date.now() + 700);
    }
  }
}

console.log('turn-guard: ' + n + ' 项断言全部通过');
