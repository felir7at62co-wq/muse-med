"""Check private deployment inputs and isolated Nginx route updates."""

import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace


def module(name, file):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).parent / file)
    value = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


prepare = module("ops_prepare", "prepare.py")
nginx = module("ops_nginx", "nginx.py")
bundler = module("ops_bundle", "bundle.py")

HTTP = """server {
    listen 80;
    server_name muse.aigc-pipeline.cn;
    location / { return 308 https://$host$request_uri; }
}
"""
TLS = """server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name muse.aigc-pipeline.cn; # primary
    include /etc/nginx/muse-central-web.locations.conf;
    location / { proxy_pass http://original; }
}
"""
MEDIA_INCLUDE = "    include /etc/nginx/muse-media.locations.conf;\n"
LEGACY_INCLUDE = "    include /etc/nginx/muse-market-first-batch.locations.conf;\n"


class OpsTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.policy = self.root / "policy.json"
        self.policy.write_text(json.dumps({"version": 1, "allowedCompanyIdentities": [], "allowedAccountIds": []}))
        self.policy.chmod(0o600)
        self.key = self.root / "key"
        self.key.write_text("dtk_test-only\n")
        self.key.chmod(0o600)
        self.private = self.root / "private"
        self.state = self.root / "state"

    def prepare(self):
        prepare.prepare(self.policy, self.key, self.private, self.state,
            Path("/var/lib/muse/accounts/accounts.json"), "muse-company-media:test", os.getuid(), os.getgid())

    def temporary_media_path(self):
        """Move the fixed include and all references to it into this test's private directory."""
        include = self.root / "muse-media.locations.conf"
        replacement = patch.object(nginx, "MEDIA_PATH", include)
        replacement.start()
        self.addCleanup(replacement.stop)
        return include

    def test_private_files_and_limits(self):
        self.prepare()
        first_key = (self.private / "dtk-service-key").read_bytes()
        self.prepare()
        self.assertEqual((self.private / "dtk-service-key").read_bytes(), first_key)
        for name in ("media-config.json", "dtk-service-key", "company-policy.json", "compose.env"):
            self.assertEqual((self.private / name).stat().st_mode & 0o777, 0o600)
        config = json.loads((self.private / "media-config.json").read_text())
        self.assertEqual(config["requests_per_minute"], 60)
        self.assertEqual(config["max_downloads_per_day"], 20)
        self.assertEqual(config["max_downloads_global"], 4)
        self.assertNotIn("dtk_test-only", json.dumps(config))

    def test_shared_private_input_is_rejected(self):
        self.key.chmod(0o644)
        with self.assertRaisesRegex(ValueError, "owner-only"):
            self.prepare()
        self.assertFalse(self.private.exists())

    def test_symlink_private_input_is_rejected(self):
        target = self.key.with_name("real-key")
        self.key.rename(target)
        self.key.symlink_to(target)
        with self.assertRaisesRegex(ValueError, "owner-only"):
            self.prepare()

    def test_media_targets_only_muse_https_and_preserves_other_routes(self):
        other = TLS.replace("muse.aigc-pipeline.cn", "other.example")
        original = HTTP + other + TLS
        active = nginx.render_site(original, True)
        self.assertEqual(active, HTTP + other + TLS.replace("# primary\n", "# primary\n" + MEDIA_INCLUDE))
        self.assertEqual(nginx.render_site(active, True), active)
        later = active.replace("http://original", "http://new-owner")
        inactive = nginx.render_site(later, False)
        self.assertEqual(inactive, original.replace("http://original", "http://new-owner"))
        self.assertEqual(nginx.render_site(inactive, False), inactive)

    def test_media_works_before_and_after_removing_legacy_include(self):
        legacy = TLS.replace("    location /", LEGACY_INCLUDE + "    location /")
        active = nginx.render_site(legacy, True)
        self.assertEqual(active.count(MEDIA_INCLUDE), 1)
        self.assertEqual(nginx.render_site(active, False), legacy)
        deployed = legacy.replace(LEGACY_INCLUDE, LEGACY_INCLUDE + MEDIA_INCLUDE)
        for site in (deployed, deployed.replace(LEGACY_INCLUDE, "")):
            with self.subTest(site=site):
                self.assertEqual(nginx.render_site(site, True), site)
                self.assertEqual(nginx.render_site(site, False), site.replace(MEDIA_INCLUDE, ""))

    def test_media_keeps_person_and_central_includes_together(self):
        central = "    include /etc/nginx/muse-central-web.locations.conf;\n"
        pair = central + "    include /etc/nginx/muse-person-web.locations.conf;\n"
        with_person = TLS.replace(central, pair)
        active = nginx.render_site(with_person, True)
        self.assertIn(pair, active)
        self.assertEqual(active, nginx.render_site(TLS, True).replace(central, pair))
        self.assertEqual(nginx.render_site(active, False), with_person)
        standalone = TLS.replace(central, "")
        self.assertEqual(nginx.render_site(nginx.render_site(standalone, True), False), standalone)

    def test_media_ignores_comments_and_quoted_delimiters(self):
        ignored = '# ' + MEDIA_INCLUDE + '    location ~ "^/x/[0-9]{1,3}$" { return 200 "# }; {"; }\n'
        site = TLS.replace("    location /", ignored + "    location /")
        active = nginx.render_site(site, True)
        self.assertEqual(active.count(MEDIA_INCLUDE), 2)
        self.assertEqual(nginx.render_site(active, False), site)

    def test_compact_site_and_quoted_media_include(self):
        site = 'server { server_name muse.aigc-pipeline.cn; listen *:443 ssl http2; }'
        active = nginx.render_site(site, True)
        self.assertIn(MEDIA_INCLUDE.strip(), active)
        self.assertEqual(nginx.render_site(active, False), site)
        quoted = active.replace(str(nginx.MEDIA_PATH), '"/etc/nginx/muse-media.locations.conf"')
        self.assertEqual(nginx.render_site(quoted, True), quoted)
        self.assertEqual(nginx.render_site(quoted, False), site)

    def test_cli_accepts_only_the_fixed_media_path(self):
        fixed = "/etc/nginx/muse-media.locations.conf"
        args = ["activate", "--expected-site-sha256", nginx.digest(TLS)]
        self.assertEqual(nginx.parse_args(args).include, Path(fixed))
        self.assertEqual(nginx.parse_args(args + ["--include", fixed]).include, Path(fixed))
        for path in ("other.conf", "/tmp/other.conf", "/tmp/muse-media.locations.conf",
                     fixed + ";\ninclude /tmp/other.conf", "/etc/nginx/*.conf"):
            with self.subTest(path=path), patch("sys.stderr", io.StringIO()), self.assertRaises(SystemExit) as stopped:
                nginx.parse_args(args + ["--include", path])
            self.assertEqual(stopped.exception.code, 2)

    def test_wrong_include_cannot_receive_a_success_receipt(self):
        site = self.root / "site.conf"
        include = self.temporary_media_path()
        other = self.root / "other.conf"
        receipt = self.root / "receipt.json"
        enabled = TLS.replace("    location /", f"    include {include};\n    location /")
        for original in (TLS, enabled):
            site.write_text(original)
            for activate in (True, False):
                with self.subTest(original=original, activate=activate), patch.object(nginx.subprocess, "run") as run:
                    with self.assertRaisesRegex(ValueError, "exact path"):
                        nginx.apply(site, other, receipt, activate, nginx.digest(original))
                    self.assertEqual(site.read_text(), original)
                    self.assertFalse(other.exists() or include.exists() or receipt.exists())
                    run.assert_not_called()

    def test_ambiguous_or_misplaced_media_is_rejected_before_write(self):
        site = self.root / "site.conf"
        include = self.temporary_media_path()
        directive = f"    include {include};\n"
        receipt = self.root / "receipt.json"
        wrong = TLS.replace("muse.aigc-pipeline.cn", "muse.aigc-pipeline.cn.example")
        for original in (
            HTTP, wrong, TLS + TLS, TLS.replace(" ssl;", ";"),
            TLS.replace("    listen 443", "    listen 80;\n    listen 443"),
            TLS.replace("server_name ", "server_name other.example "),
            TLS.replace("    server_name", "    # server_name"),
            TLS.replace("    location /", directive * 2 + "    location /"),
            TLS.replace("location / {", "location / {\n" + directive),
            wrong.replace("    location /", directive + "    location /") + TLS,
            TLS.replace("    location /", "    include muse-media.locations.conf;\n    location /"),
            TLS.replace("    location /", "    include /tmp/muse-media.locations.conf;\n    location /"),
            TLS + directive, TLS.rstrip()[:-1],
        ):
            site.write_text(original)
            for activate in (True, False):
                with self.subTest(original=original, activate=activate), patch.object(nginx.subprocess, "run") as run:
                    with self.assertRaises(ValueError):
                        nginx.apply(site, include, receipt, activate, nginx.digest(original))
                    self.assertEqual(site.read_text(), original)
                    self.assertFalse(include.exists())
                    self.assertFalse(receipt.exists())
                    run.assert_not_called()

    @patch("builtins.print")
    def test_activation_and_withdrawal_keep_reviewed_site_bytes(self, _print):
        site = self.root / "site.conf"
        before = (HTTP + TLS).replace("\n", "\r\n")
        site.write_bytes(before.encode())
        include = self.temporary_media_path()
        receipt = self.root / "receipt.json"
        for activate in (True, True, False, False):
            previous = site.read_bytes().decode()
            with patch.object(nginx.subprocess, "run", return_value=SimpleNamespace(returncode=0)) as run:
                nginx.apply(site, include, receipt, activate, nginx.digest(previous))
                self.assertEqual([call.args[0] for call in run.call_args_list],
                                 [["nginx", "-t"], ["systemctl", "reload", "nginx"]])
            result = json.loads(receipt.read_bytes())
            self.assertEqual(result["active"], activate)
            self.assertEqual(result["include"], str(include))
            self.assertEqual(result["includeSha256"], nginx.digest(include.read_bytes().decode()))
            self.assertEqual(result["siteBeforeSha256"], nginx.digest(previous))
            self.assertEqual(result["siteAfterSha256"], nginx.digest(site.read_bytes().decode()))
            self.assertEqual(site.read_bytes().count(f"    include {include};\r\n".encode()), int(activate))
            self.assertNotIn(MEDIA_INCLUDE.strip().encode(), site.read_bytes())
        self.assertEqual(site.read_bytes(), before.encode())
        self.assertEqual(include.read_bytes(), (Path(__file__).parent / "media.locations.conf").read_bytes())

    def test_foreign_media_file_is_not_overwritten(self):
        site = self.root / "site.conf"
        site.write_text(TLS)
        include = self.temporary_media_path()
        include.write_text("location /unrelated { return 404; }")
        with patch.object(nginx.subprocess, "run") as run, self.assertRaisesRegex(ValueError, "another configuration"):
            nginx.apply(site, include, self.root / "receipt.json", True, nginx.digest(TLS))
        self.assertEqual(site.read_text(), TLS)
        self.assertEqual(include.read_text(), "location /unrelated { return 404; }")
        run.assert_not_called()

    def test_linked_and_overlapping_paths_are_rejected_before_writes(self):
        site = self.root / "site.conf"
        site.write_text(TLS)
        include = self.temporary_media_path()
        receipt = self.root / "receipt.json"
        link = self.root / "link"
        link.symlink_to(site)
        for paths in ((link, include, receipt), (site, link, receipt), (site, include, link),
                      (site, include, site), (site, include, include)):
            with self.subTest(paths=paths), patch.object(nginx.subprocess, "run") as run:
                with self.assertRaises(ValueError):
                    nginx.apply(*paths, True, nginx.digest(TLS))
                self.assertEqual(site.read_text(), TLS)
                self.assertFalse(include.exists())
                self.assertFalse(receipt.exists())
                run.assert_not_called()

    def test_validation_does_not_reload_or_overwrite_another_edit(self):
        site = self.root / "site.conf"
        include = self.temporary_media_path()
        receipt = self.root / "receipt.json"

        def edit(*args, **kwargs):
            changed.write_text("# concurrent edit\n")
            return SimpleNamespace(returncode=code)

        for changed, code in ((site, 1), (site, 0), (include, 0)):
            site.write_text(TLS)
            with self.subTest(changed=changed, code=code), patch.object(nginx.subprocess, "run", side_effect=edit) as run:
                with self.assertRaisesRegex(RuntimeError, "changed during validation"):
                    nginx.apply(site, include, receipt, True, nginx.digest(TLS))
                self.assertEqual(run.call_count, 1)
                self.assertEqual(changed.read_text(), "# concurrent edit\n")
                self.assertFalse(receipt.exists())

    def test_bad_nginx_candidate_is_restored_without_reload(self):
        site = self.root / "site.conf"
        before = HTTP + TLS
        site.write_text(before)
        include = self.temporary_media_path()
        with patch.object(nginx.subprocess, "run", return_value=SimpleNamespace(returncode=1)) as run:
            with self.assertRaisesRegex(RuntimeError, "previous site restored"):
                nginx.apply(site, include, self.root / "receipt.json", True, nginx.digest(before))
            self.assertEqual(run.call_count, 1)
        self.assertEqual(site.read_text(), before)

    def test_stale_nginx_review_is_rejected_before_write(self):
        site = self.root / "site.conf"
        site.write_text(TLS)
        include = self.temporary_media_path()
        with patch.object(nginx.subprocess, "run") as run, self.assertRaisesRegex(ValueError, "changed since review"):
            nginx.apply(site, include, self.root / "receipt.json", True, "stale")
        run.assert_not_called()
        self.assertFalse(include.exists())

    def test_bundle_excludes_credentials_and_has_stable_content_hashes(self):
        gateway = self.root / "gateway"
        gateway.mkdir()
        (gateway / "Dockerfile").write_text("FROM scratch\n")
        (gateway / "app.py").write_text("value = 1\n")
        (gateway / ".env").write_text("SECRET=must-not-ship\n")
        (gateway / "policy.candidate.json").write_text('{"private":true}\n')
        (gateway / "policy.example.json").write_text('{"example":true}\n')
        (self.root / "ops").mkdir()
        first = bundler.bundle(self.root, self.root / "first.tar.gz")
        second = bundler.bundle(self.root, self.root / "second.tar.gz")
        self.assertEqual(first["sourceSha256"], second["sourceSha256"])
        self.assertEqual(first["archiveSha256"], second["archiveSha256"])
        self.assertEqual({file["path"] for file in first["files"]}, {"gateway/Dockerfile", "gateway/app.py", "gateway/policy.example.json"})


if __name__ == "__main__":
    unittest.main()
