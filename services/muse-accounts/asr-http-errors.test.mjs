import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAsrService} from './asr-service.mjs';
import {createAccountServer} from './gateway.mjs';
import {openStore} from './store.mjs';

const bytes=Buffer.from('fixture audio'),hash=createHash('sha256').update(bytes).digest('hex'),origin='https://muse.test';
async function fixture(t,{recognize=async()=>({status:'silent'}),probe=async()=>10,...options}={}){
 const root=await mkdtemp(join(tmpdir(),'muse-asr-http-'));let service,server;const releases=[];
 t.after(async()=>{for(const release of releases)release();if(server?.listening)await new Promise(resolve=>server.close(resolve));if(service)await service.idle();await rm(root,{recursive:true,force:true});});
 service=createAsrService({root,providerKind:'flash',provider:{recognize},probe,maxAudioBytes:1024,maxDurationSeconds:7200,maxDailySeconds:1000,maxDailyJobs:100,maxActiveJobs:1,retentionSeconds:86400,maxConcurrentJobs:1,maxQueuedJobs:1,...options});
 const store=await openStore(join(root,'accounts.json'));await store.create('alice','synthetic-password');await store.create('bob','synthetic-password');await store.create('carol','synthetic-password');
 server=createAccountServer({store,asr:service,publicOrigin:origin,workspaceMode:'desktop'});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const base='http://127.0.0.1:'+server.address().port;
 const cookies=new Map();for(const username of ['alice','bob','carol']){
  const response=await fetch(base+'/login',{method:'POST',headers:{origin},body:new URLSearchParams({username,password:'synthetic-password'}),redirect:'manual'});
  cookies.set(username,response.headers.get('set-cookie').split(';')[0]);
 }
 return {base,service,releases,post:(username='alice',id=randomUUID(),headers={})=>fetch(base+'/api/asr/jobs',{method:'POST',headers:{origin,cookie:cookies.get(username),'content-type':'audio/mpeg','idempotency-key':id,'x-audio-sha256':hash,'x-audio-language':'zh',...headers},body:bytes}),get:(id,username='alice')=>fetch(base+'/api/asr/jobs/'+id,{headers:{cookie:cookies.get(username)}})};
}

test('HTTP status reports an active upload before its durable receipt exists',async t=>{
 const entered=Promise.withResolvers(),release=Promise.withResolvers();let calls=0;
 const env=await fixture(t,{probe:async()=>{entered.resolve();await release.promise;return 10;},recognize:async()=>{calls++;return {status:'silent'};}});env.releases.push(release.resolve);
 const id=randomUUID(),upload=env.post('alice',id);await entered.promise;
 const pending=await env.get(id);assert.equal(pending.status,200);
 assert.deepEqual(await pending.json(),{id,status:'preparing',recovery:{capability:'none',next_action:'wait',automatic_resubmit:false}});
 assert.equal((await env.get(id,'bob')).status,404);assert.equal((await env.get(randomUUID())).status,404);
 release.resolve();assert.equal((await upload).status,202);await env.service.idle();
 assert.equal((await (await env.get(id)).json()).status,'silent');assert.equal(calls,1);
});

test('a rejected upload no longer appears active after its request settles',async t=>{
 const entered=Promise.withResolvers(),release=Promise.withResolvers();let calls=0;
 const env=await fixture(t,{probe:async()=>{entered.resolve();await release.promise;throw Object.assign(Error('invalid audio'),{status:422});},recognize:async()=>{calls++;return {status:'silent'};}});env.releases.push(release.resolve);
 const id=randomUUID(),upload=env.post('alice',id);await entered.promise;
 assert.equal((await env.get(id)).status,200);release.resolve();assert.equal((await upload).status,422);
 assert.equal((await env.get(id)).status,404);assert.equal(calls,0);
});

test('HTTP queue refusal keeps legacy error text and adds a safe retry reason and header',async t=>{
 const entered=Promise.withResolvers(),release=Promise.withResolvers();
 const env=await fixture(t,{recognize:async()=>{entered.resolve();await release.promise;return {status:'silent'};}});env.releases.push(release.resolve);
 assert.equal((await env.post('alice')).status,202);await entered.promise;assert.equal((await env.post('bob')).status,202);
 const response=await env.post('carol');assert.equal(response.status,429);assert.equal(response.headers.get('retry-after'),'2');
 assert.deepEqual(await response.json(),{error:'Cloud transcription queue is full',error_code:'queue_full',retry_after:2});
 release.resolve();await env.service.idle();
});

test('HTTP per-account upload bound is distinguishable from queue capacity',async t=>{
 const entered=Promise.withResolvers(),release=Promise.withResolvers();
 const env=await fixture(t,{maxQueuedJobs:5,maxPendingUploadsPerAccount:1,probe:async()=>{entered.resolve();await release.promise;return 10;}});env.releases.push(release.resolve);
 const first=env.post();await entered.promise;
 const second=await env.post();assert.equal(second.status,429);assert.equal((await second.json()).error_code,'upload_busy');
 release.resolve();assert.equal((await first).status,202);
});

test('HTTP daily quota names the used-up limit and when it opens, without exposing credentials or a Retry-After header',async t=>{
 const env=await fixture(t,{maxDailyJobs:1,now:()=>Date.parse('2027-02-01T23:00:00Z')});assert.equal((await env.post()).status,202);await env.service.idle();
 const response=await env.post();assert.equal(response.status,429);assert.equal(response.headers.get('retry-after'),null);
 assert.deepEqual(await response.json(),{error:'Daily cloud transcription limit reached',error_code:'daily_quota',retry_after:3600,quota:{scope:'account',unit:'jobs',used:1,limit:1}});
});

test('HTTP daily quota on audio length reports seconds used and allowed',async t=>{
 const env=await fixture(t,{maxDailySeconds:15});assert.equal((await env.post()).status,202);await env.service.idle();
 assert.deepEqual((await (await env.post()).json()).quota,{scope:'account',unit:'audio_seconds',used:10,limit:15});
});

test('HTTP job answers say who sent the job, and when it reached the provider and ended',async t=>{
 let clock=Date.parse('2027-02-01T10:00:00Z');
 const entered=Promise.withResolvers(),release=Promise.withResolvers();
 const env=await fixture(t,{now:()=>clock,recognize:async()=>{entered.resolve();await release.promise;return {status:'silent'};}});env.releases.push(release.resolve);
 const id=randomUUID(),accepted=await (await env.post('alice',id,{'x-muse-session':'agent:7.a_b-c'})).json();
 assert.equal(accepted.submitted_by.session,'agent:7.a_b-c');assert.ok(accepted.submitted_by.account_id);assert.equal(accepted.finished_at,undefined);
 await entered.promise;
 const running=await (await env.get(id)).json();
 assert.deepEqual([running.submitted_at,running.finished_at],['2027-02-01T10:00:00.000Z',undefined]);
 clock+=90_000;release.resolve();await env.service.idle();
 clock+=60_000;
 const ended=await (await env.get(id)).json();
 assert.deepEqual([ended.status,ended.submitted_at,ended.finished_at,ended.submitted_by],['silent','2027-02-01T10:00:00.000Z','2027-02-01T10:01:30.000Z',accepted.submitted_by]);
 const unnamed=await (await env.post('bob',randomUUID(),{'x-muse-session':'has spaces'})).json();
 assert.equal('session' in unnamed.submitted_by,false,'a malformed session label is left out');
 await env.service.idle();
});

test('ASR submission and polling share sixty requests per account and return request_rate separately',async t=>{
 const env=await fixture(t),id=randomUUID();assert.equal((await env.post('alice',id)).status,202);
 for(let count=0;count<59;count++)assert.equal((await env.get(id)).status,200);
 const response=await env.get(id);assert.equal(response.status,429);assert.equal(response.headers.get('retry-after'),'60');
 assert.deepEqual(await response.json(),{error:'Cloud transcription request rate exceeded',error_code:'request_rate',retry_after:60});
 assert.equal((await env.post('bob')).status,202);
});
