#!/usr/bin/env bash
# 一键部署到 surge.sh（静态站点，无需服务器）
# 用法： bash deploy.sh [域名.surge.sh]
set -e
cd "$(dirname "$0")"
DOMAIN="${1:-qianceng-mota-fixed.surge.sh}"

# 沙箱 / 公司网络下需要让 Node 走系统代理
if [ -n "${HTTPS_PROXY:-}${https_proxy:-}${HTTP_PROXY:-}${http_proxy:-}" ]; then
  export NODE_USE_ENV_PROXY=1
fi

if command -v surge >/dev/null 2>&1; then
  SURGE_BIN=surge
elif [ -x /tmp/pw2/node_modules/.bin/surge ]; then
  SURGE_BIN=/tmp/pw2/node_modules/.bin/surge
elif [ -x /tmp/pw/node_modules/.bin/surge ]; then
  SURGE_BIN=/tmp/pw/node_modules/.bin/surge
else
  echo "安装 surge..."
  npm i -g surge
  SURGE_BIN=surge
fi

if [ -z "${SURGE_TOKEN:-}" ]; then
  echo "提示：首次部署需登录（surge login），或设置 SURGE_TOKEN。"
fi

"$SURGE_BIN" ./game "${DOMAIN}"
echo "线上地址： https://${DOMAIN}"
