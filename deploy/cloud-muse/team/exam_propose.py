#!/usr/bin/env python3
"""Hand one exam proposal to root's inbox and print a receipt; the proposal is never printed or kept in the workspace.

  python3 tools/exam_propose.py <<'EOF'
  {"kind": "题材", ...}
  EOF

Reads one JSON object (at most 256 KB) from standard input. Its `kind` is 转写, 改编, 制作, 题材 or 榜单; root checks every
other field (exam_ops.py propose) within 10 minutes and writes the result under the receipt into `考务/收件回执.md`, with
the question number when it is taken and never a drama name. The inbox `/var/lib/muse-cloud/workspace/.exam-drop/` belongs
to root with mode 1733: a Bot can add a file there but cannot list the folder, so each proposal gets a random name. The
tool refuses an inbox that is not that folder, because a swapped folder would let any Bot read the proposals.

Exit status: 0 handed in, 2 refused (the reason is on standard error).
"""
import hashlib
import json
import os
import secrets
import stat
import sys

INBOX = "/var/lib/muse-cloud/workspace/.exam-drop"
KINDS = ("转写", "改编", "制作", "题材", "榜单")
LIMIT = 256 * 1024
ROOT_UID = 0


def receipt(data):
    """The receipt root also computes from the file: the first 10 hex digits of its SHA-256."""
    return hashlib.sha256(data).hexdigest()[:10]


def refuse(why):
    print(f"没交：{why}", file=sys.stderr)
    return 2


def main():
    data = sys.stdin.buffer.read(LIMIT + 1)
    if len(data) > LIMIT:
        return refuse("提案超过 256 KB")
    try:
        proposal = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return refuse("不是 UTF-8 的 JSON")
    if not isinstance(proposal, dict) or proposal.get("kind") not in KINDS:
        return refuse("要一个 JSON 对象，kind 写 转写、改编、制作、题材 或 榜单")
    try:
        st = os.lstat(INBOX)
    except FileNotFoundError:
        return refuse("收件箱还没装，告诉主理人 Muse")
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != ROOT_UID or stat.S_IMODE(st.st_mode) != 0o1733:
        return refuse("收件箱被动过，不能交；告诉主理人 Muse")
    path = os.path.join(INBOX, secrets.token_hex(16) + ".json")
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    print(f"已交，回执 {receipt(data)}。root 每 10 分钟收一次，结果写在 考务/收件回执.md（只写回执和题号）。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
