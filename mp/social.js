/* 联机 B2：玩家资料卡 / 交易 / 聊天 / 屏蔽 / 举报
   - 资料卡：公开部分（角色、层数、状态、战力、基础属性、装备概览）
             详细词条 / 天赋 / 当前血量仅同队可见；金币、背包、任务、内部 id 不下发
   - 交易：同层发起 → 双方放装备与金币 → 服务端按物品 uid 锁定 → 双方确认后原子交换
            成交写 trade_journal；拒绝 / 取消 / 掉线 / 超时一律解锁
   - 聊天：世界 / 队伍 / 私聊；限频、同文去重、屏蔽双向、举报落盘、历史与未读补发 */
const store = require('./store');
const leveling = require('./leveling');
const inventory = require('./inventory');

const BAG_MAX = 999;            // 与服务端背包上限一致（state.js 的 999 格）
const ITEM_MAX = 6;             // 单次交易最多放 6 件装备
const WORLD_RATE_MS = 2000;     // 世界 1 条 / 2 秒
const P2P_RATE_MS = 1000;       // 队伍 / 私聊 1 条 / 1 秒
const DUP_MS = 10000;           // 同文 10 秒去重
const TEXT_MAX = 120;
const TRADE_IDLE_MS = 90000;    // 交易 90 秒无操作自动取消
const ASK_TTL_MS = 30000;       // 交易请求 30 秒有效
const WORLD_KEEP = 200;
const THREAD_KEEP = 80;
const UID_BASE = 900000000;     // 跨玩家转移时由服务端重新分配 uid，避免两端自增 uid 撞号

function powerOf(st) {
  if (!st) return 0;
  const atk = ((st.atkMin || 0) + (st.atkMax || 0)) / 2;
  const def = ((st.defMin || 0) + (st.defMax || 0)) / 2;
  return Math.round(st.hpMax * (1 + def / 50) * 0.5 +
    atk * (1 + 0.03 * (st.spd || 0)) * (1 + (st.crit || 0) / 100) * (1 + (st.luk || 0) / 150) * 2);
}
function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max || TEXT_MAX);
}
function threadKey(a, b) { return a < b ? a + '|' + b : b + '|' + a; }

class Social {
  constructor(hall) {
    this.hall = hall;
    this.trades = new Map();      // id -> trade
    this.byPid = new Map();       // pid -> trade id
    this.asks = new Map();        // 目标 pid -> Map(发起者 pid -> ts)
    this.locks = new Map();       // 玩家|物品 uid -> 交易 id（服务端锁，防止同一件装备进两笔交易）
    this.inv = new Map();         // pid -> { uids:Set, meta:Map, equipped:Set, gold, bagCount }
    this.blocks = new Map();      // pid -> Set(pid)
    this.unread = new Map();      // pid -> { world, team, dm:Map(pid->n) }
    this.lastRead = new Map();    // pid -> { world, team, dm:Map(pid->ts) }
    this.rate = new Map();        // 限频 key -> { ts, text }
    this.lastSeen = new Map();    // pid -> 最后收到聊天的时间（用于重连补算未读）
    this.world = [];              // 世界频道历史
    this.teams = new Map();       // teamId -> 消息数组
    this.dms = new Map();         // key -> 消息数组
    this.tradeSeq = 0;
    this.msgSeq = 0;
    /* p61.1：交易新 uid 以启动时间打底，避免服务重启后从固定基数重发造成撞号 */
    this.uidSeq = Math.floor(Date.now() % 1000000000) * 1000;
    this.sessionSource = function () { return []; };
    this.loadPersisted();
  }
  attachSessions(fn) { this.sessionSource = fn || this.sessionSource; }
  /* p49 hotfix：会话源可能是 Set（server.js 传的是 sessions Set），统一归一化为数组，
     避免 friendAdd / enterFloor / 定时广播里的 .some 抛错中断整条处理链 */
  sessions() {
    try {
      const src = this.sessionSource();
      if (!src) return [];
      return Array.isArray(src) ? src : Array.from(src);
    } catch (e) { return []; }
  }

  /* ---------- 持久化 ---------- */
  loadPersisted() {
    const hist = store.readChat();
    if (!hist) return;
    if (Array.isArray(hist.world)) this.world = hist.world.slice(-WORLD_KEEP);
    if (hist.dms && typeof hist.dms === 'object') {
      for (const key of Object.keys(hist.dms)) {
        const arr = hist.dms[key];
        if (Array.isArray(arr)) this.dms.set(key, arr.slice(-THREAD_KEEP));
      }
    }
  }
  saveChat() {
    const dms = {};
    for (const [k, arr] of this.dms) if (arr.length) dms[k] = arr.slice(-THREAD_KEEP);
    store.saveChat({ world: this.world.slice(-WORLD_KEEP), dms: dms });
  }
  /* 世界频道写入较频繁：5 秒最多落盘一次 */
  saveChatThrottled() {
    const now = Date.now();
    if (this._lastChatSave && now - this._lastChatSave < 5000) return;
    this._lastChatSave = now;
    this.saveChat();
  }

  /* ---------- 基础工具 ---------- */
  playerOf(pid) { return this.hall.players.get(pid) || null; }
  sendPid(pid, obj) {
    for (const s of this.sessions()) {
      if (s && s.pid === pid && s.conn) s.conn.send(obj);
    }
  }
  noticePid(pid, msg, color) { this.sendPid(pid, { t: 'notice', msg: msg, color: color || '' }); }
  notice(session, msg) { if (session && session.conn) session.conn.send({ t: 'notice', msg: msg }); }
  err(session, code, msg) { if (session && session.conn) session.conn.send({ t: 'chatErr', code: code, msg: msg }); }
  inBattle(p) { return !!(p && p.lastAttack && Date.now() - p.lastAttack < 6000); }

  /* ---------- 屏蔽 ---------- */
  loadBlocks(pid) {
    const list = store.blocksOf(pid);
    this.blocks.set(pid, new Set(list));
    return this.blocks.get(pid);
  }
  isBlocked(a, b) {
    const s1 = this.blocks.get(a), s2 = this.blocks.get(b);
    return !!((s1 && s1.has(b)) || (s2 && s2.has(a)));
  }
  setBlock(session, targetPid, on) {
    const pid = session.pid;
    const target = String(targetPid || '');
    if (!pid || !target || target === pid) return this.notice(session, '无法屏蔽该玩家');
    const set = this.blocks.get(pid) || this.loadBlocks(pid);
    if (on) set.add(target); else set.delete(target);
    store.setBlocks(pid, Array.from(set));
    session.conn.send({ t: 'blockState', pid: target, blocked: !!on });
    this.notice(session, (on ? '已屏蔽 ' : '已取消屏蔽 ') + (this.playerOf(target) ? this.playerOf(target).name : '该玩家'));
  }
  blockList(session) {
    const set = this.blocks.get(session.pid) || this.loadBlocks(session.pid);
    session.conn.send({ t: 'blockList', list: Array.from(set) });
  }
  /* 举报：落盘 + 回执 */
  report(session, msg) {
    const p = this.playerOf(session.pid);
    const target = String(msg.pid || '');
    const t = this.playerOf(target);
    const entry = {
      ts: Date.now(), from: session.pid, fromName: p ? p.name : (session.name || ''),
      target: target, targetName: t ? t.name : '', reason: cleanText(msg.reason, 40),
      text: cleanText(msg.text, 200), floor: session.floorNum || 0, mode: 'hall'
    };
    if (!entry.target || !entry.reason) return this.notice(session, '举报信息不完整');
    store.addReport(entry);
    this.notice(session, '举报已提交，感谢你的反馈');
  }

  /* ---------- 物品与背包登记 ---------- */
  invOf(pid) {
    let iv = this.inv.get(pid);
    if (!iv) {
      iv = { uids: new Set(), meta: new Map(), equipped: new Set(), gold: 0, bagCount: 0 };
      this.inv.set(pid, iv);
    }
    return iv;
  }
  /* 客户端上报背包快照：登记 uid 归属，拒绝他人已持有的 uid（防复制） */
  syncInv(pid, card) {
    if (!pid || !card) return;
    /* p66：拍卖托管中的 originUid 不属于背包，任何客户端快照都不能把它复活 */
    let escrowed = new Set();
    try { escrowed = require('./items').escrowedOriginUids(pid); } catch (e) {}
    /* p61.1：客户端快照先并入服务端装备账本，再从账本补全内存归属，
       客户端本地存档丢失时也不会把服务端已购装备覆盖掉
       p105：此处不是首次建档，禁止把客户端临时快照导入账本，只从服务端账本兜底 */
    try { inventory.importCard(pid, card, { seed: false }); } catch (e) {}
    const iv = this.invOf(pid);
    // p49 G2：金币以服务端钱包为准，客户端上报值只在首次迁移时使用
    iv.gold = this.hall.wallet ? this.hall.wallet.state(pid).gold : Math.max(0, Math.round(Number(card.gold) || 0));
    iv.bagCount = Math.max(0, Math.round(Number(card.bagCount) || 0));
    iv.equipped = new Set((card.equippedUids || []).map(String).filter(function (u) { return !escrowed.has(u); }));
    const keep = new Set();
    for (const raw of (card.uids || [])) {
      const uid = String(raw);
      if (!uid || uid === '0' || uid === 'undefined') continue;
      if (escrowed.has(uid)) continue;
      keep.add(uid);
    }
    // 交易锁中的物品即使本地快照抖动也必须保留，否则会破坏报价
    for (const uid of iv.uids) {
      if (this.locks.has(this.lockKey(pid, uid))) keep.add(uid);
    }
    iv.uids = keep;
    for (const it of (card.items || [])) {
      const uid = String(it.uid);
      if (!keep.has(uid) || escrowed.has(uid)) continue;
      iv.meta.set(uid, {
        uid: uid, tplId: it.tplId, name: it.name || '', rarity: it.rarity || 0,
        enh: it.enh || 0, stats: it.stats || null, affixes: it.affixes || []
      });
    }
    for (const g of (card.gear || [])) {
      const uid = String(g.uid);
      if (!uid || uid === '0' || escrowed.has(uid)) continue;
      iv.meta.set(uid, {
        uid: uid, tplId: g.tplId, name: g.name || '', rarity: g.rarity || 0,
        enh: g.enh || 0, stats: g.stats || null, affixes: g.affixes || []
      });
      iv.equipped.add(uid);
    }
    /* 服务端账本兜底：卡片里缺失的已购装备仍然保留，可交易、可恢复 */
    try {
      const snap = inventory.snapshot(pid);
      for (const it of snap.items) {
        const uid = String(it.uid);
        if (escrowed.has(uid)) continue;
        iv.uids.add(uid);
        if (!iv.meta.has(uid)) {
          iv.meta.set(uid, {
            uid: uid, tplId: it.tplId, name: '', rarity: 0,
            enh: it.enh || 0, stats: it.stats || null, affixes: it.affixes || []
          });
        }
        if (it.slot) iv.equipped.add(uid);
      }
    } catch (e) {}
  }
  /* uid 只在单个玩家背包内唯一（客户端各自自增），锁与归属都按 玩家+uid 记 */
  lockKey(pid, uid) { return pid + '|' + uid; }
  itemMeta(pid, uid) {
    const meta = { uid: String(uid) };
    const iv = this.inv.get(pid);
    const m = iv && iv.meta.get(String(uid));
    if (m) return Object.assign(meta, m);
    return meta;
  }

  /* ---------- 资料卡 ---------- */
  card(session, targetPid) {
    const target = this.playerOf(String(targetPid || ''));
    if (!target) {
      session.conn.send({ t: 'profileCard', pid: String(targetPid || ''), card: null, reason: '该玩家已离开本层' });
      return;
    }
    const me = this.playerOf(session.pid);
    const mate = !!(me && me.teamId && target.teamId && me.teamId === target.teamId);
    const st = target.stats || {};
    const card = {
      name: target.name, hero: target.hero,
      // p47：等级取真实成长等级；经验进度用于角色面板展示
      level: target.level || target.maxFloor || 1,
      exp: Math.max(0, Math.round(Number(target.exp) || 0)),
      /* p51：经验分母与服务端升级曲线一致（旧公式 100+80*(lv-1) 会让 Lv.1 显示 100） */
      expNeed: leveling.expNeed(target.level || target.maxFloor || 1),
      floor: target.floor && target.floor.floor ? target.floor.floor : 0,
      online: target.bot ? true : !!target.ws,
      bot: !!target.bot,
      status: target.down ? 'down' : (this.inBattle(target) ? 'battle' : 'idle'),
      statusText: target.down ? '倒地' : (this.inBattle(target) ? '战斗中' : (target.floor ? '探索中' : '大厅')),
      power: powerOf(st),
      base: {
        atkMin: Math.round(st.atkMin || 0), atkMax: Math.round(st.atkMax || 0),
        defMin: Math.round(st.defMin || 0), defMax: Math.round(st.defMax || 0),
        hpMax: Math.round(st.hpMax || 0), crit: Math.round(st.crit || 0),
        luk: Math.round(st.luk || 0), spd: Math.round(st.spd || 0)
      },
      gear: ((target.card && target.card.gear) || []).map(function (g) {
        return { slot: g.slot, name: g.name || '', rarity: g.rarity || 0, enh: g.enh || 0 };
      }),
      mate: mate,
      // p48：好友关系（viewer 视角）
      friend: (Array.isArray(store.profile(session.pid).friends) ? store.profile(session.pid).friends.map(String) : []).includes(target.pid),
      friendIn: (Array.isArray(store.profile(target.pid).friendReq) ? store.profile(target.pid).friendReq.map(String) : []).includes(session.pid),
      friendReq: (Array.isArray(store.profile(session.pid).friendReq) ? store.profile(session.pid).friendReq.map(String) : []).includes(target.pid)
    };
    // 详细词条 / 天赋 / 当前血量：仅同队可见
    if (mate) {
      card.hp = Math.round(target.hp || 0);
      card.hpMax = Math.round(target.hpMax || 0);
      card.talents = (target.card && target.card.talents) || { atk: 0, def: 0, hp: 0 };
      card.detail = ((target.card && target.card.gear) || []).map(function (g) {
        return {
          slot: g.slot, name: g.name || '', enh: g.enh || 0,
          stats: g.stats || null
        };
      });
    }
    /* p95：资料卡展示当前段位徽章与赛季称号（只读，不含分数以外的账号数据） */
    if (this.hall && this.hall.season) {
      try { card.season = this.hall.season.profileOf(target.pid); } catch (e) {}
    }
    session.conn.send({ t: 'profileCard', pid: target.pid, card: card });
  }

  /* ---------- 交易 ---------- */
  tradeOf(pid) {
    const id = this.byPid.get(pid);
    return id ? this.trades.get(id) || null : null;
  }
  tradeSide(t, pid) { return t.a === pid ? 'a' : (t.b === pid ? 'b' : ''); }
  otherOf(t, pid) { return t.a === pid ? t.b : t.a; }
  tradePayload(t, reason) {
    const self = this;
    const side = function (pid) {
      const p = self.playerOf(pid);
      const offer = t.offers[pid] || { items: [], gold: 0 };
      return {
        pid: pid,
        name: p ? p.name : '玩家',
        hero: p ? p.hero : 'sheng',
        ready: !!t.ready[pid],
        gold: offer.gold,
        items: offer.items.map(function (uid) {
          const m = self.itemMeta(pid, uid);
          return { uid: m.uid, name: m.name || '装备', rarity: m.rarity || 0, enh: m.enh || 0, tplId: m.tplId };
        })
      };
    };
    return {
      t: 'tradeState', id: t.id, state: t.state, reason: reason || '',
      a: side(t.a), b: side(t.b)
    };
  }
  pushState(t, reason) {
    const payload = this.tradePayload(t, reason);
    this.sendPid(t.a, payload);
    this.sendPid(t.b, payload);
  }
  tradeReject(session, msg) {
    if (session && session.conn) session.conn.send({ t: 'tradeErr', msg: msg });
  }
  ask(session, targetPid) {
    const a = this.playerOf(session.pid);
    const b = this.playerOf(String(targetPid || ''));
    if (!a) return this.notice(session, '请先进入楼层再交易');
    if (!b) return this.notice(session, '该玩家已离开本层');
    // p33：AI 玩家不能交易，也不能被刷金币；p38：对外只提示对方拒绝
    if (b.bot) return this.notice(session, '对方拒绝了交易');
    // p35：竞技场战斗中禁止交易
    if (this.hall.arena && (this.hall.arena.inBattle(a.pid) || this.hall.arena.inBattle(b.pid))) {
      return this.notice(session, '竞技场战斗中不能交易');
    }
    if (a.pid === b.pid) return;
    if (!a.session.floorRef || !b.session.floorRef || a.session.floorRef.floor !== b.session.floorRef.floor) {
      return this.notice(session, '只能与同层玩家交易');
    }
    if (a.down || b.down) return this.notice(session, '倒地状态无法交易');
    if (this.byPid.has(a.pid)) return this.notice(session, '你已在交易中');
    if (this.byPid.has(b.pid)) return this.notice(session, '对方正在交易中');
    if (this.isBlocked(a.pid, b.pid)) return this.notice(session, '无法向对方发起交易');
    let m = this.asks.get(b.pid);
    if (!m) { m = new Map(); this.asks.set(b.pid, m); }
    m.set(a.pid, Date.now());
    b.send({ t: 'tradeAsk', fromPid: a.pid, fromName: a.name, fromHero: a.hero });
    this.notice(session, '已向 ' + b.name + ' 发起交易请求');
  }
  answer(session, fromPid, ok) {
    const m = this.asks.get(session.pid);
    const ts = m && m.get(String(fromPid || ''));
    const b = this.playerOf(session.pid);
    const a = this.playerOf(String(fromPid || ''));
    if (!m || !ts) return this.notice(session, '交易请求已失效');
    m.delete(String(fromPid));
    if (!a || !b) return this.notice(session, '对方已离开');
    // B2-02：屏蔽关系下即使收到残留的接受请求也不建立交易
    if (this.isBlocked(a.pid, b.pid)) return this.notice(session, '无法与对方交易');
    if (!ok) {
      a.send({ t: 'tradeResult', ok: false, reason: 'decline', name: b.name });
      return this.notice(session, '已拒绝 ' + a.name + ' 的交易请求');
    }
    if (Date.now() - ts > ASK_TTL_MS) return this.notice(session, '交易请求已过期');
    if (this.byPid.has(a.pid) || this.byPid.has(b.pid)) return this.notice(session, '其中一方正在交易中');
    if (a.down || b.down) return this.notice(session, '倒地状态无法交易');
    if (!a.session.floorRef || !b.session.floorRef) return this.notice(session, '双方必须在同一层');
    const t = {
      id: 'tr' + (++this.tradeSeq), state: 'open', a: a.pid, b: b.pid,
      offers: {}, ready: {}, createdAt: Date.now(), lastAt: Date.now()
    };
    t.offers[a.pid] = { items: [], gold: 0 };
    t.offers[b.pid] = { items: [], gold: 0 };
    t.ready[a.pid] = false; t.ready[b.pid] = false;
    this.trades.set(t.id, t);
    this.byPid.set(a.pid, t.id);
    this.byPid.set(b.pid, t.id);
    this.pushState(t);
    this.noticePid(a.pid, b.name + ' 已接受交易，双方都确认后自动成交', '#7fe0b0');
  }
  offer(session, items, gold) {
    const pid = session.pid;
    const t = this.tradeOf(pid);
    if (!t || t.state !== 'open') return this.tradeReject(session, '当前没有进行中的交易');
    const iv = this.inv.get(pid);
    if (!iv) return this.tradeReject(session, '背包数据尚未同步，请稍后重试');
    const list = [];
    const seen = new Set();
    const arr = Array.isArray(items) ? items : [];
    if (arr.length > ITEM_MAX) return this.tradeReject(session, '一次最多放 ' + ITEM_MAX + ' 件装备');
    for (const raw of arr) {
      const uid = String(raw);
      if (seen.has(uid)) return this.tradeReject(session, '报价中存在重复物品');
      seen.add(uid);
      if (iv.equipped.has(uid)) return this.tradeReject(session, '已装备的物品不能交易');
      if (!iv.uids.has(uid)) return this.tradeReject(session, '物品不在背包中');
      const lk = this.lockKey(pid, uid);
      const lock = this.locks.get(lk);
      if (lock && lock !== t.id) return this.tradeReject(session, '物品正在其他交易中');
      list.push(uid);
    }
    const g = Math.max(0, Math.round(Number(gold) || 0));
    const walletGold = this.hall.wallet ? this.hall.wallet.state(pid).gold : iv.gold;
    if (g > walletGold) return this.tradeReject(session, '金币不足，无法报出 ' + g);
    const prev = t.offers[pid] || { items: [], gold: 0 };
    const same = prev.gold === g && prev.items.length === list.length &&
      prev.items.every((u, i) => u === list[i]);
    if (process.env.QM_DEBUG_TRADE) console.log('[trade]', t.id, 'offer', pid, JSON.stringify(list), g, 'same', same, 'ready', JSON.stringify(t.ready));
    // 旧锁释放 → 新锁建立；报价真的变化时才要求双方重新确认（避免重复报价把对方确认冲掉）
    for (const uid of prev.items) {
      if (this.locks.get(this.lockKey(pid, uid)) === t.id) this.locks.delete(this.lockKey(pid, uid));
    }
    t.offers[pid] = { items: list, gold: g };
    for (const uid of list) this.locks.set(this.lockKey(pid, uid), t.id);
    if (!same) {
      t.ready[t.a] = false;
      t.ready[t.b] = false;
    }
    t.lastAt = Date.now();
    this.pushState(t);
  }
  ready(session, on) {
    const pid = session.pid;
    const t = this.tradeOf(pid);
    if (!t || t.state !== 'open') return this.tradeReject(session, '当前没有进行中的交易');
    t.ready[pid] = !!on;
    t.lastAt = Date.now();
    if (process.env.QM_DEBUG_TRADE) console.log('[trade]', t.id, 'ready', pid, !!on, JSON.stringify(t.ready));
    if (t.ready[t.a] && t.ready[t.b]) return this.commit(t);
    this.pushState(t);
  }
  /* 原子交换：先全量复核，再统一改归属；任一步失败则整体放弃 */
  commit(t) {
    if (t.state !== 'open') return;
    if (process.env.QM_DEBUG_TRADE) console.log('[trade]', t.id, 'commit');
    const A = this.inv.get(t.a), B = this.inv.get(t.b);
    const offA = t.offers[t.a], offB = t.offers[t.b];
    if (!A || !B) return this.cancel(t, 'inv-missing');
    const verify = (pid, iv, offer) => {
      for (const uid of offer.items) {
        if (!iv.uids.has(uid) || iv.equipped.has(uid)) return false;
      }
      const gold = this.hall.wallet ? this.hall.wallet.state(pid).gold : iv.gold;
      return offer.gold <= gold;
    };
    if (!verify(t.a, A, offA) || !verify(t.b, B, offB)) {
      t.ready[t.a] = false; t.ready[t.b] = false;
      this.pushState(t, '物品或金币已变化，请重新确认');
      this.noticePid(t.a, '交易校验失败：物品或金币已变化，请重新确认');
      this.noticePid(t.b, '交易校验失败：物品或金币已变化，请重新确认');
      return;
    }
    const toB = offA.items.length, toA = offB.items.length;
    if (B.bagCount + toB > BAG_MAX) {
      t.ready[t.a] = false; t.ready[t.b] = false;
      this.pushState(t);
      return this.noticePid(t.b, '背包已满，无法接收 ' + toB + ' 件装备');
    }
    if (A.bagCount + toA > BAG_MAX) {
      t.ready[t.a] = false; t.ready[t.b] = false;
      this.pushState(t);
      return this.noticePid(t.a, '背包已满，无法接收 ' + toA + ' 件装备');
    }
    const gotA = [], gotB = [];
    const give = (from, to, ivFrom, ivTo, uids, out) => {
      for (const uid of uids) {
        const meta = ivFrom.meta.get(uid) || { uid: uid };
        const nuid = String(++this.uidSeq);
        this.locks.delete(this.lockKey(from, uid));
        ivFrom.uids.delete(uid);
        ivFrom.meta.delete(uid);
        ivTo.uids.add(nuid);
        const nm = {
          uid: nuid, tplId: meta.tplId, name: meta.name || '', rarity: meta.rarity || 0,
          enh: meta.enh || 0, stats: meta.stats || null, affixes: meta.affixes || []
        };
        ivTo.meta.set(nuid, nm);
        out.push(nm);
      }
      ivFrom.bagCount = Math.max(0, ivFrom.bagCount - uids.length);
      ivTo.bagCount += uids.length;
    };
    const goldA = offA.gold, goldB = offB.gold;
    // p49 G2：先结算金币，再交换物品，避免钱失败但物品已转移
    const paid = this.hall.wallet
      ? this.hall.wallet.trade(t.a, t.b, goldA, goldB, t.id)
      : { ok: true };
    if (!paid.ok) {
      t.ready[t.a] = false; t.ready[t.b] = false;
      this.pushState(t, '金币余额不足，请重新确认');
      return this.noticePid(paid.side === 'b' ? t.b : t.a, '金币余额不足，交易已取消');
    }
    give(t.a, t.b, A, B, offA.items, gotB);
    give(t.b, t.a, B, A, offB.items, gotA);
    /* p61.1：交易结果写入服务端装备账本（老 uid 删除、新 uid 落盘） */
    try {
      inventory.move(t.a, t.b, offA.items, gotB);
      inventory.move(t.b, t.a, offB.items, gotA);
    } catch (e) { console.error('[inv] trade move failed', e && e.message); }
    A.gold = this.hall.wallet ? this.hall.wallet.state(t.a).gold : Math.max(0, A.gold - goldA + goldB);
    B.gold = this.hall.wallet ? this.hall.wallet.state(t.b).gold : Math.max(0, B.gold - goldB + goldA);
    t.state = 'done';
    const payloadA = this.tradePayload(t);
    payloadA.gave = { uids: offA.items.slice(), gold: goldA };
    payloadA.got = { gold: goldB, items: gotA };
    const payloadB = this.tradePayload(t);
    payloadB.gave = { uids: offB.items.slice(), gold: goldB };
    payloadB.got = { gold: goldA, items: gotB };
    this.cleanupTrade(t);
    this.sendPid(t.a, payloadA);
    this.sendPid(t.b, payloadB);
    store.addTradeJournal({
      ts: Date.now(), id: t.id, mode: 'hall',
      floor: (this.playerOf(t.a) && this.playerOf(t.a).floor) ? this.playerOf(t.a).floor.floor : 0,
      a: { pid: t.a, name: this.playerOf(t.a) ? this.playerOf(t.a).name : '', gold: goldA, items: offA.items.slice() },
      b: { pid: t.b, name: this.playerOf(t.b) ? this.playerOf(t.b).name : '', gold: goldB, items: offB.items.slice() },
      gotA: gotA.map(x => x.uid), gotB: gotB.map(x => x.uid)
    });
    this.noticePid(t.a, '交易完成', '#7fe0b0');
    this.noticePid(t.b, '交易完成', '#7fe0b0');
  }
  cancel(t, reason) {
    if (!t || t.state !== 'open') return;
    t.state = 'cancelled';
    this.pushState(t, reason || 'cancelled');
    this.cleanupTrade(t);
  }
  cleanupTrade(t) {
    for (const pid of [t.a, t.b]) {
      if (this.byPid.get(pid) === t.id) this.byPid.delete(pid);
      if (t.offers[pid]) for (const uid of t.offers[pid].items) {
        if (this.locks.get(this.lockKey(pid, uid)) === t.id) this.locks.delete(this.lockKey(pid, uid));
      }
    }
    this.trades.delete(t.id);
  }
  cancelBy(pid, reason, notifyOther) {
    const t = this.tradeOf(pid);
    if (!t) return;
    const other = this.otherOf(t, pid);
    this.cancel(t, reason);
    if (notifyOther && other) {
      this.noticePid(other, reason === 'offline' ? '对方已掉线，交易已取消' :
        reason === 'leave' ? '对方离开了本层，交易已取消' : '交易已取消');
    }
  }
  /* 玩家离层 / 掉线 / 离开大厅：立即解锁并通知另一方 */
  onPlayerGone(pid, reason) {
    if (!pid) return;
    const m = this.asks.get(pid);
    if (m) this.asks.delete(pid);
    for (const [target, map] of this.asks) {
      if (map.has(pid)) map.delete(pid);
    }
    this.cancelBy(pid, reason || 'offline', true);
    this.inv.delete(pid);
    this.blocks.delete(pid);
    // 未读与最后阅读时间跨重连保留，重连后才能补发并显示角标
    this.rate.delete(pid);
  }

  /* ---------- 好友 ---------- */
  /* p48：在线 = 楼层内仍有连接（含 AI），或仍保持大厅会话；掉线保留期内视为离线 */
  isOnline(pid) {
    const p = this.playerOf(pid);
    if (p) return !!(p.bot || p.ws);
    return this.sessions().some(s => s && s.pid === pid && s.conn);
  }
  friendRows(pid) {
    const prof = store.profile(pid);
    const ids = Array.isArray(prof.friends) ? prof.friends.map(String) : [];
    const un = this.unreadOf(pid);
    const friends = ids.map(tpid => {
      const p = this.playerOf(tpid);
      const pp = store.profile(tpid);
      return {
        pid: tpid,
        name: p ? p.name : (pp.name || '玩家'),
        hero: p ? p.hero : (pp.hero || 'sheng'),
        level: p ? (p.level || 1) : (pp.level || 1),
        online: this.isOnline(tpid),
        bot: !!(p && p.bot),
        floor: p && p.floor ? p.floor.floor : 0,
        unread: (un.dm && un.dm.get(tpid)) || 0
      };
    });
    friends.sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0) || String(a.name).localeCompare(String(b.name)));
    const reqIds = Array.isArray(prof.friendReq) ? prof.friendReq.map(String) : [];
    const requests = reqIds.map(tpid => {
      const p = this.playerOf(tpid);
      const pp = store.profile(tpid);
      return {
        pid: tpid, name: p ? p.name : (pp.name || '玩家'),
        hero: p ? p.hero : (pp.hero || 'sheng'),
        online: this.isOnline(tpid),
        floor: p && p.floor ? p.floor.floor : 0
      };
    });
    return { friends, requests };
  }
  /* p48：好友上下线 / 进出楼层时，把最新状态推给双方，弹窗无需手动刷新 */
  broadcastFriendPresence(pid) {
    if (!pid) return;
    const prof = store.profile(pid);
    const ids = Array.isArray(prof.friends) ? prof.friends.map(String) : [];
    for (const f of ids) if (this.playerOf(f)) this.sendFriendState(f);
    if (this.playerOf(pid)) this.sendFriendState(pid);
  }
  sendFriendState(pid) {
    if (!pid) return;
    const d = this.friendRows(pid);
    this.sendPid(pid, { t: 'friendList', friends: d.friends, requests: d.requests });
  }
  friendList(session) {
    if (!session || !session.pid) return;
    const d = this.friendRows(session.pid);
    session.conn.send({ t: 'friendList', friends: d.friends, requests: d.requests });
  }
  friendAdd(session, targetPid) {
    const pid = session && session.pid;
    if (!pid) return;
    const tid = String(targetPid || '');
    if (!tid || tid === pid) return this.notice(session, '不能添加自己为好友');
    if (this.isBlocked(pid, tid) || this.isBlocked(tid, pid)) return this.notice(session, '存在屏蔽关系，无法添加好友');
    const all = store.allProfiles();
    if (!this.playerOf(tid) && !all[tid]) return this.notice(session, '该玩家不存在或已离开');
    const me = store.profile(pid);
    me.friends = Array.isArray(me.friends) ? me.friends.map(String) : [];
    if (me.friends.includes(tid)) return this.notice(session, '你们已经是好友');
    if (me.friends.length >= 100) return this.notice(session, '好友数量已达上限（100）');
    const now = Date.now();
    this._friendAt = this._friendAt || new Map();
    if (now - (this._friendAt.get(pid) || 0) < 800) return this.notice(session, '操作过于频繁，请稍后再试');
    this._friendAt.set(pid, now);
    const target = this.playerOf(tid);
    // AI 没有客户端可确认，直接互加，避免好友申请永远悬空
    if (target && target.bot) {
      me.friends.push(tid);
      const them = store.profile(tid);
      them.friends = Array.isArray(them.friends) ? them.friends.map(String) : [];
      if (!them.friends.includes(pid)) them.friends.push(pid);
      store.updateProfile(pid, { friends: me.friends });
      store.updateProfile(tid, { friends: them.friends });
      this.notice(session, '已添加好友：' + target.name);
      this.sendFriendState(pid); this.sendFriendState(tid);
      return;
    }
    const them = store.profile(tid);
    them.friendReq = Array.isArray(them.friendReq) ? them.friendReq.map(String) : [];
    if (!them.friendReq.includes(pid)) {
      if (them.friendReq.length >= 50) return this.notice(session, '对方的好友申请已满');
      them.friendReq.push(pid);
      store.updateProfile(tid, { friendReq: them.friendReq });
    }
    store.updateProfile(pid, { friends: me.friends });
    this.notice(session, '好友申请已发送');
    this.noticePid(tid, (session.name || '玩家') + ' 请求添加你为好友', '#7fe0b0');
    /* p51 G3：对方离线时把好友申请补发到邮箱，上线后可一键通过；p52：邮箱满时明确提示 */
    if (!target || !target.ws) {
      const r = this.hall.mail.friendRequest(tid, { pid: pid, name: session.name || '玩家' });
      this.notice(session, r.ok
        ? '对方离线，好友申请已存入其邮箱'
        : '对方邮箱已满，好友申请未送达');
    }
    this.sendFriendState(pid); this.sendFriendState(tid);
  }
  friendAccept(session, fromPid) {
    const pid = session && session.pid;
    if (!pid) return;
    const fid = String(fromPid || '');
    const me = store.profile(pid);
    me.friendReq = Array.isArray(me.friendReq) ? me.friendReq.map(String) : [];
    if (!fid || !me.friendReq.includes(fid)) return this.notice(session, '好友申请不存在或已失效');
    me.friendReq = me.friendReq.filter(x => x !== fid);
    me.friends = Array.isArray(me.friends) ? me.friends.map(String) : [];
    if (!me.friends.includes(fid) && me.friends.length < 100) me.friends.push(fid);
    const other = store.profile(fid);
    other.friends = Array.isArray(other.friends) ? other.friends.map(String) : [];
    if (!other.friends.includes(pid)) other.friends.push(pid);
    other.friendReq = Array.isArray(other.friendReq) ? other.friendReq.filter(x => x !== pid) : [];
    store.updateProfile(pid, { friendReq: me.friendReq, friends: me.friends });
    store.updateProfile(fid, { friends: other.friends, friendReq: other.friendReq });
    this.notice(session, '已添加好友');
    this.noticePid(fid, (session.name || '玩家') + ' 已通过你的好友申请', '#7fe0b0');
    this.hall.mail.resolveFriend(pid, fid, 'accepted');
    this.sendFriendState(pid); this.sendFriendState(fid);
  }
  friendReject(session, fromPid) {
    const pid = session && session.pid;
    if (!pid) return;
    const fid = String(fromPid || '');
    const me = store.profile(pid);
    me.friendReq = Array.isArray(me.friendReq) ? me.friendReq.filter(x => String(x) !== fid) : [];
    store.updateProfile(pid, { friendReq: me.friendReq });
    this.hall.mail.resolveFriend(pid, fid, 'declined');
    this.sendFriendState(pid);
  }
  friendDel(session, targetPid) {
    const pid = session && session.pid;
    if (!pid) return;
    const tid = String(targetPid || '');
    if (!tid) return;
    const me = store.profile(pid);
    me.friends = Array.isArray(me.friends) ? me.friends.filter(x => String(x) !== tid) : [];
    store.updateProfile(pid, { friends: me.friends });
    const other = store.profile(tid);
    if (Array.isArray(other.friends)) {
      other.friends = other.friends.filter(x => String(x) !== pid);
      store.updateProfile(tid, { friends: other.friends });
    }
    this.notice(session, '已删除好友');
    this.sendFriendState(pid); this.sendFriendState(tid);
  }

  /* ---------- 聊天 ---------- */
  unreadOf(pid) {
    let u = this.unread.get(pid);
    if (!u) { u = { world: 0, team: 0, dm: new Map() }; this.unread.set(pid, u); }
    return u;
  }
  sendUnread(pid) {
    const u = this.unreadOf(pid);
    const dm = {};
    for (const [k, v] of u.dm) if (v > 0) dm[k] = v;
    this.sendPid(pid, { t: 'chatUnread', world: u.world, team: u.team, dm: dm });
  }
  markRead(pid, ch, to) {
    const u = this.unreadOf(pid);
    if (ch === 'world') u.world = 0;
    else if (ch === 'team') u.team = 0;
    else if (ch === 'dm' && to) u.dm.set(to, 0);
    this.sendUnread(pid);
  }
  bump(pid, ch, from) {
    const u = this.unreadOf(pid);
    if (ch === 'world') u.world++;
    else if (ch === 'team') u.team++;
    else u.dm.set(from, (u.dm.get(from) || 0) + 1);
    this.sendUnread(pid);
  }
  record(m, team, to) {
    if (m.ch === 'world') {
      this.world.push(m);
      if (this.world.length > WORLD_KEEP) this.world = this.world.slice(-WORLD_KEEP);
      this.saveChatThrottled();
    } else if (m.ch === 'team' && team) {
      let arr = this.teams.get(team.id);
      if (!arr) { arr = []; this.teams.set(team.id, arr); }
      arr.push(m);
      if (arr.length > THREAD_KEEP) this.teams.set(team.id, arr.slice(-THREAD_KEEP));
    } else if (m.ch === 'dm' && to) {
      const key = threadKey(m.from.pid, to);
      let arr = this.dms.get(key);
      if (!arr) { arr = []; this.dms.set(key, arr); }
      arr.push(m);
      if (arr.length > THREAD_KEEP) this.dms.set(key, arr.slice(-THREAD_KEEP));
      this.saveChat();
    }
  }
  deliver(m, team, to) {
    /* p53：同一账号可能同时存在多个连接（多标签/重连残留），消息要发给该账号的每个在线会话；
       仅对未读计数去重，避免 B 账号因旧会话排在前而收不到世界频道与回显 */
    const bumped = {};
    for (const s of this.sessions()) {
      if (!s || !s.pid || !s.conn) continue;
      const pid = s.pid;
      if (m.ch === 'dm') {
        if (pid !== m.from.pid && pid !== to) continue;
        if (pid !== m.from.pid && (this.isBlocked(pid, m.from.pid))) continue;
      } else if (m.ch === 'team') {
        if (!team || !team.members.has(pid)) continue;
        if (pid !== m.from.pid && this.isBlocked(pid, m.from.pid)) continue;
      } else {
        if (this.isBlocked(pid, m.from.pid)) continue;
      }
      s.conn.send({ t: 'chat', ch: m.ch, id: m.id, from: m.from, to: m.to, text: m.text, ts: m.ts });
      this.lastSeen.set(pid, m.ts || Date.now());
      if (pid !== m.from.pid && !bumped[pid]) { bumped[pid] = 1; this.bump(pid, m.ch, m.from.pid); }
    }
  }
  chatSend(session, msg) {
    const pid = session.pid;
    if (!pid) return;
    const p = this.playerOf(pid);
    const ch = msg.ch === 'team' || msg.ch === 'dm' ? msg.ch : 'world';
    // 只有真正处于队伍回合制战斗时才禁止世界发言；普通楼层探索不受限
    if (ch === 'world' && p && p.battleId) {
      return this.err(session, 'floor', '队伍战斗中世界频道只读，可用队伍频道或私聊');
    }
    const text = cleanText(msg.text, TEXT_MAX);
    if (!text) return;
    const to = ch === 'dm' ? String(msg.to || '') : '';
    if (ch === 'dm' && (!to || to === pid)) return this.err(session, 'target', '请选择私聊对象');
    let team = null;
    if (ch === 'team') {
      if (!p || !p.teamId) return this.err(session, 'noteam', '你还没有队伍');
      team = this.hall.teams.get(p.teamId);
      if (!team) return this.err(session, 'noteam', '队伍已解散');
    }
    if (ch === 'dm') {
      if (this.isBlocked(pid, to)) return this.err(session, 'blocked', '对方已屏蔽你，消息未送达');
    }
    const now = Date.now();
    const key = pid + '|' + ch + '|' + to;
    const last = this.rate.get(key);
    const gap = ch === 'world' ? WORLD_RATE_MS : P2P_RATE_MS;
    if (last && now - last.ts < gap) {
      return this.err(session, 'rate', ch === 'world' ? '世界频道 2 秒只能发 1 条' : '发送太快，请稍后再试');
    }
    if (last && last.text === text && now - last.ts < DUP_MS) {
      return this.err(session, 'dup', '相同内容 10 秒内不重复发送');
    }
    this.rate.set(key, { ts: now, text: text });
    const m = {
      id: 'm' + (++this.msgSeq), ch: ch,
      from: { pid: pid, name: p ? p.name : (session.name || '玩家'), hero: p ? p.hero : 'sheng' },
      text: text, ts: now
    };
    if (ch === 'dm') m.to = to;
    this.record(m, team, to);
    this.deliver(m, team, to);
    /* p51 G3/p53：私聊对象离线时转入邮箱；邮箱满必须明确告知发送方，不能静默丢弃 */
    if (ch === 'dm') {
      const online = this.sessions().some(function (s) { return s && s.pid === to && s.conn; });
      if (!online) {
        const r = this.hall.mail.pm(to, m.from, text);
        if (r.ok) {
          session.conn.send({ t: 'chatAck', ok: true, offline: true, to: to });
          session.conn.send({ t: 'notice', msg: '对方离线，消息已存入其邮箱' });
        } else {
          const code = r.code || 'MAIL_FULL';
          session.conn.send({
            t: 'chatAck', ok: false, code: code, to: to,
            msg: code === 'MAIL_FULL' ? '对方邮箱已满，消息未送达' : '消息未送达'
          });
          this.notice(session, code === 'MAIL_FULL' ? '对方邮箱已满，消息未送达' : '消息未送达');
        }
      } else {
        session.conn.send({ t: 'chatAck', ok: true, to: to });
      }
    }
  }
  history(session, msg) {
    const pid = session.pid;
    const ch = msg.ch === 'team' || msg.ch === 'dm' ? msg.ch : 'world';
    const to = String(msg.to || '');
    let list = [];
    if (ch === 'world') list = this.world.slice(-50);
    else if (ch === 'team') {
      const p = this.playerOf(pid);
      const team = p && p.teamId ? this.hall.teams.get(p.teamId) : null;
      list = team ? (this.teams.get(team.id) || []).slice(-50) : [];
    } else if (to) {
      list = (this.dms.get(threadKey(pid, to)) || []).filter(function (m) {
        return m.ch === 'dm';
      }).slice(-50);
    }
    this.markRead(pid, ch, to);
    session.conn.send({ t: 'chatHistory', ch: ch, to: to, messages: list });
  }
  chatRead(session, msg) {
    const ch = msg.ch === 'team' || msg.ch === 'dm' ? msg.ch : 'world';
    this.markRead(session.pid, ch, String(msg.to || ''));
  }
  /* 重连补发：离线期间的未读计数 + 世界近 30 条 + 与本人相关的私聊线程 */
  onHello(session) {
    const pid = session.pid;
    if (!pid) return;
    this.loadBlocks(pid);
    // 离线期间错过的消息计入未读（服务端只对在线会话推送，这里按时间补算）
    const since = this.lastSeen.get(pid) || 0;
    const u = this.unreadOf(pid);
    if (since) {
      for (const m of this.world) {
        if (m.ts <= since || m.from.pid === pid) continue;
        if (this.isBlocked(pid, m.from.pid)) continue;
        u.world = Math.min(99, u.world + 1);
      }
      for (const [key, arr] of this.dms) {
        if (key.indexOf(pid) < 0) continue;
        const parts = key.split('|');
        const other = parts[0] === pid ? parts[1] : parts[0];
        if (!other || this.isBlocked(pid, other)) continue;
        let n = 0;
        for (const m of arr) if (m.to === pid && m.ts > since) n++;
        if (n) u.dm.set(other, Math.min(99, (u.dm.get(other) || 0) + n));
      }
    }
    this.lastSeen.set(pid, Date.now());
    this.sendUnread(pid);
    session.conn.send({ t: 'blockList', list: Array.from(this.blocks.get(pid) || []) });
    if (this.world.length) {
      session.conn.send({ t: 'chatHistory', ch: 'world', to: '', messages: this.world.slice(-30) });
    }
    const seen = {};
    for (const [key, arr] of this.dms) {
      if (key.indexOf(pid) < 0) continue;
      const parts = key.split('|');
      const other = parts[0] === pid ? parts[1] : parts[0];
      if (!other || seen[other]) continue;
      seen[other] = 1;
      const list = arr.filter(function (m) { return m.from.pid === other || m.to === other; }).slice(-20);
      if (list.length) session.conn.send({ t: 'chatHistory', ch: 'dm', to: other, messages: list });
    }
  }

  /* ---------- 定时：请求过期 / 交易超时 ---------- */
  tick(now) {
    for (const [target, map] of Array.from(this.asks.entries())) {
      for (const [from, ts] of Array.from(map.entries())) {
        if (now - ts > ASK_TTL_MS) map.delete(from);
      }
      if (!map.size) this.asks.delete(target);
    }
    for (const t of Array.from(this.trades.values())) {
      if (t.state === 'open' && now - t.lastAt > TRADE_IDLE_MS) {
        const a = t.a, b = t.b;
        this.cancel(t, 'timeout');
        this.noticePid(a, '交易超时未确认，已自动取消');
        this.noticePid(b, '交易超时未确认，已自动取消');
      }
    }
    if (now % 30000 < 120) {
      for (const [key, r] of Array.from(this.rate.entries())) {
        if (now - r.ts > 60000) this.rate.delete(key);
      }
    }
  }
}

module.exports = { Social, BAG_MAX, WORLD_RATE_MS, P2P_RATE_MS, DUP_MS, TEXT_MAX };
