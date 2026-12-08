#!/usr/bin/env python3
"""Refuse a knowledge-base commit that adds a held exam original or names a held exam drama.

install.sh points the cloud workspace's 知识库/ at these hooks (`core.hooksPath`):

  kb_guard.py pre-commit [--fingerprints FILE]          the lines the commit adds, file by file
  kb_guard.py commit-msg MESSAGE_FILE [--fingerprints FILE]   the commit message

Both read the console's 考题 fingerprint file (services/muse-console/exam-guard.mjs, MUSE_CONSOLE_EXAM_GUARD_FILE) and
check the way Muse's file tools check (packages/host/muse-account/src/knowledge-guard.ts): folded text against hashed pieces
of the originals, drama names against every window of their length, and 剧壳 and work ids against the words of the text.
A refusal prints only 「这段内容不能写进知识库，请换个写法」 and exits 1; which console entry the text reached goes to syslog
under the tag muse-kb-guard, which Bots do not read. A missing or unreadable fingerprint file is logged there and lets the
commit through: root's nightly kb_exam_check.py stays behind it. Exit status: 0 allowed, 1 refused, 2 usage error.
"""
import argparse, base64, binascii, hashlib, json, re, subprocess, sys, unicodedata

FINGERPRINTS = "/var/lib/muse-console/exam-guard/fingerprints.json"
REFUSAL = "这段内容不能写进知识库，请换个写法"
TAG = "muse-kb-guard"
HASH_BYTES = 8
# Places one piece is remembered at; a piece repeated more often says little about which original a run is from.
PLACES = 16
WORD = re.compile(r"[0-9A-Za-z_-]+")
AFTER_SHELL = re.compile(r"剧壳\s*[-—]?\s*([0-9A-Za-z_-]+)")
SHELLS_LINE = re.compile(r"shells?(?![0-9a-z_])", re.I)


def fold(text):
    """NFKC, then drop whitespace (JavaScript's and Python's), punctuation and symbols, then lowercase: the console's fold."""
    t = unicodedata.normalize("NFKC", text)
    return "".join(c for c in t if not (c.isspace() or c == "﻿" or unicodedata.category(c)[0] in "PS")).lower()


def word_forms(word):
    """A word trimmed of `_` and `-` at its ends, and each of its parts between them."""
    trimmed = re.sub(r"^[-_]+|[-_]+$", "", word)
    return [trimmed] + re.split(r"[-_]+", trimmed) if trimmed else []


def id_candidates(text):
    """`shell:<id>` for a word after 剧壳 (leading zeros dropped too) or on a shell(s) line, `work:<id>` for every word."""
    plain = unicodedata.normalize("NFKC", text)
    out = set()

    def shell(word):
        for form in word_forms(word):
            out.add("shell:" + form)
            out.add("shell:" + re.sub(r"^0+(?=.)", "", form))
    for word in WORD.findall(plain):
        out.update("work:" + form for form in word_forms(word))
    for word in AFTER_SHELL.findall(plain):
        shell(word)
    for line in plain.split("\n"):
        if SHELLS_LINE.search(line):
            for word in WORD.findall(line):
                shell(word)
    return out


def b64(value):
    if not isinstance(value, str):
        raise ValueError("not base64")
    try:
        return base64.b64decode(value, validate=True)
    except binascii.Error as e:
        raise ValueError("not base64") from e


def whole(value, low, high):
    if not isinstance(value, int) or isinstance(value, bool) or not low <= value <= high:
        raise ValueError("bad number")
    return value


class Guard:
    """The fingerprints of one file, ready to check texts against."""

    def __init__(self, document):
        if not isinstance(document, dict) or document.get("version") != 1 or not isinstance(document.get("entries"), list):
            raise ValueError("not a version 1 fingerprint document")
        self.base = hashlib.sha256(b64(document.get("salt")))
        self.gram = whole(document.get("gram"), 1, 64)
        self.run = whole(document.get("run"), 1, 100)
        self.pieces, self.names, self.ids = {}, {}, {}
        for entry in document["entries"]:
            if not isinstance(entry, dict):
                raise ValueError("bad entry")
            eid = whole(entry.get("id"), 1, 2 ** 53)
            texts, names, ids = entry.get("texts"), entry.get("names"), entry.get("ids")
            if not isinstance(texts, list) or not isinstance(names, dict) or not isinstance(ids, list):
                raise ValueError("bad entry")
            for script, text in enumerate(texts):
                data = b64(text)
                for piece in range(len(data) // HASH_BYTES):
                    places = self.pieces.setdefault(data[piece * HASH_BYTES:(piece + 1) * HASH_BYTES], [])
                    if len(places) < PLACES:
                        places.append((eid, script, piece))
            for length, hashes in names.items():
                if not re.fullmatch(r"[1-9]\d{0,2}", length) or not isinstance(hashes, list):
                    raise ValueError("bad names")
                by_hash = self.names.setdefault(int(length), {})
                for value in hashes:
                    by_hash[b64(value)] = eid
            for value in ids:
                self.ids[b64(value)] = eid

    def hash(self, value):
        h = self.base.copy()
        h.update(value.encode("utf-8"))
        return h.digest()[:HASH_BYTES]

    def check(self, text):
        """[(entry, kind, size)]: at most one hit per entry and kind, the longest run of pieces for `text`."""
        hits = {}

        def hit(entry, kind, size):
            if hits.get((entry, kind), 0) < size:
                hits[(entry, kind)] = size
        points = fold(text)
        if self.pieces:
            # A diagonal is one alignment of the text with one script; `run` pieces `gram` apart on it are a refused run.
            diagonals = {}
            for at in range(len(points) - self.gram + 1):
                for entry, script, piece in self.pieces.get(self.hash(points[at:at + self.gram]), ()):
                    key = (entry, script, at - piece * self.gram)
                    before = diagonals.get(key)
                    count = before[1] + 1 if before and before[0] == at - self.gram else 1
                    diagonals[key] = (at, count)
                    if count >= self.run:
                        hit(entry, "text", count)
        for length, by_hash in self.names.items():
            for at in range(len(points) - length + 1):
                entry = by_hash.get(self.hash(points[at:at + length]))
                if entry is not None:
                    hit(entry, "name", length)
        for value in id_candidates(text):
            entry = self.ids.get(self.hash(value))
            if entry is not None:
                hit(entry, "id", 1)
        return [(entry, kind, size) for (entry, kind), size in hits.items()]


def log(priority, record):
    """One JSON line to syslog under TAG; a host without logger loses it."""
    try:
        subprocess.run(["logger", "-t", TAG, "-p", "user." + priority, "--", json.dumps(record, ensure_ascii=False)],
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10, check=False)
    except (OSError, subprocess.TimeoutExpired):
        pass  # the refusal or the pass stands without its record


def load(path):
    """The Guard of the fingerprint file, or None (logged) when it cannot be used."""
    try:
        with open(path, encoding="utf-8") as f:
            return Guard(json.load(f))
    except (OSError, ValueError) as e:
        log("warning", dict(fingerprints=path, problem=type(e).__name__, effect="not checked"))
        return None


def added_by_file(diff):
    """{path: added text} from `git diff --cached -U0` output."""
    out, path = {}, None
    for line in diff.split("\n"):
        if line.startswith("+++ "):
            path = line[6:] if line.startswith("+++ b/") else None
        elif line.startswith("diff --git "):
            path = None
        elif line.startswith("+") and path is not None:
            out.setdefault(path, []).append(line[1:])
    return {p: "\n".join(lines) for p, lines in out.items()}


def staged_additions():
    """{path: added text} of the commit being made; git runs with the hook's environment, so a partial commit's index counts."""
    res = subprocess.run(["git", "-c", "core.quotepath=false", "diff", "--cached", "--no-color", "--no-ext-diff", "--no-textconv",
                          "-U0", "--diff-filter=ACMR"], capture_output=True, timeout=300, check=False)
    if res.returncode != 0:
        raise OSError("git diff --cached failed")
    return added_by_file(res.stdout.decode("utf-8", "replace"))


def message_text(path):
    """A commit message without git's comment lines."""
    with open(path, encoding="utf-8", errors="replace") as f:
        return "\n".join(line for line in f.read().split("\n") if not line.startswith("#"))


def main(argv=None):
    parser = argparse.ArgumentParser(prog="kb_guard.py")
    parser.add_argument("hook", choices=["pre-commit", "commit-msg"])
    parser.add_argument("message", nargs="?")
    parser.add_argument("--fingerprints", default=FINGERPRINTS)
    args = parser.parse_args(argv)
    if (args.hook == "commit-msg") != (args.message is not None):
        parser.error("commit-msg takes the message file, pre-commit nothing")
    guard = load(args.fingerprints)
    if guard is None:
        return 0
    try:
        texts = staged_additions() if args.hook == "pre-commit" else {"(commit message)": message_text(args.message)}
    except (OSError, subprocess.TimeoutExpired) as e:
        log("warning", dict(hook=args.hook, problem=type(e).__name__, effect="not checked"))
        return 0
    refused = False
    for path, text in sorted(texts.items()):
        hits = guard.check(text)
        if hits:
            refused = True
            log("notice", dict(hook=args.hook, path=path, hits=[dict(entry=e, kind=k, size=s) for e, k, s in hits]))
    if refused:
        print(REFUSAL, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
