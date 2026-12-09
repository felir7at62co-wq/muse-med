"""Run a browser read and save a complete ADX ranking locally."""

import argparse
import json
import os
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import termios
import time
import uuid
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from extract import BOARD_URL, CaptureError, extract

ALLOWED_COOKIES = {'SESSION', 'tokenglobal', 'HMACCOUNT', 'lang',
                   'Hm_lpvt_668a5da27d0f4e96282480bb932b49c3',
                   'Hm_lvt_668a5da27d0f4e96282480bb932b49c3'}
FAILURES = {'login-expired', 'access-denied', 'risk-control', 'rate-limited', 'network', 'vpn-down', 'vpn-auth', 'site-changed', 'incomplete', 'unknown'}


def parse_cookies(raw):
    """Keep only the known ADX cookies and reject cross-domain input."""
    try:
        values = json.loads(raw)
        if not isinstance(values, list) or not 2 <= len(values) <= len(ALLOWED_COOKIES):
            raise ValueError()
        names = set()
        for value in values:
            if not isinstance(value, dict) or value.get('name') not in ALLOWED_COOKIES or value['name'] in names:
                raise ValueError()
            if value.get('domain') not in ('.dataeye.com', 'adxray-app.dataeye.com'):
                raise ValueError()
            if not isinstance(value.get('value'), str) or not value['value'] or len(value['value']) > 4096:
                raise ValueError()
            names.add(value['name'])
        if not {'SESSION', 'tokenglobal'}.issubset(names):
            raise ValueError()
        return values
    except (ValueError, TypeError):
        raise CaptureError('Cookie JSON 无效，请重新从 ADX 导出') from None


def read_secret():
    """Read a long single-line paste without terminal echo or a terminal line-size limit."""
    if not sys.stdin.isatty():
        return sys.stdin.read(100_000)
    fd = sys.stdin.fileno()
    old = termios.tcgetattr(fd)
    current = old[:]
    current[6] = old[6][:]
    current[3] &= ~(termios.ECHO | termios.ICANON)
    current[6][termios.VMIN] = 1
    current[6][termios.VTIME] = 0
    try:
        termios.tcsetattr(fd, termios.TCSANOW, current)
        print('粘贴单行 Cookie JSON，按回车（不会显示）：', end='', flush=True)
        data = bytearray()
        while len(data) < 100_000:
            chunk = os.read(fd, min(4096, 100_000 - len(data)))
            if not chunk:
                break
            data.extend(chunk)
            if b'\n' in chunk or b'\r' in chunk:
                break
        return bytes(data).decode('utf-8').strip()
    except UnicodeDecodeError:
        raise CaptureError('Cookie JSON 编码无效') from None
    finally:
        termios.tcsetattr(fd, termios.TCSANOW, old)
        print()


def _profile_processes(path):
    result = subprocess.run(['ps', '-axo', 'pid=,command='], capture_output=True, text=True, errors='replace', timeout=5, check=True)
    found = []
    for line in result.stdout.splitlines():
        parts = line.strip().split(None, 1)
        if len(parts) == 2 and path in parts[1] and any(word in parts[1].lower() for word in ('chrome', 'chromium')):
            found.append(int(parts[0]))
    return found


def _clean_profile(path):
    # Only processes whose command names this newly created private profile are ours.
    for sig in (signal.SIGTERM, signal.SIGKILL):
        processes = _profile_processes(path)
        if not processes:
            break
        for pid in processes:
            try:
                os.kill(pid, sig)
            except ProcessLookupError:
                pass
        time.sleep(1)
    if _profile_processes(path):
        raise CaptureError('临时浏览器仍在运行，保留私有临时目录以便排查')
    shutil.rmtree(path)


def ensure_directory(directory):
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
        raise CaptureError('数据目录不可用')
    directory.chmod(0o700)


def save(snapshot, directory):
    ensure_directory(directory)
    payload = (json.dumps(snapshot, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    for target in (directory / (snapshot['observedAt'].replace(':', '-').replace('+', '_') + '.json'), directory / 'latest.json'):
        fd, temporary = tempfile.mkstemp(prefix='.adx-', dir=directory)
        try:
            with os.fdopen(fd, 'wb') as output:
                output.write(payload)
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, target)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)


def save_run(snapshot, directory):
    """Keep an upload with a stable ID so a failed upload can be sent again."""
    from datetime import datetime, timezone
    identifier = str(uuid.uuid4())
    run = {'schema': 1, 'runId': identifier, 'finishedAt': datetime.now(timezone.utc).isoformat(),
           'status': 'complete', 'reason': None, 'snapshot': snapshot}
    path = directory / f'run-{identifier}.json'
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as output:
        json.dump(run, output, ensure_ascii=False)
        output.write('\n')
        output.flush()
        os.fsync(output.fileno())
    return path, run


def save_failure(reason, directory):
    from datetime import datetime, timezone
    ensure_directory(directory)
    identifier = str(uuid.uuid4())
    run = {'schema': 1, 'runId': identifier, 'finishedAt': datetime.now(timezone.utc).isoformat(),
           'status': 'failed', 'reason': reason if reason in FAILURES else 'unknown', 'snapshot': None}
    path = directory / f'run-{identifier}.json'
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as output:
        json.dump(run, output); output.write('\n'); output.flush(); os.fsync(output.fileno())
    return path, run


def service_token(path):
    """Read a private collector token without following links."""
    if not path.is_absolute() or path.resolve() != path:
        raise CaptureError('采集端令牌文件路径无效')
    fd = os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
    with os.fdopen(fd, 'rb') as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) not in (0o600, 0o640) or info.st_size > 4096:
            raise CaptureError('采集端令牌文件权限无效')
        raw = source.read(4097)
    try:
        value = raw.decode('ascii').strip()
    except UnicodeDecodeError:
        raise CaptureError('采集端令牌格式无效') from None
    import re
    if not re.fullmatch(r'[A-Za-z0-9._~+/=\-]{32,512}', value):
        raise CaptureError('采集端令牌格式无效')
    return value


def upload(run, station_url, token_file):
    """Send one saved run to the configured station; returns whether it had been received before."""
    return upload_result(run, station_url, token_file)['duplicate']


def upload_result(run, station_url, token_file):
    """Send one saved run to the configured station and return its receipt: duplicate, and how it was stored (`complete`, `suspect`, `failed`)."""
    parts = urlsplit(station_url)
    loopback = parts.scheme == 'http' and parts.hostname in ('127.0.0.1', '::1')
    if (parts.scheme != 'https' and not loopback) or not parts.hostname or parts.username or parts.password or parts.query or parts.fragment:
        raise CaptureError('数据站地址必须是 HTTPS 或本机测试地址')
    if any(piece in ('.', '..') for piece in parts.path.split('/')):
        raise CaptureError('数据站地址无效')
    target = station_url.rstrip('/') + '/api/service/adx/runs'
    data = json.dumps(run, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    if len(data) > 2 * 1024 * 1024:
        raise CaptureError('榜单数据过大')
    request = Request(target, data=data, method='POST', headers={'Content-Type': 'application/json',
                      'X-Muse-Data-Service-Token': service_token(token_file)})
    class NoRedirect(HTTPRedirectHandler):
        def redirect_request(self, *_args, **_kwargs):
            return None
    try:
        with build_opener(ProxyHandler({}), NoRedirect).open(request, timeout=20) as response:
            result = json.load(response)
            if response.status != 200 or not isinstance(result, dict) or result.get('accepted') is not True or not isinstance(result.get('duplicate'), bool):
                raise CaptureError('数据站没有确认接收')
            return {'duplicate': result['duplicate'], 'stored': result.get('stored') if result.get('stored') in ('complete', 'suspect', 'failed') else None}
    except HTTPError as error:
        error.close()
        raise CaptureError('数据站接收失败，可用同一记录重发') from None
    except (URLError, ValueError, OSError):
        raise CaptureError('数据站接收失败，可用同一记录重发') from None


def saved_run(path, directory):
    """Read only this collector's private, source-only upload records."""
    root = directory.resolve(strict=True)
    target = path.resolve(strict=True)
    if target.parent != root or not target.name.startswith('run-') or target.suffix != '.json' or path.is_symlink():
        raise CaptureError('重发记录路径无效')
    info = target.stat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600 or info.st_size > 2 * 1024 * 1024:
        raise CaptureError('重发记录权限无效')
    try:
        value = json.loads(target.read_text(encoding='utf-8'))
    except (json.JSONDecodeError, UnicodeDecodeError):
        raise CaptureError('重发记录无效') from None
    run_keys = {'schema', 'runId', 'finishedAt', 'status', 'reason', 'snapshot'}
    snapshot_keys = {'schema', 'source', 'board', 'sourceUrl', 'boardDate', 'observedAt', 'coverage', 'entries'}
    entry_keys = {'rank', 'sourceId', 'title', 'sourceMetrics', 'materialCount', 'tags'}
    if not isinstance(value, dict) or set(value) != run_keys:
        raise CaptureError('重发记录无效')
    try:
        from datetime import datetime
        identifier = uuid.UUID(value['runId'])
        finished = datetime.fromisoformat(value['finishedAt'])
        if (value['schema'] != 1 or str(identifier) != value['runId'] or identifier.version != 4
                or target.name != f'run-{identifier}.json' or finished.utcoffset() is None):
            raise ValueError()
    except (ValueError, TypeError, AttributeError):
        raise CaptureError('重发记录无效') from None
    if value.get('status') == 'failed':
        if value.get('reason') not in FAILURES or value.get('snapshot') is not None:
            raise CaptureError('重发记录无效')
        return value
    if value.get('status') != 'complete' or value.get('reason') is not None:
        raise CaptureError('重发记录无效')
    snapshot = value.get('snapshot')
    if (not isinstance(snapshot, dict) or set(snapshot) != snapshot_keys or snapshot.get('schema') != 1
            or snapshot.get('source') != 'ADX' or snapshot.get('board') != '短剧热力榜'
            or snapshot.get('sourceUrl') != BOARD_URL or not isinstance(snapshot.get('entries'), list)):
        raise CaptureError('重发记录无效')
    try:
        day = datetime.strptime(snapshot['boardDate'], '%Y-%m-%d')
        observed = datetime.fromisoformat(snapshot['observedAt'])
        if (day.strftime('%Y-%m-%d') != snapshot['boardDate'] or observed.utcoffset() is None
                or observed > finished):
            raise ValueError()
    except (ValueError, TypeError, AttributeError):
        raise CaptureError('重发记录无效') from None
    coverage = snapshot['coverage']
    if (not isinstance(coverage, dict) or set(coverage) != {'total', 'pagesRead', 'partial'}
            or not isinstance(coverage['total'], int) or isinstance(coverage['total'], bool)
            or not 1 <= coverage['total'] <= 1000 or coverage['total'] != len(snapshot['entries'])
            or not isinstance(coverage['pagesRead'], int) or isinstance(coverage['pagesRead'], bool)
            or not 1 <= coverage['pagesRead'] <= 20 or coverage['partial'] is not False):
        raise CaptureError('重发记录无效')
    ranks = set()
    for entry in snapshot['entries']:
        if not isinstance(entry, dict) or set(entry) != entry_keys or not isinstance(entry.get('sourceMetrics'), dict) or set(entry['sourceMetrics']) != {'consumeNum', 'totalConsumeNum'}:
            raise CaptureError('重发记录无效')
        rank, source_id, title = entry['rank'], entry['sourceId'], entry['title']
        if (not isinstance(rank, int) or isinstance(rank, bool) or not 1 <= rank <= coverage['total'] or rank in ranks
                or not isinstance(source_id, str) or not source_id.isascii() or not source_id.isdecimal() or len(source_id) > 40
                or not isinstance(title, str) or not title.strip() or len(title) > 500):
            raise CaptureError('重发记录无效')
        ranks.add(rank)
        if any(metric is not None and (not isinstance(metric, str) or len(metric) > 100) for metric in entry['sourceMetrics'].values()):
            raise CaptureError('重发记录无效')
        count, tags = entry['materialCount'], entry['tags']
        if (count is not None and (not isinstance(count, int) or isinstance(count, bool) or count < 0)
                or tags is not None and (not isinstance(tags, list) or len(tags) > 100
                    or any(not isinstance(tag, str) or len(tag) > 200 for tag in tags))):
            raise CaptureError('重发记录无效')
    return value


def run(cookies, browser):
    temporary = tempfile.mkdtemp(prefix='adx-browser-')
    try:
        config = {'cookies': cookies, 'browser': str(browser), 'profile': temporary}
        script = Path(__file__).resolve().parent / 'browser.mjs'
        process = subprocess.Popen(['node', str(script)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                   text=True, start_new_session=True)
        try:
            stdout, _stderr = process.communicate(input=json.dumps(config), timeout=120)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGTERM)
            try:
                process.communicate(timeout=3)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.communicate()
            raise CaptureError('浏览器采集超时', 'network') from None
        if process.returncode != 0:
            try:
                reason = json.loads(_stderr.strip()).get('reason', 'unknown')
            except (json.JSONDecodeError, AttributeError):
                reason = 'unknown'
            raise CaptureError('浏览器或榜单读取失败', reason if reason in FAILURES else 'unknown')
        try:
            observation = json.loads(stdout)
        except json.JSONDecodeError:
            raise CaptureError('浏览器未返回可验证的榜单') from None
        return extract(observation, process.returncode)
    finally:
        _clean_profile(temporary)


def main():
    parser = argparse.ArgumentParser(description='一次性验证 ADX 热力榜，Cookie 从标准输入读取。')
    parser.add_argument('--browser', type=Path)
    parser.add_argument('--output-dir', type=Path, default=Path('.data/adx-pilot'))
    parser.add_argument('--station-url')
    parser.add_argument('--service-token-file', type=Path)
    parser.add_argument('--resend', type=Path)
    args = parser.parse_args()
    if bool(args.station_url) != bool(args.service_token_file):
        parser.error('数据站地址和采集端令牌文件必须一起设置')
    if args.resend and not args.station_url:
        parser.error('重发需要数据站地址和采集端令牌文件')
    if not args.resend and (args.browser is None or not args.browser.is_file()):
        parser.error('浏览器路径无效')
    try:
        if args.resend:
            run_data = saved_run(args.resend, args.output_dir)
            duplicate = upload(run_data, args.station_url, args.service_token_file)
            print('数据站已确认接收' + ('（该记录之前已接收）' if duplicate else ''))
            return 0
        raw = read_secret()
        cookies = parse_cookies(raw)
        try:
            result = run(cookies, args.browser.resolve())
        except CaptureError as error:
            if args.station_url:
                path, failed = save_failure(error.reason, args.output_dir)
                try:
                    upload(failed, args.station_url, args.service_token_file)
                except (CaptureError, OSError):
                    print(f'失败状态尚未传到数据站，可重发：{path}', file=sys.stderr)
            raise
        save(result, args.output_dir)
        print(f"已保存 {result['boardDate']} 榜单，共 {result['coverage']['total']} 条：{args.output_dir / 'latest.json'}")
        if args.station_url:
            path, run_data = save_run(result, args.output_dir)
            try:
                duplicate = upload(run_data, args.station_url, args.service_token_file)
                print('数据站已确认接收' + ('（该记录之前已接收）' if duplicate else ''))
            except (CaptureError, OSError):
                print(f'榜单已保存在本机，数据站未确认接收；可重发：{path}', file=sys.stderr)
                return 1
    except (CaptureError, OSError, subprocess.SubprocessError) as error:
        # Do not print provider, subprocess or OS errors that might include credentials.
        message = str(error) if isinstance(error, CaptureError) else '本机执行失败'
        print(f'采集未完成：{message}；上次成功结果未被替换。', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
