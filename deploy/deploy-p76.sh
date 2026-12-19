# p76：迷宫家园（双层瓦片编辑器 / 三套模板 / 访客迷雾与陷阱 / 终点封印 / 通关演出）
# 仅操作 /opt/qiminggame 与 qiminggame-ws / qiminggame-web，不影响服务器其它服务
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
REMOTE_HOST=114.55.154.26
REMOTE=root@${REMOTE_HOST}
SSH_OPTS=(-o "ProxyCommand=python3 ${ROOT}/deploy/proxycmd.py %h %p" -o StrictHostKeyChecking=no -o ConnectTimeout=25)
STAMP=$(date +%Y%m%d%H%M%S)
VERSION=20261219p76

echo "[1/5] 线上备份 ${STAMP}"
ssh "${SSH_OPTS[@]}" "$REMOTE" "set -e
  tar czf /opt/qiminggame/server_backup_${STAMP}.tar.gz -C /opt/qiminggame server
  tar czf /opt/qiminggame/frontend_backup_${STAMP}.tar.gz -C /opt/qiminggame frontend
  cp /opt/qiminggame/data/profiles.json /tmp/profiles_backup_${STAMP}.json
  cp /opt/qiminggame/data/homes.json /tmp/homes_backup_${STAMP}.json 2>/dev/null || true
  echo 备份完成"

echo "[2/5] 本地打包"
rm -f /tmp/p76srv.tar.gz /tmp/p76web.tar.gz
tar czf /tmp/p76srv.tar.gz -C "$ROOT/mp" .
tar czf /tmp/p76web.tar.gz -C "$ROOT/game" .
ls -lh /tmp/p76srv.tar.gz /tmp/p76web.tar.gz

echo "[3/5] 上传"
scp "${SSH_OPTS[@]}" /tmp/p76srv.tar.gz "$REMOTE:/tmp/p76srv.tar.gz"
scp "${SSH_OPTS[@]}" /tmp/p76web.tar.gz "$REMOTE:/tmp/p76web.tar.gz"

echo "[4/5] 切换并重启"
ssh "${SSH_OPTS[@]}" "$REMOTE" "set -e
  rm -rf /opt/qiminggame/server.new /opt/qiminggame/frontend.new
  mkdir -p /opt/qiminggame/server.new /opt/qiminggame/frontend.new
  tar xzf /tmp/p76srv.tar.gz -C /opt/qiminggame/server.new
  tar xzf /tmp/p76web.tar.gz -C /opt/qiminggame/frontend.new
  chown -R root:root /opt/qiminggame/server.new /opt/qiminggame/frontend.new
  systemctl stop qiminggame-ws
  rm -rf /opt/qiminggame/server.old.${STAMP} /opt/qiminggame/frontend.old.${STAMP}
  mv /opt/qiminggame/server /opt/qiminggame/server.old.${STAMP}
  mv /opt/qiminggame/frontend /opt/qiminggame/frontend.old.${STAMP}
  mv /opt/qiminggame/server.new /opt/qiminggame/server
  mv /opt/qiminggame/frontend.new /opt/qiminggame/frontend
  echo ${VERSION} > /opt/qiminggame/VERSION
  echo ${STAMP} > /opt/qiminggame/DEPLOY_STAMP
  systemctl start qiminggame-ws
  systemctl reload qiminggame-web || systemctl restart qiminggame-web
  sleep 2
  systemctl is-active qiminggame-ws qiminggame-web
  curl -s http://127.0.0.1:18082/health | head -c 500"

echo
echo "[5/5] 公网校验"
curl -s "http://${REMOTE_HOST}:18081/?v=${STAMP}" | grep -o "20261219p76" | head -2
echo "DONE ${VERSION} ${STAMP}"
