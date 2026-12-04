#!/usr/bin/env python3
"""Root jobs for cloud Muse's exams: the weekly exam sheet, holding scored exam passes, and the daily post-exam check.

Runs as root on the cloud server; Bots never run it and never read what it keeps under `/var/lib/muse-exam` (root 0700).

  exam_ops.py slip  [--episodes N] [--date YYYY-MM-DD]
        Write `转写监督/考试单-<date>.md` for one exam drama: the next one in the list's draw order that the console holds
        as an exam (so its original is hidden) and was given longest ago. The sheet names only that drama. An existing
        sheet for the date is left as it is. No drama to give stops with an error.
  exam_ops.py hold
        Move every exam pass folder `转写生产/<剧名>-<红果编号>-考<YYYYMMDD>-第<N>遍` that the score service has scored into
        `/var/lib/muse-exam/held/<today>/`, and note it in that folder's `MOVED.txt`. Nothing else is moved; nothing is deleted.
  exam_ops.py audit [--date YYYY-MM-DD]
        Run the console's exam-audit.mjs over the day before `date`, keep the full report under `/var/lib/muse-exam/audit/`,
        and write `转写监督/考后核对-<that day>.md` with counts and Bot names only, never a drama name.
  exam_ops.py install [--list <exam-list.json>] [--episodes N]
        Copy this script to /opt/muse/exam-ops, put the exam list in place (root 0600; kept on reinstall when --list is
        left out) and enable three timers: slip on Sunday 17:30, hold every 15 minutes, audit daily 08:00 (Asia/Shanghai).
  exam_ops.py remove
        Disable and delete the timers, services and installed script. `/var/lib/muse-exam` (list, held passes, reports) stays.

The exam list is the grading line's exam-list JSON (version 2): `entries`, `dramas[].hongguo[]` and `summary.drawOrder`.
It never goes into git or the cloud workspace. Every write into the workspace opens each path component without following
a symlink, because Bots own those folders.
"""
import argparse
import datetime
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
SLIPS = f"{HOME}/slips.jsonl"
HELD = f"{HOME}/held"
AUDITS = f"{HOME}/audit"
WORKSPACE_PARENT, WORKSPACE_NAME = "/var/lib/muse-cloud", "workspace"
SUPERVISION = "转写监督"
PRODUCTION = "转写生产"
CONSOLE_DB = "/var/lib/muse-console/state/state.sqlite"
EXAM_AUDIT = "/opt/muse/console/current/exam-audit.mjs"
NODE = "/opt/muse/runtime/node/bin/node"
SESSIONS = "/var/lib/muse-cloud/home/sessions"
BOTS = "/var/lib/muse-cloud/home/bot/state.json"
SCORE_LOG = "/var/lib/muse-learning-score/score-log.jsonl"
SCORE_UNIT = "muse-learning-score.service"
INSTALL_DIR = "/opt/muse/exam-ops"
UNIT_DIR = "/etc/systemd/system"
OWNER = "muse-cloud"
PASS = re.compile(r"^[^/\0]+-考\d{8}-第\d+遍$")
TIMERS = {
    "slip": ("Sun *-*-* 17:30:00 Asia/Shanghai", "写本周的考试单"),
    "hold": ("*-*-* *:00/15:00", "把打完分的考试文件夹挪进暂存处"),
    "audit": ("*-*-* 08:00:00 Asia/Shanghai", "跑昨天的考后核对"),
}


class Stop(Exception):
    """A condition that stops this run with a message and exit status 1."""


def today():
    return datetime.datetime.now(TZ).date()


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


def exists_in(dir_fd, name):
    try:
        os.stat(name, dir_fd=dir_fd, follow_symlinks=False)
        return True
    except FileNotFoundError:
        return False


def held_exam_shells():
    """剧壳 ids the console holds in an exam entry; a drama outside this set has an original Bots might still read."""
    db = sqlite3.connect(f"file:{CONSOLE_DB}?mode=ro", uri=True)
    try:
        rows = db.execute("SELECT hold_json FROM exam_dramas WHERE category='exam'").fetchall()
    except sqlite3.OperationalError as e:
        raise Stop(f"管理台状态库里读不到考试名单：{e}")
    finally:
        db.close()
    return {str(s) for (hold,) in rows for s in json.loads(hold).get("shells", [])}


def load_list(path=None):
    path = path or LIST
    try:
        data = json.load(open(path, encoding="utf-8"))
    except FileNotFoundError:
        raise Stop(f"没有考试名单 {path}；先跑 install --list")
    if data.get("kind") != "exam-list" or data.get("version") != 2:
        raise Stop(f"{path} 不是第 2 版考试名单")
    return data


def given():
    """Shell id -> the last date a sheet gave it."""
    last = {}
    if os.path.exists(SLIPS):
        for line in open(SLIPS, encoding="utf-8"):
            if line.strip():
                row = json.loads(line)
                last[row["shell"]] = max(last.get(row["shell"], ""), row["date"])
    return last


def pick(data, held, last):
    """The exam drama for this week, or Stop: draw order first, then the one given longest ago (never given first)."""
    dramas = {d["shellId"]: d for d in data.get("dramas", [])}
    exams = {e["shell"] for e in data.get("entries", []) if e.get("category") == "exam"}
    order = [d["shellId"] for d in data["summary"]["drawOrder"]]
    order += sorted(exams - set(order))
    candidates = [s for s in order if s in exams and s in held and dramas.get(s, {}).get("hongguo")]
    if not candidates:
        raise Stop("没有能出的考题：名单上的考题都不在管理台的考试名单里，或缺红果信息")
    shell = min(candidates, key=lambda s: (last.get(s, ""), order.index(s)))
    work = max(dramas[shell]["hongguo"], key=lambda h: h.get("episodes") or 0)
    return shell, work


def slip_text(day, shell, work, episodes):
    title = work["title"].replace("/", "／")
    stamp = day.strftime("%Y%m%d")
    n = min(episodes, work.get("episodes") or episodes)
    return (f"# 考试单 {day.isoformat()}\n\n"
            f"- 题号：考题-{shell}\n- 剧名：{title}\n- 剧壳编号：{shell}\n- 红果编号：{work['seriesId']}\n"
            f"- 全剧集数：{work.get('episodes') or '没记'}\n- 考第 1 到第 {n} 集\n\n"
            f"每一遍放在 `转写生产/{title}-{work['seriesId']}-考{stamp}-第<N>遍/`，正文在 `episodes/`。"
            "这张单只写这一周的一部；原稿永远不开放。root 每周日 17:30 写。\n")


def cmd_slip(args):
    day = datetime.date.fromisoformat(args.date) if args.date else today()
    name = f"考试单-{day.isoformat()}.md"
    fd = workspace_dir(SUPERVISION)
    try:
        if exists_in(fd, name):
            print(f"{name} 已经有了，不重写")
            return
        shell, work = pick(load_list(), held_exam_shells(), given())
        write_into(fd, name, slip_text(day, shell, work, args.episodes))
    finally:
        os.close(fd)
    with open(SLIPS, "a", encoding="utf-8") as f:
        f.write(json.dumps({"date": day.isoformat(), "shell": shell, "written_at": datetime.datetime.now(TZ).isoformat()}) + "\n")
    print(f"写了 {SUPERVISION}/{name}：剧壳-{shell}")


def scored_passes():
    """Folder names of exam passes the score service scored from 转写生产."""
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
                    f.write(f"{datetime.datetime.now(TZ).isoformat()} {PRODUCTION}/{folder}\n")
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


def summary(day, report, full_path, scores_note):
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
    fd = workspace_dir(SUPERVISION)
    try:
        write_into(fd, f"考后核对-{day.isoformat()}.md", summary(day, json.loads(raw.stdout), full, scores_note))
    finally:
        os.close(fd)
    print(f"写了 {SUPERVISION}/考后核对-{day.isoformat()}.md，全文 {full}")


def unit_texts(script, episodes):
    out = {}
    for job, (when, what) in TIMERS.items():
        extra = f" --episodes {episodes}" if job == "slip" else ""
        out[f"muse-exam-{job}.service"] = (
            f"[Unit]\nDescription=Muse exam: {what}\n\n[Service]\nType=oneshot\nUser=root\nNice=19\nIOSchedulingClass=idle\n"
            f"ExecStart=/usr/bin/python3 -I {script} {job}{extra}\n")
        out[f"muse-exam-{job}.timer"] = (
            f"[Unit]\nDescription=Muse exam timer: {what}\n\n[Timer]\nOnCalendar={when}\nPersistent=false\n\n"
            f"[Install]\nWantedBy=timers.target\n")
    return out


def cmd_install(args):
    for need in (NODE, EXAM_AUDIT, CONSOLE_DB, "/usr/bin/python3"):
        if not os.path.exists(need):
            raise Stop(f"缺 {need}")
    held_exam_shells()
    os.makedirs(HOME, mode=0o700, exist_ok=True)
    os.chmod(HOME, 0o700)
    if args.list:
        load_list(args.list)
        shutil.copyfile(args.list, LIST)
        os.chmod(LIST, 0o600)
    load_list()
    os.makedirs(INSTALL_DIR, mode=0o755, exist_ok=True)
    script = os.path.join(INSTALL_DIR, "exam_ops.py")
    shutil.copyfile(os.path.abspath(__file__), script)
    os.chmod(script, 0o755)
    for name, body in unit_texts(script, args.episodes).items():
        with open(os.path.join(UNIT_DIR, name), "w") as f:
            f.write(body)
    subprocess.run(["systemctl", "daemon-reload"], check=True)
    subprocess.run(["systemctl", "enable", "--now"] + [f"muse-exam-{j}.timer" for j in TIMERS], check=True)
    print(subprocess.run(["systemctl", "list-timers", "--no-pager"] + [f"muse-exam-{j}.timer" for j in TIMERS],
                         capture_output=True, text=True).stdout)


def cmd_remove(args):
    timers = [f"muse-exam-{j}.timer" for j in TIMERS]
    subprocess.run(["systemctl", "disable", "--now"] + timers)
    for name in unit_texts("", 0):
        path = os.path.join(UNIT_DIR, name)
        if os.path.exists(path):
            os.unlink(path)
    shutil.rmtree(INSTALL_DIR, ignore_errors=True)
    subprocess.run(["systemctl", "daemon-reload"], check=True)
    print(f"已停用并删除定时任务和脚本；{HOME} 留着")


def main(argv=None):
    ap = argparse.ArgumentParser(description="云上 Muse 考试的 root 定时任务")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("slip")
    s.add_argument("--episodes", type=int, default=10)
    s.add_argument("--date")
    sub.add_parser("hold")
    a = sub.add_parser("audit")
    a.add_argument("--date")
    i = sub.add_parser("install")
    i.add_argument("--list")
    i.add_argument("--episodes", type=int, default=10)
    sub.add_parser("remove")
    args = ap.parse_args(argv)
    if getattr(args, "episodes", 1) < 1:
        ap.error("--episodes 至少 1")
    try:
        {"slip": cmd_slip, "hold": cmd_hold, "audit": cmd_audit, "install": cmd_install, "remove": cmd_remove}[args.cmd](args)
    except Stop as e:
        print(f"STOP: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
