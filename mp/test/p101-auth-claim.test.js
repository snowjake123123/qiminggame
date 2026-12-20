/* p101：未绑定老档案认领（P0）+ 真实 IP 配额（P1）回归用例
   P0（p99 线上事故）
   - p99 场景：受害者档案未绑定、攻击者只知道内部 pid —— 仅凭 pid hello 必须失败
   - 攻击者伪造本地存档证明（钱包 / 背包 uid 对不上）必须失败，且不改动档案资产
   - 合法老玩家用本地存档证明可认领成功，写 auth_claim 审计
   - 管理员一次性迁移码：任意浏览器/新 pid 可恢复到同一档案；码单次有效，重放失败
   - 已绑定账号可用管理员迁移码做「令牌 + 设备全丢」恢复；在线时不允许发码
   - 同一档案并发认领只成功一个
   - 新账号首次建档流程不受影响
   P1（Nginx 后 IP 配额全局化）
   - 不同 X-Forwarded-For 的客户端各自拥有 24h 1 次重绑额度，不再共用 127.0.0.1
   - 同一真实 IP 第二次重绑仍被限额；设备维度来源校验保持
   - QM_TRUST_PROXY 关闭 / 列表模式按预期忽略或采信代理头
   运行：node mp/test/p101-auth-claim.test.js */
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PORT = 20200 + Math.floor(Math.random() * 300);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p101-claim-'));
const ROOT = path.join(__dirname, '..', '..');
const HOST = '127.0.0.1';
const ADMIN = 'p101-admin-token';
const DAY = 24 * 3600 * 1000;
const NOW = Date.now();
let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const proofItems = [{ uid: 's7-aa', tplId: 1001 }, { uid: 's8-bb', tplId: 1002 }];
const victim = { name: '老玩家甲', hero: 'sheng', maxFloor: 40, gold: 199700, diamond: 37 };

function seedProfile(id, extra) {
  return Object.assign({
    id: id, name: victim.name, hero: victim.hero, maxFloor: victim.maxFloor,
    level: 12, exp: 345, totalExp: 1000, levelVersion: 1, starterExpGranted: true,
    gold: victim.gold, diamond: victim.diamond, walletVersion: 1, walletImportedAt: NOW - DAY,
    keys: { 1: 2 }, keyVersion: 1, keyImportedAt: NOW - DAY,
    signin: { last: '', streak: 0, cycle: 0, total: 0 }, starterGiftAt: 0,
    inv: {
      v: 1, seq: 9, items: {
        's7-aa': { uid: 's7-aa', tplId: 1001, enh: 0, stats: null, affixes: [], slot: 'weapon', at: 1 },
        's8-bb': { uid: 's8-bb', tplId: 1002, enh: 0, stats: null, affixes: [], slot: 'armor', at: 2 }
      }
    },
    createdAt: NOW - 30 * DAY, lastSeen: NOW - DAY
  }, extra || {});
}

/* ---------- 极简 WebSocket 客户端（可自定义握手头，用于 X-Forwarded-For 用例） ---------- */
class RawClient {
  constructor(xff, device) {
    this.xff = xff || '';
    this.device = device || '';
    this.frames = [];
    this.waiters = [];
    this.buf = Buffer.alloc(0);
    this.closed = false;
    this.pid = '';
  }
  connect() {
    const key = crypto.randomBytes(16).toString('base64');
    const headers = {
      Connection: 'Upgrade', Upgrade: 'websocket',
      'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13',
      'User-Agent': 'p101-test'
    };
    if (this.xff) headers['X-Forwarded-For'] = this.xff;
    return new Promise((resolve, reject) => {
      const req = http.request({ host: HOST, port: PORT, path: '/ws', method: 'GET', headers: headers });
      req.on('upgrade', (res, socket) => {
        this.socket = socket;
        socket.on('data', (chunk) => { this.buf = Buffer.concat([this.buf, chunk]); this._parse(); });
        socket.on('close', () => { this.closed = true; });
        socket.on('error', () => { this.closed = true; });
        resolve(this);
      });
      req.on('error', reject);
      req.setTimeout(8000, () => { req.destroy(new Error('ws handshake timeout')); });
      req.end();
    });
  }
  _parse() {
    for (;;) {
      if (this.buf.length < 2) return;
      const opcode = this.buf[0] & 0x0f;
      let len = this.buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2); off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        len = Number(this.buf.readBigUInt64BE(2)); off = 10;
      }
      const masked = (this.buf[1] & 0x80) !== 0;
      let mask = null;
      if (masked) {
        if (this.buf.length < off + 4) return;
        mask = this.buf.slice(off, off + 4); off += 4;
      }
      if (this.buf.length < off + len) return;
      let payload = Buffer.from(this.buf.slice(off, off + len));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      this.buf = this.buf.slice(off + len);
      if (opcode === 1) {
        let m = null;
        try { m = JSON.parse(payload.toString('utf8')); } catch (e) { continue; }
        if (!m) continue;
        this.frames.push(m);
        for (let i = this.waiters.length - 1; i >= 0; i--) {
          const w = this.waiters[i];
          if (w.type === m.t && (!w.pred || w.pred(m))) {
            this.waiters.splice(i, 1); clearTimeout(w.timer); w.res(m);
          }
        }
      } else if (opcode === 8) {
        this.closed = true;
        try { this.socket.end(); } catch (e) {}
      }
    }
  }
  send(obj) {
    if (this.closed || !this.socket) return;
    const data = Buffer.from(JSON.stringify(obj));
    const mask = crypto.randomBytes(4);
    let head;
    if (data.length < 126) {
      head = Buffer.from([0x81, 0x80 | data.length]);
    } else if (data.length < 65536) {
      head = Buffer.alloc(4); head[0] = 0x81; head[1] = 0x80 | 126; head.writeUInt16BE(data.length, 2);
    } else {
      head = Buffer.alloc(10); head[0] = 0x81; head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(data.length), 2);
    }
    const body = Buffer.alloc(data.length);
    for (let i = 0; i < data.length; i++) body[i] = data[i] ^ mask[i & 3];
    this.socket.write(Buffer.concat([head, mask, body]));
  }
  wait(type, pred, ms) {
    for (let i = 0; i < this.frames.length; i++) {
      const m = this.frames[i];
      if (m.t === type && (!pred || pred(m))) { this.frames.splice(i, 1); return Promise.resolve(m); }
    }
    return new Promise((res, rej) => {
      const w = { type: type, pred: pred, res: res };
      w.timer = setTimeout(() => {
        const idx = this.waiters.indexOf(w);
        if (idx >= 0) this.waiters.splice(idx, 1);
        rej(new Error((this.pid || 'raw') + ' wait ' + type + ' timeout（收到：' + this.frames.slice(-8).map(x => x.t).join(',') + '）'));
      }, ms || 8000);
      this.waiters.push(w);
    });
  }
  hello(opts) {
    opts = opts || {};
    const pid = opts.pid || this.pid;
    const msg = {
      t: 'hello', pid: pid, name: opts.name || '游侠' + String(pid).slice(-3), hero: opts.hero || 'sheng',
      mode: 'click', maxFloor: opts.maxFloor || 1, build: {}
    };
    if (this.device) msg.deviceId = this.device;
    if (opts.token) msg.token = opts.token;
    if (opts.claimCode) msg.claimCode = opts.claimCode;
    if (opts.card !== false) {
      const claimItems = Array.isArray(opts.items) ? opts.items : [];
      const uidList = opts.uids || claimItems.map(x => x.uid);
      msg.card = {
        level: 20, maxFloor: opts.maxFloor || 1, hp: 1000, hpMax: 1000,
        gold: opts.gold == null ? 100 : opts.gold,
        diamond: opts.diamond == null ? 0 : opts.diamond,
        bagCount: claimItems.length, uids: uidList, equippedUids: uidList,
        items: claimItems.map(x => ({ uid: x.uid, tplId: x.tplId })), gear: [], talents: {}
      };
    }
    this.send(msg);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    /* 先发标准 close 帧，服务端才会在 onclose 中移除会话 */
    try {
      if (!this.socket) return;
      const mask = crypto.randomBytes(4);
      const payload = Buffer.from([0x03, 0xe8]);
      const body = Buffer.alloc(payload.length);
      for (let i = 0; i < payload.length; i++) body[i] = payload[i] ^ mask[i & 3];
      this.socket.write(Buffer.concat([Buffer.from([0x88, 0x80 | payload.length]), mask, body]));
      this.socket.end();
      const s = this.socket;
      setTimeout(() => { try { s.destroy(); } catch (e) {} }, 30).unref();
    } catch (e) {}
  }
}

function connect(xff, device) { return new RawClient(xff, device).connect(); }

function startServer() {
  return new Promise((resolve, reject) => {
    const logs = [];
    const child = spawn(process.execPath, [path.join(ROOT, 'mp', 'server.js')], {
      env: Object.assign({}, process.env, {
        QM_PORT: String(PORT), QM_HOST: HOST, QM_DATA_DIR: DATA,
        QM_GAME_DATA: path.join(ROOT, 'game', 'data'), QM_STALL_MIN_LEVEL: '1',
        QM_ADMIN_TOKEN: ADMIN, QM_TRUST_PROXY: ''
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
    setTimeout(() => reject(new Error('server start timeout\n' + logs.join(''))), 15000).unref();
  });
}

function admin(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const req = http.request({
      host: HOST, port: PORT, path: urlPath, method: method,
      headers: { 'Content-Type': 'application/json', 'X-Admin-Token': ADMIN, 'Content-Length': Buffer.byteLength(data) }
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch (e) {}
        resolve({ status: res.statusCode, body: json, raw: raw });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function readJSON(name) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8')); } catch (e) { return null; }
}
function auditRows() {
  const rows = readJSON('drops-ledger.json');
  return Array.isArray(rows) ? rows.filter(r => r && r.source === 'auth') : [];
}

(async () => {
  /* ---------- 种子：p99 现场（未绑定老档案，只剩 profiles 落盘） ---------- */
  fs.writeFileSync(path.join(DATA, 'profiles.json'), JSON.stringify({
    p79live: seedProfile('p79live'),
    p101_code: seedProfile('p101_code', { name: '老玩家乙', maxFloor: 33, gold: 88000, diamond: 12 }),
    p101_race: seedProfile('p101_race', { name: '老玩家丙', maxFloor: 25, gold: 5000, diamond: 3 }),
    /* p103：认领迁移不能覆盖老档案昵称 / 角色 / 构筑 / 背包 */
    p101_nick: seedProfile('p101_nick', {
      name: '老玩家丁', hero: 'sheng', maxFloor: 28, gold: 66000, diamond: 5,
      build: { marker: 'old-build' }, inv: {
        v: 1, seq: 2, items: {
          'old-1': { uid: 'old-1', tplId: 1001, enh: 0, stats: null, affixes: [], slot: 'weapon', at: 1 }
        }
      }
    })
  }));
  fs.writeFileSync(path.join(DATA, 'auth.json'), JSON.stringify({
    v: 1, accounts: {}, links: { p79live: 'u' + 'a'.repeat(24) }, rebinds: {}
  }));

  const server = await startServer();
  const clients = [];
  try {
    /* ---------- P0-1：p99 攻击场景，只知道内部 pid ---------- */
    const A1 = await connect('203.0.113.7', 'dev-attacker-1');
    clients.push(A1);
    A1.pid = 'p79live';
    A1.hello({ pid: 'p79live', name: victim.name, hero: victim.hero, maxFloor: victim.maxFloor, gold: 100, diamond: 0, items: [{ uid: 's1-x', tplId: 1001 }] });
    const e1 = await A1.wait('helloErr');
    eq(e1.code, 'E_AUTH_CLAIM_FAILED', '带伪造存档的攻击者被拒绝');
    eq(A1.frames.filter(x => x.t === 'hello').length, 0, '攻击者拿不到 hello 档案');
    ok(JSON.stringify(e1).indexOf('199700') < 0, 'helloErr 不回显档案资产');

    const A2 = await connect('203.0.113.8', 'dev-attacker-2');
    clients.push(A2);
    A2.hello({ pid: 'p79live', card: false });
    const e2 = await A2.wait('helloErr');
    eq(e2.code, 'E_AUTH_CLAIM_REQUIRED', '不带任何证明的 pid 认领被拒绝（明确错误码）');

    /* 钱包 / 昵称 / 层数都猜对，但背包只有 uid 顺序号、模板对不上：仍失败 */
    const A2b = await connect('203.0.113.11', 'dev-attacker-2b');
    clients.push(A2b);
    A2b.hello({
      pid: 'p79live', name: victim.name, hero: victim.hero, maxFloor: victim.maxFloor,
      gold: victim.gold, diamond: victim.diamond,
      items: [{ uid: 's7-aa', tplId: 9999 }, { uid: 's8-bb', tplId: 9999 }]
    });
    const e2b = await A2b.wait('helloErr');
    eq(e2b.code, 'E_AUTH_CLAIM_FAILED', '枚举 uid 但模板不符仍被拒绝');
    A2b.close();

    await sleep(500);
    const profAfterAttack = readJSON('profiles.json').p79live;
    eq(profAfterAttack.gold, 199700, '攻击后受害者金币未变化');
    eq(profAfterAttack.inv.items['s7-aa'].uid, 's7-aa', '攻击后受害者装备账本未变化');
    const authAfterAttack = readJSON('auth.json');
    ok(!authAfterAttack.accounts.p79live, '攻击者没有为受害者建档');

    /* ---------- P0-2：合法老玩家用本地存档证明认领 ---------- */
    const V = await connect('198.51.100.9', 'dev-victim-legit');
    clients.push(V);
    V.hello({ pid: 'p79live', name: victim.name, hero: victim.hero, maxFloor: victim.maxFloor, gold: victim.gold, diamond: victim.diamond, items: proofItems });
    const vh = await V.wait('hello');
    eq(vh.pid, 'p79live', '合法老玩家恢复原档案');
    eq(vh.claimed, true, 'hello 标记本次为老档案迁移');
    ok(!!vh.token && vh.token.length >= 32, '认领成功下发新令牌');
    ok(!!vh.profile && Number(vh.profile.gold) === 199700, '档案钱包余额原样保留');
    const victimToken = vh.token;

    const authAfterClaim = readJSON('auth.json');
    ok(!!authAfterClaim.accounts.p79live, '认领成功后建立账号记录');
    eq(authAfterClaim.accounts.p79live.claimedVia, 'local_save_proof', '账号记录标明认领方式');
    ok(Number(authAfterClaim.accounts.p79live.claimedAt) > 0, '账号记录带认领时间');
    ok((authAfterClaim.accounts.p79live.sources || []).every(x => /^d:/.test(x)), '认领后可信来源为设备指纹');

    const T1 = await connect('198.51.100.9', 'dev-victim-legit');
    clients.push(T1);
    T1.hello({ pid: 'p79live', token: victimToken, name: victim.name, hero: victim.hero, maxFloor: victim.maxFloor });
    const th = await T1.wait('hello');
    eq(th.pid, 'p79live', '认领后的令牌可正常登录');
    T1.close();
    V.close();
    await sleep(400);

    /* ---------- P0-3：已认领档案再被陌生设备无 token 抢占 → p96 逻辑拒绝 ---------- */
    const A3 = await connect('203.0.113.9', 'dev-attacker-3');
    clients.push(A3);
    A3.hello({ pid: 'p79live', name: victim.name, hero: victim.hero, maxFloor: victim.maxFloor, gold: victim.gold, diamond: victim.diamond, items: proofItems });
    const e3 = await A3.wait('helloErr');
    eq(e3.code, 'E_AUTH', '已绑定档案不再接受无 token 认领');
    A3.close();

    /* ---------- P0-4：管理员迁移码（任意浏览器 / 新 pid 都能恢复到同一档案） ---------- */
    const st0 = await admin('GET', '/admin/migrate?pid=p101_code');
    eq(st0.status, 200, '管理员可查询迁移状态');
    eq(st0.body.bound, false, 'p101_code 认领前未绑定');
    eq(st0.body.legacy, true, 'p101_code 被识别为老档案');
    ok(!!st0.body.profile && st0.body.profile.gold === 88000, '状态摘要含档案余额（仅管理员）');

    const issued = await admin('POST', '/admin/migrate', { pid: 'p101_code', ttlHours: 2 });
    eq(issued.status, 200, '管理员发放迁移码成功');
    ok(/^[2-9A-HJ-NP-Z]{4}(-[2-9A-HJ-NP-Z]{4}){3}$/.test(issued.body.code || ''), '迁移码格式正确');
    const code = issued.body.code;
    ok(!!issued.body.claimPath && issued.body.claimPath.indexOf('?claim=') === 1, '返回可直接下发的迁移链接');

    const C1 = await connect('198.51.100.30', 'dev-code-browser');
    clients.push(C1);
    C1.hello({ pid: 'p101_brand_new', claimCode: code, name: '老玩家乙' });
    const ch = await C1.wait('hello');
    eq(ch.pid, 'p101_code', '迁移码把新 pid 的浏览器恢复到原档案');
    eq(ch.claimed, true, '迁移码认领同样标记 claimed');

    const C2 = await connect('198.51.100.31', 'dev-code-replay');
    clients.push(C2);
    C2.hello({ pid: 'p101_brand_new', claimCode: code });
    const eReplay = await C2.wait('helloErr');
    eq(eReplay.code, 'E_AUTH_CLAIM_CODE', '迁移码单次有效，重放失败');
    C2.close();
    C1.close();
    await sleep(300);

    /* ---------- p104：普通令牌登录不得用客户端临时昵称覆盖档案昵称 ----------
       四步复现：认领 → 刷新 ×2 → 新设备令牌重连 → 无存档设备重连。
       每一步客户端都上报本地临时昵称，档案昵称必须始终为「老玩家乙」。 */
    const codeProf = () => readJSON('profiles.json').p101_code;
    const codeToken = ch.token;
    ok(!!codeToken && codeToken.length >= 32, 'p104：认领后拿到档案令牌');
    eq(ch.profile && ch.profile.name, '老玩家乙', 'p104 第 1 步：认领下发档案原昵称');
    eq(codeProf().name, '老玩家乙', 'p104 第 1 步：认领后 profiles.json 昵称为「老玩家乙」');
    const tokenHello = async (xff, device, tempName, withCard) => {
      const c = await connect(xff, device);
      clients.push(c);
      const opts = { pid: 'p101_code', token: codeToken, name: tempName, hero: 'wu', maxFloor: 1 };
      if (withCard === false) opts.card = false;
      c.hello(opts);
      const h = await c.wait('hello');
      c.close();
      await sleep(350);
      return h;
    };
    const p104r1 = await tokenHello('198.51.100.30', 'dev-code-browser', '新设备');
    eq(p104r1.profile && p104r1.profile.name, '老玩家乙', 'p104 第 2 步（刷新 1）：下发昵称仍为「老玩家乙」');
    eq(codeProf().name, '老玩家乙', 'p104 第 2 步（刷新 1）：profiles.json 昵称未被改写');
    const p104r2 = await tokenHello('198.51.100.30', 'dev-code-browser', '新设备');
    eq(p104r2.profile && p104r2.profile.name, '老玩家乙', 'p104 第 2 步（刷新 2）：下发昵称仍为「老玩家乙」');
    eq(codeProf().name, '老玩家乙', 'p104 第 2 步（刷新 2）：profiles.json 昵称未被改写');
    const p104r3 = await tokenHello('192.0.2.88', 'dev-p104-other-device', '新设备');
    eq(p104r3.profile && p104r3.profile.name, '老玩家乙', 'p104 第 3 步（新设备令牌重连）：下发昵称仍为「老玩家乙」');
    eq(codeProf().name, '老玩家乙', 'p104 第 3 步（新设备令牌重连）：profiles.json 昵称未被改写');
    const p104r4 = await tokenHello('192.0.2.89', 'dev-p104-no-save', '游侠ODE', false);
    eq(p104r4.profile && p104r4.profile.name, '老玩家乙', 'p104 第 4 步（无存档设备重连）：下发昵称仍为「老玩家乙」');
    eq(codeProf().name, '老玩家乙', 'p104 第 4 步（无存档设备重连）：profiles.json 昵称未被改写');
    eq(Number(codeProf().gold), 88000, 'p104：昵称修复不影响档案金币');

    /* ---------- p103 A5：发码 → 认领 → 刷新 → 再刷新 → 换浏览器 ---------- */
    const nickCode = await admin('POST', '/admin/migrate', { pid: 'p101_nick' });
    eq(nickCode.status, 200, 'p103：可给未绑定老档案发迁移码');
    const NB = await connect('198.51.100.60', 'dev-p103-newbie');
    clients.push(NB);
    NB.hello({
      pid: 'pnewbie999', claimCode: nickCode.body.code, name: '临时新号',
      hero: 'wu', maxFloor: 1, gold: 0, diamond: 0, items: [{ uid: 'tmp-9', tplId: 1001 }]
    });
    const nickHello = await NB.wait('hello');
    eq(nickHello.pid, 'p101_nick', 'p103：认领后服务端返回档案真实 pid');
    eq(nickHello.claimed, true, 'p103：迁移码认领标记 claimed');
    ok(!!nickHello.token && nickHello.token.length >= 32, 'p103：认领成功下发档案令牌');
    ok(!nickHello.profile || (nickHello.profile.name === '老玩家丁' && Number(nickHello.profile.gold) === 66000 && nickHello.profile.hero === 'sheng'),
      'p103：认领后下发档案原昵称 / 金币 / 角色');
    eq(Number(nickHello.level), 12, 'p103：认领后等级为档案原值');
    const nickToken = nickHello.token;
    NB.close();
    await sleep(400);
    const nickProf = readJSON('profiles.json').p101_nick;
    eq(nickProf.name, '老玩家丁', 'p103：临时昵称不会覆盖老档案昵称');
    eq(nickProf.gold, 66000, 'p103：认领不改动老档案金币');
    eq(nickProf.hero, 'sheng', 'p103：新浏览器角色不会覆盖老档案角色');
    eq(nickProf.build && nickProf.build.marker, 'old-build', 'p103：新浏览器构筑不会覆盖老档案构筑');
    ok(!nickProf.inv.items['tmp-9'], 'p103：新浏览器临时装备不会并入老档案背包');
    ok(!readJSON('auth.json').accounts.pnewbie999, 'p103：临时 pid 不会被建档');

    /* 刷新：客户端已切到真实 pid + 令牌 */
    const R1n = await connect('198.51.100.60', 'dev-p103-newbie');
    clients.push(R1n);
    R1n.hello({ pid: 'p101_nick', token: nickToken, name: '老玩家丁', hero: 'sheng', maxFloor: 28 });
    const rh1 = await R1n.wait('hello');
    eq(rh1.pid, 'p101_nick', 'p103：刷新后仍连回同一档案');
    ok(rh1.profile && rh1.profile.name === '老玩家丁' && Number(rh1.profile.gold) === 66000, 'p103：刷新后资产与昵称保持原值');
    eq(Number(rh1.level), 12, 'p103：刷新后等级仍为 12');
    R1n.close();
    await sleep(400);

    /* 再刷新 */
    const R2n = await connect('198.51.100.60', 'dev-p103-newbie');
    clients.push(R2n);
    R2n.hello({ pid: 'p101_nick', token: nickToken, name: '老玩家丁', hero: 'sheng', maxFloor: 28 });
    const rh2 = await R2n.wait('hello');
    eq(rh2.pid, 'p101_nick', 'p103：二次刷新仍连回同一档案');
    ok(rh2.profile && Number(rh2.profile.gold) === 66000, 'p103：二次刷新资产仍为原值');
    eq(Number(rh2.level), 12, 'p103：二次刷新后等级仍为 12');
    R2n.close();
    await sleep(400);

    /* 换浏览器：同 pid + 令牌在另一台设备/出口登录 */
    const NB2 = await connect('192.0.2.103', 'dev-p103-other-browser');
    clients.push(NB2);
    NB2.hello({ pid: 'p101_nick', token: nickToken, name: '老玩家丁', hero: 'sheng', maxFloor: 28 });
    const bh = await NB2.wait('hello');
    eq(bh.pid, 'p101_nick', 'p103：换浏览器后仍可重连同一档案');
    ok(bh.profile && bh.profile.name === '老玩家丁' && Number(bh.profile.gold) === 66000, 'p103：换浏览器后昵称与资产保持原值');
    eq(Number(bh.level), 12, 'p103：换浏览器后等级仍为 12');
    NB2.close();
    await sleep(300);
    eq(readJSON('profiles.json').p101_nick.name, '老玩家丁', 'p103：全链路结束后老档案昵称仍未被改写');

    /* ---------- P0-5：并发认领同一档案只能成功一个 ---------- */
    const R1 = await connect('198.51.100.41', 'dev-race-1');
    const R2 = await connect('198.51.100.42', 'dev-race-2');
    clients.push(R1, R2);
    R1.hello({ pid: 'p101_race', name: '老玩家丙', hero: 'sheng', maxFloor: 25, gold: 5000, diamond: 3, items: proofItems });
    R2.hello({ pid: 'p101_race', name: '老玩家丙', hero: 'sheng', maxFloor: 25, gold: 5000, diamond: 3, items: proofItems });
    await sleep(1500);
    const raceSuccess = [R1, R2].filter(c => c.frames.some(m => m.t === 'hello')).length;
    eq(raceSuccess, 1, '并发认领只有一个拿到 hello');
    const raceErr = [R1, R2].filter(c => c.frames.some(m => m.t === 'helloErr')).length;
    eq(raceErr, 1, '另一个并发认领被明确拒绝');
    R1.close(); R2.close();
    await sleep(300);

    /* ---------- P0-6：新账号流程不受影响 ---------- */
    const N1 = await connect('198.51.100.50', 'dev-newbie');
    clients.push(N1);
    N1.hello({ pid: 'p101_fresh_player', name: '新玩家', maxFloor: 1, gold: 200, diamond: 10 });
    const nh = await N1.wait('hello');
    eq(nh.pid, 'p101_fresh_player', '新账号正常建档');
    ok(!nh.claimed, '新账号不触发认领标记');
    ok(!!nh.token, '新账号拿到令牌');
    N1.close();

    /* ---------- P1：XFF 真实 IP 配额 ---------- */
    /* 两台不同公网 IP 的客户端各建一个账号（同一次首次绑定） */
    const P1 = await connect('203.0.113.10', 'dev-ip-a');
    const P2 = await connect('198.51.100.20', 'dev-ip-b');
    clients.push(P1, P2);
    P1.hello({ pid: 'p101_ip_a', name: '玩家A', maxFloor: 5, gold: 300, diamond: 1 });
    P2.hello({ pid: 'p101_ip_b', name: '玩家B', maxFloor: 5, gold: 300, diamond: 1 });
    const ha = await P1.wait('hello');
    const hb = await P2.wait('hello');
    ok(!!ha.token && !!hb.token, '两台公网 IP 客户端首次绑定成功');
    P1.close(); P2.close();
    await sleep(400);

    /* 各自在同设备、无 token 下重绑：旧实现会因 127.0.0.1 全局额度只允许第一个 */
    const R1b = await connect('203.0.113.10', 'dev-ip-a');
    clients.push(R1b);
    R1b.hello({ pid: 'p101_ip_a', name: '玩家A', maxFloor: 5 });
    const rb1 = await R1b.wait('hello');
    ok(!!rb1.token, 'IP A 的合法重绑成功');

    const R2b = await connect('198.51.100.20', 'dev-ip-b');
    clients.push(R2b);
    R2b.hello({ pid: 'p101_ip_b', name: '玩家B', maxFloor: 5 });
    const rb2 = await R2b.wait('hello');
    ok(!!rb2.token && rb2.token !== hb.token, 'IP B 的合法重绑同样成功（配额不再全服共享）');
    R2b.close();
    await sleep(300);

    /* 同一真实 IP 24h 内第二次重绑仍被限额 */
    R1b.close();
    await sleep(300);
    const R1c = await connect('203.0.113.10', 'dev-ip-a');
    clients.push(R1c);
    R1c.hello({ pid: 'p101_ip_a', name: '玩家A', maxFloor: 5 });
    const eQuota = await R1c.wait('helloErr');
    eq(eQuota.code, 'E_AUTH_REBIND_LIMIT', '同一真实 IP 第二次重绑被限额');
    R1c.close();

    /* 设备维度来源校验保持：换 IP 但换设备依然拒绝 */
    const P3 = await connect('203.0.113.30', 'dev-ip-c');
    clients.push(P3);
    P3.hello({ pid: 'p101_ip_c', name: '玩家C', maxFloor: 4, gold: 200, diamond: 0 });
    await P3.wait('hello');
    P3.close();
    await sleep(300);
    const BadDev = await connect('203.0.113.31', 'dev-ip-c-other');
    clients.push(BadDev);
    BadDev.hello({ pid: 'p101_ip_c', name: '玩家C', maxFloor: 4 });
    const eDev = await BadDev.wait('helloErr');
    eq(eDev.code, 'E_AUTH', '换设备的重绑仍被来源指纹拒绝');
    BadDev.close();

    /* 管理员迁移码 = 已绑定账号的恢复路径（设备/令牌全丢也能救回） */
    await sleep(300);
    const rec = await admin('POST', '/admin/migrate', { pid: 'p101_ip_c' });
    eq(rec.status, 200, '已绑定账号可发放恢复迁移码');
    const Recover = await connect('192.0.2.77', 'dev-ip-c-recovered');
    clients.push(Recover);
    Recover.hello({ pid: 'p101_recovered_browser', claimCode: rec.body.code });
    const rh = await Recover.wait('hello');
    eq(rh.pid, 'p101_ip_c', '迁移码恢复已绑定账号成功');
    eq(rh.claimed, true, '恢复路径标记 claimed');
    Recover.close();

    /* 在线时不允许发码抢占 */
    await sleep(300);
    const Online = await connect('203.0.113.40', 'dev-ip-online');
    clients.push(Online);
    Online.hello({ pid: 'p101_ip_online', name: '在线玩家', maxFloor: 3, gold: 200, diamond: 0 });
    await Online.wait('hello');
    const onlineIssue = await admin('POST', '/admin/migrate', { pid: 'p101_ip_online' });
    eq(onlineIssue.status, 409, '在线账号拒绝发放迁移码');
    eq(onlineIssue.body.code, 'E_AUTH_ONLINE', '在线拒绝码为 E_AUTH_ONLINE');
    Online.close();

    /* 已发放的迁移码也不能顶掉在线会话 */
    await sleep(300);
    const CL0 = await connect('203.0.113.50', 'dev-code-live');
    clients.push(CL0);
    CL0.hello({ pid: 'p101_live_code', name: '在线码玩家', maxFloor: 3, gold: 200, diamond: 0 });
    const clh = await CL0.wait('hello');
    CL0.close();
    await sleep(300);
    const liveCode = await admin('POST', '/admin/migrate', { pid: 'p101_live_code' });
    eq(liveCode.status, 200, '离线账号可发放迁移码');
    const Holder = await connect('203.0.113.51', 'dev-code-live');
    clients.push(Holder);
    Holder.hello({ pid: 'p101_live_code', token: clh.token });
    await Holder.wait('hello');
    const Hijack = await connect('203.0.113.52', 'dev-code-hijack');
    clients.push(Hijack);
    Hijack.hello({ pid: 'p101_live_code', claimCode: liveCode.body.code });
    const eLive = await Hijack.wait('helloErr');
    eq(eLive.code, 'E_AUTH', '迁移码无法顶掉在线会话');
    Hijack.close();
    Holder.close();

    /* 管理入口鉴权 */
    const noTok = await new Promise((resolve, reject) => {
      const req = http.request({ host: HOST, port: PORT, path: '/admin/migrate?pid=p101_code', method: 'GET' }, (res) => {
        res.resume(); res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject); req.end();
    });
    eq(noTok, 401, '缺少管理员令牌返回 401');

    /* ---------- 审计落盘 ---------- */
    await sleep(1800);
    const rows = auditRows();
    const whys = new Set(rows.map(r => r.why));
    ok(whys.has('local_save_proof'), '审计包含合法认领 local_save_proof');
    ok(whys.has('claim_wallet_mismatch'), '审计包含伪造钱包认领失败');
    ok(whys.has('claim_item_mismatch'), '审计包含 uid 模板不符的认领失败');
    ok(whys.has('claim_proof_missing'), '审计包含无证明认领');
    ok(whys.has('migration_code'), '审计包含迁移码认领');
    ok(whys.has('claim_code_invalid'), '审计包含迁移码重放失败');
    ok(whys.has('claim_code_live'), '审计包含在线账号发码/认领拦截');
    ok(whys.has('rebind_source_mismatch'), '审计包含设备来源不匹配');
    const claimRow = rows.find(r => r.action === 'auth_claim' && r.owner === 'p79live');
    ok(!!claimRow && claimRow.ip === '198.51.100.9' && /^d:/.test(claimRow.fp || ''), '认领成功审计含真实 IP 与设备指纹');
    const ipRow = rows.find(r => r.action === 'auth_rebind' && r.owner === 'p101_ip_a');
    ok(!!ipRow && ipRow.ip === '203.0.113.10', '重绑审计使用 X-Forwarded-For 真实 IP');

    /* 令牌原文不落盘 */
    const authFile = readJSON('auth.json');
    ok(JSON.stringify(authFile).indexOf(victimToken) < 0, 'auth.json 不保存令牌原文');
    ok(!authFile.claimCodes || !Object.keys(authFile.claimCodes).some(k => JSON.stringify(authFile.claimCodes[k]).indexOf(code) >= 0),
      'auth.json 不保存迁移码原文');

    /* ---------- QM_TRUST_PROXY 规则单测 ---------- */
    const clientip = require('../clientip');
    const req = (xff, peer) => ({ headers: xff ? { 'x-forwarded-for': xff } : {}, socket: { remoteAddress: peer || '127.0.0.1' } });
    eq(clientip.clientIp(req('203.0.113.5, 127.0.0.1', '127.0.0.1'), { QM_TRUST_PROXY: '' }), '203.0.113.5',
      '默认模式（本机反代）取 XFF 最左非私有地址');
    eq(clientip.clientIp(req('10.0.0.4, 127.0.0.1', '127.0.0.1'), { QM_TRUST_PROXY: '' }), '10.0.0.4',
      'XFF 全为私有地址时退回最左一项');
    eq(clientip.clientIp(req('203.0.113.5', '127.0.0.1'), { QM_TRUST_PROXY: '0' }), '127.0.0.1',
      'QM_TRUST_PROXY=0 时忽略代理头');
    eq(clientip.clientIp(req('203.0.113.5', '8.8.8.8'), { QM_TRUST_PROXY: '' }), '8.8.8.8',
      '非反代直连（公网对端）不采信代理头');
    eq(clientip.clientIp(req('203.0.113.5', '8.8.8.8'), { QM_TRUST_PROXY: '1' }), '203.0.113.5',
      'QM_TRUST_PROXY=1 时无条件采信代理头');
    eq(clientip.clientIp(req('203.0.113.5', '10.1.2.3'), { QM_TRUST_PROXY: '10.0.0.0/8' }), '203.0.113.5',
      'QM_TRUST_PROXY 支持 CIDR 白名单');
    eq(clientip.clientIp(req('203.0.113.5', '8.8.8.8'), { QM_TRUST_PROXY: '10.0.0.0/8' }), '8.8.8.8',
      '对端不在白名单时忽略代理头');
    ok(clientip.isPrivate('192.168.1.1') && clientip.isPrivate('::1') && !clientip.isPrivate('198.51.100.20'),
      '私有地址判定覆盖 IPv4 内网与 IPv6 回环');

    /* ---------- p103：客户端认领后必须切到真实 pid / 令牌 / 老昵称 ---------- */
    const mpSrc = fs.readFileSync(path.join(ROOT, 'game', 'js', 'mp.js'), 'utf8');
    const helloStart = mpSrc.indexOf("Net.on('hello'");
    const helloBlock = mpSrc.slice(helloStart, mpSrc.indexOf("Net.on('room'", helloStart));
    ok(/String\(m\.pid\) !== String\(MP\.pid\)[\s\S]{0,120}MP\.saveIdentity\(\)/.test(helloBlock), 'p103：内存 pid 切换后立即写回本地身份');
    ok(/MP\.saveIdentity\(\)[\s\S]{0,400}MP\.saveToken/.test(helloBlock), 'p103：先切 pid 再保存令牌，本地存储不再保留临时 pid');
    ok(/m\.profile && m\.profile\.name[\s\S]{0,320}S\.name = MP\.name/.test(helloBlock), 'p104：服务端档案昵称写回本机存档');
    ok(!/m\.claimed && m\.profile/.test(helloBlock), 'p104：普通令牌登录同样同步档案昵称（不再只在认领时同步）');
    const serverSrc = fs.readFileSync(path.join(ROOT, 'mp', 'server.js'), 'utf8');
    ok(/const claiming = !!ar\.claimed/.test(serverSrc), 'p103：服务端 hello 区分认领路径');
    ok(/const keepName = !!oldName/.test(serverSrc), 'p104：档案已有昵称时任何登录都不写入客户端临时昵称');
    ok(/!claiming && msg\.card\) inventory\.importCard/.test(serverSrc), 'p103：认领时不合并新浏览器临时背包');
    ok(/claiming \? \{ imported: false \}/.test(serverSrc), 'p103：认领时不导入新浏览器钱包');

    console.log('p101-auth-claim.test PASS · assertions=' + n);
  } finally {
    for (const c of clients) { try { c.close(); } catch (e) {} }
    try { server.kill('SIGKILL'); } catch (e) {}
  }
  process.exit(0);
})().catch((e) => {
  console.error(e && e.stack || e);
  process.exit(1);
});
