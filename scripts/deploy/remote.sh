#!/usr/bin/env bash
# Deploys the checked-out commit from a CI runner to the server, or returns it to a release.
# The images must be in the registry already; the server needs Docker and nothing else.
# environment: SERVER (user@host), SITE_ADDRESS, IMAGE_PREFIX (registry/account/name),
#   REGISTRY_USER and REGISTRY_TOKEN, ROLLBACK_TO (a tag, optional)
set -euo pipefail
cd "$(dirname "$0")/../.."

check() { [[ $2 =~ ^$3$ ]] || { echo "error: $1 is missing or malformed" >&2; exit 1; }; }
check SERVER "$SERVER" '[A-Za-z0-9._-]+@[A-Za-z0-9.:-]+'
check SITE_ADDRESS "$SITE_ADDRESS" '[a-z0-9.-]+'
check IMAGE_PREFIX "$IMAGE_PREFIX" '[a-z0-9.:-]+/[a-z0-9-]+/[a-z0-9._-]+'
check REGISTRY_USER "$REGISTRY_USER" '[]A-Za-z0-9[_-]+'
directory=/opt/wedding-planner

# Runs a command in the release directory, signed in to the registry. The token is read from the
# input and forgotten afterwards; the server's own Docker settings are left alone.
signed_in() {
  printf '%s' "$REGISTRY_TOKEN" | ssh "$SERVER" "set -e
    DOCKER_CONFIG=\$(mktemp -d); export DOCKER_CONFIG CI=1
    trap 'rm -rf \"\$DOCKER_CONFIG\"' EXIT
    [ ! -d ~/.docker/cli-plugins ] || ln -s ~/.docker/cli-plugins \"\$DOCKER_CONFIG/cli-plugins\"
    docker login ${IMAGE_PREFIX%%/*} -u '$REGISTRY_USER' --password-stdin >/dev/null 2>&1 ||
      { echo 'error: the registry refused the sign-in' >&2; exit 1; }
    cd $directory
    $1 </dev/null"
}

if [ -n "${ROLLBACK_TO:-}" ]; then
  check ROLLBACK_TO "$ROLLBACK_TO" '[0-9a-f]{40}'
  signed_in "scripts/deploy/rollback.sh $ROLLBACK_TO"
  exit
fi

tag=$(git rev-parse HEAD)
git archive HEAD deploy docker-compose.prod.yml docker-compose.test.yml \
  scripts/deploy scripts/smoke scripts/backup |
  ssh "$SERVER" "mkdir -p $directory && tar -x -C $directory"
signed_in "IMAGE_PREFIX=$IMAGE_PREFIX scripts/deploy/test-stand.sh $SITE_ADDRESS $tag"
