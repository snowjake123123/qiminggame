#!/usr/bin/env bash
# p92：运维组件安装（备份 timer / 健康探针 timer / 日志轮转）
# 用法：sudo bash ops/install.sh
#   可选环境变量：QM_APP_DIR（默认 /opt/qiminggame）
# 只安装运维件，不重启 ws/web 服务，不覆盖线上业务数据。
set -euo pipefail

APP_DIR="${QM_APP_DIR:-/opt/qiminggame}"
SRC_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "[p92] 安装目录 ${APP_DIR}"
install -d -m 0755 "${APP_DIR}/ops" "${APP_DIR}/backups" "${APP_DIR}/logs" "${APP_DIR}/data"
install -m 0755 "${SRC_DIR}/backup.js" "${APP_DIR}/ops/backup.js"
install -m 0755 "${SRC_DIR}/healthcheck.js" "${APP_DIR}/ops/healthcheck.js"

if command -v systemctl >/dev/null 2>&1 && [ -d /etc/systemd/system ]; then
  echo "[p92] 安装 systemd timer"
  install -m 0644 "${SRC_DIR}/systemd/qiminggame-backup.service" /etc/systemd/system/qiminggame-backup.service
  install -m 0644 "${SRC_DIR}/systemd/qiminggame-backup.timer" /etc/systemd/system/qiminggame-backup.timer
  install -m 0644 "${SRC_DIR}/systemd/qiminggame-healthcheck.service" /etc/systemd/system/qiminggame-healthcheck.service
  install -m 0644 "${SRC_DIR}/systemd/qiminggame-healthcheck.timer" /etc/systemd/system/qiminggame-healthcheck.timer
  systemctl daemon-reload
  systemctl enable --now qiminggame-backup.timer qiminggame-healthcheck.timer
  systemctl list-timers --no-pager | grep -E 'qiminggame-(backup|healthcheck)' || true
else
  echo "[p92] 未检测到 systemd，跳过 timer 安装（可改用 ops/cron/qiminggame-ops）"
fi

if [ -d /etc/logrotate.d ]; then
  echo "[p92] 安装 logrotate"
  install -m 0644 "${SRC_DIR}/logrotate/qiminggame" /etc/logrotate.d/qiminggame
  logrotate -d /etc/logrotate.d/qiminggame >/dev/null 2>&1 || true
else
  echo "[p92] 未检测到 /etc/logrotate.d，跳过日志轮转安装"
fi

echo "[p92] 完成。建议先手动跑一次："
echo "  QM_DATA_DIR=${APP_DIR}/data QM_BACKUP_DIR=${APP_DIR}/backups node ${APP_DIR}/ops/backup.js"
echo "  QM_HEALTH_URL=http://127.0.0.1:18082/health node ${APP_DIR}/ops/healthcheck.js"
