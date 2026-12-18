/* Buff 引擎（客户端）：中毒 / 隐身 / 护盾 / 灼烧 / 再生 / 虚弱 / 破甲 / 麻痹
   与 server-src/buff.js 使用完全相同的公式，服务端负责权威结算，客户端只做表现。
   设计要点：
   - 触发概率：p = min(base 2 + 0.4×L + B, 18)（百分点），L=clamp(攻方luk−0.5×受方luk,0,20)
   - 每个 Buff 独立 ICD，ICD 内不重复触发（时长按秒，由战斗内累计时间驱动）
   - 叠层 / 刷新 / 护盾累加 / 控制替换：由 stackMode 决定
   - 控制（麻痹）递减：1.2s → 0.6s → 免疫 8s；BOSS 时长×0.5、免疫 12s；韧骨可缩短控制
   - 减益（虚弱/破甲）按层数降低攻击/防御；灼烧与中毒为持续伤害，再生为持续恢复
   - 隐身提供 40% 闪避，持有者出手后立即移除 */
const BuffEngine = {
  defs: {},
  defList: [],
  affixDefs: [],
  init() {
    const src = (typeof DB !== 'undefined' && DB.buffs) ? DB.buffs : {};
    const items = Array.isArray(src.items) ? src.items : [];
    this.defs = {};
    this.defList = [];
    for (const it of items) {
      if (!it || !it.id) continue;
      const d = Object.assign({
        baseChance: 2, luckCoef: 0.4, capChance: 18, icd: 5, duration: 6, maxStacks: 1,
        stackMode: 'stack', kind: 'buff', dotPct: 0, dodge: 0, absorbPct: 0, onAttackRemove: false,
        target: 'self', name: it.id, icon: '◆', color: '#e8d8bd', desc: ''
      }, it);
      this.defs[d.id] = d;
      this.defList.push(d);
    }
    this.affixDefs = Array.isArray(src.affixes) ? src.affixes : [];
    return this;
  },
  def(id) { return this.defs[id] || null; },
  newState() { return { list: {}, icd: {}, ctrl: { count: 0, immuneUntil: 0 } }; },
  /* 设计公式（单位：百分点）：
     L = clamp(攻方luk - 0.5×受方luk, 0, 20)
     p = min(base 2 + 0.4×L + B, 硬上限 18)
     返回值换算成 0~1 概率。B 为该 Buff 对应词条的 procBonus 点数（同类取最高）。 */
  chance(id, att, def, procBonus) {
    const d = this.def(id);
    if (!d) return 0;
    att = att || {}; def = def || {};
    const L = clamp((att.luk || 0) - 0.5 * (def.luk || 0), 0, 20);
    const p = Math.min((d.baseChance || 0) + (d.luckCoef == null ? 0.4 : d.luckCoef) * L + (procBonus || 0),
      d.capChance == null ? 18 : d.capChance);
    return Math.max(0, p) / 100;
  },
  stacks(st, id) {
    const b = st && st.list && st.list[id];
    return b ? (b.stacks || 0) : 0;
  },
  has(st, id) { return this.stacks(st, id) > 0; },
  /* 控制递减：每目标记录已生效次数与免疫截止时间
     返回本次控制时长（秒），0 表示免疫 / 不生效 */
  controlDuration(st, id, t, ctx) {
    const d = this.def(id);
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
  /* 直接施加：ctx = { power, hpMax, boss, tenacity } */
  apply(st, id, t, ctx) {
    const d = this.def(id);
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
    if (d.stackMode === 'refresh') b.stacks = 1;
    else if (d.stackMode === 'replace') b.stacks = 1;
    else b.stacks = Math.min(d.maxStacks, (cur ? cur.stacks : 0) + 1);
    b.until = t + d.duration;
    // 战技可传入本次生效的百分比（b.pct），用于等级缩放；常规触发不传，沿用 Buff 表数值
    if (ctx.pct != null) b.pct = ctx.pct;
    if (d.dotPct && ctx.power) b.power = ctx.power;
    if (d.absorbPct && ctx.hpMax) {
      const pct = (b.pct != null ? b.pct : d.absorbPct);
      const add = Math.max(1, Math.round(ctx.hpMax * pct));
      b.pool = Math.max(0, b.pool || 0) + add;
    }
    st.list[id] = b;
    return true;
  },
  /* 命中时结算一次触发：ICD 判定 → 概率判定 → 施加（控制免疫时不占 ICD） */
  tryProc(st, id, att, def, procBonus, t, ctx) {
    if (!st) return false;
    const d = this.def(id);
    if (!d) return false;
    const icdUntil = st.icd[id] || 0;
    if (t < icdUntil) return false;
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
      else if (b.pool != null && b.pool <= 0 && this.def(id) && this.def(id).absorbPct) delete st.list[id];
    }
  },
  /* 目标是否处于控制（麻痹）状态 */
  stunned(st, t) {
    for (const id of Object.keys((st && st.list) || {})) {
      const d = this.def(id);
      const b = st.list[id];
      if (d && d.control && b && b.until > t) return true;
    }
    return false;
  },
  dodge(st) {
    for (const id of Object.keys((st && st.list) || {})) {
      const d = this.def(id);
      if (d && d.dodge > 0) return d.dodge;
    }
    return 0;
  },
  /* 护盾吸收：返回实际进入生命的伤害 */
  absorb(st, dmg) {
    if (!st || !st.list || dmg <= 0) return { dmg: dmg, absorbed: 0 };
    for (const id of Object.keys(st.list)) {
      const d = this.def(id);
      const b = st.list[id];
      if (!d || !d.absorbPct || !b || !(b.pool > 0)) continue;
      const take = Math.min(b.pool, dmg);
      b.pool -= take;
      dmg -= take;
      if (b.pool <= 0) delete st.list[id];
      return { dmg: Math.max(0, dmg), absorbed: take };
    }
    return { dmg: dmg, absorbed: 0 };
  },
  /* 出手后移除标记类 Buff（隐身） */
  onAttack(st) {
    if (!st || !st.list) return false;
    let removed = false;
    for (const id of Object.keys(st.list)) {
      const d = this.def(id);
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
  /* 持续伤害分项（中毒 / 灼烧），供飘字与多段结算使用 */
  dotParts(st) {
    const out = [];
    for (const id of Object.keys((st && st.list) || {})) {
      const d = this.def(id);
      const b = st.list[id];
      if (!d || !d.dotPct || !b) continue;
      const dps = (b.power || 0) * d.dotPct * (b.stacks || 0);
      if (dps > 0) out.push({ id, name: d.name, color: d.color, dps, stacks: b.stacks || 1 });
    }
    return out;
  },
  /* 持续伤害总和（每秒） */
  dotDps(st) {
    return this.dotParts(st).reduce((a, p) => a + p.dps, 0);
  },
  /* 兼容旧调用 */
  poisonDps(st) { return this.dotDps(st); },
  /* 持续恢复（每秒） */
  hotPerSec(st, hpMax) {
    let heal = 0;
    for (const id of Object.keys((st && st.list) || {})) {
      const d = this.def(id);
      const b = st.list[id];
      if (d && d.healPct && b) heal += (hpMax || 0) * (b.pct != null ? b.pct : d.healPct) * (b.stacks || 0);
    }
    return heal;
  },
  /* 减益：攻击 / 防御乘区（战技增益 atkUp 同走这里，上限放宽到 2.5 倍） */
  atkMul(st) {
    let m = 1;
    for (const id of Object.keys((st && st.list) || {})) {
      const d = this.def(id);
      const b = st.list[id];
      if (!d || !b) continue;
      if (d.atkDown) m *= Math.max(0, 1 - d.atkDown * (b.stacks || 1));
      if (d.atkUp) m *= Math.max(0, 1 + (b.pct != null ? b.pct : d.atkUp) * (b.stacks || 1));
    }
    return clamp(m, 0.2, 2.5);
  },
  defMul(st) {
    let m = 1;
    for (const id of Object.keys((st && st.list) || {})) {
      const d = this.def(id);
      const b = st.list[id];
      if (d && d.defDown && b) m *= Math.max(0, 1 - d.defDown * (b.stacks || 1));
    }
    return clamp(m, 0.1, 1);
  },
  /* 增益：受到伤害降低的比例（战技铁壁等），0~0.8 */
  defUp(st) {
    let up = 0;
    for (const id of Object.keys((st && st.list) || {})) {
      const d = this.def(id);
      const b = st.list[id];
      if (d && d.defUp && b) up += (b.pct != null ? b.pct : d.defUp) * (b.stacks || 1);
    }
    return clamp(up, 0, 0.8);
  },
  /* 服务端广播 / UI 用快照 */
  snapshot(st, t) {
    const out = [];
    for (const id of Object.keys((st && st.list) || {})) {
      const d = this.def(id);
      const b = st.list[id];
      if (!d || !b) continue;
      const remain = Math.max(0, b.until - t);
      const total = b.dur || d.duration || 1;
      out.push({
        id, name: d.name, icon: d.icon, color: d.color, kind: d.kind || 'buff',
        stacks: b.stacks || 1, remain: Math.round(remain * 10) / 10,
        duration: total, ratio: Math.max(0, Math.min(1, remain / Math.max(0.001, total))),
        pool: b.pool || 0
      });
    }
    return out;
  },

  /* ---------- 装备词条 ---------- */
  /* 品质决定词条条数：白 0 / 绿 1 / 蓝紫 2 / 橙彩 3 */
  affixCount(rarity) {
    return rarity >= 4 ? 3 : rarity >= 2 ? 2 : rarity >= 1 ? 1 : 0;
  },
  /* p28：词条落盘只存 id 与数值 v，文案/属性从 12 条定义反查 */
  affixDef(id) {
    if (!id) return null;
    for (const d of this.affixDefs) if (d.id === id) return d;
    return null;
  },
  affixNorm(a) {
    if (!a || typeof a !== 'object' || !a.id) return null;
    let v = a.v;
    if (v == null) v = a.buff ? (Number(a.procBonus) || 0) : (Number(a.value) || 0);
    v = Number(v);
    if (!Number.isFinite(v)) v = 0;
    return { id: String(a.id), v: Math.round(v * 1000) / 1000 };
  },
  /* UI 用：把紧凑词条还原成完整信息 */
  affixInfo(a) {
    const c = this.affixNorm(a);
    if (!c) return null;
    const d = this.affixDef(c.id);
    if (!d) return null;
    return {
      id: d.id, name: d.name, buff: d.buff || null, stat: d.stat || null,
      value: d.stat ? c.v : 0, procBonus: d.buff ? c.v : 0,
      minRarity: d.minRarity || 1, v: c.v
    };
  },
  affixText(a) {
    const x = this.affixInfo(a);
    if (!x) return '';
    if (x.buff) return x.name + ' +' + x.procBonus + ' 点触发率';
    const v = x.value;
    if (x.stat === 'crit') return x.name + ' 暴击 +' + v;
    if (x.stat === 'atkPct') return x.name + ' 攻击 +' + Math.round(v * 100) + '%';
    if (x.stat === 'dotResist') return x.name + ' 持续伤害 −' + Math.round(v * 100) + '%';
    if (x.stat === 'tenacity') return x.name + ' 控制时长 −' + Math.round(v * 100) + '%';
    return x.name;
  },
  affixScore(a) {
    const x = this.affixInfo(a);
    if (!x) return -1;
    const v = x.buff ? x.procBonus : x.value * 100;
    return (x.minRarity || 1) * 100 + v;
  },
  rollAffixes(rarity) {
    const n = this.affixCount(rarity);
    if (!n || !this.affixDefs.length) return [];
    const pool = this.affixDefs.filter(a => (a.minRarity || 1) <= rarity);
    if (!pool.length) return [];
    const out = [];
    const used = new Set();
    // 词条 procBonus 以百分点计：绿装 +0，蓝紫 +1，橙彩 +2（叠在词条基础值上）
    const bonus = rarity >= 4 ? 2 : rarity >= 2 ? 1 : 0;
    for (let i = 0; i < n; i++) {
      const cand = pool.filter(a => !used.has(a.id));
      if (!cand.length) break;
      const a = cand[Math.floor(Rng.next() * cand.length)];
      used.add(a.id);
      const v = a.buff ? (a.procBonus || 0) + bonus : (a.value || 0);
      out.push({ id: a.id, v: Math.round(v * 1000) / 1000 });
    }
    return out;
  },
  /* 同类取最高：词条按 Buff / 属性分别聚合，不叠加 */
  sumAffixes(affixes) {
    const res = { procBonus: 0, procBonusByBuff: {}, critBonus: 0, atkPct: 0, dotResist: 0, tenacity: 0 };
    for (const a of (affixes || [])) {
      const x = this.affixInfo(a);
      if (!x) continue;
      if (x.buff) {
        const pb = Number(x.procBonus) || 0;
        res.procBonusByBuff[x.buff] = Math.max(res.procBonusByBuff[x.buff] || 0, pb);
        res.procBonus = Math.max(res.procBonus, pb);
      }
      if (x.stat) {
        const key = x.stat === 'crit' ? 'critBonus' : x.stat;
        if (res[key] !== undefined) res[key] = Math.max(res[key], Number(x.value) || 0);
      }
    }
    return res;
  },
  affixBonus(st, id) {
    const map = (st && st.procBonusByBuff) || {};
    return map[id] || 0;
  },
  /* 当前装备覆盖到的 Buff 种类 */
  affixBuffs() {
    const set = {};
    if (typeof S === 'undefined' || !S.equipped) return set;
    for (const slot of SLOTS) {
      const it = S.equipped[slot];
      if (!it || !Array.isArray(it.affixes)) continue;
      for (const a of it.affixes) {
        const x = this.affixInfo(a);
        if (x && x.buff) set[x.buff] = true;
      }
    }
    return set;
  }
};
