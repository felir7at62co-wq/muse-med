#!/usr/bin/env python3
"""Weekly rule check for cloud Muse's Bot settings and skills. Read-only: it prints a summary and writes nothing.

Run it as root on the cloud server through ssh standard input, so that nothing is installed or left on disk:

    ssh root@<server> 'python3 -' < deploy/cloud-muse/team/rule_audit.py

It reads the Bot state file (settings and skills) and the `before-*.json` files that team_sprint.py keeps under
`/opt/muse/cloud/operations/team-sprint-20261204/`, never a key, token or cookie. It answers six questions:

1. Which paragraphs are copied into several Bot settings, and which copies have drifted from the rest?
2. Which sentences start alike in several settings or skills but are written differently (one rule, several wordings)?
3. Which workspace paths named in a setting or skill do not exist (files that are made on demand are not counted)?
4. Which model names, prices and per-model numbers are written into a setting or skill, where the gateway's model catalog
   should hold them?
5. Which sentences only announce that an old rule is void?
6. Which sentences did the oldest saved version of a setting have that the current one does not, with no line in
   `转写监督/规范变更记录.md` saying where it went?
"""
import collections
import difflib
import glob
import json
import os
import re
import sys

STATE = "/var/lib/muse-cloud/home/bot/state.json"
OPS = "/opt/muse/cloud/operations/team-sprint-20261204"
WORKSPACE = "/var/lib/muse-cloud/workspace"
CHANGE_LOG = "转写监督/规范变更记录.md"

# Files and folders that Bots make when they need them, so a missing one is not stale.
MADE_ON_DEMAND = ("考后待写", "待考写法", "技能改动", "盲评暂停", "技能提议日报", "技能原件", "规范变更记录", "技能对照",
                  "换梗与市场", "考后/学习", "今日额度/计划卡", "今日额度/改编", "考务/AB", "考场/AB", "规矩体检")
PATH = re.compile(r"(?:/var/lib/muse-cloud/workspace/|/var/lib/muse-cloud/home/bot/workspace/)?"
                  r"((?:转写监督|转写生产|剧本库|知识库|今日额度|学习集|考务|tools|考场|成绩单)/[^\s`'\"）)，。、；:：<>（*]+)")
MODEL = re.compile(r"deepseek-[\w.\-]+|gpt-[\w.\-]+|gemini-[\w.\-]+|kimi-[\w.\-]+|glm-[\w.\-]+|seedance[\w.\-]*|veo[\w.\-]*|"
                   r"可灵|kling|即梦|sora|hailuo|海螺|SD ?\d(?:\.\d)?", re.I)
MONEY = re.compile(r"[¥￥]\s?\d[\d.,]*|\d+(?:\.\d+)?\s?元(?!素)")
VOID = re.compile(r"都作废|已作废|不再适用|已过时|已废弃|旧笔记里")


def norm(text):
    """Text without spaces, Markdown marks and bullets, for comparing wording."""
    return re.sub(r"[\s*`#>\-]+", "", text)


def sentences(text, shortest=24):
    """The sentences and list lines of `text` of at least `shortest` characters."""
    return [s.strip() for s in re.split(r"[。\n；]", text) if len(norm(s)) >= shortest]


def load_docs(state):
    """Every Bot setting and every skill of the Bot state as (kind, name, text); tools have no text."""
    docs = [("设定", b.get("name", ""), b.get("instructions") or "") for b in state.get("bots", {}).values()]
    items = state.get("capabilities", {}).get("items", {})
    for c in (items.values() if isinstance(items, dict) else items):
        if c.get("kind") == "skill":
            docs.append(("技能", c.get("name", ""), c.get("content") or ""))
    return docs


def repeated_paragraphs(docs, shortest=60, copies=3):
    """Paragraphs of Bot settings that appear in `copies` or more settings: [(copies, chars, text, [names])], largest first."""
    found = collections.defaultdict(lambda: [None, set()])
    for kind, name, text in docs:
        if kind != "设定":
            continue
        for para in re.split(r"\n\s*\n", text):
            if len(norm(para)) >= shortest:
                row = found[norm(para)]
                row[0] = row[0] or para.strip()
                row[1].add(name)
    rows = [(len(names), len(text), text, sorted(names)) for text, names in found.values() if len(names) >= copies]
    return sorted(rows, key=lambda r: (-r[0] * r[1], r[2]))


def drifted_paragraphs(docs, shortest=60, head=16, minority=2, majority=3):
    """Paragraphs that start alike in several settings, where one wording is in at least `majority` settings and another in
    `minority` or fewer: [(start of the paragraph, [(copies, [names]) per wording])] — one rule copied from one source that a
    few settings no longer match."""
    heads = collections.defaultdict(lambda: collections.defaultdict(set))
    shown = {}
    for kind, name, text in docs:
        if kind != "设定":
            continue
        for para in re.split(r"\n\s*\n", text):
            key = norm(para)
            if len(key) >= shortest:
                heads[key[:head]][key].add(name)
                shown.setdefault(key[:head], para.strip())
    rows = []
    for start, variants in heads.items():
        counts = [len(v) for v in variants.values()]
        if len(variants) > 1 and max(counts) >= majority and min(counts) <= minority:
            rows.append((shown[start], sorted(((len(v), sorted(v)) for v in variants.values()), reverse=True)))
    return sorted(rows, key=lambda r: -sum(c for c, _ in r[1]))


def similar_sentences(docs, head=14, ratio=0.6):
    """Sentences that start alike in two or more documents and differ in wording:
    [(an original sentence, wordings, [document names])], widest first."""
    starts = collections.defaultdict(lambda: collections.defaultdict(set))
    shown = {}
    for kind, name, text in docs:
        for s in sentences(text):
            key = norm(s)
            starts[key[:head]][key].add(f"{kind}:{name}")
            shown.setdefault(key[:head], s)
    rows = []
    for start, variants in starts.items():
        if len(variants) < 2:
            continue
        keys = list(variants)
        if min(difflib.SequenceMatcher(None, keys[0], k).quick_ratio() for k in keys[1:]) < ratio:
            continue
        who = sorted(set().union(*variants.values()))
        if len(who) >= 2:
            rows.append((shown[start], len(variants), who))
    return sorted(rows, key=lambda r: (-len(r[2]), r[0]))


def missing_paths(docs, root=None, on_demand=MADE_ON_DEMAND):
    """Workspace paths named in a setting or skill that do not exist: {path: [document names]}."""
    root = root or WORKSPACE
    named = collections.defaultdict(set)
    for kind, name, text in docs:
        for m in PATH.finditer(text):
            path = m.group(1).rstrip(".,;")
            if "YYYY" not in path:
                named[path].add(f"{kind}:{name}")
    gone = {}
    for path, who in named.items():
        base = re.split(r"[<*{]", path)[0]
        if not os.path.exists(os.path.join(root, base)) and not any(mark in path for mark in on_demand):
            gone[path] = sorted(who)
    return gone


def model_facts(docs):
    """Model names and money amounts written into a setting or skill: {text: [document names]}."""
    found = collections.defaultdict(set)
    for kind, name, text in docs:
        for m in list(MODEL.finditer(text)) + list(MONEY.finditer(text)):
            found[m.group(0).strip()].add(f"{kind}:{name}")
    return {k: sorted(v) for k, v in found.items()}


def voided_notes(docs):
    """Sentences that announce an old rule is void: [(document, sentence)]."""
    return [(f"{kind}:{name}", s[:110]) for kind, name, text in docs for s in sentences(text, 12) if VOID.search(s)]


def lost_sentences(oldest, current, change_log="", shortest=24):
    """Sentences the oldest saved setting had that the current one lacks, unless the change log names where they went:
    {name: [sentences]}. `oldest` and `current` map a Bot name to its setting text."""
    moved = norm(change_log)
    lost = {}
    for name, old in oldest.items():
        now = norm(current.get(name, ""))
        gone = [s for s in sentences(old, shortest) if norm(s) not in now and norm(s)[:12] not in moved]
        if gone:
            lost[name] = gone
    return lost


def oldest_settings(ops=None):
    """The first saved text of each Bot's setting in team_sprint.py's before-*.json files: {Bot name: text}."""
    oldest = {}
    for path in sorted(glob.glob(os.path.join(ops or OPS, "**", "before-*.json"), recursive=True)):
        try:
            with open(path, encoding="utf-8") as f:
                steps = json.load(f).get("steps", [])
        except (OSError, ValueError):  # an unreadable record is skipped; the others still count
            continue
        for step in steps:
            if step.get("op") == "update-bot" and isinstance(step.get("old"), str):
                oldest.setdefault(step.get("bot"), step["old"])
    return oldest


def cut(text, n=90):
    """`text` on one line, at most `n` characters."""
    one = re.sub(r"\s+", " ", text).strip()
    return one if len(one) <= n else one[:n - 1] + "…"


def report(docs, oldest, change_log, root=None):
    """The summary as printable lines."""
    out = []
    settings = [t for k, _, t in docs if k == "设定"]
    skills = [t for k, _, t in docs if k == "技能"]
    out.append(f"== 总览：{len(settings)} 只 Bot 设定共 {sum(len(t) for t in settings)} 字；{len(skills)} 条技能共 {sum(len(t) for t in skills)} 字")
    reps = repeated_paragraphs(docs)
    extra = sum((c - 1) * n for c, n, _, _ in reps)
    out.append(f"== 1 整段重复（≥60 字、≥3 只设定）：{len(reps)} 段，去掉每段第一份多出 {extra} 字")
    out += [f"   {c} 只 × {n} 字：{cut(t, 60)}" for c, n, t, _ in reps[:8]]
    drift = drifted_paragraphs(docs)
    out.append(f"== 1b 抄自同一处、少数几只已和多数不一样：{len(drift)} 组")
    out += [f"   「{cut(h, 36)}」各写法的份数 {[c for c, _ in v]}；少数派：{'、'.join(sum((n for c, n in v if c <= 2), [])[:6])}" for h, v in drift[:8]]
    sim = similar_sentences(docs)
    out.append(f"== 2 开头相同、写法不同的句子（一条规矩多种写法）：{len(sim)} 处")
    out += [f"   「{cut(s, 36)}」{n} 种写法，出现在 {len(w)} 处：{'、'.join(w[:4])}" for s, n, w in sim[:8]]
    gone = missing_paths(docs, root)
    out.append(f"== 3 指向不存在的工作区路径（按需建的不算）：{len(gone)} 个")
    out += [f"   {p} ← {'、'.join(w[:3])}" for p, w in sorted(gone.items(), key=lambda x: -len(x[1]))[:10]]
    facts = model_facts(docs)
    out.append(f"== 4 写进设定或技能里的模型名、钱数：{len(facts)} 种")
    out += [f"   {k} ← {'、'.join(w[:3])}" for k, w in sorted(facts.items(), key=lambda x: -len(x[1]))[:10]]
    void = voided_notes(docs)
    out.append(f"== 5 只宣布旧规矩作废的句子：{len(void)} 句")
    out += [f"   {d}：{s}" for d, s in void[:8]]
    lost = lost_sentences(oldest, {n: t for k, n, t in docs if k == "设定"}, change_log)
    out.append(f"== 6 最早存档的设定里有、现在没有、变更记录也没写去向的句子：{sum(len(v) for v in lost.values())} 句，涉及 {len(lost)} 只 Bot（派剧、撤剧换掉的正常更替也会列出）")
    out += [f"   {n}：{len(v)} 句，例：{cut(v[0], 70)}" for n, v in sorted(lost.items(), key=lambda x: -len(x[1]))[:8]]
    return out


def main():
    with open(STATE, encoding="utf-8") as f:
        state = json.load(f)
    try:
        with open(os.path.join(WORKSPACE, CHANGE_LOG), encoding="utf-8") as f:
            change_log = f.read()
    except OSError:  # no change log yet: every missing sentence is listed
        change_log = ""
    print("\n".join(report(load_docs(state), oldest_settings(), change_log)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
