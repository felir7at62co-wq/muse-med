#!/usr/bin/env python3
"""Pick the frames to check by eye before a transcribed drama goes into the script library.

Reads every `frames/第N集-逐帧记录.md` of one drama workspace and prints a check list: a fixed number of random frames
(the same drama and round always give the same frames) and up to ten suspicious ones. A frame is suspicious when its
description is built from phrases that recur across many episodes, repeats the previous row word for word, sits at a
cut, says 他/她 without a name, or names a shot size. It only reads files; the checker opens each image and judges.

  python3 suspect_frames.py <drama workspace> [--round 1|2] [--random 10] [--suspicious 10] [--json]

Round 2 draws ten new random frames that round 1 did not pick. A frame whose image is gone (moved to TOS after filing)
is listed with the ffmpeg command that cuts it again from 原片/ at the recorded time.
"""
import argparse
import collections
import hashlib
import json
import os
import random
import re
import shutil
import sys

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


def load(drama):
    frames = os.path.join(drama, "frames")
    eps = {}
    for name in os.listdir(frames):
        m = EP.match(name)
        if m:
            eps[int(m.group(1))] = rows_of(os.path.join(frames, name))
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
    ffmpeg = os.environ.get("DSH_FFMPEG_PATH") or os.environ.get("FFMPEG_PATH") or shutil.which("ffmpeg") or "ffmpeg"
    src = os.path.join(drama, "原片", f"{r['ep']:04d}.mp4")
    if r["time"] is None:
        return None, f"图已不在：{path}；记录里没有时刻，用 media_restore.py 取回原片后按行号对照"
    return None, f"图已不在，先确认 {src} 在（不在就 media_restore.py request 取回），再截：{ffmpeg} -ss {r['time']:.2f} -i '{src}' -frames:v 1 -vf scale=480:-1 /tmp/核真-{r['ep']}-{r['row']}.jpg"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("drama")
    ap.add_argument("--round", type=int, default=1, choices=(1, 2))
    ap.add_argument("--random", type=int, default=10)
    ap.add_argument("--suspicious", type=int, default=10)
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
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
    print(f"共 {len(eps)} 集、{len(flat)} 帧；随机 {len(randoms)} 帧，可疑 {len(susp)} 帧。每帧打开图看，记录写的和图对不上就算错。\n")
    print("| # | 类 | 集 | 行 | 帧 | 记录写的 | 为什么挑它 | 图 |")
    print("| --- | --- | --- | --- | --- | --- | --- | --- |")
    for i, (k, r) in enumerate(items, 1):
        img, note = where(drama, r)
        desc = r["desc"].replace("|", "／")[:120]
        print(f"| {i} | {k} | {r['ep']} | {r['line']} | {r['jpg']} | {desc} | {'；'.join(r['reasons']) or '-'} | {img or note} |")


if __name__ == "__main__":
    main()
