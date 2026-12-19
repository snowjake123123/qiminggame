/* p55：残血重连规则单测（node mp/test/hp-state.test.js）
   覆盖 p54 复测第 1 项：78/104/260 等残血重连后必须保留，只有 0/1 血回满 */
const assert = require('assert');
const { mergeReportedHp, needsRevive, reconcileHp, arenaCarry, modeSwitchHp, ARENA_HP_TTL } = require('../hpstate');

let n = 0;
function eq(actual, expected, label) {
  n++;
  assert.strictEqual(actual, expected, label + ' -> ' + actual + ' != ' + expected);
}

/* 1. 客户端刷新前残血低于服务端：采纳客户端，避免补满 */
eq(mergeReportedHp(520, 78, 520), 78, '520/报78 采纳残血');
eq(mergeReportedHp(520, 104, 520), 104, '520/报104 采纳残血');
eq(mergeReportedHp(520, 260, 520), 260, '520/报260 采纳残血');

/* 2. 服务端更低：不被客户端抬高 */
eq(mergeReportedHp(78, 520, 520), 78, '78/报520 不回血');
eq(mergeReportedHp(104, 260, 520), 104, '104/报260 不回血');
eq(mergeReportedHp(260, 999, 520), 260, '上报越界不回血');

/* 3. 没有上报：保持服务端血量 */
eq(mergeReportedHp(78, undefined, 520), 78, '未上报保持');
eq(mergeReportedHp(78, NaN, 520), 78, 'NaN 保持');
eq(mergeReportedHp(78, '', 520), 78, '空串保持');

/* 4. 0/1 卡血：重连回满 */
eq(reconcileHp(1, 1, 520).hp, 520, '1 血回满');
eq(reconcileHp(1, 1, 520).revive, true, '1 血标记复活');
eq(reconcileHp(0, 0, 520).hp, 520, '0 血回满');
eq(reconcileHp(0, 0, 520).revive, true, '0 血标记复活');

/* 5. down 标记但仍有血量：只清倒地，不回满 */
const r = reconcileHp(78, 78, 520);
eq(r.hp, 78, 'down+78 保留');
eq(r.revive, false, 'down+78 不复活');
assert.strictEqual(needsRevive(78), false, '78 不需要复活');
assert.strictEqual(needsRevive(1), true, '1 需要复活');

/* 6. 血量上限变化时按新上限夹取，但绝不因上报回血 */
eq(mergeReportedHp(260, 78, 400), 78, '上限变化仍取残血');
eq(mergeReportedHp(520, 78, 400), 78, '上限降低取残血');

/* 7. 异常输入：服务端空值按 0 处理（随后由 reconcile 判定回满） */
eq(mergeReportedHp(NaN, 78, 520), 0, '服务端空值按 0');
eq(reconcileHp(NaN, 78, 520).hp, 520, '服务端空值走复活');
eq(mergeReportedHp(-5, 78, 520), 0, '负值按 0 处理');
eq(mergeReportedHp(520, -5, 520), 520, '负上报忽略');

/* 8. p59：竞技场结算残血（arenaHp）落档案后，刷新重进层必须按残血恢复 */
const now = 1700000000000;
eq(arenaCarry({ arenaHp: 260, arenaHpAt: now - 1000 }, 520, 520, now).hp, 260, '竞技场 260/520 重进恢复 260');
eq(arenaCarry({ arenaHp: 260, arenaHpAt: now - 1000 }, 520, 520, now).used, true, '竞技场残血标记已采用');
eq(arenaCarry({ arenaHp: 260, arenaHpAt: now - 1000 }, 78, 520, now).hp, 78, '已有更低血量不回抬');
eq(arenaCarry({ arenaHp: 1, arenaHpAt: now - 1000 }, 520, 520, now).hp, 520, '0/1 血不写档案，按满血处理');
eq(arenaCarry({ arenaHp: 260, arenaHpAt: now - ARENA_HP_TTL - 1 }, 520, 520, now).hp, 520, '超过 30 分钟不再采用');
eq(arenaCarry({}, 520, 520, now).hp, 520, '无档案不改变血量');
eq(arenaCarry({ arenaHp: 999, arenaHpAt: now }, 520, 520, now).hp, 520, '越界档案不回抬');

/* 9. p61.1：切模式 / F5 不得把竞技场残血洗满 */
eq(modeSwitchHp({ arenaHp: 260, arenaHpAt: now - 1000 }, 260, 520, now), 260, '切模式保留 260/520');
eq(modeSwitchHp({ arenaHp: 260, arenaHpAt: now - 1000 }, 78, 520, now), 78, '切模式不覆盖更低残血');
eq(modeSwitchHp({ arenaHp: 260, arenaHpAt: now - ARENA_HP_TTL - 1 }, 260, 520, now), 520, '残血档过期后切模式归一');
eq(modeSwitchHp({}, 260, 520, now), 520, '无竞技场残血切模式归一');

console.log('hp-state 单测通过：' + n + ' 项');
