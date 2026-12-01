"""Run the seven 1.3.7 cases on one checked-out candidate, offline, and keep private inputs outside Git."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
PRIVATE = "scripts/unattended-acceptance/private-cases.spec.ts"
IMAGE = "packages/jubian/tool-jubian/tests/tools.spec.ts"
ASSETS = "packages/jubian/tool-jubian/tests/asset-reference-review.spec.ts"
NATIVE = "packages/jubian/tool-jubian/tests/native.spec.ts"
WORKERS = "packages/jubian/tool-jubian/tests/generation-watch-ownership-process.spec.ts"
DISPATCH = "packages/jubian/tool-jubian/tests/generation-watch-dispatch.spec.ts"
HANDOFFS = {f"retains the independent paid send fence after loss of the ledger during {direction} handoff": direction
            for direction in ("parent-child", "child-parent", "child-child")}

# Exact selected assertions; unavailable or skipped assertions cannot turn a case green.
CASES = {
    "7359": ("素材选择报缺少渠道 ID", "历史请求、重建供应商快照", [(PRIVATE, "replays archived selection for 7359")]),
    "6943": ("素材选择报缺少渠道 ID", "历史请求、重建供应商快照", [(PRIVATE, "replays archived selection for 6943")]),
    "7241": ("preview reported valid scenes as out-of-episode; worker had no Workspace", "冻结分镜和资产清单、工作区重建夹具",
             [(PRIVATE, "replays frozen cards for 7241"), ("packages/session/session-coordinator/tests/routing-preconditions.spec.ts",
               "registers the folder of a worker created outside every Workspace so it can submit paid generation")]),
    "7315": ("普通生图停在项目绑定，工具接收全空人物参考字段也会失败", "历史请求、本地模拟传输",
             [(IMAGE, "replays ordinary image requests from the supplied archive"), ("packages/guard/drama-gate/tests/rules.spec.ts",
               "binds a script id to a project one grouping folder below the workshop")]),
    "EP34": ("旧字幕提前，疑点误入交付会造成返工", "历史媒体和逐词回执", [(PRIVATE, "replays archived EP34 subtitle timing")]),
    "same-name": ("同名的他集素材可能被选中", "合成反例、产品选源入口",
                  [(ASSETS, "uses the selected parent for same-name scenes and only resumes the repaired card")]),
    "workers": ("接单丢回包或丢账本后跨会话接手可能重付", "本地独立进程、真实账本；注入丢包、账本丢失和远端暂不可见",
                [(NATIVE, "reconciles a lost PUT response with a null episode id without sending again"),
                 (WORKERS, "shares the original key between single and batch paid entrypoints in different processes"),
                 (DISPATCH, "reads the recorded pack of a mixed batch while unreadable pause state bars new payment"),
                 (DISPATCH, "holds only the new package when the recovered reservation consumes the budget"),
                 (DISPATCH, "keeps a legacy send with no primary or retained reservation on read-only provider queries"),
                 *((DISPATCH, title) for title in HANDOFFS)]),
}


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, encoding="utf-8").strip()


def archive_calls(path: Path, project: int):
    """Never extract ZIP members or execute anything contained in the archive."""
    with ZipFile(path) as archive:
        entries = [row for row in archive.infolist() if row.filename == "session.v4.jsonl"]
        if len(entries) != 1 or entries[0].file_size > 64 * 1024 * 1024:
            raise ValueError("missing, duplicate or oversized session log")
        with archive.open(entries[0]) as stream:
            events = [json.loads(line) for line in stream]
    results = {ev["data"]["message"]["toolCallId"]: ev for ev in events if ev.get("type") == "tool/result"}
    rows = []
    for ev in events:
        if ev.get("type") != "tool/call":
            continue
        call = ev["data"]
        args = call["arguments"]
        if isinstance(args, str):
            try:
                args = json.loads(args)
            except ValueError:
                continue
        if not isinstance(args, dict) or str(args.get("script_id")) != str(project):
            continue
        r = results.get(call["callId"])
        if not r or not r["data"]["message"].get("isError"):
            continue
        parts = r["data"]["message"].get("content", [])
        result_text = " ".join(part.get("text", "") for part in parts if isinstance(part, dict))
        if project == 7315:
            matched = (call["name"] == "jubian_video" and args.get("method") == "image_generate"
                       and "没有说明它属于哪个项目" in result_text)
        else:
            matched = (call["name"] == "jubian_storyboard" and args.get("method") == "select_assets"
                       and "Incomplete material channel IDs" in result_text)
        if matched:
            rows.append({"seq": ev["seq"], "result_seq": r["seq"], "args": args})
    if not rows:
        raise ValueError(f"no matching failed calls with script_id={project}")
    with path.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    return rows, {"sha256": digest, "session": events[0]["id"],
                  "sequences": [[row["seq"], row["result_seq"]] for row in rows]}


def execute(suite, title, environment, temporary, output):
    result_file = temporary / "vitest-result.json"
    result_file.unlink(missing_ok=True)
    log = output.open("w", encoding="utf-8")
    try:
        run = subprocess.run(["node", str(ROOT / "node_modules/vitest/vitest.mjs"), "run", suite, "-t", title,
                              "--maxWorkers=1", "--testTimeout=120000", "--reporter=json", "--outputFile", str(result_file)],
                             cwd=ROOT, env=environment, stdout=log, stderr=subprocess.STDOUT, timeout=480)
    finally:
        log.close()
    if not result_file.is_file():
        return False, "test report missing"
    data = json.loads(result_file.read_text(encoding="utf-8-sig"))
    exact = [row for group in data.get("testResults", []) for row in group.get("assertionResults", [])
             if row.get("title") == title and row.get("status") == "passed"]
    return run.returncode == 0 and len(exact) == 1, f"{len(exact)} matching passed assertions; runner exited {run.returncode}"


def handoff_counts(path, direction):
    """Read each isolated transport's observed counts, including failed cases, without inferring missing data."""
    try:
        fields = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        fields = None
    if not isinstance(fields, dict) or fields.get("direction") != direction:
        return {"direction": direction, "verified": False}
    result = {"direction": direction}
    for key in ("original_puts", "new_package_puts"):
        if type(fields.get(key)) is int and fields[key] >= 0:
            result[key] = fields[key]
    result["verified"] = result.get("original_puts") == 1 and result.get("new_package_puts") == 1
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", type=Path, help="local JSON with 7359/6943/7315 ZIPs, 7241 project snapshot and EP34 archive")
    parser.add_argument("output", type=Path, help="new local report directory, outside the checkout")
    args = parser.parse_args()
    output = args.output.resolve()
    if output.is_relative_to(ROOT) or git("status", "--porcelain"):
        parser.error("use a clean candidate checkout and a report directory outside it")
    output.mkdir(parents=True, exist_ok=False)
    config = json.loads(args.inputs.read_text(encoding="utf-8-sig"))
    commit = git("rev-parse", "HEAD")
    report = {"candidate": commit, "tree": git("rev-parse", "HEAD^{tree}"), "status": "incomplete", "packaged_acceptance": "pending", "provider_network_calls": 0, "cases": {}}
    with tempfile.TemporaryDirectory(prefix="muse-offline-acceptance-") as temp:
        temporary = Path(temp)
        for key, (blocker, evidence, tests) in CASES.items():
            row = {"prior_stop": blocker, "evidence": evidence, "status": "incomplete",
                   "human_continue_in_replayed_step": None, "assertions": []}
            report["cases"][key] = row
            try:
                env = dict(os.environ, MUSE_ACCEPTANCE_RESULT=str(temporary / f"{key}.json"), MUSE_ACCEPTANCE_ARTIFACT_DIR=str(output))
                if key in {"7359", "6943", "7315"}:
                    calls, row["input"] = archive_calls(Path(config[key]), int(key))
                    fixture = temporary / f"calls-{key}.json"
                    fixture.write_text(json.dumps(calls, ensure_ascii=False), encoding="utf-8")
                    env["MUSE_ACCEPTANCE_INPUT"] = str(fixture)
                elif key in {"7241", "EP34"}:
                    env["MUSE_ACCEPTANCE_INPUT"] = str(Path(config[key]).resolve(strict=True))
                for i, (suite, title) in enumerate(tests):
                    test_env = env.copy()
                    direction = HANDOFFS.get(title)
                    if direction:
                        counters = temporary / f"handoff-{direction}.json"
                        test_env["MUSE_ACCEPTANCE_WORKER_RESULT"] = str(counters)
                    ok, detail = execute(suite, title, test_env, temporary, output / f"{key}-{i+1}.log")
                    if direction:
                        counts = handoff_counts(counters, direction)
                        row.setdefault("observed", {}).setdefault("handoffs", []).append(counts)
                        ok = ok and counts["verified"]
                    row["assertions"].append({"name": title, "passed": ok, "detail": detail})
                metrics = Path(env["MUSE_ACCEPTANCE_RESULT"])
                if key not in {"workers", "same-name"} and metrics.is_file():
                    row["observed"] = json.loads(metrics.read_text(encoding="utf-8"))
                if all(item["passed"] for item in row["assertions"]) and (key in {"workers", "same-name"} or "observed" in row):
                    row.update(status="passed", human_continue_in_replayed_step=False)
            except (OSError, KeyError, ValueError, subprocess.SubprocessError) as error:
                row["error"] = str(error)
            (output / "results.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    if git("rev-parse", "HEAD") != commit or git("status", "--porcelain"):
        raise RuntimeError("candidate changed during replay; discard report")
    passed = all(row["status"] == "passed" for row in report["cases"].values())
    report["status"] = "offline_passed" if passed else "incomplete"
    (output / "results.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    return int(not passed)


if __name__ == "__main__":
    raise SystemExit(main())
