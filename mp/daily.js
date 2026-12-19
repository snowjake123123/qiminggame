/* p71：每日任务与活跃度（服务端权威）
   - 按账号落盘当日任务进度，跨会话累计，服务器时区每日 0 点重置
   - 事件来源：击杀 / 清层 / 竞技结算 / 组队入队（由 hall、arena 埋点调用）
   - 领取走服务端钱包，按「日期 + 任务/档位」幂等；重复领取返回 ALREADY
   - 目标与奖励可配置：data 目录 daily-config.json（或 QM_DAILY_CONFIG 指定路径）
   - Node 14 兼容：CommonJS + JSON 落盘（临时文件 + rename） */
const fs = require('fs');
const path = require('path');
const store = require('./store');

const STATE_FILE = 'daily-state.json';
const CONFIG_FILE = 'daily-config.json';
const PUSH_GAP_MS = 800;      // 事件推送节流，避免高频击杀刷屏
const CLAIM_GAP_MS = 300;     // 领取限频
const STATE_KEEP_MS = 8 * 86400000;

const DEFAULT_TASKS = [
  { id: 'kill', name: '除魔卫道', desc: '击杀 20 只魔物', goal: 20, points: 20, reward: { gold: 300 } },
  { id: 'floor', name: '登塔历练', desc: '通关 3 层', goal: 3, points: 20, reward: { gold: 300 } },
  { id: 'arena', name: '竞技试炼', desc: '完成 1 场竞技', goal: 1, points: 15, reward: { gold: 400 } },
  { id: 'team', name: '结伴同行', desc: '组队 1 次', goal: 1, points: 10, reward: { gold: 200 } }
];
const DEFAULT_TIERS = [
  { id: 1, need: 20, reward: { gold: 200 } },
  { id: 2, need: 40, reward: { gold: 400, diamond: 1 } },
  { id: 3, need: 60, reward: { gold: 600, diamond: 2 } }
];

function int(v) { return Math.round(Number(v) || 0); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
/* 服务器本地时区日期键（与 store.localDate / signin.dayKey 一致） */
function dayKey(ts) {
  const d = new Date(ts || Date.now());
  return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
}
function nextMidnight(ts) {
  const d = new Date(ts || Date.now());
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}
function normReward(r) {
  r = r || {};
  return { gold: Math.max(0, int(r.gold)), diamond: Math.max(0, int(r.diamond)) };
}
function isBot(pid) { return !pid || /^ai[_:]/.test(String(pid)); }

function sanitizeConfig(raw) {
  const out = { tasks: [], tiers: [] };
  const tasks = raw && Array.isArray(raw.tasks) ? raw.tasks : [];
  const seen = {};
  for (const t of tasks) {
    if (!t || typeof t !== 'object') continue;
    const id = String(t.id || '').replace(/[^a-z0-9_]/gi, '').slice(0, 20);
    if (!id || seen[id]) continue;
    seen[id] = 1;
    out.tasks.push({
      id: id,
      name: String(t.name || id).slice(0, 12),
      desc: String(t.desc || '').slice(0, 40),
      goal: clamp(int(t.goal), 1, 100000),
      points: clamp(int(t.points), 0, 1000),
      reward: normReward(t.reward)
    });
  }
  const tiers = raw && Array.isArray(raw.tiers) ? raw.tiers : [];
  for (const t of tiers) {
    if (!t || typeof t !== 'object') continue;
    out.tiers.push({
      id: clamp(int(t.id), 1, 99),
      need: clamp(int(t.need), 1, 100000),
      reward: normReward(t.reward)
    });
  }
  out.tiers.sort(function (a, b) { return a.need - b.need; });
  if (!out.tasks.length) out.tasks = DEFAULT_TASKS.map(function (t) { return Object.assign({}, t, { reward: normReward(t.reward) }); });
  if (!out.tiers.length) out.tiers = DEFAULT_TIERS.map(function (t) { return Object.assign({}, t, { reward: normReward(t.reward) }); });
  /* 档位 id 去重，保证领取记录键唯一 */
  const used = {};
  out.tiers = out.tiers.filter(function (t) {
    if (used[t.id]) return false;
    used[t.id] = 1;
    return true;
  });
  return out;
}

class Daily {
  constructor(opts) {
    opts = opts || {};
    this.wallet = opts.wallet || null;
    this.dataDir = opts.dataDir || store.DATA_DIR;
    this.file = path.join(this.dataDir, STATE_FILE);
    this.now = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };
    this.notifier = opts.notify || null;
    this.config = sanitizeConfig(opts.config || this.readConfig());
    this.pids = {};                 // pid -> { day, counters, claimedTasks, claimedTiers, updatedAt }
    this.claimAt = new Map();       // pid -> 最近领取时间（限频）
    this.pushTimers = new Map();    // pid -> timer（推送节流）
    this.load();
  }

  /* ---------- 配置 / 持久化 ---------- */
  readConfig() {
    const file = process.env.QM_DAILY_CONFIG || path.join(this.dataDir, CONFIG_FILE);
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
  }
  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && raw.pids && typeof raw.pids === 'object') this.pids = raw.pids;
    } catch (e) { this.pids = {}; }
    const cutoff = this.now() - STATE_KEEP_MS;
    for (const pid of Object.keys(this.pids)) {
      const rec = this.pids[pid];
      if (!rec || typeof rec !== 'object' || (Number(rec.updatedAt) || 0) < cutoff) delete this.pids[pid];
    }
  }
  save() {
    const tmp = this.file + '.tmp';
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ pids: this.pids }));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('[daily] 落盘失败', e.message);
    }
  }
  flush() { this.save(); }
  stats() { return { players: Object.keys(this.pids).length, tasks: this.config.tasks.length, tiers: this.config.tiers.length }; }

  /* ---------- 基础 ---------- */
  attachNotifier(fn) { this.notifier = fn || null; }
  today() { return dayKey(this.now()); }
  taskDef(id) { return this.config.tasks.find(function (t) { return t.id === id; }) || null; }
  tierDef(id) { return this.config.tiers.find(function (t) { return t.id === id; }) || null; }
  /* 按天取记录：日期不符即重置（服务端时区 0 点） */
  record(pid) {
    const day = this.today();
    let rec = this.pids[pid];
    if (!rec || typeof rec !== 'object' || rec.day !== day) {
      rec = { day: day, counters: {}, claimedTasks: {}, claimedTiers: {}, updatedAt: this.now() };
      this.pids[pid] = rec;
    }
    rec.counters = rec.counters && typeof rec.counters === 'object' ? rec.counters : {};
    rec.claimedTasks = rec.claimedTasks && typeof rec.claimedTasks === 'object' ? rec.claimedTasks : {};
    rec.claimedTiers = rec.claimedTiers && typeof rec.claimedTiers === 'object' ? rec.claimedTiers : {};
    return rec;
  }
  progressOf(rec, def) { return clamp(int(rec.counters[def.id]), 0, def.goal); }
  activityOf(rec) {
    let points = 0;
    for (const def of this.config.tasks) {
      if (this.progressOf(rec, def) >= def.goal) points += def.points;
    }
    return points;
  }
  maxActivity() {
    return this.config.tasks.reduce(function (a, t) { return a + t.points; }, 0);
  }

  state(pid) {
    const rec = this.record(pid);
    const tasks = this.config.tasks.map((def) => {
      const progress = this.progressOf(rec, def);
      return {
        id: def.id, name: def.name, desc: def.desc, goal: def.goal,
        progress: progress, done: progress >= def.goal,
        claimed: !!rec.claimedTasks[def.id],
        points: def.points, reward: def.reward
      };
    });
    const points = this.activityOf(rec);
    const tiers = this.config.tiers.map((def) => {
      const reached = points >= def.need;
      const claimed = !!rec.claimedTiers[String(def.id)];
      return {
        id: def.id, need: def.need, reward: def.reward,
        reached: reached, claimed: claimed, canClaim: reached && !claimed
      };
    });
    return {
      t: 'dailyState', day: rec.day, resetAt: nextMidnight(this.now()),
      tasks: tasks, activity: { points: points, max: this.maxActivity(), tiers: tiers },
      claimable: tasks.filter(function (x) { return x.done && !x.claimed; }).length +
        tiers.filter(function (x) { return x.canClaim; }).length
    };
  }
  /* 事件推送：同一玩家 800ms 内只推一次，避免连续击杀刷屏 */
  schedulePush(pid) {
    if (!this.notifier || !pid) return;
    if (this.pushTimers.has(pid)) return;
    const timer = setTimeout(() => {
      this.pushTimers.delete(pid);
      try { this.notifier(pid, this.state(pid)); } catch (e) { console.error('[daily] notify failed', e.message); }
    }, PUSH_GAP_MS);
    if (timer.unref) timer.unref();
    this.pushTimers.set(pid, timer);
  }

  /* ---------- 埋点 ---------- */
  bump(pid, taskId, n) {
    if (isBot(pid)) return 0;
    const def = this.taskDef(taskId);
    if (!def) return 0;
    const rec = this.record(pid);
    const before = this.progressOf(rec, def);
    if (before >= def.goal) return before;
    rec.counters[def.id] = clamp(before + Math.max(1, int(n) || 1), 0, def.goal);
    rec.updatedAt = this.now();
    this.save();
    if (rec.counters[def.id] >= def.goal) this.schedulePush(pid);
    return rec.counters[def.id];
  }
  onKill(pid, n) { return this.bump(pid, 'kill', n || 1); }
  onFloorClear(pid) { return this.bump(pid, 'floor', 1); }
  onArena(pid) { return this.bump(pid, 'arena', 1); }
  onTeam(pid) { return this.bump(pid, 'team', 1); }

  /* ---------- 领取 ---------- */
  _rate(pid) {
    const now = this.now();
    const last = this.claimAt.get(pid) || 0;
    if (now - last < CLAIM_GAP_MS) return false;
    this.claimAt.set(pid, now);
    return true;
  }
  _credit(pid, reward, refId) {
    const gold = Math.max(0, int(reward && reward.gold));
    const diamond = Math.max(0, int(reward && reward.diamond));
    if (!gold && !diamond) return { ok: true, state: null };
    if (this.wallet) return this.wallet.credit(pid, { gold: gold, diamond: diamond }, 'daily', refId);
    const p = store.profile(pid);
    store.updateProfile(pid, { gold: Math.max(0, int(p.gold)) + gold, diamond: Math.max(0, int(p.diamond)) + diamond });
    return { ok: true, state: null };
  }
  claimTask(pid, taskId) {
    const def = this.taskDef(String(taskId || ''));
    if (!def) return { ok: false, code: 'BAD_TASK', state: this.state(pid) };
    const rec = this.record(pid);
    if (rec.claimedTasks[def.id]) return { ok: false, code: 'ALREADY', state: this.state(pid) };
    if (this.progressOf(rec, def) < def.goal) return { ok: false, code: 'NOT_DONE', state: this.state(pid) };
    /* 限频只挡真正的钱包操作，重复点击优先返回 ALREADY 便于客户端幂等 */
    if (!this._rate(pid)) return { ok: false, code: 'RATE', state: this.state(pid) };
    const ref = 'daily-task:' + rec.day + ':' + def.id;
    const w = this._credit(pid, def.reward, ref);
    if (!w.ok) return { ok: false, code: w.code || 'WALLET', state: this.state(pid) };
    rec.claimedTasks[def.id] = true;
    rec.updatedAt = this.now();
    this.save();
    console.log('[daily] claim task pid=' + pid + ' id=' + def.id + ' gold=' + int(def.reward.gold) + ' diamond=' + int(def.reward.diamond));
    return { ok: true, code: 'OK', task: def.id, gold: int(def.reward.gold), diamond: int(def.reward.diamond), state: this.state(pid), wallet: w.state };
  }
  claimTier(pid, tierId) {
    const def = this.tierDef(int(tierId));
    if (!def) return { ok: false, code: 'BAD_TIER', state: this.state(pid) };
    const rec = this.record(pid);
    if (rec.claimedTiers[String(def.id)]) return { ok: false, code: 'ALREADY', state: this.state(pid) };
    if (this.activityOf(rec) < def.need) return { ok: false, code: 'LOCKED', state: this.state(pid) };
    if (!this._rate(pid)) return { ok: false, code: 'RATE', state: this.state(pid) };
    const ref = 'daily-tier:' + rec.day + ':' + def.id;
    const w = this._credit(pid, def.reward, ref);
    if (!w.ok) return { ok: false, code: w.code || 'WALLET', state: this.state(pid) };
    rec.claimedTiers[String(def.id)] = true;
    rec.updatedAt = this.now();
    this.save();
    console.log('[daily] claim tier pid=' + pid + ' tier=' + def.id + ' gold=' + int(def.reward.gold) + ' diamond=' + int(def.reward.diamond));
    return { ok: true, code: 'OK', tier: def.id, gold: int(def.reward.gold), diamond: int(def.reward.diamond), state: this.state(pid), wallet: w.state };
  }
}

module.exports = { Daily, DEFAULT_TASKS, DEFAULT_TIERS, dayKey, nextMidnight, sanitizeConfig, STATE_FILE };
