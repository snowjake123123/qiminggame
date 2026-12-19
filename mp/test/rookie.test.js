/* p75：凡铁段陪练单测（node mp/test/rookie.test.js）
   覆盖：凡铁无同段对手即时生成 2–3 个陪练 / 等级±1 / 战力 0.85–1.1 /
        名字不含 AI / 陪练标记与可直接挑战 / 其他段位不生效 /
        陪练结算不发奖励、不写档案、不进排行榜 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-rookie-'));
process.env.QM_DATA_DIR = tmp;

const store = require('../store');
store.load();
/* 清空常驻 AI 池，确保凡铁段确实“无同段对手” */
fs.writeFileSync(path.join(tmp, 'ai-profiles.json'), JSON.stringify({ version: 1, profiles: {} }));
const Arena = require('../arena');
const arenaMatch = require('../arena-match');
/* 模拟线上“凡铁段没有 AI 对手”的池子 */
const aiProfiles = require('../aiprofiles');
aiProfiles.all = function () { return {}; };

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }

const credits = [];
const me = {
  pid: 'p75_me', name: '新兵', hero: 'sheng', level: 2, maxFloor: 2,
  ws: {}, mode: 'turn', bot: false, floor: { mode: 'arena' },
  hp: 2400, hpMax: 2400,
  stats: { hpMax: 2400, atkMin: 30, atkMax: 46, defMin: 18, defMax: 24, spd: 9, crit: 0.08, luk: 5 },
  send: function () {}
};
const hall = {
  players: new Map([['p75_me', me]]),
  teams: new Map(),
  social: { sessions: function () { return [{ pid: 'p75_me', conn: { send: function () {} }, mode: 'turn' }]; } },
  wallet: { credit: function (pid, amount, type, ref) { credits.push({ pid: pid, amount: amount, type: type, ref: ref }); return { ok: true, state: {} }; } },
  makePlayer: function () { return me; },
  grantExp: function () { return { gain: 0 }; },
  mail: { system: function () {} },
  cycleNow: function () { return 1; },
  notify: function () {}
};
const arena = new Arena(hall);

/* 1. 凡铁无同段对手 → 即时陪练 */
let list = arena.list({ pid: 'p75_me' });
const rookies = list.rows.filter(function (r) { return r.rookie; });
eq(rookies.length, 3, '生成 3 位陪练');
eq(list.rows[0].self, true, '自己仍置顶');
eq(list.match.rookie, true, '匹配信息标记陪练');
eq(list.match.empty, false, '不再是空列表');
ok(String(list.match.hint).indexOf('陪练') >= 0, '提示文案含陪练');
const mePower = list.match.myPower;
for (const r of rookies) {
  ok(Math.abs(r.level - me.level) <= 1, '陪练等级 = 挑战者 ±1（' + r.level + '）');
  const ratio = r.power / mePower;
  ok(ratio >= 0.85 && ratio <= 1.1, '陪练战力 0.85–1.1 倍（' + ratio.toFixed(3) + '）');
  ok(!/AI/i.test(r.name), '陪练名字不含 AI（' + r.name + '）');
  eq(r.tier, '凡铁', '陪练标记凡铁段');
  eq(r.inBracket, true, '陪练在同段列表内');
  ok(arena.rookies.has(r.pid), '陪练已注册到内存可挑战');
  const allow = arenaMatch.allowChallenge(
    { level: me.level, power: mePower },
    { level: r.level, power: r.power }
  );
  eq(allow.ok, true, '陪练可直接挑战（' + r.pid + '）');
}

/* 2. 同一挑战者 10 分钟内复用同一批陪练 */
const list2 = arena.list({ pid: 'p75_me' });
const pids1 = rookies.map(function (r) { return r.pid; }).join(',');
const pids2 = list2.rows.filter(function (r) { return r.rookie; }).map(function (r) { return r.pid; }).join(',');
eq(pids2, pids1, '重复打开面板陪练 pid 稳定');

/* 3. 非最低段位不生成陪练 */
me.level = 6;
me.stats = Object.assign({}, me.stats, { hpMax: 3200, atkMin: 60, atkMax: 80 });
list = arena.list({ pid: 'p75_me' });
eq(list.rows.filter(function (r) { return r.rookie; }).length, 0, '青铜段不生成陪练');
eq(list.match.empty, true, '青铜无人时仍是空列表');
eq(list.match.rookie || false, false, '青铜不标记陪练');
me.level = 2;
me.stats = { hpMax: 2400, atkMin: 30, atkMax: 46, defMin: 18, defMax: 24, spd: 9, crit: 0.08, luk: 5 };

/* 4. 陪练结算：真人奖励正常，陪练不写档案、不发奖、不进排行榜 */
const rk = list2.rows.filter(function (r) { return r.rookie; })[0];
const battle = {
  id: 'ar_p75_test', ended: false, log: [], kof: null,
  members: [
    { pid: 'p75_me', name: '新兵', hero: 'sheng', level: 2, hp: 100, hpMax: 2400, power: mePower, bot: false },
    { pid: rk.pid, name: rk.name, hero: 'sheng', level: rk.level, hp: 900, hpMax: 1000, power: rk.power, bot: true, rookie: true }
  ]
};
arena.byPid.set('p75_me', battle);
arena.byPid.set(rk.pid, battle);
arena.battles.set(battle.id, battle);
arena.finish(battle, 'p75_me', 'kill', '击倒对手');
eq(credits.length, 1, '只有真人获得竞技奖励');
eq(credits[0].pid, 'p75_me', '奖励发给挑战者');
ok(credits[0].amount.gold > 0 && credits[0].amount.diamond > 0, '奖励含金币与钻石');
const profs = store.allProfiles();
ok(profs['p75_me'], '真人档案写入');
eq(profs[rk.pid], undefined, '陪练不写账号档案（不进排行榜）');
eq(store.profile('p75_me').arenaWins, 1, '真人胜场正常累计');
eq(arena.inBattle('p75_me'), false, '战斗已清理');

/* 5. 属性缩放纯函数 */
const scaled = arenaMatch.scaleStats(me.stats, 0.85);
eq(scaled.hpMax, Math.round(2400 * 0.85), 'hpMax 按比例缩放');
eq(scaled.atkMin, Math.round(30 * 0.85), '攻击按比例缩放');
const specs = arenaMatch.rookieSpecs(3);
ok(specs.length === 3 && specs.every(function (s) { return s.level >= 1 && s.level <= 5; }), '凡铁陪练等级夹在 1–5');
eq(arenaMatch.isLowest(5), true, 'Lv5 属于凡铁');
eq(arenaMatch.isLowest(6), false, 'Lv6 不属于凡铁');

console.log('rookie 单测通过：' + n + ' 项');
