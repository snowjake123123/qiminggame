/* 联机用的数据与楼层生成：读取前端 data 目录下的 JSON，服务端权威生成同层布局 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const GAME_DATA = process.env.QM_GAME_DATA || path.join(__dirname, '..', 'game', 'data');

function readJSON(name) {
  return JSON.parse(fs.readFileSync(path.join(GAME_DATA, name), 'utf8'));
}

const floors = readJSON('floors.json');
const monsters = readJSON('monsters.json');
const drops = readJSON('drops.json');
const chestsCfg = readJSON('chests.json');
const equips = readJSON('equips.json');
const potions = readJSON('potions.json');
/* p26：战技配置与服务端技能倍率复算（联机继承单人装配） */
let skillsCfg = null;
try { skillsCfg = readJSON('skills.json'); } catch (e) { skillsCfg = null; }
function skillBuild(input) {
  const cfg = skillsCfg || { maxLevel: 5, slots: 3, skills: [] };
  const src = input && typeof input === 'object' ? input : {};
  const levels = src.levels && typeof src.levels === 'object' ? src.levels : {};
  const slots = Array.isArray(src.slots) ? src.slots.slice(0, 3) : [];
  const maxLv = Math.max(1, Number(cfg.maxLevel) || 5);
  let power = 0;
  for (const sk of (cfg.skills || [])) {
    const lv = clamp(Math.round(Number(levels[sk.id]) || 0), 0, maxLv);
    if (lv > 0) power += (Number(sk.power) || 0) + (lv - 1) * (Number(sk.powerPer) || 0);
  }
  /* p30：回合制多战技按装配槽顺序取用（槽 1 优先）；槽 1 冷却中才轮到槽 2。
     倍率与 CD 均取该战技在单人存档中的等级，不再按倍率高低挑“最强的那个”。 */
  const list = [];
  for (const id of slots) {
    if (!id) continue;
    const sk = (cfg.skills || []).find(s => s.id === id);
    if (!sk || sk.cat !== 'dmg') continue;
    const lv = clamp(Math.round(Number(levels[sk.id]) || 0), 0, maxLv);
    if (lv <= 0) continue;
    const pct = (Number(sk.dmgPct) || 1) + (lv - 1) * (Number(sk.dmgPctPer) || 0);
    list.push({ id: sk.id, name: String(sk.name || '战技').slice(0, 12), mult: pct, cd: Math.max(1, Number(sk.cd) || 12) });
  }
  const best = list[0] || null;
  return {
    power: Math.round(clamp(power, 0, 999999)),
    mult: Math.round(clamp(best ? best.mult : 1.8, 1, 4) * 100) / 100,
    name: best ? best.name : '全力一击',
    cd: best ? best.cd : 12,
    equipped: !!best,
    list: list
  };
}

const monBySprite = new Map();
for (const key of ['normal', 'mini', 'big', 'final']) {
  const arr = monsters.skins[key];
  const list = Array.isArray(arr) ? arr : (arr ? Object.values(arr) : []);
  for (const it of list) monBySprite.set(it.sprite, it);
}

/* 与前端 data.js 的 BALANCE 保持一致（无层契等运行时修正器） */
const BALANCE = {
  hp: 1.25, atk: 0.78, def: 0.667,
  hpTier: [1, 1.35, 1.9, 0.8],
  atkTier: [1, 1.06, 1.12, 1.2],
  defTier: [1, 1, 1, 1]
};

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function rndInt(a, b) { a = Math.round(a); b = Math.round(b); if (b <= a) return a; return a + Math.floor(Math.random() * (b - a + 1)); }
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

function monsterStats(e) {
  const base = e.stats || (monBySprite.get(e.sprite) || {}).stats || { hp: 300, atkMin: 20, atkMax: 26, defMin: 4, defMax: 7, spd: 6, crit: 0, luk: 0 };
  const tier = clamp(e.tier || 0, 0, 3);
  return {
    hp: Math.max(1, Math.round(base.hp * BALANCE.hp * BALANCE.hpTier[tier])),
    atkMin: Math.max(1, Math.round(base.atkMin * BALANCE.atk * BALANCE.atkTier[tier])),
    atkMax: Math.max(2, Math.round(base.atkMax * BALANCE.atk * BALANCE.atkTier[tier])),
    defMin: Math.max(0, Math.round(base.defMin * BALANCE.def * BALANCE.defTier[tier])),
    defMax: Math.max(1, Math.round(base.defMax * BALANCE.def * BALANCE.defTier[tier])),
    spd: clamp(Math.round(base.spd || 6), 2, 22),
    crit: clamp(base.crit || 0, 0, 55),
    luk: clamp(base.luk || 0, 0, 18)
  };
}

function hashSeed(str) {
  return crypto.createHash('sha1').update(String(str)).digest().readUInt32BE(0);
}

/* 品质随楼层抽取：与前端 data.js 同一套连续截尾权重 */
function rarityWeights(floor) {
  const f = clamp(floor, 1, 100);
  const mean = 5 * f / 100;
  const w = [];
  for (let i = 0; i < 6; i++) {
    const d = (i - mean) / 1.0;
    w.push(100 * Math.exp(-d * d));
  }
  if (w[0] < 1.5) w[0] = 1.5;
  const avg = w.reduce((a, b) => a + b, 0) / 6;
  for (let i = 0; i < 6; i++) { if (w[i] > avg) w[i] = avg + (w[i] - avg) * 0.35; }
  let five = 0.02;
  if (f >= 90) {
    const t = Math.min(1, (f - 90) / 10);
    five = 0.02 + 0.98 * t * t;
  }
  w[5] *= five;
  return w;
}
function rarityForFloor(floor, boost) {
  boost = boost || 0;
  const w = rarityWeights(floor);
  if (boost) w[clamp(rndInt(0, 5), 0, 5)] += 40 * boost;
  const total = w.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return 0;
  let x = Math.random() * total;
  for (let i = 0; i < 6; i++) { x -= w[i]; if (x <= 0) return i; }
  return 0;
}
function randomEquipForFloor(floor, boost) {
  const rar = rarityForFloor(floor, boost);
  const pool = equips.items.filter(i => i.rarity === rar);
  return pool.length ? pick(pool).id : 0;
}
function randomEquipOfRarity(rar) {
  const pool = equips.items.filter(i => i.rarity === clamp(rar, 0, 5));
  return pool.length ? pick(pool).id : 0;
}

/* 宝箱：返回统一 loot 列表（金币/钻石/药水/钥匙/装备） */
function rollChest(level) {
  level = clamp(Math.round(level) || 1, 1, 99);
  const cfg = chestsCfg;
  const out = {
    gold: Math.round(level * (cfg.goldPerLevel[0] + Math.random() * (cfg.goldPerLevel[1] - cfg.goldPerLevel[0]))),
    diamond: 0, potions: [], keys: [], equips: []
  };
  let r = Math.random(), acc = 0, hit = null;
  for (const roll of cfg.rolls) {
    if (r < acc + roll.chance) { hit = roll; break; }
    acc += roll.chance;
  }
  if (hit) {
    if (hit.kind === 'potion') {
      const id = rndInt(0, potions.items.length - 1);
      out.potions.push({ id, count: rndInt(hit.count[0], hit.count[1]) });
    } else if (hit.kind === 'equip') {
      const w = hit.rarity.weights, cap = hit.rarity.cap || 70, s = Math.min(level, cap);
      const vals = w.map(x => {
        if (x.special === 'orange40') return s > 40 && Math.random() < 0.25 ? 6 : 0;
        let v = x.base + s * (x.slope || 0);
        if (x.min !== undefined) v = Math.max(x.min, v);
        return Math.max(0, v);
      });
      const total = vals.reduce((a, b) => a + b, 0);
      let x = Math.random() * total, rar = 0;
      for (let i = 0; i < vals.length; i++) { x -= vals[i]; if (x <= 0) { rar = i; break; } }
      out.equips.push(randomEquipOfRarity(rar));
    } else if (hit.kind === 'key') {
      const lv = clamp(1 + Math.floor(level / (hit.levelDiv || 22)), 1, hit.levelCap || 5);
      out.keys.push({ id: lv, count: 1 });
    } else if (hit.kind === 'diamond') {
      out.diamond = rndInt(hit.count[0], hit.count[1]);
    }
  }
  return out;
}

/* 怪物掉落：一份给"归属者"，金币按贡献拆分在 room 中处理 */
function rollMonsterDrop(mon, floor) {
  const drop = drops.items[mon.drop] || drops.items['drop:t0'];
  const out = { gold: 0, diamond: 0, equips: [], potions: [], chests: [], keys: [] };
  const j = drop.goldJitter || [1, 1];
  out.gold = Math.round((mon.gold || 0) * (j[0] + Math.random() * (j[1] - j[0])));
  if (Math.random() * 100 < clamp(drop.diamondChance || 0, 0, 100)) {
    out.diamond = rndInt((drop.diamond || [1, 1])[0], (drop.diamond || [1, 1])[1]);
  }
  if (Math.random() * 100 < clamp(drop.equipChance || 0, 0, 100)) {
    const tpl = drop.equipRarity !== undefined ? randomEquipOfRarity(drop.equipRarity)
      : randomEquipForFloor(floor, drop.equipBoost || 0);
    out.equips.push(tpl);
  }
  if (drop.potionChance && Math.random() * 100 < drop.potionChance) {
    const t = drop.potionTier || [1, 1];
    out.potions.push({ id: clamp(rndInt(t[0], t[1]), 0, 5), count: 1 });
  }
  if (drop.chestChance && Math.random() * 100 < drop.chestChance) {
    out.chests.push(clamp(floor, 1, 99));
  }
  return out;
}

const WALK_BLOCK = new Set(['#', '~', 'L']);

/* p46：联机洞窟布局
   沿用单人洞窟规则：9×16 副本模板、小怪按同层普通怪小幅上调、1 只洞窟 BOSS、
   1–3 处物资堆、入口与传送门固定；洞窟怪物不重生，离开即重置。
   keyLevel 只影响金币系数，保证不同颜色钥匙收益有差异。 */
function buildCave(floor, seed, keyLevel) {
  const f = clamp(Math.round(floor) || 1, 1, 99);
  const list = Array.isArray(floors.instances) ? floors.instances : [];
  const tpl = list.length ? list[(seed >>> 3) % list.length] : null;
  const cols = (tpl && (tpl.w || tpl.cols)) || 9;
  const rows = (tpl && (tpl.h || tpl.rows)) || 16;
  const tiles = [];
  for (let y = 0; y < rows; y++) {
    const row = String((tpl && tpl.tiles && tpl.tiles[y]) || '#########').padEnd(cols, '#');
    tiles.push(row);
  }
  const rnd = mulberry32((seed ^ 0x5bf03635) >>> 0);
  const spawn = { x: Math.floor(cols / 2), y: rows - 3 };
  const portal = { x: spawn.x, y: rows - 2 };
  const setTile = (x, y, ch) => {
    if (y < 0 || y >= rows || x < 0 || x >= cols) return;
    const row = tiles[y];
    tiles[y] = row.slice(0, x) + ch + row.slice(x + 1);
  };
  setTile(spawn.x, spawn.y, '.');
  setTile(portal.x, portal.y, '.');
  const free = [];
  for (let y = 1; y < rows - 1; y++) {
    for (let x = 1; x < cols - 1; x++) {
      if (tiles[y][x] !== '.') continue;
      if (x === spawn.x && y === spawn.y) continue;
      if (x === portal.x && y === portal.y) continue;
      free.push({ x, y });
    }
  }
  for (let i = free.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const tmp = free[i]; free[i] = free[j]; free[j] = tmp;
  }
  let idx = 0;
  const nextCell = () => free[idx++] || { x: spawn.x, y: Math.max(1, spawn.y - 1) };
  const theme = clamp(Math.floor((f - 1) / 10), 0, 9);
  const pool = (monsters.skins.normal || []).slice(theme * 20, theme * 20 + 20);
  const fd = floors.floors[String(f)] || { entities: [] };
  const floorMon = (fd.entities || []).filter(e => e.kind === 'monster' && (e.tier || 0) === 0);
  const base = floorMon.length ? monsterStats(floorMon[0])
    : { hp: 400, atkMin: 20, atkMax: 26, defMin: 4, defMax: 7, spd: 6, crit: 0, luk: 0 };
  const goldMul = 1 + 0.15 * (clamp(Math.round(keyLevel) || 1, 1, 6) - 1);
  const entities = [];
  let nid = 0;
  const nil = () => 'i' + (nid++);
  const monCount = clamp(3 + Math.round(f * 0.6), 4, 9);
  for (let i = 0; i < monCount; i++) {
    const skin = pool.length ? pool[Math.floor(rnd() * pool.length)] : (monsters.skins.normal[0] || {});
    const k = 0.9 + rnd() * 0.25;
    const stats = {
      hp: Math.max(1, Math.round(base.hp * k * 1.12)),
      atkMin: Math.max(1, Math.round(base.atkMin * k * 1.12)),
      atkMax: Math.max(2, Math.round(base.atkMax * k * 1.12)),
      defMin: Math.max(0, Math.round(base.defMin * k)),
      defMax: Math.max(1, Math.round(base.defMax * k)),
      spd: base.spd, crit: base.crit, luk: base.luk
    };
    const cell = nextCell();
    const mid = 'm' + (nid++);
    entities.push({
      id: mid, kind: 'monster', x: cell.x, y: cell.y,
      mon: {
        id: mid, name: skin.name || '洞窟魔物', sprite: skin.sprite, tier: 0,
        level: Math.max(1, Math.round(f * 0.9)), stats, hp: stats.hp, maxHp: stats.hp,
        gold: Math.round((10 + f * 3.4) * goldMul), drop: 'drop:dungeon',
        diamondChance: 8, equipChance: 30, theme
      }
    });
  }
  const bossEnt = (fd.entities || []).find(e => e.kind === 'monster' && (e.tier || 0) >= 2);
  const bossBase = bossEnt ? monsterStats(bossEnt) : {
    hp: Math.round(base.hp * 3.2), atkMin: Math.round(base.atkMin * 1.35),
    atkMax: Math.round(base.atkMax * 1.35), defMin: Math.round(base.defMin * 1.3),
    defMax: Math.round(base.defMax * 1.3), spd: base.spd, crit: base.crit, luk: base.luk
  };
  const big = monsters.skins.big || [];
  const bigSkin = big.length ? big[Math.floor(rnd() * big.length)] : { name: '洞窟 BOSS', sprite: 'big0' };
  const bstats = {
    hp: Math.max(1, Math.round(bossBase.hp * 1.25)),
    atkMin: Math.max(1, Math.round(bossBase.atkMin * 1.05)),
    atkMax: Math.max(2, Math.round(bossBase.atkMax * 1.05)),
    defMin: Math.round(bossBase.defMin * 1.05), defMax: Math.round(bossBase.defMax * 1.05),
    spd: bossBase.spd, crit: bossBase.crit, luk: bossBase.luk
  };
  const bc = nextCell();
  const bid = 'm' + (nid++);
  entities.push({
    id: bid, kind: 'monster', x: bc.x, y: bc.y, boss: true,
    mon: {
      id: bid, name: bigSkin.name || '洞窟 BOSS', sprite: bigSkin.sprite, tier: 2,
      bossLabel: '洞窟 BOSS', level: Math.round(f * 1.2), stats: bstats,
      hp: bstats.hp, maxHp: bstats.hp, gold: Math.round((10 + f * 3.4) * 3.2 * goldMul),
      drop: 'drop:cave_boss', diamondChance: 100, equipChance: 100, theme
    }
  });
  const piles = 1 + Math.floor(rnd() * 3);
  for (let i = 0; i < piles; i++) {
    const cell = nextCell();
    const r = rnd();
    if (r < 0.34) entities.push({ id: nil(), kind: 'equip', x: cell.x, y: cell.y, tplId: randomEquipForFloor(f, 1) });
    else if (r < 0.62) entities.push({ id: nil(), kind: 'gold', x: cell.x, y: cell.y, count: Math.round((12 + f * 3) * goldMul) });
    else if (r < 0.82) entities.push({ id: nil(), kind: 'potion', x: cell.x, y: cell.y, itemId: rndInt(0, 2), count: 1 });
    else entities.push({ id: nil(), kind: 'chest', x: cell.x, y: cell.y, level: clamp(f, 1, 99) });
  }
  const layout = {
    floor: f, cols, rows, tiles, entities, stairUp: null, stairDown: null,
    spawn, portal, cave: true, caveKey: clamp(Math.round(keyLevel) || 1, 1, 6),
    seed, theme, name: '洞窟 Lv.' + f,
    wallMat: (tpl && tpl.wallMat) || 'graystone',
    groundMat: (tpl && tpl.groundMat != null) ? tpl.groundMat : 2,
    groundVar: (tpl && tpl.groundVar) || 1
  };
  layout.layoutHash = crypto.createHash('sha1').update(JSON.stringify({
    floor: f, cave: true, caveKey: layout.caveKey, cols, rows, tiles,
    entities: entities.map(e => [e.id, e.kind, e.x, e.y, e.mon ? [e.mon.name, e.mon.stats.hp] : e.level != null ? e.level : e.count])
  })).digest('hex').slice(0, 16);
  return layout;
}

/* 生成楼层布局：几何来自楼层模板，种子决定怪物血量/金币抖动与掉落变体 */
function buildFloor(n, seed) {
  const fd = floors.floors[String(n)];
  if (!fd) return null;
  const cols = fd.w || fd.cols, rows = fd.h || fd.rows;
  const tiles = [];
  for (let y = 0; y < rows; y++) {
    const row = String(fd.tiles[y] || '').padEnd(cols, '#');
    // 数字门＝洞窟入口，联机层不开放洞窟，统一改回地面
    tiles.push(row.replace(/[1-9]/g, '.'));
  }
  const entities = [];
  let stairUp = null, stairDown = null;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const ch = tiles[y][x];
      if (ch === '^') stairUp = { x, y };
      if (ch === 'v') stairDown = { x, y };
    }
  }
  const rnd = mulberry32(seed >>> 0);
  let nid = 0;
  for (const e of (fd.entities || [])) {
    if (e.kind === 'stair_up') { stairUp = { x: e.x, y: e.y }; continue; }
    if (e.kind === 'stair_down') { stairDown = { x: e.x, y: e.y }; continue; }
    if (e.kind === 'spawn' || e.kind === 'door' || e.kind === 'npc' || e.kind === 'storyNpc' || e.kind === 'instDoor') continue;
    if (e.kind === 'monster') {
      const stats = monsterStats(e);
      // 种子抖动：同一房间内两端看到的数值完全一致
      const k = 0.94 + rnd() * 0.12;
      stats.hp = Math.max(1, Math.round(stats.hp * k));
      stats.atkMin = Math.max(1, Math.round(stats.atkMin * k));
      stats.atkMax = Math.max(stats.atkMin + 1, Math.round(stats.atkMax * k));
      const name = e.name || (monBySprite.get(e.sprite) || {}).name || '恶念';
      const mid = 'm' + (nid++);
      entities.push({
        id: mid, kind: 'monster', x: e.x, y: e.y,
        mon: {
          id: mid, name, sprite: e.sprite,
          artKey: e.artKey, tier: e.tier || 0, level: e.level || 1,
          stats, hp: stats.hp, maxHp: stats.hp,
          gold: e.gold || 0, drop: e.drop || 'drop:t0',
          bossLabel: (e.tier === 3 ? '最终 BOSS' : e.tier === 2 ? '区域 BOSS' : e.tier === 1 ? '精英 BOSS' : ''),
          diamondChance: e.diamondChance || 0, equipChance: e.equipChance || 0
        }
      });
      continue;
    }
    if (e.kind === 'chest') {
      entities.push({ id: 'i' + (nid++), kind: 'chest', x: e.x, y: e.y, level: clamp(e.level != null ? e.level : (e.itemId || 1), 1, 99) });
      continue;
    }
    if (e.kind === 'gold' || e.kind === 'diamond' || e.kind === 'potion' || e.kind === 'key' || e.kind === 'equip' || e.kind === 'tablet' || e.kind === 'scroll') {
      const item = { id: 'i' + (nid++), kind: e.kind, x: e.x, y: e.y };
      if (e.kind === 'gold' || e.kind === 'diamond') item.count = e.count || 1;
      if (e.kind === 'potion' || e.kind === 'key') item.itemId = e.itemId != null ? e.itemId : (e.kind === 'key' ? 1 : 0);
      if (e.kind === 'potion' || e.kind === 'key' || e.kind === 'scroll') item.count = e.count || 1;
      if (e.kind === 'equip') item.tplId = e.tplId;
      if (e.kind === 'tablet') item.tabletIdx = e.tabletIdx != null ? e.tabletIdx : (e.itemId || 0);
      if (e.kind === 'scroll') item.scrollId = e.scrollId || 1;
      entities.push(item);
    }
  }
  const layout = {
    floor: n, cols, rows, tiles,
    entities, stairUp, stairDown, seed,
    theme: clamp(Math.floor((n - 1) / 10), 0, 9),
    name: fd.name || ('第 ' + n + ' 层'),
    wallMat: fd.wallMat || 'stone',
    groundMat: fd.groundMat != null ? fd.groundMat : 3,
    groundVar: fd.groundVar || 1
  };
  layout.layoutHash = crypto.createHash('sha1').update(JSON.stringify({
    floor: n, cols, rows, tiles, stairUp, stairDown,
    entities: entities.map(e => [e.id, e.kind, e.x, e.y, e.mon ? [e.mon.name, e.mon.stats.hp] : e.level != null ? e.level : e.count])
  })).digest('hex').slice(0, 16);
  return layout;
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function walkableChar(ch) { return !WALK_BLOCK.has(ch); }

module.exports = {
  floors, monBySprite, equips, potions, chestsCfg, drops, skillsCfg, skillBuild,
  buildFloor, buildCave, monsterStats, rollChest, rollMonsterDrop, rollMonsterLoot: rollMonsterDrop,
  clamp, rndInt, pick, hashSeed, walkableChar
};
