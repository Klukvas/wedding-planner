#!/usr/bin/env bash
# Runs the shipped Caddyfiles against fake upstreams on a private network: which upstream gets a
# request, the body limits, the headers the API trusts and the error answers on /api.
# caddy-logs.sh calls it, so CI runs it with the other Caddy checks. Answers stay out of the output:
# they carry the generated secret.
set -euo pipefail
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
name=wp-routes-${work##*.}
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
  if [ "$result" -ne 0 ]; then echo "FAIL Caddy routes ($stage)" >&2; fi
}
trap cleanup EXIT
trap 'exit 1' INT TERM

host=routes.test
studio=studio.routes.test
KiB=1024
MiB=$((1024 * 1024))

# Copy files into the containers so the test also works with a Docker VM.
container() {
  local role=$1 file=$2
  shift 2
  docker create --cidfile "$work/$role.cid" --name "$name-$role" --network "$name" "$@" \
    "$image" caddy run --config /etc/caddy/Caddyfile >/dev/null
  docker cp "$file" "$name-$role:/etc/caddy/Caddyfile"
}

# Each upstream names itself and what it was sent in X-Seen, and returns the body it read.
upstreams() {
  local role
  for role in api web; do
    cat >"$work/$role.conf" <<CONFIG
{
	admin off
}
:4000, :3000, :8025 {
	header X-Seen "$role|{header.X-Wp-Internal}|{header.X-Wp-Client-Ip}|{header.X-Wp-Counter}|{header.Authorization}|{http.request.uri}"
	respond "{http.request.body}"
}
CONFIG
  done
  container api "$work/api.conf" --network-alias api
  container web "$work/web.conf" --network-alias web --network-alias mailpit
}

wait_ready() {
  local _
  for _ in $(seq 1 100); do
    hit "https://$host:$port/api/v1/ready"
    [ "$status" = 200 ] && return 0
    sleep 0.1
  done
  return 1
}

# hit <curl arguments>: sets status, seen (X-Seen), size (body bytes) and code (the JSON error code).
hit() {
  : >"$work/headers"
  : >"$work/body"
  status=$(curl --silent --insecure --max-time 30 \
    --resolve "$host:$port:127.0.0.1" --resolve "$studio:$port:127.0.0.1" \
    -D "$work/headers" -o "$work/body" -w '%{http_code}' "$@" 2>/dev/null) || true
  status=${status:-000}
  seen=$(tr -d '\r' <"$work/headers" | awk 'tolower($1) == "x-seen:" {sub(/^[^:]*: /, ""); print}')
  size=$(wc -c <"$work/body" | tr -d ' ')
  code=$(jq -r '.error.code? // empty' "$work/body" 2>/dev/null || true)
}

header_of() {
  tr -d '\r' <"$work/headers" | awk -v n="$1:" 'tolower($1) == n {sub(/^[^:]*: /, ""); print}'
}

check() {
  stage="$role $server: $1"
  shift
  "$@"
}

# reached <upstream> <raw uri>: the request got there, with the real secret and client address.
reached() {
  local up secret_seen ip counter auth uri
  IFS='|' read -r up secret_seen ip counter auth uri <<<"$seen"
  [ "$status" = 200 ] && [ "$up" = "$1" ] && [ "$uri" = "$2" ] || return 1
  [ "$up" = web ] && return 0
  [ "$secret_seen" = "$secret" ] && [ -n "$ip" ] && [ "$ip" != 203.0.113.9 ] && [ -z "$counter" ]
}

api_auth() { IFS='|' read -r _ _ _ _ auth _ <<<"$seen" && [ "$auth" = "$1" ]; }
same_ip() { IFS='|' read -r _ _ ip _ <<<"$seen" && [ "$ip" = "$1" ]; }
passed() { reached "$1" "$2" && [ "$size" = "$3" ]; }
refused() { [ "$status" = "$1" ] && [ "$code" = "$2" ] && [ -z "$seen" ]; }

forged=(-H 'X-Wp-Internal: forged' -H 'X-Wp-Client-Ip: 203.0.113.9' -H 'X-Wp-Counter: 1'
  -H 'Authorization: Bearer forged')

check_headers() {
  local base=$1 real_ip
  hit "$base/api/v1/me"
  check 'the API gets the secret and the address' reached api /api/v1/me
  check 'HTTP/2 is offered' [ "$(curl --silent --insecure --resolve "$host:$port:127.0.0.1" \
    --resolve "$studio:$port:127.0.0.1" -o /dev/null -w '%{http_version}' "$base/en")" = 2 ]
  check 'HTTP/3 is not advertised' [ -z "$(header_of alt-svc)" ]
  IFS='|' read -r _ _ real_ip _ <<<"$seen"
  hit "${forged[@]}" "$base/api/v1/me"
  check 'forged secret and address are replaced' reached api /api/v1/me
  check 'a forged address is not passed on' same_ip "$real_ip"
  if [ "$role" = stand ]; then
    check 'the stand keeps Authorization from the API' api_auth ''
  else
    check 'Authorization reaches the API' api_auth 'Bearer forged'
  fi
  hit --http1.1 -H 'Connection: X-Wp-Internal, X-Wp-Client-Ip' "${forged[@]}" "$base/api/v1/me"
  check 'a Connection header cannot remove them' reached api /api/v1/me
}

check_paths() {
  local base=$1
  hit "$base/API/v1/me"
  check 'upper case /API goes to the API' reached api /API/v1/me
  hit "$base/%61pi/v1/me"
  check 'an encoded /api goes to the API' reached api /%61pi/v1/me
  hit "$base//api/v1/me"
  check 'a doubled slash goes to the API' reached api //api/v1/me
  hit "$base/api"
  check '/api alone is a page' reached web /api
  hit "$base/en"
  check 'pages go to web' reached web /en
}

# send <method> <bytes> <url>
send() {
  head -c "$2" /dev/zero >"$work/sent"
  hit -X "$1" --data-binary @"$work/sent" "$3"
}

check_sizes() {
  local base=$1 path upload=$((11 * MiB - KiB)) logo=$((3 * MiB - KiB)) json=$((MiB - KiB))
  for path in weddings/w1/site/media weddings/w1/site/media/ WEDDINGS/W1/SITE/MEDIA \
    weddings/w1/guests/import/preview; do
    send POST $upload "$base/api/v1/$path"
    check "an upload to $path passes" passed api "/api/v1/$path" $upload
  done
  send PUT $upload "$base/api/v1/weddings/w1/budget/vendors/v1/contract"
  check 'a contract passes' passed api /api/v1/weddings/w1/budget/vendors/v1/contract $upload
  send POST $((12 * MiB)) "$base/api/v1/weddings/w1/site/media"
  check 'a larger upload is refused as JSON' refused 413 payload_too_large
  send PUT $logo "$base/api/v1/studios/s1/brand/logo"
  check 'a logo passes' passed api /api/v1/studios/s1/brand/logo $logo
  send PUT $((4 * MiB)) "$base/api/v1/studios/s1/brand/logo"
  check 'a larger logo is refused' refused 413 payload_too_large
  send POST $json "$base/api/v1/auth/login"
  check 'an ordinary body passes' passed api /api/v1/auth/login $json
  for path in auth/login weddings/w1/site/media/extra studios/s1/brand/logo; do
    send POST $((2 * MiB)) "$base/api/v1/$path"
    check "2 MiB to POST $path is refused as JSON" refused 413 payload_too_large
  done
  check 'the refusal says it is JSON' [ "$(header_of content-type)" = 'application/json; charset=utf-8' ]
}

check_web() {
  local base=$1 method
  for method in POST PUT PATCH DELETE; do
    hit -X "$method" --data '{}' "$base/en"
    check "web refuses $method" [ "$status" = 405 ]
    check 'and names the methods it takes' [ "$(header_of allow)" = 'GET, HEAD, OPTIONS' ]
  done
  hit -X POST --data '{}' "$base/monitoring"
  check 'error reports reach web' passed web /monitoring 2
  send POST $((20 * KiB)) "$base/monitoring"
  check 'a large error report is refused' refused 413 ''
  if [ "$role" = stand ]; then
    hit -X POST -H 'Authorization: Basic dGVzdDp0ZXN0' --data '{}' "$base/mail/api/v1/read"
    check 'the mailbox takes its own requests' reached web /mail/api/v1/read
    hit -X POST --data '{}' "$base/mail/api/v1/read"
    check 'the mailbox still asks for its password' [ "$status" = 401 ]
  fi
}

check_slow() {
  local base=https://$host:$port
  # Twelve seconds for a body of 12 KiB, past the ten that error reports get.
  head -c $((12 * KiB)) /dev/zero >"$work/slow"
  status=$(curl --silent --insecure --max-time 30 --limit-rate 1K --resolve "$host:$port:127.0.0.1" \
    -o /dev/null -w '%{http_code}' --data-binary @"$work/slow" "$base/monitoring" 2>/dev/null) || true
  check 'a slow body is cut off' [ "${status:-000}" != 200 ]
}

check_down() {
  local base=https://$host:$port
  docker stop "$name-api" >/dev/null
  hit "$base/api/v1/me"
  check 'a missing API answers in its own shape' refused 503 unavailable
  check 'and says when to try again' [ "$(header_of retry-after)" = 5 ]
  hit "$base/en"
  check 'pages are still served' reached web /en
  docker start "$name-api" >/dev/null
}

check_secret() {
  check 'the secret is not in the adapted configuration' \
    sh -c '! docker exec "$1" caddy adapt --config /etc/caddy/Caddyfile 2>/dev/null | grep -q "$2"' \
    _ "$name-$role" "$secret"
  check 'the secret is not in the live configuration' \
    sh -c '! docker exec "$1" wget -qO- http://127.0.0.1:2019/config/ | grep -q "$2"' \
    _ "$name-$role" "$secret"
}

check_proxy() {
  local file=$1
  stage="$role startup"
  container "$role" "$file" -p 127.0.0.1::443 -e SITE_ADDRESS=$host -e 'CADDY_TLS=tls internal' \
    -e CADDY_ISSUER=internal -e GATE_BASIC=dGVzdDp0ZXN0 -e "INTERNAL_API_SECRET=$secret"
  docker start "$name-$role" >/dev/null
  port=$(docker port "$name-$role" 443/tcp)
  port=${port##*:}
  server=$host
  wait_ready
  for server in $host $studio; do
    check_headers "https://$server:$port"
    check_paths "https://$server:$port"
    check_sizes "https://$server:$port"
    check_web "https://$server:$port"
  done
  server=$host
  check_slow
  check_down
  check_secret
  docker rm -f "$name-$role" >/dev/null
}

run() {
  image=$(awk '$1 == "image:" && $2 ~ /^caddy:/ {print $2}' docker-compose.prod.yml)
  secret=$(openssl rand -hex 24)
  docker network create "$name" >"$work/network"
  upstreams
  docker start "$name-api" "$name-web" >/dev/null
  role=production check_proxy deploy/Caddyfile
  role=stand check_proxy deploy/Caddyfile.test
}

run
echo 'ok   Caddy production and stand routes, body limits, trusted headers and API errors'
