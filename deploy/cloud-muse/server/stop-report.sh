# Sourced by switch-server.sh. stop_with_report stops cloud Muse; when the old process still runs STOP_REPORT_AFTER_S
# seconds into the stop, it sends that process one SIGUSR2 so Node writes its diagnostic report (JavaScript and native
# stacks, libuv handles, heap) to the --report-directory on its command line, which shows what holds the stop (P-C23).
# The signal goes only to a process started with --report-on-signal (without it SIGUSR2 ends Node) and
# --report-exclude-env (without it the report copies the environment, keys included, to disk), and with no
# --report-signal other than SIGUSR2. Node writes the report from its event loop, so a loop blocked until the final
# SIGKILL writes none.
STOP_REPORT_AFTER_S=${STOP_REPORT_AFTER_S:-30}

# report_safe <pid>: whether SIGUSR2 makes this process write a report that leaves out its environment.
report_safe() {
  local args names signal
  args=$(tr '\0' '\n' < "/proc/$1/cmdline" 2>/dev/null) || return 1
  names=$(sed 's/=.*//' <<<"$args")
  grep -qx -- '--report-on-signal' <<<"$names" && grep -qx -- '--report-exclude-env' <<<"$names" || return 1
  signal=$(sed -n 's/^--report-signal=//p' <<<"$args" | tail -n 1)
  [ -z "$signal" ] || [ "$signal" = SIGUSR2 ]
}

# stop_with_report <unit> <pid>: `systemctl stop <unit>`, asking <pid> for one report if the stop outlasts
# STOP_REPORT_AFTER_S; returns the exit status of systemctl.
stop_with_report() {
  local unit=$1 pid=$2 watcher rc=0
  (
    sleep "$STOP_REPORT_AFTER_S"
    kill -0 "$pid" 2>/dev/null || exit 0
    if report_safe "$pid"; then
      kill -USR2 "$pid" && echo "stop still running after ${STOP_REPORT_AFTER_S}s: asked pid $pid for a diagnostic report"
    else
      echo "stop still running after ${STOP_REPORT_AFTER_S}s: no report asked, pid $pid lacks --report-on-signal or --report-exclude-env"
    fi
  ) &
  watcher=$!
  systemctl stop "$unit" || rc=$?
  kill "$watcher" 2>/dev/null || true
  wait "$watcher" 2>/dev/null || true
  return "$rc"
}
