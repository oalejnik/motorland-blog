#!/usr/bin/env bash
# Установка блога Моторлэнд на чистый сервер Ubuntu 22.04/24.04.
# Запуск из папки проекта:  sudo bash deploy/install.sh
# Повторный запуск безопасен: уже сделанные шаги пропускаются, .env и база не перезаписываются.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"
green() { printf '\033[1;32m%s\033[0m\n' "$*"; }
step()  { printf '\n\033[1;34m▶ %s\033[0m\n' "$*"; }
die()   { printf '\033[1;31mОшибка: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "запустите скрипт от root: sudo bash deploy/install.sh"
[ -f server.js ] && [ -f package.json ] || die "скрипт должен лежать в папке deploy внутри проекта"
command -v apt-get >/dev/null || die "скрипт рассчитан на Ubuntu/Debian"

# ---------- Вопросы ----------
ask() { local var="$1" prompt="$2" def="${3:-}" val; read -r -p "$prompt${def:+ [$def]}: " val </dev/tty; printf -v "$var" '%s' "${val:-$def}"; }
DOMAIN="${DOMAIN:-}"; EMAIL="${EMAIL:-}"; PORT="${PORT:-3000}"
[ -n "$DOMAIN" ] || ask DOMAIN "Домен блога" "blog.motorland.by"
[ -n "$EMAIL" ]  || ask EMAIL "E-mail для уведомлений о SSL-сертификате" "admin@motorland.by"
if [ ! -f .env ]; then
  ADMIN_PASSWORD="${ADMIN_PASSWORD:-}"
  while [ ${#ADMIN_PASSWORD} -lt 8 ]; do
    read -r -s -p "Пароль администратора блога (от 8 символов): " ADMIN_PASSWORD </dev/tty; echo
  done
fi

step "1/7 Системные пакеты"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg build-essential python3 nginx unzip sqlite3 ufw >/dev/null

step "2/7 Node.js 22"
NODE_MAJOR=$(node -v 2>/dev/null | sed 's/v\([0-9]*\).*/\1/' || echo 0)
if [ "${NODE_MAJOR:-0}" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
green "Node.js $(node -v)"
command -v pm2 >/dev/null || npm install -g pm2 --silent

step "3/7 Настройки (.env) и зависимости"
if [ ! -f .env ]; then
  cat > .env <<ENV
PORT=$PORT
SITE_URL=https://$DOMAIN
BASE_PATH=blog
ADMIN_USER=admin
ADMIN_PASSWORD=$ADMIN_PASSWORD
SECURE_COOKIES=1
NODE_ENV=production
TZ=Europe/Minsk
ENV
  chmod 600 .env
  green "Создан .env"
else
  green ".env уже есть — оставляю без изменений"
fi
mkdir -p data uploads logs
npm ci --omit=dev --no-audit --no-fund
if ! node -e "require('better-sqlite3')(':memory:')" 2>/dev/null; then
  echo "better-sqlite3 не собрался — блог будет использовать встроенный SQLite из Node.js (это нормально)"
fi

step "4/7 Запуск через pm2"
pm2 startOrReload ecosystem.config.js --update-env
pm2 save
pm2 startup systemd -u root --hp /root >/dev/null
sleep 2
curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null && green "Блог отвечает на порту $PORT" || die "блог не запустился — смотрите: pm2 logs motorland-blog"

step "5/7 nginx"
sed -e "s#__DOMAIN__#$DOMAIN#g" -e "s#__PORT__#$PORT#g" -e "s#__APP_DIR__#$APP_DIR#g" deploy/nginx.conf.template > /etc/nginx/sites-available/motorland-blog
# Если nginx (пользователь www-data) не может читать папку проекта — картинки отдаёт само приложение
if ! runuser -u www-data -- test -r "$APP_DIR/uploads" 2>/dev/null; then
  sed -i '/location \/uploads\//,/^    }/d' /etc/nginx/sites-available/motorland-blog
  echo "Папка проекта недоступна nginx — картинки будет отдавать приложение (лучше держать проект в /var/www)"
fi
ln -sf /etc/nginx/sites-available/motorland-blog /etc/nginx/sites-enabled/motorland-blog
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx

step "6/7 Файрвол и SSL-сертификат"
ufw allow OpenSSH >/dev/null; ufw allow 'Nginx Full' >/dev/null; ufw --force enable >/dev/null
apt-get install -y -qq certbot python3-certbot-nginx >/dev/null
SERVER_IP=$(curl -fsS https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')
DNS_IP=$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}' || true)
if [ "$DNS_IP" = "$SERVER_IP" ]; then
  certbot --nginx -d "$DOMAIN" -m "$EMAIL" --agree-tos --redirect -n && green "SSL подключён"
else
  echo "⚠ $DOMAIN пока указывает на «${DNS_IP:-ничего}», а не на этот сервер ($SERVER_IP)."
  echo "  Добавьте DNS-запись A: blog → $SERVER_IP, подождите и запустите скрипт ещё раз — он подключит SSL."
fi

step "7/7 Ежедневные резервные копии"
chmod +x deploy/*.sh
CRON="30 3 * * * $APP_DIR/deploy/backup.sh >/dev/null 2>&1"
( crontab -l 2>/dev/null | grep -v 'deploy/backup.sh' ; echo "$CRON" ) | crontab -
green "Копии базы и картинок — каждую ночь в 03:30, папка /var/backups/motorland-blog"

echo
green "Готово!"
echo "  Блог:        https://$DOMAIN/blog/"
echo "  Админ-панель: https://$DOMAIN/admin/  (логин admin)"
echo "  Журнал:      pm2 logs motorland-blog"
