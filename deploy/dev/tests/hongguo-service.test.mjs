/** Verify the optional Hongguo deployment templates locally, without a server, a gateway or a request to Hongguo. */
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {resolveDownloadMcpOptions} from '../../../services/muse-accounts/download-tools.mjs';
import {loadConfig} from '../../../services/muse-download/config.mjs';

const exec = promisify(execFile);
const path = name => fileURLToPath(new URL('../hongguo/' + name, import.meta.url));
const read = name => readFile(path(name), 'utf8');
const settings = text => Object.fromEntries(text.split('\n').filter(line => /^[A-Z_]+=/u.test(line)).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));

test('the environment sample, the unit, the gateway drop-in and the reference route name the same service', async () => {
  const template = await read('hongguo.env.example'), env = settings(template);
  const unit = await read('muse-dev-hongguo.service'), gateway = await read('gateway.conf.example'), route = await read('files.nginx.example');
  const config = loadConfig(env);
  assert.equal(config.novelsOnly, false);
  assert.equal(config.novels, null, 'the drama service carries no novels');
  assert.equal(config.storage.kind, 'local');
  assert.equal(config.gate.maxActive, 1);
  assert.equal(config.jobs.dailyEpisodes, 0);
  assert.equal(config.gate.perMinute, 60);
  assert.equal(config.gate.quietMs, 60000);
  assert.equal(config.jobs.minFreeBytes, 25 * 1024 ** 3);
  assert.equal(loadConfig({...env, MUSE_DL_DAILY_EPISODES: '20'}).jobs.dailyEpisodes, 20);
  assert.equal(config.jobs.dramaNetwork, false);
  assert.equal(config.engine.plugin.sourceMode, 'public');
  assert.deepEqual(loadConfig({...env, MUSE_DL_HONGGUO_SOURCE: undefined}).engine.plugin,
    {ffmpegExecutable: env.MUSE_DL_FFMPEG, ffprobeExecutable: env.MUSE_DL_FFPROBE});
  assert.throws(() => loadConfig({...env, MUSE_DL_HONGGUO_SOURCE: 'any'}), /MUSE_DL_HONGGUO_SOURCE/u);
  assert.equal(loadConfig({...env, MUSE_DL_HONGGUO_NETWORK: 'on'}).jobs.dramaNetwork, true);
  assert.throws(() => loadConfig({...env, MUSE_DL_HONGGUO_NETWORK: 'typo'}), /MUSE_DL_HONGGUO_NETWORK/u);
  assert.equal(env.MUSE_DL_DATA_DIR, '/var/lib/muse-dev-hongguo');
  assert.equal(env.MUSE_DL_PUBLIC_BASE, 'http://127.0.0.1:' + env.MUSE_DL_FILES_PORT);
  assert.ok(template.includes('# MUSE_DL_PUBLIC_BASE=https://dev.muse.aigc-pipeline.cn/hongguo-files'));
  assert.equal(env.MUSE_DL_ENGINE_DIR, '/opt/muse/dev/hongguo/runtime/muse-hongguo-download');
  assert.equal(env.MUSE_DL_SUBPROCESS_MODULE, '/opt/muse/dev/hongguo/runtime/node_modules/@deepseek-ai/dsh-subprocess-local/lib/index.js');
  for (const name of ['HOME', 'XDG_CACHE_HOME']) assert.ok(env[name].startsWith(env.MUSE_DL_DATA_DIR), name + ' stays inside the private state directory');
  assert.ok(!/SECRET|TOKEN|PASSWORD|ACCESS_KEY|COOKIE/u.test(template), 'the sample names no credential setting');

  // As installed the unit reaches loopback only and runs as a user of its own, which the watch for other downloads needs.
  assert.ok(unit.includes('IPAddressDeny=any') && unit.includes('IPAddressAllow=localhost'));
  assert.ok(unit.includes('User=muse-dev-hongguo\n') && unit.includes('Group=muse-dev-hongguo\n'));
  assert.ok(unit.includes('StateDirectory=' + env.MUSE_DL_DATA_DIR.replace('/var/lib/', '') + '\n'));
  assert.ok(env.MUSE_DL_SOCKET.startsWith('/run/' + /RuntimeDirectory=(\S+)/u.exec(unit)[1] + '/'));
  assert.ok(unit.includes('EnvironmentFile=/etc/muse-dev/hongguo.env\n'));
  assert.ok(unit.includes('ExecStartPost=/usr/bin/python3 -I -B /opt/muse/dev/hongguo/current/deploy/dev/hongguo/ready.py\n'));
  assert.ok(!/ProtectProc|ProcSubset/u.test(unit), 'other users\' processes stay visible to the watch for other downloads');

  // Dramas get their own gateway setting; the novel service keeps the shared one.
  assert.ok(gateway.includes('Environment=MUSE_HONGGUO_DOWNLOAD_SOCKET=' + env.MUSE_DL_SOCKET + '\n'));
  assert.ok(!gateway.includes('MUSE_DOWNLOAD_SOCKET='));
  assert.ok(gateway.includes('After=muse-dev-hongguo.service') && gateway.includes('SupplementaryGroups=muse-dev-hongguo'));
  assert.deepEqual(resolveDownloadMcpOptions({MUSE_HONGGUO_DOWNLOAD_SOCKET: env.MUSE_DL_SOCKET}), {socket: env.MUSE_DL_SOCKET});

  assert.ok(route.includes('location ^~ /hongguo-files/f/ {'));
  assert.ok(route.includes('proxy_pass http://127.0.0.1:' + env.MUSE_DL_FILES_PORT + '/f/;'));
  for (const check of ['if ($ssl_server_name != dev.muse.aigc-pipeline.cn)', 'if ($host != dev.muse.aigc-pipeline.cn)',
    'if ($request_uri !~ "^/hongguo-files/f/[A-Za-z0-9_-]+[.][A-Za-z0-9_-]{43}$")', 'error_log /dev/null crit;',
    'proxy_pass_request_headers off;', 'proxy_set_header Range $http_range;', 'proxy_next_upstream off;',
    'add_header Referrer-Policy "no-referrer" always;']) assert.ok(route.includes(check), check);
  assert.ok(route.includes('access_log off;') && route.includes('proxy_cache off;') && route.includes('limit_except GET { deny all; }'));
});

test('the readiness check passes only for a service that reports a drama engine and no novels', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'hg-')), socket = join(directory, 's');
  let answer;
  const server = createServer((request, response) => {
    response.writeHead(answer.status ?? 200, {'content-type': 'application/json'});
    response.end(JSON.stringify(answer.body));
  });
  await new Promise(resolve => server.listen(socket, resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(directory, {recursive: true, force: true}); });
  const novels = enabled => ({novels: {version: 1, enabled, chapterPagination: false, sourceBlocked: false}});
  const ready = () => exec('python3', ['-I', '-B', path('ready.py')], {env: {MUSE_DL_SOCKET: socket}}).then(() => true, () => false);

  answer = {body: {ok: true, engine: '8.5.0@d71d647205', capabilities: novels(false)}};
  assert.equal(await ready(), true);
  for (const body of [{ok: true, capabilities: novels(false)}, {ok: true, engine: '', capabilities: novels(false)}, {ok: false, engine: '8.5.0@d71d647205', capabilities: novels(false)},
    {ok: true, mode: 'novels', engine: '8.5.0@d71d647205', capabilities: novels(false)}, {ok: true, engine: '8.5.0@d71d647205', capabilities: novels(true)}]) {
    answer = {body};
    assert.equal(await ready(), false, JSON.stringify(body));
  }
  answer = {status: 503, body: {ok: true, engine: '8.5.0@d71d647205', capabilities: novels(false)}};
  assert.equal(await ready(), false);
});
