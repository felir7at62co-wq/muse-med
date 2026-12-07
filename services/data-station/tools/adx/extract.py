"""Validate an ADX browser observation before retaining a ranking snapshot."""

import json
from datetime import datetime, timezone

BOARD_URL = 'https://adxray-app.dataeye.com/rank/playlet-popularity'


class CaptureError(ValueError):
    """A capture cannot safely replace the last complete ranking."""

    def __init__(self, message, reason='unknown'):
        super().__init__(message)
        self.reason = reason


def _integer(value):
    return isinstance(value, int) and not isinstance(value, bool)


def _entry(item):
    if not isinstance(item, dict):
        raise CaptureError('invalid entry')
    rank, identifier, title = item.get('ranking'), item.get('playletId'), item.get('playletName')
    if (not _integer(rank) or rank < 1
            or not ((_integer(identifier) and identifier > 0) or (isinstance(identifier, str) and identifier.isascii() and identifier.isdecimal()))
            or len(str(identifier)) > 40):
        raise CaptureError('invalid rank or source identifier')
    if not isinstance(title, str) or not title.strip() or len(title) > 500:
        raise CaptureError('invalid title')
    metrics = {}
    for key in ('consumeNum', 'totalConsumeNum'):
        value = item.get(key)
        if value is not None and (not isinstance(value, str) or len(value) > 100):
            raise CaptureError('invalid source metric')
        metrics[key] = value
    material_count = item.get('materialCount')
    if material_count is not None and (not _integer(material_count) or not 0 <= material_count <= 9_007_199_254_740_991):
        raise CaptureError('invalid material count')
    tags = item.get('playletTags')
    if tags is not None and (not isinstance(tags, list) or len(tags) > 100 or any(not isinstance(tag, str) or len(tag) > 200 for tag in tags)):
        raise CaptureError('invalid tags')
    return {'rank': rank, 'sourceId': str(identifier), 'title': title, 'sourceMetrics': metrics,
            'materialCount': material_count, 'tags': tags}


def extract(observation, process_exit, observed_at=None):
    """Return a complete snapshot, or fail without returning partial records."""
    if process_exit != 0 or not isinstance(observation, dict) or observation.get('cleanup') != 'closed':
        raise CaptureError('浏览器采集或清理未完成')
    responses = observation.get('responses')
    if not isinstance(responses, list) or not responses:
        raise CaptureError('没有收到榜单数据')
    pages, board_date, total, total_pages = {}, None, None, None
    for response in responses:
        try:
            if response['httpStatus'] != 200:
                raise CaptureError('榜单请求被拒绝')
            date, number = response['day'], response['pageId']
            body = json.loads(response['body'])
            if body.get('statusCode') != 200:
                raise CaptureError('榜单服务拒绝了本次读取')
            page = body['page']
            count, pages_count = page['totalRecords'], page['totalPage']
            if (not _integer(number) or number < 1 or not _integer(count) or not 1 <= count <= 1000
                    or not _integer(pages_count) or not 1 <= pages_count <= 20 or page['pageId'] != number):
                raise CaptureError('榜单分页无效')
            if datetime.strptime(date, '%Y-%m-%d').strftime('%Y-%m-%d') != date:
                raise CaptureError('榜单日期无效')
            if board_date is None:
                board_date, total, total_pages = date, count, pages_count
            if (date, count, pages_count) != (board_date, total, total_pages) or number in pages:
                raise CaptureError('榜单页面不一致')
            rows = body['content']
            if not isinstance(rows, list):
                raise CaptureError('榜单内容无效')
            pages[number] = [_entry(item) for item in rows]
        except CaptureError:
            raise
        except (KeyError, TypeError, ValueError) as error:
            raise CaptureError('榜单响应无效') from error
    if total_pages != len(pages) or set(pages) != set(range(1, total_pages + 1)):
        raise CaptureError('榜单未采集全部页面')
    entries = [entry for number in sorted(pages) for entry in pages[number]]
    ranks = [entry['rank'] for entry in entries]
    if len(entries) != total or set(ranks) != set(range(1, total + 1)):
        raise CaptureError('榜单总数或排名不一致')
    return {'schema': 1, 'source': 'ADX', 'board': '短剧热力榜', 'sourceUrl': BOARD_URL, 'boardDate': board_date,
            'observedAt': observed_at or datetime.now(timezone.utc).isoformat(),
            'coverage': {'total': total, 'pagesRead': total_pages, 'partial': False}, 'entries': entries}
