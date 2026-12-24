#!/usr/bin/env bash
# Builds or downloads a release, starts it on this machine, then checks it.
# usage: scripts/deploy/deploy.sh [tag]     (tag: the commit being deployed by default)
set -euo pipefail
source "$(dirname "$0")/lib.sh"

tag=${1:-$(git -C "$ROOT" rev-parse --short HEAD)}
state=$(state_dir)
mkdir -p "$state"
current=$(cat "$state/current" 2>/dev/null || true)

export IMAGE_TAG=$tag
if from_registry; then
  echo "Downloading $tag"
  compose pull --quiet
else
  echo "Building $tag"
  compose build
fi

# A copy of the data as it was, while the old release still runs.
if [ -n "$current" ]; then "$ROOT/scripts/backup/backup.sh"; fi

echo "Starting $tag"
# The proxy reads its settings only when it starts.
if compose up -d --wait --no-build --remove-orphans &&
  compose up -d --wait --no-build --no-deps --force-recreate caddy && "$ROOT/scripts/smoke/smoke.sh"; then
  if [ "$current" != "$tag" ]; then echo "$current" >"$state/previous"; fi
  echo "$tag" >"$state/current"
  echo "Deployed $tag"
  remove_old_images
  exit 0
fi

echo "Release $tag failed" >&2
if [ -n "${CI:-}" ]; then
  # The log of a CI run may be public.
  compose logs --tail 200 migrate api web worker >"$state/failed-$tag.log" 2>&1 || true
  echo "Logs are on the server: $state/failed-$tag.log" >&2
else
  compose logs --tail 50 migrate api web worker >&2 || true
fi
if [ -n "$current" ] && [ "$current" != "$tag" ]; then
  "$ROOT/scripts/deploy/rollback.sh" "$current"
fi
exit 1
