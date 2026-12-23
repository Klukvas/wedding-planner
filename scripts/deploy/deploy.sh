#!/usr/bin/env bash
# Builds and starts a release on this machine, then checks it. Not agreed with the owner.
# usage: scripts/deploy/deploy.sh [tag]     (tag: the commit being deployed by default)
set -euo pipefail
source "$(dirname "$0")/lib.sh"

tag=${1:-$(git -C "$ROOT" rev-parse --short HEAD)}
state=$(env_value RELEASE_DIR)
state=${state:-$ROOT/var/releases}
mkdir -p "$state"
current=$(cat "$state/current" 2>/dev/null || true)

export IMAGE_TAG=$tag
echo "Building $tag"
compose build

# A copy of the data as it was, while the old release still runs.
if [ -n "$current" ]; then "$ROOT/scripts/backup/backup.sh"; fi

echo "Starting $tag"
if compose up -d --wait --remove-orphans && "$ROOT/scripts/smoke/smoke.sh"; then
  if [ "$current" != "$tag" ]; then echo "$current" >"$state/previous"; fi
  echo "$tag" >"$state/current"
  echo "Deployed $tag"
  exit 0
fi

echo "Release $tag failed" >&2
compose logs --tail 50 migrate api web worker >&2 || true
if [ -n "$current" ] && [ "$current" != "$tag" ]; then
  "$ROOT/scripts/deploy/rollback.sh" "$current"
fi
exit 1
