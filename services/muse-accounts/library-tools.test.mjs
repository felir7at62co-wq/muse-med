import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,copyFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EventEmitter} from 'node:events';
import {Writable} from 'node:stream';
import {setTimeout as wait} from 'node:timers/promises';
import {createAgentAccessStore} from './agent-access.mjs';
import {createGenMcp} from './gen-mcp.mjs';
import {openLibraryTools} from './library-tools.mjs';
import {createStationReader} from '../muse-console/station-mcp-reader.mjs';
import {createApi} from '../muse-download/api.mjs';
import {createFiles} from '../muse-download/files.mjs';
import {DEMO,webFixture} from '../muse-download/novel-web-testing.mjs';
import {openNovels} from '../muse-download/novels.mjs';
import {novelConfig} from '../muse-download/novel-config.mjs';
import {digest} from '../muse-download/novel-verify.mjs';
import {fakeNovelEngine,NOVEL_FIXTURE} from '../muse-download/novel-testing.mjs';

function door(t,groups){
 const access=createAgentAccessStore(new DatabaseSync(':memory:'));
 t.after(()=>access.close());
 const client=access.registerClient({name:'offline',redirectUris:['https://example.invalid/callback']});
 const accounts=new Map();
 const mcp=createGenMcp({access,accounts,relay:{read(){}},contributions:groups.contributions,publicOrigin:'https://example.invalid'});
 return (id,scope)=>{
  const account={id,username:'fixture-'+id,revision:1,feishuIdentities:['synthetic']};
  accounts.set(id,account);
  const grant=access.connect(account,client.id,scope);
  async function rpc(method,params,modern=false){
   const headers={authorization:'Bearer '+grant.access,'mcp-protocol-version':'2025-11-25'};
   if(modern){
    headers['mcp-method']=method;
    headers['mcp-protocol-version']='2026-07-28';
    params._meta={'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{}};
   }
   const prepared=await mcp({method:'POST',headers,body:JSON.stringify({id:1,jsonrpc:'2.0',method,params})});
   const out=prepared.beforeReply?.()??prepared;
   return {status:out.status,result:JSON.parse(out.body).result};
  }
  return {list:async modern=>(await rpc('tools/list',{},modern)).result.tools.map(tool=>tool.name),
   revoke:()=>access.disconnect(account,grant.grantId),
   async call(name,args){
    const {status,result}=await rpc('tools/call',{name,arguments:args});
    if(status!==200)return {status};
    assert.ok(result?.structuredContent);
    return result.structuredContent;
   }};
 };
}

test('disabled by default, unsupported download API not exposed',async t=>{
 const empty=await openLibraryTools();
 assert.deepEqual(empty.scopes,[]);
 assert.equal((await door(t,empty)('a','gen.read').list()).length,4);
 assert.equal(await createStationReader({socketPath:'/offline'}),undefined);
 for(const auth of ['trusted-proxy','loopback-only',null]){
  const stationSearch=await createStationReader({socketPath:'/offline/data.sock',resolveAuthorizedContext:async()=>null,
   fetch:async()=>{if(!auth)throw Error();return {status:200,json:async()=>({app:'muse-data-web',mode:'server',auth})};}});
  assert.deepEqual((await openLibraryTools({stationSearch})).scopes,[]);
 }
 for(const localRequest of [async()=>({status:200,value:{capabilities:{novels:{enabled:true,version:1}}}}),async()=>{throw Error();}]){
  assert.deepEqual((await openLibraryTools({download:{localRequest}})).scopes,[]);
 }
});

test('the same six tools select exact public chapters and hide revoked privileges from both discovery protocols',async t=>{
 const s=await webFixture(t);
 const library=await openLibraryTools({download:{socket:s.socket}});
 const grant=door(t,library),alice=grant('alice','novel.use'),bob=grant('bob','novel.use');
 assert.equal((await alice.list(true)).length,6);
 const found=await alice.call('novel_search',{query:DEMO.bookId,source:'fanqie'});
 assert.equal(found.match,'book_id');
 assert.equal(found.items[0].bookId,DEMO.bookId);
 const series=await alice.call('novel_search',{hongguo_series_id:'9223372036854775818'});
 assert.equal(series.items[0].title,DEMO.title);
 assert.equal(series.relation.status,'verified');
 assert.deepEqual(await alice.call('novel_search',{hongguo_series_id:'hongguo:9223372036854775818'}),series);
 assert.equal((await alice.call('novel_search',{hongguo_series_id:'fanqie:9223372036854775818'})).code,'invalid_request');
 const renamed=await alice.call('novel_search',{source:'qimao',hongguo_series_id:'24'});
 assert.equal(renamed.relation.seriesTitle,'改编名');
 assert.equal(renamed.relation.title,DEMO.title);
 assert.equal(renamed.items[0].author,DEMO.author);
 assert.equal(renamed.items[0].source,'qimao');
 for(const [id,status] of [['21','pending'],['22','conflict'],['23','not_found']]){
  const answer=await alice.call('novel_search',{hongguo_series_id:id});
  assert.equal(answer.relation.status,status);assert.deepEqual(answer.items,[]);
 }
 const book={source:'qimao',book_id:'7700_0'};
 assert.equal((await alice.call('novel_info',{book_id:'7700_0'})).code,'invalid_request');
 assert.equal((await alice.call('novel_info',{source:'qimao',url:'https://fanqienovel.com/page/'+DEMO.bookId})).code,'invalid_request');
 const catalog=await alice.call('novel_info',{source:'qimao',url:'https://www.qimao.com/shuku/7700_0/',limit:2});
 assert.equal(catalog.book.source,'qimao');
 assert.equal(catalog.chapters[0].free,true);
 assert.equal(catalog.chapters[1].words,4);
 assert.equal(catalog.page.nextOffset,2);
 const request={...book,request_id:'one',expected_catalog_sha256:catalog.catalog.sha256};
 for(const extra of [{from_chapter:1},{from_chapter:1,to_chapter:31},{from_chapter:3,to_chapter:2},{directory:'/tmp'},{account:'bob'}]){
  assert.equal((await alice.call('novel_download',{...request,...extra})).code,'invalid_request');
 }
 const job=await alice.call('novel_download',{...request,from_chapter:2,to_chapter:3});
 assert.equal(job.scope,'chapter-range');
 const input={job_id:job.job_id};
 await s.terminal({id:'alice'},job);
 assert.equal((await bob.call('novel_job',input)).code,'not_found');
 const done=await alice.call('novel_job',input);
 assert.deepEqual(done.range,{from:2,to:3});assert.equal(done.bookFinished,null);
 const links=await alice.call('novel_links',input);
 assert.equal(links.items[0].source,'qimao');assert.deepEqual(links.items[0].range,done.range);
 const bytes=Buffer.from(await (await s.receive(links.items[0])).arrayBuffer());
 assert.equal(digest(bytes),done.artifact.sha256);
 await library.novelControls.set('alice',false);
 for(const protocol of [false,true])assert.deepEqual(await alice.list(protocol),[]);
 assert.equal((await bob.list()).length,6);
 assert.equal((await alice.call('novel_links',input)).code,'novel_denied');
 assert.deepEqual((await library.novelControls.summary()).denied,['alice']);
 await library.novelControls.set('alice',true);
 assert.equal((await alice.call('novel_stop',input)).state,'done');
});

test('a rate limit carries only its safe status and affected chapter to the MCP caller; nothing retries',async t=>{
 const s=await webFixture(t,{respond(req){
  if(req.chapter===2)return {ok:false,code:'source_limited',error:{httpStatus:429,raw:'discard-me'},diagnostic:'discard-me'};
 }});
 const library=await openLibraryTools({download:{socket:s.socket}});
 const client=door(t,library)('reader','novel.use');
 const args={book_id:DEMO.bookId,request_id:'sample'};
 const job=await client.call('novel_download',args);
 await s.terminal({id:'reader'},job);
 const failed=await client.call('novel_job',{job_id:job.job_id});
 assert.equal(failed.code,'source_limited');assert.equal(failed.state,'refused');
 assert.deepEqual(failed.details,{stage:'chapter-download',source_code:'source_limited',chapter:2,http_status:429,retry_after_ms:1800000});
 assert.doesNotMatch(JSON.stringify(failed),/discard-me/);
 assert.equal((await client.call('novel_download',args)).job_id,job.job_id);
 assert.equal((await client.call('novel_info',{book_id:DEMO.bookId})).code,'source_refused');
 assert.equal(s.calls.filter(r=>r.operation==='chapter').length,2);
});

test('station search is scoped separately, uses the connected account and does not submit a chapter',async t=>{
 const s=await webFixture(t,{index:null});
 const calls=[];
 const library=await openLibraryTools({download:{socket:s.socket},stationSearch:async(id,query,identity)=>{
  calls.push({id,query,identity});
  return {items:[{platform:query.platform,origin:'live',sourceId:'18700',title:'纸舟',author:'笔名'}],total:51};
 }});
 const grant=door(t,library),reader=grant('reader','novel.use data.read'),noStation=grant('other','novel.use');
 const args={source:'qimao',query:'纸舟'};
 assert.equal((await noStation.call('novel_search',args)).code,'search_unavailable');
 assert.equal((await reader.call('novel_search',{hongguo_series_id:'21'})).code,'search_unavailable');
 assert.equal(calls.length,0);
 const hit=await reader.call('novel_search',args);
 assert.equal(hit.match,'data_station');assert.equal(hit.items[0].chapterCount,null);assert.equal(hit.items[0].bookId,'18700');
 assert.equal(hit.hasMore,true);
 assert.equal((await reader.call('novel_search',{...args,passback:hit.nextPassback})).hasMore,false);
 assert.equal(calls[0].identity.username,'fixture-reader');assert.equal(calls[1].query.page,2);
 assert.equal(calls[0].id,'reader');assert.equal(s.calls.length,0);
 await library.novelControls.set('reader',false);
 assert.equal((await reader.call('novel_search',args)).code,'novel_denied');
 assert.equal(calls.length,2);
});

test('public keyword search never sends a private catalog query, source cursor or series ID to the other source',async t=>{
 const s=await webFixture(t,{respond:input=>{
  assert.equal(input.operation,'search');
  assert.deepEqual(Object.keys(input).sort(),['cursor','operation','query','source']);
  const {source,cursor,query}=input;
  if(query==='拒绝')return {ok:false,code:'source_limited',error:{httpStatus:200,platformCode:429}};
  return {ok:true,items:[{...DEMO,source,chapterCount:null},{...DEMO,source,bookId:'72222222222222',title:'别的书'}],
   following:cursor<=1?cursor+10:null};
 }});
 let stationReads=0;
 const library=await openLibraryTools({download:{socket:s.socket},stationSearch:async()=>{stationReads++;return {items:[],total:0};}});
 const client=door(t,library)('agent','novel.use data.read');
 const query={query:'纸 桥',author:DEMO.author,search_in:'platform'};
 assert.equal((await client.call('novel_search',{query:'纸桥'})).match,'title_index');
 assert.equal((await client.call('novel_search',{hongguo_series_id:'21',search_in:'platform'})).code,'invalid_request');
 assert.equal((await client.call('novel_search',{query:DEMO.bookId,search_in:'platform'})).code,'invalid_request');
 assert.equal(s.calls.length,0);
 for(const source of ['qimao','fanqie']){
  const args={source,...query};
  const first=await client.call('novel_search',args);
  assert.equal(first.match,'platform');
  assert.deepEqual(first.items.map(row=>row.title),['纸桥']);
  assert.equal(first.items[0].chapterCount,null);
  const passback=first.nextPassback;
  for(const change of [{author:'他人'},{query:'其他'},{source:source==='qimao'?'fanqie':'qimao'}]){
   assert.equal((await client.call('novel_search',{...args,passback,...change})).code,'invalid_request');
  }
  assert.equal((await client.call('novel_search',{...args,passback})).hasMore,false);
 }
 assert.deepEqual(s.calls.map(({cursor})=>cursor),[1,11,0,10]);
 const limit=await client.call('novel_search',{...query,query:'拒绝'});
 assert.equal(limit.code,'source_limited');
 assert.deepEqual(limit.details,{source_code:'source_limited',http_status:200,platform_code:429,stage:'search',retry_after_ms:1800000});
 assert.equal((await client.call('novel_search',query)).code,'source_refused');
 assert.equal(s.calls.length,5);
 assert.equal(stationReads,0);
});

test('keyless MCP recording keeps series evidence, title lookup and both catalog pages distinct',async t=>{
 const service=await webFixture(t);
 const library=await openLibraryTools({download:{socket:service.socket}});
 const caller=door(t,library)('novel-replay','novel.use');
 const events=[{method:'tools/list',tools:await caller.list(true)}];
 async function replay(name,args){
  const answer=await caller.call(name,args);
  events.push({name,arguments:args,answer});
  return answer;
 }
 for(const id of ['9223372036854775818','21','22','23'])await replay('novel_search',{hongguo_series_id:id});
 const link=await replay('novel_search',{source:'qimao',hongguo_series_id:'24'});
 await replay('novel_search',{query:link.relation.title,author:link.items[0].author,source:'qimao'});
 await replay('novel_search',{search_in:'platform',query:link.relation.title,source:'qimao'});
 const selected={source:'qimao',book_id:link.items[0].bookId,limit:2};
 const page=await replay('novel_info',selected);
 await replay('novel_info',{...selected,catalog_sha256:page.catalog.sha256,offset:page.page.nextOffset});
 await library.novelControls.set('novel-replay',false);
 events.push({method:'tools/list',tools:await caller.list(true)});
 await replay('novel_info',selected);
 assert.deepEqual(events,JSON.parse(await readFile(new URL('./expected/novel-selection.zh.json',import.meta.url),'utf8')));
});

test('one MCP door, account-bound selection, verified TXT, cancellation, station and revocation',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'library-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const books=[NOVEL_FIXTURE,{...NOVEL_FIXTURE,bookId:'7000000000000000002',author:'另一个合成作者'}];
 let paused=false,refused=false;
 const engine=fakeNovelEngine({books,before:async(op,args,signal)=>{
  if(refused)return {ok:false,code:'platform_rejected'};
  if(op==='download'&&paused)await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
 }});
 const objects=new Map(),tickets=new Map();
 let time=Date.now();
 const storage={
  async put(key,path){const file=join(dir,digest(key));await copyFile(path,file);objects.set(key,file);},
  async verify(key,item){const bytes=await readFile(objects.get(key));return bytes.length===item.bytes&&digest(bytes)===item.sha256;},
  has:key=>objects.has(key),remove:key=>objects.delete(key),
  link(key,{expiresAt}){const id=String(tickets.size+1);tickets.set(id,{key,path:objects.get(key),expiresAt});return {url:'https://example.invalid/f/'+id,expiresAt};},
  open(id){const entry=tickets.get(id);return entry?.expiresAt>time?entry:null;},
 };
 const config=novelConfig({MUSE_DL_NOVEL_ENGINE_DIR:'/offline',MUSE_DL_NOVEL_PYTHON:'/offline/python',MUSE_DL_NOVEL_MIN_FREE_MIB:'0'},dir);
 const novels=await openNovels({engine,storage,config,now:()=>time});
 t.after(async()=>{await novels.close();await engine.dispose();});
 const api=createApi({jobs:{status:()=>({})},novels});
 const files=createFiles({storage});
 async function localRequest(url,input){
  const res=Object.assign(new EventEmitter(),{writeHead(status){this.status=status;},end(text){this.value=JSON.parse(text);this.writableEnded=true;}});
  await api.handle({url,method:input?'POST':'GET',async *[Symbol.asyncIterator](){if(input)yield Buffer.from(JSON.stringify(input));}},res);
  return res;
 }
 async function receive(item){
  const chunks=[];
  const sink=new Writable({write(chunk,enc,next){chunks.push(chunk);next();}});
  sink.writeHead=status=>{sink.status=status;};
  await files.handle({url:item.url,method:'GET',headers:{}},sink);
  return {status:sink.status,bytes:Buffer.concat(chunks)};
 }
 const requests=[];
 let actor='alpha',during=()=>{},mode='live';
 const stationSearch=await createStationReader({socketPath:'/offline/data.sock',
  resolveAuthorizedContext:async id=>actor?{me:{id:actor},scope:{role:'member'},viewer:{state:'signed-in',account:{id,name:'fixture'}}}:null,
  async fetch(url,init){
   if(new URL(url).pathname==='/api/health')return {status:200,json:async()=>({app:'muse-data-web',mode:'server',auth:'console'})};
   requests.push([new URL(url),init.headers['x-muse-console-account']]);during();
   return {status:200,json:async()=>({total:1,items:[{id:'f1',sourceId:books[1].bookId,platform:'fanqie',origin:mode,
    title:books[1].title,author:null,observedAt:'2026-01-01T00:00:00Z',script:{body:'private'},sourceUrl:'private'}]})};
  }});
 const groups=await openLibraryTools({download:{localRequest},stationSearch});
 assert.deepEqual(groups.scopes,['novel.use','data.read']);
 const grant=door(t,groups),a=grant('alpha','novel.use data.read gen.read'),b=grant('beta','novel.use data.read'),old=grant('gamma','gen.read');
 const stationOnly=grant('delta','data.read'),novelOnly=grant('epsilon','novel.use');
 assert.deepEqual(await stationOnly.list(),['data_station_search']);
 assert.equal((await novelOnly.list()).length,6);
 assert.equal((await stationOnly.call('novel_search',{query:'test'})).status,403);
 assert.equal((await novelOnly.call('data_station_search',{platform:'fanqie',q:'test'})).status,403);
 const names=await a.list();
 assert.equal(names.length,11);
 assert.deepEqual(await a.list(true),names);
 assert.equal((await old.list()).length,4);
 const query={platform:'fanqie',q:books[0].title,page:2,limit:1};
 assert.equal((await old.call('data_station_search',query)).status,403);
 assert.equal((await old.call('novel_search',{query:'test'})).status,403);
 assert.equal((await b.call('data_station_search',query)).code,'data_unavailable');
 assert.equal((await a.call('data_station_search',{...query,account:'beta'})).code,'invalid_request');
 assert.equal(requests.length,0);
 const data=await a.call('data_station_search',query);
 assert.equal(data.items?.[0].sourceId,books[1].bookId);
 assert.equal(data.items[0].author,null);
 assert.ok(!JSON.stringify(data).includes('private'));
 assert.equal(requests[0][1],'alpha');
 assert.equal(requests[0][0].pathname,'/api/works');
 assert.equal(requests[0][0].searchParams.get('page'),'2');
 assert.equal(requests[0][0].searchParams.get('origin'),'live');
 mode='demo';
 assert.equal((await a.call('data_station_search',query)).code,'data_unavailable');
 mode='live';during=()=>{actor=null;};
 assert.equal((await a.call('data_station_search',query)).code,'data_unavailable');
 assert.equal(requests.length,3);
 actor='alpha';during=()=>{};
 const found=await a.call('novel_search',{query:books[0].title});
 assert.equal(found.items?.length,2,found.code);
 assert.equal(engine.calls.download.length,0);
 const book_id=found.items[1].bookId;
 const page=await a.call('novel_info',{book_id,limit:1});
 assert.equal(page.page?.nextOffset,1,page.code);
 const hash=page.catalog.sha256;
 assert.equal((await a.call('novel_info',{book_id,offset:1,catalog_sha256:'0'.repeat(64)})).code,'catalog_changed');
 assert.equal((await a.call('novel_info',{book_id,offset:1,catalog_sha256:hash})).chapters[0].itemId,books[1].chapters[1].itemId);
 const input={book_id,request_id:'same',expected_catalog_sha256:hash};
 assert.equal((await a.call('novel_download',{...input,account:{id:'beta'}})).code,'invalid_request');
 const start=await a.call('novel_download',input);
 assert.ok(start.job_id,start.code);
 const job={job_id:start.job_id};
 assert.equal((await a.call('novel_download',input)).job_id,start.job_id);
 assert.equal((await a.call('novel_download',{...input,book_id:books[0].bookId})).code,'idempotency_conflict');
 for(const name of ['novel_job','novel_links','novel_stop'])assert.equal((await b.call(name,job)).code,'not_found');
 let result;
 for(let i=0;i<40;i++){
  result=await a.call('novel_job',job);
  if(!['queued','running'].includes(result.state))break;
  await wait(10);
 }
 assert.equal(result.state,'done',result.code);
 assert.equal(result.complete,true);assert.equal(result.downloadVerified,true);assert.equal(result.bookFinished,null);
 assert.equal(engine.calls.download.length,1);
 const links=await a.call('novel_links',{...job,ttl_sec:2});
 assert.equal(links.items?.length,1,links.code);
 const item=links.items[0],file=await receive(item);
 assert.equal(file.status,200);assert.equal(file.bytes.length,item.bytes);assert.equal(digest(file.bytes),item.sha256);
 time+=3000;
 assert.equal((await receive(item)).status,403);
 paused=true;
 const other=await a.call('novel_download',{book_id:books[0].bookId,request_id:'stop'});
 const stop={job_id:other.job_id};
 for(let i=0;i<40&&engine.calls.download.length<2;i++)await wait(10);
 assert.equal((await a.call('novel_job',stop)).state,'running');
 assert.equal((await b.call('novel_stop',stop)).code,'not_found');
 assert.equal((await a.call('novel_stop',stop)).state,'stopped');
 assert.equal((await a.call('novel_links',stop)).code,'not_ready');
 refused=true;
 assert.equal((await a.call('novel_search',{query:'test'})).code,'source_refused');
 const count=engine.calls.search.length;
 assert.equal((await b.call('novel_search',{query:'test'})).code,'source_refused');
 assert.equal(engine.calls.search.length,count);
 assert.equal(engine.calls.download.length,2);
 during=()=>a.revoke();
 assert.equal((await a.call('data_station_search',query)).status,401);
 assert.equal((await a.call('novel_links',job)).status,401);
});

test('board reads use console abilities, check arguments, and fail on a viewer change',async t=>{
 let actor='alpha',during=()=>{};
 const asked=[];
 const stationSearch=await createStationReader({socketPath:'/offline/data.sock',
  resolveAuthorizedContext:async id=>actor?{me:{id:actor},scope:{role:'member'},viewer:{state:'signed-in',account:{id,name:'fixture'}}}:null,
  fetch:async url=>{
   if(new URL(url).pathname==='/api/health')return {status:200,json:async()=>({app:'muse-data-web',mode:'server',auth:'console'})};
   throw Error('the ability, not the reader, reads the station');
  },
  async readAbility(ctx,name,args,data){
   asked.push({account:ctx.me.id,name,args,data:typeof data.adxBoard});during();
   return {name,args,rows:[{rank:1,title:'合成剧'}]};
  }});
 const groups=await openLibraryTools({stationSearch});
 assert.deepEqual(groups.scopes,['data.read']);
 const grant=door(t,groups),a=grant('alpha','data.read'),old=grant('gamma','gen.read');
 assert.deepEqual(await a.list(),['data_station_search','data_station_board','data_station_adx_board','data_station_shortdramas',
  'data_station_adx_themes','data_station_adx_theme_works']);
 assert.equal((await old.call('data_station_adx_board',{})).status,403);
 assert.deepEqual(await a.call('data_station_board',{platform:'fanqie',period:'week',date:'2026-12-16',board:'巅峰榜'}),
  {name:'data.boards',args:{platform:'fanqie',period:'week',date:'2026-12-16',board:'巅峰榜'},rows:[{rank:1,title:'合成剧'}]});
 assert.equal((await a.call('data_station_adx_board',{q:'都市',page:2,limit:50})).name,'data.adx');
 assert.deepEqual(await a.call('data_station_shortdramas',{board:'douyin_hot',offset:25,limit:25,date:'2026-12-16'}),
  {name:'data.shortdramas',args:{board:'douyin_hot',offset:25,limit:25,date:'2026-12-16'},rows:[{rank:1,title:'合成剧'}]});
 assert.deepEqual(asked.map(row=>[row.account,row.name,row.data]),[['alpha','data.boards','function'],['alpha','data.adx','function'],['alpha','data.shortdramas','function']]);
 for(const [name,args] of [['data_station_board',{platform:'adx'}],['data_station_board',{date:'2026-1-1'}],['data_station_adx_board',{limit:51}],
  ['data_station_shortdramas',{board:'other'}],['data_station_shortdramas',{offset:100}],['data_station_shortdramas',{date:'2026-12-1'}],['data_station_board',{account:'beta'}]])
  assert.equal((await a.call(name,args)).code,'invalid_request',name+JSON.stringify(args));
 assert.equal(asked.length,3);
 const themes='data_station_adx_themes',works='data_station_adx_theme_works';
 for(const [name,args] of [['data_station_adx_board',{date:'2026-02-29'}],[themes,{windowDays:14}],[themes,{limit:11}],
  [themes,{direction:'all'}],[themes,{endDate:'2026-15-01'}],[works,{}],[works,{topicId:'a/b'}],
  [works,{topicId:'family',direction:'hit'}],[works,{topicId:'family',username:'beta'}]]){
  assert.equal((await a.call(name,args)).code,'invalid_request',name);
 }
 assert.equal(asked.length,3);
 assert.equal((await old.call(themes,{})).status,403);
 assert.equal((await a.call(themes,{windowDays:30,direction:'hit'})).name,'data.adx.themes');
 assert.equal((await a.call(works,{topicId:'family',windowDays:7})).name,'data.adx.works');
 during=()=>{actor=null;};
 assert.equal((await a.call('data_station_adx_board',{})).code,'data_unavailable');
 actor='alpha';during=()=>a.revoke();
 assert.equal((await a.call('data_station_board',{})).status,401);
 const noBoards=await createStationReader({socketPath:'/offline/data.sock',resolveAuthorizedContext:async()=>null,
  fetch:async()=>({status:200,json:async()=>({app:'muse-data-web',mode:'server',auth:'console'})})});
 assert.deepEqual(await door(t,await openLibraryTools({stationSearch:noBoards}))('epsilon','data.read').list(),['data_station_search']);
});
