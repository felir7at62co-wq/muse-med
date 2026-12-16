"""Exercise both website parsers with invented, non-networked responses."""
import http.client
import json
import runpy
import ssl
import unittest
from email.message import Message
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

reader = runpy.run_path(str(Path(__file__).with_name('public_reader.py')))
FAN = '7560000000000000012'
CAT = '76543'
ROW = dict(free=True, itemId='765432109876', title='第一章', words=4)
TASK = dict(operation='chapter', row=ROW, chapter=1, title='小纸船', author='试写', timeout=1)


def response(body='', code=200, kind='text/html', **headers):
    content = body.encode() if isinstance(body, str) else body
    fields = Message()
    fields['Content-Type'] = kind
    for name, value in headers.items():
        fields[name] = value
    return SimpleNamespace(status=code, headers=fields, getheader=fields.get, read=lambda n: content[:n])


def fan_state(section, item):
    return '<script>window.__INITIAL_STATE__ = ' + json.dumps({section:item})[:-1] + ',"other":undefined};</script>'


def fan_item(**updates):
    return dict(dict(bookId=FAN, bookName=TASK['title'], title=ROW['title'], itemId=ROW['itemId'],
                     realChapterOrder='1', needPay='0', isChapterLock=False, isPaidStory=False,
                     isPaidPublication=False, chapterWordNumber='4'), **updates)


def fan_chapter(text='小船靠岸', **updates):
    updates.setdefault('content','<p>' + text + '</p>')
    return (fan_state('reader', {'chapterData':fan_item(**updates)}) +
            '<h1 class="muye-reader-title">第一章</h1><div class="muye-reader-content"><p>' +
            text + '</p></div>')


def cat_chapter(text='小船靠岸', **updates):
    info = dict(book_id=CAT, chapter_id=ROW['itemId'], title=ROW['title'], book_title=TASK['title'],
                author=TASK['author'], index=1, words=4, is_vip='0')
    reading = dict(currentBookId=CAT, currentChapterId=ROW['itemId'], showReaderLimit=False,
                   bookInfo=dict(title=TASK['title'], author=TASK['author'], chapterTitle=ROW['title']))
    selected = dict(chapterInfo=dict(info, **updates), bookSummary=info, showDom=True,
                    chapterData='<p>小船</p><p>靠岸</p>')
    state = dict(routePath='/shuku/' + CAT + '-' + ROW['itemId'] + '/', error=None,
                 state=dict(reader=reading, readerChapterInfo=selected))
    obj = json.dumps(state, separators=(',', ':')).replace('null', 'a').replace('"state":', 'state:')
    return ('<script>window.__NUXT__=(function(a){return ' + obj + '}(null));</script>'
            '<div class="chapter-detail-wrap"><h1 class="chapter-title">第一章</h1>'
            '<article class="chapter-detail-article"><p>' + text + '</p><p hidden>隐藏</p></article></div>')


class PublicReaderTest(unittest.TestCase):
    def call(self, source, reply, **edits):
        task = dict(dict(TASK, source=source, bookId=CAT if source == 'qimao' else FAN), **edits)
        with patch.object(ssl, 'create_default_context') as tls, patch.object(http.client, 'HTTPSConnection') as make:
            tls.return_value.cert_store_stats.return_value = {'x509_ca': 1}
            connection = make.return_value
            connection.getresponse.return_value = reply
            answer = reader['run'](task)
            if make.called:
                host = 'www.qimao.com' if source == 'qimao' else 'novel.snssdk.com' if task['operation']=='search' else 'fanqienovel.com'
                self.assertEqual(make.call_args.args[0],host)
                connection.request.assert_called_once()
                self.assertEqual(connection.request.call_args.args[0], 'GET')
                self.assertEqual(set(connection.request.call_args.kwargs['headers']), {'Accept', 'User-Agent'})
                self.requested = connection.request.call_args.args[1]
                connection.close.assert_called_once()
            self.connected = make.called
            return answer

    def test_startup_and_locked_selection_do_not_contact_the_source(self):
        self.assertTrue(self.call('fanqie', response(), operation='check')['ok'])
        self.assertFalse(self.connected)
        for change in ({'row':dict(ROW, free=False)}, {'bookId':'not-a-book'}, {'row':dict(ROW, itemId='?')}):
            self.assertFalse(self.call('qimao', response(), **change)['ok'])
            self.assertFalse(self.connected)

    def test_challenges_limits_and_redirects_stop_after_one_request(self):
        for code in (302, 401, 403, 451):
            self.assertEqual(self.call('qimao', response(code=code))['code'], 'platform_rejected')
        for code in (429, 503):
            self.assertEqual(self.call('fanqie', response(code=code, **{'Retry-After':'3600'})),
                             dict(ok=False, code='source_limited', error=dict(httpStatus=code, retryAfterMs=3600000)))
        self.assertEqual(self.call('fanqie', response(code=429, **{'Retry-After':'later'}))['error'], {'httpStatus':429})
        self.assertEqual(self.call('fanqie', response('<title>安全验证</title>'))['code'], 'platform_rejected')
        self.assertEqual(self.call('qimao', response('<h1>访问受限</h1>'), operation='directory')['code'], 'platform_rejected')

    def test_malformed_or_truncated_data_is_not_a_book(self):
        for reply in (response('x', **{'Content-Length':'2'}), response('x', **{'Content-Length':str(2**30)}),
                      response('x', kind='application/octet-stream'), response('x', **{'Content-Encoding':'gzip'})):
            self.assertEqual(self.call('fanqie', reply)['code'], 'invalid_response')
        self.assertEqual(self.call('fanqie', response(b'\xff'))['code'], 'incomplete_chapter')
        self.assertEqual(self.call('qimao', response(code=404))['code'], 'source_missing')

    def test_public_keyword_search_keeps_large_ids_and_ignores_recommendations(self):
        def records(source, payload, cursor):
            return self.call(source, response(json.dumps(payload),kind='application/json'),
                             operation='search', cursor=cursor, query='小船 & 树')
        item = dict(book_id=int(FAN), title='小船', author='试写', unused='private')
        data = dict(ret_data=[item], offset=10, has_more=True)
        value = records('fanqie',dict(code=0,data=data),0)
        self.assertEqual(value['items'],[dict(bookId=FAN, source='fanqie', title='小船', author='试写', chapterCount=None)])
        self.assertEqual(value['following'],10)
        self.assertIn('%26', self.requested)
        self.assertNotIn('private', str(value))
        self.assertEqual(records('fanqie',dict(code=0,data=data),10)['code'],'invalid_catalog')
        data = dict(page_data=dict(count='2',page='1',page_size='1'),search_list=[dict(item,book_id=CAT)],
                    do_you_like_list=[item],all_search_list=[item])
        value = records('qimao',dict(data=data),1)
        self.assertEqual(value['following'],2)
        self.assertEqual([i['bookId'] for i in value['items']],[CAT])
        self.assertEqual(records('qimao',dict(data=data),2)['code'],'invalid_catalog')
        data.update(page_data=dict(count='0',page='1',page_size='15'),search_list=[])
        self.assertEqual(records('qimao',dict(data=data),1),dict(ok=True, items=[], following=None))
        denied = records('qimao',dict(code='429',data=data),1)
        self.assertEqual(denied,dict(ok=False,code='source_limited',error={'httpStatus':200,'platformCode':429}))
        self.assertEqual(records('fanqie',dict(code='denied'),0),dict(ok=False,code='platform_rejected',error={'httpStatus':200}))
        self.assertEqual(self.call('qimao',response('<div>请先完成安全验证</div>'),operation='book')['code'],'platform_rejected')

    def test_fanqie_directory_keeps_lock_status_and_order(self):
        book = dict(bookId=FAN, bookName='undefined', author=TASK['author'], chapterTotal=1,
                    chapterListWithVolume=[[fan_item(needPay=1)]])
        lookup = lambda: self.call('fanqie', response(fan_state('page', book)), operation='book')
        meta = lookup()['book']
        self.assertEqual(meta['title'], 'undefined')
        self.assertFalse(meta['chapters'][0]['free'])
        book['chapterListWithVolume'][0][0]['realChapterOrder'] = 2
        self.assertEqual(lookup()['code'], 'invalid_catalog')

    def test_fanqie_requires_complete_plain_paragraphs(self):
        self.assertEqual(self.call('fanqie', response(fan_chapter()))['text'], '小船靠岸')
        for body, reason in ((fan_chapter('小船\ue000岸'), 'body_unreadable'),
                             (fan_chapter('付费后阅读'), 'authorization_required'),
                             (fan_chapter(isChapterLock=True), 'authorization_required'),
                             (fan_chapter('小船'), 'incomplete_chapter'),
                             (fan_chapter(bookId='2'), 'incomplete_chapter')):
            self.assertEqual(self.call('fanqie', response(body)), dict(ok=False, code=reason, error={'httpStatus':200}))

    def test_only_render_one_known_free_website_edition(self):
        face = reader['DISPLAY_FACE']
        css = '<style>@font-face {font-family:"' + face + '"}</style>'
        example = '\ue423\ue4eb\ue531\ue4c2'
        def styled(body, family=face):
            return '<div class="font-' + family + '">' + body + '</div>'
        def read(html):
            return self.call('fanqie', response(html))
        book = fan_chapter(example, chapterWordNumber=7)
        self.assertEqual(read(css + styled(book))['text'], '大天下人')
        for body in (styled(book), css + book, css + styled(book, 'different'),
                     css + styled(fan_chapter(example[:3] + '\ue000'))):
            self.assertEqual(read(body)['code'], 'body_unreadable')
        for flags in ({'isPreview':True}, {'needPay':'1'}, {'isChapterLock':True}, {'isLimited':True}):
            self.assertEqual(read(css + styled(fan_chapter(example, **flags)))['code'], 'authorization_required')
        for change in ({'content':'<p>另一段落</p>'}, {'chapterWordNumber':8}, {'chapterWordNumber':1}):
            self.assertEqual(read(css + styled(fan_chapter(example, **change)))['code'], 'incomplete_chapter')

    def test_nested_paragraphs_count_once_and_repeated_lines_stay(self):
        body = '<p>小船</p><p style="display:none">别的文字</p><p>小船</p>'
        value = self.call('fanqie', response(fan_chapter(body, content=body)))
        self.assertEqual(value['text'], '小船\n小船')
        self.assertEqual(self.call('fanqie', response(fan_chapter(body, chapterWordNumber=8)))['code'], 'incomplete_chapter')

    def test_qimao_validates_latest_link_author_and_chapter_count(self):
        body = ('<div class="book-information title"><span class="txt">小纸船</span></div>'
                '<b class="author-name">试写</b><b class="tab-inner">作品目录 1 章</b>'
                '<a class="update-chapter-title" href="/shuku/76543-123/">最新</a>')
        self.assertEqual(self.call('qimao', response(body), operation='book')['latestId'], '123')
        self.assertEqual(self.call('qimao', response(body), operation='book', bookId='7')['code'], 'invalid_catalog')
        row = dict(index='1', id='123', is_vip=0, words=4, title='第一章', update_time=1)

        def listing(value):
            reply = response(json.dumps(value), kind='application/json')
            return self.call('qimao', reply, operation='directory')
        self.assertEqual(listing({'code':429})['code'], 'source_limited')
        self.assertEqual(listing({'code':403})['code'], 'platform_rejected')
        self.assertTrue(listing({'code':0, 'data':{'chapters':[row]}})['chapters'][0]['free'])
        row['index'] = 0
        self.assertEqual(listing({'data':{'chapters':[row]}})['code'], 'invalid_catalog')

    def test_qimao_requires_matching_reader_identity_and_visible_text(self):
        self.assertEqual(self.call('qimao', response(cat_chapter()))['text'], '小船靠岸')
        for html in (cat_chapter('相同字数'), cat_chapter(chapter_id='2'), cat_chapter(author='另一人'),
                     cat_chapter().replace('}(null)', '}(unrecognized())')):
            self.assertEqual(self.call('qimao', response(html))['code'], 'incomplete_chapter')
        for change in ({'is_vip':'1'}, {'is_trial':True}, {'is_locked':1}):
            self.assertEqual(self.call('qimao', response(cat_chapter(**change)))['code'], 'authorization_required')


if __name__ == '__main__':
    unittest.main()
