#!/usr/bin/env bash
# One disposable release per storage driver. Never source settings from the checkout.
set +x
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
root=$(pwd -P)
fail() { echo "FAIL $*" >&2; exit 1; }
[[ $# == 0 || ( $# == 1 && $1 == --keep ) ]] || fail 'usage: rehearsal.sh [--keep]'
keep=${1:-}
# The images copy the checkout as it is, and the application reads it as another user. Only a
# warning: a directory that cannot be searched must not end the rehearsal here.
unreadable=$(find . \( -name .git -o -name .claude -o -name node_modules -o -name dist -o -name .next -o -name generated -o -name var \) -prune \
  -o -type f ! -name '.env*' ! -perm -004 -print -quit || true)
[[ -z $unreadable ]] || echo "WARN ${unreadable#./} cannot be read by others. If an image fails on it, extract the copy under umask 022" >&2
clean() {
  env -i PATH="$PATH" HOME="$HOME" CI=1 COMPOSE_DISABLE_ENV_FILE=1 \
    ${work:+BUILDX_CONFIG="$work/buildx"} \
    ${DOCKER_HOST:+DOCKER_HOST="$DOCKER_HOST"} ${DOCKER_CONFIG:+DOCKER_CONFIG="$DOCKER_CONFIG"} \
    ${DOCKER_CONTEXT:+DOCKER_CONTEXT="$DOCKER_CONTEXT"} "$@"
}
docker_cli() { clean docker "$@"; }
compose() {
  clean ENV_FILE="$dir/settings" docker compose --env-file "$dir/settings" -p "$project" \
    -f docker-compose.prod.yml -f docker-compose.test.yml "$@"
}
secret() { openssl rand -hex 32; }

# The same absolute paths must be visible to the Docker daemon that receives the bind mounts.
case $(uname -s) in
  Darwin) base=/private/tmp ;;
  Linux)
    base=/tmp
    [[ $EUID == 0 || $EUID == 1000 ]] || fail 'local backup storage needs uid 1000 or root'
    (( BASH_VERSINFO[0] >= 5 )) || fail 'Bash 5 required'
    for tool in flock setsid jq openssl curl sha256sum timeout; do command -v "$tool" >/dev/null || fail "missing $tool"; done ;;
  *) fail 'Linux or macOS required' ;;
esac
endpoint=${DOCKER_HOST:-}
if [[ -n ${DOCKER_CONTEXT:-} || -z $endpoint ]]; then
  endpoint=$(docker_cli context inspect --format '{{.Endpoints.docker.Host}}')
fi
[[ $endpoint == unix://* && -S ${endpoint#unix://} ]] || fail 'local Docker socket required'
docker_cli compose version
work=$(mktemp -d "$base/wp-drill.XXXXXXXXXX")
prefix=wp-drill-$(openssl rand -hex 8)
owned=
images=
runner=
minio=
cleanup() {
  local status=$? driver project dir ref
  trap - EXIT
  set +e
  trap '' HUP INT TERM
  if [[ -s $runner ]]; then docker_cli rm -f "$(cat "$runner")" >/dev/null 2>&1; fi
  if [[ -n $keep ]]; then
    echo "Kept $prefix in $work (settings and private logs per driver)"
    exit "$status"
  fi
  if [[ -s $minio ]]; then docker_cli rm -fv "$(cat "$minio")" >/dev/null || status=1; fi
  for driver in $owned; do
    project=$prefix-$driver
    dir=$work/$driver
    compose down --volumes --remove-orphans --timeout 10 >"$dir/down.log" 2>&1 || status=1
  done
  for ref in $images; do
    if docker_cli image inspect "$ref" >/dev/null 2>&1; then
      docker_cli image rm "$ref" >/dev/null || status=1
    fi
  done
  rm -rf "$work" || status=1
  [[ $status == 0 ]] || echo 'FAIL rehearsal or cleanup (use --keep for private logs)' >&2
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

for service in api web worker migrate; do
  ref=$prefix-$service:drill
  ids=$(docker_cli image ls -q "$ref")
  [[ -z $ids ]] || fail 'image tag already exists'
  images="$images $ref"
done
for driver in fs s3; do
  project=$prefix-$driver
  dir=$work/$driver
  mkdir "$dir" "$dir/backups" "$dir/releases"
  echo drill >"$dir/releases/current"
  for kind in container volume network; do
    args=()
    if [[ $kind == container ]]; then args=(-a); fi
    # A failed listing is not proof of an empty project.
    ids=$(docker_cli "$kind" ls ${args[@]+"${args[@]}"} -q --filter "label=com.docker.compose.project=$project")
    [[ -z $ids ]] || fail 'project already exists'
  done
  for kind in volume network; do
    ids=$(docker_cli "$kind" ls -q --filter "name=$project")
    [[ -z $ids ]] || fail 'volume or network already exists'
  done

  # Let Docker allocate loopback ports at bind time. A port probed before
  # the build can be taken while Caddy waits for the application to start.
  password=$(secret)
  cat >"$dir/settings" <<SETTINGS
COMPOSE_EXTRA_FILE=docker-compose.test.yml
COMPOSE_PROJECT_NAME=$project
IMAGE_PREFIX=$prefix
IMAGE_TAG=drill
SITE_ADDRESS=localhost
WEB_ORIGIN=https://localhost
HTTP_PORT=127.0.0.1:0
HTTPS_PORT=127.0.0.1:0
CADDY_TLS="tls internal"
CADDY_ISSUER=internal
POSTGRES_PASSWORD=$(secret)
APP_SECRET=$(secret)
INVITE_TOKEN_SECRET=$(secret)
INTERNAL_API_SECRET=$(secret)
FAKE_PAYMENTS_SECRET=$(secret)
PAYMENTS_DRIVER=fake
ALLOW_FAKE_PROVIDERS=true
STORAGE_DRIVER=$driver
MAIL_DRIVER=smtp
SMTP_URL=smtp://mailpit:1025
MAIL_FROM=no-reply@launch.test
SUPPORT_EMAIL=support@launch.test
GATE_USER=test
GATE_PASSWORD=$password
GATE_BASIC=$(printf 'test:%s' "$password" | base64 | tr -d '\n')
RELEASE_DIR=$dir/releases
BACKUP_DIR=$dir/backups
SETTINGS
  if [[ $driver == s3 ]]; then
    secret >"$dir/key"
    access=$(openssl rand -hex 10)
    token=$(secret)
    cat >>"$dir/settings" <<SETTINGS
BACKUP_KEY_FILE=$dir/key
BACKUP_DOCKER_NETWORK=${project}_default
S3_ENDPOINT=http://minio:9000
S3_BUCKET=$project-live
S3_ACCESS_KEY_ID=$access
S3_SECRET_ACCESS_KEY=$token
BACKUP_S3_ENDPOINT=http://minio:9000
BACKUP_S3_BUCKET=$project-copies
BACKUP_S3_ACCESS_KEY_ID=$access
BACKUP_S3_SECRET_ACCESS_KEY=$token
SETTINGS
    printf 'MINIO_ROOT_USER=%s\nMINIO_ROOT_PASSWORD=%s\n' "$access" "$token" >"$dir/minio"
  fi
  # No original .env, external volume or shared project, including inside the release scripts.
  compose config --format json | clean node --input-type=module -e '
    import assert from "node:assert/strict";
    import {json} from "node:stream/consumers";
    const [project, dir] = process.argv.slice(1);
    const c = await json(process.stdin);
    assert.equal(c.name, project);
    for (const v of [...Object.values(c.volumes), ...Object.values(c.networks)])
      assert.ok(!v.external && v.name.startsWith(project + "_"));
    for (const service of [c.services.api, c.services.worker]) {
      assert.equal(service.environment.DEPLOY_TARGET, "test");
      assert.equal(service.environment.BACKUP_DIR, dir + "/backups");
      assert.equal(service.environment.RELEASE_DIR, dir + "/releases");
    }
    assert.ok(c.services.caddy.ports.every(p => p.host_ip === "127.0.0.1" && Number(p.published) === 0));
  ' "$project" "$dir"
  owned="$owned $driver"
  echo "ok $driver isolated project"
  if [[ $driver == fs ]]; then
    echo 'Building release images'
    compose build api worker migrate web >"$dir/build.log" 2>&1 || fail 'build (see build.log with --keep)'
    # The web image has Node but neither worker CLI. Stand in for the previous release.
    for service in api web worker migrate; do
      ref=$prefix-$service:legacy
      ids=$(docker_cli image ls -q "$ref")
      [[ -z $ids ]] || fail 'legacy image tag already exists'
      source_service=$service
      if [[ $service == worker ]]; then source_service=web; fi
      docker_cli tag "$prefix-$source_service:drill" "$ref"
      images="$images $ref"
    done
  else
    compose up --no-build -d --wait postgres >"$dir/postgres.log" 2>&1 || fail 'postgres'
    minio=$dir/minio.cid
    docker_cli run -d --cidfile "$minio" --user 0:0 --network "${project}_default" --network-alias minio \
      --name "$project-minio" --env-file "$dir/minio" \
      cgr.dev/chainguard/minio@sha256:bfa661bc333439608b9b8c84e97db9c9129345c03f200de971f75ab80f97f01b server /data >/dev/null
  fi
  if [[ $base == /private/tmp ]]; then
    # Only this helper needs the socket. The application containers never receive it.
    runner=$dir/runner.cid
    # Use the tools from public images. No package manager or network access in the controller.
    if [[ $driver == fs ]]; then
      runner=$work/tools.cid
      docker_cli create --cidfile "$runner" docker:27-cli >/dev/null
      docker_cli cp "$(cat "$runner"):/usr/local/bin/docker" "$work/docker"
      docker_cli cp "$(cat "$runner"):/usr/local/libexec/docker/cli-plugins/docker-compose" "$work/docker-compose"
      docker_cli rm "$(cat "$runner")" >/dev/null
      runner=$work/jq.cid
      docker_cli create --cidfile "$runner" ghcr.io/jqlang/jq:1.7.1 >/dev/null
      docker_cli cp "$(cat "$runner"):/jq" "$work/jq"
      docker_cli rm "$(cat "$runner")" >/dev/null
      runner=$dir/runner.cid
    fi
    # Copy once to Linux storage. Starting Compose from a macOS share on every call is slow.
    # shellcheck disable=SC2016
    docker_cli run --rm --init --cidfile "$runner" -v /var/run/docker.sock:/var/run/docker.sock \
      -v "$work/docker:/tools/docker:ro" -v "$work/jq:/tools/jq:ro" \
      -v "$work/docker-compose:/tools/docker-compose:ro" \
      -v "$root:$root:ro" -v "$dir:$dir" -w "$root" --network none node:22-bookworm \
      sh -ec '
        umask 077
        cp /tools/docker /tools/jq /usr/local/bin/
        mkdir -p /usr/local/libexec/docker/cli-plugins
        cp /tools/docker-compose /usr/local/libexec/docker/cli-plugins/
        exec env -i PATH="$PATH" HOME=/root CI=1 COMPOSE_DISABLE_ENV_FILE=1 node scripts/backup/rehearsal.mjs "$@"
      ' sh "$dir" "$project"
    runner=
  else
    clean node scripts/backup/rehearsal.mjs "$dir" "$project"
  fi
  if [[ $driver == fs && -z $keep ]]; then compose stop >"$dir/stop.log" 2>&1; fi
done
