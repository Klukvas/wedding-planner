#!/usr/bin/env bash
# Sourced by status.sh: the BullMQ queues, read from Redis with read commands only.
# Its globals come from common.sh, which status.sh sources first.
# shellcheck disable=SC2153,SC2154

# --- Redis: one docker exec of redis-cli, with read commands from a fixed list.

REDIS_READS=' LLEN ZCARD HGET PTTL ZRANGE ZREVRANGE LINDEX ZSCORE INFO ECHO '
REDIS_MARK='status-reply-end'
redis_state=
declare -A reply=()
# redis_read <name> <command>...: each answer lands in reply[name], its lines joined by spaces.
redis_read() {
  local id commands='' line name names=() answer status=0 index=0 part=''
  id=$(field redis 0)
  if [ -n "$containers_state" ]; then redis_state=$containers_state; return 1; fi
  if [ -z "$id" ] || [ "$(field redis 1)" != running ]; then redis_state='redis does not run'; return 1; fi
  while [ "$#" -gt 0 ]; do
    name=$1 line=$2
    shift 2
    # Refuses anything but a read, whatever builds the list.
    [[ $REDIS_READS == *" ${line%% *} "* && $line =~ ^[A-Za-z0-9\ :._-]+$ ]] || {
      redis_state='a command that is not a read was refused'
      return 1
    }
    names+=("$name")
    commands+="$line"$'\n'"ECHO $REDIS_MARK"$'\n'
  done
  if [ "$docker_state" != ok ]; then redis_state=$(reason 201 Docker); return 1; fi
  answer=$(bounded 10 docker exec -i "$id" redis-cli <<<"$commands" 2>/dev/null) || status=$?
  case $status in 124 | 137) docker_state=hung ;; esac
  if [ "$status" != 0 ]; then redis_state=$(reason "$status" redis-cli); return 1; fi
  while IFS= read -r line; do
    line=${line%$'\r'}
    if [ "$line" = "$REDIS_MARK" ]; then
      [ "$index" -lt "${#names[@]}" ] || break
      reply[${names[index]}]=${part# }
      index=$((index + 1))
      part=''
    else
      part+=" $line"
    fi
  done <<<"$answer"
  if [ "$index" != "${#names[@]}" ]; then redis_state='redis-cli gave an unexpected answer'; return 1; fi
}

queues_read=no
read_queues() {
  local queue key commands=()
  [ "$queues_read" = no ] || { [ -z "$redis_state" ]; return; }
  queues_read=yes
  for queue in "${QUEUES[@]}"; do
    key=$QUEUE_PREFIX:$queue
    commands+=("$queue.wait" "LLEN $key:wait" "$queue.active" "LLEN $key:active"
      "$queue.delayed" "ZCARD $key:delayed" "$queue.prioritized" "ZCARD $key:prioritized"
      "$queue.failed" "ZCARD $key:failed" "$queue.paused" "HGET $key:meta paused"
      "$queue.limiter" "PTTL $key:limiter" "$queue.due" "ZRANGE $key:delayed 0 0 WITHSCORES"
      "$queue.newest" "ZREVRANGE $key:failed 0 0 WITHSCORES" "$queue.head" "LINDEX $key:wait -1")
  done
  commands+=(tick "ZSCORE $QUEUE_PREFIX:cron:repeat tick" memory 'INFO memory')
  redis_read "${commands[@]}"
}

# score <reply of a range WITHSCORES>: the score, never the member (a job id).
score() {
  local value=${1##* }
  [[ $1 == *' '* && $value =~ $NUMBER ]] && printf '%s' "$value"
}
# --- queues

section_queues() {
  local queue waiting active delayed failures paused limiter due newest head names=() line
  section queues
  if ! read_queues; then
    mark '?' "queues: $redis_state"
    return
  fi
  # The age of the job that waits longest, from its creation time: an id is never printed.
  for queue in "${QUEUES[@]}"; do
    head=${reply[$queue.head]:-}
    if [[ $head =~ ^[A-Za-z0-9_.:-]{1,128}$ && $head != 0:* ]]; then
      names+=("$queue.created" "HGET $QUEUE_PREFIX:$queue:$head timestamp")
    fi
  done
  if [ "${#names[@]}" -gt 0 ]; then redis_read "${names[@]}" || names=(); fi
  for queue in "${QUEUES[@]}"; do
    waiting=${reply[$queue.wait]:-} active=${reply[$queue.active]:-} delayed=${reply[$queue.delayed]:-}
    failures=${reply[$queue.failed]:-} paused=${reply[$queue.paused]:-} limiter=${reply[$queue.limiter]:-}
    if ! [[ $waiting =~ $NUMBER && $active =~ $NUMBER && $delayed =~ $NUMBER && $failures =~ $NUMBER &&
      ${reply[$queue.prioritized]:-} =~ $NUMBER && $limiter =~ ^-?[0-9]{1,12}$ ]]; then
      mark '?' "$queue: redis-cli gave an unexpected answer"
      continue
    fi
    # The application sets no priorities, but such jobs wait all the same.
    waiting=$((waiting + ${reply[$queue.prioritized]}))
    line="$queue: $waiting waiting, $active active, $delayed delayed, $failures failed"
    due=$(score "${reply[$queue.due]:-}")
    if [ "$delayed" -gt 0 ] && [ -z "$due" ]; then
      mark '?' "$line; the next delayed job cannot be read"
    elif [ -n "$due" ] && [ $((due / 4096 / 1000)) -lt $((now - 300)) ]; then
      # BullMQ keeps the due time times 4096 in the score. Due long ago: nothing promotes jobs.
      mark FAIL "$line; a delayed job is due since $(when $((due / 4096 / 1000))): is the worker running?"
    elif [ "$paused" = 1 ]; then
      mark WARN "$line; the queue is paused"
    elif [ "$waiting" -gt 0 ] && [ "$active" = 0 ] && [ "$limiter" -le 0 ]; then
      mark WARN "$line; none is being worked on"
    else
      mark ok "$line"
    fi
    if [ "$waiting" -gt 0 ] && [[ ${reply[$queue.created]:-} =~ $NUMBER ]]; then
      local created=$((${reply[$queue.created]} / 1000))
      if [ $((now - created)) -gt 3600 ]; then
        mark WARN "$queue: the job that waits longest was created $(ago "$created")"
      else
        mark - "$queue: the job that waits longest was created $(ago "$created")"
      fi
    fi
    newest=$(score "${reply[$queue.newest]:-}")
    if [ -n "$newest" ]; then mark - "$queue: the newest failure $(when $((newest / 1000)))"; fi
  done
  # The scheduler keeps its next run in the score of the tick; stuck long past it, cron stopped.
  local tick=${reply[tick]:-}
  if [ -z "$tick" ]; then
    mark FAIL 'cron has no schedule: the worker adds it when it starts'
  elif ! [[ $tick =~ $NUMBER ]]; then
    mark '?' 'cron: its schedule cannot be read'
  elif [ $((tick / 1000)) -lt $((now - 2 * CRON_EVERY_MS / 1000)) ]; then
    mark FAIL "cron: its run was due at $(when $((tick / 1000))) and did not happen"
  else
    mark ok "cron: next run $(when $((tick / 1000)))"
  fi
}
