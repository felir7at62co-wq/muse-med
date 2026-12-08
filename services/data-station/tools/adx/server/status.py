"""The collector's own record of its last run, read by the health check and the daily report."""

import json
import os
import stat
from datetime import datetime, timezone

STATUS_FILE = 'status.json'
OUTCOMES = {'updated', 'failed', 'suspect', 'paused'}


def read_status(directory):
    """Return the saved status, or None when there is none or it cannot be trusted."""
    path = directory / STATUS_FILE
    try:
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_size > 65_536:
            return None
        value = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None
    if not isinstance(value, dict) or value.get('schema') != 1 or value.get('outcome') not in OUTCOMES:
        return None
    return value


def write_status(directory, outcome, reason=None, board=None, stored=None, pending=0, now=None):
    """Replace the status file. `board` is {boardDate,total} of the board this run delivered; an earlier delivered board is kept otherwise."""
    previous = read_status(directory) or {}
    finished = (now or datetime.now(timezone.utc)).isoformat()
    last_board = previous.get('lastBoard')
    if outcome == 'updated' and board is not None and stored in ('complete', None):
        last_board = {'boardDate': board['boardDate'], 'total': board['total'], 'finishedAt': finished}
    value = {'schema': 1, 'finishedAt': finished, 'outcome': outcome, 'reason': reason, 'stored': stored,
             'board': board, 'lastBoard': last_board, 'pending': int(pending)}
    temporary = directory / (STATUS_FILE + '.tmp')
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as output:
        json.dump(value, output, ensure_ascii=False)
        output.write('\n')
        output.flush()
        os.fsync(output.fileno())
    os.replace(temporary, directory / STATUS_FILE)
    return value
