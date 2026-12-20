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
  chat: path.join(DATA_DIR, 'chat-history.json'),
  walletTx: path.join(DATA_DIR, 'wallet-tx.json'),
  mail: path.join(DATA_DIR, 'mail.json'),
  /* p66：拍卖行挂单 / 托管物品 / 审计流水 */
  auctions: path.join(DATA_DIR, 'auction-listings.json'),
  escrow: path.join(DATA_DIR, 'auction-escrow.json'),
  auctionJournal: path.join(DATA_DIR, 'auction-journal.json'),
  /* p81：求购单（买家资金预托管） */
  wanted: path.join(DATA_DIR, 'auction-wanted.json'),
  /* p70：家园 / 访客实例 / 家园流水 */
  homes: path.join(DATA_DIR, 'homes.json'),
  homeVisits: path.join(DATA_DIR, 'home-visits.json'),
  homeJournal: path.join(DATA_DIR, 'home-journal.json'),
  /* p83：摆摊（摊位 / 成交流水） */
  stalls: path.join(DATA_DIR, 'stalls.json'),
  stallJournal: path.join(DATA_DIR, 'stall-journal.json'),
  /* p88：家园点赞 / 访客留言 / 点赞每日额度 */
  homeSocial: path.join(DATA_DIR, 'home-social.json'),
  /* p91：身份令牌与不透明 publicId 绑定 */
  auth: path.join(DATA_DIR, 'auth.json')
};

let profiles = {};
let rooms = {};
let ledger = [];
let tradeJournal = [];
let reports = [];
let chatHistory = null;
let walletTxs = [];
let mails = {};            // pid -> { seq, list: [] }（p51 G3 邮箱）
let auctions = { seq: 0, listings: {} };   // p66：拍卖挂单
let escrow = { seq: 0, items: {} };        // p66：服务端托管物品
let auctionJournal = { entries: [] };      // p66：拍卖审计流水
/* p81：求购单 */
let wanted = { seq: 0, orders: {} };
/* p70：家园数据 */
let homes = { seq: 0, homes: {} };
let homeVisits = { seq: 0, visits: {}, byPid: {} };
let homeJournal = { entries: [] };
/* p83：摆摊 */
let stalls = { seq: 0, list: {} };
let stallJournal = { entries: [] };
/* p88：家园社交（点赞 / 留言） */
let homeSocial = { seq: 0, likes: {}, comments: {}, voterDay: {} };
/* p91：账号 -> { publicId, tokenHash, ... }；只存令牌哈希，原文只下发一次
   p93：links 为「内部 pid -> 对外 publicId」的持久映射，覆盖尚未绑定账号的老档案与离线玩家 */
let auth = { v: 1, accounts: {}, links: {}, rebinds: {} };
let authRevNo = 0;
/* p91：原子提交层
   - 单文件：临时文件 + fsync + rename + 目录 fsync
   - 多文件：先写 prepare journal（含本次全部新内容并 fsync），再逐个原子落盘，
     最后写 commit 标记并清理；启动时只要 journal 还在就整体重放（幂等），
     保证钱包 / 拍卖 / 摆摊 / 邮件等跨文件数据不丢一半。
   - 崩溃注入：__setCrashAt(n) 在第 n 次文件系统写操作前抛错，供测试模拟断电。 */
const JOURNAL = path.join(DATA_DIR, 'commit-journal.json');
const JOURNAL_TMP = JOURNAL + '.tmp';
const JOURNAL_COMMIT = path.join(DATA_DIR, 'commit-journal.commit');
let crashAt = 0;
let crashOps = 0;
function __setCrashAt(n) { crashAt = Math.max(0, Number(n) || 0); crashOps = 0; }
function crashTick() {
  if (!crashAt) return;
  crashOps++;
  if (crashOps >= crashAt) { crashAt = 0; throw new Error('QM_INJECTED_CRASH'); }
}
function fsyncDir(dir) {
  let fd = null;
  try { fd = fs.openSync(dir, 'r'); fs.fsyncSync(fd); } catch (e) {}
  finally { if (fd != null) { try { fs.closeSync(fd); } catch (e) {} } }
}
function writeFileDurable(file, text) {
  const fd = fs.openSync(file, 'w');
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    try { fs.closeSync(fd); } catch (e) {}
  }
}
function atomicWriteText(file, text) {
  const tmp = file + '.tmp';
  crashTick();
  writeFileDurable(tmp, text);
  crashTick();
  fs.renameSync(tmp, file);
  crashTick();
  fsyncDir(path.dirname(file));
}
function atomicWrite(file, data) {
  atomicWriteText(file, JSON.stringify(data, null, 0));
}
function journalWrite(files, id) {
  const rec = { v: 1, id: id, at: Date.now(), files: files };
  crashTick();
  writeFileDurable(JOURNAL_TMP, JSON.stringify(rec));
  crashTick();
  fs.renameSync(JOURNAL_TMP, JOURNAL);
  crashTick();
  fsyncDir(DATA_DIR);
  return rec;
}
function journalCommit(id) {
  crashTick();
  writeFileDurable(JOURNAL_COMMIT, String(id || ''));
  crashTick();
  fsyncDir(DATA_DIR);
}
function journalCleanup() {
  try { fs.unlinkSync(JOURNAL_COMMIT); } catch (e) {}
  try { fs.unlinkSync(JOURNAL); } catch (e) {}
  try { fs.unlinkSync(JOURNAL_TMP); } catch (e) {}
  crashTick();
  fsyncDir(DATA_DIR);
}
/* 启动恢复：journal 存在说明上次提交未走完，整体重放（内容幂等，不会重复记账） */
function recoverJournal() {
  let raw = null;
  try { raw = fs.readFileSync(JOURNAL, 'utf8'); } catch (e) { return { recovered: false }; }
  let rec = null;
  try { rec = JSON.parse(raw); } catch (e) {
    try { fs.renameSync(JOURNAL, JOURNAL + '.corrupt-' + Date.now()); } catch (e2) {}
    return { recovered: false, corrupt: true };
  }
  if (!rec || !rec.files || typeof rec.files !== 'object') {
    try { fs.renameSync(JOURNAL, JOURNAL + '.corrupt-' + Date.now()); } catch (e) {}
    return { recovered: false, corrupt: true };
  }
  let n = 0;
  for (const file of Object.keys(rec.files)) {
    try { atomicWriteText(file, String(rec.files[file])); n++; }
    catch (e) { console.error('[store] journal replay failed', file, e.message); }
  }
  journalCleanup();
  console.warn('[store] journal replay id=' + rec.id + ' files=' + n);
  return { recovered: true, id: rec.id, files: n };
}

let ledgerDirty = false;
let roomsDirty = false;
let tradesDirty = false;
let reportsDirty = false;
let chatDirty = false;
let walletDirty = false;
let mailDirty = false;
let auctionDirty = false;
let escrowDirty = false;
let auctionJournalDirty = false;
let wantedDirty = false;
let homesDirty = false;
let homeVisitsDirty = false;
let homeJournalDirty = false;
let stallsDirty = false;
let stallJournalDirty = false;
let homeSocialDirty = false;
let authDirty = false;
let saveTimer = null;

function ensureDir() {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) {}
}
function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}
function writeJSON(file, data) {
  try { atomicWrite(file, data); }
  catch (e) { console.error('[store] 写入失败', file, e.message); }
}

function load() {
  ensureDir();
  try { recoverJournal(); } catch (e) { console.error('[store] journal recover failed', e.message); }
  profiles = readJSON(FILES.profiles, {}) || {};
  rooms = readJSON(FILES.rooms, {}) || {};
  ledger = readJSON(FILES.drops, []) || [];
  if (!Array.isArray(ledger)) ledger = [];
  tradeJournal = readJSON(FILES.trades, []) || [];
  if (!Array.isArray(tradeJournal)) tradeJournal = [];
  reports = readJSON(FILES.reports, []) || [];
  if (!Array.isArray(reports)) reports = [];
  chatHistory = readJSON(FILES.chat, null) || null;
  walletTxs = readJSON(FILES.walletTx, []) || [];
  if (!Array.isArray(walletTxs)) walletTxs = [];
  mails = readJSON(FILES.mail, {}) || {};
  if (typeof mails !== 'object' || Array.isArray(mails)) mails = {};
  auctions = readJSON(FILES.auctions, { seq: 0, listings: {} }) || { seq: 0, listings: {} };
  if (!auctions || typeof auctions !== 'object' || typeof auctions.listings !== 'object' || Array.isArray(auctions.listings)) {
    auctions = { seq: 0, listings: {} };
  }
  if (!Number.isFinite(Number(auctions.seq))) auctions.seq = 0;
  escrow = readJSON(FILES.escrow, { seq: 0, items: {} }) || { seq: 0, items: {} };
  if (!escrow || typeof escrow !== 'object' || typeof escrow.items !== 'object' || Array.isArray(escrow.items)) {
    escrow = { seq: 0, items: {} };
  }
  if (!Number.isFinite(Number(escrow.seq))) escrow.seq = 0;
  auctionJournal = readJSON(FILES.auctionJournal, { entries: [] }) || { entries: [] };
  if (!auctionJournal || !Array.isArray(auctionJournal.entries)) auctionJournal = { entries: [] };
  wanted = readJSON(FILES.wanted, { seq: 0, orders: {} }) || { seq: 0, orders: {} };
  if (!wanted || typeof wanted !== 'object' || typeof wanted.orders !== 'object' || Array.isArray(wanted.orders)) {
    wanted = { seq: 0, orders: {} };
  }
  if (!Number.isFinite(Number(wanted.seq))) wanted.seq = 0;
  homes = readJSON(FILES.homes, { seq: 0, homes: {} }) || { seq: 0, homes: {} };
  if (!homes || typeof homes !== 'object' || typeof homes.homes !== 'object' || Array.isArray(homes.homes)) {
    homes = { seq: 0, homes: {} };
  }
  homeVisits = readJSON(FILES.homeVisits, { seq: 0, visits: {}, byPid: {} }) || { seq: 0, visits: {}, byPid: {} };
  if (!homeVisits || typeof homeVisits !== 'object' || typeof homeVisits.visits !== 'object' || Array.isArray(homeVisits.visits)) {
    homeVisits = { seq: 0, visits: {}, byPid: {} };
  }
  if (!homeVisits.byPid || typeof homeVisits.byPid !== 'object') homeVisits.byPid = {};
  homeJournal = readJSON(FILES.homeJournal, { entries: [] }) || { entries: [] };
  if (!homeJournal || !Array.isArray(homeJournal.entries)) homeJournal = { entries: [] };
  stalls = readJSON(FILES.stalls, { seq: 0, list: {} }) || { seq: 0, list: {} };
  if (!stalls || typeof stalls !== 'object' || typeof stalls.list !== 'object' || Array.isArray(stalls.list)) {
    stalls = { seq: 0, list: {} };
  }
  if (!Number.isFinite(Number(stalls.seq))) stalls.seq = 0;
  stallJournal = readJSON(FILES.stallJournal, { entries: [] }) || { entries: [] };
  if (!stallJournal || !Array.isArray(stallJournal.entries)) stallJournal = { entries: [] };
  homeSocial = readJSON(FILES.homeSocial, { seq: 0, likes: {}, comments: {}, voterDay: {} }) ||
    { seq: 0, likes: {}, comments: {}, voterDay: {} };
  if (!homeSocial || typeof homeSocial !== 'object') homeSocial = { seq: 0, likes: {}, comments: {}, voterDay: {} };
  if (!homeSocial.likes || typeof homeSocial.likes !== 'object' || Array.isArray(homeSocial.likes)) homeSocial.likes = {};
  if (!homeSocial.comments || typeof homeSocial.comments !== 'object' || Array.isArray(homeSocial.comments)) homeSocial.comments = {};
  if (!homeSocial.voterDay || typeof homeSocial.voterDay !== 'object' || Array.isArray(homeSocial.voterDay)) homeSocial.voterDay = {};
  if (!Number.isFinite(Number(homeSocial.seq))) homeSocial.seq = 0;
  auth = readJSON(FILES.auth, { v: 1, accounts: {}, links: {}, rebinds: {} }) || { v: 1, accounts: {}, links: {}, rebinds: {} };
  if (!auth || typeof auth !== 'object' || !auth.accounts || typeof auth.accounts !== 'object' || Array.isArray(auth.accounts)) {
    auth = { v: 1, accounts: {}, links: {}, rebinds: {} };
  }
  if (!auth.links || typeof auth.links !== 'object' || Array.isArray(auth.links)) auth.links = {};
  /* p96：按来源 IP 的重绑限额/审计缓存 */
  if (!auth.rebinds || typeof auth.rebinds !== 'object' || Array.isArray(auth.rebinds)) auth.rebinds = {};
  if (!Number.isFinite(Number(auth.v))) auth.v = 1;
  authRevNo++;
}

function profile(pid) {
  if (!profiles[pid]) {
    profiles[pid] = {
      id: pid, name: '', hero: 'sheng', maxFloor: 1, createdAt: Date.now(), lastSeen: Date.now(),
      // p49：等级与钱包字段默认值；迁移在 leveling / wallet 首次调用时执行
      level: 1, exp: 0, totalExp: 0, levelVersion: 0, starterExpGranted: false,
      gold: 0, diamond: 0, walletVersion: 0, walletImportedAt: 0,
      // p52：洞窟钥匙服务端账本
      keys: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 }, keyVersion: 0, keyImportedAt: 0,
      // p54：七日签到与新手礼包
      signin: { last: '', streak: 0, cycle: 0, total: 0 }, starterGiftAt: 0
    };
  }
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
/* p49：钱包流水，保留最近 20000 条用于对账与客服追溯 */
function addWalletTx(entry) {
  walletTxs.push(entry);
  if (walletTxs.length > 20000) walletTxs = walletTxs.slice(-18000);
  walletDirty = true;
  scheduleSave();
}
function walletTxOf(pid, limit) {
  const out = [];
  for (let i = walletTxs.length - 1; i >= 0 && out.length < (limit || 50); i--) {
    if (walletTxs[i] && walletTxs[i].pid === pid) out.push(walletTxs[i]);
  }
  return out;
}
/* 对账：按类型汇总产出与消耗（正数为产出，负数为消耗） */
function walletTotals() {
  const byType = {};
  for (const tx of walletTxs) {
    if (!tx) continue;
    const row = byType[tx.type] || (byType[tx.type] = { gold: 0, diamond: 0, count: 0 });
    row.gold += Number(tx.gold) || 0;
    row.diamond += Number(tx.diamond) || 0;
    row.count += 1;
  }
  return byType;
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
/* p51 G3：邮箱。按 pid 分箱，entry 结构由 mail 模块定义；这里只负责持久化与增删改查 */
function mailbox(pid) {
  if (!mails[pid] || typeof mails[pid] !== 'object') mails[pid] = { seq: 0, list: [] };
  if (!Array.isArray(mails[pid].list)) mails[pid].list = [];
  return mails[pid];
}
function mailAdd(pid, entry) {
  const box = mailbox(pid);
  box.seq = (box.seq || 0) + 1;
  const e = Object.assign({ id: 'm' + box.seq, at: Date.now(), read: false }, entry || {});
  box.list.push(e);
  mailDirty = true;
  scheduleSave();
  return e;
}
function mailList(pid) { return mailbox(pid).list; }
function mailOf(pid, id) { return mailbox(pid).list.find(function (m) { return m.id === id; }) || null; }
function mailUpdate(pid, id, patch) {
  const m = mailOf(pid, id);
  if (!m) return null;
  Object.assign(m, patch || {});
  mailDirty = true;
  scheduleSave();
  return m;
}
function mailDelete(pid, ids) {
  const box = mailbox(pid);
  const set = new Set(Array.isArray(ids) ? ids.map(String) : [String(ids || '')]);
  const before = box.list.length;
  box.list = box.list.filter(function (m) { return !set.has(m.id); });
  if (box.list.length !== before) { mailDirty = true; scheduleSave(); }
  return before - box.list.length;
}
function mailCount() {
  let n = 0;
  for (const k of Object.keys(mails)) n += (mails[k] && mails[k].list ? mails[k].list.length : 0);
  return n;
}
/* ---------- p66：拍卖行持久化 ----------
   挂单 / 托管 / 审计三张表分开落盘：
   - auction-listings.json：全量挂单，已结算只保留最近 5000 条
   - auction-escrow.json：托管物品，sold/returned 保留 30 天用于审计
   - auction-journal.json：上架/成交/下架/过期/恢复，保留 10000 条 */
function auctionSeqNext() {
  auctions.seq = Math.max(0, Number(auctions.seq) || 0) + 1;
  auctionDirty = true;
  scheduleSave();
  return 'au_' + String(auctions.seq).padStart(6, '0');
}
function auctionsAll() {
  return Object.keys(auctions.listings).map(function (k) { return auctions.listings[k]; }).filter(Boolean);
}
function auctionOf(id) { return auctions.listings[String(id || '')] || null; }
function auctionSave(listing) {
  if (!listing || !listing.id) return null;
  auctions.listings[listing.id] = listing;
  auctions.seq = Math.max(Number(auctions.seq) || 0, parseInt(String(listing.id).replace(/\D/g, ''), 10) || 0);
  auctionDirty = true;
  scheduleSave();
  return listing;
}
function escrowSeqNext() {
  escrow.seq = Math.max(0, Number(escrow.seq) || 0) + 1;
  escrowDirty = true;
  scheduleSave();
  return 'ai_' + String(escrow.seq).padStart(6, '0');
}
function escrowAll() {
  return Object.keys(escrow.items).map(function (k) { return escrow.items[k]; }).filter(Boolean);
}
function escrowOf(id) { return escrow.items[String(id || '')] || null; }
function escrowAdd(item) {
  if (!item || !item.itemId) return null;
  escrow.items[item.itemId] = item;
  escrow.seq = Math.max(Number(escrow.seq) || 0, parseInt(String(item.itemId).replace(/\D/g, ''), 10) || 0);
  escrowDirty = true;
  scheduleSave();
  return item;
}
function escrowUpdate(id, patch) {
  const it = escrowOf(id);
  if (!it) return null;
  Object.assign(it, patch || {});
  it.updatedAt = Date.now();
  escrowDirty = true;
  scheduleSave();
  return it;
}
function auctionJournalAdd(entry) {
  const e = Object.assign({ at: Date.now() }, entry || {});
  auctionJournal.entries.push(e);
  if (auctionJournal.entries.length > 10000) auctionJournal.entries = auctionJournal.entries.slice(-9000);
  auctionJournalDirty = true;
  scheduleSave();
  return e;
}
function auctionJournalAll() { return auctionJournal.entries; }
/* ---------- p81：求购单持久化 ----------
   auction-wanted.json：买家发布的求购单，active / done / cancelled / expired 全量保留，
   资金托管额与成交进度都在单内，重启后按 escrowGold 对账 */
function wantedSeqNext() {
  wanted.seq = Math.max(0, Number(wanted.seq) || 0) + 1;
  wantedDirty = true;
  scheduleSave();
  return 'aw_' + String(wanted.seq).padStart(6, '0');
}
function wantedAll() {
  return Object.keys(wanted.orders).map(function (k) { return wanted.orders[k]; }).filter(Boolean);
}
function wantedOf(id) { return wanted.orders[String(id || '')] || null; }
function wantedSave(order) {
  if (!order || !order.id) return null;
  wanted.orders[order.id] = order;
  wanted.seq = Math.max(Number(wanted.seq) || 0, parseInt(String(order.id).replace(/\D/g, ''), 10) || 0);
  wantedDirty = true;
  scheduleSave();
  return order;
}
function wantedPrune(now) {
  const ts = Number(now) || Date.now();
  const list = wantedAll();
  if (list.length <= 5000) return;
  const keep = list.filter(function (o) {
    if (o.status === 'active') return true;
    return ts - (o.closedAt || o.createdAt || 0) < 30 * 86400000;
  }).sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); }).slice(-4500);
  const map = {};
  for (const o of keep) map[o.id] = o;
  wanted.orders = map;
  wantedDirty = true;
}
/* 按流水 id 查找：重启对账用，避免把半成交写回 active */
function walletTxFind(id) {
  const key = String(id || '');
  if (!key) return null;
  for (let i = walletTxs.length - 1; i >= 0; i--) {
    if (walletTxs[i] && walletTxs[i].id === key) return walletTxs[i];
  }
  return null;
}
/* ---------- p70：家园持久化 ----------
   homes.json         每个账号一份家园（草稿 + 已发布快照 + 托管）
   home-visits.json   访客实例（击杀/领取/状态），保留 30 天
   home-journal.json  发布/下架/进入/击杀/领取流水，保留 10000 条 */
function homesAll() {
  return Object.keys(homes.homes).map(function (k) { return homes.homes[k]; }).filter(Boolean);
}
function homeOf(pid) { return homes.homes[String(pid || '')] || null; }
function homeSave(home) {
  if (!home || !home.pid) return null;
  homes.homes[home.pid] = home;
  homesDirty = true;
  scheduleSave();
  return home;
}
function homeSeqNext() {
  homes.seq = Math.max(0, Number(homes.seq) || 0) + 1;
  homesDirty = true;
  scheduleSave();
  return homes.seq;
}
function homeVisitOf(id) { return homeVisits.visits[String(id || '')] || null; }
function homeVisitAdd(visit) {
  if (!visit || !visit.id) return null;
  homeVisits.visits[visit.id] = visit;
  const pid = String(visit.visitorPid || '');
  if (pid) {
    const list = homeVisits.byPid[pid] || (homeVisits.byPid[pid] = []);
    if (list.indexOf(visit.id) < 0) list.push(visit.id);
  }
  homeVisitsDirty = true;
  scheduleSave();
  return visit;
}
function homeVisitUpdate(id, patch) {
  const v = homeVisitOf(id);
  if (!v) return null;
  Object.assign(v, patch || {});
  homeVisitsDirty = true;
  scheduleSave();
  return v;
}
function homeVisitsOf(pid) {
  const ids = homeVisits.byPid[String(pid || '')] || [];
  const out = [];
  for (const id of ids) {
    const v = homeVisits.visits[id];
    if (v) out.push(v);
  }
  return out;
}
function homeVisitsAll() {
  return Object.keys(homeVisits.visits).map(function (k) { return homeVisits.visits[k]; }).filter(Boolean);
}
/* 过旧实例清理：非活跃且超过 30 天的删除 */
function homeVisitsPrune(now) {
  const ts = Number(now) || Date.now();
  const keep = {};
  const byPid = {};
  for (const id of Object.keys(homeVisits.visits)) {
    const v = homeVisits.visits[id];
    if (!v) continue;
    if (v.state === 'active') { keep[id] = v; }
    else if (ts - (v.leftAt || v.enteredAt || 0) < 30 * 86400000) keep[id] = v;
    if (!keep[id]) continue;
    const pid = String(v.visitorPid || '');
    if (pid) (byPid[pid] || (byPid[pid] = [])).push(id);
  }
  const before = Object.keys(homeVisits.visits).length;
  homeVisits.visits = keep;
  homeVisits.byPid = byPid;
  if (before !== Object.keys(keep).length) {
    homeVisitsDirty = true;
    scheduleSave();
  }
}
function homeJournalAdd(entry) {
  const e = Object.assign({ at: Date.now() }, entry || {});
  homeJournal.entries.push(e);
  if (homeJournal.entries.length > 10000) homeJournal.entries = homeJournal.entries.slice(-9000);
  homeJournalDirty = true;
  scheduleSave();
  return e;
}
function homeJournalAll() { return homeJournal.entries; }
/* 归档裁剪：保留在售 + 最近结算，防止文件无限增长 */
function auctionPrune(now) {
  const ts = Number(now) || Date.now();
  const list = auctionsAll();
  if (list.length <= 5000) return;
  const remain = list.filter(function (l) {
    if (l.status === 'active') return true;
    return ts - (l.soldAt || l.createdAt || 0) < 30 * 86400000;
  });
  const sorted = remain.sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });
  const keep = sorted.slice(-4500);
  const map = {};
  for (const l of keep) map[l.id] = l;
  auctions.listings = map;
  auctionDirty = true;
}
function escrowPrune(now) {
  const ts = Number(now) || Date.now();
  const list = escrowAll();
  if (list.length <= 6000) return;
  const keep = list.filter(function (it) {
    if (it.status === 'escrow') return true;
    return ts - (it.updatedAt || it.createdAt || 0) < 30 * 86400000;
  }).sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); }).slice(-4500);
  const map = {};
  for (const it of keep) map[it.itemId] = it;
  escrow.items = map;
  escrowDirty = true;
}
/* ---------- p83：摆摊持久化 ----------
   stalls.json        摊位与摊位内商品（含托管快照 / 退还重试标记）
   stall-journal.json 摆摊审计流水（开业 / 上架 / 成交 / 收摊 / 退还） */
function stallSeqNext() {
  stalls.seq = Math.max(0, Number(stalls.seq) || 0) + 1;
  stallsDirty = true;
  scheduleSave();
  return 'st_' + String(stalls.seq).padStart(6, '0');
}
function stallsAll() {
  return Object.keys(stalls.list).map(function (k) { return stalls.list[k]; }).filter(Boolean);
}
function stallOf(id) { return stalls.list[String(id || '')] || null; }
function stallSave(stall) {
  if (!stall || !stall.id) return null;
  stalls.list[stall.id] = stall;
  stalls.seq = Math.max(Number(stalls.seq) || 0, parseInt(String(stall.id).replace(/\D/g, ''), 10) || 0);
  stallsDirty = true;
  scheduleSave();
  return stall;
}
function stallJournalAdd(entry) {
  const e = Object.assign({ at: Date.now() }, entry || {});
  stallJournal.entries.push(e);
  if (stallJournal.entries.length > 10000) stallJournal.entries = stallJournal.entries.slice(-9000);
  stallJournalDirty = true;
  scheduleSave();
  return e;
}
function stallJournalAll() { return stallJournal.entries; }
function stallPrune(now) {
  const ts = Number(now) || Date.now();
  const list = stallsAll();
  if (list.length <= 2000) return;
  const keep = list.filter(function (s) {
    if (s.status === 'open') return true;
    if ((s.items || []).some(function (it) { return it && it.returnPending; })) return true;
    return ts - (s.closedAt || s.createdAt || 0) < 7 * 86400000;
  }).sort(function (a, b) { return (a.createdAt || 0) - (b.createdAt || 0); }).slice(-1500);
  const map = {};
  for (const s of keep) map[s.id] = s;
  stalls.list = map;
  stallsDirty = true;
}
/* ---------- p88：家园社交持久化 ----------
   home-social.json
     likes     家园 pid -> { count, voters: { 访客 pid: 'YYYYMMDD' } }（voters 记录最近点赞日，用于每日 1 次）
     comments  家园 pid -> [ { id, pid, name, text, day, at } ]（单家园最多 100 条）
     voterDay  访客 pid -> { day, n }（每日点赞总数上限，防刷） */
function homeLikeStat(pid) {
  const key = String(pid || '');
  let st = homeSocial.likes[key];
  if (!st || typeof st !== 'object') st = homeSocial.likes[key] = { count: 0, voters: {} };
  if (!st.voters || typeof st.voters !== 'object') st.voters = {};
  if (!Number.isFinite(Number(st.count))) st.count = 0;
  return st;
}
function homeLikeSave(pid, stat) {
  const key = String(pid || '');
  if (!key || !stat) return null;
  homeSocial.likes[key] = stat;
  homeSocialDirty = true;
  scheduleSave();
  return stat;
}
function homeCommentsOf(pid) {
  const key = String(pid || '');
  const rows = homeSocial.comments[key];
  return Array.isArray(rows) ? rows : [];
}
function homeCommentPush(pid, entry) {
  const key = String(pid || '');
  if (!key || !entry) return null;
  homeSocial.seq = Math.max(0, Number(homeSocial.seq) || 0) + 1;
  const row = Object.assign({ id: 'hc_' + String(homeSocial.seq).padStart(6, '0'), at: Date.now() }, entry);
  const rows = homeCommentsOf(key).slice();
  rows.push(row);
  /* 单家园留言只保留最近 100 条，避免文件无限增长 */
  homeSocial.comments[key] = rows.slice(-100);
  homeSocialDirty = true;
  scheduleSave();
  return row;
}
function homeCommentDelete(pid, id) {
  const key = String(pid || '');
  const rows = homeCommentsOf(key);
  const target = String(id || '');
  const next = rows.filter(function (r) { return r && r.id !== target; });
  if (next.length === rows.length) return false;
  homeSocial.comments[key] = next;
  homeSocialDirty = true;
  scheduleSave();
  return true;
}
function homeVoterDay(pid) {
  const row = homeSocial.voterDay[String(pid || '')];
  return row && typeof row === 'object' ? row : null;
}
function homeVoterDaySet(pid, day, n) {
  const key = String(pid || '');
  if (!key) return null;
  homeSocial.voterDay[key] = { day: String(day || ''), n: Math.max(0, Math.round(Number(n) || 0)) };
  homeSocialDirty = true;
  scheduleSave();
  return homeSocial.voterDay[key];
}
function homeSocialStats() {
  let comments = 0, likes = 0;
  for (const k of Object.keys(homeSocial.comments)) {
    const rows = homeSocial.comments[k];
    if (Array.isArray(rows)) comments += rows.length;
  }
  for (const k of Object.keys(homeSocial.likes)) {
    const st = homeSocial.likes[k];
    if (st && Number(st.count) > 0) likes += Number(st.count);
  }
  return { likes: likes, comments: comments, homes: Object.keys(homeSocial.likes).length };
}
/* ---------- p91：身份绑定持久化 ----------
   accounts: pid -> { publicId, tokenHash, createdAt, updatedAt, legacy, rebindCount, lastRebindAt }
   令牌原文不落盘，只存 sha256；publicId 是对外公开的不透明标识 */
function authAll() { return auth; }
function authOf(pid) { return auth.accounts[String(pid || '')] || null; }
function authSave(pid, rec) {
  const key = String(pid || '');
  if (!key || !rec) return null;
  auth.accounts[key] = rec;
  /* p93：账号的 publicId 同时写入 links，离线玩家也能按同一标识还原 */
  if (rec.publicId) auth.links[key] = rec.publicId;
  authRevNo++;
  authDirty = true;
  scheduleSave();
  return rec;
}
/* p93：内部 pid -> publicId 的持久映射（不绑令牌，只用于对外脱敏与入站还原） */
function authLinkSave(pid, publicId) {
  const key = String(pid || '');
  const pub = String(publicId || '');
  if (!key || !pub) return '';
  auth.links[key] = pub;
  const rec = auth.accounts[key];
  if (rec && !rec.publicId) rec.publicId = pub;
  authRevNo++;
  authDirty = true;
  scheduleSave();
  return pub;
}
function authPublicOf(pid) {
  const key = String(pid || '');
  if (!key) return '';
  const rec = auth.accounts[key];
  if (rec && rec.publicId) return rec.publicId;
  return auth.links[key] || '';
}
function authByPublic(publicId) {
  const key = String(publicId || '');
  if (!key) return null;
  for (const pid of Object.keys(auth.accounts)) {
    const rec = auth.accounts[pid];
    if (rec && rec.publicId === key) return { pid: pid, rec: rec };
  }
  /* p93：只有 links（无账号/未绑定）的老档案同样可以按 publicId 还原 */
  for (const pid of Object.keys(auth.links)) {
    if (auth.links[pid] === key) return { pid: pid, rec: auth.accounts[pid] || null };
  }
  return null;
}
function authCount() { return Object.keys(auth.accounts).length; }
function authRev() { return authRevNo; }
/* p96：重绑限额等 auth 元数据变更后标记落盘（不含令牌原文） */
function authTouch() {
  authRevNo++;
  authDirty = true;
  scheduleSave();
}
/* p34：排行榜需要遍历账号档案（只读） */
function allProfiles() { return profiles; }
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { flush(); } catch (e) { console.error('[store] 定时落盘失败', e.message); }
  }, 800);
}
function dirtyRows() {
  const rows = [];
  function add(flag, file, data) { if (flag) rows.push({ file: file, data: data }); }
  add(ledgerDirty, FILES.drops, ledger);
  add(roomsDirty, FILES.rooms, rooms);
  add(tradesDirty, FILES.trades, tradeJournal);
  add(reportsDirty, FILES.reports, reports);
  add(chatDirty, FILES.chat, chatHistory || {});
  add(walletDirty, FILES.walletTx, walletTxs);
  add(mailDirty, FILES.mail, mails);
  add(auctionDirty, FILES.auctions, auctions);
  add(escrowDirty, FILES.escrow, escrow);
  add(auctionJournalDirty, FILES.auctionJournal, auctionJournal);
  add(wantedDirty, FILES.wanted, wanted);
  add(homesDirty, FILES.homes, homes);
  add(homeVisitsDirty, FILES.homeVisits, homeVisits);
  add(homeJournalDirty, FILES.homeJournal, homeJournal);
  add(stallsDirty, FILES.stalls, stalls);
  add(stallJournalDirty, FILES.stallJournal, stallJournal);
  add(homeSocialDirty, FILES.homeSocial, homeSocial);
  add(authDirty, FILES.auth, auth);
  /* 档案始终落盘（钱包余额 / 等级 / 钥匙 / 堆叠账本都在这里） */
  rows.push({ file: FILES.profiles, data: profiles });
  return rows;
}
function clearDirty() {
  ledgerDirty = false; roomsDirty = false; tradesDirty = false; reportsDirty = false;
  chatDirty = false; walletDirty = false; mailDirty = false; auctionDirty = false;
  escrowDirty = false; auctionJournalDirty = false; wantedDirty = false;
  homesDirty = false; homeVisitsDirty = false; homeJournalDirty = false;
  stallsDirty = false; stallJournalDirty = false; homeSocialDirty = false; authDirty = false;
}
/* 两阶段提交：prepare journal → 各文件原子写 → commit 标记 → 清理 */
function flush() {
  /* 上一次提交若因异常留了 journal，先重放，避免被新事务覆盖 */
  try { if (fs.existsSync(JOURNAL)) recoverJournal(); } catch (e) {}
  const rows = dirtyRows();
  const id = 'j' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  const files = {};
  for (const r of rows) files[r.file] = JSON.stringify(r.data, null, 0);
  try {
    journalWrite(files, id);
    for (const r of rows) atomicWriteText(r.file, files[r.file]);
    journalCommit(id);
    journalCleanup();
  } catch (e) {
    console.error('[store] 原子提交失败，保留 journal 待恢复:', e.message);
    throw e;
  }
  clearDirty();
  return { ok: true, id: id, files: rows.length };
}
/* p92：健康检查用的文件可读性快照（2 秒缓存，避免高频 /health 反复 stat）
   只校验可打开与可读首字节，不在这里解析 JSON，避免大档案拖慢健康接口。 */
let fileStatusCache = { at: 0, data: null };
function fileStatus(force) {
  const now = Date.now();
  if (!force && fileStatusCache.data && now - fileStatusCache.at < 2000) return fileStatusCache.data;
  const files = {};
  const unreadable = [];
  const missing = [];
  for (const key of Object.keys(FILES)) {
    const file = FILES[key];
    const row = { path: file, exists: false, readable: false, size: 0, mtimeMs: 0, error: '' };
    try {
      const st = fs.statSync(file);
      row.exists = true;
      row.size = st.size;
      row.mtimeMs = st.mtimeMs;
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(1);
        fs.readSync(fd, buf, 0, 1, 0);
        row.readable = true;
      } finally {
        fs.closeSync(fd);
      }
    } catch (e) {
      row.error = e.code || e.message;
      if (row.exists || e.code !== 'ENOENT') unreadable.push(key);
      else missing.push(key);
    }
    files[key] = row;
  }
  const data = { ok: unreadable.length === 0, dir: DATA_DIR, files: files, unreadable: unreadable, missing: missing, at: now };
  fileStatusCache = { at: now, data: data };
  return data;
}
function stats() {
  return {
    dataDir: DATA_DIR, profiles: Object.keys(profiles).length, rooms: Object.keys(rooms).length,
    ledger: ledger.length, trades: tradeJournal.length, reports: reports.length,
    walletTx: walletTxs.length, mail: mailCount(),
    auctions: Object.keys(auctions.listings).length,
    escrow: Object.keys(escrow.items).length,
    auctionJournal: auctionJournal.entries.length,
    wanted: Object.keys(wanted.orders).length,
    homes: Object.keys(homes.homes).length,
    homeVisits: Object.keys(homeVisits.visits).length,
    homeJournal: homeJournal.entries.length,
    stalls: Object.keys(stalls.list).length,
    stallJournal: stallJournal.entries.length,
    homeSocial: homeSocialStats()
  };
}

module.exports = {
  load, profile, updateProfile, raiseMaxFloor, saveRoom, removeRoom, addLedger, flush, stats, fileStatus,
  DATA_DIR, markFirstKill, takeEquipQuota, gearUsed, addTradeJournal, addReport, saveChat, readChat,
  setBlocks, blocksOf, allProfiles, addWalletTx, walletTxOf, walletTotals,
  mailbox, mailAdd, mailList, mailOf, mailUpdate, mailDelete, mailCount,
  auctionSeqNext, auctionsAll, auctionOf, auctionSave, auctionPrune,
  escrowSeqNext, escrowAll, escrowOf, escrowAdd, escrowUpdate, escrowPrune,
  auctionJournalAdd, auctionJournalAll, walletTxFind,
  wantedSeqNext, wantedAll, wantedOf, wantedSave, wantedPrune,
  homesAll, homeOf, homeSave, homeSeqNext,
  homeVisitOf, homeVisitAdd, homeVisitUpdate, homeVisitsOf, homeVisitsAll, homeVisitsPrune,
  homeJournalAdd, homeJournalAll,
  stallSeqNext, stallsAll, stallOf, stallSave, stallPrune, stallJournalAdd, stallJournalAll,
  homeLikeStat, homeLikeSave, homeCommentsOf, homeCommentPush, homeCommentDelete,
  homeVoterDay, homeVoterDaySet, homeSocialStats,
  /* p91：原子提交 / 崩溃注入 / 身份绑定 */
  atomicWrite, atomicWriteText, recoverJournal, __setCrashAt,
  journalPaths: { journal: JOURNAL, commit: JOURNAL_COMMIT },
  authAll, authOf, authSave, authByPublic, authCount, authRev, authTouch,
  authLinkSave, authPublicOf};
