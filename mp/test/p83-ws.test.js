/* p83：真实 WebSocket 集成自测（node mp/test/p83-ws.test.js）
   1) 两个账号：摆摊 -> 上架装备/药水 -> 另一账号购买 -> 钱包 5% 税 / 新 uid / loot
   2) 竞技场 1v1：第三账号观战 -> 延迟帧 -> 只读拒绝 -> 断线重连 -> 结算退出
   3) 队伍 PK（KOF 串行 1v1）：观战者接入 -> 延迟帧 -> 只读拒绝 -> 结算
   需要 Node 18+（全局 WebSocket）；服务端兼容 Node 14 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PORT = 19000 + Math.floor(Math.random() * 500);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p83ws-'));
const ROOT = path.join(__dirname, '..', '..');
const URL = 'ws://127.0.0.1:' + PORT + '/ws';
const DELAY = 3000;
let assertions = 0;
function eq(a, b, label) { assertions++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { assertions++; assert.ok(v, label); }

class C {
  constructor(pid, name, gold, card) {
    this.pid = pid; this.name = name; this.gold = gold || 0; this.card = card || {};
    this.q = []; this.waiters = []; this.closed = false;
  }
  async connect() {
    this.ws = new WebSocket(URL);
    await new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error('ws connect timeout ' + this.pid)), 8000);
      this.ws.onopen = () => { clearTimeout(timer); res(); };
      this.ws.onerror = (e) => { clearTimeout(timer); rej(new Error('ws error ' + this.pid)); };
    });
    this.ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      this.q.push(m);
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
  send(o) { this.ws.send(JSON.stringify(o)); }
  wait(type, pred, ms) {
    for (let i = 0; i < this.q.length; i++) {
      const m = this.q[i];
      if (m.t === type && (!pred || pred(m))) { this.q.splice(i, 1); return Promise.resolve(m); }
    }
    return new Promise((res, rej) => {
      const w = { type, pred, res };
      w.timer = setTimeout(() => {
        const idx = this.waiters.indexOf(w);
        if (idx >= 0) this.waiters.splice(idx, 1);
        rej(new Error(this.pid + ' wait ' + type + ' timeout（收到：' + this.q.slice(-6).map(x => x.t).join(',') + '）'));
      }, ms || 8000);
      this.waiters.push(w);
    });
  }
  async hello(pid, name, hero, gold, card, maxFloor) {
    this.pid = pid || this.pid; this.name = name || this.name;
    const c = Object.assign({
      level: 20, exp: 0, maxFloor: maxFloor || 60, hp: 1000, hpMax: 1000, power: 1000, skillPower: 0,
      gold: gold == null ? this.gold : gold, diamond: 0, bagCount: 0, uids: [], equippedUids: [], gear: [], items: [],
      talents: { atk: 0, def: 0, hp: 0 }
    }, card || this.card || {});
    this.send({ t: 'hello', pid: this.pid, name: this.name, hero: hero || 'sheng', mode: 'click', maxFloor: maxFloor || 60, build: {}, card: c });
    const hello = await this.wait('hello');
    eq(hello.pid, this.pid, this.pid + ' 登录');
    return hello;
  }
  async enterArena() {
    this.send({ t: 'enterFloor', floor: 1, mode: 'arena' });
    const m = await this.wait('layout', x => x && x.mode === 'arena', 10000);
    ok(m.layout, this.pid + ' 进入竞技场地图');
    return m;
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

function startServer() {
  return new Promise((resolve, reject) => {
    const out = [];
    const child = spawn(process.execPath, [path.join(ROOT, 'mp', 'server.js')], {
      env: Object.assign({}, process.env, {
        QM_PORT: String(PORT), QM_HOST: '127.0.0.1', QM_DATA_DIR: DATA,
        QM_GAME_DATA: path.join(ROOT, 'game', 'data'),
        QM_STALL_MIN_LEVEL: '1', QM_SPEC_DELAY: String(DELAY), QM_ADMIN_TOKEN: ''
      }),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const onData = (b) => {
      const s = String(b);
      out.push(s);
      if (s.indexOf('联机服务启动') >= 0) resolve({ child, out });
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', (b) => out.push(String(b)));
    child.on('exit', (code) => reject(new Error('server exited ' + code + '\n' + out.join('').slice(-3000))));
    setTimeout(() => reject(new Error('server start timeout\n' + out.join('').slice(-3000))), 20000);
  });
}

function withTimeout(p, ms, label) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout ' + label)), ms))]);
}

(async function main() {
  const srv = await startServer();
  const clients = [];
  try {
    /* ---------- 准备 4 个账号（含装备与金币） ---------- */
    const eqStats = { hp: 21, atkMin: 11, atkMax: 16, defMin: 1, defMax: 1, spd: 0, crit: 0, luk: 0 };
    const sCard = {
      bagCount: 1, uids: [800001], items: [{ uid: 800001, tplId: 0, name: '尘铁（武器）', rarity: 0, enh: 0, stats: eqStats, affixes: [] }]
    };
    const s = await new C('p83_s', '摊主甲', 0, sCard).connect();
    const b = await new C('p83_b', '买家乙', 100000).connect();
    const c = await new C('p83_c', '队长丙', 1000).connect();
    const d = await new C('p83_d', '队员丁', 1000).connect();
    const v = await new C('p83_v', '观战者', 0).connect();
    clients.push(s, b, c, d, v);
    const sH = await s.hello('p83_s', '摊主甲', 'sheng', 0, sCard);
    const bH = await b.hello('p83_b', '买家乙', 'jin', 100000);
    const cH = await c.hello('p83_c', '队长丙', 'lin', 1000);
    const dH = await d.hello('p83_d', '队员丁', 'sheng', 1000);
    await v.hello('p83_v', '观战者', 'sheng', 0);
    /* p93：跨玩家寻址统一用服务端下发的 publicId */
    s.pub = sH.publicId; b.pub = bH.publicId; c.pub = cH.publicId; d.pub = dH.publicId;
    for (const x of [s, b, c, d, v]) await x.enterArena();

    /* 自动拒绝 AI / 其他真人挑战，避免干扰测试 */
    const autoReject = (cl) => (async () => {
      for (;;) {
        const m = await cl.wait('arenaAsk', null, 30000);
        cl.send({ t: 'arenaAnswer', fromPid: m.fromPid, ok: false });
      }
    })().catch(() => {});
    autoReject(s); autoReject(b); autoReject(c); autoReject(d); autoReject(v);

    /* ---------- 1. 摆摊：开业 / 上架 / 浏览 / 购买 / 税 / 新 uid ---------- */
    s.send({ t: 'stallOpen', reqId: 'o1', name: '测试摊位', durationMin: 15, stacks: { 'potion:1': 5 } });
    let ack = await s.wait('stallAck', m => m.reqId === 'o1');
    ok(ack.ok && ack.stall && ack.stall.status === 'open', '摊位开业');
    const stallId = ack.stall.id;
    eq(ack.stall.x >= 0 && ack.stall.y >= 0, true, '摊位有地图坐标');

    s.send({ t: 'stallAdd', reqId: 'a1', stallId: stallId, kind: 'equip', uid: 800001, price: 400 });
    ack = await s.wait('stallAck', m => m.reqId === 'a1');
    ok(ack.ok && ack.entry && ack.entry.kind === 'equip', '装备上架');
    const equipEntry = ack.entry.id;
    s.send({ t: 'stallAdd', reqId: 'a2', stallId: stallId, kind: 'potion', itemId: 1, count: 2, price: 300 });
    ack = await s.wait('stallAck', m => m.reqId === 'a2');
    ok(ack.ok && ack.entry && ack.entry.kind === 'potion', '药水上架');
    const potionEntry = ack.entry.id;

    b.send({ t: 'stallBrowse', reqId: 'br1', page: 1 });
    const browse = await b.wait('stallBrowse', m => m.reqId === 'br1');
    eq(browse.total, 2, '浏览到 2 件商品');

    b.send({ t: 'stallBuy', reqId: 'buy1', stallId: stallId, itemId: equipEntry });
    let back = await b.wait('stallBuyAck', m => m.reqId === 'buy1');
    ok(back.ok && back.channel === 'bag', '装备购买成功');
    eq(back.wallet.gold, 99600, '买家扣 400 金币');
    ok(String(back.item.uid) !== '800001', '装备以新 uid 交割');
    eq(back.item.tplId, 0, '交割装备模板一致');

    b.send({ t: 'stallBuy', reqId: 'buy2', stallId: stallId, itemId: potionEntry });
    back = await b.wait('stallBuyAck', m => m.reqId === 'buy2');
    ok(back.ok, '药水购买成功');
    eq(back.wallet.gold, 99300, '买家再扣 300');
    const loot = await b.wait('loot', m => m.from === 'stall');
    eq(loot.items[0].kind, 'potion', '药水通过 loot 下发');
    eq(loot.items[0].count, 2, '药水数量 2');

    const sw = await s.wait('walletState', m => m.gold === 665, 8000);
    eq(sw.gold, 665, '摊主实收 665（400+300 扣 5% 税）');

    /* ---------- 2. 竞技场 1v1 观战 ---------- */
    s.send({ t: 'arenaChallenge', pid: b.pub });
    const ask = await b.wait('arenaAsk', m => m.fromPid === s.pub, 10000);
    ok(ask && ask.fromPid === s.pub, '买家收到 1v1 挑战（publicId 寻址）');
    b.send({ t: 'arenaAnswer', fromPid: s.pub, ok: true });
    const st1 = await s.wait('tbState', m => m.arena === true, 10000);
    const battleId = st1.battle.id;
    ok(!!battleId, '1v1 战斗创建');

    v.send({ t: 'spectateList', reqId: 'sl1' });
    const list = await v.wait('spectateList', m => m.reqId === 'sl1');
    ok(list.rows.some(r => r.battleId === battleId), '战斗列表包含 1v1');
    v.send({ t: 'spectateJoin', reqId: 'sj1', battleId: battleId });
    const start1 = await v.wait('spectateStart', m => m.reqId === 'sj1');
    eq(start1.battleId, battleId, '观战加入 1v1');
    eq(start1.delayMs, DELAY, '观战延迟 3 秒');
    const frame1 = await v.wait('spectateState', m => !m.waiting && m.teamA && m.teamB, 8000);
    ok(frame1.teamA[0] && frame1.teamB[0], '观战收到双方单位');
    ok(frame1.teamA[0].hp >= 0 && frame1.spectators === 1, '观战帧含血量与人数');
    ok(!('gold' in frame1.teamA[0]) && !('stats' in frame1.teamA[0]), '观战帧隐藏金币与精确属性');

    v.send({ t: 'tbAct', action: 'attack' });
    const deny = await v.wait('tbDenied', null, 5000);
    eq(deny.code, 'SPECTATOR_READONLY', '观战者操作被只读拦截');

    /* 断线重连 */
    v.close();
    await new Promise(r => setTimeout(r, 250));
    const v2 = await new C('p83_v', '观战者', 0).connect();
    clients.push(v2);
    v2.send({ t: 'hello', pid: 'p83_v', name: '观战者', hero: 'sheng', mode: 'click', maxFloor: 60, build: {}, card: { level: 20, maxFloor: 60, hp: 1000, hpMax: 1000, gold: 0, diamond: 0, bagCount: 0, uids: [], items: [], gear: [], talents: {} } });
    await v2.wait('hello');
    const resume = await v2.wait('spectateResume', null, 8000);
    eq(resume.battleId, battleId, '断线重连回到同一场观战');
    ok(resume.delayMs === DELAY, '重连仍带延迟窗口');

    s.send({ t: 'tbAct', action: 'forfeit' });
    const end1 = await v2.wait('spectateEnd', m => m.battleId === battleId, 8000);
    eq(end1.kind, 'arena', '1v1 观战收到结算');
    ok(end1.result === 'win' || end1.result === 'draw', '结算含胜负');
    v2.send({ t: 'spectateLeave', battleId: battleId });
    await v2.wait('spectateLeft', null, 4000);

    /* ---------- 3. 队伍 PK（KOF）观战 ---------- */
    s.send({ t: 'teamInvite', pid: b.pub });
    const inv = await b.wait('invite', m => m.fromPid === s.pub, 8000);
    ok(!!inv, '队员乙收到组队邀请');
    b.send({ t: 'teamAccept', fromPid: s.pub });
    await s.wait('team', m => m.team && (m.team.members || []).length >= 2, 8000);

    c.send({ t: 'teamInvite', pid: d.pub });
    await d.wait('invite', m => m.fromPid === c.pub, 8000);
    d.send({ t: 'teamAccept', fromPid: c.pub });
    await c.wait('team', m => m.team && (m.team.members || []).length >= 2, 8000);

    s.send({ t: 'pkChallenge', pid: c.pub });
    const pkAsk = await c.wait('pkAsk', m => m.fromPid === s.pub, 10000);
    ok(!!pkAsk, '对方队长收到队伍 PK 邀请（publicId 寻址）');
    c.send({ t: 'pkAnswer', fromPid: s.pub, ok: true });
    await s.wait('pkStart', null, 10000);
    const st2 = await s.wait('tbState', m => m.arena === true && m.battle && m.battle.id !== battleId, 10000);
    const kofBattleId = st2.battle.id;
    ok(!!kofBattleId, '队伍 PK 首场战斗创建');

    const v3 = v2;
    v3.send({ t: 'spectateJoin', reqId: 'sj2', battleId: kofBattleId });
    const start2 = await v3.wait('spectateStart', m => m.reqId === 'sj2');
    eq(start2.kind, 'arena', '观战加入队伍 PK');
    const frame2 = await v3.wait('spectateState', m => !m.waiting && m.battleId === kofBattleId && m.teamA && m.teamB, 8000);
    ok(frame2.teamA[0] && frame2.teamB[0], '队伍 PK 观战收到双方');
    ok(/队伍 PK/.test(frame2.title || ''), '队伍 PK 观战标题正确');
    /* p99：seq 缺口重同步（真实 WS 链路上请求快照） */
    v3.send({ t: 'spectateSync', reqId: 'ss1', battleId: kofBattleId, seq: Math.max(0, (frame2.seq || 1) - 1) });
    const syncMsg = await v3.wait('spectateState', m => m.reqId === 'ss1' && m.resync, 5000);
    ok(syncMsg && syncMsg.snapshot && syncMsg.teamA && syncMsg.teamB, '观战 seq 重同步返回快照');
    ok(syncMsg.seq === syncMsg.prevSeq, '重同步快照自身对齐 seq');
    eq(syncMsg.protocol, 2, '观战帧协议 v2');
    v3.send({ t: 'tbAct', action: 'attack' });
    const deny2 = await v3.wait('tbDenied', null, 5000);
    eq(deny2.code, 'SPECTATOR_READONLY', '队伍 PK 观战者只读拦截');

    s.send({ t: 'tbAct', action: 'forfeit' });
    const end2 = await v3.wait('spectateEnd', m => m.battleId === kofBattleId, 8000);
    eq(end2.kind, 'arena', '队伍 PK 观战收到结算');
    ok(end2.kof && end2.kof.round >= 1, '结算含 KOF 轮次');
    v3.send({ t: 'spectateLeave', battleId: kofBattleId });

    console.log('p83-ws.test PASS · assertions=' + assertions);
    console.log('  stall=' + stallId + ' 1v1=' + battleId + ' kof=' + kofBattleId);
  } finally {
    for (const c of clients) { try { c.close(); } catch (e) {} }
    try { srv.child.kill('SIGKILL'); } catch (e) {}
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) {}
  }
})().catch((e) => {
  console.error('p83-ws.test FAIL:', e && e.stack || e);
  process.exit(1);
});
