/* p52：洞窟钥匙服务端账本
   - 钥匙数量存服务端档案（profiles.keys），开洞只认服务端数量
   - 单人本地钥匙首次进联机时一次性迁移，之后本地数量不再生效
   - 商店购买钥匙由服务端钱包扣费并直接入账钥匙 */
const store = require('./store');

const MAX_KEYS = 999;
const KINDS = 6;

function norm(obj) {
  const out = {};
  for (let i = 1; i <= KINDS; i++) {
    const v = Math.round(Number(obj && obj[i]));
    out[i] = Math.max(0, Math.min(MAX_KEYS, Number.isFinite(v) ? v : 0));
  }
  return out;
}
function total(keys) {
  let n = 0;
  for (let i = 1; i <= KINDS; i++) n += keys[i] || 0;
  return n;
}

class Keys {
  constructor() {
    this.notifier = null;
  }
  attachNotifier(fn) { this.notifier = fn || null; }
  notify(pid, payload) {
    if (!this.notifier) return;
    try { this.notifier(pid, payload); } catch (e) { console.error('[keys] notify failed', e.message); }
  }
  state(pid) {
    const p = store.profile(pid) || {};
    return { keys: norm(p.keys), imported: !!p.keyVersion, total: total(norm(p.keys)) };
  }
  push(pid) {
    const st = this.state(pid);
    this.notify(pid, Object.assign({ t: 'keyState' }, st));
    return st;
  }
  /* 一次性迁移客户端本地钥匙；mark 后不再接受本地覆盖 */
  importOnce(pid, clientKeys) {
    const p = store.profile(pid) || {};
    if (p.keyVersion) return { imported: false, keys: norm(p.keys) };
    const keys = norm(clientKeys);
    store.updateProfile(pid, { keys: keys, keyVersion: 1, keyImportedAt: Date.now() });
    return { imported: true, keys: keys, total: total(keys) };
  }
  /* p63：登录时按颜色取本地与服务端的较大值合并，补齐「迁移后本地又获得」
     或「换端后本地未刷新」造成的钥匙缺失；正常在线时客户端已镜像服务端，不会凭空增加 */
  merge(pid, clientKeys) {
    const p = store.profile(pid) || {};
    const cur = norm(p.keys);
    const inc = norm(clientKeys);
    const out = {};
    for (let i = 1; i <= KINDS; i++) out[i] = Math.max(cur[i], inc[i]);
    store.updateProfile(pid, { keys: out, keyVersion: 1 });
    this.push(pid);
    return { keys: out, total: total(out) };
  }
  add(pid, kind, count) {
    const k = Math.max(1, Math.min(KINDS, Math.round(Number(kind) || 1)));
    const n = Math.max(1, Math.min(MAX_KEYS, Math.round(Number(count) || 1)));
    const p = store.profile(pid) || {};
    const keys = norm(p.keys);
    keys[k] = Math.min(MAX_KEYS, keys[k] + n);
    store.updateProfile(pid, { keys: keys });
    this.push(pid);
    return { ok: true, keys: keys };
  }
  take(pid, kind) {
    const k = Math.max(1, Math.min(KINDS, Math.round(Number(kind) || 1)));
    const p = store.profile(pid) || {};
    const keys = norm(p.keys);
    if (!(keys[k] > 0)) return { ok: false, code: 'NO_KEY', keys: keys };
    keys[k] -= 1;
    store.updateProfile(pid, { keys: keys });
    this.push(pid);
    return { ok: true, keys: keys };
  }
  /* p83：摆摊托管一次扣多把；数量不足整笔失败 */
  takeMany(pid, kind, count) {
    const k = Math.max(1, Math.min(KINDS, Math.round(Number(kind) || 1)));
    const n = Math.max(1, Math.round(Number(count) || 1));
    const p = store.profile(pid) || {};
    const keys = norm(p.keys);
    if (keys[k] < n) return { ok: false, code: 'NO_KEY', keys: keys };
    keys[k] -= n;
    store.updateProfile(pid, { keys: keys });
    this.push(pid);
    return { ok: true, keys: keys };
  }
}

module.exports = { Keys, normKeys: norm };
