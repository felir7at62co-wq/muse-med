/** Owner-local transport fixtures exercise full lists, atomic files and cleanup without live credentials. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, readFile, readdir, rm, mkdir, stat, symlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { Readable } from 'node:stream';
import { HongguoDownloadClient, checkFolderSeries, completedRanges, folderSeriesIds, resolveConfig } from '../src/client.js';
import { apply } from '../src/index.js';
import { SourceCatalog } from '../src/source.js';
import { checkedUrl, isPublicAddress } from '../src/network.js';
import { parsePlayer } from '../src/parser.js';
import { DownloadError } from '../src/errors.js';
import { createMediaLease, mediaCleanupError } from '../src/media-ownership.js';

const box = (type, bytes = Buffer.alloc(0)) => { const header = Buffer.alloc(8); header.writeUInt32BE(bytes.length + 8); header.write(type, 4); return Buffer.concat([header, bytes]); };
const mp4 = Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom')), box('moov', box('trak', box('mdia'))), box('mdat', Buffer.from('fixture payload'))]);
const sha256 = createHash('sha256').update(mp4).digest('hex');
const reply = (body, status = 200, headers = {}) => Object.assign(Readable.from([Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))]), { statusCode: status, headers });
const emptySignal = () => new AbortController().signal;
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

// The toy MP4 exercises real container validation; the codec seam supplies a controlled verdict.
const fixtureProcessMedia = async (_media, { inputPath }) => ({ processedPath: inputPath, durationSeconds: 10,
  fullDecodeChecked: true, validationLevel: 'ffprobe-full-decode-sha256' });

async function fixture(t, extra = {}) {
  const root = await mkdtemp(join(tmpdir(), 'muse-hongguo-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const legacy = join(root, 'legacy'); await mkdir(legacy);
  await writeFile(join(legacy, 'config.json'), JSON.stringify({ api_host: 'api.example.org', base_query: { app: 'test-device' }, session_headers: extra.sessionHeaders ?? { cookie: 'SESSION_PRIVATE' } }));
  await writeFile(join(legacy, 'devices.json'), JSON.stringify(extra.devices ?? [{ query: { device: 'PRIVATE_DEVICE' }, user_agent: 'fixture' }]));
  const batches = [], urls = [], signs = [], pages = [];
  let media = extra.media ?? mp4;
  const request = async (value, kind, signal, options = {}) => {
    signal.throwIfAborted();
    const url = new URL(value);
    // The public player page answers only the episode-openness read; it stays out of the source request log.
    if (url.pathname.startsWith('/player/')) { pages.push(value); return extra.playerPage ? reply(Buffer.from(extra.playerPage(url))) : reply(Buffer.from('<html></html>'), 404); }
    urls.push({ value, kind, options });
    if (kind === 'media') return typeof media === 'function' ? media(value, signal) : reply(media, 200, { 'content-length': String(media.length), 'content-type': 'video/mp4' });
    const body = options.body ? JSON.parse(options.body) : null;
    if (url.pathname.includes('multi_video_detail')) {
      const id = body.series_id;
      const count = extra.count ?? 7;
      return reply({ code: 0, data: { [id]: { video_data: { series_id: id, series_title: `标题${id}`, episode_cnt: extra.declaredCount ?? count,
        video_list: Array.from({ length: count }, (_, index) => ({ vid_index: String(index + 1), vid: `${id}v${index + 1}`, title: `集${index + 1}`,
          ...(extra.durations ? { duration: extra.durations[index] } : {}) })) } } } });
    }
    assert.equal(url.pathname, '/reading/bookapi/video_tab/multi_video_model/v1/');
    assert.equal(options.method, 'GET');
    assert.equal(body, null);
    const vids = url.searchParams.get('video_id').split(','); batches.push(vids);
    assert.ok(vids.length >= 1 && vids.length <= 5);
    return reply({ data: { video_model_data: Object.fromEntries(vids.map(vid => [vid, { video_model: JSON.stringify({ video_list: [{ main_url: Buffer.from(extra.mediaUrl?.(vid, batches.length) ?? `https://v1.qznovelvod.com/${vid}?token=MEDIA_SECRET`).toString('base64'), video_meta: { size: extra.expectedBytes ?? mp4.length }, encrypt_info: extra.encryptInfo }] }) }])) } });
  };
  const config = { mediaBatchSize: 5, mediaConnections: 4, legacyAppDir: legacy, signServer: 'http://127.0.0.1:8123', outputRoot: root, retries: 0, retryDelayMs: 0, mediaRequestIntervalMs: 0, ...extra.config };
  const sign = async (url, payload, token) => { signs.push({ url, payload, token }); return reply({ 'x-signed': 'SIGNED_PRIVATE' }); };
  const client = new HongguoDownloadClient(config, { request, sign, source: new SourceCatalog(resolveConfig(config), { request, sign }), processMedia: extra.processMedia ?? fixtureProcessMedia });
  t.after(() => client.dispose());
  return { root, legacy, config, client, request, sign, batches, urls, signs, pages, setMedia(value) { media = value; } };
}

/** Failed calls retain only validated MP4s and a resumable journal, never unfinished transfers or a success receipt. */
async function assertRetained(root, expectedCount) {
  const directories = (await readdir(root)).filter(name => name.startsWith('hongguo-'));
  assert.equal(directories.length, 1);
  const path = join(root, directories[0]);
  const state = JSON.parse(await readFile(join(path, 'resume-state.json'), 'utf8'));
  if (expectedCount !== undefined) assert.equal(state.completed.length, expectedCount);
  assert.doesNotMatch(JSON.stringify(state), /MEDIA_SECRET|SESSION_PRIVATE|SIGNED_PRIVATE|PRIVATE_DEVICE|SPADE_PRIVATE/);
  const files = await readdir(path, { recursive: true });
  assert.ok(!files.some(name => name.endsWith('.part') || name.endsWith('.lock')));
  assert.ok(!files.includes('download-manifest.json'));
  assert.equal(files.filter(name => name.endsWith('.mp4')).length, state.completed.length);
  for (const { episode } of state.completed) {
    assert.equal(createHash('sha256').update(await readFile(episode.path)).digest('hex'), episode.sha256);
  }
  return state;
}


test('batched video-tab requests accumulate and deduplicate every requested video id', async t => {
  const f = await fixture(t);
  const source = new SourceCatalog(f.client.config, { request: f.request, sign: f.sign });
  const vids = Array.from({ length: 12 }, (_, i) => `vid${i}`);
  const result = await source.videoUrls([...vids, ...vids.slice(0, 3)], emptySignal());
  assert.deepEqual([...result.keys()], vids);
  assert.deepEqual(f.batches, [vids.slice(0, 5), vids.slice(5, 10), vids.slice(10)]);
});

test('device requests remove case-insensitive session cookie and token headers before signing', async t => {
  const sessionHeaders = { cookie: 'SESSION_PRIVATE', Cookie: 'SESSION_UPPER_PRIVATE', 'x-tt-token': 'TOKEN_PRIVATE',
    'X-TT-Token': 'TOKEN_UPPER_PRIVATE', 'x-normal': 'preserved', 'user-agent': 'SESSION_UA' };
  const f = await fixture(t, { sessionHeaders });
  await f.client.info({ seriesIds: ['101'] });
  for (const headers of [f.signs[0].payload.headers, f.urls[0].options.headers]) {
    assert.equal(Object.keys(headers).some(key => ['cookie', 'x-tt-token'].includes(key.toLowerCase())), false);
    assert.equal(headers['x-normal'], 'preserved');
    assert.equal(headers['user-agent'], 'fixture');
  }
  assert.deepEqual(JSON.parse(await readFile(join(f.legacy, 'config.json'), 'utf8')).session_headers, sessionHeaders);
});

test('normal calls retain the randomly selected session device and keep source series titles', async t => {
  const devices = [0, 1, 2].map(index => ({ query: { device: `fixture-device-${index}` }, user_agent: `fixture-ua-${index}` }));
  const f = await fixture(t, { devices });
  const source = new SourceCatalog(f.client.config, { request: f.request, sign: f.sign, randomIndex: () => 1 });
  for (const id of ['101', '102']) assert.equal((await source.episodes(id, emptySignal())).title, `标题${id}`);
  assert.deepEqual(f.urls.map(item => new URL(item.value).searchParams.get('device')), ['fixture-device-1', 'fixture-device-1']);
  assert.deepEqual(f.signs.map(item => item.payload.headers['user-agent']), ['fixture-ua-1', 'fixture-ua-1']);
});

test('risk replies rotate the pinned device and retry while authorization and gone errors retain it', async t => {
  const devices = [0, 1, 2].map(index => ({ query: { device: `fixture-device-${index}` }, user_agent: `fixture-ua-${index}` }));
  const f = await fixture(t, { devices });
  for (const risk of [{ code: 100001, message: 'rate limit' }, { code: 7999, message: 'Please verify' }, { code: 0, BaseResp: { StatusMessage: 'Please verify' } }]) {
    const requested = [];
    const source = new SourceCatalog(resolveConfig({ ...f.config, retries: 1 }), { randomIndex: () => 2, sign: f.sign,
      request: async url => { requested.push(new URL(url).searchParams.get('device')); return reply(requested.length === 1 ? risk : { code: 0 }); } });
    assert.deepEqual(await source.api('/test', {}, emptySignal()), { code: 0 });
    assert.deepEqual(requested, ['fixture-device-2', 'fixture-device-0']);
  }
  for (const code of [101001, 401, 403, 1001, 8]) {
    const requested = [];
    const source = new SourceCatalog(resolveConfig({ ...f.config, retries: 2 }), { randomIndex: () => 1, sign: f.sign,
      request: async url => { requested.push(new URL(url).searchParams.get('device')); return reply({ code }); } });
    await assert.rejects(source.api('/test', {}, emptySignal()), error => error.code === 'platform_error');
    assert.deepEqual(requested, ['fixture-device-1']);
    assert.equal(source.deviceIndex, 1);
  }
});

test('persistent risk replies exhaust the configured retry budget without returning source messages', async t => {
  const devices = [0, 1].map(index => ({ query: { device: `fixture-device-${index}` }, user_agent: `fixture-ua-${index}` }));
  const f = await fixture(t, { devices });
  const requested = [];
  const source = new SourceCatalog(resolveConfig({ ...f.config, retries: 1 }), { randomIndex: () => 0, sign: f.sign,
    request: async url => { requested.push(new URL(url).searchParams.get('device')); return reply({ code: 100001, message: 'rate limit SOURCE_PRIVATE' }); } });
  await assert.rejects(source.api('/test', {}, emptySignal()), error => error.code === 'platform_error' && !error.message.includes('SOURCE_PRIVATE'));
  assert.deepEqual(requested, ['fixture-device-0', 'fixture-device-1']);
});

test('selected source quality retains private encryption data and ciphertext length', async t => {
  const f = await fixture(t);
  const tracks = {
    encrypted: [
      { main_url: 'https://v1.qznovelvod.com/plain-small', video_meta: { size: 100 } },
      { main_url: 'https://v1.qznovelvod.com/encrypted-best', video_meta: { size: 200 }, encrypt_info: { encrypt: true, spade_a: 'SPADE_PRIVATE' } },
    ],
    plain: [{ main_url: 'https://v1.qznovelvod.com/plain', video_meta: { size: 300 }, encrypt_info: { encrypt: false, spade_a: 'UNUSED_PRIVATE' } }],
  };
  const source = new SourceCatalog(f.client.config, { sign: f.sign, request: async (url) => reply({ data: { video_model_data: Object.fromEntries(new URL(url).searchParams.get('video_id').split(',').map(vid => [vid, { video_model: JSON.stringify({ video_list: tracks[vid] }) }])) } }) });
  const result = await source.videoUrls(['encrypted', 'plain'], emptySignal());
  assert.deepEqual(result.get('encrypted'), { url: 'https://v1.qznovelvod.com/encrypted-best', expectedBytes: 200, sha256: null, encryption: { spade: 'SPADE_PRIVATE' } });
  assert.deepEqual(result.get('plain'), { url: 'https://v1.qznovelvod.com/plain', expectedBytes: 300, sha256: null, encryption: null });
});

test('encrypted tracks require bounded nonempty private decryption information', async t => {
  const f = await fixture(t);
  for (const spade_a of [undefined, null, 42, '', ' ', 'x'.repeat(16 * 1024 + 1), '界'.repeat(6000)]) {
    const source = new SourceCatalog(f.client.config, { sign: f.sign, request: async () => reply({ data: { video_model_data: { vid: { video_model: JSON.stringify({
      video_list: [{ main_url: 'https://v1.qznovelvod.com/video?token=URL_PRIVATE', video_meta: { size: 200 }, encrypt_info: { encrypt: true, spade_a } }],
    }) } } } }) });
    await assert.rejects(source.videoUrls(['vid'], emptySignal()), error => error.code === 'encrypted_media'
      && error.message === '原源加密媒体缺少有效的本地解密信息');
  }
});

test('two series with seven episodes each publish all files with correct final paths and hashes', async t => {
  const f = await fixture(t);
  const result = await f.client.download({ seriesIds: ['101', '102'] });
  assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.complete, true);
  assert.deepEqual(result.items.map(item => item.downloadedEpisodeCount), [7, 7]);
  assert.deepEqual(f.batches.flat(), ['101', '102'].flatMap(id => Array.from({ length: 7 }, (_, i) => `${id}v${i + 1}`)));
  assert.deepEqual(f.batches.map(batch => batch.length), [5, 2, 5, 2]);
  for (const item of result.items) {
    assert.deepEqual(item.episodes.map(episode => episode.index), [1, 2, 3, 4, 5, 6, 7]);
    for (const episode of item.episodes) { assert.equal(episode.sha256, sha256); assert.deepEqual(await readFile(episode.path), mp4); }
  }
  assert.equal(result.fullDecodeChecked, true);
  const stored = await readFile(join(result.path, 'download-manifest.json'), 'utf8');
  assert.equal(JSON.parse(stored).path, result.path);
  assert.doesNotMatch(stored, /MEDIA_SECRET|SESSION_PRIVATE|SIGNED_PRIVATE|PRIVATE_DEVICE/);
  assert.equal((await readdir(join(f.root, 'downloads'))).length, 1);
});

test('CDN legacy transient failures refresh only the failed video before publishing a complete series', async t => {
  for (const failure of ['403', 'unsafe_redirect', 'network', 'incomplete_media']) {
    const f = await fixture(t, { count: 3, config: { retries: 1, concurrency: 1 },
      mediaUrl: (vid, version) => `https://v1.qznovelvod.com/${vid}?model_version=${version}` });
    const attempts = new Map();
    f.setMedia(value => {
      const url = new URL(value), count = (attempts.get(url.pathname) ?? 0) + 1;
      attempts.set(url.pathname, count);
      if (url.pathname === '/101v2' && count === 1) {
        if (failure === '403') return reply(Buffer.alloc(0), 403);
        if (failure === 'incomplete_media') return reply(mp4.subarray(0, 12), 200, { 'content-length': String(mp4.length) });
        throw new DownloadError(failure, 'Synthetic transient media failure');
      }
      return reply(mp4, 200, { 'content-length': String(mp4.length) });
    });
    const result = await f.client.download({ seriesIds: ['101'] });
    assert.equal(result.ok, true, `${failure}: ${JSON.stringify(result)}`);
    assert.equal(result.complete, true);
    assert.deepEqual(f.batches, [['101v1', '101v2', '101v3'], ['101v2']]);
    assert.deepEqual([...attempts.values()], [1, 2, 1]);
    assert.deepEqual(f.urls.filter(item => item.kind === 'media' && new URL(item.value).pathname === '/101v2')
      .map(item => new URL(item.value).searchParams.get('model_version')), ['1', '2']);
    for (const episode of result.items[0].episodes) {
      assert.equal(episode.sha256, sha256);
      assert.deepEqual(await readFile(episode.path), mp4);
    }
    assert.equal((await readdir(join(f.root, 'downloads'))).length, 1);
  }
});

test('CDN legacy refresh exhaustion respects the retry budget and retains verified earlier files', async t => {
  for (const failure of ['403', 'unsafe_redirect', 'network', 'incomplete_media']) {
    const f = await fixture(t, { count: 2, config: { retries: 2, concurrency: 1 },
      mediaUrl: (vid, version) => `https://v1.qznovelvod.com/${vid}?model_version=${version}` });
    let attempts = 0;
    f.setMedia(value => {
      if (new URL(value).pathname === '/101v1') return reply(mp4, 200, { 'content-length': String(mp4.length) });
      attempts++;
      if (failure === '403') return reply(Buffer.alloc(0), 403);
      if (failure === 'incomplete_media') return reply(mp4.subarray(0, 12), 200, { 'content-length': String(mp4.length) });
      throw new DownloadError(failure, 'Synthetic transient media failure');
    });
    const result = await f.client.download({ seriesIds: ['101'] });
    assert.equal(result.ok, false);
    assert.equal(result.complete, false);
    assert.equal(result.code, failure === '403' ? 'http_error' : failure);
    assert.equal(attempts, 3);
    assert.deepEqual(f.batches, [['101v1', '101v2'], ['101v2'], ['101v2']]);
    await assertRetained(join(f.root, 'downloads'));
  }
});

test('CDN nonlegacy HTTP 403 does not retry or call the original source', async t => {
  for (const sourceMode of ['manifest', 'public']) {
    const f = await fixture(t, { count: 1 });
    const catalogPath = join(f.root, 'retry-catalog.json');
    await writeFile(catalogPath, JSON.stringify({ series: [{ series_id: '101', title: 'Synthetic series', episodes: [
      { index: 1, url: 'https://v1.qznovelvod.com/101v1', sha256 },
    ] }] }));
    const player = { loaderData: { 'player_(series_id)/page': { isSuccess: true, series_id: '101', vid: 'v1', seriesDetail: {
      series_id: '101', series_name: 'Synthetic series', episode_cnt: 1, accessible_episode_cnt: 1, vid_list: ['v1'],
    }, video_player_info: { main_url: 'https://v1-hgweb.qznovelvod.com/1', duration: 10 } } } };
    let mediaRequests = 0, sourceRequests = 0;
    const client = new HongguoDownloadClient({ sourceMode, catalogPath, outputRoot: f.root, retries: 2, retryDelayMs: 0 }, {
      source: {
        episodes() { sourceRequests++; throw new Error('Unexpected original catalog call'); },
        videoUrls() { sourceRequests++; throw new Error('Unexpected original media refresh'); },
      },
      request: async (_url, kind) => {
        if (kind === 'page') return reply(Buffer.from(`window._ROUTER_DATA = ${JSON.stringify(player)};`));
        mediaRequests++; return reply(Buffer.alloc(0), 403);
      }, processMedia: fixtureProcessMedia,
    });
    t.after(() => client.dispose());
    const result = await client.download({ seriesIds: ['101'] });
    assert.equal(result.ok, false); assert.equal(result.code, 'http_error');
    assert.equal(mediaRequests, 1); assert.equal(sourceRequests, 0);
    await assertRetained(join(f.root, 'downloads'));
  }
});

test('CDN authorization, decode, unsafe URL and unknown failures never refresh the source', async t => {
  for (const failure of ['401', 'decode_failed', 'unsafe_url', 'unexpected_failure']) {
    const f = await fixture(t, { count: 1, config: { retries: 2 }, processMedia: failure === 'decode_failed'
      ? async () => { throw new DownloadError('decode_failed', 'Synthetic decode failure'); } : fixtureProcessMedia });
    f.setMedia(() => {
      if (failure === '401') return reply(Buffer.alloc(0), 401);
      if (failure === 'unsafe_url' || failure === 'unexpected_failure') throw new DownloadError(failure, 'Synthetic permanent media failure');
      return reply(mp4, 200, { 'content-length': String(mp4.length) });
    });
    const result = await f.client.download({ seriesIds: ['101'] });
    assert.equal(result.ok, false);
    assert.equal(result.code, failure === '401' ? 'http_error' : failure);
    assert.deepEqual(f.batches, [['101v1']]);
    assert.equal(f.urls.filter(item => item.kind === 'media').length, 1);
    await assertRetained(join(f.root, 'downloads'));
  }
});

test('CDN legacy media uses configured user agent without session headers or signer fields', async t => {
  const sessionHeaders = { Referer: 'https://session.example/PRIVATE_REFERER', Cookie: 'SESSION_PRIVATE',
    'X-TT-Token': 'TOKEN_PRIVATE', 'user-agent': 'SESSION_UA_PRIVATE', 'x-custom': 'CUSTOM_PRIVATE' };
  const f = await fixture(t, { count: 1, sessionHeaders, config: { mediaUserAgent: 'Synthetic Android media UA' } });
  const result = await f.client.download({ seriesIds: ['101'] });
  assert.equal(result.ok, true);
  assert.equal(f.signs[0].payload.headers.Referer, sessionHeaders.Referer);
  const media = f.urls.find(item => item.kind === 'media');
  assert.deepEqual(media.options.headers, { 'user-agent': 'Synthetic Android media UA' });
  assert.doesNotMatch(JSON.stringify(media.options.headers), /PRIVATE|SIGNED_PRIVATE|SESSION_UA/);
});

test('CDN public media retains the official referer alongside the configured user agent', async t => {
  const f = await fixture(t, { count: 1 });
  const player = { loaderData: { 'player_(series_id)/page': { isSuccess: true, series_id: '101', vid: 'v1', seriesDetail: {
    series_id: '101', series_name: 'Synthetic series', episode_cnt: 1, accessible_episode_cnt: 1, vid_list: ['v1'],
  }, video_player_info: { main_url: 'https://v1-hgweb.qznovelvod.com/1', duration: 10 } } } };
  const mediaHeaders = [];
  const client = new HongguoDownloadClient({ sourceMode: 'public', outputRoot: f.root, retries: 2, retryDelayMs: 0,
    mediaUserAgent: 'Synthetic public media UA' }, { request: async (_url, kind, _signal, options) => {
    if (kind === 'page') return reply(Buffer.from(`window._ROUTER_DATA = ${JSON.stringify(player)};`));
    mediaHeaders.push(options.headers); return reply(mp4, 200, { 'content-length': String(mp4.length) });
  }, processMedia: fixtureProcessMedia });
  t.after(() => client.dispose());
  const result = await client.download({ seriesIds: ['101'] });
  assert.equal(result.ok, true); assert.equal(result.complete, true);
  assert.deepEqual(mediaHeaders, [{ 'user-agent': 'Synthetic public media UA', referer: 'https://hongguoduanju.com/' }]);
});

test('encrypted multi-series files preserve source hashes and publish only processed MP4 hashes', async t => {
  const ciphertext = Buffer.from('fixture encrypted source bytes');
  const sourceSha256 = createHash('sha256').update(ciphertext).digest('hex');
  let processed = 0;
  const f = await fixture(t, { count: 2, media: ciphertext, expectedBytes: ciphertext.length,
    encryptInfo: { encrypt: true, spade_a: 'SPADE_PRIVATE' },
    processMedia: async (media, { inputPath, outputPath }) => {
      assert.deepEqual(await readFile(inputPath), ciphertext);
      assert.deepEqual(media.encryption, { spade: 'SPADE_PRIVATE' });
      assert.equal(media.expectedBytes, ciphertext.length);
      await writeFile(outputPath, mp4, { flag: 'wx' });
      processed++;
      return { processedPath: outputPath, durationSeconds: 10, fullDecodeChecked: true, validationLevel: 'ffprobe-full-decode-sha256' };
    } });
  const result = await f.client.download({ seriesIds: ['101', '102'] });
  assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.complete, true); assert.equal(processed, 4);
  for (const item of result.items) {
    for (const episode of item.episodes) {
      assert.equal(episode.sha256, sha256); assert.equal(episode.bytes, mp4.length);
      assert.equal(episode.sourceSha256, sourceSha256); assert.equal(episode.sourceBytes, ciphertext.length);
      assert.equal(episode.encryptedSource, true); assert.equal(episode.fullDecodeChecked, true);
      assert.deepEqual(await readFile(episode.path), mp4);
    }
  }
  const stored = await readFile(join(result.path, 'download-manifest.json'), 'utf8');
  assert.doesNotMatch(JSON.stringify(result) + stored, /SPADE_PRIVATE|MEDIA_SECRET|SIGNED_PRIVATE|PRIVATE_DEVICE/);
});

test('encrypted source length failures stop before processing or publishing files', async t => {
  const ciphertext = Buffer.from('ciphertext'); let processed = false;
  const f = await fixture(t, { count: 1, media: ciphertext, expectedBytes: ciphertext.length + 1,
    encryptInfo: { encrypt: true, spade_a: 'SPADE_PRIVATE' }, processMedia: async () => { processed = true; throw new Error('Unexpected processing'); } });
  const result = await f.client.download({ seriesIds: ['101'] });
  assert.equal(result.code, 'incomplete_media'); assert.equal(processed, false);
  await assertRetained(join(f.root, 'downloads'));
});

test('a processing failure retains verified earlier series and removes partial decoded output', async t => {
  const ciphertext = Buffer.from('ciphertext'); let processed = 0;
  const f = await fixture(t, { count: 1, media: ciphertext, expectedBytes: ciphertext.length,
    encryptInfo: { encrypt: true, spade_a: 'SPADE_PRIVATE' },
    processMedia: async (_media, { outputPath }) => {
      await writeFile(outputPath, mp4, { flag: 'wx' });
      if (++processed === 2) throw new Error('PROCESSOR_PRIVATE');
      return { processedPath: outputPath, durationSeconds: 10, fullDecodeChecked: true, validationLevel: 'ffprobe-full-decode-sha256' };
    } });
  const result = await f.client.download({ seriesIds: ['101', '102'] });
  assert.equal(result.ok, false); assert.equal(result.code, 'operation_failed'); assert.equal(processed, 2);
  assert.doesNotMatch(JSON.stringify(result), /SPADE_PRIVATE|PROCESSOR_PRIVATE/);
  await assertRetained(join(f.root, 'downloads'));
});

test('processor verdicts require complete decoding and valid processed MP4 containers', async t => {
  for (const invalid of ['verdict', 'container']) {
    const ciphertext = Buffer.from('ciphertext');
    const f = await fixture(t, { count: 1, media: ciphertext, expectedBytes: ciphertext.length,
      encryptInfo: { encrypt: true, spade_a: 'SPADE_PRIVATE' },
      processMedia: async (_media, { outputPath }) => {
        await writeFile(outputPath, invalid === 'container' ? Buffer.from('not an MP4') : mp4, { flag: 'wx' });
        return { processedPath: outputPath, durationSeconds: 10, fullDecodeChecked: invalid !== 'verdict', validationLevel: 'ffprobe-full-decode-sha256' };
      } });
    assert.equal((await f.client.download({ seriesIds: ['101'] })).code, 'invalid_media');
    await assertRetained(join(f.root, 'downloads'));
  }
});

test('cancellation and disposal await processing termination and remove decoded staging files', async t => {
  for (const mode of ['cancel', 'dispose']) {
    const ciphertext = Buffer.from('ciphertext'), started = deferred(), controller = new AbortController(); let settled = false;
    const f = await fixture(t, { count: 1, media: ciphertext, expectedBytes: ciphertext.length,
      encryptInfo: { encrypt: true, spade_a: 'SPADE_PRIVATE' },
      processMedia: async (_media, { outputPath, signal }) => {
        try {
          await writeFile(outputPath, mp4, { flag: 'wx' }); started.resolve();
          await new Promise(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', resolve, { once: true }); });
          signal.throwIfAborted(); throw new Error('Unexpected processor completion');
        } finally { settled = true; }
      } });
    const work = f.client.download({ seriesIds: ['101'] }, controller.signal);
    await started.promise;
    if (mode === 'dispose') { await f.client.dispose(); assert.equal(settled, true); }
    else controller.abort();
    const result = await work;
    assert.equal(result.code, 'cancelled'); assert.equal(settled, true);
    await assertRetained(join(f.root, 'downloads'));
  }
});

test('a declared full-series count mismatch refuses all downloads', async t => {
  const f = await fixture(t, { declaredCount: 8 });
  const result = await f.client.download({ seriesIds: ['101'] });
  assert.equal(result.code, 'incomplete_catalog'); assert.equal(result.complete, false);
  assert.equal(f.urls.filter(item => item.kind === 'media').length, 0);
});

test('a missing declared total cannot be presented as a verified full catalog', async t => {
  const f = await fixture(t, { declaredCount: 'unknown' });
  const result = await f.client.info({ seriesIds: ['101'] });
  assert.equal(result.code, 'unverified_episode_count'); assert.equal(result.ok, false);
});

test('default original-source downloads include every episode of two 209-episode series', async t => {
  const f = await fixture(t, { count: 209 });
  const result = await f.client.download({ seriesIds: ['101', '102'] });
  assert.equal(result.ok, true);
  assert.equal(result.complete, true);
  assert.deepEqual(result.items.map(item => [item.episodeCount, item.downloadedEpisodeCount]), [[209, 209], [209, 209]]);
  assert.equal(f.urls.filter(item => item.kind === 'media').length, 418);
});

test('the full catalog and requested last episode follow real counts beyond former caps', async t => {
  const f = await fixture(t, { count: 10001 });
  const info = await f.client.info({ seriesIds: ['101'] });
  assert.equal(info.ok, true);
  assert.equal(info.items[0].episodeCount, 10001);
  assert.equal(info.items[0].completeCatalog, true);
  const result = await f.client.download({ seriesIds: ['101'], episodes: [10001] });
  assert.equal(result.ok, true);
  assert.equal(result.complete, false);
  assert.equal(result.items[0].episodes[0].index, 10001);
  assert.equal(f.urls.filter(item => item.kind === 'media').length, 1);
  assert.throws(() => resolveConfig({ maxEpisodes: 200 }), /未知红果插件配置字段/);
});

test('an invalid episode retains earlier validated episodes without publishing success', async t => {
  const f = await fixture(t);
  f.setMedia(value => value.includes('102v1') ? reply(Buffer.from('<html>PRIVATE_TOKEN</html>'), 200, { 'content-type': 'text/html' })
    : reply(mp4, 200, { 'content-length': String(mp4.length) }));
  const result = await f.client.download({ seriesIds: ['101', '102'] });
  assert.equal(result.ok, false); assert.equal(result.code, 'invalid_media');
  await assertRetained(join(f.root, 'downloads'));
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_TOKEN|MEDIA_SECRET/);
});

test('partial explicit episode selection never reports full-series completion', async t => {
  const f = await fixture(t);
  const result = await f.client.download({ seriesIds: ['101'], episodes: [7, 1] });
  assert.equal(result.ok, true); assert.equal(result.complete, false);
  assert.deepEqual(result.items[0].episodes.map(episode => episode.index), [1, 7]);
});

test('caller cancellation waits for stream release and preserves only its recovery journal', async t => {
  const f = await fixture(t, { count: 1 });
  const started = deferred(), controller = new AbortController();
  f.setMedia((_url, signal) => {
    const stream = Readable.from((async function* () {
      yield mp4.subarray(0, 12); started.resolve();
      await new Promise(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', resolve, { once: true }); });
      signal.throwIfAborted();
    })());
    return Object.assign(stream, { statusCode: 200, headers: { 'content-length': String(mp4.length) } });
  });
  const work = f.client.download({ seriesIds: ['101'] }, controller.signal);
  await started.promise; controller.abort();
  const result = await work;
  assert.equal(result.code, 'cancelled'); await assertRetained(join(f.root, 'downloads'));
});

test('dispose aborts active downloads and waits for their cleanup', async t => {
  const f = await fixture(t, { count: 1 });
  const started = deferred();
  f.setMedia((_url, signal) => Object.assign(Readable.from((async function* () {
    yield mp4.subarray(0, 12); started.resolve();
    await new Promise(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', resolve, { once: true }); });
    signal.throwIfAborted();
  })()), { statusCode: 200, headers: {} }));
  const work = f.client.download({ seriesIds: ['101'] });
  await started.promise; await f.client.dispose();
  assert.equal((await work).code, 'cancelled'); await assertRetained(join(f.root, 'downloads'));
});

test('full-access downloads publish directly to the explicit external directory with final receipt paths', async t => {
  const f = await fixture(t, { count: 1 });
  const outside = await mkdtemp(join(tmpdir(), 'muse-hongguo-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const outputDir = join(outside, '指定目录', '红果');
  const result = await f.client.download({ seriesIds: ['101'], outputDir }, undefined, undefined, { mode: 'danger-full-access' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.path.startsWith(`${await realpath(outputDir)}${sep}hongguo-`), true);
  const receipt = JSON.parse(await readFile(join(result.path, 'download-manifest.json'), 'utf8'));
  assert.deepEqual(receipt, result);
  assert.deepEqual(await readFile(receipt.items[0].episodes[0].path), mp4);
  assert.equal(receipt.items[0].episodes[0].sha256, sha256);
  assert.equal((await readdir(f.root)).includes('downloads'), false);
  assert.equal((await readdir(outputDir)).some(name => name.startsWith('.hongguo-partial-')), false);
});

test('workspace and read-only policies reject unauthorized destinations before source requests', async t => {
  const f = await fixture(t, { count: 1 });
  const outside = await mkdtemp(join(tmpdir(), 'muse-hongguo-denied-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  for (const policy of [undefined, { mode: 'workspace-write' }]) {
    assert.equal((await f.client.download({ seriesIds: ['101'], outputDir: join(outside, 'not-created') }, undefined, undefined, policy)).code, 'file_access_denied');
  }
  assert.equal((await f.client.download({ seriesIds: ['101'] }, undefined, undefined, { mode: 'read-only' })).code, 'file_access_denied');
  assert.deepEqual(f.urls, []);
  assert.deepEqual(await readdir(outside), []);
  assert.equal((await readdir(f.root)).includes('downloads'), false);
});

test('relative traversal and child directory links remain refused with full access', async t => {
  const f = await fixture(t, { count: 1 });
  const outside = await mkdtemp(join(tmpdir(), 'muse-hongguo-linked-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const policy = { mode: 'danger-full-access' };
  assert.equal((await f.client.download({ seriesIds: ['101'], outputDir: '../escape' }, undefined, undefined, policy)).code, 'unsafe_path');
  await symlink(outside, join(f.root, 'linked'), 'dir');
  for (const outputDir of ['linked', join(f.root, 'linked'), join(outside, 'link')]) {
    if (outputDir === join(outside, 'link')) await symlink(f.root, outputDir, 'dir');
    assert.equal((await f.client.download({ seriesIds: ['101'], outputDir }, undefined, undefined, policy)).code, 'unsafe_path');
  }
  assert.deepEqual(f.urls, []);
  assert.deepEqual(await readdir(outside), ['link']);
});

test('failed external downloads preserve existing content and retain their recovery journal', async t => {
  const f = await fixture(t, { count: 1, media: Buffer.from('not a video') });
  const outside = await mkdtemp(join(tmpdir(), 'muse-hongguo-failure-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, 'keep.txt'), 'existing');
  const result = await f.client.download({ seriesIds: ['101'], outputDir: outside }, undefined, undefined, { mode: 'danger-full-access' });
  assert.equal(result.ok, false);
  await assertRetained(outside, 0);
  assert.equal(await readFile(join(outside, 'keep.txt'), 'utf8'), 'existing');
});

test('cancelled external downloads await workers before retaining their recovery journal', async t => {
  const f = await fixture(t, { count: 1 });
  const outside = await mkdtemp(join(tmpdir(), 'muse-hongguo-cancel-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const controller = new AbortController(), started = deferred();
  f.setMedia((_url, signal) => Object.assign(Readable.from((async function* () {
    yield mp4.subarray(0, 12); started.resolve();
    await new Promise(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', resolve, { once: true }); });
    signal.throwIfAborted();
  })()), { statusCode: 200, headers: {} }));
  const work = f.client.download({ seriesIds: ['101'], outputDir: outside }, controller.signal, undefined, { mode: 'danger-full-access' });
  await started.promise; controller.abort();
  assert.equal((await work).code, 'cancelled');
  await assertRetained(outside, 0);
});

test('manifest source validates every hash and declares only its own coverage', async t => {
  const f = await fixture(t);
  const catalogPath = join(f.root, 'catalog.json');
  await writeFile(catalogPath, JSON.stringify({ series: [{ series_id: 's1', title: '授权目录', episodes: [{ index: 1, url: 'https://v1.qznovelvod.com/a?token=MANIFEST_SECRET', sha256 }] }] }));
  const client = new HongguoDownloadClient({ sourceMode: 'manifest', catalogPath, outputRoot: f.root }, { request: f.request, processMedia: fixtureProcessMedia });
  t.after(() => client.dispose());
  const result = await client.download({ seriesIds: ['s1'] });
  assert.equal(result.ok, true); assert.equal(result.complete, true); assert.match(result.note, /不代表红果平台全剧验收/);
  await writeFile(catalogPath, JSON.stringify({ series: [{ series_id: 's1', title: '目录', episodes: [{ index: 1, url: 'https://v1.qznovelvod.com/a', sha256: '0'.repeat(64) }] }] }));
  const failed = await client.download({ seriesIds: ['s1'] });
  assert.equal(failed.code, 'checksum_mismatch'); assert.doesNotMatch(JSON.stringify(failed), /MANIFEST_SECRET/);
});

test('public preview is never substituted for a default full-series request', async t => {
  const f = await fixture(t);
  const player = { loaderData: { 'player_(series_id)/page': { isSuccess: true, series_id: '123', vid: 'v1', seriesDetail: {
    series_id: '123', series_name: '公开剧', episode_cnt: 7, accessible_episode_cnt: 1, vid_list: ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7'],
  }, video_player_info: { main_url: 'https://v1-hgweb.qznovelvod.com/1', duration: 10 } } } };
  const client = new HongguoDownloadClient({ sourceMode: 'public', outputRoot: f.root }, { request: async () => reply(Buffer.from(`window._ROUTER_DATA = ${JSON.stringify(player)};`)) });
  t.after(() => client.dispose());
  const info = await client.info({ seriesIds: ['123'] }); assert.equal(info.items[0].fullSeriesAvailable, false);
  assert.equal((await client.download({ seriesIds: ['123'] })).code, 'public_preview_only');
  const accessibleSecond = structuredClone(player);
  accessibleSecond.loaderData['player_(series_id)/page'].seriesDetail.accessible_episode_cnt = 2;
  assert.throws(() => parsePlayer(`window._ROUTER_DATA = ${JSON.stringify(accessibleSecond)};`, '123', 2), /与请求不一致|没有/);
});

test('host tools obtain the workspace from the initiating session and declare canonical output', async t => {
  const root = await mkdtemp(join(tmpdir(), 'muse-hongguo-tool-')); t.after(() => rm(root, { recursive: true, force: true }));
  const tools = [], cleanup = [];
  let mode = 'read-only';
  const agent = { id: 'session-tool', session: { id: 'session-tool', header: { cwd: root } } };
  apply({ get(name) { if (name === 'jobs') return undefined; assert.equal(name, 'sandboxPolicy'); return { resolve({ session }) { assert.equal(session, agent.session); return { mode, workspaceRoot: root }; } }; },
    tools: { register(value) { tools.push(value); return () => {}; } }, agents: { requireInitiator() { return agent; }, get(id) { return id === agent.id ? agent : undefined; } },
    subprocess: { spawn() { throw new Error('Unexpected subprocess before source configuration'); } }, provide() { return () => {}; }, effect(factory) { cleanup.push(factory()); } });
  t.after(() => Promise.all(cleanup.map(fn => fn())));
  assert.deepEqual(tools.map(item => item.name), ['hongguo_download_info', 'hongguo_download', 'hongguo_download_task', 'hongguo_merge']);
  assert.equal(tools[1].presentCall().kind, 'write');
  const result = await tools[1].execute({ seriesIds: ['123'] }, { signal: emptySignal() });
  assert.equal(result.code, 'file_access_denied');
  assert.equal(tools[1].output.render({}, result)[0].type, 'text');
  mode = 'read-only';
  assert.equal((await tools[1].execute({ seriesIds: ['123'] }, { signal: emptySignal(), callId: 'child-call', rootCallId: 'root-call' })).code, 'file_access_denied');
  mode = 'workspace-write';
  const outside = await mkdtemp(join(tmpdir(), 'muse-hongguo-tool-output-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  assert.equal((await tools[1].execute({ seriesIds: ['123'], outputDir: outside }, { signal: emptySignal(), callId: 'child-call', rootCallId: 'root-call' })).code, 'file_access_denied');
});

test('config and URL validation reject unsafe and unknown settings', () => {
  assert.throws(() => resolveConfig({ signToken: 'SECRET' }), /未知/);
  assert.throws(() => resolveConfig({ signTokenEnv: 'bad-name' }), /环境变量/);
  assert.throws(() => resolveConfig({ signServer: 'http://10.0.0.1:8123' }), /127\.0\.0\.1/);
  for (const url of ['http://v1.qznovelvod.com/a', 'https://user:SECRET@v1.qznovelvod.com/a', 'https://unconfigured.example/a']) assert.throws(() => checkedUrl(url, 'media', ['*.qznovelvod.com']), /拒绝/);
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '::1', '::ffff:8.8.8.8', '2001:db8::1']) assert.equal(isPublicAddress(address), false);
  assert.equal(isPublicAddress('8.8.8.8'), true);
});

test('media defaults allow observed CDN ports while rejecting other ports', () => {
  const config = resolveConfig();
  assert.deepEqual(config.mediaPorts, [443, 9305, 20002]);
  for (const hostname of ['v1.qznovelvod.com', 'v1.douyinvod.com', 'rt2016n-41.free-lbv13.idouyinvod.com', 'media.pkoplink.com', 'media.bdcgslb.com', 'media.vegslb.com', 'bvqhvgghkihvgu.jspcdn.cn', '3026312747.qrstuvwxyzab.com', 'media.ctydoh.cn']) {
    for (const suffix of ['', ':443', ':9305', ':20002']) {
      const value = `https://${hostname}${suffix}/fixture.mp4`;
      assert.equal(checkedUrl(value, 'media', config.mediaHosts, config.mediaPorts).hostname, hostname);
    }
    assert.throws(() => checkedUrl(`https://${hostname}:9306/fixture.mp4`, 'media', config.mediaHosts, config.mediaPorts),
      error => error.code === 'unsafe_url');
  }
  for (const value of ['http://media.jspcdn.cn/fixture.mp4', 'https://media.jspcdn.cn.evil.example/fixture.mp4', 'https://user:secret@media.jspcdn.cn/fixture.mp4',
    'http://media.idouyinvod.com/fixture.mp4', 'https://media.idouyinvod.com.evil.example/fixture.mp4', 'https://user:secret@media.idouyinvod.com/fixture.mp4']) {
    assert.throws(() => checkedUrl(value, 'media', config.mediaHosts, config.mediaPorts), error => error.code === 'unsafe_url');
  }
});

test('media port config validates bounded unique integer ports and retains explicit host choices', () => {
  const mediaPorts = [1, 443, 8443, 65535], mediaHosts = ['cdn.example.org'];
  const config = resolveConfig({ mediaPorts, mediaHosts });
  assert.deepEqual(config.mediaPorts, mediaPorts);
  assert.deepEqual(config.mediaHosts, mediaHosts);
  for (const port of mediaPorts) {
    assert.equal(checkedUrl(`https://cdn.example.org:${port}/fixture.mp4`, 'media', config.mediaHosts, config.mediaPorts).hostname,
      'cdn.example.org');
  }
  mediaPorts.push(9305); mediaHosts.push('other.example.org');
  assert.deepEqual(config.mediaPorts, [1, 443, 8443, 65535]);
  assert.deepEqual(config.mediaHosts, ['cdn.example.org']);
  const fortyPorts = Array.from({ length: 40 }, (_, index) => index + 1);
  assert.deepEqual(resolveConfig({ mediaPorts: fortyPorts }).mediaPorts, fortyPorts);
  for (const value of [null, 443, '443', [], [0], [-1], [65536], [443.5], ['443'], [NaN], [Infinity], [443, 443], [...fortyPorts, 41]]) {
    assert.throws(() => resolveConfig({ mediaPorts: value }), /mediaPorts/);
  }
});

test('media port allowances never admit HTTP, user information or unconfigured hosts and ports', () => {
  const config = resolveConfig({ mediaHosts: ['*.pkoplink.com'], mediaPorts: [8443] });
  assert.equal(checkedUrl('https://media.pkoplink.com:8443/fixture.mp4', 'media', config.mediaHosts, config.mediaPorts).port, '8443');
  for (const value of ['http://media.pkoplink.com:8443/fixture.mp4', 'https://user:fixture@media.pkoplink.com:8443/fixture.mp4',
    'https://pkoplink.com:8443/fixture.mp4', 'https://media.pkoplink.com.other.example:8443/fixture.mp4',
    'https://unconfigured.example:8443/fixture.mp4', 'https://media.pkoplink.com:9305/fixture.mp4',
    'https://media.pkoplink.com/fixture.mp4', 'https://media.pkoplink.com:65536/fixture.mp4']) {
    assert.throws(() => checkedUrl(value, 'media', config.mediaHosts, config.mediaPorts), error => error.code === 'unsafe_url');
  }
});

test('media port extensions leave page and API requests restricted to HTTPS port 443', () => {
  const config = resolveConfig({ mediaPorts: [9305, 8443] });
  for (const [kind, hostname] of [['page', 'hongguoduanju.com'], ['api', 'api.example.org']]) {
    for (const suffix of ['', ':443']) {
      assert.equal(checkedUrl(`https://${hostname}${suffix}/fixture`, kind, [hostname], config.mediaPorts).hostname, hostname);
    }
    for (const port of config.mediaPorts) {
      assert.throws(() => checkedUrl(`https://${hostname}:${port}/fixture`, kind, [hostname], config.mediaPorts),
        error => error.code === 'unsafe_url');
    }
    assert.throws(() => checkedUrl(`http://${hostname}:443/fixture`, kind, [hostname], config.mediaPorts),
      error => error.code === 'unsafe_url');
  }
});

test('the observed CTY media redirect keeps HTTPS, hostname and port restrictions', () => {
  const config = resolveConfig();
  assert.equal(checkedUrl('https://media.ctydoh.cn:20002/video.mp4', 'media', config.mediaHosts, config.mediaPorts).port, '20002');
  for (const value of ['http://media.ctydoh.cn:20002/video.mp4', 'https://media.ctydoh.cn:20003/video.mp4',
    'https://media.ctydoh.cn.example.org:20002/video.mp4', 'https://ctydoh.cn:20002/video.mp4']) {
    assert.throws(() => checkedUrl(value, 'media', config.mediaHosts, config.mediaPorts), error => error.code === 'unsafe_url');
  }
  for (const kind of ['page', 'api']) {
    assert.throws(() => checkedUrl('https://media.ctydoh.cn:20002/video.mp4', kind, ['media.ctydoh.cn'], config.mediaPorts),
      error => error.code === 'unsafe_url');
  }
});


test('one bounded source batch is prefetched while current downloads retain their concurrency limit', async t => {
  const ready = deferred(), release = deferred();
  t.after(() => release.resolve());
  let running = 0, maximum = 0, entered = 0;
  const f = await fixture(t, { count: 12, processMedia: async (_media, { inputPath }) => {
    running++; maximum = Math.max(maximum, running);
    assert.equal(f.batches.length >= 2, true, 'next source batch starts before current processing');
    if (++entered === 3) ready.resolve();
    await release.promise; running--;
    return { processedPath: inputPath, durationSeconds: 10, fullDecodeChecked: true };
  } });
  const work = f.client.download({ seriesIds: ['101'] });
  await Promise.race([ready.promise, work.then(result => assert.fail(`download ended before overlap: ${JSON.stringify(result)}`))]);
  assert.deepEqual(f.batches.map(batch => batch.length), [5, 5]);
  assert.equal(maximum, 3);
  release.resolve();
  const result = await work;
  assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.complete, true);
  assert.deepEqual(f.batches.map(batch => batch.length), [5, 5, 2]);
  assert.equal(maximum, 3);
});

test('cancellation joins a prefetched lookup before retaining its recovery journal', async t => {
  const entered = deferred(), release = deferred(), aborted = deferred();
  t.after(() => release.resolve());
  const f = await fixture(t, { count: 7 });
  const original = f.client.mediaOptions.bind(f.client);
  let joined = false;
  f.client.mediaOptions = async (catalog, batch, mode, signal) => {
    if (batch[0].index !== 6) return original(catalog, batch, mode, signal);
    entered.resolve();
    await new Promise(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', resolve, { once: true }); });
    aborted.resolve(); await release.promise; joined = true; signal.throwIfAborted();
  };
  const controller = new AbortController(); let settled = false;
  const work = f.client.download({ seriesIds: ['101'] }, controller.signal).then(result => { settled = true; return result; });
  await entered.promise; controller.abort(); await aborted.promise;
  assert.equal(settled, false);
  assert.equal((await readdir(join(f.root, 'downloads'))).length, 1);
  release.resolve();
  assert.equal((await work).code, 'cancelled'); assert.equal(joined, true);
  await assertRetained(join(f.root, 'downloads'));
});

test('media scheduling defaults are bounded and explicitly configurable', () => {
  const config = resolveConfig();
  assert.equal(config.mediaIdleTimeoutMs, 20000);
  assert.equal(config.mediaBatchSize, 5); assert.equal(config.mediaConnections, 1);
  assert.equal(config.mediaConnectionLimit, 12); assert.equal(config.mediaSegmentMinBytes, 2097152);
  for (const entry of [{ mediaBatchSize: 0 }, { mediaBatchSize: 6 }, { mediaConnections: 5 },
    { mediaSegmentMinBytes: 65535 }, { mediaIdleTimeoutMs: 99 }, { mediaConnectionLimit: 2, concurrency: 3 }]) assert.throws(() => resolveConfig(entry));
  assert.equal(resolveConfig({ mediaBatchSize: 1, mediaConnections: 1, concurrency: 8 }).concurrency, 8);
});

test('a failed prefetched batch retains the current five validated episodes and a fresh client requests only the remainder', async t => {
  const f = await fixture(t, { count: 12 });
  const original = f.client.mediaOptions.bind(f.client);
  f.client.mediaOptions = (catalog, batch, mode, signal) => batch[0].index === 6
    ? Promise.reject(new DownloadError('empty_source_response', 'Synthetic empty response')) : original(catalog, batch, mode, signal);
  const first = await f.client.download({ seriesIds: ['101'] });
  assert.equal(first.ok, false); assert.equal(first.retainedEpisodeCount, 5); assert.equal(first.remainingEpisodeCount, 7);
  await assertRetained(join(f.root, 'downloads'), 5);
  const calls = f.urls.length;
  await f.client.dispose();
  const next = new HongguoDownloadClient(f.config, { request: f.request, sign: f.sign, source: new SourceCatalog(resolveConfig(f.config), { request: f.request, sign: f.sign }), processMedia: fixtureProcessMedia });
  t.after(() => next.dispose());
  const result = await next.download(first.resume);
  assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.complete, true);
  assert.equal(result.path, first.path); assert.equal(result.reusedEpisodeCount, 5); assert.equal(result.newlyDownloadedEpisodeCount, 7);
  assert.ok(!f.urls.slice(calls).some(call => new URL(call.value).pathname.includes('multi_video_detail')));
  assert.deepEqual(f.batches.flat().slice(5), Array.from({ length: 7 }, (_, i) => `101v${i + 6}`));
});

test('a changed retained episode is preserved until explicitly removed before recovery', async t => {
  const f = await fixture(t, { count: 7 });
  const original = f.client.mediaOptions.bind(f.client);
  f.client.mediaOptions = (catalog, batch, mode, signal) => batch[0].index === 6
    ? Promise.reject(new DownloadError('network', 'Synthetic failure')) : original(catalog, batch, mode, signal);
  const first = await f.client.download({ seriesIds: ['101'] });
  const state = await assertRetained(join(f.root, 'downloads'), 5);
  await writeFile(state.completed.find(item => item.episode.index === 3).episode.path, Buffer.from('corrupt'));
  f.client.mediaOptions = original;
  const blocked = await f.client.download(first.resume);
  assert.equal(blocked.code, 'output_exists');
  const changedPath = state.completed.find(item => item.episode.index === 3).episode.path;
  assert.equal(await readFile(changedPath, 'utf8'), 'corrupt');
  await rm(changedPath);
  const preserved = JSON.parse(await readFile(first.checkpoint, 'utf8')).completed;
  const missing = Array.from({ length: 7 }, (_, index) => index + 1).filter(index => !preserved.some(item => item.episode.index === index));
  const calls = f.urls.length;
  const result = await f.client.download(first.resume);
  assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.reusedEpisodeCount, preserved.length); assert.equal(result.newlyDownloadedEpisodeCount, missing.length);
  assert.deepEqual(f.urls.slice(calls).filter(call => call.kind === 'media').map(call => new URL(call.value).pathname).sort(), missing.map(index => `/101v${index}`).sort());
});

test('a complete nested historical receipt is validated and reused without any source or CDN request', async t => {
  const f = await fixture(t, { count: 7 });
  const result = await f.client.download({ seriesIds: ['101'], outputDir: 'downloads/nested/prior' });
  assert.equal(result.complete, true);
  const previousCalls = f.urls.length;
  const next = await f.client.download({ seriesIds: ['101'] });
  assert.equal(next.ok, true, JSON.stringify(next)); assert.equal(next.complete, true);
  assert.equal(next.reusedEpisodeCount, 7); assert.equal(next.newlyDownloadedEpisodeCount, 0);
  assert.equal(f.urls.length, previousCalls);
  // The reused files are linked into this request's folder: same bytes and records, the folder holds them all.
  const strip = episodes => episodes.map(({ path: _path, ...episode }) => episode);
  assert.deepEqual(strip(next.items[0].episodes), strip(result.items[0].episodes));
  assert.ok(next.items[0].episodes.every(episode => episode.path.startsWith(`${next.items[0].path}${sep}`)));
  assert.deepEqual(next.items[0].folder, { path: next.items[0].path, reused: false, episodeFiles: 7 });
  for (const [index, episode] of next.items[0].episodes.entries()) {
    assert.equal((await stat(episode.path)).ino, (await stat(result.items[0].episodes[index].path)).ino);
  }
});

test('an overlapping later request reuses the episodes an earlier one verified and downloads only the rest', async t => {
  const f = await fixture(t, { count: 7 });
  const first = await f.client.download({ seriesIds: ['101'], episodes: [1, 2, 3, 4] });
  assert.equal(first.ok, true, JSON.stringify(first));
  const media = () => f.urls.filter(item => item.kind === 'media').length, before = media();
  const later = await f.client.download({ seriesIds: ['101'], episodes: [3, 4, 5, 6, 7] });
  assert.equal(later.ok, true, JSON.stringify(later));
  assert.equal(later.reusedEpisodeCount, 2); assert.equal(later.newlyDownloadedEpisodeCount, 3);
  assert.equal(media() - before, 3, 'episodes 3 and 4 are not downloaded again');
  assert.deepEqual(later.items[0].folder, { path: later.items[0].path, reused: false, episodeFiles: 5 });
  assert.deepEqual(later.items[0].episodes.map(episode => episode.index), [3, 4, 5, 6, 7]);
});

test('overlapping exact requests refuse the duplicate while the original retains its files and writer lock', async t => {
  const started = deferred(), release = deferred();
  t.after(() => release.resolve());
  const f = await fixture(t, { count: 1, processMedia: async (...args) => {
    started.resolve(); await release.promise; return fixtureProcessMedia(...args);
  } });
  const work = f.client.download({ seriesIds: ['101'] });
  await started.promise;
  const duplicate = await f.client.download({ seriesIds: ['101'] });
  assert.equal(duplicate.ok, false); assert.equal(duplicate.code, 'download_in_progress');
  release.resolve();
  assert.equal((await work).ok, true);
});

test('an invalid checkpoint and an out-of-tree completed record cannot authorize reused files', async t => {
  const f = await fixture(t, { count: 1 });
  const first = await f.client.download({ seriesIds: ['101'] });
  await rm(join(first.path, 'download-manifest.json'));
  const state = JSON.parse(await readFile(first.checkpoint, 'utf8'));
  const outside = await mkdtemp(join(tmpdir(), 'muse-hongguo-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const external = join(outside, 'keep.mp4'); await writeFile(external, mp4);
  state.completed[0].episode.path = external;
  await writeFile(first.checkpoint, JSON.stringify(state));
  const next = await f.client.download({ seriesIds: ['101'] });
  assert.equal(next.ok, false); assert.equal(next.code, 'output_exists');
  assert.equal(next.reusedEpisodeCount, 0);
  assert.deepEqual(await readFile(first.items[0].episodes[0].path), mp4);
  assert.equal(await readFile(external, 'hex'), mp4.toString('hex'));
  await rm(first.items[0].episodes[0].path);
  await writeFile(first.checkpoint, '{invalid');
  const after = await f.client.download({ seriesIds: ['101'] });
  assert.equal(after.ok, true); assert.equal(after.reusedEpisodeCount, 0);
});


test('a new client recovers a journal lock left by an exited process without repeating completed downloads', async t => {
  const f = await fixture(t, { count: 2 });
  const first = await f.client.download({ seriesIds: ['101'] });
  await rm(join(first.path, 'download-manifest.json'));
  const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  assert.equal(child.error, undefined); assert.equal(child.signal, null); assert.equal(child.status, 0);
  assert.match(child.stdout, /^\d+$/);
  await writeFile(first.checkpoint + '.lock', child.stdout + '\n', { flag: 'wx' });
  const calls = f.urls.length;
  await f.client.dispose();
  const next = new HongguoDownloadClient(f.config, { request: f.request, sign: f.sign, source: new SourceCatalog(resolveConfig(f.config), { request: f.request, sign: f.sign }), processMedia: fixtureProcessMedia });
  t.after(() => next.dispose());
  const result = await next.download({ seriesIds: ['101'] });
  assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.reusedEpisodeCount, 2);
  assert.equal(result.newlyDownloadedEpisodeCount, 0); assert.equal(f.urls.length, calls);
  assert.ok(!(await readdir(first.path)).includes('resume-state.json.lock'));
});

test('plain ByteVC2 conversion publishes transformed bytes and keeps source and final hashes distinct', async t => {
  const converted = Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom')), box('moov', box('trak', box('mdia'))), box('mdat', Buffer.from('converted H264 payload with AAC'))]);
  const f = await fixture(t, { count: 1 });
  const source = f.client.source.videoUrls.bind(f.client.source);
  f.client.source.videoUrls = async (...args) => {
    const urls = await source(...args);
    for (const media of urls.values()) media.codec = 'bytevc2';
    return urls;
  };
  f.client.processMedia = async (media, { inputPath, outputPath }) => {
    assert.equal(media.codec, 'bytevc2');
    assert.deepEqual(await readFile(inputPath), mp4);
    await writeFile(outputPath, converted, { flag: 'wx', mode: 0o600 });
    return { processedPath: outputPath, durationSeconds: 10, fullDecodeChecked: true, convertedFrom: 'bytevc2',
      validationLevel: 'ffprobe-full-decode-sha256', cleanup: () => rm(outputPath, { force: true }) };
  };
  const result = await f.client.download({ seriesIds: ['101'] });
  assert.equal(result.ok, true);
  const episode = result.items[0].episodes[0];
  assert.equal(episode.convertedFrom, 'bytevc2');
  assert.equal(episode.encryptedSource, false);
  assert.equal(episode.sourceSha256, sha256);
  assert.equal(episode.sourceBytes, mp4.length);
  assert.equal(episode.sha256, createHash('sha256').update(converted).digest('hex'));
  assert.equal(episode.bytes, converted.length);
  assert.deepEqual(await readFile(episode.path), converted);
  assert.ok(!(await readdir(result.path, { recursive: true })).some(path => path.endsWith('.part')));
});

test('ByteVC2 conversion refusal preserves an output it did not create', async t => {
  const f = await fixture(t);
  const path = join(f.root, 'owned.mp4'), decoded = `${path}.decoded.part`;
  await writeFile(decoded, 'previous file');
  f.client.processMedia = async () => { throw new DownloadError('conversion_failed', '转换未启动'); };
  await assert.rejects(f.client.saveEpisode({ url: 'https://v1.qznovelvod.com/test', codec: 'bytevc2' }, path,
    emptySignal(), f.root), { code: 'conversion_failed' });
  assert.equal(await readFile(decoded, 'utf8'), 'previous file');
});


test('unconfirmed native exit preserves staging and blocks fresh clients before network or cleanup', async t => {
  const f = await fixture(t, { count: 1 });
  let marker, input, processed;
  f.client.processMedia = async (_media, { inputPath, outputPath, workspace }) => {
    marker = await createMediaLease(workspace, [inputPath, outputPath], new Set());
    await writeFile(outputPath, 'native process may still write');
    input = inputPath; processed = outputPath;
    throw mediaCleanupError(marker);
  };
  const first = await f.client.download({ seriesIds: ['101'] });
  assert.equal(first.code, 'cleanup_unconfirmed');
  assert.equal(first.cleanupPendingPath, marker);
  assert.deepEqual(await readFile(input), mp4);
  assert.equal(await readFile(processed, 'utf8'), 'native process may still write');
  const calls = f.urls.length;
  const next = new HongguoDownloadClient(f.config, { request: f.request, source: f.client.source, processMedia: fixtureProcessMedia });
  t.after(() => next.dispose());
  const retry = await next.download(first.resume);
  assert.equal(retry.code, 'cleanup_unconfirmed');
  assert.equal(f.urls.length, calls);
  assert.equal(await readFile(processed, 'utf8'), 'native process may still write');
});

test('exclusive publication preserves a destination created while processing was running', async t => {
  const f = await fixture(t, { count: 1 });
  let existing;
  f.client.processMedia = async (_media, { inputPath }) => {
    existing = join(inputPath, '..', '..', '0001.mp4');
    await writeFile(existing, 'user-created video', { flag: 'wx' });
    return { processedPath: inputPath, durationSeconds: 10, fullDecodeChecked: true, validationLevel: 'ffprobe-full-decode-sha256' };
  };
  const result = await f.client.download({ seriesIds: ['101'] });
  assert.equal(result.code, 'output_exists');
  assert.equal(await readFile(existing, 'utf8'), 'user-created video');
  assert.equal(result.retainedEpisodeCount, 0);
});

test('a partial receipt writes each series\' verified episodes as ranges', () => {
  const plans = [{ catalog: { seriesId: '1', title: '甲' } }, { catalog: { seriesId: '2', title: '乙' } }];
  const done = (seriesId, index) => ({ seriesId, episode: { index } });
  assert.deepEqual(completedRanges(plans, [done('1', 3), done('1', 1), done('1', 2), done('1', 5), done('1', 7), done('1', 6)]), [
    { seriesId: '1', title: '甲', count: 6, episodes: '1–3、5–7' },
    { seriesId: '2', title: '乙', count: 0, episodes: '' },
  ]);
});

test('a media 429 waits for the server\'s Retry-After within maxRetryAfterMs before the retry', async t => {
  const f = await fixture(t, { count: 1, config: { retries: 1, retryDelayMs: 0, maxRetryAfterMs: 80 } });
  let requests = 0;
  f.setMedia(() => (++requests === 1 ? reply(Buffer.alloc(0), 429, { 'retry-after': '3' })
    : reply(mp4, 200, { 'content-length': String(mp4.length) })));
  const started = Date.now();
  const result = await f.client.download({ seriesIds: ['101'] });
  assert.equal(result.ok, true); assert.equal(requests, 2);
  assert.ok(Date.now() - started >= 70, 'the retry waited for the bounded Retry-After');
});

test('a failed download names the episode that failed and the verified ranges, and is not partial without any', async t => {
  const f = await fixture(t, { count: 1, config: { retries: 0 } });
  f.setMedia(() => reply(Buffer.alloc(0), 429));
  const result = await f.client.download({ seriesIds: ['101'] });
  assert.equal(result.ok, false); assert.equal(result.code, 'http_error'); assert.equal(result.httpStatus, 429);
  assert.deepEqual(result.failedEpisodes, [{ seriesId: '101', episode: 1, code: 'http_error' }]);
  assert.equal(result.partial, false);
  assert.deepEqual(result.completedEpisodes.map(item => [item.seriesId, item.count, item.episodes]), [['101', 0, '']]);
});

/** A processor whose measured length follows the episode number in the fixture media URL. */
const measured = lengths => async (media, { inputPath }) => ({ processedPath: inputPath,
  durationSeconds: lengths[Number(new URL(media.url).pathname.split('v').at(-1)) - 1], fullDecodeChecked: true, validationLevel: 'ffprobe-full-decode-sha256' });

test('episodes shorter than Hongguo states are named as probable previews in the receipt without stopping the download', async t => {
  const f = await fixture(t, { durations: [96, 131, 88, 120, 115, 140, 100], processMedia: measured([96, 131, 88, 42.4, 42.38, 42.4, 42.39]) });
  const result = await f.client.download({ seriesIds: ['101'] });
  assert.equal(result.ok, true); assert.equal(result.complete, true);
  assert.match(result.previewNotice, /^「标题101」第 4–7 集（共 4 集）实际下到的比红果标的时长短很多（如第 4 集红果标 120 秒，下到 42 秒），很可能只拿到每集开头一段，不是整集。转写/u);
  const [item] = result.items;
  assert.equal(item.previewSuspectedEpisodeCount, 4); assert.equal(item.previewNotice, result.previewNotice);
  assert.deepEqual(item.episodes.map(episode => [episode.index, episode.durationSeconds, episode.expectedDurationSeconds, episode.webAvailable, episode.previewSuspected]),
    [[1, 96, 96, null, false], [2, 131, 131, null, false], [3, 88, 88, null, false], [4, 42.4, 120, null, true], [5, 42.38, 115, null, true],
      [6, 42.4, 140, null, true], [7, 42.39, 100, null, true]]);
  assert.equal(JSON.parse(await readFile(join(result.path, 'download-manifest.json'), 'utf8')).previewNotice, result.previewNotice);
  const again = await f.client.download({ seriesIds: ['101'] });
  assert.equal(again.newlyDownloadedEpisodeCount, 0); assert.equal(again.previewNotice, result.previewNotice);
  assert.deepEqual(again.items[0].episodes.map(episode => episode.expectedDurationSeconds), [96, 131, 88, 120, 115, 140, 100]);
});

test('a download reads the public episode count once, and short unopened episodes without a stated length raise no notice', async t => {
  const vids = Array.from({ length: 7 }, (_, index) => `101v${index + 1}`);
  const playerPage = url => `<script>window._ROUTER_DATA = ${JSON.stringify({ loaderData: { 'player_(series_id)/page': {
    isSuccess: true, series_id: url.pathname.split('/')[2], vid: vids[0],
    seriesDetail: { series_id: url.pathname.split('/')[2], series_name: '标题101', episode_cnt: 7, accessible_episode_cnt: 3, vid_list: vids } } } })}</script>`;
  const f = await fixture(t, { playerPage, processMedia: measured([96, 131, 88, 42.4, 42.38, 42.4, 42.39]) });
  const result = await f.client.download({ seriesIds: ['101'] });
  assert.equal(result.ok, true); assert.equal(f.pages.length, 1);
  assert.equal(result.items[0].accessibleEpisodeCount, 3);
  assert.deepEqual(result.items[0].episodes.map(episode => episode.webAvailable), [true, true, true, false, false, false, false]);
  assert.equal(result.previewNotice, undefined);
  const failed = await fixture(t, { processMedia: measured([96, 131, 88, 42.4, 42.38, 42.4, 42.39]) });
  const unknown = await failed.client.download({ seriesIds: ['101'] });
  assert.equal(unknown.ok, true); assert.equal(failed.pages.length, 1);
  assert.equal(unknown.items[0].accessibleEpisodeCount, null);
  assert.equal(unknown.previewNotice, undefined);
});

test('full episodes of varied length leave the receipt without a preview notice', async t => {
  const f = await fixture(t, { processMedia: measured([96, 131, 88, 120, 115, 140, 100]) });
  const result = await f.client.download({ seriesIds: ['101'] });
  assert.equal(result.ok, true); assert.equal(result.previewNotice, undefined);
  assert.equal(result.items[0].previewNotice, null); assert.equal(result.items[0].previewSuspectedEpisodeCount, 0);
});

test('a failed download still names the probable previews among its verified episodes', async t => {
  const f = await fixture(t, { durations: Array(7).fill(100), processMedia: measured(Array(7).fill(42.4)) });
  f.setMedia(value => value.includes('101v7') ? reply(Buffer.from('<html></html>'), 200, { 'content-type': 'text/html' })
    : reply(mp4, 200, { 'content-length': String(mp4.length) }));
  const result = await f.client.download({ seriesIds: ['101'] });
  assert.equal(result.ok, false); assert.equal(result.code, 'invalid_media');
  assert.match(result.previewNotice, /^「标题101」第 1–[56] 集（共 [56] 集）实际下到的比红果标的时长短很多/u);
});

/** Give each media option the length Hongguo states for its episode, as the open engine does. */
function stating(f, stated) {
  const source = f.client.source.videoUrls.bind(f.client.source);
  f.client.source.videoUrls = async (...args) => {
    const urls = await source(...args);
    for (const [vid, media] of urls) media.expectedDuration = stated[Number(vid.split('v').at(-1)) - 1];
    return urls;
  };
}

test('the length Hongguo states for the media is recorded per episode when the catalog states none', async t => {
  const f = await fixture(t, { count: 2, processMedia: measured([54.05, 48.8]) });
  stating(f, [54, 49]);
  const result = await f.client.download({ seriesIds: ['101'] });
  assert.equal(result.ok, true);
  assert.deepEqual(result.items[0].episodes.map(episode => [episode.durationSeconds, episode.expectedDurationSeconds, episode.previewSuspected]), [[54.05, 54, false], [48.8, 49, false]]);
  assert.equal(result.previewNotice, undefined);
});

test('an episode shorter than Hongguo states is not delivered and the failure names both lengths', async t => {
  const f = await fixture(t, { count: 1 });
  stating(f, [64]);
  f.client.processMedia = async () => { throw Object.assign(new DownloadError('shorter_than_stated', '视频比红果标的时长短'), { expectedDurationSeconds: 64, durationSeconds: 41.24 }); };
  const result = await f.client.download({ seriesIds: ['101'] });
  assert.deepEqual([result.ok, result.code, result.retryable, result.completedEpisodes[0].count], [false, 'shorter_than_stated', false, 0]);
  assert.equal(result.message, '「标题101」第 1 集红果标 64 秒，实际只拿到 41.2 秒，比标的短，可能没下全，这一集没有交付；未完成文件已清理，已下好的集照常保留。');
  assert.deepEqual(result.failedEpisodes, [{ seriesId: '101', episode: 1, code: 'shorter_than_stated', expectedDurationSeconds: 64, durationSeconds: 41.24 }]);
  assert.equal(result.previewNotice, undefined);
});

test('reads the Hongguo IDs a path\'s folder names carry and refuses another drama\'s folder', () => {
  const right = '7700468605485337662', wrong = '7700468605485337663';
  assert.deepEqual(folderSeriesIds(`/work/剧名-hongguo-${wrong}/原片`), [wrong]);
  assert.deepEqual(folderSeriesIds('/work/downloads/hongguo-0123456789abcdef0123456789abcdef'), []);
  assert.deepEqual(folderSeriesIds(`/work/${right}0/x`), []);
  assert.doesNotThrow(() => checkFolderSeries('/work/downloads', [right]));
  assert.doesNotThrow(() => checkFolderSeries(`/work/剧名-${right}/原片`, [right]));
  assert.throws(() => checkFolderSeries(`/work/剧名-hongguo-${wrong}/原片`, [right]), error => error.code === 'series_folder_mismatch'
    && error.message.includes(wrong) && error.message.includes(right) && error.retryable === false);
  assert.throws(() => checkFolderSeries(`/work/剧名-${right}`, [right, wrong]), error => error.code === 'series_folder_mismatch');
});

test('a download into a folder named after another drama is refused before any request and creates nothing', async t => {
  const f = await fixture(t, { count: 1 });
  const folder = 'downloads/错剧-hongguo-7700468605485337663';
  const result = await f.client.download({ seriesIds: ['101'], outputDir: folder });
  assert.equal(result.ok, false); assert.equal(result.code, 'series_folder_mismatch');
  assert.match(result.message, /7700468605485337663/u);
  assert.equal(f.urls.length, 0);
  await assert.rejects(() => readdir(join(f.root, folder)), { code: 'ENOENT' });
});

test('an unexpected failure names the engine\'s Chinese diagnostic or a known system cause, never a private message', async () => {
  const { safeError } = await import('../src/errors.js');
  assert.deepEqual(safeError(new Error('官网分集数据异常；重试失败：官网分集数据异常')),
    { code: 'operation_failed', message: '红果下载操作失败：官网分集数据异常；重试失败：官网分集数据异常', cause: '官网分集数据异常；重试失败：官网分集数据异常' });
  assert.deepEqual(safeError(Object.assign(new Error('EACCES: permission denied, open \'/private/out.mp4\''), { code: 'EACCES' })),
    { code: 'operation_failed', message: '红果下载操作失败：输出目录没有写入权限', cause: '输出目录没有写入权限' });
  assert.equal(safeError(new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' }) })).cause, '网络连接失败（域名解析失败）');
  for (const hidden of ['PROCESSOR_PRIVATE', '内部资料，示例人名一', '官网分集数据异常；内部资料，示例人名一', '下载 https://cdn.example/a.mp4?sign=abc 失败', 'token abcdef', '官网'.repeat(41), '', '12345']) {
    assert.deepEqual(safeError(new Error(hidden)), { code: 'operation_failed', message: '红果下载操作失败；请检查本地源配置、输出目录权限和网络' }, hidden);
  }
  assert.deepEqual(safeError('not an error'), { code: 'operation_failed', message: '红果下载操作失败；请检查本地源配置、输出目录权限和网络' });
});
