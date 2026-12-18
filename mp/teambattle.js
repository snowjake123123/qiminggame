/* p41：联机回合制组队战斗（服务端权威）
   - MonsterClaim 硬锁 + 等待队列：同一时刻只有一支队伍开战
   - 胜利写 deadAt/respawnAt；失败/逃跑/超时怪物满血并短暂 restoring
   - 回合状态机 phase/turn.seq/serverNow；客户端只提交动作意图
   - 普攻/技能/防御/药水/逃跑（PvP 认输）、15 秒超时自动普攻
   - 组队最多 4 人、前后排承伤、倒地 8 秒复起、全员离线/无进展看门狗 */
const G = require('./gamedata');
const store = require('./store');
const aiProfiles = require('./aiprofiles');
const { computeStats } = require('./heroes');
const { PASSIVES } = require('./room');
const { BuffEngine } = require('./buff');
const Rng = require('./rng');
const Claim = require('./claim');
const TBC = require('./tbconfig');

const TURN_MS = TBC.TURN_MS;
const ACT_DELAY = TBC.ACT_DELAY;
const REVIVE_MS = TBC.REVIVE_MS;
const MAX_ROUNDS = TBC.MAX_ROUNDS_PVE;
const POTION_LIMIT = TBC.POTION_LIMIT_PVE;
const SKILL_MULT = 2.4;
const START_RANGE = TBC.START_RANGE;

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
    this.nextAt = 0;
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
      const st = p.stats || computeStats({ hero: p.hero }).stats;
      const skill = p.skill || { power: 0, mult: SKILL_MULT, name: '五雷轰顶', cd: 12, equipped: false };
      const srcList = (Array.isArray(skill.list) && skill.list.length) ? skill.list : [skill];
      // p43：战技必须带非空 id，否则客户端 tbAct.skillId 为空会被判定为冷却中
      const skills = srcList.map((s, i) => ({
        id: s.id || ('sk' + i), name: String(s.name || '五雷轰顶').slice(0, 12),
        mult: clamp(Number(s.mult) || SKILL_MULT, 1, 4),
        cdMax: clamp(Math.round((Number(s.cd) || 12) / 6), 2, 5), cd: 0
      }));
      const first = skills[0] || { id: 'sk0', name: '五雷轰顶', mult: SKILL_MULT, cdMax: 2, cd: 0 };
      return {
        pid: p.pid, name: p.name, hero: p.hero, stats: st,
        hp: Math.max(1, Math.round(p.hp || st.hpMax)),
        hpMax: Math.max(1, Math.round(p.hpMax || st.hpMax)),
        power: powerOf(st) + (Number(skill.power) || 0), spd: st.spd || 6, row: 'front',
        skillPower: Number(skill.power) || 0,
        skills: skills,
        skillMult: first.mult,
        skillName: first.name,
        skillCdRounds: first.cdMax,
        down: false, downAt: 0, guard: false, guardUsed: false,
        potions: POTION_LIMIT, skillCd: 0,
        offline: !p.ws, ai: !p.ws, left: false, acted: false, reward: null,
        buffs: BuffEngine.newState(),
        hotAcc: 0,
        affixBuffs: Array.isArray(p.affixBuffs) ? p.affixBuffs : [],
        procBonus: st.procBonus || 0,
        procBonusByBuff: p.procBonusByBuff || {}
      };
    }).sort((a, b) => b.power - a.power);
    const frontCount = Math.ceil(this.members.length / 2);
    this.members.forEach((mm, i) => { mm.row = i < frontCount ? 'front' : 'back'; });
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
        if (!this.order.length) return this.finish('lose', 'down');
        continue;
      }
      const a = this.order[this.turnIdx];
      if (a.kind === 'p') {
        const mm = this.member(a.pid);
        if (!mm || mm.down || mm.left || mm.hp <= 0) continue;
        mm.guard = false;
        mm.acted = false;
        for (const s of (mm.skills || [])) if (s.cd > 0) s.cd--;
        if (mm.offline) mm.ai = true;
        this.cur = a;
        this.turnSeq++;
        this.phase = 'turn';
        this.deadline = now + TURN_MS;
        this.nextAt = mm.ai ? now + ACT_DELAY : 0;
        this.broadcastState();
        return;
      }
      if (this.hp <= 0) { continue; }
      this.cur = a;
      this.turnSeq++;
      this.phase = 'turn';
      this.deadline = 0;
      this.nextAt = now + ACT_DELAY;
      this.broadcastState();
      return;
    }
    return this.finish('lose', 'down');
  }
  tick(now) {
    if (this.ended) return;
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
    let revived = false;
    for (const mm of this.members) {
      if (mm.down && !mm.left && now - mm.downAt >= REVIVE_MS) {
        mm.down = false;
        mm.hp = Math.max(1, Math.round(mm.hpMax * 0.35));
        mm.acted = false;
        this.logLine(null, mm.name + ' 自行站稳，恢复了部分生命');
        this.setFx({ kind: 'revive', pid: mm.pid });
        revived = true;
      }
    }
    if (this.ended) return;
    if (revived) this.broadcastState();
    // 全员离线 / 长时间无进展看门狗
    const online = this.members.filter(mm => !mm.left && !mm.offline);
    if (!online.length) {
      if (!this.allOfflineSince) this.allOfflineSince = now;
      else if (now - this.allOfflineSince >= TBC.ALL_OFFLINE_END_MS) return this.finish('flee', 'offline');
    } else this.allOfflineSince = 0;
    if (now - this.lastProgressAt >= TBC.BATTLE_STALL_MS) return this.finish('flee', 'stall');
    if (!this.cur) { this.nextTurn(now); return; }
    if (this.cur.kind === 'p') {
      const mm = this.member(this.cur.pid);
      if (!mm || mm.down || mm.left) { this.nextTurn(now); return; }
      if (mm.ai) { if (now >= this.nextAt) this.doAction(mm, 'attack', { auto: true }); return; }
      if (this.deadline && now >= this.deadline) this.doAction(mm, 'attack', { auto: true, timeout: true });
      return;
    }
    if (now >= this.nextAt) this.monsterAct(now);
  }

  /* ---------- 玩家操作 ---------- */
  action(pid, msg) {
    msg = msg || {};
    const mm = this.member(pid);
    if (!mm || mm.down || mm.left) return this.deny(pid, 'PLAYER_INVALID', '你现在无法行动');
    if (this.ended) return this.deny(pid, 'BATTLE_ENDED', '战斗已结束');
    if (!this.cur || this.cur.kind !== 'p' || this.cur.pid !== pid) {
      return this.deny(pid, 'NOT_YOUR_TURN', '还没轮到你行动');
    }
    if (msg.turnSeq != null && Number(msg.turnSeq) !== this.turnSeq) {
      return this.deny(pid, 'TURN_STALE', '回合已变化，已同步最新状态');
    }
    if (mm.acted) return this.deny(pid, 'NOT_YOUR_TURN', '本回合已经行动');
    const action = String(msg.action || 'attack');
    if (['attack', 'skill', 'defend', 'potion', 'flee', 'forfeit'].indexOf(action) < 0) {
      return this.deny(pid, 'TARGET_INVALID', '未知动作');
    }
    if (msg.target && msg.target.kind && msg.target.kind !== 'monster') {
      return this.deny(pid, 'TARGET_INVALID', '目标无效');
    }
    this.doAction(mm, action, { skillId: msg.skillId, turnSeq: msg.turnSeq });
  }
  doAction(mm, action, opt) {
    opt = opt || {};
    if (this.ended) return;
    if (!this.cur || this.cur.kind !== 'p' || this.cur.pid !== mm.pid) {
      if (!opt.auto) return;
    }
    const now = nowMs();
    const st = mm.stats || computeStats({ hero: mm.hero }).stats;
    if (action === 'potion') {
      if (mm.hp >= mm.hpMax) return this.deny(mm.pid, 'HP_FULL', '生命已满，无需用药');
      if (mm.potions <= 0) return this.deny(mm.pid, 'NO_POTION', '本场药水已用完');
      mm.potions--;
      const heal = Math.max(1, Math.round(mm.hpMax * 0.32));
      mm.hp = Math.min(mm.hpMax, mm.hp + heal);
      mm.acted = true;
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
    if (action === 'flee' || action === 'forfeit') {
      if (action === 'forfeit') {
        this.logLine(mm, '选择认输，退出了战斗');
        return this.finish('flee', 'forfeit');
      }
      const alive = this.aliveMembers();
      const avgSpd = alive.reduce((a, x) => a + x.spd, 0) / Math.max(1, alive.length);
      const chance = clamp(0.38 + (avgSpd - (this.mon.stats.spd || 6)) * 0.03 + (alive.length - 1) * 0.06, 0.2, 0.9);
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
      const list = mm.skills || [];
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
      mult = ready.mult;
      label = '引动「' + ready.name + '」';
    }
    const passive = PASSIVES[mm.hero] || PASSIVES.sheng;
    let atkMul = 1;
    if (passive.lowHpAtk && mm.hp / Math.max(1, mm.hpMax) < 0.4) atkMul *= passive.lowHpAtk;
    BuffEngine.onAttack(mm.buffs);
    const buffAtkMul = BuffEngine.atkMul(mm.buffs);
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
    if (opt.auto && opt.timeout) label = '久未操作，自动普攻';
    this.hp = Math.max(0, this.hp - dmg);
    mm.acted = true;
    this.lastProgressAt = now;
    this.logLine(mm, label + '，造成 ' + dmg + ' 伤害' + (crit ? '（暴击）' : '') + (luck === 'up' ? '（幸运一击）' : ''));
    this.setFx({ kind: action === 'skill' ? 'skill' : 'hit', by: mm.pid, dmg: dmg, crit: crit, luck: luck });
    this.procBuffs(mm);
    this.broadcastState();
    if (this.hp <= 0) return this.finish('win', 'kill');
    this.nextTurn(now);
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
    if (!alive.length) return this.finish('lose', 'down');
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
    const buffDefMul = BuffEngine.defMul(target.buffs);
    let dmg = rndInt(this.mon.stats.atkMin * buffAtkMul, this.mon.stats.atkMax * buffAtkMul) - rndInt(st.defMin * buffDefMul, st.defMax * buffDefMul);
    dmg = Math.max(1, dmg);
    let crit = false;
    if (Rng.chance(this.mon.stats.crit || 0)) { crit = true; dmg *= 2; }
    const passive = PASSIVES[target.hero] || {};
    let mul = 1;
    if (passive.reduce) mul *= (1 - passive.reduce);
    if (passive.firstHitReduce && !target.guardUsed) { mul *= (1 - passive.firstHitReduce); target.guardUsed = true; }
    if (target.guard) mul *= 0.5;
    dmg = Math.max(1, Math.round(dmg * mul));
    const ab = BuffEngine.absorb(target.buffs, dmg);
    if (ab.absorbed > 0) {
      dmg = ab.dmg;
      this.logLine(null, '护盾替 ' + target.name + ' 挡下 ' + ab.absorbed + ' 点伤害');
    }
    target.hp = Math.max(0, target.hp - dmg);
    if (target.hp <= 0) {
      target.down = true;
      target.downAt = now;
      target.guard = false;
      BuffEngine.clear(target.buffs);
      this.logLine(null, this.mon.name + ' 击倒了 ' + target.name + '（8 秒后自动复起）');
      this.setFx({ kind: 'down', pid: target.pid });
    } else {
      this.logLine(null, this.mon.name + ' 攻击 ' + target.name + '，造成 ' + dmg + ' 伤害' + (crit ? '（暴击）' : '') + (target.guard ? '（防御减半）' : ''));
      this.setFx({ kind: 'hurt', pid: target.pid, dmg: dmg, crit: crit });
    }
    this.lastProgressAt = now;
    this.broadcastState();
    if (!this.aliveMembers().length) return this.finish('lose', 'down');
    this.nextTurn(now);
  }

  /* ---------- 结束与结算 ---------- */
  finish(result, reason) {
    if (this.ended) return;
    this.ended = true;
    this.phase = 'finished';
    BuffEngine.clear(this.monBuffs);
    for (const mm of this.members) BuffEngine.clear(mm.buffs);
    const now = nowMs();
    const floor = this.floorRef;
    const m = floor.mons.get(this.monsterId);
    let rewards = null, drop = null;
    let closedTickets = [];

    if (result === 'win' && m && !m.dead) {
      const respawned = m.first === false;
      m.dead = true;
      m.deadAt = now;
      const delay = floor.respawnDelay(m);
      m.respawnAt = delay == null ? 0 : now + delay;
      const first = !respawned && store.markFirstKill(this.initiator, this.floor, this.hall.cycleNow());
      const roller = G.rollMonsterDrop(m.mon, this.floor);
      const gold = Math.round((roller.gold || 0) * (respawned ? 0.6 : 1));
      const items = [];
      if (first) {
        if (roller.diamond) items.push({ kind: 'diamond', count: roller.diamond });
        roller.equips.forEach(t => { if (t) items.push({ kind: 'equip', tplId: t }); });
        roller.potions.forEach(x => items.push({ kind: 'potion', id: x.id, count: x.count }));
        (roller.chests || []).forEach(lv => items.push({ kind: 'chest', level: lv }));
      }
      const exp = Math.round((m.mon.level || 1) * 6 + (m.mon.tier || 0) * 40 + this.floor * 2);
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
      for (const mm of this.members) {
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
      if (items.length) drop = floor.spawnDrop(m, this.initiator, this.teamId, items);
      floor.broadcast({
        t: 'kill', id: m.id, x: m.x, y: m.y, by: this.initiator, owner: this.initiator,
        team: this.teamId, name: m.mon.name, gold: gold, damage: {}, drops: items,
        first: first, respawned: respawned, dropId: drop ? drop.id : null,
        deadAt: m.deadAt, respawnAt: m.respawnAt,
        // p43：回合制结算面板已经展示战果，客户端对同一次击杀不再重复弹提示
        viaBattle: true
      });
      closedTickets = Claim.markWin(m, now);
      floor.checkStairsOpen();
      store.addLedger({
        ts: now, floor: this.floor, source: 'teambattle', monster: m.mon.name,
        monsterId: m.id, killer: this.initiator, team: this.teamId, first: first,
        gold: gold, items: items, mode: 'hall'
      });
      rewards = { gold: gold, exp: exp, items: items, dropId: drop ? drop.id : null, first: first, respawned: respawned };
    } else if (m && !m.dead) {
      // 失败/撤退/超时：怪物立刻满血，短暂 restoring 后开放并晋级队列
      m.hp = m.maxHp;
      m.mon.hp = m.hp;
      m.mon.maxHp = m.maxHp;
      m.damage = {};
      Claim.markRestore(m, now);
    }

    for (const mm of this.members) {
      if (mm.down || mm.hp <= 0) {
        mm.down = false;
        mm.hp = Math.max(1, Math.round(mm.hpMax * (result === 'lose' ? 0.5 : 0.3)));
      }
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
          floor.placePlayer(p);
          p.hp = Math.max(1, Math.round(p.hpMax * 0.5));
          mm.hp = p.hp;
        }
      }
      this.mgr.byPid.delete(mm.pid);
    }
    this.cur = null;
    this.phase = 'settled';
    const members = this.publicMembers();
    for (const mm of this.members) {
      const p = this.hall.players.get(mm.pid);
      if (!p) continue;
      const payload = {
        t: 'tbEnd', battleId: this.id, result: result, reason: reason || '',
        kind: this.kind, pvp: false,
        rewards: {
          gold: mm.reward ? mm.reward.gold : 0,
          exp: mm.reward ? mm.reward.exp : 0,
          items: rewards ? rewards.items : [],
          dropId: rewards ? rewards.dropId : null,
          first: rewards ? rewards.first : false
        },
        members: members,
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

  publicMembers() {
    return this.members.map(mm => {
      const skills = mm.skills || [];
      const ready = skills.find(s => s.cd <= 0);
      const cd = ready ? 0 : Math.min.apply(null, skills.map(s => s.cd));
      return {
        pid: mm.pid, name: mm.name, hero: mm.hero,
        hp: Math.round(mm.hp), hpMax: Math.round(mm.hpMax),
        row: mm.row, power: mm.power, spd: mm.spd,
        down: !!mm.down, guard: !!mm.guard,
        skillCd: cd, skillName: (ready || skills[0] || {}).name || mm.skillName,
        skillReady: !!ready,
        skills: skills.map(s => ({ id: s.id, name: s.name, cd: s.cd, cdMax: s.cdMax, mult: s.mult, ready: s.cd <= 0 })),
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
        members: this.publicMembers(),
        fx: this.fx,
        log: this.log.slice(-12),
        // p43：PvE 快照此前只下发 canAct，客户端取 b.me.skills 恒为空 -> 战技永远提示冷却
        me: {
          canAct: canAct,
          potions: mm ? mm.potions : 0,
          guard: !!(mm && mm.guard),
          skillReady: !!(mm && (mm.skills || []).some(s => s.cd <= 0)),
          skills: mm ? (mm.skills || []).map(s => ({
            id: s.id, name: s.name, cd: s.cd, cdMax: s.cdMax, mult: s.mult, ready: s.cd <= 0
          })) : []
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
    if (p.mode !== 'turn' || floor.mode !== 'turn') return this.deny(p, 'MODE_MISMATCH', '请先切换到回合制模式', targetId);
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
      this.battles.set(battle.id, battle);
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
    if (!floor) return;
    const m = floor.mons.get(String(targetId || ''));
    if (!m || !m.wait) return;
    const t = Claim.ticketOf(m, key);
    if (!t) return;
    Claim.closeTicket(m, t, 'cancel');
    this.notifyWaitClosed(m, t, 'cancel', 0);
    this.notifyWaitUpdate(m);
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
  promote(floor, m, now) {
    if (!m || !m.wait || !m.wait.tickets.length) return;
    if (m.dead || (m.claim && m.claim.state === 'in_battle')) return;
    if (m.wait.lastPromoteAt && now - m.wait.lastPromoteAt < TBC.PROMOTE_VALIDATE_MS) return;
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
  resync(session) {
    const b = this.byPid.get(session.pid);
    if (b) {
      const p = this.hall.players.get(session.pid);
      if (p) p.send(b.statePayload(session.pid));
      return;
    }
    const cached = this.endCache.get(session.pid);
    if (cached && cached.until > Date.now()) session.conn.send(cached.payload);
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
    for (const b of Array.from(this.battles.values())) b.tick(now);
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
  TeamBattle, BattleManager, TURN_MS, REVIVE_MS, POTION_LIMIT, powerOf
};
