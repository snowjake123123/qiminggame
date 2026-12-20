/* p91：药水 / 卷轴 / 锻造材料的服务端账本
   - 以前摆摊直接用客户端上报的 syncStacks 覆盖档案，客户端可凭空加数量
   - 现在账本由服务端保管：a=可用，f=已上架冻结
   - 客户端上报只允许把可用数量调低（同步本地消耗），任何“变多”一律忽略
   - 只有服务端发放（掉落 / 商店 / 开箱 / 邮件 / 摆摊退回）才能增加
   - 上架冻结、成交扣减、撤销返还都由 stalls 调用本模块 */
const store = require('./store');

const KINDS = { potion: 99, scroll: 99, forge: 999 };
const PER_KEY_CAP = 999;
const TOTAL_CAP = 9999;

function int(v) { return Math.round(Number(v) || 0); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function stackKey(kind, id) { return String(kind) + ':' + String(int(id)); }
function isValid(kind, id) {
  const k = String(kind);
  const n = int(id);
  if (k === 'potion') return n >= 0 && n <= 5;
  if (k === 'scroll') return n >= 1 && n <= 10;
  if (k === 'forge') return n === 1 || n === 2;
  return false;
}
function ensure(pid) {
  const p = store.profile(pid);
  if (!p.stackLedger || typeof p.stackLedger !== 'object') p.stackLedger = { v: 1, a: {}, f: {} };
  if (!p.stackLedger.a || typeof p.stackLedger.a !== 'object' || Array.isArray(p.stackLedger.a)) p.stackLedger.a = {};
  if (!p.stackLedger.f || typeof p.stackLedger.f !== 'object' || Array.isArray(p.stackLedger.f)) p.stackLedger.f = {};
  return p.stackLedger;
}
function persist(pid, ledger) {
  /* 兼容旧字段：stallStacks 保留为“可用量”只读镜像，老客户端/老测试仍能读到 */
  const mirror = {};
  for (const k of Object.keys(ledger.a || {})) {
    const v = Math.max(0, int(ledger.a[k]));
    if (v > 0) mirror[k] = v;
  }
  store.updateProfile(pid, { stackLedger: ledger, stallStacks: mirror, stallStacksAt: Date.now() });
}
function cleanMap(src) {
  const out = {};
  if (!src || typeof src !== 'object') return out;
  for (const raw of Object.keys(src).slice(0, 200)) {
    const parts = String(raw).split(':');
    const kind = parts[0];
    const id = int(parts[1]);
    if (!isValid(kind, id)) continue;
    const n = clamp(int(src[raw]), 0, PER_KEY_CAP);
    if (n > 0) out[stackKey(kind, id)] = n;
  }
  return out;
}
/* 首次迁移：优先沿用上一版服务端 stallStacks（它至少是服务端裁剪过的），
   没有历史账本时才接受客户端一次性上报；迁移后永不再整体覆盖。 */
function importOnce(pid, reported) {
  const p = store.profile(pid);
  if (p.stackImportedAt) return { imported: false, ledger: ensure(pid) };
  const ledger = ensure(pid);
  const seed = (p.stallStacks && typeof p.stallStacks === 'object')
    ? cleanMap(p.stallStacks)
    : cleanMap(reported);
  ledger.a = seed;
  ledger.f = {};
  /* 旧版在售摊位里的栈商品已经从旧账本扣除，迁移时补回冻结量，
     这样升级后收摊仍能正确返还，不会平白丢失 */
  try {
    for (const s of (store.stallsAll() || [])) {
      if (!s || s.status !== 'open' || s.ownerPid !== pid) continue;
      for (const it of (s.items || [])) {
        if (!it || it.status !== 'active') continue;
        if (it.kind !== 'potion' && it.kind !== 'scroll' && it.kind !== 'forge') continue;
        if (!isValid(it.kind, it.itemId)) continue;
        const key = stackKey(it.kind, it.itemId);
        ledger.f[key] = Math.max(0, int(ledger.f[key])) + Math.max(1, int(it.count || 1));
      }
    }
  } catch (e) {}
  p.stackImportedAt = Date.now();
  persist(pid, ledger);
  return { imported: true, ledger: ledger, from: p.stallStacks ? 'stallStacks' : 'client' };
}
function available(pid, kind, id) {
  const ledger = ensure(pid);
  return Math.max(0, int(ledger.a[stackKey(kind, id)]));
}
function frozen(pid, kind, id) {
  const ledger = ensure(pid);
  return Math.max(0, int(ledger.f[stackKey(kind, id)]));
}
function total(pid, kind, id) {
  return available(pid, kind, id) + frozen(pid, kind, id);
}
/* 客户端上报：只减不增。返回实际被调低的数量，便于审计/测试。 */
function syncClient(pid, reported) {
  const p = store.profile(pid);
  if (!pid || !reported || typeof reported !== 'object') return { ok: false, lowered: {} };
  const ledger = ensure(pid);
  const lowered = {};
  let changed = false;
  for (const raw of Object.keys(reported).slice(0, 200)) {
    const parts = String(raw).split(':');
    const kind = parts[0];
    const id = int(parts[1]);
    if (!isValid(kind, id)) continue;
    const key = stackKey(kind, id);
    const have = Math.max(0, int(ledger.a[key]));
    const want = clamp(int(reported[raw]), 0, have);
    if (want < have) {
      if (want > 0) ledger.a[key] = want; else delete ledger.a[key];
      lowered[key] = have - want;
      changed = true;
    }
  }
  if (changed) {
    p.stackSyncAt = Date.now();
    persist(pid, ledger);
  }
  return { ok: true, lowered: lowered };
}
function grant(pid, kind, id, count) {
  const n = Math.max(0, int(count));
  if (!n || !isValid(kind, id)) return 0;
  const ledger = ensure(pid);
  const key = stackKey(kind, id);
  const cur = Math.max(0, int(ledger.a[key]));
  const next = clamp(cur + n, 0, Math.min(PER_KEY_CAP, TOTAL_CAP));
  ledger.a[key] = next;
  persist(pid, ledger);
  return next - cur;
}
/* 上架：可用 -> 冻结 */
function freeze(pid, kind, id, count) {
  const n = Math.max(0, int(count));
  if (!n || !isValid(kind, id)) return { ok: false, code: 'E_ITEM_INVALID' };
  const ledger = ensure(pid);
  const key = stackKey(kind, id);
  const have = Math.max(0, int(ledger.a[key]));
  if (have < n) return { ok: false, code: 'E_STACK_SHORT', have: have };
  ledger.a[key] = have - n;
  if (!ledger.a[key]) delete ledger.a[key];
  ledger.f[key] = Math.max(0, int(ledger.f[key])) + n;
  persist(pid, ledger);
  return { ok: true, available: ledger.a[key] || 0, frozen: ledger.f[key] };
}
/* 成交：冻结量直接扣掉，不再回到可用 */
function settle(pid, kind, id, count) {
  const n = Math.max(0, int(count));
  if (!n || !isValid(kind, id)) return 0;
  const ledger = ensure(pid);
  const key = stackKey(kind, id);
  const cur = Math.max(0, int(ledger.f[key]));
  const take = Math.min(cur, n);
  ledger.f[key] = cur - take;
  if (!ledger.f[key]) delete ledger.f[key];
  persist(pid, ledger);
  return take;
}
/* 撤销 / 收摊退回：冻结 -> 可用 */
function release(pid, kind, id, count) {
  const n = Math.max(0, int(count));
  if (!n || !isValid(kind, id)) return 0;
  const ledger = ensure(pid);
  const key = stackKey(kind, id);
  const cur = Math.max(0, int(ledger.f[key]));
  const back = Math.min(cur, n);
  ledger.f[key] = cur - back;
  if (!ledger.f[key]) delete ledger.f[key];
  ledger.a[key] = clamp(Math.max(0, int(ledger.a[key])) + back, 0, PER_KEY_CAP);
  persist(pid, ledger);
  return back;
}
/* 视图：给摆摊面板展示服务端权威数量 */
function summary(pid) {
  const ledger = ensure(pid);
  const a = {}, f = {};
  for (const k of Object.keys(ledger.a || {})) { const v = Math.max(0, int(ledger.a[k])); if (v > 0) a[k] = v; }
  for (const k of Object.keys(ledger.f || {})) { const v = Math.max(0, int(ledger.f[k])); if (v > 0) f[k] = v; }
  return { available: a, frozen: f };
}
function view(pid, list) {
  const out = {};
  for (const key of Object.keys(list || {})) {
    const parts = key.split(':');
    const kind = parts[0];
    const id = int(parts[1]);
    if (!isValid(kind, id)) continue;
    out[key] = { available: available(pid, kind, id), frozen: frozen(pid, kind, id) };
  }
  return out;
}

module.exports = {
  KINDS, PER_KEY_CAP, TOTAL_CAP, stackKey, isValid,
  importOnce, available, frozen, total, syncClient,
  grant, freeze, settle, release, view, summary
};
