"""Subtitle normalization keeps measured cue boundaries; no network or media writes."""
import importlib.util
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[2] / 'skills/tweet-drama-draft-build/scripts/jianying_draft.py'


class DraftSubtitleTimingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        try:
            import pyJianYingDraft  # noqa: F401
        except ImportError as error:
            raise unittest.SkipTest(f'pyJianYingDraft is not installed: {error}')
        spec = importlib.util.spec_from_file_location('draft_subtitle_timing', SCRIPT)
        cls.draft = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.draft)

    def test_audio_names_keep_the_full_episode_number(self):
        for name, expected in [('1.wav', '01'), ('99.wav', '99'), ('100.wav', '100'),
                               ('111.wav', '111'), ('112.wav', '112'), ('EP123-audio', '123'),
                               ('124.wav', '124'), ('129.wav', '129'), ('dialogue.wav', None)]:
            with self.subTest(name=name):
                self.assertEqual(self.draft.seq_from_name_smart(name), expected)

    def test_short_cues_keep_speech_times_and_the_gap_between_lines(self):
        with tempfile.TemporaryDirectory() as temporary:
            source, output = Path(temporary) / 'source.srt', Path(temporary) / 'normalized.srt'
            source.write_text('1\n00:00:00,100 --> 00:00:00,300\n甲。\n\n'
                              '2\n00:00:00,500 --> 00:00:00,700\n乙！\n', encoding='utf-8')
            cues = self.draft.normalize_srt(source, output)
            self.assertEqual([(cue['start_us'], cue['end_us']) for cue in cues],
                             [(100_000, 300_000), (500_000, 700_000)])
            self.assertEqual([cue['text'] for cue in cues], ['甲', '乙'])

    def test_decimal_seconds_round_trip_with_numeric_dialogue(self):
        with tempfile.TemporaryDirectory() as temporary:
            source, output = Path(temporary) / 'source.srt', Path(temporary) / 'normalized.srt'
            source.write_text('1\n00:00:00.1 --> 00:00:00.123\n99.9%！\n\n'
                              '2\n00:00:01,12 --> 00:00:01,9\n1,200.50元\n', encoding='utf-8-sig')
            raw = source.read_bytes()
            with patch.dict('os.environ', {'MUSE_FORCE_SUBTITLE_VISUAL': '0', 'MUSE_NORMALIZE_SUBTITLE_TEXT': '0'}):
                cues = self.draft.normalize_srt(source, output)
            self.assertEqual(cues, [
                {'start_us': 100_000, 'end_us': 123_000, 'text': '99.9%'},
                {'start_us': 1_120_000, 'end_us': 1_900_000, 'text': '1,200.50元'},
            ])
            self.assertEqual(self.draft.parse_srt_cues(output), cues)
            self.assertEqual(source.read_bytes(), raw)

    def test_rejects_a_backwards_cue_or_more_than_three_fraction_digits(self):
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary) / 'source.srt'
            for timing in ('00:00:01,9 --> 00:00:01,10', '00:00:01.09 --> 00:00:01.090',
                           '00:00:00.100 --> 00:00:01.1234'):
                with self.subTest(timing=timing):
                    source.write_text(f'1\n{timing}\n甲\n', encoding='utf-8')
                    with self.assertRaises(self.draft.DraftInputError):
                        self.draft.parse_srt_cues(source)

    def test_long_cue_preserves_source_text_and_timing_without_inventing_splits(self):
        with tempfile.TemporaryDirectory() as temporary:
            source, output = Path(temporary) / 'source.srt', Path(temporary) / 'normalized.srt'
            source.write_text('1\n00:00:00,100 --> 00:00:08,000\n'
                              '这是第一段台词 这是第二段台词 后面还有一段台词\n', encoding='utf-8')
            before = source.read_bytes()
            with self.assertLogs(self.draft.logger, level='WARNING'):
                cues = self.draft.normalize_srt(source, output)
            self.assertEqual(source.read_bytes(), before)
            self.assertEqual(len(cues), 1)
            self.assertEqual((cues[0]['start_us'], cues[0]['end_us']), (100_000, 8_000_000))
            self.assertIn('这是第一段台词 这是第二段台词 后面还有一段台词', output.read_text(encoding='utf-8'))

    def test_product_cue_uses_shared_punctuation_policy_without_inventing_times(self):
        with tempfile.TemporaryDirectory() as temporary:
            source, output = Path(temporary) / 'source.srt', Path(temporary) / 'product.srt'
            raw = ('1\n00:00:00,123 --> 00:00:08,456\n'
                   '价格 3.14，好！\n这是一条很长很长很长很长很长很长的字幕。\n')
            source.write_text(raw, encoding='utf-8')
            with patch.dict('os.environ', {'MUSE_FORCE_SUBTITLE_VISUAL': '1'}):
                cues = self.draft.normalize_srt(source, output)
            self.assertEqual(source.read_text(encoding='utf-8'), raw)
            self.assertEqual(len(cues), 1)
            self.assertEqual((cues[0]['start_us'], cues[0]['end_us']), (123_000, 8_456_000))
            self.assertEqual(cues[0]['text'], '价格 3.14 好 这是一条很长很长很长很长很长很长的字幕')
            self.assertIn(cues[0]['text'], output.read_text(encoding='utf-8'))


if __name__ == '__main__':
    unittest.main()
