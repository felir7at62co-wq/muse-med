"""Resolve editable-draft clocks and declared audio roles without inspecting speech."""

import json
import importlib.util
import math
from fractions import Fraction
import os
from pathlib import Path
import re

_text_spec = importlib.util.spec_from_file_location(
    'draft_subtitle_display', Path(__file__).resolve().parents[2] / 'tweet-drama-core/scripts/subtitle_display.py')
_text_policy = importlib.util.module_from_spec(_text_spec)
_text_spec.loader.exec_module(_text_policy)


def _prepared_source(path: Path, kind: str) -> tuple[Path, str, str | None] | None:
    """Recognize episode identities in the renderer's prepared-file layout."""
    if kind == 'video':
        episode = path.parent.name
        shot = re.fullmatch(r'shot_([0-9]+)\.mp4', path.name, re.I)
        if path.parent.parent.name.lower() == 'video' and re.fullmatch(r'[0-9]+', episode) and shot:
            return path.parents[2], episode, shot[1]
        return None
    directory, pattern = {
        'timeline': ('editing', r'([0-9]+)-timeline\.json'),
        'subtitle': ('editing', r'([0-9]+)\.srt'),
        'audio': ('audio', r'([0-9]+)\.wav'),
    }[kind]
    match = re.fullmatch(pattern, path.name, re.I)
    if path.parent.name.lower() == directory and match:
        return path.parents[1], match[1], None
    if kind == 'subtitle' and match:
        if path.parent.name.startswith('.subtitle-display-') and path.parent.parent.name.lower() == 'editing':
            return path.parents[2], match[1], None
        cache_episode = path.parent.parent.name
        if (path.parent.name.startswith('subtitle-display-') and re.fullmatch(r'[0-9]+', cache_episode)
                and path.parent.parent.parent.name == '.render_cache'
                and path.parent.parent.parent.parent.name.lower() == 'exports'):
            if cache_episode.lstrip('0') != match[1].lstrip('0'):
                raise ValueError(f'剪映草稿字幕 {path} 的文件名与渲染缓存目录集号不一致。')
            return path.parents[4], match[1], None
    return None


def _draft_script_id(project: Path) -> str | None:
    try:
        config = json.loads((project / 'project_config.json').read_text(encoding='utf-8-sig'))
    except (FileNotFoundError, json.JSONDecodeError, UnicodeError):
        return None
    value = config.get('jubian_script_id') if isinstance(config, dict) else None
    if type(value) is int and value > 0:
        return str(value)
    if isinstance(value, str) and re.fullmatch(r'[0-9]+', value):
        return value.lstrip('0') or None
    return None


def verify_draft_episode_scope(project: Path, episode: int, draft_root: Path, videos: list[Path], shots: list[int], *,
                               timeline: Path, subtitle: Path, audio: Path | None = None) -> None:
    """Reject contradictory prepared-file identities before copying a draft's inputs."""
    if draft_root.name == '02_剪映草稿':
        folder = re.fullmatch(r'(?:第\s*([0-9]+)\s*集|EP[ _-]?([0-9]+))', draft_root.parent.name, re.I)
        if folder and (folder[1] or folder[2]).lstrip('0') != str(episode):
            raise ValueError(f'剪映草稿目录 {draft_root} 与请求的第 {episode} 集不一致。')
    project = project.resolve(strict=True)
    script_ids = {project: _draft_script_id(project)}
    selections = [('timeline', timeline, None), ('subtitle', subtitle, None), ('audio', audio, None)]
    selections.extend(('video', video, shot) for video, shot in zip(videos, sorted(shots)))
    for kind, path, expected_shot in selections:
        if path is None:
            continue
        identity = _prepared_source(path.resolve(strict=True), kind)
        if identity is None:
            continue
        origin, source_episode, source_shot = identity
        if origin != project:
            if script_ids[project] is None:
                continue
            if origin not in script_ids:
                script_ids[origin] = _draft_script_id(origin)
            if script_ids[origin] is not None and script_ids[origin] != script_ids[project]:
                raise ValueError(f'剪映草稿文件 {path} 属于另一部剧。请选择当前项目的同集素材。')
        if source_episode.lstrip('0') != str(episode):
            raise ValueError(f'剪映草稿文件 {path} 属于第 {source_episode} 集，与请求的第 {episode} 集不一致。')
        if source_shot is not None and source_shot.lstrip('0') != str(expected_shot):
            raise ValueError(f'剪映草稿选片 {path} 的镜号与时间线的第 {expected_shot} 镜不一致。')


def product_subtitle_text(text: str) -> str:
    """Use the renderer's punctuation policy only in the product delivery mode."""
    if os.environ.get('MUSE_FORCE_SUBTITLE_VISUAL') == '1':
        return _text_policy.normalize_subtitle_display(text)
    return text


def product_subtitle_cues(cues: list[dict], source: str) -> tuple[list[dict], list[str]]:
    """Prepare a derived list and disclose empty results without changing the source."""
    prepared, warnings = [], []
    for cue in cues:
        text = product_subtitle_text(cue['text'])
        if not text.strip() and os.environ.get('MUSE_FORCE_SUBTITLE_VISUAL') == '1':
            warnings.append(f"字幕 {source} {cue['start_us']}–{cue['end_us']} 微秒仅含标点或空白，"
                            "未加入草稿；请核听该时段是否有需要补充的发声。原字幕文件未修改。")
            continue
        prepared.append({**cue, 'text': text})
    return prepared, warnings


def write_product_subtitles(path: Path, cues: list[dict]) -> None:
    """Write a candidate SRT without changing cue times or the original source."""
    def stamp(us: int) -> str:
        seconds, micros = divmod(us, 1_000_000)
        minutes, seconds = divmod(seconds, 60)
        hours, minutes = divmod(minutes, 60)
        return f'{hours:02d}:{minutes:02d}:{seconds:02d},{micros // 1000:03d}'
    blocks = [f"{index}\n{stamp(cue['start_us'])} --> {stamp(cue['end_us'])}\n{cue['text']}"
              for index, cue in enumerate(cues, start=1)]
    path.write_text('\n\n'.join(blocks) + ('\n' if blocks else ''), encoding='utf-8')


PRODUCT_VISUAL_ENV = {'portrait': 'MUSE_DEFAULT_SUBTITLE_VISUAL', 'landscape': 'MUSE_LANDSCAPE_SUBTITLE_VISUAL'}
PRODUCT_EDITOR_FONT_SIZE_UI = {'portrait': 11.0, 'landscape': 5.5}
"""Product editor sizes; landscape is half of portrait on canvases that share a 1080 short side."""


def product_orientation(width: int, height: int) -> str | None:
    """Name the product visual that replaces saved subtitle styles on this canvas, or None.

    Portrait output is enforced whenever the product mode is on and requires its visual.
    Landscape output is enforced only when a landscape visual is configured; square output
    and other deployments keep the project's own subtitle styles.
    """
    if os.environ.get('MUSE_FORCE_SUBTITLE_VISUAL') != '1':
        return None
    if height > width:
        return 'portrait'
    if width > height and os.environ.get(PRODUCT_VISUAL_ENV['landscape']):
        return 'landscape'
    return None


def subtitle_visual(timeline: dict, project: Path | None = None, *, _ignore_force: bool = False,
                    orientation: str = 'portrait') -> dict | None:
    """Select a complete reference-canvas subtitle section; an empty snapshot disables it."""
    if not _ignore_force and os.environ.get('MUSE_FORCE_SUBTITLE_VISUAL') == '1':
        raw = os.environ.get(PRODUCT_VISUAL_ENV[orientation])
        if not raw:
            raise ValueError(f'The product {orientation} subtitle visual configuration is missing')
        configured = json.loads(raw)
        if isinstance(configured, dict) and 'font_family' not in configured:
            family = os.environ.get('MUSE_SUBTITLE_FONT_FAMILY')
            if family:
                configured = {**configured, 'font_family': family}
        visual = subtitle_visual({'delivery': {'subtitle_visual': configured}}, _ignore_force=True)
        if visual is None:
            raise ValueError('The product subtitle visual configuration must be complete')
        return visual
    project_delivery = {}
    if project is not None:
        path = Path(project) / 'project_config.json'
        if path.exists():
            config = json.loads(path.read_text(encoding='utf-8-sig'))
            if not isinstance(config, dict) or not isinstance(config.get('project_bible', {}), dict):
                raise ValueError(f'{path}: project_bible must be an object')
            project_delivery = config.get('project_bible', {}).get('delivery', {})
    snapshot = timeline.get('delivery', {})
    fields = ('reference_width', 'reference_height', 'font_size_px', 'outline_px',
              'center_y_ratio', 'max_width_ratio')
    for container, label in ((project_delivery, 'project_bible.delivery'), (snapshot, 'timeline.delivery')):
        if not isinstance(container, dict):
            raise ValueError(f'{label} must be an object')
        if 'subtitle_visual' not in container:
            continue
        section = container['subtitle_visual']
        field = f'{label}.subtitle_visual'
        if not isinstance(section, dict):
            raise ValueError(f'{field} must be an object')
        if not section:
            continue
        if isinstance(section.get('schema_version'), bool) or section.get('schema_version') != 1:
            raise ValueError(f'{field}.schema_version must be 1')
        for key in fields:
            value = section.get(key)
            if (isinstance(value, bool) or not isinstance(value, (int, float))
                    or not math.isfinite(value)):
                raise ValueError(f'{field}.{key} must be a finite number')
            if key in ('reference_width', 'reference_height', 'font_size_px') and not 0 < value <= 16384:
                raise ValueError(f'{field}.{key} must be positive and at most 16384')
            if key == 'outline_px' and not 0 <= value <= 100:
                raise ValueError(f'{field}.{key} must be between 0 and 100')
            if key == 'center_y_ratio' and not 0 <= value <= 1:
                raise ValueError(f'{field}.{key} must be between 0 and 1')
            if key == 'max_width_ratio' and not 0 < value <= 1:
                raise ValueError(f'{field}.{key} must be greater than 0 and at most 1')
        if 'font_family' in section:
            name = section['font_family']
            if (not isinstance(name, str) or not name.strip() or len(name.strip()) > 128
                    or ',' in name or any(ord(char) < 32 or 127 <= ord(char) <= 159 for char in name)):
                raise ValueError(f'{field}.font_family must be a nonempty font name '
                                 'of at most 128 characters without commas or control characters')
    selected = snapshot['subtitle_visual'] if 'subtitle_visual' in snapshot else project_delivery.get('subtitle_visual')
    if not selected:
        return None
    return {**selected, **({'font_family': selected['font_family'].strip()} if 'font_family' in selected else {})}


def draft_subtitle_visual(visual: dict, subtitle_style: dict, *, product: bool = False) -> dict:
    """Keep resolved editor typography and position; reference pixels do not calibrate editor UI units."""
    return {
        'subtitle': {**subtitle_style,
                     'transform_y': subtitle_style.get('transform_y', 1 - 2 * visual['center_y_ratio']),
                     'auto_wrapping': False, 'max_line_width': visual['max_width_ratio']},
        'adapter': {'name': 'jianying-editor-style', 'status': 'needs_preview', 'gui_verified': False,
                    'typography_source': 'product_editor_defaults' if product else 'delivery.draft_style.subtitle',
                    'unconfigured_editor_fields_use': 'product_editor_defaults' if product else 'legacy_defaults',
                    'nominal_reference_font_size_px': visual['font_size_px'],
                    'nominal_reference_outline_px': visual['outline_px'],
                    'reference_font_family': visual.get('font_family'),
                    'pixel_equivalence_verified': False, 'line_width_is_fit_guarantee': False},
    }


def subtitle_font_request(name: str | None, backend: str, *, required: bool = False) -> dict:
    """Keep the requested identity separate from backend binding and saved-font verification."""
    status = 'backendUnsupported' if name else ('missingIdentity' if required else 'notRequested')
    warning = (f'请求字幕字体“{name}”；{backend} 尚无已验证的字体绑定，草稿保留为待修候选，禁止交付。'
               if name else '产品字幕缺少实际字体身份，草稿保留为待修候选，禁止交付。')
    return {'requested': name, 'resolved': None, 'resource_id': None, 'backend': backend,
            'required': required or name is not None, 'status': status,
            'delivery_ready': not name and not required, 'binding_verified': False,
            'gui_verified': False, 'warnings': [warning] if name or required else []}


def subtitle_font_recovery(font: dict) -> str:
    """Describe how to recover an unverified candidate without relaxing font verification."""
    status = font['status']
    if status == 'backendUnsupported' and font['backend'] == 'aa-jianying':
        return ('Windows 原声后端不能绑定此字体。若已有核准的本集未混配乐完整原声，'
                '用同一版时间线与字幕，设置 audio_mode=independent 并传入原声 audio，另存新草稿后回读随稿字体。'
                '必须保留内嵌原声时，当前候选保持待修。')
    if status == 'missingIdentity':
        return '请核对当前项目或产品字幕样式中的明确字族，补齐后另存新草稿并重新回读。'
    if status == 'readbackMismatch':
        return '请按核对记录检查字幕跨度的字体路径与随稿字体及许可证摘要，再用同一集输入另存并重新回读。'
    return '请核对请求字族与 Muse 随包的已验证本地字体及许可证，补齐可用的受管资源后另存新草稿并重新回读。'


def draft_style(timeline: dict, project: Path | None = None, *, center_y_ratio: float | None = None,
                enforce_product: bool | None = None, orientation: str = 'portrait') -> dict:
    """Inherit an omitted watermark while retaining snapshot subtitles, explicit resets and product enforcement.

    ``orientation`` selects the enforced product visual and editor size ('portrait' or 'landscape').
    """
    force = os.environ.get('MUSE_FORCE_SUBTITLE_VISUAL') == '1' if enforce_product is None else enforce_product
    project_delivery = {}
    if project is not None:
        path = Path(project) / 'project_config.json'
        if path.exists():
            config = json.loads(path.read_text(encoding='utf-8-sig'))
            if not isinstance(config, dict) or not isinstance(config.get('project_bible', {}), dict):
                raise ValueError(f'{path}: project_bible must be an object')
            project_delivery = config.get('project_bible', {}).get('delivery', {})
    snapshot = timeline.get('delivery', {})
    for container, label in ((project_delivery, 'project_bible.delivery'), (snapshot, 'timeline.delivery')):
        if not isinstance(container, dict):
            raise ValueError(f'{label} must be an object')
        if 'draft_style' not in container:
            continue
        section = container['draft_style']
        if not isinstance(section, dict):
            raise ValueError(f'{label}.draft_style must be an object')
        for kind in ('watermark', 'subtitle'):
            if kind == 'subtitle' and force:
                continue
            if kind not in section:
                continue
            row = section[kind]
            field = f'{label}.draft_style.{kind}'
            if not isinstance(row, dict):
                raise ValueError(f'{field} must be an object')
            ranges = {'font_size_ui': (0, 100)}
            if kind == 'subtitle':
                ranges.update({'border_width_ui': (0, 100), 'transform_y': (-1, 1)})
                if 'font_family' in row:
                    name = row['font_family']
                    if (not isinstance(name, str) or not name.strip() or len(name.strip()) > 128
                            or any(ord(char) < 32 or 127 <= ord(char) <= 159 for char in name)):
                        raise ValueError(f'{field}.font_family must be a nonempty font name '
                                         'of at most 128 characters without control characters')
            for key, (minimum, maximum) in ranges.items():
                if key not in row:
                    continue
                value = row[key]
                if (isinstance(value, bool) or not isinstance(value, (int, float))
                        or not math.isfinite(value) or not minimum <= value <= maximum
                        or (key == 'font_size_ui' and value == 0)):
                    raise ValueError(f'{field}.{key} must be a finite UI value '
                                     f'between {minimum} and {maximum}'
                                     + (' (positive)' if key == 'font_size_ui' else ''))
    selected = snapshot['draft_style'] if 'draft_style' in snapshot else project_delivery.get('draft_style', {})
    watermark = selected.get('watermark', {})
    if 'draft_style' in snapshot and selected and 'watermark' not in selected:
        watermark = project_delivery.get('draft_style', {}).get('watermark', {})
    subtitle = selected.get('subtitle', {})
    if force:
        visual = subtitle_visual(timeline, project, orientation=orientation)
        return {'watermark': {'font_size_ui': watermark.get('font_size_ui', 7.0)},
                'subtitle': {'font_family': visual.get('font_family'),
                             'font_size_ui': PRODUCT_EDITOR_FONT_SIZE_UI[orientation], 'border_width_ui': 20.0,
                             'transform_y': 1 - 2 * visual['center_y_ratio'],
                             'auto_wrapping': False, 'max_line_width': visual['max_width_ratio']}}
    default_position = -0.465625 if center_y_ratio is None else 1 - 2 * center_y_ratio
    return {'watermark': {'font_size_ui': watermark.get('font_size_ui', 7.0)},
            'subtitle': {'font_family': subtitle.get('font_family', '').strip() or None,
                         'font_size_ui': subtitle.get('font_size_ui', 11.0),
                         'border_width_ui': subtitle.get('border_width_ui', 20.0),
                         'transform_y': subtitle.get('transform_y', default_position)}}


def audio_gains(timeline: dict, project: Path | None = None) -> dict:
    """Use an explicit audio snapshot or project section; missing gains retain SDK unit volume."""
    project_delivery = {}
    if project is not None:
        path = Path(project) / 'project_config.json'
        if path.exists():
            config = json.loads(path.read_text(encoding='utf-8-sig'))
            if not isinstance(config, dict) or not isinstance(config.get('project_bible', {}), dict):
                raise ValueError(f'{path}: project_bible must be an object')
            project_delivery = config.get('project_bible', {}).get('delivery', {})
    snapshot = timeline.get('delivery', {})
    for container, label in ((project_delivery, 'project_bible.delivery'), (snapshot, 'timeline.delivery')):
        if not isinstance(container, dict):
            raise ValueError(f'{label} must be an object')
        if 'audio' not in container:
            continue
        audio = container['audio']
        if not isinstance(audio, dict):
            raise ValueError(f'{label}.audio must be an object')
        for key in ('master_gain', 'bgm_gain'):
            if key in audio:
                gain = audio[key]
                if (isinstance(gain, bool) or not isinstance(gain, (int, float))
                        or not math.isfinite(gain) or not 0 <= gain <= 8):
                    raise ValueError(f'{label}.audio.{key} must be a finite number from 0 to 8')
    selected = snapshot['audio'] if 'audio' in snapshot else project_delivery.get('audio', {})
    ceiling = float(os.environ.get('DSH_BGM_MAX_GAIN', '8'))
    if not math.isfinite(ceiling) or not 0 <= ceiling <= 8:
        raise ValueError('DSH_BGM_MAX_GAIN must be a finite number from 0 to 8')
    return {'master_gain': selected.get('master_gain', 1.0),
            'bgm_gain': min(selected.get('bgm_gain', 1.0), ceiling)}


def body_clock(timeline: dict, clip_end_us: int, tolerance_us: int, ending_us: int) -> dict:
    """Use clip endpoints, tolerating container tails but retaining an explicit included ending."""
    declared = timeline.get('body_end', clip_end_us / 1_000_000)
    if (isinstance(declared, bool) or not isinstance(declared, (int, float))
            or not math.isfinite(declared) or declared <= 0):
        raise ValueError('时间线 body_end 必须是实际正文结束的正数秒数。')
    declared_us = round(declared * 1_000_000)
    included = clip_end_us - declared_us == ending_us
    warnings = []
    if included:
        body_end_us = declared_us
    elif abs(declared_us - clip_end_us) <= tolerance_us:
        body_end_us = clip_end_us
        if declared_us != clip_end_us:
            warnings.append(
                f'时间线 body_end={declared_us / 1e6:.6f} 秒与 clips 末尾 '
                f'{clip_end_us / 1e6:.6f} 秒存在容器尾差；已按 clips 整数微秒端点归一，'
                '未修改源时间线。')
    else:
        raise ValueError('时间线 body_end 与镜头末尾不符；只有已包含的 2 秒定格可位于正文之后。')
    return {'body_end_us': body_end_us, 'included': included, 'warnings': warnings}


def frame_time_us(frame: int, fps: int) -> int:
    """Serialize one absolute project-frame boundary once, including fractional microseconds."""
    return round(Fraction(frame * 1_000_000, fps))


def project_frame_index(time_us: int, fps: int) -> int:
    """Choose the first serialized frame boundary at or after an integer-microsecond time."""
    nearest = round(Fraction(time_us * fps, 1_000_000))
    if frame_time_us(nearest, fps) == time_us:
        return nearest
    return (time_us * fps + 999_999) // 1_000_000


def project_frame_clock(clips: dict, fps: int, body_end_us: int, ending_us: int) -> dict:
    """Plan shared absolute target boundaries; source selection and audio keep their original clocks."""
    projected = {}
    for shot, clip in clips.items():
        start = project_frame_index(clip['start_us'], fps)
        end = project_frame_index(clip['start_us'] + clip['duration_us'], fps)
        if end <= start:
            return {'status': 'unsupported', 'reason': f'镜头 {shot} 在项目帧网格中不足一帧'}
        projected[shot] = {'original_start_us': clip['start_us'], 'original_duration_us': clip['duration_us'],
                           'start_frame': start, 'end_frame': end, 'start_us': frame_time_us(start, fps),
                           'duration_us': frame_time_us(end, fps) - frame_time_us(start, fps)}
    body_frame = project_frame_index(body_end_us, fps)
    total_frames = body_frame + ending_us * fps // 1_000_000
    return {'status': 'planned', 'fps': fps, 'original_body_end_us': body_end_us,
            'body_end_frame': body_frame, 'body_end_us': frame_time_us(body_frame, fps),
            'total_frames': total_frames, 'duration_us': frame_time_us(total_frames, fps),
            'delta_us': frame_time_us(body_frame, fps) - body_end_us, 'clips': projected}


def bgm_import(role: str | None) -> dict:
    """Separate a declared review mix from a music bed; declarations do not verify its samples."""
    if role == 'dialogue_music_mix':
        return {'role': role, 'include': False, 'content_verified': False, 'warnings': [
            '所选 BGM 声明为 dialogue_music_mix（对白＋音乐审查混音）；'
            '为避免对白叠播，本候选不导入独立 BGM 轨。请另选 music_only 纯音乐轨；草稿仍保留。']}
    if role == 'music_only':
        return {'role': role, 'include': True, 'content_verified': False, 'warnings': []}
    return {'role': 'unknown', 'include': True, 'content_verified': False, 'warnings': [
        '所选 BGM 未声明为 music_only；保留旧输入，但未分析或确认其不含对白。'
        '请核对这不是对白＋音乐审查混音，并逐集试听独立配乐轨。']}
