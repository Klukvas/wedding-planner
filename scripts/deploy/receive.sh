#!/usr/bin/env bash
# Sent over SSH, including on an empty stand. Keep the directory locked through smoke and backup.
set +x
set -euo pipefail
umask 077
IFS= read -r target
IFS= read -r operation
IFS= read -r tag
IFS= read -r address
IFS= read -r prefix
IFS= read -r user
if [ "$target" = production ]; then
  IFS= read -r repo
  IFS= read -r repo_id
fi
IFS= read -r release_data
IFS= read -r allowed
IFS= read -r token
# The full SHAs of the releases that may be running now, separated by single spaces.
case $allowed in
  *[!0-9a-f\ ]* | ' '* | *' ' | *'  '*) echo 'error: malformed list of allowed releases' >&2; exit 1 ;;
esac
for word in $allowed; do
  [ "${#word}" = 40 ] || { echo 'error: malformed list of allowed releases' >&2; exit 1; }
done
directory=/opt/wedding-planner
if [ "$target" = test ] && [ "$operation" = deploy ]; then mkdir -p "$directory"; fi
cd "$directory"
export ENV_FILE=$PWD/.env.production CI=1
exec 8<.
flock 8

stand_settings() {
  # Without settings there is no way to locate custom release or backup directories.
  local first
  if [ "$operation" = deploy ] && first=$(find . -mindepth 1 -maxdepth 1 -print -quit) &&
    [ -z "$first" ]; then return; fi
  [ -f "$ENV_FILE" ] && [ ! -L "$ENV_FILE" ] &&
    uses_test_stack "$ENV_FILE" &&
    [ "$(grep '^SITE_ADDRESS=' "$ENV_FILE")" = "SITE_ADDRESS=$address" ] &&
    [ "$(grep '^WEB_ORIGIN=' "$ENV_FILE")" = "WEB_ORIGIN=https://$address" ] &&
    [ "$(grep '^COMPOSE_PROJECT_NAME=' "$ENV_FILE")" = COMPOSE_PROJECT_NAME=wedding-test ] &&
    ! grep -q '^DEPLOY_TARGET=production' "$ENV_FILE" ||
    { echo 'error: expected the settings and domain of this test stand' >&2; exit 1; }
}

case $target in
  test) stand_settings ;;
  production)
    if uses_test_stack "$ENV_FILE"; then echo 'error: expected production settings' >&2; exit 1; fi
    scripts/deploy/production-check.sh
    [ "$(grep '^SITE_ADDRESS=' "$ENV_FILE")" = "SITE_ADDRESS=$address" ] ||
      { echo 'error: wrong production domain' >&2; exit 1; } ;;
  *) exit 1 ;;
esac
# Use the runner's checks even when the stand still has the old plain-file scripts.
state=
if [ -f "$ENV_FILE" ]; then
  state=$(sed -n 's/^RELEASE_DIR=//p' "$ENV_FILE" | tail -n 1)
  state=${state%\"}
  state=${state#\"}
fi
state=${state:-$PWD/var/releases}
current=$(current_release "$state" "$target" allow-first)
# A deploy only goes forward, a rollback only back or to the running release, so no migration is
# ever skipped. A refusal names the way to go on for this target.
if [ -n "$current" ]; then
  back='use rollback_to' ahead='use release' by_hand=': deploy on the server with test-stand.sh'
  outside=' A running release from outside main is replaced on the server with test-stand.sh'
  if [ "$target" = production ]; then
    back='run the Production workflow with operation rollback' by_hand='' outside=''
    ahead='run the Production workflow with operation deploy'
  fi
  [[ $current =~ ^[0-9a-f]{40}$ ]] ||
    { echo "error: the running release $current has no full SHA$by_hand" >&2; exit 1; }
  if [[ " $allowed " != *" $current "* ]]; then
    if [ "$operation" = deploy ]; then
      echo "error: $tag does not contain the running release $current. To go back, $back.$outside" >&2
    else
      echo "error: $tag is neither the running release $current nor older. To go forward, $ahead.$outside" >&2
    fi
    exit 1
  fi
fi
if [ "$target" = production ] && [ -n "$current" ]; then
  validate_manifest "$repo" "$repo_id" "$current" <"$state/$current.json" >/dev/null ||
    { echo 'error: check the manifest of the current release' >&2; exit 1; }
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export DOCKER_CONFIG=$work/docker
mkdir "$DOCKER_CONFIG"
[ ! -d ~/.docker/cli-plugins ] || ln -s ~/.docker/cli-plugins "$DOCKER_CONFIG/cli-plugins"
printf '%s' "$token" | docker login "${prefix%%/*}" -u "$user" --password-stdin >/dev/null 2>&1 ||
  { echo 'error: the registry refused the sign-in' >&2; exit 1; }
unset token

install_archive() {
  local stage=$work/tree path
  mkdir "$stage"
  tar --no-same-owner -xf - -C "$stage"
  [ -z "$(find "$stage" ! -type d ! -type f -print -quit)" ] || exit 1
  # Only publish regular files at these paths. Never replace settings or follow old links.
  while IFS= read -r -d '' path; do
    path=${path#"$stage/"}
    [[ $path =~ ^(docker-compose\.(prod|test)\.yml|deploy/Caddyfile(\.test)?|scripts/(deploy/(creem-setup|deploy|lib|manifest|production|production-check|production-env|production-setup|rollback|setup-lib|test-stand)|backup/(backup|restore)|smoke/smoke)\.sh)$ ]] ||
      { echo 'error: unexpected release file' >&2; exit 1; }
  done < <(find "$stage" -type f -print0)
  [ -x "$stage/scripts/deploy/deploy.sh" ] && [ -f "$stage/docker-compose.prod.yml" ] || exit 1
  if [ "$target" = production ]; then
    [ -x "$stage/scripts/deploy/production.sh" ] && [ -x "$stage/scripts/deploy/production-check.sh" ] || exit 1
  fi
  for path in deploy scripts scripts/deploy scripts/smoke scripts/backup; do
    [ ! -L "$path" ] || exit 1
    mkdir -p "$path"
  done
  keep_earlier "$stage"
  undo=installing
  trap 'finish $?' EXIT
  trap 'exit 1' HUP INT TERM PIPE
  while IFS= read -r -d '' path; do
    mv -T "$path" "${path#"$stage/"}"
  done < <(find "$stage" -type f -print0)
  undo=release
}

# A copy of each file the release replaces, with its mode, and the paths it adds.
replaced=() added=() undo=
keep_earlier() {
  local stage=$1 path
  while IFS= read -r -d '' path; do
    path=${path#"$stage/"}
    if [ -e "$path" ] || [ -L "$path" ]; then
      mkdir -p "$(dirname "$work/before/$path")"
      cp -a "$path" "$work/before/$path"
      replaced+=("$path")
    else
      added+=("$path")
    fi
  done < <(find "$stage" -type f -print0)
}

# The release's own scripts write ready to RELEASE_MARKER and started just before they change the
# running stack. An older release writes nothing: its files stay, as they may already be running.
not_started() {
  [ "$undo" = installing ] || { [ "$undo" = release ] && [ "$(cat "$work/release" 2>/dev/null)" = ready ]; }
}

put_back() {
  local path failed=0
  for path in "${added[@]}"; do rm -f -- "$path" || failed=1; done
  for path in "${replaced[@]}"; do mv -T -- "$work/before/$path" "$path" || failed=1; done
  return "$failed"
}

# On the first deploy nothing was here, and the files stay as before.
finish() {
  local status=$1
  trap '' HUP INT TERM PIPE
  if [ "$status" != 0 ] && [ "${#replaced[@]}" -gt 0 ] && not_started; then
    if put_back; then
      echo 'The release stopped before it changed the running stack: the earlier files are back.' >&2 || true
    else
      echo 'error: the release stopped and some earlier files could not be put back: check the release files' >&2 || true
    fi
  fi
  rm -rf "$work"
  exit "$status"
}

if [ "$operation" = deploy ]; then
  install_archive
  export RELEASE_MARKER=$work/release
fi
if [ "$target" = production ]; then
  MANIFEST=$release_data scripts/deploy/production.sh "$operation" "$tag" "$address" "$repo" "$repo_id" </dev/null
elif [ "$operation" = rollback ]; then
  scripts/deploy/rollback.sh "$tag" </dev/null
else
  IMAGE_PREFIX=$prefix RELEASE_DIGESTS=$release_data scripts/deploy/test-stand.sh "$address" "$tag" </dev/null
fi
