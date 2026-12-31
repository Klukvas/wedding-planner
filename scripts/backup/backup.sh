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
lock_settings

directory=
scratch=
can_prune=no
listing_failed=no
history_failed=no
observed=
s3_read_failed() {
  history_failed=yes
  warn "S3 read failed. No backups were pruned"
}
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

# Release logs may include stamps, never arbitrary filenames or private paths.
history_error() {
  local name=${1##*/}
  if [ "$1" = "${key:-}" ]; then name=BACKUP_KEY_FILE
  elif ! [[ $name =~ ^(journal|files)-[0-9TZ.]+(jsonl|list|unfinished)([.]enc)?$ ]]; then name="a journal or file list"; fi
  warn "cannot read $name completely. Check permissions and restore an intact regular file. No backups were pruned"
}

# A missing tail may contain the only reference to a copy, or the only
# record of an erasure. Check expired files too, before choosing the newest set.
history_readable() {
  local file name
  for file in "$@"; do
    name=${file##*/}
    case $name in
      journal-*.jsonl|files-*.list|files-*.list.enc|files-*.unfinished|files-*.unfinished.enc) ;;
      *) continue ;;
    esac
    if [ ! -f "$file" ] || [ -L "$file" ] || ! cat "$file" >/dev/null 2>&1; then
      history_error "$file"
      history_failed=yes
      return 1
    fi
  done
}

# Files can fail between the initial check and streaming. Invalidate the
# stream even if the last read emitted all its bytes before reporting failure.
history_frames() {
  local path status
  for path in "$@"; do
    frames "$path" || {
      status=$?
      if [ "$status" != 141 ]; then history_error "$path"; fi
      printf '!'
      return "$status"
    }
  done
}

# The stamp of the newest dump that has its journal, or nothing.
newest_copy() {
  local file stamp newest=
  for file in "${backup_entries[@]}"; do
    [[ ${file##*/} == journal-*.jsonl ]] || continue
    stamp=${file##*/journal-}
    stamp=${stamp%.jsonl}
    [[ $stamp =~ ^[0-9]{8}T[0-9]{6}Z[.0-9]*$ ]] && [ -f "$file" ] || continue
    [ -f "$directory/db-$stamp.dump.enc" ] || [ -f "$directory/db-$stamp.dump" ] || continue
    if [ "${1:-}" = set ]; then
      [ -f "$directory/files-$stamp.list" ] || [ -f "$directory/files-$stamp.list.enc" ] || continue
    fi
    if [[ $stamp > $newest ]]; then newest=$stamp; fi
  done
  printf '%s' "$newest"
}

# An expired journal or pre-export copy may hold the only record of an erasure. It goes only when
# the newest kept journal ($1) holds all of it; otherwise it stays, and every run warns until then.
# Journals hold ids and times only, so keeping one longer keeps no personal data.
keep_uncovered() {
  local file name index=0 report='' candidates=() rest=() answers=()
  # The run may have ended before its own time limit was set.
  local file_deadline=${file_deadline:-$(($(date +%s) + ${limit:-900}))}
  for file in "${journals[@]}"; do
    if [[ ${file##*/} =~ ^journal-[0-9]{8}T[0-9]{6}Z([.][0-9]{1,9})?[.](jsonl|observed)$ ]]; then
      candidates+=("$file")
    else
      rest+=("$file")
    fi
  done
  [ "${#candidates[@]}" -gt 0 ] || return 0
  if [ -n "$1" ] && [ -n "$file_tag" ] &&
    report=$(frames "" "$1" "${candidates[@]}" | file_cli check --covered "${#candidates[@]}"); then
    mapfile -t answers <<<"$report"
  fi
  [ "${#answers[@]}" = "${#candidates[@]}" ] || answers=()
  for file in "${candidates[@]}"; do
    name=${file##*/}
    case ${answers[index]:-} in
      covered) rest+=("$file") ;;
      uncovered) warn "kept $name past $keep days: the newest journal does not hold all of it. Import it into the live journal (README, Сроки и место); the next backup then removes it" 2>&3 ;;
      *) warn "kept $name past $keep days: it could not be compared with the newest journal. Check the file worker, or import it into the live journal (README, Сроки и место)" 2>&3 ;;
    esac
    index=$((index + 1))
  done
  journals=("${rest[@]}")
}

# Runs on every exit, so that failing backups do not keep personal data past 30 days. The newest
# dump with its journal stays even when older: after a run of failures it is the only way back.
# A copied file keeps its name but not its time: the name says when the data was taken.
remove_old_copies() {
  local cutoff file name kept set_stamp failed=0 dated lists=() inputs=() expired=() journals=() dumps=() secret file_deadline
  local newest='' newest_stamp=''
  cutoff=$(date -u -d "$keep days ago" +%Y%m%dT%H%M%SZ) || return 1
  kept=$(newest_copy)
  set_stamp=$(newest_copy set)
  for file in "${backup_entries[@]}"; do
    name=${file##*/}
    if [ -f "$file" ] && [[ $name =~ ^(db|journal|before-restore|files)-([0-9]{8}T[0-9]{6}Z) ]] &&
      [[ ${BASH_REMATCH[2]} < $cutoff ]]; then
      case $name in
        "db-$kept.dump"|"db-$kept.dump.enc"|"journal-$kept.jsonl") ;;
        "db-$set_stamp.dump"|"db-$set_stamp.dump.enc"|"journal-$set_stamp.jsonl") ;;
        "files-$set_stamp.list"|"files-$set_stamp.list.enc") ;;
        journal-*) journals+=("$file"); continue ;;
        db-*) dumps+=("$file"); continue ;;
        *) expired+=("$file"); continue ;;
      esac
    fi
    if [[ $name =~ ^journal-([0-9]{8}T[0-9]{6}Z([.][0-9]{1,9})?)[.]jsonl$ ]] && [ -f "$file" ] &&
      [ ! -L "$file" ] && [[ ${BASH_REMATCH[1]} > $newest_stamp ]]; then
      newest_stamp=${BASH_REMATCH[1]}
      newest=$file
    fi
    [ "$can_prune" = yes ] || continue
    case $name in files-*.list|files-*.list.enc|files-*.unfinished|files-*.unfinished.enc) ;; *) continue ;; esac
    name=${name#files-}
    [[ $name =~ ^[0-9]{8}T[0-9]{6}Z([.][0-9]{1,9})?[.](list|unfinished)([.]enc)?$ ]] || return 1
    [ -f "$file" ] && [ ! -L "$file" ] || return 1
    secret=
    if [[ $name == *.enc ]]; then secret=$key; fi
    lists+=("$name")
    inputs+=("$secret" "$file")
  done
  # Validate all survivors before removing either local objects or expired host files.
  # A release without the CLI can still expire host files, but cannot sweep objects.
  if [ "$can_prune" = yes ]; then
    file_deadline=$(($(date +%s) + limit))
    local report index invalid='"invalid":(0|[1-9][0-9]{0,8})}'
    if ! report=$(history_frames "" "${inputs[@]}" 2>&3 |
        file_cli prune "${#lists[@]}" "${lists[@]}" 2>&1); then
      # Only the host maps a worker index back to a validated filename.
      if [[ $report =~ $invalid ]]; then
        index=${BASH_REMATCH[1]}
        if (( index < ${#lists[@]} )); then
          warn "Invalid files-${lists[index]}. Check BACKUP_KEY_FILE or restore the intact list from a local copy" 2>&3
        fi
      fi
      return 1
    fi
  fi
  keep_uncovered "$newest"
  # Remove lists first so a surviving list always has its journal and dump.
  for file in "${expired[@]}" "${journals[@]}" "${dumps[@]}"; do
    case ${file##*/} in
      journal-*.jsonl|db-*.dump|db-*.dump.enc)
        name=${file##*/}
        name=${name#*-}
        name=${name%.enc}
        name=$directory/files-${name%.*}.list
        if [[ -e $name || -L $name || -e $name.enc || -L $name.enc ]]; then
          failed=1
          continue
        fi ;;
    esac
    rm -f "$file" || failed=1
  done
  # Only names without a date fall back to the file time; the loop above has the dated ones.
  dated='[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z*'
  find "$directory" -maxdepth 1 -type f \
    \( -name 'db-*' -o -name 'journal-*' -o -name 'before-restore-*' -o -name 'files-*' \) \
    ! -name "db-$dated" ! -name "journal-$dated" ! -name "before-restore-$dated" ! -name "files-$dated" \
    -mtime +"$keep" -delete || failed=1
  return "$failed"
}

# Told of every outcome, so that a failing or silent backup does not go unnoticed.
monitor=$(env_value BACKUP_PING_URL)
complete=no
finish() {
  local status=$? file suffix=
  # Another signal must not cut the clean-up or the report short, nor may a failing step of them.
  set +e
  trap '' INT TERM HUP PIPE
  if [ -n "$directory" ]; then
    if ! remove_runs; then warned=yes; can_prune=no; fi
    # Keep the validated input if export, comparison or publication did not finish.
    if [ -n "$observed" ] && [ -s "$observed" ]; then
      warn "The pre-export journal remains in BACKUP_DIR/${observed##*/}. Compare it with the live journal before retrying"
    fi
    if [ "$listing_failed" = no ]; then
      if list_backup_directory "$directory"; then
        for file in "${backup_entries[@]}"; do
          [[ ${file##*/} == *"$stamp"*.partial ]] || continue
          rm -f "$file" 2>/dev/null || warn "could not remove partial backups"
        done
        if [ "$history_failed" = no ] && history_readable "${backup_entries[@]}"; then
          remove_old_copies 3>&2 2>/dev/null || warn "old local copies could not be removed. Check the backup directory"
        fi
      else
        echo "error: cannot list the backup directory. No backups were pruned" >&2
        [ "$status" != 0 ] || status=1
      fi
    fi
  fi
  [ -z "$file_override" ] || rm -f "$file_override" 2>/dev/null
  if [ "$status" = 0 ] && [ "$complete" = yes ]; then echo 'File backup complete'; fi
  [ -n "$monitor" ] || exit "$status"
  # The exit trap also runs when the static check rejects the monitoring URL.
  if ! [[ $monitor =~ ^https?://[a-zA-Z0-9._:/@+=,%\&~-]+$ ]]; then
    echo "warning: skipped invalid BACKUP_PING_URL" >&2
    exit "$status"
  fi
  # Success is only a run that got to its end.
  [ "$status" = 0 ] && [ "$complete" = yes ] && [ -z "$warned" ] || suffix=/fail
  printf 'url = "%s"\n' "$monitor$suffix" |
    curl -q --config - --fail --silent --max-time 20 --retry 3 -o /dev/null >/dev/null 2>&1 ||
    echo "warning: the monitoring address did not answer" >&2
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
trap 'exit 141' PIPE
# A release names the tag it is installing. A plain run, by hand or by cron, has none.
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
mkdir -p "$directory" 2>/dev/null || die "cannot prepare the backup directory"
bucket=$(env_value BACKUP_S3_BUCKET)
key=$(backup_key)
if [ -n "$bucket" ] && [ -z "$key" ]; then
  die "BACKUP_KEY_FILE is required with BACKUP_S3_BUCKET: no plain dump leaves this server"
fi

# Each night repeats the warning until the rows and the files agree again.
absent_help='After a restore of an older dump, restore the newer full set. Otherwise remove or upload again the photo, contract or logo in the application. See README'
limit=18000
[ -z "$installing" ] || limit=900
file_deadline=$(($(date +%s) + limit))
manifest="$directory/files-$stamp.list${key:+.enc}"
unfinished="$directory/files-$stamp.unfinished${key:+.enc}"
previous=()

# The worker returns the completed part even on a transfer error or timeout. Never replace
# a usable first pass with an empty pipe from a worker that did not start.
copy_files() {
  local inputs=("${previous[@]}") status=0 source_status
  if [ "${1:-}" = --second ]; then inputs=("$unfinished" "${inputs[@]}"); fi
  history_frames "$key" "${inputs[@]}" |
    file_cli copy "$stamp" "$file_deadline" "${#inputs[@]}" "$@" |
    cat 2>/dev/null >"$unfinished.partial" || {
      status=$? source_status=${PIPESTATUS[0]}
      if [ "$source_status" != 0 ] && [ "$source_status" != 141 ]; then
        history_failed=yes
        return 1
      fi
    }
  if [ "$status" = 24 ]; then
    warn 'an earlier file list could not be read. Skipped it for reuse'
    status=0
  fi
  # The list is written: the named files kept the copies of an earlier set.
  if [ "$status" = 28 ]; then
    warn "live storage lacks the files named above. Their earlier copies were kept. $absent_help"
    status=0
  fi
  case $status in
    0|20|21|22)
      if [ -s "$unfinished.partial" ]; then
        mv -T "$unfinished.partial" "$unfinished" 2>/dev/null || return 1
      elif [ "$status" = 0 ]; then return 1; fi ;;
  esac
  return "$status"
}

first_pass() {
  local file status newest=
  # Even if the host directory cannot be listed, the S3 export still needs a verifier.
  if list_backup_directory "$directory"; then
    remove_unfinished_dumps
  else
    listing_failed=yes
  fi
  if prepare_file_worker 2>/dev/null && select_file_worker && [ "$listing_failed" = no ] &&
    stop_writer && prepare_copies 2>/dev/null && recover_files; then
    can_prune=yes
  else
    status=$?
    if [ "$(date +%s)" -ge "$file_deadline" ]; then status=22; fi
    if [ -f "$directory/.restore-run" ]; then
      history_failed=yes
      echo "error: interrupted file restore still needs recovery. Check Docker, database and storage. No backups were pruned" >&2
    fi
    return "$status"
  fi
  # Each completed pass already carries forward reusable copies. Keep memory independent of
  # the number of successful backups; include any progress made since the last complete one.
  for file in "${backup_entries[@]}"; do
    [[ ${file##*/} == files-*.list"${key:+.enc}" ]] || continue
    [ -f "$file" ] && [[ $file > $newest ]] && newest=$file
  done
  if [ -n "$newest" ]; then previous+=("$newest"); fi
  for file in "${backup_entries[@]}"; do
    [[ ${file##*/} == files-*.unfinished"${key:+.enc}" ]] || continue
    [ -f "$file" ] && [[ $file > $newest ]] && previous+=("$file")
  done
  if ! history_readable "${previous[@]}"; then previous=(); fi
  copy_files
}

finish_files() {
  local db_facts journal_facts db_bytes db_hash journal_bytes journal_hash status=0 source_status=0
  copy_files --second || return $?
  db_facts=$(archive_facts "$dump") && journal_facts=$(archive_facts "$journal") || return 1
  read -r db_bytes db_hash <<<"$db_facts"
  read -r journal_bytes journal_hash <<<"$journal_facts"
  if (( journal_bytes >= journal_limit / 2 )); then
    echo "warning: deletion journal is $journal_bytes bytes (restore limit $((journal_limit / 1048576)) MiB). Plan an upgrade now" >&2 || true
  fi
  {
    frames "$key" "$unfinished" &&
      plain "$dump" | compose exec -T postgres pg_restore --data-only --table=StoredFile -f -
  } 2>/dev/null | file_cli finish "$stamp" "$db_bytes" "$db_hash" "$journal_bytes" "$journal_hash" "$file_deadline" \
    | cat 2>/dev/null >"$manifest.partial" || status=$? source_status=${PIPESTATUS[0]}
  # 28: the worker wrote a set that names its absent files. Anything else written is not a set.
  if [ "$status" = 28 ] && [ "$source_status" != 0 ]; then return 1; fi
  if [ "$status" != 0 ] && [ "$status" != 28 ]; then return "$status"; fi
  # Do not publish a set if we already know we cannot account for the retained lists.
  if ! list_backup_directory "$directory"; then
    listing_failed=yes
    return 1
  fi
  [ -s "$manifest.partial" ] && mv -T "$manifest.partial" "$manifest" 2>/dev/null || return 1
  rm -f "$unfinished" 2>/dev/null || warn 'could not remove the unfinished file list'
  if [ "$status" = 28 ]; then
    warn "the file set lacks the required files named above. A restore from it needs --allow-missing-files. $absent_help"
  fi
}

# A cancelled read may have reached neither the worker's error handler nor its final report.
file_failed() {
  file_status=$1
  case $1 in
    22|124|137)
      file_status=22
      # Slow copying alone must not keep old backups forever: they would fill the disk. The
      # newest complete set stays in any case. A clean-up that did not finish is different.
      if [ "$can_prune" = no ]; then
        history_failed=yes
        warn "File step timed out before the clean-up of an earlier run. No backups were pruned"
      fi ;;
    20)
      if [[ -n $bucket || $live_driver == s3 ]]; then s3_read_failed; fi ;;
  esac
}

# File errors must never cost us the dump or the deletion journal.
file_status=0
live_driver=$(env_value STORAGE_DRIVER)
first_pass || file_failed "$?"
remaining=$((file_deadline - $(date +%s)))
dump=$(dump_database "$directory/db-$stamp.dump" "$key") || die "could not save and verify the database dump"
journal="$directory/journal-$stamp.jsonl"
notes="$directory/journal-$stamp.log.partial"
# Not a .jsonl: a restore must not choose it. The prefix lets it expire like any journal, once
# the newest journal holds it.
observed="$directory/journal-$stamp.observed"
export_journal() {
  export_live_journal "$1" \
    >"$journal.partial" 2>"$notes" || return 1
  local status=0
  grep '^Not synced' "$notes" >/dev/null || status=$?
  [ "$status" = 1 ]
} 2>/dev/null
# The class of the error the export named, such as ConditionalWritesIgnored. Never a path.
sync_cause() {
  sed -n '/^Not synced: /{s/^Not synced: \([A-Za-z][A-Za-z0-9_]\{0,63\}\)$/ (\1)/p;q;}' "$notes" 2>/dev/null || true
}
# The running release goes first: a newer worker may not fit a database it has not migrated yet.
# After a rollback past a new kind of deletion, only the newer one can read the journal.
save_journal() (
  # The dump and journal have their own time outside the file copy budget.
  local file_deadline='' status=0
  if [ -n "$file_tag" ]; then
    if ! file_cli probe --backup </dev/null | cat 2>/dev/null >"$observed.partial" ||
       ! mv -T "$observed.partial" "$observed" 2>/dev/null; then
      die "cannot read journal/deletions.jsonl before export. Check live storage and retry"
    fi
  elif [ "$live_driver" = s3 ]; then
    die "cannot verify the exported deletion journal without a compatible file worker"
  fi
  if ! export_journal "$IMAGE_TAG"; then
    [ -n "$installing" ] && [ "$installing" != "$IMAGE_TAG" ] ||
      die "the deletion journal could not be synced$(sync_cause). Check storage and journal/deletions.jsonl permissions and retry the backup"
    require_images "$installing" worker
    export_journal "$installing" ||
      die "neither the running release nor the one being installed could sync the deletion journal$(sync_cause). Check storage and journal/deletions.jsonl permissions and retry"
    echo "The release being installed exported the deletion journal"
  fi
  if [ -n "$file_tag" ]; then
    frames "" "$observed" "$journal.partial" | file_cli probe --export --backup |
      cat 2>/dev/null >"$notes" || status=$?
    if [ "$status" = 26 ] && [ -s "$notes" ]; then
      mv -T "$notes" "$journal.partial" 2>/dev/null || exit 1
    elif [ "$status" != 0 ]; then
      echo "error: cannot verify the exported deletion journal against live storage. Check storage and retry. No backups were pruned" >&2
      exit 27
    fi
  fi
  mv -T "$journal.partial" "$journal" 2>/dev/null || exit 1
  exit "$status"
)
journal_status=0
save_journal || journal_status=$?
if [ "$journal_status" = 26 ]; then
  history_failed=yes
  echo "error: the export did not cover the pre-export journal. Saved their union in ${journal##*/}. No backups were pruned" >&2
elif [ "$journal_status" = 0 ]; then
  echo "Written ${dump##*/} and ${journal##*/}"
  if [ "$file_status" = 0 ]; then
    file_deadline=$(($(date +%s) + remaining))
    finish_files || file_failed "$?"
  fi
else
  if [ "$journal_status" = 27 ]; then history_failed=yes; fi
  if [ "$live_driver" = s3 ]; then s3_read_failed; fi
  echo 'error: only the dump was saved. There is no synced deletion journal for it' >&2
  journal=
fi
if [ -n "$journal" ] || [ ! -s "$observed" ]; then
  rm -f "$observed" 2>/dev/null || warn "could not remove the pre-export journal"
fi
if [ "$listing_failed" = yes ]; then
  echo "error: cannot list the backup directory. No file manifest was published and pruning was skipped" >&2
elif [ "$file_status" != 0 ]; then file_error "$file_status"; fi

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
  } 2>/dev/null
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

  # Settings warnings leave local expiry enabled. A lasting permission gap could fill
  # the disk, and the newest complete set is always kept.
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
    local listed cutoff
    check_rules
    cutoff=$(date -u -d "$overdue days ago" +%Y-%m-%dT%H:%M:%S)
    if ! listed=$(aws s3api list-object-versions --bucket "$bucket" --output text \
      --query 'Versions[].[LastModified]'); then
      warn 'the off-site copies could not be listed. Check BACKUP_S3_BUCKET'
      s3_read_failed
      return 0
    fi
    # The client prints UTC ISO times. Compare whole seconds, reading all versions in one go.
    local status=0
    LC_ALL=C awk -v cutoff="$cutoff" '
      !NF || $0 == "None" { next }
      !/^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]/ ||
        NF != 1 { bad=1; exit 2 }
      substr($0,1,19) < cutoff { late=1 }
      END { if (late && !bad) exit 1 }' <<<"$listed" || status=$?
    if [ "$status" = 1 ]; then
      warn "off-site copies older than $overdue days remain. Check the lifecycle rule of the backup bucket"
    elif [ "$status" != 0 ]; then
      warn 'the backup bucket version listing is damaged'
      s3_read_failed
    fi
  }

  [[ $dump == *.dump.enc && $manifest == *.list.enc ]] ||
    die "refusing to upload an unencrypted dump or file list"
  upload "${dump##*/}"
  if [ -n "$journal" ]; then
    upload "${journal##*/}"
    echo 'Uploaded the dump and the journal off-site'
    if [ "$file_status" = 0 ] && [ "$journal_status" = 0 ]; then upload "${manifest##*/}"; fi
  else
    echo 'Uploaded only the dump off-site'
  fi
  check_offsite
fi

[ "$journal_status" = 0 ] && [ "$file_status" = 0 ] || exit 1
# The backup is complete: a signal from here on changes nothing.
trap '' INT TERM HUP PIPE
complete=yes
