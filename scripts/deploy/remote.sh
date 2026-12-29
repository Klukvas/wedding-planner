#!/usr/bin/env bash
# The receiver comes from main. Only the files installed on the server come from the release.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
source scripts/deploy/manifest.sh
source scripts/deploy/lib.sh --release-checks-only

fail() { echo "error: $*" >&2; exit 1; }
check() { [[ $2 =~ ^$3$ ]] || fail "$1 is missing or malformed"; }
check SERVER "$SERVER" '[A-Za-z0-9._][A-Za-z0-9._-]*@[A-Za-z0-9:][A-Za-z0-9.:-]*'
check SITE_ADDRESS "$SITE_ADDRESS" '[a-z0-9.-]+'
check REGISTRY_USER "$REGISTRY_USER" '[]A-Za-z0-9[_-]+'
: "${REGISTRY_TOKEN:?missing registry token}"
target=${TARGET-test}
check TARGET "$target" '(test|production)'
# Image names are lower case, the account name is not.
registry=ghcr.io/$(tr '[:upper:]' '[:lower:]' <<<"${GITHUB_REPOSITORY:-}")
prefix=${IMAGE_PREFIX:-$registry}
check IMAGE_PREFIX "$prefix" '[a-z0-9.:-]+/[a-z0-9-]+/[a-z0-9._-]+'
operation=deploy
release_data=
by_hand_rollback=
if [ "$target" = production ]; then
  operation=$OPERATION
  tag=$RELEASE
  check OPERATION "$operation" '(deploy|rollback)'
  check GITHUB_REPOSITORY "$GITHUB_REPOSITORY" '[A-Za-z0-9-]+/[A-Za-z0-9._-]+'
  check GITHUB_REPOSITORY_ID "$GITHUB_REPOSITORY_ID" '[1-9][0-9]*'
  [ "$prefix" = "$registry" ] || exit 1
  if [ "$operation" = deploy ]; then
    release_data=$(validate_manifest "$GITHUB_REPOSITORY" "$GITHUB_REPOSITORY_ID" "$tag" <<<"$MANIFEST")
  fi
elif [ -n "${GITHUB_ACTIONS:-}" ]; then
  # Select checked the run already. Repeat it here: "Re-run failed jobs" of an old manual run
  # would skip select and put an old choice on the site.
  [[ ${GITHUB_EVENT_NAME:-} == workflow_dispatch && ${GITHUB_REF:-} == refs/heads/main &&
    ${GITHUB_RUN_ATTEMPT:-} == 1 ]] || fail 'start a new run from main with Run workflow'
  if [ -n "${RELEASE:-}" ] && [ -z "${ROLLBACK_TO:-}" ]; then
    tag=$RELEASE
    check RELEASE "$tag" '[0-9a-f]{40}'
    # Built by a push run, not by this one.
    proof=$(validate_manifest "$GITHUB_REPOSITORY" "$GITHUB_REPOSITORY_ID" "$tag" <<<"$MANIFEST")
    release_data=$(manifest_digests "$proof")
  elif [ -z "${RELEASE:-}" ] && [ -n "${ROLLBACK_TO:-}" ]; then
    operation=rollback
    tag=$ROLLBACK_TO
  else
    fail 'give exactly one of RELEASE and ROLLBACK_TO'
  fi
elif [ -n "${ROLLBACK_TO:-}" ]; then
  operation=rollback
  tag=$ROLLBACK_TO
else
  # By hand: the checked out commit, its images by tag.
  [ -z "${RELEASE:-}${MANIFEST:-}" ] || fail 'by hand, check out the release: RELEASE and MANIFEST are for the workflow'
  tag=$(git rev-parse HEAD)
fi
check release "$tag" '[0-9a-f]{40}'
# The releases that may be running now: the server refuses to go another way. A deploy only goes
# forward (or repeats the release), a rollback only back or to the running release itself: after a
# failed deploy whose recovery failed too, that restarts a release that has no proof. A rollback
# allows the commits newer than the target and the target: everything in main above its parents.
# HEAD is main in the workflow. By hand the old release may be the one checked out: take origin/main.
if [ "$operation" = deploy ]; then
  range=("$tag")
else
  main=HEAD
  if [ "$target" = test ] && [ -z "${GITHUB_ACTIONS:-}" ]; then
    by_hand_rollback=1
    main=$(git rev-parse --verify --quiet 'origin/main^{commit}') ||
      fail 'origin/main is missing: run git fetch origin main, a rollback by hand lists the releases from it'
  fi
  range=("$main" "^$tag^@")
fi
allowed=$(git rev-list "${range[@]}" | paste -sd ' ' -) ||
  fail "cannot read the history of $tag: check out main with its full history"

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
status=0
{
  printf '%s\n' "$target" "$operation" "$tag" "$SITE_ADDRESS" "$prefix" "$REGISTRY_USER"
  if [ "$target" = production ]; then printf '%s\n' "$GITHUB_REPOSITORY" "$GITHUB_REPOSITORY_ID"; fi
  printf '%s\n' "$release_data" "$allowed" "$REGISTRY_TOKEN"
  if [ "$operation" = deploy ]; then cat "$work/archive"; fi
} | ssh "${options[@]}" -- "$SERVER" "bash /dev/fd/3 3<<'RECEIVER'
$(declare -f uses_test_stack read_pointer check_empty_project current_release validate_manifest)
$(cat scripts/deploy/receive.sh)
RECEIVER" || status=$?
# The list of allowed releases came from the local origin/main, which may be older than the site.
if [ "$status" != 0 ] && [ -n "$by_hand_rollback" ]; then
  echo 'If the server named a running release newer than your origin/main, run git fetch origin main and retry.' >&2
fi
exit "$status"
