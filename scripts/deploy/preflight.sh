#!/usr/bin/env bash
# No environment secrets. Repeat the protection checks after the wait for approval.
set -euo pipefail
source "$(dirname "$0")/manifest.sh"
fail() { echo "error: $*" >&2; exit 1; }
mode=${1:-}
# api <right> <path> [options]: a failed read names the right of the job token it needs.
api() {
  gh api "repos/$GITHUB_REPOSITORY/$2" "${@:3}" || fail "could not read ${2%%\?*}. $(missing "$1")"
}
# The approved job hands its token to the server, so it goes without actions: read.
missing() {
  if [ "$mode" = approved ] && [ "$1" = 'actions: read' ]; then
    echo 'This job runs without actions: read on purpose: the server receives its token.' \
      'The read works only while the repository is public, or GitHub did not answer'
  else
    echo "The job token needs $1, or GitHub did not answer"
  fi
}

[[ ${GITHUB_REPOSITORY,,} == klukvas/wedding-planner && $GITHUB_EVENT_NAME == workflow_dispatch &&
  $GITHUB_REF == refs/heads/main && $GITHUB_RUN_ATTEMPT == 1 ]] || fail 'dispatch a new run from main'
[[ $OPERATION == deploy || $OPERATION == rollback ]] || fail 'unknown operation'
[[ $RELEASE =~ ^[0-9a-f]{40}$ ]] || fail 'enter a full lowercase release SHA'
# Keeps fail, api and missing above: it defines only what is not there yet.
# shellcheck source=scripts/deploy/release-proof.sh
source "$(dirname "$0")/release-proof.sh"
in_main "$RELEASE" || fail 'release is outside main'

environment=$(api 'actions: read' environments/production)
id=$(jq -er '
  select(.name == "production" and (.id | type == "number" and . > 0)
    and .deployment_branch_policy.custom_branch_policies == true
    and .deployment_branch_policy.protected_branches == false
    and any(.protection_rules[]; .type == "required_reviewers"
      and any(.reviewers[]; .type == "User" and (.reviewer.id | type == "number" and . > 0)))) | .id
' <<<"$environment") || fail 'protect production with required reviewers and custom branch rules'
branches=$(api 'actions: read' environments/production/deployment-branch-policies)
jq -e '
  .total_count == 1 and (.branch_policies | length == 1 and .[0].name == "main" and .[0].type == "branch")
' <<<"$branches" >/dev/null || fail 'only the main branch may deploy'

if [ "$mode" = approved ]; then
  [ "$id" = "$ENVIRONMENT_ID" ] || fail 'production environment changed'
  approvals=$(api 'actions: read' "actions/runs/$GITHUB_RUN_ID/approvals")
  jq -e --argjson env "$environment" '
    [$env.protection_rules[] | select(.type == "required_reviewers") |
      .reviewers[] | select(.type == "User") | .reviewer.id] as $allowed |
    any(.[]; .state == "approved" and any(.environments[]; .id == $env.id and .name == "production")
      and (.user.id as $user | $allowed | index($user) != null))
  ' <<<"$approvals" >/dev/null || fail 'no approval from a required reviewer'
  exit
fi

echo "environment_id=$id" >>"$GITHUB_OUTPUT"
printf 'Production %s: `%s`\n' "$OPERATION" "$RELEASE" >>"$GITHUB_STEP_SUMMARY"
[ "$OPERATION" = deploy ] || exit 0

find_proof "$RELEASE" ||
  fail 'no unexpired proof that a push run of Check and deploy built this commit and passed the stack test'
echo "manifest=$proof_manifest" >>"$GITHUB_OUTPUT"
{
  echo "[Tested in attempt $proof_attempt](https://github.com/$GITHUB_REPOSITORY/actions/runs/$proof_run/attempts/$proof_attempt)"
  jq -r '.images | to_entries[] | "- \(.key) `\(.value)`"' <<<"$proof_manifest"
} >>"$GITHUB_STEP_SUMMARY"
