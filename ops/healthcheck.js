#!/usr/bin/env node
/* p92：外部健康探针（Node 14 兼容）
   用途：进程挂掉 / /health 连续失败时也能告警（进程内告警兜不住进程退出）。
   每次运行读取本地计数，连续失败达到阈值后：
     - 配置了 QM_ALERT_WEBHOOK：POST JSON 到 webhook
     - 未配置：追加到 QM_ALERT_LOG（默认 <data>/alerts.log）
   环境变量：
     QM_HEALTH_URL        默认 http://127.0.0.1:18082/health
     QM_ALERT_WEBHOOK     可选，告警 webhook 地址
     QM_ALERT_LOG         默认 /opt/qiminggame/data/alerts.log
     QM_CHECK_STATE       默认 /opt/qiminggame/backups/.healthcheck.json
     QM_FAIL_THRESHOLD    默认 3
     QM_ALERT_COOLDOWN_MS 默认 30 分钟 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const os = require('os');

const VERSION = 'p92';
const HEALTH_URL = process.env.QM_HEALTH_URL || 'http://127.0.0.1:18082/health';
const WEBHOOK = process.env.QM_ALERT_WEBHOOK || '';
const ALERT_LOG = process.env.QM_ALERT_LOG || '/opt/qiminggame/data/alerts.log';
const STATE_FILE = process.env.QM_CHECK_STATE || '/opt/qiminggame/backups/.healthcheck.json';
const THRESHOLD = Math.max(1, parseInt(process.env.QM_FAIL_THRESHOLD || '3', 10) || 3);
const COOLDOWN = Math.max(60000, parseInt(process.env.QM_ALERT_COOLDOWN_MS || String(30 * 60000), 10) || 30 * 60000);

function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
}
function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}
function writeJSONAtomic(file, obj) {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}
function appendAlert(payload) {
  ensureDir(path.dirname(ALERT_LOG));
  fs.appendFileSync(ALERT_LOG, JSON.stringify(payload) + '\n');
}
function postJSON(urlStr, payload) {
  return new Promise(function (resolve) {
    let target;
    try { target = new URL(urlStr); } catch (e) { return resolve({ ok: false, error: 'bad webhook url' }); }
    const body = Buffer.from(JSON.stringify(payload));
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      path: target.pathname + target.search,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length }
    }, function (res) {
      res.resume();
      res.on('end', function () {
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode });
      });
    });
    req.setTimeout(5000, function () { req.destroy(new Error('timeout')); });
    req.on('error', function (e) { resolve({ ok: false, error: e.message }); });
    req.write(body);
    req.end();
  });
}
function fetchHealth() {
  return new Promise(function (resolve) {
    let target;
    try { target = new URL(HEALTH_URL); } catch (e) { return resolve({ ok: false, error: 'bad health url' }); }
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.get({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      path: target.pathname + target.search,
      timeout: 5000
    }, function (res) {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', function (chunk) { raw += chunk; if (raw.length > 1024 * 1024) req.destroy(); });
      res.on('end', function () {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return resolve({ ok: false, error: 'HTTP ' + res.statusCode, raw: raw.slice(0, 400) });
        }
        let body = null;
        try { body = JSON.parse(raw); } catch (e) {
          return resolve({ ok: false, error: 'invalid json', raw: raw.slice(0, 400) });
        }
        const healthy = body && body.ok !== false && body.status !== 'degraded' && body.status !== 'down';
        resolve({ ok: !!healthy, body: body, error: healthy ? '' : 'health degraded' });
      });
    });
    req.on('timeout', function () { req.destroy(new Error('timeout')); });
    req.on('error', function (e) { resolve({ ok: false, error: e.message }); });
  });
}

async function run() {
  const now = Date.now();
  const state = readJSON(STATE_FILE, { failures: 0, lastAt: 0, lastAlertAt: 0, lastError: '' }) || {};
  const result = await fetchHealth();
  const failures = result.ok ? 0 : (parseInt(state.failures, 10) || 0) + 1;
  let alerted = false;
  if (!result.ok && failures >= THRESHOLD && now - (state.lastAlertAt || 0) >= COOLDOWN) {
    const payload = {
      source: 'qiminggame-healthcheck', version: VERSION, level: 'critical',
      title: '千层魔塔 /health 连续失败 ' + failures + ' 次',
      reason: result.error || 'unhealthy', consecutiveFailures: failures,
      url: HEALTH_URL, host: os.hostname(), pid: process.pid, at: new Date(now).toISOString(),
      health: result.body || null
    };
    let delivered = false;
    if (WEBHOOK) {
      const r = await postJSON(WEBHOOK, payload);
      if (r.ok) delivered = true;
      else payload.webhookError = r.error || ('HTTP ' + r.status);
    }
    if (!delivered) appendAlert(payload);
    alerted = true;
    state.lastAlertAt = now;
  }
  writeJSONAtomic(STATE_FILE, {
    failures: result.ok ? 0 : failures,
    lastAt: now,
    lastOkAt: result.ok ? now : (state.lastOkAt || 0),
    lastAlertAt: state.lastAlertAt || 0,
    lastError: result.ok ? '' : (result.error || 'unhealthy'),
    threshold: THRESHOLD
  });
  console.log('[healthcheck] ' + (result.ok ? 'ok' : 'FAIL(' + failures + '/' + THRESHOLD + ') ' + (result.error || '')) +
    (alerted ? ' alert=sent' : ''));
  return result.ok ? 0 : 1;
}

module.exports = { fetchHealth, postJSON, appendAlert, run, STATE_FILE };

if (require.main === module) {
  run().then(function (code) { process.exit(code); }).catch(function (e) {
    console.error('[healthcheck] fatal', e);
    process.exit(1);
  });
}
