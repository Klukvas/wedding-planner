#!/usr/bin/env bash
# Builds or downloads a release, starts it on this machine, then checks it.
# usage: scripts/deploy/deploy.sh [tag]     (tag: the commit being deployed by default)
set -euo pipefail
# The receiver puts the earlier release files back while this says ready, never once it says started.
# Read before lib.sh, which drops the variable in production.
release_marker=${RELEASE_MARKER:-}
if [ -n "$release_marker" ]; then echo ready >"$release_marker"; fi
source "$(dirname "$0")/lib.sh"
require_release_entry
lock_settings

tag=${1:-$(git -C "$ROOT" rev-parse --short HEAD)}
state=$(state_dir)
current=$(current_release "$state" "$stack_target" allow-first)
mkdir -p "$state"

export IMAGE_TAG=$tag
pull=
if [ "$stack_target" = production ]; then
  require_images "$tag" api web worker migrate
  pull=never
elif [ -n "${RELEASE_DIGESTS:-}" ]; then
  local_images "$tag" "$RELEASE_DIGESTS" pull
  compose pull --quiet postgres redis caddy mailpit
  pull=never
elif from_registry; then
  echo "Downloading $tag"
  compose pull --quiet
else
  echo "Building $tag"
  compose build
fi
# Caddy is recreated with these settings below. A host that refuses them stops the release here,
# before the backup, the migrations and the rollback path.
check_proxy_settings "$tag" ||
  die 'the running release was not touched. Use a server that allows this setting (README, Production) or release without it.'

# A copy of the data as it was, while the old release still runs.
if [ -n "$current" ]; then "$ROOT/scripts/backup/backup.sh" --installing "$tag"; fi

verify() {
  [ -n "${RELEASE_DIGESTS:-}" ] || return 0
  local digests
  read -ra digests <<<"$RELEASE_DIGESTS"
  check_containers "${digests[@]}"
}

publishing=no
failed() {
  begin_recovery "$state" "$tag"
  if [ -z "$current" ]; then
    compose stop caddy web api worker || recovery_failed "$state" "$tag"
    if [ "$publishing" = yes ]; then
      discard_first_release "$state" "$tag" || recovery_failed "$state" "$tag"
    fi
  elif [ "$stack_target" = production ]; then
    "$ROOT/scripts/deploy/rollback.sh" "$current" recover || recovery_failed "$state" "$tag"
  elif [ "$current" != "$tag" ]; then
    "$ROOT/scripts/deploy/rollback.sh" "$current"
  fi
  exit 1
}

# Nothing that runs has changed so far. From here on the files of this release stay.
if [ -n "$release_marker" ]; then echo started >"$release_marker"; fi
if [ -z "$current" ] || [ "$stack_target" = production ]; then
  trap failed EXIT
  trap 'exit 1' HUP INT TERM PIPE
fi
echo "Starting $tag"
# The proxy reads its settings only when it starts.
if compose up -d --wait --no-build ${pull:+--pull "$pull"} --remove-orphans &&
  compose up -d --wait --no-build ${pull:+--pull "$pull"} --no-deps --force-recreate caddy &&
  verify && "$ROOT/scripts/smoke/smoke.sh"; then
  publishing=yes
  # A saved manifest is evidence of a past release, even if current is lost.
  if [ "$stack_target" = production ]; then
    mv "$state/$tag.json.new" "$state/$tag.json" || failed
  fi
  record_release "$state" "$current" "$tag" || failed
  trap - EXIT HUP INT TERM PIPE
  echo "Deployed $tag"
  remove_old_images
  exit 0
fi
failed
