#!/bin/bash
# Checks server/stop-report.sh against a stubbed systemctl and a stand-in process that records SIGUSR2.
# Run by hand: bash tests/stop-report.test.sh. Linux only (it reads /proc/<pid>/cmdline); elsewhere it prints SKIP.
set -euo pipefail
[ -r /proc/self/cmdline ] || { echo "SKIP: needs /proc; run it on Linux"; exit 0; }
HERE=$(cd "$(dirname "$0")" && pwd)
STOP_REPORT_AFTER_S=1
source "$HERE/../server/stop-report.sh"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
FAILED=0
STOP_FOR=0; STOP_RC=0; FAKE=0; GONE_FIRST=0
# The stand-in ends when the stop ends, or at once with GONE_FIRST=1 (the main process gone, the rest of the unit still stopping).
systemctl() {
  [ "$GONE_FIRST" = 0 ] || kill "$FAKE" 2>/dev/null || true
  sleep "$STOP_FOR"; kill "$FAKE" 2>/dev/null || true; return "$STOP_RC"
}

# expect <name> <stop seconds> <stop rc> <wanted signals> <wanted output fragment or -> <stand-in flags...>
expect() {
  local name=$1 out rc=0 got; STOP_FOR=$2; STOP_RC=$3; local want=$4 frag=$5; shift 5
  : > "$TMP/usr2"
  bash -c 'trap "echo usr2 >> $0" USR2; while :; do sleep 0.1; done' "$TMP/usr2" "$@" &
  FAKE=$!
  sleep 0.3
  out=$(stop_with_report muse-cloud "$FAKE") || rc=$?
  wait "$FAKE" 2>/dev/null || true
  got=$(wc -l < "$TMP/usr2" | tr -d ' ')
  if [ "$got" = "$want" ] && [ "$rc" = "$STOP_RC" ] && { [ "$frag" = - ] && [ -z "$out" ] || [[ "$frag" != - && "$out" == *"$frag"* ]]; }; then
    echo "ok   $name"
  else echo "FAIL $name: signals $got (wanted $want), rc $rc (wanted $STOP_RC), output: $out"; FAILED=1; fi
}

expect "a stop that outlasts the delay asks once" 2 0 1 "asked pid" --report-on-signal --report-exclude-env
expect "a quick stop asks nothing" 0 0 0 - --report-on-signal --report-exclude-env
expect "without --report-exclude-env nothing is sent" 2 0 0 "no report asked" --report-on-signal
expect "without --report-on-signal nothing is sent" 2 0 0 "no report asked" --report-exclude-env
expect "another report signal stops it" 2 0 0 "no report asked" --report-on-signal --report-exclude-env --report-signal=SIGTERM
expect "an explicit SIGUSR2 report signal is fine" 2 0 1 "asked pid" --report-on-signal --report-exclude-env --report-signal=SIGUSR2
expect "flags with values count by name" 2 0 1 "asked pid" --report-on-signal --report-exclude-env --report-directory=/tmp/r
expect "the exit status of systemctl is returned" 0 5 0 - --report-on-signal --report-exclude-env
GONE_FIRST=1 expect "a process already gone is left alone" 2 0 0 - --report-on-signal --report-exclude-env

# The watcher runs in a subshell: the caller's EXIT trap must run once, in the caller only.
COUNT=$(bash -c 'source "$1"; STOP_REPORT_AFTER_S=1; systemctl() { sleep 2; }; trap "echo exit-trap" EXIT; sleep 30 & stop_with_report u $! > /dev/null; kill $! 2>/dev/null' _ "$HERE/../server/stop-report.sh" | grep -c exit-trap || true)
if [ "$COUNT" = 1 ]; then echo "ok   the caller's EXIT trap runs once"; else echo "FAIL the caller's EXIT trap ran $COUNT times"; FAILED=1; fi
exit $FAILED
