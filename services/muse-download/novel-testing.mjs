/** Offline socket fixture for both download domains; only invented books and dramas reach the real client validators. */
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {request} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {FanqieClient} from './novel-engine/src/client.js';
import {novelConfig} from './novel-config.mjs';
import {adaptNovelClient} from './novel-engine.mjs';
import {digest} from './novel-verify.mjs';
import {openNovels} from './novels.mjs';
import {createFiles} from './files.mjs';
import {createGate} from './gate.mjs';
import {assemble} from './service.mjs';
import {openLocalStorage} from './storage-local.mjs';
import {openStore} from './store.mjs';
import {fakeEngine} from './testing.mjs';

/** One invented free book; multiple books can use the same title to exercise explicit selection. */
export const NOVEL_FIXTURE = {bookId: '7000000000000000001', title: '离线虚构小说', author: '测试作者',
  chapters: [{itemId: '7100000000000000001', title: '第一章', body: '第一章\n这是专供离线验证的虚构正文。'},
    {itemId: '7100000000000000002', title: '第二章', body: '第二章\n人物走出房门，故事在这里结束。'}]};

/** The normal FanqieClient runs on a managed fake subprocess; hooks may inject malformed source results or cancellation. */
export function fakeNovelEngine({books = [NOVEL_FIXTURE], before = async () => null, config = {}} = {}) {
  const calls = {search: [], info: [], download: []};
  const subprocess = {async resolveExecutable(value) { return value; }, spawn(spec) {
    let output;
    const done = (async () => {
      const args = JSON.parse(spec.stdio.stdin.data), operation = args.operation;
      calls[operation].push(args);
      const injected = await before(operation, args, spec.signal, calls);
      spec.signal.throwIfAborted();
      if (injected) { output = JSON.stringify(injected); return {exitCode: injected.ok ? 0 : 1, signal: null}; }
      const publicBook = book => ({bookId: book.bookId, title: book.title, author: book.author, originalTitle: null,
        chapterCount: book.chapters.length, url: `https://fanqienovel.com/page/${book.bookId}`});
      let result;
      if (operation === 'search') {
        result = {ok: true, complete: false, query: args.query, hasMore: false, nextPassback: null,
          items: books.filter(book => book.title.includes(args.query) || book.author.includes(args.query)).map(publicBook)};
      } else {
        const book = books.find(value => value.bookId === args.bookIds[0]);
        if (!book) result = {ok: false, code: 'chapter_unavailable'};
        else if (operation === 'info') result = {ok: true, complete: false, items: [{...publicBook(book), complete: false,
          chapters: book.chapters.map(({itemId, title}) => ({itemId, title}))}]};
        else {
          const value = `${book.title}\n\n${book.chapters.map(chapter => chapter.body).join('\n\n')}\n\n`, file = `${book.bookId}.txt`;
          await writeFile(join(args.staging, file), value, {flag: 'wx', mode: 0o600});
          result = {ok: true, complete: true, items: [{...publicBook(book), complete: true, scope: 'current-published-directory', file,
            bytes: Buffer.byteLength(value), sha256: digest(value), downloadedChapters: book.chapters.length,
            chapters: book.chapters.map(chapter => ({itemId: chapter.itemId, title: chapter.title, characters: Array.from(chapter.body).length, sha256: digest(chapter.body)}))}]};
        }
      }
      output = JSON.stringify(result);
      return {exitCode: result.ok ? 0 : 1, signal: null};
    })();
    return {done, waitForExit: () => done.then(() => true), terminate() {},
      collected: {stdout: {readFrom: () => ({text: output, lossy: false, truncated: false})}}};
  }};
  const client = new FanqieClient({pythonExecutable: '/offline/python', ...config}, subprocess);
  return {...adaptNovelClient(client), calls};
}

/** POST to a private socket, returning both status and JSON; never contacts a source site. */
export function novelCall(socketPath, action, input) {
  return downloadCall(socketPath, `/v1/novels/${action}`, input);
}

/** Read status or call either domain through the same socket. */
export function downloadCall(socketPath, path, input) {
  return new Promise((resolve, reject) => {
    const text = input === undefined ? '' : JSON.stringify(input), outgoing = request({socketPath, method: input === undefined ? 'GET' : 'POST', path,
      headers: {'content-type': 'application/json', 'content-length': Buffer.byteLength(text)}}, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8'))}));
    });
    outgoing.on('error', reject); outgoing.end(text);
  });
}

/** Start the same service assembler on fake sources, with local signed files and a real Unix socket. */
export async function startNovelTestService({books, before, config: overrides = {}, now = Date.now, log = () => {}, listenFiles = true, socketPath} = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'mnov-')), workRoot = join(directory, 'work');
  await mkdir(workRoot);
  const config = {...novelConfig({MUSE_DL_NOVEL_ENGINE_DIR: '/offline/plugin', MUSE_DL_NOVEL_PYTHON: '/offline/python'}, directory), minFreeBytes: 0, ...overrides};
  const engine = fakeNovelEngine({books, before}), store = openStore(':memory:');
  const storage = await openLocalStorage({root: join(directory, 'objects'), secretPath: join(directory, 'secret'), publicBase: 'https://download.test', loopbackBase: 'http://127.0.0.1:1', now});
  const files = createFiles({storage, log}), port = listenFiles ? await files.listen(0) : null;
  const novels = await openNovels({engine, storage, config, now, log});
  const gate = createGate({maxActive: 1, perMinute: 600000, pauseMs: 1});
  const hongguo = await fakeEngine({dramas: [{seriesId: '7500000000000000001', title: '离线剧', episodes: 1}], workRoot, gate});
  const assembled = assemble({store, gate, engine: hongguo, storage, novels, log, jobs: {quality: 'auto', batchSize: 1, workRoot,
    retainMs: 86400000, dailyEpisodes: 0, maxEpisodes: 2, minFreeBytes: 0, linkTtlSec: 300, maxLinkTtlSec: 3600},
    titles: {cacheMs: 1000, missCacheMs: 1000, maxPages: 1}, now});
  const socket = socketPath ?? join(directory, 's'); await assembled.api.listen(socket);
  return {directory, config, engine, storage, novels, files, port, socket, hongguo, ...assembled,
    call: (action, input) => novelCall(socket, action, input),
    async wait(account, job_id) {
      for (let count = 0; count < 500; count++) {
        const value = novels.get({account, job_id});
        if (!['queued', 'running'].includes(value.state)) return value;
        await sleep(5);
      }
      throw Error('Offline novel job did not settle');
    },
    async close() {
      await assembled.api.close(); await assembled.jobs.close(); await novels.close(); await engine.dispose(); await files.close(); store.close();
      await rm(directory, {recursive: true, force: true});
    }};
}
