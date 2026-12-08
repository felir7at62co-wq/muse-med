#!/usr/bin/env python3
"""Subtitle-band self-check for a transcribed episode's frame record (feedback 04a17850), run before the episode is handed back.

A frame record row that says there is no burned-in subtitle is looked up in its picture: the picture's subtitle band is read
for the strong horizontal edges text leaves (light letters with a dark outline). A row that says "none" while the band has
text is listed as suspected. It only reads files (frame pictures, the record, the source video when a picture is gone) and
never edits a record; the person or agent who wrote the record opens each listed frame and either writes the subtitle into
the row or confirms there is none in `qa/第N集-字幕带复看.md` (one line per frame: 帧名 and 「确认无字幕」, with the reason).

  python3 subtitle_band_check.py <drama workspace> <episode> [<episode> ...]
  python3 subtitle_band_check.py <drama workspace> --all
  options: --threshold 100  --weak 60  --json  --times  --max-list 40  --no-save

The first line says how many entries this run lists and how many there are in all; the last lines before the verdict always carry
the exact totals (episodes, rows, suspected, weak, not checkable, time gaps), however the list is cut. The complete list is saved
to `<drama workspace>/work/证据-subtitle_band_check-<YYYYMMDD>.txt` unless --no-save is given.

Which rows say "none": the subtitle column (any column whose header has 字幕) holds an empty mark (— - 无 无字幕 or empty);
a record without a subtitle column counts a row when a remark column says 无字幕 / 无烧录字幕. Other rows are not checked.

Where the band is: for every drama the position is learned from rows that do record subtitle text (median of the strongest
band), within 10% of the picture height either side; without enough such rows the default is 62%-82% of the height.
Score: the number of strong horizontal edges (neighbouring pixels differing by more than 90 of 255) in the strongest 14-row
window of a 240-pixel-wide grey copy. On a drama measured at 12-07 (portrait, 1,769 rows saying none) 59 rows scored 100 or
more, and four of the six highest were opened and all had clear subtitles. A frame that says "subtitle" scores below 100
about one time in seven, so a miss is possible; the check finds wrong "none" rows, it does not prove there are no more.

If more than half of a drama's "none" rows score above the threshold the band holds fixed text (a watermark): rows are then
only listed as weak and the run says so. A picture shared by three or more rows is a contact sheet and its rows are not checked.
A picture that is no longer on disk (moved to TOS after filing) is cut again from `原片/<NNNN>.mp4` at the row's time when the
source video is there; otherwise the row is counted as not checkable, never as passed.

--times also compares the time a row records with the time in the picture's name (`f0000.50.jpg` is 0.50 s) for names that
carry a time; a gap over 0.5 s is listed (feedback b8690662: the frame time is the file name's, not a shot interval's).

Exit code: 0 nothing suspected, 1 something suspected (or a time gap), 2 nothing could be read (no record, no table, no row).
"""
import argparse
import datetime
import hashlib
import json
import os
import random
import re
import shutil
import statistics
import subprocess
import sys

try:
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import tos_note
except ImportError:  # an install without tos_note.py beside it: no archive note
    tos_note = None

WIDTH = 240
EDGE = 90
DEFAULT_BAND = (0.62, 0.82)
NO_SUBTITLE = {"", "无", "—", "-", "–", "无字幕", "（无）", "(无)", "无。", "无字幕。", "没有", "无烧录字幕"}
NO_SUBTITLE_TEXT = re.compile(r"无(?:烧录)?字幕")
REMARK_HEADER = re.compile(r"备注|变化|观察|说明|疑点")
TIME_HEADER = re.compile(r"^(?:时间码|时间点|时间戳|时间|时刻|实际时刻|时码|秒|time(?:code|stamp)?)")
NUMBER_HEADERS = ("帧号", "帧", "序号", "#", "编号")
FRAME_TOKEN = re.compile(r"^[A-Za-z]{0,6}[_\-]?\d{1,6}$")
SEPARATOR = re.compile(r"^\s*\|?[\s:|-]{3,}\|?\s*$")
JPG = re.compile(r"([\w.\-]+\.jpg)", re.I)
CLOCK = re.compile(r"^(?:(\d+):)?(\d{1,2}):(\d{2}(?:\.\d+)?)$")
SECONDS = re.compile(r"^[≈~约]?\s*(\d+(?:\.\d+)?)\s*s?$", re.I)
RANGE = re.compile(r"^[≈~约]?\s*(\d+(?:\.\d+)?)\s*s?\s*[–—~-]\s*[≈~约]?\s*(\d+(?:\.\d+)?)\s*s?$", re.I)
NAMED_TIME = re.compile(r"^[A-Za-z]*0*(\d+\.\d+)\.jpg$")
RECORD = re.compile(r"^第(\d+)集-逐帧记录\.md$")


def parse_time(cell):
    """Seconds from a time cell (a clock, seconds, or a range, whose middle is taken), or None."""
    cell = re.sub(r"[*`]", "", cell).strip()
    m = CLOCK.match(cell)
    if m:
        return int(m.group(1) or 0) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    m = RANGE.match(cell)
    if m:
        return (float(m.group(1)) + float(m.group(2))) / 2
    m = SECONDS.match(cell)
    return float(m.group(1)) if m else None


def clean(cell):
    return re.sub(r"[*`]", "", cell).strip()


def tables(text):
    """Yields (header cells, [(line number, cells)]) for every Markdown table in `text`."""
    lines = text.splitlines()
    i = 0
    while i < len(lines) - 1:
        if lines[i].lstrip().startswith("|") and SEPARATOR.match(lines[i + 1]) and "-" in lines[i + 1]:
            header = [clean(c) for c in lines[i].strip().strip("|").split("|")]
            rows = []
            j = i + 2
            while j < len(lines) and lines[j].lstrip().startswith("|"):
                if not SEPARATOR.match(lines[j]):
                    rows.append((j + 1, [clean(c) for c in lines[j].strip().strip("|").split("|")]))
                j += 1
            yield header, rows
            i = j
        else:
            i += 1


def read_record(path):
    """Rows of one frame record: dicts with line, jpg, number, time, claim ('none', 'has' or None), raw time cell."""
    with open(path, encoding="utf-8", errors="replace") as handle:
        text = handle.read()
    out = []
    kinds = set()
    for header, rows in tables(text):
        sub = next((n for n, h in enumerate(header) if "字幕" in h), None)
        time_col = next((n for n, h in enumerate(header) if TIME_HEADER.match(h)), None)
        number_col = next((header.index(h) for h in NUMBER_HEADERS if h in header), None)
        remark = [n for n, h in enumerate(header) if REMARK_HEADER.search(h)]
        desc_col = next((n for n, h in enumerate(header) if re.search(r"画面|可见内容|内容", h) and "文字" not in h), None)
        for line, cells in rows:
            jpg = next((JPG.search(c).group(1) for c in cells if JPG.search(c)), None)
            number = cells[number_col] if number_col is not None and number_col < len(cells) and FRAME_TOKEN.match(cells[number_col]) else None
            time_cell = cells[time_col] if time_col is not None and time_col < len(cells) else None
            if time_cell is None and len(cells) > 1:
                time_cell = next((c for c in cells[:2] if parse_time(c) is not None), None)
            if jpg is None and number is None and (time_cell is None or parse_time(time_cell) is None):
                continue
            claim = None
            if sub is not None and sub < len(cells):
                claim = "none" if cells[sub] in NO_SUBTITLE else "has"
                kinds.add("column")
            elif any(NO_SUBTITLE_TEXT.search(cells[n]) for n in remark if n < len(cells)) or (
                    sub is None and not remark and cells and NO_SUBTITLE_TEXT.search(cells[-1])):
                claim = "none"
                kinds.add("remark")
            desc = cells[desc_col] if desc_col is not None and desc_col < len(cells) else max(cells, key=len, default="")
            out.append({"line": line, "jpg": jpg, "number": number, "time_cell": time_cell,
                        "time": parse_time(time_cell) if time_cell is not None else None, "claim": claim,
                        "desc": desc, "change": "；".join(cells[n] for n in remark if n < len(cells))})
    return out, kinds


def frame_index(root, ep):
    """Basename -> path of every picture of one episode (its frame folder, any depth)."""
    index = {}
    for name in (f"{ep:04d}", f"第{ep}集", str(ep)):
        folder = os.path.join(root, "frames", name)
        if os.path.isdir(folder):
            for here, _dirs, files in os.walk(folder):
                for f in files:
                    if f.lower().endswith(".jpg"):
                        index.setdefault(f.lower(), os.path.join(here, f))
    return index


TIME_IN_NAME = re.compile(r"_(\d+\.\d+)(?:_|\.)")


def frame_key(name):
    """(letters, number) of a frame picture's name, ignoring case and zero padding: `F00001.jpg`, `f0001.jpg` and
    `f001_0000.00_s.jpg` are all ("f", 1). None for a name without a frame number, and for a name that is a time
    (`f0000.50.jpg` is 0.50 s, not frame 0)."""
    base = os.path.basename(name)
    if NAMED_TIME.match(base):
        return None
    stem = base.rsplit(".", 1)[0] if base.lower().endswith((".jpg", ".jpeg", ".png")) else base
    found = re.match(r"^([A-Za-z]{0,6})[_\-]?0*(\d+)(?=$|[_.\-])", stem)
    return (found.group(1).lower(), int(found.group(2))) if found else None


def pictures_by_number(index):
    """{(letters, number): [(lower name, path), ...]} of the pictures an episode has on disk."""
    out = {}
    for name, path in sorted(index.items()):
        key = frame_key(name)
        if key is not None:
            out.setdefault(key, []).append((name, path))
    return out


def by_number(index, wanted, at=None):
    """The picture of frame `wanted` ((letters, number)) among the episode's pictures, or None: the letters must agree unless
    the record gave only a number; with several the one whose time in its name is nearest `at`, else none (not guessed)."""
    letters, number = wanted
    found = [item for (l, n), items in pictures_by_number(index).items() if n == number and (not letters or l == letters) for item in items]
    if len(found) == 1:
        return found[0][1]
    if found and at is not None:
        timed = [(abs(float(m.group(1)) - at), path) for name, path in found for m in [TIME_IN_NAME.search(name)] if m]
        if timed:
            return min(timed)[1]
    return None


def locate(root, ep, row, index):
    """Path of the row's picture, or None."""
    if row["jpg"]:
        for candidate in (os.path.join(root, row["jpg"]), os.path.join(root, "frames", row["jpg"])):
            if "/" in row["jpg"] and os.path.exists(candidate):
                return candidate
        base = os.path.basename(row["jpg"]).lower()
        if base in index:
            return index[base]
    if row["number"]:
        t = row["number"].lower()
        names = [f"{t}.jpg"]
        if t.isdigit():
            n = int(t)
            names += [f"f{t}.jpg", f"f_{t}.jpg", f"{n:03d}.jpg", f"{n:04d}.jpg", f"f{n:03d}.jpg", f"f{n:04d}.jpg", f"frame-{n:03d}.jpg"]
        for name in names:
            if name in index:
                return index[name]
    # not by the exact name: by the frame number, case and zero padding ignored (the record says f0001.jpg, the disk has
    # F00001.jpg or f001_0000.00_s.jpg)
    for text in (row["jpg"], row["number"] and f"{row['number']}.jpg"):
        key = frame_key(text) if text else None
        if key is not None:
            found = by_number(index, key, row.get("time"))
            if found:
                return found
    return None


def locate_why(index, row):
    """Why `locate` found no picture: "no_pictures" (the episode has none on disk at all) or "name_mismatch" (it has some,
    none of them for this frame)."""
    return "name_mismatch" if index else "no_pictures"


def ffmpeg_path():
    return os.environ.get("DSH_FFMPEG_PATH") or os.environ.get("FFMPEG_PATH") or shutil.which("ffmpeg") or "ffmpeg"


def grey(source, at=None):
    """(bytes, height) of a 240-pixel-wide grey copy of a picture, or of the video frame at `at` seconds."""
    cmd = [ffmpeg_path(), "-v", "error"]
    if at is not None:
        cmd += ["-ss", f"{at:.3f}"]
    cmd += ["-i", source]
    if at is not None:
        cmd += ["-frames:v", "1"]
    cmd += ["-vf", f"scale={WIDTH}:-2", "-f", "rawvideo", "-pix_fmt", "gray", "-"]
    data = subprocess.run(cmd, capture_output=True).stdout
    return data, len(data) // WIDTH


def edge_rows(data, height):
    out = []
    for y in range(height):
        row = data[y * WIDTH:(y + 1) * WIDTH]
        out.append(sum(1 for a, b in zip(row, row[1:]) if a - b > EDGE or b - a > EDGE))
    return out


def window(height):
    return max(8, min(14, round(height * 14 / 428)))


def best_window(rows, lo, hi):
    """(score, top row) of the strongest window of rows between the fractions lo and hi of the height."""
    height = len(rows)
    w = window(height)
    start, stop = int(height * lo), int(height * hi)
    best = (0, start)
    for y in range(start, max(start + 1, stop - w + 1)):
        s = sum(rows[y:y + w])
        if s > best[0]:
            best = (s, y)
    return best


def score_row(root, ep, row, path, band):
    """(score, picture height) of one row from its picture path, or from the source video when the picture is gone; (None, why) when neither is there."""
    if path:
        data, height = grey(path)
    elif row["time"] is not None and os.path.exists(os.path.join(root, "原片", f"{ep:04d}.mp4")):
        data, height = grey(os.path.join(root, "原片", f"{ep:04d}.mp4"), row["time"])
    else:
        gone = tos_note.archived(root, ep) if tos_note else None
        if gone:
            return None, "图不在盘上，原片也没有（" + tos_note.note(gone) + "）"
        return None, "图不在盘上，原片也没有"
    if height < 40:
        return None, "图读不出来"
    return best_window(edge_rows(data, height), band[0], band[1])[0], height


def learn_band(root, records, threshold):
    """Band of this drama from rows that record subtitle text; the default when fewer than five are usable."""
    pool = [(ep, r) for ep, rows in records.items() for r in rows if r["claim"] == "has"]
    seed = int(hashlib.sha256(os.path.basename(os.path.normpath(root)).encode()).hexdigest()[:12], 16)
    random.Random(seed).shuffle(pool)
    centres = []
    indexes = {}
    for ep, r in pool[:60]:
        index = indexes.setdefault(ep, frame_index(root, ep))
        path = locate(root, ep, r, index)
        if not path:
            continue
        data, height = grey(path)
        if height < 40:
            continue
        rows = edge_rows(data, height)
        score, top = best_window(rows, 0.35, 0.95)
        if score >= threshold:
            centres.append((top + window(height) / 2) / height)
        if len(centres) >= 30:
            break
    if len(centres) < 5:
        return DEFAULT_BAND, len(centres)
    c = statistics.median(centres)
    return (max(0.3, c - 0.10), min(0.98, c + 0.10)), len(centres)


def reviewed(root, ep):
    """Picture names and row numbers an earlier review of this episode confirmed as having no subtitle."""
    path = os.path.join(root, "qa", f"第{ep}集-字幕带复看.md")
    names, lines = set(), set()
    if os.path.exists(path):
        with open(path, encoding="utf-8", errors="replace") as handle:
            for line in handle:
                if "确认无字幕" in line:
                    names.update(JPG.findall(line))
                    lines.update(int(n) for n in re.findall(r"行\s*(\d+)", line))
    return names, lines


def check(root, eps, threshold, weak, with_times):
    records, kinds = {}, {}
    for f in sorted(os.listdir(os.path.join(root, "frames"))) if os.path.isdir(os.path.join(root, "frames")) else []:
        m = RECORD.match(f)
        if m:
            records[int(m.group(1))], kinds[int(m.group(1))] = read_record(os.path.join(root, "frames", f))
    wanted = [e for e in (eps or sorted(records))]
    report = {"drama": os.path.basename(os.path.normpath(root)), "threshold": threshold, "weak": weak, "episodes": [], "notes": []}
    if not records:
        report["notes"].append("frames/ 下没有 第N集-逐帧记录.md")
        return report, 2
    band, learned = learn_band(root, records, threshold)
    report["band"] = [round(band[0], 2), round(band[1], 2)]
    report["band_learned_from"] = learned
    fixed = False
    scored_none = []
    per_ep = []
    for ep in wanted:
        entry = {"episode": ep, "checked": 0, "none_rows": 0, "suspected": [], "weak": [], "not_checkable": 0, "sheet_rows": 0, "undeclared": 0, "time_gaps": []}
        rows = records.get(ep)
        if rows is None:
            entry["error"] = "没有这一集的逐帧记录"
            per_ep.append(entry)
            continue
        index = frame_index(root, ep)
        shared = {}
        for r in rows:
            if r["jpg"]:
                shared[r["jpg"]] = shared.get(r["jpg"], 0) + 1
        done_names, done_lines = reviewed(root, ep)
        for r in rows:
            if with_times and r["jpg"] and r["time"] is not None and not (r["time_cell"] and RANGE.match(clean(r["time_cell"]))):
                named = NAMED_TIME.match(os.path.basename(r["jpg"]))
                if named and abs(float(named.group(1)) - r["time"]) > 0.5:
                    entry["time_gaps"].append({"line": r["line"], "frame": r["jpg"], "record_time": r["time"], "name_time": float(named.group(1))})
            if r["claim"] != "none":
                if r["claim"] is None:
                    entry["undeclared"] += 1
                continue
            entry["none_rows"] += 1
            if r["jpg"] and shared.get(r["jpg"], 0) >= 3:
                entry["sheet_rows"] += 1
                continue
            path = locate(root, ep, r, index)
            name = os.path.basename(path) if path else (os.path.basename(r["jpg"]) if r["jpg"] else r["number"])
            if name in done_names or r["line"] in done_lines:
                entry["checked"] += 1
                continue
            score, _info = score_row(root, ep, r, path, band)
            if score is None:
                entry["not_checkable"] += 1
                continue
            entry["checked"] += 1
            item = {"line": r["line"], "frame": name, "time": r["time"], "score": score}
            scored_none.append((entry, item))
            if score >= weak:
                (entry["suspected"] if score >= threshold else entry["weak"]).append(item)
        per_ep.append(entry)
    total = sum(e["checked"] for e in per_ep)
    over = sum(len(e["suspected"]) for e in per_ep)
    if total >= 20 and over * 2 > total:
        fixed = True
        report["notes"].append(f"这部剧 {over}/{total} 个「无字幕」行都超过阈值：字幕带里是固定文字（水印），不报疑似，只在弱提示里列出")
        for e in per_ep:
            e["weak"] = e["suspected"] + e["weak"]
            e["suspected"] = []
    declared = any(kinds.get(e["episode"]) for e in per_ep)
    none_rows = sum(e["none_rows"] for e in per_ep)
    if any(len(e["suspected"]) or e["time_gaps"] for e in per_ep):
        code = 1
    elif any(e.get("error") for e in per_ep) and total == 0:
        code = 2
    elif total > 0 or (declared and none_rows == 0):
        code = 0
        if none_rows == 0:
            report["notes"].append("没有写「无字幕」的行，不需要检")
    else:
        code = 2
        if not declared:
            report["notes"].append("版式未认出：记录里没有字幕列，备注里也没写「无字幕」，没法知道哪些行说没有字幕；请改用带「字幕」列的写法")
        else:
            report["notes"].append("写了「无字幕」的行一行也没检成（图和原片都不在，或是拼图页）；不算通过")
    report["episodes"] = per_ep
    report["watermark_like"] = fixed
    return report, code


def evidence_path(root, tool):
    """Where a run of `tool` saves its complete list: `<drama>/work/证据-<tool>-<YYYYMMDD>.txt`."""
    return os.path.join(root, "work", f"证据-{tool}-{datetime.date.today():%Y%m%d}.txt")


def save_evidence(root, tool, body):
    """Write `body` to the evidence file of `tool`; returns (path, None), or (None, reason) when it cannot be written."""
    path = evidence_path(root, tool)
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(body.rstrip("\n") + "\n")
    except OSError as error:
        return None, error.strerror or str(error)
    return path, None


def saved_phrase(saved):
    """The end of the first line: where the complete list is, or why it is not saved."""
    if saved is None:
        return "（这次没落盘：加了 --no-save）"
    path, reason = saved
    return f"完整清单见 {path}" if path else f"完整清单没能落盘：{reason}"


def text(report, code, max_list, saved=None):
    out = [f"字幕带自检  {report['drama']}  阈值 {report['threshold']}（弱 {report['weak']}）"]
    if "band" in report:
        out.append(f"字幕带位置：画面高度 {report['band'][0]:.0%}–{report['band'][1]:.0%}"
                   + (f"（由 {report['band_learned_from']} 行有字幕的帧学出）" if report["band_learned_from"] >= 5 else "（默认位置，这部剧有字幕的行太少，学不出）"))
    for n in report["notes"]:
        out.append("注：" + n)
    listed = 0
    for e in report["episodes"]:
        if e.get("error"):
            out.append(f"第{e['episode']}集  {e['error']}")
            continue
        out.append(f"第{e['episode']}集  查 {e['checked']} 行｜疑似 {len(e['suspected'])}｜弱 {len(e['weak'])}｜检不了 {e['not_checkable']}"
                   + (f"｜拼图页行 {e['sheet_rows']}" if e["sheet_rows"] else "") + (f"｜没写字幕列的行 {e['undeclared']}" if e["undeclared"] else ""))
        for kind, key in (("疑似", "suspected"), ("弱", "weak")):
            for it in e[key]:
                if listed < max_list:
                    t = f"{it['time']:.2f}s" if it["time"] is not None else "-"
                    out.append(f"   {kind}  第{e['episode']}集 记录第 {it['line']} 行  {t}  {it['frame']}  得分 {it['score']}")
                listed += 1
        for g in e["time_gaps"]:
            out.append(f"   时间对不上  第{e['episode']}集 记录第 {g['line']} 行  {g['frame']}  记录 {g['record_time']:.2f}s，帧名 {g['name_time']:.2f}s")
    if listed > max_list:
        out.append(f"（还有 {listed - max_list} 条没列，加 --max-list 看全部）")
    rows = [e for e in report["episodes"] if not e.get("error")]
    suspected, weak = sum(len(e["suspected"]) for e in rows), sum(len(e["weak"]) for e in rows)
    gaps = sum(len(e["time_gaps"]) for e in rows)
    out.append(f"合计：共 {len(rows)} 集｜查 {sum(e['checked'] for e in rows)} 行｜疑似 {suspected} 条（{sum(1 for e in rows if e['suspected'])} 集）"
               f"｜弱 {weak} 条（{sum(1 for e in rows if e['weak'])} 集）｜检不了 {sum(e['not_checkable'] for e in rows)} 行｜时间对不上 {gaps} 条")
    out.insert(0, f"本次列出 {min(listed, max_list) + gaps} 条，完整 {listed + gaps} 条，{saved_phrase(saved)}")
    out.append({0: "结论：没有查出疑似。淡字幕会漏：查出来的要看，没查出来的不保证没有字幕，qa 和汇报里不写「已查过无字幕」。", 1: "结论：有疑似。逐帧打开列出的图：画面有字就把字写进这一行；确认没有字，就在 qa/第N集-字幕带复看.md 写一行「<帧名> 确认无字幕：<理由>」。条数以「合计」为准，不以列出的行数为准。", 2: "结论：读不了，不算通过。"}[code])
    return "\n".join(out)


def main():
    ap = argparse.ArgumentParser(description="逐帧记录写「无字幕」的行，去帧图的字幕带里核一遍")
    ap.add_argument("drama")
    ap.add_argument("episodes", nargs="*", type=int)
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--threshold", type=int, default=100)
    ap.add_argument("--weak", type=int, default=60)
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--times", action="store_true")
    ap.add_argument("--max-list", type=int, default=40)
    ap.add_argument("--no-save", action="store_true")
    a = ap.parse_args()
    root = os.path.abspath(a.drama)
    if not a.all and not a.episodes:
        ap.error("给集号，或加 --all")
    report, code = check(root, None if a.all else a.episodes, a.threshold, a.weak, a.times)
    if a.json:
        print(json.dumps(report, ensure_ascii=False, indent=1))
        return code
    saved = None if a.no_save else save_evidence(root, "subtitle_band_check", text(report, code, 10 ** 9, saved=(evidence_path(root, "subtitle_band_check"), None)))
    print(text(report, code, a.max_list, saved=saved))
    return code


if __name__ == "__main__":
    sys.exit(main())
