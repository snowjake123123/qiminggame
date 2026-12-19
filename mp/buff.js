/* Buff 引擎（服务端）：中毒 / 隐身 / 护盾 / 灼烧 / 再生 / 虚弱 / 破甲 / 麻痹
   与前端 js/buff.js 使用同一套公式（概率 / ICD / 叠加上限 / 护盾吸收 / 隐身闪避 /
   控制递减 / BOSS 抗性 / 减益乘区）。
   数据优先读取部署目录下的 buffs.json，缺失时使用内嵌的同一份定义。 */
const fs = require('fs');
const path = require('path');
const Rng = require('./rng');

const FALLBACK = {
  items: [
    { id: 'poison', name: '中毒', icon: '☠', color: '#8ee06a', kind: 'dot', target: 'enemy', baseChance: 2, luckCoef: 0.4, capChance: 18, icd: 5, duration: 8, maxStacks: 5, stackMode: 'stack', dotPct: 0.4, dodge: 0, absorbPct: 0, onAttackRemove: false },
    { id: 'stealth', name: '隐身', icon: '◑', color: '#9fb8ff', kind: 'buff', target: 'self', baseChance: 2, luckCoef: 0.4, capChance: 18, icd: 5, duration: 6, maxStacks: 1, stackMode: 'refresh', dotPct: 0, dodge: 0.4, absorbPct: 0, onAttackRemove: true },
    { id: 'shield', name: '护盾', icon: '◈', color: '#ffd36a', kind: 'shield', target: 'self', baseChance: 2, luckCoef: 0.4, capChance: 18, icd: 5, duration: 12, maxStacks: 3, stackMode: 'addPool', dotPct: 0, dodge: 0, absorbPct: 0.18, onAttackRemove: false },
    { id: 'burn', name: '灼烧', icon: '♨', color: '#ff8a4a', kind: 'dot', target: 'enemy', baseChance: 2, luckCoef: 0.4, capChance: 18, icd: 5, duration: 6, maxStacks: 3, stackMode: 'stack', dotPct: 0.25, dodge: 0, absorbPct: 0, onAttackRemove: false },
    { id: 'regen', name: '再生', icon: '✚', color: '#8ed178', kind: 'hot', target: 'self', baseChance: 2, luckCoef: 0.4, capChance: 18, icd: 5, duration: 8, maxStacks: 3, stackMode: 'stack', healPct: 0.02, dodge: 0, absorbPct: 0, onAttackRemove: false },
    { id: 'weaken', name: '虚弱', icon: '▼', color: '#c8a0ff', kind: 'debuff', target: 'enemy', baseChance: 2, luckCoef: 0.4, capChance: 18, icd: 5, duration: 8, maxStacks: 3, stackMode: 'stack', atkDown: 0.15, dodge: 0, absorbPct: 0, onAttackRemove: false },
    { id: 'armorBreak', name: '破甲', icon: '⚒', color: '#ff6a6a', kind: 'debuff', target: 'enemy', baseChance: 2, luckCoef: 0.4, capChance: 18, icd: 5, duration: 8, maxStacks: 3, stackMode: 'stack', defDown: 0.2, dodge: 0, absorbPct: 0, onAttackRemove: false },
    { id: 'paralysis', name: '麻痹', icon: '⚡', color: '#ffe066', kind: 'control', target: 'enemy', baseChance: 2, luckCoef: 0.4, capChance: 18, icd: 5, duration: 1.2, maxStacks: 1, stackMode: 'replace', control: true, controlDur: 1.2, bossMul: 0.5, bossImmune: 12, dodge: 0, absorbPct: 0, onAttackRemove: false }
  ],
  affixes: [
    { id: 'envenom', buff: 'poison', name: '淬毒', procBonus: 3, minRarity: 1 },
    { id: 'phantom', buff: 'stealth', name: '虚影', procBonus: 2, minRarity: 2 },
    { id: 'bulwark', buff: 'shield', name: '磐盾', procBonus: 3, minRarity: 1 },
    { id: 'immolate', buff: 'burn', name: '焚身', procBonus: 3, minRarity: 1 },
    { id: 'sunder', buff: 'armorBreak', name: '破甲', procBonus: 3, minRarity: 2 },
    { id: 'renew', buff: 'regen', name: '回春', procBonus: 3, minRarity: 1 },
    { id: 'soulrend', buff: 'weaken', name: '弱魂', procBonus: 2, minRarity: 2 },
    { id: 'bind', buff: 'paralysis', name: '缚魂', procBonus: 2, minRarity: 3 },
    { id: 'insight', stat: 'crit', name: '洞察', value: 4, minRarity: 1 },
    { id: 'mastery', stat: 'atkPct', name: '精通', value: 0.06, minRarity: 2 },
    { id: 'antidote', stat: 'dotResist', name: '毒抗', value: 0.2, minRarity: 1 },
    { id: 'toughbone', stat: 'tenacity', name: '韧骨', value: 0.2, minRarity: 1 }
  ]
};

function loadDefs() {
  const cands = [
    process.env.QM_BUFFS,
    path.join(__dirname, 'buffs.json'),
    path.join(__dirname, '..', 'game', 'data', 'buffs.json'),
    path.join(__dirname, '..', 'data', 'buffs.json')
  ].filter(Boolean);
  for (const p of cands) {
    try {
      const d = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (d && Array.isArray(d.items) && d.items.length) return d;
    } catch (e) { /* 继续尝试下一个路径 */ }
  }
  return FALLBACK;
}

const DATA = loadDefs();
const DEFS = {};
for (const it of DATA.items) {
  if (!it || !it.id) continue;
  DEFS[it.id] = Object.assign({
    baseChance: 2, luckCoef: 0.4, capChance: 18, icd: 5, duration: 6, maxStacks: 1,
    stackMode: 'stack', kind: 'buff', dotPct: 0, dodge: 0, absorbPct: 0, onAttackRemove: false, target: 'self'
  }, it);
}
const AFFIXES = Array.isArray(DATA.affixes) ? DATA.affixes : [];
/* p65：把战技自带 Buff（战意/铁壁/生生不息/明镜）并入服务端定义，
   联机战斗可以正常施放、显示与结算。 */
try {
  const sk = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'game', 'data', 'skills.json'), 'utf8'));
  for (const it of (sk.buffs || [])) {
    if (!it || !it.id || DEFS[it.id]) continue;
    DEFS[it.id] = Object.assign({
      baseChance: 2, luckCoef: 0.4, capChance: 18, icd: 5, duration: 8, maxStacks: 1,
      stackMode: 'refresh', kind: 'buff', dotPct: 0, dodge: 0, absorbPct: 0, onAttackRemove: false, target: 'self'
    }, it);
  }
} catch (e) { /* 缺少 skills.json 时忽略，战技伤害仍可用 */ }

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

const BuffEngine = {
  defs: DEFS,
  defList: DATA.items,
  affixDefs: AFFIXES,
  def(id) { return DEFS[id] || null; },
  newState() { return { list: {}, icd: {}, ctrl: { count: 0, immuneUntil: 0 } }; },
  /* 与前端同一公式（单位百分点）：p = min(2 + 0.4×L + B, 18)，L = clamp(攻方luk-0.5×受方luk,0,20) */
  chance(id, att, def, procBonus) {
    const d = DEFS[id];
    if (!d) return 0;
    att = att || {}; def = def || {};
    const L = clamp((att.luk || 0) - 0.5 * (def.luk || 0), 0, 20);
    const p = Math.min((d.baseChance || 0) + (d.luckCoef == null ? 0.4 : d.luckCoef) * L + (procBonus || 0),
      d.capChance == null ? 18 : d.capChance);
    return Math.max(0, p) / 100;
  },
  stacks(st, id) { const b = st && st.list && st.list[id]; return b ? (b.stacks || 0) : 0; },
  has(st, id) { return this.stacks(st, id) > 0; },
  controlDuration(st, id, t, ctx) {
    const d = DEFS[id];
    if (!d || !st) return 0;
    ctx = ctx || {};
    const c = st.ctrl || (st.ctrl = { count: 0, immuneUntil: 0 });
    if (t < (c.immuneUntil || 0)) return 0;
    const isBoss = !!ctx.boss;
    if ((c.count || 0) >= 2) {
      c.immuneUntil = t + (isBoss ? (d.bossImmune || 12) : 8);
      c.count = 0;
      return 0;
    }
    let dur = (d.controlDur || 1.2) * ((c.count || 0) === 0 ? 1 : 0.5);
    if (isBoss) dur *= (d.bossMul == null ? 0.5 : d.bossMul);
    const ten = clamp(ctx.tenacity || 0, 0, 0.6);
    dur *= (1 - ten);
    return Math.max(0.1, Math.round(dur * 100) / 100);
  },
  apply(st, id, t, ctx) {
    const d = DEFS[id];
    if (!d || !st) return false;
    ctx = ctx || {};
    const cur = st.list[id];
    const b = cur || { id, stacks: 0, until: 0, pool: 0, power: 0 };
    if (d.control) {
      const dur = this.controlDuration(st, id, t, ctx);
      if (dur <= 0) return false;
      const c = st.ctrl || (st.ctrl = { count: 0, immuneUntil: 0 });
      c.count = (c.count || 0) + 1;
      b.stacks = 1;
      b.dur = dur;
      b.until = t + dur;
      st.list[id] = b;
      return true;
    }
    if (d.stackMode === 'refresh' || d.stackMode === 'replace') b.stacks = 1;
    else b.stacks = Math.min(d.maxStacks, (cur ? cur.stacks : 0) + 1);
    b.until = t + d.duration;
    if (d.dotPct && ctx.power) b.power = ctx.power;
    if (d.absorbPct && ctx.hpMax) b.pool = Math.max(0, b.pool || 0) + Math.max(1, Math.round(ctx.hpMax * d.absorbPct));
    st.list[id] = b;
    return true;
  },
  tryProc(st, id, att, def, procBonus, t, ctx) {
    if (!st) return false;
    const d = DEFS[id];
    if (!d) return false;
    if (t < (st.icd[id] || 0)) return false;
    if (Rng.next() >= this.chance(id, att, def, procBonus)) return false;
    const ok = this.apply(st, id, t, ctx);
    if (ok) st.icd[id] = t + d.icd;
    return ok;
  },
  tick(st, t) {
    if (!st || !st.list) return;
    for (const id of Object.keys(st.list)) {
      const b = st.list[id];
      if (!b) { delete st.list[id]; continue; }
      if (b.until <= t) delete st.list[id];
    }
  },
  stunned(st, t) {
    for (const id of Object.keys((st && st.list) || {})) {
      const d = DEFS[id];
      const b = st.list[id];
      if (d && d.control && b && b.until > t) return true;
    }
    return false;
  },
  dodge(st) {
    for (const id of Object.keys((st && st.list) || {})) {
      const d = DEFS[id];
      if (d && d.dodge > 0) return d.dodge;
    }
    return 0;
  },
  absorb(st, dmg) {
    if (!st || !st.list || dmg <= 0) return { dmg, absorbed: 0 };
    for (const id of Object.keys(st.list)) {
      const d = DEFS[id];
      const b = st.list[id];
      if (!d || !d.absorbPct || !b || !(b.pool > 0)) continue;
      const take = Math.min(b.pool, dmg);
      b.pool -= take;
      dmg -= take;
      if (b.pool <= 0) delete st.list[id];
      return { dmg: Math.max(0, dmg), absorbed: take };
    }
    return { dmg, absorbed: 0 };
  },
  onAttack(st) {
    if (!st || !st.list) return false;
    let removed = false;
    for (const id of Object.keys(st.list)) {
      const d = DEFS[id];
      if (d && d.onAttackRemove) { delete st.list[id]; removed = true; }
    }
    return removed;
  },
  clear(st) {
    if (!st) return;
    st.list = {};
    st.icd = {};
    st.ctrl = { count: 0, immuneUntil: 0 };
  },
  dotParts(st) {
    const out = [];
    for (const id of Object.keys((st && st.list) || {})) {
      const d = DEFS[id];
      const b = st.list[id];
      if (!d || !d.dotPct || !b) continue;
      const dps = (b.power || 0) * d.dotPct * (b.stacks || 0);
      if (dps > 0) out.push({ id, name: d.name, color: d.color, dps, stacks: b.stacks || 1 });
    }
    return out;
  },
  dotDps(st) { return this.dotParts(st).reduce((a, p) => a + p.dps, 0); },
  poisonDps(st) { return this.dotDps(st); },
  hotPerSec(st, hpMax) {
    let heal = 0;
    for (const id of Object.keys((st && st.list) || {})) {
      const d = DEFS[id];
      const b = st.list[id];
      if (d && d.healPct && b) heal += (hpMax || 0) * d.healPct * (b.stacks || 0);
    }
    return heal;
  },
  atkMul(st) {
    let m = 1;
    for (const id of Object.keys((st && st.list) || {})) {
      const d = DEFS[id];
      const b = st.list[id];
      if (d && d.atkDown && b) m *= Math.max(0, 1 - d.atkDown * (b.stacks || 1));
    }
    return clamp(m, 0.2, 1);
  },
  defMul(st) {
    let m = 1;
    for (const id of Object.keys((st && st.list) || {})) {
      const d = DEFS[id];
      const b = st.list[id];
      if (d && d.defDown && b) m *= Math.max(0, 1 - d.defDown * (b.stacks || 1));
    }
    return clamp(m, 0.1, 1);
  },
  snapshot(st, t) {
    const out = [];
    for (const id of Object.keys((st && st.list) || {})) {
      const d = DEFS[id];
      const b = st.list[id];
      if (!d || !b) continue;
      const remain = Math.max(0, b.until - t);
      const total = b.dur || d.duration || 1;
      out.push({
        id, name: d.name, icon: d.icon, color: d.color, kind: d.kind || 'buff',
        stacks: b.stacks || 1, remain: Math.round(remain * 10) / 10,
        duration: total, ratio: clamp(remain / Math.max(0.001, total), 0, 1),
        pool: b.pool || 0
      });
    }
    return out;
  },
  sumAffixes(affixes) {
    const res = { procBonus: 0, procBonusByBuff: {}, critBonus: 0, atkPct: 0, dotResist: 0, tenacity: 0 };
    for (const a of (affixes || [])) {
      if (!a) continue;
      if (a.buff) {
        const pb = Number(a.procBonus) || 0;
        res.procBonusByBuff[a.buff] = Math.max(res.procBonusByBuff[a.buff] || 0, pb);
        res.procBonus = Math.max(res.procBonus, pb);
      }
      if (a.stat) {
        const key = a.stat === 'crit' ? 'critBonus' : a.stat;
        if (res[key] !== undefined) res[key] = Math.max(res[key], Number(a.value) || 0);
      }
    }
    return res;
  }
};

module.exports = { BuffEngine, BUFF_DEFS: DEFS, AFFIXES, clamp };
