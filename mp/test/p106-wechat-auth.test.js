/* p106：微信内置浏览器「身份校验失败」修复回归
   线上现象：同一链接在微信内置浏览器（Android X5 / iOS WKWebView）里提示「身份校验失败」，
   系统浏览器正常。根因是客户端只把身份 / 令牌 / deviceId 存在 localStorage，微信清理或
   禁用该存储后三者一起丢失，客户端只能反复用 pid 走「无令牌重绑」，撞上 p96 的
   同 IP 24h 1 次的限频与连续 5 次来源不匹配锁 24 小时，越试越锁。

   本用例覆盖：
   1. 存储降级链 localStorage → sessionStorage → cookie → 内存，至少两级可用
   2. token 丢失但 deviceId 稳定：可恢复，失败后停止自动重试并给可操作提示
   3. token 与 deviceId 都丢：不再无限自动重绑，连续 2 次失败即刹车，服务端不会被锁
   4. 存储完全不可用：不抛异常、页面可运行、不放大重绑次数
   5. crypto 能力缺失（HTTP 非安全上下文 / 老 X5 无 getRandomValues）：deviceId 仍可生成
   6. 真实服务端联调：反复刷新不会触发 p96 的 24h 锁定
   运行：node mp/test/p106-wechat-auth.test.js */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const MP_SRC = fs.readFileSync(path.join(ROOT, 'game', 'js', 'mp.js'), 'utf8');
let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/* ---------- 微信存储模拟：可单独禁用某一层，禁用后读写都抛异常 ---------- */
function fakeStore(opts) {
  opts = opts || {};
  const map = new Map();
  const api = {
    map: map,
    getItem(k) {
      if (opts.readThrows) throw new Error('SecurityError: storage disabled');
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      if (opts.writeThrows) throw new Error('QuotaExceededError: storage full');
      map.set(k, String(v));
    },
    removeItem(k) {
      if (opts.writeThrows) throw new Error('QuotaExceededError: storage full');
      map.delete(k);
    },
    key(i) { return Array.from(map.keys())[i] || null; },
    get length() { return map.size; }
  };
  return api;
}
/* cookie：与浏览器同样的 name=value; path=/; max-age=N 语义 */
function fakeCookieJar(opts) {
  opts = opts || {};
  const jar = new Map();
  return {
    jar: jar,
    get() {
      if (opts.blocked) return '';
      return Array.from(jar.entries()).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('; ');
    },
    set(raw) {
      if (opts.blocked) return;
      const parts = String(raw).split(';').map(s => s.trim());
      const first = parts[0] || '';
      const eqi = first.indexOf('=');
      if (eqi <= 0) return;
      const name = first.slice(0, eqi);
      const val = first.slice(eqi + 1);
      const maxAge = parts.find(p => /^max-age=/i.test(p));
      const dead = maxAge && Number(maxAge.split('=')[1]) <= 0;
      if (dead) jar.delete(name);
      else { try { jar.set(name, decodeURIComponent(val)); } catch (e) { jar.set(name, val); } }
    }
  };
}

/* ---------- 用 vm 加载真实 game/js/mp.js，浏览器 API 全部打桩 ---------- */
function makeSandbox(cfg) {
  cfg = cfg || {};
  const sent = [];
  const toasts = [];
  const modals = [];
  const handlers = new Map();
  const storages = {
    localStorage: cfg.local || fakeStore(),
    sessionStorage: cfg.session || fakeStore()
  };
  const cookies = cfg.cookie || fakeCookieJar();
  const documentStub = {
    get cookie() { return cookies.get(); },
    set cookie(v) { cookies.set(v); },
    querySelector(sel) { return sel === '.auth-recover-mask' ? null : null; },
    querySelectorAll() { return []; },
    getElementById() { return null; },
    createElement() { return { style: {}, textContent: '', appendChild() {}, addEventListener() {}, classList: { add() {} } }; },
    addEventListener() {},
    body: { appendChild() {} }
  };
  const net = {
    ws: { id: 1 }, connected: true, keep: true, status: 'online',
    on(t, fn) { if (!handlers.has(t)) handlers.set(t, []); handlers.get(t).push(fn); },
    send(obj) { sent.push(obj); return true; },
    connect() { net.ws = { id: (net.ws && net.ws.id || 0) + 1 }; net.connected = true; },
    url() { return 'ws://test/ws'; },
    close() { net.connected = false; },
    emit(t, payload) { (handlers.get(t) || []).forEach(fn => fn(payload)); },
    handlerCount(t) { return (handlers.get(t) || []).length; }
  };
  const sandbox = {
    console: console,
    setTimeout: setTimeout, clearTimeout: clearTimeout, setInterval: setInterval, clearInterval: clearInterval,
    Date: Date, Math: Math, JSON: JSON, Object: Object, Array: Array, String: String, Number: Number,
    Boolean: Boolean, Error: Error, Uint8Array: Uint8Array, Promise: Promise, URLSearchParams: URLSearchParams,
    localStorage: storages.localStorage,
    sessionStorage: storages.sessionStorage,
    document: documentStub,
    location: cfg.location || { search: '', href: 'http://114.55.154.26:18081/', pathname: '/', hash: '', protocol: 'http:', host: '114.55.154.26:18081', port: '18081' },
    history: { replaceState() {} },
    navigator: cfg.navigator || {},
    Net: net,
    S: cfg.S || { level: 1, exp: 0, hero: 'sheng', name: '测试者', maxFloor: 3, keys: {}, bag: [], equipped: {}, sys: {} },
    DB: { floors: { floors: {} } },
    HERO_DEF: { sheng: { name: '笙' }, li: { name: '狸' }, jin: { name: '烬' }, wu: { name: '武' } },
    SLOTS: [],
    playerStats() { return { hpMax: 100 }; },
    playerBuild() { return {}; },
    eqTpl() { return { name: '', rarity: 1 }; },
    itemStats() { return {}; },
    save() {}, load() { return null; }, touch() {},
    fmt(v) { return String(v); }, updateHUD() {},
    toast(msg) { toasts.push(String(msg)); },
    el(tag) { return documentStub.createElement(tag); },
    lockUI() {}, unlockUI() {}, hideLayer() {},
    Audio2: { click() {} },
    Screens: {
      modal(opt) {
        modals.push(opt);
        const cls = [];
        return { opt, classList: { add(c) { cls.push(c); } }, classes: cls, remove() {} };
      }
    },
    sanitizeNickname(v) { return { name: String(v || '') }; },
    BuffEngine: undefined,
    Skills: undefined
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  if (cfg.crypto !== 'omit') sandbox.crypto = cfg.crypto;
  vm.createContext(sandbox);
  /* mp.js 用 const MP 声明，vm 里不会自动挂到全局，这里显式暴露给用例 */
  vm.runInContext(MP_SRC + '\n;globalThis.MP = MP;', sandbox, { filename: 'game/js/mp.js' });
  return { sandbox, MP: sandbox.MP, net, sent, toasts, modals, cookies, storages, documentStub };
}

const IDKEY = 'qianceng_mota_mp_v1';
const AUTHKEY = 'qianceng_mota_mp_auth_v1';
const GUARDKEY = 'qianceng_mota_mp_auth_guard_v1';
function seedIdentity(store, obj) { store.setItem(IDKEY, JSON.stringify({ at: Date.now(), v: JSON.stringify(obj) })); }
function seedAuth(store, obj) { store.setItem(AUTHKEY, JSON.stringify({ at: Date.now(), v: JSON.stringify(obj) })); }
function hellos(sent) { return sent.filter(m => m && m.t === 'hello'); }

/* ================= 1. 存储降级链 ================= */
{
  /* localStorage 读写被禁，sessionStorage / cookie 可用 */
  const cookie = fakeCookieJar();
  const A = makeSandbox({ local: fakeStore({ readThrows: true, writeThrows: true }), cookie });
  const tiers = A.MP.storeSet('demo_key', 'demo_value');
  ok(tiers.indexOf('session') >= 0, 'localStorage 不可用时写入 sessionStorage');
  ok(tiers.indexOf('cookie') >= 0, 'localStorage 不可用时同时写入 cookie 后备');
  eq(A.MP.storeGet('demo_key'), 'demo_value', '至少两级可用即可读回');
  ok(cookie.jar.has('demo_key'), 'cookie 里确实落了同一份数据');

  /* 模拟「关掉微信再打开」：新页面只有 cookie，localStorage / sessionStorage 都是空的 */
  const B = makeSandbox({ cookie, local: fakeStore(), session: fakeStore() });
  eq(B.MP.storeGet('demo_key'), 'demo_value', '刷新 / 重开后从 cookie 恢复数据');

  /* 三层都写不进去时退回内存，本次打开内仍然一致 */
  const C = makeSandbox({
    local: fakeStore({ readThrows: true, writeThrows: true }),
    session: fakeStore({ readThrows: true, writeThrows: true }),
    cookie: fakeCookieJar({ blocked: true })
  });
  const none = C.MP.storeSet('mem_key', 'mem_value');
  eq(none.length, 0, '所有持久层都不可用时不再抛异常');
  eq(C.MP.storeGet('mem_key'), 'mem_value', '内存兜底保证本次打开内可读');

  /* 读取取最新时间戳，避免旧层覆盖新令牌 */
  const D = makeSandbox();
  D.sandbox.localStorage.setItem('ts_key', JSON.stringify({ at: 1000, v: 'old' }));
  D.sandbox.sessionStorage.setItem('ts_key', JSON.stringify({ at: 2000, v: 'new' }));
  eq(D.MP.storeGet('ts_key'), 'new', '多层冲突时取写入时间最新的值');
  D.sandbox.localStorage.setItem('legacy_key', 'raw-value');
  eq(D.MP.storeGet('legacy_key'), 'raw-value', '兼容 p105 之前的裸值格式（无时间戳信封）');
}

/* ================= 2. token 丢失但 deviceId 稳定 ================= */
{
  const local = fakeStore();
  seedIdentity(local, { pid: 'p_stable', name: '微信玩家', hero: 'sheng', combat: 'click', level: 8, exp: 0, device: 'dev-stable-001' });
  const A = makeSandbox({ local });
  A.MP.loadIdentity();
  eq(A.MP.pid, 'p_stable', 'token 丢失后 pid 仍从本地身份读出');
  eq(A.MP.deviceId, 'dev-stable-001', 'deviceId 稳定，不因缺 token 重新生成');
  eq(A.MP.token, '', '确实处于无 token 状态');
  A.MP.hello();
  const h = hellos(A.sent)[0];
  ok(!!h, '无 token 时仍会发起握手');
  eq(h.deviceId, 'dev-stable-001', '握手携带稳定 deviceId，服务端可做来源校验');
  eq(h.token, undefined, '无 token 时不伪造 token');

  /* 服务端限频：客户端必须停手，而不是继续自动重绑 */
  A.net.emit('helloErr', { t: 'helloErr', code: 'E_AUTH_REBIND_LIMIT' });
  ok(A.MP.authGuard.blocked, '遇到重绑限频立即停止自动重试');
  const before = hellos(A.sent).length;
  A.MP.hello();
  eq(hellos(A.sent).length, before, '刹车后不再自动发送 hello');
  ok(A.modals.length >= 1, '弹出可操作的恢复面板，而不是只给一句「请刷新」');
  const body = A.modals[0] && A.modals[0].body || '';
  ok(body.indexOf('系统浏览器') >= 0 && body.indexOf('claim=') >= 0, '恢复面板给出系统浏览器 / 迁移码两条出路');
  ok(A.toasts.some(t => t.indexOf('已用完') >= 0), 'toast 明确说明重绑次数已用完');

  /* 手动重试：清刹车后允许再握手一次 */
  A.MP.retryAuth();
  ok(!A.MP.authGuard.blocked, '手动重试会清掉本机刹车');
  eq(hellos(A.sent).length, before + 1, '手动重试只发一次 hello');

  /* 成功握手后刹车与失败计数全部清零 */
  A.net.emit('hello', { t: 'hello', pid: 'p_stable', token: 'tok-new', publicId: 'u123' });
  eq(A.MP.authGuard.fails, 0, '握手成功后失败计数清零');
  ok(!A.MP.storeGet(GUARDKEY), '刹车状态从各存储层移除');
  eq(A.MP.token, 'tok-new', '新令牌写回内存');
  ok(A.storages.localStorage.getItem(AUTHKEY), '新令牌已落 localStorage');
  ok(A.cookies.jar.has(AUTHKEY), '新令牌同时写 cookie，微信清 localStorage 后仍可用');
}

/* ================= 3. token 与 deviceId 都丢 ================= */
{
  const local = fakeStore();
  const cookie = fakeCookieJar();
  /* 第一次打开：空存储 -> 生成 pid / deviceId，连续调用 loadIdentity 不再漂移 */
  const A = makeSandbox({ local, cookie });
  A.MP.loadIdentity();
  const pid1 = A.MP.pid, dev1 = A.MP.deviceId;
  ok(!!pid1 && !!dev1, '空存储下仍能生成 pid 与 deviceId');
  A.MP.loadIdentity();
  eq(A.MP.pid, pid1, '同一页面内多次 loadIdentity 不换 pid');
  eq(A.MP.deviceId, dev1, '同一页面内多次 loadIdentity 不换 deviceId（避免一次打开打多次来源失败）');
  A.MP.hello();
  A.MP.hello();
  eq(hellos(A.sent).length, 1, '无 token 时同一连接只握手一次，不重复消耗重绑次数');
  ok(!!hellos(A.sent)[0].deviceId, '生成的 deviceId 随握手上报');

  /* 服务端判定来源不匹配：连续两次即刹车，永远到不了 p96 的 5 次锁定 */
  A.net.emit('helloErr', { t: 'helloErr', code: 'E_AUTH' });
  const wasBlocked = A.MP.authGuard.blocked;
  A.MP.hello();
  eq(hellos(A.sent).length, 1, '首次失败后同一连接不再自动重发');
  if (!wasBlocked) {
    /* 模拟断线重连：新连接允许一次握手，第二失败后必须刹车 */
    A.net.connect();
    A.net.emit('open', {});
    eq(hellos(A.sent).length, 2, '新连接允许重新握手一次');
    A.net.emit('helloErr', { t: 'helloErr', code: 'E_AUTH' });
  }
  ok(A.MP.authGuard.blocked, '连续失败达到本机阈值后停止自动重试');
  eq(A.MP.authGuard.fails, 2, '本机刹车阈值为 2，低于服务端 5 次锁定阈值');
  const sends = hellos(A.sent).length;
  A.MP.hello();
  A.MP.hello();
  eq(hellos(A.sent).length, sends, '刹车后再也不会自动握手');

  /* 刷新（新页面共享 cookie）：刹车状态被读回，刷新也不会继续撞服务端 */
  const B = makeSandbox({ local, cookie });
  B.MP.loadAuthGuard();
  ok(B.MP.authGuard.blocked, '刹车状态跨刷新保留，避免刷新即重试');
  B.MP.loadIdentity();
  B.MP.hello();
  eq(hellos(B.sent).length, 0, '冷却期内刷新不发 hello，不叠加服务端失败次数');
  ok(B.modals.length >= 1, '刷新后直接给出恢复指引');

  /* 时间型错误（锁定 / 限频）：冷却 30 分钟后允许自动再试，不会永久卡死 */
  const C = makeSandbox({ local, cookie });
  C.MP.storeSet(GUARDKEY, JSON.stringify({ fails: 2, code: 'E_AUTH_LOCKED', at: Date.now() - 31 * 60 * 1000, blocked: true }));
  C.MP.loadAuthGuard();
  ok(!C.MP.authGuard.blocked, '限频 / 锁定类刹车 30 分钟冷却后允许再试一次');
  /* 来源不匹配：必须换环境或手动重试，不能靠定时自动重试把服务端 5 次失败慢慢打满 */
  const D = makeSandbox({ local, cookie });
  D.MP.storeSet(GUARDKEY, JSON.stringify({ fails: 2, code: 'E_AUTH', at: Date.now() - 31 * 60 * 1000, blocked: true }));
  D.MP.loadAuthGuard();
  ok(D.MP.authGuard.blocked, '来源不匹配的刹车不会定时自动重试');
  D.MP.retryAuth();
  ok(!D.MP.authGuard.blocked, '玩家点「重试连接」后才会重新握手');
  /* 24 小时没有任何操作则视为放弃本次刹车，允许重新尝试一次 */
  const E = makeSandbox({ local, cookie });
  E.MP.storeSet(GUARDKEY, JSON.stringify({ fails: 2, code: 'E_AUTH', at: Date.now() - 25 * 3600 * 1000, blocked: true }));
  E.MP.loadAuthGuard();
  ok(!E.MP.authGuard.blocked, '刹车超过 24 小时可自动恢复一次尝试机会');
}

/* ================= 4. 存储完全不可用 ================= */
{
  const A = makeSandbox({
    local: fakeStore({ readThrows: true, writeThrows: true }),
    session: fakeStore({ readThrows: true, writeThrows: true }),
    cookie: fakeCookieJar({ blocked: true })
  });
  let threw = null;
  try {
    A.MP.loadIdentity();
    A.MP.loadIdentity();
    A.MP.saveToken('tok-x', 'u-x');
    A.MP.saveIdentity();
    A.MP.hello();
  } catch (e) { threw = e; }
  eq(threw, null, '存储完全不可用时客户端不抛异常');
  ok(!!A.MP.pid && !!A.MP.deviceId, '内存里仍有可用的 pid / deviceId');
  eq(hellos(A.sent).length, 1, '仍能握手（服务端会按新档案建档），且只发一次');
  /* 令牌被服务端判为失效：先丢令牌自动重绑一次，再失败就刹车 */
  A.net.emit('helloErr', { t: 'helloErr', code: 'E_AUTH' });
  eq(A.MP.token, '', '失效令牌被丢弃，避免下次继续撞 token_mismatch');
  eq(hellos(A.sent).length, 2, '丢弃失效令牌后只自动补一次无令牌重绑');
  ok(!A.MP.authGuard.blocked, '单次失败还允许继续（可能是旧会话未释放）');
  A.net.emit('helloErr', { t: 'helloErr', code: 'E_AUTH' });
  A.net.emit('helloErr', { t: 'helloErr', code: 'E_AUTH' });
  ok(A.MP.authGuard.blocked, '存储不可用且反复失败时同样刹车');
  eq(hellos(A.sent).length, 2, '刹车后不再自动握手');
  ok(A.toasts.length >= 1, '有面向玩家的错误提示');
}

/* ================= 5. crypto 能力缺失 ================= */
{
  /* HTTP 非安全上下文：没有 crypto，更没有 randomUUID */
  const A = makeSandbox({ crypto: 'omit' });
  let dev = '';
  try { dev = A.MP.newDeviceId(); } catch (e) { dev = 'THREW:' + e.message; }
  ok(/^d[0-9a-z]{8,}$/.test(dev), '无 crypto 时 deviceId 仍可生成：' + dev);
  const d1 = A.MP.newDeviceId(), d2 = A.MP.newDeviceId();
  ok(d1 !== d2, '无 crypto 时仍保持足够随机性，两次生成不相同');

  /* 有 crypto 但没有 getRandomValues（老 X5 内核） */
  const B = makeSandbox({ crypto: { randomUUID() { return 'should-not-be-used'; } } });
  const devB = B.MP.newDeviceId();
  ok(/^d[0-9a-z]{8,}$/.test(devB), '只有 randomUUID 时仍然走非安全上下文兜底');
  ok(devB.indexOf('should') < 0, 'deviceId 不依赖 crypto.randomUUID');

  /* getRandomValues 抛异常（某些 WebView 的隐私模式） */
  const C = makeSandbox({ crypto: { getRandomValues() { throw new Error('OperationError'); } } });
  const devC = C.MP.newDeviceId();
  ok(/^d[0-9a-z]{8,}$/.test(devC), 'getRandomValues 抛异常时回退到 Math.random 路径');

  /* 正常环境优先用 Web Crypto，长度与格式仍兼容 p96 的 128 字符上限 */
  const D = makeSandbox({ crypto: require('crypto').webcrypto });
  const devD = D.MP.newDeviceId();
  ok(/^d[0-9a-f]{24}$/.test(devD), '安全上下文下使用 getRandomValues 生成 24 位十六进制指纹');
  ok(devD.length <= 128, 'deviceId 长度在服务端 128 字符截断范围内');
}

/* ================= 6. 真实服务端联调：反复刷新不触发锁定 ================= */
const PORT = 19900 + Math.floor(Math.random() * 300);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p106-wechat-'));
const WS_URL = 'ws://127.0.0.1:' + PORT + '/ws';
const PORT2 = PORT + 400;
const DATA2 = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p106-lock-'));
const WS_URL2 = 'ws://127.0.0.1:' + PORT2 + '/ws';

function startServer(port, dataDir) {
  return new Promise((resolve, reject) => {
    const logs = [];
    const child = spawn(process.execPath, [path.join(ROOT, 'mp', 'server.js')], {
      env: Object.assign({}, process.env, {
        QM_PORT: String(port), QM_HOST: '127.0.0.1', QM_DATA_DIR: dataDir,
        QM_GAME_DATA: path.join(ROOT, 'game', 'data'), QM_STALL_MIN_LEVEL: '1', QM_ADMIN_TOKEN: ''
      }),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const onData = (b) => { logs.push(String(b)); if (logs.join('').indexOf('联机服务启动') >= 0) resolve(child); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => { if (code) reject(new Error('server exited ' + code + '\n' + logs.join(''))); });
    setTimeout(() => reject(new Error('server start timeout\n' + logs.join(''))), 12000).unref();
  });
}
/* 把沙箱里的 Net 接到真实 WebSocket：客户端逻辑跑真 mp.js，服务端跑真 auth.js */
function attachRealNet(A, url) {
  const WS_URL = url || 'ws://127.0.0.1:' + PORT + '/ws';
  const ws = new WebSocket(WS_URL);
  const inbox = [];
  const waiters = [];
  const net = A.net;
  net.ws = ws;
  net.connected = false;
  net.keep = true;
  net.send = function (obj) {
    if (ws.readyState !== 1) return false;
    A.sent.push(obj);
    ws.send(JSON.stringify(obj));
    if (process.env.DEBUG_P106) console.error('[dbg] >', obj && obj.t, obj && obj.pid);
    return true;
  };
  net.connect = function () {};
  net.url = function () { return WS_URL; };
  net.close = function () { try { ws.close(); } catch (e) {} };
  A.MP._helloSentConn = false;
  A.MP._helloWs = null;
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    inbox.push(m);
    if (process.env.DEBUG_P106) console.error('[dbg] <', m && m.t, m && m.code);
    /* 只回放身份相关帧：本用例的沙箱没有完整的单机模块，其余业务帧只记录不驱动 */
    if (m.t === 'hello' || m.t === 'helloErr') net.emit(m.t, m);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].type === m.t) { const w = waiters.splice(i, 1)[0]; clearTimeout(w.timer); w.res(m); }
    }
  };
  A.inbox = inbox;
  A.close = function () { try { ws.close(); } catch (e) {} };
  A.wait = function (type, ms) {
    const hit = inbox.filter(m => m.t === type).pop();
    if (hit) return Promise.resolve(hit);
    return new Promise((res, rej) => {
      const w = { type, res };
      w.timer = setTimeout(() => rej(new Error('wait ' + type + ' timeout')), ms || 8000);
      waiters.push(w);
    });
  };
  A.ready = new Promise((res, rej) => {
    ws.onopen = () => {
      net.connected = true;
      A.MP._helloSentConn = false;
      try {
        A.MP.onOpen();
        if (process.env.DEBUG_P106) console.error('[dbg] open, guard=', JSON.stringify(A.MP.authGuard), 'token=', !!A.MP.token, 'helloSent=', A.MP._helloSentConn, 'sent=', JSON.stringify(hellos(A.sent)));
      } catch (e) { console.error('[dbg] onOpen error', e && e.stack || e); }
      res();
    };
    ws.onerror = () => rej(new Error('ws error'));
  });
  return A;
}
function readAuthFile(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir || DATA, 'auth.json'), 'utf8')); } catch (e) { return null; }
}

(async () => {
  const server = await startServer(PORT, DATA);
  try {
    const local = fakeStore();
    const cookie = fakeCookieJar();
    const shared = { local, cookie };

    /* 首次进入：正常绑定并落盘 token（微信里 local 写失败只剩 cookie 也成立） */
    const A1 = makeSandbox(shared);
    A1.MP.loadIdentity();
    const pid = A1.MP.pid;
    const dev = A1.MP.deviceId;
    attachRealNet(A1);
    await A1.ready;
    const h1 = await A1.wait('hello');
    ok(!!h1.token && /^u[0-9a-f]{24}$/.test(h1.publicId || ''), '真实服务端首次握手成功并下发令牌');
    await sleep(150);
    eq(A1.MP.token, h1.token, '令牌写回客户端内存');
    ok(!!cookie.jar.get(AUTHKEY), '令牌同时进 cookie 后备层');

    /* 模拟「微信只清掉了 localStorage 里的令牌」：cookie 里仍有，刷新后应带 token 登录 */
    const A2 = makeSandbox({ local: fakeStore(), cookie });
    A2.MP.loadIdentity();
    eq(A2.MP.pid, pid, '刷新后 pid 保持一致');
    eq(A2.MP.deviceId, dev, '刷新后 deviceId 保持一致');
    eq(A2.MP.token, h1.token, '刷新后从 cookie 取回令牌');
    attachRealNet(A2);
    await A2.ready;
    const h2 = await A2.wait('hello');
    eq(h2.pid, pid, '带令牌登录回到同一档案');
    eq(h2.publicId, h1.publicId, 'publicId 不漂移');
    /* 关掉旧页面再模拟下一次进入：p96 要求无在线会话才允许无令牌重绑 */
    A1.close();
    A2.close();
    await sleep(500);

    /* 模拟最坏情况：令牌真丢了（客户端无 token），device 仍稳定 -> 允许一次重绑 */
    const A3 = makeSandbox({ local: fakeStore(), cookie: fakeCookieJar() });
    seedIdentity(A3.sandbox.localStorage, { pid, name: '微信玩家', hero: 'sheng', combat: 'click', level: 8, exp: 0, device: dev });
    A3.MP.loadIdentity();
    eq(A3.MP.token, '', '构造出无令牌状态');
    attachRealNet(A3);
    await A3.ready;
    const h3 = await A3.wait('hello');
    eq(h3.pid, pid, '同设备无令牌重绑成功（p96 允许 1 次/24h）');
    ok(h3.token !== h1.token, '重绑后令牌轮换');
    A3.close();
    await sleep(500);

    /* 紧接着再丢一次令牌：服务端会限频，客户端必须停手，且服务端不能进入 24h 锁定 */
    for (let i = 0; i < 4; i++) {
      const X = makeSandbox({ local: fakeStore(), cookie: fakeCookieJar() });
      seedIdentity(X.sandbox.localStorage, { pid, name: '微信玩家', hero: 'sheng', combat: 'click', level: 8, exp: 0, device: dev });
      X.MP.loadIdentity();
      attachRealNet(X);
      await X.ready;
      await sleep(300);
      X.MP.hello(); /* 刹车后应为 no-op */
      await sleep(120);
      X.close();
      await sleep(120);
    }
    const row = (readAuthFile(DATA) || {}).accounts[pid] || {};
    ok(!(Number(row.rebindLockUntil) > 0), '反复刷新不会触发 p96 的 24h 重绑锁定');
    ok(Number(row.rebindFails || 0) < 5, '客户端刹车后服务端失败次数没有打满（' + Number(row.rebindFails || 0) + '/5）');

    /* ---------- 7. 最坏情况：pid 还在但设备指纹变了（来源不匹配）----------
       旧客户端每次打开都自动重绑，5 次即被服务端锁 24h；新客户端 2 次即刹车。
       这里换一台干净的服务端，避免上面的 IP 限频掩盖来源校验分支。 */
    const server2 = await startServer(PORT2, DATA2);
    try {
      const C0 = makeSandbox({ local: fakeStore(), cookie: fakeCookieJar() });
      C0.MP.loadIdentity();
      const pid2 = C0.MP.pid;
      attachRealNet(C0, WS_URL2);
      await C0.ready;
      const h0 = await C0.wait('hello');
      ok(!!h0.token, '第二个服务端首次建档成功（系统浏览器场景）');
      C0.close();
      await sleep(500);

      const local2 = fakeStore();
      seedIdentity(local2, { pid: pid2, name: '微信玩家', hero: 'sheng', combat: 'click', level: 8, exp: 0, device: 'dev-changed-0002' });
      const pages = [];
      for (let i = 0; i < 5; i++) {
        const P = makeSandbox({ local: local2, cookie: fakeCookieJar() });
        P.MP.loadIdentity();
        attachRealNet(P, WS_URL2);
        await P.ready;
        await sleep(320);
        P.MP.hello();
        await sleep(100);
        pages.push(P);
        P.close();
        await sleep(150);
      }
      const sentHellos = pages.reduce((a, p) => a + hellos(p.sent).length, 0);
      eq(sentHellos, 2, '5 次打开只向服务端发 2 次重绑（旧版会每次打开都发）');
      const row2 = (readAuthFile(DATA2) || {}).accounts[pid2] || {};
      eq(Number(row2.rebindFails || 0), 2, '服务端只记录 2 次来源失败，未到 p96 的 5 次阈值');
      ok(!(Number(row2.rebindLockUntil) > 0), '设备指纹变化 + 反复刷新也不会被锁 24 小时');
    } finally {
      try { server2.kill('SIGKILL'); } catch (e) {}
    }

    console.log('p106-wechat-auth.test PASS · assertions=' + n);
  } finally {
    try { server.kill('SIGKILL'); } catch (e) {}
  }
  process.exit(0);
})().catch((e) => {
  console.error(e && e.stack || e);
  process.exit(1);
});
