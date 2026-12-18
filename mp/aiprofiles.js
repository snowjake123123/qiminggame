/* p34：AI 玩家档案落盘（ai-profiles.json）
   - 昵称 / 角色 / 等级 / 经验 / 装备 / 虚拟钱包 / 当前层 / 最高层 / 态度
   - 服务重启后恢复；等级与装备按击杀经验继续成长
   - 每个模式独立：id 形如 ai_<mode>_<homeFloor>_<i>，homeFloor 决定在哪个层生成 */
const fs = require('fs');
const path = require('path');
const store = require('./store');

const FILE = path.join(store.DATA_DIR, 'ai-profiles.json');
const FAMILY = ['碎星', '拾灯', '拂晓', '长夜', '铁衣', '青灯', '听雪', '无声', '断桥', '残月', '孤鸿', '照影', '归墟', '燃薪', '负碑', '行舟', '叩钟', '收刀', '沉香', '抱剑'];
const TITLE = ['术士', '行者', '游侠', '守夜人', '拾荒者', '剑客', '旅人', '药师', '铁匠', '说书人'];
const HEROES = ['sheng', 'wu', 'jin', 'li'];
const SLOTS = ['weapon', 'armor', 'helmet', 'shoe', 'necklace', 'ring'];
const SLOT_NAME = { weapon: '武器', armor: '衣服', helmet: '帽子', shoe: '鞋子', necklace: '项链', ring: '戒指' };

let data = { version: 1, profiles: {} };
let dirty = false;
let timer = null;

function levelStats(level) {
  const lv = Math.max(1, Math.round(level || 1));
  const hpMax = Math.round(800 + lv * 160);
  const atk = Math.round(20 + lv * 12);
  const def = Math.round(8 + lv * 8);
  return { hpMax, atkMin: Math.round(atk * 0.9), atkMax: atk, defMin: Math.round(def * 0.9), defMax: def, spd: 7, crit: 5, luk: 0 };
}
function gearFor(floor, level) {
  const tierName = floor < 30 ? '旧铁器' : floor < 70 ? '精铸装备' : '塔顶遗物';
  const rarity = Math.min(5, 1 + Math.floor(floor / 22) + Math.floor((level || 1) / 60));
  const enh = Math.min(10, Math.floor(floor / 12) + Math.floor((level || 1) / 40));
  return SLOTS.map(slot => ({ slot, name: tierName, rarity, enh }));
}
function makeName(mode, floor, i) {
  const a = FAMILY[(floor * 3 + i * 7 + (mode === 'turn' ? 5 : 0)) % FAMILY.length];
  const b = TITLE[(floor + i * 3 + (mode === 'turn' ? 4 : 0)) % TITLE.length];
  return (a + b).slice(0, 8);
}
function newProfile(id, mode, floor, i) {
  // 同层 2–3 个 AI 的等级略有差异，排行榜与资料卡更有层次
  const level = Math.max(3, floor * 3 + i * 6 + (mode === 'turn' ? 9 : 0));
  return {
    id, mode, name: makeName(mode, floor, i), hero: HEROES[(floor + i) % HEROES.length],
    level, exp: 0, wallet: 0, kills: 0, homeFloor: floor, floor,
    maxFloor: floor, attitude: '平静',
    gear: gearFor(floor, level), updatedAt: Date.now()
  };
}
function ensureSeed() {
  let added = 0;
  for (const mode of ['click', 'turn']) {
    for (let floor = 1; floor <= 99; floor++) {
      const count = 2 + (floor % 2);
      for (let i = 0; i < count; i++) {
        const id = 'ai_' + mode + '_' + floor + '_' + i;
        if (data.profiles[id]) continue;
        data.profiles[id] = newProfile(id, mode, floor, i);
        added++;
      }
    }
  }
  if (added) dirty = true;
}
function load() {
  try {
    const raw = fs.readFileSync(FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.profiles && typeof parsed.profiles === 'object') data = parsed;
  } catch (e) { data = { version: 1, profiles: {} }; }
  // p38：历史档案里以 AI 开头的昵称统一去掉前缀
  for (const p of Object.values(data.profiles)) {
    if (p && typeof p.name === 'string' && /^\s*AI/i.test(p.name)) {
      p.name = p.name.replace(/^\s*AI[\s·._\-:：]*/i, '').slice(0, 12) || '无名旅人';
      dirty = true;
    }
  }
  ensureSeed();
  flush();
}
function schedule() {
  dirty = true;
  if (timer) return;
  timer = setTimeout(() => { timer = null; flush(); }, 800);
}
function flush() {
  if (!dirty) return;
  dirty = false;
  try {
    fs.mkdirSync(store.DATA_DIR, { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, FILE);
  } catch (e) {
    console.error('[aiprofiles] 写入失败', e.message);
  }
}
function get(id) { return data.profiles[id] || null; }
function save(id, patch) {
  const p = data.profiles[id];
  if (!p) return null;
  Object.assign(p, patch || {});
  p.updatedAt = Date.now();
  if ((p.floor || 0) > (p.maxFloor || 0)) p.maxFloor = p.floor;
  schedule();
  return p;
}
function addExp(id, exp, floor) {
  const p = data.profiles[id];
  if (!p) return null;
  p.exp = (p.exp || 0) + Math.max(0, Math.round(exp || 0));
  p.kills = (p.kills || 0) + 1;
  let lv = p.level || 1;
  const need = () => 120 + lv * 90;
  let up = false;
  while (p.exp >= need() && lv < 300) { p.exp -= need(); lv++; up = true; }
  if (up) {
    p.level = lv;
    /* 等级成长带动装备成长：每 3 级强化 +1（上限 +10），每 8 级品质 +1（上限 5） */
    p.gear = (p.gear || gearFor(p.homeFloor || 1, lv)).map(g => ({
      slot: g.slot,
      name: g.name || (g.slot ? SLOT_NAME[g.slot] : '装备'),
      rarity: Math.min(5, Math.max(g.rarity || 1, 1 + Math.floor((p.homeFloor || 1) / 22) + Math.floor(lv / 60))),
      enh: Math.min(10, Math.max(g.enh || 0, Math.floor((p.homeFloor || 1) / 12) + Math.floor(lv / 40)))
    }));
  }
  p.updatedAt = Date.now();
  if (floor) p.floor = floor;
  if (p.floor > (p.maxFloor || 0)) p.maxFloor = p.floor;
  schedule();
  return p;
}
function homeIds(mode, floor) {
  const count = 2 + (floor % 2);
  const out = [];
  for (let i = 0; i < count; i++) out.push('ai_' + mode + '_' + floor + '_' + i);
  return out;
}
function all() { return data.profiles; }
function stats() {
  return { file: FILE, count: Object.keys(data.profiles).length, dirty };
}

load();

module.exports = { load, flush, get, save, addExp, homeIds, all, stats, levelStats, gearFor, SLOT_NAME, SLOTS };
