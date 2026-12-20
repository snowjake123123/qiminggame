/* p72b：竞技场分段匹配（纯函数，服务端权威）
   - 按等级段位 + 战力窗口筛选可挑战对象，避免 Lv.1 匹配到数万战力
   - 同段无对手时只降一档，并返回 fallback 提示；更高段位一律不展示
   - 客户端只负责展示 match.tier / powerMin~max 与 fallback 提示 */
const { computeStats } = require('./heroes');

const BRACKETS = [
  { id: 'iron', name: '凡铁', minLevel: 1, maxLevel: 5 },
  { id: 'bronze', name: '青铜', minLevel: 6, maxLevel: 10 },
  { id: 'silver', name: '白银', minLevel: 11, maxLevel: 20 },
  { id: 'gold', name: '黄金', minLevel: 21, maxLevel: 30 },
  { id: 'plat', name: '铂金', minLevel: 31, maxLevel: 40 },
  { id: 'dia', name: '钻石', minLevel: 41, maxLevel: 55 },
  { id: 'star', name: '星耀', minLevel: 56, maxLevel: 70 },
  { id: 'king', name: '王者', minLevel: 71, maxLevel: 999 }
];
function lv(v) { return Math.max(1, Math.round(Number(v) || 1)); }
function pw(v) { return Math.max(0, Math.round(Number(v) || 0)); }
/* p85：战力统一口径（与 arena.js 原先的 powerOf 完全一致），便于按段位校准 AI */
function powerOf(st) {
  st = st || {};
  return Math.round(
    (st.hpMax || 1) * 0.45 +
    ((st.atkMin || 0) + (st.atkMax || 0)) * 4 +
    ((st.defMin || 0) + (st.defMax || 0)) * 3 +
    (st.spd || 0) * 6 + (st.crit || 0) * 8 + (st.luk || 0) * 4
  );
}
/* p85：竞技场常驻 AI 按段位分布，保证每个段位都有可挑战 / 可组队的 AI
   - 等级取段位内中段，战力按同等级真人裸装配属性校准（不再是 Lv12 ≈ 3148 战力） */
const AI_BRACKET_LEVELS = [3, 8, 15, 25, 35, 48, 63, 80];
function aiLevelForBracket(index) {
  const i = Math.max(0, Math.min(AI_BRACKET_LEVELS.length - 1, Math.round(Number(index) || 0)));
  return AI_BRACKET_LEVELS[i];
}
function aiPlan(count) {
  const n = Math.max(1, Math.min(40, Math.round(Number(count) || 1)));
  const out = [];
  for (let i = 0; i < n; i++) {
    const bi = i % BRACKETS.length;
    const round = Math.floor(i / BRACKETS.length);
    const b = BRACKETS[bi];
    const level = Math.max(b.minLevel, Math.min(b.maxLevel, AI_BRACKET_LEVELS[bi] + (round ? round * 2 : 0)));
    out.push({ level: level, bracket: b.id, tier: b.name });
  }
  return out;
}
/* 与同等级真人（裸装配）同一量级，避免 AI 战力远超玩家匹配窗口 */
function aiStats(level) {
  const base = computeStats({}, 'sheng', lv(level)).stats;
  return {
    hpMax: base.hpMax, atkMin: base.atkMin, atkMax: base.atkMax,
    defMin: base.defMin, defMax: base.defMax,
    spd: base.spd, crit: base.crit, luk: base.luk,
    dotResist: 0, tenacity: 0, procBonus: 0, procBonusByBuff: {}
  };
}
function aiPower(level) { return powerOf(aiStats(level)); }
/* 段位关系（不看战力）：same / lower / out */
function bracketRelation(meLevel, level) {
  const mi = bracketIndex(meLevel), ti = bracketIndex(level);
  if (ti === mi) return 'same';
  if (ti === mi - 1) return 'lower';
  return 'out';
}

function bracketIndex(level) {
  const n = lv(level);
  for (let i = 0; i < BRACKETS.length; i++) if (n <= BRACKETS[i].maxLevel) return i;
  return BRACKETS.length - 1;
}
function bracketOf(level) { return BRACKETS[bracketIndex(level)]; }
/* 战力窗口：至少 ±800（保证低战力也有可打对手），或挑战者战力的 ±40%，取大者 */
function powerWindow(power) {
  const p = pw(power);
  return Math.max(800, Math.round(p * 0.4));
}
function windowOf(power) {
  const d = powerWindow(power);
  return { min: Math.max(1, pw(power) - d), max: pw(power) + d };
}
function powerOk(mePower, targetPower) {
  const w = windowOf(mePower);
  return pw(targetPower) >= w.min && pw(targetPower) <= w.max;
}
/* 目标相对挑战者的匹配档：same 同段 / lower 低一档 / out 不匹配 */
function relation(me, level, power) {
  const mi = bracketIndex(me.level);
  const ti = bracketIndex(level);
  if (!powerOk(me.power, power)) return 'out';
  if (ti === mi) return 'same';
  if (ti === mi - 1) return 'lower';
  return 'out';
}
function matchInfo(me, bracket, fallback) {
  const w = windowOf(me.power);
  const b = bracket || bracketOf(me.level);
  return {
    tier: b.name, bracket: b.id,
    minLevel: b.minLevel, maxLevel: b.maxLevel,
    powerMin: w.min, powerMax: w.max,
    myLevel: lv(me.level), myPower: pw(me.power), myTier: bracketOf(me.level).name,
    fallback: !!fallback,
    hint: fallback ? ('本段位暂无合适对手，已为你降一档匹配「' + b.name + '」') : ''
  };
}
/* 过滤面板列表：优先同段；同段无人时保留低一档并标记 fallback
   rows: [{self, level, power, ...}]；返回 {rows, match}
   p85：AI 行带 ai/bot 标记，严格窗口内一个都没有时，同段 AI 不受战力窗口限制（标记 aiRelaxed） */
function filterRows(rows, me) {
  me = { level: lv(me && me.level), power: pw(me && me.power) };
  const list = Array.isArray(rows) ? rows : [];
  const self = list.filter(function (r) { return r && r.self; });
  const same = [], lower = [];
  const aiSame = [], aiLower = [];
  for (const r of list) {
    if (!r || r.self) continue;
    const rel = relation(me, r.level, r.power);
    const isAi = !!(r.ai || r.bot);
    if (rel === 'same') same.push(Object.assign({}, r, { tier: bracketOf(me.level).name, inBracket: true }));
    else if (rel === 'lower') lower.push(Object.assign({}, r, { tier: bracketOf(r.level).name, inBracket: false }));
    else if (isAi) {
      /* 记录同段/低一档但战力超窗的 AI，作为兜底 */
      const br = bracketRelation(me.level, r.level);
      if (br === 'same') aiSame.push(Object.assign({}, r, { tier: bracketOf(me.level).name, inBracket: true, aiRelaxed: true }));
      else if (br === 'lower') aiLower.push(Object.assign({}, r, { tier: bracketOf(r.level).name, inBracket: false, aiRelaxed: true }));
    }
  }
  if (same.length) return { rows: self.concat(same), match: matchInfo(me, bracketOf(me.level), false) };
  if (lower.length) {
    const lowerBracket = bracketOf(Math.max.apply(null, lower.map(function (r) { return lv(r.level); })));
    return { rows: self.concat(lower), match: matchInfo(me, lowerBracket, true) };
  }
  /* p85：本段位没有任何窗口内对手时，放宽 AI 的战力窗口，保证任意段位都打得起来 */
  const relaxed = aiSame.length ? aiSame : aiLower;
  if (relaxed.length) {
    const b = bracketOf(Math.max.apply(null, relaxed.map(function (r) { return lv(r.level); })));
    const info = matchInfo(me, b, !aiSame.length);
    info.aiRelaxed = true;
    info.hint = '同段 AI 不受战力窗口限制，已为你放宽匹配（' + b.name + '）';
    return { rows: self.concat(relaxed), match: info };
  }
  const info = matchInfo(me, bracketOf(me.level), false);
  info.empty = true;
  info.hint = '当前段位暂无合适对手';
  return { rows: self, match: info };
}
/* AI 池分层：按同段 → 低一档选人，最多 limit 个；返回匹配结果
   p85：严格窗口内没有 AI 时，退化为「同段 AI 不看战力」，保证任意段位都有 AI 可打 */
function selectAi(candidates, me, limit) {
  me = { level: lv(me && me.level), power: pw(me && me.power) };
  const n = Math.max(1, Math.min(20, Math.round(Number(limit) || 8)));
  const all = Array.isArray(candidates) ? candidates : [];
  const same = [], lower = [];
  const aiSame = [], aiLower = [];
  for (const c of all) {
    const rel = relation(me, c.level, c.power);
    if (rel === 'same') same.push(c);
    else if (rel === 'lower') lower.push(c);
    else {
      const br = bracketRelation(me.level, c.level);
      if (br === 'same') aiSame.push(c);
      else if (br === 'lower') aiLower.push(c);
    }
  }
  same.sort(function (a, b) { return Math.abs(pw(a.power) - me.power) - Math.abs(pw(b.power) - me.power); });
  lower.sort(function (a, b) { return Math.abs(pw(a.power) - me.power) - Math.abs(pw(b.power) - me.power); });
  if (same.length) return { list: same.slice(0, n), fallback: false, bracket: bracketOf(me.level) };
  if (lower.length) {
    const lb = bracketOf(Math.max.apply(null, lower.map(function (c) { return lv(c.level); })));
    return { list: lower.slice(0, n), fallback: true, bracket: lb };
  }
  aiSame.sort(function (a, b) { return Math.abs(pw(a.power) - me.power) - Math.abs(pw(b.power) - me.power); });
  aiLower.sort(function (a, b) { return Math.abs(pw(a.power) - me.power) - Math.abs(pw(b.power) - me.power); });
  if (aiSame.length) {
    return { list: aiSame.slice(0, n), fallback: false, bracket: bracketOf(me.level), aiRelaxed: true };
  }
  if (aiLower.length) {
    const lb = bracketOf(Math.max.apply(null, aiLower.map(function (c) { return lv(c.level); })));
    return { list: aiLower.slice(0, n), fallback: true, bracket: lb, aiRelaxed: true };
  }
  return { list: [], fallback: false, bracket: bracketOf(me.level) };
}
/* 服务端校验挑战：同段或低一档且战力在窗口内
   p85：target 为 AI（第三参 true）时只校验段位，不看战力窗口；返回 aiRelaxed 供客户端说明
   第四参 anyBracket：AI 队伍人数补齐后可能跨段，团队战目标为 AI 时放行并提示 */
function allowChallenge(me, target, isAi, anyBracket) {
  const rel = relation({ level: lv(me.level), power: pw(me.power) }, target.level, target.power);
  if (rel === 'out') {
    if (isAi) {
      const br = bracketRelation(me.level, target.level);
      if (br === 'same' || br === 'lower' || anyBracket) {
        return {
          ok: true, fallback: br === 'lower', aiRelaxed: true,
          tier: bracketOf(target.level).name,
          msg: 'AI 对手不受战力窗口限制'
        };
      }
    }
    return {
      ok: false,
      msg: '对手不在你的匹配段位（' + bracketOf(me.level).name + '，战力 ' +
        windowOf(me.power).min + '–' + windowOf(me.power).max + '），请选择同段或低一档对手'
    };
  }
  return { ok: true, fallback: rel === 'lower', tier: rel === 'lower' ? bracketOf(target.level).name : bracketOf(me.level).name };
}

/* p75：最低段位（凡铁）无同段对手时的即时陪练
   - 等级 = 挑战者 ±1（夹在凡铁段内），战力 = 挑战者 0.85–1.1 倍
   - 名字不使用 AI 字样，服务端标记 rookie，客户端展示「陪练」标签
   - 陪练只参与竞技结算给真人发正常奖励，自身不写档案、不进排行榜 */
const ROOKIE_RATIOS = [0.88, 0.97, 1.08];
const ROOKIE_NAMES = ['塔下新枝', '见习剑客', '灰袍学徒'];
function isLowest(level) { return bracketIndex(level) === 0; }
function rookieSpecs(level) {
  const b = bracketOf(level);
  const base = lv(level);
  return ROOKIE_RATIOS.map(function (ratio, i) {
    const delta = [-1, 0, 1][i];
    return {
      level: Math.max(b.minLevel, Math.min(b.maxLevel, base + delta)),
      ratio: ratio,
      name: ROOKIE_NAMES[i]
    };
  });
}
/* 按比例缩放属性（含 hpMax），保证派生战力落在目标区间 */
function scaleStats(stats, ratio) {
  const src = stats || {};
  const r = Math.max(0.5, Math.min(1.5, Number(ratio) || 1));
  const out = {};
  for (const k of Object.keys(src)) {
    if (typeof src[k] === 'number' && isFinite(src[k])) out[k] = Math.max(0, Math.round(src[k] * r));
    else out[k] = src[k];
  }
  out.hpMax = Math.max(1, Math.round((Number(src.hpMax) || 1) * r));
  return out;
}

module.exports = {
  BRACKETS, bracketIndex, bracketOf, powerWindow, windowOf, powerOk,
  relation, matchInfo, filterRows, selectAi, allowChallenge,
  isLowest, rookieSpecs, scaleStats, ROOKIE_NAMES,
  /* p85：AI 战力校准 / 段位覆盖 / 段位关系 */
  powerOf, aiLevelForBracket, aiPlan, aiStats, aiPower, bracketRelation
};
