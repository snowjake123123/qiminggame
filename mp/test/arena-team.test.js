/* p80：竞技场同屏团队战单测（node mp/test/arena-team.test.js）
   覆盖：2v2/3v3/4v4、人数不等、目标校验、倒地不能行动、队友救援、
        全队倒地判负、超时自动普攻、AI 混编、pkBusy 清理与结算统计 */
const assert = require('assert');
const Arena = require('../arena');
const TBC = require('../tbconfig');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }

const sent = [];
function mkPlayer(pid, name, opts) {
  opts = opts || {};
  const stats = Object.assign({ hpMax: 6000, atkMin: 220, atkMax: 300, defMin: 90, defMax: 120, spd: opts.spd || 10, crit: 0.1, luk: 0 }, opts.stats || {});
  return {
    pid: pid, name: name, hero: opts.hero || 'sheng', level: opts.level || 20, bot: true, arenaAI: true,
    stats: stats, hp: stats.hpMax, hpMax: stats.hpMax, ws: null, floor: { mode: 'arena', floor: 1 },
    learnSpring: opts.learnSpring !== false,
    revivePills: opts.pills == null ? 2 : opts.pills,
    pkBusy: false, pkKind: null, battleId: null,
    send: function (o) { sent.push({ pid: pid, msg: o }); }
  };
}
const pids = ['a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'b3', 'b4'];
const players = new Map();
for (const pid of pids) players.set(pid, mkPlayer(pid, pid.toUpperCase(), { spd: pid[0] === 'a' ? 12 - Number(pid[1]) : 11 - Number(pid[1]) }));

const hall = {
  players: players,
  teams: new Map(),
  social: { cancelBy: function () {} },
  notify: function () {},
  wallet: { credit: function () {} },
  grantExp: function () { return { gain: 0, up: 0 }; },
  daily: { onArena: function () {} },
  mail: { system: function () {} }
};
const arena = new Arena(hall);

function snap(side, size) {
  const pre = side === 0 ? 'a' : 'b';
  const arr = [];
  for (let i = 1; i <= size; i++) arr.push(pre + i);
  return { teamId: 'team' + pre, leader: pre + '1', name: pre === 'a' ? '甲队' : '乙队', pids: arr, names: arr };
}
function start(sizeA, sizeB) {
  sent.length = 0;
  for (const pid of pids) { players.get(pid).pkBusy = false; players.get(pid).battleId = null; }
  arena.byPid.clear();
  arena.teamBattles.clear();
  arena.battles.clear();
  const ta = snap(0, sizeA), tb = snap(1, sizeB);
  arena.startTeamBattle(players.get('a1'), players.get('b1'), ta, tb);
  const list = Array.from(arena.teamBattles.values());
  ok(list.length === 1, sizeA + 'v' + sizeB + ' 战斗已创建');
  return list[0];
}
function setTurn(b, pid) {
  const mm = b.member(pid);
  b.cur = { kind: 'p', pid: pid, name: mm.name, side: mm.side };
  b.turnIdx = b.order.findIndex(function (x) { return x.pid === pid; });
  b.turnSeq++;
  b.phase = 'turn';
  b.deadline = Date.now() + 15000;
  b.turnStartedAt = Date.now();
  b.lastProgressAt = Date.now();
  for (const x of b.members) x.acted = false;
  mm.acted = false;
  return mm;
}
function denies() { return sent.filter(function (x) { return x.msg && x.msg.t === 'tbDenied'; }); }
function lastDeny() { const d = denies(); return d.length ? d[d.length - 1].msg : null; }
function clearSent() { sent.length = 0; }
function endPayload(pid, bid) {
  const row = sent.filter(function (x) { return x.pid === pid && x.msg && x.msg.t === 'tbEnd' && x.msg.battleId === bid; })[0];
  return row ? row.msg : null;
}

/* 1. 人数组合与站位：2v2 / 3v3 / 4v4 / 2v3 人数不等 */
for (const [sa, sb] of [[2, 2], [3, 3], [4, 4], [2, 3]]) {
  const b = start(sa, sb);
  eq(b.teams[0].size, sa, sa + 'v' + sb + ' 我方人数');
  eq(b.teams[1].size, sb, sa + 'v' + sb + ' 对方人数');
  eq(b.members.length, sa + sb, sa + 'v' + sb + ' 全员同屏');
  eq(b.order.length, sa + sb, sa + 'v' + sb + ' 速度序覆盖全员');
  const fronts = b.members.filter(function (x) { return x.row === 'front'; }).length;
  const frontOf = function (size) { return size === 2 ? 1 : Math.min(2, size); };
  eq(fronts, frontOf(sa) + frontOf(sb), sa + 'v' + sb + ' 前后排固定比例');
  eq(b.members.filter(function (x) { return x.side === 0; }).length, sa, '我方阵营完整');
  eq(b.members.filter(function (x) { return x.side === 1; }).length, sb, '对方阵营完整');
  b.finish(0, 'test', '测试结束');
}

/* 2. 目标校验：不能打队友 / 不能空目标 / 不能打已倒地目标 */
{
  const b = start(3, 3);
  const a1 = setTurn(b, 'a1');
  b.member('b2').down = true;
  b.member('b2').hp = 0;
  clearSent();
  b.action('a1', { action: 'attack', target: { kind: 'member', pid: 'a1' }, turnSeq: b.turnSeq });
  eq(lastDeny() && lastDeny().code, 'TARGET_INVALID', '攻击队友被拦截');
  clearSent();
  b.action('a1', { action: 'attack', target: { kind: 'member', pid: 'b2' }, turnSeq: b.turnSeq });
  eq(lastDeny() && lastDeny().code, 'TARGET_DEAD', '攻击倒地敌人被拦截');
  clearSent();
  b.action('a1', { action: 'attack', turnSeq: b.turnSeq });
  eq(lastDeny() && lastDeny().code, 'TARGET_INVALID', '未选目标被拦截');
  eq(a1.acted, false, '目标校验失败不消耗回合');
  eq(b.member('b2').hp, 0, '被拦截时敌方血量不变');
  clearSent();
  b.action('a1', { action: 'attack', target: { kind: 'member', pid: 'b1' }, turnSeq: b.turnSeq });
  ok(b.member('b1').hp < b.member('b1').hpMax, '合法目标正常扣血');
  ok(a1.stat.damage > 0, '伤害统计写入');
  b.finish(0, 'test', '测试结束');
}

/* 3. 倒地不能行动；队友回春诀救援；还魂丹救援 */
{
  const b = start(3, 3);
  const a2 = b.member('a2');
  a2.down = true; a2.hp = 0;
  setTurn(b, 'a2');
  clearSent();
  b.action('a2', { action: 'attack', target: { kind: 'member', pid: 'b1' }, turnSeq: b.turnSeq });
  eq(lastDeny() && lastDeny().code, 'PLAYER_INVALID', '倒地成员不能行动');

  const a1 = setTurn(b, 'a1');
  a1.row = 'front'; a1.col = 0; a1.slot = 0;
  a2.row = 'front'; a2.col = 1; a2.slot = 1;
  a1.learnSpring = true; a1.reviveSkills = 2; a1.rescueCd = 0;
  clearSent();
  b.action('a1', { action: 'rescue', method: 'skill', target: { kind: 'member', pid: 'a2' }, turnSeq: b.turnSeq });
  eq(denies().length, 0, '回春诀救援无拒绝');
  eq(a2.down, false, '队友被回春诀救起');
  eq(Math.round(a2.hp), Math.round(a2.hpMax * 0.25), '回春诀恢复 25% 生命');
  eq(a1.reviveSkills, 1, '回春诀消耗 1 次');
  eq(a1.stat.rescue, 1, '救援统计 +1');

  a2.down = true; a2.hp = 0; a2.rescueImmuneUntil = 0;
  a1.rescueCd = 0; a1.reviveItems = 1;
  setTurn(b, 'a1');
  clearSent();
  b.action('a1', { action: 'rescue', method: 'item', target: { kind: 'member', pid: 'a2' }, turnSeq: b.turnSeq });
  eq(denies().length, 0, '还魂丹救援无拒绝');
  eq(a2.down, false, '队友被还魂丹救起');
  eq(Math.round(a2.hp), Math.round(a2.hpMax * 0.35), '还魂丹恢复 35% 生命');
  b.finish(0, 'test', '测试结束');
}

/* 4. 全队倒地判负 + 结算双方统计 + MVP + pkBusy 清理 */
{
  const b = start(4, 4);
  const bid = b.id;
  for (const pid of pids) eq(players.get(pid).pkBusy, true, pid + ' 开战时 pkBusy=true');
  setTurn(b, 'a1');
  b.applyDown(b.member('a1'));
  b.applyDown(b.member('a2'));
  b.applyDown(b.member('a3'));
  eq(b.ended, false, '未全倒时战斗继续');
  b.applyDown(b.member('a4'));
  eq(b.ended, true, '全队倒地立即结束');
  eq(players.get('a1').hp, Math.max(1, Math.round(players.get('a1').hpMax * 0.5)), '败方 50% 生命扶起');
  eq(players.get('b1').hp, players.get('b1').hpMax, '胜方回满');
  for (const pid of pids) {
    eq(players.get(pid).pkBusy, false, pid + ' 结束后 pkBusy 清理');
    eq(players.get(pid).battleId, null, pid + ' 结束后 battleId 清理');
  }
  const pa = endPayload('a1', bid), pb = endPayload('b1', bid);
  ok(pa && pb, '双方都收到 tbEnd');
  eq(pa.result, 'lose', '败方结算 lose');
  eq(pb.result, 'win', '胜方结算 win');
  ok(pa.stats && pa.stats.damage && pb.stats && pb.stats.heal, '结算包含双方伤害/治疗数据');
  ok(pb.stats.mvp, '结算包含 MVP');
  ok(pa.teamBattle === true && pa.arena === true, '结算标记团队战/竞技场');
  const pkEnd = sent.filter(function (x) { return x.msg && x.msg.t === 'pkEnd' && x.msg.teamBattle; });
  eq(pkEnd.length, 8, 'pkEnd 覆盖双方全员');
}

/* 5. 超时自动普攻 + AFK 计数 */
{
  const b = start(2, 2);
  const a1 = setTurn(b, 'a1');
  a1.ai = false; a1.offline = false;
  b.deadline = Date.now() - 1;
  b.turnStartedAt = Date.now();
  b.lastProgressAt = Date.now();
  const seq = b.turnSeq;
  clearSent();
  b.tick(Date.now());
  eq(a1.afkCount, 1, '超时自动普攻 AFK 计数 +1');
  ok(b.turnSeq !== seq || b.ended, '超时后回合推进');
  ok(a1.stat.damage >= 0, '超时自动普攻完成结算');
  b.finish(0, 'test', '测试结束');
}

/* 6. AI 混编：AI 队员自动行动 */
{
  const b = start(3, 3);
  const a2 = b.member('a2');
  a2.ai = true;
  setTurn(b, 'a2');
  b.nextAt = 0;
  const seq = b.turnSeq;
  const before = b.member('b1').hp + b.member('b2').hp + b.member('b3').hp;
  clearSent();
  b.tick(Date.now());
  ok(b.turnSeq !== seq || b.ended, 'AI 队员自动完成回合');
  ok(b.ended || (b.member('b1').hp + b.member('b2').hp + b.member('b3').hp) <= before, 'AI 行动产生有效结算');
  b.finish(0, 'test', '测试结束');
}

/* 6b. 断线 AI 托管 + 回合看门狗 */
{
  const b = start(2, 2);
  const a2 = b.member('a2');
  setTurn(b, 'a2');
  b.onOffline('a2');
  eq(a2.ai, true, '断线成员进入 AI 托管');
  eq(a2.offline, true, '断线标记写入');
  b.nextAt = 0;
  const seq = b.turnSeq;
  clearSent();
  b.tick(Date.now());
  ok(b.turnSeq !== seq || b.ended, '断线托管后 AI 自动完成回合');
  b.finish(0, 'test', '测试结束');
}
{
  const b = start(2, 2);
  const a1 = setTurn(b, 'a1');
  a1.ai = false; a1.offline = false;
  b.turnStartedAt = Date.now() - TBC.TURN_MS - 5000;
  b.lastProgressAt = Date.now() - TBC.TURN_MS - 5000;
  b.deadline = Date.now() - 1;
  const seq = b.turnSeq;
  clearSent();
  b.tick(Date.now());
  ok(b.ended || b.turnSeq !== seq, '回合看门狗强制推进新流程');
  if (!b.ended) b.finish(0, 'test', '测试结束');
}
/* 7. 成员中途离场：本人 pkBusy 立即释放，队友继续战斗 */
{
  const b = start(3, 3);
  b.leaveMember('a1', 'leave');
  eq(players.get('a1').pkBusy, false, '离场成员 pkBusy 立即清理');
  eq(arena.inBattle('a1'), false, '离场成员移出战斗映射');
  eq(players.get('a2').pkBusy, true, '队友仍保持 pkBusy');
  eq(b.ended, false, '单人离场不结束全队战斗');
  b.finish(0, 'test', '测试结束');
  for (const pid of pids) eq(players.get(pid).pkBusy, false, '离场处理后全员 pkBusy 清理');
}

/* 8. 2v2 / 3v3 / 4v4 完整跑完一场（自动选择目标 + 普攻） */
for (const [sa, sb] of [[2, 2], [3, 3], [4, 4]]) {
  const b = start(sa, sb);
  let guard = 0;
  while (!b.ended && guard++ < 1200) {
    const cur = b.cur;
    if (!cur) { b.finishByHp('test'); break; }
    const actor = b.member(cur.pid);
    const target = b.pickEnemy(actor);
    if (!target) { b.finishByHp('test'); break; }
    b.action(actor.pid, { action: 'attack', target: { kind: 'member', pid: target.pid }, turnSeq: b.turnSeq });
  }
  ok(b.ended, sa + 'v' + sb + ' 完整战斗正常结束');
  ok(b.round >= 1 && b.round <= b.maxRounds + 1, sa + 'v' + sb + ' 回合数正常');
  for (const pid of pids) eq(players.get(pid).pkBusy, false, sa + 'v' + sb + ' ' + pid + ' pkBusy 清理');
}

console.log('arena-team 单测通过：' + n + ' 项');
