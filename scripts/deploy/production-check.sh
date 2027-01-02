#!/usr/bin/env bash
# Static checks only. Usage: ENV_FILE=... scripts/deploy/production-check.sh
set +x
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/production-env.sh"
production_environment
export LC_ALL=C

invalid() { echo "error: check $1" >&2; exit 1; }

safe_directory() {
  local dir=$1 mode owner
  [[ $dir =~ ^/[a-zA-Z0-9._/-]+$ && /$dir/ != */../* ]] || invalid "$2"
  while [ "$dir" != / ]; do
    [ ! -L "$dir" ] || invalid "$2 (unexpected link)"
    if [ -e "$dir" ]; then
      owner=$(stat -c %u "$dir")
      [[ -d $dir && ( $owner = 0 || $owner = "$EUID" ) ]] || invalid "$2 (directory owner)"
      mode=$(stat -c %a "$dir")
      if (( (8#$mode & 0022) != 0 )); then
        [[ $dir != "$1" && $owner = 0 && $mode == 1??? ]] || invalid "$2 (directory permissions)"
      fi
    fi
    dir=${dir%/*}
    dir=${dir:-/}
  done
}

private_file() {
  [ ! -L "$1" ] && [ -f "$1" ] && [ -s "$1" ] &&
    [ "$(stat -c %u:%a:%h "$1")" = "$EUID:600:1" ] ||
    invalid "$2 (expected a private file, mode 0600)"
}

check_value() {
  if [[ $1 = BACKUP_PING_URL && $2 = *[?#]* ]]; then
    invalid 'BACKUP_PING_URL (remove the query or fragment so /fail is part of the path)'
  fi
  [[ $2 =~ ^[a-zA-Z0-9._:/@+=,?%\&~-]*$ ]] || invalid "$1"
}

# Names are checked before using them as subscripts. Never interpret shell or dotenv syntax.
declare -A settings=()
read_settings() {
  local file=$1 line name value
  private_file "$file" ENV_FILE
  if uses_test_stack "$file"; then invalid 'COMPOSE_EXTRA_FILE (stand settings are not allowed)'; fi
  if IFS= read -r -d '' line <"$file"; then invalid ENV_FILE; fi
  while IFS= read -r line || [ -n "$line" ]; do
    [[ -z $line || $line == '#'* ]] && continue
    [[ $line =~ ^([A-Z][A-Z0-9_]*)=(.*)$ ]] || invalid ENV_FILE
    name=${BASH_REMATCH[1]}
    value=${BASH_REMATCH[2]}
    case "$name" in
      GATE_*|ALLOW_FAKE_PROVIDERS|FAKE_PAYMENTS_SECRET|SMTP_URL|UI_GALLERY)
        invalid "$name (stand settings are not allowed)" ;;
      COMPOSE_PROJECT_NAME|DEPLOY_TARGET|SITE_ADDRESS|WEB_ORIGIN|BRAND_NAME|BRAND_DOMAIN|MAIL_FROM|SUPPORT_EMAIL|\
      POSTGRES_PASSWORD|APP_SECRET|INTERNAL_API_SECRET|INVITE_TOKEN_SECRET|COOKIE_SECURE|\
      MAIL_DRIVER|BREVO_API_KEY|RESEND_API_KEY|STORAGE_DRIVER|ALLOW_LOCAL_STORAGE|S3_*|BACKUP_*|\
      PAYMENTS_DRIVER|CREEM_*|FEATURE_*|LLM_*|IMAGE_DRIVER|FAL_*|SENTRY_DSN|METRILARK_PROJECT_KEY|\
      HTTP_PORT|HTTPS_PORT|IMAGE_PREFIX|RELEASE_DIR|RESTORE_DB|LOG_LEVEL|MAIL_RATE_PER_SECOND|SLOW_QUERY_MS) ;;
      *) invalid 'ENV_FILE (unknown setting)' ;;
    esac
    [ -z "${settings[$name]+set}" ] || invalid "$name (duplicate)"
    if [ "$name" = MAIL_FROM ] && [ -n "$value" ]; then
      sender "$value" || invalid "$name"
    elif [ "$name" = BRAND_NAME ]; then
      brand_name "$value" || invalid "$name"
    else
      check_value "$name" "$value"
    fi
    settings[$name]=$value
  done <"$file"
  [ "${#settings[@]}" -gt 0 ] || invalid ENV_FILE
}

required() {
  local name
  for name in "$@"; do [ -n "${settings[$name]:-}" ] || invalid "$name"; done
}

domain() {
  local label='[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?'
  [[ ${#1} -le 253 && $1 =~ ^($label\.)+[a-z]{2,63}$ ]]
}

email() {
  [[ $1 =~ ^[a-zA-Z0-9_+-]+(\.[a-zA-Z0-9_+-]+)*@ ]] && domain "${1#*@}"
}

# The letters a sender's display name may have; the API puts BRAND_NAME in front of a bare address.
display_name='[a-zA-Z0-9]+([ -][a-zA-Z0-9]+)*'

sender() {
  local branded="^\"($display_name) <([^<>]+)>\"\$"
  if [[ $1 =~ $branded ]]; then
    (( ${#BASH_REMATCH[1]} <= 70 )) && email "${BASH_REMATCH[3]}"
  else
    email "$1"
  fi
}

# Empty or left out means the default name. A name with a space is quoted, as in MAIL_FROM.
brand_name() {
  [[ -z $1 || $1 =~ ^[a-zA-Z0-9]+(-[a-zA-Z0-9]+)*$ || $1 =~ ^\"$display_name\"$ ]]
}

check_bucket() {
  local prefix=$1 name
  required "${prefix}ENDPOINT" "${prefix}REGION" "${prefix}BUCKET" "${prefix}ACCESS_KEY_ID" "${prefix}SECRET_ACCESS_KEY"
  name=${prefix}ENDPOINT
  [[ ${settings[$name]} =~ ^https://[a-zA-Z0-9.-]+(:[0-9]{1,5})?/?$ ]] || invalid "$name"
  name=${prefix}REGION
  [[ ${settings[$name]} =~ ^[a-z0-9][a-z0-9-]*$ ]] || invalid "$name"
  name=${prefix}BUCKET
  [[ ${settings[$name]} =~ ^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$ && ${settings[$name]} != *..* ]] || invalid "$name"
}

check_ports_format() {
  local name
  for name in HTTP_PORT HTTPS_PORT; do
    [ -n "${settings[$name]+set}" ] || continue
    [[ ${settings[$name]} =~ ^[1-9][0-9]{0,4}$ ]] || invalid "$name"
    (( settings[$name] <= 65535 )) || invalid "$name"
  done
}

check_settings() {
  local name other
  required COMPOSE_PROJECT_NAME SITE_ADDRESS WEB_ORIGIN BRAND_DOMAIN SUPPORT_EMAIL MAIL_FROM \
    BREVO_API_KEY BACKUP_KEY_FILE BACKUP_PING_URL FEATURE_AI_ASSISTANT
  [ "${settings[COMPOSE_PROJECT_NAME]}" = wedding-prod ] || invalid COMPOSE_PROJECT_NAME
  case ${settings[IMAGE_PREFIX]:-} in
    ''|wedding-planner|"$IMAGE_PREFIX") ;;
    *) invalid IMAGE_PREFIX ;;
  esac
  [ "${settings[DEPLOY_TARGET]-production}" = production ] || invalid DEPLOY_TARGET
  domain "${settings[SITE_ADDRESS]}" || invalid SITE_ADDRESS
  [ "${settings[WEB_ORIGIN]}" = "https://${settings[SITE_ADDRESS]}" ] || invalid WEB_ORIGIN
  [ "${settings[BRAND_DOMAIN]}" = "${settings[SITE_ADDRESS]}" ] || invalid BRAND_DOMAIN
  email "${settings[SUPPORT_EMAIL]}" || invalid SUPPORT_EMAIL
  sender "${settings[MAIL_FROM]}" || invalid MAIL_FROM
  if [[ ${settings[MAIL_FROM]} != *'<'* ]]; then
    local brand=${settings[BRAND_NAME]:-}
    brand=${brand//\"/}
    (( ${#brand} <= 70 )) || invalid BRAND_NAME
  fi
  [ "${settings[MAIL_DRIVER]:-}" = brevo ] || invalid MAIL_DRIVER
  [[ ${settings[COOKIE_SECURE]-true} =~ ^(true|1)$ ]] || invalid COOKIE_SECURE
  [[ ${settings[BACKUP_PING_URL]} =~ ^https://[a-zA-Z0-9.-]+(:[0-9]+)?/.+ ]] || invalid BACKUP_PING_URL
  if [ -n "${settings[SENTRY_DSN]:-}" ]; then
    # The Node SDK splits on the last slash, even inside a query.
    [[ ${settings[SENTRY_DSN]} =~ ^[^?]+/[0-9]+(\?[^/]*)?$ ]] ||
      invalid 'SENTRY_DSN (end the path with the numeric project ID and avoid slashes in the query)'
  fi
  if [ -n "${settings[METRILARK_PROJECT_KEY]:-}" ]; then
    [[ ${settings[METRILARK_PROJECT_KEY]} =~ ^mlk_prod_pk_[0-9a-hjkmnp-tv-z]{33}$ ]] ||
      invalid 'METRILARK_PROJECT_KEY (use the production key mlk_prod_pk_..., or leave it empty)'
  fi
  check_ports_format
  if [ -n "${settings[SLOW_QUERY_MS]:-}" ]; then
    if ! [[ ${settings[SLOW_QUERY_MS]} =~ ^(0|[1-9][0-9]{0,5})$ ]] || (( settings[SLOW_QUERY_MS] > 600000 )); then
      invalid 'SLOW_QUERY_MS (whole milliseconds up to 600000, 0 turns the log off)'
    fi
  fi
  local secrets=(POSTGRES_PASSWORD APP_SECRET INTERNAL_API_SECRET INVITE_TOKEN_SECRET)
  for name in "${secrets[@]}"; do
    case $name in
      POSTGRES_PASSWORD) [[ ${settings[$name]:-} =~ ^[a-zA-Z0-9]{32,}$ ]] || invalid "$name" ;;
      INVITE_TOKEN_SECRET)
        [[ ${settings[$name]:-} =~ ^([^,:]{32,}|[0-9]+:[^,:]{32,}(,[0-9]+:[^,:]{32,})*)$ ]] || invalid "$name" ;;
      *) [[ ${settings[$name]:-} =~ ^[a-zA-Z0-9_+/=-]{32,}$ ]] || invalid "$name" ;;
    esac
    for other in "${secrets[@]}"; do
      [[ $name == "$other" || ${settings[$name]} != "${settings[$other]:-}" ]] || invalid "$name and $other (must differ)"
    done
  done
  case ${settings[PAYMENTS_DRIVER]:-} in
    off) ;;
    creem) required CREEM_API_KEY CREEM_WEBHOOK_SECRET CREEM_API_BASE ;;
    *) invalid PAYMENTS_DRIVER ;;
  esac
  case ${settings[FEATURE_AI_ASSISTANT]} in
    off|false|0) ;;
    on|true|1)
      [ "${settings[LLM_DRIVER]:-}" = http ] || invalid LLM_DRIVER
      [ "${settings[IMAGE_DRIVER]:-}" = fal ] || invalid IMAGE_DRIVER
      required LLM_BASE_URL LLM_API_KEY LLM_MODEL FAL_KEY ;;
    *) invalid FEATURE_AI_ASSISTANT ;;
  esac
  check_bucket BACKUP_S3_
  case ${settings[STORAGE_DRIVER]:-} in
    fs) [ "${settings[ALLOW_LOCAL_STORAGE]:-}" = true ] || invalid ALLOW_LOCAL_STORAGE ;;
    s3)
      check_bucket S3_
      for name in BUCKET ACCESS_KEY_ID SECRET_ACCESS_KEY; do
        [ "${settings[S3_$name]}" != "${settings[BACKUP_S3_$name]}" ] ||
          invalid "S3_$name and BACKUP_S3_$name (must differ)"
      done ;;
    *) invalid STORAGE_DRIVER ;;
  esac
  safe_directory "${settings[RELEASE_DIR]:-$PWD/var/releases}" RELEASE_DIR
  safe_directory "${settings[BACKUP_DIR]:-$PWD/var/backups}" BACKUP_DIR
  [[ ${settings[BACKUP_KEY_FILE]} =~ ^/[a-zA-Z0-9._/-]+$ ]] || invalid BACKUP_KEY_FILE
  safe_directory "$(dirname "${settings[BACKUP_KEY_FILE]}")" BACKUP_KEY_FILE
}

check_key() {
  local key=${settings[BACKUP_KEY_FILE]}
  private_file "$key" BACKUP_KEY_FILE
  [ "$(wc -c <"$key")" -eq 65 ] || invalid BACKUP_KEY_FILE
  grep -qxE '[a-f0-9]{64}' "$key" || invalid BACKUP_KEY_FILE
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  cd "$(dirname "$0")/../.."
  [ "$#" -le 1 ] || invalid 'usage: production-check.sh [settings-file]'
  file=${1:-${ENV_FILE:-$PWD/.env.production}}
  safe_directory "$(dirname "$(realpath -ms "$file")")" ENV_FILE
  read_settings "$file"
  check_settings
  check_key
fi
