/* p55：七日签到的断签与 7 天循环单测（node mp/test/signin.test.js） */
const assert = require('assert');
const { Signin, REWARDS } = require('../signin');

const s = new Signin(null);
const day = k => k; // 测试直接传日期键，避免依赖真实时间
let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + a + ' != ' + b); }

eq(s.nextDay({ last: day('20261219'), streak: 3 }, '20261219'), 0, '今天已领');
eq(s.nextDay({ last: day('20261218'), streak: 3 }, '20261219'), 4, '连续第 4 天');
eq(s.nextDay({ last: day('20261218'), streak: 7 }, '20261219'), 1, '第 7 天领完次日开新轮');
eq(s.nextDay({ last: day('20261217'), streak: 3 }, '20261219'), 1, '断签从第 1 天重来');
eq(s.nextDay({ last: '', streak: 0 }, '20261219'), 1, '新账号第 1 天');
eq(s.nextDay({ last: day('20261218'), streak: 0 }, '20261219'), 1, 'streak=0 视为第 1 天');
eq(s.nextDay({ last: day('20261201'), streak: 6 }, '20261219'), 1, '长时间断签重来');
eq(s.nextDay({ last: day('20261218'), streak: 99 }, '20261219'), 1, '越界 streak 归 1');
eq(REWARDS.length, 7, '奖励表 7 天');

/* 模拟完整一轮：连续 7 天，第 8 天回到第 1 天 */
let st = { last: '', streak: 0 };
let dates = ['20261210', '20261211', '20261212', '20261213', '20261214', '20261215', '20261216'];
for (let i = 0; i < dates.length; i++) {
  const d = s.nextDay(st, dates[i]);
  eq(d, i + 1, '第 ' + (i + 1) + ' 天');
  st = { last: dates[i], streak: d };
}
eq(s.nextDay(st, '20261217'), 1, '第 8 天开启新轮');

console.log('signin 单测通过：' + n + ' 项');
