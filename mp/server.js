/* 千层魔塔 · 联机服务端（单进程，仅监听 127.0.0.1:18082 的 /ws）
   运行：node server.js  （环境变量：QM_PORT / QM_HOST / QM_DATA_DIR / QM_GAME_DATA） */
const http = require('http');
const { attach } = require('./ws');
const { Room, makeCode, MAX_PLAYERS } = require('./room');
const { Hall } = require('./hall');
const { computeStats, statsMismatch } = require('./heroes');
const store = require('./store');
const aiProfiles = require('./aiprofiles');
const rank = require('./rank');
const soloRank = require('./solorank');
const llm = require('./llm');
const leveling = require('./leveling');
const shop = require('./shop');
const pillShop = require('./pill-shop');
const inventory = require('./inventory');
const items = require('./items');
const { Auction } = require('./auction');
const { Daily } = require('./daily');
const { Moderation } = require('./moderation');
const { Auth } = require('./auth');
const clientip = require('./clientip');
const pubid = require('./pubid');
const stacks = require('./stacks');
const ops = require('./ops');
const G = require('./gamedata');

const PORT = parseInt(process.env.QM_PORT || '18082', 10);
const HOST = process.env.QM_HOST || '127.0.0.1';
const startedAt = Date.now();
const LEGACY_ROOMS = process.env.LEGACY_ROOMS === '1';

/* p69：昵称以单人存档为准，服务端再校验一次（2–12 字，过滤非法字符与敏感词）。
   校验不通过返回空串，调用方保留原档案昵称，避免把老账号改成空名。 */
const NICK_RESERVED = ['admin', 'gm', 'root', 'system', '管理员', '系统', '官方', '客服'];
const NICK_SLURS = ['傻逼', '煞笔', '沙比', '操你', '草泥马', '他妈', '狗日', '强奸', '色情', '赌博', '外挂', '作弊', 'fuck', 'shit', 'bitch', 'asshole'];
function normNick(v) {
  let s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
  s = s.replace(/[<>&"'`\\/|{}[\]()*#@$%^+=~!?;:,.\s]/g, '');
  s = s.replace(/[^\u4e00-\u9fa5A-Za-z0-9_·]/g, '');
  if (Array.from(s).length > 12) s = Array.from(s).slice(0, 12).join('');
  const low = s.toLowerCase();
  if (NICK_SLURS.some(w => low.indexOf(w) >= 0) || NICK_RESERVED.indexOf(low) >= 0) return '';
  if (Array.from(s).length < 2) return '';
  if (/^\d+$/.test(s)) return '';
  return s;
}

const rooms = new Map();       // code -> Room（房间制兼容）
const sessions = new Set();    // 连接会话
const PLAYER_TIMEOUT = 25000;  // 掉线保留 25s，支持刷新/短暂断网重连

let hallTimer = null;
const hall = new Hall({ notify() { scheduleHallBroadcast(); } });
hall.social.attachSessions(function () { return sessions; });
/* p66：拍卖行。不塞进 hall.js，独立模块 + server 路由注册，避免与 p65 并行改动冲突 */
hall.items = items;
const auction = new Auction(hall, {
  notify: function (pid, payload) {
    for (const s of sessions) if (s.pid === pid && s.conn) s.conn.send(payload);
  }
});
hall.auction = auction;
/* p71：每日任务与活跃度 / 举报与临时限制（独立模块，server 只做注册与事件转发） */
const daily = new Daily({
  wallet: hall.wallet,
  notify: function (pid, payload) {
    for (const s of sessions) if (s.pid === pid && s.conn) s.conn.send(payload);
  }
});
hall.daily = daily;
const moderation = new Moderation({
  hall: hall,
  notify: function (pid, payload) {
    for (const s of sessions) if (s.pid === pid && s.conn) s.conn.send(payload);
  }
});
hall.moderation = moderation;
/* p91/p96：身份令牌。hello 时校验令牌与 pid 的绑定，公开快照改用 publicId */
const auth = new Auth({
  sessions: function () { return sessions; },
  audit: function (e) {
    try {
      store.addLedger({
        ts: e.at, source: 'auth', action: e.kind, owner: e.pid, why: e.why,
        ip: e.ip || '', fp: e.source || '', lastPid: e.lastPid || ''
      });
    } catch (err) {}
  },
  /* p96：legacy 重绑成功后立即吊销该 pid 的其它在线会话（旧令牌已同步轮换） */
  revoke: function (pid, keep) {
    for (const s of sessions) {
      if (!s || s === keep || s.pid !== pid) continue;
      s.authed = false;
      s.token = '';
      s.pid = '';
      try {
        s.conn.send({ t: 'helloErr', code: 'E_AUTH_REVOKED', msg: '账号已在其他设备重新绑定，本连接已失效，请刷新页面' });
      } catch (e) {}
      try { s.conn.close(4001, 'rebound'); } catch (e) {}
    }
  }
});
/* p49 G2：钱包变动实时推送在线玩家；离线玩家上线时由 hello 拉取快照 */
hall.wallet.attachNotifier(function (pid, payload) {
  for (const s of sessions) {
    if (s.pid === pid && s.conn) s.conn.send(payload);
  }
});
/* p51 G3：新邮件 / 未读数实时推送 */
hall.mail.attachNotifier(function (pid, payload) {
  for (const s of sessions) {
    if (s.pid === pid && s.conn) s.conn.send(payload);
  }
});
/* p52：钥匙账本变动实时推送 */
hall.keys.attachNotifier(function (pid, payload) {
  for (const s of sessions) {
    if (s.pid === pid && s.conn) s.conn.send(payload);
  }
});
/* p95：竞技场段位与赛季（独立模块，复用 hall 的 wallet / mail；server 只做注册与事件转发） */
const { Season } = require('./season');
const season = new Season({
  hall: hall,
  notify: function (pid, payload) {
    for (const s of sessions) if (s.pid === pid && s.conn) s.conn.send(payload);
  }
});
hall.season = season;
/* 管理/补偿入口：需配置 QM_ADMIN_TOKEN；未配置时接口关闭 */
const ADMIN_TOKEN = process.env.QM_ADMIN_TOKEN || '';

function log(...args) {
  const t = new Date().toISOString().replace('T', ' ').slice(0, 19);
  console.log('[' + t + ']', ...args);
}
function nowFloor(v) { return Math.max(1, Math.min(99, Math.round(Number(v) || 1))); }

function hallPayload() {
  const counts = hall.counts();
  let inHall = 0;
  for (const s of sessions) if (s.pid && !s.floorRef) inHall++;
  /* p107：人数展示统一计入 AI（各层 AI + 竞技场常驻 AI）；
     real/realHall 单独保留，匹配、排队与容量仍按真实连接与 humanCount 判定 */
  const online = hall.onlineCounts(sessions.size, inHall);
  return {
    t: 'hall', mode: 'hall', total: online.total, hall: online.hall,
    real: online.real, realHall: online.realHall, ai: online.ai,
    floors: counts, queues: hall.queueCounts(), cap: hall.cap,
    modes: hall.modeCounts(),
    cycleEndsAt: hall.cycleEndsAt()
  };
}
let hallBroadcastTimer = null;
function scheduleHallBroadcast() {
  if (hallBroadcastTimer) return;
  hallBroadcastTimer = setTimeout(() => {
    hallBroadcastTimer = null;
    broadcastHall();
  }, 160);
}
function broadcastHall() {
  const payload = hallPayload();
  for (const s of sessions) {
    if (s.pid && s.conn) s.conn.send(payload);
  }
}

const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  if (url === '/health' || url === '/') {
    /* p92：在原有字段后追加运维快照（store 可读性 / 最近备份 / 内存 / ws / 关键计数 / 告警） */
    const extra = ops.health();
    const body = JSON.stringify({
      ok: extra.ok, status: extra.status, problems: extra.problems,
      uptime: Math.round((Date.now() - startedAt) / 1000),
      mode: LEGACY_ROOMS ? 'legacy' : 'hall',
      rooms: rooms.size, sessions: sessions.size,
      players: LEGACY_ROOMS
        ? [...rooms.values()].reduce((a, r) => a + r.players.size, 0)
        : hall.stats().players,
      hall: LEGACY_ROOMS ? null : hall.stats(),
      auction: LEGACY_ROOMS ? null : auction.stats(),
      daily: LEGACY_ROOMS ? null : daily.stats(),
      moderation: LEGACY_ROOMS ? null : moderation.stats(),
      stalls: LEGACY_ROOMS ? null : hall.stalls.stats(),
      spectate: LEGACY_ROOMS ? null : hall.spectate.stats(),
      season: LEGACY_ROOMS ? null : season.stats(),
      store: store.stats(),
      wallet: store.walletTotals(),
      ai: aiProfiles.stats(),
      llm: llm.status(),
      memory: extra.memory,
      ws: extra.ws,
      counts: extra.counts,
      storeHealth: extra.storeHealth,
      backup: extra.backup,
      alerts: extra.alerts
    });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(body);
  }
  // p49 G2：钱包查询 / 补偿（管理入口）
  if (url === '/admin/wallet') return handleAdminWallet(req, res);
  /* p71：举报单查询与处理（仅 127.0.0.1 + QM_ADMIN_TOKEN，逻辑在 moderation 模块） */
  if (url === '/admin/reports') return moderation.admin(req, res);
  /* p101：老档案迁移码（仅 QM_ADMIN_TOKEN；GET 查状态 / POST 发码、撤销、清锁） */
  if (url === '/admin/migrate') return handleAdminMigrate(req, res);
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404');
});

function adminTokenOf(req, parsed) {
  const h = req.headers['x-admin-token'] || req.headers['authorization'] || '';
  const token = String(h || '').replace(/^Bearer\s+/i, '') || (parsed && parsed.searchParams.get('token')) || '';
  return token;
}
function sendJSON(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function handleAdminWallet(req, res) {
  if (!ADMIN_TOKEN) return sendJSON(res, 503, { ok: false, error: '未配置 QM_ADMIN_TOKEN，管理入口已关闭' });
  const parsed = new URL(req.url || '/', 'http://localhost');
  if (adminTokenOf(req, parsed) !== ADMIN_TOKEN) return sendJSON(res, 401, { ok: false, error: 'token 无效' });
  if (req.method === 'GET') {
    const pid = String(parsed.searchParams.get('pid') || '');
    if (!pid) return sendJSON(res, 400, { ok: false, error: '缺少 pid' });
    return sendJSON(res, 200, {
      ok: true, pid: pid, wallet: hall.wallet.state(pid),
      recent: hall.wallet.recent(pid, 50), chestEnt: hall.wallet.chestEntOf(pid),
      mail: hall.mail.state(pid), mails: hall.mail.list(pid)
    });
  }
  if (req.method !== 'POST') return sendJSON(res, 405, { ok: false, error: 'method not allowed' });
  let raw = '';
  req.on('data', chunk => { raw += chunk; if (raw.length > 8192) req.destroy(); });
  req.on('end', () => {
    let body = null;
    try { body = JSON.parse(raw || '{}'); } catch (e) { return sendJSON(res, 400, { ok: false, error: 'JSON 解析失败' }); }
    const pid = String(body.pid || '');
    if (!pid) return sendJSON(res, 400, { ok: false, error: '缺少 pid' });
    const gold = Math.round(Number(body.gold) || 0);
    const diamond = Math.round(Number(body.diamond) || 0);
    const reason = String(body.reason || 'manual').slice(0, 120);
    const type = body.type === 'compensate' ? 'compensate' : 'admin';
    if (!gold && !diamond) return sendJSON(res, 400, { ok: false, error: 'gold/diamond 至少一项非 0' });
    leveling.ensureProfile(pid);
    /* p51 G3：可指定 asMail，把补偿变成带附件的系统邮件（离线也能领取） */
    if (body.asMail) {
      const r = hall.mail.system(pid, {
        title: String(body.title || '系统补偿').slice(0, 24),
        body: String(body.body || reason).slice(0, 300),
        attach: { gold: Math.max(0, gold), diamond: Math.max(0, diamond) },
        refId: 'admin:' + Date.now().toString(36)
      });
      console.log('[admin] mail pid=' + pid + ' gold=' + gold + ' diamond=' + diamond + ' ok=' + r.ok);
      if (!r.ok) return sendJSON(res, 409, { ok: false, error: r.code });
      return sendJSON(res, 200, { ok: true, mail: r.mail, wallet: hall.wallet.state(pid) });
    }
    const r = hall.wallet.adjust(pid, gold, diamond, reason, type);
    console.log('[admin] wallet pid=' + pid + ' gold=' + gold + ' diamond=' + diamond + ' reason=' + reason + ' ok=' + r.ok);
    if (!r.ok) return sendJSON(res, 409, { ok: false, error: r.code, state: r.state });
    return sendJSON(res, 200, { ok: true, state: r.state, tx: r.tx });
  });
}

/* p101：老档案迁移 / 恢复工具（需 QM_ADMIN_TOKEN）
   GET  ?pid=xxx            查看绑定状态、档案摘要（不含令牌与秘密）
   POST {pid, action}       issue_code（默认）| revoke_code | clear_lock
        issue_code 可选 ttlHours（默认 24，最大 168）
   发放后把 code 拼成 <站点>/?claim=CODE 交给已核验身份的玩家；码单次有效。 */
function handleAdminMigrate(req, res) {
  if (!ADMIN_TOKEN) return sendJSON(res, 503, { ok: false, error: '未配置 QM_ADMIN_TOKEN，管理入口已关闭' });
  const parsed = new URL(req.url || '/', 'http://localhost');
  if (adminTokenOf(req, parsed) !== ADMIN_TOKEN) return sendJSON(res, 401, { ok: false, error: 'token 无效' });
  const ip = clientip.clientIp(req);
  if (req.method === 'GET') {
    const pid = String(parsed.searchParams.get('pid') || '');
    if (!pid) return sendJSON(res, 400, { ok: false, error: '缺少 pid' });
    return sendJSON(res, 200, auth.claimStatus(pid));
  }
  if (req.method !== 'POST') return sendJSON(res, 405, { ok: false, error: 'method not allowed' });
  let raw = '';
  req.on('data', chunk => { raw += chunk; if (raw.length > 8192) req.destroy(); });
  req.on('end', () => {
    let body = null;
    try { body = JSON.parse(raw || '{}'); } catch (e) { return sendJSON(res, 400, { ok: false, error: 'JSON 解析失败' }); }
    const pid = String((body && body.pid) || '');
    if (!pid) return sendJSON(res, 400, { ok: false, error: '缺少 pid' });
    const action = String((body && body.action) || 'issue_code');
    if (action === 'revoke_code') {
      const r = auth.revokeClaimCode(pid, { ip: ip });
      console.log('[admin] migrate revoke pid=' + pid + ' ok=' + r.ok);
      return sendJSON(res, 200, r);
    }
    if (action === 'clear_lock') {
      const r = auth.clearClaimLock(pid, { ip: ip });
      console.log('[admin] migrate clear-lock pid=' + pid + ' ok=' + r.ok);
      return sendJSON(res, 200, r);
    }
    const ttlHours = Math.max(1, Math.min(168, Number((body && body.ttlHours) || 24)));
    const r = auth.issueClaimCode(pid, { ttlMs: ttlHours * 3600 * 1000, by: 'admin', ip: ip });
    console.log('[admin] migrate issue pid=' + pid + ' ok=' + r.ok + ' code=' + (r.code ? '***' : r.code));
    if (!r.ok) return sendJSON(res, 409, r);
    return sendJSON(res, 200, {
      ok: true, pid: r.pid, code: r.code, expiresAt: r.expiresAt,
      claimPath: '/?claim=' + String(r.code).replace(/-/g, '')
    });
  });
}

function findRoomOf(session) {
  if (session.room && rooms.get(session.room) === session.roomRef) return session.roomRef;
  return null;
}

function newPlayer(session, msg) {
  const calc = computeStats(msg.build, msg.hero || session.hero);
  const p = {
    pid: session.pid,
    name: String(msg.name || session.name || ('游侠' + session.pid.slice(-3))).slice(0, 12),
    hero: calc.hero,
    maxFloor: Math.max(1, Math.min(100, Math.round(Number(msg.maxFloor) || session.maxFloor || 1))),
    stats: calc.stats,
    hp: 0, hpMax: 1, x: -1, y: -1, dir: 'down',
    down: false, downUntil: 0, lastAttack: 0, guardUsed: false,
    host: false, ws: session.conn, offlineSince: 0,
    send(obj) { if (this.ws) this.ws.send(obj); }
  };
  p.hpMax = p.stats.hpMax;
  const hp = Number(msg.hp);
  p.hp = Math.max(1, Math.min(p.hpMax, Number.isFinite(hp) && hp > 0 ? hp : p.hpMax));
  if (statsMismatch(msg.stats, p.stats)) p.send({ t: 'notice', msg: '属性与服务端模板不符，已按角色与装备重新核算' });
  p.send({ t: 'statsAck', hero: p.hero, stats: p.stats });
  return p;
}

function updateStats(player, msg) {
  const calc = computeStats(msg.build, msg.hero || player.hero, player.level);
  const ratio = player.hpMax > 0 ? player.hp / player.hpMax : 1;
  if (statsMismatch(msg.stats, calc.stats)) {
    player.send({ t: 'notice', msg: '属性校验未通过，已按角色模板、装备与等级重新核算' });
  }
  // p49 G1：build 是升级/竞技重算的属性来源，随属性同步落盘
  if (msg.build && player.pid) store.updateProfile(player.pid, { build: msg.build, hero: calc.hero });
  /* p65：战技槽位随属性同步实时重算，联机战斗不再使用进层时的旧槽位 */
  if (msg.build && msg.build.skills) {
    player.skill = G.skillBuild(msg.build.skills);
    /* p68：回春诀是否学会随属性同步落档，只有学会的玩家能在战斗里救人 */
    const lv = (msg.build.skills.levels || {});
    const hasSpring = Math.round(Number(lv.springmend) || 0) > 0;
    if (hasSpring !== !!player.learnSpring) {
      player.learnSpring = hasSpring;
      if (player.pid) store.updateProfile(player.pid, { learnedSpring: hasSpring });
    }
  }
  player.hero = calc.hero;
  player.stats = calc.stats;
  player.hpMax = calc.stats.hpMax;
  const hp = Number(msg.hp);
  player.hp = Number.isFinite(hp) && hp > 0
    ? Math.min(calc.stats.hpMax, Math.max(1, hp))
    : Math.max(1, Math.min(calc.stats.hpMax, Math.round(calc.stats.hpMax * ratio)));
  player.send({ t: 'statsAck', hero: player.hero, stats: player.stats });
}

/* ---------- p49 G2：钱包 / 商店 / 宝箱 / 天赋意图 ---------- */
function handleShopBuy(session, msg) {
  const pid = session.pid;
  const conn = session.conn;
  if (!pid) return conn.send({ t: 'shopAck', ok: false, code: 'NO_LOGIN', msg: '请先登录' });
  /* p102：成功回包统一带上服务端堆叠账本，客户端据此校准行囊显示 */
  const shopStackMe = function () { return hall.stalls ? hall.stalls.stackState(pid) : null; };
  const q = msg.kind === 'revive' ? pillShop.quote(msg.kind, msg.id, msg.count) : shop.quote(msg.kind, msg.id, msg.count);
  if (!q) return conn.send({ t: 'shopAck', ok: false, code: 'BAD_ITEM', msg: '商品不存在' });
  /* p72b：还魂丹先校验库存上限，避免扣费后溢出 */
  if (q.kind === 'revive' && pillShop.owned(pid) + q.count > pillShop.MAX) {
    return conn.send({ t: 'shopAck', ok: false, code: 'MAX', msg: '还魂丹最多持有 ' + pillShop.MAX + ' 颗', owned: pillShop.owned(pid) });
  }
  /* 装备先检查容量再扣款，避免扣了钱却放不进账本 */
  if (q.kind === 'equip' && !inventory.hasRoom(pid)) {
    return conn.send({ t: 'shopAck', ok: false, code: 'INV_FULL', msg: '装备栏已满，请先熔炼或清理' });
  }
  const r = hall.wallet.debit(pid, q.price, 'shop', q.kind + ':' + q.id);
  if (!r.ok) {
    return conn.send({ t: 'shopAck', ok: false, code: r.code, msg: r.code === 'NO_DIAMOND' ? '钻石不足' : '金币不足' });
  }
  /* p72b：还魂丹入账号库存（hall / teambattle 共用 profile.revive） */
  if (q.kind === 'revive') {
    const add = pillShop.add(pid, q.count);
    if (!add.ok) {
      hall.wallet.credit(pid, q.price, 'shop', 'refund:revive');
      return conn.send({ t: 'shopAck', ok: false, code: add.code, msg: add.msg, owned: add.owned });
    }
    conn.send({ t: 'shopAck', ok: true, kind: q.kind, id: q.id, count: q.count, price: q.price, name: q.name, owned: add.owned, me: shopStackMe() });
    conn.send(pillShop.stateOf(pid));
    return;
  }
  /* p52：钥匙购买直接入服务端钥匙账本，不再走客户端本地钥匙 */
  if (q.kind === 'key') {
    hall.keys.add(pid, q.id, q.count);
    conn.send({ t: 'shopAck', ok: true, kind: q.kind, id: q.id, count: q.count, price: q.price, name: q.name, me: shopStackMe() });
    return;
  }
  /* p61.1：装备购买由服务端生成 uid 并立即落档案，刷新/重连/换端都能恢复 */
  if (q.kind === 'equip') {
    const item = inventory.createShopItem(pid, q.id);
    if (!item) {
      hall.wallet.credit(pid, q.price, 'shop', 'refund:equip:' + q.id);
      return conn.send({ t: 'shopAck', ok: false, code: 'INV_FULL', msg: '装备栏已满，已退回金币' });
    }
    conn.send({ t: 'loot', from: 'shop', items: [{ kind: 'equip', tplId: q.id, uid: item.uid }] });
    conn.send({ t: 'shopAck', ok: true, kind: q.kind, id: q.id, count: 1, price: q.price, name: q.name, uid: item.uid, me: shopStackMe() });
    return;
  }
  /* p91：药水/卷轴由服务端账本入账，摆摊上架数量以账本为准 */
  if (q.kind === 'potion' || q.kind === 'scroll') {
    try { stacks.grant(pid, q.kind, q.id, q.count); } catch (e) {}
  }
  conn.send({ t: 'loot', from: 'shop', items: shop.goodsOf(q) });
  conn.send({ t: 'shopAck', ok: true, kind: q.kind, id: q.id, count: q.count, price: q.price, name: q.name, me: shopStackMe() });
}

function handleTalentBuy(session, msg) {
  const pid = session.pid;
  const conn = session.conn;
  const key = String(msg.key || '');
  if (!pid || ['atk', 'def', 'hp'].indexOf(key) < 0) return conn.send({ t: 'talentAck', ok: false, code: 'BAD_KEY', msg: '天赋不存在' });
  const prof = store.profile(pid);
  const build = Object.assign({}, prof.build || {});
  const talents = Object.assign({}, build.talents || {});
  const lv = Math.max(0, Math.min(10, Math.round(Number(talents[key]) || 0)));
  if (lv >= 10) return conn.send({ t: 'talentAck', ok: false, code: 'MAX', msg: '已满级' });
  const cost = 300 + lv * lv * 260 + lv * 240;
  const r = hall.wallet.debit(pid, { gold: cost }, 'talent', key);
  if (!r.ok) return conn.send({ t: 'talentAck', ok: false, code: r.code, msg: '金币不足' });
  talents[key] = lv + 1;
  build.talents = talents;
  store.updateProfile(pid, { build: build });
  const p = hall.players.get(pid);
  if (p) {
    const calc = computeStats(build, p.hero, p.level);
    const oldMax = p.hpMax || 0;
    p.stats = calc.stats;
    p.hpMax = calc.stats.hpMax;
    p.hp = Math.min(p.hpMax, Math.max(1, (p.hp || 1) + Math.max(0, p.hpMax - oldMax)));
    p.send({ t: 'statsAck', hero: p.hero, stats: p.stats });
  }
  conn.send({ t: 'talentAck', ok: true, key: key, level: talents[key], talents: talents, cost: cost });
}

/* p63：战技学习/升级由服务端钱包结算，客户端不再用本地金币判定
   - 等级以客户端上报为准（与服务端 build 同源），费用按 skills.json 复算
   - 扣费走 wallet.debit，成功/失败都回 skillAck，余额由 walletState 同步 */
function skillCostOf(id, lv) {
  const cfg = G.skillsCfg || { maxLevel: 5, skills: [] };
  const sk = (cfg.skills || []).find(s => s.id === id);
  if (!sk) return null;
  const maxLv = Number(cfg.maxLevel) || 5;
  if (lv >= maxLv) return 0;
  if (lv <= 0) return Math.max(0, Math.round(Number(sk.learnCost) || 0));
  const arr = Array.isArray(sk.upCost) ? sk.upCost : [];
  const raw = arr[lv - 1] != null ? arr[lv - 1] : (arr[arr.length - 1] || 0);
  return Math.max(0, Math.round(Number(raw) || 0));
}
function handleSkillBuy(session, msg) {
  const conn = session.conn;
  const cfg = G.skillsCfg || { maxLevel: 5, skills: [] };
  const id = String(msg.id || '');
  const sk = (cfg.skills || []).find(s => s.id === id);
  if (!sk) return conn.send({ t: 'skillAck', ok: false, code: 'BAD_SKILL', msg: '战技不存在' });
  const maxLv = Number(cfg.maxLevel) || 5;
  const lv = Math.max(0, Math.min(maxLv, Math.round(Number(msg.lv) || 0)));
  if (lv >= maxLv) return conn.send({ t: 'skillAck', ok: false, code: 'MAX', msg: '已满级' });
  const cost = skillCostOf(id, lv);
  const r = hall.wallet.debit(session.pid, { gold: cost }, 'skill', id);
  if (!r.ok) return conn.send({ t: 'skillAck', ok: false, code: r.code, msg: '金币不足（需 ' + cost + '）', cost: cost, gold: r.state && r.state.gold });
  /* p72b：回春诀学习资格随扣费立即落档，不依赖客户端后续属性同步 */
  if (id === 'springmend' && lv === 0) {
    store.updateProfile(session.pid, { learnedSpring: true });
    const p = hall.players.get(session.pid);
    if (p) p.learnSpring = true;
  }
  conn.send({ t: 'skillAck', ok: true, id: id, level: lv + 1, cost: cost, gold: r.state && r.state.gold });
}

/* 开箱：只认服务端发放的宝箱凭据，金币/钻石直接入钱包 */
function handleChestOpen(session, msg) {
  const pid = session.pid;
  const conn = session.conn;
  if (!pid) return;
  const stacks = Array.isArray(msg.stacks) ? msg.stacks.slice(0, 40) : [];
  const used = [];
  let total = 0;
  for (const s of stacks) {
    const lv = Math.max(1, Math.min(99, Math.round(Number(s && s.level) || 1)));
    const want = Math.max(1, Math.min(50, Math.round(Number(s && s.count) || 1)));
    const take = hall.wallet.takeChestEnt(pid, lv, want);
    if (take > 0) { used.push({ level: lv, count: take }); total += take; }
  }
  if (!total) {
    return conn.send({ t: 'chestAck', ok: false, code: 'NO_CHEST', msg: '联机宝箱凭据不足，单机获得的宝箱请回单机开启' });
  }
  let gold = 0, diamond = 0;
  const items = [];
  for (const st of used) {
    for (let i = 0; i < st.count; i++) {
      const r = G.rollChest(st.level);
      gold += Math.max(0, Math.round(r.gold || 0));
      diamond += Math.max(0, Math.round(r.diamond || 0));
      (r.potions || []).forEach(x => {
        items.push({ kind: 'potion', id: x.id, count: x.count });
        try { stacks.grant(pid, 'potion', x.id, x.count); } catch (e) {}
      });
      /* p52：开箱钥匙直接进服务端钥匙账本，不进掉落包 */
      (r.keys || []).forEach(x => hall.keys.add(pid, x.id, x.count || 1));
      (r.equips || []).forEach(tpl => { if (tpl) items.push({ kind: 'equip', tplId: tpl }); });
    }
  }
  hall.wallet.credit(pid, { gold: gold, diamond: diamond }, 'chest', 'open:' + total);
  conn.send({ t: 'chestAck', ok: true, stacks: used, items: items, gold: gold, diamond: diamond });
}

function handleMessage(session, msg) {
  const conn = session.conn;
  const t = msg.t;
  const hallMode = !LEGACY_ROOMS;
  /* p91/p93：客户端从公开快照拿到的是 publicId，回传时统一还原成内部 pid。
     hello 不走这里（令牌校验自己解析 pid）。未知/伪造标识直接报错，不静默进入业务。 */
  if (t !== 'hello' && session && session.authed) {
    const r = pubid.resolveInbound(msg, session.pid);
    if (!r.ok) {
      conn.send({
        t: 'peerErr', code: r.code || 'E_PEER_UNKNOWN', field: r.field || '',
        msg: '身份标识无效或已失效，请刷新页面重试'
      });
      return;
    }
  }

  if (t !== 'hello' && session && !session.pid) {
    if (t === 'ping') { conn.send({ t: 'pong', ts: Date.now() }); return; }
    conn.send({ t: 'helloErr', code: 'E_AUTH_REQUIRED', msg: '请先完成身份握手' });
    return;
  }

  // 大厅模式消息
  if (hallMode) {
    switch (t) {
      case 'hall':
        conn.send(hallPayload());
        return;
      case 'heroSet':
        hall.setHero(session, msg.hero);
        return;
      /* ---- p49 G2：钱包 / 商店 / 宝箱 / 天赋 ---- */
      case 'walletGet':
        hall.wallet.push(session.pid);
        return;
      /* p51：大厅/标题页按需拉取服务端等级，避免本地存档被改写后显示异常等级 */
      case 'levelGet': {
        const prof = leveling.ensureProfile(session.pid);
        conn.send({
          t: 'levelState', level: prof.level, exp: prof.exp || 0,
          need: leveling.expNeed(prof.level), gain: 0, up: 0, synced: true
        });
        return;
      }
      case 'walletLedger':
        conn.send({ t: 'walletLedger', rows: hall.wallet.recent(session.pid, 50) });
        return;
      /* p52：钥匙账本查询（进层/登录后拉取） */
      case 'keyGet': {
        const st = hall.keys.state(session.pid);
        conn.send({ t: 'keyState', keys: st.keys, imported: st.imported, total: st.total });
        return;
      }
      case 'keyMerge': {
        const r = hall.keys.merge(session.pid, msg.keys || {});
        conn.send({ t: 'keyState', keys: r.keys, imported: false, total: r.total, merged: true });
        return;
      }
      case 'walletImport': {
        const r = hall.wallet.importOnce(session.pid, msg.gold, msg.diamond);
        hall.wallet.push(session.pid, r.imported ? { imported: true, capped: r.capped || null } : null);
        return;
      }
      /* ---- p51 G3：邮件与离线消息 ---- */
      case 'mailList':
        conn.send({ t: 'mailList', rows: hall.mail.list(session.pid), state: hall.mail.state(session.pid) });
        return;
      case 'mailState':
        conn.send(Object.assign({ t: 'mailState' }, hall.mail.state(session.pid)));
        return;
      case 'mailRead': {
        const r = hall.mail.read(session.pid, msg.id);
        conn.send({ t: 'mailAck', op: 'read', ok: r.ok, code: r.code || '', mail: r.mail || null, state: hall.mail.state(session.pid) });
        return;
      }
      case 'mailClaim': {
        const r = hall.mail.claim(session.pid, msg.id);
        conn.send({
          t: 'mailAck', op: 'claim', ok: r.ok, code: r.code || '',
          gold: r.gold || 0, diamond: r.diamond || 0, items: r.items || [],
          mail: r.mail || null, state: hall.mail.state(session.pid)
        });
        return;
      }
      case 'mailDelete': {
        const ids = Array.isArray(msg.ids) ? msg.ids.map(String) : [String(msg.id || '')];
        const r = hall.mail.remove(session.pid, ids);
        conn.send({ t: 'mailAck', op: 'delete', ok: true, ids: ids, removed: r.removed, state: hall.mail.state(session.pid) });
        return;
      }
      /* 邮件里的好友申请：通过 / 拒绝，直接联动好友关系 */
      case 'mailAction': {
        const id = String(msg.id || '');
        const mail = store.mailOf(session.pid, id);
        if (!mail || !mail.action || mail.action.type !== 'friend' || mail.action.state !== 'pending') {
          conn.send({ t: 'mailAck', op: 'action', ok: false, code: 'INVALID', state: hall.mail.state(session.pid) });
          return;
        }
        const fromPid = String(mail.action.pid || '');
        const accept = msg.action === 'accept';
        if (accept) hall.social.friendAccept(session, fromPid);
        else hall.social.friendReject(session, fromPid);
        hall.mail.resolveFriend(session.pid, fromPid, accept ? 'accepted' : 'declined');
        conn.send({
          t: 'mailAck', op: 'action', ok: true, id: id,
          action: accept ? 'accepted' : 'declined', state: hall.mail.state(session.pid)
        });
        return;
      }
      /* ---- p54 G4：七日签到 ---- */
      case 'signinState':
        conn.send(hall.signin.state(session.pid));
        return;
      case 'signinClaim': {
        const r = hall.signin.claim(session.pid);
        conn.send({
          t: 'signinAck', op: 'claim', ok: r.ok, code: r.code || '',
          day: r.day || 0, gold: r.gold || 0, diamond: r.diamond || 0,
          state: r.state || hall.signin.state(session.pid)
        });
        return;
      }
      case 'shopBuy':
        handleShopBuy(session, msg);
        return;
      /* ---- p71：每日任务与活跃度（服务端记账，客户端只发领取意图） ---- */
      case 'dailyState':
        if (!session.pid) return;
        conn.send(daily.state(session.pid));
        return;
      case 'dailyClaimTask': {
        if (!session.pid) return;
        const id = String(msg.id || '');
        const r = daily.claimTask(session.pid, id);
        conn.send({
          t: 'dailyAck', op: 'task', ok: r.ok, code: r.code || '', taskId: id,
          gold: r.gold || 0, diamond: r.diamond || 0, state: r.state
        });
        return;
      }
      case 'dailyClaimTier': {
        if (!session.pid) return;
        const tier = Math.round(Number(msg.tier) || 0);
        const r = daily.claimTier(session.pid, tier);
        conn.send({
          t: 'dailyAck', op: 'tier', ok: r.ok, code: r.code || '', tier: tier,
          gold: r.gold || 0, diamond: r.diamond || 0, state: r.state
        });
        return;
      }
      /* p72b：还魂丹库存查询（商店/背包展示用） */
      case 'reviveState':
        if (!session.pid) return;
        conn.send(pillShop.stateOf(session.pid));
        return;
      /* ---- p66：拍卖行（一口价 / 服务端托管） ---- */
      case 'auctionList':
        auction.list(session, msg);
        return;
      case 'auctionSell':
        auction.sell(session, msg);
        return;
      case 'auctionBuy':
        auction.buy(session, msg);
        return;
      case 'auctionCancel':
        auction.cancel(session, msg);
        return;
      /* p81：竞价 / 求购 / 关注 */
      case 'auctionBid':
        auction.bid(session, msg);
        return;
      case 'auctionWatch':
        auction.watch(session, msg);
        return;
      case 'auctionWantedCreate':
        auction.wantedCreate(session, msg);
        return;
      case 'auctionWantedSupply':
        auction.wantedSupply(session, msg);
        return;
      case 'auctionWantedCancel':
        auction.wantedCancel(session, msg);
        return;
      /* p94：求购放宽匹配候选 / 我的寄卖历史 */
      case 'auctionSupplyCandidates':
        auction.supplyCandidates(session, msg);
        return;
      case 'auctionHistory':
        auction.history(session, msg);
        return;
      /* ---- p83：摆摊（竞技场 / 大厅即时小额交易） ---- */
      case 'stallOpen':
        hall.stalls.open(session, msg);
        return;
      case 'stallClose':
        hall.stalls.close(session, msg);
        return;
      case 'stallAdd':
        hall.stalls.add(session, msg);
        return;
      /* p89：批量上架（多选 · 合并 / 逐件 · 服务端逐件校验裁剪） */
      case 'stallAddBatch':
        hall.stalls.addBatch(session, msg);
        return;
      case 'stallRemove':
        hall.stalls.remove(session, msg);
        return;
      case 'stallBuy':
        hall.stalls.buy(session, msg);
        return;
      case 'stallBrowse':
        hall.stalls.browse(session, msg);
        return;
      case 'stallGet':
        hall.stalls.get(session, msg);
        return;
      case 'stallMine':
        hall.stalls.mine(session, msg);
        return;
      case 'stallLedger':
        hall.stalls.ledger(session, msg);
        return;
      case 'stallMap':
        hall.stalls.map(session);
        return;
      /* p89：议价（出价 / 接受 / 拒绝）与离线摆摊汇总确认 */
      case 'stallOffer':
        hall.stalls.offer(session, msg);
        return;
      case 'stallOfferAccept':
        hall.stalls.acceptOffer(session, msg);
        return;
      case 'stallOfferReject':
        hall.stalls.rejectOffer(session, msg);
        return;
      case 'stallSummaryAck':
        hall.stalls.ackSummary(session, msg);
        return;
      /* ---- p83：观战（只读 / 3.5 秒延迟 / 每场 20 人） ---- */
      case 'spectateList':
        hall.spectate.list(session, msg);
        return;
      case 'spectateJoin':
        hall.spectate.join(session, msg);
        return;
      case 'spectateLeave':
        hall.spectate.leave(session, msg);
        return;
      /* p99：观战帧缺口重同步（客户端发现 seq 跳号后请求快照） */
      case 'spectateSync':
        hall.spectate.resync(session, msg);
        return;
      case 'talentBuy':
        handleTalentBuy(session, msg);
        return;
      case 'skillBuy':
        handleSkillBuy(session, msg);
        return;
      /* p61.1：装备账本同步（购买后强化/词条、熔炼删除、穿戴槽位） */
      case 'invSync': {
        const r = inventory.merge(session.pid, msg.items || [], msg.removed || []);
        conn.send({ t: 'invAck', ok: true, count: r.count });
        return;
      }
      case 'chestOpen':
        handleChestOpen(session, msg);
        return;
      case 'enterFloor':
        hall.enterFloor(session, msg.floor, msg);
        log('enterFloor', session.pid, 'mode', msg.mode || session.mode || 'click', 'floor', msg.floor);
        return;
      case 'switchMode':
        hall.switchMode(session, msg.mode);
        return;
      case 'leaveFloor':
        hall.leaveFloor(session);
        return;
      case 'leaveQueue':
        hall.cancelQueue(session);
        return;
      case 'step': {
        if (hall.arena && hall.arena.isBusy(session.pid)) return;
        const f = session.floorRef;
        if (f) f.step(session.pid, msg.x, msg.y);
        return;
      }
      case 'attack': {
        if (hall.arena && hall.arena.isBusy(session.pid)) return;
        const f = session.floorRef;
        if (f) f.attack(session.pid, String(msg.target || ''));
        return;
      }
      case 'take': {
        const f = session.floorRef;
        if (f) f.take(session.pid, String(msg.id || ''));
        return;
      }
      case 'stairs': {
        const f = session.floorRef;
        // p44：dir='down' 表示下楼，不要求清怪
        if (f) f.stairs(session.pid, msg && msg.dir);
        return;
      }
      case 'teamInvite':
        hall.invite(session, String(msg.pid || ''));
        return;
      case 'teamAccept':
        hall.accept(session, String(msg.fromPid || ''));
        return;
      case 'teamDecline':
        hall.decline(session, String(msg.fromPid || ''));
        return;
      case 'teamLeave': {
        const p = hall.players.get(session.pid);
        if (p) hall.leaveTeam(p, false);
        return;
      }
      case 'teamKick':
        hall.kick(session, String(msg.targetPid || msg.pid || ''), msg);
        return;
      /* ---- Phase C：回合制组队战斗 ---- */
      case 'tbStart': {
        /* p82：家园低等级可用「快速结算」开关，服务端按等级再次判定，避免高等级绕过 */
        const floor0 = session.floorRef;
        const isHome = !!(floor0 && floor0.home);
        const quick = isHome && !!msg.quick && hall.home && hall.home.caps(session.pid).quickUnlocked;
        hall.battles.start(session, String(msg.target || ''), { tbVer: msg.tbVer, clientSeq: msg.clientSeq, quick: quick });
        return;
      }
      case 'tbAct':
        /* p83：观战只读 —— 观战者不能对战局下指令 */
        if (hall.spectate && hall.spectate.isViewer(session.pid)) {
          conn.send({ t: 'tbDenied', code: 'SPECTATOR_READONLY', msg: '观战中不能操作' });
          return;
        }
        if (hall.arena && hall.arena.inBattle(session.pid)) hall.arena.act(session, msg);
        else hall.battles.act(session, msg);
        return;
      case 'tbWaitCancel':
        hall.battles.cancelWait(session, String(msg.target || ''));
        return;
      case 'tbQuit': {
        const p = hall.players.get(session.pid);
        if (p) {
          if (hall.arena && hall.arena.inBattle(p.pid)) hall.arena.leave(p.pid);
          else hall.battles.leave(p.pid, 'quit');
        }
        return;
      }
      case 'tbState':
        if (hall.arena && hall.arena.inBattle(session.pid)) conn.send(hall.arena.state(hall.arena.byPid.get(session.pid), session.pid));
        else hall.battles.resync(session);
        return;
      case 'tbAuto':
        if (hall.arena && hall.arena.inBattle(session.pid)) {
          const b = hall.arena.byPid.get(session.pid);
          if (b && b.teamBattle && typeof b.auto === 'function') b.auto(session.pid, msg);
          return;
        }
        hall.battles.auto(session, msg);
        return;
      /* ---- p35：竞技场 1v1 ---- */
      case 'arenaList':
        conn.send(hall.arena.list(session));
        return;
      /* p95：赛季段位 / 排名 / 奖励领取（奖励走现有邮箱与钱包，幂等） */
      case 'seasonInfo':
        conn.send(Object.assign({ t: 'seasonInfo', ts: Date.now() }, season.info(session.pid)));
        return;
      case 'seasonRank':
        conn.send(Object.assign({ ts: Date.now() }, season.rankPayload(session.pid, msg.scope, msg.page)));
        return;
      case 'seasonClaim':
        conn.send(Object.assign({ t: 'seasonClaimAck', ts: Date.now() }, season.claim(session.pid, msg.seasonId)));
        return;
      case 'arenaChallenge':
        hall.arena.challenge(session, String(msg.pid || ''));
        return;
      case 'arenaAnswer':
        hall.arena.answer(session, String(msg.fromPid || ''), !!msg.ok);
        return;
      /* ---- p67：竞技场地图 队伍 PK（KOF 串行 1v1）；p80：mode=team 为同屏团队战 ---- */
      case 'pkChallenge':
        hall.arena.teamChallenge(session, String(msg.pid || ''), msg.mode);
        return;
      case 'pkAnswer':
        hall.arena.teamAnswer(session, String(msg.fromPid || ''), !!msg.ok);
        return;
      case 'leave':
        hall.leaveHall(session);
        session.room = null; session.roomRef = null;
        hall.cancelQueue(session, true);
        conn.send({ t: 'left' });
        scheduleHallBroadcast();
        return;
      case 'create': case 'join': case 'start': case 'kick': case 'stairsVote':
        conn.send({ t: 'notice', msg: '当前为共享大厅模式，不再使用房间码' });
        return;
      case 'stats': {
        const p = hall.players.get(session.pid);
        if (p) {
          updateStats(p, msg);
          if (msg.card) {
            p.card = msg.card;
            hall.social.syncInv(p.pid, msg.card);
            if (Array.isArray(msg.card.gear)) {
              store.updateProfile(p.pid, {
                cardGear: msg.card.gear.slice(0, 6).map(g => ({
                  slot: g.slot, name: String(g.name || '').slice(0, 14),
                  rarity: Math.max(0, Math.min(6, Number(g.rarity) || 0))
                }))
              });
            }
          }
        }
        return;
      }
      /* ---- B2：资料卡 / 交易 / 聊天 ---- */
      case 'profileGet':
        hall.social.card(session, msg.pid);
        return;
      case 'tradeAsk':
        if (moderation.checkTrade(session)) return;
        if (msg.card) hall.social.syncInv(session.pid, msg.card);
        hall.social.ask(session, msg.pid);
        return;
      case 'tradeAnswer':
        if (moderation.checkTrade(session)) return;
        if (msg.card) hall.social.syncInv(session.pid, msg.card);
        hall.social.answer(session, msg.fromPid, !!msg.ok);
        return;
      case 'tradeOffer':
        if (msg.card) hall.social.syncInv(session.pid, msg.card);
        hall.social.offer(session, msg.items, msg.gold);
        return;
      case 'tradeReady':
        if (msg.card) hall.social.syncInv(session.pid, msg.card);
        hall.social.ready(session, !!msg.ready);
        return;
      case 'tradeCancel':
        hall.social.cancelBy(session.pid, 'cancel', true);
        hall.social.notice(session, '交易已取消');
        return;
      case 'chatSend':
        /* p83：观战者只能在世界 / 队伍频道发言，禁止私聊打扰对战双方 */
        if (hall.spectate && hall.spectate.isViewer(session.pid) && msg.ch === 'dm') {
          conn.send({ t: 'chatErr', code: 'SPECTATE_DM_BLOCK', msg: '观战中不能私聊对战双方，请在世界或队伍频道交流' });
          return;
        }
        if (moderation.checkChat(session, msg)) return;
        hall.social.chatSend(session, msg);
        return;
      case 'chatHistory':
        hall.social.history(session, msg);
        return;
      case 'chatRead':
        hall.social.chatRead(session, msg);
        return;
      case 'blockSet':
        hall.social.setBlock(session, msg.pid, !!msg.on);
        return;
      case 'friendList':
        hall.social.friendList(session);
        return;
      case 'friendAdd':
        hall.social.friendAdd(session, String(msg.pid || ''));
        return;
      case 'friendAccept':
        hall.social.friendAccept(session, String(msg.pid || msg.fromPid || ''));
        return;
      case 'friendReject':
        hall.social.friendReject(session, String(msg.pid || msg.fromPid || ''));
        return;
      case 'friendDel':
        hall.social.friendDel(session, String(msg.pid || ''));
        return;
      case 'blockList':
        hall.social.blockList(session);
        return;
      case 'reportSend':
        moderation.report(session, msg);
        return;
      case 'cardSync': {
        const p = hall.players.get(session.pid);
        if (p && msg.card) { p.card = msg.card; hall.social.syncInv(p.pid, msg.card); }
        return;
      }
      /* p34：全服排行榜（真人 / AI 分榜，每页 20，60 秒缓存）
         p35：真人榜支持按战力 / 竞技胜场排序 */
      case 'rankGet': {
        conn.send(Object.assign({ t: 'rankData', ts: Date.now() },
          rank.get(msg.board, msg.page, session.pid, msg.sort)));
        return;
      }
      /* p46：单人排行榜（服务端记录 + 基础校验） */
      case 'soloRankReport': {
        const r = soloRank.report(session, msg);
        conn.send(Object.assign({ t: 'soloRankAck', ts: Date.now() }, r));
        return;
      }
      case 'soloRankGet':
        conn.send(Object.assign({ t: 'soloRankData', ts: Date.now() }, soloRank.get(msg.page, session.pid)));
        return;
      /* p46：队伍洞窟（队长消耗钥匙开启，全队进入队伍私有实例） */
      case 'caveOpen':
        hall.openCave(session, msg);
        return;
      /* p65：联机囚笼石门（队长消耗卷轴，全队进入副本） */
      case 'instOpen':
        hall.openInst(session, msg);
        return;
      /* p70：家园（布置 / 发布托管 / 访客 / 领取） */
      case 'homeGet': {
        const target = String(msg.pid || session.pid);
        const home = hall.home.ensure(target);
        conn.send({
          t: 'homeState', reqId: msg.reqId || 0, ok: true,
          mine: target === session.pid,
          home: hall.home.view(home, session.pid),
          caps: hall.home.caps(session.pid),
          wallet: hall.wallet.state(session.pid)
        });
        return;
      }
      case 'homeTemplates': {
        conn.send({ t: 'homeTemplatesAck', reqId: msg.reqId || 0, ok: true, rows: hall.home.templates(session.pid) });
        return;
      }
      case 'homeTemplateApply': {
        const r = hall.home.applyTemplate(session.pid, String(msg.templateId || ''));
        conn.send(Object.assign({ t: 'homeTemplateAck', reqId: msg.reqId || 0, templateId: msg.templateId || '' }, r));
        return;
      }
      case 'homeSaveDraft': {
        const r = hall.home.saveDraft(session.pid, msg.layout);
        conn.send({ t: 'homeDraftAck', reqId: msg.reqId || 0, ok: !!r.ok, budget: r.budget, errors: r.errors || [], draft: r.draft });
        return;
      }
      case 'homeValidate': {
        const r = hall.home.validate(session.pid, msg.layout);
        conn.send({ t: 'homeValidateAck', reqId: msg.reqId || 0, ok: !!r.ok, errors: r.errors || [], budget: r.budget });
        return;
      }
      case 'homePublish': {
        const r = hall.home.publish(session.pid, msg.layout, msg.name);
        conn.send(Object.assign({ t: 'homePublishAck', reqId: msg.reqId || 0 }, r));
        return;
      }
      case 'homeUnpublish': {
        const r = hall.home.unpublish(session.pid);
        conn.send(Object.assign({ t: 'homeUnpublishAck', reqId: msg.reqId || 0 }, r));
        return;
      }
      case 'homeEnter': {
        const r = hall.home.enter(session, String(msg.homePid || msg.pid || ''));
        conn.send(Object.assign({ t: 'homeEnterAck', reqId: msg.reqId || 0 }, r));
        return;
      }
      case 'homeHeal': {
        const f = session.floorRef;
        if (!f || !f.home) { conn.send({ t: 'homeHealAck', ok: false, code: 'NO_HOME' }); return; }
        f.homeHeal(session.pid, msg.amount);
        return;
      }
      case 'homeLeave': {
        const r = hall.home.leave(session.pid, msg.result || 'left');
        conn.send(Object.assign({ t: 'homeLeft', reqId: msg.reqId || 0 }, r));
        return;
      }
      case 'homeClaim': {
        const p = hall.players.get(session.pid);
        const visitId = String(msg.visitId || (p && p.floor && p.floor.home ? p.floor.home.visitId : ''));
        const r = hall.home.claim(session.pid, visitId, String(msg.rewardId || ''));
        conn.send(Object.assign({ t: 'homeClaimAck', reqId: msg.reqId || 0, rewardId: msg.rewardId || '', visitId: visitId }, r));
        return;
      }
      case 'homeVisits':
        conn.send({ t: 'homeVisitsAck', reqId: msg.reqId || 0, ok: true, rows: hall.home.visitsOf(session.pid) });
        return;
      case 'homeList':
        conn.send({ t: 'homeListAck', reqId: msg.reqId || 0, ok: true, rows: hall.home.list(session.pid) });
        return;
      /* p88：访客点赞 / 留言 / 家园排行 */
      case 'homeLike': {
        const r = hall.home.like(session.pid, String(msg.homePid || msg.pid || ''));
        conn.send(Object.assign({ t: 'homeLikeAck', reqId: msg.reqId || 0 }, r));
        return;
      }
      case 'homeComment': {
        const r = hall.home.comment(session.pid, String(msg.homePid || msg.pid || ''), msg.text);
        conn.send(Object.assign({ t: 'homeCommentAck', reqId: msg.reqId || 0 }, r));
        return;
      }
      case 'homeComments': {
        const r = hall.home.comments(String(msg.homePid || msg.pid || session.pid), session.pid);
        conn.send(Object.assign({ t: 'homeCommentsAck', reqId: msg.reqId || 0 }, r));
        return;
      }
      case 'homeCommentDelete': {
        const r = hall.home.deleteComment(session.pid, String(msg.homePid || session.pid), String(msg.commentId || msg.id || ''));
        conn.send(Object.assign({ t: 'homeCommentDeleteAck', reqId: msg.reqId || 0 }, r));
        return;
      }
      case 'homeRank': {
        const board = msg.board === 'likes' ? 'likes' : 'speed';
        conn.send({ t: 'homeRankData', reqId: msg.reqId || 0, ok: true, board: board, top: hall.home.rank(board) });
        return;
      }
      case 'caveExit':
        hall.exitCave(session);
        return;
      case 'ping': conn.send({ t: 'pong', ts: Date.now() }); return;
      default: break;
    }
  }

  // 房间制（LEGACY_ROOMS=1）或公共消息
  switch (t) {
    case 'hello': {
      /* p91：先校验会话令牌与 pid 的绑定关系；公开快照不再回传可冒用的 pid */
      const cardInfo = (msg.card && typeof msg.card === 'object') ? msg.card : {};
      const claimItems = [];
      const pushItem = (it) => {
        if (!it || claimItems.length >= 64 || it.uid == null || it.tplId == null) return;
        claimItems.push({ uid: String(it.uid).slice(0, 64), tplId: Math.round(Number(it.tplId) || 0) });
      };
      if (Array.isArray(cardInfo.gear)) cardInfo.gear.forEach(pushItem);
      if (Array.isArray(cardInfo.items)) cardInfo.items.forEach(pushItem);
      const authMsg = {
        pid: String(msg.pid || '').slice(0, 40) || ('p' + Math.random().toString(36).slice(2, 10)),
        token: msg.token || msg.authToken || '',
        /* p96：客户端本机持久化的设备指纹，参与 legacy 重绑的来源校验 */
        deviceId: String(msg.deviceId || msg.device || '').slice(0, 128),
        /* p101：未绑定老档案的本地存档持有证明 + 管理员一次性迁移码 */
        claimCode: String(msg.claimCode || '').slice(0, 64),
        claim: (msg.card && typeof msg.card === 'object') ? {
          name: String(msg.name || '').slice(0, 32),
          hero: String(msg.hero || '').slice(0, 16),
          maxFloor: Math.round(Number(msg.maxFloor) || 0),
          gold: cardInfo.gold,
          diamond: cardInfo.diamond,
          items: claimItems
        } : undefined
      };
      const ar = auth.authenticate(session, authMsg);
      if (!ar.ok) {
        conn.send({ t: 'helloErr', code: ar.code || 'E_AUTH', msg: '身份校验失败，请刷新页面使用最新客户端重试' });
        log('hello rejected', authMsg.pid, ar.code || 'E_AUTH');
        return;
      }
      const pid = ar.pid;
      session.pid = pid;
      session.authed = true;
      session.token = ar.token;
      session.publicId = ar.publicId;
      /* p69：客户端每次握手都带单人昵称，校验通过即以它为准（老账号的联机昵称被覆盖）
         p103：认领/迁移老档案时昵称属于档案资产，必须保留原值，不能被新浏览器的临时昵称覆盖
         p104：档案已有昵称时，普通令牌登录（含换设备 / 无本地存档）同样不得用客户端临时昵称改写；
               只有首次绑定/认领（档案无昵称）才写入昵称 */
      const storedPre = store.profile(pid);
      const oldName = String((storedPre && storedPre.name) || '');
      const claiming = !!ar.claimed;
      /* p105：首次建档（本次 hello 才建立账号）才允许用客户端本地存档做种子 */
      const firstBuild = !!ar.created;
      const keepName = !!oldName;
      const nick = normNick(msg.name);
      if (keepName) session.name = oldName;
      else if (nick) session.name = nick;
      /* p105：角色 / 构筑 / 装备摘要以服务端档案为唯一来源
         - 档案已有对应字段：普通令牌登录（含认领后的所有登录 / 换设备 / 刷新）忽略客户端上报值
         - 首次建档或档案缺该字段：才用客户端本地存档种子
         - 正常玩法改角色 / 构筑仍走 heroSet / stats 等原有协议，这里不一刀切禁写 */
      const storedHero = String(storedPre.hero || '');
      const hasStoredHero = !firstBuild && !!storedHero;
      const hasStoredBuild = !firstBuild && !!storedPre.build &&
        typeof storedPre.build === 'object' && Object.keys(storedPre.build).length > 0;
      const hasStoredGear = Array.isArray(storedPre.cardGear) && storedPre.cardGear.length > 0;
      /* p103：认领以老档案为准，新浏览器上报的角色 / 层数 / 装备不能覆盖档案原值 */
      const heroSrc = claiming ? storedHero : (hasStoredHero ? storedHero : String(msg.hero || ''));
      session.hero = heroSrc || session.hero;
      session.maxFloor = claiming
        ? Math.max(1, Math.min(100, Math.round(Number(storedPre.maxFloor) || 1)))
        : Math.max(1, Math.min(100, Math.round(Number(msg.maxFloor) || 1)));
      const profPre = leveling.ensureProfile(pid);
      const statBuild = (claiming || hasStoredBuild) ? (storedPre.build || {}) : msg.build;
      const statHero = (claiming || hasStoredHero) ? (storedHero || msg.hero) : msg.hero;
      session.stats = computeStats(statBuild, statHero, profPre.level).stats;
      session.build = (claiming || hasStoredBuild) ? (storedPre.build || session.build) : (msg.build || session.build);
      session.mode = (msg.mode === 'turn' ? 'turn' : (session.mode || 'click'));
      const profPatch = { hero: session.hero || 'sheng' };
      if (keepName) { /* p103/p104：档案已有昵称时保留原值，任何登录路径都不写入客户端临时昵称 */ }
      else if (nick) profPatch.name = nick;
      else if (!oldName) profPatch.name = session.name || ('游侠' + String(pid).slice(-3));
      const prof = store.updateProfile(pid, profPatch);
      // p49 G1/G2：登录即完成等级迁移与钱包首次导入（幂等，重复登录不重复发放）
      const card = msg.card || {};
      const imported = claiming ? { imported: false } : hall.wallet.importOnce(pid, card.gold, card.diamond);
      hall.wallet.push(pid, imported.imported ? { imported: true, capped: imported.capped || null } : null);
      /* p105：只有首次建档（档案无构筑）才写入客户端构筑；已有构筑以服务端为准 */
      if (!claiming && !hasStoredBuild && msg.build) store.updateProfile(pid, { build: msg.build });
      /* p61.1：首次登录把旧客户端背包/穿戴装备并入服务端装备账本（幂等）
         p103：认领时老档案已有权威装备账本，不合并新浏览器的临时背包
         p105：importCard 只在首次建档执行一次；令牌登录 / 换设备 / 刷新不再导入临时背包 */
      if (!claiming && msg.card) inventory.importCard(pid, msg.card, { seed: firstBuild });
      // p34：排行榜需要 6 件装备名称与品质（不含 uid / 金币）
      /* p105：档案已有装备摘要时以档案为准，客户端临时摘要不得覆盖 */
      if (!claiming && !hasStoredGear && msg.card && Array.isArray(msg.card.gear)) {
        store.updateProfile(pid, {
          cardGear: msg.card.gear.slice(0, 6).map(g => ({
            slot: g.slot, name: String(g.name || '').slice(0, 14),
            rarity: Math.max(0, Math.min(6, Number(g.rarity) || 0))
          }))
        });
      }
      store.raiseMaxFloor(pid, session.maxFloor);
      /* p51：等级/经验以服务端档案为准，登录即下发，避免大厅沿用本地被篡改的等级 */
      const lvProf = leveling.ensureProfile(pid);
      conn.send({
        t: 'hello', pid, publicId: ar.publicId, token: ar.token, profile: prof, mode: LEGACY_ROOMS ? 'legacy' : 'hall',
        level: lvProf.level, exp: lvProf.exp || 0, need: leveling.expNeed(lvProf.level),
        /* p101：老档案认领成功时告知客户端（仅一次性提示，不含任何档案秘密） */
        claimed: ar.claimed ? true : undefined,
        /* p102：登录即下发服务端堆叠账本，客户端行囊按 me.stacks 校准（买完/刷新后都不丢） */
        me: hall.stalls ? hall.stalls.stackState(pid) : null
      });
      /* p61.1：下发服务端装备账本；客户端合并缺失装备后回传完整快照 */
      conn.send(Object.assign({ t: 'invState' }, inventory.snapshot(pid)));
      if (!LEGACY_ROOMS) {
        conn.send(hallPayload());
        hall.social.onHello(session);
        /* p89：上线补发离线期间结束摊位的成交 / 退还汇总（客户端确认后不再重复） */
        try {
          const sum = hall.stalls.summaryOnLogin(pid);
          if (sum) conn.send(Object.assign({ t: 'stallSummary' }, sum));
        } catch (e) { console.error('[stall] summary failed', e.message); }
        conn.send({ t: 'mailState', unread: hall.mail.state(pid).unread, total: hall.mail.state(pid).total, cap: hall.mail.state(pid).cap });
        /* p66：登录下发拍卖摘要（在售/每日次数/钱包），客户端不必先开面板 */
        conn.send({ t: 'auctionState', summary: true, rows: [], me: auction.me(pid), serverTs: Date.now() });
        /* p53：下发服务端商品价格，客户端展示与扣费从此保持同一份数据 */
        conn.send({ t: 'shopPrices', keys: shop.KEY_PRICES, keyDiamond: shop.KEY_DIAMOND });
        /* p54 G4：登录即下发签到状态，大厅可直接显示「今日可签」 */
        conn.send(hall.signin.state(pid));
        /* p71：每日任务 / 活跃度 / 临时限制状态 */
        conn.send(daily.state(pid));
        conn.send(moderation.muteState(pid));
        /* p72b：还魂丹库存随登录下发，商店/战斗前可直接显示 */
        conn.send(pillShop.stateOf(pid));
      }
      log('hello', pid, session.name || '', LEGACY_ROOMS ? 'legacy' : 'hall');
      // p35：断线重连回到竞技场战斗（30 秒内）
      if (!LEGACY_ROOMS) {
        const ap = hall.players.get(pid);
        if (ap) {
          ap.ws = conn; ap.session = session; ap.offlineSince = 0;
          if (ap.offlineTimer) { clearTimeout(ap.offlineTimer); ap.offlineTimer = null; }
          /* p51/p52：战斗引用自愈 —— 战斗已不存在/已结算但玩家仍挂着 battleId 时清掉，再按非战斗状态复活 */
          const ab = ap.battleId ? hall.battles.byPid.get(pid) : null;
          if (ap.battleId && (!ab || ab.phase === 'settled' || ab.ended) && !(hall.arena && hall.arena.inBattle(pid))) {
            ap.battleId = null;
          }
          /* p51/p52：刷新重连回原层时解除倒地并回血；hp<=1 的卡血也一并修复 */
          /* p61.1：先把竞技场残血档合入，再做倒地修复，避免残血被满血覆盖 */
          try {
            const carry = require('./hpstate').arenaCarry(store.profile(pid), ap.hp, ap.hpMax);
            if (carry.used) ap.hp = carry.hp;
          } catch (e) {}
          hall.reviveIfIdle(ap);
          /* p52：会话层恢复原楼层，保证重连后布局/位置/血量快照一致（客户端不必再手动进层） */
          if (ap.floor && !session.floorRef) {
            session.floorRef = ap.floor;
            session.inHall = false;
            try { ap.floor.reattach(ap); ap.floor.sendLayout(ap); } catch (e) { console.error('[hello] reattach floor failed', e.message); }
          }
          /* p54：重连后由服务端下发权威血量；残血保留，只有 0/1 血才在 reviveIfIdle 中回满 */
          hall.pushHp(ap);
          hall.arena.onOnline(ap);
          /* p98：登录时机对账 —— 清理 battleId / pkBusy / 团队战残留等孤儿引用 */
          if (hall.integrity) hall.integrity.reconcile('login:' + pid, {});
        }
        /* p83：观战断线重连 —— 补发最新延迟帧或观战结算 */
        if (hall.spectate) hall.spectate.onOnline(pid, conn);
      }
      break;
    }
    case 'create': {
      if (session.room) return conn.send({ t: 'notice', msg: '你已在房间中' });
      const floor = nowFloor(msg.floor || session.maxFloor || 1);
      const player = newPlayer(session, msg);
      const code = makeCode(rooms);
      const room = new Room(code, player);
      room.floor = floor;
      rooms.set(code, room);
      session.room = code; session.roomRef = room;
      store.raiseMaxFloor(player.pid, Math.max(floor, player.maxFloor));
      player.send({ t: 'room', room: room.publicState(), you: player.pid, code });
      log('create room', code, 'by', player.pid, player.name, 'floor', floor);
      break;
    }
    case 'join': {
      const code = String(msg.code || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) return conn.send({ t: 'notice', msg: '房间不存在：' + code });
      const existing = room.players.get(session.pid);
      if (existing) {
        existing.ws = conn; existing.offlineSince = 0;
        const calc = computeStats(msg.build, msg.hero || existing.hero);
        existing.hero = calc.hero;
        existing.stats = calc.stats;
        existing.hpMax = existing.stats.hpMax;
        existing.hp = Math.min(existing.hpMax, Math.max(1, existing.hp));
        if (session.room && session.room !== code && session.roomRef) session.roomRef.removePlayer(session.pid, 'left');
        session.room = code; session.roomRef = room;
        conn.send({ t: 'room', room: room.publicState(), you: existing.pid, code });
        room.sendLayout(existing);
        room.broadcast({ t: 'room', room: room.publicState() });
        log('rejoin', code, existing.pid);
        return;
      }
      if (room.players.size >= MAX_PLAYERS) return conn.send({ t: 'notice', msg: '房间已满（2 人）' });
      if (room.state !== 'lobby') return conn.send({ t: 'notice', msg: '这一局已经开始，请等下一局' });
      const player = newPlayer(session, msg);
      room.addPlayer(player);
      session.room = code; session.roomRef = room;
      store.raiseMaxFloor(player.pid, player.maxFloor);
      room.broadcast({ t: 'room', room: room.publicState() });
      log('join room', code, player.pid, player.name);
      break;
    }
    case 'pick': {
      const room = findRoomOf(session);
      if (!room) return;
      const p = room.players.get(session.pid);
      if (!p) return;
      const calc = computeStats(msg.build, msg.hero || p.hero);
      p.hero = calc.hero;
      p.stats = calc.stats;
      p.hpMax = p.stats.hpMax;
      p.hp = Math.min(p.hpMax, Math.max(1, p.hp));
      p.send({ t: 'statsAck', hero: p.hero, stats: p.stats });
      room.broadcast({ t: 'room', room: room.publicState() });
      break;
    }
    case 'stats': {
      const room = findRoomOf(session);
      if (!room) return;
      const p = room.players.get(session.pid);
      if (!p) return;
      updateStats(p, msg);
      break;
    }
    case 'start': {
      const room = findRoomOf(session);
      if (!room) return conn.send({ t: 'notice', msg: '先创建房间' });
      if (room.hostPid !== session.pid) return conn.send({ t: 'notice', msg: '只有房主可以开始' });
      const floor = nowFloor(msg.floor || room.floor || 1);
      if (floor >= 100) return conn.send({ t: 'notice', msg: '第 100 层为最终 BOSS，仅支持单机' });
      room.start(floor);
      log('start room', room.code, 'floor', floor, 'players', room.players.size);
      break;
    }
    case 'step': {
      const room = findRoomOf(session);
      if (room) room.step(session.pid, msg.x, msg.y);
      break;
    }
    case 'attack': {
      const room = findRoomOf(session);
      if (room) room.attack(session.pid, String(msg.target || ''));
      break;
    }
    case 'take': {
      const room = findRoomOf(session);
      if (room) room.take(session.pid, String(msg.id || ''));
      break;
    }
    case 'stairs': {
      const room = findRoomOf(session);
      if (room) room.stairs(session.pid);
      break;
    }
    case 'stairsVote': {
      const room = findRoomOf(session);
      if (room) room.stairsVoteCast(session.pid, !!msg.agree);
      break;
    }
    case 'kick': {
      const room = findRoomOf(session);
      if (!room) return;
      if (room.hostPid !== session.pid) return conn.send({ t: 'notice', msg: '只有房主可以踢人' });
      const target = room.players.get(String(msg.pid || ''));
      if (!target || target.pid === session.pid) return;
      target.send({ t: 'kicked' });
      room.removePlayer(target.pid, 'kick');
      for (const s of sessions) {
        if (s.pid === target.pid && s.room === room.code) { s.room = null; s.roomRef = null; }
      }
      log('kick', target.pid, 'from', room.code);
      break;
    }
    case 'leave': {
      const room = findRoomOf(session);
      if (room) room.removePlayer(session.pid, 'left');
      session.room = null; session.roomRef = null;
      conn.send({ t: 'left' });
      break;
    }
    case 'ping': conn.send({ t: 'pong', ts: Date.now() }); break;
    default: break;
  }
}

const conns = attach(server, '/ws', (conn) => {
  const req = conn.req || {};
  const hdr = req.headers || {};
  const session = {
    conn, pid: '', name: '', hero: 'sheng', maxFloor: 1, stats: null, build: null,
    mode: 'click', lastModeAt: 0, queueMode: '',
    room: null, roomRef: null, floorRef: null, floorNum: 0, queueFloor: 0, inHall: false,
    /* p96：来源指纹（仅服务端使用，不进入任何下行帧）
       p101：真实客户端 IP 从可信代理头解析，避免 Nginx 后全站共用 127.0.0.1 */
    ip: clientip.clientIp(req),
    ua: String(hdr['user-agent'] || '').slice(0, 160)
  };
  sessions.add(session);
  /* p93：所有下行帧统一过脱敏层（含广播、定时推送、观战帧、摊位地图广播） */
  pubid.wrapConn(conn, function () { return session.pid; });
  conn.onmessage = (text) => {
    let msg;
    try { msg = JSON.parse(text); } catch (e) { return; }
    if (!msg || typeof msg.t !== 'string') return;
    try { handleMessage(session, msg); }
    catch (e) { console.error('[ws] message error', msg.t, e); conn.send({ t: 'notice', msg: '服务端处理异常：' + msg.t }); }
  };
  conn.onclose = () => {
    sessions.delete(session);
    if (!LEGACY_ROOMS) {
      if (session.pid && hall.spectate) hall.spectate.onOffline(session.pid);
      hall.markOffline(session);
      scheduleHallBroadcast();
    } else {
      const room = findRoomOf(session);
      if (room) {
        const p = room.players.get(session.pid);
        if (p) {
          p.ws = null;
          p.offlineSince = Date.now();
          room.broadcast({ t: 'room', room: room.publicState() });
          setTimeout(() => {
            const r = rooms.get(room.code);
            if (!r) return;
            const pp = r.players.get(p.pid);
            if (pp && !pp.ws && Date.now() - (pp.offlineSince || 0) >= PLAYER_TIMEOUT - 500) {
              r.removePlayer(p.pid, 'timeout');
              if (r.players.size === 0) closeRoom(r.code);
            }
          }, PLAYER_TIMEOUT);
        }
      }
    }
    log('disconnect', session.pid || '(未握手)');
  };
  conn.send({ t: 'welcome', ts: Date.now(), ttl: 0 });
});

function closeRoom(code) {
  const r = rooms.get(code);
  if (!r) return;
  r.destroy();
  rooms.delete(code);
  log('room closed', code);
}

/* 心跳：25s 一次 ping，两轮无响应断开 */
setInterval(() => {
  for (const c of conns) {
    if (!c.alive) { c.close(1001, 'heartbeat'); continue; }
    c.alive = false;
    c.ping();
  }
}, 25000).unref?.();

/* 大厅：共享楼层 10Hz 快照；大厅计数 3s 广播；15s 清理空层/过期层 */
if (!LEGACY_ROOMS) {
  const tick = setInterval(() => hall.tick(), 100);
  if (tick.unref) tick.unref();
  const hb = setInterval(() => broadcastHall(), 3000);
  if (hb.unref) hb.unref();
  /* p66：拍卖到期扫描每 5 秒一次；返回邮件满时每分钟重试 */
  const at = setInterval(() => auction.tick(), 5000);
  if (at.unref) at.unref();
  /* p71：举报临时限制到期清理（惰性判定之外的兜底） */
  const mt = setInterval(() => moderation.tick(), 30000);
  if (mt.unref) mt.unref();
  /* p95：赛季到期扫描（每分钟一次；正常切季由 season.ensure 惰性推进） */
  const st = setInterval(() => {
    try { season.ensure(); season.deliverRewards(season.state.archive[season.state.archive.length - 1]); }
    catch (e) { console.error('[season] tick failed', e.message); }
  }, 60000);
  if (st.unref) st.unref();
}

process.on('SIGTERM', () => { log('SIGTERM, flush & exit'); store.flush(); aiProfiles.flush(); try { season.flush(); } catch (e) {} process.exit(0); });
process.on('SIGINT', () => { log('SIGINT, flush & exit'); store.flush(); aiProfiles.flush(); try { season.flush(); } catch (e) {} process.exit(0); });
process.on('uncaughtException', (e) => { console.error('[fatal]', e); });
process.on('unhandledRejection', (e) => { console.error('[rejection]', e); });

store.load();
/* p95：赛季定位 / 跨季结算（必须在 store.load 之后，奖励要写邮箱与钱包） */
try { season.ensure(); season.deliverRewards(season.state.archive[season.state.archive.length - 1]); } catch (e) { console.error('[season] init failed', e.message); }
/* p66：加载后恢复在售挂单 / 过期退回 / 半成交对账；顺序必须在 store.load 之后 */
try { auction.recover(); } catch (e) { console.error('[auction] recover failed', e.message); }
/* p70：家园恢复（负托管修正 / 超时实例过期 / 旧实例清理） */
try { hall.home.recover(); } catch (e) { console.error('[home] recover failed', e.message); }
/* p83：摆摊恢复（超时摊位自动收摊 / 退回重试 / 装备托管锁重建） */
try { hall.stalls.recover(); } catch (e) { console.error('[stall] recover failed', e.message); }
/* p92：运维巡检（只读 store / 备份状态 / 内存 / ws 连接；不改玩法与协议） */
ops.init({
  store: store, hall: hall, auction: auction, sessions: sessions,
  getConns: function () { return conns; },
  startedAt: startedAt, legacy: LEGACY_ROOMS
});
ops.start();
server.listen(PORT, HOST, () => {
  log('千层魔塔联机服务启动 ws://' + HOST + ':' + PORT + '/ws');
  log('模式', LEGACY_ROOMS ? 'LEGACY_ROOMS 房间制' : '共享大厅（每层上限 ' + hall.cap + ' 人）');
  log('数据目录', store.DATA_DIR);
  log('LLM', llm.enabled ? ('已启用 ' + (process.env.ARK_MODEL || 'deepseek-v4-1-flash-261214')) : '未配置 ARK_API_KEY（全部走模板降级）');
});
