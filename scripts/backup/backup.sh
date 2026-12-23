#!/usr/bin/env bash
# Daily: a Postgres dump and a copy of the deletion journal, locally and, when configured, in a
# separate bucket; both are kept 30 days. Run by cron, see README. Not agreed with the owner.
set -euo pipefail
umask 077
source "$(dirname "$0")/../deploy/lib.sh"

directory=$(env_value BACKUP_DIR)
directory=${directory:-$ROOT/var/backups}
keep=30
stamp=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$directory"

dump="$directory/db-$stamp.dump"
compose exec -T postgres pg_dump -U wedding -Fc wedding >"$dump.partial"
# A dump that cannot be listed cannot be restored either.
compose exec -T postgres pg_restore --list <"$dump.partial" >/dev/null
mv "$dump.partial" "$dump"

journal="$directory/journal-$stamp.jsonl"
compose run --rm -T --no-deps worker node apps/api/dist/modules/privacy/journal.cli.js export \
  >"$journal"

key=$(env_value BACKUP_KEY_FILE)
if [ -n "$key" ]; then
  [ -s "$key" ] || die "BACKUP_KEY_FILE is empty or missing"
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:$key" -in "$dump" \
    -out "$dump.enc"
  rm "$dump"
  dump="$dump.enc"
fi
echo "Written $dump and $journal"

bucket=$(env_value BACKUP_S3_BUCKET)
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

find "$directory" -maxdepth 1 -type f \( -name 'db-*' -o -name 'journal-*' \) \
  -mtime +"$keep" -delete
