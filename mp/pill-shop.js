/* p72b：还魂丹服务端上架与库存
   - 价格/上限服务端权威，客户端只发购买意图
   - 购买后写入账号档案 revive（与 hall / teambattle 共用同一库存）
   - 默认库存 1（与 p68 首次进层补 1 的规则一致），AI 各自读 aiProfiles.revive
   - Node 14 兼容 */
const store = require('./store');

const ITEM = { kind: 'revive', id: 1, name: '还魂丹' };
const PRICE = Math.max(0, Math.round(Number(process.env.QM_REVIVE_PILL_PRICE) || 1200));
const MAX = 99;
const DEFAULT_OWNED = 1;

function owned(pid) {
  const p = store.profile(pid);
  const n = Number(p && p.revive);
  return Number.isFinite(n) ? Math.max(0, Math.min(MAX, Math.round(n))) : DEFAULT_OWNED;
}
/* 与 shop.quote 返回同构，便于 server 走同一套扣费/回包 */
function quote(kind, id, count) {
  if (String(kind) !== ITEM.kind || Math.round(Number(id)) !== ITEM.id) return null;
  const n = Math.max(1, Math.min(MAX, Math.round(Number(count) || 1)));
  const unit = { gold: PRICE, diamond: 0 };
  return {
    kind: ITEM.kind, id: ITEM.id, count: n,
    unit: unit, price: { gold: PRICE * n, diamond: 0 }, name: ITEM.name
  };
}
function add(pid, count) {
  const n = Math.max(1, Math.min(MAX, Math.round(Number(count) || 1)));
  const cur = owned(pid);
  if (cur + n > MAX) return { ok: false, code: 'MAX', owned: cur, msg: '还魂丹最多持有 ' + MAX + ' 颗' };
  const next = cur + n;
  store.updateProfile(pid, { revive: next });
  console.log('[pill] buy pid=' + pid + ' count=' + n + ' owned=' + next);
  return { ok: true, owned: next };
}
function stateOf(pid) {
  return {
    t: 'reviveState', kind: ITEM.kind, id: ITEM.id, name: ITEM.name,
    price: { gold: PRICE, diamond: 0 }, owned: pid ? owned(pid) : 0, max: MAX
  };
}

module.exports = { ITEM, PRICE, MAX, DEFAULT_OWNED, owned, quote, add, stateOf };
