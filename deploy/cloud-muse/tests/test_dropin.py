"""The next release's drop-in: the live one for the new release, with Node's signal report made safe."""
from __future__ import annotations

import importlib.util
import pathlib
import subprocess
import sys

import pytest

SOURCE = pathlib.Path(__file__).resolve().parents[1] / 'server' / 'dropin.py'
OLD = '/opt/muse/cloud/releases/20261201-main-live'
NEW = '/opt/muse/cloud/releases/20261202-main-next'
NODE = '/opt/muse/cloud/runtime/node-v24.21.0/bin/node'
LIVE_FLAGS = '--max-old-space-size=6144 --report-on-fatalerror --report-exclude-env --report-exclude-network --report-directory=/var/log/muse-cloud/node-reports'


def load():
    spec = importlib.util.spec_from_file_location('dropin_under_test', SOURCE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def live(flags: str = LIVE_FLAGS, release: str = OLD) -> str:
    return '\n'.join([
        '# Cloud Muse release live',
        '[Service]',
        f'Environment=MUSE_CLOUD_RELEASE={release}',
        'ExecStart=',
        f'ExecStart={NODE} {flags} {release}/apps/cli/lib/bin.js web --profile muse-cloud',
        f'WorkingDirectory={release}',
        '',
    ])


def exec_line(text: str) -> list[str]:
    return next(line for line in text.splitlines() if line.startswith('ExecStart=/')).split(' ')


def test_the_live_flags_are_kept_and_only_the_signal_report_is_added_before_the_script():
    out = load().next_dropin(live(), OLD, NEW, 'release.conf')
    words = exec_line(out)
    script = words.index(f'{NEW}/apps/cli/lib/bin.js')
    assert words[:script] == [f'ExecStart={NODE}', *LIVE_FLAGS.split(' '), '--report-on-signal', '--report-signal=SIGUSR2']
    assert words[script + 1:] == ['web', '--profile', 'muse-cloud']
    assert OLD not in out and out.count(NEW) == 3
    assert out.splitlines()[0] == f'# Cloud Muse release {NEW.rsplit("/", 1)[1]} (installed by release-main scripts; replaces release.conf).'


def test_a_live_line_without_report_flags_gets_all_of_them_exclude_env_included():
    words = exec_line(load().next_dropin(live('--max-old-space-size=6144'), OLD, NEW, 'release.conf'))
    for flag in ('--report-on-signal', '--report-signal=SIGUSR2', '--report-exclude-env', '--report-exclude-network',
                 '--report-directory=/var/log/muse-cloud/node-reports'):
        assert words.count(flag) == 1


def test_a_second_release_adds_nothing_twice():
    module = load()
    once = module.next_dropin(live(), OLD, NEW, 'release.conf')
    body = '\n'.join(once.splitlines()[1:]) + '\n'
    twice = module.next_dropin(body, NEW, '/opt/muse/cloud/releases/20261203-main-after', 'release.conf')
    words = exec_line(twice)
    assert sorted(words) == sorted(set(words))


@pytest.mark.parametrize('flags', ['--report-signal=SIGINT', '--report-signal SIGINT', '--report_signal=SIGINT', '--report-signal'])
def test_conflicting_or_missing_report_signal_stops_preparation(flags):
    module = load()
    with pytest.raises(module.DropinError, match='SIGUSR2'):
        module.next_dropin(live(flags), OLD, NEW, 'release.conf')


def test_report_options_precede_the_node_terminator_and_leave_app_arguments_alone():
    args = '--conditions production --report_signal SIGUSR2 --'
    original = live(args).replace('web --profile muse-cloud', 'web --report-signal=SIGINT')
    words = exec_line(load().next_dropin(original, OLD, NEW, 'release.conf'))
    options = words[:words.index('--')]
    assert '--report-signal=SIGUSR2' in options and '--report-on-signal' in options
    assert options[1:3] == ['--conditions', 'production']
    assert words[words.index('--') + 1:] == [f'{NEW}/apps/cli/lib/bin.js', 'web', '--report-signal=SIGINT']


def test_an_existing_report_directory_is_not_replaced():
    words = exec_line(load().next_dropin(live('--report-directory=/srv/reports'), OLD, NEW, 'release.conf'))
    assert [word for word in words if word.startswith('--report-directory')] == ['--report-directory=/srv/reports']


@pytest.mark.parametrize('flags', ['--api-key=abcdefgh1234', '--token=zqtokenzq', '--secret_value=xxxxxxxx', '--password=hunter22'])
def test_a_key_shaped_argument_stops_the_release(flags):
    module = load()
    with pytest.raises(module.DropinError, match='key-shaped'):
        module.next_dropin(live(flags), OLD, NEW, 'release.conf')


def test_unexpected_shapes_stop_the_release():
    module = load()
    with pytest.raises(module.DropinError, match='3 mentions'):
        module.next_dropin(live().replace(f'WorkingDirectory={OLD}', 'WorkingDirectory=/srv'), OLD, NEW, 'release.conf')
    with pytest.raises(module.DropinError, match='quoted'):
        module.next_dropin(live('"--max-old-space-size=6144"'), OLD, NEW, 'release.conf')


def test_the_command_line_writes_the_drop_in_or_stops(tmp_path):
    path = tmp_path / 'release.conf'
    path.write_text(live())
    ok = subprocess.run([sys.executable, str(SOURCE), str(path), OLD, NEW], capture_output=True, text=True, check=False)
    assert ok.returncode == 0 and '--report-on-signal' in ok.stdout
    path.write_text(live('--token=zqtokenzq'))
    bad = subprocess.run([sys.executable, str(SOURCE), str(path), OLD, NEW], capture_output=True, text=True, check=False)
    assert bad.returncode == 1 and bad.stdout == '' and 'STOP:' in bad.stderr and 'zqtokenzq' not in bad.stderr


def test_the_journal_exporter_is_switched_on_once_and_a_set_level_is_kept():
    module = load()
    out = module.next_dropin(live(), OLD, NEW, 'release.conf')
    assert out.count('Environment=MUSE_JOURNAL_LOG=info') == 1
    lines = out.splitlines()
    assert lines.index('Environment=MUSE_JOURNAL_LOG=info') == lines.index(f'Environment=MUSE_CLOUD_RELEASE={NEW}') + 1
    body = '\n'.join(lines[1:]) + '\n'
    again = module.next_dropin(body, NEW, '/opt/muse/cloud/releases/20261203-main-after', 'release.conf')
    assert again.count('MUSE_JOURNAL_LOG') == 1
    kept = live().replace(f'Environment=MUSE_CLOUD_RELEASE={OLD}', f'Environment=MUSE_CLOUD_RELEASE={OLD}\nEnvironment=MUSE_JOURNAL_LOG=warn')
    assert 'MUSE_JOURNAL_LOG=info' not in module.next_dropin(kept, OLD, NEW, 'release.conf')


def test_the_fanqie_plugin_gets_the_primary_runtime_python_once_and_a_set_path_is_kept():
    module = load()
    line = f'Environment=MUSE_FANQIE_PYTHON_PATH={module.PRIMARY_PYTHON}'
    out = module.next_dropin(live(), OLD, NEW, 'release.conf')
    assert out.count(line) == 1
    lines = out.splitlines()
    assert lines.index(line) == lines.index('Environment=MUSE_JOURNAL_LOG=info') + 1
    body = '\n'.join(lines[1:]) + '\n'
    again = module.next_dropin(body, NEW, '/opt/muse/cloud/releases/20261203-main-after', 'release.conf')
    assert again.count('MUSE_FANQIE_PYTHON_PATH') == 1
    kept = live().replace(f'Environment=MUSE_CLOUD_RELEASE={OLD}',
                          f'Environment=MUSE_CLOUD_RELEASE={OLD}\nEnvironment=MUSE_FANQIE_PYTHON_PATH=/opt/other/python3')
    out = module.next_dropin(kept, OLD, NEW, 'release.conf')
    assert out.count('MUSE_FANQIE_PYTHON_PATH') == 1 and 'MUSE_FANQIE_PYTHON_PATH=/opt/other/python3' in out
