"""The scripts that reach the Muse server take its address from the environment or a local config file, and never from the repository."""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest


REPO = Path(__file__).resolve().parents[2]
LIB = REPO / 'deploy' / 'common' / 'server-host.sh'
SCRIPTS = {
    'console release': (['bash', str(REPO / 'deploy' / 'console' / 'release.sh'), 'state'], 'MUSE_RELEASE_SERVER'),
    'dev': (['bash', str(REPO / 'deploy' / 'dev' / 'dev.sh'), 'state'], 'MUSE_RELEASE_SERVER'),
    'data station release': (['bash', str(REPO / 'services' / 'data-station' / 'deploy' / 'data-station-release.sh'), 'check'], 'MUSE_SERVER'),
}


class ServerHostTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='host-')
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name)
        self.file = self.home / 'server.env'

    def env(self, **extra):
        env = {'PATH': os.environ['PATH'], 'HOME': str(self.home), 'MUSE_SERVER_ENV': str(self.file)}
        env.update(extra)
        return env

    def destination(self, given='', **extra):
        return subprocess.run(['bash', '-c', '. "$1"; muse_server_destination "$2"', 'x', str(LIB), given],
                              env=self.env(**extra), capture_output=True, text=True, timeout=30)

    def test_a_given_destination_is_used_as_it_is(self):
        result = self.destination('deploy@example.invalid', MUSE_SERVER_HOST='203.0.113.7')
        self.assertEqual((result.returncode, result.stdout), (0, 'deploy@example.invalid\n'))

    def test_the_environment_gives_root_at_the_address(self):
        result = self.destination(MUSE_SERVER_HOST='203.0.113.7')
        self.assertEqual((result.returncode, result.stdout), (0, 'root@203.0.113.7\n'))

    def test_the_config_file_is_read_and_the_last_line_wins(self):
        self.file.write_text('# the server\nMUSE_SERVER_HOST=203.0.113.1\nOTHER=x\nMUSE_SERVER_HOST=" 203.0.113.9 "\n')
        result = self.destination()
        self.assertEqual((result.returncode, result.stdout), (0, 'root@203.0.113.9\n'))

    def test_the_environment_wins_over_the_file(self):
        self.file.write_text('MUSE_SERVER_HOST=203.0.113.1\n')
        self.assertEqual(self.destination(MUSE_SERVER_HOST='203.0.113.7').stdout, 'root@203.0.113.7\n')

    def test_without_an_address_it_says_how_to_set_one_and_returns_2(self):
        for text in (None, '', 'MUSE_SERVER_HOST=\n', 'MUSE_SERVER_HOST=  \n'):
            if text is not None:
                self.file.write_text(text)
            result = self.destination()
            self.assertEqual((result.returncode, result.stdout), (2, ''), text)
            self.assertIn('MUSE_SERVER_HOST', result.stderr)
            self.assertIn(str(self.file), result.stderr)

    def test_no_script_runs_without_an_address(self):
        for name, (command, whole) in SCRIPTS.items():
            result = subprocess.run(command, env=self.env(), capture_output=True, text=True, timeout=60, cwd=REPO)
            self.assertEqual(result.returncode, 2, f'{name}: {result.stderr}')
            self.assertIn('The server address is not set', result.stderr, name)
            self.assertNotIn('118.196', result.stderr + result.stdout, name)

    def test_a_script_with_an_address_goes_on_to_the_next_step(self):
        for name, (command, whole) in SCRIPTS.items():
            for extra in ({'MUSE_SERVER_HOST': '203.0.113.7'}, {whole: 'root@203.0.113.7'}):
                result = subprocess.run(command, env=self.env(MUSE_SSH_MASTER=str(self.home / 'no-master'), MUSE_RELEASE_MASTER=str(self.home / 'no-master'), **extra),
                                        capture_output=True, text=True, timeout=60, cwd=REPO)
                self.assertNotIn('The server address is not set', result.stderr, f'{name} {extra}')

    def test_the_repository_names_no_production_address(self):
        found = subprocess.run(['git', 'grep', '-l', '-E', '118[.]196[.]56[.]250', '--', '.'], cwd=REPO, capture_output=True, text=True)
        self.assertEqual(found.stdout, '', 'the production address is back in tracked files')


if __name__ == '__main__':
    unittest.main()
