/* p91/p96：身份绑定（服务端权威）
   - 登录/建档时下发不可猜测的会话令牌（crypto.randomBytes），只把 sha256 落盘
   - 后续 hello 必须带令牌，且令牌与 pid 绑定；公开快照只暴露不透明 publicId
   - 老客户端（无令牌）重绑只接受精确内部 pid，不再把 publicId 还原成 pid；
     还必须同时满足：无已认证在线会话、来源指纹匹配（设备 / IP）、
     同一 IP 24 小时最多 1 次、连续失败达到阈值即锁定，全部结果写审计
   - 重绑成功会轮换令牌并立即吊销该 pid 的其它在线会话，旧令牌同时失效
   - 协议兼容：仍接受旧客户端把 pid 放在 msg.pid；令牌字段可放 msg.token 或 msg.authToken */

/* p101：未绑定老档案认领（修复 p99 首个 hello 即可抢档）
   - 有落盘档案但没有账号记录 = 未绑定老档案，仅凭内部 pid 不再自动建档
   - 合法路径 A：本地存档持有证明（昵称 + 角色 + 最高层 + 服务端钱包金币/钻石 + 背包 uid）
   - 合法路径 B：管理员一次性迁移码（按 pid 发放，只存哈希，单次有效，可设 TTL）
   - 证明不足一律拒绝并审计；管理员可用迁移码做恢复（对已绑定账号同样适用）
   - 并发认领只有一个能成功：校验与签发在同一同步段内完成，迁移码先消费后签发 */
const crypto = require('crypto');
const store = require('./store');

const TOKEN_BYTES = 32;
const PID_MAX = 64;
/* p96：同一来源 IP 24 小时只允许 1 次 legacy 重绑；连续 5 次来源校验失败锁定 24 小时 */
const REBIND_MAX_PER_DAY = 1;
const REBIND_WINDOW_MS = 24 * 3600 * 1000;
const REBIND_FAIL_MAX = 5;
const REBIND_LOCK_MS = 24 * 3600 * 1000;
/* p101：认领限频。失败按「档案 + 来源」计数，避免攻击者用错误证明把受害者锁死；
   来源 IP 再设一层日上限，防止换设备轮询爆破钱包余额 / 背包 uid。 */
const CLAIM_FAIL_MAX = 8;
const CLAIM_FAIL_WINDOW_MS = 24 * 3600 * 1000;
const CLAIM_LOCK_MS = 3600 * 1000;
const CLAIM_IP_MAX_PER_DAY = 50;
const CLAIM_IP_WINDOW_MS = 24 * 3600 * 1000;
/* p101：迁移码 16 位、去掉易混字符，只存 sha256；默认 24 小时，管理员最长可发 7 天 */
const CLAIM_CODE_LEN = 16;
const CLAIM_CODE_TTL_MS = 24 * 3600 * 1000;
const CLAIM_CODE_MAX_TTL_MS = 7 * 24 * 3600 * 1000;
const CLAIM_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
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
/* p101：迁移码归一化（大写、去掉分隔符），落盘只保存 sha256 */
function normalizeClaimCode(v) {
  return String(v == null ? '' : v).toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 64);
}
function newClaimCode() {
  const bytes = crypto.randomBytes(CLAIM_CODE_LEN);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += CLAIM_ALPHABET.charAt(bytes[i] % CLAIM_ALPHABET.length);
  return s;
}
function formatClaimCode(code) {
  return String(code || '').replace(/(.{4})(?=.)/g, '$1-');
}
/* 有服务端可验证的老档案特征；新建的空档案不算「老档案」 */
function legacyHasData(p) {
  if (!p || typeof p !== 'object') return false;
  if (Number(p.walletImportedAt) > 0) return true;
  if (Number(p.gold) > 0 || Number(p.diamond) > 0) return true;
  if (Number(p.level) > 1 || Number(p.maxFloor) > 1) return true;
  if (p.inv && p.inv.items && Object.keys(p.inv.items).length) return true;
  if (p.build && Object.keys(p.build).length) return true;
  if (Array.isArray(p.cardGear) && p.cardGear.length) return true;
  if (String(p.name || '')) return true;
  return false;
}
/* 本地存档持有证明：昵称 / 角色 / 最高层 / 服务端钱包余额 / 背包 uid+模板 全部一致。
   钱包余额不对外曝光；uid 是客户端顺序号、容易被枚举，因此必须同时证明 uid 对应的模板，
   只发 uid 列表不算持有证明。 */
function verifyClaimProof(prof, claim) {
  if (!prof || !claim || typeof claim !== 'object') return { ok: false, why: 'claim_proof_missing' };
  if (!(Number(prof.walletImportedAt) > 0)) return { ok: false, why: 'claim_no_wallet' };
  const name = String(claim.name == null ? '' : claim.name).trim();
  if (!prof.name || !name || name !== String(prof.name)) return { ok: false, why: 'claim_name_mismatch' };
  if (String(claim.hero || '') !== String(prof.hero || '')) return { ok: false, why: 'claim_hero_mismatch' };
  const floor = Math.round(Number(claim.maxFloor) || 0);
  if (floor !== Math.round(Number(prof.maxFloor) || 0)) return { ok: false, why: 'claim_floor_mismatch' };
  const gold = Math.round(Number(claim.gold));
  const diamond = Math.round(Number(claim.diamond));
  if (!Number.isFinite(gold) || !Number.isFinite(diamond)) return { ok: false, why: 'claim_wallet_missing' };
  if (gold !== Math.round(Number(prof.gold) || 0) || diamond !== Math.round(Number(prof.diamond) || 0)) {
    return { ok: false, why: 'claim_wallet_mismatch' };
  }
  const inv = prof.inv && prof.inv.items ? prof.inv.items : {};
  const itemCount = Object.keys(inv).length;
  const list = Array.isArray(claim.items) ? claim.items : [];
  let hit = 0;
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const k = String(raw.uid == null ? '' : raw.uid);
    const it = k ? inv[k] : null;
    if (!it) continue;
    if (Number(it.tplId) !== Number(raw.tplId)) continue;
    hit++;
  }
  const secret = gold > 0 || diamond > 0;
  if (itemCount === 0 && !secret) return { ok: false, why: 'claim_no_secret' };
  const need = secret ? Math.min(2, itemCount) : Math.min(3, itemCount);
  if (hit < need) return { ok: false, why: 'claim_item_mismatch' };
  return { ok: true, why: '', hit: hit, need: need };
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
    /* p101：未绑定老档案的一次性迁移码 / 认领失败计数（只存哈希与计数） */
    for (const key of ['claimCodes', 'claimFails', 'claimIps']) {
      if (!this.data[key] || typeof this.data[key] !== 'object' || Array.isArray(this.data[key])) {
        this.data[key] = {};
      }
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
    /* p101：来源 IP 行数设上限，避免伪造代理头把审计表撑大 */
    this.pruneRows(this.data.rebinds, 4096, Date.now(), REBIND_WINDOW_MS, 'lastAt');
    const key = String(ip || 'unknown');
    let row = this.data.rebinds[key];
    if (!row || typeof row !== 'object') {
      row = { lastAt: 0, lastOkAt: 0, count: 0, lastPid: '', lastResult: '' };
      this.data.rebinds[key] = row;
    }
    return row;
  }
  /* 过期行先清，仍超限则按最近时间淘汰最旧 */
  pruneRows(map, limit, now, windowMs, atKey) {
    if (!map || typeof map !== 'object') return;
    const keys = Object.keys(map);
    if (keys.length <= limit) return;
    for (const k of keys) {
      const r = map[k];
      if (!r || typeof r !== 'object' || now - Number(r[atKey] || 0) > windowMs) delete map[k];
    }
    const rest = Object.keys(map).sort(function (a, b) {
      return Number(map[a][atKey] || 0) - Number(map[b][atKey] || 0);
    });
    while (rest.length > limit) delete map[rest.shift()];
  }
  touchMeta() {
    try { if (typeof store.authTouch === 'function') store.authTouch(); } catch (e) {}
  }
  /* p101：未绑定老档案（有落盘档案、无账号记录）。不调用 store.profile，避免顺手造出空档案 */
  legacyProfile(pid) {
    const key = String(pid || '');
    if (!key || isBotId(key)) return null;
    const all = store.allProfiles ? store.allProfiles() : null;
    const p = all && all[key];
    return legacyHasData(p) ? p : null;
  }
  claimMeta(name) {
    this.ensure();
    const d = this.data;
    if (!d[name] || typeof d[name] !== 'object' || Array.isArray(d[name])) d[name] = {};
    return d[name];
  }
  findClaimCode(code) {
    const norm = normalizeClaimCode(code);
    if (norm.length < 8) return null;
    const hash = sha256(norm);
    const codes = this.claimMeta('claimCodes');
    for (const pid of Object.keys(codes)) {
      const row = codes[pid];
      if (!row || typeof row !== 'object' || !row.hash) continue;
      if (safeEq(row.hash, hash)) return { pid: pid, row: row };
    }
    return null;
  }
  /* 管理员：为指定 pid 发一次性迁移码（已绑定账号也可用于「令牌/设备全丢」的恢复） */
  issueClaimCode(pid, opts) {
    opts = opts || {};
    this.ensure();
    const key = String(pid || '');
    if (!key || isBotId(key)) return { ok: false, code: 'E_PID' };
    if (this.liveAuthed(key)) return { ok: false, code: 'E_AUTH_ONLINE' };
    const now = Date.now();
    const ttl = Math.max(60000, Math.min(CLAIM_CODE_MAX_TTL_MS, Math.round(Number(opts.ttlMs) || CLAIM_CODE_TTL_MS)));
    const code = newClaimCode();
    const codes = this.claimMeta('claimCodes');
    /* 顺手清理过期迁移码，避免长期累积 */
    for (const key0 of Object.keys(codes)) {
      const r0 = codes[key0];
      if (!r0 || !(Number(r0.exp) > now)) delete codes[key0];
    }
    codes[key] = {
      hash: sha256(normalizeClaimCode(code)), at: now, exp: now + ttl,
      by: String(opts.by || 'admin').slice(0, 32), ip: String(opts.ip || '').slice(0, 64)
    };
    this.touchMeta();
    try { store.flush(); } catch (e) {}
    this.audit({
      kind: 'auth_migrate_issue', pid: key, why: 'claim_code', at: now,
      ip: String(opts.ip || ''), source: '', expiresAt: now + ttl
    });
    return { ok: true, pid: key, code: formatClaimCode(code), expiresAt: now + ttl };
  }
  revokeClaimCode(pid, opts) {
    opts = opts || {};
    const key = String(pid || '');
    if (!key) return { ok: false, code: 'E_PID' };
    const codes = this.claimMeta('claimCodes');
    const had = !!codes[key];
    if (had) { delete codes[key]; this.touchMeta(); }
    this.audit({ kind: 'auth_migrate_revoke', pid: key, why: had ? 'revoked' : 'none', at: Date.now(), ip: String(opts.ip || '') });
    return { ok: true, pid: key, revoked: had };
  }
  /* 清除该 pid 的认领失败锁定（管理员恢复时使用） */
  clearClaimLock(pid, opts) {
    opts = opts || {};
    const key = String(pid || '');
    const fails = this.claimMeta('claimFails');
    let cleared = 0;
    for (const k of Object.keys(fails)) {
      if (k === key || k.indexOf(key + '|') === 0) { delete fails[k]; cleared++; }
    }
    if (cleared) this.touchMeta();
    this.audit({ kind: 'auth_migrate_clear', pid: key, why: 'clear_claim_lock', at: Date.now(), ip: String(opts.ip || ''), cleared: cleared });
    return { ok: true, pid: key, cleared: cleared };
  }
  claimStatus(pid) {
    this.ensure();
    const key = String(pid || '');
    const rec = this.account(key);
    const prof = this.legacyProfile(key);
    const codes = this.claimMeta('claimCodes');
    const code = codes[key];
    const fails = this.claimMeta('claimFails');
    let lock = null;
    for (const k of Object.keys(fails)) {
      if (k !== key && k.indexOf(key + '|') !== 0) continue;
      const row = fails[k];
      if (row && Number(row.lockUntil) > Date.now()) { lock = { key: k, until: Number(row.lockUntil), count: Number(row.count) || 0 }; break; }
    }
    return {
      ok: true, pid: key, bound: !!rec, legacy: !!prof,
      publicId: rec && rec.publicId ? rec.publicId : (store.authPublicOf ? store.authPublicOf(key) : ''),
      profile: prof ? {
        name: String(prof.name || ''), hero: String(prof.hero || ''), level: Number(prof.level) || 1,
        maxFloor: Number(prof.maxFloor) || 1, gold: Number(prof.gold) || 0, diamond: Number(prof.diamond) || 0,
        items: prof.inv && prof.inv.items ? Object.keys(prof.inv.items).length : 0,
        walletImportedAt: Number(prof.walletImportedAt) || 0,
        claimedAt: rec ? Number(rec.claimedAt) || 0 : 0
      } : null,
      claimCode: code && typeof code === 'object' ? { at: Number(code.at) || 0, exp: Number(code.exp) || 0, by: String(code.by || '') } : null,
      lock: lock
    };
  }
  claimIpBlocked(src, now) {
    const row = this.claimMeta('claimIps')[String((src && src.ip) || 'unknown')];
    if (!row || typeof row !== 'object') return false;
    if (now - Number(row.lastAt || 0) > CLAIM_IP_WINDOW_MS) return false;
    return Number(row.count || 0) >= CLAIM_IP_MAX_PER_DAY;
  }
  /* 失败按「档案 + 来源」计数：攻击者只能锁住自己的设备/IP，不会把受害者锁死 */
  noteClaimFail(pid, src, why, now) {
    const key = String(pid || '') + '|' + String((src && src.key) || 'unknown');
    const fails = this.claimMeta('claimFails');
    let row = fails[key];
    if (!row || typeof row !== 'object') row = { count: 0, lastAt: 0, lockUntil: 0 };
    if (!row.lastAt || now - Number(row.lastAt) > CLAIM_FAIL_WINDOW_MS) row.count = 0;
    row.count = Math.max(0, Number(row.count) || 0) + 1;
    row.lastAt = now;
    row.lastResult = String(why || '');
    if (row.count >= CLAIM_FAIL_MAX) row.lockUntil = now + CLAIM_LOCK_MS;
    fails[key] = row;
    const ipKey = String((src && src.ip) || 'unknown');
    const ips = this.claimMeta('claimIps');
    let ipRow = ips[ipKey];
    if (!ipRow || typeof ipRow !== 'object') ipRow = { count: 0, lastAt: 0 };
    if (!ipRow.lastAt || now - Number(ipRow.lastAt) > CLAIM_IP_WINDOW_MS) ipRow.count = 0;
    ipRow.count = Math.max(0, Number(ipRow.count) || 0) + 1;
    ipRow.lastAt = now;
    ipRow.lastResult = String(why || '');
    ipRow.lastPid = String(pid || '');
    ips[ipKey] = ipRow;
    this.pruneRows(fails, 512, now, CLAIM_FAIL_WINDOW_MS, 'lastAt');
    this.pruneRows(ips, 512, now, CLAIM_IP_WINDOW_MS, 'lastAt');
    this.touchMeta();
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
        rebindFails: 0, lastRebindFailAt: 0, rebindLockUntil: 0, lastRebindIp: '',
        claimedAt: 0, claimedVia: ''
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
    /* p101：认领/迁移码建档留痕（管理员与审计可追溯） */
    if (opts.claim) {
      rec.claimedAt = now;
      rec.claimedVia = String(opts.claim).slice(0, 32);
      rec.claimCount = Math.max(0, Number(rec.claimCount) || 0) + 1;
    }
    this.rememberSource(rec, opts.source);
    this.persist(pid, rec);
    return { token: token, rec: rec, publicId: rec.publicId };
  }
  /* p101：管理员迁移码路径。已绑定账号可用它做「令牌 + 设备全丢」的恢复；
     未绑定老档案用它完成迁移。码只存哈希，成功即消费，重放/并发都只有一个成功。 */
  claimWithCode(session, src, code, now) {
    const hit = this.findClaimCode(code);
    if (!hit) {
      this.audit({ kind: 'auth_reject', pid: '', why: 'claim_code_invalid', at: now, ip: src.ip, source: src.key });
      return { ok: false, code: 'E_AUTH_CLAIM_CODE' };
    }
    const pid = hit.pid;
    const row = hit.row;
    if (!(Number(row.exp) > now)) {
      delete this.claimMeta('claimCodes')[pid];
      this.touchMeta();
      this.audit({ kind: 'auth_reject', pid: pid, why: 'claim_code_expired', at: now, ip: src.ip, source: src.key });
      return { ok: false, code: 'E_AUTH_CLAIM_CODE' };
    }
    if (this.claimIpBlocked(src, now)) {
      this.audit({ kind: 'auth_reject', pid: pid, why: 'claim_ip_quota', at: now, ip: src.ip, source: src.key });
      return { ok: false, code: 'E_AUTH_CLAIM_LIMIT' };
    }
    const live = this.liveAuthed(pid);
    if (live && live !== session) {
      this.audit({ kind: 'auth_reject', pid: pid, why: 'claim_code_live', at: now, ip: src.ip, source: src.key });
      return { ok: false, code: 'E_AUTH' };
    }
    /* 单次有效：先同步消费，再签发令牌 */
    delete this.claimMeta('claimCodes')[pid];
    this.touchMeta();
    const existed = !!this.account(pid);
    const out = this.issue(pid, { source: src, legacyRebind: existed, claim: 'migration_code' });
    this.audit({
      kind: 'auth_claim', pid: pid, why: 'migration_code', at: now,
      ip: src.ip, source: src.key, lastPid: existed ? 'rebind' : 'first'
    });
    if (existed) { try { this.revokeFn(pid, session); } catch (e) {} }
    return {
      ok: true, pid: pid, token: out.token, publicId: out.publicId,
      created: !existed, rebound: existed, claimed: true
    };
  }
  /* p101：本地存档持有证明路径（未绑定老档案） */
  claimWithProof(pid, prof, src, msg, now) {
    const fails = this.claimMeta('claimFails')[String(pid) + '|' + String(src.key || 'unknown')];
    if (fails && Number(fails.lockUntil) > now) {
      this.audit({ kind: 'auth_reject', pid: pid, why: 'claim_locked', at: now, ip: src.ip, source: src.key });
      return { ok: false, code: 'E_AUTH_CLAIM_LOCKED' };
    }
    if (this.claimIpBlocked(src, now)) {
      this.audit({ kind: 'auth_reject', pid: pid, why: 'claim_ip_quota', at: now, ip: src.ip, source: src.key });
      return { ok: false, code: 'E_AUTH_CLAIM_LIMIT' };
    }
    const v = verifyClaimProof(prof, msg && msg.claim);
    if (!v.ok) {
      /* 没带证明（探测）不计失败，避免匿名请求把受害者推进锁定 */
      if (v.why !== 'claim_proof_missing') this.noteClaimFail(pid, src, v.why, now);
      this.audit({ kind: 'auth_reject', pid: pid, why: v.why, at: now, ip: src.ip, source: src.key });
      return {
        ok: false,
        code: v.why === 'claim_proof_missing' ? 'E_AUTH_CLAIM_REQUIRED' : 'E_AUTH_CLAIM_FAILED'
      };
    }
    const out = this.issue(pid, { source: src, claim: 'local_save_proof' });
    this.audit({ kind: 'auth_claim', pid: pid, why: 'local_save_proof', at: now, ip: src.ip, source: src.key });
    return {
      ok: true, pid: pid, token: out.token, publicId: out.publicId,
      created: false, rebound: false, claimed: true
    };
  }
  /* 返回 { ok, pid, token, publicId, created, rebound, claimed, code }
     - 同一条连接重复 hello：幂等放行（测试与客户端重试都需要）
     - 带令牌：校验绑定，成功后把当前来源记入可信来源
     - 带迁移码：按码定位档案并绑定/重绑（码单次有效，先消费后签发）
     - 无令牌无码且从未绑定：首次建档
     - 无令牌无码但存在老档案：必须提供本地存档持有证明，否则拒绝（p101）
     - 无令牌且已绑定：legacy 重绑。只接受精确内部 pid（绝不把 publicId 还原成 pid），
       且必须无在线会话、来源指纹匹配、同 IP 24h 未重绑过、未连续失败锁定 */
  authenticate(session, msg) {
    this.ensure();
    const raw = String((msg && msg.pid) || '').slice(0, PID_MAX);
    const token = String((msg && (msg.token || msg.authToken)) || '').slice(0, 256);
    const claimCode = normalizeClaimCode(msg && msg.claimCode);
    const src = this.sourceOf(session, msg);
    const now = Date.now();
    /* p96：publicId 是公开寻址标识，永远不能用于无令牌重绑；直接 helloErr 并审计 */
    if (!token && isPublicId(raw)) {
      const owner = this.byPublic.get(raw) || '';
      this.audit({ kind: 'auth_reject', pid: owner, why: 'rebind_public_id', at: now, ip: src.ip });
      return { ok: false, code: 'E_AUTH_REBIND_PUBLIC' };
    }
    /* p101：迁移码自带档案归属，清空本地存储后换了新 pid 也能恢复到同一档案 */
    if (!token && claimCode) return this.claimWithCode(session, src, claimCode, now);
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
      /* p101：存在老档案但没有账号记录 —— 不再凭 pid 直接认领 */
      const legacy = this.legacyProfile(pid);
      if (legacy) return this.claimWithProof(pid, legacy, src, msg, now);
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
  CLAIM_FAIL_MAX, CLAIM_LOCK_MS, CLAIM_IP_MAX_PER_DAY, CLAIM_CODE_TTL_MS, CLAIM_CODE_MAX_TTL_MS,
  sha256, newToken, newPublicId, safeEq, isBotId, isPublicId, PUBLIC_RE,
  normalizeClaimCode, legacyHasData, verifyClaimProof,
  /* 只读辅助：hall 等模块用共享实例把内部 pid 映射成公开标识 */
  publicIdOf: function (pid) { return shared.publicIdOf(pid); },
  resolveId: function (v) { return shared.resolveId(v); },
  knownReal: function (pid) { return shared.knownReal(pid); }
};
