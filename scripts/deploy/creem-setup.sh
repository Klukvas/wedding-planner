#!/usr/bin/env bash
# Connects Creem payments to this server: asks for the API key, the webhook secret and the product
# ids, checks every product against our prices, then switches the settings and recreates api and
# worker. The test stand takes only test keys and production only live keys, so test cards can
# never buy real plans. Run it as the owner of the settings file (root on production).
# usage: scripts/deploy/creem-setup.sh [--check]   (--check only checks the products, changes nothing)
set +x
set -euo pipefail
umask 077
ulimit -c 0
cd "$(dirname "$0")/../.."

check_only=no
if [ "$#" = 1 ] && [ "$1" = --check ]; then
  check_only=yes
elif [ "$#" != 0 ]; then
  echo 'error: usage: creem-setup.sh [--check]' >&2
  exit 1
fi

source scripts/deploy/setup-lib.sh
[ "$(uname -s)" = Linux ] || fail 'run on the Linux server'
check_tools
command -v flock >/dev/null || fail 'flock is not installed'
source scripts/deploy/lib.sh

if [ "$stack_target" = production ]; then
  [ "$(id -u)" = 0 ] || fail 'run as root on the production server'
  mode=live
  base=https://api.creem.io/v1
else
  mode='test'
  base=https://test-api.creem.io/v1
fi
folder=$(dirname "$ENV_FILE")
[ ! -L "$ENV_FILE" ] && [ -f "$ENV_FILE" ] && [ "$(stat -c %u:%a:%h "$ENV_FILE")" = "$EUID:600:1" ] ||
  fail "$ENV_FILE must be a private file of this user: mode 600, one link"

# The CLI lives in the api image. Its source is apps/api/src/modules/billing/creem-check.cli.ts.
check_cli=apps/api/dist/modules/billing/creem-check.cli.js
candidate=
backup=
restore_log=
swapped=no

recreate() {
  compose up -d --wait --no-build --pull never --no-deps --force-recreate api worker
}

# A dropped SSH session takes the terminal with it: its messages would be lost and a failed write
# could end Compose half way. Everything from here on goes to a private log next to the settings;
# fd 3 keeps the terminal for short lines, and a failed write there is ignored. Names and paths
# only reach the log: Compose and smoke print no setting values. Without a log, /dev/null.
open_restore_log() {
  exec 3>&2 || exec 3>/dev/null
  if restore_log=$(mktemp "$ENV_FILE.creem-restore-$(date -u +%Y%m%dT%H%M%SZ).XXXXXXXX") &&
    exec </dev/null >"$restore_log" 2>&1; then
    echo "Restore log: $restore_log" >&3
  else
    exec </dev/null >/dev/null 2>&1
    echo 'Could not create the restore log.' >&3
  fi
}

# Both the log and the terminal, which may be gone.
tell() {
  echo "$1"
  echo "$1" >&3
}

# Called once, from the exit trap, when anything failed after the swap.
restore() {
  local copy
  tell "Restoring the previous settings from $backup"
  if copy=$(mktemp "$folder/.env.restore.XXXXXXXX") && cat "$backup" >"$copy" &&
    chmod 600 "$copy" && mv -T "$copy" "$ENV_FILE" && recreate && scripts/smoke/smoke.sh; then
    tell 'The previous settings are back and api and worker were recreated. Nothing else changed.'
  else
    [ -z "$copy" ] || rm -f "$copy"
    tell 'ERROR: restoring the previous settings failed. Check the server immediately.'
  fi
  exit 1
}

finish() {
  local status=$?
  # A second signal, or errexit on a write to a terminal that is gone (remove_runs warns), would
  # end the script before the backup is back. The signal traps ignore further signals before they
  # exit; a failure without a signal gets here with them still set, so they go first of all.
  # Then the log opens before any cleanup.
  trap '' HUP INT TERM PIPE
  if [ "$swapped" = yes ] && [ "$status" != 0 ]; then
    set +e
    open_restore_log
  fi
  [ -z "$candidate" ] || rm -f "$candidate"
  remove_runs
  if [ "$swapped" = yes ] && [ "$status" != 0 ]; then
    # Its warning went to the log only: the terminal gets a pointer.
    if [ -n "$restore_log" ] && grep -qF 'a container of this run is left' "$restore_log"; then
      echo "warning: a container of this run is left, see $restore_log" >&3
    fi
    restore
  fi
}

lock_settings
trap finish EXIT
# A hang-up may come twice: a signal inside the exit trap would end it before the restore.
trap 'trap "" HUP INT TERM PIPE; exit 130' INT
trap 'trap "" HUP INT TERM PIPE; exit 143' TERM
trap 'trap "" HUP INT TERM PIPE; exit 129' HUP
use_release api worker

# Prints what the CLI prints: only "ok NAME", "skip NAME" or "FAIL NAME: field". Secrets reach the
# container through the settings file named by ENV_FILE, never through the command line.
check_products() {
  (
    ENV_FILE=$1
    run_once api node "$check_cli" </dev/null
  )
}

if [ "$check_only" = yes ]; then
  check_products "$ENV_FILE" || fail 'the product check failed'
  echo 'Creem products match the prices on sale.'
  exit 0
fi

# Reads the settings file itself: values exported by the caller must not count here.
file_value() {
  local line value=
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ $line == "$1="* ]]; then value=${line#*=}; fi
  done <"$ENV_FILE"
  value=${value%\"}
  printf '%s' "${value#\"}"
}

# The settings stay locked while the script waits, which holds up deploys and the nightly backup:
# an answer that does not come within 10 minutes ends it before anything is changed.
ask() {
  local answer status=0 flags=(-r -t 600)
  if [ "${3:-}" = private ]; then flags+=(-s); fi
  IFS= read "${flags[@]}" -p "$2: " answer </dev/tty || status=$?
  if [ "${3:-}" = private ]; then echo >&2; fi
  if [ "$status" -gt 128 ]; then fail "no answer for $1 within 10 minutes. Nothing was changed."; fi
  [ "$status" = 0 ] || fail "could not read $1 from the terminal. Nothing was changed."
  printf -v "$1" '%s' "$answer"
}

valid() { [[ $1 =~ ^[a-zA-Z0-9._:/@+=,?%\&~-]+$ ]]; }
key_fits() {
  valid "$1" || return 1
  case $mode:$1 in
    test:creem_test_?*) ;;
    live:creem_test_*) return 1 ;;
    live:creem_?*) ;;
    *) return 1 ;;
  esac
}

# Old values are offered only when they were set up for the same mode.
old_base=$(file_value CREEM_API_BASE)
old_key=
old_secret=
if [ "${old_base%/}" = "$base" ]; then
  old_key=$(file_value CREEM_API_KEY)
  old_secret=$(file_value CREEM_WEBHOOK_SECRET)
  key_fits "$old_key" || old_key=
  valid "$old_secret" || old_secret=
fi

if [ "$mode" = live ]; then
  echo 'Production takes the LIVE Creem key (creem_..., not creem_test_).'
else
  echo 'The test stand takes only a TEST Creem key (creem_test_...).'
fi
ask key "Creem API key${old_key:+ (Enter keeps the current one)}" private
key=${key:-$old_key}
[ -n "$key" ] || fail 'CREEM_API_KEY is required'
if ! key_fits "$key"; then
  if [ "$mode" = live ]; then
    fail 'CREEM_API_KEY: production takes only a live key, not a creem_test_ one'
  fi
  fail 'CREEM_API_KEY: the test stand takes only a creem_test_ key'
fi
ask secret "Creem webhook secret${old_secret:+ (Enter keeps the current one)}" private
secret=${secret:-$old_secret}
[ -n "$secret" ] || fail 'CREEM_WEBHOOK_SECRET is required'
valid "$secret" || fail 'CREEM_WEBHOOK_SECRET: unexpected characters'

names=$(run_once api node "$check_cli" --names </dev/null) || fail 'could not list the prices on sale'
products=()
while IFS= read -r name; do
  [ -n "$name" ] || continue
  [[ $name =~ ^CREEM_PRODUCT_[A-Z0-9_]+$ ]] || fail 'unexpected product setting name'
  ask id "$name (prod_..., Enter if it is not sold)"
  [[ -z $id || $id =~ ^prod_[A-Za-z0-9]+$ ]] || fail "$name: expected prod_ and letters or digits"
  products+=("$name=$id")
done <<<"$names"
[ "${#products[@]}" -gt 0 ] || fail 'no prices on sale'

# Every other line stays as it is. Old product settings, the UAH and PLN ones too, go away.
write_candidate() {
  local line product
  while IFS= read -r line || [ -n "$line" ]; do
    case $line in
      PAYMENTS_DRIVER=*|CREEM_API_KEY=*|CREEM_WEBHOOK_SECRET=*|CREEM_API_BASE=*|CREEM_PRODUCT_*) ;;
      *) printf '%s\n' "$line" ;;
    esac
  done <"$ENV_FILE"
  printf 'PAYMENTS_DRIVER=creem\nCREEM_API_BASE=%s\n' "$base"
  printf 'CREEM_API_KEY=%s\nCREEM_WEBHOOK_SECRET=%s\n' "$key" "$secret"
  for product in "${products[@]}"; do printf '%s\n' "$product"; done
}

candidate=$(mktemp "$folder/.env.creem.XXXXXXXX")
write_candidate >"$candidate"
if [ "$stack_target" = production ]; then
  ENV_FILE=$candidate scripts/deploy/production-check.sh || fail 'the new settings did not pass the check'
fi
(
  ENV_FILE=$candidate
  compose config --quiet >/dev/null 2>&1
) || fail 'check the new settings and the Compose file'
check_products "$candidate" || fail 'the product check failed. Nothing was changed.'

backup=$ENV_FILE.before-creem-$(date -u +%Y%m%dT%H%M%SZ)
[ ! -e "$backup" ] && [ ! -L "$backup" ] || fail "$backup already exists: retry in a second"
cp "$ENV_FILE" "$backup"
chmod 600 "$backup"
chmod 600 "$candidate"
# From here on any failure or signal puts the backup back.
swapped=yes
mv -T "$candidate" "$ENV_FILE"
candidate=
# Containers read the settings only when they are created: a restart keeps the old ones.
recreate
scripts/smoke/smoke.sh
swapped=no

origin=$(env_value WEB_ORIGIN)
cat <<DONE

Creem is connected in $mode mode.
Next steps:
  1. In Creem, Developers, create a webhook to $origin/api/v1/billing/webhooks/creem
     for checkout.completed, subscription.*, refund.created and dispute.created.
     If its secret differs from the one entered here, run this script again.
  2. Press "Send test event" there, then check that it arrived:
     docker compose --env-file $ENV_FILE ${compose_files[*]} exec postgres \\
       psql -U wedding -d wedding -c "select count(*) from \"WebhookEvent\" where provider = 'creem'"
  3. The previous settings are in $backup (they hold the old secrets).
     To go back: cp $backup $ENV_FILE, then
     IMAGE_TAG=$IMAGE_TAG docker compose --env-file $ENV_FILE ${compose_files[*]} \\
       up -d --wait --no-build --pull never --no-deps --force-recreate api worker
     Once the switch is confirmed, delete the copy: rm $backup
DONE
if [ "$stack_target" = test ]; then
  echo '  4. ALLOW_FAKE_PROVIDERS is no longer needed on this stand; it may stay.'
fi
