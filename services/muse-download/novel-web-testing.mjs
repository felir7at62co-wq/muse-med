/** Local two-platform fixture. HTTP sources are replaced with invented book pages, never live credentials. */
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
import {createApi} from './api.mjs';
import {createFiles} from './files.mjs';
import {novelConfig} from './novel-config.mjs';
import {openOnlineReader} from './novel-online.mjs';
import {openNovels} from './novels.mjs';
import {openLocalStorage} from './storage-local.mjs';

export const DEMO = {bookId: '7555555555555555551', title: '纸桥', author: '测试笔名', chapterCount: 3};
export const INDEX = {
  version: 1, books: ['fanqie', 'qimao'].map(source => ({...DEMO, source})),
  hongguo: [
    {series_id_str: '9223372036854775818', related_novel_book_id: DEMO.bookId, novel: {book_id: DEMO.bookId, title: DEMO.title},
      verified: {source: 'fanqie', bookId: DEMO.bookId}},
    {series_id_str: '21', related_novel_book_id: DEMO.bookId},
    {series: {id: '24', title: '改编名', novel: {book_id: DEMO.bookId, title: DEMO.title}}, verified: {source:'qimao', bookId: DEMO.bookId}},
    {series_id_str: '22', related_novel_book_id: DEMO.bookId, novel: {book_id: '7555555555555555552', title: DEMO.title}},
  ],
};
const rows = () => [1, 2, 3].map(i => ({itemId: '90000000000'+i, title: '第'+i+'章', free: true, words: 4, updated: '105'}));

/** A new isolated service. Tests can alter the upstream answer before the service sees it.
 * @param {object} t Node test context for teardown.
 * @param {object} [settings] Optional fixture index, response callback, clock and limits.
 * @returns {Promise<object>} Local service, synthetic calls and polling helpers.
 */
export async function webFixture(t, {index = INDEX, respond, overrides = {}, now = Date.now} = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'nb-')), socket = join(directory, 'd.sock');
  const indexPath = index ? join(directory, 'books.json') : '';
  if (index) await writeFile(indexPath, JSON.stringify(index), {mode: 0o600});
  const config = {...novelConfig({MUSE_DL_NOVEL_MODE: 'web', MUSE_DL_NOVEL_PYTHON: '/unused', MUSE_DL_NOVEL_INDEX: indexPath,
    MUSE_DL_NOVEL_NETWORK: 'on'}, directory), intervalMs: 0, minFreeBytes: 0, ...overrides};
  const calls = [];
  async function transport(_config, request, signal) {
    const {operation, source, bookId, row} = request;
    if (operation === 'check') return {ok: true};
    calls.push(request);
    const chapters = rows();
    const answer = operation === 'search' ? {ok:true, items:[{...DEMO, source, chapterCount:null}], following:null}
      : operation === 'book' ? {ok: true, book: {...DEMO, source, bookId, ...source === 'fanqie' ? {chapters} : {}}, latestId: chapters.at(-1).itemId}
      : operation === 'directory' ? {ok: true, chapters}
        : {ok: true, bookId, itemId: row.itemId, title: row.title, text: '风停了。\n纸桥还在。'};
    return await respond?.(request, answer, signal, calls) ?? answer;
  }
  const engine = await openOnlineReader(config, {transport, now});
  const storage = await openLocalStorage({root: join(directory, 'objects'), secretPath: null, publicBase: 'https://example.invalid', now});
  const novels = await openNovels({config, storage, engine, now}), api = createApi({novels});
  const files = createFiles({storage, allow: key => novels.allowsFile(key)});
  const port = await files.listen(0);
  await api.listen(socket);
  t.after(async () => {
    await api.close(); await files.close(); await novels.close(); await engine.dispose();
    await rm(directory, {recursive: true, force: true});
  });
  return {directory, socket, config, engine, storage, novels, calls,
    async receive(item) {
      return fetch('http://127.0.0.1:' + port + new URL(item.url).pathname, {redirect: 'error'});
    },
    async terminal(account, job) {
      if (!job.job_id) return job;
      for (let i = 0; i < 300; i++) {
        const current = novels.get({account, job_id: job.job_id});
        if (!['running', 'queued'].includes(current.state)) return current;
        await wait(5);
      }
      throw Error('fixture task timed out');
    },
  };
}
