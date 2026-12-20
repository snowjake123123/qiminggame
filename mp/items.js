/* p66：拍卖行物品托管（服务端权威）
   - 上架时把装备从服务端背包账本移出，写入托管表并冻结快照
   - 成交 / 退回时统一发新 uid（>= 900000000），旧 uid 永不回流，防复制
   - 快照校验：模板 / 部位 / 品质 / 强化 / 属性区间 / 词条白名单
   - 托管索引：客户端再次上报同一 originUid 时由 inventory / social 直接丢弃 */
const fs = require('fs');
const path = require('path');
const store = require('./store');
const { BuffEngine } = require('./buff');

const GAME_DATA = process.env.QM_GAME_DATA || path.join(__dirname, '..', 'game', 'data');
const SLOTS = ['weapon', 'armor', 'helmet', 'shoe', 'necklace', 'ring'];
const STAT_KEYS = ['hp', 'atkMin', 'atkMax', 'defMin', 'defMax', 'spd', 'crit', 'luk'];
const MAX_ENH = 10;
const MAX_AFFIX = 3;
const UID_BASE = 900000000;

let tplMap = null;
function templates() {
  if (tplMap) return tplMap;
  tplMap = new Map();
  try {
    const d = JSON.parse(fs.readFileSync(path.join(GAME_DATA, 'equips.json'), 'utf8'));
    for (const t of (d.items || [])) if (t && t.id != null) tplMap.set(Number(t.id), t);
  } catch (e) {
    console.error('[items] 装备模板加载失败', e.message);
  }
  return tplMap;
}
function tplOf(tplId) { return templates().get(Number(tplId)) || null; }

function int(v) { return Math.round(Number(v) || 0); }
function num(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 1000) / 1000;
}
function rangeOf(tpl, key) {
  /* 模板字段是 hp / atk / def / spd / crit / luk，快照键把攻防拆成 min/max */
  const name = (key === 'atkMin' || key === 'atkMax') ? 'atk'
    : (key === 'defMin' || key === 'defMax') ? 'def' : key;
  const r = tpl && tpl[name];
  if (!r) return { min: 0, max: 0 };
  return { min: num(r.min), max: num(r.max) };
}
function powerOf(st, enh) {
  if (!st) return 0;
  const k = 1 + 0.04 * (Number(enh) || 0);
  const hp = (st.hp || 0) * k;
  const atk = ((st.atkMin || 0) + (st.atkMax || 0)) / 2 * k;
  const def = ((st.defMin || 0) + (st.defMax || 0)) / 2 * k;
  const spd = st.spd || 0;
  const crit = st.crit || 0;
  const luk = st.luk || 0;
  return Math.max(0, Math.round(
    hp * 0.5 + atk * (1 + 0.03 * spd) * (1 + crit / 100) * (1 + luk / 150) * 2 + def * 0.5
  ));
}

/* ---------- 词条白名单 ---------- */
const AFFIX_MAP = (function () {
  const map = new Map();
  for (const a of (BuffEngine.affixDefs || [])) if (a && a.id) map.set(String(a.id), a);
  return map;
})();

function normAffixes(list) {
  if (list == null) return { ok: true, list: [] };
  if (!Array.isArray(list)) return { ok: false, code: 'E_ITEM_INVALID' };
  if (list.length > MAX_AFFIX) return { ok: false, code: 'E_ITEM_INVALID' };
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    if (!raw || !raw.id) return { ok: false, code: 'E_ITEM_INVALID' };
    const id = String(raw.id);
    const def = AFFIX_MAP.get(id);
    if (!def) return { ok: false, code: 'E_ITEM_INVALID' };
    if (seen.has(id)) return { ok: false, code: 'E_ITEM_INVALID' };
    seen.add(id);
    const v = num(raw.v);
    if (!Number.isFinite(v) || v < 0) return { ok: false, code: 'E_ITEM_INVALID' };
    if (def.buff) {
      const base = num(def.procBonus);
      /* 客户端按品质附加 0~2 点，服务端只接受这个区间 */
      if (v < base - 0.001 || v > base + 2 + 0.001) return { ok: false, code: 'E_ITEM_INVALID' };
    } else if (def.stat) {
      const base = num(def.value);
      /* 属性类词条值固定，允许旧版本四舍五入误差，但不允许任意放大 */
      if (v <= 0 || v > Math.max(base * 2, base + 0.01)) return { ok: false, code: 'E_ITEM_INVALID' };
    }
    out.push({ id: id, v: v });
  }
  return { ok: true, list: out };
}

/* 生成冻结快照；不通过返回 { ok:false, code:'E_ITEM_INVALID' } */
function makeSnapshot(raw) {
  if (!raw) return { ok: false, code: 'E_ITEM_INVALID' };
  const tplId = int(raw.tplId);
  const tpl = tplOf(tplId);
  if (!tpl) return { ok: false, code: 'E_ITEM_INVALID' };
  const enh = raw.enh == null ? 0 : int(raw.enh);
  if (!Number.isFinite(Number(raw.enh == null ? 0 : raw.enh)) || enh < 0 || enh > MAX_ENH) {
    return { ok: false, code: 'E_ITEM_INVALID' };
  }
  const slot = raw.slot ? String(raw.slot) : tpl.type;
  if (SLOTS.indexOf(slot) < 0 || slot !== tpl.type) return { ok: false, code: 'E_ITEM_INVALID' };
  if (raw.rarity != null && int(raw.rarity) !== int(tpl.rarity)) return { ok: false, code: 'E_ITEM_INVALID' };
  const mult = 1 + 0.04 * enh;
  const src = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};
  const stats = {};
  for (const key of STAT_KEYS) {
    const r = rangeOf(tpl, key);
    const provided = src[key] != null;
    const v = provided ? num(src[key]) : r.min;
    if (!Number.isFinite(v) || v < 0) return { ok: false, code: 'E_ITEM_INVALID' };
    /* 0 表示客户端未填（旧存档 / 商店新购），其余必须落在模板区间 × 强化系数内 */
    if (v > 0) {
      const upper = r.max * mult + 0.01;
      const lower = r.min * 0.5;
      if (v > upper) return { ok: false, code: 'E_ITEM_INVALID' };
      if (r.min > 0 && v < lower) return { ok: false, code: 'E_ITEM_INVALID' };
    }
    stats[key] = v;
  }
  const af = normAffixes(raw.affixes);
  if (!af.ok) return af;
  const snapshot = {
    tplId: tplId,
    name: String(tpl.name || '').slice(0, 24),
    slot: slot,
    rarity: int(tpl.rarity),
    enh: enh,
    stats: stats,
    affixes: af.list,
    power: powerOf(stats, enh)
  };
  return { ok: true, snapshot: snapshot };
}

/* 从服务端装备账本条目生成快照 */
function snapshotOfItem(item) {
  return makeSnapshot({
    tplId: item && item.tplId,
    slot: item && item.slot,
    enh: item && item.enh,
    stats: item && item.stats,
    affixes: item && item.affixes
  });
}

/* ---------- 托管索引 ---------- */
let originIndex = null;
function ensureIndex() {
  if (originIndex) return originIndex;
  originIndex = new Map();
  for (const it of store.escrowAll()) {
    /* p81：托管记录无论 escrow / sold / returned 都占用 originUid，
       防止客户端在交割后用旧 uid 重新上报复活同一件装备 */
    if (it && it.sellerPid && it.originUid != null) {
      originIndex.set(it.sellerPid + '|' + String(it.originUid), it.itemId);
    }
  }
  return originIndex;
}
function isEscrowedOrigin(pid, uid) {
  if (!pid || uid == null) return false;
  const itemId = ensureIndex().get(String(pid) + '|' + String(uid));
  if (!itemId) return false;
  const it = store.escrowOf(itemId);
  return !!(it && it.status === 'escrow');
}
/* p81：只要进过托管表（含已 sold / returned），旧 originUid 永久不可再回背包 */
function isUsedOrigin(pid, uid) {
  if (!pid || uid == null) return false;
  return ensureIndex().has(String(pid) + '|' + String(uid));
}
function escrowedOriginUids(pid) {
  const out = new Set();
  const prefix = String(pid) + '|';
  for (const key of ensureIndex().keys()) {
    if (key.indexOf(prefix) === 0) out.add(key.slice(prefix.length));
  }
  return out;
}
function registerEscrow(pid, originUid, snapshot, listingId) {
  if (!pid || originUid == null || !snapshot) return { ok: false, code: 'E_ITEM_INVALID' };
  if (isUsedOrigin(pid, originUid)) return { ok: false, code: 'E_ITEM_LOCKED' };
  const now = Date.now();
  const itemId = store.escrowSeqNext();
  const item = {
    itemId: itemId,
    listingId: String(listingId || ''),
    sellerPid: String(pid),
    originUid: String(originUid),
    snapshot: snapshot,
    status: 'escrow',
    createdAt: now,
    updatedAt: now
  };
  store.escrowAdd(item);
  ensureIndex().set(String(pid) + '|' + String(originUid), itemId);
  return { ok: true, item: item };
}
function escrowOf(itemId) { return store.escrowOf(itemId); }
function setEscrowStatus(itemId, status, toPid) {
  const it = store.escrowOf(itemId);
  if (!it) return null;
  const patch = { status: status };
  if (toPid) patch.toPid = String(toPid);
  const out = store.escrowUpdate(itemId, patch);
  /* p81：originUid 永久占用，不能因为 sold / returned 就放回背包索引 */
  return out;
}
function markSold(itemId, toPid) { return setEscrowStatus(itemId, 'sold', toPid); }
function markReturned(itemId, toPid) { return setEscrowStatus(itemId, 'returned', toPid); }

/* 发新 uid：>= 900000000，交易 / 拍卖 / 邮件共用同一个语义 */
let uidSeq = null;
function allocClientUid() {
  if (uidSeq == null) {
    uidSeq = UID_BASE + (Date.now() % 800000000);
  }
  uidSeq += 1;
  return uidSeq;
}

/* 把冻结快照变成买家/卖家背包里的新装备（服务端账本 + 客户端回包） */
function materialize(toPid, snapshot) {
  if (!toPid || !snapshot) return null;
  const inventory = require('./inventory');
  if (!inventory.hasRoom(toPid)) return null;
  const uid = allocClientUid();
  const rec = {
    uid: uid,
    tplId: snapshot.tplId,
    enh: snapshot.enh || 0,
    stats: snapshot.stats || null,
    affixes: Array.isArray(snapshot.affixes) ? snapshot.affixes : [],
    slot: '',
    at: Date.now()
  };
  inventory.merge(toPid, [rec], []);
  return rec;
}
/* 邮件附件领取：附件可能带完整快照，也可能只有旧字段 */
function materializeFromAttachment(pid, att) {
  if (!pid || !att) return null;
  const src = att.snapshot && typeof att.snapshot === 'object' ? att.snapshot : att;
  const check = makeSnapshot(src);
  if (!check.ok) return null;
  return materialize(pid, check.snapshot);
}

function viewOf(snapshot) {
  const s = snapshot || {};
  return {
    tplId: s.tplId, name: s.name, slot: s.slot, rarity: s.rarity,
    enh: s.enh || 0, stats: s.stats || null, affixes: s.affixes || [], power: s.power || 0
  };
}

module.exports = {
  SLOTS, STAT_KEYS, MAX_ENH, MAX_AFFIX, UID_BASE,
  tplOf, makeSnapshot, snapshotOfItem, powerOf,
  isEscrowedOrigin, isUsedOrigin, escrowedOriginUids, registerEscrow, escrowOf,
  markSold, markReturned, allocClientUid, materialize, materializeFromAttachment, viewOf
};
