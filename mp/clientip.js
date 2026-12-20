/* p101：真实客户端 IP 解析（服务在 Nginx 反向代理之后）
   - 直连对端是回环/私网（即为本机反代）时，默认信任 X-Forwarded-For / X-Real-IP
   - QM_TRUST_PROXY=0|false|off 关闭；=1|true|all|* 无条件信任；
     也可填可信代理 IP / IPv4 CIDR 列表（逗号分隔），只有直连对端命中才信任头
   - 取 XFF 最左的非私有地址（跳过回环 / 私网 / 链路本地 / CGNAT / 可信代理），
     全为私有地址时退回最左一项；头缺失或非法时退回 socket 地址
   - 只用于服务端限频与审计，绝不下发给客户端 */
const net = require('net');

const TRUST_OFF = ['0', 'false', 'off', 'no'];
const TRUST_ALL = ['1', 'true', 'on', 'yes', 'all', '*'];

function normalizeIp(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  if (s.charAt(0) === '[') {
    const end = s.indexOf(']');
    s = end > 0 ? s.slice(1, end) : s;
  }
  s = s.replace(/^::ffff:/i, '');
  if (s.indexOf('%') >= 0) s = s.slice(0, s.indexOf('%'));
  if (net.isIP(s)) return s.toLowerCase();
  return '';
}

function isPrivate(ip) {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const p = ip.split('.').map(Number);
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (/^f[cd]/.test(ip)) return true;      // fc00::/7 唯一本地地址
    if (/^fe[89ab]/.test(ip)) return true;   // fe80::/10 链路本地
    return false;
  }
  return true;
}

function ipv4ToInt(ip) {
  const p = ip.split('.').map(Number);
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

/* 只对 IPv4 支持 CIDR；IPv6 与精确 IP 用全等比较 */
function inCidr(ip, rule) {
  if (!ip || !rule) return false;
  if (rule.indexOf('/') < 0) return ip === rule;
  if (!net.isIPv4(ip)) return false;
  const parts = rule.split('/');
  const base = normalizeIp(parts[0]);
  const bits = Math.round(Number(parts[1]));
  if (!base || !net.isIPv4(base) || !(bits >= 0 && bits <= 32)) return false;
  if (bits === 0) return true;
  const mask = bits === 32 ? 0xffffffff : (0xffffffff << (32 - bits)) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
}

function trustConfig(env) {
  const raw = String((env && env.QM_TRUST_PROXY) == null ? '' : env.QM_TRUST_PROXY).trim().toLowerCase();
  if (!raw) return { mode: 'auto', list: [] };
  if (TRUST_OFF.indexOf(raw) >= 0) return { mode: 'never', list: [] };
  if (TRUST_ALL.indexOf(raw) >= 0) return { mode: 'always', list: [] };
  const list = raw.split(',').map(function (s) { return normalizeIp(s.split('/')[0]) ? s.trim() : ''; })
    .filter(Boolean);
  return { mode: 'list', list: list };
}

function peerTrusted(peer, cfg) {
  if (cfg.mode === 'always') return true;
  if (cfg.mode === 'never') return false;
  if (cfg.mode === 'auto') return !peer || isPrivate(peer);
  for (const rule of cfg.list) if (inCidr(peer, rule)) return true;
  return false;
}

function headerValue(headers, name) {
  const h = headers || {};
  const v = h[name] != null ? h[name] : h[name.toLowerCase()];
  if (Array.isArray(v)) return v.join(',');
  return v == null ? '' : String(v);
}

/* 解析 XFF，返回合法 IP 列表（按报文顺序，最左为最初客户端） */
function parseForwarded(headers) {
  const out = [];
  const xff = headerValue(headers, 'x-forwarded-for');
  const raw = xff || headerValue(headers, 'x-real-ip');
  if (!raw) return out;
  for (const part of raw.split(',')) {
    const ip = normalizeIp(part);
    if (ip && out.indexOf(ip) < 0) out.push(ip);
  }
  return out;
}

function clientIp(reqLike, env) {
  const req = reqLike || {};
  const headers = req.headers || {};
  const peer = normalizeIp((req.socket && req.socket.remoteAddress) || req.remoteAddress || '');
  const cfg = trustConfig(env || process.env);
  if (!peerTrusted(peer, cfg)) return peer || 'unknown';
  const hops = parseForwarded(headers);
  if (!hops.length) return peer || 'unknown';
  for (const ip of hops) {
    if (cfg.mode === 'list' && cfg.list.some(function (rule) { return inCidr(ip, rule); })) continue;
    if (!isPrivate(ip)) return ip;
  }
  return hops[0];
}

module.exports = { clientIp, normalizeIp, isPrivate, inCidr, trustConfig, parseForwarded };
