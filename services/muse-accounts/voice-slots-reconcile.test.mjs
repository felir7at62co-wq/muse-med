/** Busy-refusal details and the stale submitted-registration check against a fake 剧变 audio list. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readdir, readFile, writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createVoiceSlots, createJubianVoiceVerifier, resolveVoiceSlotOptions} from './voice-slots.mjs';

const slot = {script_id: 42, character_id: 'li-jun', voice_period_id: 'adult', operation_key: 'original-registration'};
const base = {script_id: 42, character_id: 'li-jun', voice_period_id: 'adult'};
const minute = 60000, own = 30 * minute, others = 24 * 60 * minute;
const tag = value => `⟦muse-voice:v1:${Buffer.from(JSON.stringify([value.script_id, value.character_id, value.voice_period_id])).toString('base64url')}⟧`;
const row = (id, name = `李军成年 ${tag(slot)}`, extra = {}) => ({id, scriptId: 42, assetType: 4, delFlag: '0', hsAssetStatus: 'Active',
  assetName: name, assetUrl: `https://media.test/${id}.wav`, ...extra});

async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'muse-voice-reconcile-')); t.after(() => rm(root, {recursive: true, force: true}));
  const clock = {value: 1000}, logs = [], provider = {rows: [], lists: [], verifies: []};
  const configuration = {root, now: () => clock.value, reservationLeaseMs: 1000, lockWaitMs: 500, lockPollMs: 1, log: line => logs.push(line),
    verifyProject: async () => {},
    verifyAsset: async ({token, assetId}) => {
      provider.verifies.push({token, assetId});
      return provider.detail ? provider.detail(assetId) : provider.rows.find(value => value.id === assetId) ?? null;
    },
    listAudioAssets: async value => {
      provider.lists.push(value);
      await provider.during?.();
      if (provider.error) throw provider.error;
      return provider.page ? provider.page(value)
        : {rows: provider.rows.slice((value.pageNum - 1) * value.pageSize, value.pageNum * value.pageSize), total: provider.rows.length};
    }, ...options};
  const service = createVoiceSlots(configuration); await service.ready();
  const request = (owner, action, values = {}) => service.request(owner, `${owner}-token`, {...slot, action, ...values});
  const current = async () => join(root, (await readdir(root)).find(name => name.endsWith('.json') && !name.startsWith('retired-')));
  const retired = async () => (await readdir(root)).filter(name => name.startsWith('retired-'));
  const receipt = async () => JSON.parse(await readFile(await current(), 'utf8'));
  return {root, clock, logs, provider, service, request, current, retired, receipt, restart: () => createVoiceSlots(configuration)};
}
async function stuck(f) {
  const claim = await f.request('alice', 'acquire'), lease = {lease_id: claim.lease_id};
  await f.request('alice', 'start', lease); return lease;
}

test('busy refusals report since when, whose, and when a retry checks 剧变, never another account\'s operation key', async t => {
  const f = await fixture(t), claim = await f.request('alice', 'acquire');
  assert.deepEqual(await f.request('bob', 'acquire', {operation_key: 'bob-key'}),
    {...base, state: 'busy', blocking_state: 'reserved', blocked_since: 1000, same_account: false});
  assert.deepEqual(await f.request('alice', 'acquire', {operation_key: 'second-key'}),
    {...base, state: 'busy', blocking_state: 'reserved', blocked_since: 1000, same_account: true, blocking_operation_key: 'original-registration'});
  f.clock.value = 1500; await f.request('alice', 'start', {lease_id: claim.lease_id});
  assert.deepEqual(await f.request('bob', 'acquire', {operation_key: 'bob-key'}),
    {...base, state: 'busy', blocking_state: 'submitted', blocked_since: 1500, same_account: false, reconcile_after: 1500 + others});
  assert.deepEqual(await f.request('alice', 'acquire', {operation_key: 'second-key'}),
    {...base, state: 'busy', blocking_state: 'submitted', blocked_since: 1500, same_account: true, blocking_operation_key: 'original-registration', reconcile_after: 1500 + own});
  assert.equal(f.provider.lists.length, 0);

  const unchecked = await fixture(t, {listAudioAssets: undefined}); await stuck(unchecked);
  unchecked.clock.value = 1000 + others;
  assert.deepEqual(await unchecked.request('bob', 'acquire', {operation_key: 'bob-key'}),
    {...base, state: 'busy', blocking_state: 'submitted', blocked_since: 1000, same_account: false});
  assert.equal(unchecked.provider.lists.length, 0); assert.deepEqual(unchecked.logs, []);
});

test('one verified 剧变 asset settles a stale registration as ready: own account after 30 minutes, others after 24 hours', async t => {
  for (const [owner, age] of [['alice', own], ['bob', others]]) {
    const f = await fixture(t), lease = await stuck(f);
    f.provider.rows = [row(61, '旁白'), row(51), row(62, `李军童年 ${tag({...slot, voice_period_id: 'child'})}`)];
    for (const early of owner === 'bob' ? [own, others - 1] : [own - 1]) {
      f.clock.value = 1000 + early;
      assert.equal((await f.request(owner, 'acquire', {operation_key: 'later-key'})).state, 'busy', `${owner} at ${early}`);
    }
    assert.equal(f.provider.lists.length, 0, owner);
    f.clock.value = 1000 + age;
    const settled = await f.request(owner, 'acquire', {operation_key: 'later-key'});
    assert.equal(settled.state, 'ready'); assert.equal(settled.asset.asset_id, 51); assert.equal(settled.lease_id, undefined);
    assert.deepEqual(f.provider.lists.map(value => [value.token, value.scriptId, value.pageNum, value.pageSize]), [[`${owner}-token`, 42, 1, 100]]);
    assert.deepEqual(f.provider.verifies, [{token: `${owner}-token`, assetId: 51}]);
    const saved = await f.receipt();
    assert.deepEqual([saved.state, saved.asset_id, saved.owner_account_id, saved.operation_key, saved.updated_at], ['ready', 51, 'alice', 'original-registration', 1000 + age]);
    assert.equal(f.logs.length, 1); assert.match(f.logs[0], /^\[muse-voice\] .*settled as ready with asset 51/);
    assert.equal((await f.request('alice', 'complete', {...lease, asset_id: 51})).asset.asset_id, 51);
    assert.deepEqual(await f.retired(), []);
  }
});

test('no matching 剧变 asset retires the original operation as abandoned and reserves the slot for the caller', async t => {
  const f = await fixture(t), lease = await stuck(f);
  f.provider.rows = [row(61, '旁白'), row(62, `周叔 ${tag({...slot, character_id: 'zhou'})}`), row(51, undefined, {delFlag: '1'})];
  f.clock.value = 1000 + others;
  const claim = await f.request('bob', 'acquire', {operation_key: 'bob-key'});
  assert.equal(claim.state, 'reserved'); assert.equal(claim.owner_operation, true);
  const [retiredName] = await f.retired();
  const archived = JSON.parse(await readFile(join(f.root, retiredName), 'utf8'));
  assert.deepEqual([archived.state, archived.abandoned_at, archived.owner_account_id, archived.operation_key], ['submitted', 1000 + others, 'alice', 'original-registration']);
  assert.equal(f.logs.length, 1); assert.match(f.logs[0], /^\[muse-voice\] .*retired as abandoned/); assert.doesNotMatch(f.logs[0], /-token|li-jun|李军|旁白/);
  await assert.rejects(f.request('alice', 'complete', {...lease, asset_id: 51}), {code: 'operation_retired'});
  await assert.rejects(f.request('alice', 'acquire'), {code: 'operation_retired'});
  const restarted = f.restart(); await restarted.ready();
  await assert.rejects(restarted.request('alice', 'alice-token', {...slot, ...lease, action: 'start'}), {code: 'operation_retired'});
  const next = {operation_key: 'bob-key', lease_id: claim.lease_id};
  assert.equal((await restarted.request('bob', 'bob-token', {...slot, ...next, action: 'start'})).started_now, true);
  f.provider.rows = [row(52)];
  assert.equal((await f.request('bob', 'complete', {...next, asset_id: 52})).asset.asset_id, 52);
});

test('a release interrupted after retiring the original operation finishes on the next check and keeps the first record', async t => {
  const f = await fixture(t); await stuck(f); f.clock.value = 1000 + others;
  const file = await f.current(), original = await readFile(file, 'utf8');
  await f.request('bob', 'acquire', {operation_key: 'bob-key'});
  const [retiredName] = await f.retired(), archived = await readFile(join(f.root, retiredName), 'utf8');
  await writeFile(file, original);
  f.clock.value += minute;
  assert.equal((await f.request('carol', 'acquire', {operation_key: 'carol-key'})).state, 'reserved');
  assert.deepEqual(await f.retired(), [retiredName]); assert.equal(await readFile(join(f.root, retiredName), 'utf8'), archived);
});

test('several, failed or unclear matches, unreadable lists, read failures and unverified assets change nothing', async t => {
  const f = await fixture(t); await stuck(f); f.clock.value = 1000 + others;
  const before = await f.receipt();
  const scenarios = [
    ['several matches', p => { p.rows = [row(51), row(52)]; }],
    ['failed status', p => { p.rows = [row(51, undefined, {hsAssetStatus: 'Failed'})]; }],
    ['failure reason', p => { p.rows = [row(51, undefined, {hsAssetStatus: undefined, failReason: 'transcode'})]; }],
    ['contradictory deletion flags', p => { p.rows = [row(51, undefined, {delFlag: '0', deleted: true})]; }],
    ['read failure', p => { p.error = Object.assign(Error('upstream'), {status: 503, code: 'provider_unavailable'}); }],
    ['total larger than the rows', p => { p.page = () => ({rows: [row(61, '旁白')], total: 3}); }],
    ['row of another project', p => { p.rows = [row(61, '旁白', {scriptId: 43})]; }],
    ['repeated row', p => { p.rows = [row(61, '旁白'), row(61, '旁白')]; }],
    ['more than 20 pages', p => { p.page = ({pageNum, pageSize}) => ({rows: Array.from({length: pageSize}, (_, index) => row(pageNum * 1000 + index + 1, '旁白')), total: 2001}); }],
    ['exact read shows deletion', p => { p.rows = [row(51)]; p.detail = id => ({...row(id), delFlag: 1}); }],
    ['exact read is empty', p => { p.rows = [row(51)]; p.detail = () => null; }],
  ];
  for (const [label, arrange] of scenarios) {
    Object.assign(f.provider, {rows: [], error: undefined, page: undefined, detail: undefined}); arrange(f.provider);
    const lists = f.provider.lists.length, answer = await f.request('bob', 'acquire', {operation_key: 'bob-key'});
    assert.equal(answer.state, 'busy', label); assert.equal(answer.blocking_state, 'submitted', label); assert.equal(answer.reconcile_after, 1000 + others, label);
    assert.deepEqual(await f.receipt(), before, label); assert.deepEqual(await f.retired(), [], label);
    assert.match(f.logs.at(-1), /^\[muse-voice\] .*: unchanged, /, label);
    if (label === 'more than 20 pages') assert.equal(f.provider.lists.length - lists, 20);
  }
  assert.equal(f.logs.length, scenarios.length);
});

test('a receipt that changes while 剧变 is read is never overwritten', async t => {
  const f = await fixture(t), lease = await stuck(f); f.clock.value = 1000 + others;
  f.provider.detail = id => row(id);
  f.provider.during = async () => { f.provider.during = undefined; await f.request('alice', 'complete', {...lease, asset_id: 51}); };
  const answer = await f.request('bob', 'acquire', {operation_key: 'bob-key'});
  assert.equal(answer.state, 'ready'); assert.equal(answer.asset.asset_id, 51);
  assert.equal((await f.receipt()).operation_key, 'original-registration'); assert.deepEqual(await f.retired(), []);

  const g = await fixture(t); await stuck(g); g.clock.value = 1000 + others;
  g.provider.during = async () => {
    g.provider.during = undefined;
    const file = await g.current(); await writeFile(file, JSON.stringify({...JSON.parse(await readFile(file, 'utf8')), updated_at: 500}));
  };
  const blocked = await g.request('bob', 'acquire', {operation_key: 'bob-key'});
  assert.equal(blocked.state, 'busy'); assert.equal(blocked.blocked_since, 500);
  assert.equal((await g.receipt()).updated_at, 500); assert.deepEqual(await g.retired(), []);
  assert.match(g.logs.at(-1), /unchanged, the receipt changed during the check/);
});

test('a receipt pinned by registration_sha256 matches the untagged name and URL fingerprint', async t => {
  const plain = row(51, '少主童年');
  const identity = 'sha256:' + createHash('sha256').update(JSON.stringify({name: plain.assetName, url: plain.assetUrl})).digest('hex');
  const f = await fixture(t), claim = await f.request('alice', 'acquire', {registration_sha256: identity});
  await f.request('alice', 'start', {lease_id: claim.lease_id}); f.clock.value = 1000 + own;
  f.provider.rows = [plain, row(54, '无地址', {assetUrl: undefined})];
  assert.equal((await f.request('alice', 'acquire', {operation_key: 'later-key'})).state, 'busy');
  assert.match(f.logs.at(-1), /unchanged, unreadable audio row/);
  f.provider.rows = [row(52), {...plain, id: 53, assetUrl: 'https://media.test/other.wav'}, plain];
  const settled = await f.request('alice', 'acquire', {operation_key: 'later-key'});
  assert.equal(settled.state, 'ready'); assert.equal(settled.asset.asset_id, 51); assert.equal(settled.asset.registration_sha256, identity);
});

test('stale ages come from MUSE_VOICE_SLOTS_STALE_OWN_MS and MUSE_VOICE_SLOTS_STALE_OTHERS_MS as positive whole milliseconds', async t => {
  const root = await mkdtemp(join(tmpdir(), 'muse-voice-config-')); t.after(() => rm(root, {recursive: true, force: true}));
  const readers = {verifyProject: async () => {}, verifyAsset: async () => null};
  const defaults = resolveVoiceSlotOptions({MUSE_VOICE_SLOTS_DIR: root});
  assert.deepEqual([defaults.staleOwnMs, defaults.staleOthersMs], [1800000, 86400000]);
  const configured = resolveVoiceSlotOptions({MUSE_VOICE_SLOTS_DIR: root, MUSE_VOICE_SLOTS_STALE_OWN_MS: '60000', MUSE_VOICE_SLOTS_STALE_OTHERS_MS: '120000'});
  assert.deepEqual([configured.staleOwnMs, configured.staleOthersMs], [60000, 120000]);
  await createVoiceSlots({...configured, ...createJubianVoiceVerifier({timeoutMs: configured.timeoutMs})}).ready();
  for (const name of ['MUSE_VOICE_SLOTS_STALE_OWN_MS', 'MUSE_VOICE_SLOTS_STALE_OTHERS_MS']) {
    for (const value of ['0', '-1', '1.5', 'soon', '', '9007199254740993']) {
      assert.throws(() => createVoiceSlots({...resolveVoiceSlotOptions({MUSE_VOICE_SLOTS_DIR: root, [name]: value}), ...readers}), /configuration/, `${name}=${value}`);
    }
  }
  assert.throws(() => createVoiceSlots({root, ...readers, listAudioAssets: 'list'}), /configuration/);
  const f = await fixture(t, {staleOwnMs: 60000, staleOthersMs: 120000}); await stuck(f);
  f.provider.rows = [row(51)]; f.clock.value = 1000 + 120000 - 1;
  assert.equal((await f.request('bob', 'acquire', {operation_key: 'bob-key'})).reconcile_after, 1000 + 120000);
  f.clock.value = 1000 + 120000;
  assert.equal((await f.request('bob', 'acquire', {operation_key: 'bob-key'})).state, 'ready');
});

test('the audio list reader sends one allowed read-only GET and accepts only a page with rows and a total', async () => {
  const calls = []; let body = {code: 200, total: 1, rows: [row(51)]};
  const verifier = createJubianVoiceVerifier({fetcher: async (url, options) => { calls.push({url, options}); return new Response(JSON.stringify(body)); }});
  assert.deepEqual(await verifier.listAudioAssets({token: 'private-token', scriptId: 42, pageNum: 2, pageSize: 100}), {rows: [row(51)], total: 1});
  assert.equal(calls[0].url, 'https://web.jubianai.net/prod-api/aigc/asset/list?scriptId=42&assetType=4&isParent=1&pageNum=2&pageSize=100');
  assert.deepEqual([calls[0].options.method, calls[0].options.redirect, calls[0].options.headers.authorization], ['GET', 'error', 'Bearer private-token']);
  body = {code: 200, data: {total: 0, rows: []}};
  assert.deepEqual(await verifier.listAudioAssets({token: 'private-token', scriptId: 42, pageNum: 1, pageSize: 100}), {rows: [], total: 0});
  for (const value of [{code: 200, rows: []}, {code: 200, total: '1', rows: []}, {code: 200, total: 1, rows: {}}, {code: 200, data: null}]) {
    body = value; await assert.rejects(verifier.listAudioAssets({token: 'private-token', scriptId: 42, pageNum: 1, pageSize: 100}), {status: 503, code: 'provider_unavailable'});
  }
  body = {code: 401, msg: 'expired'};
  await assert.rejects(verifier.listAudioAssets({token: 'private-token', scriptId: 42, pageNum: 1, pageSize: 100}), error => error.status === 403 && !error.message.includes('private-token'));
  const sent = calls.length;
  await assert.rejects(verifier.listAudioAssets({token: 'private-token', scriptId: 0, pageNum: 1, pageSize: 100}), /outside the allowed Jubian reads/);
  assert.equal(calls.length, sent);
});
