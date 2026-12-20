/* p83：观战（竞技场 1v1 / 队伍 PK / 回合制组队战斗）
   - 只读：观战者不进入 byPid，所有操作消息在 server 层与战斗层双重拒绝
   - 延迟：战斗帧先入缓冲，SPECT_DELAY_MS（默认 3500，范围 3000–5000）后才下发
   - 上限：每场最多 20 人（QM_SPEC_MAX 可调），满员拒绝
   - 重连：60 秒内断线保留观战位，重连后补发最新延迟帧
   - 隐藏私有信息：只下发血量 / 战力 / 行动条 / 技能名 / 公开日志，
     不下发背包、金币、精确攻防与经验 */
const MAX_VIEWERS = Math.max(1, Math.min(50, parseInt(process.env.QM_SPEC_MAX || '', 10) || 20));
const DELAY_MIN = 3000;
const DELAY_MAX = 5000;
const DELAY_MS = Math.max(DELAY_MIN, Math.min(DELAY_MAX,
  parseInt(process.env.QM_SPEC_DELAY || '', 10) || 3500));
const OFFLINE_KEEP_MS = 60000;
const FRAME_KEEP = 40;

function int(v) { return Math.round(Number(v) || 0); }

class Spectate {
  constructor(hall, opts) {
    opts = opts || {};
    this.hall = hall;
    this.max = Math.max(1, int(opts.max) || MAX_VIEWERS);
    this.delayMs = Math.max(DELAY_MIN, Math.min(DELAY_MAX, int(opts.delayMs) || DELAY_MS));
    this.battles = new Map();   // battleId -> { kind, battle, meta, frames, viewers:Map(pid->viewer), endedAt }
    this.byPid = new Map();     // pid -> battleId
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
      frames: [], viewers: new Map(), endedAt: 0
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
    if (b.kind === 'arena') return (b.battle.members || []).map(function (m) { return String(m.pid); });
    return (b.battle.members || []).map(function (m) { return String(m.pid); });
  }
  /* 战斗帧入延迟缓冲。build 必须只返回可公开字段 */
  push(battleId, build) {
    const b = this.battles.get(String(battleId));
    if (!b || b.endedAt) return;
    let payload = null;
    try { payload = typeof build === 'function' ? build() : build; } catch (e) { return; }
    if (!payload) return;
    b.frames.push({ at: Date.now() + this.delayMs, payload: payload });
    if (b.frames.length > FRAME_KEEP) b.frames.splice(0, b.frames.length - FRAME_KEEP);
  }
  end(battleId, payload) {
    const b = this.battles.get(String(battleId));
    if (!b) return;
    b.endedAt = Date.now();
    const out = Object.assign({
      t: 'spectateEnd', battleId: b.battleId, kind: b.kind,
      title: (b.meta && b.meta.title) || '', spectators: b.viewers.size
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
    viewer.name = session.name || pid;
    b.viewers.set(pid, viewer);
    this.byPid.set(pid, battleId);
    const meta = this.publicMeta(b);
    this.sendViewer(viewer, Object.assign({ t: 'spectateStart', reqId: reqId, ok: true, serverNow: Date.now() }, meta));
    /* 补发最近一帧已经过延迟窗口的帧；没有则先发等待态 */
    const now = Date.now();
    let latest = null;
    for (let i = b.frames.length - 1; i >= 0; i--) {
      if (b.frames[i].at <= now) { latest = b.frames[i].payload; break; }
    }
    if (latest) this.sendViewer(viewer, this.framePayload(b, latest));
    else this.sendViewer(viewer, Object.assign({ t: 'spectateState', waiting: true, battleId: battleId, serverNow: now }, meta));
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
    let latest = null;
    const now = Date.now();
    for (let i = b.frames.length - 1; i >= 0; i--) {
      if (b.frames[i].at <= now) { latest = b.frames[i].payload; break; }
    }
    if (latest) this.sendViewer(v, this.framePayload(b, latest));
    if (b.endedAt) this.sendViewer(v, { t: 'spectateEnd', battleId: id, kind: b.kind, title: b.meta && b.meta.title, spectators: b.viewers.size });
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
        round: int(meta.round) || 0, phase: meta.phase || 'turn',
        elapsedMs: Math.max(0, now - (meta.startedAt || now)),
        spectators: this.count(b.battleId), maxSpectators: this.max,
        participants: meta.participants || []
      });
    }
    rows.sort(function (a, b) { return b.elapsedMs - a.elapsedMs; });
    if (session && session.conn) {
      try {
        session.conn.send({ t: 'spectateList', reqId: String(msg && msg.reqId || ''), rows: rows, max: this.max, delayMs: this.delayMs, serverNow: now });
      } catch (e) {}
    }
  }
  publicMeta(b) {
    const meta = b.meta || {};
    return {
      battleId: b.battleId, kind: b.kind, maxSpectators: this.max, delayMs: this.delayMs,
      title: meta.title || '', round: int(meta.round) || 0, maxRounds: int(meta.maxRounds) || 0,
      participants: meta.participants || [], spectators: b.viewers.size,
      startedAt: meta.startedAt || 0, serverNow: Date.now()
    };
  }
  framePayload(b, payload) {
    return Object.assign({ t: 'spectateState', battleId: b.battleId, kind: b.kind }, payload || {}, {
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

  /* ---------- 定时：延迟窗口 / 离线清理 ---------- */
  tick(now) {
    now = Number(now) || Date.now();
    for (const b of Array.from(this.battles.values())) {
      if (!b.viewers.size) {
        if (b.endedAt && now - b.endedAt > OFFLINE_KEEP_MS) this.battles.delete(b.battleId);
        continue;
      }
      const due = [];
      while (b.frames.length && b.frames[0].at <= now) due.push(b.frames.shift().payload);
      if (due.length) {
        const latest = due[due.length - 1];
        const payload = this.framePayload(b, latest);
        for (const v of b.viewers.values()) {
          if (!v.conn) continue;
          if (v.ended) continue;
          this.sendViewer(v, payload);
        }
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
    return { battles: Array.from(this.battles.values()).filter(b => !b.endedAt).length, viewers: viewers, max: this.max, delayMs: this.delayMs };
  }
}

module.exports = { Spectate, MAX_VIEWERS, DELAY_MS, DELAY_MIN, DELAY_MAX, OFFLINE_KEEP_MS };
