"""Offline checks for the subtitle aligner's pure parts; no model, no network.

The fixtures are synthetic character timelines, so the indexing that reads a match
span out of difflib is proven here rather than on an episode.
"""
import importlib.util
import os
import json
import hashlib
import io
import sys
import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

PACKAGE = Path(__file__).resolve().parents[2]
SCRIPTS = PACKAGE / 'skills' / 'tweet-drama-draft-build' / 'scripts'


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ALIGN = load('align_subtitles_test', SCRIPTS / 'align_subtitles.py')


def timeline(text, start, seconds_per_char):
    """One character timeline for a stretch of recognized text."""
    return [(char, start + index * seconds_per_char,
             start + (index + 1) * seconds_per_char) for index, char in enumerate(text)]


class ScriptTextReviewTests(unittest.TestCase):
    def review(self, subtitle):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            plan = root / 'lines.json'
            plan.write_text(json.dumps({'shots': [{'shot': 1, 'lines': ['今晚盲品会。', '带好材料。']}]}), encoding='utf-8')
            srt = root / 'selected.srt'
            srt.write_text(subtitle, encoding='utf-8-sig')
            before = srt.read_bytes()
            args = ['align_subtitles.py', '--project', str(root), '--episode', '40',
                    '--lines', 'lines.json', '--review-srt', 'selected.srt']
            with io.TextIOWrapper(io.BytesIO(), encoding='utf-8') as output:
                with patch.object(sys, 'argv', args), patch.object(sys, 'stdout', output):
                    ALIGN.main()
                output.seek(0)
                report = json.load(output)
            self.assertEqual(srt.read_bytes(), before)
            self.assertEqual(set(root.iterdir()), {plan, srt})
            return report

    def test_selected_srt_reports_a_replaced_character_across_different_splits(self):
        report = self.review('1\n00:00:09,950 --> 00:00:10,590\n今晚\n\n'
                             '2\n00:00:10,590 --> 00:00:12,590\n芒品会 带好材料\n')
        self.assertEqual(report['status'], 'needs_review')
        self.assertFalse(report['listening_verified'])
        self.assertEqual(report['episode'], 40)
        self.assertEqual(report['findings'], [{
            'kind': 'replace', 'script': '盲', 'subtitle': '芒', 'shots': [1], 'cue_scope': 'changed',
            'cues': [{'cue': 2, 'start': '00:00:10,590', 'end': '00:00:12,590'}],
        }])

    def test_matching_words_ignore_punctuation_and_merging(self):
        report = self.review('1\n00:00:09,950 --> 00:00:12,590\n今晚盲品会，带好材料\n')
        self.assertEqual(report['status'], 'text_matches')
        self.assertEqual(report['findings'], [])

    def test_missing_speech_uses_only_adjacent_cue_as_context(self):
        report = self.review('1\n00:00:09,950 --> 00:00:12,590\n今晚盲品会\n')
        finding, = report['findings']
        self.assertEqual((finding['kind'], finding['script'], finding['cue_scope']), ('delete', '带好材料', 'adjacent'))

    def test_rejects_invalid_timing_instead_of_reporting_a_match(self):
        with self.assertRaisesRegex(SystemExit, '没有有效的时码'):
            self.review('1\n00:00:12,590 --> 00:00:09,950\n今晚盲品会 带好材料\n')

    def test_combined_recognition_flags_substitution_without_moving_measured_cues(self):
        lines = ['今晚盲品会的预约函', '带好材料']
        chars = timeline('今晚芒品会的预约函带好材料', 1.0, 0.2)
        anchors = ALIGN.anchor(lines, chars)
        differences = []
        self.assertEqual(ALIGN.missing_script_speech(lines, anchors, chars, substitutions=differences), [])
        self.assertEqual(differences, [{'line': 1, 'script': '盲', 'recognized': '芒', 'start': 1.4, 'end': 1.6}])
        self.assertEqual(ALIGN.place(lines, anchors, 5), (anchors, ALIGN.ALL_ALIGNED))


class ReviewCliTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        (self.root / 'lines.json').write_text(json.dumps({'shots': [{'shot': 1, 'lines': ['今晚盲品会。']}]}), encoding='utf-8')
        (self.root / 'selected.srt').write_text('1\n00:00:00,000 --> 00:00:01,000\n今晚盲品会\n', encoding='utf-8-sig')

    def files(self):
        return {str(p.relative_to(self.root)): p.read_bytes() for p in self.root.rglob('*') if p.is_file()}

    def test_real_cli_rejects_empty_paths_and_every_present_conflict_without_writes(self):
        common = [str(SCRIPTS / 'align_subtitles.py'), '--project', str(self.root), '--episode', '40']
        cases = [(['--review-srt', value, '--lines', 'lines.json'], '必须是非空路径') for value in ('', '   ')]
        cases += [(['--review-srt', 'selected.srt', '--lines', value], '必须是非空路径') for value in ('', '   ')]
        cases += [(['--review-srt', 'selected.srt'], '必须显式传入 --lines')]
        for option in ('--shots', '--out', '--cloud-transcripts', '--corrections', '--model-dir',
                       '--model-url', '--model-sha256', '--cache-dir'):
            for value in ('', 'must-not-be-used'):
                cases.append((['--review-srt', 'selected.srt', '--lines', 'lines.json', option, value],
                              '不接受识别或对齐参数'))
        cases.append((['--review-srt', 'selected.srt', '--lines', 'lines.json', '--strict'], '不接受识别或对齐参数'))
        before = self.files()
        for extra, diagnostic in cases:
            with self.subTest(arguments=extra):
                result = subprocess.run([sys.executable, '-I', '-X', 'utf8', '-B', *common, *extra],
                                        capture_output=True, text=True, encoding='utf-8', check=False)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertIn(diagnostic, result.stderr)
                self.assertEqual(result.stdout, '')
                self.assertEqual(self.files(), before)

    def test_review_reaches_no_recognition_media_model_or_download_boundary(self):
        args = ['align_subtitles.py', '--project', str(self.root), '--episode', '40',
                '--lines', 'lines.json', '--review-srt', 'selected.srt']
        with io.TextIOWrapper(io.BytesIO(), encoding='utf-8') as output:
            with patch.object(sys, 'argv', args), patch.object(sys, 'stdout', output), \
                    patch.object(ALIGN, 'resolve_model', side_effect=AssertionError('no model')), \
                    patch.object(ALIGN, 'decode', side_effect=AssertionError('no media')), \
                    patch.object(ALIGN, 'probe_seconds', side_effect=AssertionError('no probe')), \
                    patch.object(ALIGN, 'transcribe', side_effect=AssertionError('no ASR')), \
                    patch.object(ALIGN.subprocess, 'run', side_effect=AssertionError('no child')), \
                    patch.object(ALIGN.urllib.request, 'urlopen', side_effect=AssertionError('no download')):
                ALIGN.main()
            output.seek(0)
            self.assertEqual(json.load(output)['status'], 'text_matches')

    def test_ordinary_alignment_keeps_omitted_and_explicit_model_hash_values(self):
        for extra, expected in (([], ''), (['--model-sha256', ''], ''), (['--model-sha256', 'abc'], 'abc')):
            def reached(args):
                self.assertEqual(args.model_sha256, expected)
                raise SystemExit('ordinary model resolution reached')
            args = ['align_subtitles.py', '--project', str(self.root), '--episode', '40', '--model-dir', 'offline', *extra]
            with self.subTest(arguments=extra), io.TextIOWrapper(io.BytesIO(), encoding='utf-8') as output:
                with patch.object(sys, 'argv', args), patch.object(sys, 'stdout', output), \
                        patch.object(ALIGN, 'load_document', return_value=[]), \
                        patch.object(ALIGN, 'resolve_model', side_effect=reached), \
                        self.assertRaisesRegex(SystemExit, 'ordinary model resolution reached'):
                    ALIGN.main()


class NormaliseTests(unittest.TestCase):
    def test_drops_punctuation_and_spaces(self):
        self.assertEqual(ALIGN.normalise('他说 A1，。 '), '他说A1')


class RequiredSecondsTests(unittest.TestCase):
    def test_short_line_keeps_the_minimum_and_long_line_the_maximum(self):
        self.assertEqual(ALIGN.required_seconds('甲'), 0.8)
        self.assertEqual(ALIGN.required_seconds('甲' * 80), 9.0)

    def test_punctuation_does_not_stretch_a_line(self):
        self.assertEqual(ALIGN.required_seconds('甲乙丙，。'), ALIGN.required_seconds('甲乙丙'))


class AlignTests(unittest.TestCase):
    def test_local_word_keeps_measured_bounds_for_partial_character_review(self):
        class Model:
            def transcribe(self, *_args, **_kwargs):
                return [SimpleNamespace(words=[SimpleNamespace(word='做饭', start=0.2, end=0.6)])], None

        with tempfile.TemporaryDirectory() as directory, patch.object(ALIGN, 'decode'):
            characters = ALIGN.transcribe(Path(directory) / 'shot.mp4', Path(directory), Model())
        self.assertEqual(ALIGN.unmapped_speech(['做'], ALIGN.anchor(['做'], characters), characters),
                         [{'start': 0.2, 'end': 0.6, 'text': '饭'}])

    def test_reads_the_span_from_the_recognized_side_of_each_match(self):
        # The model heard one extra character before the line, so the match block
        # starts at candidate index 1 while the line's own index stays 0. Reading
        # the span from the line's index would report 0.0-0.4 instead of 0.1-0.5.
        chars = timeline('嗯他说什么', 0.0, 0.1)
        start, end, score, cursor = ALIGN.align('他说什么', chars, 0)
        self.assertAlmostEqual(start, 0.1, places=3)
        self.assertAlmostEqual(end, 0.5, places=3)
        self.assertEqual(score, 1.0)
        self.assertEqual(cursor, 5)

    def test_searches_forward_only_so_a_repeated_line_takes_the_next_one(self):
        chars = timeline('甲乙丙丁甲乙', 0.0, 0.1)
        self.assertAlmostEqual(ALIGN.align('甲乙', chars, 4)[0], 0.4, places=3)
        self.assertAlmostEqual(ALIGN.align('甲乙', chars, 0)[0], 0.0, places=3)

    def test_reports_no_span_when_nothing_matches(self):
        chars = timeline('甲乙丙丁', 0.0, 0.1)
        self.assertEqual(ALIGN.align('完全不同', chars, 0)[2], 0.0)

    def test_requires_a_higher_score_for_a_longer_line(self):
        self.assertLess(ALIGN.acceptance_score('甲乙'), ALIGN.acceptance_score('甲乙丙丁戊己'))


class UnmappedSpeechTests(unittest.TestCase):
    def test_partial_long_line_cannot_certify_its_missing_ending(self):
        line = '都怪这个小伙子不让座就算了还把人推出去了'
        chars = timeline('都怪这个小伙子不让座就算了', 0.0, 0.1)
        anchors = ALIGN.anchor([line], chars)
        self.assertIsNotNone(anchors[0])  # The old 55% threshold accepted this.
        self.assertEqual(ALIGN.unmapped_speech([line], anchors, chars), [])
        self.assertEqual(ALIGN.missing_script_speech([line], anchors, chars),
                         [{'line': 1, 'text': '还把人推出去了'}])

    def test_complete_line_has_no_missing_script_speech(self):
        line = '都怪这个小伙子不让座就算了还把人推出去了'
        chars = timeline(line, 0.0, 0.1)
        anchors = ALIGN.anchor([line], chars)
        self.assertEqual(ALIGN.missing_script_speech([line], anchors, chars), [])

    def test_strict_cli_reports_a_partly_recognized_script_line(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'clip.mp4').write_bytes(b'offline-test')
            line = '都怪这个小伙子不让座就算了还把人推出去了'
            (root / 'shots.json').write_text(json.dumps({'shots': [{'shot': 1, 'video': 'clip.mp4'}]}))
            (root / 'lines.json').write_text(json.dumps({'shots': [{'shot': 1, 'lines': [line]}]}))
            (root / 'receipts.json').write_text(json.dumps({'shots': [{'shot': 1, 'receipt': 'unused.json'}]}))
            args = ['align_subtitles.py', '--project', str(root), '--episode', '1',
                    '--shots', str(root / 'shots.json'), '--lines', str(root / 'lines.json'),
                    '--cloud-transcripts', str(root / 'receipts.json'),
                    '--out', str(root / 'aligned.json'), '--strict']
            output = io.StringIO()
            output.reconfigure = lambda **_: None
            with patch.object(sys, 'argv', args), patch.object(sys, 'stdout', output), \
                    patch.object(ALIGN, '_read_cloud_alignment',
                                 return_value=(timeline('都怪这个小伙子不让座就算了', 0.0, 0.1), None, 'a' * 64)), \
                    patch.object(ALIGN, 'probe_seconds', return_value=5.0):
                ALIGN.main()
            self.assertIn('提示', output.getvalue())
            result = json.loads((root / 'aligned.json').read_text(encoding='utf-8'))
            self.assertEqual(result['shots'][0]['strategy'], 'missing_script_speech')
            self.assertEqual(result['shots'][0]['missing_script_speech'][0]['text'], '还把人推出去了')
            self.assertNotIn('source_sha256', result['shots'][0])

    def test_exact_line_has_no_unmapped_speech(self):
        chars = timeline('一样的嘴脸', 0.0, 0.1)
        anchors = ALIGN.anchor(['一样的嘴脸'], chars)
        self.assertEqual(ALIGN.unmapped_speech(['一样的嘴脸'], anchors, chars), [])

    def test_short_asr_artifact_is_retained_for_review(self):
        chars = timeline('啊啊一样的嘴脸', 0.0, 0.1)
        anchors = ALIGN.anchor(['一样的嘴脸'], chars)
        self.assertEqual(ALIGN.unmapped_speech(['一样的嘴脸'], anchors, chars),
                         [{'start': 0.0, 'end': 0.2, 'text': '啊啊'}])

    def test_ep26_extra_zuofan_keeps_its_word_timestamps(self):
        chars = [('做', 6.670, 6.910), ('饭', 6.910, 7.150)]
        lines = ['是不是不给你饭吃', '真没有我现在都是自己做饭']
        anchors = [(4.430, 5.470), (7.390, 9.310)]
        self.assertEqual(ALIGN.unmapped_speech(lines, anchors, chars),
                         [{'start': 6.670, 'end': 7.150, 'text': '做饭'}])

    def test_ep26_single_character_extras_are_not_treated_as_silence(self):
        for char, start, end in [('啦', 11.970, 12.050), ('哼', 5.730, 5.930)]:
            with self.subTest(char=char):
                self.assertEqual(ALIGN.unmapped_speech(['前一句'], [(0.230, 1.310)],
                                                      [(char, start, end)]),
                                 [{'start': start, 'end': end, 'text': char}])

    def test_short_insertions_inside_an_anchor_are_reported(self):
        chars = [('你', 0.2, 0.4), ('哼', 0.7, 0.9), ('好', 1.1, 1.5)]
        self.assertEqual(ALIGN.unmapped_speech(['你好'], [(0.2, 1.5)], chars),
                         [{'start': 0.7, 'end': 0.9, 'text': '哼'}])

    def test_replacement_with_one_additional_character_is_reported(self):
        chars = [('你', 0.2, 0.4), ('怎', 0.5, 0.6), ('么', 0.6, 0.9),
                 ('得', 1.0, 1.2), ('对', 1.3, 1.6)]
        self.assertEqual(ALIGN.unmapped_speech(['你说得对'], [(0.2, 1.6)], chars),
                         [{'start': 0.5, 'end': 0.9, 'text': '怎么'}])

    def test_one_to_three_missing_script_characters_require_review(self):
        heard = '我现在都是自己做饭'
        chars = timeline(heard, 0.0, 0.1)
        for omitted in ('啦', '好吗', '真不错'):
            with self.subTest(omitted=omitted):
                line = heard + omitted
                anchors = ALIGN.anchor([line], chars)
                self.assertIsNotNone(anchors[0])
                self.assertEqual(ALIGN.missing_script_speech([line], anchors, chars),
                                 [{'line': 1, 'text': omitted}])

    def test_short_speech_with_an_empty_plan_requires_review(self):
        for text in ('哼', '做饭', '是我呀'):
            with self.subTest(text=text):
                chars = timeline(text, 0.5, 0.2)
                self.assertEqual(ALIGN.unmapped_speech([], [], chars),
                                 [{'start': 0.5, 'end': round(0.5 + len(text) * 0.2, 3),
                                   'text': text}])

    def test_extra_line_before_script_is_rejected(self):
        chars = timeline('你怎么能推人呢太过分了一样的嘴脸', 0.0, 0.1)
        anchors = ALIGN.anchor(['一样的嘴脸'], chars)
        extras = ALIGN.unmapped_speech(['一样的嘴脸'], anchors, chars)
        self.assertEqual([item['text'] for item in extras], ['你怎么能推人呢太过分了'])

    def test_extra_line_after_script_is_rejected(self):
        chars = timeline('一样的嘴脸你怎么能推人呢', 0.0, 0.1)
        anchors = ALIGN.anchor(['一样的嘴脸'], chars)
        extras = ALIGN.unmapped_speech(['一样的嘴脸'], anchors, chars)
        self.assertEqual([item['text'] for item in extras], ['你怎么能推人呢'])

    def test_inserted_line_inside_anchor_is_rejected(self):
        chars = timeline('原文前半你怎么能推人呢原文后半', 0.0, 0.1)
        anchors = ALIGN.anchor(['原文前半原文后半'], chars)
        extras = ALIGN.unmapped_speech(['原文前半原文后半'], anchors, chars)
        self.assertEqual([item['text'] for item in extras], ['你怎么能推人呢'])

    def test_long_replacement_inside_anchor_is_rejected(self):
        chars = timeline('你怎么能推人呢得对', 0.0, 0.1)
        anchors = ALIGN.anchor(['你说得对'], chars)
        extras = ALIGN.unmapped_speech(['你说得对'], anchors, chars)
        self.assertEqual([item['text'] for item in extras], ['怎么能推人呢'])

    def test_substantial_speech_with_no_declared_lines_is_rejected(self):
        extras = ALIGN.unmapped_speech([], [], timeline('你怎么能推人', 0.0, 0.1))
        self.assertEqual(extras[0]['text'], '你怎么能推人')

    def test_strict_cli_returns_unmapped_speech_without_blocking(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'clip.mp4').write_bytes(b'offline-test')
            (root / 'shots.json').write_text(json.dumps({'shots': [{'shot': 1, 'video': 'clip.mp4'}]}))
            (root / 'lines.json').write_text(json.dumps({'shots': [{'shot': 1, 'lines': ['一样的嘴脸']}]}))
            (root / 'receipts.json').write_text(json.dumps({'shots': [{'shot': 1, 'receipt': 'unused.json'}]}))
            args = ['align_subtitles.py', '--project', str(root), '--episode', '1',
                    '--shots', str(root / 'shots.json'), '--lines', str(root / 'lines.json'),
                    '--cloud-transcripts', str(root / 'receipts.json'),
                    '--out', str(root / 'aligned.json'), '--strict']
            output = io.StringIO()
            output.reconfigure = lambda **_: None
            with patch.object(sys, 'argv', args), patch.object(sys, 'stdout', output), \
                    patch.object(ALIGN, '_read_cloud_alignment',
                                 return_value=(timeline('你怎么能推人呢太过分了一样的嘴脸', 0.0, 0.1), None, 'a' * 64)), \
                    patch.object(ALIGN, 'probe_seconds', return_value=5.0):
                ALIGN.main()
            self.assertIn('提示', output.getvalue())
            result = json.loads((root / 'aligned.json').read_text(encoding='utf-8'))
            self.assertEqual(result['shots'][0]['strategy'], 'unmapped_speech')
            self.assertNotIn('source_sha256', result['shots'][0])


class PlaceTests(unittest.TestCase):
    def test_keeps_a_matched_span_and_fills_the_gap_around_it(self):
        chars = timeline('乙丙', 1.4, 0.1)
        anchors = ALIGN.anchor(['甲句', '乙丙'], chars)
        self.assertIsNone(anchors[0])
        self.assertIsNotNone(anchors[1])
        cues, strategy = ALIGN.place(['甲句', '乙丙'], anchors, 3.0)
        self.assertEqual(strategy, 'anchored')
        self.assertAlmostEqual(cues[1][0], 1.4, places=3)
        # The unmatched line is laid out before the anchor, never across the shot.
        self.assertGreaterEqual(cues[0][0], 0.0)
        self.assertLessEqual(cues[0][1], 1.4)

    def test_labels_a_shot_with_no_match_as_estimated(self):
        cues, strategy = ALIGN.place(['甲句'], [None], 2.0)
        self.assertEqual(strategy, 'estimated_total')
        self.assertEqual(len(cues), 1)

    def test_every_line_anchored_is_reported_as_aligned(self):
        chars = timeline('甲句乙句', 0.0, 0.1)
        anchors = ALIGN.anchor(['甲句', '乙句'], chars)
        cues, strategy = ALIGN.place(['甲句', '乙句'], anchors, 2.0)
        self.assertEqual(strategy, 'asr_aligned')
        self.assertEqual(len(cues), 2)

    def test_short_matched_lines_keep_their_measured_spans(self):
        anchors = [(0.1, 0.3), (0.5, 0.7)]
        cues, strategy = ALIGN.place(['甲', '乙'], anchors, 1.2)
        self.assertEqual(strategy, 'asr_aligned')
        self.assertEqual(cues, anchors)

    def test_matched_spans_outside_the_clip_are_not_compressed(self):
        with self.assertRaisesRegex(SystemExit, '时间'):
            ALIGN.place(['甲', '乙'], [(0.2, 0.4), (1.1, 1.3)], 1.2)

    def test_matched_spans_that_overlap_are_not_retimed(self):
        with self.assertRaisesRegex(SystemExit, '时间'):
            ALIGN.place(['甲', '乙'], [(0.1, 0.6), (0.5, 0.7)], 1.2)

    def test_matched_spans_with_invalid_times_are_rejected(self):
        for span in [(-0.1, 0.2), (0.2, 0.2), (float('nan'), 0.5), (0.1, float('inf'))]:
            with self.subTest(span=span), self.assertRaisesRegex(SystemExit, '时间'):
                ALIGN.place(['甲'], [span], 1.2)

    def test_a_shot_without_lines_places_nothing(self):
        self.assertEqual(ALIGN.place([], [], 2.0), ([], 'no_lines'))


class SettleTests(unittest.TestCase):
    def test_keeps_cues_ordered_and_inside_the_shot(self):
        cues = ALIGN.settle([(0.0, 1.0), (0.5, 2.0)], 3.0)
        self.assertEqual(cues, [(0.0, 1.0), (1.0, 2.0)])

    def test_compresses_instead_of_leaving_zero_length_cues(self):
        cues = ALIGN.settle([(0.0, 5.0), (5.0, 10.0)], 4.0)
        self.assertTrue(all(end > start for start, end in cues))
        self.assertLessEqual(max(end for _, end in cues), 4.0)

    def test_orders_cues_that_would_overlap(self):
        cues = ALIGN.monotonic([(0.0, 2.0), (0.5, 1.0)], 5.0, 0.8)
        self.assertEqual(cues[1][0], 2.0)


class ModelSourceTests(unittest.TestCase):
    def test_bundled_model_env_is_used_without_network_and_explicit_cli_wins(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            bundled, explicit = root / 'bundled', root / 'explicit'
            for directory in (bundled, explicit):
                directory.mkdir()
                for name in ALIGN.MODEL_FILES:
                    (directory / name).write_bytes(b'fixture')
            args = SimpleNamespace(model_dir='', model_url='', model_sha256='', cache_dir=str(root / 'cache'))
            with patch.dict(os.environ, {'MUSE_WHISPER_MODEL_DIR': str(bundled)}), patch.object(ALIGN, 'fetch_model', side_effect=AssertionError('network')):
                self.assertEqual(ALIGN.resolve_model(args), bundled)
                args.model_dir = str(explicit)
                self.assertEqual(ALIGN.resolve_model(args), explicit)
                args.model_dir = ''
                (bundled / 'model.bin').unlink()
                with self.assertRaises(SystemExit):
                    ALIGN.resolve_model(args)

    def test_explicit_archive_choice_precedes_bundled_environment(self):
        args = SimpleNamespace(model_dir='', model_url='https://example.test/model.zip', model_sha256='a' * 64, cache_dir='cache')
        with patch.dict(os.environ, {'MUSE_WHISPER_MODEL_DIR': 'unused'}), patch.object(ALIGN, 'fetch_model', return_value=Path('downloaded')) as fetch:
            self.assertEqual(ALIGN.resolve_model(args), Path('downloaded'))
            fetch.assert_called_once_with(args.model_url, args.model_sha256, Path('cache').resolve())

    def test_default_harness_cache_and_explicit_cache_are_resolved_without_download(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            default = root / 'cache' / 'models' / 'faster-whisper' / 'faster-whisper-fixture'
            explicit = root / 'explicit' / 'faster-whisper-fixture'
            for directory in (default, explicit):
                directory.mkdir(parents=True)
                for name in ALIGN.MODEL_FILES:
                    (directory / name).write_bytes(b'fixture')
            args = SimpleNamespace(model_dir='', model_url='', model_sha256='', cache_dir='')
            with patch.dict(os.environ, {'DSH_HOME': str(root), 'MUSE_WHISPER_MODEL_DIR': ''}), patch.object(ALIGN, 'fetch_model', side_effect=AssertionError('network')):
                self.assertEqual(ALIGN.resolve_model(args), default)
                args.cache_dir = str(explicit.parent)
                self.assertEqual(ALIGN.resolve_model(args), explicit)

    def test_refuses_a_download_without_a_digest(self):
        with self.assertRaises(SystemExit):
            ALIGN.fetch_model('https://example.test/model.zip', '', Path('/tmp/never-used'))

    def test_names_every_way_to_supply_the_model(self):
        class Args:
            model_dir = ''
            model_url = ''
            model_sha256 = ''
            cache_dir = ''

        with tempfile.TemporaryDirectory() as temporary, patch.dict(os.environ, {'MUSE_WHISPER_MODEL_DIR': ''}):
            args = Args()
            args.cache_dir = temporary
            with self.assertRaises(SystemExit) as caught:
                ALIGN.resolve_model(args)
        message = str(caught.exception)
        self.assertIn('--model-dir', message)
        self.assertIn('--model-url', message)
        self.assertIn('模型仓库', message)


class OfflineSilentShotTests(unittest.TestCase):
    def run_silent_shot(self, recognized, *, split_audio=False):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video = root / 'shot.mp4'
            video.write_bytes(b'offline-test')
            shot = {'shot': 1, 'video': video.name}
            audio = video
            if split_audio:
                audio = root / 'original.wav'
                audio.write_bytes(b'separate-recorded-audio')
                shot['audio'] = audio.name
            (root / 'shots.json').write_text(json.dumps({'shots': [shot]}))
            (root / 'lines.json').write_text(json.dumps({'shots': [{'shot': 1, 'lines': []}]}))
            args = ['align_subtitles.py', '--project', str(root), '--episode', '1',
                    '--shots', str(root / 'shots.json'), '--lines', str(root / 'lines.json'),
                    '--model-dir', str(root), '--out', str(root / 'aligned.json'), '--strict']
            output = io.StringIO()
            output.reconfigure = lambda **_: None
            fake_whisper = SimpleNamespace(WhisperModel=lambda *_, **__: object())
            with patch.object(sys, 'argv', args), patch.object(sys, 'stdout', output), \
                    patch.dict(sys.modules, {'faster_whisper': fake_whisper}), \
                    patch.object(ALIGN, 'resolve_model', return_value=root), \
                    patch.object(ALIGN, 'transcribe', return_value=recognized) as transcribe, \
                    patch.object(ALIGN, 'probe_seconds', return_value=4.0):
                ALIGN.main()
                if recognized:
                    self.assertIn("提示", output.getvalue())
            transcribe.assert_called_once()
            self.assertEqual(transcribe.call_args.args[0], audio.resolve())
            return json.loads((root / 'aligned.json').read_text(encoding='utf-8'))

    def test_offline_model_detects_unplanned_speech_in_declared_silent_shot(self):
        result = self.run_silent_shot(timeline('你怎么能推人', 0.0, 0.1))
        self.assertEqual(result['shots'][0]['strategy'], 'unmapped_speech')

    def test_offline_short_speech_in_empty_plan_warns_without_blocking(self):
        for text in ('哼', '做饭', '是我呀'):
            with self.subTest(text=text):
                result = self.run_silent_shot(timeline(text, 0.5, 0.2))
                self.assertEqual(result['shots'][0]['strategy'], 'unmapped_speech')
                self.assertEqual(result['shots'][0]['unmapped_speech'][0]['text'], text)
                self.assertEqual(result['shots'][0]['cues'], [])

    def test_offline_rejects_video_changed_during_recognition_without_overwriting_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video = root / 'shot.mp4'
            video.write_bytes(b'original')
            (root / 'shots.json').write_text(json.dumps({'shots': [{'shot': 1, 'video': video.name}]}))
            (root / 'lines.json').write_text(json.dumps({'shots': [{'shot': 1, 'lines': []}]}))
            result = root / 'aligned.json'
            result.write_bytes(b'previous result')
            args = ['align_subtitles.py', '--project', str(root), '--episode', '1',
                    '--shots', str(root / 'shots.json'), '--lines', str(root / 'lines.json'),
                    '--model-dir', str(root), '--out', str(result)]
            output = io.StringIO()
            output.reconfigure = lambda **_: None
            fake_whisper = SimpleNamespace(WhisperModel=lambda *_, **__: object())

            def replace_video(*_args):
                video.write_bytes(b'changed')
                return []

            with patch.object(sys, 'argv', args), patch.object(sys, 'stdout', output), \
                    patch.dict(sys.modules, {'faster_whisper': fake_whisper}), \
                    patch.object(ALIGN, 'resolve_model', return_value=root), \
                    patch.object(ALIGN, 'transcribe', side_effect=replace_video), \
                    patch.object(ALIGN, 'probe_seconds', side_effect=AssertionError('no probe after changed input')):
                with self.assertRaisesRegex(SystemExit, '离线识别期间变化'):
                    ALIGN.main()
            self.assertEqual(result.read_bytes(), b'previous result')

    def test_offline_transcribes_and_hashes_the_selected_sound(self):
        result = self.run_silent_shot([], split_audio=True)
        self.assertEqual(result['shots'][0]['strategy'], 'no_lines')
        self.assertEqual(result['shots'][0]['source_sha256'],
                         hashlib.sha256(b'separate-recorded-audio').hexdigest())

    def test_offline_model_checks_a_truly_silent_shot(self):
        result = self.run_silent_shot([])
        self.assertEqual(result['shots'][0]['strategy'], 'no_lines')
        self.assertEqual(result['shots'][0]['source_sha256'], hashlib.sha256(b'offline-test').hexdigest())


class CloudReceiptTests(unittest.TestCase):
    def test_cloud_mode_reports_unverified_silence_without_a_receipt(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'shot.mp4').write_bytes(b'offline-test')
            (root / 'shots.json').write_text(json.dumps({'shots': [{'shot': 1, 'video': 'shot.mp4'}]}))
            (root / 'lines.json').write_text(json.dumps({'shots': [{'shot': 1, 'lines': []}]}))
            (root / 'receipts.json').write_text(json.dumps({'shots': []}))
            args = ['align_subtitles.py', '--project', str(root), '--episode', '1',
                    '--shots', str(root / 'shots.json'), '--lines', str(root / 'lines.json'),
                    '--cloud-transcripts', str(root / 'receipts.json'),
                    '--out', str(root / 'aligned.json'), '--strict']
            with patch.object(sys, 'argv', args):
                ALIGN.main()
            result = json.loads((root / 'aligned.json').read_text(encoding='utf-8'))
            self.assertEqual(result['shots'][0]['strategy'], 'missing_evidence')
            self.assertEqual(result['shots'][0]['cues'], [])
            self.assertNotIn('source_sha256', result['shots'][0])
            self.assertTrue(result['shots'][0]['warnings'])

    def test_matches_words_to_current_source_and_rejects_replaced_video(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video = root / 'shot.mp4'
            video.write_bytes(b'source')
            jobs, raw = root / 'transcript/jobs', root / 'transcript/raw'
            jobs.mkdir(parents=True)
            raw.mkdir()
            receipt = jobs / 'shot-v1.json'
            receipt.write_text(json.dumps({'status': 'complete', 'source': str(video), 'stem': 'shot', 'version': 1,
                'sourceSha256': hashlib.sha256(b'source').hexdigest()}), encoding='utf-8')
            output = raw / 'shot-v1.json'
            output.write_text(json.dumps([{'start': 0, 'end': 2, 'text': '你好', 'words': [
                {'start': 0.2, 'end': 0.5, 'text': '你'}, {'start': 0.8, 'end': 1.2, 'text': '好'}]}]), encoding='utf-8')
            self.assertEqual(ALIGN.cloud_characters(video, receipt),
                             [('你', 0.2, 0.5, 0.2, 0.5), ('好', 0.8, 1.2, 0.8, 1.2)])
            output.write_text(json.dumps([{'start': 0, 'end': 2, 'text': '做饭', 'words': [
                {'start': 0.2, 'end': 0.6, 'text': '做饭'}]}]), encoding='utf-8')
            characters = ALIGN.cloud_characters(video, receipt)
            self.assertEqual(ALIGN.unmapped_speech(['做'], ALIGN.anchor(['做'], characters), characters),
                             [{'start': 0.2, 'end': 0.6, 'text': '饭'}])
            output.write_text(json.dumps([{'start': 0, 'end': 2, 'text': '你好'}]), encoding='utf-8')
            with self.assertRaisesRegex(SystemExit, '字词时间戳'):
                ALIGN.cloud_characters(video, receipt)
            output.write_text('[]', encoding='utf-8')
            self.assertEqual(ALIGN.cloud_characters(video, receipt, allow_empty=True), [])
            with self.assertRaisesRegex(SystemExit, '语音片段'):
                ALIGN.cloud_characters(video, receipt)
            video.write_bytes(b'changed')
            with self.assertRaisesRegex(SystemExit, '内容已变化'):
                ALIGN.cloud_characters(video, receipt)

    def test_silent_receipt_verifies_a_no_lines_shot_without_raw_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video = root / 'shot.mp4'
            video.write_bytes(b'silent-source')
            jobs = root / 'transcript/jobs'
            jobs.mkdir(parents=True)
            receipt = jobs / 'shot-v1.json'
            receipt.write_text(json.dumps({'status': 'silent', 'source': str(video), 'stem': 'shot', 'version': 1,
                'sourceSha256': hashlib.sha256(b'silent-source').hexdigest()}), encoding='utf-8')
            self.assertEqual(ALIGN.cloud_characters(video, receipt, allow_empty=True), [])
            with self.assertRaisesRegex(SystemExit, '剧本含台词'):
                ALIGN.cloud_characters(video, receipt)
            video.write_bytes(b'changed')
            with self.assertRaisesRegex(SystemExit, '内容已变化'):
                ALIGN.cloud_characters(video, receipt, allow_empty=True)


class CloudCorrectionTests(unittest.TestCase):
    def source(self, root):
        video = root / 'shot.mp4'
        video.write_bytes(b'source-video')
        jobs, raw = root / 'transcript/jobs', root / 'transcript/raw'
        jobs.mkdir(parents=True)
        raw.mkdir()
        receipt = jobs / 'shot-v1.json'
        source_sha256 = hashlib.sha256(video.read_bytes()).hexdigest()
        receipt.write_text(json.dumps({'status': 'complete', 'source': str(video), 'stem': 'shot',
                                      'version': 1, 'sourceSha256': source_sha256}), encoding='utf-8')
        transcript = raw / 'shot-v1.json'
        transcript.write_text(json.dumps([{'start': 0.2, 'end': 2.8, 'text': '城昭宁你回来拉', 'words': [
            {'start': 0.2, 'end': 0.4, 'text': '城'}, {'start': 0.4, 'end': 0.6, 'text': '昭'},
            {'start': 0.6, 'end': 0.8, 'text': '宁'}, {'start': 1.0, 'end': 1.2, 'text': '你'},
            {'start': 1.4, 'end': 2.1, 'text': '回来'}, {'start': 2.5, 'end': 2.8, 'text': '拉'}]}],
                              ensure_ascii=False), encoding='utf-8')
        correction = {'shot': 1, 'source_sha256': source_sha256,
                      'transcript_sha256': hashlib.sha256(transcript.read_bytes()).hexdigest(),
                      'corrections': [
                          {'word_index': 0, 'original': '城', 'replacement': '程', 'reason': '核对人物名和原声'},
                          {'word_index': 5, 'original': '拉', 'replacement': '啦', 'reason': '核对句尾同音字'},
                      ]}
        return video, receipt, transcript, correction

    def test_split_audio_refuses_picture_receipt_and_changed_audio(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video, receipt, _, _ = self.source(root)
            audio = root / 'original.wav'
            audio.write_bytes(b'original audio')
            with self.assertRaisesRegex(SystemExit, '不属于'):
                ALIGN._read_cloud_alignment(video, receipt, selected_audio=audio)

            job = json.loads(receipt.read_text(encoding='utf-8'))
            job.update(source=str(audio), sourceSha256=hashlib.sha256(audio.read_bytes()).hexdigest())
            receipt.write_text(json.dumps(job), encoding='utf-8')
            audio.write_bytes(b'changed audio')
            with self.assertRaisesRegex(SystemExit, '内容已变化'):
                ALIGN._read_cloud_alignment(video, receipt, selected_audio=audio)

    def test_reviewed_first_and_last_words_keep_the_full_measured_span(self):
        with tempfile.TemporaryDirectory() as tmp:
            video, receipt, transcript, correction = self.source(Path(tmp))
            before = {path: path.read_bytes() for path in (video, receipt, transcript)}
            original = ALIGN.cloud_characters(video, receipt)
            self.assertEqual(ALIGN.anchor(['程昭宁你回来啦'], original), [(0.4, 2.1)])
            chars, evidence = ALIGN.cloud_alignment_source(video, receipt, correction=correction)
            self.assertEqual(ALIGN.anchor(['程昭宁你回来啦'], chars), [(0.2, 2.8)])
            self.assertEqual([(item[1], item[2]) for item in chars],
                             [(item[1], item[2]) for item in original])
            self.assertEqual([(row['start'], row['end']) for row in evidence['corrections']],
                             [(0.2, 0.4), (2.5, 2.8)])
            self.assertFalse(evidence['listening_verified'])
            self.assertEqual(evidence['source_sha256'], correction['source_sha256'])
            self.assertEqual(evidence['transcript_sha256'], correction['transcript_sha256'])
            for path, data in before.items():
                self.assertEqual(path.read_bytes(), data)

    def test_cli_aligns_and_corrects_against_the_selected_sound_receipt(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video, receipt, transcript, correction = self.source(root)
            audio = root / 'original.wav'
            audio.write_bytes(b'separate-recorded-audio')
            source_sha256 = hashlib.sha256(audio.read_bytes()).hexdigest()
            job = json.loads(receipt.read_text(encoding='utf-8'))
            receipt.write_text(json.dumps({**job, 'source': str(audio), 'sourceSha256': source_sha256}), encoding='utf-8')
            correction['source_sha256'] = source_sha256
            (root / 'shots.json').write_text(json.dumps({'shots': [{'shot': 1, 'video': video.name, 'audio': audio.name}]}))
            (root / 'lines.json').write_text(json.dumps({'shots': [{'shot': 1, 'lines': ['程昭宁你回来啦']}]}))
            (root / 'receipts.json').write_text(json.dumps({'shots': [{'shot': 1, 'receipt': str(receipt)}]}))
            (root / 'corrections.json').write_text(json.dumps({'shots': [correction]}))
            before = transcript.read_bytes()
            args = ['align_subtitles.py', '--project', str(root), '--episode', '1',
                    '--shots', str(root / 'shots.json'), '--lines', str(root / 'lines.json'),
                    '--cloud-transcripts', str(root / 'receipts.json'),
                    '--corrections', str(root / 'corrections.json'), '--out', str(root / 'aligned.json')]
            output = io.StringIO()
            output.reconfigure = lambda **_: None
            with patch.object(sys, 'argv', args), patch.object(sys, 'stdout', output), \
                    patch.object(ALIGN, 'probe_seconds', return_value=3.0), \
                    patch.object(ALIGN, 'transcribe', side_effect=AssertionError('no new recognition')):
                ALIGN.main()
            result = json.loads((root / 'aligned.json').read_text(encoding='utf-8'))['shots'][0]
            self.assertEqual(result['strategy'], 'asr_aligned')
            self.assertEqual(result['cues'], [{'start': 0.2, 'end': 2.8, 'text': '程昭宁你回来啦'}])
            self.assertNotIn('script_text_differences', result)
            self.assertEqual(result['source_sha256'], correction['source_sha256'])
            self.assertNotEqual(result['source_sha256'], hashlib.sha256(video.read_bytes()).hexdigest())
            self.assertEqual(result['correction_evidence']['transcript_sha256'], correction['transcript_sha256'])
            self.assertEqual(transcript.read_bytes(), before)

    def test_cli_retains_script_cues_and_reports_an_unreviewed_cloud_substitution(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video, receipt, transcript, _ = self.source(root)
            (root / 'shots.json').write_text(json.dumps({'shots': [{'shot': 1, 'video': video.name}]}))
            (root / 'lines.json').write_text(json.dumps({'shots': [{'shot': 1, 'lines': ['城昭宁你回家拉']}]}))
            (root / 'receipts.json').write_text(json.dumps({'shots': [{'shot': 1, 'receipt': str(receipt)}]}))
            before = transcript.read_bytes()
            args = ['align_subtitles.py', '--project', str(root), '--episode', '1',
                    '--shots', str(root / 'shots.json'), '--lines', str(root / 'lines.json'),
                    '--cloud-transcripts', str(root / 'receipts.json'), '--out', str(root / 'aligned.json')]
            output = io.StringIO()
            output.reconfigure = lambda **_: None
            with patch.object(sys, 'argv', args), patch.object(sys, 'stdout', output), \
                    patch.object(ALIGN, 'probe_seconds', return_value=3.0), \
                    patch.object(ALIGN, 'transcribe', side_effect=AssertionError('no new recognition')):
                ALIGN.main()
            result = json.loads((root / 'aligned.json').read_text(encoding='utf-8'))['shots'][0]
            self.assertEqual(result['strategy'], 'asr_aligned')
            self.assertEqual(result['cues'], [{'start': 0.2, 'end': 2.8, 'text': '城昭宁你回家拉'}])
            self.assertEqual(result['script_text_differences'], [
                {'line': 1, 'script': '家', 'recognized': '来', 'start': 1.4, 'end': 2.1},
            ])
            self.assertIn('待核听', output.getvalue())
            self.assertEqual(transcript.read_bytes(), before)

    def test_cli_does_not_certify_line_boundaries_inside_one_measured_word(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video, receipt, transcript, _ = self.source(root)
            transcript.write_text(json.dumps([{'start': 0.2, 'end': 1.2, 'text': '大爷',
                'words': [{'start': 0.2, 'end': 1.2, 'text': '大爷'}]}]), encoding='utf-8')
            (root / 'shots.json').write_text(json.dumps({'shots': [{'shot': 1, 'video': video.name}]}))
            (root / 'lines.json').write_text(json.dumps({'shots': [{'shot': 1, 'lines': ['大', '爷']}]}))
            (root / 'receipts.json').write_text(json.dumps({'shots': [{'shot': 1, 'receipt': str(receipt)}]}))
            args = ['align_subtitles.py', '--project', str(root), '--episode', '1',
                    '--shots', str(root / 'shots.json'), '--lines', str(root / 'lines.json'),
                    '--cloud-transcripts', str(root / 'receipts.json'), '--out', str(root / 'aligned.json')]
            output = io.StringIO()
            output.reconfigure = lambda **_: None
            with patch.object(sys, 'argv', args), patch.object(sys, 'stdout', output), \
                    patch.object(ALIGN, 'probe_seconds', return_value=3.0):
                ALIGN.main()
            result = json.loads((root / 'aligned.json').read_text(encoding='utf-8'))['shots'][0]
            self.assertNotEqual(result['strategy'], 'asr_aligned')
            self.assertNotIn('source_sha256', result)

    def test_cli_stale_correction_returns_missing_evidence_without_guessing(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video, receipt, transcript, correction = self.source(root)
            correction['transcript_sha256'] = '0' * 64
            (root / 'shots.json').write_text(json.dumps({'shots': [{'shot': 1, 'video': video.name}]}))
            (root / 'lines.json').write_text(json.dumps({'shots': [{'shot': 1, 'lines': ['程昭宁你回来啦']}]}))
            (root / 'receipts.json').write_text(json.dumps({'shots': [{'shot': 1, 'receipt': str(receipt)}]}))
            (root / 'corrections.json').write_text(json.dumps({'shots': [correction]}))
            before = transcript.read_bytes()
            args = ['align_subtitles.py', '--project', str(root), '--episode', '1',
                    '--shots', str(root / 'shots.json'), '--lines', str(root / 'lines.json'),
                    '--cloud-transcripts', str(root / 'receipts.json'),
                    '--corrections', str(root / 'corrections.json'), '--out', str(root / 'aligned.json')]
            output = io.StringIO()
            output.reconfigure = lambda **_: None
            with patch.object(sys, 'argv', args), patch.object(sys, 'stdout', output), \
                    patch.object(ALIGN, 'transcribe', side_effect=AssertionError('no new recognition')):
                ALIGN.main()
            result = json.loads((root / 'aligned.json').read_text(encoding='utf-8'))['shots'][0]
            self.assertEqual(result['strategy'], 'missing_evidence')
            self.assertEqual(result['cues'], [])
            self.assertNotIn('correction_evidence', result)
            self.assertNotIn('source_sha256', result)
            self.assertEqual(transcript.read_bytes(), before)

    def test_corrections_require_cloud_mode_before_loading_a_local_model(self):
        output = io.StringIO()
        output.reconfigure = lambda **_: None
        args = ['align_subtitles.py', '--project', '.', '--episode', '1',
                '--model-dir', 'unused', '--corrections', 'unused.json']
        with patch.object(sys, 'argv', args), patch.object(sys, 'stdout', output), \
                patch.object(ALIGN, 'resolve_model', side_effect=AssertionError('no model load')):
            with self.assertRaisesRegex(SystemExit, '--cloud-transcripts'):
                ALIGN.main()

    def test_duplicate_or_unselected_correction_shots_fail_before_alignment(self):
        for shots in ([1, 1], [2]):
            with self.subTest(shots=shots), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                (root / 'shots.json').write_text(json.dumps({'shots': [{'shot': 1, 'video': 'shot.mp4'}]}))
                (root / 'lines.json').write_text(json.dumps({'shots': [{'shot': 1, 'lines': ['你好']},
                                                                    {'shot': 2, 'lines': ['未选镜头']}]}))
                (root / 'receipts.json').write_text(json.dumps({'shots': []}))
                (root / 'corrections.json').write_text(json.dumps({'shots': [{'shot': shot} for shot in shots]}))
                args = ['align_subtitles.py', '--project', str(root), '--episode', '1',
                        '--shots', str(root / 'shots.json'), '--lines', str(root / 'lines.json'),
                        '--cloud-transcripts', str(root / 'receipts.json'),
                        '--corrections', str(root / 'corrections.json')]
                output = io.StringIO()
                output.reconfigure = lambda **_: None
                with patch.object(sys, 'argv', args), patch.object(sys, 'stdout', output):
                    with self.assertRaisesRegex(SystemExit, '镜头编号'):
                        ALIGN.main()

    def test_stale_source_or_raw_transcript_hash_cannot_apply(self):
        for field in ('source_sha256', 'transcript_sha256'):
            with self.subTest(field=field), tempfile.TemporaryDirectory() as tmp:
                video, receipt, _transcript, correction = self.source(Path(tmp))
                correction[field] = '0' * 64
                with self.assertRaisesRegex(SystemExit, '摘要不符'):
                    ALIGN.cloud_alignment_source(video, receipt, correction=correction)

    def test_original_word_must_match_at_the_recorded_index(self):
        with tempfile.TemporaryDirectory() as tmp:
            video, receipt, _transcript, correction = self.source(Path(tmp))
            correction['corrections'][0]['original'] = '成'
            with self.assertRaisesRegex(SystemExit, 'original'):
                ALIGN.cloud_alignment_source(video, receipt, correction=correction)

    def test_correction_cannot_add_or_remove_recognized_characters(self):
        for replacement in ('', '程昭宁'):
            with self.subTest(replacement=replacement), tempfile.TemporaryDirectory() as tmp:
                video, receipt, _transcript, correction = self.source(Path(tmp))
                correction['corrections'][0]['replacement'] = replacement
                with self.assertRaisesRegex(SystemExit, '增删'):
                    ALIGN.cloud_alignment_source(video, receipt, correction=correction)

    def test_index_and_reason_are_required_and_duplicate_words_are_rejected(self):
        for change in ({'word_index': -1}, {'word_index': True}, {'word_index': 9}, {'reason': ''}):
            with self.subTest(change=change), tempfile.TemporaryDirectory() as tmp:
                video, receipt, _transcript, correction = self.source(Path(tmp))
                correction['corrections'][0].update(change)
                with self.assertRaises(SystemExit):
                    ALIGN.cloud_alignment_source(video, receipt, correction=correction)
        with tempfile.TemporaryDirectory() as tmp:
            video, receipt, _transcript, correction = self.source(Path(tmp))
            correction['corrections'].append(dict(correction['corrections'][0]))
            with self.assertRaisesRegex(SystemExit, '重复'):
                ALIGN.cloud_alignment_source(video, receipt, correction=correction)

    def test_corrections_do_not_mutate_the_loaded_raw_segments(self):
        segments = [{'words': [{'text': '城', 'start': 0.2, 'end': 0.4}]}]
        correction = {'source_sha256': 'a' * 64, 'transcript_sha256': 'b' * 64,
                      'corrections': [{'word_index': 0, 'original': '城', 'replacement': '程', 'reason': '人名'}]}
        corrected, _evidence = ALIGN.corrected_cloud_words(segments, correction, 'a' * 64, 'b' * 64)
        self.assertEqual(segments[0]['words'][0]['text'], '城')
        self.assertEqual(corrected[0]['words'][0]['text'], '程')


class OfflineReceiptTest(unittest.TestCase):
    def test_offline_words_follow_the_selected_audio_and_changed_words_are_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            video, audio = root / 'clip.mov', root / 'selected.wav'
            video.write_bytes(b'picture')
            audio.write_bytes(b'actual selected sound')
            directory = root / 'transcript' / 'offline' / 'local-AbC123'
            directory.mkdir(parents=True)
            receipt, words = directory / 'receipt.json', directory / 'words.json'
            words.write_text(json.dumps([{'words': [{'text': '甲', 'start': 0.2, 'end': 0.4}]}]), encoding='utf-8')
            document = {'kind': 'muse_offline_word_timing', 'version': 1, 'listening_verified': False,
                        'project': str(root), 'receipt': str(receipt),
                        'source': {'path': str(audio), 'sha256': hashlib.sha256(audio.read_bytes()).hexdigest()},
                        'transcript': {'path': str(words), 'sha256': hashlib.sha256(words.read_bytes()).hexdigest()}}
            receipt.write_text(json.dumps(document), encoding='utf-8')
            with self.assertRaisesRegex(SystemExit, '当前选定声音'):
                ALIGN._read_cloud_alignment(video, receipt)
            chars, _, sha = ALIGN._read_cloud_alignment(video, receipt, selected_audio=audio)
            self.assertEqual(chars, [('甲', 0.2, 0.4, 0.2, 0.4)])
            self.assertEqual(sha, document['source']['sha256'])
            words.write_text('[]', encoding='utf-8')
            with self.assertRaisesRegex(SystemExit, '逐词时间已变化'):
                ALIGN._read_cloud_alignment(video, receipt, selected_audio=audio)
            document['recognition'] = 'no_reliable_words'
            receipt.write_text(json.dumps(document), encoding='utf-8')
            with self.assertRaisesRegex(SystemExit, '实际声音仍待核听'):
                ALIGN._read_cloud_alignment(video, receipt, allow_empty=True, selected_audio=audio)


if __name__ == '__main__':
    unittest.main()
