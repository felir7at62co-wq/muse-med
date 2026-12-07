#!/usr/bin/env python3
"""Look up where a transcription drama's raw episode videos are, and ask the server to fetch moved ones back from TOS.

Run by Bots as `muse-cloud`. It holds no credential and makes no network call: it reads the global index 转写生产/原片-TOS索引.json
(or the drama's own 原片-已移到TOS.json) and writes request files that the root service `muse-media-restore` answers.

  media_restore.py where <drama folder | work_id | title> [--episodes 1,2,5-8] [--json]
  media_restore.py request <drama> --episodes 48,50 --why "<text>" [--by "<Bot name>"] [--wait SECONDS]
  media_restore.py status <id>

Exit status: 0 when everything asked for is local or was restored, 1 when an episode failed or cannot be fetched, 2 on a usage or
validation error, 3 when `--wait` ran out before the server answered (the request stays queued; ask again with `status`).
"""
import argparse, datetime, json, os, re, secrets, sys, time

W = "/var/lib/muse-cloud/workspace"
BASE = W + "/转写生产"
RESTORE_DIR = W + "/.media-restore"
INDEX_NAME = "原片-TOS索引.json"
RAW_MANIFEST = "原片-已移到TOS.json"
MAX_EPISODES = 200
TEXT_MAX = 500
POLL_SECONDS = 2.0
ID_RE = re.compile(r"^[0-9A-Za-z][0-9A-Za-z_-]{0,79}$")
OK = ("restored", "already_local")
LABEL = {"local": "在本机 原片/", "tos": "在 TOS（可取回）", "missing": "移走前就已删除，需从红果重新下载", "unknown": "没有记录"}


class UsageError(Exception):
    pass


def folders():
    return sorted(d for d in os.listdir(BASE) if not d.startswith(".") and os.path.isdir(os.path.join(BASE, d)) and not os.path.islink(os.path.join(BASE, d)))


def resolve(name):
    """The one drama folder that `name` names: the folder itself, its work_id, or its title (exact, then unique prefix)."""
    all_ = folders()
    if name in all_:
        return name
    by_id = [d for d in all_ if d.endswith("-" + name)]
    if re.match(r"^\d{15,}$", name) and len(by_id) == 1:
        return by_id[0]
    titled = [d for d in all_ if re.search(r"^(.*)-\d{15,}$", d)]
    exact = [d for d in titled if d.rsplit("-", 1)[0] == name]
    pick = exact or [d for d in titled if d.rsplit("-", 1)[0].startswith(name)]
    if len(pick) == 1:
        return pick[0]
    if not pick:
        raise UsageError("没有找到剧：%s" % name)
    raise UsageError("有多部剧对得上 %s，请用完整文件夹名：\n  %s" % (name, "\n  ".join(pick)))


def parse_episodes(text):
    out = set()
    for part in str(text).replace("，", ",").split(","):
        part = part.strip()
        m = re.match(r"^(\d{1,4})(?:-(\d{1,4}))?$", part)
        if not m:
            raise UsageError("集数写法不对：%r（例：1,2,5-8）" % part)
        a, b = int(m.group(1)), int(m.group(2) or m.group(1))
        if not 1 <= a <= b <= 9999:
            raise UsageError("集数要在 1–9999 之间：%r" % part)
        out.update(range(a, b + 1))
        if len(out) > MAX_EPISODES:
            raise UsageError("一次最多 %d 集" % MAX_EPISODES)
    if not out:
        raise UsageError("没有给集数")
    return sorted(out)


def load_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def record_of(folder):
    """{episodes: {int: {key, size, sha256}}, missing: set, source} from the index, or else from the drama's manifest."""
    idx = load_json(os.path.join(BASE, INDEX_NAME))
    for d in (idx or {}).get("dramas", []) if isinstance(idx, dict) else []:
        if isinstance(d, dict) and d.get("folder") == folder:
            eps = {int(k): v for k, v in (d.get("episodes") or {}).items() if str(k).isdigit()}
            return dict(episodes=eps, missing={int(e) for e in d.get("missing_before_move") or [] if str(e).isdigit()}, source="index")
    m = load_json(os.path.join(BASE, folder, RAW_MANIFEST))
    if isinstance(m, dict):
        eps = {}
        for x in m.get("files", []):
            n = re.match(r"^0*(\d{1,4})\.mp4$", str(x.get("name")))
            if n:
                eps[int(n.group(1))] = dict(key=x.get("key"), size=x.get("size"), sha256=x.get("sha256"))
        mm = m.get("missing_before_move")
        missing = {int(e) for e in mm.get("episodes", []) if str(e).isdigit()} if isinstance(mm, dict) else set()
        return dict(episodes=eps, missing=missing, source="manifest")
    return dict(episodes={}, missing=set(), source="none")


def local_episodes(folder):
    raw = os.path.join(BASE, folder, "原片")
    out = {}
    try:
        names = os.listdir(raw)
    except OSError:
        return out
    for x in names:
        m = re.match(r"^0*(\d{1,4})\.mp4$", x)
        p = os.path.join(raw, x)
        if m and os.path.isfile(p) and not os.path.islink(p):
            out[int(m.group(1))] = x
    return out


def where(folder, episodes=None):
    """[(episode, state, detail)] with state one of local, tos, missing, unknown."""
    rec, local = record_of(folder), local_episodes(folder)
    eps = episodes or sorted(set(local) | set(rec["episodes"]) | rec["missing"])
    rows = []
    for ep in eps:
        if ep in local:
            rows.append((ep, "local", dict(file="原片/" + local[ep], in_tos=ep in rec["episodes"])))
        elif ep in rec["episodes"]:
            rows.append((ep, "tos", dict(key=rec["episodes"][ep].get("key"), sha256=rec["episodes"][ep].get("sha256"))))
        elif ep in rec["missing"]:
            rows.append((ep, "missing", {}))
        else:
            rows.append((ep, "unknown", {}))
    return rows, rec["source"]


def print_where(folder, rows, source, as_json):
    if as_json:
        print(json.dumps(dict(folder=folder, source=source, episodes={str(ep): dict(state=s, **d) for ep, s, d in rows}), ensure_ascii=False, indent=1))
        return
    print("%s（记录来源：%s）" % (folder, {"index": "全局索引", "manifest": "本剧清单", "none": "无"}[source]))
    for ep, state, d in rows:
        extra = ""
        if state == "tos":
            extra = "  key=%s sha256=%s" % (d.get("key"), d.get("sha256"))
        elif state == "local":
            extra = "  %s%s" % (d["file"], "（TOS 也有）" if d["in_tos"] else "")
        print("第%d集  %s%s" % (ep, LABEL[state], extra))


def request_dir():
    return os.path.join(RESTORE_DIR, "requests")


def done_path(rid):
    return os.path.join(RESTORE_DIR, "done", rid + ".json")


def submit(folder, episodes, why, by):
    """Write one request file in incoming/, rename it into requests/ and return its id. The path unit fires while requests/ is not
    empty, so requests/ only ever holds whole requests."""
    rid = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + secrets.token_hex(4)
    body = json.dumps(dict(id=rid, folder=folder, episodes=episodes, why=why, by=by,
                           requested_at=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"), uid=os.getuid()),
                      ensure_ascii=False).encode()
    d = request_dir()
    tmp = os.path.join(RESTORE_DIR, "incoming", ".%s.tmp" % rid)
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o640)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(body)
        os.rename(tmp, os.path.join(d, rid + ".json"))
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    return rid


def print_result(res):
    """Print a served result; returns the exit status it stands for."""
    if res.get("status") == "rejected":
        print("请求 %s 被拒：%s" % (res.get("id"), res.get("reason")))
        return 1
    bad = 0
    print("请求 %s（%s）%s 处理完：" % (res.get("id"), res.get("folder"), res.get("served_at")))
    for ep, r in sorted((res.get("results") or {}).items(), key=lambda kv: int(kv[0])):
        print("第%s集  %s%s" % (ep, r.get("status"), ("  " + r["reason"]) if r.get("reason") else ""))
        bad += r.get("status") not in OK
    return 1 if bad else 0


def status(rid):
    if not ID_RE.match(rid):
        raise UsageError("编号不对：%r" % rid)
    res = load_json(done_path(rid))
    if isinstance(res, dict):
        return print_result(res)
    if os.path.exists(os.path.join(request_dir(), rid + ".json")):
        print("请求 %s 还在排队" % rid)
        return 3
    print("没有这个请求：%s" % rid)
    return 2


def cmd_request(a):
    folder = resolve(a.drama)
    episodes = parse_episodes(a.episodes)
    why, by = (a.why or "").strip(), (a.by or "").strip() or None
    if not why or len(why) > TEXT_MAX:
        raise UsageError("--why 必填，最多 %d 字" % TEXT_MAX)
    if by and len(by) > TEXT_MAX:
        raise UsageError("--by 最多 %d 字" % TEXT_MAX)
    rows, _ = where(folder, episodes)
    cannot = [(ep, s) for ep, s, _ in rows if s in ("missing", "unknown")]
    if cannot:
        for ep, s in cannot:
            print("第%d集  %s" % (ep, LABEL[s]))
        raise UsageError("这些集不在 TOS，取不回；去掉它们再发")
    need = [ep for ep, s, _ in rows if s == "tos"]
    for ep, s, d in rows:
        if s == "local":
            print("第%d集  已在本机 %s" % (ep, d["file"]))
    if not need:
        print("都在本机，不用取回")
        return 0
    rid = submit(folder, need, why, by)
    print(rid)
    if a.wait is None:
        return 0
    deadline = time.time() + max(0.0, a.wait)
    while True:
        res = load_json(done_path(rid))
        if isinstance(res, dict):
            return print_result(res)
        if time.time() >= deadline:
            print("还没处理完；稍后用 `media_restore.py status %s` 查看" % rid)
            return 3
        time.sleep(POLL_SECONDS)


def main(argv=None):
    p = argparse.ArgumentParser(prog="media_restore.py", description="查原片在哪，并请服务器从 TOS 取回")
    sub = p.add_subparsers(dest="cmd", required=True)
    w = sub.add_parser("where", help="每集原片在哪")
    w.add_argument("drama"); w.add_argument("--episodes"); w.add_argument("--json", action="store_true")
    r = sub.add_parser("request", help="请服务器取回几集")
    r.add_argument("drama"); r.add_argument("--episodes", required=True); r.add_argument("--why", required=True)
    r.add_argument("--by"); r.add_argument("--wait", type=float)
    s = sub.add_parser("status", help="看一个请求的结果")
    s.add_argument("id")
    a = p.parse_args(argv)
    try:
        if a.cmd == "where":
            folder = resolve(a.drama)
            rows, source = where(folder, parse_episodes(a.episodes) if a.episodes else None)
            print_where(folder, rows, source, a.json)
            return 0
        if a.cmd == "request":
            return cmd_request(a)
        return status(a.id)
    except UsageError as e:
        print(str(e), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
