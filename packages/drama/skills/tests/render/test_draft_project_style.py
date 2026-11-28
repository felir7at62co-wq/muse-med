"""Project draft styles and independent ending audio in saved Jianying candidates."""
import importlib.util
from copy import deepcopy
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


SCRIPTS = Path(__file__).resolve().parents[2] / 'skills/tweet-drama-draft-build/scripts'
NO_WINDOW = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
LEGACY_STYLE = {
    'watermark': {'font_size_ui': 7},
    'subtitle': {'font_family': None, 'font_size_ui': 11,
                 'border_width_ui': 20, 'transform_y': -0.465625},
}
PROJECT_STYLE = {
    'watermark': {'font_size_ui': 7},
    'subtitle': {'font_family': '山海经', 'font_size_ui': 11,
                 'border_width_ui': 20, 'transform_y': -0.4},
}
VISUAL_STYLE = {
    'schema_version': 1, 'reference_width': 1280, 'reference_height': 720,
    'font_size_px': 40, 'outline_px': 2, 'center_y_ratio': 0.75,
    'max_width_ratio': 0.8,
}
PRODUCT_FONT = 'Zhuque Fangsong (technical preview)'
PORTRAIT_VISUAL = {'schema_version': 1, 'reference_width': 480, 'reference_height': 854, 'font_size_px': 46,
                   'outline_px': 1.25, 'center_y_ratio': 0.736747073, 'max_width_ratio': 0.9}
LANDSCAPE_VISUAL = {'schema_version': 1, 'reference_width': 854, 'reference_height': 480, 'font_size_px': 23,
                    'outline_px': 0.625, 'center_y_ratio': 0.86, 'max_width_ratio': 0.9}


def load_module(name, filename):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / filename)
    module = importlib.util.module_from_spec(spec)
    with patch.object(sys, 'path', [*sys.path]):
        spec.loader.exec_module(module)
    return module


class DraftStyleResolutionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.inputs = load_module('project_draft_style_inputs', 'draft_inputs.py')

    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='draft-style-inputs-')
        self.addCleanup(temporary.cleanup)
        self.project = Path(temporary.name)
        (self.project / 'project_config.json').write_text(json.dumps({
            'project_bible': {'delivery': {'draft_style': PROJECT_STYLE}},
        }, ensure_ascii=False), encoding='utf-8')

    def test_project_supplies_style_when_timeline_has_no_style_snapshot(self):
        self.assertEqual(self.inputs.draft_style({'delivery': {}}, self.project), PROJECT_STYLE)

    def test_unconfigured_watermark_defaults_to_seven(self):
        self.assertEqual(self.inputs.draft_style({})['watermark'], {'font_size_ui': 7})

    def test_subtitle_only_snapshot_inherits_project_watermark(self):
        (self.project / 'project_config.json').write_text(json.dumps({
            'project_bible': {'delivery': {'draft_style': {**PROJECT_STYLE,
                'watermark': {'font_size_ui': 8}}}}}), encoding='utf-8')
        timeline = {'delivery': {'draft_style': {'subtitle': {'font_size_ui': 13}}}}
        resolved = self.inputs.draft_style(timeline, self.project)
        self.assertEqual(resolved['watermark'], {'font_size_ui': 8})
        self.assertEqual(resolved['subtitle']['font_size_ui'], 13)
        self.assertIsNone(resolved['subtitle']['font_family'])

    def test_watermark_child_reset_keeps_default_without_inheriting_project_fields(self):
        timeline = {'delivery': {'draft_style': {'watermark': {}}}}
        resolved = self.inputs.draft_style(timeline, self.project)
        self.assertEqual(resolved['watermark'], {'font_size_ui': 7})
        self.assertIsNone(resolved['subtitle']['font_family'])

    def test_subtitle_only_snapshot_inherits_default_project_watermark(self):
        timeline = {'delivery': {'draft_style': {'subtitle': {'font_size_ui': 13}}}}
        resolved = self.inputs.draft_style(timeline, self.project)
        self.assertEqual(resolved['watermark'], {'font_size_ui': 7})
        self.assertEqual(resolved['subtitle']['font_size_ui'], 13)
        self.assertIsNone(resolved['subtitle']['font_family'])

    def test_explicit_custom_watermark_sizes_are_retained(self):
        for size in (6, 8):
            with self.subTest(size=size):
                timeline = {'delivery': {'draft_style': {'watermark': {'font_size_ui': size}}}}
                self.assertEqual(self.inputs.draft_style(timeline, self.project)['watermark'],
                                 {'font_size_ui': size})

    def test_partial_snapshot_uses_legacy_defaults_instead_of_project_fields(self):
        expected = {**LEGACY_STYLE, 'watermark': {'font_size_ui': 8}}
        timeline = {'delivery': {'draft_style': {'watermark': {'font_size_ui': 8}}}}
        self.assertEqual(self.inputs.draft_style(timeline, self.project), expected)

    def test_empty_snapshot_resets_defaults_despite_project_style(self):
        timeline = {'delivery': {'draft_style': {}}}
        self.assertEqual(self.inputs.draft_style(timeline, self.project), LEGACY_STYLE)

    def test_missing_project_style_uses_default_editor_values(self):
        (self.project / 'project_config.json').write_text('{}', encoding='utf-8')
        self.assertEqual(self.inputs.draft_style({}, self.project), LEGACY_STYLE)

    def test_product_policy_replaces_old_subtitle_style_but_preserves_watermark_and_audio(self):
        visual = {**VISUAL_STYLE, 'center_y_ratio': 0.736747073, 'max_width_ratio': 0.9,
                  'font_family': 'Zhuque Fangsong (technical preview)'}
        timeline = {'delivery': {'draft_style': {
            'watermark': {'font_size_ui': 8},
            'subtitle': {'font_family': 'old-font', 'font_size_ui': 40,
                         'border_width_ui': 1, 'transform_y': 0}},
            'subtitle_visual': {}, 'audio': {'master_gain': 0.8, 'bgm_gain': 0.35}}}
        original = deepcopy(timeline)
        with patch.dict('os.environ', {'MUSE_FORCE_SUBTITLE_VISUAL': '1',
                                      'MUSE_DEFAULT_SUBTITLE_VISUAL': json.dumps(visual)}):
            self.assertEqual(self.inputs.subtitle_visual(timeline, self.project), visual)
            style = self.inputs.draft_style(timeline, self.project)
            self.assertEqual(style['watermark'], {'font_size_ui': 8})
            self.assertEqual(style['subtitle']['font_family'], visual['font_family'])
            self.assertEqual(style['subtitle']['font_size_ui'], 11)
            self.assertEqual(style['subtitle']['border_width_ui'], 20)
            self.assertAlmostEqual(style['subtitle']['transform_y'], 1 - 2 * visual['center_y_ratio'])
            self.assertFalse(style['subtitle']['auto_wrapping'])
            self.assertEqual(style['subtitle']['max_line_width'], 0.9)
            self.assertEqual(self.inputs.audio_gains(timeline, self.project),
                             {'master_gain': 0.8, 'bgm_gain': 0.35})
        self.assertEqual(timeline, original)
        self.assertEqual(self.inputs.draft_style(timeline, self.project)['subtitle']['font_size_ui'], 40)

    def test_product_landscape_visual_halves_the_editor_size_at_86_percent(self):
        timeline = {'delivery': {'width': 1920, 'height': 1080, 'draft_style': {
            'watermark': {'font_size_ui': 8}, 'subtitle': {'font_size_ui': 13, 'transform_y': 0.2}}}}
        product = {'MUSE_FORCE_SUBTITLE_VISUAL': '1', 'MUSE_DEFAULT_SUBTITLE_VISUAL': json.dumps(PORTRAIT_VISUAL),
                   'MUSE_SUBTITLE_FONT_FAMILY': PRODUCT_FONT}
        with patch.dict('os.environ', product):
            self.assertEqual(self.inputs.product_orientation(1080, 1920), 'portrait')
            self.assertIsNone(self.inputs.product_orientation(1920, 1080))
            with patch.dict('os.environ', {'MUSE_LANDSCAPE_SUBTITLE_VISUAL': json.dumps(LANDSCAPE_VISUAL)}):
                self.assertEqual(self.inputs.product_orientation(1920, 1080), 'landscape')
                self.assertIsNone(self.inputs.product_orientation(1080, 1080))
                self.assertEqual(self.inputs.subtitle_visual(timeline, self.project, orientation='landscape'),
                                 {**LANDSCAPE_VISUAL, 'font_family': PRODUCT_FONT})
                landscape = self.inputs.draft_style(timeline, self.project, enforce_product=True, orientation='landscape')
                portrait = self.inputs.draft_style(timeline, self.project, enforce_product=True)
        self.assertEqual(landscape['watermark'], {'font_size_ui': 8})
        subtitle = landscape['subtitle']
        self.assertEqual((subtitle['font_family'], subtitle['font_size_ui'], subtitle['border_width_ui']), (PRODUCT_FONT, 5.5, 20))
        self.assertEqual(subtitle['font_size_ui'] * 2, portrait['subtitle']['font_size_ui'])
        self.assertAlmostEqual((1 - subtitle['transform_y']) / 2, 0.86)
        self.assertEqual((subtitle['auto_wrapping'], subtitle['max_line_width']), (False, 0.9))
        with patch.dict('os.environ', {**product, 'MUSE_LANDSCAPE_SUBTITLE_VISUAL': ''}):
            self.assertIsNone(self.inputs.product_orientation(1920, 1080))
        with patch.dict('os.environ', {'MUSE_LANDSCAPE_SUBTITLE_VISUAL': json.dumps(LANDSCAPE_VISUAL)}):
            self.assertIsNone(self.inputs.product_orientation(1920, 1080))

    def test_landscape_render_policy_uses_its_product_visual_only_when_configured(self):
        spec = importlib.util.spec_from_file_location('landscape_delivery_policy', Path(__file__).resolve().parents[2]
                                                      / 'skills/tweet-drama-background-render/scripts/delivery_policy.py')
        policy = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(policy)
        saved = {'font_size_px': 40, 'margin_bottom_px': 79}
        timeline = {'delivery': {'visual_medium': 'photorealistic', 'width': 1920, 'height': 1080, 'fps': 30,
                                 'subtitle': saved}}
        product = {'MUSE_FORCE_SUBTITLE_VISUAL': '1', 'MUSE_DEFAULT_SUBTITLE_VISUAL': json.dumps(PORTRAIT_VISUAL)}
        with patch.dict('os.environ', product):
            legacy = policy.resolve_delivery(timeline)
            with patch.dict('os.environ', {'MUSE_LANDSCAPE_SUBTITLE_VISUAL': json.dumps(LANDSCAPE_VISUAL)}):
                landscape = policy.resolve_delivery(timeline)
                portrait = policy.resolve_delivery({'delivery': {**timeline['delivery'], 'width': 1080, 'height': 1920}})
                square = policy.resolve_delivery({'delivery': {**timeline['delivery'], 'width': 1080, 'height': 1080}})
        self.assertEqual(legacy['subtitle'], saved)
        self.assertNotIn('subtitle_visual', legacy)
        self.assertEqual(landscape['subtitle_visual'], LANDSCAPE_VISUAL)
        self.assertNotIn('subtitle', landscape)
        self.assertEqual(portrait['subtitle_visual'], PORTRAIT_VISUAL)
        self.assertEqual(square['subtitle'], saved)
        # Same physical scale: half the portrait glyph on the same 1080 short side.
        landscape_px = LANDSCAPE_VISUAL['font_size_px'] * 1080 / LANDSCAPE_VISUAL['reference_height']
        portrait_px = PORTRAIT_VISUAL['font_size_px'] * 1920 / PORTRAIT_VISUAL['reference_height']
        self.assertAlmostEqual(landscape_px / portrait_px, 0.5, places=3)

    def test_forced_subtitle_policy_retains_inherited_watermark_and_explicit_resets(self):
        config = {'project_bible': {'delivery': {'draft_style': {
            'watermark': {'font_size_ui': 8}, 'subtitle': {'font_size_ui': 90}}}}}
        config_path = self.project / 'project_config.json'
        config_path.write_text(json.dumps(config), encoding='utf-8')
        original_config = config_path.read_bytes()
        visual = {**VISUAL_STYLE, 'reference_width': 480, 'reference_height': 854,
                  'font_size_px': 46, 'outline_px': 1.25, 'center_y_ratio': 0.736747073,
                  'max_width_ratio': 0.9}
        cases = ((None, 8), ({'subtitle': {'font_size_ui': 33}}, 8), ({}, 7),
                 ({'watermark': {}}, 7), ({'watermark': {'font_size_ui': 6}}, 6),
                 ({'watermark': {'font_size_ui': 8}}, 8))
        with patch.dict('os.environ', {'MUSE_FORCE_SUBTITLE_VISUAL': '1',
                                      'MUSE_DEFAULT_SUBTITLE_VISUAL': json.dumps(visual)}, clear=True):
            self.assertEqual(self.inputs.draft_style({}, enforce_product=True)['watermark'],
                             {'font_size_ui': 7})
            for snapshot, expected in cases:
                timeline = {'delivery': {} if snapshot is None else {'draft_style': snapshot}}
                before = deepcopy(timeline)
                with self.subTest(snapshot=snapshot):
                    selected = self.inputs.draft_style(timeline, self.project, enforce_product=True)
                    self.assertEqual(selected['watermark'], {'font_size_ui': expected})
                    self.assertEqual(selected['subtitle']['font_size_ui'], 11)
                    self.assertEqual(selected['subtitle']['border_width_ui'], 20)
                    self.assertEqual(selected['subtitle']['max_line_width'], 0.9)
                    self.assertAlmostEqual(selected['subtitle']['transform_y'], 1 - 2 * visual['center_y_ratio'])
                    self.assertEqual(timeline, before)
        self.assertEqual(config_path.read_bytes(), original_config)

    def test_forced_policy_requires_a_valid_product_visual(self):
        with patch.dict('os.environ', {'MUSE_FORCE_SUBTITLE_VISUAL': '1'}, clear=True):
            with self.assertRaisesRegex(ValueError, 'missing'):
                self.inputs.draft_style({}, self.project)
        with patch.dict('os.environ', {'MUSE_FORCE_SUBTITLE_VISUAL': '1',
                                      'MUSE_DEFAULT_SUBTITLE_VISUAL': '{}'}, clear=True):
            with self.assertRaisesRegex(ValueError, 'complete'):
                self.inputs.draft_style({}, self.project)

    def test_product_font_inherits_runtime_family_and_visual_family_takes_precedence(self):
        with patch.dict('os.environ', {'MUSE_FORCE_SUBTITLE_VISUAL': '1',
                                      'MUSE_DEFAULT_SUBTITLE_VISUAL': json.dumps(VISUAL_STYLE),
                                      'MUSE_SUBTITLE_FONT_FAMILY': 'Zhuque Fangsong (technical preview)'}, clear=True):
            self.assertEqual(self.inputs.draft_style({}, self.project)['subtitle']['font_family'],
                             'Zhuque Fangsong (technical preview)')
            explicit = {**VISUAL_STYLE, 'font_family': 'Configured face'}
            with patch.dict('os.environ', {'MUSE_DEFAULT_SUBTITLE_VISUAL': json.dumps(explicit)}):
                self.assertEqual(self.inputs.draft_style({}, self.project)['subtitle']['font_family'],
                                 'Configured face')

    def test_product_missing_font_is_not_treated_as_verified_system_default(self):
        with patch.dict('os.environ', {}, clear=True):
            choice = self.inputs.subtitle_font_request(None, 'backend', required=True)
        self.assertEqual(choice['status'], 'missingIdentity')
        self.assertFalse(choice['delivery_ready'])
        self.assertIsNone(choice['resolved'])

    def test_forced_policy_ignores_invalid_old_subtitle_but_validates_watermark(self):
        old = {'delivery': {'draft_style': {'subtitle': {'font_size_ui': -1},
                                            'watermark': {'font_size_ui': 7}},
                            'subtitle_visual': {'schema_version': 999}}}
        with patch.dict('os.environ', {'MUSE_FORCE_SUBTITLE_VISUAL': '1',
                                      'MUSE_DEFAULT_SUBTITLE_VISUAL': json.dumps(VISUAL_STYLE)}):
            style = self.inputs.draft_style(old, self.project)
            self.assertEqual(style['subtitle']['font_size_ui'], 11)
            self.assertEqual(style['watermark']['font_size_ui'], 7)
            old['delivery']['draft_style']['watermark']['font_size_ui'] = -1
            with self.assertRaisesRegex(ValueError, 'font_size_ui'):
                self.inputs.draft_style(old, self.project)
    def test_common_center_only_replaces_the_default_editor_position(self):
        self.assertEqual(self.inputs.draft_style({}, self.project, center_y_ratio=0.75), PROJECT_STYLE)
        for snapshot in ({}, {'subtitle': {'font_size_ui': 13.2}},
                         {'watermark': {'font_size_ui': 8}}):
            with self.subTest(snapshot=snapshot):
                timeline = {'delivery': {'draft_style': snapshot}}
                resolved = self.inputs.draft_style(timeline, self.project, center_y_ratio=0.75)
                self.assertEqual(resolved['subtitle']['transform_y'], -0.5)
        saved = {'subtitle': {'font_size_ui': 13, 'transform_y': 0}}
        resolved = self.inputs.draft_style({'delivery': {'draft_style': saved}}, self.project,
                                         center_y_ratio=0.75)
        self.assertEqual(resolved['subtitle']['transform_y'], 0)
        self.assertEqual(resolved['subtitle']['font_size_ui'], 13)

    def test_invalid_numeric_style_fields_are_rejected(self):
        cases = (
            ('watermark', 'font_size_ui', (0, -1, 101, True, '7', float('inf'), float('nan'))),
            ('subtitle', 'font_size_ui', (0, -1, 101, False, '11', float('-inf'), float('nan'))),
            ('subtitle', 'border_width_ui', (-1, 101, True, '20', float('inf'), float('nan'))),
            ('subtitle', 'transform_y', (-1.1, 1.1, False, '-0.4', float('inf'), float('nan'))),
        )
        for kind, field, values in cases:
            for value in values:
                with self.subTest(kind=kind, field=field, value=value):
                    timeline = {'delivery': {'draft_style': {kind: {field: value}}}}
                    with self.assertRaisesRegex(ValueError, field):
                        self.inputs.draft_style(timeline, self.project)

    def test_blank_overlong_and_control_character_font_names_are_rejected(self):
        for name in ('', '   ', '字' * 129, '字体\n名称', '字体\x00名称',
                     '字体\x7f名称', '字体\u0085名称', None, True):
            with self.subTest(name=name):
                timeline = {'delivery': {'draft_style': {'subtitle': {'font_family': name}}}}
                with self.assertRaisesRegex(ValueError, 'font_family'):
                    self.inputs.draft_style(timeline, self.project)

    def test_font_name_limit_applies_after_trimming_surrounding_spaces(self):
        name = '字' * 128
        timeline = {'delivery': {'draft_style': {
            'subtitle': {'font_family': ' ' * 200 + name + ' ' * 200},
        }}}
        self.assertEqual(self.inputs.draft_style(timeline, self.project)['subtitle']['font_family'], name)


class SubtitleVisualResolutionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.inputs = load_module('project_subtitle_visual_inputs', 'draft_inputs.py')

    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='subtitle-visual-inputs-')
        self.addCleanup(temporary.cleanup)
        self.project = Path(temporary.name)
        (self.project / 'project_config.json').write_text(json.dumps({
            'project_bible': {'delivery': {'subtitle_visual': VISUAL_STYLE}},
        }), encoding='utf-8')

    def test_missing_visual_snapshot_inherits_the_whole_project_section(self):
        self.assertEqual(self.inputs.subtitle_visual({'delivery': {}}, self.project), VISUAL_STYLE)
        self.assertIsNone(self.inputs.subtitle_visual({}))

    def test_saved_visual_section_wins_and_empty_section_disables_the_project_mapping(self):
        saved = {**VISUAL_STYLE, 'font_size_px': 48}
        self.assertEqual(self.inputs.subtitle_visual({'delivery': {'subtitle_visual': saved}},
                                                     self.project), saved)
        self.assertIsNone(self.inputs.subtitle_visual({'delivery': {'subtitle_visual': {}}}, self.project))
        with self.assertRaisesRegex(ValueError, 'reference_width'):
            self.inputs.subtitle_visual({'delivery': {'subtitle_visual': {'schema_version': 1}}}, self.project)

    def test_visual_fields_require_finite_numbers_and_exact_supported_version(self):
        cases = {
            'schema_version': (True, 0, 2, '1'),
            'reference_width': (True, 0, -1, 16384.1, '1280', float('inf'), float('nan')),
            'reference_height': (0, -1, 16384.1, float('inf')),
            'font_size_px': (False, 0, -1, 16384.1, float('nan')),
            'outline_px': (True, -1, 100.1, float('inf')),
            'center_y_ratio': (-0.01, 1.01, False, float('nan')),
            'max_width_ratio': (0, -0.01, 1.01, True, float('inf')),
        }
        for field, values in cases.items():
            for value in values:
                with self.subTest(field=field, value=value):
                    saved = {**VISUAL_STYLE, field: value}
                    with self.assertRaisesRegex(ValueError, field):
                        self.inputs.subtitle_visual({'delivery': {'subtitle_visual': saved}})
        for section in (None, [], 'visual'):
            with self.subTest(section=section):
                with self.assertRaisesRegex(ValueError, 'subtitle_visual'):
                    self.inputs.subtitle_visual({'delivery': {'subtitle_visual': section}})

    def test_visual_font_is_trimmed_and_cannot_inject_ass_fields(self):
        saved = {**VISUAL_STYLE, 'font_family': ' Noto Sans CJK SC '}
        self.assertEqual(self.inputs.subtitle_visual({'delivery': {'subtitle_visual': saved}})['font_family'],
                         'Noto Sans CJK SC')
        for name in ('', '字' * 129, 'font,name', 'font\nname', 'font\u0085name', None, True):
            with self.subTest(name=name):
                with self.assertRaisesRegex(ValueError, 'font_family'):
                    self.inputs.subtitle_visual({'delivery': {'subtitle_visual': {
                        **VISUAL_STYLE, 'font_family': name,
                    }}})

    def test_adapter_keeps_resolved_editor_typography_and_position(self):
        original = deepcopy(PROJECT_STYLE['subtitle'])
        mapped = self.inputs.draft_subtitle_visual(VISUAL_STYLE, original)
        self.assertEqual(mapped['subtitle'], {
            'font_family': '山海经', 'font_size_ui': 11, 'border_width_ui': 20,
            'transform_y': -0.4, 'auto_wrapping': False, 'max_line_width': 0.8,
        })
        self.assertEqual(original, PROJECT_STYLE['subtitle'])
        self.assertEqual(mapped['adapter']['typography_source'], 'delivery.draft_style.subtitle')
        self.assertEqual(mapped['adapter']['nominal_reference_font_size_px'], 40)
        self.assertEqual(mapped['adapter']['nominal_reference_outline_px'], 2)
        self.assertEqual(mapped['adapter']['status'], 'needs_preview')
        self.assertFalse(mapped['adapter']['gui_verified'])
        self.assertFalse(mapped['adapter']['pixel_equivalence_verified'])
        self.assertFalse(mapped['adapter']['line_width_is_fit_guarantee'])
        for center, position in ((0, 1), (0.5, 0), (1, -1)):
            with self.subTest(center=center):
                result = self.inputs.draft_subtitle_visual({**VISUAL_STYLE, 'center_y_ratio': center},
                                                          {key: value for key, value in LEGACY_STYLE['subtitle'].items()
                                                           if key != 'transform_y'})
                self.assertEqual(result['subtitle']['transform_y'], position)

    def test_visual_reference_typography_accepts_exact_upper_limits(self):
        saved = {**VISUAL_STYLE, 'reference_width': 16384, 'reference_height': 16384,
                 'font_size_px': 16384, 'outline_px': 100}
        self.assertEqual(self.inputs.subtitle_visual({'delivery': {'subtitle_visual': saved}}), saved)

    def test_visual_zero_outline_and_inclusive_center_width_endpoints_are_preserved(self):
        saved = {**VISUAL_STYLE, 'outline_px': 0, 'center_y_ratio': 1, 'max_width_ratio': 1}
        self.assertEqual(self.inputs.subtitle_visual({'delivery': {'subtitle_visual': saved}}), saved)

    def test_adapter_does_not_convert_reference_pixels_or_replace_the_editor_font(self):
        for width, height in ((480, 854), (720, 1280), (1440, 2560)):
            with self.subTest(width=width, height=height):
                visual = {**VISUAL_STYLE, 'reference_width': width, 'reference_height': height,
                          'font_size_px': 100, 'outline_px': 10, 'font_family': 'Reference font'}
                mapped = self.inputs.draft_subtitle_visual(visual, PROJECT_STYLE['subtitle'])
                self.assertEqual(mapped['subtitle']['font_size_ui'], 11)
                self.assertEqual(mapped['subtitle']['border_width_ui'], 20)
                self.assertEqual(mapped['subtitle']['font_family'], '山海经')
                self.assertEqual(mapped['adapter']['reference_font_family'], 'Reference font')


class DraftProjectStyleGenerationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        try:
            import pyJianYingDraft  # noqa: F401 - the generator imports the real library
        except ImportError as error:  # pragma: no cover - documented optional dependency
            raise unittest.SkipTest(f'pyJianYingDraft is not installed: {error}')
        for binary in ('ffmpeg', 'ffprobe'):
            if shutil.which(binary) is None:  # pragma: no cover - documented media dependency
                raise unittest.SkipTest(f'{binary} is not on PATH')
        cls.generator = load_module('project_style_draft_generator', 'jianying_draft.py')
        temporary = tempfile.TemporaryDirectory(prefix='draft-style-media-')
        cls.addClassCleanup(temporary.cleanup)
        cls.media = Path(temporary.name)
        cls.run_media('ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i',
                      'sine=frequency=440:duration=4', '-ar', '48000', '-ac', '2',
                      str(cls.media / 'dialogue.wav'))
        cls.run_media('ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i',
                      'testsrc=size=160x120:rate=24:duration=2', '-pix_fmt', 'yuv420p',
                      str(cls.media / 'body.mp4'))
        cls.run_media('ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i',
                      'color=c=black:size=160x120:rate=24:duration=2', '-f', 'lavfi', '-i',
                      'sine=frequency=880:duration=2', '-map', '0:v:0', '-map', '1:a:0',
                      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', '2',
                      str(cls.media / 'ending-with-aac.mp4'))
        ending_audio = SCRIPTS.parents[1] / 'tweet-drama-background-render/assets/ending_audio.mp3'
        shutil.copy2(ending_audio, cls.media / 'ending-audio.mp3')
        probe = json.loads(cls.run_media('ffprobe', '-v', 'error', '-select_streams', 'a:0',
                                        '-show_entries', 'stream=codec_name', '-of', 'json',
                                        str(cls.media / 'ending-with-aac.mp4')))
        if probe['streams'] != [{'codec_name': 'aac'}]:
            raise AssertionError('The ending-effect fixture must contain a real AAC stream')

    @staticmethod
    def run_media(*command):
        result = subprocess.run(command, capture_output=True, text=True, check=False,
                                timeout=30, creationflags=NO_WINDOW)
        if result.returncode != 0:
            raise AssertionError(f'Media fixture command exited {result.returncode}: {result.stderr}')
        return result.stdout

    def make_candidate(self, style=None, medium='photorealistic', snapshot=None,
                       has_snapshot=False, ending_assets=False, geometry=None, visual=None,
                       snapshot_visual=None, has_visual_snapshot=False, expected_ready=True):
        temporary = tempfile.TemporaryDirectory(prefix='draft-project-style-')
        self.addCleanup(temporary.cleanup)
        project = Path(temporary.name).resolve()
        delivery = {'visual_medium': medium, 'width': 2560, 'height': 1440, 'fps': 30}
        delivery.update(geometry or {})
        project_delivery = {} if style is None else {'draft_style': style}
        if visual is not None:
            project_delivery['subtitle_visual'] = visual
        (project / 'project_config.json').write_text(json.dumps({
            'project_bible': {'visual_medium': medium, 'delivery': project_delivery},
        }, ensure_ascii=False), encoding='utf-8')
        materials = project / 'materials'
        for directory in ('01_audio', '02_media/03', '03_subtitle', '05_timeline'):
            (materials / directory).mkdir(parents=True)
        shutil.copy2(self.media / 'dialogue.wav', materials / '01_audio/03.wav')
        for shot in (1, 2):
            shutil.copy2(self.media / 'body.mp4', materials / f'02_media/03/p{shot}.mp4')
        (materials / '03_subtitle/03.srt').write_text(
            '1\n00:00:00,000 --> 00:00:02,000\n我们去看山\n\n'
            '2\n00:00:02,000 --> 00:00:04,000\n一起走吧\n', encoding='utf-8')
        if has_snapshot:
            delivery['draft_style'] = snapshot
        if has_visual_snapshot:
            delivery['subtitle_visual'] = snapshot_visual
        timeline = {'delivery': delivery, 'clips': [
            {'shot': 1, 'start_us': 0, 'duration_us': 2_000_000},
            {'shot': 2, 'start_us': 2_000_000, 'duration_us': 2_000_000},
        ]}
        (materials / '05_timeline/03.timeline.json').write_text(
            json.dumps(timeline, ensure_ascii=False), encoding='utf-8')
        if ending_assets:
            ending = materials / '06_ending'
            ending.mkdir()
            shutil.copy2(self.media / 'ending-with-aac.mp4', ending / 'ending_effect.mp4')
            shutil.copy2(self.media / 'ending-audio.mp3', ending / 'ending_audio.mp3')
        editor = project / 'editor'
        editor.mkdir()
        with patch.object(sys, 'path', [*sys.path]):
            result = self.generator.generate_draft(str(editor), str(materials),
                                                    name_prefix='样式候选-', project=str(project))
        self.assertEqual(result['success'], expected_ready, result)
        self.assertEqual(result['drafts_created'], int(expected_ready), result)
        self.assertTrue(result['drafts'][0]['saved'], result)
        draft_path = Path(result['drafts'][0]['path'])
        content = json.loads((draft_path / 'draft_content.json').read_text(encoding='utf-8'))
        review = json.loads((draft_path / 'muse-review.json').read_text(encoding='utf-8'))
        timeline_path = materials / '05_timeline/03.timeline.json'
        clips = self.generator.load_edit_timeline(timeline_path)
        self.verification = {
            'clips': clips, 'audio_duration_us': 4_000_000,
            'normalized_cues': self.generator.normalize_srt(materials / '03_subtitle/03.srt'),
            'ending': self.generator.draft_ending_plan(timeline_path, clips, project),
        }
        return content, result, review

    @staticmethod
    def text_rows(content, watermark=False):
        materials = {item['id']: item for item in content['materials']['texts']}
        return [(segment, materials[segment['material_id']],
                 json.loads(materials[segment['material_id']]['content']))
                for track in content['tracks'] if track['type'] == 'text'
                and (track.get('name') == 'AI内容标识') == watermark
                for segment in track['segments']]

    def assert_subtitle_style(self, content, size=11, transform_y=-0.465625, stroke_width=0.04):
        rows = self.text_rows(content)
        self.assertEqual(len(rows), 2)
        for segment, material, text in rows:
            style = text['styles'][0]
            self.assertEqual(style['size'], size)
            self.assertNotIn('font', style)
            self.assertAlmostEqual(style['strokes'][0]['width'], stroke_width, places=6)
            self.assertEqual(style['strokes'][0]['content']['solid']['color'], [0.0, 0.0, 0.0])
            self.assertEqual(material['letter_spacing'], 0.0)
            self.assertEqual(segment['clip']['transform']['y'], transform_y)

    def test_missing_font_keeps_editable_candidate_but_blocks_delivery(self):
        content, result, review = self.make_candidate(style=PROJECT_STYLE, expected_ready=False)
        marks = self.text_rows(content, watermark=True)
        self.assertEqual(len(marks), 1)
        self.assertEqual(marks[0][2]['styles'][0]['size'], 7)
        self.assert_subtitle_style(content, transform_y=-0.4)
        self.assertEqual(review['draft_style'], PROJECT_STYLE)
        self.assertEqual(review['subtitle_font']['requested'], '山海经')
        self.assertIsNone(review['subtitle_font']['resolved'])
        self.assertEqual(review['subtitle_font']['status'], 'backendUnsupported')
        self.assertFalse(review['subtitle_font']['delivery_ready'])
        self.assertEqual(result['quality'], 'needs_repair')
        self.assertIn(result['drafts'][0]['path'], result['error'])
        self.assertIn(result['drafts'][0]['review_path'], result['error'])
        self.assertIsNone(review['subtitle_font']['resource_id'])
        for warnings in (result['warnings'], review['warnings']):
            self.assertTrue(any('山海经' in warning and '不能按请求字体交付' in warning
                                 for warning in warnings), warnings)

    def test_product_forced_style_is_saved_as_editable_text_despite_old_snapshot(self):
        visual = {**VISUAL_STYLE, 'center_y_ratio': 0.736747073, 'max_width_ratio': 0.9,
                  'font_family': 'Zhuque Fangsong (technical preview)'}
        old = {'watermark': {'font_size_ui': 7}, 'subtitle': {
            'font_family': 'legacy', 'font_size_ui': 31, 'border_width_ui': 2, 'transform_y': 0.2}}
        with patch.dict('os.environ', {'MUSE_FORCE_SUBTITLE_VISUAL': '1',
                                      'MUSE_DEFAULT_SUBTITLE_VISUAL': json.dumps(visual)}):
            content, _result, review = self.make_candidate(style=PROJECT_STYLE, snapshot=old,
                                                           has_snapshot=True, visual=VISUAL_STYLE,
                                                           snapshot_visual={}, has_visual_snapshot=True,
                                                           geometry={'width': 1440, 'height': 2560}, expected_ready=False)
        self.assertEqual(self.text_rows(content, watermark=True)[0][2]['styles'][0]['size'], 7)
        self.assert_subtitle_style(content, transform_y=1 - 2 * visual['center_y_ratio'])
        self.assertEqual(review['subtitle_font']['status'], 'backendUnsupported')
        self.assertEqual(review['subtitle_font']['requested'], visual['font_family'])
        self.assertEqual(review['subtitle_visual_adapter']['typography_source'], 'product_editor_defaults')
        for _segment, material, _text in self.text_rows(content):
            self.assertEqual(material['type'], 'text')
            self.assertEqual(material['line_max_width'], 0.9)

    def test_product_forcing_keeps_legacy_landscape_style(self):
        visual = {**VISUAL_STYLE, 'center_y_ratio': 0.736747073, 'max_width_ratio': 0.9}
        old = {'watermark': {'font_size_ui': 7}, 'subtitle': {
            'font_size_ui': 13, 'border_width_ui': 25, 'transform_y': 0.2}}
        with patch.dict('os.environ', {'MUSE_FORCE_SUBTITLE_VISUAL': '1',
                                      'MUSE_DEFAULT_SUBTITLE_VISUAL': json.dumps(visual)}):
            content, _result, review = self.make_candidate(snapshot=old, has_snapshot=True)
        self.assert_subtitle_style(content, size=13, transform_y=0.2, stroke_width=0.05)
        self.assertEqual(review['draft_style']['watermark']['font_size_ui'], 7)

    def test_product_landscape_visual_replaces_old_landscape_style(self):
        old = {'watermark': {'font_size_ui': 7}, 'subtitle': {
            'font_size_ui': 13, 'border_width_ui': 25, 'transform_y': 0.2}}
        with patch.dict('os.environ', {'MUSE_FORCE_SUBTITLE_VISUAL': '1',
                                      'MUSE_DEFAULT_SUBTITLE_VISUAL': json.dumps(PORTRAIT_VISUAL),
                                      'MUSE_LANDSCAPE_SUBTITLE_VISUAL': json.dumps(LANDSCAPE_VISUAL),
                                      'MUSE_SUBTITLE_FONT_FAMILY': PRODUCT_FONT}):
            content, _result, review = self.make_candidate(snapshot=old, has_snapshot=True, expected_ready=False)
        self.assert_subtitle_style(content, size=5.5, transform_y=1 - 2 * LANDSCAPE_VISUAL['center_y_ratio'])
        self.assertEqual(review['draft_style']['watermark']['font_size_ui'], 7)
        self.assertEqual((review['subtitle_font']['requested'], review['subtitle_font']['required']), (PRODUCT_FONT, True))
        self.assertEqual(review['subtitle_visual_adapter']['typography_source'], 'product_editor_defaults')

    def test_visual_adapter_serializes_a_fixed_size_single_line_without_editor_auto_wrapping(self):
        inputs = load_module('serialized_subtitle_visual_inputs', 'draft_inputs.py')
        mapped = inputs.draft_subtitle_visual(VISUAL_STYLE, LEGACY_STYLE['subtitle'])
        subtitle = mapped['subtitle']
        from pyJianYingDraft.segment import ClipSettings
        from pyJianYingDraft.text_segment import TextBorder, TextSegment, TextStyle
        from pyJianYingDraft.time_util import Timerange
        segment = TextSegment(
            '今天我们一起去看远处的大山 TEST', Timerange(0, 1_000_000),
            style=TextStyle(size=subtitle['font_size_ui'], align=1,
                            auto_wrapping=subtitle['auto_wrapping'],
                            max_line_width=subtitle['max_line_width']),
            border=TextBorder(width=subtitle['border_width_ui']),
            clip_settings=ClipSettings(transform_y=subtitle['transform_y']),
        )
        material = segment.export_material()
        content = json.loads(material['content'])
        self.assertEqual(content['styles'][0]['size'], 11)
        self.assertNotIn('font', content['styles'][0])
        self.assertAlmostEqual(content['styles'][0]['strokes'][0]['width'], 0.04)
        self.assertEqual(material['type'], 'text')
        self.assertEqual(material['line_max_width'], 0.8)
        self.assertEqual(content['text'], '今天我们一起去看远处的大山 TEST')
        self.assertNotIn('\n', content['text'])
        self.assertEqual(segment.clip_settings.transform_y, LEGACY_STYLE['subtitle']['transform_y'])

    def test_project_visual_style_overrides_only_subtitles_and_reports_unverified_adapter(self):
        content, result, review = self.make_candidate(style=PROJECT_STYLE, visual=VISUAL_STYLE, expected_ready=False)
        self.assertEqual(self.text_rows(content, watermark=True)[0][2]['styles'][0]['size'], 7)
        self.assertEqual(review['subtitle_visual'], VISUAL_STYLE)
        self.assertEqual(review['subtitle_visual_adapter']['status'], 'needs_preview')
        self.assertFalse(review['subtitle_visual_adapter']['gui_verified'])
        self.assertEqual(review['subtitle_visual_adapter']['typography_source'], 'delivery.draft_style.subtitle')
        self.assertEqual(review['subtitle_visual_adapter']['nominal_reference_font_size_px'], 40)
        self.assertEqual(review['subtitle_font']['requested'], '山海经')
        for segment, material, text in self.text_rows(content):
            self.assertNotIn('font', text['styles'][0])
            self.assertEqual(text['styles'][0]['size'], 11)
            self.assertEqual(segment['clip']['transform']['y'], -0.4)
            self.assertEqual(material['type'], 'text')
            self.assertEqual(material['line_max_width'], 0.8)
        self.assertTrue(any('山海经' in warning for warning in result['warnings']))
        self.assertTrue(any('字幕视觉适配' in warning and '未确认' in warning
                            for warning in result['warnings']), result['warnings'])
        self.assertTrue(any('不保证' in warning and '裁切' in warning for warning in result['warnings']))

    def test_empty_visual_snapshot_keeps_the_existing_draft_style(self):
        content, result, review = self.make_candidate(style=PROJECT_STYLE, visual=VISUAL_STYLE,
                                                       snapshot_visual={}, has_visual_snapshot=True, expected_ready=False)
        self.assertEqual(review['draft_style'], PROJECT_STYLE)
        self.assertNotIn('subtitle_visual_adapter', review)
        self.assert_subtitle_style(content, transform_y=-0.4)
        self.assertTrue(any('山海经' in warning for warning in result['warnings']))

    def test_saved_visual_snapshot_does_not_replace_editor_typography_with_reference_font(self):
        project = {**VISUAL_STYLE, 'font_family': 'Project reference font'}
        saved = {**VISUAL_STYLE, 'center_y_ratio': 0.6, 'max_width_ratio': 0.9,
                 'font_family': 'Saved reference font'}
        content, result, review = self.make_candidate(style=PROJECT_STYLE, visual=project,
                                                     snapshot_visual=saved, has_visual_snapshot=True, expected_ready=False)
        self.assertEqual(review['subtitle_visual'], saved)
        self.assertEqual(review['subtitle_font']['requested'], '山海经')
        self.assertEqual(review['subtitle_visual_adapter']['reference_font_family'], 'Saved reference font')
        for segment, material, text in self.text_rows(content):
            self.assertNotIn('font', text['styles'][0])
            self.assertEqual(segment['clip']['transform']['y'], -0.4)
            self.assertEqual(material['line_max_width'], 0.9)
        self.assertTrue(any('山海经' in warning for warning in result['warnings']))

    def test_visual_position_uses_the_selected_whole_draft_style_snapshot(self):
        cases = (
            ({'subtitle': {'font_size_ui': 13, 'transform_y': 0}}, 13, 0),
            ({'watermark': {'font_size_ui': 8}}, 11, -0.5),
            ({}, 11, -0.5),
        )
        for snapshot, size, position in cases:
            with self.subTest(snapshot=snapshot):
                content, _result, review = self.make_candidate(style=PROJECT_STYLE, visual=VISUAL_STYLE,
                                                               snapshot=snapshot, has_snapshot=True)
                self.assert_subtitle_style(content, size=size, transform_y=position)
                self.assertEqual(review['draft_style']['subtitle']['transform_y'], position)
                self.generator.verify_draft_delivery(content, **self.verification)

    def test_visual_style_does_not_multiply_editor_ui_by_the_actual_canvas_height(self):
        style = {'subtitle': {'font_size_ui': 13, 'border_width_ui': 25}}
        for width, height in ((480, 854), (720, 1280), (1440, 2560)):
            with self.subTest(width=width, height=height):
                content, _result, review = self.make_candidate(style=style, visual=VISUAL_STYLE,
                                                              geometry={'width': width, 'height': height})
                self.assert_subtitle_style(content, size=13, transform_y=-0.5, stroke_width=0.05)
                self.assertFalse(review['subtitle_visual_adapter']['pixel_equivalence_verified'])

    def test_unconfigured_editor_typography_keeps_legacy_ui_and_only_warns(self):
        content, result, review = self.make_candidate(visual=VISUAL_STYLE)
        self.assertTrue(result['success'])
        self.assert_subtitle_style(content, transform_y=-0.5)
        self.assertEqual(review['subtitle_font']['status'], 'notRequested')
        self.assertTrue(any('旧默认' in warning and '预览' in warning for warning in result['warnings']))

    def test_no_visual_section_keeps_the_complete_legacy_subtitle_path(self):
        content, result, review = self.make_candidate()
        self.assertEqual(review['draft_style'], LEGACY_STYLE)
        self.assertNotIn('subtitle_visual', review)
        self.assertNotIn('subtitle_visual_adapter', review)
        self.assert_subtitle_style(content)
        for _segment, material, _text in self.text_rows(content):
            self.assertEqual(material['type'], 'subtitle')
            self.assertEqual(material['line_max_width'], 0.82)
        self.assertFalse(any('字幕视觉适配' in warning for warning in result['warnings']))

    def test_visual_readback_observes_editor_wrapping_and_available_width(self):
        content, _result, _review = self.make_candidate(visual=VISUAL_STYLE)
        self.generator.verify_draft_delivery(content, **self.verification)
        for field, value, message in (('type', 'subtitle', '自动换行'),
                                      ('line_max_width', 1, '最大行宽')):
            with self.subTest(field=field):
                changed = deepcopy(content)
                _segment, material, _text = self.text_rows(changed)[0]
                material[field] = value
                with self.assertRaisesRegex(self.generator.DraftInputError, message):
                    self.generator.verify_draft_delivery(changed, **self.verification)

    def test_empty_snapshot_preserves_legacy_style_and_ignores_project_font(self):
        content, result, _review = self.make_candidate(style=PROJECT_STYLE,
                                                       snapshot={}, has_snapshot=True)
        self.assertEqual(self.text_rows(content, watermark=True)[0][2]['styles'][0]['size'], 7)
        self.assert_subtitle_style(content)
        self.assertFalse(any('山海经' in warning for warning in result['warnings']))

    def test_animation_keeps_body_only_and_applies_its_subtitle_style(self):
        style = {'watermark': {'font_size_ui': 7},
                 'subtitle': {'font_size_ui': 13, 'border_width_ui': 25}}
        content, _result, _review = self.make_candidate(style=style, medium='animation_3d',
                                                       ending_assets=True)
        self.assertEqual(content['duration'], 4_000_000)
        self.assertFalse({'AI内容标识', '片尾音', '片尾特效'} &
                         {track.get('name') for track in content['tracks']})
        self.assert_subtitle_style(content, size=13, stroke_width=0.05)

    def test_aac_ending_video_is_muted_and_independent_ending_audio_is_unity(self):
        content, _result, _review = self.make_candidate(ending_assets=True)
        tracks = {track.get('name'): track for track in content['tracks']}
        effect = tracks['片尾特效']['segments']
        audio = tracks['片尾音']['segments']
        self.assertEqual(len(effect), 1)
        self.assertEqual(len(audio), 1)
        self.assertEqual(effect[0]['volume'], 0.0)
        self.assertEqual(audio[0]['volume'], 1.0)
        self.assertEqual(effect[0]['target_timerange']['start'], 4_000_000)
        self.assertEqual(audio[0]['target_timerange']['start'], 4_000_000)
        self.assertGreater(effect[0]['target_timerange']['duration'], 0)
        self.assertGreater(audio[0]['target_timerange']['duration'], 0)
        self.generator.verify_draft_delivery(content, **self.verification)
        effect[0]['volume'] = 1
        with self.assertRaisesRegex(self.generator.DraftInputError, '片尾覆盖视频须静音'):
            self.generator.verify_draft_delivery(content, **self.verification)

    def test_style_verification_observes_changed_font_id_subtitle_size_and_watermark(self):
        font = next(item for item in self.generator.draft.FontType if not item.value.is_vip)
        content, _result, review = self.make_candidate(style={'subtitle': {'font_family': font.name}}, expected_ready=False)
        self.assertEqual(review['subtitle_font']['status'], 'resourceUnverified')
        self.assertTrue(review['subtitle_font']['saved_reference_matched'])
        self.assertEqual(review['subtitle_font']['resource_id'], font.value.resource_id)
        self.generator.verify_draft_delivery(content, **self.verification)
        cases = ((False, 'font_id', '字体资源引用'),
                 (False, 'size', '字幕字号'),
                 (True, 'size', 'AI 内容标识'))
        for watermark, field, message in cases:
            with self.subTest(field=field, watermark=watermark):
                changed = deepcopy(content)
                _segment, material, text = self.text_rows(changed, watermark=watermark)[0]
                if field == 'font_id':
                    text['styles'][0]['font']['id'] = 'different-font-resource'
                else:
                    text['styles'][0]['size'] = 99
                material['content'] = json.dumps(text, ensure_ascii=False)
                with self.assertRaisesRegex(self.generator.DraftInputError, message):
                    self.generator.verify_draft_delivery(changed, **self.verification)

    def test_font_choice_reports_default_unknown_vip_and_free_resource_evidence(self):
        default = self.generator.draft_font_choice(None)
        self.assertEqual(default['status'], 'notRequested')
        self.assertTrue(default['delivery_ready'])
        self.assertIsNone(default['resolved'])
        vip = next(item for item in self.generator.draft.FontType if item.value.is_vip)
        for name, reason, status in (('山海经', '本地字体绑定', 'backendUnsupported'),
                                     (vip.name, '会员资源', 'resourceUnavailable')):
            with self.subTest(font=name):
                choice = self.generator.draft_font_choice(name)
                self.assertEqual(choice['requested'], name)
                self.assertIsNone(choice['resolved'])
                self.assertEqual(choice['status'], status)
                self.assertFalse(choice['delivery_ready'])
                self.assertIsNone(choice['resource_id'])
                self.assertTrue(any(reason in warning and '不能按请求字体交付' in warning
                                    for warning in choice['warnings']), choice)
        free = next(item for item in self.generator.draft.FontType if not item.value.is_vip)
        choice = self.generator.draft_font_choice(free.name)
        self.assertEqual(choice['requested'], free.name)
        self.assertEqual(choice['resolved'], free.value.name)
        self.assertEqual(choice['resource_id'], free.value.resource_id)
        self.assertEqual(choice['status'], 'resourceUnverified')
        self.assertFalse(choice['delivery_ready'])
        self.assertTrue(any('尚未验证本机资源可用性' in warning and '未下载字体' in warning
                            for warning in choice['warnings']), choice)

    def test_managed_file_is_retained_and_referenced_by_each_generated_subtitle(self):
        spec = importlib.util.spec_from_file_location(
            'managed_font_test_fixture', Path(__file__).with_name('test_draft_fonts.py'))
        fixtures = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(fixtures)
        temporary = tempfile.TemporaryDirectory(prefix='managed-font-runtime-')
        self.addCleanup(temporary.cleanup)
        folder = Path(temporary.name) / 'fonts'
        source, notice = fixtures.managed_font(folder)
        original = source.read_bytes(), notice.read_bytes()
        with patch.dict(os.environ, {'MUSE_FONTS_DIR': str(folder)}):
            content, result, review = self.make_candidate(
                style={'subtitle': {'font_family': 'Managed Test Font'}})
        selected = review['subtitle_font']
        self.assertEqual(selected['status'], 'localFileBound')
        self.assertTrue(selected['delivery_ready'])
        self.assertIsNone(selected['resource_id'])
        self.assertEqual(Path(selected['path']).read_bytes(), original[0])
        self.assertEqual(Path(selected['license_path']).read_bytes(), original[1])
        self.assertTrue(Path(selected['path']).is_relative_to(Path(result['drafts'][0]['path'])))
        for _segment, _material, text in self.text_rows(content):
            self.assertTrue(text['styles'])
            self.assertTrue(all(span['font'] == {'id': '', 'path': selected['path']} for span in text['styles']))
        self.assertEqual((source.read_bytes(), notice.read_bytes()), original)
        self.verification['ending']['subtitle_font'] = selected
        self.generator.verify_draft_delivery(content, **self.verification)

    def test_saved_font_checks_every_subtitle_span_and_never_certifies_catalog_availability(self):
        font = next(item for item in self.generator.draft.FontType if not item.value.is_vip)
        choice = self.generator.draft_font_choice(font.name)
        content, _result, _review = self.make_candidate(
            style={'subtitle': {'font_family': font.name}}, expected_ready=False)
        checked = self.generator.verify_saved_subtitle_font(content, choice)
        self.assertTrue(checked['saved_reference_matched'])
        self.assertFalse(checked['delivery_ready'])
        missing = deepcopy(content)
        missing['tracks'] = [track for track in missing['tracks']
                             if track.get('type') != 'text' or track.get('name') == 'AI内容标识']
        rejected = self.generator.verify_saved_subtitle_font(missing, choice, expected_subtitle_count=2)
        self.assertEqual(rejected['status'], 'readbackMismatch')
        self.assertFalse(rejected['delivery_ready'])
        for font_field in ({}, {'font': {'id': 'wrong-resource'}}):
            with self.subTest(font_field=font_field):
                changed = deepcopy(content)
                _segment, material, text = self.text_rows(changed)[-1]
                text['styles'].append({'range': [1, 2], **font_field})
                material['content'] = json.dumps(text)
                rejected = self.generator.verify_saved_subtitle_font(changed, choice)
                self.assertEqual(rejected['status'], 'readbackMismatch')
                self.assertFalse(rejected['delivery_ready'])

    def test_ui7_watermark_uses_estimated_safe_layout_on_landscape_and_portrait_canvases(self):
        for width, height in ((2560, 1440), (1440, 2560), (480, 854)):
            with self.subTest(width=width, height=height):
                content, result, _review = self.make_candidate(
                    style={'watermark': {'font_size_ui': 7}},
                    geometry={'width': width, 'height': height})
                segment, _material, text = self.text_rows(content, watermark=True)[0]
                self.assertEqual(content['canvas_config']['width'], width)
                self.assertEqual(content['canvas_config']['height'], height)
                self.assertEqual(text['styles'][0]['size'], 7)
                transform = segment['clip']['transform']
                estimated_width = len(text['text']) * 44 * height / 1920 * 7 / 6
                self.assertGreater(transform['x'], 0)
                self.assertLessEqual(transform['x'] + estimated_width / width, 0.900001)
                self.assertGreaterEqual(transform['x'] - estimated_width / width, -0.9)
                self.assertEqual(transform['y'], -0.8625)
                self.assertAlmostEqual(transform['x'], 0.90 - estimated_width / width)
                self.assertFalse(any('估算宽度超过画布安全区域' in warning
                                     for warning in result['warnings']))

    def test_saved_watermark_defaults_inheritance_resets_and_custom_sizes(self):
        cases = (
            (None, None, False, 7),
            (PROJECT_STYLE, {'subtitle': {'font_size_ui': 11}}, True, 7),
            (PROJECT_STYLE, {'watermark': {}}, True, 7),
            (PROJECT_STYLE, {}, True, 7),
            (PROJECT_STYLE, {'watermark': {'font_size_ui': 6}}, True, 6),
            (PROJECT_STYLE, {'watermark': {'font_size_ui': 8}}, True, 8),
        )
        for project_style, snapshot, has_snapshot, expected in cases:
            with self.subTest(snapshot=snapshot, expected=expected):
                content, _result, review = self.make_candidate(
                    style=project_style, snapshot=snapshot, has_snapshot=has_snapshot,
                    geometry={'width': 480, 'height': 854})
                segment, _material, text = self.text_rows(content, watermark=True)[0]
                self.assertEqual(text['styles'][0]['size'], expected)
                self.assertEqual(review['draft_style']['watermark']['font_size_ui'], expected)
                estimated_width = len(text['text']) * 44 * 854 / 1920 * expected / 6
                self.assertAlmostEqual(segment['clip']['transform']['x'], 0.90 - estimated_width / 480)
                self.assertEqual(segment['clip']['transform']['y'], -0.8625)
                self.assert_subtitle_style(content)

    def test_oversized_watermark_is_retained_with_a_review_warning(self):
        content, result, review = self.make_candidate(
            style={'watermark': {'font_size_ui': 100}},
            geometry={'width': 1440, 'height': 2560})
        segment, _material, text = self.text_rows(content, watermark=True)[0]
        self.assertEqual(text['styles'][0]['size'], 100)
        self.assertEqual(review['draft_style']['watermark']['font_size_ui'], 100)
        self.assertEqual(segment['clip']['transform']['x'], 0.0)
        self.assertEqual(result['quality'], 'needs_review')
        self.assertEqual(review['status'], 'needs_review')
        for warnings in (result['warnings'], review['warnings']):
            self.assertTrue(any('估算宽度超过画布安全区域' in warning and '保留项目字号' in warning
                                for warning in warnings), warnings)


if __name__ == '__main__':
    unittest.main()
