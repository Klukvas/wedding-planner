#!/usr/bin/env bash
# Exercise the shipped filters on a private network. Keep raw logs out of CI output.
set -euo pipefail
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
name=wp-logs-${work##*.}
stage=setup
cleanup() {
  local id result=$?
  for id in "$work"/*.cid; do
    [ -s "$id" ] || continue
    docker rm -fv "$(cat "$id")" >/dev/null 2>&1 || true
  done
  if [ -s "$work/network" ]; then
    docker network rm "$(cat "$work/network")" >/dev/null 2>&1 || true
  fi
  rm -rf "$work"
  if [ "$result" -ne 0 ]; then echo "FAIL Caddy logs ($stage)" >&2; fi
}
trap cleanup EXIT
trap 'exit 1' INT TERM

# Copy files into the containers so the test also works with a Docker VM.
create() {
  local role=$1 file=$2
  shift 2
  docker create --cidfile "$work/$role.cid" --name "$name-$role" --network "$name" \
    "$@" "$image" sh -ec 'caddy validate --config /etc/caddy/Caddyfile &&
      exec caddy run --config /etc/caddy/Caddyfile' >/dev/null
  docker cp "$file" "$name-$role:/etc/caddy/Caddyfile"
}

check_proxy() {
  local role=$1 file=$2 port
  stage="$role startup"
  docker start "$name-upstream" >/dev/null
  docker exec "$name-upstream" sh -ec '
    for i in $(seq 1 50); do
      wget -qO /dev/null http://127.0.0.1:3000/ && exit 0
      sleep 0.1
    done
    exit 1'
  create "$role" "$file" -p 127.0.0.1::443 -e SITE_ADDRESS=logs.test \
    -e OLD_SITE=old.logs.test -e 'OLD_SITE_TLS=tls internal' \
    -e 'CADDY_TLS=tls internal' -e CADDY_ISSUER=internal -e GATE_BASIC=dGVzdDp0ZXN0 \
    -e "INTERNAL_API_SECRET=$marker"
  docker start "$name-$role" >/dev/null
  port=$(docker port "$name-$role" 443/tcp)
  stage="$role requests and logs"
  node scripts/smoke/caddy-log-fixture.mjs "$name" "$role" "${port##*:}" "$marker"
}

run() {
  image=$(awk '$1 == "image:" && $2 ~ /^caddy:/ {print $2}' docker-compose.prod.yml)
  marker=$(openssl rand -hex 12)
  docker network create "$name" >"$work/network"
  cat >"$work/upstream" <<CONFIG
:4000, :8025, :3000 {
  header Set-Cookie "session=${marker}cookie"
  header /redirect Location "/join/${marker}location"
  respond /redirect 303
  respond /denied 401
  respond /failure 500
  respond 200
}
CONFIG
  create upstream "$work/upstream" --network-alias api --network-alias web --network-alias mailpit
  # The stand normally emits only errors. Exercise both loggers with the same filter, www and the
  # old name included.
  awk '{print} /^(\(stand\)|https:\/\/www\.\{\$SITE_ADDRESS\}|\{\$OLD_SITE\}) \{/ {print "\tlog"}' \
    deploy/Caddyfile.test >"$work/stand"
  awk '/^\tlog default \{/{skip=1} !skip {print} /^\t\}/{skip=0}' deploy/Caddyfile >"$work/control"
  check_proxy production deploy/Caddyfile
  check_proxy stand "$work/stand"
  check_proxy control "$work/control"
}

run 2>/dev/null
echo 'ok   Caddy production and stand access/error logs, negative control detected'
stage=routes
scripts/smoke/caddy-routes.sh
