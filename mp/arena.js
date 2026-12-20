/* p35：回合制竞技场 1v1
   - 挑战：大厅/资料卡发起 → 对方 30 秒内接受或拒绝，超时自动拒绝
   - 战斗：复用回合制规则（攻击/技能/药水/防御/认输），最多 20 回合、每人 1 瓶药、15 秒不操作自动普攻
   - 属性：服务端按账号档案重算，客户端上报的 stats 一律忽略
   - 奖励：每天前 3 场全额（金币 + 钻石），之后 ×0.2；失败不掉装备不掉金币；不产生任何装备掉落
   - 冷却：同一对手 10 分钟
   - 断线：30 秒内重连回原战斗，超时判认输 */
const store = require('./store');
const G = require('./gamedata');
const Rng = require('./rng');
const { computeStats } = require('./heroes');
const aiProfiles = require('./aiprofiles');
const BuffEngine = require('./buff').BuffEngine;
/* p72b：分段匹配（等级段位 + 战力窗口），只做筛选/校验，不改战斗结算 */
const arenaMatch = require('./arena-match');
/* p80：竞技场同屏组队对战（2v2 / 3v3 / 4v4） */
const { ArenaTeamBattle } = require('./arenateam');
/* p98：结算幂等 + 对账（只做引用清理，不改玩法/数值） */
const { KINDS } = require('./battle-integrity');
/* p99：观战关键帧签名（回合开始 / 全员倒地状态变化） */
const { frameKeySig } = require('./spectate');

/* p65：竞技场战技槽与服务端逐槽对齐，空槽保留 null，至少补一个「全力一击」 */
function arenaSkills(skill) {
  const src = (Array.isArray(skill && skill.list) && skill.list.length) ? skill.list.slice(0, 3) : [skill || {}];
  const out = src.map((s, i) => {
    if (!s) return null;
    return {
      id: s.id || ('sk' + i), name: String(s.name || '全力一击').slice(0, 12), cat: s.cat || 'dmg',
      mult: clamp(Number(s.mult) || 2.4, 1, 4),
      healPct: clamp(Number(s.healPct) || 0, 0, 1),
      buffId: s.buffId || '', buffPct: clamp(Number(s.buffPct) || 0, 0, 1),
      cdRounds: clamp(Math.round((Number(s.cd) || 12) / 6), 2, 5), cd: 0
    };
  });
  if (!out.some(Boolean)) out[0] = { id: 'basic', name: '全力一击', cat: 'dmg', mult: 2.4, healPct: 0, buffId: '', buffPct: 0, cdRounds: 2, cd: 0 };
  return out;
}
function arenaSkillUp(st, key) {
  let m = 1;
  for (const id of Object.keys((st && st.list) || {})) {
    const d = BuffEngine.defs[id];
    const b = st.list[id];
    if (d && d[key] && b) m *= 1 + d[key] * (b.stacks || 1);
  }
  return m;
}
function arenaClearDebuffs(st) {
  if (!st || !st.list) return 0;
  let n = 0;
  for (const id of Object.keys(st.list)) {
    const d = BuffEngine.defs[id];
    if (!d) continue;
    if (d.kind === 'dot' || d.kind === 'debuff' || d.kind === 'control' || d.dotPct > 0 || d.atkDown > 0 || d.defDown > 0) { delete st.list[id]; n++; }
  }
  return n;
}

/* p44：AI 对手昵称统一去掉 AI 前缀 */
function aiName(v, fallback) {
  const s = String(v || '').replace(/^\s*AI[\s·._\-:：]*/i, '').trim().slice(0, 12);
  return s || fallback || '无名旅人';
}

/* p44：把 AI 档案转成常驻竞技场对手，保证大厅列表里始终有 AI 可挑战
   p85：战力按段位校准（同等级真人量级），不再固定 3148 挡住低战力玩家 */
function buildAi(pid, prof) {
  const level = Math.max(1, prof.level || prof.maxFloor || prof.floor || 1);
  const st = arenaMatch.aiStats(level);
  return {
    pid, name: aiName(prof.name, '无名旅人'), hero: prof.hero || 'sheng', bot: true,
    level, stats: st, hp: st.hpMax, hpMax: st.hpMax,
    maxFloor: Math.max(level, prof.maxFloor || prof.floor || 1),
    x: -1, y: -1, dir: 'down', down: false, downUntil: 0,
    teamId: null, session: null, ws: null, floor: null, battleId: null,
    card: { level, gear: prof.gear || [] },
    send() {}
  };
}
const { PASSIVES } = require('./room');

const TURN_MS = 15000;
const ACT_DELAY = 650;
const MAX_ROUNDS = 20;
const CHALLENGE_MS = 30000;
const RECONNECT_MS = 30000;
const CD_MS = 10 * 60 * 1000;
const DAILY_FULL = 3;
const DECAY = 0.2;
const BASE_GOLD = 400;
const BASE_DIAMOND = 5;
const POTION_LIMIT = 1;
/* 竞技场平衡：双方都是满血账号属性，直接对拼 20 回合打不死；
   伤害统一 ×5，让一场 1v1 能在 20 回合内分出胜负 */
const DMG_MUL = 5;

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function rndInt(a, b) {
  a = Math.round(Number(a) || 0); b = Math.round(Number(b) || 0);
  if (b <= a) return a;
  return a + Math.floor(Math.random() * (b - a + 1));
}
function powerOf(st) {
  return arenaMatch.powerOf(st);
}
function dayKey() {
  const d = new Date();
  return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
}
function arenaProfile(pid) {
  return store.profile(pid);
}

class Arena {
  constructor(hall) {
    this.hall = hall;
    this.pending = new Map();     // targetPid -> { fromPid, at }
    this.pkPending = new Map();   // p67：对方队长pid -> { fromPid, at }
    this.kofs = new Map();        // p67：队伍 PK（KOF）状态
    this.byPid = new Map();       // pid -> battle（1v1 / KOF 单场 / 团队战）
    this.battles = new Map();     // id -> 1v1 或 KOF 单场
    this.teamBattles = new Map(); // p80：id -> 同屏团队战
    /* p75：凡铁段即时陪练 pid -> { player, at, level, powerKey, owner } */
    this.rookies = new Map();
    this.seq = 0;
  }

  /* ---------- 基础 ---------- */
  player(pid) { return this.hall.players.get(pid) || null; }
  sessionOf(pid) {
    const list = this.hall.social ? this.hall.social.sessions() : [];
    for (const s of list) if (s && s.pid === String(pid) && s.conn) return s;
    return null;
  }
  /* 大厅里的玩家可能还没进过楼层：按需创建大厅态玩家对象 */
  ensure(pid) {
    let p = this.player(pid);
    if (p) return p;
    const session = this.sessionOf(pid);
    if (!session) return null;
    p = this.hall.makePlayer(session, {
      name: session.name, hero: session.hero, build: session.build || {},
      maxFloor: session.maxFloor || 1, hp: 0
    });
    p.mode = 'turn';
    session.mode = 'turn';
    return p;
  }
  /* p44：常驻 AI 对手池；p72b 改按段位/战力分层，同段不足时只降一档 */
  aiOpponents(me) {
    const all = aiProfiles.all();
    const ids = Object.keys(all);
    if (!ids.length) return { pool: new Map(), match: null };
    const target = {
      level: Math.max(1, Math.round(Number(me && me.level) || 1)),
      power: Math.max(0, Math.round(Number(me && me.power) || 0))
    };
    const cand = [];
    for (const id of ids) {
      const prof = all[id] || {};
      const p = buildAi(id, prof);
      cand.push({ id: id, level: p.level || prof.level || 1, power: powerOf(p.stats) });
    }
    const picked = arenaMatch.selectAi(cand, target, 8);
    const pool = new Map();
    for (const c of picked.list) pool.set(c.id, buildAi(c.id, all[c.id]));
    const info = arenaMatch.matchInfo(target, picked.bracket, picked.fallback);
    /* p85：AI 池放宽战力窗口时把说明带给客户端 */
    if (picked.aiRelaxed) {
      info.aiRelaxed = true;
      info.hint = '同段 AI 不受战力窗口限制，已为你放宽匹配（' + ((picked.bracket && picked.bracket.name) || info.tier) + '）';
    }
    return { pool: pool, match: info };
  }
  /* p75：凡铁段陪练——同段无真实/AI 对手时即时生成，10 分钟内复用同一批 pid */
  rookiesFor(mine, info) {
    const now = Date.now();
    for (const [pid, r] of Array.from(this.rookies.entries())) {
      if (!r || now - (r.at || 0) > 10 * 60 * 1000) this.rookies.delete(pid);
    }
    if (!mine || !mine.pid || !mine.stats || !arenaMatch.isLowest(info.level)) return [];
    const powerKey = String(info.level) + '|' + String(info.power);
    const specs = arenaMatch.rookieSpecs(info.level);
    const out = [];
    for (let i = 0; i < specs.length; i++) {
      const s = specs[i];
      const pid = 'rk_' + String(mine.pid).replace(/[^a-zA-Z0-9_-]/g, '').slice(-24) + '_' + (i + 1);
      let item = this.rookies.get(pid);
      if (!item || item.owner !== mine.pid || item.level !== s.level || item.powerKey !== powerKey) {
        const stats = arenaMatch.scaleStats(mine.stats, s.ratio);
        item = {
          owner: mine.pid, at: now, level: s.level, powerKey: powerKey,
          player: {
            pid: pid, name: s.name, hero: mine.hero || 'sheng', bot: true, rookie: true,
            level: s.level, stats: stats, hp: stats.hpMax, hpMax: stats.hpMax,
            maxFloor: s.level, x: -1, y: -1, dir: 'down', down: false, downUntil: 0,
            teamId: null, session: null, ws: null, floor: null, battleId: null,
            card: { level: s.level, gear: [] }, send() {}
          }
        };
        this.rookies.set(pid, item);
      }
      item.at = now;
      out.push(item.player);
    }
    return out;
  }
  isRookie(pid) { return this.rookies.has(String(pid || '')); }
  send(pid, obj) {
    const p = this.player(pid);
    /* p68：发给竞技场 AI 的邀请/挑战按真人流程自动应答，不再静默丢弃 */
    if (p && p.bot && p.arenaAI && obj) this.botOnNotify(p, obj);
    if (p && p.send) { p.send(obj); return; }
    const s = this.sessionOf(pid);
    if (s && s.conn) s.conn.send(obj);
  }
  botOnNotify(bot, obj) {
    if (obj.t === 'arenaAsk') {
      setTimeout(() => {
        try { this.answer({ pid: bot.pid, mode: 'arena' }, obj.fromPid, true); } catch (e) { /* 对手可能已取消 */ }
      }, 700);
    } else if (obj.t === 'pkAsk') {
      setTimeout(() => {
        try { this.teamAnswer({ pid: bot.pid, mode: 'arena' }, obj.fromPid, true); } catch (e) {}
      }, 900);
    }
  }
  inBattle(pid) { return this.byPid.has(String(pid)); }
  /* p67：竞技场地图 PK 只标记 pkBusy，不把玩家移出地图 */
  isBusy(pid) {
    const p = this.player(pid);
    return this.inBattle(pid) || !!(p && p.pkBusy);
  }
  cooldownLeft(pid, opPid) {
    const prof = arenaProfile(pid);
    const map = prof.arenaLast || {};
    const at = Number(map[opPid] || 0);
    return Math.max(0, at + CD_MS - Date.now());
  }
  dailyCount(pid) {
    const prof = arenaProfile(pid);
    if (prof.arenaDay !== dayKey()) return 0;
    return Math.max(0, Number(prof.arenaDayCount) || 0);
  }
  /* 在线且处于回合制模式的真人 + 始终在线的 AI（竞技场面板） */
  list(session) {
    const me = session && session.pid;
    /* p72b：挑战者段位/战力，用于面板展示与列表分段 */
    const mine = me ? (this.player(me) || this.ensure(me)) : null;
    const meInfo = { level: mine ? (mine.level || mine.maxFloor || 1) : 1, power: mine ? powerOf(mine.stats) : 0 };
    const rows = [];
    const seen = new Set();
    /* p102：竞技场地图里的真人 mode 是 'arena'，原来只放行 'turn'，
       导致同一竞技场里两个真人互相看不到，列表只剩下始终在线的 AI。
       现在只要人在竞技场共享地图（或大厅回合制）就纳入列表。 */
    const onArenaFloor = function (p) {
      if (!p || !p.floor) return false;
      return p.floor.mode === 'arena' || !!(p.floor.layout && p.floor.layout.arena);
    };
    const realVisible = function (p, mode) {
      if (onArenaFloor(p)) return true;
      return mode === 'turn' || mode === 'arena';
    };
    const sessions = this.hall.social ? this.hall.social.sessions() : [];
    for (const s of sessions) {
      if (!s || !s.pid || !s.conn || seen.has(s.pid)) continue;
      seen.add(s.pid);
      const p = this.ensure(s.pid);
      // p44：真人只看当前连接（ws），不再依赖过期标记
      if (!p || p.bot || !p.ws) continue;
      if (!realVisible(p, p.mode || s.mode || 'click')) continue;
      const prof = arenaProfile(p.pid);
      rows.push({
        pid: p.pid, name: p.name, hero: p.hero,
        power: powerOf(p.stats), level: Math.max(1, Math.round(p.level || 1)),
        floor: Math.max(1, Math.round(p.maxFloor || 1)),
        wins: Math.max(0, Number(prof.arenaWins) || 0),
        cdLeft: me ? this.cooldownLeft(me, p.pid) : 0,
        busy: this.inBattle(p.pid) || !!p.battleId,
        self: p.pid === me
      });
    }
    // p44：已在玩家表里且仍有连接的真人，直接按连接判定在线
    for (const p of this.hall.players.values()) {
      if (!p || p.bot || !p.ws || seen.has(p.pid)) continue;
      seen.add(p.pid);
      if (!realVisible(p, p.mode || 'click')) continue;
      const prof = arenaProfile(p.pid);
      rows.push({
        pid: p.pid, name: p.name, hero: p.hero,
        power: powerOf(p.stats), level: Math.max(1, Math.round(p.level || 1)),
        floor: Math.max(1, Math.round(p.maxFloor || 1)),
        wins: Math.max(0, Number(prof.arenaWins) || 0),
        cdLeft: me ? this.cooldownLeft(me, p.pid) : 0,
        busy: this.inBattle(p.pid) || !!p.battleId,
        self: p.pid === me
      });
    }
    // p44：AI 视为在线，固定出现在可挑战列表里（优先楼层里的 AI，其次常驻对手池）
    for (const p of this.hall.players.values()) {
      if (!p || !p.bot || seen.has(p.pid)) continue;
      seen.add(p.pid);
      const prof = arenaProfile(p.pid);
      rows.push({
        pid: p.pid, name: aiName(p.name, '无名旅人'), hero: p.hero,
        power: powerOf(p.stats), level: Math.max(1, Math.round(p.maxFloor || p.level || 1)),
        wins: Math.max(0, Number(prof.arenaWins) || 0),
        cdLeft: me ? this.cooldownLeft(me, p.pid) : 0,
        busy: this.inBattle(p.pid) || !!p.battleId,
        self: false, ai: true
      });
    }
    for (const [pid, p] of this.aiOpponents(meInfo).pool) {
      if (seen.has(pid)) continue;
      seen.add(pid);
      const prof = arenaProfile(pid);
      rows.push({
        pid, name: p.name, hero: p.hero,
        power: powerOf(p.stats), level: Math.max(1, Math.round(p.maxFloor || p.level || 1)),
        wins: Math.max(0, Number(prof.arenaWins) || 0),
        cdLeft: me ? this.cooldownLeft(me, pid) : 0,
        busy: this.inBattle(pid),
        self: false, ai: true
      });
    }
    // 自己置顶，其余按胜场/战力排序
    rows.sort((a, b) => (b.self ? 1 : 0) - (a.self ? 1 : 0) || b.wins - a.wins || b.power - a.power);
    /* p72b：只保留同段位（或降一档）的对手，并下发段位与战力区间 */
    const matched = arenaMatch.filterRows(rows, meInfo);
    /* p75：凡铁段没有任何同段对手时，即时补 2–3 个陪练直接可挑战 */
    if (matched.match && matched.match.bracket === 'iron' && !matched.rows.some(function (r) { return !r.self; })) {
      const rooks = this.rookiesFor(mine, meInfo);
      for (const p of rooks) {
        rows.push({
          pid: p.pid, name: p.name, hero: p.hero,
          power: powerOf(p.stats), level: p.level,
          floor: p.level, wins: 0, cdLeft: 0, busy: false,
          self: false, ai: true, rookie: true, tier: '凡铁', inBracket: true
        });
      }
      if (rooks.length) {
        const rookieRows = rows.filter(function (r) { return r.rookie; });
        matched.rows = matched.rows.concat(rookieRows);
        matched.match.empty = false;
        matched.match.rookie = true;
        matched.match.rookieCount = rooks.length;
        matched.match.hint = '本段位暂无真实对手，已安排 ' + rooks.length + ' 位陪练（奖励正常 · 不计排行）';
      }
    }
    return { t: 'arenaList', rows: matched.rows, match: matched.match, daily: me ? this.dailyCount(me) : 0, maxDaily: DAILY_FULL };
  }

  /* ---------- 挑战 ---------- */
  challenge(session, targetPid) {
    if (!session || !session.pid) return;
    const sid = session.pid;
    const tid = String(targetPid || '');
    const tSess = this.sessionOf(tid);
    const me = this.ensure(sid);
    // p44：AI 没有会话，从玩家表/常驻对手池取；真人仍按当前连接判断在线
    const aiProf = aiProfiles.get(tid);
    const rookie = this.rookies.get(tid);
    const target = this.player(tid) || this.ensure(tid) || (aiProf ? buildAi(tid, aiProf) : null) || (rookie ? rookie.player : null);
    if (!me) return;
    if (!target) return this.notice(sid, '对方不在线');
    const targetTurn = target.bot ? true : !!tSess && (tSess.mode || 'click') === 'turn';
    /* p79：竞技场共享地图的楼层 mode 是 'arena'，session.mode 也是 'arena'，且常驻 AI 没有 floor。
       原来只看 session.mode==='turn' 会把地图内的挑战（尤其 AI）全部挡掉，表现为点了没反应 */
    const onArenaFloor = function (p) {
      if (!p || !p.floor) return false;
      return p.floor.mode === 'arena' || !!(p.floor.layout && p.floor.layout.arena);
    };
    const aArena = onArenaFloor(me);
    /* 面板列出的对手里既有常驻 AI，也有还没落地图对象的擂台陪练：挑战者已在竞技场地图时一并放行 */
    const bArena = onArenaFloor(target) || (aArena && (target.bot || !target.floor));
    const modeOk = (session.mode || 'click') === 'turn' || (session.mode || '') === 'arena';
    if (!(aArena && bArena) && (!modeOk || !targetTurn)) {
      return this.notice(sid, '请在竞技场地图内向对手发起挑战');
    }
    if (target.pid === sid) return this.notice(sid, '不能挑战自己');
    /* p72b：服务端校验分段，禁止越段挑战（客户端只展示匹配结果）
       p85：挑战 AI 时只校验段位，不再因战力窗口把同段 AI 全部挡掉 */
    const segment = arenaMatch.allowChallenge(
      { level: me.level || me.maxFloor || 1, power: powerOf(me.stats) },
      { level: target.level || target.maxFloor || 1, power: powerOf(target.stats) },
      !!(target.bot || target.arenaAI)
    );
    if (!segment.ok) return this.notice(sid, segment.msg);
    if (segment.fallback) this.notice(sid, '同段位暂无对手，本场为降一档匹配（' + segment.tier + '）');
    if (this.isBusy(sid)) return this.notice(sid, '你已在竞技场战斗中');
    if (this.isBusy(target.pid) || target.battleId) return this.notice(sid, '对方正在战斗中');
    const cd = this.cooldownLeft(sid, target.pid);
    if (cd > 0) return this.notice(sid, '同一对手 10 分钟冷却，还需 ' + Math.ceil(cd / 1000) + ' 秒');
    // AI 立刻应战，不再走 30 秒等待
    if (target.bot) {
      this.start(me, target);
      return this.notice(sid, '已向 ' + target.name + ' 发起挑战');
    }
    const exist = this.pending.get(target.pid);
    if (exist) return this.notice(sid, '对方正在处理其他挑战，请稍后再试');
    this.pending.set(target.pid, { fromPid: sid, at: Date.now() });
    this.send(target.pid, {
      t: 'arenaAsk', fromPid: sid, fromName: me.name, hero: me.hero,
      power: powerOf(me.stats), level: Math.max(1, Math.round(me.level || 1)),
      floor: Math.max(1, Math.round(me.maxFloor || 1)),
      ttl: CHALLENGE_MS
    });
    this.notice(sid, '挑战已发出 · 等待对方回应（30 秒）');
    this.notice(target.pid, me.name + ' 向你发起竞技场挑战，30 秒内有效');
  }
  answer(session, fromPid, ok) {
    if (!session || !session.pid) return;
    const req = this.pending.get(session.pid);
    if (!req || req.fromPid !== String(fromPid || '')) return this.notice(session.pid, '挑战已失效');
    this.pending.delete(session.pid);
    if (!ok) {
      this.notice(session.pid, '你拒绝了这次挑战');
      return this.notice(req.fromPid, '对方拒绝了你的挑战');
    }
    const a = this.ensure(req.fromPid), b = this.ensure(session.pid);
    if (!a || !b) return this.notice(session.pid, '对方已离开，挑战取消');
    if (this.inBattle(a.pid) || this.inBattle(b.pid)) return this.notice(session.pid, '双方有任意一方已在战斗中');
    this.start(a, b);
  }
  cancelPending(pid, reason) {
    const req = this.pending.get(pid);
    if (req) {
      this.pending.delete(pid);
      this.notice(req.fromPid, '挑战已取消：' + (reason || '对方离开'));
    }
    for (const [target, r] of Array.from(this.pending.entries())) {
      if (r.fromPid === pid) this.pending.delete(target);
    }
    for (const [target, r] of Array.from(this.pkPending.entries())) {
      if (r.fromPid === pid || target === pid) this.pkPending.delete(target);
    }
  }

  /* ---------- p67：竞技场地图 · 队伍 PK（KOF 串行 1v1） ---------- */
  teamSnapshot(p) {
    const team = p && p.teamId ? this.hall.teams.get(p.teamId) : null;
    if (!team) return null;
    /* p68：竞技场 AI 与真人同队同规则，KOF 时也要能上场 */
    const pids = Array.from(team.members).filter(pid => {
      const q = this.player(pid);
      return q && (q.ws || q.arenaAI) && q.floor === p.floor && q.floor && q.floor.mode === 'arena';
    });
    pids.sort((a, b) => a === team.leader ? -1 : (b === team.leader ? 1 : 0));
    const leader = this.player(team.leader);
    return {
      teamId: team.id, leader: team.leader,
      name: (leader ? leader.name : '队伍') + '队',
      pids: pids,
      names: pids.map(pid => (this.player(pid) || {}).name || '队员')
    };
  }
  /* p85：竞技场 AI 队伍动态补足（2/3/4 人）
     - assembleAiTeam：以被点击的自由 AI 为队长，从同层自由 AI 里即时组队
     - fitAiTeam：常驻 AI 队伍人数不足时补到挑战方人数，保证 3v3 / 4v4 真能开打
     - releaseAiAssemblyTeams：临时拼出来的纯 AI 队打完即拆，释放回自由池 */
  freeArenaBots(floor) {
    const out = [];
    for (const q of this.hall.players.values()) {
      if (!q || !q.bot || !q.arenaAI) continue;
      if (q.teamId || q.down || q.battleId || q.pkBusy) continue;
      if (floor && q.floor !== floor) continue;
      out.push(q);
    }
    return out;
  }
  aiFillOrder(cands, leadLevel) {
    const leadBracket = arenaMatch.bracketIndex(leadLevel);
    return cands.slice().sort((a, b) => {
      const ba = arenaMatch.bracketIndex(a.level || 1), bb = arenaMatch.bracketIndex(b.level || 1);
      const oa = ba > leadBracket ? 2 : (ba === leadBracket ? 0 : 1);
      const ob = bb > leadBracket ? 2 : (bb === leadBracket ? 0 : 1);
      if (oa !== ob) return oa - ob;
      return Math.abs((a.level || 1) - leadLevel) - Math.abs((b.level || 1) - leadLevel);
    });
  }
  assembleAiTeam(bot, want) {
    if (!bot || !bot.bot) return null;
    const n = clamp(Math.round(Number(want) || 2), 2, 4);
    let team = bot.teamId ? this.hall.teams.get(bot.teamId) : null;
    if (team && team.leader !== bot.pid) return this.teamSnapshot(bot);
    if (!team) {
      team = this.hall.newTeam(bot.pid);
      team.aiAssembly = true;
      bot.teamId = team.id;
    }
    this.fitAiTeam(bot.pid, n);
    return this.teamSnapshot(bot);
  }
  fitAiTeam(leaderPid, want) {
    const pid = String(leaderPid || '');
    const lead = this.player(pid);
    if (!lead || !lead.bot || !lead.arenaAI) return false;
    const team = lead.teamId ? this.hall.teams.get(lead.teamId) : null;
    if (!team || team.leader !== pid) return false;
    const n = clamp(Math.round(Number(want) || 2), 2, 4);
    const cur = this.teamSnapshot(lead);
    let have = cur ? cur.pids.length : 0;
    if (have >= n) return false;
    const floor = lead.floor;
    let cands = this.aiFillOrder(this.freeArenaBots(floor).filter(q => q.pid !== pid), lead.level || 1);
    /* 自由池不够时按需追加常驻 AI（保证任意人数都能补齐） */
    if (cands.length < n - have && floor && floor.ensureArenaAi) {
      floor.ensureArenaAi(n - have - cands.length + 2);
      cands = this.aiFillOrder(this.freeArenaBots(floor).filter(q => q.pid !== pid), lead.level || 1);
    }
    let added = 0;
    for (const q of cands) {
      if (have + added >= n) break;
      if (team.members.has(q.pid)) continue;
      q.teamId = team.id;
      team.members.add(q.pid);
      team.revision = (team.revision || 0) + 1;
      added++;
    }
    if (added) this.logAiTeam(team, '补足到 ' + (have + added) + ' 人');
    return added > 0;
  }
  releaseAiAssemblyTeams() {
    for (const team of Array.from(this.hall.teams.values())) {
      if (!team.aiAssembly) continue;
      for (const pid of Array.from(team.members)) {
        const q = this.player(pid);
        if (q && q.bot) { q.teamId = null; q.follow = false; q.followLeader = null; }
      }
      team.members.clear();
      this.hall.teams.delete(team.id);
    }
  }
  logAiTeam(team, text) {
    try { console.log('[arena][ai-team] ' + team.id + ' ' + text); } catch (e) { /* 忽略 */ }
  }
  /* p85：队伍战力评估——真人 + AI 混编时按真人成员计算（AI 队友是系统陪练，
     不应把真人队伍整体推到更高段位，否则两名 Lv12 真人各带 2–3 个 AI 就打不起来） */
  teamStrength(team) {
    let humanLevel = 0, humanPower = 0, aiLevel = 0, aiPower = 0;
    for (const pid of (team && team.pids) || []) {
      const p = this.player(pid);
      if (!p) continue;
      const lv = Number(p.level) || 1, pw = powerOf(p.stats || {});
      if (p.bot) { aiLevel = Math.max(aiLevel, lv); aiPower = Math.max(aiPower, pw); }
      else { humanLevel = Math.max(humanLevel, lv); humanPower = Math.max(humanPower, pw); }
    }
    if (humanLevel) return { level: humanLevel, power: humanPower };
    return { level: aiLevel || 1, power: aiPower };
  }
  teamChallenge(session, targetPid, mode) {
    if (!session || !session.pid) return;
    const sid = session.pid, tid = String(targetPid || '');
    /* p80：mode='team' 为同屏组队战；缺省/其它值沿用 KOF，保证旧流程不失效 */
    const pkMode = mode === 'team' ? 'team' : 'kof';
    const me = this.player(sid), target = this.player(tid);
    if (!me || !target) return this.notice(sid, '对方不在竞技场');
    if (sid === tid) return this.notice(sid, '不能挑战自己');
    if (!me.floor || !target.floor || me.floor !== target.floor || me.floor.mode !== 'arena') {
      return this.notice(sid, '请在竞技场地图内发起队伍 PK');
    }
    /* p85：点击自由 AI 发起团队战时，按挑战方人数即时组建 2/3/4 人 AI 队伍 */
    const ta = this.teamSnapshot(me);
    if (!ta) return this.notice(sid, '双方都需要先组队');
    const tb = this.teamSnapshot(target) || (target.bot && target.arenaAI ? this.assembleAiTeam(target, 2) : null);
    if (!ta || !tb) return this.notice(sid, '双方都需要先组队');
    if (ta.teamId === tb.teamId) return this.notice(sid, '不能挑战自己的队伍');
    if (ta.leader !== sid) return this.notice(sid, '只有队长可以发起队伍 PK');
    if (tb.leader !== tid) return this.notice(sid, '只能向对方队长发起队伍 PK');
    if (this.isBusy(sid) || this.isBusy(tid)) return this.notice(sid, '双方有队员正在战斗中');
    if (!ta.pids.length || !tb.pids.length) return this.notice(sid, '队伍中没有在线队员');
    if (pkMode === 'team') {
      if (ta.pids.length < 2 || tb.pids.length < 2) return this.notice(sid, '同屏团队战至少需要双方各 2 名队员');
      if (ta.pids.length > 4 || tb.pids.length > 4) return this.notice(sid, '团队战最多 4 人一队');
      /* p85：AI 队伍按挑战方人数动态补足到 2/3/4，保证 3v3、4v4 真能开打 */
      if (tb.leader && (target.bot || target.arenaAI)) this.fitAiTeam(tb.leader, ta.pids.length);
      const tbFit = this.teamSnapshot(target) || tb;
      /* p80：新玩法沿用竞技场分段匹配校验（KOF 保持原规则）
         团队战按队伍最强真人成员（等级/战力）评估，允许真人 + AI 混编队伍参与同段对抗
         p85：AI 队伍（纯 AI）按最强 AI 评估；目标为 AI 时只校验段位 */
      const segment = arenaMatch.allowChallenge(this.teamStrength(ta), this.teamStrength(tbFit), !!(target.bot || target.arenaAI), !!(target.bot || target.arenaAI));
      if (!segment.ok) return this.notice(sid, segment.msg);
      if (segment.fallback) this.notice(sid, '同段位暂无对手，本场为降一档匹配（' + segment.tier + '）');
    }
    const tbSend = this.teamSnapshot(target) || tb;
    const old = this.pkPending.get(tid);
    if (old && Date.now() - old.at < 30000) return this.notice(sid, '对方队长正在处理其他队伍挑战');
    this.pkPending.set(tid, { fromPid: sid, at: Date.now(), mode: pkMode });
    this.send(tid, {
      t: 'pkAsk', fromPid: sid, fromName: me.name, teamName: ta.name,
      fromSize: ta.pids.length, size: tbSend.pids.length, ttl: 30000,
      mode: pkMode, teamBattle: pkMode === 'team'
    });
    this.notice(sid, (pkMode === 'team' ? '同屏团队战' : '队伍 PK') + '邀请已发出 · 等待对方队长确认');
    this.notice(tid, me.name + ' 的队伍向你发起' + (pkMode === 'team' ? '同屏团队战' : ' PK') + '，30 秒内有效');
  }
  teamAnswer(session, fromPid, ok) {
    if (!session || !session.pid) return;
    const req = this.pkPending.get(session.pid);
    if (!req || req.fromPid !== String(fromPid || '')) return this.notice(session.pid, '队伍 PK 邀请已失效');
    this.pkPending.delete(session.pid);
    const a = this.player(req.fromPid), b = this.player(session.pid);
    if (!a || !b) return this.notice(session.pid, '对方已离开，队伍 PK 取消');
    if (!ok) {
      this.notice(session.pid, '你拒绝了队伍 PK');
      return this.notice(req.fromPid, '对方队长拒绝了队伍 PK');
    }
    /* p85：应答前再按挑战方人数补足一次 AI 队伍，避免邀请期间自由池变化 */
    const ta0 = this.teamSnapshot(a);
    if (req.mode === 'team' && b.bot && b.arenaAI && ta0) this.fitAiTeam(b.pid, ta0.pids.length);
    const ta = ta0, tb = this.teamSnapshot(b);
    if (!ta || !tb || !ta.pids.length || !tb.pids.length) return this.notice(session.pid, '队伍状态已变化，PK 取消');
    if (this.isBusy(a.pid) || this.isBusy(b.pid)) return this.notice(session.pid, '双方有队员正在战斗中');
    if (req.mode === 'team') return this.startTeamBattle(a, b, ta, tb);
    this.startKof(a, b, ta, tb);
  }
  /* p80：同屏团队战 —— 双方全员进入同一场回合制战斗，pkBusy 由团队战统一管理 */
  startTeamBattle(a, b, ta, tb) {
    if (!a || !b || !ta || !tb) return this.notice(a ? a.pid : '', '队伍状态异常，团队战取消');
    if (ta.pids.length < 2 || tb.pids.length < 2) return this.notice(a.pid, '同屏团队战至少需要双方各 2 名队员');
    if (ta.pids.length > 4 || tb.pids.length > 4) return this.notice(a.pid, '团队战最多 4 人一队');
    if (this.isBusy(a.pid) || this.isBusy(b.pid)) return this.notice(a.pid, '双方有队员正在战斗中');
    for (const pid of ta.pids.concat(tb.pids)) {
      if (this.isBusy(pid)) return this.notice(a.pid, '有队员正在其他战斗中');
    }
    for (const pid of ta.pids.concat(tb.pids)) {
      const p = this.player(pid);
      if (!p) continue;
      /* 开战即作废该成员待处理的 1v1 / 队伍 PK 邀请，避免战斗结束后弹出过期邀请 */
      this.pending.delete(pid);
      this.pkPending.delete(pid);
      if (this.hall.social) this.hall.social.cancelBy(pid, 'arena', true);
      p.hp = p.hpMax;
    }
    let battle = null;
    try {
      battle = new ArenaTeamBattle(this, ta, tb);
    } catch (e) {
      console.error('[arena-team] create failed', e && e.message);
      return this.notice(a.pid, '团队战创建失败，请重试');
    }
    /* 全员锁定 pkBusy，防止同屏战斗期间被拉入其它战斗 */
    for (const mm of battle.members) {
      const p = this.player(mm.pid);
      if (!p) continue;
      p.pkBusy = true;
      p.pkKind = 'team';
      p.battleId = battle.id;
      this.byPid.set(mm.pid, battle);
    }
    this.teamBattles.set(battle.id, battle);
    this.pkBroadcast(battle.teams, {
      t: 'pkStart', teamBattle: true, kofId: battle.id,
      teams: battle.teams.map(t => ({ name: t.name, leader: t.leader, size: t.size })),
      teamSizes: [battle.teams[0].size, battle.teams[1].size],
      reason: '同屏团队战开始'
    });
    try {
      battle.begin(Date.now());
    } catch (e) {
      console.error('[arena-team] begin failed', e && e.stack ? e.stack : e);
      battle.forceEnd('internal');
    }
  }
  pkBroadcast(teams, payload) {
    const seen = new Set();
    for (const t of teams || []) {
      for (const pid of t.pids || []) {
        if (seen.has(pid)) continue;
        seen.add(pid);
        this.send(pid, payload);
      }
    }
  }
  startKof(a, b, ta, tb) {
    const kof = {
      id: 'pk' + (++this.seq), teams: [ta, tb], idx: [0, 0], scores: [0, 0],
      round: 1, ended: false, timer: null, current: null
    };
    this.kofs.set(kof.id, kof);
    const pids = ta.pids.concat(tb.pids);
    for (const pid of pids) {
      const p = this.player(pid);
      if (p) { p.pkBusy = true; p.pkKind = 'kof'; }
    }
    this.kofBroadcast(kof, 'pkStart', { round: kof.round, scores: kof.scores.slice() });
    kof.timer = setTimeout(() => this.kofDuel(kof), 900);
  }
  kofBroadcast(kof, type, extra) {
    const data = Object.assign({
      t: type, kofId: kof.id, round: kof.round, scores: kof.scores.slice(),
      teams: kof.teams.map(t => ({ name: t.name, leader: t.leader, size: t.pids.length, names: t.names })),
      next: kof.teams.map(t => t.names[kof.idx[t === kof.teams[0] ? 0 : 1]] || null)
    }, extra || {});
    const seen = new Set();
    for (const team of kof.teams) {
      for (const pid of team.pids) {
        if (seen.has(pid)) continue;
        seen.add(pid);
        this.send(pid, data);
      }
    }
  }
  kofDuel(kof) {
    if (!kof || kof.ended) return;
    const fighters = [];
    for (let i = 0; i < 2; i++) {
      const team = kof.teams[i];
      while (kof.idx[i] < team.pids.length) {
        const p = this.player(team.pids[kof.idx[i]]);
        if (p && (p.ws || p.arenaAI)) { fighters[i] = p; break; }
        kof.idx[i]++;
      }
    }
    if (!fighters[0] || !fighters[1]) {
      const winner = fighters[0] ? 0 : (fighters[1] ? 1 : -1);
      return this.kofFinish(kof, winner, '对手队伍无人应战');
    }
    kof.current = [fighters[0].pid, fighters[1].pid];
    this.kofBroadcast(kof, 'pkRound', {
      fighters: fighters.map(p => ({ pid: p.pid, name: p.name, hero: p.hero })),
      scores: kof.scores.slice()
    });
    this.start(fighters[0], fighters[1], { kof: kof, round: kof.round, kofIdx: [kof.idx[0], kof.idx[1]] });
  }
  kofAfterDuel(battle, winnerPid) {
    const kof = battle.kof;
    if (!kof || kof.ended || !kof.current) return;
    const [pa, pb] = kof.current;
    if (winnerPid === pa) { kof.scores[0]++; kof.idx[1]++; }
    else if (winnerPid === pb) { kof.scores[1]++; kof.idx[0]++; }
    else { kof.idx[0]++; kof.idx[1]++; }
    kof.round++;
    const alive0 = kof.idx[0] < kof.teams[0].pids.length;
    const alive1 = kof.idx[1] < kof.teams[1].pids.length;
    if (!alive0 && !alive1) return this.kofFinish(kof, -1, '双方队员全部淘汰');
    if (!alive0) return this.kofFinish(kof, 1, '对方队伍全员淘汰');
    if (!alive1) return this.kofFinish(kof, 0, '对方队伍全员淘汰');
    this.kofBroadcast(kof, 'pkRound', { waiting: true });
    kof.timer = setTimeout(() => this.kofDuel(kof), 2600);
  }
  kofFinish(kof, winnerIdx, reason) {
    if (!kof || kof.ended) return;
    kof.ended = true;
    if (kof.timer) { clearTimeout(kof.timer); kof.timer = null; }
    this.kofs.delete(kof.id);
    for (const team of kof.teams) {
      for (const pid of team.pids) {
        const p = this.player(pid);
        if (p && !this.inBattle(pid)) { p.pkBusy = false; p.pkKind = null; }
      }
    }
    const winner = winnerIdx >= 0 ? kof.teams[winnerIdx] : null;
    this.kofBroadcast(kof, 'pkEnd', {
      winner: winner ? { name: winner.name, leader: winner.leader } : null,
      winnerIdx: winnerIdx, reason: reason || '队伍 PK 结束'
    });
  }
  cancelKofFor(pid, reason) {
    pid = String(pid || '');
    for (const kof of Array.from(this.kofs.values())) {
      const inA = kof.teams[0].pids.indexOf(pid) >= 0;
      const inB = kof.teams[1].pids.indexOf(pid) >= 0;
      if (!inA && !inB) continue;
      const winnerIdx = inA ? (inB ? -1 : 1) : 0;
      kof.ended = true;
      if (kof.timer) { clearTimeout(kof.timer); kof.timer = null; }
      if (this.inBattle(pid)) this.leave(pid);
      kof.ended = false;
      this.kofFinish(kof, winnerIdx, reason || '队员离开');
    }
  }

  /* ---------- 开战 ---------- */
  start(a, b, opts) {
    opts = opts || {};
    const kof = opts.kof || null;
    /* p67：竞技场 PK 不再强制回大厅/拆队，只在原地图标记 pkBusy；
       KOF 的每一场仍是复用本函数的串行 1v1。 */
    for (const p of [a, b]) {
      if (this.hall.social) this.hall.social.cancelBy(p.pid, 'arena', true);
      p.hp = p.hpMax;
      p.pkBusy = true;
      p.pkKind = kof ? 'kof' : 'arena';
    }
    const battle = {
      id: 'ar' + (++this.seq),
      kind: 'arena', pvp: true, phase: 'turn', turnSeq: 0, round: 0, order: [], turnIdx: -1, cur: null,
      deadline: 0, nextAt: 0, rotate: 0, log: [], fx: null, fxSeq: 0,
      ended: false, startedAt: Date.now(), offlineSince: {},
      kof: kof, kofRound: opts.round || 0,
      members: [this.makeMember(a), this.makeMember(b)]
    };
    for (const mm of battle.members) {
      this.byPid.set(mm.pid, battle);
      const p = this.player(mm.pid);
      if (p) p.battleId = battle.id;
    }
    this.battles.set(battle.id, battle);
    battle.log.push({ n: 1, text: '竞技场开战：' + battle.members[0].name + ' 对阵 ' + battle.members[1].name, at: Date.now() });
    battle.log.push({ n: 2, text: '最多 20 回合 · 每人 1 瓶药水 · 认输即判负', at: Date.now() });
    /* p83：登记观战（延迟帧在 Spectate 内缓冲，开战首帧不泄漏实时指令） */
    if (this.hall.spectate) {
      this.hall.spectate.attach('arena', battle.id, battle, {
        title: (kof ? '队伍 PK · 第 ' + (battle.kofRound || 1) + ' 场 · ' : '竞技场 1v1 · ') +
          battle.members[0].name + ' 对阵 ' + battle.members[1].name,
        round: 1, maxRounds: MAX_ROUNDS,
        mode: '1v1', kof: !!kof,
        score: kof ? (kof.scores || []).slice() : null,
        alive: [1, 1],
        participants: battle.members.map(mm => ({ pid: mm.pid, name: mm.name, hero: mm.hero, level: mm.level, power: mm.power }))
      });
    }
    this.begin(battle, Date.now());
  }
  makeMember(p) {
    // p44：AI 对手按 AI 档案等级属性直接生成，不依赖账号档案
    if (p.bot) {
      const st = p.stats || aiProfiles.levelStats(p.level || 1);
      const sk = G.skillBuild({});
      const skills = arenaSkills(sk);
      return {
        pid: p.pid, name: aiName(p.name, '无名旅人'), hero: p.hero || 'sheng',
        stats: st, hp: Math.max(1, Math.round(st.hpMax)), hpMax: Math.max(1, Math.round(st.hpMax)),
        power: powerOf(st), spd: st.spd || 6, level: Math.max(1, Math.round(p.level || p.maxFloor || 1)),
        skills: skills, skillCd: 0, skillName: (skills.filter(Boolean)[0] || {}).name || '全力一击',
        potions: POTION_LIMIT, down: false, guard: false, guardUsed: false,
        row: 'front', ai: true, left: false, buffs: BuffEngine.newState(),
        /* p75：陪练结算不写档案、不发奖励、不进排行榜 */
        rookie: !!p.rookie
      };
    }
    const prof = arenaProfile(p.pid);
    // 只信任账号档案：客户端上报的 stats 一律丢弃，按 build 重新计算
    // p48：build 可能来自登录时的旧快照，角色以当前玩家对象为准，避免立绘/属性回落成第一位角色
    const srcBuild = Object.assign({}, prof.build || {});
    if (p.hero) srcBuild.hero = p.hero;
    const calc = computeStats(srcBuild, p.hero || prof.hero, p.level);
    const st = calc.stats;
    const skill = G.skillBuild((prof.build && prof.build.skills) || {});
    const skills = arenaSkills(skill);
    return {
      pid: p.pid, name: p.name, hero: calc.hero,
      stats: st, hp: Math.max(1, Math.round(st.hpMax)), hpMax: Math.max(1, Math.round(st.hpMax)),
      power: powerOf(st), spd: st.spd || 6, level: Math.max(1, Math.round(p.level || 1)),
      skills: skills, skillCd: 0, skillName: (skills.filter(Boolean)[0] || {}).name || '全力一击',
      potions: POTION_LIMIT, down: false, guard: false, guardUsed: false,
      row: 'front', ai: !!p.bot, left: false, buffs: BuffEngine.newState()
    };
  }
  begin(battle, now) {
    battle.round = 1;
    this.buildOrder(battle);
    this.nextTurn(battle, now);
  }
  buildOrder(battle) {
    battle.order = battle.members.filter(mm => !mm.down && !mm.left).map(mm => ({
      kind: 'p', pid: mm.pid, name: mm.name, hero: mm.hero, spd: mm.spd, tie: Rng.next()
    })).sort((x, y) => (y.spd - x.spd) || (y.tie - x.tie));
  }
  nextTurn(battle, now) {
    if (battle.ended) return;
    for (let guard = 0; guard < 32; guard++) {
      battle.turnIdx++;
      if (battle.turnIdx >= battle.order.length) {
        if (battle.round >= MAX_ROUNDS) return this.finishByHp(battle);
        battle.round++;
        this.buildOrder(battle);
        battle.turnIdx = -1;
        if (!battle.order.length) return this.finish(battle, null, 'down', '双倒');
        continue;
      }
      const a = battle.order[battle.turnIdx];
      const mm = this.member(battle, a.pid);
      if (!mm || mm.down || mm.left) continue;
      mm.guard = false;
      for (const s of mm.skills) if (s && s.cd > 0) s.cd--;
      if (mm.skillCd > 0) mm.skillCd--;
      battle.cur = a;
      battle.turnSeq = (battle.turnSeq || 0) + 1;
      battle.deadline = now + TURN_MS;
      battle.nextAt = 0;
      this.broadcast(battle);
      return;
    }
    this.finish(battle, null, 'down', '双倒');
  }
  member(battle, pid) {
    for (const mm of battle.members) if (mm.pid === pid) return mm;
    return null;
  }
  opponent(battle, pid) {
    for (const mm of battle.members) if (mm.pid !== pid) return mm;
    return null;
  }
  tick(now) {
    // 挑战 30 秒超时自动拒绝
    for (const [target, req] of Array.from(this.pending.entries())) {
      if (now - req.at >= CHALLENGE_MS) {
        this.pending.delete(target);
        this.notice(req.fromPid, '对方 30 秒未回应，挑战自动取消');
        this.notice(target, '挑战已超时自动拒绝');
      }
    }
    for (const battle of Array.from(this.battles.values())) {
      if (battle.ended) continue;
      // 断线超过 30 秒判认输
      for (const pid of Object.keys(battle.offlineSince || {})) {
        if (battle.offlineSince[pid] && now - battle.offlineSince[pid] >= RECONNECT_MS) {
          const other = this.opponent(battle, pid);
          this.finish(battle, other ? other.pid : null, 'offline', '断线超时');
          break;
        }
      }
      if (!battle.cur) { this.nextTurn(battle, now); continue; }
      const mm = this.member(battle, battle.cur.pid);
      if (!mm || mm.down || mm.left) { this.nextTurn(battle, now); continue; }
      if (battle.deadline && now >= battle.deadline) {
        this.doAction(battle, mm, 'attack', { auto: true, timeout: true });
      }
      // p44：AI 对手自动行动（约 0.8 秒后普攻），挑战 AI 不再卡在等待
      if (mm.ai) {
        const seq = battle.turnSeq || 0;
        if (battle.aiSeq !== seq) { battle.aiSeq = seq; battle.aiAt = now + 800; }
        else if (now >= (battle.aiAt || 0)) this.doAction(battle, mm, 'attack', { auto: true });
      }
    }
    /* p80：同屏团队战独立计时；单场异常不能阻断其它战斗 */
    for (const battle of Array.from(this.teamBattles.values())) {
      try { battle.tick(now); } catch (e) {
        console.error('[arena-team] tick error battle=' + battle.id + ' ' + (e && e.stack ? e.stack : e));
        try { battle.forceEnd('internal'); } catch (e2) { /* 已尽力清理 */ }
      }
    }
    this.tickArenaBots(now);
  }
  /* p68：竞技场 AI 行为——走动、聊天、发起/接受挑战、组队 PK（与真人同一套协议与规则） */
  tickArenaBots(now) {
    if (!this.hall || !this.hall.players) return;
    for (const bot of Array.from(this.hall.players.values())) {
      if (!bot || !bot.bot || !bot.arenaAI) continue;
      const fl = bot.floor;
      if (!fl || fl.mode !== 'arena' || bot.down) continue;
      if (this.inBattle(bot.pid) || bot.battleId || bot.pkBusy) continue;
      if (now < (bot.arenaThinkAt || 0)) continue;
      bot.arenaThinkAt = now + 900 + Math.floor(Math.random() * 900);

      /* 走动：在看台内侧的沙地上随机踱步 */
      if (Math.random() < 0.72) {
        const tx = Math.max(1, Math.min(fl.layout.cols - 2, bot.x + Math.floor(Math.random() * 5) - 2));
        const ty = Math.max(1, Math.min(fl.layout.rows - 2, bot.y + Math.floor(Math.random() * 5) - 2));
        if (tx !== bot.x || ty !== bot.y) fl.botStep(bot, { x: tx, y: ty });
      }

      /* 聊天：世界/队伍频道，行为与真人 AI 一致 */
      if (now >= (bot.arenaSayAt || 0)) {
        bot.arenaSayAt = now + 16000 + Math.floor(Math.random() * 14000);
        try { fl.llmSay(bot, bot.teamId ? 'team' : 'world', '竞技场闲聊', bot.teamId ? 'team' : 'world'); } catch (e) {}
      }

      /* 向附近真人发起 1v1 挑战（被挑战方走正常的 arenaAsk 应答流程） */
      if (now >= (bot.arenaChalAt || 0)) {
        bot.arenaChalAt = now + 12000 + Math.floor(Math.random() * 12000);
        if (Math.random() < 0.7) {
          for (const q of fl.players.values()) {
            if (!q || q.bot || !q.ws || q.pkBusy || q.battleId) continue;
            if (Math.abs(q.x - bot.x) + Math.abs(q.y - bot.y) > 5) continue;
            if (this.isBusy(q.pid) || this.isBusy(bot.pid)) break;
            this.challenge({ pid: bot.pid, mode: 'arena' }, q.pid);
            break;
          }
        }
      }

      /* 队伍 PK：AI 队长向附近的真人队长发起 KOF，真人可正常接受/拒绝 */
      if (now >= (bot.arenaKofAt || 0)) {
        bot.arenaKofAt = now + 22000 + Math.floor(Math.random() * 18000);
        const team = bot.teamId ? this.hall.teams.get(bot.teamId) : null;
        if (!team || team.leader !== bot.pid) continue;
        const ta = this.teamSnapshot(bot);
        if (!ta || ta.pids.length < 2) continue;
        for (const q of fl.players.values()) {
          if (!q || q.bot || !q.ws || !q.teamId || q.pkBusy || q.battleId || this.isBusy(q.pid)) continue;
          const qt = this.hall.teams.get(q.teamId);
          if (!qt || qt.leader !== q.pid) continue;
          const tb = this.teamSnapshot(q);
          if (!tb || tb.pids.length < 2) continue;
          /* p85：AI 队伍按对手人数动态补足到 2/3/4，3v3、4v4 也能由 AI 发起 */
          if (tb.pids.length > ta.pids.length) this.fitAiTeam(bot.pid, tb.pids.length);
          this.teamChallenge({ pid: bot.pid, mode: 'arena' }, q.pid);
          break;
        }
      }
    }
  }
  act(session, msg) {
    if (!session || !session.pid) return;
    const battle = this.byPid.get(session.pid);
    if (!battle || battle.ended) return this.notice(session.pid, '当前不在竞技场战斗中');
    if (battle.teamBattle) return battle.action(session.pid, msg || {});
    const mm = this.member(battle, session.pid);
    if (!mm || mm.down || mm.left) return;
    const action = String((msg && msg.action) || 'attack') === 'forfeit' ? 'flee' : String((msg && msg.action) || 'attack');
    /* p56：认输是无条件动作，不再要求「轮到自己」。
       旧逻辑在非本人回合忽略认输，服务端继续推进回合，客户端战斗层卡在半场无法结算。 */
    if (action === 'flee') {
      this.logLine(battle, mm, '选择认输，退出了竞技场');
      return this.finish(battle, this.opponent(battle, mm.pid) ? this.opponent(battle, mm.pid).pid : null, 'flee', '认输');
    }
    if (!battle.cur || battle.cur.pid !== session.pid) return this.notice(session.pid, '还没轮到你行动');
    if (msg && msg.turnSeq != null && Number(msg.turnSeq) !== (battle.turnSeq || 0)) {
      return this.send(session.pid, { t: 'tbDenied', code: 'TURN_STALE', msg: '回合已变化，已同步最新状态' });
    }
    this.doAction(battle, mm, action, { skillId: msg && msg.skillId });
  }
  doAction(battle, mm, action, opt) {
    opt = opt || {};
    if (battle.ended) return;
    if (!battle.cur || battle.cur.pid !== mm.pid) {
      if (!opt.auto) return;
    }
    const dd = this.opponent(battle, mm.pid);
    if (!dd) return this.finish(battle, mm.pid, 'down', '对手已离场');
    const st = mm.stats;

    if (action === 'potion') {
      if (mm.hp >= mm.hpMax) return this.notice(mm.pid, '生命已满，无需用药');
      if (mm.potions <= 0) return this.notice(mm.pid, '本场药水已用完（每人 1 瓶）');
      mm.potions--;
      const heal = Math.max(1, Math.round(mm.hpMax * 0.32));
      mm.hp = Math.min(mm.hpMax, mm.hp + heal);
      this.logLine(battle, mm, '饮下药水，恢复 ' + heal + ' 生命');
      this.setFx(battle, { kind: 'heal', pid: mm.pid, dmg: heal });
      this.broadcast(battle);
      return this.nextTurn(battle, Date.now());
    }
    if (action === 'defend') {
      mm.guard = true;
      this.logLine(battle, mm, '举盾防御，本回合受到的伤害减半');
      this.broadcast(battle);
      return this.nextTurn(battle, Date.now());
    }
    if (action === 'flee') {
      this.logLine(battle, mm, '选择认输，退出了竞技场');
      return this.finish(battle, dd.pid, 'flee', '认输');
    }

    let mult = 1, label = '挥出一击';
    if (action === 'skill') {
      const list = (mm.skills || []).filter(Boolean);
      const ready = (opt.skillId ? list.find(s => s.id === opt.skillId && s.cd <= 0) : null) ||
        list.find(s => s.cd <= 0);
      if (!ready) {
        const cd = Math.min.apply(null, list.map(s => s.cd));
        return this.notice(mm.pid, '技能冷却中（' + Math.max(1, cd) + ' 回合）');
      }
      ready.cd = ready.cdRounds + 1;
      mm.skillCd = ready.cd;
      mm.skillName = ready.name;
      /* p65：回复 / 净化 / 增益战技按自身效果结算 */
      if (ready.cat === 'heal' || ready.cat === 'clean' || ready.cat === 'buff') {
        let cleared = 0, heal = 0;
        if (ready.cat === 'clean') cleared = arenaClearDebuffs(mm.buffs);
        if (ready.cat !== 'buff') {
          heal = Math.max(0, Math.round(mm.hpMax * (ready.healPct || 0)));
          mm.hp = Math.min(mm.hpMax, mm.hp + heal);
        }
        if (ready.buffId) BuffEngine.apply(mm.buffs, ready.buffId, Date.now() / 1000, { hpMax: mm.hpMax });
        this.logLine(battle, mm, '引动「' + ready.name + '」' + (cleared ? '，净化 ' + cleared + ' 个减益' : '') + (heal ? '，回复 ' + heal + ' 生命' : '') + (ready.cat === 'buff' ? '，获得增益' : ''));
        this.setFx(battle, { kind: ready.cat === 'buff' ? 'buff' : 'heal', pid: mm.pid, dmg: heal, name: ready.name });
        this.broadcast(battle);
        return this.nextTurn(battle, Date.now());
      }
      mult = ready.mult;
      label = '引动「' + ready.name + '」';
    }
    const passive = PASSIVES[mm.hero] || PASSIVES.sheng || {};
    let atkMul = 1;
    if (passive.lowHpAtk && mm.hp / Math.max(1, mm.hpMax) < 0.4) atkMul *= passive.lowHpAtk;
    let dmg = rndInt(st.atkMin * atkMul * mult * arenaSkillUp(mm.buffs, 'atkUp'), st.atkMax * atkMul * mult * arenaSkillUp(mm.buffs, 'atkUp')) -
      rndInt(dd.stats.defMin * arenaSkillUp(dd.buffs, 'defUp'), dd.stats.defMax * arenaSkillUp(dd.buffs, 'defUp'));
    dmg = Math.max(1, dmg);
    let crit = false;
    if (Rng.chance(st.crit || 0)) { crit = true; dmg *= passive.critMul || 2; }
    let luck = 'none';
    const diff = Math.round((st.luk || 0) - (dd.stats.luk || 0));
    if (diff > 0 && Rng.chance(diff)) { luck = 'up'; dmg *= 2; }
    else if (diff < 0 && Rng.chance(-diff)) { luck = 'heal'; dmg = 0; }
    dmg = Math.round(dmg);
    if (opt.auto && opt.timeout) label = '15 秒未操作，自动普攻';
    // 受击方被动 / 防御 / 首击减伤
    const dp = PASSIVES[dd.hero] || {};
    let mul = 1;
    if (dp.reduce) mul *= (1 - dp.reduce);
    if (dp.firstHitReduce && !dd.guardUsed) { mul *= (1 - dp.firstHitReduce); dd.guardUsed = true; }
    if (dd.guard) mul *= 0.5;
    dmg = Math.max(1, Math.round(dmg * mul * DMG_MUL));
    if (luck !== 'heal') dd.hp = Math.max(0, dd.hp - dmg);
    this.logLine(battle, mm, label + '，对 ' + dd.name + ' 造成 ' + dmg + ' 伤害' +
      (crit ? '（暴击）' : '') + (luck === 'up' ? '（幸运一击）' : '') + (dd.guard ? '（防御减半）' : ''));
    this.setFx(battle, { kind: action === 'skill' ? 'skill' : 'hit', by: mm.pid, pid: dd.pid, dmg: dmg, crit: crit, luck: luck });
    this.broadcast(battle);
    if (dd.hp <= 0) {
      dd.down = true;
      this.logLine(battle, null, dd.name + ' 被击倒');
      this.setFx(battle, { kind: 'down', pid: dd.pid });
      return this.finish(battle, mm.pid, 'kill', '击倒对手');
    }
    this.nextTurn(battle, Date.now());
  }

  /* ---------- 结束与结算 ---------- */
  finishByHp(battle) {
    const a = battle.members[0], b = battle.members[1];
    const ra = a.hp / Math.max(1, a.hpMax), rb = b.hp / Math.max(1, b.hpMax);
    if (Math.abs(ra - rb) < 0.001) return this.finish(battle, null, 'rounds', '20 回合上限 · 平局');
    return this.finish(battle, ra > rb ? a.pid : b.pid, 'rounds', '20 回合上限 · 生命更高者获胜');
  }
  finish(battle, winnerPid, reason, reasonText) {
    if (battle.ended) return;
    battle.ended = true;
    /* p98：同一 battleId 的结算只放行一次（1v1 与 KOF 单场分别按类型去重） */
    const integrity = this.hall && this.hall.integrity;
    if (integrity && !integrity.claim(battle.kof ? KINDS.KOF : KINDS.ARENA, battle.id).ok) return;
    const now = Date.now();
    const day = dayKey();
    const rewards = { gold: 0, diamond: 0, decayed: false, daily: 0 };
    const dailyByPid = {};
    const levelRes = {};
    /* p95：排位分结算结果（按 pid），随 tbEnd 下发给客户端展示本局加减分 */
    const seasonRes = {};
    for (const mm of battle.members) {
      /* p75：陪练只作为对手，不发奖励、不写档案、不进排行榜 */
      if (mm.rookie) continue;
      const prof = arenaProfile(mm.pid);
      const patch = {};
      /* p95：真人之间的 1v1 / KOF 单场计入排位；对手是 AI / 陪练时按练习赛极低分 */
      if (!mm.ai && this.hall && this.hall.season) {
        try {
          const op = this.opponent(battle, mm.pid);
          const practice = !op || !!op.ai || !!op.rookie;
          seasonRes[mm.pid] = this.hall.season.recordArena({
            pid: mm.pid, name: mm.name,
            win: winnerPid === mm.pid, draw: !winnerPid,
            ai: practice,
            oppRating: (op && !practice) ? this.hall.season.ratingOf(op.pid) : 0,
            mode: battle.kof ? 'kof' : 'solo'
          });
        } catch (e) { console.error('[season] arena record failed', e && e.message); }
      }
      /* p64：每个玩家都计算「今日第 N 场」，失败方也能看到正确场次 */
      const used = prof.arenaDay === day ? Math.max(0, Number(prof.arenaDayCount) || 0) : 0;
      dailyByPid[mm.pid] = used + 1;
      if (winnerPid === mm.pid) {
        patch.arenaWins = Math.max(0, Number(prof.arenaWins) || 0) + 1;
        const full = used < DAILY_FULL;
        const baseGold = Math.min(1600, BASE_GOLD + 12 * mm.level);
        /* p64：衰减场次至少给 1，避免出现「+0 金币 / +0 钻石」 */
        const gold = full ? baseGold : Math.max(1, Math.round(baseGold * DECAY));
        const diamond = full ? BASE_DIAMOND : Math.max(1, Math.round(BASE_DIAMOND * DECAY));
        rewards.gold = gold;
        rewards.diamond = diamond;
        rewards.decayed = !full;
        rewards.daily = used + 1;
        // p49 G2：竞技奖励直接进服务端钱包，客户端只展示
        this.hall.wallet.credit(mm.pid, { gold: gold, diamond: diamond }, 'arena', battle.id);
        store.addLedger({ type: 'arena', pid: mm.pid, op: (this.opponent(battle, mm.pid) || {}).pid || '', gold: gold, diamond: diamond, at: now });
      }
      // p49 G1：竞技同样给经验（胜负不同），升级按服务端档案结算
      const p = this.player(mm.pid);
      if (p && !p.bot) {
        const gain = winnerPid === mm.pid ? (60 + 8 * Math.max(1, mm.level || 1)) : (20 + 3 * Math.max(1, mm.level || 1));
        levelRes[mm.pid] = this.hall.grantExp(p, gain);
        /* p71：每日任务 · 竞技埋点（凡结算即计一场，含平局/失败） */
        if (this.hall.daily) this.hall.daily.onArena(mm.pid);
      }
      const last = Object.assign({}, prof.arenaLast || {});
      const op = this.opponent(battle, mm.pid);
      if (op) last[op.pid] = now;
      // 只保留最近 30 个对手的冷却，避免档案膨胀
      const keys = Object.keys(last);
      if (keys.length > 30) keys.sort((x, y) => last[x] - last[y]).slice(0, keys.length - 30).forEach(k => delete last[k]);
      patch.arenaLast = last;
      patch.arenaDay = day;
      patch.arenaDayCount = (prof.arenaDay === day ? Math.max(0, Number(prof.arenaDayCount) || 0) : 0) + 1;
      store.updateProfile(mm.pid, patch);
      /* p51 G3：竞技战报写入邮箱（离线也能看到结果与奖励明细） */
      if (!mm.bot) {
        try {
          const op = this.opponent(battle, mm.pid);
          const win = winnerPid === mm.pid;
          const resText = winnerPid ? (win ? '胜 利' : '失 败') : '平 局';
          const gold = win ? rewards.gold : 0;
          const diamond = win ? rewards.diamond : 0;
          const gain = levelRes[mm.pid] && levelRes[mm.pid].gain ? levelRes[mm.pid].gain : 0;
          const sr = seasonRes[mm.pid];
          const seasonText = sr
            ? ' · 排位 ' + (sr.delta >= 0 ? '+' : '') + sr.delta + '（' + sr.after + ' 分 · ' + sr.tier.name + '）' +
              (sr.promoted ? ' · 升段！' : '') + (sr.protected ? ' · 段位保护触发' : '')
            : '';
          this.hall.mail.system(mm.pid, {
            title: '竞技场战报 · ' + resText,
            body: '对手 ' + (op ? op.name : '未知') + ' · ' + resText + ' · 金币 +' + gold + ' · 钻石 +' + diamond + ' · 经验 +' + gain +
              (rewards.decayed ? ' · 今日超额场次奖励已衰减' : '') + seasonText,
            refId: 'arena:' + battle.id
          });
        } catch (e) { console.error('[mail] arena report failed', e && e.message); }
      }
    }
    /* p53：回大厅血量 —— 胜者回满，失败者按规格 50% 扶起（不再 1 血） */
    for (const mm of battle.members) {
      const p = this.player(mm.pid);
      if (!p) continue;
      p.down = false;
      p.downUntil = 0;
      p.battleId = null;
      p.hp = winnerPid === mm.pid ? p.hpMax : Math.max(1, Math.round(p.hpMax * 0.5));
      /* p57：结算残血写入账号档案，重连（新会话）按该值恢复；
         满血不写，0/1 血仍交由 reviveIfIdle 回满 */
      if (!p.bot && p.hp > 1 && p.hp < p.hpMax) {
        try { store.updateProfile(mm.pid, { arenaHp: Math.round(p.hp), arenaHpAt: Date.now() }); } catch (e) {}
      } else if (!p.bot) {
        try { store.updateProfile(mm.pid, { arenaHp: 0 }); } catch (e) {}
      }
    }
    const kofInfo = battle.kof ? {
      id: battle.kof.id, round: battle.kof.round,
      scores: battle.kof.scores.slice(),
      teams: battle.kof.teams.map(t => ({ name: t.name, leader: t.leader, size: t.pids.length }))
    } : null;
    const payload = (pid) => {
      const mm = this.member(battle, pid);
      const op = this.opponent(battle, pid);
      const result = winnerPid ? (winnerPid === pid ? 'win' : 'lose') : 'draw';
      const pp = this.player(pid);
      return {
        t: 'tbEnd', you: pid, arena: true, result: result, reason: reason,
        reasonText: reasonText,
        me: levelRes[pid] || null,
        hpAfter: pp ? pp.hp : 0,
        hpMaxAfter: pp ? pp.hpMax : 0,
        season: seasonRes[pid] || null,
        rewards: result === 'win' ? rewards : { gold: 0, diamond: 0, decayed: false, daily: dailyByPid[pid] || rewards.daily },
        members: battle.members.map(x => ({ pid: x.pid, name: x.name, hero: x.hero, hp: x.hp, hpMax: x.hpMax, power: x.power, level: x.level })),
        op: op ? { name: op.name, power: op.power, level: op.level } : null,
        kof: kofInfo,
        log: battle.log.slice(-10)
      };
    };
    for (const mm of battle.members) {
      this.send(mm.pid, payload(mm.pid));
      this.byPid.delete(mm.pid);
    }
    /* p83：观战结算（只含公开战果） */
    if (this.hall.spectate) this.hall.spectate.end(battle.id, this.spectatorEnd(battle, winnerPid, reason, reasonText));
    this.battles.delete(battle.id);
    if (battle.kof) {
      this.kofAfterDuel(battle, winnerPid);
    } else {
      for (const mm of battle.members) {
        const p = this.player(mm.pid);
        if (p) { p.pkBusy = false; p.pkKind = null; }
      }
    }
    /* p98：战斗结束时机对账 —— 清除本场遗留的 pkBusy / battleId / 地图引用 */
    try { if (integrity) integrity.reconcile('battleEnd:' + battle.id, { battleId: battle.id }); } catch (e) { /* 对账异常不影响结算 */ }
    this.hall.notify();
  }

  /* ---------- 断线 / 重连 ---------- */
  leave(pid) {
    const battle = this.byPid.get(String(pid));
    if (!battle) return;
    if (battle.teamBattle) return battle.leaveMember(pid, 'leave');
    const mm = this.member(battle, pid);
    this.logLine(battle, null, (mm ? mm.name : '对手') + ' 离开了竞技场');
    const op = this.opponent(battle, pid);
    this.finish(battle, op ? op.pid : null, 'leave', '离场');
  }
  onOffline(pid) {
    const battle = this.byPid.get(String(pid));
    if (!battle) return;
    if (battle.teamBattle) return battle.onOffline(pid);
    battle.offlineSince[pid] = Date.now();
    const mm = this.member(battle, pid);
    const text = (mm ? mm.name : '对手') + ' 掉线 · 30 秒内未重连判负';
    this.logLine(battle, null, text);
    const op = this.opponent(battle, pid);
    if (op) this.notice(op.pid, text);
    this.broadcast(battle);
  }
  onOnline(p) {
    const battle = this.byPid.get(p.pid);
    if (!battle) return;
    if (battle.teamBattle) return battle.onOnline(p.pid);
    delete battle.offlineSince[p.pid];
    const op = this.opponent(battle, p.pid);
    if (op) this.notice(op.pid, (p.name || '对手') + ' 已重新连回竞技场');
    this.broadcast(battle);
  }

  /* ---------- 广播 ---------- */
  notice(pid, msg) { this.send(pid, { t: 'notice', msg: msg }); }
  logLine(battle, mm, text) {
    battle.log.push({ n: battle.log.length + 1, text: (mm ? mm.name + ' ' : '') + text, at: Date.now() });
    if (battle.log.length > 60) battle.log.shift();
  }
  setFx(battle, obj) { battle.fx = Object.assign({ seq: ++battle.fxSeq }, obj); }
  broadcast(battle) {
    for (const mm of battle.members) this.send(mm.pid, this.state(battle, mm.pid));
    /* p83：观战帧延迟下发；p99：回合开始 / 全员状态变化标记关键帧必发 */
    if (this.hall.spectate) {
      const sig = frameKeySig(battle.round, battle.members.map(mm => !!(mm.down || mm.left)));
      const key = sig !== battle._specKey;
      battle._specKey = sig;
      this.hall.spectate.push(battle.id, () => this.spectatorFrame(battle), { key: key });
    }
  }
  /* 观战只读快照：不含金币 / 背包 / 精确攻防，只有血量、战力、行动条、技能名与日志 */
  spectatorFrame(battle) {
    const unit = (mm) => ({
      pid: mm.pid, name: mm.name, hero: mm.hero, level: mm.level, power: mm.power,
      hp: Math.round(mm.hp), hpMax: Math.round(mm.hpMax), down: !!mm.down, guard: !!mm.guard,
      potions: mm.potions, skillName: mm.skillName,
      skills: (mm.skills || []).map(s => s ? ({ name: s.name, cd: s.cd, ready: s.cd <= 0 }) : null)
    });
    if (this.hall.spectate) {
      this.hall.spectate.updateMeta(battle.id, {
        round: battle.round, maxRounds: MAX_ROUNDS, phase: battle.phase || 'turn',
        /* p99：模式 / KOF 双方胜场 / 双方存活人数 */
        mode: '1v1', kof: !!battle.kof,
        score: battle.kof ? (battle.kof.scores || []).slice() : null,
        alive: [battle.members[0] && !battle.members[0].down ? 1 : 0, battle.members[1] && !battle.members[1].down ? 1 : 0],
        title: (battle.kof ? '队伍 PK · 第 ' + (battle.kofRound || 1) + ' 场 · ' : '竞技场 1v1 · ') +
          battle.members[0].name + ' 对阵 ' + battle.members[1].name
      });
    }
    return {
      arena: true, pvp: true, kind: 'arena',
      title: (battle.kof ? '队伍 PK · 第 ' + (battle.kofRound || 1) + ' 场 · ' : '竞技场 1v1 · ') +
        battle.members[0].name + ' 对阵 ' + battle.members[1].name,
      round: battle.round, maxRounds: MAX_ROUNDS, phase: battle.phase || 'turn',
      teamA: [unit(battle.members[0])], teamB: [unit(battle.members[1])],
      order: battle.order.map(a => ({ pid: a.pid, name: a.name, hero: a.hero, spd: a.spd, alive: true })),
      turn: battle.cur ? { pid: battle.cur.pid, name: battle.cur.name, index: battle.turnIdx, total: battle.order.length, seq: battle.turnSeq || 0 } : null,
      remain: battle.deadline ? Math.max(0, battle.deadline - Date.now()) : 0,
      turnMs: TURN_MS,
      log: battle.log.slice(-12).map(l => ({ n: l.n, text: l.text })),
      kof: battle.kof ? { round: battle.kof.round, scores: battle.kof.scores.slice() } : null
    };
  }
  spectatorEnd(battle, winnerPid, reason, reasonText) {
    const winner = battle.members.find(mm => mm.pid === winnerPid) || null;
    return {
      arena: true, pvp: true, result: winner ? 'win' : 'draw', reason: reason || '',
      reasonText: reasonText || '', round: battle.round,
      winner: winner ? { pid: winner.pid, name: winner.name, hero: winner.hero } : null,
      durationMs: Math.max(0, Date.now() - (battle.startedAt || Date.now())),
      teamA: battle.members.slice(0, 1).map(mm => ({ name: mm.name, hero: mm.hero, hp: Math.round(mm.hp), hpMax: Math.round(mm.hpMax) })),
      teamB: battle.members.slice(1).map(mm => ({ name: mm.name, hero: mm.hero, hp: Math.round(mm.hp), hpMax: Math.round(mm.hpMax) })),
      log: battle.log.slice(-6).map(l => ({ n: l.n, text: l.text })),
      kof: battle.kof ? { round: battle.kof.round, scores: battle.kof.scores.slice() } : null
    };
  }
  state(battle, pid) {
    if (!battle) return null;
    if (battle.teamBattle) return battle.stateFor(pid);
    const me = this.member(battle, pid);
    const op = this.opponent(battle, pid);
    const now = Date.now();
    return {
      t: 'tbState', arena: true, you: pid,
      battle: {
        arena: true, pvp: true, kind: 'arena', phase: 'turn', id: battle.id, round: battle.round, maxRounds: MAX_ROUNDS,
        floor: 0, mono: false, serverNow: now, turnSeq: battle.turnSeq || 0, deadlineAt: battle.deadline || 0,
        turn: battle.cur ? { index: battle.turnIdx, kind: 'p', pid: battle.cur.pid, name: battle.cur.name, seq: battle.turnSeq || 0, total: battle.order.length } : null,
        order: battle.order.map(a => ({ kind: 'p', pid: a.pid, name: a.name, hero: a.hero, spd: a.spd, alive: true })),
        members: battle.members.map(mm => ({
          pid: mm.pid, name: mm.name, hero: mm.hero, power: mm.power, spd: mm.spd,
          hp: mm.hp, hpMax: mm.hpMax, down: mm.down, guard: mm.guard,
          potions: mm.potions, skillCd: mm.skillCd, skillName: mm.skillName,
          skillReady: (mm.skills || []).filter(Boolean).some(s => s.cd <= 0),
          skills: (mm.skills || []).map(s => s ? ({ id: s.id, name: s.name, cat: s.cat, cd: s.cd, cdMax: s.cdRounds || 2, mult: s.mult, ready: s.cd <= 0 }) : null),
          ai: false, offline: !!battle.offlineSince[mm.pid], row: 'front', level: mm.level
        })),
        monster: op ? {
          name: op.name, level: op.level, hero: op.hero, power: op.power,
          hp: op.hp, maxHp: op.hpMax, tier: 0, buffs: []
        } : null,
        log: battle.log.map(l => ({ n: l.n, text: l.text })),
        fx: battle.fx,
        remain: battle.deadline ? Math.max(0, battle.deadline - now) : 0,
        turnMs: TURN_MS,
        spectators: this.hall.spectate ? this.hall.spectate.count(battle.id) : 0,
        me: me ? { potions: me.potions, guard: me.guard, canAct: !!(battle.cur && battle.cur.pid === pid && !me.down && !me.left), skills: (me.skills || []).map(s => s ? ({ id: s.id, name: s.name, cat: s.cat, cd: s.cd, ready: s.cd <= 0 }) : null) } : null,
        offlineLeft: battle.offlineSince[pid] ? Math.max(0, RECONNECT_MS - (now - battle.offlineSince[pid])) : 0
      }
    };
  }
}

module.exports = Arena;
