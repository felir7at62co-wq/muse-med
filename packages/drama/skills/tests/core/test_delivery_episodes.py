"""Offline delivery assembly with canonical two-, three-, and four-digit episode IDs."""
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


SCRIPT = (Path(__file__).resolve().parents[2] /
          'skills/tweet-drama-delivery/scripts/assemble_delivery.py')


class DeliveryEpisodeTests(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location('delivery_episode_tests', SCRIPT)
        self.delivery = importlib.util.module_from_spec(spec)
        with patch.object(sys, 'path', sys.path.copy()):
            spec.loader.exec_module(self.delivery)
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.project = Path(temporary.name).resolve()
        self.config = self.project / '_probe/delivery-config'
        self.config.mkdir(parents=True)
        episodes = (1, 14, 140, 1000, 9999)
        self.masters = {}
        for episode in episodes:
            self.masters[episode] = self.write(f'export/{episode}.mp4', f'master for episode {episode}'.encode())
        self.write('assets/lead_m.png', b'male fixture')
        self.write('assets/lead_f.png', b'female fixture')
        self.write('source/original/script.txt', b'original script')
        self.write('_probe/delivery-config/简介.txt', '简介'.encode())
        for name, data in {
            '_confirmed_episodes.json': {'confirmed': [{'episode': ep} for ep in episodes]},
            'confirmed-films.json': {'films': {f'{ep:02d}': f'export/{ep}.mp4' for ep in episodes}},
            'film-reviews.json': {'films': {f'{ep:02d}': self.review_entry(ep) for ep in episodes}},
            '主角.json': {'male': ['lead_m.png'], 'female': ['lead_f.png']},
        }.items():
            (self.config / name).write_text(json.dumps(data), encoding='utf-8')

    def review_entry(self, episode, **overrides):
        entry = {
            'source': f'export/{episode}.mp4',
            'sha256': hashlib.sha256(self.masters[episode].read_bytes()).hexdigest(),
            'reviewed': True,
            'reviewed_at': '2026-10-30 12:00',
            'picture': 'ok', 'audio': 'ok', 'subtitle': 'ok', 'spec': 'ok',
            'issues': [],
        }
        entry.update(overrides)
        return entry

    def write(self, relative, data):
        path = self.project / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def rewrite_reviews(self, films):
        (self.config / 'film-reviews.json').write_text(json.dumps({'films': films}), encoding='utf-8')

    def test_editor_draft_after_delivery(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        library = Path(temporary.name).resolve()
        local = self.project / "app"
        settings = "app/JianyingPro/User Data/Config/globalSetting"
        self.write(settings, f"[General]\ncurrentCustomDraftPath={library.as_posix()}\n".encode())
        self.assertEqual(self.delivery.editor_library(local), library)
        self.write("project_config.json", json.dumps({"project_bible": {"title": "裴总，你女儿长了乌鸦嘴"}}).encode())
        master = self.write("ep01/01_可交付视频/第01集.mp4", self.masters[1].read_bytes())
        digest = hashlib.sha256(master.read_bytes()).hexdigest()
        draft = self.project / "ep01/02_剪映草稿/candidate"
        draft.mkdir(parents=True)
        files = []
        for name in ("draft_meta_info.json", "draft_content.json"):
            (draft / name).write_bytes(b"{}")
            files.append({"path": name, "sha256": hashlib.sha256(b"{}").hexdigest()})
        media = self.write("ep01/clip.mp4", b"clip")
        proof = json.dumps({"episode": "01", "files": files, "materials": [{"path": str(media)}]}).encode()
        (draft / "muse-episode-source.json").write_bytes(proof)
        receipt = {"version": 1, "status": "candidate", "episode": "01", "video": str(master), "draft": str(draft),
                   "sha256": digest, "draft_source_sha256": hashlib.sha256(proof).hexdigest()}
        self.write("ep01/成片与草稿回执.json", json.dumps(receipt).encode())
        mapping = self.config / "confirmed-films.json"
        mapping.write_text(json.dumps({"films": {"01": str(master)}}), encoding="utf-8")
        with patch.object(sys, "platform", "win32"), patch.object(self.delivery, "editor_library", return_value=library):
            self.write("ep01/成片与草稿回执.json", json.dumps({
                **receipt, "speech_pending": ["待核对字幕"],
            }).encode())
            report = self.assemble(1, local)
            self.assertIn("待人工复核", report["editor_draft_warning"])
            self.assertIn("待核对字幕", str(report["review"]["reminders"]))
            self.assertEqual(report["film"]["sha256"], digest)
            self.assertEqual((self.project / "delivery/00成片/01.mp4").read_bytes(), master.read_bytes())
            self.assertFalse(list(library.iterdir()))
            self.write("ep01/成片与草稿回执.json", json.dumps(receipt).encode())
            (draft / "draft_content.json").write_bytes(b"changed")
            self.assertIn("归档后草稿已变化", self.assemble(1, local)["editor_draft_warning"])
            self.assertFalse(list(library.iterdir()))
            (draft / "draft_content.json").write_bytes(b"{}")
            report = self.assemble(1, local)
            target = library / "裴总，你女儿长了乌鸦嘴第1集"
            self.assertEqual(report["editor_draft"], str(target))
            meta = json.loads((target / "draft_meta_info.json").read_bytes())
            self.assertEqual(meta["draft_name"], target.name)
            self.assertEqual(Path(meta["draft_fold_path"]), target)
            self.assertEqual((draft / "draft_meta_info.json").read_bytes(), b"{}")
            content = target / "draft_content.json"
            content.write_bytes(b"manual edit")
            self.assertEqual(self.assemble(1, local)["editor_draft"], str(target))
            self.assertEqual(list(library.iterdir()), [target])
            (target / ".muse-delivery.json").unlink()
            self.assertIn("未覆盖", self.assemble(1, local)["editor_draft_warning"])
            self.assertEqual(content.read_bytes(), b"manual edit")
            media.unlink()
            self.assertIn("素材", self.assemble(1, local)["editor_draft_warning"])
            self.assertTrue((self.project / "delivery/00成片/01.mp4").is_file())

    def assemble(self, episode, local=None):
        argv = ['assemble_delivery.py', '--project', str(self.project), '--episode', str(episode)]
        output = io.StringIO()
        with patch.object(sys, 'argv', argv), \
                patch.dict(os.environ, {"LOCALAPPDATA": str(local)} if local else {}, clear=True), \
                patch.object(self.delivery, 'find_ffprobe', return_value=None), \
                contextlib.redirect_stdout(output), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(self.delivery.main(), 0)
        return json.loads(output.getvalue().split('<<<ASSEMBLY_REPORT>>>')[1]
                          .split('<<<END_ASSEMBLY_REPORT>>>')[0])

    def assemble_failure(self, episode):
        argv = ['assemble_delivery.py', '--project', str(self.project), '--episode', str(episode)]
        stderr = io.StringIO()
        with patch.object(sys, 'argv', argv), \
                patch.dict(os.environ, {}, clear=True), \
                patch.object(self.delivery, 'find_ffprobe', return_value=None), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(stderr):
            with self.assertRaises(SystemExit) as raised:
                self.delivery.main()
        self.assertEqual(raised.exception.code, 2)
        return stderr.getvalue()

    def assemble_notice(self, episode):
        """组装成功：返回 (report, 完整 stdout)，供提示性钩子断言。"""
        argv = ['assemble_delivery.py', '--project', str(self.project), '--episode', str(episode)]
        output = io.StringIO()
        with patch.object(sys, 'argv', argv), \
                patch.dict(os.environ, {}, clear=True), \
                patch.object(self.delivery, 'find_ffprobe', return_value=None), \
                contextlib.redirect_stdout(output), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(self.delivery.main(), 0)
        text = output.getvalue()
        report = json.loads(text.split('<<<ASSEMBLY_REPORT>>>')[1].split('<<<END_ASSEMBLY_REPORT>>>')[0])
        return report, text

    def films(self):
        return {path.name: path.read_bytes()
                for path in (self.project / 'delivery/00成片').iterdir()}

    def test_partial_copy_leaves_existing_delivered_film_intact(self):
        self.assemble(14)
        old = self.films()['14.mp4']
        copy = self.delivery.shutil.copy2

        def partial_copy(source, destination):
            if Path(source) != self.masters[14]:
                return copy(source, destination)
            Path(destination).write_bytes(b'partial copy')
            raise OSError('simulated interrupted write')

        with patch.object(self.delivery.shutil, 'copy2', side_effect=partial_copy):
            self.assertIn('simulated interrupted write', self.assemble_failure(14))
        self.assertEqual(self.films(), {'14.mp4': old})
        self.assertEqual(list((self.project / 'delivery').glob('.muse-publish-*')), [])

    def test_old_writer_cannot_overwrite_an_episode_after_approval_changes(self):
        self.assemble(14)
        old = self.films()['14.mp4']
        replacement = self.write('export/14-fix.mp4', b'new reviewed version')
        copy = self.delivery.shutil.copy2
        approval = self.config / 'confirmed-films.json'
        new_entry = {'source': 'export/14-fix.mp4', 'sha256': hashlib.sha256(replacement.read_bytes()).hexdigest()}

        def change_after_copy(source, destination):
            result = copy(source, destination)
            if Path(source) == self.masters[14]:
                approval.write_text(json.dumps({'films': {'14': new_entry}}), encoding='utf-8')
            return result

        with patch.object(self.delivery.shutil, 'copy2', side_effect=change_after_copy):
            self.assertIn('确认映射已更新', self.assemble_failure(14))
        self.assertEqual(self.films(), {'14.mp4': old})
        report = self.assemble(14)
        self.assertEqual(report['film']['sha256'], new_entry['sha256'])
        self.assertEqual(self.films(), {'14.mp4': replacement.read_bytes()})

    def test_rejects_new_bytes_at_a_previously_approved_path(self):
        accepted_hash = self.assemble(14)['film']['sha256']
        old = self.films()['14.mp4']
        approval = self.config / 'confirmed-films.json'
        approval.write_text(json.dumps({'films': {'14': {'source': 'export/14.mp4', 'sha256': accepted_hash}}}),
                            encoding='utf-8')
        self.masters[14].write_bytes(b'unreviewed render at the same path')
        self.assertIn('确认的 SHA-256 不符', self.assemble_failure(14))
        self.assertEqual(self.films(), {'14.mp4': old})

    def test_a_confirmed_version_with_pending_review_is_assembled_with_a_reminder(self):
        digest = self.review_entry(14)["sha256"]
        path = f"_probe/delivery-config/episode-reviews/14/{digest}.json"
        state = {"version": 1, "episode": "14", "sha256": digest, "status": "needs_review", "pending": ["00:01 做饭了／啦"]}
        self.write(path, json.dumps(state).encode())
        report, text = self.assemble_notice(14)
        self.assertIn("[复核提醒]", text)
        self.assertTrue(any("做饭了／啦" in reminder for reminder in report["review"]["reminders"]))
        self.assertIn("14.mp4", self.films())
        self.write(path, json.dumps({**state, "status": "verified", "pending": []}).encode())
        report, text = self.assemble_notice(14)
        self.assertEqual(report["review"]["reminders"], [])
        self.assertNotIn("[复核提醒]", text)

    def test_confirmed_wrong_episode_and_double_subtitle_are_reported_as_reminders(self):
        for defect in ("double_subtitle", "wrong_episode"):
            row = self.review_entry(14, issues=[{"item": defect, "status": "confirmed", "time": "00:02"}])
            self.rewrite_reviews({"14": row})
            report, text = self.assemble_notice(14)
            self.assertTrue(any(defect in reminder for reminder in report["review"]["reminders"]))
            self.assertIn("[复核提醒]", text)
            self.assertIn("14.mp4", self.films())
        self.rewrite_reviews({"14": self.review_entry(14)})
        report, _ = self.assemble_notice(14)
        self.assertEqual(report["review"]["reminders"], [])

    def test_candidate_needs_only_current_receipt_and_never_publishes(self):
        (self.config / "confirmed-films.json").unlink()
        (self.config / "_confirmed_episodes.json").unlink()
        video = self.write("视频/第14集/01_可交付视频/第14集.mp4", b"candidate")
        receipt = self.write("视频/第14集/成片与草稿回执.json", json.dumps({
            "status": "candidate", "episode": "14", "video": str(video),
            "sha256": hashlib.sha256(video.read_bytes()).hexdigest(), "speech_pending": ["00:02 待听校"],
        }).encode())
        output = io.StringIO()
        with patch.object(sys, "argv", ["assemble_delivery.py", "--project", str(self.project),
                         "--episode", "14", "--candidate-receipt", str(receipt)]), contextlib.redirect_stdout(output):
            self.assertEqual(self.delivery.main(), 0)
        self.assertEqual(json.loads(output.getvalue())["pending"], ["00:02 待听校"])
        self.assertFalse((self.project / "delivery").exists())

    def test_episode_140_can_be_reassembled_without_replacing_episode_14(self):
        self.assemble(14)
        self.assemble(140)
        self.masters[140] = self.write('export/140.mp4', b'updated episode 140')
        self.rewrite_reviews({'140': self.review_entry(140)})
        report = self.assemble(140)
        self.assertEqual(report['episode'], 140)
        self.assertEqual(report['film']['name'], '140.mp4')
        self.assertEqual(self.films(), {
            '14.mp4': b'master for episode 14',
            '140.mp4': b'updated episode 140',
        })

    def test_four_digit_episodes_survive_later_assembly_and_keep_full_ids(self):
        for episode in (1000, 9999, 1, 140):
            with self.subTest(episode=episode):
                report = self.assemble(episode)
                self.assertEqual(report['film']['name'], f'{episode:02d}.mp4')
        self.assertEqual(self.films(), {
            f'{episode:02d}.mp4': f'master for episode {episode}'.encode()
            for episode in (1, 140, 1000, 9999)
        })
        self.assertEqual({row['name'] for row in report['sections']['00成片']['files']},
                         set(self.films()))

    def test_noncanonical_film_names_block_assembly_without_changing_files(self):
        self.assemble(14)
        for name in ('1.mp4', '00.mp4', '0140.mp4', '10000.mp4', '140.mp4.bak', '140x.mp4'):
            with self.subTest(name=name):
                stray = self.write(f'delivery/00成片/{name}', b'preserve unrecognized file')
                before = self.films()
                with self.assertRaises(SystemExit) as raised:
                    self.assemble(140)
                self.assertEqual(raised.exception.code, 2)
                self.assertEqual(self.films(), before)
                stray.unlink()

    def test_out_of_range_episode_fails_before_gate_or_output_creation(self):
        for episode in (0, 10000):
            with self.subTest(episode=episode), \
                    patch.object(self.delivery, 'check_gate', side_effect=AssertionError('invalid episode reached gate')):
                with self.assertRaises(SystemExit) as raised:
                    self.assemble(episode)
                self.assertEqual(raised.exception.code, 2)
                self.assertFalse((self.project / 'delivery').exists())

    def test_report_carries_the_bound_film_review(self):
        report = self.assemble(14)
        review = report['review']
        self.assertTrue(review['registered'])
        entry = review['entry']
        self.assertEqual(entry['source'], 'export/14.mp4')
        self.assertEqual(entry['sha256'], self.review_entry(14)['sha256'])
        self.assertTrue(entry['reviewed'])
        self.assertEqual(entry['picture'], 'ok')

    def test_nul_review_source_is_advisory_even_when_resolve_accepts_it(self):
        self.rewrite_reviews({'14': self.review_entry(14, source='export/invalid\0.mp4')})
        real_resolve = Path.resolve

        def weak_resolve(path, *args, **kwargs):
            if '\0' in str(path):
                return path
            return real_resolve(path, *args, **kwargs)

        before = self.masters[14].read_bytes()
        with patch.object(Path, 'resolve', weak_resolve):
            report, text = self.assemble_notice(14)
        self.assertFalse(report['review']['registered'])
        self.assertIn('source 无法解析（ValueError）', text)
        self.assertNotIn('\0', text)
        self.assertEqual(self.masters[14].read_bytes(), before)
        self.assertEqual(self.films()['14.mp4'], before)

    def test_invalid_unicode_review_source_assembles_with_utf8_notice_and_unchanged_master(self):
        self.rewrite_reviews({'14': self.review_entry(14, source='export/invalid\udcff.mp4')})
        before = self.masters[14].read_bytes()
        argv = ['assemble_delivery.py', '--project', str(self.project), '--episode', '14']
        with io.TextIOWrapper(io.BytesIO(), encoding='utf-8', errors='strict') as output:
            with patch.object(sys, 'argv', argv), patch.dict(os.environ, {}, clear=True), \
                    patch.object(self.delivery, 'find_ffprobe', return_value=None), \
                    contextlib.redirect_stdout(output), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(self.delivery.main(), 0)
            output.seek(0)
            text = output.read()
        report = json.loads(text.split('<<<ASSEMBLY_REPORT>>>')[1].split('<<<END_ASSEMBLY_REPORT>>>')[0])
        self.assertFalse(report['review']['registered'])
        self.assertIn('source 无法解析（UnicodeEncodeError）', text)
        self.assertEqual(self.masters[14].read_bytes(), before)
        self.assertEqual(self.films()['14.mp4'], before)

    def test_missing_registration_assembles_with_notice(self):
        self.rewrite_reviews({k: v for k, v in self.delivery_reviews().items() if k != '14'})
        report, text = self.assemble_notice(14)
        self.assertFalse(report['review']['registered'])
        self.assertIn('没有成片审查登记', text)
        self.assertIn('video-review', text)
        self.assertEqual(self.films(), {'14.mp4': b'master for episode 14'})

    def test_missing_reviews_file_assembles_with_notice(self):
        (self.config / 'film-reviews.json').unlink()
        report, text = self.assemble_notice(14)
        self.assertFalse(report['review']['registered'])
        self.assertIn('没有成片审查登记', text)
        self.assertEqual(self.films(), {'14.mp4': b'master for episode 14'})

    def test_incomplete_review_entry_assembles_with_notice(self):
        for overrides, hint in (({'reviewed': False}, 'reviewed 不是 true'), ({'sha256': 'abcd'}, 'sha256 缺失'),
                                ({'sha256': None}, 'sha256 缺失'), ({'source': ''}, 'source 缺失')):
            with self.subTest(overrides=overrides):
                self.rewrite_reviews({'14': self.review_entry(14, **overrides)})
                report, text = self.assemble_notice(14)
                self.assertFalse(report['review']['registered'])
                self.assertIn(hint, text)
                self.assertEqual(self.films(), {'14.mp4': b'master for episode 14'})

    def test_malformed_review_dimensions_remain_advisory(self):
        for value in ([], {}, ["ok"]):
            with self.subTest(value=value):
                self.rewrite_reviews({'14': self.review_entry(14, audio=value)})
                report, text = self.assemble_notice(14)
                self.assertFalse(report['review']['registered'])
                self.assertIn('audio', text)
                self.assertEqual(self.films(), {'14.mp4': b'master for episode 14'})

    def test_invalid_utf8_review_remains_advisory(self):
        (self.config / 'film-reviews.json').write_bytes(b'\xff')
        report, text = self.assemble_notice(14)
        self.assertFalse(report['review']['registered'])
        self.assertIn('不可读', text)
        self.assertEqual(self.films(), {'14.mp4': b'master for episode 14'})

    def test_invalid_review_source_remains_advisory(self):
        for source in ('\0', '\ud800'):
            with self.subTest(source=source):
                self.rewrite_reviews({'14': self.review_entry(14, source=source)})
                report, text = self.assemble_notice(14)
                self.assertFalse(report['review']['registered'])
                self.assertIn('source 无法解析', text)
                self.assertEqual(self.films(), {'14.mp4': b'master for episode 14'})

    def test_review_bound_to_a_different_master_source_assembles_with_notice(self):
        self.rewrite_reviews({'14': self.review_entry(14, source='export/1.mp4')})
        report, text = self.assemble_notice(14)
        self.assertFalse(report['review']['registered'])
        self.assertIn('与本次母版不一致', text)
        self.assertEqual(self.films(), {'14.mp4': b'master for episode 14'})

    def test_uppercase_sha256_registration_is_accepted(self):
        self.rewrite_reviews({'14': self.review_entry(14, sha256=self.review_entry(14)['sha256'].upper())})
        report = self.assemble(14)
        self.assertTrue(report['review']['registered'])
        self.assertEqual(report['film']['name'], '14.mp4')

    def test_bom_prefixed_review_registration_is_accepted(self):
        data = json.dumps({'films': {'14': self.review_entry(14)}}, ensure_ascii=False)
        (self.config / 'film-reviews.json').write_bytes('﻿'.encode('utf-8') + data.encode('utf-8'))
        report = self.assemble(14)
        self.assertTrue(report['review']['registered'])
        self.assertEqual(report['film']['name'], '14.mp4')

    def test_noncanonical_mapped_master_path_assembles(self):
        self.write('export/sub/placeholder.txt', b'fixture')
        (self.config / 'confirmed-films.json').write_text(
            json.dumps({'films': {'14': 'export/sub/../14.mp4'}}), encoding='utf-8')
        self.rewrite_reviews({'14': self.review_entry(14, source='export/sub/../14.mp4')})
        report = self.assemble(14)
        self.assertTrue(report['review']['registered'])
        self.assertEqual(report['film']['name'], '14.mp4')
        self.assertEqual(self.films(), {'14.mp4': b'master for episode 14'})

    def test_tampered_master_assembles_with_stale_review_notice(self):
        self.masters[14] = self.write('export/14.mp4', b'tampered master for episode 14')
        report, text = self.assemble_notice(14)
        self.assertFalse(report['review']['registered'])
        self.assertIn('SHA-256 与当前母版字节不一致', text)
        self.assertEqual(self.films(), {'14.mp4': b'tampered master for episode 14'})

    def test_unverified_dimension_assembles_with_notice(self):
        self.rewrite_reviews({'14': self.review_entry(14, audio='unverified')})
        report, text = self.assemble_notice(14)
        self.assertFalse(report['review']['registered'])
        self.assertIn('unverified', text)
        self.assertEqual(self.films(), {'14.mp4': b'master for episode 14'})

    def test_review_with_issues_assembles_and_is_reported(self):
        entry = self.review_entry(14, audio='issues',
                                  issues=[{'item': 'bgm_volume', 'time': '00:12-00:18',
                                           'detail': '实测 BGM 增益过低', 'fix': '提高增益后重渲'}])
        self.rewrite_reviews({'14': entry})
        report = self.assemble(14)
        self.assertTrue(report['review']['registered'])
        self.assertEqual(report['review']['entry']['audio'], 'issues')
        self.assertEqual(report['review']['entry']['issues'][0]['item'], 'bgm_volume')
        self.assertEqual(self.films(), {'14.mp4': b'master for episode 14'})

    def delivery_reviews(self):
        return {f'{episode:02d}': self.review_entry(episode) for episode in (1, 14, 140, 1000, 9999)}


if __name__ == '__main__':
    unittest.main()
