"""AA draft planning and native readback tests; no installed editor or paid calls."""

import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

SCRIPTS = Path(__file__).resolve().parents[2] / 'skills/tweet-drama-draft-build/scripts'
sys.path.insert(0, str(SCRIPTS))
from draft_stage_guard import DraftBuildBusyError
spec = importlib.util.spec_from_file_location('windows_aa_draft_tests', SCRIPTS / 'windows_aa_draft.py')
aa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(aa)
_fixture_spec = importlib.util.spec_from_file_location('windows_aa_font_fixture', Path(__file__).with_name('test_draft_fonts.py'))
font_fixture = importlib.util.module_from_spec(_fixture_spec)
_fixture_spec.loader.exec_module(font_fixture)
PRODUCT_FONT = 'Zhuque Fangsong (technical preview)'
DEFAULT_FONT = 'C:/JianyingPro/Resources/Font/SystemFont/zh-hans.ttf'
PORTRAIT_VISUAL = {'schema_version': 1, 'reference_width': 480, 'reference_height': 854, 'font_size_px': 46,
                   'outline_px': 1.25, 'center_y_ratio': 0.736747073, 'max_width_ratio': 0.9}
LANDSCAPE_VISUAL = {'schema_version': 1, 'reference_width': 854, 'reference_height': 480, 'font_size_px': 23,
                    'outline_px': 0.625, 'center_y_ratio': 0.86, 'max_width_ratio': 0.9}


class AaDraftTests(unittest.TestCase):
    draft_id = '38DAFBEA-5802-46D7-9D29-AFB9C9BB967F'

    def save_content(self, plan, *, problem=None):
        output = Path(plan['draft_path'])
        materials = [{'id': f'body-{row["shot"]}', 'path': row['path'],
                      'duration': row.get('source_duration_us', 2_000_000)} for row in plan['videos']]
        if problem == 'external-reference':
            materials[0]['path'] = str(self.sources[0])
        content = {'tracks': [{'type': 'video', 'segments': [
            {'material_id': material['id'], 'speed': 1,
             'source_timerange': {'start': 0, 'duration': row['duration_us']},
             'target_timerange': {'start': row['start_us'], 'duration': row['duration_us']}}
            for row, material in zip(plan['native_videos'], materials)]}], 'materials': {'videos': materials}}
        (output / 'draft_content.json').write_text(json.dumps(content), encoding='utf-8')
        if problem != 'missing-meta':
            (output / 'draft_meta_info.json').write_text(json.dumps({'draft_id': self.draft_id}), encoding='utf-8')
        (self.drafts / 'root_meta_info.json').write_text(json.dumps({'all_draft_store': [{
            'draft_id': self.draft_id, 'draft_fold_path': str(output), 'draft_name': plan['name']}]}), encoding='utf-8')
        return content

    @unittest.skipUnless(sys.platform == 'win32', 'Windows PowerShell host regression')
    def test_cli_digest_works_without_the_filehash_cmdlet_and_releases_the_input(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / '剪映 cli.bin'
            source.write_bytes(b'isolated native CLI identity\x00\xff')
            want = hashlib.sha256(source.read_bytes()).hexdigest()
            powershell = Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
            command = '''
$ErrorActionPreference = 'Stop'
function Get-FileHash { throw 'The cmdlet is unavailable in this host' }
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($env:MUSE_HASH_SCRIPT, [ref]$tokens, [ref]$errors)
$definition = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Get-CliSha256' }, $true)
if ($null -eq $definition) { throw 'Native digest helper is missing' }
Invoke-Expression $definition.Extent.Text
Get-CliSha256 $env:MUSE_HASH_INPUT
'''
            result = subprocess.run([str(powershell), '-NoProfile', '-NonInteractive', '-Command', command],
                capture_output=True, text=True, timeout=20, env={**os.environ,
                    'MUSE_HASH_SCRIPT': str(SCRIPTS / 'windows/aa-draft.ps1'), 'MUSE_HASH_INPUT': str(source)})
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.strip(), want)
            source.unlink()

    def test_isolated_packaged_python_loads_adjacent_helpers(self):
        with tempfile.TemporaryDirectory() as work:
            request = Path(work) / 'invalid.json'
            request.write_text('{"audio_mode":"independent"}', encoding='utf-8')
            result = subprocess.run([sys.executable, '-I', '-B', str(SCRIPTS / 'windows_aa_draft.py'),
                                     str(request), work, '1048576'], capture_output=True,
                                    text=True, encoding='utf-8', timeout=15)
        self.assertEqual(result.returncode, 1)
        self.assertIn('requires audio_mode=embedded', json.loads(result.stdout)['error'])
        self.assertNotIn('ModuleNotFoundError', result.stderr)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.project = self.root / 'project'
        self.drafts = self.root / 'drafts'
        self.project.mkdir()
        self.drafts.mkdir()
        (self.project / 'project_config.json').write_text(json.dumps({
            'project_bible': {'visual_medium': 'animation_3d'}}), encoding='utf-8')
        self.sources = [self.project / 'p1 原片.mp4', self.project / 'p2.mp4']
        for index, path in enumerate(self.sources):
            path.write_bytes(f'original source {index}'.encode())
        self.timeline = self.project / 'timeline.json'
        self.timeline.write_text(json.dumps({'clips': [
            {'shot': 1, 'start_us': 0, 'duration_us': 1_000_000},
            {'shot': 2, 'start_us': 1_000_000, 'duration_us': 1_000_000}],
            'body_end': 2, 'delivery': {'visual_medium': 'animation_3d', 'width': 1920, 'height': 1080, 'fps': 24}}))
        self.srt = self.project / 'corrected.srt'
        self.srt.write_text('1\n00:00:00,123 --> 00:00:00,789\n程昭宁\n\n'
                            '2\n00:00:01,201 --> 00:00:01,899\n五十二\n', encoding='utf-8')
        self.request = {'audio_mode': 'embedded', 'project': str(self.project), 'episode': 2,
                        'name_prefix': 'AA-EP', 'subtitle_source': 'manual', 'videos': list(map(str, self.sources)),
                        'subtitle_srt': str(self.srt), 'timeline': str(self.timeline)}
        self.probe = patch.object(aa, 'probe', return_value={'duration_us': 2_000_000, 'video': True, 'audio': True,
                                                           'width': 1920, 'height': 1080})
        self.probe.start()
        self.addCleanup(self.probe.stop)

    def plan(self):
        return aa.prepare_plan(self.request, str(self.drafts))

    def test_embedded_draft_rejects_a_prepared_clip_from_another_episode_before_probing(self):
        wrong = self.project / 'video/03/shot_001.mp4'
        wrong.parent.mkdir(parents=True)
        wrong.write_bytes(self.sources[0].read_bytes())
        self.request['videos'][0] = str(wrong)

        with patch.object(aa, 'probe') as probe:
            with self.assertRaisesRegex(ValueError, '与请求的第 2 集不一致'):
                self.plan()
            probe.assert_not_called()
        self.assertEqual(list(self.drafts.iterdir()), [])
        self.assertFalse((self.project / 'editing/draft-materials').exists())

    def native_save(self, arguments, *, problem=None):
        plan = json.loads(Path(arguments[arguments.index('-PlanPath') + 1]).read_text(encoding='utf-8'))
        output = Path(plan['draft_path'])
        output.mkdir()
        content = self.save_content(plan)
        if problem == 'identity':
            (self.drafts / 'root_meta_info.json').write_text(json.dumps({'all_draft_store': [{
                'draft_id': 'E880056E-7A04-44D3-86E8-788E9978365E',
                'draft_fold_path': str(output), 'draft_name': plan['name']}]}), encoding='utf-8')
        elif problem == 'range':
            content['tracks'][0]['segments'][0]['source_timerange']['start'] = 2_000_000
            (output / 'draft_content.json').write_text(json.dumps(content), encoding='utf-8')
        elif problem == 'opaque':
            (output / 'draft_content.json').write_bytes(b'opaque native format')
        result, _ = self.saved(plan)
        if problem == 'material-duration':
            result['material_readback']['resource_map'][0]['metadata']['duration_us'] = 3_000_000
        elif problem == 'material-readback-missing':
            del result['material_readback']
        result.update(draft_id=self.draft_id, path=str(output), runtime={})
        Path(arguments[arguments.index('-ResultPath') + 1]).write_text(json.dumps(result), encoding='utf-8')
        return SimpleNamespace(returncode=0, stderr='')

    def test_missing_video_stream_duration_uses_full_container_duration(self):
        with patch.object(aa, 'probe', return_value={'duration_us': 2_000_000, 'video_duration_us': None,
                'video': True, 'audio': True, 'width': 1920, 'height': 1080}):
            plan, _ = self.plan()
        self.assertEqual([row['source_duration_us'] for row in plan['videos']], [2_000_000] * 2)

    def test_native_frame_rounding_cannot_extend_beyond_the_full_source(self):
        timeline = json.loads(self.timeline.read_text())
        timeline['clips'] = [{'shot': 1, 'start_us': 0, 'duration_us': 1_012_345},
                             {'shot': 2, 'start_us': 1_012_345, 'duration_us': 1_012_345}]
        timeline['body_end'] = 2.024690
        self.timeline.write_text(json.dumps(timeline))
        with patch.object(aa, 'probe', return_value={'duration_us': 1_012_345,
                'video': True, 'audio': True, 'width': 1920, 'height': 1080}), \
                patch.object(aa, 'native_run') as native, self.assertRaisesRegex(ValueError, '30fps'):
            aa.generate_request(self.request, str(self.drafts))
        native.assert_not_called()
        self.assertFalse((self.drafts / 'AA-EP02').exists())
        with aa.BuildLease(self.drafts, 'AA-EP02'):
            pass

    def test_whole_frames_use_actual_frame_time_instead_of_transport_ceiling(self):
        timeline = json.loads(self.timeline.read_text())
        timeline.update(clips=[{'shot': 1, 'start_us': 0, 'duration_us': 1_033_333}], body_end=1.033333)
        self.timeline.write_text(json.dumps(timeline))
        self.srt.write_text('1\n00:00:00,100 --> 00:00:00,900\n完整帧\n', encoding='utf-8')
        def save(arguments):
            result = self.native_save(arguments)
            plan = json.loads(Path(arguments[arguments.index('-PlanPath') + 1]).read_text(encoding='utf-8'))
            self.assertEqual(plan['native_videos'][0]['end_frame'], 31)
            self.assertEqual(plan['native_videos'][0]['duration_us'], 1_033_334)
            path = Path(plan['draft_path']) / 'draft_content.json'
            content = json.loads(path.read_text(encoding='utf-8'))
            content['tracks'][0]['segments'][0]['source_timerange']['duration'] = 1_033_333
            path.write_text(json.dumps(content), encoding='utf-8')
            return result
        with patch.dict(aa.os.environ, {'MUSE_JIANYING_POWERSHELL': sys.executable}), \
                patch.object(aa, 'probe', return_value={'duration_us': 1_033_333,
                    'video_duration_us': 1_033_333, 'video': True, 'audio': True, 'width': 1920, 'height': 1080}), \
                patch.object(aa, 'native_run', side_effect=save):
            result = aa.generate_request({**self.request, 'videos': [str(self.sources[0])]}, str(self.drafts))
        self.assertTrue(result['success'])
        self.assertEqual(result['verification']['embedded_source_ranges'], {'status': 'verified'})
        self.assertIn('episode_source_path', result['drafts'][0])

    def assert_saved_problem_rejected(self, problem, message):
        request = {**self.request, 'name_prefix': f'AA-{problem}-'}
        with patch.dict(aa.os.environ, {'MUSE_JIANYING_POWERSHELL': sys.executable}), \
                patch.object(aa, 'native_run', side_effect=lambda arguments: self.native_save(arguments, problem=problem)), \
                self.assertRaisesRegex(ValueError, message):
            aa.generate_request(request, str(self.drafts))
        output = self.drafts / (request['name_prefix'] + '02')
        self.assertTrue((output / 'draft_content.json').is_file())
        self.assertFalse((output / 'muse-episode-source.json').exists())
        with aa.BuildLease(self.drafts, output.name):
            pass
        self.assertEqual(self.sources[0].read_bytes(), b'original source 0')

    def test_saved_identity_error_stops_without_repair(self):
        self.assert_saved_problem_rejected('identity', '身份校验失败')

    def test_saved_source_range_error_stops_without_repair(self):
        self.assert_saved_problem_rejected('range', 'source_timerange')

    def test_native_material_duration_mismatch_stops_without_repair(self):
        self.assert_saved_problem_rejected('material-duration', '时长')

    def test_native_material_readback_missing_stops_without_repair(self):
        self.assert_saved_problem_rejected('material-readback-missing', '回读')

    def test_opaque_saved_content_stays_unverified_without_delivery_receipt(self):
        with patch.dict(aa.os.environ, {'MUSE_JIANYING_POWERSHELL': sys.executable}), \
                patch.object(aa, 'native_run', side_effect=lambda arguments: self.native_save(arguments, problem='opaque')):
            result = aa.generate_request(self.request, str(self.drafts))
        self.assertTrue(result['success'])
        self.assertEqual(result['verification']['saved_identity']['status'], 'verified')
        self.assertEqual(result['verification']['embedded_source_ranges']['status'], 'unverified')
        self.assertFalse(result['editor_open_verified'])
        candidate = result['drafts'][0]
        self.assertNotIn('episode_source_path', candidate)
        review = json.loads(Path(candidate['review_path']).read_text(encoding='utf-8'))
        self.assertEqual(review['warnings'], candidate['warnings'])
        self.assertTrue(any('不能归入交付目录' in warning for warning in candidate['warnings']))

    def test_executor_owns_name_and_stage_through_native_and_readback(self):
        observed = []
        def check_owner(plan):
            with self.assertRaises(DraftBuildBusyError):
                with aa.BuildLease(self.drafts, plan['name']):
                    self.fail('second owner entered')
            stage = Path(plan['videos'][0]['path']).parents[1]
            if aa.os.name == 'nt':
                with self.assertRaises(OSError):
                    stage.rename(stage.with_name(stage.name + '-moved'))
            observed.append(stage)
        def save(arguments):
            plan = json.loads(Path(arguments[arguments.index('-PlanPath') + 1]).read_text(encoding='utf-8'))
            check_owner(plan)
            return self.native_save(arguments)
        verify = aa.verify_saved_candidate
        def readback(plan, result, verification):
            check_owner(plan)
            return verify(plan, result, verification)
        with patch.dict(aa.os.environ, {'MUSE_JIANYING_POWERSHELL': sys.executable}), \
                patch.object(aa, 'native_run', side_effect=save), \
                patch.object(aa, 'verify_saved_candidate', side_effect=readback):
            result = aa.generate_request(self.request, str(self.drafts))
        self.assertTrue(result['success'])
        self.assertEqual(len(observed), 2)
        with aa.BuildLease(self.drafts, 'AA-EP02'):
            pass
        observed[0].rename(observed[0].with_name(observed[0].name + '-after-exit'))

    def test_bgm_ceiling_keeps_embedded_source_gain_independent(self):
        timeline = json.loads(self.timeline.read_text())
        timeline['delivery']['audio'] = {'master_gain': 0.8, 'bgm_gain': 3}
        self.timeline.write_text(json.dumps(timeline))
        with patch.dict(aa.os.environ, {'DSH_BGM_MAX_GAIN': '1'}):
            plan, _ = self.plan()
        self.assertEqual(plan['audio'], {'master_gain': 0.8, 'bgm_gain': 1})

    def test_product_subtitle_policy_overrides_old_style_without_changing_audio(self):
        timeline = json.loads(self.timeline.read_text())
        timeline['delivery'].update({'width': 1080, 'height': 1920,
            'audio': {'master_gain': 0.8, 'bgm_gain': 0.35},
            'draft_style': {'subtitle': {'font_size_ui': 45, 'transform_y': 0.5},
                            'watermark': {'font_size_ui': 7}}, 'subtitle_visual': {}})
        self.timeline.write_text(json.dumps(timeline))
        visual = {'schema_version': 1, 'reference_width': 480, 'reference_height': 854,
                  'font_size_px': 48, 'outline_px': 2, 'center_y_ratio': 0.736747073,
                  'max_width_ratio': 0.9, 'font_family': 'Zhuque Fangsong (technical preview)'}
        source_srt = '1\n00:00:00,123 --> 00:00:00,789\n价格 3.14，好！\n\n'
        self.srt.write_text(source_srt, encoding='utf-8')
        def image(source, selected_us, target):
            target.write_bytes(b'portrait final frame')
            return {'path': str(target), 'duration_us': 2_000_000}
        with patch.object(aa, 'ending_image', side_effect=image), \
                patch.dict(aa.os.environ, {'MUSE_FORCE_SUBTITLE_VISUAL': '1',
                                           'MUSE_DEFAULT_SUBTITLE_VISUAL': json.dumps(visual)}):
            plan, stage = self.plan()
        subtitle = plan['draft_style']['subtitle']
        self.assertEqual(subtitle['font_family'], visual['font_family'])
        self.assertEqual(plan['subtitle_font']['requested'], visual['font_family'])
        self.assertEqual(plan['subtitle_font']['status'], 'backendUnsupported')
        self.assertFalse(plan['subtitle_font']['delivery_ready'])
        self.assertEqual((subtitle['font_size_ui'], subtitle['border_width_ui']), (11, 20))
        self.assertAlmostEqual(subtitle['transform_y'], 1 - 2 * visual['center_y_ratio'])
        self.assertFalse(subtitle['auto_wrapping'])
        self.assertEqual(plan['draft_style']['watermark'], {'font_size_ui': 7})
        self.assertEqual(plan['audio'], {'master_gain': 0.8, 'bgm_gain': 0.35})
        self.assertEqual(json.loads(self.timeline.read_text()), timeline)
        self.assertEqual(self.srt.read_text(encoding='utf-8'), source_srt)
        self.assertEqual(plan['subtitles'], [{'start_us': 123_000, 'end_us': 789_000,
                                              'text': '价格 3.14 好'}])
        self.assertEqual(aa.parse_subtitles(stage / 'subtitles-product.srt'), plan['subtitles'])

    def test_font_request_is_preserved_but_native_success_cannot_claim_font_support(self):
        document = json.loads(self.timeline.read_text())
        document['delivery']['draft_style'] = {'subtitle': {'font_family': 'Zhuque Fangsong'}}
        self.timeline.write_text(json.dumps(document))

        def save_native(arguments):
            plan = json.loads(Path(arguments[arguments.index('-PlanPath') + 1]).read_text(encoding='utf-8'))
            result, rows = self.saved(plan)
            result.update(full=rows, draft_id=self.draft_id, runtime={'font_capability': {'status': 'supported'}})
            Path(plan['draft_path']).mkdir()
            self.save_content(plan)
            Path(arguments[arguments.index('-ResultPath') + 1]).write_text(json.dumps(result), encoding='utf-8')
            return subprocess.CompletedProcess(arguments, 0, '', '')

        with patch.dict(aa.os.environ, {'MUSE_JIANYING_POWERSHELL': sys.executable}), \
                patch.object(aa, 'native_run', side_effect=save_native):
            result = aa.generate_request(self.request, str(self.drafts))
        self.assertFalse(result['success'])
        self.assertEqual(result['drafts_created'], 0)
        self.assertEqual(result['quality'], 'needs_repair')
        candidate = result['drafts'][0]
        self.assertTrue(candidate['saved'])
        self.assertFalse(candidate['success'])
        self.assertIn(candidate['path'], result['error'])
        self.assertIn(candidate['review_path'], result['error'])
        self.assertTrue((Path(candidate['path']) / 'draft_content.json').is_file())
        review = json.loads(Path(candidate['review_path']).read_text(encoding='utf-8'))
        self.assertEqual(review['subtitle_font']['requested'], 'Zhuque Fangsong')
        self.assertEqual(review['subtitle_font']['status'], 'backendUnsupported')
        self.assertFalse(review['subtitle_font']['binding_verified'])
        self.assertFalse(review['subtitle_font']['delivery_ready'])

    def test_product_punctuation_only_cues_leave_no_fake_overlay_and_warn(self):
        source = '1\n00:00:00,123 --> 00:00:00,789\n？！\n'
        self.srt.write_text(source, encoding='utf-8')
        visual = {'schema_version': 1, 'reference_width': 480, 'reference_height': 854,
                  'font_size_px': 48, 'outline_px': 2, 'center_y_ratio': 0.736747073,
                  'max_width_ratio': 0.9, 'font_family': 'Zhuque Fangsong'}
        with patch.dict(aa.os.environ, {'MUSE_FORCE_SUBTITLE_VISUAL': '1',
                                       'MUSE_DEFAULT_SUBTITLE_VISUAL': json.dumps(visual)}):
            plan, stage = self.plan()
        self.assertEqual(plan['subtitles'], [])
        self.assertNotIn('subtitle_overlay', plan)
        self.assertEqual((stage / 'subtitles-product.srt').read_text(encoding='utf-8'), '')
        self.assertEqual(self.srt.read_text(encoding='utf-8'), source)
        self.assertTrue(any('123000–789000' in warning and '核听' in warning for warning in plan['warnings']))

    def saved(self, plan):
        rows = [{'id': 'draft', 'type': 'draft', 'attributes': {
            'width': plan['delivery']['width'], 'height': plan['delivery']['height']}}]
        body_ids, subtitle_ids = [], []
        for index, video in enumerate(plan['native_videos']):
            identifier = f'video-{index}'
            body_ids.append(identifier)
            rows.append({'id': identifier, 'type': 'video',
                         'attributes': {'source': Path(video['path']).as_uri(), 'volume': plan['audio']['master_gain'],
                                        'speed': 1, 'start.ms': 0, 'width': video['width'], 'height': video['height'],
                                        'crop': [0, 0, 1, 1]},
                         'layout': {'position_x': 0, 'position_y': 0, 'rotation': 0, 'scale_x': 1, 'scale_y': 1},
                         'timeline': {'start.ms': video['start_us'] / 1000, 'duration.ms': video['duration_us'] / 1000}})
        for index, cue in enumerate(plan['native_subtitles']):
            identifier = f'subtitle-{index}'
            subtitle_ids.append(identifier)
            rows.append({'id': identifier, 'type': 'text', 'attributes': {
                             'content': json.dumps({'text': cue['text']}),
                             'font_size': plan['draft_style']['subtitle']['font_size_ui']},
                         'layout': {'position_x': 0, 'position_y': plan['draft_style']['subtitle']['transform_y']},
                         'timeline': {'start.ms': cue['start_us'] // 1000,
                                      'duration.ms': cue['duration_us'] // 1000}})
        rows.append({'id': 'body-track', 'type': 'track', 'attributes': {'segments': list(body_ids)}})
        rows.append({'id': 'subtitle-track', 'type': 'track', 'attributes': {'segments': list(subtitle_ids)}})
        timeline_rows = [row for row in rows if row.get('type') == 'track']
        full_rows = [row for row in rows if row.get('type') != 'track']
        source_durations = {row['path']: row['source_duration_us'] for row in plan['videos']}
        if 'ending_effect' in plan:
            effect = plan['ending_effect']
            source_durations[effect['path']] = effect['material_duration_us']
        result = {'ok': True, 'ref': plan['ref'], 'full': {'json_result': json.dumps(full_rows)},
                  'material_readback': {'protocol': 'xmldraft', 'written': False, 'resource_map': [
                      {'type': 'video', 'path': path, 'metadata': {'duration_us': duration}}
                      for path, duration in source_durations.items()]},
                  'timeline': {'json_result': json.dumps(timeline_rows)},
                  'body_segment_ids': body_ids, 'subtitle_segment_ids': subtitle_ids,
                  'bgm_segment_id': None, 'ending_image_segment_id': None, 'ending_audio_segment_id': None}
        # The two native extract scopes have different fields. Tests may mutate
        # the node objects, but membership is never available in the full scope.
        result['timeline'] = timeline_rows
        return result, rows

    def test_canvas_dimensions_resolve_to_supported_native_ratio(self):
        self.assertEqual(aa.native_ratio(1080, 1920), '9:16')
        self.assertEqual(aa.native_ratio(2350, 1000), '2.35:1')
        with self.assertRaisesRegex(ValueError, 'custom aspect ratio'):
            aa.native_ratio(1000, 1234)

    def test_landscape_follows_the_product_landscape_visual_or_else_the_project_style(self):
        document = json.loads(self.timeline.read_text())
        document['delivery']['draft_style'] = {'subtitle': {'font_size_ui': 13, 'transform_y': 0.6}}
        self.timeline.write_text(json.dumps(document))
        plan, _ = self.plan()
        self.assertEqual((plan['draft_style']['subtitle']['font_size_ui'], plan['draft_style']['subtitle']['transform_y']),
                         (13, 0.6))
        self.assertNotIn('editor_y', plan['draft_style']['subtitle'])
        product = {'MUSE_FORCE_SUBTITLE_VISUAL': '1', 'MUSE_DEFAULT_SUBTITLE_VISUAL': json.dumps(PORTRAIT_VISUAL),
                   'MUSE_SUBTITLE_FONT_FAMILY': PRODUCT_FONT}
        with patch.dict(aa.os.environ, product):
            plan, _ = self.plan()
        self.assertEqual(plan['draft_style']['subtitle']['font_size_ui'], 13)
        self.assertFalse(plan['subtitle_font']['required'])
        with patch.dict(aa.os.environ, {**product, 'MUSE_LANDSCAPE_SUBTITLE_VISUAL': json.dumps(LANDSCAPE_VISUAL)}):
            plan, _ = self.plan()
        subtitle = plan['draft_style']['subtitle']
        self.assertEqual((subtitle['font_family'], subtitle['font_size_ui'], subtitle['border_width_ui']),
                         (PRODUCT_FONT, 5.5, 20))
        self.assertAlmostEqual(subtitle['transform_y'], 1 - 2 * 0.86)
        self.assertEqual((subtitle['auto_wrapping'], subtitle['max_line_width']), (False, 0.9))
        self.assertTrue(plan['subtitle_font']['required'])
        self.assertEqual(plan['subtitle_font']['requested'], PRODUCT_FONT)

    def test_native_readback_rejects_wrong_subtitle_size_or_position(self):
        plan, _ = self.plan()
        for change in ('size', 'position'):
            result, rows = self.saved(plan)
            cue = next(row for row in rows if row.get('id') == 'subtitle-0')
            if change == 'size':
                cue['attributes']['font_size'] = plan['draft_style']['subtitle']['font_size_ui'] + 1
            else:
                cue['layout']['position_y'] = 0
            result['full'] = rows
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'size or position'):
                aa.verify_readback(plan, result)

    def test_watermark_readback_reports_sizes_without_blocking_the_saved_candidate(self):
        (self.project / 'project_config.json').write_text(json.dumps({
            'project_bible': {'visual_medium': 'photorealistic'}}), encoding='utf-8')
        for selected, expected in ((None, 7), (6, 6), (8, 8)):
            document = json.loads(self.timeline.read_text())
            document['delivery']['visual_medium'] = 'photorealistic'
            document['delivery']['draft_style'] = ({} if selected is None else {
                'watermark': {'font_size_ui': selected}})
            self.timeline.write_text(json.dumps(document), encoding='utf-8')
            plan, _ = self.plan()
            self.assertEqual(plan['draft_style']['watermark']['font_size_ui'], expected)
            result, rows = self.saved(plan)
            result['watermark_segment_id'] = 'watermark'
            notice = {'id': 'watermark', 'type': 'text', 'attributes': {
                'content': json.dumps({'text': '内容由AI生成'}), 'font_size': expected},
                'timeline': {'start.ms': 0, 'duration.ms': plan['native_duration_us'] / 1000}}
            rows.append(notice)
            result['full'] = rows
            with self.subTest(selected=selected):
                verification = aa.verify_readback(plan, result)
                self.assertEqual(verification['watermark_font_size'], {
                    'status': 'matched', 'requested_font_size_ui': expected, 'saved_font_size_ui': expected})
                self.assertEqual(verification['warnings'], [])
            for actual, status in ((7 if expected != 7 else 6, 'mismatch'), (6.5, 'mismatch'),
                                   (None, 'unverified'), (True, 'unverified'), ('7', 'unverified'),
                                   (float('nan'), 'unverified'), (float('inf'), 'unverified')):
                notice['attributes']['font_size'] = actual
                with self.subTest(selected=selected, actual=actual):
                    verification = aa.verify_readback(plan, result)
                    self.assertEqual(verification['watermark_font_size'], {
                        'status': status, 'requested_font_size_ui': expected,
                        'saved_font_size_ui': actual if status == 'mismatch' else None})
                    self.assertEqual(len(verification['warnings']), 1)
                    self.assertIn('AI 内容标识字号', verification['warnings'][0])
                    json.dumps(verification, allow_nan=False)

    def test_generate_request_preserves_candidate_and_propagates_watermark_size_warnings(self):
        (self.project / 'project_config.json').write_text(json.dumps({
            'project_bible': {'visual_medium': 'photorealistic'}}), encoding='utf-8')
        document = json.loads(self.timeline.read_text())
        document['delivery']['visual_medium'] = 'photorealistic'
        self.timeline.write_text(json.dumps(document), encoding='utf-8')

        for actual, status in ((None, 'unverified'), (6, 'mismatch')):
            def save_native(arguments):
                plan = json.loads(Path(arguments[arguments.index('-PlanPath') + 1]).read_text(encoding='utf-8'))
                result, rows = self.saved(plan)
                notice = {'id': 'watermark', 'type': 'text', 'attributes': {
                    'content': json.dumps({'text': '内容由AI生成'})},
                    'timeline': {'start.ms': 0, 'duration.ms': plan['native_duration_us'] / 1000}}
                if actual is not None:
                    notice['attributes']['font_size'] = actual
                rows.append(notice)
                result.update(full=rows, watermark_segment_id='watermark',
                              draft_id=self.draft_id, runtime={'cli_version': 'fixture'})
                candidate = Path(plan['draft_path'])
                candidate.mkdir()
                self.save_content(plan)
                receipt = Path(arguments[arguments.index('-ResultPath') + 1])
                receipt.write_text(json.dumps(result), encoding='utf-8')
                return subprocess.CompletedProcess(arguments, 0, '', '')

            request = {**self.request, 'name_prefix': f'AA-{status}-'}
            with self.subTest(status=status), \
                    patch.dict(aa.os.environ, {'MUSE_JIANYING_POWERSHELL': sys.executable}), \
                    patch.object(aa, 'native_run', side_effect=save_native) as native:
                result = aa.generate_request(request, str(self.drafts))
                native.assert_called_once()
                self.assertTrue(result['success'])
                self.assertEqual(result['drafts_created'], 1)
                self.assertEqual(result['quality'], 'needs_review')
                candidate = result['drafts'][0]
                self.assertTrue(candidate['success'])
                self.assertEqual(candidate['quality'], 'needs_review')
                self.assertTrue((Path(candidate['path']) / 'draft_content.json').is_file())
                review = json.loads(Path(candidate['review_path']).read_text(encoding='utf-8'))
                self.assertEqual(review['status'], 'needs_review')
                self.assertEqual(result['verification']['watermark_font_size']['status'], status)
                self.assertEqual(review['verification'], result['verification'])
                warnings = [warning for warning in result['warnings'] if 'AI 内容标识字号' in warning]
                self.assertEqual(len(warnings), 1)
                self.assertIn(warnings[0], candidate['warnings'])
                self.assertIn(warnings[0], review['warnings'])
                self.assertFalse(result['editor_open_verified'])

    def test_overlay_report_retains_source_text_and_only_adds_selected_cues(self):
        selected = self.project / 'resolved.srt'
        selected.write_text('1\n00:00:01,201 --> 00:00:01,899\n五十二\n', encoding='utf-8')
        sha = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
        report = {'schema_version': 1, 'episode': '02', 'resolved_srt': str(selected),
                  'resolved_srt_sha256': sha(selected),
                  'sources': [{'shot': index, 'sha256': sha(path)}
                              for index, path in enumerate(self.sources, 1)],
                  'timeline_clips': json.loads(self.timeline.read_text())['clips'],
                  'overlay_cue_count': 1,
                  'retained_embedded': [{'cue_index': 1, 'shot': 1, 'text': '程昭宁',
                                         'start_seconds': .123, 'end_seconds': .789, 'editable': False}],
                  'warnings': ['画面文字由调用方核对']}
        path = self.project / 'report.json'
        path.write_text(json.dumps(report, ensure_ascii=False), encoding='utf-8')
        self.request.update(subtitle_srt=str(selected), subtitle_overlay_report=str(path))
        plan, stage = self.plan()
        self.assertEqual([cue['text'] for cue in plan['subtitles']], ['五十二'])
        self.assertFalse(plan['subtitle_overlay']['all_subtitles_editable'])
        self.assertEqual(plan['subtitle_overlay']['evidence_kind'], 'caller_declared')
        self.assertEqual((stage / 'subtitle-overlay-report.json').read_bytes(), path.read_bytes())
        result, _ = self.saved(plan)
        self.assertEqual(aa.verify_readback(plan, result)['subtitle_segments'], 1)
        self.sources[0].write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'source bytes'):
            self.plan()

    def test_complete_embedded_subtitles_allow_a_blank_overlay_without_claiming_editability(self):
        selected = self.project / 'empty.srt'
        selected.write_text('', encoding='utf-8')
        sha = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
        report = {'schema_version': 1, 'episode': '02', 'resolved_srt': str(selected),
                  'resolved_srt_sha256': sha(selected), 'original_srt': str(self.srt),
                  'original_srt_sha256': sha(self.srt), 'original_cue_count': 2,
                  'sources': [{'shot': index, 'sha256': sha(path)}
                              for index, path in enumerate(self.sources, 1)],
                  'timeline_clips': json.loads(self.timeline.read_text())['clips'],
                  'overlay_cue_count': 0, 'retained_cue_indexes': [1, 2],
                  'retained_embedded': [{'cue_index': index, 'editable': False} for index in (1, 2)],
                  'warnings': []}
        path = self.project / 'report.json'
        path.write_text(json.dumps(report, ensure_ascii=False), encoding='utf-8')
        self.request.update(subtitle_srt=str(selected), subtitle_overlay_report=str(path))
        plan, _ = self.plan()
        self.assertEqual(plan['subtitles'], [])
        self.assertFalse(plan['subtitle_overlay']['all_subtitles_editable'])
        result, _ = self.saved(plan)
        self.assertEqual(aa.verify_readback(plan, result)['subtitle_segments'], 0)
        self.srt.write_text('changed', encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'original subtitle hash'):
            self.plan()

    def test_landscape_and_other_ratios_ignore_even_missing_ending_inputs(self):
        music = self.project / 'background.mp3'
        music.write_bytes(b'independent BGM')
        for width, height in [(1920, 1080), (1080, 1080), (1440, 1080)]:
            with self.subTest(width=width, height=height):
                self.project.joinpath('project_config.json').write_text(json.dumps({
                    'project_bible': {'visual_medium': 'photorealistic'}}))
                document = json.loads(self.timeline.read_text())
                document['delivery'].update(visual_medium='photorealistic', width=width, height=height)
                self.timeline.write_text(json.dumps(document))
                request = {**self.request, 'ending_audio': str(self.project / 'missing-ending.mp3'),
                           'ending_effect': str(self.project / 'missing-ending.mp4'),
                           'bgm': str(music), 'bgm_role': 'music_only'}
                with patch.object(aa, 'ending_image', side_effect=AssertionError('No ending extraction')):
                    plan, _ = aa.prepare_plan(request, str(self.drafts))
                self.assertEqual(plan['delivery']['ending_duration_us'], 0)
                self.assertEqual(plan['native_duration_us'], plan['native_body_end_us'])
                self.assertTrue(plan['delivery']['add_watermark'])
                self.assertEqual(plan['native_bgm']['end_us'], plan['native_body_end_us'])
                for field in ('ending', 'ending_audio', 'ending_effect',
                              'native_ending', 'native_ending_audio', 'native_ending_effect'):
                    self.assertNotIn(field, plan)

    def test_portrait_adds_two_second_ending_even_for_animation_and_preserves_source_dimensions(self):
        document = json.loads(self.timeline.read_text())
        document['delivery'].update(width=1080, height=1920, fps=60)
        self.timeline.write_text(json.dumps(document))
        def image(source, selected_us, target):
            target.write_bytes(b'portrait final frame')
            return {'path': str(target), 'duration_us': 2_000_000}
        with patch.object(aa, 'ending_image', side_effect=image), \
                patch.object(aa, 'probe', return_value={'duration_us': 74_210_975,
                    'video_duration_us': 74_166_667, 'video': True, 'audio': True, 'width': 1440, 'height': 2562}):
            plan, _ = self.plan()
            self.assertEqual(plan['ratio'], '9:16')
            self.assertEqual(plan['delivery']['ending_duration_us'], 2_000_000)
            self.assertEqual(plan['native_duration_us'] - plan['native_body_end_us'], 2_000_000)
            self.assertFalse(plan['delivery']['add_watermark'])
            self.assertEqual((plan['videos'][0]['width'], plan['videos'][0]['height']), (1440, 2562))
            with self.assertRaisesRegex(ValueError, 'existing absolute file'):
                aa.prepare_plan({**self.request, 'ending_audio': str(self.project / 'missing.mp3')}, str(self.drafts))

    def test_retains_original_video_bytes_and_cloud_cue_times_without_wav(self):
        plan, stage = self.plan()
        self.assertEqual(plan['subtitles'], [
            {'start_us': 123000, 'end_us': 789000, 'text': '程昭宁'},
            {'start_us': 1201000, 'end_us': 1899000, 'text': '五十二'}])
        self.assertEqual(plan['audio_mode'], 'embedded')
        self.assertNotIn('ending', plan)
        self.assertEqual(list(stage.rglob('*.wav')), [])
        for source, row in zip(self.sources, plan['videos']):
            self.assertEqual(source.read_bytes(), Path(row['path']).read_bytes())
        result, _ = self.saved(plan)
        verification = aa.verify_readback(plan, result)
        self.assertTrue(verification['source_bytes_preserved'])
        self.assertFalse(verification['subtitle_times_preserved'])
        self.assertLessEqual(verification['subtitle_timing']['max_endpoint_offset_us'], 18_000)
        self.assertFalse(verification['editor_open_verified'])
        self.assertFalse(verification['listening_verified'])
        self.assertEqual(verification['watermark_font_size'], {'status': 'not_applicable'})
        self.assertEqual(verification['warnings'], [])

    def test_native_request_records_only_a_verified_local_episode_receipt(self):
        for problem in (None, 'missing-meta', 'external-reference'):
            with self.subTest(problem=problem):
                prefix = f'AA-{problem}-EP'
                request = {**self.request, 'name_prefix': prefix}

                def run(arguments):
                    plan = json.loads(Path(arguments[arguments.index('-PlanPath') + 1]).read_text(encoding='utf-8'))
                    output = Path(plan['draft_path'])
                    output.mkdir()
                    self.save_content(plan, problem=problem)
                    result, _ = self.saved(plan)
                    result.update(draft_id=self.draft_id, path=str(output), runtime={})
                    receipt = Path(arguments[arguments.index('-ResultPath') + 1])
                    receipt.write_text(json.dumps(result), encoding='utf-8')
                    return SimpleNamespace(returncode=0, stderr='')

                with patch.dict(aa.os.environ, {'MUSE_JIANYING_POWERSHELL': sys.executable}), \
                        patch.object(aa, 'native_run', side_effect=run):
                    if problem == 'external-reference':
                        with self.assertRaisesRegex(ValueError, '正文视频'):
                            aa.generate_request(request, str(self.drafts))
                        continue
                    result = aa.generate_request(request, str(self.drafts))
                self.assertTrue(result['success'])
                draft = result['drafts'][0]
                if problem is not None:
                    self.assertNotIn('episode_source_path', draft)
                    self.assertIn('无法核对本集的交付凭据', '\n'.join(result['warnings']))
                    continue
                receipt_path = Path(draft['episode_source_path'])
                self.assertEqual(receipt_path.resolve(), (self.drafts / (prefix + '02') / 'muse-episode-source.json').resolve())
                receipt = json.loads(receipt_path.read_text(encoding='utf-8'))
                self.assertEqual((receipt['version'], receipt['episode'], receipt['audio_mode']), (1, '02', 'embedded'))
                self.assertNotIn('master_audio_sha256', receipt)
                self.assertEqual(receipt['timeline_sha256'], aa.file_hash(self.timeline))
                self.assertEqual(receipt['subtitle_sha256'], aa.file_hash(self.srt))
                self.assertEqual(receipt['videos'], [
                    {'shot': shot, 'sha256': aa.file_hash(source)} for shot, source in enumerate(self.sources, 1)])
                self.assertEqual({row['path'] for row in receipt['files']}, {'draft_content.json', 'draft_meta_info.json'})
                self.assertTrue(all(row['sha256'] == aa.file_hash(Path(row['path'])) for row in receipt['materials']))

    def test_rejects_independent_audio_and_existing_draft_before_native_commands(self):
        for change in [{'audio': str(self.sources[0])}, {'audio_mode': 'independent'}]:
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'requires audio_mode=embedded'):
                aa.prepare_plan({**self.request, **change}, str(self.drafts))
        (self.drafts / 'AA-EP02').mkdir()
        with self.assertRaisesRegex(ValueError, 'already exists'):
            self.plan()

    def test_rejects_retimed_or_discontinuous_body(self):
        document = json.loads(self.timeline.read_text())
        for field, value in [('speed', 1.01), ('source_start_us', 200), ('start_us', 20)]:
            changed = copy.deepcopy(document)
            changed['clips'][0][field] = value
            self.timeline.write_text(json.dumps(changed))
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.plan()

    def test_native_readback_rejects_muted_retimed_shifted_or_replaced_body(self):
        plan, _ = self.plan()
        for field, value in [('volume', 0), ('speed', 1.01), ('start.ms', 1000), ('source', str(self.srt))]:
            result, rows = self.saved(plan)
            rows[1]['attributes'][field] = value
            result['full'] = rows
            with self.subTest(field=field), self.assertRaises(ValueError):
                aa.verify_readback(plan, result)
        result, rows = self.saved(plan)
        rows[1]['timeline']['start.ms'] = 100
        result['full'] = rows
        with self.assertRaisesRegex(ValueError, 'measured interval'):
            aa.verify_readback(plan, result)

    def test_readback_rejects_detached_unselected_audio_or_inserted_still(self):
        plan, _ = self.plan()
        for kind in ['audio', 'video']:
            result, rows = self.saved(plan)
            rows.append({'id': 'extra', 'type': kind, 'attributes': {}})
            if kind == 'video':
                next(row for row in rows if row['id'] == 'body-track')['attributes']['segments'].append('extra')
            result['full'] = rows
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                aa.verify_readback(plan, result)

    def test_nonfinite_native_times_and_unselected_overlay_text_are_not_verified(self):
        plan, _ = self.plan()
        for value in [float('nan'), float('inf'), -1, '123', True]:
            result, rows = self.saved(plan)
            rows[1]['timeline']['start.ms'] = value
            result['full'] = rows
            with self.subTest(value=value), self.assertRaises(ValueError):
                aa.verify_readback(plan, result)
        for kind in ['video', 'text']:
            result, rows = self.saved(plan)
            rows.append({'id': 'extra-overlay', 'type': kind, 'attributes': {}})
            result['full'] = rows
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                aa.verify_readback(plan, result)

    def test_bgm_must_remain_an_independent_source_with_its_selected_gain(self):
        bgm = self.project / 'music.mp3'
        bgm.write_bytes(b'pure music fixture')
        self.request.update(bgm=str(bgm), bgm_role='music_only')
        plan, _ = self.plan()
        result, rows = self.saved(plan)
        with self.assertRaisesRegex(ValueError, 'bgm segment was not saved'):
            aa.verify_readback(plan, result)
        result['bgm_segment_id'] = 'bgm'
        rows.extend([{'id': 'bgm', 'type': 'audio',
                      'attributes': {'source': plan['bgm']['path'], 'volume': plan['audio']['bgm_gain']},
                      'timeline': {'start.ms': 0, 'duration.ms': plan['bgm']['duration_us'] / 1000}},
                     {'id': 'music-track', 'type': 'track', 'attributes': {'segments': ['bgm']}}])
        result['timeline'].append(rows[-1])
        result['full'] = rows
        self.assertTrue(aa.verify_readback(plan, result)['independent_bgm_verified'])

    def test_spelling_or_time_changes_in_saved_subtitle_are_detected(self):
        plan, _ = self.plan()
        for change in ['text', 'time']:
            result, rows = self.saved(plan)
            cue = next(row for row in rows if row['id'] == 'subtitle-0')
            if change == 'text':
                cue['attributes']['content'] = json.dumps({'text': '程招宁'})
            else:
                cue['timeline']['duration.ms'] += 30
            result['full'] = rows
            with self.subTest(change=change), self.assertRaises(ValueError):
                aa.verify_readback(plan, result)

    def test_ending_stays_after_body_with_explicit_screen_blend_and_selected_fit(self):
        config = self.project / 'project_config.json'
        config.write_text(json.dumps({'project_bible': {'visual_medium': 'photorealistic'}}))
        document = json.loads(self.timeline.read_text())
        document['delivery']['visual_medium'] = 'photorealistic'
        document['delivery'].update(width=1080, height=1920)
        document['ending_effect_fit'] = 'stretch_to_window'
        self.timeline.write_text(json.dumps(document))
        effect, sound = self.project / 'effect.mp4', self.project / 'tail.mp3'
        effect.write_bytes(b'effect video')
        sound.write_bytes(b'ending sound')
        self.request.update(ending_effect=str(effect), ending_audio=str(sound))

        def image(source, selected_us, target):
            target.write_bytes(b'last decoded frame fixture')
            return {'path': str(target), 'duration_us': 2_000_000}

        metadata = SimpleNamespace(MixModeType=SimpleNamespace(**{
            '滤色': SimpleNamespace(value=SimpleNamespace(resource_id='6758325170760323597'))}))
        with patch.object(aa, 'ending_image', side_effect=image), \
                patch.dict(sys.modules, {'pyJianYingDraft': metadata}), \
                patch.object(aa, 'probe', return_value={'duration_us': 3_400_000, 'video': True, 'audio': True,
                                                      'width': 1080, 'height': 1920}):
            plan, _ = self.plan()
        self.assertEqual(plan['ending_effect']['source_duration_us'], 3_400_000)
        self.assertEqual(plan['ending_effect']['duration_us'], 2_000_000)
        self.assertEqual(plan['ending_effect']['speed'], 1.7)
        result, rows = self.saved(plan)
        for kind, node_type, gain in [('ending', 'video', 0), ('ending_audio', 'audio', 1), ('ending_effect', 'video', 0)]:
            identifier = kind
            row = {'id': identifier, 'type': node_type,
                   'attributes': {'source': plan[kind]['path'], 'volume': gain,
                                  'speed': plan[kind].get('speed', 1)},
                   'timeline': {'start.ms': 2000, 'duration.ms': plan[kind]['duration_us'] / 1000}}
            if node_type == 'video':
                row['attributes'].update(width=plan[kind]['width'], height=plan[kind]['height'], crop=[0, 0, 1, 1])
                row['layout'] = {'position_x': 0, 'position_y': 0, 'rotation': 0, 'scale_x': 1, 'scale_y': 1}
            rows.append(row)
            key = 'ending_image_segment_id' if kind == 'ending' else kind + '_segment_id'
            result[key] = identifier
            if kind == 'ending':
                next(row for row in result['timeline'] if row['id'] == 'body-track')['attributes']['segments'].append(identifier)
            else:
                result['timeline'].append({'id': kind + '-track', 'type': 'track', 'attributes': {'segments': [identifier]}})
        result['watermark_segment_id'] = 'watermark'
        rows.append({'id': 'watermark', 'type': 'text', 'attributes': {
                         'content': json.dumps({'text': '内容由AI生成'}),
                         'font_size': plan['draft_style']['watermark']['font_size_ui']},
                     'timeline': {'start.ms': 0, 'duration.ms': 4000}})
        result['events'] = [{'step': 'ending-effect-screen', 'arguments': [
            'draft', 'video', 'mix-mode', '--ref', plan['ref'], '--seg-id', 'ending_effect',
            '--resource', 'vimo://6758325170760323597', '--enable']}]
        result['full'] = rows
        self.assertTrue(aa.verify_readback(plan, result)['ending_effect_mix_mode']['command_applied'])
        result['events'] = []
        with self.assertRaisesRegex(ValueError, 'screen-blend command'):
            aa.verify_readback(plan, result)

    def test_readback_rejects_changed_canvas_crop_or_scale(self):
        plan, _ = self.plan()
        for change in ('canvas', 'crop', 'scale'):
            result, rows = self.saved(plan)
            if change == 'canvas':
                rows[0]['attributes'].update(width=1080, height=1920)
            elif change == 'crop':
                rows[1]['attributes']['crop'] = [.2, 0, .8, 1]
            else:
                rows[1]['layout']['scale_x'] = 12
            result['full'] = rows
            with self.subTest(change=change), self.assertRaises(ValueError):
                aa.verify_readback(plan, result)

    def test_native_subtitles_round_endpoints_instead_of_flooring_duration_twice(self):
        selected = aa.native_cue({'start_us': 3_060_000, 'end_us': 6_940_000, 'text': '原声'})
        self.assertEqual(selected['start_us'], 3_066_667)
        self.assertEqual(selected['end_us'], 6_933_334)
        self.assertEqual(selected['duration_us'], 3_866_667)
        with self.assertRaisesRegex(ValueError, 'shorter than one native frame'):
            aa.native_cue({'start_us': 1_000_000, 'end_us': 1_000_100, 'text': '啊'})

    def test_nonframe_body_boundaries_stay_continuous_and_subtitles_follow_source_offset(self):
        document = json.loads(self.timeline.read_text())
        document['clips'] = [{'shot': 1, 'start_us': 0, 'duration_us': 1_012_345},
                             {'shot': 2, 'start_us': 1_012_345, 'duration_us': 1_012_345}]
        document['body_end'] = 2.02469
        self.timeline.write_text(json.dumps(document))
        self.srt.write_text('1\n00:00:01,022 --> 00:00:01,100\n第二段原声\n', encoding='utf-8')
        originals = {p: aa.file_hash(p) for p in [self.timeline, self.srt, *self.sources]}
        plan, _ = self.plan()
        first, second = plan['native_videos']
        self.assertEqual(first['end_frame'], second['start_frame'])
        self.assertEqual((first['start_us'], first['duration_us']), (0, 1_000_000))
        self.assertEqual(second['end_frame'], 61)
        self.assertEqual(plan['native_subtitles'][0]['start_frame'], 30)
        self.assertEqual(plan['subtitles'][0]['start_us'], 1_022_000)
        result, rows = self.saved(plan)
        report = aa.verify_readback(plan, result)
        self.assertTrue(report['timeline_timing']['continuous_body_verified'])
        self.assertFalse(report['timeline_times_preserved'])
        self.assertFalse(report['timeline_timing']['source_retimed'])
        self.assertEqual(report['timeline_timing']['segments'][1]['requested_start_us'], 1_012_345)
        self.assertEqual(originals, {p: aa.file_hash(p) for p in originals})
        rows[2]['timeline']['start.ms'] += 34
        result['full'] = rows
        with self.assertRaises(ValueError):
            aa.verify_readback(plan, result)

    def test_nonframe_bgm_uses_native_span_and_reports_original_endpoint(self):
        bgm = self.project / 'music.mp3'
        bgm.write_bytes(b'music fixture')
        self.request.update(bgm=str(bgm), bgm_role='music_only')
        with patch.object(aa, 'probe', return_value={'duration_us': 1_012_345, 'video': True,
                                                   'audio': True, 'width': 1080, 'height': 1920}):
            plan, _ = self.plan()
        self.assertEqual(plan['bgm']['duration_us'], 1_012_345)
        self.assertEqual(plan['native_bgm']['duration_us'], 1_000_000)
        result, rows = self.saved(plan)
        result['bgm_segment_id'] = 'bgm'
        rows.append({'id': 'bgm', 'type': 'audio',
                     'attributes': {'source': plan['bgm']['path'], 'volume': plan['audio']['bgm_gain']},
                     'timeline': {'start.ms': 0, 'duration.ms': 1000}})
        result['timeline'].append({'id': 'music', 'type': 'track', 'attributes': {'segments': ['bgm']}})
        result['full'] = rows
        report = aa.verify_readback(plan, result)
        span = next(row for row in report['timeline_timing']['segments'] if row['kind'] == 'bgm')
        self.assertEqual((span['requested_end_us'], span['saved_end_us']), (1_012_345, 1_000_000))

    def test_muted_ending_effect_uses_video_stream_duration_without_aac_tail(self):
        self.project.joinpath('project_config.json').write_text(json.dumps({
            'project_bible': {'visual_medium': 'photorealistic'}}))
        document = json.loads(self.timeline.read_text())
        document['delivery']['visual_medium'] = 'photorealistic'
        document['delivery'].update(width=1080, height=1920)
        document['clips'] = [{'shot': 1, 'start_us': 0, 'duration_us': 1_012_345},
                             {'shot': 2, 'start_us': 1_012_345, 'duration_us': 1_012_345}]
        document['body_end'] = 2.02469
        self.timeline.write_text(json.dumps(document))
        effect = self.project / 'effect.mp4'
        effect.write_bytes(b'video with longer AAC tail')
        self.request['ending_effect'] = str(effect)
        sound = self.project / 'ending.mp3'
        sound.write_bytes(b'ending audio')
        self.request['ending_audio'] = str(sound)
        def image(source, selected_us, target):
            target.write_bytes(b'last frame')
            return {'path': str(target), 'duration_us': 2_000_000}
        metadata = SimpleNamespace(MixModeType=SimpleNamespace(**{
            '滤色': SimpleNamespace(value=SimpleNamespace(resource_id='6758325170760323597'))}))
        with patch.object(aa, 'ending_image', side_effect=image), \
                patch.dict(sys.modules, {'pyJianYingDraft': metadata}), \
                patch.object(aa, 'probe', side_effect=lambda path, **options: {
                    'duration_us': 2_000_000 if path.parent.name == 'video' else 1_020_000,
                    'video_duration_us': 2_000_000 if path.parent.name == 'video' else 1_000_000,
                    'video': True, 'audio': True, 'width': 1080, 'height': 1920}):
            plan, _ = self.plan()
        self.assertEqual(plan['ending_effect']['source_duration_us'], 1_000_000)
        self.assertEqual(plan['native_ending_effect']['duration_us'], 1_000_000)
        self.assertEqual(plan['native_ending_effect']['start_us'], plan['native_body_end_us'])
        self.assertEqual(plan['native_ending']['start_frame'], 61)
        self.assertEqual(plan['native_ending_audio']['start_frame'], 61)
        self.assertEqual(plan['native_ending_audio']['end_frame'], 92)
        self.assertEqual(plan['native_duration_us'], 4_033_334)

    def test_probe_keeps_stream_duration_separate_from_container_duration(self):
        payload = {'format': {'duration': '1.020000'}, 'streams': [
            {'codec_type': 'video', 'width': 1920, 'height': 1080,
             'duration_ts': 30000, 'time_base': '1/30000'}, {'codec_type': 'audio'}]}
        self.probe.stop()
        with patch.object(aa, 'media_program', return_value='ffprobe'), \
                patch.object(aa, 'media_run', return_value=SimpleNamespace(stdout=json.dumps(payload))):
            measured = aa.probe(self.sources[0])
        self.assertEqual(measured['duration_us'], 1_020_000)
        self.assertEqual(measured['video_duration_us'], 1_000_000)

    def test_srt_keeps_numeric_dialogue_and_does_not_interpolate_times(self):
        self.srt.write_text('1\n00:00:00,111 --> 00:00:00,555\n123\n\n'
                            '2\n00:00:00,600 --> 00:00:01,789\n答案是\n42\n', encoding='utf-8-sig')
        self.assertEqual(aa.parse_subtitles(self.srt), [
            {'start_us': 111000, 'end_us': 555000, 'text': '123'},
            {'start_us': 600000, 'end_us': 1789000, 'text': '答案是\n42'}])

    def test_uri_decoding_preserves_unicode_spaces_and_drive_prefix(self):
        self.assertEqual(aa.native_source_path('local:///C:/dir%20one/%E5%8E%9F%E7%89%87.mp4'), Path('C:/dir one/原片.mp4'))
        self.assertEqual(aa.native_source_path(self.sources[0].as_uri()), self.sources[0])
        self.assertEqual(aa.native_source_path(str(self.sources[0])), self.sources[0])

    def test_a_native_deadline_targets_the_owned_process_tree(self):
        process = Mock(pid=1042)
        process.communicate.side_effect = [subprocess.TimeoutExpired(['powershell'], 1), ('', '')]
        with patch.dict(aa.os.environ, {'SystemRoot': str(self.root), 'MUSE_JIANYING_TIMEOUT_SECONDS': '4'}), \
                patch.object(aa.subprocess, 'Popen', return_value=process), \
                patch.object(aa.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, '', '')) as kill:
            with self.assertRaisesRegex(ValueError, 'owned process tree was terminated'):
                aa.native_run(['powershell'])
        self.assertEqual(kill.call_args.args[0][-4:], ['/PID', '1042', '/T', '/F'])
        self.assertEqual(process.communicate.call_count, 2)


class AaLocalFontTests(unittest.TestCase):
    """Portrait product drafts bind the bundled font file after the native CLI saves them."""

    draft_id = AaDraftTests.draft_id
    save_content = AaDraftTests.save_content
    saved = AaDraftTests.saved

    def setUp(self):
        AaDraftTests.setUp(self)
        (self.project / 'project_config.json').write_text(json.dumps({
            'project_bible': {'visual_medium': 'photorealistic'}}), encoding='utf-8')
        document = json.loads(self.timeline.read_text())
        document['delivery'].update(visual_medium='photorealistic', width=1080, height=1920)
        self.timeline.write_text(json.dumps(document), encoding='utf-8')
        self.font, self.notice = font_fixture.managed_font(self.root / 'media/fonts', PRODUCT_FONT)
        visual = {'schema_version': 1, 'reference_width': 480, 'reference_height': 854,
                  'font_size_px': 46, 'outline_px': 1.25, 'center_y_ratio': 0.736747073,
                  'max_width_ratio': 0.9, 'font_family': PRODUCT_FONT}
        environment = patch.dict(aa.os.environ, {
            'MUSE_FORCE_SUBTITLE_VISUAL': '1', 'MUSE_DEFAULT_SUBTITLE_VISUAL': json.dumps(visual),
            'MUSE_FONTS_DIR': str(self.root / 'media/fonts'), 'MUSE_JIANYING_POWERSHELL': sys.executable})
        environment.start()
        self.addCleanup(environment.stop)
        self.request.update(ending=False)

    def native_save(self, arguments, *, change=None):
        """Write a readable saved project with editor-default subtitle fonts and a separate AI notice track."""
        plan = json.loads(Path(arguments[arguments.index('-PlanPath') + 1]).read_text(encoding='utf-8'))
        output = Path(plan['draft_path'])
        output.mkdir()
        content = self.save_content(plan)
        result, rows = self.saved(plan)
        texts, segments = [], []
        for index, cue in enumerate(plan['native_subtitles']):
            texts.append({'id': f'text-{index}', 'font_path': DEFAULT_FONT, 'font_resource_id': '7290',
                          'font_name': '系统', 'content': json.dumps({'text': cue['text'], 'styles': [
                              {'range': [0, len(cue['text'])], 'size': 11,
                               'font': {'id': '7290', 'path': DEFAULT_FONT}}]}, ensure_ascii=False)})
            segments.append({'id': f'subtitle-{index}', 'material_id': f'text-{index}',
                             'target_timerange': {'start': cue['start_us'], 'duration': cue['duration_us']}})
        notice = {'id': 'notice', 'content': json.dumps({'text': '内容由AI生成', 'styles': [
            {'range': [0, 6], 'size': 7, 'font': {'id': '7290', 'path': DEFAULT_FONT}}]}, ensure_ascii=False)}
        content['materials']['texts'] = [*texts, notice]
        content['tracks'] += [{'type': 'text', 'name': '', 'segments': segments},
                              {'type': 'text', 'name': '', 'segments': [{
                                  'id': 'watermark', 'material_id': 'notice',
                                  'target_timerange': {'start': 0, 'duration': plan['native_duration_us']}}]}]
        rows.append({'id': 'watermark', 'type': 'text', 'attributes': {
            'content': json.dumps({'text': '内容由AI生成'}), 'font_size': plan['draft_style']['watermark']['font_size_ui']},
            'timeline': {'start.ms': 0, 'duration.ms': plan['native_duration_us'] / 1000}})
        if change is not None:
            change(content)
        target = output / 'draft_content.json'
        target.write_text(json.dumps(content, ensure_ascii=False), encoding='utf-8')
        self.native_bytes = target.read_bytes()
        result.update(full=rows, watermark_segment_id='watermark', draft_id=self.draft_id, path=str(output),
                      runtime={'font_capability': {'status': 'postSaveLocalFile'}})
        Path(arguments[arguments.index('-ResultPath') + 1]).write_text(json.dumps(result), encoding='utf-8')
        return SimpleNamespace(returncode=0, stderr='')

    def generate(self, change=None, prefix='AA-FONT-'):
        with patch.object(aa, 'native_run', side_effect=lambda arguments: self.native_save(arguments, change=change)):
            return aa.generate_request({**self.request, 'name_prefix': prefix}, str(self.drafts))

    def test_plan_selects_the_manifest_verified_bundled_file(self):
        plan, _ = aa.prepare_plan(self.request, str(self.drafts))
        font = plan['subtitle_font']
        self.assertEqual((font['status'], font['binding'], font['source_path']),
                         ('localFilePending', 'local_file', str(self.font.resolve())))
        self.assertFalse(font['delivery_ready'])
        self.assertEqual(font['warnings'], [])
        self.assertFalse(any('字体' in warning for warning in plan['warnings']))

    def test_saved_candidate_is_bound_read_back_and_receipted(self):
        result = self.generate()
        self.assertTrue(result['success'], result.get('error'))
        self.assertEqual((result['drafts_created'], result['quality']), (1, 'needs_review'))
        candidate = result['drafts'][0]
        font = candidate['subtitle_font']
        draft = Path(candidate['path'])
        retained = (draft / 'Resources/fonts/ZhuqueFangsong-Regular.ttf').resolve()
        self.assertEqual((font['status'], font['delivery_ready'], font['binding_verified']), ('localFileBound', True, True))
        self.assertEqual(font['path'], retained.as_posix())
        self.assertEqual(retained.read_bytes(), self.font.read_bytes())
        self.assertEqual(Path(font['license_path']).read_bytes(), self.notice.read_bytes())
        self.assertEqual(font['native_patch']['matched_by'], 'segment_id')
        self.assertEqual(font['native_patch']['material_fields'], ['font_path', 'font_resource_id'])
        self.assertIn('font_name', font['native_patch']['other_font_fields'])
        content = json.loads((draft / 'draft_content.json').read_text(encoding='utf-8'))
        texts = {row['id']: row for row in content['materials']['texts']}
        for index in range(2):
            material = texts[f'text-{index}']
            spans = json.loads(material['content'])['styles']
            self.assertEqual([span['font'] for span in spans], [{'id': '', 'path': font['path']}])
            self.assertEqual((material['font_path'], material['font_resource_id'], material['font_name']),
                             (font['path'], '', '系统'))
        before = json.loads(self.native_bytes)
        self.assertEqual(texts['notice'], next(row for row in before['materials']['texts'] if row['id'] == 'notice'))
        self.assertEqual([track.get('name') for track in content['tracks'] if track['type'] == 'text'], ['', 'AI内容标识'])
        self.assertEqual(content['materials']['videos'], before['materials']['videos'])
        self.assertEqual([track for track in content['tracks'] if track['type'] == 'video'],
                         [track for track in before['tracks'] if track['type'] == 'video'])
        review_path = Path(candidate['review_path'])
        review = json.loads(review_path.read_text(encoding='utf-8'))
        self.assertEqual(review['status'], 'needs_review')
        self.assertEqual(review['subtitle_font'], font)
        self.assertEqual(review['runtime']['font_capability']['status'], 'postSaveLocalFile')
        receipt = json.loads(Path(candidate['episode_source_path']).read_text(encoding='utf-8'))
        self.assertEqual(receipt['subtitle_font']['status'], 'localFileBound')
        self.assertEqual(receipt['subtitle_font']['review_sha256'], hashlib.sha256(review_path.read_bytes()).hexdigest())
        self.assertIn(font['path'], [Path(row['path']).as_posix() for row in receipt['materials']])
        self.assertIn('muse-review.json', [row['path'] for row in receipt['files']])

    def test_unmatched_native_ids_fall_back_to_cue_text_and_start(self):
        def rename(content):
            for track in content['tracks']:
                for segment in track['segments']:
                    if segment.get('id', '').startswith('subtitle-'):
                        segment['id'] = 'native-' + segment['id']
        result = self.generate(rename)
        self.assertTrue(result['success'], result.get('error'))
        self.assertEqual(result['drafts'][0]['subtitle_font']['native_patch']['matched_by'], 'text_and_start')

    def test_unbindable_saved_projects_keep_an_unchanged_repair_candidate(self):
        def foreign_text(content):
            rename = content['tracks'][-2]['segments'][0]
            rename['id'] = 'native-0'
            material = content['materials']['texts'][0]
            material['content'] = json.dumps({'text': '别的字', 'styles': [{'range': [0, 3]}]}, ensure_ascii=False)

        def shared_track(content):
            notice = content['tracks'].pop()
            content['tracks'][-1]['segments'] += notice['segments']

        def no_styles(content):
            content['materials']['texts'][0]['content'] = json.dumps({'text': '程昭宁', 'styles': []}, ensure_ascii=False)

        def extra_text(content):
            content['tracks'][-1]['segments'].append({'id': 'stray', 'material_id': 'notice',
                                                      'target_timerange': {'start': 0, 'duration': 1}})
        for name, change, status in (('opaque', 'opaque', 'savedContentOpaque'), ('foreign', foreign_text, 'bindingFailed'),
                                     ('shared', shared_track, 'bindingFailed'), ('styles', no_styles, 'bindingFailed'),
                                     ('extra', extra_text, 'bindingFailed')):
            with self.subTest(name=name):
                prefix = f'AA-{name}-'
                result = self.generate_opaque(prefix) if change == 'opaque' else self.generate(change, prefix)
                candidate = result['drafts'][0]
                self.assertFalse(result['success'])
                self.assertEqual((result['drafts_created'], result['quality']), (0, 'needs_repair'))
                self.assertTrue(candidate['saved'])
                self.assertIn(candidate['path'], result['error'])
                self.assertEqual(candidate['subtitle_font']['status'], status)
                self.assertFalse(candidate['subtitle_font']['delivery_ready'])
                self.assertEqual((Path(candidate['path']) / 'draft_content.json').read_bytes(), self.native_bytes)
                review = json.loads(Path(candidate['review_path']).read_text(encoding='utf-8'))
                self.assertEqual((review['status'], review['subtitle_font']['status']), ('needs_repair', status))
                self.assertTrue(any('禁止交付' in warning for warning in candidate['warnings']))

    def generate_opaque(self, prefix):
        def save(arguments):
            completed = self.native_save(arguments)
            plan = json.loads(Path(arguments[arguments.index('-PlanPath') + 1]).read_text(encoding='utf-8'))
            target = Path(plan['draft_path']) / 'draft_content.json'
            target.write_bytes(b'opaque native format')
            self.native_bytes = target.read_bytes()
            return completed
        with patch.object(aa, 'native_run', side_effect=save):
            return aa.generate_request({**self.request, 'name_prefix': prefix}, str(self.drafts))

    def test_missing_bundled_family_stays_unsupported(self):
        font_fixture.managed_font(self.root / 'media/fonts', 'Another Family')
        plan, _ = aa.prepare_plan(self.request, str(self.drafts))
        self.assertEqual(plan['subtitle_font']['status'], 'backendUnsupported')
        self.assertNotIn('binding', plan['subtitle_font'])
        self.assertTrue(any('随包字体目录' in warning for warning in plan['warnings']))

    def test_landscape_product_draft_is_bound_at_the_landscape_position(self):
        document = json.loads(self.timeline.read_text())
        document['delivery'].update(width=1920, height=1080, draft_style={'subtitle': {'font_size_ui': 7}})
        self.timeline.write_text(json.dumps(document), encoding='utf-8')
        with patch.dict(aa.os.environ, {'MUSE_LANDSCAPE_SUBTITLE_VISUAL': json.dumps(LANDSCAPE_VISUAL),
                                       'MUSE_SUBTITLE_FONT_FAMILY': PRODUCT_FONT}):
            result = self.generate(prefix='AA-LANDSCAPE-')
        self.assertTrue(result['success'], result.get('error'))
        candidate = result['drafts'][0]
        self.assertEqual(candidate['subtitle_font']['status'], 'localFileBound')
        review = json.loads(Path(candidate['review_path']).read_text(encoding='utf-8'))
        subtitle = review['draft_style']['subtitle']
        self.assertEqual((subtitle['font_size_ui'], subtitle['font_family']), (5.5, PRODUCT_FONT))
        self.assertAlmostEqual((1 - subtitle['transform_y']) / 2, 0.86)
        self.assertNotIn('editor_y', subtitle)


if __name__ == '__main__':
    unittest.main()
