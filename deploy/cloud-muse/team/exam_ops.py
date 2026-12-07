#!/usr/bin/env python3
"""Root jobs for cloud Muse's exams: the weekly exam sheet, the learning sheet, holding scored passes, the post-exam check.

Runs as root on the cloud server; Bots never run it and never read what it keeps under `/var/lib/muse-exam` (root 0700).
The grading line keeps three files there: `exam-list.json` (its exam list, version 2), `schedule.json` (examOrder,
backupOrder, learnOrder, excluded, examEpisodesPerPass, drawDay and each drama's 红果 main version) and `开考前核查.py`
(its read-only touch check). This script keeps its own record in `state.json` and never edits those three. It also keeps `launch-token`, muse-cloud's
launch token for its current run (root 0600, with that run's InvocationID), which `ab` renews after each restart and
team_sprint.py reads, because the journal drops the line that prints it.

  exam_ops.py slip [--date YYYY-MM-DD]
        Write `转写监督/考试单-<date>.md` naming one exam drama and nothing else. Candidates come from 考务's taken 转写
        proposals, then examOrder, then backupOrder, and must be held by the console as an exam that is not yet opened (so the original is hidden), not
        excluded, never on the learning sheet, never given before (each drama is examined once, then opened), and not
        found touched before. Before writing, the touch check runs for it; a touched drama is recorded, skipped, and
        reported in `转写监督/换题提醒.md` without its name, because only a person can swap it for a backup in the console.
        An existing sheet for the date is left as it is; no drama to give stops with an error.
  exam_ops.py learn
        Keep `学习集/学习单.md` on the drama being learned. When the console marks the current one handed in (its `learn`
        entry has `opened_at`), write the next in learnOrder that the console holds as a learning entry, never an exam and
        never given before. Only one drama is ever written.
  exam_ops.py hold
        Move every exam pass folder `转写生产/<剧名>-<红果编号>-考<YYYYMMDD>-第<N>遍` that the score service logged as scored
        into `/var/lib/muse-exam/held/<today>/` and note it in `MOVED.txt`. Rejected and failed requests leave the folder.
        Nothing else is moved; nothing is deleted.
  exam_ops.py audit [--date YYYY-MM-DD]
        Run the console's exam-audit.mjs over the day before `date` (each learning drama handed out passed as
        `--learned <剧壳编号>@<time>`, so its production work is not counted), keep the full report under `/var/lib/muse-exam/audit/`,
        run the grading line's knowledge-base exam check (`kb_exam_check.py`) for commits since that day, and write
        `转写监督/考后核对-<that day>.md` with counts, Bot names and the check's one line, never a drama name. A check hit
        also goes into `转写监督/换题提醒.md`; a check that could not run is written into the report and stops with an error.
  exam_ops.py propose
        Take what 考务 handed into the inbox (`.exam-drop/`, root 1733) with tools/exam_propose.py. Every proposal must say
        where its answer comes from, when it is revealed and what is hidden. A content question (转写, 改编, 制作) must also
        be a drama never examined, learned or opened, with an original for 转写 and 改编, and unused in production (the touch
        check over all history); it is added to the console through ops.json's consoleAdd and to root's list. A taken
        proposal gets a question number and a sheet in `考场/<number>/` (a 转写 one waits for the Sunday sheet). The result
        goes under the receipt into `考务/收件回执.md`, never with a drama name, and the inbox is emptied.
  exam_ops.py seal
        At a market question's deadline, copy the regular files of `考场/<number>/答卷/` into
        `/var/lib/muse-exam/sealed/<number>/` and write `manifest.json` (version 1: the question, the times, each file's
        SHA-256 and whether `预测.json` is valid), then `考场/<number>/已封存.md`. Later edits change nothing sealed.
  exam_ops.py snapshot
        Copy the console export's 剧壳 spend table (`drama_spend`, cumulative, replaced whole only when the 剧壳 import
        succeeds) into `/var/lib/muse-exam/spend/<spend_through>.json` (version 1), one file per data day: a table whose
        latest `spend_through` already has a file is not new and adds nothing. `first-seen.json` keeps the first data day
        each drama appeared on (its launch day D) and the days since the snapshot before it; the first week's spend is the
        cumulative spend in the file for D+6.

  exam_ops.py ab
        The skill AB (root's list `ab-skills.json`; formats in the AB detail file's section 11). Each run publishes the
        listed skills' live texts as `tools/ab-skills/<name>.md` and the list as `tools/ab-skills.json` (root 0644), takes
        each `skill-*.json` candidate from the inbox against the seven receiving rules (receipt in `.exam-drop-done/`),
        locks it with its hash before any drama is drawn, then draws a learning drama (from the second in learnOrder, held
        and hidden by the console, untouched) and hands 考生 pass X, then Y, as `转写生产/AB-<date>-<n>-X|Y/` with that
        pass's `技能.md` (which of the two is the candidate stays in root's state). A hand-in (`交卷.md`) is sent for
        scoring over the skill's episodes whose original is a script (schedule.json `scriptEpisodes`; a drama with none
        of them is not drawn), and the blind review compares the same episodes; a scored pass is moved to the held folder; after Y both go to `考务/<number>/` for the blind review, and
        its `盲评.md` decides the round. Wins on two different dramas write the candidate into the live skill through the
        Bot API (the replaced text stays in `skill-versions/`); two losses put it on the skill's retired list. The Sunday
        sheet carries the candidate under test, whose passes 3 and 4 (against 1 and 2) count as one more result.
        `转写监督/在考候选.md` and `转写监督/技能对照.md` carry the state with ids only; every step goes into `ab-log.jsonl`.
  exam_ops.py ab-skills --add <skill> [--exam 转写] [--episodes 1-10] [--status 试行]
        Add a live skill to the list.
  exam_ops.py ab-revert <skill> <sha256>
        Put a version kept in `skill-versions/<skill>/` back through the Bot API.

`预测.json` (a market answer): `{"predictions": [{"item": <剧名 as in the spend table, or a 题材 label>, "p": 0..1}],
"note": <optional text>}`, at most 500 predictions.

Opening an exam belongs to the grading line's `exam_open.py` (muse-exam-open.timer): it reads `state.json`'s `slips` and
imports `run_check(since)`, `touches(report, shell)` and `Stop` from the installed copy of this script, so those three keep
their names and arguments.
  exam_ops.py install [--list <exam-list.json>] [--learn] [--propose] [--ab]
        Copy this script to /opt/muse/exam-ops and enable the timers: slip Sunday 17:30, hold every 15 minutes, audit daily
        08:00 (Asia/Shanghai); --learn the hourly learning sheet; --propose propose and seal every 10 minutes, the spend
        snapshot daily 07:00, the inbox and tools/exam_propose.py; --ab the AB every 10 minutes (with the inbox and the
        tool). Timers of groups not named are switched off. --list
        replaces the exam list (root 0600).
  exam_ops.py remove
        Disable and delete the timers, services, installed scripts and tools/exam_propose.py. `/var/lib/muse-exam` and the
        inbox stay.

ops.json (root 0600 in /var/lib/muse-exam) holds `consoleAdd`, a list of arguments: the console's exam-import.mjs with
`--list /dev/stdin --write`. It reads a one-entry exam list on standard input; an entry the console refuses is an output
JSON line with `error`, and any other failure stops the run so the proposal waits. 制作 entries use the console's
`hide: footage` (hide the footage, give the script).

Every write into the workspace opens each path component without following a symlink, because Bots own those folders.
"""
import argparse
import datetime
import errno
import hashlib
import json
import os
import re
import secrets
import shutil
import sqlite3
import subprocess
import sys

TZ = datetime.timezone(datetime.timedelta(hours=8))
HOME = "/var/lib/muse-exam"
LIST = f"{HOME}/exam-list.json"
SCHEDULE = f"{HOME}/schedule.json"
CHECK = f"{HOME}/开考前核查.py"
STATE = f"{HOME}/state.json"
HELD = f"{HOME}/held"
AUDITS = f"{HOME}/audit"
WORKSPACE_PARENT, WORKSPACE_NAME = "/var/lib/muse-cloud", "workspace"
SUPERVISION = "转写监督"
PRODUCTION = "转写生产"
LEARNING = "学习集"
CONSOLE_DB = "/var/lib/muse-console/state/state.sqlite"
EXAM_AUDIT = "/opt/muse/console/current/exam-audit.mjs"
NODE = "/opt/muse/runtime/node/bin/node"
SESSIONS = "/var/lib/muse-cloud/home/sessions"
BOTS = "/var/lib/muse-cloud/home/bot/state.json"
SCORE_LOG = "/var/lib/muse-learning-score/score-log.jsonl"
SCORE_UNIT = "muse-learning-score.service"
KB_CHECK = "/opt/muse/learning-score/kb_exam_check.py"
PROPOSALS = f"{HOME}/proposals"
SEALED = f"{HOME}/sealed"
SPEND = f"{HOME}/spend"
OPS_CONFIG = f"{HOME}/ops.json"
EXPORT_DB = "/var/lib/muse-console/export/export.sqlite"
ORIGINALS = "/var/lib/muse-shell-import"
DESK = "考务"
ROOM = "考场"
TOOLS = "tools"
INBOX = ".exam-drop"
PROPOSAL_LIMIT = 256 * 1024
ANSWER_LIMIT = 2 << 20
PRODUCTION_SINCE = datetime.date(2000, 1, 1)
KINDS = {"转写": "content", "改编": "content", "制作": "content", "题材": "market", "榜单": "market"}
HIDES = {"转写": "script", "改编": "video", "制作": "footage"}
HOOKS = ("consoleAdd",)
PREDICTION_LIMIT = 500
ROOT_UID = 0
INSTALL_DIR = "/opt/muse/exam-ops"
UNIT_DIR = "/etc/systemd/system"
OWNER = "muse-cloud"
PASS = re.compile(r"^[^/\0]+-考\d{8}-第\d+遍$")
PASS_IN_TEXT = re.compile(r"-考\d{8}-第\d+遍")
# Muse names a session folder after its working directory, each other UTF-16 code unit written `~XXXX` (projectKey in
# packages/session/session-persistence-jsonl).
SESSION_ESCAPE = re.compile(r"~([0-9A-F]{4})")
TIMERS = {
    "slip": ("Sun *-*-* 17:30:00 Asia/Shanghai", "写本周的考试单"),
    "hold": ("*-*-* *:00/15:00", "把打完分的考试文件夹挪进暂存处"),
    "audit": ("*-*-* 08:00:00 Asia/Shanghai", "跑昨天的考后核对"),
    "learn": ("*-*-* *:05:00", "交卷后把学习单换成下一部"),
    "propose": ("*-*-* *:00/10:00", "收考务交进收件箱的提案"),
    "seal": ("*-*-* *:05/10:00", "到截止时间封存题材和榜单的答卷"),
    "snapshot": ("*-*-* 07:00:00 Asia/Shanghai", "留一份剧壳消耗快照"),
    "ab": ("*-*-* *:03/10:00", "收技能候选、发 AB 两遍、揭晓盲评"),
}
GROUPS = {"learn": ("learn",), "propose": ("propose", "seal", "snapshot"), "ab": ("ab",)}
AB_SKILLS = f"{HOME}/ab-skills.json"
AB_LOG = f"{HOME}/ab-log.jsonl"
AB_TEXTS = f"{HOME}/ab"
VERSIONS = f"{HOME}/skill-versions"
SCORE_TOOL = "/opt/muse/learning-score/transcript_score.py"
MUSE_API = ("100.123.97.104", 19490)
# muse-cloud's launch token for its current run, with the run's InvocationID (see launch_token); team_sprint.py shares it.
LAUNCH_TOKEN = f"{HOME}/launch-token"
DONE = ".exam-drop-done"
MIRROR = "ab-skills"
CANDIDATE_PREFIX = "skill-"
HANDIN = "交卷.md"
REVIEW_FILE = "盲评.md"
AB_TEXT_LIMIT = 2000


class Stop(Exception):
    """A condition that stops this run with a message and exit status 1."""


def today():
    return datetime.datetime.now(TZ).date()


def now():
    return datetime.datetime.now(TZ).isoformat(timespec="seconds")


def open_dir(parent_fd, name):
    """Open directory `name` under `parent_fd` without following a symlink."""
    if not name or "/" in name or name in (".", ".."):
        raise Stop(f"路径不合法：{name!r}")
    return os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=parent_fd)


def workspace_dir(*names):
    """A descriptor of <workspace>/<names...>, each component below the workspace parent opened without following a symlink."""
    fd = os.open(WORKSPACE_PARENT, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    for name in (WORKSPACE_NAME, *names):
        try:
            nfd = open_dir(fd, name)
        finally:
            os.close(fd)
        fd = nfd
    return fd


def write_into(dir_fd, name, text, mode=0o640, owner=True):
    """Write `name` in `dir_fd` through a fresh temporary file and a rename, so a planted symlink is replaced, never followed.

    The file goes to the workspace owner; with `owner=False` it stays root's (a copy Bots read but cannot change)."""
    import pwd
    tmp = f".{name}.{os.getpid()}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, mode, dir_fd=dir_fd)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
            os.fchmod(f.fileno(), mode)
            if OWNER and owner:
                u = pwd.getpwnam(OWNER)
                os.fchown(f.fileno(), u.pw_uid, u.pw_gid)
        os.rename(tmp, name, src_dir_fd=dir_fd, dst_dir_fd=dir_fd)
    except BaseException:
        try:
            os.unlink(tmp, dir_fd=dir_fd)
        except FileNotFoundError:
            pass  # FileNotFoundError: the rename already moved the temporary file into place
        raise


def append_into(dir_fd, name, line):
    """Append one line to `name` in `dir_fd`, keeping what is there; a symlink there is replaced, never followed."""
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=dir_fd)
        with os.fdopen(fd, encoding="utf-8") as f:
            old = f.read()
    except FileNotFoundError:
        old = ""  # FileNotFoundError: the first line of a new file
    except OSError as e:
        if e.errno != errno.ELOOP:
            raise
        old = ""  # ELOOP: a symlink planted there; the rename in write_into replaces it
    write_into(dir_fd, name, old + line)


def exists_in(dir_fd, name):
    try:
        os.stat(name, dir_fd=dir_fd, follow_symlinks=False)
        return True
    except FileNotFoundError:
        return False


def console_entries(category):
    """(剧壳 ids, opened_at) of each console exam-list entry of `category`."""
    db = sqlite3.connect(f"file:{CONSOLE_DB}?mode=ro", uri=True)
    try:
        rows = db.execute("SELECT hold_json, opened_at FROM exam_dramas WHERE category=?", (category,)).fetchall()
    except sqlite3.OperationalError as e:
        raise Stop(f"管理台状态库里读不到考试名单：{e}")
    finally:
        db.close()
    return [({str(s) for s in json.loads(hold).get("shells", [])}, opened) for hold, opened in rows]


def load_json(path, what):
    try:
        return json.load(open(path, encoding="utf-8"))
    except FileNotFoundError:
        raise Stop(f"没有{what} {path}")


def load_state():
    state = load_json(STATE, "") if os.path.exists(STATE) else {}
    for key in ("slips", "touched", "learned", "proposals", "opened"):
        state.setdefault(key, [])
    state.setdefault("ab", {}).setdefault("candidates", [])
    state["ab"].setdefault("rounds", [])
    return state


def save_state(state):
    tmp = STATE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=1)
    os.chmod(tmp, 0o600)
    os.replace(tmp, STATE)


def run_check(since, listing=None):
    """The touch check's report since `since`: the grading line's script, fed an exam list (default the root one) the way it expects."""
    prefix = f'import json\nLIST = json.loads(open({listing or LIST!r}, encoding="utf-8").read())\nSINCE = {since.isoformat()!r}\n'
    source = prefix + open(CHECK, encoding="utf-8").read()
    r = subprocess.run(["python3", "-I", "-"], input=source, capture_output=True, text=True, timeout=600)
    if r.returncode:
        raise Stop(f"开考前核查出错：{r.stderr.strip()[-500:]}")
    return r.stdout


SECTIONS = {"管理台剧本库": "从它做出的剧本", "连接器调用": "连接器调用", "转写放行记录": "转写放行",
            "选剧候选": "候选被拿走", "认领": "认领", "工作区和": "工作区里有它的文件"}


def touches(report, shell):
    """Why the touch check's report says `shell` was touched; empty when it was not.

    Not touches: the 剧壳 import task's own searches, a candidate only listed, and our own exam passes (folders and
    releases named `-考<YYYYMMDD>-第<N>遍`, and the session folders of Bots working in them, whose names write the pass
    folder `~XXXX`-escaped). A report without the six sections stops, because its lines can no longer be read.
    """
    reasons, section, seen = [], None, set()
    for line in report.splitlines():
        if line.startswith("== "):
            section = next((v for k, v in SECTIONS.items() if line[3:].startswith(k)), None)
            if section is None:
                raise Stop(f"开考前核查多了看不懂的一段：{line[:40]}")
            seen.add(section)
            continue
        m = re.match(r"^\[([^\]]+)\]", line)
        if not m or section is None or shell not in {re.match(r"\d+", p).group() for p in m.group(1).split(",")}:
            continue
        if section == "连接器调用" and "drama-shell import/" in line:
            continue
        if section == "候选被拿走" and " 被拿走 " not in line:
            continue
        if section in ("转写放行", "工作区里有它的文件") and PASS_IN_TEXT.search(
                SESSION_ESCAPE.sub(lambda e: chr(int(e.group(1), 16)), line)):
            continue
        reasons.append(section)
    if seen != set(SECTIONS.values()):
        raise Stop("开考前核查的输出不全，没法判断")
    return sorted(set(reasons))


def slip_text(day, shell, drama, episodes, number=None):
    title = drama["hongguoTitle"].replace("/", "／")
    stamp = day.strftime("%Y%m%d")
    n = min(episodes, drama.get("episodes") or episodes)
    return (f"# 考试单 {day.isoformat()}\n\n"
            f"- 题号：{number or '转写-' + day.isoformat()}\n- 剧名：{title}\n- 剧壳编号：{shell}\n- 红果编号：{drama['hongguo']}\n"
            f"- 红果这一版一共 {drama.get('episodes') or '没记'} 集，考第 1 到第 {n} 集\n\n"
            f"每一遍放在 `转写生产/{title}-{drama['hongguo']}-考{stamp}-第<N>遍/`，正文在 `episodes/`。"
            "这张单只写这一周的一部；考完、打完分之前原稿不开放。root 每周日 17:30 写。\n")


def cmd_slip(args):
    day = datetime.date.fromisoformat(args.date) if args.date else today()
    name = f"考试单-{day.isoformat()}.md"
    fd = workspace_dir(SUPERVISION)
    try:
        if exists_in(fd, name):
            print(f"{name} 已经有了，不重写")
            return
        sched, state = load_json(SCHEDULE, "排期"), load_state()
        load_json(LIST, "考试名单")
        held = set().union(*(s for s, opened in console_entries("exam") if not opened))
        out = (set(sched.get("excluded", [])) | {x["shell"] for x in state["learned"]}
               | {x["shell"] for x in state["touched"]} | {x["shell"] for x in state["slips"]} | assigned_shells(state)
               | {r["shell"] for r in state["ab"]["rounds"]})
        order = list(dict.fromkeys(sched["examOrder"] + sched["backupOrder"]))
        pool = [x for x in state["proposals"] if x["kind"] == "转写" and not x.get("slipped") and not x.get("dropped")]
        candidates = ([(x["shells"][0], x) for x in pool]
                      + [(s, None) for s in order if s in held and s not in out and s in sched["dramas"]])
        draw = datetime.date.fromisoformat(sched["drawDay"])
        skipped = []
        for shell, proposal in candidates:
            since = datetime.date.fromisoformat(proposal["at"][:10]) if proposal else draw
            why = touches(run_check(since), shell)
            if why:
                state["touched"].append({"shell": shell, "date": day.isoformat(), "since": since.isoformat(), "why": why})
                if proposal:
                    proposal["dropped"] = day.isoformat()
                skipped.append(shell)
                continue
            if proposal:
                q = load_proposal(proposal["number"])
                drama = {"title": q["titles"][0], "hongguo": q["hongguo"][0], "hongguoTitle": q["titles"][0], "episodes": None}
                text = slip_text(day, shell, drama, q["episodes"][1], proposal["number"])
                proposal["slipped"] = day.isoformat()
            else:
                text = slip_text(day, shell, sched["dramas"][shell], sched["examEpisodesPerPass"])
            write_into(fd, name, text)
            title = (q["titles"][0] if proposal else sched["dramas"][shell]["hongguoTitle"]).replace("/", "／")
            hongguo = q["hongguo"][0] if proposal else sched["dramas"][shell]["hongguo"]
            trying = next((c["id"] for c in state["ab"]["candidates"] if c["status"] in ACTIVE and c.get("exam") == "转写"), None)
            state["slips"].append({"date": day.isoformat(), "shell": shell, "at": now(),
                                   "passes": f"{title}-{hongguo}-考{day.strftime('%Y%m%d')}",
                                   **({"number": proposal["number"]} if proposal else {}),
                                   **({"candidate": trying} if trying else {})})
            print(f"写了 {SUPERVISION}/{name}：剧壳-{shell}")
            break
        if skipped:
            append_into(fd, "换题提醒.md", f"- {day.isoformat()} 出考试单前查到 {len(skipped)} 部考题被碰过，已跳过；"
                        f"要主人或管理员在管理台把它换成备用题（编号只给 root 看：{STATE}）\n")
        save_state(state)
        if not any(x["date"] == day.isoformat() for x in state["slips"]):
            raise Stop("没有能出的考题：都考过、不在管理台的考试名单里或已开放、学过、被碰过，或已排除")
    finally:
        os.close(fd)


def learn_text(shell, drama):
    return (f"# 学习单\n\n现在学：{drama['title']}\n- 剧壳编号：{shell}\n"
            f"- 红果编号：{drama['hongguo']}（红果上叫「{drama['hongguoTitle']}」）\n"
            f"- 一共几集：{drama.get('episodes') or '没记'}（照红果这一版）\n"
            "- 整部学完、交卷后，这里换成下一部。root 每小时看一次管理台有没有标「已交卷」。\n")


def cmd_learn(args):
    sched, state = load_json(SCHEDULE, "排期"), load_state()
    learn = console_entries("learn")
    exams = set().union(*(s for s, _ in console_entries("exam")))
    fd = workspace_dir(LEARNING)
    try:
        current = state["learned"][-1]["shell"] if state["learned"] else None
        if current is not None:
            mine = [opened for shells, opened in learn if current in shells]
            if mine and not any(mine):
                if not exists_in(fd, "学习单.md"):
                    write_into(fd, "学习单.md", learn_text(current, sched["dramas"][current]), mode=0o600)
                    print(f"学习单不见了，照旧写回剧壳-{current}")
                else:
                    print(f"剧壳-{current} 还没交卷，学习单不动")
                return
        out = ({x["shell"] for x in state["learned"]} | {x["shell"] for x in state["slips"]} | exams
               | set(sched.get("excluded", [])) | assigned_shells(state)
               | {r["shell"] for r in state["ab"]["rounds"] if r["stage"] != "done"})
        waiting = {s for shells, opened in learn if not opened for s in shells}
        nxt = next((s for s in sched["learnOrder"] if s not in out and s in waiting and s in sched["dramas"]), None)
        if nxt is None:
            print("学习单上没有下一部可写（学完了，或剩下的不在管理台的学习名单里）")
            return
        write_into(fd, "学习单.md", learn_text(nxt, sched["dramas"][nxt]), mode=0o600)
        state["learned"].append({"shell": nxt, "date": today().isoformat(), "at": now()})
        save_state(state)
        print(f"学习单换成剧壳-{nxt}")
    finally:
        os.close(fd)


def scored_passes():
    """Folder names of exam passes the score service logged as scored from 转写生产."""
    out = []
    for line in open(SCORE_LOG, encoding="utf-8"):
        try:
            row = json.loads(line)
        except ValueError:
            continue  # ValueError: a line cut short by a crash of the score service; the next line is whole again
        folder = row.get("folder")
        if row.get("status") == "scored" and row.get("source") == "production" and isinstance(folder, str) and PASS.match(folder):
            out.append(folder)
    return list(dict.fromkeys(out))


def cmd_hold(args):
    if not os.path.exists(SCORE_LOG):
        print(f"没有打分记录 {SCORE_LOG}（打分服务没装或还没打过分），没有要挪的")
        return
    folders = scored_passes()
    src = workspace_dir(PRODUCTION)
    try:
        here = [f for f in folders if exists_in(src, f)]
        if not here:
            print("没有要挪的考试文件夹")
            return
        dest = os.path.join(HELD, today().isoformat())
        os.makedirs(dest, mode=0o700, exist_ok=True)
        dfd = os.open(dest, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            for folder in here:
                if exists_in(dfd, folder):
                    print(f"暂存处已经有 {folder}，这个不挪，请人看一眼", file=sys.stderr)
                    continue
                os.rename(folder, folder, src_dir_fd=src, dst_dir_fd=dfd)
                with open(os.path.join(dest, "MOVED.txt"), "a", encoding="utf-8") as f:
                    f.write(f"{now()} {PRODUCTION}/{folder}\n")
                print(f"挪走 {PRODUCTION}/{folder} -> {dest}/")
        finally:
            os.close(dfd)
    finally:
        os.close(src)


def scores_per_day():
    """The score service's daily cap per original, as its unit sets it (4 when the unit does not set it)."""
    env = subprocess.run(["systemctl", "show", SCORE_UNIT, "-p", "Environment", "--value"], capture_output=True, text=True).stdout
    m = re.search(r"(?:^|\s)SCORES_PER_DAY=(\d+)", env)
    return int(m.group(1)) if m else 4


def kb_check(day):
    """(status, line) of the knowledge-base exam check for commits since `day`: 0 no hit, 1 hits, 2 it did not run.

    The check prints one line with counts only; its details stay in its root-only log.
    """
    r = subprocess.run(["timeout", "300", "nice", "-n", "19", "/usr/bin/python3", "-I", KB_CHECK, "--since", day.isoformat()],
                       capture_output=True, text=True)
    out = r.stdout.strip().splitlines()
    if r.returncode in (0, 1) and out:
        return r.returncode, out[-1]
    err = r.stderr.strip().splitlines()
    why = "超时（300 秒）" if r.returncode == 124 else (err[-1][:200] if err else f"退出码 {r.returncode}，没有结论行")
    return 2, f"没跑成：{why}"


def summary(day, report, full_path, scores_note, kb_line):
    """Counts and Bot names from an exam-audit JSON report; no drama names and no entry titles."""
    bots = report.get("bots", [])

    def names(items):
        return "、".join(b["bot"] for b in items) or "无"
    certain = [b for b in bots if not b.get("grader") and b["verdict"] == "certain"]
    suspect = [b for b in bots if not b.get("grader") and b["verdict"] == "suspect"]
    leak = [b for b in bots if b.get("grader") and b["verdict"] == "leak"]
    entries = report.get("entries", [])
    lines = [f"# 考后核对 {day.isoformat()}", "",
             "root 每天 08:00 写，只有数字和 Bot 名；全文只给 root 看。", "",
             f"- 名单：考题 {sum(e['category'] == 'exam' for e in entries)} 条，学习 {sum(e['category'] == 'learn' for e in entries)} 条",
             f"- 确定作弊：{len(certain)} 个 Bot（{names(certain)}），作废 {sum(len(b.get('void', [])) for b in certain)} 条",
             f"- 可疑：{len(suspect)} 个 Bot（{names(suspect)}）",
             f"- 干净：{sum(1 for b in bots if not b.get('grader') and b['verdict'] == 'clean')} 个 Bot"]
    if "graders" in report:
        lines.append(f"- 阅卷泄题：{len(leak)} 个（{names(leak)}）")
    if "scores" in report:
        days = [d for item in report["scores"] for d in item["days"]]
        lines.append(f"- 原稿打分：打分 {sum(d['scored'] for d in days)} 次，被拒 {sum(d.get('rejected', 0) for d in days)} 次，"
                     f"超过每天上限 {sum(1 for d in days if d.get('over'))} 部次（上限 {report.get('scoresPerDay')}）")
    else:
        lines.append(f"- 原稿打分：{scores_note}")
    lines.append(f"- 知识库考题核对：{kb_line}")
    lines.append(f"- 全文：{full_path}")
    return "\n".join(lines) + "\n"


def cmd_audit(args):
    run_day = datetime.date.fromisoformat(args.date) if args.date else today()
    day = run_day - datetime.timedelta(days=1)
    base = [NODE, EXAM_AUDIT, "--db", CONSOLE_DB, "--sessions", SESSIONS, "--bots", BOTS,
            "--from", f"{day.isoformat()} 00:00", "--to", f"{run_day.isoformat()} 00:00"]
    # A learning drama handed out is in production from then on; exam-audit counts only reads of its originals.
    for item in load_state()["learned"]:
        if item.get("at"):
            base += ["--learned", f"{item['shell']}@{item['at']}"]
    scores_note = ""
    if os.path.exists(SCORE_LOG):
        base += ["--scores", SCORE_LOG, "--scores-per-day", str(scores_per_day())]
    else:
        scores_note = "没有打分记录（打分服务没装或还没打过分）"
    text = subprocess.run(base, capture_output=True, text=True)
    if text.returncode:
        raise Stop(f"exam-audit 出错：{text.stderr.strip()[:500]}")
    raw = subprocess.run(base + ["--json"], capture_output=True, text=True)
    if raw.returncode:
        raise Stop(f"exam-audit --json 出错：{raw.stderr.strip()[:500]}")
    os.makedirs(AUDITS, mode=0o700, exist_ok=True)
    full = os.path.join(AUDITS, f"{day.isoformat()}.txt")
    for path, body in ((full, text.stdout), (full[:-4] + ".json", raw.stdout)):
        with open(path, "w", encoding="utf-8") as f:
            f.write(body)
        os.chmod(path, 0o600)
    kb_status, kb_line = kb_check(day)
    fd = workspace_dir(SUPERVISION)
    try:
        write_into(fd, f"考后核对-{day.isoformat()}.md", summary(day, json.loads(raw.stdout), full, scores_note, kb_line))
        if kb_status == 1:
            append_into(fd, "换题提醒.md", f"- {run_day.isoformat()} 知识库考题核对有命中，要按换题顺序换题，不改 git 历史"
                        "（细节只给 root 看：/var/lib/muse-exam/kb-check/）\n")
    finally:
        os.close(fd)
    print(f"写了 {SUPERVISION}/考后核对-{day.isoformat()}.md，全文 {full}")
    if kb_status == 2:
        raise Stop(f"知识库考题核对{kb_line}")


# Exam plan v3: 考务's proposals, sealed predictions, 剧壳 spend snapshots and opening finished exams.


class Reject(Exception):
    """A proposal root does not take; the message names fields and reasons, never a drama."""


def _text(p, key):
    v = p.get(key)
    if not isinstance(v, str) or not v.strip():
        raise Reject(f"缺 {key}")
    return v.strip()


def _texts(p, key, pattern=None, empty=False):
    v = p.get(key)
    if not isinstance(v, list) or not all(isinstance(x, str) and x.strip() for x in v) or (not v and not empty):
        raise Reject(f"{key} 要是{'' if empty else '非空的'}字符串列表")
    v = [x.strip() for x in v]
    if pattern and not all(re.fullmatch(pattern, x) for x in v):
        raise Reject(f"{key} 不对")
    return v


def _int(p, key, low, high):
    v = p.get(key)
    if not isinstance(v, int) or isinstance(v, bool) or not low <= v <= high:
        raise Reject(f"{key} 要是 {low} 到 {high} 的整数")
    return v


def check_proposal(p, received):
    """The checked fields of a proposal received at `received`; raises Reject.

    Every question states where its answer comes from, when it is revealed and what is hidden. Market questions (题材,
    榜单) add the question, the measure, a window and a deadline for sealing; content questions (转写, 改编, 制作) add the
    drama's names and 剧壳, 红果 and 抖音 ids, the episodes and the number of passes.
    """
    if not isinstance(p, dict) or p.get("kind") not in KINDS:
        raise Reject("kind 要写 转写、改编、制作、题材 或 榜单")
    kind = p["kind"]
    out = {"kind": kind, **{k: _text(p, k) for k in ("format", "answer_source", "reveal", "hide")}}
    if p.get("format_status") not in ("正式", "陪考"):
        raise Reject("format_status 要写 正式 或 陪考")
    out["format_status"] = p["format_status"]
    out["examinee"] = _texts(p, "examinee")
    if KINDS[kind] == "market":
        out.update(question=_text(p, "question"), measure=_text(p, "measure"), window_days=_int(p, "window_days", 1, 60))
        try:
            deadline = datetime.datetime.fromisoformat(_text(p, "deadline"))
        except ValueError:
            raise Reject("deadline 要写成 2026-12-07T18:00 这样")
        deadline = deadline if deadline.tzinfo else deadline.replace(tzinfo=TZ)
        if not received < deadline <= received + datetime.timedelta(days=30):
            raise Reject("deadline 要在收件以后 30 天内")
        out["deadline"] = deadline.isoformat(timespec="minutes")
        return out
    out.update(titles=_texts(p, "titles"), shells=_texts(p, "shells", r"\d{1,12}"),
               hongguo=_texts(p, "hongguo", r"\d{1,24}", empty=kind == "改编"))
    out["douyin"] = [] if p.get("douyin") in ("抖音上没找到", ["抖音上没找到"]) else _texts(p, "douyin", r"douyin(_mix)?:\d{1,24}")
    m = re.fullmatch(r"(\d{1,3})-(\d{1,3})", _text(p, "episodes"))
    if not m or not 1 <= int(m[1]) <= int(m[2]) or (kind == "转写" and int(m[1]) != 1):
        raise Reject("episodes 要写成 1-10 这样（转写从第 1 集考起）")
    out["episodes"] = [int(m[1]), int(m[2])]
    out["passes"] = _int(p, "passes", 1, 8)
    give = p.get("give", {})
    if not isinstance(give, dict):
        raise Reject('give 要写成 {"scripts": [...], "shells": [...]}')
    out["give"] = {k: _texts(give, k, r"\d{1,12}", empty=True) if k in give else [] for k in ("scripts", "shells")}
    if kind == "改编":
        out.update(card=_text(p, "card"), structure_card=_text(p, "structure_card"))
    if kind == "制作":
        out["give"]["shells"] = sorted(set(out["give"]["shells"]) | set(out["shells"]))
    return out


def assigned_shells(state):
    """剧壳 ids that a taken content proposal holds: they go to no other exam and onto no learning sheet."""
    return {s for x in state["proposals"] for s in x.get("shells", [])}


def load_proposal(number):
    return load_json(os.path.join(PROPOSALS, f"{number}.json"), "提案")["proposal"]


def next_number(state, kind, day):
    prefix = f"{kind}-{day.strftime('%Y%m%d')}-"
    taken = [int(x["number"][len(prefix):]) for x in state["proposals"] if x["number"].startswith(prefix)]
    return prefix + str(max(taken, default=0) + 1)


def write_root(path, data):
    """Write `path` as root 0600 through a temporary file and a rename."""
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600), "wb") as f:
        f.write(data if isinstance(data, bytes) else data.encode("utf-8"))
    os.replace(tmp, path)


def make_dir(parent_fd, name):
    """Descriptor of `name` under `parent_fd`, created for the workspace owner when missing; a symlink there stops."""
    import pwd
    try:
        os.mkdir(name, 0o750, dir_fd=parent_fd)
        if OWNER:
            u = pwd.getpwnam(OWNER)
            os.chown(name, u.pw_uid, u.pw_gid, dir_fd=parent_fd, follow_symlinks=False)
    except FileExistsError:
        pass  # FileExistsError: made by an earlier run; open_dir refuses a symlink
    return open_dir(parent_fd, name)


def market_sheet(number, q):
    return (f"# 考试单 · {number}\n\n- 题型：{q['format']}（{q['format_status']}）\n- 考生：{'、'.join(q['examinee'])}\n"
            f"- 题：{q['question']}\n- 口径：{q['measure']}；窗口 {q['window_days']} 天\n"
            f"- 交卷：答卷写进 `考场/{number}/答卷/预测.json`，截止 {q['deadline']}。到点 root 把答卷复制封存、记哈希，之后改的不算。\n"
            '- 预测.json 写成 `{"predictions": [{"item": "剧名（照剧壳里的写）或题材", "p": 0.7}], "note": "可以不写"}`，'
            "p 是把握（0 到 1），最多 500 条；理由另写 `说明.md`。\n")


def adapt_sheet(number, q):
    a, b = q["episodes"]
    base = "、".join([f"剧本 {s}" for s in q["give"]["scripts"]] + [f"剧壳 {s} 的剧本" for s in q["give"]["shells"]]) or "不给，只凭梗卡"
    return (f"# 考试单 · {number}\n\n- 题型：{q['format']}（{q['format_status']}）\n- 考生：{'、'.join(q['examinee'])}\n"
            f"- 底子：{base}（管理台剧本库里读）\n- 写第 {a} 到第 {b} 集，{q['passes']} 遍，每遍放 `考场/{number}/第<N>遍/`\n\n"
            f"## 梗卡\n\n{q['card']}\n\n只凭梗卡和底子写。这部爆款的成片、切片、热评和原稿都不看，也不按剧名或编号去搜。\n")


def cut_sheet(number, q):
    a, b = q["episodes"]
    return (f"# 考试单 · {number}\n\n- 题型：{q['format']}（{q['format_status']}）\n- 考生：{'、'.join(q['examinee'])}\n"
            f"- 剧本：剧壳编号 {q['shells'][0]} 的剧本（管理台剧本库里读）\n"
            f"- 做第 {a} 到第 {b} 集的分镜，{q['passes']} 遍，每遍放 `考场/{number}/第<N>遍/`\n\n"
            "这部的成片、切片、抖音作品文本、弹幕、评论和带画面行的转写稿都不看；剧本照常读。\n")


def list_entry(q, number):
    """The proposal as one entry of the grading line's version-2 exam list; `form` is the console's addExam input."""
    works = [f"hongguo:{h}" for h in q["hongguo"]] + q["douyin"]
    hide = HIDES[q["kind"]]
    form = {"category": "exam", "hide": hide, "shells": ",".join(q["shells"]), "names": "\n".join(q["titles"]),
            "works": ",".join(works), "note": number}
    form.update({k: ",".join(v) for k, v in (("giveShells", q["give"]["shells"]), ("giveScripts", q["give"]["scripts"])) if v})
    return {"category": "exam", "hide": hide, "shell": q["shells"][0], "shells": q["shells"], "names": q["titles"],
            "title": q["titles"][0], "works": works, "giveShells": q["give"]["shells"], "giveScripts": q["give"]["scripts"],
            "note": number, "form": form}


def one_entry_list(entry):
    return {"kind": "exam-list", "version": 2, "entries": [entry], "summary": {"exam": [entry["shell"]]}}


def load_ops():
    """The commands other lines provide, from root's ops.json: consoleAdd (one-entry exam list on standard input). A
    missing key means not yet."""
    if not os.path.exists(OPS_CONFIG):
        return {}
    ops = load_json(OPS_CONFIG, "")
    for key, argv in ops.items():
        if key not in HOOKS or not isinstance(argv, list) or not argv or not all(isinstance(a, str) for a in argv):
            raise Stop(f"{OPS_CONFIG} 里的 {key} 不对：只认 {'、'.join(HOOKS)}，每个是一串命令参数")
    return ops


def run_hook(argv, fill, stdin=None):
    cmd = []
    for a in argv:
        for k, v in fill.items():
            a = a.replace("{" + k + "}", str(v))
        cmd.append(a)
    return subprocess.run(cmd, input=stdin, capture_output=True, text=True, timeout=600)


def console_rows():
    """Every console exam-list entry: id, category, hide, 剧壳 ids, note, added_at and opened_at."""
    db = sqlite3.connect(f"file:{CONSOLE_DB}?mode=ro", uri=True)
    try:
        rows = db.execute("SELECT id, category, hide, hold_json, note, added_at, opened_at FROM exam_dramas").fetchall()
    except sqlite3.OperationalError as e:
        raise Stop(f"管理台状态库里读不到考试名单：{e}")
    finally:
        db.close()
    return [{"id": i, "category": c, "hide": h, "shells": {str(s) for s in json.loads(hold).get("shells", [])},
             "note": n, "added_at": a, "opened_at": o} for i, c, h, hold, n, a, o in rows]


def console_add(q, number):
    """Add the proposal to the console's exam list through the hiding line's command; returns the new entry's id."""
    cmd = load_ops().get("consoleAdd")
    if not cmd:
        raise Reject("转写、改编、制作题现在还收不了（管理台导入还没配好）；题材和榜单可以出")
    r = run_hook(cmd, {}, json.dumps(one_entry_list(list_entry(q, number)), ensure_ascii=False))
    if r.returncode:
        refused = []
        for line in r.stdout.splitlines():
            try:
                item = json.loads(line)
            except ValueError:
                continue  # ValueError: not one of the import's JSON lines
            if isinstance(item, dict) and isinstance(item.get("error"), str):
                refused.append(item["error"])
        if refused:
            raise Reject(f"管理台没收下（{refused[0]}），换一部")
        raise Stop(f"管理台导入出错：{(r.stdout + r.stderr).strip()[-300:]}")
    found = [row["id"] for row in console_rows() if row["note"] == number and row["category"] == "exam"]
    if len(found) != 1:
        raise Stop(f"管理台导入后找到 {len(found)} 条题号 {number}")
    return found[0]


def add_to_list(entry):
    """Append an entry to root's exam list, which the touch check and the knowledge-base check read."""
    listing = load_json(LIST, "考试名单")
    listing["entries"].append(entry)
    listing["summary"]["exam"].append(entry["shell"])
    listing["summary"]["examCount"] = len(listing["summary"]["exam"])
    write_root(LIST, json.dumps(listing, ensure_ascii=False, indent=1))


def accept(q, state, received, ws):
    """Take a checked proposal: give it a question number and write its sheet; a content question is also checked against
    the console, the originals and production, and added to the console and root's list. Returns the number."""
    number = next_number(state, q["kind"], received.date())
    record = {"number": number, "kind": q["kind"], "at": received.isoformat(timespec="seconds")}
    if KINDS[q["kind"]] == "content":
        shells = set(q["shells"])
        if shells & ({x["shell"] for x in state["slips"]} | {x["shell"] for x in state["learned"]} | assigned_shells(state)):
            raise Reject("这部考过、在学或已经出过题")
        mine = [row for row in console_rows() if shells & row["shells"]]
        if any(row["category"] == "learn" or row["opened_at"] for row in mine):
            raise Reject("这部在学习名单里或已经开放")
        if q["kind"] != "制作" and not any(os.path.isdir(os.path.join(ORIGINALS, f"剧壳-{s}")) for s in q["shells"]):
            raise Reject("没有原稿：转写和改编只出有原稿的剧")
        held = [row for row in mine if row["category"] == "exam"]
        if held:
            if held[0]["hide"] != HIDES[q["kind"]]:
                raise Reject("管理台里这部藏的东西和这类题不合（转写只藏剧本，改编连成片一起藏，制作只藏成片），换一部")
            report = run_check(datetime.date.fromisoformat(load_json(SCHEDULE, "排期")["drawDay"]))
        else:
            entry = list_entry(q, number)
            os.makedirs(PROPOSALS, mode=0o700, exist_ok=True)
            scratch = os.path.join(PROPOSALS, f".{number}.check.json")
            write_root(scratch, json.dumps(one_entry_list(entry), ensure_ascii=False))
            try:
                report = run_check(PRODUCTION_SINCE, scratch)
            finally:
                os.unlink(scratch)
        why = sorted({w for s in q["shells"] for w in touches(report, s)})
        if why:
            raise Reject(f"生产里用过（{'、'.join(why)}），换一部")
        record["console_id"] = held[0]["id"] if held else console_add(q, number)
        if not held:
            add_to_list(list_entry(q, number))
        record.update(shells=q["shells"], passes=q["passes"])
    else:
        record["deadline"] = q["deadline"]
    if q["kind"] != "转写":
        room = make_dir(ws, ROOM)
        try:
            fd = make_dir(room, number)
        finally:
            os.close(room)
        try:
            sheet = {"题材": market_sheet, "榜单": market_sheet, "改编": adapt_sheet, "制作": cut_sheet}[q["kind"]]
            write_into(fd, "考试单.md", sheet(number, q))
            if KINDS[q["kind"]] == "market":
                os.close(make_dir(fd, "答卷"))
        finally:
            os.close(fd)
    os.makedirs(PROPOSALS, mode=0o700, exist_ok=True)
    write_root(os.path.join(PROPOSALS, f"{number}.json"),
               json.dumps({"number": number, "received_at": record["at"], "proposal": q}, ensure_ascii=False, indent=1))
    state["proposals"].append(record)
    return number


def inbox_dir(ws):
    """Descriptor of the inbox, which must be root's folder with mode 1733; anything else stops, because a swapped folder
    would hand the proposals to whoever swapped it."""
    import stat
    fd = open_dir(ws, INBOX)
    st = os.fstat(fd)
    if st.st_uid != ROOT_UID or stat.S_IMODE(st.st_mode) != 0o1733:
        os.close(fd)
        raise Stop(f"收件箱 {INBOX} 不是 root 的 1733 目录，被动过；不收")
    return fd


def read_regular(dir_fd, name, limit):
    """Bytes of regular file `name` (not followed if a symlink); None when it is not one or is larger than `limit`."""
    import stat
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=dir_fd)
    except OSError as e:
        if e.errno in (errno.ELOOP, errno.ENXIO):
            return None  # ELOOP, ENXIO: a symlink or a socket, never read
        raise
    with os.fdopen(fd, "rb") as f:
        st = os.fstat(f.fileno())
        if not stat.S_ISREG(st.st_mode) or st.st_size > limit:
            return None
        data = f.read(limit + 1)
        return None if len(data) > limit else data


def cmd_propose(args):
    received = datetime.datetime.now(TZ)
    ws = workspace_dir()
    try:
        inbox = inbox_dir(ws)
        desk = open_dir(ws, DESK)
        try:
            state = load_state()
            for name in sorted(os.listdir(inbox)):
                if name.startswith((".", CANDIDATE_PREFIX)):
                    continue  # a file still being written (exam_propose.py renames it into place), or a skill candidate for ab
                data = read_regular(inbox, name, PROPOSAL_LIMIT)
                receipt = hashlib.sha256(data or b"").hexdigest()[:10]
                try:
                    if data is None:
                        raise Reject("不是 256 KB 以内的普通文件")
                    try:
                        p = json.loads(data.decode("utf-8"))
                    except (UnicodeDecodeError, ValueError):
                        raise Reject("不是 UTF-8 的 JSON")
                    line = f"收下，题号 {accept(check_proposal(p, received), state, received, ws)}"
                except Reject as e:
                    line = f"没收：{e}"
                append_into(desk, "收件回执.md", f"- {received.strftime('%m-%d %H:%M')} 回执 {receipt}：{line}\n")
                os.unlink(name, dir_fd=inbox)
                save_state(state)
                print(f"回执 {receipt}：{line}")
        finally:
            os.close(desk)
            os.close(inbox)
    finally:
        os.close(ws)


def prediction_check(path):
    """Whether a sealed 预测.json can be scored: {"ok": true, "items": n} or {"ok": false, "items": 0, "problem": why}."""
    if path is None:
        return {"ok": False, "items": 0, "problem": "没交 预测.json"}
    try:
        data = json.loads(open(path, encoding="utf-8").read())
    except (UnicodeDecodeError, ValueError):
        return {"ok": False, "items": 0, "problem": "不是 UTF-8 的 JSON"}
    items = data.get("predictions") if isinstance(data, dict) else None
    if not isinstance(items, list) or not 1 <= len(items) <= PREDICTION_LIMIT:
        return {"ok": False, "items": 0, "problem": f"predictions 要是 1 到 {PREDICTION_LIMIT} 条的列表"}
    for p in items:
        if not (isinstance(p, dict) and isinstance(p.get("item"), str) and p["item"].strip()
                and isinstance(p.get("p"), (int, float)) and not isinstance(p.get("p"), bool) and 0 <= p["p"] <= 1):
            return {"ok": False, "items": 0, "problem": "每条要有 item（非空字符串）和 p（0 到 1）"}
    return {"ok": True, "items": len(items)}


def cmd_seal(args):
    at = datetime.datetime.now(TZ)
    state = load_state()
    for x in state["proposals"]:
        if "deadline" not in x or x.get("sealed") or datetime.datetime.fromisoformat(x["deadline"]) > at:
            continue
        folder = os.path.join(SEALED, x["number"])
        os.makedirs(folder, mode=0o700, exist_ok=True)
        files = {}
        try:
            fd = workspace_dir(ROOM, x["number"], "答卷")
        except FileNotFoundError:
            fd = None  # FileNotFoundError: the answer folder is gone; sealed as nothing handed in
        if fd is not None:
            try:
                for name in sorted(os.listdir(fd)):
                    data = read_regular(fd, name, ANSWER_LIMIT)
                    if data is None or name.startswith("."):
                        continue
                    write_root(os.path.join(folder, name), data)
                    files[name] = hashlib.sha256(data).hexdigest()
            finally:
                os.close(fd)
        sealed = at.isoformat(timespec="seconds")
        q = load_proposal(x["number"])
        check = prediction_check(os.path.join(folder, "预测.json") if "预测.json" in files else None)
        manifest = {"version": 1, "number": x["number"], "kind": q["kind"], "format": q["format"],
                    "format_status": q["format_status"], "question": q["question"], "measure": q["measure"],
                    "window_days": q["window_days"], "deadline": q["deadline"], "received_at": x["at"],
                    "sealed_at": sealed, "examinee": q["examinee"], "files": files, "prediction": check}
        write_root(os.path.join(folder, "manifest.json"), json.dumps(manifest, ensure_ascii=False, indent=1))
        room = workspace_dir(ROOM, x["number"])
        try:
            lines = [f"- {n}：sha256 {h}" for n, h in files.items()] or ["- 没交卷"]
            lines.append(f"- 预测.json：{check['items']} 条，能算分" if check["ok"] else f"- 预测.json 不能算分：{check['problem']}")
            write_into(room, "已封存.md", f"# 已封存 {x['number']}\n\nroot 在 {sealed} 封存，之后改的不算。\n\n" + "\n".join(lines) + "\n")
        finally:
            os.close(room)
        x["sealed"], x["sealed_files"] = sealed, len(files)
        save_state(state)
        print(f"封存 {x['number']}：{len(files)} 个文件")


def cmd_snapshot(args):
    db = sqlite3.connect(f"file:{EXPORT_DB}?mode=ro", uri=True)
    try:
        rows = db.execute("SELECT drama_title, online_title, spend_fen, spend_through, fetched_at FROM drama_spend "
                          "ORDER BY drama_title").fetchall()
    except sqlite3.OperationalError as e:
        raise Stop(f"读不到剧壳消耗表：{e}")
    finally:
        db.close()
    through = max((r[3] for r in rows if r[3]), default=None)
    if through is None:
        raise Stop("剧壳消耗表是空的，或者没有一行写了算到哪天")
    path = os.path.join(SPEND, f"{through}.json")
    if os.path.exists(path):
        print(f"剧壳消耗表没更新：还是算到 {through} 的那份")
        return
    os.makedirs(SPEND, mode=0o700, exist_ok=True)
    seen_path = os.path.join(SPEND, "first-seen.json")
    first = load_json(seen_path, "")["dramas"] if os.path.exists(seen_path) else None
    earlier = sorted(n[:-5] for n in os.listdir(SPEND) if re.fullmatch(r"\d{4}-\d{2}-\d{2}\.json", n) and n[:-5] < through)
    gap = (datetime.date.fromisoformat(through) - datetime.date.fromisoformat(earlier[-1])).days if earlier else None
    fresh = {r[0]: {"first_through": through, "taken_on": today().isoformat(), "before_snapshots": first is None,
                    "gap_days": gap} for r in rows}
    seen = fresh if first is None else {**fresh, **first}
    keys = ("drama_title", "online_title", "spend_fen", "spend_through", "fetched_at")
    write_root(path, json.dumps({"version": 1, "spend_through": through, "taken_at": now(),
                                 "fetched_at": max((r[4] for r in rows if r[4]), default=None),
                                 "rows": [dict(zip(keys, r)) for r in rows]}, ensure_ascii=False))
    write_root(seen_path, json.dumps({"version": 1, "dramas": seen}, ensure_ascii=False, indent=0))
    print(f"剧壳消耗快照：{len(rows)} 部，算到 {through}")


def sha(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def ab_log(event, **fields):
    """Append one event to the root-only AB log (`ab-log.jsonl`, root 0600)."""
    fd = os.open(AB_LOG, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    with os.fdopen(fd, "a", encoding="utf-8") as f:
        f.write(json.dumps({"at": now(), "event": event, **fields}, ensure_ascii=False) + "\n")


def capability_items(st):
    """The capability entries (dicts with `name`, `kind`, `description`, `content`) of a Bot state."""
    items = st.get("capabilities")
    items = items.get("items", items) if isinstance(items, dict) else items
    items = list(items.values()) if isinstance(items, dict) else (items or [])
    return [c for c in items if isinstance(c, dict) and isinstance(c.get("name"), str)]


def live_skills():
    """Skill name -> capability entry, read from cloud Muse's own Bot state (never written here)."""
    try:
        st = load_json(BOTS, "Bot 状态")
    except ValueError as e:
        raise Stop(f"Bot 状态读不了（{e}），下一轮再试")
    return {c["name"]: c for c in capability_items(st)}


def load_ab_skills():
    """Root's list of skills that can be examined (`ab-skills.json`, version 1); an empty list before the first one is added."""
    if not os.path.exists(AB_SKILLS):
        return {"version": 1, "updated_at": None, "skills": []}
    d = load_json(AB_SKILLS, "能考的技能名单")
    if d.get("version") != 1 or not isinstance(d.get("skills"), list):
        raise Stop(f"{AB_SKILLS} 不是第 1 版能考的技能名单")
    return d


def root_dir(parent_fd, name, mode=0o755):
    """Descriptor of root's directory `name` under `parent_fd`, made with `mode` when missing; a symlink or a folder that is
    not root's stops, because Bots could then change what root publishes there."""
    try:
        os.mkdir(name, mode, dir_fd=parent_fd)
    except FileExistsError:
        pass  # FileExistsError: made by an earlier run; open_dir refuses a symlink and the owner check below the rest
    fd = open_dir(parent_fd, name)
    if os.fstat(fd).st_uid != ROOT_UID:
        os.close(fd)
        raise Stop(f"{name} 已经有了，但不是 root 的；先看是谁建的")
    return fd


def unchanged(dir_fd, name, text):
    """Whether regular file `name` in `dir_fd` already holds exactly `text`; a missing file or a symlink never does."""
    try:
        return read_regular(dir_fd, name, max(len(text.encode("utf-8")), 1)) == text.encode("utf-8")
    except FileNotFoundError:
        return False  # FileNotFoundError: not written yet


def publish_skills(ws, listing, live):
    """Write the Bots' read-only copies: `tools/ab-skills.json` and each listed skill's text as `tools/ab-skills/<name>.md`
    (root 0644, exactly the capability's content in UTF-8, so its SHA-256 is a candidate's `base_sha256`)."""
    tools = open_dir(ws, TOOLS)
    try:
        data = json.dumps(listing, ensure_ascii=False, indent=1) + "\n"
        if not unchanged(tools, "ab-skills.json", data):
            write_into(tools, "ab-skills.json", data, mode=0o644, owner=False)
        mirror = root_dir(tools, MIRROR)
        try:
            for s in listing["skills"]:
                text = (live.get(s["name"]) or {}).get("content") or ""
                if not unchanged(mirror, f"{s['name']}.md", text):
                    write_into(mirror, f"{s['name']}.md", text, mode=0o644, owner=False)
        finally:
            os.close(mirror)
    finally:
        os.close(tools)


def save_ab_skills(listing, ws, live):
    listing["updated_at"] = now()
    write_root(AB_SKILLS, json.dumps(listing, ensure_ascii=False, indent=1) + "\n")
    publish_skills(ws, listing, live)


def hidden_marks():
    """(names, ids) of every drama the console still hides (an exam or learning entry not opened): its 剧壳 ids, and the
    names and work ids that root's exam list and the schedule give for it. None of them may appear in a candidate."""
    hidden = {s for row in console_rows() if not row["opened_at"] for s in row["shells"]}
    names, ids = set(), set(hidden)
    for e in (load_json(LIST, "考试名单") if os.path.exists(LIST) else {}).get("entries", []):
        if {str(s) for s in e.get("shells") or [e.get("shell")]} & hidden:
            names.update([*(e.get("names") or []), e.get("title") or ""])
            ids.update(w.split(":", 1)[-1] for w in e.get("works") or [])
    for shell, d in (load_json(SCHEDULE, "排期") if os.path.exists(SCHEDULE) else {}).get("dramas", {}).items():
        if shell in hidden:
            names.update([d.get("title") or "", d.get("hongguoTitle") or ""])
            ids.add(str(d.get("hongguo") or ""))
    return {n.strip() for n in names if len(n.strip()) >= 2}, {i for i in ids if len(i) >= 3}


def has_marks(text, marks):
    names, ids = marks
    return any(n in text for n in names) or any(re.search(rf"(?<!\d){re.escape(i)}(?!\d)", text) for i in ids)


def check_evidence(c, marks):
    """The candidate's evidence paths, each a regular file under `知识库/考后/` that names no hidden drama; raises Reject.
    Only muse-skill-evolution may hand in without evidence, and then it names its review."""
    paths = c.get("evidence")
    if not isinstance(paths, list) or not all(isinstance(p, str) for p in paths):
        raise Reject("evidence 要是路径列表")
    if not paths:
        if c.get("by") != "muse-skill-evolution" or not isinstance(c.get("review"), str) or not c["review"]:
            raise Reject("材料没开放：要写 evidence（知识库/考后/ 下面已开放的文件）")
        return []
    base = os.path.realpath(os.path.join(WORKSPACE_PARENT, WORKSPACE_NAME, "知识库", "考后"))
    for p in paths:
        parts = p.split("/")
        if len(parts) < 4 or parts[:2] != ["知识库", "考后"] or any(x in ("", ".", "..") for x in parts):
            raise Reject("材料没开放：evidence 要在 知识库/考后/ 下面")
        full = os.path.join(WORKSPACE_PARENT, WORKSPACE_NAME, *parts)
        if has_marks(p, marks) or not os.path.realpath(full).startswith(base + "/") or not os.path.isfile(full):
            raise Reject("材料没开放")
    return paths


ACTIVE = ("locked", "drawn")
STATUS_WORDS = {"locked": "等下一部", "drawn": "在考", "adopted": "已上线", "retired": "已退回", "stale": "技能变了，作废"}
RESULT_WORDS = {"win": "赢", "loss": "输", "tie": "平"}


def take_candidate(c, state, listing, live, marks):
    """Check a skill candidate against the seven receiving rules, lock it and keep its A (live) and B (candidate) texts;
    returns its id. Raises Reject."""
    if not isinstance(c, dict) or c.get("version") != 1 or c.get("kind") != "skill-candidate":
        raise Reject("要 version 1、kind skill-candidate")
    entry = next((s for s in listing["skills"] if s["name"] == c.get("skill")), None)
    if entry is None or entry["name"] not in live:
        raise Reject("不在能考的名单里")
    current = live[entry["name"]].get("content") or ""
    for k in ("old", "new"):
        v = c.get(k)
        if not isinstance(v, str) or not v.strip() or len(v) > AB_TEXT_LIMIT or "\0" in v:
            raise Reject(f"{k} 要是 1 到 {AB_TEXT_LIMIT} 字的文字")
    old, new = c["old"], c["new"]
    if old == new:
        raise Reject("new 和 old 一样")
    shrink = c.get("shrink", False)
    if not isinstance(shrink, bool):
        raise Reject("shrink 要是 true 或 false")
    if shrink and len(new) >= len(old):
        raise Reject("瘦身候选的 new 要比 old 短")
    if c.get("base_sha256") != sha(current):
        raise Reject("技能已经更新，按新版重出")
    if current.count(old) != 1:
        raise Reject("old 找不到或不唯一")
    why, expect, by = _text(c, "why"), _text(c, "expect"), _text(c, "by")
    if len(why) > 300 or len(expect) > 120:
        raise Reject("why 最多 300 字，expect 最多 120 字")
    evidence = check_evidence(c, marks)
    cands = state["ab"]["candidates"]
    if any(x["skill"] == entry["name"] and x["status"] in ACTIVE for x in cands):
        raise Reject("已有一条在考")
    if any(r.get("old") == old and r.get("new") == new for r in entry.get("retired", [])):
        raise Reject("这条输过两次")
    if any(has_marks(t, marks) for t in (old, new, why, expect)):
        raise Reject("带了考题信息")
    full = sha("\0".join([entry["name"], c["base_sha256"], old, new]))
    cid = full[:12]
    if any(x["id"] == cid for x in cands):
        raise Reject("这条已经交过")
    texts = os.path.join(AB_TEXTS, cid)
    os.makedirs(texts, mode=0o700, exist_ok=True)
    write_root(os.path.join(texts, "A.md"), current)
    write_root(os.path.join(texts, "B.md"), current.replace(old, new, 1))
    cands.append({"id": cid, "sha256": full, "skill": entry["name"], "exam": entry.get("exam"), "base": c["base_sha256"],
                  "old": old, "new": new, "why": why, "expect": expect, "evidence": evidence, "by": by,
                  "review": c.get("review"), "locked_at": now(), "status": "locked", "wins": [], "losses": 0, "ties": 0,
                  "rounds": [], **({"shrink": True} if shrink else {})})
    ab_log("locked", candidate=cid, skill=entry["name"], base_sha256=c["base_sha256"], by=by)
    return cid


def receive_candidates(ws, state, listing, live):
    """Take every `skill-*.json` in the inbox, write its receipt to `.exam-drop-done/<name>` (root 0644) and remove it."""
    inbox = inbox_dir(ws)
    done = root_dir(ws, DONE)
    try:
        names = sorted(n for n in os.listdir(inbox) if n.startswith(CANDIDATE_PREFIX) and n.endswith(".json"))
        marks = hidden_marks() if names else None
        for name in names:
            data = read_regular(inbox, name, PROPOSAL_LIMIT)
            receipt = hashlib.sha256(data or b"").hexdigest()[:10]
            ab_log("received", file=name, receipt=receipt)
            try:
                if data is None:
                    raise Reject("不是 256 KB 以内的普通文件")
                try:
                    c = json.loads(data.decode("utf-8"))
                except (UnicodeDecodeError, ValueError):
                    raise Reject("不是 UTF-8 的 JSON")
                out = {"status": "accepted", "candidate": take_candidate(c, state, listing, live, marks), "reason": ""}
            except Reject as e:
                out = {"status": "rejected", "candidate": "", "reason": str(e)}
                ab_log("rejected", file=name, receipt=receipt, reason=str(e))
            write_into(done, name, json.dumps({"version": 1, "file": name, "receipt": receipt, **out}, ensure_ascii=False) + "\n",
                       mode=0o644, owner=False)
            os.unlink(name, dir_fd=inbox)
            save_state(state)
            print(f"技能候选 {name}：{out['status']} {out['candidate'] or out['reason']}")
    finally:
        os.close(done)
        os.close(inbox)


def ab_pool(state, sched):
    """Learning dramas an AB round may draw: in learnOrder, never on the learning sheet (so from the second on), held by the
    console as a learning entry not opened (its original stays hidden), with an original, and never drawn, examined,
    proposed, found touched or excluded."""
    waiting = {s for shells, opened in console_entries("learn") if not opened for s in shells}
    out = ({x["shell"] for x in state["learned"]} | {x["shell"] for x in state["slips"]} | {r["shell"] for r in state["ab"]["rounds"]}
           | {x["shell"] for x in state["touched"]} | assigned_shells(state) | set(sched.get("excluded", [])))
    return [s for s in sched["learnOrder"] if s in waiting and s not in out and s in sched["dramas"]
            and os.path.isdir(os.path.join(ORIGINALS, f"剧壳-{s}"))]


def ab_episodes(listing, skill):
    entry = next(s for s in listing["skills"] if s["name"] == skill)
    a, b = (int(x) for x in entry.get("episodes", "1-10").split("-"))
    return a, b


def script_episodes(drama, episodes):
    """The episodes of `episodes` (first, last) that schedule.json's `scriptEpisodes` says are in script format, in order.
    For 全部, for none given, or for a value that cannot be read, that is all of them, as the learning opener compares.
    Episodes whose original is prose stay out of a score: the score tool would count every line there as missed."""
    a, b = episodes
    span = range(a, b + 1)
    text = str(drama.get("scriptEpisodes") or "").strip()
    if not text or text == "全部":
        return list(span)
    keep = set()
    for part in text.replace("、", ",").replace("，", ",").replace("–", "-").replace("—", "-").split(","):
        m = re.fullmatch(r"\s*(\d{1,4})(?:-(\d{1,4}))?\s*", part)
        if not m:
            return list(span)  # an unreadable range scores the whole span, as the learning opener compares the whole drama
        keep.update(range(int(m[1]), int(m[2] or m[1]) + 1))
    return [ep for ep in span if ep in keep]


def episode_ranges(eps):
    """Ascending episode numbers as the score tool's --episodes text, such as 1,3,6-10."""
    out, start = [], None
    for i, ep in enumerate(eps):
        start = ep if start is None else start
        if i + 1 == len(eps) or eps[i + 1] != ep + 1:
            out.append(str(ep) if start == ep else f"{start}-{ep}")
            start = None
    return ",".join(out)


def scored_episodes(rnd, sched, listing):
    """The --episodes text a round is scored and reviewed on: fixed when it is drawn, so both passes count the same
    episodes; a round drawn before rounds kept it gets it from the schedule now."""
    if "scored" not in rnd:
        rnd["scored"] = episode_ranges(script_episodes(sched["dramas"][rnd["shell"]], ab_episodes(listing, rnd["skill"])))
    return rnd["scored"]


def ab_sheet(rnd, side, drama, episodes):
    a, b = episodes
    folder = f"{rnd['number']}-{side}"
    title = drama["hongguoTitle"].replace("/", "／")
    return (f"# 考试单 · {rnd['number']}（{side} 遍）\n\n"
            f"- 剧名：{title}\n- 剧壳编号：{rnd['shell']}\n- 红果编号：{drama['hongguo']}\n"
            f"- 做第 {a} 到第 {b} 集，一集一个 `第N集.md`，放在 `{PRODUCTION}/{folder}/episodes/`。\n"
            f"- 这一遍的转写技能就是 `{PRODUCTION}/{folder}/技能.md`：照它做，不加载 {rnd['skill']}，也不看别的写法。\n"
            f"- 开工前落放行记录，note 写「{folder}」。\n"
            f"- 做完在 `{PRODUCTION}/{folder}/` 写 `{HANDIN}`（一行交卷时间）。root 收到就请打分，打完分把文件夹挪走，"
            "然后才发下一遍；分数只有数字，不告诉你。\n\n"
            "这部是考题，原稿藏着：不去剧本库、剧壳或网上找这部的稿子，不看别的文件夹、别的遍和 考务/ 里的东西。"
            "不入剧本库，不写进知识库。\n")


def ab_text(cid, letter):
    return open(os.path.join(AB_TEXTS, cid, f"{letter}.md"), encoding="utf-8").read()


def hand_out(rnd, side, sched, listing, ws):
    """Make `转写生产/<number>-<side>/` with root's `技能.md` and an empty `episodes/`, and write the side's sheet into
    `考场/<number>/考试单.md`."""
    folder = f"{rnd['number']}-{side}"
    prod = workspace_dir(PRODUCTION)
    try:
        fd = make_dir(prod, folder)
        try:
            write_into(fd, "技能.md", ab_text(rnd["candidate"], rnd["map"][side]), mode=0o644, owner=False)
            os.close(make_dir(fd, "episodes"))
        finally:
            os.close(fd)
    finally:
        os.close(prod)
    room = make_dir(ws, ROOM)
    try:
        fd = make_dir(room, rnd["number"])
        try:
            write_into(fd, "考试单.md", ab_sheet(rnd, side, sched["dramas"][rnd["shell"]], ab_episodes(listing, rnd["skill"])))
        finally:
            os.close(fd)
    finally:
        os.close(room)
    ab_log("slip", candidate=rnd["candidate"], number=rnd["number"], side=side)


def draw(cand, state, sched, listing, ws, report):
    """Draw a random learning drama for a locked candidate and hand out its X pass; returns the round, or None when no
    drama is left. A drama the touch check finds touched is recorded and skipped; a drama whose original is a script in
    none of the skill's episodes is never drawn."""
    span = ab_episodes(listing, cand["skill"])
    pool = [s for s in ab_pool(state, sched) if script_episodes(sched["dramas"][s], span)]
    while pool:
        shell = pool.pop(secrets.randbelow(len(pool)))
        why = touches(report, shell)
        if why:
            state["touched"].append({"shell": shell, "date": today().isoformat(), "since": sched["drawDay"], "why": why})
            continue
        prefix = f"AB-{today().strftime('%Y%m%d')}-"
        n = max([int(r["number"][len(prefix):]) for r in state["ab"]["rounds"] if r["number"].startswith(prefix)], default=0) + 1
        first = "AB"[secrets.randbelow(2)]
        rnd = {"number": f"{prefix}{n}", "candidate": cand["id"], "skill": cand["skill"], "shell": shell, "family": shell,
               "drawn_at": now(), "map": {"X": first, "Y": "B" if first == "A" else "A"}, "stage": "X", "scores": {},
               "scored": episode_ranges(script_episodes(sched["dramas"][shell], span))}
        state["ab"]["rounds"].append(rnd)
        cand["status"] = "drawn"
        cand["rounds"].append(rnd["number"])
        ab_log("drawn", candidate=cand["id"], number=rnd["number"], shell=shell, family=shell, scored=rnd["scored"])
        hand_out(rnd, "X", sched, listing, ws)
        return rnd
    return None


def score_rows():
    """Every whole row of the score service's log, oldest first."""
    if not os.path.exists(SCORE_LOG):
        return []
    rows = []
    for line in open(SCORE_LOG, encoding="utf-8"):
        try:
            rows.append(json.loads(line))
        except ValueError:
            continue  # ValueError: a line cut short by a crash of the score service; the next line is whole again
    return rows


def request_score(folder, shell, episodes):
    """Queue a score request for `转写生产/<folder>` over `episodes` (--episodes text, 1,3,6-10) as root; returns the request
    id the score tool prints."""
    r = subprocess.run(["/usr/bin/python3", "-I", SCORE_TOOL, "request", folder, "--shell", shell, "--production",
                        "--episodes", episodes, "--by", "exam-ops"], capture_output=True, text=True, timeout=120)
    m = re.search(r"\b\d{8}T\d{6}Z?-[0-9a-f]{6,}\b", r.stdout + r.stderr)
    if r.returncode or not m:
        raise Stop(f"请打分没成功：{(r.stdout + r.stderr).strip()[-300:]}")
    return m.group()


def move_to_held(folder):
    """Move `转写生产/<folder>` into today's held folder the way hold does; returns where it is now, None if it is gone."""
    for day in sorted(os.listdir(HELD), reverse=True) if os.path.isdir(HELD) else []:
        if os.path.lexists(os.path.join(HELD, day, folder)):
            return os.path.join(HELD, day, folder)
    src = workspace_dir(PRODUCTION)
    try:
        if not exists_in(src, folder):
            return None
        dest = os.path.join(HELD, today().isoformat())
        os.makedirs(dest, mode=0o700, exist_ok=True)
        dfd = os.open(dest, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            os.rename(folder, folder, src_dir_fd=src, dst_dir_fd=dfd)
        finally:
            os.close(dfd)
        with open(os.path.join(dest, "MOVED.txt"), "a", encoding="utf-8") as f:
            f.write(f"{now()} {PRODUCTION}/{folder}\n")
        return os.path.join(dest, folder)
    finally:
        os.close(src)


def handed_in(folder):
    """mtime of `转写生产/<folder>/交卷.md`; None when it is not handed in."""
    try:
        fd = workspace_dir(PRODUCTION, folder)
    except OSError:
        return None
    try:
        return os.stat(HANDIN, dir_fd=fd, follow_symlinks=False).st_mtime
    except FileNotFoundError:
        return None
    finally:
        os.close(fd)


def give_review(rnd, ws):
    """Copy both scored passes' episodes into `考务/<number>/X|Y/` and write `待盲评.md`, which never says which pass is new."""
    desk = open_dir(ws, DESK)
    try:
        fd = make_dir(desk, rnd["number"])
        try:
            for side in ("X", "Y"):
                src = os.path.join(rnd["held"].get(side) or "/nonexistent", "episodes")
                out = make_dir(fd, side)
                try:
                    if os.path.isdir(src) and not os.path.islink(src):
                        sfd = os.open(src, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
                        try:
                            for name in sorted(os.listdir(sfd)):
                                data = read_regular(sfd, name, ANSWER_LIMIT) if name.endswith(".md") else None
                                if data is not None:
                                    write_into(out, name, data.decode("utf-8", "replace"))
                        finally:
                            os.close(sfd)
                finally:
                    os.close(out)
            s, (a, b) = rnd["scores"], rnd["episodes"]
            only = "" if rnd["scored"] == f"{a}-{b}" else (
                f"- 原稿只有第 {rnd['scored'].replace('-', '–').replace(',', '、')} 集是剧本，其余几集是散文：打分只算这几集，"
                "盲评也只比这几集。\n")
            write_into(fd, "待盲评.md", (
                f"# 待盲评 · {rnd['number']}\n\n"
                f"- 原稿：剧壳编号 {rnd['shell']} 的原稿，第 {a} 到第 {b} 集，在管理台剧本库里读"
                "（考务在阅卷 Bot 名单上才读得到；读不到就在 考务/盲评暂停.md 记一行，先不评）。\n"
                f"{only}"
                f"- 两遍：`考务/{rnd['number']}/X/`、`考务/{rnd['number']}/Y/`。两遍的转写技能一新一旧，哪遍是新的只有 root 知道。\n"
                f"- 打分（只有数字）：X {s.get('X')}，Y {s.get('Y')}\n\n"
                f"对着原稿逐集看两遍，写 `考务/{rnd['number']}/{REVIEW_FILE}`，开头照这个格式，写完不再改：\n\n"
                f"```\n---\nnumber: {rnd['number']}\nbetter: X        # X、Y 或 平\nfewer: [分类名]   # 好的那遍少了哪几类错（照 learning-set-review 的分类）\n"
                "more: [分类名]    # 好的那遍多了哪几类错\nscores_agree: true\n---\n```\n\n"
                "正文每集一两句。scores_agree 写 false 时写清为什么不跟分数走。root 读到 better 才揭开哪遍是新的。\n"))
        finally:
            os.close(fd)
    finally:
        os.close(desk)


def read_review(number):
    """The front matter of `考务/<number>/盲评.md` as a dict; None until it has a valid `better`."""
    try:
        fd = workspace_dir(DESK, number)
    except OSError:
        return None
    try:
        data = read_regular(fd, REVIEW_FILE, PROPOSAL_LIMIT)
    finally:
        os.close(fd)
    m = re.match(r"\A\s*---\n(.*?)\n---", (data or b"").decode("utf-8", "replace"), re.S)
    if not m:
        return None
    fields = {}
    for line in m.group(1).splitlines():
        k, sep, v = line.partition(":")
        if sep:
            fields[k.strip()] = v.split("#", 1)[0].strip()
    return fields if fields.get("better") in ("X", "Y", "平") else None


def muse_cloud_property(name):
    """One systemd property of muse-cloud.service, such as `InvocationID`, which is new at every start."""
    return subprocess.run(["systemctl", "show", "muse-cloud", "-p", name, "--value"],
                          capture_output=True, text=True).stdout.strip()


def journal_launch_token(since):
    """The newest launch token muse-cloud printed since `since`, or None when the journal no longer holds one."""
    host, port = MUSE_API
    log = subprocess.run(["journalctl", "-u", "muse-cloud", "--since", since, "--no-pager", "-o", "cat"],
                         capture_output=True, text=True).stdout
    found = re.findall(r"http://%s:%d/\?token=[^\s]+" % (re.escape(host), port), log)
    return found[-1].split("token=", 1)[1] if found else None


def launch_token():
    """The launch token of the current muse-cloud run. The service prints it once at start and the journal drops old
    lines (the 12-05 start's line was gone two days later), so the cached copy for this run is used when there is one;
    otherwise the journal is read and the token is kept in LAUNCH_TOKEN (root 0600, with the run's InvocationID) for the
    rest of the run. team_sprint.py keeps and reads the same file."""
    run = muse_cloud_property("InvocationID")
    try:
        with open(LAUNCH_TOKEN, encoding="utf-8") as f:
            cached_run, _, cached = f.read().strip().partition(" ")
    except OSError:  # no cache yet: read the journal
        cached_run = cached = ""
    if run and cached_run == run and cached:
        return cached
    stamp = muse_cloud_property("ActiveEnterTimestamp")
    since = re.sub(r"^\w{3} ", "", stamp).rsplit(" ", 1)[0]
    found = journal_launch_token(since)
    if found is None:
        raise Stop("journal 里没有云上 Muse 这次启动的 token，也没有留下这次启动的")
    if run:
        tmp = f"{LAUNCH_TOKEN}.{os.getpid()}"
        try:
            os.makedirs(os.path.dirname(LAUNCH_TOKEN), mode=0o700, exist_ok=True)
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(f"{run} {found}\n")
            os.replace(tmp, LAUNCH_TOKEN)
        except OSError:  # a cache that cannot be written only costs the next run a journal read
            try:
                os.unlink(tmp)
            except OSError:  # the partial file was never created
                pass
    return found


def keep_launch_token():
    """Keep this run's launch token while the journal still has its line; a missing one is reported, never fatal."""
    try:
        launch_token()
    except Stop as e:
        print(f"没有留下云上 Muse 的登录令牌：{e}", file=sys.stderr)


def muse_call(endpoint, payload):
    """One call to cloud Muse's Bot API as its owner, the way team_sprint.py calls it: the launch token of muse-cloud's
    current run is exchanged for the session cookie, and neither is printed."""
    import http.client
    host, port = MUSE_API
    conn = http.client.HTTPConnection(host, port, timeout=30)
    conn.request("GET", "/?token=" + launch_token())
    r = conn.getresponse()
    r.read()
    jar = "; ".join(h.split(";", 1)[0] for k, h in r.getheaders() if k.lower() == "set-cookie")
    if not jar:
        raise Stop(f"换 token 没拿到 cookie（HTTP {r.status}）")
    conn = http.client.HTTPConnection(host, port, timeout=180)
    conn.request("POST", "/api/bot", body=json.dumps({"endpoint": endpoint, "payload": payload}),
                 headers={"Host": f"{host}:{port}", "Content-Type": "application/json", "Cookie": jar})
    data = json.loads(conn.getresponse().read().decode("utf-8", "replace"))
    if not data.get("ok"):
        err = data.get("error", {})
        raise Stop(f"{endpoint}: {err.get('code')}: {err.get('message')}")
    return data["value"]


def save_skill(name, text):
    """Replace a skill's content through the Bot API (its kind and description unchanged) and read it back."""
    cap = live_skills()[name]
    muse_call("capability-save", {"name": name, "kind": cap.get("kind") or "skill", "description": cap.get("description") or "",
                                  "content": text})
    if next((c.get("content") for c in capability_items(muse_call("state", {})) if c["name"] == name), None) != text:
        raise Stop(f"{name} 上线后回读对不上，请人看一眼")


def keep_version(name, text):
    """Keep `text` as `skill-versions/<name>/<sha256>.md` (root 0600); returns the hash."""
    folder = os.path.join(VERSIONS, name)
    os.makedirs(folder, mode=0o700, exist_ok=True)
    path = os.path.join(folder, f"{sha(text)}.md")
    if not os.path.exists(path):
        write_root(path, text)
    return sha(text)


def adopt(cand, listing, ws):
    """Wins on two families: write the candidate's replacement into the live skill, the replaced text kept for ab-revert.
    When the live skill changed so that `old` no longer occurs exactly once, the candidate is stale instead."""
    current = live_skills()[cand["skill"]].get("content") or ""
    cand["settled"] = today().isoformat()
    if current.count(cand["old"]) != 1:
        cand["status"] = "stale"
        ab_log("stale", candidate=cand["id"], skill=cand["skill"], reason="技能已经变了，old 找不到或不唯一")
        return
    new = current.replace(cand["old"], cand["new"], 1)
    previous = keep_version(cand["skill"], current)
    keep_version(cand["skill"], new)
    save_skill(cand["skill"], new)
    cand["status"], cand["version"] = "adopted", sha(new)
    ab_log("adopted", candidate=cand["id"], skill=cand["skill"], version=sha(new), previous=previous,
           rebased=sha(current) != cand["base"])
    publish_skills(ws, listing, live_skills())


def retire(cand, listing, ws):
    """Two losses: put (old, new) on the skill's retired list, so the same replacement is never taken again."""
    entry = next(s for s in listing["skills"] if s["name"] == cand["skill"])
    entry.setdefault("retired", []).append({"candidate": cand["id"], "old": cand["old"], "new": cand["new"]})
    save_ab_skills(listing, ws, live_skills())
    cand["status"], cand["settled"] = "retired", today().isoformat()
    ab_log("retired", candidate=cand["id"], skill=cand["skill"])


def settle(cand, state, result, family, number, listing, ws, **fields):
    """Count one result for a candidate, then adopt it after wins on two families, retire it after two losses, or let it be
    drawn again once no round of it is still running. A result for a candidate already settled is logged, not counted."""
    if cand["status"] not in ACTIVE:
        ab_log("outcome", candidate=cand["id"], skill=cand["skill"], number=number, family=family, result=result,
               counted=False, **fields)
        return
    if result == "win" and family not in cand["wins"]:
        cand["wins"].append(family)
    cand["losses"] += result == "loss"
    cand["ties"] += result == "tie"
    ab_log("outcome", candidate=cand["id"], skill=cand["skill"], number=number, family=family, result=result,
           wins=len(cand["wins"]), losses=cand["losses"], **fields)
    if len(cand["wins"]) >= 2:
        adopt(cand, listing, ws)
    elif cand["losses"] >= 2:
        retire(cand, listing, ws)
    else:
        running = any(r["candidate"] == cand["id"] and r["stage"] != "done" for r in state["ab"]["rounds"])
        cand["status"] = "drawn" if running else "locked"


def advance(rnd, cand, state, sched, listing, ws, rows):
    """Move one round on by one step: request a score after hand-in, hand out Y after X is scored, set the blind review
    after Y is scored, and reveal and settle once 考务's review has `better`."""
    stage = rnd["stage"]
    if stage in ("X", "Y"):
        folder = f"{rnd['number']}-{stage}"
        mine = [r for r in rows if r.get("folder") == folder and r.get("source") == "production"]
        scored = [r for r in mine if r.get("status") == "scored"]
        if scored:
            rnd["scores"][stage] = scored[-1].get("total")
            rnd["request"], rnd["handed_in"] = None, 0
            ab_log("scored", candidate=rnd["candidate"], number=rnd["number"], side=stage, total=rnd["scores"][stage])
            rnd.setdefault("held", {})[stage] = move_to_held(folder)
            if stage == "X":
                rnd["stage"] = "Y"
                hand_out(rnd, "Y", sched, listing, ws)
            else:
                rnd["stage"], rnd["episodes"] = "review", list(ab_episodes(listing, rnd["skill"]))
                scored_episodes(rnd, sched, listing)
                give_review(rnd, ws)
            return
        asked = rnd.get("request")
        failed = [r for r in mine if asked and r.get("id") == asked and r.get("status") in ("rejected", "failed")]
        if failed:
            room = workspace_dir(ROOM, rnd["number"])
            try:
                append_into(room, "打分回执.md", f"- {now()[:16]} {stage} 遍没打上分：{failed[-1].get('reason')}。改好后重写 {HANDIN}。\n")
            finally:
                os.close(room)
            rnd["request"] = None
            return
        when = handed_in(folder)
        if not asked and when is not None and when > rnd.get("handed_in", 0):
            rnd["request"], rnd["handed_in"] = request_score(folder, rnd["shell"], scored_episodes(rnd, sched, listing)), when
        return
    review = read_review(rnd["number"])
    if review is None:
        return
    better = review["better"]
    result = "tie" if better == "平" else "win" if rnd["map"][better] == "B" else "loss"
    if result == "tie" and cand.get("shrink"):
        result = "win"  # a shorter text that the blind review does not rank lower is kept
    rnd["stage"], rnd["better"] = "done", better
    ab_log("verdict", candidate=rnd["candidate"], number=rnd["number"], better=better,
           fewer=review.get("fewer"), more=review.get("more"), scores_agree=review.get("scores_agree"))
    ab_log("revealed", candidate=rnd["candidate"], number=rnd["number"], map=rnd["map"])
    settle(cand, state, result, rnd["family"], rnd["number"], listing, ws, map=rnd["map"], score=rnd["scores"], better=better,
           **({"shrink": True} if cand.get("shrink") else {}))
    new_side = next(k for k, v in rnd["map"].items() if v == "B")
    desk = workspace_dir(DESK, rnd["number"])
    try:
        write_into(desk, "结果.md", (
            f"# 结果 · {rnd['number']}\n\n- 新技能是 {new_side} 遍；分数 X {rnd['scores'].get('X')}，Y {rnd['scores'].get('Y')}；"
            f"考务判 {better}，这一部算{RESULT_WORDS[result]}{'（瘦身候选：不输就算赢）' if cand.get('shrink') and better == '平' else ''}。\n"
            f"- 候选 {cand['id']}（{cand['skill']}）：赢过 {len(cand['wins'])} 部、输 {cand['losses']} 次，现在{STATUS_WORDS[cand['status']]}。\n"
            f"- 照这份写 知识库/考务/技能对照/{cand['skill']}.md 的这一轮（考试期间只写题号）。\n"))
    finally:
        os.close(desk)


def sunday_results(state, listing, ws, rows):
    """Settle the Sunday exam for the candidate its sheet carried: passes 1 and 2 use the live skill (A), 3 and 4 the
    candidate (B); 3>1 and 4>2 is a win, 3<1 and 4<2 a loss, anything else a tie (a shrink candidate wins on 3>=1 and 4>=2). A pass still unscored three days after
    the exam ends it without a result."""
    totals = {}
    for r in rows:
        if r.get("status") == "scored" and r.get("source") == "production" and isinstance(r.get("folder"), str):
            totals[r["folder"]] = r.get("total")
    for slip in state["slips"]:
        if not slip.get("candidate") or slip.get("ab_done") or not slip.get("passes"):
            continue
        cand = next((c for c in state["ab"]["candidates"] if c["id"] == slip["candidate"]), None)
        if cand is None:
            continue
        got = [totals.get(f"{slip['passes']}-第{n}遍") for n in (1, 2, 3, 4)]
        if None in got or not all(isinstance(t, (int, float)) for t in got):
            if today() > datetime.date.fromisoformat(slip["date"]) + datetime.timedelta(days=3):
                slip["ab_done"] = "缺遍，不算"
                ab_log("outcome", candidate=cand["id"], skill=cand["skill"], number=slip.get("number") or f"转写-{slip['date']}",
                       family=slip["shell"], result="none", counted=False, score=got)
            continue
        t1, t2, t3, t4 = got
        result = "win" if t3 > t1 and t4 > t2 else "loss" if t3 < t1 and t4 < t2 else "tie"
        if cand.get("shrink") and t3 >= t1 and t4 >= t2:
            result = "win"  # a shorter text that scores no lower on either pass is kept
        slip["ab_done"] = now()
        settle(cand, state, result, slip["shell"], slip.get("number") or f"转写-{slip['date']}", listing, ws, score=got,
               **({"shrink": True} if cand.get("shrink") else {}))


def status_files(state, listing, ws):
    """`转写监督/在考候选.md` for the Sunday exam (each 转写 candidate under test, with its full text) and
    `转写监督/技能对照.md` for the morning report; ids only, never a drama name."""
    cands = state["ab"]["candidates"]
    active = [c for c in cands if c["status"] in ACTIVE]
    exam = [c for c in active if c.get("exam") == "转写"]
    trying = "\n".join(f"## 候选 {c['id']}（{c['skill']}）\n\n第 3、4 遍不加载 {c['skill']}，照下面这份全文做。和现在的技能比，只把\n\n"
                       f"{c['old']}\n\n换成\n\n{c['new']}\n\n### 全文\n\n{ab_text(c['id'], 'B')}\n" for c in exam)
    week = (today() - datetime.timedelta(days=today().weekday())).isoformat()
    rounds = [r for r in state["ab"]["rounds"] if r["drawn_at"][:10] >= week]
    episodes = sum(b - a + 1 for a, b in (ab_episodes(listing, r["skill"]) for r in rounds)) * 2
    settled = {s: "、".join(c["id"] for c in cands if c["status"] == s and c.get("settled", "") >= week) or "没有"
               for s in ("adopted", "retired")}
    report = ("# 技能对照\n\nroot 每 10 分钟更新，只写编号。\n\n"
              f"- 在考：{len(active)} 条" + "".join(f"；{c['id']}（{c['skill']}{'，瘦身' if c.get('shrink') else ''}，赢过 {len(c['wins'])} 部、输 {c['losses']} 次，"
                                                   f"{STATUS_WORDS[c['status']]}）" for c in active) + "\n"
              f"- 本周（周一起）：AB {len(rounds)} 轮，转写 {episodes} 集\n"
              f"- 本周上线：{settled['adopted']}；本周退回：{settled['retired']}\n")
    fd = open_dir(ws, SUPERVISION)
    try:
        for name, text in (("在考候选.md", "# 在考候选\n\n" + (trying or "现在没有在考的候选：周日四遍都用现在的技能。\n")),
                           ("技能对照.md", report)):
            if not unchanged(fd, name, text):
                write_into(fd, name, text)
    finally:
        os.close(fd)


def cmd_ab(args):
    listing = load_ab_skills()
    if not listing["skills"]:
        print("能考的技能名单是空的，什么都不做")
        return
    live = live_skills()
    ws = workspace_dir()
    try:
        publish_skills(ws, listing, live)
        state = load_state()
        receive_candidates(ws, state, listing, live)
        sched = load_json(SCHEDULE, "排期")
        rows = score_rows()
        cands = {c["id"]: c for c in state["ab"]["candidates"]}
        for rnd in state["ab"]["rounds"]:
            if rnd["stage"] != "done":
                advance(rnd, cands[rnd["candidate"]], state, sched, listing, ws, rows)
                save_state(state)
        sunday_results(state, listing, ws, rows)
        save_state(state)
        waiting = [c for c in state["ab"]["candidates"] if c["status"] == "locked"]
        report = run_check(datetime.date.fromisoformat(sched["drawDay"])) if waiting and ab_pool(state, sched) else None
        for cand in waiting:
            if report is None or draw(cand, state, sched, listing, ws, report) is None:
                print(f"候选 {cand['id']} 没有能抽的剧：学习单上的剧都学过、抽过或被碰过")
            save_state(state)
        status_files(state, listing, ws)
    finally:
        os.close(ws)


def cmd_ab_skills(args):
    """Add a skill to root's examinable list and publish the Bots' copies."""
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,63}", args.add):
        raise Stop("技能名只能是小写字母、数字和 -")
    if not re.fullmatch(r"\d{1,3}-\d{1,3}", args.episodes):
        raise Stop("episodes 要写成 1-10 这样")
    live = live_skills()
    if args.add not in live:
        raise Stop(f"云上没有叫 {args.add} 的技能")
    listing = load_ab_skills()
    if any(s["name"] == args.add for s in listing["skills"]):
        raise Stop(f"{args.add} 已经在名单里")
    listing["skills"].append({"name": args.add, "exam": args.exam, "episodes": args.episodes, "status": args.status,
                              "path": f"{WORKSPACE_PARENT}/{WORKSPACE_NAME}/{TOOLS}/{MIRROR}/{args.add}.md", "retired": []})
    ws = workspace_dir()
    try:
        save_ab_skills(listing, ws, live)
    finally:
        os.close(ws)
    print(f"能考的技能名单加上 {args.add}（{args.exam}，第 {args.episodes} 集，{args.status}）")


def cmd_ab_revert(args):
    """Put a kept version of a skill back through the Bot API; the version it replaces is kept too."""
    path = os.path.join(VERSIONS, args.skill, f"{args.sha256}.md")
    if not re.fullmatch(r"[0-9a-f]{64}", args.sha256) or not os.path.exists(path):
        raise Stop(f"没有这个版本：{path}")
    text = open(path, encoding="utf-8").read()
    previous = keep_version(args.skill, live_skills()[args.skill].get("content") or "")
    save_skill(args.skill, text)
    ab_log("reverted", skill=args.skill, version=args.sha256, previous=previous)
    ws = workspace_dir()
    try:
        publish_skills(ws, load_ab_skills(), live_skills())
    finally:
        os.close(ws)
    print(f"{args.skill} 退回到 {args.sha256[:12]}（换下来的 {previous[:12]} 也留着）")


def unit_texts(script):
    out = {}
    for job, (when, what) in TIMERS.items():
        out[f"muse-exam-{job}.service"] = (
            f"[Unit]\nDescription=Muse exam: {what}\n\n[Service]\nType=oneshot\nUser=root\nNice=19\nIOSchedulingClass=idle\n"
            f"ExecStart=/usr/bin/python3 -I {script} {job}\n")
        out[f"muse-exam-{job}.timer"] = (
            f"[Unit]\nDescription=Muse exam timer: {what}\n\n[Timer]\nOnCalendar={when}\nPersistent=false\n\n"
            f"[Install]\nWantedBy=timers.target\n")
    return out


def install_inbox(tool):
    """Make the inbox (root, 1733) and put the proposal tool into the workspace's tools/ as root 0755."""
    ws = workspace_dir()
    try:
        try:
            os.mkdir(INBOX, 0o700, dir_fd=ws)
        except FileExistsError:
            pass  # FileExistsError: an earlier install made it; open_dir and the owner check below vet it
        fd = open_dir(ws, INBOX)
        try:
            if os.fstat(fd).st_uid != ROOT_UID:
                raise Stop(f"{INBOX} 已经有了，但不是 root 的；先看是谁建的")
            os.fchmod(fd, 0o1733)
        finally:
            os.close(fd)
        tools = open_dir(ws, TOOLS)
        try:
            tmp = f".exam_propose.py.{os.getpid()}.tmp"
            out = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o755, dir_fd=tools)
            with os.fdopen(out, "wb") as f:
                f.write(open(tool, "rb").read())
                os.fchmod(f.fileno(), 0o755)
            os.rename(tmp, "exam_propose.py", src_dir_fd=tools, dst_dir_fd=tools)
        finally:
            os.close(tools)
    finally:
        os.close(ws)


def cmd_install(args):
    tool = os.path.join(os.path.dirname(os.path.abspath(__file__)), "exam_propose.py")
    needs = ([NODE, EXAM_AUDIT, CONSOLE_DB, SCHEDULE, CHECK, KB_CHECK, "/usr/bin/python3"] + ([EXPORT_DB, tool] if args.propose else [])
             + ([SCORE_TOOL, BOTS, tool] if args.ab else []))
    for need in needs:
        if not os.path.exists(need):
            raise Stop(f"缺 {need}")
    console_entries("exam")
    os.makedirs(HOME, mode=0o700, exist_ok=True)
    os.chmod(HOME, 0o700)
    if args.list:
        if load_json(args.list, "考试名单").get("version") != 2:
            raise Stop(f"{args.list} 不是第 2 版考试名单")
        shutil.copyfile(args.list, LIST)
        os.chmod(LIST, 0o600)
    load_json(LIST, "考试名单")
    os.makedirs(INSTALL_DIR, mode=0o755, exist_ok=True)
    script = os.path.join(INSTALL_DIR, "exam_ops.py")
    shutil.copyfile(os.path.abspath(__file__), script)
    os.chmod(script, 0o755)
    if args.propose or args.ab:
        shutil.copyfile(tool, os.path.join(INSTALL_DIR, "exam_propose.py"))
        install_inbox(tool)
    for name, body in unit_texts(script).items():
        with open(os.path.join(UNIT_DIR, name), "w") as f:
            f.write(body)
    subprocess.run(["systemctl", "daemon-reload"], check=True)
    grouped = {j for jobs in GROUPS.values() for j in jobs}
    chosen = {j for g, jobs in GROUPS.items() if getattr(args, g) for j in jobs}
    jobs = [j for j in TIMERS if j not in grouped or j in chosen]
    subprocess.run(["systemctl", "enable", "--now"] + [f"muse-exam-{j}.timer" for j in jobs], check=True)
    idle = [f"muse-exam-{j}.timer" for j in TIMERS if j not in jobs]
    if idle:
        subprocess.run(["systemctl", "disable", "--now"] + idle, check=True)
    print(subprocess.run(["systemctl", "list-timers", "--all", "--no-pager"] + [f"muse-exam-{j}.timer" for j in TIMERS],
                         capture_output=True, text=True).stdout)


def cmd_remove(args):
    subprocess.run(["systemctl", "disable", "--now"] + [f"muse-exam-{j}.timer" for j in TIMERS])
    for name in unit_texts(""):
        path = os.path.join(UNIT_DIR, name)
        if os.path.exists(path):
            os.unlink(path)
    shutil.rmtree(INSTALL_DIR, ignore_errors=True)
    subprocess.run(["systemctl", "daemon-reload"], check=True)
    ws = workspace_dir()
    try:
        tools = open_dir(ws, TOOLS)
        try:
            os.unlink("exam_propose.py", dir_fd=tools)
        except FileNotFoundError:
            pass  # FileNotFoundError: installed without --propose
        finally:
            os.close(tools)
    finally:
        os.close(ws)
    print(f"已停用并删除定时任务、脚本和 tools/exam_propose.py；{HOME} 和收件箱 {INBOX} 留着")


def main(argv=None):
    ap = argparse.ArgumentParser(description="云上 Muse 考试的 root 定时任务")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("slip").add_argument("--date")
    sub.add_parser("learn")
    sub.add_parser("hold")
    sub.add_parser("audit").add_argument("--date")
    for name in ("propose", "seal", "snapshot", "ab"):
        sub.add_parser(name)
    s = sub.add_parser("ab-skills")
    s.add_argument("--add", required=True)
    s.add_argument("--exam", default="转写", choices=sorted(KINDS))
    s.add_argument("--episodes", default="1-10")
    s.add_argument("--status", default="试行")
    r = sub.add_parser("ab-revert")
    r.add_argument("skill")
    r.add_argument("sha256")
    i = sub.add_parser("install")
    i.add_argument("--list")
    for group in GROUPS:
        i.add_argument(f"--{group}", action="store_true")
    sub.add_parser("remove")
    args = ap.parse_args(argv)
    if args.cmd == "ab":  # the job that runs every 10 minutes keeps the launch token of each muse-cloud start
        keep_launch_token()
    try:
        {"slip": cmd_slip, "learn": cmd_learn, "hold": cmd_hold, "audit": cmd_audit, "propose": cmd_propose, "seal": cmd_seal,
         "snapshot": cmd_snapshot, "ab": cmd_ab, "ab-skills": cmd_ab_skills, "ab-revert": cmd_ab_revert,
         "install": cmd_install, "remove": cmd_remove}[args.cmd](args)
    except Stop as e:
        print(f"STOP: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
