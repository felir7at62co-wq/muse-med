#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按用户本机的「+++交付模板」组装**整部剧**的交付目录。

一个项目一份模板：`<项目>\\delivery\\` 本身就是模板的 9 个目录骨架，不是每集一套。
每跑一次就是把一集追加/更新进同一个 `00成片\\`（`01.mp4`、`02.mp4`……）；
`01主角\\`、`02海报\\`、`05剧本&简介\\` 是整部剧只放一次的东西。

只做归集：读项目里的成片、主角图、海报、原剧本与简介，写出到交付目录。
不生成图片、不调剧变、不重渲成片、不改上游产物；模板目录只读。

内部控制文件放在 <项目>\\_probe\\delivery-config\\，不放交付根污染结构：
  _confirmed_episodes.json（门禁账本）、confirmed-films.json（母版映射）、
  film-reviews.json（成片审查登记，video-review 技能按母版 SHA-256 登记；交付钩子只提示不拦截）、
  主角.json、简介.txt
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import uuid
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'tweet-drama-core' / 'scripts'))
from video_bans import check_videos

# A console child of a windowless parent would otherwise open its own visible console.
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
TEMPLATE = Path(__file__).resolve().parents[1] / "assets" / "template.json"
SKELETON = json.loads(TEMPLATE.read_text(encoding="utf-8"))
OURS = {"00成片", "01主角", "02海报", "05剧本&简介"}
# 不由本流水线填：显式跳过并打印，不往里塞东西
NOT_OURS = {
    "03资产": "用户口径：不用管（资产图只进 01主角）",
    "04精彩片段": "用户口径：不用管",
    "06AI工程文件": "用户口径：不用管",
    "07剪映工程截图": "用户口径：不用管",
    "08第X集是付费点": "用户口径：不用管",
}
SYNOPSIS_LIMIT = 200  # 去空白后的字符数；必须严格少于
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp"}
POSTER_HINT = ("海报", "poster")
FILM_RE = re.compile(r"(?:0[1-9]|[1-9][0-9]{1,3})\.mp4")  # 集号 1–9999，仅个位数补零


def die(msg: str) -> None:
    print(f"[失败] {msg}", file=sys.stderr)
    raise SystemExit(2)


def config_dir(project: Path) -> Path:
    return project / "_probe" / "delivery-config"


def find_ffprobe() -> str | None:
    for env in ("MUSE_FFPROBE_EXECUTABLE", "DSH_FFPROBE", "FFPROBE_PATH"):
        p = os.environ.get(env)
        if p and Path(p).is_file():
            return p
    found = shutil.which("ffprobe")
    if found:
        return found
    for env in ("MUSE_FFMPEG_EXECUTABLE", "FFMPEG_PATH"):
        p = os.environ.get(env)
        if p:
            cand = Path(p).with_name("ffprobe.exe" if os.name == "nt" else "ffprobe")
            if cand.is_file():
                return str(cand)
    return None


def probe(path: Path, ffprobe: str | None) -> dict:
    """读成片的真实分辨率、帧率、时长与码率；读不到就如实记录，不猜。"""
    if not ffprobe:
        return {"ok": False, "error": "找不到 ffprobe（设 MUSE_FFPROBE_EXECUTABLE 或加进 PATH）"}
    try:
        out = subprocess.run(
            [ffprobe, "-v", "error", "-select_streams", "v:0",
             "-show_entries", "stream=width,height,r_frame_rate:format=duration,bit_rate",
             "-of", "json", str(path)],
            capture_output=True, text=True, encoding="utf-8", timeout=120, check=True,
            creationflags=NO_WINDOW,
        ).stdout
        data = json.loads(out)
        st = (data.get("streams") or [{}])[0]
        num, _, den = (st.get("r_frame_rate") or "0/1").partition("/")
        return {
            "ok": True,
            "width": st.get("width"),
            "height": st.get("height"),
            "fps": round(float(num) / float(den or 1), 3),
            "duration_s": round(float(data["format"]["duration"]), 3),
            "bit_rate_bps": int(data["format"].get("bit_rate") or 0),
        }
    except Exception as exc:  # ffprobe 的失败模式很多，原样带出去
        return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}


def read_config(project: Path, name: str) -> dict:
    path = config_dir(project) / name
    if not path.is_file():
        die(
            f"缺少内部控制文件 {path}。\n"
            f"      这些文件放在 _probe\\delivery-config\\，不放交付根——交付根只放模板的 9 个目录。"
        )
    return json.loads(path.read_text(encoding="utf-8"))


def check_gate(project: Path, episode: int) -> dict:
    """门禁：只有用户确认通过的集才组装交付。没登记就不碰磁盘。"""
    confirmed = read_config(project, "_confirmed_episodes.json")
    for rec in confirmed.get("confirmed", []):
        if int(rec.get("episode", -1)) == episode:
            return rec
    listed = [r.get("episode") for r in confirmed.get("confirmed", [])]
    die(
        f"第 {episode} 集不在确认记录里（已登记：{listed or '空'}）。\n"
        f"      门禁：只有用户确认通过的集才组装交付。\n"
        f"      用户说“第{episode}集过了”之后，才在 "
        f"_probe\\delivery-config\\_confirmed_episodes.json 追加 "
        f'{{"episode": {episode}, "confirmed_by": "用户", "date": "YYYY-MM-DD"}}。'
    )


def film_candidates(project: Path, episode: int) -> str:
    """列出 export 下这一集的全部候选，供拒绝时报告——只报不挑。"""
    export = project / "export"
    hits: set[Path] = set()
    if export.is_dir():
        for tag in {f"第{episode}集", f"第{episode:02d}集"}:  # 剧名里两种写法都有
            hits.update(p for p in export.glob(f"*{tag}*.mp4") if p.is_file())
    cands = sorted(p.name for p in hits)
    if not cands:
        return f"\n      export 下也没有第 {episode} 集的候选。"
    return (
        f"\n      export 下第 {episode} 集的候选（{len(cands)} 个，脚本不挑，请人工指定）："
        + "".join(f"\n        - {c}" for c in cands)
    )


REVIEW_FIELDS = ("picture", "audio", "subtitle", "spec")


def episode_warnings(project: Path, episode: int, digest: str) -> list[str]:
    """Collect scoped data only. A mismatched project, episode or optional output hash contributes no warnings."""
    def load(path):
        try:
            if not path.resolve().is_relative_to(project.resolve()) or path.stat().st_size > 1024 * 1024:
                return {}
            value = json.loads(path.read_text(encoding="utf-8-sig"))
            return value if isinstance(value, dict) else {}
        except (OSError, UnicodeError, ValueError, RuntimeError):
            return {}

    def identity(value):
        return str(value) if type(value) in (int, str) and re.fullmatch(r"[1-9][0-9]*", str(value)) else None

    items = []
    report = load(config_dir(project) / "episode-reviews" / f"{episode:02d}" / f"{digest}.json")
    if report.get("episode") == f"{episode:02d}" and report.get("sha256") == digest and isinstance(report.get("pending"), list):
        items.extend(report["pending"])
    directory = project / "video_tasks" / "episode-warnings" / f"EP{episode:02d}"
    notes = [load(directory.with_suffix(".json"))]
    config = load(project / "project_config.json")
    script_ids = {identity(config[k]) for k in ("jubian_script_id", "script_id") if k in config}
    manifest = project / "episode_packages" / f"{episode:02d}" / "package.json"
    package_sha = None
    if directory.is_dir() and directory.resolve().is_relative_to(project.resolve()):
        if manifest.is_file() and manifest.resolve().is_relative_to(project.resolve()) and manifest.stat().st_size <= 8 * 1024 * 1024:
            package_sha = hashlib.sha256(manifest.read_bytes()).hexdigest()
        for file in sorted(directory.glob("*.json")):
            if re.fullmatch(r"[a-f0-9]{64}", file.stem) and not file.is_symlink() and file.stat().st_size <= 1024 * 1024:
                data = file.read_bytes()
                if hashlib.sha256(data).hexdigest() == file.stem:
                    notes.append(load(file))
    for extra in notes:
        if (script_ids == {identity(extra.get("script_id"))} and None not in script_ids
            and type(extra.get("episode")) in (str, int) and str(extra["episode"]) in {str(episode), f"{episode:02d}"}
            and all(extra.get(k, digest) == digest for k in ("output_sha256", "sha256"))
            and extra.get("package_sha256", package_sha) == package_sha
            and isinstance(extra.get("warnings"), list)):
            items.extend(extra["warnings"])
    return list(dict.fromkeys(s.strip() for s in items if isinstance(s, str) and s.strip()))


def film_review_notice(project: Path, episode: int, master: Path, digest: str) -> dict:
    """交付钩子（提示性）：成片交付前提醒用 video-review 技能审查母版。

    只提示不拦截：登记缺失、登记 SHA 与当前母版不符、或有维度未核完时，
    打印醒目提醒并写进组装报告，不阻止组装——自动化流水线不会因此停下。
    用户确认（_confirmed_episodes.json / confirmed-films.json）仍是不变的交付依据。
    """
    reviews_path = config_dir(project) / "film-reviews.json"
    notice = dict(registered=False, path=str(reviews_path))
    if not reviews_path.is_file():
        notice["notice"] = (
            f"第 {episode} 集没有成片审查登记（{reviews_path}）。\n"
            f"      交付前请用 video-review 技能审查该集母版（画面/声音/字幕/规格）并登记；脚本不拦截交付。"
        )
        return notice
    try:
        reviews = json.loads(reviews_path.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        notice["notice"] = (
            f"成片审查登记不可读（{reviews_path}：{error}）。\n"
            f"      请修复或重新用 video-review 技能登记；脚本不拦截交付。"
        )
        return notice
    films = reviews.get("films") if isinstance(reviews, dict) else None
    if not isinstance(films, dict):
        notice["notice"] = (
            f"成片审查登记格式错误（{reviews_path}）：顶层要是对象且含 films 映射。\n"
            f"      请按 video-review 技能说明重新登记；脚本不拦截交付。"
        )
        return notice
    entry = next((films[k] for k in (f"{episode:02d}", str(episode)) if k in films), None)
    if entry is None:
        notice["notice"] = (
            f"第 {episode} 集没有成片审查登记（已登记：{sorted(films) or '空'}）。\n"
            f"      交付前请用 video-review 技能审查该集母版并登记；脚本不拦截交付。"
        )
        return notice
    if not isinstance(entry, dict):
        notice["notice"] = (
            f"{reviews_path} 里第 {episode} 集的登记要是对象：{entry!r}。\n"
            f"      请按 video-review 技能说明重新登记；脚本不拦截交付。"
        )
        return notice
    problems: list[str] = []
    source = entry.get("source")
    declared = entry.get("sha256")
    if isinstance(declared, str):
        declared = declared.lower()
    if not isinstance(source, str) or not source.strip():
        problems.append("source 缺失")
    else:
        try:
            # Windows can return an invalid path from non-strict resolve().
            if "\0" in source:
                raise ValueError("source contains a NUL character")
            source.encode("utf-8")
            reviewed_source = (project / source).resolve()
        except (OSError, ValueError, UnicodeError) as error:
            problems.append(f"source 无法解析（{type(error).__name__}）")
        else:
            if reviewed_source != master.resolve():
                problems.append(f"登记的 source 与本次母版不一致（登记 {source}）")
    if not isinstance(declared, str) or not re.fullmatch("[0-9a-f]{64}", declared):
        problems.append("sha256 缺失或格式不对")
    elif declared != digest:
        problems.append("登记 SHA-256 与当前母版字节不一致（母版已变，审查已过期）")
    if entry.get("reviewed") is not True:
        problems.append("reviewed 不是 true")
    for field in REVIEW_FIELDS:
        if not isinstance(entry.get(field), str) or entry[field] not in {"ok", "issues"}:
            problems.append(f"{field} 还是 unverified 或缺失")
    if problems:
        notice["notice"] = (
            f"成片审查登记有问题：{'；'.join(problems)}。\n"
            f"      交付前请用 video-review 技能重新审查该集母版并更新登记；脚本不拦截交付。"
        )
        return notice
    notice["registered"] = True
    notice["entry"] = entry
    return notice


def episode_review(project: Path, episode: int, digest: str) -> dict | None:
    """Read the staged verdict for these exact bytes, independently of their filename."""
    path = config_dir(project) / "episode-reviews" / f"{episode:02d}" / f"{digest}.json"
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, OSError) as error:
        die(f"第 {episode} 集逐集复核报告不可读：{error}")
    if (not isinstance(data, dict) or data.get("episode") != f"{episode:02d}"
            or data.get("sha256") != digest or data.get("version") != 1
            or not isinstance(data.get("pending"), list)
            or data.get("status") not in {"verified", "needs_review", "repair_required"}):
        die(f"第 {episode} 集逐集复核报告无效：{path}")
    return data


def receipt_pending(receipt: dict) -> list:
    """Keep both picture-review and speech-review findings from a staging receipt."""
    return [*receipt.get("content_review", {}).get("pending", []), *receipt.get("speech_pending", [])]


def candidate_from_receipt(project: Path, episode: int, path: Path) -> dict:
    """Return a staged preview only, without creating formal delivery files or choosing a master."""
    if re.fullmatch(r"[0-9a-f]{64}\.json", path.name):
        digest = path.stem
        expected = config_dir(project) / "episode-reviews" / f"{episode:02d}" / path.name
        if path.resolve() != expected.resolve():
            die("逐集报告与当前项目和集号不符。")
        state = episode_review(project, episode, digest)
        if not state or not isinstance(state.get("working_output"), str):
            die("缺少本次工作候选的逐集报告。")
        source = Path(state["working_output"]).resolve()
        if not source.is_relative_to(project) or not source.is_file() or check_videos(project, [source])[str(source)] != digest:
            die("工作候选已移动或改变，请重新复验。")
        return {"episode": episode, "status": state["status"], "video": str(source), "pending": state["pending"],
                "next": "保留本集报告，继续可独立制作的集"}
    if path.name != "成片与草稿回执.json" or not path.resolve().is_relative_to(project):
        die("待审片需要当前项目 stage_delivery 返回的回执。")
    try:
        receipt = json.loads(path.read_text(encoding="utf-8"))
        video = path.parent / "01_可交付视频" / f"第{episode:02d}集.mp4"
        if (receipt["status"] != "candidate" or receipt["episode"] != f"{episode:02d}"
                or Path(receipt["video"]).resolve() != video.resolve()
                or not video.resolve().is_relative_to(project) or not video.is_file()):
            die("待审片的集号、路径或状态不符。")
        digest = check_videos(project, [video])[str(video.resolve())]
        if digest != receipt["sha256"]:
            die("待审片已变化，请重新复验。")
        review = episode_review(project, episode, digest)
        return {"episode": episode, "status": "candidate", "video": str(video.resolve()),
                "pending": review["pending"] if review else receipt_pending(receipt), "next": "继续下一集制作"}
    except (KeyError, ValueError, TypeError, AttributeError, OSError) as error:
        die(f"待审片回执不可读：{error}")


def pending_for_staged_master(project: Path, episode: int, master: Path, digest: str, review: dict | None) -> list:
    """Bind a staging receipt to the selected output; a legacy pending verdict follows identical bytes."""
    selected = master.resolve()
    directory = master.parent if master.parent.name == "01_可交付视频" else selected.parent
    if directory.name != "01_可交付视频":
        return []
    canonical = directory / f"第{episode:02d}集.mp4"
    path = directory.parent / "成片与草稿回执.json"
    if selected == canonical.resolve():
        return candidate_from_receipt(project, episode, path)["pending"]
    if review is not None or not path.resolve().is_relative_to(project):
        return []
    # Earlier versions could write pending items only to the staging receipt. A renamed copy
    # keeps those items, even if the original file has moved. Another edit has its own review.
    try:
        receipt = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return []
    if (not isinstance(receipt, dict) or receipt.get("sha256") != digest
            or receipt.get("episode") != f"{episode:02d}" or receipt.get("status") != "candidate"):
        return []
    try:
        if Path(receipt["video"]).resolve() != canonical.resolve():
            return []
        return receipt_pending(receipt)
    except (KeyError, ValueError, TypeError, AttributeError, OSError) as error:
        die(f"第 {episode} 集同版候选回执不可读，请重新复验：{error}")


def confirmed_film_entry(project: Path, episode: int):
    """读取该集的明确母版映射。"""
    mapping = config_dir(project) / "confirmed-films.json"
    if not mapping.is_file():
        die(
            f"缺少成片确认映射 {mapping}。\n"
            f"      用户确认的是该集的具体母版文件，不是一个集号——脚本不替你挑母版。\n"
            '      写法：{"films": {"01": "export\\\\<剧名>_第01集_成片.mp4"}}'
            + film_candidates(project, episode)
        )
    films = json.loads(mapping.read_text(encoding="utf-8")).get("films", {})
    entry = next((films[k] for k in (f"{episode:02d}", str(episode)) if k in films), None)
    if entry is None:
        die(
            f"{mapping} 的 films 里没有第 {episode} 集（现有：{sorted(films) or '空'}）。\n"
            f"      确认过具体母版才登记；脚本不替你挑。" + film_candidates(project, episode)
        )
    return entry


def pick_master(project: Path, episode: int, entry=None) -> tuple[Path, dict]:
    """确定已登记的母版，并核查本次读取的确切字节版本。"""
    if entry is None:
        entry = confirmed_film_entry(project, episode)
    source = entry.get("source") if isinstance(entry, dict) else entry
    if not isinstance(source, str) or not source:
        die(f'films["{episode:02d}"] 要是路径字符串，或含 source 的对象：{entry!r}')
    master = Path(source)
    if not master.is_absolute():
        master = project / master
    if not master.is_file():
        die(
            f"映射指向的母版不存在：{master}\n"
            f'      films["{episode:02d}"] = {source!r}' + film_candidates(project, episode)
        )
    hashes = check_videos(project, [master])
    digest = hashes[str(master.resolve())]
    if isinstance(entry, dict) and "sha256" in entry and entry["sha256"] != digest:
        die(f"第 {episode} 集母版字节与确认的 SHA-256 不符，请核对实际导出版本：{master}")
    staged = episode_review(project, episode, digest)
    if staged is not None and (staged["status"] != "verified" or staged["pending"]):
        die(f"第 {episode} 集保留候选，正式交付前请完成本版复核：" + "；".join(map(str, staged["pending"])))
    pending = pending_for_staged_master(project, episode, master, digest, staged)
    if pending:
        die(f"第 {episode} 集候选仍待人工复核：" + "；".join(map(str, pending)))
    review = film_review_notice(project, episode, master, digest)
    if review.get("registered"):
        row = review["entry"]
        technical = {"subtitle_timing", "double_subtitle", "embedded_subtitles", "wrong_episode", "cross_episode"}
        issues = row.get("issues")
        defects = [issue for issue in (issues if isinstance(issues, list) else []) if isinstance(issue, dict)
                   and issue.get("item") in technical and issue.get("status") == "confirmed"]
        if defects or row.get("subtitle") == "issues":
            die(f"第 {episode} 集母版记录了明确缺陷，请局部修复并复验：" + json.dumps(defects, ensure_ascii=False))
    review["warnings"] = episode_warnings(project, episode, digest)
    review["source_sha256"] = digest
    return master, review


@contextmanager
def film_publish_lock(path: Path):
    """Serialize the final per-episode commit and release the lock on exit or crash."""
    if path.is_symlink():
        raise ValueError(f"交付锁是链接：{path}")
    with path.open("a+b") as lock:
        if os.name == "nt":
            import msvcrt
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            yield
        finally:
            if os.name == "nt":
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(lock, fcntl.LOCK_UN)


def publish_film(project: Path, episode: int, master: Path, target: Path, digest: str, entry) -> None:
    """Publish only a complete, still-approved copy and preserve a previous delivery on failure."""
    try:
        with tempfile.TemporaryDirectory(prefix=f".muse-publish-{episode:02d}-", dir=target.parent.parent,
                                         ignore_cleanup_errors=True) as work:
            staged = Path(work) / target.name
            shutil.copy2(master, staged)
            staged_hash = check_videos(project, [staged])[str(staged.resolve())]
            if staged_hash != digest:
                die(f"第 {episode} 集复制期间母版版本变化，未替换已交付文件。")
            with film_publish_lock(config_dir(project) / f".publish-{episode:02d}.lock"):
                if confirmed_film_entry(project, episode) != entry:
                    die(f"第 {episode} 集确认映射已更新，未替换已交付文件。请重读确认后再试。")
                os.replace(staged, target)
    except (OSError, ValueError) as error:
        die(f"第 {episode} 集成片发布失败，未替换已交付文件：{error}")


def editor_library(local: Path) -> Path:
    """Use only the current editor's existing library; never change its settings or index."""
    home = local / "JianyingPro" / "User Data"
    settings = home / "Config" / "globalSetting"
    if not local.is_absolute() or settings.stat().st_size > 262144:
        raise ValueError("无法确认剪映设置")
    section = re.search(r"(?ms)^\[General\]\s*$(.*?)(?=^\[|\Z)", settings.read_text(encoding="utf-8-sig"))
    values = re.findall(r"(?m)^currentCustomDraftPath=(.*)$", section[1]) if section else []
    if len(values) != 1:
        raise ValueError("未能唯一确定剪映草稿库")
    value = values[0].strip()
    root = Path(value.replace("\\\\", "\\")) if value else home / "Projects" / "com.lveditor.draft"
    if not root.is_absolute() or not root.is_dir() or root.resolve() != root:
        raise ValueError("剪映草稿库不可用")
    return root


def publish_editor_draft(project: Path, episode: int, master: Path, digest: str, library: Path) -> Path:
    """Make one editable library entry from the approved staged pair, retaining project media."""
    base = master.parent.parent
    if (not base.is_relative_to(project) or master != base / "01_可交付视频" / f"第{episode:02d}集.mp4"
            or master.resolve() != master or library.is_relative_to(base) or project.is_relative_to(library)):
        raise ValueError("需要项目内已归档的同版成片和草稿")
    receipt = json.loads((base / "成片与草稿回执.json").read_text(encoding="utf-8-sig"))
    draft = Path(receipt["draft"])
    if (receipt["version"] != 1 or receipt["status"] != "candidate" or receipt["episode"] != f"{episode:02d}"
            or receipt["sha256"] != digest or Path(receipt["video"]) != master
            or draft.parent != base / "02_剪映草稿" or draft.resolve() != draft):
        raise ValueError("同版草稿回执不匹配")
    proof_path = draft / "muse-episode-source.json"
    if proof_path.resolve() != proof_path:
        raise ValueError("草稿来源回执指向其他位置")
    proof = proof_path.read_bytes()
    if hashlib.sha256(proof).hexdigest() != receipt["draft_source_sha256"]:
        raise ValueError("草稿来源已变化")
    source = json.loads(proof)
    if source["episode"] != receipt["episode"] or not source["materials"]:
        raise ValueError("草稿集号或素材记录缺失")
    for item in source["materials"]:
        media = Path(item["path"])
        if not media.is_absolute() or not media.resolve().is_relative_to(project) or not media.is_file():
            raise ValueError("草稿引用的项目素材不可用")
    config = json.loads((project / "project_config.json").read_text(encoding="utf-8-sig"))
    title = config["project_bible"]["title"].strip()
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', " ", title).strip(" .")
    if not name:
        raise ValueError("未找到有效剧名")
    target = library / f"{name}第{episode}集"
    marker = ".muse-delivery.json"
    identity = {"project": str(project), "video": digest, "source": receipt["draft_source_sha256"]}
    if target.exists():
        if (target.resolve() == target and (target / marker).is_file()
                and json.loads((target / marker).read_bytes()) == identity
                and all((target / file).is_file() for file in ("draft_content.json", "draft_meta_info.json"))):
            return target
        raise ValueError(f"已有同名草稿，未覆盖：{target}")
    hashes = {item["path"]: item["sha256"] for item in source["files"]}
    with tempfile.TemporaryDirectory(dir=library, prefix=".muse-stage-") as temp:
        output = Path(temp) / "draft"
        output.mkdir()
        for file in ("draft_content.json", "draft_meta_info.json"):
            native = draft / file
            if native.resolve() != native:
                raise ValueError("草稿文件指向其他位置")
            data = native.read_bytes()
            if hashlib.sha256(data).hexdigest() != hashes[file]:
                raise ValueError(f"归档后草稿已变化：{file}")
            if file == "draft_meta_info.json":
                meta = json.loads(data)
                meta.update(draft_name=target.name, draft_fold_path=target.as_posix(),
                            draft_root_path=library.as_posix(), draft_id=str(uuid.uuid4()).upper())
                data = json.dumps(meta, ensure_ascii=False).encode()
            (output / file).write_bytes(data)
        (output / marker).write_text(json.dumps(identity), encoding="utf-8")
        output.rename(target)
    return target


def pick_leads(project: Path) -> list[dict]:
    """主角按 _probe\\delivery-config\\主角.json 的人工声明取（整部剧只放一次）。

    项目里没有任何机器可读的性别字段（assets_manifest.json 的 state_or_costume 是服装描述，
    角色名也不带性别），所以性别必须由人声明一次；脚本不从文件名或文案猜，声明不全就报错。
    """
    decl = config_dir(project) / "主角.json"
    if not decl.is_file():
        die(
            f"缺少主角声明 {decl}。\n"
            f"      01主角 必须一男一女，性别得有人说了算——脚本不从文件名或文案猜。\n"
            '      写法：{"male": ["lead_陆沉舟_asset83749_material81322.png"], '
            '"female": ["lead_沈知意_asset81677_material79284.png"]}'
        )
    data = json.loads(decl.read_text(encoding="utf-8"))
    pool = {p.name: p for p in (project / "assets").rglob("lead_*.png") if p.is_file()}
    leads: list[dict] = []
    for gender, key in (("男", "male"), ("女", "female")):
        names = data.get(key) or []
        if not names:
            die(f"主角声明缺 {key}（{gender}）——01主角 必须一男一女：{decl}")
        for name in names:
            if name not in pool:
                die(
                    f"主角声明里的 {key}「{name}」在 assets 下找不到。\n"
                    f"      现有 lead_*.png：{sorted(pool) or '无'}"
                )
            leads.append({"path": pool[name], "gender": gender})
    if len(leads) > 2:
        print(f"[提示] 主角图 {len(leads)} 张（男女双主全放）。")
    return leads


def pick_posters(project: Path) -> list[Path]:
    """整部剧的海报（不是每集海报），6 个比例：1:1、16:9、9:16、2:3、3:4、7:10。有就放。"""
    hits: set[Path] = set()
    for root in (project / "export", project / "assets"):
        if not root.is_dir():
            continue
        for p in root.rglob("*"):
            if p.is_file() and p.suffix.lower() in IMAGE_EXT and any(h in p.name.lower() for h in POSTER_HINT):
                hits.add(p)
    return sorted(hits)


def pick_synopsis(project: Path) -> tuple[bytes, int]:
    """简介主本按字节原样分发（不做换行转换，交付副本与主本逐字节相同）。"""
    master = config_dir(project) / "简介.txt"
    if not master.is_file():
        die(f"缺少简介主本 {master}。先在项目里起草一份（中文、去空白后少于 {SYNOPSIS_LIMIT} 字）。")
    raw = master.read_bytes()
    count = len(re.sub(r"\s", "", raw.decode("utf-8")))
    if count >= SYNOPSIS_LIMIT:
        die(f"简介 {count} 字，必须少于 {SYNOPSIS_LIMIT} 字（按去空白字符数算）：{master}")
    return raw, count


def pick_original_script(project: Path) -> list[Path]:
    src = project / "source" / "original"
    files = sorted(p for p in src.rglob("*") if p.is_file()) if src.is_dir() else []
    if not files:
        die(f"找不到原剧本：{src} 下没有文件。")
    return files


def sync_dir(target_dir: Path, targets: dict[str, Path], label: str) -> None:
    """把目录同步成 targets 声明的那些文件：多的删掉并打印，少的补上。"""
    target_dir.mkdir(exist_ok=True)
    for stale in sorted(p for p in target_dir.iterdir() if p.is_file() and p.name not in targets):
        stale.unlink()
        print(f"[{label}] 清掉不再需要的 {stale.name}")
    for name, src in sorted(targets.items()):
        shutil.copy2(src, target_dir / name)
        print(f"[{label}] {name}  <-  {src.name}  ({src.stat().st_size:,} 字节)")


def main() -> int:
    ap = argparse.ArgumentParser(description="按 +++交付模板 组装整部剧的交付目录")
    ap.add_argument("--project", required=True, help="项目目录")
    ap.add_argument("--episode", required=True, help="要追加/更新的集号，范围 1–9999，1 与 01 都行")
    ap.add_argument("--out", default=None, help="交付目录，默认 <项目>\\delivery")
    ap.add_argument("--candidate-receipt", type=Path, help="仅回读本集真实候选与待复核项，保留其他集制作")
    args = ap.parse_args()

    project = Path(args.project).expanduser().resolve()
    if not project.is_dir():
        die(f"项目目录不存在：{project}")
    try:
        episode = int(args.episode)
    except ValueError:
        die(f"--episode 要是集号：{args.episode!r}")
    if not 1 <= episode <= 9999:
        die(f"--episode 要在 1–9999 之间：{episode}")

    if args.candidate_receipt is not None:
        candidate = candidate_from_receipt(project, episode, (project / args.candidate_receipt).resolve())
        print(json.dumps(candidate, ensure_ascii=False, indent=2))
        return 0

    override = os.environ.get("TWEET_DRAMA_TEMPLATE")
    if override is not None and (not override.strip() or not Path(override).expanduser().is_dir()):
        die(f"模板目录不存在：{override}（TWEET_DRAMA_TEMPLATE）")

    # 门禁先行：没确认就不碰磁盘
    rec = check_gate(project, episode)

    out = (Path(args.out).expanduser() if args.out else project / "delivery").resolve()
    if project.is_relative_to(out) or (out.is_relative_to(project) and not out.is_relative_to(project / "delivery")):
        die("交付输出与项目/上游重叠；项目内仅允许 delivery 子树，或使用独立外部目录")
    if out.exists():
        for path in out.rglob("*"):
            info = path.lstat()
            if stat.S_ISLNK(info.st_mode) or (os.name == "nt" and info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT):
                die(f"交付目录含链接，拒绝写入：{path}")
    film_name = f"{episode:02d}.mp4"

    # 00成片 里只认 01.mp4 到 9999.mp4，别的文件先报出来，别把上游母版悄悄删了
    shot = out / "00成片"
    strays = (
        sorted(p.name for p in shot.iterdir() if p.is_file() and not FILM_RE.fullmatch(p.name))
        if shot.is_dir() else []
    )
    if strays:
        die(f"00成片 里有不符合 01.mp4–9999.mp4 命名的文件：{strays}\n      请先人工确认（脚本不删它们）。")

    approved_entry = confirmed_film_entry(project, episode)
    master, review = pick_master(project, episode, approved_entry)
    leads = pick_leads(project)
    posters = pick_posters(project)
    synopsis, synopsis_count = pick_synopsis(project)
    originals = pick_original_script(project)
    sources = [master, *(x["path"] for x in leads), *posters, *originals, config_dir(project), TEMPLATE]
    if override is not None:
        sources.append(Path(override).expanduser())
    for source in sources:
        source = source.resolve()
        if source.is_relative_to(out) or out.is_relative_to(source):
            die(f"交付输出与上游来源重叠：{source}")

    print(f"项目   {project}")
    print(f"第 {episode} 集  确认人 {rec.get('confirmed_by', '?')}  日期 {rec.get('date', '?')}")
    if review["registered"]:
        entry = review["entry"]
        print(f"成片审查  已登记  {entry.get('reviewed_at', '?')}  picture={entry.get('picture')} "
              f"audio={entry.get('audio')} subtitle={entry.get('subtitle')} spec={entry.get('spec')}")
    else:
        print("[成片审查提示] " + review["notice"].replace("\n", "\n              "))
    print(f"交付   {out}")
    print(f"模板   {TEMPLATE}")
    print()

    # 1) 模板骨架：交付根本身就是那 9 个目录
    out.mkdir(parents=True, exist_ok=True)
    for name in SKELETON:
        (out / name).mkdir(exist_ok=True)
    print(f"[骨架] 模板 {len(SKELETON)} 个目录 -> {out}")

    # 3) 01主角 —— 整部剧一男一女，只放一次
    print("[01主角] " + "、".join(f"{x['gender']} {x['path'].name}" for x in leads))
    sync_dir(out / "01主角", {x["path"].name: x["path"] for x in leads}, "01主角")

    # 4) 02海报 —— 整部剧的海报，有就放
    if posters:
        sync_dir(out / "02海报", {p.name: p for p in posters}, "02海报")
    else:
        (out / "02海报").mkdir(exist_ok=True)
        print("[02海报] 缺：项目里没有整部剧的海报（名字含「海报」/poster 的图片一张都没有）。留空，不伪造。")

    # 5) 05剧本&简介 —— 原剧本 + 简介，整部剧各一份
    sync_dir(out / "05剧本&简介", {p.name: p for p in originals}, "05剧本&简介")
    (out / "05剧本&简介" / "简介.txt").write_bytes(synopsis)
    print(f"[05剧本&简介] 简介.txt  {synopsis_count} 字（上限 {SYNOPSIS_LIMIT}，去空白）")

    # Last write: only publish a complete copy after the other delivery inputs are in place.
    publish_film(project, episode, master, shot / film_name, review["source_sha256"], approved_entry)
    editor = {}
    if sys.platform == "win32" and master.parent.name == "01_可交付视频":
        try:
            library = editor_library(Path(os.environ["LOCALAPPDATA"]))
            with film_publish_lock(config_dir(project) / f".publish-{episode:02d}.lock"):
                if confirmed_film_entry(project, episode) != approved_entry:
                    raise ValueError("母版确认已变化")
                saved = publish_editor_draft(project, episode, master, review["source_sha256"], library)
            editor = {"editor_draft": str(saved)}
            print(f"[剪映草稿] {saved}（使用项目原素材）")
        except (OSError, ValueError, KeyError, TypeError, AttributeError, RuntimeError) as error:
            editor = {"editor_draft_warning": str(error)}
            print(f"[剪映草稿未入库] {error}。保留原稿，成片已交付。")
    print(f"[00成片] {film_name}  <-  {master.name}  (SHA-256 {review['source_sha256']})")

    # 6) 其余 5 个：显式跳过
    print()
    for name, why in NOT_OURS.items():
        print(f"[跳过] {name} —— {why}")

    # 7) 自检：重读写出的目录，再报一遍
    print()
    ffprobe = find_ffprobe()
    report = {
        **editor,
        "episode": episode,
        "out": str(out),
        "template": str(TEMPLATE),
        "config_dir": str(config_dir(project)),
        "assembled_at": datetime.now().isoformat(timespec="seconds"),
        "confirmed": rec,
        "review": review,
        "warnings": review["warnings"],
        "film": {"name": film_name, "source": str(master), "sha256": review["source_sha256"]},
        "sections": {},
        "skipped": NOT_OURS,
    }
    for name in SKELETON:
        d = out / name
        files = sorted(p for p in d.rglob("*") if p.is_file())
        entry: dict = {
            "responsible": name in OURS,
            "files": [{"name": str(p.relative_to(d)), "bytes": p.stat().st_size} for p in files],
        }
        if name == "00成片":
            entry["probe"] = {f["name"]: probe(d / f["name"], ffprobe) for f in entry["files"]}
        if name == "01主角":
            entry["genders"] = sorted(x["gender"] for x in leads)
        if name == "05剧本&简介":
            entry["synopsis_chars"] = synopsis_count
            entry["synopsis_limit"] = SYNOPSIS_LIMIT
        if name == "02海报" and not files:
            entry["status"] = "missing"
        report["sections"][name] = entry
        flag = "有" if files else ("待填" if name in OURS else "不由本流水线填")
        print(f"[自检] {name}: {len(files)} 个文件（{flag}）")

    print()
    for f in report["sections"]["00成片"]["files"]:
        print(f"[ffprobe] {f['name']}: {report['sections']['00成片']['probe'][f['name']]}")

    print()
    print("<<<ASSEMBLY_REPORT>>>")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print("<<<END_ASSEMBLY_REPORT>>>")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
