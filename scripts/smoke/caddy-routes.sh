#!/usr/bin/env bash
# Runs the shipped Caddyfiles against fake upstreams on a private network: which upstream gets a
# request, the body limits, the headers the API trusts, the error answers on /api, forms sent
# before a page's scripts have loaded, the www redirect, a stand's previous name and the smoke
# check of a deploy.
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
www=www.$host
# A second site at a test stand's address, whose www the fake API refuses, as the real one does.
refused=203-0-113-7.sslip.io
# A stand's previous name, and what compose hands Caddy in its place when none is set.
old=old.$host
placeholder=$(awk '$1 == "OLD_SITE:" {print $2}' docker-compose.test.yml)
placeholder=${placeholder#*:-}
placeholder=${placeholder%\}}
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

# What smoke.sh asks of the application behind the proxy. Health reads the body, as the API's
# parser does: Caddy's limit only shows on a body that is read. The certificate check approves
# every name but the www of the refused site; its log shows which names were asked about.
api_answers=$(cat <<'ANSWERS'
	log
	@www_refused query domain=www.203-0-113-7.sslip.io
	respond @www_refused 404
	header Content-Security-Policy "default-src 'none'"
	respond /api/v1/health `{"status":"ok"}{http.request.body}`
	respond /api/v1/billing/prices `{"plans":[{"key":"couple_full","prices":[]}]}`
	respond /api/v1/auth/me 401
	respond /api/v1/billing/webhooks/* `{"error":{"code":"unauthenticated"}}` 401
ANSWERS
)
web_answers=$(cat <<'ANSWERS'
	header Content-Security-Policy "default-src 'self'"
	header Strict-Transport-Security max-age=63072000
	redir /app /login 307
ANSWERS
)

# Each upstream names itself and what it was sent in X-Seen, and returns the body it read.
upstreams() {
  local role answers
  for role in api web; do
    answers=$api_answers
    [ "$role" = api ] || answers=$web_answers
    cat >"$work/$role.conf" <<CONFIG
{
	admin off
}
:4000, :3000, :8025 {
	header X-Seen "$role|{header.X-Wp-Internal}|{header.X-Wp-Client-Ip}|{header.X-Wp-Counter}|{header.Authorization}|{http.request.uri}"
$answers
	respond "{http.request.body}"
}
CONFIG
  done
  container api "$work/api.conf" --network-alias api
  container web "$work/web.conf" --network-alias web --network-alias mailpit
}

wait_ready() {
  local _ site=${1:-$host} expected=${2:-200}
  for _ in $(seq 1 100); do
    hit "https://$site:$port/api/v1/ready"
    [ "$status" = "$expected" ] && return 0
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
    --resolve "$www:$port:127.0.0.1" --resolve "$www:$http_port:127.0.0.1" \
    --resolve "$refused:$port:127.0.0.1" --resolve "www.$refused:$port:127.0.0.1" \
    --resolve "$old:$port:127.0.0.1" --resolve "$old:$http_port:127.0.0.1" \
    --resolve "$host:$http_port:127.0.0.1" --resolve "$studio:$http_port:127.0.0.1" \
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

# The web server's own call for a report slot (browser-reports.controller.ts) lives outside /api/
# and is refused when it carries a client address. So no spelling of it may reach the API as that
# path, and whatever does reach the API carries the address Caddy sets.
slot_paths=(/internal/browser-reports /Internal/Browser-Reports/ /api/../internal/browser-reports
  /api/%2e%2e/internal/browser-reports /api/%2E%2E/internal/browser-reports
  /api//../internal/browser-reports //internal/browser-reports /API/../internal/browser-reports
  /api/v1/../../internal/browser-reports /api/..%2finternal/browser-reports
  /api/v1/%2e%2e/%2e%2e/internal/browser-reports '/internal/browser-reports#/../../api/v1/me')

not_the_slot() {
  local up ip uri
  IFS='|' read -r up _ ip _ _ uri <<<"$seen"
  [ "$up" = api ] || return 0
  [ -n "$ip" ] && [ "$ip" != 203.0.113.9 ] || return 1
  # Express matches without case, query or a trailing slash.
  uri=$(printf '%s' "${uri%%\?*}" | tr '[:upper:]' '[:lower:]')
  [ "${uri%/}" != /internal/browser-reports ]
}

check_internal() {
  local base=$1 path method body
  local -a bodies=('-H Content-Type:application/json --data-binary {}' '' '--data-urlencode x=1')
  for path in "${slot_paths[@]}"; do
    for method in GET POST; do
      for body in "${bodies[@]}"; do
        # shellcheck disable=SC2086 # the body arguments are split on purpose
        hit --path-as-is --request-target "$path" -X "$method" $body "${forged[@]}" "$base/"
        check "$method ${body:-without a body} to $path never reaches the slot" not_the_slot
      done
    done
  done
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
    hit -X "$method" -H 'Content-Type: application/json' --data '{}' "$base/en"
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

# A form the browser sent itself, before the page's scripts loaded. Its fields carry the marker.
form() { hit --data-urlencode "email=$mark@example.test" --data-urlencode "password=$mark" "$@"; }

# reloaded <page>: 303 back to the page, nothing passed on and no field in the address.
reloaded() {
  [ "$status" = 303 ] && [ "$(header_of location)" = "$1" ] && [ -z "$seen" ] && [ "$size" = 0 ]
}
kept_off() { [ "$status" != 303 ] && [ -z "$(header_of location)" ] && [ -z "$seen" ]; }

check_forms() {
  local base=$1 page target
  for page in '/login?next=%2Fapp' "/g/$token/rsvp" "/i/$token" /; do
    form "$base$page"
    check "a form sent to $page loads the page again" reloaded "$page"
  done
  hit -F "email=$mark@example.test" -F "password=$mark" "$base/login"
  check 'a multipart form too' reloaded /login
  form -H 'Host: evil.test' "$base/login"
  check 'a forged Host stays on this site' reloaded /login
  form --http1.1 --request-target 'https://evil.test/login' "$base/login"
  check 'an absolute target stays on this site' reloaded /login
  for target in //evil.test/login '/\evil.test/login' /%2F%2Fevil.test /%5Cevil.test /login//x \
    '/login?next=\evil.test'; do
    form --path-as-is --request-target "$target" "$base/login"
    check "a form sent to $target is not redirected" kept_off
  done
  form -X PUT "$base/login"
  check 'a form with PUT is refused' [ "$status" = 405 ]
  hit "$base/login"
  check 'the page itself is served, not redirected' reached web /login
}

# answers <curl version flag> <body file>: the status and new connections of a form and the request
# after it, on one curl run.
answers() {
  local base=https://$host:$port
  curl --silent --insecure --max-time 30 --resolve "$host:$port:127.0.0.1" "$1" -H 'Expect:' \
    -o /dev/null -w '%{http_code} %{num_connects} ' --data-binary @"$2" "$base/login" \
    --next --silent --insecure --max-time 30 --resolve "$host:$port:127.0.0.1" "$1" \
    -o /dev/null -w '%{http_code} %{num_connects}' "$base/login" 2>/dev/null || true
}

# A body that is never read leaves the connection usable, or closes it cleanly, also past a form.
check_unread() {
  local version bytes expected
  for version in --http1.1 --http2; do
    for bytes in $KiB $((2 * MiB)); do
      { printf 'x='; head -c "$bytes" /dev/zero | tr '\0' a; } >"$work/form"
      # HTTP/1.1 drops the connection after a large unread body; the next request opens another.
      expected='303 1 200 0'
      [ "$version" = --http1.1 ] && [ "$bytes" -gt $KiB ] && expected='303 1 200 1'
      check "an unread body of $bytes bytes over ${version#--}" \
        [ "$(answers "$version" "$work/form")" = "$expected" ]
    done
  done
}

# Neither the fields nor the token reach the access or error log.
logged() { grep -q -- "$1" "$work/log"; }
unlogged() { ! logged "$1"; }

check_form_logs() {
  docker logs "$name-$role" >"$work/log" 2>&1
  check 'the log holds no form field' unlogged "$mark"
  check 'the log holds no token' unlogged "$token"
  if [ "$role" = production ]; then
    check 'the redirect is logged' logged '"status":303'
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

# The smoke check of every deploy and rollback, through this proxy: its page checks are answered
# by Caddy, so only a real one shows them. Its FAIL lines name the check, never an answer.
smoke_passes() {
  local gate=
  [ "$role" = production ] || gate=GATE_PASSWORD=test
  docker cp "$name-$role:/data/caddy/pki/authorities/local/root.crt" "$work/root.crt"
  printf '%s\n' COMPOSE_EXTRA_FILE=docker-compose.test.yml "WEB_ORIGIN=https://$host:$port" \
    "SMOKE_CACERT=$work/root.crt" "SMOKE_RESOLVE=$host:$port:127.0.0.1" $gate >"$work/smoke.env"
  env -i PATH="$PATH" HOME="$HOME" ENV_FILE="$work/smoke.env" scripts/smoke/smoke.sh \
    >"$work/smoke.out" 2>&1 || { grep '^FAIL' "$work/smoke.out" >&2; return 1; }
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

# asked <name>: how often the fake API was asked whether <name> may have a certificate.
asked() { docker logs "$name-api" 2>&1 | grep -cF -- "tls-check?domain=$1\"" || true; }

# obtained <container> <name>: how many lines of certificate work for <name> the proxy logged.
obtained() { docker logs "$1" 2>&1 | grep -cF -- "\"identifier\":\"$2\"" || true; }

# A count of 0 also comes from a log that could not be read. So silence about a name is shown by
# one read of the log that names another: silent <container> <named> <never named>.
silent() {
  docker logs "$1" >"$work/silent" 2>&1 || return 1
  grep -qF -- "$2" "$work/silent" && ! grep -qF -- "$3" "$work/silent"
}
# asked_only <name> <other>: the API was asked about <name>, never about <other>.
asked_only() { silent "$name-api" "tls-check?domain=$1\"" "tls-check?domain=$2\""; }
# obtained_only <container> <name> <other>: certificate work for <name>, none for <other>.
obtained_only() { silent "$1" "\"identifier\":\"$2\"" "\"identifier\":\"$3\""; }

# moved_to <address>: a redirect there that nothing behind the proxy saw. Port 80 may answer with
# 301 or 308; www itself must keep the method, so only 308.
moved_to() { [[ $status =~ ^30[18]$ ]] && [ "$(header_of location)" = "$1" ] && [ -z "$seen" ]; }
redirected_to() { [ "$status" = 308 ] && moved_to "$1"; }

check_www() {
  local base=https://$www:$port
  server=$www
  hit "http://$www:$http_port/p/a?q=1&r=2"
  check 'http://www goes to https://www' moved_to "https://$www/p/a?q=1&r=2"
  hit "$base/p/a?q=1&r=2"
  check 'https://www goes to the site, path and query kept' redirected_to "https://$host/p/a?q=1&r=2"
  check 'the API was asked about www on its first visit' [ "$(asked "$www")" -gt "$asked_www" ]
  check 'and its certificate was made then' [ "$(obtained "$name-$role" "$www")" -gt 0 ]
  form "$base/login?next=%2Fapp"
  check 'a form sent to www keeps its method and reaches nobody' \
    redirected_to "https://$host/login?next=%2Fapp"
  hit -X POST -H 'Content-Type: application/json' --data '{}' "$base/api/v1/auth/login"
  check 'an API call to www is sent on, not passed to the API' \
    redirected_to "https://$host/api/v1/auth/login"
  hit "$base/i/$token"
  check 'a link with a token is sent on whole' redirected_to "https://$host/i/$token"
  hit --path-as-is --request-target //evil.test/x "$base/"
  check 'a path such as //host stays on the site' redirected_to "https://$host//evil.test/x"
  # A stand's stand-in for an old name shares port 80 with these redirects.
  for server in $host $studio; do
    hit "http://$server:$http_port/p?q=1"
    check 'http answers as in production' moved_to "https://$server/p?q=1"
  done
  server=$host
}

# stays_home: an answer came, with no address that leads away from the site.
stays_home() {
  local to
  to=$(header_of location)
  [ "$status" != 000 ] && { [ -z "$to" ] || [[ $to == "https://$host/"* ]]; }
}

# A stand that moved answers on its previous name only by sending a visitor on to the new one.
# That name gets its certificate at start, as the site's own does, and the API is never asked.
check_old() {
  local file=$1 base
  stage="$role old name startup"
  container "$role-old" "$file" -p 127.0.0.1::443 -p 127.0.0.1::80 -e SITE_ADDRESS=$host \
    -e OLD_SITE=$old -e 'OLD_SITE_TLS=tls internal' -e 'CADDY_TLS=tls internal' \
    -e CADDY_ISSUER=internal -e GATE_BASIC=dGVzdDp0ZXN0 -e "INTERNAL_API_SECRET=$secret"
  docker start "$name-$role-old" >/dev/null
  port=$(docker port "$name-$role-old" 443/tcp)
  port=${port##*:}
  http_port=$(docker port "$name-$role-old" 80/tcp)
  http_port=${http_port##*:}
  base=https://$old:$port
  server=$old
  wait_ready
  wait_ready "$old" 308
  hit "$base/p/a?q=1&r=2"
  check 'it goes to the site, path and query kept' redirected_to "https://$host/p/a?q=1&r=2"
  check 'out of the index' [ "$(header_of x-robots-tag)" = 'noindex, nofollow' ]
  check 'and never kept by a browser' [ "$(header_of cache-control)" = no-store ]
  form "$base/login?next=%2Fapp"
  check 'a form keeps its method and reaches nobody' redirected_to "https://$host/login?next=%2Fapp"
  hit "$base/i/$token"
  check 'a link with a token is sent on whole' redirected_to "https://$host/i/$token"
  hit -H 'X-Forwarded-Host: evil.test' "$base/x"
  check 'a forwarded Host changes nothing' redirected_to "https://$host/x"
  hit --http1.1 --request-target "https://$old/x" -H 'Host: evil.test' "$base/"
  check 'nor does a forged Host' redirected_to "https://$host/x"
  hit -H 'Host: evil.test' "$base/x"
  check 'nor another Host on its connection' stays_home
  hit --path-as-is --request-target //evil.test/x "$base/"
  check 'a path such as //evil.test/x stays on the site' redirected_to "https://$host//evil.test/x"
  # Caddy writes the backslash escaped.
  hit --path-as-is --request-target '/\evil.test/x' "$base/"
  check 'a path such as /\evil.test/x stays on the site' redirected_to "https://$host/%5Cevil.test/x"
  hit "http://$old:$http_port/p?q=1"
  check 'http goes to https on the old name, and from there on' moved_to "https://$old/p?q=1"
  # www on this proxy is asked about on its first visit, which shows the API's log was read.
  hit "https://$www:$port/p"
  check 'the API was never asked about it, though about www' asked_only "$www" "$old"
  check 'its certificate was made at start' [ "$(obtained "$name-$role-old" "$old")" -gt 0 ]
  hit "https://$host:$port/en"
  check 'the site itself still works' reached web /en
  docker rm -f "$name-$role-old" >/dev/null
}

# When the API refuses www, its handshake fails, no certificate is stored for it, and the site
# itself still works.
check_refused() {
  local file=$1 before
  stage="$role refused www startup"
  before=$(asked "www.$refused")
  container "$role-refused" "$file" -p 127.0.0.1::443 -e SITE_ADDRESS=$refused \
    -e OLD_SITE="$placeholder" -e OLD_SITE_TLS= \
    -e 'CADDY_TLS=tls internal' -e CADDY_ISSUER=internal -e GATE_BASIC=dGVzdDp0ZXN0 \
    -e "INTERNAL_API_SECRET=$secret"
  docker start "$name-$role-refused" >/dev/null
  port=$(docker port "$name-$role-refused" 443/tcp)
  port=${port##*:}
  server=$refused
  wait_ready "$refused"
  sleep 1
  check 'nothing is asked about www at start' [ "$(asked "www.$refused")" = "$before" ]
  check 'no certificate work for www at start' \
    [ "$(obtained "$name-$role-refused" "www.$refused")" = 0 ]
  hit "https://www.$refused:$port/p"
  check 'the refused www gets no answer' [ "$status" = 000 ]
  check 'because the API refused it' [ "$(asked "www.$refused")" -gt "$before" ]
  check 'no certificate work for the refused www' \
    [ "$(obtained "$name-$role-refused" "www.$refused")" = 0 ]
  check 'no certificate is stored for it' \
    sh -c '! docker exec "$1" find /data/caddy -name "*$2*" | grep -q .' _ \
    "$name-$role-refused" "www.$refused"
  hit "https://$refused:$port/en"
  check 'the site itself still works' reached web /en
  docker rm -f "$name-$role-refused" >/dev/null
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
  asked_www=$(asked "$www")
  container "$role" "$file" -p 127.0.0.1::443 -p 127.0.0.1::80 -e SITE_ADDRESS=$host \
    -e OLD_SITE="$placeholder" -e OLD_SITE_TLS= \
    -e 'CADDY_TLS=tls internal' -e CADDY_ISSUER=internal -e GATE_BASIC=dGVzdDp0ZXN0 \
    -e "INTERNAL_API_SECRET=$secret"
  docker start "$name-$role" >/dev/null
  port=$(docker port "$name-$role" 443/tcp)
  port=${port##*:}
  http_port=$(docker port "$name-$role" 80/tcp)
  http_port=${http_port##*:}
  server=$host
  wait_ready
  # On-demand names wait for their first visit; a certificate requested now would be one for
  # www of any address, a test stand's included.
  sleep 1
  check 'nothing is asked about www at start' [ "$(asked "$www")" = "$asked_www" ]
  check 'no certificate work for www at start' [ "$(obtained "$name-$role" "$www")" = 0 ]
  for server in $host $studio; do
    check_headers "https://$server:$port"
    check_paths "https://$server:$port"
    check_internal "https://$server:$port"
    check_sizes "https://$server:$port"
    check_web "https://$server:$port"
    check_forms "https://$server:$port"
  done
  server=$host
  check_www
  check_unread
  check_form_logs
  check_slow
  check 'the deploy smoke check passes' smoke_passes
  check_down
  check_secret
  check 'nothing is asked about the stand-in for an old name, though about www' \
    asked_only "$www" "${placeholder#*://}"
  check 'nor is a certificate made for it, though for the site' \
    obtained_only "$name-$role" "$host" "${placeholder#*://}"
  docker rm -f "$name-$role" >/dev/null
  check_refused "$file"
  if [ "$role" = stand ]; then check_old "$file"; fi
}

run() {
  image=$(awk '$1 == "image:" && $2 ~ /^caddy:/ {print $2}' docker-compose.prod.yml)
  secret=$(openssl rand -hex 24)
  mark=$(openssl rand -hex 8)
  token=$(openssl rand -hex 12)
  [ -n "$placeholder" ]
  docker network create "$name" >"$work/network"
  upstreams
  docker start "$name-api" "$name-web" >/dev/null
  role=production check_proxy deploy/Caddyfile
  role=stand check_proxy deploy/Caddyfile.test
}

run
echo 'ok   Caddy production and stand routes, body limits, trusted headers, API errors, forms, www, old name and smoke'
