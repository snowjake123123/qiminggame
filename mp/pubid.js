/* p93：对外身份脱敏层（出站）与入站白名单（还原）
   - 出站：所有下行帧都经过 sanitize，把「他人的内部 pid」换成 publicId；
     自己保留内部 pid（客户端自识别），AI / 陪练保留原 pid，未知字符串原样放行。
   - 入站：客户端回传的 publicId 统一还原成内部 pid；未知 / 伪造标识明确报错，
     不再静默当成合法 id 进入业务。
   设计要点：按「值」识别身份，因此嵌套对象、数组、以 pid 为键的统计表都能覆盖；
   对象键名同样会做一次映射（覆盖 presence / votes 这类以 pid 为键的结构）。 */
const authIds = require('./auth');
const store = require('./store');

const { isBotId, isPublicId } = authIds;
const MAX_DEPTH = 16;

/* 入站白名单：只有这些字段允许承载「他人身份」。
   注意不含 target：那是魔物 / 战斗目标 id，不是玩家身份。 */
const PEER_KEYS = [
  'pid', 'fromPid', 'targetPid', 'homePid', 'friendPid', 'peerPid', 'to',
  'byPid', 'ownerPid', 'buyerPid', 'sellerPid', 'leaderPid', 'visitorPid',
  'inviterPid', 'matePid', 'hostPid'
];

/* 内部 pid 是否为已知真人（有账号或有落盘档案） */
function knownRealPid(pid) {
  const key = String(pid || '');
  if (!key) return false;
  if (isBotId(key)) return false;
  return authIds.knownReal(key);
}

/* 单值脱敏：他人内部 pid -> publicId；自己 / AI / 非身份字符串原样返回 */
function toPublic(value, viewerPid) {
  const key = String(value == null ? '' : value);
  if (!key) return value;
  if (viewerPid && key === String(viewerPid)) return value;
  if (isPublicId(key) || isBotId(key)) return value;
  if (!knownRealPid(key)) return value;
  const pub = authIds.publicIdOf(key);
  return pub && pub !== key ? pub : value;
}

/* 结构共享的深度脱敏：未变化的分支直接复用原对象，避免每帧全量复制 */
function sanitize(value, viewerPid, depth) {
  depth = depth || 0;
  if (typeof value === 'string') return toPublic(value, viewerPid);
  if (!value || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return value;
  if (Array.isArray(value)) {
    let out = null;
    for (let i = 0; i < value.length; i++) {
      const cur = value[i];
      const next = sanitize(cur, viewerPid, depth + 1);
      if (next !== cur) {
        if (!out) out = value.slice();
        out[i] = next;
      }
    }
    return out || value;
  }
  /* 只处理普通对象；Date / Buffer 等原样放行 */
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  let out = null;
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const cur = value[k];
    const next = sanitize(cur, viewerPid, depth + 1);
    const wireKey = toPublic(k, viewerPid);
    const keyChanged = wireKey !== k;
    if (next !== cur || keyChanged) {
      if (!out) out = Object.assign({}, value);
      if (keyChanged) delete out[k];
      /* 防御性：客户端可构造 __proto__ 等键，避免脱敏层改写原型 */
      if (wireKey === '__proto__' || wireKey === 'constructor' || wireKey === 'prototype') {
        Object.defineProperty(out, wireKey, { value: next, enumerable: true, configurable: true, writable: true });
      } else {
        out[wireKey] = next;
      }
    }
  }
  return out || value;
}

/* 给连接挂出站脱敏：viewer 通过 getPid() 实时读取（hello 前为空） */
function wrapConn(conn, getPid) {
  if (!conn || typeof conn.send !== 'function' || conn.__pubidWrapped) return conn;
  const rawSend = conn.send.bind(conn);
  conn.send = function (payload) {
    let viewer = '';
    try { viewer = String((typeof getPid === 'function' ? getPid() : '') || ''); } catch (e) { viewer = ''; }
    return rawSend(sanitize(payload, viewer));
  };
  conn.__pubidWrapped = true;
  return conn;
}

/* 单值入站还原：返回 { ok, pid, code } */
function resolvePeer(raw, selfPid) {
  const v = String(raw == null ? '' : raw);
  if (!v) return { ok: true, pid: '' };
  if (selfPid && v === String(selfPid)) return { ok: true, pid: v };
  if (isPublicId(v)) {
    const pid = authIds.resolveId(v);
    if (pid && pid !== v && (knownRealPid(pid) || isBotId(pid))) return { ok: true, pid: pid };
    return { ok: false, pid: '', code: 'E_PEER_UNKNOWN' };
  }
  if (isBotId(v)) return { ok: true, pid: v };
  if (knownRealPid(v)) return { ok: true, pid: v };
  return { ok: false, pid: '', code: 'E_PEER_UNKNOWN' };
}

/* 整帧入站还原：原地改写白名单字段；失败返回 { ok:false, field, value } */
function resolveInbound(msg, selfPid) {
  if (!msg || typeof msg !== 'object') return { ok: true };
  for (let i = 0; i < PEER_KEYS.length; i++) {
    const k = PEER_KEYS[i];
    const raw = msg[k];
    if (typeof raw !== 'string' || !raw) continue;
    const r = resolvePeer(raw, selfPid);
    if (!r.ok) return { ok: false, field: k, value: raw };
    msg[k] = r.pid;
  }
  /* 团队战 / 竞技场团队战：target 只对 member 目标携带 pid */
  const target = msg.target;
  if (target && typeof target === 'object' && !Array.isArray(target) && typeof target.pid === 'string' && target.pid) {
    const kind = String(target.kind || '');
    if (!kind || kind === 'member') {
      const r = resolvePeer(target.pid, selfPid);
      if (!r.ok) return { ok: false, field: 'target.pid', value: target.pid };
      target.pid = r.pid;
    }
  }
  return { ok: true };
}

module.exports = {
  PEER_KEYS, toPublic, sanitize, wrapConn, resolvePeer, resolveInbound,
  knownRealPid, isBotId, isPublicId
};
