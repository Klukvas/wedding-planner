#!/usr/bin/env bash
# Read-only checks of a running stack, through the reverse proxy.
# usage: scripts/smoke/smoke.sh [base-url]   (WEB_ORIGIN of the settings file by default)
# SMOKE_CACERT trusts a local certificate authority; SMOKE_RESOLVE is passed to curl --resolve.
set -euo pipefail
source "$(dirname "$0")/../deploy/lib.sh"

base=${1:-$(env_value WEB_ORIGIN)}
base=${base%/}
[ -n "$base" ] || die "no address: pass it or set WEB_ORIGIN"
cacert=$(env_value SMOKE_CACERT)
resolve=$(env_value SMOKE_RESOLVE)
failed=0

request() {
  curl --silent --show-error --max-time 20 --retry 5 --retry-delay 3 --retry-all-errors \
    ${cacert:+--cacert "$cacert"} ${resolve:+--resolve "$resolve"} "$@"
}

check() {
  if [ "$2" = "$3" ]; then
    echo "ok   $1"
  else
    echo "FAIL $1: expected $2, got $3"
    failed=1
  fi
}

status() { request -o /dev/null -w '%{http_code}' "$@" || echo 000; }
contains() { if grep -q -- "$2" <<<"$1"; then echo yes; else echo no; fi; }

# Right after the first start the certificate may still be on its way.
health=$(request --retry 30 "$base/api/v1/health" || true)
check 'database and queue are reachable' yes "$(contains "$health" '"status":"ok"')"
for locale in uk pl en; do
  check "landing page /$locale" 200 "$(status "$base/$locale")"
done
prices=$(request "$base/api/v1/billing/prices" || true)
check 'the price list is seeded' yes "$(contains "$prices" couple_full)"
headers=$(request -D - -o /dev/null "$base/en" || true)
check 'content security policy' yes "$(contains "${headers,,}" content-security-policy)"
if [[ $base == https:* ]]; then
  check 'strict transport security' yes "$(contains "${headers,,}" strict-transport-security)"
fi
check 'the cabinet asks to sign in' 307 "$(status "$base/app")"
check 'the API refuses strangers' 401 "$(status "$base/api/v1/auth/me")"
driver=$(env_value PAYMENTS_DRIVER)
forged=$(request -X POST -H 'content-type: application/json' -H 'creem-signature: 0' \
  --data '{}' "$base/api/v1/billing/webhooks/${driver:-fake}" || true)
check 'an unsigned webhook is refused' yes "$(contains "$forged" unauthenticated)"
if [ -n "$(env_value GATE_PASSWORD)" ]; then
  check 'the mailbox of the test stand asks for its password' 401 "$(status "$base/mail/")"
fi

exit $failed
