/* 角色模板与属性核算：与前端 data.js/state.js 同一份公式
   服务端不再直接信任客户端上报的最终属性，而是按 hero + 装备汇总重算并钳制。 */
const leveling = require('./leveling');

const PLAYER_BASE = { hp: 520, atkMin: 22, atkMax: 33, defMin: 8, defMax: 13, spd: 7, crit: 3, luk: 0 };

const HEROES = {
  sheng: { mul: { hp: 1, atk: 1, def: 1 }, add: { spd: 0, crit: 0, luk: 0 } },
  jin: { mul: { hp: 0.88, atk: 1.18, def: 0.92 }, add: { spd: 1, crit: 4, luk: 0 } },
  wu: { mul: { hp: 0.94, atk: 1.05, def: 0.94 }, add: { spd: 2, crit: 1, luk: 3 } },
  li: { mul: { hp: 1.18, atk: 0.94, def: 1.15 }, add: { spd: 0, crit: 0, luk: 0 } }
};

/* 装备汇总上限：按 equips.json 六个部位的最高档再留 15% 余量（含 +10 强化 1.4 倍） */
const GEAR_CAP = {
  hp: 110000, atkMin: 7600, atkMax: 7600, defMin: 4300, defMax: 4300,
  spd: 30, crit: 80, luk: 22,
  /* 词条触发率加成上限（百分点）：六件满词条约 30 点，留出扩展余量 */
  procBonus: 30,
  /* P2 新词条：同类取最高，服务端按上限钳制 */
  critBonus: 20, atkPct: 0.5, dotResist: 0.6, tenacity: 0.6
};
const FLOAT_GEAR = { atkPct: 1, dotResist: 1, tenacity: 1 };
/* 最终属性上限：正常后期配置的 1.6~1.8 倍，超出会被钳制 */
const FINAL_CAP = { hpMax: 700000, atkMin: 26000, atkMax: 26000, defMin: 22000, defMax: 22000 };

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function num(v, d) { return Number.isFinite(+v) ? +v : d; }

function sanitizeGear(g) {
  g = g || {};
  const out = {};
  for (const k of Object.keys(GEAR_CAP)) {
    const v = clamp(num(g[k], 0), 0, GEAR_CAP[k]);
    out[k] = FLOAT_GEAR[k] ? Math.round(v * 1000) / 1000 : Math.round(v);
  }
  return out;
}
/* 每 Buff 的触发率加成：同类取最高，单类上限 12 点（三条同名橙彩也到不了） */
function sanitizeProcMap(g) {
  const src = (g && g.procBonusByBuff) || {};
  const out = {};
  for (const id of Object.keys(src)) {
    const v = clamp(num(src[id], 0), 0, 12);
    if (v > 0) out[id] = Math.round(v * 100) / 100;
  }
  return out;
}

function computeStats(build, heroFallback, level) {
  build = build || {};
  const heroId = HEROES[build.hero] ? build.hero : (HEROES[heroFallback] ? heroFallback : 'sheng');
  const hero = HEROES[heroId];
  const gear = sanitizeGear(build.gear);
  const tl = build.talents || {};
  const tAtk = clamp(Math.round(num(tl.atk, 0)), 0, 10);
  const tDef = clamp(Math.round(num(tl.def, 0)), 0, 10);
  const tHp = clamp(Math.round(num(tl.hp, 0)), 0, 10);
  const sm = build.setMul || {};
  const setMul = {
    hp: clamp(num(sm.hp, 1), 1, 2.05),
    atk: clamp(num(sm.atk, 1), 1, 2.05),
    def: clamp(num(sm.def, 1), 1, 2.05)
  };
  const kAtk = 1 + 0.03 * tAtk, kDef = 1 + 0.03 * tDef, kHp = 1 + 0.04 * tHp;
  const affixAtk = 1 + clamp(gear.atkPct || 0, 0, 0.5);
  // p49 G1：等级温和成长，每级 +1% 生命/攻击/防御，与装备、天赋、套装同一乘区
  const lvMul = leveling.levelMul(level);
  let hp = (PLAYER_BASE.hp + gear.hp) * hero.mul.hp * kHp * setMul.hp * lvMul;
  let atkMin = (PLAYER_BASE.atkMin + gear.atkMin) * hero.mul.atk * kAtk * setMul.atk * affixAtk * lvMul;
  let atkMax = (PLAYER_BASE.atkMax + gear.atkMax) * hero.mul.atk * kAtk * setMul.atk * affixAtk * lvMul;
  let defMin = (PLAYER_BASE.defMin + gear.defMin) * hero.mul.def * kDef * setMul.def * lvMul;
  let defMax = (PLAYER_BASE.defMax + gear.defMax) * hero.mul.def * kDef * setMul.def * lvMul;
  const stats = {
    hpMax: clamp(Math.round(hp), 1, FINAL_CAP.hpMax),
    atkMin: clamp(Math.round(atkMin), 1, FINAL_CAP.atkMin),
    atkMax: clamp(Math.round(atkMax), 2, FINAL_CAP.atkMax),
    defMin: clamp(Math.round(defMin), 0, FINAL_CAP.defMin),
    defMax: clamp(Math.round(defMax), 0, FINAL_CAP.defMax),
    spd: clamp(Math.round(PLAYER_BASE.spd + gear.spd + hero.add.spd), 0, 40),
    crit: clamp(Math.round(PLAYER_BASE.crit + gear.crit + (gear.critBonus || 0) + hero.add.crit), 0, 75),
    luk: clamp(Math.round(PLAYER_BASE.luk + gear.luk + hero.add.luk), 0, 20),
    dotResist: clamp(gear.dotResist || 0, 0, 0.6),
    tenacity: clamp(gear.tenacity || 0, 0, 0.6),
    procBonus: clamp(gear.procBonus || 0, 0, GEAR_CAP.procBonus),
    procBonusByBuff: sanitizeProcMap(build.gear)
  };
  if (stats.atkMax < stats.atkMin) stats.atkMax = stats.atkMin + 1;
  if (stats.defMax < stats.defMin) stats.defMax = stats.defMin + 1;
  return { hero: heroId, stats };
}

/* 客户端上报的 stats 与服务端重算值偏差过大 → 以服务端为准并告警 */
function statsMismatch(clientStats, computed) {
  if (!clientStats) return false;
  const pairs = [['hpMax', computed.hpMax], ['atkMin', computed.atkMin], ['atkMax', computed.atkMax], ['defMin', computed.defMin], ['defMax', computed.defMax]];
  for (const [k, v] of pairs) {
    const c = Number(clientStats[k]);
    if (!Number.isFinite(c)) continue;
    if (Math.abs(c - v) > Math.max(6, v * 0.25)) return true;
  }
  return false;
}

module.exports = { PLAYER_BASE, HEROES, GEAR_CAP, FINAL_CAP, computeStats, sanitizeGear, statsMismatch };
