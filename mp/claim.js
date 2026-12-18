/* p41：怪物占用（Claim）与等待队列（WaitQueue）
   同步 check-and-set，Node 单线程内保证同一时刻只有一队占用。 */
const cfg = require('./tbconfig');

function newClaim() {
  return {
    state: 'free',
    teamKey: null,
    teamId: null,
    leaderPid: null,
    leaderName: '',
    battleId: null,
    startedAt: 0,
    etaMs: 0,
    restoreAt: 0,
    waitCount: 0
  };
}
function newWait() {
  return { seq: 0, tickets: [], lastPromoteAt: 0 };
}
function ensure(m) {
  if (!m.claim) m.claim = newClaim();
  if (!m.wait) m.wait = newWait();
  if (m.revision == null) m.revision = 0;
  return m.claim;
}
function busyState(s) {
  return s === 'claimed' || s === 'in_battle' || s === 'restoring';
}
function acquire(m, team, now) {
  if (!m || m.dead) return { ok: false, code: 'MONSTER_DEAD', respawnAt: m && m.respawnAt };
  const c = ensure(m);
  if (c.state === 'free') {
    Object.assign(c, {
      state: 'claimed', teamKey: team.key, teamId: team.id,
      leaderPid: team.leaderPid, leaderName: team.leaderName,
      battleId: null, startedAt: now, etaMs: 45000, restoreAt: 0
    });
    m.revision++;
    return { ok: true, mode: 'acquired' };
  }
  if (c.state === 'dead') return { ok: false, code: 'MONSTER_DEAD', respawnAt: m.respawnAt };
  if (c.teamKey === team.key && busyState(c.state)) {
    return { ok: true, mode: 'same_team', battleId: c.battleId };
  }
  if (busyState(c.state)) return { ok: true, mode: 'queue' };
  return { ok: false, code: 'MONSTER_DEAD', respawnAt: m.respawnAt };
}
function ticketOf(m, teamKey) {
  ensure(m);
  return m.wait.tickets.find(t => t.teamKey === teamKey && t.state === 'queued') || null;
}
function queuePos(m, ticket) {
  const idx = m.wait.tickets.indexOf(ticket);
  return idx < 0 ? 0 : idx + 1;
}
function enqueue(m, team, memberPids, now) {
  const c = ensure(m);
  const exist = ticketOf(m, team.key);
  if (exist) {
    return { ok: true, ticket: exist, pos: queuePos(m, exist), total: m.wait.tickets.length, repeat: true };
  }
  if (m.wait.tickets.length >= cfg.WAIT_QUEUE_MAX) return { ok: false, code: 'QUEUE_FULL' };
  const t = {
    id: 'w' + (++m.wait.seq),
    targetId: m.id,
    pid: team.leaderPid,
    teamId: team.id,
    teamKey: team.key,
    memberPids: (memberPids || []).slice(),
    createdAt: now,
    expiresAt: now + cfg.WAIT_MAX_MS,
    state: 'queued'
  };
  m.wait.tickets.push(t);
  c.waitCount = m.wait.tickets.length;
  m.revision++;
  return { ok: true, ticket: t, pos: queuePos(m, t), total: m.wait.tickets.length };
}
function closeTicket(m, ticket, reason) {
  if (!m || !ticket) return;
  ensure(m);
  ticket.state = 'closed';
  ticket.closeReason = reason || 'cancel';
  const i = m.wait.tickets.indexOf(ticket);
  if (i >= 0) m.wait.tickets.splice(i, 1);
  m.claim.waitCount = m.wait.tickets.length;
  m.revision++;
}
function closeAll(m, reason) {
  if (!m) return [];
  ensure(m);
  const out = m.wait.tickets.slice();
  for (const t of out) { t.state = 'closed'; t.closeReason = reason || 'closed'; }
  m.wait.tickets.length = 0;
  m.claim.waitCount = 0;
  m.revision++;
  return out;
}
function nextTicket(m, now) {
  ensure(m);
  while (m.wait.tickets.length) {
    const t = m.wait.tickets.shift();
    if (t.state !== 'queued') continue;
    if (now >= t.expiresAt) { t.state = 'closed'; t.closeReason = 'timeout'; continue; }
    t.state = 'promoted';
    m.wait.lastPromoteAt = now;
    m.claim.waitCount = m.wait.tickets.length;
    m.revision++;
    return t;
  }
  m.claim.waitCount = 0;
  return null;
}
function markInBattle(m, battleId, now) {
  const c = ensure(m);
  c.state = 'in_battle';
  c.battleId = battleId;
  c.startedAt = c.startedAt || now;
  m.inBattle = battleId;
  m.revision++;
}
function markWin(m, now) {
  const c = ensure(m);
  c.state = 'dead';
  c.battleId = null;
  c.waitCount = 0;
  m.inBattle = null;
  m.lock = null;
  m.revision++;
  return closeAll(m, 'dead');
}
function markRestore(m, now) {
  const c = ensure(m);
  c.state = 'restoring';
  c.battleId = null;
  c.restoreAt = now + cfg.RESTORE_MS;
  m.hp = m.maxHp;
  m.mon.hp = m.hp;
  m.mon.maxHp = m.maxHp;
  m.inBattle = null;
  m.lock = null;
  m.revision++;
}
function releaseFree(m, now) {
  const c = ensure(m);
  c.state = 'free';
  c.teamKey = null;
  c.teamId = null;
  c.leaderPid = null;
  c.leaderName = '';
  c.battleId = null;
  c.startedAt = 0;
  c.etaMs = 0;
  c.restoreAt = 0;
  c.waitCount = m.wait.tickets.length;
  m.inBattle = null;
  m.lock = null;
  m.revision++;
}
function onRespawn(m) {
  const c = ensure(m);
  c.state = 'free';
  c.teamKey = null;
  c.teamId = null;
  c.leaderPid = null;
  c.leaderName = '';
  c.battleId = null;
  c.startedAt = 0;
  c.etaMs = 0;
  c.restoreAt = 0;
  m.inBattle = null;
  m.lock = null;
  m.revision++;
  return closeAll(m, 'respawn');
}
/* 兜底回收：claimed 超时（构造异常）释放；restoring 到点释放 */
function tick(m, now) {
  const c = ensure(m);
  if (c.state === 'claimed' && now - (c.startedAt || 0) > cfg.CLAIM_TTL_MS) {
    releaseFree(m, now);
    return 'free';
  }
  if (c.state === 'restoring' && c.restoreAt && now >= c.restoreAt) {
    releaseFree(m, now);
    return 'free';
  }
  return null;
}
function publicClaim(m) {
  const c = m && m.claim;
  if (!c) return { state: m && m.dead ? 'dead' : 'free', teamKey: null, leaderName: '', battleId: null, startedAt: 0, etaMs: 0, waitCount: 0, restoreAt: 0 };
  return {
    state: c.state, teamKey: c.teamKey || null,
    leaderName: c.leaderName || '', battleId: c.battleId || null,
    startedAt: c.startedAt || 0, etaMs: c.etaMs || 0,
    waitCount: c.waitCount || 0, restoreAt: c.restoreAt || 0
  };
}

module.exports = {
  newClaim, newWait, ensure, acquire, enqueue, ticketOf, queuePos,
  closeTicket, closeAll, nextTicket, markInBattle, markWin, markRestore,
  releaseFree, onRespawn, tick, publicClaim, busyState
};
