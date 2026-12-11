"""Check that the DTK wrapper only adds the disk override when requested."""

import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


DEPLOY = Path(__file__).resolve().parent
SHELL = shutil.which("sh")


@unittest.skipUnless(SHELL, "requires a POSIX shell")
class ComposeTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        docker = Path(temporary.name, "docker")
        docker.write_bytes(b"#!/bin/sh\nprintf '%s\\n' \"$@\"\n")
        docker.chmod(0o700)
        self.env = dict(os.environ, PATH=temporary.name + os.pathsep + os.environ["PATH"],
                        DTK_SOURCE_DIR="/dtk source", DTK_PRIVATE_ENV="/private dtk.env")
        self.env.pop("DTK_BROWSER_BLOCK_DEVICE", None)

    def run_compose(self, *arguments):
        return subprocess.run([SHELL, "compose.sh", *arguments], cwd=DEPLOY, env=self.env,
                              capture_output=True, text=True, timeout=10)

    def test_existing_arguments_are_preserved_without_device(self):
        result = self.run_compose("config", "--quiet")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines(), [
            "compose", "--env-file", "/private dtk.env", "-p", "muse-dtk", "-f", "/dtk source/docker/compose.yml",
            "--profile", "browser", "--profile", "downloader", "config", "--quiet",
        ])

    def test_device_adds_browser_overlay_after_the_upstream_file(self):
        self.env["DTK_BROWSER_BLOCK_DEVICE"] = "/dev/vda"
        result = self.run_compose("up", "-d", "--no-deps", "browser-rpc")
        self.assertEqual(result.returncode, 0, result.stderr)
        arguments = result.stdout.splitlines()
        self.assertEqual(arguments[5:8], ["-f", "/dtk source/docker/compose.yml", "-f"])
        self.assertTrue(arguments[8].endswith("/services/muse-media/deploy/compose.browser-io.yml"), arguments[8])
        self.assertEqual(arguments[9:], ["--profile", "browser", "--profile", "downloader", "up", "-d", "--no-deps", "browser-rpc"])

    def test_relative_device_is_rejected_before_docker(self):
        self.env["DTK_BROWSER_BLOCK_DEVICE"] = "dev/vda"
        result = self.run_compose("config", "--quiet")
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, "")
        self.assertIn("absolute host block-device path", result.stderr)
