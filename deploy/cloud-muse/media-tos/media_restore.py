#!/usr/bin/env python3
"""Look up where a transcription drama's raw episode videos are, and ask the server to fetch moved ones back from TOS.

Run by Bots as `muse-cloud`. It holds no credential and makes no network call: it reads the global index 转写生产/原片-TOS索引.json
(or the drama's own 原片-已移到TOS.json) and writes request files that the root service `muse-media-restore` answers.

  media_restore.py where <drama folder | work_id | title> [--episodes 1,2,5-8] [--json]
  media_restore.py request <drama> --episodes 48,50 --why "<text>" [--by "<Bot name>"] [--wait SECONDS]
  media_restore.py status <id>
  media_restore.py restore <drama> (--episodes 1,2,5-8 | --paths <path>... | --all) --why "<text>" [--scope frames|media] [--hours 6] [--plan] [--wait SECONDS]
                                     frames (or any archived file) back from TOS, by episode or by path; --plan only says how many files
  media_restore.py archive <drama> --paths frames/第3集 work/_shots --why "<text>" [--pack] [--plan] [--wait SECONDS]
                                     move your own files to TOS: each is uploaded and checked first, a note 已归档到TOS.txt stays in the folder
  media_restore.py hold <drama> --hours 6 --why "<text>" / release <drama>
                                     keep the hourly move away from this drama while you work on it / let it go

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
MEDIA_MANIFEST = "媒体-已移到TOS.json"
ARCHIVE_MANIFEST = "归档-已移到TOS.json"
OK = ("restored", "already_local", "plan", "archived", "nothing", "held", "released")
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


def episode_of_rel(rel):
    """The episode a path under frames/ belongs to (frames/0049/…, frames/第49集/…, frames/49/…, frames/0049-sheets/…), or None."""
    if len(rel) < 3 or rel[0] != "frames":
        return None
    m = re.match(r"^第?0*(\d{1,4})集?(?:-[^/]*)?$", rel[1])
    n = int(m.group(1)) if m else 0
    return n if 1 <= n <= 9999 else None


def frames_in_tos(folder):
    """What the drama's two media manifests say is in TOS under frames/: per episode and in all, and how much of it is back on the
    server. Read-only; the manifests belong to the folder's owner."""
    base = os.path.join(BASE, folder)
    seen, eps, other, moved = set(), {}, [0, 0], ""
    for name in (MEDIA_MANIFEST, ARCHIVE_MANIFEST):
        m = load_json(os.path.join(base, name))
        if not isinstance(m, dict) or not isinstance(m.get("files"), list):
            continue
        recorded = m["folder"] if isinstance(m.get("folder"), str) and m["folder"] else folder
        rb = os.path.normpath(os.path.join(BASE, recorded))
        moved = max(moved, str(m.get("updated_at") or m.get("moved_at") or ""))
        for x in m["files"]:
            path = os.path.normpath(str(x.get("path", ""))) if isinstance(x, dict) else ""
            if not path.startswith(rb + os.sep):
                continue
            rel = path[len(rb) + 1:].split(os.sep)
            if rel[0] != "frames" or tuple(rel) in seen:
                continue
            seen.add(tuple(rel))
            here = os.path.isfile(os.path.join(base, *rel))
            ep = episode_of_rel(rel)
            c = eps.setdefault(ep, [0, 0]) if ep is not None else other
            c[0] += 1
            c[1] += here
    return dict(tos=sum(c[0] for c in eps.values()) + other[0], local=sum(c[1] for c in eps.values()) + other[1], moved_at=moved or None,
                episodes={str(ep): dict(tos=c[0], local=c[1]) for ep, c in sorted(eps.items())}, other=dict(tos=other[0], local=other[1]))


def print_where(folder, rows, source, as_json, wanted=None):
    frames = frames_in_tos(folder)
    if as_json:
        print(json.dumps(dict(folder=folder, source=source, episodes={str(ep): dict(state=s, **d) for ep, s, d in rows}, frames=frames), ensure_ascii=False, indent=1))
        return
    print("%s（记录来源：%s）" % (folder, {"index": "全局索引", "manifest": "本剧清单", "none": "无"}[source]))
    for ep, state, d in rows:
        extra = ""
        if state == "tos":
            extra = "  key=%s sha256=%s" % (d.get("key"), d.get("sha256"))
        elif state == "local":
            extra = "  %s%s" % (d["file"], "（TOS 也有）" if d["in_tos"] else "")
        print("第%d集  %s%s" % (ep, LABEL[state], extra))
    if frames["tos"]:
        print("帧图：TOS 上有 %d 张（%d 集，归档于 %s），本机已有 %d 张。取回：media_restore.py restore %s --episodes <集> --why \"<原因>\"；"
              "要在这部剧上做几个小时，先 media_restore.py hold %s --hours 6 --why \"<原因>\"，每小时的归档任务就不会在租期里再挪走。"
              % (frames["tos"], len(frames["episodes"]), frames["moved_at"] or "-", frames["local"], folder, folder))
        for ep in wanted or []:
            c = frames["episodes"].get(str(ep))
            if c:
                print("第%d集  帧图 TOS %d 张，本机 %d 张" % (ep, c["tos"], c["local"]))


def request_dir():
    return os.path.join(RESTORE_DIR, "requests")


def done_path(rid):
    return os.path.join(RESTORE_DIR, "done", rid + ".json")


def submit(folder, episodes, why, by):
    """Ask for raw episodes back; see submit_request."""
    return submit_request(None, folder, why, by, episodes=episodes)


def submit_request(kind, folder, why, by, **fields):
    """Write one request file in incoming/, rename it into requests/ and return its id. The path unit fires while requests/ is not
    empty, so requests/ only ever holds whole requests."""
    rid = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + secrets.token_hex(4)
    request = dict(id=rid, folder=folder, why=why, by=by, requested_at=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
                   uid=os.getuid(), **fields)
    if kind:
        request["kind"] = kind
    body = json.dumps(request, ensure_ascii=False).encode()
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


def sort_key(item):
    k = item[0]
    return (0, int(k), "") if k.isdigit() else (1, 0, k)


def detail(r):
    parts = []
    for field, label in (("files", "文件"), ("bytes", "字节"), ("local", "本机已有"), ("packs", "包")):
        if r.get(field):
            parts.append("%s %s" % (label, r[field]))
    if r.get("skipped"):
        parts.append("没动 " + "，".join("%s %d" % (k, v) for k, v in sorted(r["skipped"].items())))
    if r.get("kept_changed"):
        parts.append("%d 个文件挪的时候变了，保留" % r["kept_changed"])
    if r.get("lease_until"):
        parts.append("租约到 " + r["lease_until"])
    if r.get("reason"):
        parts.append(r["reason"])
    return ("  " + "；".join(parts)) if parts else ""


def print_result(res):
    """Print a served result; returns the exit status it stands for."""
    if res.get("status") == "rejected":
        print("请求 %s 被拒：%s" % (res.get("id"), res.get("reason")))
        return 1
    bad = 0
    raw = res.get("kind", "restore_raw") == "restore_raw"
    print("请求 %s（%s）%s 处理完：" % (res.get("id"), res.get("folder"), res.get("served_at")))
    for key, r in sorted((res.get("results") or {}).items(), key=sort_key):
        if raw:
            print("第%s集  %s%s" % (key, r.get("status"), ("  " + r["reason"]) if r.get("reason") else ""))
        else:
            print("%s  %s%s" % ("第%s集" % key if key.isdigit() else key, r.get("status"), detail(r)))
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
    return send(submit(folder, need, why, by), a.wait)


def send(rid, wait):
    """Print the request id, then wait up to `wait` seconds (when given) for the answer."""
    print(rid)
    if wait is None:
        return 0
    deadline = time.time() + max(0.0, wait)
    while True:
        res = load_json(done_path(rid))
        if isinstance(res, dict):
            return print_result(res)
        if time.time() >= deadline:
            print("还没处理完；稍后用 `media_restore.py status %s` 查看" % rid)
            return 3
        time.sleep(POLL_SECONDS)


def clean_rel(value):
    """A path inside the drama folder as the server wants it, or a UsageError."""
    v = str(value).strip().rstrip("/")
    parts = v.split("/")
    if not v or v.startswith("/") or any(p in ("", ".", "..") for p in parts) or "\0" in v or len(v) > 400:
        raise UsageError("路径要写成剧文件夹里的相对路径，例如 frames/第3集：%r" % value)
    return v


def why_and_by(a):
    why, by = (a.why or "").strip(), (a.by or "").strip() or None
    if not why or len(why) > TEXT_MAX:
        raise UsageError("--why 必填，最多 %d 字" % TEXT_MAX)
    if by and len(by) > TEXT_MAX:
        raise UsageError("--by 最多 %d 字" % TEXT_MAX)
    return why, by


def cmd_restore(a):
    folder = resolve(a.drama)
    why, by = why_and_by(a)
    fields = {}
    if a.all:
        fields["all"] = True
    elif a.paths:
        fields["paths"] = [clean_rel(x) for x in a.paths]
    elif a.episodes:
        fields["episodes"] = parse_episodes(a.episodes)
    else:
        raise UsageError("要给 --episodes、--paths 或 --all 之一")
    if a.scope:
        fields["scope"] = a.scope
    if a.hours is not None:
        fields["hours"] = a.hours
    if a.plan:
        fields["dry_run"] = True
    return send(submit_request("restore_media", folder, why, by, **fields), a.wait)


def cmd_archive(a):
    folder = resolve(a.drama)
    why, by = why_and_by(a)
    fields = dict(paths=[clean_rel(x) for x in a.paths], pack=bool(a.pack), dry_run=bool(a.plan))
    return send(submit_request("archive", folder, why, by, **fields), a.wait)


def cmd_lease(a):
    folder = resolve(a.drama)
    if a.cmd == "hold":
        why, by = why_and_by(a)
        return send(submit_request("hold", folder, why, by, hours=a.hours), a.wait)
    return send(submit_request("release", folder, (a.why or "release").strip(), (a.by or "").strip() or None), a.wait)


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
    g = sub.add_parser("restore", help="请服务器从 TOS 取回帧图或别的已归档文件")
    g.add_argument("drama"); g.add_argument("--why", required=True); g.add_argument("--by"); g.add_argument("--wait", type=float)
    pick = g.add_mutually_exclusive_group(required=True)
    pick.add_argument("--episodes"); pick.add_argument("--paths", nargs="+"); pick.add_argument("--all", action="store_true")
    g.add_argument("--scope", choices=("frames", "media")); g.add_argument("--hours", type=int); g.add_argument("--plan", action="store_true")
    r2 = sub.add_parser("archive", help="把自己的文件挪到 TOS（先上传核对，再删本地，原位留说明）")
    r2.add_argument("drama"); r2.add_argument("--paths", nargs="+", required=True); r2.add_argument("--why", required=True); r2.add_argument("--by")
    r2.add_argument("--pack", action="store_true"); r2.add_argument("--plan", action="store_true"); r2.add_argument("--wait", type=float)
    h = sub.add_parser("hold", help="在这部剧上工作期间，让每小时的归档任务别挪它")
    h.add_argument("drama"); h.add_argument("--hours", type=int, required=True); h.add_argument("--why", required=True); h.add_argument("--by")
    h.add_argument("--wait", type=float)
    rel = sub.add_parser("release", help="提前放掉租约")
    rel.add_argument("drama"); rel.add_argument("--why"); rel.add_argument("--by"); rel.add_argument("--wait", type=float)
    a = p.parse_args(argv)
    try:
        if a.cmd == "where":
            folder = resolve(a.drama)
            rows, source = where(folder, parse_episodes(a.episodes) if a.episodes else None)
            print_where(folder, rows, source, a.json, parse_episodes(a.episodes) if a.episodes else None)
            return 0
        if a.cmd == "request":
            return cmd_request(a)
        if a.cmd == "restore":
            return cmd_restore(a)
        if a.cmd == "archive":
            return cmd_archive(a)
        if a.cmd in ("hold", "release"):
            return cmd_lease(a)
        return status(a.id)
    except UsageError as e:
        print(str(e), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
