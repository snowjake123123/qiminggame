/* p85：竞技场同屏团队战可用性回归（node mp/test/p85-arena.test.js）
   1) 常驻 AI 名单：12 人 / 8 自由身 / 覆盖全部段位 / 战力按段位校准
   2) 队长离线或退出竞技场后，AI 队友队伍归属立即清理，其他人可以重新邀请
   3) 两名真人各带 2–3 个 AI 时能真实开 3v3 / 4v4
   4) 点击自由 AI 发起团队战时，服务端按人数即时组 2/3/4 人 AI 队伍 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.QM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p85-arena-'));
const store = require('../store');
const leveling = require('../leveling');
const { Hall } = require('../hall');
const arenaMatch = require('../arena-match');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }

const sent = [];
function mkSession(pid, name, level) {
  const s = {
    pid, name, hero: 'sheng', maxFloor: 40, stats: null, build: {}, mode: 'click', lastModeAt: 0,
    queueMode: '', room: null, roomRef: null, floorRef: null, floorNum: 0, queueFloor: 0, inHall: false,
    conn: { closed: false, send(o) { sent.push({ pid, msg: o }); } }
  };
  store.updateProfile(pid, { name, maxFloor: 40, level: level || 12, levelVersion: 1, starterExpGranted: true });
  leveling.ensureProfile(pid);
  return s;
}
const hall = new Hall({});
function enterArena(sess) {
  hall.enterFloor(sess, 1, { mode: 'arena', build: {}, hero: 'sheng', maxFloor: 40 });
  return hall.floors.get('arena:1');
}
function arenaBots() {
  return [...hall.players.values()].filter(p => p.bot && p.arenaAI);
}
function freeBots() {
  return arenaBots().filter(p => !p.teamId && !p.down && !p.battleId && !p.pkBusy);
}
function teamOf(p) { return p && p.teamId ? hall.teams.get(p.teamId) : null; }
function inviteOk(sess, targetPid) {
  const before = sent.length;
  hall.invite(sess, targetPid);
  const from = hall.players.get(sess.pid);
  const to = hall.players.get(targetPid);
  return !!(from && to && to.teamId && to.teamId === from.teamId && teamOf(from) && teamOf(from).leader === from.pid &&
    sent.slice(before).some(m => m.msg && m.msg.t === 'teamInviteResult' && m.msg.ok));
}
function fightToEnd(battle) {
  if (!battle || battle.ended) return;
  battle.finish(0, 'test', '测试结束');
}

/* ---------- 1. 常驻 AI 名单 ---------- */
{
  const s = mkSession('p85_probe', '观察者', 12);
  const floor = enterArena(s);
  const bots = arenaBots();
  eq(bots.length, 12, '常驻 AI 总数 12');
  const free = bots.filter(b => !b.teamId);
  ok(free.length >= 8, '自由 AI 至少 8 个（两名真人各带 3 个 AI 也能开 4v4）');
  const brackets = new Set(bots.map(b => arenaMatch.bracketOf(b.level).id));
  for (const br of arenaMatch.BRACKETS) ok(brackets.has(br.id), '段位覆盖：' + br.name);
  const aiTeams = new Set(bots.filter(b => b.teamId).map(b => b.teamId));
  eq(aiTeams.size, 2, '常驻两支 AI 队伍');
  for (const t of aiTeams) eq(hall.teams.get(t).members.size, 2, 'AI 队伍 2 人配置');
  /* 战力按段位校准：Lv15 档 AI 不再固定 3148 */
  const lv15 = bots.find(b => b.level === 15) || bots.find(b => b.level >= 11 && b.level <= 20);
  ok(lv15 && arenaMatch.powerOf(lv15.stats) < 1500, '白银段 AI 战力按段位校准（不再 3148）');
  ok(free.some(b => arenaMatch.bracketOf(b.level).id === 'silver'), '白银段有自由 AI 可邀请');
  floor.removePlayer(s.pid, 'leave', true);
  hall.players.delete(s.pid);
}

/* ---------- 2. 队长离线 / 退出 → AI 队友归属清理 ---------- */
{
  const A = mkSession('p85_off_a', '离线队长', 12);
  enterArena(A);
  const free = freeBots();
  ok(inviteOk(A, free[0].pid), '队长邀请 AI 队友 1');
  ok(inviteOk(A, free[1].pid), '队长邀请 AI 队友 2');
  const taken = [free[0].pid, free[1].pid];
  const pA = hall.players.get(A.pid);
  eq(teamOf(pA).members.size, 3, '队长队伍 3 人');
  hall.markOffline(A);
  ok(taken.every(pid => !hall.players.get(pid).teamId), '离线后 AI 队友 teamId 立即清空');
  if (pA.offlineTimer) { clearTimeout(pA.offlineTimer); pA.offlineTimer = null; }

  const B = mkSession('p85_off_b', '后来队长', 12);
  enterArena(B);
  for (const pid of taken) ok(inviteOk(B, pid), '其他玩家可以重新邀请 ' + pid);
  const pB = hall.players.get(B.pid);
  eq(teamOf(pB).members.size, 3, '新队长队伍 3 人');

  /* 队长退出竞技场地图（保持在线）也应释放 AI */
  hall.leaveFloor(B);
  ok(taken.every(pid => !hall.players.get(pid).teamId), '退出竞技场后 AI 队友 teamId 清空');
  const leftTeam = teamOf(hall.players.get(B.pid));
  ok(!leftTeam || leftTeam.members.size === 1, '队伍里只剩真人自己');
  hall.players.delete(B.pid);
}

/* ---------- 3. 两名真人各带 2–3 个 AI：真实开 2v2 / 3v3 / 4v4 ---------- */
function runHumanTeamBattle(size, tag) {
  const A = mkSession('p85_' + tag + '_a', tag + '甲', 12);
  const B = mkSession('p85_' + tag + '_b', tag + '乙', 12);
  enterArena(A);
  enterArena(B);
  const free = freeBots();
  ok(free.length >= (size - 1) * 2, tag + ' 自由 AI 足够（' + free.length + '）');
  const useAI = free.slice(0, (size - 1) * 2);
  const aiA = useAI.slice(0, size - 1), aiB = useAI.slice(size - 1);
  for (const b of aiA) ok(inviteOk(A, b.pid), tag + ' 甲队邀请 ' + b.pid);
  for (const b of aiB) ok(inviteOk(B, b.pid), tag + ' 乙队邀请 ' + b.pid);
  const pA = hall.players.get(A.pid), pB = hall.players.get(B.pid);
  eq(teamOf(pA).members.size, size, tag + ' 甲队 ' + size + ' 人');
  eq(teamOf(pB).members.size, size, tag + ' 乙队 ' + size + ' 人');

  hall.arena.teamChallenge({ pid: A.pid }, B.pid, 'team');
  ok(hall.arena.pkPending.has(B.pid), tag + ' 团队战邀请已发出');
  hall.arena.teamAnswer({ pid: B.pid }, A.pid, true);
  const list = Array.from(hall.arena.teamBattles.values());
  eq(list.length, 1, tag + ' 团队战已创建');
  const battle = list[0];
  eq(battle.teams[0].size, size, tag + ' 我方人数');
  eq(battle.teams[1].size, size, tag + ' 对方人数');
  eq(battle.members.length, size * 2, tag + ' 全员同屏');
  eq(battle.teamBattle, true, tag + ' 标记为同屏团队战');
  /* 跑一个回合，确认能正常行动 */
  const cur = battle.cur;
  const actor = battle.member(cur.pid);
  if (actor && !actor.ai && !actor.offline) {
    const target = battle.pickEnemy(actor);
    if (target) battle.action(actor.pid, { action: 'attack', target: { kind: 'member', pid: target.pid }, turnSeq: battle.turnSeq });
  }
  fightToEnd(battle);
  hall.leaveTeam(pA, true);
  hall.leaveTeam(pB, true);
  hall.leaveFloor(A);
  hall.leaveFloor(B);
  hall.players.delete(A.pid);
  hall.players.delete(B.pid);
  eq(freeBots().length >= 6, true, tag + ' 战斗结束后自由 AI 回到池子');
}
runHumanTeamBattle(2, 'v2');
runHumanTeamBattle(3, 'v3');
runHumanTeamBattle(4, 'v4');

/* ---------- 4. 点击自由 AI 发起团队战：即时组 3 人 AI 队 ---------- */
{
  const A = mkSession('p85_ai_a', '挑战者', 12);
  enterArena(A);
  const free = freeBots();
  ok(inviteOk(A, free[0].pid), '真人邀请 1 个 AI');
  ok(inviteOk(A, free[1].pid), '真人邀请 2 个 AI');
  const pA = hall.players.get(A.pid);
  eq(teamOf(pA).members.size, 3, '真人队伍 3 人');
  const target = freeBots().find(b => arenaMatch.bracketOf(b.level).id === 'silver') || freeBots()[0];
  ok(!!target, '找到可挑战的自由 AI');
  hall.arena.teamChallenge({ pid: A.pid }, target.pid, 'team');
  const team = teamOf(target);
  ok(!!team, '自由 AI 即时组队');
  eq(team.members.size, 3, 'AI 队伍按挑战方人数补到 3 人');
  ok(team.aiAssembly === true, '标记为临时拼队（打完即拆）');
  for (const pid of team.members) ok(hall.players.get(pid).teamId === team.id, pid + ' 已加入 AI 队');
  hall.arena.teamAnswer({ pid: target.pid }, A.pid, true);
  const battle = Array.from(hall.arena.teamBattles.values())[0];
  ok(!!battle, '3v3 AI 团队战已创建');
  eq(battle.teams[0].size, 3, '真人与 AI 3v3 · 我方 3 人');
  eq(battle.teams[1].size, 3, '真人与 AI 3v3 · AI 方 3 人');
  fightToEnd(battle);
  ok(!hall.teams.has(team.id), '临时 AI 队伍战斗结束后解散');
  ok([...team.members].length === 0, '临时 AI 队伍成员已释放');
  hall.leaveFloor(A);
  hall.players.delete(A.pid);
}

console.log('p85-arena 单测通过：' + n + ' 项');
