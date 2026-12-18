/* p49 G2：商店服务端价目表
   价格一律以服务端数据为准，客户端只发“买什么”的意图，不参与算价。
   装备/药水读取 game/data 下的配置；钥匙与囚笼卷轴沿用客户端同款定价表。 */
const fs = require('fs');
const path = require('path');

const GAME_DATA = process.env.QM_GAME_DATA || path.join(__dirname, '..', 'game', 'data');
function readJSON(name) {
  try { return JSON.parse(fs.readFileSync(path.join(GAME_DATA, name), 'utf8')); } catch (e) { return null; }
}
const equips = readJSON('equips.json') || { items: [] };
const potions = readJSON('potions.json') || { items: [] };
const keys = readJSON('keys.json') || { items: [] };

/* 与 game/js/data.js 保持一致：钥匙价格与货币 */
const KEY_PRICES = [0, 200, 600, 1600, 4000, 100, 300];
const KEY_DIAMOND = [false, false, false, false, false, true, true];
/* 囚笼卷轴（INST_DUNGEONS 同款价格），下标 0 对应卷轴 id 1 */
const SCROLLS = [
  { price: 500, diamond: false }, { price: 800, diamond: false },
  { price: 1200, diamond: false }, { price: 2000, diamond: false },
  { price: 3200, diamond: false }, { price: 5000, diamond: false },
  { price: 8000, diamond: false }, { price: 12000, diamond: false },
  { price: 20000, diamond: false }, { price: 200, diamond: true }
];

function money(gold, diamond) { return { gold: Math.max(0, Math.round(gold || 0)), diamond: Math.max(0, Math.round(diamond || 0)) }; }

/* 返回 {kind,id,count,unit,price,name}；不存在/非法返回 null */
function quote(kind, id, count) {
  const n = Math.max(1, Math.min(99, Math.round(Number(count) || 1)));
  if (kind === 'equip') {
    const idn = Math.round(Number(id));
    const tpl = equips.items.find(x => x && x.id === idn);
    if (!tpl) return null;
    const unit = tpl.useDiamond ? money(0, tpl.price) : money(tpl.price, 0);
    return { kind: kind, id: tpl.id, count: 1, unit: unit, price: unit, name: tpl.name };
  }
  if (kind === 'potion') {
    const idn = Math.round(Number(id));
    const p = potions.items.find(x => x && x.id === idn);
    if (!p) return null;
    const unit = money(p.price, 0);
    return { kind: kind, id: p.id, count: n, unit: unit, price: money(unit.gold * n, 0), name: p.name };
  }
  if (kind === 'key') {
    const idn = Math.round(Number(id));
    if (!(idn >= 1 && idn <= 6) || !keys.items.some(k => k.id === idn)) return null;
    const price = KEY_PRICES[idn] || 0;
    const unit = KEY_DIAMOND[idn] ? money(0, price) : money(price, 0);
    return { kind: kind, id: idn, count: n, unit: unit, price: money(unit.gold * n, unit.diamond * n), name: '钥匙' + idn };
  }
  if (kind === 'scroll') {
    const idx = Math.round(Number(id)) - 1;
    const row = SCROLLS[idx];
    if (!row) return null;
    const unit = row.diamond ? money(0, row.price) : money(row.price, 0);
    return { kind: kind, id: idx + 1, count: n, unit: unit, price: money(unit.gold * n, unit.diamond * n), name: '囚笼卷轴' + (idx + 1) };
  }
  return null;
}

/* 购买成功后要发给客户端的物品清单（货币已在服务端扣减） */
function goodsOf(q) {
  const out = [];
  if (q.kind === 'equip') out.push({ kind: 'equip', tplId: q.id });
  else if (q.kind === 'potion') out.push({ kind: 'potion', id: q.id, count: q.count });
  else if (q.kind === 'key') out.push({ kind: 'key', id: q.id, count: q.count });
  else if (q.kind === 'scroll') out.push({ kind: 'scroll', id: q.id, count: q.count });
  return out;
}

module.exports = { quote, goodsOf, KEY_PRICES, KEY_DIAMOND, SCROLLS };
