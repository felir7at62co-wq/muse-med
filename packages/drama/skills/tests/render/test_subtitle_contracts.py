"""The two subtitle contracts: the burned ASS and the Jianying draft, plus their watermarks.

Offline checks; all synthetic files stay in a temporary directory.
"""
import importlib.util
import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

PACKAGE = Path(__file__).resolve().parents[2]
SKILLS = PACKAGE / 'skills'
DRAFT = SKILLS / 'tweet-drama-draft-build'
RENDER = SKILLS / 'tweet-drama-background-render'


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class BurnedSubtitleContractTests(unittest.TestCase):
    """`render_episode.py` burns the delivery style; these are the values it writes."""

    def setUp(self):
        self.render = load('render_contract_test', RENDER / 'scripts/render_episode.py')

    def test_product_burn_reads_actual_faces_and_ignores_the_watermark_family(self):
        family = self.render.PRODUCT_SUBTITLE_FAMILY
        selected = f'fontselect: ({family}, 400, 0) -> bundled.ttf, 0, ZhuqueFangsong-Regular'
        watermark = 'fontselect: (Noto Sans CJK SC, 400, 0) -> watermark.otf, 0, NotoSansCJKsc-Regular'
        self.assertEqual(self.render.product_font_trace(watermark + '\n' + selected), [selected.removeprefix('fontselect: ')])
        for wrong in [watermark, selected.replace(family, 'Zhuque Fangsong'),
                      selected + '\n' + selected.replace('ZhuqueFangsong-Regular', 'ArialMT'),
                      selected + '\nfontselect: failed to find any fallback with glyph 0x6514 for font: (' + family + ', 400, 0)']:
            with self.subTest(wrong=wrong), self.assertRaises(ValueError):
                self.render.product_font_trace(wrong)

    def test_muse_uses_full_product_name_even_when_its_bundled_font_is_missing(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            srt, ass = root / 'cue.srt', root / 'display.ass'
            srt.write_text('1\n00:00:00,000 --> 00:00:01,000\n测试\n', encoding='utf-8')
            with patch.dict(self.render.os.environ, {'MUSE_FONTS_DIR': directory}, clear=True):
                for config in [{}, {'subtitle': {'font_family': 'Zhuque Fangsong'}}]:
                    self.assertEqual(self.render.write_ass(srt, ass, delivery=config), self.render.PRODUCT_SUBTITLE_FAMILY)
                    self.assertIn(self.render.PRODUCT_SUBTITLE_FAMILY, self.style_line(ass.read_text(encoding='utf-8-sig')))
                with self.assertRaisesRegex(ValueError, 'ZhuqueFangsong-Regular.ttf'):
                    self.render.verify_subtitle_burn(root / 'base.mp4', root / 'out.mp4', ass, '', 320, 480, 24)

    def test_final_frame_distinguishes_matching_missing_and_double_subtitles(self):
        width = 20
        blank = bytes(12 * width)
        expected = bytearray(blank)
        expected[80:96] = bytes([210] * 16)
        self.assertEqual(self.render.subtitle_frame_error(blank + expected + expected, width), (16, 0, 0))
        with self.assertRaisesRegex(ValueError, '目标字幕字形'):
            self.render.subtitle_frame_error(blank + expected + blank, width)
        doubled = bytearray(expected)
        doubled[100:112] = bytes([210] * 12)
        with self.assertRaisesRegex(ValueError, '残留旧字'):
            self.render.subtitle_frame_error(blank + expected + doubled, width)

    def style_line(self, text):
        return next(line for line in text.splitlines() if line.startswith('Style: Default,'))

    def write_ass(self, srt_text='1\n00:00:00,000 --> 00:00:01,000\n简体字幕\n'):
        temporary = tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.addCleanup(temporary.cleanup)
        srt, ass = Path(temporary.name) / 'a.srt', Path(temporary.name) / 'a.ass'
        srt.write_text(srt_text, encoding='utf-8')
        self.render.write_ass(srt, ass)
        return ass.read_text(encoding='utf-8-sig')

    def test_outline_is_derived_from_the_delivered_width_not_fixed(self):
        # The style line carries an ASS field in canvas units; the delivered width is
        # what the picture must show, and libass scales one into the other.
        self.assertEqual(self.render.SUBTITLE_OUTLINE_TARGET_PX, 7)
        self.assertEqual(self.render.ass_outline(7, 1920, 2560), 5)
        self.assertEqual(self.render.ass_outline(7, 1920, 1920), 7)
        self.assertEqual(self.render.ass_outline(7, 1920, 3840), 4)
        fields = self.style_line(self.write_ass()).split(',')
        self.assertEqual(fields[16], str(self.render.ass_outline(7, 1920, 2560)))

    def test_header_scales_the_outline_so_the_derivation_holds(self):
        text = self.write_ass()
        self.assertIn('ScaledBorderAndShadow: yes', text)
        self.assertIn('PlayResX: 1080', text)
        self.assertIn('PlayResY: 1920', text)
        self.assertIn(',1,5,0,2,40,40,140,1', self.style_line(text))

    def test_480p_review_style_stays_proportional_and_low(self):
        with tempfile.TemporaryDirectory() as temporary:
            srt, ass = Path(temporary) / 'a.srt', Path(temporary) / 'a.ass'
            srt.write_text('1\n00:00:00,000 --> 00:00:01,000\n简体字幕\n', encoding='utf-8')
            self.render.write_ass(srt, ass, width=480, height=854)
            style = self.style_line(ass.read_text(encoding='utf-8-sig'))
            self.assertIn('Style: Default,SimHei,40,', style)
            self.assertIn(',1,5,0,2,40,40,140,1', style)

    def test_subtitle_style_findings_preserve_the_cue(self):
        for text in ['不要推我！', '第一行\n第二行', '一二三四五六七八九十甲乙丙丁戊']:
            with self.subTest(text=text):
                result = self.write_ass(f'1\n00:00:00,000 --> 00:00:01,000\n{text}\n')
                self.assertIn(text.replace('\n', '\\N'), result)

    def test_subtitle_rows_keep_a_single_punctuation_free_line(self):
        text = self.write_ass('1\n00:00:00,000 --> 00:00:01,000\n不要推我\n')
        self.assertIn('Default,,0,0,0,,不要推我', text)

    def test_a_cue_carrying_a_nul_or_a_bare_carriage_return_keeps_its_line_and_the_watermark(self):
        text = self.write_ass('1\n00:00:00,000 --> 00:00:01,000\n第一行\r第二行\x00尾巴\n')
        self.assertNotIn('\x00', text)
        self.assertNotIn('\r', text)
        dialogue = [line for line in text.splitlines() if line.startswith('Dialogue: 0,')]
        self.assertEqual(len(dialogue), 1)
        self.assertIn('第一行\\N第二行尾巴', dialogue[0])
        # The watermark is written after the dialogue lines, so a NUL that cut the text of a line would take it along.
        self.assertIn('内容由AI生成', text)

    def test_burn_chain_regularizes_the_rate_after_the_subtitles(self):
        chain = self.render.subtitle_filter(Path('display.ass'))
        burn = chain.index('ass=')
        self.assertGreater(chain.index('fps=60'), burn)
        self.assertGreater(chain.index('setpts=N/(60*TB)'), chain.index('fps=60'))
        self.assertTrue(chain.endswith('scale=1440:2560:flags=lanczos,tpad=stop_mode=clone:stop_duration=0.016666667,fps=60,setpts=N/(60*TB)'))

    def test_ai_mark_is_written_once_in_the_bottom_right_and_nothing_top_right(self):
        text = self.write_ass()
        marks = [line for line in text.splitlines()
                 if line.startswith('Dialogue:') and '内容由AI生成' in line]
        self.assertEqual(len(marks), 1)
        self.assertIn('{\\an3\\pos(1025,1810)}', marks[0])
        x, y = 1025, 1810
        self.assertGreater(x, self.render.DESIGN_WIDTH / 2)
        self.assertGreater(y, self.render.DESIGN_HEIGHT / 2)
        self.assertNotIn('内容纯属虚构', text)
        self.assertNotIn('请勿带入现实', text)
        self.assertNotIn('drawtext', self.render.subtitle_filter(Path('display.ass')))

    def test_animation_ass_keeps_speech_but_has_no_generated_watermark(self):
        with tempfile.TemporaryDirectory() as temporary:
            srt, ass = Path(temporary) / 'a.srt', Path(temporary) / 'a.ass'
            srt.write_text('1\n00:00:00,000 --> 00:00:01,000\n真实台词\n', encoding='utf-8')
            self.render.write_ass(srt, ass, add_watermark=False, width=2560, height=1440)
            text = ass.read_text(encoding='utf-8-sig')
            self.assertIn('真实台词', text)
            self.assertNotIn('Watermark', text)
            self.assertNotIn('内容由AI生成', text)
            self.assertEqual(len([line for line in text.splitlines() if line.startswith('Dialogue:')]), 1)
            self.assertIn('PlayResX: 1920', text)
            self.assertIn('PlayResY: 1080', text)
            self.assertIn(',40,40,79,1', self.style_line(text))
        chain = self.render.subtitle_filter(Path('display.ass'), 2560, 1440, 30)
        self.assertTrue(chain.endswith('scale=2560:1440:flags=lanczos,tpad=stop_mode=clone:stop_duration=0.033333333,fps=30,setpts=N/(30*TB)'))

    def test_decode_probe_counts_decoded_frames_not_the_exit_code(self):
        outcome = type('Outcome', (), {'returncode': 0, 'stderr': '[Parsed_showinfo_0 @ 0x1] n:   0 pts: 0\n'})()
        with patch.object(self.render.subprocess, 'run', return_value=outcome) as run:
            self.assertEqual(self.render.decode_frames_at(Path('out.mp4'), 116.633), 1)
        self.assertIn('-ss', run.call_args.args[0])
        self.assertIn('showinfo', run.call_args.args[0])

    def test_a_delivery_with_no_decodable_tail_is_refused(self):
        with patch.object(self.render, 'decode_frames_at', side_effect=[2, 2, 0]):
            with self.assertRaisesRegex(RuntimeError, 'decoded no frame at 尾'):
                self.render.assert_decodes_throughout(Path('out.mp4'), 116.733332)

    def test_a_delivery_that_decodes_throughout_passes(self):
        with patch.object(self.render, 'decode_frames_at', side_effect=[2, 2, 2]) as probe:
            self.render.assert_decodes_throughout(Path('out.mp4'), 116.733332)
        self.assertEqual([round(call.args[1], 3) for call in probe.call_args_list], [0.05, 58.367, 116.633])


class DraftSubtitleContractTests(unittest.TestCase):
    """`jianying_draft.py` authors the draft style in Jianying UI units."""

    def setUp(self):
        self.draft = load('draft_contract_test', DRAFT / 'scripts/jianying_draft.py')

    def test_authored_values_are_the_ui_units_the_style_spec_states(self):
        self.assertEqual(self.draft.SUBTITLE_FONT_SIZE, 11.0)
        self.assertEqual(self.draft.SUBTITLE_LETTER_SPACING, 0)
        self.assertEqual(self.draft.SUBTITLE_BORDER_UI_WIDTH, 20.0)
        self.assertEqual(self.draft.SUBTITLE_BORDER_COLOR, (0.0, 0.0, 0.0))
        # The draft and the FFmpeg delivery are separate contracts: neither side may
        # borrow the other's numbers.
        self.assertNotEqual(self.draft.SUBTITLE_FONT_SIZE, 40)
        self.assertNotIn('SUBTITLE_OUTLINE', dir(self.draft))

    def test_the_draft_file_values_are_the_ui_values_pyjianyingdraft_writes(self):
        try:
            from pyJianYingDraft.segment import ClipSettings
            from pyJianYingDraft.text_segment import TextBorder, TextSegment, TextStyle
            from pyJianYingDraft.time_util import Timerange
        except ImportError as error:  # pragma: no cover - the library is optional
            self.skipTest(f'pyJianYingDraft is not installed: {error}')
        reference = TextSegment(
            '字幕样式', Timerange(0, 500000),
            style=TextStyle(size=self.draft.SUBTITLE_FONT_SIZE, bold=False,
                            letter_spacing=self.draft.SUBTITLE_LETTER_SPACING,
                            color=(1.0, 1.0, 1.0), align=1, auto_wrapping=True),
            clip_settings=ClipSettings(transform_y=self.draft.SUBTITLE_TRANSFORM_Y),
            border=TextBorder(alpha=1.0, color=self.draft.SUBTITLE_BORDER_COLOR,
                              width=self.draft.SUBTITLE_BORDER_UI_WIDTH),
        )
        material = reference.export_material()
        style = json.loads(material['content'])['styles'][0]
        self.assertEqual(style['size'], 11.0)
        # 20 UI units / 100 * 0.2 = 0.04 in draft_content.json (the float lands on
        # 0.04000000000000001): the unit the checked-in drafts carry, and the same
        # parameter as the style spec's "20".
        self.assertAlmostEqual(style['strokes'][0]['width'], 0.04, places=6)
        self.assertEqual(style['strokes'][0]['content']['solid']['color'], [0.0, 0.0, 0.0])
        self.assertEqual(material['letter_spacing'], 0.0)
        self.assertEqual(material['line_spacing'], 0.02)
        # No font field means the draft renders in Jianying's own default font.
        self.assertNotIn('font', style)

    def test_the_draft_adds_one_editable_ai_notice_independently_of_subtitle_style(self):
        import pyJianYingDraft as draft
        script = draft.ScriptFile(2560, 1440, 60, False)
        self.draft.append_draft_watermark(script, 6_000_000, {'width': 2560, 'height': 1440})
        content = json.loads(script.dumps())
        tracks = [track for track in content['tracks'] if track['type'] == 'text']
        self.assertEqual(len(tracks), 1)
        self.assertEqual(tracks[0]['name'], 'AI内容标识')
        segment = tracks[0]['segments'][0]
        self.assertEqual(segment['target_timerange'], {'start': 0, 'duration': 6_000_000})
        material = content['materials']['texts'][0]
        inner = json.loads(material['content'])
        self.assertEqual(inner['text'], '内容由AI生成')
        self.assertFalse(inner['styles'][0].get('strokes'))
        self.assertNotEqual(inner['styles'][0]['size'], self.draft.SUBTITLE_FONT_SIZE)


class BothConsumersTests(unittest.TestCase):
    """The two subtitle styles are separate contracts; neither may borrow the other."""

    def test_product_ass_breaks_match_in_editable_draft_and_burned_display(self):
        draft = load('draft_ass_break_test', DRAFT / 'scripts/jianying_draft.py')
        render = load('render_ass_break_test', RENDER / 'scripts/render_episode.py')
        source = ('1\n00:00:00,123 --> 00:00:00,789\n'
                  + r'价格99.9%\N“好，好！”\n好'
                  + '\n再好\n')
        with tempfile.TemporaryDirectory() as directory:
            srt, ass, output = (Path(directory) / name for name in ('in.srt', 'out.ass', 'out.srt'))
            srt.write_text(source, encoding='utf-8')
            with patch.dict('os.environ', {'MUSE_FORCE_SUBTITLE_VISUAL': '1',
                                          'MUSE_NORMALIZE_SUBTITLE_TEXT': '1'}):
                cues = draft.normalize_srt(srt, output)
                render.write_ass(srt, ass, add_watermark=False)
            expected = '价格99.9% 好 好 好 再好'
            self.assertEqual(cues, [{'start_us': 123_000, 'end_us': 789_000, 'text': expected}])
            self.assertEqual(srt.read_text(encoding='utf-8'), source)
            self.assertEqual(draft.parse_srt_cues(output), cues)
            display = ass.read_text(encoding='utf-8-sig')
            self.assertIn(expected, display)
            self.assertNotIn(r'\N', display)
            self.assertNotIn(r'\n', display)

    def test_product_cues_remove_only_display_punctuation_and_preserve_source_and_clocks(self):
        draft = load('draft_punctuation_test', DRAFT / 'scripts/jianying_draft.py')
        render = load('render_punctuation_test', RENDER / 'scripts/render_episode.py')
        source = ('1\n00:00:00,100 --> 00:00:00,400\n？！\n\n'
                  '2\n00:00:00,500 --> 00:00:01,000\n[他说] “don\'t” 99.99% 1,234 12:30 2026/10/30 A-B！\n')
        with tempfile.TemporaryDirectory() as directory:
            srt, ass, output = (Path(directory) / name for name in ('in.srt', 'out.ass', 'out.srt'))
            srt.write_text(source, encoding='utf-8')
            notes = []
            stderr = io.StringIO()
            with patch.dict('os.environ', {'MUSE_FORCE_SUBTITLE_VISUAL': '1',
                                          'MUSE_NORMALIZE_SUBTITLE_TEXT': '1'}), contextlib.redirect_stderr(stderr):
                cues = draft.normalize_srt(srt, output, on_warning=notes.append)
                render.write_ass(srt, ass, add_watermark=False)
            expected = "他说 don't 99.99% 1,234 12:30 2026/10/30 A-B"
            self.assertEqual(cues, [{'start_us': 500_000, 'end_us': 1_000_000, 'text': expected}])
            self.assertEqual(srt.read_text(encoding='utf-8'), source)
            self.assertEqual(len(notes), 1)
            self.assertIn('100000–400000', notes[0])
            self.assertIn('核听', notes[0])
            self.assertIn('00:00:00.100–00:00:00.400', stderr.getvalue())
            text = ass.read_text(encoding='utf-8-sig')
            self.assertEqual(len([line for line in text.splitlines() if line.startswith('Dialogue:')]), 1)
            self.assertIn(expected, text)
            self.assertIn(expected, output.read_text(encoding='utf-8'))

    def test_all_product_cues_removed_is_reported_not_invented(self):
        draft = load('draft_empty_punctuation_test', DRAFT / 'scripts/jianying_draft.py')
        render = load('render_empty_punctuation_test', RENDER / 'scripts/render_episode.py')
        with tempfile.TemporaryDirectory() as directory:
            srt, ass, output = (Path(directory) / name for name in ('in.srt', 'out.ass', 'out.srt'))
            source = '1\n00:00:00,100 --> 00:00:00,400\n？！\n'
            srt.write_text(source, encoding='utf-8')
            notes = []
            with patch.dict('os.environ', {'MUSE_FORCE_SUBTITLE_VISUAL': '1',
                                          'MUSE_NORMALIZE_SUBTITLE_TEXT': '1'}):
                cues = draft.normalize_srt(srt, output, on_warning=notes.append)
                render.write_ass(srt, ass, add_watermark=False)
            self.assertEqual(cues, [])
            self.assertEqual(output.read_text(encoding='utf-8'), '')
            self.assertNotIn('Dialogue:', ass.read_text(encoding='utf-8-sig'))
            self.assertEqual(srt.read_text(encoding='utf-8'), source)
            self.assertIn('核听', notes[0])

    def test_draft_and_burn_styles_share_no_value(self):
        draft = load('draft_cross_test', DRAFT / 'scripts/jianying_draft.py')
        render = load('render_cross_test', RENDER / 'scripts/render_episode.py')
        temporary = tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.addCleanup(temporary.cleanup)
        srt, ass = Path(temporary.name) / 'a.srt', Path(temporary.name) / 'a.ass'
        srt.write_text('1\n00:00:00,000 --> 00:00:01,000\n简体字幕\n', encoding='utf-8')
        render.write_ass(srt, ass)
        burned = next(line for line in ass.read_text(encoding='utf-8-sig').splitlines()
                      if line.startswith('Style: Default,'))
        fields = burned.split(',')
        # Burned subtitle: size 40 with the derived outline. Draft subtitle: size 11 in
        # Jianying UI units with its own outline parameter. Changing one side's numbers
        # must not move the other's.
        self.assertEqual(fields[2], '40')
        self.assertNotEqual(fields[2], str(int(draft.SUBTITLE_FONT_SIZE)))
        self.assertEqual(fields[16], str(render.ass_outline()))
        self.assertNotEqual(int(fields[16]), int(draft.SUBTITLE_BORDER_UI_WIDTH))
        self.assertEqual(fields[13], '-2')
        self.assertNotEqual(int(fields[13]), draft.SUBTITLE_LETTER_SPACING)


if __name__ == '__main__':
    unittest.main()
