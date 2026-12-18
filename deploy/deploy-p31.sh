#!/bin/bash
# 部署 p31：前端全量 + 服务端核心文件，备份后重启 qiminggame-ws
set -euo pipefail
HOST=114.55.154.26
SSH_OPTS=(-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=15 -o "ProxyCommand=python3 /workspace/deploy/proxycmd.py %h %p")
STAMP=$(date +%Y%m%d%H%M%S)
FRONT=/workspace/game
SRV=/workspace/deploy/server-src

echo "[1/5] 打包前端 $FRONT"
tar -czf /tmp/p31_frontend.tar.gz -C "$FRONT" .
echo "[2/5] 打包服务端"
rm -rf /tmp/p31_srv && mkdir -p /tmp/p31_srv
cp "$SRV"/{server.js,hall.js,room.js,social.js,store.js,ws.js,heroes.js,gamedata.js,teambattle.js,buff.js,rng.js} /tmp/p31_srv/
cp "$SRV"/buffs.json /tmp/p31_srv/buffs.json
echo "[3/5] 上传"
ssh "${SSH_OPTS[@]}" root@$HOST "mkdir -p /tmp/p31_srv && rm -f /tmp/p31_srv/*"
scp -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o "ProxyCommand=python3 /workspace/deploy/proxycmd.py %h %p" /tmp/p31_frontend.tar.gz root@$HOST:/tmp/p31_frontend.tar.gz
scp -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o "ProxyCommand=python3 /workspace/deploy/proxycmd.py %h %p" /tmp/p31_srv/* root@$HOST:/tmp/p31_srv/
echo "[4/5] 备份并替换"
ssh "${SSH_OPTS[@]}" root@$HOST "set -e
cd /opt/qiminggame
tar czf frontend_backup_${STAMP}.tar.gz -C frontend .
rm -rf frontend/*
tar xzf /tmp/p31_frontend.tar.gz -C frontend
tar czf server_backup_${STAMP}.tar.gz -C server .
cp /tmp/p31_srv/*.js server/
cp /tmp/p31_srv/buffs.json server/buffs.json
chown -R root:root frontend server
"
echo "[5/5] 重启服务并检查"
ssh "${SSH_OPTS[@]}" root@$HOST "systemctl restart qiminggame-ws; sleep 1; systemctl is-active qiminggame-ws; grep -c '20261218p31' /opt/qiminggame/frontend/index.html; tail -5 /opt/qiminggame/logs/ws.log"
echo "备份戳：$STAMP"
