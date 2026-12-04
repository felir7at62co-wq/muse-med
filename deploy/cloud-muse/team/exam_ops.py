#!/usr/bin/env python3
"""Root jobs for cloud Muse's exams: the weekly exam sheet, the learning sheet, holding scored passes, the post-exam check.

Runs as root on the cloud server; Bots never run it and never read what it keeps under `/var/lib/muse-exam` (root 0700).
The grading line keeps three files there: `exam-list.json` (its exam list, version 2), `schedule.json` (examOrder,
backupOrder, learnOrder, excluded, examEpisodesPerPass, drawDay and each drama's 红果 main version) and `开考前核查.py`
(its read-only touch check). This script keeps its own record in `state.json` and never edits those three.

  exam_ops.py slip [--date YYYY-MM-DD]
        Write `转写监督/考试单-<date>.md` naming one exam drama and nothing else. Candidates come from examOrder, then
        backupOrder, and must be held by the console as an exam that is not yet opened (so the original is hidden), not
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
  exam_ops.py install [--list <exam-list.json>] [--learn]
        Copy this script to /opt/muse/exam-ops and enable the timers: slip Sunday 17:30, hold every 15 minutes, audit daily
        08:00 (Asia/Shanghai), and with --learn the hourly learning sheet. --list replaces the exam list (root 0600).
  exam_ops.py remove
        Disable and delete the timers, services and installed script. `/var/lib/muse-exam` stays.

Every write into the workspace opens each path component without following a symlink, because Bots own those folders.
"""
import argparse
import datetime
import errno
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
}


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
    for key in ("slips", "touched", "learned"):
        state.setdefault(key, [])
    return state


def save_state(state):
    tmp = STATE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=1)
    os.chmod(tmp, 0o600)
    os.replace(tmp, STATE)


def run_check(since):
    """The touch check's report since `since`: the grading line's script, fed the exam list the way it expects."""
    prefix = f'import json\nLIST = json.loads(open({LIST!r}, encoding="utf-8").read())\nSINCE = {since.isoformat()!r}\n'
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


def slip_text(day, shell, drama, episodes):
    title = drama["hongguoTitle"].replace("/", "／")
    stamp = day.strftime("%Y%m%d")
    n = min(episodes, drama.get("episodes") or episodes)
    return (f"# 考试单 {day.isoformat()}\n\n"
            f"- 题号：转写-{day.isoformat()}\n- 剧名：{title}\n- 剧壳编号：{shell}\n- 红果编号：{drama['hongguo']}\n"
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
               | {x["shell"] for x in state["touched"]} | {x["shell"] for x in state["slips"]})
        order = list(dict.fromkeys(sched["examOrder"] + sched["backupOrder"]))
        candidates = [s for s in order if s in held and s not in out and s in sched["dramas"]]
        since = datetime.date.fromisoformat(sched["drawDay"])
        skipped = []
        for shell in candidates:
            why = touches(run_check(since), shell)
            if why:
                state["touched"].append({"shell": shell, "date": day.isoformat(), "since": since.isoformat(), "why": why})
                skipped.append(shell)
                continue
            write_into(fd, name, slip_text(day, shell, sched["dramas"][shell], sched["examEpisodesPerPass"]))
            state["slips"].append({"date": day.isoformat(), "shell": shell, "at": now()})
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
               | set(sched.get("excluded", [])))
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


def cmd_install(args):
    for need in (NODE, EXAM_AUDIT, CONSOLE_DB, SCHEDULE, CHECK, KB_CHECK, "/usr/bin/python3"):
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
    for name, body in unit_texts(script).items():
        with open(os.path.join(UNIT_DIR, name), "w") as f:
            f.write(body)
    subprocess.run(["systemctl", "daemon-reload"], check=True)
    jobs = [j for j in TIMERS if j != "learn" or args.learn]
    subprocess.run(["systemctl", "enable", "--now"] + [f"muse-exam-{j}.timer" for j in jobs], check=True)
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
    print(f"已停用并删除定时任务和脚本；{HOME} 留着")


def main(argv=None):
    ap = argparse.ArgumentParser(description="云上 Muse 考试的 root 定时任务")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("slip").add_argument("--date")
    sub.add_parser("learn")
    sub.add_parser("hold")
    sub.add_parser("audit").add_argument("--date")
    i = sub.add_parser("install")
    i.add_argument("--list")
    i.add_argument("--learn", action="store_true")
    sub.add_parser("remove")
    args = ap.parse_args(argv)
    try:
        {"slip": cmd_slip, "learn": cmd_learn, "hold": cmd_hold, "audit": cmd_audit, "install": cmd_install,
         "remove": cmd_remove}[args.cmd](args)
    except Stop as e:
        print(f"STOP: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
