/* p93：publicId 迁移收口回归（node mp/test/p93-pubid.test.js）
   覆盖三块：
   1. 脱敏层单测：他人内部 pid -> publicId；自己 / AI 保留；未知 / 伪造标识报错
   2. 真实 WebSocket 服务：17 类对外帧逐项断言不含他人内部 pid
   3. 双客户端脚本：挑战 / 邀请 / 交易 / 私聊 / 请离 / 观战 / 团队战全部按 publicId 寻址成功
   运行：node mp/test/p93-pubid.test.js */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }

/* ================= 1. 脱敏层单测 ================= */
const UNIT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p93-unit-'));
process.env.QM_DATA_DIR = UNIT_DIR;
process.env.QM_GAME_DATA = path.join(__dirname, '..', '..', 'game', 'data');
const store = require('../store');
store.load();
const authIds = require('../auth');
const pubid = require('../pubid');

store.updateProfile('p93_u_a', { name: '甲甲', level: 20 });
store.updateProfile('p93_u_b', { name: '乙乙', level: 20 });
const uaPub = authIds.publicIdOf('p93_u_a');
const ubPub = authIds.publicIdOf('p93_u_b');
ok(/^u[0-9a-f]{24}$/.test(uaPub), '自己也能拿到不透明 publicId');
ok(/^u[0-9a-f]{24}$/.test(ubPub), '他人拿到不透明 publicId');
eq(authIds.publicIdOf('p93_u_b'), ubPub, '同一 pid 的 publicId 稳定');
eq(store.authByPublic(ubPub) && store.authByPublic(ubPub).pid, 'p93_u_b', 'publicId 可反查回内部 pid');

const unitFrame = {
  t: 'unit', pid: 'p93_u_b', publicId: 'ignored',
  rows: [{ pid: 'p93_u_b', name: '乙乙' }, { pid: 'p93_u_a', name: '甲甲' }],
  from: { pid: 'p93_u_b', name: '乙乙' }, to: 'p93_u_b', by: 'p93_u_b',
  ownerPid: 'p93_u_b', buyerPid: 'p93_u_b', leaderPid: 'p93_u_b',
  ai: { pid: 'ai_click_1_0' }, stats: { 'p93_u_b': 3 }
};
const out = pubid.sanitize(unitFrame, 'p93_u_a');
const outStr = JSON.stringify(out);
ok(outStr.indexOf('p93_u_b') < 0, '他人内部 pid 在整帧里全部被替换');
ok(out.rows[0].pid === ubPub && out.rows[1].pid === 'p93_u_a', '他人条目 publicId、自己条目保留 pid');
eq(out.from.pid, ubPub, '嵌套 from.pid 脱敏');
eq(out.to, ubPub, '私聊 to 脱敏');
eq(out.by, ubPub, 'by 脱敏');
eq(out.ownerPid, ubPub, 'ownerPid 脱敏');
eq(out.buyerPid, ubPub, 'buyerPid 脱敏');
eq(out.leaderPid, ubPub, 'leaderPid 脱敏');
eq(out.ai.pid, 'ai_click_1_0', 'AI 保留原 pid');
ok(Object.prototype.hasOwnProperty.call(out.stats, ubPub), '以 pid 为键的统计表键名同步脱敏');
eq(unitFrame.rows[0].pid, 'p93_u_b', '脱敏不修改服务端原对象');
eq(pubid.sanitize({ t: 'x', pid: ubPub }, 'p93_u_a').pid, ubPub, '已是 publicId 的值原样放行');

/* wrapConn：动态 viewer + 只包裹一次 */
const rawOut = [];
const fake = { send: function (o) { rawOut.push(o); } };
let fakePid = 'p93_u_a';
pubid.wrapConn(fake, function () { return fakePid; });
pubid.wrapConn(fake, function () { return fakePid; });
fake.send({ t: 'x', fromPid: 'p93_u_b' });
eq(rawOut[0].fromPid, ubPub, '连接级脱敏中间件生效');
fakePid = 'p93_u_b';
fake.send({ t: 'x', fromPid: 'p93_u_b' });
eq(rawOut[1].fromPid, 'p93_u_b', 'viewer 变化后自己保留 pid');

/* 入站还原 / 伪造标识 */
eq(pubid.resolvePeer(ubPub, 'p93_u_a').pid, 'p93_u_b', 'publicId 还原为内部 pid');
eq(pubid.resolvePeer('p93_u_b', 'p93_u_a').pid, 'p93_u_b', '已知内部 pid 兼容放行');
eq(pubid.resolvePeer('p93_u_a', 'p93_u_a').pid, 'p93_u_a', '自己的 pid 放行');
ok(!pubid.resolvePeer('u' + 'f'.repeat(24), 'p93_u_a').ok, '伪造 publicId 被拒');
ok(!pubid.resolvePeer('p_forged_zzz', 'p93_u_a').ok, '伪造 pid 被拒');
ok(pubid.resolvePeer('ai_click_1_0', 'p93_u_a').ok, 'AI pid 允许寻址');

const inbound = { t: 'chatSend', ch: 'dm', to: ubPub, pid: ubPub, target: { kind: 'member', pid: ubPub }, homePid: 'p93_u_b' };
const rr = pubid.resolveInbound(inbound, 'p93_u_a');
ok(rr.ok, '入站整帧还原成功');
eq(inbound.to, 'p93_u_b', '入站 to 还原（p91 缺失字段）');
eq(inbound.pid, 'p93_u_b', '入站 pid 还原');
eq(inbound.target.pid, 'p93_u_b', '入站嵌套 target.pid 还原');
eq(inbound.homePid, 'p93_u_b', '入站 homePid 还原');
const badIn = { t: 'x', pid: 'u' + 'a'.repeat(24) };
const badRes = pubid.resolveInbound(badIn, 'p93_u_a');
ok(!badRes.ok && badRes.field === 'pid', '入站伪造 publicId 明确报错并指出字段');
const monsterIn = { t: 'tbAct', action: 'attack', target: { kind: 'monster' } };
ok(pubid.resolveInbound(monsterIn, 'p93_u_a').ok, '魔物目标不参与身份校验');

/* ================= 2/3. 真实 WebSocket 服务 ================= */
const PORT = 20000 + Math.floor(Math.random() * 300);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p93-ws-'));
const ROOT = path.join(__dirname, '..', '..');
const URL = 'ws://127.0.0.1:' + PORT + '/ws';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

class C {
  constructor(pid, name, gold, card) {
    this.pid = pid; this.name = name; this.gold = gold == null ? 20000 : gold;
    this.card = card || {};
    this.q = []; this.frames = []; this.closed = false;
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
      this.q.push(m); this.frames.push(m);
      if (this.q.length > 400) this.q.splice(0, 200);
      for (let i = this.waiters.length - 1; i >= 0; i--) {
        const w = this.waiters[i];
        if (w.type === m.t && (!w.pred || w.pred(m))) {
          this.waiters.splice(i, 1); clearTimeout(w.timer);
          const qi = this.q.indexOf(m);
          if (qi >= 0) this.q.splice(qi, 1);
          w.res(m);
        }
      }
    };
    this.ws.onclose = () => { this.closed = true; };
    this.waiters = [];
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
      }, ms || 10000);
      this.waiters.push(w);
    });
  }
  all(type) { return this.frames.filter(f => f.t === type); }
  async hello() {
    const c = Object.assign({
      level: 20, exp: 0, maxFloor: 20, hp: 1000, hpMax: 1000, power: 1000, skillPower: 0,
      gold: this.gold, diamond: 0, bagCount: 0, uids: [], equippedUids: [], gear: [], items: [],
      talents: { atk: 0, def: 0, hp: 0 }
    }, this.card);
    this.send({ t: 'hello', pid: this.pid, token: TOKENS[this.pid] || undefined, name: this.name, hero: 'sheng', mode: 'turn', maxFloor: 20, build: {}, card: c });
    const h = await this.wait('hello');
    this.pub = h.publicId;
    return h;
  }
  async enterArena() {
    this.send({ t: 'enterFloor', floor: 1, mode: 'arena' });
    await this.wait('layout', x => x && x.mode === 'arena', 12000);
    return this.wait('snap', x => x && (x.players || []).length > 0, 12000);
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
        QM_STALL_MIN_LEVEL: '1', QM_SPEC_DELAY: '3000', QM_ADMIN_TOKEN: ''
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

/* 断言：整帧 JSON 不含指定内部 pid（子串） */
function clean(frame, pids, label) {
  const s = JSON.stringify(frame || {});
  for (const pid of pids) ok(s.indexOf(pid) < 0, label + ' 不含他人内部 pid「' + pid + '」');
}
function frameWith(list, type, pred) {
  const hit = list.filter(f => f.t === type && (!pred || pred(f))).pop();
  return hit || null;
}

/* 预置等级 / 钱包档案：家园发布与摆摊门槛需要 Lv.3+，避免首登迁移固定成 Lv.1
   p101：这些档案代表「已绑定账号」，同时落一份 auth.json 令牌哈希，
   否则未绑定老档案按 p101 规则需要本地证明/迁移码才能认领 */
const TOKENS = {};
function seedProfiles(ids) {
  const seed = {};
  const accounts = {};
  for (const pid of ids) {
    seed[pid] = {
      id: pid, name: '', hero: 'sheng', maxFloor: 20, level: 20, exp: 0, totalExp: 0,
      levelVersion: 1, starterExpGranted: true,
      gold: 20000, diamond: 0, walletVersion: 1, walletImportedAt: Date.now(),
      keys: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 }, keyVersion: 1, keyImportedAt: Date.now(),
      signin: { last: '', streak: 0, cycle: 0, total: 0 }, starterGiftAt: 1, revive: 2, stallRep: 60,
      /* p105：档案已有装备账本时，令牌登录不再用客户端临时存档导入；
         这里直接给 p93_a 预置拍卖用的装备，保持本用例原本的「上架」语义 */
      inv: pid === 'p93_a' ? {
        v: 1, seq: 1, items: {
          '810001': { uid: '810001', tplId: 0, enh: 0, stats: null, affixes: [], slot: '', at: 1 }
        }
      } : undefined
    };
    TOKENS[pid] = 'p93-token-' + pid + '-0123456789abcdef';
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
}

(async () => {
  seedProfiles(['p93_a', 'p93_b', 'p93_c']);
  const server = await startServer();
  const clients = [];
  try {
    const A = await new C('p93_a', '甲甲', 20000, {
      bagCount: 1, uids: [810001],
      items: [{ uid: 810001, tplId: 0, name: '尘铁剑', rarity: 1, enh: 0, stats: { hp: 21, atkMin: 11, atkMax: 16 }, affixes: [] }]
    }).connect();
    const B = await new C('p93_b', '乙乙', 20000).connect();
    const Cc = await new C('p93_c', '丙丙', 5000).connect();
    clients.push(A, B, Cc);
    /* 首次 hello 只做建档，第二次握手才能按 maxFloor 迁移到 Lv.20（家园/摆摊门槛） */
    await A.hello(); await B.hello(); await Cc.hello();
    await A.hello(); await B.hello(); await Cc.hello();
    /* 竞技场列表在「大厅回合制模式」下请求（进入竞技场地图后 mode=arena 不参与列表） */
    B.send({ t: 'arenaList' });
    const alist = await B.wait('arenaList');
    const snapA = await A.enterArena();
    const snapB = await B.enterArena();
    await Cc.enterArena();
    await B.wait('snap', x => (x.players || []).some(p => p.name === '甲甲'), 12000);
    const others = [A.pid, B.pid, Cc.pid];

    /* ---------- 1. 大厅快照 ---------- */
    const snapFrame = B.all('snap').filter(x => (x.players || []).some(p => p.name === '甲甲')).pop();
    ok(!!snapFrame, '收到含对方的大厅快照');
    const aRow = snapFrame.players.find(p => p.name === '甲甲');
    eq(aRow.pid, A.pub, '快照里他人条目使用 publicId');
    eq(aRow.publicId, A.pub, '快照条目带 publicId 字段');
    clean(snapFrame, [A.pid], '大厅快照');

    /* ---------- 2. 队伍邀请 ---------- */
    A.send({ t: 'teamInvite', pid: B.pub });
    const inv = await B.wait('invite', x => x.fromName === '乙乙' ? false : true);
    eq(inv.fromPid, A.pub, '组队邀请 fromPid 为 publicId');
    clean(inv, [A.pid], '组队邀请帧');
    B.send({ t: 'teamAccept', fromPid: A.pub });
    const teamB = await B.wait('team', x => (x.team.members || []).length >= 2);
    const aMember = teamB.team.members.find(m => m.name === '甲甲');
    eq(aMember.pid, A.pub, '队伍成员他人用 publicId');
    eq(teamB.team.leader, A.pub, '队长字段他人用 publicId');
    clean(teamB, [A.pid], '队伍帧');

    /* ---------- 3~5. 聊天三频道 ---------- */
    B.send({ t: 'chatSend', ch: 'world', text: '世界喊话' });
    const worldMsg = await A.wait('chat', x => x.ch === 'world' && x.text === '世界喊话');
    eq(worldMsg.from.pid, B.pub, '世界频道 from.pid 为 publicId');
    clean(worldMsg, [B.pid], '世界频道帧');
    B.send({ t: 'chatSend', ch: 'team', text: '队伍喊话' });
    const teamMsg = await A.wait('chat', x => x.ch === 'team' && x.text === '队伍喊话');
    eq(teamMsg.from.pid, B.pub, '队伍频道 from.pid 为 publicId');
    clean(teamMsg, [B.pid], '队伍频道帧');
    B.send({ t: 'chatSend', ch: 'dm', to: A.pub, text: '私聊内容' });
    const dmMsg = await A.wait('chat', x => x.ch === 'dm' && x.text === '私聊内容');
    eq(dmMsg.from.pid, B.pub, '私聊 from.pid 为 publicId');
    eq(dmMsg.to, A.pid, '私聊 to 对接收方保留自己的 pid');
    clean(dmMsg, [B.pid], '私聊帧');
    A.send({ t: 'chatHistory', ch: 'dm', to: B.pub });
    const hist = await A.wait('chatHistory', x => x.ch === 'dm');
    ok((hist.messages || []).length > 0, '私聊历史按 publicId 取回');
    clean(hist, [B.pid], '私聊历史帧');

    /* ---------- 6. 资料卡 ---------- */
    B.send({ t: 'profileGet', pid: A.pub });
    const card = await B.wait('profileCard', x => x.card);
    eq(card.pid, A.pub, '资料卡 pid 为 publicId');
    clean(card, [A.pid], '资料卡帧');

    /* ---------- 7. 竞技场列表 ---------- */
    const arenaRow = (alist.rows || []).find(r => r.name === '甲甲');
    ok(!!arenaRow, '竞技场列表包含对方');
    eq(arenaRow.pid, A.pub, '竞技场列表他人 pid 为 publicId');
    clean(alist, [A.pid], '竞技场列表帧');

    /* ---------- 8/9. 竞技场邀请与对局 ---------- */
    B.send({ t: 'arenaChallenge', pid: A.pub });
    const ask = await A.wait('arenaAsk', x => x.fromPid === B.pub);
    ok(!!ask, '竞技场邀请按 publicId 送达');
    eq(ask.fromPid, B.pub, '竞技场邀请 fromPid 为 publicId');
    clean(ask, [B.pid], '竞技场邀请帧');
    A.send({ t: 'arenaAnswer', fromPid: B.pub, ok: true });
    const tbState = await B.wait('tbState', x => x.arena === true);
    const foe = (tbState.battle.members || []).find(m => m.name === '甲甲');
    ok(!!foe, '对局成员包含对方');
    eq(foe.pid, A.pub, '对局成员 pid 为 publicId');
    clean(tbState, [A.pid], '竞技场对局帧');

    /* ---------- 10. 观战 ---------- */
    Cc.send({ t: 'spectateList', reqId: 'sl' });
    const specList = await Cc.wait('spectateList', x => x.reqId === 'sl');
    ok((specList.rows || []).length > 0, '观战列表非空');
    clean(specList, [A.pid, B.pid], '观战列表帧');
    const battleId = tbState.battle.id;
    Cc.send({ t: 'spectateJoin', reqId: 'sj', battleId: battleId });
    await Cc.wait('spectateStart', x => x.reqId === 'sj');
    const specFrame = await Cc.wait('spectateState', x => !x.waiting && (x.teamA || x.teamB), 12000);
    ok(!!specFrame, '收到延迟观战帧');
    clean(specFrame, [A.pid, B.pid], '观战战斗帧');
    Cc.send({ t: 'spectateLeave', battleId: battleId });

    /* 结束 1v1 */
    B.send({ t: 'tbAct', action: 'forfeit' });
    await A.wait('tbEnd', null, 12000);

    /* ---------- 11. 团队战 ---------- */
    const botRow = (snapA.players || []).find(p => p.bot);
    ok(!!botRow, '竞技场快照含 AI 可组队');
    Cc.send({ t: 'teamInvite', pid: botRow.pid });
    await Cc.wait('team', x => (x.team.members || []).length >= 2, 12000);
    Cc.send({ t: 'pkChallenge', pid: A.pub, mode: 'team' });
    const pkAsk = await A.wait('pkAsk', x => x.fromPid === Cc.pub);
    ok(!!pkAsk, '团队战邀请按 publicId 送达');
    eq(pkAsk.fromPid, Cc.pub, '团队战邀请 fromPid 为 publicId');
    clean(pkAsk, [Cc.pid], '团队战邀请帧');
    A.send({ t: 'pkAnswer', fromPid: Cc.pub, ok: true });
    const tbTeam = await A.wait('tbState', x => x.battle && x.battle.teamBattle === true, 12000);
    const enemy = (tbTeam.battle.foes || []).find(f => f.name === '丙丙');
    ok(!!enemy, '团队战敌方名单含对方');
    eq(enemy.pid, Cc.pub, '团队战敌方 pid 为 publicId');
    ok((tbTeam.battle.members || []).some(m => m.name === '乙乙' && m.pid === B.pub), '团队战队友 pid 为 publicId');
    clean(tbTeam, [Cc.pid], '团队战帧');
    Cc.send({ t: 'tbAct', action: 'forfeit' });
    await A.wait('tbEnd', null, 12000);
    /* 结算帧下发后服务端才清理 battleId，稍等再摆摊 */
    await sleep(500);

    /* ---------- 12~14. 摊位地图 / 详情 / 议价 ---------- */
    A.send({ t: 'stallOpen', reqId: 'so', name: '测试摊位', durationMin: 15, stacks: { 'potion:1': 5 } });
    const openAck = await A.wait('stallAck', x => x.reqId === 'so');
    ok(openAck.ok, '摊位开业成功');
    const stallId = openAck.stall.id;
    clean(openAck, [B.pid, Cc.pid], '摊位开业回执');
    A.send({ t: 'stallAdd', reqId: 'sa', stallId: stallId, kind: 'potion', itemId: 1, count: 2, price: 300 });
    const addAck = await A.wait('stallAck', x => x.reqId === 'sa');
    ok(addAck.ok, '摊位药水上架');
    const entryId = addAck.entry.id;

    B.send({ t: 'stallMap' });
    const mapFrame = await B.wait('stallMap', x => (x.stalls || []).some(s => s.id === stallId));
    const myStallRow = (mapFrame.stalls || []).find(s => s.id === stallId);
    ok(!!myStallRow, '摊位地图包含目标摊位');
    eq(myStallRow.ownerPid, A.pub, '摊位地图 ownerPid 为 publicId');
    clean(mapFrame, [A.pid], '摊位地图帧');

    B.send({ t: 'stallGet', reqId: 'sg', stallId: stallId });
    const getFrame = await B.wait('stallState', x => x.reqId === 'sg');
    ok(getFrame.ok && getFrame.stall, '摊位详情返回');
    eq(getFrame.stall.ownerPid, A.pub, '摊位详情 ownerPid 为 publicId');
    clean(getFrame, [A.pid], '摊位详情帧');

    B.send({ t: 'stallOffer', reqId: 'so2', stallId: stallId, itemId: entryId, price: 200 });
    const offerAck = await B.wait('stallAck', x => x.reqId === 'so2');
    ok(offerAck.ok, '议价按 publicId 流程成功');
    eq(offerAck.offer.buyerPid, B.pid, '议价回执里自己的 pid 保留');
    const sellerPush = await A.wait('stallOffer', x => x.stallId === stallId);
    ok(!!sellerPush && sellerPush.buyerName === '乙乙', '摊主收到议价推送');
    clean(sellerPush, [B.pid], '议价推送帧');

    /* ---------- 15. 邮件 ---------- */
    B.send({ t: 'mailList' });
    const mails = await B.wait('mailList');
    ok(Array.isArray(mails.rows), '邮件列表返回');
    clean(mails, [A.pid, Cc.pid], '邮件列表帧');
    B.send({ t: 'mailState' });
    const mstate = await B.wait('mailState', x => x.t === 'mailState');
    clean(mstate, [A.pid, Cc.pid], '邮件状态帧');

    /* ---------- 16. 拍卖 ---------- */
    A.send({ t: 'auctionSell', reqId: 'as', uid: 810001, price: 500, hours: 24 });
    const sellAck = await A.wait('auctionSellAck', x => x.reqId === 'as');
    ok(sellAck.ok, '拍卖上架成功');
    B.send({ t: 'auctionList', reqId: 'al', tab: 'all' });
    const alistFrame = await B.wait('auctionState', x => x.reqId === 'al');
    const listing = (alistFrame.rows || [])[0];
    ok(!!listing, '拍卖列表返回挂单');
    eq(listing.sellerPid, A.pub, '拍卖挂单 sellerPid 为 publicId');
    clean(alistFrame, [A.pid], '拍卖列表帧');

    /* ---------- 17. 家园访客 / 家园列表 ---------- */
    A.send({
      t: 'homePublish', reqId: 'hp', name: '甲甲的家园',
      layout: { size: 9, themeId: 'bamboo', clearMode: 'all', rewards: [{ x: 4, y: 6, kind: 'gold', amount: 300 }] }
    });
    const pubAck = await A.wait('homePublishAck', x => x.reqId === 'hp');
    ok(pubAck.ok, '家园发布成功');
    clean(pubAck, [B.pid, Cc.pid], '家园发布回执');
    Cc.send({ t: 'homeList' });
    const hlist = await Cc.wait('homeListAck');
    const homeRow = (hlist.rows || []).find(r => r.pid === A.pub);
    ok(!!homeRow, '家园列表他人家园 pid 为 publicId');
    clean(hlist, [A.pid], '家园列表帧');
    Cc.send({ t: 'homeEnter', reqId: 'he', homePid: A.pub });
    const enterAck = await Cc.wait('homeEnterAck', x => x.reqId === 'he');
    ok(enterAck.ok, '按 publicId 进入他人家园');
    eq(enterAck.homePid, A.pub, '家园进入回执 homePid 为 publicId');
    clean(enterAck, [A.pid], '家园进入帧');
    A.send({ t: 'homeVisits' });
    const hv = await A.wait('homeVisitsAck', x => x.t === 'homeVisitsAck');
    ok(Array.isArray(hv.rows) && hv.rows.length > 0, '家园访客列表返回');
    clean(hv, [B.pid, Cc.pid], '家园访客帧');
    Cc.send({ t: 'homeLeave', reqId: 'hl', result: 'left' });
    await Cc.wait('homeLeft', x => x.reqId === 'hl', 12000);

    /* ---------- 18. 交易（双客户端按 publicId） ---------- */
    A.send({ t: 'homeLeave', reqId: 'hl2', result: 'left' });
    await A.wait('homeLeft', x => x.reqId === 'hl2', 12000);
    await A.enterArena(); await B.enterArena();
    await sleep(300);
    A.send({ t: 'tradeAsk', reqId: 'tq', pid: B.pub, card: {} });
    const tradeAsk = await B.wait('tradeAsk', x => x.fromPid === A.pub);
    ok(!!tradeAsk, '交易请求按 publicId 送达');
    eq(tradeAsk.fromPid, A.pub, '交易请求 fromPid 为 publicId');
    clean(tradeAsk, [A.pid], '交易请求帧');
    B.send({ t: 'tradeAnswer', fromPid: A.pub, ok: true });
    const tradeState = await A.wait('tradeState');
    ok(!!tradeState, '交易建立成功');
    eq(tradeState.a.pid, A.pid, '交易里自己的 pid 保留');
    eq(tradeState.b.pid, B.pub, '交易里对方 pid 为 publicId');
    clean(tradeState, [B.pid], '交易状态帧');
    A.send({ t: 'tradeCancel' });
    await sleep(200);

    /* ---------- 19. 请离（队长按 publicId） ---------- */
    await Cc.enterArena();
    await sleep(300);
    A.send({ t: 'teamInvite', pid: Cc.pub });
    await Cc.wait('invite', x => x.fromPid === A.pub, 12000);
    Cc.send({ t: 'teamAccept', fromPid: A.pub });
    await A.wait('team', x => (x.team.members || []).length >= 3, 12000);
    A.send({ t: 'teamKick', targetPid: Cc.pub });
    const kicked = await Cc.wait('teamKicked', x => x.t === 'teamKicked');
    eq(kicked.targetPid, Cc.pid, '被请离者看到自己的 pid');
    eq(kicked.byPid, A.pub, '请离发起者按 publicId');
    clean(kicked, [A.pid], '请离帧');

    /* ---------- 20. 伪造 / 冒用被拒 ---------- */
    const forgedPub = 'u' + 'a'.repeat(24);
    A.send({ t: 'teamInvite', pid: forgedPub });
    const err1 = await A.wait('peerErr');
    eq(err1.code, 'E_PEER_UNKNOWN', '伪造 publicId 明确报错');
    eq(err1.field, 'pid', '报错指出字段');
    A.send({ t: 'profileGet', pid: 'p_forged_zzz' });
    const err2 = await A.wait('peerErr');
    eq(err2.code, 'E_PEER_UNKNOWN', '伪造内部 pid 明确报错');
    A.send({ t: 'chatSend', ch: 'dm', to: forgedPub, text: 'hi' });
    const err3 = await A.wait('peerErr');
    eq(err3.field, 'to', '私聊伪造 to 明确报错（不再静默失败）');
    /* 冒用他人的合法 publicId 回应一场不存在的挑战：不得进入业务 */
    Cc.send({ t: 'arenaAnswer', fromPid: A.pub, ok: true });
    const misuse = await Cc.wait('notice', x => /挑战已失效/.test(x.msg || ''));
    ok(!!misuse, '冒用他人 publicId 应答挑战被业务拒绝');
    const forgedHello = await new C('p93_c', '冒用者').connect();
    clients.push(forgedHello);
    forgedHello.send({ t: 'hello', pid: 'p93_c', name: '冒用者', hero: 'sheng', mode: 'turn', maxFloor: 20, build: {}, card: {} });
    const hErr = await forgedHello.wait('helloErr');
    eq(hErr.code, 'E_AUTH', '在线账号 pid 冒用被拒');
    forgedHello.close();

    /* 全部帧再兜底扫一遍：除自己外不得出现任何内部 pid */
    for (const cl of [A, B, Cc]) {
      const self = cl.pid;
      const bad = others.filter(p => p !== self);
      for (const f of cl.frames) clean(f, bad, cl.pid + ' 全帧兜底 ' + f.t);
    }
    console.log('p93-pubid.test PASS · assertions=' + n);
    console.log('  17 类帧：大厅快照/队伍/世界/队伍频道/私聊/资料卡/竞技场列表/竞技场邀请/竞技场对局/团队战/观战/摊位地图/摊位详情/议价/邮件/拍卖/家园访客');
  } finally {
    for (const c of clients) { try { c.close(); } catch (e) {} }
    try { server.kill('SIGKILL'); } catch (e) {}
  }
  process.exit(0);
})().catch((e) => {
  console.error(e && e.stack || e);
  process.exit(1);
});
