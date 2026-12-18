/* 联机 Phase B1：统一大厅 + 共享楼层实例
   - 大厅：所有楼层共享实例，每层上限 30 人，满员排队不拆线
   - 共享：怪物 / 宝箱 / 地面物品 / 楼梯 / 掉落袋全员共享
   - 组队：同层邀请，队伍锁定怪物、掉落 30 秒保护
   - 防刷：每层每周期首次击杀完整掉落、每日每层装备上限 5 件
   房间制（Room）仍保留，由 server.js 的 LEGACY_ROOMS 开关切换。 */
const G = require('./gamedata');
const store = require('./store');
const { computeStats, statsMismatch } = require('./heroes');
const { PASSIVES } = require('./room');
const { Social } = require('./social');
const { BattleManager } = require('./teambattle');

/* 装备词条覆盖的 Buff 种类由客户端 build 上报，服务端只接受白名单值 */
const BUFF_IDS = ['poison', 'stealth', 'shield'];
function affixBuffsOf(build) {
  const arr = build && Array.isArray(build.affixBuffs) ? build.affixBuffs : [];
  return arr.filter(x => BUFF_IDS.indexOf(x) >= 0);
}

const TEAM_MAX = 4;
const LOCK_MS = 12000;        // 怪物锁定：最后一次同队命中后 12 秒
const PROTECT_MS = 30000;     // 掉落袋队伍保护 30 秒
const DROP_KEEP_MS = 120000;  // 保护期结束后再保留 120 秒，到期销毁
const OFFLINE_GRACE_MS = 25000; // 掉线保留 25 秒，用于刷新回层
const DEFAULT_CAP = 30;
const CYCLE_MS = Math.max(60000, parseInt(process.env.QM_CYCLE_MS || '', 10) || 4 * 3600 * 1000);
const EMPTY_MS = Math.max(10000, parseInt(process.env.QM_EMPTY_MS || '', 10) || 5 * 60 * 1000);

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function rndInt(a, b) { a = Math.round(a); b = Math.round(b); if (b <= a) return a; return a + Math.floor(Math.random() * (b - a + 1)); }
function nowFloor(v) { return clamp(Math.round(Number(v) || 1), 1, 99); }
function fmtTime(ms) { return Math.max(0, Math.ceil(ms / 1000)); }

class Floor {
  constructor(hall, floor, cycle) {
    this.hall = hall;
    this.floor = floor;
    this.cycle = cycle;
    this.cap = hall.cap;
    this.layout = null;
    this.players = new Map();
    this.mons = new Map();
    this.items = new Map();
    this.drops = new Map();
    this.seq = 0;
    this.dropSeq = 0;
    this.stairsOpen = false;
    this.createdAt = Date.now();
    this.emptySince = Date.now();
    this.updatedAt = Date.now();
    this.buildRuntime();
  }
  get cycleEndsAt() { return (this.cycle + 1) * this.hall.cycleMs; }
  buildRuntime() {
    this.seed = G.hashSeed('hall:floor:' + this.floor + ':cycle:' + this.cycle);
    this.layout = G.buildFloor(this.floor, this.seed);
    this.mons = new Map();
    this.items = new Map();
    this.drops = new Map();
    this.stairsOpen = false;
    for (const e of (this.layout.entities || [])) {
      if (e.kind === 'monster') {
        this.mons.set(e.id, {
          id: e.id, mon: e.mon, x: e.x, y: e.y,
          hp: e.mon.maxHp, maxHp: e.mon.maxHp, dead: false,
          base: {
            hp: e.mon.maxHp,
            atkMin: e.mon.stats.atkMin, atkMax: e.mon.stats.atkMax,
            defMin: e.mon.stats.defMin, defMax: e.mon.stats.defMax
          },
          damage: {}, lastHitBy: null, lastHitAt: 0, lastAttackAt: 0,
          lock: null
        });
      } else {
        this.items.set(e.id, { def: e, taken: false });
      }
    }
    this.applyDifficulty(false);
    this.stairsOpen = this.aliveMonsters().length === 0;
  }
  /* p26：联机难度 = 层数基数 × 人数系数。
     层数越高基础倍率越大；每多 1 人同时抬高生命与攻击，单人无法按同档装备硬清。
     人数系数最多按 8 人计，避免 30 人同层把数值拉爆。 */
  diffMuls() {
    const n = Math.min(Math.max(1, this.players.size), 8);
    /* p30：低层单人（n=1、≤30 层）攻击下限。
       按该玩家同档防御与生命反推：单次净伤≈3.5% 最大生命，
       清一层（约 30 次受击）会明显掉血甚至倒地；两人及以上不启用。 */
    let atkFloor = 0;
    if (n === 1 && this.floor <= 30) {
      const p = this.players.values().next().value;
      if (p && p.stats) {
        const def = ((Number(p.stats.defMin) || 0) + (Number(p.stats.defMax) || 0)) / 2;
        const hp = Number(p.hpMax) || Number(p.stats.hpMax) || 0;
        atkFloor = Math.max(1, Math.round(def + hp * 0.035));
      }
    }
    return {
      n: n,
      hp: Math.round((1.6 + this.floor * 0.014) * (1 + 0.32 * (n - 1)) * 100) / 100,
      atk: Math.round((1.25 + this.floor * 0.005) * (1 + 0.22 * (n - 1)) * 100) / 100,
      atkFloor: atkFloor
    };
  }
  applyDifficulty(keepRatio) {
    const mul = this.diffMuls();
    const floorAtk = Math.max(0, Math.round(mul.atkFloor || 0));
    if (this.layout) this.layout.diff = { hp: mul.hp, atk: mul.atk, atkFloor: floorAtk, players: mul.n, floor: this.floor };
    for (const m of this.mons.values()) {
      if (!m.base) continue;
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
  addPlayer(p) {
    if (this.players.size >= this.cap) return false;
    p.floor = this;
    this.players.set(p.pid, p);
    this.placePlayer(p);
    this.emptySince = 0;
    this.updatedAt = Date.now();
    // p26：人数变化立即重算整层难度（保留已受伤怪物的血量比例）
    this.applyDifficulty(true);
    this.broadcastDiff();
    return true;
  }
  reattach(p) {
    p.floor = this;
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
    // p26：人数减少同步下调难度（保留已受伤怪物的血量比例）
    this.applyDifficulty(true);
    this.broadcastDiff();
    this.broadcast({ t: 'peerLeft', pid: p.pid, name: p.name, reason: reason || 'left' }, pid);
    // Phase C：离层/掉线时退出回合制战斗（其余队友继续，掉线由 AI 托管）
    this.hall.battles.leave(p.pid, reason || 'leave');
    if (!keepTeam) this.hall.leaveTeam(p, true);
    // B2：离层/掉线立即解锁交易并通知另一方
    this.hall.social.onPlayerGone(pid, reason === 'timeout' ? 'offline' : 'leave');
    this.hall.promoteQueue(this.floor);
    this.hall.notify();
    return p;
  }
  broadcast(obj, exceptPid) {
    for (const p of this.players.values()) {
      if (exceptPid && p.pid === exceptPid) continue;
      p.send(obj);
    }
  }
  playerPublic(p) {
    return {
      pid: p.pid, name: p.name, hero: p.hero, host: false, team: p.teamId || null,
      hp: Math.round(p.hp), hpMax: Math.round(p.hpMax), down: !!p.down, battle: !!p.battleId,
      x: p.x, y: p.y, dir: p.dir, maxFloor: p.maxFloor || 1
    };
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
  placePlayer(p) {
    const base = this.layout.stairDown || this.layout.stairUp || { x: 1, y: 1 };
    const free = (x, y) => this.walkableCell(x, y) && !this.playerAt(x, y) && !this.monsterAt(x, y);
    let cell = null;
    if (free(base.x, base.y)) cell = { x: base.x, y: base.y };
    for (let r = 1; r <= 10 && !cell; r++) {
      for (let dy = -r; dy <= r && !cell; dy++) {
        for (let dx = -r; dx <= r && !cell; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const x = base.x + dx, y = base.y + dy;
          if (free(x, y)) cell = { x, y };
        }
      }
    }
    if (!cell) {
      let bd = 1e9;
      for (let y = 1; y < this.layout.rows - 1; y++) {
        for (let x = 1; x < this.layout.cols - 1; x++) {
          if (!free(x, y)) continue;
          const d = Math.abs(x - base.x) + Math.abs(y - base.y);
          if (d < bd) { bd = d; cell = { x, y }; }
        }
      }
    }
    if (!cell) cell = { x: base.x, y: base.y };
    p.x = cell.x; p.y = cell.y; p.dir = 'down';
    p.down = false; p.downUntil = 0;
    if (!(p.hp > 0)) p.hp = p.hpMax;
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
    p.send({
      t: 'layout', layout: this.layout, you: { x: p.x, y: p.y }, floor: this.floor,
      drops: this.publicDrops(), taken: taken, dead: dead
    });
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
    if (p.battleId) return this.correct(p);
    x = Math.round(x); y = Math.round(y);
    if (!(Math.abs(x - p.x) + Math.abs(y - p.y) === 1)) return this.correct(p);
    if (!this.walkableCell(x, y)) return this.correct(p);
    const other = this.playerAt(x, y);
    if (other && other.pid !== pid) return this.correct(p);
    if (this.monsterAt(x, y)) return this.correct(p);
    p.dir = x > p.x ? 'right' : x < p.x ? 'left' : (y > p.y ? 'down' : 'up');
    p.x = x; p.y = y;
    this.updatedAt = Date.now();
    // 走到静态物品 / 掉落袋上：尝试结算（保护期内只有队伍可拾）
    const it = this.itemAt(x, y);
    if (it) this.take(pid, it.def.id, { silent: true });
    const d = this.dropAt(x, y);
    if (d) this.take(pid, d.id, { silent: true });
    this.checkStairsOpen();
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
    it.taken = true;
    let items = [];
    if (it.def.kind === 'chest') {
      const r = G.rollChest(it.def.level);
      items.push({ kind: 'gold', count: r.gold });
      if (r.diamond) items.push({ kind: 'diamond', count: r.diamond });
      r.potions.forEach(x => items.push({ kind: 'potion', id: x.id, count: x.count }));
      r.keys.forEach(x => items.push({ kind: 'key', id: x.id, count: x.count }));
      r.equips.forEach(t => items.push({ kind: 'equip', tplId: t }));
      store.addLedger({ ts: Date.now(), floor: this.floor, source: 'chest', itemId: id, owner: p.pid, items, mode: 'hall' });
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
    if (drop.protectUntil > Date.now() && drop.team !== key) {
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
  /* 发放物品：每日每层装备上限 5 件，溢出折算金币 */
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
    if (out.length) p.send({ t: 'loot', from: source, items: out });
    return out;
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
    const st = p.stats || computeStats({ hero: p.hero }).stats;
    const interval = clamp(1000 / Math.max(0.6, st.spd / 6), 260, 1500);
    if (now - p.lastAttack < interval * 0.92) return;
    p.lastAttack = now;
    const passive = PASSIVES[p.hero] || PASSIVES.sheng;
    let atkMul = 1;
    if (passive.lowHpAtk && p.hp / p.hpMax < 0.4) atkMul *= passive.lowHpAtk;
    let dmg = rndInt(st.atkMin * atkMul, st.atkMax * atkMul) - rndInt(m.mon.stats.defMin, m.mon.stats.defMax);
    dmg = Math.max(0, dmg);
    let crit = false;
    if (Math.random() * 100 < st.crit) { crit = true; dmg *= passive.critMul || 2; }
    let luck = 'none';
    const diff = Math.round(st.luk - (m.mon.stats.luk || 0));
    if (diff > 0 && Math.random() * 100 < diff) { luck = 'up'; dmg *= 2; }
    else if (diff < 0 && Math.random() * 100 < -diff) { luck = 'heal'; dmg = 0; }
    dmg = Math.round(dmg);
    m.hp = Math.max(0, m.hp - dmg);
    m.damage[pid] = (m.damage[pid] || 0) + dmg;
    m.lastHitBy = pid;
    m.lastHitAt = now;
    this.broadcast({ t: 'hit', kind: 'monster', target: m.id, by: pid, dmg, crit, luck, hp: m.hp, maxHp: m.maxHp, x: m.x, y: m.y });
    if (m.hp <= 0) this.killMonster(m, pid);
  }
  killMonster(m, killerPid) {
    m.dead = true;
    m.lock = null;
    const entries = Object.entries(m.damage).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]);
    const killer = this.players.get(killerPid) || this.players.get(entries.length ? entries[0][0] : '');
    const key = killer ? this.hall.teamKey(killer) : ('solo:' + killerPid);
    // 防刷：每玩家每层每周期首次击杀才有完整掉落，后续只掉金币
    const first = store.markFirstKill(killerPid, this.floor, this.cycle);
    const roller = G.rollMonsterDrop(m.mon, this.floor);
    const items = [];
    const gold = Math.round(roller.gold || 0);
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
      drops: items, first: first, dropId: drop ? drop.id : null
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
      p.downUntil = Date.now() + 8000;
      p.hp = 0;
      p.lastAttack = 0;
      this.broadcast({ t: 'down', pid: p.pid, by: mon.id, name: mon.mon.name });
    } else {
      this.broadcast({ t: 'hitP', pid: p.pid, dmg, hp: Math.round(p.hp), hpMax: Math.round(p.hpMax), by: mon.id, x: mon.x, y: mon.y, crit: !!crit });
    }
  }
  monsterTick(now) {
    for (const m of this.mons.values()) {
      if (m.dead) continue;
      // 正在回合制战斗中的魔物由战斗模块结算，不再对地图玩家出手
      if (m.inBattle) continue;
      if (m.lock && m.lock.until <= now && !this.teamAliveOnFloor(m.lock.team)) m.lock = null;
      const adj = [];
      for (const p of this.players.values()) {
        if (p.down || p.hp <= 0 || p.battleId) continue;
        if (Math.abs(p.x - m.x) <= 1 && Math.abs(p.y - m.y) <= 1) adj.push(p);
      }
      if (!adj.length) continue;
      const interval = clamp(1000 / Math.max(0.6, (m.mon.stats.spd || 6) / 6), 420, 1800);
      if (now - m.lastAttackAt < interval) continue;
      m.lastAttackAt = now;
      const target = adj[rndInt(0, adj.length - 1)];
      const st = target.stats || computeStats({ hero: target.hero }).stats;
      let dmg = rndInt(m.mon.stats.atkMin, m.mon.stats.atkMax) - rndInt(st.defMin, st.defMax);
      dmg = Math.max(0, dmg);
      let crit = false;
      if (Math.random() * 100 < (m.mon.stats.crit || 0)) { crit = true; dmg *= 2; }
      this.hurtPlayer(target, m, Math.max(1, Math.round(dmg)), crit);
      this.broadcast({ t: 'strike', id: m.id, pid: target.pid }, target.pid);
    }
  }
  reviveTick(now) {
    for (const p of this.players.values()) {
      if (p.down && now >= p.downUntil) {
        p.down = false;
        p.hp = Math.max(1, Math.round(p.hpMax * 0.5));
        p.guardUsed = false;
        this.broadcast({ t: 'revive', pid: p.pid, hp: Math.round(p.hp), hpMax: Math.round(p.hpMax) });
      }
    }
  }
  checkStairsOpen() {
    const open = this.aliveMonsters().length === 0;
    if (open && !this.stairsOpen) {
      this.stairsOpen = true;
      this.broadcast({ t: 'stairsOpen', floor: this.floor });
    }
  }

  /* ---------- 楼层切换 ---------- */
  stairs(pid) {
    const p = this.players.get(pid);
    if (!p) return;
    if (p.battleId) return p.send({ t: 'notice', msg: '战斗中无法上楼，先结束战斗' });
    if (p.down) return p.send({ t: 'notice', msg: '倒地中无法上楼' });
    if (!this.stairsOpen || this.aliveMonsters().length > 0) {
      return p.send({ t: 'notice', msg: '本层还有 ' + this.aliveMonsters().length + ' 只魔物未清，石阶尚未显现' });
    }
    if (this.floor >= 99) return p.send({ t: 'notice', msg: '塔顶决战仅支持单机，联机最高到第 99 层' });
    this.hall.enterFloor(p.session, this.floor + 1, null, { switchFloor: true });
  }

  snapshot() {
    this.seq++;
    return {
      t: 'snap', seq: this.seq, ts: Date.now(), floor: this.floor,
      players: [...this.players.values()].map(p => this.playerPublic(p)),
      mons: [...this.mons.values()].map(m => ({
        id: m.id, x: m.x, y: m.y, hp: m.hp, maxHp: m.maxHp, dead: m.dead,
        below: m.hp / m.maxHp <= 0.25, dmg: m.damage, inBattle: !!m.inBattle,
        lock: m.lock ? m.lock.team : null, lockUntil: m.lock ? m.lock.until : 0
      })),
      drops: this.publicDrops(),
      stairs: { open: this.stairsOpen, votes: [], need: 1 },
      diff: this.diffMuls()
    };
  }
  tick(now) {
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
    this.reviveTick(now);
    this.monsterTick(now);
    // 掉落袋：保护期结束再保留 120 秒，到期广播移除，避免无限堆积
    for (const d of Array.from(this.drops.values())) {
      if (now >= d.expiresAt) {
        this.drops.delete(d.id);
        this.broadcast({ t: 'dropGone', id: d.id });
      }
    }
    this.broadcast(this.snapshot());
  }
  destroy() {
    this.hall.battles.leaveAllOnFloor(this);
    this.players.clear();
    this.mons.clear();
    this.items.clear();
    this.drops.clear();
  }
}

class Hall {
  constructor(opts) {
    opts = opts || {};
    this.cap = Math.max(1, parseInt(opts.cap || process.env.QM_FLOOR_CAP || '', 10) || DEFAULT_CAP);
    this.cycleMs = opts.cycleMs || CYCLE_MS;
    this.emptyMs = opts.emptyMs || EMPTY_MS;
    this.floors = new Map();
    this.players = new Map();
    this.teams = new Map();
    this.invites = new Map();     // 目标 pid -> Map(邀请者 pid -> ts)
    this.queues = new Map();      // 楼层 -> 会话数组
    this.teamSeq = 0;
    this.notify = opts.notify || function () {};
    this.lastCleanup = 0;
    // B2：资料卡 / 交易 / 聊天
    this.social = new Social(this);
    // Phase C：回合制组队战斗
    this.battles = new BattleManager(this);
  }
  cycleNow() { return Math.floor(Date.now() / this.cycleMs); }
  cycleEndsAt() { return (this.cycleNow() + 1) * this.cycleMs; }

  makePlayer(session, msg) {
    msg = msg || {};
    const build = msg.build || session.build || {};
    const calc = computeStats(build, msg.hero || session.hero);
    const p = {
      pid: session.pid,
      name: String(msg.name || session.name || ('游侠' + String(session.pid).slice(-3))).slice(0, 12),
      hero: calc.hero,
      maxFloor: Math.max(1, Math.min(100, Math.round(Number(msg.maxFloor) || session.maxFloor || 1))),
      stats: calc.stats,
      // p26：战技加成（战力 + 装配的伤害战技倍率）随单人存档一起带入联机
      skill: G.skillBuild(build.skills),
      hp: 0, hpMax: calc.stats.hpMax, x: -1, y: -1, dir: 'down',
      down: false, downUntil: 0, lastAttack: 0, guardUsed: false,
      teamId: null, session: session, ws: session.conn, offlineSince: 0,
      affixBuffs: affixBuffsOf(build),
      procBonusByBuff: calc.stats.procBonusByBuff || {},
      floor: null, lastProtectNotice: 0, offlineTimer: null,
      send(obj) { if (this.ws) this.ws.send(obj); }
    };
    const hp = Number(msg.hp);
    p.hp = Number.isFinite(hp) && hp > 0 ? Math.min(p.hpMax, hp) : p.hpMax;
    if (msg.card) p.card = msg.card;
    if (statsMismatch(msg.stats, p.stats)) p.send({ t: 'notice', msg: '属性与服务端模板不符，已按角色与装备重新核算' });
    p.send({ t: 'statsAck', hero: p.hero, stats: p.stats });
    this.players.set(p.pid, p);
    this.social.syncInv(p.pid, msg.card);
    return p;
  }
  reattachPlayer(p, session, msg) {
    msg = msg || {};
    if (msg.build) {
      const calc = computeStats(msg.build, msg.hero || p.hero);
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
    if (msg.card) p.card = msg.card;
    this.social.syncInv(p.pid, msg.card);
    if (p.offlineTimer) { clearTimeout(p.offlineTimer); p.offlineTimer = null; }
    this.players.set(p.pid, p);
    return p;
  }

  /* ---------- 进层 / 离层 ---------- */
  enterFloor(session, floor, msg, opts) {
    opts = opts || {};
    if (!session || !session.pid) return;
    const raw = Math.round(Number(floor) || 1);
    if (raw > 99) {
      session.conn.send({ t: 'notice', msg: '第 100 层为最终 BOSS，仅支持单机' });
      return;
    }
    floor = nowFloor(raw);
    this.cancelQueue(session, true);
    let p = this.players.get(session.pid);
    if (session.floorRef) this.detach(session);
    let inst = this.floors.get(floor);
    if (inst && Date.now() >= inst.cycleEndsAt) {
      if (inst.players.size) inst.resetCycle(this.cycleNow());
      else this.dropFloor(inst);
      inst = this.floors.get(floor);
    }
    if (!inst) {
      inst = new Floor(this, floor, this.cycleNow());
      this.floors.set(floor, inst);
    }
    if (!inst.players.has(session.pid) && inst.players.size >= this.cap) {
      this.queueFor(session, floor);
      return;
    }
    if (!p) p = this.makePlayer(session, msg || {});
    else p = this.reattachPlayer(p, session, msg || {});
    p.teamId = p.teamId || null;
    if (inst.players.has(p.pid)) inst.reattach(p);
    else inst.addPlayer(p);
    p.session = session;
    p.ws = session.conn;
    session.floorRef = inst;
    session.floorNum = floor;
    session.inHall = false;
    store.raiseMaxFloor(p.pid, Math.max(floor, p.maxFloor));
    inst.sendLayout(p);
    // Phase C：重连回到战斗中的队伍，补发回合制战斗状态
    this.battles.onOnline(p);
    this.notify();
    this.broadcastTeam(p.teamId);
    this.broadcastQueueAll();
  }
  detach(session) {
    const inst = session.floorRef;
    const p = this.players.get(session.pid);
    session.floorRef = null;
    if (inst) inst.removePlayer(session.pid, 'switch', true);
    if (p) { p.floor = null; p.floorNum = 0; }
  }
  leaveFloor(session) {
    if (!session || !session.pid) return;
    this.cancelQueue(session, true);
    const inst = session.floorRef;
    const p = this.players.get(session.pid);
    session.floorRef = null;
    session.floorNum = 0;
    if (inst) inst.removePlayer(session.pid, 'leave', true);
    if (p) { p.floor = null; }
    session.inHall = true;
    session.conn.send({ t: 'floorLeft' });
    this.notify();
    if (p) this.broadcastTeam(p.teamId);
    this.broadcastQueueAll();
  }
  leaveHall(session) {
    if (!session || !session.pid) return;
    this.cancelQueue(session, true);
    this.battles.leave(session.pid, 'leave');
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
  }

  /* ---------- 排队 ---------- */
  queueFor(session, floor) {
    let q = this.queues.get(floor);
    if (!q) { q = []; this.queues.set(floor, q); }
    if (q.indexOf(session) < 0) q.push(session);
    session.queueFloor = floor;
    session.inHall = true;
    session.conn.send({ t: 'queued', floor: floor, pos: q.indexOf(session) + 1, cap: this.cap, total: q.length });
    this.notify();
    this.broadcastQueueAll();
  }
  cancelQueue(session, silent) {
    const f = session.queueFloor;
    if (!f) return;
    const q = this.queues.get(f);
    if (q) {
      const i = q.indexOf(session);
      if (i >= 0) q.splice(i, 1);
      if (!q.length) this.queues.delete(f);
    }
    session.queueFloor = 0;
    if (!silent) session.conn.send({ t: 'queueLeft', floor: f });
    this.notify();
  }
  promoteQueue(floor) {
    const q = this.queues.get(floor);
    if (!q || !q.length) return;
    const inst = this.floors.get(floor);
    if (!inst) return;
    while (q.length && inst.players.size < this.cap) {
      const s = q.shift();
      if (!s || !s.pid) continue;
      s.queueFloor = 0;
      this.enterFloor(s, floor, null, { fromQueue: true });
    }
    if (!q.length) this.queues.delete(floor);
    this.broadcastQueueAll();
  }
  broadcastQueueAll() {
    for (const q of this.queues.values()) {
      q.forEach((s, i) => {
        if (s && s.conn) s.conn.send({ t: 'queued', floor: s.queueFloor, pos: i + 1, cap: this.cap, total: q.length });
      });
    }
  }

  /* ---------- 队伍 ---------- */
  teamKey(p) { return p.teamId || ('solo:' + p.pid); }
  playerOf(pid) { return this.players.get(pid); }
  teamState(team) {
    const members = [];
    for (const pid of team.members) {
      const p = this.players.get(pid);
      if (!p) continue;
      members.push({
        pid: p.pid, name: p.name, hero: p.hero, leader: p.pid === team.leader,
        floor: p.floor ? p.floor.floor : 0, hp: Math.round(p.hp), hpMax: Math.round(p.hpMax),
        down: !!p.down, online: !!p.ws
      });
    }
    return { id: team.id, leader: team.leader, members: members };
  }
  broadcastTeam(teamId) {
    if (!teamId) return;
    const team = this.teams.get(teamId);
    if (!team) return;
    const state = this.teamState(team);
    for (const pid of team.members) {
      const p = this.players.get(pid);
      if (p) p.send({ t: 'team', team: state });
    }
  }
  invite(session, targetPid) {
    const from = this.players.get(session.pid);
    const to = this.players.get(targetPid);
    if (!from) return;
    if (!to) return from.send({ t: 'notice', msg: '该玩家已离开' });
    if (to.pid === from.pid) return;
    // B2-02：屏蔽关系下服务端直接拒绝组队邀请，不能只靠客户端拦截
    if (this.social && this.social.isBlocked(from.pid, to.pid)) {
      return from.send({ t: 'teamInviteResult', ok: false, name: to.name, pid: to.pid });
    }
    if (!from.floor || !to.floor || from.floor.floor !== to.floor.floor) {
      return from.send({ t: 'notice', msg: '只能邀请同一层的玩家' });
    }
    if (to.teamId === from.teamId && from.teamId) return from.send({ t: 'notice', msg: '对方已在你的队伍中' });
    if (to.teamId) return from.send({ t: 'notice', msg: '对方已有队伍' });
    if (from.teamId) {
      const t = this.teams.get(from.teamId);
      if (!t) return;
      if (t.leader !== from.pid) return from.send({ t: 'notice', msg: '只有队长可以邀请' });
      if (t.members.size >= TEAM_MAX) return from.send({ t: 'notice', msg: '队伍已满（' + TEAM_MAX + ' 人）' });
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
    m.delete(fromPid);
    if (to.teamId) return session.conn.send({ t: 'notice', msg: '你已有队伍' });
    let team = from.teamId ? this.teams.get(from.teamId) : null;
    if (!team) {
      team = { id: 'T' + (++this.teamSeq), leader: from.pid, members: new Set([from.pid]), createdAt: Date.now() };
      this.teams.set(team.id, team);
      from.teamId = team.id;
    }
    if (team.leader !== from.pid) return session.conn.send({ t: 'notice', msg: '只有队长可以邀请' });
    if (team.members.size >= TEAM_MAX) return session.conn.send({ t: 'notice', msg: '队伍已满' });
    team.members.add(to.pid);
    to.teamId = team.id;
    this.broadcastTeam(team.id);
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
  leaveTeam(p, silent) {
    if (!p || !p.teamId) return;
    const team = this.teams.get(p.teamId);
    p.teamId = null;
    if (!team) return;
    team.members.delete(p.pid);
    if (!team.members.size) {
      this.teams.delete(team.id);
      if (!silent) p.send({ t: 'team', team: null });
      return;
    }
    if (team.leader === p.pid) team.leader = team.members.values().next().value;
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
    // Phase C：战斗中掉线交由 AI 托管，重连后恢复手动
    this.battles.onOffline(session.pid);
    const inst = session.floorRef || p.floor;
    if (inst) {
      p.ws = null;
      p.offlineSince = Date.now();
      this.notify();
      if (p.offlineTimer) clearTimeout(p.offlineTimer);
      p.offlineTimer = setTimeout(() => {
        p.offlineTimer = null;
        if (p.ws) return;
        const cur = p.floor;
        if (cur) cur.removePlayer(p.pid, 'timeout', false);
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
      if (now >= inst.cycleEndsAt) {
        if (inst.players.size) inst.resetCycle(cycle);
        else this.dropFloor(inst);
        continue;
      }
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
    if (this.floors.get(inst.floor) === inst) this.floors.delete(inst.floor);
    inst.destroy();
  }
  tick() {
    const now = Date.now();
    for (const inst of this.floors.values()) inst.tick(now);
    this.battles.tick(now);
    this.social.tick(now);
    if (now - this.lastCleanup > 15000) {
      this.lastCleanup = now;
      this.cleanup();
    }
  }
  counts() {
    const out = {};
    for (const [floor, inst] of this.floors) if (inst.players.size) out[floor] = inst.players.size;
    return out;
  }
  queueCounts() {
    const out = {};
    for (const [floor, q] of this.queues) if (q.length) out[floor] = q.length;
    return out;
  }
  stats() {
    let players = 0;
    for (const inst of this.floors.values()) players += inst.players.size;
    return { mode: 'hall', floors: this.floors.size, players: players, teams: this.teams.size, cap: this.cap };
  }
}

module.exports = { Hall, Floor, TEAM_MAX, LOCK_MS, PROTECT_MS, DROP_KEEP_MS, DEFAULT_CAP };
