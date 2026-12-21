#!/usr/bin/env bash
# Резервная копия базы и загруженных картинок. Хранятся последние 14 дней.
set -euo pipefail
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${BACKUP_DIR:-/var/backups/motorland-blog}"
STAMP=$(date +%F-%H%M)
mkdir -p "$DEST"
cd "$APP_DIR"
if [ -f data/blog.db ]; then
  if command -v sqlite3 >/dev/null; then sqlite3 data/blog.db ".backup '$DEST/blog-$STAMP.db'"
  else cp data/blog.db "$DEST/blog-$STAMP.db"; fi
fi
[ -d uploads ] && tar czf "$DEST/uploads-$STAMP.tgz" uploads
find "$DEST" -type f -mtime +14 -delete
echo "Резервная копия: $DEST (*-$STAMP)"
