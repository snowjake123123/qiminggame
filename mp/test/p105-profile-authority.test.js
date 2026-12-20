/* p105：服务端档案为准（昵称之外的跨设备覆盖回归）
   - 令牌登录换设备时，客户端临时存档不得覆盖档案里的 hero / build / cardGear
   - inventory.importCard 只在首次建档执行一次，令牌登录 / 换设备 / 刷新都不再导入临时背包
   - 新账号首次建档仍可用客户端本地存档做种子
   - 正常玩法切换角色（heroSet）仍按原有协议生效
   运行：node mp/test/p105-profile-authority.test.js */
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PORT = 20800 + Math.floor(Math.random() * 300);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p105-profile-'));
const ROOT = path.join(__dirname, '..', '..');
const HOST = '127.0.0.1';
let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
/* store 定时落盘 800ms，读取 profiles.json 前固定多等一会儿 */
const FLUSH_WAIT = 1000;

function gearOf(prefix, names) {
  return names.map(function (name, i) {
    return { slot: ['weapon', 'armor', 'helmet', 'shoe', 'necklace', 'ring'][i], uid: prefix + '-g' + i, tplId: i, name: name, rarity: i % 4 };
  });
}
const GEAR_A = gearOf('a', ['甲装一', '甲装二', '甲装三', '甲装四', '甲装五', '甲装六']);
const GEAR_B = gearOf('b', ['乙装一', '乙装二', '乙装三', '乙装四', '乙装五', '乙装六']);
const BUILD_A = { marker: 'build-A', hero: 'jin', talents: { atk: 3, def: 2, hp: 1 }, skills: { levels: { s1: 2 }, slots: ['s1', null, null] } };
const BUILD_B = { marker: 'build-B', hero: 'wu', talents: { atk: 0, def: 0, hp: 9 }, skills: { levels: { s2: 1 }, slots: ['s2', null, null] } };

/* ---------- 极简 WebSocket 客户端 ---------- */
class RawClient {
  constructor(device) {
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
      'User-Agent': 'p105-test'
    };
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
        rej(new Error('wait ' + type + ' timeout（收到：' + this.frames.slice(-8).map(x => x.t).join(',') + '）'));
      }, ms || 8000);
      this.waiters.push(w);
    });
  }
  hello(opts) {
    opts = opts || {};
    const pid = opts.pid || this.pid;
    const gear = Array.isArray(opts.gear) ? opts.gear : [];
    const items = Array.isArray(opts.items) ? opts.items : [];
    const msg = {
      t: 'hello', pid: pid, name: opts.name || '游侠' + String(pid).slice(-3),
      hero: opts.hero || 'sheng', mode: 'click', maxFloor: opts.maxFloor || 1,
      build: opts.build || {}
    };
    if (this.device) msg.deviceId = this.device;
    if (opts.token) msg.token = opts.token;
    msg.card = {
      level: 20, maxFloor: opts.maxFloor || 1, hp: 1000, hpMax: 1000,
      gold: opts.gold == null ? 100 : opts.gold,
      diamond: opts.diamond == null ? 0 : opts.diamond,
      bagCount: items.length,
      uids: items.map(x => x.uid), equippedUids: gear.map(x => x.uid),
      items: items, gear: gear, talents: {}
    };
    this.send(msg);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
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

function connect(device) { return new RawClient(device).connect(); }

function startServer() {
  return new Promise((resolve, reject) => {
    const logs = [];
    const child = spawn(process.execPath, [path.join(ROOT, 'mp', 'server.js')], {
      env: Object.assign({}, process.env, {
        QM_PORT: String(PORT), QM_HOST: HOST, QM_DATA_DIR: DATA,
        QM_GAME_DATA: path.join(ROOT, 'game', 'data'), QM_STALL_MIN_LEVEL: '1',
        QM_TRUST_PROXY: ''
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

function readJSON(name) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8')); } catch (e) { return null; }
}
function prof(pid) { const all = readJSON('profiles.json') || {}; return all[pid] || null; }
function gearNames(list) { return (list || []).map(g => String(g && g.name || '')); }

(async () => {
  const server = await startServer();
  const clients = [];
  try {
    /* ---------- 1. A 设备首次建档：客户端种子生效 ---------- */
    const A = await connect('dev-p105-a');
    clients.push(A);
    A.hello({
      pid: 'p105_a', name: '甲玩家', hero: 'jin', maxFloor: 30, build: BUILD_A,
      items: [{ uid: 'a-1', tplId: 6 }], gear: GEAR_A, gold: 1200
    });
    const ah = await A.wait('hello');
    const aToken = ah.token;
    ok(!!aToken && aToken.length >= 32, 'A 首次建档拿到令牌');
    eq(ah.profile && ah.profile.hero, 'jin', 'A 首次建档角色按客户端种子写入');
    eq(ah.profile && ah.profile.build && ah.profile.build.marker, 'build-A', 'A 首次建档构筑按客户端种子写入');
    eq(gearNames(ah.profile && ah.profile.cardGear).join(','), gearNames(GEAR_A).join(','), 'A 首次建档装备摘要按客户端种子写入');
    await sleep(FLUSH_WAIT);
    const aProf0 = prof('p105_a');
    eq(aProf0.hero, 'jin', '落盘档案角色为甲');
    eq(aProf0.build.marker, 'build-A', '落盘档案构筑为甲');
    eq(aProf0.inv.items['a-1'] && aProf0.inv.items['a-1'].uid, 'a-1', '首次建档导入 A 的临时装备');
    eq(Object.keys(aProf0.inv.items).length, 7, '首次建档导入 1 件背包 + 6 件穿戴（仅此一次）');
    A.close();
    await sleep(350);

    /* ---------- 2. B 设备令牌登录：临时角色 / 构筑 / 装备 / 物品都不得覆盖档案 ---------- */
    const B = await connect('dev-p105-b');
    clients.push(B);
    B.hello({
      pid: 'p105_a', token: aToken, name: '乙设备临时名', hero: 'wu', maxFloor: 1, build: BUILD_B,
      items: [{ uid: 'b-1', tplId: 7 }], gear: GEAR_B, gold: 999999
    });
    const bh = await B.wait('hello');
    eq(bh.pid, 'p105_a', 'B 带令牌登录回到同一档案');
    eq(bh.profile && bh.profile.hero, 'jin', 'B 登录下发档案角色甲（不是临时角色乙）');
    eq(bh.profile && bh.profile.build && bh.profile.build.marker, 'build-A', 'B 登录下发档案构筑甲（不是临时构筑乙）');
    eq(gearNames(bh.profile && bh.profile.cardGear).join(','), gearNames(GEAR_A).join(','), 'B 登录下发档案装备摘要甲');
    eq(bh.profile && bh.profile.name, '甲玩家', 'B 登录不覆盖档案昵称（p104 保持）');
    await sleep(FLUSH_WAIT);
    const aProf1 = prof('p105_a');
    eq(aProf1.hero, 'jin', 'B 登录后落盘档案角色仍为甲');
    eq(aProf1.build.marker, 'build-A', 'B 登录后落盘档案构筑仍为甲');
    eq(gearNames(aProf1.cardGear).join(','), gearNames(GEAR_A).join(','), 'B 登录后落盘装备摘要仍为甲');
    eq(aProf1.inv.items['b-1'], undefined, 'B 的临时物品未被导入档案背包');
    eq(Object.keys(aProf1.inv.items).length, 7, 'B 登录后背包数量无新增（以服务端账本为准）');
    eq(Number(aProf1.gold), 1200, 'B 登录不覆盖档案金币（p49 钱包规则保持）');
    B.close();
    await sleep(350);

    /* ---------- 3. B 刷新一次：仍不覆盖、不重复导入 ---------- */
    const B2 = await connect('dev-p105-b');
    clients.push(B2);
    B2.hello({ pid: 'p105_a', token: aToken, name: '乙设备临时名2', hero: 'wu', maxFloor: 1, build: BUILD_B, items: [{ uid: 'b-2', tplId: 8 }], gear: GEAR_B });
    const b2h = await B2.wait('hello');
    eq(b2h.profile && b2h.profile.hero, 'jin', '刷新后仍下发档案角色甲');
    eq(b2h.profile && b2h.profile.build && b2h.profile.build.marker, 'build-A', '刷新后仍下发档案构筑甲');
    await sleep(FLUSH_WAIT);
    const aProf2 = prof('p105_a');
    eq(aProf2.inv.items['b-2'], undefined, '刷新不导入新的临时物品');
    eq(Object.keys(aProf2.inv.items).length, 7, '刷新后背包数量仍无新增');
    B2.close();
    await sleep(350);

    /* ---------- 4. A 重新登录：B 的临时存档没有污染档案 ---------- */
    const A2 = await connect('dev-p105-a');
    clients.push(A2);
    A2.hello({ pid: 'p105_a', token: aToken, name: '甲玩家', hero: 'wu', maxFloor: 30, build: BUILD_B, items: [{ uid: 'a-2', tplId: 9 }], gear: GEAR_B });
    const a2h = await A2.wait('hello');
    eq(a2h.profile && a2h.profile.hero, 'jin', 'A 重新登录仍是角色甲（未被 B 覆盖）');
    eq(a2h.profile && a2h.profile.build && a2h.profile.build.marker, 'build-A', 'A 重新登录仍是构筑甲');
    await sleep(FLUSH_WAIT);
    eq(Object.keys(prof('p105_a').inv.items).length, 7, 'A 重新登录也不会二次导入临时装备');

    /* ---------- 5. 正常玩法切换角色仍按原协议生效（不一刀切禁写） ---------- */
    A2.send({ t: 'heroSet', hero: 'wu' });
    await sleep(FLUSH_WAIT);
    eq(prof('p105_a').hero, 'wu', 'heroSet 正常协议仍可切换角色');
    A2.close();
    await sleep(350);

    /* ---------- 6. 新账号首次建档仍能正常种子 ---------- */
    const C = await connect('dev-p105-c');
    clients.push(C);
    C.hello({
      pid: 'p105_c', name: '丙玩家', hero: 'li', maxFloor: 5,
      build: { marker: 'build-C', hero: 'li', talents: { atk: 1, def: 1, hp: 1 }, skills: { levels: {}, slots: [] } },
      items: [{ uid: 'c-1', tplId: 0 }], gear: [], gold: 500
    });
    const ch = await C.wait('hello');
    eq(ch.profile && ch.profile.hero, 'li', '新账号首次建档角色种子生效');
    eq(ch.profile && ch.profile.build && ch.profile.build.marker, 'build-C', '新账号首次建档构筑种子生效');
    await sleep(FLUSH_WAIT);
    const cProf = prof('p105_c');
    eq(cProf.inv.items['c-1'] && cProf.inv.items['c-1'].uid, 'c-1', '新账号首次建档导入临时装备');
    eq(Object.keys(cProf.inv.items).length, 1, '新账号首次建档只导入一次');
    C.close();
    await sleep(350);

    const cToken = ch.token;
    const C2 = await connect('dev-p105-c2');
    clients.push(C2);
    C2.hello({ pid: 'p105_c', token: cToken, hero: 'sheng', build: { marker: 'build-C2' }, items: [{ uid: 'c-2', tplId: 1 }], gear: [] });
    const c2h = await C2.wait('hello');
    eq(c2h.profile && c2h.profile.hero, 'li', '新账号换设备登录后角色仍为档案值');
    eq(c2h.profile && c2h.profile.build && c2h.profile.build.marker, 'build-C', '新账号换设备登录后构筑仍为档案值');
    await sleep(FLUSH_WAIT);
    eq(prof('p105_c').inv.items['c-2'], undefined, '新账号换设备登录不再导入新设备临时物品');
    eq(Object.keys(prof('p105_c').inv.items).length, 1, '新账号换设备登录背包无新增');
    C2.close();

    /* ---------- 7. 源码约定：hello 只在首次建档种子，客户端回写档案 ---------- */
    const serverSrc = fs.readFileSync(path.join(ROOT, 'mp', 'server.js'), 'utf8');
    ok(/const firstBuild = !!ar\.created/.test(serverSrc), '服务端 hello 标记首次建档');
    ok(/inventory\.importCard\(pid, msg\.card, \{ seed: firstBuild \}\)/.test(serverSrc), 'importCard 仅首次建档传 seed=true');
    ok(/!claiming && !hasStoredBuild && msg\.build/.test(serverSrc), '已有构筑时忽略客户端构筑');
    ok(/!claiming && !hasStoredGear && msg\.card/.test(serverSrc), '已有装备摘要时忽略客户端摘要');
    const mpSrc = fs.readFileSync(path.join(ROOT, 'game', 'js', 'mp.js'), 'utf8');
    ok(/MP\.applyServerProfile\(m\)/.test(mpSrc), '客户端 hello 后回写档案角色 / 构筑 / 装备摘要');
    ok(/MP\.cardGear = prof\.cardGear\.slice\(0, 6\)/.test(mpSrc), '客户端缓存服务端装备摘要');

    console.log('p105-profile-authority.test PASS · assertions=' + n);
  } finally {
    for (const c of clients) { try { c.close(); } catch (e) {} }
    try { server.kill('SIGKILL'); } catch (e) {}
  }
  process.exit(0);
})().catch((e) => {
  console.error(e && e.stack || e);
  process.exit(1);
});
