"""Offline regression cases for the per-episode coverage and paid-work gate."""

import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "skills" / "tweet-drama-core" / "scripts"))
from episode_coverage import audit_project, classify_source_lines, paid_ready, write_pass_records


SOURCE_01 = "第01集\n1-1 公司大厅 日 内\n江屹：我是父亲。\n周桂芳（OS）：真的吗？\n△江屹转身。"
SOURCE_02 = "第02集\n2-1 地铁车厢 日 内\n江屹：第二集。"
SHOT_01 = """真人短剧写实风格
【镜头1】
画面：江屹在公司大厅。
发声类型：dialogue
台词：江屹：我是父亲。
真人短剧写实风格
【镜头2】
画面：周桂芳不在画面中。
发声类型：vo
说话人：周桂芳
OS：真的吗？
真人短剧写实风格
【镜头3】
画面：江屹转身。
发声类型：action
"""
SHOT_02 = """真人短剧写实风格
【镜头1】
画面：地铁车厢。
发声类型：dialogue
台词：江屹：第二集。
"""


def sha(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def put(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def put_json(path, data):
    put(path, json.dumps(data, ensure_ascii=False))


class AnonymousVoicePreflightTests(unittest.TestCase):
    def check_line(self, source, shot, cast="", mode="vo"):
        from episode_coverage import speech_preflight
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            put(root / "episodes/01.txt", "第01集\n" + cast + "\n" + source)
            put(root / "shots.md", f"【镜头1】\n发声类型：{mode}\n台词：{shot}")
            return speech_preflight(root, "01", "shots.md")

    def test_anonymous_voice_keeps_pending_without_binding_cast(self):
        for cast in ("", "人物：小林", "人物：小林（画外）、小周（画外）", "人物：小林（画外）、小周"):
            for line in ("VO：慢一点。", "画外音（轻声）：慢一点。", "VO（轻声）：慢一点。",
                         "VO(轻声)：慢一点。", "画外音(轻声)：慢一点。", "画外音：慢一点。",
                         "画外音（低沉冷淡）：慢一点。"):
                result = self.check_line(line, line, cast)
                self.assertEqual(result["status"], "pending")
                self.assertEqual(result["changes"], [])
                self.assertEqual(result["source_speech"], [])
                self.assertTrue(any(entry["text"] == line for entry in result["pending"]))
                self.assertFalse(result["coverage_acceptance"])

    def test_anonymous_voice_cannot_cover_wrong_text_identity_or_type(self):
        for shot, mode in (("小林：慢一点。", "vo"), ("VO：快一点。", "vo"),
                           ("VO：慢一点。", "dialogue"), ("VO：慢一点。", "os")):
            self.assertEqual(self.check_line("VO：慢一点。", shot, "人物：小林", mode)["status"], "failed")

    def test_identity_and_nonperformance_notes_do_not_become_anonymous(self):
        for note in ("小周", "陌生人", "电话里", "老年", "OS", "门外", "轻声、小周", "待核", "轻声"):
            for label in ("VO", "画外音"):
                line = f"{label}（{note}）：慢一点。"
                result = self.check_line(line, line, "人物：小林、小周、轻声")
                if label == "画外音" and note == "OS":
                    self.assertEqual(result["status"], "pending")
                    self.assertEqual(result["source_speech"][0]["kind"], "os")
                else:
                    self.assertEqual(result["status"], "failed", line)
                self.assertFalse(any("未署名" in entry["reason"] for entry in result["pending"]))

    def test_reordered_or_reassigned_voice_is_rejected(self):
        source = "画外音：停。\nVO(轻声)：走。"
        for first, second in (("VO(轻声)：走。", "画外音：停。"), ("画外音：停。", "小周：走。"),
                              ("画外音：停。", "VO(轻声)：走快。")):
            shots = first + "\n【镜头2】\n发声类型：vo\n台词：" + second
            self.assertEqual(self.check_line(source, shots, "人物：小林、小周")["status"], "failed")
        self.assertEqual(self.check_line("画外音：停。", "画外音：停。", mode="dialogue")["status"], "failed")

    def test_named_phone_and_silent_cast_are_not_interchangeable(self):
        cast = "人物：小林、小周"
        self.assertEqual(self.check_line("小林 VO（电话里）：到了。", "小林（电话里）：到了。",
                                         cast)["changes"], [])
        self.assertEqual(self.check_line("小林 VO：到了。", "小周：到了。", cast)["status"], "failed")
        self.assertEqual(self.check_line("小林 VO：到了。", "VO：到了。", cast)["status"], "failed")

    def test_missing_voice_and_conflicting_cues_are_not_accepted(self):
        result = self.check_line("VO：先等。\n小林 VO：到了。", "小林：到了。", "人物：小林")
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["changes"][0]["kind"], "delete")
        line = "画外音（假扮小林）：到了。"
        self.assertEqual(self.check_line(line, line)["status"], "failed")


    def test_named_offscreen_keeps_explicit_source_identity(self):
        cast = "人物：甲方、乙方"
        source = "甲方 VO：明天见。"
        self.assertEqual(self.check_line(source, "甲方（画外）：明天见。", cast)["status"], "passed")
        for wrong_source in ("甲方 OS：明天见。", "甲方：明天见。", "乙方 VO：明天见。"):
            self.assertEqual(self.check_line(wrong_source, "甲方（画外）：明天见。", cast)["status"], "failed")
        for shot, mode in (("乙方（画外）：明天见。", "vo"), ("甲方（画外）：明天见。", "dialogue"),
                           ("甲方（画外）：明天见。", "os"), ("甲方（画外）：后天见。", "vo")):
            self.assertEqual(self.check_line(source, shot, cast, mode)["status"], "failed")

    def test_unlisted_labels_are_compared_literally_and_never_resolved(self):
        cast = "人物：林小北、乙方"
        line = "小北（指向窗外）：看。"
        result = self.check_line(line, line, cast, "dialogue")
        self.assertEqual(result["status"], "pending")
        self.assertFalse(result["source_speech"])
        self.assertFalse(result["changes"])
        for wrong in ("林小北：看。", "小北：看。", "小北（指向窗外）：停。", "乙方：看。"):
            self.assertEqual(self.check_line(line, wrong, cast, "dialogue")["status"], "failed")
        self.assertEqual(self.check_line(line, line, cast)["status"], "failed")

    def test_mixed_delimiter_requires_review_and_matching_declared_identity(self):
        source = "林远（侧身回答)：请进。"
        for name, status in (("林远", "pending"), ("林近", "failed")):
            result = self.check_line(source, name + "：请进。", "人物：林远、林近", "dialogue")
            self.assertEqual(result["status"], status)

    def test_unlisted_order_omission_and_ambiguity(self):
        first, second = "阿东（回头）：到。", "阿西（点头）：好。"
        source = first + "\n" + second
        split = "\n【镜头2】\n发声类型：dialogue\n台词："
        for shots, expected in ((first + split + second, "pending"), (first, "failed"),
                                (second + split + first, "failed"), (first + split + first, "failed")):
            self.assertEqual(self.check_line(source, shots, "人物：小林", "dialogue")["status"], expected)
        ambiguous = "阿东、阿西（回头）：到。"
        self.assertEqual(self.check_line(ambiguous, "阿东：到。", "人物：小林", "dialogue")["status"], "failed")


class CoverageTests(unittest.TestCase):
    def test_panel_block_requires_adjacent_visual_context(self):
        source = "人物：小林、系统001\n【积分结算完成：8000积分已到账】\n\n【选项一：离开当前世界】\n▲光幕悬在半空。\n小林：我看见了。"
        rows = classify_source_lines(source)
        self.assertEqual([row['kind'] for row in rows], ['scene', 'state', 'state', 'action', 'dialogue'])
        self.assertEqual([row['source_text'] for row in rows], [line for line in source.splitlines() if line])
        self.assertIsNone(classify_source_lines("【积分结算完成：8000积分已到账】")[0]['kind'])

    def test_written_labels_colon_and_amount_remain_non_spoken(self):
        source = ("人物：小林\n▲门牌上刻着一行黑色宋体字：\n【特别事务部·主管】\n"
                  "▲小林握着新工牌。\n▲原本的“员工”和“观察员”都不见了。\n"
                  "▲底薪一栏的数字映入眼帘。\n▲基本工资：20000.00元。\n小林：两万。")
        rows = classify_source_lines(source)
        self.assertEqual([row['kind'] for row in rows], ['scene', 'action', 'state', 'action', 'action', 'action', 'action', 'dialogue'])
        self.assertEqual(sum(row['kind'] == 'dialogue' for row in rows), 1)

    def test_quoted_panel_option_is_an_action_without_invented_speech(self):
        rows = classify_source_lines("▲光幕悬在半空。\n▲小林抓住金色的“选项一”，手指停在空中。")
        self.assertEqual([row['kind'] for row in rows], ['action', 'action'])

    def test_visual_context_never_hides_spoken_or_unresolved_text(self):
        for line in ("【小林：快走】", "【系统001：任务完成】", "【OS：我不走】",
                     "▲小林对着工牌说“快走”。", "▲小林看着屏幕：快走。", "▲小林抓住“选项一。"):
            with self.subTest(line=line):
                rows = classify_source_lines("人物：小林、系统001\n▲光幕悬在半空。\n" + line)
                self.assertIsNone(rows[-1]['kind'])
        rows = classify_source_lines("▲光幕悬在半空。\n小林：听我说。\n【任务完成】")
        self.assertIsNone(rows[-1]['kind'])
        rows = classify_source_lines("▲机械声音响起。\n【任务完成】")
        self.assertIsNone(rows[-1]['kind'])
        rows = classify_source_lines("▲光幕亮起。\n【全剧终】\n【任务完成】")
        self.assertIsNone(rows[-1]['kind'])

    def test_display_context_keeps_unknown_speakers_and_voice_prefixes_pending(self):
        for content in ("陌生人：快走！", "陌生人：123", "陌生人（低语）：救命。",
                        "心声：我不能走。", "解说：三年以后。", "男声：回来。",
                        "管理员：100", "危机排除率：快走", "积分结算完成：快走"):
            with self.subTest(content=content):
                rows = classify_source_lines("人物：小林\n▲光幕悬在半空。\n【" + content + "】")
                self.assertIsNone(rows[-1]['kind'])

    def test_display_literals_do_not_hide_other_quoted_speech(self):
        for line in ("▲小林脱口而出“救命！”。", "▲小林唱着“啦啦啦”。",
                     "▲屏幕上显示“紧急出口”，小林脱口而出“快走”。",
                     "▲屏幕上显示“紧急出口”，小林咕哝“快走”。",
                     "▲小林抓住“选项一”，小林咕哝“别走”。",
                     "▲原本的“员工”字样消失了，小林咕哝“终于”。",
                     "▲小林盯着工牌，“快走！”。"):
            with self.subTest(line=line):
                rows = classify_source_lines("人物：小林\n▲屏幕闪烁。\n" + line)
                self.assertIsNone(rows[-1]['kind'])

    def test_display_grammar_handles_other_labels_and_multiple_written_literals(self):
        for line in ("▲屏幕上显示“甲”和“乙”。", "▲工牌上写着“项目主管”。",
                     "▲封套里，原来的“见习者”和“临时主管”均已消失了。",
                     "▲她点击金色的“选项二”，手指停在原处。"):
            with self.subTest(line=line):
                rows = classify_source_lines("▲工牌旁的光幕亮起。\n" + line)
                self.assertEqual(rows[-1]['kind'], 'action')

    def test_visual_context_cannot_sign_omitted_speech_as_non_speech(self):
        for line, misleading_kind in (("【陌生人：快走！】", "state"),
                                      ("【心声：我不能走。】", "state"),
                                      ("【解说：三年以后。】", "state"),
                                      ("▲屏幕上显示“紧急出口”，小林咕哝“快走”。", "action"),
                                      ("▲小林一面说着，一面大嚷救命。", "action"),
                                      ("▲小林一面说着，一面告诉他快走。", "action")):
            with self.subTest(line=line):
                source = "3-1 大厅 日 内\n人物：小林\n▲屏幕闪烁。\n" + line + "\n小林：听见了。"
                put(self.root / "episodes/03.txt", source)
                put(self.root / "shots/第03集镜头脚本.md",
                    "【镜头1】\n画面：屏幕闪烁。\n发声类型：action\n"
                    "【镜头2】\n发声类型：dialogue\n台词：小林：听见了。\n")
                entries = [{**row, "shots": [2] if row['kind'] == 'dialogue' else [1]}
                           for row in classify_source_lines(source)]
                entries[3]['kind'] = misleading_kind
                put_json(self.root / "shots_and_matches/ep03-source-map.json", {
                    "version": 1, "episode": "03", "source_sha256": sha(source),
                    "shot_script": "shots/第03集镜头脚本.md", "entries": entries})
                self.manifest({"03": {"sha256": sha(source), "char_count": len(source)}}, 3)
                original = (self.root / "episodes/03.txt").read_bytes()
                result = write_pass_records(self.root, ["03"], episode_only=True)
                self.assertEqual(result['accept_status'], 'blocked', result)
                self.assertEqual(result['episodes']['03']['status'], 'pending')
                self.assertEqual(paid_ready(self.root, ["03"], episode_only=True)['status'], 'blocked')
                self.assertFalse((self.root / "shots_and_matches/ep03-coverage-acceptance.json").exists())
                self.assertEqual((self.root / "episodes/03.txt").read_bytes(), original)

    def test_simultaneous_speaking_direction_has_no_utterance_payload(self):
        for action in ("颤巍巍地揭开保温盒的盖子", "拿起茶杯", "放下书本", "缓缓打开箱子", "合上盒盖"):
            with self.subTest(action=action):
                rows = classify_source_lines("▲老人一面说着，一面" + action + "。\n老人：你尝尝。")
                self.assertEqual([row['kind'] for row in rows], ['action', 'dialogue'])
        for line in ("▲老人一面说着“快走”，一面揭开盖子。", "▲老人一面说着秘密，一面揭开盖子。",
                     "▲老人一面说着，一面大嚷救命。", "▲老人一面说着，一面告诉他快走。",
                     "▲老人一面说着，一面拿起茶杯并告诉他快走。", "▲老人一面说着，一面打开话匣子。",
                     "▲老人告诉孩子一面说着，一面拿起杯子。",
                     "▲老人一面说着，一面拿起写着“快走”的纸条。"):
            self.assertIsNone(classify_source_lines(line)[0]['kind'])

    def test_visual_source_acceptance_preserves_source_and_spoken_checks(self):
        source = ("3-1 办公室 日 内\n人物：小林\n▲门牌上刻着一行字：\n【事务部·主管】\n"
                  "▲小林握着工牌。\n▲原本的“员工”字样消失了。\n小林：新职位。")
        shot = "【镜头1】\n画面：门牌上写着事务部·主管，工牌的员工字样消失。\n发声类型：dialogue\n台词：小林：新职位。\n"
        source_path = self.root / "episodes/03.txt"
        put(source_path, source)
        put(self.root / "shots/第03集镜头脚本.md", shot)
        entries = [{**row, "shots": [1]} for row in classify_source_lines(source)]
        put_json(self.root / "shots_and_matches/ep03-source-map.json", {
            "version": 1, "episode": "03", "source_sha256": sha(source),
            "shot_script": "shots/第03集镜头脚本.md", "entries": entries})
        put_json(self.root / "episodes/manifest.json", {"version": 1, "expected_episode_count": 3,
                 "work_scope": {"episode_ids": ["03"]},
                 "episodes": {"03": {"sha256": sha(source), "char_count": len(source)}}})
        before = source_path.read_bytes()
        result = write_pass_records(self.root, ["03"], episode_only=True)
        self.assertEqual(result["accept_status"], "passed", result)
        self.assertEqual(paid_ready(self.root, ["03"], episode_only=True)["status"], "passed")
        self.assertEqual(source_path.read_bytes(), before)
        put(self.root / "shots/第03集镜头脚本.md", shot.replace("新职位。", "职位。"))
        self.assertEqual(paid_ready(self.root, ["03"], episode_only=True)["status"], "blocked")

    def test_bracketed_structure_stops_previous_display_context(self):
        for boundary, kind in (("【2-1 走廊 日 内】", "scene"),
                               ("【场景：走廊】", "scene"),
                               ("【第02集】", "heading"),
                               ("【转场：走廊】", "transition")):
            with self.subTest(boundary=boundary):
                source = "人物：小林\n▲光幕悬在半空。\n【余额：10元】\n" + boundary + "\n【余额：20元】"
                rows = classify_source_lines(source)
                self.assertEqual(rows[2]["kind"], "state")
                self.assertEqual(rows[3]["kind"], kind)
                self.assertIsNone(rows[4]["kind"])
                self.assertIn("reason", rows[4])
                self.assertEqual([r["source_text"] for r in rows], source.splitlines())
                restored = classify_source_lines(source + "\n▲光幕在新场景亮起。")
                self.assertEqual(restored[4]["kind"], "state")

    def test_real_cli_classification_audit_accept_gate_preserve_source(self):
        source = ("第03集\n3-1 办公室 日 内\n人物：小林\n"
                  "▲门牌上写着一行字：\n【事务部·主管】\n小林：新职位。")
        put(self.root / "episodes/03.txt", source)
        put(self.root / "shots/第03集镜头脚本.md",
            "【镜头1】\n画面：门牌显示事务部·主管。\n发声类型：dialogue\n台词：小林：新职位。\n")
        self.manifest({"03": {"sha256": sha(source), "char_count": len(source)}}, 3)
        path = self.root / "episodes/manifest.json"
        manifest = json.loads(path.read_text(encoding="utf-8"))
        manifest["work_scope"] = {"episode_ids": ["03"]}
        put_json(path, manifest)
        script = Path(__file__).resolve().parents[2] / "skills/tweet-drama-core/scripts/episode_coverage.py"
        original = (self.root / "episodes/03.txt").read_bytes()
        def run(*args):
            result = subprocess.run([sys.executable, "-B", str(script), str(self.root), *args],
                                    text=True, capture_output=True, check=False, timeout=30)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            return json.loads(result.stdout)
        lines = run("source-lines", "03")
        self.assertEqual(lines["source_sha256"], sha(source))
        self.assertEqual([r["source_text"] for r in lines["entries"]], source.splitlines())
        self.assertEqual([r["kind"] for r in lines["entries"]],
                         ["heading", "scene", "scene", "action", "state", "dialogue"])
        put_json(self.root / "shots_and_matches/ep03-source-map.json", {
            "version": 1, "episode": "03", "source_sha256": sha(source),
            "shot_script": "shots/第03集镜头脚本.md",
            "entries": [{**row, "shots": [1]} for row in lines["entries"]]})
        self.assertEqual(run("audit")["episodes"]["03"]["status"], "passed")
        self.assertEqual(run("accept", "03")["accept_status"], "passed")
        self.assertEqual(run("gate", "03")["status"], "passed")
        self.assertEqual((self.root / "episodes/03.txt").read_bytes(), original)
        receipt = self.root / "shots_and_matches/ep03-coverage-acceptance.json"
        self.assertEqual(json.loads(receipt.read_text(encoding="utf-8"))["source_sha256"], sha(source))

    def test_skill_package_includes_coverage_gate(self):
        package = Path(__file__).resolve().parents[2] / "package.json"
        resources = json.loads(package.read_text(encoding="utf-8"))["files"]
        self.assertIn("skills/tweet-drama-core/scripts/episode_coverage.py", resources)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def episode(self, ep="01", source=None, shot=None):
        source = source or (SOURCE_01 if ep == "01" else SOURCE_02)
        shot = shot or (SHOT_01 if ep == "01" else SHOT_02)
        source_path = self.root / "episodes" / f"{ep}.txt"
        shot_name = f"shots/第{ep}集镜头脚本.md"
        put(source_path, source)
        put(self.root / shot_name, shot)
        lines = source.splitlines()
        if ep == "01":
            kinds = ["heading", "scene", "dialogue", "os", "action"]
            shots = [[1], [1], [1], [2], [3]]
            speakers = {3: ("江屹", "我是父亲。"), 4: ("周桂芳", "真的吗？")}
        else:
            kinds = ["heading", "scene", "dialogue"]
            shots = [[1], [1], [1]]
            speakers = {3: ("江屹", "第二集。")}
        entries = []
        for number, (line, kind, numbers) in enumerate(zip(lines, kinds, shots), 1):
            row = {"source_line": number, "source_text": line, "kind": kind, "shots": numbers}
            if number in speakers:
                row["speaker"], row["speech_text"] = speakers[number]
            entries.append(row)
        put_json(self.root / "shots_and_matches" / f"ep{ep}-source-map.json", {
            "version": 1, "episode": ep, "source_sha256": sha(source),
            "shot_script": shot_name, "entries": entries,
        })
        return {"sha256": sha(source), "char_count": len(source)}

    def manifest(self, rows, expected_episode_count=None):
        manifest = {"version": 1, "episodes": rows}
        if expected_episode_count is not None:
            manifest["expected_episode_count"] = expected_episode_count
        put_json(self.root / "episodes" / "manifest.json", manifest)

    def mapping(self, ep="01"):
        path = self.root / "shots_and_matches" / f"ep{ep}-source-map.json"
        return path, json.loads(path.read_text(encoding="utf-8"))

    def test_complete_single_episode_requires_and_writes_bound_record(self):
        self.manifest({"01": self.episode()})
        before = audit_project(self.root)
        self.assertEqual(before["status"], "passed")
        self.assertFalse(before["episodes"]["01"]["accepted"])
        accepted = write_pass_records(self.root)
        self.assertEqual(accepted["status"], "passed")
        self.assertTrue(accepted["episodes"]["01"]["accepted"])
        record = json.loads((self.root / "shots_and_matches/ep01-coverage-acceptance.json").read_text(encoding="utf-8"))
        self.assertEqual(record["speech_count"], 2)
        self.assertEqual(record["source_sha256"], sha(SOURCE_01))
        self.assertEqual(paid_ready(self.root, ["01"])["status"], "passed")

    def annotated_episode(self, annotation="抱臂在一旁看着，一脸轻松", shot_name="shots/第13集镜头脚本.md"):
        source = f"13-1 院子 日 外\n人物：沈天赐、刘福贵（VO）\n沈天赐（{annotation}）：有多难？"
        shot = "【镜头1】\n发声类型：dialogue\n台词：沈天赐：有多难？\n"
        put(self.root / "episodes/13.txt", source)
        put(self.root / shot_name, shot)
        mapping = {"version": 1, "episode": "13", "source_sha256": sha(source), "shot_script": shot_name,
                   "entries": [
                       {"source_line": 1, "source_text": source.splitlines()[0], "kind": "scene", "shots": [1]},
                       {"source_line": 2, "source_text": source.splitlines()[1], "kind": "scene", "shots": [1]},
                       {"source_line": 3, "source_text": source.splitlines()[2], "kind": "dialogue", "shots": [1],
                        "speaker": "沈天赐", "speech_text": "有多难？"}]}
        put_json(self.root / "shots_and_matches/ep13-source-map.json", mapping)
        put_json(self.root / "episodes/manifest.json", {
            "version": 1, "expected_episode_count": 46, "work_scope": {"episode_ids": ["13"]},
            "episodes": {"13": {"sha256": sha(source), "char_count": len(source)}}})

    def test_listed_character_performance_can_be_audited_accepted_and_gated(self):
        for annotation in ("抱臂在一旁看着，一脸轻松", "放下扁担", "跃跃欲试走上前",
                           "痛叫一声，整担水哗啦泼洒在地", "一屁股瘫坐在地，耍赖大哭",
                           "蹲下身扶起水桶，耐心地教导", "哭丧着脸", "捂着红肿发紫的肩膀吸气",
                           "抹了一把汗水自言自语", "舀了一瓢水洗菜，头也不回", "正好路过，远远提醒",
                           "擦了一把额头的汗珠，神气地扬起下巴", "不服气地辩解", "陶醉地喃喃自语",
                           "得意忘形", "手忙脚乱地把小半块肉挂回去", "压低声音嘀咕", "慌张地取下帽子"):
            with self.subTest(annotation=annotation):
                self.annotated_episode(annotation)
                result = write_pass_records(self.root, ["13"])
                self.assertEqual(result["accept_status"], "passed", result["episodes"]["13"]["reasons"])
                self.assertEqual(paid_ready(self.root, ["13"])["status"], "passed")

    def direction_episode(self, direction, following="沈天赐：不是说两趟吗？"):
        source = f"14-1 灶房 日 内\n人物：沈天赐、刘福贵\n{direction}\n{following}"
        shot = "【镜头1】\n发声类型：dialogue\n台词：" + following + "\n"
        put(self.root / "episodes/14.txt", source)
        put(self.root / "shots/EP14-9x16.md", shot)
        entries = [{"source_line": number, "source_text": line, "kind": kind, "shots": [1]}
                   for number, (line, kind) in enumerate(zip(source.splitlines(), ["scene", "scene", "action", "dialogue"]), 1)]
        entries[-1].update(speaker=following.split("：")[0], speech_text=following.split("：", 1)[1])
        put_json(self.root / "shots_and_matches/ep14-source-map.json", {
            "version": 1, "episode": "14", "source_sha256": sha(source),
            "shot_script": "shots/EP14-9x16.md", "entries": entries})
        self.manifest({"14": {"sha256": sha(source), "char_count": len(source)}}, 46)
        manifest = json.loads((self.root / "episodes/manifest.json").read_text(encoding="utf-8"))
        manifest["work_scope"] = {"episode_ids": ["14"]}
        put_json(self.root / "episodes/manifest.json", manifest)

    def test_direction_with_separate_following_dialogue_can_be_accepted_without_editing_source(self):
        self.direction_episode("▲沈天赐瘫坐在灶台旁的矮凳上，两臂酸软地垂着，气喘吁吁地质问刘福贵。")
        original = (self.root / "episodes/14.txt").read_bytes()
        accepted = write_pass_records(self.root, ["14"], episode_only=True)
        self.assertEqual(accepted["accept_status"], "passed", accepted["episodes"]["14"]["reasons"])
        self.assertEqual(paid_ready(self.root, ["14"], episode_only=True)["status"], "passed")
        self.assertEqual((self.root / "episodes/14.txt").read_bytes(), original)
        self.assertEqual(accepted["episodes"]["14"]["speech_count"], 1)

    def test_context_does_not_hide_payload_or_guess_different_speakers(self):
        for direction, following in (
                ("▲沈天赐低声说出秘密，再问刘福贵。", "沈天赐：不是说两趟吗？"),
                ("▲沈天赐质问刘福贵：你骗我。", "沈天赐：不是说两趟吗？"),
                ("▲沈天赐质问刘福贵。", "刘福贵：不是说两趟吗？"),
                ("▲沈天赐质问刘福贵。", "沈天赐 VO：不是说两趟吗？"),
                ("▲沈天赐（少年时期）质问刘福贵。", "沈天赐：不是说两趟吗？"),
                ("▲沈天赐的替身质问刘福贵。", "沈天赐：不是说两趟吗？"),
                ("▲沈天赐说刘福贵。", "沈天赐：不是说两趟吗？"),
                ("▲沈天赐说明来路。", "沈天赐：不是说两趟吗？")):
            with self.subTest(direction=direction, following=following):
                self.direction_episode(direction, following)
                self.assertNotEqual(write_pass_records(self.root, ["14"], episode_only=True)["accept_status"], "passed")

    def test_matching_shot_annotations_keep_actual_speaker_and_voice_checks(self):
        self.annotated_episode("捂着红肿发紫的肩膀吸气")
        path = self.root / "shots/第13集镜头脚本.md"
        for prefix, field, expected in (("沈天赐（捂着红肿发紫的肩膀吸气）", "沈天赐", "passed"),
                                        ("沈天赐（少年时期）", "沈天赐", "failed"),
                                        ("沈天赐（捂着肩膀吸气）", "刘福贵", "failed"),
                                        ("刘福贵（擦汗）", "刘福贵", "failed")):
            with self.subTest(prefix=prefix, field=field):
                put(path, f"【镜头1】\n说话人：{field}\n发声类型：dialogue\n台词：{prefix}：有多难？\n")
                result = audit_project(self.root)["episodes"]["13"]
                self.assertEqual(result["status"], expected, result["reasons"])

    def test_existing_ep_filename_is_valid_only_for_the_mapped_episode(self):
        self.annotated_episode()
        for name, expected in (("shots/EP13-9x16.md", "passed"), ("shots/EP013.md", "passed"),
                               ("shots/EP130-9x16.md", "failed"), ("shots/EP12-9x16.md", "failed")):
            with self.subTest(name=name):
                old = self.root / "shots/第13集镜头脚本.md"
                put(self.root / name, old.read_text(encoding="utf-8"))
                path, mapping = self.mapping("13")
                mapping["shot_script"] = name
                put_json(path, mapping)
                result = audit_project(self.root)["episodes"]["13"]
                self.assertEqual(result["status"], expected, result["reasons"])

    def test_identity_or_ambiguous_voice_annotation_stays_pending(self):
        for annotation in ("少年时期", "假扮刘福贵，微笑", "画外音", "OS，哭丧着脸", "未知备注",
                           "辩解“我没有”", "得意地念着'原文'", "喃喃「不要」", "笑着说“别吃”"):
            with self.subTest(annotation=annotation):
                self.annotated_episode(annotation)
                self.assertEqual(audit_project(self.root)["episodes"]["13"]["status"], "pending")
                self.assertEqual(write_pass_records(self.root, ["13"])["accept_status"], "blocked")

    def test_annotation_does_not_hide_wrong_speaker_missing_words_or_voice(self):
        for replacement in ("台词：刘福贵：有多难？", "台词：沈天赐：难？",
                            "说话人：沈天赐\nOS：有多难？"):
            with self.subTest(replacement=replacement):
                self.annotated_episode()
                put(self.root / "shots/第13集镜头脚本.md", "【镜头1】\n发声类型：dialogue\n" + replacement)
                result = write_pass_records(self.root, ["13"])
                self.assertEqual(result["episodes"]["13"]["status"], "failed")
                self.assertEqual(result["accept_status"], "blocked")

    def test_cli_accepts_annotated_ep_script_and_blocks_later_speech_changes(self):
        self.annotated_episode(shot_name="shots/EP13-9x16.md")
        script = Path(__file__).resolve().parents[2] / "skills/tweet-drama-core/scripts/episode_coverage.py"
        source = (self.root / "episodes/13.txt").read_bytes()
        for args, code in ((["accept", "13"], 0), (["gate", "13"], 0)):
            result = subprocess.run([sys.executable, "-X", "utf8", "-B", str(script), str(self.root), *args],
                                    capture_output=True, encoding="utf-8", timeout=30, check=False)
            self.assertEqual(result.returncode, code, result.stderr + result.stdout)
        self.assertEqual((self.root / "episodes/13.txt").read_bytes(), source)
        self.assertEqual(json.loads((self.root / "episodes/manifest.json").read_text(encoding="utf-8"))["expected_episode_count"], 46)
        put(self.root / "shots/EP13-9x16.md", "【镜头1】\n发声类型：dialogue\n台词：刘福贵：有多难？\n")
        denied = subprocess.run([sys.executable, "-X", "utf8", "-B", str(script), str(self.root), "gate", "13"],
                                capture_output=True, encoding="utf-8", timeout=30, check=False)
        self.assertEqual(denied.returncode, 1, denied.stderr + denied.stdout)
        self.assertEqual(json.loads(denied.stdout)["status"], "blocked")

    def test_complete_multiple_episodes_pass_in_order(self):
        self.manifest({"01": self.episode("01"), "02": self.episode("02")})
        result = write_pass_records(self.root)
        self.assertEqual(result["status"], "passed")
        self.assertEqual(result["expected_episodes"], ["01", "02"])
        self.assertTrue(all(row["accepted"] for row in result["episodes"].values()))
        self.assertEqual(paid_ready(self.root, ["01", "02"])["status"], "passed")
        self.assertEqual(paid_ready(self.root, ["02", "01"])["status"], "blocked")

    def test_first_episode_can_advance_while_future_map_is_pending(self):
        self.manifest({"01": self.episode("01"), "02": self.episode("02")})
        (self.root / "shots_and_matches/ep02-source-map.json").unlink()
        accepted = write_pass_records(self.root, ["01"])
        self.assertEqual(accepted["status"], "pending")
        self.assertEqual(accepted["accept_status"], "passed")
        self.assertTrue(accepted["episodes"]["01"]["accepted"])
        self.assertEqual(paid_ready(self.root, ["01"])["status"], "passed")
        self.assertEqual(paid_ready(self.root, ["02"])["status"], "blocked")

    def test_unattended_range_excludes_unsigned_predecessor_and_reports_it_only_for_requested_episode(self):
        self.manifest({"01": self.episode("01"), "02": self.episode("02")})
        accepted = write_pass_records(self.root, ["02"], unattended=True)
        self.assertEqual(accepted["accept_status"], "passed")
        result = paid_ready(self.root, ["02"], unattended=True)
        self.assertEqual(result["status"], "passed")
        self.assertIn("01", result["warnings"][0])
        self.assertEqual(set(result["episode_warnings"]), {"02"})
        self.assertEqual(result["warnings"], accepted["episodes"]["02"]["warnings"])
        self.assertFalse(audit_project(self.root)["episodes"]["01"]["accepted"])
        self.assertEqual(paid_ready(self.root, ["01", "02"], unattended=True)["status"], "blocked")
        self.assertEqual(paid_ready(self.root, ["03"], unattended=True)["status"], "blocked")
        put(self.root / "shots/第02集镜头脚本.md", SHOT_02.replace("第二集。", "改写了。"))
        self.assertEqual(paid_ready(self.root, ["02"], unattended=True)["status"], "blocked")

    def test_episode_only_acceptance_keeps_legacy_scope_and_real_content_checks(self):
        self.manifest({"01": self.episode("01"), "02": self.episode("02")})
        manifest_path = self.root / "episodes/manifest.json"
        manifest_before = manifest_path.read_bytes()
        self.assertEqual(write_pass_records(self.root, ["02"])["accept_status"], "blocked")
        self.assertEqual(write_pass_records(self.root, ["02"], episode_only=True)["accept_status"], "passed")
        self.assertEqual(paid_ready(self.root, ["02"], episode_only=True)["status"], "passed")
        self.assertEqual(paid_ready(self.root, ["02"])["status"], "blocked")
        self.assertEqual(paid_ready(self.root, ["03"], episode_only=True)["status"], "blocked")
        self.assertEqual(paid_ready(self.root, ["01", "02"], episode_only=True)["status"], "blocked")
        self.assertEqual(write_pass_records(self.root, episode_only=True)["accept_status"], "blocked")
        self.assertEqual(manifest_path.read_bytes(), manifest_before)
        self.assertFalse((self.root / "shots_and_matches/ep01-coverage-acceptance.json").exists())
        put(self.root / "shots/第02集镜头脚本.md", SHOT_02.replace("第二集。", "改写了。"))
        self.assertEqual(paid_ready(self.root, ["02"], episode_only=True)["status"], "blocked")
        self.assertEqual(write_pass_records(self.root, ["02"], episode_only=True)["accept_status"], "blocked")
        put(self.root / "shots/第02集镜头脚本.md", SHOT_02)
        put(self.root / "episodes/01.txt", SOURCE_01 + "\n△新增动作。")
        self.assertFalse(audit_project(self.root)["source_integrity"])
        self.assertEqual(paid_ready(self.root, ["02"], episode_only=True)["status"], "blocked")

    def test_episode_only_cli_does_not_allow_audit_batch_or_missing_evidence(self):
        self.manifest({"01": self.episode("01"), "02": self.episode("02")})
        script = Path(__file__).resolve().parents[2] / "skills/tweet-drama-core/scripts/episode_coverage.py"
        for args, expected in ((["gate", "02", "--episode-only"], 1),
                               (["accept", "02", "--episode-only"], 0),
                               (["gate", "02", "--episode-only"], 0), (["gate", "02"], 1),
                               (["audit", "--episode-only"], 2), (["accept", "--episode-only"], 2),
                               (["gate", "01", "02", "--episode-only"], 2)):
            with self.subTest(args=args):
                result = subprocess.run([sys.executable, "-X", "utf8", "-B", str(script), str(self.root), *args],
                                        capture_output=True, encoding="utf-8", timeout=30, check=False)
                self.assertEqual(result.returncode, expected, result.stderr + result.stdout)

    def test_splitter_default_without_episode_heading_can_pass(self):
        self.manifest({"01": self.episode("01"), "02": self.episode("02")})
        source = SOURCE_02.split("\n", 1)[1]
        put(self.root / "episodes/02.txt", source)
        manifest_path = self.root / "episodes/manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["episodes"]["02"]["sha256"] = sha(source)
        put_json(manifest_path, manifest)
        map_path, mapping = self.mapping("02")
        mapping["source_sha256"] = sha(source)
        mapping["entries"] = [{**row, "source_line": row["source_line"] - 1}
                              for row in mapping["entries"][1:]]
        put_json(map_path, mapping)
        result = write_pass_records(self.root, ["01", "02"])
        self.assertEqual(result["accept_status"], "passed")
        self.assertEqual(paid_ready(self.root, ["02"])["status"], "passed")

    def test_declared_fifty_two_blocks_missing_final_episode(self):
        rows = {"01": self.episode("01")}
        for number in range(2, 52):
            ep = f"{number:02d}"
            source = f"第{ep}集\n{number}-1 场景 日 内\n江屹：第{ep}集。"
            put(self.root / "episodes" / f"{ep}.txt", source)
            rows[ep] = {"sha256": sha(source), "char_count": len(source)}
        self.manifest(rows, expected_episode_count=52)
        result = write_pass_records(self.root, ["01"])
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["accept_status"], "blocked")
        self.assertIn("EP52", " ".join(result["source_reasons"]))
        self.assertFalse((self.root / "shots_and_matches/ep01-coverage-acceptance.json").exists())
        self.assertEqual(paid_ready(self.root, ["01"])["status"], "blocked")

    def test_first_of_fifty_two_can_advance_without_future_shots(self):
        rows = {"01": self.episode("01")}
        for number in range(2, 53):
            ep = f"{number:02d}"
            source = f"第{ep}集\n{number}-1 场景 日 内\n江屹：第{ep}集。"
            put(self.root / "episodes" / f"{ep}.txt", source)
            rows[ep] = {"sha256": sha(source), "char_count": len(source)}
        self.manifest(rows, expected_episode_count=52)
        accepted = write_pass_records(self.root, ["01"])
        self.assertEqual(accepted["accept_status"], "passed")
        self.assertEqual(accepted["status"], "pending")
        self.assertEqual(len(accepted["expected_episodes"]), 52)
        self.assertEqual(accepted["declared_episode_count"], 52)
        self.assertEqual(paid_ready(self.root, ["01"])["status"], "passed")
        self.assertEqual(paid_ready(self.root, ["02"])["status"], "blocked")

    def test_future_source_sha_change_blocks_earlier_signature(self):
        self.manifest({"01": self.episode("01"), "02": self.episode("02")})
        put(self.root / "episodes/02.txt", SOURCE_02 + "\n△后加动作。")
        result = write_pass_records(self.root, ["01"])
        self.assertEqual(result["accept_status"], "blocked")
        self.assertFalse((self.root / "shots_and_matches/ep01-coverage-acceptance.json").exists())
        self.assertEqual(paid_ready(self.root, ["01"])["status"], "blocked")

    def test_episode_gap_one_three_blocks_every_signature(self):
        self.manifest({"01": self.episode("01"), "03": self.episode("03", source="第03集\n江屹：第三集。", shot=SHOT_02)})
        result = write_pass_records(self.root)
        self.assertEqual(result["status"], "failed")
        self.assertIn("EP02", " ".join(result["reasons"]))
        self.assertFalse((self.root / "shots_and_matches/ep01-coverage-acceptance.json").exists())

    def test_body_heading_mismatched_to_manifest_episode(self):
        self.manifest({"01": self.episode("01"), "02": self.episode("02", source="第03集\n2-1 地铁车厢 日 内\n江屹：第二集。")})
        result = write_pass_records(self.root)
        self.assertEqual(result["status"], "failed")
        self.assertIn("EP02", " ".join(result["episodes"]["02"]["reasons"]))
        self.assertIn("正文集号", " ".join(result["episodes"]["02"]["reasons"]))

    def test_missing_one_dialogue_fails(self):
        self.manifest({"01": self.episode()})
        put(self.root / "shots/第01集镜头脚本.md", SHOT_01.replace("台词：江屹：我是父亲。", "发声类型：action"))
        result = write_pass_records(self.root)
        self.assertEqual(result["status"], "failed")
        self.assertIn("漏对白", " ".join(result["episodes"]["01"]["reasons"]))

    def test_wrong_speaker_and_voice_type_fail(self):
        self.manifest({"01": self.episode()})
        for changed in (SHOT_01.replace("台词：江屹：我是父亲。", "台词：周桂芳：我是父亲。"),
                        SHOT_01.replace("OS：真的吗？", "台词：周桂芳：真的吗？").replace("发声类型：vo", "发声类型：dialogue")):
            put(self.root / "shots/第01集镜头脚本.md", changed)
            result = write_pass_records(self.root)
            self.assertEqual(result["status"], "failed")
            self.assertIn("说话人或 OS/VO", " ".join(result["episodes"]["01"]["reasons"]))

    def test_map_cannot_self_report_wrong_source_speaker_or_os(self):
        self.manifest({"01": self.episode()})
        path, mapping = self.mapping()
        mapping["entries"][3]["kind"] = "dialogue"
        put_json(path, mapping)
        result = write_pass_records(self.root)
        self.assertEqual(result["status"], "failed")
        self.assertIn("与原文不符", " ".join(result["episodes"]["01"]["reasons"]))

    def test_os_replaced_by_vo_fails_even_when_both_compile_as_vo(self):
        self.manifest({"01": self.episode()})
        put(self.root / "shots/第01集镜头脚本.md", SHOT_01.replace("OS：真的吗？", "VO：真的吗？"))
        result = write_pass_records(self.root)
        self.assertEqual(result["status"], "failed")
        self.assertIn("OS/VO 子类型错误", " ".join(result["episodes"]["01"]["reasons"]))

    def test_generic_offscreen_is_pending_without_os_vo_evidence(self):
        self.manifest({"01": self.episode()})
        put(self.root / "shots/第01集镜头脚本.md", SHOT_01.replace("说话人：周桂芳\nOS：真的吗？", "台词：周桂芳（画外音）：真的吗？"))
        result = write_pass_records(self.root)
        self.assertEqual(result["status"], "pending")
        self.assertIn("未保留可验证的 OS/VO", " ".join(result["episodes"]["01"]["reasons"]))

    def test_generic_source_offscreen_cannot_claim_vo(self):
        self.manifest({"01": self.episode()})
        source = SOURCE_01.replace("周桂芳（OS）：真的吗？", "周桂芳（画外音）：真的吗？")
        put(self.root / "episodes/01.txt", source)
        manifest_path = self.root / "episodes/manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["episodes"]["01"]["sha256"] = sha(source)
        put_json(manifest_path, manifest)
        path, mapping = self.mapping()
        mapping["source_sha256"] = sha(source)
        mapping["entries"][3].update(source_text="周桂芳（画外音）：真的吗？", kind="vo")
        put_json(path, mapping)
        result = write_pass_records(self.root)
        self.assertEqual(result["status"], "pending")
        self.assertFalse((self.root / "shots_and_matches/ep01-coverage-acceptance.json").exists())

    def test_source_sha_change_invalidates_record(self):
        self.manifest({"01": self.episode()})
        self.assertTrue(write_pass_records(self.root)["episodes"]["01"]["accepted"])
        put(self.root / "episodes/01.txt", SOURCE_01 + "\n新加对白：必须重新验收。")
        result = audit_project(self.root)
        self.assertEqual(result["status"], "failed")
        self.assertFalse(result["episodes"]["01"]["accepted"])
        self.assertIn("原文 SHA", " ".join(result["episodes"]["01"]["reasons"]))

    def test_missing_source_mapping_is_pending(self):
        self.manifest({"01": self.episode()})
        (self.root / "shots_and_matches/ep01-source-map.json").unlink()
        result = write_pass_records(self.root)
        self.assertEqual(result["status"], "pending")
        self.assertFalse((self.root / "shots_and_matches/ep01-coverage-acceptance.json").exists())

    def test_missing_source_line_mapping_fails(self):
        self.manifest({"01": self.episode()})
        path, mapping = self.mapping()
        mapping["entries"] = [row for row in mapping["entries"] if row["source_line"] != 3]
        put_json(path, mapping)
        result = write_pass_records(self.root)
        self.assertEqual(result["status"], "failed")
        self.assertIn("来源行 3 缺少", " ".join(result["episodes"]["01"]["reasons"]))

    def test_unsupported_source_speech_format_stays_pending(self):
        source = "第01集\n江屹（惊讶）：真的吗？"
        single_shot = "真人短剧写实风格\n【镜头1】\n发声类型：dialogue\n台词：江屹：真的吗？\n"
        self.manifest({"01": self.episode(source=source, shot=single_shot)})
        path, mapping = self.mapping()
        mapping["entries"] = mapping["entries"][:2]
        mapping["entries"][1].update(kind="dialogue", speaker="江屹", speech_text="真的吗？", shots=[1])
        put_json(path, mapping)
        result = audit_project(self.root)
        self.assertEqual(result["episodes"]["01"]["status"], "pending")

    def test_bare_unclassified_line_cannot_be_hidden_as_action(self):
        self.manifest({"01": self.episode()})
        path, mapping = self.mapping()
        source = SOURCE_01.replace("△江屹转身。", "江屹转身说了下一句")
        put(self.root / "episodes/01.txt", source)
        manifest_path = self.root / "episodes/manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["episodes"]["01"]["sha256"] = sha(source)
        put_json(manifest_path, manifest)
        mapping["source_sha256"] = sha(source)
        mapping["entries"][4]["source_text"] = "江屹转身说了下一句"
        put_json(path, mapping)
        result = audit_project(self.root)
        self.assertEqual(result["status"], "pending")
        self.assertIn("无法独立判定", " ".join(result["episodes"]["01"]["reasons"]))

    def test_speech_embedded_in_action_cannot_be_hidden_as_silent_action(self):
        source = "第01集\n△江屹说：我是父亲。"
        shot = "真人短剧写实风格\n【镜头1】\n发声类型：action\n画面：江屹站着。\n"
        self.manifest({"01": self.episode(source=source, shot=shot)})
        path, mapping = self.mapping()
        mapping["entries"] = [mapping["entries"][0], {
            "source_line": 2, "source_text": "△江屹说：我是父亲。",
            "kind": "action", "shots": [1],
        }]
        put_json(path, mapping)
        result = write_pass_records(self.root)
        self.assertEqual(result["status"], "failed")
        self.assertIn("把发声误标", " ".join(result["episodes"]["01"]["reasons"]))
        self.assertFalse((self.root / "shots_and_matches/ep01-coverage-acceptance.json").exists())

    def test_malformed_mapping_kind_fails_closed_with_reason(self):
        self.manifest({"01": self.episode()})
        path, mapping = self.mapping()
        mapping["entries"][2]["kind"] = []
        put_json(path, mapping)
        result = audit_project(self.root)
        self.assertEqual(result["status"], "failed")
        self.assertIn("类型无效", " ".join(result["episodes"]["01"]["reasons"]))

    def test_failed_gate_makes_zero_paid_calls(self):
        self.manifest({"01": self.episode()})
        sent = []

        def fake_paid_sender():
            if paid_ready(self.root, ["01"])["status"] == "passed":
                sent.append("PUT")

        fake_paid_sender()  # Valid content without signed evidence cannot send.
        self.assertEqual(sent, [])
        self.assertEqual(paid_ready(self.root, ["01"])["status"], "blocked")
        write_pass_records(self.root)
        fake_paid_sender()
        self.assertEqual(sent, ["PUT"])
        # Stale bytes immediately block a formerly approved episode.
        put(self.root / "episodes/01.txt", SOURCE_01 + "\n江屹：改了。")
        fake_paid_sender()
        self.assertEqual(sent, ["PUT"])

    def test_cli_accept_and_gate_exit_codes(self):
        self.manifest({"01": self.episode("01"), "02": self.episode("02")})
        (self.root / "shots_and_matches/ep02-source-map.json").unlink()
        script = Path(__file__).resolve().parents[2] / "skills" / "tweet-drama-core" / "scripts" / "episode_coverage.py"

        def command(*args):
            return subprocess.run([sys.executable, "-X", "utf8", "-B", str(script), str(self.root), *args],
                                  capture_output=True, text=True, encoding="utf-8", check=False)

        self.assertEqual(command("gate", "01").returncode, 1)
        accepted = command("accept", "01")
        self.assertEqual(accepted.returncode, 0, accepted.stderr + accepted.stdout)
        self.assertEqual(command("gate", "01").returncode, 0)
        self.assertEqual(command("gate", "02").returncode, 1)


if __name__ == "__main__":
    unittest.main()
