"""One bounded HTTPS read of a public book, directory or chapter. No redirects or persistent client state."""
import hashlib
import http.client
import json
import re
import runpy
import ssl
import sys
import time
from email.utils import parsedate_to_datetime
from functools import lru_cache
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlencode

HOSTS = {'fanqie': 'fanqienovel.com', 'qimao': 'www.qimao.com'}
SEARCH_HOSTS = {**HOSTS, 'fanqie':'novel.snssdk.com'}
MAX_RESPONSE = 16 * 1024 * 1024
RESTRICTED = re.compile(r'仅供试读|章节已锁定|本章为付费|需要购买|付费后阅读|请登录后阅读|登录后继续阅读|打开[A-Za-z]*[Aa][Pp][Pp]继续阅读|下载.{0,12}阅读全文')
DENIED = re.compile(r'验证码|安全验证|访问过于频繁|访问受限|Access Denied|Forbidden|人机验证|请求过于频繁', re.I)
INVALID_TEXT = re.compile(r'[\uE000-\uF8FF\uFFFD\U000F0000-\U000FFFFD\U00100000-\U0010FFFD\x00-\x08\x0b\x0c\x0e-\x1f]')

DISPLAY_FACE = 'DNMrHsV173Pd4pgy'
DISPLAY_SHA256 = '012289846df3dd7c4e8b70a70864957dc89bc33d9613da0d609553e9bf501892'
DISPLAY_CSS = re.compile(r"""font-family\s*:\s*['"]?""" + DISPLAY_FACE + r"""\b""")


@lru_cache(maxsize=1)
def display_characters():
    """Load the separate, version-specific display data distributed with display/LICENSE.txt."""
    raw = Path(__file__).with_name('display').joinpath('fanqie.json').read_text(encoding='utf-8')
    require(hashlib.sha256(raw.encode()).hexdigest() == DISPLAY_SHA256)
    record = json.loads(raw)
    require(record['family'] == DISPLAY_FACE)
    return {int(code, 16): char for code, char in record['characters'].items()}


def failure(code, status=None):
    error = {'httpStatus': status} if status is not None else {}
    return {'ok': False, 'code': code, 'error': error}


def rejection(status, retry=None):
    result = failure('source_limited' if status in (429, 503) else 'platform_rejected', status)
    if retry:
        try:
            seconds = int(retry) if retry.isdecimal() else int(parsedate_to_datetime(retry).timestamp() - time.time()) + 1
            if seconds > 0:
                result['error']['retryAfterMs'] = min(seconds, 315360000) * 1000
        except (ValueError, TypeError, OverflowError, OSError):
            # The service still enforces its own cooldown when the header is not a valid delay or date.
            pass
    return result


def require(condition):
    if not condition:
        raise ValueError('invalid public page')


def decimal(value):
    require(type(value) in (str, int) and re.fullmatch(r'[0-9]{1,12}', str(value)))
    return int(value)


def compact(value):
    return ''.join(value.split())


def url_path(task):
    source, operation = task['source'], task['operation']
    if operation == 'search':
        query, cursor = task['query'], task['cursor']
        require(isinstance(query, str) and 1 <= len(query.strip()) <= 256 and not re.search(r'[\x00-\x1f\x7f]', query))
        require(type(cursor) is int and 0 <= cursor <= 1000000)
        if source == 'fanqie':
            return '/api/novel/channel/homepage/search/search/v1/?' + urlencode(dict(q=query, offset=cursor, aid='1967'))
        require(cursor >= 1)
        return '/qimaoapi/api/search/result?' + urlencode(dict(keyword=query, page=cursor, page_size=15))
    book_id = task['bookId']
    require(re.fullmatch(r'[0-9]{10,24}' if source == 'fanqie' else r'[0-9]{1,24}(?:_0)?', book_id))
    if operation == 'book':
        return '/page/' + book_id if source == 'fanqie' else '/shuku/' + book_id + '/'
    if operation == 'directory' and source == 'qimao':
        return '/qimaoapi/api/book/chapter-list?book_id=' + book_id
    require(operation == 'chapter' and task['row']['free'] is True)
    item_id = task['row']['itemId']
    require(re.fullmatch(r'[0-9]{1,30}', item_id))
    return '/reader/' + item_id if source == 'fanqie' else '/shuku/' + book_id + '-' + item_id + '/'


def read(task, context):
    path = url_path(task)
    hosts = SEARCH_HOSTS if task['operation'] == 'search' else HOSTS
    connection = http.client.HTTPSConnection(hosts[task['source']], timeout=task['timeout'], context=context)
    try:
        connection.request('GET', path, headers={'User-Agent': 'Muse-Novel/1.0', 'Accept': 'text/html, application/json'})
        response = connection.getresponse()
        status = response.status
        if status != 200:
            retry = response.getheader('Retry-After')
            if status in (401, 403, 407, 412, 418, 423, 429, 444, 451) or 300 <= status < 400 or (status == 503 and retry):
                return rejection(status, retry)
            return failure('source_missing' if status in (404, 410) else 'network_error', status)
        expected = 'application/json' if task['operation'] in ('search','directory') else 'text/html'
        kind = response.headers.get_content_type()
        if kind not in (expected, 'text/html') or response.getheader('Content-Encoding', 'identity').lower() != 'identity':
            return failure('invalid_response', status)
        size = response.getheader('Content-Length')
        if size is not None and (not size.isdigit() or int(size) > MAX_RESPONSE):
            return failure('invalid_response', status)
        body = response.read(MAX_RESPONSE + 1)
        if len(body) > MAX_RESPONSE or (size is not None and int(size) != len(body)):
            return failure('invalid_response', status)
        try:
            text = body.decode('utf-8', errors='strict')
            if kind != expected:
                return failure('platform_rejected' if DENIED.search(text) else 'invalid_response', status)
            return parse_response(task, text)
        except (ValueError, TypeError, AttributeError, KeyError, IndexError, OverflowError, RecursionError):
            return failure('incomplete_chapter' if task['operation'] == 'chapter' else 'invalid_catalog', status)
    finally:
        connection.close()


class Page(HTMLParser):
    """Only visible text, links and the public metadata assignment; never evaluate scripts."""
    VOID = {'area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr'}

    def __init__(self, text):
        super().__init__(convert_charrefs=True)
        self.display_face = False
        self.stack = []
        self.nodes = []
        self.states = []
        self.nuxt = []
        self.feed(text)
        self.close()

    def handle_starttag(self, tag, attrs):
        if tag in self.VOID:
            return
        require(len(self.stack) < 120 and len(self.nodes) < 200000)
        attrs = dict(attrs)
        classes = (attrs.get('class') or '').split()
        if (tag in ('style', 'noscript', 'template', 'iframe') or 'hidden' in attrs or attrs.get('aria-hidden') == 'true'
                or re.search(r'(?:display\s*:\s*none|visibility\s*:\s*hidden)\b', attrs.get('style') or '', re.I)):
            classes += ['hidden']
        node = (tag, classes, attrs.get('href') or '', [], self.stack[-1] if self.stack else None)
        if self.stack and 'hidden' not in classes:
            self.stack[-1][3].append(node)
        self.stack.append(node)
        self.nodes.append(node)

    def handle_endtag(self, tag):
        for i in range(len(self.stack)-1, -1, -1):
            if self.stack[i][0] == tag:
                del self.stack[i:]
                break

    def handle_data(self, data):
        if self.stack and self.stack[-1][0] == 'style':
            if DISPLAY_CSS.search(data):
                self.display_face = True
            return
        if self.stack and self.stack[-1][0] == 'script':
            if 'window.__NUXT__' in data:
                self.nuxt.append(data)
            if 'window.__INITIAL_STATE__' in data:
                self.states.append(data)
            return
        if any('hidden' in node[1] for node in self.stack):
            return
        if self.stack:
            self.stack[-1][3].append(data)

    @staticmethod
    def parents(node):
        while node:
            yield node
            node = node[4]

    def select(self, tag=None, classes=(), inside=None):
        for node in self.nodes:
            if tag and node[0] != tag:
                continue
            parents = list(self.parents(node))
            if inside and not any(parent is inside for parent in parents):
                continue
            lineage = {item for parent in parents for item in parent[1]}
            if not lineage.intersection(('hidden','book-recommend')) and all(name in lineage for name in classes):
                yield node

    def text(self, node):
        def fragments(parent):
            for value in parent[3]:
                if isinstance(value, str):
                    yield value
                else:
                    yield from fragments(value)
        return ''.join(fragments(node)).strip()

    def paragraphs(self, article):
        # In a nested export, the same text can occur in both the outer and inner paragraph projections.
        nodes = list(self.select('p', inside=article))
        outer = {id(parent) for node in nodes for parent in self.parents(node[4]) if parent[0] == 'p'}
        lines = [self.text(node) for node in nodes if id(node) not in outer]
        return '\n'.join(line.strip() for part in lines for line in part.splitlines() if line.strip())

    def single(self, tag=None, classes=(), own=None, inside=None):
        matched = [node for node in self.select(tag, classes, inside) if not own or own in node[1]]
        require(len(matched) == 1)
        return self.text(matched[0])

    def initial(self):
        require(len(self.states) == 1)
        prefix = re.search(r'\bwindow\.__INITIAL_STATE__\s*=\s*', self.states[0])
        require(prefix)
        # The SSR serializer can emit bare undefined in value positions.
        tail = self.states[0][prefix.end():]
        normalized = re.sub(r'"(?:[^"\\]|\\.)*"|\bundefined\b',
                            lambda m: 'null' if m[0] == 'undefined' else m[0], tail)
        return json.JSONDecoder().raw_decode(normalized)[0]


def fanqie_book(page, book_id):
    book = page.initial()['page']
    require(book['bookId'] == book_id and 0 < decimal(book['chapterTotal']) <= 100000)
    chapters = []
    for volume in book['chapterListWithVolume']:
        for row in volume:
            require(decimal(row['realChapterOrder']) == len(chapters)+1)
            flags = [row[name] for name in ('isChapterLock', 'isPaidPublication', 'isPaidStory')]
            require(all(type(flag) is bool for flag in flags) and decimal(row['needPay']) in (0, 1))
            words = row.get('wordNumber')
            chapters.append(dict(itemId=row['itemId'], title=row['title'].strip(),
                                 free=not any(flags) and decimal(row['needPay']) == 0,
                                 words=decimal(words) if words is not None else None,
                                 updated=str(row['updateTime']) if row.get('updateTime') is not None else None))
    require(len(chapters) == decimal(book['chapterTotal']))
    return dict(ok=True, book=dict(source='fanqie', bookId=book_id, title=book['bookName'], author=book['author'],
                                   chapterCount=len(chapters), chapters=chapters))


def qimao_book(page, book_id):
    title = page.single(classes=('book-information', 'title'), own='txt')
    author = page.single(own='author-name')
    tabs = [page.text(node) for node in page.select(classes=('tab-inner',)) if 'tab-inner' in node[1]]
    count, = [decimal(found[1]) for text in tabs if (found := re.search(r'作品目录([0-9]+)章', compact(text)))]
    links = [node[2] for node in page.select('a', ('update-chapter-title',))]
    require(len(links) == 1 and count > 0)
    latest = re.fullmatch(r'(?:https://www\.qimao\.com)?/shuku/' + book_id + r'-([0-9]{1,30})/', links[0])
    require(latest and title and author)
    return dict(ok=True, latestId=latest[1], book=dict(source='qimao', bookId=book_id, title=title, author=author, chapterCount=count))


def platform_error(data):
    if str(data.get('code', 0)) == '0':
        return None
    raw = str(data['code'])
    result = failure('source_limited' if raw == '429' else 'platform_rejected', 200)
    if re.fullmatch(r'-?[0-9]{1,10}', raw):
        result['error']['platformCode'] = int(raw)
    return result


def title_search(task, payload):
    """Project only the selected platform's actual search rows, never recommendations or identity data."""
    source, cursor = task['source'], task['cursor']
    envelope = json.loads(payload)
    error = platform_error(envelope)
    if error:
        return error
    data = envelope['data']
    if source == 'fanqie':
        require(str(envelope['code']) == '0')
        rows = data['ret_data']
        require(data['has_more'] in (True, False, '0', '1'))
        following = decimal(data['offset']) if data['has_more'] in (True, '1') else None
    else:
        # Qimao's response can also contain entirely unrelated recommendations.
        paging, rows = data['page_data'], data['search_list']
        total, size = decimal(paging['count']), decimal(paging['page_size'])
        require(cursor == decimal(paging['page']) and 1 <= size <= 50 and len(rows) <= size)
        following = cursor + 1 if cursor * size < total else None
    require(isinstance(rows, list) and len(rows) <= 50)
    require(following is None or rows and cursor < following <= 1000000)
    items = []
    for row in rows:
        raw = row['book_id']
        require(type(raw) in (int, str))
        title, author = row['title'].strip(), row['author'].strip()
        require(title and author and '<' not in title and '<' not in author)
        items.append(dict(source=source, bookId=str(raw), title=title, author=author, chapterCount=None))
    return dict(ok=True, items=items, following=following)


def qimao_directory(body):
    data = json.loads(body)
    error = platform_error(data)
    if error:
        return error
    chapters = []
    for row in data['data']['chapters']:
        require(decimal(row['index']) == len(chapters) + 1 and decimal(row['is_vip']) in (0, 1))
        require(decimal(row['words']) > 0)
        chapters.append(dict(itemId=row['id'], title=row['title'].strip(), free=decimal(row['is_vip']) == 0,
                             words=decimal(row['words']), updated=str(row['update_time'])))
    return dict(ok=True, chapters=chapters)


class ReaderState:
    """Read the literal chapter object and scalar aliases. No JavaScript runtime or function calls."""
    WORD = re.compile(r'[A-Za-z_$][A-Za-z_$0-9]*')
    WRAPPER = re.compile(r'\s*window\.__NUXT__\s*=\s*\(function\(([\w$,]+)\)\{return (\{.+\})\}\((.*)\)\);?\s*', re.S)
    JSON = json.JSONDecoder()

    def __init__(self, page):
        require(len(page.nuxt) == 1 and len(page.nuxt[0]) <= 2097152)
        wrapper = self.WRAPPER.fullmatch(page.nuxt[0])
        require(wrapper)
        names = wrapper[1].split(',')
        require(len(names) <= 512 and len(set(names)) == len(names) and all(self.WORD.fullmatch(k) for k in names))
        self.aliases = {}
        self.remaining = 100000
        self.raw, self.pos = wrapper[3], 0
        for i, k in enumerate(names):
            if i:
                self.expect(',')
            value, self.pos = self.JSON.raw_decode(self.raw, self.pos)
            require(type(value) in (str, bool, int, float) or value is None)
            self.aliases[k] = value
        require(self.pos == len(self.raw))
        self.raw, self.pos = wrapper[2], 0
        self.root = self.value(0)
        require(self.pos == len(self.raw))

    def expect(self, symbol):
        require(self.raw[self.pos] == symbol)
        self.pos += 1

    def word(self):
        match = self.WORD.match(self.raw, self.pos)
        require(match)
        self.pos = match.end()
        return match[0]

    def value(self, depth):
        self.remaining -= 1
        require(depth <= 40 and self.remaining >= 0)
        char = self.raw[self.pos]
        if char in ('[', '{'):
            self.pos += 1
            obj = char == '{'
            end = '}' if obj else ']'
            target = {} if obj else []
            while self.raw[self.pos] != end:
                if target:
                    self.expect(',')
                if obj:
                    if self.raw[self.pos] == '"':
                        key, self.pos = self.JSON.raw_decode(self.raw, self.pos)
                    else:
                        key = self.word()
                    require(key not in target)
                    self.expect(':')
                    target[key] = self.value(depth + 1)
                else:
                    target.append(self.value(depth + 1))
            self.pos += 1
            return target
        if self.WORD.match(self.raw, self.pos):
            name = self.word()
            if name in self.aliases:
                return self.aliases[name]
            return {'null': None, 'true': True, 'false': False}[name]
        value, self.pos = self.JSON.raw_decode(self.raw, self.pos)
        return value


def qimao_identity(page, task):
    state = ReaderState(page).root
    row = task['row']
    reader = state['state']['reader']
    target = state['state']['readerChapterInfo']
    info, book = target['chapterInfo'], target['bookSummary']
    if reader['showReaderLimit'] is True or target['showDom'] is False:
        return None
    for record in (info, target, book):
        for name in ('is_vip', 'is_lock', 'is_locked', 'locked', 'is_preview', 'preview', 'need_pay', 'is_paid', 'is_trial'):
            if name in record and record[name] not in (0, '0', False):
                return None
    require(reader['showReaderLimit'] is False and target['showDom'] is True and decimal(info['is_vip']) == 0)
    require(state['error'] is None and state['routePath'] == url_path(task))
    require(reader['currentBookId'] == info['book_id'] == book['book_id'] == task['bookId'])
    require(reader['currentChapterId'] == info['chapter_id'] == row['itemId'])
    require(reader['bookInfo']['title'] == info['book_title'] == book['book_title'] == task['title'])
    require(reader['bookInfo']['author'] == info['author'] == book['author'] == task['author'])
    require(reader['bookInfo']['chapterTitle'] == info['title'] == row['title'])
    require(decimal(info['index']) == task['chapter'] and decimal(info['words']) == row['words'])
    content = Page('<article>' + target['chapterData'] + '</article>')
    return compact(content.paragraphs(next(content.select('article'))))


def fanqie_display(page, article, item, text):
    """Match the visible, unlocked website edition before rendering the declared public typeface."""
    embedded = Page('<article>' + item['content'] + '</article>')
    declared = embedded.paragraphs(next(embedded.select('article')))
    require(text and text == declared)
    length = len(compact(text))
    require(decimal(item['chapterWordNumber']) in (length, length + len(compact(item['title']))))
    if INVALID_TEXT.search(text) and page.display_face:
        families = [cls for parent in page.parents(article) for cls in parent[1] if cls.startswith('font-')]
        if families == ['font-' + DISPLAY_FACE]:
            return text.translate(display_characters())
    return text


def public_chapter(task, page):
    row, book_id = task['row'], task['bookId']
    if task['source'] == 'qimao':
        wrappers = [n for n in page.select() if 'chapter-detail-wrap' in n[1]]
        require(len(wrappers) == 1)
        wrapper = wrappers[0]
        heading = page.single(own='chapter-title', inside=wrapper)
        articles = [n for n in page.select(inside=wrapper) if 'chapter-detail-article' in n[1]]
        expected = qimao_identity(page, task)
        if expected is None:
            return failure('authorization_required', 200)
    else:
        state = page.initial()['reader']
        item = state['chapterData']
        require(item['bookId'] == book_id and item['itemId'] == row['itemId'])
        if (decimal(item['needPay']) or not all(item[k] is False for k in ('isChapterLock', 'isPaidStory', 'isPaidPublication'))
                or any(item.get(k, False) not in (False, '0') for k in ('isPreview', 'isTrial', 'isLocked', 'isVip', 'isTruncated', 'isLimited'))):
            return failure('authorization_required', 200)
        require(item['bookName'] == task['title'] and decimal(item['realChapterOrder']) == task['chapter'])
        require(decimal(item['chapterWordNumber']) > 0)
        require(compact(page.single(own='muye-reader-title')) == compact(item['title']))
        heading = item['title']
        articles = [n for n in page.select() if 'muye-reader-content' in n[1]]
    require(len(articles) == 1 and compact(heading) == compact(row['title']))
    article = articles[0]
    if RESTRICTED.search(page.text(article[4] or article)):
        return failure('authorization_required', 200)
    text = page.paragraphs(article)
    if task['source'] == 'qimao':
        require(compact(text) == expected and len(expected) >= row['words'])
    else:
        text = fanqie_display(page, article, item, text)
    if INVALID_TEXT.search(text):
        return failure('body_unreadable', 200)
    if RESTRICTED.search(text):
        return failure('authorization_required', 200)
    return dict(ok=True, itemId=row['itemId'], title=row['title'], bookId=book_id, text=text)


def parse_response(task, body):
    operation, source = task['operation'], task['source']
    if operation == 'search':
        return title_search(task, body)
    if operation == 'directory':
        return qimao_directory(body)
    page = Page(body)
    if (any(DENIED.search(page.text(n)) for tag in ('title', 'h1') for n in page.select(tag))
            or not (page.states or page.nuxt) and len(body) < 65536 and DENIED.search(body)):
        return failure('platform_rejected', 200)
    if operation == 'book':
        return (fanqie_book if source == 'fanqie' else qimao_book)(page, task['bookId'])
    return public_chapter(task, page)


def approved_edition(task):
    """Read only the operator-selected licensed edition. Never consult a website on miss or mismatch."""
    owner = runpy.run_path(str(Path(__file__).with_name('engine.py')))
    records = owner['load'](task['approvedCatalog'])

    def metadata(book):
        return dict(source='fanqie', bookId=book['bookId'], title=book['title'], author=book['author'],
                    chapterCount=len(book['chapters']), edition='approved')

    if task['operation'] == 'check':
        return dict(ok=True, approved=[metadata(book) for book in records.values()])
    require(task['source'] == 'fanqie')
    book = records[task['bookId']]
    if task['operation'] == 'book':
        rows = [dict(itemId=c['itemId'], title=c['title'], words=None, updated=None, free=True,
                     bodySha256=hashlib.sha256(c['body'].encode()).hexdigest()) for c in book['chapters']]
        return dict(ok=True, book=dict(metadata(book), chapters=rows))
    require(task['operation'] == 'chapter' and 1 <= task['chapter'] <= len(book['chapters']))
    chapter = book['chapters'][task['chapter']-1]
    require(book['title'] == task['title'] and book['author'] == task['author'])
    body, title = chapter['body'], chapter['title']
    if hashlib.sha256(body.encode()).hexdigest() != task['row']['bodySha256']:
        return failure('catalog_changed')
    if INVALID_TEXT.search(body):
        return failure('body_unreadable')
    text = body[len(title)+1:] if body.startswith(title+'\n') else body
    require(body != title)
    return dict(ok=True, itemId=chapter['itemId'], title=title, bookId=book['bookId'], text=text)


def run(task):
    try:
        if task['operation'] == 'check':
            display_characters()
        if task['operation'] == 'check' or not task.get('approvedCatalog'):
            context = ssl.create_default_context(cafile=task.get('caFile') or None)
            require(context.cert_store_stats()['x509_ca'] > 0)
        if task.get('approvedCatalog'):
            try:
                return approved_edition(task)
            except (OSError, ValueError, TypeError, AttributeError, KeyError, IndexError, OverflowError, RecursionError):
                return failure('authorization_required')
        if task['operation'] == 'check':
            return dict(ok=True)
        return read(task, context)
    except TimeoutError:
        return failure('timeout')
    except (OSError, http.client.HTTPException):
        return failure('network_error')
    except (ValueError, TypeError, AttributeError, KeyError, IndexError, OverflowError, RecursionError):
        return failure({'book':'invalid_catalog','directory':'invalid_catalog','chapter':'incomplete_chapter',
                        }.get(task.get('operation'), 'invalid_response'))


if __name__ == '__main__':
    print(json.dumps(run(json.load(sys.stdin)), ensure_ascii=False))
