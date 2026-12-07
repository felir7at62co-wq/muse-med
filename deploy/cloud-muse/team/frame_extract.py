#!/usr/bin/env python3
"""Frame extraction and frame-against-source check for a transcribed drama (feedback 71095624).

  python3 frame_extract.py extract <drama workspace> <episode> (--every SECONDS | --times 12.5,20) [--width 240] [--repair]
  python3 frame_extract.py verify  <drama workspace> <episode> [--sample 12] [--search 5] [--threshold 14] [--json]

Both need the source video `原片/<NNNN>.mp4`. After an episode is filed the source video moves to TOS, so these run before an
episode is handed back (restore the video with media_restore.py when a filed episode must be reworked).

extract is for new episodes and for rework, never for episodes already handed in. It cuts every frame from the source video at
its own time (`-ss` before `-i`, one frame per call, no fps base frames), scales it to --width pixels wide, and names the file by
its real time: `f0012.50.jpg` is 12.50 s (the frame time is the file name's). Next to the frames it writes
`frames/第N集-抽帧日志.tsv`: time, file, subtitle-band score, and whether the band holds text (有 at 100 or more, 弱 from 60,
无 below; the same measure as subtitle_band_check.py). It never overwrites a file. When the episode already has a frame folder
with pictures (in any of the folders frames/<NNNN>, frames/第N集 or frames/N) it stops unless --repair is given; --repair writes into `frames/第N集-返修抽帧/` and `…-抽帧日志-返修.tsv`
and leaves the old frames and log as they are.

verify compares frames on disk with the source video at the time the frame record gives for each of them, for at most --sample
frames of the episode (the same frames each run). A frame is told apart from the video frame by the mean absolute difference of
64-pixel grey copies; a frame that differs by more than --threshold is searched in the video within --search seconds either
side, in half-second steps: when a moment matches, the report says which time the record should have; when none does, it says
the frame does not match (another episode's video, a cropped page, or a time that is far off). It also lists frames where the
source has subtitle text in the band and the picture does not (or the other way round). It only reads: no frame and no record is
changed. What the record says is checked against the picture, and a conflict between the record and the picture is decided by
the source video at the same moment.

Exit code: 0 every checked frame matches, 1 something does not match, 2 nothing could be checked (no video, no record, no frame).
"""
import argparse
import json
import os
import random
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import subtitle_band_check as band  # noqa: E402

BAND = (0.55, 0.9)
FOUND = 20.0


def video_path(root, ep):
    return os.path.join(root, "原片", f"{ep:04d}.mp4")


def ffprobe_path():
    ffmpeg = band.ffmpeg_path()
    beside = os.path.join(os.path.dirname(ffmpeg), "ffprobe") if os.path.dirname(ffmpeg) else ""
    return beside if beside and os.path.exists(beside) else (shutil.which("ffprobe") or "ffprobe")


def duration(mp4):
    out = subprocess.run([ffprobe_path(), "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", mp4], capture_output=True, text=True).stdout.strip()
    try:
        return float(out)
    except ValueError:
        return 0.0


def thumb(source, at=None, width=64):
    """Grey bytes of a picture or of the video frame at `at` seconds, `width` pixels wide."""
    cmd = [band.ffmpeg_path(), "-v", "error", "-threads", "1"]
    if at is not None:
        cmd += ["-ss", f"{max(at, 0):.3f}"]
    cmd += ["-i", source]
    if at is not None:
        cmd += ["-frames:v", "1"]
    cmd += ["-vf", f"scale={width}:-2", "-f", "rawvideo", "-pix_fmt", "gray", "-"]
    return subprocess.run(cmd, capture_output=True).stdout


def window_thumbs(mp4, start, seconds, size, width=64):
    """[(time, grey bytes)] of the video frames every half second from `start` for `seconds`, cut in one decode; `size` is the byte size of one thumb."""
    start = max(start, 0)
    cmd = [band.ffmpeg_path(), "-v", "error", "-threads", "1", "-ss", f"{start:.3f}", "-t", f"{seconds:.3f}", "-i", mp4,
           "-vf", f"fps=2,scale={width}:-2", "-f", "rawvideo", "-pix_fmt", "gray", "-"]
    data = subprocess.run(cmd, capture_output=True).stdout
    return [(start + k * 0.5, data[k * size:(k + 1) * size]) for k in range(len(data) // size)] if size else []


def mad(a, b):
    """Mean absolute difference of two grey pictures of the same size, or None."""
    if not a or not b or len(a) != len(b):
        return None
    return sum(abs(x - y) for x, y in zip(a, b)) / len(a)


def band_score(source, at=None):
    data, height = band.grey(source, at)
    if height < 40:
        return None
    return band.best_window(band.edge_rows(data, height), *BAND)[0]


def flag(score):
    return "有" if score >= 100 else "弱" if score >= 60 else "无"


def cut(mp4, at, dest, width):
    """Writes the video frame at `at` seconds as a JPEG `width` pixels wide; True when the file exists afterwards."""
    cmd = [band.ffmpeg_path(), "-v", "error", "-y", "-threads", "1", "-ss", f"{at:.3f}", "-i", mp4, "-frames:v", "1", "-vf", f"scale={width}:-2", "-q:v", "6", dest]
    subprocess.run(cmd, capture_output=True)
    return os.path.exists(dest) and os.path.getsize(dest) > 0


def extract(root, ep, times, every, width, repair):
    mp4 = video_path(root, ep)
    if not os.path.exists(mp4):
        print(f"原片不在：{mp4}（入库后已搬去 TOS；要返修先用 media_restore.py 取回）", file=sys.stderr)
        return 2
    folder = os.path.join(root, "frames", f"第{ep}集")
    log = os.path.join(root, "frames", f"第{ep}集-抽帧日志.tsv")
    held = band.frame_index(root, ep)
    if held and not repair:
        where = os.path.dirname(next(iter(held.values())))
        print(f"{where} 里已经有这一集的帧图（{len(held)} 张）：这个脚本只用在新集和返修上，不动已经有的帧。返修请加 --repair（写进 第{ep}集-返修抽帧/，旧帧和旧日志不动）。", file=sys.stderr)
        return 2
    if repair:
        folder = os.path.join(root, "frames", f"第{ep}集-返修抽帧")
        log = os.path.join(root, "frames", f"第{ep}集-抽帧日志-返修.tsv")
    length = duration(mp4)
    if times is None:
        times = []
        t = min(0.5, every / 2)
        while length <= 0 or t < length - 0.05:
            times.append(round(t, 2))
            t += every
            if length <= 0 and len(times) > 400:
                break
    os.makedirs(folder, exist_ok=True)
    rows, skipped, failed = [], 0, 0
    for t in times:
        name = f"f{t:07.2f}.jpg"
        dest = os.path.join(folder, name)
        if os.path.exists(dest):
            skipped += 1
            continue
        if not cut(mp4, t, dest, width):
            failed += 1
            continue
        score = band_score(dest)
        rows.append((t, name, "" if score is None else score, "" if score is None else flag(score)))
    if os.path.exists(log):
        print(f"{log} 已经有了，不覆盖；这次的日志写成 {log}.new", file=sys.stderr)
        log += ".new"
    with open(log, "w", encoding="utf-8") as handle:
        handle.write("时刻（秒）\t文件\t字幕带得分\t含字幕带\n")
        for t, name, score, f in rows:
            handle.write(f"{t:.2f}\t{name}\t{score}\t{f}\n")
    with_text = sum(1 for r in rows if r[3] == "有")
    print(f"第{ep}集：取了 {len(rows)} 帧到 {folder}（已有同名跳过 {skipped}，取不出 {failed}）；字幕带「有」{with_text} 帧、「弱」{sum(1 for r in rows if r[3] == '弱')} 帧；日志 {log}")
    return 0 if rows or skipped else 2


def pick(rows, n, key):
    rnd = random.Random(key)
    rows = list(rows)
    rnd.shuffle(rows)
    return sorted(rows[:n], key=lambda r: (r["time"], r["line"]))


def verify(root, ep, sample, search, threshold, as_json):
    mp4 = video_path(root, ep)
    record = os.path.join(root, "frames", f"第{ep}集-逐帧记录.md")
    if not os.path.exists(mp4) or not os.path.exists(record):
        print(f"第{ep}集：{'原片不在' if not os.path.exists(mp4) else '没有逐帧记录'}，没法比", file=sys.stderr)
        return 2
    rows, _ = band.read_record(record)
    index = band.frame_index(root, ep)
    usable = []
    for r in rows:
        if r["time"] is None:
            continue
        path = band.locate(root, ep, r, index)
        if path:
            usable.append({**r, "path": path})
    shared = {}
    for r in usable:
        shared[r["path"]] = shared.get(r["path"], 0) + 1
    usable = [r for r in usable if shared[r["path"]] == 1]
    if not usable:
        print(f"第{ep}集：记录里没有能对上帧图又带时刻的行，没法比", file=sys.stderr)
        return 2
    chosen = pick(usable, sample, f"{os.path.basename(os.path.normpath(root))}-{ep}")
    results = []
    for r in chosen:
        t = r["time"]
        a = thumb(r["path"])
        d0 = mad(a, thumb(mp4, t))
        item = {"line": r["line"], "frame": os.path.basename(r["path"]), "time": t, "diff": None if d0 is None else round(d0, 1), "verdict": "一致"}
        best_time = t
        if d0 is None:
            item["verdict"] = "读不出"
        elif d0 > threshold:
            best = (d0, t)
            for moment, candidate in window_thumbs(mp4, t - search, 2 * search + 0.5, len(a)):
                m = mad(a, candidate)
                if m is not None and m < best[0]:
                    best = (m, moment)
            if best[0] <= FOUND and best[1] != t:
                item["verdict"] = f"时刻不对：应为 {best[1]:.2f} 秒（记录写 {t:.2f} 秒，差 {best[1] - t:+.1f} 秒，差值 {best[0]:.1f}）"
                best_time = best[1]
            else:
                item["verdict"] = f"对不上：±{search:g} 秒内找不到和这张帧图一样的画面（可能不是这集原片、被裁过，或时刻差得更远）"
        sf = band_score(r["path"])
        sv = band_score(mp4, best_time)
        if sf is not None and sv is not None:
            if sv >= 100 and sf < 60:
                item["band"] = "原片这一刻字幕带里有字，帧图里没有"
            elif sf >= 100 and sv < 60:
                item["band"] = "帧图字幕带里有字，原片这一刻没有"
        results.append(item)
    bad = [x for x in results if x["verdict"] != "一致" or x.get("band")]
    out = {"episode": ep, "checked": len(results), "usable": len(usable), "problems": len(bad), "results": results}
    if as_json:
        print(json.dumps(out, ensure_ascii=False, indent=1))
    else:
        print(f"第{ep}集 帧图对同刻原片：抽查 {len(results)} 帧（共 {len(usable)} 帧可比），有问题 {len(bad)} 帧")
        for x in bad:
            print(f"  记录第 {x['line']} 行 {x['frame']}（记 {x['time']:.2f} 秒）：{x['verdict']}" + (f"；{x['band']}" if x.get("band") else ""))
        if bad:
            print("改记录只按上面给的真实时刻；正文跟着改的，先看过那一帧再改；「对不上」的原样留给人核，不要猜。")
    return 1 if bad else 0


def main():
    ap = argparse.ArgumentParser(description="按时刻从原片取帧、核对帧图和同刻原片")
    sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("extract")
    e.add_argument("drama")
    e.add_argument("episode", type=int)
    g = e.add_mutually_exclusive_group(required=True)
    g.add_argument("--every", type=float)
    g.add_argument("--times")
    e.add_argument("--width", type=int, default=240)
    e.add_argument("--repair", action="store_true")
    v = sub.add_parser("verify")
    v.add_argument("drama")
    v.add_argument("episode", type=int)
    v.add_argument("--sample", type=int, default=12)
    v.add_argument("--search", type=float, default=5.0)
    v.add_argument("--threshold", type=float, default=14.0)
    v.add_argument("--json", action="store_true")
    a = ap.parse_args()
    root = os.path.abspath(a.drama)
    if a.cmd == "extract":
        times = [float(x) for x in a.times.split(",") if x.strip()] if a.times else None
        return extract(root, a.episode, times, a.every, a.width, a.repair)
    return verify(root, a.episode, a.sample, a.search, a.threshold, a.json)


if __name__ == "__main__":
    sys.exit(main())
