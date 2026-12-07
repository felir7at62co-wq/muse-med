#!/usr/bin/env python3
"""Change cloud Muse's Bot team (instructions, new Bots, skills, schedules) through Muse's own API, as its owner.

Runs as root on the cloud server. It calls DS Bot's `POST /api/bot` on the tailnet address the way the earlier team
changes did (`/root/remix-create3.py`, `/root/muse-schedule-edit.py`): the launch token of muse-cloud's current run is
exchanged for the session cookie, and neither is printed. The token comes from the file `/var/lib/muse-exam/launch-token`
when it holds one for this run (exam_ops.py `ab` keeps it, since the journal drops the line that prints it), else from the
muse-cloud journal, and is then kept there. No restart is needed, and nothing changes without `apply`.

  team_sprint.py plan    <payload.json> [--after plan-<earlier>.json ...]
                                                   show every change and write the full texts beside the payload;
                                                   --after first lays an earlier planned batch over the live state
  team_sprint.py apply   <payload.json>            save what it replaces, then change it
  team_sprint.py restore <before-*.json> [--apply] put back what an apply replaced; new Bots are deleted

A payload names Bots and schedules by their current name or title. Every text edit (Bot instructions, skill text,
schedule prompt) is an exact replacement whose old text must occur once in the live text; otherwise the run stops before
anything changes. A Bot edit may instead give a whole new `instructions` text; `prepend` and `append` add a paragraph
before or after the result. Its `set` may rename the Bot or change its `role` or `workDir` (the Bot keeps its id, chats and skills). A new Bot copies another Bot's settings and either edits
the copied instructions or, with `instructions`, takes a whole new text; it gets the skills in `capabilities`, and with
`copy_capabilities` also the source's skills except `drop_capabilities`. Every named skill must exist or be in the batch. Steps that only root can do on the server go in `manual`; plan prints them and
apply does not run them. A payload may also write files under the cloud workspace for muse-cloud (a `files` entry with `edit` exact
replacements and/or `append` text changes the live file in place and keeps its mode, so the payload never carries the Bots' own text) and make a folder there a
local git repository; a `git_commits` entry writes and removes files inside such a repository and commits only those
paths as muse-cloud under its `author`; a path to remove that git does not track is moved aside into the operation
folder instead. Restore reverts that commit and moves those paths back. A payload with a `draft` field is planned but never applied. `apply`
holds the cloud deploy lock so it never runs during a release switch, and refuses while the latest switched release
still waits for its check; `plan` prints whether that gate would stop an apply. A recreated schedule keeps its group chat; an rrule timing becomes `every` and loses its clock phase. The monitoring mark is kept per task id,
so a recreated task loses it and only its Bot's own schedule_monitor tool can set it again: after an apply (or a restore) the tool
asks the owning Bot to mark each recreated task that was marked, or is listed under `monitor`, and reads the mark back.
"""
import datetime
import fcntl
import glob
import http.client
import json
import os
import pwd
import re
import shutil
import subprocess
import sys
import time

HOST, PORT = "100.123.97.104", 19490
LOCK = "/run/lock/muse-cloud-deploy.lock"
WORKSPACE = "/var/lib/muse-cloud/workspace"
OPS = "/opt/muse/cloud/operations"
TZ = datetime.timezone(datetime.timedelta(hours=8))
JAR = None


# The launch token of muse-cloud's current run, kept for that run only. The service prints it once at start, and the
# journal drops old lines (12-07: the line of the 12-05 start was gone after two days), so the first run that sees it
# keeps a copy here, in the exam jobs' root-only folder, next to the id of the run it belongs to (same file as exam_ops.py).
TOKEN_CACHE = "/var/lib/muse-exam/launch-token"


def muse_cloud_property(name):
    """One systemd property of muse-cloud.service, such as `InvocationID`, which is new at every start."""
    return subprocess.run(["systemctl", "show", "muse-cloud", "-p", name, "--value"],
                          capture_output=True, text=True).stdout.strip()


def journal_launch_token(since):
    """The newest launch token muse-cloud printed since `since`, or None when the journal no longer holds one."""
    log = subprocess.run(["journalctl", "-u", "muse-cloud", "--since", since, "--no-pager", "-o", "cat"],
                         capture_output=True, text=True).stdout
    found = re.findall(r"http://100\.123\.97\.104:19490/\?token=[^\s]+", log)
    return found[-1].split("token=", 1)[1] if found else None


def token():
    """The launch token of the current muse-cloud run: the cached one when it belongs to this run, else the journal's."""
    run = muse_cloud_property("InvocationID")
    try:
        with open(TOKEN_CACHE, encoding="utf-8") as f:
            cached_run, _, cached = f.read().strip().partition(" ")
    except OSError:  # no cache yet: read the journal
        cached_run = cached = ""
    if run and cached_run == run and cached:
        return cached
    stamp = muse_cloud_property("ActiveEnterTimestamp")
    since = re.sub(r"^\w{3} ", "", stamp).rsplit(" ", 1)[0]
    found = journal_launch_token(since)
    if found is None:
        sys.exit("no launch token in the journal since the last restart, and none kept for this run")
    if run:
        tmp = f"{TOKEN_CACHE}.{os.getpid()}"
        try:
            os.makedirs(os.path.dirname(TOKEN_CACHE), mode=0o700, exist_ok=True)
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(f"{run} {found}\n")
            os.replace(tmp, TOKEN_CACHE)
        except OSError:  # a cache that cannot be written only costs the next run a journal read
            try:
                os.unlink(tmp)
            except OSError:  # the partial file was never created
                pass
    return found


def call(endpoint, payload):
    global JAR
    if JAR is None:
        conn = http.client.HTTPConnection(HOST, PORT, timeout=30)
        conn.request("GET", "/?token=" + token())
        r = conn.getresponse()
        r.read()
        jar = [h.split(";", 1)[0] for k, h in r.getheaders() if k.lower() == "set-cookie"]
        if not jar:
            sys.exit(f"token exchange gave no cookie (HTTP {r.status})")
        JAR = "; ".join(jar)
    conn = http.client.HTTPConnection(HOST, PORT, timeout=180)
    conn.request("POST", "/api/bot", body=json.dumps({"endpoint": endpoint, "payload": payload}),
                 headers={"Host": f"{HOST}:{PORT}", "Content-Type": "application/json", "Cookie": JAR})
    r = conn.getresponse()
    text = r.read().decode("utf-8", "replace")
    try:
        data = json.loads(text)
    except ValueError:
        sys.exit(f"{endpoint}: HTTP {r.status}, not JSON")
    if not data.get("ok"):
        err = data.get("error", {})
        raise RuntimeError(f"{endpoint}: {err.get('code')}: {err.get('message')}")
    return data["value"]


def replace_once(text, pairs, where):
    for old, new in pairs:
        n = text.count(old)
        if n != 1:
            raise SystemExit(f"STOP: {where}: the text to replace occurs {n} times, expected once: {old[:60]!r}")
        text = text.replace(old, new)
    return text


def live():
    st = call("state", {})
    sch = call("schedules", {})
    return st, sch, {b["name"]: b for b in st["bots"]}


def overlay(bots, plan_path):
    """Lays the Bot texts and new Bots of an earlier plan over `bots`, to plan a batch that follows it; never for apply.

    Returns the titles of the schedules that plan creates."""
    titles = set()
    for s in json.load(open(plan_path)):
        if s["op"] in ("schedule-create", "schedule-recreate"):
            titles.add(s["new"]["title"])
        if s["op"] == "update-bot":
            b = {**bots.pop(s["bot"]), "instructions": s["new"], **s.get("set", {})}
            bots[b["name"]] = b
        elif s["op"] == "create-bot":
            b = s["body"]
            bots[b["name"]] = {"id": "(planned)", "name": b["name"], "instructions": b["instructions"], "capabilities": s["capabilities"]}
    return titles


def build(payload, st, sch, bots, planned=()):
    """Returns the full list of steps with old and new values; changes nothing."""
    need = payload.get("requires", {})
    for name in need.get("bots", []):
        if name not in bots:
            raise SystemExit(f"STOP: this batch needs the Bot {name}; apply the batch that creates it first")
    active = {t["title"] for t in sch["tasks"] if t["status"] == "active"} | set(planned)
    for title in need.get("schedules", []):
        if title not in active:
            raise SystemExit(f"STOP: this batch needs the active schedule {title}; apply the batch that creates it first")
    steps = []
    edited = {}
    for e in payload.get("bot_edits", []):
        b = bots.get(e["bot"]) or sys.exit(f"STOP: no Bot named {e['bot']}")
        if "instructions" in e:
            new = e["instructions"].strip()
        else:
            new = replace_once(b.get("instructions") or "", e.get("replace", []), e["bot"])
        if e.get("prepend"):
            new = (e["prepend"].strip() + "\n\n" + new.lstrip()).strip()
        if e.get("append"):
            new = (new.rstrip() + "\n\n" + e["append"].strip()).strip()
        edited[e["bot"]] = new
        step = {"op": "update-bot", "bot": e["bot"], "id": b["id"], "old": b.get("instructions") or "", "new": new}
        sets = e.get("set", {})
        if set(sets) - {"name", "role", "workDir"}:
            raise SystemExit(f"STOP: {e['bot']}: set takes only name, role and workDir")
        if sets.get("name", e["bot"]) != e["bot"] and sets["name"] in bots:
            raise SystemExit(f"STOP: a Bot named {sets['name']} already exists")
        if sets.get("workDir") and not sets["workDir"].startswith(WORKSPACE + "/"):
            raise SystemExit(f"STOP: {sets['workDir']} is not under {WORKSPACE}")
        if sets:
            step["set"], step["old_set"] = sets, {k: b.get(k) for k in sets}
        steps.append(step)
    for nb in payload.get("new_bots", []):
        if nb["name"] in bots:
            raise SystemExit(f"STOP: a Bot named {nb['name']} already exists")
        src = bots.get(nb["copy_from"]) or sys.exit(f"STOP: no Bot named {nb['copy_from']}")
        base = edited.get(nb["copy_from"], src.get("instructions") or "")
        body = {
            "name": nb["name"],
            "role": nb.get("role", src.get("role")),
            "color": nb.get("color", src.get("color")),
            "instructions": nb["instructions"] if "instructions" in nb else replace_once(base, nb.get("replace", []), nb["name"]),
            "brief": nb["brief"],
            "model": nb.get("model", src.get("model")),
            "workDir": nb["workDir"],
            "section": nb.get("section", "改编"),
        }
        if nb.get("effort"):
            body["effort"] = nb["effort"]
        own = list(nb.get("capabilities", []))
        if nb.get("copy_capabilities"):
            copied = [c for c in (src.get("capabilities") or []) if c not in nb.get("drop_capabilities", [])]
            own = copied + [c for c in own if c not in copied]
        steps.append({"op": "create-bot", "body": body, "capabilities": own})
    have = {c.get("name"): c for c in _caps(st)}
    for s in payload.get("skills", []):
        steps.append({"op": "capability-save", "name": s["name"], "exists": s["name"] in have,
                      "old": have[s["name"]].get("content") if s["name"] in have else None,
                      "body": {"name": s["name"], "kind": "skill", "description": s["description"], "content": s["content"]}})
    caps = {c.get("name"): c for c in _caps(st)}
    for e in payload.get("skill_edits", []):
        c = caps.get(e["name"]) or sys.exit(f"STOP: no skill named {e['name']}")
        old = c.get("content") or ""
        steps.append({"op": "capability-save", "name": e["name"], "exists": True, "old": old,
                      "body": {"name": e["name"], "kind": "skill", "description": c.get("description") or "",
                               "content": replace_once(old, e["replace"], e["name"])}})
    known = set(caps) | {s["name"] for s in payload.get("skills", [])}
    for c in [a["capability"] for a in payload.get("attach", [])] + [c for x in steps if x["op"] == "create-bot" for c in x["capabilities"]]:
        if c not in known:
            raise SystemExit(f"STOP: no skill named {c}")
    for a in payload.get("attach", []):
        b = bots.get(a["bot"])
        if b is None and a["bot"] not in [nb["name"] for nb in payload.get("new_bots", [])]:
            raise SystemExit(f"STOP: no Bot named {a['bot']}")
        if b is not None and a["capability"] in (b.get("capabilities") or []):
            continue
        steps.append({"op": "bot-capability", "bot": a["bot"], "name": a["capability"]})
    for f in payload.get("files", []):
        path = f["path"]
        if not path.startswith(WORKSPACE + "/") or ".." in path.split("/"):
            raise SystemExit(f"STOP: {path} is not under {WORKSPACE}")
        old = open(path, encoding="utf-8").read() if os.path.exists(path) else None
        mode = f.get("mode")
        if "edit" in f or "append" in f:
            if old is None:
                raise SystemExit(f"STOP: {path} is not there to edit")
            text = replace_once(old, f.get("edit", []), path)
            if f.get("append"):
                text = text.rstrip("\n") + "\n\n" + f["append"].strip("\n") + "\n"
            f = {**f, "content": text, "replace": True}
            mode = mode or format(os.stat(path).st_mode & 0o777, "04o")
        if old is not None and old != f["content"] and not f.get("replace"):
            raise SystemExit(f"STOP: {path} exists with other content")
        if old != f["content"]:
            steps.append({"op": "write-file", "path": path, "content": f["content"], "mode": mode or "0644",
                          "owner": f.get("owner", "muse-cloud"), "old": old})
    for g in payload.get("git_init", []):
        if os.path.exists(os.path.join(g["path"], ".git")):
            raise SystemExit(f"STOP: {g['path']} is already a git repository")
        steps.append({"op": "git-init", **g})
    for g in payload.get("git_commits", []):
        repo = g["repo"]
        if not repo.startswith(WORKSPACE + "/") or not os.path.isdir(os.path.join(repo, ".git")):
            raise SystemExit(f"STOP: {repo} is not a git repository under {WORKSPACE}")
        for rel in [w["path"] for w in g.get("write", [])] + list(g.get("remove", [])):
            if rel.startswith("/") or ".." in rel.split("/") or rel.split("/")[0] in (".git", ""):
                raise SystemExit(f"STOP: {rel} is not a path inside {repo}")
        writes = []
        for w in g.get("write", []):
            full = os.path.join(repo, w["path"])
            old = open(full, encoding="utf-8").read() if os.path.exists(full) else None
            if old != w["content"]:
                writes.append({"path": w["path"], "content": w["content"], "old": old})
        for rel in g.get("remove", []):
            if not os.path.exists(os.path.join(repo, rel)):
                raise SystemExit(f"STOP: {os.path.join(repo, rel)} is not there to remove")
        steps.append({"op": "git-commit", "repo": repo, "write": writes, "remove": list(g.get("remove", [])),
                      "author": g["author"], "message": g["message"]})
    for s in payload.get("schedules", []):
        target = s.get("target_bot")
        if s["op"] in ("recreate", "delete", "resume", "pause"):
            matches = [t for t in sch["tasks"] if t["id"].endswith(s["id_tail"]) and t["title"] == s["title"]]
            if len(matches) != 1:
                raise SystemExit(f"STOP: schedule {s['title']} ({s['id_tail']}) found {len(matches)} times")
            old = matches[0]
            step = {"op": "schedule-" + s["op"], "old": old}
            if s["op"] == "recreate":
                prompt = s.get("prompt") or replace_once(old["prompt"], s.get("replace", []), s["title"])
                step["new"] = {"title": s.get("new_title", old["title"]), "prompt": prompt, "when": s["when"],
                               "target_bot": target or (None if old.get("roomId") else _owner(bots, old))}
                if not target and old.get("roomId"):
                    step["new"]["target_room"] = old["roomId"]
                step["resume_old_after"] = False
            steps.append(step)
        elif s["op"] == "create":
            if any(t["title"] == s["title"] and t["status"] == "active" for t in sch["tasks"]):
                raise SystemExit(f"STOP: an active schedule titled {s['title']} already exists")
            steps.append({"op": "schedule-create", "new": {"title": s["title"], "prompt": s["prompt"], "when": s["when"], "target_bot": target,
                                                           **({"target_room": s["target_room"]} if s.get("target_room") else {})}})
    return steps


def _caps(st):
    items = st.get("capabilities")
    items = items.get("items", items) if isinstance(items, dict) else items
    return list(items.values()) if isinstance(items, dict) else (items or [])


def _owner(bots, task):
    for b in bots.values():
        if b["id"] == task.get("botId") or b.get("sessionId") == task.get("sessionId"):
            return b["name"]
    raise SystemExit(f"STOP: cannot tell whose task {task['title']} is")


def monitor_lines(payload, sch):
    """Whether each named schedule is marked as monitoring; only schedule_monitor (a Bot tool) sets the mark."""
    out = []
    for title in payload.get("monitor", []):
        found = [t for t in sch["tasks"] if t["title"] == title and t["status"] != "ended"]
        state = "；".join(f"{t['status']}，{'已标巡检' if t.get('monitor') else '未标巡检'}" for t in found) or "现在没有（这一批建）"
        out.append(f"巡检标记  {title}：{state}")
    return out


def monitor_plan_lines(steps, bots):
    """Plan lines for recreated schedules that are marked as monitoring now: the mark is kept per task id, so it is lost."""
    out = []
    for s in steps:
        old = s.get("old") or {}
        if s["op"] == "schedule-recreate" and old.get("monitor"):
            out.append(f"巡检标记  {old['title']}：现在已标巡检，重建后标记会丢；apply 后会叫 {_owner(bots, old)} 用 schedule_monitor 重标，并读回有没有标上")
    return out


def marks_to_restore(steps, payload):
    """Titles of recreated or new schedules to mark as monitoring again: the old task was marked, or the payload lists the title under `monitor`."""
    wanted = set(payload.get("monitor", []))
    out = []
    for s in steps:
        if s["op"] in ("schedule-recreate", "schedule-create"):
            title = s["new"]["title"]
            if (title in wanted or (s.get("old") or {}).get("monitor")) and title not in out:
                out.append(title)
    return out


def remark_monitor(titles, since, live_fn=None, send=None, wait=120, poll=10, sleep=None):
    """Asks the Bot that owns each schedule made since `since` (a UTC ISO time) under one of `titles` to mark it as monitoring.

    Only the Bot's own schedule_monitor tool sets the mark and a recreated task has a new id, so the old mark is gone. The mark is then
    read back for up to `wait` seconds. Returns {title: True when the mark is set}.
    """
    live_fn, send, sleep = live_fn or live, send or call, sleep or time.sleep
    _, sch, bots = live_fn()
    result, pending = {}, {}
    for title in titles:
        made = [t for t in sch["tasks"] if t["title"] == title and t["status"] == "active" and (t.get("createdAt") or "") >= since]
        if not made:
            print(f"巡检标记  {title}：找不到这次新建的任务，没法叫它的 Bot 重标")
            result[title] = False
            continue
        task = max(made, key=lambda t: t.get("createdAt") or "")
        if task.get("monitor"):
            print(f"巡检标记  {title}：已标巡检")
            result[title] = True
            continue
        owner = bots[_owner(bots, task)]
        send("send", {"sessionId": owner["sessionId"], "text": (
            f"请用 schedule_monitor 把定时任务「{title}」（新 id 以 {task['id'][-8:]} 结尾）标成巡检任务（monitor: true）。"
            "这个任务刚重建过，原来的巡检标记丢了，不标的话空转会被自动暂停。标好后回一句「已标巡检」；不用等别的活，现在就做。")})
        print(f"巡检标记  {title}：重建后标记丢了，已叫 {owner['name']} 用 schedule_monitor 重标")
        pending[title] = task["id"]
    waited = 0
    while pending and waited < wait:
        sleep(poll)
        waited += poll
        _, sch, _ = live_fn()
        for title, task_id in list(pending.items()):
            if any(t["id"] == task_id and t.get("monitor") for t in sch["tasks"]):
                print(f"巡检标记  {title}：已标上（等了约 {waited} 秒）")
                result[title] = True
                del pending[title]
    for title in pending:
        print(f"巡检标记  {title}：{wait} 秒内没标上；它的 Bot 忙完会标，之后用 plan 再读一次，没标上就再叫一次")
        result[title] = False
    return result


def describe(steps, out, extra=()):
    lines = list(extra)
    for s in steps:
        op = s["op"]
        if op == "update-bot":
            sets = "".join(f"；{k} {s['old_set'][k]} -> {v}" for k, v in s.get("set", {}).items())
            lines.append(f"改设定  {s['bot']}: {len(s['old'])} -> {len(s['new'])} 字{sets}")
        elif op == "create-bot":
            b = s["body"]
            lines.append(f"建 Bot  {b['name']}（{b['role']}，{b['model'].split('/')[-1]}，{b.get('effort') or '默认'}，{b['workDir']}）"
                         f" 设定 {len(b['instructions'])} 字，能力 {s['capabilities'] or '无'}")
        elif op == "capability-save":
            lines.append(f"{'改' if s['exists'] else '加'}技能  {s['name']}（{len(s['body']['content'])} 字）")
        elif op == "bot-capability":
            lines.append(f"挂技能  {s['bot']} <- {s['name']}")
        elif op == "write-file":
            lines.append(f"{'改' if s['old'] is not None else '写'}文件  {s['path']}（{len(s['content'])} 字，{s['owner']} {s['mode']}）")
        elif op == "git-init":
            lines.append(f"建 git  {s['path']}（提交署名 {s['name']}，只在本机，不加远端）")
        elif op == "git-commit":
            made = [w["path"] for w in s["write"] if w["old"] is None]
            changed = [w["path"] for w in s["write"] if w["old"] is not None]
            lines.append(f"git 提交  {s['repo']}：新写 {len(made)} 个 {made}，改 {changed}，删 {s['remove']}，作者 {s['author']}")
        elif op.startswith("schedule-"):
            old, new = s.get("old"), s.get("new")
            if op == "schedule-recreate":
                to = f"给 {new['target_bot']}" if new["target_bot"] else "发在原来的群里"
                lines.append(f"换定时  {old['title']}（{old['status']}，{old.get('rrule', '').split('RRULE:')[-1] or old.get('kind')}）-> {new['title']} {json.dumps(new['when'], ensure_ascii=False)}，{to}，提示 {len(old['prompt'])} -> {len(new['prompt'])} 字")
            elif op == "schedule-create":
                lines.append(f"建定时  {new['title']} {json.dumps(new['when'], ensure_ascii=False)}，给 {new['target_bot']}，提示 {len(new['prompt'])} 字")
            else:
                lines.append(f"{op}  {old['title']}（{old['status']}）")
    print("\n".join(lines))
    with open(out, "w") as f:
        json.dump(steps, f, ensure_ascii=False, indent=1)
    os.chmod(out, 0o600)
    print("全文:", out)


def latest_switch():
    """Return the release operation folder whose `switched.ok` is newest, or None when nothing was ever switched.

    Only this folder describes the running release: an older folder left with `switched.ok` and no `checked.ok` was
    superseded by a later switch and no longer has a check that a Bot change could upset.
    """
    switched = glob.glob(f"{OPS}/release-main-*/switched.ok")
    if not switched:
        return None
    return os.path.dirname(max(switched, key=os.path.getmtime))


def release_waiting():
    """Return the latest switched release folder while it still waits for its check, otherwise None."""
    d = latest_switch()
    if d and not os.path.exists(f"{d}/checked.ok") and not os.path.exists(f"{d}/rolled-back.ok"):
        return d
    return None


def release_line():
    d = latest_switch()
    if d is None:
        return "发版门  没有切换过的发版，apply 不会被挡"
    if release_waiting():
        return f"发版门  最新一次切换 {os.path.basename(d)} 还没 check，apply 会被挡"
    return f"发版门  最新一次切换 {os.path.basename(d)} 已 check 或已撤回，apply 不会被挡"


def apply(steps, payload_path):
    waiting = release_waiting()
    if waiting:
        raise SystemExit(f"STOP: {waiting} is switched but not checked; a new Bot now would upset its check")
    lockf = open(LOCK, "a")
    try:
        fcntl.flock(lockf, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        raise SystemExit("STOP: another deploy holds the cloud deploy lock")
    stamp = datetime.datetime.now(TZ).strftime("%Y%m%dT%H%M%S")
    before = os.path.join(os.path.dirname(os.path.abspath(payload_path)), f"before-{stamp}.json")
    record = {"payload": os.path.abspath(payload_path), "at": stamp, "steps": steps, "done": []}

    def save():
        with open(before, "w") as f:
            json.dump(record, f, ensure_ascii=False, indent=1)
        os.chmod(before, 0o600)

    save()
    print("先存下要换掉的原文:", before)
    st, sch, bots = live()
    u = pwd.getpwnam("muse-cloud")
    for s in steps:
        op = s["op"]
        if op == "update-bot":
            d = s.get("set", {}).get("workDir")
            if d:
                os.makedirs(d, mode=0o750, exist_ok=True)
                os.chown(d, u.pw_uid, u.pw_gid)
            call("update-bot", {"id": s["id"], "instructions": s["new"], **s.get("set", {})})
        elif op == "create-bot":
            d = s["body"]["workDir"]
            os.makedirs(d, mode=0o750, exist_ok=True)
            os.chown(d, u.pw_uid, u.pw_gid)
            made = call("create-bot", s["body"])
            s["createdId"] = made.get("id")
            time.sleep(1.5)
            for cap in s["capabilities"]:
                call("bot-capability", {"botId": made["id"], "name": cap, "attached": True})
        elif op == "capability-save":
            call("capability-save", s["body"])
        elif op == "bot-capability":
            st, sch, bots = live()
            call("bot-capability", {"botId": bots[s["bot"]]["id"], "name": s["name"], "attached": True})
        elif op == "write-file":
            write_file(s, u)
        elif op == "git-init":
            git_init(s)
        elif op == "git-commit":
            s["commit"] = git_commit(s, u, os.path.join(os.path.dirname(os.path.abspath(payload_path)), f"aside-{record['at']}"))
        elif op == "schedule-recreate":
            _create_schedule(s["new"])
            call("schedule-delete", {"sessionId": s["old"]["sessionId"], "id": s["old"]["id"]})
        elif op == "schedule-create":
            _create_schedule(s["new"])
        elif op in ("schedule-resume", "schedule-pause"):
            call("schedule-set-active", {"sessionId": s["old"]["sessionId"], "id": s["old"]["id"],
                                         "active": op == "schedule-resume", "updatedAt": s["old"].get("updatedAt")})
        elif op == "schedule-delete":
            call("schedule-delete", {"sessionId": s["old"]["sessionId"], "id": s["old"]["id"]})
        record["done"].append(op + " " + step_label(s))
        save()
        print("done:", record["done"][-1])
    readback(steps)
    titles = marks_to_restore(steps, json.load(open(payload_path)))
    if titles:
        remark_monitor(titles, _iso(stamp))


def step_label(s):
    """What a finished step is called in the record: its Bot, skill, file path or schedule title."""
    for key in ("bot", "name", "path"):
        if s.get(key):
            return s[key]
    if isinstance(s.get("body"), dict) and s["body"].get("name"):
        return s["body"]["name"]
    for key in ("new", "old"):
        if isinstance(s.get(key), dict) and s[key].get("title"):
            return s[key]["title"]
    return ""


def write_file(s, u):
    """Writes atomically; parent folders are made for muse-cloud."""
    path = s["path"]
    parent = os.path.dirname(path)
    missing = []
    while not os.path.isdir(parent):
        missing.append(parent)
        parent = os.path.dirname(parent)
    for d in reversed(missing):
        os.mkdir(d, 0o750)
        os.chown(d, u.pw_uid, u.pw_gid)
    tmp = path + ".team-sprint-tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(s["content"])
    os.chmod(tmp, int(s["mode"], 8))
    if s["owner"] == "muse-cloud":
        os.chown(tmp, u.pw_uid, u.pw_gid)
    os.replace(tmp, path)


def _git(repo, *args, check=True):
    """Runs git in `repo`, as muse-cloud when this runs as root (the repository belongs to muse-cloud)."""
    cmd = ["git", "-C", repo, *args]
    if os.geteuid() == 0:
        cmd = ["runuser", "-u", "muse-cloud", "--", "env", f"HOME={pwd.getpwnam('muse-cloud').pw_dir}"] + cmd
    return subprocess.run(cmd, check=check, capture_output=True, text=True)


def git_commit(s, u, aside):
    """Writes and removes the step's files and commits only those paths under its author; returns the commit id.

    A path to remove that git does not track goes to `aside`/<path> (recorded in `s["moved"]`), so nothing is deleted."""
    if _git(s["repo"], "diff", "--cached", "--quiet", check=False).returncode:
        raise SystemExit(f"STOP: {s['repo']} has staged changes that are not this batch's")
    for w in s["write"]:
        write_file({"path": os.path.join(s["repo"], w["path"]), "content": w["content"], "mode": "0644",
                    "owner": "muse-cloud" if os.geteuid() == 0 else ""}, u)
    s["moved"] = {}
    for rel in s["remove"]:
        if _git(s["repo"], "ls-files", "--error-unmatch", "--", rel, check=False).returncode == 0:
            _git(s["repo"], "rm", "-r", "-q", "--", rel)
        else:
            to = os.path.join(aside, rel)
            os.makedirs(os.path.dirname(to), mode=0o700, exist_ok=True)
            shutil.move(os.path.join(s["repo"], rel), to)
            s["moved"][rel] = to
    if s["write"]:
        _git(s["repo"], "add", "--", *[w["path"] for w in s["write"]])
    _git(s["repo"], "commit", "-q", "--author", s["author"], "-m", s["message"])
    return _git(s["repo"], "rev-parse", "HEAD").stdout.strip()


def git_init(s):
    """Makes the folder a local git repository owned by muse-cloud and commits what is there."""
    def git(*args):
        home = pwd.getpwnam("muse-cloud").pw_dir
        subprocess.run(["runuser", "-u", "muse-cloud", "--", "env", f"HOME={home}", "git", "-C", s["path"], *args],
                       check=True, capture_output=True, text=True)
    git("init", "-q")
    git("config", "user.name", s["name"])
    git("config", "user.email", s["email"])
    git("config", "core.quotepath", "off")
    git("add", "-A")
    git("commit", "-q", "-m", s["message"])


def _create_schedule(new):
    st, sch, bots = live()
    target = new.get("target_room") or bots[new["target_bot"]]["id"]
    call("schedule-create", {"target": target, "title": new["title"], "prompt": new["prompt"], "when": new["when"]})


def when_of(task):
    """The settings-form timing that runs a stored task again; an rrule becomes `every` and loses its clock phase."""
    if task.get("kind") == "every":
        return {"kind": "every", "minutes": int(task["everySeconds"] // 60)}
    if task.get("kind") in ("daily", "weekly"):
        when = {"kind": task["kind"], "time": task["time"][:5], "timeZone": task.get("timeZone") or "Asia/Shanghai"}
        return {**when, "weekdays": task["weekdays"]} if task["kind"] == "weekly" else when
    m = re.search(r"FREQ=(HOURLY|MINUTELY)(?:;INTERVAL=(\d+))?", task.get("rrule") or "")
    if m:
        n = int(m.group(2) or 1)
        return {"kind": "every", "minutes": n * 60 if m.group(1) == "HOURLY" else n}
    return None


def readback(steps):
    st, sch, bots = live()
    secs = {x["id"]: x.get("name") for x in st.get("sections") or [] if isinstance(x, dict)}
    for s in steps:
        if s["op"] == "update-bot":
            name = s.get("set", {}).get("name", s["bot"])
            b = bots.get(name)
            if b is None:
                print(f"readback {name}: MISSING")
                continue
            sets = all(b.get(k) == v for k, v in s.get("set", {}).items())
            print(f"readback {name}: instructions_match={(b.get('instructions') or '').strip() == s['new'].strip()} set_match={sets}")
        elif s["op"] == "create-bot":
            b = bots.get(s["body"]["name"])
            if b is None:
                print(f"readback {s['body']['name']}: MISSING")
                continue
            print(f"readback {b['name']}: section={secs.get(b.get('sectionId'))} model={b.get('model')} effort={b.get('effort')} "
                  f"workDir={b.get('workDir')} caps={b.get('capabilities')} instructions_match={(b.get('instructions') or '').strip() == s['body']['instructions'].strip()}")
    for t in sch["tasks"]:
        if t["status"] != "ended" and any(t["title"] == (s.get("new") or {}).get("title") for s in steps if isinstance(s.get("new"), dict)):
            nxt = datetime.datetime.fromisoformat(t["scheduledAt"].replace("Z", "+00:00")).astimezone(TZ).strftime("%m-%d %H:%M") if t.get("scheduledAt") else "-"
            print(f"readback schedule {t['title']}: {t['status']} next {nxt} id {t['id'][-8:]}")


def restore(path, really):
    rec = json.load(open(path))
    st, sch, bots = live()
    began = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")
    remark = []
    for s in reversed(rec["steps"]):
        op = s["op"]
        if op == "update-bot":
            back = {k: ("" if v is None else v) for k, v in s.get("old_set", {}).items()}
            print(("put back" if really else "would put back"), "instructions of", s["bot"], *(f"{k}={v!r}" for k, v in back.items()))
            if really:
                call("update-bot", {"id": s["id"], "instructions": s["old"], **back})
        elif op == "create-bot":
            b = bots.get(s["body"]["name"])
            if b:
                print(("delete" if really else "would delete"), "Bot", b["name"], "(its chats are archived, not erased)")
                if really:
                    call("delete-bot", {"id": b["id"]})
        elif op in ("schedule-recreate", "schedule-create"):
            for t in sch["tasks"]:
                if t["title"] == s["new"]["title"] and t["status"] != "ended" and t["createdAt"] >= _iso(rec["at"]):
                    print(("delete" if really else "would delete"), "schedule", t["title"], t["id"][-8:])
                    if really:
                        call("schedule-delete", {"sessionId": t["sessionId"], "id": t["id"]})
            if op == "schedule-recreate":
                old = s["old"]
                print(("recreate" if really else "would recreate"), "schedule", old["title"], "as", old["status"])
                if really:
                    when = when_of(old)
                    if when is None:
                        print(f"  recreate {old['title']} by hand from {path}: its timing is {old.get('rrule') or old.get('kind')}")
                        continue
                    target = old.get("roomId") or bots[_owner(bots, old)]["id"]
                    call("schedule-create", {"target": target, "title": old["title"], "prompt": old["prompt"], "when": when})
                    if old.get("monitor") and old["status"] != "paused":
                        remark.append(old["title"])
                    if old["status"] == "paused":
                        _, sch2, _ = live()
                        made = [t for t in sch2["tasks"] if t["title"] == old["title"] and t["status"] == "active"][-1]
                        call("schedule-set-active", {"sessionId": made["sessionId"], "id": made["id"], "active": False, "updatedAt": made.get("updatedAt")})
        elif op == "git-commit":
            print(("revert" if really else "would revert"), s.get("commit") or "(never committed)", "in", s["repo"])
            if really and s.get("commit"):
                _git(s["repo"], "revert", "--no-edit", s["commit"])
            for rel, at in (s.get("moved") or {}).items():
                print(("move back" if really else "would move back"), at, "->", os.path.join(s["repo"], rel))
                if really and os.path.exists(at) and not os.path.exists(os.path.join(s["repo"], rel)):
                    shutil.move(at, os.path.join(s["repo"], rel))
        elif op in ("schedule-resume", "schedule-pause"):
            print(("set back" if really else "would set back"), s["old"]["title"], "to", s["old"]["status"])
            if really:
                _, sch2, _ = live()
                now = [t for t in sch2["tasks"] if t["id"] == s["old"]["id"]]
                if not now:
                    print("  not found; nothing to set back")
                    continue
                call("schedule-set-active", {"sessionId": now[0]["sessionId"], "id": now[0]["id"],
                                             "active": s["old"]["status"] == "active", "updatedAt": now[0].get("updatedAt")})
        elif op == "write-file":
            aside = os.path.join(os.path.dirname(os.path.abspath(path)), "restored-" + s["path"].replace("/", "_"))
            print(("move aside" if really else "would move aside"), s["path"], "->", aside, "and", "put back the old text" if s["old"] is not None else "leave nothing")
            if really and os.path.exists(s["path"]):
                os.replace(s["path"], aside)
                if s["old"] is not None:
                    write_file({**s, "content": s["old"]}, pwd.getpwnam("muse-cloud"))
        elif op == "git-init":
            aside = os.path.join(os.path.dirname(os.path.abspath(path)), "restored-git-" + s["path"].replace("/", "_"))
            print(("move aside" if really else "would move aside"), os.path.join(s["path"], ".git"), "->", aside)
            if really and os.path.exists(os.path.join(s["path"], ".git")):
                os.replace(os.path.join(s["path"], ".git"), aside)
        elif op == "capability-save":
            if s.get("old") is not None:
                print(("put back" if really else "would put back"), "the text of skill", s["name"])
                if really:
                    call("capability-save", {**s["body"], "content": s["old"]})
            else:
                print("skill", s["name"], "stays; detach it from the Bots that use it, or delete it in Settings → Skills")
        elif op == "bot-capability":
            b = bots.get(s["bot"])
            print(("detach" if really else "would detach"), s["name"], "from", s["bot"])
            if really and b:
                call("bot-capability", {"botId": b["id"], "name": s["name"], "attached": False})
    if really and remark:
        remark_monitor(remark, began)


def _iso(stamp):
    return datetime.datetime.strptime(stamp, "%Y%m%dT%H%M%S").replace(tzinfo=TZ).astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")


def main():
    args = sys.argv[1:]
    if len(args) < 2 or args[0] not in ("plan", "apply", "restore"):
        sys.exit(__doc__)
    if args[0] == "restore":
        restore(args[1], "--apply" in args)
        return
    payload = json.load(open(args[1]))
    st, sch, bots = live()
    afters = [args[i + 1] for i, a in enumerate(args) if a == "--after"]
    if afters and args[0] == "apply":
        raise SystemExit("STOP: --after is for plan only; apply reads the live state")
    planned = set()
    for earlier in afters:
        planned |= overlay(bots, earlier)
    steps = build(payload, st, sch, bots, planned)
    describe(steps, os.path.join(os.path.dirname(os.path.abspath(args[1])), f"plan-{os.path.basename(args[1])}"),
             monitor_lines(payload, sch) + monitor_plan_lines(steps, bots))
    for line in payload.get("manual", []):
        print("手动  " + line)
    print(release_line())
    if args[0] == "apply":
        if payload.get("draft"):
            raise SystemExit(f"STOP: {args[1]} is a draft: {payload['draft']}")
        apply(steps, args[1])


if __name__ == "__main__":
    main()
