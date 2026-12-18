/* 联机 Phase C：回合制组队战斗
   - 队伍成员在地图上点怪 → 全队进入同一场战斗，非队员不参战
   - 战力决定前后排，速度决定行动顺序；怪物每回合轮流攻击存活队员，优先前排
   - 攻击 / 技能 / 药水 / 防御 / 逃跑；15 秒未操作自动普攻；掉线 AI 托管
   - 倒地 8 秒自动复起；全队倒地判负并回该层入口
   - 结算：经验与金币平分，装备等掉落落入归属队伍的掉落袋，结果写回个人存档
   所有数值由服务端结算并广播，客户端只负责展示与选择操作。 */
const G = require('./gamedata');
const store = require('./store');
const aiProfiles = require('./aiprofiles');
const { computeStats } = require('./heroes');
const { PASSIVES } = require('./room');
const { BuffEngine } = require('./buff');
const Rng = require('./rng');

const TURN_MS = 15000;      // 每人行动时限，超时自动普攻
const ACT_DELAY = 620;      // 托管/怪物动作间隔，给客户端留演出时间
const REVIVE_MS = 8000;     // 战斗内倒地自动复起
const MAX_ROUNDS = 30;      // 超过最大回合视为撤退，避免卡死
const POTION_LIMIT = 3;     // 每场每人可用药水数（背包扣减由客户端完成）
const SKILL_CD = 2;         // 技能冷却（自身回合数）
const SKILL_MULT = 2.4;     // 技能伤害倍率
const START_RANGE = 3;      // 发起者与魔物的最大开战距离

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function rndInt(a, b) {
  a = Math.round(a); b = Math.round(b);
  if (b <= a) return a;
  return a + Math.floor(Math.random() * (b - a + 1));
}
/* 战力：与服务端属性同源，用于前后排分配与展示 */
function powerOf(st) {
  st = st || {};
  return Math.round(
    (st.hpMax || 1) * 0.45 +
    ((st.atkMin || 0) + (st.atkMax || 0)) * 4 +
    ((st.defMin || 0) + (st.defMax || 0)) * 3 +
    (st.spd || 0) * 6 + (st.crit || 0) * 8 + (st.luk || 0) * 4
  );
}

class TeamBattle {
  constructor(mgr, floor, teamId, players, monEnt, initiator) {
    this.mgr = mgr;
    this.hall = mgr.hall;
    this.floorRef = floor;
    this.id = 'tb' + (++mgr.seq);
    this.teamId = teamId;
    this.initiator = initiator.pid;
    this.floor = floor.floor;
    this.monsterId = monEnt.id;
    this.mon = monEnt.mon;
    this.hp = Math.max(1, monEnt.hp);
    this.maxHp = Math.max(1, monEnt.maxHp);
    this.round = 0;
    this.order = [];
    this.turnIdx = -1;
    this.cur = null;
    this.deadline = 0;
    this.nextAt = 0;
    this.log = [];
    this.fx = null;
    this.fxSeq = 0;
    this.rotate = 0;
    this.ended = false;
    this.startedAt = Date.now();
    /* Buff 时钟：用 tick 累加的战斗内秒数，不依赖 Date.now 做结算随机 */
    this.tSec = 0;
    this.lastTick = 0;
    this.poisonAcc = 0;
    this.monStunUntil = 0;
    this.monBuffs = BuffEngine.newState();
    this.members = players.map(p => {
      const st = p.stats || computeStats({ hero: p.hero }).stats;
      const skill = p.skill || { power: 0, mult: SKILL_MULT, name: '五雷轰顶', cd: 12, equipped: false };
      /* p30：多战技按槽位顺序进入回合制；每个战技独立冷却，槽 1 冷却中才用槽 2 */
      const srcList = (Array.isArray(skill.list) && skill.list.length) ? skill.list : [skill];
      const skills = srcList.map(s => ({
        id: s.id || '', name: String(s.name || '五雷轰顶').slice(0, 12),
        mult: clamp(Number(s.mult) || SKILL_MULT, 1, 4),
        cdRounds: clamp(Math.round((Number(s.cd) || 12) / 6), SKILL_CD, 5), cd: 0
      }));
      const first = skills[0] || { mult: SKILL_MULT, name: '五雷轰顶', cdRounds: SKILL_CD };
      return {
        pid: p.pid, name: p.name, hero: p.hero, stats: st,
        hp: Math.max(1, Math.round(p.hp || st.hpMax)),
        hpMax: Math.max(1, Math.round(p.hpMax || st.hpMax)),
        // p26：战技加成计入战力；技能倍率/名称/冷却来自单人装配
        power: powerOf(st) + (Number(skill.power) || 0), spd: st.spd || 6, row: 'front',
        skillPower: Number(skill.power) || 0,
        skills: skills,
        skillMult: first.mult,
        skillName: first.name,
        skillCdRounds: first.cdRounds,
        down: false, downAt: 0, guard: false, guardUsed: false,
        potions: POTION_LIMIT, skillCd: 0,
        offline: !p.ws, ai: !p.ws, left: false, reward: null,
        buffs: BuffEngine.newState(),
        hotAcc: 0,
        affixBuffs: Array.isArray(p.affixBuffs) ? p.affixBuffs : [],
        procBonus: st.procBonus || 0,
        procBonusByBuff: p.procBonusByBuff || {}
      };
    }).sort((a, b) => b.power - a.power);
    // 前后排按战力对半：人多时前排多一个，保证前排始终有人承伤
    const frontCount = Math.ceil(this.members.length / 2);
    this.members.forEach((mm, i) => { mm.row = i < frontCount ? 'front' : 'back'; });
  }

  member(pid) {
    for (const mm of this.members) if (mm.pid === pid) return mm;
    return null;
  }
  aliveMembers() { return this.members.filter(mm => !mm.down && !mm.left && mm.hp > 0); }
  logLine(mm, text) {
    this.log.push({ n: this.log.length + 1, text: (mm ? mm.name + ' ' : '') + text, at: Date.now() });
    if (this.log.length > 80) this.log.shift();
  }
  setFx(obj) { this.fx = Object.assign({ seq: ++this.fxSeq }, obj); }
  noticePid(pid, msg) {
    const p = this.hall.players.get(pid);
    if (p) p.send({ t: 'notice', msg: msg });
  }

  /* ---------- 回合调度 ---------- */
  begin(now) {
    this.round = 1;
    this.buildOrder();
    this.logLine(null, (this.members.length > 1 ? '全队进入战斗 · ' : '进入战斗 · ') + this.mon.name + ' 挡住了去路');
    this.nextTurn(now);
  }
  buildOrder() {
    const arr = [];
    for (const mm of this.members) {
      if (mm.down || mm.left) continue;
      arr.push({ kind: 'p', pid: mm.pid, spd: mm.spd, tie: Rng.next() });
    }
    arr.push({ kind: 'm', spd: this.mon.stats.spd || 6, tie: -1 });
    // 速度降序；同速时玩家先手（怪物 tie 固定 -1）
    arr.sort((a, b) => (b.spd - a.spd) || (b.tie - a.tie));
    this.order = arr;
  }
  nextTurn(now) {
    if (this.ended) return;
    for (let guard = 0; guard < 64; guard++) {
      this.turnIdx++;
      if (this.turnIdx >= this.order.length) {
        if (this.round >= MAX_ROUNDS) return this.finish('flee', 'timeout');
        this.round++;
        this.buildOrder();
        this.turnIdx = -1;
        if (!this.order.length) return this.finish('lose', 'down');
        continue;
      }
      const a = this.order[this.turnIdx];
      if (a.kind === 'p') {
        const mm = this.member(a.pid);
        if (!mm || mm.down || mm.left) continue;
        mm.guard = false;                      // 新回合解除上一轮防御
        if (mm.skills) for (const s of mm.skills) { if (s.cd > 0) s.cd--; }
        else if (mm.skillCd > 0) mm.skillCd--;      // 技能冷却按自身回合递减
        if (mm.offline) mm.ai = true;
        this.cur = a;
        this.deadline = now + TURN_MS;
        this.nextAt = mm.ai ? now + ACT_DELAY : 0;
        this.broadcastState();
        return;
      }
      // 怪物回合：留一点间隔，让客户端播放立绘动作
      this.cur = a;
      this.deadline = 0;
      this.nextAt = now + ACT_DELAY;
      this.broadcastState();
      return;
    }
    return this.finish('lose', 'down');
  }
  tick(now) {
    if (this.ended) return;
    // 战斗内时钟：按 tick 间隔累加，Buff 的 ICD / 持续时间都以它为准
    const dt = this.lastTick ? Math.max(0, Math.min(2, (now - this.lastTick) / 1000)) : 0;
    this.lastTick = now;
    this.tSec += dt;
    BuffEngine.tick(this.monBuffs, this.tSec);
    for (const mm of this.members) BuffEngine.tick(mm.buffs, this.tSec);
    if (dt > 0 && !this.ended) {
      // 持续伤害：中毒 / 灼烧按秒结算，受目标毒抗减免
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
      // 持续恢复：再生按秒回复生命上限的百分比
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
          if (mm.hp > before) {
            this.setFx({ kind: 'heal', pid: mm.pid, dmg: mm.hp - before });
            healed = true;
          }
        }
      }
      if (healed) this.broadcastState();
    }
    let revived = false;
    for (const mm of this.members) {
      if (mm.down && !mm.left && now - mm.downAt >= REVIVE_MS) {
        mm.down = false;
        mm.hp = Math.max(1, Math.round(mm.hpMax * 0.35));
        this.logLine(null, mm.name + ' 自行站稳，恢复了部分生命');
        this.setFx({ kind: 'revive', pid: mm.pid });
        revived = true;
      }
    }
    if (this.ended) return;
    if (revived) this.broadcastState();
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
  action(pid, action) {
    const mm = this.member(pid);
    if (!mm || mm.down || mm.left) return;
    if (!this.cur || this.cur.kind !== 'p' || this.cur.pid !== pid) {
      return this.noticePid(pid, '还没轮到你行动');
    }
    this.doAction(mm, action || 'attack', {});
  }
  doAction(mm, action, opt) {
    opt = opt || {};
    if (this.ended) return;
    if (!this.cur || this.cur.kind !== 'p' || this.cur.pid !== mm.pid) {
      if (!opt.auto) return;
    }
    const now = Date.now();
    const st = mm.stats || computeStats({ hero: mm.hero }).stats;

    if (action === 'potion') {
      if (mm.hp >= mm.hpMax) return this.noticePid(mm.pid, '生命已满，无需用药');
      if (mm.potions <= 0) return this.noticePid(mm.pid, '本场药水已用完');
      mm.potions--;
      const heal = Math.max(1, Math.round(mm.hpMax * 0.32));
      mm.hp = Math.min(mm.hpMax, mm.hp + heal);
      this.logLine(mm, '饮下药水，恢复 ' + heal + ' 生命');
      this.setFx({ kind: 'heal', pid: mm.pid, dmg: heal });
      this.broadcastState();
      return this.nextTurn(Date.now());
    }
    if (action === 'defend') {
      mm.guard = true;
      this.logLine(mm, '举盾防御，本回合受到的伤害减半');
      this.broadcastState();
      return this.nextTurn(Date.now());
    }
    if (action === 'flee') {
      const alive = this.aliveMembers();
      const avgSpd = alive.reduce((a, x) => a + x.spd, 0) / Math.max(1, alive.length);
      const chance = clamp(0.38 + (avgSpd - (this.mon.stats.spd || 6)) * 0.03 + (alive.length - 1) * 0.06, 0.2, 0.9);
      if (Rng.next() < chance) {
        this.logLine(mm, '带队撤离成功，全队脱离了战斗');
        return this.finish('flee', 'flee');
      }
      this.logLine(mm, '撤离失败（成功率 ' + Math.round(chance * 100) + '%），阵型被冲散');
      this.broadcastState();
      return this.nextTurn(Date.now());
    }

    // 普攻 / 技能：技能倍率与名称继承单人装配的战技
    let mult = 1, label = '挥出一击';
    if (action === 'skill') {
      /* p30：按槽位顺序取第一个未冷却的战技；槽 1 冷却中才用槽 2 */
      const ready = (mm.skills || []).find(s => s.cd <= 0);
      if (!ready) {
        const cd = Math.min.apply(null, (mm.skills || [{ cd: mm.skillCd }]).map(s => s.cd));
        return this.noticePid(mm.pid, '技能冷却中（' + Math.max(1, cd) + ' 回合）');
      }
      ready.cd = ready.cdRounds + 1;
      mm.skillCd = ready.cd;
      mm.skillMult = ready.mult;
      mm.skillName = ready.name;
      mult = ready.mult;
      label = '引动「' + ready.name + '」';
    }
    const passive = PASSIVES[mm.hero] || PASSIVES.sheng;
    let atkMul = 1;
    if (passive.lowHpAtk && mm.hp / Math.max(1, mm.hpMax) < 0.4) atkMul *= passive.lowHpAtk;
    // 出手即解除隐身（与单机实时战斗同一规则）
    BuffEngine.onAttack(mm.buffs);
    // 减益乘区：虚弱降低攻击、破甲降低防御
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
    this.logLine(mm, label + '，造成 ' + dmg + ' 伤害' + (crit ? '（暴击）' : '') + (luck === 'up' ? '（幸运一击）' : ''));
    this.setFx({ kind: action === 'skill' ? 'skill' : 'hit', by: mm.pid, dmg: dmg, crit: crit, luck: luck });
    // 命中后按装备词条结算 Buff 触发（幸运对抗 / procBonus / ICD / 叠加上限）
    this.procBuffs(mm);
    this.broadcastState();
    if (this.hp <= 0) return this.finish('win', 'kill');
    this.nextTurn(now);
  }

  /* 装备词条触发：每个 Buff 独立判定，与服务端 buff.js / 前端 js/buff.js 同一公式 */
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
    // 麻痹：控制期间怪物无法行动（与服务端 buff.js 的控制递减同一套计时）
    if (this.tSec < this.monStunUntil) {
      this.logLine(null, this.mon.name + ' 仍在麻痹中，无法行动');
      this.setFx({ kind: 'stun' });
      this.broadcastState();
      return this.nextTurn(now);
    }
    // 优先前排；前排全倒后轮到后排
    const front = alive.filter(x => x.row === 'front');
    const pool = front.length ? front : alive;
    const target = pool[this.rotate % pool.length];
    this.rotate++;
    // 隐身：40% 完全闪避本次攻击
    const dodge = BuffEngine.dodge(target.buffs);
    if (dodge > 0 && Rng.next() < dodge) {
      this.logLine(null, this.mon.name + ' 扑了个空 · ' + target.name + ' 借着隐身闪开');
      this.setFx({ kind: 'dodge', pid: target.pid });
      this.broadcastState();
      return this.nextTurn(now);
    }
    const st = target.stats;
    // 减益乘区：虚弱降低怪物攻击，破甲降低目标防御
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
    // 护盾优先吸收，吸完破盾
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
      // 倒地清空 Buff
      BuffEngine.clear(target.buffs);
      this.logLine(null, this.mon.name + ' 击倒了 ' + target.name + '（8 秒后自动复起）');
      this.setFx({ kind: 'down', pid: target.pid });
    } else {
      this.logLine(null, this.mon.name + ' 攻击 ' + target.name + '，造成 ' + dmg + ' 伤害' + (crit ? '（暴击）' : '') + (target.guard ? '（防御减半）' : ''));
      this.setFx({ kind: 'hurt', pid: target.pid, dmg: dmg, crit: crit });
    }
    this.broadcastState();
    if (!this.aliveMembers().length) return this.finish('lose', 'down');
    this.nextTurn(now);
  }

  /* ---------- 结束与结算 ---------- */
  finish(result, reason) {
    if (this.ended) return;
    this.ended = true;
    // 战斗结束清空所有 Buff，下一次开战从零开始
    BuffEngine.clear(this.monBuffs);
    for (const mm of this.members) BuffEngine.clear(mm.buffs);
    const now = Date.now();
    const floor = this.floorRef;
    const m = floor.mons.get(this.monsterId);
    let rewards = null, drop = null;

    if (result === 'win' && m && !m.dead) {
      m.dead = true;
      m.lock = null;
      m.inBattle = null;
      const first = store.markFirstKill(this.initiator, this.floor, this.hall.cycleNow());
      const roller = G.rollMonsterDrop(m.mon, this.floor);
      const gold = Math.round(roller.gold || 0);
      const items = [];
      // 防刷与地图击杀一致：每层每周期首杀才有完整掉落，其余只给金币
      if (first) {
        if (roller.diamond) items.push({ kind: 'diamond', count: roller.diamond });
        roller.equips.forEach(t => { if (t) items.push({ kind: 'equip', tplId: t }); });
        roller.potions.forEach(x => items.push({ kind: 'potion', id: x.id, count: x.count }));
        (roller.chests || []).forEach(lv => items.push({ kind: 'chest', level: lv }));
      }
      const exp = Math.round((m.mon.level || 1) * 6 + (m.mon.tier || 0) * 40 + this.floor * 2);
      const n = Math.max(1, this.members.length);
      const goldShare = Math.floor(gold / n);
      const expShare = Math.floor(exp / n);
      // 金币与经验平分（零头给战力最高者），装备等进入队伍掉落袋
      this.members.forEach((mm, i) => {
        mm.reward = {
          gold: goldShare + (i === 0 ? gold - goldShare * n : 0),
          exp: expShare + (i === 0 ? exp - expShare * n : 0)
        };
      });
      // p33：AI 队友的收益只进虚拟钱包，不进真人经济
      for (const mm of this.members) {
        const bp = this.hall.players.get(mm.pid);
        if (!bp || !bp.bot) continue;
        bp.wallet = (bp.wallet || 0) + (mm.reward.gold || 0);
        bp.kills = (bp.kills || 0) + 1;
        if (bp.floor && typeof bp.floor.botGainExp === 'function') bp.floor.botGainExp(bp, mm.reward.exp || 0);
        // p34：AI 队友收益写回档案（虚拟钱包，不进真人经济）
        aiProfiles.save(bp.profId || bp.pid, {
          wallet: bp.wallet, exp: bp.exp || 0, kills: bp.kills,
          level: bp.level, floor: bp.floor ? bp.floor.floor : null
        });
      }
      if (items.length) drop = floor.spawnDrop(m, this.initiator, this.teamId, items);
      floor.broadcast({
        t: 'kill', id: m.id, x: m.x, y: m.y, by: this.initiator, owner: this.initiator,
        team: this.teamId, name: m.mon.name, gold: gold, damage: {}, drops: items,
        first: first, dropId: drop ? drop.id : null
      });
      floor.checkStairsOpen();
      store.addLedger({
        ts: now, floor: this.floor, source: 'teambattle', monster: m.mon.name,
        monsterId: m.id, killer: this.initiator, team: this.teamId, first: first,
        gold: gold, items: items, mode: 'hall'
      });
      rewards = { gold: gold, exp: exp, items: items, dropId: drop ? drop.id : null, first: first };
    }

    // 撤退/失败：把剩余血量写回地图上的魔物，避免逃跑后怪物回满血
    if (m && !m.dead && result !== 'win') m.hp = Math.max(1, Math.round(this.hp));
    // 倒地成员结算时统一救起：胜利/撤退回到 30%，失败回入口半血
    for (const mm of this.members) {
      if (mm.down || mm.hp <= 0) {
        mm.down = false;
        mm.hp = Math.max(1, Math.round(mm.hpMax * (result === 'lose' ? 0.5 : 0.3)));
      }
    }
    for (const mm of this.members) {
      const p = this.hall.players.get(mm.pid);
      p && (p.battleId = null);
      if (p) {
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
    if (m && m.inBattle === this.id) m.inBattle = null;
    const members = this.publicMembers();
    for (const mm of this.members) {
      const p = this.hall.players.get(mm.pid);
      if (!p) continue;
      p.send({
        t: 'tbEnd', battleId: this.id, result: result, reason: reason || '',
        rewards: {
          gold: mm.reward ? mm.reward.gold : 0,
          exp: mm.reward ? mm.reward.exp : 0,
          items: rewards ? rewards.items : [],
          dropId: rewards ? rewards.dropId : null,
          first: rewards ? rewards.first : false
        },
        members: members,
        monster: { name: this.mon.name, level: this.mon.level || 1, tier: this.mon.tier || 0 },
        log: this.log.slice(-10)
      });
    }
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
    if (this.cur && this.cur.kind === 'p' && this.cur.pid === pid) this.nextTurn(Date.now());
    else this.broadcastState();
  }

  publicMembers() {
    return this.members.map(mm => {
      const skills = mm.skills || [{ name: mm.skillName, cd: mm.skillCd }];
      const ready = skills.find(s => s.cd <= 0);
      const cd = ready ? 0 : Math.min.apply(null, skills.map(s => s.cd));
      return {
        pid: mm.pid, name: mm.name, hero: mm.hero,
        hp: Math.round(mm.hp), hpMax: Math.round(mm.hpMax),
        row: mm.row, power: mm.power, spd: mm.spd,
        down: !!mm.down, guard: !!mm.guard,
        skillCd: cd, skillName: (ready || skills[0] || {}).name || mm.skillName,
        skillReady: !!ready,
        skills: skills.map(s => ({ name: s.name, cd: s.cd })),
        potions: mm.potions, offline: !!mm.offline, ai: !!mm.ai,
        buffs: BuffEngine.snapshot(mm.buffs, this.tSec)
      };
    });
  }
  statePayload(pid) {
    const now = Date.now();
    return {
      t: 'tbState', you: pid,
      battle: {
        id: this.id, floor: this.floor, round: this.round,
        monster: {
          id: this.monsterId, name: this.mon.name, level: this.mon.level || 1,
          tier: this.mon.tier || 0, sprite: this.mon.sprite, hp: this.hp, maxHp: this.maxHp,
          bossLabel: this.mon.bossLabel || '',
          buffs: BuffEngine.snapshot(this.monBuffs, this.tSec)
        },
        order: this.order.map(a => a.kind === 'p'
          ? { kind: 'p', pid: a.pid, name: (this.member(a.pid) || {}).name || '', hero: (this.member(a.pid) || {}).hero || 'sheng' }
          : { kind: 'm', name: this.mon.name }),
        turn: this.cur ? { kind: this.cur.kind, pid: this.cur.pid || '', index: this.turnIdx, total: this.order.length } : null,
        turnMs: TURN_MS,
        remain: this.deadline ? Math.max(0, this.deadline - now) : 0,
        members: this.publicMembers(),
        fx: this.fx,
        log: this.log.slice(-8)
      }
    };
  }
  broadcastState() {
    if (this.ended) return;
    // 地图上的同一只魔物同步血量，避免撤退后回满血
    const ent = this.floorRef.mons.get(this.monsterId);
    if (ent && !ent.dead) ent.hp = Math.max(0, Math.round(this.hp));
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
    this.seq = 0;
  }
  get(pid) { return this.byPid.get(pid) || null; }
  remove(battle) { this.battles.delete(battle.id); }

  start(session, targetId) {
    const hall = this.hall;
    const p = hall.players.get(session.pid);
    if (!p || !p.floor || p.down) return;
    const floor = p.floor;
    const m = floor.mons.get(targetId);
    if (!m || m.dead) return p.send({ t: 'notice', msg: '这只魔物已经倒下了' });
    if (m.inBattle) return p.send({ t: 'notice', msg: '这只魔物正在另一场战斗中' });
    if (p.battleId) return;
    if (Math.max(Math.abs(m.x - p.x), Math.abs(m.y - p.y)) > START_RANGE) {
      return p.send({ t: 'notice', msg: '距离太远，先靠近魔物再开战' });
    }
    const key = hall.teamKey(p);
    if (m.lock && m.lock.team !== key && m.lock.until > Date.now() && floor.teamAliveOnFloor(m.lock.team)) {
      return p.send({ t: 'notice', msg: '这只魔物已被另一支队伍锁定' });
    }
    // p38：回合制模式单人也能开战；有队伍时同层在线队友一起参战
    const team = p.teamId ? hall.teams.get(p.teamId) : null;
    const mates = [];
    if (team) {
      for (const pid of team.members) {
        const q = hall.players.get(pid);
        if (!q || q.floor !== floor) continue;
        if (!q.ws && !q.bot) continue;
        if (q.battleId) return p.send({ t: 'notice', msg: '队友正在另一场战斗中' });
        mates.push(q);
      }
    } else {
      mates.push(p);
    }
    if (mates.length < 1) {
      return p.send({ t: 'notice', msg: '附近没有可参战的玩家' });
    }
    const battle = new TeamBattle(this, floor, team ? team.id : null, mates, m, p);
    this.battles.set(battle.id, battle);
    for (const q of mates) {
      q.battleId = battle.id;
      q.lastAttack = 0;
      this.byPid.set(q.pid, battle);
    }
    m.inBattle = battle.id;
    m.lock = { team: key, until: Date.now() + 15000 };
    battle.begin(Date.now());
    for (const q of mates) {
      if (q.pid !== p.pid) q.send({ t: 'notice', msg: '全队进入战斗 · ' + m.mon.name });
    }
  }
  act(session, msg) {
    const b = this.byPid.get(session.pid);
    if (!b) return;
    b.action(session.pid, String(msg.action || 'attack'));
  }
  resync(session) {
    const b = this.byPid.get(session.pid);
    if (!b) return;
    const p = this.hall.players.get(session.pid);
    if (p) p.send(b.statePayload(session.pid));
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
    if (!mm) return;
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
  }
}

module.exports = { TeamBattle, BattleManager, TURN_MS, REVIVE_MS, SKILL_CD, POTION_LIMIT, powerOf };
