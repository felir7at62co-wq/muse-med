"""Check batch 9 against the live team right after apply; reads only. Run beside team_sprint.py and the before file:
python3 -I verify9.py before-<stamp>.json. Exits 1 when a Bot or schedule differs from what the apply wrote."""
import datetime
import importlib.util
import json
import sys

PARA = "**今日计划文件**"
RULE = "**云上 Muse 本身不归 Bot 改**"

spec = importlib.util.spec_from_file_location("t", "team_sprint.py")
t = importlib.util.module_from_spec(spec)
spec.loader.exec_module(t)
st, sch, bots = t.live()
steps = json.load(open(sys.argv[1], encoding="utf-8"))["steps"]
bad = []
for s in steps:
    if s["op"] == "update-bot":
        text = (bots.get(s["bot"]) or {}).get("instructions") or ""
        if text != s["new"] or text.count(PARA) != 1 or not text.index(PARA) < text.index(RULE):
            bad.append(s["bot"])
    elif s["op"] == "schedule-recreate":
        new, old = s["new"], s["old"]
        live = [x for x in sch["tasks"] if x["title"] == new["title"] and x["status"] == "active"]
        owner = bots[new["target_bot"]]["id"]
        if (len(live) != 1 or live[0]["prompt"] != new["prompt"] or live[0].get("botId") != owner
                or live[0].get("kind") != "daily" or live[0]["time"][:5] != new["when"]["time"]
                or any(x["id"] == old["id"] and x["status"] == "active" for x in sch["tasks"])):
            bad.append(new["title"])
    elif s["op"] == "schedule-create":
        new = s["new"]
        live = [x for x in sch["tasks"] if x["title"] == new["title"] and x["status"] == "active"]
        due = datetime.datetime.fromisoformat(new["when"]["at"])
        if (len(live) != 1 or live[0].get("kind") != "at" or live[0]["prompt"] != new["prompt"]
                or datetime.datetime.fromisoformat(live[0]["scheduledAt"].replace("Z", "+00:00")) != due):
            bad.append(new["title"])
print(f"第 9 批：{len(steps)} 步，和 apply 写的不一致：{bad}")
sys.exit(1 if bad else 0)
