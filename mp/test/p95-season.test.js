/* p95：竞技场段位与赛季单测（node mp/test/p95-season.test.js）
   覆盖：八段位边界 / 加减分区间 / 连胜修正 / 每日上限 / AI 练习赛 / 段位保护 /
        赛季切换与软重置 / 奖励邮件幂等 / 重启持久化 / 全服·好友·队伍排名 /
        1v1 与同屏团队战结算回包 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p95-season-'));
process.env.QM_DATA_DIR = DATA;
delete process.env.QM_SEASON_CONFIG;
const store = require('../store');
store.load();
const { Hall } = require('../hall');
const { Season, TIERS, calcDelta, tierOf } = require('../season');
const { Mail } = require('../mail');
const { Wallet } = require('../wallet');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }
function between(v, a, b, label) { n++; assert.ok(v >= a && v <= b, label + ' -> ' + v + ' 不在 ' + a + '~' + b); }

const ANCHOR = Date.parse('2026-01-01T00:00:00+08:00');
let NOW = Date.parse('2026-01-05T00:00:00+08:00');

const wallet = new Wallet();
const sent = [];
const hall = {
  wallet: wallet, mail: null, players: new Map(), teams: new Map(),
  notify: function () {}
};
const mail = new Mail(hall);
hall.mail = mail;
hall.mail.attachNotifier(function (pid, payload) { sent.push({ pid: pid, msg: payload }); });
wallet.attachNotifier(function (pid, payload) { sent.push({ pid: pid, msg: payload }); });

function mkSeason(dataDir) {
  return new Season({
    hall: hall,
    dataDir: dataDir || DATA,
    now: function () { return NOW; },
    config: { anchor: ANCHOR, durationDays: 30 }
  });
}
const season = mkSeason();
function rec(pid, rating, extra) {
  const r = season.recOf(pid);
  r.rating = rating;
  r.peak = Math.max(r.peak || 0, rating);
  r.tier = tierOf(rating, TIERS).id;
  if (extra) Object.assign(r, extra);
  season.save();
  return r;
}
function mailCount(pid) { return store.mailList(pid).length; }

/* ---------- 1. 八段位分数区间 ---------- */
{
  eq(TIERS.length, 8, '八段位数量');
  eq(TIERS.map(function (t) { return t.name; }).join('/'), '凡铁/青铜/白银/黄金/铂金/钻石/大师/王者', '段位名称与顺序');
  for (let i = 1; i < TIERS.length; i++) ok(TIERS[i].min > TIERS[i - 1].min, TIERS[i].name + ' 区间高于前一段');
  eq(tierOf(0).id, 'iron', '0 分为凡铁');
  eq(tierOf(899).id, 'iron', '899 分仍凡铁');
  eq(tierOf(900).id, 'bronze', '900 分青铜（下边界含）');
  eq(tierOf(1300).id, 'silver', '1300 分白银');
  eq(tierOf(3300).id, 'master', '3300 分大师');
  eq(tierOf(4000).id, 'king', '4000 分王者');
  eq(tierOf(99999).id, 'king', '超高分仍王者');
}

/* ---------- 2. 赛季信息 ---------- */
{
  const info = season.info('probe');
  eq(info.season.id, 'S1', '锚点后第一个赛季');
  eq(info.season.durationDays, 30, '默认赛季 30 天');
  eq(info.season.daysLeft, 26, '1 月 5 日距赛季结束 26 天');
  eq(info.me.rating, 800, '新玩家初始 800 分');
  eq(info.me.tier.name, '凡铁', '新玩家凡铁');
  eq(info.me.shield, 1, '新玩家 1 层段位保护');
  between(info.me.progress, 0, 1, '段位进度在 0~1');
  eq(info.rules.win.min, 18, '胜利下限 18');
  eq(info.rules.win.max, 24, '胜利上限 24');
  eq(info.rules.lose.min, 12, '失败下限 12');
  eq(info.rules.lose.max, 16, '失败上限 16');
  eq(info.rules.daily.gain, 150, '每日增分上限 150');
  eq(info.rules.daily.loss, 120, '每日减分上限 120');
  eq(info.tiers.length, 8, '面板下发八段位奖励表');
}

/* ---------- 3. 加减分纯函数边界 ---------- */
{
  const base = { myRating: 800, mode: 'solo' };
  eq(calcDelta(Object.assign({}, base, { win: true, oppRating: 5000 })), 24, '越级挑战胜利 +24');
  eq(calcDelta(Object.assign({}, base, { win: true, oppRating: 0 })), 18, '碾压弱旅胜利 +18');
  eq(calcDelta(Object.assign({}, base, { win: false, oppRating: 5000 })), -12, '输给强敌 -12');
  eq(calcDelta(Object.assign({}, base, { win: false, oppRating: 0 })), -16, '输给弱旅 -16');
  const s0 = calcDelta(Object.assign({}, base, { win: true, oppRating: 800, streak: 0 }));
  const s4 = calcDelta(Object.assign({}, base, { win: true, oppRating: 800, streak: 4 }));
  ok(s4 >= s0, '连胜小幅加分（' + s0 + ' -> ' + s4 + '）');
  const l0 = calcDelta(Object.assign({}, base, { win: false, oppRating: 800, loseStreak: 0 }));
  const l4 = calcDelta(Object.assign({}, base, { win: false, oppRating: 800, loseStreak: 4 }));
  ok(l4 <= l0, '连败小幅扣分（' + l0 + ' -> ' + l4 + '）');
  const tm = calcDelta(Object.assign({}, base, { win: true, oppRating: 800, mode: 'team', mvp: true }));
  const tn = calcDelta(Object.assign({}, base, { win: true, oppRating: 800, mode: 'team', mvp: false }));
  ok(tm >= tn, '团队战 MVP 加分不低于普通成员');
  const lm = calcDelta(Object.assign({}, base, { win: false, oppRating: 800, mode: 'team', mvp: true }));
  const ln = calcDelta(Object.assign({}, base, { win: false, oppRating: 800, mode: 'team', mvp: false }));
  ok(lm >= ln, '团队战 MVP 少扣分');
  for (let opp = 0; opp <= 5000; opp += 250) {
    between(calcDelta(Object.assign({}, base, { win: true, oppRating: opp })), 18, 24, '任意对手胜利都在 18~24');
    between(calcDelta(Object.assign({}, base, { win: false, oppRating: opp })), -16, -12, '任意对手失败都在 -16~-12');
  }
}

/* ---------- 4. 真人对局计分 + 平局 ---------- */
{
  const pid = 'p95_solo';
  const win = season.recordArena({ pid: pid, win: true, oppRating: 800, mode: 'solo', name: '单人甲' });
  between(win.delta, 18, 24, '1v1 胜利加减分区间');
  eq(win.after, 800 + win.delta, '胜利后分数');
  eq(win.tier.name, '凡铁', '800 分仍凡铁');
  const lose = season.recordArena({ pid: pid, win: false, oppRating: 800, mode: 'solo' });
  between(lose.delta, -16, -12, '1v1 失败加减分区间');
  eq(lose.after, win.after + lose.delta, '失败后分数');
  const draw = season.recordArena({ pid: pid, draw: true, oppRating: 800 });
  eq(draw.delta, 0, '平局不加不减');
  eq(season.info(pid).me.played, 3, '有效排位场次含平局');
  eq(season.info(pid).me.wins, 1, '胜场 1');
  eq(season.info(pid).me.losses, 1, '负场 1');
}

/* ---------- 5. 单日增减分上限 ---------- */
{
  const pid = 'p95_cap';
  let last = null;
  for (let i = 0; i < 12; i++) last = season.recordArena({ pid: pid, win: true, oppRating: 0 });
  const me = season.info(pid).me;
  eq(me.day.gain, 150, '每日增分封顶 150');
  eq(me.rating, 950, '封顶后总分 800+150');
  eq(last.delta, 0, '超过上限后本场 0 分');
  eq(last.capped, true, '标记为触顶');
  NOW += 86400000;
  const next = season.recordArena({ pid: pid, win: true, oppRating: 0 });
  between(next.delta, 18, 24, '次日恢复计分');
  eq(season.info(pid).me.day.gain, next.delta, '次日增分重新累计');
  NOW -= 86400000;
}

/* ---------- 5b. 单日减分上限 ---------- */
{
  const pid = 'p95_loss_cap';
  rec(pid, 3000, { shield: 0 });
  let last = null;
  for (let i = 0; i < 12; i++) last = season.recordArena({ pid: pid, win: false, oppRating: 0 });
  const me = season.info(pid).me;
  eq(me.day.loss, 120, '每日减分封顶 120');
  eq(me.rating, 3000 - 120, '封顶后总分 2880');
  eq(last.delta, 0, '超过减分上限后本场 0 分');
  eq(last.capped, true, '减分触顶标记');
}

/* ---------- 6. AI 练习赛：极低分 / 不占连胜 / 不计段位保护 ---------- */
{
  const pid = 'p95_ai';
  let last = null;
  for (let i = 0; i < 10; i++) last = season.recordArena({ pid: pid, win: true, oppRating: 3500, ai: true });
  const me = season.info(pid).me;
  eq(me.rating, 815, 'AI 胜利每场 +3，日上限 15');
  eq(last.delta, 0, 'AI 日上限后 0 分');
  eq(me.played, 0, 'AI 对局不计有效排位场次');
  eq(me.wins, 0, 'AI 对局不计胜场');
  eq(me.practiceWins, 10, 'AI 练习胜场单独统计');
  eq(me.day.gain, 0, 'AI 分数不占真人每日额度');
  eq(me.rank, null, '只打 AI 不进全服排名');
  const loss = season.recordArena({ pid: pid, win: false, oppRating: 3500, ai: true });
  eq(loss.delta, 0, 'AI 失败不扣分');
  const teamAi = season.recordTeam({ pid: pid, win: true, ai: true, mvp: true, oppRating: 0 });
  eq(teamAi.delta, 0, '团队战 AI 练习赛日上限后不计分');
  eq(teamAi.practice, true, '团队战 AI 标记练习赛');
  eq(season.info(pid).me.played, 0, '团队 AI 练习赛也不计有效排位');
}

/* ---------- 7. 升段护盾 / 掉段保护 ---------- */
{
  const pid = 'p95_prot';
  rec(pid, 895, { shield: 1 });
  const up = season.recordArena({ pid: pid, win: true, oppRating: 895 });
  eq(up.promoted, true, '895 胜利升入青铜');
  eq(up.tier.name, '青铜', '升段后青铜');
  eq(season.recOf(pid).shield, 2, '升段发放 2 层护盾');
  rec(pid, 905, { shield: 1 });
  const p1 = season.recordArena({ pid: pid, win: false, oppRating: 0 });
  eq(p1.protected, true, '掉段触发保护');
  eq(p1.after, 900, '保护后停在青铜下限');
  eq(season.recOf(pid).shield, 0, '保护消耗 1 层护盾');
  const p2 = season.recordArena({ pid: pid, win: false, oppRating: 0 });
  eq(p2.protected, false, '护盾耗尽后正常掉段');
  ok(p2.after < 900, '护盾耗尽后跌破青铜');
}

/* ---------- 8. 赛季切换：归档 / 奖励邮件 / 软重置 ---------- */
let oldKingRating = 0;
let archiveId = '';
{
  const king = 'p95_king';
  const silver = 'p95_silver';
  const idle = 'p95_idle';
  rec(king, 4300, { played: 5, wins: 4, losses: 1, name: '塔顶王者' });
  rec(silver, 1500, { played: 3, wins: 2, losses: 1, name: '白银旅人' });
  rec(idle, 3500, { played: 0, practiceWins: 8, name: '只打练习' });
  oldKingRating = 4300;
  archiveId = season.state.season.id;
  NOW = season.state.season.endAt + 1000;
  eq(season.ensure(), true, '跨季触发结算');
  eq(season.state.season.id, 'S2', '进入第二赛季');
  eq(season.state.archive.length, 1, '旧赛季归档 1 份');
  const arch = season.state.archive[0];
  eq(arch.id, archiveId, '归档赛季 id 正确');
  eq(!!arch.rewards[king], true, '王者有赛季奖励');
  eq(!!arch.rewards[silver], true, '白银有赛季奖励');
  eq(!!arch.rewards[idle], false, '只打 AI 的玩家不发赛季奖励');
  eq(arch.rewards[king].tierName, '王者', '奖励按最终段位');
  eq(arch.rewards[king].gold, 3600, '王者金币 3600');
  eq(arch.rewards[king].diamond, 30, '王者钻石 30');
  ok(!!arch.rewards[king].title && arch.rewards[king].title.name.indexOf('王者') >= 0, '王者限定称号');
  eq(arch.rewards[silver].tierName, '白银', '白银段位奖励');
  eq(arch.rewards[silver].gold, 900, '白银金币 900');
  const mails = store.mailList(king).filter(function (m) { return m.refId === 'season:' + archiveId; });
  eq(mails.length, 1, '王者收到 1 封赛季结算邮件');
  eq(mails[0].attach.gold, 3600, '邮件附件金币');
  eq(mails[0].attach.diamond, 30, '邮件附件钻石');
  ok(!!mails[0].attach.title && !!mails[0].attach.title.id, '邮件附带限定称号');
  const newRating = season.recOf(king).rating;
  eq(newRating, Math.round(800 + (4300 - 800) * 0.35), '软重置保留 35% 上季分');
  eq(season.recOf(king).played, 0, '新赛季有效场次清零');
  eq(season.recOf(king).shield, 1, '新赛季恢复初始护盾');
  eq(season.info(king).archive[0].claimed, false, '赛季奖励待领取');
}

/* ---------- 9. 奖励邮件与领取幂等 ---------- */
{
  const king = 'p95_king';
  const before = mailCount(king);
  season.ensure();
  season.deliverRewards(season.state.archive[0]);
  eq(mailCount(king), before, '重复 ensure 不重复发奖邮件');
  eq(season.settle(season.state.archive[0]).id, archiveId, '重复结算返回既有归档');
  const w0 = wallet.state(king);
  const c1 = season.claim(king);
  eq(c1.ok, true, '首次领取成功');
  eq(c1.already, false, '首次领取非重复');
  eq(c1.gold, 3600, '领取金币 3600');
  eq(wallet.state(king).gold, w0.gold + 3600, '金币入账且只入一次');
  eq(wallet.state(king).diamond, w0.diamond + 30, '钻石入账');
  const title = store.profile(king).seasonTitle;
  ok(!!title && title.name.indexOf('王者') >= 0, '领取后写入当前称号');
  eq((store.profile(king).seasonTitles || []).length, 1, '称号列表 1 条');
  const w1 = wallet.state(king);
  const c2 = season.claim(king, archiveId);
  eq(c2.ok, true, '重复领取仍返回成功（幂等）');
  eq(c2.already, true, '重复领取标记 already');
  eq(wallet.state(king).gold, w1.gold, '重复领取不再加金币');
  eq(wallet.state(king).diamond, w1.diamond, '重复领取不再加钻石');
  eq((store.profile(king).seasonTitles || []).length, 1, '重复领取不重复发称号');
  const c3 = season.claim('p95_idle');
  eq(c3.ok, false, '无赛季奖励的玩家领取失败');
  eq(c3.code, 'NO_REWARD', '无奖励错误码');
}

/* ---------- 9b. 邮箱直接领取称号附件同样幂等 ---------- */
{
  const pid = 'p95_mail_title';
  const sentMail = mail.system(pid, {
    title: '赛季结算 · 测试', body: '称号附件测试',
    attach: { gold: 10, diamond: 1, title: { id: 'st_test_tier', name: 'S99 测试称号', seasonId: 'S99', tierId: 'gold' } },
    refId: 'season:S99'
  });
  ok(sentMail.ok && !!sentMail.mail, '称号附件邮件已写入邮箱');
  const before = wallet.state(pid);
  const c1 = mail.claim(pid, sentMail.mail.id);
  eq(c1.ok, true, '邮箱领取称号附件成功');
  eq(wallet.state(pid).gold, before.gold + 10, '邮箱领取金币');
  eq((store.profile(pid).seasonTitle || {}).name, 'S99 测试称号', '邮箱领取写入当前称号');
  const c2 = mail.claim(pid, sentMail.mail.id);
  eq(c2.ok, false, '重复领取邮件被拒');
  eq(c2.code, 'ALREADY', '重复领取返回 ALREADY');
  eq((store.profile(pid).seasonTitles || []).length, 1, '重复领取不重复发称号');
  eq(wallet.state(pid).gold, before.gold + 10, '重复领取不重复加金币');
}

/* ---------- 10. 重启持久化 ---------- */
{
  season.flush();
  const again = mkSeason();
  eq(again.state.season.id, 'S2', '重启后赛季不丢');
  eq(again.state.archive.length, 1, '重启后归档不丢');
  eq(again.recOf('p95_king').rating, Math.round(800 + (4300 - 800) * 0.35), '重启后分数不丢');
  eq(again.info('p95_king').archive[0].id, archiveId, '重启后仍可查上季奖励');
}

/* ---------- 11. 排名：全服 / 好友 / 队伍 ---------- */
{
  const rs = mkSeason(fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p95-rank-')));
  rs.ensure();
  function seed(pid, rating, played, name) {
    const r = rs.recOf(pid);
    r.rating = rating; r.played = played; r.wins = played; r.losses = 0; r.name = name; r.tier = tierOf(rating, TIERS).id;
  }
  seed('rk_a', 2000, 5, '甲');
  seed('rk_b', 3200, 6, '乙');
  seed('rk_c', 1000, 1, '丙');
  rs.save();
  store.updateProfile('rk_a', { name: '甲', friends: ['rk_c'] });
  store.updateProfile('rk_b', { name: '乙' });
  store.updateProfile('rk_c', { name: '丙' });
  hall.players.set('rk_a', { pid: 'rk_a', teamId: 'T1' });
  hall.players.set('rk_c', { pid: 'rk_c', teamId: 'T1' });
  hall.teams.set('T1', { members: new Set(['rk_a', 'rk_c']) });
  const all = rs.rankPayload('rk_a', 'all', 1);
  eq(all.total, 3, '全服榜 3 人');
  eq(all.rows[0].name, '乙', '全服榜按分数降序');
  eq(all.rows[0].tier.name, '钻石', '榜单展示段位');
  eq(all.rows.some(function (r) { return r.pid != null; }), false, '榜单不泄露 pid');
  eq(all.me.rank, 2, '我的全服名次');
  const friend = rs.rankPayload('rk_a', 'friend', 1);
  eq(friend.total, 2, '好友榜只含自己与好友');
  eq(friend.rows[0].me, true, '好友榜自己置顶（最高分）');
  const team = rs.rankPayload('rk_a', 'team', 1);
  eq(team.total, 2, '队伍榜含队友');
  eq(team.scope, 'team', '队伍榜 scope');
  hall.players.delete('rk_a');
  hall.players.delete('rk_c');
  hall.teams.delete('T1');
}

/* ---------- 12. 竞技场 1v1 结算接入 ---------- */
function mkSession(pid, name, level) {
  const s = {
    pid: pid, name: name, hero: 'sheng', maxFloor: 40, stats: null, build: {}, mode: 'click', lastModeAt: 0,
    queueMode: '', room: null, roomRef: null, floorRef: null, floorNum: 0, queueFloor: 0, inHall: false,
    conn: { closed: false, send: function (o) { sent.push({ pid: pid, msg: o }); } }
  };
  store.updateProfile(pid, { name: name, maxFloor: 40, level: level || 20, levelVersion: 1, starterExpGranted: true });
  return s;
}
function tbEndOf(bag, pid) {
  const rows = bag.filter(function (x) { return x.pid === pid && x.msg && x.msg.t === 'tbEnd'; });
  return rows.length ? rows[rows.length - 1].msg : null;
}
{
  const h = new Hall({});
  h.season = new Season({
    hall: h, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p95-arena-')),
    now: function () { return NOW; }, config: { anchor: ANCHOR, durationDays: 30 }
  });
  const A = mkSession('p95_ar_a', '竞技甲', 20);
  const B = mkSession('p95_ar_b', '竞技乙', 20);
  h.enterFloor(A, 1, { mode: 'arena', build: {}, hero: 'sheng', maxFloor: 40 });
  h.enterFloor(B, 1, { mode: 'arena', build: {}, hero: 'sheng', maxFloor: 40 });
  const pa = h.players.get(A.pid), pb = h.players.get(B.pid);
  h.arena.start(pa, pb);
  const battle = h.arena.byPid.get(A.pid);
  ok(!!battle, '1v1 战斗已创建');
  const bag = [];
  h.arena.finish(battle, A.pid, 'test', '测试');
  const endA = sent.filter(function (x) { return x.pid === A.pid && x.msg && x.msg.t === 'tbEnd'; }).pop();
  const endB = sent.filter(function (x) { return x.pid === B.pid && x.msg && x.msg.t === 'tbEnd'; }).pop();
  ok(!!endA && !!endA.msg.season, '胜者 tbEnd 带排位结算');
  between(endA.msg.season.delta, 18, 24, '1v1 胜利加 18~24');
  between(endB.msg.season.delta, -16, -12, '1v1 失败扣 12~16');
  eq(endA.msg.season.after, 800 + endA.msg.season.delta, '胜者分数回包');
  eq(h.season.recOf(A.pid).played, 1, '1v1 计入有效排位');
  const cardSent = [];
  h.social.card({ pid: B.pid, conn: { send: function (o) { cardSent.push(o); } } }, A.pid);
  const card = cardSent[0] && cardSent[0].card;
  ok(!!card && !!card.season, '资料卡带段位信息');
  eq(card.season.tier.name, '凡铁', '资料卡段位');
  ok(typeof card.season.rating === 'number', '资料卡展示排位分');
  h.leaveFloor(A); h.leaveFloor(B);
  h.players.delete(A.pid); h.players.delete(B.pid);
  bag.length = 0;
}

/* ---------- 13. 同屏团队战结算接入 ---------- */
{
  const h = new Hall({});
  h.season = new Season({
    hall: h, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p95-team-')),
    now: function () { return NOW; }, config: { anchor: ANCHOR, durationDays: 30 }
  });
  const ids = ['p95_tm_a', 'p95_tm_b', 'p95_tm_c', 'p95_tm_d'];
  const names = ['团甲', '团乙', '团丙', '团丁'];
  for (let i = 0; i < ids.length; i++) {
    const s = mkSession(ids[i], names[i], 20);
    h.enterFloor(s, 1, { mode: 'arena', build: {}, hero: 'sheng', maxFloor: 40 });
  }
  const ta = { teamId: 'p95ta', leader: ids[0], name: '甲队', pids: [ids[0], ids[1]] };
  const tb = { teamId: 'p95tb', leader: ids[2], name: '乙队', pids: [ids[2], ids[3]] };
  h.arena.startTeamBattle(h.players.get(ids[0]), h.players.get(ids[2]), ta, tb);
  const battle = Array.from(h.arena.teamBattles.values())[0];
  ok(!!battle, '团队战已创建');
  battle.finish(0, 'test', '测试');
  const endA = sent.filter(function (x) { return x.pid === ids[0] && x.msg && x.msg.t === 'tbEnd' && x.msg.teamBattle; }).pop();
  const endC = sent.filter(function (x) { return x.pid === ids[2] && x.msg && x.msg.t === 'tbEnd' && x.msg.teamBattle; }).pop();
  ok(!!endA && !!endA.msg.season, '团队战胜方 tbEnd 带排位结算');
  ok(!!endC && !!endC.msg.season, '团队战败方 tbEnd 带排位结算');
  between(endA.msg.season.delta, 18, 24, '团队战胜利加 18~24');
  between(endC.msg.season.delta, -16, -12, '团队战失败扣 12~16');
  eq(endA.msg.season.mode, 'team', '团队战模式标记');
  eq(h.season.recOf(ids[0]).played, 1, '团队战计入有效排位');
  for (const pid of ids) h.players.delete(pid);
}

console.log('p95-season 单测通过：' + n + ' 项');
