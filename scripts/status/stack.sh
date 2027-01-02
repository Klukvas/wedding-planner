#!/usr/bin/env bash
# Sourced by status.sh: the containers of the project, their release, state, memory and disk.
# Its globals come from common.sh, which status.sh sources first.
# shellcheck disable=SC2153,SC2154

# --- containers: listed through the project label, never through compose, which needs the settings.

declare -A by_service=()
declare -A count_of=()
ids=()
running=()
scripts_running=0
containers_state=
gather_containers() {
  local list details line id service oneoff script status health restarts code started finished oom image image_id
  if [ -z "$project" ]; then
    containers_state=$settings_state
    return 1
  fi
  command -v docker >/dev/null || { containers_state='docker is not installed'; docker_state=missing; return 1; }
  if ! dock list 10 ps -a --no-trunc --filter "label=com.docker.compose.project=$project" --format '{{.ID}}'; then
    containers_state=$(reason "$docker_status" Docker)
    return 1
  fi
  for id in $list; do
    [[ $id =~ ^[0-9a-f]{64}$ ]] || { containers_state='Docker gave an unexpected answer'; return 1; }
    ids+=("$id")
  done
  [ "${#ids[@]}" -gt 0 ] || return 0
  # Named fields only: the whole inspection holds the environment with its secrets. A missing
  # label or health check is read through index and with: older Docker fails the whole
  # inspection on a key that is not there.
  if ! dock details 10 inspect --format '{{.Id}}|{{index .Config.Labels "com.docker.compose.service"}}|{{with index .Config.Labels "com.docker.compose.oneoff"}}{{if eq . "True"}}yes{{end}}{{end}}|{{if index .Config.Labels "wedding.script-run"}}yes{{end}}|{{.State.Status}}|{{with index .State "Health"}}{{.Status}}{{end}}|{{.RestartCount}}|{{.State.ExitCode}}|{{.State.StartedAt}}|{{.State.FinishedAt}}|{{.State.OOMKilled}}|{{.Config.Image}}|{{.Image}}' "${ids[@]}"; then
    containers_state=$(reason "$docker_status" Docker)
    return 1
  fi
  ids=()
  while IFS='|' read -r id service oneoff script status health restarts code started finished oom image image_id; do
    [[ $id =~ ^[0-9a-f]{64}$ ]] || continue
    # A running backup or release step must not look like a second api.
    if [ -n "$oneoff" ] || [ -n "$script" ]; then
      if [ "$status" = running ]; then scripts_running=$((scripts_running + 1)); fi
      continue
    fi
    [[ " ${SERVICES[*]} " == *" $service "* ]] || service=other
    count_of[$service]=$((${count_of[$service]:-0} + 1))
    ids+=("$id")
    by_service[$service]="$id|$status|$health|$restarts|$code|$started|$finished|$oom|$image|$image_id"
    if [ "$status" = running ]; then running+=("$id"); fi
  done <<<"$details"
}

# field <service> <index>: one value of the inspection above.
field() {
  local values
  IFS='|' read -ra values <<<"${by_service[$1]:-}"
  printf '%s' "${values[$2]:-}"
}

service_of() {
  local service
  for service in "${!by_service[@]}"; do
    if [ "$(field "$service" 0)" = "$1" ]; then printf '%s' "$service"; return; fi
  done
}

# --- release

current=
section_release() {
  local previous service image tag id expected wanted mismatch=0
  section release
  if [ -z "$state" ]; then
    mark '?' "release: $settings_state"
  else
    if [ "$target" = test ]; then mark - 'this server runs the test stand'; else mark - 'this server runs production'; fi
    if [ ! -e "$state/current" ] && [ ! -L "$state/current" ]; then
      if [ -e "$state" ] && { [ ! -r "$state" ] || [ ! -x "$state" ]; }; then
        mark '?' 'the release directory cannot be read: run with sudo'
      else
        mark FAIL 'no release is recorded in current'
      fi
    elif current=$(read_pointer "$state/current" "$target" 2>/dev/null); then
      mark ok "current release $current"
    elif [ ! -r "$state/current" ]; then
      current=
      mark '?' 'current cannot be read: run with sudo'
    else
      current=
      mark FAIL 'current is not a valid release record: check it and its active link'
    fi
    if previous=$(read_pointer "$state/previous" "$target" 2>/dev/null); then
      mark - "previous release $previous"
    fi
    if [ -e "$state/recovery-failed" ]; then
      mark FAIL 'a failed release could not be undone: check the server now (recovery-failed in the release directory)'
    fi
  fi
  running_now 'a release or rollback' 'scripts/deploy/(deploy|rollback|production)[.]sh' \
    'a release or rollback runs now: containers and queues below may show it half done'
  if [ -n "$containers_state" ]; then
    mark '?' "images of the containers: $containers_state"
    return
  fi
  # The tag names the release; the image ID shows whether the tag was moved to other contents.
  for service in "${SERVICES[@]}"; do
    [ -n "${by_service[$service]:-}" ] || continue
    if [ "$docker_state" != ok ]; then
      mark '?' "images of the containers: $(reason 201 Docker)"
      break
    fi
    image=$(field "$service" 8)
    id=$(field "$service" 9)
    [[ $image =~ ^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,254}$ && $id =~ ^sha256:[0-9a-f]{64}$ ]] || {
      mark '?' "$service: the image of its container cannot be read"
      # Its release is then unknown too, so the line below must not claim it.
      if [[ " ${RELEASED[*]} " == *" $service "* ]]; then mismatch=1; fi
      continue
    }
    if [[ " ${RELEASED[*]} migrate " == *" $service "* ]]; then
      tag=${image##*:}
      if [[ $image != *:* || $image == *@* || ! $tag =~ $TAG ]]; then
        mark '?' "$service: the release of its image cannot be read"
        if [ "$service" != migrate ]; then mismatch=1; fi
      elif [ "$service" = migrate ]; then
        # A rollback starts only api, worker and web: migrate keeps the last release that ran it.
        mark - "migrate last ran release $tag"
      elif [ -n "$current" ] && [ "$tag" != "$current" ]; then
        mark FAIL "$service runs release $tag, current is $current"
        mismatch=1
      fi
    fi
    if dock expected 10 image inspect --format '{{.Id}}' "$image"; then
      if [ "$expected" != "$id" ]; then
        mark FAIL "$service: its image was replaced under the same tag; the container runs the old one"
      fi
    elif [ "$docker_status" = 1 ]; then
      mark WARN "$service: the image of its container is no longer here under its tag"
    else
      mark '?' "$service: its image $(reason "$docker_status" Docker)"
    fi
  done
  if [ -n "$current" ]; then
    wanted=0
    for service in "${RELEASED[@]}"; do [ -z "${by_service[$service]:-}" ] || wanted=$((wanted + 1)); done
    if [ "$wanted" = "${#RELEASED[@]}" ] && [ "$mismatch" = 0 ] && [ "$docker_state" = ok ]; then
      mark ok "api, worker and web run release $current"
    fi
  fi
}

# running_now <name> <pattern> <text>: pgrep only counts, it never prints a command line here.
running_now() {
  local count status=0
  count=$(bounded 5 pgrep -fc -- "$2" </dev/null 2>/dev/null) || status=$?
  if [ "$status" = 0 ] && [[ $count =~ $NUMBER ]]; then
    mark - "$3"
    busy+=("$1")
  elif [ "$status" != 1 ]; then
    mark '?' "whether $1 runs now: $(reason "$status" pgrep)"
  fi
}

# --- containers

section_containers() {
  local service values status health restarts code started finished oom since oom_events line
  section containers
  if [ -n "$containers_state" ]; then
    mark '?' "containers: $containers_state"
    return
  fi
  if [ "$scripts_running" -gt 0 ]; then
    mark - "$(many "$scripts_running" 'script container') of a backup, restore or release step running now"
  fi
  if [ -n "${count_of[other]:-}" ]; then
    mark - "$(many "${count_of[other]}" container) of the project belong to no known service"
  fi
  oom_events=
  # OOMKilled is reset when Docker starts the container again; the events of a day are not.
  if dock oom_events 10 events --since $((now - 86400)) --until "$now" --filter type=container \
    --filter event=oom --filter "label=com.docker.compose.project=$project" \
    --format '{{index .Actor.Attributes "com.docker.compose.service"}}'; then
    :
  else
    mark '?' "killed for memory in 24 hours: $(reason "$docker_status" Docker)"
    oom_events=unknown
  fi
  for service in "${SERVICES[@]}"; do
    if [ -z "${by_service[$service]:-}" ]; then
      mark FAIL "$service: no container"
      continue
    fi
    IFS='|' read -ra values <<<"${by_service[$service]}"
    status=${values[1]:-}
    health=${values[2]:-}
    restarts=${values[3]:-}
    code=${values[4]:-}
    started=${values[5]:-}
    finished=${values[6]:-}
    oom=${values[7]:-}
    [[ $status =~ ^(created|restarting|running|removing|paused|exited|dead)$ ]] || {
      mark '?' "$service: its state cannot be read"
      continue
    }
    if [ "${count_of[$service]}" -gt 1 ]; then
      mark FAIL "$service: ${count_of[$service]} containers where one is expected"
    fi
    if [ "$service" = migrate ]; then
      if [ "$status" = exited ] && [ "$code" = 0 ]; then
        if parse_time "$finished"; then
          mark ok "migrate finished with 0 at $(when "$epoch")"
        else
          mark ok 'migrate finished with 0'
        fi
      elif [ "$status" = exited ] && [[ $code =~ $NUMBER ]]; then
        mark FAIL "migrate ended with $code: the database may not match the release"
      elif [ "$status" = running ]; then
        mark - 'migrate runs now'
      else
        mark FAIL "migrate is $status"
      fi
      continue
    fi
    since=
    if parse_time "$started"; then since=" since $(when "$epoch")"; fi
    [[ $code =~ $NUMBER ]] || code=
    if [ "$status" != running ]; then
      mark FAIL "$service is $status${code:+ (exit $code)}"
    elif [ "$health" = unhealthy ]; then
      mark FAIL "$service runs but is unhealthy$since"
    elif [ "$health" = starting ]; then
      mark WARN "$service runs, health check still starting$since"
    elif [ -n "$health" ] && [ "$health" != healthy ]; then
      mark '?' "$service: its health cannot be read"
    else
      mark ok "$service runs${health:+ and is healthy}$since"
    fi
    if [[ $restarts =~ $NUMBER ]] && [ "$restarts" -gt 0 ]; then
      if parse_time "$started" && [ $((now - epoch)) -lt 3600 ]; then
        mark WARN "$service was started again by Docker $(many "$restarts" time), last within the hour"
      else
        mark - "$service was started again by Docker $(many "$restarts" time)"
      fi
    elif ! [[ $restarts =~ $NUMBER ]]; then
      mark '?' "$service: its restarts cannot be read"
    fi
    if [ "$oom" = true ]; then
      mark FAIL "$service was killed for lack of memory"
    elif [ "$oom_events" != unknown ]; then
      local times=0
      while IFS= read -r line; do [ "$line" != "$service" ] || times=$((times + 1)); done <<<"$oom_events"
      if [ "$times" -gt 0 ]; then mark WARN "$service was killed for lack of memory $(many "$times" time) in 24 hours"; fi
    fi
  done
}
# --- memory and disk

section_memory() {
  local stats line id percent service list='' high=() total available swap_total swap_free key value
  section 'memory and disk'
  if [ -n "$containers_state" ]; then
    mark '?' "memory of the containers: $containers_state"
  elif [ "${#running[@]}" -gt 0 ]; then
    if dock stats 15 stats --no-stream --no-trunc --format '{{.ID}} {{.MemPerc}}' "${running[@]}"; then
      while read -r id percent; do
        service=$(service_of "$id")
        [ -n "$service" ] && [[ $percent =~ ^([0-9]{1,3})(\.[0-9]+)?%$ ]] || continue
        percent=${BASH_REMATCH[1]}
        list+=", $service $percent%"
        if [ "$percent" -ge 90 ]; then high+=("$service $percent%"); fi
      done <<<"$stats"
      if [ -z "$list" ]; then
        mark '?' 'memory of the containers: Docker gave an unexpected answer'
      elif [ "${#high[@]}" -gt 0 ]; then
        mark WARN "near their memory limit: ${high[*]}"
        mark - "memory of their limits: ${list#, }"
      else
        mark ok "memory of their limits: ${list#, }"
      fi
    else
      mark '?' "memory of the containers: $(reason "$docker_status" Docker)"
    fi
  fi
  # At maxmemory Redis refuses writes and the queues stop, long before its container's limit.
  if read_queues; then
    local used='' max='' values=()
    read -ra values <<<"${reply[memory]:-}"
    for value in "${values[@]}"; do
      case $value in
        used_memory:*) used=${value#*:} ;;
        maxmemory:*) max=${value#*:} ;;
      esac
    done
    if ! [[ $used =~ $NUMBER && $max =~ $NUMBER ]]; then
      mark '?' 'memory of redis: unexpected answer'
    elif [ "$max" = 0 ]; then
      mark - "redis holds $(size $((used / 1024))) and has no memory ceiling"
    # used * 100 / max >= 80, without a product that overflows for large values.
    elif [ "$used" -ge $((max - max / 5)) ]; then
      mark WARN "redis holds $(size $((used / 1024))) of its $(size $((max / 1024))) ceiling: at the ceiling jobs cannot be added"
    else
      mark ok "redis holds $(size $((used / 1024))) of its $(size $((max / 1024))) ceiling"
    fi
  else
    mark '?' "memory of redis: $redis_state"
  fi
  total='' available='' swap_total='' swap_free=''
  if [ -r /proc/meminfo ]; then
    while read -r key value _; do
      case $key in
        MemTotal:) total=$value ;;
        MemAvailable:) available=$value ;;
        SwapTotal:) swap_total=$value ;;
        SwapFree:) swap_free=$value ;;
      esac
    done </proc/meminfo
  fi
  if [[ $total =~ $NUMBER && $available =~ $NUMBER ]] && [ "$total" -gt 0 ]; then
    if [ $((available * 100 / total)) -lt 10 ]; then
      mark WARN "host memory: only $(size "$available") of $(size "$total") available"
    else
      mark ok "host memory: $(size "$available") of $(size "$total") available"
    fi
  else
    mark '?' 'host memory: /proc/meminfo cannot be read'
  fi
  if [[ $swap_total =~ $NUMBER && $swap_free =~ $NUMBER ]]; then
    if [ "$swap_total" = 0 ]; then
      mark - 'no swap'
    elif [ $(((swap_total - swap_free) * 100 / swap_total)) -gt 50 ]; then
      mark WARN "swap: $(size $((swap_total - swap_free))) of $(size "$swap_total") in use"
    else
      mark ok "swap: $(size $((swap_total - swap_free))) of $(size "$swap_total") in use"
    fi
  fi
  disk project "$ROOT"
  if [ -n "$backups" ]; then disk backups "$backups"; else mark '?' "disk of the backups: $settings_state"; fi
  local root=''
  if [ "$docker_state" = missing ]; then
    mark '?' 'disk of the Docker data: docker is not installed'
  elif ! dock root 10 info --format '{{.DockerRootDir}}'; then
    mark '?' "disk of the Docker data: $(reason "$docker_status" Docker)"
  elif [[ $root =~ ^/[A-Za-z0-9._/-]{0,250}$ ]]; then
    disk 'Docker data' "$root"
  else
    mark '?' 'disk of the Docker data: Docker gave an unexpected answer'
  fi
}

# disk <role> <folder>: free space of the file system that holds it. The folder is not printed.
disk() {
  local answer status=0 blocks used free percent
  if [ ! -e "$2" ]; then
    mark '?' "disk of the $1: the folder is not there"
    return
  fi
  answer=$(bounded 10 df -P -k -- "$2" </dev/null 2>/dev/null) || status=$?
  if [ "$status" != 0 ]; then
    mark '?' "disk of the $1: $(reason "$status" df)"
    return
  fi
  read -r _ blocks used free percent _ <<<"${answer##*$'\n'}"
  percent=${percent%\%}
  if ! [[ $blocks =~ $NUMBER && $used =~ $NUMBER && $free =~ $NUMBER && $percent =~ ^[0-9]{1,3}$ ]]; then
    mark '?' "disk of the $1: df gave an unexpected answer"
  elif [ "$percent" -ge 95 ]; then
    mark FAIL "disk of the $1: only $(size "$free") free, $percent% used"
  elif [ "$percent" -ge 85 ]; then
    mark WARN "disk of the $1: $(size "$free") free, $percent% used"
  else
    mark ok "disk of the $1: $(size "$free") free, $percent% used"
  fi
}
