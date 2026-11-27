"""Prepare one source-audio draft for Muse's aa剪映 Windows CLI adapter.

The Windows adapter edits a new native project and reads it back. FFmpeg only
probes sources and extracts the optional ending image; body files stay unchanged.
"""

import codecs
import hashlib
import importlib.util
import json
import logging
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from contextlib import ExitStack
from fractions import Fraction
from urllib.parse import unquote

NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
# This CLI's project-create protocol uses 30 fps and exposes no frame-rate setter.
NATIVE_FRAME_RATE = 30
SCRIPT_ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_ROOT))
CORE_SCRIPTS = SCRIPT_ROOT.parents[1] / 'tweet-drama-core' / 'scripts'
sys.path.insert(0, str(CORE_SCRIPTS))
from video_bans import check_videos, find_project
from draft_inputs import (audio_gains, body_clock, draft_style, bgm_import, product_subtitle_cues,
                          subtitle_font_request, verify_draft_episode_scope, write_product_subtitles)
from generate_draft_request import (attach_episode_source_receipt, delivery_switches, read_subtitle_overlay_report,
                                    verify_draft_subtitle_clock)
from draft_stage_guard import BuildLease, DraftStageGuard
import draft_fonts
from draft_integrity import (DraftIntegrityUnavailable, verify_saved_identity, verify_embedded_source_ranges,
                             verify_native_material_durations)

_policy_spec = importlib.util.spec_from_file_location(
    'aa_delivery_policy', SCRIPT_ROOT.parents[1] / 'tweet-drama-background-render/scripts/delivery_policy.py')
_policy = importlib.util.module_from_spec(_policy_spec)
_policy_spec.loader.exec_module(_policy)


def file_hash(path: Path) -> str:
    """Read the selected file's current SHA-256 without changing it."""
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def deadline_seconds(setting: str = 'MUSE_DRAFT_DECODE_TIMEOUT_SECONDS') -> float:
    """Resolve a positive per-process media/CLI deadline from deployment settings."""
    value = float(os.environ.get(setting, '120'))
    if not math.isfinite(value) or value <= 0:
        raise ValueError(f'{setting} must be finite and positive')
    return value


def media_program(kind: str) -> str:
    """Resolve the existing packaged media executable or an explicit deployment path."""
    configured = os.environ.get(f'{kind.upper()}_BINARY') or os.environ.get(f'MEDIA_{kind.upper()}')
    if configured:
        selected = Path(configured)
        if not selected.is_absolute() or not selected.is_file():
            raise ValueError(f'{kind.upper()}_BINARY must identify an existing absolute file')
        return str(selected)
    candidate = SCRIPT_ROOT.parent / 'tools/ffmpeg' / f'{kind}.exe'
    if candidate.is_file():
        return str(candidate)
    raise ValueError(f'The packaged {kind} executable is unavailable')


def media_run(arguments: list[str]) -> subprocess.CompletedProcess:
    """Run a bounded media check without showing a Windows console."""
    result = subprocess.run(arguments, capture_output=True, text=True, encoding='utf-8',
                            errors='replace', timeout=deadline_seconds(), creationflags=NO_WINDOW)
    if result.returncode:
        raise ValueError(f'Media inspection failed: {result.stderr[-4000:]}')
    return result


def native_run(arguments: list[str]) -> subprocess.CompletedProcess:
    """Wait for the owned Windows process tree; a deadline kills descendants before returning."""
    process = subprocess.Popen(arguments, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                               text=True, encoding='utf-8', errors='replace', creationflags=NO_WINDOW)
    try:
        stdout, stderr = process.communicate(timeout=deadline_seconds('MUSE_JIANYING_TIMEOUT_SECONDS'))
    except subprocess.TimeoutExpired as error:
        taskkill = Path(os.environ['SystemRoot']) / 'System32/taskkill.exe'
        killed = subprocess.run([str(taskkill), '/PID', str(process.pid), '/T', '/F'],
                                capture_output=True, text=True, encoding='utf-8', errors='replace',
                                timeout=deadline_seconds(), creationflags=NO_WINDOW)
        stdout, stderr = process.communicate(timeout=deadline_seconds())
        if killed.returncode:
            raise ValueError(f'AA adapter timed out; process-tree termination failed: {killed.stderr[-2000:]}') from error
        raise ValueError('AA adapter timed out; its owned process tree was terminated. Preserve the original receipt and candidate.') from error
    return subprocess.CompletedProcess(arguments, process.returncode, stdout, stderr)


def probe(path: Path, *, allow_still: bool = False) -> dict:
    """Inspect stream presence and duration without rendering the source."""
    result = media_run([media_program('ffprobe'), '-v', 'error', '-show_streams', '-show_format',
                        '-of', 'json', str(path)])
    document = json.loads(result.stdout)
    duration = float(document.get('format', {}).get('duration', 0))
    if not math.isfinite(duration) or (duration <= 0 and not allow_still):
        raise ValueError(f'Media has no positive measured duration: {path}')
    video = next((row for row in document.get('streams', []) if row.get('codec_type') == 'video'), None)
    video_duration = None
    if video:
        if video.get('duration') not in (None, 'N/A'):
            video_duration = Fraction(str(video['duration']))
        elif video.get('duration_ts') is not None and video.get('time_base'):
            video_duration = Fraction(video['duration_ts']) * Fraction(video['time_base'])
        if video_duration is not None and video_duration <= 0:
            video_duration = None
    return {'duration_us': round(duration * 1_000_000),
            'video_duration_us': round(video_duration * 1_000_000) if video_duration is not None else None,
            'width': video['width'] if video else None, 'height': video['height'] if video else None,
            'video': any(row.get('codec_type') == 'video' for row in document.get('streams', [])),
            'audio': any(row.get('codec_type') == 'audio' for row in document.get('streams', []))}


def ending_image(source: Path, selected_us: int, target: Path) -> dict:
    """Extract the actual selected last frame and compare its decoded RGB hash."""
    ffmpeg = media_program('ffmpeg')
    window = f'{selected_us / 1_000_000:.6f}'
    hashes = media_run([ffmpeg, '-hide_banner', '-loglevel', 'error', '-nostdin', '-i', str(source),
                        '-t', window, '-map', '0:v:0', '-pix_fmt', 'rgb24', '-f', 'framemd5', '-']).stdout
    rows = [row for row in hashes.splitlines() if row and not row.startswith('#')]
    if not rows:
        raise ValueError('The last body clip has no decodable frame')
    expected = rows[-1].split(',')[-1].strip()
    media_run([ffmpeg, '-hide_banner', '-loglevel', 'error', '-nostdin', '-i', str(source),
               '-map', '0:v:0', '-vf', f'select=eq(n\\,{len(rows)-1})', '-frames:v', '1', str(target)])
    actual = media_run([ffmpeg, '-hide_banner', '-loglevel', 'error', '-nostdin', '-i', str(target),
                        '-map', '0:v:0', '-pix_fmt', 'rgb24', '-f', 'framemd5', '-']).stdout
    measured = [row.split(',')[-1].strip() for row in actual.splitlines() if row and not row.startswith('#')]
    if measured != [expected]:
        raise ValueError('The ending image differs from the selected final decoded frame')
    return {'path': str(target), 'duration_us': 2_000_000, 'frame_rgb_md5': expected,
            'source': str(source), 'source_sha256': file_hash(source), 'image_sha256': file_hash(target)}


def parse_subtitles(path: Path, *, allow_empty: bool = False) -> list[dict]:
    """Read existing corrected SRT cues verbatim, retaining their measured times."""
    pattern = re.compile(r'^(\d+):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*'
                         r'(\d+):(\d{2}):(\d{2})[,.](\d{3})\s*$')
    raw = path.read_text(encoding='utf-8-sig')
    if not raw.strip() and allow_empty:
        return []

    def clock(parts):
        hours, minutes, seconds, millis = map(int, parts)
        if minutes >= 60 or seconds >= 60:
            raise ValueError('Invalid subtitle timestamp')
        return ((hours * 60 + minutes) * 60 + seconds) * 1_000_000 + millis * 1000

    cues = []
    for block in re.split(r'\r?\n\s*\r?\n', raw.strip()):
        lines = block.splitlines()
        if lines and lines[0].strip().isdigit():
            lines = lines[1:]
        match = pattern.fullmatch(lines[0].strip()) if lines else None
        if match is None:
            raise ValueError('The selected subtitle file contains an invalid timed block')
        body = '\n'.join(lines[1:]).strip()
        start, end = clock(match.groups()[:4]), clock(match.groups()[4:])
        if end <= start or not body:
            raise ValueError('Subtitle cues require text and increasing timestamps')
        cues.append({'start_us': start, 'end_us': end, 'text': body})
    if not cues and not allow_empty:
        raise ValueError('The selected subtitle file has no timed cues')
    return cues


def require_file(value, field: str) -> Path:
    """Validate a model-supplied input at the JSON file boundary."""
    if not isinstance(value, str):
        raise ValueError(f'{field} must be an absolute file path')
    path = Path(value)
    if not path.is_absolute() or not path.is_file():
        raise ValueError(f'{field} must identify an existing absolute file: {path}')
    return path


def native_ratio(width: int, height: int) -> str:
    """Map exact dimensions to the installed CLI's named aspect ratios."""
    for ratio in ('16:9', '9:16', '4:3', '3:4', '1:1', '2:1', '2.35:1', '1.85:1',
                  '1.125:2.436', '4:5', '21:9', '128:27'):
        numerator, denominator = map(Fraction, ratio.split(':'))
        if Fraction(width, height) == numerator / denominator:
            return ratio
    raise ValueError('The installed Jianying CLI cannot configure this custom aspect ratio')


def resolve_landscape_subtitle_style() -> dict:
    """Resolve deployment choices for the 16:9 editor subtitle style."""
    size = float(os.environ.get('MUSE_JIANYING_LANDSCAPE_SUBTITLE_SIZE', '7'))
    position = float(os.environ.get('MUSE_JIANYING_LANDSCAPE_SUBTITLE_Y', '-879'))
    if not math.isfinite(size) or not 0 < size <= 100 or not math.isfinite(position) or not -16384 <= position <= 16384:
        raise ValueError('The 16:9 subtitle size or position configuration is invalid')
    return {'font_size_ui': size, 'editor_y': position}


def binds_local_font(policy: dict) -> bool:
    """Portrait drafts bind the bundled font file; landscape typography awaits its own product decision."""
    return policy['height'] > policy['width']


def native_font_choice(name: str | None, *, required: bool, bind_local: bool) -> dict:
    """Select one manifest-verified bundled font file; the installed CLI has no font argument."""
    choice = subtitle_font_request(name, 'aa-jianying', required=required)
    if name is None or not bind_local:
        return choice
    try:
        local = draft_fonts.resolve_managed_font(name)
    except (OSError, ValueError) as error:
        choice.update(status='resourceUnavailable', warnings=[
            f'请求字体“{name}”的随包资源不可用：{error}；保留待修草稿，禁止交付。'])
        return choice
    if local is None:
        choice['warnings'] = [f'请求字幕字体“{name}”；随包字体目录中没有该字族的受管文件，aa-jianying 无法绑定，'
                              '草稿保留为待修候选，禁止交付。未下载或安装字体。']
        return choice
    choice.update(local, resolved=name, binding='local_file', status='localFilePending', warnings=[])
    return choice


def frame_time(frame: int) -> int:
    """Transport a native frame without the CLI flooring it to its predecessor."""
    return math.ceil(Fraction(frame * 1_000_000, NATIVE_FRAME_RATE))


def native_span(start_us, end_us) -> dict:
    """Select nearest cumulative frame boundaries and transport their exact frame count."""
    start = round(Fraction(start_us) * NATIVE_FRAME_RATE / 1_000_000)
    end = round(Fraction(end_us) * NATIVE_FRAME_RATE / 1_000_000)
    if end <= start:
        raise ValueError('A selected span is shorter than one native frame; review its measured span')
    return {'start_us': frame_time(start), 'end_us': frame_time(end),
            'duration_us': frame_time(end - start), 'start_frame': start, 'end_frame': end}


def native_cue(cue: dict) -> dict:
    """Keep cue text while selecting nearest native start and end frames."""
    return {**cue, **native_span(cue['start_us'], cue['end_us'])}


def project_native_timeline(plan: dict) -> None:
    """Map unchanged source playback onto a continuous native grid and retain original spans."""
    plan['native_videos'] = [{**row, **native_span(row['start_us'], row['start_us'] + row['duration_us'])}
                             for row in plan['videos']]
    body_frame = plan['native_videos'][-1]['end_frame']
    body_time = Fraction(body_frame * 1_000_000, NATIVE_FRAME_RATE)
    plan['native_body_end_us'] = frame_time(body_frame)

    def source_endpoint(time_us):
        for original, selected in zip(plan['videos'], plan['native_videos']):
            end = original['start_us'] + original['duration_us']
            if original['start_us'] <= time_us < end or time_us == plan['body_end_us'] == end:
                start = Fraction(selected['start_frame'] * 1_000_000, NATIVE_FRAME_RATE)
                stop = Fraction(selected['end_frame'] * 1_000_000, NATIVE_FRAME_RATE)
                # Source playback is not stretched: only the destination offset changes.
                return min(stop, start + time_us - original['start_us'])
        raise ValueError('A subtitle endpoint has no selected source interval')

    plan['native_subtitles'] = [native_cue({**cue, 'start_us': source_endpoint(cue['start_us']),
                                           'end_us': source_endpoint(cue['end_us'])})
                                for cue in plan['subtitles']]
    end_frame = body_frame
    for kind in ('ending', 'ending_audio', 'ending_effect', 'bgm'):
        if kind not in plan:
            continue
        original = plan[kind]
        if kind == 'bgm':
            span = native_span(0, min(body_time, original['duration_us']))
        else:
            span = native_span(body_time, body_time + original['duration_us'])
        selected = {**original, **span}
        if kind == 'ending_effect':
            source_frames = math.floor(Fraction(original['source_duration_us'] * NATIVE_FRAME_RATE, 1_000_000))
            if source_frames < 1:
                raise ValueError('The ending effect is shorter than one native frame')
            target_frames = span['end_frame'] - span['start_frame'] if original['speed'] != 1 else source_frames
            selected.update(source_duration_us=frame_time(source_frames),
                            end_frame=body_frame + target_frames, end_us=frame_time(body_frame + target_frames),
                            duration_us=frame_time(target_frames), speed=source_frames / target_frames)
        plan['native_' + kind] = selected
        if kind == 'ending':
            end_frame = selected['end_frame']
    plan['native_duration_us'] = frame_time(end_frame)


def resolve_draft_target(request: dict, drafts_dir: str) -> tuple[Path, Path, int, str]:
    """Validate the target before acquiring its nonblocking generation lease."""
    if not isinstance(request, dict) or request.get('audio_mode') != 'embedded' or 'audio' in request:
        raise ValueError('The AA backend requires audio_mode=embedded and no independent audio input')
    project, root = Path(request['project']), Path(drafts_dir)
    if not project.is_absolute() or not project.is_dir() or not root.is_absolute() or not root.is_dir():
        raise ValueError('project and drafts_dir must be existing absolute directories')
    episode = request['episode']
    if isinstance(episode, bool) or not isinstance(episode, int) or episode < 1:
        raise ValueError('episode must be a positive integer')
    prefix = request['name_prefix']
    if (not isinstance(prefix, str) or not prefix.strip() or re.search(r'[\\/\x00-\x1f<>:"|?*]', prefix)
            or prefix.endswith((' ', '.')) or prefix in ('.', '..')):
        raise ValueError('name_prefix must be a safe, unique Windows draft name')
    name = prefix + str(episode).zfill(2)
    if re.match(r'(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)', name):
        raise ValueError('Windows-reserved draft name')
    return project, root, episode, name


def prepare_plan(request: dict, drafts_dir: str, *, lifetime: ExitStack | None = None) -> tuple[dict, Path]:
    """Retain selected inputs; the generator owns guards through native exit and readback."""
    project, root, episode, name = resolve_draft_target(request, drafts_dir)
    draft_path = root / name
    if draft_path.exists():
        raise ValueError('Draft already exists; choose a new name_prefix')
    inputs = request['videos']
    if not isinstance(inputs, list) or not inputs:
        raise ValueError('videos must contain the selected episode files in shot order')
    sources = [require_file(path, 'videos') for path in inputs]
    timeline_path = require_file(request['timeline'], 'timeline')
    subtitle_path = require_file(request['subtitle_srt'], 'subtitle_srt')
    timeline = json.loads(timeline_path.read_text(encoding='utf-8-sig'))
    clips = timeline.get('clips') if isinstance(timeline, dict) else None
    if not isinstance(clips, list) or len(clips) != len(sources):
        raise ValueError('Timeline clips and selected videos must match one-to-one')
    shots = [row.get('shot') if isinstance(row, dict) else None for row in clips]
    if any(isinstance(shot, bool) or not isinstance(shot, int) or shot < 1 for shot in shots) or len(set(shots)) != len(shots):
        raise ValueError('Timeline shot IDs must be distinct positive integers')
    verify_draft_episode_scope(project, episode, root, sources, shots, timeline=timeline_path, subtitle=subtitle_path)
    check_videos(find_project(project, str(project)), sources)
    ordered = sorted(clips, key=lambda row: row.get('start_us', -1))
    cursor = 0
    for row in ordered:
        if (any(isinstance(row.get(field), bool) or not isinstance(row.get(field), int)
                for field in ('start_us', 'duration_us'))
                or row['start_us'] != cursor or row['duration_us'] <= 0):
            raise ValueError('The body timeline must be continuous with positive integer microsecond durations')
        if row.get('source_start_us', 0) != 0 or row.get('speed', 1) != 1:
            raise ValueError('This AA source-preserving mode requires unretimed clips beginning at source time zero')
        cursor += row['duration_us']
    policy = _policy.resolve_delivery(timeline, project)
    ratio = native_ratio(policy['width'], policy['height'])
    policy = _policy.apply_switches({**policy, 'ending_duration_us': 2_000_000 if ratio == '9:16' else 0},
                                    delivery_switches(request))
    if policy['visual_medium'] is None:
        policy['warnings'] = [
            'visual_medium is missing; retaining the legacy AI mark. Windows AA adds an ending only for 9:16.'
            if warning == _policy.LEGACY_WARNING else warning for warning in policy['warnings']]
    clock = body_clock(timeline, cursor, 200_000, 2_000_000)
    _policy.reject_animation_ending(timeline, cursor, policy)
    if clock['included']:
        raise ValueError('Embedded-audio mode requires body-only source selections; an included ending must be prepared separately')
    overlay = read_subtitle_overlay_report(request)
    verify_draft_subtitle_clock(request, clips, sources, overlay)
    empty_overlay = overlay is not None and overlay['overlay_cue_count'] == 0
    cues = parse_subtitles(subtitle_path, allow_empty=empty_overlay)
    if overlay is not None and len(cues) != overlay['overlay_cue_count']:
        raise ValueError('The selected SRT cue count differs from the subtitle overlay report')
    if empty_overlay:
        original = require_file(overlay['report'].get('original_srt'), 'original_srt')
        if (file_hash(original) != overlay['report'].get('original_srt_sha256')
                or len(parse_subtitles(original)) != overlay['report']['original_cue_count']):
            raise ValueError('Zero overlay original subtitle hash or cue count changed')
    if any(cue['start_us'] < 0 or cue['end_us'] > clock['body_end_us'] for cue in cues):
        raise ValueError('Subtitle times must remain inside the selected episode body')
    subtitle_warnings = []
    if os.environ.get('MUSE_FORCE_SUBTITLE_VISUAL') == '1':
        cues, subtitle_warnings = product_subtitle_cues(cues, str(subtitle_path))
    parent = project / 'editing/draft-materials'
    parent.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix=f'ep{episode:02d}-aa-', dir=parent))
    guard = lifetime.enter_context(DraftStageGuard(stage)) if lifetime is not None else None
    hashes = []

    def retain(source: Path, relative: str) -> Path:
        destination = stage / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        digest = file_hash(source)
        shutil.copy2(source, destination)
        if guard is not None:
            guard.protect_file(destination)
        if file_hash(destination) != digest or file_hash(source) != digest:
            raise ValueError(f'Selected input changed during retention: {source}')
        hashes.append({'source': str(source), 'retained': str(destination), 'sha256': digest})
        return destination

    retain(timeline_path, 'timeline.json')
    retain(subtitle_path, 'subtitles.srt')
    if os.environ.get('MUSE_FORCE_SUBTITLE_VISUAL') == '1':
        write_product_subtitles(stage / 'subtitles-product.srt', cues)
    if overlay is not None:
        retain(Path(overlay['source_path']), 'subtitle-overlay-report.json')
    by_shot = dict(zip(sorted(shots), sources))
    warnings = [*policy['warnings'], *clock['warnings'], *subtitle_warnings]
    videos = []
    for row in ordered:
        original = by_shot[row['shot']]
        retained = retain(original, f'video/shot_{row["shot"]:03d}{original.suffix}')
        measured = probe(retained)
        if not measured['video']:
            raise ValueError(f'The selected body source is not a video: {original}')
        if row['duration_us'] > measured['duration_us'] + 200_000:
            raise ValueError(f'The selected source is shorter than its timeline interval: {original}')
        if not measured['audio']:
            warnings.append(f'镜头 {row["shot"]} 没有内嵌音频流；未伪造或替换声音，请核对这是否符合原片。')
        videos.append({'shot': row['shot'], 'path': str(retained), 'original': str(original),
                       'width': measured['width'], 'height': measured['height'],
                       'source_sha256': file_hash(retained), 'start_us': row['start_us'],
                       'source_duration_us': measured['duration_us'],
                       'video_duration_us': measured.get('video_duration_us') or measured['duration_us'],
                       'duration_us': row['duration_us'], 'has_audio': measured['audio']})
    plan = {'schema_version': 1, 'audio_mode': 'embedded', 'name': name, 'ref': 'local://' + name,
            'ratio': ratio,
            'drafts_dir': str(root), 'draft_path': str(draft_path), 'videos': videos,
            'subtitles': cues,
            'native_frame_rate': NATIVE_FRAME_RATE, 'body_end_us': clock['body_end_us'],
            'duration_us': clock['body_end_us'] + policy['ending_duration_us'],
            'delivery': policy, 'audio': audio_gains(timeline, project),
            'draft_style': draft_style(timeline, project, enforce_product=(
                os.environ.get('MUSE_FORCE_SUBTITLE_VISUAL') == '1' and policy['height'] > policy['width'])),
            'warnings': warnings, 'materials': hashes}
    if ratio == '16:9':
        plan['draft_style']['subtitle'].update(resolve_landscape_subtitle_style())
    if overlay is not None:
        plan['subtitle_overlay'] = {key: value for key, value in overlay.items()
                                    if key not in ('source_path', 'report')}
        plan['subtitle_overlay']['report_path'] = str(stage / 'subtitle-overlay-report.json')
        warnings.extend(plan['subtitle_overlay']['warnings'])
    plan['subtitle_font'] = native_font_choice(
        plan['draft_style']['subtitle']['font_family'], bind_local=binds_local_font(policy), required=(
            os.environ.get('MUSE_FORCE_SUBTITLE_VISUAL') == '1' and policy['height'] > policy['width']))
    warnings.extend(plan['subtitle_font']['warnings'])
    if request.get('bgm'):
        decision = bgm_import(request.get('bgm_role'))
        warnings.extend(decision['warnings'])
        if decision['include']:
            source = require_file(request['bgm'], 'bgm')
            retained = retain(source, 'audio/bgm' + source.suffix)
            measured = probe(retained)
            if not measured['audio']:
                raise ValueError('The selected BGM has no audio stream')
            duration = min(measured['duration_us'], clock['body_end_us'])
            if duration < clock['body_end_us']:
                warnings.append('BGM 短于正文；按所选实际区间保留，不自动循环补齐。')
            plan['bgm'] = {'path': str(retained), 'duration_us': duration}
    project_native_timeline(plan)
    if policy['ending_duration_us']:
        target = stage / 'ending.png'
        plan['ending'] = ending_image(Path(videos[-1]['path']), plan['native_videos'][-1]['duration_us'], target)
        image = probe(target, allow_still=True)
        plan['ending'].update(width=image['width'], height=image['height'])
        if request.get('ending_audio'):
            source = require_file(request['ending_audio'], 'ending_audio')
            retained = retain(source, 'audio/ending' + source.suffix)
            measured = probe(retained)
            if not measured['audio']:
                raise ValueError('The selected ending audio has no audio stream')
            plan['ending_audio'] = {'path': str(retained),
                                    'duration_us': min(measured['duration_us'], policy['ending_duration_us'])}
        if request.get('ending_effect'):
            source = require_file(request['ending_effect'], 'ending_effect')
            retained = retain(source, 'ending-effect' + source.suffix)
            measured = probe(retained)
            if not measured['video']:
                raise ValueError('The selected ending effect has no video stream')
            # The already bundled library supplies the same explicit screen resource
            # used by the existing draft writer; no new engine or font is installed.
            from pyJianYingDraft import MixModeType
            resource = MixModeType.滤色.value.resource_id
            if not isinstance(resource, str) or not resource.isdigit():
                raise ValueError('The installed screen-blend resource metadata is unavailable')
            fit = _policy.ending_effect_fit(timeline)
            video_duration = measured.get('video_duration_us')
            if video_duration is None:
                video_duration = measured['duration_us']
                warnings.append('片尾特效缺少独立视频流时长；使用容器时长准备候选，需核对实际影像终点。')
            source_duration = (video_duration if fit == 'stretch_to_window'
                               else min(video_duration, policy['ending_duration_us']))
            target_duration = policy['ending_duration_us'] if fit == 'stretch_to_window' else source_duration
            plan['ending_effect'] = {'path': str(retained), 'source_duration_us': source_duration,
                                     'material_duration_us': measured['duration_us'],
                                     'width': measured['width'], 'height': measured['height'],
                                     'duration_us': target_duration, 'speed': source_duration / target_duration,
                                     'blend_resource_id': resource}
    for suffix in ('.review.txt', '.blocked'):
        note = Path(str(subtitle_path) + suffix)
        if note.is_file():
            retain(note, 'subtitles.srt' + suffix)
            warnings.append(f'所选字幕仍有待核说明：{note}')
    project_native_timeline(plan)
    for video, native in zip(plan['videos'], plan['native_videos']):
        # duration_us rounds upward only to transport a frame without CLI flooring.
        # Compare actual frame time against ffprobe's nearest integer microsecond.
        frame_duration = Fraction((native['end_frame'] - native['start_frame']) * 1_000_000, NATIVE_FRAME_RATE)
        if frame_duration > video['video_duration_us'] + Fraction(1, 2):
            raise ValueError(f'镜头 {video["shot"]} 的原生 30fps 时窗超出完整源视频时长；'
                             '未创建草稿，保留原素材。请核对时间线并选择源视频内可用的完整帧时窗，不延长源时段或改速绕过。')
    (stage / 'aa-plan.json').write_text(json.dumps(plan, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return plan, stage


def extract_nodes(document) -> list[dict]:
    """Normalize the native extract response without treating unknown output as success."""
    if isinstance(document, dict) and isinstance(document.get('json_result'), str):
        document = json.loads(document['json_result'])
    if isinstance(document, dict) and isinstance(document.get('value'), list):
        document = document['value']
    if not isinstance(document, list) or any(not isinstance(row, dict) for row in document):
        raise ValueError('Jianying extract did not return a node array')
    return document


def native_source_path(source: str) -> Path:
    """Decode native local/file resource URIs while preserving ordinary filesystem paths."""
    for prefix in ('local:///', 'file:///'):
        if source.startswith(prefix):
            source = unquote(source[len(prefix):])
            if not re.match(r'^[A-Za-z]:[\\/]', source):
                source = '/' + source
            break
    if re.match(r'^/[A-Za-z]:[\\/]', source):
        source = source[1:]
    return Path(source)


def verify_readback(plan: dict, result: dict) -> dict:
    """Compare saved content and timing; report AI notice size discrepancies without blocking."""
    if not isinstance(result, dict) or result.get('ok') is not True or result.get('ref') != plan['ref']:
        raise ValueError('AA adapter did not save the requested candidate')
    nodes = extract_nodes(result['full'])
    by_id = {row['id']: row for row in nodes if isinstance(row.get('id'), str)}
    canvases = [row['attributes'] for row in nodes if row.get('type') == 'draft']
    if len(canvases) != 1 or native_ratio(canvases[0]['width'], canvases[0]['height']) != plan['ratio']:
        raise ValueError('The saved native canvas aspect ratio differs from the selected project')
    tracks = {}
    for row in extract_nodes(result['timeline']):
        if row.get('type') == 'track':
            for identifier in row.get('attributes', {}).get('segments', []):
                if identifier in tracks:
                    raise ValueError('A saved segment belongs to multiple native tracks')
                tracks[identifier] = row['id']
    body_ids = result.get('body_segment_ids')
    subtitle_ids = result.get('subtitle_segment_ids')
    if not isinstance(body_ids, list) or len(body_ids) != len(plan['videos']):
        raise ValueError('The saved body segment count differs from the selected videos')
    if not isinstance(subtitle_ids, list) or len(subtitle_ids) != len(plan['subtitles']):
        raise ValueError('The saved subtitle count differs from the corrected SRT')

    def timing(node, start, duration):
        actual = node.get('timeline', {})
        beginning, length = actual.get('start.ms'), actual.get('duration.ms')
        if (any(isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value)
                for value in (beginning, length)) or beginning < 0 or length <= 0
                or abs(beginning * 1000 - start) > 1000 or abs(length * 1000 - duration) > 1000):
            raise ValueError('A saved segment moved outside its requested measured interval')

    def geometry(node, selected):
        attributes, layout = node.get('attributes', {}), node.get('layout', {})
        if (attributes.get('width') != selected['width'] or attributes.get('height') != selected['height']
                or attributes.get('crop') != [0, 0, 1, 1]
                or any(layout.get(key) != value for key, value in
                       [('position_x', 0), ('position_y', 0), ('rotation', 0), ('scale_x', 1), ('scale_y', 1)])):
            raise ValueError('A saved source changed its dimensions, crop or neutral layout')

    timeline_offsets = []

    def record_span(kind, identifier, start, duration, row):
        actual = row['timeline']
        timeline_offsets.append({'kind': kind, 'id': identifier,
                                 'requested_start_us': start, 'requested_end_us': start + duration,
                                 'saved_start_us': actual['start.ms'] * 1000,
                                 'saved_end_us': (actual['start.ms'] + actual['duration.ms']) * 1000})

    previous_end_frame = 0
    for original, selected, identifier in zip(plan['videos'], plan['native_videos'], body_ids):
        row = by_id.get(identifier, {})
        attributes = row.get('attributes', {})
        if row.get('type') != 'video' or not isinstance(attributes.get('source'), str):
            raise ValueError('A saved body segment lost its video source')
        saved_source = native_source_path(attributes['source'])
        if not saved_source.is_file() or file_hash(saved_source) != selected['source_sha256']:
            raise ValueError('A saved body source differs from the original selected bytes')
        if (not math.isclose(float(attributes.get('volume', -1)), plan['audio']['master_gain'])
                or not math.isclose(float(attributes.get('speed', -1)), 1)
                or float(attributes.get('start.ms', -1)) != 0):
            raise ValueError('A saved body segment changed source audio gain or playback speed')
        timing(row, selected['start_us'], selected['duration_us'])
        geometry(row, selected)
        actual = row['timeline']
        actual_start = round(Fraction(str(actual['start.ms'])) * NATIVE_FRAME_RATE / 1000)
        actual_end = round(Fraction(str(actual['start.ms'] + actual['duration.ms'])) * NATIVE_FRAME_RATE / 1000)
        if actual_start != previous_end_frame:
            raise ValueError('The saved native body contains a gap or overlapping source clips')
        previous_end_frame = actual_end
        record_span('body', identifier, original['start_us'], original['duration_us'], row)
    body_tracks = {tracks.get(identifier) for identifier in body_ids}
    if None in body_tracks or len(body_tracks) != 1:
        raise ValueError('The selected body videos are not on one continuous native track')
    subtitle_offsets = []
    for original, selected, identifier in zip(plan['subtitles'], plan['native_subtitles'], subtitle_ids):
        row = by_id.get(identifier, {})
        content = row.get('attributes', {}).get('content')
        if isinstance(content, str):
            content = json.loads(content).get('text')
        if row.get('type') != 'text' or content != selected['text']:
            raise ValueError('Saved subtitle text differs from the corrected SRT')
        attributes, layout = row.get('attributes', {}), row.get('layout', {})
        size, x, y = attributes.get('font_size'), layout.get('position_x'), layout.get('position_y')
        expected = plan['draft_style']['subtitle']
        expected_y = (expected['editor_y'] / canvases[0]['height']
                      if 'editor_y' in expected else expected['transform_y'])
        if (any(isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value)
                for value in (size, x, y)) or not math.isclose(size, expected['font_size_ui'])
                or not math.isclose(x, 0, abs_tol=1e-6)
                or not math.isclose(y, expected_y, abs_tol=1e-6)):
            raise ValueError('Saved subtitle size or position differs from the selected draft style')
        timing(row, selected['start_us'], selected['duration_us'])
        actual = row['timeline']
        subtitle_offsets.append({'id': identifier,
                                 'requested_start_us': original['start_us'], 'requested_end_us': original['end_us'],
                                 'saved_start_us': actual['start.ms'] * 1000,
                                 'saved_end_us': (actual['start.ms'] + actual['duration.ms']) * 1000})
    expected_audio_ids = set()
    for kind, start, gain, node_type in [('bgm', 0, plan['audio']['bgm_gain'], 'audio'),
                                         ('ending_audio', plan['body_end_us'], 1, 'audio'),
                                         ('ending', plan['body_end_us'], 0, 'video'),
                                         ('ending_effect', plan['body_end_us'], 0, 'video')]:
        identifier_key = 'ending_image_segment_id' if kind == 'ending' else kind + '_segment_id'
        identifier = result.get(identifier_key)
        if kind not in plan:
            if identifier is not None:
                raise ValueError('An unselected audio or ending segment was added')
            continue
        selected = plan['native_' + kind]
        row = by_id.get(identifier, {})
        if row.get('type') != node_type or identifier not in tracks:
            raise ValueError(f'The selected {kind} segment was not saved')
        if kind != 'ending' and tracks[identifier] in body_tracks:
            raise ValueError('Independent audio was placed on the body-video track')
        attributes = row.get('attributes', {})
        if not math.isclose(float(attributes.get('volume', -1)), gain):
            raise ValueError(f'The saved {kind} volume differs from the selected gain')
        if kind == 'ending_effect':
            if tracks[identifier] in body_tracks:
                raise ValueError('The ending effect did not remain on an independent overlay track')
            if not math.isclose(float(attributes.get('speed', -1)), selected['speed']):
                raise ValueError('The ending effect speed differs from its selected fit')
            command = ['draft', 'video', 'mix-mode', '--ref', plan['ref'], '--seg-id', identifier,
                       '--resource', 'vimo://' + plan[kind]['blend_resource_id'], '--enable']
            if not any(event.get('step') == 'ending-effect-screen' and event.get('arguments') == command
                       for event in result.get('events', []) if isinstance(event, dict)):
                raise ValueError('The explicit ending screen-blend command was not recorded')
        actual_source = attributes.get('source')
        if not isinstance(actual_source, str):
            raise ValueError(f'The saved {kind} source is missing')
        actual_source = native_source_path(actual_source)
        if not actual_source.is_file() or file_hash(actual_source) != file_hash(Path(plan[kind]['path'])):
            raise ValueError(f'The saved {kind} source differs from the selected bytes')
        timing(row, selected['start_us'], selected['duration_us'])
        record_span(kind, identifier, start, plan[kind]['duration_us'], row)
        if node_type == 'video':
            geometry(row, plan[kind])
        if node_type == 'audio':
            expected_audio_ids.add(identifier)
    actual_audio_ids = {row['id'] for row in nodes if row.get('type') == 'audio'}
    if actual_audio_ids != expected_audio_ids:
        raise ValueError('The native draft contains an unselected independent audio segment')
    body_members = {identifier for identifier, track in tracks.items() if track in body_tracks}
    expected_members = set(body_ids)
    if 'ending' in plan:
        expected_members.add(result.get('ending_image_segment_id'))
    if body_members != expected_members:
        raise ValueError('The body track contains unselected clips or inserted still frames')
    actual_video_ids = {row['id'] for row in nodes if row.get('type') == 'video'}
    expected_video_ids = expected_members | ({result['ending_effect_segment_id']} if 'ending_effect' in plan else set())
    if actual_video_ids != expected_video_ids:
        raise ValueError('The native draft contains an unselected video or image segment')
    expected_text_ids = set(subtitle_ids)
    watermark_id = result.get('watermark_segment_id')
    watermark_font_size = {'status': 'not_applicable'}
    warnings = []
    if plan['delivery']['add_watermark']:
        notice = by_id.get(watermark_id, {})
        content = notice.get('attributes', {}).get('content')
        if not isinstance(content, str) or json.loads(content).get('text') != '内容由AI生成':
            raise ValueError('The selected editable AI notice was not saved')
        size = notice.get('attributes', {}).get('font_size')
        expected_size = plan['draft_style']['watermark']['font_size_ui']
        valid_size = not isinstance(size, bool) and isinstance(size, (int, float)) and math.isfinite(size)
        status = ('matched' if math.isclose(size, expected_size) else 'mismatch') if valid_size else 'unverified'
        watermark_font_size = {'status': status, 'requested_font_size_ui': expected_size,
                               'saved_font_size_ui': size if valid_size else None}
        if status == 'mismatch':
            warnings.append(f'AI 内容标识字号回读为 {size:g}，与请求 {expected_size:g} 不一致；'
                            '候选已保留，请在剪映中核对。')
        elif status == 'unverified':
            warnings.append(f'AI 内容标识字号回读缺失或不是有限数值，无法验证请求字号 {expected_size:g}；'
                            '候选已保留，请在剪映中核对。')
        timing(notice, 0, plan['native_duration_us'])
        record_span('watermark', watermark_id, 0, plan['duration_us'], notice)
        expected_text_ids.add(watermark_id)
    elif watermark_id is not None:
        raise ValueError('An unselected AI notice was added')
    actual_text_ids = {row['id'] for row in nodes if row.get('type') == 'text'}
    if actual_text_ids != expected_text_ids:
        raise ValueError('The native draft contains an unselected text segment')
    for material in plan['materials']:
        if file_hash(Path(material['source'])) != material['sha256'] or file_hash(Path(material['retained'])) != material['sha256']:
            raise ValueError('A selected input changed while the native draft was built')
    max_offset = max((abs(row['saved_' + end + '_us'] - row['requested_' + end + '_us'])
                      for row in subtitle_offsets for end in ('start', 'end')), default=0)
    timeline_offset = max(abs(row['saved_' + end + '_us'] - row['requested_' + end + '_us'])
                          for row in timeline_offsets for end in ('start', 'end'))
    subtitle_font = {**plan['subtitle_font'], 'warnings': list(plan['subtitle_font']['warnings'])}
    if not subtitle_ids:
        subtitle_font.update(status='notApplicable', delivery_ready=True)
    return {'saved_readback': True, 'source_bytes_preserved': True, 'subtitle_font': subtitle_font,
            'watermark_font_size': watermark_font_size, 'warnings': warnings,
            'source_audio_mode': 'embedded', 'subtitle_times_preserved': max_offset == 0,
            'timeline_times_preserved': timeline_offset == 0,
            'timeline_timing': {'native_frame_rate': plan['native_frame_rate'],
                                'max_endpoint_offset_us': timeline_offset, 'segments': timeline_offsets,
                                'continuous_body_verified': True, 'source_retimed': False},
            'subtitle_timing': {'native_frame_rate': plan['native_frame_rate'],
                                'max_endpoint_offset_us': max_offset, 'cues': subtitle_offsets},
            'geometry': {'canvas': canvases[0], 'source_dimensions_and_neutral_layout_verified': True,
                         'visual_verified': False},
            'independent_bgm_verified': 'bgm' in plan,
            'ending_effect_mix_mode': ({'resource_id': plan['ending_effect']['blend_resource_id'],
                                       'command_applied': True, 'visual_verified': False}
                                      if 'ending_effect' in plan else None),
            'body_segments': len(body_ids), 'subtitle_segments': len(subtitle_ids),
            'editor_open_verified': False, 'listening_verified': False}


WATERMARK_TEXT = '内容由AI生成'


def apply_native_subtitle_font(content: dict, plan: dict, result: dict, font_path: str) -> dict:
    """Point every saved subtitle style span at the retained font and label the AI notice track.

    Subtitle segments are matched by the CLI's returned IDs, or else by exact cue text
    and native start time. The AI notice keeps its editor font; its own track receives
    the name that every font verifier excludes. ``content`` is changed in place.
    """
    groups, tracks = content.get('materials'), content.get('tracks')
    if not isinstance(groups, dict) or not isinstance(groups.get('texts'), list) or not isinstance(tracks, list):
        raise ValueError('草稿缺少可读文字素材或轨道数组')
    rows = [(track, segment) for track in tracks if isinstance(track, dict) and track.get('type') == 'text'
            for segment in (track.get('segments') if isinstance(track.get('segments'), list) else [])
            if isinstance(segment, dict)]
    texts = {}
    for material in groups['texts']:
        if isinstance(material, dict) and isinstance(material.get('id'), str):
            texts.setdefault(material['id'], []).append(material)

    def material_of(segment):
        found = texts.get(segment.get('material_id'), [])
        if len(found) != 1 or not isinstance(found[0].get('content'), str):
            raise ValueError('文字片段没有唯一且可读的文字素材')
        return found[0]

    def text_of(segment):
        document = json.loads(material_of(segment)['content'])
        return document.get('text') if isinstance(document, dict) else None

    def start_of(segment):
        value = segment.get('target_timerange', {}).get('start') if isinstance(segment.get('target_timerange'), dict) else None
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValueError('文字片段缺少整数微秒起点')
        return value

    def by_id(identifier):
        key = str(identifier).upper()
        return [row for row in rows if str(row[1].get('id')).upper() == key] if identifier else []

    watermark = None
    if plan['delivery']['add_watermark']:
        found = by_id(result.get('watermark_segment_id'))
        if len(found) != 1:
            found = [row for row in rows if text_of(row[1]) == WATERMARK_TEXT]
        if len(found) != 1:
            raise ValueError('无法在保存的草稿中唯一定位 AI 内容标识')
        watermark = found[0]
    cues = plan['native_subtitles']
    identifiers = result.get('subtitle_segment_ids') or []
    matches = [by_id(identifier) for identifier in identifiers]
    matched_by = 'segment_id'
    if len(identifiers) != len(cues) or any(len(found) != 1 for found in matches):
        matched_by = 'text_and_start'
        candidates = [row for row in rows if watermark is None or row[1] is not watermark[1]]
        matches = [[row for row in candidates if text_of(row[1]) == cue['text']
                    and abs(start_of(row[1]) - cue['start_us']) <= 1000] for cue in cues]
    if any(len(found) != 1 for found in matches):
        raise ValueError('保存的字幕片段无法与本集字幕逐条对应')
    selected = [found[0] for found in matches]
    chosen = {id(segment) for _, segment in selected}
    if len(chosen) != len(selected) or (watermark is not None and id(watermark[1]) in chosen):
        raise ValueError('保存的字幕片段与 AI 内容标识或其他字幕重复')
    if any(id(segment) not in chosen and (watermark is None or segment is not watermark[1]) for _, segment in rows):
        raise ValueError('保存的草稿含有未选的文字片段')
    if any(track.get('name') == draft_fonts.WATERMARK_TRACK for track, _ in selected):
        raise ValueError('字幕片段位于 AI 内容标识专用轨道名下')
    material_fields, other_font_fields = set(), set()
    for (_, segment), cue in zip(selected, cues):
        if text_of(segment) != cue['text']:
            raise ValueError('保存的字幕文字与本集字幕不一致')
        material = material_of(segment)
        document = json.loads(material['content'])
        styles = document.get('styles')
        if not isinstance(styles, list) or not styles or any(not isinstance(span, dict) for span in styles):
            raise ValueError('字幕文字素材没有可写入字体的样式段')
        for span in styles:
            span['font'] = {'id': '', 'path': font_path}
        material['content'] = json.dumps(document, ensure_ascii=False)
        # Top-level copies mirror the span reference so no field keeps naming the default font.
        for field, value in (('font_path', font_path), ('font_resource_id', ''), ('font_id', '')):
            if field in material:
                material[field] = value
                material_fields.add(field)
        other_font_fields.update(key for key in material if key.startswith('font') and key not in material_fields)
    notice_track = None
    if watermark is not None:
        track = watermark[0]
        if len(track.get('segments', [])) != 1:
            raise ValueError('AI 内容标识与其他文字共用一条轨道')
        notice_track = {'previous_name': track.get('name'), 'name': draft_fonts.WATERMARK_TRACK}
        track['name'] = draft_fonts.WATERMARK_TRACK
    return {'method': 'post_save_local_file', 'matched_by': matched_by,
            'segment_ids': [segment.get('id') for _, segment in selected],
            'material_fields': sorted(material_fields), 'other_font_fields': sorted(other_font_fields),
            'watermark_track': notice_track, 'editor_verified': False}


def replace_saved_file(path: Path, data: bytes) -> None:
    """Replace one saved draft file through a sibling temporary file."""
    handle, temporary = tempfile.mkstemp(prefix='.muse-' + path.name + '-', suffix='.tmp', dir=path.parent)
    try:
        with os.fdopen(handle, 'wb') as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def bind_saved_subtitle_font(plan: dict, result: dict, choice: dict) -> dict:
    """Copy the selected bundled font into the saved candidate and bind it after the CLI exits.

    Only a pending local-file choice changes the saved project. An unreadable project,
    an inconsistent text track or a failed readback returns ``delivery_ready: false``
    and keeps the editable candidate for repair.
    """
    if choice.get('binding') != 'local_file' or choice.get('status') != 'localFilePending':
        return choice
    failed = {**choice, 'warnings': list(choice['warnings']), 'delivery_ready': False, 'binding_verified': False}
    draft = Path(plan['draft_path'])
    content_path = draft / 'draft_content.json'
    try:
        raw = content_path.read_bytes()
        content = json.loads(raw.decode('utf-8-sig'))
        if not isinstance(content, dict):
            raise ValueError('不是 JSON 对象')
    except (OSError, UnicodeError, ValueError) as error:
        failed['status'] = 'savedContentOpaque'
        failed['warnings'].append(f'剪映保存的 draft_content.json 无法按 JSON 读取（{error}），未写入字幕字体引用；'
                                  '候选已保留为待修，禁止交付。')
        return failed
    try:
        retained = draft_fonts.retain_managed_font(choice, draft)
        # The editor writes forward-slash Windows paths; verifiers compare this exact string.
        retained.update(path=Path(retained['path']).as_posix(), license_path=Path(retained['license_path']).as_posix())
        patch = apply_native_subtitle_font(content, plan, result, retained['path'])
        encoded = json.dumps(content, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        replace_saved_file(content_path, (codecs.BOM_UTF8 if raw.startswith(codecs.BOM_UTF8) else b'') + encoded)
        saved = json.loads(content_path.read_bytes().decode('utf-8-sig'))
        if saved != content:
            raise ValueError('回读的 draft_content.json 与写入内容不一致')
    except (OSError, UnicodeError, ValueError, KeyError, TypeError) as error:
        failed['status'] = 'bindingFailed'
        failed['warnings'].append(f'随稿字体写入剪映草稿失败：{error}；候选已保留为待修，禁止交付。')
        return failed
    checked = draft_fonts.verify_saved_subtitle_font(saved, retained, expected_subtitle_count=len(plan['native_subtitles']))
    checked['native_patch'] = patch
    return checked


def generate_request(request: dict, drafts_dir: str) -> dict:
    """Keep this draft's lease and materials until native execution and saved checks settle."""
    _, root, _, name = resolve_draft_target(request, drafts_dir)
    with BuildLease(root, name), ExitStack() as lifetime:
        plan, stage = prepare_plan(request, drafts_dir, lifetime=lifetime)
        return generate_candidate(request, drafts_dir, plan, stage)


def verify_saved_candidate(plan: dict, result: dict, verification: dict) -> list[str]:
    """Reject readable inconsistencies; report opaque evidence as explicitly unverified."""
    warnings = []
    full_sources = {row['path']: row['source_duration_us'] for row in plan['videos']}
    if 'ending_effect' in plan:
        effect = plan['ending_effect']
        full_sources[effect['path']] = effect['material_duration_us']
    verify_native_material_durations(result.get('material_readback'), full_sources)
    verification['material_source_durations'] = {'status': 'verified', 'sources': len(full_sources)}
    try:
        verify_saved_identity(Path(plan['draft_path']), Path(plan['drafts_dir']), result['draft_id'])
        verification['saved_identity'] = {'status': 'verified'}
    except DraftIntegrityUnavailable as error:
        verification['saved_identity'] = {'status': 'unverified'}
        warnings.append(str(error))
    try:
        content = json.loads((Path(plan['draft_path']) / 'draft_content.json').read_text(encoding='utf-8-sig'))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        verification['embedded_source_ranges'] = {'status': 'unverified'}
        warnings.append(f'保存的正文源时窗不可读取，尚未验收：{error}。请保留草稿和素材，勿手动改写索引。')
    else:
        durations = {row['path']: row['source_duration_us'] for row in plan['videos']}
        video_durations = {row['path']: row['video_duration_us'] for row in plan['videos']}
        verify_embedded_source_ranges(content, durations.keys(), durations, source_window_durations=video_durations)
        verification['embedded_source_ranges'] = {'status': 'verified'}
    return warnings


def generate_candidate(request: dict, drafts_dir: str, plan: dict, stage: Path) -> dict:
    """Save one guarded native candidate without repairing or replacing existing projects."""
    configured = os.environ.get('MUSE_JIANYING_POWERSHELL')
    system_root = os.environ.get('SystemRoot')
    if not system_root and not configured:
        raise ValueError('SystemRoot is unavailable for the Windows draft adapter')
    powershell = Path(configured) if configured else Path(system_root) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
    if not powershell.is_absolute() or not powershell.is_file():
        raise ValueError('Windows PowerShell is unavailable for the AA draft adapter')
    receipt = stage / 'aa-runtime.json'
    invocation = native_run([str(powershell), '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
                             '-File', str(SCRIPT_ROOT / 'windows/aa-draft.ps1'),
                             '-PlanPath', str(stage / 'aa-plan.json'), '-ResultPath', str(receipt)])
    if not receipt.is_file():
        raise ValueError(f'AA adapter returned no receipt: {invocation.stderr[-3000:]}')
    result = json.loads(receipt.read_text(encoding='utf-8-sig'))
    if invocation.returncode or result.get('ok') is not True:
        raise ValueError(f'AA draft failed; keep {receipt} for recovery: {result.get("error", invocation.stderr[-3000:])}')
    verification = verify_readback(plan, result)
    saved_warnings = verify_saved_candidate(plan, result, verification)
    verification['subtitle_font'] = bind_saved_subtitle_font(plan, result, verification['subtitle_font'])
    warnings = list(dict.fromkeys([*plan['warnings'], *result.get('warnings', []), *verification['warnings'],
                                   *saved_warnings, *verification['subtitle_font']['warnings']]))
    if verification['timeline_timing']['max_endpoint_offset_us']:
        warnings.append('原视频文件保留且未变速；原生时间线按 30fps 映射连续片段，实际最大边界偏差为 '
                        f'{verification["timeline_timing"]["max_endpoint_offset_us"] / 1000:g} ms，'
                        '源片段可能发生帧边界裁取，不能视为原时长完全不变，详见回读记录。')
    if verification['subtitle_timing']['max_endpoint_offset_us']:
        warnings.append('字幕保留原始 SRT；原生草稿按 30fps 分别取最近起止帧，实际最大边界偏差为 '
                        f'{verification["subtitle_timing"]["max_endpoint_offset_us"] / 1000:g} ms，详见回读记录。')
    review_path = Path(plan['draft_path']) / 'muse-review.json'
    subtitle_font = verification['subtitle_font']
    font_ready = subtitle_font['delivery_ready']
    quality = 'needs_review' if font_ready else 'needs_repair'
    error = '' if font_ready else (
        f'请求字幕字体尚未绑定并验证，禁止交付。可编辑候选：{plan["draft_path"]}；核对记录：{review_path}')
    review = {'status': quality, 'backend': 'aa-jianying', 'warnings': warnings,
              'draft_style': plan['draft_style'], 'subtitle_font': subtitle_font,
              'verification': verification, 'runtime_receipt': str(receipt),
              'materials': plan['materials'], 'runtime': result['runtime'],
              'next': ('原生草稿已保存并回读；实际剪映打开、重开、字幕与声音仍需验收。' if font_ready else
                       '草稿字体待修，禁止交付；保留本候选，补齐后端字体绑定并重新验证。')}
    if 'subtitle_overlay' in plan:
        review['subtitle_overlay'] = plan['subtitle_overlay']
    candidate = {'episode': str(request['episode']).zfill(2), 'name': plan['name'],
                 'path': plan['draft_path'], 'id': result['draft_id'], 'success': font_ready,
                 'saved': True, 'error': error, 'subtitle_font': subtitle_font,
                 'quality': quality, 'warnings': warnings, 'review_path': str(review_path)}
    native_sources = (native_source_path(row['attributes']['source']) for row in extract_nodes(result['full'])
                      if row.get('type') in ('video', 'audio'))
    # The source receipt binds this review's digest when it carries a bound local font.
    review_path.write_text(json.dumps(review, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    if all(verification[key]['status'] == 'verified' for key in ('saved_identity', 'embedded_source_ranges')):
        warning = attach_episode_source_receipt(
            candidate, Path(plan['draft_path']), Path(drafts_dir), stage, request['episode'], plan['materials'],
            stage / 'timeline.json', stage / 'subtitles.srt', {row['shot']: Path(row['path']) for row in plan['videos']},
            native_sources=native_sources, path_decoder=native_source_path)
    else:
        warning = '草稿已保存，但无法核对本集的交付凭据：身份或正文源时窗尚未验证；保留候选，不能归入交付目录。'
        candidate['warnings'].append(warning)
    if warning is not None:
        # No receipt exists, so rewriting the review cannot invalidate a recorded digest.
        warnings = candidate['warnings']
        review['warnings'] = warnings
        review_path.write_text(json.dumps(review, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return {'success': font_ready, 'backend': 'aa-jianying', 'drafts_created': int(font_ready),
            'drafts': [candidate],
            'materials_dir': str(stage), 'quality': quality, 'warnings': warnings,
            **({'error': error} if error else {}),
            'library': {'name': 'aa-jianying', 'version': '1'}, 'editor_open_verified': False,
            'runtime': result['runtime'], 'verification': verification,
            **({'subtitle_overlay': plan['subtitle_overlay']} if 'subtitle_overlay' in plan else {})}


def main() -> None:
    """Accept the bounded file invocation used by the existing Muse draft tool."""
    logging.basicConfig(stream=sys.stderr, level=logging.WARNING)
    try:
        request_path, drafts_dir, limit = sys.argv[1:]
        path = Path(request_path)
        if path.stat().st_size > int(limit):
            raise ValueError('Draft request exceeds the configured input limit')
        request = json.loads(path.read_text(encoding='utf-8-sig'))
        print(json.dumps(generate_request(request, drafts_dir), ensure_ascii=False))
    except Exception as error:
        changed = getattr(error, 'changed_shots', None)
        print(json.dumps({'success': False, 'backend': 'aa-jianying', 'error': str(error),
                          **({'changed_shots': changed} if changed else {})}, ensure_ascii=False))
        raise SystemExit(1) from error


if __name__ == '__main__':
    main()
