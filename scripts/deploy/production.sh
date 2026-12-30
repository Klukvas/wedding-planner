#!/usr/bin/env bash
# Called on the server under the same lock as archive installation. Rollback uses only local proof.
set +x
set -euo pipefail
umask 077
# Until deploy.sh says it started, a failure here lets the receiver put the earlier files back.
release_marker=${RELEASE_MARKER:-}
if [ -n "$release_marker" ]; then echo ready >"$release_marker"; fi
cd "$(dirname "$0")/../.."
source scripts/deploy/lib.sh
source scripts/deploy/manifest.sh
lock_settings
operation=$1
tag=$2
address=$3
repo=$4
repo_id=$5
[[ $tag =~ ^[0-9a-f]{40}$ && ${repo,,} == klukvas/wedding-planner ]] || die 'invalid release'
scripts/deploy/production-check.sh
[ "$(env_value SITE_ADDRESS)" = "$address" ] || die 'wrong production domain'
state=$(state_dir)
current=$(current_release "$state" "$stack_target" allow-first)

saved_manifest() {
  [[ $1 =~ ^[0-9a-f]{40}$ ]] && [ -s "$state/$1.json" ] || die 'missing release manifest'
  validate_manifest "$repo" "$repo_id" "$1" <"$state/$1.json"
}

case $operation in
  rollback)
    previous=$(read_pointer "$state/previous" "$stack_target") && [ "$tag" = "$previous" ] && [ "$tag" != "$current" ] ||
      die 'rollback requires the recorded previous release'
    proof=$(saved_manifest "$tag") ;;
  deploy)
    proof=$(validate_manifest "$repo" "$repo_id" "$tag" <<<"$MANIFEST")
    if [ -e "$state/$tag.json" ]; then
      saved=$(saved_manifest "$tag")
      jq -e --argjson old "$saved" '.images == $old.images' <<<"$proof" >/dev/null ||
        die 'this release already has different images'
    fi ;;
  *) die 'unknown operation' ;;
esac

# Recovery needs the old images even if the registry goes away during the switch.
if [ -n "$current" ]; then
  running=$(saved_manifest "$current")
  local_images "$current" "$(manifest_digests "$running")" cached
fi
RELEASE_DIGESTS=$(manifest_digests "$proof")
local_images "$tag" "$RELEASE_DIGESTS" pull
export VERIFIED_RELEASE=1 CI=1
if [ "$operation" = rollback ]; then
  exec scripts/deploy/rollback.sh "$tag"
fi

# Compose must not pull application tags, even on an empty server.
IMAGE_TAG=$tag compose pull --quiet postgres redis caddy
mkdir -p "$state"
trap 'rm -f "$state/$tag.json.new"' EXIT
printf '%s\n' "$proof" >"$state/$tag.json.new"
export RELEASE_DIGESTS
RELEASE_MARKER=$release_marker scripts/deploy/deploy.sh "$tag"
if [ -z "$current" ]; then
  scripts/backup/backup.sh --installing "$tag" >"$state/first-backup.log" 2>&1 ||
    die 'the release is live but its first backup failed. Check first-backup.log and retry backup.sh'
  echo 'First production backup completed'
fi
