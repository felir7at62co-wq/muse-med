import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readdir,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {setImmediate as immediate} from 'node:timers/promises';
import {createAsrService} from './asr-service.mjs';

const audio=Buffer.from('synthetic processing-timeout audio'),hash=createHash('sha256').update(audio).digest('hex');
const storage={key:id=>id,assertPrivateBeforeUpload:async()=>{},upload:async()=>{},signedReadUrl:async()=>'https://signed.invalid/audio',assertPrivateAndReadable:async()=>{},remove:async()=>{}};
const limits={storage,probe:async()=>10,maxAudioBytes:1024,maxDurationSeconds:600,maxDailySeconds:72000,maxDailyJobs:100,maxActiveJobs:1,retentionSeconds:86400,maxQueuedJobs:5,maxConcurrentJobs:2,pollIntervalMs:20,queryBackoffMaxMs:80,queryBlockedRetryMs:200,maxProcessingSeconds:5};
const deferred=()=>Promise.withResolvers();

async function receipt(root,id){
 for(const name of await readdir(join(root,'jobs'))){if(!name.endsWith('.json'))continue;const job=JSON.parse(await readFile(join(root,'jobs',name),'utf8'));if(job.id===id)return job;}
 assert.fail('Missing receipt');
}
async function until(predicate){const deadline=performance.now()+5000;while(performance.now()<deadline){const result=await predicate();if(result)return result;await immediate();}assert.fail('Expected durable ASR transition');}

function fixture(t,query,extra={}){
 return (async()=>{
  const root=await mkdtemp(join(tmpdir(),'muse-asr-processing-timeout-'));let submissions=0,queries=0;
  const service=createAsrService({root,...limits,provider:{submit:async()=>{submissions++;},query:async input=>{queries++;return await query(input);}},...extra});
  t.after(async()=>{await Promise.allSettled([service.close()]);await rm(root,{recursive:true,force:true});});
  return {root,service,submissions:()=>submissions,queries:()=>queries,submit:(account=randomUUID())=>{const id=randomUUID();return service.submit(account,id,hash,'zh',Readable.from(audio)).then(job=>({id,job}));}};
 })();
}

test('a job still processing past the bound reports an unknown outcome and keeps querying its original task',async t=>{
 let clock=Date.now(),calls=0;const release=deferred();
 const env=await fixture(t,async()=>{
  if(++calls===1){clock+=6000;return {status:'processing'};}
  await release.promise;return {status:'complete',segments:[{start:0,end:1,text:'late words'}]};
 },{now:()=>clock});
 const {id}=await env.submit('alice');
 const timedOut=await until(async()=>{const job=await receipt(env.root,id);return job.status==='uncertain'?job:undefined;});
 assert.equal(timedOut.processingTimedOutAtMs,clock);assert.ok(Number.isFinite(timedOut.submittedAtMs));assert.ok(timedOut.taskId);
 const status=await env.service.get('alice',id);
 assert.equal(status.status,'uncertain');assert.deepEqual(status.recovery,{capability:'query_original_task',next_action:'poll_original',automatic_resubmit:false});
 release.resolve();await env.service.idle();
 const finished=await receipt(env.root,id);
 assert.equal(finished.status,'complete');assert.equal(finished.taskId,timedOut.taskId);assert.equal(env.submissions(),1);assert.equal(env.queries(),2);
});

test('the sweep marks a submitted receipt with no live worker as uncertain without resubmitting it',async t=>{
 let clock=Date.now();
 const env=await fixture(t,async()=>({status:'private'}),{now:()=>clock,maxConcurrentJobs:1});
 const {id}=await env.submit('alice');
 await until(async()=>env.service.diagnostics().occupancy.workers===1);
 await until(async()=>env.service.diagnostics().occupancy.workers===0);
 const stuck=await receipt(env.root,id);
 assert.equal(stuck.status,'processing');assert.ok(Number.isFinite(stuck.submittedAtMs));assert.ok(stuck.taskId);
 clock+=6000;await env.service.sweep();
 const timedOut=await receipt(env.root,id);
 assert.equal(timedOut.status,'uncertain');assert.equal(timedOut.processingTimedOutAtMs,clock);assert.equal(timedOut.taskId,stuck.taskId);assert.equal(env.submissions(),1);
 const status=await env.service.get('alice',id);
 assert.equal(status.status,'uncertain');assert.deepEqual(status.recovery,{capability:'query_original_task',next_action:'inspect_receipt',automatic_resubmit:false});
});

test('responses report each account outstanding receipt count without writing it into receipts',async t=>{
 const gate=deferred();
 const env=await fixture(t,async()=>{await gate.promise;return {status:'complete',segments:[{start:0,end:1,text:'spoken'}]};});
 const first=await env.submit('alice');
 assert.equal(first.job.account_inflight,1);
 const other=await env.submit('bob');
 assert.equal(other.job.account_inflight,1);
 const queued=await env.submit('alice');
 assert.equal(queued.job.account_inflight,2);assert.equal(queued.job.queued,true);
 assert.equal((await receipt(env.root,first.id)).account_inflight,undefined);
 gate.resolve();
 await env.service.idle();
 const finished=await env.service.get('alice',first.id);
 assert.equal(finished.status,'complete');assert.equal(finished.account_inflight,0);
 assert.equal((await env.service.get('bob',other.id)).account_inflight,0);
});
