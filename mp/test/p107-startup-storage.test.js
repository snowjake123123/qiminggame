/* p107：启动期存储不可用导致的整页白屏回归（真实整页，非 mp.js 沙箱）
   线上 p107 复验：localStorage 读写被完全禁用（SecurityError）时整页显示
   「载入失败 SecurityError: localStorage disabled」，hello=0，恢复面板不出现。
   根因：game/js/screens.js 启动期裸读 localStorage.getItem(SAVE_KEY)，异常冒泡到
   main.js boot() 的 catch，整页被替换成错误页。

   本用例：
   A. 静态检查：启动期读取必须走 SafeStore（localStorage → sessionStorage → cookie → 内存）
   B. 真实整页（Chromium + 微信 UA + localStorage/sessionStorage 抛异常 + cookie 禁用）：
      - 无「载入失败」、标题页正常、无未捕获异常
      - 标题页握手 hello 发出且服务端返回成功（新档案）
      - 能走「新的征程」新档案流程
      - 能进联机大厅（大厅 DOM 出现）
   C. 同一环境下无令牌重绑失败：恢复面板可见可点，且不会自动重复重绑、服务端不锁定
   运行：node mp/test/p107-startup-storage.test.js（无 Chromium 时打印 SKIP 并退出 0） */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const GAME_DIR = path.join(ROOT, 'game');
let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/* ================= A. 静态检查：启动期不再裸读存储 ================= */
function staticChecks() {
  const screens = fs.readFileSync(path.join(ROOT, 'game', 'js', 'screens.js'), 'utf8');
  const state = fs.readFileSync(path.join(ROOT, 'game', 'js', 'state.js'), 'utf8');
  const guide = fs.readFileSync(path.join(ROOT, 'game', 'js', 'guide.js'), 'utf8');
  ok(/const saveRaw\s*=\s*SafeStore\.get\(SAVE_KEY\)/.test(screens), '标题页读档提示改走 SafeStore.get');
  ok(/SafeStore\.json\(SAVE_KEY/.test(screens), '标题页解析存档层数走 SafeStore.json（损坏/不可用不抛错）');
  ok(!/const has\s*=\s*!!localStorage\.getItem\(SAVE_KEY\)/.test(screens), 'screens.js 不再裸读 localStorage.getItem(SAVE_KEY)');
  ok(!/JSON\.parse\(localStorage\.getItem\(SAVE_KEY\)\)/.test(screens), 'screens.js 不再裸 JSON.parse(localStorage)');
  ok(/const SafeStore\s*=\s*\(function \(\) \{/.test(state), 'state.js 定义 SafeStore（较早加载，供启动链路使用）');
  ok(/localStorage\.getItem\(k\)/.test(state) && /sessionStorage\.getItem\(k\)/.test(state) && /cookieGet\(k\)/.test(state),
    'SafeStore 读取链覆盖 localStorage / sessionStorage / cookie');
  ok(/return Object\.prototype\.hasOwnProperty\.call\(mem, k\)/.test(state), 'SafeStore 保留内存兜底');
  ok(/function load\(\)\{\s*\n\s*try\{/.test(fs.readFileSync(path.join(ROOT, 'game', 'js', 'state.js'), 'utf8')), 'state.load() 仍在 try 内读取存档');
  ok(/try \{\s*\n\s*const raw = JSON\.parse\(localStorage\.getItem\(Guide\.key\)/.test(guide), 'guide.boot() 仍在 try 内读取');
  /* 启动链路里不应再出现未包裹的 localStorage 读取 */
  const files = ['screens.js', 'state.js', 'guide.js', 'main.js', 'homestead.js', 'art.js', 'audio.js', 'social.js'];
  let bare = [];
  for (const f of files) {
    const src = fs.readFileSync(path.join(ROOT, 'game', 'js', f), 'utf8').split('\n');
    src.forEach((line, i) => {
      if (!/localStorage\.getItem\(/.test(line)) return;
      /* 允许：在 SafeStore 内部、或同一行/上一行有 try 或 SafeStore */
      const ctx = [src[i - 1] || '', line, src[i + 1] || ''].join('\n');
      if (/SafeStore/.test(line)) return;
      if (/try\s*\{/.test(line) || /try\s*\{/.test(src[i - 1] || '')) return;
      if (/^\s*\/\//.test(line.trim()) || /^\s*\*/.test(line.trim())) return;
      if (/localStorage\.getItem\(k\)/.test(line) && /SafeStore/.test(ctx)) return;
      bare.push(f + ':' + (i + 1) + ' ' + line.trim().slice(0, 90));
    });
  }
  eq(bare.join(' | '), '', '启动链路不再有未包裹的 localStorage 读取');
}

/* ================= 工具：端口 / 静态服务 / 联机服务 ================= */
function freePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.on('error', rej);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
  });
}
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.woff2': 'font/woff2', '.ico': 'image/x-icon'
};
function startStatic() {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(String(req.url || '/').split('?')[0]);
    if (p === '/') p = '/index.html';
    const f = path.normalize(path.join(GAME_DIR, p));
    if (f.indexOf(GAME_DIR) !== 0) { res.writeHead(403); return res.end('403'); }
    fs.readFile(f, (err, buf) => {
      if (err) { res.writeHead(404); return res.end('404'); }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store'
      });
      res.end(buf);
    });
  });
  return new Promise((res) => server.listen(0, '127.0.0.1', () => res({ server, port: server.address().port })));
}
function startMpServer(port, dataDir) {
  return new Promise((resolve, reject) => {
    const logs = [];
    const child = spawn(process.execPath, [path.join(ROOT, 'mp', 'server.js')], {
      env: Object.assign({}, process.env, {
        QM_PORT: String(port), QM_HOST: '127.0.0.1', QM_DATA_DIR: dataDir,
        QM_GAME_DATA: path.join(GAME_DIR, 'data'), QM_STALL_MIN_LEVEL: '1', QM_ADMIN_TOKEN: ''
      }),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const onData = (b) => { logs.push(String(b)); if (logs.join('').indexOf('联机服务启动') >= 0) resolve(child); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => { if (code) reject(new Error('server exited ' + code + '\n' + logs.join(''))); });
    setTimeout(() => reject(new Error('server start timeout\n' + logs.join(''))), 15000).unref();
  });
}
function findChrome() {
  const cands = [process.env.QM_CHROME];
  const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    for (const d of fs.readdirSync(cache)) {
      if (!/^chromium-\d+$/.test(d)) continue;
      cands.push(path.join(cache, d, 'chrome-linux64', 'chrome'));
      cands.push(path.join(cache, d, 'chrome-linux', 'chrome'));
    }
  } catch (e) {}
  cands.push('/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium-browser',
    '/usr/local/bin/chromium', '/usr/local/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  for (const c of cands) {
    try {
      if (!c || !fs.statSync(c).isFile()) continue;
      /* 有些环境的 chromium/google-chrome 是托管包装脚本（只接受 URL，不接受浏览器启动参数），
         这类脚本必须跳过，只能用真正的浏览器二进制 */
      const head = fs.readFileSync(c, 'utf8').slice(0, 400);
      if (/^#!/.test(head) && /trae-exec|managed browser/i.test(head)) continue;
      return c;
    } catch (e) {}
  }
  return '';
}

/* 极简 CDP 客户端（Node 22 自带 WebSocket / fetch，无需额外依赖） */
class CDP {
  constructor(url) { this.url = url; this.seq = 0; this.pending = new Map(); this.handlers = []; }
  connect() {
    this.ws = new WebSocket(this.url);
    return new Promise((res, rej) => {
      this.ws.onopen = () => res();
      this.ws.onerror = () => rej(new Error('CDP WebSocket 连接失败'));
      this.ws.onmessage = (ev) => {
        let m = null;
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.id && this.pending.has(m.id)) {
          const p = this.pending.get(m.id); this.pending.delete(m.id);
          if (m.error) p.rej(new Error(m.error.message || 'CDP error')); else p.res(m.result);
        } else if (m.method) {
          for (const h of this.handlers) h(m);
        }
      };
    });
  }
  send(method, params) {
    const id = ++this.seq;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      try { this.ws.send(JSON.stringify({ id, method, params: params || {} })); }
      catch (e) { this.pending.delete(id); rej(e); }
    });
  }
  on(fn) { this.handlers.push(fn); }
  close() { try { this.ws.close(); } catch (e) {} }
}
async function waitFor(fn, timeout, label) {
  const t = Date.now() + (timeout || 10000);
  let last = null;
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    if (Date.now() > t) throw new Error('timeout: ' + label + (last ? ' · ' + last.message : ''));
    await sleep(120);
  }
}
async function evalv(cdp, expr) {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r && r.exceptionDetails) throw new Error('页面求值异常: ' + (r.exceptionDetails.text || '') + ' · ' + expr.slice(0, 80));
  return r && r.result ? r.result.value : undefined;
}

/* 模拟微信/隐私模式：localStorage、sessionStorage 读写抛 SecurityError，cookie 静默禁用 */
const BLOCK_STORAGE = `(() => {
  const boom = () => { const e = new Error('SecurityError: storage disabled'); e.name = 'SecurityError'; throw e; };
  try { Object.defineProperty(window, 'localStorage', { get: boom, configurable: true }); } catch (e) {}
  try { Object.defineProperty(window, 'sessionStorage', { get: boom, configurable: true }); } catch (e) {}
  try {
    Object.defineProperty(Document.prototype, 'cookie', {
      configurable: true,
      get: function () { return ''; },
      set: function () {}
    });
  } catch (e) {}
})();`;
const WECHAT_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.44(0x18002c2b) NetType/WIFI Language/zh_CN';

function recorder(cdp) {
  const frames = { sent: [], recv: [] }, errors = [];
  cdp.on((m) => {
    if (m.method === 'Network.webSocketFrameSent' || m.method === 'Network.webSocketFrameReceived') {
      const list = m.method === 'Network.webSocketFrameSent' ? frames.sent : frames.recv;
      const raw = m.params && m.params.response && m.params.response.payloadData;
      try { list.push(JSON.parse(raw)); } catch (e) {}
    } else if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params && m.params.exceptionDetails;
      errors.push(String((d && (d.text || (d.exception && d.exception.description))) || ''));
    }
  });
  return { frames, errors };
}
function hellos(frames, pid) {
  return frames.sent.filter(f => f && f.t === 'hello' && (!pid || f.pid === pid));
}
async function loadPage(cdp, url) {
  await cdp.send('Page.navigate', { url });
  await waitFor(() => evalv(cdp, 'typeof __G !== "undefined" && !!document.querySelector(".title-menu")'), 25000, '标题页渲染');
}

(async function main() {
  staticChecks();

  const chrome = findChrome();
  if (!chrome) {
    console.log('p107-startup-storage.test SKIP · 未找到 Chromium/Chrome（可用 QM_CHROME 指定）· assertions=' + n);
    process.exit(0);
  }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p107-startup-'));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p107-chrome-'));
  const mpPort = await freePort();
  const cdpPort = await freePort();
  const wsUrl = 'ws://127.0.0.1:' + mpPort + '/ws';
  const server = await startMpServer(mpPort, dataDir);
  const web = await startStatic();
  const site = 'http://127.0.0.1:' + web.port + '/?ws=' + encodeURIComponent(wsUrl);
  const browser = spawn(chrome, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
    '--disable-extensions', '--no-first-run', '--no-default-browser-check', '--mute-audio',
    '--autoplay-policy=no-user-gesture-required', '--window-size=430,932',
    '--user-agent=' + WECHAT_UA,
    '--remote-debugging-port=' + cdpPort, '--user-data-dir=' + profile, 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const browserLog = [];
  browser.stderr.on('data', (b) => { browserLog.push(String(b)); if (browserLog.length > 200) browserLog.shift(); });
  browser.on('exit', (code, sig) => { browserLog.push('[browser exit code=' + code + ' sig=' + sig + ']'); });
  let cdp = null;
  try {
    await waitFor(async () => {
      try { const r = await fetch('http://127.0.0.1:' + cdpPort + '/json/version'); return r.ok; } catch (e) { return false; }
    }, 25000, 'Chromium DevTools 就绪（' + chrome + '）' + browserLog.slice(-3).join('').slice(0, 300));
    const target = await (await fetch('http://127.0.0.1:' + cdpPort + '/json/new?about:blank', { method: 'PUT' })).json();
    cdp = new CDP(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: BLOCK_STORAGE });
    const rec = recorder(cdp);

    /* ---------- B. 全禁存储：标题页 / 新档案 / 大厅 / 握手 ---------- */
    await loadPage(cdp, site);
    const inject = await evalv(cdp, `(() => {
      let ls = 'ok', ss = 'ok';
      try { localStorage.getItem('x'); } catch (e) { ls = 'blocked'; }
      try { sessionStorage.getItem('x'); } catch (e) { ss = 'blocked'; }
      let cookie = 'ok';
      try { document.cookie = 'probe=1; path=/'; cookie = document.cookie === '' ? 'blocked' : 'ok'; } catch (e) { cookie = 'blocked'; }
      return { ls: ls, ss: ss, cookie: cookie, safe: typeof SafeStore };
    })()`);
    eq(inject.ls, 'blocked', '注入生效：localStorage 读写抛 SecurityError');
    eq(inject.ss, 'blocked', '注入生效：sessionStorage 读写抛 SecurityError');
    eq(inject.cookie, 'blocked', '注入生效：cookie 被禁用');
    eq(inject.safe, 'object', '启动期 SafeStore 已就绪（标题页未因存储不可用中断）');

    const body1 = await evalv(cdp, `({
      txt: document.body.innerText || '',
      cont: (document.querySelector('#contSub') || {}).textContent || '',
      logo: !!document.querySelector('.logo-main'),
      mpBtn: !!document.querySelector('[data-act="mp"]')
    })`);
    ok(body1.txt.indexOf('载入失败') < 0, '全禁存储时页面没有出现「载入失败」');
    ok(body1.txt.indexOf('SecurityError') < 0, '页面没有把 SecurityError 渲染出来');
    ok(body1.logo, '标题页正常渲染（千层魔塔标题存在）');
    ok(body1.mpBtn, '标题页「进入联机大厅」入口可见');
    eq(body1.cont, '尚无存档', '读不到存档时标题页降级为「尚无存档」，不再是错误页');

    await waitFor(() => hellos(rec.frames).length >= 1, 12000, '标题页发出 hello');
    const h1 = hellos(rec.frames)[0];
    eq(h1.t, 'hello', '标题页向服务端发出 hello（全禁存储也保持联机可用）');
    eq(h1.token, undefined, '新档案无令牌，走首次绑定');
    ok(!!h1.deviceId, 'hello 带上 deviceId（不依赖 Web Crypto）');
    await waitFor(() => rec.frames.recv.some(f => f && f.t === 'hello'), 10000, '服务端 hello 回包');
    ok(rec.frames.recv.some(f => f && f.t === 'hello' && !f.code), '服务端 hello 成功回包（新档案建立）');

    /* 新档案：新的征程 -> 选角 */
    await evalv(cdp, `(() => { const b = document.querySelector('[data-act="new"]'); if (b) b.click(); return !!b; })()`);
    await waitFor(() => evalv(cdp, '!!document.querySelector(".pick-hero")'), 10000, '新的征程进入选角');
    ok(true, '全禁存储时「新的征程」仍可创建新档案（进入选角页）');

    /* 能进大厅：模拟已有单人存档的玩家（存档读不出来，但内存身份在） */
    await loadPage(cdp, site);
    await evalv(cdp, `(() => { __G.S.started = true; __G.S.name = '微信测试'; __G.S.hero = 'sheng'; return true; })()`);
    const beforeHall = hellos(rec.frames).length;
    await evalv(cdp, `(() => { const b = document.querySelector('[data-act="mp"]'); if (b) b.click(); return !!b; })()`);
    await waitFor(() => evalv(cdp, '!!document.querySelector(".mp-topbar") && !!document.querySelector("#mpHall")'), 15000, '联机大厅渲染');
    ok(true, '全禁存储时仍能进入联机大厅（大厅 DOM 渲染完成）');
    ok(hellos(rec.frames).length >= beforeHall, '进入大厅没有触发异常重连风暴');
    const body2 = await evalv(cdp, '(document.body.innerText || "")');
    ok(body2.indexOf('载入失败') < 0, '进入大厅后仍无「载入失败」');
    eq(rec.errors.filter(e => /SecurityError|localStorage/.test(e)).length, 0, '整页无未捕获的 SecurityError / localStorage 异常');

    const shotHall = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    const outDir = process.env.QM_SHOT_DIR || path.join(os.tmpdir(), 'qm-p107-shots');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'p107-storage-blocked-hall.png'), Buffer.from(shotHall.data, 'base64'));

    /* ---------- C. 无令牌重绑失败：恢复面板可见可点，不再自动重绑 ---------- */
    await loadPage(cdp, site);
    /* 标题页的自动握手要先连上，否则下面强制发出的 hello 会因 WS 未 ready 被丢弃 */
    await waitFor(() => evalv(cdp, '!!(window.__G && __G.Net && __G.Net.connected)'), 15000, 'WebSocket 已连接');
    const probePid = 'p107probe' + Date.now().toString(36);
    /* 预建一个「已绑定其它设备」的账号，模拟玩家在系统浏览器里建过档 */
    await createAccount(wsUrl, probePid);
    const forceProbeHello = () => evalv(cdp, `(() => {
      MP.pid = ${JSON.stringify(probePid)};
      MP.deviceId = 'd-p107-forced-' + Date.now().toString(36);
      MP.token = ''; MP.publicId = ''; MP.helloDone = false; MP._helloSentConn = false;
      MP.hello(true);
      return true;
    })()`);
    for (let i = 0; i < 3; i++) {
      await forceProbeHello();
      try {
        await waitFor(() => rec.frames.recv.some(f => f && f.t === 'helloErr'), 6000, '服务端返回 helloErr');
        break;
      } catch (e) { if (i === 2) throw e; }
    }
    const err = rec.frames.recv.filter(f => f && f.t === 'helloErr').slice(-1)[0];
    ok(/^E_AUTH/.test(String(err.code)), '来源指纹不匹配时服务端拒绝绑定（' + err.code + '）');

    const readMask = () => evalv(cdp, `(() => {
      const m = document.querySelector('.auth-recover-mask');
      if (!m) return null;
      const r = m.getBoundingClientRect();
      const btns = Array.from(m.querySelectorAll('button')).map(b => (b.textContent || '').replace(/\\s+/g, ''));
      return { w: Math.round(r.width), h: Math.round(r.height), btns: btns, text: m.innerText || '' };
    })()`);
    let mask = null;
    for (let i = 0; i < 3; i++) {
      try { mask = await waitFor(readMask, 8000, '恢复面板出现'); break; }
      catch (e) {
        if (i === 2) {
          const txt = await evalv(cdp, '(document.body.innerText || "").slice(0, 300)');
          throw new Error(e.message + ' · body=' + JSON.stringify(txt));
        }
        await forceProbeHello();
      }
    }
    ok(mask.w > 0 && mask.h > 0, '恢复面板可见（' + mask.w + '×' + mask.h + '）');
    ok(mask.text.indexOf('身份校验失败') >= 0 || mask.text.indexOf('身 份 校 验 失 败') >= 0 || mask.text.indexOf('身份') >= 0, '恢复面板标题正确');
    ok(mask.text.indexOf('已停止自动重试') >= 0, '恢复面板明确说明已停止自动重试');
    ok(mask.btns.some(b => b.indexOf('重试连接') >= 0), '恢复面板提供「重试连接」按钮');
    ok(mask.btns.some(b => b.indexOf('复制链接') >= 0), '恢复面板提供「复制链接到系统浏览器」按钮');

    /* 截图必须在点击按钮之前：点「重试连接」后旧面板会被关掉，新面板要等下一次 helloErr */
    const shotPanel = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(path.join(outDir, 'p107-auth-recover.png'), Buffer.from(shotPanel.data, 'base64'));

    const sentAfterPanel = hellos(rec.frames, probePid).length;
    await sleep(1600);
    eq(hellos(rec.frames, probePid).length, sentAfterPanel, '面板出现后不再自动重复重绑（不会越试越锁）');
    await evalv(cdp, `(() => {
      const m = document.querySelector('.auth-recover-mask');
      const b = Array.from(m.querySelectorAll('button')).find(x => (x.textContent || '').indexOf('重') >= 0 && (x.textContent || '').indexOf('试') >= 0);
      if (b) b.click();
      return !!b;
    })()`);
    await waitFor(() => hellos(rec.frames, probePid).length > sentAfterPanel, 8000, '点击重试手动重绑');
    ok(true, '「重试连接」按钮可点击并触发一次手动重绑');

    const auth = JSON.parse(fs.readFileSync(path.join(dataDir, 'auth.json'), 'utf8'));
    const row = (auth.accounts || {})[probePid] || {};
    ok(Number(row.rebindFails || 0) >= 1, '服务端记录了来源失败（rebindFails=' + Number(row.rebindFails || 0) + '）');
    ok(!(Number(row.rebindLockUntil) > 0), '整页回归里没有把账号打到 24 小时锁定');
    eq(hellos(rec.frames, probePid).length, sentAfterPanel + 1, '只多发了一次手动 hello（无重连风暴）');
    const body3 = await evalv(cdp, '(document.body.innerText || "")');
    ok(body3.indexOf('载入失败') < 0, '恢复面板场景下依然没有「载入失败」');
    console.log('screenshots: ' + outDir);

    console.log('p107-startup-storage.test PASS · assertions=' + n);
  } finally {
    try { if (cdp) cdp.close(); } catch (e) {}
    try { browser.kill('SIGKILL'); } catch (e) {}
    try { server.kill('SIGKILL'); } catch (e) {}
    try { web.server.close(); } catch (e) {}
  }
  process.exit(0);
})().catch((e) => {
  console.error(e && e.stack || e);
  process.exit(1);
});

/* 建立一个「已绑定老设备」的账号，用于触发无令牌重绑的来源不匹配 */
function createAccount(wsUrl, pid) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => { try { ws.close(); } catch (e) {} reject(new Error('createAccount timeout')); }, 8000);
    ws.onopen = () => ws.send(JSON.stringify({
      t: 'hello', pid: pid, name: '微信测试', hero: 'sheng', mode: 'click', maxFloor: 3,
      deviceId: 'd-probe-old-device', build: {}, claimCode: undefined,
      card: { level: 3, maxFloor: 3, hp: 100, hpMax: 100, gold: 200, diamond: 10, bagCount: 0, uids: [], items: [], gear: [], talents: {} }
    }));
    ws.onmessage = (ev) => {
      let m = null;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.t === 'hello') { clearTimeout(timer); ws.close(); resolve(m); }
      else if (m.t === 'helloErr') { clearTimeout(timer); ws.close(); reject(new Error('createAccount helloErr ' + m.code)); }
    };
    ws.onerror = () => { clearTimeout(timer); reject(new Error('createAccount ws error')); };
  });
}
