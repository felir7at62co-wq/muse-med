"""Wait for the private development socket without opening a source connection."""
import http.client
import json
import os
import socket
import time


def status(path):
    conn = http.client.HTTPConnection('localhost', timeout=1)
    try:
        conn.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        conn.sock.settimeout(1)
        conn.sock.connect(path)
        conn.request('GET', '/v1/status')
        with conn.getresponse() as reply:
            if reply.status != 200:
                raise SystemExit('Novel status unavailable')
            return json.loads(reply.read(8192))
    finally:
        conn.close()


def ready():
    expected = os.environ['MUSE_DL_NOVEL_NETWORK'] == 'on'
    deadline = time.monotonic() + 38
    while True:
        try:
            data = status(os.environ['MUSE_DL_SOCKET'])
            break
        except (FileNotFoundError, ConnectionRefusedError):
            if time.monotonic() >= deadline:
                raise SystemExit('Novel startup timed out')
            time.sleep(0.2)
    caps = data['capabilities']['novels']
    if not (data['ok'] is True and data['mode'] == 'novels' and data['storage'] == 'local'
            and caps['version'] == 1 and caps['network'] is expected
            and all(caps[key] is True for key in ('enabled', 'chapterPagination', 'memberAccess', 'ranges', 'platformSearch'))
            and sorted(caps['sources']) == ['fanqie', 'qimao']):
        raise SystemExit('Unexpected novel capabilities')


if __name__ == '__main__':
    ready()
