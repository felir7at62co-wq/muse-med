"""Check the batch 8 patch against the live team right after apply; reads only. Run beside team_sprint.py and the before
file: python3 -I verify8b.py before-<stamp>.json. Exits 1 when a Bot differs from what the apply wrote."""
import importlib.util
import json
import sys

RULE = "**云上 Muse 本身不归 Bot 改**"
FILES = "- 不改这三处的文件：/var/lib/muse-cloud/home/profiles/、/etc/systemd/、/opt/muse/cloud/。只读可以。"
LINE = "- 不读 /proc/<pid>/environ、不打印环境变量；要看配置用 --dump-config 或问运维。"

spec = importlib.util.spec_from_file_location("t", "team_sprint.py")
t = importlib.util.module_from_spec(spec)
spec.loader.exec_module(t)
st, sch, bots = t.live()
steps = [s for s in json.load(open(sys.argv[1], encoding="utf-8"))["steps"] if s["op"] == "update-bot"]
bad = []
for s in steps:
    text = (bots.get(s["bot"]) or {}).get("instructions") or ""
    if text != s["new"] or text.count(LINE) != 1 or FILES + "\n" + LINE not in text or text.replace("\n" + LINE, "", 1) != s["old"]:
        bad.append(s["bot"])
with_rule = [n for n, b in bots.items() if RULE in (b.get("instructions") or "")]
print(f"第 8 批补丁：{len(steps)} 个 Bot，和 apply 写的一致 {len(steps) - len(bad)} 个；不一致：{bad}")
print(f"带红线段的 Bot {len(with_rule)} 个，其中有 environ 那条的 {sum(LINE in bots[n]['instructions'] for n in with_rule)} 个")
sys.exit(1 if bad else 0)
