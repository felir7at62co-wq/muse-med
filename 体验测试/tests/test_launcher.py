"""Exercise the macOS experience launcher with temporary executables and a simulated CDP port."""

import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import time
import unittest


SCRIPTS = Path(__file__).resolve().parents[1]
ELECTRON = Path("apps/desktop/.desktop-build/development/Muse Dev.app/Contents/MacOS/Electron")
DATA = Path("apps/desktop/.desktop-build/development")


class LauncherTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.repo = self.root / "体验 main"
        self.scripts = self.repo / "体验测试"
        self.scripts.mkdir(parents=True)
        self.launcher = self.scripts / "启动测试版.sh"
        shutil.copy(SCRIPTS / self.launcher.name, self.launcher)
        self.check = self.scripts / "检查测试版更新.sh"
        shutil.copy(SCRIPTS / self.check.name, self.check)
        self.home = self.root / "home"
        self.bin = self.home / ".local/bin"
        self.bin.mkdir(parents=True)
        self.tree = self.home / ".muse-dev/test-app/checkout"
        self.app = self.tree / ELECTRON
        self.bundle = self.app.parents[2]
        self.legacy = self.repo / ELECTRON
        self.legacy.parent.mkdir(parents=True)
        self.copy_sleep(self.legacy)
        self.copy_sleep(self.root / "signed-sleep")
        self.env = dict(PATH=os.defpath, LC_ALL="C", HOME=str(self.home), FIXTURE=str(self.root),
                        APP=str(self.app), TREE=str(self.tree), REPO=str(self.repo),
                        GIT_CONFIG_NOSYSTEM="1", MUSE_HEAVY_SLOTS="7")
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "fixture")
        self.git("config", "user.email", "fixture@example.invalid")
        self.commit("base", "seed", "base\n")
        self.sha = self.git("rev-parse", "--short=10", "HEAD")
        self.receipt = self.scripts / "已测/测试版.txt"
        self.receipt.parent.mkdir()
        self.shim("muse-heavy", '''
echo "queue $MUSE_HEAVY_SLOTS $1" >> "$FIXTURE/calls"
shift
exec "$@"
''')
        self.shim("pnpm", '''
echo "$*" >> "$FIXTURE/calls"
if [ "$1" = muse:desktop:start ]; then
  env | grep -E '^(DSH_HOME|MUSE_HOME|DSH_DESKTOP_USER_DATA_DIR)=' | sort > "$FIXTURE/launch-env"
  pwd > "$FIXTURE/launch-cwd"
  : > "$FIXTURE/starting"
  if [ -f "$FIXTURE/unrelated" ]; then
    while [ ! -f "$FIXTURE/polled-twice" ]; do /bin/sleep 0.02; done
    exit 1
  fi
  "$APP" 60 & child=$!
  echo "$child" > "$FIXTURE/new-app"
  echo "$child" > "$FIXTURE/listener"
  if [ -f "$FIXTURE/unready" ]; then
    while kill -0 "$child" 2>/dev/null && [ ! -f "$FIXTURE/polled-twice" ]; do /bin/sleep 0.02; done
    kill "$child" 2>/dev/null
  fi
  wait "$child"
elif [ "$1" = install ]; then
  pwd > "$FIXTURE/build-cwd"
  if [ ! -f "$APP" ]; then mkdir -p "$(dirname "$APP")" && cp "$FIXTURE/signed-sleep" "$APP"; fi
  : > "$FIXTURE/building"
  while [ -f "$FIXTURE/queue-wait" ]; do /bin/sleep 0.02; done
  if [ -f "$FIXTURE/move-main" ]; then (cd "$REPO" && echo moved >> seed && git commit -qam moved); fi
elif [ "$4" = build ] && [ "$2" = third_party/plugins/toolchain ]; then
  if [ -f "$FIXTURE/fail" ]; then exit 1; fi
  if [ -f "$FIXTURE/fail-once" ]; then rm "$FIXTURE/fail-once"; exit 1; fi
elif [ "$4" = node ] && [ -f "$FIXTURE/drift" ]; then
  echo changed >> seed
fi
''')
        self.shim("lsof", '''
pid=$(cat "$FIXTURE/listener" 2>/dev/null) || exit 1
state=$(/bin/ps -p "$pid" -o stat=) || exit 1
case "$state" in *Z*) exit 1;; esac
if [ -f "$FIXTURE/unrelated" ] && [ -f "$FIXTURE/starting" ]; then
  if [ -f "$FIXTURE/polled" ]; then : > "$FIXTURE/polled-twice"; fi
  : > "$FIXTURE/polled"
fi
echo "$pid"
''')
        self.shim("curl", '''
echo cdp >> "$FIXTURE/calls"
if [ -f "$FIXTURE/polled" ]; then : > "$FIXTURE/polled-twice"; fi
: > "$FIXTURE/polled"
if [ -f "$FIXTURE/drift-at-ready" ]; then echo changed >> "$TREE/seed"; fi
cat "$FIXTURE/targets"
''')
        self.shim("open", 'echo "open $*" >> "$FIXTURE/calls"')
        self.shim("sleep", 'exec /bin/sleep 0.025')
        # A broad selector is recorded, never executed against the host.
        self.shim("pkill", 'echo "broad $*" >> "$FIXTURE/calls"')
        self.shim("pgrep", 'exit 1')
        self.touch("targets", json.dumps([{"type": "page", "url": "dsh-app://app/index.html"}]))
        self.addCleanup(self.cleanup_launched_app)

    def git(self, *args, cwd=None):
        return subprocess.check_output(["git", *args], cwd=cwd or self.repo, env=self.env, text=True).strip()

    def commit(self, message, path, text="updated\n"):
        (self.repo / path).parent.mkdir(parents=True, exist_ok=True)
        (self.repo / path).write_text(text)
        self.git("add", path)
        self.git("commit", "-qm", message)

    def shim(self, name, body):
        shim = self.bin / name
        shim.write_text("#!/bin/sh\n" + body + "\n")
        shim.chmod(0o755)

    def touch(self, name, value=""):
        (self.root / name).write_text(value)

    def calls(self):
        path = self.root / "calls"
        return path.read_text().splitlines() if path.exists() else []

    def launch(self):
        return subprocess.Popen(["/bin/zsh", self.launcher], cwd=self.root, env=self.env,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)

    def finish(self, proc, success):
        output = proc.communicate(timeout=18)[0]
        self.assertEqual(proc.returncode == 0, success, output)
        return output

    def wait_file(self, name):
        end = time.monotonic() + 8
        while not (self.root / name).exists():
            if time.monotonic() > end:
                self.fail(f"fixture did not reach {name}")
            time.sleep(0.02)

    def copy_sleep(self, path):
        shutil.copy("/bin/sleep", path)
        # A relocated Apple platform binary needs an ad hoc signature on macOS.
        subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", path],
                       check=True, capture_output=True)

    def process(self, path, *, ignore_term=False):
        args = [str(path), "60"]
        if ignore_term:
            args = ["/bin/sh", "-c", 'trap "" TERM; exec "$@"', "fixture", *args]
        proc = subprocess.Popen(args)
        self.addCleanup(lambda: (proc.kill(), proc.wait(timeout=3)))
        return proc

    def alive(self, pid):
        state = subprocess.run(["/bin/ps", "-p", str(pid), "-o", "stat="], capture_output=True, text=True)
        return state.returncode == 0 and "Z" not in state.stdout

    def launched_pid(self):
        return int((self.root / "new-app").read_text())

    def quit_launched_app(self):
        pid = self.launched_pid()
        os.kill(pid, signal.SIGTERM)
        end = time.monotonic() + 8
        while self.alive(pid):
            if time.monotonic() > end:
                self.fail("launched app did not quit")
            time.sleep(0.02)

    def cleanup_launched_app(self):
        self.touch("polled-twice")
        pid_file = self.root / "new-app"
        if pid_file.exists():
            pid = int(pid_file.read_text())
            cmd = subprocess.run(["/bin/ps", "-ww", "-p", str(pid), "-o", "comm="],
                                 capture_output=True, text=True, env=dict(self.env, LC_ALL="en_US.UTF-8"))
            if cmd.stdout.strip() == str(self.app):
                os.kill(pid, signal.SIGTERM)

    def running_old(self, *, ignore_term=False):
        old = self.process(self.legacy, ignore_term=ignore_term)
        self.touch("listener", str(old.pid))
        started = subprocess.check_output(["/bin/ps", "-p", str(old.pid), "-o", "lstart="],
                                          env=dict(self.env, LC_ALL="C", TZ="UTC"), text=True).rstrip("\n")
        self.receipt.write_text(f"main 0000000000\n打开于 上一次\n实例 {old.pid} {started}\n")
        return old

    def test_replaces_only_old_app_after_all_build_steps_and_serializes_receipts(self):
        old = self.running_old()
        foreign_app = self.root / "another worktree" / ELECTRON
        foreign_app.parent.mkdir(parents=True)
        self.copy_sleep(foreign_app)
        foreign = self.process(foreign_app)
        self.touch("queue-wait")
        self.touch("fail-once")
        first = self.launch()
        try:
            self.wait_file("building")
            previous = self.receipt.read_text()
            self.assertEqual(previous.splitlines()[0], "main 0000000000")
            self.assertIn("下一版构建中", previous)
            self.assertIsNone(old.poll())
            self.finish(self.launch(), False)
            self.assertEqual(self.receipt.read_text(), previous)
        finally:
            (self.root / "queue-wait").unlink()
            self.finish(first, True)
        self.assertIsNotNone(old.poll())
        self.assertIsNone(foreign.poll())
        calls = self.calls()
        self.assertEqual(calls.count("queue 2 ux-test-build"), 2)
        build = " ".join(["--dir third_party/plugins/toolchain run build --out", str(self.tree / DATA / "community-plugins")])
        downloads = build.replace("run build", "exec node ../build-downloads.mjs")
        self.assertIn([build, downloads, "muse:desktop:start"], [calls[i:i+3] for i in range(len(calls))])
        self.assertFalse(any(line.startswith("broad ") for line in calls), calls)
        lines = self.receipt.read_text().splitlines()
        self.assertEqual(lines[0], f"main {self.sha}")
        self.assertTrue(lines[2].startswith("实例 " + (self.root / "new-app").read_text().strip() + " "))

    def test_launch_runs_the_build_checkout_against_the_main_checkout_data(self):
        cache = self.repo / "apps/desktop/.desktop-build/downloads/runtime.bin"
        cache.parent.mkdir(parents=True)
        cache.write_text("cached\n")
        self.env.update(DSH_HOME="/elsewhere", MUSE_HOME="/elsewhere", DSH_DESKTOP_USER_DATA_DIR="/elsewhere")
        self.finish(self.launch(), True)
        data = self.repo / DATA
        self.assertEqual((self.root / "launch-env").read_text().splitlines(), [
            f"DSH_DESKTOP_USER_DATA_DIR={data / 'electron-user-data'}",
            f"DSH_HOME={data / 'home'}",
            f"MUSE_HOME={data / 'home'}",
        ])
        self.assertEqual((self.root / "launch-cwd").read_text().strip(), str(self.tree))
        self.assertEqual((self.root / "build-cwd").read_text().strip(), str(self.tree))
        self.assertEqual((self.tree / "apps/desktop/.desktop-build/downloads/runtime.bin").read_text(), "cached\n")

    def test_second_open_brings_the_running_build_forward_without_rebuilding(self):
        self.finish(self.launch(), True)
        first = self.launched_pid()
        (self.root / "calls").unlink()
        output = self.finish(self.launch(), True)
        self.assertIn(f"open {self.bundle}", self.calls())
        self.assertNotIn("install --frozen-lockfile", self.calls())
        self.assertNotIn("muse:desktop:start", self.calls())
        self.assertTrue(self.alive(first))
        self.assertEqual(self.launched_pid(), first)
        self.assertIn("已在运行", output)

    def test_closed_up_to_date_build_starts_without_rebuilding(self):
        self.finish(self.launch(), True)
        self.quit_launched_app()
        (self.root / "calls").unlink()
        self.finish(self.launch(), True)
        self.assertNotIn("install --frozen-lockfile", self.calls())
        self.assertIn("muse:desktop:start", self.calls())
        self.assertEqual(self.receipt.read_text().splitlines()[0], f"main {self.sha}")

    def test_docs_only_main_change_reuses_the_build(self):
        self.finish(self.launch(), True)
        self.commit("docs", "docs/example.md")
        (self.root / "calls").unlink()
        output = self.finish(self.launch(), True)
        self.assertNotIn("install --frozen-lockfile", self.calls())
        self.assertIn("已是最新", output)
        self.assertEqual(self.receipt.read_text().splitlines()[0], f"main {self.sha}")

    def test_product_change_rebuilds_and_replaces_the_running_build(self):
        self.finish(self.launch(), True)
        first = self.launched_pid()
        self.commit("product", "packages/example/src/index.ts")
        sha = self.git("rev-parse", "--short=10", "HEAD")
        (self.root / "calls").unlink()
        self.finish(self.launch(), True)
        self.assertIn("install --frozen-lockfile", self.calls())
        self.assertFalse(self.alive(first))
        self.assertNotEqual(self.launched_pid(), first)
        self.assertEqual(self.receipt.read_text().splitlines()[0], f"main {sha}")
        self.assertEqual(self.git("rev-parse", "--short=10", "HEAD", cwd=self.tree), sha)

    def assert_old_kept(self, marker):
        old = self.running_old()
        self.touch(marker)
        self.finish(self.launch(), False)
        self.assertIsNone(old.poll())
        self.assertEqual(self.receipt.read_text().splitlines()[0], "main 0000000000")
        self.assertFalse((self.root / "starting").exists())

    def test_failed_plugin_build_keeps_old_app(self):
        self.assert_old_kept("fail")
        self.assertEqual(self.calls().count("queue 2 ux-test-build"), 2)
        self.assertFalse((self.home / ".muse-dev/test-app/built").exists())

    def test_old_app_that_does_not_quit_is_kept_and_never_killed(self):
        old = self.running_old(ignore_term=True)
        foreign_app = self.root / "other worktree" / ELECTRON
        foreign_app.parent.mkdir(parents=True)
        self.copy_sleep(foreign_app)
        foreign = self.process(foreign_app, ignore_term=True)
        output = self.finish(self.launch(), False)
        self.assertIn("旧版没有退出", output)
        self.assertIsNone(old.poll())
        self.assertIsNone(foreign.poll())
        self.assertFalse((self.root / "starting").exists())
        lines = self.receipt.read_text().splitlines()
        self.assertEqual(lines[0], "main 0000000000")
        self.assertIn("旧版没有退出", lines[1])
        old.kill()
        old.wait(timeout=3)
        (self.root / "calls").unlink()
        self.finish(self.launch(), True)
        self.assertNotIn("install --frozen-lockfile", self.calls())

    def test_missing_heavy_queue_builds_desktop_and_plugins_before_switch(self):
        old = self.running_old()
        (self.bin / "muse-heavy").unlink()
        self.finish(self.launch(), True)
        output = self.tree / DATA / "community-plugins"
        self.assertEqual(self.calls()[:7], [
            "install --frozen-lockfile",
            "--filter @deepseek-ai/dsh-desktop exec install-electron",
            "run build:artifacts",
            "--dir apps/desktop run build",
            f"--dir third_party/plugins/toolchain run build --out {output}",
            f"--dir third_party/plugins/toolchain exec node ../build-downloads.mjs --out {output}",
            "muse:desktop:start",
        ])
        self.assertIsNotNone(old.poll())
        self.assertEqual(self.receipt.read_text().splitlines()[0], f"main {self.sha}")

    def test_failed_direct_build_keeps_old_app(self):
        (self.bin / "muse-heavy").unlink()
        self.assert_old_kept("fail")
        self.assertEqual(self.calls().count("install --frozen-lockfile"), 2)

    def test_edit_in_build_checkout_during_build_keeps_old_app(self):
        self.assert_old_kept("drift")

    def test_main_movement_during_build_still_switches_to_the_built_commit(self):
        full = self.git("rev-parse", "HEAD")
        old = self.running_old()
        self.touch("move-main")
        self.finish(self.launch(), True)
        self.assertIsNotNone(old.poll())
        self.assertNotEqual(self.git("rev-parse", "HEAD"), full)
        self.assertEqual(self.receipt.read_text().splitlines()[0], f"main {self.sha}")
        self.assertEqual(self.git("rev-parse", "HEAD", cwd=self.tree), full)

    def test_uncommitted_main_checkout_edit_is_not_built(self):
        (self.repo / "seed").write_text("dirty\n")
        self.finish(self.launch(), True)
        self.assertEqual((self.tree / "seed").read_text(), "base\n")

    def test_foreign_listener_blocks_switch_before_any_signals(self):
        old = self.running_old()
        foreign = self.process("/bin/sleep")
        self.touch("listener", str(foreign.pid))
        self.finish(self.launch(), False)
        self.assertIsNone(old.poll())
        self.assertIsNone(foreign.poll())
        self.assertFalse((self.root / "starting").exists())
        self.assertNotIn("broad ", (self.root / "calls").read_text())
        self.assertFalse(self.receipt.read_text().startswith("main "))

    def test_unrelated_same_worktree_app_cannot_supply_launch_receipt(self):
        self.touch("unrelated")
        launching = self.launch()
        self.wait_file("starting")
        other = self.process(self.app)
        self.touch("listener", str(other.pid))
        self.finish(launching, False)
        self.assertIsNone(other.poll())
        self.assertFalse(self.receipt.read_text().startswith("main "))

    def test_update_page_does_not_certify_the_product(self):
        self.touch("targets", json.dumps([{"type": "page", "url": "dsh-app://shell/update-dialog.html"}]))
        self.touch("unready")
        self.finish(self.launch(), False)
        self.assertIn("cdp", self.calls())
        self.assertFalse(self.receipt.read_text().startswith("main "))

    def test_build_checkout_drift_at_readiness_does_not_certify_app(self):
        self.touch("drift-at-ready")
        self.finish(self.launch(), False)
        self.assertFalse(self.receipt.read_text().startswith("main "))

    def test_previous_receipt_does_not_label_a_manually_restarted_app(self):
        old = self.running_old()
        self.receipt.write_text("main 0000000000\n打开于 上一次\n实例 1 上一次\n")
        self.touch("fail")
        self.finish(self.launch(), False)
        self.assertIsNone(old.poll())
        self.assertFalse(self.receipt.read_text().startswith("main "))

    def test_update_check_includes_packaged_markdown_and_ignores_docs(self):
        for path in ["docs/example.md", "apps/desktop-host/craft-skills/story/SKILL.md"]:
            self.commit("change", path)
        result = subprocess.check_output(["/bin/zsh", self.check, self.sha], env=self.env, text=True)
        self.assertEqual(result.splitlines(), ["apps/desktop-host/craft-skills/story/SKILL.md"])


if __name__ == "__main__":
    unittest.main()
