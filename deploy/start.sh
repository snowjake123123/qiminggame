#!/usr/bin/env bash
# 本地一键启动：bash start.sh [端口]
set -e
cd "$(dirname "$0")"
PORT="${1:-8080}"
echo "千层魔塔启动中： http://127.0.0.1:${PORT}/"
exec node server.js "${PORT}"
