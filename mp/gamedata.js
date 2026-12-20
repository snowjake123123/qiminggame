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
  /* p65：战技槽与服务端逐槽对齐（修复非伤害战技被过滤导致槽位错位）。
     每个槽位保留自己的战技与类型，联机战斗按同一槽位显示和释放。 */
  const entries = [];
  for (let i = 0; i < 3; i++) {
    const id = slots[i];
    let e = null;
    if (id) {
      const sk = (cfg.skills || []).find(s => s.id === id);
      if (sk) {
        const lv = clamp(Math.round(Number(levels[sk.id]) || 0), 0, maxLv);
        if (lv > 0) {
          const base = { id: sk.id, name: String(sk.name || '战技').slice(0, 12), cat: sk.cat || 'dmg', cd: Math.max(1, Number(sk.cd) || 12) };
          if (sk.cat === 'dmg') {
            e = Object.assign(base, { mult: (Number(sk.dmgPct) || 1) + (lv - 1) * (Number(sk.dmgPctPer) || 0) });
          } else if (sk.cat === 'heal') {
            e = Object.assign(base, { healPct: (Number(sk.healPct) || 0.2) + (lv - 1) * (Number(sk.healPctPer) || 0) });
          } else if (sk.cat === 'buff') {
            e = Object.assign(base, { buffId: sk.buffId || '', buffPct: (Number(sk.buffPct) || 0.2) + (lv - 1) * (Number(sk.buffPctPer) || 0) });
          } else if (sk.cat === 'clean') {
            e = Object.assign(base, {
              healPct: (Number(sk.healPct) || 0.08) + (lv - 1) * (Number(sk.healPctPer) || 0),
              buffId: sk.buffId || '', buffPct: (Number(sk.buffPct) || 0) + (lv - 1) * (Number(sk.buffPctPer) || 0)
            });
          }
        }
      }
    }
    entries.push(e);
  }
  /* 空槽补「全力一击」：配置不满 3 槽或只装了非伤害战技时，
     仍有一个可显示、可释放的基础战技，不再整体回落默认槽。 */
  const basic = { id: 'basic', name: '全力一击', cat: 'dmg', mult: 1.8, cd: 12, basic: true };
  let placed = false;
  for (let i = 0; i < 3; i++) {
    if (!entries[i] && !placed) { entries[i] = Object.assign({}, basic); placed = true; }
  }
  const first = entries.find(e => e && e.cat === 'dmg' && !e.basic) || entries.find(e => e && e.cat === 'dmg') || null;
  return {
    power: Math.round(clamp(power, 0, 999999)),
    mult: Math.round(clamp(first ? first.mult : 1.8, 1, 4) * 100) / 100,
    name: first ? first.name : '全力一击',
    cd: first ? first.cd : 12,
    equipped: !!first,
    list: entries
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

/* p76：s = 隐形墙（服务端阻挡，访客端渲染成地面，碰撞才给提示） */
const WALK_BLOCK = new Set(['#', '~', 'L', 's']);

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
    /* p68：洞窟是联机获取特殊道具的途径之一，随机会刷钥匙 / 卷轴 / 石板 */
    if (r < 0.26) entities.push({ id: nil(), kind: 'equip', x: cell.x, y: cell.y, tplId: randomEquipForFloor(f, 1) });
    else if (r < 0.46) entities.push({ id: nil(), kind: 'gold', x: cell.x, y: cell.y, count: Math.round((12 + f * 3) * goldMul) });
    else if (r < 0.62) entities.push({ id: nil(), kind: 'potion', x: cell.x, y: cell.y, itemId: rndInt(0, 2), count: 1 });
    else if (r < 0.74) entities.push({ id: nil(), kind: 'chest', x: cell.x, y: cell.y, level: clamp(f, 1, 99) });
    else if (r < 0.86) entities.push({ id: nil(), kind: 'key', x: cell.x, y: cell.y, itemId: rndInt(1, 6), count: 1 });
    else if (r < 0.94) entities.push({ id: nil(), kind: 'scroll', x: cell.x, y: cell.y, scrollId: rndInt(1, 6), count: 1 });
    else entities.push({ id: nil(), kind: 'tablet', x: cell.x, y: cell.y, tabletIdx: rndInt(0, 9) });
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

/* p65：联机囚笼副本布局。规则与单机 makeCave 的 isInst 分支一致：
   固定副本模板、6 只小怪 + 1 只副本 BOSS、3–5 处物资堆、入口与传送门固定。 */
const INST_NAMES = ['懒念囚笼', '贪念囚笼', '馋念囚笼', '怯念囚笼', '藏念囚笼',
  '妒念囚笼', '吝念囚笼', '怨念囚笼', '奢念囚笼', '狂念囚笼'];
const INST_DROPS = ['drop:inst_equip0', 'drop:inst_gold', 'drop:inst_potion', 'drop:inst_equip1', 'drop:inst_chest',
  'drop:inst_equip2', 'drop:inst_gold', 'drop:inst_equip3', 'drop:inst_diamond', 'drop:inst_color'];
function buildInst(srcFloor, seed, instIdx) {
  const f = clamp(Math.round(srcFloor) || 1, 1, 99);
  const idx = clamp(Math.round(instIdx) || 0, 0, 9);
  const list = Array.isArray(floors.instances) ? floors.instances : [];
  const tpl = list[idx] || list[0] || null;
  const cols = (tpl && (tpl.w || tpl.cols)) || 9;
  const rows = (tpl && (tpl.h || tpl.rows)) || 16;
  const tiles = [];
  for (let y = 0; y < rows; y++) {
    const row = String((tpl && tpl.tiles && tpl.tiles[y]) || '#########').padEnd(cols, '#');
    tiles.push(row);
  }
  const rnd = mulberry32((seed ^ 0x7a3f91c5) >>> 0);
  const spawn = { x: Math.floor(cols / 2), y: rows - 3 };
  const portal = { x: spawn.x, y: rows - 2 };
  const setTile = (x, y, ch) => {
    if (y < 0 || y >= rows || x < 0 || x >= cols) return;
    tiles[y] = tiles[y].slice(0, x) + ch + tiles[y].slice(x + 1);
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
  let fi = 0;
  const nextCell = () => free[fi++] || { x: spawn.x, y: Math.max(1, spawn.y - 1) };
  const theme = clamp(Math.floor((f - 1) / 10), 0, 9);
  const pool = (monsters.skins.normal || []).slice(theme * 20, theme * 20 + 20);
  const fd = floors.floors[String(f)] || { entities: [] };
  const floorMon = (fd.entities || []).filter(e => e.kind === 'monster' && (e.tier || 0) === 0);
  const base = floorMon.length ? monsterStats(floorMon[0])
    : { hp: 400, atkMin: 20, atkMax: 26, defMin: 4, defMax: 7, spd: 6, crit: 0, luk: 0 };
  const entities = [];
  let nid = 0;
  const nil = () => 'i' + (nid++);
  const drop = INST_DROPS[idx] || 'drop:inst_equip0';
  for (let i = 0; i < 6; i++) {
    const skin = pool.length ? pool[Math.floor(rnd() * pool.length)] : (monsters.skins.normal[0] || {});
    const k = 0.9 + rnd() * 0.25;
    const stats = {
      hp: Math.max(1, Math.round(base.hp * k * 1.25)),
      atkMin: Math.max(1, Math.round(base.atkMin * k * 1.25)),
      atkMax: Math.max(2, Math.round(base.atkMax * k * 1.25)),
      defMin: Math.max(0, Math.round(base.defMin * k)),
      defMax: Math.max(1, Math.round(base.defMax * k)),
      spd: base.spd, crit: base.crit, luk: base.luk
    };
    const cell = nextCell();
    const mid = 'm' + (nid++);
    entities.push({
      id: mid, kind: 'monster', x: cell.x, y: cell.y,
      mon: {
        id: mid, name: skin.name || '囚笼魔物', sprite: skin.sprite, tier: 0,
        level: Math.max(1, Math.round(f * 0.9)), stats, hp: stats.hp, maxHp: stats.hp,
        gold: Math.round((10 + f * 3.4) * 1.2), drop,
        diamondChance: 0, equipChance: 0, theme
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
  const bigSkin = big.length ? big[Math.floor(rnd() * big.length)] : { name: '副本 BOSS', sprite: 'big0' };
  const bstats = {
    hp: Math.max(1, Math.round(bossBase.hp * 1.5)),
    atkMin: Math.max(1, Math.round(bossBase.atkMin * 1.12)),
    atkMax: Math.max(2, Math.round(bossBase.atkMax * 1.12)),
    defMin: Math.round(bossBase.defMin * 1.1), defMax: Math.round(bossBase.defMax * 1.1),
    spd: bossBase.spd, crit: bossBase.crit, luk: bossBase.luk
  };
  const bc = nextCell();
  const bid = 'm' + (nid++);
  entities.push({
    id: bid, kind: 'monster', x: bc.x, y: bc.y, boss: true,
    mon: {
      id: bid, name: bigSkin.name || '副本 BOSS', sprite: bigSkin.sprite, tier: 2,
      bossLabel: '副本 BOSS', level: Math.round(f * 1.2), stats: bstats,
      hp: bstats.hp, maxHp: bstats.hp, gold: Math.round((10 + f * 3.4) * 3.2),
      drop, diamondChance: 100, equipChance: 100, theme
    }
  });
  const piles = 3 + Math.floor(rnd() * 3);
  for (let i = 0; i < piles; i++) {
    const cell = nextCell();
    /* p68：囚笼副本也会随机刷特殊道具（钥匙 / 卷轴 / 石板），作为联机获取途径 */
    const rr = rnd();
    if (rr < 0.10) {
      entities.push({ id: nil(), kind: 'key', x: cell.x, y: cell.y, itemId: rndInt(1, 6), count: 1 });
      continue;
    }
    if (rr < 0.18) {
      entities.push({ id: nil(), kind: 'scroll', x: cell.x, y: cell.y, scrollId: rndInt(1, 6), count: 1 });
      continue;
    }
    if (rr < 0.24) {
      entities.push({ id: nil(), kind: 'tablet', x: cell.x, y: cell.y, tabletIdx: rndInt(0, 9) });
      continue;
    }
    if (idx === 1 || idx === 6) {
      const lo = idx === 1 ? [135, 315] : [2900, 4560];
      const amount = lo[0] + Math.floor(rnd() * (lo[1] - lo[0] + 1));
      entities.push({ id: nil(), kind: 'gold', x: cell.x, y: cell.y, count: 5 * Math.round(amount / 5) });
    } else if (idx === 2) {
      entities.push({ id: nil(), kind: 'potion', x: cell.x, y: cell.y, itemId: 1 + Math.floor(rnd() * 2), count: 1 });
    } else if (idx === 4) {
      entities.push({ id: nil(), kind: 'chest', x: cell.x, y: cell.y, level: clamp(f, 1, 99) });
    } else if (idx === 8) {
      entities.push({ id: nil(), kind: 'diamond', x: cell.x, y: cell.y, count: 1 + Math.floor(rnd() * 2) });
    } else {
      const rar = [0, 0, 1, 1, 2, 2, 3, 3, 4, 5][idx] || 0;
      entities.push({ id: nil(), kind: 'equip', x: cell.x, y: cell.y, tplId: randomEquipOfRarity(rar) });
    }
  }
  const layout = {
    floor: f, cols, rows, tiles, entities, stairUp: null, stairDown: null,
    spawn, portal, cave: true, instIdx: idx, name: INST_NAMES[idx] || ('囚笼 ' + (idx + 1)),
    seed, theme,
    wallMat: (tpl && tpl.wallMat) || 'graystone',
    groundMat: (tpl && tpl.groundMat != null) ? tpl.groundMat : 2,
    groundVar: (tpl && tpl.groundVar) || 1
  };
  layout.layoutHash = crypto.createHash('sha1').update(JSON.stringify({
    floor: f, inst: idx, cols, rows, tiles,
    entities: entities.map(e => [e.id, e.kind, e.x, e.y, e.level != null ? e.level : e.count])
  })).digest('hex').slice(0, 16);
  return layout;
}

/* p67：竞技场共享地图。固定 15×13 开放擂台，无怪物/物资/楼梯，
   只承载玩家自由走动、对话、交易、组队与 PK。 */
function buildArena(seed) {
  const cols = 15, rows = 13;
  const tiles = [];
  for (let y = 0; y < rows; y++) {
    let row = '';
    for (let x = 0; x < cols; x++) {
      const edge = x === 0 || y === 0 || x === cols - 1 || y === rows - 1;
      const pillar = (x === 4 || x === 10) && (y === 3 || y === 6 || y === 9);
      row += (edge || pillar) ? '#' : '.';
    }
    tiles.push(row);
  }
  const spawn = { x: 7, y: 10 };
  const layout = {
    floor: 1, cols, rows, tiles, entities: [],
    stairUp: null, stairDown: null, spawn, portal: null,
    cave: false, arena: true, name: '竞技场 · 共享擂台',
    seed: seed >>> 0, theme: 0, wallMat: 'stone', groundMat: 1, groundVar: 1
  };
  layout.layoutHash = crypto.createHash('sha1').update(JSON.stringify({
    arena: true, cols, rows, tiles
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
    if (e.kind === 'instDoor') {
      // p65：联机层保留囚笼石门，队长靠近后可带全队进入副本
      entities.push({ id: 'inst' + (e.instIdx || 0), kind: 'instDoor', instIdx: clamp(Math.round(e.instIdx) || 0, 0, 9), x: e.x, y: e.y });
      continue;
    }
    if (e.kind === 'spawn' || e.kind === 'door' || e.kind === 'npc' || e.kind === 'storyNpc') continue;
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
    /* p68：联机普通楼层地面只保留药水与金币；装备/钥匙/卷轴/石板/遗物等特殊道具
       改由洞窟与囚笼副本掉落（单机模板不受影响，buildFloor 只服务联机） */
    if (e.kind === 'diamond' || e.kind === 'key' || e.kind === 'equip' || e.kind === 'tablet' || e.kind === 'scroll' || e.kind === 'relic') {
      continue;
    }
    if (e.kind === 'gold' || e.kind === 'potion') {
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

/* p70：家园怪物模板。只开放普通怪与少量精英（tier 0/1），按等级给玩家选择。
   tplId 结构：n<索引> 普通怪，e<索引> 精英怪；都是 monsters.json 里的固定模板。 */
const HOME_TPL = (function () {
  const out = [];
  const normal = monsters.skins.normal || [];
  const mini = monsters.skins.mini || [];
  const picks = [0, 18, 36, 54, 72, 90, 108, 126, 144, 162, 180, 198];
  for (const i of picks) {
    const e = normal[i];
    if (!e) continue;
    out.push({
      tplId: 'n' + i, name: e.name || '家园魔物', sprite: e.sprite, artKey: e.artKey,
      tier: 0, level: clamp(Math.round(Number(e.level) || 1), 1, 60), base: e
    });
  }
  for (const i of [0, 10, 20, 30]) {
    const e = mini[i];
    if (!e) continue;
    out.push({
      tplId: 'e' + i, name: (e.name || '精英魔物') + '·精英', sprite: e.sprite, artKey: e.artKey,
      tier: 1, level: clamp(Math.round(Number(e.level) || 10), 1, 60), base: e
    });
  }
  return out;
})();
const HOME_TPL_MAP = new Map(HOME_TPL.map(t => [t.tplId, t]));
function homeTemplate(id) { return HOME_TPL_MAP.get(String(id || '')) || null; }
/* 家园怪物数值：以模板为基础，按园主设置的等级做线性放大 */
function homeMonsterStats(tpl, level) {
  const base = monsterStats(tpl.base);
  const lv = clamp(Math.round(Number(level) || 1), 1, 60);
  const k = clamp(0.55 + 0.075 * lv, 0.8, 3.2);
  return {
    hp: Math.max(1, Math.round(base.hp * k)),
    atkMin: Math.max(1, Math.round(base.atkMin * k)),
    atkMax: Math.max(2, Math.round(base.atkMax * k)),
    defMin: Math.max(0, Math.round(base.defMin * k)),
    defMax: Math.max(1, Math.round(base.defMax * k)),
    spd: base.spd, crit: base.crit, luk: base.luk
  };
}

/* p76：家园实例布局，9×9 双层瓦片。
   底层 0 地面 / 1 墙 / 2 隐形墙 / 3 草丛；对象层由园主布置。
   草丛中的怪物/陷阱/宝箱默认 hidden，访客靠近 1 格由服务端下发显形。
   已击杀的怪物与已领取的宝箱按访客实例（visit）恢复，保证断线重连保持进度。 */
const HOME_TILE_CHAR = ['.', '#', 's', 'g'];
const HOME_THEME_NUM = { bamboo: 2, ruin: 7, mist: 3, stardust: 7, mirror: 3 };
function buildHome(home) {
  const lay0 = (home && home.layout) || {};
  /* p82：9×9 与 11×11 共用构建，尺寸以布局为准 */
  const n = Math.max(9, Math.min(11, Math.round(Number(lay0.size) || (Array.isArray(lay0.tiles) ? lay0.tiles.length : 9)) || 9));
  const cols = n, rows = n;
  const lay = lay0;
  const spawn = lay.spawn || { x: 1, y: rows - 2 };
  const exit = lay.exit || { x: cols - 2, y: 1 };
  const killed = new Set((home && home.killed) || []);
  const claimed = (home && home.claimed) || {};
  const triggered = new Set((home && home.triggered) || []);
  const baseRows = Array.isArray(lay.tiles) ? lay.tiles : null;
  const tiles = [];
  for (let y = 0; y < rows; y++) {
    let row = '';
    for (let x = 0; x < cols; x++) {
      const edge = x === 0 || y === 0 || x === cols - 1 || y === rows - 1;
      let code = 0;
      if (baseRows && baseRows[y] && baseRows[y][x] != null) code = Math.round(Number(baseRows[y][x]) || 0);
      if (edge) code = 1;
      row += HOME_TILE_CHAR[code] || '.';
    }
    tiles.push(row);
  }
  const setTile = (x, y, ch) => {
    if (y < 0 || y >= rows || x < 0 || x >= cols) return;
    tiles[y] = tiles[y].slice(0, x) + ch + tiles[y].slice(x + 1);
  };
  /* 起点 / 终点必须是可站立地面 */
  setTile(spawn.x, spawn.y, '.');
  setTile(exit.x, exit.y, 'v');
  const onGrass = (x, y) => tiles[y] && tiles[y][x] === 'g';
  const entities = [];
  const monsters = Array.isArray(lay.monsters) ? lay.monsters : [];
  for (const m of monsters) {
    const tpl = homeTemplate(m.tplId);
    if (!tpl) continue;
    const stats = homeMonsterStats(tpl, m.level);
    const mon = {
      id: m.id, name: tpl.name, sprite: tpl.sprite, artKey: tpl.artKey,
      tier: tpl.tier, level: clamp(Math.round(Number(m.level) || 1), 1, 60),
      stats, hp: stats.hp, maxHp: stats.hp,
      gold: 0, drop: 'drop:t0', diamondChance: 0, equipChance: 0,
      bossLabel: tpl.tier === 1 ? '家园精英' : ''
    };
    entities.push({
      id: m.id, kind: 'monster', x: m.x, y: m.y, mon,
      hidden: onGrass(m.x, m.y), onGrass: onGrass(m.x, m.y),
      dead: killed.has(m.id)
    });
  }
  const traps = Array.isArray(lay.traps) ? lay.traps : [];
  for (const t of traps) {
    entities.push({
      id: t.id, kind: 'homeTrap', x: t.x, y: t.y, trap: t.kind || 'spike',
      hidden: onGrass(t.x, t.y), onGrass: onGrass(t.x, t.y), used: triggered.has(t.id)
    });
  }
  const rewards = Array.isArray(lay.rewards) ? lay.rewards : [];
  for (const r of rewards) {
    entities.push({
      id: r.id, kind: 'homeReward', x: r.x, y: r.y,
      rewardId: r.id, rewardKind: r.kind === 'diamond' ? 'diamond' : 'gold',
      amount: Math.max(0, Math.round(Number(r.amount) || 0)),
      requiresKills: monsters.length,
      hidden: onGrass(r.x, r.y), onGrass: onGrass(r.x, r.y),
      taken: !!claimed[r.id]
    });
  }
  const layout = {
    floor: 1, cols, rows, tiles, entities,
    stairUp: null, stairDown: exit, spawn, portal: null,
    cave: false, home: true,
    name: (home && home.name) || '家园',
    wallMat: 'stone', groundMat: 3, groundVar: 1,
    ownerPid: home && home.ownerPid, ownerName: home && home.ownerName,
    visitId: home && home.visitId, visitPreview: !!(home && home.preview),
    layoutHash: (home && home.layoutHash) || '',
    homeTheme: (lay && lay.themeId) || 'bamboo',
    theme: HOME_THEME_NUM[(lay && lay.themeId) || 'bamboo'] || 2,
    seed: 1
  };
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
  buildFloor, buildCave, buildInst, buildArena, buildHome, INST_NAMES, monsterStats, rollChest, rollMonsterDrop, rollMonsterLoot: rollMonsterDrop,
  HOME_TPL, homeTemplate, homeMonsterStats,
  clamp, rndInt, pick, hashSeed, walkableChar
};
