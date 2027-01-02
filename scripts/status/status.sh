#!/usr/bin/env bash
# What runs on this server, whether it is healthy, whether jobs and backups move, and what went
# wrong in the last 24 hours. It only reads: no container, file, lock or setting is changed.
# usage: sudo scripts/status/status.sh      (ENV_FILE names the settings file, .env.production by default)
# Each line begins with ok, WARN, FAIL, ? (could not be read) or - (information). Times are UTC.
# Exit: 0 all well, 1 at least one WARN or FAIL, 2 nothing wrong seen but something could not be read.
#
# The output may be pasted into a chat or a ticket: it holds counts, times, release tags, fixed
# names and values that passed a strict pattern, never a text from a log, a job, a tool or a setting.
set +x
# No -e: a part that cannot be read must not end the report, the one moment it is needed.
set -uo pipefail
export LC_ALL=C TZ=UTC
# Associative arrays, namerefs and printf %()T need bash 4.3, which every supported server has.
if [ "${BASH_VERSINFO[0]}" -lt 4 ] || { [ "${BASH_VERSINFO[0]}" = 4 ] && [ "${BASH_VERSINFO[1]}" -lt 3 ]; }; then
  echo '?    this command needs bash 4.3 or newer'
  echo '-- Nothing could be read.'
  exit 2
fi
# Only read_pointer: the rest of lib.sh stops without a settings file or reads defaults when the
# file is private, and this command must say so instead.
source "$(dirname "$0")/../deploy/lib.sh" --release-checks-only

source "$(dirname "$0")/common.sh"
source "$(dirname "$0")/stack.sh"
source "$(dirname "$0")/queues.sh"
source "$(dirname "$0")/backup.sh"
source "$(dirname "$0")/logs.sh"

summary() {
  local problems=$((warned + failed)) text
  if [ "$problems" -gt 0 ]; then
    text="Something needs a look: $failed FAIL and $warned WARN"
    if [ "$unread" -gt 0 ]; then text+=", and $(many "$unread" part) could not be read"; fi
  elif [ "$unread" -gt 0 ]; then
    text="Nothing wrong was seen, but $(many "$unread" part) could not be read"
    if [ "$EUID" != 0 ]; then text+="; run it with sudo"; fi
  else
    text='All is well'
  fi
  if [ "${#busy[@]}" = 1 ]; then text+=", while ${busy[0]} runs"; fi
  if [ "${#busy[@]}" -gt 1 ]; then text+=", while ${busy[0]} and ${busy[1]} run"; fi
  printf -- '-- %s.\n' "$text"
  if [ "$problems" -gt 0 ]; then return 1; fi
  if [ "$unread" -gt 0 ]; then return 2; fi
  return 0
}

main() {
  resolve_settings
  gather_containers
  section_release
  section_containers
  section_memory
  section_queues
  section_backup
  section_errors
  section_slow
  summary
}

main
