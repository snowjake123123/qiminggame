/* p102：线上 p99 回归 4 个 P1 + 6 个 P2（不含身份 P0）
   1. P1 竞技场真人不互见：地图内 mode=arena 也应进入列表，publicId 寻址可挑战
   2. P1 商店买药水：服务端账本回包带 me.stacks，客户端按账本校准行囊
   3. P1 竞技场挑战（含 AI）：与 p90 队伍邀请共用队列，单卡 / 可关闭 / 10 秒过期
   4. P2 家园双指缩放 NaN 保护与关闭/切页复位
   5. P2 批量上架未填价禁用提交并提示，不再静默按 100 金
   6. P2 离线成交 / 退还汇总登录后延时补弹，确认后不重复
   7. P2 竞技场挑战点击 loading / 失败原因提示
   8. P2 版本串 v/b 真正进入所有资源请求 URL（含 data/*.json）
   9. P2 大厅首帧等级占位，不再先闪 Lv.1
   运行：node mp/test/p102-regression.test.js */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

/* ================= 静态回归：客户端修复点 ================= */
const mpSrc = read('game/js/mp.js');
const p83Src = read('game/js/p83.js');
const hsSrc = read('game/js/homestead.js');
const socialSrc = read('game/js/social.js');
const arenaSrc = read('mp/arena.js');
const screensSrc = read('game/js/screens.js');
const p83Css = read('game/css/p83.css');

/* ---------- P1-3：竞技场挑战队列化 ---------- */
ok(/Net\.on\('arenaAsk', function \(m\) \{ MP\.enqueueArenaAsk\(m\); \}\)/.test(mpSrc), 'arenaAsk 进入统一队列');
ok(!/modal-mask arena-ask-mask/.test(mpSrc), '不再使用全屏 arena-ask-mask 弹窗');
ok(/MP\.enqueueArenaAsk = function/.test(mpSrc), '提供 enqueueArenaAsk 入队入口');
const enqStart = mpSrc.indexOf('MP.enqueueArenaAsk = function');
const enqEnd = mpSrc.indexOf("Net.on('pkAsk'", enqStart);
ok(enqStart > 0 && enqEnd > enqStart, '可定位竞技场挑战入队实现');
const enqBlock = mpSrc.slice(enqStart, enqEnd);
ok(/MP\.pkInvite\.add\(m\)/.test(enqBlock), '竞技场挑战复用 p90 的 MP.pkInvite 队列');
ok(!/lockUI\s*\(/.test(enqBlock), '入队过程不 lockUI，不阻塞排行榜 / 队伍管理 / 确认框');
ok(/TBB\.active/.test(enqBlock), '战斗中只暂存，结束后再处理');
ok(/S\.aiInviteOff/.test(enqBlock), '竞技场 AI 邀请同样遵守「关闭 AI 邀请」设置');
const showStart = mpSrc.indexOf('MP.showPkInvite = function');
const answerStart = mpSrc.indexOf('MP.answerPkInvite = function', showStart);
const pumpStart = mpSrc.indexOf('MP.pumpPkQueue = function', answerStart);
const showBlock = mpSrc.slice(showStart, answerStart);
const answerBlock = mpSrc.slice(answerStart, pumpStart);
ok(/pk-invite-card/.test(showBlock), '统一使用非阻塞 pk-invite-card 单卡');
ok(/pkiv-x/.test(showBlock), '卡片提供显式关闭按钮');
ok(/setInterval/.test(showBlock) && /maxMs: 10000/.test(mpSrc), '单卡 10 秒倒计时自动过期');
ok(!/lockUI\s*\(/.test(showBlock), '卡片不锁 UI');
ok(/kind === 'arena'/.test(answerBlock) && /arenaAnswer/.test(answerBlock), '竞技场卡回应发送 arenaAnswer');
ok(/it\.m\.kind === 'arena'/.test(mpSrc), '清理队列时区分竞技场挑战与队伍 PK');

/* ---------- P1-2：商店购买后按服务端 me.stacks 校准行囊 ---------- */
ok(/hello[\s\S]{0,700}P83\.takeMe\(m\.me\)/.test(mpSrc), '登录 hello 即接住 me.stacks 校准行囊');
ok(/Net\.on\('shopAck'[\s\S]{0,500}P83\.takeMe\(m\.me\)/.test(mpSrc), '商店购买回包立即按 me.stacks 校准行囊');
ok(/if \(!ready\) continue;/.test(p83Src), '账本未迁移时只补不扣，避免把本地背包清零');
ok(/P83\.stall\.me = Object\.assign\(\{\}, P83\.stall\.me \|\| \{\}, me\)/.test(p83Src), 'me 合并而非覆盖，保留摆摊面板字段');
const serverSrc = read('mp/server.js');
ok(/me: hall\.stalls \? hall\.stalls\.stackState\(pid\) : null/.test(serverSrc), 'hello 下发服务端堆叠账本');
ok(/shopStackMe\(\)/.test(serverSrc), 'shopAck 成功回包携带 me.stacks');
ok(/stackState\(pid\)/.test(read('mp/stalls.js')), '服务端提供统一 stackState 快照');

/* ---------- P2-5：家园双指缩放 NaN 保护 ---------- */
ok(/Homestead\.zoomNum = function/.test(hsSrc), '提供 zoomNum 数值收敛');
ok(/Number\.isFinite\(tx\)/.test(hsSrc) && /Number\.isFinite\(ty\)/.test(hsSrc), '双指平移结果做有限性校验');
ok(!/zs\.tx = m\.x - px \* z1;/.test(hsSrc), '不再直接把未校验的平移量写入 tx');
ok(/zs\.tx = Homestead\.zoomNum\(zs\.tx, 0\)/.test(hsSrc), 'applyZoom 写 transform 前修正 NaN');
ok(/Homestead\.openPanel[\s\S]{0,400}Homestead\.resetZoom\(\)/.test(hsSrc), '打开面板复位缩放');
ok(/Homestead\.closePanel[\s\S]{0,300}Homestead\.resetZoom\(\)/.test(hsSrc), '关闭面板复位缩放');
ok(/if \(Homestead\.tab !== 'edit'\) Homestead\.resetZoom\(\)/.test(hsSrc), '切页离开布置页复位缩放');

/* ---------- P2-6：批量上架未填价 ---------- */
ok(/P83\.picker\.unitPrice = 0;/.test(p83Src), '打开批量上架时单价保持未填状态');
ok(/P83\.pickerPriceOk = function/.test(p83Src), '提供价格合法性判断');
ok(/placeholder="请输入单价（至少 10）"/.test(p83Src), '单价输入框不再预填 100');
ok(/未填价不能上架/.test(p83Src), '未填价有明确提示');
ok(!/Number\(P83\.picker\.unitPrice\) \|\| 100/.test(p83Src), '提交时不再静默回落到 100 金');
ok(/btn\.disabled = !P83\.picker\.sel\.length \|\| !ok/.test(p83Src), '未填价时提交按钮禁用');

/* ---------- P2-7：离线成交 / 退还汇总 ---------- */
ok(/P83\.maybeOpenSummary = function/.test(p83Src), '提供延时补弹入口');
ok(/P83\.stall\.summaryAcked/.test(p83Src), '记录已确认摊位，避免重复弹');
ok(/Net\.on\('stallSummary'[\s\S]{0,300}P83\.maybeOpenSummary\(\)/.test(p83Src), '汇总帧先暂存再等待大厅可见');
ok(/P83\.maybeOpenSummary\(\);/.test(mpSrc), '大厅渲染完成后补弹汇总');
ok(/if \(closed\) return;/.test(p83Src), '确认只发送一次 stallSummaryAck');

/* ---------- P2-8：挑战点击 loading / 失败原因 ---------- */
ok(/MP\.sendArenaChallenge = function/.test(mpSrc), '提供统一挑战入口');
ok(/MP\.showArenaLoading = function/.test(mpSrc) && /arena-loading/.test(mpSrc), '挑战有非阻塞 loading');
ok(/if \(act === 'challenge'\) MP\.sendArenaChallenge/.test(mpSrc), '竞技场地图菜单点击挑战走统一入口');
ok(/MP\.sendArenaChallenge\(Social\.cardPid/.test(socialSrc), '资料卡发起挑战走统一入口');
ok(/已超时，可重新发起/.test(mpSrc) && /未连接服务器，无法发起挑战/.test(mpSrc), '失败/超时都有明确原因');
ok(/Net\.on\('notice'[\s\S]{0,600}clearArenaPending/.test(mpSrc), '服务端拒绝时清掉 loading 并提示原因');

/* ---------- P2-9：版本串参与所有资源请求 ---------- */
const html = read('game/index.html');
ok(/var V='\?v=20261221p108&b=20261221i'/.test(html), '入口版本串已升到发版版本 p108');
ok(/window\.QM_ASSET_VER=V/.test(html) && /window\.QM_BUILD='20261221p108'/.test(html), '版本串暴露给数据/美术加载器');
ok(/function withVer\(url\)/.test(html) && /s\.src=withVer\(files\[i\]\)/.test(html), '入口统一拼接版本且不吞查询串');
const cssLinks = (html.match(/href="css\/[^"]+"/g) || []);
eq(cssLinks.length, 5, '入口包含 5 个样式资源');
for (const tag of cssLinks) ok(/\?v=20261221p108&b=20261221i/.test(tag), '样式资源带版本：' + tag);
const dataSrc = read('game/js/data.js');
ok(/function assetVerParam\(\)/.test(dataSrc), '数据加载器读取页面版本串');
ok(/fetchJSONRetry\('data\/'\+f\+'\.json'\+assetVerParam\(\)\)/.test(dataSrc), 'data/*.json 请求 URL 带版本参数');
ok(/window\.QM_BUILD/.test(read('game/js/art.js')), '美术资源版本跟随构建版本');
ok(/window\.QM_BUILD/.test(read('game/js/p55.js')), '立绘资源版本跟随构建版本');

/* ---------- P2-10：大厅首帧等级占位 ---------- */
ok(/MP\.levelReady = false;/.test(mpSrc), '等级默认未就绪');
ok(/MP\.levelLabel = function/.test(mpSrc) && /Lv\.—/.test(mpSrc), '未就绪时使用 Lv.— 占位');
ok(/const lvTxt = MP\.levelLabel\(\)/.test(mpSrc), '大厅首帧使用占位等级渲染');
ok(/档案同步中…/.test(mpSrc), '经验条同时显示同步中占位');
ok(/MP\.levelReady = true;/.test(mpSrc.slice(mpSrc.indexOf("Net.on('hello'"), mpSrc.indexOf("Net.on('room'"))), 'hello 后标记等级就绪');

/* ---------- p103 P2-2：窄屏行囊不被摆摊 / 观战悬浮入口遮挡 ---------- */
ok(/document\.body\.classList\.add\('bag-open'\)/.test(screensSrc), '行囊打开时写入 bag-open 标记');
ok(/onClosed[\s\S]{0,160}classList\.remove\('bag-open'\)/.test(screensSrc), '行囊关闭时移除 bag-open 标记');
ok(/if\(opts\.onClosed\)/.test(screensSrc), 'sheet 支持 onClosed 回调，X / ESC / 遮罩关闭都会触发');
const clearBlock = screensSrc.slice(screensSrc.indexOf('Screens.clearUI='), screensSrc.indexOf('Screens.show='));
ok(/classList\.remove\('bag-open'\)/.test(clearBlock), '整屏重建时兜底清理 bag-open，悬浮入口不会永久隐藏');
ok(/@media \(max-width:760px\)\{\s*body\.bag-open \.p83-fab\{display:none!important\}/.test(p83Css), '窄屏行囊打开时隐藏 p83 悬浮入口（!important 覆盖内联 display）');
ok(/id="p83StallBtn"[\s\S]{0,200}id="p83SpecBtn"/.test(p83Src), '被隐藏的正是摆摊 / 观战两个悬浮按钮');

/* ---------- p103 P2-1：真实双指捏合缩放（动态指针事件） ---------- */
{
  const handlers = {};
  const grid = {
    style: {}, offsetWidth: 820, offsetHeight: 820,
    addEventListener(t, f) { (handlers[t] = handlers[t] || []).push(f); },
    setPointerCapture() {}, contains() { return true; }
  };
  const box = { clientWidth: 800, clientHeight: 800, getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 800 }; } };
  const zoomVal = { textContent: '' };
  const ids = {
    homeGrid: grid, homeZoomBox: box, homeZoomVal: zoomVal,
    ui: { appendChild() {} },
    stage: { getBoundingClientRect() { return { left: 0, top: 0, width: 1080, height: 1920 }; } }
  };
  const cell = { dataset: { x: '2', y: '2' }, getBoundingClientRect() { return { left: 0, top: 0, width: 40, height: 40 }; } };
  const ghost = { style: {}, innerHTML: '', className: '', classList: { add() {}, remove() {}, toggle() {} } };
  const documentStub = {
    getElementById(id) { return ids[id] || null; },
    querySelector() { return ghost; },
    querySelectorAll() { return []; },
    elementFromPoint() { return { closest() { return cell; } }; },
    createElement() { return Object.assign({}, ghost, { appendChild() {}, setAttribute() {}, addEventListener() {} }); },
    addEventListener() {},
    body: { classList: { add() {}, remove() {}, toggle() {} } }
  };
  const ctx = {
    console, Math, Number, Object, Array, JSON, String, Date, setTimeout, clearTimeout, parseInt, parseFloat, isNaN,
    document: documentStub, window: {}, localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    MP: { level: 12, escName(v) { return String(v); }, wallet: { ready: true, gold: 1, diamond: 0 }, send() {} },
    S: { level: 12, gold: 1, diamond: 0, started: true, name: '测试' },
    Net: { send() {} }, toast() {}, fmt(v) { return String(v); }, lockUI() {}, unlockUI() {},
    Audio2: { click() {}, beep() {} }, Screens: {},
    el() { return Object.assign({}, ghost, { appendChild() {}, querySelector() { return null; }, querySelectorAll() { return []; }, addEventListener() {}, remove() {}, getBoundingClientRect() { return { left: 0, top: 0, width: 10, height: 10 }; } }); },
    requestAnimationFrame() { return 1; }, cancelAnimationFrame() {}
  };
  ctx.global = ctx;
  vm.createContext(ctx);
  vm.runInContext(hsSrc + '\n;globalThis.__H = Homestead;', ctx);
  const H = ctx.__H;
  let painted = 0;
  H.draft = { size: 9, tiles: null, monsters: [], traps: [], rewards: [], spawn: { x: 1, y: 1 }, exit: { x: 7, y: 7 } };
  H.caps = { publishLevel: 1, level: 12 };
  H.open = true; H.tab = 'edit';
  H.pushUndo = function () {};
  H.applyTool = function () { painted++; };
  H.bindGrid(grid);
  const fire = function (type, ev) {
    (handlers[type] || []).forEach(f => f(Object.assign({ preventDefault() {}, pointerType: 'touch', button: 0, clientX: 0, clientY: 0 }, ev)));
  };
  /* 单指拖拽仍能落笔：不因捏合修复被吞掉 */
  fire('pointerdown', { pointerId: 1, pointerType: 'mouse', clientX: 200, clientY: 300 });
  fire('pointermove', { pointerId: 1, pointerType: 'mouse', clientX: 210, clientY: 300 });
  ok(painted > 0, 'p103：单指绘制不受双指手势影响');
  /* 双指张开：0.8–2.0 上限 */
  H.resetZoom(); painted = 0;
  fire('pointerdown', { pointerId: 11, clientX: 100, clientY: 300 });
  fire('pointerdown', { pointerId: 12, clientX: 300, clientY: 300 });
  fire('pointermove', { pointerId: 11, clientX: 0, clientY: 300 });
  fire('pointermove', { pointerId: 12, clientX: 400, clientY: 300 });
  eq(H.zoom.z, 2, 'p103：双指张开缩放到上限 2.0');
  eq(zoomVal.textContent, '200%', 'p103：缩放百分比真实刷新（不再是 100%）');
  eq(painted, 0, 'p103：双指手势不误落笔');
  /* 双指捏合：0.8 下限 */
  H.resetZoom();
  fire('pointerdown', { pointerId: 21, clientX: 100, clientY: 300 });
  fire('pointerdown', { pointerId: 22, clientX: 300, clientY: 300 });
  fire('pointermove', { pointerId: 21, clientX: 180, clientY: 300 });
  fire('pointermove', { pointerId: 22, clientX: 220, clientY: 300 });
  eq(H.zoom.z, 0.8, 'p103：双指捏合缩放到下限 0.8');
  eq(zoomVal.textContent, '80%', 'p103：捏合后显示 80%');
  /* 关闭 / 切页复位 */
  H.resetZoom();
  eq(H.zoom.z, 1, 'p103：复位回到 100%');
  eq(zoomVal.textContent, '100%', 'p103：复位后显示 100%');
}

/* ================= P1-1：两名真人在竞技场互相可见 / 可挑战 ================= */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p102-unit-'));
process.env.QM_DATA_DIR = tmp;
process.env.QM_GAME_DATA = path.join(ROOT, 'game', 'data');
const store = require('../store');
store.load();
const leveling = require('../leveling');
const pubid = require('../pubid');
const { Hall } = require('../hall');

const sent = [];
function mkSession(pid, name) {
  const s = {
    pid, name, hero: 'sheng', maxFloor: 40, stats: null, build: {}, mode: 'click', lastModeAt: 0,
    queueMode: '', room: null, roomRef: null, floorRef: null, floorNum: 0, queueFloor: 0, inHall: false,
    conn: { closed: false, send(o) { sent.push({ pid, msg: o }); } }
  };
  store.updateProfile(pid, { name, maxFloor: 40, level: 20, levelVersion: 1, starterExpGranted: true });
  leveling.ensureProfile(pid);
  return s;
}
const hall = new Hall({});
const A = mkSession('p102_u_a', '甲甲');
const B = mkSession('p102_u_b', '乙乙');
/* 大厅会话来源：服务端真实环境由 social.attachSessions 提供，这里直接注入两条连接 */
hall.social.sessions = function () { return [A, B]; };
hall.enterFloor(A, 1, { mode: 'arena', build: {}, hero: 'sheng', maxFloor: 40 });
hall.enterFloor(B, 1, { mode: 'arena', build: {}, hero: 'sheng', maxFloor: 40 });
eq(hall.players.get(A.pid).mode, 'arena', '真人进入竞技场地图后 mode=arena');
const listA = hall.arena.list(A);
const rowB = (listA.rows || []).find(r => r.name === '乙乙');
ok(!!rowB, 'A 的竞技场列表能看到 B（原来只有 AI）');
eq(rowB.pid, B.pid, '列表内部仍用内部 pid，出站再由 publicId 脱敏');
const wireA = pubid.sanitize(listA, A.pid);
const wireB = (wireA.rows || []).find(r => r.name === '乙乙');
eq(wireB.pid, pubid.sanitize({ x: B.pid }, A.pid).x, 'B 在 A 的列表里显示为 publicId');
ok(!JSON.stringify(wireA).includes(B.pid), 'A 收到的列表不含 B 的内部 pid');
const listB = hall.arena.list(B);
ok((listB.rows || []).some(r => r.name === '甲甲'), 'B 的竞技场列表同样能看到 A');
eq(pubid.resolvePeer(wireB.pid, A.pid).pid, B.pid, '客户端回传的 publicId 能还原为内部 pid');
const beforeAsk = sent.length;
hall.arena.challenge(A, pubid.resolvePeer(wireB.pid, A.pid).pid);
const ask = sent.slice(beforeAsk).find(x => x.pid === B.pid && x.msg && x.msg.t === 'arenaAsk');
ok(!!ask, '按 publicId 寻址后挑战送达 B');
eq(ask.msg.fromPid, A.pid, '服务端内部 arenaAsk.fromPid 为挑战者内部 pid');
hall.arena.answer(B, A.pid, true);
const battle = hall.arena.byPid.get(A.pid);
ok(!!battle, '双真人竞技场对局成功建立');
hall.arena.finish(battle, null, 'test', '测试结束');
hall.leaveFloor(A); hall.leaveFloor(B);
hall.players.delete(A.pid); hall.players.delete(B.pid);

/* ================= 双客户端 WebSocket：列表互见 + 挑战 + 商店账本 ================= */
const PORT = 20300 + Math.floor(Math.random() * 300);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p102-ws-'));
const URL = 'ws://127.0.0.1:' + PORT + '/ws';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

class C {
  constructor(pid, name) { this.pid = pid; this.name = name; this.q = []; this.frames = []; this.waiters = []; this.closed = false; }
  async connect() {
    this.ws = new WebSocket(URL);
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('connect timeout ' + this.pid)), 8000);
      this.ws.onopen = () => { clearTimeout(t); res(); };
      this.ws.onerror = () => { clearTimeout(t); rej(new Error('ws error ' + this.pid)); };
    });
    this.ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      this.q.push(m); this.frames.push(m);
      for (let i = this.waiters.length - 1; i >= 0; i--) {
        const w = this.waiters[i];
        if (w.type === m.t && (!w.pred || w.pred(m))) {
          this.waiters.splice(i, 1); clearTimeout(w.timer);
          const qi = this.q.indexOf(m); if (qi >= 0) this.q.splice(qi, 1);
          w.res(m);
        }
      }
    };
    this.ws.onclose = () => { this.closed = true; };
    return this;
  }
  send(o) { try { this.ws.send(JSON.stringify(o)); } catch (e) {} }
  wait(type, pred, ms) {
    for (let i = 0; i < this.q.length; i++) {
      const m = this.q[i];
      if (m.t === type && (!pred || pred(m))) { this.q.splice(i, 1); return Promise.resolve(m); }
    }
    return new Promise((res, rej) => {
      const w = { type, pred, res };
      w.timer = setTimeout(() => {
        const idx = this.waiters.indexOf(w); if (idx >= 0) this.waiters.splice(idx, 1);
        rej(new Error(this.pid + ' wait ' + type + ' timeout（收到：' + this.q.slice(-8).map(x => x.t).join(',') + '）'));
      }, ms || 12000);
      this.waiters.push(w);
    });
  }
  all(type) { return this.frames.filter(f => f.t === type); }
  async hello(token) {
    const card = {
      level: 20, exp: 0, maxFloor: 20, hp: 1000, hpMax: 1000, power: 1000, skillPower: 0,
      gold: 20000, diamond: 0, bagCount: 0, uids: [], equippedUids: [], gear: [], items: [],
      talents: { atk: 0, def: 0, hp: 0 }
    };
    const msg = { t: 'hello', pid: this.pid, name: this.name, hero: 'sheng', mode: 'turn', maxFloor: 20, build: {}, card };
    if (token) msg.token = token;
    /* p101：首登无令牌认领老档案，携带与服务端档案一致的本地存档持有证明 */
    else msg.claim = { name: this.name, hero: 'sheng', maxFloor: 20, gold: 20000, diamond: 0, items: [] };
    this.send(msg);
    const h = await this.wait('hello');
    this.pub = h.publicId;
    this.token = h.token;
    return h;
  }
  async enterArena() {
    this.send({ t: 'enterFloor', floor: 1, mode: 'arena' });
    await this.wait('layout', x => x && x.mode === 'arena', 15000);
    return this.wait('snap', x => (x.players || []).length > 1, 15000);
  }
  close() { try { this.ws.close(); } catch (e) {} this.closed = true; }
}

function startServer() {
  return new Promise((resolve, reject) => {
    const logs = [];
    const child = spawn(process.execPath, [path.join(ROOT, 'mp', 'server.js')], {
      env: Object.assign({}, process.env, {
        QM_PORT: String(PORT), QM_HOST: '127.0.0.1', QM_DATA_DIR: DATA,
        QM_GAME_DATA: path.join(ROOT, 'game', 'data'),
        QM_STALL_MIN_LEVEL: '1', QM_ADMIN_TOKEN: ''
      }),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const onData = (b) => {
      logs.push(String(b));
      if (logs.join('').indexOf('联机服务启动') >= 0) resolve(child);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => { if (code) reject(new Error('server exited ' + code + '\n' + logs.join(''))); });
    setTimeout(() => reject(new Error('server start timeout\n' + logs.join(''))), 15000);
  });
}
function seedProfiles(ids) {
  /* p101 合入后：未绑定老档案必须靠本地存档持有证明认领，证明里的昵称要与档案一致 */
  const NAMES = { p102_ws_a: '甲甲', p102_ws_b: '乙乙' };
  const seed = {};
  for (const pid of ids) {
    seed[pid] = {
      id: pid, name: NAMES[pid] || '', hero: 'sheng', maxFloor: 20, level: 20, exp: 0, totalExp: 0,
      levelVersion: 1, starterExpGranted: true,
      gold: 20000, diamond: 0, walletVersion: 1, walletImportedAt: Date.now(),
      keys: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 }, keyVersion: 1, keyImportedAt: Date.now(),
      signin: { last: '', streak: 0, cycle: 0, total: 0 }, starterGiftAt: 1, revive: 2, stallRep: 60
    };
  }
  fs.writeFileSync(path.join(DATA, 'profiles.json'), JSON.stringify(seed));
}

(async () => {
  seedProfiles(['p102_ws_a', 'p102_ws_b']);
  const server = await startServer();
  const clients = [];
  try {
    const A = await new C('p102_ws_a', '甲甲').connect();
    const B = await new C('p102_ws_b', '乙乙').connect();
    clients.push(A, B);
    await A.hello(); await B.hello();
    await A.hello(); await B.hello();
    await A.enterArena();
    await B.enterArena();
    await B.wait('snap', x => (x.players || []).some(p => p.name === '甲甲'), 15000);

    /* ---------- P1-1：双方都在竞技场地图内请求列表，仍能看到对方 ---------- */
    A.send({ t: 'arenaList' });
    const listA = await A.wait('arenaList');
    const rowB = (listA.rows || []).find(r => r.name === '乙乙');
    ok(!!rowB, '双客户端实测：A 在竞技场地图内能看到真人 B');
    eq(rowB.pid, B.pub, 'A 列表里 B 的 pid 是 publicId');
    ok(JSON.stringify(listA).indexOf(B.pid) < 0, 'A 的列表不泄露 B 的内部 pid');
    B.send({ t: 'arenaList' });
    const listB = await B.wait('arenaList');
    const rowA = (listB.rows || []).find(r => r.name === '甲甲');
    ok(!!rowA, '双客户端实测：B 在竞技场地图内能看到真人 A');
    eq(rowA.pid, A.pub, 'B 列表里 A 的 pid 是 publicId');

    /* ---------- 双客户端挑战：publicId 寻址 → 接受 → 开战 → 认输结束 ---------- */
    A.send({ t: 'arenaChallenge', pid: B.pub });
    const ask = await B.wait('arenaAsk', x => x.fromPid === A.pub, 12000);
    ok(!!ask, '双客户端实测：A 按 publicId 成功挑战 B');
    B.send({ t: 'arenaAnswer', fromPid: A.pub, ok: true });
    const tbA = await A.wait('tbState', x => x && x.arena === true, 15000);
    const tbB = await B.wait('tbState', x => x && x.arena === true, 15000);
    ok(!!tbA && !!tbB, '双客户端实测：双方进入同一场竞技场对局');
    A.send({ t: 'tbAct', action: 'forfeit' });
    await A.wait('tbEnd', x => x && x.arena === true, 15000);
    await B.wait('tbEnd', x => x && x.arena === true, 15000);
    await sleep(400);

    /* ---------- P1-2：买药水 → 服务端账本 → 刷新后 hello.me.stacks 仍在 ---------- */
    A.send({ t: 'shopBuy', kind: 'potion', id: 0, count: 1 });
    const ack = await A.wait('shopAck', x => x && x.kind === 'potion', 12000);
    ok(ack && ack.ok, '双客户端实测：商店购买药水成功');
    ok(ack.me && ack.me.stacks && ack.me.stacks.available['potion:0'] === 1, 'shopAck 带服务端 me.stacks（药水 1）');
    eq(ack.me.stacksReady, false, '首次登录未进摆摊时账本未迁移（保留 p96 迁移语义）');
    const loot = A.all('loot').filter(x => x && x.from === 'shop').pop();
    ok(!!loot && (loot.items || []).some(it => it.kind === 'potion' && it.id === 0), '购买后立即下发药水战利品');

    /* 模拟刷新：关闭旧连接，用同一令牌重新 hello */
    const token = A.token;
    A.close();
    await sleep(400);
    const A2 = await new C('p102_ws_a', '甲甲').connect();
    clients.push(A2);
    const h2 = await A2.hello(token);
    ok(h2.me && h2.me.stacks && h2.me.stacks.available['potion:0'] === 1, '刷新后 hello.me.stacks 仍有 1 瓶药水');
    ok(h2.me.stacks && h2.me.stacks.available['potion:0'] > 0, '刷新后客户端可按 me.stacks 恢复行囊显示');

    /* 客户端 applyServerStacks：未迁移只补不扣，已迁移按账本全量校准 */
    const start = p83Src.indexOf('P83.applyServerStacks = function');
    const end = p83Src.indexOf('/* p100：所有服务端回包统一接住 me', start);
    function applyCtx(bag) {
      const ctx = {
        P83: {}, S: { bag }, Forge: { ensure: function () { return null; } }, save() {}, updateHUD() {},
        Math, Number, Object, Array, JSON
      };
      vm.createContext(ctx);
      vm.runInContext(p83Src.slice(start, end) + '\n__apply = P83.applyServerStacks;', ctx);
      return ctx;
    }
    const emptyBag = [];
    applyCtx(emptyBag).__apply({ available: { 'potion:0': 1 }, frozen: {} }, false);
    eq(emptyBag.length, 1, '未迁移时服务端有、本地没有 → 补回行囊');
    eq(emptyBag[0].count, 1, '补回数量与服务端账本一致');
    const localBag = [{ kind: 'potion', id: 0, count: 10 }];
    applyCtx(localBag).__apply({ available: { 'potion:0': 4 }, frozen: {} }, false);
    eq(localBag[0].count, 10, '未迁移时本地 10 不会被服务端 4 清零（p96 迁移种子保留）');
    applyCtx(localBag).__apply({ available: { 'potion:0': 4 }, frozen: {} }, true);
    eq(localBag[0].count, 4, '迁移完成后按服务端账本全量校准');

    console.log('p102-regression.test PASS · assertions=' + n);
  } finally {
    for (const c of clients) { try { c.close(); } catch (e) {} }
    try { server.kill('SIGKILL'); } catch (e) {}
  }
  process.exit(0);
})().catch((e) => {
  console.error(e && e.stack || e);
  process.exit(1);
});
