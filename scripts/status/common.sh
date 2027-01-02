#!/usr/bin/env bash
# Sourced by status.sh: limits, marks, time and size helpers, the Docker call and the settings.
# Its globals are read by the other parts.
# shellcheck disable=SC2034

ROOT=$(cd "$(dirname "$0")/../.." && pwd -P)
ENV_FILE=${ENV_FILE:-$ROOT/.env.production}
[[ $ENV_FILE = /* ]] || ENV_FILE=$PWD/$ENV_FILE

# Services of the stack as docker-compose.prod.yml names them; the stand adds the mailbox.
SERVICES=(postgres redis migrate api worker web caddy)
RELEASED=(api worker web)
QUEUES=(mail pdf ai cron)
QUEUE_PREFIX=wp
CRON_EVERY_MS=$((15 * 60 * 1000))
LOG_LINES=20000
OTHER_LOG_LINES=5000

CODE='^[A-Za-z][A-Za-z0-9_]{0,40}$'
UUID='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
TAG='^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$'
# Names as the slow query log writes them: Model.operation, verb:Model, a client method or raw-unsafe.
QUERY='^(\$?[A-Za-z]{1,40}([.:]\$?[A-Za-z]{1,40})?|raw-unsafe)$'
NUMBER='^(0|[1-9][0-9]{0,17})$'
TIME='^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(\.[0-9]{1,9})?Z$'
STAMP='^([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})Z([.][0-9]{1,9})?$'

# The whole run stays near a minute even when every call hangs until its own limit.
RUN_SECONDS=60
# Tests shorten the limits. It can only shorten them: a shorter limit gives more ?, never an ok.
limit_cap=
if [[ ${STATUS_LIMIT_CAP:-} =~ ^[1-9]$ ]]; then limit_cap=$STATUS_LIMIT_CAP; fi

warned=0
failed=0
unread=0
busy=()
printf -v now '%(%s)T' -1

mark() {
  case $1 in
    WARN) warned=$((warned + 1)) ;;
    FAIL) failed=$((failed + 1)) ;;
    '?') unread=$((unread + 1)) ;;
  esac
  printf '%-4s %s\n' "$1" "$2"
}
section() { printf -- '-- %s\n' "$1"; }

# Seconds since 1970 of a UTC date, in the shell itself: no date(1) flavour to depend on.
epoch_of() {
  local y=$((10#$1)) m=$((10#$2)) d=$((10#$3)) era yoe doy doe
  if [ "$m" -le 2 ]; then y=$((y - 1)); fi
  era=$((y / 400))
  yoe=$((y - era * 400))
  doy=$(((153 * ((m + 9) % 12) + 2) / 5 + d - 1))
  doe=$((yoe * 365 + yoe / 4 - yoe / 100 + doy))
  printf -v epoch '%s' $(((era * 146097 + doe - 719468) * 86400 + 10#$4 * 3600 + 10#$5 * 60 + 10#$6))
}

# Sets epoch from a time as Docker writes it, or fails.
parse_time() {
  [[ $1 =~ $TIME ]] || return 1
  epoch_of "${BASH_REMATCH[@]:1:6}"
}

# systemd_time <value>: sets epoch from a time as systemctl show writes it under TZ=UTC and
# LC_ALL=C ("Fri 2027-01-01 03:30:12 UTC"). --timestamp=unix would be simpler, but it needs
# systemd 251 and Ubuntu 22.04 has 249. 0: a time; 1: no time (empty or n/a); 2: anything else.
SYSTEMD_TIME='^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) ([0-9]{4})-([0-9]{2})-([0-9]{2}) ([0-9]{2}):([0-9]{2}):([0-9]{2}) UTC$'
systemd_time() {
  if [ -z "$1" ] || [ "$1" = n/a ]; then return 1; fi
  [[ $1 =~ $SYSTEMD_TIME ]] || return 2
  epoch_of "${BASH_REMATCH[@]:2:6}"
}

when() { printf '%(%Y-%m-%d %H:%M)T UTC' "$1"; }

# many <number> <thing> [things]: "1 error line", "2 error lines".
many() {
  if [ "$1" = 1 ]; then printf '1 %s' "$2"; else printf '%s %s' "$1" "${3:-$2s}"; fi
}

ago() {
  local seconds=$((now - $1))
  if [ "$seconds" -lt 0 ]; then printf 'in the future'
  elif [ "$seconds" -lt 5400 ]; then printf '%s ago' "$(many $((seconds / 60)) minute)"
  elif [ "$seconds" -lt 172800 ]; then printf '%s ago' "$(many $((seconds / 3600)) hour)"
  else printf '%s ago' "$(many $((seconds / 86400)) day)"; fi
}

size() {
  local kib=$1
  if [ "$kib" -ge 1048576 ]; then
    printf '%s.%s GiB' $((kib / 1048576)) $((kib * 10 / 1048576 % 10))
  else
    printf '%s MiB' $((kib / 1024))
  fi
}

# bounded <seconds> <command>...: the command under a time limit that never exceeds the run's.
# 200 means the time of the run is used up, 127 that the tool is missing.
bounded() {
  local seconds=$1 left
  shift
  command -v timeout >/dev/null && command -v "$1" >/dev/null || return 127
  left=$((RUN_SECONDS - SECONDS))
  [ "$left" -ge 1 ] || return 200
  if [ "$seconds" -gt "$left" ]; then seconds=$left; fi
  if [ -n "$limit_cap" ] && [ "$seconds" -gt "$limit_cap" ]; then seconds=$limit_cap; fi
  timeout -k 1 "$seconds" "$@"
}

reason() {
  case $1 in
    124 | 137) printf '%s did not answer in time' "$2" ;;
    127) printf '%s is not installed' "$2" ;;
    200) printf 'no time was left for it' ;;
    201) printf 'Docker did not answer before' ;;
    *) printf '%s failed or refused (run with sudo?)' "$2" ;;
  esac
}

docker_state=ok
docker_status=0
# dock <variable> <seconds> <argument>...: Docker's answer in the variable. Its stderr is dropped:
# it can quote names, labels and settings. After one hang the others do not wait again.
dock() {
  local name=$1 seconds=$2 answer status=0
  shift 2
  if [ "$docker_state" != ok ]; then
    docker_status=201
    return 201
  fi
  answer=$(bounded "$seconds" docker "$@" </dev/null 2>/dev/null) || status=$?
  case $status in 124 | 137) docker_state=hung ;; esac
  printf -v "$name" '%s' "$answer"
  docker_status=$status
  return "$status"
}

# --- settings: read by name only, from a file this user can read. Values never reach the output.

settings_state=
settings_lines=()
read_settings() {
  if [ ! -e "$ENV_FILE" ]; then
    settings_state='there is no settings file (set ENV_FILE)'
  elif [ ! -f "$ENV_FILE" ] || [ ! -r "$ENV_FILE" ]; then
    settings_state='the settings file cannot be read: run with sudo'
  elif ! mapfile -t settings_lines <"$ENV_FILE" 2>/dev/null; then
    settings_state='the settings file cannot be read: run with sudo'
  fi
}

# setting <name> <default>: the last line for the name, as env_value reads it.
setting() {
  local line found=
  for line in "${settings_lines[@]}"; do
    if [[ $line == "$1="* ]]; then found=${line#*=}; fi
  done
  found=${found%\"}
  found=${found#\"}
  printf '%s' "${found:-$2}"
}

target=
state=
backups=
project=
resolve_settings() {
  local overlays=0 line
  read_settings
  [ -z "$settings_state" ] || return 1
  # The same rule as uses_test_stack: one unambiguous line selects the stand.
  target=production
  for line in "${settings_lines[@]}"; do
    [[ $line == COMPOSE_EXTRA_FILE=* ]] || continue
    overlays=$((overlays + 1))
    if [ "$line" = COMPOSE_EXTRA_FILE=docker-compose.test.yml ]; then target='test'; fi
  done
  if [ "$overlays" != 1 ]; then target=production; fi
  # Defaults only for a readable file that does not set them: they are what the scripts use then.
  state=$(setting RELEASE_DIR "$ROOT/var/releases")
  backups=$(setting BACKUP_DIR "$ROOT/var/backups")
  project=$(setting COMPOSE_PROJECT_NAME wedding-prod)
  [[ $project =~ ^[a-z0-9][a-z0-9_-]{0,62}$ ]] || {
    project=
    settings_state='the project name in the settings file is not valid'
  }
  if [ "$target" = test ]; then SERVICES+=(mailpit); fi
}
