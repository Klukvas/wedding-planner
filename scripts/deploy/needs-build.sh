#!/usr/bin/env bash
# A release is built once. Building a tested commit again would move the tags of its images to
# other bytes, while the server rolls back by tag. A failed lookup fails the job, never rebuilds.
set -euo pipefail
# shellcheck source=scripts/deploy/manifest.sh
source "$(dirname "$0")/manifest.sh"
# shellcheck source=scripts/deploy/release-proof.sh
source "$(dirname "$0")/release-proof.sh"

[[ $GITHUB_SHA =~ ^[0-9a-f]{40}$ ]] || fail 'expected the full commit SHA'
[[ $GITHUB_RUN_ID =~ ^[1-9][0-9]*$ && $GITHUB_RUN_ATTEMPT =~ ^[1-9][0-9]*$ ]] ||
  fail 'expected the run and its attempt'
if find_proof "$GITHUB_SHA"; then
  echo build=false >>"$GITHUB_OUTPUT"
  link=https://github.com/$GITHUB_REPOSITORY/actions/runs/$proof_run/attempts/$proof_attempt
  printf 'Not built again: `%s` was already built and tested in [attempt %s](%s).\n' \
    "$GITHUB_SHA" "$proof_attempt" "$link" >>"$GITHUB_STEP_SUMMARY"
elif stack_passed_before "$GITHUB_RUN_ID" "$GITHUB_RUN_ATTEMPT"; then
  # Its proof is gone (deleted by hand). Nothing is built or tested, so no new proof appears.
  echo build=false >>"$GITHUB_OUTPUT"
  link=https://github.com/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/attempts/$passed_attempt
  printf 'Not built again: `%s` passed the stack test in [attempt %s](%s), but its proof is gone. This run makes no new one: the release cannot be put on the site, a rollback to it still works.\n' \
    "$GITHUB_SHA" "$passed_attempt" "$link" >>"$GITHUB_STEP_SUMMARY"
else
  echo build=true >>"$GITHUB_OUTPUT"
fi
