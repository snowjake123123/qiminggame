/* p49 G1：服务端等级与经验（权威）
   - 等级 1~60，经验曲线 expNext = round(80 * lv^1.6 + 120 * lv)
   - 老账号一次性迁移：level = clamp(max(现有等级, 1 + floor(maxFloor/3)), 1, 60)
   - 迁移标记 levelVersion/starterExpGranted，重复登录不重复发放
   - 等级只做温和成长：每级 +1% 生命/攻击/防御（由 heroes.computeStats 统一乘区） */
const store = require('./store');

const MAX_LEVEL = 60;
const LEVEL_VERSION = 1;
const EXP_PER_LEVEL_MUL = 0.01;

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

function expNeed(level) {
  const lv = clamp(Math.round(Number(level) || 1), 1, MAX_LEVEL);
  return Math.round(80 * Math.pow(lv, 1.6) + 120 * lv);
}

/* 到达 level 所需的累计经验（不含当前级内经验） */
function totalExpFor(level) {
  const lv = clamp(Math.round(Number(level) || 1), 1, MAX_LEVEL);
  let sum = 0;
  for (let i = 1; i < lv; i++) sum += expNeed(i);
  return sum;
}

function levelMul(level) {
  const lv = clamp(Math.round(Number(level) || 1), 1, MAX_LEVEL);
  return 1 + EXP_PER_LEVEL_MUL * (lv - 1);
}

/* 老账号迁移：只执行一次；已有档案保留较高等级，经验按当前等级截断 */
function ensureProfile(pid) {
  const p = store.profile(pid);
  const oldLevel = clamp(Math.round(Number(p.level) || 0), 0, MAX_LEVEL);
  if (!p.levelVersion) {
    const formula = clamp(1 + Math.floor(Math.max(1, Math.round(Number(p.maxFloor) || 1)) / 3), 1, MAX_LEVEL);
    const level = clamp(Math.max(oldLevel || 1, formula), 1, MAX_LEVEL);
    const oldExp = Math.max(0, Math.round(Number(p.exp) || 0));
    const exp = Math.min(oldExp, Math.max(0, expNeed(level) - 1));
    p.level = level;
    p.exp = exp;
    p.totalExp = totalExpFor(level) + exp;
    p.levelVersion = LEVEL_VERSION;
    p.starterExpGranted = true;
    store.updateProfile(pid, {
      level: level, exp: exp, totalExp: p.totalExp,
      levelVersion: LEVEL_VERSION, starterExpGranted: true
    });
    console.log('[level] migrate pid=' + pid + ' maxFloor=' + (p.maxFloor || 1) + ' -> Lv.' + level + ' exp=' + exp);
  } else {
    p.level = clamp(Math.round(Number(p.level) || 1), 1, MAX_LEVEL);
    p.exp = clamp(Math.round(Number(p.exp) || 0), 0, Math.max(0, expNeed(p.level) - 1));
    p.totalExp = Math.max(0, Math.round(Number(p.totalExp) || 0));
  }
  // 满级后经验不再溢出：保留在最后一级的进度条内
  if (p.level >= MAX_LEVEL) p.exp = Math.min(p.exp, expNeed(MAX_LEVEL) - 1);
  return p;
}

/* 发放经验并结算升级；返回最新等级信息 */
function grant(pid, amount) {
  const p = ensureProfile(pid);
  const gain = Math.max(0, Math.round(Number(amount) || 0));
  let level = clamp(p.level || 1, 1, MAX_LEVEL);
  let exp = Math.max(0, Math.round(p.exp || 0)) + gain;
  let up = 0;
  while (level < MAX_LEVEL && exp >= expNeed(level)) {
    exp -= expNeed(level);
    level++;
    up++;
  }
  if (level >= MAX_LEVEL) exp = Math.min(exp, expNeed(MAX_LEVEL) - 1);
  const totalExp = Math.max(0, Math.round(p.totalExp || 0)) + gain;
  p.level = level;
  p.exp = exp;
  p.totalExp = totalExp;
  store.updateProfile(pid, {
    level: level, exp: exp, totalExp: totalExp,
    levelVersion: p.levelVersion || LEVEL_VERSION
  });
  if (up) console.log('[level] ' + pid + ' -> Lv.' + level + ' exp=' + exp + '/' + expNeed(level));
  return { level: level, exp: exp, need: expNeed(level), gain: gain, up: up, totalExp: totalExp, maxLevel: MAX_LEVEL };
}

module.exports = {
  MAX_LEVEL, LEVEL_VERSION, expNeed, totalExpFor, levelMul, ensureProfile, grant
};
