#!/usr/bin/env bash
# Starts or stops local services: scripts/dev-services.sh up|down [--native]
# --native uses the installed PostgreSQL and Redis instead of Docker. MinIO and Mailpit are
# then unavailable; the default filesystem storage and file mail drivers do not need them.
set -euo pipefail
cd "$(dirname "$0")/.."

command=${1:-}
mode=${2:-}
pg_port=${WP_PG_PORT:-5432}
redis_port=${WP_REDIS_PORT:-6379}
state=${WP_NATIVE_DIR:-/var/tmp/wedding-planner-native}

usage() {
  echo "usage: $0 up|down [--native]" >&2
  exit 2
}
[[ $command == up || $command == down ]] || usage
[[ -z $mode || $mode == --native ]] || usage

pg_bin() {
  local found
  found=$(command -v pg_ctl || true)
  if [[ -n $found ]]; then
    dirname "$found"
    return
  fi
  found=$(ls -d /usr/lib/postgresql/16/bin 2>/dev/null || true)
  [[ -n $found ]] || { echo "PostgreSQL 16 binaries not found" >&2; exit 1; }
  echo "$found"
}

# initdb refuses to run as root, so hand the cluster to the postgres account there.
as_pg() {
  if [[ $(id -u) -eq 0 ]]; then
    runuser -u postgres -- "$@"
  else
    "$@"
  fi
}

native_up() {
  local bin
  bin=$(pg_bin)
  mkdir -p "$state/redis"
  if [[ ! -f $state/pg/PG_VERSION ]]; then
    mkdir -p "$state/pg"
    [[ $(id -u) -ne 0 ]] || chown postgres "$state/pg"
    as_pg "$bin/initdb" -D "$state/pg" -U postgres --auth=trust >/dev/null
  fi
  if ! as_pg "$bin/pg_ctl" -D "$state/pg" status >/dev/null 2>&1; then
    as_pg "$bin/pg_ctl" -D "$state/pg" -l "$state/pg/server.log" \
      -o "-p $pg_port -c listen_addresses=127.0.0.1 -k /tmp" -w start >/dev/null
  fi
  "$bin/psql" -h 127.0.0.1 -p "$pg_port" -U postgres -tAc \
    "select 1 from pg_roles where rolname='wedding'" | grep -q 1 ||
    "$bin/psql" -h 127.0.0.1 -p "$pg_port" -U postgres -qc \
      "create role wedding login createdb password 'wedding'"
  if ! redis-cli -p "$redis_port" ping >/dev/null 2>&1; then
    redis-server --port "$redis_port" --bind 127.0.0.1 --daemonize yes --dir "$state/redis" \
      --pidfile "$state/redis/redis.pid" --appendonly yes --maxmemory-policy noeviction
  fi
  echo "PostgreSQL on :$pg_port and Redis on :$redis_port are running (native)"
}

native_down() {
  local bin
  bin=$(pg_bin)
  if [[ -f $state/pg/PG_VERSION ]]; then
    as_pg "$bin/pg_ctl" -D "$state/pg" stop >/dev/null 2>&1 || true
  fi
  if [[ -f $state/redis/redis.pid ]]; then
    kill "$(cat "$state/redis/redis.pid")" 2>/dev/null || true
  fi
  echo "Native services stopped"
}

if [[ $mode == --native ]]; then
  "native_$command"
elif [[ $command == up ]]; then
  docker compose up -d --wait postgres redis minio mailpit
else
  docker compose down
fi
