import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createFiles} from './files.mjs';
import {openLocalStorage} from './storage-local.mjs';
import {openTosStorage, StorageError} from './storage-tos.mjs';

const KEY = 'hongguo/7500/auto/0001.mp4';

async function scratch(t) {
  const directory = await mkdtemp(join(tmpdir(), 'mdl-storage-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const source = join(directory, 'episode.mp4');
  await writeFile(source, '0123456789');
  return {directory, source};
}

test('local storage serves an episode only through a link it signed, until the link\'s time', async t => {
  const {directory, source} = await scratch(t);
  let clock = Date.now();
  const storage = await openLocalStorage({root: join(directory, 'objects'), secretPath: join(directory, 'secret'), publicBase: 'https://dev.example/dl',
    loopbackBase: 'http://127.0.0.1:1', now: () => clock});
  assert.deepEqual([(await stat(join(directory, 'secret'))).mode & 0o777, (await stat(join(directory, 'objects'))).mode & 0o777], [0o600, 0o700]);
  await storage.put(KEY, source);
  assert.deepEqual([await storage.has(KEY), await stat(source).catch(error => error.code)], [true, 'ENOENT']);
  await assert.rejects(storage.put('../escape.mp4', source), /invalid storage key/u);

  const files = createFiles({storage});
  const port = await files.listen(0);
  t.after(() => files.close());
  const link = await storage.link(KEY, {expiresAt: clock + 60_000});
  assert.match(link.url, /^https:\/\/dev\.example\/dl\/f\/[\w-]+\.[\w-]+$/u);
  const token = link.url.split('/f/')[1];
  const read = (path, init) => fetch(`http://127.0.0.1:${port}${path}`, init);

  const whole = await read(`/f/${token}`);
  assert.deepEqual([whole.status, whole.headers.get('content-type'), whole.headers.get('accept-ranges'), await whole.text()], [200, 'video/mp4', 'bytes', '0123456789']);
  const part = await read(`/f/${token}`, {headers: {range: 'bytes=2-5'}});
  assert.deepEqual([part.status, part.headers.get('content-range'), await part.text()], [206, 'bytes 2-5/10', '2345']);
  const tail = await read(`/f/${token}`, {headers: {range: 'bytes=-3'}});
  assert.deepEqual([tail.status, await tail.text()], [206, '789']);
  assert.equal((await read(`/f/${token}`, {headers: {range: 'bytes=50-'}})).status, 416);
  const head = await read(`/f/${token}`, {method: 'HEAD'});
  assert.deepEqual([head.status, head.headers.get('content-length')], [200, '10']);
  assert.equal((await read(`/f/${token}`, {method: 'POST'})).status, 405);

  const [body, mac] = token.split('.');
  const forged = Buffer.from(JSON.stringify({k: 'hongguo/7500/auto/0002.mp4', e: Math.floor(clock / 1000) + 60})).toString('base64url');
  for (const bad of [`${forged}.${mac}`, `${body}.${mac.slice(0, -2)}AA`, body, 'x.y.z', '']) assert.equal((await read(`/f/${bad}`)).status, bad ? 403 : 403);
  assert.equal((await read('/other')).status, 404);
  clock += 61_000;
  assert.equal((await read(`/f/${token}`)).status, 403, 'the time has passed');
  clock -= 61_000;
  await storage.remove(KEY);
  assert.deepEqual([(await read(`/f/${token}`)).status, await storage.has(KEY)], [403, false]);
  assert.match((await storage.link(KEY, {expiresAt: clock + 1000, loopback: true})).url, /^http:\/\/127\.0\.0\.1:1\/f\//u);
});

/** A stand-in bucket: signed requests store and delete, unsigned ones are refused unless `publicRead` is set. */
function fakeBucket() {
  const bucket = {objects: new Map(), calls: [], publicRead: false, failNext: null};
  bucket.send = async (url, {method, headers, bodyPath}) => {
    const address = new URL(url);
    const key = decodeURIComponent(address.pathname.slice(1));
    const signed = address.searchParams.has('X-Tos-Signature') || typeof headers.authorization === 'string';
    bucket.calls.push({method, host: address.host, key, signed, headers});
    if (bucket.failNext) { const status = bucket.failNext; bucket.failNext = null; return {status}; }
    if (!signed) return {status: !bucket.publicRead ? 403 : bucket.objects.has(key) ? 200 : 404};
    if (method === 'PUT') { bucket.objects.set(key, await readFile(bodyPath, 'utf8')); return {status: 200}; }
    if (method === 'DELETE') return {status: bucket.objects.delete(key) ? 204 : 404};
    return {status: 405};
  };
  bucket.fetchImpl = async url => {
    const key = decodeURIComponent(new URL(url).pathname.slice(1));
    return new Response(null, {status: bucket.objects.has(key) ? 200 : 404});
  };
  return bucket;
}

test('bucket storage keeps episodes under its own prefix, links them for a limited time, and deletes them itself', async t => {
  const {source} = await scratch(t);
  const bucket = fakeBucket();
  const clock = Date.UTC(2026, 11, 11, 12, 0, 0);
  const storage = openTosStorage({config: {accessKeyId: 'AKTESTONLY', secretAccessKey: 'test-only-secret', region: 'cn-beijing', endpoint: 'tos-cn-beijing.volces.com',
    bucket: 'muse', fetchImpl: bucket.fetchImpl}, prefix: 'muse-download', send: bucket.send, now: () => clock});

  await storage.put(KEY, source);
  assert.deepEqual([...bucket.objects], [[`muse-download/${KEY}`, '0123456789']]);
  assert.equal(await stat(source).catch(error => error.code), 'ENOENT', 'the local copy is gone once TOS has the episode');
  const upload = bucket.calls[0];
  assert.deepEqual([upload.method, upload.host, upload.signed, upload.headers['content-length'], upload.headers['content-type']],
    ['PUT', 'muse.tos-cn-beijing.volces.com', true, '10', 'video/mp4']);
  assert.deepEqual([await storage.has(KEY), await storage.has('hongguo/7500/auto/0002.mp4')], [true, false]);

  const link = await storage.link(KEY, {expiresAt: clock + 600_000});
  const address = new URL(link.url);
  assert.deepEqual([address.origin, address.pathname, address.searchParams.get('X-Tos-Expires'), link.expiresAt],
    ['https://muse.tos-cn-beijing.volces.com', `/muse-download/${KEY}`, '600', clock + 600_000]);
  assert.match(address.searchParams.get('X-Tos-Signature'), /^[a-f0-9]{64}$/u);

  assert.deepEqual(await storage.selfCheck(KEY), {ok: true, status: 403});
  assert.equal(bucket.calls.at(-1).signed, false, 'the check asks without a signature');
  bucket.publicRead = true;
  const exposed = await storage.selfCheck(KEY);
  assert.deepEqual([exposed.ok, exposed.status], [false, 200]);
  assert.match(exposed.message, /不带链接也能读到/u);

  bucket.failNext = 500;
  const failure = await storage.remove(KEY).catch(error => error);
  assert.ok(failure instanceof StorageError);
  assert.deepEqual([failure.code, /secret|AKTESTONLY|https:/u.test(failure.message)], ['HTTP_500', false]);
  await storage.remove(KEY);
  const removal = bucket.calls.at(-1);
  assert.deepEqual([removal.method, removal.key, bucket.objects.size], ['DELETE', `muse-download/${KEY}`, 0]);
  assert.match(removal.headers.authorization, /^TOS4-HMAC-SHA256 Credential=AKTESTONLY\/20261211\/cn-beijing\/tos\/request, SignedHeaders=host;x-tos-content-sha256;x-tos-date, Signature=[a-f0-9]{64}$/u);
  await storage.remove(KEY);
  await assert.rejects(storage.put('../escape.mp4', source), /invalid storage key/u);

  await writeFile(source, 'again');
  bucket.failNext = 403;
  await assert.rejects(storage.put(KEY, source), {code: 'HTTP_403'});
  assert.equal(await readFile(source, 'utf8'), 'again', 'a failed upload keeps the local file');
});
