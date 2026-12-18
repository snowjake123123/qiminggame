/* p41：联机回合制集中配置与灰度开关 */
function flag(name, def) {
  const v = process.env[name];
  if (v == null || v === '') return def;
  return v === '1' || v === 'true' || v === 'on';
}

module.exports = {
  TURN_MS: 15000,
  ACT_DELAY: 620,
  REVIVE_MS: 8000,
  MAX_ROUNDS_PVE: 30,
  MAX_ROUNDS_PVP: 20,
  POTION_LIMIT_PVE: 3,
  POTION_LIMIT_PVP: 1,
  START_RANGE: 3,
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
  END_REPLAY_MS: 60000,
  LOCK_V2: flag('QM_TB_LOCK_V2', true),
  BOT_TURN_FIGHT: flag('QM_BOT_TURN_FIGHT', false),
  CLAIM_CLICK_HARD: flag('QM_CLAIM_CLICK', false)
};
