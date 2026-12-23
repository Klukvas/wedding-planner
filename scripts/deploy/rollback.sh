#!/usr/bin/env bash
# Returns to an earlier release whose images are still on this machine. Migrations only add, so
# the old code runs on the newer database. Not agreed with the owner.
# usage: scripts/deploy/rollback.sh [tag]   (tag: the previous release by default)
set -euo pipefail
source "$(dirname "$0")/lib.sh"

state=$(env_value RELEASE_DIR)
state=${state:-$ROOT/var/releases}
tag=${1:-$(cat "$state/previous" 2>/dev/null || true)}
[ -n "$tag" ] || die "no previous release is recorded; pass its tag"
prefix=$(env_value IMAGE_PREFIX)
prefix=${prefix:-wedding-planner}
for service in api worker web; do
  docker image inspect "$prefix-$service:$tag" >/dev/null 2>&1 ||
    die "image $prefix-$service:$tag is not here"
done

current=$(cat "$state/current" 2>/dev/null || true)
export IMAGE_TAG=$tag
compose up -d --wait --no-build --no-deps api worker web
"$ROOT/scripts/smoke/smoke.sh"
mkdir -p "$state"
if [ -n "$current" ] && [ "$current" != "$tag" ]; then echo "$current" >"$state/previous"; fi
echo "$tag" >"$state/current"
echo "Rolled back to $tag"
