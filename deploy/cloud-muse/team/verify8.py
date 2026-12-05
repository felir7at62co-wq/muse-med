"""Check batch 8 against the live team right after apply; reads only. Run beside team_sprint.py and the before file:
python3 -I verify8.py before-<stamp>.json. Exits 1 when a Bot differs from what the apply wrote."""
import importlib.util
import json
import sys

RULE = "**云上 Muse 本身不归 Bot 改**"
SHARED = "**知识库**（/var/lib/muse-cloud/workspace/知识库/，怎么写看里面的 README.md）"
TECH = "**云上 Muse 的进程和部署不归你管**"


def without(text, start, end):
    """The text with [start, end) cut out."""
    return text[:start] + text[end:]


def as_planned(name, old, new, text):
    """Whether a Bot's live text is what the apply wrote: the rule once, right before the shared section, nothing else."""
    if text != new or text.count(RULE) != 1:
        return False
    rule_at = text.index(RULE)
    shared_at = text.find(SHARED, rule_at)
    if shared_at < 0 or text[:shared_at].rstrip("\n") != text[:shared_at][:-2]:
        return False
    rest = without(text, rule_at, shared_at)
    if name == "技术管理":
        return text.startswith(TECH) and rest[rest.index("\n\n") + 2:] == old
    return rest == old


spec = importlib.util.spec_from_file_location("t", "team_sprint.py")
t = importlib.util.module_from_spec(spec)
spec.loader.exec_module(t)
st, sch, bots = t.live()
steps = [s for s in json.load(open(sys.argv[1], encoding="utf-8"))["steps"] if s["op"] == "update-bot"]
bad = [s["bot"] for s in steps if not as_planned(s["bot"], s["old"], s["new"], (bots.get(s["bot"]) or {}).get("instructions") or "")]
print(f"设定：{len(steps)} 个 Bot，和 apply 写的一致 {len(steps) - len(bad)} 个；不一致：{bad}")
print(f"现在带红线段的 Bot {sum(RULE in (b.get('instructions') or '') for b in bots.values())} 个；"
      f"带共用段却没有红线段的：{sorted(n for n, b in bots.items() if SHARED in (b.get('instructions') or '') and RULE not in b['instructions'])}")
sys.exit(1 if bad else 0)
