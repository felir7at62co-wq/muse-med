#!/usr/bin/env python3
"""Pick the frames to check by eye before a transcribed drama goes into the script library.

Reads every `frames/第N集-逐帧记录.md` of one drama workspace and prints a check list: a fixed number of random frames
(the same drama and round always give the same frames) and up to ten suspicious ones. A frame is suspicious when its
description is built from phrases that recur across many episodes, repeats the previous row word for word, sits at a
cut, says 他/她 without a name, or names a shot size. It only reads files; the checker opens each image and judges.

  python3 suspect_frames.py <drama workspace> [--round 1|2] [--random 10] [--suspicious 10] [--json]
  python3 suspect_frames.py <drama workspace> --must-check [--ep N ...] [--verify] [--json] [--no-save]

Round 2 draws ten new random frames that round 1 did not pick. A frame whose image is gone (moved to TOS after filing)
is listed with the ffmpeg command that cuts it again from 原片/ at the recorded time.

--must-check (feedback aeb92118) lists, for each episode, the frames whose "who is it and what are they wearing" has to be
checked against the picture before the episode is handed back, six to ten of them: (1) the first frame in which each
person of the episode's 人物 lines is named, (2) the frame that records a change of scene (a change cell saying 换场, 转场,
切到 or 场景), (3) frames that name nobody (他/她, 同前). It also lists the names of the 人物 lines that `outline/人物表.json`
does not know and the names of the table that no frame description mentions. The list only says where to look; whether
the record is right stays with whoever opens the picture. They write one line per listed frame into
`qa/第N集-回帧核对.md`: frame name, time, the record's words, and 对 or what it was corrected to. --verify checks that file
and exits 1 when a listed frame has no line there (or the file is missing). Needs `subtitle_band_check.py` beside it.

A name on a 人物 line that the table does not know is not counted when the episode's `qa/第N集-待核.md` declares it as extras
(a line "群演类不进表：本集人物行里的「A／B／C」…"): it is listed apart as declared. The first line says how many frames this run
lists and how many there are in all, the last line carries the exact totals, and the whole output is saved to
`<drama workspace>/work/证据-suspect_frames-<YYYYMMDD>.txt` unless --no-save is given (--json adds the totals to the JSON).
"""
import argparse
import collections
import datetime
import hashlib
import json
import os
import random
import re
import shutil
import sys

try:
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import tos_note
except ImportError:  # an install without tos_note.py beside it: no archive note
    tos_note = None

ROW = re.compile(r"^\|(.+)\|\s*$")
JPG = re.compile(r"([\w.\-]+\.jpg)")
EP = re.compile(r"第(\d+)集-逐帧记录\.md$")
CLAUSE = re.compile(r"[，；。、,;]")
SHOT = re.compile(r"特写|近景|中景|远景|全景|全身|半身|广角")
PRONOUN = re.compile(r"(?:^|[，；。])\s*(?:同前，)?(?:他|她)(?:们)?[^们]")
TIME = re.compile(r"^\d+(?:\.\d+)?$")


def rows_of(path):
    out = []
    for n, line in enumerate(open(path, encoding="utf-8", errors="replace"), 1):
        m = ROW.match(line.strip())
        if not m:
            continue
        cells = [c.strip() for c in m.group(1).split("|")]
        jpg = next((JPG.search(c).group(1) for c in cells if JPG.search(c)), None)
        if jpg is None:
            continue
        times = [c for c in cells if TIME.match(c)]
        desc = max((c for c in cells if not JPG.search(c) and not TIME.match(c)), key=len, default="")
        change = cells[-1] if cells[-1] != desc else ""
        out.append({"line": n, "jpg": jpg, "time": float(times[-1]) if times else None, "desc": desc, "change": change})
    return out


GAPS = {"matched": 0, "unmatched": 0, "skipped": 0}


def gap_rows(drama, ep, record, have):
    """Rows of one frame record that the table gives no picture name for, which `rows_of` cannot use. A row with a frame number
    is matched to a picture of the episode by that number (and its time when several fit): (matched rows, unmatched, skipped).
    `unmatched` has a frame number but no picture on disk; `skipped` has no frame number to go by."""
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import subtitle_band_check as band
    try:
        rows, _ = band.read_record(record)
    except OSError:
        return [], 0, 0
    index = band.frame_index(drama, ep)
    matched, unmatched, skipped = [], 0, 0
    for r in rows:
        if r["jpg"] or r["line"] in have:
            continue
        if not r["number"]:
            skipped += 1
            continue
        found = band.locate(drama, ep, r, index)
        if not found:
            unmatched += 1
            continue
        matched.append({"line": r["line"], "jpg": os.path.basename(found), "time": r["time"], "desc": r["desc"],
                        "change": r["change"]})
    return matched, unmatched, skipped


def load(drama):
    frames = os.path.join(drama, "frames")
    eps = {}
    GAPS.update(matched=0, unmatched=0, skipped=0)
    for name in os.listdir(frames):
        m = EP.match(name)
        if m:
            ep = int(m.group(1))
            rows = rows_of(os.path.join(frames, name))
            matched, unmatched, skipped = gap_rows(drama, ep, os.path.join(frames, name), {r["line"] for r in rows})
            GAPS["matched"] += len(matched)
            GAPS["unmatched"] += unmatched
            GAPS["skipped"] += skipped
            eps[ep] = sorted(rows + matched, key=lambda r: r["line"])
    return eps


def clauses(desc):
    return [c.strip() for c in CLAUSE.split(desc) if len(c.strip()) >= 4]


def score(eps):
    """Adds `reasons` to each row; returns all rows flat."""
    seen_in = collections.defaultdict(set)
    for ep, rows in eps.items():
        for r in rows:
            for c in set(clauses(r["desc"])):
                seen_in[c].add(ep)
    common = max(5, len(eps) // 3)
    flat = []
    for ep, rows in sorted(eps.items()):
        prev = None
        for i, r in enumerate(rows):
            reasons = []
            cs = clauses(r["desc"])
            hot = [c for c in cs if len(seen_in[c]) >= common]
            if cs and len(hot) * 2 >= len(cs):
                reasons.append("套话：" + "／".join(sorted(hot, key=lambda c: -len(seen_in[c]))[:2]) + f"（出现在 {max(len(seen_in[c]) for c in hot)} 集）")
            if prev is not None and r["desc"] and r["desc"] == prev["desc"]:
                reasons.append("和上一帧一字不差")
            if r["jpg"].startswith("c") or "切" in r["change"] or (prev is not None and prev["jpg"].startswith("c") and "不变" in r["change"]):
                reasons.append("切点前后")
            if PRONOUN.search(r["desc"]):
                reasons.append("主体写成他/她")
            if SHOT.search(r["desc"]):
                reasons.append("写了景别：" + SHOT.search(r["desc"]).group(0))
            r.update(ep=ep, row=i + 1, reasons=reasons)
            flat.append(r)
            prev = r
    return flat


def weight(r):
    w = 0
    for reason in r["reasons"]:
        w += 3 if reason.startswith(("套话", "和上一帧")) else 2 if reason.startswith(("主体", "写了景别")) else 1
    return w


def pick(flat, drama, rnd, n_random, n_susp):
    key = os.path.basename(os.path.normpath(drama))
    seed = int(hashlib.sha256(key.encode()).hexdigest()[:12], 16)
    order = flat[:]
    random.Random(seed).shuffle(order)
    first = order[:n_random]
    randoms = first if rnd == 1 else order[n_random:2 * n_random]
    chosen = {id(r) for r in first + randoms}
    per_ep = collections.Counter()
    susp = []
    for r in sorted((r for r in flat if r["reasons"] and id(r) not in chosen), key=lambda r: (-weight(r), r["ep"], r["row"])):
        if per_ep[r["ep"]] >= 2:
            continue
        susp.append(r)
        per_ep[r["ep"]] += 1
        if len(susp) >= n_susp:
            break
    return randoms, (susp if rnd == 1 else [])


def where(drama, r):
    folder = os.path.join(drama, "frames", f"{r['ep']:04d}")
    path = os.path.join(folder, r["jpg"])
    if os.path.exists(path):
        return path, None
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import subtitle_band_check as band
    elsewhere = band.frame_index(drama, r["ep"]).get(os.path.basename(r["jpg"]).lower())
    if elsewhere:
        return elsewhere, None
    ffmpeg = os.environ.get("DSH_FFMPEG_PATH") or os.environ.get("FFMPEG_PATH") or shutil.which("ffmpeg") or "ffmpeg"
    src = os.path.join(drama, "原片", f"{r['ep']:04d}.mp4")
    gone = tos_note.archived(drama, r["ep"]) if tos_note else None
    lead = (tos_note.note(gone) + "；要核真，再按下面重切（重切的图和原来的不是同一批）：") if gone else ""
    if r["time"] is None:
        return None, f"{lead}图已不在：{path}；记录里没有时刻，用 media_restore.py 取回原片后按行号对照"
    return None, f"{lead}图已不在，先确认 {src} 在（不在就 media_restore.py request 取回），再截：{ffmpeg} -ss {r['time']:.2f} -i '{src}' -frames:v 1 -vf scale=480:-1 /tmp/核真-{r['ep']}-{r['row']}.jpg"


NAME_SPLIT = re.compile(r"[、，,；;\s]+")
SCENE_CHANGE = re.compile(r"换场|转场|切到|切至|场景")
EXEMPT_LINE = re.compile(r"群演类不进(?:人物)?表[：:]")
QUOTED = re.compile(r"「([^」]+)」")


def declared_extras(drama, ep):
    """Names that `qa/第N集-待核.md` declares as extras who stay out of 人物表 (\"群演类不进表：本集人物行里的「A／B」…\")."""
    path = os.path.join(drama, "qa", f"第{ep}集-待核.md")
    try:
        with open(path, encoding="utf-8", errors="replace") as handle:
            lines = handle.read().splitlines()
    except OSError:  # no note for this episode: nothing is declared
        return set()
    names = set()
    for line in lines:
        if EXEMPT_LINE.search(line):
            for quoted in QUOTED.findall(line):
                names.update(n.strip() for n in re.split(r"[／/、，,]", quoted) if n.strip())
    return names


def cast_table(drama):
    """Name -> set of names that mean the same person, from outline/人物表.json; {} when there is none."""
    path = os.path.join(drama, "outline", "人物表.json")
    if not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as handle:
        data = json.load(handle)
    out = {}
    for c in data.get("characters", []) if isinstance(data, dict) else []:
        if isinstance(c, dict) and c.get("name"):
            out[c["name"]] = {c["name"], *[a for a in c.get("aliases", []) if isinstance(a, str) and a]}
    return out


def episode_cast(drama, ep):
    """Names on the 人物： lines of the episode script, each once, in order."""
    path = os.path.join(drama, "episodes", f"第{ep}集.md")
    names = []
    if os.path.exists(path):
        with open(path, encoding="utf-8", errors="replace") as handle:
            for line in handle:
                if line.startswith("人物："):
                    for n in NAME_SPLIT.split(line[3:].strip()):
                        n = re.sub(r"[（(].*", "", n)
                        if n and n not in names:
                            names.append(n)
    return names


def spread(items, n):
    """At most n of the items, evenly spread, in order."""
    if len(items) <= n:
        return items
    return [items[round(i * (len(items) - 1) / (n - 1))] for i in range(n)] if n > 1 else items[:1]


WHY_TEXT = {"no_pictures": "这一集根本没有图", "name_mismatch": "名字对不上"}


def declared_cuts(record):
    """Frames the record head declares as cut points (`切点帧：c001、c004`), lower case, without the extension."""
    try:
        with open(record, encoding="utf-8", errors="replace") as handle:
            head = handle.read(4000)
    except OSError:
        return set()
    found = re.search(r"切点帧[：:]\s*([^\n]+)", head)
    if not found:
        return set()
    return {re.sub(r"\.(?:jpg|jpeg|png)$", "", n.strip().lower()) for n in re.split(r"[、，,；;\s]+", found.group(1)) if n.strip()}


def must_check(drama, only):
    """Per episode: the frames that must be opened, and the name problems."""
    import subtitle_band_check as band
    table = cast_table(drama)
    known = {alias: name for name, aliases in table.items() for alias in aliases}
    result = []
    frames = os.path.join(drama, "frames")
    for f in sorted(os.listdir(frames)):
        m = EP.match(f)
        if not m or (only and int(m.group(1)) not in only):
            continue
        ep = int(m.group(1))
        rows, _ = band.read_record(os.path.join(frames, f))
        rows = [r for r in rows if r["desc"]]
        index = band.frame_index(drama, ep)
        cast = episode_cast(drama, ep)
        picked = {}

        def add(row, kind, who=""):
            picked.setdefault(row["line"], {"row": row, "kinds": []})["kinds"].append(kind + (f"：{who}" if who else ""))

        first = []
        for name in cast:
            words = {name} | (table.get(known.get(name, name), set()))
            hit = next((r for r in rows if any(w in r["desc"] for w in words)), None)
            if hit is not None:
                first.append((rows.index(hit), name, hit))
        for _, name, hit in sorted(first, key=lambda x: x[0])[:4]:
            add(hit, "首次出场", name)
        for r in spread([r for r in rows if SCENE_CHANGE.search(r["change"] or "")], 3):
            add(r, "换场后")
        cuts = declared_cuts(os.path.join(frames, f))
        if cuts:   # the record head names its cut points: they count as 换场后 too, whatever the change column says
            named = [r for r in rows if {re.sub(r"\.(?:jpg|jpeg|png)$", "", (r["jpg"] or "").lower()), (r["number"] or "").lower()} & cuts]
            for r in spread(named, 6):
                if "换场后" not in picked.get(r["line"], {"kinds": []})["kinds"]:
                    add(r, "换场后")
        for r in spread([r for r in rows if PRONOUN.search(r["desc"]) or r["desc"].startswith("同前")], 3):
            add(r, "没写名字")
        listed = []
        for line, entry in sorted(picked.items()):
            r = entry["row"]
            path = band.locate(drama, ep, r, index)
            listed.append({"line": line, "frame": os.path.basename(path) if path else (r["jpg"] or r["number"]), "time": r["time"],
                           "kinds": entry["kinds"], "desc": r["desc"], "image": path,
                           "why": None if path else band.locate_why(index, r)})
        mentioned = " ".join(r["desc"] for r in rows)
        unknown = [n for n in cast if table and n not in known]
        extras = declared_extras(drama, ep)
        exempt = [n for n in unknown if n in extras]
        unknown = [n for n in unknown if n not in extras]
        unseen = [n for n in cast if n in known and not any(w in mentioned for w in table[known[n]])]
        result.append({"episode": ep, "frames": listed, "not_in_table": unknown, "exempt": exempt, "not_in_record": unseen})
    return result


def verify_review(drama, result):
    """Episodes whose `qa/第N集-回帧核对.md` lacks a line for a listed frame: {episode: [frame names]}."""
    missing = {}
    for e in result:
        path = os.path.join(drama, "qa", f"第{e['episode']}集-回帧核对.md")
        text = ""
        if os.path.exists(path):
            with open(path, encoding="utf-8", errors="replace") as handle:
                text = handle.read()
        lacking = [x["frame"] for x in e["frames"] if str(x["frame"]) not in text]
        if lacking:
            missing[e["episode"]] = lacking
    return missing


SAYS_NOTHING = {"", "对", "同前", "同上", "一致", "无误", "没问题"}


def plain(text):
    return re.sub(r"[\s，。！？、；：,.!?;:\"“”‘’「」『』（）()—…\-*`|]+", "", text or "")


def review_data(drama, result):
    """Numbers about `qa/第N集-回帧核对.md`, for a person to read; nothing here judges, fails or changes anything. A file is read
    only where its table has the columns this knows (帧 first; 记录 / 实看 / 判定 or 结论 by their header words): the rest is
    reported as unread, never as an error.
      needed       frames listed for the episodes
      exact        listed frames that are the first cell of a table row whose verdict is not empty
      identical    rows whose 实看 cell is the 记录写的 cell word for word (looked again? or copied)
      says_nothing rows whose verdict is empty or only 对 / 同前 / 同上 / 一致
      unread       episodes with no file, or a file without such a table"""
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import subtitle_band_check as band
    out = {"needed": 0, "exact": 0, "identical": 0, "says_nothing": 0, "unread": [], "examples": []}
    for e in result:
        listed = {re.sub(r"\.(?:jpg|jpeg|png)$", "", str(x["frame"]).lower()) for x in e["frames"]}
        out["needed"] += len(listed)
        path = os.path.join(drama, "qa", f"第{e['episode']}集-回帧核对.md")
        try:
            with open(path, encoding="utf-8", errors="replace") as handle:
                text = handle.read()
        except OSError:
            out["unread"].append(e["episode"])
            continue
        read = False
        exact = set()
        for header, rows in band.tables(text):
            frame_col = next((n for n, h in enumerate(header) if h.startswith("帧")), None)
            verdict_col = next((n for n, h in enumerate(header) if "判定" in h or "结论" in h), None)
            if frame_col is None or verdict_col is None:
                continue
            read = True
            record_col = next((n for n, h in enumerate(header) if "记录" in h), None)
            seen_col = next((n for n, h in enumerate(header) if "实看" in h), None)
            for _line, cells in rows:
                if max(frame_col, verdict_col) >= len(cells):
                    continue
                name = re.sub(r"\.(?:jpg|jpeg|png)$", "", cells[frame_col].lower())
                verdict = cells[verdict_col]
                if name in listed and plain(verdict):
                    exact.add(name)
                same = (record_col is not None and seen_col is not None and max(record_col, seen_col) < len(cells)
                        and plain(cells[seen_col]) and plain(cells[seen_col]) == plain(cells[record_col]))
                empty = plain(verdict) in SAYS_NOTHING
                out["identical"] += 1 if same else 0
                out["says_nothing"] += 1 if empty else 0
                if (same or empty) and len(out["examples"]) < 3:
                    out["examples"].append(f"第{e['episode']}集 {name}（{'实看与记录逐字相同' if same else '判定没有信息'}）")
        out["exact"] += len(exact)
        if not read:
            out["unread"].append(e["episode"])
    return out


def review_lines(data):
    lines = [f"回帧核对.md（只报数，不判）：必检 {data['needed']} 帧，表格首列精确对上且判定不空 {data['exact']} 帧"]
    if data["identical"] or data["says_nothing"]:
        lines.append(f"  {data['identical']} 行「实看」与「记录写的」逐字相同；{data['says_nothing']} 行判定没有信息（只写「对」或没写）；例：{'、'.join(data['examples'])}")
    if data["unread"]:
        shown = "、".join(f"第{n}集" for n in data["unread"][:10]) + ("…" if len(data["unread"]) > 10 else "")
        lines.append(f"  {len(data['unread'])} 集的回帧核对.md 不在或没认出固定列（帧／判定或结论），这些集没数：{shown}")
    return lines


def list_fingerprint(result):
    """Short fingerprint of the listed frames (episode, record line, frame): it changes when the list does."""
    items = sorted(f"{e['episode']}:{x['line']}:{x['frame']}" for e in result for x in e["frames"])
    return hashlib.sha256("\n".join(items).encode("utf-8")).hexdigest()[:12]


def fingerprint_note(drama, result, save):
    """One line saying whether the list of frames to open is the same as the last run's, and the run's fingerprint is kept in
    `work/证据-suspect_frames-清单指纹.json` (unless `save` is false). A list that shrinks because a record's wording changed
    was not noticed before; now the line says so."""
    state = os.path.join(drama, "work", "证据-suspect_frames-清单指纹.json")
    now = {"fingerprint": list_fingerprint(result), "frames": sum(len(e["frames"]) for e in result),
           "episodes": {str(e["episode"]): len(e["frames"]) for e in result}}
    try:
        with open(state, encoding="utf-8") as handle:
            old = json.load(handle)
    except (OSError, ValueError):
        old = None
    if save:
        try:
            os.makedirs(os.path.dirname(state), exist_ok=True)
            with open(state, "w", encoding="utf-8") as handle:
                json.dump({**now, "at": datetime.datetime.now().astimezone().isoformat(timespec="seconds")}, handle, ensure_ascii=False)
        except OSError:
            pass
    if not isinstance(old, dict) or "fingerprint" not in old:
        return f"必检帧清单指纹 {now['fingerprint']}（共 {now['frames']} 帧；这是第一次记录，没有上次可比）"
    if old["fingerprint"] == now["fingerprint"]:
        return f"必检帧清单指纹 {now['fingerprint']}：和上次相同（{now['frames']} 帧）"
    moved = [f"第{ep}集 {old['episodes'].get(ep, 0)}→{now['episodes'].get(ep, 0)} 帧" for ep in sorted(set(old.get("episodes", {})) | set(now["episodes"]), key=int)
             if old.get("episodes", {}).get(ep, 0) != now["episodes"].get(ep, 0)]
    return (f"必检帧清单指纹 {old['fingerprint']}→{now['fingerprint']}：**和上次不同**，上次 {old.get('frames', '?')} 帧，这次 {now['frames']} 帧"
            + (f"（{'、'.join(moved[:6])}{'…' if len(moved) > 6 else ''}）" if moved else "（帧数没变，换了哪几帧）")
            + "；常见原因：记录里「变化」列的措辞改了，换场帧挑得不一样")


def saved_phrase(saved):
    """The end of the first line: where the complete list is saved, or why it is not."""
    if saved is None:
        return "（这次没落盘：加了 --no-save）"
    path, reason = saved
    return f"完整清单见 {path}" if path else f"完整清单没能落盘：{reason}"


def must_totals(result, missing):
    """Exact totals of one must-check run, never cut: episodes, frames by kind, name problems, declared extras, missing lines."""
    kinds = collections.Counter(k.split("：")[0] for e in result for x in e["frames"] for k in x["kinds"])
    return {"episodes": len(result), "frames": sum(len(e["frames"]) for e in result),
            "first_seen": kinds["首次出场"], "after_scene_change": kinds["换场后"], "no_name": kinds["没写名字"],
            "not_in_table": sum(len(e["not_in_table"]) for e in result), "exempt": sum(len(e["exempt"]) for e in result),
            "not_in_record": sum(len(e["not_in_record"]) for e in result),
            "missing_frames": sum(len(v) for v in missing.values()), "missing_episodes": len(missing),
            "image_found": sum(1 for e in result for x in e["frames"] if x["image"]),
            "no_pictures": sum(1 for e in result for x in e["frames"] if x.get("why") == "no_pictures"),
            "name_mismatch": sum(1 for e in result for x in e["frames"] if x.get("why") == "name_mismatch")}


def image_cell(drama, episode, x):
    """The 图 column: the picture, or why there is none (archived to TOS, the episode has no pictures, the name does not match)."""
    if x["image"]:
        return x["image"]
    gone = tos_note.archived(drama, episode) if tos_note else None
    why = WHY_TEXT.get(x.get("why") or "")
    return "图已不在盘上" + (f"（{why}）" if why else "") + ("（本集帧图已归档到 TOS，不是丢失）" if gone else "")


def must_check_lines(drama, result, missing, saved, review=None, fingerprint=None):
    """The printed list: first line how many frames are listed of how many, every episode, and the exact totals last."""
    t = must_totals(result, missing)
    out = [f"本次列出 {t['frames']} 帧，完整 {t['frames']} 帧，{saved_phrase(saved)}",
           f"# 回帧核对清单：{os.path.basename(os.path.normpath(drama))}"]
    out.append("每帧打开图，对「谁、穿什么、在做什么」；对的写「对」，不对的写改成什么。写进 qa/第N集-回帧核对.md，一行一帧：帧名｜时间｜记录原文｜对／改成什么。")
    for e in result:
        out.append(f"## 第{e['episode']}集（{len(e['frames'])} 帧）")
        out.append("| 类 | 行 | 帧 | 时间 | 记录写的 | 图 |")
        out.append("| --- | --- | --- | --- | --- | --- |")
        for x in e["frames"]:
            tm = f"{x['time']:.2f}s" if x["time"] is not None else "-"
            out.append(f"| {'；'.join(x['kinds'])} | {x['line']} | {x['frame']} | {tm} | {x['desc'].replace('|', '／')[:100]} | {image_cell(drama, e['episode'], x)} |")
        if e["not_in_table"]:
            out.append(f"- 人物行里有、人物表里没有：{'、'.join(e['not_in_table'])}（表外，要补进人物表，或改成表里的名字）")
        if e["exempt"]:
            out.append(f"- 已声明豁免（群演，不算表外）：{'、'.join(e['exempt'])}（qa/第{e['episode']}集-待核.md 写了「群演类不进表」）")
        if e["not_in_record"]:
            out.append(f"- 人物表里有、本集记录里一次没写：{'、'.join(e['not_in_record'])}（漏记？回帧看看）")
        if e["episode"] in missing:
            out.append(f"- qa/第{e['episode']}集-回帧核对.md 里还没有这几帧：{'、'.join(map(str, missing[e['episode']]))}")
        out.append("")
    if fingerprint:
        out.append(fingerprint)
    if t["frames"] > t["image_found"]:
        out.append(f"无图的帧 {t['frames'] - t['image_found']} 帧：{WHY_TEXT['no_pictures']} {t['no_pictures']} 帧，{WHY_TEXT['name_mismatch']} {t['name_mismatch']} 帧（每帧的原因在上面「图」一列；只报数，不判不过）")
    if review is not None:
        out.extend(review_lines(review))
    out.append(f"合计：共 {t['episodes']} 集，要打开 {t['frames']} 帧（首次出场 {t['first_seen']}、换场后 {t['after_scene_change']}、没写名字 {t['no_name']}）｜"
               f"人物行表外 {t['not_in_table']} 个名字｜表里有记录没写 {t['not_in_record']} 个名字｜已声明豁免 {t['exempt']} 个名字（不计）｜"
               f"回帧核对.md 缺 {t['missing_frames']} 帧（{t['missing_episodes']} 集）｜图命中 {t['image_found']}/{t['frames']} 帧"
               + (f"｜qa 覆盖 {t['episodes'] - t['missing_episodes']}/{t['episodes']} 集（回帧核对.md 里每个必检帧都有一行）" if review is not None else ""))
    return out


def print_must_check(drama, result, missing, saved=None):
    print("\n".join(must_check_lines(drama, result, missing, saved)))


def main_must_check(a):
    drama = os.path.abspath(a.drama)
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import subtitle_band_check as band
    result = must_check(drama, set(a.ep))
    if not result:
        sys.exit(f"{drama}/frames 下没有要查的 第N集-逐帧记录.md")
    missing = verify_review(drama, result) if a.verify else {}
    review = review_data(drama, result) if a.verify else None
    note = fingerprint_note(drama, result, not a.no_save)
    if a.json:
        print(json.dumps({"episodes": result, "missing_review": missing, "totals": must_totals(result, missing),
                          "review_data": review, "fingerprint": note}, ensure_ascii=False, indent=1))
    else:
        saved = None
        if not a.no_save:
            here = band.evidence_path(drama, "suspect_frames")
            saved = band.save_evidence(drama, "suspect_frames", "\n".join(must_check_lines(drama, result, missing, (here, None), review, note)))
        print("\n".join(must_check_lines(drama, result, missing, saved, review, note)))
    return 1 if missing else 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("drama")
    ap.add_argument("--round", type=int, default=1, choices=(1, 2))
    ap.add_argument("--random", type=int, default=10)
    ap.add_argument("--suspicious", type=int, default=10)
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--must-check", action="store_true")
    ap.add_argument("--ep", type=int, action="append", default=[])
    ap.add_argument("--verify", action="store_true")
    ap.add_argument("--no-save", action="store_true")
    a = ap.parse_args()
    if a.must_check:
        return main_must_check(a)
    drama = os.path.abspath(a.drama)
    eps = load(drama)
    if not eps:
        sys.exit(f"{drama}/frames 下没有 第N集-逐帧记录.md")
    flat = score(eps)
    randoms, susp = pick(flat, drama, a.round, a.random, a.suspicious)
    items = [("随机", r) for r in randoms] + [("可疑", r) for r in susp]
    if a.json:
        print(json.dumps([{"kind": k, "ep": r["ep"], "row": r["row"], "jpg": r["jpg"], "time": r["time"], "line": r["line"],
                           "image": where(drama, r)[0], "note": where(drama, r)[1], "desc": r["desc"], "reasons": r["reasons"]}
                          for k, r in items], ensure_ascii=False, indent=1))
        return
    print(f"# 抽帧核真清单：{os.path.basename(drama)}（第 {a.round} 轮）")
    print(f"共 {len(eps)} 集、{len(flat)} 帧；随机 {len(randoms)} 帧，可疑 {len(susp)} 帧。每帧打开图看，记录写的和图对不上就算错。")
    if GAPS["unmatched"] or GAPS["skipped"] or GAPS["matched"]:
        print(f"表里没写图名的行：{GAPS['unmatched']} 行无图可对位（写了帧号，盘上找不到对应的图）／{GAPS['skipped']} 行已跳过（连帧号都没有）；"
              f"另有 {GAPS['matched']} 行按帧号对上了盘上的图、已算进上面的帧数里。")
    print()
    print("| # | 类 | 集 | 行 | 帧 | 记录写的 | 为什么挑它 | 图 |")
    print("| --- | --- | --- | --- | --- | --- | --- | --- |")
    for i, (k, r) in enumerate(items, 1):
        img, note = where(drama, r)
        desc = r["desc"].replace("|", "／")[:120]
        print(f"| {i} | {k} | {r['ep']} | {r['line']} | {r['jpg']} | {desc} | {'；'.join(r['reasons']) or '-'} | {img or note} |")


if __name__ == "__main__":
    sys.exit(main())
