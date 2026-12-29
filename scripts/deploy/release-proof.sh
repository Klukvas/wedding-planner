# shellcheck shell=bash
# Finds the proof that a commit of main was built and passed the stack test. Source it after
# manifest.sh, do not run it. Runs on GitHub runners only: never shipped to a server.
#
# A failed read ends the script, even inside `if`: "no proof" must only mean that GitHub said so.
# Call the functions directly, never inside $(...) or a pipe, where that exit would be lost.

declare -F fail >/dev/null || fail() { echo "error: $*" >&2; exit 1; }
declare -F missing >/dev/null || missing() { echo "The job token needs $1, or GitHub did not answer"; }
# api <right> <path> [options]: a failed read names the right of the job token it needs.
declare -F api >/dev/null || api() {
  gh api "repos/$GITHUB_REPOSITORY/$2" "${@:3}" || fail "could not read ${2%%\?*}. $(missing "$1")"
}

# in_main <sha>: the commit is on main, the head of main included.
in_main() {
  local compare
  compare=$(api 'contents: read' "compare/$1...main") || exit 1
  jq -e --arg sha "$1" '
    .base_commit.sha == $sha and (.status == "ahead" or .status == "identical")
  ' <<<"$compare" >/dev/null
}

# runs_of <sha> <events as a JSON list> [query]: ids of the deploy.yml runs of this commit on main
# of this repository, newest first. Prints nothing when there are none.
runs_of() {
  local runs
  runs=$(api 'actions: read' "actions/workflows/deploy.yml/runs?branch=main&head_sha=$1${3:-}&per_page=100" \
    --paginate --slurp) || exit 1
  jq -r --arg sha "$1" --arg repo "$GITHUB_REPOSITORY_ID" --argjson events "$2" '
    [.[].workflow_runs[] | select(.head_sha == $sha and .head_branch == "main"
      and (.repository.id | tostring) == $repo and (.head_repository.id | tostring) == $repo
      and .path == ".github/workflows/deploy.yml" and (.event as $event | $events | index($event)))
      | .id | tostring | select(test("^[1-9][0-9]*$"))] | unique_by(tonumber) | reverse | .[]
  ' <<<"$runs" || fail 'unexpected answer about the runs of deploy.yml'
}

# find_proof <sha>: sets proof_run, proof_attempt and proof_manifest (compact, validated) from the
# newest attempt of a push run that concluded with success and whose stack job uploaded the proof.
# Returns 1 when there is none. The run's latest state does not count: a later failed attempt
# leaves an earlier proven one valid.
find_proof() {
  local sha=$1 run runs artifacts candidates attempt artifact data jobs archive manifest
  proof_run='' proof_attempt='' proof_manifest=''
  runs=$(runs_of "$sha" '["push"]' '&event=push') || exit 1
  archive=$(mktemp) || exit 1
  while read -r run; do
    [ -n "$run" ] || continue
    artifacts=$(api 'actions: read' "actions/runs/$run/artifacts?per_page=100" --paginate --slurp) || exit 1
    # Exactly one unexpired artifact per name, of this run. The highest attempt first.
    candidates=$(jq -r --arg prefix "release-$sha-$run-" --arg run "$run" '
      [.[].artifacts[] | select(.name | startswith($prefix))] | group_by(.name)[]
      | select(length == 1) | .[0]
      | select(.expired == false and (.workflow_run.id | tostring) == $run
        and (.id | tostring | test("^[1-9][0-9]*$")))
      | (.name | ltrimstr($prefix)) as $attempt | select($attempt | test("^[1-9][0-9]*$"))
      | "\($attempt) \(.id)"' <<<"$artifacts" | sort -rn) ||
      fail 'unexpected answer about the artifacts of a run'
    while read -r attempt artifact; do
      [ -n "$attempt" ] || continue
      data=$(api 'actions: read' "actions/runs/$run/attempts/$attempt") || exit 1
      jq -e --arg run "$run" --arg sha "$sha" --arg attempt "$attempt" '
        (.id | tostring) == $run and .head_sha == $sha and (.run_attempt | tostring) == $attempt
          and .conclusion == "success"
      ' <<<"$data" >/dev/null || continue
      jobs=$(api 'actions: read' "actions/runs/$run/attempts/$attempt/jobs?per_page=100" \
        --paginate --slurp) || exit 1
      jq -e --arg run "$run" --arg attempt "$attempt" '
        any(.[].jobs[]; .name == "stack" and (.run_id | tostring) == $run
          and ((.run_attempt // $attempt) | tostring) == $attempt
          and .status == "completed" and .conclusion == "success")
      ' <<<"$jobs" >/dev/null || continue
      api 'actions: read' "actions/artifacts/$artifact/zip" >"$archive" || exit 1
      [ "$(unzip -Z1 "$archive" 2>/dev/null)" = release.json ] || fail 'unexpected proof archive'
      manifest=$(unzip -p "$archive" release.json |
        validate_manifest "$GITHUB_REPOSITORY" "$GITHUB_REPOSITORY_ID" "$sha" "$run") ||
        fail "the proof of attempt $attempt does not match its run"
      # A re-run of the stack job alone proves the images an earlier attempt built.
      jq -e --argjson attempt "$attempt" '(.run_attempt | tonumber) <= $attempt' <<<"$manifest" \
        >/dev/null || fail "the proof of attempt $attempt names a later attempt"
      rm -f "$archive"
      proof_run=$run proof_attempt=$attempt proof_manifest=$manifest
      return 0
    done <<<"$candidates"
  done <<<"$runs"
  rm -f "$archive"
  return 1
}

# stack_passed_before <run> <attempt>: sets passed_attempt to an attempt of this run before <attempt>
# whose stack job passed, or returns 1. Its artifact may have been deleted by hand: the tags of
# its images still name the bytes that passed. The jobs listing names a job that a later attempt
# did not run again under that later attempt too, so a stack job listed under an earlier attempt
# passed in that attempt or before it.
stack_passed_before() {
  local jobs
  passed_attempt=
  [ "$2" -gt 1 ] || return 1
  jobs=$(api 'actions: read' "actions/runs/$1/jobs?filter=all&per_page=100" --paginate --slurp) || exit 1
  passed_attempt=$(jq -r --arg run "$1" --argjson before "$2" '
    [.[].jobs[] | select(.name == "stack" and (.run_id | tostring) == $run
      and .status == "completed" and .conclusion == "success")
      | .run_attempt | select(type == "number" and . >= 1 and . < $before)] | max // empty
  ' <<<"$jobs") || fail 'unexpected answer about the jobs of a run'
  [ -n "$passed_attempt" ]
}

# legacy_release <run> <sha> <attempts>: whether the old workflow put the images that the tag of
# this commit names now on the site. Goes through the attempts in order. An attempt counts when its
# images and deploy jobs both passed. An attempt that ran images again without a deploy that
# passed undoes that: even a failed images job may have pushed some of the four tags, to bytes
# that never ran on the site. A job that the attempt did not run again is listed under it too, with
# its old result: it ran in that attempt only if it started after the attempt did.
legacy_release() {
  local run=$1 sha=$2 attempt data started jobs state counted=
  for attempt in $3; do
    data=$(api 'actions: read' "actions/runs/$run/attempts/$attempt") || exit 1
    started=$(jq -er --arg run "$run" --arg sha "$sha" --arg attempt "$attempt" '
      select((.id | tostring) == $run and .head_sha == $sha and (.run_attempt | tostring) == $attempt)
      | .run_started_at | select(type == "string" and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$"))
    ' <<<"$data") || fail "unexpected answer about attempt $attempt of run $run"
    jobs=$(api 'actions: read' "actions/runs/$run/attempts/$attempt/jobs?per_page=100" \
      --paginate --slurp) || exit 1
    state=$(jq -r --arg run "$run" --arg attempt "$attempt" --arg started "$started" '
      def passed: . != null and .status == "completed" and .conclusion == "success";
      [.[].jobs[] | select((.run_id | tostring) == $run
        and ((.run_attempt // ($attempt | tonumber)) | tostring) == $attempt)] as $jobs
      | ($jobs | map(select(.name == "images")) | .[0]) as $images
      | ($jobs | map(select(.name == "deploy")) | .[0]) as $deploy
      | if ($images | passed) and ($deploy | passed) then "deployed"
        elif $images != null and $images.conclusion != "skipped"
          and ($images.started_at // $started) >= $started then "rebuilt"
        else "same" end
    ' <<<"$jobs") || fail "unexpected answer about the jobs of attempt $attempt of run $run"
    case $state in
      deployed) counted=1 ;;
      rebuilt) counted= ;;
    esac
  done
  [ -n "$counted" ]
}

# was_released <sha>: a deploy.yml run on main built this commit (job images) and either passed the
# stack test (stack) in an attempt that concluded with success, or, before manual releases, put it
# on the server (deploy, see legacy_release). Only such an attempt counts for stack: an attempt that
# failed or was cancelled leaves no proof, so a later attempt builds again and the tag may name
# other bytes; after a stack test that passed nothing is built again (needs-build.sh). A rollback
# needs no manifest, so an expired or deleted proof does not matter here. A manual run of today's
# workflow never counts: its images and stack jobs are skipped, and the commit it puts on the site
# is not its own. One of the old workflow built main and deployed it. Sets released_run.
#
# GitHub lists a job whose `if:` was false as completed and skipped, so every run of today's
# workflow lists a deploy job and a stack job. Only a run without any stack job is one of the old
# workflow. A run of today's workflow still under way may not list stack yet: the old rule then
# refuses it, as no run of today's workflow passes both images and deploy.
was_released() {
  local sha=$1 run runs jobs attempts attempt data
  released_run=
  runs=$(runs_of "$sha" '["push","workflow_dispatch"]') || exit 1
  while read -r run; do
    [ -n "$run" ] || continue
    jobs=$(api 'actions: read' "actions/runs/$run/jobs?filter=all&per_page=100" --paginate --slurp) || exit 1
    # "legacy" and every attempt in order for a run without a stack job, else the attempts whose
    # stack job passed, newest first.
    attempts=$(jq -r --arg run "$run" '
      [.[].jobs[] | select((.run_id | tostring) == $run)] as $all
      | ($all | map(select(.status == "completed" and .conclusion == "success"))) as $done
      | if ($done | map(.name) | index("images")) == null then empty
        elif ($all | map(.name) | index("stack")) == null then
          "legacy " + ($all | map(.run_attempt) | unique | map(tostring)
            | map(select(test("^[1-9][0-9]*$"))) | join(" "))
        else $done[] | select(.name == "stack") | .run_attempt | tostring
          | select(test("^[1-9][0-9]*$")) end
    ' <<<"$jobs" | sort -rnu) || fail 'unexpected answer about the jobs of a run'
    while read -r attempt; do
      [ -n "$attempt" ] || continue
      if [[ $attempt == legacy* ]]; then
        legacy_release "$run" "$sha" "${attempt#legacy}" || continue
      else
        data=$(api 'actions: read' "actions/runs/$run/attempts/$attempt") || exit 1
        jq -e --arg run "$run" --arg sha "$sha" --arg attempt "$attempt" '
          (.id | tostring) == $run and .head_sha == $sha and (.run_attempt | tostring) == $attempt
            and .status == "completed" and .conclusion == "success"
        ' <<<"$data" >/dev/null || continue
      fi
      released_run=$run
      return 0
    done <<<"$attempts"
  done <<<"$runs"
  return 1
}
