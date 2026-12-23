#!/bin/sh
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 没有检测到 Node.js，请安装 Node.js 18 或更高版本"; exit 1
fi
echo "MediaLinker Studio 启动中，配置后台: http://localhost:8091/__admin"
exec node server.js
