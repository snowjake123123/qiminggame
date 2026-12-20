/* p85：竞技场同屏团队战可用性 · 双客户端联机自测（node mp/test/p85-ws.test.js）
   1) 两名真人各带 1–3 个 AI，真实开出 2v2 / 3v3 / 4v4（pkStart + tbState 双端一致）
   2) 队长离线后 AI 队友立即回到自由池，另一名玩家可以重新邀请
   3) 低战力白银段玩家面板仍有 AI 可打，且挑战能真正开战（AI 放宽战力窗口）
   需要 Node 18+（全局 WebSocket）；服务端兼容 Node 14 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PORT = 19500 + Math.floor(Math.random() * 400);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p85ws-'));
const ROOT = path.join(__dirname, '..', '..');
const URL = 'ws://127.0.0.1:' + PORT + '/ws';
const GRACE = 1200;
let assertions = 0;
function eq(a, b, label) { assertions++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { assertions++; assert.ok(v, label); }

class C {
  constructor(pid, name, build, maxFloor) {
    this.pid = pid; this.name = name; this.build = build || {}; this.maxFloor = maxFloor || 33;
    this.q = []; this.waiters = []; this.closed = false; this.team = null;
  }
  async connect() {
    this.ws = new WebSocket(URL);
    await new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error('ws connect timeout ' + this.pid)), 8000);
      this.ws.onopen = () => { clearTimeout(timer); res(); };
      this.ws.onerror = () => { clearTimeout(timer); rej(new Error('ws error ' + this.pid)); };
    });
    this.ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      this.q.push(m);
      if (this.q.length > 800) this.q.splice(0, 200);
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
      const w = { type, pred, res };
      w.timer = setTimeout(() => {
        const idx = this.waiters.indexOf(w);
        if (idx >= 0) this.waiters.splice(idx, 1);
        rej(new Error(this.pid + ' wait ' + type + ' timeout（收到：' + this.q.slice(-8).map(x => x.t).join(',') + '）'));
      }, ms || 8000);
      this.waiters.push(w);
    });
  }
  async login() {
    const payload = () => ({
      t: 'hello', pid: this.pid, token: TOKENS[this.pid] || undefined, name: this.name, hero: 'sheng', mode: 'click',
      maxFloor: this.maxFloor, build: this.build,
      card: { level: 12, maxFloor: this.maxFloor, hp: 1000, hpMax: 1000, gold: 0, diamond: 0, bagCount: 0, uids: [], items: [], gear: [], talents: { atk: 0, def: 0, hp: 0 } }
    });
    this.send(payload());
    let hello = await this.wait('hello');
    /* 首次登录按 maxFloor 迁移等级，再握手一次拿到 Lv12 档案 */
    if (hello.level !== 12) {
      this.send(payload());
      hello = await this.wait('hello');
    }
    this.level = hello.level;
    this.helloPub = hello.publicId;
    return hello;
  }
  async enterArena() {
    this.send({ t: 'enterFloor', floor: 1, mode: 'arena' });
    await this.wait('layout', x => x && x.mode === 'arena', 10000);
    const snap = await this.wait('snap', x => x && (x.players || []).some(p => p.bot), 10000);
    return snap;
  }
  async invite(pid) {
    this.send({ t: 'teamInvite', pid: pid });
    return this.wait('teamInviteResult', x => x && x.pid === pid, 5000);
  }
  close() { try { this.ws.close(); } catch (e) {} this.closed = true; }
}

const TOKENS = {};
function startServer() {
  /* 预置 Lv12 白银账号档案：新账号首次迁移固定为 Lv1，测试需要在服务启动前落档
     p101：这些档案代表已绑定账号，同时落 auth.json 令牌哈希（未绑定老档案不再允许仅凭 pid 认领） */
  const seed = {};
  const accounts = {};
  const ids = [
    'p85_v2_a', 'p85_v2_b', 'p85_v3_a', 'p85_v3_b', 'p85_v4_a', 'p85_v4_b',
    'p85_off_a', 'p85_off_b', 'p85_gear'
  ];
  for (const pid of ids) {
    seed[pid] = {
      id: pid, name: pid.indexOf('gear') >= 0 ? '重装白银' : ('测试' + pid.slice(-4)), hero: 'sheng',
      maxFloor: 40, level: 12, exp: 0, totalExp: 0, levelVersion: 1, starterExpGranted: true,
      gold: 0, diamond: 0, walletVersion: 1, walletImportedAt: Date.now(),
      keys: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 }, keyVersion: 1, keyImportedAt: Date.now(),
      signin: { last: '', streak: 0, cycle: 0, total: 0 }, starterGiftAt: 1, revive: 2
    };
    TOKENS[pid] = 'p85-token-' + pid + '-0123456789abcdef';
    accounts[pid] = {
      publicId: 'u' + crypto.createHash('sha256').update('pub:' + pid).digest('hex').slice(0, 24),
      tokenHash: crypto.createHash('sha256').update(TOKENS[pid]).digest('hex'),
      createdAt: Date.now(), updatedAt: Date.now(), lastLoginAt: Date.now(),
      legacy: false, rebindCount: 0, lastRebindAt: 0,
      sources: [], bindSource: '', bindIp: '', bindUaHash: '', lastSourceAt: 0,
      rebindFails: 0, lastRebindFailAt: 0, rebindLockUntil: 0, lastRebindIp: '',
      claimedAt: 0, claimedVia: ''
    };
  }
  fs.writeFileSync(path.join(DATA, 'profiles.json'), JSON.stringify(seed));
  fs.writeFileSync(path.join(DATA, 'auth.json'), JSON.stringify({ v: 1, accounts: accounts, links: {}, rebinds: {} }));
  return new Promise((resolve, reject) => {
    const out = [];
    const child = spawn(process.execPath, [path.join(ROOT, 'mp', 'server.js')], {
      env: Object.assign({}, process.env, {
        QM_PORT: String(PORT), QM_HOST: '127.0.0.1', QM_DATA_DIR: DATA,
        QM_GAME_DATA: path.join(ROOT, 'game', 'data'),
        QM_OFFLINE_GRACE_MS: String(GRACE), QM_ADMIN_TOKEN: ''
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async function main() {
  const srv = await startServer();
  const clients = [];
  try {
    /* 自动接受 AI/真人的 1v1 挑战，避免干扰组队流程 */
    const autoReject = (cl) => {
      const tick = async () => {
        for (;;) {
          const m = await cl.wait('arenaAsk', null, 4000).catch(() => null);
          if (!m) return;
          cl.send({ t: 'arenaAnswer', fromPid: m.fromPid, ok: false });
        }
      };
      tick().catch(() => {});
    };

    /* ---------- 1. 2v2 / 3v3 / 4v4：两名真人各带 1–3 个 AI ---------- */
    for (const size of [2, 3, 4]) {
      const tag = 'v' + size;
      const A = await new C('p85_' + tag + '_a', tag + '甲').connect();
      const B = await new C('p85_' + tag + '_b', tag + '乙').connect();
      clients.push(A, B);
      await A.login(); await B.login();
      /* p93：跨玩家寻址统一用服务端下发的 publicId */
      A.pub = A.helloPub; B.pub = B.helloPub;
      autoReject(A); autoReject(B);
      ok(A.level === 12, tag + ' 账号 Lv12');
      const snapA = await A.enterArena();
      await B.enterArena();
      const bots = snapA.players.filter(p => p.bot);
      eq(bots.length, 12, tag + ' 竞技场常驻 AI 12 人');
      const free = bots.filter(p => !p.team);
      ok(free.length >= 8, tag + ' 自由 AI 至少 8 个');

      const need = (size - 1) * 2;
      const used = free.slice(0, need);
      for (let i = 0; i < size - 1; i++) {
        ok((await A.invite(used[i].pid)).ok, tag + ' 甲队邀请 AI ' + used[i].pid);
        ok((await B.invite(used[size - 1 + i].pid)).ok, tag + ' 乙队邀请 AI ' + used[size - 1 + i].pid);
      }
      A.send({ t: 'pkChallenge', pid: B.pub, mode: 'team' });
      const ask = await B.wait('pkAsk', m => m.fromPid === A.pub && m.mode === 'team', 8000);
      eq(ask.fromSize, size, tag + ' 邀请携带我方人数');
      eq(ask.size, size, tag + ' 邀请携带对方人数');
      B.send({ t: 'pkAnswer', fromPid: A.pub, ok: true });

      const startA = await A.wait('pkStart', m => m.teamBattle, 8000);
      const startB = await B.wait('pkStart', m => m.teamBattle, 8000);
      eq(startA.teamSizes[0], size, tag + ' 甲队实际人数');
      eq(startA.teamSizes[1], size, tag + ' 乙队实际人数');
      eq(startB.teamSizes.join('v'), size + 'v' + size, tag + ' 乙队看到同样比分人数');
      const stA = await A.wait('tbState', m => m.teamBattle && m.battle, 8000);
      const stB = await B.wait('tbState', m => m.teamBattle && m.battle, 8000);
      eq(stA.battle.allies.length, size, tag + ' tbState 我方 ' + size + ' 人');
      eq(stA.battle.foes.length, size, tag + ' tbState 敌方 ' + size + ' 人');
      eq(stB.battle.allies.length, size, tag + ' 对方视角我方 ' + size + ' 人');
      ok(stA.battle.me && stA.battle.order.length === size * 2, tag + ' 速度序覆盖全员');

      /* 开打：谁先手谁普攻一次，然后认输结束，确认回合能推进 */
      const actor = stA.battle.turn && stA.battle.turn.pid === A.pub ? A : B;
      const foe = stA.battle.foes.find(x => !x.down && x.left === false) || stA.battle.foes[0];
      if (foe) actor.send({ t: 'tbAct', action: 'attack', target: { kind: 'member', pid: foe.pid }, turnSeq: stA.battle.turnSeq });
      await sleep(300);
      A.send({ t: 'tbAct', action: 'forfeit' });
      const endA = await A.wait('tbEnd', m => m.teamBattle, 8000);
      const endB = await B.wait('tbEnd', m => m.teamBattle, 8000);
      ok(endA.teamSizes && endB.teamSizes, tag + ' 结算包含双方人数');
      eq(endA.teamSizes.join('v'), size + 'v' + size, tag + ' 结算人数 ' + size + 'v' + size);

      /* 退出竞技场：AI 队友释放回自由池 */
      A.send({ t: 'leaveFloor' });
      B.send({ t: 'leaveFloor' });
      await sleep(400);
      A.close(); B.close();
      await sleep(300);
    }

    /* ---------- 2. 队长离线 → AI 队友可被重新邀请 ---------- */
    {
      const A = await new C('p85_off_a', '离线队长').connect();
      clients.push(A);
      await A.login();
      autoReject(A);
      const snap = await A.enterArena();
      const free = snap.players.filter(p => p.bot && !p.team).slice(0, 2);
      ok(free.length === 2, '取到 2 个自由 AI');
      for (const b of free) ok((await A.invite(b.pid)).ok, '队长邀请 ' + b.pid);
      A.close();
      await sleep(GRACE + 800);

      const B = await new C('p85_off_b', '后来队长').connect();
      clients.push(B);
      await B.login();
      autoReject(B);
      const snapB = await B.enterArena();
      const forced = snapB.players.filter(p => p.bot && free.some(f => f.pid === p.pid));
      eq(forced.length, 2, 'B 仍能看到这两个 AI');
      for (const b of free) {
        const r = await B.invite(b.pid);
        ok(r.ok, '队长离线后 AI ' + b.pid + ' 可以被重新邀请');
      }
      const team = await B.wait('team', m => m.team && m.team.members.length === 3, 5000);
      eq(team.team.members.length, 3, '新队长可组 3 人队');
      B.close();
      await sleep(200);
    }

    /* ---------- 3. 低战力白银段：AI 放宽战力窗口，仍能开打 ---------- */
    {
      const heavy = { hero: 'sheng', talents: { atk: 10, def: 10, hp: 10 }, gear: { hp: 26000, atkMin: 1800, atkMax: 1800, defMin: 900, defMax: 900, spd: 20, crit: 40, luk: 10 } };
      const Cc = await new C('p85_gear', '重装白银', heavy).connect();
      clients.push(Cc);
      await Cc.login();
      await Cc.enterArena();
      Cc.send({ t: 'arenaList' });
      const list = await Cc.wait('arenaList', null, 8000);
      eq(list.match.tier, '白银', 'Lv12 段位为白银');
      ok(list.match.myPower > 2000, '重装玩家战力偏高（' + list.match.myPower + '）');
      const aiRows = list.rows.filter(r => r.ai && !r.self);
      ok(aiRows.length > 0, '面板仍有 AI 可打');
      ok(aiRows.some(r => r.aiRelaxed), 'AI 行标记放宽战力窗口');
      eq(list.match.aiRelaxed, true, '面板表头标记 AI 放宽');
      const target = aiRows[0];
      Cc.send({ t: 'arenaChallenge', pid: target.pid });
      const st = await Cc.wait('tbState', m => m.arena && m.battle, 8000);
      ok(!!st.battle.id, '挑战 AI 直接开战');
      ok(st.battle.members.some(m => m.pid === target.pid), '对手就是被挑战的 AI');
      Cc.send({ t: 'tbAct', action: 'forfeit' });
      await Cc.wait('tbEnd', m => m.arena, 8000);
      Cc.close();
    }

    console.log('p85-ws.test PASS · assertions=' + assertions);
  } finally {
    for (const c of clients) c.close();
    try { srv.child.kill('SIGKILL'); } catch (e) {}
  }
})().catch((e) => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
