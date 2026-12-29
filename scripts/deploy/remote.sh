#!/usr/bin/env bash
# The receiver comes from main. Only the files installed on the server come from the release.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
source scripts/deploy/manifest.sh
source scripts/deploy/lib.sh --release-checks-only

check() { [[ $2 =~ ^$3$ ]] || { echo "error: $1 is missing or malformed" >&2; exit 1; }; }
check SERVER "$SERVER" '[A-Za-z0-9._][A-Za-z0-9._-]*@[A-Za-z0-9:][A-Za-z0-9.:-]*'
check SITE_ADDRESS "$SITE_ADDRESS" '[a-z0-9.-]+'
check REGISTRY_USER "$REGISTRY_USER" '[]A-Za-z0-9[_-]+'
: "${REGISTRY_TOKEN:?missing registry token}"
target=${TARGET-test}
check TARGET "$target" '(test|production)'
prefix=${IMAGE_PREFIX:-ghcr.io/${GITHUB_REPOSITORY,,}}
check IMAGE_PREFIX "$prefix" '[a-z0-9.:-]+/[a-z0-9-]+/[a-z0-9._-]+'
operation=deploy
proof=
release_data=
if [ "$target" = production ]; then
  operation=$OPERATION
  tag=$RELEASE
  check OPERATION "$operation" '(deploy|rollback)'
  check GITHUB_REPOSITORY "$GITHUB_REPOSITORY" '[A-Za-z0-9-]+/[A-Za-z0-9._-]+'
  check GITHUB_REPOSITORY_ID "$GITHUB_REPOSITORY_ID" '[1-9][0-9]*'
  [ "$prefix" = "ghcr.io/${GITHUB_REPOSITORY,,}" ] || exit 1
  if [ "$operation" = deploy ]; then
    release_data=$(validate_manifest "$GITHUB_REPOSITORY" "$GITHUB_REPOSITORY_ID" "$tag" <<<"$MANIFEST")
  fi
elif [ -n "${ROLLBACK_TO:-}" ]; then
  operation=rollback
  tag=$ROLLBACK_TO
else
  tag=$(git rev-parse HEAD)
  if [ -n "${GITHUB_ACTIONS:-}${MANIFEST:-}" ]; then
    [ "$tag" = "$GITHUB_SHA" ]
    proof=$(validate_manifest "$GITHUB_REPOSITORY" "$GITHUB_REPOSITORY_ID" "$tag" \
      "$GITHUB_RUN_ID" "$GITHUB_RUN_ATTEMPT" <<<"$MANIFEST")
    release_data=$(manifest_digests "$proof")
  fi
fi
check release "$tag" '[0-9a-f]{40}'

umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
options=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o ServerAliveInterval=30)
if [ "$target" = production ] || [ -n "${GITHUB_ACTIONS:-}${SSH_KEY:-}" ]; then
  : "${SSH_KEY:?missing SSH key}" "${SSH_KNOWN_HOSTS:?missing server host key}"
  printf '%s\n' "$SSH_KEY" >"$work/key"
  printf '%s\n' "$SSH_KNOWN_HOSTS" >"$work/known_hosts"
  options+=(-F /dev/null -i "$work/key" -o IdentitiesOnly=yes -o "UserKnownHostsFile=$work/known_hosts"
    -o GlobalKnownHostsFile=/dev/null)
fi
unset SSH_KEY SSH_KNOWN_HOSTS
if [ "$operation" = deploy ]; then
  files=(deploy/Caddyfile deploy/Caddyfile.test docker-compose.prod.yml docker-compose.test.yml
    scripts/deploy/deploy.sh scripts/deploy/lib.sh scripts/deploy/manifest.sh
    scripts/deploy/production.sh scripts/deploy/production-check.sh scripts/deploy/production-env.sh
    scripts/deploy/production-setup.sh scripts/deploy/rollback.sh scripts/deploy/setup-lib.sh
    scripts/deploy/test-stand.sh scripts/smoke/smoke.sh scripts/backup/backup.sh scripts/backup/restore.sh)
  # This script comes from main, the archive from the release: git archive refuses a path the
  # release lacks, and releases made before creem-setup.sh existed must still deploy.
  if git cat-file -e "$tag:scripts/deploy/creem-setup.sh" 2>/dev/null; then
    files+=(scripts/deploy/creem-setup.sh)
  fi
  git archive "$tag" "${files[@]}" >"$work/archive"
fi
# fd 3 carries the receiver. stdin carries data only, including the short-lived token.
{
  printf '%s\n' "$target" "$operation" "$tag" "$SITE_ADDRESS" "$prefix" "$REGISTRY_USER"
  if [ "$target" = production ]; then printf '%s\n' "$GITHUB_REPOSITORY" "$GITHUB_REPOSITORY_ID"; fi
  printf '%s\n' "$release_data" "$REGISTRY_TOKEN"
  if [ "$operation" = deploy ]; then cat "$work/archive"; fi
} | ssh "${options[@]}" -- "$SERVER" "bash /dev/fd/3 3<<'RECEIVER'
$(declare -f uses_test_stack read_pointer check_empty_project current_release validate_manifest)
$(cat scripts/deploy/receive.sh)
RECEIVER"
if [ -n "$proof" ]; then
  printf '%s\n' "$proof" >release.json
fi
