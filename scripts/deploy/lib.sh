# Shared by the deploy, smoke and backup scripts. Source it, do not run it.
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
export ENV_FILE=${ENV_FILE:-$ROOT/.env.production}

die() {
  echo "error: $*" >&2
  exit 1
}

[ -f "$ENV_FILE" ] || die "no settings file at $ENV_FILE (see README, or set ENV_FILE)"

compose() {
  docker compose --env-file "$ENV_FILE" -f "$ROOT/docker-compose.prod.yml" "$@"
}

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

# Where deploy.sh records what is running.
state_dir() {
  local directory
  directory=$(env_value RELEASE_DIR)
  printf '%s' "${directory:-$ROOT/var/releases}"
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
# BACKUP_KEY_FILE is set, and prints the name. Nothing unfinished or unencrypted stays behind.
dump_database() {
  local target=$1 key
  key=$(env_value BACKUP_KEY_FILE)
  # A dump that cannot be listed cannot be restored either.
  if ! compose exec -T postgres pg_dump -U wedding -Fc wedding >"$target.partial" ||
    ! compose exec -T postgres pg_restore --list <"$target.partial" >/dev/null; then
    rm -f "$target.partial"
    return 1
  fi
  if [ -z "$key" ]; then
    mv "$target.partial" "$target"
  elif openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:$key" \
    -in "$target.partial" -out "$target.enc"; then
    rm "$target.partial"
    target=$target.enc
  else
    rm -f "$target.partial" "$target.enc"
    return 1
  fi
  printf '%s' "$target"
}

require_key_file() {
  local key
  key=$(env_value BACKUP_KEY_FILE)
  [ -z "$key" ] || [ -s "$key" ] || die "BACKUP_KEY_FILE is empty or missing"
}
