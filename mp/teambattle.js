/* p41：联机回合制组队战斗（服务端权威）
   - MonsterClaim 硬锁 + 等待队列：同一时刻只有一支队伍开战
   - 胜利写 deadAt/respawnAt；失败/逃跑/超时怪物满血并短暂 restoring
   - 回合状态机 phase/turn.seq/serverNow；客户端只提交动作意图
   - 普攻/技能/防御/药水/逃跑（PvP 认输）、15 秒超时自动普攻
   - 组队最多 4 人、前后排承伤、全员离线/无进展看门狗
   p45：倒地不再 8 秒自动复起。倒地者不能行动/不能被选中，
        只能由队友治疗技能（25%，距离 2，CD 3 回合）或还魂丹（35%，任意距离，每场 1 个）救起；
        全队倒地立即判负；单人 PvE 首次倒地护心 20% 一次；PvP（竞技场）倒地直接判负。
        新增保护、逃跑仅队长、结算统计/MVP、自动战斗。 */
const G = require('./gamedata');
const store = require('./store');
const aiProfiles = require('./aiprofiles');
const { computeStats } = require('./heroes');
const leveling = require('./leveling');
const { PASSIVES } = require('./room');
const { BuffEngine } = require('./buff');
const Rng = require('./rng');
const Claim = require('./claim');
const TBC = require('./tbconfig');
const { KINDS } = require('./battle-integrity');
/* p99：观战关键帧签名（回合开始 / 全员倒地状态变化） */
const { frameKeySig } = require('./spectate');

const TURN_MS = TBC.TURN_MS;
const ACT_DELAY = TBC.ACT_DELAY;
/* p82：家园守卫战「3 回合快速结算」——沿用完整回合引擎，仅自动出手并限 3 回合 */
const QUICK_ROUNDS = 3;
const QUICK_ACT_DELAY = 140;
const MAX_ROUNDS = TBC.MAX_ROUNDS_PVE;
const POTION_LIMIT = TBC.POTION_LIMIT_PVE;
const SKILL_MULT = 2.4;
const START_RANGE = TBC.START_RANGE;
/* p45：倒地/救援/保护 */
const REVIVE_HP_SKILL = TBC.REVIVE_HP_SKILL;
const REVIVE_HP_ITEM = TBC.REVIVE_HP_ITEM;
const REVIVE_ITEM_LIMIT = TBC.REVIVE_ITEM_PVE;
/* p68：回春诀必须学会才能用，且每场有次数上限（配合 CD，避免无限救人） */
const REVIVE_SKILL_USES = Math.max(1, Number(TBC.REVIVE_SKILL_USES) || 2);
const HEAL_RANGE = TBC.HEAL_SKILL_RANGE;
const ITEM_RANGE = TBC.REVIVE_ITEM_RANGE;
const RESCUE_IMMUNITY_MS = TBC.RESCUE_IMMUNITY_MS;
const PROTECT_RANGE = TBC.PROTECT_RANGE;
const PROTECT_TRANSFER = TBC.PROTECT_TRANSFER;
const PROTECT_REDUCE = TBC.PROTECT_REDUCE;
const SOLO_LAST_STAND_HP = TBC.SOLO_LAST_STAND_HP;
/* 4 人站位：前排 F1/F2，后排 B1/B2；1 人 F1，2 人 F1+B1，3 人 F1+F2+B1 */
const SLOT_MAP = { 1: [0], 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 3] };
/* 复活技能：本作没有治疗系战技，统一给每名成员一个内置「回春诀」（带 revive） */
const RESCUE_SKILL = { id: 'sk_revive', name: '回春诀', revive: true, cdMax: TBC.HEAL_SKILL_CD };

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function rndInt(a, b) {
  a = Math.round(a); b = Math.round(b);
  if (b <= a) return a;
  return a + Math.floor(Math.random() * (b - a + 1));
}
function powerOf(st) {
  st = st || {};
  return Math.round(
    (st.hpMax || 1) * 0.45 +
    ((st.atkMin || 0) + (st.atkMax || 0)) * 4 +
    ((st.defMin || 0) + (st.defMax || 0)) * 3 +
    (st.spd || 0) * 6 + (st.crit || 0) * 8 + (st.luk || 0) * 4
  );
}
function cheb(a, b) { return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)); }
/* p65：战技 Buff 的攻/防提升；BuffEngine 只处理减益乘区，这里补正向乘区 */
function skillUp(st, key) {
  let m = 1;
  for (const id of Object.keys((st && st.list) || {})) {
    const d = BuffEngine.defs[id];
    const b = st.list[id];
    if (d && d[key] && b) m *= 1 + d[key] * (b.stacks || 1);
  }
  return m;
}
function clearDebuffs(st) {
  if (!st || !st.list) return 0;
  let n = 0;
  for (const id of Object.keys(st.list)) {
    const d = BuffEngine.defs[id];
    if (!d) continue;
    if (d.kind === 'dot' || d.kind === 'debuff' || d.kind === 'control' || d.dotPct > 0 || d.atkDown > 0 || d.defDown > 0) {
      delete st.list[id];
      n++;
    }
  }
  return n;
}
/* p45：战斗站位距离 = |前排/后排差|*2 + |列差| */
function slotDistance(a, b) {
  if (!a || !b) return 9;
  const ra = a.row === 'front' ? 0 : 1, rb = b.row === 'front' ? 0 : 1;
  return Math.abs(ra - rb) * 2 + Math.abs((a.col || 0) - (b.col || 0));
}
function nowMs() { return Date.now(); }

class TeamBattle {
  constructor(mgr, floor, teamId, players, monEnt, initiator) {
    this.mgr = mgr;
    this.hall = mgr.hall;
    this.floorRef = floor;
    this.id = 'tb' + (++mgr.seq);
    this.kind = 'pve';
    this.pvp = false;
    this.teamId = teamId;
    this.initiator = initiator.pid;
    this.floor = floor.floor;
    this.monsterId = monEnt.id;
    this.mon = monEnt.mon;
    this.hp = Math.max(1, monEnt.hp);
    this.maxHp = Math.max(1, monEnt.maxHp);
    this.round = 0;
    this.maxRounds = MAX_ROUNDS;
    this.phase = 'init';
    this.order = [];
    this.turnIdx = -1;
    this.turnSeq = 0;
    this.cur = null;
    this.deadline = 0;
    /* p68：全队倒地后留给「还魂丹自救」的窗口（毫秒时间戳，0 表示无） */
    this.selfRescueUntil = 0;
    this.nextAt = 0;
    /* p49 hotfix：回合看门狗，记录当前回合开始时间，任何状态都必须能推进 */
    this.turnStartedAt = 0;
    this.forceTurns = 0;
    this.log = [];
    this.fx = null;
    this.fxSeq = 0;
    this.rotate = 0;
    this.ended = false;
    this.startedAt = nowMs();
    this.lastProgressAt = this.startedAt;
    this.tSec = 0;
    this.lastTick = 0;
    this.poisonAcc = 0;
    this.monStunUntil = 0;
    this.monBuffs = BuffEngine.newState();
    this.members = players.map(p => {
      const st = p.stats || computeStats({ hero: p.hero }, p.hero, p.level).stats;
      const skill = p.skill || { power: 0, mult: SKILL_MULT, name: '全力一击', cd: 12, equipped: false };
      const srcList = (Array.isArray(skill.list) && skill.list.length) ? skill.list.slice(0, 3) : [skill];
      /* p65：三个战技槽与玩家装配逐槽对齐；非伤害战技也下发，
         槽位不再因过滤而前移，「全力一击」作为空槽补位保留。 */
      const skills = srcList.map((s, i) => {
        if (!s) return null;
        return {
          id: s.id || ('sk' + i), name: String(s.name || '全力一击').slice(0, 12),
          cat: s.cat || 'dmg',
          mult: clamp(Number(s.mult) || SKILL_MULT, 1, 4),
          healPct: clamp(Number(s.healPct) || 0, 0, 1),
          buffId: s.buffId || '',
          buffPct: clamp(Number(s.buffPct) || 0, 0, 1),
          cdMax: clamp(Math.round((Number(s.cd) || 12) / 6), 2, 5), cd: 0
        };
      });
      if (!skills.some(Boolean)) {
        skills[0] = { id: 'basic', name: '全力一击', cat: 'dmg', mult: SKILL_MULT, healPct: 0, buffId: '', buffPct: 0, cdMax: 2, cd: 0 };
      }
      const first = skills.find(Boolean);
      return {
        pid: p.pid, name: p.name, hero: p.hero, stats: st,
        hp: Math.max(1, Math.round(p.hp || st.hpMax)),
        hpMax: Math.max(1, Math.round(p.hpMax || st.hpMax)),
        level: Math.max(1, Math.round(Number(p.level) || 1)),
        exp: Math.max(0, Math.round(Number(p.exp) || 0)),
        expNeed: 100 + (Math.max(1, Math.round(Number(p.level) || 1)) - 1) * 80,
        power: powerOf(st) + (Number(skill.power) || 0), spd: st.spd || 6, row: 'front', col: 0, slot: 0,
        skillPower: Number(skill.power) || 0,
        skills: skills,
        skillMult: first.mult,
        skillName: first.name,
        skillCdRounds: first.cdMax,
        down: false, downAt: 0, downRound: 0, guard: false, guardUsed: false,
        potions: POTION_LIMIT, skillCd: 0,
        /* p45：救援资源与状态；p68：还魂丹来自本人持久库存，回春诀需已学会且每场限次 */
        reviveItems: Math.max(0, Math.round(Number(p.revivePills) || 0)),
        reviveSkills: p.learnSpring ? REVIVE_SKILL_USES : 0,
        learnSpring: !!p.learnSpring,
        reviveCount: 0, rescueCd: 0,
        rescueImmuneUntil: 0, lastRescueBy: null, lastStandUsed: false,
        protectPid: null, protectedBy: null,
        afkCount: 0, afk: false, autoRounds: 0,
        stat: { damage: 0, heal: 0, rescue: 0, damageTaken: 0 },
        offline: !p.ws, ai: !p.ws, left: false, acted: false, reward: null,
        buffs: BuffEngine.newState(),
        hotAcc: 0,
        affixBuffs: Array.isArray(p.affixBuffs) ? p.affixBuffs : [],
        procBonus: st.procBonus || 0,
        procBonusByBuff: p.procBonusByBuff || {}
      };
    }).sort((a, b) => b.power - a.power);
    /* p45：按战力从高到低分配站位，1/2/3/4 人分别占 F1 / F1+B1 / F1+F2+B1 / F1+F2+B1+B2 */
    const slots = SLOT_MAP[clamp(this.members.length, 1, 4)] || SLOT_MAP[4];
    this.members.forEach((mm, i) => {
      mm.slot = slots[i] != null ? slots[i] : i;
      mm.row = mm.slot < 2 ? 'front' : 'back';
      mm.col = mm.slot % 2;
    });
    this.leaderPid = initiator.pid;
    this.lastFleeAt = 0;
  }

  member(pid) { for (const mm of this.members) if (mm.pid === pid) return mm; return null; }
  aliveMembers() { return this.members.filter(mm => !mm.down && !mm.left && mm.hp > 0); }
  logLine(mm, text) {
    this.log.push({ n: this.log.length + 1, text: (mm ? mm.name + ' ' : '') + text, at: nowMs() });
    if (this.log.length > 120) this.log.shift();
  }
  setFx(obj) { this.fx = Object.assign({ seq: ++this.fxSeq }, obj); }
  deny(pid, code, msg) {
    const p = this.hall.players.get(pid);
    if (p) p.send({ t: 'tbDenied', code: code, msg: msg || '', target: this.monsterId });
  }
  noticePid(pid, msg) { const p = this.hall.players.get(pid); if (p) p.send({ t: 'notice', msg: msg }); }

  /* ---------- 回合调度 ---------- */
  begin() {
    this.round = 1;
    this.phase = 'turn';
    this.buildOrder();
    this.logLine(null, (this.members.length > 1 ? '全队进入战斗 · ' : '进入战斗 · ') + this.mon.name + ' 挡住了去路');
    this.nextTurn(nowMs());
  }
  buildOrder() {
    const arr = [];
    for (const mm of this.members) {
      if (mm.down || mm.left) continue;
      arr.push({ kind: 'p', pid: mm.pid, name: mm.name, hero: mm.hero, spd: mm.spd, tie: Rng.next(), alive: true });
    }
    if (this.hp > 0) arr.push({ kind: 'm', name: this.mon.name, spd: this.mon.stats.spd || 6, tie: -1, alive: true });
    arr.sort((a, b) => (b.spd - a.spd) || (b.tie - a.tie));
    this.order = arr;
    this.turnIdx = -1;
  }
  nextTurn(now) {
    if (this.ended) return;
    for (let guard = 0; guard < 96; guard++) {
      this.turnIdx++;
      if (this.turnIdx >= this.order.length) {
        if (this.round >= this.maxRounds) return this.finish('flee', 'rounds');
        this.round++;
        this.buildOrder();
        if (!this.order.length) {
          /* p68：全队倒地先给 8 秒自救窗口 */
          if (this.members.some(x => !x.left && (x.reviveItems || 0) > 0)) {
            if (!this.selfRescueUntil) this.selfRescueUntil = now + 8000;
            this.broadcastState();
            return;
          }
          return this.finish('lose', 'down');
        }
        continue;
      }
      const a = this.order[this.turnIdx];
      if (a.kind === 'p') {
        const mm = this.member(a.pid);
        if (!mm || mm.down || mm.left || mm.hp <= 0) continue;
        mm.guard = false;
        mm.acted = false;
        /* p45：保护持续到保护者下一次回合开始 */
        if (mm.protectPid) {
          const ward = this.member(mm.protectPid);
          if (ward && ward.protectedBy === mm.pid) ward.protectedBy = null;
          mm.protectPid = null;
        }
        for (const s of (mm.skills || [])) if (s && s.cd > 0) s.cd--;
        if (mm.rescueCd > 0) mm.rescueCd--;
        if (mm.offline) mm.ai = true;
        this.cur = a;
        this.turnSeq++;
        this.phase = 'turn';
        this.deadline = now + TURN_MS;
        this.nextAt = (mm.ai || mm.autoRounds > 0) ? now + (this.quick ? QUICK_ACT_DELAY : ACT_DELAY) : 0;
        this.turnStartedAt = now;
        this.forceTurns = 0;
        this.broadcastState();
        return;
      }
      if (this.hp <= 0) { continue; }
      this.cur = a;
      this.turnSeq++;
      this.phase = 'turn';
      this.deadline = 0;
      this.nextAt = now + (this.quick ? QUICK_ACT_DELAY : ACT_DELAY);
      this.turnStartedAt = now;
      this.forceTurns = 0;
      this.broadcastState();
      return;
    }
    /* p68：无人可行动时同样先等自救窗口 */
    if (!this.aliveMembers().length && this.members.some(x => !x.left && (x.reviveItems || 0) > 0)) {
      if (!this.selfRescueUntil) this.selfRescueUntil = now + 8000;
      this.broadcastState();
      return;
    }
    return this.finish('lose', 'down');
  }
  tick(now) {
    if (this.ended) return;
    /* p68：自救窗口到期仍全队倒地，才正式判负 */
    if (this.selfRescueUntil && now >= this.selfRescueUntil) {
      this.selfRescueUntil = 0;
      if (!this.aliveMembers().length && !this.ended) return this.finish('lose', 'down');
    }
    const dt = this.lastTick ? Math.max(0, Math.min(2, (now - this.lastTick) / 1000)) : 0;
    this.lastTick = now;
    this.tSec += dt;
    BuffEngine.tick(this.monBuffs, this.tSec);
    for (const mm of this.members) BuffEngine.tick(mm.buffs, this.tSec);
    if (dt > 0 && !this.ended) {
      const dots = BuffEngine.dotParts(this.monBuffs);
      const resist = clamp(this.mon.stats.dotResist || 0, 0, 0.6);
      if (dots.length) {
        this.poisonAcc += dt;
        let ticked = false;
        while (this.poisonAcc >= 1 && !this.ended) {
          this.poisonAcc -= 1;
          for (const p of dots) {
            const d = Math.max(1, Math.round(p.dps * (1 - resist)));
            this.hp = Math.max(0, this.hp - d);
            this.setFx({ kind: 'dot', dmg: d, name: p.name, color: p.color, stacks: p.stacks });
            this.logLine(null, this.mon.name + ' 受到「' + p.name + '」' + d + ' 点持续伤害');
            ticked = true;
            if (this.hp <= 0) break;
          }
          if (this.hp <= 0) { this.broadcastState(); return this.finish('win', 'poison'); }
        }
        if (ticked) this.broadcastState();
      } else this.poisonAcc = 0;
      let healed = false;
      for (const mm of this.members) {
        if (mm.down || mm.left) { mm.hotAcc = 0; continue; }
        const hot = BuffEngine.hotPerSec(mm.buffs, mm.hpMax);
        if (!hot) { mm.hotAcc = 0; continue; }
        mm.hotAcc += hot * dt;
        const whole = Math.floor(mm.hotAcc);
        if (whole > 0) {
          mm.hotAcc -= whole;
          const before = mm.hp;
          mm.hp = Math.min(mm.hpMax, mm.hp + whole);
          if (mm.hp > before) { this.setFx({ kind: 'heal', pid: mm.pid, dmg: mm.hp - before }); healed = true; }
        }
      }
      if (healed) this.broadcastState();
    }
    if (this.ended) return;
    // 全员离线 / 长时间无进展看门狗
    const online = this.members.filter(mm => !mm.left && !mm.offline);
    if (!online.length) {
      if (!this.allOfflineSince) this.allOfflineSince = now;
      else if (now - this.allOfflineSince >= TBC.ALL_OFFLINE_END_MS) return this.finish('flee', 'offline');
    } else this.allOfflineSince = 0;
    if (now - this.lastProgressAt >= TBC.BATTLE_STALL_MS) return this.finish('flee', 'stall');
    /* p49 hotfix：回合看门狗 —— 不管 cur/deadline 处于什么异常状态，
       超过 19 秒必强制推进；超过 45 秒仍未推进则强制撤退，避免永久卡死 */
    /* p79：turnStartedAt 缺失时退回本场开始时间，避免 now - 0 变成负数导致看门狗永不触发 */
    const turnAge = now - (this.turnStartedAt || this.startedAt || now);
    if (turnAge > TURN_MS + 4000) {
      this.forceTurns = (this.forceTurns || 0) + 1;
      if (turnAge > TURN_MS * 3 || this.forceTurns > 6) {
        console.error('[tb] force flee battle=' + this.id + ' round=' + this.round + ' seq=' + this.turnSeq + ' turnAge=' + Math.round(turnAge));
        return this.finish('flee', 'turnTimeout');
      }
      this.logLine(null, '回合超时，强制推进（第 ' + this.round + ' 回合）');
      if (!this.cur) return this.nextTurn(now);
      if (this.cur.kind === 'm') return this.monsterAct(now);
      const fm = this.member(this.cur.pid);
      if (!fm || fm.down || fm.left || fm.hp <= 0) return this.nextTurn(now);
      const seqBefore = this.turnSeq;
      if (fm.ai || fm.autoRounds > 0) {
        try { fm.ai ? this.aiAct(fm) : this.autoAct(fm); } catch (e) { console.error('[tb] auto act error', e && e.message); }
        if (this.ended || this.turnSeq !== seqBefore) return;
      }
      return this.doAction(fm, 'attack', { auto: true, timeout: true });
    }
    if (!this.cur) { this.nextTurn(now); return; }
    if (this.cur.kind === 'p') {
      const mm = this.member(this.cur.pid);
      if (!mm || mm.down || mm.left) { this.nextTurn(now); return; }
      /* p79：动作已结算（acted=true）但回合迟迟没推进 —— 典型是广播/推进链路抛错或 ack 丢失，
         这里补一次推进，避免客户端长期停在「轮到自己但 canAct=false」的死局 */
      if (mm.acted && now - (this.lastProgressAt || 0) > 1500) {
        this.logLine(null, '回合推进补偿：第 ' + this.round + ' 回合');
        return this.nextTurn(now);
      }
      if (mm.ai) { if (now >= this.nextAt) this.aiAct(mm); return; }
      if (mm.autoRounds > 0) { if (now >= this.nextAt) this.autoAct(mm); return; }
      if (this.deadline && now >= this.deadline) this.doAction(mm, 'attack', { auto: true, timeout: true });
      return;
    }
    if (now >= this.nextAt) this.monsterAct(now);
  }

  /* ---------- 玩家操作 ---------- */
  action(pid, msg) {
    msg = msg || {};
    const mm = this.member(pid);
    if (!mm || mm.left) return this.deny(pid, 'PLAYER_INVALID', '你现在无法行动');
    if (this.ended) return this.deny(pid, 'BATTLE_ENDED', '战斗已结束');
    const action = String(msg.action || 'attack');
    /* p68：还魂丹只能由本人使用；倒地时可用自己的还魂丹自救（不占回合、不看是否轮到自己） */
    const selfPill = action === 'rescue' && String(msg.method) === 'item' && msg.target && String(msg.target.pid) === String(pid);
    if (mm.down && !selfPill) return this.deny(pid, 'PLAYER_INVALID', '你现在无法行动');
    if (selfPill) return this.doAction(mm, 'rescue', { method: 'item', targetPid: String(pid), self: true });
    /* p49 hotfix：认输随时生效；非本人回合也允许队长尝试撤离，失败只提示不消耗当前回合 */
    if (action === 'forfeit') {
      this.logLine(mm, '选择认输，退出了战斗');
      return this.finish('flee', 'forfeit');
    }
    const myTurn = !!(this.cur && this.cur.kind === 'p' && this.cur.pid === pid);
    if (action === 'flee' && !myTurn) {
      if (this.leaderPid && pid !== this.leaderPid) {
        const lead = this.member(this.leaderPid);
        const leadAble = lead && !lead.down && !lead.left && !lead.offline;
        if (leadAble) return this.deny(pid, 'NOT_LEADER', '只有队长可以发起逃跑');
      }
      const now = nowMs();
      if (this.lastFleeAt && now - this.lastFleeAt < TBC.FLEE_COOLDOWN_MS) {
        return this.deny(pid, 'FLEE_COOLDOWN', '队伍 10 秒内只能尝试一次逃跑');
      }
      this.lastFleeAt = now;
      const alive = this.aliveMembers();
      const total = this.members.filter(x => !x.left).length;
      const allAlive = alive.length >= total;
      const avgSpd = alive.reduce((a, x) => a + x.spd, 0) / Math.max(1, alive.length);
      const chance = clamp(0.38 + (avgSpd - (this.mon.stats.spd || 6)) * 0.03 + (alive.length - 1) * 0.06 + (allAlive ? 0.10 : -0.10), 0.2, 0.9);
      if (Rng.next() < chance) {
        this.logLine(mm, '带队撤离成功，全队脱离了战斗');
        return this.finish('flee', 'flee');
      }
      this.logLine(mm, '撤离失败（成功率 ' + Math.round(chance * 100) + '%），等待回合推进');
      this.lastProgressAt = now;
      this.broadcastState();
      return this.noticePid(pid, '撤离失败，可等待超时自动普攻或再次尝试');
    }
    if (!myTurn) {
      return this.deny(pid, 'NOT_YOUR_TURN', '还没轮到你行动');
    }
    if (msg.turnSeq != null && Number(msg.turnSeq) !== this.turnSeq) {
      /* p79：回合序号对不上，先把权威状态回给本人，客户端据此 reset sentTurn 并解冻按钮 */
      const p0 = this.hall.players.get(pid);
      if (p0) p0.send(this.statePayload(pid));
      return this.deny(pid, 'TURN_STALE', '回合已变化，已同步最新状态');
    }
    if (mm.acted) {
      /* p79：同一 turnSeq 的重复提交（客户端 ack 丢失后重发）——幂等处理：
         回权威状态让客户端知道本回合已结算，而不是静默丢弃导致按钮永久 disabled */
      const p1 = this.hall.players.get(pid);
      if (p1) p1.send(this.statePayload(pid));
      return this.deny(pid, 'NOT_YOUR_TURN', '本回合已经行动');
    }
    if (['attack', 'skill', 'defend', 'potion', 'flee', 'forfeit', 'rescue', 'protect'].indexOf(action) < 0) {
      return this.deny(pid, 'TARGET_INVALID', '未知动作');
    }
    const needMember = action === 'rescue' || action === 'protect';
    if (needMember) {
      if (!msg.target || msg.target.kind !== 'member' || !msg.target.pid) {
        return this.deny(pid, 'TARGET_INVALID', '请选择目标队友');
      }
    } else if (msg.target && msg.target.kind && msg.target.kind !== 'monster') {
      return this.deny(pid, 'TARGET_INVALID', '目标无效');
    }
    this.doAction(mm, action, {
      skillId: msg.skillId, turnSeq: msg.turnSeq,
      method: msg.method, itemId: msg.itemId,
      targetPid: needMember && msg.target ? String(msg.target.pid) : ''
    });
  }
  doAction(mm, action, opt) {
    opt = opt || {};
    if (this.ended) return;
    if (!opt.self && (!this.cur || this.cur.kind !== 'p' || this.cur.pid !== mm.pid)) {
      if (!opt.auto) return;
    }
    if (mm.left) return this.deny(mm.pid, 'RESCUER_DOWN', '你已离场，无法行动');
    if (mm.down && !opt.self) return this.deny(mm.pid, 'RESCUER_DOWN', '你已倒地，无法行动');
    const now = nowMs();
    const st = mm.stats || computeStats({ hero: mm.hero }, mm.hero, mm.level).stats;
    /* p45：连续超时自动普攻 3 次标记暂离；真人/AI 正常行动清除 */
    if (opt.timeout) {
      mm.afkCount = (mm.afkCount || 0) + 1;
      if (mm.afkCount >= TBC.AFK_AUTO_COUNT) mm.afk = true;
    } else {
      mm.afkCount = 0;
      mm.afk = false;
    }
    if (action === 'potion') {
      if (mm.hp >= mm.hpMax) return this.deny(mm.pid, 'HP_FULL', '生命已满，无需用药');
      if (mm.potions <= 0) return this.deny(mm.pid, 'NO_POTION', '本场药水已用完');
      mm.potions--;
      const heal = Math.max(1, Math.round(mm.hpMax * 0.32));
      mm.hp = Math.min(mm.hpMax, mm.hp + heal);
      mm.acted = true;
      mm.stat.heal += heal;
      this.logLine(mm, '饮下药水，恢复 ' + heal + ' 生命');
      this.setFx({ kind: 'heal', pid: mm.pid, dmg: heal });
      this.lastProgressAt = now;
      this.broadcastState();
      return this.nextTurn(now);
    }
    if (action === 'defend') {
      mm.guard = true;
      mm.acted = true;
      this.logLine(mm, '举盾防御，本回合受到的伤害减半');
      this.lastProgressAt = now;
      this.broadcastState();
      return this.nextTurn(now);
    }
    /* p45：救援（治疗技能 / 还魂丹） */
    if (action === 'rescue') {
      const method = opt.method === 'item' ? 'item' : 'skill';
      const target = this.member(opt.targetPid);
      if (!target || target.left) return this.deny(mm.pid, 'TARGET_NOT_MEMBER', '目标不在战斗中');
      if (target.pid === mm.pid && method !== 'item') return this.deny(mm.pid, 'TARGET_INVALID', '回春诀不能对自己施展');
      if (!target.down) return this.deny(mm.pid, 'TARGET_NOT_DOWN', '目标未倒地，无需复活');
      if (target.rescueImmuneUntil && now < target.rescueImmuneUntil) {
        return this.deny(mm.pid, 'RESCUE_LOCKED', '目标刚被救起，稍后再试');
      }
      let ratio = REVIVE_HP_SKILL, label = '施展「' + RESCUE_SKILL.name + '」';
      if (method === 'skill') {
        /* p68：只有学会回春诀的玩家能救队友，且每场次数有限 */
        if (!mm.learnSpring) return this.deny(mm.pid, 'NOT_LEARNED', '尚未学会「回春诀」，无法施展救援');
        if ((mm.reviveSkills || 0) <= 0) return this.deny(mm.pid, 'NO_REVIVE_SKILL', '本场回春诀已用完（每场 ' + REVIVE_SKILL_USES + ' 次）');
        if (mm.rescueCd > 0) return this.deny(mm.pid, 'SKILL_COOLDOWN', '回春诀冷却中（' + mm.rescueCd + ' 回合）');
        if (slotDistance(mm, target) > HEAL_RANGE) return this.deny(mm.pid, 'RESCUE_OUT_OF_RANGE', '站位距离过远，回春诀够不到目标');
        mm.reviveSkills--;
        mm.rescueCd = RESCUE_SKILL.cdMax + 1;
      } else {
        /* p68：还魂丹只能本人使用（自救或救队友），并扣本人持久库存 */
        if (mm.reviveItems <= 0) return this.deny(mm.pid, 'NO_REVIVE_ITEM', '还魂丹已用完');
        if (target.pid !== mm.pid && slotDistance(mm, target) > ITEM_RANGE) return this.deny(mm.pid, 'RESCUE_OUT_OF_RANGE', '距离过远，还魂丹递不到');
        mm.reviveItems--;
        this.consumeReviveItem(mm);
        ratio = REVIVE_HP_ITEM;
        label = target.pid === mm.pid ? '服下还魂丹' : '喂下还魂丹';
      }
      const gain = Math.max(1, Math.round(target.hpMax * ratio));
      target.down = false;
      target.hp = gain;
      target.downAt = 0;
      target.downRound = 0;
      target.reviveCount = (target.reviveCount || 0) + 1;
      target.rescueImmuneUntil = now + RESCUE_IMMUNITY_MS;
      target.lastRescueBy = mm.pid;
      target.acted = false;
      BuffEngine.clear(target.buffs);
      /* 自救成功，取消全队倒地的判负计时，并重新推进回合 */
      const fromWipe = this.selfRescueUntil > 0;
      this.selfRescueUntil = 0;
      mm.acted = !opt.self;
      mm.stat.rescue += 1;
      mm.stat.heal += gain;
      this.lastProgressAt = now;
      this.logLine(mm, label + '，' + target.name + ' 重新站起（恢复 ' + gain + ' 生命）');
      this.setFx({ kind: 'revive', pid: target.pid, by: mm.pid, dmg: gain });
      this.broadcastState();
      /* p68：自救不消耗回合；若此前已全队倒地停摆，需要重新推进回合 */
      if (opt.self) {
        if (fromWipe) return this.nextTurn(now);
        return;
      }
      return this.nextTurn(now);
    }
    /* p45：保护（转移 50% 单体伤害，保护者再减 30%，持续到保护者下次回合） */
    if (action === 'protect') {
      const target = this.member(opt.targetPid);
      if (!target || target.left) return this.deny(mm.pid, 'TARGET_NOT_MEMBER', '目标不在战斗中');
      if (target.pid === mm.pid) return this.deny(mm.pid, 'TARGET_INVALID', '不能保护自己');
      if (target.down) return this.deny(mm.pid, 'TARGET_ALIVE', '目标已倒地，无法保护');
      if (slotDistance(mm, target) > PROTECT_RANGE) return this.deny(mm.pid, 'RESCUE_OUT_OF_RANGE', '站位距离过远，无法保护');
      if (mm.protectPid) {
        const old = this.member(mm.protectPid);
        if (old && old.protectedBy === mm.pid) old.protectedBy = null;
      }
      mm.protectPid = target.pid;
      target.protectedBy = mm.pid;
      mm.acted = true;
      this.lastProgressAt = now;
      this.logLine(mm, '挡在 ' + target.name + ' 身前，替他承受半数伤害');
      this.setFx({ kind: 'guard', pid: target.pid, by: mm.pid });
      this.broadcastState();
      return this.nextTurn(now);
    }
    if (action === 'flee' || action === 'forfeit') {
      if (action === 'forfeit') {
        this.logLine(mm, '选择认输，退出了战斗');
        return this.finish('flee', 'forfeit');
      }
      /* p45：逃跑仅队长发起；队长倒地/掉线时由战力最高的在线队友代行 */
      if (this.leaderPid && mm.pid !== this.leaderPid) {
        const lead = this.member(this.leaderPid);
        const leadAble = lead && !lead.down && !lead.left && !lead.offline;
        if (leadAble) return this.deny(mm.pid, 'NOT_LEADER', '只有队长可以发起逃跑');
      }
      if (this.lastFleeAt && now - this.lastFleeAt < TBC.FLEE_COOLDOWN_MS) {
        return this.deny(mm.pid, 'FLEE_COOLDOWN', '队伍 10 秒内只能尝试一次逃跑');
      }
      this.lastFleeAt = now;
      const alive = this.aliveMembers();
      const total = this.members.filter(x => !x.left).length;
      const allAlive = alive.length >= total;
      const avgSpd = alive.reduce((a, x) => a + x.spd, 0) / Math.max(1, alive.length);
      const chance = clamp(0.38 + (avgSpd - (this.mon.stats.spd || 6)) * 0.03 + (alive.length - 1) * 0.06 + (allAlive ? 0.10 : -0.10), 0.2, 0.9);
      if (Rng.next() < chance) {
        this.logLine(mm, '带队撤离成功，全队脱离了战斗');
        return this.finish('flee', 'flee');
      }
      mm.acted = true;
      this.logLine(mm, '撤离失败（成功率 ' + Math.round(chance * 100) + '%），阵型被冲散');
      this.lastProgressAt = now;
      this.broadcastState();
      return this.nextTurn(now);
    }
    let mult = 1, label = '挥出一击';
    if (action === 'skill') {
      // p43：id 命中但冷却中 -> 明确提示冷却；id 缺失/未知 -> 回退到第一个可释放战技
      const list = (mm.skills || []).filter(Boolean);
      const wanted = opt.skillId ? list.find(s => s.id === opt.skillId) : null;
      let ready = wanted ? (wanted.cd <= 0 ? wanted : null) : (list.find(s => s.cd <= 0) || null);
      if (!ready) {
        const cd = Math.min.apply(null, (list.length ? list : [{ cd: 1 }]).map(s => s.cd));
        return this.deny(mm.pid, 'SKILL_COOLDOWN', '技能冷却中（' + Math.max(1, cd) + ' 回合）');
      }
      ready.cd = ready.cdMax + 1;
      mm.skillCd = ready.cd;
      mm.skillMult = ready.mult;
      mm.skillName = ready.name;
      /* p65：回复 / 净化 / 增益类战技按自身效果结算，不再被当作普通伤害 */
      if (ready.cat === 'heal' || ready.cat === 'clean') {
        let cleared = 0;
        if (ready.cat === 'clean') cleared = clearDebuffs(mm.buffs);
        const heal = Math.max(0, Math.round(mm.hpMax * (ready.healPct || 0)));
        if (heal > 0) {
          mm.hp = Math.min(mm.hpMax, mm.hp + heal);
          mm.stat.heal += heal;
        }
        if (ready.buffId) BuffEngine.apply(mm.buffs, ready.buffId, now, { hpMax: mm.hpMax });
        mm.acted = true;
        this.lastProgressAt = now;
        this.logLine(mm, '引动「' + ready.name + '」' + (cleared ? '，净化 ' + cleared + ' 个减益' : '') + (heal ? '，回复 ' + heal + ' 生命' : ''));
        this.setFx({ kind: 'heal', pid: mm.pid, dmg: heal });
        this.procBuffs(mm);
        this.broadcastState();
        this.nextTurn(now);
        return;
      }
      if (ready.cat === 'buff') {
        let ok = false;
        if (ready.buffId) ok = BuffEngine.apply(mm.buffs, ready.buffId, now, { hpMax: mm.hpMax });
        mm.acted = true;
        this.lastProgressAt = now;
        this.logLine(mm, '引动「' + ready.name + '」' + (ok ? '，获得增益' : ''));
        this.setFx({ kind: 'buff', pid: mm.pid, name: ready.name });
        this.procBuffs(mm);
        this.broadcastState();
        this.nextTurn(now);
        return;
      }
      mult = ready.mult;
      label = '引动「' + ready.name + '」';
    }
    const passive = PASSIVES[mm.hero] || PASSIVES.sheng;
    let atkMul = 1;
    if (passive.lowHpAtk && mm.hp / Math.max(1, mm.hpMax) < 0.4) atkMul *= passive.lowHpAtk;
    BuffEngine.onAttack(mm.buffs);
    const buffAtkMul = BuffEngine.atkMul(mm.buffs) * skillUp(mm.buffs, 'atkUp');
    const buffDefMul = BuffEngine.defMul(this.monBuffs);
    let dmg = rndInt(st.atkMin * atkMul * buffAtkMul * mult, st.atkMax * atkMul * buffAtkMul * mult) - rndInt(this.mon.stats.defMin * buffDefMul, this.mon.stats.defMax * buffDefMul);
    dmg = Math.max(1, dmg);
    let crit = false;
    if (Rng.chance(st.crit || 0)) { crit = true; dmg *= passive.critMul || 2; }
    let luck = 'none';
    const diff = Math.round((st.luk || 0) - (this.mon.stats.luk || 0));
    if (diff > 0 && Rng.chance(diff)) { luck = 'up'; dmg *= 2; }
    else if (diff < 0 && Rng.chance(-diff)) { luck = 'heal'; dmg = 0; }
    dmg = Math.round(dmg);
    if (opt.timeout) label = '久未操作，自动普攻';
    this.hp = Math.max(0, this.hp - dmg);
    mm.acted = true;
    mm.stat.damage += dmg;
    this.lastProgressAt = now;
    this.logLine(mm, label + '，造成 ' + dmg + ' 伤害' + (crit ? '（暴击）' : '') + (luck === 'up' ? '（幸运一击）' : ''));
    this.setFx({ kind: action === 'skill' ? 'skill' : 'hit', by: mm.pid, dmg: dmg, crit: crit, luck: luck });
    this.procBuffs(mm);
    this.broadcastState();
    if (this.hp <= 0) return this.finish('win', 'kill');
    this.nextTurn(now);
  }

  /* p49 hotfix：自动行动兜底 —— 救援/技能被服务端拒绝时不空转，直接退化为普攻 */
  autoStep(mm, fn) {
    const seq = this.turnSeq;
    const r = fn();
    if (!this.ended && this.turnSeq === seq && this.cur && this.cur.kind === 'p' && this.cur.pid === mm.pid) {
      return this.doAction(mm, 'attack', { auto: true });
    }
    return r;
  }

  /* p45：AI 队友决策 —— 技能救援 > 道具救援 > 低血治疗 > 攻击 */
  aiAct(mm) {
    if (this.ended || !mm) return;
    const downs = this.members.filter(x => x.down && !x.left)
      .sort((a, b) => (a.downAt - b.downAt) || (a.hpMax - b.hpMax) || String(a.pid).localeCompare(String(b.pid)));
    if (downs.length) {
      if (mm.learnSpring && (mm.reviveSkills || 0) > 0 && mm.rescueCd <= 0) {
        const t = downs.find(x => slotDistance(mm, x) <= HEAL_RANGE);
        if (t) return this.autoStep(mm, () => this.doAction(mm, 'rescue', { auto: true, method: 'skill', targetPid: t.pid }));
      }
      if (mm.reviveItems > 0) {
        const t = downs.find(x => slotDistance(mm, x) <= ITEM_RANGE);
        if (t) return this.autoStep(mm, () => this.doAction(mm, 'rescue', { auto: true, method: 'item', targetPid: t.pid }));
      }
    }
    const ready = (mm.skills || []).filter(Boolean).find(s => s.cd <= 0);
    if (ready) return this.autoStep(mm, () => this.doAction(mm, 'skill', { auto: true, skillId: ready.id }));
    return this.doAction(mm, 'attack', { auto: true });
  }

  /* p45：自动战斗（最多 5 回合，不使用还魂丹，倒地自动取消） */
  autoAct(mm) {
    if (this.ended || !mm) return;
    if (mm.down || mm.left || mm.hp <= 0) { mm.autoRounds = 0; return; }
    mm.autoRounds = Math.max(0, mm.autoRounds - 1);
    if (mm.learnSpring && (mm.reviveSkills || 0) > 0 && mm.rescueCd <= 0) {
      const t = this.members.find(x => x.down && !x.left && slotDistance(mm, x) <= HEAL_RANGE);
      if (t) return this.autoStep(mm, () => this.doAction(mm, 'rescue', { auto: true, method: 'skill', targetPid: t.pid }));
    }
    const ready = (mm.skills || []).filter(Boolean).find(s => s.cd <= 0);
    if (ready) return this.autoStep(mm, () => this.doAction(mm, 'skill', { auto: true, skillId: ready.id }));
    return this.doAction(mm, 'attack', { auto: true });
  }

  procBuffs(mm) {
    if (!mm || !mm.affixBuffs || !mm.affixBuffs.length) return;
    const t = this.tSec;
    const st = mm.stats || {};
    const ctx = {
      power: ((st.atkMin || 0) + (st.atkMax || 0)) / 2,
      hpMax: mm.hpMax,
      boss: (this.mon.tier || 0) >= 2
    };
    for (const id of mm.affixBuffs) {
      const d = BuffEngine.def(id);
      if (!d) continue;
      const target = d.target === 'enemy' ? this.monBuffs : mm.buffs;
      ctx.tenacity = d.target === 'enemy' ? (this.mon.stats.tenacity || 0) : (st.tenacity || 0);
      const pb = (mm.procBonusByBuff && mm.procBonusByBuff[id]) || 0;
      if (!BuffEngine.tryProc(target, id, st, this.mon.stats, pb, t, ctx)) continue;
      if (d.control) {
        const dur = (target.list[id] && target.list[id].dur) || 0;
        this.monStunUntil = t + dur;
        this.logLine(mm, '「' + d.name + '」生效，' + this.mon.name + ' ' + dur + ' 秒无法行动');
      } else {
        this.logLine(mm, '触发「' + d.name + '」' + (d.target === 'enemy' && BuffEngine.stacks(target, id) > 1 ? '（' + BuffEngine.stacks(target, id) + ' 层）' : ''));
      }
      this.setFx({ kind: 'buff', pid: mm.pid, buff: id, name: d.name, stacks: BuffEngine.stacks(target, id) });
    }
  }

  monsterAct(now) {
    if (this.ended) return;
    const alive = this.aliveMembers();
    if (!alive.length) {
      /* p68：全队倒地先等自救窗口，窗口结束由 tick 判负 */
      if (this.members.some(x => !x.left && (x.reviveItems || 0) > 0)) {
        if (!this.selfRescueUntil) this.selfRescueUntil = now + 8000;
        this.broadcastState();
        return;
      }
      return this.finish('lose', 'down');
    }
    if (this.tSec < this.monStunUntil) {
      this.logLine(null, this.mon.name + ' 仍在麻痹中，无法行动');
      this.setFx({ kind: 'stun' });
      this.lastProgressAt = now;
      this.broadcastState();
      return this.nextTurn(now);
    }
    const front = alive.filter(x => x.row === 'front');
    const pool = front.length ? front : alive;
    const target = pool[this.rotate % pool.length];
    this.rotate++;
    const dodge = BuffEngine.dodge(target.buffs);
    if (dodge > 0 && Rng.next() < dodge) {
      this.logLine(null, this.mon.name + ' 扑了个空 · ' + target.name + ' 借着隐身闪开');
      this.setFx({ kind: 'dodge', pid: target.pid });
      this.lastProgressAt = now;
      this.broadcastState();
      return this.nextTurn(now);
    }
    const st = target.stats;
    const buffAtkMul = BuffEngine.atkMul(this.monBuffs);
    const buffDefMul = BuffEngine.defMul(target.buffs) * skillUp(target.buffs, 'defUp');
    let dmg = rndInt(this.mon.stats.atkMin * buffAtkMul, this.mon.stats.atkMax * buffAtkMul) - rndInt(st.defMin * buffDefMul, st.defMax * buffDefMul);
    dmg = Math.max(1, dmg);
    let crit = false;
    if (Rng.chance(this.mon.stats.crit || 0)) { crit = true; dmg *= 2; }
    const passive = PASSIVES[target.hero] || {};
    let mul = 1;
    if (passive.reduce) mul *= (1 - passive.reduce);
    if (passive.firstHitReduce && !target.guardUsed) { mul *= (1 - passive.firstHitReduce); target.guardUsed = true; }
    dmg = Math.max(1, Math.round(dmg * mul));
    /* p45：保护转移 50% 单体伤害，保护者承担部分再减 30%；目标份额仍受防御减半 */
    let guardText = '';
    const ward = target.protectedBy ? this.member(target.protectedBy) : null;
    if (ward && ward !== target && !ward.down && !ward.left && ward.hp > 0) {
      const transfer = Math.max(1, Math.round(dmg * PROTECT_TRANSFER));
      dmg = Math.max(1, Math.round(dmg * (1 - PROTECT_TRANSFER) * (target.guard ? 0.5 : 1)));
      const wardDmg = Math.max(1, Math.round(transfer * (1 - PROTECT_REDUCE)));
      ward.hp = Math.max(0, ward.hp - wardDmg);
      ward.stat.damageTaken += wardDmg;
      this.logLine(null, ward.name + ' 替 ' + target.name + ' 挡下 ' + wardDmg + ' 点伤害');
      this.setFx({ kind: 'hurt', pid: ward.pid, dmg: wardDmg });
      if (ward.hp <= 0) this.applyDown(ward, now);
    } else if (target.guard) {
      dmg = Math.max(1, Math.round(dmg * 0.5));
      guardText = '（防御减半）';
    }
    const ab = BuffEngine.absorb(target.buffs, dmg);
    if (ab.absorbed > 0) {
      dmg = ab.dmg;
      this.logLine(null, '护盾替 ' + target.name + ' 挡下 ' + ab.absorbed + ' 点伤害');
    }
    target.hp = Math.max(0, target.hp - dmg);
    target.stat.damageTaken += dmg;
    if (target.hp <= 0) {
      this.applyDown(target, now);
    } else {
      this.logLine(null, this.mon.name + ' 攻击 ' + target.name + '，造成 ' + dmg + ' 伤害' + (crit ? '（暴击）' : '') + guardText);
      this.setFx({ kind: 'hurt', pid: target.pid, dmg: dmg, crit: crit });
    }
    this.lastProgressAt = now;
    this.broadcastState();
    if (!this.aliveMembers().length) {
      /* p68：全队倒地先等自救窗口 */
      if (this.members.some(x => !x.left && (x.reviveItems || 0) > 0)) {
        if (!this.selfRescueUntil) this.selfRescueUntil = now + 8000;
        this.broadcastState();
        return;
      }
      return this.finish('lose', 'down');
    }
    this.nextTurn(now);
  }

  /* p45：倒地处理 —— 保留 down 等待救援；单人 PvE 首次倒地触发护心；全队倒地立即判负 */
  applyDown(mm, now) {
    if (!mm || mm.down || mm.left) return 'already';
    /* 复起后 1 秒免疫：不会被同帧 DOT 再次击倒 */
    if (mm.rescueImmuneUntil && now < mm.rescueImmuneUntil) {
      mm.hp = Math.max(1, mm.hp);
      return 'immune';
    }
    mm.hp = 0;
    mm.down = true;
    mm.downAt = now;
    mm.downRound = this.round;
    mm.rescueImmuneUntil = 0;
    mm.guard = false;
    mm.protectPid = null;
    if (mm.protectedBy) {
      const g = this.member(mm.protectedBy);
      if (g && g.protectPid === mm.pid) g.protectPid = null;
      mm.protectedBy = null;
    }
    BuffEngine.clear(mm.buffs);
    this.logLine(null, mm.name + ' 倒下了，可用本人还魂丹自救，或由已学会回春诀的队友救起');
    this.setFx({ kind: 'down', pid: mm.pid });
    /* 单人 PvE：每场一次「护心」，以 20% 生命重新站起；第二次倒地判负 */
    if (this.members.length === 1 && !mm.lastStandUsed) {
      mm.lastStandUsed = true;
      mm.down = false;
      mm.downAt = 0;
      mm.hp = Math.max(1, Math.round(mm.hpMax * SOLO_LAST_STAND_HP));
      mm.rescueImmuneUntil = now + RESCUE_IMMUNITY_MS;
      this.logLine(null, mm.name + ' 触发「护心」，以 ' + Math.round(SOLO_LAST_STAND_HP * 100) + '% 生命重新站起（每场一次）');
      this.setFx({ kind: 'revive', pid: mm.pid, dmg: mm.hp });
      return 'stand';
    }
    if (!this.aliveMembers().length) {
      /* p68：全队倒地先给 8 秒自救窗口（还魂丹只能本人使用），窗口结束仍全倒才判负 */
      const canSelf = this.members.some(x => !x.left && (x.reviveItems || 0) > 0);
      if (canSelf) {
        this.selfRescueUntil = now + 8000;
        this.logLine(null, '全队倒地 · 8 秒内可用还魂丹自救');
        return 'delay';
      }
      this.finish('lose', 'down');
      return 'wipe';
    }
    return 'down';
  }
  /* ---------- 结束与结算 ---------- */
  /* p49 hotfix：结算统一入口。任何结算异常都不能让战斗变成“已结束但不发 tbEnd”的僵尸 */
  finish(result, reason) {
    if (this.ended) return;
    this.ended = true;
    this.phase = 'finished';
    console.log('[tb] finish battle=' + this.id + ' result=' + result + ' reason=' + reason + ' round=' + this.round + ' seq=' + this.turnSeq + ' members=' + this.members.map(function (x) { return x.pid; }).join(','));
    try {
      this.settle(result, reason);
    } catch (e) {
      console.error('[tb] settle error battle=' + this.id + ' ' + (e && e.stack ? e.stack : e));
      try { this.mgr.forceEnd(this, result, 'internal'); } catch (e2) { console.error('[tb] forceEnd error', e2 && e2.message); }
    } finally {
      this.cur = null;
      this.fx = null;
      this.mgr.remove(this);
      /* p98：战斗结束时机对账 —— 清理本场遗留的 battleId / pkBusy / 结算缓存引用 */
      try {
        if (this.hall && this.hall.integrity) this.hall.integrity.reconcile('battleEnd:' + this.id, { battleId: this.id });
      } catch (e) { /* 对账异常不影响结算结果 */ }
    }
  }
  settle(result, reason) {
    /* p98：结算幂等 —— 按「类型 + battleId」领取一次性令牌，重复 settle / 重复 tbEnd 只结算一次 */
    const integrity = this.hall && this.hall.integrity;
    if (integrity) {
      const kind = this.floorRef && this.floorRef.home ? KINDS.HOME : KINDS.PVE;
      const claim = integrity.claim(kind, this.id);
      if (!claim.ok) {
        this.phase = 'settled';
        return;
      }
    }
    BuffEngine.clear(this.monBuffs);
    for (const mm of this.members) BuffEngine.clear(mm.buffs);
    const now = nowMs();
    const floor = this.floorRef;
    const m = floor.mons.get(this.monsterId);
    let rewards = null, drop = null;
    let closedTickets = [];

    if (result === 'win' && m && !m.dead) {
      /* p70：家园战斗只推进击杀进度，不发金币/经验/掉落，也不进入重生与掉落账本 */
      const isHome = !!floor.home;
      const respawned = !isHome && m.first === false;
      m.dead = true;
      m.deadAt = now;
      const delay = isHome ? null : floor.respawnDelay(m);
      m.respawnAt = delay == null ? 0 : now + delay;
      const first = !isHome && !respawned && store.markFirstKill(this.initiator, this.floor, this.hall.cycleNow());
      const roller = isHome
        ? { gold: 0, diamond: 0, equips: [], potions: [], chests: [] }
        : G.rollMonsterDrop(m.mon, this.floor);
      const gold = isHome ? 0 : Math.round((roller.gold || 0) * (respawned ? 0.6 : 1));
      const items = [];
      if (first) {
        if (roller.diamond) items.push({ kind: 'diamond', count: roller.diamond });
        roller.equips.forEach(t => { if (t) items.push({ kind: 'equip', tplId: t }); });
        roller.potions.forEach(x => items.push({ kind: 'potion', id: x.id, count: x.count }));
        (roller.chests || []).forEach(lv => items.push({ kind: 'chest', level: lv }));
      }
      const exp = isHome ? 0 : Math.round((m.mon.level || 1) * 6 + (m.mon.tier || 0) * 40 + this.floor * 2);
      const aliveCount = Math.max(1, this.members.filter(x => !x.left).length);
      const goldShare = Math.floor(gold / aliveCount);
      const expShare = Math.floor(exp / aliveCount);
      let shareIdx = 0;
      for (const mm of this.members) {
        if (mm.left) { mm.reward = { gold: 0, exp: 0 }; continue; }
        mm.reward = {
          gold: goldShare + (shareIdx === 0 ? gold - goldShare * aliveCount : 0),
          exp: expShare + (shareIdx === 0 ? exp - expShare * aliveCount : 0)
        };
        shareIdx++;
      }
      if (!isHome) for (const mm of this.members) {
        const bp = this.hall.players.get(mm.pid);
        if (!bp || !bp.bot) continue;
        bp.wallet = (bp.wallet || 0) + (mm.reward.gold || 0);
        bp.kills = (bp.kills || 0) + 1;
        if (bp.floor && typeof bp.floor.botGainExp === 'function') bp.floor.botGainExp(bp, mm.reward.exp || 0);
        aiProfiles.save(bp.profId || bp.pid, {
          wallet: bp.wallet, exp: bp.exp || 0, kills: bp.kills,
          level: bp.level, floor: bp.floor ? bp.floor.floor : null
        });
      }
      // p49 G2：真人金币奖励直接进服务端钱包，客户端结算面板只做展示
      if (!isHome) for (const mm of this.members) {
        if (mm.left || !mm.reward || !mm.reward.gold) continue;
        const bp = this.hall.players.get(mm.pid);
        if (!bp || bp.bot) continue;
        this.hall.wallet.credit(mm.pid, { gold: mm.reward.gold }, 'kill', m.id);
      }
      // p47：真人按均分经验结算升级，再下发 tbEnd，保证结算面板拿到最新等级
      if (!isHome) for (const mm of this.members) {
        if (mm.left) continue;
        const bp = this.hall.players.get(mm.pid);
        if (!bp || bp.bot) continue;
        mm.levelGain = this.hall.grantExp(bp, mm.reward ? mm.reward.exp || 0 : 0);
      }
      /* p63：单人开战时也要写入可识别的队伍键，否则掉落保护会把击杀者本人挡在外面 */
      const dropTeam = this.teamId || ('solo:' + this.initiator);
      if (items.length) drop = floor.spawnDrop(m, this.initiator, dropTeam, items);
      floor.broadcast({
        t: 'kill', id: m.id, x: m.x, y: m.y, by: this.initiator, owner: this.initiator,
        team: this.teamId, name: m.mon.name, gold: gold, damage: {}, drops: items,
        first: first, respawned: respawned, dropId: drop ? drop.id : null,
        deadAt: m.deadAt, respawnAt: m.respawnAt, home: isHome,
        // p43：回合制结算面板已经展示战果，客户端对同一次击杀不再重复弹提示
        viaBattle: true
      });
      closedTickets = isHome ? [] : Claim.markWin(m, now);
      if (!isHome) floor.checkStairsOpen();
      else if (typeof floor.homeOnKill === 'function') floor.homeOnKill(m.id);
      if (!isHome) store.addLedger({
        ts: now, floor: this.floor, source: 'teambattle', monster: m.mon.name,
        monsterId: m.id, killer: this.initiator, team: this.teamId, first: first,
        gold: gold, items: items, mode: 'hall'
      });
      rewards = { gold: gold, exp: exp, items: items, dropId: drop ? drop.id : null, first: first, respawned: respawned };
    } else if (m && !m.dead) {
      /* p82：快速结算打满 3 回合未分胜负时保留守卫当前血量，玩家可立刻再战；
         其余失败/撤退仍恢复满血并释放占用（p63） */
      const keepHp = !!(this.quick && reason === 'rounds');
      m.hp = keepHp ? Math.max(1, Math.round(this.hp)) : m.maxHp;
      m.mon.hp = m.hp;
      m.mon.maxHp = m.maxHp;
      m.damage = {};
      Claim.releaseFree(m, now);
    }

    /* p45：先记录结算前倒地状态，再按胜负扶起 */
    const downBeforeEnd = {};
    for (const mm of this.members) downBeforeEnd[mm.pid] = !!mm.down;
    for (const mm of this.members) {
      if (mm.down || mm.hp <= 0) {
        mm.down = false;
        mm.downAt = 0;
        mm.hp = Math.max(1, Math.round(mm.hpMax * (result === 'lose' ? 0.5 : 0.3)));
      }
    }
    if (result === 'win' && this.members.some(x => downBeforeEnd[x.pid])) {
      this.logLine(null, '战斗结束，倒地的队友被扶起（恢复 30% 生命）');
    }
    for (const mm of this.members) {
      const p = this.hall.players.get(mm.pid);
      if (p) {
        p.battleId = null;
        p.hp = mm.hp;
        p.down = false;
        p.downUntil = 0;
        p.guardUsed = false;
        if (result === 'lose' && p.floor === floor) {
          /* p63：战败不再送回入口，留在原地或队长身边复苏（50% 生命） */
          p.hp = Math.max(1, Math.round(p.hpMax * 0.5));
          mm.hp = p.hp;
          p.safeUntil = now + 4000;
          const team0 = this.teamId ? this.hall.teams.get(this.teamId) : null;
          const lead0 = team0 ? this.hall.players.get(team0.leader) : null;
          let placed = false;
          if (lead0 && lead0 !== p && lead0.floor === floor && !lead0.down) placed = this.hall.clusterBehind(lead0, p);
          if (!placed && !floor.calmCell(p.x, p.y)) {
            const c = floor.safeCellNear();
            if (c) { p.x = c.x; p.y = c.y; }
          }
          floor.broadcast({ t: 'revive', pid: p.pid, hp: Math.round(p.hp), hpMax: Math.round(p.hpMax), x: p.x, y: p.y, auto: true }, p.pid);
          p.send({ t: 'revive', self: true, pid: p.pid, hp: Math.round(p.hp), hpMax: Math.round(p.hpMax), x: p.x, y: p.y, battleEnd: true });
        }
      }
      this.mgr.byPid.delete(mm.pid);
    }
    /* p63：任何结局都立即处理排队——失败结束后下一队马上进战斗，不空等 restoring */
    if (m && !m.dead) {
      try {
        this.mgr.promote(floor, m, now, true);
        this.mgr.notifyWaitUpdate(m);
      } catch (e) { console.error('[tb] promote after battle end failed', e && e.message); }
    }
    this.cur = null;
    this.phase = 'settled';
    /* p45：战斗结束恢复队伍状态，避免队伍被永久标记为战斗中 */
    const teamObj = this.teamId ? this.hall.teams.get(this.teamId) : null;
    if (teamObj) {
      teamObj.state = teamObj.members.size <= 1 ? 'solo' : 'idle';
      teamObj.revision = (teamObj.revision || 0) + 1;
      this.hall.broadcastTeam(teamObj.id);
    }
    /* p83：观战结算，只下发公开战果与最终血量 */
    if (this.hall.spectate) this.hall.spectate.end(this.id, this.spectatorEnd(result, reason));
    const members = this.publicMembers();
    for (const mm of this.members) {
      const p = this.hall.players.get(mm.pid);
      if (!p) continue;
      const payload = {
        t: 'tbEnd', battleId: this.id, result: result, reason: reason || '',
        kind: this.kind, pvp: false,
        // p47：结算面板展示当前等级与经验进度
        me: p ? {
          level: p.level || 1, exp: p.exp || 0,
          need: leveling.expNeed(p.level || 1),
          gain: mm.levelGain ? mm.levelGain.gain : 0,
          up: mm.levelGain ? mm.levelGain.up : 0
        } : null,
        rewards: {
          gold: mm.reward ? mm.reward.gold : 0,
          exp: mm.reward ? mm.reward.exp : 0,
          items: rewards ? rewards.items : [],
          dropId: rewards ? rewards.dropId : null,
          first: rewards ? rewards.first : false
        },
        members: members.map(x => Object.assign({}, x, { downBeforeEnd: !!downBeforeEnd[x.pid] })),
        stats: this.statPayload(),
        leaderPid: this.leaderPid,
        monster: {
          id: this.monsterId, name: this.mon.name, level: this.mon.level || 1,
          tier: this.mon.tier || 0, dead: !!(m && m.dead),
          respawnAt: m ? (m.respawnAt || 0) : 0
        },
        serverNow: now,
        log: this.log.slice(-10)
      };
      this.mgr.rememberEnd(mm.pid, payload);
      p.send(payload);
    }
    // 胜利：通知排队者怪物已死；失败/撤退：队列保留，restoring 结束后自动晋级
    for (const t of closedTickets) this.mgr.notifyWaitClosed(m, t, 'dead', now);
    if (result !== 'win') this.mgr.notifyWaitUpdate(m);
    else this.mgr.notifyWaitUpdate(m);
    this.fx = null;
    this.mgr.remove(this);
  }

  leaveMember(pid, reason) {
    const mm = this.member(pid);
    if (!mm || mm.left) return;
    mm.left = true;
    mm.ai = true;
    this.logLine(null, mm.name + ' 离开了战斗' + (reason === 'timeout' ? '（掉线超时）' : ''));
    if (this.members.every(x => x.left)) return this.finish('flee', 'leave');
    if (this.cur && this.cur.kind === 'p' && this.cur.pid === pid) this.nextTurn(nowMs());
    else this.broadcastState();
  }

  /* p68：还魂丹从本人持久库存扣除；AI 也只能用自己的库存，用完即止 */
  consumeReviveItem(mm) {
    const p = this.hall.players.get(mm.pid);
    if (!p) return;
    p.revivePills = Math.max(0, Math.round(Number(p.revivePills) || 0) - 1);
    try {
      if (p.bot) aiProfiles.save(p.profId || p.pid, { revive: p.revivePills });
      else store.updateProfile(p.pid, { revive: p.revivePills });
    } catch (e) { /* 落盘失败不影响本场结算 */ }
  }

  /* p45：结算统计（伤害/治疗/救援/承伤 + MVP） */
  statPayload() {
    const damage = {}, heal = {}, rescue = {}, damageTaken = {};
    let mvp = null, best = -1;
    for (const mm of this.members) {
      const s = mm.stat || { damage: 0, heal: 0, rescue: 0, damageTaken: 0 };
      damage[mm.pid] = Math.round(s.damage);
      heal[mm.pid] = Math.round(s.heal);
      rescue[mm.pid] = Math.round(s.rescue);
      damageTaken[mm.pid] = Math.round(s.damageTaken);
      const score = s.damage + s.heal * 0.8 + s.rescue * 300;
      if (!mm.left && score > best) { best = score; mvp = mm.pid; }
    }
    return { damage: damage, heal: heal, rescue: rescue, damageTaken: damageTaken, mvp: mvp };
  }
  publicMembers() {
    return this.members.map(mm => {
      const skills = (mm.skills || []).filter(Boolean);
      const ready = skills.find(s => s.cd <= 0);
      const cd = ready ? 0 : Math.min.apply(null, skills.map(s => s.cd));
      /* p68：只有学会回春诀且本场还有次数的队友才算可救援 */
      const rescuers = this.members.filter(x => x.pid !== mm.pid && !x.down && !x.left && x.hp > 0 && x.learnSpring && (x.reviveSkills || 0) > 0).map(x => x.pid);
      return {
        pid: mm.pid, name: mm.name, hero: mm.hero,
        hp: Math.round(mm.hp), hpMax: Math.round(mm.hpMax),
        level: mm.level || 1, exp: mm.exp || 0, expNeed: mm.expNeed || 100,
        row: mm.row, col: mm.col, slot: mm.slot, power: mm.power, spd: mm.spd,
        down: !!mm.down, guard: !!mm.guard,
        downAt: mm.downAt || 0, downRound: mm.downRound || 0,
        reviveCount: mm.reviveCount || 0, reviveItems: mm.reviveItems || 0,
        learnSpring: !!mm.learnSpring, reviveSkills: mm.reviveSkills || 0,
        rescueCd: mm.rescueCd || 0,
        rescueImmuneUntil: mm.rescueImmuneUntil || 0,
        lastRescueBy: mm.lastRescueBy || null,
        canBeRescuedBy: mm.down ? rescuers : [],
        protectPid: mm.protectPid || null, protectedBy: mm.protectedBy || null,
        afk: !!mm.afk, autoRounds: mm.autoRounds || 0,
        skillCd: cd, skillName: (ready || skills[0] || {}).name || mm.skillName,
        skillReady: !!ready,
        skills: (mm.skills || []).map(s => s ? ({ id: s.id, name: s.name, cat: s.cat, cd: s.cd, cdMax: s.cdMax, mult: s.mult, ready: s.cd <= 0 }) : null),
        potions: mm.potions, offline: !!mm.offline, ai: !!mm.ai, left: !!mm.left,
        buffs: BuffEngine.snapshot(mm.buffs, this.tSec)
      };
    });
  }
  statePayload(pid) {
    const now = nowMs();
    const mm = this.member(pid);
    const canAct = !!(this.cur && this.cur.kind === 'p' && this.cur.pid === pid && mm && !mm.down && !mm.left && !mm.acted && this.phase === 'turn');
    return {
      t: 'tbState', you: pid, serverNow: now,
      battle: {
        id: this.id, kind: this.kind, pvp: false, phase: this.phase,
        floor: this.floor, round: this.round, maxRounds: this.maxRounds,
        quick: !!this.quick,
        leaderPid: this.leaderPid,
        monster: {
          id: this.monsterId, name: this.mon.name, level: this.mon.level || 1,
          tier: this.mon.tier || 0, sprite: this.mon.sprite, hp: this.hp, maxHp: this.maxHp,
          bossLabel: this.mon.bossLabel || '', spd: this.mon.stats.spd || 6,
          buffs: BuffEngine.snapshot(this.monBuffs, this.tSec)
        },
        order: this.order.map(a => a.kind === 'p'
          ? { kind: 'p', pid: a.pid, name: (this.member(a.pid) || {}).name || '', hero: (this.member(a.pid) || {}).hero || 'sheng', spd: a.spd, alive: !!(this.member(a.pid) && !this.member(a.pid).down && !this.member(a.pid).left) }
          : { kind: 'm', name: this.mon.name, spd: this.mon.stats.spd || 6, alive: this.hp > 0 }),
        turn: this.cur ? { kind: this.cur.kind, pid: this.cur.pid || '', index: this.turnIdx, total: this.order.length, seq: this.turnSeq } : null,
        turnSeq: this.turnSeq,
        turnMs: TURN_MS,
        remain: this.deadline ? Math.max(0, this.deadline - now) : 0,
        deadlineAt: this.deadline || 0,
        spectators: this.hall.spectate ? this.hall.spectate.count(this.id) : 0,
        members: this.publicMembers(),
        stats: this.statPayload(),
        fx: this.fx,
        log: this.log.slice(-12),
        // p43：PvE 快照此前只下发 canAct，客户端取 b.me.skills 恒为空 -> 战技永远提示冷却
        me: {
          canAct: canAct,
          down: !!(mm && mm.down),
          potions: mm ? mm.potions : 0,
          reviveItems: mm ? mm.reviveItems : 0,
          learnSpring: !!(mm && mm.learnSpring),
          reviveSkills: mm ? (mm.reviveSkills || 0) : 0,
          reviveSkillMax: REVIVE_SKILL_USES,
          rescueCd: mm ? mm.rescueCd : 0,
          rescueRange: HEAL_RANGE,
          itemRange: ITEM_RANGE,
          rescueImmuneUntil: mm ? (mm.rescueImmuneUntil || 0) : 0,
          autoRounds: mm ? (mm.autoRounds || 0) : 0,
          guard: !!(mm && mm.guard),
          skillReady: !!(mm && (mm.skills || []).filter(Boolean).some(s => s.cd <= 0)),
          skills: mm ? (mm.skills || []).map(s => s ? ({
            id: s.id, name: s.name, cat: s.cat, cd: s.cd, cdMax: s.cdMax, mult: s.mult, ready: s.cd <= 0
          }) : null) : []
        }
      }
    };
  }
  broadcastState() {
    if (this.ended) return;
    const ent = this.floorRef.mons.get(this.monsterId);
    if (ent && !ent.dead) {
      ent.hp = Math.max(0, Math.round(this.hp));
      ent.mon.hp = ent.hp;
    }
    for (const mm of this.members) {
      const p = this.hall.players.get(mm.pid);
      if (p) p.send(this.statePayload(mm.pid));
    }
    /* p83：观战帧（延迟 + 只读公开字段）；p99：回合开始 / 全员状态变化标记关键帧必发 */
    if (this.hall.spectate) {
      const flags = this.members.map(mm => !!(mm.down || mm.left)).concat([this.hp <= 0]);
      const sig = frameKeySig(this.round, flags);
      const key = sig !== this._specKey;
      this._specKey = sig;
      this.hall.spectate.push(this.id, () => this.spectatorFrame(), { key: key });
    }
  }
  /* 观战公开快照：血量 / 战力 / 行动条 / 技能名 / 公开日志，不含背包、金币、经验、精确攻防 */
  spectatorFrame() {
    const slim = (mm) => ({
      pid: mm.pid, name: mm.name, hero: mm.hero, level: mm.level, power: mm.power,
      hp: Math.round(mm.hp), hpMax: Math.round(mm.hpMax), down: !!mm.down, guard: !!mm.guard,
      row: mm.row, col: mm.col, slot: mm.slot, spd: mm.spd,
      skillName: mm.skillName,
      skills: (mm.skills || []).map(s => s ? ({ name: s.name, cd: s.cd, ready: s.cd <= 0 }) : null),
      buffs: BuffEngine.snapshot(mm.buffs, this.tSec)
    });
    if (this.hall.spectate) {
      this.hall.spectate.updateMeta(this.id, {
        round: this.round, maxRounds: this.maxRounds || 20, phase: this.phase || 'turn',
        /* p99：PvE 组队战展示模式与队伍存活人数 */
        mode: 'pve', alive: [this.members.filter(mm => !mm.down && !mm.left).length, this.hp > 0 ? 1 : 0],
        title: '组队战斗 · ' + this.mon.name + ' · 第 ' + Math.max(1, this.round || 1) + ' 回合'
      });
    }
    return {
      arena: false, pvp: false, kind: this.kind || 'pve',
      title: '组队战斗 · ' + this.mon.name + ' · 第 ' + Math.max(1, this.round || 1) + ' 回合',
      round: this.round, maxRounds: this.maxRounds || 20, phase: this.phase || 'turn',
      teamA: this.members.map(slim),
      teamB: [{
        name: this.mon.name, level: this.mon.level || 1, hero: '', power: 0,
        hp: Math.round(this.hp), hpMax: Math.round(this.maxHp),
        down: this.hp <= 0, isMonster: true, tier: this.mon.tier || 0,
        bossLabel: this.mon.bossLabel || '', spd: (this.mon.stats && this.mon.stats.spd) || 6,
        buffs: BuffEngine.snapshot(this.monBuffs, this.tSec)
      }],
      order: this.order.map(a => a.kind === 'p'
        ? { kind: 'p', pid: a.pid, name: (this.member(a.pid) || {}).name || '', hero: (this.member(a.pid) || {}).hero || 'sheng', spd: a.spd, alive: true }
        : { kind: 'm', name: this.mon.name, hero: '', spd: a.spd, alive: this.hp > 0 }),
      turn: this.cur ? { kind: this.cur.kind, pid: this.cur.pid || '', name: this.cur.kind === 'm' ? this.mon.name : ((this.member(this.cur.pid) || {}).name || ''), index: this.turnIdx, total: this.order.length, seq: this.turnSeq } : null,
      remain: this.deadline ? Math.max(0, this.deadline - nowMs()) : 0,
      turnMs: TURN_MS,
      log: this.log.slice(-12).map(l => ({ n: l.n, text: l.text })),
      monsterHp: Math.round(this.hp), monsterMaxHp: Math.round(this.maxHp)
    };
  }
  spectatorEnd(result, reason) {
    return {
      arena: false, pvp: false, result: result === 'win' ? 'win' : (result === 'draw' ? 'draw' : 'lose'),
      reason: reason || '', reasonText: result === 'win' ? '战斗胜利' : (result === 'lose' ? '战斗失败' : '战斗结束'),
      round: this.round,
      durationMs: Math.max(0, nowMs() - (this.startedAt || nowMs())),
      teamA: this.members.map(mm => ({ name: mm.name, hero: mm.hero, hp: Math.round(mm.hp), hpMax: Math.round(mm.hpMax) })),
      teamB: [{ name: this.mon.name, hero: '', hp: Math.round(this.hp), hpMax: Math.round(this.maxHp), isMonster: true }],
      log: this.log.slice(-6).map(l => ({ n: l.n, text: l.text }))
    };
  }
}

class BattleManager {
  constructor(hall) {
    this.hall = hall;
    this.battles = new Map();
    this.byPid = new Map();
    this.endCache = new Map();
    this.seq = 0;
  }
  get(pid) { return this.byPid.get(pid) || null; }
  remove(battle) { this.battles.delete(battle.id); }
  /* p49 hotfix：结算异常时兜底发结束包，清理战斗与占用，保证客户端一定能退出战斗界面 */
  forceEnd(battle, result, reason) {
    if (!battle) return;
    const now = Date.now();
    const members = battle.publicMembers ? battle.publicMembers() : [];
    for (const mm of battle.members || []) {
      const p = this.hall.players.get(mm.pid);
      if (p) {
        p.battleId = null;
        p.down = false;
        p.downUntil = 0;
        if (!(p.hp > 0)) p.hp = Math.max(1, Math.round((p.hpMax || 1) * 0.5));
      }
      const payload = {
        t: 'tbEnd', battleId: battle.id, result: result || 'flee', reason: reason || 'internal',
        kind: battle.kind, pvp: false, forced: true,
        me: p ? { level: p.level || 1, exp: p.exp || 0, need: 100 + ((p.level || 1) - 1) * 80, gain: 0, up: 0 } : null,
        rewards: { gold: 0, exp: 0, items: [], dropId: null, first: false },
        members: members, leaderPid: battle.leaderPid || '',
        monster: { id: battle.monsterId, name: battle.mon ? battle.mon.name : '', level: battle.mon ? (battle.mon.level || 1) : 1, tier: 0, dead: false, respawnAt: 0 },
        serverNow: now, log: []
      };
      /* p51：同一场战斗的 tbEnd 只发一次；结算已发过的成员不再补发 */
      const cached = this.endCache.get(mm.pid);
      const already = !!(cached && cached.payload && cached.payload.battleId === battle.id);
      if (!already) {
        this.rememberEnd(mm.pid, payload);
        if (p) p.send(payload);
      }
      this.byPid.delete(mm.pid);
    }
    this.battles.delete(battle.id);
    console.error('[tb] forceEnd battle=' + battle.id + ' result=' + result + ' reason=' + reason);
  }
  rememberEnd(pid, payload) {
    this.endCache.set(pid, { until: Date.now() + TBC.END_REPLAY_MS, payload: payload });
    if (this.endCache.size > 200) {
      const now = Date.now();
      for (const [k, v] of this.endCache) if (v.until <= now) this.endCache.delete(k);
    }
  }
  deny(p, code, msg, target) {
    if (!p) return;
    p.send({ t: 'tbDenied', code: code, msg: msg || '', target: target || '' });
  }
  teamInfo(p) {
    const hall = this.hall;
    const team = p.teamId ? hall.teams.get(p.teamId) : null;
    const leaderPid = team ? team.leader : p.pid;
    const leader = hall.players.get(leaderPid) || p;
    return {
      id: team ? team.id : null,
      team: team,
      key: hall.teamKey(p),
      leaderPid: leader.pid,
      leaderName: leader.name || '旅人',
      leader: leader
    };
  }
  candidates(p, floor, info) {
    const hall = this.hall;
    const out = [];
    if (!info.team) return [p];
    for (const pid of info.team.members) {
      const q = hall.players.get(pid);
      if (!q || q.floor !== floor) continue;
      if (!q.ws && !q.bot) continue;
      if (q.down || q.hp <= 0) continue;
      if (q.battleId) return { error: 'TEAMMATE_BUSY', name: q.name };
      out.push(q);
    }
    return out;
  }
  /* p42：AI 也用同一套 Claim/TeamBattle 开战，禁止实时绕锁 */
  startBot(bot, targetId) {
    if (!bot || !bot.bot || !bot.floor) return { ok: false, code: 'NO_BOT' };
    const fake = {
      pid: bot.pid, mode: bot.floor.mode, floorRef: bot.floor,
      conn: { send() {} }
    };
    const r = this.start(fake, targetId, { bot: true });
    if (r && r.ok) {
      const b = r.battle;
      if (b) for (const mm of b.members) if (mm.pid === bot.pid) mm.ai = true;
    }
    return r;
  }
  start(session, targetId, opts) {
    opts = opts || {};
    const hall = this.hall;
    const p = hall.players.get(session.pid);
    if (!p || !p.floor || p.down || p.hp <= 0) return this.deny(p, 'PLAYER_INVALID', '你现在无法战斗', targetId);
    const floor = p.floor;
    if ((p.mode !== 'turn' || floor.mode !== 'turn') && !floor.home) return this.deny(p, 'MODE_MISMATCH', '请先切换到回合制模式', targetId);
    // 同队重复点击同一只怪：补发状态，不重复开战
    if (p.battleId || this.byPid.has(p.pid)) {
      const cur = this.byPid.get(p.pid);
      if (cur && cur.monsterId === String(targetId || '') && cur.floorRef === floor) {
        p.send(cur.statePayload(p.pid));
        return { ok: true, battle: cur, resync: true };
      }
      return this.deny(p, 'ALREADY_IN_BATTLE', '你已在战斗中', targetId);
    }
    if (hall.arena && hall.arena.inBattle(p.pid)) return this.deny(p, 'ALREADY_IN_BATTLE', '竞技场战斗中不能开战', targetId);
    const m = floor.mons.get(String(targetId || ''));
    if (!m || m.dead) return this.deny(p, 'MONSTER_DEAD', '这只魔物已经倒下了', targetId);
    const info = this.teamInfo(p);
    const cand = this.candidates(p, floor, info);
    if (cand && cand.error) return this.deny(p, cand.error, '队友 ' + cand.name + ' 正在另一场战斗中', targetId);
    const mates = cand;
    if (!mates.length) return this.deny(p, 'NO_MEMBER', '附近没有可参战的队友', targetId);
    const now = Date.now();
    // 同队已有战斗：直接补发状态
    if (m.claim && m.claim.state === 'in_battle' && m.claim.teamKey === info.key && m.claim.battleId) {
      const b = this.battles.get(m.claim.battleId);
      if (b) { p.send(b.statePayload(p.pid)); return; }
    }
    if (!TBC.LOCK_V2) {
      if (m.inBattle) return this.deny(p, 'MONSTER_BUSY', '这只魔物正在另一场战斗中', targetId);
    } else {
      const ac = Claim.acquire(m, info, now);
      if (!ac.ok) return this.deny(p, ac.code, ac.code === 'MONSTER_DEAD' ? '魔物已倒下' : '无法开战', targetId);
      if (ac.mode === 'dead') return this.deny(p, 'MONSTER_DEAD', '魔物已倒下', targetId);
      if (ac.mode === 'queue') {
        if (opts.fromTicket) return { ok: false, code: 'MONSTER_BUSY' };
        const r = Claim.enqueue(m, info, mates.map(x => x.pid), now);
        if (!r.ok) return this.deny(p, r.code, '排队已满，请稍后再试', targetId);
        this.sendWait(m, r.ticket, p.pid);
        this.notifyWaitUpdate(m);
        return;
      }
      if (ac.mode === 'same_team') {
        const b = ac.battleId && this.battles.get(ac.battleId);
        if (b) { p.send(b.statePayload(p.pid)); return; }
      }
    }
    // 距离校验：占用成功后再校验，失败回滚
    if (cheb(p, m) > START_RANGE) {
      Claim.releaseFree(m, now);
      return this.deny(p, 'TOO_FAR', '距离太远，先靠近魔物', targetId);
    }
    let battle = null;
    try {
      battle = new TeamBattle(this, floor, info.id, mates, m, p);
      battle.leaderPid = info.leaderPid || p.pid;
      this.battles.set(battle.id, battle);
      /* p51：新战斗开始，允许之后的 resync 再次下发结束包 */
      if (session) { session.noBattleSent = false; session.endReplayId = ''; }
    } catch (e) {
      console.error('[tb] create failed', e);
      Claim.releaseFree(m, now);
      return this.deny(p, 'INTERNAL', '战斗创建失败，请重试', targetId);
    }
    for (const q of mates) {
      q.battleId = battle.id;
      q.lastAttack = 0;
      this.byPid.set(q.pid, battle);
    }
    Claim.markInBattle(m, battle.id, now);
    if (info.team) { info.team.state = 'battle'; info.team.revision = (info.team.revision || 0) + 1; }
    /* p82：家园低等级快速结算开关 —— 全队自动出手、限 3 回合，技能/倒地/救援仍走同一引擎 */
    if (opts.quick) {
      battle.quick = true;
      battle.maxRounds = Math.min(battle.maxRounds, QUICK_ROUNDS);
      for (const mm of battle.members) mm.ai = true;
      battle.logLine(null, '快速结算 · 最多 ' + QUICK_ROUNDS + ' 回合（可在家园界面切回完整回合制）');
    }
    /* p83：组队战斗登记观战（只读，延迟帧由 Spectate 缓冲） */
    if (this.hall.spectate) {
      this.hall.spectate.attach('teambattle', battle.id, battle, {
        title: '组队战斗 · ' + m.mon.name + ' · 第 ' + Math.max(1, battle.round || 1) + ' 回合',
        round: 1, maxRounds: battle.maxRounds || 20,
        mode: 'pve', alive: [battle.members.length, 1],
        participants: battle.members.map(mm => ({ pid: mm.pid, name: mm.name, hero: mm.hero, level: mm.level, power: mm.power }))
      });
    }
    battle.begin();
    if (opts.ticket) {
      opts.ticket.state = 'closed';
      opts.ticket.closeReason = 'started';
    }
    for (const q of mates) {
      if (q.pid !== p.pid) q.send({ t: 'notice', msg: '全队进入战斗 · ' + m.mon.name });
    }
    this.notifyWaitUpdate(m);
    return { ok: true, battle: battle };
  }
  sendWait(m, ticket, pid) {
    const p = this.hall.players.get(pid);
    if (!p) return;
    const c = m.claim || {};
    const now = Date.now();
    const msg = {
      t: 'tbWait', target: m.id,
      monster: { id: m.id, name: m.mon.name, level: m.mon.level || 1, tier: m.mon.tier || 0 },
      occupant: {
        teamKey: c.teamKey || '', leaderName: c.leaderName || '',
        startedAt: c.startedAt || now, etaMs: c.etaMs || 45000
      },
      ticket: {
        id: ticket.id, pos: Claim.queuePos(m, ticket), total: m.wait.tickets.length,
        expiresAt: ticket.expiresAt
      },
      serverNow: now
    };
    for (const qid of (ticket.memberPids && ticket.memberPids.length ? ticket.memberPids : [pid])) {
      const q = this.hall.players.get(qid);
      if (q) q.send(msg);
    }
  }
  notifyWaitUpdate(m) {
    if (!m || !m.wait || !m.wait.tickets.length) return;
    for (const t of m.wait.tickets.slice()) {
      const msg = {
        t: 'tbWaitUpdate', target: m.id,
        ticket: { id: t.id, pos: Claim.queuePos(m, t), total: m.wait.tickets.length, expiresAt: t.expiresAt },
        serverNow: Date.now()
      };
      for (const qid of (t.memberPids && t.memberPids.length ? t.memberPids : [t.pid])) {
        const q = this.hall.players.get(qid);
        if (q) q.send(msg);
      }
    }
  }
  notifyWaitClosed(m, ticket, reason, respawnAt) {
    if (!m || !ticket) return;
    const msg = {
      t: 'tbWaitClosed', target: m.id, ticketId: ticket.id,
      reason: reason || 'closed', respawnAt: respawnAt || (m.respawnAt || 0),
      serverNow: Date.now()
    };
    for (const qid of (ticket.memberPids && ticket.memberPids.length ? ticket.memberPids : [ticket.pid])) {
      const q = this.hall.players.get(qid);
      if (q) q.send(msg);
    }
  }
  cancelWait(session, targetId) {
    const p = this.hall.players.get(session.pid);
    if (!p) return;
    const key = this.hall.teamKey(p);
    const floor = p.floor;
    const m = floor ? floor.mons.get(String(targetId || '')) : null;
    if (m && m.wait) {
      const t = Claim.ticketOf(m, key);
      if (t) {
        Claim.closeTicket(m, t, 'cancel');
        this.notifyWaitClosed(m, t, 'cancel', 0);
        this.notifyWaitUpdate(m);
        return;
      }
    }
    /* p63：票据可能已被清理，仍要回执，客户端才能立即关面板，不能卡在“正在取消…” */
    p.send({ t: 'tbWaitClosed', target: targetId || '', ticketId: '', reason: 'cancel', respawnAt: 0, serverNow: Date.now() });
  }
  cancelWaitByPid(pid, reason) {
    for (const floor of this.hall.floors.values()) {
      for (const m of floor.mons.values()) {
        if (!m.wait || !m.wait.tickets.length) continue;
        for (const t of m.wait.tickets.slice()) {
          if (t.pid !== pid && !(t.memberPids || []).includes(pid)) continue;
          Claim.closeTicket(m, t, reason || 'left');
          this.notifyWaitClosed(m, t, reason || 'left', 0);
          this.notifyWaitUpdate(m);
        }
      }
    }
  }
  cancelWaitByTeam(teamId, reason) {
    if (!teamId) return;
    for (const floor of this.hall.floors.values()) {
      for (const m of floor.mons.values()) {
        if (!m.wait || !m.wait.tickets.length) continue;
        for (const t of m.wait.tickets.slice()) {
          if (t.teamId !== teamId) continue;
          Claim.closeTicket(m, t, reason || 'team');
          this.notifyWaitClosed(m, t, reason || 'team', 0);
          this.notifyWaitUpdate(m);
        }
      }
    }
  }
  promote(floor, m, now, force) {
    if (!m || !m.wait || !m.wait.tickets.length) return;
    if (m.dead || (m.claim && m.claim.state === 'in_battle')) return;
    /* p63：战斗刚结束时占用可能还停在 restoring，先释放再晋级，避免排队票据被判失效 */
    if (m.claim && m.claim.state === 'restoring') Claim.releaseFree(m, now);
    if (!force && m.wait.lastPromoteAt && now - m.wait.lastPromoteAt < TBC.PROMOTE_VALIDATE_MS) return;
    for (let guard = 0; guard < TBC.WAIT_QUEUE_MAX + 1; guard++) {
      const t = Claim.nextTicket(m, now);
      if (!t) break;
      const p = this.hall.players.get(t.pid);
      if (!p || !p.session) { this.notifyWaitClosed(m, t, 'invalid', 0); continue; }
      const team = p.teamId ? this.hall.teams.get(p.teamId) : null;
      if (t.teamId && (!team || team.id !== t.teamId)) { this.notifyWaitClosed(m, t, 'invalid', 0); continue; }
      const info = this.teamInfo(p);
      if (info.key !== t.teamKey) { this.notifyWaitClosed(m, t, 'invalid', 0); continue; }
      const cand = this.candidates(p, floor, info);
      if (cand && cand.error) { this.notifyWaitClosed(m, t, 'invalid', 0); continue; }
      if (!cand.length || cand.some(q => cheb(q, m) > START_RANGE)) {
        this.notifyWaitClosed(m, t, 'invalid', 0); continue;
      }
      const r = this.start(p.session, m.id, { fromTicket: true, ticket: t });
      if (r && r.ok) return;
      this.notifyWaitClosed(m, t, 'invalid', 0);
      this.notifyWaitUpdate(m);
    }
  }
  act(session, msg) {
    const b = this.byPid.get(session.pid);
    if (!b) {
      const cached = this.endCache.get(session.pid);
      if (cached && cached.until > Date.now()) return session.conn.send(cached.payload);
      return this.deny(null, 'BATTLE_ENDED', '战斗已结束');
    }
    b.action(session.pid, msg || {});
  }
  /* p45：自动战斗开关（最多 5 回合，可随时取消） */
  auto(session, msg) {
    msg = msg || {};
    const b = this.byPid.get(session.pid);
    if (!b) return this.deny(null, 'BATTLE_ENDED', '战斗已结束');
    const mm = b.member(session.pid);
    if (!mm) return;
    const on = !!msg.enabled;
    mm.autoRounds = on ? clamp(Math.round(Number(msg.rounds) || TBC.AUTO_BATTLE_ROUNDS), 1, TBC.AUTO_BATTLE_ROUNDS) : 0;
    b.logLine(null, mm.name + (on ? ' 开启自动战斗（最多 ' + mm.autoRounds + ' 回合）' : ' 取消自动战斗'));
    b.broadcastState();
  }
  resync(session) {
    const b = this.byPid.get(session.pid);
    if (b) {
      session.noBattleSent = false;
      const p = this.hall.players.get(session.pid);
      if (p) p.send(b.statePayload(session.pid));
      return;
    }
    const cached = this.endCache.get(session.pid);
    if (cached && cached.until > Date.now()) {
      /* p51：同一连接对同一场战斗只重放一次 tbEnd，避免客户端补拉时出现结束包风暴 */
      const bid = (cached.payload && cached.payload.battleId) || '';
      if (bid && session.endReplayId === bid) return;
      session.endReplayId = bid;
      session.conn.send(cached.payload);
      return;
    }
    // p49 hotfix：服务端已无这场战斗时必须明确回包，客户端据此退出战斗界面
    // p51：每条连接只回一次，避免轮询时反复下发结束包
    if (session.noBattleSent) return;
    session.noBattleSent = true;
    session.conn.send({
      t: 'tbEnd', battleId: '', result: 'flee', reason: 'gone', noBattle: true,
      pvp: false, rewards: { gold: 0, exp: 0, items: [] }, members: []
    });
  }
  onOffline(pid) {
    const b = this.byPid.get(pid);
    if (!b) return;
    const mm = b.member(pid);
    if (!mm || mm.left) return;
    mm.offline = true;
    mm.ai = true;
    b.logLine(null, mm.name + ' 掉线，AI 托管中');
    b.broadcastState();
  }
  onOnline(p) {
    if (!p) return;
    const b = this.byPid.get(p.pid);
    if (!b) return;
    const mm = b.member(p.pid);
    if (!mm || mm.left) return;
    mm.offline = false;
    mm.ai = false;
    b.logLine(null, mm.name + ' 已重连，接管操作');
    p.send(b.statePayload(p.pid));
    b.broadcastState();
  }
  leave(pid, reason) {
    const b = this.byPid.get(pid);
    if (!b) return;
    b.leaveMember(pid, reason);
  }
  leaveAllOnFloor(floor) {
    for (const b of Array.from(this.battles.values())) {
      if (b.floorRef !== floor) continue;
      b.finish('flee', 'floorReset');
    }
  }
  tick(now) {
    // p49 hotfix：单场战斗异常不得中断其它战斗的计时器
    for (const b of Array.from(this.battles.values())) {
      try {
        b.tick(now);
      } catch (e) {
        console.error('[tb] tick error battle=' + b.id + ' ' + (e && e.stack ? e.stack : e));
        try { this.forceEnd(b, 'flee', 'internal'); } catch (e2) { this.battles.delete(b.id); }
      }
    }
    // claim 兜底回收 + 等待队列晋级
    for (const floor of this.hall.floors.values()) {
      for (const m of floor.mons.values()) {
        // 排队超时：主动通知客户端关闭等待面板
        if (m.wait && m.wait.tickets.length) {
          for (const t of m.wait.tickets.slice()) {
            if (now >= t.expiresAt) {
              Claim.closeTicket(m, t, 'timeout');
              this.notifyWaitClosed(m, t, 'timeout', 0);
              this.notifyWaitUpdate(m);
            }
          }
        }
        const st = Claim.tick(m, now);
        if (st === 'free' || (!m.claim || m.claim.state === 'free')) {
          if (m.wait && m.wait.tickets.length) this.promote(floor, m, now);
        }
      }
    }
    // 清理过期 tbEnd 缓存
    for (const [pid, v] of this.endCache) if (v.until <= now) this.endCache.delete(pid);
  }
}

module.exports = {
  TeamBattle, BattleManager, TURN_MS, POTION_LIMIT, powerOf, slotDistance
};
