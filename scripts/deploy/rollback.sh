#!/usr/bin/env bash
# Returns to an earlier release: its images are on this machine or in the registry. Migrations only add, so
# the old code runs on the newer database; where data written since would break it, this refuses.
# usage: scripts/deploy/rollback.sh [tag]   (tag: the previous release by default)
set -euo pipefail
source "$(dirname "$0")/lib.sh"

state=$(state_dir)
tag=${1:-$(cat "$state/previous" 2>/dev/null || true)}
[ -n "$tag" ] || die "no previous release is recorded; pass its tag"
if from_registry; then IMAGE_TAG=$tag compose pull --quiet migrate api worker web; fi
require_images "$tag" api worker web

# Releases without this migration fail on every read of a held payment.
prefix=$(env_value IMAGE_PREFIX)
if ! docker run --rm --entrypoint test "${prefix:-wedding-planner}-migrate:$tag" \
  -d /app/packages/db/prisma/migrations/20261224000000_billing_safety >/dev/null 2>&1; then
  held=$(compose exec -T postgres psql -U wedding -d wedding -qtAc \
    'SELECT count(*) FROM "Payment" WHERE "status"::text = $$held$$') ||
    die "cannot tell whether $tag can run on this database: it does not answer"
  [ "$held" = 0 ] || die "release $tag cannot read the $held held payment(s) in the database.
Accept each (accept.cli) or refund it at the provider first: see README. Nothing was changed."
fi

current=$(cat "$state/current" 2>/dev/null || true)
export IMAGE_TAG=$tag
compose up -d --wait --no-build --no-deps api worker web
"$ROOT/scripts/smoke/smoke.sh"
mkdir -p "$state"
if [ -n "$current" ] && [ "$current" != "$tag" ]; then echo "$current" >"$state/previous"; fi
echo "$tag" >"$state/current"
echo "Rolled back to $tag"
