/* p83：观战（竞技场 1v1 / 队伍 PK / 回合制组队战斗 / p99 同屏团队战）
   - 只读：观战者不进入 byPid，所有操作消息在 server 层与战斗层双重拒绝
   - 延迟：战斗帧先入缓冲，SPECT_DELAY_MS（默认 3500，范围 3000–5000）后才下发
   - 上限：每场最多 20 人（QM_SPEC_MAX 可调），满员拒绝
   - 重连：60 秒内断线保留观战位，重连后补发最新延迟帧
   - 隐藏私有信息：只下发血量 / 战力 / 行动条 / 技能名 / 公开日志，
     不下发背包、金币、精确攻防与经验
   p99 帧完整性（协议 v2）：
   - 每帧带自增 seq，消息带 seq / prevSeq / key / kseq / merged
   - prevSeq 是「上一帧已覆盖的序号」：合并帧不会造成缺口，
     真正的丢帧（prevSeq > 客户端 lastSeq）由客户端发 spectateSync 请求快照重同步
   - 关键帧（回合开始、全员倒地状态变化、结算）必发且不参与合并
   - 普通帧按 QM_SPEC_FRAME_MS（默认 200ms）限频合并，带宽可控 */
const MAX_VIEWERS = Math.max(1, Math.min(50, parseInt(process.env.QM_SPEC_MAX || '', 10) || 20));
const DELAY_MIN = 3000;
const DELAY_MAX = 5000;
const DELAY_MS = Math.max(DELAY_MIN, Math.min(DELAY_MAX,
  parseInt(process.env.QM_SPEC_DELAY || '', 10) || 3500));
const OFFLINE_KEEP_MS = 60000;
const FRAME_KEEP = 60;
/* p99：协议版本。1 = 只推最新帧（p83），2 = seq + 关键帧 + 缺口重同步 */
const PROTOCOL = 2;
/* 普通帧最小下发间隔，0 表示不限制（只按 tick 合并） */
const FRAME_MIN_MS = Math.max(0, Math.min(1000,
  parseInt(process.env.QM_SPEC_FRAME_MS || '', 10) || 200));

function int(v) { return Math.round(Number(v) || 0); }

/* 关键帧签名：回合数 + 全员倒地/离场位图。
   签名变化即「回合开始 / 全员状态变化」，由战斗层据此标记关键帧 */
function frameKeySig(round, flags) {
  return String(round || 0) + '|' + (flags || []).map(function (f) { return f ? '1' : '0'; }).join('');
}

/* 客户端帧序判定（与 game/js/p83.js 的 P83.specSeqCheck 保持同一规则）
   返回 ok / gap / stale：gap 时客户端应发 spectateSync 请求快照 */
function seqState(lastSeq, msg) {
  if (!msg || msg.seq == null) return 'ok';
  if (msg.resync || msg.snapshot) return 'ok';
  const last = Math.max(0, int(lastSeq));
  const seq = int(msg.seq);
  if (seq <= last) return 'stale';
  if (int(msg.prevSeq) > last) return 'gap';
  return 'ok';
}

class Spectate {
  constructor(hall, opts) {
    opts = opts || {};
    this.hall = hall;
    this.max = Math.max(1, int(opts.max) || MAX_VIEWERS);
    this.delayMs = Math.max(DELAY_MIN, Math.min(DELAY_MAX, int(opts.delayMs) || DELAY_MS));
    this.frameMinMs = opts.frameMinMs != null ? Math.max(0, int(opts.frameMinMs)) : FRAME_MIN_MS;
    this.protocol = PROTOCOL;
    /* battleId -> { kind, battle, meta, frames, seq, keySeq, sentSeq, lastFrame, viewers:Map, endedAt } */
    this.battles = new Map();
    this.byPid = new Map();     // pid -> battleId
    this.resyncs = 0;           // p99：累计重同步次数（运维观测）
    this.lastPrune = 0;
  }

  /* ---------- 生命周期 ---------- */
  attach(kind, battleId, battle, meta) {
    if (!battleId) return;
    const old = this.battles.get(battleId);
    if (old && !old.endedAt) {
      if (meta) old.meta = Object.assign(old.meta || {}, meta);
      return old;
    }
    const item = {
      kind: kind || 'arena', battleId: String(battleId), battle: battle || null,
      meta: Object.assign({ kind: kind || 'arena', startedAt: Date.now(), round: 1 }, meta || {}),
      frames: [], viewers: new Map(), endedAt: 0,
      seq: 0, keySeq: 0, sentSeq: 0, lastSentAt: 0, lastFrame: null
    };
    this.battles.set(item.battleId, item);
    return item;
  }
  updateMeta(battleId, meta) {
    const b = this.battles.get(String(battleId));
    if (b && meta) b.meta = Object.assign(b.meta || {}, meta);
  }
  battleParticipants(battleId) {
    const b = this.battles.get(String(battleId));
    if (!b || !b.battle) return [];
    return (b.battle.members || []).map(function (m) { return String(m.pid); });
  }
  /* 战斗帧入延迟缓冲。build 必须只返回可公开字段
     opts.key = true 表示关键帧（回合开始 / 全员状态变化），不会被合并丢弃 */
  push(battleId, build, opts) {
    const b = this.battles.get(String(battleId));
    if (!b || b.endedAt) return null;
    let payload = null;
    try { payload = typeof build === 'function' ? build() : build; } catch (e) { return null; }
    if (!payload) return null;
    const key = !!(opts && opts.key);
    b.seq++;
    if (key) b.keySeq = b.seq;
    const frame = { seq: b.seq, at: Date.now() + this.delayMs, key: key, payload: payload };
    b.frames.push(frame);
    if (b.frames.length > FRAME_KEEP) {
      /* 溢出时优先丢弃最旧的普通帧，关键帧最后才丢 */
      let idx = -1;
      for (let i = 0; i < b.frames.length; i++) if (!b.frames[i].key) { idx = i; break; }
      b.frames.splice(idx >= 0 ? idx : 0, 1);
    }
    return frame;
  }
  end(battleId, payload) {
    const b = this.battles.get(String(battleId));
    if (!b) return;
    /* 幂等：同一场只下发一次结算，避免结束路径重复调用造成重复结算帧 */
    if (b.endedAt) return;
    b.endedAt = Date.now();
    const out = Object.assign({
      t: 'spectateEnd', battleId: b.battleId, kind: b.kind,
      title: (b.meta && b.meta.title) || '', spectators: b.viewers.size,
      seq: b.seq, lastSeq: b.sentSeq, protocol: this.protocol
    }, payload || {});
    for (const v of b.viewers.values()) {
      this.sendViewer(v, out);
      v.ended = true;
    }
    /* 结束后保留 60 秒，允许断线观战者重连看到结算 */
    setTimeout(() => {
      const cur = this.battles.get(b.battleId);
      if (cur && cur.endedAt) {
        for (const v of cur.viewers.values()) if (v.pid) this.byPid.delete(v.pid);
        this.battles.delete(b.battleId);
      }
    }, OFFLINE_KEEP_MS).unref?.();
  }
  detach(battleId) {
    const id = String(battleId || '');
    const b = this.battles.get(id);
    if (!b) return;
    for (const v of b.viewers.values()) if (v.pid) this.byPid.delete(v.pid);
    this.battles.delete(id);
  }

  /* ---------- 下发：关键帧必发 + 普通帧合并 ---------- */
  deliver(b, frame) {
    const prevSeq = b.sentSeq;
    /* 先推进游标再发送：即使某次发送失败，客户端下次发现 prevSeq 跳号会请求重同步 */
    b.sentSeq = frame.seq;
    b.lastFrame = frame;
    b.lastSentAt = Date.now();
    const msg = this.framePayload(b, frame.payload, frame, prevSeq);
    for (const v of b.viewers.values()) {
      if (!v.conn || v.ended) continue;
      try { v.conn.send(msg); } catch (e) { /* 断线观战者由 onOffline 处理 */ }
    }
    return msg;
  }
  /* 快照消息：中途加入 / 断线重连 / 缺口重同步都用它。
     只取「已过延迟窗口」的帧（已下发帧或缓冲中到点的帧），不会把实时状态提前泄漏 */
  snapshotMessage(b) {
    const now = Date.now();
    let f = b.lastFrame;
    for (let i = b.frames.length - 1; i >= 0; i--) {
      const it = b.frames[i];
      if (it.at <= now && (!f || it.seq > f.seq)) { f = it; break; }
    }
    if (!f) return null;
    return Object.assign(this.framePayload(b, f.payload, { seq: f.seq, key: true }, f.seq), { snapshot: true });
  }

  /* ---------- 加入 / 退出 ---------- */
  sendViewer(v, payload) {
    if (!v || !v.conn) return;
    try { v.conn.send(payload); } catch (e) {}
  }
  err(session, reqId, code, msg) {
    if (session && session.conn) {
      try {
        session.conn.send({ t: 'spectateErr', reqId: reqId || '', code: code, msg: msg || '无法观战' });
      } catch (e) {}
    }
  }
  isViewer(pid) {
    const id = this.byPid.get(String(pid || ''));
    if (!id) return false;
    const b = this.battles.get(id);
    return !!(b && b.viewers.has(String(pid)));
  }
  viewerBattle(pid) {
    const id = this.byPid.get(String(pid || ''));
    if (!id) return null;
    const b = this.battles.get(id);
    if (!b || !b.viewers.has(String(pid))) return null;
    return b;
  }
  count(battleId) {
    const b = this.battles.get(String(battleId || ''));
    if (!b) return 0;
    let n = 0;
    for (const v of b.viewers.values()) if (!v.offlineAt || Date.now() - v.offlineAt < OFFLINE_KEEP_MS) n++;
    return n;
  }
  join(session, msg) {
    const pid = session && session.pid;
    const reqId = String(msg && msg.reqId || '');
    if (!pid) return this.err(session, reqId, 'BAD_REQ', '请先登录');
    const battleId = String(msg && (msg.battleId || msg.id) || '');
    const b = this.battles.get(battleId);
    if (!b) return this.err(session, reqId, 'SPEC_GONE', '战斗已结束或不存在');
    if (b.endedAt) return this.err(session, reqId, 'SPEC_GONE', '战斗已结束');
    if (this.battleParticipants(battleId).indexOf(String(pid)) >= 0) {
      return this.err(session, reqId, 'SPEC_SELF', '不能观战自己参与的战斗');
    }
    /* 正在战斗中的玩家不能观战其他场次（避免一边操作一边偷看） */
    if ((this.hall.arena && this.hall.arena.inBattle(pid)) ||
        (this.hall.battles && this.hall.battles.byPid && this.hall.battles.byPid.has(pid))) {
      return this.err(session, reqId, 'SPEC_BUSY', '战斗中不能观战其他场次');
    }
    const existing = b.viewers.get(pid);
    if (!existing && b.viewers.size >= this.max) {
      return this.err(session, reqId, 'SPEC_FULL', '观战人数已满（上限 ' + this.max + ' 人）');
    }
    const viewer = existing || { pid: pid, conn: session.conn, joinedAt: Date.now(), offlineAt: 0 };
    viewer.conn = session.conn;
    viewer.offlineAt = 0;
    viewer.ended = false;
    viewer.name = session.name || pid;
    b.viewers.set(pid, viewer);
    this.byPid.set(pid, battleId);
    const meta = this.publicMeta(b);
    this.sendViewer(viewer, Object.assign({ t: 'spectateStart', reqId: reqId, ok: true, serverNow: Date.now() }, meta));
    /* 补发最近一帧已下发过的延迟帧；没有则先发等待态 */
    const snap = this.snapshotMessage(b);
    if (snap) this.sendViewer(viewer, snap);
    else {
      this.sendViewer(viewer, {
        t: 'spectateState', waiting: true, battleId: battleId, kind: b.kind,
        seq: b.sentSeq, prevSeq: b.sentSeq, key: false, kseq: b.keySeq, merged: 0,
        protocol: this.protocol, spectators: b.viewers.size, delayMs: this.delayMs, serverNow: Date.now()
      });
    }
    /* 观战人数变化通知战斗内成员与观战者 */
    this.broadcastCount(b);
  }
  leave(session, msg) {
    const pid = session && session.pid;
    const battleId = String(msg && (msg.battleId || '') || this.byPid.get(pid) || '');
    const b = this.battles.get(battleId);
    if (b) {
      b.viewers.delete(pid);
      this.broadcastCount(b);
    }
    this.byPid.delete(pid);
    if (session && session.conn) {
      try { session.conn.send({ t: 'spectateLeft', battleId: battleId }); } catch (e) {}
    }
  }
  /* p99：客户端发现 seq 缺口后请求快照重同步（只回延迟窗口内的快照） */
  resync(session, msg) {
    const pid = session && session.pid;
    const reqId = String(msg && msg.reqId || '');
    if (!pid) return this.err(session, reqId, 'BAD_REQ', '请先登录');
    const battleId = String(msg && msg.battleId || this.byPid.get(String(pid)) || '');
    const b = this.battles.get(battleId);
    const viewer = b && b.viewers.get(String(pid));
    if (!b || !viewer) return this.err(session, reqId, 'SPEC_GONE', '战斗已结束或不存在');
    this.resyncs++;
    if (session && session.conn) viewer.conn = session.conn;
    const snap = this.snapshotMessage(b);
    if (!snap) {
      this.sendViewer(viewer, {
        t: 'spectateState', waiting: true, battleId: battleId, kind: b.kind, resync: true, reqId: reqId,
        seq: b.sentSeq, prevSeq: b.sentSeq, key: false, kseq: b.keySeq, merged: 0,
        protocol: this.protocol, spectators: b.viewers.size, delayMs: this.delayMs, serverNow: Date.now()
      });
      return;
    }
    this.sendViewer(viewer, Object.assign({ resync: true, reqId: reqId }, snap));
  }
  onOffline(pid) {
    const id = this.byPid.get(String(pid || ''));
    if (!id) return;
    const b = this.battles.get(id);
    if (!b) return;
    const v = b.viewers.get(String(pid));
    if (!v) return;
    v.offlineAt = Date.now();
    v.conn = null;
    this.broadcastCount(b);
  }
  onOnline(pid, conn) {
    const id = this.byPid.get(String(pid || ''));
    if (!id || !conn) return false;
    const b = this.battles.get(id);
    if (!b) { this.byPid.delete(String(pid)); return false; }
    const v = b.viewers.get(String(pid));
    if (!v) { this.byPid.delete(String(pid)); return false; }
    v.conn = conn;
    v.offlineAt = 0;
    try {
      conn.send(Object.assign({ t: 'spectateResume', ok: true, serverNow: Date.now() }, this.publicMeta(b)));
    } catch (e) {}
    const snap = this.snapshotMessage(b);
    if (snap) this.sendViewer(v, snap);
    else {
      this.sendViewer(v, {
        t: 'spectateState', waiting: true, battleId: id, kind: b.kind,
        seq: b.sentSeq, prevSeq: b.sentSeq, key: false, kseq: b.keySeq, merged: 0,
        protocol: this.protocol, spectators: b.viewers.size, delayMs: this.delayMs, serverNow: Date.now()
      });
    }
    if (b.endedAt) this.sendViewer(v, {
      t: 'spectateEnd', battleId: id, kind: b.kind, title: b.meta && b.meta.title,
      spectators: b.viewers.size, seq: b.seq, lastSeq: b.sentSeq, protocol: this.protocol
    });
    this.broadcastCount(b);
    return true;
  }

  /* ---------- 列表 ---------- */
  list(session, msg) {
    const rows = [];
    const now = Date.now();
    for (const b of this.battles.values()) {
      if (b.endedAt) continue;
      const meta = b.meta || {};
      rows.push({
        battleId: b.battleId, kind: b.kind,
        title: meta.title || (b.kind === 'arena' ? '竞技场对战' : '组队战斗'),
        /* p99：模式（1v1 / 2v2 / 3v3 / 4v4）、比分（KOF 胜场）、存活人数 */
        mode: meta.mode || (b.kind === 'teambattle' ? 'pve' : '1v1'),
        round: int(meta.round) || 0, maxRounds: int(meta.maxRounds) || 0, phase: meta.phase || 'turn',
        score: Array.isArray(meta.score) ? meta.score.slice(0, 2) : null,
        alive: Array.isArray(meta.alive) ? meta.alive.slice(0, 2) : null,
        kof: !!meta.kof,
        elapsedMs: Math.max(0, now - (meta.startedAt || now)),
        spectators: this.count(b.battleId), maxSpectators: this.max,
        seq: b.sentSeq, protocol: this.protocol,
        participants: meta.participants || []
      });
    }
    rows.sort(function (a, b) { return b.elapsedMs - a.elapsedMs; });
    if (session && session.conn) {
      try {
        session.conn.send({
          t: 'spectateList', reqId: String(msg && msg.reqId || ''), rows: rows,
          max: this.max, delayMs: this.delayMs, protocol: this.protocol, serverNow: now
        });
      } catch (e) {}
    }
  }
  publicMeta(b) {
    const meta = b.meta || {};
    return {
      battleId: b.battleId, kind: b.kind, maxSpectators: this.max, delayMs: this.delayMs,
      title: meta.title || '', round: int(meta.round) || 0, maxRounds: int(meta.maxRounds) || 0,
      mode: meta.mode || '', phase: meta.phase || 'turn',
      score: Array.isArray(meta.score) ? meta.score.slice(0, 2) : null,
      alive: Array.isArray(meta.alive) ? meta.alive.slice(0, 2) : null,
      kof: !!meta.kof,
      participants: meta.participants || [], spectators: b.viewers.size,
      startedAt: meta.startedAt || 0,
      protocol: this.protocol, seq: b.seq, lastSeq: b.sentSeq, kseq: b.keySeq,
      serverNow: Date.now()
    };
  }
  framePayload(b, payload, frame, prevSeq) {
    const seq = frame ? frame.seq : b.sentSeq;
    const base = prevSeq != null ? prevSeq : seq;
    return Object.assign({ t: 'spectateState', battleId: b.battleId, kind: b.kind }, payload || {}, {
      seq: seq, prevSeq: base,
      key: !!(frame && frame.key), kseq: b.keySeq,
      merged: Math.max(0, seq - base - 1),
      protocol: this.protocol,
      spectators: b.viewers.size, delayMs: this.delayMs, serverNow: Date.now()
    });
  }
  broadcastCount(b) {
    const n = b.viewers.size;
    for (const v of b.viewers.values()) {
      if (v.conn) { try { v.conn.send({ t: 'spectateCount', battleId: b.battleId, spectators: n }); } catch (e) {} }
    }
    /* 战斗内成员也要看到观战人数 */
    const ids = this.battleParticipants(b.battleId);
    for (const pid of ids) {
      const p = this.hall.players && this.hall.players.get(pid);
      if (p && p.send) { try { p.send({ t: 'spectateCount', battleId: b.battleId, spectators: n }); } catch (e) {} }
    }
  }

  /* ---------- 定时：延迟窗口 / 合并下发 / 离线清理 ---------- */
  tick(now) {
    now = Number(now) || Date.now();
    for (const b of Array.from(this.battles.values())) {
      if (!b.viewers.size) {
        if (b.endedAt && now - b.endedAt > OFFLINE_KEEP_MS) this.battles.delete(b.battleId);
        /* 无人观战：推进游标并丢弃过期帧，避免后续加入时补发陈旧积压 */
        let dropped = null;
        while (b.frames.length && b.frames[0].at <= now) dropped = b.frames.shift();
        if (dropped) { b.sentSeq = dropped.seq; b.lastFrame = dropped; b.lastSentAt = now; }
        continue;
      }
      const due = [];
      while (b.frames.length && b.frames[0].at <= now) due.push(b.frames.shift());
      if (due.length) {
        /* 关键帧逐帧必发；普通帧只发最新一帧（合并），并按 frameMinMs 限频。
           被合并的帧仍计入 merged，prevSeq 连续，因此不会误报缺口 */
        const out = due.filter(f => f.key);
        const norm = due.filter(f => !f.key);
        if (norm.length) {
          const newest = norm[norm.length - 1];
          const since = now - (b.lastSentAt || 0);
          if (!this.frameMinMs || since >= this.frameMinMs) out.push(newest);
          else b.frames.unshift(newest);
        }
        out.sort(function (x, y) { return x.seq - y.seq; });
        for (const f of out) this.deliver(b, f);
      }
      for (const [pid, v] of Array.from(b.viewers.entries())) {
        if (v.offlineAt && now - v.offlineAt > OFFLINE_KEEP_MS) {
          b.viewers.delete(pid);
          this.byPid.delete(pid);
        }
      }
    }
    if (now - this.lastPrune > 30000) {
      this.lastPrune = now;
      for (const [id, b] of Array.from(this.battles.entries())) {
        if (b.endedAt && now - b.endedAt > OFFLINE_KEEP_MS) this.battles.delete(id);
      }
    }
  }

  stats() {
    let viewers = 0;
    for (const b of this.battles.values()) if (!b.endedAt) viewers += b.viewers.size;
    return {
      battles: Array.from(this.battles.values()).filter(b => !b.endedAt).length,
      viewers: viewers, max: this.max, delayMs: this.delayMs,
      protocol: this.protocol, frameMinMs: this.frameMinMs, resyncs: this.resyncs
    };
  }
}

module.exports = {
  Spectate, MAX_VIEWERS, DELAY_MS, DELAY_MIN, DELAY_MAX, OFFLINE_KEEP_MS,
  PROTOCOL, FRAME_MIN_MS, FRAME_KEEP, frameKeySig, seqState
};
