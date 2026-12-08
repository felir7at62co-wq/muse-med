/** Exercise the asset gallery and its attachments through the signed-in console. */
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openAssetLibraryFile} from '../asset-library-file.mjs';
import {addRecord} from '../asset-library-store.mjs';
import {assetLibraryGroups} from '../asset-library-groups.mjs';
import {CHARACTER_PREFIXES, characterImageUrl} from '../characters.mjs';
import {createConsole, STATE_SCHEMAS} from '../server.mjs';
import {SourceError} from '../sources.mjs';
import {formToken} from '../forms.mjs';
import {formSecret, openState} from '../state.mjs';

const base = '/console';
const account = {id: 'reader', name: 'Reader'};
const owner = {id: 'owner', name: 'Owner'};
const accounts = {reader: account, owner};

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
  const secret = formSecret(state);
  const app = createConsole({
    config: {basePath: base, loginPath: '/account', roles: {owner: 'owner', admins: []}},
    gateway: {viewer: async cookie => accounts[cookie?.slice('fixture='.length)] ? {state: 'signed-in', session: cookie.slice('fixture='.length), account: accounts[cookie.slice('fixture='.length)]} : {state: 'anonymous'}},
    state, secret, sources, org: {current: () => ({members: [account, owner], organization: {departments: []}})},
    records: () => null, prices: {cost: () => null}, segments: {version: 'fixture', undecided: 'Unassigned', segments: []},
  });
  server = createServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const request = (path, {signedIn = true, method = 'GET', as = 'reader'} = {}) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method, headers: signedIn ? {cookie: 'fixture=' + as} : {}, redirect: 'manual', signal: AbortSignal.timeout(10_000),
  });
  // A form as the page sends it: the token is the one the console gives that session.
  request.post = (path, fields, {as = 'reader'} = {}) => fetch(`http://127.0.0.1:${server.address().port}${base}${path}`, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000),
    headers: {cookie: 'fixture=' + as, 'content-type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({csrf: formToken(secret, as), ...fields}),
  });
  request.state = state;
  return request;
}

const urbanKey = CHARACTER_PREFIXES.urban + 'actor/portrait.png';
const ref = index => 'go_' + '3'.repeat(24) + '_' + index;
const put = (state, id, fields = {}) => addRecord(state, {
  id, caption: '', category: null, tags: [], standard: false, via: 'import', now: 1,
  images: [{pointer: 'tos:' + CHARACTER_PREFIXES.urban + id + '/portrait.png', label: id}], ...fields,
});
const rowIds = html => [...html.matchAll(/<article[^>]* data-asset-row="([^"]+)"/gu)].map(match => match[1]);

test('the manifest media route serves the linked originals to signed-in readers only', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-asset-library-test-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+k3f0AAAAASUVORK5CYII=', 'base64');
  const note = {label: '手绘备注', thumb: 'preview.jpg', url: 'note.png'};
  const portrait = {label: '人物原图', url: 'portrait.png', thumb: 'preview.jpg'};
  const manifest = join(dir, 'library.json');
  await Promise.all([
    writeFile(manifest, JSON.stringify({rows: [{id: 'record-b', tags: ['都市'], images: [portrait], text: '街角', notes: [note]}]})),
    writeFile(join(dir, 'preview.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9])),
    writeFile(join(dir, 'portrait.png'), png), writeFile(join(dir, 'note.png'), png),
  ]);
  const library = await openAssetLibraryFile(manifest, base);
  const [first] = await library.rows();
  const request = await serve(t, {assetLibrary: library});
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
});

test('the page shows the records of the store in the order they came in, with category links, counts, tags and the standard mark', async t => {
  const request = await serve(t, {});
  assert.equal((await request(base + '/assets', {signedIn: false})).status, 401);
  const empty = await (await request(base + '/assets')).text();
  assert.match(empty, /资产库里还没有图/u);
  assert.doesNotMatch(empty, /data-asset-row=/u);
  put(request.state, 'b', {caption: '街角 <雨夜>', category: '男频', tags: ['都市', '悬疑'], standard: true, now: 1});
  put(request.state, 'a', {caption: '月下候人', category: '女频', tags: ['古风'], now: 2});
  put(request.state, 'c', {caption: '没分类的', now: 3});
  put(request.state, 'd', {caption: '再来一个女频', category: '女频', now: 4});
  const html = await (await request(base + '/assets')).text();
  assert.deepEqual(rowIds(html), ['b', 'a', 'd', 'c']);   // the page gathers the records by category, in the order each category first came
  assert.match(html, /<h1 data-asset-title>资产库<\/h1>/u);
  assert.match(html, /4 条记录 · 4 张图/u);
  assert.match(html, /街角 &lt;雨夜&gt;/u);
  assert.match(html, /href="\/console\/assets"[^>]*>全部<small>4<\/small>/u);
  assert.match(html, /href="\/console\/assets\?category=%E7%94%B7%E9%A2%91"[^>]*>男频<small>1<\/small>/u);
  assert.match(html, /href="\/console\/assets\?category=%E5%A5%B3%E9%A2%91"[^>]*>女频<small>2<\/small>/u);
  assert.match(html, /href="\/console\/assets\?category=unset"[^>]*>未分类<small>1<\/small>/u);
  const row = id => html.match(new RegExp('<article[^>]* data-asset-row="' + id + '"[^>]*>[\\s\\S]*?</article>', 'u'))[0];
  assert.match(row('b'), /class="asset-badge"[^>]*>标准</u);
  assert.match(row('b'), /<span class="asset-tags"><span>都市<\/span><span>悬疑<\/span><\/span>/u);
  assert.doesNotMatch(row('a'), /asset-badge/u);
  assert.equal([...row('b').matchAll(/<a\b[^>]*\bhref="([^"]+)"/gu)].map(match => match[1]).filter(href => href.includes('/b/')).length, 1);
  assert.match(row('b'), new RegExp('href="' + characterImageUrl(CHARACTER_PREFIXES.urban + 'b/portrait.png').replaceAll('.', '\\.') + '"', 'u'));
  assert.match(html, /src="\/console\/assets\/asset-library\.js/u);
  assert.doesNotMatch(html, /data-sync-ms|part=asset-library/u);
});

test('a category link, the search and the pager keep each other, and each narrows what the page lists', async t => {
  const request = await serve(t, {});
  for (let index = 1; index <= 61; index++) put(request.state, 'r' + String(index).padStart(2, '0'), {caption: index === 61 ? '雨夜 末尾' : '雨夜 之 ' + index, category: index % 2 ? '女频' : '男频', now: index});
  put(request.state, 'other', {caption: '晴天', category: '女频', now: 99});
  const all = await (await request(base + '/assets')).text();
  assert.equal(rowIds(all).length, 60);
  assert.match(all, /第 1 \/ 2 页/u);
  assert.match(all, /href="\/console\/assets\?ap=2"[^>]*>下一页/u);
  assert.doesNotMatch(all, />上一页</u);
  const second = await (await request(base + '/assets?ap=2')).text();
  assert.deepEqual(rowIds(second), ['r61', 'other']);
  assert.match(second, /href="\/console\/assets"[^>]*>上一页/u);
  const female = await (await request(base + '/assets?category=' + encodeURIComponent('女频') + '&q=' + encodeURIComponent('雨夜'))).text();
  assert.equal(rowIds(female).length, 31);
  assert.ok(rowIds(female).every(id => id !== 'other'));
  assert.match(female, /<input type="hidden" name="category" value="女频">/u);
  assert.match(female, /<input type="search" name="q" value="雨夜"/u);
  assert.match(female, /aria-current="page"[^>]*>女频<small>31<\/small>/u);
  assert.match(female, /href="\/console\/assets\?q=%E9%9B%A8%E5%A4%9C&amp;category=%E7%94%B7%E9%A2%91"[^>]*>男频<small>30<\/small>/u);
  const none = await (await request(base + '/assets?q=' + encodeURIComponent('不存在的词'))).text();
  assert.match(none, /没有匹配的资产记录/u);
  assert.equal(rowIds(none).length, 0);
});

test('the page lets anyone edit a record that is not standard, keeps the standard ones for an administrator, and turns a stale or refused form back with the reason', async t => {
  const request = await serve(t, {});
  put(request.state, 'a', {caption: '月下候人', category: '女频', tags: ['古风']});
  put(request.state, 's', {caption: '标准的', category: '男频', standard: true});
  const page = async as => (await (await request(base + '/assets', {as})).text());
  const row = (html, id) => html.match(new RegExp('<article[^>]* data-asset-row="' + id + '"[^>]*>[\\s\\S]*?</article>', 'u'))[0];
  const member = await page('reader');
  assert.match(row(member, 'a'), /<details class="asset-edit"><summary>编辑<\/summary><form method="post" action="\/console\/assets\/edit">/u);
  assert.doesNotMatch(row(member, 's'), /asset-edit/u);
  assert.doesNotMatch(member, /name="standard"/u);
  const admin = await page('owner');
  assert.match(row(admin, 's'), /name="standard" value="1" checked/u);
  const fields = {id: 'a', revision: '1', caption: '月下候人 定妆', category: '女频', tags: '古风 甜宠', back: base + '/assets'};
  const saved = await request.post('/assets/edit', fields);
  assert.equal(saved.status, 303);
  assert.equal(saved.headers.get('location'), base + '/assets?did=edited');
  const after = await (await request(base + '/assets?did=edited')).text();
  assert.match(after, /<p class="asset-note" data-asset-notice role="status">已保存<\/p>/u);
  assert.match(row(after, 'a'), /月下候人 定妆/u);
  assert.match(row(after, 'a'), /<span class="asset-tags"><span>古风<\/span><span>甜宠<\/span><\/span>/u);
  assert.match(row(after, 'a'), /最近：edit/u);
  const stale = await request.post('/assets/edit', {...fields, caption: '别人的'});
  assert.equal(stale.headers.get('location'), base + '/assets?e=conflict');
  assert.match(await (await request(base + '/assets?e=conflict')).text(), /class="asset-note bad"[^>]*>这一条已经被别人改过了/u);
  const refused = await request.post('/assets/edit', {id: 's', revision: '1', caption: '偷改', category: '', tags: '', back: base + '/assets'});
  assert.equal(refused.headers.get('location'), base + '/assets?e=forbidden');
  assert.equal((await request.post('/assets/edit', {...fields, revision: '2', standard_set: '1', standard: '1'})).headers.get('location'), base + '/assets?e=forbidden', 'a member cannot mark one');
  const unmark = await request.post('/assets/edit', {id: 's', revision: '1', caption: '标准的', category: '男频', tags: '', standard_set: '1', back: base + '/assets'}, {as: 'owner'});
  assert.equal(unmark.headers.get('location'), base + '/assets?did=edited');
  assert.doesNotMatch(row(await page('reader'), 's'), /asset-badge/u);
  assert.equal((await request.post('/assets/edit', fields, {as: 'nobody'})).status, 401);
  assert.equal((await request.post('/assets/edit', {...fields, back: 'https://evil.example/'})).headers.get('location').startsWith(base + '/assets'), true, 'the way back stays on the console');
});

test('an administrator takes a record out, finds it under 已移除, puts it back, and takes a change back once', async t => {
  const request = await serve(t, {});
  put(request.state, 'a', {caption: '一', category: '女频'});
  put(request.state, 'b', {caption: '二', category: '女频'});
  const ids = async path => rowIds(await (await request(base + path, {as: 'owner'})).text());
  assert.equal((await request.post('/assets/remove', {id: 'a', revision: '1', back: base + '/assets'})).headers.get('location'), base + '/assets?e=forbidden', 'import-made records are an administrator\'s to remove');
  const gone = await request.post('/assets/remove', {id: 'a', back: base + '/assets'}, {as: 'owner'});
  assert.equal(gone.headers.get('location'), base + '/assets?did=removed');
  assert.deepEqual(await ids('/assets'), ['b']);
  const list = await (await request(base + '/assets', {as: 'owner'})).text();
  assert.match(list, /href="\/console\/assets\?removed=1"[^>]*>已移除 1/u);
  assert.deepEqual(await ids('/assets?removed=1'), ['a']);
  const removed = await (await request(base + '/assets?removed=1', {as: 'owner'})).text();
  assert.match(removed, /action="\/console\/assets\/restore"/u);
  assert.match(removed, /回到资产库/u);
  assert.equal((await request.post('/assets/remove', {id: 'a', back: base + '/assets'}, {as: 'owner'})).headers.get('location'), base + '/assets?e=conflict', 'already out');
  assert.equal((await request.post('/assets/restore', {id: 'a', back: base + '/assets'}, {as: 'owner'})).headers.get('location'), base + '/assets?did=restored');
  assert.deepEqual(await ids('/assets'), ['a', 'b']);
  await request.post('/assets/edit', {id: 'b', revision: '1', caption: '二 改', category: '女频', tags: '', back: base + '/assets'}, {as: 'owner'});
  const html = await (await request(base + '/assets', {as: 'owner'})).text();
  const seq = html.match(/<article[^>]* data-asset-row="b"[^>]*>[\s\S]*?<\/article>/u)[0].match(/name="seq" value="(\d+)"/u)[1];
  assert.match(html, /二 改/u);
  assert.equal((await request.post('/assets/undo', {seq, back: base + '/assets'}, {as: 'owner'})).headers.get('location'), base + '/assets?did=undone');
  assert.doesNotMatch(await (await request(base + '/assets', {as: 'owner'})).text(), /二 改/u);
  assert.equal((await request.post('/assets/undo', {seq, back: base + '/assets'}, {as: 'owner'})).headers.get('location'), base + '/assets?e=undone');
  assert.equal((await request.post('/assets/undo', {seq: '999', back: base + '/assets'}, {as: 'owner'})).headers.get('location'), base + '/assets?e=not_found');
});

test('a project output is signed for the viewer, and a record whose picture cannot be signed still shows its words', async t => {
  const calls = [];
  const media = {async sign(session, refs, size) {
    calls.push({session, refs, size});
    return new Map(refs.filter(item => item === ref(1)).map(item => [item, {url: 'https://media.example/' + size + '/one.png'}]));
  }};
  const request = await serve(t, {media});
  put(request.state, 'signed', {caption: '签好的', images: [{pointer: 'go:' + ref(1), label: '项目图'}], source: {kind: 'project', project: '可见项目'}});
  put(request.state, 'unsigned', {caption: '签不了的', images: [{pointer: 'go:' + ref(2), label: '失踪图'}]});
  const html = await (await request(base + '/assets')).text();
  assert.deepEqual(rowIds(html), ['signed', 'unsigned']);
  assert.match(html, /href="https:\/\/media\.example\/full\/one\.png"/u);
  assert.match(html, /src="https:\/\/media\.example\/thumb\/one\.png"/u);
  assert.match(html, /签不了的/u);
  assert.doesNotMatch(html, /失踪图/u);
  assert.match(html, /href="\/console\/assets\?p=%E5%8F%AF%E8%A7%81%E9%A1%B9%E7%9B%AE"/u);
  assert.deepEqual(calls.map(call => call.size).sort(), ['full', 'thumb']);
  assert.ok(calls.every(call => call.session === 'reader' && call.refs.join() === [ref(1), ref(2)].join()));
  const none = await serve(t, {});
  put(none.state, 'only-go', {images: [{pointer: 'go:' + ref(3), label: '无签名源'}]});
  const bare = await (await none(base + '/assets')).text();
  assert.deepEqual(rowIds(bare), ['only-go']);
  assert.doesNotMatch(bare.match(/<article[\s\S]*?<\/article>/u)[0], /<img\b/u);
});

test('the groups of a page follow the categories of its records and call a missing one 未分类 only beside others', () => {
  const row = (id, category) => ({id, category});
  assert.deepEqual(assetLibraryGroups([row('a', '女频'), row('b', null), row('c', '男频'), row('d', '女频')])
    .map(({title, rows}) => [title, rows.map(record => record.id)]), [['女频', ['a', 'd']], ['未分类', ['b']], ['男频', ['c']]]);
  assert.deepEqual(assetLibraryGroups([row('a', null)]).map(({title, rows}) => [title, rows.length]), [['', 1]]);
  assert.deepEqual(assetLibraryGroups([]), []);
});
