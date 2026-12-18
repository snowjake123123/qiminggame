/* p41：联机回合制集中配置与灰度开关
   p45：删除倒地 8 秒自动复起，改为队友救援（技能/还魂丹）+ 单人护心 */
function flag(name, def) {
  const v = process.env[name];
  if (v == null || v === '') return def;
  return v === '1' || v === 'true' || v === 'on';
}
function num(name, def) {
  const v = parseFloat(process.env[name]);
  return Number.isFinite(v) ? v : def;
}

module.exports = {
  TURN_MS: num('QM_TURN_MS', 15000),
  ACT_DELAY: 620,
  /* p45：REVIVE_MS 已废弃；倒地只能被救起 */
  MAX_ROUNDS_PVE: 30,
  MAX_ROUNDS_PVP: 20,
  POTION_LIMIT_PVE: 3,
  POTION_LIMIT_PVP: 1,
  START_RANGE: 3,
  /* 倒地与救援 */
  SOLO_LAST_STAND_HP: num('QM_SOLO_LAST_STAND_HP', 0.20),
  SOLO_LAST_STAND_TIMES: 1,
  REVIVE_HP_SKILL: 0.25,
  REVIVE_HP_ITEM: 0.35,
  REVIVE_ITEM_PVE: 1,
  REVIVE_ITEM_PVP: 1,
  HEAL_SKILL_RANGE: 2,
  REVIVE_ITEM_RANGE: 4,
  HEAL_SKILL_CD: 3,
  RESCUE_IMMUNITY_MS: 1000,
  RESCUE_CAST_MS: 400,
  /* 保护 / 逃跑 / 自动战斗 */
  PROTECT_RANGE: 2,
  PROTECT_TRANSFER: 0.5,
  PROTECT_REDUCE: 0.3,
  FLEE_COOLDOWN_MS: 10000,
  AUTO_BATTLE_ROUNDS: 5,
  AFK_AUTO_COUNT: 3,
  /* 队伍管理 */
  KICK_REINVITE_CD: 30000,
  KICK_IN_BATTLE: flag('QM_KICK_IN_BATTLE', false),
  CLAIM_TTL_MS: 600000,
  RESTORE_MS: 300,
  WAIT_MAX_MS: 180000,
  WAIT_QUEUE_MAX: 8,
  PROMOTE_VALIDATE_MS: 500,
  OFFLINE_GRACE_MS: 25000,
  ALL_OFFLINE_END_MS: 30000,
  BATTLE_STALL_MS: 60000,
  ARENA_RECONNECT_MS: 30000,
  SOFT_LOCK_MS: 12000,
  END_REPLAY_MS: 600000,
  LOCK_V2: flag('QM_TB_LOCK_V2', true),
  BOT_TURN_FIGHT: flag('QM_BOT_TURN_FIGHT', false),
  CLAIM_CLICK_HARD: flag('QM_CLAIM_CLICK', false)
};
