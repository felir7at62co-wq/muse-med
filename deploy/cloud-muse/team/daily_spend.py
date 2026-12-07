#!/usr/bin/env python3
"""Estimate one Beijing day's model spend of cloud Muse from its session logs, for the morning report.

Sums the `usage` of every `assistant/message` event whose time falls on that day, in every Session log written since the
day began, and prices it. It only reads files.

  python3 daily_spend.py [--day YYYY-MM-DD] [--cap <元>] [--json]

`--day` defaults to yesterday. Prices are 元 per million tokens and default to the deepseek list prices the sprint plan
uses: input 1.2, cache read 0.024, output 4.8, half price from 22:00 to 08:00. The report gives the daytime-price figure
beside the estimate of what was charged; both are numbers for people and Agents to read, not a limit, and `--cap` only
adds a comparison when given. Sessions whose folder names a remake work directory (改编) are also summed on their own.
"""
import argparse
import datetime
import json
import os
import re
import subprocess
import sys

SESSIONS = "/var/lib/muse-cloud/home/sessions"
TZ = datetime.timezone(datetime.timedelta(hours=8))


def group_of(folder):
    """Session folders spell non-ASCII characters as `~XXXX` hex code points."""
    name = re.sub(r"~([0-9A-F]{4,5})", lambda m: chr(int(m.group(1), 16)), folder)
    return "改编" if "改编" in name else "转写" if "转写" in name else "其他"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--day", help="YYYY-MM-DD, Beijing time; default yesterday")
    ap.add_argument("--sessions", default=SESSIONS)
    ap.add_argument("--input", type=float, default=1.2)
    ap.add_argument("--cache-read", type=float, default=0.024)
    ap.add_argument("--output", type=float, default=4.8)
    ap.add_argument("--night-factor", type=float, default=0.5, help="price factor from 22:00 to 08:00")
    ap.add_argument("--cap", type=float, default=None, help="optional reference figure in 元 at daytime price to compare with")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
    if a.day:
        day = datetime.datetime.strptime(a.day, "%Y-%m-%d").replace(tzinfo=TZ)
    else:
        day = datetime.datetime.now(TZ).replace(hour=0, minute=0, second=0, microsecond=0) - datetime.timedelta(days=1)
    start, end = day.timestamp() * 1000, (day + datetime.timedelta(days=1)).timestamp() * 1000
    totals = {}
    files = 0
    for root, _dirs, names in os.walk(a.sessions):
        if "session.v4.jsonl.zstd" not in names:
            continue
        path = os.path.join(root, "session.v4.jsonl.zstd")
        if os.path.getmtime(path) * 1000 < start:
            continue
        files += 1
        group = group_of(os.path.relpath(path, a.sessions).split(os.sep)[0])
        proc = subprocess.Popen(["zstdcat", "--", path], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        for line in proc.stdout:
            if b'"assistant/message"' not in line or b'"usage"' not in line:
                continue
            try:
                event = json.loads(line)
            except ValueError:
                continue
            t = event.get("time") or 0
            usage = (event.get("data") or {}).get("usage")
            if event.get("type") != "assistant/message" or not usage or not start <= t < end:
                continue
            hour = datetime.datetime.fromtimestamp(t / 1000, TZ).hour
            night = hour >= 22 or hour < 8
            for g in (group, "全部"):
                s = totals.setdefault(g, {"calls": 0, "input": 0, "cacheRead": 0, "output": 0, "day_price": 0.0, "charged": 0.0})
                cost = (usage.get("inputTokens", 0) * a.input + usage.get("cacheReadTokens", 0) * a.cache_read
                        + usage.get("outputTokens", 0) * a.output) / 1e6
                s["calls"] += 1
                s["input"] += usage.get("inputTokens", 0)
                s["cacheRead"] += usage.get("cacheReadTokens", 0)
                s["output"] += usage.get("outputTokens", 0)
                s["day_price"] += cost
                s["charged"] += cost * (a.night_factor if night else 1)
        proc.wait()
    label = day.strftime("%m-%d")
    if a.json:
        print(json.dumps({"day": day.strftime("%Y-%m-%d"), "files": files, "cap": a.cap, "groups": totals}, ensure_ascii=False))
        return
    all_ = totals.get("全部")
    if all_ is None:
        print(f"{label} 没有模型调用记录（读了 {files} 个会话）")
        return
    ref = f"（参考 {a.cap:.0f}）" if a.cap is not None else ""
    print(f"{label} 花费：按白天价 {all_['day_price']:.0f} 元{ref}，夜间半价后约 {all_['charged']:.0f} 元；"
          f"{all_['calls']} 次调用，输入 {all_['input'] / 1e6:.1f}M、缓存读 {all_['cacheRead'] / 1e6:.0f}M、输出 {all_['output'] / 1e6:.1f}M tokens")
    for g in ("转写", "改编", "其他"):
        if g in totals:
            print(f"  {g}：白天价 {totals[g]['day_price']:.0f} 元，{totals[g]['calls']} 次")
    if a.cap is not None and all_["day_price"] > a.cap:
        print(f"  比参考多 {all_['day_price'] - a.cap:.0f} 元")


if __name__ == "__main__":
    sys.exit(main())
