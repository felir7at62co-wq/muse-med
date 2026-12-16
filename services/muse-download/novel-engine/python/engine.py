"""Only pre-cleared, whole, transferable offline editions. No source calls or account emulation."""
import hashlib
import json
import os
import re
import stat
import sys


def require(condition):
    if not condition:
        raise ValueError()


def sha(text):
    return hashlib.sha256(text.encode()).hexdigest()


def load(path):
    require(os.path.isabs(path))
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        st = os.fstat(stream.fileno())
        require(stat.S_ISREG(st.st_mode) and not st.st_mode & 0o022 and st.st_size <= 32 * 1024**2)
        raw = stream.read(32 * 1024**2 + 1)
        require(len(raw) == st.st_size)
        catalog = json.loads(raw)
    require(catalog['version'] == 1 and isinstance(catalog['editions'], list))
    records = {}
    for record in catalog['editions']:
        # Accept only the exact redistribution grant. No inference from free previews or title hits.
        require(set(record) == {'bookId','title','author','chapters','grant','evidence'})
        require(record['grant'] == 'perpetual-company-txt-redistribution-v1')
        require(isinstance(record['evidence'], str) and record['evidence'].strip())
        key = record['bookId']
        require(re.fullmatch('[0-9]{10,24}', key) and key not in records)
        require(all(isinstance(record[k], str) and record[k].strip() for k in ('title','author')))
        chapters = record['chapters']
        require(isinstance(chapters, list) and 0 < len(chapters) <= 20000)
        ids = set()
        for chapter in chapters:
            require(set(chapter) == {'itemId','title','body'})
            require(re.fullmatch('[0-9]{10,24}', chapter['itemId']) and chapter['itemId'] not in ids)
            ids.add(chapter['itemId'])
            require(isinstance(chapter['title'], str) and isinstance(chapter['body'], str)
                    and chapter['body'].strip() and '\n\n' not in chapter['body'])
        records[key] = record
    return records


def metadata(book):
    key = book['bookId']
    return dict(bookId=key, title=book['title'], author=book['author'], originalTitle=None,
                chapterCount=len(book['chapters']), url='https://fanqienovel.com/page/'+key)


def execute(records, request):
    action = request['operation']
    if action == 'search':
        query = request['query']
        hits = [metadata(r) for r in records.values() if query in r['title'] or query in r['author']]
        start = int(request['passback'])
        require(0 <= start <= len(hits))
        more = start+50 < len(hits)
        return dict(ok=True, complete=False, query=query, items=hits[start:start+50],
                    hasMore=more, nextPassback=str(start+50) if more else None)
    require(action in ('info','download') and len(request['bookIds']) == 1)
    book = records[request['bookIds'][0]]
    item = metadata(book)
    chapters = book['chapters']
    item['chapters'] = [dict(itemId=c['itemId'], title=c['title']) for c in chapters]
    item['complete'] = action == 'download'
    if item['complete']:
        for row, chapter in zip(item['chapters'], chapters):
            body = chapter['body']
            require(len(body.encode()) <= request['settings']['maxChapterBytes'])
            row.update(characters=len(body), sha256=sha(body))
        content = book['title']+'\n\n'+''.join(c['body']+'\n\n' for c in chapters)
        data = content.encode()
        require(len(data) <= request['settings']['maxBookBytes'])
        directory = os.path.realpath(request['staging'])
        require(os.path.commonpath([os.getcwd(), directory]) == os.getcwd())
        filename = book['bookId']+'.txt'
        with open(os.path.join(directory, filename), 'xb') as file:
            file.write(data)
        item.update(file=filename, bytes=len(data), sha256=sha(content),
                    downloadedChapters=len(chapters), scope='current-published-directory')
    return dict(ok=True, complete=item['complete'], items=[item])


if __name__ == '__main__':
    os.umask(0o077)
    try:
        approved = load(sys.argv[1])
        if sys.argv[2:] == ['--check']:
            sys.exit(0)
        require(len(sys.argv) == 2)
        print(json.dumps(execute(approved, json.load(sys.stdin)), ensure_ascii=False))
    except Exception:
        print(json.dumps(dict(ok=False, complete=False, code='authorization_required')))
        sys.exit(1)
