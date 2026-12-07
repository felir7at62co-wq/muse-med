#!/usr/bin/env python3
"""Hand one exam proposal or one skill candidate to root's inbox and print a receipt; neither is printed or kept in the
workspace.

  python3 tools/exam_propose.py <<'EOF'
  {"kind": "题材", ...}
  EOF

Reads one JSON object (at most 256 KB) from standard input. Its `kind` is 转写, 改编, 制作, 题材 or 榜单; root checks every
other field (exam_ops.py propose) within 10 minutes and writes the result under the receipt into `考务/收件回执.md`, with
the question number when it is taken and never a drama name.

  python3 tools/exam_propose.py skill --skill <name> --old-file <file> --new-file <file> --why <text> --expect <text>
          --evidence 知识库/考后/<...> [--evidence ...] --by <Bot> [--review <id>] [--shrink] [--wait <seconds>]

Hands in a skill candidate for the AB: replace the text of `--old-file` (it must occur exactly once in the skill as
`tools/ab-skills/<name>.md` has it now) with the text of `--new-file`; each file's trailing newlines are dropped and each
text is at most 2000 characters. `why` is at most 300 characters, `expect` at most 120. With `--shrink` (a cleanup of the skill: the new text must be shorter than the old one) the candidate wins a drama when it ties the blind review or scores no lower on each pass, instead of having to beat the live skill; it still needs wins on two dramas. Root (exam_ops.py ab, every 10
minutes) checks it again, locks it before any drama is drawn, and writes the receipt as
`.exam-drop-done/<file name>` (`status` accepted or rejected, `candidate`, `reason`); `--wait` polls for it.

The inbox `/var/lib/muse-cloud/workspace/.exam-drop/` belongs to root with mode 1733: a Bot can add a file there but
cannot list the folder, so each hand-in gets a random name. The tool refuses an inbox that is not that folder, because a
swapped folder would let any Bot read what is handed in.

Exit status: 0 handed in (with --wait: and accepted), 2 refused or rejected (the reason is on standard error).
"""
import argparse
import datetime
import hashlib
import json
import os
import secrets
import stat
import sys
import time

INBOX = "/var/lib/muse-cloud/workspace/.exam-drop"
DONE = "/var/lib/muse-cloud/workspace/.exam-drop-done"
MIRROR = "/var/lib/muse-cloud/workspace/tools/ab-skills"
KINDS = ("转写", "改编", "制作", "题材", "榜单")
LIMIT = 256 * 1024
TEXT_LIMIT = 2000
ROOT_UID = 0


def receipt(data):
    """The receipt root also computes from the file: the first 10 hex digits of its SHA-256."""
    return hashlib.sha256(data).hexdigest()[:10]


def refuse(why):
    print(f"没交：{why}", file=sys.stderr)
    return 2


def inbox_problem():
    """Why the inbox cannot take a file now; None when it is root's 1733 folder."""
    try:
        st = os.lstat(INBOX)
    except FileNotFoundError:
        return "收件箱还没装，告诉主理人 Muse"
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != ROOT_UID or stat.S_IMODE(st.st_mode) != 0o1733:
        return "收件箱被动过，不能交；告诉主理人 Muse"
    return None


def proposal():
    data = sys.stdin.buffer.read(LIMIT + 1)
    if len(data) > LIMIT:
        return refuse("提案超过 256 KB")
    try:
        p = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return refuse("不是 UTF-8 的 JSON")
    if not isinstance(p, dict) or p.get("kind") not in KINDS:
        return refuse("要一个 JSON 对象，kind 写 转写、改编、制作、题材 或 榜单")
    problem = inbox_problem()
    if problem:
        return refuse(problem)
    path = os.path.join(INBOX, secrets.token_hex(16) + ".json")
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    print(f"已交，回执 {receipt(data)}。root 每 10 分钟收一次，结果写在 考务/收件回执.md（只写回执和题号）。")
    return 0


def read_text(path, what):
    with open(path, encoding="utf-8") as f:
        return f.read().rstrip("\n")


def skill(argv):
    ap = argparse.ArgumentParser(prog="exam_propose.py skill", description="交一条技能候选给 AB")
    ap.add_argument("--skill", required=True)
    ap.add_argument("--old-file", required=True)
    ap.add_argument("--new-file", required=True)
    ap.add_argument("--why", required=True)
    ap.add_argument("--expect", required=True)
    ap.add_argument("--evidence", action="append", default=[])
    ap.add_argument("--by", required=True)
    ap.add_argument("--review")
    ap.add_argument("--shrink", action="store_true", help="a cleanup: new is shorter than old and wins when it scores no lower")
    ap.add_argument("--wait", type=int, default=0)
    a = ap.parse_args(argv)
    if "/" in a.skill or a.skill in ("", ".", ".."):
        return refuse("技能名不对")
    try:
        with open(os.path.join(MIRROR, f"{a.skill}.md"), "rb") as f:
            base = f.read()
    except FileNotFoundError:
        return refuse(f"{a.skill} 不在能考的名单里（tools/ab-skills/ 下没有它）")
    try:
        old, new = read_text(a.old_file, "old"), read_text(a.new_file, "new")
    except (OSError, UnicodeDecodeError) as e:
        return refuse(f"读不了 old/new 文件：{e}")
    current = base.decode("utf-8")
    if not old.strip() or not new.strip() or len(old) > TEXT_LIMIT or len(new) > TEXT_LIMIT:
        return refuse(f"old、new 各要 1 到 {TEXT_LIMIT} 字")
    if old == new:
        return refuse("new 和 old 一样")
    if a.shrink and len(new) >= len(old):
        return refuse("瘦身候选的 new 要比 old 短")
    if current.count(old) != 1:
        return refuse(f"old 在现在的 {a.skill} 里出现 {current.count(old)} 次，要正好 1 次")
    if len(a.why) > 300 or len(a.expect) > 120:
        return refuse("why 最多 300 字，expect 最多 120 字")
    problem = inbox_problem()
    if problem:
        return refuse(problem)
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    cand = {"version": 1, "kind": "skill-candidate", "skill": a.skill, "base_sha256": hashlib.sha256(base).hexdigest(),
            "old": old, "new": new, "why": a.why, "expect": a.expect, "evidence": a.evidence, "by": a.by,
            "review": a.review, "created_at": stamp, **({"shrink": True} if a.shrink else {})}
    data = json.dumps(cand, ensure_ascii=False).encode("utf-8")
    name = f"skill-{stamp}-{secrets.token_hex(4)}.json"
    tmp = os.path.join(INBOX, f".tmp-{name}")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    os.rename(tmp, os.path.join(INBOX, name))
    print(f"已交 {name}，回执 {receipt(data)}。root 每 10 分钟收一次，结果在 .exam-drop-done/{name}。")
    deadline = time.monotonic() + max(a.wait, 0)
    while a.wait > 0:
        try:
            with open(os.path.join(DONE, name), encoding="utf-8") as f:
                out = json.load(f)
        except (FileNotFoundError, ValueError):
            if time.monotonic() >= deadline:
                print("还没收到回执，晚点再看。")
                return 0
            time.sleep(5)
            continue
        if out.get("status") == "accepted":
            print(f"收下，候选 {out.get('candidate')}")
            return 0
        return refuse(f"没收：{out.get('reason')}")
    return 0


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if argv[:1] == ["skill"]:
        return skill(argv[1:])
    return proposal()


if __name__ == "__main__":
    sys.exit(main())
