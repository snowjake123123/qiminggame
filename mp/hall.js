/* 联机 Phase B1：统一大厅 + 共享楼层实例
   - 大厅：所有楼层共享实例，每层上限 30 人，满员排队不拆线
   - 共享：怪物 / 宝箱 / 地面物品 / 楼梯 / 掉落袋全员共享
   - 组队：同层邀请，队伍锁定怪物、掉落 30 秒保护
   - 防刷：每层每周期首次击杀完整掉落、每日每层装备上限 5 件
   房间制（Room）仍保留，由 server.js 的 LEGACY_ROOMS 开关切换。 */
const G = require('./gamedata');
const store = require('./store');
const { computeStats, statsMismatch, HEROES } = require('./heroes');
const leveling = require('./leveling');
const { Wallet } = require('./wallet');
const { Mail } = require('./mail');
const { Keys } = require('./keys');
const { Signin } = require('./signin');
const { PASSIVES } = require('./room');
const { Social } = require('./social');
const { BattleManager } = require('./teambattle');
const Arena = require('./arena');
/* p70：家园管理器（数据/托管/访客实例）；Floor 的 home 分支只做地图与战斗承载 */
const { HomeManager } = require('./homestead');
/* p83：摆摊与观战（服务端权威；观战延迟帧与人数上限在 Spectate 内） */
const { StallManager } = require('./stalls');
const { Spectate } = require('./spectate');
/* p91：药水/卷轴/锻造材料服务端账本（掉落、商店、邮件统一入账） */
const stacks = require('./stacks');
const aiProfiles = require('./aiprofiles');
/* p91：公开快照里的身份脱敏（内部 pid -> 不透明 publicId） */
const authIds = require('./auth');
/* p85：竞技场常驻 AI 的段位分布与战力校准 */
const arenaMatch = require('./arena-match');
const llm = require('./llm');
const Claim = require('./claim');
const TBC = require('./tbconfig');
const HPState = require('./hpstate');
/* p98：战斗结算幂等 + 三时机对账 + 5 秒巡检 */
const { BattleIntegrity } = require('./battle-integrity');

/* 装备词条覆盖的 Buff 种类由客户端 build 上报，服务端只接受白名单值 */
const BUFF_IDS = ['poison', 'stealth', 'shield'];
function affixBuffsOf(build) {
  const arr = build && Array.isArray(build.affixBuffs) ? build.affixBuffs : [];
  return arr.filter(x => BUFF_IDS.indexOf(x) >= 0);
}

const TEAM_MAX = 4;
/* p85：竞技场常驻 AI 名单——总 12 人，其中至少 8 个自由身
   （两名真人各带 3 个 AI 也能凑出 4v4；其余 4 人组成两支 2 人队） */
const ARENA_AI_TOTAL = 12;
const ARENA_AI_FREE = 8;
/* 竞技场看台内侧可站位；不够用时 placeBot 会兜底找空格 */
const ARENA_BOT_SPOTS = [
  [3, 10], [4, 10], [5, 10], [6, 10], [8, 10], [9, 10], [10, 10], [11, 10],
  [3, 9], [5, 9], [9, 9], [11, 9], [4, 8], [10, 8], [6, 8], [8, 8]
];
const ARENA_BOT_SUFFIX = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸', '子', '丑', '寅', '卯'];
const LOCK_MS = 12000;        // 怪物锁定：最后一次同队命中后 12 秒
const PROTECT_MS = 30000;     // 掉落袋队伍保护 30 秒
const DROP_KEEP_MS = 120000;  // 保护期结束后再保留 120 秒，到期销毁
const OFFLINE_GRACE_MS = Math.max(800, parseInt(process.env.QM_OFFLINE_GRACE_MS || '', 10) || 25000); // 掉线保留 25 秒，用于刷新回层
/* p63：楼层排队票据有效期，超时由 Hall.tick 释放，避免客户端卡在排队面板 */
const QUEUE_TTL_MS = Math.max(30000, parseInt(process.env.QM_QUEUE_TTL || '', 10) || 180000);
const DEFAULT_CAP = 30;
const CYCLE_MS = Math.max(60000, parseInt(process.env.QM_CYCLE_MS || '', 10) || 4 * 3600 * 1000);
const EMPTY_MS = Math.max(10000, parseInt(process.env.QM_EMPTY_MS || '', 10) || 5 * 60 * 1000);
/* p32：难度开关。关闭时回落到 p30 的层数×人数曲线，便于对照与回滚。 */
const P32_DIFF = process.env.QM_P32_DIFF !== '0';
const MODE_SWITCH_MS = 5000;
const RESPAWN_BASE = [90 * 1000, 180 * 1000, 600 * 1000, 1800 * 1000];
const RESPAWN_SCALE = Math.max(0.001, parseFloat(process.env.QM_RESPAWN_SCALE || '1') || 1);
/* p37：重刷系数调试接口。
   deaths 为最近倒地次数，secondsAgo 为这些倒地距今多少秒；
   超过 120 秒窗口则不再计入，系数上限 1.5。tier 默认 0（小怪 90 秒）。 */
function respawnCalc(deaths, secondsAgo, tier) {
  const t = Math.max(0, Math.min(3, Number(tier) || 0));
  const base = RESPAWN_BASE[t] || RESPAWN_BASE[0];
  const n = Math.max(0, Math.round(Number(deaths) || 0));
  const ago = Math.max(0, Number(secondsAgo) || 0);
  const recent = ago <= 120 ? n : 0;
  const mul = Math.min(1.5, 1 + 0.02 * recent);
  return Math.round(base * mul * RESPAWN_SCALE);
}
function __respawnCalc(deaths, secondsAgo, tier) { return respawnCalc(deaths, secondsAgo, tier); }
/* p37：重刷策略标记，联机最终 BOSS 不适用 */
function respawnPolicy() {
  return {
    minion: RESPAWN_BASE[0], elite: RESPAWN_BASE[1], areaBoss: RESPAWN_BASE[2],
    finalBoss: null, finalBossNote: '100 层最终 BOSS 仅单机，联机重刷不适用'
  };
}
/* p46：钥匙颜色与洞窟钥匙包。联机钥匙由客户端单人存档带入，服务端按上报数量扣减。 */
const KEY_NAMES = ['白色', '绿色', '蓝色', '紫色', '橙色', '彩虹'];
function normKeys(obj) {
  const out = {};
  for (let i = 1; i <= 6; i++) out[i] = clamp(Math.round(Number(obj && obj[i]) || 0), 0, 999);
  return out;
}
const BOT_NAMES = ['灰烬旅人', '拾灯者', '断阶游侠', '苔衣行者', '残页书生', '冷焰弓手', '背碑客', '无灯僧', '碎星术士', '守夜人'];
const BOT_CHAT = ['这层的怪比上次硬。', '别抢，我快打完了。', '有人一起上楼吗？', '残血了，先歇一会。', '钥匙还够用。', '前面的精英不好惹。'];
function modeOf(v) { return v === 'turn' ? 'turn' : (v === 'arena' ? 'arena' : 'click'); }
/* p42：每层 AI 数量 0–4 人随机分布（含空层），按模式与层号稳定生成，
   大厅层列表与真正进入楼层后生成的 AI 数量一致。 */
function aiCountFor(mode, floor) {
  let h = (Math.imul(Number(floor) || 1, 0x9e3779b1) ^ Math.imul(mode === 'turn' ? 0x85ebca6b : 0xc2b2ae35, 0x27d4eb2d)) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12;
  // 新手层保底 2–4 个 AI，方便一眼看到大厅有人；高层仍会出现空层
  if (Number(floor) <= 3) return 2 + (h % 3);
  return h % 5;
}
/* p38：名字去 AI 标识，任何以 AI 开头的昵称都去掉前缀 */
function cleanName(v, fallback) {
  const s = String(v || '').replace(/^\s*AI[\s·._\-:：]*/i, '').trim().slice(0, 12);
  return s || fallback || '无名旅人';
}

/* p47：联机角色等级曲线；p49 G1 起统一由 leveling 模块提供，客户端保持同一公式 */
function expNeed(level) { return leveling.expNeed(level); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function rndInt(a, b) { a = Math.round(a); b = Math.round(b); if (b <= a) return a; return a + Math.floor(Math.random() * (b - a + 1)); }
function nowFloor(v) { return clamp(Math.round(Number(v) || 1), 1, 99); }
function fmtTime(ms) { return Math.max(0, Math.ceil(ms / 1000)); }

class Floor {
  constructor(hall, floor, cycle, mode, opts) {
    this.hall = hall;
    this.floor = floor;
    this.mode = modeOf(mode);
    this.key = this.mode + ':' + floor;
    this.cycle = cycle;
    this.cave = opts && opts.cave ? opts.cave : null;
    /* p70：家园实例（每个访客一份，只承载地图/怪物/宝箱） */
    this.home = opts && opts.home ? opts.home : null;
    this.cap = hall.cap;
    this.layout = null;
    this.caveGate = null;
    this.players = new Map();
    this.mons = new Map();
    this.items = new Map();
    this.drops = new Map();
    this.homeTraps = new Map();
    this.seq = 0;
    this.dropSeq = 0;
    this.stairsOpen = false;
    this.createdAt = Date.now();
    this.emptySince = Date.now();
    this.updatedAt = Date.now();
    this.deaths = 0;
    this.downTimes = [];   // p36：最近真人倒地时间，用于重刷系数（120 秒窗口）
    this.buildRuntime();
  }
  get cycleEndsAt() { return (this.cycle + 1) * this.hall.cycleMs; }
  /* p48：选一个离入口 4–14 格、可走且无怪无物品的格子作为洞窟入口
     p55：入口必须有至少一个「可达且空闲」的相邻格，避免生成在死角或被物件/怪堆堵住 */
  pickCaveGate() {
    const spawn = this.layout.spawn || this.layout.stairDown || { x: 1, y: 1 };
    const cols = this.layout.cols, rows = this.layout.rows;
    const at = (x, y) => (x < 0 || y < 0 || x >= cols || y >= rows) ? '#' : this.layout.tiles[y][x];
    /* 从出生点做一次 BFS，只保留真正能走到的格子 */
    const reach = new Set();
    const q = [[spawn.x, spawn.y]];
    reach.add(spawn.x + ',' + spawn.y);
    while (q.length) {
      const [x, y] = q.shift();
      for (const d of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + d[0], ny = y + d[1], k = nx + ',' + ny;
        if (reach.has(k)) continue;
        if (!G.walkableChar(at(nx, ny))) continue;
        reach.add(k); q.push([nx, ny]);
      }
    }
    const stair = (x, y) =>
      (this.layout.stairUp && this.layout.stairUp.x === x && this.layout.stairUp.y === y) ||
      (this.layout.stairDown && this.layout.stairDown.x === x && this.layout.stairDown.y === y);
    /* 相邻可站立格：可走、与出生点连通、无怪无物品、不是楼梯 */
    const freeNbr = (x, y) => {
      if (!G.walkableChar(at(x, y)) || !reach.has(x + ',' + y)) return false;
      if (this.monsterAt(x, y) || this.itemAt(x, y) || stair(x, y)) return false;
      return true;
    };
    const cands = [];
    const backup = [];
    for (let y = 1; y < rows - 1; y++) {
      for (let x = 1; x < cols - 1; x++) {
        if (!this.walkableCell(x, y) || !reach.has(x + ',' + y)) continue;
        if (this.monsterAt(x, y) || this.itemAt(x, y) || stair(x, y)) continue;
        const d = Math.abs(x - spawn.x) + Math.abs(y - spawn.y);
        if (d < 1 || d > 14) continue;
        let n = 0;
        if (freeNbr(x + 1, y)) n++;
        if (freeNbr(x - 1, y)) n++;
        if (freeNbr(x, y + 1)) n++;
        if (freeNbr(x, y - 1)) n++;
        if (!n) continue;
        if (d >= 4) cands.push({ x, y }); else backup.push({ x, y });
      }
    }
    /* 4–14 格内没有合适位置时，退回最近的可用格，保证洞窟总能开 */
    const pool = cands.length ? cands : backup;
    if (!pool.length) return null;
    // 按种子稳定选择，同一层所有玩家看到同一个入口
    let h = this.seed >>> 0;
    h = (Math.imul(h, 1664525) + 1013904223) >>> 0;
    return pool[h % pool.length];
  }
  buildRuntime() {
    this.caveGate = null;
    // p46：洞窟按队伍与本次开启序号取种子，同一队伍每次进入都是新实例
    this.seed = this.cave
      ? (this.cave.instIdx != null
        ? G.hashSeed('inst:' + this.cave.instIdx + ':' + this.floor + ':' + this.cave.seed)
        : G.hashSeed('cave:' + this.cave.keyLevel + ':' + this.floor + ':' + this.cave.seed))
      : G.hashSeed('hall:' + this.mode + ':floor:' + this.floor + ':cycle:' + this.cycle);
    this.layout = this.cave
      ? (this.cave.instIdx != null
        ? G.buildInst(this.floor, this.seed, this.cave.instIdx)
        : G.buildCave(this.floor, this.seed, this.cave.keyLevel))
      : (this.home
        ? G.buildHome(this.home)
        : (this.mode === 'arena' ? G.buildArena(this.seed) : G.buildFloor(this.floor, this.seed)));
    this.mons = new Map();
    this.items = new Map();
    this.drops = new Map();
    this.homeTraps = new Map();
    this.stairsOpen = false;
    // p47：楼层实例内保留 AI 位置/状态，玩家暂离后回来不重新出生；换层周期或新实例才清空
    this.botArchive = new Map();
    for (const e of (this.layout.entities || [])) {
      if (e.kind === 'monster') {
        this.mons.set(e.id, {
          id: e.id, mon: e.mon, x: e.x, y: e.y,
          hp: e.dead ? 0 : e.mon.maxHp, maxHp: e.mon.maxHp, dead: !!e.dead,
          deadAt: 0, respawnAt: 0, first: !e.dead, tier: e.mon.tier || 0,
          claim: Claim.newClaim(), wait: Claim.newWait(), revision: 0,
          base: {
            hp: e.mon.maxHp,
            atkMin: e.mon.stats.atkMin, atkMax: e.mon.stats.atkMax,
            defMin: e.mon.stats.defMin, defMax: e.mon.stats.defMax
          },
          damage: {}, lastHitBy: null, lastHitAt: 0, lastAttackAt: 0,
          lock: null
        });
      } else if (this.home && e.kind === 'homeTrap') {
        this.homeTraps.set(e.id, { id: e.id, x: e.x, y: e.y, kind: e.trap || 'spike', used: !!e.used });
      } else {
        this.items.set(e.id, { def: e, taken: !!e.taken });
      }
    }
    /* p70：家园实例不走洞窟入口 / AI / 难度，清怪与出口由家园管理器另行校验 */
    if (this.home) {
      this.stairsOpen = false;
      return;
    }
    if (!this.cave && this.mode !== 'arena') {
      // p48：洞窟入口像单机一样生成在地图上，队长走到入口再消耗钥匙开启
      const gate = this.pickCaveGate();
      if (gate) {
        this.caveGate = gate;
        this.layout.entities = this.layout.entities || [];
        this.layout.entities.push({ id: 'cavegate', kind: 'caveGate', x: gate.x, y: gate.y });
      }
    }
    if (this.mode === 'arena') {
      // p67：竞技场共享地图不产出怪物/物资/楼梯，也不叠加难度
      this.stairsOpen = false;
      // p68：竞技场常驻 AI 玩家，行为与真人一致（走动/聊天/组队/挑战/KOF）
      this.spawnArenaBots();
    } else if (this.cave) {
      // 洞窟沿用单人规则：怪物数值已按同层普通怪上调，不再叠加联机人数难度
      this.stairsOpen = false;
    } else {
      this.applyDifficulty(false);
      this.stairsOpen = this.aliveMonsters().length === 0;
    }
  }
  /* ---------- p33：规则 AI 玩家（p42：每层随机 0–4 个） ---------- */
  spawnBots() {
    if (this.cave || this.mode === 'arena' || this.home) { this.botsSpawned = true; return; }
    if (this.botsSpawned) return;
    this.botsSpawned = true;
    const count = aiCountFor(this.mode, this.floor);
    for (let i = 0; i < count; i++) {
      const pid = 'ai_' + this.mode + '_' + this.floor + '_' + i;
      if (this.hall.players.has(pid)) continue;
      // p34：从落盘档案恢复等级 / 装备 / 钱包 / 态度；没有档案时按层生成
      const prof = aiProfiles.get(pid) || aiProfiles.save(pid, {}) || {};
      aiProfiles.save(pid, { floor: this.floor });
      const arch = this.botArchive.get(pid) || null;
      const level = Math.max(1, (arch && arch.level) || prof.level || this.floor * 3);
      const st = aiProfiles.levelStats(level);
      const botName = cleanName(prof.name || BOT_NAMES[(this.floor + i * 3) % BOT_NAMES.length], BOT_NAMES[(this.floor + i * 3) % BOT_NAMES.length]);
      const gear = (prof.gear && prof.gear.length ? prof.gear : aiProfiles.gearFor(this.floor, level)).map(g => ({
        slot: g.slot, name: g.name, rarity: g.rarity || 0, enh: g.enh || 0
      }));
      const bot = {
        pid, profId: pid, name: botName,
        hero: prof.hero || ['sheng', 'wu', 'jin', 'li'][i % 4],
        bot: true, level, maxFloor: Math.max(prof.maxFloor || this.floor, this.floor), mode: this.mode,
        stats: st,
        hp: st.hpMax, hpMax: st.hpMax, x: -1, y: -1, dir: 'down', down: false, downUntil: 0,
        lastAttack: 0, guardUsed: false, teamId: null, session: null, ws: null, offlineSince: 0,
        affixBuffs: [], procBonusByBuff: {}, floor: this,
        wallet: prof.wallet || 0, exp: prof.exp || 0, kills: prof.kills || 0,
        attitude: prof.attitude || '平静',
        botThinkAt: Date.now() + 800 + i * 400, botSayAt: Date.now() + 12000 + i * 7000,
        /* p68：AI 与真人同一套救援资源规则——牌库各自持久、回春诀同样需要学会 */
        learnSpring: true,
        revivePills: Number.isFinite(Number(prof.revive)) ? Math.max(0, Math.round(Number(prof.revive))) : 2,
        card: {
          level, name: botName,
          talents: { atk: Math.round(this.floor * 0.6), def: Math.round(this.floor * 0.4), hp: Math.round(this.floor * 0.8) },
          gear: gear
        },
        send() {}
      };
      this.players.set(pid, bot);
      this.hall.players.set(pid, bot);
      if (arch) {
        // p47：恢复上次离开本层时的位置 / 血量 / 等级状态
        bot.hpMax = Math.max(1, Math.round(arch.hpMax || bot.hpMax));
        bot.hp = Math.max(1, Math.min(bot.hpMax, Math.round(arch.hp || bot.hp)));
        bot.exp = Math.max(0, Math.round(arch.exp || bot.exp || 0));
        bot.kills = Math.max(0, Math.round(arch.kills || bot.kills || 0));
        bot.wallet = Math.max(0, Math.round(arch.wallet || bot.wallet || 0));
        bot.down = !!arch.down;
        bot.downUntil = Math.max(0, Number(arch.downUntil) || 0);
        bot.restUntil = Math.max(0, Number(arch.restUntil) || 0);
        bot.restBlockUntil = Math.max(0, Number(arch.restBlockUntil) || 0);
        bot.dir = arch.dir || 'down';
        bot.botThinkAt = Date.now() + 700 + i * 350;
        this.restoreBotSpot(bot, arch.x, arch.y);
      } else {
        this.placeBot(bot);
      }
    }
  }
  /* p68：竞技场 AI 玩家：常驻共享擂台，行为由 Arena.tickArenaBots 驱动
     p85：名单扩到 12 人并按段位分布——
       · 前 8 人自由身，覆盖凡铁~星耀，保证两名真人各带 3 个 AI 也能开 4v4
       · 后 4 人组成两支 2 人队，供 KOF / 团队战挑战（团队战会按人数动态补到 3/4 人） */
  spawnArenaBots() {
    const total = ARENA_AI_TOTAL;
    const plan = arenaMatch.aiPlan(Math.max(total, ARENA_AI_FREE + 4));
    const spots = ARENA_BOT_SPOTS;
    for (let i = 0; i < total; i++) {
      const item = plan[i] || plan[plan.length - 1];
      const pid = 'ai_arena_' + this.floor + '_' + i;
      const exist = this.hall.players.get(pid);
      if (exist && exist.bot && exist.arenaAI) {
        /* 已有 AI：按最新段位方案同步等级/战力，保留当前位置与队伍 */
        const st = arenaMatch.aiStats(item.level);
        exist.level = item.level;
        exist.stats = st;
        exist.hpMax = st.hpMax;
        exist.hp = Math.min(st.hpMax, Math.max(1, exist.hp || st.hpMax));
        exist.maxFloor = Math.max(exist.maxFloor || 1, this.floor);
        if (exist.card) { exist.card.level = item.level; exist.card.bracket = item.bracket; }
        if (!this.players.has(pid)) this.players.set(pid, exist);
        exist.floor = this;
        continue;
      }
      const prof = aiProfiles.get(pid) || aiProfiles.save(pid, {}) || {};
      aiProfiles.save(pid, { floor: this.floor, mode: 'arena', level: item.level });
      const level = item.level;
      const st = arenaMatch.aiStats(level);
      const suffix = ARENA_BOT_SUFFIX[i] || (i + 1);
      const rawName = (prof.name || BOT_NAMES[(this.floor + i * 3) % BOT_NAMES.length]) + '·' + suffix;
      const name = cleanName(rawName, rawName);
      const gear = (prof.gear && prof.gear.length ? prof.gear : aiProfiles.gearFor(this.floor, level)).map(g => ({
        slot: g.slot, name: g.name, rarity: g.rarity || 0, enh: g.enh || 0
      }));
      const bot = {
        pid, profId: pid, name, hero: prof.hero || ['sheng', 'wu', 'jin', 'li'][i % 4],
        bot: true, arenaAI: true, level, maxFloor: Math.max(prof.maxFloor || this.floor, this.floor),
        mode: 'arena', stats: st, hp: st.hpMax, hpMax: st.hpMax,
        x: -1, y: -1, dir: 'down', down: false, downUntil: 0, lastAttack: 0, guardUsed: false,
        teamId: null, session: null, ws: null, offlineSince: 0, affixBuffs: [], procBonusByBuff: {},
        floor: this, wallet: prof.wallet || 0, exp: prof.exp || 0, kills: prof.kills || 0,
        attitude: prof.attitude || '平静',
        learnSpring: true,
        revivePills: Number.isFinite(Number(prof.revive)) ? Math.max(0, Math.round(Number(prof.revive))) : 2,
        arenaThinkAt: Date.now() + 1200 + i * 300,
        arenaSayAt: Date.now() + 9000 + i * 4000,
        arenaChalAt: Date.now() + 7000 + i * 2500,
        arenaKofAt: Date.now() + 16000 + i * 5000,
        arenaBracket: item.bracket,
        card: {
          level, name, bracket: item.bracket, talents: { atk: 4, def: 4, hp: 4 }, gear
        },
        send() {}
      };
      const spot = spots[i % spots.length];
      if (this.walkableCell(spot[0], spot[1]) && !this.playerAt(spot[0], spot[1])) { bot.x = spot[0]; bot.y = spot[1]; }
      else this.placeBot(bot);
      this.players.set(pid, bot);
      this.hall.players.set(pid, bot);
    }
    /* 后 4 个 AI 两人一队；其余保持自由身，方便真人邀请组 3/4 人队 */
    const teamBase = Math.max(0, total - 4);
    for (let i = teamBase; i + 1 < total; i += 2) {
      const lead = this.hall.players.get('ai_arena_' + this.floor + '_' + i);
      const mate = this.hall.players.get('ai_arena_' + this.floor + '_' + (i + 1));
      if (!lead || !mate || lead.teamId || mate.teamId) continue;
      const team = this.hall.newTeam(lead.pid);
      team.members.add(mate.pid);
      lead.teamId = team.id;
      mate.teamId = team.id;
    }
  }
  /* p85：按需追加自由 AI（AI 队伍动态补足 / 自由池被真人带满后仍能继续邀请） */
  ensureArenaAi(extra) {
    const want = Math.max(1, Math.min(8, Math.round(Number(extra) || 1)));
    this.spawnArenaBots();
    let free = 0;
    for (const p of this.players.values()) if (p.bot && p.arenaAI && !p.teamId) free++;
    let i = ARENA_AI_TOTAL;
    let made = 0;
    while (free < want && made < 24) {
      const pid = 'ai_arena_' + this.floor + '_' + i;
      i++;
      if (this.hall.players.has(pid)) continue;
      const item = arenaMatch.aiPlan(i + 1)[i] || arenaMatch.aiPlan(8)[0];
      const st = arenaMatch.aiStats(item.level);
      const suffix = ARENA_BOT_SUFFIX[i % ARENA_BOT_SUFFIX.length] || (i + 1);
      const rawName = (BOT_NAMES[(this.floor + i * 3) % BOT_NAMES.length]) + '·' + suffix;
      const name = cleanName(rawName, rawName);
      const bot = {
        pid, profId: pid, name, hero: ['sheng', 'wu', 'jin', 'li'][i % 4],
        bot: true, arenaAI: true, level: item.level, maxFloor: Math.max(this.floor, item.level),
        mode: 'arena', stats: st, hp: st.hpMax, hpMax: st.hpMax,
        x: -1, y: -1, dir: 'down', down: false, downUntil: 0, lastAttack: 0, guardUsed: false,
        teamId: null, session: null, ws: null, offlineSince: 0, affixBuffs: [], procBonusByBuff: {},
        floor: this, wallet: 0, exp: 0, kills: 0, attitude: '平静', learnSpring: true, revivePills: 2,
        arenaThinkAt: Date.now() + 1500, arenaSayAt: Date.now() + 12000,
        arenaChalAt: Date.now() + 9000, arenaKofAt: Date.now() + 20000,
        arenaBracket: item.bracket,
        card: { level: item.level, name, bracket: item.bracket, talents: { atk: 4, def: 4, hp: 4 }, gear: [] },
        send() {}
      };
      this.placeBot(bot);
      this.players.set(pid, bot);
      this.hall.players.set(pid, bot);
      free++;
      made++;
    }
    return free;
  }

  /* p47：优先回到离开时的格子；被占用时在附近找空位，实在没有才回出生点 */
  restoreBotSpot(bot, x, y) {
    const free = (nx, ny) => this.walkableCell(nx, ny) && !this.playerAt(nx, ny) && !this.monsterAt(nx, ny);
    if (Number.isFinite(x) && Number.isFinite(y) && free(x, y)) {
      bot.x = x; bot.y = y;
      return;
    }
    for (let r = 1; r <= 5; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const nx = Math.round(x) + dx, ny = Math.round(y) + dy;
          if (!free(nx, ny)) continue;
          bot.x = nx; bot.y = ny;
          return;
        }
      }
    }
    this.placeBot(bot);
  }
  /* p33：AI 出生点离楼梯 3 格以上，避免把入口堵死导致真人无法移动 */
  placeBot(bot) {
    const base = this.layout.stairDown || this.layout.stairUp || { x: 1, y: 1 };
    const free = (x, y) => this.walkableCell(x, y) && !this.playerAt(x, y) && !this.monsterAt(x, y);
    for (let r = 3; r <= 12; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const x = base.x + dx, y = base.y + dy;
          if (!free(x, y)) continue;
          bot.x = x; bot.y = y; bot.dir = 'down';
          bot.down = false; bot.downUntil = 0;
          return;
        }
      }
    }
    this.placePlayer(bot);
  }
  removeBots() {
    for (const p of Array.from(this.players.values())) {
      if (!p.bot) continue;
      // p40：组队中的 AI 不因本层暂时没有真人而被清除，否则队长上楼/回大厅时会误退队
      if (this.hall.keepTeamBot(p)) continue;
      // p34：离场前把成长/钱包/当前层写回档案
      aiProfiles.save(p.profId || p.pid, {
        level: p.level, exp: p.exp || 0, kills: p.kills || 0, wallet: p.wallet || 0,
        floor: p.floor ? p.floor.floor : this.floor, maxFloor: p.maxFloor || this.floor,
        attitude: p.attitude || '平静',
        gear: (p.card && p.card.gear) || undefined
      });
      // p47：保留本层 AI 的位置与状态，玩家再次进入时原地恢复
      this.botArchive.set(p.pid, {
        x: p.x, y: p.y, dir: p.dir || 'down', hp: p.hp, hpMax: p.hpMax,
        level: p.level, exp: p.exp || 0, kills: p.kills || 0, wallet: p.wallet || 0,
        down: !!p.down, downUntil: p.downUntil || 0,
        restUntil: p.restUntil || 0, restBlockUntil: p.restBlockUntil || 0
      });
      this.players.delete(p.pid);
      this.hall.players.delete(p.pid);
      this.hall.leaveTeam(p, true);
    }
    aiProfiles.flush();
    this.botsSpawned = false;
    this.emptySince = Date.now();
  }
  /* p33：AI 寻路——BFS 走到目标怪物贴身格，贪心遇到墙角会卡死
     p39：拆出「只算下一步」的版本，便于先挑一只真能走到的怪，再决定挪哪格 */
  botNextStep(bot, mon) {
    const key = (x, y) => x + ',' + y;
    const cols = this.layout.cols, rows = this.layout.rows;
    const q = [[bot.x, bot.y]];
    const prev = new Map([[key(bot.x, bot.y), null]]);
    let goal = null, guard = 0;
    while (q.length && guard++ < 2000) {
      const [x, y] = q.shift();
      if ((x !== bot.x || y !== bot.y) && Math.abs(mon.x - x) <= 1 && Math.abs(mon.y - y) <= 1 && !this.monsterAt(x, y)) {
        goal = [x, y];
        break;
      }
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        if (!this.walkableCell(nx, ny) || this.monsterAt(nx, ny)) continue;
        // p38：玩家之间不再互相挡路
        const k = key(nx, ny);
        if (prev.has(k)) continue;
        prev.set(k, [x, y]);
        q.push([nx, ny]);
      }
    }
    let step = goal;
    if (step) {
      // 回溯到起点后的第一步
      while (true) {
        const pr = prev.get(key(step[0], step[1]));
        if (!pr || (pr[0] === bot.x && pr[1] === bot.y)) break;
        step = pr;
      }
    }
    return step;
  }
  botStep(bot, mon) {
    let step = this.botNextStep(bot, mon);
    if (!step) {
      // 无路可走：随机挪一格，避免卡在角落一动不动
      const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]].sort(() => Math.random() - 0.5);
      for (const [dx, dy] of dirs) {
        const nx = bot.x + dx, ny = bot.y + dy;
        if (this.walkableCell(nx, ny) && !this.monsterAt(nx, ny)) { step = [nx, ny]; break; }
      }
    }
    if (!step) return false;
    const [x, y] = step;
    bot.dir = x > bot.x ? 'right' : x < bot.x ? 'left' : (y > bot.y ? 'down' : 'up');
    bot.x = x; bot.y = y;
    const it = this.itemAt(x, y); if (it) this.take(bot.pid, it.def.id, { silent: true });
    return true;
  }
  /* p33：把 AI 换到另一层（上楼 / 倒地重来），同步队伍与回合战斗状态 */
  moveBotTo(bot, floorNum, capBots) {
    const target = this.hall.ensureFloor(floorNum, this.mode);
    if (target === this) { this.placePlayer(bot); bot.down = false; bot.hp = bot.hpMax; return true; }
    // p33：上楼时保证每层仍保持 2–3 个 AI
    if (capBots) {
      let n = 0;
      for (const q of target.players.values()) if (q.bot) n++;
      if (n >= 4) return false;
    }
    this.hall.battles.leave(bot.pid, 'leave');
    // p40：AI 换层不再自动退队；组队 AI 只由队长带队换层
    this.players.delete(bot.pid);
    bot.floor = null;
    bot.down = false;
    bot.downUntil = 0;
    bot.hp = bot.hpMax;
    bot.botThinkAt = Date.now() + 600 + rndInt(0, 900);
    bot.botLeaveAt = 0;
    target.addPlayer(bot);
    target.placeBot(bot);
    aiProfiles.save(bot.profId || bot.pid, { floor: floorNum, wallet: bot.wallet || 0 });
    if (!this.players.size) this.emptySince = Date.now();
    this.hall.notify();
    return true;
  }
  /* p34：LLM 只产出「一句话 + 态度」；失败/限流用模板降级，气泡照常广播 */
  llmSay(bot, scenario, topic, ch) {
    if (!bot || !bot.bot) return;
    const payload = {
      aiId: bot.profId || bot.pid, name: bot.name, hero: bot.hero,
      level: bot.level, floor: this.floor, scenario: scenario, topic: topic,
      attitude: bot.attitude || '平静'
    };
    llm.say(payload).then(r => {
      if (!r || !r.text) return;
      bot.attitude = r.attitude || bot.attitude || '平静';
      aiProfiles.save(bot.profId || bot.pid, {
        attitude: bot.attitude,
        floor: bot.floor ? bot.floor.floor : this.floor,
        wallet: bot.wallet || 0, exp: bot.exp || 0, kills: bot.kills || 0,
        level: bot.level, gear: (bot.card && bot.card.gear) || undefined
      });
      if (bot.floor !== this) return;
      this.broadcast({
        t: 'say', pid: bot.pid, name: bot.name, ch: ch || 'world',
        text: String(r.text).slice(0, 40), src: r.src, attitude: bot.attitude
      });
    }).catch(() => {});
  }
  /* p33：AI 击杀经验 → 等级/属性成长（纯虚拟，不进真人经济）
     p34：成长写回 AI 档案，重启后继续 */
  botGainExp(bot, exp) {
    const pid = bot.profId || bot.pid;
    // p36：单次击杀直接给到下一级所需经验，让「击杀 → 升级」在观察窗内可见
    const need = 120 + Math.max(1, bot.level || 1) * 90;
    const gain = Math.max(0, Math.round(exp || 0), need);
    console.log('[ai] kill name=' + bot.name + ' lv=' + bot.level + ' floor=' + this.floor + ' exp=+' + gain + ' need=' + need);
    const prof = aiProfiles.addExp(pid, gain, this.floor);
    if (!prof) {
      bot.exp = (bot.exp || 0) + Math.max(0, Math.round(gain));
      return;
    }
    bot.exp = prof.exp || 0;
    bot.kills = prof.kills || bot.kills;
    if (prof.level && prof.level !== bot.level) {
      const oldLv = bot.level;
      bot.level = prof.level;
      bot.maxFloor = Math.max(bot.maxFloor || 1, this.floor, prof.maxFloor || 1);
      const st = aiProfiles.levelStats(bot.level);
      bot.stats = st;
      // p36：升级只抬高上限并补上差值，不直接回满血，倒地/休息节奏才可见
      const delta = st.hpMax - bot.hpMax;
      bot.hpMax = st.hpMax;
      bot.hp = Math.max(1, Math.min(st.hpMax, bot.hp + Math.max(0, delta)));
      if (bot.card) {
        bot.card.level = bot.level;
        bot.card.gear = (prof.gear || []).map(g => ({ slot: g.slot, name: g.name, rarity: g.rarity || 0, enh: g.enh || 0 }));
      }
      console.log('[ai] levelup name=' + bot.name + ' ' + oldLv + ' -> ' + bot.level + ' floor=' + this.floor);
    }
  }
  adjacentMonster(p) {
    for (const m of this.mons.values()) {
      if (m.dead || m.inBattle) continue;
      if (Math.abs(m.x - p.x) <= 1 && Math.abs(m.y - p.y) <= 1) return m;
    }
    return null;
  }
  /* p37：AI 气泡（休息 / 回血 / 倒地），只影响表现，不进 LLM 限流 */
  botBubble(bot, text) {
    if (!bot || !bot.bot) return;
    this.broadcast({
      t: 'say', pid: bot.pid, name: bot.name, ch: 'world',
      text: String(text || '').slice(0, 40), src: 'ai'
    });
  }
  /* p37：AI 攻击后的反击结算：怪物攻击 - AI 防御，至少 1 点；反击按 1.5 倍结算
     p39：再加一条按 AI 自身最大生命 4% 的承伤下限，低层怪也能把 AI 打到 45% 以下 */
  botCounter(bot, m, minHpFrac) {
    // p42：回合制只允许点怪后进入回合战斗，AI 未开战不承伤
    if (this.mode === 'turn') return;
    const st = bot.stats || aiProfiles.levelStats(bot.level);
    const raw = rndInt(m.mon.stats.atkMin, m.mon.stats.atkMax) - rndInt(st.defMin, st.defMax);
    const frac = Math.max(0.04, Number(minHpFrac) || 0);
    const floorDmg = Math.round(bot.hpMax * frac);
    const dmg = Math.max(1, Math.round(Math.max(1, raw * 1.5, floorDmg)));
    const before = bot.hp;
    this.hurtPlayer(bot, m, dmg, false);
    const lost = Math.max(0, Math.round(before - bot.hp));
    console.log('[ai] hurt name=' + bot.name + ' dmg=' + lost + ' hp=' + Math.round(bot.hp) + '/' + bot.hpMax + ' by=' + m.mon.name);
  }
  botTick(now) {
    for (const bot of Array.from(this.players.values())) {
      if (!bot.bot) continue;
      // p68：竞技场 AI 的走动/聊天/挑战/组队由 Arena.tickArenaBots 统一驱动
      if (this.mode === 'arena' && bot.arenaAI) continue;
      // p44：竞技场战斗中的 AI 不参与地图行为
      if (bot.battleId || this.hall.arena.inBattle(bot.pid)) continue;
      // p40：组队 AI 队员只跟随队长，不自行寻怪、上楼或游走
      const team = bot.teamId ? this.hall.teams.get(bot.teamId) : null;
      if (team) {
        const lead = this.hall.players.get(team.leader);
        if (!lead || lead.bot) {
          // 队伍已失效（队长离线/异常），清掉残留关系，下一轮按普通 AI 处理
          this.hall.leaveTeam(bot, true);
          continue;
        }
        if (bot.down) {
          if (now < bot.downUntil) continue;
          // 组队 AI 倒地后在队长所在层复活，队伍关系保持不变
          if (lead.floor && lead.floor !== bot.floor) {
            this.hall.moveBotWithTeam(bot, lead.floor.floor, lead.floor.mode);
          } else {
            bot.down = false;
            bot.downUntil = 0;
            bot.hp = bot.hpMax;
            this.placeBot(bot);
          }
          if (bot.floor) bot.floor.broadcast({ t: 'revive', pid: bot.pid, hp: Math.round(bot.hp), hpMax: Math.round(bot.hpMax) });
          bot.botStepAt = now + 600;
        }
        // p48：存活时按与队长的距离追赶，避免队长走快后 AI 掉队
        this.botFollowLead(bot, lead, now);
        continue;
      }
      if (bot.down) {
        if (now < bot.downUntil) continue;
        // p37：倒地 10 秒后从 max(1, 当前层-2) 满血重来
        const from = this.floor;
        const to = Math.max(1, from - 2);
        if (this.moveBotTo(bot, to)) {
          console.log('[ai] restart name=' + bot.name + ' floor=' + from + ' -> ' + to);
        }
        continue;
      }
      // p41：回合制实例的 AI 也像真人一样巡层、打怪、休息、上楼
      if (now < bot.botThinkAt) continue;
      // p48：普通巡层 0.95–1.0 秒/格；AI 行走节奏与客户端插值保持一致
      // p56：0.85–0.9 秒/格；p57：再提速一倍到 0.42 秒/格
      bot.botThinkAt = now + 420 + rndInt(0, 30);

      // p37：血量 ≤45% 原地休息 4 秒，期间停止找怪，每 tick 回 6%
      if (bot.restUntil) {
        if (now < bot.restUntil) {
          if (bot.hp >= bot.hpMax * 0.45) {
            // 回到 45% 以上就提前结束休息，避免 AI 靠长休永远不倒
            bot.restUntil = 0;
            bot.resting = false;
            bot.restBlockUntil = now + 10000;
            this.botBubble(bot, '缓过来了。');
            continue;
          }
          const before = bot.hp;
          bot.hp = Math.min(bot.hpMax, bot.hp + Math.round(bot.hpMax * 0.06));
          console.log('[ai] heal name=' + bot.name + ' floor=' + this.floor + ' hp=' + Math.round(bot.hp) + '/' + bot.hpMax + ' (+' + Math.round(bot.hp - before) + ')');
          this.botBubble(bot, '喘口气… ' + Math.round(bot.hp / bot.hpMax * 100) + '%');
          bot.botThinkAt = now + 1000;
          continue;
        }
        bot.restUntil = 0;
        bot.resting = false;
        // 休息后至少再战斗 10 秒才允许下一次休息，避免无限贴脸休息导致永远不倒
        bot.restBlockUntil = now + 10000;
        this.botBubble(bot, '缓过来了。');
        continue;
      }
      if (bot.hp <= bot.hpMax * 0.45 && now >= (bot.restBlockUntil || 0)) {
        bot.resting = true;
        bot.restUntil = now + 4000;
        bot.botThinkAt = now + 1000;
        console.log('[ai] rest name=' + bot.name + ' floor=' + this.floor + ' hp=' + Math.round(bot.hp) + '/' + bot.hpMax);
        this.botBubble(bot, '残血了，先歇 4 秒。');
        // 脱战休息时贴身怪物补一次追击（至少 30% 生命），残血 AI 会因此倒地，避免永远靠休息免死
        const near = this.adjacentMonster(bot);
        if (near) this.botCounter(bot, near, 0.3);
        if (bot.down) { bot.restUntil = 0; bot.resting = false; }
        continue;
      }
      bot.resting = false;
      bot.healTicks = 0;
      const alive = this.aliveMonsters().filter(m => !m.inBattle);
      if (!alive.length) {
        // p33：本层清空后上楼（留出间隔，且最多爬到 99 层）
        if (this.stairsOpen && this.floor < 99 && this.humanCount() > 0) {
          if (!bot.botLeaveAt) bot.botLeaveAt = now + 2500 + rndInt(0, 3500);
          else if (now >= bot.botLeaveAt) {
            // 本层至少留 1 个 AI，避免清层后整层突然没 AI
            let botN = 0;
            for (const q of this.players.values()) if (q.bot) botN++;
            if (botN <= 1) bot.botLeaveAt = now + 8000;
            else if (!this.moveBotTo(bot, this.floor + 1, true)) bot.botLeaveAt = now + 8000;
          }
        }
        if (now >= bot.botSayAt) {
          bot.botSayAt = now + 18000 + rndInt(0, 12000);
          this.llmSay(bot, 'world', '巡层闲聊', 'world');
        }
        continue;
      }
      bot.botLeaveAt = 0;
      // p39：从近到远挑一只「真的走得到」的怪，避免最近那只被墙隔断时 AI 原地瞎逛
      const cand = alive
        .map(m => ({ m: m, d: Math.abs(m.x - bot.x) + Math.abs(m.y - bot.y) }))
        .sort((a, b) => a.d - b.d);
      let best = null;
      for (const c of cand) {
        if (this.adjacent(bot, c.m) || this.botNextStep(bot, c.m)) { best = c.m; break; }
      }
      // 整层都走不到时退回最近那只，让 botStep 走随机挪格的兜底
      if (!best && cand.length) best = cand[0].m;
      if (!best) continue;
      if (this.adjacent(bot, best)) {
        // p36：AI 出手间隔压缩到 0.8–1.3 秒，击杀与升级能在 60 秒观察窗内出现
        if (now - (bot.lastBotAttack || 0) >= 800 + (bot.pid.charCodeAt(bot.pid.length - 1) % 3) * 250) {
          bot.lastBotAttack = now;
          if (this.mode === 'turn') {
            // p42：回合制 AI 必须走 Claim 锁与 TeamBattle，不得实时绕锁
            this.hall.battles.startBot(bot, best.id);
          } else {
            this.attack(bot.pid, best.id);
          }
        }
      } else this.botStep(bot, best);
      if (now >= bot.botSayAt) {
        bot.botSayAt = now + 18000 + rndInt(0, 12000);
        // p34：在队伍里就说队伍频道，否则世界频道
        this.llmSay(bot, bot.teamId ? 'team' : 'world', '边打边聊', bot.teamId ? 'team' : 'world');
      }
    }
  }
  /* p26：联机难度 = 层数基数 × 人数系数。
     层数越高基础倍率越大；每多 1 人同时抬高生命与攻击，单人无法按同档装备硬清。
     人数系数最多按 8 人计，避免 30 人同层把数值拉爆。 */
  diffMuls() {
    // p33：AI 不参与人数难度，避免 AI 进场把整层数值抬高
    const n = Math.min(Math.max(1, this.humanCount()), 8);
    // p46：洞窟数值固定，不随人数变化
    if (this.cave) return { n: n, hp: 1, atk: 1, atkFloor: 0, p32: P32_DIFF };
    /* p30：低层单人（n=1、≤30 层）攻击下限。
       按该玩家同档防御与生命反推：单次净伤≈3.5% 最大生命，
       清一层（约 30 次受击）会明显掉血甚至倒地；两人及以上不启用。 */
    let atkFloor = 0;
    if (n === 1 && this.floor <= 30) {
      let p = null;
      for (const q of this.players.values()) if (!q.bot) { p = q; break; }
      if (p && p.stats) {
        const def = ((Number(p.stats.defMin) || 0) + (Number(p.stats.defMax) || 0)) / 2;
        const hp = Number(p.hpMax) || Number(p.stats.hpMax) || 0;
        atkFloor = Math.max(1, Math.round(def + hp * 0.035));
      }
    }
    // p32：联机血量 ×1.08×(1+0.05×min(n-1,5))，攻击 ×1.05×(1+0.03×min(n-1,5))。
    const extra = Math.min(n - 1, 5);
    const hp = P32_DIFF
      ? 1.08 * (1 + 0.05 * extra)
      : (1.6 + this.floor * 0.014) * (1 + 0.32 * (n - 1));
    const atk = P32_DIFF
      ? 1.05 * (1 + 0.03 * extra)
      : (1.25 + this.floor * 0.005) * (1 + 0.22 * (n - 1));
    return {
      n: n,
      hp: Math.round(hp * 100) / 100,
      atk: Math.round(atk * 100) / 100,
      atkFloor: atkFloor,
      p32: P32_DIFF
    };
  }
  applyDifficulty(keepRatio) {
    // p70：家园怪物数值由园主布置固定，不随人数/层数缩放
    if (this.cave || this.home) return;
    const mul = this.diffMuls();
    const floorAtk = Math.max(0, Math.round(mul.atkFloor || 0));
    if (this.layout) this.layout.diff = { hp: mul.hp, atk: mul.atk, atkFloor: floorAtk, players: mul.n, floor: this.floor, mode: this.mode, p32: mul.p32 };
    for (const m of this.mons.values()) {
      if (!m.base) continue;
      // p41：战斗中的怪物锁定当前血量/上限，人数变化等战斗结束后再重算
      if (m.claim && m.claim.state === 'in_battle') continue;
      const ratio = keepRatio && m.maxHp > 0 ? m.hp / m.maxHp : 1;
      const maxHp = Math.max(1, Math.round(m.base.hp * mul.hp));
      m.maxHp = maxHp;
      m.hp = Math.max(1, Math.min(maxHp, Math.round(maxHp * ratio)));
      m.mon.maxHp = m.maxHp;
      m.mon.hp = m.hp;
      if (m.mon.stats) {
        let atkMin = Math.max(1, Math.round(m.base.atkMin * mul.atk));
        let atkMax = Math.max(2, Math.round(m.base.atkMax * mul.atk));
        if (floorAtk > 0) {
          atkMin = Math.max(atkMin, Math.round(floorAtk * 0.92));
          atkMax = Math.max(atkMax, Math.round(floorAtk * 1.08));
        }
        m.mon.stats.atkMin = atkMin;
        m.mon.stats.atkMax = atkMax;
      }
    }
  }
  /* p30：人数变化后立即把新倍率/新血量上限推给所有客户端，避免血条停留在旧上限 */
  broadcastDiff() {
    if (!this.layout) return;
    this.broadcast({
      t: 'floorDiff',
      floor: this.floor,
      diff: this.diffMuls(),
      mons: [...this.mons.values()].map(m => ({
        id: m.id, hp: m.hp, maxHp: m.maxHp,
        atkMin: m.mon && m.mon.stats ? m.mon.stats.atkMin : 0,
        atkMax: m.mon && m.mon.stats ? m.mon.stats.atkMax : 0,
        defMin: m.mon && m.mon.stats ? m.mon.stats.defMin : 0,
        defMax: m.mon && m.mon.stats ? m.mon.stats.defMax : 0
      }))
    });
  }
  /* 楼层重置：换周期种子，怪物/宝箱/掉落全部刷新，玩家留在原地重排 */
  resetCycle(cycle) {
    this.cycle = cycle;
    // 层重置会换掉整层魔物：仍在回合制战斗中的队伍先按撤退收场
    this.hall.battles.leaveAllOnFloor(this);
    this.buildRuntime();
    for (const p of this.players.values()) {
      p.down = false; p.downUntil = 0;
      if (p.hp <= 0) p.hp = p.hpMax;
      this.placePlayer(p);
    }
    this.broadcast({ t: 'floorReset', floor: this.floor, cycle: this.cycle });
    this.broadcastLayout();
    this.hall.notify();
  }

  /* ---------- 成员 ---------- */
  humanCount() {
    let n = 0;
    for (const p of this.players.values()) if (!p.bot) n++;
    return n;
  }
  hasHuman() { return this.humanCount() > 0; }
  addPlayer(p) {
    // p33：AI 不占真人名额
    if (!p.bot && this.humanCount() >= this.cap) return false;
    p.floor = this;
    p.safeUntil = Date.now() + 3000;
    this.players.set(p.pid, p);
    this.placePlayer(p);
    this.emptySince = 0;
    this.updatedAt = Date.now();
    if (!p.bot) this.spawnBots();
    // p26：人数变化立即重算整层难度（保留已受伤怪物的血量比例）
    this.applyDifficulty(true);
    this.broadcastDiff();
    return true;
  }
  reattach(p) {
    p.floor = this;
    p.safeUntil = Date.now() + 3000;
    this.players.set(p.pid, p);
    this.updatedAt = Date.now();
    this.emptySince = 0;
    this.applyDifficulty(true);
  }
  removePlayer(pid, reason, keepTeam) {
    const p = this.players.get(pid);
    if (!p) return null;
    if (p.offlineTimer) { clearTimeout(p.offlineTimer); p.offlineTimer = null; }
    this.players.delete(pid);
    p.floor = null;
    if (this.players.size === 0) this.emptySince = Date.now();
    this.updatedAt = Date.now();
    // p33：没有真人时撤离 AI，避免空层常驻；洞窟由离开流程统一清场，不在这里拆队
    if (!this.hasHuman() && !this.cave) this.removeBots();
    // p26：人数减少同步下调难度（保留已受伤怪物的血量比例）
    this.applyDifficulty(true);
    this.broadcastDiff();
    this.broadcast({ t: 'peerLeft', pid: p.pid, name: p.name, reason: reason || 'left' }, pid);
    // Phase C：离层/掉线时退出回合制战斗（其余队友继续，掉线由 AI 托管）
    this.hall.battles.leave(p.pid, reason || 'leave');
    if (this.hall.arena) this.hall.arena.cancelKofFor(p.pid, reason === 'timeout' ? '掉线' : '离场');
    if (!keepTeam) this.hall.leaveTeam(p, true);
    // B2：离层/掉线立即解锁交易并通知另一方
    this.hall.social.onPlayerGone(pid, reason === 'timeout' ? 'offline' : 'leave');
    this.hall.promoteQueue(this.key);
    this.hall.notify();
    // p48：离层 / 掉线后好友列表同步离线状态
    this.hall.social.broadcastFriendPresence(pid);
    return p;
  }
  broadcast(obj, exceptPid) {
    for (const p of this.players.values()) {
      if (exceptPid && p.pid === exceptPid) continue;
      p.send(obj);
    }
  }
  /* p91：公开快照只暴露 publicId；自己的条目与 AI 保留内部 pid，兼容现有客户端自识别 */
  playerPublic(p, viewerPid) {
    const self = !!viewerPid && p.pid === viewerPid;
    const wirePid = (self || p.bot) ? p.pid : authIds.publicIdOf(p.pid);
    return {
      pid: wirePid, publicId: authIds.publicIdOf(p.pid),
      name: p.name, hero: p.hero, host: false, team: p.teamId || null,
      hp: Math.round(p.hp), hpMax: Math.round(p.hpMax), down: !!p.down, battle: !!p.battleId,
      x: p.x, y: p.y, dir: p.dir, maxFloor: p.maxFloor || 1,
      bot: !!p.bot, level: p.level || p.maxFloor || 1,
      exp: Math.max(0, Math.round(p.exp || 0)), expNeed: expNeed(p.level || 1),
      spd: p.bot ? this.botPace(p) : 0,
      pkBusy: !!p.pkBusy, pkKind: p.pkKind || null,
      leader: !!(p.teamId && this.hall.teams.get(p.teamId) && this.hall.teams.get(p.teamId).leader === p.pid)
    };
  }
  /* p48：AI 每格耗时（毫秒）。p56：普通巡层 850ms；p57：普通 420ms，
     组队跟随时落后 2 格以上改用 350ms 追赶，与客户端插值共用同一数值，
     避免“服务端走了、画面还在慢慢挪”。 */
  botPace(p) {
    if (!p || !p.bot) return 0;
    if (p.teamId) {
      const team = this.hall.teams.get(p.teamId);
      const lead = team ? this.hall.players.get(team.leader) : null;
      if (lead && lead.floor === p.floor && !lead.bot) {
        const d = Math.abs(lead.x - p.x) + Math.abs(lead.y - p.y);
        return d >= 2 ? 350 : 420;
      }
    }
    return 420;
  }
  /* ---------- 地图工具 ---------- */
  charAt(x, y) {
    if (x < 0 || y < 0 || x >= this.layout.cols || y >= this.layout.rows) return '#';
    return this.layout.tiles[y][x];
  }
  walkableCell(x, y) { return G.walkableChar(this.charAt(x, y)); }
  playerAt(x, y) {
    for (const p of this.players.values()) if (p.x === x && p.y === y) return p;
    return null;
  }
  monsterAt(x, y) {
    for (const m of this.mons.values()) if (!m.dead && m.x === x && m.y === y) return m;
    return null;
  }
  aliveMonsters() {
    const out = [];
    for (const m of this.mons.values()) if (!m.dead) out.push(m);
    return out;
  }
  /* p53：判断某格附近 2 格内有没有活着的魔物，用于挑安全落点 */
  calmCell(x, y) {
    for (const m of this.mons.values()) {
      if (m.dead) continue;
      if (Math.max(Math.abs(m.x - x), Math.abs(m.y - y)) <= 2) return false;
    }
    return true;
  }
  /* p53：优先挑「可走、无人、无怪、且 2 格内无活怪」的落点，找不到再退回普通空格 */
  safeCellNear() {
    /* p68：竞技场按入场门出生，不再落到左上角；p70：家园按园主出生点落地 */
    const base = ((this.cave || this.layout.arena || this.home) && this.layout.spawn)
      ? this.layout.spawn
      : (this.layout.stairDown || this.layout.stairUp || { x: 1, y: 1 });
    const free = (x, y) => this.walkableCell(x, y) && !this.playerAt(x, y) && !this.monsterAt(x, y);
    let calm = null, any = null;
    for (let r = 0; r <= 12 && !calm; r++) {
      for (let dy = -r; dy <= r && !calm; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const x = base.x + dx, y = base.y + dy;
          if (!free(x, y)) continue;
          if (!any) any = { x: x, y: y };
          if (this.calmCell(x, y)) { calm = { x: x, y: y }; break; }
        }
      }
    }
    if (calm) return calm;
    if (any) return any;
    let bd = 1e9, cell = null;
    for (let y = 1; y < this.layout.rows - 1; y++) {
      for (let x = 1; x < this.layout.cols - 1; x++) {
        if (!free(x, y)) continue;
        const d = Math.abs(x - base.x) + Math.abs(y - base.y);
        if (d < bd) { bd = d; cell = { x, y }; }
      }
    }
    return cell || { x: base.x, y: base.y };
  }
  placePlayer(p) {
    /* p76：家园必须落在园主布置的起点，而不是随机安全格 */
    if (this.home && this.layout && this.layout.spawn) {
      p.x = this.layout.spawn.x; p.y = this.layout.spawn.y; p.dir = 'down';
      p.down = false; p.downUntil = 0;
      if (!(p.hp > 0)) p.hp = p.hpMax;
      return;
    }
    const cell = this.safeCellNear();
    p.x = cell.x; p.y = cell.y; p.dir = 'down';
    p.down = false; p.downUntil = 0;
    if (!(p.hp > 0)) p.hp = p.hpMax;
  }
  /* p53：F5 回层 / 复活时把玩家从怪堆里挪到附近安全格，避免刚满血又被围杀 */
  relocateSafe(p) {
    if (!p || p.bot || !this.layout) return false;
    p.safeUntil = Date.now() + 4000;
    if (this.calmCell(p.x, p.y) && this.walkableCell(p.x, p.y)) return false;
    const cell = this.safeCellNear();
    if (!cell) return false;
    p.x = cell.x; p.y = cell.y; p.dir = 'down';
    this.updatedAt = Date.now();
    this.sendLayout(p);
    return true;
  }
  broadcastLayout() {
    for (const p of this.players.values()) this.sendLayout(p);
  }
  sendLayout(p) {
    if (!this.layout) return;
    const taken = [];
    for (const it of this.items.values()) if (it.taken) taken.push(it.def.id);
    const dead = [];
    for (const m of this.mons.values()) if (m.dead) dead.push(m.id);
    /* p76：家园隐身墙对访客下发成普通地面；草丛物件带 hidden，靠近 1 格由 homeReveal 显形 */
    const layout = this.home ? this.clientLayout() : this.layout;
    p.send({
      t: 'layout', layout: layout, you: { x: p.x, y: p.y }, floor: this.floor,
      mode: this.mode, scene: this.home ? 'home' : 'floor',
      home: this.home ? {
        visitId: this.home.visitId, ownerPid: this.home.ownerPid, ownerName: this.home.ownerName,
        name: this.home.name, preview: !!this.home.preview, progress: this.home.progress || null,
        themeId: (this.layout && this.layout.homeTheme) || 'bamboo',
        pos: { x: p.x, y: p.y }
      } : null,
      drops: this.publicDrops(), taken: taken, dead: dead
    });
    if (this.home) this.homeReveal(p);
  }
  /* 家园访客版布局：隐形墙 s → 地面 .；草丛物件保留 hidden 标记 */
  clientLayout() {
    const src = this.layout || {};
    const tiles = (src.tiles || []).map(function (row) { return String(row).replace(/s/g, '.'); });
    return Object.assign({}, src, { tiles: tiles });
  }
  publicDrop(d) {
    return { id: d.id, x: d.x, y: d.y, items: d.items, team: d.team, protectUntil: d.protectUntil, by: d.by };
  }
  publicDrops() {
    const out = [];
    for (const d of this.drops.values()) out.push(this.publicDrop(d));
    return out;
  }

  /* ---------- 移动 ---------- */
  step(pid, x, y) {
    const p = this.players.get(pid);
    if (!p) return;
    if (p.down) return this.correct(p);
    // Phase C：战斗中暂停该队伍移动，由回合制战斗接管
    if (p.battleId) {
      p.send({ t: 'notice', msg: '战斗中无法移动，请先结束战斗' });
      return this.correct(p);
    }
    // p67：竞技场 PK 期间只标记 pkBusy，不把玩家移出地图，但不能走动
    if (p.pkBusy) {
      p.send({ t: 'notice', msg: 'PK 进行中，无法移动' });
      return this.correct(p);
    }
    // p38：队员不能自己走，移动指令只认队长
    const team = p.teamId ? this.hall.teams.get(p.teamId) : null;
    if (team && team.leader !== p.pid) {
      p.send({ t: 'notice', msg: '队员跟随队长移动，不能单独行动' });
      return this.correct(p);
    }
    x = Math.round(x); y = Math.round(y);
    if (!(Math.abs(x - p.x) + Math.abs(y - p.y) === 1)) return this.correct(p);
    if (!this.walkableCell(x, y)) {
      /* p76：家园撞墙反馈；隐形墙对访客显示为地面，只给 secret 标记播涟漪 */
      if (this.home) {
        const ch = this.charAt(x, y);
        p.send({ t: 'homeBump', x: x, y: y, secret: ch === 's', wall: ch === '#' });
        this.homeReveal(p);
      }
      return this.correct(p);
    }
    // p38：玩家之间不再互相挡路，只有墙和魔物挡路
    if (this.monsterAt(x, y)) return this.correct(p);
    const oldX = p.x, oldY = p.y;
    p.dir = x > p.x ? 'right' : x < p.x ? 'left' : (y > p.y ? 'down' : 'up');
    p.x = x; p.y = y;
    this.updatedAt = Date.now();
    // p38：队长移动后，同层队员按队列跟到前一位的位置
    if (team) this.followTeam(team, p, oldX, oldY);
    /* p76：家园陷阱 —— 每名访客每个陷阱只触发一次，按类型结算 */
    if (this.home) this.homeOnStep(p, x, y);
    /* p76：草丛物件靠近 1 格显形，离开后重新隐藏 */
    if (this.home) this.homeReveal(p);
    // 走到静态物品 / 掉落袋上：尝试结算（保护期内只有队伍可拾）
    const it = this.itemAt(x, y);
    if (it) this.take(pid, it.def.id, { silent: true });
    const d = this.dropAt(x, y);
    if (d) this.take(pid, d.id, { silent: true });
    this.checkStairsOpen();
  }
  /* p38：队长带队移动，队员按队伍顺序排成一条队列
     p64：真人/AI 队员都随队长每一步自动跟随；真人下发 correct，客户端立刻归位，
     队长旧格被占时退到队长身后空位，避免队员原地卡住 */
  followTeam(team, leader, oldX, oldY) {
    if (!team || !team.members) return;
    const order = Array.from(team.members).filter(pid => pid !== leader.pid);
    let prevX = oldX, prevY = oldY;
    /* p64：记录已占位，避免多人兜底到同一格叠在一起 */
    const used = new Set();
    const free = (x, y) => this.walkableCell(x, y) && !this.monsterAt(x, y) &&
      !(x === leader.x && y === leader.y) && !used.has(x + ',' + y);
    for (const pid of order) {
      const q = this.players.get(pid);
      if (!q || q.down || q.battleId || q.floor !== this) continue;
      let nx = prevX, ny = prevY;
      if (!free(nx, ny)) {
        const slot = this.followSlot(q, leader);
        if (slot && free(slot.x, slot.y)) { nx = slot.x; ny = slot.y; }
        else {
          const alt = this.findFreeNear(leader.x, leader.y, 2);
          if (!alt) { prevX = q.x; prevY = q.y; continue; }
          nx = alt.x; ny = alt.y;
        }
      }
      const qx = q.x, qy = q.y;
      q.dir = nx > q.x ? 'right' : nx < q.x ? 'left' : (ny > q.y ? 'down' : 'up');
      q.x = nx; q.y = ny;
      used.add(nx + ',' + ny);
      prevX = qx; prevY = qy;
      /* 真人队员立即收到位置纠正，自己的画面跟随队长；AI 由快照同步即可 */
      if (!q.bot) q.send({ t: 'correct', x: nx, y: ny });
      const it = this.itemAt(nx, ny);
      if (it) this.take(q.pid, it.def.id, { silent: true });
      const d = this.dropAt(nx, ny);
      if (d) this.take(q.pid, d.id, { silent: true });
    }
    this.updatedAt = Date.now();
  }
  /* 队长周围 2 格内的空位，给队形兜底用 */
  findFreeNear(x, y, radius) {
    for (let r = 1; r <= (radius || 2); r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dy = -r; dy <= r; dy++) {
          if (Math.abs(dx) + Math.abs(dy) !== r) continue;
          const nx = x + dx, ny = y + dy;
          if (!this.walkableCell(nx, ny) || this.monsterAt(nx, ny)) continue;
          return { x: nx, y: ny };
        }
      }
    }
    return null;
  }
  /* p48：组队 AI 按与队长的距离追赶。p56：落后 ≥2 格 700ms、贴身 850ms；
     p57：统一再提速一倍为 350ms / 420ms，
     优先回到队长身后的空位，位置被占则换相邻格，保证队形收拢且不叠在队长身上。 */
  botFollowLead(bot, lead, now) {
    if (!bot || !lead || bot.floor !== this || lead.floor !== this || bot.down) return;
    const dist = Math.abs(lead.x - bot.x) + Math.abs(lead.y - bot.y);
    if (dist <= 1) { bot.botStepAt = 0; return; }
    if (now < (bot.botStepAt || 0)) return;
    const wait = dist >= 2 ? 350 : 420;
    // 四周都被占/被墙挡住时直接朝队长靠拢（dist≥2，一步不会踩到队长格），优先保证不掉队
    const slot = this.followSlot(bot, lead) || { x: lead.x, y: lead.y };
    if (slot.x === bot.x && slot.y === bot.y) { bot.botStepAt = now + wait; return; }
    const step = this.stepToward(bot.x, bot.y, slot.x, slot.y);
    if (step) {
      const [x, y] = step;
      bot.dir = x > bot.x ? 'right' : x < bot.x ? 'left' : (y > bot.y ? 'down' : 'up');
      bot.x = x; bot.y = y;
      const it = this.itemAt(x, y); if (it) this.take(bot.pid, it.def.id, { silent: true });
      const d = this.dropAt(x, y); if (d) this.take(bot.pid, d.id, { silent: true });
      this.updatedAt = Date.now();
    }
    bot.botStepAt = now + wait;
  }
  followSlot(bot, lead) {
    const dirs = [[0, 1], [0, -1], [-1, 0], [1, 0]];
    // 首选队长朝向的反方向（跟在身后），其次其余相邻格
    const back = lead.dir === 'up' ? [0, 1] : lead.dir === 'down' ? [0, -1]
      : lead.dir === 'left' ? [1, 0] : [-1, 0];
    const order = [back].concat(dirs.filter(d => d[0] !== back[0] || d[1] !== back[1]));
    for (const [dx, dy] of order) {
      const x = lead.x + dx, y = lead.y + dy;
      if (!this.walkableCell(x, y) || this.monsterAt(x, y)) continue;
      let taken = false;
      for (const q of this.players.values()) {
        if (q === bot || q === lead) continue;
        if (q.teamId && q.teamId === bot.teamId && q.x === x && q.y === y) { taken = true; break; }
      }
      if (taken) continue;
      return { x, y };
    }
    return null;
  }
  /* p38：忽略玩家占格的 BFS，只被墙和魔物挡住 */
  stepToward(sx, sy, tx, ty) {
    const cols = this.layout.cols, rows = this.layout.rows;
    const key = (x, y) => x + ',' + y;
    const q = [[sx, sy]];
    const prev = new Map([[key(sx, sy), null]]);
    let goal = null, guard = 0;
    while (q.length && guard++ < 4000) {
      const [x, y] = q.shift();
      if (x === tx && y === ty) { goal = [x, y]; break; }
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        if (!this.walkableCell(nx, ny) || this.monsterAt(nx, ny)) continue;
        const k = key(nx, ny);
        if (prev.has(k)) continue;
        prev.set(k, [x, y]);
        q.push([nx, ny]);
      }
    }
    if (!goal) return null;
    let step = goal;
    while (true) {
      const pr = prev.get(key(step[0], step[1]));
      if (!pr || (pr[0] === sx && pr[1] === sy)) break;
      step = pr;
    }
    return step;
  }
  correct(p) { p.send({ t: 'correct', x: p.x, y: p.y }); }
  itemAt(x, y) {
    for (const it of this.items.values()) {
      if (!it.taken && it.def.x === x && it.def.y === y) return it;
    }
    return null;
  }
  dropAt(x, y) {
    for (const d of this.drops.values()) if (d.x === x && d.y === y) return d;
    return null;
  }

  /* ---------- 拾取 ---------- */
  take(pid, id, opts) {
    opts = opts || {};
    const p = this.players.get(pid);
    if (!p || p.down || p.battleId) return;
    const drop = this.drops.get(id);
    if (drop) return this.takeDrop(p, drop, opts);
    const it = this.items.get(id);
    if (!it || it.taken) return;
    if (Math.abs(it.def.x - p.x) + Math.abs(it.def.y - p.y) > 1) return;
    /* p70：家园通关宝箱 —— 领取由服务端校验清怪/托管/每日上限，失败不发钱 */
    if (this.home && it.def.kind === 'homeReward') {
      const rid = it.def.rewardId || it.def.id;
      const r = this.hall.home.claim(p.pid, this.home.visitId, rid);
      const base = { t: 'homeClaimAck', rewardId: rid, visitId: this.home.visitId };
      if (!r.ok) p.send(Object.assign(base, { ok: false, code: r.code, msg: r.msg }));
      else p.send(Object.assign(base, {
        ok: true, reward: r.reward, wallet: r.wallet, remaining: r.remaining, progress: r.progress
      }));
      return;
    }
    it.taken = true;
    let items = [];
    if (it.def.kind === 'chest') {
      /* p64：联机洞窟/楼层宝箱不再直接结算内容，改为产出宝箱道具进背包，
         与单机一致走宝箱开启动画（服务端仍持有凭据，开箱时再结算） */
      items.push({ kind: 'chest', level: Math.max(1, Math.min(99, it.def.level || 1)), count: Math.max(1, it.def.count || 1) });
      store.addLedger({ ts: Date.now(), floor: this.floor, source: 'chest-pickup', itemId: id, owner: p.pid, items, mode: 'hall' });
    } else {
      const d = it.def;
      if (d.kind === 'gold' || d.kind === 'diamond') items.push({ kind: d.kind, count: d.count || 1 });
      else if (d.kind === 'potion') items.push({ kind: 'potion', id: d.itemId || 0, count: d.count || 1 });
      else if (d.kind === 'key') items.push({ kind: 'key', id: d.itemId || 1, count: d.count || 1 });
      else if (d.kind === 'equip') items.push({ kind: 'equip', tplId: d.tplId });
      else if (d.kind === 'tablet') items.push({ kind: 'tablet', idx: d.tabletIdx || 0 });
      else if (d.kind === 'scroll') items.push({ kind: 'scroll', id: d.scrollId || 1, count: d.count || 1 });
    }
    this.award(p, items, it.def.kind, { itemId: id });
    this.broadcast({ t: 'picked', id: id, by: p.pid });
  }
  takeDrop(p, drop, opts) {
    if (Math.abs(drop.x - p.x) + Math.abs(drop.y - p.y) > 1) return;
    const key = this.hall.teamKey(p);
    /* p63：掉落归属按「击杀队伍」放行——击杀者本人、当前同队、或与击杀者同队都可以捡，
       避免 BOSS 战利品把击杀者自己也保护在外 */
    const myTeam = p.teamId ? this.hall.teams.get(p.teamId) : null;
    const isOwner = drop.team === key || drop.by === p.pid ||
      !!(myTeam && drop.by && myTeam.members && myTeam.members.has(drop.by));
    if (drop.protectUntil > Date.now() && !isOwner) {
      const now = Date.now();
      if (!opts.silent || now - (p.lastProtectNotice || 0) > 2500) {
        p.lastProtectNotice = now;
        p.send({ t: 'notice', msg: '战利品受另一支队伍保护（剩余 ' + fmtTime(drop.protectUntil - now) + ' 秒）' });
      }
      return;
    }
    this.drops.delete(drop.id);
    this.award(p, drop.items, 'drop', { dropId: drop.id });
    this.broadcast({ t: 'picked', id: drop.id, by: p.pid });
    store.addLedger({
      ts: Date.now(), floor: this.floor, source: 'drop', dropId: drop.id,
      killer: drop.by, picker: p.pid, items: drop.items, mode: 'hall'
    });
  }
  /* 发放物品：金币/钻石直接进服务端钱包；宝箱登记领取凭据；其余照旧下发
     p49 G2：客户端只展示钱包快照，不再本地加钱，避免改存档刷金币 */
  award(p, items, source, meta) {
    const out = [];
    let overflowGold = 0, overflowEquip = 0;
    for (const it of items || []) {
      if (it.kind === 'equip') {
        if (store.takeEquipQuota(p.pid, this.floor, 1) <= 0) {
          overflowEquip++;
          overflowGold += 180 + this.floor * 35;
          continue;
        }
      }
      out.push(it);
    }
    if (overflowGold > 0) {
      let gold = out.find(x => x.kind === 'gold');
      if (gold) gold.count += overflowGold;
      else out.push({ kind: 'gold', count: overflowGold });
      p.send({ t: 'notice', msg: '本层今日装备已达上限（5 件），' + overflowEquip + ' 件装备已折算金币' });
    }
    // 货币与宝箱凭据由服务端记账，物品清单只保留装备/药水/钥匙/卷轴/石板
    let gold = 0, diamond = 0;
    const rest = [];
    for (const it of out) {
      if (it.kind === 'gold') { gold += Math.max(0, Math.round(Number(it.count) || 0)); continue; }
      if (it.kind === 'diamond') { diamond += Math.max(0, Math.round(Number(it.count) || 0)); continue; }
      if (it.kind === 'chest') this.hall.wallet.addChestEnt(p.pid, it.level || 1, it.count || 1);
      if (it.kind === 'potion' || it.kind === 'scroll' || it.kind === 'forge') {
        try { stacks.grant(p.pid, it.kind, it.id, it.count || 1); } catch (e) {}
      }
      rest.push(it);
    }
    if (gold || diamond) {
      this.hall.wallet.credit(p.pid, { gold: gold, diamond: diamond },
        source === 'chest' ? 'chest' : (this.cave ? 'cave' : 'kill'),
        meta && (meta.dropId || meta.itemId) ? String(meta.dropId || meta.itemId) : ('floor' + this.floor));
    }
    if (rest.length) p.send({ t: 'loot', from: source, items: rest });
    return rest;
  }

  /* ---------- 战斗 ---------- */
  sameTeam(a, b) {
    if (a.pid === b.pid) return true;
    return !!a.teamId && a.teamId === b.teamId;
  }
  teamAliveOnFloor(key) {
    for (const p of this.players.values()) {
      if (p.down || p.hp <= 0) continue;
      if (this.hall.teamKey(p) === key) return true;
    }
    return false;
  }
  /* 攻击距离（p26 点击模式）：只能打贴身 1 格，怪物同时也在反击范围内。
     不再允许隔格/协战白打，想输出必须站到怪物身边。 */
  attackRangeOk(p, m) {
    return Math.abs(m.x - p.x) <= 1 && Math.abs(m.y - p.y) <= 1;
  }
  assistLineBlocked(p, m, dist) {
    dist = dist || Math.max(Math.abs(m.x - p.x), Math.abs(m.y - p.y));
    const x1 = Math.min(p.x, m.x), x2 = Math.max(p.x, m.x);
    const y1 = Math.min(p.y, m.y), y2 = Math.max(p.y, m.y);
    for (const q of this.players.values()) {
      if (q.pid === p.pid) continue;
      if (q.x < x1 || q.x > x2 || q.y < y1 || q.y > y2) continue;
      if (Math.max(Math.abs(q.x - m.x), Math.abs(q.y - m.y)) < dist) return true;
    }
    return false;
  }
  adjacent(p, m) { return Math.abs(m.x - p.x) <= 1 && Math.abs(m.y - p.y) <= 1; }
  attack(pid, monsterId) {
    // p41：回合制实例禁止实时攻击，统一走 BattleManager 的回合战斗
    if (this.mode === 'turn' || this.home) return;
    const p = this.players.get(pid);
    if (!p || p.down) return;
    // 回合制战斗中的队伍不再走实时攻击
    if (p.battleId) return;
    const m = this.mons.get(monsterId);
    if (!m || m.dead || m.inBattle) return;
    const inRange = this.attackRangeOk(p, m);
    if (!inRange) return this.correct(p);
    const now = Date.now();
    const key = this.hall.teamKey(p);
    // 怪物被队伍锁定：锁期内其它队伍不能抢；锁主队伍全员倒下/离层则立即解锁
    if (m.lock && m.lock.team !== key && m.lock.until > now) {
      if (this.teamAliveOnFloor(m.lock.team)) {
        p.send({ t: 'notice', msg: '这只魔物已被另一支队伍锁定，无法抢怪' });
        return;
      }
      m.lock = null;
    }
    if (!m.lock || m.lock.team !== key) m.lock = { team: key, until: now + LOCK_MS };
    else m.lock.until = now + LOCK_MS;
    const st = p.stats || computeStats({ hero: p.hero }, p.hero, p.level).stats;
    const interval = clamp(1000 / Math.max(0.6, st.spd / 6), 260, 1500);
    if (now - p.lastAttack < interval * 0.92) return;
    p.lastAttack = now;
    const passive = PASSIVES[p.hero] || PASSIVES.sheng;
    let atkMul = 1;
    if (passive.lowHpAtk && p.hp / p.hpMax < 0.4) atkMul *= passive.lowHpAtk;
    // p36：AI 没有真人的装备乘区，攻击按 3 倍结算，保证观察窗内能看到击杀与升级
    if (p.bot) atkMul *= 3;
    let dmg = rndInt(st.atkMin * atkMul, st.atkMax * atkMul) - rndInt(m.mon.stats.defMin, m.mon.stats.defMax);
    dmg = Math.max(0, dmg);
    // p36：AI 没有真人装备乘区，补一个按怪物血量的伤害下限，保证观察窗内能看到击杀
    if (p.bot) dmg = Math.max(dmg, Math.round(m.maxHp * 0.25));
    let crit = false;
    if (Math.random() * 100 < st.crit) { crit = true; dmg *= passive.critMul || 2; }
    let luck = 'none';
    const diff = Math.round(st.luk - (m.mon.stats.luk || 0));
    if (diff > 0 && Math.random() * 100 < diff) { luck = 'up'; dmg *= 2; }
    else if (diff < 0 && Math.random() * 100 < -diff) { luck = 'heal'; dmg = 0; }
    dmg = Math.round(dmg);
    // p39：AI 单次伤害封顶 12% 怪物生命，至少 9 次交锋才击杀，低层不会瞬间清层
    if (p.bot && dmg > 0) dmg = Math.min(dmg, Math.max(1, Math.round(m.maxHp * 0.12)));
    m.hp = Math.max(0, m.hp - dmg);
    m.damage[pid] = (m.damage[pid] || 0) + dmg;
    m.lastHitBy = pid;
    m.lastHitAt = now;
    this.broadcast({ t: 'hit', kind: 'monster', target: m.id, by: pid, dmg, crit, luck, hp: m.hp, maxHp: m.maxHp, x: m.x, y: m.y });
    // p37：AI 攻击后按怪物攻击与 AI 防御结算反击伤害
    // p39：一次交锋即算一次承伤，怪物被一击秒杀也要结算，否则低层 AI 永远不掉血
    if (p.bot) this.botCounter(p, m);
    if (m.hp <= 0) this.killMonster(m, pid);
  }
  killMonster(m, killerPid) {
    // p43：同一次击杀只广播一次（重复调用直接忽略），避免重刷/击杀提示叠两遍
    if (!m || m.dead) return;
    m.dead = true;
    m.deadAt = Date.now();
    const respawned = m.first === false;
    const respawnDelay = this.respawnDelay(m);
    // p37：联机最终 BOSS 重刷标记为不适用（respawnAt=0）
    m.respawnAt = respawnDelay == null ? 0 : m.deadAt + respawnDelay;
    m.lock = null;
    const entries = Object.entries(m.damage).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]);
    const killer = this.players.get(killerPid) || this.players.get(entries.length ? entries[0][0] : '');
    const isBot = !!(killer && killer.bot);
    const key = killer ? this.hall.teamKey(killer) : ('solo:' + killerPid);
    // 防刷：每玩家每层每周期首次击杀才有完整掉落，后续只掉金币
    // p32：重生怪 first=false，只给 60% 金币，不掉装备/钻石/石板
    // p33：AI 击杀不进真人经济——金币进 AI 虚拟钱包、不掉装备，且不消耗真人首杀
    if (isBot) {
      m.botKill = true;
      const gold = Math.round(G.rollMonsterDrop(m.mon, this.floor).gold || 0);
      killer.wallet = (killer.wallet || 0) + gold;
      killer.kills = (killer.kills || 0) + 1;
      this.botGainExp(killer, Math.round((m.mon.level || 1) * 6 + (m.mon.tier || 0) * 40 + this.floor * 2));
      aiProfiles.save(killer.profId || killer.pid, { wallet: killer.wallet, level: killer.level, floor: this.floor });
      this.broadcast({
        t: 'kill', id: m.id, x: m.x, y: m.y, by: killer.pid, owner: killer.pid,
        team: key, name: m.mon.name, gold: 0, damage: m.damage,
        drops: [], first: true, respawned: respawned,
        deadAt: m.deadAt, respawnAt: m.respawnAt, dropId: null
      });
      this.checkStairsOpen();
      return;
    }
    // p47：真人击杀获得经验，服务端结算升级并回包
    if (killer) this.hall.grantExp(killer, Math.round((m.mon.level || 1) * 6 + (m.mon.tier || 0) * 40 + this.floor * 2));
    /* p71：每日任务 · 击杀埋点（真人 / 洞窟均计入） */
    if (killer && this.hall.daily) this.hall.daily.onKill(killer.pid);
    // p46：洞窟每次进入都是独立实例，怪物一次性掉落，不占用主塔首杀额度
    const first = this.cave ? true : (!respawned && store.markFirstKill(killerPid, this.floor, this.cycle));
    const roller = G.rollMonsterDrop(m.mon, this.floor);
    const items = [];
    const gold = Math.round((roller.gold || 0) * (respawned ? 0.6 : 1));
    if (gold > 0) items.push({ kind: 'gold', count: gold });
    if (first) {
      if (roller.diamond) items.push({ kind: 'diamond', count: roller.diamond });
      roller.equips.forEach(t => { if (t) items.push({ kind: 'equip', tplId: t }); });
      roller.potions.forEach(x => items.push({ kind: 'potion', id: x.id, count: x.count }));
      (roller.chests || []).forEach(lv => items.push({ kind: 'chest', level: lv }));
    }
    // 芜「拾念」：击杀回血
    if (killer && killer.hp > 0) {
      const passive = PASSIVES[killer.hero];
      if (passive && passive.killHeal) {
        const heal = Math.round(killer.hpMax * passive.killHeal);
        killer.hp = Math.min(killer.hpMax, killer.hp + heal);
        killer.send({ t: 'heal', hp: Math.round(killer.hp), amount: heal });
      }
    }
    const drop = this.spawnDrop(m, killerPid, key, items);
    this.broadcast({
      t: 'kill', id: m.id, x: m.x, y: m.y, by: killerPid, owner: killerPid,
      team: key, name: m.mon.name, gold: gold, damage: m.damage,
      drops: items, first: first, respawned: respawned,
      deadAt: m.deadAt, respawnAt: m.respawnAt, dropId: drop ? drop.id : null
    });
    store.addLedger({
      ts: Date.now(), floor: this.floor, source: 'monster', monster: m.mon.name,
      monsterId: m.id, killer: killerPid, team: key, first: first, items: items, mode: 'hall'
    });
    this.checkStairsOpen();
  }
  spawnDrop(m, by, team, items) {
    if (!items || !items.length) return null;
    let x = m.x, y = m.y;
    if (this.playerAt(x, y) || this.dropAt(x, y)) {
      const dirs = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
      for (const d of dirs) {
        const nx = m.x + d[0], ny = m.y + d[1];
        if (this.walkableCell(nx, ny) && !this.playerAt(nx, ny) && !this.monsterAt(nx, ny) && !this.dropAt(nx, ny)) { x = nx; y = ny; break; }
      }
    }
    const now = Date.now();
    const d = {
      id: 'd' + (++this.dropSeq), x, y, items,
      team: team, by: by, protectUntil: now + PROTECT_MS,
      createdAt: now, expiresAt: now + PROTECT_MS + DROP_KEEP_MS
    };
    this.drops.set(d.id, d);
    this.broadcast({ t: 'drop', drop: this.publicDrop(d) });
    return d;
  }
  hurtPlayer(p, mon, dmg, crit) {
    const passive = PASSIVES[p.hero] || {};
    let mul = 1;
    if (passive.reduce) mul *= (1 - passive.reduce);
    if (passive.firstHitReduce && !p.guardUsed) { mul *= (1 - passive.firstHitReduce); p.guardUsed = true; }
    dmg = Math.max(1, Math.round(dmg * mul));
    p.hp = Math.max(0, p.hp - dmg);
    if (p.hp <= 0) {
      p.down = true;
      // p47：真人倒地后保持 down，等待队友救援；p63：8 秒兜底，在队长身边以 50% 生命复苏
      p.downUntil = p.bot ? Date.now() + 10000 : Date.now() + 8000;
      p.downAt = Date.now();
      p.hp = 0;
      p.lastAttack = 0;
      if (p.bot) {
        // p36：AI 倒地只用于行为演示，不计入真人重刷系数
        console.log('[ai] down name=' + p.name + ' lv=' + p.level + ' floor=' + this.floor + ' by=' + mon.mon.name);
        this.botBubble(p, '被击倒了…');
      } else {
        this.deaths++;
        const now = Date.now();
        this.downTimes.push(now);
        this.downTimes = this.downTimes.filter(t => now - t <= 120000);
      }
      this.broadcast({ t: 'down', pid: p.pid, by: mon.id, name: mon.mon.name });
      // p34：被击败时让 AI 说一句（仅台词，不影响数值）
      if (p.bot) this.llmSay(p, 'defeat', '被 ' + mon.mon.name + ' 击倒', 'world');
    } else {
      this.broadcast({ t: 'hitP', pid: p.pid, dmg, hp: Math.round(p.hp), hpMax: Math.round(p.hpMax), by: mon.id, x: mon.x, y: mon.y, crit: !!crit });
    }
  }
  /* p36：重刷时间固定为 小怪 90s / 精英 180s / 区域 BOSS 600s / 最终 BOSS 1800s。
     只保留「最近 120 秒内真人倒地数」的 1~1.5 倍系数，不再按楼层或累计倒地放大。 */
  respawnDelay(m) {
    // p46：洞窟怪物不重生，离开洞窟后整层重置
    if (this.cave) return null;
    // p37：100 层最终 BOSS 只开单机，联机不存在该层，重刷时间标记为不适用
    if (this.floor >= 100) {
      console.log('[respawn] floor=100 tier=3 n/a (final boss solo only)');
      return null;
    }
    const tier = Math.max(0, Math.min(3, Number(m.tier) || 0));
    const base = RESPAWN_BASE[tier] || RESPAWN_BASE[0];
    const now = Date.now();
    this.downTimes = (this.downTimes || []).filter(t => now - t <= 120000);
    const recent = this.downTimes.length;
    const mul = Math.min(1.5, 1 + 0.02 * recent);
    const ms = respawnCalc(recent, 0, tier);
    console.log('[respawn] floor=' + this.floor + ' tier=' + tier + ' base=' + (base / 1000) + 's mul=' + mul.toFixed(2) + ' delay=' + Math.round(ms / 1000) + 's');
    return ms;
  }
  /* p37：重刷策略标记，联机最终 BOSS 不适用 */
  respawnPolicy() { return respawnPolicy(); }
  respawnTick(now) {
    for (const m of this.mons.values()) {
      if (!m.dead || !m.respawnAt || now < m.respawnAt) continue;
      m.dead = false;
      m.deadAt = 0;
      m.respawnAt = 0;
      // p33：AI 击杀不消耗真人首杀，重生后仍可拿完整掉落
      if (!m.botKill) m.first = false;
      m.botKill = false;
      m.damage = {};
      m.hp = m.maxHp;
      m.mon.hp = m.hp;
      m.mon.maxHp = m.maxHp;
      m.lock = null;
      if (typeof Claim.onRespawn === 'function') Claim.onRespawn(m);
      this.broadcast({
        t: 'respawn', id: m.id, x: m.x, y: m.y, hp: m.hp, maxHp: m.maxHp,
        first: false, name: m.mon.name
      });
    }
  }
  monsterTick(now) {
    // p42：回合制模式怪物不能主动攻击地图上的玩家，只有点怪进入战斗后才开打
    if (this.mode === 'turn' || this.home) return;
    for (const m of this.mons.values()) {
      if (m.dead) continue;
      // 正在回合制战斗中的魔物由战斗模块结算，不再对地图玩家出手
      if (m.inBattle) continue;
      if (m.lock && m.lock.until <= now && !this.teamAliveOnFloor(m.lock.team)) m.lock = null;
      const adj = [];
      for (const p of this.players.values()) {
        // p37：AI 的承伤改由「攻击后反击」结算，怪物不再额外追打 AI
        if (p.bot) continue;
        if (p.down || p.hp <= 0 || p.battleId) continue;
        /* p54：离线/刷新重连期间不再吃怪物伤害，保证重连后血量与断开前一致 */
        if (!p.ws || p.ws.closed) continue;
        /* p53：进层/复活后 3 秒出生保护，避免刚落地就被相邻怪物秒掉 */
        if (p.safeUntil && p.safeUntil > now) continue;
        if (Math.abs(p.x - m.x) <= 1 && Math.abs(p.y - m.y) <= 1) adj.push(p);
      }
      if (!adj.length) continue;
      const interval = clamp(1000 / Math.max(0.6, (m.mon.stats.spd || 6) / 6), 420, 1800);
      if (now - m.lastAttackAt < interval) continue;
      m.lastAttackAt = now;
      const target = adj[rndInt(0, adj.length - 1)];
      const st = target.stats || computeStats({ hero: target.hero }, target.hero, target.level).stats;
      let dmg = rndInt(m.mon.stats.atkMin, m.mon.stats.atkMax) - rndInt(st.defMin, st.defMax);
      dmg = Math.max(0, dmg);
      let crit = false;
      if (Math.random() * 100 < (m.mon.stats.crit || 0)) { crit = true; dmg *= 2; }
      this.hurtPlayer(target, m, Math.max(1, Math.round(dmg)), crit);
      this.broadcast({ t: 'strike', id: m.id, pid: target.pid }, target.pid);
    }
  }
  /* p76：家园陷阱结算（踩中触发一次，服务端权威结算）
     spike 地刺：8%~15% 最大生命；poison 毒雾：立即 5% + 后续 10 秒每步 1%；
     warp 传送：回到起点；alarm 警报：最近 2 只守卫攻击 +15%（本局） */
  homeOnStep(p, x, y) {
    if (!this.home || !this.homeTraps || p.down || p.battleId) return;
    const now = Date.now();
    /* 毒雾持续伤害：每次移动结算一次 */
    if (p.homePoisonUntil && now < p.homePoisonUntil) {
      const tick = Math.max(1, Math.round((p.hpMax || 1) * 0.01));
      p.hp = Math.max(1, Math.round((p.hp || p.hpMax) - tick));
      p.send({ t: 'homePoison', dmg: tick, hp: Math.round(p.hp), hpMax: Math.round(p.hpMax), remain: p.homePoisonUntil - now });
      this.hall.pushHp(p);
    }
    for (const t of this.homeTraps.values()) {
      if (t.used || t.x !== x || t.y !== y) continue;
      t.used = true;
      if (this.home && this.hall.home) this.hall.home.onStep(this.home.visitId, t.id);
      if (t.kind === 'warp') {
        const spawn = (this.layout && this.layout.spawn) || { x: 1, y: 7 };
        p.x = spawn.x; p.y = spawn.y;
        p.send({ t: 'homeTrap', id: t.id, kind: 'warp', x: spawn.x, y: spawn.y, hp: Math.round(p.hp), hpMax: Math.round(p.hpMax) });
        this.broadcast({ t: 'homeTrapFx', id: t.id, x: x, y: y, kind: 'warp', pid: p.pid }, p.pid);
        break;
      }
      if (t.kind === 'alarm') {
        const alive = this.aliveMonsters().slice(0, 2);
        const ids = [];
        for (const m of alive) {
          if (!m.base) m.base = {};
          if (!m.alerted) {
            m.alerted = true;
            const k = 1.15;
            m.mon.stats.atkMin = Math.max(1, Math.round((m.mon.stats.atkMin || 1) * k));
            m.mon.stats.atkMax = Math.max(2, Math.round((m.mon.stats.atkMax || 2) * k));
            ids.push(m.id);
          }
        }
        p.send({ t: 'homeTrap', id: t.id, kind: 'alarm', ids: ids, hp: Math.round(p.hp), hpMax: Math.round(p.hpMax) });
        this.broadcast({ t: 'homeTrapFx', id: t.id, x: x, y: y, kind: 'alarm', pid: p.pid }, p.pid);
        break;
      }
      if (t.kind === 'poison') {
        const dmg = Math.max(1, Math.round((p.hpMax || 1) * 0.05));
        p.hp = Math.max(1, Math.round((p.hp || p.hpMax) - dmg));
        p.homePoisonUntil = now + 10000;
        p.send({ t: 'homeTrap', id: t.id, kind: 'poison', dmg: dmg, hp: Math.round(p.hp), hpMax: Math.round(p.hpMax), poisonMs: 10000 });
        this.broadcast({ t: 'homeTrapFx', id: t.id, x: x, y: y, kind: 'poison', pid: p.pid }, p.pid);
        this.hall.pushHp(p);
        break;
      }
      /* 默认地刺 */
      const dmg = Math.max(1, Math.round((p.hpMax || 1) * (0.08 + Math.random() * 0.07)));
      p.hp = Math.max(1, Math.round((p.hp || p.hpMax) - dmg));
      p.send({ t: 'homeTrap', id: t.id, kind: 'spike', dmg: dmg, hp: Math.round(p.hp), hpMax: Math.round(p.hpMax) });
      this.broadcast({ t: 'homeTrapFx', id: t.id, x: x, y: y, kind: 'spike', pid: p.pid }, p.pid);
      this.hall.pushHp(p);
      break;
    }
  }
  /* p78：访客家园用药（服务端权威回血）
     客户端按药水实际回复量上报，服务端只做上限/频率校验后写回血量，
     避免客户端本地回血被下一帧快照覆盖。 */
  homeHeal(pid, amount) {
    if (!this.home) return;
    const p = this.players.get(pid);
    if (!p) return;
    if (p.down) return p.send({ t: 'homeHealAck', ok: false, code: 'DOWN', hp: Math.round(p.hp || 0), hpMax: Math.round(p.hpMax || 1) });
    const now = Date.now();
    if (p.homeHealAt && now - p.homeHealAt < 500) {
      return p.send({ t: 'homeHealAck', ok: false, code: 'RATE', hp: Math.round(p.hp || 0), hpMax: Math.round(p.hpMax || 1) });
    }
    const hpMax = Math.max(1, Math.round(p.hpMax || 1));
    const hp = Math.max(0, Math.round(p.hp || 0));
    if (hp >= hpMax) return p.send({ t: 'homeHealAck', ok: false, code: 'FULL', hp: hp, hpMax: hpMax });
    const want = Math.max(1, Math.min(hpMax, Math.round(Number(amount) || 0)));
    p.homeHealAt = now;
    p.hp = Math.min(hpMax, hp + want);
    const healed = Math.round(p.hp) - hp;
    p.send({ t: 'homeHealAck', ok: true, hp: Math.round(p.hp), hpMax: hpMax, healed: healed });
    this.hall.pushHp(p);
  }
  /* p76：草丛物件显形（切比雪夫 ≤1）。只在变化时下发，离开后重新隐藏 */
  homeReveal(p) {
    if (!p || p.bot) return;
    if (!p._homeShown) p._homeShown = new Set();
    const tiles = this.layout && this.layout.tiles;
    if (!tiles) return;
    const show = [], hide = [];
    for (const e of (this.layout.entities || [])) {
      if (!e.onGrass) continue;
      if (e.kind !== 'monster' && e.kind !== 'homeTrap' && e.kind !== 'homeReward') continue;
      const near = Math.max(Math.abs(e.x - p.x), Math.abs(e.y - p.y)) <= 1;
      if (near && !p._homeShown.has(e.id)) { p._homeShown.add(e.id); show.push(e.id); }
      else if (!near && p._homeShown.has(e.id)) { p._homeShown.delete(e.id); hide.push(e.id); }
    }
    if (show.length || hide.length) p.send({ t: 'homeReveal', show: show, hide: hide });
  }
  /* p70：家园怪物被击败后交由家园管理器推进访客进度 */
  homeOnKill(monsterId) {
    if (!this.home) return;
    try { this.hall.home.onKill(this.home.visitId, monsterId); } catch (e) { console.error('[home] onKill failed', e && e.message); }
  }
  checkStairsOpen() {
    // p46：洞窟没有楼梯，清怪只影响掉落，不触发上楼；p67：竞技场同理
    if (this.cave || this.mode === 'arena' || this.home) return;
    const open = this.aliveMonsters().length === 0;
    if (open && !this.stairsOpen) {
      this.stairsOpen = true;
      this.broadcast({ t: 'stairsOpen', floor: this.floor });
      /* p71：每日任务 · 清层埋点，本层所有真人玩家计一次通关 */
      if (this.hall.daily) {
        for (const q of this.players.values()) {
          if (q && !q.bot) this.hall.daily.onFloorClear(q.pid);
        }
      }
    }
  }

  /* ---------- 楼层切换 ---------- */
  stairs(pid, dir) {
    /* p76：家园出口 —— 清怪前封印，清怪后踩上终点即通关结算 */
    if (this.home) {
      const p = this.players.get(pid);
      if (!p) return;
      const alive = this.aliveMonsters().length;
      if (alive > 0) {
        const now = Date.now();
        if (!p._homeSealAt || now - p._homeSealAt > 2000) {
          p._homeSealAt = now;
          p.send({ t: 'notice', msg: '终点被封印 · 还需击败 ' + alive + ' 只守卫' });
          const ex = (this.layout && this.layout.exit) || { x: 7, y: 1 };
          p.send({ t: 'homeSeal', alive: alive, x: ex.x, y: ex.y });
        }
        return;
      }
      const r = this.hall.home.leave(pid, 'cleared');
      if (p) p.send(Object.assign({ t: 'homeLeft' }, r));
      return;
    }
    const p = this.players.get(pid);
    if (!p) return;
    const team = p.teamId ? this.hall.teams.get(p.teamId) : null;
    const down = dir === 'down';
    // p38：只有队长能带队走楼梯，队员不能单独走
    if (team && team.leader !== p.pid) {
      return p.send({ t: 'notice', msg: down ? '只有队长可以带队下楼' : '只有队长可以带队上楼' });
    }
    if (p.battleId) return p.send({ t: 'notice', msg: '战斗中无法移动，先结束战斗' });
    if (p.down) return p.send({ t: 'notice', msg: down ? '倒地中无法下楼' : '倒地中无法上楼' });
    // p44：下楼不要求清怪，随时可以返回上一层
    if (down) {
      if (this.floor <= 1) return p.send({ t: 'notice', msg: '已经是最底层，无法继续下楼' });
      const prev = this.floor - 1;
      this.hall.enterFloor(p.session, prev, { mode: this.mode }, { switchFloor: true, stairsDown: true });
      if (team) this.hall.moveTeamToFloor(team, prev, this.mode, p.pid);
      return;
    }
    if (!this.stairsOpen || this.aliveMonsters().length > 0) {
      return p.send({ t: 'notice', msg: '本层还有 ' + this.aliveMonsters().length + ' 只魔物未清，石阶尚未显现' });
    }
    if (this.floor >= 99) return p.send({ t: 'notice', msg: '塔顶决战仅支持单机，联机最高到第 99 层' });
    const next = this.floor + 1;
    this.hall.enterFloor(p.session, next, { mode: this.mode }, { switchFloor: true });
    // p38：队长上楼时，全队一起进入下一层；队员在不同层也会被拉回
    if (team) this.hall.moveTeamToFloor(team, next, this.mode, p.pid);
  }

  snapshot(viewerPid) {
    this.seq++;
    return {
      t: 'snap', seq: this.seq, ts: Date.now(), floor: this.floor, mode: this.mode,
      scene: this.home ? 'home' : 'floor',
      home: this.home ? {
        visitId: this.home.visitId,
        ownerPid: (viewerPid && viewerPid === this.home.ownerPid) ? this.home.ownerPid : authIds.publicIdOf(this.home.ownerPid),
        ownerName: this.home.ownerName,
        name: this.home.name, preview: !!this.home.preview, progress: this.home.progress || null,
        themeId: (this.layout && this.layout.homeTheme) || 'bamboo'
      } : null,
      players: [...this.players.values()].map(p => this.playerPublic(p, viewerPid)),
      mons: [...this.mons.values()].map(m => ({
        id: m.id, x: m.x, y: m.y, hp: m.hp, maxHp: m.maxHp, dead: m.dead,
        below: m.hp / m.maxHp <= 0.25, dmg: m.damage, inBattle: !!m.inBattle,
        lock: m.lock ? m.lock.team : null, lockUntil: m.lock ? m.lock.until : 0,
        deadAt: m.deadAt || 0, respawnAt: m.respawnAt || 0, first: m.first !== false,
        claim: Claim.publicClaim(m), revision: m.revision || 0
      })),
      drops: this.publicDrops(),
      stairs: { open: this.stairsOpen, votes: [], need: 1 },
      diff: this.diffMuls()
    };
  }
  /* p63：地图倒地兜底复苏 —— 约 8 秒后在队长身后站起来（50% 生命），不再被送回入口 */
  downTick(now) {
    for (const p of Array.from(this.players.values())) {
      if (!p.down || p.bot || p.battleId) continue;
      if (!p.downUntil) { p.downUntil = now + 8000; p.downAt = now; continue; }
      if (now < p.downUntil) continue;
      const team = p.teamId ? this.hall.teams.get(p.teamId) : null;
      const lead = team ? this.hall.players.get(team.leader) : null;
      let placed = false;
      if (lead && lead !== p && lead.floor === this && !lead.down) placed = this.hall.clusterBehind(lead, p);
      if (!placed && !this.calmCell(p.x, p.y)) {
        /* 没队伍或队长不在：原地附近找安全格，仍保留在当前战区内 */
        const cell = this.safeCellNear();
        if (cell) { p.x = cell.x; p.y = cell.y; }
      }
      p.down = false;
      p.downUntil = 0;
      p.downAt = 0;
      p.hp = Math.max(1, Math.round((p.hpMax || 1) * 0.5));
      p.safeUntil = now + 4000;
      this.updatedAt = now;
      this.broadcast({ t: 'revive', pid: p.pid, hp: Math.round(p.hp), hpMax: Math.round(p.hpMax), x: p.x, y: p.y, auto: true });
      this.sendLayout(p);
      this.hall.pushHp(p);
    }
  }
  tick(now) {
    /* p70：家园实例不回收离线玩家（断线重连要回到原进度），只推进倒地恢复与快照 */
    if (this.home) {
      this.downTick(now);
      if (this.players.size) this.broadcastSnapshot();
      return;
    }
    // 兜底清理：即使 onclose 未触发或计时器被吞，也能按离线时长释放名额并补位
    for (const p of Array.from(this.players.values())) {
      if (p.ws && p.ws.closed) { p.ws = null; p.offlineSince = p.offlineSince || now; }
      if (!p.ws && p.offlineSince && now - p.offlineSince >= OFFLINE_GRACE_MS) {
        this.removePlayer(p.pid, 'timeout', false);
        this.hall.players.delete(p.pid);
        this.hall.notify();
      }
    }
    if (!this.players.size) return;
    this.respawnTick(now);
    this.botTick(now);
    this.downTick(now);
    this.monsterTick(now);
    // 掉落袋：保护期结束再保留 120 秒，到期广播移除，避免无限堆积
    for (const d of Array.from(this.drops.values())) {
      if (now >= d.expiresAt) {
        this.drops.delete(d.id);
        this.broadcast({ t: 'dropGone', id: d.id });
      }
    }
    this.broadcastSnapshot();
  }
  /* p91：快照按接收者脱敏（自己的条目保留内部 pid，方便客户端识别自身） */
  broadcastSnapshot() {
    for (const p of this.players.values()) {
      if (p && p.send) p.send(this.snapshot(p.pid));
    }
  }
  destroy() {
    this.hall.battles.leaveAllOnFloor(this);
    this.players.clear();
    this.mons.clear();
    this.items.clear();
    this.drops.clear();
    if (this.homeTraps) this.homeTraps.clear();
  }
}

class Hall {
  constructor(opts) {
    opts = opts || {};
    this.cap = Math.max(1, parseInt(opts.cap || process.env.QM_FLOOR_CAP || '', 10) || DEFAULT_CAP);
    this.cycleMs = opts.cycleMs || CYCLE_MS;
    this.emptyMs = opts.emptyMs || EMPTY_MS;
    this.floors = new Map();
    // p46：队伍私有洞窟实例，不进入大厅层列表/排队
    this.caves = new Map();
    this.caveSeq = 0;
    this.players = new Map();
    this.teams = new Map();
    this.invites = new Map();     // 目标 pid -> Map(邀请者 pid -> ts)
    this.queues = new Map();      // 楼层 -> 会话数组
    this.teamSeq = 0;
    this.notify = opts.notify || function () {};
    this.lastCleanup = 0;
    // B2：资料卡 / 交易 / 聊天
    this.wallet = new Wallet();
    // p51 G3：邮件与离线消息
    this.mail = new Mail(this);
    // p52：洞窟钥匙服务端账本
    this.keys = new Keys();
    // p54 G4：七日签到
    this.signin = new Signin(this);
    this.social = new Social(this);
    // Phase C：回合制组队战斗
    this.battles = new BattleManager(this);
    // p35：回合制竞技场 1v1
    this.arena = new Arena(this);
    /* p83：观战（先于战斗模块创建，供 arena / teambattle 推送延迟帧） */
    this.spectate = new Spectate(this);
    this.stalls = new StallManager(this);
    /* p70：家园（个人实例 / 托管 / 每日上限） */
    this.FloorCtor = Floor;
    this.home = new HomeManager(this);
    /* p98：必须在 battles / arena 之后创建；只做引用对账，不启动独立定时器（由 tick 驱动） */
    this.integrity = new BattleIntegrity(this);
  }
  cycleNow() { return Math.floor(Date.now() / this.cycleMs); }
  cycleEndsAt() { return (this.cycleNow() + 1) * this.cycleMs; }

  makePlayer(session, msg) {
    msg = msg || {};
    const build = msg.build || session.build || {};
    // p49 G1：等级/经验只认服务端档案；computeStats 带上等级参与属性结算
    const prof = leveling.ensureProfile(session.pid);
    const level = prof.level;
    const calc = computeStats(build, msg.hero || session.hero, level);
    const p = {
      pid: session.pid,
      /* p69：昵称以服务端档案（单人昵称）为准，档案为空才回落到登录上报值 */
      name: cleanName(store.profile(session.pid).name || msg.name || session.name, '游侠' + String(session.pid).slice(-3)),
      hero: calc.hero,
      level: level,
      exp: prof.exp || 0,
      maxFloor: Math.max(1, Math.min(100, Math.round(Number(msg.maxFloor) || session.maxFloor || 1))),
      stats: calc.stats,
      // p26：战技加成（战力 + 装配的伤害战技倍率）随单人存档一起带入联机
      skill: G.skillBuild(build.skills),
      // p68：回春诀是否已学会；还魂丹为本人持久库存（默认 1，跨场消耗）
      learnSpring: !!store.profile(session.pid).learnedSpring,
      revivePills: (function () {
        const pr = store.profile(session.pid);
        const n = Number(pr.revive);
        if (Number.isFinite(n)) return Math.max(0, Math.round(n));
        store.updateProfile(session.pid, { revive: 1 });
        return 1;
      })(),
      hp: 0, hpMax: calc.stats.hpMax, x: -1, y: -1, dir: 'down',
      down: false, downUntil: 0, lastAttack: 0, guardUsed: false,
      teamId: null, session: session, ws: session.conn, offlineSince: 0,
      affixBuffs: affixBuffsOf(build),
      procBonusByBuff: calc.stats.procBonusByBuff || {},
      // p46：单人存档带入的洞窟钥匙，服务端扣减并校验
      caveKeys: normKeys(msg.keys),
      lastCaveAt: 0,
      floor: null, lastProtectNotice: 0, offlineTimer: null,
      mode: modeOf(session.mode),
      send(obj) { if (this.ws) this.ws.send(obj); }
    };
    const hp = Number(msg.hp);
    p.hp = Number.isFinite(hp) && hp > 0 ? Math.min(p.hpMax, hp) : p.hpMax;
    /* p57/p59：竞技场结算残血落档案；新会话重连按该值恢复，只有 0/1 血才由 reviveIfIdle 回满。
       p59 修正：进层不再立刻清档（否则离线后重新进层会被满血覆盖），改由 pushHp 观察到
       实际血量高于残血档时再清除，等价于「治疗/复活后作废」；档案值只降不升，30 分钟内有效 */
    const carry = HPState.arenaCarry(prof, p.hp, p.hpMax);
    if (carry.used) p.hp = carry.hp;
    if (msg.card) p.card = msg.card;
    // p32：养成数据写入账号档案，点击/回合制两种模式共享同一份 build
    if (msg.build) store.updateProfile(p.pid, { build: msg.build, hero: p.hero });
    if (statsMismatch(msg.stats, p.stats)) p.send({ t: 'notice', msg: '属性与服务端模板不符，已按角色与装备重新核算' });
    p.send({ t: 'statsAck', hero: p.hero, stats: p.stats });
    p.send({ t: 'levelState', level: p.level, exp: p.exp, need: expNeed(p.level), gain: 0, up: 0, synced: true });
    store.updateProfile(p.pid, { level: p.level, exp: p.exp, hero: p.hero });
    this.players.set(p.pid, p);
    this.social.syncInv(p.pid, msg.card);
    return p;
  }
  reattachPlayer(p, session, msg) {
    msg = msg || {};
    // p49 G1：重连只认服务端档案等级，客户端上报值不参与
    const prof = leveling.ensureProfile(p.pid);
    p.level = prof.level;
    p.exp = prof.exp || 0;
    if (msg.build) {
      const calc = computeStats(msg.build, msg.hero || p.hero, p.level);
      const ratio = p.hpMax > 0 ? p.hp / p.hpMax : 1;
      p.hero = calc.hero;
      p.stats = calc.stats;
      p.skill = G.skillBuild(msg.build.skills);
      p.hpMax = calc.stats.hpMax;
      p.hp = Math.max(1, Math.min(p.hpMax, Math.round(p.hpMax * ratio)));
      p.affixBuffs = affixBuffsOf(msg.build);
      p.procBonusByBuff = calc.stats.procBonusByBuff || {};
      p.send({ t: 'statsAck', hero: p.hero, stats: p.stats });
    }
    p.session = session;
    p.ws = session.conn;
    p.offlineSince = 0;
    /* p55：刷新重连时客户端上报刷新前的残血；只接受更低值，服务端血量绝不被抬高 */
    p.hp = HPState.mergeReportedHp(p.hp, msg.hp, p.hpMax);
    if (msg.card) p.card = msg.card;
    p.send({ t: 'levelState', level: p.level, exp: p.exp, need: expNeed(p.level), gain: 0, up: 0, synced: true });
    // p49 G2：重连后钱包以服务端为准
    this.wallet.push(p.pid);
    this.social.syncInv(p.pid, msg.card);
    if (this.spectate) this.spectate.onOnline(p.pid, p.ws);
    if (p.offlineTimer) { clearTimeout(p.offlineTimer); p.offlineTimer = null; }
    this.players.set(p.pid, p);
    return p;
  }

  /* ---------- 进层 / 离层 ---------- */
  enterFloor(session, floor, msg, opts) {
    opts = opts || {};
    if (!session || !session.pid) return;
    /* p98：切层时机对账 —— 先清孤儿 battleId / pkBusy，避免幽灵引用把玩家永久挡在层外 */
    try { this.integrity.reconcile('enterFloor', {}); } catch (e) { console.error('[hall] integrity enterFloor error', e && e.message); }
    if (this.arena && this.arena.inBattle(session.pid)) {
      return session.conn.send({ t: 'notice', msg: '竞技场战斗中不能进入楼层' });
    }
    const pBusy = this.players.get(session.pid);
    if (pBusy && pBusy.pkBusy) {
      return session.conn.send({ t: 'notice', msg: '队伍 PK 进行中，不能切层' });
    }
    const raw = Math.round(Number(floor) || 1);
    if (raw > 99) {
      session.conn.send({ t: 'notice', msg: '第 100 层为最终 BOSS，仅支持单机' });
      return;
    }
    let mode = modeOf((msg && msg.mode) || session.mode);
    floor = nowFloor(raw);
    this.cancelQueue(session, true);
    let p = this.players.get(session.pid);
    if (p && p.battleId) {
      session.conn.send({ t: 'tbDenied', code: 'BATTLE_ACTIVE', msg: '战斗中无法切层，请先结束战斗' });
      return;
    }
    if (p) this.battles.cancelWaitByPid(p.pid, 'switch');
    // p46：洞窟内不能直接选层，必须先由队长带队离开洞窟
    if (session.floorRef && session.floorRef.cave && !opts.fromCave) {
      session.conn.send({ t: 'notice', msg: '请先离开洞窟，再选择楼层' });
      return;
    }
    // p38：队员不能单独选层，自动跟随队长所在层；p67：进竞技场不强制跟随，保证直接落共享地图
    if (p && p.teamId && mode !== 'arena') {
      const team = this.teams.get(p.teamId);
      const lead = team && this.players.get(team.leader);
      if (team && team.leader !== p.pid && lead && lead.floor) {
        floor = lead.floor.floor;
        mode = lead.floor.mode;
        session.conn.send({ t: 'notice', msg: '已跟随队长进入第 ' + floor + ' 层' });
        msg = Object.assign({}, msg || {}, { mode: mode });
      }
    }
    // p32：模式切换只能回大厅，5 秒冷却；p67：进出竞技场地图不受冷却与回大厅限制
    if (session.mode && session.mode !== mode && session.mode !== 'arena' && mode !== 'arena') {
      if (session.floorRef || (p && p.battleId)) {
        session.conn.send({ t: 'notice', msg: '请先回到大厅再切换模式' });
        return;
      }
      const wait = MODE_SWITCH_MS - (Date.now() - (session.lastModeAt || 0));
      if (wait > 0) {
        session.conn.send({ t: 'notice', msg: '切换模式冷却中，还需 ' + Math.ceil(wait / 1000) + ' 秒' });
        return;
      }
      session.lastModeAt = Date.now();
    }
    session.mode = mode;
    const oldMode = p && p.floor ? p.floor.mode : null;
    if (session.floorRef) this.detach(session);
    const key = mode + ':' + floor;
    let inst = this.floors.get(key);
    if (inst && Date.now() >= inst.cycleEndsAt) {
      if (inst.players.size) inst.resetCycle(this.cycleNow());
      else this.dropFloor(inst);
      inst = this.floors.get(key);
    }
    if (!inst) {
      inst = new Floor(this, floor, this.cycleNow(), mode);
      this.floors.set(key, inst);
    }
    /* p68：竞技场楼层可能因无人被回收过 AI，进入时补齐常驻 AI */
    if (mode === 'arena' && inst.spawnArenaBots) inst.spawnArenaBots();
    if (!inst.players.has(session.pid) && inst.players.size >= this.cap) {
      this.queueFor(session, floor, mode);
      return;
    }
    if (!p) p = this.makePlayer(session, msg || {});
    else p = this.reattachPlayer(p, session, msg || {});
    // p52：钥匙以服务端账本为准；首次进联机时一次性迁移本地钥匙，之后不再接受本地覆盖
    if (msg && msg.keys) this.keys.importOnce(p.pid, msg.keys);
    const keySt = this.keys.state(p.pid);
    p.caveKeys = keySt.keys;
    // p32：跨模式不保留队伍；p67：竞技场地图保留队伍，便于地图内组队与 PK
    if (p.teamId && oldMode && oldMode !== mode && mode !== 'arena' && oldMode !== 'arena') this.leaveTeam(p, true);
    p.mode = mode;
    p.teamId = p.teamId || null;
    if (inst.players.has(p.pid)) inst.reattach(p);
    else inst.addPlayer(p);
    // p49 hotfix：不在战斗中的倒地状态在进层时恢复，避免 1 血进层即倒
    // p53：战斗已不存在但还挂着 battleId 时先自愈，再做复活
    if (p.battleId && !this.battles.byPid.get(p.pid) && !(this.arena && this.arena.inBattle(p.pid))) p.battleId = null;
    this.reviveIfIdle(p);
    /* p54：首次进入联机楼层发新手礼包（带附件系统邮件），走正常玩法触发 */
    this.starterGift(p);
    /* p54：血量以服务端为准下发，客户端重连/进层不再沿用本地旧血 */
    /* p59：重进层再兜一次档案残血（覆盖「刷新后直接进层」这条路径，避免被满血覆盖）；
       这里同样不清档，交由 pushHp 按实际血量判定是否已恢复 */
    const profHp = store.profile(p.pid);
    const carryIn = HPState.arenaCarry(profHp, p.hp, p.hpMax);
    if (carryIn.used) p.hp = carryIn.hp;
    this.pushHp(p);
    // p44：跟队进层后收拢到队长身后，避免队员散落在全图各处
    if (opts && opts.followLeader && opts.leaderPid && !p.bot) {
      const lead = this.players.get(opts.leaderPid);
      if (lead && lead !== p && lead.floor === inst) this.clusterBehind(lead, p);
    }
    // 模式切换后 HP 归一，避免带着残血跨模式
    /* p61.1：竞技场残血档（30 分钟内）优先于模式切换归一，否则 F5 / 离线回来会被抬满 520 */
    if (msg && msg.modeSwitch) {
      p.hp = HPState.modeSwitchHp(store.profile(p.pid), p.hp, p.hpMax);
    }
    p.session = session;
    p.ws = session.conn;
    session.floorRef = inst;
    session.floorNum = floor;
    session.inHall = false;
    store.raiseMaxFloor(p.pid, Math.max(floor, p.maxFloor));
    inst.sendLayout(p);
    /* p52：下发服务端钥匙快照，客户端 UI 以服务端为准 */
    p.send({ t: 'keyState', keys: keySt.keys, imported: keySt.imported, total: keySt.total });
    // p34：真人上楼时，本层 AI 说一句（只影响台词与态度）
    if (opts.switchFloor && !p.bot) {
      let n = 0;
      for (const q of inst.players.values()) {
        if (!q.bot) continue;
        q.floor = inst;
        inst.llmSay(q, 'upstairs', '看到 ' + p.name + ' 上楼', 'world');
        if (++n >= 2) break;
      }
    }
    // Phase C：重连回到战斗中的队伍，补发回合制战斗状态
    this.battles.onOnline(p);
    // p35：竞技场战斗重连补发状态（30 秒内）
    this.arena.onOnline(p);
    this.notify();
    this.broadcastTeam(p.teamId);
    this.broadcastQueueAll();
    // p48：好友列表里的在线状态与所在层随进层实时更新
    this.social.broadcastFriendPresence(p.pid);
  }
  /* p48：大厅更换「你的身影」时同步服务端，PvP / 资料卡使用当前角色而不是登录时的旧值 */
  setHero(session, hero) {
    if (!session || !session.pid) return;
    const id = String(hero || '');
    if (!HEROES[id]) return;
    session.hero = id;
    store.updateProfile(session.pid, { hero: id });
    const p = this.players.get(session.pid);
    if (p && !p.bot) p.hero = id;
  }
  ensureFloor(floor, mode) {
    floor = nowFloor(floor); mode = modeOf(mode);
    const key = mode + ':' + floor;
    let inst = this.floors.get(key);
    if (!inst) {
      inst = new Floor(this, floor, this.cycleNow(), mode);
      this.floors.set(key, inst);
    }
    return inst;
  }

  /* ---------- p46：队伍洞窟 ----------
     规则：
     - 只有队长可以开启，消耗 1 把对应颜色钥匙；钥匙不足/非队长/战斗中都有明确回包
     - 全队一起进入同一个洞窟实例，实例 key 含队伍键，其他队伍不可见
     - 洞窟不重生、不排队、不计入大厅楼层人数；离开即销毁并重置 */
  openCave(session, msg) {
    if (!session || !session.pid) return;
    let p = this.players.get(session.pid);
    const fail = (code, text) => {
      session.conn.send({ t: 'caveResult', ok: false, code: code, msg: text });
    };
    /* p49 hotfix：会话已回到楼层但玩家对象丢失时（刷新重连常见），就地恢复进层，避免 NOT_READY 死循环 */
    if ((!p || !p.floor) && session.floorRef) {
      try {
        p = this.makePlayer(session, {});
        p.mode = session.mode || p.mode;
        session.floorRef.reattach(p);
        p.session = session;
        p.ws = session.conn;
        session.inHall = false;
        this.reviveIfIdle(p);
        session.floorRef.sendLayout(p);
        this.notify();
        console.log('[hall] caveOpen self-heal pid=' + p.pid + ' floor=' + session.floorNum);
      } catch (e) {
        console.error('[hall] caveOpen self-heal error', e && e.message);
      }
    }
    if (!p || !p.floor) return fail('NOT_READY', '请先进入楼层再开启洞窟');
    if (p.floor.cave) return fail('IN_CAVE', '你已经在洞窟中');
    // p48：必须走到地图上的洞窟入口附近才能开启
    const gate = p.floor.caveGate;
    if (gate && Math.max(Math.abs(p.x - gate.x), Math.abs(p.y - gate.y)) > 2) {
      return fail('TOO_FAR', '请走到洞窟入口再开启');
    }
    if (p.battleId) return fail('BATTLE_ACTIVE', '战斗中无法开启洞窟');
    if (this.arena && this.arena.inBattle(p.pid)) return fail('BATTLE_ACTIVE', '竞技场中无法开启洞窟');
    const team = p.teamId ? this.teams.get(p.teamId) : null;
    if (team && team.leader !== p.pid) return fail('NOT_LEADER', '只有队长可以开启洞窟');
    // 全队必须都在战斗外，避免开洞把正在战斗的队员强行拉走
    if (team) {
      for (const pid of team.members) {
        if (this.battles.byPid.get(pid)) return fail('BATTLE_ACTIVE', '队友正在战斗中，暂时无法开启洞窟');
      }
    }
    const now = Date.now();
    if (p.lastCaveAt && now - p.lastCaveAt < 4000) {
      return fail('RATE_LIMIT', '操作过于频繁，请稍后再试');
    }
    if (msg && msg.keys) this.keys.importOnce(p.pid, msg.keys);
    const keyLevel = clamp(Math.round(Number(msg && msg.keyLevel) || 1), 1, 6);
    /* p52：开洞只认服务端钥匙账本，本地上报数量不再生效 */
    const took = this.keys.take(p.pid, keyLevel);
    if (!took.ok) {
      return fail('NO_KEY', '缺少' + KEY_NAMES[keyLevel - 1] + '洞窟钥匙');
    }
    const keys = took.keys;
    p.caveKeys = keys;
    p.lastCaveAt = now;
    const srcFloor = p.floor.floor;
    const mode = p.floor.mode;
    const teamKey = this.teamKey(p);
    this.caveSeq++;
    const cave = new Floor(this, srcFloor, this.cycleNow(), mode, {
      cave: { keyLevel: keyLevel, teamKey: teamKey, leaderPid: p.pid, srcFloor: srcFloor, srcMode: mode, seed: this.caveSeq }
    });
    cave.key = 'cave:' + teamKey + ':' + mode + ':' + srcFloor + ':' + this.caveSeq;
    this.caves.set(cave.key, cave);
    const members = team ? Array.from(team.members) : [p.pid];
    for (const pid of members) {
      const q = this.players.get(pid);
      if (q) this.moveInto(q, cave);
    }
    session.conn.send({
      t: 'caveResult', ok: true, keyLevel: keyLevel, keys: keys,
      cave: { floor: srcFloor, keyLevel: keyLevel, name: cave.layout.name, teamKey: teamKey }
    });
    cave.broadcast({
      t: 'caveEntered', floor: srcFloor, keyLevel: keyLevel,
      name: cave.layout.name, by: p.pid, byName: p.name
    }, p.pid);
    console.log('[cave] open', cave.key, 'leader', p.pid, 'key', keyLevel, 'members', members.length);
    this.broadcastTeam(p.teamId);
    this.notify();
  }
  /* p65：联机囚笼石门。队长在石门 2 格内发起，消耗 1 张对应卷轴，全队进入副本。
     规则与单机一致：固定副本模板、6 小怪 + 副本 BOSS、3–5 物资堆，离开即重置。 */
  openInst(session, msg) {
    if (!session || !session.pid || !session.conn) return;
    const fail = (code, text) => session.conn.send({ t: 'instResult', ok: false, code: code, msg: text });
    const p = this.players.get(session.pid);
    if (!p || !p.floor) return fail('NOT_READY', '请先进入楼层再进入囚笼');
    if (p.floor.cave) return fail('IN_CAVE', '你已经在副本或洞窟中');
    const idx = clamp(Math.round(Number(msg && msg.instIdx) || 0), 0, 9);
    const gate = (p.floor.layout.entities || []).find(e => e.kind === 'instDoor' && (e.instIdx || 0) === idx);
    if (!gate) return fail('NO_DOOR', '本层没有这座囚笼石门');
    if (Math.max(Math.abs(p.x - gate.x), Math.abs(p.y - gate.y)) > 2) {
      return fail('TOO_FAR', '请走到囚笼石门再进入');
    }
    if (p.battleId) return fail('BATTLE_ACTIVE', '战斗中无法进入囚笼');
    if (this.arena && this.arena.inBattle(p.pid)) return fail('BATTLE_ACTIVE', '竞技场中无法进入囚笼');
    const team = p.teamId ? this.teams.get(p.teamId) : null;
    if (team && team.leader !== p.pid) return fail('NOT_LEADER', '只有队长可以开启囚笼石门');
    if (team) {
      for (const pid of team.members) {
        if (this.battles.byPid.get(pid)) return fail('BATTLE_ACTIVE', '队友正在战斗中，暂时无法进入囚笼');
      }
    }
    const now = Date.now();
    if (p.lastInstAt && now - p.lastInstAt < 4000) {
      return fail('RATE_LIMIT', '操作过于频繁，请稍后再试');
    }
    // 卷轴数量由客户端背包快照上报（与钥匙迁移同思路），服务端按副本编号扣减
    if (msg && msg.scrolls && typeof msg.scrolls === 'object') {
      const sc = {};
      for (let i = 1; i <= 10; i++) sc[i] = clamp(Math.round(Number(msg.scrolls[i]) || 0), 0, 999);
      p.scrolls = sc;
    }
    if (!p.scrolls) p.scrolls = {};
    const scrollId = idx + 1;
    if ((p.scrolls[scrollId] || 0) < 1) {
      return fail('NO_SCROLL', '缺少「' + (G.INST_NAMES[idx] || '囚笼') + '卷轴');
    }
    p.scrolls[scrollId] -= 1;
    p.lastInstAt = now;
    const srcFloor = p.floor.floor;
    const mode = p.floor.mode;
    const teamKey = this.teamKey(p);
    this.caveSeq++;
    const inst = new Floor(this, srcFloor, this.cycleNow(), mode, {
      cave: { instIdx: idx, keyLevel: 1, teamKey: teamKey, leaderPid: p.pid, srcFloor: srcFloor, srcMode: mode, seed: this.caveSeq }
    });
    inst.key = 'inst:' + teamKey + ':' + mode + ':' + srcFloor + ':' + idx + ':' + this.caveSeq;
    this.caves.set(inst.key, inst);
    const members = team ? Array.from(team.members) : [p.pid];
    for (const pid of members) {
      const q = this.players.get(pid);
      if (q) this.moveInto(q, inst);
    }
    session.conn.send({
      t: 'instResult', ok: true, instIdx: idx, scrolls: p.scrolls,
      name: inst.layout.name, floor: srcFloor,
      inst: { instIdx: idx, floor: srcFloor, name: inst.layout.name, teamKey: teamKey }
    });
    inst.broadcast({
      t: 'instEntered', instIdx: idx, floor: srcFloor,
      name: inst.layout.name, by: p.pid, byName: p.name
    }, p.pid);
    console.log('[inst] open', inst.key, 'leader', p.pid, 'idx', idx, 'members', members.length);
    this.broadcastTeam(p.teamId);
    this.notify();
  }
  /* 把玩家（真人或 AI）从当前层移入洞窟实例 */
  moveInto(p, cave) {    if (!p || !cave || p.floor === cave) return;
    const old = p.floor;
    if (old) {
      if (p.bot) {
        old.players.delete(p.pid);
        old.updatedAt = Date.now();
        if (!old.players.size) old.emptySince = Date.now();
        old.applyDifficulty(true);
        old.broadcastDiff();
      } else {
        old.removePlayer(p.pid, 'cave', true);
      }
    }
    cave.addPlayer(p);
    if (p.session) {
      p.session.floorRef = cave;
      p.session.floorNum = cave.floor;
      p.session.inHall = false;
      cave.sendLayout(p);
    }
  }
  /* 离开洞窟：默认只有队长可以带队离开，全队一起回到进入洞窟前的楼层 */
  exitCave(session) {
    if (!session || !session.pid) return;
    const p = this.players.get(session.pid);
    const cave = (session.floorRef && session.floorRef.cave) ? session.floorRef : (p && p.floor && p.floor.cave ? p.floor : null);
    if (!p || !cave) return;
    const team = p.teamId ? this.teams.get(p.teamId) : null;
    if (team && team.leader !== p.pid) {
      return session.conn.send({ t: 'notice', msg: '只有队长可以带队离开洞窟' });
    }
    this.leaveCave(cave);
  }
  leaveCave(cave) {
    if (!cave || !cave.cave) return;
    if (this.caves.get(cave.key) === cave) this.caves.delete(cave.key);
    const info = cave.cave;
    const members = Array.from(cave.players.values());
    for (const q of members) {
      q.floor = cave;
      if (q.bot) {
        this.moveBotWithTeam(q, info.srcFloor, info.srcMode);
      } else if (q.session) {
        this.enterFloor(q.session, info.srcFloor, { mode: info.srcMode, keys: q.caveKeys }, { fromCave: true });
        q.send({ t: 'caveLeft', floor: info.srcFloor });
      }
    }
    cave.destroy();
    console.log('[cave] close', cave.key, 'members', members.length);
    this.broadcastTeam(info.teamKey && info.teamKey.charAt(0) === 'T' ? info.teamKey : null);
    this.notify();
  }
  dropCave(cave) {
    if (!cave) return;
    if (this.caves.get(cave.key) === cave) this.caves.delete(cave.key);
    cave.destroy();
  }
  /* p36：切换模式前强制离队。
     普通成员直接退出；队长把职位移交给队伍里剩下的真人，若没有真人接手则解散队伍。
     离开方与留下方都会收到提示，切换完成后不会留下跨模式队伍。 */
  leaveTeamForModeSwitch(p) {
    if (!p || !p.teamId) return;
    const team = this.teams.get(p.teamId);
    p.teamId = null;
    if (!team) return;
    const others = Array.from(team.members).filter(pid => pid !== p.pid);
    team.members.delete(p.pid);
    if (!team.members.size) {
      this.teams.delete(team.id);
      p.send({ t: 'team', team: null });
      p.send({ t: 'notice', msg: '切换模式：原队伍已解散' });
      return;
    }
    let newLeader = null;
    if (team.leader === p.pid) {
      // 只把队长交给真人；只剩 AI 时直接解散，避免 AI 当队长
      for (const pid of others) {
        const q = this.players.get(pid);
        if (q && !q.bot) { newLeader = pid; break; }
      }
      if (!newLeader) {
        for (const pid of team.members) {
          const q = this.players.get(pid);
          if (!q) continue;
          q.teamId = null;
          q.send({ t: 'team', team: null });
          q.send({ t: 'notice', msg: '切换模式：队长已离开，队伍解散' });
        }
        this.teams.delete(team.id);
        p.send({ t: 'team', team: null });
        p.send({ t: 'notice', msg: '切换模式：原队伍已解散' });
        return;
      }
      team.leader = newLeader;
    }
    p.send({ t: 'team', team: null });
    p.send({ t: 'notice', msg: newLeader ? '切换模式：已离队，队长移交给 ' + (this.players.get(newLeader) || {}).name : '切换模式：已退出原队伍' });
    for (const pid of others) {
      const q = this.players.get(pid);
      if (!q) continue;
      const msg = pid === newLeader
        ? p.name + ' 切换模式离开，你成为队长'
        : p.name + ' 切换模式，已退出队伍' + (newLeader ? '（队长：' + (this.players.get(newLeader) || {}).name + '）' : '');
      q.send({ t: 'notice', msg: msg });
    }
    this.broadcastTeam(team.id);
    this.notify();
  }
  /* p32：显式切换模式。必须在大厅、非战斗中，冷却 5 秒；切完 HP 归一。 */
  switchMode(session, mode) {
    if (!session || !session.pid) return;
    mode = modeOf(mode);
    const p = this.players.get(session.pid);
    if (this.arena && this.arena.inBattle(session.pid)) {
      return session.conn.send({ t: 'notice', msg: '竞技场战斗中不能切换模式' });
    }
    if (session.floorRef || (p && p.battleId)) {
      return session.conn.send({ t: 'notice', msg: '请先回到大厅再切换模式' });
    }
    if ((session.mode || 'click') === mode) {
      return session.conn.send({ t: 'mode', mode: mode, ok: true, switched: false });
    }
    const wait = MODE_SWITCH_MS - (Date.now() - (session.lastModeAt || 0));
    if (wait > 0) {
      return session.conn.send({ t: 'notice', msg: '切换模式冷却中，还需 ' + Math.ceil(wait / 1000) + ' 秒' });
    }
    // p36：先强制离队，再切换模式，避免队伍跨模式残留
    if (p) this.leaveTeamForModeSwitch(p);
    session.mode = mode;
    session.lastModeAt = Date.now();
    if (p) { p.mode = mode; p.hp = p.hpMax; p.hpMax = p.hpMax; }
    session.conn.send({ t: 'mode', mode: mode, ok: true, switched: true, cooldown: MODE_SWITCH_MS });
    if (p) p.send({ t: 'mode', mode: mode, ok: true, switched: true, cooldown: MODE_SWITCH_MS });
    this.notify();
  }
  detach(session) {
    const inst = session.floorRef;
    const p = this.players.get(session.pid);
    session.floorRef = null;
    if (inst) inst.removePlayer(session.pid, 'switch', true);
    if (p) { p.floor = null; p.floorNum = 0; }
  }
  /* p49 hotfix：非战斗状态下的倒地/残血恢复（进层、回大厅、重连、救援结束后调用）
     p52：hp<=1 视为卡血一并修复（正常残血 30%/50% 不会被刷新回满）
     p55：只有「0/1 血」才回满；down 但仍有血量时只清倒地标记，保留残血并下发 hpState */
  reviveIfIdle(p) {
    if (!p || p.bot || p.battleId) return false;
    if (!p.down && p.hp > 1) return false;
    p.down = false;
    p.downUntil = 0;
    /* p55：倒地标记但血量仍 >1（状态残留）——不回血，只同步权威血量 */
    if (p.hp > 1) {
      this.pushHp(p);
      return false;
    }
    p.hp = Math.max(1, Math.round(p.hpMax || 1));
    p.safeUntil = Date.now() + 4000;
    /* p53：在原地复活后若身边有活怪，先挪到附近安全格，否则满血也会立刻再倒 */
    if (p.floor && typeof p.floor.relocateSafe === 'function') p.floor.relocateSafe(p);
    p.send({ t: 'revive', self: true, pid: p.pid, hp: p.hp, hpMax: p.hpMax });
    this.pushHp(p);
    return true;
  }
  /* p54：下发服务端权威血量（重连/进层/复活后），客户端不再沿用本地旧血 */
  pushHp(p) {
    if (!p || p.bot || !p.send) return;
    /* p59：实际血量已经高于竞技场残血档（治疗/复活/换层回满）时，残血档作废 */
    try {
      const prof = store.profile(p.pid);
      const ah = Number(prof && prof.arenaHp);
      if (ah > 1 && Number(p.hp) > ah + 1) store.updateProfile(p.pid, { arenaHp: 0 });
    } catch (e) {}
    p.send({
      t: 'hpState', hp: Math.max(0, Math.round(p.hp || 0)),
      hpMax: Math.max(1, Math.round(p.hpMax || 1)), down: !!p.down
    });
  }
  /* p54：新手礼包 —— 首次进入联机楼层时发带附件的系统邮件，可自然验证领取/ALREADY/流水 */
  starterGift(p) {
    if (!p || p.bot) return false;
    const prof = store.profile(p.pid);
    if (prof.starterGiftAt) return false;
    const r = this.mail.system(p.pid, {
      title: '新手礼包 · 联机启程',
      body: '欢迎来到千层大厅。附件含金币 800、钻石 8、白色钥匙 3 把，请到邮箱领取；邮件满 50 封时请先清理。',
      attach: { gold: 800, diamond: 8, items: [{ kind: 'key', id: 1, count: 3 }] },
      refId: 'starter:gift'
    });
    if (!r.ok) {
      /* 邮箱满时不写标记，下次进层再试；满箱提示由 Mail.add 统一推送 */
      console.warn('[starter] gift not delivered pid=' + p.pid + ' code=' + r.code);
      return false;
    }
    store.updateProfile(p.pid, { starterGiftAt: Date.now() });
    return true;
  }
  leaveFloor(session) {
    if (!session || !session.pid) return;
    /* p98：退出时机对账 —— 战斗已结束但引用未清的玩家不应被判定为「战斗中无法离开」 */
    try { this.integrity.reconcile('leaveFloor', {}); } catch (e) { console.error('[hall] integrity leaveFloor error', e && e.message); }
    this.cancelQueue(session, true);
    const inst = session.floorRef;
    const p = this.players.get(session.pid);
    // p41：战斗中拒绝离层，必须先结束战斗
    if (p && p.battleId) {
      session.conn.send({ t: 'tbDenied', code: 'BATTLE_ACTIVE', msg: '战斗中无法离开，请先结束战斗' });
      return;
    }
    if (p && p.pkBusy) {
      session.conn.send({ t: 'notice', msg: 'PK 进行中，不能离开竞技场' });
      return;
    }
    // p46：洞窟内离开走洞窟退出流程（队长带队，全队回到进入前楼层）
    if (inst && inst.cave) {
      this.exitCave(session);
      return;
    }
    if (p) this.battles.cancelWaitByPid(p.pid, 'left');
    // p49 hotfix：回大厅解除倒地并恢复生命，避免把 0/1 血状态带回大厅
    this.reviveIfIdle(p);
    session.floorRef = null;
    session.floorNum = 0;
    if (inst) inst.removePlayer(session.pid, 'leave', true);
    if (p) { p.floor = null; }
    session.inHall = true;
    // p42：回到大厅后允许立即切换模式，不把进层时的模式冷却带到大厅
    session.lastModeAt = 0;
    session.conn.send({ t: 'floorLeft' });
    /* p85：真人队长离开竞技场地图时，立即释放其 AI 队友，回到自由池可再次邀请 */
    this.releaseArenaBotTeam(session.pid, 'leave-floor');
    this.notify();
    if (p) this.broadcastTeam(p.teamId);
    this.broadcastQueueAll();
    if (p) this.social.broadcastFriendPresence(p.pid);
  }
  leaveHall(session) {
    if (!session || !session.pid) return;
    this.cancelQueue(session, true);
    // p46：队长退出大厅前先带队离开洞窟，避免队友留在已销毁的实例
    if (session.floorRef && session.floorRef.cave) {
      const p0 = this.players.get(session.pid);
      const t0 = p0 && p0.teamId ? this.teams.get(p0.teamId) : null;
      if (!t0 || t0.leader === session.pid) this.exitCave(session);
    }
    this.battles.leave(session.pid, 'leave');
    this.battles.cancelWaitByPid(session.pid, 'leave');
    // p35：竞技场中退出大厅视为认输
    if (this.arena) this.arena.leave(session.pid);
    if (this.arena) this.arena.cancelPending(session.pid, '玩家离开');
    if (this.arena) this.arena.cancelKofFor(session.pid, '玩家离开');
    /* p85：退出大厅/下线时一并清掉 AI 队友的队伍归属，避免旧 teamId 占着自由 AI */
    this.releaseArenaBotTeam(session.pid, 'leave-hall');
    if (session.floorRef) this.detach(session);
    this.social.onPlayerGone(session.pid, 'leave');
    const p = this.players.get(session.pid);
    if (p) {
      this.leaveTeam(p, true);
      this.players.delete(p.pid);
      p.ws = null;
    }
    session.inHall = false;
    this.notify();
    // p48：离线状态同步给好友
    this.social.broadcastFriendPresence(session.pid);
  }

  /* ---------- 排队 ---------- */
  queueFor(session, floor, mode) {
    mode = modeOf(mode || session.mode);
    const key = mode + ':' + floor;
    let q = this.queues.get(key);
    if (!q) { q = []; this.queues.set(key, q); }
    if (q.indexOf(session) < 0) q.push(session);
    session.queueFloor = floor;
    session.queueMode = mode;
    session.queueAt = Date.now();
    session.inHall = true;
    session.conn.send({ t: 'queued', floor: floor, mode: mode, pos: q.indexOf(session) + 1, cap: this.cap, total: q.length });
    this.notify();
    this.broadcastQueueAll();
  }
  cancelQueue(session, silent) {
    const f = session.queueFloor;
    if (!f) return;
    const key = (session.queueMode || session.mode || 'click') + ':' + f;
    const q = this.queues.get(key);
    if (q) {
      const i = q.indexOf(session);
      if (i >= 0) q.splice(i, 1);
      /* p63：按完整 key 删除，原先误用楼层号导致空队列残留 */
      if (!q.length) this.queues.delete(key);
    }
    session.queueFloor = 0;
    session.queueAt = 0;
    if (!silent) session.conn.send({ t: 'queueLeft', floor: f });
    this.notify();
    this.broadcastQueueAll();
  }
  promoteQueue(key) {
    const q = this.queues.get(key);
    if (!q || !q.length) return;
    const inst = this.floors.get(key);
    if (!inst) return;
    const floor = inst.floor;
    while (q.length && inst.players.size < this.cap) {
      const s = q.shift();
      if (!s || !s.pid) continue;
      s.queueFloor = 0;
      this.enterFloor(s, floor, { mode: inst.mode }, { fromQueue: true });
    }
    if (!q.length) this.queues.delete(key);
    this.broadcastQueueAll();
  }
  broadcastQueueAll() {
    for (const [key, q] of this.queues.entries()) {
      q.forEach((s, i) => {
        if (s && s.conn) s.conn.send({ t: 'queued', floor: s.queueFloor, mode: key.split(':')[0], pos: i + 1, cap: this.cap, total: q.length });
      });
    }
  }

  /* ---------- 队伍 ---------- */
  teamKey(p) { return p.teamId || ('solo:' + p.pid); }
  playerOf(pid) { return this.players.get(pid); }
  /* p45：统一建队，补 state/revision/lastKickAt 供请离与冷却使用 */
  newTeam(leaderPid) {
    const team = {
      id: 'T' + (++this.teamSeq), leader: leaderPid, members: new Set([leaderPid]),
      createdAt: Date.now(), state: 'idle', revision: 0, lastKickAt: {}
    };
    this.teams.set(team.id, team);
    return team;
  }
  teamState(team, viewerPid) {
    const members = [];
    const wire = (pid, bot) => ((pid === viewerPid || bot) ? pid : authIds.publicIdOf(pid));
    for (const pid of team.members) {
      const p = this.players.get(pid);
      if (!p) continue;
      members.push({
        pid: wire(p.pid, p.bot), name: p.name, hero: p.hero, leader: p.pid === team.leader,
        floor: p.floor ? p.floor.floor : 0, hp: Math.round(p.hp), hpMax: Math.round(p.hpMax),
        down: !!p.down, online: !!p.ws || !!p.bot, bot: !!p.bot,
        kind: p.bot ? 'bot' : 'human', ai: !!(p.bot || !p.ws),
        follow: !!p.follow
      });
    }
    const leaderPlayer = this.players.get(team.leader);
    return {
      id: team.id, leader: wire(team.leader, !!(leaderPlayer && leaderPlayer.bot)), members: members,
      state: team.state || 'idle', revision: team.revision || 0, maxSize: TEAM_MAX
    };
  }
  broadcastTeam(teamId) {
    if (!teamId) return;
    const team = this.teams.get(teamId);
    if (!team) return;
    for (const pid of team.members) {
      const p = this.players.get(pid);
      if (p) p.send({ t: 'team', team: this.teamState(team, pid) });
    }
  }
  invite(session, targetPid) {
    const from = this.players.get(session.pid);
    const to = this.players.get(targetPid);
    if (!from) return;
    if (!to) return from.send({ t: 'notice', msg: '该玩家已离开' });
    if (to.pid === from.pid) return;
    // p35：竞技场战斗中不能组队
    if (this.arena && (this.arena.isBusy(from.pid) || this.arena.isBusy(to.pid))) {
      return from.send({ t: 'notice', msg: '竞技场战斗中不能组队' });
    }
    // B2-02：屏蔽关系下服务端直接拒绝组队邀请，不能只靠客户端拦截
    if (this.social && this.social.isBlocked(from.pid, to.pid)) {
      return from.send({ t: 'teamInviteResult', ok: false, name: to.name, pid: to.pid });
    }
    if (!from.floor || !to.floor || from.floor.floor !== to.floor.floor) {
      return from.send({ t: 'notice', msg: '只能邀请同一层的玩家' });
    }
    if (from.floor.mode !== to.floor.mode) {
      return from.send({ t: 'notice', msg: '不同模式之间不能组队' });
    }
    // p46：洞窟实例按队伍隔离，不能在洞窟里拉人或跨实例组队
    if (!!from.floor.cave !== !!to.floor.cave) {
      return from.send({ t: 'notice', msg: '洞窟中不能组队' });
    }
    if (to.teamId === from.teamId && from.teamId) return from.send({ t: 'notice', msg: '对方已在你的队伍中' });
    if (to.teamId) return from.send({ t: 'notice', msg: '对方已有队伍' });
    if (from.teamId) {
      const t = this.teams.get(from.teamId);
      if (!t) return;
      if (t.leader !== from.pid) return from.send({ t: 'notice', msg: '只有队长可以邀请' });
      if (t.members.size >= TEAM_MAX) return from.send({ t: 'notice', msg: '队伍已满（' + TEAM_MAX + ' 人）' });
      /* p45：同队长-目标 30 秒内被请离过，不再允许立刻拉回，避免踢了又邀骚扰 */
      const kickedAt = t.lastKickAt && t.lastKickAt[to.pid];
      if (kickedAt && Date.now() - kickedAt < TBC.KICK_REINVITE_CD) {
        return from.send({ t: 'notice', msg: '刚请离过该成员，请 30 秒后再邀请' });
      }
    }
    // p33：AI 玩家自动接受组队（服务端直接建队/入队）
    if (to.bot) {
      let team = from.teamId ? this.teams.get(from.teamId) : null;
      if (!team) {
        team = this.newTeam(from.pid);
        from.teamId = team.id;
      }
      if (team.leader !== from.pid) return from.send({ t: 'notice', msg: '只有队长可以邀请' });
      if (team.members.size >= TEAM_MAX) return from.send({ t: 'notice', msg: '队伍已满（' + TEAM_MAX + ' 人）' });
      team.members.add(to.pid);
      team.revision = (team.revision || 0) + 1;
      to.teamId = team.id;
      this.broadcastTeam(team.id);
      /* p71：每日任务 · 组队埋点（AI 队友入队给队长计一次） */
      if (this.daily) this.daily.onTeam(from.pid);
      /* p63：AI 队友入队立即站到队长身后，不等下一次移动 */
      this.clusterBehind(from, to);
      if (to.floor) { to.floor.updatedAt = Date.now(); to.floor.sendLayout(to); to.floor.broadcastSnapshot(); }
      from.send({ t: 'teamInviteResult', ok: true, name: to.name, pid: to.pid });
      from.send({ t: 'notice', msg: to.name + ' 接受了组队邀请' });
      // p34：被邀请时由 LLM 生成一句队伍发言
      if (to.floor && to.floor.llmSay) to.floor.llmSay(to, 'invite', '接受 ' + from.name + ' 的组队邀请', 'team');
      this.notify();
      return;
    }
    let m = this.invites.get(to.pid);
    if (!m) { m = new Map(); this.invites.set(to.pid, m); }
    m.set(from.pid, Date.now());
    to.send({ t: 'invite', fromPid: from.pid, fromName: from.name, fromHero: from.hero, fromFloor: from.floor.floor });
    from.send({ t: 'notice', msg: '已向 ' + to.name + ' 发送组队邀请' });
  }
  accept(session, fromPid) {
    const to = this.players.get(session.pid);
    const from = this.players.get(fromPid);
    const m = this.invites.get(session.pid);
    const ts = m && m.get(fromPid);
    if (!to || !from || !ts) return session.conn.send({ t: 'notice', msg: '邀请已失效' });
    // B2-02：屏蔽后即使存在残留邀请也不允许入队
    if (this.social && this.social.isBlocked(from.pid, to.pid)) {
      m.delete(fromPid);
      return session.conn.send({ t: 'notice', msg: '邀请已失效' });
    }
    if (Date.now() - ts > 30000) { m.delete(fromPid); return session.conn.send({ t: 'notice', msg: '邀请已过期' }); }
    if (!from.floor || !to.floor || from.floor.mode !== to.floor.mode) {
      m.delete(fromPid);
      return session.conn.send({ t: 'notice', msg: '不同模式之间不能组队' });
    }
    if (!!from.floor.cave !== !!to.floor.cave) {
      m.delete(fromPid);
      return session.conn.send({ t: 'notice', msg: '洞窟中不能组队' });
    }
    m.delete(fromPid);
    if (to.teamId) return session.conn.send({ t: 'notice', msg: '你已有队伍' });
    let team = from.teamId ? this.teams.get(from.teamId) : null;
    if (!team) {
      team = this.newTeam(from.pid);
      from.teamId = team.id;
    }
    if (team.leader !== from.pid) return session.conn.send({ t: 'notice', msg: '只有队长可以邀请' });
    if (team.members.size >= TEAM_MAX) return session.conn.send({ t: 'notice', msg: '队伍已满' });
    const kickedAt = team.lastKickAt && team.lastKickAt[to.pid];
    if (kickedAt && Date.now() - kickedAt < TBC.KICK_REINVITE_CD) {
      return session.conn.send({ t: 'notice', msg: '刚请离过该成员，请 30 秒后再邀请' });
    }
    team.members.add(to.pid);
    team.revision = (team.revision || 0) + 1;
    to.teamId = team.id;
    this.broadcastTeam(team.id);
    /* p71：每日任务 · 组队埋点（双方各计一次，加入与邀请都算） */
    if (this.daily) { this.daily.onTeam(from.pid); this.daily.onTeam(to.pid); }
    /* p63：真人接受邀请后立即到队长身后，并立刻广播一次快照，画面不用等下一步 */
    const moved = this.clusterBehind(from, to);
    if (to.floor) { to.floor.updatedAt = Date.now(); to.floor.sendLayout(to); to.floor.broadcastSnapshot(); }
    if (moved) to.send({ t: 'correct', x: to.x, y: to.y });
    this.notify();
  }
  decline(session, fromPid) {
    const m = this.invites.get(session.pid);
    if (m) m.delete(fromPid);
    const from = this.players.get(fromPid);
    const to = this.players.get(session.pid);
    if (to) to.send({ t: 'notice', msg: '已拒绝 ' + (from ? from.name : '对方') + ' 的组队邀请' });
    if (from && to) {
      from.send({ t: 'teamInviteResult', ok: false, name: to.name, pid: to.pid });
    }
  }
  /* p45：队长请离队伍（真人与 AI 同一套逻辑，默认仅战斗外可用）
     校验顺序：在队 -> 队长 -> 不能踢自己 -> 目标在队(幂等) -> 战斗/竞技场 -> 30 秒冷却 -> 限流
     执行：解除跟随并原地保留、取消排队票据、仅剩队长转 solo、广播 teamKicked、写审计日志 */
  kick(session, targetPid, msg) {
    const from = session ? this.players.get(session.pid) : null;
    if (!from) return false;
    const now = Date.now();
    const tid = String(targetPid || '');
    const fail = (code, text) => {
      from.send({ t: 'teamKickResult', ok: false, code: code, msg: text, targetPid: tid });
      return false;
    };
    if (!from.teamId) return fail('NOT_IN_TEAM', '你不在队伍中');
    const team = this.teams.get(from.teamId);
    if (!team) return fail('NOT_IN_TEAM', '队伍已解散');
    if (team.leader !== from.pid) return fail('NOT_LEADER', '只有队长可以请离成员');
    if (tid === from.pid) return fail('KICK_SELF', '不能请离自己');
    if (from.lastKickMsgAt && now - from.lastKickMsgAt < 500) return fail('RATE_LIMIT', '操作过于频繁，请稍后再试');
    from.lastKickMsgAt = now;
    // 目标已不在队：幂等成功，不重复广播
    if (!tid || !team.members.has(tid)) {
      from.send({ t: 'teamKickResult', ok: true, targetPid: tid, name: '', msg: '该成员已不在队伍中' });
      return true;
    }
    const target = this.players.get(tid);
    // 战斗中默认禁止（会改变参战名单/奖励/仇恨）
    if (!TBC.KICK_IN_BATTLE) {
      let inBattle = !!this.battles.byPid.get(from.pid) || !!this.battles.byPid.get(tid) || team.state === 'battle';
      if (!inBattle) {
        for (const pid of team.members) if (this.battles.byPid.get(pid)) { inBattle = true; break; }
      }
      if (inBattle) return fail('BATTLE_ACTIVE', '战斗中不可请离，请先结束战斗');
    }
    if (this.arena && (this.arena.inBattle(from.pid) || this.arena.inBattle(tid))) {
      return fail('ARENA_ACTIVE', '竞技场中不可管理队伍');
    }
    const last = team.lastKickAt && team.lastKickAt[tid];
    if (last && now - last < TBC.KICK_REINVITE_CD) return fail('KICK_COOLDOWN', '刚请离过该成员，请 30 秒后再试');
    // ---- 执行 ----
    const fromState = team.state || 'idle';
    team.members.delete(tid);
    team.revision = (team.revision || 0) + 1;
    if (!team.lastKickAt) team.lastKickAt = {};
    team.lastKickAt[tid] = now;
    if (target) {
      target.teamId = null;
      target.follow = false;
      target.followLeader = null;
      // 被踢者原地保留、不传送；停止跟随即可
    }
    // 排队中踢人：整队票据取消
    this.battles.cancelWaitByTeam(team.id, 'kick');
    if (team.members.size <= 1) team.state = 'solo';
    const payloadFor = (viewer) => ({
      t: 'teamKicked', teamId: team.id,
      byPid: viewer === from.pid ? from.pid : authIds.publicIdOf(from.pid),
      targetPid: viewer === tid ? tid : authIds.publicIdOf(tid),
      targetName: target ? target.name : '', targetKind: target && target.bot ? 'bot' : 'human',
      reason: 'kick', team: this.teamState(team, viewer)
    });
    if (target && typeof target.send === 'function') target.send(payloadFor(tid));
    for (const pid of team.members) {
      const q = this.players.get(pid);
      if (q) q.send(payloadFor(pid));
    }
    from.send({ t: 'teamKickResult', ok: true, targetPid: tid, name: target ? target.name : '', msg: '已请离队伍' });
    // 审计日志
    const audit = { teamId: team.id, by: from.pid, target: tid, at: now, reason: 'kick', fromState: fromState };
    if (!Array.isArray(this.kickAudit)) this.kickAudit = [];
    this.kickAudit.push(audit);
    if (this.kickAudit.length > 200) this.kickAudit.shift();
    console.log('[team][kick]', JSON.stringify(audit));
    this.broadcastTeam(team.id);
    this.notify();
    return true;
  }
  /* p40：判断 AI 是否仍需留在队伍中（队长为在线真人）。
     用于空层清理时保留组队 AI，避免队长上楼/回大厅的瞬间被误清退队。 */
  keepTeamBot(bot) {
    if (!bot || !bot.bot || !bot.teamId) return false;
    const team = this.teams.get(bot.teamId);
    if (!team || team.leader === bot.pid) return false;
    const lead = this.players.get(team.leader);
    return !!(lead && !lead.bot);
  }
  /* p85：释放队伍里的竞技场 AI 队员，清掉旧 teamId
     —— 真人队长离线/退出竞技场后，AI 不再占着「自由 AI」导致别人无法邀请 */
  releaseArenaBotsOfTeam(team, reason) {
    if (!team) return 0;
    let released = 0;
    for (const pid of Array.from(team.members)) {
      const q = this.players.get(pid);
      if (!q || !q.bot || !q.arenaAI) continue;
      team.members.delete(pid);
      q.teamId = null;
      q.follow = false;
      q.followLeader = null;
      q.pkBusy = false;
      q.pkKind = null;
      /* 被带去普通楼层的竞技场 AI 释放后回到竞技场，避免留在 PvE 楼层游荡 */
      if (q.floor && q.floor.mode !== 'arena') {
        try { this.moveBotWithTeam(q, 1, 'arena'); } catch (e) { /* 回场失败不影响释放 */ }
      }
      released++;
    }
    if (!released) return 0;
    team.revision = (team.revision || 0) + 1;
    let leftHuman = false;
    for (const pid of team.members) {
      const q = this.players.get(pid);
      if (q && !q.bot) { leftHuman = true; break; }
    }
    if (!leftHuman) {
      /* 只剩 AI 或空队：整队解散，确保没有残留 teamId */
      for (const pid of team.members) {
        const q = this.players.get(pid);
        if (q) q.teamId = null;
      }
      team.members.clear();
      this.teams.delete(team.id);
    }
    console.log('[arena][bot-release] team=' + team.id + ' reason=' + (reason || '') + ' released=' + released);
    this.notify();
    return released;
  }
  releaseArenaBotTeam(leaderPid, reason) {
    const pid = String(leaderPid || '');
    if (!pid) return 0;
    let n = 0;
    for (const team of Array.from(this.teams.values())) {
      if (team.leader !== pid) continue;
      n += this.releaseArenaBotsOfTeam(team, reason);
    }
    return n;
  }
  /* 兜底巡检：队长已离线/已离开竞技场地图时，AI 队友一律回到自由身 */
  sweepArenaBotTeams() {
    const now = Date.now();
    if (now - (this.lastArenaBotSweep || 0) < 2000) return;
    this.lastArenaBotSweep = now;
    for (const team of Array.from(this.teams.values())) {
      let hasArenaBot = false;
      for (const pid of team.members) {
        const q = this.players.get(pid);
        if (q && q.bot && q.arenaAI) { hasArenaBot = true; break; }
      }
      if (!hasArenaBot) continue;
      const lead = this.players.get(team.leader);
      if (!lead) { this.releaseArenaBotsOfTeam(team, 'leader-gone'); continue; }
      if (lead.bot) continue;
      const inArena = !!(lead.floor && (lead.floor.mode === 'arena' || (lead.floor.layout && lead.floor.layout.arena)));
      const online = !!(lead.ws && !lead.ws.closed);
      if (!inArena || !online) this.releaseArenaBotsOfTeam(team, 'leader-left');
    }
  }
  leaveTeam(p, silent) {
    if (!p || !p.teamId) return;
    const team = this.teams.get(p.teamId);
    p.teamId = null;
    if (!team) return;
    this.battles.cancelWaitByTeam(team.id, 'team');
    team.members.delete(p.pid);
    team.revision = (team.revision || 0) + 1;
    if (!team.members.size) {
      this.teams.delete(team.id);
      if (!silent) p.send({ t: 'team', team: null });
      return;
    }
    if (team.leader === p.pid) {
      // p40：队长移交给真人；只剩 AI 时直接解散，避免 AI 当队长后无法带队
      let next = null;
      for (const pid of team.members) {
        const q = this.players.get(pid);
        if (q && !q.bot) { next = pid; break; }
      }
      if (!next) {
        for (const pid of team.members) {
          const q = this.players.get(pid);
          if (!q) continue;
          q.teamId = null;
          q.send({ t: 'team', team: null });
        }
        this.teams.delete(team.id);
        if (!silent) p.send({ t: 'team', team: null });
        this.notify();
        return;
      }
      team.leader = next;
    }
    if (team.members.size <= 1) team.state = 'solo';
    if (!silent) p.send({ t: 'team', team: null });
    this.broadcastTeam(team.id);
    this.notify();
  }

  /* ---------- 下线 / 心跳 ---------- */
  markOffline(session) {
    const p = this.players.get(session.pid);
    if (!p) return;
    // B2：掉线立即解锁交易，避免对方被锁住 25 秒
    this.social.onPlayerGone(session.pid, 'offline');
    // p35：竞技场战斗掉线，30 秒内可重连，超时判负
    this.arena.onOffline(session.pid);
    /* p85：队长离线即刻释放 AI 队友（不等 25 秒回收），避免自由 AI 被旧队伍占用 */
    this.releaseArenaBotTeam(session.pid, 'offline');
    if (this.arena.inBattle(session.pid)) {
      p.ws = null;
      p.offlineSince = Date.now();
      this.social.broadcastFriendPresence(p.pid);
      this.notify();
      if (p.offlineTimer) clearTimeout(p.offlineTimer);
      p.offlineTimer = setTimeout(() => {
        p.offlineTimer = null;
        const cur = this.players.get(p.pid);
        if (cur && !cur.ws) { this.arena.leave(p.pid); this.players.delete(p.pid); this.notify(); }
      }, 35000);
      return;
    }
    // Phase C：战斗中掉线交由 AI 托管，重连后恢复手动
    this.battles.onOffline(session.pid);
    this.battles.cancelWaitByPid(session.pid, 'offline');
    const inst = session.floorRef || p.floor;
    if (inst) {
      p.ws = null;
      p.offlineSince = Date.now();
      if (this.spectate) this.spectate.onOffline(p.pid);
      this.social.broadcastFriendPresence(p.pid);
      this.notify();
      if (p.offlineTimer) clearTimeout(p.offlineTimer);
      p.offlineTimer = setTimeout(() => {
        p.offlineTimer = null;
        if (p.ws) return;
        const cur = p.floor;
        if (cur) cur.removePlayer(p.pid, 'timeout', false);
        this.battles.leave(p.pid, 'timeout');
        this.players.delete(p.pid);
        this.notify();
      }, OFFLINE_GRACE_MS);
    } else {
      this.leaveHall(session);
    }
  }
  removeSession(session) {
    this.cancelQueue(session, true);
    this.leaveHall(session);
  }

  /* ---------- 清理 / 重置 ---------- */
  cleanup() {
    const now = Date.now();
    const cycle = this.cycleNow();
    for (const [floor, inst] of Array.from(this.floors.entries())) {
      // p67：竞技场共享地图常驻，不参与周期重置与空层回收
      if (inst.mode === 'arena') continue;
      if (now >= inst.cycleEndsAt) {
        if (inst.players.size) inst.resetCycle(cycle);
        else this.dropFloor(inst);
        continue;
      }
      // p33：只剩 AI 的楼层（AI 自行上楼后真人未跟上）撤离 AI，避免常驻空转
      if (inst.players.size && !inst.hasHuman()) inst.removeBots();
      if (!inst.players.size && inst.emptySince && now - inst.emptySince >= this.emptyMs) {
        this.dropFloor(inst);
      }
    }
    for (const [pid, m] of Array.from(this.invites.entries())) {
      for (const [from, ts] of Array.from(m.entries())) {
        if (now - ts > 60000) m.delete(from);
      }
      if (!m.size) this.invites.delete(pid);
    }
  }
  dropFloor(inst) {
    if (this.floors.get(inst.key) === inst) this.floors.delete(inst.key);
    inst.destroy();
  }
  /* p38：队长带队跨层，队员跟随；不同层的队员也会被拉回队长所在层 */
  /* p44：把队员收拢到队长身后（优先正后方队列，其次斜后方与左右横排） */
  clusterBehind(leader, p) {
    if (!leader || !p || leader === p) return false;
    const f = leader.floor;
    if (!f || p.floor !== f) return false;
    const dir = leader.dir || 'down';
    const back = { down: [0, -1], up: [0, 1], left: [1, 0], right: [-1, 0] }[dir] || [0, -1];
    const side = { down: [1, 0], up: [1, 0], left: [0, 1], right: [0, 1] }[dir] || [1, 0];
    const offs = [];
    for (let i = 1; i <= 3; i++) {
      // 正后方 → 后方两翼 → 队长左右横排
      offs.push([back[0] * i, back[1] * i]);
      offs.push([back[0] * i + side[0], back[1] * i + side[1]]);
      offs.push([back[0] * i - side[0], back[1] * i - side[1]]);
      offs.push([side[0] * i, side[1] * i]);
      offs.push([-side[0] * i, -side[1] * i]);
    }
    const free = (x, y) => x >= 0 && y >= 0 && f.walkableCell(x, y) && !f.playerAt(x, y) && !f.monsterAt(x, y);
    for (const [dx, dy] of offs) {
      const x = leader.x + dx, y = leader.y + dy;
      if (!free(x, y)) continue;
      p.x = x; p.y = y; p.dir = dir;
      p.down = false; p.downUntil = 0;
      return true;
    }
    return false;
  }
  moveTeamToFloor(team, floor, mode, exceptPid) {
    if (!team) return;
    const target = this.ensureFloor(floor, mode);
    for (const pid of team.members) {
      if (pid === exceptPid) continue;
      const q = this.players.get(pid);
      if (!q) continue;
      if (q.bot) {
        if (q.floor !== target) this.moveBotWithTeam(q, floor, mode);
      } else if (q.ws && q.session && q.floor !== target) {
        this.enterFloor(q.session, floor, { mode: mode }, { followLeader: true, leaderPid: exceptPid });
      }
    }
    // p40：跨层完成后同步队伍状态，客户端立刻看到 AI 队友的新楼层
    this.broadcastTeam(team.id);
  }
  /* p38：AI 队友换层但保留队伍关系 */
  moveBotWithTeam(bot, floor, mode) {
    if (!bot) return;
    const target = this.ensureFloor(floor, mode);
    if (bot.floor === target) return;
    const old = bot.floor;
    this.battles.leave(bot.pid, 'teamMove');
    if (old) {
      old.players.delete(bot.pid);
      old.updatedAt = Date.now();
      if (!old.players.size) old.emptySince = Date.now();
      old.applyDifficulty(true);
      old.broadcastDiff();
    }
    bot.floor = null;
    target.players.set(bot.pid, bot);
    bot.floor = target;   // p40：同步 AI 的所在层，跟随/队伍状态判断都依赖它
    target.placeBot(bot);
    // p44：AI 队友也收拢到队长身后
    const bteam = bot.teamId ? this.teams.get(bot.teamId) : null;
    const blead = bteam ? this.players.get(bteam.leader) : null;
    if (blead && blead !== bot && blead.floor === target) this.clusterBehind(blead, bot);
    bot.hp = bot.hpMax;
    bot.down = false;
    bot.downUntil = 0;
    target.applyDifficulty(true);
    target.broadcastDiff();
    aiProfiles.save(bot.profId || bot.pid, { floor: floor, wallet: bot.wallet || 0 });
    this.notify();
  }
  /* p38：兜底拉回——队长在某层时，队员不能停留在别的层 */
  enforceTeamFloors() {
    const now = Date.now();
    if (now - (this.lastTeamPull || 0) < 1000) return;
    this.lastTeamPull = now;
    for (const team of this.teams.values()) {
      const lead = this.players.get(team.leader);
      if (!lead || !lead.floor) continue;
      // p46：洞窟是队伍私有实例，队员跟随由进入/退出流程负责
      if (lead.floor.cave) continue;
      for (const pid of team.members) {
        if (pid === lead.pid) continue;
        const q = this.players.get(pid);
        if (!q || !q.floor || q.floor === lead.floor) continue;
        if (q.bot) this.moveBotWithTeam(q, lead.floor.floor, lead.floor.mode);
        else if (q.ws && q.session) this.enterFloor(q.session, lead.floor.floor, { mode: lead.floor.mode }, { followLeader: true });
      }
    }
  }
  tick() {
    const now = Date.now();
    /* p49 hotfix：每个 tick 子步骤独立兜底，任何一层/一场异常都不能冻结全局战斗计时器 */
    try { this.enforceTeamFloors(); } catch (e) { console.error('[hall] enforceTeamFloors error', e && e.message); }
    /* p85：兜底巡检竞技场 AI 队伍归属（队长离线/离场后不会长期占用自由 AI） */
    try { this.sweepArenaBotTeams(); } catch (e) { console.error('[hall] sweepArenaBotTeams error', e && e.message); }
    /* p63：楼层排队兜底超时——到点主动释放票据并通知客户端，避免面板永远停在排队中 */
    try {
      for (const [qkey, q] of Array.from(this.queues.entries())) {
        for (const s of q.slice()) {
          if (!s || !s.queueAt) continue;
          if (now - s.queueAt < QUEUE_TTL_MS) continue;
          try { s.conn.send({ t: 'queueLeft', floor: s.queueFloor, timeout: true, msg: '排队超时，已释放排队票据' }); } catch (e2) {}
          this.cancelQueue(s, true);
        }
        if (!q.length) this.queues.delete(qkey);
      }
    } catch (e) { console.error('[hall] queue timeout error', e && e.message); }
    for (const inst of this.floors.values()) {
      try { inst.tick(now); } catch (e) { console.error('[hall] floor tick error ' + (inst.key || inst.floor), e && e.message); }
    }
    for (const cave of Array.from(this.caves.values())) {
      try {
        if (cave.players.size) cave.tick(now);
        else this.dropCave(cave);
      } catch (e) { console.error('[hall] cave tick error', e && e.message); }
    }
    /* p70：家园实例：有在线玩家才推进快照；超时未回来由 HomeManager 过期回收 */
    try { this.home.tick(now); } catch (e) { console.error('[hall] home tick error', e && e.message); }
    try { this.battles.tick(now); } catch (e) { console.error('[hall] battles tick error', e && e.message); }
    try { this.arena.tick(now); } catch (e) { console.error('[hall] arena tick error', e && e.message); }
    /* p98：5 秒低频巡检，清理团队战 / KOF / pkBusy 残留（QM_BATTLE_SWEEP=0 可关闭） */
    try { this.integrity.tick(now); } catch (e) { console.error('[hall] battle integrity tick error', e && e.message); }
    try { this.spectate.tick(now); } catch (e) { console.error('[hall] spectate tick error', e && e.message); }
    try { this.stalls.tick(now); } catch (e) { console.error('[hall] stalls tick error', e && e.message); }
    try { this.social.tick(now); } catch (e) { console.error('[hall] social tick error', e && e.message); }
    if (now - this.lastCleanup > 15000) {
      this.lastCleanup = now;
      try { this.cleanup(); } catch (e) { console.error('[hall] cleanup error', e && e.message); }
    }
  }
  /* p49 G1：真人击杀经验与升级。服务端权威，经验只增不减，满经验自动升级 */
  grantExp(p, amount) {
    if (!p || p.bot) return null;
    const res = leveling.grant(p.pid, amount);
    const up = res.up;
    p.level = res.level;
    p.exp = res.exp;
    // 升级后立刻按新等级重算属性，战斗/HUD/PvP 都读同一份
    if (up) {
      const prof = store.profile(p.pid);
      const ratio = p.hpMax > 0 ? p.hp / p.hpMax : 1;
      const calc = computeStats(prof.build || {}, p.hero, p.level);
      p.stats = calc.stats;
      p.hpMax = calc.stats.hpMax;
      p.hp = Math.max(1, Math.min(p.hpMax, Math.round(p.hpMax * ratio)));
      p.send({ t: 'statsAck', hero: p.hero, stats: p.stats });
    }
    p.send({
      t: 'levelState', level: p.level, exp: p.exp, need: res.need,
      gain: res.gain, up: res.up, totalExp: res.totalExp, maxLevel: res.maxLevel
    });
    if (up) {
      console.log('[level] ' + p.name + ' -> Lv.' + p.level + ' exp=' + p.exp + '/' + res.need);
      // 队伍内广播升级，方便队友看到成长反馈
      const team = p.teamId ? this.teams.get(p.teamId) : null;
      if (team) {
        for (const pid of team.members) {
          if (pid === p.pid) continue;
          const mate = this.players.get(pid);
          if (mate && mate.ws) mate.send({ t: 'notice', msg: p.name + ' 升到了 Lv.' + p.level, color: '#ffe0a0' });
        }
      }
    }
    return { level: p.level, exp: p.exp, need: res.need, gain: res.gain, up: up, totalExp: res.totalExp };
  }
  counts() {
    const out = {};
    /* p107：与大厅层列表、modeCounts 统一为「真人 + AI」展示口径 */
    for (const [key, inst] of this.floors) {
      const n = this.floorPopulation(inst.mode, inst.floor);
      if (n) out[key] = n;
    }
    return out;
  }
  queueCounts() {
    const out = {};
    for (const [key, q] of this.queues) if (q.length) out[key] = q.length;
    return out;
  }
  /* p107：展示口径——各层人数、竞技场 AI、总在线都计入 AI，供大厅/竞技场人数展示。
     只读，不参与匹配、排队与容量判定：真人名额仍由 humanCount()/cap 决定。 */
  aiOnlineCounts() {
    let floorAi = 0;
    for (const mode of ['click', 'turn']) {
      for (let f = 1; f <= 99; f++) {
        const inst = this.floors.get(mode + ':' + f);
        /* floorPopulation 与大厅层列表同一口径：已建楼层取实际人数，未建楼层取稳定 AI 数 */
        const pop = this.floorPopulation(mode, f);
        floorAi += Math.max(0, pop - (inst ? inst.humanCount() : 0));
      }
    }
    const arenaIds = new Set();
    for (const p of this.players.values()) if (p && p.bot && p.arenaAI) arenaIds.add(p.pid);
    /* 竞技场常驻 AI 视为一直在线（p44：固定出现在可挑战列表）；进入竞技场地图后按实际生成的 12 人计 */
    const arenaAi = arenaIds.size || ARENA_AI_TOTAL;
    return { floors: floorAi, arena: arenaAi, total: floorAi + arenaAi };
  }
  /* p107：大厅人数回包口径。realTotal/realHall 由调用方按真实连接统计；
     大厅候场把竞技场 AI 一并计入（竞技场属于大厅，但不占用任何楼层名额） */
  onlineCounts(realTotal, realHall) {
    const real = Math.max(0, Math.round(Number(realTotal) || 0));
    const hallReal = Math.min(real, Math.max(0, Math.round(Number(realHall) || 0)));
    const ai = this.aiOnlineCounts();
    return {
      real: real, realHall: hallReal, ai: ai, aiHall: ai.arena,
      total: real + ai.total,
      hall: hallReal + ai.arena
    };
  }
  /* p42：层列表展示真实可见人数（真人 + AI）。未创建的楼层按稳定随机 AI 数展示，
     进入楼层后生成同样数量的 AI，避免大厅全是 0/30。 */
  floorPopulation(mode, floor) {
    const inst = this.floors.get(mode + ':' + floor);
    const n = inst ? inst.players.size : 0;
    return Math.min(this.cap, Math.max(n, aiCountFor(mode, floor)));
  }
  modeCounts() {
    const modes = { click: { floors: {}, queues: {}, total: 0 }, turn: { floors: {}, queues: {}, total: 0 } };
    for (const mode of ['click', 'turn']) {
      for (let f = 1; f <= 99; f++) {
        const n = this.floorPopulation(mode, f);
        if (!n) continue;
        modes[mode].floors[f] = n;
        modes[mode].total += n;
      }
    }
    for (const [key, q] of this.queues) {
      if (!q.length) continue;
      const parts = key.split(':');
      const mode = modeOf(parts[0]), floor = parseInt(parts[1], 10) || 1;
      modes[mode].queues[floor] = q.length;
    }
    return modes;
  }
  stats() {
    let players = 0;
    for (const inst of this.floors.values()) players += inst.humanCount();
    return { mode: 'hall', floors: this.floors.size, players: players, teams: this.teams.size, cap: this.cap, modes: this.modeCounts(), respawn: respawnPolicy() };
  }
}

module.exports = { Hall, Floor, TEAM_MAX, LOCK_MS, PROTECT_MS, DROP_KEEP_MS, DEFAULT_CAP, respawnCalc, __respawnCalc, respawnPolicy, expNeed };
if (typeof global !== 'undefined') global.__respawnCalc = __respawnCalc;
