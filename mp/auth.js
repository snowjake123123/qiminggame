/* p91/p96：身份绑定（服务端权威）
   - 登录/建档时下发不可猜测的会话令牌（crypto.randomBytes），只把 sha256 落盘
   - 后续 hello 必须带令牌，且令牌与 pid 绑定；公开快照只暴露不透明 publicId
   - 老客户端（无令牌）重绑只接受精确内部 pid，不再把 publicId 还原成 pid；
     还必须同时满足：无已认证在线会话、来源指纹匹配（设备 / IP）、
     同一 IP 24 小时最多 1 次、连续失败达到阈值即锁定，全部结果写审计
   - 重绑成功会轮换令牌并立即吊销该 pid 的其它在线会话，旧令牌同时失效
   - 协议兼容：仍接受旧客户端把 pid 放在 msg.pid；令牌字段可放 msg.token 或 msg.authToken */
const crypto = require('crypto');
const store = require('./store');

const TOKEN_BYTES = 32;
const PID_MAX = 64;
/* p96：同一来源 IP 24 小时只允许 1 次 legacy 重绑；连续 5 次来源校验失败锁定 24 小时 */
const REBIND_MAX_PER_DAY = 1;
const REBIND_WINDOW_MS = 24 * 3600 * 1000;
const REBIND_FAIL_MAX = 5;
const REBIND_LOCK_MS = 24 * 3600 * 1000;
const PUBLIC_RE = /^u[0-9a-f]{24}$/;

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}
function newToken() {
  return crypto.randomBytes(TOKEN_BYTES).toString('hex');
}
function newPublicId() {
  return 'u' + crypto.randomBytes(12).toString('hex');
}
/* p93：AI / 陪练不是真人账号，对外保留原 pid，不生成 publicId */
const BOT_RE = /^(ai_|rk_)/;
function isBotId(pid) { return BOT_RE.test(String(pid || '')); }
function isPublicId(v) { return PUBLIC_RE.test(String(v || '')); }
function safeEq(a, b) {
  const x = Buffer.from(String(a || ''), 'utf8');
  const y = Buffer.from(String(b || ''), 'utf8');
  if (x.length !== y.length || x.length === 0) return false;
  try { return crypto.timingSafeEqual(x, y); } catch (e) { return false; }
}

class Auth {
  constructor(opts) {
    opts = opts || {};
    this.sessionsFn = opts.sessions || function () { return []; };
    this.onAudit = opts.audit || function () {};
    /* p96：重绑成功后由 server 注入，负责立即踢掉该 pid 的其它在线会话 */
    this.revokeFn = opts.revoke || function () {};
    this.data = null;
    this.rev = -1;
    this.byPublic = new Map();
    this.pidToPublic = new Map();
  }
  ensure() {
    const d = store.authAll();
    const rev = typeof store.authRev === 'function' ? store.authRev() : 0;
    if (this.data !== d || this.rev !== rev) {
      this.data = d;
      this.rev = rev;
      this.rebuild();
    }
    return this.data;
  }
  rebuild() {
    this.byPublic = new Map();
    this.pidToPublic = new Map();
    /* p96：按来源 IP 记录 legacy 重绑次数，跨重启仍生效 */
    if (!this.data.rebinds || typeof this.data.rebinds !== 'object' || Array.isArray(this.data.rebinds)) {
      this.data.rebinds = {};
    }
    const accounts = (this.data && this.data.accounts) || {};
    for (const pid of Object.keys(accounts)) {
      const rec = accounts[pid];
      if (!rec || !rec.publicId) continue;
      this.byPublic.set(rec.publicId, pid);
      this.pidToPublic.set(pid, rec.publicId);
    }
    /* p93：links 覆盖尚未绑定账号的老档案 / 离线玩家 */
    const links = (this.data && this.data.links) || {};
    for (const pid of Object.keys(links)) {
      const pub = String(links[pid] || '');
      if (!pub) continue;
      if (!this.pidToPublic.has(pid)) this.pidToPublic.set(pid, pub);
      if (!this.byPublic.has(pub)) this.byPublic.set(pub, pid);
    }
  }
  account(pid) {
    this.ensure();
    return (this.data.accounts || {})[String(pid || '')] || null;
  }
  /* 已知真人身份：有账号记录或至少有落盘档案（AI/陪练不算） */
  knownReal(pid) {
    const key = String(pid || '');
    if (!key || isBotId(key)) return false;
    if (this.account(key)) return true;
    const all = store.allProfiles ? store.allProfiles() : null;
    return !!(all && all[key]);
  }
  /* p93：为已知真人分配稳定的 publicId（首次遇到时生成并持久化） */
  ensureLink(pid) {
    const key = String(pid || '');
    if (!key || isBotId(key)) return '';
    this.ensure();
    if (this.pidToPublic.has(key)) return this.pidToPublic.get(key);
    if (!this.knownReal(key)) return '';
    let pub = newPublicId();
    let guard = 0;
    while (this.byPublic.has(pub) && guard < 20) { pub = newPublicId(); guard++; }
    store.authLinkSave(key, pub);
    this.ensure();
    return this.pidToPublic.get(key) || '';
  }
  publicIdOf(pid) {
    const key = String(pid || '');
    if (!key) return '';
    this.ensure();
    if (this.pidToPublic.has(key)) return this.pidToPublic.get(key);
    const minted = this.ensureLink(key);
    return minted || key;
  }
  /* 客户端回传的 peer id 可能是 publicId，也可能是自己的真实 pid；统一还原为内部 pid */
  resolveId(value) {
    const key = String(value == null ? '' : value);
    if (!key) return key;
    this.ensure();
    return this.byPublic.get(key) || key;
  }
  verify(pid, token) {
    const rec = this.account(pid);
    if (!rec || !rec.tokenHash || !token) return false;
    return safeEq(rec.tokenHash, sha256(token));
  }
  liveAuthed(pid) {
    const list = this.sessionsFn() || [];
    for (const s of list) {
      if (s && s !== null && s.pid === pid && s.authed) return s;
    }
    return null;
  }
  audit(entry) {
    try { this.onAudit(entry); } catch (e) {}
  }
  /* p96：来源指纹。客户端会携带本机持久化的 deviceId；老客户端没有时退回 IP。
     两者都只在本机/服务端保存，publicId 与 pid 都不会泄露该指纹。 */
  sourceOf(session, msg) {
    const ip = String((session && session.ip) || 'unknown').replace(/^::ffff:/i, '').slice(0, 64);
    const ua = String((session && session.ua) || '').slice(0, 160);
    const device = String((msg && (msg.deviceId || msg.device)) || '').slice(0, 128);
    const key = device ? ('d:' + sha256(device)) : ('ip:' + ip);
    return { ip: ip, uaHash: sha256(ua).slice(0, 16), device: device ? sha256(device) : '', key: key };
  }
  rememberSource(rec, src) {
    if (!rec || !src) return;
    if (!Array.isArray(rec.sources)) rec.sources = [];
    rec.sources = rec.sources.filter(function (k) { return k !== src.key; });
    rec.sources.push(src.key);
    if (rec.sources.length > 5) rec.sources = rec.sources.slice(-5);
    rec.bindSource = src.key;
    rec.bindIp = src.ip;
    rec.bindUaHash = src.uaHash;
    rec.lastSourceAt = Date.now();
  }
  ipRow(ip) {
    this.ensure();
    const key = String(ip || 'unknown');
    let row = this.data.rebinds[key];
    if (!row || typeof row !== 'object') {
      row = { lastAt: 0, lastOkAt: 0, count: 0, lastPid: '', lastResult: '' };
      this.data.rebinds[key] = row;
    }
    return row;
  }
  touchMeta() {
    try { if (typeof store.authTouch === 'function') store.authTouch(); } catch (e) {}
  }
  /* 只有“来源指纹不匹配”计入连续失败，避免攻击者用 publicId/在线会话探测把受害者锁死 */
  noteRebindFail(rec, pid, src, why, now) {
    if (!rec) return;
    const last = Number(rec.lastRebindFailAt) || 0;
    const win = now - last < REBIND_WINDOW_MS;
    rec.rebindFails = (win ? Math.max(0, Number(rec.rebindFails) || 0) : 0) + 1;
    rec.lastRebindFailAt = now;
    if (rec.rebindFails >= REBIND_FAIL_MAX) rec.rebindLockUntil = now + REBIND_LOCK_MS;
    this.persist(pid, rec);
    const row = this.ipRow(src && src.ip);
    row.lastAt = now;
    row.lastResult = why;
    row.lastPid = pid;
    this.touchMeta();
  }
  persist(pid, rec) {
    store.authSave(pid, rec);
    this.rebuild();
    /* 令牌绑定必须立刻持久化：崩溃后重新绑定会把老客户端锁在门外 */
    try { store.flush(); } catch (e) { console.error('[auth] persist failed', e.message); }
  }
  issue(pid, opts) {
    opts = opts || {};
    this.ensure();
    const now = Date.now();
    let rec = this.account(pid);
    const token = newToken();
    if (!rec) {
      /* p93：优先沿用已下发给别人的既有 publicId，避免老档案上线后标识漂移 */
      let publicId = store.authPublicOf(pid);
      if (!publicId) {
        publicId = newPublicId();
        let guard = 0;
        while (this.byPublic.has(publicId) && guard < 20) { publicId = newPublicId(); guard++; }
      }
      rec = {
        publicId: publicId, tokenHash: sha256(token), createdAt: now, updatedAt: now,
        legacy: false, rebindCount: 0, lastRebindAt: 0, lastLoginAt: now,
        sources: [], bindSource: '', bindIp: '', bindUaHash: '', lastSourceAt: 0,
        rebindFails: 0, lastRebindFailAt: 0, rebindLockUntil: 0, lastRebindIp: ''
      };
    } else {
      if (!rec.publicId) rec.publicId = store.authPublicOf(pid) || newPublicId();
      rec.tokenHash = sha256(token);
      rec.updatedAt = now;
      rec.lastLoginAt = now;
      if (opts.legacyRebind) {
        rec.legacy = true;
        rec.rebindCount = Math.max(0, Number(rec.rebindCount) || 0) + 1;
        rec.lastRebindAt = now;
        rec.lastRebindIp = (opts.source && opts.source.ip) || '';
        rec.rebindFails = 0;
        rec.rebindLockUntil = 0;
      }
    }
    this.rememberSource(rec, opts.source);
    this.persist(pid, rec);
    return { token: token, rec: rec, publicId: rec.publicId };
  }
  /* 返回 { ok, pid, token, publicId, created, rebound, code }
     - 同一条连接重复 hello：幂等放行（测试与客户端重试都需要）
     - 带令牌：校验绑定，成功后把当前来源记入可信来源
     - 无令牌且从未绑定：首次建档/老账号迁移，签发令牌
     - 无令牌且已绑定：legacy 重绑。只接受精确内部 pid（绝不把 publicId 还原成 pid），
       且必须无在线会话、来源指纹匹配、同 IP 24h 未重绑过、未连续失败锁定 */
  authenticate(session, msg) {
    this.ensure();
    const raw = String((msg && msg.pid) || '').slice(0, PID_MAX);
    const token = String((msg && (msg.token || msg.authToken)) || '').slice(0, 256);
    const src = this.sourceOf(session, msg);
    const now = Date.now();
    /* p96：publicId 是公开寻址标识，永远不能用于无令牌重绑；直接 helloErr 并审计 */
    if (!token && isPublicId(raw)) {
      const owner = this.byPublic.get(raw) || '';
      this.audit({ kind: 'auth_reject', pid: owner, why: 'rebind_public_id', at: now, ip: src.ip });
      return { ok: false, code: 'E_AUTH_REBIND_PUBLIC' };
    }
    /* 带令牌时允许把 publicId 还原为内部 pid（令牌才是凭证）；无令牌只认同一个精确 pid */
    const pid = token ? this.resolveId(raw) : raw;
    if (!pid) return { ok: false, code: 'E_AUTH' };
    /* 未知的 publicId 形状不允许新建账号，避免抢占不透明标识 */
    if (PUBLIC_RE.test(String(pid)) && !this.account(pid)) return { ok: false, code: 'E_AUTH' };
    if (session && session.pid && session.pid === pid && session.authed) {
      return {
        ok: true, pid: pid, token: session.token || '', publicId: this.publicIdOf(pid),
        created: false, rebound: false, repeat: true
      };
    }
    if (token) {
      if (!this.verify(pid, token)) {
        this.audit({ kind: 'auth_reject', pid: pid, why: 'token_mismatch', at: now, ip: src.ip });
        return { ok: false, code: 'E_AUTH' };
      }
      const rec = this.account(pid);
      rec.lastLoginAt = now;
      rec.updatedAt = now;
      /* 最近一次成功令牌登录的来源即当前可信设备，后续丢失令牌时按它校验 */
      this.rememberSource(rec, src);
      this.persist(pid, rec);
      return { ok: true, pid: pid, token: token, publicId: rec.publicId, created: false, rebound: false };
    }
    const rec = this.account(pid);
    if (!rec) {
      const out = this.issue(pid, { source: src });
      this.audit({ kind: 'auth_bind', pid: pid, why: 'first_bind', at: now, ip: src.ip });
      return { ok: true, pid: pid, token: out.token, publicId: out.publicId, created: true, rebound: false };
    }
    /* 已绑定但本次没带令牌：不能静默信任 */
    const live = this.liveAuthed(pid);
    if (live) {
      this.audit({ kind: 'auth_reject', pid: pid, why: 'token_required_live', at: now, ip: src.ip });
      return { ok: false, code: 'E_AUTH' };
    }
    if (Number(rec.rebindLockUntil) > now) {
      this.audit({ kind: 'auth_reject', pid: pid, why: 'rebind_locked', at: now, ip: src.ip });
      return { ok: false, code: 'E_AUTH_LOCKED' };
    }
    const row = this.ipRow(src.ip);
    if (Number(row.lastOkAt) > 0 && now - Number(row.lastOkAt) < REBIND_WINDOW_MS) {
      this.audit({
        kind: 'auth_reject', pid: pid, why: 'rebind_ip_quota', at: now, ip: src.ip,
        lastPid: String(row.lastPid || ''), windowMs: REBIND_WINDOW_MS
      });
      return { ok: false, code: 'E_AUTH_REBIND_LIMIT' };
    }
    const sources = Array.isArray(rec.sources) ? rec.sources : [];
    if (sources.length && sources.indexOf(src.key) < 0) {
      this.audit({
        kind: 'auth_reject', pid: pid, why: 'rebind_source_mismatch', at: now,
        ip: src.ip, source: src.key
      });
      this.noteRebindFail(rec, pid, src, 'rebind_source_mismatch', now);
      return { ok: false, code: 'E_AUTH' };
    }
    const out = this.issue(pid, { legacyRebind: true, source: src });
    row.lastAt = now;
    row.lastOkAt = now;
    row.count = Math.max(0, Number(row.count) || 0) + 1;
    row.lastPid = pid;
    row.lastResult = 'ok';
    this.touchMeta();
    this.audit({
      kind: 'auth_rebind', pid: pid, why: 'legacy_no_token', at: now,
      ip: src.ip, source: src.key, count: row.count
    });
    /* 旧令牌已在 issue 中轮换；其它在线会话立即失效并由 server 断开 */
    try { this.revokeFn(pid, session); } catch (e) {}
    return { ok: true, pid: pid, token: out.token, publicId: out.publicId, created: false, rebound: true };
  }
}

const shared = new Auth();

module.exports = {
  Auth, REBIND_MAX_PER_DAY, REBIND_FAIL_MAX, REBIND_WINDOW_MS, REBIND_LOCK_MS, PID_MAX,
  sha256, newToken, newPublicId, safeEq, isBotId, isPublicId, PUBLIC_RE,
  /* 只读辅助：hall 等模块用共享实例把内部 pid 映射成公开标识 */
  publicIdOf: function (pid) { return shared.publicIdOf(pid); },
  resolveId: function (v) { return shared.resolveId(v); },
  knownReal: function (pid) { return shared.knownReal(pid); }
};
