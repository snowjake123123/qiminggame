/* p90：线上 P1 回归用例（node mp/test/p90-regression.test.js）
   覆盖三件事：
   1. 390/472 行囊列表装备名可读性：窄屏仍为 2 列横卡，名称可换行，属性不裁切
   2. AI 队伍 PK 邀请队列：同一时间单条、去重、10 秒过期，非阻塞且设置可关
   3. 摆摊等级门槛：Lv.5 以下开业/上架/购买服务端拒绝，客户端置灰文案一致 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }

/* ---------- 1. 行囊名称可读性 ---------- */
const styleCss = fs.readFileSync(path.join(ROOT, 'game', 'css', 'style.css'), 'utf8');
const p84At = styleCss.indexOf('p84：390 窄屏溢出与尺寸修复包');
ok(p84At > 0, 'style.css 中找不到 p84 窄屏修复包');
const narrowCss = styleCss.slice(p84At);
ok(/#stage \.bag-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/.test(narrowCss), '390 行囊列表应回到 2 列横卡');
ok(/#stage \.bag-cell \.item-nm\{[^}]*white-space:normal/.test(narrowCss), '装备名允许换行，不再单行省略');
ok(/#stage \.bag-cell \.item-sub\{[^}]*overflow:visible/.test(narrowCss), '属性行完整展开，不再裁切');
ok(/#stage \.bag-slot\{height:190px/.test(narrowCss), 'p84 的 250×190 行囊槽位保留');
/* 按 p84 窄屏设计值核算：1080 舞台宽 - 行囊左右 44×2 内边距 = 992；
   2 列各 489；去掉格子左右 32、图标 84、间距 14、文案右留白 34 后约 325 设计 px。
   390 档 p72 抬到 34px 后仍能放下 9 个字，满足“至少 4 个字或两行完整显示”。 */
const contentW = 1080 - 44 * 2;
const cellW = (contentW - 14) / 2;
const textW = cellW - 32 - 84 - 14 - 34;
ok(textW / 34 >= 4, '390 行囊名称可用宽度可容纳至少 4 个字（' + Math.floor(textW / 34) + ' 字）');
ok(/^\.bag-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/m.test(styleCss), '1080 档仍为 2 列，不被本次修改影响');

/* ---------- 2. AI 队伍 PK 邀请队列 ---------- */
const mpSrc = fs.readFileSync(path.join(ROOT, 'game', 'js', 'mp.js'), 'utf8');
const invStart = mpSrc.indexOf('MP.pkInvite = {');
const invEnd = mpSrc.indexOf('MP.pkInviteTimer');
ok(invStart > 0 && invEnd > invStart, 'mp.js 中找不到 MP.pkInvite 队列定义');
const invLiteral = mpSrc.slice(invStart + 'MP.pkInvite = '.length, invEnd).trim().replace(/;\s*$/, '');
const inv = vm.runInNewContext('(' + invLiteral + ')');
eq(inv.maxMs, 10000, '邀请卡 10 秒自动过期');
const t0 = 100000;
ok(inv.add({ fromPid: 'ai_turn_3_0', mode: 'team', teamName: '甲队' }, t0), '第一条 AI 邀请入队');
ok(inv.add({ fromPid: 'ai_turn_3_1', mode: 'team', teamName: '乙队' }, t0), '第二条 AI 邀请入队');
eq(inv.count(), 2, '两条邀请排队');
ok(!inv.add({ fromPid: 'ai_turn_3_1', mode: 'team', teamName: '乙队' }, t0), '重复邀请被去重');
eq(inv.next(t0).fromPid, 'ai_turn_3_0', '同一时间只取出一条邀请');
eq(inv.queue.length, 1, '取出后队列只剩一条');
ok(!inv.add({ fromPid: 'ai_turn_3_0', mode: 'team', teamName: '甲队' }, t0), '正在展示的邀请再次到达也去重');
eq(inv.next(t0).fromPid, 'ai_turn_3_1', '处理完第一条后才轮到第二条');
eq(inv.count(), 1, '第二条成为当前唯一邀请');
inv.done();
eq(inv.count(), 0, '队列清空');
ok(inv.add({ fromPid: 'ai_turn_3_0', mode: 'kof', teamName: '甲队' }, t0), '过期用例入队');
eq(inv.next(t0 + 10001), null, '排队超过 10 秒的邀请不再补弹');
ok(inv.isAi({ fromPid: 'ai_turn_3_0' }), 'AI 档案 pid 识别');
ok(inv.isAi({ fromPid: 'rk_abc_1' }), '陪练 pid 识别');
ok(!inv.isAi({ fromPid: 'p123' }), '真人 pid 不误判');

const showStart = mpSrc.indexOf('MP.showPkInvite = function');
const answerStart = mpSrc.indexOf('MP.answerPkInvite = function');
ok(showStart > 0 && answerStart > showStart, 'mp.js 中找不到邀请卡渲染块');
const showBlock = mpSrc.slice(showStart, answerStart);
ok(/pk-invite-card/.test(showBlock), '邀请改用单条非阻塞卡片');
ok(!/lockUI\s*\(/.test(showBlock), '邀请卡不再 lockUI，不阻塞排行榜 / 队伍管理 / 请离确认');
ok(/setInterval/.test(showBlock), '邀请卡带倒计时');
const screensSrc = fs.readFileSync(path.join(ROOT, 'game', 'js', 'screens.js'), 'utf8');
const stateSrc = fs.readFileSync(path.join(ROOT, 'game', 'js', 'state.js'), 'utf8');
ok(/S\.aiInviteOff/.test(screensSrc) && /setAiInvite/.test(screensSrc), '设置里提供 AI 邀请开关');
ok(/aiInviteOff:false/.test(stateSrc) && /aiInviteOff:!!S\.aiInviteOff/.test(stateSrc) && /S\.aiInviteOff=!!d\.aiInviteOff/.test(stateSrc),
  'AI 邀请开关可存档 / 读档');

/* ---------- 3. 摆摊 Lv.5 门槛 ---------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p90-'));
process.env.QM_DATA_DIR = tmp;
process.env.QM_GAME_DATA = path.join(ROOT, 'game', 'data');
const store = require('../store');
store.load();
const items = require('../items');
const { Wallet } = require('../wallet');
const { Mail } = require('../mail');
const { Keys } = require('../keys');
const { Social } = require('../social');
const { StallManager } = require('../stalls');

function makeHall() {
  const players = new Map();
  const hall = { players: players, wallet: new Wallet(), keys: new Keys(), social: null, mail: null, items: items, arena: null };
  hall.mail = new Mail(hall);
  hall.social = new Social(hall);
  hall.social.attachSessions(function () { return []; });
  return hall;
}
function sess(pid) {
  const out = [];
  return { pid: pid, name: pid, conn: { send: function (o) { out.push(o); } }, out: out };
}
function find(s, type) { return s.out.filter(function (o) { return o.t === type; }).pop() || null; }
function profile(pid, level) {
  store.updateProfile(pid, {
    name: pid, level: level, walletImportedAt: Date.now(), walletVersion: 1, gold: 5000, stallRep: 60
  });
}
function req(tag) { return tag + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e6); }

const hall = makeHall();
const stalls = new StallManager(hall, { notify: function () {}, minLevel: 5 });
profile('p90_low', 2);
profile('p90_ok', 5);

const lowOpen = sess('p90_low');
stalls.open(lowOpen, { reqId: req('open'), name: '新号摊', durationMin: 30, stacks: {} });
let err = find(lowOpen, 'stallErr');
ok(err && err.code === 'E_LEVEL', 'Lv.2 开业被服务端拒绝');
ok(/摆摊需 Lv\.5/.test(err && err.msg || ''), '服务端等级文案统一为「摆摊需 Lv.5」');

const lowAdd = sess('p90_low');
stalls.add(lowAdd, { reqId: req('add'), stallId: '1', kind: 'potion', itemId: 1, count: 1, price: 100 });
err = find(lowAdd, 'stallErr');
ok(err && err.code === 'E_LEVEL', 'Lv.2 上架被服务端拒绝');

const lowBuy = sess('p90_low');
stalls.buy(lowBuy, { reqId: req('buy'), stallId: '1', itemId: 'x' });
err = find(lowBuy, 'stallErr');
ok(err && err.code === 'E_LEVEL', 'Lv.2 购买被服务端拒绝');

const lowMine = sess('p90_low');
stalls.mine(lowMine, { reqId: req('mine') });
const mineState = find(lowMine, 'stallState');
eq(mineState.me.level, 2, '客户端可拿到当前等级');
eq(mineState.me.minLevel, 5, '客户端可拿到摆摊门槛');

const lowBrowse = sess('p90_low');
stalls.browse(lowBrowse, { reqId: req('browse'), page: 1 });
const browseState = find(lowBrowse, 'stallBrowse');
eq(browseState.me.minLevel, 5, '逛摊位数据同样带门槛，供 UI 置灰');

const okOpen = sess('p90_ok');
stalls.open(okOpen, { reqId: req('open'), name: '达标摊', durationMin: 30, stacks: {} });
const ack = find(okOpen, 'stallAck');
ok(ack && ack.ok, 'Lv.5 正常开业，门槛只挡低等级');

const p83Src = fs.readFileSync(path.join(ROOT, 'game', 'js', 'p83.js'), 'utf8');
const p83Css = fs.readFileSync(path.join(ROOT, 'game', 'css', 'p83.css'), 'utf8');
ok(/P83\.stallGate = function/.test(p83Src), '客户端有统一等级门槛计算');
ok(/摆摊' \+ op \+ '需 Lv\./.test(p83Src), '购买 / 开业 / 上架共用同一门槛文案');
ok(/p83-buy[^\n]*disabled/.test(p83Src), '逛摊位购买按钮按等级置灰');
ok(/p83-vbuy[^\n]*disabled/.test(p83Src), '单摊位购买按钮按等级置灰');
ok(/p83-lock/.test(p83Css), '置灰同时展示等级提示条');

console.log('p90-regression.test PASS · assertions=' + n);
