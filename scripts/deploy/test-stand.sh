#!/usr/bin/env bash
# Sets up or updates a test stand on this server: payments are simulated and mail stays on the
# server, in a mailbox with a password. The site itself is open to everyone.
# usage: scripts/deploy/test-stand.sh <address> [tag]  (203-0-113-7.sslip.io or test.example.com)
# With IMAGE_PREFIX=ghcr.io/account/name the images are downloaded, not built: then pass their tag.
# The settings are written once, to ENV_FILE (.env.production); later runs keep them.
set +x
set -euo pipefail
# Until deploy.sh says it started, a failure here lets the receiver put the earlier files back.
if [ -n "${RELEASE_MARKER:-}" ]; then echo ready >"$RELEASE_MARKER"; fi
cd "$(dirname "$0")/../.."
export ENV_FILE=${ENV_FILE:-$PWD/.env.production}

source scripts/deploy/setup-lib.sh
check_tools

if [ ! -f "$ENV_FILE" ]; then
  address=${1:-}
  [[ $address =~ ^[a-z0-9.-]+\.[a-z0-9-]+$ ]] || fail 'pass the address of the stand, without https://'
  source scripts/deploy/lib.sh --release-checks-only
  current=$(current_release "${RELEASE_DIR:-$PWD/var/releases}" test allow-first)
  [ -z "$current" ] || fail 'restore the missing stand settings before deploying'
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
source scripts/deploy/lib.sh
[ "$stack_target" = test ] || fail "$ENV_FILE is not the settings file of a test stand"
project=$(env_value COMPOSE_PROJECT_NAME)
current_release "$(state_dir)" "$stack_target" allow-first >/dev/null

if [ -n "${IMAGE_PREFIX:-}" ] && ! grep -qx "IMAGE_PREFIX=$IMAGE_PREFIX" "$ENV_FILE"; then
  # Rollback and backup need it too.
  sed -i '/^IMAGE_PREFIX=/d' "$ENV_FILE"
  echo "IMAGE_PREFIX=$IMAGE_PREFIX" >>"$ENV_FILE"
fi
check_ports "$project"
setup_swap

scripts/deploy/deploy.sh ${2:+"$2"}

if [ -d /run/systemd/system ] && [ "$(id -u)" = 0 ]; then
  schedule_backup "$project"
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
