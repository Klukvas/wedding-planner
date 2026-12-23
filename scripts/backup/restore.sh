#!/usr/bin/env bash
# Restores a dump and then replays the deletion journal, so deleted people stay deleted.
# usage: scripts/backup/restore.sh <db-*.dump[.enc]> [journal-*.jsonl]
#        add --yes to overwrite the live database (the application is stopped meanwhile)
#        set RESTORE_DB=name to rehearse into a scratch database; nothing live is touched
# The newest journal next to the dump is used by default: it holds everything older ones do.
set -euo pipefail
umask 077
source "$(dirname "$0")/../deploy/lib.sh"

confirmed=no
files=()
for argument in "$@"; do
  if [ "$argument" = --yes ]; then confirmed=yes; else files+=("$argument"); fi
done
dump=${files[0]:-}
[ -f "$dump" ] || die "usage: restore.sh <dump> [journal] [--yes]"
journal=${files[1]:-$(find "$(dirname "$dump")" -maxdepth 1 -name 'journal-*.jsonl' | sort | tail -n 1)}
[ -f "$journal" ] || die "no deletion journal: restoring without it would bring deleted data back"

scratch=${RESTORE_DB:-}
database=${scratch:-wedding}
if [ -n "$scratch" ]; then
  [[ $scratch =~ ^[a-z][a-z0-9_]{0,40}$ && $scratch != wedding && $scratch != postgres ]] ||
    die "RESTORE_DB must be a new lower-case name"
else
  [ "$confirmed" = yes ] || die "this replaces the live database: add --yes"
fi

use_release api worker web migrate
require_key_file

plain() {
  if [[ $dump == *.enc ]]; then
    key=$(env_value BACKUP_KEY_FILE)
    [ -s "$key" ] || die "BACKUP_KEY_FILE is needed to read an encrypted dump"
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$key" -in "$dump"
  else
    cat "$dump"
  fi
}
psql() { compose exec -T postgres psql -U wedding -d postgres -v ON_ERROR_STOP=1 -qtA "$@"; }
url="postgresql://wedding:$(env_value POSTGRES_PASSWORD)@postgres:5432/$database"
cli=apps/api/dist/modules/privacy

current=
if [ -z "$scratch" ]; then
  compose stop web api worker
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  directory=$(backup_dir)
  mkdir -p "$directory"
  current=$(mktemp)
  trap 'rm -f "$current" "$directory"/*"$stamp"*.partial' EXIT
  # What the live system knows may be newer than any backup; it may also be broken.
  compose run --rm -T --no-deps worker node $cli/journal.cli.js export >"$current" ||
    echo "warning: the current journal could not be read" >&2
  # It still holds everything erased since: encrypted like any dump, and pruned by backup.sh.
  dump_database "$directory/before-restore-$stamp.dump" >/dev/null ||
    echo "warning: the current database could not be saved" >&2
fi

psql -c "DROP DATABASE IF EXISTS \"$database\" WITH (FORCE)"
psql -c "CREATE DATABASE \"$database\""
plain | compose exec -T postgres pg_restore -U wedding -d "$database" --no-owner --exit-on-error
compose run --rm -T --no-deps -e DATABASE_URL="$url" migrate

# A rehearsal must not touch the live files or queues.
isolated=()
if [ -n "$scratch" ]; then
  isolated=(-e STORAGE_DRIVER=fs -e STORAGE_DIR=/tmp/replay -e REDIS_URL=redis://redis:6379/15)
fi
cat "$journal" ${current:+"$current"} |
  compose run --rm -T --no-deps -e DATABASE_URL="$url" "${isolated[@]}" worker \
    sh -c "node $cli/journal.cli.js import && node $cli/replay.cli.js"

if [ -n "$scratch" ]; then
  echo "Restored into $scratch. Drop it when done."
  exit 0
fi

# Exports made since the dump are in the storage but not in the restored database: no later
# withdrawal of a diet note would find them. Never in a rehearsal, whose database is not the one
# the storage belongs to.
reconcile=(compose run --rm -T --no-deps -e DATABASE_URL="$url" worker node $cli/reconcile.cli.js)
reconciled=yes
"${reconcile[@]}" || reconciled=no
compose up -d --wait --no-build
[ "$reconciled" = yes ] ||
  die "restored and started, but old exports may remain: run again, in the worker container, node $cli/reconcile.cli.js"
echo "Restored and started. Run scripts/smoke/smoke.sh."
