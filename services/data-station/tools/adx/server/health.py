"""One-line health check of the ADX collector, for the daily report and for whoever watches the board.

`python3 health.py --output-dir /var/lib/muse-adx` prints one line and exits 0 when the board is fresh and the last run delivered it,
1 when something needs attention. It only reads the collector's `status.json`.
"""

import argparse
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

from status import read_status

SHANGHAI = timezone(timedelta(hours=8))
REASONS = {'login-expired': 'ADX 登录已过期，要管理员重新填 Cookie', 'network': '网络连接失败', 'vpn-down': 'ADX VPN 未连接',
           'vpn-auth': 'VPN 账号或配置未通过，要管理员检查', 'access-denied': 'ADX 拒绝访问', 'risk-control': 'ADX 要求检查账号安全，已暂停',
           'rate-limited': 'ADX 限制了访问频率，已暂停', 'site-changed': 'ADX 页面发生变化', 'incomplete': '榜单没有读取完整',
           'shrunk': '榜单条数明显偏少，数据站没有采用', 'unknown': '采集未完成'}
MAX_RUN_GAP = timedelta(hours=36)


def _time(value):
    try:
        parsed = datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return None
    return parsed if parsed.tzinfo else None


def check(directory, now, max_board_age_days=2):
    """Return (ok, problems, facts) from the collector's status."""
    status = read_status(directory)
    if status is None:
        return False, ['还没有采集记录（采集器没有运行过，或状态文件不可信）'], {}
    problems, facts = [], {}
    finished = _time(status.get('finishedAt'))
    if finished is None or now - finished > MAX_RUN_GAP:
        problems.append('采集已超过 36 小时没有运行')
    else:
        facts['lastRun'] = finished.astimezone(SHANGHAI).strftime('%m-%d %H:%M')
    outcome = status['outcome']
    if outcome != 'updated':
        problems.append({'failed': '最近一次采集失败', 'suspect': '最近一次采集疑似不全', 'paused': '采集已暂停'}[outcome]
                        + '：' + REASONS.get(status.get('reason') or 'unknown', '采集未完成'))
    board = status.get('lastBoard')
    if not isinstance(board, dict) or not isinstance(board.get('boardDate'), str):
        problems.append('还没有成功交付过榜单')
    else:
        try:
            day = datetime.strptime(board['boardDate'], '%Y-%m-%d').date()
        except ValueError:
            day = None
        if day is None:
            problems.append('榜单日期无法读取')
        else:
            age = (now.astimezone(SHANGHAI).date() - day).days
            facts.update(boardDate=board['boardDate'], total=board.get('total'), ageDays=age)
            if age > max_board_age_days:
                problems.append(f'榜单已有 {age} 天没有更新（榜单日期 {board["boardDate"]}）')
    if status.get('pending'):
        problems.append(f'有 {status["pending"]} 条采集记录还没有送到数据站')
    return not problems, problems, facts


def main(argv=None, now=None):
    parser = argparse.ArgumentParser(description='ADX 采集器健康检查，只读。')
    parser.add_argument('--output-dir', required=True, type=Path)
    parser.add_argument('--max-board-age-days', type=int, default=2)
    parser.add_argument('--json', action='store_true')
    args = parser.parse_args(argv)
    now = now or datetime.now(timezone.utc)
    ok, problems, facts = check(args.output_dir, now, args.max_board_age_days)
    if args.json:
        print(json.dumps({'ok': ok, 'problems': problems, **facts}, ensure_ascii=False))
    elif ok:
        print(f"[adx-health] 正常：榜单 {facts['boardDate']}（{facts['total']} 条），距今 {facts['ageDays']} 天；最近一次采集 {facts['lastRun']} 已更新")
    else:
        print('[adx-health] 需要处理：' + '；'.join(problems))
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
