/* 房间：内存态权威逻辑（移动 / 战斗 / 掉落归属 / 上楼 / 快照） */
const G = require('./gamedata');
const store = require('./store');
const { computeStats } = require('./heroes');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_PLAYERS = 2;
const TICK_MS = 100;          // 10Hz 快照
const DOWN_MS = 8000;         // 倒地自动复活时间
const REVIVE_RATE = 0.5;      // 复活血量比例

const PASSIVES = {
  sheng: { id: 'blade', lowHpAtk: 1.25 },
  jin: { id: 'ember', critMul: 2.8 },
  wu: { id: 'soul', killHeal: 0.06 },
  li: { id: 'guard', reduce: 0.12, firstHitReduce: 0.4 }
};

function makeCode(used) {
  for (let tries = 0; tries < 200; tries++) {
    let s = '';
    for (let i = 0; i < 4; i++) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    if (!used || !used.has(s)) return s;
  }
  return 'A' + Date.now().toString(36).slice(-3).toUpperCase();
}
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function rndInt(a, b) { a = Math.round(a); b = Math.round(b); if (b <= a) return a; return a + Math.floor(Math.random() * (b - a + 1)); }
function sanitizeStats(s) {
  s = s || {};
  const num = (v, a, b, d) => (Number.isFinite(+v) ? clamp(+v, a, b) : d);
  const hpMax = num(s.hpMax, 1, 5000000, 520);
  return {
    hpMax,
    atkMin: num(s.atkMin, 1, 500000, 22),
    atkMax: num(s.atkMax, 2, 500000, 33),
    defMin: num(s.defMin, 0, 500000, 8),
    defMax: num(s.defMax, 0, 500000, 13),
    spd: num(s.spd, 0, 40, 7),
    crit: num(s.crit, 0, 90, 3),
    luk: num(s.luk, 0, 40, 0)
  };
}
function playerPublic(p) {
  return {
    pid: p.pid, name: p.name, hero: p.hero, host: !!p.host,
    hp: Math.round(p.hp), hpMax: Math.round(p.hpMax), down: !!p.down,
    x: p.x, y: p.y, dir: p.dir, maxFloor: p.maxFloor || 1
  };
}

class Room {
  constructor(code, host) {
    this.code = code;
    this.hostPid = host.pid;
    this.players = new Map();
    this.state = 'lobby';
    this.floor = 1;
    this.seed = 0;
    this.layout = null;
    this.mons = new Map();
    this.items = new Map();
    this.stairsVote = null;
    this.stairsOpen = false;
    this.seq = 0;
    this.createdAt = Date.now();
    this.updatedAt = Date.now();
    this.timer = null;
    this.emptySince = 0;
    this.addPlayer(host);
  }

  /* ---------- 成员 ---------- */
  addPlayer(p) {
    if (this.players.size >= MAX_PLAYERS) return { ok: false, msg: '房间已满（2 人）' };
    p.room = this;
    p.host = this.players.size === 0;
    if (p.host) this.hostPid = p.pid;
    this.players.set(p.pid, p);
    this.updatedAt = Date.now();
    return { ok: true };
  }
  removePlayer(pid, reason) {
    const p = this.players.get(pid);
    if (!p) return;
    this.players.delete(pid);
    if (this.hostPid === pid) {
      const next = this.players.values().next().value;
      this.hostPid = next ? next.pid : null;
      this.players.forEach(x => { x.host = x.pid === this.hostPid; });
    }
    if (this.players.size === 0) this.emptySince = Date.now();
    this.updatedAt = Date.now();
    // 通知留在房间里的队友：清理 HUD 与画面中的队友
    this.broadcast({ t: 'peerLeft', pid: p.pid, name: p.name, reason: reason || 'left' }, pid);
    this.broadcast({ t: 'room', room: this.publicState() });
    this.persist();
  }
  broadcast(obj, exceptPid) {
    for (const p of this.players.values()) {
      if (exceptPid && p.pid === exceptPid) continue;
      p.send(obj);
    }
  }
  publicState() {
    return {
      code: this.code, state: this.state, floor: this.floor, hostPid: this.hostPid,
      players: [...this.players.values()].map(playerPublic),
      floorDone: this.state === 'playing' ? this.aliveMonsters().length === 0 : false,
      stairsVote: this.stairsVote ? { by: this.stairsVote.by, votes: [...this.stairsVote.votes], need: this.players.size } : null
    };
  }
  persist() {
    store.saveRoom({
      code: this.code, state: this.state, floor: this.floor, hostPid: this.hostPid,
      layoutHash: this.layout ? this.layout.layoutHash : null,
      players: [...this.players.values()].map(p => ({ pid: p.pid, name: p.name, hero: p.hero, maxFloor: p.maxFloor, hp: Math.round(p.hp), floor: this.floor })),
      updatedAt: Date.now()
    });
  }

  /* ---------- 开局 ---------- */
  start(floor) {
    this.state = 'playing';
    this.floor = clamp(Math.round(floor) || 1, 1, 99);
    this.seed = G.hashSeed(this.code + ':' + this.floor);
    this.buildRuntime();
    this.placePlayers();
    this.broadcast({ t: 'room', room: this.publicState() });
    this.broadcastLayout();
    this.ensureTimer();
    this.persist();
    return { ok: true };
  }
  buildRuntime() {
    this.layout = G.buildFloor(this.floor, this.seed);
    this.mons = new Map();
    this.items = new Map();
    this.stairsVote = null;
    this.stairsOpen = false;
    for (const e of this.layout.entities) {
      if (e.kind === 'monster') {
        this.mons.set(e.id, {
          id: e.id, mon: e.mon, x: e.x, y: e.y,
          hp: e.mon.maxHp, maxHp: e.mon.maxHp, dead: false,
          damage: {}, lastHitBy: null, lastHitAt: 0, lastAttackAt: 0
        });
      } else {
        this.items.set(e.id, { def: e, taken: false });
      }
    }
    if (this.layout.stairUp) this.stairsOpen = this.aliveMonsters().length === 0;
  }
  placePlayers() {
    const list = [...this.players.values()];
    const base = this.layout.stairDown || { x: 1, y: 1 };
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      let cell = null;
      if (i === 0 && this.walkableCell(base.x, base.y)) cell = { x: base.x, y: base.y };
      for (let r = 1; r <= 6 && !cell; r++) {
        for (let dy = -r; dy <= r && !cell; dy++) {
          for (let dx = -r; dx <= r && !cell; dx++) {
            const x = base.x + dx, y = base.y + dy;
            if (!this.walkableCell(x, y)) continue;
            if (this.playerAt(x, y)) continue;
            if (this.monsterAt(x, y)) continue;
            cell = { x, y };
          }
        }
      }
      if (!cell) cell = { x: base.x, y: base.y };
      p.x = cell.x; p.y = cell.y; p.dir = 'down';
      p.down = false; p.downUntil = 0;
      p.hp = p.hpMax;
    }
  }
  broadcastLayout() {
    if (!this.layout) return;
    for (const p of this.players.values()) {
      if (!p.stats) continue;
      p.send({ t: 'layout', layout: this.layout, you: { x: p.x, y: p.y } });
    }
  }
  sendLayout(p) {
    if (!this.layout) return;
    p.send({ t: 'layout', layout: this.layout, you: { x: p.x, y: p.y } });
  }

  /* ---------- 地图工具 ---------- */
  charAt(x, y) {
    if (x < 0 || y < 0 || x >= this.layout.cols || y >= this.layout.rows) return '#';
    return this.layout.tiles[y][x];
  }
  walkableCell(x, y) {
    return G.walkableChar(this.charAt(x, y));
  }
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

  /* ---------- 移动 ---------- */
  step(pid, x, y) {
    const p = this.players.get(pid);
    if (!p || this.state !== 'playing') return;
    if (p.down) return this.correct(p);
    x = Math.round(x); y = Math.round(y);
    if (!(Math.abs(x - p.x) + Math.abs(y - p.y) === 1)) return this.correct(p);
    if (!this.walkableCell(x, y)) return this.correct(p);
    const other = this.playerAt(x, y);
    if (other && other.pid !== pid) return this.correct(p);
    if (this.monsterAt(x, y)) return this.correct(p);
    p.dir = x > p.x ? 'right' : x < p.x ? 'left' : (y > p.y ? 'down' : 'up');
    p.x = x; p.y = y;
    this.updatedAt = Date.now();
    // 踩到物品：服务端立即结算归属（先到先得）
    const it = this.itemAt(x, y);
    if (it) this.take(pid, it.def.id);
    this.checkStairsOpen();
  }
  correct(p) { p.send({ t: 'correct', x: p.x, y: p.y }); }
  itemAt(x, y) {
    for (const it of this.items.values()) {
      if (!it.taken && it.def.x === x && it.def.y === y) return it;
    }
    return null;
  }

  /* ---------- 物品 / 宝箱 ---------- */
  take(pid, itemId) {
    const p = this.players.get(pid);
    if (!p || p.down) return;
    const it = this.items.get(itemId);
    if (!it || it.taken) return;
    // 只允许拿自己脚下或相邻格的物品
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
      store.addLedger({ ts: Date.now(), room: this.code, floor: this.floor, source: 'chest', itemId, owner: p.pid, items });
    } else {
      const d = it.def;
      if (d.kind === 'gold' || d.kind === 'diamond') items.push({ kind: d.kind, count: d.count || 1 });
      else if (d.kind === 'potion') items.push({ kind: 'potion', id: d.itemId || 0, count: d.count || 1 });
      else if (d.kind === 'key') items.push({ kind: 'key', id: d.itemId || 1, count: d.count || 1 });
      else if (d.kind === 'equip') items.push({ kind: 'equip', tplId: d.tplId });
      else if (d.kind === 'tablet') items.push({ kind: 'tablet', idx: d.tabletIdx || 0 });
      else if (d.kind === 'scroll') items.push({ kind: 'scroll', id: d.scrollId || 1, count: d.count || 1 });
    }
    p.send({ t: 'loot', from: it.def.kind, items });
    this.broadcast({ t: 'picked', id: itemId, by: p.pid });
    this.persist();
  }

  /* ---------- 战斗 ---------- */
  attack(pid, monsterId) {
    const p = this.players.get(pid);
    if (!p || this.state !== 'playing' || p.down) return;
    const m = this.mons.get(monsterId);
    if (!m || m.dead) return;
    // 近战必须相邻；第二人允许在 2 格内"协战"（队友已贴身时可同时输出）
    let inRange = Math.abs(m.x - p.x) <= 1 && Math.abs(m.y - p.y) <= 1;
    if (!inRange) {
      const dist = Math.max(Math.abs(m.x - p.x), Math.abs(m.y - p.y));
      if (dist <= 2) {
        for (const q of this.players.values()) {
          if (q.pid === p.pid || q.down || q.hp <= 0) continue;
          if (Math.abs(m.x - q.x) <= 1 && Math.abs(m.y - q.y) <= 1) { inRange = true; break; }
        }
      }
    }
    if (!inRange) return this.correct(p);
    const st = p.stats || computeStats({ hero: p.hero }).stats;
    const interval = clamp(1000 / Math.max(0.6, st.spd / 6), 260, 1500);
    const now = Date.now();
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
    const entries = Object.entries(m.damage).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    const owner = entries.length ? entries[0][0] : killerPid;
    const killer = killerPid || owner;
    const gold = m.mon.gold || 0;
    const n = Math.max(1, entries.length);
    const share = Math.floor(gold / n);
    const rest = gold - share * n;
    const roller = G.rollMonsterDrop(m.mon, this.floor);
    // 金币按伤害贡献平分，余数归尾刀；其余掉落归伤害最高者
    for (const [pid] of entries) {
      const p = this.players.get(pid);
      if (!p) continue;
      const g = share + (pid === owner ? rest : 0);
      if (g > 0) p.send({ t: 'loot', from: 'gold', items: [{ kind: 'gold', count: g }] });
    }
    if (!entries.length && this.players.has(owner)) {
      this.players.get(owner).send({ t: 'loot', from: 'gold', items: [{ kind: 'gold', count: gold }] });
    }
    const lootItems = [];
    if (roller.diamond) lootItems.push({ kind: 'diamond', count: roller.diamond });
    roller.equips.forEach(t => lootItems.push({ kind: 'equip', tplId: t }));
    roller.potions.forEach(x => lootItems.push({ kind: 'potion', id: x.id, count: x.count }));
    roller.chests.forEach(lv => lootItems.push({ kind: 'chest', level: lv }));
    const ownerP = this.players.get(owner);
    if (ownerP && lootItems.length) ownerP.send({ t: 'loot', from: 'monster', items: lootItems });
    // 芜「拾念」：击杀回血
    const kp = this.players.get(killer);
    if (kp && kp.hp > 0) {
      const passive = PASSIVES[kp.hero];
      if (passive && passive.killHeal) {
        const heal = Math.round(kp.hpMax * passive.killHeal);
        kp.hp = Math.min(kp.hpMax, kp.hp + heal);
        kp.send({ t: 'heal', hp: Math.round(kp.hp), amount: heal });
      }
    }
    this.broadcast({
      t: 'kill', id: m.id, x: m.x, y: m.y, by: killer, owner,
      name: m.mon.name, gold, damage: m.damage, drops: lootItems
    });
    store.addLedger({
      ts: Date.now(), room: this.code, floor: this.floor, source: 'monster',
      monster: m.mon.name, monsterId: m.id, killer, owner,
      damage: m.damage, gold, drops: lootItems
    });
    this.checkStairsOpen();
    this.persist();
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
      p.downUntil = Date.now() + DOWN_MS;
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
      const adj = [];
      for (const p of this.players.values()) {
        if (p.down || p.hp <= 0) continue;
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
        p.hp = Math.max(1, Math.round(p.hpMax * REVIVE_RATE));
        p.guardUsed = false;
        this.broadcast({ t: 'revive', pid: p.pid, hp: Math.round(p.hp), hpMax: Math.round(p.hpMax) });
      }
    }
  }

  /* ---------- 上楼 ---------- */
  checkStairsOpen() {
    const open = this.aliveMonsters().length === 0;
    if (open && !this.stairsOpen && this.state === 'playing') {
      this.stairsOpen = true;
      this.broadcast({ t: 'stairsOpen', floor: this.floor });
      this.broadcast({ t: 'room', room: this.publicState() });
    }
  }
  stairs(pid) {
    const p = this.players.get(pid);
    if (!p || this.state !== 'playing') return;
    if (p.pid !== this.hostPid) return p.send({ t: 'notice', msg: '只有房主可以发起上楼' });
    if (p.down) return p.send({ t: 'notice', msg: '倒地中无法上楼' });
    if (!this.stairsOpen || this.aliveMonsters().length > 0) {
      return p.send({ t: 'notice', msg: '本层还有 ' + this.aliveMonsters().length + ' 只魔物未清，石阶尚未显现' });
    }
    if (this.floor >= 99) return p.send({ t: 'notice', msg: '塔顶决战仅支持单机，联机最高到第 99 层' });
    if (this.players.size === 1) return this.nextFloor();
    if (this.stairsVote) return;
    this.stairsVote = { by: pid, votes: new Set([pid]) };
    this.broadcast({ t: 'stairsVote', by: pid, votes: [...this.stairsVote.votes], need: this.players.size });
  }
  stairsVoteCast(pid, agree) {
    if (!this.stairsVote) return;
    if (!this.players.has(pid)) return;
    if (!agree) {
      this.broadcast({ t: 'stairsVote', by: this.stairsVote.by, votes: [], need: this.players.size, rejected: pid });
      this.stairsVote = null;
      return;
    }
    this.stairsVote.votes.add(pid);
    this.broadcast({ t: 'stairsVote', by: this.stairsVote.by, votes: [...this.stairsVote.votes], need: this.players.size });
    if (this.stairsVote.votes.size >= this.players.size) this.nextFloor();
  }
  nextFloor() {
    this.stairsVote = null;
    this.floor += 1;
    this.seed = G.hashSeed(this.code + ':' + this.floor);
    this.buildRuntime();
    this.placePlayers();
    for (const p of this.players.values()) {
      p.hp = Math.min(p.hpMax, Math.max(p.hp, Math.round(p.hpMax * 0.35)));
      p.guardUsed = false;
      store.raiseMaxFloor(p.pid, this.floor);
    }
    this.broadcast({ t: 'floor', floor: this.floor, layoutHash: this.layout.layoutHash });
    this.broadcastLayout();
    this.broadcast({ t: 'room', room: this.publicState() });
    this.persist();
  }

  /* ---------- 快照 ---------- */
  snapshot() {
    this.seq++;
    const now = Date.now();
    return {
      t: 'snap', seq: this.seq, ts: now, floor: this.floor,
      players: [...this.players.values()].map(playerPublic),
      mons: [...this.mons.values()].map(m => ({
        id: m.id, x: m.x, y: m.y, hp: m.hp, maxHp: m.maxHp, dead: m.dead,
        below: m.hp / m.maxHp <= 0.25, dmg: m.damage
      })),
      stairs: { open: this.stairsOpen, votes: this.stairsVote ? [...this.stairsVote.votes] : [], need: this.players.size }
    };
  }
  ensureTimer() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    if (this.timer.unref) this.timer.unref();
  }
  tick() {
    if (this.state !== 'playing') return;
    const now = Date.now();
    this.reviveTick(now);
    this.monsterTick(now);
    const snap = this.snapshot();
    this.broadcast(snap);
    if (now - this.updatedAt > 5000) { this.updatedAt = now; this.persist(); }
  }
  destroy() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    this.players.clear();
  }
}

module.exports = { Room, makeCode, PASSIVES, MAX_PLAYERS, sanitizeStats, playerPublic };
