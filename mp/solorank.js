/* p46：单人排行榜（服务端记录与校验）
   - 只接收单人模式上报：最高层数 / 用时（秒）/ 战力 / 昵称
   - 基础校验：层数 1–100、用时与战力范围、同一玩家只增不减、3 秒限频
   - 排名：层数降序，同层用时短者优先，再按战力
   - 只下发展示字段，不含 pid 之外的账号数据 */
const store = require('./store');

const TOP = 100;
const PAGE = 10;
const REPORT_CD = 3000;
const MAX_TIME = 100 * 3600;      // 100 小时上限
const MAX_POWER = 1000000000;

function clampInt(v, a, b) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return a;
  return Math.max(a, Math.min(b, n));
}
function cleanName(v) {
  const s = String(v || '').replace(/^\s*AI[\s·._\-:：]*/i, '').trim().slice(0, 12);
  return s || '无名旅人';
}
function rows() {
  const all = store.allProfiles ? store.allProfiles() : {};
  const out = [];
  for (const pid of Object.keys(all)) {
    const p = all[pid];
    const floor = clampInt(p.soloFloor, 0, 100);
    if (floor < 1) continue;
    out.push({
      pid: pid,
      name: cleanName(p.soloName || p.name),
      hero: p.soloHero || p.hero || 'sheng',
      maxFloor: floor,
      time: clampInt(p.soloTime, 0, MAX_TIME),
      power: clampInt(p.soloPower, 0, MAX_POWER)
    });
  }
  out.sort((a, b) => b.maxFloor - a.maxFloor || a.time - b.time || b.power - a.power || a.name.localeCompare(b.name));
  out.forEach((r, i) => { r.rank = i + 1; });
  return out;
}
function pick(r) {
  return {
    rank: r.rank, name: r.name, hero: r.hero, maxFloor: r.maxFloor,
    time: r.time, power: r.power
  };
}
function get(page, mePid) {
  const all = rows();
  const listed = Math.min(TOP, all.length);
  const pages = Math.max(1, Math.ceil(listed / PAGE));
  const p = clampInt(page, 1, pages);
  const start = (p - 1) * PAGE;
  const out = all.slice(start, Math.min(start + PAGE, listed)).map(pick);
  let me = null;
  if (mePid) {
    const hit = all.find(r => r.pid === mePid);
    if (hit) {
      me = pick(hit);
      me.unranked = hit.rank > TOP;
      // p47：名次不得超过实际总人数
      me.rank = Math.min(me.rank, all.length);
    }
  }
  return { page: p, pages, total: all.length, pageSize: PAGE, rows: out, me: me };
}
/* 上报：返回 {ok, code, msg, best}；失败时保留原有最好成绩 */
function report(session, msg) {
  const pid = session && session.pid;
  if (!pid) return { ok: false, code: 'NO_PID', msg: '尚未完成联机握手' };
  msg = msg || {};
  const now = Date.now();
  const prof = store.profile(pid);
  if (prof.soloReportAt && now - prof.soloReportAt < REPORT_CD) {
    return { ok: false, code: 'RATE_LIMIT', msg: '上报过于频繁，请稍后再试', best: prof.soloFloor || 0 };
  }
  store.updateProfile(pid, { soloReportAt: now });
  const floor = clampInt(msg.floor, 1, 100);
  const time = clampInt(msg.time, 0, MAX_TIME);
  const pw = clampInt(msg.power, 0, MAX_POWER);
  if (!(Number(msg.floor) >= 1 && Number(msg.floor) <= 100)) {
    return { ok: false, code: 'BAD_FLOOR', msg: '层数必须在 1–100 之间', best: prof.soloFloor || 0 };
  }
  const best = clampInt(prof.soloFloor, 0, 100);
  if (floor < best) {
    return { ok: false, code: 'BELOW_BEST', msg: '最高层数只增不减', best: best };
  }
  // 同层且用时没有变快：不覆盖已有成绩
  if (floor === best && prof.soloTime != null && time >= clampInt(prof.soloTime, 0, MAX_TIME)) {
    store.updateProfile(pid, { soloPower: Math.max(pw, clampInt(prof.soloPower, 0, MAX_POWER)) });
    return { ok: true, code: 'UNCHANGED', best: best };
  }
  store.updateProfile(pid, {
    soloFloor: floor, soloTime: time, soloPower: pw,
    soloName: cleanName(msg.name), soloHero: msg.hero || prof.hero || 'sheng',
    soloAt: now, soloReportAt: now
  });
  return { ok: true, code: 'OK', best: floor };
}
function reset() {}

module.exports = { get, report, rows, reset, TOP, PAGE, REPORT_CD, MAX_TIME, MAX_POWER };
