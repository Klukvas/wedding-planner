#!/usr/bin/env bash
# Keep the dump and deletion journal for 30 days, the newest pair longer if no newer one was made.
# Production also requires an off-site copy.
# Output may reach a public release log: it says what happened, never where.
set +x
set -euo pipefail
umask 077
source "$(dirname "$0")/../deploy/lib.sh"
# The same rules for the bucket as setup.
source "$(dirname "$0")/../deploy/setup-lib.sh"
lock_production

directory=
keep=30
# The bucket's lifecycle rule removes copies in under 30 days: 27 and then 1, each rounded up to
# the next midnight UTC. A late storage adds a day or two; later than this it is not working.
overdue=32
# Set when the backup succeeded but something needs a look: the monitoring address hears /fail.
warned=
# A failed write of the warning must not fail the backup.
warn() {
  warned=yes
  echo "warning: $*" >&2 || true
}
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
  # Removed with the other unfinished files of this run. Never shown: it can name the bucket.
  errors="$directory/aws-$stamp.log.partial"

  aws() {
    AWS_ACCESS_KEY_ID=$access_id AWS_SECRET_ACCESS_KEY=$access_secret AWS_DEFAULT_REGION=${region:-us-east-1} \
      docker run --rm --network "${network:-bridge}" -v "$directory:/backup:ro" \
      -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_DEFAULT_REGION \
      amazon/aws-cli:2.31.11 ${endpoint:+--endpoint-url "$endpoint"} "$@" 2>"$errors" </dev/null
  }
  # The error code of the last refused call, or nothing.
  refusal() {
    sed -n '/An error occurred (/{s/.*An error occurred (\([A-Za-z0-9.]\{1,64\}\)).*/\1/p;q;}' \
      "$errors" 2>/dev/null || true
  }
  upload() {
    aws s3 cp --only-show-errors "/backup/$1" "s3://$bucket/" >/dev/null ||
      die "backup upload failed. Check BACKUP_S3_BUCKET and its permissions"
  }

  # unread <setting> <code when it is missing> <right to read it> <what its absence means>
  # Gone is not the same as unreadable, and neither is the same as all is well.
  unread() {
    case $(refusal) in
      "$2") warn "the backup bucket has no $1: $4. See README, Hetzner" ;;
      AccessDenied) warn "the backup key may not read the $1 of the bucket, so it was not checked. Give the key $3" ;;
      *) warn "the $1 of the backup bucket could not be read, so it was not checked. Check BACKUP_S3_ENDPOINT and the network" ;;
    esac
  }

  # A lock that was lifted or shortened lets a key on this server destroy the stored copies;
  # a longer one keeps them past the promised 30 days.
  check_lock() {
    local answer
    if ! answer=$(aws s3api get-object-lock-configuration --bucket "$bucket" --output json); then
      unread 'Object Lock' ObjectLockConfigurationNotFoundError s3:GetBucketObjectLockConfiguration \
        'a key on this server can destroy the copies'
    elif ! lock=$(bucket_lock_days <<<"$answer"); then
      warn 'the off-site copies are not locked in compliance mode for 27 or 28 days. Check the Object Lock of the backup bucket'
    fi
  }

  # Without the rule the copies stay forever; a changed one may keep them past the promise.
  check_rule() {
    local answer
    if ! answer=$(aws s3api get-bucket-lifecycle-configuration --bucket "$bucket" --output json); then
      unread 'lifecycle rule' NoSuchLifecycleConfiguration s3:GetLifecycleConfiguration \
        'the copies are never removed'
    # Without a lock that fits, against the shortest one setup accepts.
    elif ! bucket_rule_days "${lock:-27}" <<<"$answer" >/dev/null; then
      warn 'the lifecycle rule of the backup bucket changed: it must expire copies when their lock ends or later and remove them with their old versions within 29 days. See README, Hetzner'
    fi
  }

  check_rules() {
    local lock=
    if ! command -v jq >/dev/null; then
      warn 'jq is not installed, so the Object Lock and the lifecycle rule of the backup bucket were not checked. Install jq'
      return 0
    fi
    check_lock
    check_rule
  }

  # Nothing here deletes in the bucket. A late copy only warns: the backup itself succeeded.
  check_offsite() {
    local listed line cutoff
    check_rules
    cutoff=$(date -u -d "$overdue days ago" +%s)
    if ! listed=$(aws s3api list-object-versions --bucket "$bucket" --output text \
      --query 'Versions[].[LastModified]'); then
      warn 'the off-site copies could not be listed. Check BACKUP_S3_BUCKET'
      return 0
    fi
    while IFS= read -r line; do
      [[ -n $line && $line != None ]] || continue
      line=$(date -u -d "$line" +%s 2>/dev/null) || line=0
      if [ "$line" -lt "$cutoff" ]; then
        warn "off-site copies older than $overdue days remain. Check the lifecycle rule of the backup bucket"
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
