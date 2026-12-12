#!/usr/bin/env bash
set -euo pipefail

KIT_ROOT="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="$KIT_ROOT/dist"
mkdir -p "$OUT_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
ARCHIVE="$OUT_DIR/flutter-review-kit-$STAMP.tar.gz"

tar -czf "$ARCHIVE" \
  -C "$KIT_ROOT" \
  --exclude='.git' \
  --exclude='dist' \
  --exclude='.DS_Store' \
  .

echo "✅ 已生成离线同步包：$ARCHIVE ($(du -h "$ARCHIVE" | awk '{print $1}'))"
echo "   在另一台电脑解压覆盖 ~/flutter-review-kit 后即可生效。"
