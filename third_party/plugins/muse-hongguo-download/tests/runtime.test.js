/** Managed-process fixtures cover private stdin, complete decoding and cancellation quiescence. */
import test, { after } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, mkdir, copyFile, writeFile, readFile, realpath, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createDeviceBootstrap, createMediaProcessor } from '../src/runtime.js';
import { createMediaLease } from '../src/media-ownership.js';

const config = () => ({ legacyAppDir: join(tmpdir(), 'source-app'), pythonExecutable: join(tmpdir(), 'runtime', 'python'),
  ffmpegExecutable: join(tmpdir(), 'runtime', 'ffmpeg'), ffprobeExecutable: join(tmpdir(), 'runtime', 'ffprobe'),
  bytevc2Executable: join(tmpdir(), 'runtime', 'librempeg'), bytevc2Concurrency: 1, bytevc2Threads: 2, decryptionConcurrency: 1, maxDecryptionBytes: 268435456, decryptionWorkerHeapMb: 128,
  downloadTimeoutMs: 600000, maxEpisodeBytes: 1024 ** 3, mediaProcessGraceMs: 1000, deviceBootstrapTimeoutMs: 30000 });
const fixtureRoot = mkdtempSync(join(tmpdir(), 'muse-media-owner-'));
after(() => rm(fixtureRoot, { recursive: true, force: true }));
const paths = () => {
  const workspace = mkdtempSync(join(fixtureRoot, 'case-'));
  const inputPath = join(workspace, 'episode.part');
  writeFileSync(inputPath, 'encrypted fixture');
  return { inputPath, outputPath: join(workspace, 'episode.decoded.part'), workspace, signal: new AbortController().signal };
};
const probe = overrides => JSON.stringify({ format: { duration: '12.34' }, streams: [{ codec_type: 'video', codec_name: 'h264', width: 720, height: 1280 }], ...overrides });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

function fixture(outputs, settings = config(), processor = createMediaProcessor) {
  const calls = [], resolutions = [], exits = [], decryptions = [];
  const subprocess = {
    async resolveExecutable(value, _env, signal) { signal.throwIfAborted(); resolutions.push(value); return value; },
    spawn(spec) {
      calls.push(spec);
      const entry = typeof outputs === 'function' ? outputs(spec) : outputs[calls.length - 1];
      assert.ok(entry, 'test fixture must own each process');
      const reader = stream => ({ readFrom(offset) { assert.equal(offset, 0); return { text: entry[stream] ?? '', lossy: false, ...entry[`${stream}Read`] }; } });
      return { collected: { stdout: reader('stdout'), stderr: reader('stderr') },
        done: entry.done ?? Promise.resolve({ exitCode: entry.exitCode ?? 0, signal: entry.signal ?? null }),
        terminate() { entry.terminate?.(); },
        async waitForExit(signal) { exits.push(calls.length); return entry.waitForExit ? entry.waitForExit(signal) : true; } };
    },
  };
  return { process: processor(subprocess, settings, { decrypt: async request => { decryptions.push(request); await writeFile(request.outputPath, 'decrypted fixture'); } }),
    subprocess, calls, resolutions, exits, decryptions, settings };
}

test('archived plugin passes its unpacked bridge to external Python', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'muse-hongguo-asar-')));
  try {
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n');
    const source = join(root, 'app.asar', 'node_modules', 'muse-hongguo-download', 'src');
    const python = join(root, 'app.asar.unpacked', 'node_modules', 'muse-hongguo-download', 'python');
    await mkdir(source, { recursive: true });
    await mkdir(python, { recursive: true });
    for (const file of ['runtime.js', 'errors.js', 'media-ownership.js', 'decryption.js']) await copyFile(new URL('../src/' + file, import.meta.url), join(source, file));
    await writeFile(join(python, 'decrypt.py'), 'print("native bridge")\n');
    const plugin = await import(pathToFileURL(join(source, 'runtime.js')).href);
    const f = fixture([{ stdout: '{"ok":true}' }, { stdout: probe() }, {}], config(), plugin.createMediaProcessor);
    await f.process({ encryption: { spade: 'PRIVATE' } }, paths());
    assert.equal(f.calls[0].argv[3], join(python, 'decrypt.py'));
    assert.equal(await readFile(f.calls[0].argv[3], 'utf8'), 'print("native bridge")\n');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('plaintext requires only media executables and validates every video and audio stream', async () => {
  const f = fixture([{ stdout: probe() }, {}], { ...config(), pythonExecutable: '', legacyAppDir: '' });
  const local = paths();
  const result = await f.process({ encryption: null }, local);
  assert.deepEqual(result, { processedPath: local.inputPath, durationSeconds: 12.34, width: 720, height: 1280, videoCodec: 'h264', fullDecodeChecked: true, validationLevel: 'ffprobe-full-decode-sha256' });
  assert.deepEqual(f.resolutions, [f.settings.ffprobeExecutable, f.settings.ffmpegExecutable]);
  assert.equal(f.calls.length, 2); assert.equal(f.exits.length, 2);
  for (const call of f.calls) {
    assert.equal(call.cwd, local.workspace); assert.equal(call.stdio.stdin, 'ignore');
    assert.deepEqual(call.stdio.stdout, { maxBytes: 65536 }); assert.deepEqual(call.stdio.stderr, { maxBytes: 65536 });
    assert.equal(call.argv[call.argv.indexOf('-protocol_whitelist') + 1], 'file,pipe');
    assert.equal(call.argv[call.argv.indexOf('-i') + 1], local.inputPath);
    assert.equal(call.graceMs, f.settings.mediaProcessGraceMs);
  }
  assert.ok(f.calls[1].argv.includes('-xerror')); assert.ok(f.calls[1].argv.includes('explode'));
  assert.ok(f.calls[1].argv.includes('0:v?')); assert.ok(f.calls[1].argv.includes('0:a?'));
});

test('encrypted processing keeps private spade in stdin and validates only the decrypted file', async () => {
  const f = fixture([{ stdout: JSON.stringify({ ok: true, code: 'OK' }) }, { stdout: probe() }, {}]);
  const local = paths(), spade = 'PRIVATE_SPADE_VALUE';
  const result = await f.process({ encryption: { spade } }, local);
  assert.equal(result.processedPath, local.outputPath);
  assert.deepEqual(f.calls[0].argv.slice(0, 3), [f.settings.pythonExecutable, '-I', '-B']);
  assert.ok(f.calls[0].argv[3].endsWith('decrypt.py'));
  assert.deepEqual(JSON.parse(f.calls[0].stdio.stdin.data), { appDir: f.settings.legacyAppDir, spade,
    input: local.inputPath, output: local.outputPath, ffmpeg: f.settings.ffmpegExecutable });
  assert.equal(JSON.stringify(f.calls.map(({ stdio, ...publicSpec }) => publicSpec)).includes(spade), false);
  assert.equal(JSON.stringify(result).includes(spade), false);
  assert.ok(f.calls.slice(1).every(call => call.argv[call.argv.indexOf('-i') + 1] === local.outputPath));
});

test('all required explicit settings and executable lookups succeed before the first process', async () => {
  for (const field of ['ffprobeExecutable', 'ffmpegExecutable', 'pythonExecutable', 'legacyAppDir']) {
    const f = fixture([], { ...config(), [field]: '' });
    await assert.rejects(f.process({ encryption: { spade: 'PRIVATE' } }, paths()), error => error.code === 'missing_media_runtime');
    assert.equal(f.calls.length, 0); assert.equal(f.resolutions.length, 0);
  }
  const f = fixture([]);
  f.subprocess.resolveExecutable = async value => { f.resolutions.push(value); if (value === f.settings.ffmpegExecutable) throw new Error('PRIVATE_EXECUTABLE_PATH'); return value; };
  await assert.rejects(f.process({ encryption: null }, paths()), error => error.code === 'missing_media_runtime' && !error.message.includes('PRIVATE'));
  assert.equal(f.resolutions.length, 2); assert.equal(f.calls.length, 0);
});

test('bad decryption output or diagnostics fail safely before media probing', async () => {
  for (const output of [
    { stdout: '{PRIVATE' }, { stdout: 'null' }, { stdout: '{"ok":false,"message":"PRIVATE"}' },
    { stdout: '{"ok":true}', exitCode: 1 }, { stdout: '{"ok":true}', signal: 'SIGTERM' },
    { stdout: '{"ok":true}', stderr: 'PRIVATE_ERROR' }, { stdout: '{"ok":true}', stdoutRead: { lossy: true } },
    { stdout: '{"ok":true}', stderrRead: { lossy: true } }, { stdout: ' '.repeat(65537) },
  ]) {
    const f = fixture([output]);
    await assert.rejects(f.process({ encryption: { spade: 'PRIVATE_SPADE' } }, paths()), error => error.code === 'decryption_failed' && !error.message.includes('PRIVATE'));
    assert.equal(f.calls.length, 1);
  }
});

test('probing rejects incomplete output, invalid duration and missing real video dimensions', async () => {
  for (const output of [
    { stdout: '{PRIVATE' }, { stdout: '[]' }, { stdout: probe({ format: { duration: 'Infinity' } }) },
    { stdout: probe({ format: { duration: true } }) }, { stdout: probe({ format: { duration: '0' } }) },
    { stdout: probe({ streams: [{ codec_type: 'audio', codec_name: 'aac' }] }) },
    { stdout: probe({ streams: [{ codec_type: 'video', codec_name: 'unknown', width: 720, height: 1280 }] }) },
    { stdout: probe({ streams: [{ codec_type: 'video', codec_name: 'h264', width: 0, height: 1280 }] }) },
    { stdout: probe(), exitCode: 1 }, { stdout: probe(), stderr: 'PRIVATE_DECODER_ERROR' },
    { stdout: probe(), stdoutRead: { lossy: true } }, { stdout: probe(), stderrRead: { lossy: true } },
  ]) {
    const f = fixture([output]);
    await assert.rejects(f.process({ encryption: null }, paths()), error => error.code === 'invalid_media' && !error.message.includes('PRIVATE'));
    assert.equal(f.calls.length, 1);
  }
});

test('full decoding requires a clean exit and complete empty diagnostics', async () => {
  for (const output of [{ exitCode: 1 }, { signal: 'SIGKILL' }, { stderr: 'PRIVATE_CORRUPT_PACKET' }, { stdout: 'PRIVATE_UNEXPECTED_OUTPUT' },
    { stderrRead: { lossy: true } }, { stdoutRead: { truncated: true } }]) {
    const f = fixture([{ stdout: probe() }, output]);
    await assert.rejects(f.process({ encryption: null }, paths()), error => error.code === 'decode_failed' && !error.message.includes('PRIVATE'));
    assert.equal(f.calls.length, 2);
  }
});

test('spawn and provider failures expose only fixed diagnostics', async () => {
  const f = fixture([]);
  f.subprocess.spawn = () => { throw new Error('PRIVATE_SPAWN_PATH'); };
  await assert.rejects(f.process({ encryption: null }, paths()), error => error.code === 'invalid_media' && !error.message.includes('PRIVATE'));
  const rejected = Promise.reject(new Error('PRIVATE_PROVIDER_ERROR'));
  void rejected.catch(() => {});
  const g = fixture([{ stdout: probe(), done: rejected }]);
  await assert.rejects(g.process({ encryption: null }, paths()), error => error.code === 'invalid_media' && !error.message.includes('PRIVATE'));
  assert.equal(g.exits.length, 1);
});

test('caller cancellation waits for process exit and managed descendants before rejecting', async () => {
  const started = deferred(), done = deferred(), range = deferred(), controller = new AbortController();
  const f = fixture([{ stdout: probe(), done: done.promise, waitForExit: () => range.promise }]);
  const spawn = f.subprocess.spawn.bind(f.subprocess);
  f.subprocess.spawn = spec => { const handle = spawn(spec); started.resolve(spec); return handle; };
  const work = f.process({ encryption: null }, { ...paths(), signal: controller.signal });
  let settled = false; void work.then(() => { settled = true; }, () => { settled = true; });
  const spec = await started.promise;
  controller.abort(new Error('PRIVATE_CANCEL_REASON'));
  assert.equal(spec.signal.aborted, true); assert.equal(settled, false);
  done.resolve({ exitCode: 0, signal: null });
  await Promise.resolve(); assert.equal(settled, false);
  range.resolve(true);
  await assert.rejects(work, error => error.code === 'cancelled' && !error.message.includes('PRIVATE'));
  assert.equal(f.calls.length, 1);
});

test('pre-cancelled work performs neither executable lookup nor spawn', async () => {
  const controller = new AbortController(); controller.abort();
  const f = fixture([]);
  await assert.rejects(f.process({ encryption: null }, { ...paths(), signal: controller.signal }), error => error.code === 'cancelled');
  assert.deepEqual(f.resolutions, []); assert.deepEqual(f.calls, []);
});

test('cancellation during descendant observation terminates the range and awaits its unbounded exit', async () => {
  const observing = deferred(), terminated = deferred(), range = deferred(), controller = new AbortController();
  const f = fixture([{ stdout: probe(), terminate: () => terminated.resolve(), waitForExit(signal) {
    if (!signal) return range.promise;
    observing.resolve();
    return new Promise(resolve => signal.addEventListener('abort', () => resolve(false), { once: true }));
  } }]);
  const work = f.process({ encryption: null }, { ...paths(), signal: controller.signal });
  let settled = false; void work.then(() => { settled = true; }, () => { settled = true; });
  await observing.promise; controller.abort(); await terminated.promise;
  assert.equal(settled, false);
  range.resolve(true);
  await assert.rejects(work, error => error.code === 'cancelled');
  assert.equal(f.calls.length, 1);
});

test('deadline cancellation waits for the managed process completion even after exit zero', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const started = deferred(), done = deferred(), range = deferred();
  const f = fixture([{ stdout: probe(), done: done.promise, waitForExit: () => range.promise }], { ...config(), downloadTimeoutMs: 100 });
  const spawn = f.subprocess.spawn.bind(f.subprocess);
  f.subprocess.spawn = spec => { const handle = spawn(spec); started.resolve(spec); return handle; };
  const work = f.process({ encryption: null }, paths());
  const spec = await started.promise;
  t.mock.timers.tick(100);
  assert.equal(spec.signal.aborted, true);
  done.resolve({ exitCode: 0, signal: null }); range.resolve(true);
  await assert.rejects(work, error => error.code === 'cancelled');
  assert.equal(f.calls.length, 1);
});

test('device bootstrap safely rejects missing runtime inputs without leaving an unhandled startup', async t => {
  for (const missing of ['subprocess', 'pythonExecutable', 'legacyAppDir']) {
    await t.test(missing, async () => {
      const f = fixture([]);
      const settings = { ...config(), ...(missing === 'subprocess' ? {} : { [missing]: '' }) };
      const bootstrap = createDeviceBootstrap(missing === 'subprocess' ? undefined : f.subprocess, settings);
      try {
        await assert.rejects(bootstrap.ensure(new AbortController().signal), error =>
          error.code === 'invalid_original_source' && error.message === '本机原源设备初始化失败；请检查内置 Python 3.11 和原设备生成模块');
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(f.calls, []);
        assert.deepEqual(f.resolutions, []);
      } finally { await bootstrap.dispose(); }
    });
  }
});

test('original device bootstrap owns one successful Python execution and retains its readiness', async () => {
  const f = fixture([{ stdout: '{"ok":true,"code":"OK"}' }], config(), createDeviceBootstrap);
  try {
    assert.equal(f.calls.length, 0);
    await f.process.ensure(new AbortController().signal);
    await f.process.ensure(new AbortController().signal);
    assert.equal(f.calls.length, 1);
    const spec = f.calls[0];
    assert.deepEqual(spec.argv.slice(0, 3), [f.settings.pythonExecutable, '-I', '-B']);
    assert.ok(spec.argv[3].endsWith('bootstrap.py'));
    assert.deepEqual(JSON.parse(spec.stdio.stdin.data), { appDir: f.settings.legacyAppDir });
    assert.equal(spec.cwd, f.settings.legacyAppDir);
    assert.equal(spec.graceMs, f.settings.mediaProcessGraceMs);
    assert.deepEqual(f.exits, [1]);
  } finally { await f.process.dispose(); }
  await assert.rejects(f.process.ensure(new AbortController().signal), error => error.code === 'cancelled');
});

test('device bootstrap shares first use and one cancelled caller preserves another initializer wait', async () => {
  const started = deferred(), done = deferred(), range = deferred(), controller = new AbortController();
  const f = fixture([{ stdout: '{"ok":true,"code":"OK"}', done: done.promise, waitForExit: () => range.promise }], config(), createDeviceBootstrap);
  const spawn = f.subprocess.spawn.bind(f.subprocess);
  f.subprocess.spawn = spec => { const handle = spawn(spec); started.resolve(spec); return handle; };
  try {
    const first = f.process.ensure(controller.signal), second = f.process.ensure(new AbortController().signal);
    const spec = await started.promise;
    controller.abort();
    await assert.rejects(first, error => error.code === 'cancelled');
    assert.equal(spec.signal.aborted, false); assert.equal(f.calls.length, 1);
    done.resolve({ exitCode: 0, signal: null }); range.resolve(true);
    await second;
  } finally { done.resolve({ exitCode: 0, signal: null }); range.resolve(true); await f.process.dispose(); }
});

test('device bootstrap sole caller cancellation waits for Python and its managed descendants', async () => {
  const started = deferred(), terminated = deferred(), done = deferred(), range = deferred(), controller = new AbortController();
  const f = fixture([{ stdout: '{"ok":true,"code":"OK"}', done: done.promise, terminate: () => terminated.resolve(),
    waitForExit(signal) {
      if (!signal) return range.promise;
      if (signal.aborted) return false;
      return Promise.race([range.promise, new Promise(resolve => signal.addEventListener('abort', () => resolve(false), { once: true }))]);
    } }], config(), createDeviceBootstrap);
  const spawn = f.subprocess.spawn.bind(f.subprocess);
  f.subprocess.spawn = spec => { const handle = spawn(spec); started.resolve(spec); return handle; };
  const work = f.process.ensure(controller.signal);
  let settled = false; void work.then(() => { settled = true; }, () => { settled = true; });
  try {
    const spec = await started.promise;
    controller.abort(new Error('PRIVATE_CANCEL_REASON'));
    assert.equal(spec.signal.aborted, false);
    // The last waiter owns cancellation of the shared initialization process.
    done.resolve({ exitCode: 0, signal: null });
    await terminated.promise;
    assert.equal(spec.signal.aborted, true); assert.equal(settled, false);
    range.resolve(true);
    await assert.rejects(work, error => error.code === 'cancelled' && !error.message.includes('PRIVATE'));
  } finally { done.resolve({ exitCode: 0, signal: null }); range.resolve(true); await f.process.dispose(); }
});

test('device initialization rejects incomplete output, failure codes and diagnostic leakage', async () => {
  for (const output of [{ stdout: '{"ok":false,"code":"DEVICES_INVALID"}' }, { stdout: '{PRIVATE' }, { stdout: 'null' },
    { stdout: '{"ok":true}', exitCode: 1 }, { stdout: '{"ok":true}', signal: 'SIGTERM' },
    { stdout: '{"ok":true}', stderr: 'PRIVATE_SOURCE' }, { stdout: '{"ok":true}', stdoutRead: { lossy: true } }]) {
    const f = fixture([output], config(), createDeviceBootstrap);
    try { await assert.rejects(f.process.ensure(new AbortController().signal), error => error.code === 'invalid_original_source' && !error.message.includes('PRIVATE')); }
    finally { await f.process.dispose(); }
    assert.equal(f.calls.length, 1);
  }
});

test('device bootstrap disposal aborts startup and waits for complete child cleanup', async () => {
  const started = deferred(), done = deferred(), range = deferred();
  const f = fixture([{ stdout: '{"ok":true,"code":"OK"}', done: done.promise, waitForExit: () => range.promise }], config(), createDeviceBootstrap);
  const spawn = f.subprocess.spawn.bind(f.subprocess);
  f.subprocess.spawn = spec => { const handle = spawn(spec); started.resolve(spec); return handle; };
  const work = f.process.ensure(new AbortController().signal);
  void work.catch(() => {});
  const spec = await started.promise;
  const disposing = f.process.dispose();
  let settled = false; void disposing.then(() => { settled = true; });
  assert.equal(spec.signal.aborted, true); assert.equal(settled, false);
  done.resolve({ exitCode: 0, signal: null });
  await Promise.resolve(); assert.equal(settled, false);
  range.resolve(true);
  await disposing;
  await assert.rejects(work, error => error.code === 'cancelled');
});

test('open-engine encrypted media uses FFmpeg without Python and validates the requested resolution', async () => {
  const local = paths(), key = 'a'.repeat(32);
  const metadata = probe({ streams: [{ codec_type: 'video', codec_name: 'hevc', width: 1080, height: 1920 }] });
  const f = fixture([{}, { stdout: metadata }, {}], { ...config(), pythonExecutable: '', legacyAppDir: '' });
  const result = await f.process({ encryption: { contentKey: key }, quality: '1080p', expectedWidth: 1080, expectedHeight: 1920 }, local);
  assert.equal(result.processedPath, local.outputPath);
  assert.equal(f.calls[0].argv[0], f.settings.ffmpegExecutable);
  assert.equal(f.resolutions.length, 2);
  assert.equal(JSON.stringify(result).includes(key), false);
  for (const [media, code] of [[{ quality: '1080p' }, 'invalid_media'], [{ expectedWidth: 1920, expectedHeight: 1080 }, 'invalid_media'], [{ expectedDuration: 30 }, 'shorter_than_stated']]) {
    const mismatch = fixture([{ stdout: probe() }]);
    await assert.rejects(mismatch.process({ encryption: null, ...media }, paths()), { code });
    assert.equal(mismatch.calls.length, 1);
  }
});


const byteMedia = { codec: 'bytevc2', expectedDuration: 12.34, expectedWidth: 1080, expectedHeight: 1920 };
const bytevc2Probe = () => probe({ streams: [{ codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920 },
  { codec_type: 'audio', codec_name: 'aac' }] });
async function conversionPaths(t) {
  const root = await mkdtemp(join(tmpdir(), 'muse-bytevc2-runtime-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const local = { inputPath: join(root, 'input.part'), outputPath: join(root, 'output.part'), workspace: root, signal: new AbortController().signal };
  await writeFile(local.inputPath, 'original ByteVC2 source');
  return local;
}
const decoderHelp = { stdout: 'Decoder bvc2 [ByteDance video codec 2]:\n    General capabilities: dr1 threads\n' };


test('ByteVC2 converts encrypted source through its actual decoder and validates H264 and AAC', async t => {
  const local = await conversionPaths(t), key = 'a'.repeat(32);
  const f = fixture([decoderHelp, {}, { stdout: bytevc2Probe() }, {}]);
  const spawn = f.subprocess.spawn;
  f.subprocess.spawn = spec => {
    if (f.calls.length === 1) {
      const handle = spawn(spec);
      handle.done = writeFile(local.outputPath, 'converted H264 video').then(() => ({ exitCode: 0, signal: null }));
      return handle;
    }
    return spawn(spec);
  };
  const result = await f.process({ ...byteMedia, encryption: { contentKey: key }, quality: '1080p' }, local);
  assert.equal(result.processedPath, local.outputPath);
  assert.equal(result.convertedFrom, 'bytevc2');
  assert.equal(result.fullDecodeChecked, true);
  assert.equal(f.calls[1].argv[0], f.settings.bytevc2Executable);
  assert.equal(f.calls[1].argv[f.calls[1].argv.indexOf('-c:v') + 1], 'libx264');
  assert.equal(f.calls[1].argv[f.calls[1].argv.indexOf('-c:a') + 1], 'aac');
  assert.equal(f.calls[1].argv[f.calls[1].argv.indexOf('-protocol_whitelist') + 1], 'file,pipe');
  assert.equal(f.calls.some(call => call.argv.includes(key) || call.argv.includes('-decryption_key')), false);
  assert.equal(f.decryptions[0].contentKey, key);
  assert.ok(f.calls.slice(2).every(call => call.argv[call.argv.indexOf('-i') + 1] === local.outputPath));
  assert.equal(JSON.stringify(result).includes(key), false);
  assert.equal(await readFile(local.inputPath, 'utf8'), 'original ByteVC2 source');
  await result.cleanup();
  await assert.rejects(readFile(local.outputPath), { code: 'ENOENT' });
});

test('ByteVC2 rejects missing or incompatible decoders without creating output', async t => {
  const local = await conversionPaths(t);
  const missing = fixture([], { ...config(), bytevc2Executable: '' });
  await assert.rejects(missing.process({ ...byteMedia, encryption: null }, local), { code: 'missing_bytevc2_runtime' });
  assert.equal(missing.calls.length, 0);
  const incompatible = fixture([{ stdout: 'Codec bvc2 is not recognized by FFmpeg.' }]);
  await assert.rejects(incompatible.process({ ...byteMedia, encryption: null }, local), { code: 'missing_bytevc2_runtime' });
  assert.equal(incompatible.calls.length, 1);
  await assert.rejects(readFile(local.outputPath), { code: 'ENOENT' });
});

test('ByteVC2 preserves existing output and removes only its own failed conversion', async t => {
  const local = await conversionPaths(t);
  await writeFile(local.outputPath, 'existing destination');
  const existing = fixture([decoderHelp]);
  await assert.rejects(existing.process({ ...byteMedia, encryption: null }, local), { code: 'output_exists' });
  assert.equal(await readFile(local.outputPath, 'utf8'), 'existing destination');
  assert.equal(existing.calls.length, 1);
  await rm(local.outputPath);
  const failed = fixture([decoderHelp, { exitCode: 1, stderr: 'PRIVATE_KEY_AND_NATIVE_DIAGNOSTIC' }]);
  await assert.rejects(failed.process({ ...byteMedia, encryption: null }, local), error => error.code === 'conversion_failed' && !error.message.includes('PRIVATE'));
  await assert.rejects(readFile(local.outputPath), { code: 'ENOENT' });
  assert.equal(await readFile(local.inputPath, 'utf8'), 'original ByteVC2 source');
});

test('ByteVC2 queued cancellation never starts and running cancellation joins native exit', async t => {
  const first = await conversionPaths(t), second = await conversionPaths(t);
  const started = deferred(), done = deferred(), range = deferred();
  const f = fixture([decoderHelp, { done: done.promise, waitForExit: () => range.promise }]);
  const spawn = f.subprocess.spawn;
  f.subprocess.spawn = spec => { const handle = spawn(spec); if (f.calls.length === 2) started.resolve(); return handle; };
  const controller = new AbortController(), queuedController = new AbortController();
  const running = f.process({ ...byteMedia, encryption: null }, { ...first, signal: controller.signal });
  await started.promise;
  const queued = f.process({ ...byteMedia, encryption: null }, { ...second, signal: queuedController.signal });
  queuedController.abort();
  await assert.rejects(queued, { code: 'cancelled' });
  assert.equal(f.calls.length, 2);
  controller.abort();
  let settled = false;
  void running.catch(() => { settled = true; });
  done.resolve({ exitCode: 0, signal: null });
  await Promise.resolve();
  assert.equal(settled, false);
  range.resolve(true);
  await assert.rejects(running, { code: 'cancelled' });
  assert.equal(f.calls.length, 2);
  await assert.rejects(readFile(first.outputPath), { code: 'ENOENT' });
});


test('ByteVC2 refuses non-H264 output, invalid audio and oversized conversions', async t => {
  const cases = [{ streams: [{ codec_type: 'video', codec_name: 'hevc', width: 1080, height: 1920 }] },
    { streams: [{ codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920 }, { codec_type: 'audio', codec_name: 'mp3' }] }, null];
  for (const metadata of cases) {
    const local = await conversionPaths(t);
    const settings = { ...config(), ...(metadata ? {} : { maxEpisodeBytes: 4 }) };
    const f = fixture([decoderHelp, {}, { stdout: probe(metadata ?? {}) }], settings);
    const spawn = f.subprocess.spawn;
    f.subprocess.spawn = spec => {
      const conversion = f.calls.length === 1, handle = spawn(spec);
      if (conversion) handle.done = writeFile(local.outputPath, 'converted H264 video').then(() => ({ exitCode: 0, signal: null }));
      return handle;
    };
    await assert.rejects(f.process({ ...byteMedia, encryption: null }, local), { code: metadata ? 'conversion_failed' : 'media_size' });
    await assert.rejects(readFile(local.outputPath), { code: 'ENOENT' });
  }
});


test('unknown process exit retains its lease and files and quarantines queued and future work', async t => {
  const logged = t.mock.method(console, 'error', () => {});
  const local = await conversionPaths(t);
  const f = fixture([decoderHelp, { waitForExit: async () => { throw new Error('PRIVATE_OBSERVATION'); } }]);
  const spawn = f.subprocess.spawn;
  f.subprocess.spawn = spec => {
    const conversion = f.calls.length === 1, handle = spawn(spec);
    if (conversion) handle.done = writeFile(local.outputPath, 'native output').then(() => ({ exitCode: 0, signal: null }));
    return handle;
  };
  let pending;
  await assert.rejects(f.process({ ...byteMedia, encryption: null }, local), error => {
    pending = error.cleanupPendingPath;
    return error.code === 'cleanup_unconfirmed' && error.cleanupCause === 'exit_unconfirmed' && error.cleanupStep === 'convert'
      && error.message.includes('重启 Muse') && !error.message.includes('PRIVATE');
  });
  assert.equal(await readFile(local.outputPath, 'utf8'), 'native output');
  assert.ok(await readFile(join(pending, 'lease.json'), 'utf8'));
  await assert.rejects(f.process({ ...byteMedia, encryption: null }, await conversionPaths(t)),
    { code: 'cleanup_unconfirmed', cleanupPendingPath: pending, cleanupCause: 'exit_unconfirmed', cleanupStep: 'convert' });
  assert.equal(f.calls.length, 2);
  assert.equal(logged.mock.callCount(), 1);
  assert.match(logged.mock.calls[0].arguments[0], /paused until restart: exit of convert was not confirmed/);
  const restarted = fixture([]);
  await assert.rejects(restarted.process({ ...byteMedia, encryption: null }, local), { code: 'cleanup_unconfirmed', cleanupCause: 'pending_lease' });
  assert.equal(restarted.calls.length, 0);
  assert.equal(logged.mock.callCount(), 1);
});

test('a lease left by an earlier run refuses only its own workspace', async () => {
  const f = fixture(spec => ({ stdout: spec.argv.includes('-of') ? probe() : '' }));
  const blocked = paths(), other = paths();
  const left = await createMediaLease(blocked.workspace, [blocked.inputPath], new Set());
  await assert.rejects(f.process({ encryption: null }, blocked), { code: 'cleanup_unconfirmed', cleanupPendingPath: left, cleanupCause: 'pending_lease' });
  assert.equal(f.calls.length, 0);
  assert.equal((await f.process({ encryption: null }, other)).processedPath, other.inputPath);
  assert.equal(f.calls.length, 2);
});

test('concurrent ordinary media processing shares its live leases without false quarantine', async () => {
  const f = fixture(spec => ({ stdout: spec.argv.includes('-of') ? probe() : '' }));
  const local = paths();
  const results = await Promise.all([f.process({ encryption: null }, local), f.process({ encryption: null }, { ...local })]);
  assert.equal(results.length, 2);
  assert.equal(f.calls.length, 4);
});


test('ByteVC2 requires source duration and dimensions and refuses shortened conversion', async t => {
  for (const fields of [{ expectedDuration: null }, { expectedDuration: 0 }, { expectedWidth: null }, { expectedHeight: -1 }]) {
    const f = fixture([]);
    await assert.rejects(f.process({ ...byteMedia, ...fields, encryption: null }, paths()), { code: 'invalid_source_metadata' });
    assert.equal(f.calls.length, 0);
  }
  const local = await conversionPaths(t), f = fixture([decoderHelp, {}, { stdout: bytevc2Probe() }]);
  const spawn = f.subprocess.spawn;
  f.subprocess.spawn = spec => { const conversion = f.calls.length === 1, handle = spawn(spec);
    if (conversion) handle.done = writeFile(local.outputPath, 'converted H264 video').then(() => ({ exitCode: 0, signal: null }));
    return handle;
  };
  await assert.rejects(f.process({ ...byteMedia, expectedDuration: 50, encryption: null }, local),
    error => error.code === 'shorter_than_stated' && error.expectedDurationSeconds === 50 && error.durationSeconds < 49 && /可能没下全；没有交付/.test(error.message));
  await assert.rejects(readFile(local.outputPath), { code: 'ENOENT' });
});
