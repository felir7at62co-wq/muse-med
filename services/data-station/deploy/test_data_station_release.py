"""Exercise the release CLI with fake SSH and a synthetic server tree."""

import hashlib
import os
from pathlib import Path
import re
import shlex
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import unittest


HERE = Path(__file__).resolve().parent
STAMP = '20261201T000000Z'
HOST = 'root@release-fixture.invalid'
FILE_COMMANDS = ('ssh', 'mv', 'install', 'systemd-tmpfiles', 'stat', 'sha256sum')
SHELL_COMMANDS = {
    'systemctl': '''
printf '%s\\n' "$1" >> "$RELEASE_FIXTURE/service.log"
case "$1" in
  start) printf '%s' "$RELEASE_AFTER_START" > "$RELEASE_FIXTURE/service-state";;
  stop) printf '%s' "$RELEASE_AFTER_STOP" > "$RELEASE_FIXTURE/service-state";;
  show|is-active)
    state=$(<"$RELEASE_FIXTURE/service-state")
    [ "${2:-}" = -q ] || printf '%s\\n' "$state"
    if [ "$1" = is-active ] && [ "$state" != active ]; then exit 3; fi
    ;;
esac
''',
    'pgrep': 'exit "$RELEASE_PROCESS_STATUS"\n',
    'curl': '''
for argument; do last=$argument; done
[ "$last" = http://127.0.0.1:19617/api/health ] || exit 125
printf '%s' "$RELEASE_HEALTH"
exit "$RELEASE_CURL_STATUS"
''',
    'flock': 'exit "$RELEASE_LOCK_STATUS"\n',
    'seq': "printf '1\\n2\\n'\n",
    'sleep': 'exit 0\n',
    'date': f"printf '%s\\n' '{STAMP}'\n",
    'chown': 'exit 0\n',
    'systemd-analyze': 'exit 0\n',
}
MODES = ('switch', 'switch-code', 'rollback', 'rollback-code')
STAGE_MODES = ('stage', 'stage-code')
SERVER = Path('dist-server/main.js')
CONFIG_FILES = ('console-mode.env', 'muse-data-web.service', 'console-mode.conf', 'muse-data.tmpfiles.conf')


def fake_command(name, args):
    root = Path(os.environ['RELEASE_FIXTURE'])
    def path(value):
        result = Path(value).resolve()
        if not result.is_relative_to(root):
            raise ValueError(f'fixture command received a path outside its directory: {value}')
        return result

    if name == 'ssh':
        upload = re.fullmatch(r'cat > /srv/muse-data-web/releases/(console-[0-9a-f]+\.tar\.gz)', args[-1])
        if args[-2] == HOST and upload:
            (root / 'station' / 'releases' / upload[1]).write_bytes(sys.stdin.buffer.read())
            return 0
        if args[-2:] == [HOST, 'bash -s']:
            payload = sys.stdin.read()
            (root / 'payload.sh').write_text(payload)
            for original, alias in (('/srv/muse-data-web', 'station'), ('/root/stage-data-station', 'stage'),
                                    ('/etc/systemd/system', 'system'), ('/etc/tmpfiles.d', 'tmpfiles')):
                payload = payload.replace(original, str(root / alias))
            return subprocess.run(['/bin/bash', '-s'], input=payload, text=True, check=False).returncode
        if args[-3:] == ['-O', 'check', HOST]:
            return 0
        raise ValueError(f'unexpected fake SSH invocation: {args}')
    if name == 'mv':
        source, target = map(path, args[-2:])
        count_path = root / 'move-count'
        count = int(count_path.read_text()) + 1 if count_path.exists() else 1
        count_path.write_text(str(count))
        if count in {int(n) for n in os.environ['RELEASE_FAIL_MOVES'].split(',') if n}:
            print(f'fixture: move {count} failed', file=sys.stderr)
            return 1
        source.rename(target)
    elif name == 'install':
        target = path(args[-1])
        if '-d' in args:
            target.mkdir(parents=True, exist_ok=True)
        else:
            shutil.copyfile(path(args[-2]), target)
    elif name == 'systemd-tmpfiles':
        path(args[-1])
    elif name == 'stat':
        print(path(args[-1]).stat().st_dev)
    elif name == 'sha256sum':
        expected, filename = sys.stdin.read().strip().split(maxsplit=1)
        if hashlib.sha256(path(filename).read_bytes()).hexdigest() != expected:
            return 1
    else:
        raise ValueError(f'unexpected fixture command: {name}')
    return 0


class ReleaseTests(unittest.TestCase):
    def make_app(self, directory, entry='valid', asset='matching asset'):
        directory.mkdir()
        (directory / 'asset.txt').write_text(asset)
        if entry != 'missing':
            (directory / SERVER).parent.mkdir()
            (directory / SERVER).write_text('export {}\n' if entry == 'valid' else 'const = ;\n')

    def run_cli(self, args, env):
        command = ['/bin/bash', str(HERE / 'data-station-release.sh'), *args]
        with subprocess.Popen(command, cwd=HERE, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              text=True, start_new_session=True) as process:
            try:
                stdout, stderr = process.communicate(timeout=60)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass  # The fixture process group already exited.
                stdout, stderr = process.communicate()
                self.fail(f'Release fixture did not finish: {stdout}\n{stderr}')
            return subprocess.CompletedProcess(command, process.returncode, stdout, stderr)

    def exercise(self, mode, **options):
        tmp = tempfile.TemporaryDirectory(prefix='station-release-fixture-')
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        binary = root / 'bin'
        base, stage = root / 'station', root / 'stage'
        for folder in (binary, base / 'app' / '.data' / 'live', base / 'access', base / 'releases', base / 'runtime', stage,
                       root / 'system' / 'muse-data-web.service.d', root / 'tmpfiles'):
            folder.mkdir(parents=True)
        for command in (*FILE_COMMANDS, *SHELL_COMMANDS):
            shim = binary / command
            script = (f'exec {shlex.quote(sys.executable)} -S {shlex.quote(str(Path(__file__).resolve()))} --fake {command} "$@"\n'
                      if command in FILE_COMMANDS else SHELL_COMMANDS[command])
            shim.write_text('#!/bin/bash\n' + script)
            shim.chmod(0o700)
        node = shutil.which('node')
        self.assertIsNotNone(node, 'Node is required for the offline syntax check')
        (base / 'runtime' / 'node').symlink_to(node)
        full = not mode.endswith('-code')
        rolling_back = mode.startswith('rollback')
        staging = mode in STAGE_MODES
        commit = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=HERE, text=True).strip()
        revision = subprocess.check_output(['git', 'rev-parse', '--short=10', commit], cwd=HERE, text=True).strip()
        incoming = base / ('app-old-live-20261130T000000Z' if rolling_back else f'app-new-{revision}')
        if staging:
            pack = root / 'pack' / 'services' / 'data-station' / 'artifacts' / 'cloud-release-fixture'
            pack.mkdir(parents=True)
            self.make_app(root / 'packed-app', options.pop('pack_entry', 'valid'))
            (pack / 'manifest.json').write_text(f'{{"sourceCommit":"{commit}"}}')
            with tarfile.open(pack / 'muse-data-web-fixture.tar.gz', 'w:gz') as archive:
                archive.add(root / 'packed-app', arcname='app')
            existing_asset = options.pop('existing_asset', None)
            if existing_asset is not None:
                self.make_app(incoming, asset=existing_asset)
        else:
            self.make_app(incoming, options.pop('incoming_entry', 'valid'))
            (incoming / 'version').write_text('incoming')
        (base / 'app' / 'version').write_text('current')
        state = base / 'app' / '.data' / 'live' / 'fixture-state'
        state.write_text('same database bytes')
        original_inode = state.stat().st_ino
        (root / 'service-state').write_text('active')
        (root / 'system' / 'muse-data-web.service.d' / 'console-mode.conf').write_text('fixture mode')
        (root / 'system' / 'muse-data-web.service').write_text('fixture live unit')
        missing_config = options.pop('missing_config', None)
        if not staging:
            for file in (*CONFIG_FILES, 'muse-data-web.service.previous'):
                if file != missing_config:
                    (stage / file).write_text('fixture configuration')
        marker = stage / ('previous-app' if full else 'previous-app-code')
        if rolling_back:
            marker.write_text(str(incoming))
        elif options.pop('incoming_state', False):
            (incoming / '.data').mkdir()
        env = {'PATH': str(binary) + os.pathsep + os.defpath,
               'MUSE_SERVER': HOST, 'MUSE_SSH_MASTER': str(root / 'fake-master'), 'RELEASE_FIXTURE': str(root),
               'DATA_STATION_PACK_WORKTREE': str(root / 'pack'),
               'RELEASE_AFTER_STOP': 'inactive', 'RELEASE_AFTER_START': 'active', 'RELEASE_PROCESS_STATUS': '1',
               'RELEASE_HEALTH': '200', 'RELEASE_CURL_STATUS': '0', 'RELEASE_FAIL_MOVES': '', 'RELEASE_LOCK_STATUS': '0'}
        env.update({f'RELEASE_{key.upper()}': str(value) for key, value in options.items()})
        args = [mode] if rolling_back else [mode, revision]
        result = self.run_cli(args, env)
        self.assertTrue((root / 'payload.sh').is_file(), result.stderr)
        return result, root, incoming, marker, state, original_inode

    def test_stage_rejects_missing_or_invalid_entry_before_publishing(self):
        for mode in STAGE_MODES:
            for entry in ('missing', 'invalid'):
                with self.subTest(mode=mode, entry=entry):
                    result, root, incoming, *_ = self.exercise(mode, pack_entry=entry)
                    self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
                    self.assertFalse(incoming.exists())
                    self.assertFalse((root / 'stage' / 'muse-data-web.service').exists())

    def test_stage_reuses_only_an_identical_tree(self):
        for mode in STAGE_MODES:
            for asset, valid in (('foreign asset', False), ('matching asset', True), (None, True)):
                with self.subTest(mode=mode, asset=asset):
                    result, _, incoming, *_ = self.exercise(mode, existing_asset=asset)
                    self.assertEqual(result.returncode == 0, valid, result.stdout + result.stderr)
                    self.assertEqual((incoming / 'asset.txt').read_text(), asset or 'matching asset')

    def test_full_release_refuses_missing_config_before_stopping(self):
        for mode, files in (('switch', CONFIG_FILES), ('rollback', ('muse-data-web.service.previous',))):
            for file in files:
                with self.subTest(mode=mode, file=file):
                    result, root, _, _, state, inode = self.exercise(mode, missing_config=file)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn(file, result.stderr)
                    self.assertFalse((root / 'service.log').exists())
                    self.assertFalse((root / 'move-count').exists())
                    self.assertEqual(state.stat().st_ino, inode)

    def test_swap_refuses_missing_or_invalid_entry_before_stopping(self):
        for mode in MODES:
            for entry in ('missing', 'invalid'):
                with self.subTest(mode=mode, entry=entry):
                    result, root, _, _, state, inode = self.exercise(mode, incoming_entry=entry)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertFalse((root / 'service.log').exists())
                    self.assertFalse((root / 'move-count').exists())
                    self.assertEqual(state.stat().st_ino, inode)

    def test_health_failure_returns_nonzero(self):
        for mode in MODES:
            with self.subTest(mode=mode):
                result, *_ = self.exercise(mode, health=503)
                self.assertIn('active=active health=503', result.stdout)
                self.assertNotEqual(result.returncode, 0)

    def test_inactive_service_or_failed_probe_is_not_healthy(self):
        result, *_ = self.exercise('switch-code', after_start='failed')
        self.assertIn('active=failed health=200', result.stdout)
        self.assertNotEqual(result.returncode, 0)
        result, *_ = self.exercise('switch-code', curl_status=18)
        self.assertIn('health=000', result.stdout)
        self.assertNotEqual(result.returncode, 0)

    def test_no_move_when_service_or_old_writer_has_not_stopped(self):
        for mode in ('rollback', 'rollback-code'):
            for options, message in (({'after_stop': 'deactivating'}, 'still-running'),
                                     ({'process_status': 0}, 'process-left'),
                                     ({'process_status': 2}, 'process-check-failed')):
                with self.subTest(mode=mode, options=options):
                    result, root, _, _, state, inode = self.exercise(mode, **options)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn(message, result.stdout + result.stderr)
                    self.assertFalse((root / 'move-count').exists())
                    self.assertEqual(state.stat().st_ino, inode)

    def test_middle_move_failures_restore_live_code_and_state(self):
        for mode in MODES:
            for move in (1, 2, 3):
                with self.subTest(mode=mode, move=move):
                    result, root, incoming, marker, state, inode = self.exercise(mode, fail_moves=move)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertEqual(state.stat().st_ino, inode)
                    self.assertEqual((root / 'station' / 'app' / 'version').read_text(), 'current')
                    self.assertEqual((incoming / 'version').read_text(), 'incoming')
                    self.assertFalse((incoming / '.data').exists())
                    self.assertNotIn('start', (root / 'service.log').read_text().splitlines())
                    if mode.startswith('rollback'):
                        self.assertEqual(marker.read_text(), str(incoming))
                    else:
                        self.assertFalse(marker.exists())

    def test_failed_recovery_never_starts_and_names_state_location(self):
        result, root, incoming, _, _, inode = self.exercise('switch-code', fail_moves='3,4')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('swap-recovery-failed', result.stderr)
        self.assertIn(str(incoming / '.data'), result.stderr)
        self.assertEqual((incoming / '.data' / 'live' / 'fixture-state').stat().st_ino, inode)
        self.assertNotIn('start', (root / 'service.log').read_text().splitlines())

    def test_preflight_refuses_unsafe_swap_before_stop(self):
        for options in ({'incoming_state': True}, {'lock_status': 1}):
            with self.subTest(options=options):
                result, root, _, _, state, inode = self.exercise('switch-code', **options)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse((root / 'service.log').exists())
                self.assertEqual(state.stat().st_ino, inode)

    def test_all_modes_keep_one_state_and_succeed_when_healthy(self):
        for mode in MODES:
            with self.subTest(mode=mode):
                result, root, _, _, state, inode = self.exercise(mode)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertIn('active=active health=200', result.stdout)
                self.assertEqual(state.stat().st_ino, inode)
                self.assertEqual((root / 'station' / 'app' / 'version').read_text(), 'incoming')
                self.assertEqual(list((root / 'station').glob('app*/.data')), [state.parent.parent])


if __name__ == '__main__':
    if sys.argv[1:2] == ['--fake']:
        sys.exit(fake_command(sys.argv[2], sys.argv[3:]))
    unittest.main()
