#!/usr/bin/env bash
# Run only after all four images have been pushed.
set -euo pipefail
source "$(dirname "$0")/manifest.sh"
# Only the image built on this runner may become proof, even if a tag moved after push.
config_digest() {
  local image=$1 digest=$2 manifest child
  manifest=$(docker buildx imagetools inspect --raw "$image@$digest") || return 1
  if jq -e 'has("manifests")' <<<"$manifest" >/dev/null; then
    child=$(jq -er '[.manifests[] | select(.platform.os == "linux" and .platform.architecture == "amd64")]
      | select(length == 1) | .[0].digest' <<<"$manifest") || return 1
    [[ $child =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
    manifest=$(docker buildx imagetools inspect --raw "$image@$child") || return 1
  fi
  jq -er '.config.digest' <<<"$manifest"
}

images='{}'
for service in "${services[@]}"; do
  image=$IMAGE_PREFIX-$service
  digest=$(inspect_digest "$image:$GITHUB_SHA")
  built=$(docker image inspect --format '{{.Id}}' "$image:$GITHUB_SHA")
  # Depending on the local image store the ID is the manifest or its config digest.
  [[ $built =~ ^sha256:[0-9a-f]{64}$ ]] &&
    [[ $built = "$digest" || $built = "$(config_digest "$image" "$digest")" ]] ||
    { echo "error: $service does not match the build" >&2; exit 1; }
  images=$(jq -c --arg service "$service" --arg digest "$digest" '.[$service]=$digest' <<<"$images")
done
proof=$(jq -nc --argjson images "$images" '{
  version:1, platform:"linux/amd64", repository:env.GITHUB_REPOSITORY,
  repository_id:env.GITHUB_REPOSITORY_ID, sha:env.GITHUB_SHA, run_id:env.GITHUB_RUN_ID,
  run_attempt:env.GITHUB_RUN_ATTEMPT, images:$images
}' | validate_manifest "$GITHUB_REPOSITORY" "$GITHUB_REPOSITORY_ID" "$GITHUB_SHA")
echo "manifest=$proof" >>"$GITHUB_OUTPUT"
