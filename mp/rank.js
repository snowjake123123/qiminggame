/* p34：全服排行榜（服务端权威）
   - 真人榜：按账号档案 build 重算属性 → 战力；AI 榜：按 AI 档案等级/装备重算
   - Top100，每页 20，整榜缓存 60 秒
   - 只下发展示字段：昵称 / 战力 / 最高层 / 6 件装备（名称+品质）；不含金币、pid、uid */
const store = require('./store');
const aiProfiles = require('./aiprofiles');
const { computeStats } = require('./heroes');

const TOP = 100;
const PAGE = 20;
const CACHE_MS = 60000;
const SLOTS = ['weapon', 'armor', 'helmet', 'shoe', 'necklace', 'ring'];
const SLOT_NAME = { weapon: '武器', armor: '衣服', helmet: '帽子', shoe: '鞋子', necklace: '项链', ring: '戒指' };

function powerOf(st) {
  if (!st) return 0;
  const atk = ((st.atkMin || 0) + (st.atkMax || 0)) / 2;
  const def = ((st.defMin || 0) + (st.defMax || 0)) / 2;
  return Math.round(st.hpMax * (1 + def / 50) * 0.5 +
    atk * (1 + 0.03 * (st.spd || 0)) * (1 + (st.crit || 0) / 100) * (1 + (st.luk || 0) / 150) * 2);
}
function cleanAiName(v, fallback) {
  // p44：AI 榜昵称去掉任何 AI 前缀
  const s = String(v || '').replace(/^\s*AI[\s·._\-:：]*/i, '').trim().slice(0, 12);
  return s || fallback || '无名旅人';
}
function normGear(list) {
  const map = {};
  for (const g of (list || [])) {
    if (!g || !g.slot) continue;
    map[g.slot] = {
      slot: g.slot,
      name: String(g.name || SLOT_NAME[g.slot] || '装备').slice(0, 14),
      rarity: Math.max(0, Math.min(6, Number(g.rarity) || 0))
    };
  }
  return SLOTS.map(slot => map[slot] || { slot, name: '—', rarity: 0 });
}

class Rank {
  constructor() {
    this.cache = { real: { at: 0, rows: [] }, ai: { at: 0, rows: [] } };
  }
  realRows() {
    const now = Date.now();
    if (now - this.cache.real.at < CACHE_MS) return this.cache.real.rows;
    const rows = [];
    const all = store.allProfiles ? store.allProfiles() : {};
    for (const pid of Object.keys(all)) {
      const p = all[pid];
      // 未登录过的老档案按迁移公式展示等级，不在这里写盘
      const lv = p.levelVersion ? Math.round(p.level || 1)
        : Math.max(Math.round(p.level || 1), 1 + Math.floor(Math.max(1, Math.round(p.maxFloor || 1)) / 3));
      const st = computeStats(p.build || {}, p.hero, lv);
      rows.push({
        pid,
        name: cleanAiName(p.name, p.hero || '无名旅人'),
        power: powerOf(st.stats),
        level: Math.max(1, Math.min(60, Math.round(lv || 1))),
        maxFloor: Math.max(1, Math.min(100, Math.round(p.maxFloor || 1))),
        gear: normGear(p.cardGear),
        arenaWins: Math.max(0, Number(p.arenaWins) || 0)
      });
    }
    rows.sort((a, b) => b.power - a.power || b.maxFloor - a.maxFloor);
    this.cache.real = { at: now, rows: rows };
    return rows;
  }
  aiRows() {
    const now = Date.now();
    if (now - this.cache.ai.at < CACHE_MS) return this.cache.ai.rows;
    const rows = [];
    const all = aiProfiles.all();
    for (const id of Object.keys(all)) {
      const p = all[id];
      const st = aiProfiles.levelStats(p.level || 1);
      rows.push({
        name: cleanAiName(p.name, '无名旅人'),
        power: powerOf(st),
        maxFloor: Math.max(p.maxFloor || 0, p.floor || 0, 1),
        gear: normGear(p.gear),
        lv: p.level || 1
      });
    }
    rows.sort((a, b) => b.power - a.power);
    this.cache.ai = { at: now, rows: rows };
    return rows;
  }
  /* p35：真人榜支持按竞技胜场排序；排名按当前排序口径重新编号 */
  get(board, page, mePid, sort) {
    board = board === 'ai' ? 'ai' : 'real';
    sort = board === 'real' && sort === 'wins' ? 'wins' : 'power';
    const base = board === 'ai' ? this.aiRows() : this.realRows();
    const rows = base.slice().sort((a, b) => sort === 'wins'
      ? ((b.arenaWins || 0) - (a.arenaWins || 0) || b.power - a.power)
      : (b.power - a.power || (b.arenaWins || 0) - (a.arenaWins || 0)));
    rows.forEach((r, i) => { r.rank = i + 1; });
    const total = rows.length;
    const listed = Math.min(TOP, total);
    const pages = Math.max(1, Math.ceil(listed / PAGE));
    const p = Math.max(1, Math.min(pages, Math.round(Number(page) || 1)));
    const start = (p - 1) * PAGE;
    const pick = r => ({
      rank: r.rank, name: r.name, power: r.power, level: r.level || 1, maxFloor: r.maxFloor, gear: r.gear,
      arenaWins: r.arenaWins || 0
    });
    // p36：只展示 Top100；Top100 之外的自己仍然返回，由客户端置顶并标注「第 N 名 · 未上榜」
    const out = rows.slice(start, Math.min(start + PAGE, listed)).map(pick);
    let me = null;
    if (board === 'real' && mePid) {
      const hit = rows.find(r => r.pid === mePid);
      if (hit) {
        me = pick(hit);
        me.unranked = hit.rank > TOP;
        /* p51：未上榜时按实际参与人数展示，不再给出误导性的绝对名次 */
        me.total = total;
      }
    }
    return { board, page: p, pages, total, pageSize: PAGE, sort: sort, rows: out, me, cachedAt: this.cache[board].at };
  }
  clear() { this.cache = { real: { at: 0, rows: [] }, ai: { at: 0, rows: [] } }; }
}

module.exports = new Rank();
module.exports.Rank = Rank;
module.exports.powerOf = powerOf;
