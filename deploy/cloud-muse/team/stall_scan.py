#!/usr/bin/env python3
"""Which dramas in production have stopped being written (feedback 97837118). It counts and lists; it blocks nothing.

Dramas in production were found stalled only by a person sweeping the disk every three hours (one waited 51 minutes with nothing written,
another 42, both at the edge "episode N's four files are done, the next episode has not started"). This works out, for every drama folder
in `转写生产/`, the latest time anything writable changed in it (a file in `episodes/`, `frames/`, `work/` or `final/`) and splits the
count of dramas in production into "being written" and "suspected stalled" (nothing newer than --hours, default 3).

  python3 stall_scan.py [<转写生产 folder>] [--hours 3] [--skip-list FILE] [--json]

Not counted: a folder whose name starts with `_` or `.`; a drama that is already in the script library (`剧本库/<name without -id>/` exists) or has
`媒体-已移到TOS.json` (filed); a drama with a marker file `work/封存` / `封存.md` / `片源截断.md` (declared cut or sealed: read-only); names listed in
--skip-list (one folder name a line). The skipped ones are counted and named in the last line, never silently dropped.

The first line says how many dramas are listed of how many; the last line carries the exact totals. Each suspected drama is listed with how long
nothing was written, the episode it stands at and the newest file. Reading file times only; exit code 0 always (the report is the product).
"""
import argparse
import datetime
import json
import os
import re
import sys
import time

WORKSPACE = "/var/lib/muse-cloud/workspace"
WRITABLE = ("episodes", "frames", "work", "final")
SEALED = ("封存", "封存.md", "片源截断.md", "片源截断·目录只读.md")


def newest(folder):
    """(mtime, path) of the newest file anywhere under `folder`, or (0, None)."""
    best = (0.0, None)
    stack = [folder]
    while stack:
        here = stack.pop()
        try:
            with os.scandir(here) as entries:
                for entry in entries:
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            stack.append(entry.path)
                        elif entry.is_file(follow_symlinks=False):
                            mtime = entry.stat(follow_symlinks=False).st_mtime
                            if mtime > best[0]:
                                best = (mtime, entry.path)
                    except OSError:
                        continue
        except OSError:
            continue
    return best


def episode_count(drama):
    found = [int(m.group(1)) for f in (os.listdir(os.path.join(drama, "episodes")) if os.path.isdir(os.path.join(drama, "episodes")) else [])
             if (m := re.match(r"第(\d+)集\.md$", f))]
    return max(found) if found else 0


def skip_reason(production, name, library, listed):
    """Why a folder is not a drama in production, or None."""
    if name.startswith(("_", ".")):
        return "辅助目录"
    if name in listed:
        return "在 --skip-list 里"
    path = os.path.join(production, name)
    if os.path.exists(os.path.join(path, "媒体-已移到TOS.json")):
        return "已入库（媒体已挪 TOS）"
    if os.path.isdir(os.path.join(library, re.sub(r"-\d+$", "", name))):
        return "已入库（剧本库里有）"
    if any(os.path.exists(os.path.join(path, marker)) or os.path.exists(os.path.join(path, "work", marker)) for marker in SEALED):
        return "已封存／片源截断"
    return None


def scan(production, library, hours, listed=(), now=None):
    """({"writing": [...], "stalled": [...], "skipped": [(name, why)]}); each drama is a dict."""
    now = now or time.time()
    out = {"writing": [], "stalled": [], "skipped": []}
    for name in sorted(os.listdir(production)):
        path = os.path.join(production, name)
        if not os.path.isdir(path):
            continue
        why = skip_reason(production, name, library, set(listed))
        if why:
            out["skipped"].append((name, why))
            continue
        latest = (0.0, None)
        for part in WRITABLE:
            found = newest(os.path.join(path, part))
            if found[0] > latest[0]:
                latest = found
        row = {"drama": name, "episode": episode_count(path), "latest": latest[1] and os.path.relpath(latest[1], path),
               "idle_minutes": round((now - latest[0]) / 60) if latest[0] else None}
        (out["stalled"] if latest[0] == 0 or now - latest[0] > hours * 3600 else out["writing"]).append(row)
    return out


def idle_text(minutes):
    if minutes is None:
        return "里面一个可写文件都没有"
    return f"{minutes // 60} 小时 {minutes % 60} 分钟没有新文件" if minutes >= 60 else f"{minutes} 分钟没有新文件"


def lines_of(result, hours, listed_limit=40):
    total = len(result["writing"]) + len(result["stalled"])
    stalled = sorted(result["stalled"], key=lambda r: -(r["idle_minutes"] or 10 ** 9))
    out = [f"本次列出 {min(len(stalled), listed_limit)} 部疑似停摆，完整 {len(stalled)} 部（在产 {total} 部）",
           f"# 在产剧停摆扫描（{datetime.datetime.now():%Y-%m-%d %H:%M}，超过 {hours:g} 小时没有新的 episodes／frames／work／final 文件算疑似停摆）",
           f"在产 {total} 部：在写 {len(result['writing'])} 部／疑似停摆 {len(stalled)} 部"]
    for row in stalled[:listed_limit]:
        out.append(f"- 《{row['drama']}》{idle_text(row['idle_minutes'])}，停在第 {row['episode']} 集；最新的文件：{row['latest'] or '无'}")
    if len(stalled) > listed_limit:
        out.append(f"（只列了前 {listed_limit} 部，实际 {len(stalled)} 部）")
    names = "、".join(f"{n}（{w}）" for n, w in result["skipped"][:8]) + ("…" if len(result["skipped"]) > 8 else "")
    out.append(f"合计：在产 {total} 部、在写 {len(result['writing'])} 部、疑似停摆 {len(stalled)} 部｜不计入 {len(result['skipped'])} 个文件夹" + (f"：{names}" if names else ""))
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description="在产剧停摆扫描（只报数，不拦）")
    ap.add_argument("production", nargs="?", default=os.path.join(WORKSPACE, "转写生产"))
    ap.add_argument("--library", help="剧本库目录；默认和转写生产同级的 剧本库")
    ap.add_argument("--hours", type=float, default=3.0)
    ap.add_argument("--skip-list")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)
    production = os.path.abspath(args.production)
    if not os.path.isdir(production):
        print(f"找不到 {production}", file=sys.stderr)
        return 0
    library = args.library or os.path.join(os.path.dirname(production), "剧本库")
    listed = []
    if args.skip_list:
        try:
            with open(args.skip_list, encoding="utf-8", errors="replace") as handle:
                listed = [line.strip() for line in handle if line.strip() and not line.startswith("#")]
        except OSError:
            listed = []
    result = scan(production, library, args.hours, listed)
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=1))
    else:
        print("\n".join(lines_of(result, args.hours)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
