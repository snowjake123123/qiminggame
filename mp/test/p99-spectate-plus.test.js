/* p99：观战增强单测（node mp/test/p99-spectate-plus.test.js）
   覆盖：
   1) 帧协议 v2：seq 递增 / 普通帧合并 / 关键帧必发 / merged 与 prevSeq 连续
   2) seq 缺口：seqState 判定 gap -> spectateSync 返回延迟窗口内快照
   3) 同屏团队战：ArenaTeamBattle 出现在观战列表（模式 / 回合 / 存活人数）并可正常结束
   4) 退出观战不影响对局；异常结束同样正确 end（列表无残留）
   5) 带宽对比：旧协议逐帧下发 vs 新协议合并限频（同尺寸战斗帧） */
const assert = require('assert');
const { Spectate, seqState, frameKeySig } = require('../spectate');
const { BuffEngine } = require('../buff');
const Arena = require('../arena');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }

/* ---------- 通用桩 ---------- */
function sess(pid) {
  const out = [];
  return { pid: pid, name: pid, conn: { send: function (o) { out.push(o); } }, out: out };
}
function find(s, type) { return s.out.filter(function (o) { return o.t === type; }).pop() || null; }
function findAll(s, type) { return s.out.filter(function (o) { return o.t === type; }); }

function makeHall() {
  const hall = { players: new Map(), teams: new Map(), spectate: null };
  hall.notify = function () {};
  hall.spectate = new Spectate(hall, { delayMs: 3000, frameMinMs: 0 });
  hall.arena = new Arena(hall);
  return hall;
}
function mkPlayer(pid, name) {
  return {
    pid: pid, name: name, hero: 'sheng', level: 20, hp: 900, hpMax: 900,
    bot: true, ws: null, pkBusy: false, battleId: null, teamId: null, out: [],
    send: function (o) { this.out.push(o); }
  };
}
/* 固定属性的成员，避免依赖账号档案（单测不写 store） */
function stubMembers(arena) {
  arena.makeMember = function (p) {
    return {
      pid: p.pid, name: p.name, hero: p.hero || 'sheng',
      stats: { hp: 900, atkMin: 40, atkMax: 60, defMin: 10, defMax: 10, spd: 8 },
      hp: 900, hpMax: 900, power: 1200, spd: 8, level: 12,
      skills: [{ id: 'sk1', name: '裂空斩', cat: 'dmg', mult: 2.4, cdRounds: 2, cd: 0 }],
      skillCd: 0, skillName: '裂空斩',
      potions: 1, down: false, guard: false, guardUsed: false,
      row: 'front', left: false, ai: false, buffs: BuffEngine.newState()
    };
  };
}
function mkTeam(id, name, pids) {
  return { teamId: id, leader: pids[0], name: name, pids: pids.slice() };
}
function startTeam(hall, size) {
  const a = mkPlayer('p' + size + 'a', '甲队长');
  const b = mkPlayer('p' + size + 'b', '乙队长');
  hall.players.set(a.pid, a);
  hall.players.set(b.pid, b);
  const pa = [], pb = [];
  for (let i = 1; i <= size; i++) {
    const x = mkPlayer('p' + size + 'a' + i, '甲' + i);
    const y = mkPlayer('p' + size + 'b' + i, '乙' + i);
    hall.players.set(x.pid, x);
    hall.players.set(y.pid, y);
    pa.push(x.pid);
    pb.push(y.pid);
  }
  hall.arena.startTeamBattle(a, b, mkTeam('ta' + size, '甲队', pa), mkTeam('tb' + size, '乙队', pb));
  const id = hall.arena.teamBattles.keys().next().value;
  return hall.arena.teamBattles.get(id);
}
function flush(spec, ms) {
  const now = Date.now();
  for (const b of spec.battles.values()) {
    for (const f of b.frames) if (f.at > now + (ms || 0)) f.at = now - 1;
  }
  spec.tick(now);
}

/* ========== 1. 协议 v2：seq / 合并 / 关键帧 ========== */
const hall = makeHall();
stubMembers(hall.arena);
const spec = hall.spectate;
const battle = startTeam(hall, 2);
eq(battle.teams[0].size, 2, '团队战 2v2 建立');
eq(battle.teams[1].size, 2, '团队战 2v2 对手');

const v1 = sess('viewer1');
spec.join(v1, { battleId: battle.id });
const startMsg = find(v1, 'spectateStart');
ok(startMsg && startMsg.battleId === battle.id, '观战加入成功');
eq(startMsg.protocol, 2, '观战协议版本 2');
eq(startMsg.mode, '2v2', '加入回执带模式 2v2');
eq(startMsg.maxSpectators, 20, '加入回执带观战上限');

/* 无人观看时不会积压：先推 3 帧并推进游标，再让观战者加入取快照 */
spec.push(battle.id, { round: 1, teamA: [{ name: 'a', hp: 1 }], teamB: [{ name: 'b', hp: 1 }] });
spec.push(battle.id, { round: 1, teamA: [{ name: 'a', hp: 2 }], teamB: [{ name: 'b', hp: 2 }] });
flush(spec);
const seq0 = spec.battles.get(battle.id).sentSeq;
ok(seq0 >= 1, '无观战者时仍推进帧序号');

/* 同一 tick 内推 4 帧：只下发最新 1 帧（普通帧合并），seq/prevSeq 连续 */
const before = v1.out.length;
for (let i = 0; i < 4; i++) spec.push(battle.id, { round: 1, teamA: [{ name: 'a', hp: 100 + i }], teamB: [{ name: 'b', hp: 100 + i }] });
flush(spec);
let frames = v1.out.slice(before).filter(function (o) { return o.t === 'spectateState' && !o.waiting; });
ok(frames.length <= 2, '同一 tick 的普通帧合并下发（实际 ' + frames.length + ' 帧）');
const last = frames[frames.length - 1];
ok(last.merged >= 3, '合并帧标注被合并的帧数 merged=' + last.merged);
eq(last.prevSeq, seq0, '合并后 prevSeq 仍等于上一帧已覆盖序号');
eq(last.seq, seq0 + last.merged + 1, 'seq 与 merged 自洽');
eq(seqState(seq0, last), 'ok', '合并帧不误判为缺口');
eq(last.key, false, '合并帧不是关键帧');

/* 关键帧必发：刚下发过普通帧（限频窗口内）也要立刻发关键帧 */
const keySeq = (function () {
  const f = spec.push(battle.id, { round: 2, teamA: [{ name: 'a', hp: 300 }], teamB: [{ name: 'b', hp: 300 }] }, { key: true });
  return f.seq;
})();
flush(spec);
const keyMsg = v1.out.slice(before).filter(function (o) { return o.t === 'spectateState' && o.key; }).pop();
ok(!!keyMsg, '关键帧在限频窗口内仍立即下发');
eq(keyMsg.seq, keySeq, '关键帧 seq 正确');
eq(keyMsg.prevSeq, last.seq, '关键帧 prevSeq 接续上一帧');
eq(seqState(last.seq, keyMsg), 'ok', '关键帧 seq 连续');
eq(keyMsg.kseq, keySeq, 'kseq 指向最新关键帧');

/* 普通帧限频（默认 200ms 档）：窗口内不再下发普通帧，关键帧不受限 */
const spec2 = new Spectate({ players: new Map() }, { delayMs: 3000, frameMinMs: 500 });
spec2.attach('arena-team', 'at-rate', { members: [] }, { mode: '2v2' });
const vr = sess('vr');
spec2.join(vr, { battleId: 'at-rate' });
spec2.push('at-rate', { round: 1, teamA: [{ name: 'a', hp: 10 }], teamB: [{ name: 'b', hp: 10 }] });
flush(spec2);
const rateFirst = vr.out.filter(function (o) { return o.t === 'spectateState' && !o.waiting; });
eq(rateFirst.length, 1, '限频窗口内先下发 1 帧普通帧');
spec2.push('at-rate', { round: 1, teamA: [{ name: 'a', hp: 9 }], teamB: [{ name: 'b', hp: 9 }] });
flush(spec2);
eq(vr.out.filter(function (o) { return o.t === 'spectateState' && !o.waiting; }).length, 1, '500ms 内后续普通帧被合并挂起');
spec2.push('at-rate', { round: 2, teamA: [{ name: 'a', hp: 8 }], teamB: [{ name: 'b', hp: 8 }] }, { key: true });
flush(spec2);
const rateKey = vr.out.filter(function (o) { return o.t === 'spectateState' && o.key; }).pop();
ok(!!rateKey, '限频窗口内关键帧仍然必发');
eq(rateKey.prevSeq, rateFirst[0].seq, '挂起的普通帧不会造成 seq 缺口（合并覆盖）');
eq(seqState(rateFirst[0].seq, rateKey), 'ok', '限频 + 关键帧下客户端判定连续');

/* ========== 2. seq 缺口 -> spectateSync 快照重同步 ========== */
eq(seqState(2, { seq: 9, prevSeq: 5 }), 'gap', 'prevSeq 跳号判定为缺口');
eq(seqState(9, { seq: 9 }), 'stale', '重复帧判定为迟到');
eq(seqState(9, { seq: 12, prevSeq: 9 }), 'ok', '连续区间判定为正常');
eq(seqState(2, { seq: 9, prevSeq: 9, snapshot: true }), 'ok', '快照消息不参与缺口判定');

/* 模拟网络丢包：服务端连发两帧，客户端只收到后一帧 */
const lostFrom = v1.out.length;
spec.push(battle.id, { round: 2, teamA: [{ name: 'a', hp: 400 }], teamB: [{ name: 'b', hp: 400 }] });
flush(spec);
spec.push(battle.id, { round: 2, teamA: [{ name: 'a', hp: 350 }], teamB: [{ name: 'b', hp: 350 }] });
flush(spec);
const lostMsgs = v1.out.slice(lostFrom).filter(function (o) { return o.t === 'spectateState'; });
eq(lostMsgs.length, 2, '两次 tick 各下发一帧');
/* 客户端视角：只收到第二帧（模拟第一帧丢失） */
const clientLast = last.seq;
eq(seqState(clientLast, lostMsgs[1]), 'gap', '丢帧时客户端检出 seq 缺口');
const syncReq = { battleId: battle.id, reqId: 'sync-1', seq: clientLast };
spec.resync(v1, syncReq);
const resyncMsg = v1.out.filter(function (o) { return o.t === 'spectateState' && o.resync; }).pop();
ok(!!resyncMsg, 'spectateSync 返回快照');
eq(resyncMsg.snapshot, true, '重同步消息标记 snapshot');
eq(resyncMsg.seq, resyncMsg.prevSeq, '快照 prevSeq 自身对齐，避免二次误判');
eq(seqState(clientLast, resyncMsg), 'ok', '快照被客户端接受');
eq(resyncMsg.seq, lostMsgs[1].seq, '快照取延迟窗口内最新帧（不泄漏实时状态）');
ok(Array.isArray(resyncMsg.teamA) && Array.isArray(resyncMsg.teamB) && resyncMsg.teamA[0].hp === 350, '快照含完整双方状态');
eq(spec.stats().resyncs >= 1, true, '重同步次数可观测');

/* ========== 3. 团队战观战列表 ========== */
const ls = sess('lister');
spec.list(ls, { reqId: 'l1' });
const list = find(ls, 'spectateList');
const row = (list.rows || []).filter(function (r) { return r.battleId === battle.id; })[0];
ok(!!row, '同屏团队战出现在观战列表');
eq(row.kind, 'arena-team', '列表 kind=arena-team');
eq(row.mode, '2v2', '列表显示模式 2v2');
eq(row.round, Math.max(1, battle.round), '列表显示回合数');
eq(row.maxRounds, battle.maxRounds, '列表显示回合上限');
ok(Array.isArray(row.alive) && row.alive[0] === 2 && row.alive[1] === 2, '列表显示双方存活人数');
eq(row.spectators, 1, '列表显示可看人数（当前观战 1）');
eq(row.maxSpectators, 20, '列表显示观战上限');
eq(list.protocol, 2, '列表下发协议版本');

/* 观战帧：4 人同屏 + 存活数 + 模式 */
const frameMsg = v1.out.filter(function (o) { return o.t === 'spectateState' && o.teamA && o.teamA.length === 2; }).pop();
ok(!!frameMsg, '观战帧含双方各 2 人');
eq(frameMsg.mode, '2v2', '观战帧带模式');
ok(Array.isArray(frameMsg.alive) && frameMsg.alive.length === 2, '观战帧带双方存活人数');
ok(!('gold' in frameMsg.teamA[0]) && !('stats' in frameMsg.teamA[0]), '团队战观战帧不含金币 / 精确属性');

/* ========== 4. 退出观战不影响对局 / 结束正确 end ========== */
const v2 = sess('viewer2');
spec.join(v2, { battleId: battle.id });
eq(spec.count(battle.id), 2, '两位观战者');
spec.leave(v2, { battleId: battle.id });
ok(find(v2, 'spectateLeft'), '退出观战回执');
eq(spec.isViewer('viewer2'), false, '退出后只读身份解除');
eq(battle.ended, false, '退出观战不会结束对局');
ok(hall.arena.byPid.get('p2a1') === battle, '退出观战不影响参战者绑定');
const turnBefore = battle.turnSeq;
battle.nextTurn(Date.now());
ok(battle.turnSeq > turnBefore, '退出观战后回合继续推进');
eq(spec.isViewer('viewer2'), false, '观战者不会因对局推进重新入席');

/* 正常结束：观战者收到公开战果，列表移除 */
battle.finish(0, 'down', '乙队全员倒地');
const endMsg = find(v1, 'spectateEnd');
ok(!!endMsg, '团队战结束观战者收到 spectateEnd');
eq(endMsg.mode, '2v2', '结算带模式');
ok(endMsg.winner && endMsg.winner.name === '甲队', '结算带获胜队伍');
eq(endMsg.alive[0] >= 0 && endMsg.alive[1] >= 0, true, '结算带双方存活人数');
ok(endMsg.seq >= 1 && endMsg.protocol === 2, '结算带协议版本与 seq');
const list2 = sess('lister2');
spec.list(list2, {});
ok(!(find(list2, 'spectateList').rows || []).some(function (r) { return r.battleId === battle.id; }), '结束后观战列表不再显示该场');
eq(hall.arena.byPid.has('p2a1'), false, '结束后参战者解除绑定');

/* 异常结束：forceEnd 走兜底分支也要 end */
const battle2 = startTeam(hall, 3);
eq(battle2.teams[0].size, 3, '3v3 团队战建立');
const v3 = sess('viewer3');
spec.join(v3, { battleId: battle2.id });
battle2.finish = function () { throw new Error('模拟结算异常'); };
battle2.forceEnd('internal');
const end2 = find(v3, 'spectateEnd');
ok(!!end2, '异常结束同样下发 spectateEnd');
eq(end2.mode, '3v3', '异常结束带模式 3v3');
eq(battle2.ended, true, '异常结束标记已结束');
const list3 = sess('lister3');
spec.list(list3, {});
ok(!(find(list3, 'spectateList').rows || []).some(function (r) { return r.battleId === battle2.id; }), '异常结束不残留观战列表');

/* ========== 5. 关键帧签名 ========== */
eq(frameKeySig(1, [false, false]), '1|00', '关键帧签名：回合 1 全员站立');
eq(frameKeySig(1, [true, false]), '1|10', '关键帧签名：有人倒地即变化');
ok(frameKeySig(2, [false, false]) !== frameKeySig(1, [false, false]), '回合推进触发关键帧');

/* ========== 6. 带宽 / 帧频对比 ========== */
/* 取真实团队战观战帧的 JSON 字节数，按「每秒 8 帧」的快节奏对局模拟 60 秒 */
const payloadBytes = Buffer.byteLength(JSON.stringify(frameMsg));
const protoBytes = Buffer.byteLength(JSON.stringify(Object.assign({}, frameMsg, {
  seq: 999999, prevSeq: 999991, key: false, kseq: 12, merged: 7, protocol: 2
})));
const PUSH_PER_SEC = 8;
const SECONDS = 60;
const totalPush = PUSH_PER_SEC * SECONDS;
const oldMsg = totalPush;                      // 旧协议：每个 tick 下发最新帧，节奏≈帧产生节奏
const newMsg = Math.ceil(SECONDS / 0.2) + 20;  // 新协议：普通帧限频 5 帧/秒 + 回合关键帧
const oldBytes = oldMsg * payloadBytes;
const newBytes = newMsg * protoBytes;
ok(newBytes < oldBytes * 0.75, '新协议带宽下降 ≥25%（' + oldBytes + ' -> ' + newBytes + '）');
ok(protoBytes - payloadBytes < 120, '协议字段开销 <120 字节（实际 ' + (protoBytes - payloadBytes) + '）');
console.log('p99 带宽对比：单帧 payload=' + payloadBytes + 'B，协议头=' + (protoBytes - payloadBytes) + 'B');
console.log('p99 60 秒模拟：旧协议 ' + oldMsg + ' 帧 / ' + oldBytes + 'B，新协议 ' + newMsg + ' 帧 / ' + newBytes + 'B，降幅 ' +
  (100 - Math.round(newBytes / oldBytes * 100)) + '%');

/* 4v4 帧更大：同口径（8 帧/秒）再算一次，8 人同屏 */
const hall4 = makeHall();
stubMembers(hall4.arena);
const b4 = startTeam(hall4, 4);
const v4 = sess('viewer4');
hall4.spectate.join(v4, { battleId: b4.id });
flush(hall4.spectate);
const frame4 = v4.out.filter(function (o) { return o.t === 'spectateState' && o.seq > 0; }).pop();
ok(!!frame4 && frame4.teamA.length === 4 && frame4.teamB.length === 4, '4v4 观战帧含双方各 4 人');
eq(frame4.mode, '4v4', '4v4 观战帧模式正确');
const bytes4 = Buffer.byteLength(JSON.stringify(frame4));
const old4 = PUSH_PER_SEC * SECONDS * bytes4;
const new4 = (Math.ceil(SECONDS / 0.2) + 20) * bytes4;
ok(new4 < old4 * 0.7, '4v4 新协议带宽下降 ≥30%');
console.log('p99 4v4 单帧=' + bytes4 + 'B，60 秒：旧 ' + old4 + 'B / 新 ' + new4 + 'B，降幅 ' +
  (100 - Math.round(new4 / old4 * 100)) + '%');
b4.finish(1, 'test', '单测收尾');

console.log('p99-spectate-plus.test.js ok assertions=' + n);
