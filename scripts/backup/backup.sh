#!/usr/bin/env bash
# Keep the dump and deletion journal for 30 days, the newest pair longer if no newer one was made.
# Production also requires an off-site copy.
# Output may reach a public release log: it says what happened, never where.
set +x
set -euo pipefail
umask 077
source "$(dirname "$0")/../deploy/lib.sh"
lock_production

directory=
keep=30
# The bucket's lifecycle rule removes copies after 29 days at most. It runs at midnight UTC and
# may be a day late; later than this it is not working.
overdue=32
# The shortest and the longest compliance lock that production-setup.sh accepts.
lock_days=27
lock_most=29
# Set when the backup succeeded but something needs a look: the monitoring address hears /fail.
warned=
# Name the backup only after the lock, in the order journals are exported.
stamp=$(date -u +%Y%m%dT%H%M%SZ.%N)

# The stamp of the newest dump that has its journal, or nothing.
newest_copy() {
  local file stamp newest=
  for file in "$directory"/journal-*.jsonl; do
    stamp=${file##*/journal-}
    stamp=${stamp%.jsonl}
    [[ $stamp =~ ^[0-9]{8}T[0-9]{6}Z[.0-9]*$ ]] && [ -f "$file" ] || continue
    [ -f "$directory/db-$stamp.dump.enc" ] || [ -f "$directory/db-$stamp.dump" ] || continue
    if [[ $stamp > $newest ]]; then newest=$stamp; fi
  done
  printf '%s' "$newest"
}

# Runs on every exit, so that failing backups do not keep personal data past 30 days. The newest
# dump with its journal stays even when older: after a run of failures it is the only way back.
# A copied file keeps its name but not its time: the name says when the data was taken.
remove_old_copies() {
  local cutoff file name kept failed=0 dated
  cutoff=$(date -u -d "$keep days ago" +%Y%m%dT%H%M%SZ) || return 1
  kept=$(newest_copy)
  for file in "$directory"/{db,journal,before-restore}-*; do
    name=${file##*/}
    [ -f "$file" ] && [[ $name =~ ^(db|journal|before-restore)-([0-9]{8}T[0-9]{6}Z) ]] || continue
    case $name in "db-$kept.dump" | "db-$kept.dump.enc" | "journal-$kept.jsonl") continue ;; esac
    if [[ ${BASH_REMATCH[2]} < $cutoff ]]; then rm -f "$file" || failed=1; fi
  done
  # Only names without a date fall back to the file time; the loop above has the dated ones.
  dated='[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z*'
  find "$directory" -maxdepth 1 -type f \
    \( -name 'db-*' -o -name 'journal-*' -o -name 'before-restore-*' \) \
    ! -name "db-$dated" ! -name "journal-$dated" ! -name "before-restore-$dated" \
    -mtime +"$keep" -delete || failed=1
  return "$failed"
}

# Told of every outcome, so that a failing or silent backup does not go unnoticed.
monitor=$(env_value BACKUP_PING_URL)
complete=no
finish() {
  local status=$? suffix=
  # Another signal must not cut the clean-up or the report short, nor may a failing step of them.
  set +e
  trap '' INT TERM HUP PIPE
  if [ -n "$directory" ]; then
    rm -f "$directory"/*"$stamp"*.partial
    remove_runs
    if [ -d "$directory" ] && ! remove_old_copies; then
      warned=yes
      echo 'warning: old local copies could not be removed. Check the backup directory' >&2
    fi
  fi
  [ -n "$monitor" ] || return 0
  # The exit trap also runs when the static check rejects the monitoring URL.
  if ! [[ $monitor =~ ^https?://[a-zA-Z0-9._:/@+=,%\&~-]+$ ]]; then
    echo "warning: skipped invalid BACKUP_PING_URL" >&2
    return 0
  fi
  # Success is only a run that got to its end.
  [ "$status" = 0 ] && [ "$complete" = yes ] && [ -z "$warned" ] || suffix=/fail
  printf 'url = "%s"\n' "$monitor$suffix" |
    curl -q --config - --fail --silent --max-time 20 --retry 3 -o /dev/null >/dev/null 2>&1 ||
    echo "warning: the monitoring address did not answer" >&2
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
trap 'exit 141' PIPE
# Only deploy.sh names the release it is installing. A plain run, by hand or by cron, has none.
installing=
if [ "${1:-}" = --installing ]; then
  installing=${2:-}
  [[ $installing =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ ]] || die "--installing needs a release tag"
fi
if [ "$stack_target" = production ]; then
  "$ROOT/scripts/deploy/production-check.sh"
fi
directory=$(backup_dir)
use_release worker
mkdir -p "$directory"
require_key_file
bucket=$(env_value BACKUP_S3_BUCKET)
if [ -n "$bucket" ] && [ -z "$(env_value BACKUP_KEY_FILE)" ]; then
  die "BACKUP_KEY_FILE is required with BACKUP_S3_BUCKET: no plain dump leaves this server"
fi

remove_unfinished_dumps
dump=$(dump_database "$directory/db-$stamp.dump")

journal="$directory/journal-$stamp.jsonl"
notes="$directory/journal-$stamp.log.partial"
# export_journal <tag>: succeeds only when the worker of that release brought the journal up to date.
export_journal() {
  IMAGE_TAG=$1 run_once worker node apps/api/dist/modules/privacy/journal.cli.js export \
    >"$journal.partial" 2>"$notes" && ! grep -q '^Not synced' "$notes"
}
# The running release goes first: a newer worker may not fit a database it has not migrated yet.
# After a rollback past a new kind of deletion, only the newer one can read the journal.
if ! export_journal "$IMAGE_TAG"; then
  [ -n "$installing" ] && [ "$installing" != "$IMAGE_TAG" ] ||
    die "the deletion journal could not be synced. Check storage and retry the backup"
  require_images "$installing" worker
  export_journal "$installing" ||
    die "neither the running release nor the one being installed could sync the deletion journal. Check storage and retry"
  echo "The release being installed exported the deletion journal"
fi
rm -f "$notes"
# restore.sh takes the newest journal: a half-written one must never be it.
mv "$journal.partial" "$journal"
echo "Written ${dump##*/} and ${journal##*/}"

if [ -n "$bucket" ]; then
  access_id=$(env_value BACKUP_S3_ACCESS_KEY_ID)
  access_secret=$(env_value BACKUP_S3_SECRET_ACCESS_KEY)
  region=$(env_value BACKUP_S3_REGION)
  endpoint=$(env_value BACKUP_S3_ENDPOINT)
  network=$(env_value BACKUP_DOCKER_NETWORK)

  aws() {
    AWS_ACCESS_KEY_ID=$access_id AWS_SECRET_ACCESS_KEY=$access_secret AWS_DEFAULT_REGION=${region:-us-east-1} \
      docker run --rm --network "${network:-bridge}" -v "$directory:/backup:ro" \
      -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_DEFAULT_REGION \
      amazon/aws-cli:2.31.11 ${endpoint:+--endpoint-url "$endpoint"} "$@" 2>/dev/null </dev/null
  }
  upload() {
    aws s3 cp --only-show-errors "/backup/$1" "s3://$bucket/" >/dev/null ||
      die "backup upload failed. Check BACKUP_S3_BUCKET and its permissions"
  }

  # A lock that was lifted or shortened lets a key on this server destroy the stored copies;
  # a longer one keeps them past the promised 30 days.
  check_lock() {
    local answer enabled mode days
    answer=$(aws s3api get-object-lock-configuration --bucket "$bucket" --output text \
      --query 'ObjectLockConfiguration.[ObjectLockEnabled,Rule.DefaultRetention.Mode,Rule.DefaultRetention.Days]') ||
      answer=
    read -r enabled mode days <<<"$answer" || true
    if [ "$enabled" = Enabled ] && [ "$mode" = COMPLIANCE ] && [[ $days =~ ^[0-9]{1,6}$ ]] &&
      [ "$days" -ge "$lock_days" ] && [ "$days" -le "$lock_most" ]; then
      return 0
    fi
    warned=yes
    echo "warning: the off-site copies are not locked in compliance mode for $lock_days to $lock_most days. Check the Object Lock of the backup bucket" >&2
  }

  # Nothing here deletes in the bucket. A late copy only warns: the backup itself succeeded.
  check_offsite() {
    local listed line cutoff
    check_lock
    cutoff=$(date -u -d "$overdue days ago" +%s)
    if ! listed=$(aws s3api list-object-versions --bucket "$bucket" --output text \
      --query 'Versions[].[LastModified]'); then
      warned=yes
      echo 'warning: the off-site copies could not be listed. Check BACKUP_S3_BUCKET' >&2
      return 0
    fi
    while IFS= read -r line; do
      [[ -n $line && $line != None ]] || continue
      line=$(date -u -d "$line" +%s 2>/dev/null) || line=0
      if [ "$line" -lt "$cutoff" ]; then
        warned=yes
        echo "warning: off-site copies older than $overdue days remain. Check the lifecycle rule of the backup bucket" >&2
        return 0
      fi
    done <<<"$listed"
  }

  upload "${dump##*/}"
  upload "${journal##*/}"
  echo 'Uploaded the dump and the journal off-site'
  check_offsite
fi

# The backup is complete: a signal from here on changes nothing.
trap '' INT TERM HUP PIPE
complete=yes
