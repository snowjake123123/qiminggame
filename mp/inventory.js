/* p61.1：服务端装备账本（修复商店购买刷新丢失）
   - 购买装备由服务端生成唯一 uid 并立即写入个人档案，客户端只做展示
   - 客户端把本地装备快照（含强化 / 词条 / 穿戴槽位）上报后合并落盘，
     刷新、重连、换端都由 invState 下发恢复
   - 同一 uid 只保留一件（防复制）；删除必须显式上报 removed（熔炼 / 交易）
   - 旧的纯客户端档案在首次 hello 时通过 importCard 迁移进来 */
const fs = require('fs');
const path = require('path');
const store = require('./store');

const GAME_DATA = process.env.QM_GAME_DATA || path.join(__dirname, '..', 'game', 'data');
const MAX_ITEMS = 240;         // 单账号装备上限（背包 999 格，装备留足余量）
const SAVE_LIMIT = 300;        // 单次上报上限
const SLOTS = ['weapon', 'armor', 'helmet', 'shoe', 'necklace', 'ring'];

let validTpl = null;
function tplIds() {
  if (validTpl) return validTpl;
  validTpl = new Set();
  try {
    const d = JSON.parse(fs.readFileSync(path.join(GAME_DATA, 'equips.json'), 'utf8'));
    for (const it of (d.items || [])) if (it && it.id != null) validTpl.add(Number(it.id));
  } catch (e) { /* 数据缺失时不拦截，交给客户端模板兜底 */ }
  return validTpl;
}

function int(v, lo, hi) {
  const n = Math.round(Number(v) || 0);
  return Math.max(lo, Math.min(hi, n));
}
function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
}
function normStats(s) {
  if (!s || typeof s !== 'object') return null;
  const out = {};
  const keys = ['hp', 'atkMin', 'atkMax', 'defMin', 'defMax', 'spd', 'crit', 'luk'];
  let any = false;
  for (const k of keys) {
    if (s[k] == null) continue;
    out[k] = num(s[k]);
    any = true;
  }
  return any ? out : null;
}
function normAffixes(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const a of list.slice(0, 6)) {
    if (!a || !a.id) continue;
    out.push({ id: String(a.id).slice(0, 24), v: num(a.v) });
  }
  return out;
}
function normItem(raw) {
  if (!raw || raw.tplId == null) return null;
  const tplId = int(raw.tplId, 0, 1000000);
  const ids = tplIds();
  if (ids.size && !ids.has(tplId)) return null;
  const uid = String(raw.uid == null ? '' : raw.uid).slice(0, 64);
  if (!uid || uid === '0' || uid === 'undefined') return null;
  let slot = String(raw.slot || '');
  if (SLOTS.indexOf(slot) < 0) slot = '';
  return {
    uid: uid, tplId: tplId,
    enh: int(raw.enh, 0, 10),
    stats: normStats(raw.stats),
    affixes: normAffixes(raw.affixes),
    slot: slot,
    at: Math.max(0, Math.round(Number(raw.at) || Date.now()))
  };
}

function ensure(pid) {
  const p = store.profile(pid);
  if (!p.inv || typeof p.inv !== 'object' || !p.inv.items || typeof p.inv.items !== 'object') {
    p.inv = { v: 1, seq: 0, items: {} };
  }
  if (!Number.isFinite(Number(p.inv.seq))) p.inv.seq = 0;
  return p.inv;
}
function persist(pid, inv) {
  store.updateProfile(pid, { inv: inv });
}
function count(inv) { return Object.keys(inv.items || {}).length; }
function hasRoom(pid) { return count(ensure(pid)) < MAX_ITEMS; }
/* p66：托管中的 originUid 不再属于背包，客户端重新上报也不能复活 */
function escrowed(pid, uid) {
  try { return require('./items').isUsedOrigin(pid, uid); } catch (e) { return false; }
}
function snapshot(pid) {
  const inv = ensure(pid);
  const items = Object.keys(inv.items).map(function (k) { return inv.items[k]; })
    .filter(function (it) { return it && !escrowed(pid, it.uid); })
    .sort(function (a, b) { return (a.at || 0) - (b.at || 0); });
  return { items: items, count: items.length, max: MAX_ITEMS };
}
/* 商店购买：服务端生成唯一 uid，先落盘再发给客户端 */
function createShopItem(pid, tplId) {
  const inv = ensure(pid);
  if (count(inv) >= MAX_ITEMS) return null;
  let uid;
  let guard = 0;
  do {
    inv.seq = (Number(inv.seq) || 0) + 1;
    uid = 's' + inv.seq.toString(36) + '-' + Date.now().toString(36);
    guard++;
  } while (inv.items[uid] && guard < 20);
  const item = {
    uid: uid, tplId: int(tplId, 0, 1000000), enh: 0,
    stats: null, affixes: [], slot: '', at: Date.now()
  };
  inv.items[uid] = item;
  persist(pid, inv);
  /* 购买是钱货交换的关键路径：立即落盘，进程异常退出也不丢已扣款的装备 */
  try { store.flush(); } catch (e) {}
  return item;
}
/* 合并客户端上报：同 uid 只保留一份，字段以较完整的一方为准 */
function merge(pid, items, removed) {
  const inv = ensure(pid);
  let added = 0, updated = 0, deleted = 0;
  const rem = Array.isArray(removed) ? removed.slice(0, SAVE_LIMIT) : [];
  for (const raw of rem) {
    const uid = String(raw || '');
    if (uid && inv.items[uid]) { delete inv.items[uid]; deleted++; }
  }
  const list = Array.isArray(items) ? items.slice(0, SAVE_LIMIT) : [];
  for (const raw of list) {
    const it = normItem(raw);
    if (!it) continue;
    /* p66：已托管给拍卖行的 originUid 一律忽略，防止客户端快照把装备复活 */
    if (escrowed(pid, it.uid)) continue;
    const cur = inv.items[it.uid];
    if (!cur) {
      if (count(inv) >= MAX_ITEMS) continue;
      inv.items[it.uid] = it;
      added++;
      continue;
    }
    // 已存在：补齐属性 / 词条 / 强化 / 穿戴槽位，不重复计数
    const before = JSON.stringify(cur);
    /* p66：同一 uid 的模板不可变，防止客户端把普通装备改报成高品质模板后上架 */
    if (cur.tplId == null) cur.tplId = it.tplId;
    cur.enh = Math.max(cur.enh || 0, it.enh || 0);
    if (it.stats) cur.stats = it.stats;
    if (it.affixes && it.affixes.length) cur.affixes = it.affixes;
    if (it.slot !== undefined) cur.slot = it.slot;
    if (before !== JSON.stringify(cur)) updated++;
  }
  if (added || updated || deleted) persist(pid, inv);
  return { ok: true, added: added, updated: updated, deleted: deleted, count: count(inv) };
}
/* 迁移：旧客户端档案里的装备（card.items / card.gear）首次并入服务端账本
   p105：只允许「首次建档」种子一次；令牌登录、换设备、刷新都以服务端账本为准。
   登录路径用 { seed: firstBuild }：false 直接跳过，重复调用由 cardImportedAt 去重；
   省略 opts 仅用于模块级直接调用，同样只生效一次 */
function importCard(pid, card, opts) {
  if (!pid || !card) return { ok: false };
  opts = opts || {};
  const p = store.profile(pid);
  if (opts.seed === false) return { ok: true, skipped: 'not_first_build', added: 0, count: count(ensure(pid)) };
  if (Number(p.cardImportedAt) > 0) return { ok: true, skipped: 'already_imported', added: 0, count: count(ensure(pid)) };
  const items = [];
  for (const it of (card.items || [])) {
    if (!it || it.tplId == null) continue;
    items.push({ uid: it.uid, tplId: it.tplId, enh: it.enh, stats: it.stats, affixes: it.affixes, slot: '' });
  }
  for (const g of (card.gear || [])) {
    if (!g || g.tplId == null) continue;
    items.push({ uid: g.uid, tplId: g.tplId, enh: g.enh, stats: g.stats, affixes: g.affixes, slot: g.slot });
  }
  const r = merge(pid, items, []);
  p.cardImportedAt = Date.now();
  store.updateProfile(pid, { cardImportedAt: p.cardImportedAt });
  return Object.assign({ ok: true }, r);
}
/* 交易转移：老 uid 删除，新 uid 写入（由 social 在服务端生成） */
function move(fromPid, toPid, giveAway, receive) {
  if (fromPid) {
    const inv = ensure(fromPid);
    for (const uid of (giveAway || [])) {
      const k = String(uid);
      if (inv.items[k]) { delete inv.items[k]; }
    }
    persist(fromPid, inv);
  }
  if (toPid && Array.isArray(receive) && receive.length) {
    merge(toPid, receive, []);
  }
}

module.exports = {
  ensure, snapshot, createShopItem, merge, importCard, move, hasRoom,
  normItem, MAX_ITEMS, SLOTS
};
