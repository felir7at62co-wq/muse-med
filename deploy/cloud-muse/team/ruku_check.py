#!/usr/bin/env python3
"""One entry point for the checks before a transcribed drama goes into the script library (feedback ba7a9111, fa31775f, f483fe7e).

  python3 ruku_check.py <drama workspace> [--eps 1,3,5-9] [--skip frames,library,accept,band,must,words,body,qa] [--lib <library folder>] [--json]

It runs, in this order, and prints one report:
  frames   verify_frames.py: records against pictures, both ways (when that script is beside this one)
  library  verify_library.py: the library copy against episodes/. The library folder is `--lib`, by default `剧本库/<drama name>/`
           (the workspace folder's name without its trailing -<id>). A folder that is not there is reported as 未入库 with the path
           that was looked for, never as "0 episodes"; a folder that is there with no 第N集.md in it is reported as empty
  accept   accept_stat.py v1.4: one row per episode
  band     subtitle_band_check.py --all: rows that say no subtitle although the band has text (exact totals first and last)
  must     suspect_frames.py --must-check --verify: frames to open for who and what they wear. Names that the episode's qa note
           declares as extras ("群演类不进表：…「A／B」…") are listed apart as 已声明豁免 and do not count against the step
  words    ▲ lines that hold a shot-size word (feedback 6c2cb246): the drama's own `work/禁用词.txt` (one word a line, # starts a comment;
           the editor keeps it, the checker and the writers read the same one), else the default list. Each hit is listed with its line
           number, and one or more hits fail the step: "▲ 含景别词 N 处"
  body     ▲ lines against the frame record: names and a short list of main actions that one side has and the other lacks
  qa       qa/第N集-待核.md against the episode text: quoted lines that are not in the text, line references that do not exist,
           and the sentences that count things ("还有 N 处", "全部", "无一处") listed for a person to check

body and qa only list; they never judge and never edit. Nothing here edits a file (the band and must scripts save their complete
lists as `work/证据-<script>-<date>.txt`; every step prints exact totals however its list is cut). The files it reads (episodes, frame
records, qa notes, Word files) are fingerprinted before and after; when one changed meanwhile the run is repeated once and,
if it still changes, the report says which files were being written by someone else.

Exit code: 0 every step passed or only has things for a person to look at, 1 a step failed, 2 the drama could not be read,
4 no step failed but the frames of some episodes are archived to TOS (the owner's 11-30 rule), so the frames step could not
count them: that is not lost work (see tos_note.py and media_restore.py).
"""
import argparse
import glob
import hashlib
import json
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
EXIT_ARCHIVED = 4  # verify_frames.py: nothing wrong, but the frames of some episodes are archived to TOS (tos_note.py)
WORKSPACE = "/var/lib/muse-cloud/workspace"
STEPS = ("frames", "library", "accept", "band", "must", "words", "body", "qa")
# shot-size words that must not be in a ▲ line (the same list the feedback named); a drama's work/禁用词.txt replaces it
DEFAULT_BAN = ("近景", "中景", "远景", "全景", "特写", "景别", "机位", "空镜")
ACTIONS = ("巴掌", "耳光", "拥抱", "摔门", "敬酒", "下跪", "泼酒", "泼水", "撕毁", "掐住", "亲吻")
NAME_SPLIT = re.compile(r"[、，,；;\s]+")
QUOTE = re.compile(r"[「“\"]([^」”\"]{5,80})[」”\"]")
LINE_REF = re.compile(r"第\s*(\d+)\s*集[^\n。；;]{0,6}?第\s*(\d+)\s*行")
COUNT_WORDS = re.compile(r"[^。\n]*(?:还有\s*[\d一二三四五六七八九十]+\s*处|全部|无一处|没有一处|仅有\s*[\d一二三四五六七八九十]+\s*处|只有\s*[\d一二三四五六七八九十]+\s*处)[^。\n]*")
PUNCT = re.compile(r"[\s，。！？、；：,.!?;:\"“”‘’「」『』（）()—…\-]+")


def find_tool(name):
    for folder in (HERE, os.path.join(WORKSPACE, "tools"), os.path.join(WORKSPACE, "转写生产", "tools"), os.path.join(HERE, "..", "转写生产", "tools")):
        path = os.path.join(folder, name)
        if os.path.exists(path):
            return path
    return None


def docx_python():
    found = sorted(glob.glob("/opt/muse/cloud/runtime/primary-runtime-*/dependencies/python/bin/python3"))
    return found[-1] if found else sys.executable


def run(cmd, timeout=900):
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    return p.returncode, (p.stdout or "") + (p.stderr or "")


def episodes_of(root):
    out = {}
    folder = os.path.join(root, "episodes")
    for f in sorted(os.listdir(folder)) if os.path.isdir(folder) else []:
        m = re.match(r"第(\d+)集\.md$", f)
        if m:
            with open(os.path.join(folder, f), encoding="utf-8", errors="replace") as handle:
                out[int(m.group(1))] = handle.read()
    return out


def fingerprint(root):
    """sha256 of every file the checks read, keyed by relative path."""
    out = {}
    for pattern in ("episodes/第*集.md", "frames/第*集-逐帧记录.md", "qa/第*集-*.md", "final/第*集.docx", "outline/人物表.json"):
        for path in sorted(glob.glob(os.path.join(root, pattern))):
            with open(path, "rb") as handle:
                out[os.path.relpath(path, root)] = hashlib.sha256(handle.read()).hexdigest()[:16]
    return out


def parse_eps(text, available):
    if not text:
        return sorted(available)
    wanted = set()
    for part in text.split(","):
        if "-" in part:
            a, b = part.split("-", 1)
            wanted.update(range(int(a), int(b) + 1))
        elif part.strip():
            wanted.add(int(part))
    return sorted(wanted & set(available))


def cast_names(root, ep_text):
    """Names of the 人物 lines of one episode and their aliases from outline/人物表.json: name -> words that mean the person."""
    names = []
    for line in ep_text.splitlines():
        if line.startswith("人物："):
            for n in NAME_SPLIT.split(line[3:].strip()):
                n = re.sub(r"[（(].*", "", n)
                if n and n not in names:
                    names.append(n)
    table = {}
    path = os.path.join(root, "outline", "人物表.json")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
        for c in data.get("characters", []) if isinstance(data, dict) else []:
            if isinstance(c, dict) and c.get("name"):
                table[c["name"]] = {c["name"], *[a for a in c.get("aliases", []) if isinstance(a, str) and a]}
    if table:
        names = [n for n in names if any(n in words for words in table.values())]
    return {n: next((w for w in table.values() if n in w), {n}) for n in names}


def table_names(root):
    """Main characters of outline/人物表.json: name -> words that mean the person; {} when there is no table."""
    path = os.path.join(root, "outline", "人物表.json")
    if not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as handle:
        data = json.load(handle)
    return {c["name"]: {c["name"], *[a for a in c.get("aliases", []) if isinstance(a, str) and a]}
            for c in (data.get("characters", []) if isinstance(data, dict) else []) if isinstance(c, dict) and c.get("name")}


def library_path(root, lib):
    """The library folder of the drama: `--lib` when given, else `剧本库/<name>/` with the name of the workspace folder minus -<id>."""
    if lib:
        return os.path.abspath(lib)
    by_name = os.path.join(WORKSPACE, "剧本库", re.sub(r"-\d+$", "", os.path.basename(root)))
    sys.path.insert(0, HERE)
    try:
        import verify_library   # one place maps a source folder to its library folder (feedback fe0a6d25)
    except ImportError:
        return by_name
    found, _note = verify_library.library_of(root, os.path.join(WORKSPACE, "剧本库"))
    return found or by_name


def step_script(name, root, eps, args):
    """Runs one of the sibling scripts; returns (status, summary lines)."""
    if name == "frames":
        tool = find_tool("verify_frames.py")
        if tool is None:
            return "skip", ["verify_frames.py 不在本机"]
        code, out = run([sys.executable, tool, root] + (["--only", ",".join(map(str, eps))] if args.eps else []))
        lines = out.strip().splitlines()
        if code == EXIT_ARCHIVED:
            return "archived", [l.strip() for l in lines if l.startswith(("📦", "  第", "  （", "ℹ️"))][:14]
        return ("ok" if code == 0 else "fail"), lines[-6:]
    if name == "library":
        tool = find_tool("verify_library.py")
        if tool is None:
            return "skip", ["verify_library.py 不在本机"]
        lib = library_path(root, args.lib)
        if not os.path.isdir(lib):
            near = sorted(d for d in os.listdir(os.path.dirname(lib)) if os.path.basename(lib)[:2] in d)[:5] if os.path.isdir(os.path.dirname(lib)) else []
            return "skip", [f"未入库（未找到该路径：{lib}）" + (f"；名字相近的有：{'、'.join(near)}，要查哪个用 --lib 指过去" if near else "")]
        count = len([f for f in os.listdir(lib) if re.match(r"^第\d+集\.md$", f)])
        if count == 0:
            return "review", [f"库路径存在，但里面没有 第N集.md：{lib}（不是没入库，是这个目录里一集都没有；路径对不对要人看）"]
        code, out = run([sys.executable, tool, lib])
        return ("ok" if code == 0 else "fail"), out.strip().splitlines()[-6:]
    if name == "accept":
        tool = find_tool("accept_stat.py")
        if tool is None:
            return "skip", ["accept_stat.py 不在本机"]
        code, out = run([docx_python(), tool, root] + ([str(min(eps)), str(max(eps))] if args.eps and eps else []))
        lines = out.strip().splitlines()
        status = "ok" if code == 0 else "fail"
        review = [l for l in lines if l.startswith("待人核")]
        if status == "ok" and review:
            status = "review"
        rows = [l for l in lines if re.match(r"^\d+\s", l) and not l.rstrip().endswith("OK") and "口径内" not in l and "待人核" not in l]
        return status, [l for l in lines if l.startswith(("FAIL", "待人核"))] + rows[:12]
    if name == "band":
        tool = find_tool("subtitle_band_check.py")
        if tool is None:
            return "skip", ["subtitle_band_check.py 不在本机"]
        code, out = run([sys.executable, tool, root] + (list(map(str, eps)) if args.eps else ["--all"]) + ["--times", "--max-list", "12"])
        lines = out.strip().splitlines()
        status = {0: "ok", 1: "fail", 2: "review"}.get(code, "fail")
        first = [l for l in lines if l.startswith(("本次列出", "合计："))]
        listed = [l for l in lines if l.startswith(("注：", "   疑似", "   弱", "   时间对不上"))][:16]
        return status, first[:1] + listed + first[1:] + [l for l in lines if l.startswith("结论")]
    if name == "must":
        tool = find_tool("suspect_frames.py")
        if tool is None:
            return "skip", ["suspect_frames.py 不在本机"]
        code, out = run([sys.executable, tool, root, "--must-check", "--verify", "--json"] + sum((["--ep", str(e)] for e in eps), []) if args.eps else [sys.executable, tool, root, "--must-check", "--verify", "--json"])
        try:
            data = json.loads(out)
        except ValueError:
            return "fail", out.strip().splitlines()[-4:]
        missing = data.get("missing_review", {})
        t = data.get("totals", {})
        notes = [f"第{e['episode']}集：人物行里有、人物表里没有：{'、'.join(e['not_in_table'])}" for e in data["episodes"] if e["not_in_table"]]
        notes += [f"第{e['episode']}集：人物表里有、记录里一次没写：{'、'.join(e['not_in_record'])}" for e in data["episodes"] if e["not_in_record"]]
        exempt = [f"第{e['episode']}集：{'、'.join(e['exempt'])}（豁免（群演），qa 里写了「群演类不进表」）" for e in data["episodes"] if e.get("exempt")]
        absent = [f"第{ep}集：回帧核对.md 里还没有 {len(frames)} 帧（如 {frames[0]}）" for ep, frames in sorted(missing.items(), key=lambda kv: int(kv[0]))]
        lines = [f"合计：共 {t.get('episodes', len(data['episodes']))} 集，要打开 {t.get('frames', 0)} 帧｜回帧核对.md 缺 {sum(len(v) for v in missing.values())} 帧（{len(missing)} 集）"
                 f"｜人物行表外 {sum(len(e['not_in_table']) for e in data['episodes'])} 个名字｜表里有记录没写 {sum(len(e['not_in_record']) for e in data['episodes'])} 个名字"
                 f"｜已声明豁免 {sum(len(e.get('exempt', [])) for e in data['episodes'])} 个名字（不计入）"]
        lines += absent[:16] + ([f"（缺帧的集只列了前 16 集，实际 {len(absent)} 集）"] if len(absent) > 16 else []) + notes[:10]
        lines += ([f"（表外或漏记的名字只列了前 10 条，实际 {len(notes)} 条）"] if len(notes) > 10 else [])
        return ("fail" if missing else "review" if notes else "ok"), lines, exempt
    raise ValueError(name)


def ban_words(root):
    """(words, where they come from): the drama's `work/禁用词.txt`, else the default list."""
    try:
        with open(os.path.join(root, "work", "禁用词.txt"), encoding="utf-8", errors="replace") as handle:
            words = [line.strip() for line in handle if line.strip() and not line.strip().startswith("#")]
    except OSError:
        words = []
    if words:
        return words, "work/禁用词.txt"
    return list(DEFAULT_BAN), "默认词表（这部剧没有 work/禁用词.txt）"


def step_words(root, eps, episodes):
    """▲ lines that hold a word of the ban list, with their line numbers; any hit fails the step."""
    words, source = ban_words(root)
    hits = []
    for ep in eps:
        for number, line in enumerate(episodes.get(ep, "").splitlines(), 1):
            found = [w for w in words if line.startswith("▲") and w in line]
            if found:
                hits.append(f"第{ep}集 第{number}行：含「{'、'.join(found)}」（{line[:36]}…）")
    summary = f"▲ 含景别词 {len(hits)} 处（词表：{source}，{len(words)} 个词）"
    return ("fail" if hits else "ok"), [summary] + hits[:40] + ([f"（只列了前 40 处，实际 {len(hits)} 处）"] if len(hits) > 40 else [])


def step_body(root, eps, episodes):
    """▲ lines against the frame record, by names and a short list of main actions; lists only."""
    sys.path.insert(0, HERE)
    import subtitle_band_check as band
    lines = []
    for ep in eps:
        record = os.path.join(root, "frames", f"第{ep}集-逐帧记录.md")
        if ep not in episodes or not os.path.exists(record):
            continue
        rows, _ = band.read_record(record)
        descs = " ".join(r["desc"] for r in rows)
        acts = [l for l in episodes[ep].splitlines() if l.startswith("▲")]
        body = "\n".join(acts)
        cast = cast_names(root, episodes[ep])
        for name, words in cast.items():
            mentions = sum(body.count(w) for w in words)
            in_rec = any(w in descs for w in words)
            if mentions >= 2 and not in_rec:
                first = next(l for l in acts if any(w in l for w in words))
                lines.append(f"第{ep}集 正文有记录无：▲行提到「{name}」{mentions} 次，本集逐帧记录一次没写（{first[:40]}…）")
        for name, words in table_names(root).items():
            if any(w in descs for w in words) and not any(w in episodes[ep] for w in words):
                lines.append(f"第{ep}集 记录有正文无：记录写了「{name}」，本集正文里一次没有")
        for word in ACTIONS:
            in_body, in_rec = word in body, word in descs
            if in_body and not in_rec:
                first = next(l for l in acts if word in l)
                lines.append(f"第{ep}集 正文有记录无：动作「{word}」（{first[:40]}…）")
            if in_rec and not in_body:
                lines.append(f"第{ep}集 记录有正文无：动作「{word}」")
    return ("review" if lines else "ok"), lines


def step_qa(root, eps, episodes):
    """qa notes against the episode text; lists only."""
    lines = []
    flat = {ep: PUNCT.sub("", text) for ep, text in episodes.items()}
    for ep in eps:
        path = os.path.join(root, "qa", f"第{ep}集-待核.md")
        if not os.path.exists(path):
            continue
        with open(path, encoding="utf-8", errors="replace") as handle:
            qa = handle.read()
        for line in qa.splitlines():
            for q in QUOTE.findall(line):
                if re.search(r"台词|字幕|原话|原句|原文", line) and PUNCT.sub("", q) not in flat.get(ep, ""):
                    lines.append(f"第{ep}集 qa 引的原文不在本集正文里：「{q[:30]}」")
        for m in LINE_REF.finditer(qa):
            n, row = int(m.group(1)), int(m.group(2))
            if n not in episodes:
                lines.append(f"第{ep}集 qa 提到第 {n} 集第 {row} 行：没有这一集")
            elif row > len(episodes[n].splitlines()):
                lines.append(f"第{ep}集 qa 提到第 {n} 集第 {row} 行：这一集只有 {len(episodes[n].splitlines())} 行")
        for m in COUNT_WORDS.finditer(qa):
            lines.append(f"第{ep}集 qa 里数东西的话（请人核）：{m.group(0).strip()[:60]}")
    return ("review" if lines else "ok"), lines


def report(root, eps, args, episodes):
    results = []
    for step in STEPS:
        if step in args.skip:
            continue
        rest = []
        try:
            if step == "body":
                status, lines = step_body(root, eps, episodes)
            elif step == "qa":
                status, lines = step_qa(root, eps, episodes)
            elif step == "words":
                status, lines = step_words(root, eps, episodes)
            else:
                status, lines, *rest = step_script(step, root, eps, args)
        except (subprocess.TimeoutExpired, OSError) as error:
            status, lines, rest = "fail", [f"没跑成：{error}"], []
        results.append({"step": step, "status": status, "lines": lines, **({"exempt": rest[0]} if rest and rest[0] else {})})
    return results


def main():
    ap = argparse.ArgumentParser(description="入库前的检查：一个入口，一页报告")
    ap.add_argument("drama")
    ap.add_argument("--eps")
    ap.add_argument("--skip", default="")
    ap.add_argument("--lib", help="剧本库里这部剧的目录；不给就用 剧本库/<剧目录名去掉 -编号>/")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    args.skip = {s for s in args.skip.split(",") if s}
    root = os.path.abspath(args.drama)
    episodes = episodes_of(root)
    if not episodes:
        print(f"{root}/episodes 下没有 第N集.md", file=sys.stderr)
        return 2
    eps = parse_eps(args.eps, episodes)
    before = fingerprint(root)
    results = report(root, eps, args, episodes)
    attempts = 1
    after = fingerprint(root)
    if after != before:
        attempts = 2
        before = after
        episodes = episodes_of(root)
        results = report(root, eps, args, episodes)
        after = fingerprint(root)
    changing = sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k))
    failed = any(r["status"] == "fail" for r in results)
    out = {"drama": os.path.basename(root), "episodes": len(eps), "attempts": attempts, "changing": changing, "results": results}
    if args.json:
        print(json.dumps(out, ensure_ascii=False, indent=1))
    else:
        label = {"ok": "过", "fail": "不过", "review": "待人核", "skip": "跳过", "archived": "帧图已归档到TOS（不是丢失）"}
        print(f"# 入库检查：{out['drama']}（{len(eps)} 集）")
        if attempts == 2:
            print("读的时候文件变了一次，已整段重跑。")
        if changing:
            print(f"读到别人正在改：{'、'.join(changing[:6])}{'…' if len(changing) > 6 else ''}；这些文件的结果不可靠，等写完再跑。")
        print("\n| 检查 | 结果 |\n| --- | --- |")
        for r in results:
            print(f"| {r['step']} | {label[r['status']]}（{len(r['lines'])} 条）|")
        for r in results:
            if r["lines"]:
                print(f"\n## {r['step']}（{label[r['status']]}）")
                print("\n".join("- " + l for l in r["lines"][:30]))
                if len(r["lines"]) > 30:
                    print(f"- （还有 {len(r['lines']) - 30} 条，用 --json 看全部）")
        for r in results:
            if r.get("exempt"):
                print(f"\n## {r['step']}：已声明豁免（不计入上面的结果）")
                print("\n".join("- " + l for l in r["exempt"][:30]))
        print("\n「待人核」只列不挡，对不对要人看图、看正文；脚本没改任何文件。能对着原片或逐帧记录确认的才改，确认不了的原样留给人核，不要为了消掉清单去改正文。")
    if failed:
        return 1
    return EXIT_ARCHIVED if any(r["status"] == "archived" for r in results) else 0


if __name__ == "__main__":
    sys.exit(main())
