#!/usr/bin/env python3
"""Tells a frame check that the frames of an episode are archived to TOS, not lost.

Since the owner's rule of 2026-11-30, a job on the server moves the frame pictures and audio of a drama that is in the
script library to TOS every hour. It writes `媒体-已移到TOS.json` into the drama folder (one entry per moved file: the path
it had, the TOS key, size and sums) and may leave `frames/<集>/已归档到TOS.txt` where the pictures were. A check that counts
the pictures of such an episode finds none, and used to report a failure that looked like lost work.

`archived(drama, episode)` says whether the pictures of one episode are in that list (or the episode folder holds the
marker file), with how many and when; `note(entry)` is the sentence a check prints for it; `EXIT_ARCHIVED` is the exit code
a check returns when nothing is wrong except that some pictures are in TOS. Reads files only.

  python3 tos_note.py <drama folder> [episode ...]      print what is archived
"""
import json
import os
import re
import sys

EXIT_ARCHIVED = 4
MANIFEST = "媒体-已移到TOS.json"
MARKER = "已归档到TOS.txt"
PICTURE = (".jpg", ".jpeg", ".png")
EPISODE_FOLDER = re.compile(r"/frames/(?:第(\d+)集|0*(\d+))/")

_cache = {}


def _manifest(drama):
    """{episode: {"names": {file name, ...}, "count": N}} plus moved_at and by, or None when the drama has no list."""
    path = os.path.join(drama, MANIFEST)
    try:
        stat = os.stat(path)
    except OSError:
        return None
    key = (path, stat.st_mtime_ns, stat.st_size)
    if key in _cache:
        return _cache[key]
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    episodes = {}
    for item in data.get("files") or []:
        file_path = (item.get("path") if isinstance(item, dict) else None) or ""
        if not file_path.lower().endswith(PICTURE):
            continue
        found = EPISODE_FOLDER.search(file_path.replace("\\", "/"))
        if not found:
            continue
        entry = episodes.setdefault(int(found.group(1) or found.group(2)), {"names": set(), "count": 0})
        entry["names"].add(os.path.basename(file_path))
        entry["count"] += 1
    info = {"episodes": episodes, "moved_at": str(data.get("moved_at") or ""), "by": str(data.get("by") or "")}
    _cache[key] = info
    return info


def _marker(drama, episode):
    folders = (f"{episode:04d}", f"第{episode}集", str(episode))
    return any(os.path.isfile(os.path.join(drama, "frames", folder, MARKER)) for folder in folders)


def archived(drama, episode):
    """None, or {"count": N or None, "names": set of picture names, "moved_at": "YYYY-MM-DD HH:MM", "marker": bool}."""
    info = _manifest(drama)
    entry = info["episodes"].get(episode) if info else None
    marker = _marker(drama, episode)
    if not entry and not marker:
        return None
    when = info["moved_at"][:16].replace("T", " ") if info else ""
    return {"count": entry["count"] if entry else None, "names": entry["names"] if entry else set(), "moved_at": when,
            "marker": marker}


def note(entry):
    """The sentence a check prints for an archived episode."""
    size = f"{entry['count']} 张" if entry.get("count") is not None else "张数见该集的 已归档到TOS.txt"
    when = f"，归档于 {entry['moved_at']}" if entry.get("moved_at") else ""
    return (f"本集帧图已按 11-30 规矩归档到 TOS（{size}{when}），不是丢失；取回方法见 media_restore.py"
            "（先 where 看原片，再 request 取回原片、现抽；要原样取回帧图找运维）")


def main(argv):
    if len(argv) < 2:
        print(__doc__)
        return 2
    drama = argv[1]
    info = _manifest(drama)
    if info is None:
        print(f"{drama} 没有 {MANIFEST}")
        return 0
    episodes = [int(x) for x in argv[2:]] or sorted(info["episodes"])
    for episode in episodes:
        entry = archived(drama, episode)
        print(f"第{episode}集：{note(entry)}" if entry else f"第{episode}集：不在归档清单里")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
