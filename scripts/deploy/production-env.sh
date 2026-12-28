# Only this overlay changes DEPLOY_TARGET. Require one unambiguous entry in the file itself.
uses_test_stack() {
  local overlay
  overlay=$(grep '^COMPOSE_EXTRA_FILE=' "$1") &&
    [ "$overlay" = COMPOSE_EXTRA_FILE=docker-compose.test.yml ]
}

# Compose gives exported variables precedence over --env-file. Keep only the inputs
# needed by this entry point, before reading settings or invoking any tools.
production_environment() {
  local name
  while IFS= read -r name; do
    case $name in
      PATH|HOME|PWD|SHLVL|_|ENV_FILE) continue ;;
    esac
    case ${0##*/}:$name in
      production.sh:MANIFEST|production.sh:DOCKER_CONFIG|restore.sh:RESTORE_DB) continue ;;
      deploy.sh:RELEASE_DIGESTS) continue ;;
      deploy.sh:VERIFIED_RELEASE|rollback.sh:VERIFIED_RELEASE|deploy.sh:CI|rollback.sh:CI) continue ;;
      deploy.sh:DOCKER_CONFIG|rollback.sh:DOCKER_CONFIG|backup.sh:DOCKER_CONFIG) continue ;;
    esac
    unset -v "$name"
  done < <(compgen -e)
  # Docker drops a digest reference with the last tag in the same repository.
  export IMAGE_PREFIX=ghcr.io/klukvas/wedding-planner-production
}
