#!/usr/bin/env python3
"""Compare a transcription with the original script line by line, without calling a model.

Both sides are read as dialogue lines (`说话人（括注）：台词`); action lines, scene headings and cast lines are ignored. The whole
drama is aligned at once as one sequence of lines, because the original may split episodes differently from the finished video,
and the result is then cut back into the transcription's episodes. A line pair may be one line against one, or one against two
consecutive lines on either side.

  transcript_score.py score <original> <transcription> [--episodes 1-20] [--full] [--aliases 人物表.json] [--json]
  transcript_score.py diff  <original> <transcription> [--episodes ...] [--aliases ...] [--asr transcript/raw] [--out file.md]
  transcript_score.py request <folder> --shell <剧壳编号> [--production] [--episodes 1-20] [--full] [--by "<Bot>"] [--wait SECONDS]
  transcript_score.py status <id>
  transcript_score.py serve [--scores-per-day N]   (root only: answers queued requests)

`score` prints numbers only and never a line, name or phrase of either text, so it is safe on held-out exam dramas. `diff` prints
both texts side by side and is meant for learning dramas whose original has been released. A Bot cannot read the held-out
originals, so it asks with `request` for 剧本库/<folder> (or 转写生产/<folder>/episodes with `--production`); the root service
runs `serve`, scores against `/var/lib/muse-shell-import/剧壳-<id>` and writes numbers only to `.learning-score/done/<id>.json`
in the workspace. Each original is scored at most `--scores-per-day` times per UTC day (default 4), so nobody can tune a
transcription against the exam's numbers.

An <original> or <transcription> is a folder of `第N集.md` files (zero padding allowed) or one file with `第N集` headings.
Exit status: 0 on success, 1 when a request was rejected or failed, 2 on a usage or input error (including an original that is
not in script format), 3 when `--wait` ran out before the server answered (the request stays queued; ask again with `status`).
"""
import argparse, bisect, datetime, difflib, errno, hashlib, json, os, re, secrets, stat, sys, time, unicodedata

W = "/var/lib/muse-cloud/workspace"
SHELL_ROOT = "/var/lib/muse-shell-import"
QUEUE_NAME = ".learning-score"
# Root-only state outside the Bot-owned workspace: the daily request count and the request log.
STATE = "/var/lib/muse-learning-score"
MAX_FILE_BYTES = 2 << 20
MAX_FILES = 400
MAX_REQUEST_BYTES = 16 << 10
TEXT_MAX = 200
# Requests answered per service run; a longer queue continues in the next run, which the path unit starts because requests/ is
# still not empty.
SERVE_MAX_REQUESTS = 200
# Default for `serve --scores-per-day`: an exam day scores each exam drama for two skill versions, twice each.
SCORES_PER_DAY_DEFAULT = 4
STALE_SECONDS = 600
POLL_SECONDS = 2.0
ID_RE = re.compile(r"^[0-9A-Za-z][0-9A-Za-z_-]{0,79}$")
O_DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC

# A pair is aligned only when its bigram similarity is at least SIM_FLOOR; after alignment, a pair whose character similarity is
# below KEEP_FLOOR counts as one missing and one extra line, and at or above SAME_FLOOR it counts as matched rather than differing.
SIM_FLOOR = 0.3
KEEP_FLOOR = 0.4
SAME_FLOOR = 0.85
# Gain subtracted from a one-against-two pair, so a tie (a line next to a repeat of part of it) aligns one to one.
MERGE_COST = 0.01
# Band half-width around the anchor path, as a share of the transcription's lines, with a floor in lines.
BAND_SHARE = 0.15
BAND_MIN = 60
FULL_DP_MAX_CELLS = 6_000_000
# An original with fewer dialogue lines than this per episode is prose, not a script.
MIN_LINES_PER_EPISODE = 3

EP_FILE = re.compile(r"^第0*(\d{1,4})集\.(?:md|txt)$")
EP_HEAD = re.compile(r"^\s*(?:#+\s*)?第\s*0*(\d{1,4})\s*集(?=\s|[：:，,、｜|]|$)")
VOICE = r"(?:\s+(?i:v\.?o\.?|o\.?s\.?)|VO|OS)?"
SPEECH = re.compile(r"^(?P<who>[^\s：:（(]{1,40}?)" + VOICE + r"\s*(?:[（(](?P<note>[^）)]{0,60})[）)]?)?\s*" + VOICE + r"\s*[：:]\s*(?P<text>\S.*)$")
# A narrated dialogue line such as `叶珊追过去，压低声音：「台词」`: the prefix before the colon starts with a known speaker.
NARRATED = re.compile(r"^(?P<prefix>[^：:“”「」\"]{2,24})[：:]\s*(?P<text>\S.*)$")
LEAD_TAG = re.compile(r"^【[^】]{1,8}】\s*")
# Up to four speakers joined by 、 & / or a backslash, each a name of at most eight characters.
WHO_SEP = re.compile(r"[、&＆/／\\]")
NAME_OK = re.compile(r"^[\u3400-\u9fffA-Za-z][\u3400-\u9fffA-Za-z0-9·]{0,7}$")
MAX_SPEAKERS = 4
LABELS = frozenset("""人物 出场人物 主要人物 登场人物 场景 场次 地点 时间 字幕 画面 简介 剧情简介 剧情 备注 注 注意 景 场 道具 服装 化妆 音效 音乐
配乐 背景音乐 镜头 特写 钩子 下集钩子 本集钩子 卡点 标题 片名 集名 剧名 内容 正文 主题 人设 年代 时长 字数 提示 说明 本集 本集看点 看点 梗概
核心 核心梗 题材 受众 风格 类型 转场 闪回 回忆 定格 黑屏 全剧终 待续 前情 前情提要 上集 下集 结尾 开头 片头 片尾 时间线 设定 关系 依据 来源
待核 判断 理由 结论 证据 状态 集尾 总资产 PS BGM""".split())
LABEL_ENDINGS = ("地点", "时间", "人物", "场景", "字幕", "画面", "镜头")
NOT_SPEECH_START = "▲△#>|-*【[（(<“「\""
NARRATOR = frozenset({"旁白", "画外音", "解说"})
# Stage notes inside a line are dropped; 【】 stays because scripts use it for inner voice that is heard in the video.
INLINE_NOTE = re.compile(r"[（(][^）)]{0,40}[）)]|\[[^\]]{0,40}\]")


class InputError(Exception):
    pass


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def log(*parts):
    print(now_iso(), *parts, flush=True)


# ---------------------------------------------------------------------------
# Reading dialogue lines


def norm_text(s):
    """Letters, digits and CJK only, NFKC, lower case: the form both sides are compared in."""
    s = unicodedata.normalize("NFKC", INLINE_NOTE.sub("", s))
    return "".join(ch for ch in s if ch.isalnum()).lower()


def norm_who(s):
    s = unicodedata.normalize("NFKC", s).strip()
    s = re.sub(r"(?i)(v\.?o\.?|o\.?s\.?)$", "", s).strip()
    return "旁白" if s in NARRATOR else s


def clean(line):
    s = line.strip().replace("**", "").replace("__", "")
    return LEAD_TAG.sub("", s)


def speech(line):
    """(speakers, text) when `line` is a dialogue line, else None."""
    s = clean(line)
    if not s or s[0] in NOT_SPEECH_START:
        return None
    m = SPEECH.match(s)
    if not m:
        return None
    who, text = m.group("who").strip(), m.group("text").strip()
    parts = WHO_SEP.split(who)
    if len(parts) > MAX_SPEAKERS or not all(NAME_OK.match(x) and x not in LABELS for x in parts) or who.endswith(LABEL_ENDINGS):
        return None
    if text.startswith(("▲", "△")) or not norm_text(text):
        return None
    return tuple(sorted({norm_who(x) for x in parts})), text


def narrated(line, known):
    """(speakers, text) for `<known speaker><action>：<line>`, else None. `known` is ordered longest name first."""
    s = clean(line)
    if not s or s[0] in NOT_SPEECH_START:
        return None
    m = NARRATED.match(s)
    if not m:
        return None
    prefix, text = m.group("prefix"), m.group("text").strip()
    who = next((k for k in known if prefix.startswith(k)), None)
    if who is None or not norm_text(text):
        return None
    return (who,), text


def feats(s):
    return frozenset(s[i:i + 2] for i in range(len(s) - 1)) if len(s) >= 2 else frozenset((s,))


class Line:
    __slots__ = ("ep", "n", "who", "text", "norm", "feats")

    def __init__(self, ep, n, who, text):
        self.ep, self.n, self.who, self.text = ep, n, who, text
        self.norm = norm_text(text)
        self.feats = feats(self.norm)


def episodes_from_text(text):
    """{episode: [lines]} from one file split at its `第N集` headings; text before the first heading is ignored."""
    out, ep = {}, None
    for raw in text.splitlines():
        m = EP_HEAD.match(raw)
        if m:
            ep = int(m.group(1))
            out.setdefault(ep, [])
        elif ep is not None:
            out[ep].append(raw)
    return out


def read_small(dir_fd, name, limit):
    """Bytes of the regular file `name` under `dir_fd`; a symlink, FIFO or file over `limit` raises InputError."""
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=dir_fd)
    except OSError as e:
        if e.errno in (errno.ELOOP, errno.EMLINK):  # O_NOFOLLOW met a symlink
            raise InputError("%s 是符号链接" % name)
        raise
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise InputError("%s 不是普通文件" % name)
        data = b""
        while len(data) <= limit:
            chunk = os.read(fd, limit + 1 - len(data))
            if not chunk:
                break
            data += chunk
        if len(data) > limit:
            raise InputError("%s 超过 %d 字节" % (name, limit))
        return data
    finally:
        os.close(fd)


def read_episode_dir(dir_fd):
    """{episode: text} and {episode: sha256} of the 第N集.md files in an open directory."""
    names = sorted(n for n in os.listdir(dir_fd) if EP_FILE.match(n))
    if len(names) > MAX_FILES:
        raise InputError("文件太多：%d 个" % len(names))
    texts, sums = {}, {}
    for n in names:
        data = read_small(dir_fd, n, MAX_FILE_BYTES)
        ep = int(EP_FILE.match(n).group(1))
        if ep in texts:
            raise InputError("第%d集有两个文件" % ep)
        texts[ep], sums[ep] = data.decode("utf-8", "replace"), hashlib.sha256(data).hexdigest()
    if not texts:
        raise InputError("目录里没有 第N集.md")
    return texts, sums


def read_side(path):
    """{episode: text} and {episode: sha256} of a folder of 第N集.md files or of one file with 第N集 headings."""
    if os.path.isdir(path):
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
        try:
            return read_episode_dir(fd)
        finally:
            os.close(fd)
    if os.path.getsize(path) > MAX_FILE_BYTES:
        raise InputError("文件太大：%s" % os.path.basename(path))
    with open(path, "rb") as f:
        data = f.read()
    parts = episodes_from_text(data.decode("utf-8", "replace"))
    if not parts:
        raise InputError("文件里没有「第N集」标题：%s" % os.path.basename(path))
    digest = hashlib.sha256(data).hexdigest()
    return {ep: "\n".join(lines) for ep, lines in parts.items()}, {ep: digest for ep in parts}


def lines_of(texts, keep=None, narration=True):
    """Dialogue lines in story order. With `narration`, a line that starts with a speaker seen at least twice in the strict
    form and then narrates before the colon also counts."""
    eps = [ep for ep in sorted(texts) if keep is None or ep in keep]
    known = ()
    if narration:
        seen = {}
        for ep in eps:
            for raw in texts[ep].splitlines():
                sp = speech(raw)
                for w in sp[0] if sp else ():
                    seen[w] = seen.get(w, 0) + 1
        known = tuple(sorted((w for w, c in seen.items() if c >= 2 and len(w) >= 2 and w != "旁白"), key=lambda w: (-len(w), w)))
    out = []
    for ep in eps:
        n = 0
        for raw in texts[ep].splitlines():
            if EP_HEAD.match(raw):
                continue
            sp = speech(raw) or (narrated(raw, known) if known else None)
            if sp:
                n += 1
                out.append(Line(ep, n, sp[0], sp[1]))
    return out


def parse_episodes(text):
    out = set()
    for part in str(text).replace("，", ",").split(","):
        part = part.strip()
        m = re.match(r"^(\d{1,4})(?:-(\d{1,4}))?$", part)
        if not m:
            raise InputError("集数写法不对：%r（例：1-20 或 1,3,5-8）" % part[:20])
        a, b = int(m.group(1)), int(m.group(2) or m.group(1))
        if not 1 <= a <= b <= 9999:
            raise InputError("集数要在 1–9999 之间：%r" % part)
        out.update(range(a, b + 1))
    if len(out) > MAX_FILES:
        raise InputError("集数太多：%d 集" % len(out))
    return out


def load_aliases(path):
    """{alias: name} from a 人物表.json list ({name, variants|aliases}) or a plain {alias: name} object."""
    if not path:
        return {}
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    if isinstance(data, dict):
        data = data.get("characters", data)
    out = {}
    if isinstance(data, dict):
        out = {norm_who(str(k)): norm_who(v) for k, v in data.items() if isinstance(v, str)}
    elif isinstance(data, list):
        for row in data:
            if isinstance(row, dict) and isinstance(row.get("name"), str):
                for v in list(row.get("variants") or []) + list(row.get("aliases") or []):
                    if isinstance(v, str):
                        out[norm_who(v)] = norm_who(row["name"])
    return out


# ---------------------------------------------------------------------------
# Alignment


def anchors(ref, hyp):
    """Monotone (i, j) pairs of lines whose text is identical, at least 4 characters and unique on both sides."""
    def uniq(lines):
        seen = {}
        for k, x in enumerate(lines):
            if len(x.norm) >= 4:
                seen.setdefault(x.norm, []).append(k)
        return {t: v[0] for t, v in seen.items() if len(v) == 1}
    ur, uh = uniq(ref), uniq(hyp)
    pairs = sorted((i, uh[t]) for t, i in ur.items() if t in uh)
    # Longest increasing subsequence on j.
    tails, idx, prev = [], [], [-1] * len(pairs)
    for k, (_, j) in enumerate(pairs):
        p = bisect.bisect_left(tails, j)
        if p == len(tails):
            tails.append(j)
            idx.append(k)
        else:
            tails[p], idx[p] = j, k
        prev[k] = idx[p - 1] if p else -1
    out, k = [], idx[-1] if idx else -1
    while k >= 0:
        out.append(pairs[k])
        k = prev[k]
    return out[::-1]


def bands(n, m, anchor_pairs):
    """Per ref row 0..n, the inclusive hyp column range [lo, hi] the alignment may use."""
    width = max(BAND_MIN, int(BAND_SHARE * m))
    if len(anchor_pairs) < 3:
        if (n + 1) * (m + 1) <= FULL_DP_MAX_CELLS:
            return [(0, m)] * (n + 1)
        centers = [i * m / max(n, 1) for i in range(n + 1)]
    else:
        pts = [(i + 1, j + 1) for i, j in anchor_pairs]
        centers, k = [], 1
        for i in range(n + 1):
            while k < len(pts) - 1 and pts[k][0] < i:
                k += 1
            (i0, j0), (i1, j1) = pts[k - 1], pts[k]
            centers.append(j0 + (i - i0) * (j1 - j0) / max(i1 - i0, 1))
    out, lo, hi = [], 0, 0
    for c in centers:
        # Monotone, so a row never starts left of the row above.
        lo, hi = max(lo, int(c) - width), max(hi, int(c) + width)
        out.append((min(max(lo, 0), m), min(hi, m)))
    # The last row reaches the last column, so trailing lines on either side end as misses or extras instead of cutting the path.
    out[-1] = (out[-1][0], m)
    return out


def align(ref, hyp):
    """[(kind, [ref indexes], [hyp indexes])] in story order; kind is pair, miss or extra.

    A banded dynamic program maximises the summed gain of aligned pairs; a pair's gain is (bigram Dice - SIM_FLOOR) times its
    characters, and pairs below SIM_FLOOR cannot align. Moves are 1-1, 1-2, 2-1 (less MERGE_COST) and skipping a line on either side. A cell
    entered from outside the band starts fresh with 0, as if everything before it were unaligned."""
    n, m = len(ref), len(hyp)
    band = bands(n, m, anchors(ref, hyp))
    rf, rw = [x.feats for x in ref], [len(x.norm) for x in ref]
    hf, hw = [y.feats for y in hyp], [len(y.norm) for y in hyp]
    # Column j (1-based) pairs hyp lines j-2 and j-1 together for the 1-2 move.
    hf2 = [frozenset(), frozenset()] + [hf[j - 2] | hf[j - 1] for j in range(2, m + 1)]
    floor = SIM_FLOOR
    rows, back = [], []
    up_inter = [-1] * m  # |ref[i-2] ∩ hyp[k]| from the row above, -1 when it was outside that row's band

    def get(i, j):
        lo, hi = band[i]
        return rows[i][j - lo] if lo <= j <= hi else 0.0

    for i in range(n + 1):
        lo, hi = band[i]
        row, bk = [0.0] * (hi - lo + 1), bytearray(hi - lo + 1)
        rows.append(row)
        back.append(bk)
        inter = [-1] * m
        if i >= 1:
            a, la, wa = rf[i - 1], len(rf[i - 1]), rw[i - 1]
            if i >= 2:
                a12 = a | rf[i - 2]
                la12, wa12 = len(a12), wa + rw[i - 2]
        for j in range(lo, hi + 1):
            best, code = 0.0, 0
            if i >= 1:
                v = get(i - 1, j)
                if v > best:
                    best, code = v, 1
            if j > lo:
                v = row[j - 1 - lo]
                if v > best:
                    best, code = v, 2
            if i >= 1 and j >= 1:
                b, lb = hf[j - 1], len(hf[j - 1])
                c = 0 if a.isdisjoint(b) else len(a & b)
                inter[j - 1] = c
                if c and 2 * c >= floor * (la + lb):
                    v = get(i - 1, j - 1) + (2 * c / (la + lb) - floor) * (wa + hw[j - 1])
                    if v > best:
                        best, code = v, 3
                if j >= 2:
                    b12 = hf2[j]
                    l12 = len(b12)
                    c_left = inter[j - 2] if inter[j - 2] >= 0 else len(a & hf[j - 2])
                    # |a ∩ (b1 ∪ b2)| <= |a ∩ b1| + |a ∩ b2|: skip the set work when even that cannot reach the floor.
                    if 2 * (c + c_left) >= floor * (la + l12):
                        c12 = len(a & b12)
                        if 2 * c12 >= floor * (la + l12):
                            v = get(i - 1, j - 2) + (2 * c12 / (la + l12) - floor) * (wa + hw[j - 2] + hw[j - 1]) - MERGE_COST
                            if v > best:
                                best, code = v, 4
                if i >= 2:
                    c_up = up_inter[j - 1] if up_inter[j - 1] >= 0 else len(rf[i - 2] & b)
                    if 2 * (c + c_up) >= floor * (la12 + lb):
                        c21 = len(a12 & b)
                        if 2 * c21 >= floor * (la12 + lb):
                            v = get(i - 2, j - 1) + (2 * c21 / (la12 + lb) - floor) * (wa12 + hw[j - 1]) - MERGE_COST
                            if v > best:
                                best, code = v, 5
            row[j - lo], bk[j - lo] = best, code
        up_inter = inter
    ops, i, j = [], n, m
    while i > 0 or j > 0:
        lo, hi = band[i]
        code = back[i][j - lo] if lo <= j <= hi else 0
        if code == 0:
            ops.extend(("extra", [], [y]) for y in range(j - 1, -1, -1))
            ops.extend(("miss", [x], []) for x in range(i - 1, -1, -1))
            break
        if code == 1:
            ops.append(("miss", [i - 1], []))
            i -= 1
        elif code == 2:
            ops.append(("extra", [], [j - 1]))
            j -= 1
        elif code == 3:
            ops.append(("pair", [i - 1], [j - 1]))
            i, j = i - 1, j - 1
        elif code == 4:
            ops.append(("pair", [i - 1], [j - 2, j - 1]))
            i, j = i - 1, j - 2
        else:
            ops.append(("pair", [i - 2, i - 1], [j - 1]))
            i, j = i - 2, j - 1
    ops.reverse()
    return ops


def char_match(a, b):
    sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
    same = sum(x.size for x in sm.get_matching_blocks())
    return same, (2 * same / (len(a) + len(b)) if a or b else 0.0)


def speaker_map(rows):
    """Greedy one-to-one map from original speaker to transcription speaker by how often they share an aligned line."""
    counts = {}
    for r in rows:
        if len(r["ref_who"]) == 1 and len(r["hyp_who"]) == 1:
            k = (r["ref_who"][0], r["hyp_who"][0])
            counts[k] = counts.get(k, 0) + 1
    out, used = {}, set()
    for (a, b), c in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])):
        if a not in out and b not in used:
            out[a] = b
            used.add(b)
    return out


def compare(ref_texts, hyp_texts, episodes=None, full=False, aliases=None):
    """(ref lines, hyp lines, aligned rows, speaker map). Raises InputError when the original is not in script format.

    Each row has kind same, differ, miss, extra or outside, the ref and hyp line indexes, and `ep`, the transcription episode it
    is counted in. Original lines before the first and after the last aligned one are outside the transcription's range unless
    the transcription starts at episode 1 (then the head counts) or `full` says it covers the whole drama. With `episodes`, only
    the original's episodes among them are checked for script format, so a drama whose original is a script in some episodes
    only can be compared in those."""
    scope = [ep for ep in ref_texts if episodes is not None and ep in episodes] or list(ref_texts)
    strict = len(lines_of(ref_texts, set(scope), narration=False))
    if strict < max(10, MIN_LINES_PER_EPISODE * len(scope)):
        raise InputError("原稿台词行太少（%d 行 / %d 集），多半不是剧本格式（小说体或叙述体），不能逐句比" % (strict, len(scope)))
    ref = lines_of(ref_texts)
    hyp = lines_of(hyp_texts, episodes)
    if not hyp:
        raise InputError("转写里没有这些集的台词" if episodes is not None else "转写里没有台词行")
    aliases = aliases or {}
    rows = []
    for kind, ri, hi in align(ref, hyp):
        r = dict(kind=kind, ref=ri, hyp=hi)
        if kind == "pair":
            same, ratio = char_match("".join(ref[x].norm for x in ri), "".join(hyp[y].norm for y in hi))
            if ratio < KEEP_FLOOR:
                rows.extend(dict(kind="miss", ref=[x], hyp=[]) for x in ri)
                rows.extend(dict(kind="extra", ref=[], hyp=[y]) for y in hi)
                continue
            r.update(kind="same" if ratio >= SAME_FLOOR else "differ", same=same, ratio=round(ratio, 3),
                     ref_who=tuple(sorted({w for x in ri for w in ref[x].who})),
                     hyp_who=tuple(sorted({aliases.get(w, w) for y in hi for w in hyp[y].who})))
        rows.append(r)
    paired = [x for r in rows if r["kind"] in ("same", "differ") for x in r["ref"]]
    first, last = (min(paired), max(paired)) if paired else (len(ref), -1)
    starts_at_one = min(y.ep for y in hyp) == 1
    for r in rows:
        if r["kind"] == "miss" and not full:
            x = r["ref"][0]
            if (x < first and not starts_at_one) or x > last:
                r["kind"] = "outside"
    mapping = speaker_map([r for r in rows if r["kind"] in ("same", "differ")])
    # A row belongs to the transcription episode of its own line, or of the last transcription line before it.
    cur = hyp[0].ep
    for r in rows:
        if r["hyp"]:
            cur = hyp[r["hyp"][0]].ep
        r["ep"] = cur
    return ref, hyp, rows, mapping


def ranges(nums):
    nums = sorted(set(nums))
    out, k = [], 0
    while k < len(nums):
        a = b = nums[k]
        while k + 1 < len(nums) and nums[k + 1] == b + 1:
            k += 1
            b = nums[k]
        out.append("%d" % a if a == b else "%d–%d" % (a, b))
        k += 1
    return "、".join(out)


def tally(ref, hyp, rows, mapping, eps):
    t = dict(ref_chars=0, hyp_chars=0, same_chars=0, same=0, differ=0, miss=0, extra=0, outside=0, who_pairs=0, who_ok=0, who_mapped=0)
    ref_eps = set()
    for r in rows:
        if r["ep"] not in eps:
            continue
        k = r["kind"]
        if k == "outside":
            t[k] += len(r["ref"])
            continue
        t[k] += 1
        t["ref_chars"] += sum(len(ref[x].norm) for x in r["ref"])
        t["hyp_chars"] += sum(len(hyp[y].norm) for y in r["hyp"])
        ref_eps.update(ref[x].ep for x in r["ref"])
        if k in ("same", "differ"):
            t["same_chars"] += r["same"]
            t["who_pairs"] += 1
            t["who_ok"] += r["ref_who"] == r["hyp_who"]
            t["who_mapped"] += tuple(sorted(mapping.get(w, "\0" + w) for w in r["ref_who"])) == r["hyp_who"]

    def pct(a, b):
        return round(100 * a / b, 1) if b else None
    return dict(ref_episodes=ranges(ref_eps), ref_chars=t["ref_chars"], hyp_chars=t["hyp_chars"], matched_chars=t["same_chars"],
                line_rate=pct(t["same_chars"], t["ref_chars"]), hyp_rate=pct(t["same_chars"], t["hyp_chars"]),
                same=t["same"], differ=t["differ"], missing=t["miss"], extra=t["extra"], outside=t["outside"],
                speaker_rate=pct(t["who_ok"], t["who_pairs"]), person_rate=pct(t["who_mapped"], t["who_pairs"]))


def report(ref_texts, ref_sums, hyp_texts, hyp_sums, episodes=None, full=False, aliases=None):
    """Numbers only: no line, name or phrase of either side."""
    ref, hyp, rows, mapping = compare(ref_texts, hyp_texts, episodes, full, aliases)
    eps = sorted({y.ep for y in hyp})
    return dict(kind="transcript-score", version=1, ref_episodes=len(ref_texts), ref_lines=len(ref), hyp_episodes=ranges(eps),
                hyp_lines=len(hyp), full=bool(full), total=tally(ref, hyp, rows, mapping, set(eps)),
                episodes={str(ep): tally(ref, hyp, rows, mapping, {ep}) for ep in eps},
                hyp_sha256={str(ep): hyp_sums[ep] for ep in eps if ep in hyp_sums},
                ref_sha256=hashlib.sha256("".join(ref_sums[k] for k in sorted(ref_sums)).encode()).hexdigest())


def fmt_pct(v):
    return "—" if v is None else "%.1f%%" % v


def print_report(res, out=None):
    w = (out or sys.stdout).write
    w("转写对照打分（只有数字，不含原稿文字）\n")
    w("原稿 %d 集、台词 %d 行；转写 第%s集、台词 %d 行；%s\n\n" % (res["ref_episodes"], res["ref_lines"], res["hyp_episodes"], res["hyp_lines"],
                                                    "按整部算" if res["full"] else "只算转写覆盖到的原稿范围"))
    w("集 | 对应原稿集 | 原稿台词字 | 对上字 | 台词对上率 | 对上 | 有出入 | 缺 | 多 | 说话人正确率 | 认人正确率\n")
    w("---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:\n")
    for ep, t in list(res["episodes"].items()) + [("合计", res["total"])]:
        label = "第%s集" % ep if ep != "合计" else "**合计**"
        w("%s | %s | %d | %d | %s | %d | %d | %d | %d | %s | %s\n" % (label, t["ref_episodes"] or "—", t["ref_chars"], t["matched_chars"],
                                                                  fmt_pct(t["line_rate"]), t["same"], t["differ"], t["missing"], t["extra"],
                                                                  fmt_pct(t["speaker_rate"]), fmt_pct(t["person_rate"])))
    if res["total"]["outside"]:
        w("\n原稿里没算的台词（在转写覆盖范围之外）：%d 行。转写是整部时加 --full。\n" % res["total"]["outside"])
    w("\n台词对上率＝对上的原稿台词字数 ÷ 原稿台词字数；说话人正确率＝对上的句子里说话人名字一样的比例；"
      "认人正确率＝按全剧最常见的名字对应换算以后一样的比例（名字写法不同但认对了人也算对）。\n")


# ---------------------------------------------------------------------------
# Side-by-side diff for released originals


def asr_segments(folder, ep):
    """ASR segments [(start, norm text, feats)] of one episode from transcript/raw/000N-vK.json, highest version. `folder` is a
    path or a descriptor of an open directory (the caller keeps it). The folder and the file are opened without following a
    symlink, because the root opening task runs this over folders Bots wrote."""
    if folder is None or folder == "":
        return []
    try:
        dir_fd = os.dup(folder) if isinstance(folder, int) else os.open(folder, O_DIR)
    except OSError:
        return []
    try:
        best = None
        for n in os.listdir(dir_fd):
            m = re.match(r"^0*(\d{1,4})-v(\d+)\.json$", n)
            if m and int(m.group(1)) == ep and (best is None or int(m.group(2)) > best[0]):
                best = (int(m.group(2)), n)
        if not best:
            return []
        try:
            data = json.loads(read_small(dir_fd, best[1], MAX_FILE_BYTES * 4).decode("utf-8"))
        except (OSError, InputError, ValueError):
            return []
    finally:
        os.close(dir_fd)
    out = []
    for s in data if isinstance(data, list) else data.get("segments", []):
        if isinstance(s, dict) and isinstance(s.get("text"), str) and isinstance(s.get("start"), (int, float)):
            t = norm_text(s["text"])
            if t:
                out.append((float(s["start"]), t, feats(t)))
    return out


def asr_find(segs, norm):
    """(similarity, start seconds) of the ASR stretch (one to three segments) closest to `norm`."""
    f, best = feats(norm), (0.0, None)
    for k in range(len(segs)):
        acc = frozenset()
        for d in range(3):
            if k + d >= len(segs):
                break
            acc = acc | segs[k + d][2]
            s = 2 * len(f & acc) / (len(f) + len(acc))
            if s > best[0]:
                best = (s, segs[k][0])
    return best


def hint(kind, ref_asr, hyp_asr):
    """A machine guess at the category from the ASR text, for the reviewer to confirm against the video."""
    if kind == "miss":
        return "疑似漏写（ASR 听到了）" if ref_asr >= 0.6 else "疑似删戏（ASR 没听到）"
    if kind == "extra":
        return "疑似加戏或拍摄改动（ASR 听到了）" if hyp_asr >= 0.6 else "疑似编句（ASR 没听到）"
    if kind == "differ":
        if ref_asr >= hyp_asr + 0.15:
            return "疑似听错写错（ASR 更像原稿）"
        if hyp_asr >= ref_asr + 0.15:
            return "疑似拍摄改动（ASR 更像转写）"
        return "回片听"
    return ""


def diff_markdown(ref_texts, hyp_texts, episodes=None, full=False, aliases=None, asr_dir=None):
    ref, hyp, rows, mapping = compare(ref_texts, hyp_texts, episodes, full, aliases)
    out = ["# 逐句对照（含原稿文字，只用于已经解禁的学习剧）", ""]
    out.append("说话人对应（按全剧最常见的配对）：" + ("、".join("%s→%s" % (a, b) for a, b in sorted(mapping.items())) or "无"))

    def say(lines, idx):
        return " / ".join("%s：%s" % ("、".join(lines[k].who), lines[k].text) for k in idx).replace("|", "｜")

    def where(lines, idx):
        return "、".join("%d.%d" % (lines[k].ep, lines[k].n) for k in idx)
    label = dict(same="对上", differ="有出入", miss="缺", extra="多")
    cur, segs = None, []
    for r in rows:
        if r["kind"] == "outside":
            continue
        if r["ep"] != cur:
            cur = r["ep"]
            segs = asr_segments(asr_dir, cur)
            ep_total = tally(ref, hyp, rows, mapping, {cur})
            out += ["", "## 第%d集" % cur, "", "本集：台词对上率 %s，对上 %d，有出入 %d，缺 %d，多 %d。" % (
                fmt_pct(ep_total["line_rate"]), *(ep_total[k] for k in ("same", "differ", "missing", "extra"))), "",
                "状态 | 原稿（集.句） | 原稿 | 转写（集.句） | 转写 | 相似 | 成片时间 | 提示", "---|---|---|---|---|---|---|---"]
        ref_asr = hyp_asr = 0.0
        t = None
        if segs and r["kind"] != "same":
            if r["ref"]:
                ref_asr, t = asr_find(segs, "".join(ref[x].norm for x in r["ref"]))
            if r["hyp"]:
                hyp_asr, t2 = asr_find(segs, "".join(hyp[y].norm for y in r["hyp"]))
                t = t2 if hyp_asr >= ref_asr or t is None else t
        who_note = ""
        if r["kind"] in ("same", "differ") and r["ref_who"] != r["hyp_who"]:
            mapped = tuple(sorted(mapping.get(w, "\0" + w) for w in r["ref_who"])) == r["hyp_who"]
            who_note = "称呼不同（全剧对应一致）" if mapped else "疑似认错人"
        notes = [x for x in (hint(r["kind"], ref_asr, hyp_asr) if segs else "", who_note) if x]
        out.append(" | ".join([label[r["kind"]], where(ref, r["ref"]), say(ref, r["ref"]), where(hyp, r["hyp"]), say(hyp, r["hyp"]),
                               "%.2f" % r["ratio"] if "ratio" in r else "", "%.1f 秒" % t if t is not None else "", "；".join(notes)]))
    return "\n".join(out) + "\n"


# ---------------------------------------------------------------------------
# Request queue: a Bot asks, the root service scores against the held originals and writes numbers only.


def open_dir(parent_fd, name):
    """Open the directory entry `name` under `parent_fd` without following a symlink."""
    if not name or "/" in name or "\0" in name or name in (".", ".."):
        raise InputError("路径不合法")
    return os.open(name, O_DIR, dir_fd=parent_fd)


def open_tree(root, *names):
    """A descriptor of root/<names...>, every name below `root` opened without following a symlink."""
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    for n in names:
        try:
            nfd = open_dir(fd, n)
        finally:
            os.close(fd)
        fd = nfd
    return fd


def write_at(dir_fd, name, body, mode, tmp_fd=None):
    """Write `body` to `name` under `dir_fd` through an O_EXCL temp file under `tmp_fd` (default `dir_fd`, same filesystem), then
    rename it into place."""
    tmp_fd = dir_fd if tmp_fd is None else tmp_fd
    tmp = ".%s.%s.part" % (name, secrets.token_hex(4))
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=tmp_fd)
    try:
        view = memoryview(body)
        while view:
            view = view[os.write(fd, view):]
        os.fchmod(fd, mode)
        os.fsync(fd)
        os.close(fd)
        fd = None
        os.rename(tmp, name, src_dir_fd=tmp_fd, dst_dir_fd=dir_fd)
    except BaseException:
        if fd is not None:
            os.close(fd)
        try:
            os.unlink(tmp, dir_fd=tmp_fd)
        except OSError as e:  # the temp file never appeared or is already gone; the original error is what matters
            del e
        raise


def append_at(dir_fd, name, line):
    """Append one JSON line to `name` under `dir_fd`; a symlink or a non-regular file is left alone."""
    fd = os.open(name, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, 0o600, dir_fd=dir_fd)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise InputError("%s 不是普通文件" % name)
        os.write(fd, (json.dumps(line, ensure_ascii=False) + "\n").encode())
    finally:
        os.close(fd)


def fields(req):
    """The checked request fields of an untrusted request object, or InputError."""
    if not isinstance(req, dict):
        raise InputError("请求不是 JSON 对象")
    shell, folder = req.get("shell"), req.get("folder")
    if not isinstance(shell, str) or not re.match(r"^\d{1,9}$", shell):
        raise InputError("剧壳编号要是数字")
    if not isinstance(folder, str) or not 1 <= len(folder) <= TEXT_MAX or "/" in folder or "\0" in folder or folder.startswith("."):
        raise InputError("目录名不合法")
    source = req.get("source", "library")
    if source not in ("library", "production"):
        raise InputError("source 只能是 library 或 production")
    eps = req.get("episodes")
    if eps is not None and not isinstance(eps, str):
        raise InputError("episodes 要写成 1-20 这样的字符串")
    full = req.get("full", False)
    if type(full) is not bool:
        raise InputError("full 只能是 true 或 false")
    for k in ("by", "requested_at"):
        if req.get(k) is not None and (not isinstance(req[k], str) or len(req[k]) > TEXT_MAX):
            raise InputError("%s 要是不超过 %d 字的字符串" % (k, TEXT_MAX))
    uid = req.get("uid")
    if uid is not None and type(uid) is not int:
        raise InputError("uid 要是数字")
    return dict(shell=shell, folder=folder, source=source, episodes=parse_episodes(eps) if eps else None, full=full,
                by=req.get("by"), requested_at=req.get("requested_at"), uid=uid)


def submit(body):
    """Queue a request as the calling user; returns its id. The file is written in incoming/ and renamed into requests/, so
    requests/ only ever holds whole requests."""
    rid = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + secrets.token_hex(4)
    data = json.dumps(dict(body, id=rid, requested_at=now_iso(), uid=os.getuid()), ensure_ascii=False).encode()
    top = open_tree(W, QUEUE_NAME)
    req_fd = inc_fd = None
    try:
        req_fd = open_dir(top, "requests")
        inc_fd = open_dir(top, "incoming")
        write_at(req_fd, rid + ".json", data, 0o640, tmp_fd=inc_fd)
    finally:
        for fd in (req_fd, inc_fd, top):
            if fd is not None:
                os.close(fd)
    return rid


def load_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def done_path(rid):
    return os.path.join(W, QUEUE_NAME, "done", rid + ".json")


def print_done(res):
    if res.get("status") != "scored":
        print("请求 %s 没有打分：%s" % (res.get("id"), res.get("reason")))
        return 1
    print("请求 %s（剧壳-%s 对 %s）%s 打完分：" % (res["id"], res["shell"], res["folder"], res.get("served_at")))
    print_report(res["result"])
    return 0


def status(rid):
    if not ID_RE.match(rid):
        raise InputError("编号不对：%r" % rid[:100])
    res = load_json(done_path(rid))
    if isinstance(res, dict):
        return print_done(res)
    if os.path.exists(os.path.join(W, QUEUE_NAME, "requests", rid + ".json")):
        print("请求 %s 还在排队" % rid)
        return 3
    print("没有这个请求：%s" % rid)
    return 2


def load_quota(state_fd, today):
    """{shell: scored requests} for `today` from the root-only state directory."""
    try:
        data = json.loads(read_small(state_fd, "quota.json", MAX_REQUEST_BYTES * 4).decode("utf-8"))
    except FileNotFoundError:
        return {}
    except (InputError, ValueError) as e:
        log("QUOTA unreadable, starting from zero:", str(e)[:120])
        return {}
    if not isinstance(data, dict) or data.get("date") != today or not isinstance(data.get("shells"), dict):
        return {}
    return {k: v for k, v in data["shells"].items() if isinstance(k, str) and type(v) is int}


def serve_one(req_fd, name, used, scores_per_day):
    """Answer one request file, scoring at most `scores_per_day` times per original per day; returns the result, which holds
    numbers and reasons but no text of either side."""
    stem = name[:-5]
    rid = stem if ID_RE.match(stem) else "bad-" + hashlib.sha256(name.encode("utf-8", "surrogateescape")).hexdigest()[:16]
    out = dict(id=rid)
    try:
        try:
            req = json.loads(read_small(req_fd, name, MAX_REQUEST_BYTES).decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise InputError("请求不是 JSON")
        if not isinstance(req, dict) or req.get("id") != rid:
            raise InputError("请求里的 id 和文件名不一致")
        f = fields(req)
        out.update(shell=f["shell"], folder=f["folder"], source=f["source"], by=f["by"], requested_at=f["requested_at"], uid=f["uid"])
        if used.get(f["shell"], 0) >= scores_per_day:
            raise InputError("剧壳-%s 今天已经打过 %d 次分，明天再来（不能照着考题分数反复改）" % (f["shell"], scores_per_day))
        try:
            ref_fd = open_tree(SHELL_ROOT, "剧壳-" + f["shell"])
        except FileNotFoundError:
            raise InputError("没有这部剧壳原稿：剧壳-%s" % f["shell"])
        try:
            ref_texts, ref_sums = read_episode_dir(ref_fd)
        finally:
            os.close(ref_fd)
        parts = ["剧本库", f["folder"]] if f["source"] == "library" else ["转写生产", f["folder"], "episodes"]
        try:
            hyp_fd = open_tree(W, *parts)
        except FileNotFoundError:
            raise InputError("找不到这部转写：%s" % "/".join(parts))
        except OSError as e:
            if e.errno in (errno.ENOTDIR, errno.ELOOP):
                raise InputError("%s 不是普通目录（可能是符号链接）" % "/".join(parts))
            raise
        try:
            hyp_texts, hyp_sums = read_episode_dir(hyp_fd)
        finally:
            os.close(hyp_fd)
        out.update(status="scored", result=report(ref_texts, ref_sums, hyp_texts, hyp_sums, f["episodes"], f["full"]))
    except InputError as e:
        out.update(status="rejected", reason=str(e)[:300])
    except OSError as e:
        out.update(status="failed", reason="读文件出错：%s" % (e.strerror or type(e).__name__))
    except Exception as e:  # one request failing never stops the others; the type alone carries no text of either side
        out.update(status="failed", reason="打分出错：%s" % type(e).__name__)
    out["served_at"] = now_iso()
    return out


def is_request_name(name):
    """Whether `name` in requests/ is a request file: `<id>.json`, not hidden."""
    return name.endswith(".json") and not name.startswith(".")


def discard(req_fd, junk_fd, name):
    """Take `name` out of requests/ now: unlink a file or symlink, remove an empty directory, and move any other directory to the
    root-only junk/. The path unit fires while requests/ is not empty, so an entry left there would restart the service until
    systemd's start limit stops the path unit."""
    try:
        if stat.S_ISDIR(os.stat(name, dir_fd=req_fd, follow_symlinks=False).st_mode):
            try:
                os.rmdir(name, dir_fd=req_fd)
            except OSError:  # not empty; renaming moves it whole without reading anything inside it
                os.rename(name, "%d-%s" % (time.time_ns(), secrets.token_hex(4)), src_dir_fd=req_fd, dst_dir_fd=junk_fd)
        else:
            os.unlink(name, dir_fd=req_fd)
    except FileNotFoundError:
        return
    except OSError as e:
        log("NOT REMOVED", repr(name)[:120], type(e).__name__)


def clear_stale(inc_fd):
    """Remove files older than STALE_SECONDS from incoming/: temp files of a writer that died before renaming them."""
    for n in os.listdir(inc_fd):
        try:
            st = os.stat(n, dir_fd=inc_fd, follow_symlinks=False)
            if not stat.S_ISDIR(st.st_mode) and time.time() - st.st_mtime > STALE_SECONDS:
                os.unlink(n, dir_fd=inc_fd)
                log("STALE removed", repr(n)[:120])
        except OSError as e:  # gone or not removable; nothing watches incoming/, so the next run tries again
            del e


def serve(scores_per_day, limit=None):
    """Answer request files, oldest name first, until requests/ holds none or `limit` are answered, scoring each original at most
    `scores_per_day` times per UTC day. Any other entry in requests/ is discarded at once; stale temp files go from incoming/."""
    limit = SERVE_MAX_REQUESTS if limit is None else limit
    today = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    results = []
    top = open_tree(W, QUEUE_NAME)
    try:
        state = os.open(STATE, O_DIR)
        req_fd = done_fd = inc_fd = junk_fd = None
        try:
            req_fd = open_dir(top, "requests")
            done_fd = open_dir(top, "done")
            inc_fd = open_dir(top, "incoming")
            junk_fd = open_dir(top, "junk")
            clear_stale(inc_fd)
            used = load_quota(state, today)
            seen = set()
            while len(results) < limit:
                names = sorted(os.listdir(req_fd))
                for n in names:
                    if not is_request_name(n):
                        discard(req_fd, junk_fd, n)
                batch = [n for n in names if is_request_name(n) and n not in seen][:limit - len(results)]
                if not batch:
                    break
                for n in batch:
                    seen.add(n)
                    results.append(answer(req_fd, done_fd, junk_fd, state, n, used, scores_per_day, today))
        finally:
            for fd in (req_fd, done_fd, inc_fd, junk_fd, state):
                if fd is not None:
                    os.close(fd)
    finally:
        os.close(top)
    return results


def answer(req_fd, done_fd, junk_fd, state, n, used, scores_per_day, today):
    """Serve one request file, write its result and the day's count, and take the request out of requests/; returns the result."""
    res = serve_one(req_fd, n, used, scores_per_day)
    try:
        write_at(done_fd, res["id"] + ".json", (json.dumps(res, ensure_ascii=False, indent=1) + "\n").encode(), 0o644)
        if res.get("status") == "scored":
            used[res["shell"]] = used.get(res["shell"], 0) + 1
            write_at(state, "quota.json", json.dumps(dict(date=today, shells=used)).encode(), 0o600)
        append_at(state, "score-log.jsonl", dict(res, result=None, total=(res.get("result") or {}).get("total")))
    except (OSError, InputError) as e:  # this request's answer is lost; the Bot sees no result and asks again
        log("ERROR writing result", res["id"], type(e).__name__)
    discard(req_fd, junk_fd, n)
    log("SERVED", res["id"], res.get("shell", "-"), res["status"], ((res.get("result") or {}).get("total") or {}).get("line_rate", "-"))
    return res


# ---------------------------------------------------------------------------


def positive_int(text):
    """argparse type for a whole number of at least 1; anything else stops with a usage error."""
    try:
        n = int(text)
    except ValueError:
        n = 0
    if n < 1:
        raise argparse.ArgumentTypeError("要一个不小于 1 的整数：%r" % text)
    return n


def main(argv=None):
    ap = argparse.ArgumentParser(description="转写对原稿逐句对照打分（不调用模型）")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("score", "diff"):
        p = sub.add_parser(name)
        p.add_argument("original")
        p.add_argument("transcription")
        p.add_argument("--episodes")
        p.add_argument("--full", action="store_true")
        p.add_argument("--aliases")
        if name == "score":
            p.add_argument("--json", action="store_true")
        else:
            p.add_argument("--asr")
            p.add_argument("--out")
    p = sub.add_parser("request")
    p.add_argument("folder")
    p.add_argument("--shell", required=True)
    p.add_argument("--production", action="store_true")
    p.add_argument("--episodes")
    p.add_argument("--full", action="store_true")
    p.add_argument("--by")
    p.add_argument("--wait", type=float, default=0)
    p = sub.add_parser("status")
    p.add_argument("id")
    p = sub.add_parser("serve")
    p.add_argument("--scores-per-day", type=positive_int, default=SCORES_PER_DAY_DEFAULT)
    a = ap.parse_args(argv)
    try:
        if a.cmd in ("score", "diff"):
            ref_texts, ref_sums = read_side(a.original)
            hyp_texts, hyp_sums = read_side(a.transcription)
            eps = parse_episodes(a.episodes) if a.episodes else None
            aliases = load_aliases(a.aliases)
            if a.cmd == "score":
                res = report(ref_texts, ref_sums, hyp_texts, hyp_sums, eps, a.full, aliases)
                if a.json:
                    print(json.dumps(res, ensure_ascii=False, indent=1))
                else:
                    print_report(res)
                return 0
            md = diff_markdown(ref_texts, hyp_texts, eps, a.full, aliases, a.asr)
            if a.out:
                with open(a.out, "w", encoding="utf-8") as f:
                    f.write(md)
                print("写好了：%s" % a.out)
            else:
                sys.stdout.write(md)
            return 0
        if a.cmd == "request":
            body = dict(shell=a.shell, folder=a.folder, source="production" if a.production else "library", full=a.full)
            body.update({k: v for k, v in (("episodes", a.episodes), ("by", a.by)) if v})
            fields(body)
            rid = submit(body)
            print("已排队：%s（查结果：transcript_score.py status %s）" % (rid, rid))
            deadline = time.time() + max(0.0, a.wait)
            while a.wait and time.time() < deadline:
                res = load_json(done_path(rid))
                if isinstance(res, dict):
                    return print_done(res)
                time.sleep(POLL_SECONDS)
            return 3 if a.wait else 0
        if a.cmd == "status":
            return status(a.id)
        if os.geteuid() != 0:
            raise InputError("serve 只能由 root 运行")
        serve(a.scores_per_day)
        return 0
    except (InputError, OSError) as e:
        print("停：%s" % e, file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
