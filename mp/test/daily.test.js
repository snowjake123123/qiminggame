/* p71：每日任务与活跃度单测（node mp/test/daily.test.js）
   覆盖：进度累计 / 任务领取幂等 / 活跃度档位 / 重复领取 ALREADY /
        跨天重置 / 领取限频 / 埋点忽略 AI / 配置化目标 / 重启持久化 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-daily-'));
process.env.QM_DATA_DIR = tmp;

const store = require('../store');
store.load();
const { Daily } = require('../daily');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + a + ' != ' + b); }
function ok(v, label) { n++; assert.ok(v, label); }

let NOW = new Date(2026, 11, 19, 10, 0, 0).getTime();
function now() { return NOW; }
function advance(ms) { NOW += ms; }

const credits = [];
const wallet = {
  credit(pid, amount, type, ref) {
    credits.push({ pid: pid, gold: amount.gold || 0, diamond: amount.diamond || 0, type: type, ref: ref });
    return { ok: true, state: { gold: 0, diamond: 0 } };
  }
};

const daily = new Daily({ wallet: wallet, dataDir: tmp, now: now });
const PID = 'p_daily_1';

/* 1. 初始状态 */
let st = daily.state(PID);
eq(st.tasks.length, 4, '默认 4 个任务');
eq(st.activity.points, 0, '初始活跃度 0');
eq(st.claimable, 0, '初始无可领');
eq(st.tasks[0].progress, 0, '击杀进度 0');
ok(st.resetAt > NOW, 'resetAt 在未来');
eq(new Date(st.resetAt).getHours(), 0, 'resetAt 为服务器时区 0 点');
const firstReset = st.resetAt;

/* 2. 未完成不能领 */
let r = daily.claimTask(PID, 'kill');
eq(r.ok, false, '未完成不能领');
eq(r.code, 'NOT_DONE', '未完成返回 NOT_DONE');
eq(credits.length, 0, '未完成不发奖');
advance(500);

/* 3. 击杀埋点累计到目标 */
for (let i = 0; i < 20; i++) daily.onKill(PID);
st = daily.state(PID);
eq(st.tasks[0].progress, 20, '击杀进度 20');
eq(st.tasks[0].done, true, '击杀任务完成');
eq(st.activity.points, 20, '活跃度 20');
eq(st.claimable, 2, '任务 + 档位各 1 个可领');
/* 超出目标不继续累加 */
daily.onKill(PID);
eq(daily.state(PID).tasks[0].progress, 20, '进度封顶在目标值');

/* 4. 领取任务奖励 + 幂等 */
r = daily.claimTask(PID, 'kill');
eq(r.ok, true, '完成任务可领');
eq(r.gold, 300, '击杀奖励 300 金币');
eq(credits.length, 1, '钱包入账一次');
eq(credits[0].type, 'daily', '流水类型 daily');
eq(credits[0].ref, 'daily-task:' + daily.today() + ':kill', '幂等 ref 含日期与任务');
r = daily.claimTask(PID, 'kill');
eq(r.ok, false, '重复领取失败');
eq(r.code, 'ALREADY', '重复领取返回 ALREADY');
eq(credits.length, 1, '重复领取不再入账');
advance(500);

/* 5. 活跃度档位领取 */
r = daily.claimTier(PID, 2);
eq(r.code, 'LOCKED', '未达档位不能领');
r = daily.claimTier(PID, 1);
eq(r.ok, true, '活跃度 20 可领第 1 档');
eq(r.gold, 200, '第 1 档 200 金币');
r = daily.claimTier(PID, 1);
eq(r.code, 'ALREADY', '档位重复领取 ALREADY');
eq(credits.length, 2, '档位只入账一次');

/* 6. 领取限频：两个已完成奖励在 300ms 内连续领取 */
daily.onArena(PID);
daily.onTeam(PID);
advance(1000);
eq(daily.claimTask(PID, 'arena').ok, true, '竞技任务领取成功');
advance(10);
eq(daily.claimTask(PID, 'team').code, 'RATE', '300ms 内连续领取被限频');
advance(400);
eq(daily.claimTask(PID, 'team').ok, true, '限频窗口后可继续领取');

/* 7. 其余埋点：通关 / 竞技 / 组队 */
for (let i = 0; i < 3; i++) daily.onFloorClear(PID);
daily.onArena(PID);
daily.onTeam(PID);
st = daily.state(PID);
eq(st.tasks[1].progress, 3, '通关 3 层');
eq(st.tasks[2].progress, 1, '竞技 1 场');
eq(st.tasks[3].progress, 1, '组队 1 次');
eq(st.activity.points, 65, '全任务活跃度 65');
eq(st.activity.max, 65, '活跃度上限 65');

/* 8. AI 不计入 */
const before = daily.state(PID).tasks[0].progress;
daily.onKill('ai_bot_1');
daily.onKill('ai:arena:2');
eq(daily.state(PID).tasks[0].progress, before, 'AI 击杀不计入');

/* 9. 重启持久化（同一天） */
const daily2 = new Daily({ wallet: wallet, dataDir: tmp, now: now });
eq(daily2.state(PID).tasks[0].progress, 20, '重启后进度保留');
eq(daily2.state(PID).tasks[0].claimed, true, '重启后领取记录保留');
eq(daily2.state(PID).activity.points, 65, '重启后活跃度保留');
advance(500);
eq(daily2.claimTask(PID, 'kill').code, 'ALREADY', '重启后仍幂等');

/* 10. 跨天重置：进度 / 领取 / 活跃度全部清零，可再次领取 */
NOW = new Date(2026, 11, 20, 0, 0, 5).getTime();
st = daily.state(PID);
eq(st.day, '20261220', '切换到新的一天');
eq(st.tasks[0].progress, 0, '跨天进度重置');
eq(st.tasks[0].claimed, false, '跨天领取记录重置');
eq(st.activity.points, 0, '跨天活跃度重置');
ok(st.resetAt > NOW && st.resetAt !== firstReset, 'resetAt 顺延到次日 0 点');
for (let i = 0; i < 20; i++) daily.onKill(PID);
advance(500);
r = daily.claimTask(PID, 'kill');
eq(r.ok, true, '新一天可再次领取同一任务');
eq(credits.filter(function (c) { return c.ref.indexOf('20261220') >= 0; }).length, 1, '新一天按新 ref 入账');

/* 11. 配置化目标 */
const custom = new Daily({
  wallet: wallet, dataDir: tmp, now: now,
  config: {
    tasks: [{ id: 'kill', name: '试炼', desc: '击杀 2 只', goal: 2, points: 5, reward: { gold: 10 } }],
    tiers: [{ id: 7, need: 5, reward: { diamond: 1 } }]
  }
});
custom.onKill('p_custom');
eq(custom.state('p_custom').tasks[0].done, false, '自定义目标 2 只未完成');
custom.onKill('p_custom');
eq(custom.state('p_custom').tasks[0].done, true, '自定义目标完成后可领');
advance(500);
r = custom.claimTask('p_custom', 'kill');
eq(r.gold, 10, '自定义奖励生效');
advance(500);
r = custom.claimTier('p_custom', 7);
eq(r.diamond, 1, '自定义档位奖励生效');

/* 12. 非法参数 */
eq(daily.claimTask(PID, 'nope').code, 'BAD_TASK', '未知任务');
advance(500);
eq(daily.claimTier(PID, 999).code, 'BAD_TIER', '未知档位');

/* 13. 真实钱包结算：daily 流水进入钱包账本 */
const { Wallet } = require('../wallet');
const realWallet = new Wallet();
const dailyReal = new Daily({ wallet: realWallet, dataDir: tmp, now: now });
for (let i = 0; i < 20; i++) dailyReal.onKill('p_wallet');
advance(500);
r = dailyReal.claimTask('p_wallet', 'kill');
eq(r.ok, true, '真实钱包领取成功');
eq(realWallet.state('p_wallet').gold, 300, '真实钱包金币到账 300');
const tx = store.walletTxOf('p_wallet', 5)[0];
eq(tx.type, 'daily', '钱包流水类型 daily');
ok(tx.refId.indexOf('daily-task:') === 0, '钱包流水 refId 可追溯');
r = dailyReal.claimTask('p_wallet', 'kill');
eq(r.code, 'ALREADY', '真实钱包重复领取仍返回 ALREADY');
eq(realWallet.state('p_wallet').gold, 300, '重复领取不重复发钱');

console.log('daily 单测通过：' + n + ' 项');
