# p72：UI 修复包（390 窄屏字号/大厅/竞技场 HUD/主页信息条/战斗弹窗/商店排行锻造/标题与黑边），保留 p70 家园（9×9 布置 / 奖励托管 / 访客回合制挑战 / 每日上限 / 落盘重连），保留 p69 全部内容
# 仅操作 /opt/qiminggame 与 qiminggame-ws / qiminggame-web，不影响服务器其它服务
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
REMOTE_HOST=114.55.154.26
REMOTE=root@${REMOTE_HOST}
SSH_OPTS=(-o "ProxyCommand=python3 ${ROOT}/deploy/proxycmd.py %h %p" -o StrictHostKeyChecking=no -o ConnectTimeout=25)
STAMP=$(date +%Y%m%d%H%M%S)
VERSION=20261219p72

echo "[1/5] 线上备份 ${STAMP}"
ssh "${SSH_OPTS[@]}" "$REMOTE" "set -e
  tar czf /opt/qiminggame/server_backup_${STAMP}.tar.gz -C /opt/qiminggame server
  tar czf /opt/qiminggame/frontend_backup_${STAMP}.tar.gz -C /opt/qiminggame frontend
  cp /opt/qiminggame/data/profiles.json /tmp/profiles_backup_${STAMP}.json
  echo 备份完成"

echo "[2/5] 本地打包"
rm -f /tmp/p72srv.tar.gz /tmp/p72web.tar.gz
tar czf /tmp/p72srv.tar.gz -C "$ROOT/mp" .
tar czf /tmp/p72web.tar.gz -C "$ROOT/game" .
ls -lh /tmp/p72srv.tar.gz /tmp/p72web.tar.gz

echo "[3/5] 上传"
scp "${SSH_OPTS[@]}" /tmp/p72srv.tar.gz "$REMOTE:/tmp/p72srv.tar.gz"
scp "${SSH_OPTS[@]}" /tmp/p72web.tar.gz "$REMOTE:/tmp/p72web.tar.gz"

echo "[4/5] 切换并重启"
ssh "${SSH_OPTS[@]}" "$REMOTE" "set -e
  rm -rf /opt/qiminggame/server.new /opt/qiminggame/frontend.new
  mkdir -p /opt/qiminggame/server.new /opt/qiminggame/frontend.new
  tar xzf /tmp/p72srv.tar.gz -C /opt/qiminggame/server.new
  tar xzf /tmp/p72web.tar.gz -C /opt/qiminggame/frontend.new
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
curl -s "http://${REMOTE_HOST}:18081/?v=${STAMP}" | grep -o "20261219p72" | head -2
echo "DONE ${VERSION} ${STAMP}"
