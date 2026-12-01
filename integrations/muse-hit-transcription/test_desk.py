"""转写工作台: claim and prepare for a Bot, advisory checks, publish, release, restart, and the MCP tools end to end."""
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import time
import unittest
from unittest.mock import patch

import desk_mcp
from common import WorkError, digest, save
from desk import DEFAULT_STALL_SECONDS, STALL_REASON, Desk, Handler, Server, load_config, main
from station import StationError
from test_agent_runner import KEY, SECOND, WORKER, ManyStation, write_episode


class FakeBots:
    """Cloud Muse: two transcription Bots, their chats' running state and last turn ends; folder changes and
    messages are recorded."""

    def __init__(self):
        self.updates, self.sent, self.running, self.turns, self.attached, self.fresh = [], [], set(), {}, [], []
        self.chats = {"bot-1": "chat-1", "bot-2": "chat-2"}
        self.cwds = {}
        self.month = {"input": 1000, "cacheRead": 0, "cacheWrite": 0, "output": 100, "calls": 1}
        self.logs = {}

    def bot(self, endpoint, payload):
        if endpoint == "state":
            return {"bots": [{"id": "bot-1", "name": "转写1", "sessionId": self.chats["bot-1"], "model": "m/flash",
                              "capabilities": ["transcription-desk", "drama-transcribing"]},
                             {"id": "bot-2", "name": "转写2", "sessionId": self.chats["bot-2"], "model": "m/flash"}]}
        if endpoint == "bot-new-part":
            self.fresh.append(payload["botId"])
            return True
        if endpoint == "bot-capability":
            self.attached.append((payload["botId"], payload["name"], payload["attached"]))
            return []
        if endpoint == "usage-summary":
            return {"botId": payload["botId"], "month": dict(self.month)}
        if endpoint == "update-bot":
            self.updates.append(payload)
            return {"id": payload["id"]}
        if endpoint == "send":
            self.sent.append(payload)
            return True
        raise AssertionError(endpoint)

    def sessions(self):
        return [{"sessionId": sid, "running": True, "cwd": self.cwds.get(sid)} for sid in self.running]

    def last_turn(self, session):
        return self.turns.get(session, ("completed", None))

    def started_at(self):
        return getattr(self, "started", 0.0)

    def log_lines(self, session):
        return self.logs.get(session, [])


class DeskCase(unittest.TestCase):
    """A desk on two cached dramas with two Bots; no tests of its own."""

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        for key, count in ((KEY, 3), (SECOND, 2)):
            cache = self.root / "cache" / key
            cache.mkdir(parents=True)
            media = []
            for number in range(1, count + 1):
                video = cache / f"{number:04d}.mp4"
                video.write_bytes(key.encode() + bytes([number]))
                media.append({"index": number, "path": str(video), "bytes": video.stat().st_size, "sha256": digest(video), "durationSeconds": 60})
            save(cache / "source.json", {"seriesId": key, "media": media})
        self.cfg = {"stateRoot": str(self.root / "state"), "workspaceRoot": str(self.root / "workspace"),
                    "mediaCaches": [str(self.root / "cache")], "workerId": WORKER, "heartbeatSeconds": 1, "preset": "short-drama-v2",
                    "batchSize": 10, "followUps": 2, "batchTimeoutMinutes": 5, "pollSeconds": 0.01, "minSpeechCoverage": 0.5,
                    "stallSeconds": DEFAULT_STALL_SECONDS}
        self.station = ManyStation({KEY: "盛夏芬德拉", SECOND: "第二部剧"})
        self.station.claim = self.claim_with_counts(self.station.claim)
        self.bots = FakeBots()
        self.desk = Desk(self.cfg, self.station, self.bots)
        self.addCleanup(self.desk.close)
        # Preparation runs in its own thread; let it finish before the folders go.
        self.addCleanup(lambda: [thread.join(5) for thread in list(self.desk.threads.values())])

    def claim_with_counts(self, claim):
        def wrapped(worker, key):
            reply = claim(worker, key)
            reply["work"]["episodes"] = 3 if key == KEY else 2
            return reply
        return wrapped

    def ready(self, key):
        deadline = time.time() + 5
        while time.time() < deadline:
            row = self.desk.status({"work_id": "hongguo:" + key})
            if row["state"] != "preparing":
                return row
            time.sleep(0.02)
        self.fail("the drama never became ready")


class DeskTest(DeskCase):
    def test_a_claimed_drama_is_prepared_for_its_bot_checked_and_published(self):
        first = self.desk.claim({"work_id": "hongguo:" + KEY, "bot": "转写1"})
        self.assertEqual((first["state"], first["bot"]), ("preparing", "转写1"))
        row = self.ready(KEY)
        workspace = Path(row["workspace"])
        self.assertEqual(sorted(p.name for p in (workspace / "原片").iterdir()), ["0001.mp4", "0002.mp4", "0003.mp4"])
        self.assertEqual(self.bots.updates, [{"id": "bot-1", "workDir": str(workspace)}])
        self.assertEqual((row["done"], row["total"], row["publishable"]), (0, 3, False))
        self.assertIn("缺 episodes/第1集.md", row["open"][0]["missing"])
        write_episode(workspace, 1)
        write_episode(workspace, 2)
        with self.assertRaises(WorkError) as refused:
            self.desk.publish({"work_id": KEY})
        self.assertEqual(refused.exception.code, "INCOMPLETE")
        self.assertIn("第3集缺 episodes/第3集.md", str(refused.exception))
        write_episode(workspace, 3)
        row = self.desk.status({"work_id": KEY})
        self.assertEqual((row["done"], row["publishable"]), (3, True))
        self.assertIn(("progress", "转写1 转写中，已完成 3/3 集"), self.station.calls)
        self.assertEqual(self.desk.publish({"work_id": KEY})["state"], "published")
        self.assertEqual(self.station.done, {KEY: 3})
        self.assertFalse((workspace / "原片").exists())
        with self.assertRaises(WorkError) as again:
            self.desk.claim({"work_id": KEY, "bot": "转写1"})
        self.assertEqual(again.exception.code, "ALREADY_PUBLISHED")

    def test_claims_name_a_real_bot_that_holds_no_other_drama(self):
        with self.assertRaises(WorkError) as unknown:
            self.desk.claim({"work_id": KEY, "bot": "转写9"})
        self.assertEqual(unknown.exception.code, "UNKNOWN_BOT")
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        self.ready(KEY)
        self.assertEqual(self.desk.claim({"work_id": KEY, "bot": "转写1"})["state"], "ready")
        with self.assertRaises(WorkError) as taken:
            self.desk.claim({"work_id": KEY, "bot": "转写2"})
        self.assertEqual(taken.exception.code, "ALREADY_ASSIGNED")
        with self.assertRaises(WorkError) as busy:
            self.desk.claim({"work_id": SECOND, "bot": "转写1"})
        self.assertEqual(busy.exception.code, "BOT_BUSY")
        self.assertEqual(self.desk.claim({"work_id": SECOND, "bot": "转写2"})["bot"], "转写2")
        # 转写2 was made without the desk tools and the skill; the claim gives them to it, 转写1 already had them.
        self.assertEqual(self.bots.attached, [("bot-2", "transcription-desk", True), ("bot-2", "drama-transcribing", True)])

    def test_a_released_drama_goes_back_for_attention_and_keeps_its_work(self):
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        workspace = Path(self.ready(KEY)["workspace"])
        write_episode(workspace, 1)
        self.assertEqual(self.desk.release({"work_id": KEY, "reason": "第 2 集原片损坏"})["state"], "released")
        operation, stage, reason = self.station.calls[-1]
        self.assertEqual((operation, reason), ("attention", "第 2 集原片损坏"))
        self.assertRegex(stage, r"^BOT_RELEASED:[0-9a-f]{24}$")
        self.assertTrue((workspace / "episodes" / "第1集.md").is_file())
        self.assertEqual(json.loads((self.root / "state" / KEY / "station-outcome.json").read_text())["state"], "needs-attention")
        self.assertEqual(self.desk.claim({"work_id": SECOND, "bot": "转写1"})["state"], "preparing")

    def test_release_waits_until_the_owned_preparation_has_stopped(self):
        started, finish = threading.Event(), threading.Event()
        original = self.desk.production.media

        def slow_media(*args, check):
            started.set()
            finish.wait(5)
            check()
            self.fail("preparation continued after cancellation")
        self.desk.production.media = slow_media
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        self.assertTrue(started.wait(5))
        with patch("desk.PREPARATION_JOIN_SECONDS", 0):
            self.assertEqual(self.desk.release({"work_id": KEY, "reason": "下载工具在修"})["state"], "stopping")
        self.assertNotIn("attention", [call[0] for call in self.station.calls])
        with self.assertRaises(WorkError) as held:
            self.desk.claim({"work_id": KEY, "bot": "转写2"})
        self.assertEqual(held.exception.code, "ALREADY_ASSIGNED")
        finish.set()
        self.assertEqual(self.desk.release({"work_id": KEY, "reason": "下载工具在修"})["state"], "released")
        self.assertEqual(self.desk.status({"work_id": KEY})["state"], "released")
        self.assertEqual(self.bots.updates, [])
        self.desk.production.media = original
        self.desk.claim({"work_id": KEY, "bot": "转写2"})
        self.assertEqual(self.ready(KEY)["state"], "ready")
        self.assertEqual([row["id"] for row in self.bots.updates], ["bot-2"])

    def test_unconfirmed_worker_cleanup_keeps_the_lease(self):
        running, finish = threading.Event(), threading.Event()

        def unconfirmed(*args, check):
            running.set()
            finish.wait(5)
            raise WorkError("PREPARATION_STOP_UNCONFIRMED", "执行器状态不明")

        self.desk.production.media = unconfirmed
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        self.assertTrue(running.wait(5))
        finish.set()
        with self.assertRaises(WorkError) as blocked:
            self.desk.release({"work_id": KEY, "reason": "暂停"})
        self.assertEqual(blocked.exception.code, "PREPARATION_STOP_UNCONFIRMED")
        self.assertEqual(self.desk.status({"work_id": KEY})["state"], "stopping")
        self.assertNotIn("attention", [call[0] for call in self.station.calls])

    def test_restart_reconciles_only_the_release_with_the_saved_identity(self):
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        self.ready(KEY)
        used = []

        def attention(key, lease, stage, reason):
            used.append((key, lease, stage))
            raise StationError(None)

        reason = "原片错误"
        row = {"workId": "hongguo:" + KEY, "workerId": WORKER, "state": "needs-attention",
               "lastError": {"stage": "BOT_RELEASED:000000000000000000000000", "reason": reason}}
        self.station.attention = attention
        self.station.job = lambda _: row
        stale_receipt = self.root / "state" / KEY / ("release-" + "0" * 24 + ".json")
        save(stale_receipt, {"releaseId": "0" * 24, "lease": "old-lease-0123456789"})
        with self.assertRaises(StationError):
            self.desk.release({"work_id": KEY, "reason": reason})
        self.assertEqual(self.desk.status({"work_id": KEY})["state"], "stopping")
        receipt = self.root / "state" / KEY / f"release-{self.desk.load(KEY)['releaseId']}.json"
        self.assertEqual(receipt.stat().st_mode & 0o777, 0o600)
        row["lastError"]["stage"] = used[0][2]
        self.desk.close()
        again = Desk(self.cfg, self.station, self.bots)
        self.addCleanup(again.close)
        with patch.object(self.station, "claim", wraps=self.station.claim) as claim:
            again.resume()
            claim.assert_not_called()
        self.assertEqual(again.status({"work_id": KEY})["state"], "released")
        self.assertFalse(receipt.exists())
        self.assertEqual(used[0], used[1])

    def test_a_restart_without_a_cleanup_receipt_leaves_handoff_blocked(self):
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        self.ready(KEY)
        self.desk.close()
        record = self.desk.load(KEY)
        record.update(state="stopping", reason="准备进程未确认", releaseId="a" * 24)
        self.desk.save(KEY, record)
        again = Desk(self.cfg, self.station, self.bots)
        self.addCleanup(again.close)
        again.resume()
        status = again.status({"work_id": KEY})
        self.assertEqual(status["state"], "stopping")
        self.assertEqual(status["error"]["code"], "PREPARATION_STOP_UNCONFIRMED")
        self.assertNotIn("attention", [call[0] for call in self.station.calls])

    def test_status_reports_only_the_sanitized_worker_download_snapshot(self):
        worker = self.root / "worker"
        self.desk.production.worker_cfg["stateRoot"] = str(worker)
        path = worker / KEY / "download" / "progress.json"
        path.parent.mkdir(parents=True)
        save(path, {"stage": "waiting_retry", "totalEpisodes": 3, "verifiedEpisodes": 2, "missingEpisodes": [3],
                    "error": {"code": "network", "upstreamCode": "TIMEOUT", "message": "private upstream data"}})
        for state in ("preparing", "released"):
            self.desk.save(KEY, {"seriesId": KEY, "state": state})
            progress = self.desk.status({"work_id": KEY})["downloadProgress"]
            self.assertEqual(progress, {"stage": "waiting_retry", "totalEpisodes": 3, "verifiedEpisodes": 2,
                                        "missingEpisodes": [3], "error": {"code": "network", "upstreamCode": "TIMEOUT"}})

    def test_a_restarted_desk_claims_its_dramas_again_and_keeps_their_leases(self):
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        self.ready(KEY)
        self.desk.close()
        claims = []
        original = self.station.claim
        self.station.claim = lambda worker, key: (claims.append(key), original(worker, key))[1]
        again = Desk(self.cfg, self.station, self.bots)
        self.addCleanup(again.close)
        again.resume()
        self.assertEqual(claims, [KEY])
        self.assertEqual(again.status({"work_id": KEY})["lease"], "held")


class WatchTest(DeskCase):
    def test_an_interrupted_bot_is_nudged_after_two_idle_passes_and_episode_times_are_kept(self):
        self.cfg["watchSeconds"] = 0
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        workspace = Path(self.ready(KEY)["workspace"])
        write_episode(workspace, 1)
        self.bots.turns["chat-1"] = ("aborted", "disposed")
        self.desk.watch_once()
        self.assertEqual(self.bots.sent, [])
        self.desk.watch_once()
        self.assertEqual(len(self.bots.sent), 1)
        self.assertEqual(self.bots.sent[0]["sessionId"], "bot-1")
        self.assertTrue(self.bots.sent[0]["text"].startswith("刚才你这一轮被中断了"))
        self.bots.running.add("chat-1")
        self.desk.watch_once()
        self.desk.watch_once()
        self.assertEqual(len(self.bots.sent), 1)
        self.bots.running.clear()
        self.bots.turns["chat-1"] = ("completed", None)
        self.desk.watch_once()
        self.desk.watch_once()
        self.assertEqual(len(self.bots.sent), 1)
        row = self.desk.status({"work_id": KEY})
        self.assertEqual((row["done"], row["nudges"]), (1, 1))
        self.assertIsNotNone(row["firstDone"])


class RestartTest(DeskCase):
    def test_a_bot_idle_since_before_a_cloud_restart_is_nudged_once(self):
        self.cfg["watchSeconds"] = 0
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        self.ready(KEY)
        self.bots.logs["chat-1"] = [json.dumps({"type": "turn/end", "time": 1_000_000, "data": {"reason": {"kind": "completed"}}})]
        self.desk.watch_once()
        self.assertEqual(self.bots.sent, [], "a completed turn with no restart is left alone")
        self.bots.started = 2_000.0
        # Cloud Muse writes a bookkeeping event into every session when it starts; that is not the Bot working.
        self.bots.logs["chat-1"].append(json.dumps({"type": "session/end-seed", "time": 2_100_000, "data": {}}))
        self.desk.watch_once()
        self.assertEqual(len(self.bots.sent), 1)
        self.desk.watch_once()
        self.desk.watch_once()
        self.assertEqual(len(self.bots.sent), 1, "one nudge per restart")


class FreshPartTest(DeskCase):
    def test_a_bot_stopped_with_an_oversized_context_goes_on_in_a_fresh_part(self):
        self.cfg.update(watchSeconds=0, partTokenLimit=300_000)
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        self.ready(KEY)
        self.bots.turns["chat-1"] = ("error", "INVALID_REQUEST Upstream rejected the model request.")
        self.bots.logs["chat-1"] = [json.dumps({"type": "request/context", "data": {"workingContextTokens": 435_730}})]
        self.desk.watch_once()
        self.desk.watch_once()
        self.assertEqual(self.bots.fresh, ["bot-1"])
        self.assertEqual(len(self.bots.sent), 1)
        self.bots.turns["chat-1"] = ("aborted", "disposed")
        self.bots.logs["chat-1"] = [json.dumps({"type": "request/context", "data": {"workingContextTokens": 80_000}})]
        self.desk.watch_once()
        self.desk.watch_once()
        self.assertEqual(self.bots.fresh, ["bot-1"], "a small context is resumed in place")


class BetweenTurnsTest(DeskCase):
    def test_a_large_conversation_moves_to_a_fresh_part_only_when_no_sub_agent_runs(self):
        self.cfg.update(watchSeconds=0, partTokenLimit=300_000)
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        workspace = self.ready(KEY)["workspace"]
        self.bots.logs["chat-1"] = [json.dumps({"type": "request/context", "data": {"workingContextTokens": 334_532}})]
        self.bots.running.add("sub-1")
        self.bots.cwds["sub-1"] = workspace
        self.desk.watch_once()
        self.assertEqual(self.bots.fresh, [], "a running sub-agent would die with the part")
        self.bots.running.clear()
        self.desk.watch_once()
        self.assertEqual(self.bots.fresh, ["bot-1"])
        self.assertTrue(self.bots.sent[-1]["text"].startswith("你的对话太长了"))
        self.bots.logs["chat-1"] = [json.dumps({"type": "request/context", "data": {"workingContextTokens": 40_000}})]
        self.desk.watch_once()
        self.assertEqual(self.bots.fresh, ["bot-1"])

    def test_a_drama_down_to_its_last_episodes_is_left_alone(self):
        self.cfg.update(watchSeconds=0, partTokenLimit=300_000, freshPartMinLeft=3)
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        workspace = Path(self.ready(KEY)["workspace"])
        write_episode(workspace, 1)
        self.bots.logs["chat-1"] = [json.dumps({"type": "request/context", "data": {"workingContextTokens": 334_532}})]
        self.desk.watch_once()
        self.assertEqual(self.bots.fresh, [], "two episodes left, which may be on hold")


class MeasureTest(DeskCase):
    def test_spend_per_episode_and_quality_by_part_and_compaction_are_reported(self):
        self.cfg["prices"] = {"m/flash": {"input": 2, "cacheRead": 0.5, "output": 8}}
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        workspace = Path(self.ready(KEY)["workspace"])
        write_episode(workspace, 1)
        self.desk.watch_once()
        self.bots.logs["chat-1"] = [json.dumps({"type": "compaction/end", "time": 1})]
        write_episode(workspace, 2)
        self.desk.watch_once()
        self.bots.chats["bot-1"] = "chat-1b"
        write_episode(workspace, 3, qa=False)
        self.desk.watch_once()
        self.bots.month = {"input": 301000, "cacheRead": 0, "cacheWrite": 0, "output": 30100, "calls": 31}
        row = self.desk.status({"work_id": KEY})
        self.assertEqual(row["usage"]["tokens"], {"input": 300000, "cacheRead": 0, "cacheWrite": 0, "output": 30000, "calls": 30})
        self.assertEqual(row["usage"]["perEpisode"]["output"], 10000)
        self.assertEqual((row["usage"]["yuan"], row["usage"]["yuanPerEpisode"]), (0.84, 0.28))
        self.assertEqual(row["usage"]["speechMinutes"], 3.0)
        self.assertEqual([(q["part"], q["compactionsBefore"], q["episodes"], q["qaShare"]) for q in row["quality"]],
                         [(1, 0, [1], 1.0), (1, 1, [2], 1.0), (2, 0, [3], 0.0)])


class StallTest(DeskCase):
    """The watchdog: a drama the desk holds goes back to the 储备看板 after `stallSeconds` without any progress."""

    def attention(self):
        return [call for call in self.station.calls if call[0] == "attention"]

    def at(self, moment):
        """Run what follows as if the clock read `moment`."""
        return patch("desk.time.time", return_value=moment)

    def stuck_in_preparation(self):
        def broken(*args, check):
            raise WorkError("HONGGUO_DOWNLOAD", "红果下载需要处理（network），已保留原任务和已校验集")
        self.desk.production.media = broken
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        deadline = time.time() + 5
        while not (self.desk.load(KEY) or {}).get("error"):
            if time.time() > deadline:
                self.fail("the preparation never failed")
            time.sleep(0.02)

    def refuse_first_attention(self):
        """The station leaves the first hand-back unanswered; every call is recorded with its lease."""
        used, original = [], self.station.attention

        def attention(key, lease, stage, reason):
            used.append((lease, stage, reason))
            if len(used) == 1:
                raise StationError(None)
            return original(key, lease, stage, reason)
        self.station.attention = attention
        self.station.job = lambda _: {"workId": "hongguo:" + KEY, "state": "downloading", "workerId": WORKER}
        return used

    def test_a_bot_at_work_is_never_stalled(self):
        stall = self.cfg["stallSeconds"]
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        workspace = Path(self.ready(KEY)["workspace"])
        moment = time.time()
        self.desk.watch_once()
        # Its chat runs a turn.
        moment += stall + 60
        self.bots.running.add("chat-1")
        with self.at(moment):
            self.desk.watch_once()
        self.bots.running.clear()
        # Its newest activity is a minute old.
        moment += stall + 60
        self.bots.logs["chat-1"] = [json.dumps({"type": "tool/call", "time": (moment - 60) * 1000})]
        with self.at(moment):
            self.desk.watch_once()
        # A sub-agent works in the drama's workspace.
        moment += stall + 60
        self.bots.running.add("sub-1")
        self.bots.cwds["sub-1"] = str(workspace)
        with self.at(moment):
            self.desk.watch_once()
        self.bots.running.clear()
        # A sub-agent that has finished wrote a draft a minute ago.
        moment += stall + 60
        draft = workspace / "episodes" / "第2集.md"
        draft.parent.mkdir(parents=True, exist_ok=True)
        draft.write_text("第2集\n", encoding="utf-8")
        os.utime(draft, (moment - 60, moment - 60))
        with self.at(moment):
            self.desk.watch_once()
        self.assertEqual(self.attention(), [])
        row = self.desk.status({"work_id": KEY})
        self.assertEqual((row["state"], row["lease"]), ("ready", "held"))

    def test_a_native_episode_worker_record_keeps_a_ready_drama_on_the_desk(self):
        worker = self.root / "worker"
        self.desk.production.worker_cfg["stateRoot"] = str(worker)
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        self.assertEqual(self.ready(KEY)["state"], "ready")
        moment = time.time()
        self.desk.watch_once()
        moment += self.cfg["stallSeconds"] + 60
        record = worker / KEY / "records" / "0002.json"
        record.parent.mkdir(parents=True)
        record.write_text('{"status":"candidate-ready"}', encoding="utf-8")
        os.utime(record, (moment - 60, moment - 60))
        with self.at(moment):
            self.desk.watch_once()
        self.assertEqual(self.attention(), [])
        self.assertEqual(self.desk.status({"work_id": KEY})["state"], "ready")

    def test_a_preparation_that_moves_or_waits_out_its_retry_is_not_stalled(self):
        stall = self.cfg["stallSeconds"]
        worker = self.root / "worker"
        self.desk.production.worker_cfg["stateRoot"] = str(worker)
        download = worker / KEY / "download"
        (download / "downloads").mkdir(parents=True)
        running, finish = threading.Event(), threading.Event()
        self.addCleanup(finish.set)

        def downloading(*args, check):
            running.set()
            finish.wait(10)
            check()
            raise WorkError("HONGGUO_DOWNLOAD", "红果下载需要处理（network），已保留原任务和已校验集")
        self.desk.production.media = downloading
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        self.assertTrue(running.wait(5))
        moment = time.time()
        self.desk.watch_once()
        # The downloader wrote an episode a minute ago.
        moment += stall + 60
        episode = download / "downloads" / "0001.mp4"
        episode.write_bytes(b"video")
        os.utime(episode, (moment - 60, moment - 60))
        with self.at(moment):
            self.desk.watch_once()
        # The desk copied an episode into the workspace's 原片 a minute ago.
        moment += stall + 60
        copy = self.desk.production.workspace_for(KEY, "盛夏芬德拉") / "原片" / "0001.mp4"
        copy.parent.mkdir(parents=True)
        copy.write_bytes(b"video")
        os.utime(copy, (moment - 60, moment - 60))
        with self.at(moment):
            self.desk.watch_once()
        # It waits out its retry cooldown.
        moment += stall + 60
        save(download / "progress.json", {"stage": "waiting_retry", "totalEpisodes": 3, "verifiedEpisodes": 1, "missingEpisodes": [2, 3]})
        with self.at(moment):
            self.desk.watch_once()
        self.assertEqual(self.attention(), [])
        self.assertEqual(self.desk.status({"work_id": KEY})["state"], "preparing")

    def test_a_drama_stuck_in_preparation_goes_back_with_the_fixed_reason(self):
        stall = self.cfg["stallSeconds"]
        self.stuck_in_preparation()
        lease = self.desk.leases[KEY]
        used, original = [], self.station.attention
        self.station.attention = lambda key, value, stage, reason: (used.append(value), original(key, value, stage, reason))[1]
        moment = time.time()
        self.desk.watch_once()
        with self.at(moment + stall - 60):
            self.desk.watch_once()
        self.assertEqual(self.attention(), [], "not quiet for long enough yet")
        with patch.object(self.desk, "log") as log, self.at(moment + stall + 60):
            self.desk.watch_once()
            self.desk.watch_once()
        [(_, stage, reason)] = self.attention()
        self.assertRegex(stage, r"^STALLED:[0-9a-f]{24}$")
        self.assertEqual(reason, STALL_REASON)
        self.assertTrue(STALL_REASON.startswith("stalled"))
        self.assertLessEqual(len(STALL_REASON), 400, "the station keeps the whole reason")
        self.assertEqual(used, [lease.value])
        events = [call.kwargs for call in log.call_args_list]
        self.assertEqual([(row["series"], row["state"]) for row in events if row["event"] == "stalled"], [(KEY, "preparing")])
        self.assertIn({"event": "released", "series": KEY, "reason": STALL_REASON}, events)
        self.assertNotIn(KEY, self.desk.leases)
        self.assertFalse(lease.thread.is_alive(), "the heartbeat stopped")
        row = self.desk.status({"work_id": KEY})
        self.assertEqual((row["state"], row["lease"], row["reason"], row["stall"]["from"]), ("released", "none", STALL_REASON, "preparing"))
        self.assertEqual(json.loads((self.root / "state" / KEY / "station-outcome.json").read_text())["state"], "needs-attention")
        self.assertEqual(self.desk.claim({"work_id": SECOND, "bot": "转写1"})["state"], "preparing", "the Bot is free again")

    def test_a_ready_drama_whose_bot_went_quiet_keeps_its_work_for_the_next_bot(self):
        stall = self.cfg["stallSeconds"]
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        workspace = Path(self.ready(KEY)["workspace"])
        write_episode(workspace, 1)
        jobs = workspace / "transcript" / "jobs"
        jobs.mkdir(parents=True)
        save(jobs / "0001-v1.json", {"status": "complete", "job_id": "job-1"})
        save(jobs / "0002-v1.json", {"status": "processing", "job_id": "job-2"})
        # What a native episode session leaves behind: its receipt and admission marker, and its recorded Session.
        native = self.root / "worker" / KEY / "episodes" / "0002"
        records = self.root / "worker" / KEY / "records"
        for path, content in ((native / "transcript" / "jobs" / "0002-v1.json", b'{}\n'),
                              (native / ".recognition-admitted.json", b'{"callId": "c-1"}\n'),
                              (records / "0002.json", b'{"status": "candidate-ready"}\n'),
                              (records / "0002.events" / "001.jsonl", b'{"method": "tool/call"}\n')):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)
        kept = {path: path.read_bytes() for folder in (workspace, self.root / "worker" / KEY)
                for path in folder.rglob("*") if path.is_file()}
        originals = {path: path.stat().st_mtime_ns for path in (workspace / "原片").iterdir()}
        moment = time.time()
        self.desk.watch_once()
        with self.at(moment + stall + 60):
            self.desk.watch_once()
        [(_, stage, reason)] = self.attention()
        self.assertEqual(reason, STALL_REASON)
        self.assertIn("inspect", reason)
        self.assertNotIn("refresh", reason)
        row = self.desk.status({"work_id": KEY})
        self.assertEqual((row["state"], row["stall"]["from"]), ("released", "ready"))
        self.assertIn("inspect", row["note"])
        self.assertNotIn("refresh", row["note"])
        self.assertEqual(row["speechPending"], 1, "the receipt that records a pending task is reported for an inspect")
        self.assertEqual({path: path.read_bytes() for path in kept}, kept, "nothing is deleted or rewritten")
        # Queued again, the drama goes to the next Bot in the same workspace with its episodes and receipts.
        self.desk.claim({"work_id": KEY, "bot": "转写2"})
        row = self.ready(KEY)
        self.assertEqual((row["workspace"], row["done"], row["receipts"]), (str(workspace), 1, 2))
        self.assertIn("inspect", row["note"])
        self.assertIn(".recognition-admitted.json", row["note"])
        self.assertNotIn("refresh", row["note"])
        self.assertEqual({path: path.read_bytes() for path in kept}, kept)
        self.assertEqual({path: path.stat().st_mtime_ns for path in originals}, originals, "原片 is not copied again")
        self.assertEqual([update["id"] for update in self.bots.updates], ["bot-1", "bot-2"])

    def test_an_unconfirmed_hand_back_is_finished_on_the_next_pass(self):
        stall = self.cfg["stallSeconds"]
        self.stuck_in_preparation()
        lease = self.desk.leases[KEY]
        used = self.refuse_first_attention()
        moment = time.time()
        self.desk.watch_once()
        with self.at(moment + stall + 60):
            self.desk.watch_once()
        row = self.desk.status({"work_id": KEY})
        self.assertEqual((row["state"], row["lease"], row["error"]["code"]), ("stopping", "held", "STATION_UNAVAILABLE"))
        self.desk.watch_once()
        self.desk.watch_once()
        self.assertEqual(self.desk.status({"work_id": KEY})["state"], "released")
        self.assertEqual(len(used), 2)
        self.assertEqual(used[0], used[1], "the same lease, stage and reason")
        self.assertEqual(used[0][0], lease.value)

    def test_a_restart_finishes_a_pending_hand_back_with_its_original_identity(self):
        stall = self.cfg["stallSeconds"]
        self.stuck_in_preparation()
        used = self.refuse_first_attention()
        moment = time.time()
        self.desk.watch_once()
        with self.at(moment + stall + 60):
            self.desk.watch_once()
        self.desk.close()
        again = Desk(self.cfg, self.station, self.bots)
        self.addCleanup(again.close)
        again.resume()
        self.assertEqual(again.status({"work_id": KEY})["state"], "released")
        self.assertEqual(len(used), 2)
        self.assertEqual(used[0], used[1])
        self.assertRegex(used[1][1], r"^STALLED:")

    def test_time_cloud_muse_could_not_be_read_is_not_held_against_a_bot(self):
        stall = self.cfg["stallSeconds"]
        self.desk.claim({"work_id": KEY, "bot": "转写1"})
        self.ready(KEY)
        moment = time.time()
        self.desk.watch_once()
        with patch.object(self.bots, "bot", side_effect=WorkError("MUSE_UNAVAILABLE", "云端 Muse 无法连接")), self.at(moment + stall + 60):
            self.desk.watch_once()
        with self.at(moment + stall + 120):
            self.desk.watch_once()
        self.assertEqual(self.attention(), [], "the quiet time starts again once cloud Muse answers")
        with self.at(moment + 2 * stall + 180):
            self.desk.watch_once()
        self.assertEqual([reason for _, _, reason in self.attention()], [STALL_REASON])

    def test_a_drama_without_a_confirmed_lease_is_left_alone(self):
        stall = self.cfg["stallSeconds"]
        self.stuck_in_preparation()
        lease = self.desk.leases[KEY]
        # The station stops confirming the heartbeat.
        self.station.progress = lambda *args, **changes: (_ for _ in ()).throw(StationError(409))
        deadline = time.time() + 10
        while not lease.fault:
            if time.time() > deadline:
                self.fail("the heartbeat never failed")
            time.sleep(0.05)
        moment = time.time()
        with self.at(moment + stall + 60):
            self.desk.watch_once()
        self.assertEqual(self.attention(), [])
        self.assertEqual((self.desk.status({"work_id": KEY})["state"], self.desk.status({"work_id": KEY})["lease"]), ("preparing", "lost"))
        # After a restart the station names another worker for the drama, so this desk holds no lease on it.
        self.desk.close()
        self.station.claim = lambda worker, key: {"job": {"workId": "hongguo:" + key, "state": "downloading", "workerId": "another-worker"},
                                                  "lease": "lease-" + "y" * 20}
        again = Desk(self.cfg, self.station, self.bots)
        self.addCleanup(again.close)
        again.resume()
        with self.at(time.time() + stall + 60):
            again.watch_once()
        self.assertEqual(self.attention(), [])
        self.assertEqual((again.status({"work_id": KEY})["state"], again.status({"work_id": KEY})["lease"]), ("preparing", "none"))


class ConfigTest(unittest.TestCase):
    def test_stall_seconds_is_a_whole_number_of_seconds_in_range_with_a_default(self):
        with TemporaryDirectory() as folder:
            path = Path(folder).resolve() / "desk.json"
            path.write_text(json.dumps({"workerId": WORKER}), encoding="utf-8")
            self.assertEqual(load_config(path)["stallSeconds"], DEFAULT_STALL_SECONDS)
            for value in (3600, 86400):
                path.write_text(json.dumps({"stallSeconds": value}), encoding="utf-8")
                self.assertEqual(load_config(path)["stallSeconds"], value)
            for value in (3599, 0, -1, 86401, 10800.0, "10800", True, None):
                path.write_text(json.dumps({"stallSeconds": value}), encoding="utf-8")
                with self.assertRaises(WorkError) as refused:
                    load_config(path)
                self.assertEqual(refused.exception.code, "INVALID_CONFIG")
                self.assertIn("stallSeconds", str(refused.exception))
                self.assertIn("3600", str(refused.exception))
                self.assertIn("86400", str(refused.exception))

    def test_the_desk_does_not_start_with_an_invalid_stall_time(self):
        with TemporaryDirectory() as folder:
            path = Path(folder).resolve() / "desk.json"
            path.write_text(json.dumps({"stallSeconds": 60}), encoding="utf-8")
            with patch("sys.argv", ["desk.py", str(path)]), patch("desk.serve") as serve:
                with self.assertRaises(SystemExit) as stopped:
                    main()
            serve.assert_not_called()
            self.assertIn("stallSeconds", str(stopped.exception.code))


class ToolsTest(unittest.TestCase):
    def test_the_bot_tools_reach_the_desk_through_its_socket(self):
        with TemporaryDirectory(dir="/tmp") as folder:
            path = str(Path(folder).resolve() / "d.sock")

            class Fake:
                def execute(self, request):
                    if request["operation"] == "status":
                        raise WorkError("NOT_ON_DESK", "工作台没有这部剧；先用 drama_claim 领取")
                    return {"echo": request}
            with Server(path, Handler) as server:
                server.desk = Fake()
                thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
                thread.start()
                try:
                    listed = desk_mcp.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, path)
                    self.assertEqual([tool["name"] for tool in listed["result"]["tools"]],
                                     ["reserve_list", "drama_claim", "drama_status", "drama_publish", "drama_release"])
                    claim = desk_mcp.handle({"jsonrpc": "2.0", "id": 2, "method": "tools/call",
                                             "params": {"name": "drama_claim", "arguments": {"work_id": "hongguo:" + KEY, "bot": "转写1"}}}, path)
                    self.assertEqual(json.loads(claim["result"]["content"][0]["text"]),
                                     {"echo": {"operation": "claim", "args": {"work_id": "hongguo:" + KEY, "bot": "转写1"}}})
                    status = desk_mcp.handle({"jsonrpc": "2.0", "id": 3, "method": "tools/call",
                                              "params": {"name": "drama_status", "arguments": {"work_id": KEY}}}, path)
                    self.assertTrue(status["result"]["isError"])
                    self.assertEqual(json.loads(status["result"]["content"][0]["text"])["code"], "NOT_ON_DESK")
                    missing = desk_mcp.handle({"jsonrpc": "2.0", "id": 4, "method": "tools/call",
                                               "params": {"name": "drama_release", "arguments": {"work_id": KEY}}}, path)
                    self.assertEqual(json.loads(missing["result"]["content"][0]["text"])["code"], "INVALID_ARGUMENTS")
                finally:
                    server.shutdown()
        gone = desk_mcp.handle({"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "reserve_list", "arguments": {}}},
                               "/tmp/no-such-desk.sock")
        self.assertEqual(json.loads(gone["result"]["content"][0]["text"])["code"], "DESK_UNAVAILABLE")


if __name__ == "__main__":
    unittest.main()
