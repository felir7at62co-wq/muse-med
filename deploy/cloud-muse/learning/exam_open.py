#!/usr/bin/env python3
"""Open a transcription exam once it has been taken: settle its result, check it a last time, have the console open it, and put
the original, Muse's passes and their comparison where Bots learn from them.

The owner's rule (12-04): each exam drama is examined once and then opened, and nobody clicks to open it. This runs as root
every 15 minutes (muse-exam-open.timer). Each exam's progress is kept in /var/lib/muse-exam/opened.json, which only root can
read, and every step runs once, so a run continues where the last one stopped.

  exam_open.py [--scores-per-exam N] [--settle-days N]

For each exam sheet exam_ops wrote (`slips` in its state.json), named by its question id: 转写-<date> for the weekly drama
from schedule.json, or the `number` (转写-<YYYYMMDD>-<n>) of a 考务 proposal, whose drama, episodes and planned passes are in
/var/lib/muse-exam/proposals/<number>.json:
1. Result. The exam's result is the first `--scores-per-exam` (default 4) scores the score service gave that 剧壳 after the
   sheet, or as many as a proposal plans passes, for folders named the way the sheet says
   (`<剧名>-<红果编号>-考<YYYYMMDD>-第<N>遍`). It settles when that many are scored or `--settle-days` (default 7) days after
   the sheet; later scores are practice and are not the exam's result.
2. Last check. Three checks run: the knowledge-base check for the exam's console entry over every commit, the console's
   exam-audit over the exam's window, and exam_ops's touch check since the draw day (for a proposal, the day root took it). A
   hit voids the result (neither a win nor a loss), and the drama opens anyway. The reports stay under
   /var/lib/muse-exam/open/ and kb-check/.
3. Open. The console's exam-open.mjs marks the entry opened and rewrites the gateway's exam file, run as the console
   database's owner with actor root:exam_ops. Until the console has that command the exam waits at this step; an entry an
   administrator removed counts as opened.
4. Into the knowledge base, the one place post-exam material lives (主脑 12-04, layout by the knowledge-base line):
   知识库/考后/<question id>-<剧名>/ gets 索引.md, the whole original in pages of ten episodes (原稿/第001-010集.md, ...; the
   剧壳 import, the same text the scorer used), and for each held pass 第N遍/稿.md and 第N遍/对照.md (transcript_score diff with
   ASR hints). Every page carries the frontmatter the console lists and links it by (title, summary, updated, privacy, dramas,
   shells, works, and scripts: the library scripts of the entry's family); a page over the console's 256 KB limit is cut at
   episode headings. git commits the folder as the knowledge base's owner with author exam_ops; 复盘.md and the 剧目/ page are
   the learning Bots' to write. The held passes stay where they are as the record, and 转写监督/考后待写.md gets one line for
   the Bots who write the review.

A 学习 entry opens in the console when Muse hands in a final script of its drama or a person marks it handed in, which
exam-open.mjs --list reports as the entry's `open`. Once it is open, 知识库/考后/学习-<剧名>/ gets 索引.md and, in pages of ten
episodes, the original (原稿/), the whole version that opened it (稿/, the library version the console names) and their
comparison (对照/, with time hints when 转写生产/<剧名>-<红果编号>/transcript/raw holds ASR); 主脑 12-04. An entry a person
marked has no version, so it gets the original and the index only. 复盘.md is the 视频转写主编's (learning-set-review).

Before the console has opened an entry, nothing is written where Bots can read and nothing names the drama. Every path below the
Bot-owned /var/lib/muse-cloud is opened without following a symlink. Exit status: 0 when every exam and 学习 entry has gone as
far as it can, 1 when a step failed (the next run tries it again), 2 on a usage error.
"""
import argparse, datetime, fcntl, importlib.util, json, os, re, sqlite3, stat, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
HOME = "/var/lib/muse-exam"
SCORE_LOG = "/var/lib/muse-learning-score/score-log.jsonl"
CONSOLE_DB = "/var/lib/muse-console/state/state.sqlite"
# The console's MUSE_CONSOLE_EXPORT_DB (the spend table's other drama names) and MUSE_CONSOLE_EXAM_FILE (the gateway's copy).
EXPORT_DB = "/var/lib/muse-console/export/export.sqlite"
EXAM_FILE = "/var/lib/muse-console/access/exams.json"
ORIGINALS = "/var/lib/muse-shell-import"
WORKSPACE_PARENT, WORKSPACE_NAME = "/var/lib/muse-cloud", "workspace"
NODE = "/opt/muse/runtime/node/bin/node"
CONSOLE = "/opt/muse/console/current"
SESSIONS = "/var/lib/muse-cloud/home/sessions"
BOTS = "/var/lib/muse-cloud/home/bot/state.json"
EXAM_OPS = "/opt/muse/exam-ops/exam_ops.py"
ACTOR = "root:exam_ops"
AUTHOR_NAME, AUTHOR_EMAIL = "exam_ops", "exam_ops@muse.invalid"
SCORES_PER_EXAM_DEFAULT = 4
SETTLE_DAYS_DEFAULT = 7
# The console does not show a knowledge-base page over 256 KB; longer pages are cut at episode headings below this.
PAGE_BYTES = 240_000
# The console reads at most 50 values of a frontmatter list such as `scripts` (REFS_MAX in knowledge-pages.mjs).
REFS_MAX = 50
TZ = datetime.timezone(datetime.timedelta(hours=8))
O_DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ts = load_module("transcript_score", os.path.join(HERE, "transcript_score.py"))
kc = load_module("kb_exam_check", os.path.join(HERE, "kb_exam_check.py"))


class Stop(Exception):
    """A step that cannot go on; the exam stays where it is and the next run tries again."""


def parse_time(text):
    return datetime.datetime.fromisoformat(text)


def iso(at):
    return at.astimezone(TZ).isoformat(timespec="seconds")


def console_entry(shell):
    """(entry id, opened, hold) of the console's 考题 entry that holds 剧壳 `shell`; None when there is none."""
    try:
        db = sqlite3.connect("file:%s?mode=ro" % CONSOLE_DB, uri=True)
        try:
            rows = db.execute("SELECT id, hold_json, opened_at FROM exam_dramas WHERE category='exam' ORDER BY id").fetchall()
        finally:
            db.close()
    except sqlite3.Error as e:
        raise Stop("读不了管理台的考试名单：%s" % e)
    for entry_id, hold, opened_at in rows:
        marks = json.loads(hold)
        if shell in {str(s) for s in marks.get("shells", [])}:
            return entry_id, opened_at is not None, marks
    return None


def entry_hold(entry):
    """What console entry `entry` holds ({shells, names, works}), or None when the entry is gone."""
    try:
        db = sqlite3.connect("file:%s?mode=ro" % CONSOLE_DB, uri=True)
        try:
            row = db.execute("SELECT hold_json FROM exam_dramas WHERE id=?", (entry,)).fetchone()
        finally:
            db.close()
    except sqlite3.Error as e:
        raise Stop("读不了管理台的考试名单：%s" % e)
    return None if row is None else json.loads(row[0])


def run_exam_open(*args):
    """Run the console's exam-open.mjs as the state database's owner with the export database; the finished process, or None
    while the console has no such command."""
    script = os.path.join(CONSOLE, "exam-open.mjs")
    if not os.path.exists(script):
        return None
    st = os.stat(CONSOLE_DB)
    kw = dict(user=st.st_uid, group=st.st_gid, extra_groups=[]) if os.geteuid() == 0 else {}
    try:
        return subprocess.run([NODE, script, "--db", CONSOLE_DB, "--records", EXPORT_DB, *args], capture_output=True, text=True,
                              timeout=300, **kw)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise Stop("exam-open 跑不了：%s" % type(e).__name__)


def console_list():
    """{entry id: row} from `exam-open.mjs --list`: category, how the entry is open (`open`) and its family's library scripts
    (`scriptIds`), never names; None while the console has no such command."""
    res = run_exam_open("--list")
    if res is None:
        return None
    if res.returncode:
        raise Stop("exam-open --list 出错（%d）：%s" % (res.returncode, res.stderr.strip()[-300:]))
    try:
        return {int(row["id"]): row for row in json.loads(res.stdout)["entries"]}
    except (ValueError, KeyError, TypeError):
        raise Stop("exam-open --list 的输出读不懂")


def family_scripts(rows, entry):
    """The library script ids of `entry`'s family from a --list result, at most REFS_MAX; empty when the list does not say."""
    ids = (rows or {}).get(entry, {}).get("scriptIds")
    if not isinstance(ids, list):
        return []
    return sorted({i for i in ids if isinstance(i, int) and not isinstance(i, bool)})[:REFS_MAX]


def drama_names(drama, fallback):
    """The drama's names for the `dramas` frontmatter: its 红果 title and its 剧壳 title when they differ."""
    names = []
    for name in (drama.get("hongguoTitle"), drama.get("title")):
        if isinstance(name, str) and name and name not in names:
            names.append(name)
    return names or [fallback]


def exam_drama(slip, sched, state):
    """What a slip examines: title, 红果 id and names, how many scores make its result (None: --scores-per-exam) and the first
    day of its touch check. A weekly slip's drama is in schedule.json; a slip from a 考务 proposal carries `number` and its
    drama is in proposals/<number>.json."""
    number = slip.get("number")
    if number:
        try:
            with open(os.path.join(HOME, "proposals", number + ".json"), encoding="utf-8") as f:
                saved = json.load(f)
            q = saved["proposal"]
            titles = [t for t in q["titles"] if isinstance(t, str) and t]
            taken = next((x.get("at") for x in state.get("proposals", []) if x.get("number") == number), None) or saved["received_at"]
            return dict(hongguoTitle=titles[0], hongguo=str(q["hongguo"][0]), names=titles, perExam=int(q["passes"]),
                        since=str(taken)[:10])
        except (OSError, ValueError, KeyError, TypeError, IndexError) as e:
            raise Stop("读不了提案 %s（%s）" % (number, type(e).__name__))
    drama = sched.get("dramas", {}).get(str(slip["shell"]))
    if drama is None or "drawDay" not in sched:
        raise Stop("排期里没有剧壳-%s 或抽签日" % slip["shell"])
    return dict(hongguoTitle=drama["hongguoTitle"], hongguo=str(drama["hongguo"]), names=drama_names(drama, drama["hongguoTitle"]),
                perExam=None, since=sched["drawDay"])


def pass_pattern(drama, sheet):
    return re.compile(r"^[^/\0]+-%s-考%s-第(\d+)遍$" % (re.escape(str(drama["hongguo"])), sheet.replace("-", "")))


def exam_scores(shell, since, pattern):
    """Scores the service gave `shell` after `since` for folders matching `pattern`, oldest first, numbers only."""
    rows = []
    try:
        f = open(SCORE_LOG, encoding="utf-8")
    except FileNotFoundError:
        return rows  # FileNotFoundError: the score service has not scored anything yet
    with f:
        for line in f:
            try:
                row = json.loads(line)
                at = parse_time(row["served_at"])
            except (ValueError, KeyError, TypeError):
                continue  # a line cut short by a crash of the score service; the next line is whole again
            folder = row.get("folder")
            if (row.get("shell") == shell and row.get("status") == "scored" and row.get("source") == "production"
                    and isinstance(folder, str) and pattern.match(folder) and at >= since):
                rows.append((at, dict(id=row.get("id"), folder=folder, by=row.get("by"), served_at=row["served_at"],
                                      total=row.get("total"))))
    return [r for _, r in sorted(rows, key=lambda x: x[0])]


def settle(rec, drama, now, per_exam, settle_days):
    """Fix the exam's result once enough passes are scored or the time is up; returns whether it is settled."""
    since = parse_time(rec["sheetAt"])
    scored = exam_scores(rec["shell"], since, pass_pattern(drama, rec["sheet"]))
    if len(scored) < per_exam and now < since + datetime.timedelta(days=settle_days):
        print("%s：打了 %d 遍分，等满 %d 遍或到 %s" % (rec["key"], len(scored), per_exam,
                                                 iso(since + datetime.timedelta(days=settle_days))))
        return False
    by = "打满 %d 遍分" % per_exam if len(scored) >= per_exam else "考试单后满 %d 天（打了 %d 遍分）" % (settle_days, len(scored))
    rec.update(scores=scored[:per_exam], practice=len(scored[per_exam:]), settledAt=iso(now), settledBy=by, stage="settled")
    return True


def run_audit(entry, start, end):
    """The console's exam-audit report (JSON) for one entry over [start, end]."""
    cmd = [NODE, os.path.join(CONSOLE, "exam-audit.mjs"), "--db", CONSOLE_DB, "--sessions", SESSIONS, "--bots", BOTS,
           "--from", str(int(start.timestamp() * 1000)), "--to", str(int(end.timestamp() * 1000)), "--entry", str(entry), "--json"]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=1200)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise Stop("exam-audit 跑不了：%s" % type(e).__name__)
    if res.returncode:
        raise Stop("exam-audit 出错：%s" % res.stderr.strip()[-300:])
    try:
        return json.loads(res.stdout)
    except ValueError:
        raise Stop("exam-audit 的输出不是 JSON")


def touch_check(shell, draw_day):
    """Why exam_ops's touch check says `shell` was touched since the draw day; empty when it was not."""
    if not os.path.exists(EXAM_OPS):
        raise Stop("没装 exam_ops（%s），开考前核查做不了" % EXAM_OPS)
    ops = load_module("exam_ops_installed", EXAM_OPS)
    try:
        return ops.touches(ops.run_check(datetime.date.fromisoformat(draw_day)), shell)
    except ops.Stop as e:
        raise Stop("开考前核查：%s" % e)


def last_check(rec, sched, now):
    """Run the three checks and record the verdict: 有效, 作废 with reasons, or 没查全 when the console no longer lists the exam."""
    found = console_entry(rec["shell"])
    if found is None:
        rec.update(entry=None, verdict="没查全", reasons=["管理台已经没有这条考题，最后一查做不了"], suspect=0)
        return
    entry = found[0]
    rec["works"] = sorted(str(w) for w in found[2].get("works", []))
    reasons = []
    exams = kc.load_exams(CONSOLE_DB, [entry])
    files, diffs, hits = kc.check(exams, os.path.join(WORKSPACE_PARENT, WORKSPACE_NAME, "知识库"), ORIGINALS, None, True)
    line = kc.summary(now.date().isoformat(), files, diffs, hits, "开放前最后一查 %s" % rec["key"])
    kc.write_log(os.path.join(HOME, "kb-check"), now.date().isoformat(), line, hits, exams)
    if hits:
        reasons.append("知识库命中 %d 处" % len({h[0] for h in hits}))
    report = run_audit(entry, parse_time(rec["sheetAt"]), now)
    os.makedirs(os.path.join(HOME, "open"), mode=0o700, exist_ok=True)
    with open(os.open(os.path.join(HOME, "open", rec["key"] + "-audit.json"), os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW,
                      0o600), "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False)
    bots = report.get("bots", [])
    certain = [b for b in bots if not b.get("grader") and b.get("verdict") == "certain" and entry in b.get("void", [])]
    leaks = [b for b in bots if b.get("grader") and b.get("verdict") == "leak"]
    if certain:
        reasons.append("工具记录有确定作弊（%d 个 Bot）" % len(certain))
    if leaks:
        reasons.append("阅卷泄题（%d 个）" % len(leaks))
    touched = touch_check(rec["shell"], rec["drama"]["since"])
    if touched:
        reasons.append("被碰过：" + "、".join(touched))
    rec.update(entry=entry, verdict="作废" if reasons else "有效", reasons=reasons,
               suspect=sum(1 for b in bots if not b.get("grader") and b.get("verdict") == "suspect"))


def open_entry(rec):
    """Have the console open the exam; returns False while the console has no way to do it yet."""
    found = console_entry(rec["shell"])
    if found is None or found[1]:
        return True
    res = run_exam_open("--exam-file", EXAM_FILE, "--entry", str(found[0]), "--actor", ACTOR)
    if res is None:
        rec["waiting"] = "等管理台能开放考题（还没有 %s）" % os.path.join(CONSOLE, "exam-open.mjs")
        print("%s：%s" % (rec["key"], rec["waiting"]))
        return False
    if res.returncode == 1 and "exam-open: not on the list:" in res.stderr:
        rec.pop("waiting", None)
        return True  # an administrator removed the entry after it was read above; a removed entry counts as opened
    if res.returncode:
        # Exit 1 after opened_at was written (the exam file failed) reads as already opened on the next run.
        raise Stop("exam-open 出错（%d）：%s" % (res.returncode, res.stderr.strip()[-300:]))
    again = console_entry(rec["shell"])
    if again is not None and not again[1]:
        raise Stop("exam-open 跑完了，管理台的 #%d 还是没开放" % found[0])
    rec.pop("waiting", None)
    return True


def workspace_dir(*names):
    """A descriptor of <workspace>/<names...>; every component below the workspace parent is opened without following a symlink."""
    fd = os.open(WORKSPACE_PARENT, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    for name in (WORKSPACE_NAME, *names):
        try:
            nfd = ts.open_dir(fd, name)
        finally:
            os.close(fd)
        fd = nfd
    return fd


def ensure_dir(parent_fd, name):
    """A descriptor of directory `name` under `parent_fd`, made with the parent's owner when it is missing; never a symlink."""
    try:
        os.mkdir(name, 0o750, dir_fd=parent_fd)
        made = True
    except FileExistsError:
        made = False  # FileExistsError: an earlier run or a Bot made it; it is opened without following a symlink below
    fd = ts.open_dir(parent_fd, name)
    if made:
        st = os.fstat(parent_fd)
        os.fchown(fd, st.st_uid, st.st_gid)
    return fd


def write_owned(dir_fd, name, text, mode=0o644):
    """Write `name` under `dir_fd` through a temp file and a rename, owned like the directory."""
    ts.write_at(dir_fd, name, text.encode("utf-8"), mode)
    st = os.fstat(dir_fd)
    os.chown(name, st.st_uid, st.st_gid, dir_fd=dir_fd, follow_symlinks=False)


def append_owned(dir_fd, name, line):
    """Append one line to `name` under `dir_fd`; a symlink there is replaced, never followed."""
    try:
        old = ts.read_small(dir_fd, name, 4 << 20).decode("utf-8", "replace")
    except FileNotFoundError:
        old = ""  # FileNotFoundError: the first line of a new file
    except ts.InputError:
        old = ""  # a symlink or other non-regular file planted there; the rename in write_owned replaces it
    write_owned(dir_fd, name, old + line)


def exists_in(dir_fd, name):
    try:
        os.stat(name, dir_fd=dir_fd, follow_symlinks=False)
        return True
    except FileNotFoundError:
        return False


def find_held(pattern):
    """[(day, folder, pass number)] of the held folders matching `pattern`; held/ is root-only, so its names are trusted."""
    root = os.path.join(HOME, "held")
    out = []
    if not os.path.isdir(root):
        return out
    for day in sorted(os.listdir(root)):
        dpath = os.path.join(root, day)
        if os.path.islink(dpath) or not os.path.isdir(dpath):
            continue
        for name in sorted(os.listdir(dpath)):
            m = pattern.match(name)
            path = os.path.join(dpath, name)
            if m and not os.path.islink(path) and os.path.isdir(path):
                out.append((day, name, int(m.group(1))))
    numbers = [n for _, _, n in out]
    if len(numbers) != len(set(numbers)):
        raise Stop("暂存处有两个同一遍的文件夹，请人看一眼")
    return out


def as_text(texts):
    return "\n\n".join("## 第%d集\n\n%s" % (ep, texts[ep].strip()) for ep in sorted(texts)) + "\n"


def read_pass(day, folder):
    """(episode texts, comparison markdown) of one held pass, or (None, reason) when its episodes cannot be read."""
    base = os.path.join(HOME, "held", day, folder)
    fd = ts.open_tree(os.path.join(HOME, "held", day), folder)
    try:
        try:
            efd = ts.open_dir(fd, "episodes")
            try:
                texts, _ = ts.read_episode_dir(efd)
            finally:
                os.close(efd)
        except (OSError, ts.InputError) as e:
            return None, "读不了这一遍的 episodes：%s" % (e if isinstance(e, ts.InputError) else type(e).__name__)
        return texts, base
    finally:
        os.close(fd)


def asr_dir(base):
    """transcript/raw under a held pass when both are real directories, else None."""
    raw = os.path.join(base, "transcript", "raw")
    try:
        if all(stat.S_ISDIR(os.lstat(p).st_mode) for p in (os.path.dirname(raw), raw)):
            return raw
    except FileNotFoundError:
        pass  # FileNotFoundError: this pass kept no ASR; the comparison goes without time hints
    return None


def fmt(v):
    return "—" if v is None else "%.1f%%" % v


def page(meta, title, summary, now, body):
    """A knowledge-base page: the frontmatter the console needs to list it and link it to records, then the body."""
    head = ["---", "title: %s" % json.dumps(title, ensure_ascii=False), "summary: %s" % json.dumps(summary, ensure_ascii=False),
            "updated: %s" % now.date().isoformat(), "privacy: company", "dramas: %s" % json.dumps(meta["dramas"], ensure_ascii=False),
            "shells: %s" % json.dumps(meta["shells"])]
    for field in ("works", "scripts"):
        if meta.get(field):
            head.append("%s: %s" % (field, json.dumps(meta[field])))
    return "\n".join(head + ["---", "", body.rstrip("\n"), ""])


def ten_name(first, last):
    return "第%03d-%03d集.md" % (first, last)


def in_tens(texts, last):
    """{page name: {episode: text}} in pages of ten episodes (第001-010集.md, ...); the page holding `last` ends at it."""
    out = {}
    for ep in sorted(texts):
        block = (ep - 1) // 10 * 10
        out.setdefault(ten_name(block + 1, min(block + 10, last)), {})[ep] = texts[ep]
    return out


def sections_in_tens(text, last):
    """`text`, a header and then `## 第N集` sections, as {page name: header + sections} in the pages `in_tens` names."""
    pieces = re.split(r"(?m)^(?=## 第\d+集\s*$)", text)
    out = {}
    for s in pieces[1:]:
        ep = int(re.match(r"## 第(\d+)集", s).group(1))
        block = (ep - 1) // 10 * 10
        name = ten_name(block + 1, min(block + 10, last))
        out[name] = out.get(name, pieces[0]) + s
    return out


def ten_pages(folder, meta, title, summary, now, parts):
    """{<folder>/<page>: page} for {page name: body}; a body over the page limit is cut further at episode headings."""
    tree = {}
    for name, body in parts.items():
        for pname, ptext in pages_of(name[:-3], body).items():
            tree["%s/%s" % (folder, pname)] = page(meta, "%s %s" % (title, pname[:-3]), summary, now, ptext)
    return tree


def links(folder, tree):
    return "、".join("[%s](%s)" % (rel.split("/", 1)[1][:-3], rel) for rel in sorted(tree) if rel.startswith(folder + "/"))


def split_sections(text, limit):
    """`text` cut at its `## 第N集` headings into parts of at most `limit` bytes where it can be: [(first, last, part)]."""
    pieces = re.split(r"(?m)^(?=## 第\d+集\s*$)", text)
    head, sections = pieces[0], [s for s in pieces[1:] if s]
    if len(text.encode("utf-8")) <= limit or not sections:
        return [(None, None, text)]
    parts, cur, first = [], head, None
    for s in sections:
        ep = int(re.match(r"## 第(\d+)集", s).group(1))
        if first is not None and len((cur + s).encode("utf-8")) > limit:
            parts.append((first, last, cur))
            cur, first = head, None
        cur += s
        first = ep if first is None else first
        last = ep
    parts.append((first, last, cur))
    return parts


def pages_of(stem, text):
    """{file name: text} for one page, or for several pages named `<stem>-第a-b集.md` when it is over the console's page limit."""
    parts = split_sections(text, PAGE_BYTES)
    if len(parts) == 1:
        return {stem + ".md": parts[0][2]}
    return {"%s-第%d-%d集.md" % (stem, a, b): part for a, b, part in parts}


def index_page(rec, title, passes, ref_eps, now):
    scores = {s["folder"]: s for s in rec["scores"]}
    done = "；".join(rec["reasons"]) if rec["reasons"] else "没有命中"
    lines = ["# %s《%s》考后材料" % (rec["key"], title), "",
             "- 考了什么：转写，考第 1 到第 %d 集；考试单 %s。" % (rec.get("examEpisodes") or 0, rec["sheetAt"]),
             "- 哪天开的、因为什么：%s 开放，因为%s。" % (now.date().isoformat(), rec.get("settledBy", "成绩已定")),
             "- 最后一查：%s；结果%s%s。" % (done, rec["verdict"], "，这次成绩不算赢也不算输" if rec["verdict"] != "有效" else ""),
             "- 成绩只认考试单之后最早打的 %d 次分；之后的 %d 次是练习，不算。" % (len(rec["scores"]), rec.get("practice", 0)),
             "- 成绩单：[转写成绩单](../../成绩单/%s.md)；剧目页：[%s](../../剧目/%s.md)。" % (rec["key"], title, title),
             "- 管理台剧本库：%s。" % ("、".join("#%d" % i for i in rec["scripts"]) if rec.get("scripts") else "剧壳-%s" % rec["shell"]),
             "- 原稿（整部 %d 集，剧壳导入的那一份，和打分用的是同一份）：%s。" % (len(ref_eps), "、".join(
                 "[%s](原稿/%s)" % (n[:-3], n) for n in rec.get("originalPages", []))),
             "- 复盘.md 由学习的 Bot 写；root 只写这个文件夹里的其余页。", "", "各遍的页："]
    for p in passes:
        pages = "、".join("[%s](第%d遍/%s)" % (n[:-3], p["n"], n) for n in p.get("pages", []))
        lines.append("- 第%d遍：%s" % (p["n"], pages or p.get("note", "")))
    lines += ["", "遍 | 谁交的 | 打分时间 | 台词对上率 | 说话人正确率 | 认人正确率 | 对上 | 有出入 | 缺 | 多",
              "---|---|---|---:|---:|---:|---:|---:|---:|---:"]
    for p in passes:
        s = scores.get(p["folder"])
        t = (s or {}).get("total") or {}
        lines.append(" | ".join(["第%d遍" % p["n"], (s or {}).get("by") or "—", (s or {}).get("served_at") or "不算成绩",
                                 fmt(t.get("line_rate")), fmt(t.get("speaker_rate")), fmt(t.get("person_rate")),
                                 *(str(t.get(k, "—")) for k in ("same", "differ", "missing", "extra"))]))
    return "\n".join(lines) + "\n"


def git_commit(rel, message):
    """Commit `rel` in the knowledge base as its owner with author exam_ops; a knowledge base without git is left uncommitted."""
    kb = os.path.join(WORKSPACE_PARENT, WORKSPACE_NAME, "知识库")
    if not os.path.isdir(os.path.join(kb, ".git")):
        return False
    st = os.stat(kb)
    env = dict(PATH="/usr/bin:/bin", GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, LC_ALL="C.UTF-8", HOME="/nonexistent",
               GIT_AUTHOR_NAME=AUTHOR_NAME, GIT_AUTHOR_EMAIL=AUTHOR_EMAIL, GIT_COMMITTER_NAME=AUTHOR_NAME,
               GIT_COMMITTER_EMAIL=AUTHOR_EMAIL)
    kw = dict(user=st.st_uid, group=st.st_gid, extra_groups=[]) if os.geteuid() == 0 else {}
    base = ["git", "-C", kb, "-c", "core.fsmonitor=", "-c", "core.quotepath=false"]

    def git(*args):
        try:
            return subprocess.run(base + list(args), capture_output=True, text=True, env=env, timeout=300, **kw)
        except (OSError, subprocess.TimeoutExpired) as e:
            raise Stop("git 跑不了：%s" % type(e).__name__)
    if git("add", "--", rel).returncode:
        raise Stop("git add 失败")
    if git("diff", "--cached", "--quiet", "--", rel).returncode == 0:
        return True
    res = git("commit", "-q", "-m", message, "--", rel)
    if res.returncode:
        raise Stop("git commit 失败：%s" % (res.stderr or res.stdout).strip()[-300:])
    return True


def write_tree(parent_fd, tree):
    """Write {relative path: text} under `parent_fd`, making each folder without following a symlink."""
    for rel, text in tree.items():
        *dirs, name = rel.split("/")
        fds = [parent_fd]
        try:
            for d in dirs:
                fds.append(ensure_dir(fds[-1], d))
            write_owned(fds[-1], name, text)
        finally:
            for fd in fds[1:]:
                os.close(fd)


def release(rec, sched, now):
    """Write 知识库/考后/<question id>-<drama>/ and the review note; returns whether done. The held passes stay as the record."""
    drama = rec["drama"]
    title = drama["hongguoTitle"].replace("/", "／")
    held = find_held(pass_pattern(drama, rec["sheet"]))
    waiting = [s["folder"] for s in rec["scores"] if s["folder"] not in {f for _, f, _ in held}]
    if waiting:
        try:
            fd = workspace_dir("转写生产")
        except FileNotFoundError:
            fd = None  # FileNotFoundError: no 转写生产/ at all, so nothing is still waiting there
        if fd is not None:
            try:
                in_production = [f for f in waiting if exists_in(fd, f)]
            finally:
                os.close(fd)
            if in_production:
                print("%s：%d 遍还在 转写生产/，等 exam_ops 挪进暂存处" % (rec["key"], len(in_production)))
                return False
    ref_fd = ts.open_tree(ORIGINALS, "剧壳-" + rec["shell"])
    try:
        ref_texts, _ = ts.read_episode_dir(ref_fd)
    finally:
        os.close(ref_fd)
    rec["scripts"] = family_scripts(console_list() if rec.get("entry") is not None else None, rec.get("entry"))
    meta = dict(dramas=drama["names"], shells=[rec["shell"]], works=rec.get("works") or ["hongguo:%s" % drama["hongguo"]],
                scripts=rec["scripts"])
    tree, passes = {}, []
    for name, eps in in_tens(ref_texts, max(ref_texts)).items():
        tree["原稿/" + name] = page(meta, "%s 原稿 %s" % (title, name[:-3]), "剧壳-%s 原稿（剧壳导入）的%s" % (rec["shell"], name[:-3]),
                                   now, "# %s 原稿 %s\n\n%s" % (title, name[:-3], as_text(eps)))
    rec["originalPages"] = sorted(n.split("/", 1)[1] for n in tree)
    for day, folder, n in held:
        texts, base = read_pass(day, folder)
        p = dict(n=n, folder=folder)
        if texts is None:
            p["note"] = base
        else:
            rec["examEpisodes"] = max(rec.get("examEpisodes") or 0, max(texts))
            parts = {}
            for stem, kind, text in (("稿", "Muse 第%d遍的稿" % n, as_text(texts)),
                                     ("对照", "第%d遍和原稿的逐句对照" % n, ts.diff_markdown(ref_texts, texts, asr_dir=asr_dir(base)))):
                for name, part in pages_of(stem, text).items():
                    parts[name] = page(meta, "%s %s %s" % (rec["key"], title, kind), "%s：%s" % (rec["key"], kind), now, part)
            p["pages"] = sorted(parts)
            tree.update({"第%d遍/%s" % (n, name): text for name, text in parts.items()})
        passes.append(p)
    rec["passes"] = passes
    tree["索引.md"] = page(meta, "%s《%s》考后材料" % (rec["key"], title),
                         "转写考试开放后的原稿、Muse 各遍的稿和逐句对照；结果%s" % rec["verdict"], now,
                         index_page(rec, title, passes, ref_texts, now))
    kb_name = "%s-%s" % (rec["key"], title)
    rec["kbCommitted"] = write_kb_folder(kb_name, tree, "考后：%s《%s》开放（%s）" % (rec["key"], title, rec["verdict"]))
    note_review("- %s %s《%s》已开放（%s）：知识库/考后/%s/。学习的 Bot 写 复盘.md 和剧目页「考过」一节；技术管理把成绩单那一页补上"
                "剧名和链接。\n" % (now.date().isoformat(), rec["key"], title, rec["verdict"], kb_name))
    rec["kbDir"] = "知识库/考后/" + kb_name
    return True


def write_kb_folder(kb_name, tree, message):
    """Write {relative path: page} into 知识库/考后/<kb_name>/ and commit it; returns whether git committed it."""
    kb_fd = workspace_dir("知识库")
    try:
        top = ensure_dir(kb_fd, "考后")
        try:
            d = ensure_dir(top, kb_name)
            try:
                write_tree(d, tree)
            finally:
                os.close(d)
        finally:
            os.close(top)
    finally:
        os.close(kb_fd)
    return git_commit("考后/" + kb_name, message)


def note_review(line):
    """Append one line to 转写监督/考后待写.md for the Bots who write the review."""
    ws = workspace_dir()
    try:
        sup = ensure_dir(ws, "转写监督")
        try:
            append_owned(sup, "考后待写.md", line)
        finally:
            os.close(sup)
    finally:
        os.close(ws)


def library_version(script, version):
    """{episode order: text} of one version of a library script, read from the console database without changing it."""
    try:
        db = sqlite3.connect("file:%s?mode=ro" % CONSOLE_DB, uri=True)
        try:
            row = db.execute("SELECT episodes_json FROM script_versions WHERE script_id=? AND number=?", (script, version)).fetchone()
        finally:
            db.close()
    except sqlite3.Error as e:
        raise Stop("读不了管理台剧本库：%s" % e)
    if row is None:
        raise Stop("管理台剧本库没有 #%s 第 %s 版" % (script, version))
    try:
        texts = {int(e["order"]): e["content"] for e in json.loads(row[0]) if isinstance(e["content"], str)}
    except (ValueError, KeyError, TypeError):
        raise Stop("管理台剧本库 #%s 第 %s 版的正文读不懂" % (script, version))
    if not texts:
        raise Stop("管理台剧本库 #%s 第 %s 版没有正文" % (script, version))
    return texts


def production_asr(hongguo):
    """A descriptor of 转写生产/<剧名>-<红果编号>/transcript/raw, every component opened without following a symlink; None unless
    exactly one folder ends in the 红果 id and it has that directory."""
    if not hongguo:
        return None
    try:
        fd = workspace_dir("转写生产")
    except (OSError, ts.InputError):
        return None  # no 转写生产/, or a symlink in its place: the comparison goes without time hints
    try:
        names = [n for n in os.listdir(fd) if n.endswith("-%s" % hongguo)]
        if len(names) != 1:
            return None
        cur = os.dup(fd)
        for name in (names[0], "transcript", "raw"):
            try:
                nfd = ts.open_dir(cur, name)
            except (OSError, ts.InputError):
                return None  # missing, not a directory, or a symlink a Bot planted: no time hints
            finally:
                os.close(cur)
            cur = nfd
        return cur
    finally:
        os.close(fd)


def opened_because(opened):
    """Why the console says a 学习 entry is open, in words."""
    if opened.get("by") == "hand-in":
        return "Muse 交了定稿：管理台剧本库 #%s 第 %s 版" % (opened.get("script"), opened.get("version"))
    at = opened.get("at")
    when = iso(datetime.datetime.fromtimestamp(at / 1000, TZ)) if isinstance(at, (int, float)) else "时间没记"
    return "%s 在管理台标了交卷（%s）" % (opened.get("by") or "有人", when)


def release_learning(rec, sched, now):
    """Write 知识库/考后/学习-<drama>/ for a 学习 entry the console opened; the whole version that opened it, the original and their
    comparison, each in pages of ten episodes."""
    shells = rec["shells"]
    dramas = sched.get("dramas", {})
    shell = next((s for s in shells if s in dramas), shells[0] if shells else None)
    drama = dramas.get(shell) or {}
    title = (drama.get("hongguoTitle") or drama.get("title") or (rec.get("names") or ["条目%d" % rec["entry"]])[0]).replace("/", "／")
    ref_texts = ref_sums = None
    if shell is not None:
        try:
            ref_fd = ts.open_tree(ORIGINALS, "剧壳-" + shell)
        except FileNotFoundError:
            ref_fd = None  # FileNotFoundError: no 剧壳 import for this drama; the index says there is no original
        if ref_fd is not None:
            try:
                ref_texts, ref_sums = ts.read_episode_dir(ref_fd)
            finally:
                os.close(ref_fd)
    opened = rec["open"]
    texts = library_version(opened["script"], opened["version"]) if opened.get("by") == "hand-in" else None
    last = max([*(ref_texts or {}), *(texts or {})] or [0])
    meta = dict(dramas=drama_names(drama, title), shells=shells, works=rec["works"], scripts=rec["scripts"])
    tree, total = {}, None
    if ref_texts:
        tree.update(ten_pages("原稿", meta, "%s 原稿" % title, "%s 的原稿（剧壳导入）" % title, now,
                              {name: "# %s 原稿 %s\n\n%s" % (title, name[:-3], as_text(eps)) for name, eps in in_tens(ref_texts, last).items()}))
    if texts:
        tree.update(ten_pages("稿", meta, "%s 交卷稿" % title, "%s 开卷那一版的整部定稿" % title, now,
                              {name: "# %s 交卷稿 %s\n\n%s" % (title, name[:-3], as_text(eps)) for name, eps in in_tens(texts, last).items()}))
    if ref_texts and texts:
        full = max(texts) >= max(ref_texts)
        asr = production_asr(drama.get("hongguo"))
        try:
            diff = ts.diff_markdown(ref_texts, texts, full=full, asr_dir=asr)
        finally:
            if asr is not None:
                os.close(asr)
        total = ts.report(ref_texts, ref_sums, texts, {}, full=full)["total"]
        rec["asr"] = asr is not None
        tree.update(ten_pages("对照", meta, "%s 逐句对照" % title, "%s 交卷稿和原稿的逐句对照" % title, now, sections_in_tens(diff, last)))
    lines = ["# 学习《%s》开卷材料" % title, "",
             "- 学了什么：转写%s。" % ("，剧壳-%s" % shell if shell else ""),
             "- 哪天写进来的、因为什么：%s；%s。" % (now.date().isoformat(), opened_because(opened)),
             "- 管理台剧本库：%s。" % ("、".join("#%d" % i for i in rec["scripts"]) or "没有"),
             "- 原稿（整部 %d 集，剧壳导入的那一份）：%s。" % (len(ref_texts), links("原稿", tree)) if ref_texts else "- 原稿：没有剧壳导入的原稿。",
             "- 交卷稿（整部 %d 集）：%s。" % (len(texts), links("稿", tree)) if texts else
             "- 交卷稿：管理台没有指定哪一版，这里不放稿和对照；视频转写主编看剧本库补上。"]
    if total is not None:
        lines.append("- 对照（%s）：%s。" % ("带成片时间，ASR 取自转写生产" if rec["asr"] else "没有 ASR，不带成片时间", links("对照", tree)))
        lines.append("- 整部：台词对上率 %s，说话人正确率 %s，认人正确率 %s；对上 %s、有出入 %s、缺 %s、多 %s。" % (
            fmt(total.get("line_rate")), fmt(total.get("speaker_rate")), fmt(total.get("person_rate")),
            *(total.get(k) for k in ("same", "differ", "missing", "extra"))))
    lines.append("- 复盘.md 由视频转写主编按 learning-set-review 写；root 只写这个文件夹里的其余页。")
    tree["索引.md"] = page(meta, "学习《%s》开卷材料" % title, "学习剧开卷后的原稿、交卷稿和逐句对照", now, "\n".join(lines) + "\n")
    kb_name = "学习-%s" % title
    why = "交卷 #%s 第 %s 版" % (opened.get("script"), opened.get("version")) if opened.get("by") == "hand-in" else "人工标交卷"
    rec["kbCommitted"] = write_kb_folder(kb_name, tree, "考后：学习《%s》开卷（%s）" % (title, why))
    note_review("- %s 学习《%s》已开卷（%s）：知识库/考后/%s/。视频转写主编按 learning-set-review 写 复盘.md。\n" % (
        now.date().isoformat(), title, why, kb_name))
    rec["kbDir"] = "知识库/考后/" + kb_name


def advance(rec, sched, now, per_exam, settle_days):
    """Take one exam as far as it can go now."""
    if rec["stage"] == "scoring" and not settle(rec, rec["drama"], now, rec["drama"]["perExam"] or per_exam, settle_days):
        return
    if rec["stage"] == "settled":
        last_check(rec, sched, now)
        rec.update(checkedAt=iso(now), stage="checked")
        print("%s：成绩已定（%d 遍），最后一查：%s" % (rec["key"], len(rec["scores"]), rec["verdict"]))
    if rec["stage"] == "checked":
        if not open_entry(rec):
            return
        rec.update(openedAt=iso(now), stage="opened")
    if rec["stage"] == "opened" and release(rec, sched, now):
        rec.update(releasedAt=iso(now), stage="released")
        print("%s：已开放，材料在 %s" % (rec["key"], rec["kbDir"]))


def save(path, record):
    tmp = path + ".tmp"
    with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600), "w", encoding="utf-8") as f:
        json.dump(record, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def main(argv=None):
    ap = argparse.ArgumentParser(description="考完的转写考试：定成绩、最后一查、开放、放进知识库（root）")
    ap.add_argument("--scores-per-exam", type=ts.positive_int, default=SCORES_PER_EXAM_DEFAULT)
    ap.add_argument("--settle-days", type=ts.positive_int, default=SETTLE_DAYS_DEFAULT)
    ap.add_argument("--now", help=argparse.SUPPRESS)
    a = ap.parse_args(argv)
    now = parse_time(a.now) if a.now else datetime.datetime.now(TZ)
    state_path = os.path.join(HOME, "state.json")
    lock = open(os.open(os.path.join(HOME, ".exam-open.lock"), os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600), "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("上一次还没跑完，这次不跑")
        return 0
    with lock:
        if os.path.exists(state_path):
            state = json.load(open(state_path, encoding="utf-8"))
        else:
            state = {}
            print("exam_ops 还没出过考试单（没有 %s），没有要开放的考题" % state_path)
        sched_path = os.path.join(HOME, "schedule.json")
        sched = json.load(open(sched_path, encoding="utf-8")) if os.path.exists(sched_path) else {}
        record_path = os.path.join(HOME, "opened.json")
        record = json.load(open(record_path, encoding="utf-8")) if os.path.exists(record_path) else {}
        failed = False
        for slip in state.get("slips", []):
            key = slip.get("number") or "转写-" + slip["date"]
            if record.get(key, {}).get("stage") == "released":
                continue
            try:
                if key not in record:
                    record[key] = dict(key=key, shell=str(slip["shell"]), sheet=slip["date"], sheetAt=slip["at"], stage="scoring",
                                       drama=exam_drama(slip, sched, state))
                rec = record[key]
                advance(rec, sched, now, a.scores_per_exam, a.settle_days)
                rec.pop("error", None)
            except (Stop, OSError, ts.InputError, kc.InputError) as e:
                if key in record:
                    record[key]["error"] = "%s：%s" % (type(e).__name__, e)
                print("%s 停在 %s：%s" % (key, record.get(key, {}).get("stage", "出考试单之后"), e), file=sys.stderr)
                failed = True
            save(record_path, record)
        failed = learning(record, record_path, sched, now) or failed
    return 1 if failed else 0


def learning(record, record_path, sched, now):
    """Write 知识库/考后/学习-<drama>/ for each 学习 entry the console has opened since; returns whether a step failed."""
    try:
        rows = console_list()
    except Stop as e:
        print("学习剧：%s" % e, file=sys.stderr)
        return True
    if rows is None:
        return False  # the console has no exam-open.mjs yet; the exams above wait at the same step
    failed = False
    for entry, row in sorted(rows.items()):
        if row.get("category") != "learn":
            continue
        if "open" not in row:
            print("学习剧：等管理台的 exam-open.mjs --list 带上 open")
            return False
        key = "学习-%d" % entry
        if row["open"] is None or record.get(key, {}).get("stage") == "released":
            continue
        try:
            if key not in record:
                hold = entry_hold(entry) or {}
                record[key] = dict(key=key, entry=entry, open=row["open"], stage="opened", openSeenAt=iso(now),
                                   shells=[str(s) for s in hold.get("shells", [])], names=list(hold.get("names", [])),
                                   works=sorted(str(w) for w in hold.get("works", [])), scripts=family_scripts(rows, entry))
            rec = record[key]
            release_learning(rec, sched, now)
            rec.pop("error", None)
            rec.update(releasedAt=iso(now), stage="released")
            print("%s：已开卷，材料在 %s" % (key, rec["kbDir"]))
        except (Stop, OSError, ts.InputError) as e:
            if key in record:
                record[key]["error"] = "%s：%s" % (type(e).__name__, e)
            print("%s 没写成：%s" % (key, e), file=sys.stderr)
            failed = True
        save(record_path, record)
    return failed


if __name__ == "__main__":
    sys.exit(main())
