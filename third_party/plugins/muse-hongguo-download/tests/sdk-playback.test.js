/** SDK playback bridge: helper resolution, payload parsing, scrubbed environment, process-group cancellation and rendition capping. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import {
  SDK_HOOK, installSdkPlayback, limitSdkModelHeight, resolveSdkPlayback, resolveSdkPlaybackExecutable,
  sdkPlaybackBudget, sdkPlaybackCacheDir, sdkPlaybackDeadline, sdkPlaybackDiagnostics, sdkPlaybackRowSize,
  sdkPlaybackPackagePaths, sdkPlaybackTarget, sdkPlaybackTimeout, uninstallSdkPlayback,
} from '../src/sdk-playback.js';

test('the package files list ships the SDK playback payload that resolveSdkPlayback looks for in the package (feedback 5ad3a795)', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const paths = sdkPlaybackPackagePaths();
  assert.deepEqual(paths.map(({ directory }) => directory), ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64']);
  assert.equal(paths.find(({ directory }) => directory === 'win32-x64').path, 'native/sdk-playback/win32-x64/hongguo-sdk-playback.exe');
  for (const { path } of paths) {
    assert.ok(manifest.files.some(entry => entry.endsWith('/') ? path.startsWith(entry) : entry === path),
      `npm pack would leave ${path} out of the tarball, and the plugin would report SDK_UNAVAILABLE after install`);
  }
});

test('the package path of each platform helper is the file resolveSdkPlaybackExecutable picks from the package', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hongguo-sdk-package-path-'));
  try {
    for (const { directory: platformDirectory, path } of sdkPlaybackPackagePaths()) {
      const [platform, arch] = platformDirectory.split('-');
      const helper = join(directory, 'package', ...path.split('/'));
      await mkdir(join(helper, '..'), { recursive: true });
      await writeFile(helper, '');
      const resolution = resolveSdkPlaybackExecutable({ ...emptySeams(directory), platform, arch });
      assert.equal(resolution?.level, 'bundled');
      assert.equal(resolution.path, helper);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const absent = join(tmpdir(), 'hongguo-sdk-absent-helper');
function emptySeams(directory) {
  return { env: {}, platform: 'darwin', arch: 'arm64', packageRoot: join(directory, 'package'), macAppHelper: absent };
}

/** The real local provider (build output of `packages/subprocess/subprocess-local`), found by package name or in this repository. */
async function localProvider() {
  try {
    return (await import('@deepseek-ai/dsh-subprocess-local')).default;
  } catch {
    return (await import(new URL('../../../../packages/subprocess/subprocess-local/lib/index.js', import.meta.url))).default;
  }
}

/** Seams whose helper runs in the real provider's managed process range with the scrubbed parent environment. */
async function managedSeams(t, directory) {
  const host = new Context();
  await host.plugin(await localProvider()).await();
  t.after(() => host.fiber.dispose());
  return { ...emptySeams(directory), subprocess: host.subprocess };
}

async function scratch(t) {
  const directory = await mkdtemp(join(tmpdir(), 'hongguo-sdk-playback-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function script(directory, name, body) {
  const path = join(directory, name);
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}

function tiers(...edges) {
  return edges.map((edge, index) => ({
    main_url: `https://example.invalid/${edge}.mp4`,
    video_meta: { definition: `${edge}p`, vwidth: edge, vheight: Math.round((edge * 16) / 9), codec_type: 'bytevc1' },
    quality_type: 40 - index,
  }));
}

function payload(model, userAgent = 'com.phoenix.read/74332 (Linux; U; Android 14)') {
  return JSON.stringify({ ok: true, model, userAgent });
}

test('maps platforms to the reviewed helper directory and file name', () => {
  assert.deepEqual(sdkPlaybackTarget('darwin', 'arm64'), { directory: 'darwin-arm64', binary: 'hongguo-sdk-playback' });
  assert.deepEqual(sdkPlaybackTarget('darwin', 'x64'), { directory: 'darwin-x64', binary: 'hongguo-sdk-playback' });
  assert.deepEqual(sdkPlaybackTarget('linux', 'x64'), { directory: 'linux-x64', binary: 'hongguo-sdk-playback' });
  assert.deepEqual(sdkPlaybackTarget('win32', 'x64'), { directory: 'win32-x64', binary: 'hongguo-sdk-playback.exe' });
  assert.equal(sdkPlaybackTarget('linux', 'arm64'), null);
  assert.equal(sdkPlaybackTarget('darwin', 'ia32'), null);
});

test('resolves the helper by documented precedence and records every skipped level', async t => {
  const directory = await scratch(t);
  const seams = emptySeams(directory);
  const configured = await script(directory, 'configured-helper.sh', 'exit 0');
  const bundled = join(seams.packageRoot, 'native', 'sdk-playback', 'darwin-arm64', 'hongguo-sdk-playback');
  await mkdir(join(seams.packageRoot, 'native', 'sdk-playback', 'darwin-arm64'), { recursive: true });
  await writeFile(bundled, '');
  const python = await script(directory, 'resolve_cli.py', 'exit 0');
  const appHelper = await script(directory, 'app-helper.sh', 'exit 0');

  assert.equal(resolveSdkPlaybackExecutable({ ...seams, env: { MUSE_SDK_PLAYBACK_BIN: configured } }).level, 'env-bin');
  assert.equal(resolveSdkPlaybackExecutable(seams).level, 'bundled');
  const unpacked = { ...seams, packageRoot: join(directory, 'package-without-payload') };
  const pythonSource = resolveSdkPlaybackExecutable({ ...unpacked, env: { MUSE_SDK_PLAYBACK_PY: python } });
  assert.equal(pythonSource.level, 'env-python');
  assert.equal(pythonSource.executable, 'python3');
  assert.deepEqual(pythonSource.prefix, [python]);
  assert.equal(resolveSdkPlaybackExecutable({ ...unpacked, env: { MUSE_SDK_PLAYBACK_PY: python, MUSE_SDK_PYTHON: '/opt/py/bin/python3' } }).executable, '/opt/py/bin/python3');
  assert.equal(resolveSdkPlaybackExecutable({ ...unpacked, macAppHelper: appHelper }).level, 'mac-app');
  assert.equal(resolveSdkPlaybackExecutable(unpacked), null);
  assert.deepEqual(sdkPlaybackDiagnostics().attempts.map(attempt => attempt.level),
    ['env-bin', 'bundled', 'env-python', 'mac-app']);
  assert.ok(sdkPlaybackDiagnostics().attempts.every(attempt => attempt.reason));
  // A non-absolute binary override is rejected and the next level still applies.
  const relative = resolveSdkPlaybackExecutable({ ...seams, env: { MUSE_SDK_PLAYBACK_BIN: 'hongguo-sdk-playback' } });
  assert.equal(relative.level, 'bundled');
  assert.match(sdkPlaybackDiagnostics().attempts[0].reason, /绝对路径/u);
});

test('returns null instead of failing when this host has no helper', async t => {
  const directory = await scratch(t);
  assert.equal(await resolveSdkPlayback('7513853095802047513', emptySeams(directory)), null);
});

test('parses the helper payload when progress logs share stdout', async t => {
  const directory = await scratch(t);
  const managed = await managedSeams(t, directory);
  const helper = await script(directory, 'logging-helper.sh', [
    "echo '[sdk-playback] cfg-check'",
    "echo 'not json at all'",
    `echo '${payload({ video_id: 'v1', video_duration: 104.662, video_list: tiers(480) }, 'com.phoenix.read/74332')}'`,
    "echo '[sdk-playback] done'",
  ].join('\n'));
  const result = await resolveSdkPlayback('7513853095802047513', {
    ...managed, env: { MUSE_SDK_PLAYBACK_BIN: helper, MUSE_SDK_CACHE: join(directory, 'cache') },
  });
  assert.equal(result.userAgent, 'com.phoenix.read/74332');
  assert.equal(result.model.video_duration, 104.662);
  assert.equal(result.model.video_list.length, 1);

  const fromStderr = await script(directory, 'stderr-helper.sh', [
    "echo '[sdk-playback] cfg-check' >&2",
    `echo '${payload({ video_list: tiers(360) })}'`,
  ].join('\n'));
  const second = await resolveSdkPlayback('7513853095802047513', {
    ...managed, env: { MUSE_SDK_PLAYBACK_BIN: fromStderr, MUSE_SDK_CACHE: join(directory, 'cache') },
  });
  assert.equal(sdkPlaybackRowSize(second.model.video_list[0]), 360);
});

test('reports helper, payload, argument and timeout failures with reviewed codes', async t => {
  const directory = await scratch(t);
  const managed = await managedSeams(t, directory);
  const failures = [];
  const run = (helper, options = {}) => resolveSdkPlayback('7513853095802047513', {
    ...managed,
    env: { MUSE_SDK_PLAYBACK_BIN: helper, MUSE_SDK_CACHE: join(directory, 'cache') },
    onError: error => failures.push(error),
    ...options,
  });

  const refused = await script(directory, 'refused.sh', 'echo \'{"error":"denied"}\'\nexit 9');
  await assert.rejects(run(refused), error => error.code === 'SDK_HELPER_FAILED');
  const malformed = await script(directory, 'malformed.sh', "echo 'not json'");
  await assert.rejects(run(malformed), error => error.code === 'SDK_INVALID_RESPONSE');
  const wrongEnvelope = await script(directory, 'envelope.sh', "echo '{\"ok\":false}'");
  await assert.rejects(run(wrongEnvelope), error => error.code === 'SDK_INVALID_RESPONSE');
  const slow = await script(directory, 'slow.sh', 'sleep 30');
  await assert.rejects(run(slow, { timeoutMs: 150 }), error => error.code === 'SDK_TIMEOUT');
  await assert.rejects(resolveSdkPlayback('not-a-vid', { ...emptySeams(directory), onError: error => failures.push(error) }),
    error => error.code === 'SDK_INVALID_VIDEO');
  assert.deepEqual(failures.map(error => error.code),
    ['SDK_HELPER_FAILED', 'SDK_INVALID_RESPONSE', 'SDK_INVALID_RESPONSE', 'SDK_TIMEOUT', 'SDK_INVALID_VIDEO']);
  assert.ok(failures.every(error => typeof error.message === 'string' && error.message.length > 0));
});

test('cancellation rejects and kills the helper process group, not only its parent', async t => {
  const directory = await scratch(t);
  const pidFile = join(directory, 'grandchild.pid');
  const helper = await script(directory, 'forking.sh', [
    'sleep 30 &',
    `echo $! > '${pidFile}'`,
    'wait',
  ].join('\n'));
  const controller = new AbortController();
  const pending = resolveSdkPlayback('7513853095802047513', {
    ...await managedSeams(t, directory),
    env: { MUSE_SDK_PLAYBACK_BIN: helper, MUSE_SDK_CACHE: join(directory, 'cache') },
    signal: controller.signal,
  });
  for (let attempt = 0; attempt < 100 && !existsSync(pidFile); attempt++) await new Promise(resolve => setTimeout(resolve, 20));
  const grandchild = Number((await readFile(pidFile, 'utf8')).trim());
  assert.ok(Number.isSafeInteger(grandchild) && grandchild > 0);
  const alive = () => {
    try {
      process.kill(grandchild, 0);
      return true;
    } catch {
      return false;
    }
  };
  assert.equal(alive(), true);
  controller.abort();
  await assert.rejects(pending, error => error.code === 'ERR_CANCELED');
  for (let attempt = 0; attempt < 150 && alive(); attempt++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(alive(), false, 'the detached helper grandchild must be terminated with its group');
});

test('starts the helper with the scrubbed parent environment, never with credentials or DSH_ variables', async t => {
  const directory = await scratch(t);
  const secrets = {
    HONGGUO_TEST_TOKEN: 'token-value-9f31', HONGGUO_TEST_API_KEY: 'key-value-4c77', MUSE_HONGGUO_SIGN_TOKEN: 'sign-value-2b08',
    HONGGUO_TEST_PASSWORD: 'password-value-71d5', DSH_HONGGUO_TEST_FLAG: 'dsh-value-3e90',
  };
  const saved = Object.fromEntries(Object.keys({ ...secrets, HONGGUO_TEST_VISIBLE: 1 }).map(name => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  Object.assign(process.env, secrets, { HONGGUO_TEST_VISIBLE: 'visible-value' });
  const seen = join(directory, 'child-env.txt');
  const helper = await script(directory, 'env-helper.sh', [
    `env > '${seen}'`,
    `echo '${payload({ video_id: 'v1', video_list: tiers(480) })}'`,
  ].join('\n'));
  const result = await resolveSdkPlayback('7513853095802047513', {
    ...await managedSeams(t, directory), env: { MUSE_SDK_PLAYBACK_BIN: helper, MUSE_SDK_CACHE: join(directory, 'cache') },
  });
  assert.equal(result.model.video_list.length, 1);
  const environment = await readFile(seen, 'utf8');
  for (const [name, value] of Object.entries(secrets)) {
    assert.doesNotMatch(environment, new RegExp(name, 'u'), `${name} must not reach the helper`);
    assert.equal(environment.includes(value), false, `the value of ${name} must not reach the helper`);
  }
  assert.match(environment, /^HONGGUO_TEST_VISIBLE=visible-value$/mu);
  assert.match(environment, /^PATH=/mu);
});

test('runs no helper when no managed subprocess service is available', async t => {
  const directory = await scratch(t);
  const marker = join(directory, 'helper-ran');
  const helper = await script(directory, 'marker-helper.sh', [
    `echo ran > '${marker}'`,
    `echo '${payload({ video_list: tiers(480) })}'`,
  ].join('\n'));
  const seams = { ...emptySeams(directory), env: { MUSE_SDK_PLAYBACK_BIN: helper, MUSE_SDK_CACHE: join(directory, 'cache') } };
  assert.equal(await resolveSdkPlayback('7513853095802047513', seams), null);
  installSdkPlayback(seams);
  assert.equal(await globalThis[SDK_HOOK]('7513853095802047513', {}), null);
  uninstallSdkPlayback();
  assert.equal(existsSync(marker), false);
});

test('reports a helper file that cannot be started with the reviewed spawn code', async t => {
  const directory = await scratch(t);
  const notExecutable = join(directory, 'not-executable');
  await writeFile(notExecutable, '#!/bin/sh\necho hi\n');
  await chmod(notExecutable, 0o644);
  await assert.rejects(resolveSdkPlayback('7513853095802047513', {
    ...await managedSeams(t, directory), env: { MUSE_SDK_PLAYBACK_BIN: notExecutable, MUSE_SDK_CACHE: join(directory, 'cache') },
  }), error => error.code === 'SDK_SPAWN_FAILED');
});

test('keeps only the tallest rendition within the cap and never empties the source', () => {
  const model = { video_id: 'v1', video_duration: 104.662, video_list: tiers(360, 480, 540, 720, 1080) };
  const limited = limitSdkModelHeight(model, 480);
  assert.deepEqual(limited.video_list.map(row => sdkPlaybackRowSize(row)), [480]);
  assert.equal(sdkPlaybackRowSize(limited.video_list[0]), 480);
  assert.equal(limited.video_duration, 104.662);
  assert.deepEqual(limitSdkModelHeight(model, 2000).video_list.map(sdkPlaybackRowSize), [1080]);
  assert.equal(limitSdkModelHeight(model, 300), model);
  assert.equal(limitSdkModelHeight(model, null), model);
  assert.equal(limitSdkModelHeight({ video_list: [{ main_url: 'https://example.invalid/a.mp4' }] }, 480).video_list.length, 1);
  const keyed = { video_list: { a: tiers(1080)[0], b: tiers(480)[0] } };
  assert.deepEqual(Object.keys(limitSdkModelHeight(keyed, 480).video_list), ['b']);
  // Portrait clips report the long edge in vheight, so the cap follows the short edge.
  assert.equal(sdkPlaybackRowSize({ video_meta: { vwidth: 480, vheight: 854 } }), 480);
  assert.equal(sdkPlaybackRowSize({ vwidth: 1080, vheight: 1920 }), 1080);
  assert.equal(sdkPlaybackRowSize({ video_meta: { vheight: 854 } }), 854);
  assert.equal(sdkPlaybackRowSize({ quality_desc: '540p' }), 540);
  assert.equal(sdkPlaybackRowSize({ video_meta: { vhead: 720 } }), 720);
  assert.equal(sdkPlaybackRowSize({}), null);
});

test('clamps the helper deadline and resolves the per-user cache directory', () => {
  assert.equal(sdkPlaybackTimeout(undefined, {}), 90000);
  assert.equal(sdkPlaybackTimeout(undefined, { MUSE_SDK_TIMEOUT_MS: '10' }), 5000);
  assert.equal(sdkPlaybackTimeout(undefined, { MUSE_SDK_TIMEOUT_MS: '600000' }), 300000);
  assert.equal(sdkPlaybackTimeout(undefined, { MUSE_SDK_TIMEOUT_MS: '20000' }), 20000);
  assert.equal(sdkPlaybackTimeout(150, {}), 150);
  assert.match(sdkPlaybackCacheDir({ env: { MUSE_SDK_CACHE: '/tmp/hongguo-cache' }, platform: 'darwin' }), /^\/(?:private\/)?tmp\/hongguo-cache$/u);
  assert.match(sdkPlaybackCacheDir({ env: {}, platform: 'darwin' }), /hongguo-drama\/sdk-playback$/u);
  assert.match(sdkPlaybackCacheDir({ env: { XDG_CACHE_HOME: '/tmp/xdg' }, platform: 'linux' }), /^\/(?:private\/)?tmp\/xdg\/hongguo-drama\/sdk-playback$/u);
  assert.match(sdkPlaybackCacheDir({ env: { LOCALAPPDATA: 'C:\\Users\\Admin\\AppData\\Local' }, platform: 'win32' }), /hongguo-drama/u);
});

test('installs one global hook that applies the cap and disappears on uninstall', async t => {
  const directory = await scratch(t);
  const helper = await script(directory, 'hooked.sh',
    `echo '${payload({ video_id: 'v1', video_list: tiers(360, 480, 1080) })}'`);
  const seams = {
    ...await managedSeams(t, directory), env: { MUSE_SDK_PLAYBACK_BIN: helper, MUSE_SDK_CACHE: join(directory, 'cache') }, sdkMaxHeight: 480,
  };
  const first = installSdkPlayback(seams);
  const second = installSdkPlayback(seams);
  assert.equal(first, second);
  assert.equal(globalThis[SDK_HOOK], first);
  const resolved = await globalThis[SDK_HOOK]('7513853095802047513', { contentType: '1004' });
  assert.deepEqual(resolved.model.video_list.map(sdkPlaybackRowSize), [480]);
  assert.match(resolved.userAgent, /^com\.phoenix\.read/u);
  uninstallSdkPlayback();
  assert.equal(globalThis[SDK_HOOK], undefined);
  assert.equal(existsSync(join(directory, 'cache')), true);
});

test('the installed hook resolves null when the helper is missing or fails', async t => {
  const directory = await scratch(t);
  const managed = await managedSeams(t, directory);
  const hook = installSdkPlayback(managed);
  t.after(() => uninstallSdkPlayback());
  assert.equal(await globalThis[SDK_HOOK]('7513853095802047513', {}), null);
  const refusing = await script(directory, 'refuse.sh', 'exit 4');
  const failing = installSdkPlayback({ ...managed, env: { MUSE_SDK_PLAYBACK_BIN: refusing, MUSE_SDK_CACHE: join(directory, 'cache') } });
  assert.equal(failing, hook);
  assert.equal(await globalThis[SDK_HOOK]('7513853095802047513', {}), null);
  assert.equal(sdkPlaybackDiagnostics().source.level, 'env-bin');
});

test('widens the engine SDK source budget to 60s and lets the plugin publish its own', () => {
  assert.equal(sdkPlaybackBudget(undefined), 60000);
  assert.equal(sdkPlaybackBudget(1000), 5000);
  assert.equal(sdkPlaybackBudget(900000), 300000);
  assert.equal(sdkPlaybackBudget(75000), 75000);
  // The helper deadline always expires five seconds before the engine would cancel the provider.
  assert.equal(sdkPlaybackDeadline(60000, undefined, {}), 55000);
  assert.equal(sdkPlaybackDeadline(60000, 20000, {}), 20000);
  assert.equal(sdkPlaybackDeadline(20000, 90000, {}), 15000);
  assert.equal(sdkPlaybackDeadline(undefined, 150, {}), 150);
});

test('publishes the source budget for the patched engine and withdraws it on uninstall', async t => {
  const directory = await scratch(t);
  t.after(() => uninstallSdkPlayback());
  installSdkPlayback({ ...emptySeams(directory), sdkSourceBudgetMs: 70000 });
  assert.deepEqual(globalThis.__museHongguoProviderBudgets, { sdk: 70000 });
  installSdkPlayback({ ...emptySeams(directory), sdkSourceBudgetMs: 80000 });
  assert.deepEqual(globalThis.__museHongguoProviderBudgets, { sdk: 80000 });
  uninstallSdkPlayback();
  assert.equal(globalThis.__museHongguoProviderBudgets, undefined);
});

test('the built engine reaches the hook, keeps the widened budget and preserves SDK failure codes', async () => {
  const engine = await readFile(new URL('../upstream/engine.cjs', import.meta.url), 'utf8');
  assert.match(engine, /globalThis\.__museHongguoSdkPlayback/u);
  assert.doesNotMatch(engine, /hongguo-sdk-playback|src\/native\/sdk-playback\.js/u);
  const budgetLine = engine.split('\n').find(line => line.includes('providerBudgets ='));
  assert.ok(budgetLine, 'the engine keeps one per-provider budget table');
  assert.match(budgetLine, /sdk: globalThis\.__museHongguoProviderBudgets\?\.sdk \|\| [\d.e]+/u);
  assert.equal(Number(budgetLine.match(/sdk: globalThis\.__museHongguoProviderBudgets\?\.sdk \|\| ([\d.e]+)/u)[1]), 60000);
  for (const code of ['SDK_TIMEOUT', 'SDK_HELPER_FAILED', 'SDK_SPAWN_FAILED', 'SDK_INVALID_RESPONSE', 'SDK_UNAVAILABLE']) {
    assert.match(engine, new RegExp(`${code}: `, 'u'), `${code} must keep its own failure code`);
  }
  assert.match(engine, /Object\.hasOwn\(sdkMessages, code\)/u);
});

test('the pinned source installs the hook with its configured cap and budget before loading the engine', async t => {
  const { JackotomSource } = await import('../src/jackotom.js');
  const { resolveConfig } = await import('../src/config.js');
  t.after(() => uninstallSdkPlayback());
  const source = new JackotomSource(resolveConfig({ sdkMaxHeight: 480, sdkSourceBudgetMs: 70000 }));
  const engine = source.load();
  assert.equal(typeof engine.fetchPlayUrlSingle, 'function');
  assert.equal(typeof globalThis[SDK_HOOK], 'function');
  assert.deepEqual(globalThis.__museHongguoProviderBudgets, { sdk: 70000 });
});

test('the pinned source and the download client hand their subprocess service to the hook, so the helper gets no credentials', async t => {
  const { JackotomSource } = await import('../src/jackotom.js');
  const { HongguoDownloadClient } = await import('../src/client.js');
  const { resolveConfig } = await import('../src/config.js');
  const directory = await scratch(t);
  const { subprocess } = await managedSeams(t, directory);
  const saved = { token: process.env.HONGGUO_WIRING_TOKEN, bin: process.env.MUSE_SDK_PLAYBACK_BIN, cache: process.env.MUSE_SDK_CACHE };
  t.after(() => {
    uninstallSdkPlayback();
    for (const [name, value] of [['HONGGUO_WIRING_TOKEN', saved.token], ['MUSE_SDK_PLAYBACK_BIN', saved.bin], ['MUSE_SDK_CACHE', saved.cache]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const seen = join(directory, 'wired-env.txt');
  const helper = await script(directory, 'wired-helper.sh', [
    `env > '${seen}'`,
    `echo '${payload({ video_id: 'v1', video_list: tiers(480) })}'`,
  ].join('\n'));
  Object.assign(process.env, { HONGGUO_WIRING_TOKEN: 'wiring-secret-5d12', MUSE_SDK_PLAYBACK_BIN: helper, MUSE_SDK_CACHE: join(directory, 'cache') });
  const client = new HongguoDownloadClient({}, { subprocess });
  t.after(() => client.dispose());
  assert.equal(client.source.subprocess, subprocess);
  assert.equal(client.source.withQuality('720p').subprocess, subprocess);
  client.source.load();
  const resolved = await globalThis[SDK_HOOK]('7513853095802047513', {});
  assert.equal(resolved.model.video_list.length, 1);
  assert.equal((await readFile(seen, 'utf8')).includes('wiring-secret-5d12'), false);
  assert.equal(new JackotomSource(resolveConfig({})).subprocess, undefined);
});
