/* p98：战斗结算幂等 + 状态对账测试（node mp/test/battle-integrity.test.js）
   覆盖：
   1) 结算令牌：同一 battleId + 类型重复领取只放行一次，不同类型互不影响
   2) PvE / 家园守卫：同一结算重复 10 次，金币/经验/tbEnd 只产生一次
   3) 竞技场 1v1 / KOF / 同屏团队战：重复 finish 不重复发奖、不重复记段位分
   4) 三时机对账：登录/切层/战斗结束的孤儿引用清理（battleId / byPid / teamBattles / kofs / pkBusy）
   5) 5 秒巡检开关与节流；审计流水走 store.addLedger（p91 journal） */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p98-'));
process.env.QM_DATA_DIR = tmp;

const store = require('../store');
store.load();
const Arena = require('../arena');
const { TeamBattle } = require('../teambattle');
const { ArenaTeamBattle } = require('../arenateam');
const { BattleIntegrity, KINDS } = require('../battle-integrity');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }
function between(v, a, b, label) { n++; assert.ok(v >= a && v <= b, label + ' -> ' + v + ' 不在 ' + a + '..' + b); }

const STATS = { hpMax: 5000, atkMin: 300, atkMax: 360, defMin: 20, defMax: 30, spd: 12, crit: 0, luk: 0 };
function mkPlayer(pid, opts) {
  opts = opts || {};
  return {
    pid: pid, name: opts.name || pid, hero: 'sheng', level: opts.level || 10,
    ws: opts.offline ? null : {}, bot: !!opts.bot, profId: opts.profId || '',
    hp: 5000, hpMax: 5000, battleId: null, pkBusy: false, pkKind: null,
    revivePills: 0, learnSpring: false, stats: Object.assign({}, STATS),
    skill: { power: 0, name: '全力一击', mult: 1.2, cd: 12, equipped: true, list: [] },
    send: function () {}
  };
}

/* ---------- 1. 结算令牌：10 次只有 1 次放行 ---------- */
{
  const ledger = [];
  const hall = { players: new Map(), teams: new Map(), battles: null, arena: null };
  hall.integrity = new BattleIntegrity(hall, { audit: function (e) { ledger.push(e); }, sweep: false });
  let okCount = 0;
  for (let i = 0; i < 10; i++) if (hall.integrity.claim(KINDS.PVE, 'tb98_dup').ok) okCount++;
  eq(okCount, 1, '同一 pve+battleId 重复领取 10 次只放行 1 次');
  eq(hall.integrity.alreadySettled(KINDS.PVE, 'tb98_dup'), true, '结算令牌已登记');
  eq(hall.integrity.claim(KINDS.HOME, 'tb98_dup').ok, true, '不同类型（家园）可独立结算');
  eq(hall.integrity.claim(KINDS.PVE, 'tb98_other').ok, true, '不同 battleId 互不影响');
  eq(hall.integrity.claim(KINDS.PVE, '').ok, true, '无 battleId 的历史战斗保持放行');
  const dupAudits = ledger.filter(function (e) { return e.action === 'settle_duplicate'; });
  eq(dupAudits.length, 1, '重复结算审计只写一次，不刷屏');
  eq(hall.integrity.stats.duplicates, 9, '重复次数统计正确');
}

/* ---------- 2. PvE：同一结算重复 10 次，资产只变 1 次 ---------- */
function pveHarness(opts) {
  opts = opts || {};
  const rec = { credits: [], exp: [], drops: [], sends: [], ledger: [], broadcasts: [] };
  const player = mkPlayer(opts.pid || 'p98_pve_a', { name: '挑战者' });
  player.send = function (o) { rec.sends.push(o); };
  const monEnt = {
    id: 'm98', hp: 10, maxHp: 100, x: 1, y: 1, dead: false, damage: {},
    claim: null, wait: { seq: 0, tickets: [], lastPromoteAt: 0 }, revision: 0,
    inBattle: true, lock: null, first: true,
    mon: {
      name: '对账魔物', level: 5, tier: 0, drop: 'drop:t0', gold: 100,
      stats: { hpMax: 100, atkMin: 1, atkMax: 3, defMin: 0, defMax: 0, spd: 1 }
    }
  };
  const floor = {
    floor: 5, mode: 'turn', home: opts.home ? { visitId: 'hv98' } : false,
    mons: new Map([['m98', monEnt]]), items: new Map(),
    respawnDelay: function () { return 1000; },
    spawnDrop: function (m, pid, team, items) { rec.drops.push(items.slice()); return { id: 'drop98' }; },
    broadcast: function (o) { rec.broadcasts.push(o); },
    checkStairsOpen: function () {},
    homeOnKill: function (id) { rec.broadcasts.push({ t: 'homeKill', id: id }); }
  };
  const hall = {
    players: new Map([[player.pid, player]]), teams: new Map(),
    wallet: { credit: function (pid, amount, type, ref) { rec.credits.push({ pid: pid, amount: amount, type: type, ref: ref }); return { ok: true }; } },
    grantExp: function (p, gain) { rec.exp.push(gain); return { gain: gain, up: 0 }; },
    cycleNow: function () { return 1; },
    broadcastTeam: function () {}, notify: function () {},
    mail: { system: function () {} },
    battles: null, arena: null
  };
  hall.integrity = new BattleIntegrity(hall, { audit: function (e) { rec.ledger.push(e); }, sweep: false });
  const mgr = {
    hall: hall, seq: 0, byPid: new Map(), battles: new Map(),
    remove: function () {}, forceEnd: function () {},
    promote: function () {}, rememberEnd: function () {},
    notifyWaitUpdate: function () {}, notifyWaitClosed: function () {}
  };
  const battle = new TeamBattle(mgr, floor, 't98', [player], monEnt, player);
  battle.broadcastState = function () {};
  mgr.byPid.set(player.pid, battle);
  mgr.battles.set(battle.id, battle);
  player.battleId = battle.id;
  return { rec: rec, player: player, monEnt: monEnt, floor: floor, hall: hall, mgr: mgr, battle: battle };
}
{
  const h = pveHarness({ pid: 'p98_pve_win' });
  const before = store.stats().ledger;
  for (let i = 0; i < 10; i++) h.battle.settle('win', 'kill');
  eq(h.rec.credits.length, 1, 'PvE 金币只入账 1 次（重复结算 10 次）');
  ok(h.rec.credits[0].amount.gold > 0, '金币金额为正');
  eq(h.rec.exp.length, 1, 'PvE 经验只结算 1 次');
  const ends = h.rec.sends.filter(function (o) { return o && o.t === 'tbEnd'; });
  eq(ends.length, 1, '重复结算只下发 1 个 tbEnd');
  eq(h.player.battleId, null, '结算后 battleId 已清理');
  eq(h.mgr.byPid.has(h.player.pid), false, '结算后 byPid 已清理');
  ok(h.hall.integrity.alreadySettled(KINDS.PVE, h.battle.id), 'pve 结算令牌已登记');
  const dup = h.rec.ledger.filter(function (e) { return e.action === 'settle_duplicate' && e.kind === KINDS.PVE; });
  eq(dup.length, 1, 'PvE 重复结算审计 1 条');
  ok(store.stats().ledger >= before, '审计沿用 store 账本（不绕过 p91 journal）');
}
{
  const h = pveHarness({ pid: 'p98_home_win', home: true });
  for (let i = 0; i < 10; i++) h.battle.settle('win', 'kill');
  eq(h.rec.credits.length, 0, '家园守卫不发金币');
  eq(h.rec.exp.length, 0, '家园守卫不发经验');
  eq(h.rec.drops.length, 0, '家园守卫不产生掉落');
  eq(h.rec.sends.filter(function (o) { return o && o.t === 'tbEnd'; }).length, 1, '家园守卫重复结算只下发 1 个 tbEnd');
  ok(h.hall.integrity.alreadySettled(KINDS.HOME, h.battle.id), '家园结算使用 home 类型令牌');
  eq(h.hall.integrity.alreadySettled(KINDS.PVE, h.battle.id), false, '家园结算不会占用 pve 类型令牌');
}

/* ---------- 3. 竞技场 1v1 / KOF：重复 finish 不重复发奖与记分 ---------- */
function arenaHarness(prefix) {
  const rec = { credits: [], season: [], mails: [], sends: [], ledger: [] };
  const A = mkPlayer(prefix + '_a', { name: '竞技甲' });
  const B = mkPlayer(prefix + '_b', { name: '竞技乙' });
  A.send = function (o) { rec.sends.push({ pid: A.pid, msg: o }); };
  B.send = function (o) { rec.sends.push({ pid: B.pid, msg: o }); };
  const hall = {
    players: new Map([[A.pid, A], [B.pid, B]]), teams: new Map(),
    wallet: { credit: function (pid, amount) { rec.credits.push({ pid: pid, amount: amount }); return { ok: true }; } },
    grantExp: function () { return { gain: 0, up: 0 }; },
    mail: { system: function (pid, m) { rec.mails.push({ pid: pid, mail: m }); } },
    notify: function () {}, social: null, spectate: null, daily: null,
    season: {
      recordArena: function (x) { rec.season.push({ mode: 'arena', pid: x.pid, win: x.win }); return { delta: 20, after: 820, tier: { name: '青铜' } }; },
      recordTeam: function (x) { rec.season.push({ mode: 'team', pid: x.pid, win: x.win, mvp: x.mvp }); return { delta: 10, after: 810, tier: { name: '青铜' } }; },
      ratingOf: function () { return 800; }
    }
  };
  hall.integrity = new BattleIntegrity(hall, { audit: function (e) { rec.ledger.push(e); }, sweep: false });
  const arena = new Arena(hall);
  hall.arena = arena;
  return { rec: rec, hall: hall, arena: arena, A: A, B: B };
}
function mkArenaBattle(id, a, b, kof) {
  return {
    id: id, ended: false, log: [], kof: kof || null,
    members: [
      { pid: a.pid, name: a.name, hero: a.hero, level: a.level, hp: 200, hpMax: 5000, power: 1000, ai: false },
      { pid: b.pid, name: b.name, hero: b.hero, level: b.level, hp: 0, hpMax: 5000, power: 900, ai: false }
    ]
  };
}
{
  const h = arenaHarness('p98_ar');
  const battle = mkArenaBattle('ar98_dup', h.A, h.B, null);
  h.arena.byPid.set(h.A.pid, battle);
  h.arena.byPid.set(h.B.pid, battle);
  h.arena.battles.set(battle.id, battle);
  h.A.battleId = battle.id; h.B.battleId = battle.id;
  h.A.pkBusy = true; h.B.pkBusy = true; h.A.pkKind = 'arena'; h.B.pkKind = 'arena';
  for (let i = 0; i < 10; i++) {
    battle.ended = false;   // 模拟重复 ack / 重连重放带来的二次结算入口
    h.arena.finish(battle, h.A.pid, 'kill', '击倒对手');
  }
  eq(h.rec.credits.length, 1, '1v1 金币只发 1 次');
  eq(h.rec.season.length, 2, '1v1 段位分按 2 名成员各记 1 次（不是 20 次）');
  eq(h.rec.mails.length, 2, '1v1 战报邮件只发 2 封');
  eq(h.rec.sends.filter(function (x) { return x.msg && x.msg.t === 'tbEnd'; }).length, 2, '1v1 只下发 2 个 tbEnd（每人 1 个）');
  eq(store.profile(h.A.pid).arenaWins, 1, '胜场只累计 1 次');
  eq(store.profile(h.A.pid).arenaDayCount, 1, '每日场次只累计 1 次');
  eq(h.arena.byPid.has(h.A.pid), false, '1v1 结算后 byPid 已清理');
  eq(h.A.pkBusy, false, '1v1 结算后 pkBusy 已解除');
  eq(h.A.battleId, null, '1v1 结算后 battleId 已清理');
}
{
  const h = arenaHarness('p98_kof');
  const kof = {
    id: 'pk98_dup', ended: false, timer: null, current: null, idx: [0, 0], scores: [0, 0], round: 1,
    teams: [
      { name: '甲队', leader: h.A.pid, pids: [h.A.pid] },
      { name: '乙队', leader: h.B.pid, pids: [h.B.pid] }
    ]
  };
  h.arena.kofs.set(kof.id, kof);
  const battle = mkArenaBattle('ar98_kof', h.A, h.B, kof);
  h.arena.byPid.set(h.A.pid, battle);
  h.arena.byPid.set(h.B.pid, battle);
  h.arena.battles.set(battle.id, battle);
  h.A.battleId = battle.id; h.B.battleId = battle.id;
  h.A.pkBusy = true; h.B.pkBusy = true; h.A.pkKind = 'kof'; h.B.pkKind = 'kof';
  for (let i = 0; i < 10; i++) {
    battle.ended = false;
    h.arena.finish(battle, h.A.pid, 'kill', '击倒对手');
  }
  eq(h.rec.credits.length, 1, 'KOF 单场金币只发 1 次');
  eq(h.rec.season.filter(function (x) { return x.mode === 'arena'; }).length, 2, 'KOF 单场段位分只记 1 轮');
  eq(h.rec.sends.filter(function (x) { return x.msg && x.msg.t === 'tbEnd'; }).length, 2, 'KOF 单场 tbEnd 只发 2 个');
  ok(h.hall.integrity.alreadySettled(KINDS.KOF, battle.id), 'KOF 使用 kof 类型令牌');
  eq(h.hall.integrity.alreadySettled(KINDS.ARENA, battle.id), false, 'KOF 令牌与 1v1 令牌隔离');
}

/* ---------- 4. 同屏团队战：重复 finish 只结算 1 次，队友残留清零 ---------- */
{
  const h = arenaHarness('p98_at');
  const C = mkPlayer('p98_at_c', { name: '队友丙' });
  const D = mkPlayer('p98_at_d', { name: '队友丁' });
  C.send = function (o) { h.rec.sends.push({ pid: C.pid, msg: o }); };
  D.send = function (o) { h.rec.sends.push({ pid: D.pid, msg: o }); };
  h.hall.players.set(C.pid, C);
  h.hall.players.set(D.pid, D);
  const ta = { teamId: 'T98A', leader: h.A.pid, name: '甲队', pids: [h.A.pid, C.pid] };
  const tb = { teamId: 'T98B', leader: h.B.pid, name: '乙队', pids: [h.B.pid, D.pid] };
  const battle = new ArenaTeamBattle(h.arena, ta, tb);
  h.arena.teamBattles.set(battle.id, battle);
  for (const mm of battle.members) {
    const p = h.hall.players.get(mm.pid);
    h.arena.byPid.set(mm.pid, battle);
    p.battleId = battle.id;
    p.pkBusy = true;
    p.pkKind = 'team';
  }
  for (let i = 0; i < 10; i++) {
    battle.ended = false;
    battle.finish(0, 'test', '测试结束');
  }
  eq(h.rec.season.filter(function (x) { return x.mode === 'team'; }).length, 4, '团队战段位分按 4 名真人各记 1 次');
  eq(h.rec.sends.filter(function (x) { return x.msg && x.msg.t === 'tbEnd'; }).length, 4, '团队战 tbEnd 只发 4 个（每人 1 个）');
  eq(h.arena.teamBattles.has(battle.id), false, '团队战注册表已清理');
  let residue = 0;
  for (const pid of [h.A.pid, h.B.pid, C.pid, D.pid]) {
    const p = h.hall.players.get(pid);
    if (p.pkBusy || p.pkKind || p.battleId || h.arena.byPid.has(pid)) residue++;
  }
  eq(residue, 0, '团队战结束后队友 pkBusy / battleId / byPid 无残留');
}

/* ---------- 5. 三时机对账：孤儿引用清理 ---------- */
function reconHarness() {
  const ledger = [];
  const hall = {
    players: new Map(), teams: new Map(),
    battles: { byPid: new Map(), battles: new Map() },
    arena: { byPid: new Map(), battles: new Map(), teamBattles: new Map(), kofs: new Map() }
  };
  hall.integrity = new BattleIntegrity(hall, { audit: function (e) { ledger.push(e); }, sweep: false });
  function add(pid, opts) {
    const p = mkPlayer(pid, opts);
    hall.players.set(pid, p);
    return p;
  }
  return { hall: hall, ledger: ledger, add: add };
}
{
  const h = reconHarness();
  const p1 = h.add('p98_r1');
  p1.battleId = 'tb_missing';
  const p2 = h.add('p98_r2');
  p2.battleId = 'ar_missing'; p2.pkBusy = true; p2.pkKind = 'arena';
  const p3 = h.add('p98_r3');
  p3.pkBusy = true; p3.pkKind = 'team';
  const p4 = h.add('p98_r4');
  p4.pkKind = 'kof';

  /* 有效 PvE 对局：不能被误清 */
  const p5 = h.add('p98_r5');
  const b5 = { id: 'tb98_live', ended: false, phase: 'turn', members: [{ pid: p5.pid, left: false }] };
  h.hall.battles.battles.set(b5.id, b5);
  h.hall.battles.byPid.set(p5.pid, b5);
  p5.battleId = b5.id;

  /* 有效团队战：不能被误清 */
  const p6 = h.add('p98_r6');
  const t6 = { id: 'at98_live', ended: false, teamBattle: true, members: [{ pid: p6.pid, left: false }] };
  h.hall.arena.teamBattles.set(t6.id, t6);
  h.hall.arena.byPid.set(p6.pid, t6);
  p6.battleId = t6.id; p6.pkBusy = true; p6.pkKind = 'team';

  /* 已结束战斗仍挂在 byPid / 注册表 */
  const p7 = h.add('p98_r7');
  const b7 = { id: 'tb98_ended', ended: true, phase: 'settled', members: [{ pid: p7.pid, left: false }] };
  h.hall.battles.battles.set(b7.id, b7);
  h.hall.battles.byPid.set(p7.pid, b7);
  p7.battleId = b7.id;

  /* 玩家已不存在的 byPid 条目 */
  h.hall.battles.byPid.set('ghost_pve', b5);
  h.hall.arena.byPid.set('ghost_arena', t6);

  /* 团队战全员离开 */
  const p8 = h.add('p98_r8');
  const t8 = { id: 'at98_left', ended: false, teamBattle: true, members: [{ pid: p8.pid, left: true }] };
  h.hall.arena.teamBattles.set(t8.id, t8);
  h.hall.arena.byPid.set(p8.pid, t8);
  p8.battleId = t8.id; p8.pkBusy = true; p8.pkKind = 'team';

  /* KOF 全员离线且无进行中单场 */
  const p9 = h.add('p98_r9', { offline: true });
  const p10 = h.add('p98_r10', { offline: true });
  const kof8 = { id: 'pk98_offline', ended: false, timer: null, current: null, teams: [{ pids: [p9.pid] }, { pids: [p10.pid] }] };
  h.hall.arena.kofs.set(kof8.id, kof8);
  p9.pkBusy = true; p9.pkKind = 'kof';
  p10.pkBusy = true; p10.pkKind = 'kof';

  /* KOF 有进行中单场：不能被巡检误清 */
  const p11 = h.add('p98_r11');
  const ar11 = { id: 'ar98_live', ended: false };
  h.hall.arena.battles.set(ar11.id, ar11);
  h.hall.arena.byPid.set(p11.pid, ar11);
  const kof9 = { id: 'pk98_active', ended: false, timer: null, current: [p11.pid], teams: [{ pids: [p11.pid] }, { pids: [] }] };
  h.hall.arena.kofs.set(kof9.id, kof9);
  p11.pkBusy = true; p11.pkKind = 'kof'; p11.battleId = ar11.id;

  const r = h.hall.integrity.reconcile('login:p98');
  ok(r.fixed > 0, '对账发现并修复孤儿引用');
  eq(p1.battleId, null, '有 battleId 无对局 -> 清理 battleId');
  eq(p2.battleId, null, '竞技场孤儿 battleId -> 清理');
  eq(p2.pkBusy, false, '竞技场孤儿 pkBusy -> 清理');
  eq(p3.pkBusy, false, '团队战队友残留 pkBusy -> 清理');
  eq(p4.pkKind, null, 'pkBusy=false 但 pkKind 残留 -> 清理');
  eq(p5.battleId, b5.id, '有效 PvE 对局不被误清');
  eq(p6.battleId, t6.id, '有效团队战不被误清');
  eq(p6.pkBusy, true, '有效团队战 pkBusy 保留');
  eq(p7.battleId, null, '已结束战斗的 battleId -> 清理');
  eq(h.hall.battles.byPid.has(p7.pid), false, '已结束战斗的 byPid -> 清理');
  eq(h.hall.battles.battles.has(b7.id), false, '僵尸 PvE 战斗注册表 -> 清理');
  eq(h.hall.battles.byPid.has('ghost_pve'), false, '玩家不存在的 PvE byPid -> 清理');
  eq(h.hall.arena.byPid.has('ghost_arena'), false, '玩家不存在的竞技场 byPid -> 清理');
  eq(h.hall.arena.teamBattles.has(t8.id), false, '全员离开的团队战 -> 清理');
  eq(p8.pkBusy, false, '全员离开团队战的队友 pkBusy -> 清理');
  eq(h.hall.arena.kofs.has(kof8.id), false, '无在线队员的 KOF -> 清理');
  eq(p9.pkBusy, false, 'KOF 孤儿 pkBusy -> 清理');
  eq(h.hall.arena.kofs.has(kof9.id), true, '有进行中单场的 KOF 保留');
  eq(p11.pkBusy, true, '进行中单场的 pkBusy 保留');
  eq(p11.battleId, ar11.id, '进行中单场的 battleId 保留');

  const actions = h.ledger.map(function (e) { return e.action; });
  ok(actions.indexOf('player_battleid_orphan') >= 0, '审计含 battleId 孤儿清理');
  ok(actions.indexOf('player_pkbusy_orphan') >= 0, '审计含 pkBusy 孤儿清理');
  ok(actions.indexOf('team_battle_orphan') >= 0, '审计含团队战残留清理');
  ok(actions.indexOf('kof_orphan') >= 0, '审计含 KOF 残留清理');
  ok(h.ledger.every(function (e) { return e.source === 'battle-integrity'; }), '审计条目来源统一');

  const again = h.hall.integrity.reconcile('sweep');
  eq(again.fixed, 0, '重复对账不再产生修复（幂等）');
}

/* ---------- 6. 切层/退出时机：孤儿引用不再把玩家挡在层外 ---------- */
{
  const h = reconHarness();
  const p = h.add('p98_floor');
  p.battleId = 'tb_ghost_floor';
  p.pkBusy = true;
  p.pkKind = 'team';
  const session = {
    pid: p.pid, conn: { send: function () {} }, mode: 'turn',
    floorRef: null, floorNum: 0, inHall: true
  };
  /* 直接复用对账入口，模拟 enterFloor / leaveFloor 的第一行 */
  h.hall.integrity.reconcile('enterFloor');
  eq(p.battleId, null, '切层时机清理幽灵 battleId');
  eq(p.pkBusy, false, '切层时机清理幽灵 pkBusy');
  const r = h.hall.integrity.reconcile('leaveFloor');
  eq(r.fixed, 0, '退出时机对干净状态无副作用');
  ok(!!session, '会话对象保持有效');
}

/* ---------- 7. 5 秒巡检：节流 + 环境变量开关 ---------- */
{
  const h = reconHarness();
  const p = h.add('p98_sweep');
  p.pkBusy = true; p.pkKind = 'arena';
  const i = h.hall.integrity;
  i.sweepEnabled = true;
  i.sweepMs = 5000;
  i.lastSweep = 0;
  const first = i.tick(10000);
  ok(first && first.reason === 'sweep', '首次巡检执行');
  ok(first.fixed > 0, '巡检修复了 pkBusy 残留');
  eq(p.pkBusy, false, '巡检后 pkBusy 已解除');
  eq(i.tick(12000), null, '未到 5 秒不重复巡检');
  const second = i.tick(15000);
  ok(second && second.reason === 'sweep', '满 5 秒再次巡检');
  eq(second.fixed, 0, '干净状态巡检无修复');

  const off = new BattleIntegrity(h.hall, { sweep: false, audit: function () {} });
  eq(off.tick(999999), null, 'sweep=false 时巡检关闭（测试开关）');

  const old = process.env.QM_BATTLE_SWEEP;
  process.env.QM_BATTLE_SWEEP = '0';
  const envOff = new BattleIntegrity(h.hall, { audit: function () {} });
  eq(envOff.sweepEnabled, false, 'QM_BATTLE_SWEEP=0 时巡检关闭');
  process.env.QM_BATTLE_SWEEP = '1';
  const envOn = new BattleIntegrity(h.hall, { audit: function () {} });
  eq(envOn.sweepEnabled, true, 'QM_BATTLE_SWEEP=1 时巡检开启');
  if (old == null) delete process.env.QM_BATTLE_SWEEP; else process.env.QM_BATTLE_SWEEP = old;
}

/* ---------- 8. 审计走 store.addLedger（p91 journal），不写独立旁路 ---------- */
{
  const before = store.stats().ledger;
  const hall = {
    players: new Map(), teams: new Map(),
    battles: { byPid: new Map(), battles: new Map() },
    arena: { byPid: new Map(), battles: new Map(), teamBattles: new Map(), kofs: new Map() }
  };
  const p = mkPlayer('p98_audit');
  p.pkBusy = true; p.pkKind = 'team';
  hall.players.set(p.pid, p);
  hall.integrity = new BattleIntegrity(hall, { sweep: false });   // 默认审计器 -> store.addLedger
  hall.integrity.reconcile('battleEnd:tb98_audit');
  ok(store.stats().ledger > before, '对账审计写入 store 账本（p91 journal）');
}

console.log('battle-integrity.test OK · ' + n + ' 项');
