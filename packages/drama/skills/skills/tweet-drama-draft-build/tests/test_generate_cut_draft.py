"""The cut-to-draft generator, run against a stand-in for pyJianYingDraft that records what it is asked to do."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import generate_cut_draft as generator


class Material:
    """A video file as the library reads it: its path and its length in microseconds."""
    def __init__(self, path, duration):
        self.path, self.duration = path, duration

    def __eq__(self, other):
        return isinstance(other, Material) and (self.path, self.duration) == (other.path, other.duration)


class Span:
    def __init__(self, start, duration):
        self.start, self.duration = start, duration


class Clip:
    def __init__(self, material, target, source_timerange=None, volume=1.0):
        self.material, self.target, self.source, self.volume = material, target, source_timerange, volume
        self.transition = None

    def add_transition(self, kind, duration=None):
        if self.transition is not None:
            raise ValueError('a clip carries one transition')
        self.transition = (kind, duration)


class Text:
    def __init__(self, text, span, font=None, style=None, clip_settings=None, border=None):
        self.text, self.span, self.font = text, span, font


class LocalText(Text):
    def __init__(self, text, span, font_path, **kwargs):
        super().__init__(text, span, **kwargs)
        self.font_path = font_path


class Script:
    def __init__(self, log):
        self.log, self.content, self.maintrack_adsorb = log, {'id': 'SCRIPT-ID'}, True

    def append_track(self, spec):
        self.log.append(('track', spec[1]))
        return spec[1]

    def add_segment(self, segment, track):
        self.log.append(('add', track, segment))

    def save(self):
        self.log.append(('save',))


class Folder:
    def __init__(self, root, log, fail=False):
        self.root, self.log, self.fail = root, log, fail

    def create_draft(self, name, width, height, fps):
        self.log.append(('create', name, width, height, fps))
        (Path(self.root) / name).mkdir()
        return Script(self.log)


def library(log, transitions=('叠化', '闪黑', '向左'), fonts=None, lengths=None, fail_on_save=False):
    kinds = SimpleNamespace(**{name: name for name in transitions})

    def save(script, path):
        if fail_on_save:
            raise ValueError('New segment overlaps with existing segment')
        script.save()
    draft = SimpleNamespace(
        DraftFolder=lambda root: Folder(root, log), VideoMaterial=lambda path: Material(path, (lengths or {}).get(Path(path).name, 60_000_000)),
        VideoSegment=Clip, TextSegment=Text, TrackType=SimpleNamespace(video='video', text='text'), TransitionType=kinds,
        FontType=fonts or [])
    return SimpleNamespace(
        draft=draft, Timerange=Span, TrackSpec=lambda kind, name: (kind, name), TextStyle=lambda **kw: kw, TextBorder=lambda **kw: kw,
        ClipSettings=lambda **kw: kw, LocalFontTextSegment=LocalText,
        assign_new_draft_identity=lambda script, path: log.append(('identity', path.name)),
        save_verified_draft=save,
        append_draft_watermark=lambda script, duration, canvas: log.append(('watermark', duration, canvas)),
        draft_font_choice=lambda name: {'binding': 'local_file', 'path': '/fonts/x.ttf', 'warnings': []} if name == '朱雀仿宋'
        else {'warnings': [f'请求字体“{name}”没有绑定']},
        SUBTITLE_FONT_SIZE=11, SUBTITLE_LETTER_SPACING=0, SUBTITLE_TRANSFORM_Y=-0.7, SUBTITLE_BORDER_COLOR=(0.0, 0.0, 0.0),
        SUBTITLE_BORDER_UI_WIDTH=20, library_version=lambda: '0.3.1')


def request(directory, **extra):
    video = Path(directory) / 'source.mp4'
    video.write_bytes(b'x')
    segments = [
        {'id': 'seg:s1', 'src': str(video), 'src_in_us': 0, 'duration_us': 4_000_000, 'start_us': 0, 'volume': 1},
        {'id': 'seg:s3', 'src': str(video), 'src_in_us': 4_000_000, 'duration_us': 4_600_000, 'start_us': 4_000_000, 'volume': 0.5},
        {'id': 'seg:s5', 'src': str(video), 'src_in_us': 8_600_000, 'duration_us': 5_300_000, 'start_us': 8_600_000, 'volume': 1},
    ]
    return {'name': 'ep01-剪辑', 'episode': 1, 'width': 1080, 'height': 1920, 'fps': 30, 'segments': segments, 'transitions': [],
            'cues': [{'text': '你以为我不敢吗', 'start_us': 300_000, 'end_us': 2_200_000}], 'watermark': True, **extra}


class CutDraftTests(unittest.TestCase):
    def build(self, lengths=None, **extra):
        with tempfile.TemporaryDirectory() as directory:
            log = []
            body = request(directory, **extra)
            result = generator.build(body, directory, library(log, lengths=lengths))
            return result, log, directory

    def clips(self, log):
        return [entry[2] for entry in log if entry[0] == 'add' and entry[1] == '视频轨道']

    def test_makes_one_clip_per_segment_with_its_own_stretch_volume_and_place(self):
        result, log, _ = self.build()
        clips = [entry[2] for entry in log if entry[0] == 'add' and entry[1] == '视频轨道']
        self.assertEqual([(c.target.start, c.target.duration, c.source.start, c.volume) for c in clips],
                         [(0, 4_000_000, 0, 1.0), (4_000_000, 4_600_000, 4_000_000, 0.5), (8_600_000, 5_300_000, 8_600_000, 1.0)])
        self.assertEqual(clips[0].material, clips[1].material, 'one material for one file')
        self.assertEqual(log[0], ('create', 'ep01-剪辑', 1080, 1920, 30))
        self.assertEqual([entry[1] for entry in log if entry[0] == 'track'], ['视频轨道', '字幕轨道'])
        self.assertIn(('watermark', 13_900_000, {'width': 1080, 'height': 1920}), log)
        self.assertEqual(log[-1], ('save',))
        self.assertEqual([result['success'], result['drafts_created'], result['quality'], result['library']],
                         [True, 1, 'needs_review', {'name': 'pyJianYingDraft', 'version': '0.3.1'}])
        self.assertEqual(result['drafts'][0]['id'], 'SCRIPT-ID')

    def test_a_transition_goes_on_the_clip_before_the_seam_and_is_kept_shorter_than_both_clips(self):
        move = {'type': 'cross-dissolve', 'from': 'seg:s1', 'to': 'seg:s3', 'name': '叠化', 'duration_us': 800_000}
        long = {'type': 'whip-pan', 'from': 'seg:s3', 'to': 'seg:s5', 'name': '向左', 'duration_us': 9_000_000, 'approximate': '动感模糊'}
        result, log, _ = self.build(transitions=[move, long])
        clips = [entry[2] for entry in log if entry[0] == 'add' and entry[1] == '视频轨道']
        self.assertEqual(clips[0].transition, ('叠化', 800_000))
        self.assertEqual(clips[1].transition, ('向左', 4_140_000))
        self.assertIsNone(clips[2].transition)
        self.assertEqual([(m['type'], m['name'], m['duration_us']) for m in result['mapped_transitions']],
                         [('cross-dissolve', '叠化', 800_000), ('whip-pan', '向左', 4_140_000)])
        self.assertEqual(result['mapped_transitions'][1]['approximate'], '动感模糊')
        self.assertEqual(result['dropped_transitions'], [])

    def test_a_transition_the_library_has_no_name_for_or_between_clips_that_are_not_neighbours_is_dropped_with_a_reason(self):
        unknown = {'type': 'glitch-cut', 'from': 'seg:s1', 'to': 'seg:s3', 'name': '没有这个', 'duration_us': 500_000}
        apart = {'type': 'flash', 'from': 'seg:s1', 'to': 'seg:s5', 'name': '闪黑', 'duration_us': 500_000}
        lost = {'type': 'flash', 'from': 'seg:s1', 'to': 'seg:gone', 'name': '闪黑', 'duration_us': 500_000}
        already = {'type': 'flash', 'from': 'seg:s3', 'to': 'seg:s5', 'name': '闪黑', 'duration_us': 500_000}
        twice = {'type': 'flash', 'from': 'seg:s3', 'to': 'seg:s5', 'name': '叠化', 'duration_us': 500_000}
        told = [{'type': 'rack-focus', 'from': 'seg:s1', 'to': 'seg:s3', 'reason': '剪映里没有对应的转场'}]
        result, _, _ = self.build(transitions=[unknown, apart, lost, already, twice], dropped_transitions=told)
        dropped = result['dropped_transitions']
        self.assertEqual(len(dropped), 5)
        self.assertEqual(dropped[0]['reason'], '剪映里没有对应的转场')
        self.assertIn('没有转场「没有这个」', dropped[1]['reason'])
        self.assertIn('不相邻', dropped[2]['reason'])
        self.assertIn('不相邻', dropped[3]['reason'])
        self.assertIn('没有接受', dropped[4]['reason'])
        self.assertEqual([m['name'] for m in result['mapped_transitions']], ['闪黑'])
        self.assertTrue(any('转场没有放进草稿' in w for w in result['warnings']))

    def test_the_subtitle_lines_become_one_text_track_with_the_local_font_when_there_is_one(self):
        _, log, _ = self.build(subtitle_font='朱雀仿宋', cues=[
            {'text': '一', 'start_us': 0, 'end_us': 1_000_000}, {'text': '  ', 'start_us': 1_000_000, 'end_us': 2_000_000},
            {'text': '倒了', 'start_us': 3_000_000, 'end_us': 3_000_000}, {'text': '二', 'start_us': 3_000_000, 'end_us': 4_000_000}])
        texts = [entry[2] for entry in log if entry[0] == 'add' and entry[1] == '字幕轨道']
        self.assertEqual([(t.text, t.span.start, t.span.duration, t.font_path) for t in texts],
                         [('一', 0, 1_000_000, '/fonts/x.ttf'), ('二', 3_000_000, 1_000_000, '/fonts/x.ttf')])

    def test_a_font_that_cannot_be_bound_is_said_and_the_default_font_is_used(self):
        result, log, _ = self.build(subtitle_font='别的字体')
        self.assertTrue(any('没有绑定上' in w for w in result['warnings']))
        self.assertTrue(any('没有绑定' in w for w in result['warnings']))
        self.assertEqual(len([e for e in log if e[0] == 'add' and e[1] == '字幕轨道']), 1)

    def test_the_answer_says_what_is_known_about_the_subtitle_font_and_never_calls_it_delivery_ready(self):
        result, _, _ = self.build(subtitle_font='朱雀仿宋')
        self.assertEqual(result['drafts'][0]['subtitle_font'], {
            'requested': '朱雀仿宋', 'required': False, 'status': 'unverified', 'delivery_ready': False, 'binding_verified': False})
        plain, _, _ = self.build()
        self.assertEqual(plain['drafts'][0]['subtitle_font']['status'], 'unrequested')
        self.assertIsNone(plain['drafts'][0]['subtitle_font']['requested'])

    def test_no_subtitle_track_without_lines_and_no_watermark_when_asked_not_to(self):
        _, log, _ = self.build(cues=[], watermark=False)
        self.assertEqual([entry[1] for entry in log if entry[0] == 'track'], ['视频轨道'])
        self.assertFalse([entry for entry in log if entry[0] == 'watermark'])

    def test_refuses_what_it_cannot_make_a_draft_of(self):
        with tempfile.TemporaryDirectory() as directory:
            def build(**extra):
                return generator.build(request(directory, **extra), directory, library([]))
            with self.assertRaisesRegex(generator.CutDraftError, 'plain draft folder name'):
                build(name='../x')
            with self.assertRaisesRegex(generator.CutDraftError, 'non-empty list'):
                build(segments=[])
            with self.assertRaisesRegex(generator.CutDraftError, 'absolute path'):
                body = request(directory)
                body['segments'][0]['src'] = 'relative.mp4'
                generator.build(body, directory, library([]))
            with self.assertRaisesRegex(generator.CutDraftError, 'volume'):
                body = request(directory)
                body['segments'][1]['volume'] = 9
                generator.build(body, directory, library([]))
            with self.assertRaisesRegex(generator.CutDraftError, '找不到片段'):
                body = request(directory)
                body['segments'][2]['src'] = str(Path(directory) / 'missing.mp4')
                generator.build(body, directory, library([]))
            with self.assertRaisesRegex(generator.CutDraftError, 'fps'):
                build(fps=0)
            (Path(directory) / 'taken').mkdir()
            with self.assertRaisesRegex(generator.CutDraftError, '已经存在'):
                build(name='taken')
            with self.assertRaisesRegex(generator.CutDraftError, 'existing absolute folder'):
                generator.build(request(directory), str(Path(directory) / 'none'), library([]))

    def test_a_clip_that_runs_a_millisecond_into_the_next_ends_where_the_next_starts(self):
        with tempfile.TemporaryDirectory() as directory:
            body = request(directory)
            body['segments'][0]['duration_us'] = 4_001_000
            log = []
            generator.build(body, directory, library(log))
            self.assertEqual([(c.target.start, c.target.duration) for c in self.clips(log)],
                             [(0, 4_000_000), (4_000_000, 4_600_000), (8_600_000, 5_300_000)])

    def test_a_clip_past_the_end_of_its_file_is_shortened_to_it_and_the_person_is_told(self):
        result, log, _ = self.build(lengths={'source.mp4': 13_000_000})
        last = self.clips(log)[-1]
        self.assertEqual((last.target.start, last.target.duration, last.source.start, last.source.duration), (8_600_000, 4_400_000, 8_600_000, 4_400_000))
        self.assertIn(('watermark', 13_000_000, {'width': 1080, 'height': 1920}), log, 'the notice ends with the picture')
        self.assertTrue(any('视频比剪辑短 0.90 秒' in w for w in result['warnings']))
        # Less than a frame is rounding, and is not worth a word.
        quiet, _, _ = self.build(lengths={'source.mp4': 13_890_000})
        self.assertFalse(any('视频比剪辑短' in w for w in quiet['warnings']))

    def test_subtitle_lines_that_overlap_or_outlast_the_picture_are_cut_where_they_meet(self):
        _, log, _ = self.build(lengths={'source.mp4': 13_000_000}, cues=[
            {'text': '一', 'start_us': 0, 'end_us': 2_500_000}, {'text': '二', 'start_us': 2_000_000, 'end_us': 3_000_000},
            {'text': '三', 'start_us': 12_500_000, 'end_us': 14_000_000}, {'text': '四', 'start_us': 13_200_000, 'end_us': 13_500_000}])
        texts = [entry[2] for entry in log if entry[0] == 'add' and entry[1] == '字幕轨道']
        self.assertEqual([(t.text, t.span.start, t.span.duration) for t in texts],
                         [('一', 0, 2_000_000), ('二', 2_000_000, 1_000_000), ('三', 12_500_000, 500_000)])

    def test_a_draft_that_cannot_be_made_leaves_nothing_in_the_draft_root(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(ValueError, 'overlaps'):
                generator.build(request(directory), directory, library([], fail_on_save=True))
            self.assertFalse((Path(directory) / 'ep01-剪辑').exists())
            with self.assertRaisesRegex(generator.CutDraftError, '从它的视频结束以后开始'):
                generator.build(request(directory), directory, library([], lengths={'source.mp4': 8_000_000}))
            self.assertEqual(sorted(path.name for path in Path(directory).iterdir()), ['source.mp4'])

    def test_the_command_line_reads_a_bounded_request_and_reports_a_failure_as_json(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'request.json'
            path.write_text(json.dumps({'name': 'x'}))
            with self.assertRaisesRegex(generator.CutDraftError, 'exceeds'):
                generator.read_request(str(path), 5)
            self.assertEqual(generator.read_request(str(path), 1000), {'name': 'x'})
            path.write_text('[]')
            with self.assertRaisesRegex(generator.CutDraftError, 'JSON object'):
                generator.read_request(str(path), 1000)


if __name__ == '__main__':
    unittest.main()
