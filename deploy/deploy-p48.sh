# p48 部署：好友系统、洞窟地图入口、移速与 AI 跟随、PK 立绘修复
# 仅操作 /opt/qiminggame 与 qiminggame-ws / qiminggame-web，不影响服务器其它服务
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
REMOTE_HOST=114.55.154.26
REMOTE=root@${REMOTE_HOST}
SSH_OPTS=(-o "ProxyCommand=python3 ${ROOT}/deploy/proxycmd.py %h %p" -o StrictHostKeyChecking=no -o ConnectTimeout=25)
STAMP=$(date +%Y%m%d%H%M%S)
VERSION=20261218p48

echo "[1/5] 线上备份 ${STAMP}"
ssh "${SSH_OPTS[@]}" "$REMOTE" "set -e
  tar czf /opt/qiminggame/server_backup_${STAMP}.tar.gz -C /opt/qiminggame server
  tar czf /opt/qiminggame/frontend_backup_${STAMP}.tar.gz -C /opt/qiminggame frontend
  cp /opt/qiminggame/data/profiles.json /tmp/profiles_backup_${STAMP}.json
  echo 备份完成"

echo "[2/5] 本地打包"
rm -f /tmp/p48srv.tar.gz /tmp/p48web.tar.gz
tar czf /tmp/p48srv.tar.gz -C "$ROOT/mp" .
tar czf /tmp/p48web.tar.gz -C "$ROOT/game" .
ls -lh /tmp/p48srv.tar.gz /tmp/p48web.tar.gz

echo "[3/5] 上传"
scp "${SSH_OPTS[@]}" /tmp/p48srv.tar.gz "$REMOTE:/tmp/p48srv.tar.gz"
scp "${SSH_OPTS[@]}" /tmp/p48web.tar.gz "$REMOTE:/tmp/p48web.tar.gz"
scp "${SSH_OPTS[@]}" /tmp/qm-clean-solo.js "$REMOTE:/tmp/qm-clean-solo.js"

echo "[4/5] 切换并重启"
ssh "${SSH_OPTS[@]}" "$REMOTE" "set -e
  rm -rf /opt/qiminggame/server.new /opt/qiminggame/frontend.new
  mkdir -p /opt/qiminggame/server.new /opt/qiminggame/frontend.new
  tar xzf /tmp/p48srv.tar.gz -C /opt/qiminggame/server.new
  tar xzf /tmp/p48web.tar.gz -C /opt/qiminggame/frontend.new
  chown -R root:root /opt/qiminggame/server.new /opt/qiminggame/frontend.new
  systemctl stop qiminggame-ws
  rm -rf /opt/qiminggame/server.old.${STAMP} /opt/qiminggame/frontend.old.${STAMP}
  mv /opt/qiminggame/server /opt/qiminggame/server.old.${STAMP}
  mv /opt/qiminggame/frontend /opt/qiminggame/frontend.old.${STAMP}
  mv /opt/qiminggame/server.new /opt/qiminggame/server
  mv /opt/qiminggame/frontend.new /opt/qiminggame/frontend
  echo ${VERSION} > /opt/qiminggame/VERSION
  echo ${STAMP} > /opt/qiminggame/DEPLOY_STAMP
  echo '[4.1] 清理单人榜验收测试记录'
  QM_DATA_DIR=/opt/qiminggame/data /opt/qiminggame/node/bin/node /tmp/qm-clean-solo.js
  rm -f /tmp/qm-clean-solo.js
  systemctl start qiminggame-ws
  systemctl reload qiminggame-web || systemctl restart qiminggame-web
  sleep 2
  systemctl is-active qiminggame-ws qiminggame-web
  curl -s http://127.0.0.1:18082/health | head -c 500"

echo
echo "[5/5] 公网校验"
curl -s "http://${REMOTE_HOST}:18081/?v=${STAMP}" | grep -o "20261218p48" | head -2
echo "DONE ${VERSION} ${STAMP}"
