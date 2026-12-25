"""deploy/dev/server/dev.py without a server: rendering, unit files, peripherals, archives, builds and manifests.

Run with `python3 -m unittest discover -s deploy/dev/tests` (Python 3.9 or newer; pytest also collects it)."""
from __future__ import annotations

import importlib.util
import io
import json
import os
import plistlib
import re
import shutil
import subprocess
import tarfile
import tempfile
import unittest
from unittest import mock
from pathlib import Path

DEV = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('dev_under_test', DEV / 'server' / 'dev.py')
dev = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dev)

GIT = ['git', '-c', 'user.name=dev-test', '-c', 'user.email=dev-test@example.invalid', '-c', 'commit.gpgsign=false',
       '-c', 'init.defaultBranch=main', '-c', 'core.autocrlf=false']


def git(repo: Path, *args: str) -> str:
    return subprocess.run(GIT + ['-C', str(repo), *args], check=True, text=True, capture_output=True).stdout.strip()


def write(path: Path, text: str):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


class Rendering(unittest.TestCase):
    def test_host_is_checked(self):
        self.assertEqual(dev.render('https://@HOST@/x', 'dev.example.cn'), 'https://dev.example.cn/x')
        for bad in ('Dev.example.cn', 'a b', 'x;y', '', 'a' * 201):
            with self.assertRaises(ValueError):
                dev.render('@HOST@', bad)

    def test_basic_door_asks_for_a_password_and_keeps_it_at_nginx(self):
        site = dev.nginx_site('dev.example.cn', 'basic')
        self.assertIn('auth_basic_user_file /etc/nginx/muse-dev.htpasswd;', site)
        self.assertNotIn('@', site.replace('$request_uri', ''))
        self.assertNotIn('deny all', site)
        self.assertEqual(site.count('proxy_set_header Authorization "";'), 4)
        self.assertEqual(site.count('proxy_set_header Authorization $muse_dev_desktop_model_bearer;'), 1)
        self.assertIn('ssl_certificate /etc/letsencrypt/live/dev.example.cn/fullchain.pem;', site)
        self.assertNotIn('muse.aigc-pipeline.cn', site)

    def test_ip_door_allows_only_the_listed_addresses(self):
        site = dev.nginx_site('dev.example.cn', 'ip', ['203.0.113.7', '198.51.100.0/24', '2001:db8::1'])
        self.assertIn('    allow 203.0.113.7;\n    allow 198.51.100.0/24;\n    allow 2001:db8::1;\n    deny all;\n', site)
        self.assertNotIn('auth_basic', site)
        with self.assertRaises(ValueError):
            dev.nginx_site('dev.example.cn', 'ip', [])
        with self.assertRaises(ValueError):
            dev.nginx_site('dev.example.cn', 'ip', ['all; allow 0.0.0.0/0'])
        with self.assertRaises(ValueError):
            dev.nginx_site('dev.example.cn', 'none')

    def test_open_door_leaves_only_the_gateway_sign_in(self):
        site = dev.nginx_site('dev.example.cn', 'open')
        self.assertNotIn('auth_basic', site)
        self.assertNotIn('deny all', site)
        self.assertNotIn('@', site.replace('$request_uri', ''))
        self.assertEqual(site.count('proxy_set_header Authorization "";'), 4)
        self.assertEqual(site.count('proxy_set_header Authorization $muse_dev_desktop_model_bearer;'), 1)

    def test_feishu_callback_keeps_the_query_and_door_on_https_without_logging(self):
        path = 'location = /auth/feishu/callback'
        for door, allow in (('basic', ()), ('open', ()), ('ip', ('203.0.113.7',))):
            with self.subTest(door=door):
                site = dev.nginx_site('dev.example.cn', door, allow)
                http, https = site.split('listen 443 ssl;')
                self.assertEqual(http.count(path), 1)
                self.assertIn(path + ' { access_log off; error_log /dev/null crit; return 404; }', http)
                self.assertEqual(https.count(path), 1)
                callback = re.search(r'^    location = /auth/feishu/callback \{\n(.*?)^    \}', https, re.M | re.S)
                default = re.search(r'^    location / \{\n(.*?)^    \}', https, re.M | re.S)
                self.assertIsNotNone(callback)
                self.assertIsNotNone(default)
                body = callback.group(1)
                self.assertIn('access_log off;', body)
                self.assertIn('error_log /dev/null crit;', body)
                self.assertIn('add_header Referrer-Policy "no-referrer" always;', body)
                self.assertIn('proxy_cache off;', body)
                self.assertIn('proxy_next_upstream off;', body)
                self.assertIn('proxy_pass http://127.0.0.1:29889;', body)
                self.assertIn('proxy_set_header Host dev.example.cn;', body)
                self.assertIn('proxy_set_header Authorization "";', body)
                self.assertTrue(body.endswith(default.group(1)))
                for forbidden in ('return ', 'rewrite ', 'proxy_set_header Cookie', 'auth_basic off', 'allow all'):
                    self.assertNotIn(forbidden, body)

    def test_only_existing_desktop_model_routes_forward_the_gateway_bearer(self):
        for door, allow in (('basic', ()), ('open', ()), ('ip', ('203.0.113.7',))):
            with self.subTest(door=door):
                site = dev.nginx_site('dev.example.cn', door, allow)
                mapping = re.search(r'map \$http_authorization \$muse_dev_desktop_model_bearer \{\n(.*?)\n\}', site, re.S)
                self.assertIsNotNone(mapping)
                self.assertIn('    default "";', mapping.group(1))
                token_rule = re.search(r'"(~\^[^"]+)" \$http_authorization;', mapping.group(1))
                self.assertIsNotNone(token_rule)
                bearer = re.compile(token_rule.group(1)[1:])
                for value in ('Bearer abc_ABC-123', 'Bearer a'):
                    self.assertIsNotNone(bearer.fullmatch(value), value)
                for value in ('', 'Basic abc', 'bearer abc', 'Bearer ', 'Bearer abc/def', 'Bearer abc def', 'Bearer abc='):
                    self.assertIsNone(bearer.fullmatch(value), value)
                model = re.search(r'^    location ~ "([^"]+)" \{\n(.*?)^    \}', site, re.M | re.S)
                default = re.search(r'^    location / \{\n(.*?)^    \}', site, re.M | re.S)
                self.assertIsNotNone(model)
                self.assertIsNotNone(default)
                path = re.compile(model.group(1))
                for value in ('/api/desktop-models/providers', '/api/desktop-models/trial-budget',
                              '/api/desktop-models/studio/chat/completions',
                              '/api/desktop-models/a/direct/chat/completions',
                              '/api/desktop-models/' + 'a' * 64 + '/chat/completions'):
                    self.assertIsNotNone(path.fullmatch(value), value)
                for value in ('/api/desktop-models', '/api/desktop-models/access',
                              '/api/desktop-models/providers/extra', '/api/desktop-models/A/chat/completions',
                              '/api/desktop-models/' + 'a' * 65 + '/chat/completions',
                              '/api/desktop-models/studio/chat/completions/extra', '/api/muse.account',
                              '/console/', '/auth/feishu/callback'):
                    self.assertIsNone(path.fullmatch(value), value)
                self.assertEqual(model.group(2).replace(
                    'proxy_set_header Authorization $muse_dev_desktop_model_bearer;',
                    'proxy_set_header Authorization "";'), default.group(1))
                self.assertNotIn('proxy_set_header Authorization $http_authorization;', site)
                self.assertNotIn('auth_basic off', site)
                self.assertNotIn('satisfy any', site)

    def test_private_novel_files_use_the_existing_https_door_only_after_opt_in(self):
        route = (DEV / 'novels/files.nginx.example').read_text().split('\n', 1)[1]
        block = ''.join('    ' + line for line in route.splitlines(keepends=True))
        for door, allow in (('basic', ()), ('ip', ('203.0.113.7',)), ('open', ())):
            with self.subTest(door=door):
                default = dev.nginx_site('dev.example.cn', door, allow)
                site = dev.nginx_site('dev.example.cn', door, allow, novel_files=True)
                self.assertEqual(site.count(block), 1)
                self.assertEqual(site.replace(block, ''), default)
                self.assertNotIn('29864', default)
                self.assertNotIn('29864', dev.nginx_site('dev.example.cn', door, allow, False, novel_files=True))
                self.assertGreater(site.index(block), site.index('listen 443 ssl;'))
                self.assertNotIn('auth_basic off', site)
                self.assertNotIn('@NOVEL_FILES', site)
                self.assertIn('location ^~ /novel-files/ { access_log off; error_log /dev/null crit; return 404; }',
                              site.split('listen 443 ssl;')[0])
        for part in ('location ^~ /novel-files/f/ {', 'limit_except GET { deny all; }',
                     'access_log off;', 'error_log /dev/null crit;', 'proxy_pass_request_headers off;',
                     'proxy_set_header Range $http_range;', 'proxy_cache off;', 'proxy_next_upstream off;',
                     'proxy_buffering off;', 'proxy_max_temp_file_size 0;', 'proxy_pass http://127.0.0.1:29864/f/;'):
            self.assertIn(part, block)

    def test_novel_file_approval_survives_regeneration_and_can_be_withdrawn(self):
        with tempfile.TemporaryDirectory() as tmp:
            layout = dev.Layout(tmp)
            write(layout.etc / 'dev.json', json.dumps({'host': 'dev.example.cn', 'door': 'open'}))
            write(layout.p('/etc/letsencrypt/live/dev.example.cn/fullchain.pem'), 'fixture')
            marker = layout.etc / 'novel-files.enabled'
            with mock.patch.object(dev, 'L', layout), mock.patch.object(dev, 'say'), \
                    mock.patch.object(dev, 'run', side_effect=AssertionError('no system commands')), \
                    mock.patch.object(dev, 'nginx_test_or_restore', return_value=True):
                dev.nginx_apply()
                initial = layout.nginx_site.read_text()
                self.assertNotIn('29864', initial)
                write(marker, 'off')
                self.assertFalse(dev.novel_files_enabled(marker))
                write(marker, '')
                marker.chmod(0o660)
                self.assertFalse(dev.novel_files_enabled(marker))
                marker.chmod(0o600)
                with mock.patch.object(dev.os, 'geteuid', return_value=marker.stat().st_uid + 1):
                    self.assertFalse(dev.novel_files_enabled(marker))
                dev.nginx_apply()
                published = layout.nginx_site.read_text()
                self.assertIn('proxy_pass http://127.0.0.1:29864/f/;', published)
                dev.nginx_apply()
                self.assertEqual(layout.nginx_site.read_text(), published)
                marker.unlink()
                dev.nginx_apply()
                self.assertEqual(layout.nginx_site.read_text(), initial)
                other = layout.etc / 'another-service.enabled'
                write(other, '')
                other.chmod(0o600)
                marker.symlink_to(other)
                dev.nginx_apply()
                self.assertEqual(layout.nginx_site.read_text(), initial)

    def test_site_without_tls_only_answers_acme(self):
        site = dev.nginx_site('dev.example.cn', 'basic', with_tls=False)
        self.assertIn('/.well-known/acme-challenge/', site)
        self.assertNotIn('443', site)
        self.assertNotIn('ssl_certificate', site)
        self.assertNotIn('proxy_pass', site)
        self.assertNotIn('muse_dev_desktop_model_bearer', site)

    def test_registration_settings_keep_production_activity_and_point_at_dev(self):
        prod = {'activity': {'id': 'week'}, 'trustedStoreSha256': ['a' * 64], 'reconcileMs': 15000, 'finishGraceMs': 60000,
                'gatewayUnit': dev.PROD_UNIT, 'accountFile': '/var/lib/muse/accounts/accounts.json'}
        got = dev.dev_registration_config(prod)
        self.assertEqual(got['activity'], {'id': 'week'})
        self.assertEqual(got['unit'], 'muse-dev-gateway.service')
        for key in ('accountFile', 'ledgerFile', 'statusFile'):
            self.assertTrue(got[key].startswith('/var/lib/muse-dev/'), key)
        self.assertNotIn('gatewayUnit', got)
        for key in ('activity', 'trustedStoreSha256', 'reconcileMs', 'finishGraceMs'):
            with self.assertRaises(ValueError):
                dev.dev_registration_config({k: v for k, v in prod.items() if k != key})

    def test_promotion_drop_in_sorts_after_every_existing_one(self):
        existing = ['override.conf', 'zzz-r49.conf', 'zzzzzzzzzzzzzzzzzzzzzzzzz-r51.conf', 'zz-limits.conf']
        name = dev.promote_dropin_name(existing, '20261204-1010-abcdef1234')
        self.assertEqual(name, 'z' * 26 + '-dev-20261204-1010-abcdef1234.conf')
        self.assertEqual(sorted(existing + [name])[-1], name)
        self.assertEqual(dev.promote_dropin_name([], 'r'), 'z-dev-r.conf')
        text = dev.promote_dropin('/opt/muse/platform/releases/R', '/opt/node', 'R', 'c' * 40)
        self.assertIn('WorkingDirectory=/opt/muse/platform/releases/R/gateway/services/muse-accounts\n', text)
        self.assertIn('ExecStart=\nExecStart=/opt/node /opt/muse/platform/releases/R/gateway/services/muse-accounts/gateway.mjs\n', text)


class Settings(unittest.TestCase):
    """The committed unit and settings files keep dev apart from production."""

    def units(self):
        return {p.name: p.read_text() for p in sorted((DEV / 'units').iterdir())}

    def test_every_dev_service_is_confined_and_capped(self):
        units = self.units()
        self.assertEqual(set(units), set(dev.UNIT_FILES))
        for name, text in units.items():
            if not name.endswith('.service'):
                continue
            with self.subTest(name):
                self.assertIn('\nSlice=muse-dev.slice\n', text)
                if name == dev.SPEND:
                    # Only root reads the system journal; the recorder reads the dev gateway's entries and writes only spend/.
                    self.assertNotIn('\nUser=', text)
                    self.assertIn('\nExecStart=/usr/bin/python3 -I /opt/muse/dev/tools/server/dev.py spend-record\n', text)
                else:
                    self.assertRegex(text, r'\nUser=muse-dev-(gateway|console)\n')
                self.assertRegex(text, r'\nMemoryMax=\d+[MG]\n')
                for line in ('NoNewPrivileges=yes', 'ProtectSystem=strict', 'ProtectHome=yes', 'PrivateTmp=yes', 'CapabilityBoundingSet='):
                    self.assertIn('\n' + line + '\n', text)
                hidden = re.search(r'\nInaccessiblePaths=(.*)\n', text).group(1).split()
                for path in ('/var/lib/muse', '/etc/muse', '/var/lib/muse-console', '/etc/muse-console', '/var/backups/muse-credit'):
                    self.assertIn('-' + path, hidden)
                for env in re.findall(r'\nEnvironmentFile=(.*)\n', text):
                    self.assertTrue(env.lstrip('-').startswith('/etc/muse-dev/'), env)
                for rw in re.findall(r'\nReadWritePaths=(.*)\n', text):
                    for path in rw.split():
                        self.assertTrue(path.lstrip('-').startswith('/var/lib/muse-dev/'), path)
                self.assertNotIn('/etc/muse/', text.replace('InaccessiblePaths=', ''))
                self.assertNotRegex(text, r'\n(Environment|ExecStart|WorkingDirectory)=.*(/var/lib/muse/|/var/lib/muse-console/|/etc/muse/)')

    def test_the_slice_caps_the_whole_environment(self):
        text = self.units()['muse-dev.slice']
        self.assertIn('\nCPUQuota=400%\n', text)
        self.assertIn('\nMemoryMax=4G\n', text)

    def test_gateway_declares_development_without_admin_only_sign_in(self):
        self.assertIn('EnvironmentFile=/etc/muse-dev/gateway.env', self.units()[dev.GW].splitlines())
        template = (DEV / 'config' / 'gateway.env').read_text(encoding='utf-8')
        rendered = dev.render(template, 'dev.example.cn')
        flags = re.findall(r'^[ \t]*(MUSE_ENVIRONMENT|MUSE_DEV_ONLY_ADMIN)[ \t]*=(.*)$', rendered, re.MULTILINE)
        self.assertEqual(flags, [('MUSE_ENVIRONMENT', 'development')])

    def test_console_declares_development_for_the_navigation(self):
        template = (DEV / 'config' / 'console.env').read_text(encoding='utf-8')
        rendered = dev.render(template, 'dev.example.cn')
        self.assertEqual(re.findall(r'^MUSE_ENVIRONMENT=(.*)$', rendered, re.MULTILINE), ['development'])

    def test_settings_point_only_at_dev_paths_and_loopback(self):
        for name in ('gateway.env', 'console.env'):
            values = dict(l.split('=', 1) for l in (DEV / 'config' / name).read_text().splitlines() if l and not l.startswith('#'))
            with self.subTest(name):
                for key, value in values.items():
                    for origin in re.findall(r'https?://[^/\s,]*', value):
                        self.assertIn(origin, ('https://@HOST@', f'http://127.0.0.1:{dev.GW_PORT}'), key)
                    if key.endswith(('_BASE_PATH', '_LOGIN_PATH', '_PAGES')):  # URL paths on the dev site, not files
                        continue
                    for path in re.findall(r'(?<![\w.])/[\w./-]+', re.sub(r'https?://[^/\s,]*', '', value)):
                        self.assertTrue(path.startswith(('/var/lib/muse-dev/', '/etc/muse-dev/', '/opt/muse/dev/', '/run/muse-dev/')),
                                        f'{key}={path}')
                    self.assertNotRegex(key, r'FEISHU|PATROL|DATA_SOCKET|TOKEN$|SECRET_VALUE|API_KEY')
                    self.assertNotRegex(value, r'(sk-|ak-)[A-Za-z0-9]{8,}')
                    self.assertNotIn('19389', value)
                    self.assertNotIn('muse.aigc-pipeline.cn', value.replace('@HOST@', ''))
                cookie = values.get('MUSE_COOKIE_NAME') or values.get('MUSE_CONSOLE_COOKIE_NAME')
                self.assertEqual(cookie, '__Host-muse-dev')
        gateway = dict(l.split('=', 1) for l in (DEV / 'config' / 'gateway.env').read_text().splitlines() if l and not l.startswith('#'))
        self.assertEqual(gateway['MUSE_SELF_REGISTRATION'], 'closed')
        self.assertEqual(gateway['MUSE_PORT'], str(dev.GW_PORT))


class Peripherals(unittest.TestCase):
    def test_dev_novel_unit_and_gateway_drop_in_need_no_production_registration(self):
        with tempfile.TemporaryDirectory() as tmp:
            layout = dev.Layout(tmp)
            name = 'muse-dev-novels.service'
            write(layout.systemd / name, (DEV / 'novels' / name).read_text())
            write(layout.systemd / 'muse-dev-gateway.service', '[Service]\nExecStart=fixture')
            write(layout.systemd / 'muse-dev-gateway.service.d/novels.conf',
                  (DEV / 'novels/gateway.conf.example').read_text())
            registry = dev.load_peripherals()
            self.assertNotIn(name, registry['units'])
            texts = dev.unit_texts(layout)
            self.assertEqual(texts, {})
            self.assertEqual(dev.classify_peripherals(texts, registry)['unknown'], [])

    def test_dev_hongguo_unit_and_gateway_drop_in_need_no_production_registration(self):
        with tempfile.TemporaryDirectory() as tmp:
            layout = dev.Layout(tmp)
            name = 'muse-dev-hongguo.service'
            write(layout.systemd / name, (DEV / 'hongguo' / name).read_text())
            write(layout.systemd / 'muse-dev-gateway.service', '[Service]\nExecStart=fixture')
            write(layout.systemd / 'muse-dev-gateway.service.d/hongguo.conf',
                  (DEV / 'hongguo/gateway.conf.example').read_text())
            registry = dev.load_peripherals()
            self.assertNotIn(name, registry['units'])
            texts = dev.unit_texts(layout)
            self.assertEqual(texts, {})
            self.assertEqual(dev.classify_peripherals(texts, registry)['unknown'], [])

    def test_units_that_touch_gateway_or_console_are_classified(self):
        registry = json.loads((DEV / 'config' / 'peripherals.json').read_text())
        texts = {
            'muse-minimal-accounts.service': '[Service]\nWorkingDirectory=/opt/muse/platform/releases/r51/gateway',
            'muse-console-export.service': '[Service]\nExecStart=/opt/node /opt/muse/console/current/export.mjs',
            'muse-new-thing.service': '[Unit]\nAfter=network.target muse-minimal-accounts.service\n[Service]\nExecStart=/bin/true',
            'muse-reader.service': '[Service]\nReadOnlyPaths=/var/lib/muse/accounts',
            'nginx.service': '[Service]\nExecStart=/usr/sbin/nginx',
            'muse-quiet.service': '[Unit]\nDescription=mentions muse-minimal-accounts.service in prose only',
        }
        got = dev.classify_peripherals(texts, registry)
        self.assertEqual(got['known'], ['muse-console-export.service', 'muse-minimal-accounts.service'])
        self.assertEqual(got['unknown'], ['muse-new-thing.service', 'muse-reader.service'])
        self.assertIn('muse-console.service', got['gone'])
        self.assertEqual(dev.registration_source(registry),
                         ('muse-registration-credit-week-20261203.service', '/etc/muse/registration-credit-week-20261203.json'))

    def test_the_production_spend_audit_unit_is_classified_and_not_mirrored(self):
        registry = json.loads((DEV / 'config' / 'peripherals.json').read_text())
        texts = {'muse-spend-audit.service': '[Unit]\nAfter=muse-minimal-accounts.service\n[Service]\n'
                 'ExecStart=/opt/node /opt/muse/platform/spend-audit/spend-audit.mjs --ledger /var/lib/muse/accounts/credit/credit.sqlite'}
        got = dev.classify_peripherals(texts, registry)
        self.assertEqual(got['known'], ['muse-spend-audit.service'])
        self.assertEqual(got['unknown'], [])
        self.assertIsNone(registry['units']['muse-spend-audit.service']['dev'])

    def test_every_registry_entry_says_what_dev_does(self):
        registry = json.loads((DEV / 'config' / 'peripherals.json').read_text())
        for unit, entry in registry['units'].items():
            with self.subTest(unit):
                self.assertIn('what', entry)
                if entry['dev'] is None:
                    self.assertTrue(entry.get('why'))
                else:
                    self.assertIn(entry['dev'], dev.UNIT_FILES)

    def test_installed_units_skip_dev_units_and_masks(self):
        with tempfile.TemporaryDirectory() as tmp:
            layout = dev.Layout(tmp)
            layout.systemd.mkdir(parents=True)
            write(layout.systemd / 'muse-console.service', '[Service]\nExecStart=a')
            write(layout.systemd / 'muse-console.service.d' / 'z.conf', '[Service]\nExecStart=b')
            write(layout.systemd / 'muse-dev-gateway.service', 'x')
            write(layout.systemd / 'muse-dev-accounts.service', 'old')
            os.symlink('/dev/null', layout.systemd / 'masked.service')
            got = dev.unit_texts(layout)
            self.assertEqual(sorted(got), ['muse-console.service', 'muse-dev-accounts.service'])
            self.assertIn('ExecStart=b', got['muse-console.service'])


class Builds(unittest.TestCase):
    """A dev release from real git archives on a stand-in production release."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix='dev-build-'))
        self.addCleanup(shutil.rmtree, self.tmp)
        repo = self.repo = self.tmp / 'repo'
        repo.mkdir()
        git(repo, 'init', '-q')
        acc, cloud, con = repo / 'services/muse-accounts', repo / dev.CLOUD, repo / 'services/muse-console'
        write(acc / 'package.json', '{"name":"muse-accounts"}\n')
        write(acc / 'package-lock.json', '{"lockfileVersion":3}\n')
        write(acc / 'gateway.mjs', 'export const v = 1;\n')
        write(acc / 'store.mjs', 'export const store = 1;\n')
        write(acc / 'gone.mjs', 'export {};\n')
        write(cloud / 'proxy.mjs', 'export const proxy = 1;\n')
        write(cloud / 'old.mjs', 'export {};\n')
        write(cloud / 'same.mjs', 'export {};\n')
        write(con / 'server.mjs', 'export const server = 1;\n')
        write(repo / 'README.md', 'not in a release\n')
        git(repo, 'add', '-A')
        git(repo, 'commit', '-q', '-m', 'base')
        self.base_commit = git(repo, 'rev-parse', 'HEAD')

        self.base = self.tmp / 'prod' / 'r51'
        gw = self.base / 'gateway'
        self.archive(self.base_commit, 'services/muse-accounts', dev.CLOUD, out=gw)
        write(gw / 'services/muse-accounts/node_modules/dep/index.js', 'module.exports = 1;\n')
        (self.tmp / 'unified' / 'node_modules').mkdir(parents=True)
        os.symlink(str(self.tmp / 'unified' / 'node_modules'), gw / 'services' / 'node_modules')
        write(self.base / 'studio' / 'index.html', 'studio\n')
        write(self.base / 'SOURCE_COMMIT', self.base_commit + '\n')

        write(acc / 'store.mjs', 'export const store = 2;\n')
        write(acc / 'lib' / 'new.mjs', 'export const added = 1;\n')
        (acc / 'gone.mjs').unlink()
        write(cloud / 'proxy.mjs', 'export const proxy = 2;\n')
        write(cloud / 'fresh.mjs', 'export {};\n')
        (cloud / 'old.mjs').unlink()
        write(con / 'server.test.mjs', 'test\n')
        write(con / 'muse-feedback-cli.mjs', 'cli\n')
        write(con / 'public' / 'app.js', 'app\n')
        write(repo / 'README.md', 'changed, still not in a release\n')
        git(repo, 'add', '-A')
        git(repo, 'commit', '-q', '-m', 'next')
        self.commit = git(repo, 'rev-parse', 'HEAD')
        self.worker = self.tmp / 'worker'
        write(self.worker / 'registration-credit-worker.mjs', 'export async function runRegistrationCreditScan() { return {}; }\n')

    def archive(self, commit: str, *paths: str, out: Path):
        out.mkdir(parents=True, exist_ok=True)
        data = subprocess.run(GIT + ['-C', str(self.repo), 'archive', '--format=tar', commit, '--', *paths], check=True, capture_output=True).stdout
        with tarfile.open(fileobj=io.BytesIO(data)) as t:
            for m in t.getmembers():
                if m.isfile():
                    write(out / m.name, t.extractfile(m).read().decode())

    def inputs(self, commit: str | None = None, name: str = 'in') -> Path:
        commit = commit or self.commit
        d = self.tmp / name
        d.mkdir()
        for tar, path in (('muse-accounts.tar', 'services/muse-accounts'), ('console.tar', 'services/muse-console')):
            subprocess.run(GIT + ['-C', str(self.repo), 'archive', '--format=tar', '-o', str(d / tar), commit, path], check=True)
        diff = dev.expected_diff(str(self.repo), self.base_commit, commit)
        (d / 'expected-diff.txt').write_text('\n'.join(diff) + '\n')
        cloud = [l.split(' ', 1)[1] for l in diff if l.split(' ', 1)[1].startswith(dev.CLOUD) and not l.startswith('removed ')]
        if cloud:
            subprocess.run(GIT + ['-C', str(self.repo), 'archive', '--format=tar', '-o', str(d / 'cloud.tar'), commit, '--', *cloud], check=True)
        page = self.tmp / f'{name}-page'
        write(page / 'index.html', '<!doctype html>\n')
        write(page / 'assets' / 'app.js', 'x\n')
        with tarfile.open(d / 'download-web.tar', 'w') as t:
            t.add(page, arcname='.')
        return d

    def build(self, inputs: Path, commit: str | None = None, name: str = '20261204-1000-abc'):
        return dev.build_tree(inputs=inputs, base=self.base, out=self.tmp / 'releases' / (name + '.partial'), commit=commit or self.commit,
                              base_commit=self.base_commit, node=shutil.which('node'), worker_dir=self.worker)

    def test_expected_diff_lists_gateway_files_only(self):
        self.assertEqual(dev.expected_diff(str(self.repo), self.base_commit, self.commit), [
            f'added {dev.CLOUD}/fresh.mjs', 'added services/muse-accounts/lib/new.mjs',
            f'changed {dev.CLOUD}/proxy.mjs', 'changed services/muse-accounts/store.mjs',
            f'removed {dev.CLOUD}/old.mjs', 'removed services/muse-accounts/gone.mjs'])

    def test_build_is_the_production_release_plus_the_git_diff(self):
        record = self.build(self.inputs())
        out = self.tmp / 'releases' / '20261204-1000-abc.partial'
        gw = out / 'platform' / 'gateway'
        self.assertEqual((gw / 'services/muse-accounts/store.mjs').read_text(), 'export const store = 2;\n')
        self.assertTrue((gw / 'services/muse-accounts/lib/new.mjs').is_file())
        self.assertFalse((gw / 'services/muse-accounts/gone.mjs').exists())
        self.assertEqual((gw / 'services/muse-accounts/node_modules/dep/index.js').read_text(), 'module.exports = 1;\n')
        self.assertTrue((gw / 'services' / 'node_modules').is_symlink())
        self.assertEqual((gw / dev.CLOUD / 'proxy.mjs').read_text(), 'export const proxy = 2;\n')
        self.assertTrue((gw / dev.CLOUD / 'fresh.mjs').is_file())
        self.assertTrue((gw / dev.CLOUD / 'same.mjs').is_file())
        self.assertFalse((gw / dev.CLOUD / 'old.mjs').exists())
        self.assertFalse((gw.parent.parent / 'README.md').exists())
        self.assertEqual((out / 'platform' / 'studio' / 'index.html').read_text(), 'studio\n')
        self.assertEqual((out / 'platform' / 'SOURCE_COMMIT').read_text(), self.commit + '\n')
        self.assertEqual((self.base / 'SOURCE_COMMIT').read_text(), self.base_commit + '\n', 'the production release is untouched')
        self.assertEqual(sorted(p.relative_to(out / 'console').as_posix() for p in (out / 'console').rglob('*') if p.is_file()),
                         ['download-web/assets/app.js', 'download-web/index.html', 'public/app.js', 'server.mjs'])
        self.assertTrue((out / 'peripherals' / 'registration-credit' / 'registration-credit-worker.mjs').is_file())
        self.assertEqual(oct((gw / 'services/muse-accounts/store.mjs').stat().st_mode & 0o777), '0o644')
        self.assertEqual(record['commit'], self.commit)
        self.assertEqual(record['name'], '20261204-1000-abc')
        self.assertEqual(record['consoleName'], f'20261127-console-{self.commit[:10]}')
        self.assertEqual(record['differences'], 6)
        self.assertEqual(record['cloudFiles'], ['fresh.mjs', 'proxy.mjs'])
        self.assertEqual(json.loads((out / 'build.json').read_text())['base']['commit'], self.base_commit)
        self.assertEqual(dev.verify_manifest(out), [])

    def test_manifest_finds_a_changed_file_and_checks_a_copy(self):
        self.build(self.inputs())
        out = self.tmp / 'releases' / '20261204-1000-abc.partial'
        copy = self.tmp / 'promoted'
        subprocess.run(['cp', '-a', str(out / 'platform'), str(copy)], check=True)
        self.assertEqual(dev.verify_manifest(out, 'platform', copy), [])
        (copy / 'studio' / 'index.html').write_text('edited\n')
        self.assertEqual(dev.verify_manifest(out, 'platform', copy), ['1 files missing or changed, 1 unexpected'])
        os.unlink(out / 'platform' / 'gateway' / 'services' / 'node_modules')
        os.symlink('/elsewhere', out / 'platform' / 'gateway' / 'services' / 'node_modules')
        self.assertIn('symbolic links differ', dev.verify_manifest(out))

    def test_a_production_release_that_drifted_from_its_commit_is_refused(self):
        write(self.base / 'gateway' / 'services/muse-accounts' / 'hotfix.mjs', 'export {};\n')
        with self.assertRaisesRegex(ValueError, 'not the git diff.*removed services/muse-accounts/hotfix.mjs'):
            self.build(self.inputs())

    def test_archives_of_another_commit_are_refused(self):
        with self.assertRaisesRegex(ValueError, 'not git archive of'):
            self.build(self.inputs(), commit=self.base_commit)

    def test_a_dependency_change_is_refused(self):
        write(self.repo / 'services/muse-accounts/package.json', '{"name":"muse-accounts","dependencies":{"x":"1"}}\n')
        git(self.repo, 'commit', '-q', '-am', 'deps')
        commit = git(self.repo, 'rev-parse', 'HEAD')
        with self.assertRaisesRegex(ValueError, 'package.json differs'):
            self.build(self.inputs(commit), commit=commit)

    def test_a_syntax_error_is_refused(self):
        if not shutil.which('node'):
            self.skipTest('node is not installed')
        write(self.repo / 'services/muse-accounts/store.mjs', 'export const = ;\n')
        git(self.repo, 'commit', '-q', '-am', 'broken')
        commit = git(self.repo, 'rev-parse', 'HEAD')
        with self.assertRaisesRegex(ValueError, 'syntax errors: platform/gateway/services/muse-accounts/store.mjs'):
            self.build(self.inputs(commit), commit=commit)

    def test_cloud_archive_must_hold_exactly_the_changed_files(self):
        d = self.inputs()
        subprocess.run(GIT + ['-C', str(self.repo), 'archive', '--format=tar', '-o', str(d / 'cloud.tar'), self.commit, '--', dev.CLOUD], check=True)
        with self.assertRaisesRegex(ValueError, 'must hold exactly'):
            self.build(d)


class Members(unittest.TestCase):
    def tar(self, *members: tarfile.TarInfo, comment: str = 'c' * 40) -> tarfile.TarFile:
        data = io.BytesIO()
        with tarfile.open(fileobj=data, mode='w', format=tarfile.PAX_FORMAT, pax_headers={'comment': comment}) as t:
            for m in members:
                t.addfile(m, io.BytesIO(b'x' * m.size) if m.isfile() else None)
        data.seek(0)
        return tarfile.open(fileobj=data)

    def member(self, name: str, kind=tarfile.REGTYPE, link: str = '') -> tarfile.TarInfo:
        m = tarfile.TarInfo(name)
        m.type, m.linkname, m.size = kind, link, 1 if kind == tarfile.REGTYPE else 0
        return m

    def test_files_under_the_prefix_are_returned(self):
        t = self.tar(self.member('p/', tarfile.DIRTYPE), self.member('p/a.mjs'), self.member('p/sub/b.mjs'))
        self.assertEqual(sorted(dev.safe_members(t, 'c' * 40, 'p/')), ['a.mjs', 'sub/b.mjs'])
        self.assertEqual(sorted(dev.safe_members(t, None, None)), ['p/a.mjs', 'p/sub/b.mjs'])

    def test_unsafe_members_are_refused(self):
        for bad in (self.member('p/../x'), self.member('/etc/passwd'), self.member('q/a.mjs'),
                    self.member('p/l', tarfile.SYMTYPE, '/etc/passwd'), self.member('p/h', tarfile.LNKTYPE, 'p/a.mjs')):
            with self.subTest(bad.name), self.assertRaisesRegex(ValueError, 'unexpected archive member'):
                dev.safe_members(self.tar(self.member('p/a.mjs'), bad), 'c' * 40, 'p/')

    def test_another_commit_and_a_wrong_file_set_are_refused(self):
        with self.assertRaisesRegex(ValueError, 'not git archive'):
            dev.safe_members(self.tar(self.member('p/a.mjs'), comment='d' * 40), 'c' * 40, 'p/')
        with self.assertRaisesRegex(ValueError, 'must hold exactly'):
            dev.safe_members(self.tar(self.member('p/a.mjs')), 'c' * 40, 'p/', exact={'b.mjs'})


class DoorMode(unittest.TestCase):
    def run_mode(self, mode, apply):
        with tempfile.TemporaryDirectory() as tmp:
            layout = dev.Layout(tmp)
            write(layout.etc / 'dev.json', json.dumps({'host': 'dev.example.cn', 'door': 'basic', 'allow': []}) + '\n')
            with mock.patch.object(dev, 'L', layout), mock.patch.object(dev, 'nginx_apply', apply), mock.patch.object(dev, 'say'), \
                    mock.patch.object(dev.os, 'geteuid', return_value=0):
                try:
                    dev.main(['door-mode', mode])
                except SystemExit:
                    pass
                return json.loads((layout.etc / 'dev.json').read_text())

    def test_open_and_back_rewrites_only_the_door(self):
        seen = []
        self.assertEqual(self.run_mode('open', lambda: seen.append(dev.settings()['door'])),
                         {'host': 'dev.example.cn', 'door': 'open', 'allow': []})
        self.assertEqual(seen, ['open'])

    def test_a_refused_site_puts_the_door_back(self):
        def refuse():
            raise SystemExit(1)
        self.assertEqual(self.run_mode('open', refuse)['door'], 'basic')
        self.assertEqual(self.run_mode('ip', lambda: None)['door'], 'basic')

    def test_main_names_no_local_after_a_step_function(self):
        functions = {name for name, value in vars(dev).items() if callable(value)}
        self.assertEqual(sorted(set(dev.main.__code__.co_varnames) & functions), [])


class ModelKey(unittest.TestCase):
    PROD = {'version': 2, 'revision': 35, 'metadataRevision': 9,
            'credentials': {'MUSE_JUBIAN_ALL_API_KEY': 'k' * 40, 'MUSE_ZHIPU_API_KEY': ['z' * 40], 'MUSE_ARK_API_KEY': 'a' * 40},
            'providers': {'jubian': {'baseURL': 'https://gw.jubianai.net/v1', 'apiKeyEnv': 'MUSE_JUBIAN_ALL_API_KEY', 'models': [{'id': 'm1'}]},
                          'volcengine-ark': {'baseURL': 'https://gw.jubianai.net/v1', 'apiKeyEnv': 'MUSE_JUBIAN_ALL_API_KEY', 'models': [{'id': 'm2'}]},
                          'zhipu-official': {'baseURL': 'https://open.bigmodel.cn/api/paas/v4', 'apiKeyEnv': 'MUSE_ZHIPU_API_KEY', 'models': []}}}

    def test_dev_gets_the_jubian_providers_and_only_their_key(self):
        models, skipped = dev.dev_models_from_production(self.PROD, dev.synthetic_models())
        self.assertEqual(models['credentials'], {'MUSE_JUBIAN_ALL_API_KEY': 'k' * 40})
        self.assertEqual(sorted(models['providers']), ['jubian', 'volcengine-ark'])
        self.assertEqual(skipped, ['zhipu-official'])
        self.assertEqual((models['revision'], models['metadataRevision']), (1, 1))
        models['providers']['jubian']['models'].append({'id': 'changed'})
        self.assertEqual(len(self.PROD['providers']['jubian']['models']), 1)

    def test_jubian_providers_with_two_keys_or_no_key_are_refused(self):
        two = json.loads(json.dumps(self.PROD))
        two['providers']['volcengine-ark']['apiKeyEnv'] = 'MUSE_ARK_API_KEY'
        with self.assertRaisesRegex(ValueError, '2 credential references'):
            dev.dev_models_from_production(two, {})
        missing = json.loads(json.dumps(self.PROD))
        del missing['credentials']['MUSE_JUBIAN_ALL_API_KEY']
        with self.assertRaisesRegex(ValueError, 'not one key'):
            dev.dev_models_from_production(missing, {})
        extra = {**self.PROD, 'deepseek': {}}
        with self.assertRaisesRegex(ValueError, 'does not copy: deepseek'):
            dev.dev_models_from_production(extra, {})


class Spend(unittest.TestCase):
    @staticmethod
    def entry(cursor, message, ts=1764828000000000):
        return json.dumps({'__CURSOR': cursor, '__REALTIME_TIMESTAMP': str(ts), 'MESSAGE': message})

    def test_records_keep_every_jubian_request_id_and_the_last_cursor(self):
        record = {'server_request_id': 's1', 'route': 'jubian', 'requested_model': 'deepseek-v4.1-flash', 'answered_model': 'glm-5.3',
                  'client_status': 200, 'upstream_request_id': 'final000001', 'usage': {'total_tokens': 9},
                  'model_fallbacks': [{'model': 'deepseek-v4.1-flash', 'upstream_request_id': 'fallback0001'}, {'model': 'x'}],
                  'supplier_attempts': [{'upstream_request_id': 'final000001'}, {'upstream_request_id': 'bad id!'}]}
        lines = [self.entry('c1', 'gateway listening'), self.entry('c2', dev.METADATA_MARK + json.dumps(record)),
                 self.entry('c3', dev.METADATA_MARK + '{broken'), 'not json', self.entry('c4', ['binary', 'message'])]
        records, cursor = dev.spend_records(lines)
        self.assertEqual(cursor, 'c4')
        self.assertEqual(len(records), 1)
        r = records[0]
        self.assertEqual(r['serverRequestId'], 's1')
        self.assertEqual(r['answeredModel'], 'glm-5.3')
        self.assertEqual(sorted(r['jubianRequestIds']), ['fallback0001', 'final000001'])
        self.assertEqual(r['usage'], {'total_tokens': 9})
        self.assertRegex(r['at'], r'^2025-12-0\dT')

    def test_no_entries_keep_no_cursor(self):
        self.assertEqual(dev.spend_records([]), ([], None))


def script_repo(repo: Path):
    shutil.copytree(DEV, repo / 'deploy' / 'dev', ignore=shutil.ignore_patterns('__pycache__'))
    helper = Path('deploy/common/server-host.sh')
    (repo / helper).parent.mkdir(exist_ok=True)
    shutil.copyfile(DEV.parents[1] / helper, repo / helper)
    git(repo, 'init', '-q', '-b', 'main')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', 'tools')


def script_env(home: Path, path: str):
    return {'HOME': str(home), 'PATH': path, 'TMPDIR': tempfile.gettempdir(),
            'MUSE_RELEASE_MASTER': str(home / 'no-socket'), 'MUSE_RELEASE_SERVER': 'dev@example.invalid'}


def status_only_ssh(fake: Path):
    # Report the fixture commit and reject every changing call.
    write(fake / 'ssh', '#!/bin/sh\ncase "$*" in\n  *"-O check"*) exit 0;;\n'
          '  *"\'status\'"*) printf \'{"commit": "%s"}\\n\' "$(cat "$HOME/have")";;\n'
          '  *) echo "$*" >> "$HOME/ssh.log"; exit 1;;\nesac\n')


class Script(unittest.TestCase):
    def test_dev_sh_parses_and_stops_without_the_master_connection(self):
        script = DEV / 'dev.sh'
        subprocess.run(['bash', '-n', str(script)], check=True)
        with tempfile.TemporaryDirectory() as t:
            fake = Path(t) / 'bin'
            write(fake / 'ssh', '#!/bin/sh\nexit 1\n')
            (fake / 'ssh').chmod(0o755)
            env = script_env(Path(t), f'{fake}{os.pathsep}{os.environ["PATH"]}')
            result = subprocess.run(['bash', str(script), 'status'], cwd=t, env=env, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 1)
        self.assertIn('no ssh master connection', result.stderr)

    def test_schedule_runs_follow_daily_from_a_committed_copy_against_the_main_checkout(self):
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            repo, home, fake = t / 'repo', t / 'home', t / 'bin'
            write(repo / 'deploy/common/unrelated.txt', 'excluded\n')
            script_repo(repo)
            git(repo, 'worktree', 'add', '-q', '--detach', str(t / 'wt'))
            write(fake / 'uname', '#!/bin/sh\necho Darwin\n')
            write(fake / 'launchctl', '#!/bin/sh\necho "$@" >> "$HOME/launchctl.log"\n')
            write(fake / 'osascript', '#!/bin/sh\nexit 1\n')
            status_only_ssh(fake)
            for f in fake.iterdir():
                f.chmod(0o755)
            env = script_env(home, f'{fake}{os.pathsep}{os.environ["PATH"]}')

            def sh(*args):
                return subprocess.run(['bash', str(t / 'wt' / 'deploy' / 'dev' / 'dev.sh'), *args], cwd=t, env=env, capture_output=True, text=True, timeout=60)

            plist_path = home / 'Library' / 'LaunchAgents' / 'cn.muse.dev-follow.plist'
            copy = home / '.muse-dev' / 'follow' / 'deploy' / 'dev' / 'dev.sh'
            self.assertIn('usage', sh('schedule-on', '24:00').stderr)
            self.assertIn('usage', sh('schedule-on').stderr)
            result = sh('schedule-on', '06:05')
            self.assertEqual(result.returncode, 0, result.stderr)
            plist = plistlib.loads(plist_path.read_bytes())
            self.assertEqual(plist['ProgramArguments'], ['/bin/zsh', '-lc', 'exec "$0" scheduled-follow', str(copy)])
            self.assertEqual(set(plist['EnvironmentVariables']), {'MUSE_DEV_REPO'})
            self.assertEqual(Path(plist['EnvironmentVariables']['MUSE_DEV_REPO']).resolve(), repo.resolve())
            self.assertEqual(plist['StartCalendarInterval'], {'Hour': 6, 'Minute': 5})
            self.assertEqual(copy.read_bytes(), (repo / 'deploy' / 'dev' / 'dev.sh').read_bytes())
            self.assertEqual([line.split()[0] for line in (home / 'launchctl.log').read_text().splitlines()], ['bootout', 'bootstrap'])

            helper = Path('deploy/common/server-host.sh')
            installed = home / '.muse-dev' / 'follow' / helper
            self.assertTrue(installed.is_file())
            self.assertEqual(list(installed.parent.iterdir()), [installed])
            self.assertEqual(installed.read_bytes(), (repo / helper).read_bytes())
            scheduled = {**env, **plist['EnvironmentVariables']}
            del scheduled['MUSE_RELEASE_SERVER']

            def daily():
                return subprocess.run([str(copy), 'scheduled-follow'], cwd=home, env=scheduled, capture_output=True, text=True, timeout=30)

            result = daily()
            self.assertEqual(result.returncode, 2)
            self.assertIn('The server address is not set', result.stderr)
            write(home / '.config/muse/server.env', 'MUSE_SERVER_HOST=dev.example.invalid\n')
            write(home / 'have', git(repo, 'rev-parse', 'main'))
            result = daily()
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn('already runs main', result.stdout)
            self.assertFalse((home / 'ssh.log').exists())

            write(t / 'wt' / 'deploy' / 'dev' / 'README.md', 'changed\n')
            self.assertIn('uncommitted', sh('schedule-on', '06:05').stderr)
            git(t / 'wt', 'checkout', '--', 'deploy/dev/README.md')

            write(t / 'wt' / helper, 'exit 77\n')
            result = sh('schedule-on', '07:00')
            self.assertEqual(result.returncode, 1, result.stderr)
            self.assertIn('uncommitted', result.stderr)
            (t / 'wt' / helper).unlink()
            result = sh('schedule-on', '07:00')
            self.assertEqual(result.returncode, 1, result.stderr)
            self.assertIn('server-host.sh', result.stderr)
            git(t / 'wt', 'checkout', '--', str(helper))
            write(t / 'wt' / '.gitattributes', f'{helper} export-ignore\n')
            git(t / 'wt', 'add', '.gitattributes')
            git(t / 'wt', 'commit', '-qm', 'omit helper from archive')
            result = sh('schedule-on', '07:00')
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('server-host.sh', result.stderr)
            self.assertEqual(installed.read_bytes(), (repo / helper).read_bytes())
            self.assertEqual(plistlib.loads(plist_path.read_bytes()), plist)
            self.assertEqual(len((home / 'launchctl.log').read_text().splitlines()), 2)

            result = sh('schedule-off')
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse(plist_path.exists())
            self.assertFalse(copy.parent.exists())

    def test_follow_keeps_a_commit_deployed_by_hand_until_main_moves(self):
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            repo, home, fake = t / 'repo', t / 'home', t / 'bin'
            script_repo(repo)
            status_only_ssh(fake)
            write(fake / 'pnpm', '#!/bin/sh\nexit 0\n')
            for f in fake.iterdir():
                f.chmod(0o755)
            home.mkdir()
            env = script_env(home, f'{fake}{os.pathsep}{os.environ["PATH"]}')
            followed, log = home / '.muse-dev' / 'followed-main', home / 'ssh.log'

            def follow(have):
                (home / 'have').write_text(have)
                return subprocess.run(['bash', str(repo / 'deploy' / 'dev' / 'dev.sh'), 'follow'], cwd=t, env=env, capture_output=True, text=True, timeout=60)

            first = git(repo, 'rev-parse', 'HEAD').strip()
            result = follow(first)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn('already runs main', result.stdout)
            self.assertEqual(followed.read_text().strip(), first)

            git(repo, 'checkout', '-qb', 'trial')
            git(repo, 'commit', '-q', '--allow-empty', '-m', 'trial')
            trial = git(repo, 'rev-parse', 'HEAD').strip()
            git(repo, 'checkout', '-q', 'main')
            result = follow(trial)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn('dev stays', result.stdout)
            self.assertFalse(log.exists())

            git(repo, 'commit', '-q', '--allow-empty', '-m', 'main moves')
            moved = git(repo, 'rev-parse', 'HEAD').strip()
            result = follow(trial)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(f'deploying main {moved[:10]}', result.stdout)
            self.assertTrue(log.exists())
            self.assertEqual(followed.read_text().strip(), first)

    def test_build_without_pnpm_stops_before_reaching_the_server(self):
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            repo, home, fake = t / 'repo', t / 'home', t / 'bin'
            script_repo(repo)
            write(fake / 'ssh', '#!/bin/sh\ncase "$*" in\n  *"-O check"*) exit 0;;\n  *) echo "$*" >> "$HOME/ssh.log"; exit 1;;\nesac\n')
            (fake / 'ssh').chmod(0o755)
            home.mkdir()
            path = [str(fake)] + [d for d in os.environ['PATH'].split(os.pathsep) if d and not (Path(d) / 'pnpm').exists()]
            env = script_env(home, os.pathsep.join(path))
            result = subprocess.run(['bash', str(repo / 'deploy' / 'dev' / 'dev.sh'), 'build'], cwd=t, env=env, capture_output=True, text=True, timeout=60)
            self.assertEqual(result.returncode, 1)
            self.assertIn('pnpm is not on PATH', result.stderr)
            self.assertFalse((home / 'ssh.log').exists())


if __name__ == '__main__':
    unittest.main()
