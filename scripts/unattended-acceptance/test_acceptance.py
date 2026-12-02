import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from zipfile import ZipFile

spec = importlib.util.spec_from_file_location("acceptance", Path(__file__).with_name("run.py"))
acceptance = importlib.util.module_from_spec(spec)
spec.loader.exec_module(acceptance)


class TestSessionCaseBinding(unittest.TestCase):
    def test_handoff_requires_both_observed_counts_for_the_selected_sessions(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "counter.json"
            direction = "parent-child"
            self.assertFalse(acceptance.handoff_counts(path, direction)["verified"])
            for actual_direction, original, fresh, expected in [
                (direction, 1, 1, True), (direction, 2, 1, False), (direction, 1, 0, False),
                (direction, True, 1, False), ("child-child", 1, 1, False),
            ]:
                with self.subTest(actual_direction=actual_direction, original=original, fresh=fresh):
                    path.write_text(json.dumps({"direction": actual_direction, "original_puts": original,
                                                "new_package_puts": fresh}), encoding="utf-8")
                    result = acceptance.handoff_counts(path, direction)
                    self.assertEqual(result["verified"], expected)
                    if original == 2:
                        self.assertEqual(result["original_puts"], 2)

    def test_requires_the_original_project_method_and_paired_error(self):
        def call(seq, project, key):
            return {"type": "tool/call", "seq": seq, "data": {"callId": key, "name": "jubian_storyboard",
                    "arguments": json.dumps({"method": "select_assets", "script_id": project})}}

        def result(seq, key, failed):
            return {"type": "tool/result", "seq": seq, "data": {"message": {"toolCallId": key, "isError": failed,
                    "content": [{"type": "text", "text": "Incomplete material channel IDs"}]}}}

        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "session.zip"
            rows = [{"type": "session", "id": "fixture"}, call(1, 7359, "ok"), result(2, "ok", True),
                    call(3, 6943, "foreign"), result(4, "foreign", True), call(5, 7359, "success"), result(6, "success", False)]
            with ZipFile(path, "w") as archive:
                archive.writestr("session.v4.jsonl", "\n".join(map(json.dumps, rows)))
                archive.writestr("subagents/session.v4.jsonl", "not the owning execution")
            calls, origin = acceptance.archive_calls(path, 7359)
            self.assertEqual([row["seq"] for row in calls], [1])
            self.assertEqual(origin["sequences"], [[1, 2]])
            self.assertEqual(len(origin["sha256"]), 64)
            with self.assertRaisesRegex(ValueError, "no matching"):
                acceptance.archive_calls(path, 7315)


if __name__ == "__main__":
    unittest.main()
