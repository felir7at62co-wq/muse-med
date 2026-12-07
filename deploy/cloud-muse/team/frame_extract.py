#!/usr/bin/env python3
"""Frame extraction and frame-against-source check for a transcribed drama (feedback 71095624).

  python3 frame_extract.py extract <drama workspace> <episode> (--every SECONDS | --times 12.5,20) [--width 240] [--repair]
  python3 frame_extract.py verify  <drama workspace> <episode> [--sample 12] [--tolerance 0.8] [--json]

Both need the source video `原片/<NNNN>.mp4`. After an episode is filed the source video moves to TOS, so these run before an
episode is handed back (restore the video with media_restore.py when a filed episode must be reworked).

extract is for new episodes and for rework, never for episodes already handed in. It cuts every frame from the source video at
its own time (`-ss` before `-i`, one frame per call, no fps base frames), scales it to --width pixels wide, and names the file by
its real time: `f0012.50.jpg` is 12.50 s (the frame time is the file name's). Next to the frames it writes
`frames/第N集-抽帧日志.tsv`: time, file, subtitle-band score, and whether the band holds text (有 at 100 or more, 弱 from 60,
无 below; the same measure as subtitle_band_check.py). It never overwrites a file. When the episode already has a frame folder
with pictures (in any of the folders frames/<NNNN>, frames/第N集 or frames/N) it stops unless --repair is given; --repair writes into `frames/第N集-返修抽帧/` and `…-抽帧日志-返修.tsv`
and leaves the old frames and log as they are.

verify checks frames on disk against the source video without pairing a frame with a record row: a record's frame number is
often a plain row number (a drama that mixes sweep frames F0001 and cut frames c001 sorts them by time), so row N is not file N.
Instead it takes at most --sample frame pictures of the episode that have the video's width-to-height ratio (subtitle-band crops, contact sheets and pages in the frame folder are left out; the same pictures each run), finds each one in the source video (the
whole video is decoded once at two frames a second, 64-pixel grey copies, and the picture is compared with every moment), and
then looks in the record for a row whose time is within --tolerance seconds of that moment (a still shot looks alike at many moments, so any moment about as close a match as the best one counts). A picture whose moment has no row
close by is listed with the nearest recorded time; whether the record or the picture is wrong is for a person to see. A picture that
is not found in the video at all (a dissolve between two shots, a crop) is counted but is not a problem by itself; when most of the
sampled pictures are not found the report says the pictures may not be this episode's. It also lists pictures whose subtitle
band holds text in the source at that moment while the picture's does not (or the other way round); when the two disagree it looks frame by frame (0.04 s) around the moment first, because a picture on the first or last frame of a subtitle sits one frame off the 0.5 s step and is not an error. It only reads: no frame and no
record is changed, and it never proposes a time to write into a record.

Exit code: 0 every checked frame matches, 1 something does not match, 2 nothing could be checked (no video, no record, no frame).
"""
import argparse
import json
import os
import random
import shutil
import struct
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import subtitle_band_check as band  # noqa: E402

BAND = (0.55, 0.9)
FOUND = 20.0
SAME_PICTURE = 1.5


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


def video_size(mp4):
    out = subprocess.run([ffprobe_path(), "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", mp4], capture_output=True, text=True).stdout.strip()
    try:
        w, h = out.split(",")[:2]
        return int(w), int(h)
    except ValueError:
        return None


def jpeg_size(path):
    """(width, height) of a JPEG from its header, or None."""
    try:
        with open(path, "rb") as handle:
            data = handle.read(65536)
    except OSError:
        return None
    if data[:2] != b"\xff\xd8":
        return None
    i = 2
    while i + 9 < len(data):
        if data[i] != 0xFF or data[i + 1] in (0x00, 0xFF):
            i += 1
            continue
        marker = data[i + 1]
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            height, width = struct.unpack(">HH", data[i + 5:i + 9])
            return width, height
        if marker == 0x01 or 0xD0 <= marker <= 0xD8:
            i += 2
            continue
        i += 2 + struct.unpack(">H", data[i + 2:i + 4])[0]
    return None


def same_shape(path, size, slack=0.03):
    """True when the picture has the video's width-to-height ratio (subtitle-band crops, contact sheets and pages do not)."""
    got = jpeg_size(path)
    if not got or not size:
        return True
    return abs(got[0] / got[1] - size[0] / size[1]) <= slack * size[0] / size[1]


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


def refine(a, mp4, moment, grab=None, span=0.5, step=0.04):
    """The moment within `span` seconds of `moment` (frame by frame at `step`) whose video frame looks most like the picture `a`."""
    grab = grab or (lambda t: thumb(mp4, t))
    best = (None, moment)
    for k in range(-round(span / step), round(span / step) + 1):
        t = max(moment + k * step, 0)
        m = mad(a, grab(t))
        if m is not None and (best[0] is None or m < best[0]):
            best = (m, t)
    return best[1]


def band_differs(frame_score, scores):
    """True when the picture's subtitle band holds text and none of the source frames in `scores` does, or the other way round."""
    scores = [x for x in scores if x is not None]
    if frame_score is None or not scores:
        return False
    if frame_score >= 100:
        return all(x < 60 for x in scores)
    if frame_score < 60:
        return all(x >= 100 for x in scores)
    return False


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


def pick(items, n, key):
    rnd = random.Random(key)
    items = sorted(items)
    rnd.shuffle(items)
    return sorted(items[:n])


def video_thumbs(mp4, size, width=64):
    """[(time, grey bytes)] of the whole video every half second, decoded once; `size` is the byte size of one thumb."""
    cmd = [band.ffmpeg_path(), "-v", "error", "-threads", "1", "-i", mp4, "-vf", f"fps=2,scale={width}:-2", "-f", "rawvideo", "-pix_fmt", "gray", "-"]
    data = subprocess.run(cmd, capture_output=True).stdout
    return [(k * 0.5, data[k * size:(k + 1) * size]) for k in range(len(data) // size)] if size else []


def verify(root, ep, sample, found_limit, tolerance, as_json):
    mp4 = video_path(root, ep)
    record = os.path.join(root, "frames", f"第{ep}集-逐帧记录.md")
    if not os.path.exists(mp4) or not os.path.exists(record):
        print(f"第{ep}集：{'原片不在' if not os.path.exists(mp4) else '没有逐帧记录'}，没法比", file=sys.stderr)
        return 2
    rows, _ = band.read_record(record)
    times = sorted({r["time"] for r in rows if r["time"] is not None})
    paths = sorted(set(band.frame_index(root, ep).values()))
    if not times or not paths:
        print(f"第{ep}集：{'记录里没有带时刻的行' if not times else '没有这一集的帧图'}，没法比", file=sys.stderr)
        return 2
    shape = video_size(mp4)
    paths = [path for path in paths if same_shape(path, shape)]
    if not paths:
        print(f"第{ep}集：帧文件夹里没有和原片同样画幅的帧图，没法比", file=sys.stderr)
        return 2
    chosen = pick(paths, sample, f"{os.path.basename(os.path.normpath(root))}-{ep}")
    pictures = [(path, thumb(path)) for path in chosen]
    pictures = [(path, data) for path, data in pictures if data]
    if not pictures:
        print(f"第{ep}集：帧图读不出画面，没法比", file=sys.stderr)
        return 2
    size = len(pictures[0][1])
    video = video_thumbs(mp4, size)
    if not video:
        print(f"第{ep}集：原片解不出画面，没法比", file=sys.stderr)
        return 2
    results, lost = [], len(chosen) - len(pictures)
    for path, a in pictures:
        scored = [(mad(a, candidate), moment) for moment, candidate in video]
        scored = [(m, moment) for m, moment in scored if m is not None]
        if not scored or min(scored)[0] > found_limit:
            lost += 1
            continue
        best = min(scored)
        # a still shot looks the same at many moments: any moment about as close as the best one may be this picture's own
        near = [moment for m, moment in scored if m <= min(found_limit, best[0] + SAME_PICTURE)]
        moment = min(near, key=lambda c: min(abs(c - t) for t in times))
        nearest = min(times, key=lambda t: abs(t - moment))
        item = {"frame": os.path.basename(path), "moment": moment, "diff": round(best[0], 1), "nearest_row_time": nearest, "problem": []}
        if abs(nearest - moment) > tolerance:
            item["problem"].append(f"记录里没有 {moment:.1f} 秒附近的行，最近的记录时刻是 {nearest:.2f} 秒")
        sf = band_score(path)
        sv = band_score(mp4, moment)
        if band_differs(sf, [sv]):
            # the 0.5 s steps can land a few frames from the picture, and a subtitle appears or goes within that gap: look frame by frame
            moment = refine(a, mp4, moment)
            item["moment"] = moment
            near = [band_score(mp4, max(moment + d, 0)) for d in (-0.04, 0.0, 0.04)]
            if band_differs(sf, near):
                item["problem"].append("原片这一刻字幕带里有字，帧图里没有" if sf < 60 else "帧图字幕带里有字，原片这一刻没有")
        results.append(item)
    bad = [x for x in results if x["problem"]]
    mostly_lost = lost * 2 > len(chosen)
    out = {"episode": ep, "sampled": len(chosen), "found_in_video": len(results), "not_found": lost, "problems": len(bad), "results": results}
    if as_json:
        print(json.dumps(out, ensure_ascii=False, indent=1))
    else:
        print(f"第{ep}集 帧图对原片：抽查 {len(chosen)} 张，原片里找到 {len(results)} 张（没找到 {lost} 张，多半是转场叠化或被裁），有问题 {len(bad)} 张")
        if mostly_lost:
            print("  抽到的帧图一半以上在原片里找不到：这些帧图可能不是这一集的，或原片不对，请人看。")
        for x in bad:
            print(f"  {x['frame']}（原片 {x['moment']:.1f} 秒）：" + "；".join(x["problem"]))
        if bad or mostly_lost:
            print("这里只列出来，不自动改记录：先看那张帧图和记录里最近的那一行，确认是记录错了才改；字幕带和找不到的原样留给人核。")
    return 1 if bad or mostly_lost else 0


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
    v.add_argument("--found", type=float, default=FOUND, help="largest mean difference that still counts as the same picture")
    v.add_argument("--tolerance", type=float, default=0.8, help="seconds a recorded time may be away from the picture's moment")
    v.add_argument("--json", action="store_true")
    a = ap.parse_args()
    root = os.path.abspath(a.drama)
    if a.cmd == "extract":
        times = [float(x) for x in a.times.split(",") if x.strip()] if a.times else None
        return extract(root, a.episode, times, a.every, a.width, a.repair)
    return verify(root, a.episode, a.sample, a.found, a.tolerance, a.json)


if __name__ == "__main__":
    sys.exit(main())
