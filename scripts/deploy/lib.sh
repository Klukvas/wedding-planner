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
