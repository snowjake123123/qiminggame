/* p55：残血重连的血量合并规则（纯函数，便于单测）
   规则来源：p54 复测第 1 项
   - 服务端只在「倒地且 0/1 血」时才回满，其余保留持久化血量
   - 客户端刷新前看到的残血（78/104/260 等）随 enterFloor 上报；服务端只接受更低的残血，绝不被上报值回血
   - 离线期间不受伤由 hall.monsterTick 的 ws 判空保证，这里不涉及 */

function clamp(n, lo, hi) {
  n = Math.round(Number(n) || 0);
  return Math.max(lo, Math.min(hi, n));
}

/* 合并客户端上报的血量：只在「上报值是有效残血且低于服务端」时采纳，永不回血 */
function mergeReportedHp(prev, reported, hpMax) {
  const max = Math.max(1, Math.round(Number(hpMax) || 1));
  const p = clamp(prev, 0, max);
  const r = Number(reported);
  if (!Number.isFinite(r)) return p;
  const rr = clamp(r, 0, max);
  if (rr > 1 && rr < p) return rr;
  return p;
}

/* 是否需要回满：血量 <= 1（含倒地 0 血与 0/1 卡血） */
function needsRevive(hp) {
  return (Number(hp) || 0) <= 1;
}

/* 一次重连/进层后的最终血量；返回 { hp, revive } */
function reconcileHp(prev, reported, hpMax) {
  const max = Math.max(1, Math.round(Number(hpMax) || 1));
  const hp = mergeReportedHp(prev, reported, max);
  if (!needsRevive(hp)) return { hp: hp, revive: false };
  return { hp: max, revive: true };
}

/* p59：竞技场结算残血（档案 arenaHp）只在「30 分钟内、且低于当前血量」时覆盖。
   规则：胜者满血不写档案；失败者 50% 残血必须跨刷新/重进层保留；只有 0/1 血回满。
   返回 { hp, used }，used=true 表示本次采用了档案残血，调用方应清空档案避免二次污染。 */
const ARENA_HP_TTL = 30 * 60 * 1000;
function arenaCarry(prof, hp, hpMax, now) {
  const max = Math.max(1, Math.round(Number(hpMax) || 1));
  const cur = clamp(hp, 0, max);
  const ah = Number(prof && prof.arenaHp);
  const at = Number(prof && prof.arenaHpAt) || 0;
  const t = Number(now) || Date.now();
  if (!Number.isFinite(ah) || ah <= 1) return { hp: cur, used: false };
  if (t - at >= ARENA_HP_TTL) return { hp: cur, used: false };
  /* 档案值只降不升：当前血量已经更低时保留当前值 */
  if (ah >= cur) return { hp: cur, used: false };
  return { hp: Math.max(2, Math.min(max, Math.round(ah))), used: true };
}
/* p61.1：模式切换时的 HP 归一。竞技场残血档 30 分钟内有效时不得抬满，
   否则「回大厅 → 切模式 → 刷新」会把 260/520 洗成 520。 */
function modeSwitchHp(prof, hp, hpMax, now) {
  const max = Math.max(1, Math.round(Number(hpMax) || 1));
  const cur = clamp(hp, 0, max);
  const ah = Number(prof && prof.arenaHp);
  const at = Number(prof && prof.arenaHpAt) || 0;
  const t = Number(now) || Date.now();
  if (Number.isFinite(ah) && ah > 1 && t - at < ARENA_HP_TTL) return cur;
  return max;
}

module.exports = { mergeReportedHp, needsRevive, reconcileHp, arenaCarry, modeSwitchHp, ARENA_HP_TTL, clamp };
