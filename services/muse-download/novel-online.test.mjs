/** Real socket, storage and job state. No external request is needed for these cases. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {readdir, symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {loadConfig} from './config.mjs';
import {openNovels} from './novels.mjs';
import {novelIndex, readNovelIndex} from './novel-index.mjs';
import {digest} from './novel-verify.mjs';
import {downloadCall, novelCall} from './novel-testing.mjs';
import {DEMO, INDEX, webFixture} from './novel-web-testing.mjs';

const a = {id: 'a'}, b = {id: 'b'};
const selected = {account: a, bookId: DEMO.bookId};
const request = (id, fields = {}) => ({...selected, request_id: id, from_chapter: 2, to_chapter: 3, ...fields});
const download = async (s, input) => s.terminal(input.account, await s.novels.submit(input));
const doneFiles = async s => (await readdir(join(s.directory, 'objects'), {recursive: true})).filter(path => path.endsWith('.txt'));

test('a novel-only web configuration starts with networking off and has no video or subprocess dependency', () => {
 const base = {MUSE_DL_DATA_DIR: '/unused', MUSE_DL_MODE: 'novels', MUSE_DL_NOVEL_MODE: 'web', MUSE_DL_NOVEL_PYTHON: '/usr/bin/python3',
   MUSE_DL_FILES_PORT: '38221', MUSE_DL_PUBLIC_BASE: 'https://example.invalid/books', MUSE_DL_SOCKET: '/unused/muse.sock'};
 const {novels: config, novelsOnly, engine} = loadConfig(base);
 assert.equal(novelsOnly,true);
 assert.equal(config.network,false);
 assert.equal(engine.directory,undefined);
 assert.equal(config.maxRange,30);
 assert.deepEqual([config.userDaily,config.totalDaily,config.retainMs],[60,300,7*86400000]);
 for(const change of [{MUSE_DL_MODE:'combined'},{MUSE_DL_STORAGE:'tos'},{MUSE_DL_NOVEL_NETWORK:'yes'},
   {MUSE_DL_NOVEL_INDEX:'relative'},{MUSE_DL_NOVEL_PYTHON:'python'},{MUSE_DL_NOVEL_ENGINE_DIR:'/extra'},
   {MUSE_DL_NOVEL_MAX_ACTIVE:'2'},{MUSE_DL_NOVEL_MAX_RANGE:'0'},{MUSE_DL_NOVEL_INTERVAL_MS:'999'}]){
  assert.throws(()=>loadConfig({...base,...change}),TypeError);
 }
});

test('metadata-only lookup keeps number strings intact, refuses contradictory links and never matches a drama by title',async t=>{
 const s=await webFixture(t,{overrides:{network:false}});
 const search=fields=>s.novels.search({account:a,...fields});
 for(const [id,status,n] of [['9223372036854775818','verified',1],['21','pending',0],['22','conflict',0],['23','not_found',0]]){
  const answer=await search({hongguo_series_id:id});
  assert.equal(answer.relation.status,status);
  assert.equal(answer.items.length,n);
 }
 assert.equal((await search({source:'qimao',hongguo_series_id:'9223372036854775818'})).items.length,0);
 assert.equal((await search({source:'qimao',query:'纸桥'})).items[0].source,'qimao');
 assert.equal((await search({query:'纸 桥'})).items[0].title,'纸桥');
 assert.equal((await search({query:'纸桥',author:'其他作者'})).items.length,0);
 assert.equal((await search({query:DEMO.bookId})).code,'network_disabled');
 assert.equal((await search({query:'纸桥',hongguo_series_id:'21'})).code,'invalid_request');
 assert.equal((await search({hongguo_series_id:21})).code,'invalid_request');
 assert.equal((await search({})).code,'invalid_request');
 assert.equal((await download(s,request('network'))).code,'network_disabled');
 assert.equal(s.calls.length,0);
 const mismatch=structuredClone(INDEX);mismatch.hongguo[0].novel.title='另一本';
 assert.equal(novelIndex(mismatch).links.get('9223372036854775818').status,'conflict');
 for(const data of [{...INDEX,books:[...INDEX.books,INDEX.books[0]]},{...INDEX,hongguo:[INDEX.hongguo[0],INDEX.hongguo[0]]},
   {...INDEX,hongguo:[{series_id_str:7,related_novel_book_id:DEMO.bookId}]},{...INDEX,books:[{...INDEX.books[0],html:'no'}]}]){
  assert.throws(()=>novelIndex(data),TypeError);
 }
 const link=join(s.directory,'not-an-index');await symlink(s.config.indexPath,link);
 await assert.rejects(readNovelIndex(link));
 assert.equal((await downloadCall(s.socket,'/v1/start',{account:a})).status,404);
 assert.equal((await downloadCall(s.socket,'/v1/status')).body.capabilities.novels.ranges,true);
});

test('chapter numbers, platform, catalog hash and request ID identify the exact range, including reuse',async t=>{
 const s=await webFixture(t);
 for(const [i,fields] of [{from_chapter:0},{to_chapter:1},{from_chapter:undefined},{to_chapter:33},{source:'other'},{bookId:10}].entries()){
  assert.equal((await s.novels.submit(request('bad'+i,fields))).code,'invalid_request');
 }
 assert.equal(s.calls.length,0);
 const meta=await s.novels.info({...selected,limit:1});
 assert.equal(meta.chapters[0].free,true);
 assert.equal((await s.novels.info({...selected,offset:1,catalog_sha256:meta.catalog.sha256})).chapters[0].index,2);
 const first=await download(s,request('first'));
 assert.equal(first.state,'done');assert.deepEqual(first.range,{from:2,to:3});
 const link=(await s.novels.links({account:a,job_id:first.job_id})).items[0];
 const file=await s.receive(link), text=await file.text();
 assert.equal(file.status,200);
 assert.equal(digest(text),first.artifact.sha256);
 assert.ok(text.includes('第2章')&&text.includes('第3章')&&!text.includes('第1章'));
 assert.deepEqual(s.calls.filter(x=>x.operation==='chapter').map(x=>x.chapter),[2,3]);
 assert.equal((await s.novels.submit(request('first'))).job_id,first.job_id);
 assert.equal((await s.novels.submit(request('first',{source:'qimao'}))).code,'idempotency_conflict');
 assert.equal((await s.novels.submit(request('first',{from_chapter:1}))).code,'idempotency_conflict');
 assert.equal((await s.novels.submit(request('again',{expected_catalog_sha256:meta.catalog.sha256}))).reused,true);
 const more=await download(s,request('other',{source:'qimao'}));
 assert.notEqual(more.catalog.sha256,first.catalog.sha256);
 assert.equal((await download(s,request('too-far',{to_chapter:4}))).code,'range_invalid');
 assert.equal((await download(s,request('changed',{expected_catalog_sha256:'f'.repeat(64)}))).code,'catalog_changed');
 const defaults=await download(s,{...selected,request_id:'default'});
 assert.deepEqual(defaults.range,{from:1,to:3});
 assert.equal((await s.novels.links({account:b,job_id:first.job_id})).code,'not_found');
 assert.equal((await doneFiles(s)).length,3);
});

test('refusal stops that source across private accounts and restarts, without publishing a partial range',async t=>{
 let clock=Date.UTC(2026,11,17);
 const now=()=>clock;
 const s=await webFixture(t,{now,respond(r){
  if(r.source==='fanqie'&&r.chapter===2)return {ok:false,code:'platform_rejected',error:{httpStatus:403,untrusted:'discard'}};
 }});
 const result=await download(s,request('refusal',{from_chapter:1}));
 assert.equal(result.state,'refused'); assert.equal(result.code,'source_refused');
 assert.deepEqual(result.details,{source_code:'platform_rejected',stage:'chapter-download',chapter:2,http_status:403,retry_after_ms:1800000});
 assert.deepEqual(s.calls.filter(x=>x.operation==='chapter').map(x=>x.chapter),[1,2]);
 assert.equal((await s.novels.info({...selected,account:b})).code,'source_refused');
 assert.equal((await s.novels.submit(request('refusal',{from_chapter:1}))).job_id,result.job_id);
 assert.equal((await s.novels.info({...selected,source:'qimao'})).ok,true);
 assert.deepEqual(await doneFiles(s),[]); assert.deepEqual(await readdir(s.config.workRoot),[]);
 const rows=(await downloadCall(s.socket,'/v1/usage',{account_id:a.id})).body.novels;
 const stats=rows.find(x=>x.source==='fanqie');
 assert.deepEqual([stats.requested,stats.chapters,stats.bytes,stats.refusals,stats.submit],[2,0,0,1,2]);
 await s.novels.close();
 const again=await openNovels({...s,now});t.after(()=>again.close());
 assert.equal((await again.info(selected)).code,'source_refused');
 clock+=1800001;
 assert.equal((await again.info(selected)).ok,true);
});

test('quota reservations count real attempts across sources and restart at Beijing midnight',async t=>{
 let stamp=Date.UTC(2026,11,16,15,59,59);
 const s=await webFixture(t,{overrides:{userDaily:2,totalDaily:3},now:()=>stamp});
 const first=await download(s,request('first'));assert.equal(first.state,'done');
 const one={to_chapter:2,source:'qimao'};
 assert.equal((await download(s,request('next',one))).code,'daily_limit');
 assert.equal((await download(s,request('second',{...one,account:b}))).state,'done');
 assert.equal((await download(s,request('third',{...one,account:b}))).code,'daily_limit');
 stamp+=1000;
 assert.equal((await download(s,request('tomorrow',one))).state,'done');
 assert.deepEqual(s.novels.usage({accountId:a.id}).map(row=>[row.date,row.source,row.submit,row.requested,row.chapters]),[
  ['2026-12-17','qimao',1,1,1],['2026-12-16','fanqie',1,2,2],['2026-12-16','qimao',1,0,0]]);
 assert.equal(s.novels.usage({accountId:b.id}).length,1);
});

test('changing a directory, locking a chapter and receiving an incomplete body never produce a link',async t=>{
 let mode;
 const s=await webFixture(t,{respond(r,answer,callsSignal,calls){
  if(mode==='paid'&&r.operation==='book')answer.book.chapters[2].free=false;
  if(mode==='short'&&r.chapter===2)answer.text='短';
  if(mode==='identity'&&r.operation==='book')answer.book.author='另一位';
  if(mode==='moving'&&r.operation==='book'&&calls.at(-2)?.operation==='chapter')answer.book.chapters[0].updated='106';
  if(mode==='limited'&&r.chapter===2)return {code:'source_limited',error:{httpStatus:429}};
 }});
 for(const [scenario,code] of [['paid','authorization_required'],['short','incomplete_chapter'],['identity','book_identity_changed'],['moving','catalog_changed'],['limited','source_limited']]){
  mode=scenario;
  const job=await download(s,request(mode));
  assert.equal(job.code,code,scenario);
  assert.equal((await s.novels.links({account:a,job_id:job.job_id})).code,'not_ready');
  if(scenario==='paid')assert.equal(s.calls.some(r=>r.operation==='chapter'),false);
 }
 assert.deepEqual(await doneFiles(s),[]);
});

test('revocation cancels the active owner, blocks issued links and survives a service restart',async t=>{
 let held=false;
 const {resolve,promise}=Promise.withResolvers();
 const s=await webFixture(t,{respond:async(r,answer,signal)=>{
  if(held&&r.operation==='chapter'){resolve();await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));}
 }});
 const complete=await download(s,request('done'));
 const item=(await s.novels.links({account:a,job_id:complete.job_id})).items[0];
 assert.equal((await s.receive(item)).status,200);
 held=true;
 const job=await s.novels.submit(request('hold'));await promise;
 assert.equal((await novelCall(s.socket,'access',{account:a,action:'deny'})).body.allowed,false);
 assert.equal((await s.receive(item)).status,403);
 assert.equal((await s.novels.info(selected)).code,'novel_denied');
 assert.equal((await s.novels.info({...selected,account:b})).ok,true);
 assert.equal((await novelCall(s.socket,'access',{account:a,action:'oops'})).status,400);
 await s.novels.close();
 const next=await openNovels({...s});t.after(()=>next.close());
 assert.deepEqual(next.access({action:'summary'}).denied,[a.id]);
 assert.equal(next.access({account:a,action:'grant'}).allowed,true);
 assert.equal(next.get({account:a,job_id:job.job_id}).code,'novel_denied');
 assert.equal((await doneFiles(s)).length,1);
});

test('a v1 database gains counters without losing existing job data',async t=>{
 const s=await webFixture(t);
 const job=await download(s,request('prior'));
 await s.novels.close();
 const old=new DatabaseSync(s.config.database);
 old.exec('DROP TABLE novel_denials; DROP TABLE novel_usage; PRAGMA user_version=1;');old.close();
 const next=await openNovels({...s});t.after(()=>next.close());
 assert.equal(next.get({account:a,job_id:job.job_id}).state,'done');
 assert.deepEqual(next.usage({}).map(x=>x.job),[1]);
});

test('a throttle returned at disconnect pauses the source for at least its requested delay', async t => {
 const controller = new AbortController();
 let time = Date.UTC(2026,11,17);
 const s = await webFixture(t,{now:()=>time,respond(r) {
  if(r.source==='fanqie'&&!controller.signal.aborted){
   controller.abort();
   return {ok:false,code:'source_limited',error:{httpStatus:429,retryAfterMs:3700000}};
  }
 }});
 assert.equal((await s.novels.info(selected,controller.signal)).code,'source_refused');
 time+=1800000;
 assert.equal((await s.novels.search({account:b,query:DEMO.bookId})).details.retry_after_ms,1900000);
 assert.equal(s.calls.length,1);
 assert.equal(s.novels.usage({accountId:a.id})[0].refusals,1);
 time+=1900000;
 assert.equal((await s.novels.info(selected)).ok,true);
});
