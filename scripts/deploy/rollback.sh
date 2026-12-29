#!/usr/bin/env bash
# Returns to an earlier release: its images are on this machine or in the registry. Migrations only add, so
# the old code runs on the newer database; where data written since would break it, this refuses.
# usage: scripts/deploy/rollback.sh [tag]   (tag: the previous release by default)
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_release_entry

state=$(state_dir)
current=$(current_release "$state" "$stack_target")
tag=${1:-}
if [ -z "$tag" ]; then
  tag=$(read_pointer "$state/previous" "$stack_target") || die "check previous in the release directory or pass a release tag"
fi
pull=
if [ "$stack_target" = production ]; then
  pull=never
elif from_registry; then
  IMAGE_TAG=$tag compose pull --quiet migrate api worker web
fi
require_images "$tag" api worker web

# Releases without this migration fail on every read of a held payment.
if ! docker run --rm ${pull:+--pull "$pull"} --entrypoint test "$image_prefix-migrate:$tag" \
  -d /app/packages/db/prisma/migrations/20261224000000_billing_safety >/dev/null 2>&1; then
  held=$(compose exec -T postgres psql -U wedding -d wedding -qtAc \
    'SELECT count(*) FROM "Payment" WHERE "status"::text = $$held$$') ||
    die "cannot tell whether $tag can run on this database: it does not answer"
  [ "$held" = 0 ] || die "release $tag cannot read the $held held payment(s) in the database.
Accept each (accept.cli) or refund it at the provider first: see README. Nothing was changed."
fi

export IMAGE_TAG=$tag
stopped='the rollback stopped before changing anything'
if [ "${2:-}" = recover ]; then stopped='the recovery stopped: check the server'; fi

# A Caddy started before it was given INTERNAL_API_SECRET also runs the Caddyfile of that time, and
# the smoke check of this release fails behind it. Only names are compared, no value leaves Docker.
caddy_has_secret() {
  local found
  found=$(docker inspect --format \
    '{{range .Config.Env}}{{if eq (index (split . "=") 0) "INTERNAL_API_SECRET"}}yes{{end}}{{end}}' \
    "$1" 2>/dev/null) ||
    die "Docker cannot say which settings the running Caddy has, so $stopped. Check Docker and retry."
  [[ $found =~ ^(yes)+$ ]]
}

# Production recreates Caddy from the present Compose file. Where the host refuses its settings, a
# running Caddy keeps those it started with: the stand's rollback never touches it either.
caddy=recreate
if [ "$stack_target" = production ] && ! check_proxy_settings "$tag"; then
  running_caddy=$(compose ps --status running --quiet caddy || true)
  [ -n "$running_caddy" ] ||
    die "Caddy is not running and cannot start with these settings, so $stopped. Use a server that allows them (README, Production) or release without them."
  caddy_has_secret "$running_caddy" ||
    die "the running Caddy was started by an earlier release without INTERNAL_API_SECRET and cannot be recreated here, so $stopped. Deploy the running release again to bring back its files, then roll back (README, Production)."
  echo 'warning: Caddy keeps running with the settings it started with; only the application changes' >&2
  caddy=keep
fi
start() {
  compose up -d --wait --no-build ${pull:+--pull "$pull"} --no-deps api worker web || return 1
  if [ "$stack_target" = production ] && [ "$caddy" = recreate ]; then
    compose up -d --wait --no-build --pull never --no-deps --force-recreate caddy || return 1
  fi
  "$ROOT/scripts/smoke/smoke.sh"
}

failed() {
  begin_recovery "$state" "$tag"
  echo "Rollback failed. Restoring $current"
  "$ROOT/scripts/deploy/rollback.sh" "$current" recover || recovery_failed "$state" "$tag"
  exit 1
}

if [ "${2:-}" = recover ]; then
  # The failed switch never published its state.
  start
  exit 0
fi
if [ "$stack_target" = production ]; then
  trap failed EXIT
  trap 'exit 1' HUP INT TERM PIPE
fi
start
mkdir -p "$state"
record_release "$state" "$current" "$tag"
trap - EXIT HUP INT TERM PIPE
echo "Rolled back to $tag"
