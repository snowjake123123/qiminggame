/* p96：无 token 重绑接管加固（真实 WebSocket 服务）
   - 拿他人 publicId 重绑：必须 helloErr，且审计 rebind_public_id
   - 拿他人 pid 重绑：在线会话存在 / 来源设备不匹配都必须失败并审计
   - 同一 IP 24 小时只允许 1 次 legacy 重绑；连续来源失败 5 次锁定
   - 合法同设备重绑：令牌轮换，旧令牌立即失效
   运行：node mp/test/p96-auth-rebind.test.js */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PORT = 19900 + Math.floor(Math.random() * 300);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p96-auth-'));
const ROOT = path.join(__dirname, '..', '..');
const URL = 'ws://127.0.0.1:' + PORT + '/ws';
let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

class C {
  constructor(pid, name, device) {
    this.pid = pid; this.name = name; this.device = device || '';
    this.q = []; this.waiters = []; this.closed = false; this.frames = [];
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
      this.frames.push(m);
      this.q.push(m);
      if (this.q.length > 400) this.q.splice(0, 100);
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
  hello(opts) {
    opts = opts || {};
    const msg = {
      t: 'hello', pid: opts.pid || this.pid, name: this.name || 'p96', hero: 'sheng', mode: 'click',
      maxFloor: 20, build: {},
      card: { level: 20, maxFloor: 20, hp: 1000, hpMax: 1000, gold: 100, diamond: 0, bagCount: 0, uids: [], items: [], gear: [], talents: {} }
    };
    if (this.device) msg.deviceId = this.device;
    if (opts.token) msg.token = opts.token;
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
        QM_GAME_DATA: path.join(ROOT, 'game', 'data'), QM_STALL_MIN_LEVEL: '1', QM_ADMIN_TOKEN: ''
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

function auditRows() {
  try {
    const rows = JSON.parse(fs.readFileSync(path.join(DATA, 'drops-ledger.json'), 'utf8'));
    return Array.isArray(rows) ? rows.filter(r => r && r.source === 'auth') : [];
  } catch (e) { return []; }
}

(async () => {
  const server = await startServer();
  const clients = [];
  try {
    /* ---------- 1. 受害者 A 正常上线 ---------- */
    const V = await new C('p96_victim', 'VictimA', 'dev-victim-001').connect();
    clients.push(V);
    V.hello();
    const vh = await V.wait('hello');
    ok(!!vh.token && vh.token.length >= 32, '受害者拿到会话令牌');
    ok(/^u[0-9a-f]{24}$/.test(vh.publicId || ''), '受害者拿到 publicId');
    const victimPub = vh.publicId;
    const victimToken = vh.token;

    /* ---------- 2. 拿 publicId 无 token 重绑：helloErr + 审计 ---------- */
    const P1 = await new C('attacker-pub', 'AttackerPub', 'dev-attacker').connect();
    clients.push(P1);
    P1.hello({ pid: victimPub });
    const e1 = await P1.wait('helloErr');
    eq(e1.code, 'E_AUTH_REBIND_PUBLIC', 'publicId 重绑被直接拒绝');
    eq(P1.frames.filter(x => x.t === 'hello').length, 0, 'publicId 攻击者拿不到 hello 档案');
    ok(JSON.stringify(e1).indexOf(victimPub) < 0, 'helloErr 不回显 publicId');
    P1.send({ t: 'walletGet' });
    const guard1 = await P1.wait('helloErr', x => x && x.code === 'E_AUTH_REQUIRED');
    eq(guard1.code, 'E_AUTH_REQUIRED', 'publicId 攻击者无法读取钱包');
    eq(P1.frames.filter(x => x.t === 'walletState').length, 0, 'publicId 攻击者收不到金币资产');

    /* ---------- 3. 拿他人 pid 重绑：在线会话存在必须拒绝 ---------- */
    const P2 = await new C('attacker-pid', 'AttackerPid', 'dev-attacker').connect();
    clients.push(P2);
    P2.hello({ pid: 'p96_victim' });
    const e2 = await P2.wait('helloErr');
    eq(e2.code, 'E_AUTH', '在线受害者的 pid 无 token 重绑被拒');
    eq(P2.frames.filter(x => x.t === 'hello').length, 0, 'pid 攻击者拿不到 hello 档案');

    /* ---------- 4. 错误令牌同样拒绝 ---------- */
    const P3 = await new C('attacker-token', 'AttackerToken', 'dev-attacker').connect();
    clients.push(P3);
    P3.hello({ pid: 'p96_victim', token: 'deadbeef'.repeat(8) });
    const e3 = await P3.wait('helloErr');
    eq(e3.code, 'E_AUTH', '错误令牌被拒');

    /* ---------- 5. 受害者离线后：来源设备不匹配，连续 5 次后锁定 ---------- */
    V.close();
    await sleep(400);
    for (let i = 1; i <= 5; i++) {
      const A = await new C('attacker-off-' + i, 'AttackerOff', 'dev-attacker-' + i).connect();
      clients.push(A);
      A.hello({ pid: 'p96_victim' });
      const e = await A.wait('helloErr');
      eq(e.code, 'E_AUTH', '离线受害者 pid + 陌生设备第 ' + i + ' 次重绑被拒');
      A.close();
    }
    const Locked = await new C('attacker-locked', 'AttackerLocked', 'dev-attacker-x').connect();
    clients.push(Locked);
    Locked.hello({ pid: 'p96_victim' });
    const eLock = await Locked.wait('helloErr');
    eq(eLock.code, 'E_AUTH_LOCKED', '连续来源失败达到阈值后锁定');

    /* ---------- 6. 合法同设备重绑：令牌轮换，旧令牌失效，IP 限额 ---------- */
    const V2 = await new C('p96_victim2', 'VictimB', 'dev-victim-002').connect();
    clients.push(V2);
    V2.hello();
    const v2h = await V2.wait('hello');
    const oldToken2 = v2h.token;
    V2.close();
    await sleep(400);

    const L2 = await new C('p96_victim2', 'VictimB', 'dev-victim-002').connect();
    clients.push(L2);
    L2.hello({ pid: 'p96_victim2' });
    const l2h = await L2.wait('hello');
    ok(!!l2h.token && l2h.token !== oldToken2, '同设备合法重绑成功并轮换令牌');
    eq(l2h.publicId, v2h.publicId, '重绑后 publicId 保持不变');

    const Old = await new C('p96_victim2', 'OldToken', 'dev-victim-002').connect();
    clients.push(Old);
    Old.hello({ pid: 'p96_victim2', token: oldToken2 });
    const eOld = await Old.wait('helloErr');
    eq(eOld.code, 'E_AUTH', '重绑后旧令牌立即失效');

    L2.close();
    await sleep(350);
    const L3 = await new C('p96_victim2', 'VictimB', 'dev-victim-002').connect();
    clients.push(L3);
    L3.hello({ pid: 'p96_victim2' });
    const eQuota = await L3.wait('helloErr');
    eq(eQuota.code, 'E_AUTH_REBIND_LIMIT', '同 IP 24 小时内第二次重绑被限额拒绝');

    /* ---------- 7. 审计落盘：每类攻击都有记录 ---------- */
    await sleep(1500);
    const rows = auditRows();
    const whys = new Set(rows.map(r => r.why));
    for (const why of ['rebind_public_id', 'token_required_live', 'token_mismatch',
      'rebind_source_mismatch', 'rebind_locked', 'rebind_ip_quota']) {
      ok(whys.has(why), '审计包含 ' + why);
    }
    const pubRow = rows.find(r => r.why === 'rebind_public_id');
    eq(pubRow && pubRow.owner, 'p96_victim', 'publicId 重绑审计归属受害者 pid');
    const fpRow = rows.find(r => r.why === 'rebind_source_mismatch');
    ok(!!fpRow && fpRow.owner === 'p96_victim' && /^d:/.test(fpRow.fp || ''), '来源指纹失败审计含设备指纹');
    const okRow = rows.find(r => r.action === 'auth_rebind' && r.owner === 'p96_victim2');
    ok(!!okRow && okRow.ip === '127.0.0.1' && /^d:/.test(okRow.fp || ''), '成功重绑审计含 IP 与来源指纹');

    const authFile = JSON.parse(fs.readFileSync(path.join(DATA, 'auth.json'), 'utf8'));
    ok(JSON.stringify(authFile).indexOf(victimToken) < 0, 'auth.json 不保存任何令牌原文');
    ok(Number(authFile.accounts['p96_victim'].rebindLockUntil) > 0, '受害者账号已进入重绑锁定');
    eq((authFile.rebinds['127.0.0.1'] || {}).count, 1, '同 IP 重绑成功计数为 1');
    ok((authFile.accounts['p96_victim'].sources || []).every(x => /^d:/.test(x)), '账号只信任设备来源指纹');

    console.log('p96-auth-rebind.test PASS · assertions=' + n);
  } finally {
    for (const c of clients) { try { c.close(); } catch (e) {} }
    try { server.kill('SIGKILL'); } catch (e) {}
  }
  process.exit(0);
})().catch((e) => {
  console.error(e && e.stack || e);
  process.exit(1);
});
