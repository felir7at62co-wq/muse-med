/** Website catalogs can expose fewer identifiers than the declared total. All requests here use local fixtures. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {pathToFileURL} from 'node:url';
import {officialPlayerClient} from './engine.mjs';
import {PLUGIN_DIR, startTestService} from './testing.mjs';

const plugin = name => import(pathToFileURL(join(PLUGIN_DIR, 'src', name)).href);
const {parsePlayer} = await plugin('parser.js');
const {HongguoDownloadClient} = await plugin('client.js');
const id = '7000000000000000010', account = {id: 'fixture-member'};
const ids = ['101', '102', '103'];
function html({number = 1, vids = ids, open = 3, total = 83, current = vids[number - 1], success = true} = {}) {
  const path = number === 1 ? 'player_(series_id)/page' : 'player_(series_id)/(vid)/page';
  return `window._ROUTER_DATA = ${JSON.stringify({loaderData: {[path]: {
    isSuccess: success, series_id: id, vid: current, protectedPlayback: true,
    seriesDetail: {series_id: id, series_name: '服务验收测试剧', episode_cnt: total, accessible_episode_cnt: open, vid_list: vids},
    publicVideoSeo: {available: true, seriesId: id, itemId: current, durationSeconds: 10},
  }}})};`;
}

test('the public player may report an exact open prefix only with service opt-in', () => {
  const first = html();
  assert.throws(() => parsePlayer(first, id, 1));
  const opt = {allowOpenPrefix: true};
  const result = parsePlayer(first, id, 1, opt);
  assert.deepEqual([result.info.episodeCount, result.info.accessibleEpisodeCount, result.vids, result.publicFallback.itemId], [83, 3, ids, '101']);
  assert.equal(parsePlayer(html({number: 2}), id, 2, opt).publicFallback.itemId, '102');
  assert.throws(() => parsePlayer(first, id, 4, opt));
  for (const invalid of [{open: 4}, {open: 2}, {open: 0}, {open: '3'}, {total: 2}, {total: Number.MAX_SAFE_INTEGER},
    {vids: ['101', '102', '101']}, {vids: ['101', null, '103']}, {vids: ['101', '', '103']}, {success: false}, {current: '104'}]) {
    assert.throws(() => parsePlayer(html(invalid), id, 1, {...opt, metadataOnly: true}));
  }
});

test('the real public adapter reads only open IDs and still refuses a media host outside the allowlist', async t => {
  const Client = officialPlayerClient(HongguoDownloadClient);
  const calls = [];
  const client = new Client({sourceMode: 'public', retries: 0}, {request: async (url, kind, signal, options = {}) => {
    assert.equal(kind, 'page');
    assert.equal(new URL(url).origin, 'https://hongguoduanju.com');
    const next = options.method === 'POST';
    const n = next ? JSON.parse(options.body).item_id : url.endsWith('/102') ? 2 : 1;
    calls.push(n);
    const b = Buffer.from(next ? JSON.stringify({base_resp: {StatusCode: 0}, item_id: n, main_url: 'https://example.org/not-allowed.mp4'}) : html({number: n}));
    return Object.assign(Readable.from([b]), {statusCode: 200, headers: {'content-length': String(b.length)}});
  }});
  t.after(() => client.dispose());
  const signal = new AbortController().signal;
  const result = await client.info({seriesIds: [id]}, signal);
  assert.deepEqual([result.items[0].episodeCount, result.items[0].accessibleEpisodeCount, result.items[0].completeCatalog], [83, 3, false]);
  const catalog = await client.catalog(id, 'public', signal);
  assert.equal(catalog.episodes.length, 3);
  await assert.rejects(client.mediaOptions(catalog, [catalog.episodes[1]], 'public', signal), {code: 'unsafe_url'});
  assert.deepEqual(calls, [1, 1, 2, '102']);
});

async function fixture(t, open) {
  const s = await startTestService({dramas: [{seriesId: id, title: '服务验收测试剧', episodes: 83, accessible: open}]});
  t.after(s.close);
  s.engine.sourceMode = 'public';
  return s;
}
async function run(s, episodes) {
  const start = await s.jobs.start({account, series_id: id, ...(episodes ? {episodes} : {})});
  assert.equal(start.ok, true);
  for (let i = 0; i < 800; i++) {
    const job = s.jobs.get(account.id, start.job_id);
    if (!['queued', 'running'].includes(job.state)) return job;
    await sleep(10);
  }
  assert.fail('job did not settle');
}

test('two selected open episodes followed by the entire series request only the three public items', async t => {
  const s = await fixture(t, 3);
  const pair = await run(s, [1, 2]);
  assert.deepEqual([pair.state, pair.done, pair.series.title, pair.series.episode_count], ['done', 2, '服务验收测试剧', 83]);
  const full = await run(s);
  assert.deepEqual([full.requested, full.state, full.code, full.reused, full.fetched, full.done, full.failed],
    [83, 'partial', 'public_preview_only', 2, 1, 3, []]);
  assert.match(full.reason, /4–83/u);
  const links = await s.jobs.links(account.id, full.job_id);
  assert.equal(links.missing, '4–83');
  assert.deepEqual(links.items.map(item => item.episode), [1, 2, 3]);
  assert.equal((await s.jobs.links('unrelated', full.job_id)).code, 'not_found');
  assert.equal((await run(s, [4, 80])).state, 'failed');
  assert.deepEqual(s.engine.calls.download.map(item => item.episodes), [[1], [2], [3]]);
});

test('an entirely open official catalog downloads past twenty without an artificial ceiling', async t => {
  const s = await fixture(t, 83);
  const full = await run(s);
  assert.deepEqual([full.done, full.state, full.requested, full.failed, s.engine.calls.download.length], [83, 'done', 83, [], 83]);
});

test('a missing or closed public count never starts the media transfer', async t => {
  for (const open of [undefined, 0, -1, 84]) {
    const s = await fixture(t, open);
    const job = await run(s, [1]);
    assert.deepEqual([job.state, job.code, s.engine.calls.download.length], ['failed', open === 0 ? 'public_preview_only' : 'invalid_catalog', 0]);
  }
});

test('a public player refusal, uncertain result or failed host validation never retries or submits the next item', async t => {
  for (const failure of [{code: 'platform_error', sourceStage: 'video_model'}, {code: 'http_error', httpStatus: 401},
    {code: 'http_error', httpStatus: 429}, {code: 'operation_failed'}, {code: 'unsafe_url'}, {code: 'empty_source_response'}, {code: 'network'}]) {
    const s = await fixture(t, 3);
    let attempts = 0;
    s.engine.download = async () => { attempts++; return {ok: false, message: '未取得媒体', ...failure}; };
    const job = await run(s);
    const rejected = ['platform_error', 'http_error'].includes(failure.code);
    assert.deepEqual([job.state, attempts, job.done], [rejected ? 'refused' : 'failed', 1, 0]);
    assert.equal(!!s.gate.status().closedUntil, rejected);
    if (!rejected) assert.deepEqual(job.failed.map(item => item.episode), [1]);
  }
});

test('an unexplained legacy failure does not repeat a batch', async t => {
  const s = await fixture(t, 3);
  s.engine.sourceMode = 'legacy';
  s.engine.failNext({ok: false, code: 'operation_failed', message: '读取未成功'});
  const job = await run(s, [1, 2]);
  assert.deepEqual([job.state, job.failed.map(item => item.episode), s.engine.calls.download.length], ['failed', [1, 2], 1]);
});
