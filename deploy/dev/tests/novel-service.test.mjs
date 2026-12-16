/** Verify the optional deployment templates locally without contacting a source, a gateway or a server. */
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {cp, mkdtemp, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {setTimeout as wait} from 'node:timers/promises';
import {openLibraryTools} from '../../../services/muse-accounts/library-tools.mjs';
import {DEMO, INDEX} from '../../../services/muse-download/novel-web-testing.mjs';
import {digest} from '../../../services/muse-download/novel-verify.mjs';
import {downloadCall} from '../../../services/muse-download/novel-testing.mjs';

const exec = promisify(execFile);
const path = name => fileURLToPath(new URL('../novels/' + name,import.meta.url));
const read = name => readFile(path(name),'utf8');

async function freePort() {
  const server = createServer();
  await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const {port} = server.address();
  await new Promise(resolve => server.close(resolve));
  return String(port);
}

test('a new offline dev service exposes six novel tools and delivers one approved chapter without a metadata index', async t => {
  const template = await read('novels.env.example');
  const env = Object.fromEntries(template.split('\n').filter(s => s.startsWith('MUSE_DL_')).map(s => s.split('=')));
  const unit = await read('muse-dev-novels.service'), gateway = await read('gateway.conf.example'), route = await read('files.nginx.example');
  assert.equal(env.MUSE_DL_MODE,'novels');
  assert.equal(env.MUSE_DL_NOVEL_NETWORK,'off');
  assert.ok(unit.includes('IPAddressDeny=any') && unit.includes('IPAddressAllow=localhost'));
  assert.ok(gateway.includes('Environment=MUSE_DOWNLOAD_SOCKET=' + env.MUSE_DL_SOCKET + '\n'));
  assert.ok(gateway.includes('After=muse-dev-novels.service') && gateway.includes('SupplementaryGroups=muse-dev-novels'));
  assert.equal(env.MUSE_DL_PUBLIC_BASE,'http://127.0.0.1:' + env.MUSE_DL_FILES_PORT);
  assert.equal(env.MUSE_DL_DATA_DIR,'/var/lib/muse-dev-novels');
  assert.ok(template.includes('# MUSE_DL_NOVEL_APPROVED_CATALOG=/opt/muse/dev/novels/metadata/approved.json'));
  assert.ok(template.includes('# MUSE_DL_PUBLIC_BASE=https://dev.muse.aigc-pipeline.cn/novel-files'));
  assert.ok(route.includes('location ^~ /novel-files/f/ {'));
  assert.ok(route.includes('proxy_pass http://127.0.0.1:' + env.MUSE_DL_FILES_PORT + '/f/;'));
  assert.ok(route.includes('access_log off;') && route.includes('proxy_cache off;'));
  const tmp = await mkdtemp(join(tmpdir(),'nv-'));
  t.after(() => rm(tmp,{recursive:true,force:true}));
  const standalone = join(tmp,'services','muse-download');
  await cp(new URL('../../../services/muse-download/',import.meta.url),standalone,{
    recursive:true,filter:entry=>!['node_modules','__pycache__'].includes(basename(entry)),
  });
  const {startService} = await import(pathToFileURL(join(standalone,'server.mjs')).href);
  const python = (await exec('python3',['-I','-B','-c','import sys; print(sys.executable)'])).stdout.trim();
  const socket = join(tmp,'d.sock'), index = join(tmp,'books.json'), licensed = join(tmp,'approved.json');
  const sample = await read('approved.example.json');
  const catalog = JSON.parse(sample), [edition] = catalog.editions;
  const save = () => writeFile(licensed,JSON.stringify(catalog),{mode:0o600});
  await writeFile(licensed,sample,{mode:0o600});
  const port = await freePort();
  Object.assign(env,{MUSE_DL_DATA_DIR:tmp, MUSE_DL_FILES_PORT:port, MUSE_DL_SOCKET:socket,
    MUSE_DL_PUBLIC_BASE:'http://127.0.0.1:' + port, MUSE_DL_NOVEL_PYTHON:python, MUSE_DL_NOVEL_APPROVED_CATALOG:licensed});
  if (process.platform === 'darwin') env.MUSE_DL_NOVEL_CA_FILE = '/etc/ssl/cert.pem';
  const database = join(tmp,'novels.sqlite');
  assert.ok(!(await readdir(tmp)).includes('novels.sqlite'));
  const service = await startService(env);
  try {
    await exec(python,['-I','-B',path('ready.py')],{env,timeout:5000});
    await assert.rejects(exec(python,['-I','-B',path('ready.py')],{env:{...env,MUSE_DL_NOVEL_NETWORK:'on'},timeout:5000}),{code:1});
    assert.equal((await stat(socket)).mode & 0o777,0o660);
    const library = await openLibraryTools({download:{socket}});
    assert.deepEqual(library.scopes,['novel.use']);
    const tools = library.contributions[0].tools;
    assert.deepEqual(tools.map(x=>x.name).sort(),['novel_download','novel_info','novel_job','novel_links','novel_search','novel_stop']);
    const asReader = (name, args) => tools.find(tool=>tool.name===name).run(args,{account:{id:'local-reader'}});
    const answer = await asReader('novel_search',{query:edition.title});
    assert.deepEqual(answer.items.map(item=>item.bookId),[edition.bookId]);
    assert.equal((await downloadCall(socket,'/v1/novels/info',{account:{id:'local-reader'},bookId:'7999999999999999999'})).body.code,'network_disabled');
    assert.equal((await downloadCall(socket,'/v1/submit',{account:{id:'local-reader'}})).status,404);
    assert.equal((await downloadCall(socket,'/v1/usage',{})).body.novels.find(row=>row.account==='local-reader').calls,2);
    const book = {book_id:answer.items[0].bookId};
    assert.equal(answer.items[0].edition,'approved');
    const meta = await asReader('novel_info',book);
    assert.equal(meta.scope,'approved-edition');
    assert.equal(meta.catalog.chapterCount,2);
    const job = await asReader('novel_download',{...book,from_chapter:2,to_chapter:2,request_id:'only-second',expected_catalog_sha256:meta.catalog.sha256});
    const id = {job_id:job.job_id};
    let current = job;
    for(let i=0;i<100&&['queued','running'].includes(current.state);i++){
      await wait(30);
      current = await asReader('novel_job',id);
    }
    assert.equal(current.state,'done');
    assert.equal(current.book.edition,'approved');
    const [item] = (await asReader('novel_links',id)).items;
    const location = item.url;
    assert.equal(new URL(location).origin,env.MUSE_DL_PUBLIC_BASE);
    assert.ok(new URL(location).pathname.startsWith('/f/'));
    const file = await fetch(location,{redirect:'error'});
    assert.equal(file.status,200);
    assert.equal(file.headers.get('cache-control'),'private, no-store');
    const original = await file.text();
    assert.equal(original,DEMO.title+'\n\n风停了\n河边的船靠岸了。\n\n');
    assert.equal(digest(original),item.sha256);
    const slice = await fetch(location,{headers:{Range:'bytes=0-5'},redirect:'error'});
    assert.equal(slice.status,206);
    assert.equal(await slice.text(),edition.title);
    const [short] = (await asReader('novel_links',{...id,ttl_sec:1})).items;
    assert.ok(short.expires_at <= Date.now()+1000 && short.expires_at < item.expires_at);
    await wait(Math.max(0,short.expires_at-Date.now())+20);
    assert.equal((await fetch(short.url,{method:'HEAD',redirect:'error'})).status,403);
    assert.equal((await fetch(location,{method:'HEAD',redirect:'error'})).status,200);
    await library.novelControls.set('local-reader',false);
    assert.equal((await fetch(location,{method:'HEAD',redirect:'error'})).status,403);
    await library.novelControls.set('local-reader',true);
    edition.chapters[1].body = '风停了\n船离了岸。';
    await save();
    assert.notEqual((await asReader('novel_info',book)).catalog.sha256,meta.catalog.sha256);
    const created = await readdir(tmp);
    assert.ok(!created.includes('download.sqlite') && !created.includes('link-secret'));
  } finally {
    await service.close();
  }
  const db = new DatabaseSync(database,{readOnly:true});
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,2);
  } finally {
    db.close();
  }
  await writeFile(index,JSON.stringify(INDEX),{mode:0o600});
  env.MUSE_DL_NOVEL_INDEX = index;
  const indexed = await startService(env);
  try {
    const library = await openLibraryTools({download:{socket}});
    const find = library.contributions[0].tools.find(tool=>tool.name==='novel_search');
    const answer = await find.run({hongguo_series_id:INDEX.hongguo[0].series_id_str},{account:{id:'local-reader'}});
    assert.equal(answer.items[0].bookId,DEMO.bookId);
    assert.equal(answer.items[0].edition,'approved');
    assert.equal(answer.relation.status,'verified');
    edition.grant = 'unverified';
    await save();
    assert.equal((await downloadCall(socket,'/v1/novels/info',{account:{id:'local-reader'},bookId:DEMO.bookId})).body.code,'authorization_required');
  } finally {
    await indexed.close();
  }
  await assert.rejects(startService(env),TypeError);
});
