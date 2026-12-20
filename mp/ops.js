/* p92：运维健康快照与告警（与玩法逻辑解耦）
   - 汇总 store 文件可读性、最近备份、进程内存、ws 连接数、关键计数
   - 按阈值判定连续失败，触发可配置 webhook；未配置 webhook 时写本地告警日志
   - 告警地址只来自环境变量 QM_ALERT_WEBHOOK，仓库内不出现任何真实地址
   环境变量：
     QM_BACKUP_DIR          默认 /opt/qiminggame/backups
     QM_BACKUP_MAX_AGE_HOURS 默认 2（小时级备份 + 容忍一次延迟）
     QM_ALERT_WEBHOOK       可选，POST JSON
     QM_ALERT_LOG           默认 <data>/alerts.log
     QM_ALERT_THRESHOLD     默认 3（连续失败次数）
     QM_ALERT_COOLDOWN_MS   默认 30 分钟（同一故障不重复轰炸）
     QM_HEALTH_INTERVAL_MS  默认 60000（进程内巡检间隔） */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');

const state = {
  consecutiveFailures: 0,
  lastCheckAt: 0,
  lastAlertAt: 0,
  lastReason: '',
  active: false,
  lastDeliveryOk: null,
  lastDeliveryError: '',
  checks: 0
};
let ctx = null;
let timer = null;
let checking = false;

function envInt(name, def) {
  const n = parseInt(process.env[name] || String(def), 10);
  return Number.isFinite(n) && n >= 0 ? n : def;
}
function dataDir() {
  return process.env.QM_DATA_DIR || (ctx && ctx.store && ctx.store.DATA_DIR) || path.join(__dirname, 'data');
}
function backupDir() {
  return process.env.QM_BACKUP_DIR || '/opt/qiminggame/backups';
}
function alertLog() {
  return process.env.QM_ALERT_LOG || path.join(dataDir(), 'alerts.log');
}
function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}
function safe(fn, fallback) {
  try { return fn(); } catch (e) { return fallback; }
}
function mb(n) { return Math.round((Number(n) || 0) / 1048576 * 10) / 10; }

/* 最近备份状态：status.json 由 ops/backup.js 原子写入 */
function backupSnapshot() {
  const dir = backupDir();
  const maxAgeSec = Math.max(60, envInt('QM_BACKUP_MAX_AGE_HOURS', 2) * 3600);
  const status = readJSON(path.join(dir, 'status.json'), null);
  const now = Date.now();
  if (!status) {
    return {
      dir: dir, present: false, ok: false, stale: true, status: 'missing',
      lastAt: 0, ageSec: null, maxAgeSec: maxAgeSec, keep: null,
      count: 0, totalBytes: 0, error: '未找到备份状态（可能尚未安装备份 timer）'
    };
  }
  const lastAt = Number(status.lastSuccessAt) || 0;
  const ageSec = lastAt ? Math.round((now - lastAt) / 1000) : null;
  const stale = !lastAt || ageSec > maxAgeSec;
  const ok = !!status.ok && !stale;
  return {
    dir: dir, present: true, ok: ok, stale: stale,
    status: status.ok ? (stale ? 'stale' : 'ok') : 'failed',
    lastAt: lastAt, ageSec: ageSec, maxAgeSec: maxAgeSec,
    keep: status.keep != null ? status.keep : null,
    count: Number(status.count) || 0,
    totalBytes: Number(status.totalBytes) || 0,
    elapsedMs: Number(status.elapsedMs) || 0,
    error: status.lastError || ''
  };
}

function buildHealth() {
  const now = Date.now();
  const problems = [];
  const storeFiles = ctx && ctx.store && typeof ctx.store.fileStatus === 'function'
    ? safe(function () { return ctx.store.fileStatus(); }, { ok: false, dir: dataDir(), files: {}, unreadable: ['*'] })
    : { ok: false, dir: dataDir(), files: {}, unreadable: ['store.fileStatus 不可用'] };
  if (!storeFiles.ok) problems.push('store_unreadable');
  const backup = backupSnapshot();
  if (!backup.present) problems.push('backup_missing');
  else if (!backup.ok) problems.push(backup.stale ? 'backup_stale' : 'backup_failed');

  const mem = process.memoryUsage();
  const stats = ctx && ctx.store ? safe(function () { return ctx.store.stats(); }, {}) : {};
  const sessions = ctx && ctx.sessions ? ctx.sessions : new Set();
  const conns = ctx && typeof ctx.getConns === 'function' ? safe(ctx.getConns, new Set()) : new Set();
  const hallStats = ctx && ctx.hall && typeof ctx.hall.stats === 'function'
    ? safe(function () { return ctx.hall.stats(); }, {}) : {};
  const auctionStats = ctx && ctx.auction && typeof ctx.auction.stats === 'function'
    ? safe(function () { return ctx.auction.stats(); }, {}) : {};

  const threshold = Math.max(1, envInt('QM_ALERT_THRESHOLD', 3));
  const webhook = process.env.QM_ALERT_WEBHOOK || '';
  const localDegraded = state.active && !webhook;
  const deliveryDegraded = state.active && !!webhook && state.lastDeliveryOk === false;
  const ok = problems.length === 0 && !localDegraded && !deliveryDegraded;

  return {
    ok: ok,
    status: ok ? 'ok' : 'degraded',
    problems: problems,
    at: new Date(now).toISOString(),
    uptimeSec: ctx && ctx.startedAt ? Math.round((now - ctx.startedAt) / 1000) : null,
    mode: ctx ? (ctx.legacy ? 'legacy' : 'hall') : 'unknown',
    memory: {
      rss: mem.rss, heapTotal: mem.heapTotal, heapUsed: mem.heapUsed, external: mem.external || 0,
      rssMB: mb(mem.rss), heapUsedMB: mb(mem.heapUsed), heapTotalMB: mb(mem.heapTotal)
    },
    ws: { connections: conns.size || 0, sessions: sessions.size || 0 },
    counts: {
      profiles: Number(stats.profiles) || 0,
      homes: Number(stats.homes) || 0,
      auctions: Number(stats.auctions) || 0,
      mail: Number(stats.mail) || 0,
      rooms: Number(stats.rooms) || 0,
      stalls: Number(stats.stalls) || 0,
      online: hallStats.players != null ? Number(hallStats.players) || 0 : (sessions.size || 0)
    },
    storeHealth: storeFiles,
    backup: backup,
    alerts: {
      webhookConfigured: !!webhook,
      localLog: alertLog(),
      threshold: threshold,
      consecutiveFailures: state.consecutiveFailures,
      active: state.active,
      degraded: localDegraded || deliveryDegraded,
      lastAlertAt: state.lastAlertAt,
      lastReason: state.lastReason,
      lastDeliveryOk: state.lastDeliveryOk,
      lastDeliveryError: state.lastDeliveryError,
      checks: state.checks
    },
    auctionSummary: auctionStats
  };
}

function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
}
function appendLocalAlert(payload) {
  const file = alertLog();
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, JSON.stringify(payload) + '\n');
  return file;
}
function postWebhook(url, payload, cb) {
  let target;
  try { target = new URL(url); } catch (e) { return cb({ ok: false, error: 'webhook url 无效' }); }
  const body = Buffer.from(JSON.stringify(payload));
  const lib = target.protocol === 'https:' ? https : http;
  let done = false;
  function finish(r) { if (done) return; done = true; cb(r); }
  const req = lib.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || (target.protocol === 'https:' ? 443 : 80),
    path: target.pathname + target.search,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': body.length }
  }, function (res) {
    res.resume();
    res.on('end', function () { finish({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode }); });
  });
  req.setTimeout(5000, function () { req.destroy(new Error('timeout')); });
  req.on('error', function (e) { finish({ ok: false, error: e.message }); });
  req.write(body);
  req.end();
}

function fireAlert(snapshot) {
  const now = Date.now();
  state.active = true;
  state.lastAlertAt = now;
  state.lastReason = snapshot.problems.join(',') || 'unhealthy';
  state.lastDeliveryOk = null;
  state.lastDeliveryError = '';
  const payload = {
    source: 'qiminggame', level: 'critical', version: 'p92',
    title: '千层魔塔连续 ' + state.consecutiveFailures + ' 次健康检查失败',
    reason: state.lastReason,
    problems: snapshot.problems,
    consecutiveFailures: state.consecutiveFailures,
    host: os.hostname(), pid: process.pid, at: new Date(now).toISOString(),
    health: {
      store: snapshot.storeHealth, backup: snapshot.backup,
      memory: snapshot.memory, ws: snapshot.ws, counts: snapshot.counts
    }
  };
  const webhook = process.env.QM_ALERT_WEBHOOK || '';
  if (!webhook) {
    const file = appendLocalAlert(payload);
    state.lastDeliveryOk = false;
    state.lastDeliveryError = '未配置 QM_ALERT_WEBHOOK，已写本地告警日志 ' + file;
    return;
  }
  postWebhook(webhook, payload, function (r) {
    if (r.ok) {
      state.lastDeliveryOk = true;
      state.lastDeliveryError = '';
    } else {
      state.lastDeliveryOk = false;
      state.lastDeliveryError = r.error || ('HTTP ' + r.status);
      try { appendLocalAlert(Object.assign({}, payload, { webhookError: state.lastDeliveryError })); } catch (e) {}
    }
  });
}

/* 执行一次巡检（定时器 / 测试显式调用）；/health 只读快照，不改变计数 */
function check() {
  if (checking || !ctx) return null;
  checking = true;
  try {
    const snapshot = buildHealth();
    const now = Date.now();
    const threshold = Math.max(1, envInt('QM_ALERT_THRESHOLD', 3));
    const cooldown = Math.max(60000, envInt('QM_ALERT_COOLDOWN_MS', 30 * 60000));
    state.checks++;
    state.lastCheckAt = now;
    if (snapshot.problems.length) {
      state.consecutiveFailures++;
    } else {
      state.consecutiveFailures = 0;
    }
    const shouldAlert = state.consecutiveFailures >= threshold &&
      (!state.active || now - state.lastAlertAt >= cooldown);
    if (shouldAlert) fireAlert(snapshot);
    if (!snapshot.problems.length) {
      state.active = false;
      state.lastReason = '';
      if (state.lastDeliveryOk === null) state.lastDeliveryOk = true;
    }
    return buildHealth();
  } finally {
    checking = false;
  }
}

function start(options) {
  ctx = options || ctx;
  if (timer) return;
  const interval = Math.max(5000, envInt('QM_HEALTH_INTERVAL_MS', 60000));
  timer = setInterval(function () {
    try { check(); } catch (e) { console.error('[ops] check failed', e && e.message); }
  }, interval);
  if (timer.unref) timer.unref();
  const boot = setTimeout(function () {
    try { check(); } catch (e) {}
  }, 3000);
  if (boot.unref) boot.unref();
}
function stop() {
  if (timer) { clearInterval(timer); timer = null; }
}
function init(options) { ctx = options; }
function reset() {
  stop();
  ctx = null;
  state.consecutiveFailures = 0;
  state.lastCheckAt = 0;
  state.lastAlertAt = 0;
  state.lastReason = '';
  state.active = false;
  state.lastDeliveryOk = null;
  state.lastDeliveryError = '';
  state.checks = 0;
}

module.exports = {
  init, start, stop, reset, check, health: buildHealth,
  state: state, backupSnapshot
};
