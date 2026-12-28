/** Offline checks for Fanqie snapshot lookup through the console's private station adapter. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp, rm} from 'node:fs/promises';
import {createDataSource, SourceError} from '../../sources.mjs';
import {fanqieSources} from '../../fanqie-sources.mjs';
import {sourceQuery} from '../../fanqie-sources-wire.mjs';
import {openState} from '../../state.mjs';
import {scriptsSchema} from '../../scripts.mjs';
import {originsSchema} from '../../script-origins.mjs';
import {examsSchema, addExam} from '../../exams.mjs';
import transcript from './batch-observations.json' with {type:'json'};

const ids = Array.from({length: 121}, (_, i) => '000900719925474099' + String(500 - i));
const timestamp = '2026-12-27T01:00:00.000Z', measurements = '2026-12-26T22:33:01.234Z';
const query = bookIds => ({source:'fanqie',bookIds});
const absent = bookId => ({bookId, status:'unknown', reason:'not_collected'});
const denied = {code:'source_forbidden',status:403};
function novel(bookId, extra={}) {
  return {id:'fanqie:' + bookId, platform:'fanqie', kind:'novel', sourceId:bookId, origin:'live', title:'样本' + bookId, author:'示例作者',
    sourceUrl:'https://fanqienovel.com/page/' + bookId, wordCount:340008, serialStatus:'连载中', metadataStatus:'verified',
    observedAt:timestamp, metricsObservedAt:measurements, description:'摘要仅供本机测试', tags:['合成'],
    metrics:[{key:'currentReaders',label:'在读人数',value:0,unit:'人'}], script:{text:'excluded_by_adapter'},...extra};
}

function view(data, extra={}) {
  const me = {id:'example',name:'测试成员'};
  return {me,viewer:{state:'signed-in',account:{...me}},scope:{id:me.id,role:'member'},
    readsScripts:true,now:Date.parse(timestamp),sources:{data},fanqieVisible:()=>true,...extra};
}
function local(read) {
  const calls = [];
  return {ctx:view({socket:true,fanqieSnapshot:async (viewer, args)=>{
    calls.push(args);return read(args.bookId,viewer,args);
  }}),calls};
}
const ok = bookId=>({work:novel(bookId)});

async function fixture(t, fail = ()=>null) {
  const dir = await mkdtemp('/tmp/fq-batch-');
  const socketPath = dir + '/data.sock';
  const sent = [];
  const server = createServer((req,res)=>{
    const bookId = req.url.match(/^\/api\/works\/fanqie%3A(\d+)$/)?.[1];
    sent.push({method:req.method,headers:req.headers,bookId});
    const code = fail(bookId) ?? 200;
    res.writeHead(code,{'content-type':'application/json','connection':'close'});
    res.end(JSON.stringify(code===200 ? {work:novel(bookId),observations:[]} : {error:'unpublished_response'}));
  });
  server.listen(socketPath);
  await once(server,'listening');
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    await rm(dir,{recursive:true,force:true});
  });
  const data = createDataSource({socketPath,timeoutMs:2000});
  return {ctx:view(data),sent,socketPath};
}

test('121 snapshots use three console calls, preserve decimal strings and send only authenticated private GETs',async t=>{
  const {ctx,sent} = await fixture(t);
  const results = [];
  const started = performance.now();
  for (let i=0;i<ids.length;i+=50) {
    const slice = ids.slice(i,i+50);
    const answer=await fanqieSources(ctx,query(slice));
    assert.equal(answer.coverage,'batch');
    assert.deepEqual([answer.status,answer.complete,answer.requested,answer.matched],['ok',true,slice.length,slice.length]);
    assert.deepEqual(answer.units,{words:'字',readers:'人'});
    assert.deepEqual(answer.items.map(row=>row.bookId),slice);
    assert.ok(answer.items.every(row=>row.status==='ok' && row.title==='样本'+row.bookId && row.author==='示例作者'
      && row.observedAt===Date.parse(timestamp) && row.metricsObservedAt===Date.parse(measurements)
      && row.readers===0 && row.words===340008 && row.finished===false && row.url.endsWith('/'+row.bookId)));
    assert.doesNotMatch(JSON.stringify(answer),/摘要仅供本机测试|excluded_by_adapter|observations|合成/);
    results.push(answer);
  }
  const durationMs = +(performance.now()-started).toFixed(2);
  assert.deepEqual(results.map(row=>row.matched),[50,50,21]);
  assert.deepEqual(sent.map(row=>row.bookId),ids);
  assert.ok(sent.every(({method,headers})=>method==='GET' && headers['x-muse-console-account']==='example' &&
    headers['x-muse-console-role']==='member' && !headers.cookie && !headers.authorization && !headers.origin));
  t.diagnostic(JSON.stringify({consoleCalls:results.length,stationSocketReads:sent.length,externalRequests:0,durationMs,
    bytes:results.map(r=>Buffer.byteLength(JSON.stringify(r)))}));
});

test('legacy single reads keep their full fields, unknown values and explicit paging',async t=>{
  const {ctx}=await fixture(t);
  const single=await fanqieSources(ctx,{source:'fanqie',bookId:ids[0]});
  assert.equal(single.coverage,'work');
  assert.equal(single.items[0].metrics[0].value,0);
  assert.equal(single.items[0].description,'摘要仅供本机测试');
  assert.deepEqual([single.items[0].finished,single.total,single.limit,single.offset],[false,1,50,0]);
  const {ctx:other}=local(id=>({work:novel(id,{title:null,metadataStatus:'unavailable',author:null,wordCount:null,serialStatus:null,metrics:[]})}));
  const [item]=(await fanqieSources(other,query([ids[0]]))).items;
  assert.deepEqual([item.status,item.metadataStatus,item.title,item.readers,item.words,item.finished],['ok','unavailable',null,null,null,null]);
});

test('invalid, mixed and duplicate arguments never call the station',async()=>{
  const {ctx,calls}=local(ok);
  const bad=[[],null,false,1,'1',['1','1'],['1',2],Array(1),ids.slice(0,51),['1.1'],['-1'],['1 '],['１'],['1'.repeat(31)]];
  const mixed=[{q:'title'},{offset:0},{limit:10},{bookId:'1'},{dramaId:'2'},{board:'sample'},{date:'2026-12-27'},
    {source:'copyright'},{source:'hongguo'},{source:'adx'},{viewer:'other'},{retry:true},{role:'admin'},{offset:undefined}];
  for (const input of [...bad.map(query),...mixed.map(x=>({...query(['1']),...x}))]) {
    await assert.rejects(fanqieSources(ctx,input),{status:400,code:'invalid_source_query'});
  }
  assert.equal(calls.length,0);
  const original=query(['1','01','9'.repeat(30)]);
  const parsed=sourceQuery(original);
  original.bookIds.reverse();
  assert.deepEqual(parsed.bookIds,['1','01','9'.repeat(30)]);
});

test('missing books and held books show the same unknown state, never a fabricated zero',async t=>{
  const {ctx,sent}=await fixture(t,id=>id===ids[2]?404:null);
  ctx.fanqieVisible=row=>row.bookId!==ids[0] && row.title!=='样本'+ids[1];
  const result=await fanqieSources(ctx,query(ids.slice(0,4)));
  assert.deepEqual(result.items.slice(0,3),ids.slice(0,3).map(absent));
  assert.deepEqual([result.status,result.matched,result.complete,result.items[3].readers],['partial',1,false,0]);
  assert.deepEqual(sent.map(x=>x.bookId),ids.slice(1,4));
});

test('batch snapshot response distinguishes zero, unknown, limited and not requested',async t=>{
  const {ctx,sent}=await fixture(t,id=>({ '022':404, '033':429 })[id]);
  assert.deepEqual(await fanqieSources(ctx,transcript.request),transcript.response);
  assert.deepEqual(sent.map(row=>row.bookId),transcript.request.bookIds.slice(0,3));
});

test('full texts omitted from the compact projection are still checked for actual exam holds',async t=>{
  const {ctx}=local(id=>({work:novel(id,{description:id===ids[0]?'本书与隔离试卷关联':'日常测试'})}));
  const state=openState(':memory:',{schemas:[scriptsSchema,originsSchema,examsSchema]});
  t.after(()=>state.close());
  ctx.state=state;
  ctx.hasExam=true;
  delete ctx.fanqieVisible;
  addExam({...ctx,scope:{id:ctx.me.id,role:'admin'}},{category:'exam',hide:'script',names:'隔离试卷'});
  const result=await fanqieSources(ctx,query(ids.slice(0,2)));
  assert.deepEqual(result.items[0],absent(ids[0]));
  assert.equal(result.items[1].status,'ok');
  assert.doesNotMatch(JSON.stringify(result),/隔离试卷/);
});

test('final visibility changes remove previously returned rows from matches without revealing the reason',async()=>{
  const {ctx}=local(ok);
  ctx.recheckFanqie=()=>ctx;
  ctx.recheckSources=async()=>({...ctx,fanqieVisible:r=>r.bookId!==ids[0]});
  const result=await fanqieSources(ctx,query(ids.slice(0,2)));
  assert.deepEqual(result.items[0],absent(ids[0]));
  assert.equal(result.matched,1);
});

test('revoked membership or changed account/role invalidate every result and stop the next request',async()=>{
  for(const change of [c=>({...c,me:{...c.me,disabled:true}}),c=>({...c,readsScripts:false}),c=>({...c,scope:{...c.scope,role:'admin'}}),
    c=>({...c,viewer:{...c.viewer,account:{...c.viewer.account,name:'other'}}}),()=>null]){
    const {ctx,calls}=local(ok);
    ctx.recheckSources=async()=>change(ctx);
    await assert.rejects(fanqieSources(ctx,query(ids.slice(0,4))),denied);
    assert.equal(calls.length,1);
  }
  const {ctx,calls}=local(ok);
  ctx.recheckFanqie=()=>ctx;
  ctx.recheckSources=()=>null;
  await assert.rejects(fanqieSources(ctx,query(ids.slice(0,3))),denied);
  assert.equal(calls.length,3);
});

test('a reader with no right to source data cannot make a query, and final permission changes hide single results',async()=>{
  const {ctx,calls}=local(ok);
  await assert.rejects(fanqieSources({...ctx,readsScripts:false},query(ids.slice(0,2))),denied);
  assert.equal(calls.length,0);
  ctx.recheckFanqie=()=>({...ctx,readsScripts:false});
  await assert.rejects(fanqieSources(ctx,query([ids[0]])),denied);
  assert.equal(calls.length,1);
});

for (const code of [401,403]) {
  test('private station disallows read '+code+' and later IDs remain unrequested',async t=>{
    const {ctx,sent}=await fixture(t,id=>id===ids[1]?code:null);
    await assert.rejects(fanqieSources(ctx,query(ids.slice(0,4))),denied);
    assert.equal(sent.length,2);
  });
}
for(const [code,reason] of [[429,'rate_limited'],[503,'unavailable']]){
  test('private station status '+code+' stops this batch without retrying or losing its first valid row',async t=>{
    const {ctx,sent}=await fixture(t,id=>id===ids[1]?code:null);
    const result=await fanqieSources(ctx,query(ids.slice(0,4)));
    assert.deepEqual(result.items.map(x=>x.status),['ok','unavailable','not_requested','not_requested']);
    assert.deepEqual([result.reason,result.status,result.complete,result.matched],[reason,'partial',false,1]);
    assert.ok(result.items.slice(1).every(item=>item.reason===reason));
    assert.equal(sent.length,2);
    assert.doesNotMatch(JSON.stringify(result),/unpublished_response/);
  });
}

test('unconfigured, origin-only, and old adapters make no network requests',async()=>{
  let n=0;
  const read=()=>{n++;throw new Error('should not be called')};
  for(const data of [null,{socket:true,work:read},{socket:false,fanqieSnapshot:read},createDataSource({origin:'https://example.invalid',fetch:read})]){
    const answer=await fanqieSources(view(data),query(ids.slice(0,5)));
    assert.deepEqual([answer.reason,answer.status,answer.matched,answer.complete],['not_configured','unavailable',0,false]);
    assert.ok(answer.items.every(row=>row.status==='not_requested' && row.reason===answer.reason));
  }
  assert.equal(n,0);
});

test('malformed work, cross-book response and contradictory measurement times stop further requests',async()=>{
  for(const patch of [{sourceId:'1'},{kind:'drama'},{platform:'hongguo'},{metricsObservedAt:'2026-12-28T00:00:00Z'},
    {sourceUrl:'https://example.invalid'},{observedAt:'invalid'},{metrics:null}]){
    const {ctx,calls}=local(id=>({work:novel(id,patch)}));
    const answer=await fanqieSources(ctx,query(ids.slice(0,3)));
    assert.deepEqual(answer.items.map(x=>x.status),['unavailable','not_requested','not_requested']);
    assert.equal(answer.reason,'bad_response');
    assert.equal(calls.length,1);
  }
});

test('station timeout and disconnection never dispatch outstanding IDs',async()=>{
  for(const reason of ['timeout','unreachable']){
    const {ctx,calls}=local(()=>{throw new SourceError(reason)});
    const result=await fanqieSources(ctx,query(ids.slice(0,5)));
    assert.deepEqual([result.status,result.reason,result.matched],['unavailable',reason,0]);
    assert.equal(calls.length,1);
    assert.ok(calls[0].wait>=1&&calls[0].wait<=7000);
  }
});

test('a single deadline is shared across all station reads',async t=>{
  let clock=0;
  t.mock.method(performance,'now',()=>clock);
  const {ctx,calls}=local(id=>{clock+=3500;return ok(id)});
  const result=await fanqieSources(ctx,query(ids.slice(0,4)));
  assert.deepEqual(calls.map(row=>row.wait),[7000,3500]);
  assert.deepEqual(result.items.map(row=>row.status),['ok','ok','not_requested','not_requested']);
  assert.equal(result.reason,'timeout');
  assert.equal(result.matched,2);
});

test('response strips unneeded fields and stays under the maximum even for long escaped texts',async()=>{
  const {ctx}=local(id=>({work:novel(id,{title:'作'+'\u0001'.repeat(499),author:'\u0001'.repeat(500),serialStatus:'\u0001'.repeat(100),
    rank:99999,description:'额'.repeat(30000),tags:Array(100).fill('信'.repeat(200)),metrics:Array(40).fill({key:'k',value:0,label:'n'})})}));
  const result=await fanqieSources(ctx,query(ids.slice(0,50)));
  assert.equal(result.matched,50);
  assert.ok(Buffer.byteLength(JSON.stringify(result))<384*1024);
  for(const row of result.items) {
    assert.equal(row.readers,null);
    for (const key of ['metrics','rank','tags','description','script','observations','coverUrl']) assert.equal(Object.hasOwn(row,key),false);
  }
});
