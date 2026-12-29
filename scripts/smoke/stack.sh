#!/usr/bin/env bash
# Starts the release images as a whole stack on this machine, through the deploy.sh the server
# runs, and checks it with smoke.sh. On success it writes release.json: the proof of the release.
# The database starts empty: this tests the release, not an upgrade of real data.
# usage: MANIFEST=<manifest of record-images.sh> scripts/smoke/stack.sh
# Optional: IMAGE_PREFIX (a local registry for a rehearsal), HTTP_PORT and HTTPS_PORT.
# Every setting is a throwaway stand-in: payments are simulated, mail stays in the stack, files stay
# on disk, and no setting of the caller reaches the stack.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
source scripts/deploy/manifest.sh

fail() { echo "error: $*" >&2; exit 1; }
proof=$(validate_manifest "$GITHUB_REPOSITORY" "$GITHUB_REPOSITORY_ID" "$GITHUB_SHA" "$GITHUB_RUN_ID" \
  <<<"${MANIFEST:-}")
sha=$GITHUB_SHA
digests=$(manifest_digests "$proof")
prefix=${IMAGE_PREFIX:-ghcr.io/$(tr '[:upper:]' '[:lower:]' <<<"$GITHUB_REPOSITORY")}
[[ $prefix =~ ^[a-z0-9.:-]+/[a-z0-9-]+/[a-z0-9._-]+$ ]] || fail 'IMAGE_PREFIX is malformed'
http_port=${HTTP_PORT:-18080}
https_port=${HTTPS_PORT:-18443}
[[ $http_port =~ ^[1-9][0-9]{0,4}$ && $https_port =~ ^[1-9][0-9]{0,4}$ ]] || fail 'ports must be numbers'
rm -f release.json

umask 077
work=$(mktemp -d)
settings=$work/settings.env
address=app.localhost
password=$(openssl rand -hex 6)
secret() { openssl rand -hex 32; }
# The same as a test stand (test-stand.sh), with the providers named so that no default applies.
cat >"$settings" <<SETTINGS
COMPOSE_EXTRA_FILE=docker-compose.test.yml
COMPOSE_PROJECT_NAME=wedding-stack
SITE_ADDRESS=$address
WEB_ORIGIN=https://$address:$https_port
BRAND_DOMAIN=$address
HTTP_PORT=$http_port
HTTPS_PORT=$https_port
CADDY_TLS="tls internal"
CADDY_ISSUER=internal
IMAGE_PREFIX=$prefix
RELEASE_DIR=$work/releases
BACKUP_DIR=$work/backups
SMOKE_CACERT=$work/root.crt
SMOKE_RESOLVE=$address:$https_port:127.0.0.1
POSTGRES_PASSWORD=$(secret)
APP_SECRET=$(secret)
INVITE_TOKEN_SECRET=$(secret)
INTERNAL_API_SECRET=$(secret)
ALLOW_FAKE_PROVIDERS=true
PAYMENTS_DRIVER=fake
FAKE_PAYMENTS_SECRET=$(secret)
MAIL_DRIVER=smtp
SMTP_URL=smtp://mailpit:1025
MAIL_FROM="Wedding Planner <no-reply@$address>"
SUPPORT_EMAIL=support@$address
STORAGE_DRIVER=fs
LLM_DRIVER=fake
IMAGE_DRIVER=fake
SENTRY_DSN=
METRILARK_PROJECT_KEY=
GATE_USER=test
GATE_PASSWORD=$password
GATE_BASIC=$(printf 'test:%s' "$password" | base64)
SETTINGS
chmod 600 "$settings"

# Compose prefers the variables of its caller to the settings file: start everything without them.
clean() {
  env -i PATH="$PATH" HOME="$HOME" ENV_FILE="$settings" CI=1 \
    ${DOCKER_HOST:+DOCKER_HOST="$DOCKER_HOST"} ${DOCKER_CONFIG:+DOCKER_CONFIG="$DOCKER_CONFIG"} \
    ${DOCKER_CONTEXT:+DOCKER_CONTEXT="$DOCKER_CONTEXT"} "$@"
}
stack() {
  clean docker compose --env-file "$settings" -f docker-compose.prod.yml -f docker-compose.test.yml "$@"
}
finish() {
  local code=$?
  trap - EXIT
  stack down --volumes --remove-orphans --timeout 10 >/dev/null 2>&1 ||
    echo 'warning: could not remove the wedding-stack containers and volumes' >&2
  rm -rf "$work"
  exit "$code"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM

# Whatever an earlier run left, the stack starts from empty volumes.
stack down --volumes --remove-orphans --timeout 10 >/dev/null 2>&1 || true
# The proxy makes its own certificate authority. Smoke trusts it, as a local start does.
stack up -d --wait --no-deps caddy
for try in 1 2 3 4 5 6 7 8 9 10; do
  if stack cp caddy:/data/caddy/pki/authorities/local/root.crt "$work/root.crt" >/dev/null 2>&1; then
    break
  fi
  [ "$try" != 10 ] || fail 'the proxy made no local certificate authority'
  sleep 2
done

code=0
clean RELEASE_DIGESTS="$digests" scripts/deploy/deploy.sh "$sha" || code=$?
if [ "$code" != 0 ]; then
  # Only the state and logs of the throwaway stack: it holds no real data or settings.
  echo "The stack test of $sha failed"
  stack ps --all || true
  cat "$work/releases/failed-$sha.log" 2>/dev/null || true
  exit "$code"
fi
printf '%s\n' "$proof" >release.json
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    printf 'Release `%s` passed the stack test.\n\n' "$sha"
    printf 'To put it on the site: Actions → Check and deploy → Run workflow from main, release=`%s`\n' "$sha"
  } >>"$GITHUB_STEP_SUMMARY"
fi
