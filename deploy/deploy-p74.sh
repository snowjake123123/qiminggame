# p74：合入 p72b（竞技场分段匹配 / 回春诀学习入口 / 还魂丹商店与本人使用）+ 保留 p73 修复（家园门槛、PK 角标、1080+390 大厅、KOF 比分）
# 仅操作 /opt/qiminggame 与 qiminggame-ws / qiminggame-web，不影响服务器其它服务
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
REMOTE_HOST=114.55.154.26
REMOTE=root@${REMOTE_HOST}
SSH_OPTS=(-o "ProxyCommand=python3 ${ROOT}/deploy/proxycmd.py %h %p" -o StrictHostKeyChecking=no -o ConnectTimeout=25)
STAMP=$(date +%Y%m%d%H%M%S)
VERSION=20261219p74

echo "[1/5] 线上备份 ${STAMP}"
ssh "${SSH_OPTS[@]}" "$REMOTE" "set -e
  tar czf /opt/qiminggame/server_backup_${STAMP}.tar.gz -C /opt/qiminggame server
  tar czf /opt/qiminggame/frontend_backup_${STAMP}.tar.gz -C /opt/qiminggame frontend
  cp /opt/qiminggame/data/profiles.json /tmp/profiles_backup_${STAMP}.json
  echo 备份完成"

echo "[2/5] 本地打包"
rm -f /tmp/p74srv.tar.gz /tmp/p74web.tar.gz
tar czf /tmp/p74srv.tar.gz -C "$ROOT/mp" .
tar czf /tmp/p74web.tar.gz -C "$ROOT/game" .
ls -lh /tmp/p74srv.tar.gz /tmp/p74web.tar.gz

echo "[3/5] 上传"
scp "${SSH_OPTS[@]}" /tmp/p74srv.tar.gz "$REMOTE:/tmp/p74srv.tar.gz"
scp "${SSH_OPTS[@]}" /tmp/p74web.tar.gz "$REMOTE:/tmp/p74web.tar.gz"

echo "[4/5] 切换并重启"
ssh "${SSH_OPTS[@]}" "$REMOTE" "set -e
  rm -rf /opt/qiminggame/server.new /opt/qiminggame/frontend.new
  mkdir -p /opt/qiminggame/server.new /opt/qiminggame/frontend.new
  tar xzf /tmp/p74srv.tar.gz -C /opt/qiminggame/server.new
  tar xzf /tmp/p74web.tar.gz -C /opt/qiminggame/frontend.new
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
curl -s "http://${REMOTE_HOST}:18081/?v=${STAMP}" | grep -o "20261219p74" | head -2
echo "DONE ${VERSION} ${STAMP}"
