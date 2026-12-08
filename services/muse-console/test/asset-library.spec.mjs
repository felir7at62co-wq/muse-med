/** Exercise the asset gallery and its attachments through the signed-in console. */
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openAssetLibraryFile} from '../asset-library-file.mjs';
import {assetLibraryGroups} from '../asset-library-groups.mjs';
import {CHARACTER_PREFIXES, characterImageUrl} from '../characters.mjs';
import {createConsole, STATE_SCHEMAS} from '../server.mjs';
import {SourceError} from '../sources.mjs';
import {formSecret, openState} from '../state.mjs';

const base = '/console';
const account = {id: 'reader', name: 'Reader'};

async function serve(t, sources) {
  const state = openState(':memory:', {schemas: STATE_SCHEMAS});
  let server;
  t.after(async () => {
    try {
      if (server?.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    } finally {
      state.close();
    }
  });
  const app = createConsole({
    config: {basePath: base, loginPath: '/account', roles: {owner: 'owner', admins: []}},
    gateway: {viewer: async cookie => cookie === 'fixture=reader' ? {state: 'signed-in', session: 'reader', account} : {state: 'anonymous'}},
    state, secret: formSecret(state), sources, org: {current: () => ({members: [account], organization: {departments: []}})},
    records: () => null, prices: {cost: () => null}, segments: {version: 'fixture', undecided: 'Unassigned', segments: []},
  });
  server = createServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (path, {signedIn = true, method = 'GET'} = {}) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method, headers: signedIn ? {cookie: 'fixture=reader'} : {}, redirect: 'manual', signal: AbortSignal.timeout(10_000),
  });
}

test('standalone default and bookmarked asset views show all manifest rows in order and protect linked media', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-asset-library-test-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+k3f0AAAAASUVORK5CYII=', 'base64');
  const portraits = Array.from({length: 6}, (_, index) => ({
    label: '人物原图 ' + (index + 1), url: 'portrait-' + index + '.png',
    ...(index === 0 ? {thumb: 'preview.jpg',sourceKey: CHARACTER_PREFIXES.ancient + 'catalog-match/metadata.json'} : {}),
  }));
  const note = {label: '手绘备注', thumb: 'preview.jpg', url: 'note.png'};
  const rows = [
    {id: 'record-b', tags: ['都市', '悬疑'], images: portraits, text: '街角 <雨夜>', notes: [note]},
    {id: 'record-a', tags: ['古风'], images: [portraits[0]], text: '月下候人', notes: []},
  ];
  const manifest = join(dir, 'library.json');
  await Promise.all([
    writeFile(manifest, JSON.stringify({rows})), writeFile(join(dir, 'preview.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9])),
    ...[...portraits, note].map(image => writeFile(join(dir, image.url), png)),
  ]);
  const library = await openAssetLibraryFile(manifest, base);
  const [first] = await library.rows();
  const request = await serve(t, {assetLibrary: library});
  for (const query of ['', '?tab=refs&c=urban&from=24']) {
    const response = await request(base + '/assets' + query);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.deepEqual([...html.matchAll(/<article[^>]* data-asset-row="([^"]+)"/gu)].map(match => match[1]), ['record-b', 'record-a']);
    assert.match(html, /<h1 data-asset-title>人物参考<\/h1>/u);
    assert.doesNotMatch(html, /data-asset-category="reference"|>其他<\/button>/u);
    assert.doesNotMatch(html, /<table\b|class="asset-tags"/u);
    assert.match(html, /街角 &lt;雨夜&gt;/u);
    const firstRow = html.match(/<article[^>]* data-asset-row="record-b"[^>]*>([\s\S]*?)<\/article>/u)[1];
    assert.doesNotMatch(firstRow, /data-extra|data-asset-expand|\shidden\b/u);
    const images = [...firstRow.matchAll(/<img\b[^>]*>/gu)].map(([img]) => ({
      url: img.match(/\bsrc="([^"]+)"/u)?.[1], label: img.match(/\balt="([^"]+)"/u)?.[1],
    }));
    const expected = [...first.images, ...first.notes];
    assert.deepEqual(images, expected.map(({thumb, url, label}) => ({url: thumb || url, label})));
    assert.deepEqual([...firstRow.matchAll(/<a\b[^>]*\bhref="([^"]+)"/gu)].map(match => match[1]), expected.map(image => image.url));
    assert.doesNotMatch(html, /href="[^"]*assets\?[^"]*(?:tab=refs|c=)/u);
    assert.match(html, /src="\/console\/assets\/asset-library\.js/u);
  }
  for (const image of [first.images[0], first.notes[0]]) {
    assert.equal((await request(image.url, {signedIn: false})).status, 401);
    const response = await request(image.url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
    const head = await request(image.url, {method: 'HEAD'});
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(png.length));
  }
  assert.equal((await request(base + '/asset-library/media/missing.png')).status, 404);
  assert.equal((await request(base + '/assets', {signedIn: false})).status, 401);
});

test('the next complete catalog read reflects TOS image and tag changes, additions and deletions in the imported layout', async t => {
  const prefix = CHARACTER_PREFIXES.urban;
  const attachment = id => ({label: id, sourceKey: prefix + id + '/metadata.json', url: '/copy/' + id + '.png', thumb: '/copy/' + id + '-small.png'});
  const local = {url: '/copy/local.png', label: '本地附图'};
  const note = {url: '/copy/note.png', label: '备注附件'};
  const records = [
    {id: 'group', tags: ['旧标签'], text: '飞书说明', images: [attachment('b'), attachment('a')], notes: [note]},
    {id: 'deleted-group', tags: ['存档'], text: '原说明', images: [attachment('c')], notes: [note]},
    {id: 'local-group', tags: ['本地'], text: '', images: [local], notes: []},
    {id: 'notes-only', tags: [], text: '独立备注', images: [], notes: [note]},
  ];
  const character = (id, file, tag) => ({id, imageKey: prefix + id + '/' + file, tags: [tag], era: [], appearance: []});
  let current = [character('a', 'first.png', '甜宠'), character('b', 'second.png', '萌宝'), character('c', 'third.png', '古装')];
  const characters = {async page(collection) { return {items: collection === 'urban' ? current : [], next: null, truncated: false}; }};
  const request = await serve(t, {assetLibrary: {rows: async () => records}, characters});
  const group = html => html.match(/<article[^>]* data-asset-row="group"[^>]*>[\s\S]*?<\/article>/u)[0];
  const imageUrls = html => {
    const cell = group(html).match(/<div data-column="images">([\s\S]*?)<\/div><\/div>/u)[1];
    return [...cell.matchAll(/<a\b[^>]*\bhref="([^"]+)"/gu)].map(match => match[1].split('?')[0]);
  };
  const first = await (await request(base + '/assets')).text();
  assert.match(first, /<h2 id="asset-group-kids">萌宝<\/h2>/u);
  assert.deepEqual(imageUrls(first), [characterImageUrl(current[1].imageKey), characterImageUrl(current[0].imageKey)]);
  assert.match(first, /data-asset-row="deleted-group"/u);
  assert.match(group(first), /甜宠/u);
  assert.match(group(first), /萌宝/u);
  assert.doesNotMatch(group(first), /旧标签|\/copy\/(?:a|b)(?:-small)?\.png/u);
  current = [character('a', 'revised.webp', '仿真人'), character('new', 'new.png', '上新')];
  const second = await (await request(base + '/assets')).text();
  assert.deepEqual(imageUrls(second), [characterImageUrl(current[0].imageKey)]);
  assert.match(group(second), /仿真人/u);
  assert.match(group(second), /飞书说明/u);
  assert.match(group(second), /\/copy\/note\.png/u);
  assert.doesNotMatch(second, /data-asset-row="deleted-group"|旧标签|first\.png|second\.png|third\.png|萌宝/u);
  assert.match(second, /\/new\/new\.png/u);
  assert.match(second, /data-asset-row="local-group"/u);
  assert.match(second, /data-asset-row="notes-only"/u);
  assert.match(second, /\/copy\/local\.png/u);
  assert.equal([...second.matchAll(/<article[^>]* data-asset-row=/gu)].length, 4);
});

test('a failed TOS page leaves the characters already read from both prefixes in the gallery', async t => {
  const records = ['ancient', 'urban'].map(collection => ({
    id: 'cached-' + collection, tags: [], text: '', notes: [],
    images: [{label: '备份', sourceKey: CHARACTER_PREFIXES[collection] + 'uncertain/metadata.json', url: '/copy/' + collection + '.png'}],
  }));
  const characters = {async page(collection, {from}) {
    if (collection === 'ancient' && from === 1) throw new SourceError('unavailable', 503);
    assert.equal(from, 0);
    const id = collection === 'ancient' ? 'palace-actor' : 'city-actor';
    return {items: [{id, imageKey: CHARACTER_PREFIXES[collection] + id + '/portrait.jpg', tags: ['配角'], era: [], appearance: []}],
      next: collection === 'ancient' ? 1 : null, truncated: false};
  }};
  const request = await serve(t, {characters, assetLibrary: {rows: async () => records}});
  const response = await request(base + '/assets?part=asset-library');
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.equal([...html.matchAll(/<article[^>]* data-asset-row=/gu)].length, 3);
  assert.match(html, /data-asset-row="cached-ancient"/u);
  assert.doesNotMatch(html, /data-asset-row="cached-urban"/u);
  assert.match(html, /alt="palace-actor"/u);
  assert.match(html, /alt="city-actor"/u);
  assert.match(html, /部分资产记录未能读取/u);
});

test('a non-advancing continuation keeps the first page and marks the catalog incomplete', async t => {
  const calls=[];
  const characters={async page(collection,{from}) {
    calls.push([collection,from]);
    const items=collection==='urban'?[{id:'retained',imageKey:CHARACTER_PREFIXES.urban+'retained/image.png',tags:[],era:[],appearance:[]}]:[];
    return {items,next:items.length?0:null,truncated:false};
  }};
  const request=await serve(t,{characters});
  const response=await request(base+'/assets');
  assert.equal(response.status,200);
  const html=await response.text();
  assert.match(html,/alt="retained"/u);
  assert.match(html,/部分资产记录未能读取/u);
  assert.deepEqual(calls,[['ancient',0],['urban',0]]);
});

test('live groups need no local copy and a failed read preserves only previously observed cloud membership', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'muse-cloud-layout-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const prefix = CHARACTER_PREFIXES.urban;
  const attachment = {label: '库图', sourceKey: prefix + 'actor/metadata.json', thumb: 'old-thumb.png'};
  const manifest = join(directory, 'layout.json');
  await writeFile(manifest, JSON.stringify({rows: [{id:'group', tags:[], text:'排版说明', notes:[], images:[attachment]}]}));
  const assetLibrary = await openAssetLibraryFile(manifest, base, {cloudBacked: true});
  const actor = {id:'actor', imageKey:prefix+'actor/portrait.png', tags:['萌宝'], era:[], appearance:[]};
  let current = [actor];
  let unavailable = false;
  const characters = {async page(collection) {
    if (collection === 'urban' && unavailable) throw new SourceError('unavailable', 503);
    return {items:collection === 'urban' ? current : [], next:null, truncated:false};
  }};
  const request = await serve(t, {assetLibrary, characters});
  const path = base + '/assets?part=asset-library';
  assert.equal((await request(path, {signedIn:false})).status, 401);
  const initial = await (await request(path)).text();
  assert.match(initial, /data-sync-ms="30000"/u);
  assert.doesNotMatch(initial, /<!doctype/iu);
  assert.match(initial, /actor\/portrait\.png/u);
  unavailable = true;
  const stale = await (await request(path)).text();
  assert.match(stale, /actor\/portrait\.png/u);
  assert.match(stale, /部分资产记录未能读取/u);
  unavailable = false;
  current = [];
  assert.doesNotMatch(await (await request(path)).text(), /data-asset-row="group"/u);
  unavailable = true;
  assert.doesNotMatch(await (await request(path)).text(), /data-asset-row="group"/u);
});

test('audience groups follow the record tags across mixed and untagged character references', () => {
  const row = (id, tags, images) => ({id, tags, images});
  const groups = assetLibraryGroups([
    row('male-in-female-story', ['女频', '萌宝'], [{gender: 'male'}]),
    row('known-female', [], [{gender: 'female'}]),
    row('female-in-male-story', ['男频'], [{gender: 'female'}]),
    row('child-theme', ['萌宝'], [{gender: 'male'}]),
    row('legacy-male', [], [{sourceKey: CHARACTER_PREFIXES.ancient + 'char_3d_0006/metadata.json'}]),
  ]);
  assert.deepEqual(groups.map(({title, rows}) => [title, rows.map(record => record.id)]), [
    ['萌宝', ['child-theme']],
    ['女频', ['male-in-female-story']],
    ['男频', ['female-in-male-story']],
    ['', ['known-female', 'legacy-male']],
  ]);
});
