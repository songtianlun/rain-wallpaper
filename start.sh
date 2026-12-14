#!/usr/bin/env sh
# 启动本地服务器（示例图片需要通过 http 访问才能读取像素）
cd "$(dirname "$0")"
echo "打开 http://localhost:8080"
python3 -m http.server 8080
