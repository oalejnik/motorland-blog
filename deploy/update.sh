#!/usr/bin/env bash
# Обновление блога до новой версии.
# 1) загрузите новый архив на сервер, например в /tmp/motorland-blog.zip
# 2) sudo bash deploy/update.sh /tmp/motorland-blog.zip
# Папки data, uploads и файл .env не затрагиваются; перед обновлением делается резервная копия.
set -euo pipefail
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ZIP="${1:-}"
[ -n "$ZIP" ] && [ -f "$ZIP" ] || { echo "Использование: sudo bash deploy/update.sh /путь/к/motorland-blog.zip"; exit 1; }

"$APP_DIR/deploy/backup.sh"
TMP=$(mktemp -d)
unzip -q "$ZIP" -d "$TMP"
SRC="$TMP"; [ -f "$SRC/server.js" ] || SRC="$TMP/motorland-blog"
[ -f "$SRC/server.js" ] || { echo "В архиве не найден проект блога"; exit 1; }
# Копируем всё, кроме данных и настроек сервера
tar -C "$SRC" --exclude=./data --exclude=./uploads --exclude=./.env --exclude=./logs --exclude=./node_modules -cf - . | tar -C "$APP_DIR" -xf -
rm -rf "$TMP"
cd "$APP_DIR"
npm ci --omit=dev --no-audit --no-fund
chmod +x deploy/*.sh
pm2 startOrReload ecosystem.config.js --update-env
pm2 save
sleep 2
PORT=$(grep -E '^PORT=' .env | cut -d= -f2); PORT=${PORT:-3000}
curl -fsS "http://127.0.0.1:$PORT/healthz" && echo && echo "Обновлено до версии $(node -p "require('./package.json').version")"
