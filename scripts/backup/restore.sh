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
[ -f "$dump" ] || die "usage: restore.sh <dump> [journal] [--yes]"
journal_help="Restore damaged files from an intact local copy or a backup bucket if available. Naming another journal alone cannot repair a damaged pair. Missing later erasures may bring deleted data back."
manifest_help="Put the original matching list beside the dump from an intact local copy or a backup bucket if available. Keep only one matching list."
dump_dir=$(dirname "$dump")
journal=${files[1]:-}
stamp_pattern='^[0-9]{8}T[0-9]{6}Z([.][0-9]{1,9})?$'
folders=("$dump_dir")
if [ -n "$journal" ]; then
  journal_dir=$(dirname "$journal")
  if [[ ! $journal_dir -ef $dump_dir ]]; then folders+=("$journal_dir"); fi
fi
journals=()
lists=()
for folder in "${folders[@]}"; do
  list_backup_directory "$folder" || die "cannot list the dump or journal directory. Nothing was stopped"
  for path in "${backup_entries[@]}"; do
    case ${path##*/} in
      journal-*.jsonl) journals+=("$path") ;;
      files-*.list|files-*.list.enc) lists+=("$path") ;;
    esac
  done
done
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

use_release api worker web migrate
key=$(backup_key)
if [[ $dump == *.enc ]]; then
  [ -s "$key" ] || die "BACKUP_KEY_FILE is needed to read an encrypted dump; nothing was touched"
fi
psql() { compose exec -T postgres psql -U wedding -d postgres -v ON_ERROR_STOP=1 -qtA "$@" </dev/null; }
cli=apps/api/dist/modules/privacy

# Commands for a person to run, as this script would run them.
prefix=$(printf 'IMAGE_TAG=%q ENV_FILE=%q docker compose --env-file %q' \
  "$IMAGE_TAG" "$ENV_FILE" "$ENV_FILE")$(printf ' %q' "${compose_files[@]}")
if [ "$stack_target" = production ]; then prefix="IMAGE_PREFIX=$image_prefix $prefix"; fi
start_command="$prefix up -d --wait --no-build --pull never"
run_command() { printf '%s run --rm --no-deps --pull never worker node %s/%s.cli.js' "$prefix" "$cli" "$1"; }
sql_command() { printf "%s exec -T postgres psql -U wedding -d postgres -c '%s'" "$prefix" "$1"; }

# swap <new name of the live database> <the database that becomes live>
swap() {
  psql -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity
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
  frames "$list_key" "$manifest" |
    file_cli restore "$id" "$@" "${missing[@]}" || status=$?
  if [ "$status" != 0 ]; then file_error "$status"; return 1; fi
}

finish_writer() {
  [ "$writer" = yes ] || return 0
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
  local status=$? swapped
  set +e
  trap '' INT TERM HUP PIPE
  exec 1>&3 2>&4
  [ "$status" != 130 ] || say "Interrupted."
  [ "$status" != 143 ] || say "Terminated."
  # Nothing may cut the putting back short: a session of its own keeps a second Ctrl+C away, and a
  # file takes the messages, as whatever read ours (tee) may have gone with the first one.
  log=$(mktemp 2>/dev/null) || log=/dev/null
  compose() {
    local code
    { setsid -w docker compose --env-file "$ENV_FILE" "${compose_files[@]}" "$@" 2>"$log"; } 2>/dev/null
    code=$?
    cat "$log" >&2 2>/dev/null
    return "$code"
  }
  rm -f "$current" "$notes" "$replay" "$directory/before-restore-$stamp.dump${key:+.enc}.partial" 2>/dev/null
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
    if ! compose up -d --wait --no-build --pull never </dev/null; then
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
  local bytes
  bytes=$(stat -Lc %s -- "$1" 2>/dev/null) || die "cannot check the size of $2"
  [ "$bytes" -le "$journal_limit" ] || die "$2 is too large for this release (limit $((journal_limit / 1048576)) MiB)"
}

# Check both directories before recovery, even for unselected or unreadable snapshots.
for path in "${journals[@]}"; do
  [ -f "$path" ] || continue
  check_journal_size "$path" "${path##*/}"
done
if [ -f "$journal" ]; then check_journal_size "$journal" "${journal##*/}"; fi

if [ -z "$scratch" ]; then
  mkdir -p "$directory" 2>/dev/null || die "cannot prepare the backup directory"
fi
backup_entries=()
if [ -d "$directory" ]; then
  list_backup_directory "$directory" || die "cannot list the backup directory. Nothing was stopped"
fi
if [ -z "$scratch" ]; then
  stop_writer || die "could not stop containers of an interrupted restore. Check Docker"
  if ! prepare_copies 2>/dev/null || ! recover_files; then
    die "file recovery did not finish. Check the database and storage before retrying"
  fi
fi

# Starting the application again recreates Caddy from the present Compose file. On a host that
# refuses its settings the site would stay down, so this is asked before anything is stopped. A
# rehearsal never starts anything. The images of the release were found just above.
if [ -z "$scratch" ]; then
  check_proxy_settings "$IMAGE_TAG" ||
    die 'nothing was restored and nothing was stopped. Use a server that allows this setting (README, Production) or release without it.'
fi

id=${dump##*/}
id=${id#db-}
id=${id%.enc}
id=${id%.dump}

journal_stamp=${journal##*/}
journal_stamp=${journal_stamp#journal-}
journal_stamp=${journal_stamp%.jsonl}
manifest=$(manifest_for "$dump_dir" "$id") || die "ambiguous or invalid file manifest; nothing was stopped. $manifest_help"
list_key=
if [ -z "$manifest" ]; then
  [ "$without" = yes ] || die "no file manifest. Add --without-files to restore only the database and journal. Missing uploads will not be recovered"
  say "warning: restoring without files. Missing uploads will not be recovered"
else
  [ "$without" = no ] || die "--without-files is only for a dump with no manifest"
  if [[ $manifest == *.enc ]]; then
    [ -n "$key" ] && [[ $dump == *.enc ]] || die "check BACKUP_KEY_FILE and the encrypted backup. $manifest_help"
    list_key=$key
  elif [[ $dump == *.enc ]]; then
    die "an encrypted dump needs an encrypted file manifest. $manifest_help"
  fi
fi

# Check each list against its neighbour, or a copy from the other directory.
queue_pair() {
  local list=$1 prior=$2 path=$3 folder secret=
  # The list must authenticate the named replacement. Do not read the damaged
  # neighbour a second time as an unlisted journal.
  if [[ ${journal##*/} == "journal-$prior.jsonl" && -f $journal && ! $path -ef $journal ]]; then
    if [ -f "$path" ]; then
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
    [ -n "$key" ] || return 1
    secret=$key
  fi
  if [[ $prior == "$journal_stamp" && $journal -ef $path ]]; then selected_checked=yes; fi
  ids+=("$prior")
  inputs+=("$secret" "$list" "$path")
  paired+=("$path")
}

join_journals() {
  local folder path prior list facts bytes hash checked selected_checked=no selected_list=
  local ids=() inputs=() check=() paired=() unlisted=() later=()
  if [ -n "$manifest" ]; then
    facts=$(archive_facts "$dump") || return 1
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
    manifest_for "$folder" "$prior" >/dev/null || return 1
    if [[ $prior == "$journal_stamp" ]]; then selected_list=$list; fi
    [ "$list" = "$manifest" ] || queue_pair "$list" "$prior" "$folder/journal-$prior.jsonl" || return 1
  done
  [ -f "$journal" ] || die "no deletion journal; nothing was stopped. Supply an intact journal no older than the dump as the second argument. $journal_help"
  if [[ -n $manifest || $id =~ $stamp_pattern ]]; then
    [[ $journal_stamp =~ $stamp_pattern && ! $journal_stamp < $id ]] ||
      die "invalid or older deletion journal. Select journal-STAMP.jsonl with a stamp no earlier than the dump. $journal_help"
  fi
  if [ -n "$selected_list" ] && [ "$selected_checked" = no ]; then
    queue_pair "$selected_list" "$journal_stamp" "$journal" || return 1
  fi
  for path in "${journals[@]}"; do
    prior=${path##*/journal-}
    prior=${prior%.jsonl}
    [[ $prior =~ $stamp_pattern && ! $path -ef $journal ]] || continue
    for checked in "${paired[@]}"; do [[ ! $path -ef $checked ]] || continue 2; done
    if [[ $prior > $journal_stamp ]]; then
      later+=("$path")
    else
      unlisted+=("$path")
      ids+=("?$prior")
    fi
  done
  if [ -z "$selected_list" ]; then
    say "warning: the selected deletion journal could not be verified. Put the original matching .list or .list.enc beside it if available. With a backup bucket, download files-$journal_stamp.list.enc to check it."
    if [[ $journal_stamp =~ $stamp_pattern ]]; then ids+=("-$journal_stamp"); else ids+=(-); fi
    unlisted+=("$journal")
  fi
  for path in "${later[@]}"; do
    prior=${path##*/journal-}
    ids+=("?${prior%.jsonl}")
    unlisted+=("$path")
  done
  local message status=0
  { frames "" "${inputs[@]}" && unlisted_journal_frames "$journal" "$current" "${unlisted[@]}"; } |
    file_cli check --journals "${check[@]}" "${ids[@]}" "${missing[@]}" 2>"$notes" |
    cat 2>/dev/null >"$replay" || status=$?
  while IFS= read -r message; do
    if [[ $message =~ ^Download\ journal- ]]; then
      say "Replace the named journal with an intact local copy. $message from the backup bucket if available."
      continue
    fi
    say "$message"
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
    prior=${BASH_REMATCH[1]}
    if [[ $prior == "$id" ]]; then
      journal_help=$manifest_help
    elif [[ $prior != "$journal_stamp" ]]; then
      journal_help="Move only the named list out of its folder and leave journal-$prior.jsonl in place. Keep the list outside both folders. The journal's entries will be joined without a list. If the journal is damaged, any unconfirmed entry will block the restore."
    fi
  done <"$notes"
  return "$status"
}

notes=$(mktemp 2>/dev/null) || die "cannot prepare the deletion journal"
current=$(mktemp 2>/dev/null) || die "cannot prepare the deletion journal"
replay=$(mktemp 2>/dev/null) || die "cannot prepare the deletion journal"
join_journals || {
  status=$?
  file_error "$status"
  if [ "$status" = 20 ]; then say "file check failed before stopping the application. Use --allow-missing-files only for missing copies"; fi
  die "deletion journal check failed before stopping the application. $journal_help"
}

check_journal_size "$replay" "the joined deletion journal"
remove_unfinished_dumps
psql -c 'SELECT 1' >/dev/null ||
  die "the database server does not answer; nothing was touched. Start it: $prefix up -d --wait postgres"
# A full disk stops the database server, the live database with it: room for the copy first. The
# live size, and four times the dump for one that holds more than the live database does.
size=$(psql -c "SELECT coalesce(sum(pg_database_size(oid)), 0)::bigint FROM pg_database WHERE datname = 'wedding'")
dump_size=$(wc -c 2>/dev/null <"$dump") || die "cannot read the dump"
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
  die "the dump cannot be restored: wrong BACKUP_KEY_FILE, a damaged file, not a dump, no space left or a stopped server"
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
[ "$ours" = t ] || die "this is not a dump of this application; nothing was touched"
on_copy migrate </dev/null ||
  die "the restored copy could not be migrated"

import_and_replay="node $cli/journal.cli.js import || exit 1; exec node $cli/replay.cli.js"

if [ -n "$scratch" ]; then
  # A rehearsal must not touch the live files or queues.
  on_copy -e STORAGE_DRIVER=fs -e STORAGE_DIR=/tmp/replay \
    -e ALLOW_LOCAL_STORAGE=true -e REDIS_URL=redis://redis:6379/15 worker sh -c "$import_and_replay" 2>/dev/null <"$replay" ||
    die "the deletion journal could not be replayed"
  put_back --rehearsal || die "the file copies could not be verified"
  echo "Restored into $scratch. The live database was not touched. Drop $scratch when done."
  finished=yes
  exit 0
fi

echo "The dump is good. Stopping the application and saving the live database."
record_writer || die "could not record the restore run"
writer=yes
stopped=yes
compose stop web api worker </dev/null || die "the application could not be stopped"
# What the live system knows may be newer than any backup.
# Export always reads storage last (a missing object is an empty journal), even if sync
# failed because a replacement database has no tables. A failed read cannot be waived.
{ run_once --pull never worker node $cli/journal.cli.js export </dev/null >"$current" 2>"$notes"; } 2>/dev/null ||
  die "could not read the live deletion journal. Repeat the restore when storage answers"
check_journal_size "$current" "live journal/deletions.jsonl"
cat "$notes" >&2 2>/dev/null || die "cannot read the journal export status"
if grep -q '^Not synced' "$notes"; then
  absent=$(psql -d wedding -c "SELECT to_regclass('public.\"DeletionRequest\"') IS NULL") ||
    die "could not check for live deletion requests"
  if [ "$absent" = f ]; then
    absent=$(psql -d wedding -c 'SELECT NOT EXISTS (SELECT 1 FROM public."DeletionRequest")') ||
      die "could not read live deletion requests"
  fi
  [ "$absent" = t ] || die "the current deletion journal could not be brought up to date"
  say "warning: the live database has no deletion requests; going on with the stored journal"
fi
# It still holds everything erased since: encrypted like any dump, and pruned by backup.sh.
dump_database "$directory/before-restore-$stamp.dump" "$key" </dev/null >/dev/null ||
  die "the live database could not be saved and read back (space in the backup directory? If there is no 'wedding' database, create an empty one first)"

echo "Saved the live database. Replaying the deletion journal on the restored copy."
frames "" "$replay" "$current" | file_cli check --live | cat 2>/dev/null >"$notes" ||
  die "the live deletion journal could not be checked against the backup (journal/deletions.jsonl)"
check_journal_size "$notes" "the joined live deletion journal"
on_copy worker sh -c "$import_and_replay" 2>/dev/null <"$notes" || replay_status=$?
# 75: the database is done, only the storage did not confirm every removal.
[ "$replay_status" = 0 ] || [ "$replay_status" = 75 ] ||
  die "the deletion journal could not be replayed (exit $replay_status)"

put_back || die "files could not be restored"

echo "Putting the restored database in place of the live one."
swapping=yes
swap "$replaced" "$target" || die "the restored database could not take the place of the live one"
compose up -d --wait --no-build --pull never </dev/null || die "the application did not start on the restored database"
committed=yes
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
