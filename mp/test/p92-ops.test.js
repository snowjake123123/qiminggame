/* p92：运维准入项自测（node mp/test/p92-ops.test.js）
   覆盖：
   1) 小时级备份：全量 JSON、md5/大小校验、失败重试、保留 N 份、status.json
   2) /health 运维快照：store 可读性、最近备份、内存、ws 连接、关键计数
   3) 告警：连续失败阈值、未配置 webhook 写本地日志并 degraded、配置 webhook 时 POST
   4) 日志轮转 / systemd timer / 安装脚本随仓库提供 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p92-' + tag + '-'));
}
function md5(file) {
  return crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');
}
function runBackup(dataDir, backupDir, keep, extraEnv) {
  const env = Object.assign({}, process.env, {
    QM_DATA_DIR: dataDir, QM_BACKUP_DIR: backupDir, QM_BACKUP_KEEP: String(keep),
    QM_BACKUP_RETRIES: '2'
  }, extraEnv || {});
  return spawnSync(process.execPath, [path.join(ROOT, 'ops', 'backup.js')], { env: env, encoding: 'utf8' });
}
function backupDirs(dir) {
  try {
    return fs.readdirSync(dir).filter(function (x) { return /^backup-\d{8}-\d{6}/.test(x); }).sort();
  } catch (e) { return []; }
}

async function main() {
  /* ---------- 1. 备份 ---------- */
  const data = tmpDir('data');
  const backups = tmpDir('backups');
  fs.mkdirSync(path.join(data, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(data, 'profiles.json'), JSON.stringify({ p1: { hp: 10 } }));
  fs.writeFileSync(path.join(data, 'homes.json'), JSON.stringify({ homes: { p1: {} } }));
  fs.writeFileSync(path.join(data, 'nested', 'extra.json'), JSON.stringify([1, 2, 3]));
  fs.writeFileSync(path.join(data, 'ignore.txt'), 'not json');

  let r = runBackup(data, backups, 2);
  eq(r.status, 0, '首次备份成功退出');
  ok(/files=3/.test(r.stdout), '备份覆盖全部 3 个 JSON（含子目录），忽略非 JSON');
  const first = backupDirs(backups)[0];
  const manifest = JSON.parse(fs.readFileSync(path.join(backups, first, 'manifest.json'), 'utf8'));
  eq(manifest.count, 3, 'manifest 记录 3 个文件');
  eq(manifest.files.find(function (f) { return f.path === 'nested/extra.json'; }).md5, md5(path.join(data, 'nested', 'extra.json')), '子目录 JSON md5 一致');
  eq(fs.statSync(path.join(backups, first, 'profiles.json')).size, fs.statSync(path.join(data, 'profiles.json')).size, '副本大小与源文件一致');

  await sleep(1100);
  r = runBackup(data, backups, 2);
  eq(r.status, 0, '第二次备份成功');
  await sleep(1100);
  r = runBackup(data, backups, 2);
  eq(r.status, 0, '第三次备份成功');
  eq(backupDirs(backups).length, 2, '只保留最近 2 份');
  const status = JSON.parse(fs.readFileSync(path.join(backups, 'status.json'), 'utf8'));
  eq(status.ok, true, 'status.json 标记成功');
  eq(status.keep, 2, 'status.json 记录保留份数');
  ok(status.lastSuccessAt > 0 && status.count === 3, 'status.json 带最后成功时间与文件数');

  /* 失败重试：去掉读权限后备份必须失败并落 status.ok=false（root 下 chmod 无效，跳过） */
  const canChmod = process.platform !== 'win32' && (!process.getuid || process.getuid() !== 0);
  if (canChmod) {
    const broken = path.join(data, 'nested', 'extra.json');
    fs.chmodSync(broken, 0o000);
    r = runBackup(data, backups, 2);
    fs.chmodSync(broken, 0o644);
    eq(r.status, 1, '不可读文件导致备份失败（重试后退出码 1）');
    const failed = JSON.parse(fs.readFileSync(path.join(backups, 'status.json'), 'utf8'));
    eq(failed.ok, false, '失败时 status.json 标记 ok=false');
    ok(/EACCES|permission denied/.test(failed.lastError), '失败原因写入 status.json');
  }

  /* ---------- 2. /health 运维快照 ---------- */
  runBackup(data, backups, 2);
  process.env.QM_DATA_DIR = data;
  process.env.QM_BACKUP_DIR = backups;
  process.env.QM_ALERT_THRESHOLD = '2';
  process.env.QM_ALERT_LOG = path.join(data, 'alerts.log');
  delete process.env.QM_ALERT_WEBHOOK;

  function freshOps() {
    delete require.cache[require.resolve('../ops')];
    return require('../ops');
  }
  function makeCtx(storeOk) {
    const sessions = new Set([{}, {}]);
    const conns = new Set([{}, {}, {}]);
    return {
      sessions: sessions,
      getConns: function () { return conns; },
      startedAt: Date.now() - 12345,
      legacy: false,
      auction: { stats: function () { return { active: 4 }; } },
      hall: { stats: function () { return { players: 2 }; } },
      store: {
        DATA_DIR: data,
        stats: function () { return { profiles: 7, homes: 5, auctions: 3, mail: 11, rooms: 1, stalls: 2 }; },
        fileStatus: function () {
          return storeOk
            ? { ok: true, dir: data, files: { profiles: { readable: true } }, unreadable: [], missing: [] }
            : { ok: false, dir: data, files: { profiles: { readable: false } }, unreadable: ['profiles'], missing: [] };
        }
      }
    };
  }

  let ops = freshOps();
  ops.reset();
  ops.init(makeCtx(true));
  let h = ops.health();
  eq(h.status, 'ok', 'store 可读 + 备份新鲜时 /health 为 ok');
  eq(h.ws.connections, 3, 'ws 连接数来自真实连接集合');
  eq(h.ws.sessions, 2, 'ws 会话数与连接数分开统计');
  eq(h.counts.profiles, 7, '关键计数：档案');
  eq(h.counts.homes, 5, '关键计数：家园');
  eq(h.counts.auctions, 3, '关键计数：拍卖');
  eq(h.counts.mail, 11, '关键计数：邮件');
  ok(h.memory.rss > 0 && h.memory.rssMB > 0, '返回进程内存 rss');
  eq(h.backup.present, true, '返回最近备份状态');
  ok(h.backup.ageSec != null && h.backup.ok, '返回最后备份时间与新鲜度');
  ok(h.storeHealth.ok && h.storeHealth.files, '返回 store 文件可读性');

  /* ---------- 3. 告警 ---------- */
  ops.reset();
  ops.init(makeCtx(false));
  const alertLog = path.join(data, 'alerts.log');
  try { fs.unlinkSync(alertLog); } catch (e) {}
  h = ops.check();
  eq(h.alerts.consecutiveFailures, 1, '第一次失败不告警，只累计');
  ok(!fs.existsSync(alertLog), '未到阈值不写告警日志');
  h = ops.check();
  eq(h.alerts.consecutiveFailures, 2, '连续失败达到阈值');
  eq(h.alerts.active, true, '达到阈值触发告警');
  eq(h.alerts.degraded, true, '未配置 webhook 时 /health 标记 degraded');
  ok(fs.existsSync(alertLog), '未配置 webhook 时写本地告警日志');
  const row = JSON.parse(fs.readFileSync(alertLog, 'utf8').trim().split('\n').pop());
  eq(row.level, 'critical', '本地告警日志含级别');
  ok(row.problems.indexOf('store_unreadable') >= 0, '告警内容包含失败原因');

  /* 配置 webhook：成功 POST 时不写本地日志 */
  let got = null;
  const srv = http.createServer(function (req, res) {
    let raw = '';
    req.on('data', function (c) { raw += c; });
    req.on('end', function () {
      try { got = JSON.parse(raw); } catch (e) {}
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise(function (resolve) { srv.listen(0, '127.0.0.1', resolve); });
  const port = srv.address().port;
  process.env.QM_ALERT_WEBHOOK = 'http://127.0.0.1:' + port + '/hook';
  try { fs.unlinkSync(alertLog); } catch (e) {}
  ops.reset();
  ops.init(makeCtx(false));
  ops.check();
  ops.check();
  await sleep(300);
  ok(got && got.consecutiveFailures === 2, 'webhook 收到连续失败告警');
  eq(got.source, 'qiminggame', 'webhook payload 带来源');
  ok(got.health && got.health.backup, 'webhook payload 带健康快照');
  eq(fs.existsSync(alertLog), false, 'webhook 投递成功时不写本地告警日志');
  srv.close();
  delete process.env.QM_ALERT_WEBHOOK;

  /* ---------- 4. 轮转 / timer / 安装脚本 ---------- */
  const lr = fs.readFileSync(path.join(ROOT, 'ops', 'logrotate', 'qiminggame'), 'utf8');
  ok(/ws\.log/.test(lr) && /web\.log/.test(lr), 'logrotate 覆盖 ws.log / web.log');
  ok(/daily/.test(lr) && /rotate 14/.test(lr) && /compress/.test(lr), 'logrotate 按天、保留 14 天、压缩');
  ok(/copytruncate/.test(lr), 'logrotate 用 copytruncate 兼容持有句柄的进程');
  const timer = fs.readFileSync(path.join(ROOT, 'ops', 'systemd', 'qiminggame-backup.timer'), 'utf8');
  ok(/OnCalendar=hourly/.test(timer) && /Persistent=true/.test(timer), 'systemd timer 小时级且补跑');
  const svc = fs.readFileSync(path.join(ROOT, 'ops', 'systemd', 'qiminggame-backup.service'), 'utf8');
  ok(/ops\/backup\.js/.test(svc) && /QM_BACKUP_KEEP=24/.test(svc), '备份 service 默认保留 24 份');
  const install = fs.readFileSync(path.join(ROOT, 'ops', 'install.sh'), 'utf8');
  ok(/logrotate/.test(install) && /systemctl enable --now/.test(install), '安装脚本安装 timer 与 logrotate');
  ok(fs.existsSync(path.join(ROOT, 'ops', 'healthcheck.js')), '外部健康探针随仓库提供');
  ok(fs.existsSync(path.join(ROOT, 'ops', 'cron', 'qiminggame-ops')), '无 systemd 时可用 cron 兜底');

  console.log('p92-ops.test PASS · assertions=' + n);
}

main().catch(function (e) {
  console.error(e);
  process.exit(1);
});
