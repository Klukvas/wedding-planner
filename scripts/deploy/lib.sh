# Shared by the deploy, smoke and backup scripts. Source it, do not run it.
set +x
source "$(dirname "${BASH_SOURCE[0]}")/production-env.sh"

# Older stands have plain files. New releases switch both names through active.
read_pointer() {
  local file=$1 target=$2 value size pair
  if [ -L "$file" ]; then
    [ "$(readlink "$file")" = "active/${file##*/}" ] || return 1
    pair=$(readlink "${file%/*}/active") || return 1
    [[ $pair = .pair-a || $pair = .pair-b ]] || return 1
    [ ! -L "${file%/*}/$pair" ] && [ ! -L "${file%/*}/$pair/${file##*/}" ] || return 1
  fi
  [ -f "$file" ] && [ -r "$file" ] || return 1
  value=$(cat "$file") || return 1
  [[ $value =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ ]] || return 1
  [[ $target == test || $value =~ ^[a-f0-9]{40}$ ]] || return 1
  # Command substitution strips trailing newlines and cannot represent NULs.
  size=$(wc -c <"$file") || return 1
  if [ "$size" -ne "${#value}" ]; then
    printf '%s\n' "$value" | cmp -s - "$file" || return 1
  fi
  printf '%s' "$value"
}

check_empty_project() {
  local project=$1 running service
  running=$(docker ps --filter "label=com.docker.compose.project=$project" \
    --format '{{.Label "com.docker.compose.service"}}') ||
    { echo "error: cannot check running containers for $project. Check Docker." >&2; return 1; }
  while IFS= read -r service; do
    case $service in
      caddy|web|api|worker|migrate)
        echo "error: $project has a running $service. Check the missing current release record." >&2
        return 1 ;;
    esac
  done <<<"$running"
}

current_release() {
  local state=$1 target=$2 path
  if [ -e "$state/current" ] || [ -L "$state/current" ]; then
    read_pointer "$state/current" "$target" ||
      { echo "error: check current and its active link in the release directory. Cannot read a valid release." >&2; return 1; }
    return
  fi
  if [ "${3:-}" != allow-first ]; then
    echo "error: no release is recorded in current. Check the release directory." >&2
    return 1
  fi
  path=$state
  while [ ! -e "$path" ] && [ ! -L "$path" ]; do path=$(dirname "$path") || return 1; done
  if [ ! -d "$path" ] || [ ! -x "$path" ] || [ ! -r "$path" ]; then
    echo "error: cannot check current in the release directory. Check directory permissions." >&2
    return 1
  fi
  for path in "$state"/{previous,active,.pair-a,.pair-b,first-backup.log} "$state"/*.json; do
    if [ -e "$path" ] || [ -L "$path" ]; then
      echo "error: missing current. Check ${path##*/} in the release directory and restore the release record." >&2
      return 1
    fi
  done
  if [ "$target" = production ]; then check_empty_project wedding-prod; fi
}

# Setup locks the settings directory. Children inherit the same open description, so a backup
# inside deploy can take this lock again without waiting for its parent.
lock_settings() {
  local folder
  folder=$(dirname "$ENV_FILE")
  if [ ! /proc/self/fd/8 -ef "$folder" ]; then exec 8<"$folder"; fi
  flock 8
}

# The runner and an empty stand need the checks before they have a settings file.
if [ "${1:-}" = --release-checks-only ]; then return 0; fi

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
export ENV_FILE=${ENV_FILE:-$ROOT/.env.production}
# The static check changes directory. It must validate the same file Compose will read.
[[ $ENV_FILE = /* ]] || ENV_FILE=$PWD/$ENV_FILE

die() {
  echo "error: $*" >&2
  exit 1
}

[ -f "$ENV_FILE" ] || die "no settings file at ENV_FILE (see README)"

if uses_test_stack "$ENV_FILE"; then
  stack_target='test'
else
  export -n ROOT
  production_environment
  stack_target=production
fi

# Stand and local runs allow overrides. Never execute the settings file.
env_value() {
  local name=$1 line
  if [ -n "${!name:-}" ]; then
    printf '%s' "${!name}"
    return
  fi
  line=$(grep -E "^${name}=" "$ENV_FILE" | tail -n 1 || true)
  line=${line#*=}
  line=${line%\"}
  printf '%s' "${line#\"}"
}

compose_files=(-f "$ROOT/docker-compose.prod.yml")
if [ "$stack_target" = test ]; then compose_files+=(-f "$ROOT/docker-compose.test.yml"); fi
compose_prefix=()
compose() {
  "${compose_prefix[@]}" docker compose --env-file "$ENV_FILE" "${compose_files[@]}" "$@"
}

# Where deploy.sh records what is running.
state_dir() {
  local directory
  directory=$(env_value RELEASE_DIR)
  printf '%s' "${directory:-$ROOT/var/releases}"
}

# An image prefix like "ghcr.io/account/name" is a repository in a registry: images come from there.
image_prefix=$(env_value IMAGE_PREFIX)
image_prefix=${image_prefix:-wedding-planner}
from_registry() { [[ $image_prefix == */* ]]; }

# Removes the images of this project except those of the running and the previous release.
remove_old_images() {
  local keep service image state running previous
  state=$(state_dir)
  running=$(current_release "$state" "$stack_target") || return 0
  if [ ! -f "$state/previous" ] ||
    { ! previous=$(read_pointer "$state/previous" "$stack_target") && ! cmp -s "$state/previous" - <<<''; }; then
    echo "warning: check previous in the release directory before pruning images" >&2
    return 0
  fi
  keep=" $running $previous "
  for service in migrate api worker web; do
    for image in $(docker images --format '{{.Repository}}:{{.Tag}}' "$image_prefix-$service"); do
      [[ $keep == *" ${image##*:} "* ]] && continue
      docker rmi "$image" >/dev/null && echo "Removed $image" ||
        echo "warning: $image is in use, not removed" >&2
    done
  done
}

# require_images <tag> <service>...
require_images() {
  local tag=$1 service
  shift
  for service in "$@"; do
    docker image inspect "$image_prefix-$service:$tag" >/dev/null 2>&1 ||
      die "image $image_prefix-$service:$tag is not here"
  done
}

# Caddy's sysctls and network mode as Compose resolves them: "sysctl name=value" and "network mode"
# lines. The resolved file holds the secrets, so nothing else leaves the pipe.
# Drain the rest of the file so Compose cannot fail on a broken pipe.
proxy_settings() {
  compose config --format json caddy | awk '
    /^  "services": \{$/ { services = 1 }
    /^  \}/ { services = 0 }
    !services || done || bad { next }
    /^    "caddy": \{$/ { caddy = 1; next }
    !caddy { next }
    /^    \}/ { done = 1; next }
    /^      "network_mode": "[^"\\]*",?$/ { split($0, part, "\""); print "network " part[4] }
    /^      "sysctls": \{$/ { sysctls = 1; next }
    sysctls && /^      \}/ { sysctls = 0 }
    sysctls {
      if ($0 !~ /^        "[^"\\]+": "[^"\\]*",?$/) { bad = 1; next }
      split($0, part, "\""); print "sysctl " part[2] "=" part[4]
    }
    END { exit !done }'
}

# probe <image> <network> [--sysctl name=value]: a container with nothing of the stack that ends at
# once. On failure prints the first line Docker said.
probe() {
  local image=$1 network=$2 said
  shift 2
  said=$(docker run --rm --pull never --network "$network" "$@" --entrypoint true "$image" 2>&1 >/dev/null) &&
    return 0
  printf '%s' "${said%%$'\n'*}"
  return 1
}

# check_proxy_settings <tag>: whether this host starts a container with Caddy's sysctls on its kind of
# network, which only shows when Caddy is recreated. Returns 1 naming a refused setting; any other
# failure stops here. Run it before anything is stopped.
check_proxy_settings() {
  local image=$image_prefix-migrate:$1 lines line network=bridge settings=() setting said plain
  docker version >/dev/null 2>&1 ||
    die 'Docker does not answer, so the network settings of Caddy cannot be checked. The running release was not touched: check Docker and retry.'
  lines=$(proxy_settings) ||
    die 'cannot read the settings of caddy from Compose. The running release was not touched: check docker-compose.prod.yml and the settings file.'
  while IFS= read -r line; do
    case $line in
      'network host' | 'network none') network=${line#network } ;;
      'sysctl '*) settings+=("${line#sysctl }") ;;
    esac
  done <<<"$lines"
  [ "${#settings[@]}" -gt 0 ] || return 0
  docker image inspect "$image" >/dev/null 2>&1 ||
    die "image $image is not here, so the network settings of Caddy cannot be checked. The running release was not touched."
  for setting in "${settings[@]}"; do
    said=$(probe "$image" "$network" --sysctl "$setting") && continue
    # Without the setting the same container shows whether the host refuses it or Docker fails.
    plain=$(probe "$image" "$network") ||
      die "Docker cannot start a container from $image, so the network settings of Caddy cannot be checked. The running release was not touched. Docker said: $plain"
    echo "error: this server refuses the network setting of Caddy $setting. Docker said: $said" >&2
    return 1
  done
}

# use_release <service>...: runs compose on the deployed images of these services. Without this it would take the tag "latest" and build
# whatever happens to be checked out.
use_release() {
  local tag
  tag=$(current_release "$(state_dir)" "$stack_target")
  require_images "$tag" "$@"
  export IMAGE_TAG=$tag
}

backup_dir() {
  local directory
  directory=$(env_value BACKUP_DIR)
  printf '%s' "${directory:-$ROOT/var/backups}"
}

# dump_database <file> <key file or empty>: dumps the live database to the file, or to <file>.enc when
# BACKUP_KEY_FILE is set, and prints the name. The name is given only to a dump that was read back
# whole; with a key no plain data reaches the disk. A subshell, so that the lock goes with it.
dump_database() (
  destination=$1
  key=$2
  [ -z "$key" ] || destination=$destination.enc
  partial=$destination.partial
  # Held while writing: see remove_unfinished_dumps.
  exec 9>>"$(dirname "$destination")/.dump.lock" && flock -s 9 || return 1
  # Unlogged tables hold only previews of guest lists, which must not outlive their half hour.
  dump() { compose exec -T postgres pg_dump -U wedding -Fc --no-unlogged-table-data wedding </dev/null; }
  # A dump that cannot be read to the end cannot be restored either.
  check() { compose exec -T postgres pg_restore -f /dev/null; }
  if [ -n "$key" ]; then
    dump | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:$key" -out "$partial" &&
      openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$key" -in "$partial" | check
  else
    dump >"$partial" && check <"$partial"
  fi && mv "$partial" "$destination" && {
    printf '%s' "$destination"
    return
  }
  rm -f "$partial"
  return 1
) 2>/dev/null

# Use the entries we actually read. Only a successful find writes the final empty record.
list_backup_directory() {
  local entry
  backup_entries=()
  [ ! -L "${1%/}" ] && [ -d "$1" ] && [ -x "$1" ] || return 1
  while IFS= read -r -d '' entry; do
    [ -n "$entry" ] || return 0
    backup_entries+=("$entry")
  done < <(find -H "$1" -mindepth 1 -maxdepth 1 ! -name '.*' -print0 2>/dev/null && printf '\0')
  return 1
}

# Removes what a killed run left of a dump: it may hold the data unencrypted. Writers hold the
# lock shared, so whoever gets it whole knows that nobody is writing one.
remove_unfinished_dumps() (
  folder=$(backup_dir)
  [ -d "$folder" ] && { exec 9>>"$folder/.dump.lock"; } 2>/dev/null && flock -n 9 || return 0
  for file in "${backup_entries[@]}"; do
    case ${file##*/} in *.dump.partial|*.dump.enc.partial) ;; *) continue ;; esac
    [ -e "$file" ] || continue
    if rm -f "$file" 2>/dev/null; then
      echo "warning: removed the unfinished dump of an interrupted run: ${file##*/}" >&2
    else
      echo "warning: an interrupted run left an unfinished dump, remove ${file##*/} from the backup directory" >&2
    fi
  done
)

# One-off containers carry the run they belong to: an interrupted script removes its own, no others.
run_label=wedding.script-run=$(date -u +%s)-$$
run_once() { compose run --rm -T --no-deps --label "$run_label" "$@"; }
# A run interrupted while its container was being created leaves it behind, stopped.
remove_runs() {
  local id ids failed=0
  ids=$(docker ps -aq --filter "label=${1:-$run_label}") || return 1
  for id in $ids; do
    docker rm -f "$id" >/dev/null 2>&1 && continue
    # --rm may have won the race. A failed listing is not evidence that the writer stopped.
    ids=$(docker ps -aq --filter "label=${1:-$run_label}") || return 1
    if grep -Fxq "$id" <<<"$ids"; then
      echo "warning: a container of this run is left, remove it: docker rm -f $id" >&2
      failed=1
    fi
  done
  return "$failed"
}

backup_key() {
  local key size
  key=$(env_value BACKUP_KEY_FILE)
  if [ -n "$key" ]; then
    if [ ! -f "$key" ] || [ -L "$key" ] || [ ! -s "$key" ] ||
      ! size=$(stat -c %s -- "$key" 2>/dev/null) || [ "$size" -gt 1048576 ] ||
      ! cat "$key" >/dev/null 2>&1; then
      die "BACKUP_KEY_FILE is empty or missing, unreadable or invalid. Check its permissions and restore the original regular key file (at most 1 MiB, no symlink)"
    fi
  fi
  printf '%s' "$key"
}

# Manual invocations must not bypass the production entry point.
require_release_entry() {
  if [ "$stack_target" = production ]; then
    [ "${VERIFIED_RELEASE:-}" = 1 ] && [ /proc/self/fd/8 -ef "$(dirname "$ENV_FILE")" ] ||
      die 'use the production workflow'
  fi
}

local_images() {
  local release=$1 mode=$3 service ref local_tag expected actual digests
  read -ra digests <<<"$2"
  [ "${#digests[@]}" = 4 ] || die 'expected four image digests'
  set -- "${digests[@]}"
  for service in api web worker migrate; do
    [[ $1 =~ ^sha256:[0-9a-f]{64}$ ]] || die 'invalid image digest'
    ref=$image_prefix-$service@$1
    local_tag=$image_prefix-$service:$release
    if [ "$mode" = pull ] || ! docker image inspect "$ref" "$local_tag" >/dev/null 2>&1; then
      docker pull --quiet "$ref" >/dev/null
      docker tag "$ref" "$local_tag"
    fi
    expected=$(docker image inspect --format '{{.Id}} {{.Os}}/{{.Architecture}}' "$ref")
    actual=$(docker image inspect --format '{{.Id}}' "$local_tag")
    [ -n "$actual" ] && [ "$expected" = "$actual linux/amd64" ] ||
      die "wrong digest or platform for $service"
    shift
  done
}

# Docker resolves the exact registry digest to an image ID. Compare that with the container,
# including the stopped migration container, rather than looking at its mutable tag.
check_containers() {
  local service container expected actual
  for service in api web worker migrate; do
    container=$(compose ps --all --quiet "$service") || return 1
    [[ -n $container && $container != *$'\n'* ]] || return 1
    expected=$(docker image inspect --format '{{.Id}} {{.Os}}/{{.Architecture}}' \
      "$image_prefix-$service@$1") || return 1
    actual=$(docker inspect --format '{{.Image}}' "$container") || return 1
    [ -n "$actual" ] && [ "$expected" = "$actual linux/amd64" ] ||
      { echo "error: $service does not match the release" >&2; return 1; }
    shift
  done
}

# Both public names resolve through one link. Convert old plain files without
# changing either value, then alternate between two complete pairs.
record_release() {
  local state=$1 current=$2 tag=$3 name next move_flags=-Tf
  # Replace the active link itself, even though it points to a directory.
  [[ $OSTYPE != darwin* ]] || move_flags=-hf
  [ "$current" != "$tag" ] || return 0
  mkdir -p "$state/.pair-a" "$state/.pair-b" || return 1
  if [ ! -L "$state/active" ]; then
    for name in current previous; do
      if [ -f "$state/$name" ]; then cp "$state/$name" "$state/.pair-a/$name" || return 1; fi
    done
    ln -s .pair-a "$state/active" || return 1
  fi
  for name in current previous; do
    if [ "$(readlink "$state/$name")" != "active/$name" ]; then
      ln -sfn "active/$name" "$state/$name.new" &&
        mv "$move_flags" "$state/$name.new" "$state/$name" || return 1
    fi
  done
  case $(readlink "$state/active") in
    .pair-a) next=.pair-b ;;
    .pair-b) next=.pair-a ;;
    *) return 1 ;;
  esac
  printf '%s\n' "$current" >"$state/$next/previous" &&
    printf '%s\n' "$tag" >"$state/$next/current" &&
    ln -sfn "$next" "$state/active.new" || return 1
  # A signal immediately after the rename must not roll back a committed release.
  trap '' HUP INT TERM PIPE
  mv "$move_flags" "$state/active.new" "$state/active"
}

# The first pair starts with an empty .pair-a. Leave no pointers to it on failure.
discard_first_release() {
  local state=$1 tag=$2 pair
  rm -f "$state"/{current,previous,active,active.new,current.new,previous.new} \
    "$state"/.pair-b/{current,previous} || return 1
  for pair in "$state"/.pair-{a,b}; do
    if [ -d "$pair" ]; then rmdir "$pair" || return 1; fi
  done
  if [ "$stack_target" = production ]; then rm -f "$state/$tag.json"; fi
}

begin_recovery() {
  trap '' PIPE HUP INT TERM
  trap - EXIT
  set +e
  local state=$1 tag=$2 log
  # Only short status messages may go back to SSH. Its reader may already be gone.
  exec 3>&2 || exec 3>/dev/null
  if log=$(mktemp "$state/failed-$tag.XXXXXXXX"); then
    exec >"$log" 2>&1 || exec >/dev/null 2>&1
    if mv -f "$log" "$state/failed-$tag.log"; then log=$state/failed-$tag.log; fi
    echo "Release $tag failed. Logs are on the server: ${log##*/} in the release directory" >&3
  else
    exec >/dev/null 2>&1
    echo "Release $tag failed. Could not save the log." >&3
  fi
  echo "Release $tag failed"
  compose logs --tail 200 migrate api web worker caddy
  if [ -z "${CI:-}" ]; then cat "$log" >&3; fi
  return 0
}

recovery_failed() {
  local state=$1 tag=$2
  echo "$tag" >"$state/recovery-failed"
  echo 'ERROR: recovery failed. Check the server immediately.' >&2
  echo 'ERROR: recovery failed. Check the server immediately.' >&3
  exit 1
}

# Only file commands get the lower memory limit. Journal import and replay need the full worker.
# All rehearsal workers must be isolated from the live volume and its S3 credentials.
file_override=
storage_override=
file_tag=
file_deadline=
prepare_file_worker() {
  file_override=$(mktemp) || return 1
  printf 'services:\n  worker:\n    mem_limit: 512m\n' >"$file_override" || return 1
  if [ -n "${scratch:-}" ]; then
    storage_override=$(mktemp) || return 1
    cat >"$storage_override" <<'YAML' || return 1
services:
  worker:
    volumes:
      - type: tmpfs
        target: /data/storage
    environment:
      STORAGE_DRIVER: fs
      STORAGE_DIR: /tmp/replay
      ALLOW_LOCAL_STORAGE: 'true'
      S3_ENDPOINT: ''
      S3_BUCKET: ''
      S3_ACCESS_KEY_ID: ''
      S3_SECRET_ACCESS_KEY: ''
YAML
    compose_files+=(-f "$storage_override")
  fi
}

prepare_copies() {
  local path=$directory/files
  [ ! -L "$path" ] && mkdir -p "$path" || return 1
  [ "$(stat -c %u:%a "$path")" = 1000:700 ] && return 0
  docker run --rm --pull never --user 0 --network none -v "$path:/backup/files" \
    --entrypoint sh "$image_prefix-worker:$file_tag" \
    -c 'chmod 700 /backup/files && chown 1000 /backup/files' </dev/null >/dev/null
}

# Run inside the exporting worker, including releases without the file CLI.
# A dangling link must not look like a missing journal. A FIFO could block export.
export_live_journal() {
  local command tag=$1
  shift
  # Expand storage settings in the worker, not on the host.
  # shellcheck disable=SC2016
  command='if [ "$STORAGE_DRIVER" != s3 ]; then
    dir=$STORAGE_DIR/journal;
    file=$dir/deletions.jsonl;
    [ ! -L "$dir" ] && [ ! -L "$file" ] || exit 1;
    [ ! -e "$dir" ] || [ -d "$dir" ] || exit 1;
    [ ! -e "$file" ] || [ -f "$file" ] || exit 1;
  fi;
  exec node apps/api/dist/modules/privacy/journal.cli.js export'
  IMAGE_TAG=$tag run_once "$@" worker sh -c "${command//$'\n'/ }"
}

# The dump and journal still run if the copy budget was exhausted.
check_s3_export() {
  local file_deadline=
  [ -n "$file_tag" ] && frames "" "$1" | file_cli probe --export >/dev/null
}

# Keep Compose diagnostics out of the log. Allow only counts, fixed messages
# and validated archive names. Forward credentials by name, and only to commands that need the backup bucket.
file_cli() {
  local compose_files=("${compose_files[@]}") args=() name value mode=rw compose_prefix=() seconds
  if [ -n "$file_deadline" ]; then
    # The CLI needs a few seconds after cancellation to drain the unfinished list. Bound a
    # stuck image start or a worker that never reaches its own deadline check too.
    seconds=$((file_deadline - $(date +%s)))
    [ "$seconds" -gt 0 ] || return 22
    compose_prefix=(timeout -k 5 "$((seconds + 5))")
  fi
  compose_files+=(-f "$file_override")
  case $1 in
    copy|check|restore)
      for name in BACKUP_S3_{BUCKET,ENDPOINT,REGION,ACCESS_KEY_ID,SECRET_ACCESS_KEY}; do
        value=$(env_value "$name") || return 1
        local -x "$name=$value"
        args+=(-e "$name")
      done ;;
  esac
  if [ "$1" = restore ] || [ "$1" = expire ] || [ "$1" = verify-replay ]; then
    local -x DATABASE_URL
    DATABASE_URL="postgresql://wedding:$(env_value POSTGRES_PASSWORD)@postgres:5432/$target"
    args+=(-e DATABASE_URL)
  fi
  if [ "$1" != capabilities ] && [ "$1" != expire ] && [ "$1" != probe ] && [ "$1" != verify-replay ]; then
    if [ -n "${scratch:-}" ] || [ "$1" = check ]; then mode=ro; fi
    args+=(-v "$directory/files:/backup/files:$mode" -e BACKUP_FILES_DIR=/backup/files)
  fi
  # Leave room inside 512 MiB for the database client, binary frames and crypto buffers.
  {
    IMAGE_TAG=$file_tag run_once --pull never "${args[@]}" worker node --max-old-space-size=224 --max-semi-space-size=4 \
      apps/api/dist/modules/backup/files.cli.js "$@" \
      2>&1 1>&5 | LC_ALL=C sed -nE '
        /^Invalid files-[0-9]{8}T[0-9]{6}Z([.][0-9]{1,9})?[.]list([.]enc)?$/p
        /^List does not match journal-[0-9]{8}T[0-9]{6}Z([.][0-9]{1,9})?[.]jsonl$/p
        /^Download journal-[0-9]{8}T[0-9]{6}Z([.][0-9]{1,9})?[.]jsonl again$/p
        /^Unknown journal field or kind, possibly from a newer release( in journal-[0-9]{8}T[0-9]{6}Z([.][0-9]{1,9})?[.]jsonl)?$/p
        /^Dump does not match its file list$/p
        s/^Skipped (journal-[0-9]{8}T[0-9]{6}Z([.][0-9]{1,9})?[.]jsonl)$/warning: skipped damaged \1 without a manifest. Check against an intact local copy/p
        /^Cannot list live storage[.] Check listing permissions$/p
        /^(Cannot verify|Missing) S3 (live bucket listing|live upload|backup bucket versions|backup copy version)$/p
        /^(Missing )?Local copy [a-f0-9]{32} in [0-9]{8}$/s/$/. Check permissions and replace it with the intact regular file under BACKUP_DIR\/files/p
        s/^\{"joined":([0-9]+)\}$/Joined \1 deletion journals./p
        /^\{"skipped":1\}$/ { s/.*/warning: skipped a damaged deletion journal without a manifest/p; d; }
        /^\{"[a-z]+":[0-9]+(,"[a-z]+":[0-9]+)*\}$/p' >&2
  } 5>&1
}

try_file_worker() {
  local answer
  [ -n "$1" ] || return 1
  if [ "$1" != "$IMAGE_TAG" ]; then
    (require_images "$1" worker) 2>/dev/null || return 1
  fi
  file_tag=$1
  if answer=$(file_cli capabilities --restore --probe --replay </dev/null) &&
    [[ $answer == '1 '*' probe replay' ]]; then
    journal_limit=${answer#1 }
    journal_limit=${journal_limit% probe replay}
    [[ $journal_limit =~ ^[1-9][0-9]*$ ]] && return 0
  fi
  file_tag=
  return 1
}

# Only a stand's previous pointer or a saved production release can authorize a
# different worker. Production tags must still resolve to the recorded digest.
local_file_worker() {
  local state previous repo repo_id records tag proof digest expected actual
  state=$(state_dir) || return 1
  if [ "$stack_target" = test ]; then
    previous=$(read_pointer "$state/previous" test) && [ "$previous" != "$IMAGE_TAG" ] &&
      try_file_worker "$previous"
    return
  fi
  source "$ROOT/scripts/deploy/manifest.sh" || return 1
  repo=$(jq -er .repository "$state/$IMAGE_TAG.json") &&
    repo_id=$(jq -er .repository_id "$state/$IMAGE_TAG.json") &&
    validate_manifest "$repo" "$repo_id" "$IMAGE_TAG" <"$state/$IMAGE_TAG.json" >/dev/null || return 1
  # deploy publishes one file per successful release. A rollback changes only the pointers.
  records=$(find "$state" -maxdepth 1 -type f -name '*.json' -printf '%T@ %f\n' | LC_ALL=C sort -rn) || return 1
  while read -r _ tag; do
    tag=${tag%.json}
    [[ $tag =~ ^[0-9a-f]{40}$ && $tag != "$IMAGE_TAG" ]] || continue
    actual=$(docker image inspect --format '{{.Id}}' "$image_prefix-worker:$tag") || continue
    proof=$(validate_manifest "$repo" "$repo_id" "$tag" <"$state/$tag.json") || continue
    digest=$(jq -er .images.worker <<<"$proof") || continue
    expected=$(docker image inspect --format '{{.Id}} {{.Os}}/{{.Architecture}}' "$image_prefix-worker@$digest") || continue
    [ -n "$actual" ] && [ "$expected" = "$actual linux/amd64" ] || continue
    try_file_worker "$tag" && return 0
  done <<<"$records"
  return 1
}

select_file_worker() {
  if try_file_worker "$IMAGE_TAG"; then return 0; fi
  if [ "${1:-}" != restore ] && [ "${installing:-}" != "$IMAGE_TAG" ] && try_file_worker "${installing:-}"; then
    echo "The release being installed will back up files"
    return 0
  fi
  if local_file_worker 2>/dev/null; then
    echo "Using local worker release $file_tag for file operations. Running release remains $IMAGE_TAG." >&2
    return 0
  fi
  echo "error: no compatible local file worker. Load an authorised worker image with the live storage probe and replay verification without deploying it." >&2
  if [ "$stack_target" = production ]; then
    echo "Use its saved RELEASE_DIR/<sha>.json and images.worker digest: docker pull $image_prefix-worker@<digest> then docker tag $image_prefix-worker@<digest> $image_prefix-worker:<sha>. Retry without changing current." >&2
  else
    echo "Load the saved worker for the release recorded in previous with docker load -i worker.tar (tag $image_prefix-worker:<previous>). Retry without changing current." >&2
  fi
  return 1
}

# Binary frames: a decimal length, a newline, and exactly that many bytes. Never put the key
# or the contents of a list in shell variables. Even an empty key frame is required.
frames() {
  local path bytes
  for path in "$@"; do
    if [ -z "$path" ]; then printf '0\n' || return 1; continue; fi
    [ -f "$path" ] && [ ! -L "$path" ] &&
      bytes=$(wc -c <"$path") && printf '%s\n' "$bytes" && cat "$path" || return "$?"
  done
} 2>/dev/null

manifest_for() {
  local base=$1/files-$2.list candidate found=
  for candidate in "$base" "$base.enc"; do
    [ -e "$candidate" ] || [ -L "$candidate" ] || continue
    [ -z "$found" ] && [ -f "$candidate" ] && [ ! -L "$candidate" ] || return 1
    found=$candidate
  done
  printf '%s' "$found"
}

archive_facts() {
  local hash bytes
  bytes=$(wc -c <"$1") && hash=$(sha256sum <"$1") || return 1
  printf '%s %s' "$bytes" "${hash%% *}"
} 2>/dev/null

plain() {
  if [[ $1 == *.enc ]]; then
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$key" -in "$1"
  else
    cat "$1"
  fi
} 2>/dev/null

file_error() {
  case $1 in
    21) echo 'error: not enough room on disk for the files' ;;
    22) echo 'error: file backup time limit reached. Repeat the release or backup to resume' ;;
    25) echo 'error: deletion journal exceeds the restore size limit. No file manifest was published' ;;
    23) echo 'error: invalid file list or archive. Check BACKUP_KEY_FILE, dump and journal' ;;
    *) echo 'error: file operation failed. Check storage, database and file copies' ;;
  esac >&2
}

# The host records the label before starting a writer. The worker's restore.log may not exist yet
# when the host dies. Stop that exact run before looking for the log or changing databases.
record_writer() {
  printf '%s\n' "$run_label" >"$directory/.restore-run.new" &&
    mv -T "$directory/.restore-run.new" "$directory/.restore-run" &&
    sync -f "$directory"
} 2>/dev/null

stop_writer() {
  local label
  [ -f "$directory/.restore-run" ] || return 0
  IFS= read -r label <"$directory/.restore-run" &&
    [[ $label =~ ^wedding[.]script-run=[0-9]+-[0-9]+$ ]] &&
    remove_runs "$label"
} 2>/dev/null

recover_files() {
  stop_writer || return 1
  # Only the worker can see restore.log and any outstanding remote writes inside files/.
  [ -n "$file_tag" ] && record_writer && file_cli recover </dev/null || return $?
  rm -f "$directory/.restore-run" 2>/dev/null
}

stop_writer_for_rollback() {
  local attempt
  for attempt in 1 2 3 4; do
    stop_writer && return 0
    [ "$attempt" = 4 ] || sleep 1
  done
  return 1
}
