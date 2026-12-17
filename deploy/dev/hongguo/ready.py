"""Wait for the private development socket without asking Hongguo anything."""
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
                raise SystemExit('Hongguo download status unavailable')
            return json.loads(reply.read(65536))
    finally:
        conn.close()


def ready():
    deadline = time.monotonic() + 38
    while True:
        try:
            data = status(os.environ['MUSE_DL_SOCKET'])
            break
        except (FileNotFoundError, ConnectionRefusedError):
            if time.monotonic() >= deadline:
                raise SystemExit('Hongguo download startup timed out')
            time.sleep(0.2)
    engine = data.get('engine')
    if not (data.get('ok') is True and isinstance(engine, str) and engine and 'mode' not in data
            and data['capabilities']['novels']['enabled'] is False):
        raise SystemExit('Unexpected Hongguo download status')


if __name__ == '__main__':
    ready()
