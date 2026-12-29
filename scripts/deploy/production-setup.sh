#!/usr/bin/env bash
# Run as root in the project directory. --check makes no changes to the installation.
set +x
set -euo pipefail
umask 077
ulimit -c 0
cd "$(dirname "$0")/../.."
source scripts/deploy/setup-lib.sh
source scripts/deploy/production-check.sh

check_only=no
if [ "$#" = 1 ] && [ "$1" = --check ]; then
  check_only=yes
elif [ "$#" != 0 ]; then
  fail 'usage: production-setup.sh [--check]'
fi
[ "$(uname -s)" = Linux ] && [ "$(id -u)" = 0 ] || fail 'run as root on the Linux server'
check_tools
command -v jq >/dev/null || fail 'install jq first (on Debian or Ubuntu: apt-get install jq)'
for tool in flock timeout getent realpath; do command -v "$tool" >/dev/null || fail "$tool is not installed"; done
if [ "$check_only" = no ]; then
  command -v systemctl >/dev/null || fail "install systemd first"
  [ -d /run/systemd/system ] || fail 'start systemd first'
fi
safe_directory "$PWD" 'project directory'
ENV_FILE=$(realpath -ms "${ENV_FILE:-$PWD/.env.production}")
export ENV_FILE
folder=$(dirname "$ENV_FILE")
safe_directory "$folder" ENV_FILE
[[ $ENV_FILE =~ ^/[a-zA-Z0-9._/-]+$ ]] || invalid ENV_FILE
exec 8<"$folder"
flock -n 8 || fail 'another setup is running'
if [ -e "$ENV_FILE" ] || [ -L "$ENV_FILE" ] || [ "$check_only" = yes ]; then
  read_settings "$ENV_FILE"
fi

# Only values in the file count, even if the caller exported stand settings.
env_value() { printf '%s' "${settings[$1]:-}"; }
project=wedding-prod
if [ "$check_only" = no ]; then
  if [ -z "${settings[POSTGRES_PASSWORD]:-}" ]; then
    volumes=$(docker volume ls --format '{{.Name}}') || fail 'cannot check Docker volumes'
    if grep -Fxq "${project}_postgres-data" <<<"$volumes"; then
      fail 'production database already exists. Restore the saved settings before continuing.'
    fi
  fi
  check_ports_format
  check_ports "$project" production
  # A killed allocation may have used the last free space on the server.
  swap_stage=/swapfile.wedding-prod.tmp
  rm -f "$swap_stage"
  [ "$(df -Pk "$folder" | awk 'END {print $4}')" -gt 1024 ] || fail 'free space for the settings file'
fi

# A broken link still means a release happened, as lib.sh reads it.
released() {
  local current=${settings[RELEASE_DIR]:-$PWD/var/releases}/current
  [ -e "$current" ] || [ -L "$current" ]
}

pending=()
supply() {
  [ -z "${settings[$1]:-}" ] || return 0
  [ -n "$2" ] || invalid "$1"
  check_value "$1" "$2"
  settings[$1]=$2
  pending+=("$1")
}

ask() {
  local answer
  [ -z "${settings[$1]:-}" ] || return 0
  if [ "${3:-}" = private ]; then
    IFS= read -rs -p "$2: " answer </dev/tty || fail "could not read $1 from the terminal"
    echo >&2
  else
    IFS= read -r -p "$2: " answer </dev/tty || fail "could not read $1 from the terminal"
  fi
  supply "$1" "${answer:-${4:-}}"
}

ask_bucket() {
  ask "${1}ENDPOINT" "$2 S3 endpoint (https://...)"
  ask "${1}REGION" "$2 region"
  ask "${1}BUCKET" "$2 private bucket name"
  ask "${1}ACCESS_KEY_ID" "$2 access key ID" private
  ask "${1}SECRET_ACCESS_KEY" "$2 secret access key" private
}

collect_settings() {
  local name value
  supply COMPOSE_PROJECT_NAME wedding-prod
  supply IMAGE_PREFIX "$IMAGE_PREFIX"
  ask SITE_ADDRESS 'Site domain without https://'
  supply WEB_ORIGIN "https://${settings[SITE_ADDRESS]}"
  supply BRAND_DOMAIN "${settings[SITE_ADDRESS]}"
  supply PAYMENTS_DRIVER off
  supply FEATURE_AI_ASSISTANT off
  supply FEATURE_ANNUAL_BILLING off
  supply MAIL_DRIVER resend
  if [ -z "${settings[MAIL_FROM]:-}" ]; then
    ask MAIL_FROM 'Sender address on a verified Resend domain'
    email "${settings[MAIL_FROM]}" || invalid MAIL_FROM
    settings[MAIL_FROM]="\"Wedding Planner <${settings[MAIL_FROM]}>\""
  fi
  ask SUPPORT_EMAIL 'Support email shown to customers'
  ask RESEND_API_KEY 'Resend API key for sending mail' private
  ask STORAGE_DRIVER 'File storage (Enter for s3, type fs for local files)' '' s3
  case ${settings[STORAGE_DRIVER]} in
    s3) ask_bucket S3_ Files ;;
    fs)
      echo 'Warning: local files need a separate backup. The database backup does not include them.' >&2
      ask ALLOW_LOCAL_STORAGE 'Type true to allow local storage' ;;
    *) invalid STORAGE_DRIVER ;;
  esac
  ask_bucket BACKUP_S3_ Backup
  ask BACKUP_PING_URL 'HTTPS monitoring URL for the nightly backup' private
  supply BACKUP_KEY_FILE "$PWD/var/secrets/backup.key"
  for name in POSTGRES_PASSWORD APP_SECRET INVITE_TOKEN_SECRET INTERNAL_API_SECRET; do
    [ -z "${settings[$name]:-}" ] || continue
    ! released || fail "restore the missing $name from your saved settings"
    value=$(secret)
    supply "$name" "$value"
  done
}

write_candidate() {
  local line name
  if [ -f "$ENV_FILE" ]; then
    while IFS= read -r line || [ -n "$line" ]; do
      if [[ $line =~ ^([A-Z][A-Z0-9_]*)=$ ]]; then
        name=${BASH_REMATCH[1]}
        [ -z "${settings[$name]}" ] || continue
      fi
      printf '%s\n' "$line"
    done <"$ENV_FILE"
  fi
  for name in "${pending[@]}"; do printf '%s=%s\n' "$name" "${settings[$name]}"; done
}

check_resend() {
  local reply status body
  reply=$(printf 'Authorization: Bearer %s\n' "${settings[RESEND_API_KEY]}" |
    curl -q --silent --max-time 20 --header @- --write-out '\n%{http_code}' \
      'https://api.resend.com/domains?limit=1' 2>/dev/null) ||
    fail 'Resend did not answer. Check the network and retry.'
  status=${reply##*$'\n'}
  body=${reply%$'\n'*}
  # Resend uses the same error name for send-only (401) and inactive (403).
  case "$status" in
    200) jq -e '.data | type == "array"' <<<"$body" >/dev/null 2>&1 ||
      fail 'Unexpected Resend response. Check the connection and retry.' ;;
    401|403)
      if jq -e '.name == "restricted_api_key"' <<<"$body" >/dev/null 2>&1; then
        [ "$status" = 401 ] || fail 'RESEND_API_KEY is inactive. Activate or replace it in Resend.'
        echo 'Resend accepted a send-only key.'
      else
        fail 'Resend refused RESEND_API_KEY. Check or replace it.'
      fi ;;
    400) fail 'Resend refused RESEND_API_KEY. Check or replace it.' ;;
    429) fail 'Resend rate limit reached. Wait and retry.' ;;
    *) fail 'Resend is unavailable. Check its status and retry.' ;;
  esac
}

# A fixed name shaped like a backup: reruns add versions of one object, which the lifecycle rule removes.
probe=db-00000000T000000Z.setup-check
# A copy must outlast the nightly ones that replace it; backup.sh warns below the same number.
lock_days=27

check_storage() (
  local prefix=$1 bucket sample errors
  bucket=${settings[${prefix}BUCKET]}
  errors=$(mktemp)
  trap 'rm -f "$errors"' EXIT
  aws() {
    AWS_ACCESS_KEY_ID=${settings[${prefix}ACCESS_KEY_ID]} \
    AWS_SECRET_ACCESS_KEY=${settings[${prefix}SECRET_ACCESS_KEY]} \
    AWS_DEFAULT_REGION=${settings[${prefix}REGION]} \
      timeout -k 5 60 docker run -i --rm -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY \
      -e AWS_DEFAULT_REGION amazon/aws-cli:2.31.11 --endpoint-url "${settings[${prefix}ENDPOINT]}" "$@" 2>"$errors"
  }
  # Only the error code of the client is read: its message can name the bucket.
  code() {
    sed -n 's/.*An error occurred (\([A-Za-z0-9.]\{1,64\}\)).*/\1/p' "$errors" | head -n 1
  }
  problem() { fail "${prefix}BUCKET: $1 failed or timed out. Check network, endpoint, keys and permissions, then retry."; }

  write_probe() {
    printf '%s' "$sample" | aws s3 cp --only-show-errors - "$1" >/dev/null || problem write
    aws s3 cp --only-show-errors "$1" - </dev/null | cmp -s - <(printf '%s' "$sample") || problem 'read or comparison'
  }

  # No key on this server may destroy a stored copy, and none may outlive the promise of 30 days.
  check_retention() {
    local answer lock total
    answer=$(aws s3api get-bucket-versioning --bucket "$bucket" --output json </dev/null) || problem 'versioning check'
    # A bucket never versioned answers with nothing at all.
    [ "$(jq -r '.Status' <<<"$answer" 2>/dev/null)" = Enabled ] ||
      fail "${prefix}BUCKET: turn on versioning (see README, Hetzner)"
    if ! answer=$(aws s3api get-object-lock-configuration --bucket "$bucket" --output json </dev/null); then
      [ "$(code)" = ObjectLockConfigurationNotFoundError ] || problem 'lock check'
      answer={}
    fi
    lock=$(jq -er '.ObjectLockConfiguration | select(.ObjectLockEnabled == "Enabled")
      | .Rule.DefaultRetention | select(.Mode == "COMPLIANCE") | .Days | numbers | select(. >= 1 and . == floor)' \
      <<<"$answer" 2>/dev/null) ||
      fail "${prefix}BUCKET: needs Object Lock in compliance mode with a default retention in days. It is chosen when the bucket is created (see README, Hetzner)"
    [ "$lock" -ge "$lock_days" ] ||
      fail "${prefix}BUCKET: the default retention of its compliance lock is shorter than $lock_days days. Set at least $lock_days days (see README, Hetzner)"
    if ! answer=$(aws s3api get-bucket-lifecycle-configuration --bucket "$bucket" --output json </dev/null); then
      [ "$(code)" = NoSuchLifecycleConfiguration ] || problem 'lifecycle check'
      answer={}
    fi
    # Rules for the whole bucket only: one limited by a prefix or tag may miss the backups.
    # NewerNoncurrentVersions keeps the last old versions forever, so such a rule does not count.
    total=$(jq -er --argjson lock "$lock" '[.Rules[]? | select(.Status == "Enabled"
        and ((.Filter // {}) | . == {} or . == {Prefix: ""}) and (.Prefix // "") == "")] as $rules
      | ([$rules[].Expiration.Days | numbers | select(. >= 1)] | min) as $current
      | ([$rules[].NoncurrentVersionExpiration | objects | select(has("NewerNoncurrentVersions") | not)
          | .NoncurrentDays | numbers | select(. >= 1)] | min) as $old
      | select($current != null and $old != null) | [$current + $old, $lock] | max' <<<"$answer" 2>/dev/null) &&
      [ "$total" -le 29 ] ||
      fail "${prefix}BUCKET: needs a lifecycle rule that removes copies and their old versions within 29 days (see README, Hetzner)"
  }

  # Tried as an attacker would, with and without the governance bypass. Only a refusal passes.
  check_locked() {
    local version bypass
    version=$(aws s3api head-object --bucket "$bucket" --key "$probe" --query VersionId --output text </dev/null) &&
      [[ $version =~ ^[A-Za-z0-9._~+=-]{1,1024}$ && $version != None && $version != null ]] || problem 'version check'
    for bypass in '' --bypass-governance-retention; do
      if aws s3api delete-object --bucket "$bucket" --key "$probe" --version-id "$version" $bypass \
        </dev/null >/dev/null; then
        fail "${prefix}BUCKET: a key on this server can destroy a stored copy. Use a bucket with a compliance lock (see README, Hetzner)"
      fi
      [ "$(code)" = AccessDenied ] ||
        fail "${prefix}BUCKET: could not check that stored copies are protected. Check network, endpoint and keys, then retry."
    done
  }

  if [ "$prefix" = BACKUP_S3_ ] && [ ! -e "$key" ]; then
    old=$(aws s3api list-objects-v2 --bucket "$bucket" --output text \
      --query "Contents[?ends_with(Key, '.enc')].Key" </dev/null) || problem list
    [[ -z $old || $old = None ]] || fail 'Encrypted backups found. Restore BACKUP_KEY_FILE before continuing.'
  else
    aws s3api list-objects-v2 --bucket "$bucket" --max-keys 1 --no-paginate </dev/null >/dev/null || problem list
  fi
  sample=$(openssl rand -hex 16)
  if [ "$prefix" = BACKUP_S3_ ]; then
    check_retention
    write_probe "s3://$bucket/$probe"
    check_locked
    return
  fi
  object=s3://$bucket/setup-check-$sample
  remove_probe() { aws s3 rm --only-show-errors "$object" </dev/null >/dev/null || problem delete; }
  # In a subshell of its own, so that a failed removal still lets the error file go.
  trap '(remove_probe); rm -f "$errors"' EXIT
  write_probe "$object"
  trap 'rm -f "$errors"' EXIT
  remove_probe
)

candidate=
key_temp=
cleanup() {
  [ -z "$candidate" ] || rm -f "$candidate"
  [ -z "$key_temp" ] || rm -f "$key_temp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

if [ "$check_only" = no ]; then collect_settings; fi
check_settings
key=${settings[BACKUP_KEY_FILE]}
backups=${settings[BACKUP_DIR]:-$PWD/var/backups}
releases=${settings[RELEASE_DIR]:-$PWD/var/releases}
if [ -e "$key" ] || [ -L "$key" ] || [ "$check_only" = yes ]; then
  check_key
elif released || compgen -G "$backups/*.enc" >/dev/null; then
  fail 'Restore BACKUP_KEY_FILE before continuing. A new key cannot read existing backups.'
fi
if [ "${#pending[@]}" -gt 0 ]; then
  candidate=$(mktemp "$folder/.env.production.setup.XXXXXXXX")
  write_candidate >"$candidate"
fi
file=${candidate:-$ENV_FILE}
env -i PATH="$PATH" HOME=/root ENV_FILE="$file" docker compose --env-file "$file" \
  -f docker-compose.prod.yml config --quiet >/dev/null 2>&1 || fail 'check ENV_FILE and the production Compose file'
timeout 10 getent hosts "${settings[SITE_ADDRESS]}" >/dev/null 2>&1 ||
  echo 'warning: SITE_ADDRESS did not resolve. Check DNS before deploying.' >&2
check_resend
if [ "${settings[STORAGE_DRIVER]}" = s3 ]; then check_storage S3_; fi
check_storage BACKUP_S3_
echo 'Production settings and provider checks passed.'
[ "$check_only" = no ] || exit 0

mkdir -p "$releases" "$backups" "$(dirname "$key")"
if [ ! -e "$key" ]; then
  key_temp=$(mktemp "$(dirname "$key")/.backup.XXXXXXXX")
  secret >"$key_temp"
  mv -T "$key_temp" "$key"
  key_temp=
  check_key
fi
if [ -n "$candidate" ]; then
  mv -T "$candidate" "$ENV_FILE"
  candidate=
fi
setup_swap "$swap_stage"
schedule_backup "$project" "$releases"
echo 'Save a private copy of the settings and BACKUP_KEY_FILE off this server.'
echo 'Setup complete. Start the first release from GitHub.'
