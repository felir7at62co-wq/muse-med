#!/bin/bash
# Install the transcription scorer and the exam opener on the cloud server, as root. Run it again to update the scripts.
#   install.sh           copy transcript_score.py, kb_exam_check.py and exam_open.py, create .learning-score/ and the root state
#                        folders, install and enable the scorer's path unit and the opener's timer
#   install.sh --remove  stop and remove the units and the scripts (results, logs, daily counts and opened.json stay)
# It scores and opens nothing itself.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DEST=/opt/muse/learning-score
W=/var/lib/muse-cloud/workspace
TOOLS=$W/tools
Q=$W/.learning-score
STATE=/var/lib/muse-learning-score
ORIGINALS=/var/lib/muse-shell-import
PY=/usr/bin/python3
UNITS=/etc/systemd/system
EXAMS=/var/lib/muse-exam
U="muse-learning-score.service muse-learning-score.path muse-exam-open.service muse-exam-open.timer"
[ "$(id -u)" = 0 ] || { echo "STOP: run as root" >&2; exit 1; }
if [ "${1:-}" = --remove ]; then
  systemctl disable --now muse-learning-score.path muse-exam-open.timer 2>/dev/null || true
  for u in $U; do rm -f "$UNITS/$u"; done
  rm -f "$DEST/transcript_score.py" "$DEST/kb_exam_check.py" "$DEST/exam_open.py" "$TOOLS/transcript_score.py"
  systemctl daemon-reload
  echo "removed; $Q, $STATE and the log are left as they are"
  exit 0
fi
id muse-cloud >/dev/null || { echo "STOP: no user muse-cloud" >&2; exit 1; }
[ -x "$PY" ] || { echo "STOP: $PY missing" >&2; exit 1; }
[ -d "$ORIGINALS" ] || { echo "STOP: no originals at $ORIGINALS" >&2; exit 1; }
for f in transcript_score.py kb_exam_check.py exam_open.py; do "$PY" -I -c 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read())' "$HERE/$f"; done
# The workspace belongs to muse-cloud; refuse to chown or chmod through a symlink planted there.
for d in "$TOOLS" "$Q" "$Q/requests" "$Q/incoming" "$Q/done" "$Q/junk"; do [ ! -L "$d" ] || { echo "STOP: $d is a symlink" >&2; exit 1; }; done
install -d -m 0755 "$DEST"
# -p keeps the files' times, so installing the same commit again leaves the tools/MANIFEST.md row as it is.
install -p -m 0755 "$HERE/transcript_score.py" "$DEST/transcript_score.py"
install -p -m 0755 "$HERE/kb_exam_check.py" "$DEST/kb_exam_check.py"
install -p -m 0755 "$HERE/exam_open.py" "$DEST/exam_open.py"
[ -d "$TOOLS" ] || install -d -o muse-cloud -g muse-cloud -m 0755 "$TOOLS"
install -p -o root -g root -m 0755 "$HERE/transcript_score.py" "$TOOLS/transcript_score.py"
install -d -o root -g root -m 0755 "$Q"
# Bots write a request in incoming/ and rename it into requests/, which the path unit watches; junk/ takes what the service clears.
install -d -o muse-cloud -g muse-cloud -m 0770 "$Q/requests"
install -d -o muse-cloud -g muse-cloud -m 0770 "$Q/incoming"
install -d -o root -g root -m 0755 "$Q/done"
install -d -o root -g root -m 0700 "$Q/junk"
install -d -o root -g root -m 0700 "$STATE"
install -d -o root -g root -m 0700 "$EXAMS"
for u in $U; do install -m 0644 "$HERE/$u" "$UNITS/$u"; done
systemctl daemon-reload
systemctl enable --now muse-learning-score.path muse-exam-open.timer
echo "path: $(systemctl is-enabled muse-learning-score.path), $(systemctl is-active muse-learning-score.path)"
echo "opener timer: $(systemctl is-enabled muse-exam-open.timer), $(systemctl is-active muse-exam-open.timer)"
# One row for the table at the top of tools/MANIFEST.md: script, absolute path, bytes, sha256 (first 16), mtime, maintainer.
S=$TOOLS/transcript_score.py
echo "tools/MANIFEST.md row: | transcript_score.py | \`$S\` | $(stat -c %s "$S") | \`$(sha256sum "$S" | cut -c1-16)\` | $(date -r "$S" '+%F %H:%M') | root（install.sh 装，Bot 只读） |"
