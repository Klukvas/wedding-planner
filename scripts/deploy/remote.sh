#!/usr/bin/env bash
# Deploys the checked-out commit from a CI runner to the server, or returns it to a release.
# The images must be in the registry already; the server needs Docker and nothing else.
# environment: SERVER (user@host), SITE_ADDRESS, IMAGE_PREFIX, ROLLBACK_TO (a tag, optional)
set -euo pipefail
cd "$(dirname "$0")/../.."

check() { [[ $2 =~ ^$3$ ]] || { echo "error: $1 is missing or malformed" >&2; exit 1; }; }
check SERVER "$SERVER" '[A-Za-z0-9._-]+@[A-Za-z0-9.:-]+'
check SITE_ADDRESS "$SITE_ADDRESS" '[a-z0-9.-]+'
check IMAGE_PREFIX "$IMAGE_PREFIX" '[a-z0-9]+/[a-z0-9-]+'
directory=/opt/wedding-planner

if [ -n "${ROLLBACK_TO:-}" ]; then
  check ROLLBACK_TO "$ROLLBACK_TO" '[0-9a-f]{40}'
  ssh "$SERVER" "cd $directory && CI=1 scripts/deploy/rollback.sh $ROLLBACK_TO"
  exit
fi

tag=$(git rev-parse HEAD)
git archive HEAD deploy docker-compose.prod.yml docker-compose.test.yml \
  scripts/deploy scripts/smoke scripts/backup |
  ssh "$SERVER" "mkdir -p $directory && tar -x -C $directory"
ssh "$SERVER" "cd $directory && CI=1 IMAGE_PREFIX=$IMAGE_PREFIX scripts/deploy/test-stand.sh $SITE_ADDRESS $tag"
