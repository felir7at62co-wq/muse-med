"""Move the raw videos and other media of transcription dramas already delivered to 剧本库 into TOS, and serve Bot requests to fetch episodes back.

Runs as root under Jingliu's runtime with Jingliu's service env, and signs URLs with Jingliu's own `app.storage.presign`. It reads and
prints no credential or setting value and never prints a presigned URL. Jingliu is imported only when a network call happens.

  raw_to_tos.py list                 which dramas qualify, with counts and sizes (no network)
  raw_to_tos.py check                list + bucket lifecycle rules + HEAD of the first key of up to three dramas
  raw_to_tos.py move [folder ...]    upload, verify (size + MD5 ETag on HEAD), merge into 原片-已移到TOS.json, delete local copies
  raw_to_tos.py restore folder ...   fetch every moved 原片 video of a drama back into 原片/ (operator use)
  raw_to_tos.py media-list | media [folder ...] | restore-media folder ...
                                     the same for every other image/audio/video file of a drama whose 原片 were moved
                                     (frames, crops, ASR audio, and its copies under workspace/补片 and 剧源备料);
                                     manifest 媒体-已移到TOS.json, keys <prefix>/work-media/... and <prefix>/extra/<top>/...
  raw_to_tos.py index                write 转写生产/原片-TOS索引.json from the per-drama manifests (no network)
  raw_to_tos.py auto                 move, media, then index (the hourly timer)
  raw_to_tos.py serve                answer the requests in .media-restore/requests/ (the path unit): raw episodes back (no "kind"), frames
                                     and other archived files back by episode or path ("restore_media"), a Bot's own archive of files
                                     under frames/, work/, transcript/ or final/_旧版-* ("archive", also "dry_run"), and the lease that
                                     keeps the hourly move away from a drama ("hold", "release")

An archive or a retrieval writes a lease (租约-TOS.json) and an entry in the fetch log; the hourly move skips a drama while its lease
runs or while a fetch is under two hours old, and it leaves 已归档到TOS.txt in every folder it takes files out of. Every request field,
and every manifest a Bot could have rewritten, is checked again here: paths stay inside the drama folder, keys must carry its work id.

A drama qualifies for `move` when its 原片 has .mp4 files, 剧本库/<title> holds at least as many 第N集.md as 原片 has .mp4 files, its
title does not appear in 转写监督/SKIP_SERIES-排除剧.md, no session of that drama wrote in the last 2 hours, and no episode of it was
fetched back in the last 2 hours. Keys: download-video-date/hongguo/<YYYYMMDD>/<work_id>/video/<name>; a drama that already has a
manifest keeps its recorded keys and prefix. An existing key with other bytes stops that drama (never overwritten).

`serve` treats every request file as untrusted: the request directory and every drama directory are writable by `muse-cloud`, so all
file access walks from the workspace root with directory descriptors and never follows a symlink.
"""
import collections, datetime, errno, glob, hashlib, json, os, re, secrets, stat, sys, tarfile, tempfile, threading, time
from concurrent.futures import ThreadPoolExecutor

W = "/var/lib/muse-cloud/workspace"
BASE, LIB = W + "/转写生产", W + "/剧本库"
SESSIONS_GLOB = "/var/lib/muse-cloud/home/sessions/*%s--/*/session.v4.jsonl.zstd"
SKIP_FILE = W + "/转写监督/SKIP_SERIES-排除剧.md"
RESTORE_DIR = W + "/.media-restore"
JINGLIU_DIR = "/srv/muse-workbenches/current/jingliu"
INDEX_NAME = "原片-TOS索引.json"
RAW_MANIFEST = "原片-已移到TOS.json"
MEDIA_MANIFEST = "媒体-已移到TOS.json"
FETCH_LOG = "原片-取回记录.jsonl"
TZ = datetime.timezone(datetime.timedelta(hours=8))
ROOT = "download-video-date/hongguo"
G = 1024 ** 3
QUIET_SECONDS = 7200
BY = "云上运维线（主人 11-30 定）"

# Requests answered per service run; a longer queue continues in the next run, which the path unit starts because requests/ is
# still not empty.
SERVE_MAX_REQUESTS = 200
REQUEST_MAX_BYTES = 16 * 1024
REQUEST_MAX_EPISODES = 200
TEXT_MAX = 500
MANIFEST_MAX_BYTES = 64 * 1024 * 1024
FILE_MAX_BYTES = 8 * G
FREE_MARGIN_BYTES = 2 * G
STALE_SECONDS = 600
ID_RE = re.compile(r"^[0-9A-Za-z][0-9A-Za-z_-]{0,79}$")
O_DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC

ARCHIVE_MANIFEST = "归档-已移到TOS.json"
LEASE_FILE = "租约-TOS.json"
STUB_NAME = "已归档到TOS.txt"
ARCHIVE_ROOT = "archive"
ARCHIVE_TOPS = ("frames", "work", "transcript")  # what a Bot may archive; also final/_旧版-*
ARCHIVE_OLD_FINAL = "_旧版-"
ARCHIVE_MAX_PATHS = 200
ARCHIVE_MAX_FILES = 60000
ARCHIVE_MAX_BYTES = 4 * G
ARCHIVE_MAX_DEPTH = 12
PACK_MAX = 150 * 1024 * 1024  # a tar of one folder's files stays below the single-upload limit
BUSY_SECONDS = 120  # a file written in the last two minutes is still being written
LEASE_DEFAULT_HOURS = 6
LEASE_MAX_HOURS = 24
RESTORE_MAX_FILES = 60000
RESTORE_MAX_BYTES = 8 * G
THREADS = 8
TMP_DIR = "/var/tmp"
KINDS = ("restore_raw", "restore_media", "archive", "hold", "release")
NO_TOUCH = (RAW_MANIFEST, MEDIA_MANIFEST, ARCHIVE_MANIFEST, LEASE_FILE, FETCH_LOG, STUB_NAME)  # never archived


def log(*a):
    print(datetime.datetime.now(TZ).strftime("%H:%M:%S"), *a, flush=True)


def now_iso():
    return datetime.datetime.now(TZ).isoformat(timespec="seconds")


def episode_of(name):
    """Episode number of a raw video file name such as 0048.mp4, or None."""
    m = re.match(r"^0*(\d{1,4})\.mp4$", name)
    return int(m.group(1)) if m and int(m.group(1)) > 0 else None


def as_episode(value):
    try:
        n = int(value)
    except (TypeError, ValueError):
        return None
    return n if 1 <= n <= 9999 else None


def recent_session(work_id):
    t = time.time()
    return [f for f in glob.glob(SESSIONS_GLOB % work_id) if t - os.path.getmtime(f) < QUIET_SECONDS]


def recent_fetch(folder):
    p = os.path.join(BASE, folder, FETCH_LOG)
    try:
        return time.time() - os.lstat(p).st_mtime < QUIET_SECONDS
    except OSError:
        return False


def lease_until(path):
    """The end of the lease in the lease file at `path` (a Bot-writable folder: a plain small file only), or None."""
    try:
        if os.path.islink(path) or not os.path.isfile(path) or os.path.getsize(path) > 4096:
            return None
        with open(path, encoding="utf-8") as f:
            return datetime.datetime.fromisoformat(json.load(f)["lease_until"])
    except (OSError, ValueError, KeyError, TypeError):
        return None


def lease_active(folder):
    end = lease_until(os.path.join(BASE, folder, LEASE_FILE))
    return end is not None and end.astimezone(TZ) > datetime.datetime.now(TZ)


def busy_reason(folder, work_id):
    """Why the hourly move leaves this drama alone right now, or None."""
    if work_id and recent_session(work_id):
        return "2 小时内有会话在写"
    if recent_fetch(folder):
        return "2 小时内取回过"
    if lease_active(folder):
        return "租约中"
    return None


def skip_text():
    """Text of the exclusion list, read only when it is a plain regular file of at most 1 MB; '' otherwise."""
    try:
        st = os.lstat(SKIP_FILE)
        if not stat.S_ISREG(st.st_mode) or st.st_size > 1024 * 1024:
            return ""
        with open(SKIP_FILE, encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return ""


def lib_counts():
    out = {}
    for d in os.listdir(LIB):
        p = os.path.join(LIB, d)
        if os.path.isdir(p) and not os.path.islink(p):
            out[d] = len([x for x in os.listdir(p) if re.match(r"第0*\d+集\.md$", x)])
    return out


def candidates():
    libs, skips, rows = lib_counts(), skip_text(), []
    for d in sorted(os.listdir(BASE)):
        m = re.search(r"^(.*)-(\d{15,})$", d)
        top = os.path.join(BASE, d)
        raw = os.path.join(top, "原片")
        if not m or os.path.islink(top) or not os.path.isdir(raw) or os.path.islink(raw):
            continue
        title, wid = m.groups()
        files = sorted(x for x in os.listdir(raw) if x.endswith(".mp4") and os.path.isfile(os.path.join(raw, x)) and not os.path.islink(os.path.join(raw, x)))
        if not files:
            continue
        hit = [k for k in libs if k == title or k.startswith(title) or title.startswith(k)]
        eps = max([libs[k] for k in hit] or [0])
        why = None
        if title and title in skips: why = "排除剧"
        elif not hit: why = "剧本库没有"
        elif eps < len(files): why = "剧本库只有 %d 集" % eps
        else: why = busy_reason(d, wid)
        size = sum(os.path.getsize(os.path.join(raw, x)) for x in files)
        rows.append(dict(folder=d, title=title, work_id=wid, files=files, bytes=size, lib_eps=eps, skip=why))
    return rows


def md5_sha(path):
    m, s = hashlib.md5(), hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            m.update(chunk); s.update(chunk)
    return m.hexdigest(), s.hexdigest()


_CLIENT = None


def tos():
    """(client, storage): one pooled httpx client for all requests; storage = Jingliu's own signer."""
    global _CLIENT
    if JINGLIU_DIR not in sys.path:
        sys.path.insert(0, JINGLIU_DIR)
    import httpx
    from app import storage
    if _CLIENT is None:
        _CLIENT = httpx.Client(timeout=600.0, limits=httpx.Limits(max_connections=16, max_keepalive_connections=16))
    return _CLIENT, storage


def head(key):
    client, storage = tos()
    r = client.head(storage.presign("HEAD", key), timeout=30.0)
    if r.status_code == 404:
        return None
    if r.status_code // 100 != 2:
        raise RuntimeError("HEAD %d" % r.status_code)
    return {"size": int(r.headers.get("Content-Length") or 0), "etag": (r.headers.get("ETag") or "").strip('"').lower()}


def put(key, body, size, ctype):
    client, storage = tos()
    r = client.put(storage.presign("PUT", key, ttl=900), content=body, headers={"Content-Length": str(size), "Content-Type": ctype}, timeout=600.0)
    if r.status_code // 100 != 2:
        raise RuntimeError("PUT %d" % r.status_code)
    return (r.headers.get("ETag") or "").strip('"').lower()


def fetch(key, sink):
    """Stream the object at `key` into `sink(chunk)`; raises on a non-2xx answer."""
    client, storage = tos()
    with client.stream("GET", storage.presign("GET", key), timeout=600.0) as r:
        if r.status_code // 100 != 2:
            raise RuntimeError("GET %d" % r.status_code)
        for chunk in r.iter_bytes(1 << 20):
            sink(chunk)


def lifecycle():
    client, storage = tos()
    r = client.get(storage.presign("GET", "", query={"lifecycle": ""}), timeout=30.0)
    if r.status_code == 404:
        return "no lifecycle rules"
    if r.status_code // 100 != 2:
        return "lifecycle read HTTP %d" % r.status_code
    try:
        data = r.json()
        return [(x.get("Prefix") or (x.get("Filter") or {}).get("Prefix"), x.get("Status"), (x.get("Expiration") or {}).get("Days")) for x in data.get("Rules", [])]
    except ValueError:
        return re.findall(r"<Prefix>([^<]*)</Prefix>|<Days>(\d+)</Days>", r.text)[:20]


def write_atomic(path, body, uid, gid, mode):
    """Write `body` to `path` through an O_EXCL|O_NOFOLLOW temp file in the same directory, then rename it into place."""
    tmp = "%s.%s.part" % (path, secrets.token_hex(4))
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(body)
            f.flush()
            os.fchown(f.fileno(), uid, gid)
            os.fchmod(f.fileno(), mode)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def read_manifest(path):
    if os.path.islink(path) or not os.path.isfile(path):
        return None
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def key_of(row, name, date):
    return "%s/%s/%s/video/%s" % (ROOT, date, row["work_id"], name)


def merge_raw_manifest(old, row, prefix, done):
    """The manifest after this run: earlier entries kept by name, this run's entries added or replaced, moved episodes taken out of missing_before_move."""
    manifest = dict(old or {})
    files = {x["name"]: x for x in (old or {}).get("files", [])}
    files.update({x["name"]: x for x in done})
    manifest.update(drama=row["title"], platform=manifest.get("platform", "hongguo"), work_id=row["work_id"], folder=row["folder"],
                    bucket_prefix=prefix, moved_at=manifest.get("moved_at") or now_iso(), by=manifest.get("by") or BY,
                    files=sorted(files.values(), key=lambda x: x["name"]))
    if old:
        manifest["updated_at"] = now_iso()
    missing = manifest.get("missing_before_move")
    if isinstance(missing, dict):
        moved = {episode_of(x["name"]) for x in manifest["files"]}
        left = [e for e in missing.get("episodes", []) if as_episode(e) not in moved]
        manifest["missing_before_move"] = dict(missing, episodes=left, count=len(left))
    return manifest


def move(row):
    top = os.path.join(BASE, row["folder"])
    raw = os.path.join(top, "原片")
    man_path = os.path.join(top, RAW_MANIFEST)
    old = read_manifest(man_path)
    old_by_name = {x["name"]: x for x in (old or {}).get("files", [])}
    prefix = (old or {}).get("bucket_prefix") or ""
    if not re.match(r"^%s/\d{8}/%s/video/$" % (re.escape(ROOT), re.escape(row["work_id"])), prefix):
        first = min(os.path.getmtime(os.path.join(raw, x)) for x in row["files"])
        prefix = key_of(row, "", datetime.datetime.fromtimestamp(first, TZ).strftime("%Y%m%d"))
    done, up, present = [], 0, 0
    for name in row["files"]:
        p = os.path.join(raw, name)
        st = os.stat(p)
        md5, sha = md5_sha(p)
        key = old_by_name[name]["key"] if name in old_by_name else prefix + name
        h = head(key)
        if h is not None:
            if h["size"] == st.st_size and h["etag"] == md5:
                present += 1
            else:
                log("CONFLICT", row["folder"], name, "remote has other bytes; drama stopped, nothing deleted")
                return False
        else:
            with open(p, "rb") as f:
                et = put(key, f, st.st_size, "video/mp4")
            if et and et != md5:
                log("ETAG MISMATCH", row["folder"], name, "drama stopped, nothing deleted")
                return False
            up += 1
        h = head(key)
        if not h or h["size"] != st.st_size or h["etag"] != md5:
            log("VERIFY FAILED", row["folder"], name, "drama stopped, nothing deleted")
            return False
        done.append(dict(name=name, key=key, size=st.st_size, md5=md5, sha256=sha, mtime=st.st_mtime))
    manifest = merge_raw_manifest(old, row, prefix, done)
    body = json.dumps(manifest, ensure_ascii=False, indent=1).encode()
    base_key = prefix.rsplit("/video/", 1)[0]
    mkey = base_key + "/manifest-raw.json"
    if head(mkey) is None:
        put(mkey, body, len(body), "application/json")
    elif up or len(manifest["files"]) != len(old_by_name):
        mkey = "%s/manifest-raw-%s.json" % (base_key, datetime.datetime.now(TZ).strftime("%Y%m%d%H%M%S"))
        put(mkey, body, len(body), "application/json")
    top_st = os.stat(top)
    write_atomic(man_path, body, top_st.st_uid, top_st.st_gid, 0o600)
    removed = 0
    for x in done:
        p = os.path.join(raw, x["name"])
        st = os.stat(p)
        if st.st_size != x["size"] or st.st_mtime != x["mtime"]:
            log("CHANGED DURING MOVE, kept:", row["folder"], x["name"]); continue
        os.unlink(p); removed += 1
    log("OK", row["folder"], "uploaded", up, "already there", present, "deleted local", removed, "of", len(done), "%.2f GB" % (row["bytes"] / G))
    return True


def fetch_to(key, tmp, entry):
    """Download `key` into the new file `tmp` and check it against the manifest entry; the temp file is removed on any mismatch."""
    h = hashlib.md5()
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        with os.fdopen(fd, "wb") as f:
            fetch(key, lambda c: (f.write(c), h.update(c)))
        if os.path.getsize(tmp) != entry["size"] or h.hexdigest() != entry["md5"]:
            raise RuntimeError("checksum mismatch")
    except BaseException:
        os.unlink(tmp)
        raise


def restore(folder):
    """Fetch a moved drama's videos back into 原片/ from its manifest, each checked against the recorded MD5 and size."""
    d = os.path.join(BASE, folder)
    m = read_manifest(os.path.join(d, RAW_MANIFEST))
    raw = os.path.join(d, "原片")
    st0 = os.stat(d)
    got = 0
    for x in m["files"]:
        dest = os.path.join(raw, x["name"])
        if os.path.isfile(dest) and not os.path.islink(dest) and os.path.getsize(dest) == x["size"]:
            continue
        tmp = "%s.%s.part" % (dest, secrets.token_hex(4))
        fetch_to(x["key"], tmp, x)
        os.chown(tmp, st0.st_uid, st0.st_gid, follow_symlinks=False); os.chmod(tmp, 0o640)
        if x.get("mtime"):
            os.utime(tmp, (x["mtime"], x["mtime"]))
        os.replace(tmp, dest)
        got += 1
    log("RESTORED", folder, got, "of", len(m["files"]))


MEDIA_EXT = (".mp4", ".mov", ".mkv", ".webm", ".flv", ".ts", ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp",
             ".wav", ".mp3", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".pcm")
TYPES = {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif",
         ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".flac": "audio/flac"}
MAX_PUT = 190 * 1024 * 1024
EXTRA_TOPS = ("补片", "剧源备料")  # workspace-level folders holding more raw copies per drama


def media_files(row):
    """(local path, key suffix) of every media file of a delivered drama outside 原片/, plus its 补片/剧源备料 copies."""
    out = []
    roots = [(os.path.join(BASE, row["folder"]), "work-media")]
    roots += [(os.path.join(W, t, row["folder"]), "extra/" + t) for t in EXTRA_TOPS if os.path.isdir(os.path.join(W, t, row["folder"]))]
    for root, tag in roots:
        for r, ds, fs in os.walk(root):
            ds[:] = [d for d in ds if not (r == root and tag == "work-media" and d == "原片")]
            for f in fs:
                p = os.path.join(r, f)
                if f.lower().endswith(MEDIA_EXT) and os.path.isfile(p) and not os.path.islink(p):
                    out.append((p, tag + "/" + os.path.relpath(p, root)))
    return out


def delivered_with_raw_moved():
    """Dramas whose 原片 were already moved (manifest present) and that no session wrote to in the last 2 hours."""
    rows, skips = [], skip_text()
    for m in glob.glob(BASE + "/*/" + RAW_MANIFEST):
        if os.path.islink(os.path.dirname(m)):
            continue
        d = read_manifest(m)
        if not d or (d.get("drama") and d["drama"] in skips) or busy_reason(os.path.basename(os.path.dirname(m)), d["work_id"]):
            continue
        rows.append(dict(folder=os.path.basename(os.path.dirname(m)), title=d["drama"], work_id=d["work_id"], prefix=d["bucket_prefix"].rsplit("/video/", 1)[0]))
    return sorted(rows, key=lambda r: r["folder"])


def leave_notes(folder, gone, keep):
    """After the hourly move: 已归档到TOS.txt in every folder of the drama that lost files, so that `ls` says where they went."""
    root = os.path.join(BASE, folder)
    per_dir = collections.defaultdict(lambda: [0, 0])
    in_tos = collections.Counter(os.path.dirname(p) for p in keep)
    for x in gone:
        if x["path"].startswith(root + os.sep):
            c = per_dir[os.path.dirname(x["path"])]
            c[0] += 1
            c[1] += x["size"]
    for d, (n, size) in per_dir.items():
        rel = os.path.relpath(d, W).split(os.sep)
        try:
            dfd = open_tree(*rel)
        except (OSError, ValueError) as e:  # the folder changed under the move; the files are safe in TOS and listed
            log("STUB NOT WRITTEN", folder, type(e).__name__)
            continue
        try:
            st = os.fstat(dfd)
            drama = os.path.relpath(d, root)
            parts = [] if drama == "." else drama.split(os.sep)
            write_stub(dfd, (st.st_uid, st.st_gid), folder, parts, n, size, in_tos.get(d, n), None, "已入库剧的抽帧和音频按主人 11-30 的决定挪 TOS", "每小时归档任务")
        finally:
            os.close(dfd)


def move_media(row):
    files = media_files(row)
    if not files:
        return True
    man_path = os.path.join(BASE, row["folder"], MEDIA_MANIFEST)
    old = read_manifest(man_path) or {"files": []}
    why = busy_reason(row["folder"], row["work_id"])
    if why:
        log("SKIP media", row["folder"], why); return True
    big = [s for p, s in files if os.path.getsize(p) > MAX_PUT]

    try:
        archived = {x["path"]: x for x in (read_manifest(os.path.join(BASE, row["folder"], ARCHIVE_MANIFEST)) or {}).get("files", [])
                    if isinstance(x, dict) and isinstance(x.get("path"), str) and "member" not in x}
    except (OSError, ValueError, AttributeError):
        archived = {}

    def one(item):
        p, suffix = item
        st = os.stat(p)
        md5, sha = md5_sha(p)
        key = row["prefix"] + "/" + suffix
        a = archived.get(p)  # a file a Bot archived and then fetched back goes with the object that is already in TOS
        if a and a.get("size") == st.st_size and a.get("md5") == md5 and valid_media_key(a.get("key"), work_id_of(row["folder"])):
            key = a["key"]
        h = head(key)
        state = "present"
        if h is not None:
            if not (h["size"] == st.st_size and h["etag"] == md5):
                raise RuntimeError("CONFLICT remote has other bytes: " + suffix)
        else:
            with open(p, "rb") as f:
                et = put(key, f, st.st_size, TYPES.get(os.path.splitext(p)[1].lower(), "video/mp4" if p.lower().endswith(".mp4") else "application/octet-stream"))
            if et and et != md5:
                raise RuntimeError("ETAG MISMATCH " + suffix)
            state = "uploaded"
        h = head(key)
        if not h or h["size"] != st.st_size or h["etag"] != md5:
            raise RuntimeError("VERIFY FAILED " + suffix)
        return state, dict(path=p, key=key, size=st.st_size, md5=md5, sha256=sha, mtime=st.st_mtime)

    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(8) as ex:
        results = list(ex.map(one, [(p, s) for p, s in files if os.path.getsize(p) <= MAX_PUT]))  # any failure raises: nothing deleted
    done = [r for _, r in results]
    up = sum(1 for s, _ in results if s == "uploaded"); present = len(results) - up
    keep = {x["path"]: x for x in old.get("files", [])}
    keep.update({x["path"]: x for x in done})
    manifest = dict(drama=row["title"], work_id=row["work_id"], folder=row["folder"], moved_at=now_iso(),
                    by="云上运维线（主人 11-30 定：已入库剧的抽帧和音频挪 TOS）", files=sorted(keep.values(), key=lambda x: x["path"]))
    body = json.dumps(manifest, ensure_ascii=False, indent=1).encode()
    base_st = os.stat(os.path.join(BASE, row["folder"]))
    write_atomic(man_path, body, base_st.st_uid, base_st.st_gid, 0o600)
    removed, gone = 0, []
    for x in done:
        st = os.stat(x["path"])
        if st.st_size != x["size"] or st.st_mtime != x["mtime"]:
            log("CHANGED DURING MOVE, kept:", row["folder"], x["path"]); continue
        os.unlink(x["path"]); removed += 1
        gone.append(x)
    leave_notes(row["folder"], gone, keep)
    log("MEDIA OK", row["folder"], "uploaded", up, "already there", present, "deleted local", removed, "of", len(done),
        "%.2f GB" % (sum(x["size"] for x in done) / G), ("too big, kept: %d" % len(big)) if big else "")
    return True


def restore_media(folder):
    m = read_manifest(os.path.join(BASE, folder, MEDIA_MANIFEST))
    st0 = os.stat(os.path.join(BASE, folder))
    got = 0
    for x in m["files"]:
        if os.path.isfile(x["path"]) and not os.path.islink(x["path"]) and os.path.getsize(x["path"]) == x["size"]:
            continue
        os.makedirs(os.path.dirname(x["path"]), exist_ok=True)
        tmp = "%s.%s.part" % (x["path"], secrets.token_hex(4))
        fetch_to(x["key"], tmp, x)
        os.chown(tmp, st0.st_uid, st0.st_gid, follow_symlinks=False); os.chmod(tmp, 0o640); os.replace(tmp, x["path"])
        got += 1
    log("MEDIA RESTORED", folder, got, "of", len(m["files"]))


def build_index():
    """The global index of moved 原片, built only from the per-drama manifests."""
    dramas = []
    for m in sorted(glob.glob(BASE + "/*/" + RAW_MANIFEST)):
        folder = os.path.basename(os.path.dirname(m))
        if os.path.islink(os.path.dirname(m)):
            continue
        try:
            d = read_manifest(m)
        except (OSError, ValueError) as e:
            log("INDEX skip", folder, type(e).__name__)
            continue
        if not isinstance(d, dict):
            continue
        eps = {}
        for x in d.get("files", []):
            n = episode_of(x.get("name", ""))
            if n is not None:
                eps[str(n)] = dict(key=x.get("key"), size=x.get("size"), sha256=x.get("sha256"))
        missing = (d.get("missing_before_move") or {}).get("episodes", []) if isinstance(d.get("missing_before_move"), dict) else []
        dramas.append(dict(folder=folder, drama=d.get("drama"), work_id=d.get("work_id"), bucket_prefix=d.get("bucket_prefix"),
                           moved_at=d.get("moved_at"), episodes=dict(sorted(eps.items(), key=lambda kv: int(kv[0]))),
                           missing_before_move=sorted({n for n in (as_episode(e) for e in missing) if n is not None})))
    return dict(generated_at=now_iso(), dramas=dramas)


def write_index():
    idx = build_index()
    st = os.stat(BASE)
    write_atomic(os.path.join(BASE, INDEX_NAME), json.dumps(idx, ensure_ascii=False, indent=1).encode(), st.st_uid, st.st_gid, 0o644)
    log("INDEX", len(idx["dramas"]), "dramas", sum(len(d["episodes"]) for d in idx["dramas"]), "episodes in TOS")
    return idx


# ---- serve: retrieval requests from Bots -------------------------------------------------------------------------------


def open_dir(parent_fd, name):
    """Open the directory entry `name` under `parent_fd` without following a symlink."""
    if not name or "/" in name or "\0" in name or name in (".", ".."):
        raise ValueError("bad directory name")
    return os.open(name, O_DIR, dir_fd=parent_fd)


def open_tree(*names):
    """A descriptor of W/<names...>, every component opened with O_NOFOLLOW from the workspace root."""
    fd = os.open(W, O_DIR)
    for n in names:
        try:
            nfd = open_dir(fd, n)
        finally:
            os.close(fd)
        fd = nfd
    return fd


def read_small(dir_fd, name, limit):
    """Bytes of the regular file `name` under `dir_fd` (no symlink, no FIFO), or raises ValueError when it is not one or is over `limit`."""
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=dir_fd)
    except OSError as e:
        if e.errno in (errno.ELOOP, errno.EMLINK):
            raise ValueError("not a regular file")
        raise
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise ValueError("not a regular file")
        if st.st_size > limit:
            raise ValueError("larger than %d bytes" % limit)
        data = b""
        while len(data) <= limit:
            chunk = os.read(fd, limit + 1 - len(data))
            if not chunk:
                break
            data += chunk
        if len(data) > limit:
            raise ValueError("larger than %d bytes" % limit)
        return data, st
    finally:
        os.close(fd)


def write_at(dir_fd, name, body, mode, uid=None, gid=None):
    tmp = ".%s.%s.part" % (name, secrets.token_hex(4))
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=dir_fd)
    try:
        view = memoryview(body)
        while view:
            view = view[os.write(fd, view):]
        if uid is not None:
            os.fchown(fd, uid, gid)
        os.fchmod(fd, mode)
        os.fsync(fd)
        os.close(fd); fd = None
        os.rename(tmp, name, src_dir_fd=dir_fd, dst_dir_fd=dir_fd)
    except BaseException:
        if fd is not None:
            os.close(fd)
        try:
            os.unlink(tmp, dir_fd=dir_fd)
        except OSError:
            pass
        raise


def append_at(dir_fd, name, line, mode, uid=None, gid=None):
    """Append one line to `name` under `dir_fd`; a symlink, a non-regular file or a file with other hard links is left alone."""
    fd = os.open(name, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, mode, dir_fd=dir_fd)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
            raise ValueError("log is not a plain file")
        if uid is not None and st.st_size == 0:
            os.fchown(fd, uid, gid)
        os.write(fd, (json.dumps(line, ensure_ascii=False) + "\n").encode())
    finally:
        os.close(fd)


def validate_request(data, rid, base_fd):
    """The request fields, or raises ValueError with the reason."""
    try:
        req = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise ValueError("not JSON")
    if not isinstance(req, dict):
        raise ValueError("not a JSON object")
    if req.get("id") != rid:
        raise ValueError("id does not match the file name")
    folder = req.get("folder")
    if not isinstance(folder, str) or not folder or "/" in folder or "\0" in folder or folder in (".", "..") or folder.startswith("."):
        raise ValueError("bad drama folder name")
    if folder not in os.listdir(base_fd):
        raise ValueError("no such drama folder")
    st = os.stat(folder, dir_fd=base_fd, follow_symlinks=False)
    if not stat.S_ISDIR(st.st_mode):
        raise ValueError("drama folder is not a plain directory")
    kind = req.get("kind", "restore_raw")
    if kind not in KINDS:
        raise ValueError("unknown kind")
    out = dict(kind=kind, folder=folder)
    if kind in ("restore_raw", "restore_media"):
        eps = req.get("episodes")
        if kind == "restore_media":
            chosen = [f for f in ("episodes", "paths", "all") if f in req]
            if len(chosen) != 1:
                raise ValueError("give exactly one of episodes, paths and all")
            if chosen[0] == "all":
                if req["all"] is not True:
                    raise ValueError("all must be true")
                out["all"] = True
            elif chosen[0] == "paths":
                out["paths"] = request_paths(req["paths"])
            if chosen[0] != "episodes":
                eps = None
            scope = req.get("scope", "media" if chosen[0] == "paths" else "frames")
            if scope not in ("frames", "media"):
                raise ValueError("scope must be frames or media")
            out["scope"] = scope
        if eps is not None or kind == "restore_raw":
            if not isinstance(eps, list) or not eps:
                raise ValueError("episodes must be a non-empty list")
            if len(eps) > REQUEST_MAX_EPISODES:
                raise ValueError("more than %d episodes" % REQUEST_MAX_EPISODES)
            if any(type(e) is not int or not 1 <= e <= 9999 for e in eps):
                raise ValueError("episodes must be whole numbers 1-9999")
            out["episodes"] = sorted(set(eps))
    elif kind == "archive":
        out["paths"] = request_paths(req.get("paths"))
        for flag in ("pack", "dry_run"):
            if flag in req and type(req[flag]) is not bool:
                raise ValueError("%s must be true or false" % flag)
            out[flag] = req.get(flag, False)
    if kind == "restore_media" or kind == "hold":
        out["hours"] = lease_hours(req.get("hours", LEASE_DEFAULT_HOURS if kind == "restore_media" else None))
    if kind == "restore_media" and "dry_run" in req:
        if type(req["dry_run"]) is not bool:
            raise ValueError("dry_run must be true or false")
        out["dry_run"] = req["dry_run"]
    for field, required in (("why", True), ("by", False), ("requested_at", False)):
        v = req.get(field)
        if v is None and not required:
            continue
        if not isinstance(v, str) or (required and not v.strip()) or len(v) > TEXT_MAX:
            raise ValueError("%s must be a string of at most %d characters" % (field, TEXT_MAX))
    uid = req.get("uid")
    if uid is not None and type(uid) is not int:
        raise ValueError("uid must be a number")
    return dict(out, why=req["why"], by=req.get("by"), requested_at=req.get("requested_at"), uid=uid)


def rel_parts(value):
    """The components of a path relative to a drama folder, or raises ValueError."""
    if not isinstance(value, str) or not value or len(value) > 400 or "\0" in value or value.startswith("/"):
        raise ValueError("bad path")
    parts = value.split("/")
    if len(parts) > ARCHIVE_MAX_DEPTH or any(p in ("", ".", "..") for p in parts):
        raise ValueError("bad path")
    return parts


def request_paths(value):
    if not isinstance(value, list) or not value:
        raise ValueError("paths must be a non-empty list")
    if len(value) > ARCHIVE_MAX_PATHS:
        raise ValueError("more than %d paths" % ARCHIVE_MAX_PATHS)
    return ["/".join(rel_parts(v)) for v in value]


def lease_hours(value):
    if value is None or type(value) is not int or not 1 <= value <= LEASE_MAX_HOURS:
        raise ValueError("hours must be a whole number 1-%d" % LEASE_MAX_HOURS)
    return value


def sha_at(dir_fd, name):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=dir_fd)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            return None
        s = hashlib.sha256()
        for chunk in iter(lambda: os.read(fd, 1 << 20), b""):
            s.update(chunk)
        return s.hexdigest()
    finally:
        os.close(fd)


def restore_episode(raw_fd, entry, owner):
    """Fetch one episode into 原片/ through a temp file under `raw_fd`; returns the result entry."""
    return place_file(raw_fd, entry, owner, lambda sink: fetch(entry["key"], sink))


def place_file(raw_fd, entry, owner, produce, overwrite=True):
    """Put one recorded file under `raw_fd` through a temp file: `produce(sink)` feeds its bytes, which are checked against the
    entry's size, MD5 and SHA-256 before the rename. A different file already there is replaced when `overwrite`, else reported
    as a conflict and left alone."""
    name = entry["name"]
    try:
        st = os.stat(name, dir_fd=raw_fd, follow_symlinks=False)
        if stat.S_ISREG(st.st_mode) and st.st_size == entry["size"] and sha_at(raw_fd, name) == entry["sha256"]:
            return {"status": "already_local"}
        if not overwrite:
            return {"status": "conflict", "reason": "a different file is already there; not replaced"}
    except FileNotFoundError:
        pass
    vfs = os.statvfs(raw_fd) if os.statvfs in os.supports_fd else None
    if vfs is not None and vfs.f_bavail * vfs.f_frsize < entry["size"] + FREE_MARGIN_BYTES:
        return {"status": "failed", "reason": "not enough free disk"}
    tmp = ".%s.restore-%s.part" % (name, secrets.token_hex(4))
    m, s, got, fd = hashlib.md5(), hashlib.sha256(), [0], None

    def sink(chunk):
        got[0] += len(chunk)
        if got[0] > entry["size"]:
            raise RuntimeError("more bytes than recorded")
        m.update(chunk); s.update(chunk)
        view = memoryview(chunk)
        while view:
            view = view[os.write(fd, view):]

    try:
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=raw_fd)
        produce(sink)
        if got[0] != entry["size"]:
            raise RuntimeError("size %d, recorded %d" % (got[0], entry["size"]))
        if m.hexdigest() != entry["md5"] or s.hexdigest() != entry["sha256"]:
            raise RuntimeError("checksum mismatch")
        os.fchown(fd, owner[0], owner[1])
        os.fchmod(fd, 0o640)
        if isinstance(entry.get("mtime"), (int, float)):
            os.utime(fd, (entry["mtime"], entry["mtime"]))
        os.fsync(fd)
        os.close(fd); fd = None
        os.rename(tmp, name, src_dir_fd=raw_fd, dst_dir_fd=raw_fd)
        return {"status": "restored"}
    except Exception as e:
        if fd is not None:
            os.close(fd)
            try:
                os.unlink(tmp, dir_fd=raw_fd)
            except OSError as gone:  # the temp file is ours; a failure here only leaves a .part file to report
                log("TEMP NOT REMOVED", name, type(gone).__name__)
        return {"status": "failed", "reason": str(e)[:200] or type(e).__name__}


def valid_entry(entry, folder):
    """A manifest entry `serve` may fetch: this drama's own raw video key, with size and both checksums recorded."""
    m = re.search(r"-(\d{15,})$", folder)
    if not m or not isinstance(entry, dict) or episode_of(str(entry.get("name"))) is None:
        return False
    if not re.match(r"^%s/\d{8}/%s/video/%s$" % (re.escape(ROOT), m.group(1), re.escape(entry["name"])), str(entry.get("key"))):
        return False
    return (type(entry.get("size")) is int and 0 < entry["size"] <= FILE_MAX_BYTES
            and re.match(r"^[0-9a-f]{32}$", str(entry.get("md5"))) and re.match(r"^[0-9a-f]{64}$", str(entry.get("sha256"))))


def open_raw(drama_fd, owner):
    """Descriptor of 原片/ under the drama, created for the folder owner when absent; raises ValueError when it is not a plain directory."""
    try:
        return open_dir(drama_fd, "原片")
    except FileNotFoundError:
        os.mkdir("原片", 0o750, dir_fd=drama_fd)
        fd = open_dir(drama_fd, "原片")
        os.fchown(fd, *owner)
        return fd
    except OSError as e:
        raise ValueError("原片 is not a plain directory (%s)" % errno.errorcode.get(e.errno, e.errno))


# ---- archive, retrieval of frames and other files, leases, stubs -------------------------------------------------------------


def work_id_of(folder):
    m = re.search(r"-(\d{15,})$", folder)
    return m.group(1) if m else None


def why_text(e):
    """A short reason for an exception: the text of one raised on purpose, else the error name."""
    if isinstance(e, (ValueError, RuntimeError, tarfile.TarError)):
        return str(e)[:200] or type(e).__name__
    return errno.errorcode.get(getattr(e, "errno", None), type(e).__name__)


def valid_media_key(key, wid):
    """Whether `key` is an object the hourly move or an archive of the drama with work id `wid` wrote."""
    if not wid or not isinstance(key, str) or "\0" in key or ".." in key.split("/"):
        return False
    return bool(re.match(r"^(?:%s/\d{8}/%s/(?:work-media|extra/[^/]+)/|%s/%s/\d{8}/)." % (re.escape(ROOT), wid, ARCHIVE_ROOT, wid), key))


def episode_of_parts(parts):
    """The episode a frames/ path belongs to (frames/0049/…, frames/第49集/…, frames/49/…, frames/0049-sheets/…), or None."""
    if len(parts) < 3 or parts[0] != "frames":
        return None
    m = re.match(r"^第?0*(\d{1,4})集?(?:-[^/]*)?$", parts[1])
    n = int(m.group(1)) if m else 0
    return n if 1 <= n <= 9999 else None


def usable_entry(x, base, wid, source):
    """A manifest entry a retrieval may act on, with its path relative to the drama folder; None when anything about it is off.
    The manifests sit in a folder Bots write to, so no field is trusted."""
    if not isinstance(x, dict) or not isinstance(x.get("path"), str):
        return None
    path = os.path.normpath(x["path"])
    if not path.startswith(base + os.sep):
        return None
    try:
        parts = rel_parts(path[len(base) + 1:].replace(os.sep, "/"))
    except ValueError:
        return None
    size = x.get("size")
    if type(size) is not int or not 0 <= size <= FILE_MAX_BYTES or not valid_media_key(x.get("key"), wid):
        return None
    if not (re.match(r"^[0-9a-f]{32}$", str(x.get("md5"))) and re.match(r"^[0-9a-f]{64}$", str(x.get("sha256")))):
        return None
    e = dict(parts=parts, key=x["key"], size=size, md5=x["md5"], sha256=x["sha256"],
             mtime=x["mtime"] if isinstance(x.get("mtime"), (int, float)) else None, source=source)
    if "member" in x:
        if (not isinstance(x["member"], str) or not x["member"] or "/" in x["member"] or type(x.get("pack_size")) is not int
                or not 0 < x["pack_size"] <= MAX_PUT or not re.match(r"^[0-9a-f]{32}$", str(x.get("pack_md5")))):
            return None
        e.update(member=x["member"], pack_md5=x["pack_md5"], pack_size=x["pack_size"])
    return e


def load_entries(drama_fd, folder):
    """(entries, unusable): the usable entries of the drama's two media manifests, the archive manifest replacing the hourly one
    for the same path."""
    wid = work_id_of(folder)
    by_path, unusable = {}, 0
    for name, source in ((MEDIA_MANIFEST, "media"), (ARCHIVE_MANIFEST, "archive")):
        try:
            m = json.loads(read_small(drama_fd, name, MANIFEST_MAX_BYTES)[0].decode("utf-8"))
        except FileNotFoundError:
            continue
        except (OSError, ValueError):
            unusable += 1
            continue
        if not isinstance(m, dict) or not isinstance(m.get("files"), list):
            unusable += 1
            continue
        recorded = m["folder"] if isinstance(m.get("folder"), str) and m["folder"] else folder
        base = os.path.normpath(os.path.join(BASE, recorded))
        for x in m["files"]:
            e = usable_entry(x, base, wid, source)
            if e is None:
                unusable += 1
            else:
                by_path["/".join(e["parts"])] = e
    return list(by_path.values()), unusable


def open_chain(drama_fd, parts):
    """A new descriptor of the folder at `parts` under the drama folder; every step is opened without following a symlink."""
    fd = os.dup(drama_fd)
    for p in parts:
        try:
            nfd = open_dir(fd, p)
        finally:
            os.close(fd)
        fd = nfd
    return fd


def stat_rel(drama_fd, parts):
    """lstat of the file at `parts` under the drama folder, or None."""
    try:
        dfd = open_chain(drama_fd, parts[:-1])
    except OSError:
        return None
    try:
        return os.stat(parts[-1], dir_fd=dfd, follow_symlinks=False)
    except OSError:
        return None
    finally:
        os.close(dfd)


def ensure_dir(drama_fd, parts, owner, cache, lock):
    """The descriptor of the folder at `parts`, created for the folder owner when absent; `cache` holds every one opened."""
    with lock:
        fd, cur = drama_fd, ()
        for p in parts:
            cur += (p,)
            if cur in cache:
                fd = cache[cur]
                continue
            try:
                nfd = open_dir(fd, p)
            except FileNotFoundError:
                os.mkdir(p, 0o750, dir_fd=fd)
                nfd = open_dir(fd, p)
                os.fchown(nfd, *owner)
            cache[cur] = fd = nfd
        return fd


def select_entries(entries, req):
    """{label: [entries]} for what a retrieval names: one label per episode or per path, or 'all'."""
    pool = [e for e in entries if req["scope"] == "media" or e["parts"][0] == "frames"]
    if req.get("all"):
        return {"all": pool}
    if "paths" in req:
        return {p: [e for e in pool if e["parts"][:len(p.split("/"))] == p.split("/")] for p in req["paths"]}
    by_ep = collections.defaultdict(list)
    for e in pool:
        n = episode_of_parts(e["parts"])
        if n is not None:
            by_ep[n].append(e)
    return {str(ep): by_ep.get(ep, []) for ep in req["episodes"]}


def restore_pack(key, group, parent, owner):
    """{path: result} for the entries of one tar object: it is fetched once and checked as a whole, then each member is checked again."""
    out = {}
    first, tmp = group[0], None
    try:
        tmp = tempfile.TemporaryFile(dir=TMP_DIR)
        md5, got = hashlib.md5(), [0]

        def sink(chunk):
            got[0] += len(chunk)
            if got[0] > first["pack_size"]:
                raise RuntimeError("more bytes than recorded")
            md5.update(chunk)
            tmp.write(chunk)

        fetch(key, sink)
        if got[0] != first["pack_size"] or md5.hexdigest() != first["pack_md5"]:
            raise RuntimeError("pack checksum mismatch")
        tmp.flush()
        tmp.seek(0)
        with tarfile.open(fileobj=tmp, mode="r:") as tf:
            members = {m.name: m for m in tf.getmembers() if m.isfile()}
            for e in group:
                path = "/".join(e["parts"])
                m = members.get(e["member"])
                if m is None or m.size != e["size"]:
                    out[path] = {"status": "failed", "reason": "not in the pack"}
                    continue

                def produce(sink, m=m):
                    src = tf.extractfile(m)
                    for chunk in iter(lambda: src.read(1 << 20), b""):
                        sink(chunk)

                try:
                    out[path] = place_file(parent(e), dict(e, name=e["parts"][-1]), owner, produce, overwrite=False)
                except (OSError, ValueError) as err:
                    out[path] = {"status": "failed", "reason": why_text(err)}
    except Exception as err:  # the pack as a whole failed: every entry of it did, and the other packs go on
        for e in group:
            out.setdefault("/".join(e["parts"]), {"status": "failed", "reason": why_text(err)})
    finally:
        if tmp is not None:
            tmp.close()
    return out


def restore_entries(drama_fd, owner, entries):
    """{path: result} for every entry: the file goes back through a temp file in its own folder, checked against the recorded size
    and checksums, and a different file already there is left alone."""
    results, cache, lock = {}, {}, threading.Lock()

    def parent(e):
        return ensure_dir(drama_fd, e["parts"][:-1], owner, cache, lock)

    def one(e):
        try:
            res = place_file(parent(e), dict(e, name=e["parts"][-1]), owner, lambda sink: fetch(e["key"], sink), overwrite=False)
        except (OSError, ValueError) as err:
            res = {"status": "failed", "reason": why_text(err)}
        return "/".join(e["parts"]), res

    packs = collections.defaultdict(list)
    singles = []
    for e in entries:
        (packs[e["key"]] if "member" in e else singles).append(e)
    try:
        with ThreadPoolExecutor(THREADS) as ex:
            results.update(ex.map(one, singles))
        for key, group in packs.items():
            results.update(restore_pack(key, group, parent, owner))
    finally:
        for fd in cache.values():
            os.close(fd)
    return results


def write_lease(drama_fd, owner, hours, by, why, rid):
    """Lease the drama to the hourly move's exclusion for `hours` from now (never shortening a running lease, never past the maximum)."""
    now = datetime.datetime.now(TZ)
    end = now + datetime.timedelta(hours=hours)
    try:
        old = datetime.datetime.fromisoformat(json.loads(read_small(drama_fd, LEASE_FILE, 4096)[0].decode("utf-8"))["lease_until"])
        end = max(end, old.astimezone(TZ))
    except (OSError, ValueError, KeyError, TypeError):
        pass
    end = min(end, now + datetime.timedelta(hours=LEASE_MAX_HOURS))
    body = json.dumps(dict(lease_until=end.isoformat(timespec="seconds"), set_at=now_iso(), by=by, why=(why or "")[:200], id=rid), ensure_ascii=False, indent=1).encode()
    write_at(drama_fd, LEASE_FILE, body, 0o640, *owner)
    return end.isoformat(timespec="seconds")


def serve_lease(drama_fd, owner, req, rid):
    if req["kind"] == "release":
        try:
            os.unlink(LEASE_FILE, dir_fd=drama_fd)
        except FileNotFoundError:
            pass
        return {"lease": {"status": "released"}}
    return {"lease": {"status": "held", "lease_until": write_lease(drama_fd, owner, req["hours"], req.get("by"), req["why"], rid)}}


def drop_stubs(drama_fd, entries, restored):
    """Remove 已归档到TOS.txt from every folder whose recorded files are all back on the server."""
    dirs = {tuple(e["parts"][:-1]) for e in restored}
    for d in dirs:
        if all(stat_rel(drama_fd, e["parts"]) is not None for e in entries if tuple(e["parts"][:-1]) == d):
            try:
                dfd = open_chain(drama_fd, list(d))
            except OSError:
                continue
            try:
                os.unlink(STUB_NAME, dir_fd=dfd)
            except OSError as e:  # no stub there, or one this service cannot remove; the files are back either way
                del e
            finally:
                os.close(dfd)


def serve_restore_media(drama_fd, owner, req, rid):
    """{label: result} for a retrieval of frames or other archived files, by episode, by path or all of them."""
    folder = req["folder"]
    entries, unusable = load_entries(drama_fd, folder)
    groups = select_entries(entries, req)
    chosen = {"/".join(e["parts"]): e for es in groups.values() for e in es}
    total = sum(e["size"] for e in chosen.values())
    if len(chosen) > RESTORE_MAX_FILES or total > RESTORE_MAX_BYTES:
        raise ValueError("%d files, %.1f GB is more than one request fetches (at most %d files, %d GB); ask for fewer episodes"
                         % (len(chosen), total / G, RESTORE_MAX_FILES, RESTORE_MAX_BYTES // G))
    results = {}
    if req.get("dry_run"):
        local = {p for p, e in chosen.items() if stat_rel(drama_fd, e["parts"]) is not None}
        for label, es in groups.items():
            miss = [e for e in es if "/".join(e["parts"]) not in local]
            results[label] = ({"status": "plan", "files": len(miss), "bytes": sum(e["size"] for e in miss), "local": len(es) - len(miss)} if es
                              else {"status": "not_in_tos", "reason": no_record(unusable)})
        return results
    done = {}
    if chosen:
        vfs = os.fstatvfs(drama_fd)
        if vfs.f_bavail * vfs.f_frsize < total + FREE_MARGIN_BYTES:
            raise ValueError("not enough free disk")
        done = restore_entries(drama_fd, owner, list(chosen.values()))
    for label, es in groups.items():
        if not es:
            results[label] = {"status": "not_in_tos", "reason": no_record(unusable)}
            continue
        rs = [done["/".join(e["parts"])] for e in es]
        bad = [r for r in rs if r["status"] not in ("restored", "already_local")]
        got = [e for e, r in zip(es, rs) if r["status"] == "restored"]
        res = {"status": "failed" if bad else ("restored" if got else "already_local"), "files": len(got), "bytes": sum(e["size"] for e in got),
               "local": len(rs) - len(got) - len(bad)}
        if bad:
            res["reason"] = "%d files not restored: %s" % (len(bad), bad[0].get("reason") or bad[0]["status"])
        results[label] = res
    if chosen:
        drop_stubs(drama_fd, entries, [e for p, e in chosen.items() if done.get(p, {}).get("status") in ("restored", "already_local")])
        results["lease"] = {"status": "held", "lease_until": write_lease(drama_fd, owner, req["hours"], req.get("by"), req["why"], rid)}
    return results


def no_record(unusable):
    return "no TOS record of files for this" + (" (%d unusable manifest entries)" % unusable if unusable else "")


def hash_fd(fd):
    """(MD5, SHA-256) of the whole file behind `fd`."""
    os.lseek(fd, 0, os.SEEK_SET)
    m, s = hashlib.md5(), hashlib.sha256()
    for chunk in iter(lambda: os.read(fd, 1 << 20), b""):
        m.update(chunk)
        s.update(chunk)
    return m.hexdigest(), s.hexdigest()


class Hashing:
    """A reader that hashes what passes through it, for streaming a file into a tar."""

    def __init__(self, f):
        self.f, self.md5, self.sha = f, hashlib.md5(), hashlib.sha256()

    def read(self, n=-1):
        data = self.f.read(n)
        self.md5.update(data)
        self.sha.update(data)
        return data


def put_checked(key, body_of, size, md5, ctype, label):
    """Upload `body_of()` unless an object with these bytes is already at `key` (or at `key` plus the MD5's first 8 digits when
    another object is), then check it by HEAD. Returns the key used."""
    k = key
    h = head(k)
    if h is not None and not (h["size"] == size and h["etag"] == md5):
        k = key + "." + md5[:8]
        h = head(k)
        if h is not None and not (h["size"] == size and h["etag"] == md5):
            raise RuntimeError("CONFLICT remote has other bytes: " + label)
    if h is None:
        body = body_of()
        try:
            et = put(k, body, size, ctype)
        finally:
            if hasattr(body, "close"):
                body.close()
        if et and et != md5:
            raise RuntimeError("ETAG MISMATCH " + label)
    h = head(k)
    if not h or h["size"] != size or h["etag"] != md5:
        raise RuntimeError("VERIFY FAILED " + label)
    return k


def open_checked(dfd, name, st0):
    """A descriptor of the regular file `name` that is still the file `st0` described, else RuntimeError."""
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=dfd)
    st = os.fstat(fd)
    if not stat.S_ISREG(st.st_mode) or (st.st_ino, st.st_size, st.st_mtime_ns) != (st0.st_ino, st0.st_size, st0.st_mtime_ns):
        os.close(fd)
        raise RuntimeError("changed before the upload: " + name)
    return fd, st


def upload_file(dfd, name, st0, key):
    """The manifest entry of one file uploaded and verified."""
    fd, st = open_checked(dfd, name, st0)
    try:
        md5, sha = hash_fd(fd)
        ctype = TYPES.get(os.path.splitext(name)[1].lower(), "application/octet-stream")

        def body():
            os.lseek(fd, 0, os.SEEK_SET)
            return os.fdopen(os.dup(fd), "rb")

        k = put_checked(key, body, st.st_size, md5, ctype, name)
        st2 = os.fstat(fd)
        if (st2.st_size, st2.st_mtime_ns) != (st.st_size, st.st_mtime_ns):
            raise RuntimeError("changed during the upload: " + name)
        return dict(key=k, size=st.st_size, md5=md5, sha256=sha, mtime=st.st_mtime)
    finally:
        os.close(fd)


def upload_pack(dfd, group, dir_parts, wid, date):
    """Manifest entries (one per file) of the files in `group` ([(name, lstat)]) uploaded as one tar object."""
    tmp = tempfile.TemporaryFile(dir=TMP_DIR)
    try:
        members = []
        with tarfile.open(fileobj=tmp, mode="w", format=tarfile.PAX_FORMAT) as tf:
            for name, st0 in group:
                fd, st = open_checked(dfd, name, st0)
                try:
                    with os.fdopen(os.dup(fd), "rb") as f:
                        reader = Hashing(f)
                        info = tarfile.TarInfo(name)
                        info.size, info.mtime, info.mode = st.st_size, int(st.st_mtime), 0o640
                        tf.addfile(info, reader)
                    st2 = os.fstat(fd)
                    if (st2.st_size, st2.st_mtime_ns) != (st.st_size, st.st_mtime_ns):
                        raise RuntimeError("changed during the upload: " + name)
                finally:
                    os.close(fd)
                members.append(dict(member=name, size=st.st_size, md5=reader.md5.hexdigest(), sha256=reader.sha.hexdigest(), mtime=st.st_mtime))
        tmp.flush()
        size = tmp.seek(0, os.SEEK_END)
        tmp.seek(0)
        md5 = hashlib.md5()
        for chunk in iter(lambda: tmp.read(1 << 20), b""):
            md5.update(chunk)
        digest = md5.hexdigest()
        key = "%s/%s/%s/packs/%s/pack-%s.tar" % (ARCHIVE_ROOT, wid, date, "/".join(dir_parts) or "_", digest[:12])

        def body():
            tmp.seek(0)
            return tmp

        k = put_checked(key, body, size, digest, "application/x-tar", key)
        return [dict(x, key=k, pack_md5=digest, pack_size=size) for x in members]
    finally:
        tmp.close()


def collect_files(drama_fd, owner, parts, skipped):
    """[(dir_parts, name, lstat)] of the files an archive of `parts` takes, counting in `skipped` what it leaves out and why."""
    items = []

    def eligible(name, st):
        if stat.S_ISLNK(st.st_mode):
            skipped["symlink"] += 1
        elif not stat.S_ISREG(st.st_mode):
            skipped["not_a_file"] += 1
        elif name in NO_TOUCH:
            skipped["protected"] += 1
        elif st.st_nlink != 1:
            skipped["hard_linked"] += 1
        elif st.st_uid != owner[0]:
            skipped["other_owner"] += 1
        elif time.time() - st.st_mtime < BUSY_SECONDS:
            skipped["being_written"] += 1
        elif st.st_size > MAX_PUT:
            skipped["too_big"] += 1
        else:
            return True
        return False

    def walk(dfd, dparts, depth):
        subdirs = []
        for name in sorted(os.listdir(dfd)):
            try:
                st = os.stat(name, dir_fd=dfd, follow_symlinks=False)
            except OSError:
                continue
            if stat.S_ISDIR(st.st_mode):
                subdirs.append(name)
            elif eligible(name, st):
                items.append((dparts, name, st))
            if len(items) > ARCHIVE_MAX_FILES:
                raise ValueError("more than %d files; archive a smaller part" % ARCHIVE_MAX_FILES)
        for d in subdirs:
            if depth + 1 > ARCHIVE_MAX_DEPTH:
                skipped["too_deep"] += 1
                continue
            try:
                sfd = open_dir(dfd, d)
            except OSError:
                skipped["unreadable"] += 1
                continue
            try:
                walk(sfd, dparts + [d], depth + 1)
            finally:
                os.close(sfd)

    pfd = open_chain(drama_fd, parts[:-1])
    try:
        st = os.stat(parts[-1], dir_fd=pfd, follow_symlinks=False)
        if stat.S_ISDIR(st.st_mode):
            sfd = open_dir(pfd, parts[-1])
            try:
                walk(sfd, list(parts), len(parts))
            finally:
                os.close(sfd)
        elif eligible(parts[-1], st):
            items.append((list(parts[:-1]), parts[-1], st))
    finally:
        os.close(pfd)
    return items


def archivable(parts):
    return (parts[0] in ARCHIVE_TOPS or (parts[0] == "final" and len(parts) >= 2 and parts[1].startswith(ARCHIVE_OLD_FINAL))) and parts[-1] not in NO_TOUCH


def stub_text(folder, rel_dir, moved, size, total, by, why, via):
    ep = episode_of_parts(list(rel_dir) + ["x"])
    cmd = ('restore "%s" --episodes %d --why "<原因>"' % (folder, ep)) if ep else ('restore "%s" --paths "%s" --why "<原因>"' % (folder, "/".join(rel_dir)))
    return ("这个文件夹里的文件已经挪到 TOS（对象存储），不是丢失。\n"
            "时间：%s\n谁挪的：%s（%s）\n原因：%s\n"
            "这次挪走：%d 个文件，%.1f MB；清单里这个文件夹共有 %d 个文件在 TOS。\n"
            "清单：%s/%s（每小时任务挪走的记在 %s）\n"
            "取回（在服务器上，用 muse-cloud 身份）：\n  python3 /var/lib/muse-cloud/workspace/tools/media_restore.py %s\n"
            "取回的文件有 %d 小时租约，租期里每小时任务不会再挪走它们。\n"
            % (now_iso(), by or "Bot", via, why or "-", moved, size / 1048576, total, folder, ARCHIVE_MANIFEST, MEDIA_MANIFEST, cmd, LEASE_DEFAULT_HOURS))


def write_stub(dfd, owner, folder, rel_dir, moved, size, total, by, why, via):
    try:
        write_at(dfd, STUB_NAME, stub_text(folder, rel_dir, moved, size, total, by, why, via).encode(), 0o640, *owner)
    except OSError as e:  # the files are safely in TOS and listed; a missing note is only less convenient
        log("STUB NOT WRITTEN", folder, "/".join(rel_dir), type(e).__name__)


def archive_path(drama_fd, owner, folder, wid, path, req, date):
    """The result of archiving one requested path: every file is uploaded and verified first, the manifest is written, and only then
    are the local files removed (those unchanged since they were read) and a note left in each folder."""
    parts = path.split("/")
    if not archivable(parts):
        return {"status": "refused", "reason": "only files under frames/, work/, transcript/ and final/_旧版-* can be archived"}
    skipped = collections.Counter()
    try:
        items = collect_files(drama_fd, owner, parts, skipped)
    except FileNotFoundError:
        return {"status": "missing", "reason": "no such file or folder"}
    except OSError as e:
        return {"status": "refused", "reason": "not a plain folder or file (%s)" % why_text(e)}
    total = sum(st.st_size for _, _, st in items)
    base = {"skipped": dict(skipped)}
    if not items:
        return dict(base, status="nothing", files=0, bytes=0)
    if total > ARCHIVE_MAX_BYTES:
        raise ValueError("%.1f GB is more than one request archives (at most %d GB); archive it in parts" % (total / G, ARCHIVE_MAX_BYTES // G))
    by_dir = collections.OrderedDict()
    for dparts, name, st in items:
        by_dir.setdefault(tuple(dparts), []).append((name, st))
    packs = sum(len(pack_groups(g)) for g in by_dir.values()) if req["pack"] else 0
    if req["dry_run"]:
        return dict(base, status="plan", files=len(items), bytes=total, packs=packs)
    records, stamps = [], {}
    for dparts, files in by_dir.items():
        dfd = open_chain(drama_fd, list(dparts))
        try:
            if req["pack"]:
                for group in pack_groups(files):
                    for x in upload_pack(dfd, group, list(dparts), wid, date):
                        records.append((dparts, x["member"], x))
            else:
                def one(item, dfd=dfd, dparts=dparts):
                    name, st = item
                    key = "%s/%s/%s/%s" % (ARCHIVE_ROOT, wid, date, "/".join(list(dparts) + [name]))
                    return dparts, name, upload_file(dfd, name, st, key)

                with ThreadPoolExecutor(THREADS) as ex:
                    records.extend(ex.map(one, files))
        finally:
            os.close(dfd)
        for name, st in files:
            stamps[(dparts, name)] = (st.st_size, st.st_mtime_ns)
    manifest = {}
    try:
        manifest = json.loads(read_small(drama_fd, ARCHIVE_MANIFEST, MANIFEST_MAX_BYTES)[0].decode("utf-8"))
    except FileNotFoundError:
        pass
    except (OSError, ValueError):
        raise ValueError("the archive manifest cannot be read; nothing was deleted")
    if not isinstance(manifest, dict) or not isinstance(manifest.get("files", []), list):
        raise ValueError("the archive manifest is not one this service wrote; nothing was deleted")
    keep = {x["path"]: x for x in manifest.get("files", []) if isinstance(x, dict) and isinstance(x.get("path"), str)}
    root = os.path.join(BASE, folder)
    for dparts, name, x in records:
        keep[os.path.join(root, *dparts, name)] = dict(x, path=os.path.join(root, *dparts, name))
    body = json.dumps(dict(drama=folder.rsplit("-", 1)[0], work_id=wid, folder=folder, moved_at=manifest.get("moved_at") or now_iso(), updated_at=now_iso(),
                           by="Bot 的归档请求（云上运维线的工具）", files=sorted(keep.values(), key=lambda x: x["path"])), ensure_ascii=False, indent=1).encode()
    write_at(drama_fd, ARCHIVE_MANIFEST, body, 0o600, *owner)
    in_tos = collections.Counter("/".join(e["parts"][:-1]) for e in load_entries(drama_fd, folder)[0])
    removed = kept = 0
    freed = 0
    for dparts, files in by_dir.items():
        try:
            dfd = open_chain(drama_fd, list(dparts))
        except OSError:  # the folder was swapped or removed since the walk; its files stay where they are
            kept += len(files)
            continue
        n = size_here = 0
        try:
            for name, _ in files:
                try:
                    st = os.stat(name, dir_fd=dfd, follow_symlinks=False)
                    if (st.st_size, st.st_mtime_ns) != stamps[(dparts, name)]:
                        kept += 1
                        continue
                    os.unlink(name, dir_fd=dfd)
                    n += 1
                    size_here += st.st_size
                except OSError:
                    kept += 1
            if n:
                write_stub(dfd, owner, folder, dparts, n, size_here, in_tos.get("/".join(dparts), n), req.get("by"), req["why"], "归档请求")
        finally:
            os.close(dfd)
        removed += n
        freed += size_here
    return dict(base, status="archived", files=removed, bytes=freed, packs=packs, kept_changed=kept)


def pack_groups(files):
    """[(name, lstat)] split into groups whose sizes add up to at most PACK_MAX (a file over it goes alone)."""
    groups, cur, size = [], [], 0
    for name, st in sorted(files, key=lambda f: f[0]):
        if cur and size + st.st_size > PACK_MAX:
            groups.append(cur)
            cur, size = [], 0
        cur.append((name, st))
        size += st.st_size
    return groups + ([cur] if cur else [])


def serve_archive(drama_fd, owner, req, rid):
    folder, wid = req["folder"], work_id_of(req["folder"])
    if not wid:
        raise ValueError("this folder has no work id in its name")
    date = datetime.datetime.now(TZ).strftime("%Y%m%d")
    results = {}
    for p in req["paths"]:
        try:
            results[p] = archive_path(drama_fd, owner, folder, wid, p, req, date)
        except (OSError, ValueError, RuntimeError, tarfile.TarError) as e:  # one path failing keeps the others going; nothing of it was deleted
            results[p] = {"status": "failed", "reason": why_text(e)}
    return results


def failed_results(req, reason):
    """The results of a request whose drama folder could not be read: every thing it asked for failed."""
    r = {"status": "failed", "reason": reason}
    if req["kind"] == "restore_raw":
        return {str(ep): r for ep in req["episodes"]}
    if req["kind"] == "restore_media":
        return {str(ep): r for ep in req["episodes"]} if "episodes" in req else ({p: r for p in req["paths"]} if "paths" in req else {"all": r})
    if req["kind"] == "archive":
        return {p: r for p in req["paths"]}
    return {"lease": r}


def serve_kind(drama_fd, owner, req, rid):
    if req["kind"] == "restore_raw":
        return serve_episodes(drama_fd, owner, req)
    if req["kind"] == "restore_media":
        return serve_restore_media(drama_fd, owner, req, rid)
    if req["kind"] == "archive":
        return serve_archive(drama_fd, owner, req, rid)
    return serve_lease(drama_fd, owner, req, rid)


def serve_episodes(drama_fd, owner, req):
    """Per-episode results of one validated request."""
    folder = req["folder"]
    try:
        manifest = json.loads(read_small(drama_fd, RAW_MANIFEST, MANIFEST_MAX_BYTES)[0].decode("utf-8"))
    except FileNotFoundError:
        manifest = {}
    if not isinstance(manifest, dict) or manifest.get("folder", folder) != folder:
        raise ValueError("manifest does not belong to this folder")
    missing = manifest.get("missing_before_move")
    missing = {as_episode(e) for e in missing.get("episodes", [])} if isinstance(missing, dict) else set()
    files = {episode_of(str(x.get("name"))): x for x in manifest.get("files", []) if isinstance(x, dict)}
    results, raw_fd, raw_error = {}, None, None
    try:
        for ep in req["episodes"]:
            entry = files.get(ep)
            if ep in missing and entry is None:
                results[str(ep)] = {"status": "not_in_tos", "reason": "deleted before the move; download it again from 红果"}
            elif entry is None:
                results[str(ep)] = {"status": "unknown", "reason": "not in the manifest"}
            elif not valid_entry(entry, folder):
                results[str(ep)] = {"status": "failed", "reason": "manifest entry is not this drama's raw video"}
            else:
                if raw_fd is None and raw_error is None:
                    try:
                        raw_fd = open_raw(drama_fd, owner)
                    except (OSError, ValueError) as e:
                        raw_error = str(e)[:200] if isinstance(e, ValueError) else type(e).__name__
                results[str(ep)] = {"status": "failed", "reason": raw_error} if raw_error else restore_episode(raw_fd, entry, owner)
    finally:
        if raw_fd is not None:
            os.close(raw_fd)
    return results


def serve_one(req_fd, done_fd, junk_fd, top_fd, base_fd, name):
    stem = name[:-5]
    rid = stem if ID_RE.match(stem) else "bad-" + hashlib.sha256(name.encode("utf-8", "surrogateescape")).hexdigest()[:16]
    result = dict(id=rid, served_at=None)
    drama_fd, owner = None, None
    try:
        data, st = read_small(req_fd, name, REQUEST_MAX_BYTES)
        result["file_uid"] = st.st_uid
        req = validate_request(data, rid, base_fd)
        result.update(req)
        try:
            drama_fd = open_dir(base_fd, req["folder"])
            st = os.fstat(drama_fd)
            owner = (st.st_uid, st.st_gid)
            result.update(status="served", results=serve_kind(drama_fd, owner, req, rid))
        except (OSError, ValueError) as e:
            reason = str(e)[:200] if isinstance(e, ValueError) else "drama folder could not be read safely (%s)" % errno.errorcode.get(e.errno, e.errno)
            result.update(status="served", results=failed_results(req, reason))
    except (OSError, ValueError) as e:
        result.update(status="rejected", reason=str(e)[:200] if isinstance(e, ValueError) else type(e).__name__)
    result["served_at"] = now_iso()
    body = json.dumps(result, ensure_ascii=False, indent=1).encode()
    write_at(done_fd, rid + ".json", body, 0o644)
    line = dict(result)
    try:
        append_at(top_fd, "restore-log.jsonl", line, 0o644)
    except (OSError, ValueError) as e:
        log("LOG FAILED restore-log.jsonl", type(e).__name__)
    if drama_fd is not None:
        try:
            if result.get("kind") in ("restore_raw", "restore_media") and not result.get("dry_run"):
                append_at(drama_fd, FETCH_LOG, line, 0o640, *owner)
        except (OSError, ValueError) as e:
            log("LOG FAILED", FETCH_LOG, type(e).__name__)
        finally:
            os.close(drama_fd)
    discard(req_fd, junk_fd, name)
    log("SERVED", rid, result.get("folder", "-"), result["status"], json.dumps({k: v["status"] for k, v in result.get("results", {}).items()}))
    return result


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


def serve(limit=None):
    """Answer request files, oldest name first, until requests/ holds none or `limit` are answered. Any other entry in requests/
    is discarded at once, and so is a request whose serving raised; stale temp files go from incoming/."""
    limit = SERVE_MAX_REQUESTS if limit is None else limit
    top_fd = open_tree(os.path.basename(RESTORE_DIR)) if os.path.dirname(RESTORE_DIR) == W else os.open(RESTORE_DIR, O_DIR)
    out = []
    req_fd = done_fd = inc_fd = junk_fd = base_fd = None
    try:
        req_fd, done_fd = open_dir(top_fd, "requests"), open_dir(top_fd, "done")
        inc_fd, junk_fd = open_dir(top_fd, "incoming"), open_dir(top_fd, "junk")
        base_fd = open_tree(os.path.basename(BASE)) if os.path.dirname(BASE) == W else os.open(BASE, O_DIR)
        clear_stale(inc_fd)
        seen = set()
        while len(seen) < limit:
            names = sorted(os.listdir(req_fd))
            for n in names:
                if not is_request_name(n):
                    discard(req_fd, junk_fd, n)
            batch = [n for n in names if is_request_name(n) and n not in seen][:limit - len(seen)]
            if not batch:
                break
            for n in batch:
                seen.add(n)
                try:
                    out.append(serve_one(req_fd, done_fd, junk_fd, top_fd, base_fd, n))
                except Exception as e:  # one request failing never stops the others; left in requests/ it would restart the service
                    log("ERROR serve", repr(n)[:120], type(e).__name__, str(e)[:160])
                    discard(req_fd, junk_fd, n)
    finally:
        for fd in (req_fd, done_fd, inc_fd, junk_fd, base_fd, top_fd):
            if fd is not None:
                os.close(fd)
    return out


def run_move(only=()):
    rows = candidates()
    for r in rows:
        if r["skip"] or (only and r["folder"] not in only):
            continue
        try:
            move(r)
        except Exception as e:  # one drama failing never touches the others' files
            log("ERROR", r["folder"], type(e).__name__, str(e)[:160], "- nothing of this drama deleted unless verified above")
    log("finished")


def run_media(only=()):
    for r in delivered_with_raw_moved():
        if only and r["folder"] not in only:
            continue
        try:
            move_media(r)
        except Exception as e:
            log("ERROR media", r["folder"], type(e).__name__, str(e)[:160], "- unverified files kept")
    log("media finished")


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    mode, args = (argv[0] if argv else "list"), argv[1:]
    if mode == "restore":
        for folder in args:
            restore(folder)
    elif mode == "restore-media":
        for folder in args:
            restore_media(folder)
    elif mode == "media-list":
        tot = 0
        for r in delivered_with_raw_moved():
            fs = media_files(r); b = sum(os.path.getsize(p) for p, _ in fs); tot += b
            print("%s | %d 个 %.2f GB" % (r["folder"][:44], len(fs), b / G))
        print("合计 %.2f GB" % (tot / G))
    elif mode == "media":
        run_media(set(args))
    elif mode == "auto":
        run_move()
        run_media()
        write_index()
    elif mode == "index":
        write_index()
    elif mode == "serve":
        serve()
    elif mode == "move":
        run_move(set(args))
    elif mode in ("list", "check"):
        rows = candidates()
        go = [r for r in rows if not r["skip"]]
        for r in rows:
            print("%s | %d 集 %.2f GB | 剧本库 %d 集 | %s" % (r["folder"][:44], len(r["files"]), r["bytes"] / G, r["lib_eps"], r["skip"] or "挪"))
        print("要挪: %d 部 %d 个文件 %.2f GB；不挪: %d 部" % (len(go), sum(len(r["files"]) for r in go), sum(r["bytes"] for r in go) / G, len(rows) - len(go)))
        if mode == "check":
            print("lifecycle:", lifecycle())
            for r in go[:3]:
                raw = os.path.join(BASE, r["folder"], "原片")
                date = datetime.datetime.fromtimestamp(min(os.path.getmtime(os.path.join(raw, x)) for x in r["files"]), TZ).strftime("%Y%m%d")
                print("HEAD", key_of(r, r["files"][0], date), "->", head(key_of(r, r["files"][0], date)))
    else:
        print(__doc__)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
