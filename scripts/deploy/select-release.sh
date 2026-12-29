#!/usr/bin/env bash
# Chooses what a manual run of deploy.yml puts on the site. No secrets: the deploy job after it
# holds them. remote.sh checks the run again before SSH.
set -euo pipefail
# shellcheck source=scripts/deploy/manifest.sh
source "$(dirname "$0")/manifest.sh"
# shellcheck source=scripts/deploy/release-proof.sh
source "$(dirname "$0")/release-proof.sh"

# A re-run would repeat an old choice: it could put an old release back over a newer one.
[[ $GITHUB_EVENT_NAME == workflow_dispatch && $GITHUB_REF == refs/heads/main &&
  $GITHUB_RUN_ATTEMPT == 1 ]] || fail 'start a new run from main with Run workflow'
release=${RELEASE:-}
rollback=${ROLLBACK_TO:-}
if [ -n "$release" ] && [ -n "$rollback" ]; then fail 'fill in only one of release and rollback_to'; fi
sha=$release$rollback
[ -n "$sha" ] || fail 'enter the full SHA of a tested release in release, or of an earlier one in rollback_to'
[[ $sha =~ ^[0-9a-f]{40}$ ]] || fail 'enter a full lowercase commit SHA (40 characters)'
in_main "$sha" || fail "$sha is not a commit of main"

if [ -n "$release" ]; then
  find_proof "$sha" ||
    fail "$sha has no unexpired proof. Choose a commit whose push run passed the stack test"
  echo "manifest=$proof_manifest" >>"$GITHUB_OUTPUT"
  link=https://github.com/$GITHUB_REPOSITORY/actions/runs/$proof_run/attempts/$proof_attempt
  printf 'Deploy `%s`, tested in [attempt %s](%s)\n' "$sha" "$proof_attempt" "$link" >>"$GITHUB_STEP_SUMMARY"
else
  # A rollback takes no manifest: a release tested once stays one after its proof expired.
  was_released "$sha" ||
    fail "$sha was never released: no run of main built it and passed the stack test or put it on the site"
  link=https://github.com/$GITHUB_REPOSITORY/actions/runs/$released_run
  printf 'Roll back to `%s`, built in [run %s](%s)\n' "$sha" "$released_run" "$link" >>"$GITHUB_STEP_SUMMARY"
fi
