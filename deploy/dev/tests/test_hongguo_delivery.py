"""Dev-only signed downloads survive rendering while the deployment marker is active."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock

DEV = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('dev_hongguo', DEV / 'server' / 'dev.py')
dev = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dev)

HOST = 'dev.muse.aigc-pipeline.cn'
RULE = 'include /etc/nginx/muse-dev-hongguo.location;'
DENY = 'location ^~ /hongguo-files/ { access_log off; error_log /dev/null crit; return 404; }'


class HongguoDelivery(unittest.TestCase):
    def test_only_the_development_tls_block_can_include_this_location(self):
        for door, allow in [('open', ()), ('basic', ()), ('ip', ('192.0.2.2',))]:
            for novels in [False, True]:
                args = dict(novel_files=novels, hongguo_files=True)
                off = dev.nginx_site(HOST, door, allow, novel_files=novels)
                on = dev.nginx_site(HOST, door, allow, **args)
                self.assertNotIn(RULE, off)
                self.assertEqual(on.replace('    ' + RULE + '\n', ''), off)
                self.assertEqual(on.count(RULE), 1)
                self.assertEqual(on.count(DENY), 2)
                self.assertGreater(on.index(RULE), on.index('listen 443'))
                self.assertNotIn(RULE, dev.nginx_site('other.example', door, allow, **args))
                http = dev.nginx_site(HOST, door, allow, with_tls=False, **args)
                self.assertIn(DENY, http)
                self.assertNotIn(RULE, http)
                self.assertNotIn('@HONGGUO_FILES@', on)

    def test_the_root_controlled_marker_is_required_for_each_render(self):
        with tempfile.TemporaryDirectory() as tmp:
            layout = dev.Layout(tmp)
            layout.etc.mkdir(parents=True)
            (layout.etc / 'dev.json').write_text(json.dumps({'host': HOST, 'door': 'open'}))
            cert = layout.p('/etc/letsencrypt/live/' + HOST + '/fullchain.pem')
            cert.parent.mkdir(parents=True)
            cert.touch()
            marker = layout.etc / 'hongguo-files.enabled'
            with mock.patch.object(dev, 'L', layout), mock.patch.object(dev, 'say'), \
                    mock.patch.object(dev, 'run', side_effect=AssertionError('no real commands')), \
                    mock.patch.object(dev, 'nginx_test_or_restore', return_value=True):
                def render():
                    dev.nginx_apply()
                    return layout.nginx_site.read_text()

                initial = render()
                self.assertNotIn(RULE, initial)
                marker.write_text('off')
                self.assertEqual(render(), initial)
                marker.write_text('')
                marker.chmod(0o660)
                self.assertEqual(render(), initial)
                marker.chmod(0o600)
                with mock.patch.object(dev.os, 'geteuid', return_value=marker.stat().st_uid + 1):
                    self.assertEqual(render(), initial)
                self.assertIn(RULE, render())
                marker.unlink()
                marker.symlink_to(cert)
                self.assertEqual(render(), initial)
