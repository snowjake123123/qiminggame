/* JSON 持久化：个人档案 / 房间快照 / 掉落账本
   目录由 QM_DATA_DIR 指定，默认 /opt/qiminggame/data（本地开发回落到 ./data） */
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.QM_DATA_DIR || path.join(__dirname, 'data');
const FILES = {
  profiles: path.join(DATA_DIR, 'profiles.json'),
  rooms: path.join(DATA_DIR, 'rooms.json'),
  drops: path.join(DATA_DIR, 'drops-ledger.json'),
  trades: path.join(DATA_DIR, 'trade_journal.json'),
  reports: path.join(DATA_DIR, 'reports.json'),
  chat: path.join(DATA_DIR, 'chat-history.json')
};

let profiles = {};
let rooms = {};
let ledger = [];
let tradeJournal = [];
let reports = [];
let chatHistory = null;
let ledgerDirty = false;
let roomsDirty = false;
let tradesDirty = false;
let reportsDirty = false;
let chatDirty = false;
let saveTimer = null;

function ensureDir() {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) {}
}
function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}
function writeJSON(file, data) {
  const tmp = file + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 0));
    fs.renameSync(tmp, file);
  } catch (e) {
    console.error('[store] 写入失败', file, e.message);
  }
}

function load() {
  ensureDir();
  profiles = readJSON(FILES.profiles, {}) || {};
  rooms = readJSON(FILES.rooms, {}) || {};
  ledger = readJSON(FILES.drops, []) || [];
  if (!Array.isArray(ledger)) ledger = [];
  tradeJournal = readJSON(FILES.trades, []) || [];
  if (!Array.isArray(tradeJournal)) tradeJournal = [];
  reports = readJSON(FILES.reports, []) || [];
  if (!Array.isArray(reports)) reports = [];
  chatHistory = readJSON(FILES.chat, null) || null;
}

function profile(pid) {
  if (!profiles[pid]) profiles[pid] = { id: pid, name: '', hero: 'sheng', maxFloor: 1, createdAt: Date.now(), lastSeen: Date.now() };
  return profiles[pid];
}
function localDate() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() + m + day;
}
/* 防刷：每层每周期首次击杀（用于完整掉落） */
function markFirstKill(pid, floor, cycle) {
  const p = profile(pid);
  if (p.farmCycle !== cycle) { p.farmCycle = cycle; p.farm = {}; }
  p.farm = p.farm || {};
  const key = String(floor);
  if (p.farm[key]) return false;
  p.farm[key] = 1;
  scheduleSave();
  return true;
}
/* 防刷：每日每层装备上限 5 件，返回本次实际允许数量 */
function takeEquipQuota(pid, floor, want) {
  const p = profile(pid);
  const today = localDate();
  if (p.gearDate !== today) { p.gearDate = today; p.gearDaily = {}; }
  p.gearDaily = p.gearDaily || {};
  const key = String(floor);
  const used = p.gearDaily[key] || 0;
  const allow = Math.max(0, Math.min(Math.round(want) || 0, 5 - used));
  if (allow > 0) {
    p.gearDaily[key] = used + allow;
    scheduleSave();
  }
  return allow;
}
function gearUsed(pid, floor) {
  const p = profile(pid);
  if (p.gearDate !== localDate()) return 0;
  return (p.gearDaily && p.gearDaily[String(floor)]) || 0;
}
function updateProfile(pid, patch) {
  const p = profile(pid);
  Object.assign(p, patch || {});
  p.lastSeen = Date.now();
  scheduleSave();
  return p;
}
/* maxFloor 只增不减：低层房间不会覆盖个人进度 */
function raiseMaxFloor(pid, floor) {
  const p = profile(pid);
  const n = Math.max(1, Math.min(100, Math.round(floor) || 1));
  if (n > (p.maxFloor || 1)) {
    p.maxFloor = n;
    p.lastSeen = Date.now();
    scheduleSave();
  }
  return p.maxFloor;
}
function saveRoom(snapshot) {
  if (!snapshot || !snapshot.code) return;
  rooms[snapshot.code] = snapshot;
  roomsDirty = true;
  scheduleSave();
}
function removeRoom(code) {
  if (rooms[code]) { delete rooms[code]; roomsDirty = true; scheduleSave(); }
}
function addLedger(entry) {
  ledger.push(entry);
  if (ledger.length > 5000) ledger = ledger.slice(-4000);
  ledgerDirty = true;
  scheduleSave();
}
/* 交易流水：成交后落盘，便于事后核对是否复制 */
function addTradeJournal(entry) {
  tradeJournal.push(entry);
  if (tradeJournal.length > 3000) tradeJournal = tradeJournal.slice(-2500);
  tradesDirty = true;
  scheduleSave();
}
/* 举报：原样落盘，含时间 / 双方 / 原因 / 附带文本 */
function addReport(entry) {
  reports.push(entry);
  if (reports.length > 3000) reports = reports.slice(-2500);
  reportsDirty = true;
  scheduleSave();
}
/* 聊天历史：世界与私聊线程，保留数量由 social 侧裁剪 */
function saveChat(snapshot) {
  chatHistory = snapshot;
  chatDirty = true;
  scheduleSave();
}
function readChat() { return chatHistory; }
/* 屏蔽名单挂到个人档案上，重连/重启后仍然生效 */
function setBlocks(pid, list) {
  const p = profile(pid);
  p.blocks = Array.isArray(list) ? list.slice(0, 100) : [];
  p.lastSeen = Date.now();
  scheduleSave();
  return p.blocks;
}
function blocksOf(pid) {
  const p = profiles[pid];
  return p && Array.isArray(p.blocks) ? p.blocks : [];
}
/* p34：排行榜需要遍历账号档案（只读） */
function allProfiles() { return profiles; }
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; flush(); }, 800);
}
function flush() {
  if (ledgerDirty) { writeJSON(FILES.drops, ledger); ledgerDirty = false; }
  if (roomsDirty) { writeJSON(FILES.rooms, rooms); roomsDirty = false; }
  if (tradesDirty) { writeJSON(FILES.trades, tradeJournal); tradesDirty = false; }
  if (reportsDirty) { writeJSON(FILES.reports, reports); reportsDirty = false; }
  if (chatDirty) { writeJSON(FILES.chat, chatHistory || {}); chatDirty = false; }
  writeJSON(FILES.profiles, profiles);
}
function stats() {
  return {
    dataDir: DATA_DIR, profiles: Object.keys(profiles).length, rooms: Object.keys(rooms).length,
    ledger: ledger.length, trades: tradeJournal.length, reports: reports.length
  };
}

module.exports = {
  load, profile, updateProfile, raiseMaxFloor, saveRoom, removeRoom, addLedger, flush, stats,
  DATA_DIR, markFirstKill, takeEquipQuota, gearUsed, addTradeJournal, addReport, saveChat, readChat,
  setBlocks, blocksOf, allProfiles
};
