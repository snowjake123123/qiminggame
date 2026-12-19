/* p71：举报与临时限制单测（node mp/test/moderation.test.js）
   覆盖：举报落盘与聊天证据 / 举报限频（间隔、同目标去重、每日上限）/
        阈值触发临时限制 / 世界频道与交易拦截 / 队伍私聊不受限 /
        到期自动解除 / 被驳回举报不计数 / 管理查询与处理状态 / 重启持久化 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-moderation-'));
process.env.QM_DATA_DIR = tmp;
process.env.QM_ADMIN_TOKEN = 'p71-test-token';

const store = require('../store');
store.load();
const { Social } = require('../social');
const { Moderation } = require('../moderation');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + a + ' != ' + b); }
function ok(v, label) { n++; assert.ok(v, label); }

let NOW = new Date(2026, 11, 19, 12, 0, 0).getTime();
function now() { return NOW; }
function advance(ms) { NOW += ms; }

const hall = { players: new Map(), social: null };
hall.social = new Social(hall);
hall.social.attachSessions(function () { return []; });
hall.players.set('r1', { pid: 'r1', name: '举报者一' });

/* 被举报人档案与聊天记录（服务端证据来源） */
['t1', 't2', 't3', 't4'].forEach(function (pid) {
  store.updateProfile(pid, { name: '被举报_' + pid });
});
function say(pid, name, text, ts) {
  return { id: 'm' + Math.random().toString(36).slice(2, 8), ch: 'world', from: { pid: pid, name: name, hero: 'sheng' }, text: text, ts: ts || NOW };
}
hall.social.world.push(say('t1', '被举报_t1', '买卖金币加群 12345', NOW - 5000));
hall.social.world.push(say('r1', '举报者一', '别刷广告了', NOW - 4000));
hall.social.world.push(say('t1', '被举报_t1', '傻逼玩意', NOW - 3000));
hall.social.world.push(say('x9', '路人', '与举报无关的聊天', NOW - 2000));

function sess(pid, name) {
  const out = [];
  return {
    pid: pid, name: name || pid, floorNum: 7,
    conn: { send: function (o) { out.push(o); } }, out: out
  };
}
function lastOf(s, type) { return s.out.filter(function (o) { return o.t === type; }).pop() || null; }

const pushes = [];
const mod = new Moderation({
  hall: hall, dataDir: tmp, now: now,
  notify: function (pid, payload) { pushes.push({ pid: pid, payload: payload }); },
  config: { threshold: 3, windowMs: 3600000, muteMs: 30 * 60000, gapMs: 30000, dailyMax: 10, evidenceMax: 20 }
});

/* 1. 举报成功 + 证据快照 */
const s1 = sess('r1', '举报者一');
const rr = mod.report(s1, { pid: 't1', cat: 'abuse', note: '连续辱骂', quote: '傻逼玩意' });
ok(rr && rr.id, '举报单生成');
const ack = lastOf(s1, 'reportAck');
eq(ack.ok, true, '举报回执 ok');
eq(ack.code, 'OK', '举报回执 OK');
ok(!s1.out.some(function (o) { return o.t === 'notice'; }), '举报回执不额外推送 notice，避免与客户端提示重复');
const saved = mod.detail(rr.id).report;
eq(saved.cat, 'abuse', '分类落盘');
eq(saved.note, '连续辱骂', '补充说明落盘');
ok(saved.evidence.length >= 2, '证据包含聊天快照');
ok(saved.evidence.some(function (e) { return e.text.indexOf('买卖金币') >= 0; }), '证据包含目标历史发言');
ok(saved.evidence.some(function (e) { return e.ch === 'quote' && e.text === '傻逼玩意'; }), '证据包含被举报的那条消息');
ok(!saved.evidence.some(function (e) { return e.text.indexOf('与举报无关') >= 0; }), '不采集无关路人的聊天');
eq(saved.status, 'pending', '新举报待处理');
eq(saved.muteApplied, false, '第一条举报不触发限制');

/* 2. 举报限频：最小间隔 */
const s1b = sess('r1', '举报者一');
mod.report(s1b, { pid: 't1', cat: 'abuse' });
eq(lastOf(s1b, 'reportAck').code, 'RATE', '30 秒内重复举报被限频');

/* 3. 同目标去重 */
advance(30001);
mod.report(s1b, { pid: 't1', cat: 'ads' });
eq(lastOf(s1b, 'reportAck').code, 'DUP', '10 分钟内同目标去重');

/* 4. 不同目标可继续举报 */
mod.report(s1b, { pid: 't2', cat: 'cheat' });
eq(lastOf(s1b, 'reportAck').ok, true, '不同目标可继续举报');

/* 5. 非法目标 */
const sSelf = sess('t1', '被举报_t1');
mod.report(sSelf, { pid: 't1', cat: 'abuse' });
eq(lastOf(sSelf, 'reportAck').code, 'BAD_TARGET', '不能举报自己');
const sBot = sess('r2', '举报者二');
mod.report(sBot, { pid: 'ai_arena_2', cat: 'cheat' });
eq(lastOf(sBot, 'reportAck').code, 'BAD_TARGET', 'AI 不能被举报');
const sNo = sess('', '');
mod.report(sNo, { pid: 't1', cat: 'abuse' });
eq(lastOf(sNo, 'reportAck').code, 'NO_LOGIN', '未登录不能举报');

/* 6. 阈值触发临时限制：3 个不同举报人 */
advance(60000);
const r1s = sess('r1', '举报者一');
const r2s = sess('r2', '举报者二');
const r3s = sess('r3', '举报者三');
mod.report(r1s, { pid: 't2', cat: 'abuse' });
mod.report(r2s, { pid: 't2', cat: 'ads' });
mod.report(r3s, { pid: 't2', cat: 'cheat' });
eq(lastOf(r3s, 'reportAck').ok, true, '第三位举报人提交成功');
ok(mod.isMuted('t2'), '达到阈值自动临时限制');
ok(pushes.some(function (x) { return x.pid === 't2' && x.payload.t === 'moderationState' && x.payload.muted; }), '限制状态实时推送给目标在线会话');
const left = mod.remaining('t2');
ok(left > 29 * 60000 && left <= 30 * 60000, '限制时长默认 30 分钟');
eq(mod.detail(mod.listReports({ target: 't2' })[0].id).punishment !== null, true, '限制落盘可在管理侧查看');

/* 7. 限制效果：世界频道 / 交易被拦，队伍与私聊不受影响 */
const t2s = sess('t2', '被举报_t2');
eq(mod.checkChat(t2s, { ch: 'world', text: 'hi' }), true, '世界频道被拦截');
eq(lastOf(t2s, 'chatErr').code, 'muted', '世界频道回执 muted');
eq(mod.checkChat(t2s, { ch: 'team', text: 'hi' }), false, '队伍频道不受限');
eq(mod.checkChat(t2s, { ch: 'dm', text: 'hi', to: 'r1' }), false, '私聊不受限');
eq(mod.checkTrade(t2s), true, '交易被拦截');
eq(lastOf(t2s, 'tradeErr').code, 'muted', '交易回执 muted');
ok(lastOf(t2s, 'moderationState').muted, '下发限制状态');
const r1out = sess('r1', '举报者一');
eq(mod.checkChat(r1out, { ch: 'world', text: 'hi' }), false, '举报人不受影响');

/* 8. 管理查询与处理 */
function mockReq(method, url, token, remote, body) {
  const handlers = {};
  return {
    method: method, url: url, headers: token ? { 'x-admin-token': token } : {},
    socket: { remoteAddress: remote || '127.0.0.1' },
    on: function (ev, cb) { handlers[ev] = cb; },
    destroy: function () {},
    fire: function () {
      if (body != null) handlers.data && handlers.data(JSON.stringify(body));
      handlers.end && handlers.end();
    }
  };
}
function mockRes() {
  return {
    code: 0, body: null,
    writeHead: function (c) { this.code = c; },
    end: function (b) { this.body = JSON.parse(b); }
  };
}
let req = mockReq('GET', '/admin/reports?token=p71-test-token&status=pending');
let res = mockRes();
mod.admin(req, res);
eq(res.code, 200, '管理列表 200');
ok(Array.isArray(res.body.reports) && res.body.reports.length >= 1, '管理列表返回举报单');
ok(res.body.stats, '管理列表返回统计');
req = mockReq('GET', '/admin/reports?token=p71-test-token&id=' + rr.id);
res = mockRes();
mod.admin(req, res);
eq(res.code, 200, '管理详情 200');
ok(res.body.report.evidence.length >= 2, '详情带证据');
req = mockReq('GET', '/admin/reports', 'wrong-token');
res = mockRes();
mod.admin(req, res);
eq(res.code, 401, 'token 无效拒绝');
req = mockReq('GET', '/admin/reports?token=p71-test-token', null, '10.0.0.9');
res = mockRes();
mod.admin(req, res);
eq(res.code, 403, '非本机拒绝');
req = mockReq('POST', '/admin/reports?token=p71-test-token', 'p71-test-token', null, { id: rr.id, status: 'done', note: '已警告' });
res = mockRes();
mod.admin(req, res);
req.fire();
eq(res.code, 200, '处理状态 200');
eq(mod.detail(rr.id).report.status, 'done', '处理状态落盘');
eq(mod.detail(rr.id).report.handleNote, '已警告', '处理备注落盘');
req = mockReq('POST', '/admin/reports?token=p71-test-token', 'p71-test-token', null, { action: 'unmute', pid: 't2' });
res = mockRes();
mod.admin(req, res);
req.fire();
eq(res.body.ok, true, '管理手动静默成功');
eq(mod.isMuted('t2'), false, '管理解除限制生效');
req = mockReq('POST', '/admin/reports?token=p71-test-token', 'p71-test-token', null, { action: 'mute', pid: 't2', minutes: 5 });
res = mockRes();
mod.admin(req, res);
req.fire();
eq(mod.isMuted('t2'), true, '管理员手动限制生效');
eq(Math.ceil(mod.remaining('t2') / 60000), 5, '管理员自定义时长生效');

/* 9. 重启持久化 */
const mod2 = new Moderation({ hall: hall, dataDir: tmp, now: now });
ok(mod2.listReports({}).length >= 1, '重启后举报单保留');
ok(mod2.isMuted('t2'), '重启后限制状态保留');
eq(mod2.detail(rr.id).report.status, 'done', '重启后处理状态保留');

/* 10. 到期自动解除 */
advance(5 * 60000 + 1000);
eq(mod.remaining('t2'), 0, '到期后返回 0');
eq(mod.isMuted('t2'), false, '到期自动解除');
const t2b = sess('t2', '被举报_t2');
eq(mod.checkChat(t2b, { ch: 'world', text: 'hi' }), false, '解除后可正常发言');
eq(mod.checkTrade(t2b), false, '解除后可正常交易');
eq(mod.activePunishments().length, 0, '限制列表清空');

/* 11. 被驳回的举报不参与阈值 */
advance(60000);
['r1', 'r2', 'r3'].forEach(function (pid, i) {
  const r = mod.report(sess(pid, '举报者' + i), { pid: 't4', cat: 'other' });
  if (r && r.id) mod.updateStatus(r.id, 'rejected', '证据不足');
});
eq(mod.isMuted('t4'), false, '被驳回举报不计入阈值');

/* 12. 每日举报上限 */
const mod3 = new Moderation({
  hall: hall, dataDir: tmp, now: now,
  config: { threshold: 99, gapMs: 100, dailyMax: 2 }
});
let now2 = NOW;
const sLimit = sess('r9', '举报者九');
mod3.now = function () { return now2; };
mod3.report(sLimit, { pid: 't3', cat: 'ads' });
eq(lastOf(sLimit, 'reportAck').ok, true, '第 1 单回执 ok');
now2 += 1200;
mod3.report(sLimit, { pid: 't4', cat: 'ads' });
eq(lastOf(sLimit, 'reportAck').ok, true, '第 2 单回执 ok');
now2 += 1200;
mod3.report(sLimit, { pid: 't2', cat: 'ads' });
eq(lastOf(sLimit, 'reportAck').code, 'LIMIT', '达到每日上限拒绝');

/* 13. 证据条数上限 */
const mod4 = new Moderation({
  hall: hall, dataDir: tmp, now: now, config: { evidenceMax: 2, threshold: 99 }
});
const sEv = sess('r8', '举报者八');
const ev = mod4.report(sEv, { pid: 't1', cat: 'abuse', quote: '最后一条' });
ok(ev.evidence.length <= 2, '证据条数受配置限制');
eq(ev.evidence[ev.evidence.length - 1].ch, 'quote', '最新被举报内容保留在末尾');

/* 14. p75b：举报目标校验 = 在线大厅名单 ∪ 账号档案存在
   - 只在大厅在线（未进入楼层/房间，hall.players 里没有）也能举报
   - 已离线但账号档案存在也能举报（昵称为空不再误判 BAD_TARGET）
   - 既不在线又无档案才拒绝，且不会凭空创建档案 */
let nr = NOW + 3600000;
const mod5 = new Moderation({
  hall: hall, dataDir: tmp, now: function () { return nr; },
  config: { threshold: 99, gapMs: 100, dailyMax: 20 }
});
function reportAt(s, pid, extra) {
  nr += 1200;
  const msg = Object.assign({ pid: pid, cat: 'abuse' }, extra || {});
  mod5.report(s, msg);
  return lastOf(s, 'reportAck');
}
/* 目标 A：仅大厅在线，无账号档案 */
const lobbySess = { pid: 'on1', name: '大厅旅人', floorNum: 0, conn: { send: function () {} } };
hall.social.attachSessions(function () { return [lobbySess]; });
const sA = sess('r7', '举报者七');
eq(reportAt(sA, 'on1', { quote: '大厅里说的话' }).ok, true, '大厅在线（不在楼层名单）可被举报');
eq(mod5.listReports({ target: 'on1' })[0].targetName, '大厅旅人', '目标昵称取在线会话名');
eq(mod5.listReports({ target: 'on1' })[0].floor, 7, '记录举报人所在楼层（跨楼层举报照常受理）');
ok(!store.allProfiles()['on1'], '举报大厅在线目标不创建账号档案');
/* 目标 B：已离线，档案存在但昵称为空（p75b 修复的核心场景） */
store.profile('off1');
const sB = sess('r7', '举报者七');
eq(reportAt(sB, 'off1').ok, true, '离线但档案存在可被举报（昵称为空不再误判）');
eq(mod5.listReports({ target: 'off1' })[0].targetName, '', '档案无昵称时目标名留空');
/* 目标 C：已离线，档案带昵称 */
store.updateProfile('off2', { name: '离线玩家二' });
const sC = sess('r7', '举报者七');
eq(reportAt(sC, 'off2').ok, true, '离线但档案带昵称可被举报');
eq(mod5.listReports({ target: 'off2' })[0].targetName, '离线玩家二', '目标昵称取账号档案名');
/* 目标 D：既不在线也无档案 → 仍然拒绝，且不落档案 */
const sD = sess('r7', '举报者七');
eq(reportAt(sD, 'ghost1').code, 'BAD_TARGET', '不在线且无档案仍判 BAD_TARGET');
ok(!store.allProfiles()['ghost1'], '被拒目标不会创建账号档案');
/* 目标 E：去重只针对同一举报人，其他举报人跨页举报同一目标仍成功 */
const sE = sess('r6', '举报者六');
eq(reportAt(sE, 'off2', { quote: '跨页举报的第二条' }).ok, true, '其他举报人可对同一离线目标继续举报');
hall.social.attachSessions(function () { return []; });

console.log('moderation 单测通过：' + n + ' 项');
