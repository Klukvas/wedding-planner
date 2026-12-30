# Shared by test-stand.sh and production-setup.sh. backup.sh uses only the bucket rules below.
fail() {
  echo "error: $*" >&2
  exit 1
}
secret() { openssl rand -hex 32; }

check_tools() {
  local tool
  for tool in docker openssl curl; do
    command -v "$tool" >/dev/null || fail "$tool is not installed"
  done
  docker compose version >/dev/null 2>&1 || fail 'the Docker Compose plugin is not installed'
}

check_ports() {
  local project=$1 port ports='' other names
  for port in "$(env_value HTTP_PORT)" "$(env_value HTTPS_PORT)"; do
    [ -n "$port" ] || continue
    ports="${ports:-} $port"
  done
  for port in ${ports:-80 443}; do
    if ! names=$(docker ps --filter "publish=$port" --format '{{.Names}}'); then
      [ "${2:-}" != production ] || fail 'check that Docker is running'
    fi
    other=$(grep -v "^$project-" <<<"$names" || true)
    [ -z "$other" ] || fail "port $port is taken by $other: stop it first"
  done
}

# Building the site, or several PDFs and photos at once, needs more than a small server has.
setup_swap() {
  local memory swap=${1:-}
  memory=$(awk '/^(MemTotal|SwapTotal):/ { sum += $2 } END { print int(sum / 1024) }' /proc/meminfo)
  if [ -n "$swap" ]; then
    [ ! -L /swapfile ] || fail 'check /swapfile: unexpected link'
    if [ "$memory" -lt 6000 ] && [ ! -e /swapfile ]; then
      # An interrupted allocation must never look like usable swap on the next run.
      echo 'Adding 4 GB of swap in /swapfile'
      (
        trap 'rm -f "$swap"' EXIT
        fallocate -l 4G "$swap"
        mkswap "$swap" >/dev/null
        mv "$swap" /swapfile
      )
    fi
  elif [ "$memory" -lt 6000 ] && [ ! -e /swapfile ]; then
    [ "$(id -u)" = 0 ] || fail 'not enough memory: run as root once, to add a swap file'
    echo 'Adding 4 GB of swap in /swapfile'
    fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null
    swapon /swapfile
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
  fi
  if [ -n "$swap" ] && [ -f /swapfile ]; then
    if ! grep -q '^/swapfile[[:space:]]' /proc/swaps; then
      [ "$(blkid -s TYPE -o value /swapfile)" = swap ] ||
        fail 'check /swapfile: it is not formatted as swap'
      chmod 600 /swapfile
      swapon /swapfile
    fi
    grep -q '^/swapfile[[:space:]]' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
  fi
}

# A backup every night; a run missed while the server was off happens when it is on again.
schedule_backup() {
  local project=$1 unit=$1-backup units=/etc/systemd/system new condition=
  if [ -n "${2:-}" ]; then condition="ConditionPathExists=$2/current"; fi
  local command=$PWD/scripts/backup/backup.sh
  if [ -n "$condition" ]; then command="/usr/bin/env -i HOME=/root ENV_FILE=$ENV_FILE $command"; fi
  new=$(mktemp -d)
  cat >"$new/$unit.service" <<UNIT
[Unit]
Description=Backup of $project
After=docker.service
Requires=docker.service
$condition
[Service]
Type=oneshot
TimeoutStartSec=infinity
WorkingDirectory=$PWD
Environment=HOME=/root ENV_FILE=$ENV_FILE
ExecStart=$command
UNIT
  cat >"$new/$unit.timer" <<UNIT
[Unit]
Description=Nightly backup of $project

[Timer]
OnCalendar=*-*-* 02:17:00 UTC
Persistent=true

[Install]
WantedBy=timers.target
UNIT
  local changed=no
  if ! cmp -s "$new/$unit.service" "$units/$unit.service" ||
    ! cmp -s "$new/$unit.timer" "$units/$unit.timer"; then
    changed=yes
    install -m 644 "$new/$unit.service" "$new/$unit.timer" "$units/"
  fi
  if [ -n "$condition" ]; then
    # A previous setup may have stopped between installing and loading the units.
    systemctl daemon-reload
    systemctl restart "$unit.timer"
  elif [ "$changed" = yes ]; then
    systemctl daemon-reload
    # Once right away: a schedule that cannot work must not wait for the night to show it.
    # A service cannot inherit the receiver's lock. Check the same command directly under it.
    if [ /proc/self/fd/8 -ef "$(dirname "$ENV_FILE")" ]; then
      "$command" --installing "$(current_release "$(state_dir)" test)" ||
        fail "the site runs, but its backup does not: retry backup.sh"
    else
      systemctl start "$unit.service" ||
        fail "the site runs, but its backup does not: journalctl -u $unit.service"
    fi
  fi
  rm -rf "$new"
  systemctl enable --quiet --now "$unit.timer"
  echo "Backups run every night: $(systemctl show -p NextElapseUSecRealtime --value "$unit.timer")"
}

# The rules of the backup bucket, checked at setup and every night. Both read the bucket's JSON
# answer on stdin, print a number of days or return 1, and stop nothing: the caller decides.
# Longer than 28 days, the lock alone would keep a copy past the promise of 30 days.
bucket_lock_days() {
  jq -er '.ObjectLockConfiguration | select(.ObjectLockEnabled == "Enabled")
    | .Rule.DefaultRetention | select(.Mode == "COMPLIANCE") | .Days | numbers
    | select(. == 27 or . == 28)' 2>/dev/null || return 1
}

# bucket_rule_days <lock>: the days after which a copy and its old versions are gone.
# Rules for the whole bucket only: one limited by a prefix or tag may miss the backups.
# NewerNoncurrentVersions keeps the last old versions forever, so such a rule does not count.
# An expiry inside the lock is not what the README sets up, and providers differ in what it does.
bucket_rule_days() {
  [[ ${1:-} =~ ^[0-9]{1,6}$ ]] || return 1
  jq -er --argjson lock "$1" '[.Rules[]? | select(.Status == "Enabled"
      and ((.Filter // {}) | . == {} or . == {Prefix: ""}) and (.Prefix // "") == "")] as $rules
    | ([$rules[].Expiration.Days | numbers | select(. >= 1)] | min) as $current
    | ([$rules[].NoncurrentVersionExpiration | objects | select(has("NewerNoncurrentVersions") | not)
        | .NoncurrentDays | numbers | select(. >= 1)] | min) as $old
    | select($current != null and $old != null and $current >= $lock and $current + $old <= 29)
    | $current + $old' 2>/dev/null || return 1
}
