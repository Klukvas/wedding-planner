#!/usr/bin/env bash
# Sets up or updates a test stand on this server: payments are simulated and mail stays on the
# server, in a mailbox with a password. The site itself is open to everyone.
# usage: scripts/deploy/test-stand.sh <address> [tag]  (203-0-113-7.sslip.io or test.example.com)
# With IMAGE_PREFIX=ghcr.io/account/name the images are downloaded, not built: then pass their tag.
# The settings are written once, to ENV_FILE (.env.production); later runs keep them.
set -euo pipefail
cd "$(dirname "$0")/../.."
export ENV_FILE=${ENV_FILE:-$PWD/.env.production}

fail() {
  echo "error: $*" >&2
  exit 1
}
secret() { openssl rand -hex 32; }

for tool in docker openssl curl; do
  command -v "$tool" >/dev/null || fail "$tool is not installed"
done
docker compose version >/dev/null 2>&1 || fail 'the Docker Compose plugin is not installed'

if [ ! -f "$ENV_FILE" ]; then
  address=${1:-}
  [[ $address =~ ^[a-z0-9.-]+\.[a-z0-9-]+$ ]] || fail 'pass the address of the stand, without https://'
  password=$(openssl rand -hex 6)
  umask 077
  cat >"$ENV_FILE.new" <<SETTINGS
COMPOSE_EXTRA_FILE=docker-compose.test.yml
COMPOSE_PROJECT_NAME=wedding-test
SITE_ADDRESS=$address
WEB_ORIGIN=https://$address
BRAND_DOMAIN=$address
POSTGRES_PASSWORD=$(secret)
APP_SECRET=$(secret)
INVITE_TOKEN_SECRET=$(secret)
INTERNAL_API_SECRET=$(secret)
ALLOW_FAKE_PROVIDERS=true
FAKE_PAYMENTS_SECRET=$(secret)
MAIL_DRIVER=smtp
SMTP_URL=smtp://mailpit:1025
MAIL_FROM="Wedding Planner <no-reply@$address>"
SUPPORT_EMAIL=support@$address
GATE_USER=test
GATE_PASSWORD=$password
GATE_BASIC=$(printf 'test:%s' "$password" | base64)
SETTINGS
  mv "$ENV_FILE.new" "$ENV_FILE"
fi
if [ -n "${IMAGE_PREFIX:-}" ] && ! grep -qx "IMAGE_PREFIX=$IMAGE_PREFIX" "$ENV_FILE"; then
  # Rollback and backup need it too.
  sed -i '/^IMAGE_PREFIX=/d' "$ENV_FILE"
  echo "IMAGE_PREFIX=$IMAGE_PREFIX" >>"$ENV_FILE"
fi
source scripts/deploy/lib.sh
[ "$(env_value COMPOSE_EXTRA_FILE)" = docker-compose.test.yml ] ||
  fail "$ENV_FILE is not the settings file of a test stand"

project=$(env_value COMPOSE_PROJECT_NAME)
for port in "$(env_value HTTP_PORT)" "$(env_value HTTPS_PORT)"; do
  [ -n "$port" ] || continue
  ports="${ports:-} $port"
done
for port in ${ports:-80 443}; do
  other=$(docker ps --filter "publish=$port" --format '{{.Names}}' | grep -v "^$project-" || true)
  [ -z "$other" ] || fail "port $port is taken by $other: stop it first"
done

# Building the site, or several PDFs and photos at once, needs more than a small server has.
memory=$(awk '/^(MemTotal|SwapTotal):/ { sum += $2 } END { print int(sum / 1024) }' /proc/meminfo)
if [ "$memory" -lt 6000 ] && [ ! -e /swapfile ]; then
  [ "$(id -u)" = 0 ] || fail 'not enough memory: run as root once, to add a swap file'
  echo 'Adding 4 GB of swap in /swapfile'
  fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
fi

scripts/deploy/deploy.sh ${2:+"$2"}

# A backup every night; a run missed while the server was off happens when it is on again.
schedule_backup() {
  local unit=$project-backup units=/etc/systemd/system new
  new=$(mktemp -d)
  cat >"$new/$unit.service" <<UNIT
[Unit]
Description=Backup of $project
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
WorkingDirectory=$PWD
Environment=HOME=/root ENV_FILE=$ENV_FILE
ExecStart=$PWD/scripts/backup/backup.sh
UNIT
  cat >"$new/$unit.timer" <<UNIT
[Unit]
Description=Nightly backup of $project

[Timer]
OnCalendar=*-*-* 02:17:00 UTC
Persistent=true

[Install]
WantedBy=timers.target
UNIT
  if ! cmp -s "$new/$unit.service" "$units/$unit.service" ||
    ! cmp -s "$new/$unit.timer" "$units/$unit.timer"; then
    install -m 644 "$new/$unit.service" "$new/$unit.timer" "$units/"
    systemctl daemon-reload
    # Once right away: a schedule that cannot work must not wait for the night to show it.
    systemctl start "$unit.service" ||
      fail "the site runs, but its backup does not: journalctl -u $unit.service"
  fi
  rm -rf "$new"
  systemctl enable --quiet --now "$unit.timer"
  echo "Backups run every night: $(systemctl show -p NextElapseUSecRealtime --value "$unit.timer")"
}
if [ -d /run/systemd/system ] && [ "$(id -u)" = 0 ]; then
  schedule_backup
else
  echo 'warning: no systemd or not root: schedule scripts/backup/backup.sh yourself' >&2
fi

origin=$(env_value WEB_ORIGIN)
if [ -n "${CI:-}" ]; then
  # The log of a CI run may be public.
  echo "The test stand is ready: $origin (the mailbox password is in $ENV_FILE)"
  exit 0
fi
cat <<DONE

The test stand is ready.
  Site:     $origin
  Mailbox:  $origin/mail/
  Mailbox login:    $(env_value GATE_USER)
  Mailbox password: $(env_value GATE_PASSWORD)
DONE
