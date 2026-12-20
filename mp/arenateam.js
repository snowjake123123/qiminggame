/* p80：竞技场同屏组队对战（2v2 / 3v3 / 4v4，服务端权威）
   - 双队全员同场：每人独立立绘/血量/站位，我方朝右、对方朝左由客户端表现
   - 全局速度序出手，每回合必须选择一个敌方存活成员作为目标
   - 普攻 / 战技 / 防御 / 药水 / 逃跑 / 认输沿用回合制规则
   - 倒地不能行动，可由队友「回春诀」或「还魂丹」救起；全队倒地判负
   - 断线 AI 托管、超时自动普攻、回合看门狗与整体卡死看门狗
   - 结束回竞技场地图，清理 pkBusy，结算双方伤害/治疗/救援/MVP */
const store = require('./store');
const aiProfiles = require('./aiprofiles');
const { BuffEngine } = require('./buff');
const { PASSIVES } = require('./room');
const Rng = require('./rng');
const TBC = require('./tbconfig');
/* p98：团队战结算幂等（battleId + arena-team） */
const { KINDS } = require('./battle-integrity');
/* p99：观战关键帧签名（回合开始 / 全员倒地状态变化） */
const { frameKeySig } = require('./spectate');

const TURN_MS = TBC.TURN_MS;
const ACT_DELAY = TBC.ACT_DELAY;
const MAX_ROUNDS = TBC.MAX_ROUNDS_PVP;
const START_RANGE_TEXT = '2–4 人';
const DMG_MUL = 4;
const POTION_LIMIT = TBC.POTION_LIMIT_PVP;
const REVIVE_HP_SKILL = TBC.REVIVE_HP_SKILL;
const REVIVE_HP_ITEM = TBC.REVIVE_HP_ITEM;
const REVIVE_SKILL_USES = Math.max(1, Number(TBC.REVIVE_SKILL_USES) || 2);
const HEAL_RANGE = TBC.HEAL_SKILL_RANGE;
const ITEM_RANGE = TBC.REVIVE_ITEM_RANGE;
const RESCUE_IMMUNITY_MS = TBC.RESCUE_IMMUNITY_MS;
const PROTECT_RANGE = TBC.PROTECT_RANGE;
const PROTECT_TRANSFER = TBC.PROTECT_TRANSFER;
const PROTECT_REDUCE = TBC.PROTECT_REDUCE;
/* 固定站位：1 人 F1，2 人 F1+B1，3 人 F1+F2+B1，4 人 F1+F2+B1+B2 */
const SLOT_MAP = { 1: [0], 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 3] };

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function rndInt(a, b) {
  a = Math.round(Number(a) || 0); b = Math.round(Number(b) || 0);
  if (b <= a) return a;
  return a + Math.floor(Math.random() * (b - a + 1));
}
function nowMs() { return Date.now(); }
function cheb(a, b) { return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)); }
function slotDistance(a, b) {
  if (!a || !b) return 9;
  const ra = a.row === 'front' ? 0 : 1, rb = b.row === 'front' ? 0 : 1;
  return Math.abs(ra - rb) * 2 + Math.abs((a.col || 0) - (b.col || 0));
}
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

class ArenaTeamBattle {
  constructor(arena, teamA, teamB, opts) {
    opts = opts || {};
    if (!arena || !teamA || !teamB) throw new Error('team battle require two teams');
    this.arena = arena;
    this.hall = arena.hall;
    this.id = 'at' + (++arena.seq);
    this.kind = 'arena-team';
    this.teamBattle = true;
    this.arenaMode = true;
    this.pvp = true;
    this.phase = 'init';
    this.round = 0;
    this.maxRounds = MAX_ROUNDS;
    this.order = [];
    this.turnIdx = -1;
    this.turnSeq = 0;
    this.cur = null;
    this.deadline = 0;
    this.nextAt = 0;
    this.turnStartedAt = 0;
    this.forceTurns = 0;
    this.lastProgressAt = nowMs();
    this.startedAt = this.lastProgressAt;
    this.log = [];
    this.fx = null;
    this.fxSeq = 0;
    this.tSec = nowMs() / 1000;
    this.lastTick = 0;
    this.ended = false;
    this.leaderPid = teamA.leader || (teamA.pids[0] || '');
    this.teams = [];
    this.members = [];

    const raw = [teamA, teamB];
    for (let side = 0; side < 2; side++) {
      const t = raw[side] || {};
      const pids = Array.from(new Set((t.pids || []).map(String))).slice(0, 4);
      const built = [];
      for (const pid of pids) {
        const p = this.arena.player(pid);
        if (!p) continue;
        const mm = this.buildMember(p, side);
        if (mm) built.push(mm);
      }
      built.sort((a, b) => (b.pid === t.leader ? 1 : 0) - (a.pid === t.leader ? 1 : 0) || b.power - a.power);
      const slots = SLOT_MAP[clamp(built.length, 1, 4)] || SLOT_MAP[4];
      built.forEach((mm, i) => {
        mm.slot = slots[i] != null ? slots[i] : i;
        mm.row = mm.slot < 2 ? 'front' : 'back';
        mm.col = mm.slot % 2;
        mm.leader = mm.pid === t.leader;
        mm.teamId = t.teamId || null;
      });
      this.members = this.members.concat(built);
      this.teams.push({
        teamId: t.teamId || null,
        leader: t.leader || '',
        name: t.name || ('队伍' + (side + 1)),
        side: side,
        pids: built.map(x => x.pid),
        size: built.length
      });
    }
    if (this.teams[0].size < 2 || this.teams[1].size < 2) throw new Error('team battle need at least 2 members each side');
  }

  buildMember(p, side) {
    let mm;
    try { mm = this.arena.makeMember(p); } catch (e) { mm = null; }
    if (!mm) return null;
    mm.side = side;
    mm.teamId = this.teams && this.teams[side] ? this.teams[side].teamId : (p.teamId || null);
    mm.potions = POTION_LIMIT;
    mm.down = false;
    mm.downAt = 0;
    mm.downRound = 0;
    mm.guard = false;
    mm.guardUsed = false;
    mm.left = false;
    mm.acted = false;
    mm.afkCount = 0;
    mm.afk = false;
    mm.autoRounds = 0;
    mm.reviveCount = 0;
    mm.rescueCd = 0;
    mm.rescueImmuneUntil = 0;
    mm.lastRescueBy = null;
    mm.protectPid = null;
    mm.protectedBy = null;
    mm.learnSpring = !!p.learnSpring;
    mm.reviveSkills = mm.learnSpring ? REVIVE_SKILL_USES : 0;
    mm.reviveItems = Math.max(0, Math.round(Number(p.revivePills) || 0));
    mm.stat = { damage: 0, heal: 0, rescue: 0, damageTaken: 0 };
    mm.offline = !p.bot && !p.ws;
    mm.ai = !!p.bot;
    mm.leader = false;
    mm.row = 'front';
    mm.col = 0;
    mm.slot = 0;
    return mm;
  }

  member(pid) { for (const mm of this.members) if (mm.pid === String(pid)) return mm; return null; }
  sideMembers(side) { return this.members.filter(mm => mm.side === side); }
  aliveMembers(side) { return this.members.filter(mm => (side == null || mm.side === side) && !mm.left && !mm.down && mm.hp > 0); }
  allDown(side) { return this.sideMembers(side).length > 0 && this.aliveMembers(side).length === 0; }
  otherSide(side) { return side === 0 ? 1 : 0; }
  teamName(side) { return (this.teams[side] && this.teams[side].name) || ('队伍' + (side + 1)); }
  logLine(mm, text) {
    this.log.push({ n: this.log.length + 1, text: (mm ? mm.name + ' ' : '') + text, at: nowMs() });
    if (this.log.length > 160) this.log.shift();
  }
  setFx(obj) { this.fx = Object.assign({ seq: ++this.fxSeq }, obj); }
  send(pid, obj) { try { this.arena.send(pid, obj); } catch (e) { /* 断线时忽略 */ } }
  deny(pid, code, msg) { this.send(pid, { t: 'tbDenied', code: code, msg: msg || '' }); }

  /* ---------- 回合调度 ---------- */
  begin(now) {
    now = now || nowMs();
    this.round = 1;
    this.phase = 'turn';
    /* p99：同屏团队战登记观战（列表可见 2v2/3v3/4v4，首帧为关键帧） */
    this.specAttach();
    this.buildOrder();
    this.logLine(null, this.teamName(0) + '（' + this.teams[0].size + ' 人）对阵 ' + this.teamName(1) + '（' + this.teams[1].size + ' 人）');
    this.logLine(null, '规则：' + START_RANGE_TEXT + ' 同屏 · 速度序行动 · 倒地可由队友救起 · 全队倒地判负');
    this.nextTurn(now);
  }
  buildOrder() {
    const arr = [];
    for (const mm of this.members) {
      if (mm.down || mm.left || mm.hp <= 0) continue;
      arr.push({ kind: 'p', pid: mm.pid, name: mm.name, hero: mm.hero, spd: mm.spd || 6, side: mm.side, tie: Rng.next(), alive: true });
    }
    arr.sort((a, b) => (b.spd - a.spd) || (b.tie - a.tie));
    this.order = arr;
    this.turnIdx = -1;
  }
  nextTurn(now) {
    if (this.ended) return;
    now = now || nowMs();
    for (let guard = 0; guard < 128; guard++) {
      this.turnIdx++;
      if (this.turnIdx >= this.order.length) {
        if (this.round >= this.maxRounds) return this.finishByHp('rounds');
        this.round++;
        this.buildOrder();
        this.turnIdx = -1;
        if (!this.order.length) return this.finishByHp('down');
        continue;
      }
      const a = this.order[this.turnIdx];
      const mm = this.member(a.pid);
      if (!mm || mm.down || mm.left || mm.hp <= 0) continue;
      if (mm.protectPid) {
        const ward = this.member(mm.protectPid);
        if (ward && ward.protectedBy === mm.pid) ward.protectedBy = null;
        mm.protectPid = null;
      }
      mm.guard = false;
      mm.acted = false;
      for (const s of (mm.skills || [])) if (s && s.cd > 0) s.cd--;
      if (mm.rescueCd > 0) mm.rescueCd--;
      if (mm.offline) mm.ai = true;
      this.cur = a;
      this.turnSeq++;
      this.phase = 'turn';
      this.deadline = now + TURN_MS;
      this.nextAt = (mm.ai || mm.autoRounds > 0) ? now + ACT_DELAY : 0;
      this.turnStartedAt = now;
      this.forceTurns = 0;
      this.lastProgressAt = now;
      this.broadcast();
      return;
    }
    return this.finishByHp('stall');
  }
  tick(now) {
    if (this.ended) return;
    now = now || nowMs();
    this.lastTick = now;
    /* Buff 使用绝对秒时间，与客户端/1v1 竞技场保持同一语义 */
    this.tSec = now / 1000;
    for (const mm of this.members) BuffEngine.tick(mm.buffs, this.tSec);
    if (this.ended) return;

    if (now - (this.lastProgressAt || this.startedAt) >= TBC.BATTLE_STALL_MS) {
      return this.finishByHp('stall');
    }
    const turnAge = now - (this.turnStartedAt || this.startedAt || now);
    if (turnAge > TURN_MS + 4000) {
      this.forceTurns = (this.forceTurns || 0) + 1;
      if (turnAge > TURN_MS * 3 || this.forceTurns > 6) {
        console.error('[arena-team] force end battle=' + this.id + ' round=' + this.round + ' seq=' + this.turnSeq + ' age=' + Math.round(turnAge));
        return this.finishByHp('turnTimeout');
      }
      this.logLine(null, '回合超时，强制推进（第 ' + this.round + ' 回合）');
      if (!this.cur) return this.nextTurn(now);
      const fm = this.member(this.cur.pid);
      if (!fm || fm.down || fm.left || fm.hp <= 0) return this.nextTurn(now);
      const seqBefore = this.turnSeq;
      if (fm.ai || fm.autoRounds > 0) {
        try { fm.ai ? this.aiAct(fm) : this.autoAct(fm); } catch (e) { console.error('[arena-team] auto act error', e && e.message); }
        if (this.ended || this.turnSeq !== seqBefore) return;
      }
      return this.doAction(fm, 'attack', { auto: true, timeout: true, targetPid: (this.pickEnemy(fm) || {}).pid });
    }
    if (!this.cur) { this.nextTurn(now); return; }
    const mm = this.member(this.cur.pid);
    if (!mm || mm.down || mm.left || mm.hp <= 0) { this.nextTurn(now); return; }
    if (mm.acted && now - (this.lastProgressAt || 0) > 1500) return this.nextTurn(now);
    if (mm.ai || mm.offline) { if (now >= (this.nextAt || 0)) this.aiAct(mm); return; }
    if (mm.autoRounds > 0) { if (now >= (this.nextAt || 0)) this.autoAct(mm); return; }
    if (this.deadline && now >= this.deadline) {
      this.doAction(mm, 'attack', { auto: true, timeout: true, targetPid: (this.pickEnemy(mm) || {}).pid });
    }
  }

  /* ---------- 玩家操作（只接受意图，全部在服务端结算） ---------- */
  action(pid, msg) {
    msg = msg || {};
    const mm = this.member(pid);
    if (!mm || mm.left) return this.deny(pid, 'PLAYER_INVALID', '你已不在战斗中');
    if (this.ended) return this.deny(pid, 'BATTLE_ENDED', '战斗已结束');
    const action = String(msg.action || 'attack');
    if (action === 'forfeit') {
      this.logLine(mm, '选择认输，退出了团队战');
      return this.finish(this.otherSide(mm.side), 'forfeit', '认输');
    }
    if (action === 'flee') {
      /* 逃跑仅队长发起；PvP 中视为全队撤离，撤离方判负 */
      if (this.teams[mm.side] && this.teams[mm.side].leader && this.teams[mm.side].leader !== mm.pid) {
        return this.deny(mm.pid, 'NOT_LEADER', '只有队长可以发起逃跑');
      }
      return this.finish(this.otherSide(mm.side), 'flee', '全队撤离');
    }
    if (mm.down) return this.deny(pid, 'PLAYER_INVALID', '你已倒地，无法行动');
    if (mm.left) return this.deny(pid, 'PLAYER_INVALID', '你已离场');
    const myTurn = !!(this.cur && this.cur.pid === mm.pid);
    if (!myTurn) return this.deny(pid, 'NOT_YOUR_TURN', '还没轮到你行动');
    if (msg.turnSeq != null && Number(msg.turnSeq) !== this.turnSeq) {
      this.send(pid, this.stateFor(pid));
      return this.deny(pid, 'TURN_STALE', '回合已变化，已同步最新状态');
    }
    if (mm.acted) {
      this.send(pid, this.stateFor(pid));
      return this.deny(pid, 'NOT_YOUR_TURN', '本回合已经行动');
    }
    if (['attack', 'skill', 'defend', 'potion', 'flee', 'forfeit', 'rescue', 'protect'].indexOf(action) < 0) {
      return this.deny(pid, 'TARGET_INVALID', '未知动作');
    }
    const targetPid = msg.target && msg.target.pid ? String(msg.target.pid) : '';
    const target = targetPid ? this.member(targetPid) : null;

    if (action === 'rescue' || action === 'protect') {
      if (!target || target.side !== mm.side) return this.deny(pid, 'TARGET_INVALID', '请选择己方队友');
      if (action === 'rescue' && target.pid === mm.pid) return this.deny(pid, 'TARGET_INVALID', '不能让队友救自己，请等待队友救援');
    } else if (action === 'attack' || action === 'skill') {
      let skill = null;
      if (action === 'skill') {
        skill = this.pickSkill(mm, msg.skillId);
        if (!skill) return this.deny(pid, 'SKILL_COOLDOWN', '技能冷却中');
      }
      const needEnemy = action === 'attack' || !skill || !skill.cat || skill.cat === 'dmg';
      if (needEnemy) {
        if (!target) return this.deny(pid, 'TARGET_INVALID', '请选择敌方目标');
        if (target.side === mm.side) return this.deny(pid, 'TARGET_INVALID', '不能攻击己方队友');
        if (target.down || target.left || target.hp <= 0) return this.deny(pid, 'TARGET_DEAD', '目标已倒地，请选择其他敌人');
      }
    }
    this.doAction(mm, action, {
      skillId: msg.skillId,
      targetPid: targetPid,
      method: msg.method,
      itemId: msg.itemId,
      turnSeq: msg.turnSeq
    });
  }

  pickSkill(mm, skillId) {
    const list = (mm.skills || []).filter(Boolean);
    if (skillId) {
      const wanted = list.find(s => s.id === skillId);
      if (wanted && wanted.cd <= 0) return wanted;
      return null;
    }
    return list.find(s => s.cd <= 0) || null;
  }
  pickEnemy(mm) {
    const alive = this.aliveMembers(this.otherSide(mm.side));
    if (!alive.length) return null;
    /* AI 优先集火残血目标，真人超时自动普攻也按同一规则 */
    return alive.slice().sort((a, b) => (a.hp / Math.max(1, a.hpMax)) - (b.hp / Math.max(1, b.hpMax)))[0];
  }
  autoStep(mm, fn) {
    const seq = this.turnSeq;
    const r = fn();
    if (!this.ended && this.turnSeq === seq && this.cur && this.cur.pid === mm.pid) {
      return this.doAction(mm, 'attack', { auto: true, targetPid: (this.pickEnemy(mm) || {}).pid });
    }
    return r;
  }
  aiAct(mm) {
    if (this.ended || !mm) return;
    const downs = this.sideMembers(mm.side).filter(x => x.down && !x.left);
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
    if (ready) return this.autoStep(mm, () => this.doAction(mm, 'skill', { auto: true, skillId: ready.id, targetPid: (this.pickEnemy(mm) || {}).pid }));
    return this.doAction(mm, 'attack', { auto: true, targetPid: (this.pickEnemy(mm) || {}).pid });
  }
  autoAct(mm) {
    if (this.ended || !mm) return;
    if (mm.down || mm.left || mm.hp <= 0) { mm.autoRounds = 0; return; }
    mm.autoRounds = Math.max(0, mm.autoRounds - 1);
    if (mm.learnSpring && (mm.reviveSkills || 0) > 0 && mm.rescueCd <= 0) {
      const t = this.sideMembers(mm.side).find(x => x.down && !x.left && slotDistance(mm, x) <= HEAL_RANGE);
      if (t) return this.autoStep(mm, () => this.doAction(mm, 'rescue', { auto: true, method: 'skill', targetPid: t.pid }));
    }
    return this.aiAct(mm);
  }

  doAction(mm, action, opt) {
    opt = opt || {};
    if (this.ended) return;
    if (!opt.auto && (!this.cur || this.cur.pid !== mm.pid)) return;
    if (mm.left) return this.deny(mm.pid, 'RESCUER_DOWN', '你已离场，无法行动');
    if (mm.down && !opt.self) return this.deny(mm.pid, 'RESCUER_DOWN', '你已倒地，无法行动');
    const now = nowMs();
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
      this.broadcast();
      return this.nextTurn(now);
    }
    if (action === 'defend') {
      mm.guard = true;
      mm.acted = true;
      this.logLine(mm, '举盾防御，本回合受到的伤害减半');
      this.lastProgressAt = now;
      this.broadcast();
      return this.nextTurn(now);
    }
    if (action === 'rescue') {
      const method = opt.method === 'item' ? 'item' : 'skill';
      const target = this.member(opt.targetPid);
      if (!target || target.side !== mm.side) return this.deny(mm.pid, 'TARGET_NOT_MEMBER', '目标不是己方队友');
      if (target.pid === mm.pid) return this.deny(mm.pid, 'TARGET_INVALID', '不能对自己施展救援');
      if (!target.down) return this.deny(mm.pid, 'TARGET_NOT_DOWN', '目标未倒地，无需复活');
      if (target.rescueImmuneUntil && now < target.rescueImmuneUntil) return this.deny(mm.pid, 'RESCUE_LOCKED', '目标刚被救起，稍后再试');
      let ratio = REVIVE_HP_SKILL, label = '施展「回春诀」';
      if (method === 'skill') {
        if (!mm.learnSpring) return this.deny(mm.pid, 'NOT_LEARNED', '尚未学会「回春诀」，无法施展救援');
        if ((mm.reviveSkills || 0) <= 0) return this.deny(mm.pid, 'NO_REVIVE_SKILL', '本场回春诀已用完（每场 ' + REVIVE_SKILL_USES + ' 次）');
        if (mm.rescueCd > 0) return this.deny(mm.pid, 'SKILL_COOLDOWN', '回春诀冷却中（' + mm.rescueCd + ' 回合）');
        if (slotDistance(mm, target) > HEAL_RANGE) return this.deny(mm.pid, 'RESCUE_OUT_OF_RANGE', '站位距离过远，回春诀够不到目标');
        mm.reviveSkills--;
        mm.rescueCd = TBC.HEAL_SKILL_CD + 1;
      } else {
        if (mm.reviveItems <= 0) return this.deny(mm.pid, 'NO_REVIVE_ITEM', '还魂丹已用完');
        if (slotDistance(mm, target) > ITEM_RANGE) return this.deny(mm.pid, 'RESCUE_OUT_OF_RANGE', '距离过远，还魂丹递不到');
        mm.reviveItems--;
        this.consumeReviveItem(mm);
        ratio = REVIVE_HP_ITEM;
        label = '喂下还魂丹';
      }
      const gain = Math.max(1, Math.round(target.hpMax * ratio));
      target.down = false;
      target.hp = gain;
      target.downAt = 0;
      target.downRound = 0;
      target.reviveCount = (target.reviveCount || 0) + 1;
      target.rescueImmuneUntil = now + RESCUE_IMMUNITY_MS;
      target.lastRescueBy = mm.pid;
      BuffEngine.clear(target.buffs);
      mm.acted = true;
      mm.stat.rescue += 1;
      mm.stat.heal += gain;
      this.lastProgressAt = now;
      this.logLine(mm, label + '，' + target.name + ' 重新站起（恢复 ' + gain + ' 生命）');
      this.setFx({ kind: 'revive', pid: target.pid, by: mm.pid, dmg: gain });
      this.broadcast();
      return this.nextTurn(now);
    }
    if (action === 'protect') {
      const target = this.member(opt.targetPid);
      if (!target || target.side !== mm.side) return this.deny(mm.pid, 'TARGET_NOT_MEMBER', '目标不是己方队友');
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
      this.broadcast();
      return this.nextTurn(now);
    }
    if (action === 'flee' || action === 'forfeit') {
      this.logLine(mm, '选择' + (action === 'forfeit' ? '认输' : '撤离') + '，退出了团队战');
      return this.finish(this.otherSide(mm.side), action, action === 'forfeit' ? '认输' : '全队撤离');
    }

    let mult = 1, label = '挥出一击';
    let ready = null;
    if (action === 'skill') {
      ready = this.pickSkill(mm, opt.skillId);
      if (!ready) return this.deny(mm.pid, 'SKILL_COOLDOWN', '技能冷却中');
      ready.cd = ready.cdRounds + 1;
      mm.skillCd = ready.cd;
      mm.skillName = ready.name;
      if (ready.cat === 'heal' || ready.cat === 'clean' || ready.cat === 'buff') {
        let cleared = 0, heal = 0;
        if (ready.cat === 'clean') cleared = clearDebuffs(mm.buffs);
        if (ready.cat !== 'buff') {
          heal = Math.max(0, Math.round(mm.hpMax * (ready.healPct || 0)));
          mm.hp = Math.min(mm.hpMax, mm.hp + heal);
          mm.stat.heal += heal;
        }
        if (ready.buffId) BuffEngine.apply(mm.buffs, ready.buffId, now / 1000, { hpMax: mm.hpMax });
        mm.acted = true;
        this.lastProgressAt = now;
        this.logLine(mm, '引动「' + ready.name + '」' + (cleared ? '，净化 ' + cleared + ' 个减益' : '') + (heal ? '，回复 ' + heal + ' 生命' : '') + (ready.cat === 'buff' ? '，获得增益' : ''));
        this.setFx({ kind: ready.cat === 'buff' ? 'buff' : 'heal', pid: mm.pid, dmg: heal, name: ready.name });
        this.broadcast();
        return this.nextTurn(now);
      }
      mult = ready.mult;
      label = '引动「' + ready.name + '」';
    }

    const target = this.member(opt.targetPid);
    if (!target) return this.deny(mm.pid, 'TARGET_INVALID', '请选择敌方目标');
    if (target.side === mm.side) return this.deny(mm.pid, 'TARGET_INVALID', '不能攻击己方队友');
    if (target.down || target.left || target.hp <= 0) return this.deny(mm.pid, 'TARGET_DEAD', '目标已倒地，请选择其他敌人');
    const st = mm.stats || {};
    const passive = PASSIVES[mm.hero] || PASSIVES.sheng || {};
    let atkMul = 1;
    if (passive.lowHpAtk && mm.hp / Math.max(1, mm.hpMax) < 0.4) atkMul *= passive.lowHpAtk;
    const buffAtkMul = skillUp(mm.buffs, 'atkUp');
    const buffDefMul = skillUp(target.buffs, 'defUp');
    let dmg = rndInt(st.atkMin * atkMul * buffAtkMul * mult, st.atkMax * atkMul * buffAtkMul * mult) -
      rndInt((target.stats.defMin || 0) * buffDefMul, (target.stats.defMax || 0) * buffDefMul);
    dmg = Math.max(1, dmg);
    let crit = false;
    if (Rng.chance(st.crit || 0)) { crit = true; dmg *= passive.critMul || 2; }
    let luck = 'none';
    const diff = Math.round((st.luk || 0) - (target.stats.luk || 0));
    if (diff > 0 && Rng.chance(diff)) { luck = 'up'; dmg *= 2; }
    else if (diff < 0 && Rng.chance(-diff)) { luck = 'heal'; dmg = 0; }
    dmg = Math.round(dmg);
    if (opt.timeout) label = '久未操作，自动普攻';
    const dp = PASSIVES[target.hero] || {};
    let mul = 1;
    if (dp.reduce) mul *= (1 - dp.reduce);
    if (dp.firstHitReduce && !target.guardUsed) { mul *= (1 - dp.firstHitReduce); target.guardUsed = true; }
    if (target.guard) mul *= 0.5;
    dmg = Math.max(1, Math.round(dmg * mul * DMG_MUL));

    /* 保护：目标被队友保护时转移 50% 伤害，保护者再减 30% */
    let guardText = '';
    const ward = target.protectedBy ? this.member(target.protectedBy) : null;
    if (ward && ward !== target && !ward.down && !ward.left && ward.hp > 0) {
      const transfer = Math.max(1, Math.round(dmg * PROTECT_TRANSFER));
      dmg = Math.max(1, Math.round(dmg * (1 - PROTECT_TRANSFER)));
      const wardDmg = Math.max(1, Math.round(transfer * (1 - PROTECT_REDUCE)));
      ward.hp = Math.max(0, ward.hp - wardDmg);
      ward.stat.damageTaken += wardDmg;
      this.logLine(null, ward.name + ' 替 ' + target.name + ' 挡下 ' + wardDmg + ' 点伤害');
      this.setFx({ kind: 'hurt', pid: ward.pid, dmg: wardDmg });
      if (ward.hp <= 0) {
        const end = this.applyDown(ward);
        if (end) return;
      }
    } else if (target.guard) {
      guardText = '（防御减半）';
    }
    if (luck !== 'heal') target.hp = Math.max(0, target.hp - dmg);
    target.stat.damageTaken += dmg;
    mm.acted = true;
    mm.stat.damage += dmg;
    this.lastProgressAt = now;
    this.logLine(mm, label + '，对 ' + target.name + ' 造成 ' + dmg + ' 伤害' +
      (crit ? '（暴击）' : '') + (luck === 'up' ? '（幸运一击）' : '') + guardText);
    this.setFx({ kind: action === 'skill' ? 'skill' : 'hit', by: mm.pid, pid: target.pid, dmg: dmg, crit: crit, luck: luck });
    this.broadcast();
    if (target.hp <= 0) {
      const end = this.applyDown(target);
      if (end) return;
    }
    this.nextTurn(now);
  }

  consumeReviveItem(mm) {
    const p = this.arena.player(mm.pid);
    if (!p) return;
    p.revivePills = Math.max(0, Math.round(Number(p.revivePills) || 0) - 1);
    try {
      if (p.bot) aiProfiles.save(p.profId || p.pid, { revive: p.revivePills });
      else store.updateProfile(p.pid, { revive: p.revivePills });
    } catch (e) { /* 落盘失败不影响本场 */ }
  }

  /* 倒地：不能行动，等待队友救援；全队倒地立即判负 */
  applyDown(mm) {
    if (!mm || mm.down || mm.left) return false;
    mm.hp = 0;
    mm.down = true;
    mm.downAt = nowMs();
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
    this.logLine(null, mm.name + ' 倒下了，可由队友「回春诀」或「还魂丹」救起');
    this.setFx({ kind: 'down', pid: mm.pid });
    if (this.allDown(mm.side)) {
      this.finish(this.otherSide(mm.side), 'down', '全队倒地');
      return true;
    }
    this.broadcast();
    return false;
  }

  /* ---------- 结束与结算 ---------- */
  finishByHp(reason) {
    if (this.ended) return;
    const ratio = (side) => {
      const list = this.sideMembers(side).filter(x => !x.left);
      if (!list.length) return 0;
      let hp = 0, max = 0;
      for (const x of list) { hp += Math.max(0, x.hp); max += Math.max(1, x.hpMax); }
      return hp / Math.max(1, max);
    };
    const r0 = ratio(0), r1 = ratio(1);
    if (Math.abs(r0 - r1) < 0.001) return this.finish(-1, reason, '生命相近 · 平局');
    return this.finish(r0 > r1 ? 0 : 1, reason, '生命更高的一方获胜');
  }
  finish(winnerSide, reason, reasonText) {
    if (this.ended) return;
    this.ended = true;
    this.phase = 'finished';
    /* p98：同一团队战只结算一次，重复 tbEnd / 强制结束不会重复结算 */
    const integrity = this.hall && this.hall.integrity;
    if (integrity && !integrity.claim(KINDS.ARENA_TEAM, this.id).ok) return;
    const now = nowMs();
    const downBeforeEnd = {};
    for (const mm of this.members) downBeforeEnd[mm.pid] = !!mm.down;
    /* p99：结算前先快照双方存活人数，避免扶起规则把战果抹平 */
    const aliveBeforeEnd = [this.aliveCount(0), this.aliveCount(1)];
    this._specDownAtEnd = downBeforeEnd;
    this._specAliveAtEnd = aliveBeforeEnd;
    const stats = this.statPayload();
    const teams = this.teams.map(t => ({ teamId: t.teamId, leader: t.leader, name: t.name, side: t.side, size: t.size }));
    const winnerName = winnerSide >= 0 ? this.teamName(winnerSide) : '';
    /* p95：同屏团队战计入排位（队伍胜负 + MVP 个人表现）；对手全为 AI 时按练习赛极低分 */
    const seasonRes = {};
    const season = this.arena.hall && this.arena.hall.season;
    if (season) {
      const humanOf = (side) => this.sideMembers(side).filter((x) => {
        const p = this.arena.player(x.pid);
        return p && !p.bot;
      });
      const ratingOf = (side) => {
        const list = humanOf(side);
        if (!list.length) return 0;
        let sum = 0;
        for (const x of list) {
          try { sum += season.ratingOf(x.pid); } catch (e) { sum += 0; }
        }
        return Math.round(sum / list.length);
      };
      const ratingBySide = [ratingOf(0), ratingOf(1)];
      const humanBySide = [humanOf(0).length, humanOf(1).length];
      for (const mm of this.members) {
        const p = this.arena.player(mm.pid);
        if (!p || p.bot) continue;
        const opp = this.otherSide(mm.side);
        try {
          seasonRes[mm.pid] = season.recordTeam({
            pid: mm.pid, name: mm.name,
            win: winnerSide === mm.side, draw: winnerSide < 0,
            mvp: stats.mvp === mm.pid,
            ai: humanBySide[opp] === 0,
            oppRating: ratingBySide[opp] || 0
          });
        } catch (e) { console.error('[season] team record failed', e && e.message); }
      }
    }

    for (const mm of this.members) {
      const p = this.arena.player(mm.pid);
      if (this.arena.byPid.get(mm.pid) === this) this.arena.byPid.delete(mm.pid);
      if (!p) continue;
      p.down = false;
      p.downUntil = 0;
      p.battleId = null;
      p.pkBusy = false;
      p.pkKind = null;
      /* 胜负血量沿用竞技场规则：胜方回满，负方 50% */
      p.hp = winnerSide === mm.side ? p.hpMax : Math.max(1, Math.round((p.hpMax || 1) * 0.5));
      mm.hp = p.hp;
      mm.down = false;
      mm.downAt = 0;
      if (!p.bot && p.hp > 1 && p.hp < p.hpMax) {
        try { store.updateProfile(mm.pid, { arenaHp: Math.round(p.hp), arenaHpAt: now }); } catch (e) {}
      } else if (!p.bot) {
        try { store.updateProfile(mm.pid, { arenaHp: 0 }); } catch (e) {}
      }
    }
    if (this.arena.teamBattles) this.arena.teamBattles.delete(this.id);

    /* 离场/倒地成员在结算后按竞技场规则扶起，这里重新取快照并保留倒地标记 */
    const resultMembers = this.publicMembers().map(x => Object.assign({}, x, { downBeforeEnd: !!downBeforeEnd[x.pid] }));
    for (const mm of this.members) {
      const p = this.arena.player(mm.pid);
      if (!p) continue;
      const result = winnerSide < 0 ? 'draw' : (winnerSide === mm.side ? 'win' : 'lose');
      const payload = {
        t: 'tbEnd', battleId: this.id, arena: true, teamBattle: true, pvp: true,
        kind: this.kind, result: result, reason: reason || '', reasonText: reasonText || '',
        you: mm.pid,
        winner: winnerSide >= 0 ? { side: winnerSide, name: winnerName } : null,
        teams: teams, teamSizes: [this.teams[0].size, this.teams[1].size],
        me: {
          level: p.level || mm.level || 1, exp: p.exp || 0,
          need: 100 + ((p.level || 1) - 1) * 80, gain: 0, up: 0
        },
        hpAfter: p.hp, hpMaxAfter: p.hpMax,
        rewards: { gold: 0, diamond: 0, exp: 0, items: [], daily: 0, decayed: false },
        season: seasonRes[mm.pid] || null,
        members: resultMembers,
        stats: stats,
        mvp: stats.mvp,
        pkBusy: false,
        serverNow: now,
        log: this.log.slice(-12)
      };
      this.send(mm.pid, payload);
    }
    /* pkBusy 清理广播：客户端无论战斗面板是否开着都能立即解除队伍锁定 */
    for (const mm of this.members) {
      this.send(mm.pid, {
        t: 'pkEnd', teamBattle: true, kofId: this.id,
        winner: winnerSide >= 0 ? { name: winnerName, side: winnerSide } : null,
        scores: [0, 0], reason: reasonText || '团队战结束', serverNow: now
      });
    }
    /* p85：临时拼出来的纯 AI 队打完即拆，释放回竞技场自由池 */
    try { if (this.arena.releaseAiAssemblyTeams) this.arena.releaseAiAssemblyTeams(); } catch (e) {}
    /* p99：团队战结束关闭观战（列表移除 + 观战者收到公开战果） */
    this.specEnd(winnerSide, reason, reasonText);
    /* p98：战斗结束时机对账 —— 清理队友残留的 pkBusy / battleId / teamBattles 引用 */
    try { if (integrity) integrity.reconcile('battleEnd:' + this.id, { battleId: this.id }); } catch (e) { /* 对账异常不影响结算 */ }
    try { this.arena.hall.notify(); } catch (e) {}
    this.cur = null;
  }

  forceEnd(reason) {
    if (this.ended) return;
    try { this.finishByHp(reason || 'internal'); } catch (e) {
      console.error('[arena-team] forceEnd error', e && e.message);
      this.ended = true;
      for (const mm of this.members) {
        const p = this.arena.player(mm.pid);
        if (this.arena.byPid.get(mm.pid) === this) this.arena.byPid.delete(mm.pid);
        if (p) { p.pkBusy = false; p.pkKind = null; p.battleId = null; }
      }
      if (this.arena.teamBattles) this.arena.teamBattles.delete(this.id);
      /* 异常路径同样关闭观战，避免观战列表残留 */
      this.specEnd(-1, reason || 'internal', '团队战异常结束');
    }
  }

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
      const rescuers = this.members.filter(x => x.side === mm.side && x.pid !== mm.pid && !x.down && !x.left && x.hp > 0 && x.learnSpring && (x.reviveSkills || 0) > 0).map(x => x.pid);
      return {
        pid: mm.pid, name: mm.name, hero: mm.hero, side: mm.side, leader: !!mm.leader,
        hp: Math.round(mm.hp), hpMax: Math.round(mm.hpMax),
        level: mm.level || 1, power: mm.power, spd: mm.spd,
        row: mm.row, col: mm.col, slot: mm.slot,
        down: !!mm.down, guard: !!mm.guard,
        downAt: mm.downAt || 0, downRound: mm.downRound || 0,
        reviveCount: mm.reviveCount || 0, reviveItems: mm.reviveItems || 0,
        learnSpring: !!mm.learnSpring, reviveSkills: mm.reviveSkills || 0,
        rescueCd: mm.rescueCd || 0, rescueImmuneUntil: mm.rescueImmuneUntil || 0,
        lastRescueBy: mm.lastRescueBy || null,
        canBeRescuedBy: mm.down ? rescuers : [],
        protectPid: mm.protectPid || null, protectedBy: mm.protectedBy || null,
        afk: !!mm.afk, autoRounds: mm.autoRounds || 0,
        skillCd: cd, skillName: (ready || skills[0] || {}).name || mm.skillName,
        skillReady: !!ready,
        skills: (mm.skills || []).map(s => s ? ({ id: s.id, name: s.name, cat: s.cat, cd: s.cd, cdMax: s.cdRounds || 2, mult: s.mult, ready: s.cd <= 0 }) : null),
        potions: mm.potions, offline: !!mm.offline, ai: !!mm.ai, left: !!mm.left,
        buffs: BuffEngine.snapshot(mm.buffs, this.tSec)
      };
    });
  }
  stateFor(pid) {
    const now = nowMs();
    const mm = this.member(pid);
    const mySide = mm ? mm.side : 0;
    const allies = this.members.filter(x => x.side === mySide);
    const foes = this.members.filter(x => x.side !== mySide);
    const canAct = !!(this.cur && this.cur.pid === pid && mm && !mm.down && !mm.left && !mm.acted && this.phase === 'turn');
    const order = this.order.map(a => ({
      kind: 'p', pid: a.pid, name: a.name, hero: a.hero, spd: a.spd, side: a.side,
      alive: !!(this.member(a.pid) && !this.member(a.pid).down && !this.member(a.pid).left)
    }));
    return {
      t: 'tbState', arena: true, teamBattle: true, you: pid, serverNow: now,
      battle: {
        id: this.id, kind: this.kind, teamBattle: true, pvp: true, arena: true,
        phase: this.phase, floor: 0, round: this.round, maxRounds: this.maxRounds,
        turnSeq: this.turnSeq, turnMs: TURN_MS,
        deadlineAt: this.deadline || 0,
        remain: this.deadline ? Math.max(0, this.deadline - now) : 0,
        leaderPid: (this.teams[mySide] && this.teams[mySide].leader) || this.leaderPid,
        teams: this.teams.map(t => ({ teamId: t.teamId, leader: t.leader, name: t.name, side: t.side, size: t.size })),
        teamSizes: [this.teams[0].size, this.teams[1].size],
        turn: this.cur ? { kind: 'p', pid: this.cur.pid, name: this.cur.name, index: this.turnIdx, total: this.order.length, seq: this.turnSeq, side: this.cur.side } : null,
        order: order,
        allies: allies.map(x => this.publicMember(x)),
        foes: foes.map(x => this.publicMember(x)),
        members: this.members.map(x => this.publicMember(x)),
        monster: null,
        stats: this.statPayload(),
        fx: this.fx,
        log: this.log.slice(-12),
        me: mm ? {
          canAct: canAct,
          down: !!mm.down,
          side: mm.side,
          potions: mm.potions,
          reviveItems: mm.reviveItems || 0,
          learnSpring: !!mm.learnSpring,
          reviveSkills: mm.reviveSkills || 0,
          reviveSkillMax: REVIVE_SKILL_USES,
          rescueCd: mm.rescueCd || 0,
          rescueRange: HEAL_RANGE,
          itemRange: ITEM_RANGE,
          rescueImmuneUntil: mm.rescueImmuneUntil || 0,
          autoRounds: mm.autoRounds || 0,
          guard: !!mm.guard,
          skillReady: !!(mm.skills || []).filter(Boolean).some(s => s.cd <= 0),
          skills: (mm.skills || []).map(s => s ? ({ id: s.id, name: s.name, cat: s.cat, cd: s.cd, cdMax: s.cdRounds || 2, mult: s.mult, ready: s.cd <= 0 }) : null)
        } : null
      }
    };
  }
  publicMember(mm) {
    return this.publicMembers().find(x => x.pid === mm.pid);
  }
  broadcast() {
    if (this.ended) return;
    for (const mm of this.members) this.send(mm.pid, this.stateFor(mm.pid));
    this.specPush();
  }

  /* ---------- p99：观战（只读 · 3.5 秒延迟 · 团队战 2v2/3v3/4v4） ---------- */
  specMode() { return this.teams[0].size + 'v' + this.teams[1].size; }
  aliveCount(side) {
    return this.members.filter(mm => mm.side === side && !mm.left && !mm.down && mm.hp > 0).length;
  }
  specTitle() {
    return '同屏团队战 ' + this.specMode() + ' · ' + this.teamName(0) + ' 对阵 ' + this.teamName(1);
  }
  specAttach() {
    const spec = this.arena.hall && this.arena.hall.spectate;
    if (!spec) return;
    spec.attach('arena-team', this.id, this, {
      title: this.specTitle(), mode: this.specMode(),
      round: 1, maxRounds: this.maxRounds,
      alive: [this.aliveCount(0), this.aliveCount(1)],
      participants: this.members.map(mm => ({
        pid: mm.pid, name: mm.name, hero: mm.hero, level: mm.level, power: mm.power, side: mm.side
      }))
    });
  }
  specPush() {
    const spec = this.arena.hall && this.arena.hall.spectate;
    if (!spec || this.ended) return;
    spec.updateMeta(this.id, {
      title: this.specTitle(), mode: this.specMode(),
      round: this.round, maxRounds: this.maxRounds, phase: this.phase,
      alive: [this.aliveCount(0), this.aliveCount(1)]
    });
    /* 关键帧：回合开始 / 全员倒地状态变化（失败、救起） */
    const sig = frameKeySig(this.round, this.members.map(mm => !!(mm.down || mm.left)));
    const key = sig !== this._specKey;
    this._specKey = sig;
    spec.push(this.id, () => this.spectatorFrame(), { key: key });
  }
  /* 观战公开快照：血量 / 战力 / 行动条 / 技能名 / 公开日志，不含背包、金币、经验、精确攻防 */
  spectatorFrame() {
    const unit = (mm) => ({
      pid: mm.pid, name: mm.name, hero: mm.hero, level: mm.level || 1, power: mm.power,
      hp: Math.round(mm.hp), hpMax: Math.round(mm.hpMax), down: !!mm.down, guard: !!mm.guard,
      row: mm.row, col: mm.col, slot: mm.slot, spd: mm.spd, side: mm.side, leader: !!mm.leader,
      skillName: mm.skillName,
      skills: (mm.skills || []).map(s => s ? ({ name: s.name, cd: s.cd, ready: s.cd <= 0 }) : null),
      buffs: BuffEngine.snapshot(mm.buffs, this.tSec)
    });
    return {
      arena: true, pvp: true, teamBattle: true, kind: 'arena-team', mode: this.specMode(),
      title: this.specTitle(),
      round: this.round, maxRounds: this.maxRounds, phase: this.phase,
      teams: this.teams.map(t => ({ teamId: t.teamId, name: t.name, side: t.side, size: t.size, alive: this.aliveCount(t.side) })),
      teamSizes: [this.teams[0].size, this.teams[1].size],
      alive: [this.aliveCount(0), this.aliveCount(1)],
      teamA: this.members.filter(mm => mm.side === 0).map(unit),
      teamB: this.members.filter(mm => mm.side === 1).map(unit),
      order: this.order.map(a => ({ pid: a.pid, name: a.name, hero: a.hero, spd: a.spd, side: a.side, alive: true })),
      turn: this.cur ? { pid: this.cur.pid, name: this.cur.name, index: this.turnIdx, total: this.order.length, seq: this.turnSeq, side: this.cur.side } : null,
      remain: this.deadline ? Math.max(0, this.deadline - nowMs()) : 0,
      turnMs: TURN_MS,
      log: this.log.slice(-12).map(l => ({ n: l.n, text: l.text })),
      kof: null
    };
  }
  spectatorEnd(winnerSide, reason, reasonText) {
    const sideName = (side) => this.teamName(side);
    const alive = this._specAliveAtEnd || [this.aliveCount(0), this.aliveCount(1)];
    const downAt = this._specDownAtEnd || {};
    return {
      arena: true, pvp: true, teamBattle: true, kind: 'arena-team', mode: this.specMode(),
      result: winnerSide >= 0 ? 'win' : 'draw', reason: reason || '', reasonText: reasonText || '',
      round: this.round,
      winner: winnerSide >= 0 ? { name: sideName(winnerSide), side: winnerSide } : null,
      teams: this.teams.map(t => ({ name: t.name, side: t.side, size: t.size, alive: alive[t.side] })),
      alive: alive,
      durationMs: Math.max(0, nowMs() - (this.startedAt || nowMs())),
      teamA: this.members.filter(mm => mm.side === 0).map(mm => ({ name: mm.name, hero: mm.hero, hp: Math.round(mm.hp), hpMax: Math.round(mm.hpMax), down: !!downAt[mm.pid] })),
      teamB: this.members.filter(mm => mm.side === 1).map(mm => ({ name: mm.name, hero: mm.hero, hp: Math.round(mm.hp), hpMax: Math.round(mm.hpMax), down: !!downAt[mm.pid] })),
      log: this.log.slice(-6).map(l => ({ n: l.n, text: l.text })),
      kof: null
    };
  }
  /* 结束 / 异常结束都要正确关闭观战，避免列表残留幽灵场次 */
  specEnd(winnerSide, reason, reasonText) {
    const spec = this.arena.hall && this.arena.hall.spectate;
    if (!spec) return;
    try { spec.end(this.id, this.spectatorEnd(winnerSide, reason, reasonText)); } catch (e) {
      console.error('[arena-team] spectate end failed', e && e.message);
    }
  }

  /* ---------- 断线 / 离场 ---------- */
  leaveMember(pid, reason) {
    const mm = this.member(pid);
    if (!mm || mm.left) return;
    mm.left = true;
    mm.ai = true;
    /* 离场成员立即释放队伍锁；其余队友继续战斗 */
    const lp = this.arena.player(pid);
    if (lp) { lp.pkBusy = false; lp.pkKind = null; lp.battleId = null; }
    if (this.arena.byPid.get(pid) === this) this.arena.byPid.delete(pid);
    this.logLine(null, mm.name + ' 离开了战斗' + (reason === 'timeout' ? '（离线超时）' : ''));
    if (this.sideMembers(mm.side).every(x => x.left)) return this.finish(this.otherSide(mm.side), 'leave', '对手队伍全员离开');
    if (this.cur && this.cur.pid === pid) this.nextTurn(nowMs());
    else this.broadcast();
  }
  onOffline(pid) {
    const mm = this.member(pid);
    if (!mm || mm.left) return;
    mm.offline = true;
    mm.ai = true;
    this.logLine(null, mm.name + ' 掉线，AI 托管中');
    this.broadcast();
  }
  onOnline(pid) {
    const mm = this.member(pid);
    if (!mm || mm.left) return;
    mm.offline = false;
    if (!this.arena.player(pid) || !this.arena.player(pid).bot) mm.ai = false;
    this.logLine(null, mm.name + ' 已重连，接管操作');
    this.send(pid, this.stateFor(pid));
    this.broadcast();
  }
  auto(pid, msg) {
    msg = msg || {};
    const mm = this.member(pid);
    if (!mm) return;
    const on = !!msg.enabled;
    mm.autoRounds = on ? clamp(Math.round(Number(msg.rounds) || TBC.AUTO_BATTLE_ROUNDS), 1, TBC.AUTO_BATTLE_ROUNDS) : 0;
    this.logLine(null, mm.name + (on ? ' 开启自动战斗（最多 ' + mm.autoRounds + ' 回合）' : ' 取消自动战斗'));
    this.broadcast();
  }
}

module.exports = { ArenaTeamBattle, MAX_ROUNDS, DMG_MUL };
