#!/usr/bin/env bash
# Sourced by status.sh: errors and slow queries of 24 hours from the container logs.
# Its globals come from common.sh, which status.sh sources first.
# shellcheck disable=SC2153,SC2154

# --- logs: read once per container, for the errors and for the slow queries.

# Reads docker logs with --timestamps; stderr lines come tagged "E ". The log of a day may be
# 100 MB, so this cheap filter counts in one pass and hands on only the few lines jq must read:
# pino errors as E, slow query warnings as S, each after a time of fixed width, and the counts
# last as C. A time that is not one becomes x, so the fixed width always holds.
# A plain line counts only when it begins an error: api, worker and web write their warnings,
# notices and stack traces as plain stderr lines too. It begins one when it starts, after any
# colour codes, with the mark of Next.js errors, the name of an error as Node prints it
# ("TypeError: ...", "Error [ERR_X]: ..."), the last line of a crash ("Node.js v22..."), or a
# fixed beginning of an error line of Next.js, Node, Prisma or web itself.
# shellcheck disable=SC2016
LOG_FILTER='
function begins_error(t) {
  sub(/^(\033\[[0-9;]*m)+/, "", t)
  if (index(t, "\342\250\257") == 1) return 1
  if (t ~ /^([A-Z][A-Za-z0-9_]*)?(Error|Exception)( \[[A-Za-z0-9_]+\])?(:|$)/) return 1
  if (t ~ /^Node\.js v[0-9]/) return 1
  if (t ~ /^(FATAL ERROR: |prisma:error |Invariant: |Invalid configuration:|Failed to prepare server|Error in instrumentation)/) return 1
  if (t ~ /^\[web\] Error report cap: .*(not usable|unknown budget)/) return 1
  return 0
}
{
  line = $0
  stream = "O"
  if (substr(line, 1, 2) == "E ") { stream = "E"; line = substr(line, 3) }
  lines++
  space = index(line, " ")
  stamp = substr(line, 1, 19) "Z"
  if (stamp !~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]Z$/) stamp = "xxxxxxxxxxxxxxxxxxxx"
  text = (space > 0) ? substr(line, space + 1) : ""
  if (kind == "postgres") { if (text ~ /(ERROR|FATAL|PANIC): /) errors++; next }
  if (kind == "redis") { if (text ~ /^[0-9]+:[A-Z] .* # /) errors++; next }
  if (kind == "caddy") {
    if (index(text, "{\"level\":\"error\"") == 1 || index(text, "{\"level\":\"fatal\"") == 1 ||
      index(text, "{\"level\":\"panic\"") == 1) errors++
    next
  }
  if (substr(text, 1, 9) != "{\"level\":") {
    # A crash or a framework prints plain text to stderr; it is counted, never shown.
    if (stream == "E" && begins_error(text)) errors++
    next
  }
  level = substr(text, 10) + 0
  if (level >= 50) {
    errors++
    # An oversized line still counts as an error, with its fields unread.
    print "E" stamp (length(text) <= 65536 ? text : "{}")
  } else if (level == 40 && index(text, "\"msg\":\"Slow quer") > 0 && length(text) <= 65536) {
    print "S" stamp text
  }
}
END { printf "C%20s[%d,%d]\n", "", lines, errors }'

# Reads each line on its own: fromjson? makes a broken line an empty object and loses no other.
# Fields that do not look like a code, a number or a name become -, so that no text, tab or line
# break reaches the shell, which checks each value against its own strict pattern again.
LOG_READER='
def text: if type == "string" then . elif type == "number" then tostring else "" end;
def at(path): (try getpath(path) catch null) | text | if test("^[A-Za-z0-9_.:$-]{1,100}$") then . else "-" end;
def whole: text | if test("^[0-9]{1,15}$") then tonumber else null end;
reduce (inputs | {kind: .[0:1], stamp: .[1:21], json: ((.[21:] | fromjson?) // null)}) as $line
  ({count: null, errors: [], slow: 0, left: 0, top: []};
    ($line.json | objects // {}) as $j
    | if $line.kind == "C" then .count = ($line.json | arrays // null)
    elif $line.kind == "E" then
      .errors = (.errors + [[($line.stamp | if test("^[0-9T:-]{19}Z$") then . else "-" end),
        ($j | at(["err", "code"])), ($j | at(["err", "type"])),
        ($j | if has("reqId") then at(["reqId"]) else at(["req", "id"]) end)]])[-10:]
    elif $line.kind == "S" and $j.msg == "Slow query" and ($j.ms | whole) != null then
      .slow += 1 | .top = ((.top + [[($j.ms | whole), ($j | at(["query"]))]]) | sort_by(-.[0]) | .[:5])
    elif $line.kind == "S" and $j.msg == "Slow queries left out" and ($j.skipped | whole) != null then
      .left += ($j.skipped | whole)
    else . end)
| select(.count | length == 2)
| "lines\t\(.count[0])", "errors\t\(.count[1])",
  (.errors[] | "error\t" + join("\t")),
  "slow\t\(.slow)", "left\t\(.left)", (.top[] | "top\t\(.[0])\t\(.[1])")'

declare -A log_errors=() log_cut=() log_slow=() log_left=()
log_state=()
error_rows=()
slow_rows=()
read_log() {
  local service=$1 kind=$2 cap=$3 seconds=$4 id report status tag a b c d lines=0
  id=$(field "$service" 0)
  if [ -n "$containers_state" ]; then log_state+=("$service: $containers_state"); return 1; fi
  if [ -z "$id" ]; then log_state+=("$service: no container"); return 1; fi
  if [ "$docker_state" != ok ]; then log_state+=("$service: $(reason 201 Docker)"); return 1; fi
  command -v jq >/dev/null || { log_state+=("$service: jq is not installed"); return 1; }
  # A line cap and a time limit, and a cut log says "at least".
  report=$({ bounded "$seconds" docker logs --timestamps --since 24h --tail "$cap" "$id" </dev/null 2>&1 1>&3 3>&- |
    sed 's/^/E /'; } 3>&1 | awk -v kind="$kind" "$LOG_FILTER" 2>/dev/null | jq -nrR "$LOG_READER" 2>/dev/null
  printf 'status\t%s\n' "${PIPESTATUS[0]}")
  status=${report##*status$'\t'}
  while IFS=$'\t' read -r tag a b c d; do
    case $tag in
      lines) lines=$a ;;
      errors) log_errors[$service]=$a ;;
      error) error_rows+=("$a"$'\t'"$service"$'\t'"$b"$'\t'"$c"$'\t'"$d") ;;
      slow) log_slow[$service]=$a ;;
      left) log_left[$service]=$a ;;
      top) slow_rows+=("$a"$'\t'"$b") ;;
    esac
  done <<<"$report"
  case $status in
    0) if [ "$lines" -ge "$cap" ]; then log_cut[$service]=yes; fi ;;
    124 | 137)
      if [ "$lines" -gt 0 ]; then
        log_cut[$service]=yes
      else
        docker_state=hung
        log_state+=("$service: $(reason "$status" Docker)")
        return 1
      fi ;;
    *) log_state+=("$service: $(reason "$status" Docker)"); return 1 ;;
  esac
  [[ ${log_errors[$service]:-} =~ $NUMBER ]] || { log_state+=("$service: its log cannot be read"); return 1; }
}

logs_read=no
read_logs() {
  [ "$logs_read" = no ] || return 0
  logs_read=yes
  local service
  for service in "${RELEASED[@]}"; do read_log "$service" pino "$LOG_LINES" 15; done
  for service in postgres redis caddy; do read_log "$service" "$service" "$OTHER_LOG_LINES" 8; done
}

# in_order <array name>: its lines in byte order in ordered, by insertion: at most a few dozen.
ordered=()
in_order() {
  local -n items=$1
  local item index
  ordered=()
  for item in "${items[@]}"; do
    index=${#ordered[@]}
    while [ "$index" -gt 0 ] && [[ ${ordered[index - 1]} > $item ]]; do
      ordered[index]=${ordered[index - 1]}
      index=$((index - 1))
    done
    ordered[index]=$item
  done
}

# count <service> [line kind]: "N error lines" or "at least N error lines".
count() { printf '%s%s' "${log_cut[$1]:+at least }" "$(many "${log_errors[$1]}" "${2:-error} line")"; }

section_errors() {
  local service problem row rows=() stamp name code type request others=''
  section 'errors of 24 hours'
  read_logs
  for service in "${RELEASED[@]}" postgres redis caddy; do
    problem=''
    for row in "${log_state[@]}"; do [[ $row != "$service: "* ]] || problem=${row#*: }; done
    if [ -n "$problem" ]; then
      mark '?' "$service: $problem"
    elif [[ " ${RELEASED[*]} " == *" $service "* ]]; then
      if [ "${log_errors[$service]}" -gt 0 ]; then
        mark WARN "$service: $(count "$service")"
      else
        mark ok "$service: $(count "$service")"
      fi
    else
      # Redis has no error level: it counts the lines of its warning level.
      if [ "$service" = redis ]; then others+=", redis $(count redis warning)"; else others+=", $service $(count "$service")"; fi
    fi
  done
  # Database, Redis and Caddy log what scanners and clients do wrong too: a count only.
  if [ -n "$others" ]; then mark - "${others#, }"; fi
  # The last ten of api, worker and web: time, service, code or type, request number.
  for row in "${error_rows[@]}"; do
    IFS=$'\t' read -r stamp name code type request <<<"$row"
    [[ $stamp =~ $TIME ]] || continue
    if ! [[ $code =~ $CODE ]]; then code=$type; fi
    [[ $code =~ $CODE ]] || code=-
    [[ $request =~ $UUID ]] || request=-
    rows+=("${stamp/T/ } $name $code $request")
  done
  in_order rows
  # A negative offset past the start gives nothing, so the start is counted.
  local first=$((${#ordered[@]} > 10 ? ${#ordered[@]} - 10 : 0))
  for row in "${ordered[@]:first}"; do mark - "$row"; done
}

section_slow() {
  local service problem row ms name total=0 left=0 cut='' shown=0 list='' rows=() index
  section 'slow queries of 24 hours'
  read_logs
  for service in api worker; do
    problem=''
    for row in "${log_state[@]}"; do [[ $row != "$service: "* ]] || problem=${row#*: }; done
    if [ -n "$problem" ]; then
      mark '?' "slow queries of $service: $problem"
      continue
    fi
    [[ ${log_slow[$service]:-} =~ $NUMBER && ${log_left[$service]:-} =~ $NUMBER ]] || continue
    total=$((total + log_slow[$service]))
    left=$((left + log_left[$service]))
    list+=", $service ${log_cut[$service]:+at least }${log_slow[$service]}"
    [ -z "${log_cut[$service]:-}" ] || cut='at least '
  done
  [ -n "$list" ] || return 0
  # Information only: lock waits and the first query of a connection are slow by design.
  if [ "$left" -gt 0 ]; then list+="; $left more left out by the log limit"; fi
  mark - "${cut}$(many "$total" 'slow query' 'slow queries') (${list#, })"
  rows=()
  for row in "${slow_rows[@]}"; do
    IFS=$'\t' read -r ms name <<<"$row"
    [[ $ms =~ $NUMBER ]] || continue
    [[ $name =~ $QUERY ]] || name=-
    # Zero-padded, so that the order of text is the order of numbers.
    printf -v row '%018d %s' "$ms" "$name"
    rows+=("$row")
  done
  in_order rows
  for ((index = ${#ordered[@]} - 1; index >= 0 && shown < 5; index--)); do
    row=${ordered[index]}
    mark - "$((10#${row%% *})) ms ${row#* }"
    shown=$((shown + 1))
  done
  if [ "$total" -gt "$shown" ]; then mark - "$((total - shown)) more not shown"; fi
}
