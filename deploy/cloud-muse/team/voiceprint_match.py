#!/usr/bin/env python3
"""Voiceprint comparison for a transcribed drama: how much each ASR sentence sounds like each character's reference voice.

  python3 voiceprint_match.py enrol <drama workspace> <character> <episode>:<start>-<end> [...] [--note TEXT]
  python3 voiceprint_match.py refs  <drama workspace> [--remove CHARACTER[/CLIP]] [--json]
  python3 voiceprint_match.py match <drama workspace> <episode> [--json] [--short 1.5] [--close-call 0.1] [--no-match 0.35]
                                    [--min-ref 4]

enrol takes the stretches of the source video `原片/<NNNN>.mp4` that the Bot chose as a character's reference voice (lines where
the picture shows who speaks). Each clip is kept as a 16 kHz WAV under `声纹/参考声/<character>/` and its CAM++ speaker embedding
goes into `声纹/参考声.json`. enrol also prints how close each new clip is to every character already enrolled, so a clip that
sounds like someone else shows at once.

refs lists every character's reference (seconds, clips, episodes, notes), marks 参考声不足 under --min-ref seconds, and gives how
alike the characters' references are to each other. --remove drops one clip or a whole character, WAV included.

match scores every sentence of `transcript/raw/<NNNN>-v<K>.json` (highest K) against the mean reference of every character. Per
sentence it returns the first and second character, both scores (cosine, -1 to 1), the gap between them, the sentence length,
the ASR speaker number, every character's score, the script's speaker when `episodes/第N集.md` exists, and flags:

  short             under --short seconds (1.5): little voice, scores move a lot
  close_call        first and second are less than --close-call apart (0.10)
  no_match          the first scores under --no-match (0.35): maybe a character without a reference
  group_mixed       the sentence's first differs from the first most sentences of its ASR number have in this episode (every
                    sentence of a number whose sentences split evenly)
  ref_insufficient  the first character has under --min-ref seconds of reference (4)

Flags only mark: every sentence and every number is returned, and what to write in the script is the Bot's call. It also returns
each character's reference seconds and clips, and per ASR number how many sentences each character came first in. The result is
kept in `声纹/比对/第N集-<UTC time>.json`, so whoever later reads a 已核（声纹） mark can see what it rested on.

It writes only inside `<drama workspace>/声纹/` and follows no symlink there; the audio is decoded by ffmpeg into memory. The
model runs on one CPU thread. The model and its Python packages live in MUSE_VOICEPRINT_HOME (default /opt/muse-voiceprint, with
lib/ and models/campplus_zh_common.onnx), installed by deploy/cloud-muse/voiceprint/install.sh; the Bot runs this script with the
system python3, and it loads them from there.

Exit code: 0 done; 2 nothing to compare or bad input (no source video, no ASR, no reference, a wrong clip); 3 the voiceprint
environment is missing or its model file is not the expected one.
"""
import argparse
import datetime
import difflib
import fcntl
import hashlib
import io
import json
import math
import os
import re
import shutil
import stat
import subprocess
import sys
import wave
from collections import Counter, defaultdict

RATE = 16000
MODEL_NAME = "campplus_zh_common"
MODEL_SHA256 = "e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25"
HOME_DEFAULT = "/opt/muse-voiceprint"
DATA = "声纹"
REFS = "参考声.json"
MIN_CLIP = 0.5
MAX_CLIP = 30.0
MIN_REF = 4.0
NAME_RE = re.compile(r"^[^/\\\x00-\x1f.][^/\\\x00-\x1f]{0,31}$")
CLIP_RE = re.compile(r"^(\d{1,4}):(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$")
SPECIAL = re.compile(r"(OS|VO|画外|旁白|电话|手机|对讲|广播|唱|内心|心声|录音|视频里)")
RESTORE = "/var/lib/muse-cloud/workspace/tools/media_restore.py"


class InputError(Exception):
    pass


class EnvError(Exception):
    pass


def norm(text):
    return re.sub(r"[^一-鿿A-Za-z0-9]", "", text)


# ---------------------------------------------------------------------------
# Vectors (plain Python: refs and match read them without the model)


def unit(v):
    n = math.sqrt(sum(x * x for x in v)) or 1.0
    return [x / n for x in v]


def mean_unit(vectors):
    return unit([sum(col) / len(vectors) for col in zip(*vectors)])


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


# ---------------------------------------------------------------------------
# The drama workspace; every write stays under <root>/声纹 and follows no symlink


def drama_root(path):
    root = os.path.realpath(path)
    if not os.path.isdir(root):
        raise InputError(f"不是目录：{path}")
    if not any(os.path.isdir(os.path.join(root, d)) for d in ("transcript", "原片", "episodes")):
        raise InputError(f"{root} 不像一部剧的工作区（没有 transcript/、原片/ 或 episodes/），不往里写")
    return root


def safe_dir(root, *parts):
    """<root>/<parts...>, made when missing; every component below root must be a real directory, not a symlink."""
    path = root
    for part in parts:
        path = os.path.join(path, part)
        try:
            st = os.lstat(path)
        except FileNotFoundError:
            os.mkdir(path, 0o775)
            st = os.lstat(path)
        if not stat.S_ISDIR(st.st_mode):
            raise InputError(f"{path} 不是普通目录（可能是链接），不往里写")
    return path


def write_file(directory, name, data):
    """Writes `data` (bytes) to directory/name through a temporary file in the same directory; refuses a symlink target."""
    target = os.path.join(directory, name)
    if os.path.islink(target):
        raise InputError(f"{target} 是链接，不覆盖")
    tmp = os.path.join(directory, f".{name}.{os.getpid()}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o664)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
        os.replace(tmp, target)
    except BaseException:
        if os.path.lexists(tmp):
            os.unlink(tmp)
        raise


class Lock:
    """An exclusive lock on <root>/声纹/.lock while the reference file is read and rewritten."""

    def __init__(self, data_dir):
        self.path = os.path.join(data_dir, ".lock")

    def __enter__(self):
        self.fd = os.open(self.path, os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0), 0o664)
        fcntl.flock(self.fd, fcntl.LOCK_EX)
        return self

    def __exit__(self, *exc):
        fcntl.flock(self.fd, fcntl.LOCK_UN)
        os.close(self.fd)


def video_path(root, ep):
    path = os.path.join(root, "原片", f"{ep:04d}.mp4")
    if not os.path.isfile(path):
        raise InputError(f"原片不在：{path}。剧交了以后原片会搬去 TOS，先取回：python3 {RESTORE} request "
                         f"{os.path.basename(root)} --episodes {ep} --why \"声纹比对\" --wait 600")
    return path


# ---------------------------------------------------------------------------
# References


def load_refs(root):
    path = os.path.join(root, DATA, REFS)
    if not os.path.lexists(path):
        return {"version": 1, "model": MODEL_NAME, "characters": {}}
    if os.path.islink(path) or not os.path.isfile(path):
        raise InputError(f"{path} 不是普通文件")
    with open(path, encoding="utf-8") as handle:
        data = json.load(handle)
    if data.get("model") != MODEL_NAME:
        raise InputError(f"{path} 是用 {data.get('model')} 算的，和现在的 {MODEL_NAME} 不通用；要重新登记参考声")
    data.setdefault("characters", {})
    return data


def save_refs(root, refs):
    text = json.dumps(refs, ensure_ascii=False, indent=1)
    # One line per vector instead of one line per number.
    text = re.sub(r"\[\s+(-?[\d.e+-]+(?:,\s+-?[\d.e+-]+)*)\s+\]", lambda m: "[" + re.sub(r"\s+", "", m.group(1)) + "]", text)
    write_file(safe_dir(root, DATA), REFS, (text + "\n").encode("utf-8"))


def centroids(refs):
    return {name: mean_unit([c["vector"] for c in clips]) for name, clips in refs["characters"].items() if clips}


def ref_summary(refs, min_ref):
    out = {}
    for name, clips in sorted(refs["characters"].items()):
        seconds = round(sum(c["seconds"] for c in clips), 2)
        out[name] = {"seconds": seconds, "clips": len(clips), "episodes": sorted({c["episode"] for c in clips}),
                     "insufficient": seconds < min_ref}
    return out


def pair_similarity(cents):
    names = sorted(cents)
    pairs = [(round(dot(cents[a], cents[b]), 3), a, b) for i, a in enumerate(names) for b in names[i + 1:]]
    return sorted(pairs, reverse=True)


def check_name(name):
    if not NAME_RE.match(name):
        raise InputError(f"角色名不能用作文件夹名：{name!r}（1–32 个字，不含 / \\ 和控制字符，不以点开头）")


def parse_clip(spec):
    m = CLIP_RE.match(spec.strip())
    if not m:
        raise InputError(f"片段写成 集号:起-止（秒），例如 41:12.3-15.8；收到 {spec!r}")
    ep, start, end = int(m.group(1)), float(m.group(2)), float(m.group(3))
    if not MIN_CLIP <= end - start <= MAX_CLIP:
        raise InputError(f"{spec}：片段要在 {MIN_CLIP}–{MAX_CLIP:g} 秒之间")
    return ep, start, end


def wav_bytes(pcm):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(pcm)
    return buf.getvalue()


# ---------------------------------------------------------------------------
# The model


def ffmpeg_path():
    return os.environ.get("DSH_FFMPEG_PATH") or os.environ.get("FFMPEG_PATH") or shutil.which("ffmpeg") or "ffmpeg"


def file_sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


class Engine:
    """CAM++ speaker embeddings through sherpa-onnx, loaded from MUSE_VOICEPRINT_HOME."""

    def __init__(self, home=None):
        home = home or os.environ.get("MUSE_VOICEPRINT_HOME") or HOME_DEFAULT
        lib = os.path.join(home, "lib")
        model = os.path.join(home, "models", MODEL_NAME + ".onnx")
        if os.path.isdir(lib) and lib not in sys.path:
            sys.path.insert(0, lib)
        try:
            import numpy
            import sherpa_onnx
        except ImportError as exc:
            raise EnvError(f"声纹环境没装好：{lib} 里缺 numpy 或 sherpa_onnx（{exc}）。环境由配置线随发版装，Bot 不自己装。")
        if not os.path.isfile(model):
            raise EnvError(f"声纹模型不在：{model}")
        if file_sha256(model) != MODEL_SHA256:
            raise EnvError(f"声纹模型 {model} 不是预期的那个文件（sha256 不对），不用它比")
        try:
            os.nice(5)
        except OSError:
            pass
        self.np = numpy
        config = sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=model, num_threads=1, provider="cpu")
        self.extractor = sherpa_onnx.SpeakerEmbeddingExtractor(config)

    def audio(self, video):
        cmd = [ffmpeg_path(), "-nostdin", "-v", "error", "-threads", "1", "-i", video, "-vn", "-ac", "1", "-ar", str(RATE),
               "-f", "s16le", "-"]
        out = subprocess.run(cmd, capture_output=True)
        if out.returncode != 0 or not out.stdout:
            raise InputError(f"读不出声音：{video}（{out.stderr.decode('utf-8', 'replace').strip()[:200]}）")
        return self.np.frombuffer(out.stdout, dtype=self.np.int16).astype(self.np.float32) / 32768.0

    def embed(self, samples, start, end):
        seg = samples[int(start * RATE):int(end * RATE)]
        if len(seg) < MIN_CLIP * RATE:
            return None
        stream = self.extractor.create_stream()
        stream.accept_waveform(RATE, seg)
        stream.input_finished()
        if not self.extractor.is_ready(stream):
            return None
        return unit([float(x) for x in self.extractor.compute(stream)])

    def wav(self, samples, start, end):
        seg = samples[int(start * RATE):int(end * RATE)]
        return wav_bytes((self.np.clip(seg, -1.0, 1.0) * 32767).astype("<i2").tobytes())

    def length(self, samples):
        return len(samples) / RATE


def make_engine():
    return Engine()


# ---------------------------------------------------------------------------
# ASR sentences and the script


def asr_file(root, ep):
    folder = os.path.join(root, "transcript", "raw")
    best = None
    if os.path.isdir(folder):
        for name in os.listdir(folder):
            m = re.match(r"^0*(\d{1,4})-v(\d+)\.json$", name)
            if m and int(m.group(1)) == ep and (best is None or int(m.group(2)) > best[0]):
                best = (int(m.group(2)), name)
    return os.path.join(folder, best[1]) if best else None


def asr_segments(path):
    with open(path, encoding="utf-8") as handle:
        data = json.load(handle)
    out = []
    for s in data if isinstance(data, list) else data.get("segments", []):
        if not isinstance(s, dict) or not isinstance(s.get("text"), str):
            continue
        start, end = s.get("start"), s.get("end")
        if isinstance(start, (int, float)) and isinstance(end, (int, float)) and end > start:
            speaker = s.get("speaker_id")
            out.append({"start": float(start), "end": float(end), "text": s["text"],
                        "speaker_id": None if speaker is None else str(speaker)})
    return out


def script_lines(path):
    """Dialogue lines of an episode script: (speaker, tag, normalized text)."""
    out = []
    with open(path, encoding="utf-8") as handle:
        for raw in handle:
            line = raw.strip()
            if not line or line.startswith(("▲", "人物：", "第")) or re.match(r"^\d+-\d+\s", line):
                continue
            m = re.match(r"^([^：:（(]{1,16})(?:[（(]([^）)]{0,20})[）)])?[：:](.+)$", line)
            if not m:
                continue
            who, tag, text = m.group(1).strip(), (m.group(2) or "").strip(), norm(m.group(3))
            suffix = re.match(r"^(.*?)\s*(OS|VO)$", who)
            if suffix:
                who, tag = suffix.group(1).strip(), (suffix.group(2) + " " + tag).strip()
            if who != "人物" and text:
                out.append((who, tag, text))
    return out


def align(segments, lines):
    """(speaker, tag, status) per ASR sentence by text: status ok, mixed (the sentence spans two speakers) or unaligned."""
    out, p = [], 0
    for seg in segments:
        t = norm(seg["text"])
        row = (None, "", "unaligned")
        if len(t) >= 2:
            best = (0.0, None, None)
            for i in range(max(0, p - 4), min(len(lines), p + 14)):
                r = difflib.SequenceMatcher(None, t, lines[i][2]).ratio()
                if r > best[0]:
                    best = (r, i, None)
                if i + 1 < len(lines):
                    r2 = difflib.SequenceMatcher(None, t, lines[i][2] + lines[i + 1][2]).ratio()
                    if r2 > best[0] + 0.08:
                        best = (r2, i, i + 1)
            r, i, j = best
            if i is not None and r >= (0.6 if len(t) <= 4 else 0.5):
                row = (None, "", "mixed") if j is not None and lines[j][0] != lines[i][0] else (lines[i][0], lines[i][1], "ok")
                p = (j if j is not None else i) + 1
        out.append(row)
    return out


# ---------------------------------------------------------------------------
# Commands


def enrol(root, name, specs, note):
    check_name(name)
    clips = [parse_clip(s) for s in specs]
    engine = make_engine()
    data_dir = safe_dir(root, DATA)
    added = []
    with Lock(data_dir):
        refs = load_refs(root)
        by_ep = defaultdict(list)
        for ep, start, end in clips:
            by_ep[ep].append((start, end))
        try:
            enrol_clips(root, name, note, engine, by_ep, refs, added)
        finally:
            # When a later episode fails (its video is missing, a clip runs past its end), the clips already written stay
            # recorded, so no WAV is left without its entry.
            if added:
                save_refs(root, refs)
    s = ref_summary(refs, MIN_REF).get(name)
    if s:
        print(f"{name} 现有参考声 {s['seconds']:.2f} 秒、{s['clips']} 段（第{'、'.join(map(str, s['episodes']))}集）"
              + (f"　参考声不足（不到 {MIN_REF:g} 秒）" if s["insufficient"] else ""))
    return 0 if added or s else 2


def enrol_clips(root, name, note, engine, by_ep, refs, added):
    """Cuts, embeds and records the clips episode by episode into `refs`, appending each new clip id to `added`. An episode's
    clips are all checked against its length before any of them is written."""
    cents = centroids(refs)
    have = {c["id"] for c in refs["characters"].get(name, [])}
    for ep in sorted(by_ep):
        samples = engine.audio(video_path(root, ep))
        length = engine.length(samples)
        for start, end in by_ep[ep]:
            if end > length + 0.05:
                raise InputError(f"第{ep}集只有 {length:.2f} 秒，片段 {start:.2f}–{end:.2f} 超出了")
        for start, end in by_ep[ep]:
            cid = f"{ep}-{start:.2f}-{end:.2f}"
            if cid in have:
                print(f"{name} {cid}：已经登记过，跳过")
                continue
            vec = engine.embed(samples, start, end)
            if vec is None:
                print(f"{name} {cid}：取不出声纹（声音太短或没声音），没登记")
                continue
            near = sorted(((round(dot(vec, c), 3), other) for other, c in cents.items()), reverse=True)
            clip_dir = safe_dir(root, DATA, "参考声", name)
            write_file(clip_dir, cid + ".wav", engine.wav(samples, start, end))
            refs["characters"].setdefault(name, []).append({
                "id": cid, "episode": ep, "start": round(start, 2), "end": round(end, 2), "seconds": round(end - start, 2),
                "file": f"参考声/{name}/{cid}.wav", "note": note or "",
                "added": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "vector": [round(x, 5) for x in vec]})
            have.add(cid)
            added.append(cid)
            close = "、".join(f"{other} {score:.2f}" for score, other in near) or "（还没有别的角色）"
            print(f"登记 {name} 第{ep}集 {start:.2f}–{end:.2f}（{end - start:.2f} 秒）。和已登记各角色的相似度：{close}")
            if near and name in cents and near[0][1] != name:
                print(f"   这一段更像 {near[0][1]}（{near[0][0]:.2f}），不像 {name} 已有的参考声"
                      f"（{dict((o, s) for s, o in near)[name]:.2f}）")


def refs_command(root, remove, as_json, min_ref):
    if remove:
        name, _, cid = remove.partition("/")
        check_name(name)
        data_dir = safe_dir(root, DATA)
        with Lock(data_dir):
            refs = load_refs(root)
            clips = refs["characters"].get(name) or []
            gone = [c for c in clips if not cid or c["id"] == cid]
            if not gone:
                raise InputError(f"没有这段参考声：{remove}")
            clip_dir = os.path.join(data_dir, "参考声", name)
            for c in gone:
                path = os.path.join(clip_dir, c["id"] + ".wav")
                if os.path.lexists(path) and not os.path.islink(path) and os.path.isfile(path):
                    os.unlink(path)
            keep = [c for c in clips if c not in gone]
            if keep:
                refs["characters"][name] = keep
            else:
                del refs["characters"][name]
                if os.path.isdir(clip_dir) and not os.path.islink(clip_dir) and not os.listdir(clip_dir):
                    os.rmdir(clip_dir)
            save_refs(root, refs)
        print(f"删了 {name} 的 {len(gone)} 段参考声" + (f"，还剩 {len(keep)} 段" if keep else "，这个角色已没有参考声"))
    refs = load_refs(root)
    summary = ref_summary(refs, min_ref)
    pairs = pair_similarity(centroids(refs))
    if as_json:
        clips = {n: [{k: v for k, v in c.items() if k != "vector"} for c in cs] for n, cs in refs["characters"].items()}
        print(json.dumps({"model": MODEL_NAME, "min_ref_seconds": min_ref, "characters": summary, "clips": clips,
                          "similarity": [{"a": a, "b": b, "score": s} for s, a, b in pairs]}, ensure_ascii=False, indent=1))
        return 0 if summary else 2
    if not summary:
        print("这部剧还没有登记参考声")
        return 2
    print(f"参考声（CAM++）：{len(summary)} 个角色；不到 {min_ref:g} 秒的标「参考声不足」")
    for name, s in summary.items():
        print(f"{name}：{s['seconds']:.2f} 秒，{s['clips']} 段，第{'、'.join(map(str, s['episodes']))}集" + ("　参考声不足" if s["insufficient"] else ""))
        for c in refs["characters"][name]:
            print(f"   {c['id']}　{c['seconds']:.2f} 秒" + (f"　{c['note']}" if c.get("note") else ""))
    if pairs:
        print("角色之间参考声的相似度（越高越难分开）：" + "；".join(f"{a}–{b} {s:.2f}" for s, a, b in pairs[:12]))
    return 0


def flag_lines(lines, summary, o):
    groups = defaultdict(Counter)
    for r in lines:
        if r.get("top1") and r["seconds"] >= o.short and r["asr_speaker"] is not None:
            groups[r["asr_speaker"]][r["top1"]] += 1
    major = {}
    for g, c in groups.items():
        top = c.most_common()
        major[g] = top[0][0] if len(top) == 1 or top[0][1] > top[1][1] else None
    for r in lines:
        f = []
        if r["seconds"] < o.short:
            f.append("short")
        if r.get("top1"):
            if r["gap"] is not None and r["gap"] < o.close_call:
                f.append("close_call")
            if r["top1_score"] < o.no_match:
                f.append("no_match")
            g = r["asr_speaker"]
            if g in groups and len(groups[g]) > 1 and (major[g] is None or r["top1"] != major[g]):
                f.append("group_mixed")
            if summary.get(r["top1"], {}).get("insufficient"):
                f.append("ref_insufficient")
        r["flags"] = f
    return {g: {"sentences": sum(c.values()), "first": dict(c.most_common()), "majority": major[g]}
            for g, c in sorted(groups.items(), key=lambda kv: kv[0])}


def match(root, ep, o, as_json):
    refs = load_refs(root)
    summary = ref_summary(refs, o.min_ref)
    cents = centroids(refs)
    apath = asr_file(root, ep)
    if not apath:
        raise InputError(f"第{ep}集没有 ASR 原稿（transcript/raw/{ep:04d}-v*.json）")
    segs = asr_segments(apath)
    if not segs:
        raise InputError(f"{apath} 里没有带时间的句子")
    spath = os.path.join(root, "episodes", f"第{ep}集.md")
    aligned = align(segs, script_lines(spath)) if os.path.isfile(spath) else None
    engine = samples = None
    if cents:
        video = video_path(root, ep)
        engine = make_engine()
        samples = engine.audio(video)
    names = sorted(cents)
    lines = []
    for i, s in enumerate(segs):
        row = {"n": i + 1, "start": round(s["start"], 2), "end": round(s["end"], 2), "seconds": round(s["end"] - s["start"], 2),
               "asr_speaker": s["speaker_id"], "text": s["text"], "top1": None, "top1_score": None, "top2": None,
               "top2_score": None, "gap": None, "scores": {}}
        if aligned:
            row["script_speaker"], row["script_tag"], row["script_match"] = aligned[i]
        vec = engine.embed(samples, s["start"], s["end"]) if engine else None
        if vec:
            ranked = sorted(((round(dot(vec, cents[n]), 4), n) for n in names), key=lambda x: (-x[0], x[1]))
            row["top1_score"], row["top1"] = ranked[0]
            if len(ranked) > 1:
                row["top2_score"], row["top2"] = ranked[1]
                row["gap"] = round(ranked[0][0] - ranked[1][0], 4)
            row["scores"] = {n: score for score, n in ranked}
        lines.append(row)
    groups = flag_lines(lines, summary, o)
    speakers = sorted({r.get("script_speaker") for r in lines if r.get("script_speaker")})
    unref = [n for n in speakers if n not in cents]
    scored = [r for r in lines if r["top1"]]
    counts = {"sentences": len(lines), "scored": len(scored)}
    for f in ("short", "close_call", "no_match", "group_mixed", "ref_insufficient"):
        counts[f] = sum(f in r["flags"] for r in lines)
    both = [r for r in scored if r.get("script_speaker")]
    if aligned:
        counts["script_compared"] = len(both)
        counts["script_agrees"] = sum(r["top1"] == r["script_speaker"] for r in both)
    result = {
        "drama": os.path.basename(root), "episode": ep,
        "created": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "tool": "voiceprint_match.py", "model": MODEL_NAME, "model_sha256": MODEL_SHA256,
        "thresholds": {"short_seconds": o.short, "close_call_gap": o.close_call, "no_match_score": o.no_match,
                       "min_ref_seconds": o.min_ref},
        "asr_file": os.path.relpath(apath, root), "script_file": os.path.relpath(spath, root) if aligned else None,
        "references": summary, "reference_clips": {n: [c["id"] for c in cs] for n, cs in refs["characters"].items()},
        "script_speakers_without_reference": unref, "asr_groups": groups, "counts": counts, "lines": lines,
    }
    saved = None
    if scored:
        out_dir = safe_dir(root, DATA, "比对")
        stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        name, k = f"第{ep}集-{stamp}.json", 1
        while os.path.lexists(os.path.join(out_dir, name)):
            k += 1
            name = f"第{ep}集-{stamp}-{k}.json"
        write_file(out_dir, name, (json.dumps(result, ensure_ascii=False, indent=1) + "\n").encode("utf-8"))
        saved = os.path.join(DATA, "比对", name)
        result["saved"] = saved
    if as_json:
        print(json.dumps(result, ensure_ascii=False, indent=1))
    else:
        print_match(result, o)
    return 0 if scored else 2


def print_match(r, o):
    ep = r["episode"]
    print(f"第{ep}集 声纹比对（CAM++）：{r['counts']['sentences']} 句，能比 {r['counts']['scored']} 句。"
          f"标记线：短 <{o.short:g} 秒，分差 <{o.close_call:g}，第一名分 <{o.no_match:g}，参考声 <{o.min_ref:g} 秒")
    if r["references"]:
        print("参考声：" + "；".join(f"{n} {s['seconds']:.2f} 秒/{s['clips']} 段" + ("（参考声不足）" if s["insufficient"] else "")
                                  for n, s in r["references"].items()))
    else:
        print("还没有参考声：先挑画面能确定是谁在说的句子，用 enrol 登记。下面先列出这一集的句子。")
    for x in r["lines"]:
        head = f"#{x['n']} {x['start']:.2f}–{x['end']:.2f} {x['seconds']:.2f}秒 编号{x['asr_speaker'] if x['asr_speaker'] is not None else '—'}"
        if x["top1"]:
            voice = f"{x['top1']} {x['top1_score']:.2f}"
            if x["top2"]:
                voice += f" · {x['top2']} {x['top2_score']:.2f} · 差 {x['gap']:.2f}"
        else:
            voice = "（没比：太短或没有参考声）"
        script = ""
        if "script_speaker" in x:
            who = x["script_speaker"] or {"mixed": "跨两人", "unaligned": "没对上"}[x["script_match"]]
            tag = f"（{x['script_tag']}）" if x.get("script_tag") else ""
            mark = " ≠" if x["top1"] and x["script_speaker"] and x["top1"] != x["script_speaker"] else ""
            script = f" ｜ 稿：{who}{tag}{mark}"
        flags = f" ｜ 标记：{','.join(x['flags'])}" if x["flags"] else ""
        print(f"{head} ｜ {voice}{script}{flags} ｜ 「{x['text']}」")
    if r["asr_groups"]:
        print("ASR 编号里各角色排第一的句数（只算 ≥{:g} 秒的句子）：".format(o.short) + "；".join(
            f"编号{g} → " + "、".join(f"{n} {k}" for n, k in v["first"].items()) + ("（打平）" if v["majority"] is None else "")
            for g, v in r["asr_groups"].items()))
    c = r["counts"]
    tail = f"标记：short {c['short']}、close_call {c['close_call']}、no_match {c['no_match']}、group_mixed {c['group_mixed']}、ref_insufficient {c['ref_insufficient']}"
    if "script_compared" in c:
        tail += f"；和稿里说话人一致 {c['script_agrees']}/{c['script_compared']}"
    print(tail)
    if r["script_speakers_without_reference"]:
        print("稿里有台词、还没登记参考声的：" + "、".join(r["script_speakers_without_reference"]))
    if r.get("saved"):
        print(f"结果存在 {r['saved']}")


def main(argv=None):
    ap = argparse.ArgumentParser(description="声纹比对：每句 ASR 像哪个角色的参考声")
    sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("enrol", help="登记参考声：集号:起-止（秒）")
    e.add_argument("drama")
    e.add_argument("character")
    e.add_argument("clips", nargs="+")
    e.add_argument("--note", default="")
    r = sub.add_parser("refs", help="列出参考声，或删掉一段")
    r.add_argument("drama")
    r.add_argument("--remove")
    r.add_argument("--json", action="store_true")
    r.add_argument("--min-ref", type=float, default=MIN_REF)
    m = sub.add_parser("match", help="比一集")
    m.add_argument("drama")
    m.add_argument("episode", type=int)
    m.add_argument("--json", action="store_true")
    m.add_argument("--short", type=float, default=1.5)
    m.add_argument("--close-call", type=float, default=0.10)
    m.add_argument("--no-match", type=float, default=0.35)
    m.add_argument("--min-ref", type=float, default=MIN_REF)
    a = ap.parse_args(argv)
    try:
        root = drama_root(a.drama)
        if a.cmd == "enrol":
            return enrol(root, a.character, a.clips, a.note)
        if a.cmd == "refs":
            return refs_command(root, a.remove, a.json, a.min_ref)
        return match(root, a.episode, a, a.json)
    except InputError as exc:
        print(exc, file=sys.stderr)
        return 2
    except EnvError as exc:
        print(exc, file=sys.stderr)
        return 3


if __name__ == "__main__":
    sys.exit(main())
