/* p95：竞技场段位与赛季（服务端权威）
   - 排位分：竞技场 1v1 / KOF 单场 / 同屏团队战统一计入，按对手分差与连胜连败微调，
     单日增减分设上限；AI 对局按「练习赛」只给极低分，且不计连胜与段位保护
   - 段位：凡铁 / 青铜 / 白银 / 黄金 / 铂金 / 钻石 / 大师 / 王者 八段，按分数区间划分，
     升段发放段位护盾，掉段时先消耗护盾并停在段位下限
   - 赛季：默认 30 天（可配置），赛季结束按最终段位邮件发奖（金币 / 钻石 / 限定称号），
     发放与领取均幂等；新赛季软重置保留部分上季分数，旧赛季归档
   - 持久化：data/season-state.json（独立文件，临时文件 + rename 原子落盘）
   - 设计：只依赖 store / hall 现有 wallet & mail，不改钱包账本与身份寻址 */
const fs = require('fs');
const path = require('path');
const store = require('./store');

const FILE = 'season-state.json';
const CONFIG_FILE = 'season-config.json';
const DAY_MS = 86400000;
const ARCHIVE_KEEP = 12;
const TITLE_KEEP = 20;

/* 八段位分数区间（默认值，可由 season-config.json 覆盖奖励，区间保持不变） */
const TIERS = [
  { id: 'iron', name: '凡铁', min: 0, color: '#9aa4ae', reward: { gold: 300 } },
  { id: 'bronze', name: '青铜', min: 900, color: '#c98c5a', reward: { gold: 600, diamond: 2 } },
  { id: 'silver', name: '白银', min: 1300, color: '#cfd8e3', reward: { gold: 900, diamond: 4 } },
  { id: 'gold', name: '黄金', min: 1700, color: '#ffd24a', reward: { gold: 1200, diamond: 6, title: '黄金斗士' } },
  { id: 'plat', name: '铂金', min: 2200, color: '#7fe0d0', reward: { gold: 1600, diamond: 8, title: '铂金先锋' } },
  { id: 'dia', name: '钻石', min: 2700, color: '#7fb6ff', reward: { gold: 2000, diamond: 12, title: '钻石裁决' } },
  { id: 'master', name: '大师', min: 3300, color: '#c78bff', reward: { gold: 2600, diamond: 18, title: '大师之证' } },
  { id: 'king', name: '王者', min: 4000, color: '#ff8a5a', reward: { gold: 3600, diamond: 30, title: '王者·千层之巅' } }
];

const DEFAULT_CONFIG = {
  durationDays: 30,
  /* 赛季锚点：2026-01-01 00:00 (+08:00)，按固定周期切分，重启不漂移 */
  anchor: Date.UTC(2025, 11, 31, 16, 0, 0),
  namePrefix: 'S',
  startRating: 800,
  softBase: 800,
  softKeep: 0.35,
  startShield: 1,
  promoteShield: 2,
  maxShield: 3,
  win: { base: 21, spread: 3, min: 18, max: 24 },
  lose: { base: 14, spread: 2, min: 12, max: 16 },
  streak: { from: 3, step: 1, max: 3 },
  daily: { gain: 150, loss: 120 },
  ai: { win: 3, loss: 0, gainCap: 15 },
  team: { mvp: 1 },
  tiers: TIERS
};

function int(v) { return Math.round(Number(v) || 0); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function clone(v) { return JSON.parse(JSON.stringify(v)); }
function localDay(ts) {
  const d = new Date(Number(ts) || Date.now());
  return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
}
function parseAnchor(v, fallback) {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v);
  const t = Date.parse(String(v || ''));
  return Number.isFinite(t) ? t : fallback;
}
function normReward(r) {
  r = r || {};
  const out = { gold: Math.max(0, int(r.gold)), diamond: Math.max(0, int(r.diamond)) };
  const title = String(r.title || '').trim().slice(0, 12);
  if (title) out.title = title;
  return out;
}
function sanitizeTiers(raw) {
  const list = Array.isArray(raw) && raw.length ? raw : DEFAULT_CONFIG.tiers;
  const out = [];
  const seen = {};
  for (const t of list) {
    if (!t || typeof t !== 'object') continue;
    const id = String(t.id || '').replace(/[^a-z0-9_]/gi, '').toLowerCase().slice(0, 16);
    const name = String(t.name || '').trim().slice(0, 8);
    if (!id || !name || seen[id]) continue;
    seen[id] = 1;
    out.push({
      id: id, name: name, min: Math.max(0, int(t.min)),
      color: String(t.color || '#c8b89a').slice(0, 24),
      reward: normReward(t.reward)
    });
  }
  out.sort(function (a, b) { return a.min - b.min || a.id.localeCompare(b.id); });
  if (!out.length) return clone(DEFAULT_CONFIG.tiers);
  if (out[0].min !== 0) out[0].min = 0;
  return out;
}
function sanitizeConfig(raw) {
  const d = clone(DEFAULT_CONFIG);
  raw = raw && typeof raw === 'object' ? raw : {};
  const num = function (v, min, max, def) {
    const n = Number(v);
    return Number.isFinite(n) ? clamp(n, min, max) : def;
  };
  d.durationDays = Math.round(num(raw.durationDays, 1, 365, d.durationDays));
  d.anchor = parseAnchor(raw.anchor, d.anchor);
  d.startRating = Math.round(num(raw.startRating, 0, 100000, d.startRating));
  d.softBase = Math.round(num(raw.softBase, 0, 100000, d.softBase));
  d.softKeep = num(raw.softKeep, 0, 1, d.softKeep);
  d.startShield = Math.round(num(raw.startShield, 0, 50, d.startShield));
  d.promoteShield = Math.round(num(raw.promoteShield, 0, 50, d.promoteShield));
  d.maxShield = Math.round(num(raw.maxShield, 0, 50, d.maxShield));
  const merge = function (key, keys) {
    const src = raw[key] && typeof raw[key] === 'object' ? raw[key] : {};
    for (const k of keys) if (Number.isFinite(Number(src[k]))) d[key][k] = Number(src[k]);
  };
  merge('win', ['base', 'spread', 'min', 'max']);
  merge('lose', ['base', 'spread', 'min', 'max']);
  merge('streak', ['from', 'step', 'max']);
  merge('daily', ['gain', 'loss']);
  merge('ai', ['win', 'loss', 'gainCap']);
  merge('team', ['mvp']);
  d.tiers = sanitizeTiers(raw.tiers);
  return d;
}
function tierOf(rating, tiers) {
  const list = tiers || TIERS;
  const r = Number(rating) || 0;
  let hit = list[0];
  for (let i = 0; i < list.length; i++) {
    if (r >= list[i].min) hit = list[i];
    else break;
  }
  return hit;
}
function tierIndex(id, tiers) {
  const list = tiers || TIERS;
  for (let i = 0; i < list.length; i++) if (list[i].id === id) return i;
  return 0;
}
function tierNext(tier, tiers) {
  const list = tiers || TIERS;
  const i = list.findIndex(function (t) { return t.id === tier.id; });
  return i >= 0 && i < list.length - 1 ? list[i + 1] : null;
}
function tierProgress(rating, tier, tiers) {
  const next = tierNext(tier, tiers);
  if (!next) return { progress: 1, next: null, toNext: 0 };
  const span = Math.max(1, next.min - tier.min);
  return {
    progress: clamp((Number(rating) - tier.min) / span, 0, 1),
    next: next,
    toNext: Math.max(0, next.min - Math.round(Number(rating) || 0))
  };
}
function streakBonus(n, cfg) {
  return clamp(Math.round(Number(n) || 0) - (cfg.streak.from - 1), 0, cfg.streak.max) * cfg.streak.step;
}
/* 称号幂等写入（邮箱领取与赛季面板领取共用，重复调用不会重复发） */
function grantTitle(pid, title, at) {
  const key = String(pid || '');
  if (!key || !title || !title.id || !title.name) return false;
  let p;
  try { p = store.profile(key); } catch (e) { return false; }
  const list = Array.isArray(p.seasonTitles) ? p.seasonTitles.slice() : [];
  const has = list.some(function (x) { return x && x.id === title.id; });
  if (!has) {
    list.push({
      id: title.id, name: title.name,
      seasonId: title.seasonId || '', tierId: title.tierId || '',
      at: Number(at) || Date.now()
    });
    while (list.length > TITLE_KEEP) list.shift();
  }
  store.updateProfile(key, {
    seasonTitle: { id: title.id, name: title.name, seasonId: title.seasonId || '' },
    seasonTitles: list
  });
  return !has;
}
/* 纯函数：基础加减分（未做每日上限与段位保护） */
function calcDelta(o) {
  o = o || {};
  const cfg = o.cfg || DEFAULT_CONFIG;
  const my = Number(o.myRating) || 0;
  const opp = Number(o.oppRating) || 0;
  const diff = clamp((opp - my) / 400, -1, 1);
  if (o.win) {
    let d = cfg.win.base + Math.round(diff * cfg.win.spread) + streakBonus(o.streak, cfg);
    if (o.mode === 'team' && o.mvp) d += cfg.team.mvp;
    return clamp(d, cfg.win.min, cfg.win.max);
  }
  let mag = cfg.lose.base - Math.round(diff * cfg.lose.spread) + streakBonus(o.loseStreak, cfg);
  if (o.mode === 'team' && o.mvp) mag -= cfg.team.mvp;
  return -clamp(mag, cfg.lose.min, cfg.lose.max);
}

class Season {
  constructor(opts) {
    opts = opts || {};
    this.hall = opts.hall || null;
    this.mail = opts.mail || (this.hall && this.hall.mail) || null;
    this.wallet = opts.wallet || (this.hall && this.hall.wallet) || null;
    this.dataDir = opts.dataDir || store.DATA_DIR;
    this.file = path.join(this.dataDir, FILE);
    this.now = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };
    this.cfg = sanitizeConfig(Object.assign({}, this.readConfig() || {}, opts.config || {}));
    this.tiers = this.cfg.tiers;
    this.state = { v: 1, season: null, ratings: {}, archive: [] };
    this.dirty = false;
    this.load();
  }

  /* ---------- 配置 / 持久化 ---------- */
  readConfig() {
    const file = process.env.QM_SEASON_CONFIG || path.join(this.dataDir, CONFIG_FILE);
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      return raw && typeof raw === 'object' ? raw : null;
    } catch (e) { return null; }
  }
  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object') {
        this.state.season = raw.season && typeof raw.season === 'object' ? raw.season : null;
        this.state.ratings = raw.ratings && typeof raw.ratings === 'object' ? raw.ratings : {};
        this.state.archive = Array.isArray(raw.archive) ? raw.archive : [];
      }
    } catch (e) {
      this.state = { v: 1, season: null, ratings: {}, archive: [] };
    }
    if (!this.state.ratings || typeof this.state.ratings !== 'object' || Array.isArray(this.state.ratings)) this.state.ratings = {};
    if (!Array.isArray(this.state.archive)) this.state.archive = [];
    if (this.state.archive.length > ARCHIVE_KEEP) this.state.archive = this.state.archive.slice(-ARCHIVE_KEEP);
  }
  save() {
    const tmp = this.file + '.tmp';
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(this.state));
      fs.renameSync(tmp, this.file);
      this.dirty = false;
    } catch (e) {
      console.error('[season] 落盘失败', e.message);
    }
  }
  flush() { this.save(); }
  stats() {
    return {
      season: this.state.season ? this.state.season.id : '',
      players: Object.keys(this.state.ratings).length,
      archive: this.state.archive.length,
      durationDays: this.cfg.durationDays
    };
  }

  /* ---------- 赛季周期 ---------- */
  durationMs() { return this.cfg.durationDays * DAY_MS; }
  makeSeason(index) {
    const i = Math.max(0, Math.round(Number(index) || 0));
    const startAt = this.cfg.anchor + i * this.durationMs();
    return {
      id: this.cfg.namePrefix + (i + 1),
      index: i,
      startAt: startAt,
      endAt: startAt + this.durationMs()
    };
  }
  seasonView() {
    const s = this.state.season || this.makeSeason(0);
    const now = this.now();
    return {
      id: s.id,
      name: '第 ' + (s.index + 1) + ' 赛季',
      index: s.index,
      startAt: s.startAt,
      endAt: s.endAt,
      durationDays: this.cfg.durationDays,
      daysLeft: Math.max(0, Math.ceil((s.endAt - now) / DAY_MS)),
      remainMs: Math.max(0, s.endAt - now)
    };
  }
  /* 惰性推进：首次进入按当前时间定位赛季；之后按结束时间逐个结算并软重置 */
  ensure() {
    let changed = false;
    const now = this.now();
    if (!this.state.season || !Number.isFinite(Number(this.state.season.endAt))) {
      const idx = Math.max(0, Math.floor((now - this.cfg.anchor) / this.durationMs()));
      this.state.season = this.makeSeason(idx);
      changed = true;
    }
    let guard = 0;
    while (now >= Number(this.state.season.endAt) && guard++ < 400) {
      const prev = this.state.season;
      this.settle(prev);
      this.softReset(prev.id);
      this.state.season = this.makeSeason(Number(prev.index) + 1);
      changed = true;
    }
    if (changed) this.save();
    return changed;
  }
  softReset(fromId) {
    const base = this.cfg.softBase;
    const keep = this.cfg.softKeep;
    for (const pid of Object.keys(this.state.ratings)) {
      const rec = this.state.ratings[pid];
      if (!rec) continue;
      rec.rating = Math.max(base, Math.round(base + (Number(rec.rating) - base) * keep));
      rec.peak = rec.rating;
      rec.tier = tierOf(rec.rating, this.tiers).id;
      rec.wins = 0;
      rec.losses = 0;
      rec.draws = 0;
      rec.played = 0;
      rec.practiceWins = 0;
      rec.practiceLosses = 0;
      rec.streak = 0;
      rec.loseStreak = 0;
      rec.shield = this.cfg.startShield;
      rec.day = '';
      rec.dayGain = 0;
      rec.dayLoss = 0;
      rec.aiGain = 0;
      rec.lastDelta = 0;
      rec.carriedFrom = fromId || '';
      rec.updatedAt = this.now();
    }
  }

  /* ---------- 档案 ---------- */
  recOf(pid) {
    const key = String(pid || '');
    let rec = this.state.ratings[key];
    if (!rec || typeof rec !== 'object') {
      rec = this.state.ratings[key] = {
        rating: this.cfg.startRating, peak: this.cfg.startRating,
        wins: 0, losses: 0, draws: 0, played: 0, practiceWins: 0, practiceLosses: 0,
        streak: 0, loseStreak: 0, shield: this.cfg.startShield,
        tier: tierOf(this.cfg.startRating, this.tiers).id,
        day: '', dayGain: 0, dayLoss: 0, aiGain: 0,
        lastDelta: 0, lastAt: 0, updatedAt: this.now(), name: ''
      };
    }
    /* 兼容旧档 / 手工改档：补齐缺失字段 */
    if (!Number.isFinite(Number(rec.rating))) rec.rating = this.cfg.startRating;
    if (!Number.isFinite(Number(rec.peak))) rec.peak = rec.rating;
    rec.wins = Math.max(0, int(rec.wins));
    rec.losses = Math.max(0, int(rec.losses));
    rec.draws = Math.max(0, int(rec.draws));
    rec.played = Math.max(0, int(rec.played));
    rec.streak = Math.max(0, int(rec.streak));
    rec.loseStreak = Math.max(0, int(rec.loseStreak));
    rec.shield = clamp(int(rec.shield), 0, this.cfg.maxShield);
    rec.dayGain = Math.max(0, int(rec.dayGain));
    rec.dayLoss = Math.max(0, int(rec.dayLoss));
    rec.aiGain = Math.max(0, int(rec.aiGain));
    return rec;
  }
  rollDay(rec) {
    const today = localDay(this.now());
    if (rec.day !== today) {
      rec.day = today;
      rec.dayGain = 0;
      rec.dayLoss = 0;
      rec.aiGain = 0;
      return true;
    }
    return false;
  }
  nameOf(pid) {
    try {
      const p = store.profile(pid);
      return String(p.name || '').slice(0, 12) || ('游侠' + String(pid).slice(-3));
    } catch (e) { return '游侠'; }
  }
  ratingOf(pid) {
    this.ensure();
    return this.recOf(pid).rating;
  }
  titleOf(pid) {
    try {
      const p = store.profile(pid);
      return p && p.seasonTitle && p.seasonTitle.name ? p.seasonTitle : null;
    } catch (e) { return null; }
  }
  grantTitle(pid, title) {
    return grantTitle(pid, title, this.now());
  }

  /* ---------- 计分 ---------- */
  rollCareer(rec, mode, win, draw, practice) {
    if (draw) {
      rec.draws++;
      if (!practice) rec.played++;
      return;
    }
    if (practice) {
      if (win) rec.practiceWins++; else rec.practiceLosses++;
      return;
    }
    rec.played++;
    if (win) {
      rec.wins++;
      rec.streak++;
      rec.loseStreak = 0;
    } else {
      rec.losses++;
      rec.loseStreak++;
      rec.streak = 0;
    }
  }
  /* 统一记分：arena / kof / team 都走这里
     o = { pid, name, win, draw, ai, oppRating, mode:'solo'|'kof'|'team', mvp } */
  record(o) {
    o = o || {};
    const pid = String(o.pid || '');
    if (!pid) return null;
    this.ensure();
    const rec = this.recOf(pid);
    const dayChanged = this.rollDay(rec);
    const before = rec.rating;
    const tierBefore = tierOf(before, this.tiers);
    const win = !!o.win;
    const draw = !!o.draw;
    const practice = !!o.ai;
    const mode = o.mode === 'team' ? 'team' : (o.mode === 'kof' ? 'kof' : 'solo');
    let delta = 0;
    let capped = false;
    let applied = 0;

    if (!draw) {
      if (practice) {
        /* 练习赛：极低分，单独日上限，不计连胜 / 不计段位保护 */
        const aiLoss = clamp(this.cfg.ai.loss, 0, 999);
        delta = win ? clamp(this.cfg.ai.win, 0, 999) : (aiLoss ? -aiLoss : 0);
        if (delta > 0) {
          const left = this.cfg.ai.gainCap - rec.aiGain;
          if (left <= 0) { delta = 0; capped = true; }
          else if (delta > left) { delta = left; capped = true; }
        }
      } else {
        const raw = calcDelta({
          win: win, myRating: before, oppRating: o.oppRating,
          streak: rec.streak, loseStreak: rec.loseStreak,
          mode: mode, mvp: !!o.mvp, cfg: this.cfg
        });
        if (raw > 0) {
          const left = this.cfg.daily.gain - rec.dayGain;
          if (left <= 0) { delta = 0; capped = true; }
          else if (raw > left) { delta = left; capped = true; }
          else delta = raw;
        } else if (raw < 0) {
          const left = this.cfg.daily.loss - rec.dayLoss;
          const mag = Math.abs(raw);
          if (left <= 0) { delta = 0; capped = true; }
          else if (mag > left) { delta = left; capped = true; }
          else delta = mag;
          if (delta > 0) delta = -delta;
        }
      }
    }

    /* 段位保护：只在真人对局掉段时生效，练习赛不消耗护盾 */
    let protectedDrop = false;
    let promoted = false;
    if (delta > 0) {
      rec.rating = before + delta;
      const after = tierOf(rec.rating, this.tiers);
      if (tierIndex(after.id, this.tiers) > tierIndex(tierBefore.id, this.tiers)) {
        promoted = true;
        rec.shield = Math.max(rec.shield, this.cfg.promoteShield);
      }
      if (practice) rec.aiGain += delta; else rec.dayGain += delta;
    } else if (delta < 0) {
      const target = before + delta;
      const targetTier = tierOf(target, this.tiers);
      if (!practice && tierIndex(targetTier.id, this.tiers) < tierIndex(tierBefore.id, this.tiers) && rec.shield > 0) {
        rec.rating = Math.max(tierBefore.min, before + delta);
        rec.shield = Math.max(0, rec.shield - 1);
        protectedDrop = true;
      } else {
        rec.rating = Math.max(0, target);
      }
      applied = Math.max(0, before - rec.rating);
      /* 每日扣分额度按实际掉分计，被护盾拦住的部分不占额度 */
      rec.dayLoss += applied;
    }

    this.rollCareer(rec, mode, win, draw, practice);
    const tierAfter = tierOf(rec.rating, this.tiers);
    rec.tier = tierAfter.id;
    rec.name = String(o.name || rec.name || this.nameOf(pid)).slice(0, 12);
    rec.peak = Math.max(int(rec.peak), rec.rating);
    rec.lastDelta = delta;
    rec.lastAt = this.now();
    rec.updatedAt = this.now();
    if (dayChanged) this.dirty = true;
    this.save();
    return {
      delta: delta,
      before: before,
      after: rec.rating,
      tier: { id: tierAfter.id, name: tierAfter.name, color: tierAfter.color, min: tierAfter.min },
      tierBefore: { id: tierBefore.id, name: tierBefore.name },
      promoted: promoted,
      protected: protectedDrop,
      capped: capped,
      practice: practice,
      streak: rec.streak,
      loseStreak: rec.loseStreak,
      mode: mode,
      seasonId: this.state.season.id
    };
  }
  recordArena(o) {
    return this.record(Object.assign({}, o, { mode: o && o.mode === 'kof' ? 'kof' : 'solo' }));
  }
  recordTeam(o) {
    return this.record(Object.assign({}, o, { mode: 'team' }));
  }

  /* ---------- 赛季结算 / 奖励 ---------- */
  seasonTitle(season, tier) {
    if (!tier.reward || !tier.reward.title) return null;
    return {
      id: ('st_' + String(season.id) + '_' + tier.id).toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 40),
      name: String(season.id) + ' ' + tier.reward.title,
      seasonId: season.id,
      tierId: tier.id
    };
  }
  rewardOf(tier, season) {
    const r = normReward(tier.reward);
    const title = this.seasonTitle(season || this.state.season, tier);
    if (title) r.title = title;
    return r;
  }
  findSeasonMail(pid, refId) {
    try {
      const list = store.mailList(pid) || [];
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i] && list[i].refId === refId) return list[i];
      }
    } catch (e) {}
    return null;
  }
  /* 结算：只奖励本赛季至少完成 1 场有效排位（不含 AI 练习赛）的玩家 */
  settle(season) {
    if (!season || !season.id) return null;
    const exist = this.state.archive.find(function (a) { return a && a.id === season.id; });
    if (exist) return exist;
    const arch = {
      id: season.id, index: Number(season.index) || 0,
      startAt: season.startAt, endAt: season.endAt,
      settledAt: this.now(), rewards: {}, top: []
    };
    const rows = [];
    for (const pid of Object.keys(this.state.ratings)) {
      const rec = this.state.ratings[pid];
      if (!rec || !(int(rec.played) > 0)) continue;
      const tier = tierOf(rec.rating, this.tiers);
      const reward = this.rewardOf(tier, season);
      const title = reward.title || null;
      delete reward.title;
      arch.rewards[pid] = {
        name: rec.name || this.nameOf(pid),
        rating: rec.rating,
        tierId: tier.id, tierName: tier.name,
        gold: reward.gold, diamond: reward.diamond,
        title: title,
        mailId: '', claimed: false, claimedAt: 0, pending: true
      };
      rows.push({ pid: pid, name: arch.rewards[pid].name, rating: rec.rating, tierName: tier.name });
    }
    rows.sort(function (a, b) { return b.rating - a.rating || a.name.localeCompare(b.name); });
    arch.top = rows.slice(0, 10).map(function (r) { return { name: r.name, rating: r.rating, tier: r.tierName }; });
    arch.players = rows.length;
    this.state.archive.push(arch);
    while (this.state.archive.length > ARCHIVE_KEEP) this.state.archive.shift();
    this.save();
    this.deliverRewards(arch);
    return arch;
  }
  deliverRewards(arch) {
    if (!arch || !arch.rewards) return { sent: 0, pending: 0 };
    let sent = 0, pending = 0;
    for (const pid of Object.keys(arch.rewards)) {
      const e = arch.rewards[pid];
      if (!e || e.mailId) continue;
      const refId = 'season:' + arch.id;
      const exist = this.findSeasonMail(pid, refId);
      if (exist) { e.mailId = exist.id; e.pending = false; continue; }
      if (!this.mail || !this.mail.system) { e.pending = true; pending++; continue; }
      const titleText = e.title ? (' · 限定称号「' + e.title.name + '」') : '';
      const body = '第 ' + (Number(arch.index) + 1) + ' 赛季结算 · 段位「' + e.tierName + '」（' + e.rating + ' 分） · 金币 +' +
        e.gold + ' · 钻石 +' + e.diamond + titleText + ' · 请在赛季面板或邮箱领取';
      const attach = { gold: e.gold, diamond: e.diamond };
      if (e.title) attach.title = e.title;
      const r = this.mail.system(pid, {
        title: '赛季结算 · ' + e.tierName,
        body: body,
        attach: attach,
        refId: refId
      });
      if (r && r.ok && r.mail) { e.mailId = r.mail.id; e.pending = false; sent++; }
      else { e.pending = true; pending++; }
    }
    this.save();
    return { sent: sent, pending: pending };
  }
  claim(pid, seasonId) {
    const key = String(pid || '');
    if (!key) return { ok: false, code: 'NO_PID', msg: '尚未完成联机握手' };
    this.ensure();
    let arch = null;
    if (seasonId) {
      arch = this.state.archive.find(function (a) { return a && a.id === String(seasonId); }) || null;
    } else {
      for (let i = this.state.archive.length - 1; i >= 0 && !arch; i--) {
        const a = this.state.archive[i];
        if (a && a.rewards && a.rewards[key]) arch = a;
      }
    }
    if (!arch || !arch.rewards || !arch.rewards[key]) {
      return { ok: false, code: 'NO_REWARD', msg: '暂无可领取的赛季奖励' };
    }
    const e = arch.rewards[key];
    /* 已领取：直接幂等返回（邮件被删除也不重复发奖） */
    if (e.claimed) {
      if (e.title) this.grantTitle(key, e.title);
      return {
        ok: true, already: true, seasonId: arch.id,
        gold: e.gold, diamond: e.diamond, title: e.title || null,
        titleNew: false, mailId: e.mailId || '',
        wallet: this.wallet ? this.wallet.state(key) : null
      };
    }
    if (!e.mailId) this.deliverRewards(arch);
    let mail = e.mailId ? store.mailOf(key, e.mailId) : null;
    if (!mail) mail = this.findSeasonMail(key, 'season:' + arch.id);
    if (!mail) {
      return { ok: false, code: 'NO_MAIL', msg: '奖励邮件尚未送达，请稍后再试', seasonId: arch.id };
    }
    if (!e.mailId) { e.mailId = mail.id; this.save(); }
    const alreadyMail = !!mail.claimed;
    let grant = null;
    if (!alreadyMail) {
      if (!this.mail || !this.mail.claim) return { ok: false, code: 'NO_MAIL', msg: '邮箱暂不可用，请稍后再试' };
      grant = this.mail.claim(key, mail.id);
      if (!grant || !grant.ok) {
        return { ok: false, code: (grant && grant.code) || 'CLAIM_FAILED', msg: '领取失败，请稍后再试', seasonId: arch.id };
      }
      mail = store.mailOf(key, mail.id) || mail;
    }
    const title = (mail.attach && mail.attach.title) || e.title || null;
    const titleNew = title ? this.grantTitle(key, title) : false;
    const already = !!e.claimed || alreadyMail;
    e.claimed = true;
    e.claimedAt = e.claimedAt || this.now();
    e.pending = false;
    this.save();
    return {
      ok: true,
      already: already,
      seasonId: arch.id,
      gold: e.gold, diamond: e.diamond,
      title: title || null,
      titleNew: titleNew,
      mailId: mail.id,
      wallet: this.wallet ? this.wallet.state(key) : null
    };
  }

  /* ---------- 排名 ---------- */
  teamPids(pid) {
    const key = String(pid || '');
    const out = [key];
    try {
      const p = this.hall && this.hall.players && this.hall.players.get(key);
      const team = p && p.teamId && this.hall.teams ? this.hall.teams.get(p.teamId) : null;
      if (team && team.members) {
        for (const m of team.members) if (m && m !== key) out.push(String(m));
      }
    } catch (e) {}
    return out;
  }
  rankRows(scope, pid) {
    const key = String(pid || '');
    let pids = null;
    if (scope === 'friend') {
      let friends = [];
      try {
        const p = store.profile(key);
        friends = Array.isArray(p.friends) ? p.friends.map(String) : [];
      } catch (e) {}
      pids = Array.from(new Set([key].concat(friends)));
    } else if (scope === 'team') {
      pids = Array.from(new Set(this.teamPids(key)));
    } else {
      pids = Object.keys(this.state.ratings);
    }
    const out = [];
    for (const p of pids) {
      const rec = this.state.ratings[p];
      if (!rec) continue;
      /* 全服榜只统计本赛季有有效排位的玩家；好友/队伍榜展示完整名单 */
      if (scope !== 'friend' && scope !== 'team' && !(int(rec.played) > 0)) continue;
      const tier = tierOf(rec.rating, this.tiers);
      out.push({
        pid: p,
        name: rec.name || this.nameOf(p),
        rating: rec.rating,
        wins: Math.max(0, int(rec.wins)),
        losses: Math.max(0, int(rec.losses)),
        played: Math.max(0, int(rec.played)),
        tier: { id: tier.id, name: tier.name, color: tier.color }
      });
    }
    out.sort(function (a, b) {
      return b.rating - a.rating || b.wins - a.wins || a.name.localeCompare(b.name);
    });
    out.forEach(function (r, i) { r.rank = i + 1; });
    return out;
  }
  rankPayload(pid, scope, page) {
    this.ensure();
    const s = scope === 'friend' ? 'friend' : (scope === 'team' ? 'team' : 'all');
    const all = this.rankRows(s, pid);
    const total = all.length;
    const pageSize = 20;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const p = clamp(int(page) || 1, 1, pages);
    const start = (p - 1) * pageSize;
    const rows = all.slice(start, start + pageSize).map(function (r) {
      return {
        rank: r.rank, name: r.name, rating: r.rating,
        wins: r.wins, losses: r.losses, played: r.played,
        tier: r.tier, me: r.pid === String(pid || '')
      };
    });
    const hit = all.find(function (r) { return r.pid === String(pid || ''); });
    const me = hit ? {
      rank: hit.rank, name: hit.name, rating: hit.rating, wins: hit.wins,
      losses: hit.losses, played: hit.played, tier: hit.tier, total: total
    } : null;
    return {
      t: 'seasonRank', scope: s, page: p, pages: pages, total: total, pageSize: pageSize,
      seasonId: this.state.season.id, rows: rows, me: me
    };
  }

  /* ---------- 赛季面板 ---------- */
  archiveFor(pid) {
    const key = String(pid || '');
    const out = [];
    for (let i = this.state.archive.length - 1; i >= 0 && out.length < 5; i--) {
      const a = this.state.archive[i];
      const e = a && a.rewards ? a.rewards[key] : null;
      if (!e) continue;
      /* 邮件在邮箱里被提前领取时，赛季面板同步为已领取 */
      let claimed = !!e.claimed;
      if (!claimed && e.mailId) {
        try {
          const m = store.mailOf(key, e.mailId);
          if (m && m.claimed) claimed = true;
        } catch (err) {}
      }
      out.push({
        id: a.id, name: '第 ' + (Number(a.index) + 1) + ' 赛季', endAt: a.endAt, settledAt: a.settledAt,
        rating: e.rating, tier: { id: e.tierId, name: e.tierName },
        reward: { gold: e.gold, diamond: e.diamond, title: e.title || null },
        claimed: claimed, claimedAt: e.claimedAt || 0,
        pending: !!e.pending, mailId: e.mailId || ''
      });
    }
    return out;
  }
  info(pid) {
    const key = String(pid || '');
    const changed = this.ensure();
    const rec = key ? this.recOf(key) : null;
    if (rec && this.rollDay(rec)) this.save();
    const season = this.seasonView();
    const rows = this.rankRows('all', key);
    const hit = rec ? rows.find(function (r) { return r.pid === key; }) : null;
    let me = null;
    if (rec) {
      const tier = tierOf(rec.rating, this.tiers);
      const tp = tierProgress(rec.rating, tier, this.tiers);
      me = {
        rating: rec.rating,
        tier: { id: tier.id, name: tier.name, color: tier.color, min: tier.min },
        nextTier: tp.next ? { id: tp.next.id, name: tp.next.name, min: tp.next.min } : null,
        progress: tp.progress,
        toNext: tp.toNext,
        wins: Math.max(0, int(rec.wins)),
        losses: Math.max(0, int(rec.losses)),
        draws: Math.max(0, int(rec.draws)),
        played: Math.max(0, int(rec.played)),
        practiceWins: Math.max(0, int(rec.practiceWins)),
        practiceLosses: Math.max(0, int(rec.practiceLosses)),
        winRate: (int(rec.wins) + int(rec.losses)) > 0 ? Math.round(int(rec.wins) / (int(rec.wins) + int(rec.losses)) * 100) : 0,
        streak: Math.max(0, int(rec.streak)),
        loseStreak: Math.max(0, int(rec.loseStreak)),
        peak: Math.max(rec.rating, int(rec.peak)),
        shield: Math.max(0, int(rec.shield)),
        title: this.titleOf(key),
        rank: hit ? hit.rank : null,
        total: rows.length,
        lastDelta: int(rec.lastDelta),
        day: {
          gain: Math.max(0, int(rec.dayGain)), loss: Math.max(0, int(rec.dayLoss)),
          gainCap: this.cfg.daily.gain, lossCap: this.cfg.daily.loss,
          aiGain: Math.max(0, int(rec.aiGain)), aiCap: this.cfg.ai.gainCap
        }
      };
    }
    return {
      season: season,
      me: me,
      rules: {
        modes: ['竞技场 1v1', 'KOF 单场', '同屏团队战'],
        win: { min: this.cfg.win.min, max: this.cfg.win.max },
        lose: { min: this.cfg.lose.min, max: this.cfg.lose.max },
        streak: { from: this.cfg.streak.from, step: this.cfg.streak.step, max: this.cfg.streak.max },
        daily: { gain: this.cfg.daily.gain, loss: this.cfg.daily.loss },
        ai: { win: this.cfg.ai.win, loss: this.cfg.ai.loss, gainCap: this.cfg.ai.gainCap },
        teamMvp: this.cfg.team.mvp,
        shield: { start: this.cfg.startShield, promote: this.cfg.promoteShield, max: this.cfg.maxShield },
        softReset: { base: this.cfg.softBase, keep: this.cfg.softKeep }
      },
      tiers: this.tiers.map(function (t) {
        return {
          id: t.id, name: t.name, min: t.min, color: t.color,
          reward: { gold: t.reward.gold || 0, diamond: t.reward.diamond || 0, title: t.reward.title || '' }
        };
      }),
      archive: key ? this.archiveFor(key) : [],
      changed: changed
    };
  }
  /* 资料卡用的轻量段位信息 */
  profileOf(pid) {
    try {
      this.ensure();
      const rec = this.recOf(pid);
      const tier = tierOf(rec.rating, this.tiers);
      const tp = tierProgress(rec.rating, tier, this.tiers);
      return {
        rating: rec.rating, tier: { id: tier.id, name: tier.name, color: tier.color },
        nextTier: tp.next ? { id: tp.next.id, name: tp.next.name, min: tp.next.min } : null,
        progress: tp.progress, toNext: tp.toNext,
        played: Math.max(0, int(rec.played)), wins: Math.max(0, int(rec.wins)),
        losses: Math.max(0, int(rec.losses)), title: this.titleOf(pid),
        seasonId: this.state.season ? this.state.season.id : ''
      };
    } catch (e) { return null; }
  }
}

module.exports = { Season, TIERS, DEFAULT_CONFIG, calcDelta, tierOf, tierNext, tierProgress, sanitizeConfig, grantTitle };
