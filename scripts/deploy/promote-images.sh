#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/manifest.sh"
proof=$(validate_manifest "$GITHUB_REPOSITORY" "$GITHUB_REPOSITORY_ID" "$RELEASE" <<<"$MANIFEST")
prefix=ghcr.io/${GITHUB_REPOSITORY,,}
error=$(mktemp)
trap 'rm -f "$error"' EXIT

for service in "${services[@]}"; do
  digest=$(jq -r --arg service "$service" '.images[$service]' <<<"$proof")
  source_image=$prefix-$service@$digest
  destination=$prefix-production-$service:$RELEASE
  if existing=$(inspect_digest "$destination" 2>"$error"); then
    [ "$existing" = "$digest" ] || { echo "error: $service production tag changed" >&2; exit 1; }
    continue
  fi
  # An auth or network failure is not evidence that the tag is free.
  grep -Eiq 'manifest unknown|name unknown|MANIFEST_UNKNOWN|NAME_UNKNOWN' "$error" ||
    { echo "error: cannot check the $service production tag" >&2; exit 1; }
  [ "$(inspect_digest "$prefix-$service:$RELEASE")" = "$digest" ] ||
    { echo "error: $service release tag is missing or changed" >&2; exit 1; }
  skopeo copy --all --preserve-digests "docker://$source_image" "docker://$destination"
  [ "$(inspect_digest "$destination")" = "$digest" ] ||
    { echo "error: $service copy did not match" >&2; exit 1; }
done
