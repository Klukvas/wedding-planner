#!/usr/bin/env bash
# Restores a dump and then replays the deletion journal, so deleted people stay deleted.
# usage: scripts/backup/restore.sh <db-*.dump[.enc]> [journal-*.jsonl]
#        add --yes to overwrite the live database (the application is stopped for a part of it)
#        add --without-files for a dump with no manifest, --allow-missing-files for absent copies
#        set RESTORE_DB=name, here or in the settings file, to rehearse into a scratch database
# Join every readable journal in both directories, regardless of clock order.
#
# The dump is restored and replayed in a database of its own, which takes the live name in one
# transaction at the very end: "wedding" is at every moment a whole database, the old or the new.
set +x
set -euo pipefail
umask 077
source "$(dirname "$0")/../deploy/lib.sh"
lock_settings
if [ "$stack_target" = production ]; then
  "$ROOT/scripts/deploy/production-check.sh"
fi

confirmed=no
without=no
missing=()
files=()
for argument in "$@"; do
  case $argument in
    --yes) confirmed=yes ;;
    --without-files) without=yes ;;
    --allow-missing-files) missing=(--allow-missing-files) ;;
    *) files+=("$argument") ;;
  esac
done
dump=${files[0]:-}
[ -n "$dump" ] || die "usage: restore.sh <dump> [journal] [--yes]"
journal_help="Restore damaged files from an intact local copy or a backup bucket if available. Naming another journal alone cannot repair a damaged pair. Missing later erasures may bring deleted data back."
manifest_help="Put the original matching list beside the dump from an intact local copy or a backup bucket if available. Keep only one matching list."
dump_dir=$(dirname "$dump")
journal=${files[1]:-}
stamp_pattern='^[0-9]{8}T[0-9]{6}Z([.][0-9]{1,9})?$'
folders=("$dump_dir")
if [ -n "$journal" ]; then
  journal_dir=$(dirname "$journal")
  if [[ -L $journal_dir || ! $journal_dir -ef $dump_dir ]]; then folders+=("$journal_dir"); fi
fi
journals=()
lists=()
for folder in "${folders[@]}"; do
  role=dump
  source_name=${dump##*/}
  if [ "$folder" != "$dump_dir" ]; then role=journal; source_name=${journal##*/}; fi
  list_backup_directory "$folder" || die "cannot list the $role directory for $source_name. Check its read and search permissions and use a real directory, not a link. Nothing was stopped"
  for path in "${backup_entries[@]}"; do
    case ${path##*/} in
      journal-*.jsonl) journals+=("$path") ;;
      files-*.list|files-*.list.enc) lists+=("$path") ;;
    esac
  done
done
dump_help="Check permissions and put an intact regular copy of ${dump##*/} in place, without a symbolic link."
[ -f "$dump" ] && [ ! -L "$dump" ] && [ -s "$dump" ] && [ -r "$dump" ] ||
  die "Missing, empty or unreadable dump. $dump_help"
if [ -z "$journal" ]; then
  # Compare stamps without the extension: Z.123 is later than Z in the same second.
  for candidate in "${journals[@]}"; do
    if [[ ${candidate%.jsonl} > ${journal%.jsonl} ]]; then journal=$candidate; fi
  done
fi

scratch=$(env_value RESTORE_DB)
if [ -n "$scratch" ]; then
  [ "$confirmed" = no ] ||
    die "RESTORE_DB is set (environment or $ENV_FILE): that is a rehearsal, --yes replaces the live database. Remove one of the two; nothing was touched"
  [[ $scratch =~ ^[a-z][a-z0-9_]{0,40}$ &&
    ! $scratch =~ ^(wedding|postgres|template[01]|wedding_(restore|replaced)_.*)$ ]] ||
    die "RESTORE_DB must be a new lower-case name, not '$scratch'"
elif grep -Eq "^([^#]*[^#A-Za-z0-9_])?RESTORE_DB[[:space:]]*[=:][[:space:]\"']*[^[:space:]\"'#]" "$ENV_FILE"; then
  # A line that is not read as written must not pass for no rehearsal at all.
  die "$ENV_FILE mentions RESTORE_DB in a form that is not read: write RESTORE_DB=name on a line of its own, or remove it"
else
  [ "$confirmed" = yes ] || die "this replaces the live database: add --yes"
fi
# From the stop to the start a hung step must end by itself, and a slow one must still finish.
step_seconds=$(env_value RESTORE_STEP_SECONDS)
step_seconds=${step_seconds:-900}
[[ $step_seconds =~ ^[1-9][0-9]{0,5}$ ]] ||
  die "RESTORE_STEP_SECONDS must be a whole number of seconds from 1 to 999999, not '$step_seconds'. Nothing was touched"

use_release api worker web migrate
key=$(backup_key)
if [[ $dump == *.enc ]]; then
  [ -s "$key" ] || die "BACKUP_KEY_FILE is needed to read ${dump##*/}. Supply the original key file. Nothing was touched"
fi
# While a step is limited, its client is stopped at the limit; the way back below stops its
# container by label. --foreground keeps Ctrl+C reaching the step as before.
step_name=
step_limit=
limit_mark=
within() { step_limit=$1; step_name=$2; }
# A start ends by Compose's own wait, never by killing its client while containers are created:
# the application might already serve the restored database. The client only gets a margin more.
start_limit() { printf '%s' $(($1 < 120 ? 2 * $1 : $1 + 120)); }
compose() {
  local status=0 start=$SECONDS
  if [ -z "$step_limit" ]; then
    "${compose_prefix[@]}" docker compose --env-file "$ENV_FILE" "${compose_files[@]}" "$@"
    return
  fi
  "${compose_prefix[@]}" timeout --foreground -k 30 "$step_limit" \
    docker compose --env-file "$ENV_FILE" "${compose_files[@]}" "$@" || status=$?
  # 137 is also a worker killed for its memory: only a step that used its whole time ran out of it.
  if [[ $status == 124 || $status == 137 ]] && ((SECONDS - start >= step_limit)); then
    printf '%s %s\n' "$step_limit" "$step_name" >>"$limit_mark"
  fi
  return "$status"
}
psql() { compose exec -T postgres psql -U wedding -d postgres -v ON_ERROR_STOP=1 -qtA "$@" </dev/null; }
# Compose can end its wait with 0 while a service is still starting, so its exit alone never says
# that the application runs: web, api and worker must each run, healthy where they have a check.
# With the seconds of the wait, a service still starting is that limit reached.
started() {
  local ids states='' service state starting=no ready=yes limit=()
  [ -z "${1:-}" ] || limit=(timeout --foreground -k 5 "$step_limit")
  ids=$(compose ps -q web api worker </dev/null) || return 1
  # Container IDs only: plain words in every Docker version. A service that has none is missing.
  # shellcheck disable=SC2086
  [ -z "$ids" ] || states=$("${limit[@]}" docker inspect --format \
    '{{index .Config.Labels "com.docker.compose.service"}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}healthy{{end}}' \
    $ids </dev/null) || return 1
  for service in web api worker; do
    state=$(sed -n "s/^$service //p" <<<"$states")
    [ "$state" != "running healthy" ] || continue
    ready=no
    say "not ready: $service (${state:-missing})"
    [ "$state" != "running starting" ] || starting=yes
  done
  if [ "$starting" = yes ] && [ -n "${1:-}" ]; then printf '%s %s\n' "$1" "$step_name" >>"$limit_mark"; fi
  [ "$ready" = yes ]
}
cli=apps/api/dist/modules/privacy

# Commands for a person to run, as this script would run them.
prefix=$(printf 'IMAGE_TAG=%q ENV_FILE=%q docker compose --env-file %q' \
  "$IMAGE_TAG" "$ENV_FILE" "$ENV_FILE")$(printf ' %q' "${compose_files[@]}")
if [ "$stack_target" = production ]; then prefix="IMAGE_PREFIX=$image_prefix $prefix"; fi
start_command="$prefix up -d --wait --no-build --pull never"
run_command() { printf '%s run --rm --no-deps --pull never worker node %s/%s.cli.js' "$prefix" "$cli" "$1"; }
sql_command() { printf "%s exec -T postgres psql -U wedding -d postgres -c '%s'" "$prefix" "$1"; }

# swap <new name of the live database> <the database that becomes live>
# A killed client does not end its statement: the server does, well inside the step's limit.
swap() {
  psql -c "SET statement_timeout = '60s'; SET lock_timeout = '30s';
    SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE datname IN ('wedding', '$2') AND pid <> pg_backend_pid();
    ALTER DATABASE wedding RENAME TO \"$1\";
    ALTER DATABASE \"$2\" RENAME TO wedding" >/dev/null
}
drop() { psql -c "DROP DATABASE IF EXISTS \"$1\" WITH (FORCE)"; }

stamp=$(date -u +%Y%m%dT%H%M%SZ.%N)
suffix=$(date -u +%Y%m%d%H%M%S)_$$
target=${scratch:-wedding_restore_$suffix}
replaced=wedding_replaced_$suffix
directory=$(backup_dir)
current=
snapshot=
replay=
notes=
created=no
stopped=no
swapping=no
committed=no
finished=no
replay_status=0
manifest=
writer=no

put_back() {
  if [ -z "$manifest" ]; then
    [ -n "$scratch" ] || file_cli expire </dev/null
    return
  fi
  local status=0
  restore_frames "$list_key" "$manifest" |
    file_cli restore "$id" "$@" "${missing[@]}" || status=$?
  if [ "$status" != 0 ]; then
    file_error "$status"
    if [ "$status" = 23 ]; then say "Check ${manifest##*/} and BACKUP_KEY_FILE. $manifest_help"; fi
    return 1
  fi
}

finish_writer() {
  [ "$writer" = yes ] || return 0
  # Recovery removes files one by one: its limit grows with the data, like that of the put-back.
  local call_limit=$((step_seconds * 8))
  if ! recover_files; then
    say "error: file recovery did not finish. Check the database and storage, then run backup.sh or restore.sh again."
    return 1
  fi
  writer=no
}

on_copy() {
  DATABASE_URL="postgresql://wedding:$(env_value POSTGRES_PASSWORD)@postgres:5432/$target" \
    run_once --pull never -e DATABASE_URL "$@" >/dev/null 2>&1
}

say() { printf '%s\n' "$@" >&2; }
# A step may have these redirected when it is interrupted.
exec 3>&1 4>&2

recover_and_restart_commands() {
  say "Recover recorded writes before restarting:" \
    "  ENV_FILE=$(printf '%q' "$ENV_FILE") $(printf '%q' "$ROOT/scripts/backup/backup.sh")" \
    "  $start_command"
}

# Never reverse a swap while a writer may still be running. The operator can follow
# the same sequence once Docker answers, even if the database was unreachable too.
writer_recovery_commands() {
  local swapped=0
  if [ "$swapping" = yes ]; then
    swapped=$(psql -c "SELECT 1 FROM pg_database WHERE datname = '$replaced'") || swapped=unknown
  fi
  say "error: could not stop the restore writer. The application may be stopped."
  case "$swapped" in
    1) say "State: 'wedding' is the restored database. The previous database is $replaced." ;;
    unknown) say "State: database server unavailable. If $replaced exists, it is the previous database. Otherwise 'wedding' is the previous database." ;;
    *) say "State: 'wedding' is the previous database. The temporary copy is $target." ;;
  esac
  say "Next, when Docker answers, stop this run and verify that the second command prints nothing:" \
    "  docker ps -aq --filter label=$run_label | xargs -r docker rm -f" \
    "  docker ps -aq --filter label=$run_label" \
    "  $prefix up -d --wait --no-build --pull never postgres" \
    "  $(sql_command 'SELECT datname FROM pg_database')"
  if [ "$committed" = yes ]; then
    say "The application already started. Keep the restored database." \
      "  $(run_command reconcile)"
    [ "$replay_status" = 0 ] || say "  $(run_command replay)"
    say "  $(sql_command "DROP DATABASE IF EXISTS \"$replaced\" WITH (FORCE)")"
  else
    if [ "$swapping" = yes ]; then
      say "Only if $replaced is listed, put the previous database back:" \
        "  $prefix stop web api worker" \
        "  $(sql_command "ALTER DATABASE wedding RENAME TO \"$target\"; ALTER DATABASE \"$replaced\" RENAME TO wedding")"
    fi
    say "With the previous database under 'wedding', remove the temporary copy:" \
      "  $(sql_command "DROP DATABASE IF EXISTS \"$target\" WITH (FORCE)")"
  fi
  recover_and_restart_commands
}

# Whatever ended the script: put the live database and the application back, and say where
# things stand. Never anything that was committed: the started application may already be in use.
on_exit() {
  local status=$? swapped spent what
  set +e
  trap '' INT TERM HUP PIPE
  exec 1>&3 2>&4
  [ "$status" != 130 ] || say "Interrupted."
  [ "$status" != 143 ] || say "Terminated."
  if [ -s "$limit_mark" ] && read -r spent what <"$limit_mark"; then
    say "error: $what did not finish within $spent s and was stopped. If it was only slow, raise RESTORE_STEP_SECONDS (now $step_seconds) and run restore.sh again."
    [ "$what" != "swapping the databases" ] || [ "$committed" = yes ] ||
      say "A rename that had not started yet may still follow. Before retrying, list the databases:" \
        "  $(sql_command 'SELECT datname FROM pg_database')"
  fi
  # Nothing may cut the putting back short: a session of its own keeps a second Ctrl+C away, and a
  # file takes the messages, as whatever read ours (tee) may have gone with the first one. Nor may
  # it hang: if Docker does not answer, the commands below are printed all the same.
  log=$(mktemp 2>/dev/null) || log=/dev/null
  back_limit=$((step_seconds < 600 ? step_seconds : 600))
  docker_limit=$((step_seconds < 60 ? step_seconds : 60))
  compose() {
    local code
    { setsid -w timeout -k 10 "${call_limit:-$back_limit}" \
      docker compose --env-file "$ENV_FILE" "${compose_files[@]}" "$@" 2>"$log"; } 2>/dev/null
    code=$?
    cat "$log" >&2 2>/dev/null
    return "$code"
  }
  # The writer is looked for and stopped up to four times.
  docker() { setsid -w timeout -k 5 "$docker_limit" docker "$@"; }
  # From the stop on, what the live journal held before may exist nowhere else if storage failed.
  if [ "$status" != 0 ] && [ "$stopped" = yes ] && [ -s "$snapshot" ]; then
    local observed=$directory/journal-$stamp.observed
    if cp "$snapshot" "$observed.partial" 2>/dev/null && mv -T "$observed.partial" "$observed" 2>/dev/null; then
      say "The live deletion journal as read before the stop remains in BACKUP_DIR/${observed##*/}." \
        "Compare it with journal/deletions.jsonl before retrying (README, Если восстановление прервалось)."
    else
      say "The live deletion journal as read before the stop could not be kept in BACKUP_DIR. It remains in $snapshot: copy it before retrying."
      snapshot=
    fi
  fi
  rm -f "$current" "$snapshot" "$notes" "$replay" "$limit_mark" "$directory/before-restore-$stamp.dump${key:+.enc}.partial" "$directory/journal-$stamp.observed.partial" 2>/dev/null
  [ "$status" != 0 ] && [ "$finished" = no ] || return 0

  # A surviving replay or put-back must not race the rollback or recovery.
  if [ "$writer" = yes ] && ! stop_writer_for_rollback; then
    writer=blocked
    writer_recovery_commands
    return
  fi
  if [ "$committed" = yes ]; then
    say "State: the restored database is live and the application started." \
      "Next, to finish:" "  $(run_command reconcile)"
    [ "$replay_status" = 0 ] || say "  $(run_command replay)"
    say "  $(sql_command "DROP DATABASE IF EXISTS \"$replaced\" WITH (FORCE)")"
    return
  fi
  if [ -n "$scratch" ]; then
    [ "$created" = no ] || drop "$target" ||
      say "Left behind, drop it: $(sql_command "DROP DATABASE \"$target\" WITH (FORCE)")"
    say "State: the rehearsal did not finish; the live database is as it was." \
      "Next: remove the cause above and run restore.sh again."
    return
  fi

  if [ "$created" = yes ]; then
    # Asked, not remembered: an interrupted swap may or may not have been committed.
    swapped=
    if [ "$swapping" = yes ] &&
      ! swapped=$(psql -c "SELECT 1 FROM pg_database WHERE datname = '$replaced'"); then
      writer=deferred
      say "State: the database server does not answer. 'wedding' is a whole database, old or new;" \
        "if $replaced is listed, it is the previous one. The application may be stopped." \
        "Next: start the server, then look:" \
        "  $prefix up -d --wait postgres" "  $(sql_command 'SELECT datname FROM pg_database')" \
        "If $replaced is listed and there is no 'wedding', or you want the previous one back:" \
        "  $prefix stop web api worker" \
        "  and only if 'wedding' is listed too:" \
        "  $(sql_command "ALTER DATABASE wedding RENAME TO \"$target\"")" \
        "  $(sql_command "ALTER DATABASE \"$replaced\" RENAME TO wedding")"
      recover_and_restart_commands
      return
    fi
    if [ "$swapped" = 1 ]; then
      say "Putting the previous database back."
      compose stop web api worker
      stopped=yes
      if ! swap "$target" "$replaced"; then
        writer=deferred
        say "State: 'wedding' is the restored database, the previous one is $replaced; the application is stopped." \
          "Next, to put the previous one back:" \
          "  $prefix up -d --wait postgres" \
          "  $(sql_command "ALTER DATABASE wedding RENAME TO \"$target\"; ALTER DATABASE \"$replaced\" RENAME TO wedding")"
        recover_and_restart_commands
        return
      fi
    fi
    drop "$target" ||
      say "Left behind, drop it: $(sql_command "DROP DATABASE \"$target\" WITH (FORCE)")"
  fi
  finish_writer || true
  local application="was not stopped"
  if [ "$stopped" = yes ]; then
    if ! call_limit=$(start_limit "$back_limit") compose up -d --wait --wait-timeout "$back_limit" \
      --no-build --pull never </dev/null || ! started; then
      say "State: the live database is as it was before, but the application did not start." \
        "Next: $start_command"
      return
    fi
    application="was started again"
  fi
  say "State: the live database is as it was before, the application $application." \
    "Next: remove the cause above and run restore.sh again."
  psql -c 'SELECT 1' >/dev/null ||
    say "The database server does not answer: free its disk if that is full, then:" \
      "  $prefix up -d --wait postgres"
}
cleanup() {
  on_exit
  if [ "$writer" != blocked ]; then remove_runs; fi
  # Retry recovery unless the writer is blocked or the database choice is still pending.
  finish_writer
  rm -f "$file_override" "$storage_override" 2>/dev/null
  [ -z "${log:-}" ] || [ "$log" = /dev/null ] || rm -f "$log" 2>/dev/null
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
trap 'exit 141' PIPE

prepare_file_worker 2>/dev/null || die "could not prepare the file worker"
select_file_worker restore || exit 1

check_journal_size() {
  local bytes label=${2:-${1##*/}}
  if [ ! -f "$1" ] || [ -L "$1" ] || ! bytes=$(stat -c %s -- "$1" 2>/dev/null); then
    if [ "$#" = 1 ]; then journal_read_error "$1"; fi
    die "cannot check the size of $label. Check temporary file permissions and storage"
  fi
  [ "$bytes" -le "$journal_limit" ] || die "$label is too large for this release (limit $((journal_limit / 1048576)) MiB). Use a release with a higher limit. Do not truncate the journal"
}

id=${dump##*/}
id=${id#db-}
id=${id%.enc}
id=${id%.dump}

journal_name=${journal##*/}
journal_stamp=$journal_name
journal_stamp=${journal_stamp#journal-}
journal_stamp=${journal_stamp%.jsonl}

list_advice() {
  local list=$1 prior
  prior=${list##*/files-}
  prior=${prior%.enc}
  prior=${prior%.list}
  if [[ $list == "$dump_dir/files-$id.list" || $list == "$dump_dir/files-$id.list.enc" ]]; then
    journal_help=$manifest_help
    return
  fi
  journal_help="Replace ${list##*/} with an intact local copy."
  if [[ $prior == "$journal_stamp" ]]; then
    journal_help+=" Alternatively, put only the named list outside both folders and leave journal-$prior.jsonl in place. Without its list the selected journal must cover earlier and confirmed entries. If incomplete, select another intact journal no older than the dump."
  else
    journal_help+=" Move only the named list out of its folder and leave journal-$prior.jsonl in place. Keep the list outside both folders."
  fi
  journal_help+=" The journal's entries will be joined without a list. If the journal is damaged, any unconfirmed entry will block the restore. Return the list before the next backup to protect its file copies."
}

journal_read_error() {
  local name=${1##*/} prior list advice paired_list=
  prior=${name#journal-}
  prior=${prior%.jsonl}
  for list in "${lists[@]}"; do
    if [[ ${list##*/} == "files-$prior.list" || ${list##*/} == "files-$prior.list.enc" ]]; then
      paired_list=${list##*/}
      if [[ ${list%/*} -ef ${1%/*} ]]; then break; fi
    fi
  done
  advice="Cannot read $name completely. Check the permissions of the file. Replace it with an intact local regular file of the same name, without a symbolic link."
  if [[ -n $paired_list && ! $prior < $id && -f ${1%/*}/$paired_list ]]; then
    advice+=" Or pass a same-name copy as the second argument from another folder. The list must confirm it."
  fi
  if [[ -z $paired_list || $prior != "$id" ]]; then
    advice+=" As a last resort, move $name${paired_list:+ and $paired_list} outside both folders. Erasures recorded only there will come back. Select an intact journal no older than the dump."
    if [ -n "$paired_list" ]; then advice+=" Return the pair before the next backup to protect its file copies."; fi
  fi
  die "$advice"
}

list_read_error() {
  list_advice "$1"
  die "Cannot read ${1##*/} completely. Check permissions and use a regular file without a symbolic link. $journal_help"
}

# Refuse I/O errors even for unlisted neighbours. Only a complete read may be
# judged as damaged content. A named replacement is checked against the list below.
check_journal() {
  local path=$1 prior
  prior=${path##*/journal-}
  prior=${prior%.jsonl}
  if [[ $prior =~ $stamp_pattern && ${journal##*/} == "${path##*/}" && -f $journal &&
        ! $path -ef $journal && ( -f ${path%/*}/files-$prior.list || -f ${path%/*}/files-$prior.list.enc ) ]]; then
    return
  fi
  check_journal_size "$path"
  cat "$path" >/dev/null 2>&1 || journal_read_error "$path"
}

for path in "${journals[@]}"; do check_journal "$path"; done
if [[ -n $journal && ${journal##*/} != journal-*.jsonl && -e $journal ]]; then check_journal "$journal"; fi
for path in "${lists[@]}"; do
  if [ ! -f "$path" ] || [ -L "$path" ] || ! cat "$path" >/dev/null 2>&1; then list_read_error "$path"; fi
done

# The files may become unreadable between preflight and streaming. Never
# represent a failed or partial read as a damaged journal frame.
restore_frames() {
  local path
  for path in "$@"; do
    frames "$path" || {
      [ "$?" != 141 ] || return 1 # The checker already rejected an earlier frame.
      case "$path" in
        "$key") die "Cannot read BACKUP_KEY_FILE. Check permissions and supply the original key file" ;;
        */files-*.list|*/files-*.list.enc) list_read_error "$path" ;;
        *) journal_read_error "$path" ;;
      esac
    }
  done
}

if [[ -L ${directory%/} || -L $directory/files || ( -e $directory/files && ! -d $directory/files ) ]]; then
  die "Check BACKUP_DIR and BACKUP_DIR/files. Use regular directories without symbolic links"
fi
if [ -z "$scratch" ]; then
  mkdir -p "$directory" 2>/dev/null || die "cannot prepare the backup directory. Check BACKUP_DIR and its permissions"
fi
backup_entries=()
if [ -d "$directory" ]; then
  list_backup_directory "$directory" || die "cannot list the backup directory. Check BACKUP_DIR permissions and use a real directory. Nothing was stopped"
fi
if [ -z "$scratch" ]; then
  stop_writer || die "could not stop containers of an interrupted restore. Check Docker"
  if ! prepare_copies 2>/dev/null || ! recover_files; then
    die "file recovery did not finish. Check BACKUP_DIR/files permissions, the database and storage before retrying"
  fi
fi

# Starting the application again recreates Caddy from the present Compose file. On a host that
# refuses its settings the site would stay down, so this is asked before anything is stopped. A
# rehearsal never starts anything. The images of the release were found just above.
if [ -z "$scratch" ]; then
  check_proxy_settings "$IMAGE_TAG" ||
    die 'nothing was restored and nothing was stopped. Use a server that allows this setting (README, Production) or release without it.'
fi

manifest=$(manifest_for "$dump_dir" "$id") || die "ambiguous or invalid file manifest files-$id.list or files-$id.list.enc. Nothing was stopped. $manifest_help"
list_key=
if [ -z "$manifest" ]; then
  [ "$without" = yes ] || die "no file manifest (files-$id.list or files-$id.list.enc). Add --without-files to restore only the database and journal. Missing uploads will not be recovered"
  say "warning: restoring without files (no files-$id.list or files-$id.list.enc). Missing uploads will not be recovered"
  if [[ $id =~ $stamp_pattern && ! -f $dump_dir/journal-$id.jsonl ]]; then
    say "warning: journal-$id.jsonl is absent beside the dump. Supply an intact local copy if available. Erasures absent from all available journals may be lost."
  fi
else
  [ "$without" = no ] || die "--without-files is only for a dump with no manifest. Remove the flag to check ${manifest##*/}"
  if [[ $manifest == *.enc ]]; then
    [ -n "$key" ] && [[ $dump == *.enc ]] || die "check BACKUP_KEY_FILE for ${manifest##*/} and ${dump##*/}. $manifest_help"
    list_key=$key
  elif [[ $dump == *.enc ]]; then
    die "${dump##*/} needs files-$id.list.enc instead of ${manifest##*/}. $manifest_help"
  fi
fi

# Check each list against its neighbour, or a copy from the other directory.
queue_pair() {
  local list=$1 prior=$2 path=$3 folder secret=
  # The list must authenticate the named replacement. Do not read the damaged
  # neighbour a second time as an unlisted journal.
  if [[ ${journal##*/} == "journal-$prior.jsonl" && -f $journal && ! $path -ef $journal ]]; then
    if [[ -e $path || -L $path ]]; then
      say "Checking the named journal-$prior.jsonl against the list in place of its neighbour."
      paired+=("$path")
    fi
    path=$journal
  fi
  for folder in "${folders[@]}"; do
    [ ! -f "$path" ] || break
    path=$folder/journal-$prior.jsonl
  done
  [ -f "$path" ] || die "Missing journal-$prior.jsonl. Put an intact local copy with that name beside its list. Download journal-$prior.jsonl from the backup bucket if available. Erasures recorded only there may otherwise be lost."
  if [[ $list == *.enc ]]; then
    if [ -z "$key" ]; then
      list_advice "$list"
      die "Supply the original BACKUP_KEY_FILE for ${list##*/}. $journal_help"
    fi
    secret=$key
  fi
  if [[ $prior == "$journal_stamp" && $journal -ef $path ]]; then selected_checked=yes; fi
  ids+=("$prior")
  inputs+=("$secret" "$list" "$path")
  paired+=("$path")
}

join_journals() {
  local folder path prior list facts bytes hash checked selected_checked=no selected_list=
  local ids=() inputs=() check=() paired=() unlisted=() later=() copies_help=
  if [ -n "$manifest" ]; then
    facts=$(archive_facts "$dump") || die "Cannot read the dump. $dump_help"
    read -r bytes hash <<<"$facts"
    check=(--dump "$bytes" "$hash")
    queue_pair "$manifest" "$id" "$dump_dir/journal-$id.jsonl" || return 1
  fi
  for list in "${lists[@]}"; do
    folder=${list%/*}
    prior=${list##*/files-}
    prior=${prior%.enc}
    prior=${prior%.list}
    [[ $prior =~ $stamp_pattern ]] || continue
    manifest_for "$folder" "$prior" >/dev/null ||
      die "Ambiguous lists files-$prior.list and files-$prior.list.enc. Keep only the intact matching list in that folder"
    if [[ $prior == "$journal_stamp" ]]; then selected_list=$list; fi
    [ "$list" = "$manifest" ] || queue_pair "$list" "$prior" "$folder/journal-$prior.jsonl" || return 1
  done
  [ -f "$journal" ] && [ ! -L "$journal" ] || die "no deletion journal for ${dump##*/} (expected ${journal_name:-journal-$id.jsonl}). Nothing was stopped. Supply an intact journal no older than the dump as the second argument. $journal_help"
  if [[ -n $manifest || $id =~ $stamp_pattern ]]; then
    [[ $journal_stamp =~ $stamp_pattern && ! $journal_stamp < $id ]] ||
      die "invalid or older deletion journal ${journal##*/}. Select journal-STAMP.jsonl with a stamp no earlier than the dump. $journal_help"
  fi
  if [ -n "$selected_list" ] && [ "$selected_checked" = no ]; then
    queue_pair "$selected_list" "$journal_stamp" "$journal" || return 1
  fi
  for path in "${journals[@]}"; do
    prior=${path##*/journal-}
    prior=${prior%.jsonl}
    [[ $prior =~ $stamp_pattern && ! $path -ef $journal ]] || continue
    for checked in "${paired[@]}"; do [[ $path != "$checked" && ! $path -ef $checked ]] || continue 2; done
    say "warning: ${path##*/} has no matching list. Restore files-$prior.list or files-$prior.list.enc if available to verify completeness."
    if [[ $prior > $journal_stamp ]]; then
      later+=("$path")
    else
      unlisted+=("$path")
      ids+=("?$prior")
    fi
  done
  if [ -z "$selected_list" ]; then
    say "warning: the selected deletion journal could not be verified (${journal##*/}). Put the original matching .list or .list.enc beside it if available. With a backup bucket, download files-$journal_stamp.list.enc to check it."
    if [[ $journal_stamp =~ $stamp_pattern ]]; then ids+=("-$journal_stamp"); else ids+=(-); fi
    unlisted+=("$journal")
  fi
  for path in "${later[@]}"; do
    prior=${path##*/journal-}
    ids+=("?${prior%.jsonl}")
    unlisted+=("$path")
  done
  local message status=0
  restore_frames "" "${inputs[@]}" "${unlisted[@]}" |
    file_cli check --journals "${check[@]}" "${ids[@]}" "${missing[@]}" 2>"$notes" |
    cat 2>/dev/null >"$replay" || status=$?
  while IFS= read -r message; do
    if [[ $message =~ ^Download\ journal- ]]; then
      say "Replace the named journal with an intact local copy. $message from the backup bucket if available."
      continue
    fi
    say "$message"
    [[ $message != '{'*'"missing":'[1-9]* ]] || missing_copies=yes
    if [[ $message == "Local copy "* || $message == "Missing Local copy "* ]]; then
      journal_help="Check the named copies in BACKUP_DIR/files against ${manifest##*/}."
      copies_help=$journal_help
    elif [ "$message" = "Dump does not match its file list" ]; then
      journal_help="${dump##*/} does not match ${manifest##*/}. $dump_help $manifest_help"
    elif [[ $message == "Unknown journal field"* ]]; then
      journal_help="Use a release that understands the journal format, or restore an intact local copy."
    elif [[ $message == "Absent from live storage: "* ]]; then
      absent_files=yes
      # A set can lack copies and live files at once: both need their advice.
      journal_help="${copies_help:+$copies_help }These files were already missing from live storage when ${manifest##*/} was made. Add --allow-missing-files to restore without them, or restore the newer full set."
    fi
    if [[ $message =~ ^List\ does\ not\ match\ journal-([0-9TZ.]+)\.jsonl$ ]]; then
      prior=${BASH_REMATCH[1]}
      journal_help="Replace journal-$prior.jsonl with an intact local copy of the same name, or retrieve it from the backup bucket if available."
      if [[ ! $prior < $id ]]; then
        journal_help+=" You can also pass the path as the second argument to use a same-name copy in another folder. The list must confirm it."
      fi
      journal_help+=" Without an intact copy, erasures missing from every readable journal may be lost."
      if [[ $prior != "$id" ]]; then
        for list in "${lists[@]}"; do
          [[ ${list##*/} == "files-$prior.list" || ${list##*/} == "files-$prior.list.enc" ]] || continue
          journal_help+=" Move only ${list##*/} outside both folders and leave journal-$prior.jsonl in place. Select another intact journal no older than the dump."
          journal_help+=" Without its list, this journal joins the others if readable, but its completeness cannot be checked. If damaged, any unconfirmed entry will block the restore. Return the list before the next backup to protect its file copies."
          break
        done
      fi
      continue
    fi
    [[ $message =~ ^Invalid\ files-([0-9TZ.]+)\.list ]] || continue
    for list in "${lists[@]}"; do
      if [ "${list##*/}" = "${message#Invalid }" ]; then list_advice "$list"; break; fi
    done
  done <"$notes"
  return "$status"
}

notes=$(mktemp 2>/dev/null) || die "cannot prepare the deletion journal"
current=$(mktemp 2>/dev/null) || die "cannot prepare the deletion journal"
replay=$(mktemp 2>/dev/null) || die "cannot prepare the deletion journal"
limit_mark=$(mktemp 2>/dev/null) || die "cannot prepare the deletion journal"
missing_copies=no
absent_files=no
join_journals || {
  status=$?
  file_error "$status"
  if [ "$status" = 20 ]; then
    # Files absent from live storage have their own advice below.
    if [ "$missing_copies" = yes ] || [ "$absent_files" = no ]; then
      say "file check failed before stopping the application. Use --allow-missing-files only for missing copies"
    else
      say "file check failed before stopping the application."
    fi
  fi
  die "deletion journal check failed before stopping the application. $journal_help"
}

check_journal_size "$replay" "the joined deletion journal"
if [ -z "$scratch" ]; then
  snapshot=$(mktemp 2>/dev/null) || die "cannot prepare the live deletion journal"
  file_cli probe --snapshot </dev/null | cat 2>/dev/null >"$snapshot" ||
    die "cannot verify live storage and journal/deletions.jsonl. Check listing and read permissions, size and contents. Nothing was stopped"
fi
remove_unfinished_dumps
psql -c 'SELECT 1' >/dev/null ||
  die "the database server does not answer; nothing was touched. Start it: $prefix up -d --wait postgres"
# A full disk stops the database server, the live database with it: room for the copy first. The
# live size, and four times the dump for one that holds more than the live database does.
size=$(psql -c "SELECT coalesce(sum(pg_database_size(oid)), 0)::bigint FROM pg_database WHERE datname = 'wedding'")
dump_size=$(wc -c 2>/dev/null <"$dump") || die "cannot read the dump. $dump_help"
need=$(((size + 4 * dump_size) / 1024 + 131072))
free=$(compose exec -T postgres df -Pk /var/lib/postgresql/data </dev/null | awk 'NR == 2 { print $4 }')
[ -z "$free" ] || [ "$free" -ge "$need" ] ||
  die "no room in the database volume for the copy: $((free / 1024)) MB free, $((need / 1024)) MB wanted; nothing was touched"
left=$(psql -c "SELECT datname FROM pg_database WHERE datname ~ '^wedding_(restore|replaced)_'" || true)
for name in $left; do
  [[ $name != wedding_re* ]] || say "warning: an earlier restore left $name; once you do not need it:" \
    "  $(sql_command "DROP DATABASE \"$name\" WITH (FORCE)")"
done

echo "Checking the dump; the live database is not touched."
created=yes
[ -z "$scratch" ] || drop "$target"
psql -c "CREATE DATABASE \"$target\"" || die "no database could be created for the copy"
plain "$dump" | compose exec -T postgres pg_restore -U wedding -d "$target" --no-owner --exit-on-error ||
  die "the dump cannot be restored: wrong BACKUP_KEY_FILE, a damaged file, not a dump, no space left or a stopped server. $dump_help"
# Any other database would restore as well as ours does, another Prisma application's too: ours has
# our first migration and core tables. Asked before our migrations touch the copy.
unchecked="the restored copy could not be checked: does the database server answer? Nothing was touched"
first_migration=20261223011521_init
ours=$(psql -d "$target" -c "SELECT count(to_regclass(format('public.%I', name))) = 5
  FROM unnest(ARRAY['_prisma_migrations', 'User', 'Wedding', 'Guest', 'DeletionRequest']) AS name") ||
  die "$unchecked"
if [ "$ours" = t ]; then
  # Read through jsonb: a foreign table with other columns or types answers "no", not an error.
  ours=$(psql -d "$target" -c "SELECT count(*) > 0 FROM \"_prisma_migrations\" m
    WHERE to_jsonb(m) ->> 'migration_name' = '$first_migration'
      AND to_jsonb(m) ->> 'finished_at' IS NOT NULL AND to_jsonb(m) ->> 'rolled_back_at' IS NULL") ||
    die "$unchecked"
fi
[ "$ours" = t ] || die "${dump##*/} is not a dump of this application. Supply an intact application dump"
on_copy migrate </dev/null ||
  die "the restored copy could not be migrated"

import_and_replay="node $cli/journal.cli.js import || exit 1; exec node $cli/replay.cli.js"

replay_on_copy() {
  local verified=$1 command=$import_and_replay
  shift
  # An empty journal has nothing to import: what is left is the replay of the restored requests.
  [ -s "$verified" ] || command="exec node $cli/replay.cli.js"
  on_copy "$@" worker sh -c "$command" 2>/dev/null <"$verified" || replay_status=$?
  # 75 still requires a complete database. Compare against the same private input as import.
  [ "$replay_status" = 0 ] || [ "$replay_status" = 75 ] ||
    die "the deletion journal could not be replayed (exit $replay_status)"
  frames "" "$verified" | file_cli verify-replay ||
    die "could not confirm that the restored database matches the verified deletion journal. Check storage responses for journal/deletions.jsonl and repeat the restore"
}

if [ -n "$scratch" ]; then
  # A rehearsal must not touch the live files or queues.
  replay_on_copy "$replay" -e STORAGE_DRIVER=fs -e STORAGE_DIR=/tmp/replay \
    -e ALLOW_LOCAL_STORAGE=true -e REDIS_URL=redis://redis:6379/15
  [ "$replay_status" = 0 ] || die "the deletion journal could not be replayed"
  put_back --rehearsal || die "the file copies could not be verified"
  echo "Restored into $scratch. The live database was not touched. Drop $scratch when done."
  finished=yes
  exit 0
fi

echo "The dump is good. Stopping the application and saving the live database."
record_writer || die "could not record the restore run"
writer=yes
stopped=yes
within "$step_seconds" "stopping the application"
compose stop web api worker </dev/null || die "the application could not be stopped"
within "$step_seconds" "reading the live deletion journal"
# What the live system knows may be newer than any backup.
# Export prints the stored journal joined with the database (a missing object is an empty
# journal), even if a replacement database has no tables: then it says Not synced. A failed read
# cannot be waived.
{ export_live_journal "$IMAGE_TAG" --pull never </dev/null >"$current" 2>"$notes"; } 2>/dev/null ||
  die "could not read the live deletion journal (journal/deletions.jsonl). Check storage permissions, restore an intact regular file if damaged and check temporary space. Repeat the restore when storage answers"
check_journal_size "$current" "live journal/deletions.jsonl"
frames "" "$current" | file_cli probe --export >/dev/null ||
  die "cannot verify the exported deletion journal against live storage. Check storage and retry"
if [ ! -s "$current" ]; then
  say "warning: journal/deletions.jsonl exported no entries. Check storage if you expected live erasures."
fi
sync_status=0
grep '^Not synced' "$notes" >/dev/null 2>&1 || sync_status=$?
if [ "$sync_status" -gt 1 ]; then die "cannot read the journal/deletions.jsonl export status. Check temporary storage"; fi
if [ "$sync_status" = 0 ]; then
  within "$step_seconds" "reading live deletion requests"
  absent=$(psql -d wedding -c "SELECT to_regclass('public.\"DeletionRequest\"') IS NULL") ||
    die "could not check for live deletion requests"
  if [ "$absent" = f ]; then
    absent=$(psql -d wedding -c 'SELECT NOT EXISTS (SELECT 1 FROM public."DeletionRequest")') ||
      die "could not read live deletion requests"
  fi
  # The export names the class of the error, which tells the store from the database.
  cause=$(sed -n '/^Not synced: /{s/^Not synced: \([A-Za-z][A-Za-z0-9_]\{0,63\}\)$/ (\1)/p;q;}' "$notes" 2>/dev/null) || cause=
  [ "$absent" = t ] || die "the current deletion journal could not be brought up to date$cause. Check journal/deletions.jsonl permissions, the storage's conditional writes (README) and the database"
  say "warning: the live database has no deletion requests; going on with the stored journal"
fi
# It still holds everything erased since: encrypted like any dump, and pruned by backup.sh.
# Saving, putting back and recovery grow with the data and get more time than the other steps.
within $((step_seconds * 8)) "saving the live database"
dump_database "$directory/before-restore-$stamp.dump" "$key" </dev/null >/dev/null ||
  die "the live database could not be saved and read back (space in the backup directory? If there is no 'wedding' database, create an empty one first)"

echo "Saved the live database. Replaying the deletion journal on the restored copy."
within "$step_seconds" "checking the live deletion journal"
frames "" "$replay" "$snapshot" "$current" | file_cli check --live --snapshot | cat 2>/dev/null >"$notes" ||
  die "the live deletion journal could not be checked against the backup (journal/deletions.jsonl). Check temporary storage and compare the live journal with intact local copies before retrying"
check_journal_size "$notes" "the joined live deletion journal"
within "$step_seconds" "replaying the deletion journal"
replay_on_copy "$notes"

within $((step_seconds * 8)) "putting back files"
put_back || die "files could not be restored"

echo "Putting the restored database in place of the live one."
swapping=yes
within "$step_seconds" "swapping the databases"
swap "$replaced" "$target" || die "the restored database could not take the place of the live one"
within "$(start_limit "$step_seconds")" "starting the application"
start_status=0
compose up -d --wait --wait-timeout "$step_seconds" --no-build --pull never </dev/null || start_status=$?
# Also after an error of Compose's own: a service still starting is the same limit. Not when the
# client was stopped, as Docker did not answer then.
[[ $start_status == 124 || $start_status == 137 ]] || started "$step_seconds" || start_status=1
[ "$start_status" = 0 ] || die "the application did not start on the restored database"
committed=yes
within "" ""
finish_writer || exit 1
drop "$replaced" ||
  say "warning: the previous database is still there, drop it:" \
    "  $(sql_command "DROP DATABASE \"$replaced\" WITH (FORCE)")"

# Exports made since the dump are in the storage but not in the restored database: no later
# withdrawal of a diet note would find them. Never in a rehearsal, whose database is not the one
# the storage belongs to.
reconciled=yes
run_once --pull never worker node $cli/reconcile.cli.js </dev/null || reconciled=no

# A disk that filled after the swap stops the database: not to be taken for a storage failure.
answers=yes
psql -d wedding -c 'SELECT 1' >/dev/null || answers=no
if [ "$answers" = no ]; then
  finished=yes
  also=
  [ "$reconciled" = yes ] || also=" Whether the storage is failing too cannot be told."
  [ "$replay_status" = 0 ] || also=" The storage did not confirm every removal either."
  say "error: restored and started, but the database server no longer answers.$also" \
    "Next, free its disk if that is full, then:" "  $prefix up -d --wait postgres" "  $start_command"
  [ "$replay_status" = 0 ] || say "  $(run_command replay)"
  [ "$replay_status" = 0 ] && [ "$reconciled" = yes ] || say "  $(run_command reconcile)"
  exit 1
fi
if [ "$replay_status" != 0 ] || [ "$reconciled" = no ]; then
  finished=yes
  say "error: restored and started, but the storage did not confirm every removal." \
    "Next, when the storage answers again:"
  [ "$replay_status" = 0 ] || say "  $(run_command replay)"
  say "  $(run_command reconcile)"
  exit 1
fi
echo "Restored and started. Run scripts/smoke/smoke.sh."
