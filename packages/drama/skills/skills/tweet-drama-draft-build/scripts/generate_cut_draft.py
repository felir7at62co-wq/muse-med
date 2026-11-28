"""Build an editable 剪映 draft from the saved edit state of the Muse edit card (cut.json).

The request is the one the host writes (apps/desktop-host/src/muse-cut-jianying.ts): the segments of the cut with the file and the
stretch of it each one plays, the transitions already mapped to names of pyJianYingDraft's TransitionType, the subtitle lines on the edited
timeline and the canvas. Each segment becomes a video clip of the draft that keeps the sound of its own video; a transition goes on the
clip before the seam; the lines become one text track; the AI notice is the same editable watermark the other draft builders add.

Unlike generate_draft_request.py this does not read a drama_render timeline or its receipts: an edited cut has no such receipt. What was
not exactly what the card showed is reported in `warnings` and `dropped_transitions`, and the draft is saved as `needs_review`.

剪映 takes no overlap on a track and no clip longer than what is left of its file, so a clip that runs into the next one ends where the
next one starts, and a clip that runs past the end of its file is shortened to it, as jianying_draft does. When the draft cannot be made,
the folder this run created is removed, so nothing half-made is left in the draft root.
"""
import contextlib
import json
import shutil
import sys
from pathlib import Path

DEFAULT_SUBTITLE_ALIGN = 1


class CutDraftError(ValueError):
    """The request cannot be turned into a draft."""


def read_request(path, maximum):
    """Read one bounded JSON request file."""
    with open(path, 'rb') as stream:
        data = stream.read(int(maximum) + 1)
    if len(data) > int(maximum):
        raise CutDraftError('Draft request exceeds the configured input limit')
    request = json.loads(data.decode('utf-8-sig'))
    if not isinstance(request, dict):
        raise CutDraftError('Draft request must be a JSON object')
    return request


def checked(request):
    """The fields of a request, checked."""
    name = request.get('name')
    segments = request.get('segments')
    if not isinstance(name, str) or not name.strip() or '/' in name or '\\' in name or name in ('.', '..'):
        raise CutDraftError('name must be a plain draft folder name')
    if not isinstance(segments, list) or not segments:
        raise CutDraftError('segments must be a non-empty list')
    for field in ('width', 'height'):
        if not isinstance(request.get(field), int) or not 16 <= request[field] <= 16384:
            raise CutDraftError(f'{field} must be a whole number of pixels')
    if not isinstance(request.get('fps'), (int, float)) or not 1 <= request['fps'] <= 240:
        raise CutDraftError('fps must be between 1 and 240')
    seen = set()
    for index, segment in enumerate(segments):
        if not isinstance(segment, dict) or not isinstance(segment.get('id'), str) or segment['id'] in seen:
            raise CutDraftError(f'segments[{index}] needs a unique id')
        seen.add(segment['id'])
        for field in ('src_in_us', 'duration_us', 'start_us'):
            if not isinstance(segment.get(field), int) or segment[field] < 0:
                raise CutDraftError(f'segments[{index}].{field} must be a whole number of microseconds')
        if segment['duration_us'] <= 0:
            raise CutDraftError(f'segments[{index}] has no length')
        if not Path(str(segment.get('src', ''))).is_absolute():
            raise CutDraftError(f'segments[{index}].src must be an absolute path')
        if not isinstance(segment.get('volume'), (int, float)) or not 0 <= segment['volume'] <= 4:
            raise CutDraftError(f'segments[{index}].volume must be between 0 and 4')
    return request


def placed_segments(request, materials, warnings):
    """Where each clip goes and which stretch of its file it plays, kept within the file and off the next clip."""
    ordered = sorted(request['segments'], key=lambda segment: segment['start_us'])
    placed = []
    for index, segment in enumerate(ordered):
        start, duration, source = segment['start_us'], segment['duration_us'], segment['src_in_us']
        following = ordered[index + 1]['start_us'] if index + 1 < len(ordered) else None
        if following is not None and start + duration > following:
            duration = following - start
        available = int(materials[segment['src']].duration) - source
        if available <= 0:
            raise CutDraftError(f"片段 {segment['id']} 从它的视频结束以后开始：视频只有 {int(materials[segment['src']].duration) / 1e6:.2f} 秒")
        if duration > available:
            if duration - available >= frame_us(request):
                warnings.append(f"片段 {segment['id']} 的视频比剪辑短 {(duration - available) / 1e6:.2f} 秒，草稿里这一段截短了。")
            duration = available
        if duration <= 0:
            raise CutDraftError(f"片段 {segment['id']} 和下一段在时间线上同时开始")
        placed.append({**segment, 'duration_us': duration})
    return placed


def frame_us(request):
    """How long one frame of the draft lasts, in microseconds."""
    return int(round(1e6 / float(request['fps'])))


def add_transitions(request, lib, clips, placed):
    """Put each transition on the clip before its seam; return what was put and what could not be."""
    order = [segment['id'] for segment in placed]
    lengths = {segment['id']: segment['duration_us'] for segment in placed}
    kinds = lib.draft.TransitionType
    mapped, dropped = [], list(request.get('dropped_transitions', []))
    for transition in request.get('transitions', []):
        before, after = transition['from'], transition['to']
        where = {'type': transition.get('type'), 'from': before, 'to': after}
        if before not in clips or after not in clips or order.index(after) != order.index(before) + 1:
            dropped.append({**where, 'reason': '转场两端的片段在草稿里不相邻'})
            continue
        kind = getattr(kinds, transition['name'], None)
        if kind is None:
            dropped.append({**where, 'reason': f"这个版本的剪映草稿库没有转场「{transition['name']}」"})
            continue
        # 剪映 needs the clips on both sides to be longer than the transition; the shorter side keeps a tenth of its length.
        microseconds = min(int(transition['duration_us']), int(lengths[before] * 0.9), int(lengths[after] * 0.9))
        try:
            clips[before].add_transition(kind, duration=microseconds)
        except (ValueError, TypeError) as error:
            dropped.append({**where, 'reason': f'草稿库没有接受这个转场：{error}'})
            continue
        mapped.append({**where, 'name': transition['name'], 'duration_us': microseconds,
                       **({'approximate': transition['approximate']} if transition.get('approximate') else {})})
    return mapped, dropped


def add_subtitles(request, lib, script, warnings, end_us):
    """One text track with the subtitle lines as edited, none past `end_us`; returns what is known about the font, for the host's check."""
    font_name = request.get('subtitle_font')
    report = {'requested': font_name or None, 'required': False, 'status': 'unrequested' if not font_name else 'unverified',
              'delivery_ready': False, 'binding_verified': False}
    cues = request.get('cues') or []
    if not cues:
        return report
    choice = lib.draft_font_choice(font_name) if font_name else None
    font = None
    local = None
    if choice is not None:
        if choice.get('binding') == 'local_file':
            local = choice['path']
        elif choice.get('resource_id'):
            font = next((item for item in lib.draft.FontType if item.value.resource_id == choice['resource_id']), None)
        report['status'] = str(choice.get('status', 'unverified'))
        for text in choice.get('warnings', []):
            warnings.append(text)
        if local is None and font is None:
            warnings.append(f'字幕字体「{font_name}」没有绑定上，字幕用了剪映的默认字体。')
    style = lib.TextStyle(size=lib.SUBTITLE_FONT_SIZE, bold=False, letter_spacing=lib.SUBTITLE_LETTER_SPACING, color=(1.0, 1.0, 1.0),
                          align=DEFAULT_SUBTITLE_ALIGN, auto_wrapping=True, max_line_width=0.82)
    settings = lib.ClipSettings(transform_y=lib.SUBTITLE_TRANSFORM_Y)
    border = lib.TextBorder(alpha=1.0, color=lib.SUBTITLE_BORDER_COLOR, width=lib.SUBTITLE_BORDER_UI_WIDTH)
    track = script.append_track(lib.TrackSpec(lib.draft.TrackType.text, '字幕轨道'))
    ordered = sorted(cues, key=lambda cue: int(cue['start_us']))
    for index, cue in enumerate(ordered):
        start, end = int(cue['start_us']), int(cue['end_us'])
        # One text track takes no overlap: a line still showing when the next one starts ends there, and none outlasts the picture.
        if index + 1 < len(ordered):
            end = min(end, int(ordered[index + 1]['start_us']))
        end = min(end, end_us)
        if end <= start or not str(cue.get('text', '')).strip():
            continue
        span = lib.Timerange(start, end - start)
        if local is not None:
            segment = lib.LocalFontTextSegment(cue['text'], span, font_path=local, style=style, clip_settings=settings, border=border)
        else:
            segment = lib.draft.TextSegment(cue['text'], span, font=font, style=style, clip_settings=settings, border=border)
        script.add_segment(segment, track)
    return report


def build(request, drafts_dir, lib):
    """Create, fill and save one draft; `lib` supplies the draft library and the helpers of jianying_draft."""
    request = checked(request)
    root = Path(drafts_dir)
    if not root.is_absolute() or not root.is_dir():
        raise CutDraftError('drafts_dir must be an existing absolute folder')
    draft_path = root / request['name']
    if draft_path.exists():
        raise CutDraftError(f"草稿「{request['name']}」已经存在，不覆盖；换一个名字再来。")
    warnings = []
    for segment in request['segments']:
        if not Path(segment['src']).is_file():
            raise CutDraftError(f"找不到片段 {segment['id']} 的视频：{segment['src']}")
    folder = lib.draft.DraftFolder(str(root))
    script = folder.create_draft(request['name'], width=request['width'], height=request['height'], fps=request['fps'])
    try:
        made = fill(request, lib, script, draft_path, warnings)
    except BaseException:
        # The folder is this run's own (it did not exist before), so a draft that could not be made leaves nothing behind.
        shutil.rmtree(draft_path, ignore_errors=True)
        raise
    return {
        'success': True, 'drafts_created': 1, 'editor_open_verified': False, 'warnings': warnings, 'quality': 'needs_review',
        'library': {'name': 'pyJianYingDraft', 'version': lib.library_version()},
        'drafts': [{'episode': str(request.get('episode', '')), 'name': request['name'], 'path': str(draft_path), 'id': made['id'],
                    'success': True, 'error': '', 'quality': 'needs_review', 'warnings': warnings, 'saved': True,
                    'subtitle_font': made['font']}],
        'mapped_transitions': made['mapped'], 'dropped_transitions': made['dropped'],
    }


def fill(request, lib, script, draft_path, warnings):
    """Put the clips, the transitions, the subtitle lines and the notice into a new draft and save it.

    Returns the draft's id, the transitions placed and left out, and what is known about the subtitle font.
    """
    lib.assign_new_draft_identity(script, draft_path)
    script.maintrack_adsorb = False
    track = script.append_track(lib.TrackSpec(lib.draft.TrackType.video, '视频轨道'))
    materials, clips, total = {}, {}, 0
    for segment in request['segments']:
        if segment['src'] not in materials:
            materials[segment['src']] = lib.draft.VideoMaterial(segment['src'])
    placed = placed_segments(request, materials, warnings)
    for segment in placed:
        clips[segment['id']] = lib.draft.VideoSegment(
            materials[segment['src']], lib.Timerange(segment['start_us'], segment['duration_us']),
            source_timerange=lib.Timerange(segment['src_in_us'], segment['duration_us']), volume=float(segment['volume']))
        total = max(total, segment['start_us'] + segment['duration_us'])
    mapped, dropped = add_transitions(request, lib, clips, placed)
    for segment in placed:
        script.add_segment(clips[segment['id']], track)
    font_report = add_subtitles(request, lib, script, warnings, total)
    if request.get('watermark', True):
        lib.append_draft_watermark(script, total, {'width': request['width'], 'height': request['height']})
    if dropped:
        warnings.append(f'{len(dropped)} 个转场没有放进草稿，见 dropped_transitions。')
    warnings.append('这份草稿是按剪辑卡片的结果生成的，没有成片回执，打开剪映后请核对画面、字幕和转场。')
    lib.save_verified_draft(script, draft_path)
    return {'id': str(script.content.get('id', '')), 'mapped': mapped, 'dropped': dropped, 'font': font_report}


def real_library():
    """The draft library and the helpers of jianying_draft, imported only when a draft is really made."""
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import jianying_draft as base
    from importlib import metadata
    from types import SimpleNamespace
    from pyJianYingDraft.segment import ClipSettings
    from pyJianYingDraft.text_segment import TextBorder, TextStyle
    from pyJianYingDraft.time_util import Timerange
    from pyJianYingDraft.track import TrackSpec

    def version():
        try:
            return metadata.version('pyJianYingDraft')
        except metadata.PackageNotFoundError:
            return 'unknown'
    return SimpleNamespace(
        draft=base.draft, Timerange=Timerange, TrackSpec=TrackSpec, TextStyle=TextStyle, TextBorder=TextBorder, ClipSettings=ClipSettings,
        LocalFontTextSegment=base._LocalFontTextSegment, assign_new_draft_identity=base.assign_new_draft_identity,
        save_verified_draft=base.save_verified_draft, append_draft_watermark=base.append_draft_watermark, draft_font_choice=base.draft_font_choice,
        SUBTITLE_FONT_SIZE=base.SUBTITLE_FONT_SIZE, SUBTITLE_LETTER_SPACING=base.SUBTITLE_LETTER_SPACING,
        SUBTITLE_TRANSFORM_Y=base.SUBTITLE_TRANSFORM_Y, SUBTITLE_BORDER_COLOR=base.SUBTITLE_BORDER_COLOR,
        SUBTITLE_BORDER_UI_WIDTH=base.SUBTITLE_BORDER_UI_WIDTH, library_version=version)


def main():
    """Read one bounded JSON file and print one result; diagnostics remain on stderr."""
    try:
        request_path, drafts_dir, maximum = sys.argv[1:]
        request = read_request(request_path, maximum)
        with contextlib.redirect_stdout(sys.stderr):
            result = build(request, drafts_dir, real_library())
    except Exception as error:
        result = {'success': False, 'drafts_created': 0, 'drafts': [], 'error': str(error)}
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result['success'] else 1


if __name__ == '__main__':
    sys.exit(main())
