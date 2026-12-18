/* p54 G4：七日签到
   - 状态存账号档案（signin），服务端判定「今天是否已领」与断签重置
   - 每天一次，连续 7 天为一轮；断签从第 1 天重新开始；第 7 天领完次日进入新一轮
   - 奖励直接进服务端钱包，流水 type=signin */
const store = require('./store');

const REWARDS = [
  { gold: 200, diamond: 0, label: '金币 200' },
  { gold: 300, diamond: 0, label: '金币 300' },
  { gold: 0, diamond: 2, label: '钻石 2' },
  { gold: 500, diamond: 0, label: '金币 500' },
  { gold: 0, diamond: 3, label: '钻石 3' },
  { gold: 800, diamond: 0, label: '金币 800' },
  { gold: 1000, diamond: 5, label: '金币 1000 · 钻石 5' }
];

function dayKey(d) {
  const t = d || new Date();
  return t.getFullYear() + String(t.getMonth() + 1).padStart(2, '0') + String(t.getDate()).padStart(2, '0');
}
function parseDay(k) {
  const s = String(k || '');
  if (s.length !== 8) return 0;
  return Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)));
}
function diffDays(a, b) {
  const x = parseDay(a), y = parseDay(b);
  if (!x || !y) return 999;
  return Math.round((y - x) / 86400000);
}

class Signin {
  constructor(hall) {
    this.hall = hall;
  }
  raw(pid) {
    const p = store.profile(pid);
    const s = p.signin || {};
    return {
      last: String(s.last || ''),
      streak: Math.max(0, Math.min(7, Math.round(Number(s.streak) || 0))),
      cycle: Math.max(0, Math.round(Number(s.cycle) || 0)),
      total: Math.max(0, Math.round(Number(s.total) || 0))
    };
  }
  /* 当前可领的是第几天（1–7）；今天已领则返回 0 */
  nextDay(s, today) {
    if (s.last === today) return 0;
    let streak = s.streak;
    if (s.last && diffDays(s.last, today) !== 1) streak = 0;   // 断签
    if (streak >= 7) streak = 0;                               // 上一轮已满
    return Math.max(1, Math.min(7, streak + 1));
  }
  state(pid) {
    const today = dayKey();
    const s = this.raw(pid);
    const day = this.nextDay(s, today);
    return {
      t: 'signinState',
      today: today,
      day: day,                     // 0 = 今天已领
      canClaim: day > 0,
      claimedToday: s.last === today,
      streak: s.last === today ? s.streak : (day > 1 ? day - 1 : 0),
      total: s.total,
      cycle: s.cycle,
      rewards: REWARDS
    };
  }
  claim(pid) {
    const today = dayKey();
    const s = this.raw(pid);
    const day = this.nextDay(s, today);
    if (!day) return { ok: false, code: 'ALREADY', state: this.state(pid) };
    const r = REWARDS[day - 1];
    const w = this.hall.wallet.credit(pid, { gold: r.gold, diamond: r.diamond }, 'signin', 'day' + day + ':' + today);
    if (!w.ok) return { ok: false, code: w.code || 'WALLET', state: this.state(pid) };
    const next = {
      last: today,
      streak: day,
      cycle: s.cycle + (day >= 7 ? 1 : 0),
      total: s.total + 1
    };
    store.updateProfile(pid, { signin: next });
    console.log('[signin] pid=' + pid + ' day=' + day + ' gold=' + r.gold + ' diamond=' + r.diamond);
    return { ok: true, day: day, gold: r.gold, diamond: r.diamond, state: this.state(pid), wallet: w.state };
  }
}

module.exports = { Signin, REWARDS };
