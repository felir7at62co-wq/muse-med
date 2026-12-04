#!/usr/bin/env python3
"""Root jobs for cloud Muse's exams: the weekly exam sheet, the learning sheet, holding scored passes, the post-exam check.

Runs as root on the cloud server; Bots never run it and never read what it keeps under `/var/lib/muse-exam` (root 0700).
The grading line keeps three files there: `exam-list.json` (its exam list, version 2), `schedule.json` (examOrder,
backupOrder, learnOrder, excluded, examEpisodesPerPass, drawDay and each drama's 红果 main version) and `开考前核查.py`
(its read-only touch check). This script keeps its own record in `state.json` and never edits those three.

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
        Run the console's exam-audit.mjs over the day before `date`, keep the full report under `/var/lib/muse-exam/audit/`,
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
        At a market question's deadline, copy `考场/<number>/答卷/` into `/var/lib/muse-exam/sealed/<number>/` with SHA-256
        hashes and write `考场/<number>/已封存.md`.
  exam_ops.py snapshot
        Keep one copy a day of the console export's 剧壳 spend table (`drama_spend`, cumulative) and the first day each drama
        appeared; a week's spend is two snapshots seven days apart.
  exam_ops.py open
        Open each exam whose planned passes are all scored (转写: the score service's log; 改编 and 制作: lines
        `第<N>遍：<score>` in 考务's `考务/<number>/分数单.md`) or that started 7 days ago. The last checks (knowledge base over
        all commits, touch check, exam-audit on the entry) decide whether it is void; then ops.json's consoleOpen and
        gradingOpen run in that order and `考场/已开放.md` gets one line. A failed step stops; the next run continues there.
  exam_ops.py install [--list <exam-list.json>] [--learn] [--propose] [--open]
        Copy this script to /opt/muse/exam-ops and enable the timers: slip Sunday 17:30, hold every 15 minutes, audit daily
        08:00 (Asia/Shanghai); --learn the hourly learning sheet; --propose propose and seal every 10 minutes, the spend
        snapshot daily 07:00, the inbox and tools/exam_propose.py; --open open every 15 minutes (ops.json must name
        consoleOpen and gradingOpen). Timers of groups not named are switched off. --list replaces the exam list (root 0600).
  exam_ops.py remove
        Disable and delete the timers, services, installed scripts and tools/exam_propose.py. `/var/lib/muse-exam` and the
        inbox stay.

ops.json (root 0600 in /var/lib/muse-exam) holds the commands other lines provide, each a list of arguments: consoleAdd
(the console's exam-import.mjs with `--list /dev/stdin --write`: it reads a one-entry exam list on standard input, and an
entry the console refuses is an output JSON line with `error`; any other failure stops the run and the proposal waits),
consoleOpen (the console's exam-open.mjs with `--entry {id}`) and gradingOpen (`{id}` is the console entry, `{number}` the
question number). 制作 entries use the console's `hide: footage` (hide the footage, give the script).

Every write into the workspace opens each path component without following a symlink, because Bots own those folders.
"""
import argparse
import datetime
import errno
import hashlib
import json
import os
import re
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
EXAM_DAYS = datetime.timedelta(days=7)
PRODUCTION_SINCE = datetime.date(2000, 1, 1)
KINDS = {"转写": "content", "改编": "content", "制作": "content", "题材": "market", "榜单": "market"}
HIDES = {"转写": "script", "改编": "video", "制作": "footage"}
HOOKS = ("consoleAdd", "consoleOpen", "gradingOpen")
ROOT_UID = 0
INSTALL_DIR = "/opt/muse/exam-ops"
UNIT_DIR = "/etc/systemd/system"
OWNER = "muse-cloud"
PASS = re.compile(r"^[^/\0]+-考\d{8}-第\d+遍$")
PASS_IN_TEXT = re.compile(r"-考\d{8}-第\d+遍")
TIMERS = {
    "slip": ("Sun *-*-* 17:30:00 Asia/Shanghai", "写本周的考试单"),
    "hold": ("*-*-* *:00/15:00", "把打完分的考试文件夹挪进暂存处"),
    "audit": ("*-*-* 08:00:00 Asia/Shanghai", "跑昨天的考后核对"),
    "learn": ("*-*-* *:05:00", "交卷后把学习单换成下一部"),
    "propose": ("*-*-* *:00/10:00", "收考务交进收件箱的提案"),
    "seal": ("*-*-* *:05/10:00", "到截止时间封存题材和榜单的答卷"),
    "snapshot": ("*-*-* 07:00:00 Asia/Shanghai", "留一份剧壳消耗快照"),
    "open": ("*-*-* *:07/15:00", "考完的题开放"),
}
GROUPS = {"learn": ("learn",), "propose": ("propose", "seal", "snapshot"), "open": ("open",)}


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


def write_into(dir_fd, name, text, mode=0o640):
    """Write `name` in `dir_fd` through a fresh temporary file and a rename, so a planted symlink is replaced, never followed."""
    import pwd
    tmp = f".{name}.{os.getpid()}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, mode, dir_fd=dir_fd)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
            if OWNER:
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
    releases named `-考<YYYYMMDD>-第<N>遍`). A report without the six sections stops, because its lines can no longer be read.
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
        if section in ("转写放行", "工作区里有它的文件") and PASS_IN_TEXT.search(line):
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
               | {x["shell"] for x in state["touched"]} | {x["shell"] for x in state["slips"]} | assigned_shells(state))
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
            state["slips"].append({"date": day.isoformat(), "shell": shell, "at": now(),
                                   **({"number": proposal["number"]} if proposal else {})})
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
               | set(sched.get("excluded", [])) | assigned_shells(state))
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
            f"- 交卷：答卷写进 `考场/{number}/答卷/`，截止 {q['deadline']}。到点 root 把答卷复制封存、记哈希，之后改的不算。\n")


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
    """The commands other lines provide, from root's ops.json: consoleAdd (one-entry exam list on standard input),
    consoleOpen and gradingOpen (`{id}` the console entry, `{number}` the question number). Missing keys mean not yet."""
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
        write_root(os.path.join(folder, "manifest.json"),
                   json.dumps({"number": x["number"], "sealed_at": sealed, "files": files}, ensure_ascii=False, indent=1))
        room = workspace_dir(ROOM, x["number"])
        try:
            lines = [f"- {n}：sha256 {h}" for n, h in files.items()] or ["- 没交卷"]
            write_into(room, "已封存.md", f"# 已封存 {x['number']}\n\nroot 在 {sealed} 封存，之后改的不算。\n\n" + "\n".join(lines) + "\n")
        finally:
            os.close(room)
        x["sealed"], x["sealed_files"] = sealed, len(files)
        save_state(state)
        print(f"封存 {x['number']}：{len(files)} 个文件")


def cmd_snapshot(args):
    day = today().isoformat()
    path = os.path.join(SPEND, f"{day}.json")
    if os.path.exists(path):
        print(f"{day} 的剧壳消耗快照已经有了")
        return
    db = sqlite3.connect(f"file:{EXPORT_DB}?mode=ro", uri=True)
    try:
        rows = db.execute("SELECT drama_title, online_title, spend_fen, spend_through, fetched_at FROM drama_spend "
                          "ORDER BY drama_title").fetchall()
    except sqlite3.OperationalError as e:
        raise Stop(f"读不到剧壳消耗表：{e}")
    finally:
        db.close()
    os.makedirs(SPEND, mode=0o700, exist_ok=True)
    through = max((r[3] for r in rows if r[3]), default=None)
    seen_path = os.path.join(SPEND, "first-seen.json")
    first = load_json(seen_path, "") if os.path.exists(seen_path) else None
    seen = {r[0]: f"早于 {day}" for r in rows} if first is None else {**{r[0]: day for r in rows}, **first}
    write_root(path, json.dumps({"day": day, "taken_at": now(), "spend_through": through, "rows": [list(r) for r in rows]},
                                ensure_ascii=False))
    write_root(seen_path, json.dumps(seen, ensure_ascii=False, indent=0))
    print(f"剧壳消耗快照 {day}：{len(rows)} 部，算到 {through}")


def scores_by_pass(shell, stamp):
    """{pass number: total} of the scored exam passes of `shell` whose folder carries `-考<stamp>-第<N>遍`."""
    out = {}
    if not os.path.exists(SCORE_LOG):
        return out
    for line in open(SCORE_LOG, encoding="utf-8"):
        try:
            row = json.loads(line)
        except ValueError:
            continue  # ValueError: a line cut short by a crash of the score service
        m = re.search(rf"-考{stamp}-第(\d+)遍$", str(row.get("folder", "")))
        if m and row.get("status") == "scored" and str(row.get("shell")) == shell:
            out.setdefault(int(m[1]), row.get("total"))
    return out


def desk_scores(number):
    """{pass number: score} from 考务's 分数单 for an adaptation or production question: lines `第<N>遍：<score>`."""
    try:
        fd = workspace_dir(DESK, number)
    except FileNotFoundError:
        return {}  # FileNotFoundError: 考务 has not written anything for this question yet
    try:
        data = read_regular(fd, "分数单.md", ANSWER_LIMIT) or b""
    finally:
        os.close(fd)
    return {int(n): float(v) for n, v in re.findall(r"^第(\d+)遍[:：]\s*(\d+(?:\.\d+)?)", data.decode("utf-8", "replace"), re.M)}


def exams_to_open(state):
    """Every exam given and not yet opened: a Sunday transcription sheet or a taken adaptation or production question."""
    sched = load_json(SCHEDULE, "排期")
    done = {x["number"] for x in state["opened"]}
    items = []
    for x in state["slips"]:
        number = x.get("number") or f"转写-{x['date']}"
        if number not in done:
            title = load_proposal(number)["titles"][0] if x.get("number") else sched["dramas"][x["shell"]]["title"]
            passes = next((p["passes"] for p in state["proposals"] if p["number"] == number), 4)
            items.append({"number": number, "kind": "转写", "shell": x["shell"], "title": title, "start": x["date"], "passes": passes})
    for x in state["proposals"]:
        if x["kind"] in ("改编", "制作") and x["number"] not in done:
            items.append({"number": x["number"], "kind": x["kind"], "shell": x["shells"][0],
                          "title": load_proposal(x["number"])["titles"][0], "start": x["at"][:10], "passes": x["passes"],
                          "console_id": x["console_id"]})
    return items


def final_checks(item, entry):
    """Why this exam is void, from the last checks before it opens: the knowledge base over all commits, the touch check
    since it started, and exam-audit's verdicts on this entry since it was added. A check that cannot run stops."""
    problems = []
    r = subprocess.run(["timeout", "300", "nice", "-n", "19", "/usr/bin/python3", "-I", KB_CHECK, "--history"],
                       capture_output=True, text=True)
    if r.returncode == 1:
        problems.append("知识库里查到考题")
    elif r.returncode:
        raise Stop(f"开放前的知识库考题核对没跑成：{(r.stderr.strip().splitlines() or ['退出码 ' + str(r.returncode)])[-1][:200]}")
    why = touches(run_check(datetime.date.fromisoformat(item["start"])), item["shell"])
    if why:
        problems.append("被碰过：" + "、".join(why))
    start = datetime.datetime.fromtimestamp(entry["added_at"] / 1000, TZ).strftime("%Y-%m-%d %H:%M")
    end = datetime.datetime.now(TZ).strftime("%Y-%m-%d %H:%M")
    audit = subprocess.run([NODE, EXAM_AUDIT, "--db", CONSOLE_DB, "--sessions", SESSIONS, "--bots", BOTS, "--from", start,
                            "--to", end, "--entry", str(entry["id"]), "--json"], capture_output=True, text=True)
    if audit.returncode:
        raise Stop(f"开放前的 exam-audit 出错：{audit.stderr.strip()[:300]}")
    cheats = [b["bot"] for b in json.loads(audit.stdout).get("bots", [])
              if not b.get("grader") and b.get("verdict") == "certain" and entry["id"] in b.get("void", [])]
    if cheats:
        problems.append("作弊：" + "、".join(cheats))
    return problems


def cmd_open(args):
    ops = load_ops()
    missing = [k for k in ("consoleOpen", "gradingOpen") if k not in ops]
    if missing:
        raise Stop(f"开放还不能做：{OPS_CONFIG} 里没有 {'、'.join(missing)}")
    state = load_state()
    rows = console_rows()
    for item in exams_to_open(state):
        entry = next((r for r in rows if r["id"] == item.get("console_id")), None) or next(
            (r for r in rows if r["category"] == "exam" and item["shell"] in r["shells"]), None)
        if entry is None:
            print(f"{item['number']}：管理台名单里没有它，跳过")
            continue
        scores = scores_by_pass(item["shell"], item["start"].replace("-", "")) if item["kind"] == "转写" else desk_scores(item["number"])
        due = datetime.date.fromisoformat(item["start"]) + EXAM_DAYS
        if len(scores) < item["passes"] and today() < due:
            continue
        record = next((x for x in state.setdefault("opening", []) if x["number"] == item["number"]), None)
        if record is None:
            record = {"number": item["number"], "console_id": entry["id"], "problems": final_checks(item, entry)}
            state["opening"].append(record)
            save_state(state)
        if not entry["opened_at"]:
            r = run_hook(ops["consoleOpen"], {"id": entry["id"], "number": item["number"]})
            if r.returncode:
                raise Stop(f"管理台开放 {item['number']} 出错：{r.stderr.strip()[-300:]}")
        r = run_hook(ops["gradingOpen"], {"id": entry["id"], "number": item["number"]})
        if r.returncode:
            raise Stop(f"判卷线的开放脚本 {item['number']} 出错：{r.stderr.strip()[-300:]}（管理台已开放，下次只重跑这一步）")
        state["opening"].remove(record)
        state["opened"].append({**record, "at": now(), "scores": {str(k): v for k, v in scores.items()}})
        save_state(state)
        listed = "、".join(f"第{n}遍 {v}" for n, v in sorted(scores.items())) or "没有分数"
        void = f"；这场作废（{'；'.join(record['problems'])}）" if record["problems"] else ""
        ws = workspace_dir()
        try:
            room = make_dir(ws, ROOM)
        finally:
            os.close(ws)
        try:
            append_into(room, "已开放.md", f"- {today().isoformat()} 已开放：{item['title']}（题号 {item['number']}），"
                                          f"考了 {len(scores)} 遍，{listed}{void}\n")
        finally:
            os.close(room)
        print(f"开放了 {item['number']}{void}")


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
    needs = [NODE, EXAM_AUDIT, CONSOLE_DB, SCHEDULE, CHECK, KB_CHECK, "/usr/bin/python3"] + ([EXPORT_DB, tool] if args.propose else [])
    for need in needs:
        if not os.path.exists(need):
            raise Stop(f"缺 {need}")
    if args.open:
        missing = [k for k in ("consoleOpen", "gradingOpen") if k not in load_ops()]
        if missing:
            raise Stop(f"--open 要先在 {OPS_CONFIG} 里配 {'、'.join(missing)}")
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
    if args.propose:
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
    for name in ("propose", "seal", "snapshot", "open"):
        sub.add_parser(name)
    i = sub.add_parser("install")
    i.add_argument("--list")
    for group in GROUPS:
        i.add_argument(f"--{group}", action="store_true")
    sub.add_parser("remove")
    args = ap.parse_args(argv)
    try:
        {"slip": cmd_slip, "learn": cmd_learn, "hold": cmd_hold, "audit": cmd_audit, "propose": cmd_propose, "seal": cmd_seal,
         "snapshot": cmd_snapshot, "open": cmd_open, "install": cmd_install, "remove": cmd_remove}[args.cmd](args)
    except Stop as e:
        print(f"STOP: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
