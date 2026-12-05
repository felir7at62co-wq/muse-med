#!/usr/bin/env python3
"""Write the next release's systemd drop-in from the live one, for prepare-server.sh.

Usage: dropin.py <live drop-in> <live release dir> <new release dir>   (the new drop-in goes to stdout)

The live drop-in is copied with its release directory replaced, as before. The node ExecStart also gets Node's
on-signal diagnostic report, so the minute check can ask a stuck Muse what it is doing (`kill -USR2`) before it pulls
it: `--report-on-signal --report-signal=SIGUSR2`, always together with `--report-exclude-env` (a report would
otherwise copy every environment variable, keys included, to disk), `--report-exclude-network` and
`--report-directory`. The health check requires SIGUSR2. An incompatible signal stops preparation. A report also records the command
line, so a command line that carries anything shaped like a key, token, secret or password stops the release.

It also sets `MUSE_JOURNAL_LOG=info` when the live drop-in names no MUSE_JOURNAL_LOG, which mounts the masked journal
exporter (`@deepseek-ai/dsh-desktop-host/journal-log`) so plugin logs reach the journal; a level already set is kept.

It also sets `MUSE_FANQIE_PYTHON_PATH` to the primary runtime's Python when the live drop-in names none. The agent presets
mount the fanqie plugin and read its Python from that variable, `cloud.patch.yml` cannot reach preset-mounted rows, and
without it every fanqie tool fails with `missing_runtime`. A path already set is kept.
"""
from __future__ import annotations

import re
import sys

REPORT_DIRECTORY = '/var/log/muse-cloud/node-reports'
# Order matters only for readability; each flag is added when its name is missing.
REPORT_FLAGS = (
    '--report-on-signal',
    '--report-signal=SIGUSR2',
    '--report-exclude-env',
    '--report-exclude-network',
    f'--report-directory={REPORT_DIRECTORY}',
)
PRIMARY_PYTHON = '/opt/muse/cloud/runtime/primary-runtime-1.3.0/dependencies/python/bin/python3'
# Inserted after MUSE_CLOUD_RELEASE, in this order, when the live drop-in does not name the variable.
DEFAULT_ENVIRONMENT = (('MUSE_JOURNAL_LOG', 'info'), ('MUSE_FANQIE_PYTHON_PATH', PRIMARY_PYTHON))
SECRET_ARGUMENT = re.compile(r'(?i)(key|token|secret|passw(or)?d)[^=\s]*=\S{6,}')


class DropinError(Exception):
    """The live drop-in is not in the shape this script can safely rewrite."""


def flag_name(flag: str) -> str:
    return flag.split('=', 1)[0]


def with_report_flags(line: str, script: str) -> str:
    """The ExecStart line with every report flag present before the script, adding only the missing ones."""
    if '"' in line or "'" in line:
        raise DropinError('the node ExecStart is quoted; add the report flags by hand')
    words = line.split()
    index = next((i for i, word in enumerate(words) if word == script), -1)
    if index <= 0:
        raise DropinError('the node ExecStart does not run the release script')
    # A final -- belongs between Node's options and the entry point.
    option_end = index - 1 if words[index - 1] == '--' else index
    options = iter(words[1:option_end])
    kept = [words[0]]
    for option in options:
        name, separator, value = option.partition('=')
        if name.replace('_', '-') == '--report-signal':
            signal_name = value if separator else next(options, '')
            if signal_name != 'SIGUSR2':
                raise DropinError('the health check requires --report-signal=SIGUSR2')
        elif option == '--':
            raise DropinError('the Node option terminator must immediately precede the release script')
        else:
            kept.append(option)
    present = {flag_name(word) for word in kept}
    missing = [flag for flag in REPORT_FLAGS if flag_name(flag) not in present]
    out = ' '.join(kept + missing + words[option_end:])
    names = {flag_name(word) for word in out.split(' ')}
    if '--report-on-signal' in names and '--report-exclude-env' not in names:
        raise DropinError('signal reports without --report-exclude-env would copy the environment to disk')
    return out


def next_dropin(text: str, live_release: str, new_release: str, live_name: str) -> str:
    """The next drop-in: the live one for the new release, with Node's signal report on the node ExecStart."""
    if text.count(live_release) != 3:
        raise DropinError(f'expected 3 mentions of the live release, found {text.count(live_release)}')
    out = text.replace(live_release, new_release)
    if out.count('ExecStart=') != 2 or out.count('Environment=MUSE_CLOUD_RELEASE=' + new_release) != 1:
        raise DropinError('expected one ExecStart reset, one ExecStart and one MUSE_CLOUD_RELEASE')
    script = f'{new_release}/apps/cli/lib/bin.js'
    lines = out.rstrip('\n').split('\n')
    targets = [i for i, line in enumerate(lines) if line.startswith('ExecStart=/') and script in line]
    if len(targets) != 1:
        raise DropinError('expected exactly one node ExecStart for the new release')
    lines[targets[0]] = with_report_flags(lines[targets[0]], script)
    added = [f'Environment={name}={value}' for name, value in DEFAULT_ENVIRONMENT
             if not any(line.startswith(f'Environment={name}=') for line in lines)]
    release_line = next(i for i, line in enumerate(lines) if line.startswith('Environment=MUSE_CLOUD_RELEASE='))
    lines[release_line + 1:release_line + 1] = added
    targets = [targets[0] + len(added)] if targets[0] > release_line else targets
    if SECRET_ARGUMENT.search(lines[targets[0]]):
        raise DropinError('the node ExecStart carries a key-shaped argument, which a report would record; move it to an environment file')
    header = f'# Cloud Muse release {new_release.rsplit("/", 1)[1]} (installed by release-main scripts; replaces {live_name}).'
    return header + '\n' + '\n'.join(lines) + '\n'


def main(argv: list[str]) -> int:
    if len(argv) != 4:
        print(__doc__.split('\n\n')[1], file=sys.stderr)
        return 2
    live, live_release, new_release = argv[1], argv[2], argv[3]
    try:
        with open(live, encoding='utf-8') as file:
            text = file.read()
        sys.stdout.write(next_dropin(text, live_release, new_release, live.rsplit('/', 1)[1]))
    except DropinError as error:
        print(f'STOP: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
