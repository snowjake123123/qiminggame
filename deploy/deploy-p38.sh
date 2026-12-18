#!/usr/bin/env bash
# p38 部署：服务端 + 前端整包替换，保留 /opt/qiminggame/data 与 ark.env
set -euo pipefail
ROOT=/workspace
REMOTE_HOST=114.55.154.26
REMOTE=root@${REMOTE_HOST}
SSH_OPTS=(-o "ProxyCommand=python3 ${ROOT}/deploy/proxycmd.py %h %p" -o StrictHostKeyChecking=no -o ConnectTimeout=25)
STAMP=$(date +%Y%m%d%H%M%S)
VERSION=20261218p38

echo "[1/5] 线上备份 ${STAMP}"
ssh "${SSH_OPTS[@]}" "$REMOTE" "set -e
  tar czf /opt/qiminggame/server_backup_${STAMP}.tar.gz -C /opt/qiminggame server
  tar czf /opt/qiminggame/frontend_backup_${STAMP}.tar.gz -C /opt/qiminggame frontend
  echo 备份完成"

echo "[2/5] 本地打包"
rm -f /tmp/p38srv.tar.gz /tmp/p38web.tar.gz
tar czf /tmp/p38srv.tar.gz -C "$ROOT/mp" .
tar czf /tmp/p38web.tar.gz -C "$ROOT/game" .
ls -lh /tmp/p38srv.tar.gz /tmp/p38web.tar.gz

echo "[3/5] 上传"
scp "${SSH_OPTS[@]}" /tmp/p38srv.tar.gz "$REMOTE:/tmp/p38srv.tar.gz"
scp "${SSH_OPTS[@]}" /tmp/p38web.tar.gz "$REMOTE:/tmp/p38web.tar.gz"

echo "[4/5] 切换并重启"
ssh "${SSH_OPTS[@]}" "$REMOTE" "set -e
  rm -rf /opt/qiminggame/server.new /opt/qiminggame/frontend.new
  mkdir -p /opt/qiminggame/server.new /opt/qiminggame/frontend.new
  tar xzf /tmp/p38srv.tar.gz -C /opt/qiminggame/server.new
  tar xzf /tmp/p38web.tar.gz -C /opt/qiminggame/frontend.new
  chown -R root:root /opt/qiminggame/server.new /opt/qiminggame/frontend.new
  systemctl stop qiminggame-ws
  rm -rf /opt/qiminggame/server.old.${STAMP} /opt/qiminggame/frontend.old.${STAMP}
  mv /opt/qiminggame/server /opt/qiminggame/server.old.${STAMP}
  mv /opt/qiminggame/frontend /opt/qiminggame/frontend.old.${STAMP}
  mv /opt/qiminggame/server.new /opt/qiminggame/server
  mv /opt/qiminggame/frontend.new /opt/qiminggame/frontend
  echo ${VERSION} > /opt/qiminggame/VERSION
  systemctl start qiminggame-ws
  systemctl reload qiminggame-web || systemctl restart qiminggame-web
  sleep 2
  systemctl is-active qiminggame-ws qiminggame-web
  curl -s http://127.0.0.1:18082/health | head -c 400"

echo
echo "[5/5] 公网校验"
curl -s "http://${REMOTE_HOST}:18081/?v=${STAMP}" | grep -o "20261218p38" | head -2
curl -s "http://${REMOTE_HOST}:18081/data/floors.json?v=${STAMP}" | grep -o '"hp":3900000' | head -1
echo "DONE ${VERSION} ${STAMP}"
