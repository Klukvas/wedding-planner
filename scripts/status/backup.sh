#!/usr/bin/env bash
# Sourced by status.sh: the backup files and the nightly run.
# Its globals come from common.sh, which status.sh sources first.
# shellcheck disable=SC2153,SC2154

# --- last backup

section_backup() {
  local stamp newest='' complete='' file name epoch_complete
  section 'last backup'
  running_now 'a backup or restore' 'scripts/backup/(backup|restore)[.]sh' 'a backup or restore runs now'
  if [ -z "$backups" ]; then
    mark '?' "backup files: $settings_state"
  elif [ ! -d "$backups" ] && [ ! -e "$backups" ]; then
    mark FAIL 'the backup directory is not there'
  elif [ ! -r "$backups" ] || [ ! -x "$backups" ]; then
    mark '?' 'the backup directory cannot be read: run with sudo'
  else
    # The same rule as backup.sh: a set is a dump, its journal and its file list of one stamp.
    for file in "$backups"/db-*.dump "$backups"/db-*.dump.enc; do
      [ -f "$file" ] || continue
      name=${file##*/db-}
      stamp=${name%.enc}
      stamp=${stamp%.dump}
      [[ $stamp =~ $STAMP ]] || continue
      if [[ $stamp > $newest ]]; then newest=$stamp; fi
      [ -f "$backups/journal-$stamp.jsonl" ] || continue
      [ -f "$backups/files-$stamp.list" ] || [ -f "$backups/files-$stamp.list.enc" ] || continue
      [ ! -e "$backups/files-$stamp.unfinished" ] && [ ! -e "$backups/files-$stamp.unfinished.enc" ] || continue
      if [[ $stamp > $complete ]]; then complete=$stamp; fi
    done
    if [ -z "$complete" ]; then
      mark FAIL 'no complete backup: no dump with its journal and file list'
    else
      [[ $complete =~ $STAMP ]]
      epoch_of "${BASH_REMATCH[@]:1:6}"
      epoch_complete=$epoch
      if [ $((now - epoch_complete)) -gt $((26 * 3600)) ]; then
        mark FAIL "the last complete backup is from $(when "$epoch_complete"), $(ago "$epoch_complete")"
      else
        mark ok "the last complete backup is from $(when "$epoch_complete"), $(ago "$epoch_complete")"
      fi
    fi
    if [ -n "$newest" ] && [[ $newest > $complete ]]; then
      if [[ " ${busy[*]} " == *backup* ]]; then
        mark - 'a newer backup is being written now'
      else
        mark FAIL 'the newest dump has no journal or no finished file list: that backup is incomplete'
      fi
    fi
  fi
  backup_unit
}

# The nightly run is a systemd unit named after the project; its journal holds the run's output.
backup_unit() {
  local answer status=0 key value load='' active='' result='' exit_status='' finished='' invocation='' time
  local lines errors=0 warnings=0 line
  if [ -z "$project" ]; then
    mark '?' "the nightly backup run: $settings_state"
    return
  fi
  answer=$(bounded 10 systemctl show \
    -p LoadState,ActiveState,Result,ExecMainStatus,ExecMainExitTimestamp,InvocationID \
    -- "$project-backup.service" </dev/null 2>/dev/null) || status=$?
  if [ "$status" != 0 ]; then
    mark '?' "the nightly backup run: $(reason "$status" systemctl)"
    return
  fi
  while IFS='=' read -r key value; do
    case $key in
      LoadState) load=$value ;;
      ActiveState) active=$value ;;
      Result) result=$value ;;
      ExecMainStatus) exit_status=$value ;;
      ExecMainExitTimestamp) finished=$value ;;
      InvocationID) invocation=$value ;;
    esac
  done <<<"$answer"
  if [ "$load" = not-found ]; then
    mark FAIL 'no nightly backup is installed on this server'
    return
  elif [ "$load" != loaded ] || ! [[ $result =~ ^[a-z-]{1,30}$ ]]; then
    mark '?' 'the nightly backup run: systemctl gave an unexpected answer'
    return
  fi
  if [ "$active" = activating ]; then
    mark - 'the nightly backup runs now'
    [[ " ${busy[*]} " == *backup* ]] || busy+=('the nightly backup')
  fi
  [[ $exit_status =~ $NUMBER ]] || exit_status=
  systemd_time "$finished"
  case $? in
    0)
      if [ "$result" = success ]; then
        mark ok "the last nightly run ended well at $(when "$epoch")"
      else
        mark FAIL "the last nightly run failed ($result${exit_status:+, exit $exit_status}) at $(when "$epoch")"
      fi ;;
    1) if [ "$active" != activating ]; then mark - 'the nightly backup has not run yet'; fi ;;
    *) mark '?' 'the last nightly run: systemctl gave a time in an unexpected form' ;;
  esac
  if [[ $invocation =~ ^[0-9a-f]{32}$ ]]; then
    status=0
    lines=$(bounded 10 journalctl --no-pager -q -o cat -n 5000 "_SYSTEMD_INVOCATION_ID=$invocation" \
      </dev/null 2>/dev/null) || status=$?
    if [ "$status" != 0 ]; then
      mark '?' "the output of the last run: $(reason "$status" journalctl)"
    elif [ -z "$lines" ]; then
      mark '?' 'the output of the last run: the journal shows nothing (run with sudo?)'
    else
      while IFS= read -r line; do
        case $line in
          error:*) errors=$((errors + 1)) ;;
          warning:*) warnings=$((warnings + 1)) ;;
        esac
      done <<<"$lines"
      if [ "$warnings" -gt 0 ]; then mark WARN "the last run wrote $(many "$warnings" 'warning line')"; fi
      if [ "$errors" -gt 0 ] && [ "$result" = success ]; then
        mark WARN "the last run wrote $(many "$errors" 'error line')"
      elif [ "$errors" -gt 0 ]; then
        mark - "the last run wrote $(many "$errors" 'error line')"
      fi
    fi
  fi
  status=0
  answer=$(bounded 10 systemctl show -p NextElapseUSecRealtime -- "$project-backup.timer" \
    </dev/null 2>/dev/null) || status=$?
  if [ "$status" != 0 ]; then
    mark '?' "the next nightly run: $(reason "$status" systemctl)"
    return
  fi
  time=2
  if [[ $answer == NextElapseUSecRealtime=* ]]; then
    systemd_time "${answer#*=}"
    time=$?
  fi
  case $time in
    0) mark - "next nightly run $(when "$epoch")" ;;
    1) mark WARN 'no next nightly backup is scheduled' ;;
    *) mark '?' 'the next nightly run: systemctl gave an unexpected answer' ;;
  esac
}
