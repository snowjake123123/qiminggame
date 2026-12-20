/* p91：身份绑定回归（真实 WebSocket 服务）
   - 首次登录下发 crypto 随机令牌，auth.json 只存哈希
   - 伪造 pid（无令牌 / 错令牌）被拒，不能动钱包/挂单/邮件
   - 公开快照不再暴露他人真实 pid，改用不透明 publicId，且 publicId 可被服务端还原
   - 老客户端离线重连走一次安全重绑：令牌轮换，旧令牌立即失效
   运行：node mp/test/p91-auth.test.js */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PORT = 19900 + Math.floor(Math.random() * 300);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p91-auth-'));
const ROOT = path.join(__dirname, '..', '..');
const URL = 'ws://127.0.0.1:' + PORT + '/ws';
let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }

class C {
  constructor(pid, name) {
    this.pid = pid; this.name = name; this.q = []; this.waiters = []; this.closed = false;
  }
  async connect() {
    this.ws = new WebSocket(URL);
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('connect timeout ' + this.pid)), 8000);
      this.ws.onopen = () => { clearTimeout(t); res(); };
      this.ws.onerror = () => { clearTimeout(t); rej(new Error('ws error ' + this.pid)); };
    });
    this.ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      this.q.push(m);
      if (this.q.length > 300) this.q.splice(0, 100);
      for (let i = this.waiters.length - 1; i >= 0; i--) {
        const w = this.waiters[i];
        if (w.type === m.t && (!w.pred || w.pred(m))) {
          this.waiters.splice(i, 1); clearTimeout(w.timer); w.res(m);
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
      const w = { type: type, pred: pred, res: res };
      w.timer = setTimeout(() => {
        const idx = this.waiters.indexOf(w);
        if (idx >= 0) this.waiters.splice(idx, 1);
        rej(new Error(this.pid + ' wait ' + type + ' timeout（收到：' + this.q.slice(-8).map(x => x.t).join(',') + '）'));
      }, ms || 8000);
      this.waiters.push(w);
    });
  }
  hello(token) {
    const msg = {
      t: 'hello', pid: this.pid, name: this.name, hero: 'sheng', mode: 'click',
      maxFloor: 20, build: {}, card: { level: 20, maxFloor: 20, hp: 1000, hpMax: 1000, gold: 100, diamond: 0, bagCount: 0, uids: [], items: [], gear: [], talents: {} }
    };
    if (token) msg.token = token;
    this.send(msg);
  }
  close() { try { this.ws.close(); } catch (e) {} this.closed = true; }
}

function startServer() {
  return new Promise((resolve, reject) => {
    const logs = [];
    const child = spawn(process.execPath, [path.join(ROOT, 'mp', 'server.js')], {
      env: Object.assign({}, process.env, {
        QM_PORT: String(PORT), QM_HOST: '127.0.0.1', QM_DATA_DIR: DATA,
        QM_GAME_DATA: path.join(ROOT, 'game', 'data'), QM_ADMIN_TOKEN: ''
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
    setTimeout(() => reject(new Error('server start timeout\n' + logs.join(''))), 12000).unref();
  });
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const server = await startServer();
  try {
    /* ---------- 1. 首次登录：下发令牌，落盘只有哈希 ---------- */
    const A = await new C('p91_alice', 'AliceP91').connect();
    A.hello();
    const aHello = await A.wait('hello');
    ok(!!aHello.token && aHello.token.length >= 32, '首次登录下发不可猜测令牌');
    eq(aHello.pid, 'p91_alice', '令牌登录回包仍带 pid（兼容旧字段）');
    ok(/^u[0-9a-f]{24}$/.test(aHello.publicId || ''), '下发不透明 publicId');
    const authFile = JSON.parse(fs.readFileSync(path.join(DATA, 'auth.json'), 'utf8'));
    const rec = authFile.accounts['p91_alice'];
    ok(rec && rec.tokenHash && rec.tokenHash.length === 64, 'auth.json 保存 sha256 令牌哈希');
    ok(JSON.stringify(authFile).indexOf(aHello.token) < 0, 'auth.json 不保存令牌原文');

    /* ---------- 2. 伪造 pid：无令牌 / 错令牌都被拒 ---------- */
    const B = await new C('p91_alice', 'Attacker').connect();
    B.hello();
    const rej1 = await B.wait('helloErr');
    eq(rej1.code, 'E_AUTH', '在线受害者的 pid 无令牌冒用被拒');
    eq(B.q.filter(x => x.t === 'hello').length, 0, '冒用者拿不到 hello 档案');
    B.send({ t: 'walletGet' });
    B.send({ t: 'mailList' });
    const guard = await B.wait('helloErr', x => x && x.code === 'E_AUTH_REQUIRED');
    eq(guard.code, 'E_AUTH_REQUIRED', '未握手连接不能读取钱包/邮件');
    eq(B.q.filter(x => x.t === 'walletState' || x.t === 'mailList').length, 0, '冒用者收不到钱包与邮件数据');

    const B2 = await new C('p91_alice', 'Attacker2').connect();
    B2.hello('deadbeef'.repeat(8));
    const rej2 = await B2.wait('helloErr');
    eq(rej2.code, 'E_AUTH', '错误令牌被拒');

    /* ---------- 3. 公开快照改 publicId ---------- */
    const Cc = await new C('p91_carol', 'CarolP91').connect();
    Cc.hello();
    const cHello = await Cc.wait('hello');
    A.send({ t: 'enterFloor', floor: 1, mode: 'click' });
    await A.wait('layout', x => x && x.floor === 1, 10000);
    Cc.send({ t: 'enterFloor', floor: 1, mode: 'click' });
    await Cc.wait('layout', x => x && x.floor === 1, 10000);
    const cSnap = await Cc.wait('snap', x => x && (x.players || []).some(p => p.name === 'AliceP91'), 10000);
    const aRow = cSnap.players.find(p => p.name === 'AliceP91');
    ok(!!aRow, '同层快照包含对方');
    ok(aRow.pid !== 'p91_alice', '他人快照不再暴露真实 pid');
    eq(aRow.pid, aHello.publicId, '公开条目使用 publicId');
    eq(aRow.publicId, aHello.publicId, 'publicId 字段一致');
    ok(JSON.stringify(cSnap).indexOf('"pid":"p91_alice"') < 0, '快照 JSON 中不存在受害者真实 pid');
    const aSnap = await A.wait('snap', x => x && (x.players || []).some(p => p.name === 'CarolP91'), 10000);
    const selfRow = aSnap.players.find(p => p.name === 'AliceP91');
    eq(selfRow.pid, 'p91_alice', '自己的条目保留真实 pid 供客户端识别');

    /* ---------- 4. publicId 可用于正常业务寻址（服务端还原） ---------- */
    Cc.send({ t: 'teamInvite', pid: aHello.publicId });
    const inv = await A.wait('invite', x => x && x.fromName === 'CarolP91', 8000);
    ok(!!inv, '客户端用 publicId 邀请组队，服务端成功还原为内部 pid');
    A.send({ t: 'teamDecline', fromPid: cHello.publicId });

    /* ---------- 5. 合法令牌多端登录 ---------- */
    const B3 = await new C('p91_alice', 'AliceP91').connect();
    B3.hello(aHello.token);
    const okHello = await B3.wait('hello');
    eq(okHello.pid, 'p91_alice', '携带正确令牌允许重连/多端');

    /* ---------- 6. 离线安全重绑：轮换令牌，旧令牌失效 ---------- */
    B3.close();
    A.close();
    await sleep(400);
    const D = await new C('p91_alice', 'AliceP91-new').connect();
    D.hello();
    const dHello = await D.wait('hello');
    ok(!!dHello.token && dHello.token !== aHello.token, '离线老客户端重绑后令牌已轮换');
    eq(dHello.pid, 'p91_alice', '重绑成功绑定原账号');
    const E = await new C('p91_alice', 'AliceP91-old').connect();
    E.hello(aHello.token);
    const rej3 = await E.wait('helloErr');
    eq(rej3.code, 'E_AUTH', '旧令牌在重绑后立即失效');

    Promise.allSettled([B, B2, Cc, D, E].map(c => { c.close(); return Promise.resolve(); }));
  } finally {
    try { server.kill('SIGKILL'); } catch (e) {}
  }
  console.log('p91-auth.test PASS · assertions=' + n);
  process.exit(0);
})().catch((e) => {
  console.error(e && e.stack || e);
  process.exit(1);
});
