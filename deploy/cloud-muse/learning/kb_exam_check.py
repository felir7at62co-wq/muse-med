#!/usr/bin/env python3
"""Report knowledge-base content that names a held-out exam drama or copies its original, without changing anything.

A drama under exam must not reach the cloud workspace's 知识库/ until its exam is opened: Bots read it straight from disk, and a
commit stays readable in .git, so a leak is handled by replacing the exam, not by rewriting history. This check, run as root,
reads the console's exam list (`exam_dramas` in its state database, read-only) and the held originals, and scans the knowledge
base's working tree (drafts included) and the content that commits added.

  kb_exam_check.py [--since YYYY-MM-DD | --history] [--entry ID]... [--console-db FILE] [--kb DIR] [--originals DIR] [--log-dir DIR]

The exams checked are the console's 考题 entries (`category='exam'`) not yet opened; once an exam is opened or removed, its
drama may be written into the knowledge base. `--entry` checks only the given entries, opened or not, which the opening task
uses for its last check. A hit is an exam drama's name (folded, three characters or more), its 剧壳 id next to 剧壳 or on a
`shells` line, one of its work ids (any platform: hongguo, douyin), or a run of at least 80 folded characters shared with its
original. Standard output names no drama, id or path, only counts per console entry number, so it can go into the morning
report; the details go to <log-dir>/<date>.txt, which only root can read. git runs as the knowledge base's owner, so a hostile
repository config runs nothing as root. Exit status: 0 with no hit, 1 with hits, 2 on a usage or input error.
"""
import argparse, datetime, json, os, re, sqlite3, stat, subprocess, sys, unicodedata

CONSOLE_DB = "/var/lib/muse-console/state/state.sqlite"
KB = "/var/lib/muse-cloud/workspace/知识库"
ORIGINALS = "/var/lib/muse-shell-import"
LOG_DIR = "/var/lib/muse-exam/kb-check"
# Same folding and run rule as the console's exam-audit (shared-runs.mjs): 12-character segments, extended both ways.
SEGMENT = 12
RUN_MIN = 80
# Shorter folded names would match ordinary words.
NAME_MIN = 3
MAX_FILE_BYTES = 2 << 20
MAX_FILES = 20000
TEXT_SUFFIXES = (".md", ".txt", ".json", ".yml", ".yaml")


class InputError(Exception):
    """A missing or malformed input; the check stops without a verdict."""


def fold(text):
    """NFKC, then drop whitespace and Unicode punctuation and symbols, then lowercase."""
    t = unicodedata.normalize("NFKC", text)
    return "".join(c for c in t if not (c.isspace() or unicodedata.category(c)[0] in "PS")).lower()


def load_exams(path, entries=None):
    """The console's 考题 entries not yet opened, or the given entry ids opened or not: slot (the entry id), 剧壳 ids, folded
    names, and work ids as (platform, id)."""
    try:
        db = sqlite3.connect("file:%s?mode=ro" % path, uri=True)
        try:
            rows = db.execute("SELECT id, hold_json, opened_at FROM exam_dramas WHERE category='exam' ORDER BY id").fetchall()
        finally:
            db.close()
        exams = []
        for entry_id, hold_json, opened_at in rows:
            if (entry_id not in entries) if entries else opened_at is not None:
                continue
            hold = json.loads(hold_json)
            names = sorted({k for k in (fold(n) for n in hold.get("names", [])) if len(k) >= NAME_MIN})
            works = sorted({tuple(w.split(":", 1)) for w in hold.get("works", []) if ":" in w})
            exams.append(dict(slot=entry_id, shells=sorted({str(s) for s in hold.get("shells", [])}), names=names, works=works))
    except (sqlite3.Error, ValueError, TypeError, AttributeError) as e:
        raise InputError("读不了管理台的考试名单 %s：%s" % (path, type(e).__name__))
    missing = set(entries or ()) - {e["slot"] for e in exams}
    if missing:
        raise InputError("管理台没有这些考题条目：%s" % "、".join("#%d" % i for i in sorted(missing)))
    return exams


def read_text(dir_fd, name):
    """Text of a regular file under `dir_fd`, opened without following a symlink; None when it is not one or too large."""
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=dir_fd)
    except OSError:
        return None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_size > MAX_FILE_BYTES:
            return None
        with os.fdopen(fd, "rb", closefd=False) as f:
            return f.read().decode("utf-8", "replace")
    finally:
        os.close(fd)


def walk(root, skip=(".git",)):
    """(relative path, text) for every text file under `root`, never following a symlink."""
    out = []

    def go(fd, rel):
        for entry in sorted(os.listdir(fd)):
            if len(out) >= MAX_FILES:
                return
            path = rel + "/" + entry if rel else entry
            try:
                st = os.stat(entry, dir_fd=fd, follow_symlinks=False)
            except OSError:
                continue
            if stat.S_ISDIR(st.st_mode):
                if entry in skip:
                    continue
                try:
                    sub = os.open(entry, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=fd)
                except OSError:
                    continue
                try:
                    go(sub, path)
                finally:
                    os.close(sub)
            elif stat.S_ISREG(st.st_mode) and entry.lower().endswith(TEXT_SUFFIXES):
                text = read_text(fd, entry)
                if text is not None:
                    out.append((path, text))

    top = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        go(top, "")
    finally:
        os.close(top)
    return out


class Originals:
    """Folded exam originals indexed by 12-character segments at a 12-character stride, as exam-audit indexes them."""

    def __init__(self, root, exams):
        self.texts, self.index = {}, {}
        for e in exams:
            for shell in e["shells"]:
                try:
                    text = fold("".join(t for _, t in walk(os.path.join(root, "剧壳-" + shell))))
                except OSError as err:
                    raise InputError("读不了原稿 剧壳-%s：%s" % (shell, type(err).__name__))
                key = (e["slot"], shell)
                self.texts[key] = text
                for p in range(0, len(text) - SEGMENT + 1, SEGMENT):
                    self.index.setdefault(text[p:p + SEGMENT], []).append((key, p))

    def longest_runs(self, folded):
        """{slot: longest run shared with that original}, for runs of at least RUN_MIN characters."""
        best = {}
        i = 0
        while i + SEGMENT <= len(folded):
            hits = self.index.get(folded[i:i + SEGMENT])
            if not hits:
                i += 1
                continue
            jump = 0
            for key, p in hits:
                orig, slot = self.texts[key], key[0]
                a, b = i, p
                while a > 0 and b > 0 and folded[a - 1] == orig[b - 1]:
                    a, b = a - 1, b - 1
                end_h, end_o = i + SEGMENT, p + SEGMENT
                while end_h < len(folded) and end_o < len(orig) and folded[end_h] == orig[end_o]:
                    end_h, end_o = end_h + 1, end_o + 1
                if end_h - a >= RUN_MIN:
                    best[slot] = max(best.get(slot, 0), end_h - a)
                    jump = max(jump, end_h - SEGMENT + 1)
            i = max(i + 1, jump)
        return best


def find_hits(text, exams, originals):
    """[(slot, kind, detail)] for one text; detail is for the root-only log."""
    hits = []
    folded = fold(text)
    plain = unicodedata.normalize("NFKC", text)
    for e in exams:
        for k in e["names"]:
            if k in folded:
                hits.append((e["slot"], "剧名", k))
        for s in e["shells"]:
            near = re.search(r"剧壳\s*[-－—]?\s*0*%s(?![0-9A-Za-z])" % re.escape(s), plain)
            listed = re.search(r"(?im)^[^\n]*shells?\b[^\n]*(?<![0-9A-Za-z])%s(?![0-9A-Za-z])" % re.escape(s), plain)
            if near or listed:
                hits.append((e["slot"], "剧壳编号", s))
        for platform, w in e["works"]:
            if re.search(r"(?<![0-9A-Za-z])%s(?![0-9A-Za-z])" % re.escape(w), plain):
                hits.append((e["slot"], "作品编号", "%s:%s" % (platform, w)))
    for slot, n in sorted(originals.longest_runs(folded).items()):
        hits.append((slot, "原文", "%d 字连续相同" % n))
    return hits


def git_added(kb, since):
    """[(where, text)] of each commit's message and the lines it added, since `since` (None for the whole history); git runs as the
    repository's owner."""
    st = os.stat(kb)
    cmd = ["git", "-C", kb, "-c", "core.fsmonitor=", "-c", "core.pager=cat", "-c", "core.quotepath=false", "log", "-p", "--no-color",
           "--no-ext-diff", "--no-textconv", "--format=%x00commit %h %cI%n%B"]
    if since:
        cmd.append("--since=" + since)
    env = dict(PATH="/usr/bin:/bin", GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, LC_ALL="C.UTF-8", HOME="/nonexistent")
    kw = dict(user=st.st_uid, group=st.st_gid, extra_groups=[]) if os.geteuid() == 0 else {}
    try:
        res = subprocess.run(cmd, capture_output=True, env=env, timeout=600, **kw)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise InputError("git log 跑不了：%s" % type(e).__name__)
    if res.returncode != 0:
        raise InputError("git log 失败（退出 %d）" % res.returncode)
    out, commit, path, lines = [], "", "", []

    def flush():
        if path and lines:
            out.append(("%s:%s" % (commit, path), "\n".join(lines)))

    for line in res.stdout.decode("utf-8", "replace").split("\n"):
        if line.startswith("\0commit "):
            flush()
            commit, path, lines = line.split(" ")[1], "(提交说明)", []
        elif path == "(提交说明)" and not line.startswith("diff --git "):
            lines.append(line)
        elif line.startswith("diff --git "):
            flush()
            path, lines = line.rsplit(" b/", 1)[-1], []
        elif line.startswith("+") and not line.startswith("+++"):
            lines.append(line[1:])
    flush()
    return out


def check(exams, kb, originals_root, since, history):
    """Scan the working tree and the added content of commits; returns (files seen, commit diffs seen, hits)."""
    originals = Originals(originals_root, exams)
    tree = walk(kb)
    added = git_added(kb, None if history else since) if os.path.isdir(os.path.join(kb, ".git")) else []
    hits = []
    for where, text in [("工作区:" + p, t) for p, t in tree] + added:
        for slot, kind, detail in find_hits(text, exams, originals):
            hits.append((where, slot, kind, detail))
    return len(tree), len(added), hits


def summary(day, files, diffs, hits, scope):
    """One line without any drama name, id or path."""
    if not hits:
        return "知识库考题核对 %s（%s）：看了 %d 个文件、%d 处提交改动，没有命中。" % (day, scope, files, diffs)
    per = {}
    for where, slot, kind, _ in hits:
        per.setdefault(slot, {}).setdefault(kind, set()).add(where)
    parts = ["考题条目 #%d：%s" % (slot, "、".join("%s %d 处" % (k, len(w)) for k, w in sorted(kinds.items())))
             for slot, kinds in sorted(per.items())]
    return "知识库考题核对 %s（%s）：看了 %d 个文件、%d 处提交改动，命中 %d 处。%s。细节在 root 才能读的记录里；按规矩换题。" % (
        day, scope, files, diffs, len({h[0] for h in hits}), "；".join(parts))


def write_log(log_dir, day, line, hits, exams):
    """Write the details where only root can read them; returns the path."""
    os.makedirs(log_dir, mode=0o700, exist_ok=True)
    path = os.path.join(log_dir, day + ".txt")
    shells = {e["slot"]: "、".join("剧壳-" + s for s in e["shells"]) or "没有剧壳" for e in exams}
    with open(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600), "a", encoding="utf-8") as f:
        f.write(line + "\n")
        for where, slot, kind, detail in hits:
            f.write("  考题条目 #%d（%s）%s %s：%s\n" % (slot, shells[slot], kind, detail, where))
    return path


def main(argv=None):
    ap = argparse.ArgumentParser(description="知识库里有没有考题剧（只读，只报数）")
    when = ap.add_mutually_exclusive_group()
    when.add_argument("--since", help="只看这天以后的提交（YYYY-MM-DD）；默认昨天")
    when.add_argument("--history", action="store_true", help="看全部提交（装的时候跑一次）")
    ap.add_argument("--entry", type=int, action="append", help="只查这些管理台考题条目（开放了也查）")
    ap.add_argument("--console-db", default=CONSOLE_DB)
    ap.add_argument("--kb", default=KB)
    ap.add_argument("--originals", default=ORIGINALS)
    ap.add_argument("--log-dir", default=LOG_DIR)
    a = ap.parse_args(argv)
    today = datetime.date.today()
    since = a.since or (today - datetime.timedelta(days=1)).isoformat()
    try:
        if not a.history:
            datetime.date.fromisoformat(since)
        exams = load_exams(a.console_db, a.entry)
        files, diffs, hits = check(exams, a.kb, a.originals, since, a.history)
    except (InputError, ValueError) as e:
        print("停：%s" % e, file=sys.stderr)
        return 2
    line = summary(today.isoformat(), files, diffs, hits, "全部提交" if a.history else "%s 以来的提交" % since)
    print(line)
    try:
        write_log(a.log_dir, today.isoformat(), line, hits, exams)
    except OSError as e:
        print("停：细节记录写不了：%s" % type(e).__name__, file=sys.stderr)
        return 2
    return 1 if hits else 0


if __name__ == "__main__":
    sys.exit(main())
