#!/usr/bin/env bash
# p92：运维组件安装（备份 timer / 健康探针 timer / 日志轮转）
# 用法：sudo bash ops/install.sh
#   可选环境变量：
#     QM_APP_DIR       安装目录（默认 /opt/qiminggame）
#     QM_NODE_BIN      node 绝对路径（默认探测 /opt/qiminggame/node/bin/node）
#     QM_SYSTEMD_DIR   systemd unit 目录（默认 /etc/systemd/system，便于离线渲染自测）
#     QM_LOGROTATE_DIR logrotate 目录（默认 /etc/logrotate.d）
# 只安装运维件，不重启 ws/web 服务，不覆盖线上业务数据。
set -euo pipefail

APP_DIR="${QM_APP_DIR:-/opt/qiminggame}"
SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
SYSTEMD_DIR="${QM_SYSTEMD_DIR:-/etc/systemd/system}"
LOGROTATE_DIR="${QM_LOGROTATE_DIR:-/etc/logrotate.d}"

# 源与目标同一个文件时 install 会报错；从安装目录内直接执行脚本时必须跳过自拷贝
install_file() {
  local src="$1" dst="$2" mode="$3"
  if [ -e "$dst" ] && [ "$src" -ef "$dst" ]; then
    echo "[p100] 源与目标相同，跳过：${dst}"
    return 0
  fi
  install -m "${mode}" "${src}" "${dst}"
}

# p100：node 使用绝对路径，默认探测服务器自带运行时；可由 QM_NODE_BIN 覆盖
NODE_BIN="${QM_NODE_BIN:-}"
if [ -z "${NODE_BIN}" ]; then
  for cand in /opt/qiminggame/node/bin/node "${APP_DIR}/node/bin/node"; do
    if [ -x "${cand}" ]; then NODE_BIN="${cand}"; break; fi
  done
fi
if [ -z "${NODE_BIN}" ] && command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
fi
if [ -z "${NODE_BIN}" ]; then
  NODE_BIN="/opt/qiminggame/node/bin/node"
fi

echo "[p92] 安装目录 ${APP_DIR}"
echo "[p100] node 路径 ${NODE_BIN}"
install -d -m 0755 "${APP_DIR}/ops" "${APP_DIR}/backups" "${APP_DIR}/logs" "${APP_DIR}/data"
install_file "${SRC_DIR}/backup.js" "${APP_DIR}/ops/backup.js" 0755
install_file "${SRC_DIR}/healthcheck.js" "${APP_DIR}/ops/healthcheck.js" 0755

# systemd unit 模板里的 @NODE_BIN@ / @APP_DIR@ 在安装时替换为实际绝对路径
render_unit() {
  local src="$1" dst="$2" tmp
  tmp="$(mktemp)"
  sed -e "s|@NODE_BIN@|${NODE_BIN}|g" -e "s|@APP_DIR@|${APP_DIR}|g" "${src}" > "${tmp}"
  install -m 0644 "${tmp}" "${dst}"
  rm -f "${tmp}"
}

if command -v systemctl >/dev/null 2>&1 && [ -d "${SYSTEMD_DIR}" ]; then
  echo "[p92] 安装 systemd timer"
  render_unit "${SRC_DIR}/systemd/qiminggame-backup.service" "${SYSTEMD_DIR}/qiminggame-backup.service"
  render_unit "${SRC_DIR}/systemd/qiminggame-backup.timer" "${SYSTEMD_DIR}/qiminggame-backup.timer"
  render_unit "${SRC_DIR}/systemd/qiminggame-healthcheck.service" "${SYSTEMD_DIR}/qiminggame-healthcheck.service"
  render_unit "${SRC_DIR}/systemd/qiminggame-healthcheck.timer" "${SYSTEMD_DIR}/qiminggame-healthcheck.timer"
  if [ "${SYSTEMD_DIR}" = "/etc/systemd/system" ]; then
    systemctl daemon-reload
    systemctl enable --now qiminggame-backup.timer qiminggame-healthcheck.timer
    systemctl list-timers --no-pager | grep -E 'qiminggame-(backup|healthcheck)' || true
  else
    echo "[p100] 自定义 systemd 目录，跳过 systemctl 启用：${SYSTEMD_DIR}"
  fi
else
  echo "[p92] 未检测到 systemd，跳过 timer 安装（可改用 ops/cron/qiminggame-ops）"
fi

if [ -d "${LOGROTATE_DIR}" ]; then
  echo "[p92] 安装 logrotate"
  install_file "${SRC_DIR}/logrotate/qiminggame" "${LOGROTATE_DIR}/qiminggame" 0644
  logrotate -d "${LOGROTATE_DIR}/qiminggame" >/dev/null 2>&1 || true
else
  echo "[p92] 未检测到 ${LOGROTATE_DIR}，跳过日志轮转安装"
fi

echo "[p92] 完成。建议先手动跑一次："
echo "  QM_DATA_DIR=${APP_DIR}/data QM_BACKUP_DIR=${APP_DIR}/backups ${NODE_BIN} ${APP_DIR}/ops/backup.js"
echo "  QM_HEALTH_URL=http://127.0.0.1:18082/health ${NODE_BIN} ${APP_DIR}/ops/healthcheck.js"
