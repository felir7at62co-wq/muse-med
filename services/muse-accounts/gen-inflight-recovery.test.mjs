/** Native recovery and polling of already accepted tasks; no uploads, new provider submissions or external transport. */
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import {syncBuiltinESMExports} from 'node:module';
import {inflightRestartFixture,blockedQuery} from './test-fixtures/gen-inflight-restart.mjs';
import {createJubianGen,JubianGenError} from './jubian-gen.mjs';

const original={fetch:globalThis.fetch,httpRequest:http.request,httpGet:http.get,httpsRequest:https.request,httpsGet:https.get,
 netConnect:net.connect,netCreate:net.createConnection,tlsConnect:tls.connect,socketConnect:net.Socket.prototype.connect};
let network=0;
const offline=()=>{network++;throw Error('External transport is forbidden in in-flight recovery');};
globalThis.fetch=offline;http.request=offline;http.get=offline;https.request=offline;https.get=offline;
net.connect=offline;net.createConnection=offline;tls.connect=offline;net.Socket.prototype.connect=offline;syncBuiltinESMExports();
after(()=>{
 globalThis.fetch=original.fetch;http.request=original.httpRequest;http.get=original.httpGet;https.request=original.httpsRequest;https.get=original.httpsGet;
 net.connect=original.netConnect;net.createConnection=original.netCreate;tls.connect=original.tlsConnect;net.Socket.prototype.connect=original.socketConnect;
 syncBuiltinESMExports();assert.equal(network,0);console.log(JSON.stringify({network_attempts:network}));
});

test('all 5001 accepted originals retain lookup opportunities and holds across full rounds and another restart',async t=>{
 const f=await inflightRestartFixture(t);f.seed(5001);
 const wallet=f.ledger.wallet('p:A'),restored=f.start(),budget=Math.ceil(restored.polling/20);
 for(let round=0;round<2;round++)for(let i=0;i<budget;i++)await f.pulse(i===0?1001:0);
 const tail=f.ids.at(-1),seen=new Set(f.calls.map(call=>call.id));
 console.log(JSON.stringify({stage:'accepted-5001',restored:restored.polling,unique_polled:seen.size,tail_polled:seen.has(tail.task),maximum:f.maximum}));
 assert.equal(restored.polling,5001);assert.equal(seen.size,5001);assert.equal(seen.has(tail.task),true);
 assert.deepEqual(f.ledger.wallet('p:A'),wallet);assert.equal(wallet.spent,0);
 assert.equal((await f.request('GET','/api/muse/gen/jobs/'+tail.id)).body.job_id,tail.id);
 const again=await f.restart();assert.equal(again.polling,5001);
 for(let i=0;i<Math.ceil(5001/20);i++)await f.pulse(i===0?1001:0);
 assert.equal(f.calls.filter(call=>call.epoch===2).some(call=>call.id===tail.task),true);
 assert.deepEqual(f.ledger.wallet('p:A'),wallet);
 for(const item of f.ids){const row=f.store.get(item.id);assert.equal(row.status,'running');assert.equal(row.upstream_task_id,item.task);assert.equal(row.params_json,item.params);}
});

test('already tracked tail tasks are not starved by repeatedly due head entries',async t=>{
 const f=await inflightRestartFixture(t,{limits:{pollTracked:3,pollsInFlight:1,pollMs:10}});f.seed(3);f.start();
 for(let i=0;i<6;i++)await f.pulse(11);
 const counts=f.ids.map(item=>f.calls.filter(call=>call.id===item.task).length);
 console.log(JSON.stringify({stage:'tracked-tail',counts}));
 assert.deepEqual(counts,[2,2,2]);
});

test('a failed lookup retains backoff while other accepted originals continue',async t=>{
 const f=await inflightRestartFixture(t,{limits:{pollTracked:2,pollsInFlight:2,pollMs:10},query:async({id})=>{
  if(id==='existing-00001')throw Object.assign(Error('synthetic unavailable'),{kind:'network'});return {state:'queued'};
 }});f.seed(3);const wallet=f.ledger.wallet('p:A');f.start();
 await f.pulse(1);await f.pulse(0);
 assert.equal(f.calls.some(call=>call.id==='existing-00003'),true);
 await f.pulse(10);assert.equal(f.calls.filter(call=>call.id==='existing-00001').length,1);
 await f.pulse(10);assert.equal(f.calls.filter(call=>call.id==='existing-00001').length,2);
 assert.deepEqual(f.ledger.wallet('p:A'),wallet);
});

function statusSequence(t,replies){
 const reads=[];
 t.after(()=>assert.deepEqual(reads,replies.map(()=>['GET','existing-00001'])));
 const provider=createJubianGen({baseUrl:'https://fixture.invalid',key:()=>'synthetic',transport:async({url,method})=>{
  const reply=replies[reads.length];
  reads.push([method,url.split('/').at(-1)]);
  return {status:typeof reply==='number'?reply:200,body:Buffer.from(JSON.stringify(typeof reply==='number'?{}:reply))};
 }});
 return ({id,signal})=>provider.videoStatus(id,{signal});
}

test('a queued or running original survives intermittent misses and settles once on completion',async t=>{
 for(const status of ['queued','running'])await t.test(status,async child=>{
  const live=status==='queued'?{status}:{status,id:'existing-00001'},done={status:'succeeded',content:{video_url:'https://fixture.invalid/out.mp4'}};
  const replies=status==='queued'?[404,live,404,live,404,done]:[404,404,live,404,404,done];
  const output=child.mock.fn(async()=>{});
  const f=await inflightRestartFixture(child,{limits:{pollMs:10},query:statusSequence(child,replies),
   tos:{fetchFromUrl:output,headObject:async()=>({bytes:10,contentType:'video/mp4'})},
   videoCost:({quoteFen})=>({fen:quoteFen,state:'estimated',version:'fixture'})});
  f.seed(1);f.start();
  const [job]=f.ids,wallet=f.ledger.wallet('p:A'),settle=child.mock.method(f.ledger,'settle');
  for(const advance of status==='queued'?[1,20,10,20,10]:[1,20,40,10,20]){
   assert.equal(await f.pulse(advance),1);
   assert.equal(f.store.get(job.id).status,'running');assert.deepEqual(f.ledger.wallet('p:A'),wallet);
  }
  assert.equal(await f.pulse(status==='queued'?20:40),1);
  assert.equal(f.store.get(job.id).status,'done');assert.equal(f.store.get(job.id).upstream_task_id,job.task);
  assert.equal(settle.mock.callCount(),1);assert.equal(output.mock.callCount(),1);
  const charged=f.ledger.wallet('p:A');
  assert.equal(charged.held,0);assert.equal(charged.spent,wallet.held);
  assert.equal((await f.restart()).polling,0);assert.equal(await f.pulse(1000),0);
  assert.deepEqual(f.ledger.wallet('p:A'),charged);assert.equal(f.calls.length,6);
 });
});

test('unknown replies, throttling and a different task do not confirm or lose the original',async t=>{
 for(const [name,answer,delay] of [['unknown',{status:'unknown'},80],['throttled',429,80],
  ['refused',{status:'queued',success:false},10],['error',{status:'running',error:{code:'busy'}},10],
  ['other id',{status:'queued',id:'other'},10],['other task_id',{status:'running',task_id:'other'},10]]){
  await t.test(name,async child=>{
   const f=await inflightRestartFixture(child,{limits:{pollMs:10},query:statusSequence(child,[404,404,answer,404])});
   f.seed(1);f.start();
   const [job]=f.ids,wallet=f.ledger.wallet('p:A');
   for(const advance of [1,20,40])assert.equal(await f.pulse(advance),1);
   assert.equal(f.store.get(job.id).status,'running');assert.equal(await f.pulse(delay-1),0);
   assert.equal(await f.pulse(1),1);assert.equal(f.store.get(job.id).status,'uncertain');
   assert.equal(f.store.get(job.id).error_text,'供应商查不到这个任务，结果不确定');
   assert.deepEqual(f.ledger.wallet('p:A'),wallet);assert.equal(await f.pulse(1000),0);
  });
 }
});

test('concurrent lookups keep separate missing counts, holds and in-flight slots',async t=>{
 const f=await inflightRestartFixture(t,{limits:{pollsInFlight:2,pollMs:10},query:async({id})=>{
  if(id==='existing-00001')throw new JubianGenError('not_found',{status:404});
  return {state:'running'};
 }});
 f.seed(2);f.start();
 const [lost,live]=f.ids,wallet=f.ledger.wallet('p:A');
 for(const advance of [1,20]){assert.equal(await f.pulse(advance),2);assert.equal(f.store.get(lost.id).status,'running');}
 assert.equal(await f.pulse(39),1);assert.equal(await f.pulse(1),1);
 assert.equal(f.maximum,2);assert.equal(f.store.get(lost.id).status,'uncertain');
 assert.equal(f.store.get(live.id).status,'running');assert.equal((await f.restart()).polling,1);
 assert.equal(await f.pulse(1),1);assert.equal(f.calls.at(-1).id,live.task);
 assert.equal(f.calls.filter(call=>call.id===lost.task).length,3);assert.deepEqual(f.ledger.wallet('p:A'),wallet);
});

test('hanging queries keep their slots and original state; a released slot reaches the tail',async t=>{
 const blocked=new Map();
 const f=await inflightRestartFixture(t,{limits:{pollTracked:2,pollsInFlight:2},query:async({id,signal})=>{
  if(id==='existing-00003')return {state:'queued'};
  const waiting=blockedQuery(signal);blocked.set(id,waiting);return await waiting.promise;
 }});f.seed(3);const wallet=f.ledger.wallet('p:A');f.start();
 await f.pulse(1,{busy:2});assert.equal(f.calls.length,2);
 await f.pulse(1001,{busy:2});assert.equal(f.calls.length,2);
 blocked.get('existing-00001').resolve({state:'queued'});
 await f.wait(()=>f.relay.status().polls.running===1);
 await f.pulse(0,{busy:1});assert.equal(f.calls.some(call=>call.id==='existing-00003'),true);
 assert.deepEqual(f.ledger.wallet('p:A'),wallet);
 for(const item of f.ids)assert.equal(f.store.get(item.id).status,'running');
});

test('lowering the new-job threshold does not discard accepted originals or admit another job',async t=>{
 const f=await inflightRestartFixture(t,{limits:{pollTracked:3,pollsInFlight:2,pollMs:10}});f.seed(5);f.start();
 const wallet=f.ledger.wallet('p:A'),restored=await f.restart({pollTracked:1});assert.equal(restored.polling,5);
 for(let i=0;i<5;i++)await f.pulse(11);
 assert.equal(new Set(f.calls.filter(call=>call.epoch===2).map(call=>call.id)).size,5);
 const refused=await f.request('POST','/api/muse/gen/video',{request_id:'new-unaccepted',model:'doubao-seedance-2-5-260628',
  prompt:'synthetic new request',carded:true,duration_sec:5,resolution:'720p',ratio:'9:16'});
 assert.equal(refused.status,429);assert.equal(f.store.byRequest('A','new-unaccepted'),undefined);
 assert.deepEqual(f.ledger.wallet('p:A'),wallet);
});
