#!/usr/bin/env bash
# Daily: a Postgres dump and a copy of the deletion journal, locally and, when configured, in a
# separate bucket; both are kept 30 days. Run by cron, see README. Not agreed with the owner.
set -euo pipefail
umask 077
source "$(dirname "$0")/../deploy/lib.sh"

directory=$(backup_dir)
keep=30
# To the nanosecond: two runs started within one second share no file name.
stamp=$(date -u +%Y%m%dT%H%M%SZ.%N)

# Told of every outcome, so that a failing or silent backup does not go unnoticed.
monitor=$(env_value BACKUP_PING_URL)
complete=no
finish() {
  local status=$? suffix=
  # Another signal must not cut the clean-up or the report short, nor may a failing step of them.
  set +e
  trap '' INT TERM HUP PIPE
  rm -f "$directory"/*"$stamp"*.partial
  remove_runs
  [ -n "$monitor" ] || return 0
  # Success is only a run that got to its end.
  [ "$status" = 0 ] && [ "$complete" = yes ] || suffix=/fail
  curl --fail --silent --show-error --max-time 20 --retry 3 -o /dev/null "$monitor$suffix" ||
    echo "warning: the monitoring address did not answer" >&2
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
trap 'exit 141' PIPE
mkdir -p "$directory"

use_release worker
require_key_file
bucket=$(env_value BACKUP_S3_BUCKET)
if [ -n "$bucket" ] && [ -z "$(env_value BACKUP_KEY_FILE)" ]; then
  die "BACKUP_KEY_FILE is required with BACKUP_S3_BUCKET: no plain dump leaves this server"
fi

remove_unfinished_dumps
dump=$(dump_database "$directory/db-$stamp.dump")

journal="$directory/journal-$stamp.jsonl"
run_once worker node apps/api/dist/modules/privacy/journal.cli.js export \
  >"$journal.partial"
# restore.sh takes the newest journal: a half-written one must never be it.
mv "$journal.partial" "$journal"
echo "Written $dump and $journal"

if [ -n "$bucket" ]; then
  AWS_ACCESS_KEY_ID=$(env_value BACKUP_S3_ACCESS_KEY_ID)
  AWS_SECRET_ACCESS_KEY=$(env_value BACKUP_S3_SECRET_ACCESS_KEY)
  AWS_DEFAULT_REGION=$(env_value BACKUP_S3_REGION)
  AWS_DEFAULT_REGION=${AWS_DEFAULT_REGION:-us-east-1}
  export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_DEFAULT_REGION
  endpoint=$(env_value BACKUP_S3_ENDPOINT)
  network=$(env_value BACKUP_DOCKER_NETWORK)

  s3() {
    docker run --rm --network "${network:-bridge}" -v "$directory:/backup:ro" \
      -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_DEFAULT_REGION \
      amazon/aws-cli:2.31.11 ${endpoint:+--endpoint-url "$endpoint"} s3 "$@"
  }

  s3 cp --only-show-errors "/backup/$(basename "$dump")" "s3://$bucket/"
  s3 cp --only-show-errors "/backup/$(basename "$journal")" "s3://$bucket/"
  cutoff=$(date -u -d "$keep days ago" +%Y%m%dT%H%M%SZ)
  s3 ls "s3://$bucket/" | awk '{print $4}' | while read -r name; do
    if [[ $name =~ ^(db|journal)-([0-9]{8}T[0-9]{6}Z)\. ]] && [[ ${BASH_REMATCH[2]} < $cutoff ]]; then
      s3 rm --only-show-errors "s3://$bucket/$name" </dev/null
    fi
  done
  echo "Uploaded to s3://$bucket/"
fi

find "$directory" -maxdepth 1 -type f \
  \( -name 'db-*' -o -name 'journal-*' -o -name 'before-restore-*' \) -mtime +"$keep" -delete
# The backup is complete: a signal from here on changes nothing.
trap '' INT TERM HUP PIPE
complete=yes
