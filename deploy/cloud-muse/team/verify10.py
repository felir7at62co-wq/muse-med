"""Check batch 10 against the live team right after apply; reads only. Run beside team_sprint.py and the before file:
python3 -I verify10.py before-<stamp>.json. Exits 1 when the Bot differs from what the apply wrote."""
import importlib.util
import json
import sys

RULE = "- 跨集核对（`cross_episode`）每 5 集做一次"
OLD = "，再做跨集核对（`cross_episode`）。"

spec = importlib.util.spec_from_file_location("t", "team_sprint.py")
t = importlib.util.module_from_spec(spec)
spec.loader.exec_module(t)
st, sch, bots = t.live()
steps = [s for s in json.load(open(sys.argv[1], encoding="utf-8"))["steps"] if s["op"] == "update-bot"]
bad = []
for s in steps:
    text = (bots.get(s["bot"]) or {}).get("instructions") or ""
    if text != s["new"] or text.count(RULE) != 1 or OLD in text:
        bad.append(s["bot"])
print(f"第 10 批：{len(steps)} 个 Bot，和 apply 写的不一致：{bad}")
sys.exit(1 if bad else 0)
