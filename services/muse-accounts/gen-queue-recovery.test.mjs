/** Mixed pools retain legitimate accepted originals across native SQLite/ledger/clip recovery. */
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import {syncBuiltinESMExports} from 'node:module';
import {queueRestartFixture} from './test-fixtures/gen-queue-restart.mjs';

// This isolated Node test process owns the guard through teardown; the handler has no network listener.
let attempts=0;
const original={fetch:globalThis.fetch,httpRequest:http.request,httpGet:http.get,httpsRequest:https.request,httpsGet:https.get,
 netConnect:net.connect,netCreate:net.createConnection,tlsConnect:tls.connect,socketConnect:net.Socket.prototype.connect};
const offline=()=>{attempts++;throw Error('No external network in mixed-queue recovery tests');};
globalThis.fetch=offline;http.request=offline;https.request=offline;http.get=offline;https.get=offline;
net.connect=offline;net.createConnection=offline;tls.connect=offline;net.Socket.prototype.connect=offline;syncBuiltinESMExports();
after(()=>{
 globalThis.fetch=original.fetch;http.request=original.httpRequest;http.get=original.httpGet;https.request=original.httpsRequest;https.get=original.httpsGet;
 net.connect=original.netConnect;net.createConnection=original.netCreate;tls.connect=original.tlsConnect;net.Socket.prototype.connect=original.socketConnect;
 syncBuiltinESMExports();assert.equal(attempts,0);console.log(JSON.stringify({network_attempts:attempts}));
});
const options=process.env.MUSE_QUEUE_REPLAY_ROOT?{moduleRoot:process.env.MUSE_QUEUE_REPLAY_ROOT}:{};

test('restart retains all four legitimately queued jobs across the two capacity-three pools',async t=>{
 const f=await queueRestartFixture(t,options);await f.fill();
 const queued=f.rows().filter(item=>item.row.status==='queued'),heldBefore=f.ledger.wallet('p:B').held;
 const restored=await f.restart();
 const failed=f.rows().filter(item=>item.row.status==='failed');
 console.log(JSON.stringify({stage:'mixed-recovery',accepted:6,queued_before:queued.length,recovered:restored,
  unexpectedly_failed:failed.map(item=>({key:item.key,code:item.row.error_kind,cost_fen:item.row.cost_fen,
   prompt_retained:Object.hasOwn(JSON.parse(item.row.params_json),'prompt'),hold:f.ledger.charge('gen:'+item.account+':'+item.key)?.state}))}));
 assert.equal(restored.interrupted,0,'each pool and each person was within the same admission limits');
 assert.equal(restored.queued,4);
 for(const original of queued){
  const row=f.store.get(original.id);assert.ok(['queued','running'].includes(row.status));
  assert.equal(row.params_json,original.row.params_json);
  const read=await f.replay(original.key);assert.equal(read.status,202);assert.equal(read.body.job_id,original.id);
 }
 assert.equal(f.ledger.wallet('p:B').held,heldBefore);
 assert.equal(f.ledger.wallet('p:B').spent,0);
 assert.equal((await f.submit('image','B-after-restart','B')).status,429,'B still occupies the combined three-job account allowance');
 const last=queued.find(item=>item.key==='v-B3');assert.equal(f.projects.pendingOurClips().find(clip=>clip.job_id===last.id)?.state,'queued');
 const unanswered=new Set(f.calls.filter(call=>call.phase===1).map(call=>call.prompt));
 assert.equal(f.calls.filter(call=>call.phase>1&&unanswered.has(call.prompt)).length,0,'an unanswered provider call is never resubmitted');
});

test('the same original key reads back a terminal overflow without dispatch or a second hold',async t=>{
 const f=await queueRestartFixture(t,options);await f.fill();
 const before=f.rows().find(item=>item.key==='v-B3'),clip=f.projects.pendingOurClips().find(item=>item.job_id===before.id);
 await f.restart({queueTotal:1});
 const row=f.store.get(before.id),wallet=f.ledger.wallet('p:B'),calls=f.calls.length;
 const receipt=await f.replay(before.key);
 assert.equal(receipt.status,202);assert.equal(receipt.body.job_id,before.id);assert.equal(receipt.body.state,row.status);
 assert.deepEqual(f.ledger.wallet('p:B'),wallet);assert.equal(f.calls.length,calls);
 assert.equal(row.status,'failed');assert.equal(row.error_kind,'interrupted');assert.equal(row.cost_fen,0);assert.equal(row.cost_state,'exact');
 assert.equal(Object.hasOwn(JSON.parse(row.params_json),'prompt'),false);
 assert.equal(f.ledger.charge('gen:B:v-B3').state,'released');
 assert.equal(f.projects.getClip(clip.id).state,'failed');
});

test('restored queues enforce the combined per-person limit and remain unchanged on another recovery',async t=>{
 const f=await queueRestartFixture(t,options);await f.fill();
 const first=await f.restart({queuePerAccount:2});
 assert.equal(first.interrupted,1);assert.equal(first.queued,3);
 const overflow=f.rows().find(item=>item.key==='v-B3');
 assert.equal(overflow.row.status,'failed');assert.equal(f.ledger.charge('gen:B:v-B3').state,'released');
 const wallets=['A','B'].map(id=>f.ledger.wallet('p:'+id));
 const again=await f.restart();assert.equal(again.interrupted,0);
 assert.deepEqual(['A','B'].map(id=>f.ledger.wallet('p:'+id)),wallets);
 assert.equal(f.store.get(overflow.id).status,'failed');
});

test('an existing provider task resumes polling without any resubmission or released hold',async t=>{
 const f=await queueRestartFixture(t,options);
 const id='gj_'+('f'.repeat(24)),requestId='already-accepted';
 const row={id,account_id:'A',request_id:requestId,params_hash:'fixture',kind:'video',provider:'jubian',model:'doubao-seedance-2-5-260628',
  status:'running',upstream_task_id:'task-existing',cost_state:'estimated',quote_fen:30,cost_fen:30,
  units_json:'{}',params_json:JSON.stringify({prompt:'synthetic-already-accepted',model:'doubao-seedance-2-5-260628',duration_sec:5,refs:[]}),
  outputs_json:'[]',attempts_json:'[]',carded:1,created_at:100,started_at:100};
 assert.equal(f.store.insert(row),true);
 assert.equal(f.credit.genHold({account:'A',requestId,kind:'video',model:row.model,quoteFen:30}),null);
 const before=f.ledger.wallet('p:A');
 assert.deepEqual(await f.restart(),{interrupted:0,uncertain:0,queued:0,polling:1});
 f.advance(10000);await f.waitForPoll('task-existing');
 assert.equal(f.calls.length,0);assert.deepEqual(f.polls,['task-existing']);
 assert.equal(f.store.get(id).upstream_task_id,'task-existing');
 assert.deepEqual(f.ledger.wallet('p:A'),before);
 assert.equal((await f.call('GET','/api/muse/gen/jobs/'+id,'A')).body.job_id,id);
});
