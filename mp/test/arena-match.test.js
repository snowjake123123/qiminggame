/* p72b：竞技场分段匹配单测（node mp/test/arena-match.test.js）
   覆盖：段位划分 / 战力窗口 / 越段过滤 / 同段无人降一档 / AI 分层 / 挑战校验 */
const assert = require('assert');
const m = require('../arena-match');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + a + ' != ' + b); }
function ok(v, label) { n++; assert.ok(v, label); }

/* 1. 段位 */
eq(m.bracketOf(1).name, '凡铁', 'Lv1 凡铁');
eq(m.bracketOf(5).name, '凡铁', 'Lv5 凡铁');
eq(m.bracketOf(6).name, '青铜', 'Lv6 青铜');
eq(m.bracketOf(20).name, '白银', 'Lv20 白银');
eq(m.bracketOf(30).name, '黄金', 'Lv30 黄金');
eq(m.bracketOf(100).name, '王者', 'Lv100 王者');

/* 2. 战力窗口 */
eq(m.powerWindow(627), 800, '低战力至少 ±800');
eq(m.powerWindow(10000), 4000, '高战力按 40%');
const w = m.windowOf(627);
eq(w.min, 1, '窗口下限 1');
eq(w.max, 1427, '窗口上限 1427');
ok(m.powerOk(627, 900), '900 在窗口内');
ok(!m.powerOk(627, 3148), '3148 超出窗口');
ok(!m.powerOk(627, 66000), '6.6 万超出窗口');

/* 3. 关系判定 */
eq(m.relation({ level: 1, power: 627 }, 3, 900), 'same', 'Lv3/900 同段');
eq(m.relation({ level: 1, power: 627 }, 3, 3148), 'out', 'Lv3/3148 战力超窗');
eq(m.relation({ level: 1, power: 627 }, 12, 627), 'out', 'Lv12 高段不匹配');
eq(m.relation({ level: 12, power: 3000 }, 8, 3000), 'lower', 'Lv8 为 Lv12 的低一档');
eq(m.relation({ level: 12, power: 3000 }, 8, 66000), 'out', '低段但战力超窗仍拒绝');
eq(m.relation({ level: 12, power: 3000 }, 20, 3000), 'same', 'Lv20 同段');

/* 4. 面板过滤：同段优先，高战力 AI 不出现 */
const me1 = { level: 1, power: 627 };
const rows1 = [
  { pid: 'me', self: true, level: 1, power: 627 },
  { pid: 'ok', level: 3, power: 900 },
  { pid: 'strong', level: 12, power: 3148 },
  { pid: 'whale', level: 50, power: 66000 }
];
const f1 = m.filterRows(rows1, me1);
eq(f1.rows.length, 2, '只保留自己 + 同段对手');
eq(f1.rows[0].pid, 'me', '自己保留');
eq(f1.rows[1].pid, 'ok', '同段对手保留');
eq(f1.match.tier, '凡铁', '面板段位 凡铁');
eq(f1.match.myTier, '凡铁', '我的段位 凡铁');
eq(f1.match.fallback, false, '同段有人不降档');
eq(f1.match.powerMin, 1, '下发战力下限');
eq(f1.match.powerMax, 1427, '下发战力上限');
ok(f1.rows.every(function (r) { return r.self || r.power <= 1427; }), '列表无越窗战力');

/* 5. 同段无人：只降一档并提示 */
const me2 = { level: 12, power: 3000 };
const rows2 = [
  { pid: 'me', self: true, level: 12, power: 3000 },
  { pid: 'low', level: 8, power: 3000 },
  { pid: 'mid', level: 30, power: 3000 },
  { pid: 'tooLow', level: 3, power: 900 },
  { pid: 'far', level: 8, power: 20000 }
];
const f2 = m.filterRows(rows2, me2);
eq(f2.rows.length, 2, '仅自己 + 低一档');
eq(f2.rows[1].pid, 'low', '低一档对手保留');
eq(f2.match.fallback, true, '标记降档');
eq(f2.match.tier, '青铜', '降档段位 青铜');
ok(f2.match.hint.indexOf('降一档') >= 0, '提示包含降一档');

/* 6. 完全没有对手 */
const f3 = m.filterRows([{ pid: 'me', self: true, level: 12, power: 3000 }], me2);
eq(f3.rows.length, 1, '只有自己');
eq(f3.match.fallback, false, '无对手不标记降档');
eq(f3.match.empty, true, '无对手标记 empty');
ok(f3.match.hint.indexOf('暂无') >= 0, '空池提示');

/* 7. AI 分层池 */
const ai = [
  { id: 'a1', level: 2, power: 700 },
  { id: 'a2', level: 4, power: 950 },
  { id: 'a3', level: 6, power: 1100 },
  { id: 'b1', level: 8, power: 3000 },
  { id: 'a4', level: 30, power: 3148 },
  { id: 'a5', level: 50, power: 66000 }
];
const s1 = m.selectAi(ai, me1, 8);
eq(s1.list.length, 2, 'Lv1 仅取凡铁 AI');
ok(s1.list.every(function (x) { return x.level <= 5; }), 'AI 池不含高段');
eq(s1.fallback, false, 'AI 同段不降档');
const s2 = m.selectAi(ai, { level: 12, power: 3000 }, 8);
eq(s2.list.length, 1, 'Lv12 同段无 AI，降一档取青铜');
eq(s2.list[0].id, 'b1', '取到青铜 AI');
eq(s2.fallback, true, 'AI 降档标记');
const s3 = m.selectAi([{ id: 'x', level: 30, power: 3148 }], me1, 8);
eq(s3.list.length, 0, '高段 AI 不给 Lv1');

/* 8. 挑战校验 */
eq(m.allowChallenge(me1, { level: 3, power: 900 }).ok, true, '同段可挑战');
const low = m.allowChallenge(me2, { level: 8, power: 3000 });
eq(low.ok, true, '低一档可挑战');
eq(low.fallback, true, '低一档标记');
eq(low.tier, '青铜', '低一档段位');
const bad = m.allowChallenge(me1, { level: 12, power: 3148 });
eq(bad.ok, false, '高段拒绝挑战');
ok(bad.msg.indexOf('段位') >= 0, '拒绝原因说明段位');
eq(m.allowChallenge(me1, { level: 3, power: 66000 }).ok, false, '同段但战力超窗拒绝');

/* 9. p85：竞技场常驻 AI 覆盖各段位 + 战力按段位校准 */
const plan = m.aiPlan(12);
eq(plan.length, 12, 'AI 名单 12 人');
const planBrackets = new Set(plan.map(function (x) { return x.bracket; }));
for (const b of m.BRACKETS) ok(planBrackets.has(b.id), 'AI 覆盖段位 ' + b.name);
ok(m.aiPower(15) < 1500, '白银 AI 战力不再是 3148');
ok(m.aiPower(15) > 300, '白银 AI 战力仍具备基础强度');
/* 各段位 AI 与同等级真人裸装战力同量级（战力窗口内） */
for (const b of m.BRACKETS) {
  const p = m.aiPower(m.aiLevelForBracket(m.bracketIndex(b.minLevel)));
  const me = { level: b.minLevel, power: p };
  ok(m.windowOf(me.power).min <= p && p <= m.windowOf(me.power).max, b.name + ' AI 战力在玩家窗口内');
}

/* 10. p85：同段 AI 不受战力窗口限制（保底任意段位有 AI 可打） */
const strongAi = [{ id: 's1', level: 12, power: 3148 }, { id: 's2', level: 15, power: 4200 }];
const selRelax = m.selectAi(strongAi, { level: 12, power: 639 }, 8);
eq(selRelax.list.length, 2, 'Lv12 低战力仍能拿到同段 AI');
eq(selRelax.aiRelaxed, true, '标记 AI 放宽');
const fRelax = m.filterRows([
  { pid: 'me', self: true, level: 12, power: 639 },
  { pid: 'ai1', level: 12, power: 3148, ai: true }
], { level: 12, power: 639 });
eq(fRelax.rows.length, 2, '面板保留同段 AI');
eq(fRelax.rows[1].aiRelaxed, true, '面板 AI 行标记放宽');
eq(fRelax.match.aiRelaxed, true, '面板表头标记放宽');
ok(fRelax.match.hint.indexOf('AI') >= 0, '放宽提示说明 AI');
/* 真人对手仍严格按窗口过滤 */
const fHuman = m.filterRows([
  { pid: 'me', self: true, level: 12, power: 639 },
  { pid: 'human', level: 12, power: 3148 }
], { level: 12, power: 639 });
eq(fHuman.rows.length, 1, '真人对手仍受战力窗口限制');
/* 服务端校验：同段 AI 可挑战，越段 AI 仍拒绝 */
const chAi = m.allowChallenge({ level: 12, power: 639 }, { level: 15, power: 3148 }, true);
eq(chAi.ok, true, '同段 AI 可挑战（放宽战力）');
eq(chAi.aiRelaxed, true, '挑战结果标记放宽');
eq(m.allowChallenge({ level: 12, power: 639 }, { level: 12, power: 3148 }).ok, false, '真人仍受战力窗口限制');
eq(m.allowChallenge({ level: 1, power: 583 }, { level: 80, power: 900 }, true).ok, false, '越段 AI 仍拒绝');
eq(m.allowChallenge({ level: 12, power: 639 }, { level: 35, power: 756 }, true, true).ok, true, 'AI 团队战允许跨段');

console.log('arena-match 单测通过：' + n + ' 项');
