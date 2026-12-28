#!/usr/bin/env bash
# Keep the dump and deletion journal for 30 days. Production also requires an off-site copy.
set +x
set -euo pipefail
umask 077
source "$(dirname "$0")/../deploy/lib.sh"
lock_production

directory=
keep=30
# Name the backup only after the lock, in the order journals are exported.
stamp=$(date -u +%Y%m%dT%H%M%SZ.%N)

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
  fi
  [ -n "$monitor" ] || return 0
  # The exit trap also runs when the static check rejects the monitoring URL.
  if ! [[ $monitor =~ ^https?://[a-zA-Z0-9._:/@+=,%\&~-]+$ ]]; then
    echo "warning: skipped invalid BACKUP_PING_URL" >&2
    return 0
  fi
  # Success is only a run that got to its end.
  [ "$status" = 0 ] && [ "$complete" = yes ] || suffix=/fail
  printf 'url = "%s"\n' "$monitor$suffix" |
    curl -q --config - --fail --silent --max-time 20 --retry 3 -o /dev/null >/dev/null 2>&1 ||
    echo "warning: the monitoring address did not answer" >&2
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
trap 'exit 141' PIPE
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
if ! run_once worker node apps/api/dist/modules/privacy/journal.cli.js export \
  >"$journal.partial" 2>"$notes" || grep -q '^Not synced' "$notes"; then
  die "the deletion journal could not be synced. Check storage and retry the backup"
fi
rm -f "$notes"
# restore.sh takes the newest journal: a half-written one must never be it.
mv "$journal.partial" "$journal"
echo "Written $dump and $journal"

if [ -n "$bucket" ]; then
  access_id=$(env_value BACKUP_S3_ACCESS_KEY_ID)
  access_secret=$(env_value BACKUP_S3_SECRET_ACCESS_KEY)
  region=$(env_value BACKUP_S3_REGION)
  endpoint=$(env_value BACKUP_S3_ENDPOINT)
  network=$(env_value BACKUP_DOCKER_NETWORK)

  s3() {
    AWS_ACCESS_KEY_ID=$access_id AWS_SECRET_ACCESS_KEY=$access_secret AWS_DEFAULT_REGION=${region:-us-east-1} \
      docker run --rm --network "${network:-bridge}" -v "$directory:/backup:ro" \
      -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_DEFAULT_REGION \
      amazon/aws-cli:2.31.11 ${endpoint:+--endpoint-url "$endpoint"} s3 "$@" 2>/dev/null ||
      die "backup upload failed. Check BACKUP_S3_BUCKET and its permissions"
  }

  s3 cp --only-show-errors "/backup/$(basename "$dump")" "s3://$bucket/" >/dev/null
  s3 cp --only-show-errors "/backup/$(basename "$journal")" "s3://$bucket/" >/dev/null
  cutoff=$(date -u -d "$keep days ago" +%Y%m%dT%H%M%SZ)
  s3 ls "s3://$bucket/" | awk '{print $4}' | while read -r name; do
    if [[ $name =~ ^(db|journal)-([0-9]{8}T[0-9]{6}Z)\. ]] && [[ ${BASH_REMATCH[2]} < $cutoff ]]; then
      s3 rm --only-show-errors "s3://$bucket/$name" </dev/null >/dev/null
    fi
  done
  echo "Uploaded to s3://$bucket/"
fi

find "$directory" -maxdepth 1 -type f \
  \( -name 'db-*' -o -name 'journal-*' -o -name 'before-restore-*' \) -mtime +"$keep" -delete
# The backup is complete: a signal from here on changes nothing.
trap '' INT TERM HUP PIPE
complete=yes
