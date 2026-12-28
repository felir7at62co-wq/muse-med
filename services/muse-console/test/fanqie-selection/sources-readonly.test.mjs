/** Compare the production adapter and a read-only candidate with synthetic responses over a private local Unix socket. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp, rm} from 'node:fs/promises';
import {createDataSource} from '../../sources.mjs';
import {fanqieSources} from '../../fanqie-sources.mjs';

const id='991001', query={source:'copyright',bookId:id};
const ctx=(data,account='fixture')=>({
 me:{id:account,name:'离线样本'}, scope:{role:'member',id:account},
 viewer:{state:'signed-in',account:{id:account,name:'sample'}},sources:{data},fanqieVisible:()=>true
});
const fixture=(extra={})=>({
 source:'copyright',bookId:id,coverage:'details',knownCount:1,offset:0,limit:50,hasMore:false,nextOffset:null,
 observedAt:101,observationMethod:null,total:null,complete:false,items:[{bookId:id,ipId:'881',title:'隔离样本',observedAt:100,
 observationMethod:'ip_list',included:true,copyright:'番茄小说',tier:'精品',picked:0,adapting:null,listed:0,ignored:'unused'}],...extra
});

async function station(t){
 const dir=await mkdtemp('/tmp/muse-fq-test-');
 const socketPath=dir+'/fixture.sock';
 const received=[];
 const state={status:200,body:fixture()};
 const server=createServer((req,res)=>{
  received.push({url:req.url,method:req.method,headers:req.headers});
  res.writeHead(state.status,{'content-type':'application/json','connection':'close',...state.retry&&{'retry-after':state.retry}});
  res.end(JSON.stringify(state.body));
 });
 server.listen(socketPath);
 await once(server,'listening');
 t.after(async()=>{
  await new Promise(resolve=>server.close(resolve));
  await rm(dir,{recursive:true,force:true});
 });
 const options={socketPath,timeoutMs:1300};
 return {received,options,state,data:createDataSource(options)};
}

test('read only saved facts by book, no private body or session forwarding, null differs from zero',async t=>{
 const {data,received}=await station(t);
 const a=await fanqieSources(ctx(data),query);
 assert.equal(a.status,'partial');
 assert.equal(a.items.length,1);
 assert.equal(a.knownCount,1);
 assert.equal(a.complete,false);
 assert.equal(a.total,null);
 const row=a.items[0];
 assert.deepEqual([row.picked,row.adapting,row.listed,row.observedAt,row.observationMethod],[0,null,0,100,'ip_list']);
 assert.equal('ignored' in row,false);
 assert.equal(received.length,1);
 const sent=received[0];
 assert.equal(sent.method,'GET');
 assert.equal(sent.url,'/api/fanqie/copyright?offset=0&limit=50&bookId='+id);
 assert.equal(sent.headers['x-muse-console-account'],'fixture');
 assert.equal(sent.headers['x-muse-console-role'],'member');
 for(const k of ['cookie','authorization','origin'])assert.equal(sent.headers[k],undefined);
});

test('title encoding and pagination; no rows do not establish zero or lack of rights',async t=>{
 const {data,received,state}=await station(t);
 state.body=fixture({bookId:undefined,coverage:'unknown',observedAt:null,offset:4,limit:2,items:[],knownCount:0});
 const a=await fanqieSources(ctx(data),{source:'copyright',q:'  样本 & 1  ',offset:4,limit:2});
 assert.equal(a.reason,'not_collected');assert.equal(a.knownCount,null);
 const url=new URL(received[0].url,'http://localhost');
 assert.deepEqual(Object.fromEntries(url.searchParams),{offset:'4',limit:'2',q:'样本 & 1'});
 assert.equal(received.length,1);
});

test('invalid query, caller and cross-source parameters cannot reach a station',async t=>{
 const {data,received}=await station(t);
 for(const change of [{q:'重复'},{limit:51},{bookId:'bad'},{dramaId:'2'},{offset:-1},{refresh:true}]){
  await assert.rejects(fanqieSources(ctx(data),{...query,...change}),{status:400,code:'invalid_source_query'});
 }
 await assert.rejects(data.fanqieCopyright({account:'fixture',role:'member'},{source:'adx'}),{code:'invalid'});
 await assert.rejects(fanqieSources({...ctx(data),me:{id:'different'}},query),{status:403});
 assert.equal(received.length,0);
});

test('never use external or viewer-origin fallback when not configured',async()=>{
 let n=0;
 const data=createDataSource({origin:'https://unconfigured.invalid',fetch:()=>{n++;throw Error('unused')}});
 assert.equal((await fanqieSources(ctx(data),query)).reason,'not_configured');
 assert.equal((await fanqieSources(ctx(data),{source:'adx'})).reason,'not_configured');
 assert.equal(data.fanqieSnapshot,undefined);
 await assert.rejects(data.work({account:'fixture',role:'member'},{id:'fanqie:'+id}),{code:'invalid'});
 assert.equal(n,0);
});
test('no station listener gives unavailable, never an empty match',async()=>{
 const dir=await mkdtemp('/tmp/muse-fq-nostation-');
 try{
  const data=createDataSource({socketPath:dir+'/absent.sock'});
  for(const args of [query,{source:'adx'},{source:'fanqie',bookId:id}]){
   const a=await fanqieSources(ctx(data),args);
   assert.equal(a.status,'unavailable');assert.equal(a.reason,'unreachable');assert.equal(a.knownCount,null);
  }
 }finally{await rm(dir,{recursive:true,force:true})}
});
test('station membership checked each time, revocation and role change stop reads',async t=>{
 const {data,received,state}=await station(t);
 assert.equal((await fanqieSources(ctx(data),query)).items.length,1);
 state.status=403;
 await assert.rejects(fanqieSources(ctx(data),query),{status:403,code:'source_forbidden'});
 await assert.rejects(fanqieSources(ctx(data,'another'),query),{status:403});
 state.status=200;
 await assert.rejects(fanqieSources({...ctx(data),recheckSources:()=>ctx(data,'different')},query),{status:403});
 assert.equal(received.length,4);
});
test('held titles are still withheld',async t=>{
 const {data}=await station(t);
 const a=await fanqieSources({...ctx(data),fanqieVisible:x=>!x.title},query);
 assert.equal(a.reason,'not_collected');assert.deepEqual(a.items,[]);
});
test('a changed identity, invalid count or wrong source cannot establish copyright',async t=>{
 const {data,state,received}=await station(t);
 for(const update of [{bookId:'881'},{picked:-1},{included:false},{observedAt:103},{observationMethod:'other'}]){
  state.body=fixture({items:[{...fixture().items[0],...update}]});
  const a=await fanqieSources(ctx(data),query);
  assert.equal(a.reason,'bad_response');assert.equal(a.knownCount,null);
 }
 assert.equal(received.length,5);
});
for(const [status,reason] of [[404,'incompatible'],[429,'rate_limited'],[503,'unavailable']]){
 test('one request for fixture status '+status+' with no retry or leaked text',async t=>{
  const {data,received,state}=await station(t);
  state.status=status;state.body={error:'unused'};
  const a=await fanqieSources(ctx(data),query);
  assert.equal(a.reason,reason);assert.equal(a.status,'unavailable');assert.equal(a.knownCount,null);
  assert.equal(JSON.stringify(a).includes('unused'),false);
  assert.equal(received.length,1);
 });
}
const day='2026-12-24';
const exactTime=day+'T09:00:00+08:00';
const adxRow=(rank, title)=>({rank, title, sourceId:'000000000000000000'+rank,
 tags:['标签'+rank], materialCount:rank===1?0:null,
 sourceMetrics:{consumeNum:rank===1?'0':'2.3w', totalConsumeNum:null, other:'omit-me'}});
const heat=(date)=>({configured:true,previousDate:'2026-12-22',requestedDate:date,
 lastAttempt:{status:'failed',finishedAt:'2026-12-25T09:08:00+08:00',detail:'omit-me'},
 latest:{schema:1,boardDate:day,observedAt:exactTime,source:'ADX',board:'短剧热力榜',
  sourceUrl:'https://adxray-app.dataeye.com/rank/playlet-popularity',
  coverage:{total:2,pagesRead:1,partial:false},entries:[adxRow(2,'第二部'),adxRow(1,'第一部')]}});
const current=(bookId=id,readers=0)=>({observations:[],selection:'omit-me',work:{
 id:'fanqie:'+bookId,sourceId:bookId,platform:'fanqie',kind:'novel',origin:'live',sourceUrl:'https://fanqienovel.com/page/'+bookId,
 title:'样本'+bookId,observedAt:exactTime,author:'离线作者',metricsObservedAt:exactTime,metadataStatus:'verified',
 serialStatus:'连载中',wordCount:311101,metrics:[{key:'currentReaders',label:'在读',unit:'人',value:readers}],
 script:'omit-me'}});
const reader={account:'fixture',role:'member'};

test('ADX latest, saved date, units, search and prior complete snapshot after unsuccessful collection',async t=>{
 const {received,data,state}=await station(t);
 state.body=heat();
 const a=await fanqieSources(ctx(data),{source:'adx'});
 assert.equal(a.status,'ok');assert.equal(a.complete,true);
 assert.equal(a.date,day);assert.equal(a.observedAt,Date.parse(exactTime));assert.equal(a.previousDate,'2026-12-22');
 assert.equal(a.lastAttempt.status,'failed');assert.equal(a.lastAttempt.at,Date.parse(state.body.lastAttempt.finishedAt));
 assert.deepEqual(a.items.map(i=>i.rank),[1,2]);
 assert.deepEqual(a.items[0].sourceMetrics,{consumeNum:'0',totalConsumeNum:null});
 assert.equal(a.items[0].materialCount,0);
 assert.equal(a.items[1].materialCount,null);
 assert.equal(a.items[0].bookId,null);assert.equal(a.items[0].dramaId,null);
 assert.equal(a.units.consumeNum,'当日热力原文');assert.equal(a.units.totalConsumeNum,'累计热力原文');
 assert.equal(JSON.stringify(a).includes('omit-me'),false);
 state.body=heat(day);
 const b=await fanqieSources(ctx(data,'fixture2'),{source:'adx',date:day,q:'标签2'});
 assert.equal(b.total,1);assert.equal(b.covered,2);
 assert.equal(b.items[0].sourceMetrics.consumeNum,'2.3w');
 assert.equal(b.items[0].matchedTag,'标签2');
 assert.deepEqual(received.map(r=>[r.method,r.url,r.headers['x-muse-console-account']]),[
  ['GET','/api/adx/board','fixture'],['GET','/api/adx/board?date='+day,'fixture2']]);
 for(const r of received)for(const k of ['cookie','authorization','origin'])assert.equal(r.headers[k],undefined);
});

test('ADX never substitutes a different day, a partial snapshot, or a malformed rank',async t=>{
 const {data,received,state}=await station(t);
 for(const change of [
  b=>{delete b.requestedDate;},
  b=>{b.latest.boardDate='2026-12-23';},
  b=>{b.previousDate=day;},
  b=>{b.latest.coverage.partial=true;},
  b=>{b.latest.entries[1].rank=2;},
  b=>{b.latest.entries[0].sourceMetrics.consumeNum=3;},
  b=>{b.latest.coverage.total=3;},
 ]){
  state.body=heat(day);change(state.body);
  const a=await fanqieSources(ctx(data),{source:'adx',date:day});
  assert.equal(a.reason,'bad_response');assert.equal(a.status,'unavailable');assert.deepEqual(a.items,[]);
 }
 assert.equal(received.length,7);
});

test('offline ADX fixture distinguishes no stored day, absent route, simulated 429 and simulated 403',async t=>{
 const {data,received,state}=await station(t);
 state.body={...heat(day),latest:null};
 const q={source:'adx',date:day};
 const missing=await fanqieSources(ctx(data),q);
 assert.equal(missing.reason,'not_collected');assert.equal(missing.lastAttempt.status,'failed');
 assert.equal(missing.previousDate,'2026-12-22');assert.equal(missing.knownCount,null);
 state.status=404;
 assert.equal((await fanqieSources(ctx(data),q)).reason,'incompatible');
 state.status=429;
 assert.equal((await fanqieSources(ctx(data),q)).reason,'rate_limited');
 state.status=403;
 await assert.rejects(fanqieSources(ctx(data),q),{status:403,code:'source_forbidden'});
 assert.equal(received.length,4);
});

test('private inputs reject alternate source, injected or invalid date, id and waits before IO',async t=>{
 const {data,received}=await station(t);
 for(const val of [{bookIds:[id]},{source:'adx'},{refresh:true},{bookId:id,q:'other'}])
  await assert.rejects(data.fanqieCopyright(reader,val),{code:'invalid'});
 for(const val of [null,{date:'2026-02-29'},{date:'2026-12-24&other=x'},{sync:true}]){
  await assert.rejects(data.adxBoard(reader,val),{code:'invalid'});
 }
 for(const val of [{bookId:123},{bookId:'00/'},{bookId:'1'.repeat(31)},{bookId:id,wait:0},{bookId:id,wait:1.2},{bookId:id,board:'榜'}]){
  await assert.rejects(data.fanqieSnapshot(reader,val),{code:'invalid'});
 }
 await assert.rejects(data.adxBoard({...reader,role:'unknown'}),{code:'signin'});
 await assert.rejects(data.work(reader,{id:'hongguo:111'}),{code:'invalid'});
 assert.equal(received.length,0);
});

test('same book lookup gets current facts without a named board, no script or selection, and no stale cache',async t=>{
 const {received,data,state}=await station(t);
 const bookId='0001000000000000000123';
 const q={source:'fanqie',bookId};
 state.body=current(bookId,0);
 const a=await fanqieSources(ctx(data),q);
 assert.equal(a.status,'ok');
 assert.equal(a.items[0].readers,0);assert.equal(a.items[0].bookId,bookId);
 assert.equal(a.items[0].finished,false);assert.equal(a.items[0].words,311101);
 assert.equal(JSON.stringify(a).includes('omit-me'),false);
 state.body=current(bookId,13);
 const b=await data.fanqieSnapshot(reader,{bookId,wait:7000});
 assert.equal(b.work.metrics[0].value,13);assert.equal(JSON.stringify(b).includes('omit-me'),false);
 state.body=current(bookId,null);
 assert.equal((await fanqieSources(ctx(data),q)).items[0].readers,null);
 state.body=current('7',100);
 assert.equal((await fanqieSources(ctx(data),q)).reason,'bad_response');
 state.status=404;
 assert.equal((await fanqieSources(ctx(data),q)).reason,'not_collected');
 state.status=403;
 await assert.rejects(fanqieSources(ctx(data),q),{status:403,code:'source_forbidden'});
 assert.equal(received.length,6);
 assert.ok(received.every(r=>r.method==='GET'&&r.url==='/api/works/fanqie%3A'+bookId&&!r.headers.cookie));
});

test('batch uses the private socket once on a simulated 429 in the offline fixture',async t=>{
 const {data,received,state}=await station(t);
 state.body=current();
 const first=await fanqieSources(ctx(data),{source:'fanqie',bookIds:[id]});
 assert.equal(first.coverage,'batch');assert.equal(first.items[0].readers,0);
 state.status=429;
 const limited=await fanqieSources(ctx(data),{source:'fanqie',bookIds:[id,'21','22']});
 assert.equal(limited.matched,0);assert.equal(limited.reason,'rate_limited');
 assert.deepEqual(limited.items.map(r=>r.status),['unavailable','not_requested','not_requested']);
 assert.equal(received.length,2);
});

test('both board reads recheck the viewer and neither can return cached data after denial',async t=>{
 const {data,received,state}=await station(t);
 const withBoard={id:'fanqie:'+id,board:'分榜'};
 state.body=current();
 await data.work(reader,withBoard);await data.work(reader,withBoard);
 assert.equal(received.length,2);
 state.status=403;
 await assert.rejects(data.fanqieSnapshot(reader,{bookId:id}),{code:'forbidden'});
 await assert.rejects(data.work(reader,withBoard),{code:'forbidden'});
 assert.equal(received.length,4);
});

test('station timeout is bounded by the smaller of service timeout and remaining batch time',async t=>{
 const {options}=await station(t);
 const calls=[];
 const time=AbortSignal.timeout;
 t.mock.method(AbortSignal,'timeout',ms=>{calls.push(ms);return time(ms)});
 const data=createDataSource({...options,timeoutMs:1500,fetch:async()=>new Response(JSON.stringify(current()))});
 for(const wait of [7000,20,undefined])await data.fanqieSnapshot(reader,{bookId:id,wait});
 assert.deepEqual(calls,[1500,20,1500]);
});

test('private socket preserves valid retry delays and never retries a throttled read',async t=>{
 const {data,received,state}=await station(t);
 state.status=429;
 for(const [value,delay] of [['15',15],['-1',undefined],[undefined,undefined]]){
  state.retry=value;
  await assert.rejects(data.fanqieSnapshot(reader,{bookId:id}),error=>error.code==='rate_limited'&&error.retryAfter===delay);
 }
 assert.equal(received.length,3);
});
