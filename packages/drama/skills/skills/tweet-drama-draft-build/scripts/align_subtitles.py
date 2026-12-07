"""Place one episode's script lines onto their real positions in each shot.

The script retains the declared dialogue and aligns it to word timestamps from
Muse cloud transcription receipts. Source SHA-256 must match the current shot.
Fully matched lines retain their measured spans. Invalid, overlapping or
out-of-clip anchors fail rather than being compressed into an aligned result.
Explicit local model arguments remain available for an offline installation;
the default path never downloads or loads a local recognition model.

    python -B align_subtitles.py --project <项目根> --episode 4 \\
        [--shots _probe/ep04-render-shots.json] [--lines _probe/ep04-lines.json] \\
        [--cloud-transcripts _probe/ep04-cloud-transcripts.json] \\
        [--corrections _probe/ep04-transcript-corrections.json] \\
        [--out _probe/ep04-aligned.json] [--model-dir <本地模型目录>] \\
        [--model-url <模型包 URL>] [--model-sha256 <64 位十六进制>] [--strict]
"""

import argparse
import difflib
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from collections import Counter
from copy import deepcopy
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from paths import get_ffmpeg_path, get_models_dir  # noqa: E402  (needs the path above)

SAMPLE_RATE = 16000
# A console child of a windowless parent would otherwise open its own visible console.
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
PUNCT = "，。！？；：、,.!?;:\"'“”‘’（）()《》【】…—-·"
MIN_CUE_SECONDS = 0.80
MAX_CUE_SECONDS = 9.0
SECONDS_PER_CHARACTER = 1 / 6
SECONDS_PER_CHARACTER_PAD = 0.5
WINDOW_FACTOR = 3
WINDOW_PAD = 20
SEARCH_STEP_FACTOR = 2
SHORT_LINE_CHARS = 3
MEDIUM_LINE_CHARS = 5
SHORT_LINE_SCORE = 0.34
MEDIUM_LINE_SCORE = 0.40
LONG_LINE_SCORE = 0.55
MODEL_FILES = ("config.json", "model.bin", "tokenizer.json", "vocabulary.txt")
ALL_ALIGNED = "asr_aligned"


try:
    from zhconv import convert as _zh_convert
except Exception:  # pragma: no cover - folding is best effort
    _zh_convert = None


def to_simplified(text: str) -> str:
    """Fold traditional characters onto the script's own variant.

    The pinned recognizer intermittently emits traditional characters for syllables it
    otherwise writes simplified. A character-level comparison then scores a correctly
    heard line near zero and refuses to anchor it, which reads as "the take is different"
    when only the character variant differs. Folding both sides before scoring removes
    that false negative; every acceptance threshold stays exactly where it was.
    """
    if _zh_convert is None or not text:
        return text
    return _zh_convert(text, "zh-cn")


def normalise(text: str) -> str:
    """Drop punctuation and whitespace so recognized and script text can be compared."""
    for char in PUNCT:
        text = text.replace(char, "")
    return to_simplified(re.sub(r"\s+", "", text))


def required_seconds(text: str) -> float:
    """How long this line plausibly takes at the measured delivery rate."""
    spoken = len(normalise(text))
    return min(MAX_CUE_SECONDS, max(MIN_CUE_SECONDS, spoken * SECONDS_PER_CHARACTER + SECONDS_PER_CHARACTER_PAD))


def acceptance_score(line: str) -> float:
    """The match score a line must reach before its span is trusted."""
    length = len(normalise(line))
    if length <= SHORT_LINE_CHARS:
        return SHORT_LINE_SCORE
    if length <= MEDIUM_LINE_CHARS:
        return MEDIUM_LINE_SCORE
    return LONG_LINE_SCORE


def decode(video: Path, target: Path) -> None:
    """Write the shot's audio as mono 16 kHz PCM, loudness-normalised for the model."""
    subprocess.run(
        [get_ffmpeg_path(), "-hide_banner", "-loglevel", "error", "-y", "-i", str(video),
         "-vn", "-af", "loudnorm=I=-18:LRA=11:TP=-1.5",
         "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "wav", str(target)],
        check=True, creationflags=NO_WINDOW,
    )


def probe_seconds(video: Path) -> float:
    """Read the shot's own duration, which bounds every cue placed inside it."""
    done = subprocess.run(
        [get_ffmpeg_path(), "-hide_banner", "-i", str(video), "-f", "null", "-"],
        capture_output=True, text=True, encoding="utf-8", errors="replace", check=False,
        creationflags=NO_WINDOW,
    )
    matches = re.findall(r"Duration: (\d+):(\d+):(\d+\.\d+)", done.stderr or "")
    if not matches:
        raise SystemExit(f"无法读出时长：{video}")
    hours, minutes, seconds = matches[0]
    return int(hours) * 3600 + int(minutes) * 60 + float(seconds)


def transcribe(video: Path, work: Path, model) -> list:
    """Return each character's alignment estimate and its original ASR word bounds.

    Decoding is pinned to one thread and one temperature. Multi-threaded int8
    beam search is not reproducible: two runs over the same shot returned 34 and
    30 characters, which is enough to make one line anchor on one run and not on
    the next. Temperature fallback is off for the same reason.
    """
    wav = work / f"{video.stem}.asr.wav"
    decode(video, wav)
    segments, _ = model.transcribe(str(wav), language="zh", word_timestamps=True, beam_size=5,
                                   vad_filter=False, no_speech_threshold=0.95,
                                   temperature=0.0, condition_on_previous_text=False)
    chars: list = []
    for segment in segments:
        for word in segment.words or []:
            piece = normalise(word.word)
            if not piece:
                continue
            span = (word.end - word.start) / len(piece)
            for offset, char in enumerate(piece):
                chars.append((char, word.start + offset * span, word.start + (offset + 1) * span,
                              word.start, word.end))
    return chars


def align(line: str, chars: list, floor_index: int, *, measured_only: bool = False) -> tuple:
    """Find the span best matching one line, searching forward from a floor.

    The candidate window is scored with difflib, whose match blocks carry an index
    into each side: `a` indexes the line and `b` indexes the recognized characters.
    Reading the character span from `a` shifts every line earlier by however many
    characters the window opened with, so the span is read from `b`.

    Returns (start, end, score, end_index); end_index is where the next line may
    begin, so lines can never be matched out of order.
    """
    target = normalise(line)
    if not target or floor_index >= len(chars):
        return 0.0, 0.0, 0.0, floor_index
    haystack = "".join(item[0] for item in chars)
    window = len(target) * WINDOW_FACTOR + WINDOW_PAD
    best = (0.0, 0.0, 0.0, floor_index)
    best_start = floor_index
    start = floor_index
    while start < len(haystack):
        candidate = haystack[start:min(len(haystack), start + window)]
        matcher = difflib.SequenceMatcher(None, target, candidate, autojunk=False)
        blocks = [block for block in matcher.get_matching_blocks() if block.size > 0]
        score = sum(block.size for block in blocks) / len(target)
        if score > best[2]:
            first, last = blocks[0], blocks[-1]
            first_index = min(len(chars) - 1, start + first.b)
            last_index = min(len(chars) - 1, start + last.b + last.size - 1)
            if last_index >= first_index:
                best = (chars[first_index][1], chars[last_index][2], score, last_index + 1)
                best_start = first_index
        start += max(1, len(target) // SEARCH_STEP_FACTOR)
    if measured_only and best[2] > 0:
        first, last = chars[best_start], chars[best[3] - 1]
        # Multi-character word tokens carry only their whole-word times.
        # Interior estimates can aid comparison, but cannot anchor a cue.
        if (len(first) > 4 and not math.isclose(first[1], first[3], rel_tol=0, abs_tol=1e-9)
                or len(last) > 4 and not math.isclose(last[2], last[4], rel_tol=0, abs_tol=1e-9)):
            return 0.0, 0.0, 0.0, floor_index
    return best


def anchor(lines: list, chars: list, *, measured_only: bool = False) -> list:
    """Match every line forward in order, keeping only the spans that earn their score."""
    anchors: list = [None] * len(lines)
    cursor = 0
    for index, line in enumerate(lines):
        start, end, score, cursor_next = align(line, chars, cursor, measured_only=measured_only)
        if end > start and score >= acceptance_score(line):
            anchors[index] = (round(start, 3), round(end, 3))
            cursor = max(cursor, cursor_next)
    return anchors


def unmapped_speech(lines: list, anchors: list, chars: list) -> list:
    """Report recognized speech of any length not covered by the declared script.

    An aligned script line does not prove that the take contains *only* that line.
    Retain each unmatched run's measured word endpoints for review, including
    short responses and interjections; ASR text is not a listening verdict.
    """
    found = []

    def record(run: list) -> None:
        if run:
            # Character spacing inside a multi-character ASR word is only an
            # alignment estimate. Report the measured whole-word bounds.
            found.append({"start": round(run[0][3] if len(run[0]) > 4 else run[0][1], 3),
                          "end": round(run[-1][4] if len(run[-1]) > 4 else run[-1][2], 3),
                          "text": "".join(item[0] for item in run)})

    outside = []
    for item in chars:
        midpoint = (item[1] + item[2]) / 2
        if any(span is not None and span[0] - 0.005 <= midpoint <= span[1] + 0.005
               for span in anchors):
            record(outside)
            outside = []
        else:
            outside.append(item)
    record(outside)

    for line, span in zip(lines, anchors):
        if span is None:
            continue
        within = [item for item in chars
                  if span[0] - 0.005 <= (item[1] + item[2]) / 2 <= span[1] + 0.005]
        recognized = "".join(item[0] for item in within)
        matcher = difflib.SequenceMatcher(None, normalise(line), recognized, autojunk=False)
        for tag, source_begin, source_end, begin, end in matcher.get_opcodes():
            if tag == "insert" or (tag == "replace"
                                   and end - begin - (source_end - source_begin)
                                   > 0):
                record(within[begin:end])
    return found


def missing_script_speech(lines: list, anchors: list, chars: list, *, substitutions: list | None = None) -> list:
    """Report omissions and optionally collect equal-length replacements within an anchor.

    A partial match can clear the deliberately tolerant anchor threshold while
    the end of a spoken line is absent. Such a span is useful for review, but it
    must not certify the complete script line as timed speech.
    """
    found = []
    for index, (line, span) in enumerate(zip(lines, anchors), start=1):
        if span is None:
            continue
        within = [item for item in chars
                  if span[0] - 0.005 <= (item[1] + item[2]) / 2 <= span[1] + 0.005]
        recognized = "".join(item[0] for item in within)
        expected = normalise(line)
        matcher = difflib.SequenceMatcher(None, expected, recognized, autojunk=False)
        for tag, begin, end, heard_begin, heard_end in matcher.get_opcodes():
            omitted = end - begin - (heard_end - heard_begin)
            if (tag == "delete" or tag == "replace") and omitted > 0:
                found.append({"line": index, "text": expected[begin:end]})
            if substitutions is not None and tag == "replace" and omitted == 0:
                first, last = within[heard_begin], within[heard_end - 1]
                substitutions.append({
                    "line": index, "script": expected[begin:end], "recognized": recognized[heard_begin:heard_end],
                    "start": round(first[3] if len(first) > 4 else first[1], 3),
                    "end": round(last[4] if len(last) > 4 else last[2], 3),
                })
    return found


def place(lines: list, anchors: list, shot_end: float) -> tuple:
    """Assign every line a cue: matched spans first, then the gap they leave behind.

    A line the model matched keeps its measured span. A run of unmatched lines is
    laid out inside the gap between its neighbours — the previous cue's end and the
    next anchor's start — in proportion to the time each line needs, so a guess stays
    inside measured speech instead of sliding across the whole shot.
    """
    if not lines:
        return [], "no_lines"
    cues: list = [None] * len(lines)
    index = 0
    while index < len(lines):
        if anchors[index] is not None:
            cues[index] = anchors[index]
            index += 1
            continue
        run_end = index
        while run_end < len(lines) and anchors[run_end] is None:
            run_end += 1
        gap_start = max((cue[1] for cue in cues[:index] if cue), default=0.0)
        gap_end = anchors[run_end][0] if run_end < len(lines) else shot_end
        gap_end = max(gap_start, gap_end)
        needed = sum(required_seconds(lines[position]) for position in range(index, run_end))
        scale = min(1.0, (gap_end - gap_start) / needed) if needed else 1.0
        clock = gap_start
        for position in range(index, run_end):
            length = required_seconds(lines[position]) * scale
            cues[position] = (round(clock, 3), round(min(shot_end, clock + length), 3))
            clock += length
        index = run_end

    found = sum(1 for item in anchors if item is not None)
    if found == len(lines):
        clock = 0.0
        for index, (start, end) in enumerate(cues, start=1):
            if (not math.isfinite(start) or not math.isfinite(end)
                    or start < clock or end <= start or end > shot_end):
                raise SystemExit(f"第 {index} 条已识别字幕的时间无效、重叠或超出镜头："
                                 f"{start}–{end} / {shot_end} 秒。请核对同版成片和字词时间，"
                                 "不得压缩或重排后标为 asr_aligned。")
            clock = end
        return cues, ALL_ALIGNED
    strategy = "anchored" if found else "estimated_total"
    return settle(cues, shot_end), strategy


def monotonic(cues: list, shot_end: float, min_seconds: float) -> list:
    """Order the cues so each starts after the previous one ends and none leaves the shot.

    `end` is derived from the clamped `start`, not from the original one: measuring the
    minimum length from an unclamped start produced inverted spans. The cursor itself
    stays inside the shot, so a cue is never pushed backwards into its predecessor.
    """
    out = []
    clock = 0.0
    for cue in cues:
        if cue is None:
            out.append(None)
            continue
        clock = min(clock, shot_end)
        start = max(cue[0], clock)
        end = min(max(cue[1], start + min_seconds), shot_end)
        if end < start:
            start = end
        out.append((round(start, 3), round(end, 3)))
        clock = end
    return out


def settle(cues: list, shot_end: float) -> list:
    """Order the cues, then compress the whole shot if its intended span overruns.

    The overrun must be measured before clamping: once every cue is clamped to the
    shot boundary the maximum end equals the boundary, so a "did it fit" test on the
    clamped values always passes and the tail collapses into zero-length cues.
    Compression drops the minimum-length target, since that target is what could not fit.
    """
    raw = [cue[1] for cue in cues if cue]
    if raw and max(raw) > shot_end:
        scale = shot_end / max(raw)
        result = monotonic([(round(cue[0] * scale, 3), round(cue[1] * scale, 3)) if cue else None
                            for cue in cues], shot_end, 0.0)
    else:
        result = monotonic(cues, shot_end, MIN_CUE_SECONDS)

    present = [index for index, cue in enumerate(cues) if cue]
    valid = [cue for cue in result if cue]
    if not present or (valid and all(cue[1] > cue[0] for cue in valid)):
        return result

    # Last resort that cannot drop a line: lay every cue across the shot in proportion
    # to the time it asked for, so a crowded shot yields short cues rather than no
    # subtitles at all.
    first = min(cues[index][0] for index in present)
    span = max(0.1, shot_end - first)
    weights = [max(0.5, cues[index][1] - cues[index][0]) for index in present]
    total = sum(weights)
    clock = first
    fixed = list(result)
    for position, (index, weight) in enumerate(zip(present, weights)):
        length = span * weight / total
        if position == len(present) - 1:
            length = max(0.05, shot_end - clock)
        fixed[index] = (round(clock, 3), round(clock + length, 3))
        clock += length
    return fixed


def sha256_of(path: Path) -> str:
    """Hash one file without loading it into memory."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def fetch_model(url: str, expected: str, cache_root: Path) -> Path:
    """Download a pinned model archive, verify its digest, and unpack it once.

    The archive is expected to hold the four files a CTranslate2 Whisper model
    needs at its root. A cached copy that already carries them is reused, and a
    digest mismatch removes the download instead of leaving a half-trusted model
    in place.
    """
    if not expected:
        raise SystemExit("下载模型必须同时给出 --model-sha256：没有摘要就无法确认下到的是哪一个模型。")
    target = cache_root / f"faster-whisper-{expected[:12]}"
    if (target / "model.bin").is_file():
        return target
    cache_root.mkdir(parents=True, exist_ok=True)
    archive = cache_root / f".{expected[:12]}.zip"
    print(f"下载模型 {url} → {archive}")
    with urllib.request.urlopen(url, timeout=120) as response, archive.open("wb") as handle:
        shutil.copyfileobj(response, handle)
    actual = sha256_of(archive)
    if actual != expected:
        archive.unlink(missing_ok=True)
        raise SystemExit(f"模型包摘要不符：期望 {expected}，实际 {actual}。已删除下载，请核对来源。")
    staging = cache_root / f".{expected[:12]}.unpack"
    if staging.exists():
        shutil.rmtree(staging)
    with zipfile.ZipFile(archive) as bundle:
        for name in bundle.namelist():
            if name.endswith("/") or "/" in name:
                continue
            if Path(name).name not in MODEL_FILES:
                raise SystemExit(f"模型包根目录里有陌生文件：{name}。请只放模型自身的文件后重新打包。")
        bundle.extractall(staging)
    root = staging
    for candidate in [staging, *(path for path in staging.iterdir() if path.is_dir())]:
        if all((candidate / name).is_file() for name in MODEL_FILES):
            root = candidate
            break
    else:
        shutil.rmtree(staging, ignore_errors=True)
        raise SystemExit(f"模型包缺少 {', '.join(MODEL_FILES)} 中的文件。")
    if target.exists():
        shutil.rmtree(target)
    shutil.move(str(root), str(target))
    shutil.rmtree(staging, ignore_errors=True)
    archive.unlink(missing_ok=True)
    return target


def resolve_model(args) -> Path:
    """Resolve explicit CLI model choices, then the bundled model environment, then the cache."""
    configured = args.model_dir or (os.environ.get('MUSE_WHISPER_MODEL_DIR', '') if not args.model_url else '')
    if configured:
        directory = Path(configured).expanduser().resolve()
        missing = [name for name in MODEL_FILES if not (directory / name).is_file()]
        if missing:
            raise SystemExit(f"模型目录缺少 {', '.join(missing)}：{directory}")
        return directory
    cache_root = Path(args.cache_dir).expanduser().resolve() if args.cache_dir else Path(get_models_dir()) / "faster-whisper"
    if args.model_url:
        return fetch_model(args.model_url, args.model_sha256, cache_root)
    cached = sorted(cache_root.glob("faster-whisper-*")) if cache_root.is_dir() else []
    for directory in cached:
        if (directory / "model.bin").is_file():
            print(f"使用缓存模型 {directory}")
            return directory
    raise SystemExit(
        "找不到语音模型。三种给法任选一种：\n"
        "  1) --model-dir 指向一个含 config.json/model.bin/tokenizer.json/vocabulary.txt 的目录；\n"
        "  2) --model-url + --model-sha256 指向固定版本的模型包（第一次下载后本地缓存复用）；\n"
        f"  3) 先把模型放进缓存目录 {cache_root}（例如 faster-whisper-small/）。\n"
        "本脚本不会自行去模型仓库拉取，以免同一集在不同机器上跑出不同的对齐。"
    )


def load_document(path: Path, key: str) -> list:
    """Read one of the two shot-indexed input documents."""
    if not path.is_file():
        raise SystemExit(f"缺少输入文件：{path}")
    document = json.loads(path.read_text(encoding="utf-8"))
    rows = document.get(key)
    if not isinstance(rows, list):
        raise SystemExit(f"{path} 里没有 {key} 数组。")
    return rows


def review_subtitle_text(plan_path: Path, srt_path: Path) -> dict:
    """Compare final display text with ordered, source-checked dialogue without retiming cues."""
    punctuation = str.maketrans("", "", PUNCT)

    def text_key(text):
        return "".join(text.translate(punctuation).split())

    def time_parts(stamp):
        return tuple(map(int, re.split(r"[:,.]", stamp)))

    script, shots, seen = [], [], set()
    for row in load_document(plan_path, "shots"):
        shot = row.get("shot") if isinstance(row, dict) else None
        lines = row.get("lines") if isinstance(row, dict) else None
        if type(shot) is not int or shot < 1 or shot in seen or not isinstance(lines, list) or any(
                not isinstance(line, str) for line in lines):
            raise SystemExit(f"台词计划含无效或重复镜头，或不是文字数组：{plan_path}")
        seen.add(shot)
        text = "".join(text_key(line) for line in lines)
        script.append(text)
        shots.extend([shot] * len(text))
    if not seen:
        raise SystemExit(f"台词计划须包含镜头；无发声镜头请明确给空台词数组：{plan_path}")

    stamp = r"\d{2,}:[0-5]\d:[0-5]\d[,.]\d{3}"
    timing = re.compile(rf"({stamp})\s*-->\s*({stamp})")
    raw = srt_path.read_text(encoding="utf-8-sig").strip()
    subtitles, owners, cues = [], [], []
    for index, block in enumerate(re.split(r"\n[^\S\n]*\n", raw) if raw else [], 1):
        lines = block.splitlines()
        if lines[0].strip().isdigit():
            lines = lines[1:]
        span = timing.fullmatch(lines[0].strip()) if len(lines) > 1 else None
        text = text_key("\n".join(lines[1:]))
        if not span or not text or time_parts(span[1]) >= time_parts(span[2]):
            raise SystemExit(f"字幕第 {index} 条没有有效的时码和文字：{srt_path}")
        cues.append({"cue": index, "start": span[1], "end": span[2]})
        subtitles.append(text)
        owners.extend([index - 1] * len(text))

    expected, actual = "".join(script), "".join(subtitles)
    findings = []
    if expected != actual:
        for tag, a, b, c, d in difflib.SequenceMatcher(None, expected, actual, autojunk=False).get_opcodes():
            if tag == "equal":
                continue
            indexes = owners[c:d]
            if not indexes:
                indexes = owners[max(c - 1, 0):c + 1]
            findings.append({"kind": tag, "script": expected[a:b], "subtitle": actual[c:d],
                             "shots": list(dict.fromkeys(shots[a:b])),
                             "cues": [cues[i] for i in dict.fromkeys(indexes)],
                             "cue_scope": "changed" if c < d else "adjacent"})
    return {"status": "needs_review" if findings else "text_matches", "listening_verified": False,
            "srt": str(srt_path), "lines": str(plan_path), "findings": findings}


def corrected_cloud_words(segments: list, correction: dict, source_sha256: str,
                          transcript_sha256: str) -> tuple:
    """Apply explicitly supplied spelling substitutions without changing raw words or timing.

    The word index counts every raw word in segment order, including punctuation.
    Exact source/raw hashes and original text prevent a review from being reused on
    another take or recognition version. Equal normalized lengths limit this input
    to spelling substitutions; actual omitted or additional speech remains reviewable.
    """
    if (correction.get("source_sha256") != source_sha256
            or correction.get("transcript_sha256") != transcript_sha256):
        raise SystemExit("字幕纠错映射的源视频或原始转写摘要不符，请核对当前收据和纠错记录。")
    replacements = correction.get("corrections")
    if not isinstance(replacements, list) or not replacements:
        raise SystemExit("字幕纠错映射必须包含非空 corrections 数组。")
    corrected = deepcopy(segments)
    words = []
    for segment in corrected:
        if not isinstance(segment, dict) or not isinstance(segment.get("words"), list):
            raise SystemExit("字幕纠错映射需要原始云转写字词数组。")
        words.extend(segment["words"])
    applied, seen = [], set()
    for row in replacements:
        if not isinstance(row, dict):
            raise SystemExit("字幕纠错项必须为对象。")
        index = row.get("word_index")
        original, replacement, reason = row.get("original"), row.get("replacement"), row.get("reason")
        if (not isinstance(index, int) or isinstance(index, bool) or index < 0
                or index >= len(words) or index in seen):
            raise SystemExit("字幕纠错 word_index 无效或重复；按原始 words 从零编号。")
        if (not isinstance(original, str) or not isinstance(replacement, str)
                or not isinstance(reason, str) or not reason.strip()
                or not normalise(original)
                or len(normalise(original)) != len(normalise(replacement))):
            raise SystemExit("字幕纠错仅接受带理由的等长非空错字替换，不能增删实际台词。")
        word = words[index]
        if not isinstance(word, dict) or word.get("text") != original:
            raise SystemExit("字幕纠错 original 与原始字词不一致，请核对词序和转写版本。")
        seen.add(index)
        word["text"] = replacement
        applied.append({"word_index": index, "original": original, "replacement": replacement,
                        "reason": reason.strip(), "start": word.get("start"), "end": word.get("end")})
    return corrected, {"source_sha256": source_sha256, "transcript_sha256": transcript_sha256,
                       "listening_verified": False, "corrections": applied}


def _read_cloud_alignment(video: Path, receipt_path: Path, allow_empty: bool = False,
                          correction: dict | None = None, selected_audio: Path | None = None) -> tuple:
    """Read timed words, optional correction evidence, and the verified source digest."""
    receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
    local = receipt.get("kind") == "muse_offline_word_timing"
    if local:
        if receipt.get("recognition") == "no_reliable_words":
            raise SystemExit("本地未识别到可靠字词，本段实际声音仍待核听。")
        audio = (selected_audio or video).resolve()
        root = Path(receipt.get("project", "")).resolve()
        source, words = receipt.get("source"), receipt.get("transcript")
        transcript = receipt_path.parent / "words.json"
        if (receipt.get("version") != 1 or receipt.get("listening_verified") is not False
                or receipt_path.name != "receipt.json" or not re.fullmatch(r"local-[a-zA-Z0-9]{6}", receipt_path.parent.name)
                or receipt_path.parent.parent != (root / "transcript" / "offline")
                or not audio.is_relative_to(root) or Path(receipt.get("receipt", "")) != receipt_path
                or not isinstance(source, dict) or Path(source.get("path", "")).resolve() != audio
                or not isinstance(words, dict) or Path(words.get("path", "")).resolve() != transcript):
            raise SystemExit("本地转写收据与当前选定声音或原始路径不一致。")
        if correction is not None:
            raise SystemExit("本地转写不能使用云端纠错声明。请保留原始字词和待核项。")
        source_sha256 = sha256_of(audio)
        if source.get("sha256") != source_sha256:
            raise SystemExit("本地转写的声音或逐词时间已变化，请重新转写。")
        allow_empty = False
    else:
        if receipt.get("status") not in ("complete", "silent") or Path(receipt.get("source", "")).resolve() != video.resolve():
            raise SystemExit("云转写收据未完成或不属于当前镜头。")
        source_sha256 = sha256_of(video)
        if receipt.get("sourceSha256") != source_sha256:
            raise SystemExit("镜头内容已变化或旧收据缺少源文件摘要，请对当前视频重新转写。")
        stem, version = receipt.get("stem"), receipt.get("version")
        if not isinstance(stem, str) or not re.fullmatch(r"[\w.-]+", stem) or not isinstance(version, int) or version < 1:
            raise SystemExit("云转写收据的文件标识无效。")
        if receipt_path.parent.name != "jobs" or receipt_path.name != f"{stem}-v{version}.json":
            raise SystemExit("请使用 audio_transcribe 返回的原始收据路径。")
        if receipt["status"] == "silent":
            if correction is not None:
                raise SystemExit("无发声收据没有可纠正的字词，不能用纠错记录添加台词。")
            if not allow_empty:
                raise SystemExit("云转写判定无发声，但剧本含台词，请人工核听。")
            return [], None, source_sha256
        transcript = receipt_path.parent.parent / "raw" / f"{stem}-v{version}.json"
    transcript_bytes = transcript.read_bytes()
    if local and hashlib.sha256(transcript_bytes).hexdigest() != words.get("sha256"):
        raise SystemExit("本地转写的声音或逐词时间已变化，请重新转写。")
    segments = json.loads(transcript_bytes.decode("utf-8"))
    if not isinstance(segments, list) or (not segments and not allow_empty):
        raise SystemExit("云转写缺少语音片段。")
    evidence = None
    if correction is not None:
        segments, evidence = corrected_cloud_words(segments, correction, source_sha256,
                                                   hashlib.sha256(transcript_bytes).hexdigest())
    chars = []
    previous = 0.0
    for segment in segments:
        words = segment.get("words") if isinstance(segment, dict) else None
        if not isinstance(words, list) or not words:
            raise SystemExit("云转写缺少字词时间戳，不能用整句均分代替字幕校时。")
        for word in words:
            start, end, text = word.get("start"), word.get("end"), word.get("text")
            if not isinstance(start, (int, float)) or not isinstance(end, (int, float)) or not isinstance(text, str):
                raise SystemExit("云转写字词字段无效。")
            if not math.isfinite(start) or not math.isfinite(end) or start < previous or end <= start:
                raise SystemExit("云转写字词时间无效。")
            previous = start
            piece = normalise(text)
            for index, char in enumerate(piece):
                span = (end - start) / len(piece)
                chars.append((char, start + index * span, start + (index + 1) * span,
                              start, end))
    if not chars and not allow_empty:
        raise SystemExit("云转写没有可对齐的文字。")
    return chars, evidence, source_sha256 if chars else None


def cloud_alignment_source(video: Path, receipt_path: Path, allow_empty: bool = False,
                           correction: dict | None = None) -> tuple:
    """Read source-bound timed words and optional explicit correction evidence."""
    chars, evidence, _ = _read_cloud_alignment(video, receipt_path, allow_empty, correction)
    return chars, evidence


def cloud_characters(video: Path, receipt_path: Path, allow_empty: bool = False) -> list:
    """Read original timed words from a receipt bound to the selected video."""
    return _read_cloud_alignment(video, receipt_path, allow_empty)[0]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--project", required=True, help="短剧项目根目录")
    parser.add_argument("--episode", type=int, required=True, help="集号")
    parser.add_argument("--shots", help="逐镜成片清单，默认 <项目>/_probe/epNN-render-shots.json")
    parser.add_argument("--lines", help="逐镜台词计划，默认 <项目>/_probe/epNN-lines.json")
    parser.add_argument("--review-srt", help="只读比较完整显示 SRT 与原剧本核对过的台词计划，输出 JSON，不重新识别")
    parser.add_argument("--out", help="输出的对齐文档，默认 <项目>/_probe/epNN-aligned.json")
    parser.add_argument("--cloud-transcripts", "--speech-transcripts", help="逐镜 Muse 云端或本地收据映射 JSON：shots 数组含 shot 与 receipt")
    parser.add_argument("--corrections", help="可选逐镜核实错字映射；绑定源视频与原始转写摘要，不修改原收据或时间")
    parser.add_argument("--model-dir", help="本地模型目录")
    parser.add_argument("--model-url", help="模型包（zip）的下载地址")
    parser.add_argument("--model-sha256", help="模型包的 SHA-256，与 --model-url 一起用")
    parser.add_argument("--cache-dir", help="模型缓存根目录")
    parser.add_argument("--strict", action="store_true", help="兼容旧参数；对齐质量问题仍只报告，不阻断制作")
    args = parser.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    project = Path(args.project).resolve()
    if args.review_srt is not None:
        if args.lines is None or any(value is not None for value in (
                args.shots, args.out, args.cloud_transcripts, args.corrections,
                args.model_dir, args.model_url, args.model_sha256, args.cache_dir)) or args.strict:
            parser.error("--review-srt 必须显式传入 --lines，不接受识别或对齐参数。")
        if not args.review_srt.strip() or not args.lines.strip():
            parser.error("--review-srt 与 --lines 必须是非空路径。")
        report = review_subtitle_text(project / args.lines, project / args.review_srt)
        print(json.dumps({"episode": args.episode, **report}, ensure_ascii=False))
        return
    if args.model_sha256 is None:
        args.model_sha256 = ""
    if args.corrections and not args.cloud_transcripts:
        raise SystemExit("--corrections 仅可配合 --cloud-transcripts 复用原始云时间轴。")

    probe = project / "_probe"
    stem = f"ep{args.episode}"
    shots_path = Path(args.shots) if args.shots else probe / f"{stem}-render-shots.json"
    lines_path = Path(args.lines) if args.lines else probe / f"{stem}-lines.json"
    out_path = Path(args.out) if args.out else probe / f"{stem}-aligned.json"

    manifest = load_document(shots_path, "shots")
    plan = load_document(lines_path, "shots")
    by_shot = {int(row["shot"]): list(row["lines"]) for row in plan}
    missing = [int(row["shot"]) for row in manifest if int(row["shot"]) not in by_shot]
    if missing:
        print(f"提示：台词计划缺少镜头 {missing}，请核对原稿；保留待核项。")
        for shot in missing:
            by_shot[shot] = []

    cloud_receipts = None
    corrections = {}
    model = None
    model_label = "muse-cloud"
    if args.cloud_transcripts:
        mapping = Path(args.cloud_transcripts).resolve()
        rows = load_document(mapping, "shots")
        cloud_receipts = {}
        for row in rows:
            shot = int(row["shot"])
            if shot in cloud_receipts:
                raise SystemExit(f"云转写映射重复镜头：{shot}")
            cloud_receipts[shot] = (mapping.parent / row["receipt"]).resolve()
    elif args.model_dir or args.model_url:
        model_dir = resolve_model(args)
        from faster_whisper import WhisperModel
        model = WhisperModel(str(model_dir), device="cpu", compute_type="int8", cpu_threads=1)
        model_label = str(model_dir)
    else:
        raise SystemExit("请先用 audio_transcribe 转写各镜头，传入 --cloud-transcripts 收据映射；离线识别须显式指定 --model-dir 或 --model-url。")

    if args.corrections:
        selected_shots = {int(row["shot"]) for row in manifest}
        for row in load_document(Path(args.corrections).resolve(), "shots"):
            shot = row.get("shot") if isinstance(row, dict) else None
            if (not isinstance(shot, int) or isinstance(shot, bool) or shot < 1
                    or shot in corrections or shot not in selected_shots):
                raise SystemExit("字幕纠错映射的镜头编号无效、重复或不属于当前字幕计划。")
            corrections[shot] = row

    placed, strategies = [], []
    text_review = []
    for entry in manifest:
        shot = int(entry["shot"])
        video = (project / entry["video"]).resolve()
        if not video.is_file():
            raise SystemExit(f"缺少该镜成片：{video}")
        lines = by_shot[shot]
        correction_evidence = None
        if cloud_receipts is not None and shot not in cloud_receipts:
            message = f"镜头 {shot} 缺少云转写收据，声音与字幕尚未核实；请 Muse 核听后决定下一步。"
            print(f"提示：{message}")
            placed.append({"shot": shot, "strategy": "missing_evidence", "cues": [], "warnings": [message]})
            strategies.append("missing_evidence")
            continue
        if cloud_receipts is not None:
            try:
                selected_audio = (project / entry["audio"]).resolve() if entry.get("audio") else video
                chars, correction_evidence, source_sha256 = _read_cloud_alignment(
                    video, cloud_receipts[shot], allow_empty=not lines, correction=corrections.get(shot), selected_audio=selected_audio)
            except SystemExit as error:
                message = str(error)
                print(f"提示：镜头 {shot} 收据尚不能提供同源时间：{message}")
                placed.append({"shot": shot, "strategy": "missing_evidence", "cues": [], "warnings": [message]})
                strategies.append("missing_evidence")
                continue
        else:
            source_sha256 = sha256_of(video)
            with tempfile.TemporaryDirectory(prefix="align-") as work:
                chars = transcribe(video, Path(work), model)
            if sha256_of(video) != source_sha256:
                raise SystemExit(f"镜头 {shot} 在离线识别期间变化，请对当前成片重新转写。")
        duration = probe_seconds(video)
        if any(item[2] > duration + 0.25 for item in chars):
            raise SystemExit(f"镜头 {shot} 的字词时间超过视频时长。")
        anchors = anchor(lines, chars, measured_only=True)
        cues, strategy = place(lines, anchors, duration)
        extras = unmapped_speech(lines, anchors, chars)
        substitutions = []
        missing_script = missing_script_speech(lines, anchors, chars, substitutions=substitutions)
        if extras:
            strategy = "unmapped_speech"
        elif missing_script:
            strategy = "missing_script_speech"
        strategies.append(strategy)
        found = sum(1 for item in anchors if item is not None)
        print(f"  镜 {shot}（{video.name}）时长 {duration:.2f}s，识别 {len(chars)} 字，"
              f"台词 {len(lines)} 条，锚定 {found} 条 → {strategy}")
        for index, ((start, end), line) in enumerate(zip(cues, lines)):
            print(f"    {'锚' if anchors[index] is not None else '估'} {start:7.3f}–{end:7.3f}  {line}")
        for extra in extras:
            print(f"    未映射发声 {extra['start']:.3f}–{extra['end']:.3f}  {extra['text']}")
        for omission in missing_script:
            print(f"    第 {omission['line']} 条剧本台词缺少连续识别文字  {omission['text']}")
        result = {"shot": shot, "strategy": strategy,
                  "unmapped_speech": extras,
                  "missing_script_speech": missing_script,
                  "cues": [{"start": start, "end": end, "text": line}
                           for (start, end), line in zip(cues, lines)]}
        if substitutions:
            text_review.append(shot)
            result["script_text_differences"] = substitutions
            for item in substitutions:
                print(f"    镜头 {shot} 第 {item['line']} 条 {item['start']:.3f}–{item['end']:.3f}s："
                      f"剧本「{item['script']}」，转写「{item['recognized']}」，保留台词与原时间，待核听。")
        if source_sha256 is not None and strategy in (ALL_ALIGNED, "no_lines") and shot not in missing:
            result["source_sha256"] = source_sha256
        if correction_evidence is not None:
            result["correction_evidence"] = correction_evidence
            for item in correction_evidence["corrections"]:
                if item["original"] != item["replacement"]:
                    print(f"    待核听 镜头 {shot} 原转写第 {item['word_index'] + 1} 词 "
                          f"（原始时码 {item['start']}–{item['end']} 秒）"
                          f"「{item['original']}」改为「{item['replacement']}」。"
                          "对齐保留原时码，字词修改尚未核实原声。")
        placed.append(result)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps({"model": model_label, "shots": placed},
                                   ensure_ascii=False, indent=1), encoding="utf-8")
    counts = dict(Counter(strategies))
    print(f"EP{args.episode:02d} 策略统计: {counts} -> {out_path}")
    incomplete = [row["shot"] for row in placed if row["strategy"] not in (ALL_ALIGNED, "no_lines")]
    if text_review:
        print(f"提示：镜头 {text_review} 存在等长文字差异；对齐时间不代表字幕文字或原声已核实。")
    if incomplete:
        print(f"提示：以下镜头未能完整核对发声（{incomplete}），请 Muse 查看证据并决定是否调整，"
              "请核对台词与成片是否同一版，或重听该镜后重跑。")
        if args.strict:
            print("--strict 已保留为兼容参数；这些质量发现不改变退出码。")


if __name__ == "__main__":
    main()
