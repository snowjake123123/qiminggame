#!/usr/bin/env node
/* p92：小时级数据备份（Node 14 兼容，无第三方依赖）
   - 覆盖 QM_DATA_DIR 下全部 .json（含子目录）
   - 每份备份写 manifest.json：相对路径 / 字节数 / md5
   - 复制后重新校验源文件与副本的大小、md5，失败自动重试
   - 只保留最近 QM_BACKUP_KEEP 份（默认 24），并写 status.json 供 /health 读取
   环境变量：
     QM_DATA_DIR          默认 /opt/qiminggame/data
     QM_BACKUP_DIR        默认 /opt/qiminggame/backups
     QM_BACKUP_KEEP       默认 24
     QM_BACKUP_RETRIES    默认 3（单文件重试次数）
     QM_BACKUP_LOCK_MS    默认 2 小时（超过视为陈旧锁） */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const VERSION = 'p92';
const DATA_DIR = process.env.QM_DATA_DIR || '/opt/qiminggame/data';
const BACKUP_DIR = process.env.QM_BACKUP_DIR || '/opt/qiminggame/backups';
const KEEP = Math.max(1, parseInt(process.env.QM_BACKUP_KEEP || '24', 10) || 24);
const RETRIES = Math.max(1, parseInt(process.env.QM_BACKUP_RETRIES || '3', 10) || 3);
const LOCK_MS = Math.max(60000, parseInt(process.env.QM_BACKUP_LOCK_MS || String(2 * 3600000), 10) || 2 * 3600000);
const PREFIX = 'backup-';
const STATUS_FILE = path.join(BACKUP_DIR, 'status.json');
const LOCK_FILE = path.join(BACKUP_DIR, '.backup.lock');

function pad(n) { return n < 10 ? '0' + n : String(n); }
function stamp(d) {
  const t = d || new Date();
  return t.getFullYear() + pad(t.getMonth() + 1) + pad(t.getDate()) + '-' +
    pad(t.getHours()) + pad(t.getMinutes()) + pad(t.getSeconds());
}
function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
}
function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}
function writeJSONAtomic(file, obj) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}
function rmrf(target) {
  let st;
  try { st = fs.lstatSync(target); } catch (e) { return; }
  if (st.isDirectory()) {
    let rows = [];
    try { rows = fs.readdirSync(target); } catch (e) { return; }
    for (const name of rows) rmrf(path.join(target, name));
    try { fs.rmdirSync(target); } catch (e) {}
  } else {
    try { fs.unlinkSync(target); } catch (e) {}
  }
}
function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}
/* 递归收集 .json；单个文件读不到时记录错误，交给上层判定失败 */
function collectJson(dir, base, out, errors) {
  let rows = [];
  try { rows = fs.readdirSync(dir); } catch (e) {
    errors.push({ path: base || '.', error: e.code || e.message });
    return;
  }
  rows.sort();
  for (const name of rows) {
    const full = path.join(dir, name);
    const rel = base ? (base + '/' + name) : name;
    let st;
    try { st = fs.statSync(full); } catch (e) {
      errors.push({ path: rel, error: e.code || e.message });
      continue;
    }
    if (st.isDirectory()) collectJson(full, rel, out, errors);
    else if (st.isFile() && /\.json$/i.test(name)) out.push({ abs: full, rel: rel, size: st.size });
  }
}
function md5File(file) {
  return new Promise(function (resolve, reject) {
    const hash = crypto.createHash('md5');
    const rs = fs.createReadStream(file);
    rs.on('data', function (chunk) { hash.update(chunk); });
    rs.on('error', reject);
    rs.on('end', function () { resolve(hash.digest('hex')); });
  });
}
function copyFile(src, dst) {
  return new Promise(function (resolve, reject) {
    const rs = fs.createReadStream(src);
    const ws = fs.createWriteStream(dst);
    let done = false;
    function fail(err) {
      if (done) return;
      done = true;
      try { rs.destroy(); } catch (e) {}
      try { ws.destroy(); } catch (e) {}
      reject(err);
    }
    rs.on('error', fail);
    ws.on('error', fail);
    ws.on('finish', function () { if (!done) { done = true; resolve(); } });
    rs.pipe(ws);
  });
}
/* 单文件复制 + 双向校验；源文件在复制期间被重写时也视为失败并重试 */
async function copyVerified(item, dst, retries) {
  let lastErr = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    let tmp = dst + '.tmp-' + attempt;
    try {
      await copyFile(item.abs, tmp);
      const srcSize = fs.statSync(item.abs).size;
      const dstSize = fs.statSync(tmp).size;
      if (srcSize !== dstSize) throw new Error('size mismatch ' + dstSize + ' != ' + srcSize);
      const srcMd5 = await md5File(item.abs);
      const dstMd5 = await md5File(tmp);
      if (srcMd5 !== dstMd5) throw new Error('md5 mismatch ' + dstMd5 + ' != ' + srcMd5);
      fs.renameSync(tmp, dst);
      return { path: item.rel, size: dstSize, md5: dstMd5, attempts: attempt };
    } catch (e) {
      lastErr = e;
      try { fs.unlinkSync(tmp); } catch (e2) {}
      if (attempt < retries) await sleep(150 * attempt);
    }
  }
  throw new Error(item.rel + ': ' + (lastErr && lastErr.message || 'copy failed'));
}

function acquireLock() {
  ensureDir(BACKUP_DIR);
  try {
    const raw = fs.readFileSync(LOCK_FILE, 'utf8');
    const pid = parseInt(raw, 10) || 0;
    const st = fs.statSync(LOCK_FILE);
    const age = Date.now() - st.mtimeMs;
    let alive = false;
    if (pid > 0) {
      try { process.kill(pid, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; }
    }
    if (alive && age < LOCK_MS) return { ok: false, pid: pid };
    try { fs.unlinkSync(LOCK_FILE); } catch (e) {}
  } catch (e) {}
  try { fs.writeFileSync(LOCK_FILE, String(process.pid), { flag: 'wx' }); }
  catch (e) { return { ok: false, pid: 0 }; }
  return { ok: true };
}
function releaseLock() {
  try {
    const raw = fs.readFileSync(LOCK_FILE, 'utf8');
    if (String(process.pid) === raw.trim()) fs.unlinkSync(LOCK_FILE);
  } catch (e) {}
}
function listBackups() {
  let rows = [];
  try { rows = fs.readdirSync(BACKUP_DIR); } catch (e) { return []; }
  const out = [];
  for (const name of rows) {
    if (name.indexOf(PREFIX) !== 0) continue;
    const full = path.join(BACKUP_DIR, name);
    let st;
    try { st = fs.statSync(full); } catch (e) { continue; }
    if (st.isDirectory()) out.push({ name: name, dir: full, at: st.mtimeMs });
  }
  out.sort(function (a, b) { return b.name < a.name ? -1 : (b.name > a.name ? 1 : 0); });
  return out;
}
function prune(keep) {
  const list = listBackups();
  const removed = [];
  for (let i = keep; i < list.length; i++) {
    rmrf(list[i].dir);
    removed.push(list[i].name);
  }
  return removed;
}
function cleanupTemps() {
  let rows = [];
  try { rows = fs.readdirSync(BACKUP_DIR); } catch (e) { return; }
  const now = Date.now();
  for (const name of rows) {
    if (name.indexOf('.tmp-') !== 0) continue;
    const full = path.join(BACKUP_DIR, name);
    try {
      const st = fs.statSync(full);
      if (now - st.mtimeMs > 6 * 3600000) rmrf(full);
    } catch (e) {}
  }
}
function readStatus() {
  return readJSON(STATUS_FILE, null);
}

async function run() {
  const startedAt = Date.now();
  const prev = readStatus() || {};
  ensureDir(BACKUP_DIR);
  cleanupTemps();
  const lock = acquireLock();
  if (!lock.ok) {
    const body = {
      ok: false, version: VERSION, skipped: true, reason: 'locked',
      lockPid: lock.pid, at: new Date().toISOString(), lastAttemptAt: startedAt,
      lastSuccessAt: prev.lastSuccessAt || 0, dataDir: DATA_DIR, backupDir: BACKUP_DIR, keep: KEEP
    };
    writeJSONAtomic(STATUS_FILE, body);
    console.error('[backup] skipped: another backup is running (pid=' + lock.pid + ')');
    return 0;
  }
  const name = PREFIX + stamp();
  let tmpDir = path.join(BACKUP_DIR, '.tmp-' + name + '-' + process.pid);
  const finalDir = path.join(BACKUP_DIR, name);
  try {
    const errors = [];
    const files = [];
    collectJson(DATA_DIR, '', files, errors);
    if (errors.length) throw new Error('无法读取数据目录：' + JSON.stringify(errors));
    if (!files.length) throw new Error('数据目录下没有 .json 文件：' + DATA_DIR);
    rmrf(tmpDir);
    ensureDir(tmpDir);
    const manifestFiles = [];
    for (const item of files) {
      const dst = path.join(tmpDir, item.rel);
      ensureDir(path.dirname(dst));
      manifestFiles.push(await copyVerified(item, dst, RETRIES));
    }
    const totalBytes = manifestFiles.reduce(function (a, f) { return a + f.size; }, 0);
    const manifest = {
      version: VERSION, name: name, createdAt: startedAt, dataDir: DATA_DIR,
      count: manifestFiles.length, totalBytes: totalBytes, checksum: 'md5', files: manifestFiles
    };
    writeJSONAtomic(path.join(tmpDir, 'manifest.json'), manifest);
    rmrf(finalDir);
    fs.renameSync(tmpDir, finalDir);
    const removed = prune(KEEP);
    const status = {
      ok: true, version: VERSION, name: name, at: new Date(startedAt).toISOString(),
      lastAttemptAt: startedAt, lastSuccessAt: startedAt, elapsedMs: Date.now() - startedAt,
      dataDir: DATA_DIR, backupDir: BACKUP_DIR, keep: KEEP,
      count: manifestFiles.length, totalBytes: totalBytes, removed: removed,
      lastError: ''
    };
    writeJSONAtomic(STATUS_FILE, status);
    console.log('[backup] ok ' + name + ' files=' + manifestFiles.length + ' bytes=' + totalBytes +
      ' kept=' + Math.min(KEEP, listBackups().length) + ' elapsed=' + status.elapsedMs + 'ms');
    return 0;
  } catch (e) {
    rmrf(tmpDir);
    const msg = e && e.message || String(e);
    const status = {
      ok: false, version: VERSION, name: name, at: new Date().toISOString(),
      lastAttemptAt: startedAt, lastSuccessAt: prev.lastSuccessAt || 0,
      elapsedMs: Date.now() - startedAt, dataDir: DATA_DIR, backupDir: BACKUP_DIR,
      keep: KEEP, count: 0, totalBytes: 0, lastError: msg
    };
    try { writeJSONAtomic(STATUS_FILE, status); } catch (e2) {}
    console.error('[backup] FAILED ' + msg);
    return 1;
  } finally {
    releaseLock();
  }
}

module.exports = {
  run, collectJson, md5File, copyVerified, prune, listBackups, readStatus,
  STATUS_FILE, BACKUP_DIR, DATA_DIR
};

if (require.main === module) {
  run().then(function (code) { process.exit(code); }).catch(function (e) {
    console.error('[backup] fatal', e);
    process.exit(1);
  });
}
