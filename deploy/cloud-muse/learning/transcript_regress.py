#!/usr/bin/env python3
"""Check transcription drafts against regression cases written from testers' findings, without calling a model.

A case is one accuracy fault a tester found in a draft: a subtitle line left out or two lines swapped, a costume, prop or gesture
written wrong, a character left off a scene, a name not carried over from an earlier episode, or notes that contradict the body
or mix time formats. It names the episode and the checks that tell whether a new draft of that episode repeats the fault. Each
case comes out 好了 (fixed), 又错了 (repeated) or 要人看 (review: the checks cannot decide, for example a gesture described in new
words), with the draft lines behind the verdict and the tester's evidence images.

  transcript_regress.py check <cases.json> <root> --exam-list <list.json> [--exam-list ...] (--baseline | --name TEMPLATE) [--json]

<root> is the folder the draft paths are relative to, usually a 剧本库. `--baseline` checks the draft each case was written from;
every case must come out 又错了 there before the cases are trusted on reruns. `--name` gives the rerun drafts' paths with
`{drama}` and `{episode}`, for example `'{drama}/第{episode}集-回归-<commit>.md'`. A draft's notes are its lines from the first
heading that names 说明, 核对, 备注, 依据 or 存疑 (or a `---` line, or a line saying 不属于正文) to the end, plus every separate
核对单 beside it, named `<draft stem>-核对单*.md`; the lines before are the body. Other files named after the draft, such as the
reruns `第1集-回归1-….md` beside a baseline `第1集.md`, are drafts of their own.

Every checked draft also gets general checks, reported whether or not a case uses them:
  R1  time format: in m:ss the seconds stay under 60, and a range neither ends in total seconds (01:31.5–133) nor runs backwards
  R2  notes against body: a quote the notes say the body uses (正文…写「X」) is in the body, and the notes do not say that a
      character has no line in the episode when the body gives them one; a sentence that gives seconds, a time or a scene
      number (`66–70 秒…一句话也没说`) speaks of that moment, so only one saying 全集 or 整集 counts there
  R3  cast lines: every speaker in a scene is on that scene's 人物 line
  R4  names: names on cast lines or speaking that no earlier episode of the same drama in the draft's folder uses (listed only)

A case whose drama, hongguo id or any name of an exam-list entry matches is refused before any draft is read, so exam and
learning dramas never become regression material; the refusal names the case id only.

Exit status: 0 when every case is 好了, 1 when any case is 又错了 or 要人看, 2 on a usage or input error, including a refused case.
"""
import argparse, importlib.util, json, os, re, sys, unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ts = load_module("transcript_score", os.path.join(HERE, "transcript_score.py"))
InputError = ts.InputError

MAX_FILE_BYTES = 2 << 20
# Verdicts from least to most severe; a case takes the most severe verdict of its checks.
SEVERITY = ("fixed", "review", "repeated")
WORDS = {"fixed": "好了", "review": "要人看", "repeated": "又错了"}
SCENE_HEAD = re.compile(r"^\s*(?:#+\s*)?(?:\d{1,4}-\d{1,3}(?=\s)|第\s*\d{1,4}\s*场)")
CAST = re.compile(r"^\s*(?:出场)?人物\s*[：:]\s*(?P<names>.*)$")
NOTES_HEAD = re.compile(r"^\s*(?:#+\s*.*(?:说明|核对|备注|依据|存疑)|[-*_]{3,}\s*$|.*不属于正文)")
PAREN = re.compile(r"[（(][^）)]*[）)]")
CAST_SEP = re.compile(r"[、，,；;/／\s]+")
# A name opens a clause after one of these, so it is the clause's subject rather than an object.
CLAUSE_START = frozenset("，,、。；;！!？?：:（(）)▲△「」“”—…|")
# Names joined by these words or adjacent form one group: `大伯和大嫂…两手插在裤袋里` speaks of both.
JOINERS = frozenset({"", "和", "与", "跟", "及", "同", "还有", "、"})
TIME = r"(\d{1,2}):(\d{1,2}(?:\.\d+)?)"
TIME_TOKEN = re.compile(r"(?<![\d:.])" + TIME + r"(?![\d:])")
DASH = r"\s*[–—~～\-－至到]\s*"
TIME_RANGE = re.compile(r"(?<![\d:.])" + TIME + DASH + r"(?:" + TIME + r"|(\d{1,4}(?:\.\d+)?))(?![\d:.])")
SECONDS = re.compile(r"(?<![\d:.])(\d{1,4}(?:\.\d+)?)(?:" + DASH + r"(\d{1,4}(?:\.\d+)?))?\s*秒")
BODY_QUOTE = re.compile(r"(?:写|写成|写作|作|采用|保留|记作|记成|记为|改成|改为|改作)\s*「([^」]{1,80})」")
NO_LINES = re.compile(r"一句台词[都也]没有|一句话[都也]没(?:有)?说|(?:全|整)集(?:都)?没有台词")
WHOLE_EPISODE = re.compile(r"(?:全|整)集")
SCENE = re.compile(r"(?<![\d.:\-])\d{1,3}-\d{1,3}(?![\d.:\-])|第[\d一二三四五六七八九十百]+场")
QUOTE_PAIRS = {"「": "」", "“": "”", "『": "』"}
SENTENCE_END = frozenset("。；;！!？?")

CASE_KEYS = {"id", "title", "drama", "hongguo", "episode", "baseline", "video", "video_sha256", "request", "truth", "evidence", "checks"}
CHECK_KEYS = {
    # A regular expression over the line with spaces removed must (not) occur; `who` limits it to what a line says of those names.
    "must_not": {"pattern"}, "must_have": {"pattern", "missing"},
    # A subtitle line must be among the spoken lines; compared without punctuation.
    "says": {"text", "missing"},
    # The spoken line with `first` comes before the one with `then`.
    "order": {"first", "then", "missing"},
    # The 人物 line of the scene holding `anchor` names `name`.
    "cast_has": {"name", "anchor"},
    # A general check (R1–R3) has no finding in the draft.
    "rule": {"rule"},
}
OPTIONAL = {"scope", "anchor", "near", "between", "window", "line_has", "lines", "who", "note"}
LINE_KINDS = ("any", "dialogue", "action", "cast")
RULES = ("R1", "R2", "R3")


def compact(s):
    """NFKC with whitespace removed: the text a check pattern is matched against."""
    return "".join(unicodedata.normalize("NFKC", s).split())


def flat(s):
    """Letters, digits and CJK only, NFKC, lower case: the form subtitle text is compared in. Unlike transcript_score's
    `norm_text` it keeps parenthesised notes, because a gesture is often written there (`白清枚（站起来）：…`)."""
    return "".join(ch for ch in unicodedata.normalize("NFKC", s) if ch.isalnum()).lower()


def drama_key(s):
    """The console's drama key: NFKC, without whitespace and punctuation, lower case, at most 100 characters."""
    return flat(s)[:100]


def read_text(path):
    try:
        with open(path, "rb") as f:
            data = f.read(MAX_FILE_BYTES + 1)
    except OSError as e:
        raise InputError("读不了 %s：%s" % (path, e.strerror or e))
    if len(data) > MAX_FILE_BYTES:
        raise InputError("%s 超过 %d 字节" % (path, MAX_FILE_BYTES))
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        raise InputError("%s 不是 UTF-8 文本" % path)


def read_json(path):
    try:
        return json.loads(read_text(path))
    except ValueError as e:
        raise InputError("%s 不是 JSON：%s" % (path, e))


# ---------------------------------------------------------------------------
# Exam lists


def exam_holds(paths):
    """[(drama keys, hongguo ids)] of every entry of the exam lists (exam_ops's exam-list.json: `entries[].title/names/works`)."""
    holds = []
    for path in paths:
        data = read_json(path)
        entries = data.get("entries") if isinstance(data, dict) else None
        if not isinstance(entries, list) or not entries:
            raise InputError("%s 里没有 entries，不像考题名单" % path)
        for e in entries:
            if not isinstance(e, dict):
                raise InputError("%s 的 entries 里有一条不是对象" % path)
            names = [e.get("title")] + list(e.get("names") or [])
            keys = {drama_key(n) for n in names if isinstance(n, str) and drama_key(n)}
            ids = {w.split(":", 1)[1] for w in e.get("works") or [] if isinstance(w, str) and w.startswith("hongguo:")}
            holds.append((keys, ids))
    return holds


def on_exam_list(case, holds):
    key = drama_key(case["drama"])
    for keys, ids in holds:
        if case.get("hongguo") and case["hongguo"] in ids:
            return True
        for k in keys:
            short, long_ = sorted((k, key), key=len)
            if k == key or (len(short) >= 4 and short in long_):
                return True
    return False


# ---------------------------------------------------------------------------
# Cases


def validate(cases_doc):
    if not isinstance(cases_doc, dict) or cases_doc.get("kind") != "transcript-regress-cases" or cases_doc.get("version") != 1:
        raise InputError("用例文件要有 kind: transcript-regress-cases、version: 1")
    cases = cases_doc.get("cases")
    if not isinstance(cases, list) or not cases:
        raise InputError("用例文件里没有 cases")
    seen = set()
    for c in cases:
        if not isinstance(c, dict):
            raise InputError("cases 里有一条不是对象")
        cid = c.get("id")
        if not isinstance(cid, str) or not re.fullmatch(r"[0-9A-Za-z_-]{4,64}", cid) or cid in seen:
            raise InputError("用例编号缺了、格式不对或重复：%r" % (cid,))
        seen.add(cid)
        bad = set(c) - CASE_KEYS
        if bad:
            raise InputError("用例 %s 有不认识的字段：%s" % (cid, "、".join(sorted(bad))))
        if not isinstance(c.get("drama"), str) or not drama_key(c["drama"]):
            raise InputError("用例 %s 没有剧名" % cid)
        if not isinstance(c.get("episode"), int) or c["episode"] < 1:
            raise InputError("用例 %s 的 episode 要是正整数" % cid)
        if "hongguo" in c and not (isinstance(c["hongguo"], str) and c["hongguo"].isdigit()):
            raise InputError("用例 %s 的 hongguo 要是数字串" % cid)
        if not isinstance(c.get("checks"), list) or not c["checks"]:
            raise InputError("用例 %s 没有 checks" % cid)
        for k, chk in enumerate(c["checks"], 1):
            validate_check(cid, k, chk)


def validate_check(cid, k, chk):
    where = "用例 %s 第 %d 项" % (cid, k)
    if not isinstance(chk, dict) or chk.get("kind") not in CHECK_KEYS:
        raise InputError("%s 的 kind 要是 %s 之一" % (where, "、".join(CHECK_KEYS)))
    need = CHECK_KEYS[chk["kind"]]
    missing = need - set(chk)
    if missing:
        raise InputError("%s 少了 %s" % (where, "、".join(sorted(missing))))
    bad = set(chk) - need - OPTIONAL - {"kind"}
    if bad:
        raise InputError("%s 有不认识的字段：%s" % (where, "、".join(sorted(bad))))
    if chk.get("scope", "body") not in ("body", "notes"):
        raise InputError("%s 的 scope 要是 body 或 notes" % where)
    if chk.get("lines", "any") not in LINE_KINDS:
        raise InputError("%s 的 lines 要是 %s 之一" % (where, "、".join(LINE_KINDS)))
    if "missing" in chk and chk["missing"] not in ("repeated", "review"):
        raise InputError("%s 的 missing 要是 repeated 或 review" % where)
    if chk["kind"] == "rule" and chk["rule"] not in RULES:
        raise InputError("%s 的 rule 要是 %s 之一" % (where, "、".join(RULES)))
    if chk.get("scope") == "notes" and ({"anchor", "near", "between"} & set(chk)):
        raise InputError("%s：说明里按 window、line_has 找，不用 anchor、near、between" % where)
    if "near" in chk and "anchor" not in chk:
        raise InputError("%s 有 near 没有 anchor" % where)
    if "between" in chk and ("anchor" in chk or not (isinstance(chk["between"], list) and len(chk["between"]) == 2
                                                    and all(isinstance(x, str) and flat(x) for x in chk["between"]))):
        raise InputError("%s 的 between 要是两句台词，不和 anchor 同用" % where)
    if chk["kind"] == "cast_has" and "near" in chk:
        raise InputError("%s：cast_has 按整场看，不用 near" % where)
    if "near" in chk and not (isinstance(chk["near"], int) and 0 <= chk["near"] <= 50):
        raise InputError("%s 的 near 要是 0–50 的整数" % where)
    if "window" in chk and not (isinstance(chk["window"], list) and len(chk["window"]) == 2
                                and all(isinstance(x, (int, float)) for x in chk["window"]) and chk["window"][0] <= chk["window"][1]):
        raise InputError("%s 的 window 要是 [起, 止] 两个秒数" % where)
    if "who" in chk and not (isinstance(chk["who"], list) and chk["who"] and all(isinstance(x, str) and compact(x) for x in chk["who"])):
        raise InputError("%s 的 who 要是人名列表" % where)
    for key in ("pattern", "line_has"):
        if key in chk:
            try:
                re.compile(chk[key])
            except (re.error, TypeError) as e:
                raise InputError("%s 的 %s 不是正则：%s" % (where, key, e))
    for key in ("text", "first", "then", "anchor", "name"):
        if key in chk and not (isinstance(chk[key], str) and flat(chk[key])):
            raise InputError("%s 的 %s 是空的" % (where, key))


# ---------------------------------------------------------------------------
# Drafts


class Line:
    __slots__ = ("label", "n", "raw", "part", "kind", "speakers", "said", "scene")

    def __init__(self, label, n, raw, part):
        self.label, self.n, self.raw, self.part = label, n, raw, part
        s = raw.strip()
        sp = ts.speech(raw) if part == "body" else None
        if part != "body":
            self.kind = "note"
        elif SCENE_HEAD.match(s):
            self.kind = "scene"
        elif CAST.match(s):
            self.kind = "cast"
        elif s[:1] in "▲△":
            self.kind = "action"
        elif sp:
            self.kind = "dialogue"
        else:
            self.kind = "other"
        self.speakers = sp[0] if sp else ()
        self.said = flat(sp[1]) if sp else ""
        self.scene = None


class Draft:
    """One draft: its body lines (blank lines dropped) with their scenes, and its notes lines."""

    def __init__(self, path):
        self.path = path
        self.body, self.notes = [], []
        part = "body"
        for n, raw in enumerate(read_text(path).splitlines(), 1):
            if part == "body" and NOTES_HEAD.match(raw):
                part = "notes"
            if raw.strip():
                (self.body if part == "body" else self.notes).append(Line(os.path.basename(path), n, raw, part))
        stem = os.path.splitext(os.path.basename(path))[0]
        folder = os.path.dirname(path) or "."
        for name in sorted(os.listdir(folder)):
            if name.startswith(stem + "-核对单") and name.endswith(".md"):
                for n, raw in enumerate(read_text(os.path.join(folder, name)).splitlines(), 1):
                    if raw.strip():
                        self.notes.append(Line(name, n, raw, "notes"))
        scene = 0
        for ln in self.body:
            if ln.kind == "scene":
                scene += 1
            ln.scene = scene
        self.names = names_of(self.body)

    def body_flat(self):
        return "".join(flat(ln.raw) for ln in self.body)


def cast_names(raw):
    m = CAST.match(raw.strip())
    if not m:
        return []
    out = []
    for part in CAST_SEP.split(PAREN.sub("", m.group("names"))):
        n = ts.norm_who(re.sub(r"(?i)\s*(v\.?o\.?|o\.?s\.?)$", "", part))
        if n and n != "旁白":
            out.append(compact(n))
    return out


def names_of(lines):
    """Names on cast lines and speakers, longest first."""
    names = set()
    for ln in lines:
        if ln.kind == "cast":
            names.update(cast_names(ln.raw))
        names.update(compact(w) for w in ln.speakers if w != "旁白")
    return sorted((n for n in names if n), key=lambda n: (-len(n), n))


def subject(text, end, names):
    """The group of names that the words of `text` before `end` speak of: the last name that opens a clause, together with
    names joined to it by 和、与、跟 or 、. None when no name comes before `end`."""
    occ = []
    for name in names:
        start = text.find(name)
        while 0 <= start < end:
            occ.append((start, start + len(name), name))
            start = text.find(name, start + 1)
    occ.sort(key=lambda o: (o[0], -(o[1] - o[0])))
    kept = []
    for o in occ:
        if kept and o[0] < kept[-1][1]:
            continue
        if o[1] <= end:
            kept.append(o)
    if not kept:
        return None
    opens = []
    for i, (a, b, _) in enumerate(kept):
        before = text[a - 1] if a else ""
        joined = i and opens[i - 1] and text[kept[i - 1][1]:a] in JOINERS
        opens.append(not before or before in CLAUSE_START or bool(joined))
    last = max((i for i, o in enumerate(opens) if o), default=len(kept) - 1)
    group = {kept[last][2]}
    i = last
    while i and text[kept[i - 1][1]:kept[i][0]] in JOINERS:
        i -= 1
        group.add(kept[i][2])
    return group


# ---------------------------------------------------------------------------
# Time in notes


def to_seconds(m, s):
    return int(m) * 60 + float(s)


def time_spans(raw):
    """[(start, end)] seconds of the time points and ranges a line mentions."""
    text = unicodedata.normalize("NFKC", raw)
    spans = []
    for m in TIME_RANGE.finditer(text):
        a = to_seconds(m.group(1), m.group(2))
        if m.group(3) is not None:
            b = to_seconds(m.group(3), m.group(4))
        else:
            n = float(m.group(5))
            b = n if n >= 60 else int(m.group(1)) * 60 + n
        spans.append((min(a, b), max(a, b)))
    spans.extend((to_seconds(*m.groups()),) * 2 for m in TIME_TOKEN.finditer(text))
    for m in SECONDS.finditer(text):
        a = float(m.group(1))
        spans.append((a, float(m.group(2))) if m.group(2) else (a, a))
    return spans


# ---------------------------------------------------------------------------
# General checks


def rule_r1(draft):
    """Lines whose m:ss seconds reach 60, or whose range ends in total seconds or runs backwards."""
    out = []
    for ln in draft.body + draft.notes:
        text = unicodedata.normalize("NFKC", ln.raw)
        bad = []
        for m in TIME_RANGE.finditer(text):
            a = to_seconds(m.group(1), m.group(2))
            if m.group(3) is not None:
                b = to_seconds(m.group(3), m.group(4))
                if b < a:
                    bad.append(m.group(0))
            elif float(m.group(5)) >= 60 or int(m.group(1)) * 60 + float(m.group(5)) < a:
                bad.append(m.group(0))
        bad.extend(m.group(0) for m in TIME_TOKEN.finditer(text) if float(m.group(2)) >= 60)
        if bad:
            out.append(dict(at=at(ln), what="、".join(dict.fromkeys(bad))))
    return out


def sentences(raw):
    """Sentences of a line, split at 。；！？ outside quotation marks."""
    out, cur, closing = [], [], []
    for ch in raw:
        cur.append(ch)
        if ch in QUOTE_PAIRS:
            closing.append(QUOTE_PAIRS[ch])
        elif closing and ch == closing[-1]:
            closing.pop()
        elif not closing and ch in SENTENCE_END:
            out.append("".join(cur))
            cur = []
    if cur:
        out.append("".join(cur))
    return out


def rule_r2(draft):
    """Quotes the notes say the body uses but the body lacks, and characters the notes say have no line but who speak. A
    no-line claim in a sentence that gives seconds, a time or a scene number covers that moment only and is not checked
    unless it says 全集 or 整集."""
    body = draft.body_flat()
    speakers = {compact(w) for ln in draft.body for w in ln.speakers}
    out = []
    for ln in draft.notes:
        for sent in sentences(ln.raw):
            if "正文" in sent:
                for q in BODY_QUOTE.findall(sent):
                    parts = [p for p in re.split(r"[／/|｜]", q) if flat(p)]
                    if any(flat(p) not in body for p in parts):
                        out.append(dict(at=at(ln), what="说正文写「%s」，正文里没有" % q))
            c = compact(sent)
            scoped = any(p.search(sent) for p in (SECONDS, TIME_TOKEN, SCENE))
            for m in NO_LINES.finditer(c):
                if scoped and not WHOLE_EPISODE.match(m.group()):
                    continue
                group = subject(c, m.start(), draft.names) or set()
                talk = sorted(group & speakers)
                if talk:
                    out.append(dict(at=at(ln), what="说%s没有台词，正文里有" % "、".join(talk)))
    return out


def rule_r3(draft):
    """Speakers missing from their scene's 人物 line."""
    cast, first = {}, {}
    for ln in draft.body:
        if ln.kind == "cast":
            cast.setdefault(ln.scene, set()).update(cast_names(ln.raw))
    out = []
    for ln in draft.body:
        if ln.kind != "dialogue" or ln.scene not in cast:
            continue
        for w in ln.speakers:
            w = compact(w)
            if w != "旁白" and w not in cast[ln.scene] and (ln.scene, w) not in first:
                first[(ln.scene, w)] = True
                out.append(dict(at=at(ln), what="%s 说话，但不在这场的人物行" % w))
    return out


EPISODE_FILE = re.compile(r"^第0*(\d{1,4})集")


def rule_r4(draft, episode):
    """Names in this draft that no earlier episode's file in the same folder uses; None when there is no earlier episode."""
    folder = os.path.dirname(draft.path) or "."
    earlier = set()
    found = False
    for name in sorted(os.listdir(folder)):
        m = EPISODE_FILE.match(name)
        if not m or not name.endswith(".md") or int(m.group(1)) >= episode:
            continue
        found = True
        earlier.update(Draft(os.path.join(folder, name)).names)
    if not found:
        return None
    return sorted(set(draft.names) - earlier)


def rules(draft, episode):
    return dict(R1=rule_r1(draft), R2=rule_r2(draft), R3=rule_r3(draft), R4=rule_r4(draft, episode))


def at(ln):
    return "%s 第%d行" % (ln.label, ln.n)


# ---------------------------------------------------------------------------
# Case checks


def region(draft, chk):
    """The lines a check looks at, or None when its anchor is not in the draft."""
    if chk.get("scope") == "notes":
        lines = draft.notes
        if "window" in chk:
            lo, hi = chk["window"]
            lines = [ln for ln in lines if any(a <= hi and b >= lo for a, b in time_spans(ln.raw))]
    else:
        body = draft.body
        if "between" in chk:
            a, b = (flat(x) for x in chk["between"])
            i = next((k for k, ln in enumerate(body) if a in flat(ln.raw)), None)
            j = next((k for k in range(i, len(body)) if b in flat(body[k].raw)), None) if i is not None else None
            if j is None:
                return None
            lines = body[i:j + 1]
        elif "anchor" in chk:
            a = flat(chk["anchor"])
            i = next((k for k, ln in enumerate(body) if a in flat(ln.raw)), None)
            if i is None:
                return None
            if "near" in chk:
                lines = body[max(0, i - chk["near"]):i + chk["near"] + 1]
            else:
                lines = [ln for ln in body if ln.scene == body[i].scene]
        else:
            lines = body
    if "line_has" in chk:
        lines = [ln for ln in lines if re.search(chk["line_has"], compact(ln.raw))]
    kind = chk.get("lines", "any")
    if kind != "any":
        lines = [ln for ln in lines if ln.kind == kind]
    return lines


def matches(draft, chk, lines):
    """(lines saying it of `who` or, without `who`, at all; lines where no name comes before the match)."""
    pat = re.compile(chk["pattern"])
    who = {compact(w) for w in chk.get("who", ())}
    names = sorted(set(draft.names) | who, key=lambda n: (-len(n), n))
    hits, loose = [], []
    for ln in lines:
        text = compact(ln.raw)
        for m in pat.finditer(text):
            if not who:
                hits.append((ln, m.group(0)))
                continue
            group = subject(text, m.start(), names)
            if group is None:
                loose.append((ln, m.group(0)))
            elif group & who:
                hits.append((ln, m.group(0)))
    return hits, loose


def show(found):
    return "；".join("%s「%s」" % (at(ln), s) for ln, s in found[:6]) + ("……" if len(found) > 6 else "")


def run_check(draft, chk, findings):
    """(verdict, reason) of one check."""
    kind = chk["kind"]
    if kind == "rule":
        got = findings[chk["rule"]]
        if got:
            return "repeated", "%s：%s" % (chk["rule"], "；".join("%s %s" % (f["at"], f["what"]) for f in got[:6]))
        return "fixed", "%s 没有问题" % chk["rule"]
    lines = region(draft, chk)
    if lines is None:
        return "review", "稿子里找不到定位用的台词「%s」" % ("」「".join(chk["between"]) if "between" in chk else chk["anchor"])
    if kind == "must_not":
        hits, loose = matches(draft, chk, lines)
        if hits:
            return "repeated", "不该有「%s」：%s" % (chk["pattern"], show(hits))
        if loose:
            return "review", "有「%s」但看不出说的是谁：%s" % (chk["pattern"], show(loose))
        return "fixed", "没有「%s」" % chk["pattern"]
    if kind == "must_have":
        hits, _ = matches(draft, chk, lines)
        if hits:
            return "fixed", "有「%s」：%s" % (chk["pattern"], show(hits))
        return chk["missing"], "没有「%s」（看了 %d 行）" % (chk["pattern"], len(lines))
    if kind == "says":
        want = flat(chk["text"])
        hit = next((ln for ln in lines if ln.kind == "dialogue" and want in ln.said), None)
        if hit:
            return "fixed", "台词有「%s」：%s" % (chk["text"], at(hit))
        return chk["missing"], "台词里没有「%s」" % chk["text"]
    if kind == "order":
        said = [ln for ln in lines if ln.kind == "dialogue"]
        a, b = flat(chk["first"]), flat(chk["then"])
        i = next((k for k, ln in enumerate(said) if a in ln.said), None)
        j = next((k for k, ln in enumerate(said) if b in ln.said), None)
        if i is None or j is None:
            return chk["missing"], "台词里找不到「%s」" % (chk["first"] if i is None else chk["then"])
        if (i, said[i].said.find(a)) < (j, said[j].said.find(b)):
            return "fixed", "「%s」（%s）在「%s」（%s）前面" % (chk["first"], at(said[i]), chk["then"], at(said[j]))
        return "repeated", "「%s」（%s）跑到了「%s」（%s）前面" % (chk["then"], at(said[j]), chk["first"], at(said[i]))
    if kind == "cast_has":
        casts = [ln for ln in lines if ln.kind == "cast"]
        if not casts:
            return "review", "这场没有人物行"
        if any(compact(chk["name"]) in cast_names(ln.raw) for ln in casts):
            return "fixed", "人物行有 %s：%s" % (chk["name"], at(casts[0]))
        return "repeated", "人物行没有 %s：%s" % (chk["name"], at(casts[0]))
    raise AssertionError(kind)


def check_case(case, root, rel):
    draft = Draft(os.path.join(root, rel))
    findings = rules(draft, case["episode"])
    results = []
    for chk in case["checks"]:
        verdict, reason = run_check(draft, chk, findings)
        results.append(dict(kind=chk["kind"], verdict=verdict, reason=reason, note=chk.get("note")))
    verdict = max((r["verdict"] for r in results), key=SEVERITY.index)
    return dict(id=case["id"], title=case.get("title"), episode=case["episode"], draft=rel, verdict=verdict,
                checks=results, evidence=case.get("evidence") or [], rules=findings)


def draft_path(root, case, args):
    if args.baseline:
        rel = case.get("baseline")
        if not isinstance(rel, str) or not rel:
            raise InputError("用例 %s 没有 baseline" % case["id"])
    else:
        rel = args.name.format(drama=case["drama"], episode=case["episode"])
    path = os.path.normpath(os.path.join(root, rel))
    if os.path.commonpath([os.path.abspath(path), os.path.abspath(root)]) != os.path.abspath(root):
        raise InputError("用例 %s 的稿件不在 %s 里" % (case["id"], root))
    return os.path.relpath(path, root)


def print_text(res, out):
    w = out.write
    counts = {v: sum(r["verdict"] == v for r in res) for v in SEVERITY}
    w("转写回归核对（不调模型）：%d 条用例，又错了 %d、要人看 %d、好了 %d\n\n"
      % (len(res), counts["repeated"], counts["review"], counts["fixed"]))
    for r in res:
        w("- %s 第%d集 %s：**%s**\n" % (r["id"][:8], r["episode"], r["title"] or "", WORDS[r["verdict"]]))
        for c in r["checks"]:
            w("  - %s %s：%s\n" % (WORDS[c["verdict"]], c["kind"], c["reason"]))
        if r["verdict"] != "fixed" and r["evidence"]:
            w("  - 证据：%s\n" % "、".join(r["evidence"]))
    w("\n通用规则（每份稿都查，R4 只列出来）：\n")
    for r in {r["draft"]: r for r in res}.values():
        f = r["rules"]
        parts = ["%s %d 处" % (k, len(f[k])) for k in RULES if f[k]]
        if f["R4"]:
            parts.append("R4 前集没有的名字：%s" % "、".join(f["R4"]))
        w("- %s：%s\n" % (r["draft"], "；".join(parts) or "没有问题"))
        for k in RULES:
            for item in f[k][:8]:
                w("  - %s %s %s\n" % (k, item["at"], item["what"]))


def main(argv=None):
    ap = argparse.ArgumentParser(prog="transcript_regress.py", description="按回归用例核对转写稿，不调模型。")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("check")
    p.add_argument("cases")
    p.add_argument("root")
    p.add_argument("--exam-list", action="append", required=True)
    which = p.add_mutually_exclusive_group(required=True)
    which.add_argument("--baseline", action="store_true")
    which.add_argument("--name")
    p.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)
    try:
        doc = read_json(args.cases)
        validate(doc)
        holds = exam_holds(args.exam_list)
        refused = [c["id"] for c in doc["cases"] if on_exam_list(c, holds)]
        if refused:
            raise InputError("这些用例的剧在考题名单上，不跑：%s" % "、".join(refused))
        if args.name is not None and not ("{episode}" in args.name and "{drama}" in args.name):
            raise InputError("--name 要带 {drama} 和 {episode}")
        res = [check_case(c, args.root, draft_path(args.root, c, args)) for c in doc["cases"]]
    except InputError as e:
        print("transcript_regress: %s" % e, file=sys.stderr)
        return 2
    if args.json:
        json.dump(dict(kind="transcript-regress", version=1, cases=res), sys.stdout, ensure_ascii=False, indent=1)
        sys.stdout.write("\n")
    else:
        print_text(res, sys.stdout)
    return 0 if all(r["verdict"] == "fixed" for r in res) else 1


if __name__ == "__main__":
    sys.exit(main())
