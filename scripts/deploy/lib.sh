# Shared by the deploy, smoke and backup scripts. Source it, do not run it.
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
export ENV_FILE=${ENV_FILE:-$ROOT/.env.production}

die() {
  echo "error: $*" >&2
  exit 1
}

[ -f "$ENV_FILE" ] || die "no settings file at $ENV_FILE (see README, or set ENV_FILE)"

# The value of a variable: from the environment, else from the settings file. The file is read,
# never executed.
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
# COMPOSE_EXTRA_FILE, relative to the repository, is laid over the production stack.
extra_file=$(env_value COMPOSE_EXTRA_FILE)
[ -z "$extra_file" ] || compose_files+=(-f "$ROOT/$extra_file")
compose() {
  docker compose --env-file "$ENV_FILE" "${compose_files[@]}" "$@"
}

# Where deploy.sh records what is running.
state_dir() {
  local directory
  directory=$(env_value RELEASE_DIR)
  printf '%s' "${directory:-$ROOT/var/releases}"
}

# An image prefix like "ghcr.io/account/name" is a repository in a registry: images come from there.
from_registry() { [[ $(env_value IMAGE_PREFIX) == */* ]]; }

# Removes the images of this project except those of the running and the previous release.
remove_old_images() {
  local prefix keep service image
  prefix=$(env_value IMAGE_PREFIX)
  prefix=${prefix:-wedding-planner}
  keep=" $(cat "$(state_dir)/current" "$(state_dir)/previous" 2>/dev/null | tr '\n' ' ') "
  for service in migrate api worker web; do
    for image in $(docker images --format '{{.Repository}}:{{.Tag}}' "$prefix-$service"); do
      [[ $keep == *" ${image##*:} "* ]] && continue
      docker rmi "$image" >/dev/null && echo "Removed $image" ||
        echo "warning: $image is in use, not removed" >&2
    done
  done
}

# require_images <tag> <service>...
require_images() {
  local tag=$1 prefix service
  shift
  prefix=$(env_value IMAGE_PREFIX)
  prefix=${prefix:-wedding-planner}
  for service in "$@"; do
    docker image inspect "$prefix-$service:$tag" >/dev/null 2>&1 ||
      die "image $prefix-$service:$tag is not here"
  done
}

# use_release <service>...: runs compose on the deployed images of these services. Without this it would take the tag "latest" and build
# whatever happens to be checked out.
use_release() {
  local tag
  tag=$(cat "$(state_dir)/current" 2>/dev/null || true)
  [ -n "$tag" ] || die "no release is recorded in $(state_dir)/current: deploy first"
  require_images "$tag" "$@"
  export IMAGE_TAG=$tag
}

backup_dir() {
  local directory
  directory=$(env_value BACKUP_DIR)
  printf '%s' "${directory:-$ROOT/var/backups}"
}

# dump_database <file>: dumps the live database to the file, or to <file>.enc when
# BACKUP_KEY_FILE is set, and prints the name. The name is given only to a dump that was read back
# whole; with a key no plain data reaches the disk. A subshell, so that the lock goes with it.
dump_database() (
  target=$1
  key=$(env_value BACKUP_KEY_FILE)
  [ -z "$key" ] || target=$target.enc
  partial=$target.partial
  # Held while writing: see remove_unfinished_dumps.
  exec 9>>"$(dirname "$target")/.dump.lock" && flock -s 9 || return 1
  dump() { compose exec -T postgres pg_dump -U wedding -Fc wedding </dev/null; }
  # A dump that cannot be read to the end cannot be restored either.
  check() { compose exec -T postgres pg_restore -f /dev/null; }
  if [ -n "$key" ]; then
    dump | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:$key" -out "$partial" &&
      openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$key" -in "$partial" | check
  else
    dump >"$partial" && check <"$partial"
  fi && mv "$partial" "$target" || {
    rm -f "$partial"
    return 1
  }
  printf '%s' "$target"
)

# Removes what a killed run left of a dump: it may hold the data unencrypted. Writers hold the
# lock shared, so whoever gets it whole knows that nobody is writing one.
remove_unfinished_dumps() (
  directory=$(backup_dir)
  [ -d "$directory" ] && exec 9>>"$directory/.dump.lock" && flock -n 9 || return 0
  for file in "$directory"/*.dump.partial "$directory"/*.dump.enc.partial; do
    [ -e "$file" ] || continue
    if rm -f "$file"; then
      echo "warning: removed the unfinished dump of an interrupted run: $file" >&2
    else
      printf 'warning: an interrupted run left an unfinished dump, remove it: rm -f %q\n' "$file" >&2
    fi
  done
)

# One-off containers carry the run they belong to: an interrupted script removes its own, no others.
run_label=wedding.script-run=$(date -u +%s)-$$
run_once() { compose run --rm -T --no-deps --label "$run_label" "$@"; }
# A run interrupted while its container was being created leaves it behind, stopped.
remove_runs() {
  local id
  for id in $(docker ps -aq --filter "label=$run_label"); do
    # --rm may be removing it at the same moment.
    docker rm -f "$id" >/dev/null 2>&1 || ! docker inspect "$id" >/dev/null 2>&1 ||
      echo "warning: a container of this run is left, remove it: docker rm -f $id" >&2
  done
}

require_key_file() {
  local key
  key=$(env_value BACKUP_KEY_FILE)
  [ -z "$key" ] || [ -s "$key" ] || die "BACKUP_KEY_FILE is empty or missing"
}
