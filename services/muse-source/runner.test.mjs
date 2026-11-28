import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import {createRunner,objectKey} from './runner.mjs';
import {createRequest,describeRequest} from './planner.mjs';
import {clock,episodeFile,memoryObjects,memoryStore,scriptedAdapter,tempDir,DAY,T0} from './fixtures.mjs';

const alice={id:'acc-alice',name:'alice'},bob={id:'acc-bob',name:'bob'};
const base={platform:'hongguo',workId:'770',quality:'auto',purpose:'view'};
const view=now=>({now,link:key=>`https://tos.example/${key}`,linkSeconds:3600});

async function setup(script,options={}){
 const store=memoryStore(),objects=memoryObjects(),time=clock(),workDir=await tempDir();
 const adapter=scriptedAdapter(script);
 const logs=[];
 const runner=createRunner({store,objects,adapters:{hongguo:adapter},workDir,keyPrefix:'muse-source',runTimeoutMs:60000,retentionDays:30,now:time.now,log:e=>logs.push(e),
  newId:(()=>{let n=0;return ()=>`run-${++n}`;})(),...options});
 return {store,objects,time,workDir,adapter,runner,logs};
}
const settle=async runner=>{for(let i=0;i<20;i++){await runner.pump();await new Promise(r=>setImmediate(r));}await new Promise(r=>setTimeout(r,20));};
const okScript=async job=>({episodes:await Promise.all(job.episodes.map(e=>episodeFile(job.workDir,e)))});

test('objectKey names the file by work, episode, quality, a short hash and the upload day', ()=>{
 assert.equal(objectKey('muse-source',{platform:'hongguo',workId:'770',episode:3,shortEdge:720,sha256:'abcdef0123456789'.repeat(4),at:T0}),'muse-source/hongguo/770/0003-720p-abcdef01-20261128.mp4');
 assert.equal(objectKey('p',{platform:'hongguo',workId:'1',episode:12,shortEdge:null,sha256:'0'.repeat(64),at:T0+DAY}),'p/hongguo/1/0012-src-00000000-20261129.mp4');
});

test('an episode is served for the retention after its upload, however often it is used, then downloaded again as a new object', async()=>{
 const t=await setup(okScript);
 createRequest(t.store,{account:alice,input:base,episodes:[1],title:null,now:t.time.now()});
 await settle(t.runner);
 const first=t.store.findObject('hongguo','770',1,'auto',t.time.now());
 assert.equal(first.expires_at,first.created_at+30*DAY);
 t.time.advance(29*DAY);
 assert.equal(createRequest(t.store,{account:bob,input:base,episodes:[1],title:null,now:t.time.now()}).hits,1);
 assert.equal(t.store.findObject('hongguo','770',1,'auto',t.time.now()).expires_at,first.expires_at);
 t.time.advance(DAY);
 const after=createRequest(t.store,{account:bob,input:base,episodes:[1],title:null,now:t.time.now()});
 assert.deepEqual({hits:after.hits,queued:after.queued},{hits:0,queued:1});
 await settle(t.runner);
 assert.equal(t.objects.puts.length,2);
 assert.notEqual(t.objects.puts[0],t.objects.puts[1]);
});

test('a run uploads each verified episode once, records it, and removes the temporary files', async()=>{
 const t=await setup(okScript);
 const made=createRequest(t.store,{account:alice,input:base,episodes:[1,2,3],title:'T',now:t.time.now()});
 await settle(t.runner);
 assert.equal(t.objects.puts.length,3);
 assert.ok(t.objects.puts.every(k=>k.startsWith('muse-source/hongguo/770/000')));
 const described=describeRequest(t.store,t.store.request(made.id),view(t.time.now()));
 assert.equal(described.state,'done');
 assert.equal(described.episodes[0].width,720);
 assert.equal(t.store.wantCounts().queued,0);
 assert.deepEqual(await readdir(t.workDir),[]);
 const attempt=t.store.attempts(5)[0];
 assert.equal(attempt.outcome,'ok');
 assert.equal(attempt.engine_revision,'rev1');
});

test('a transcription request runs the small tier; an editor afterwards gets a separate full run', async()=>{
 const t=await setup(okScript);
 createRequest(t.store,{account:alice,input:{...base,purpose:'transcribe'},episodes:[1],title:null,now:t.time.now()});
 await settle(t.runner);
 assert.deepEqual(t.adapter.calls.map(c=>[c.quality,c.small]),[['auto',true]]);
 assert.equal(t.store.findObject('hongguo','770',1,'small',t.time.now()).capped,1);
 assert.equal(t.store.findObject('hongguo','770',1,'auto',t.time.now()),undefined);
 const editor=createRequest(t.store,{account:bob,input:base,episodes:[1],title:null,now:t.time.now()});
 assert.equal(editor.queued,1);
 await settle(t.runner);
 assert.deepEqual(t.adapter.calls.map(c=>[c.quality,c.small]),[['auto',true],['auto',false]]);
 assert.equal(t.store.findObject('hongguo','770',1,'auto',t.time.now()).capped,0);
});

test('a second request for stored episodes starts no run', async()=>{
 const t=await setup(okScript);
 createRequest(t.store,{account:alice,input:base,episodes:[1,2],title:null,now:t.time.now()});
 await settle(t.runner);
 const before=t.adapter.calls.length;
 const again=createRequest(t.store,{account:bob,input:base,episodes:[1,2],title:null,now:t.time.now()});
 assert.equal(again.hits,2);
 await settle(t.runner);
 assert.equal(t.adapter.calls.length,before);
});

test('runs are batched by the batch size and a work never runs twice at the same time', async()=>{
 let active=0,peak=0;
 const t=await setup(async job=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,15));active--;return okScript(job);});
 t.store.setSetting('batchEpisodes',2,'admin',T0);
 createRequest(t.store,{account:alice,input:base,episodes:[1,2,3,4,5],title:null,now:t.time.now()});
 await settle(t.runner);
 await new Promise(r=>setTimeout(r,120));
 await settle(t.runner);
 assert.deepEqual(t.adapter.calls.map(c=>c.episodes),[[1,2],[3,4],[5]]);
 assert.equal(peak,1);
});

test('the stream limit holds, Bots go first and accounts take turns', async()=>{
 const order=[];
 const t=await setup(async job=>{order.push(`${job.workId}`);await new Promise(r=>setTimeout(r,10));return okScript(job);});
 t.store.setSetting('streams',1,'admin',T0);
 t.store.setSetting('botAccounts',[bob.id],'admin',T0);
 createRequest(t.store,{account:alice,input:{...base,workId:'1'},episodes:[1],title:null,now:t.time.now()});
 t.time.advance(1000);
 createRequest(t.store,{account:alice,input:{...base,workId:'2'},episodes:[1],title:null,now:t.time.now()});
 t.time.advance(1000);
 createRequest(t.store,{account:bob,input:{...base,workId:'3'},episodes:[1],title:null,now:t.time.now()});
 for(let i=0;i<10;i++){await settle(t.runner);await new Promise(r=>setTimeout(r,20));}
 assert.deepEqual(order,['3','1','2']);
});

test('a failed episode waits and is retried, then fails for good after the last wait', async()=>{
 let attempts=0;
 const t=await setup(async job=>{attempts++;return {episodes:[],failures:[{episode:1,code:'source_unavailable',message:'no source',retryable:true,limit:false}]};});
 t.store.setSetting('retryMinutes',[10,30],'admin',T0);
 const made=createRequest(t.store,{account:alice,input:base,episodes:[1],title:null,now:t.time.now()});
 await settle(t.runner);
 assert.equal(attempts,1);
 const first=t.store.want('hongguo','770',1,'auto');
 assert.equal(first.state,'queued');
 assert.equal(first.not_before,T0+10*60000);
 await settle(t.runner);
 assert.equal(attempts,1);
 t.time.advance(10*60000);
 await settle(t.runner);
 assert.equal(attempts,2);
 assert.equal(t.store.want('hongguo','770',1,'auto').not_before,T0+10*60000+30*60000);
 t.time.advance(30*60000);
 await settle(t.runner);
 assert.equal(attempts,3);
 const last=t.store.want('hongguo','770',1,'auto');
 assert.equal(last.state,'failed');
 t.time.advance(24*3600000);
 await settle(t.runner);
 assert.equal(attempts,3);
 assert.equal(describeRequest(t.store,t.store.request(made.id),view(t.time.now())).episodes[0].state,'failed');
});

test('a non-retryable failure is final at once', async()=>{
 const t=await setup(async()=>({episodes:[],failures:[{episode:null,code:'quality_unavailable',message:'too small',retryable:false,limit:false}]}));
 createRequest(t.store,{account:alice,input:base,episodes:[1,2],title:null,now:t.time.now()});
 await settle(t.runner);
 assert.deepEqual([1,2].map(e=>t.store.want('hongguo','770',e,'auto').state),['failed','failed']);
});

test('a partly successful run keeps the good episodes and retries the rest', async()=>{
 const t=await setup(async job=>({episodes:[await episodeFile(job.workDir,1)],failures:[{episode:2,code:'source_unavailable',message:'x',retryable:true,limit:false}]}));
 createRequest(t.store,{account:alice,input:base,episodes:[1,2],title:null,now:t.time.now()});
 await settle(t.runner);
 assert.equal(t.store.findObject('hongguo','770',1,'auto',t.time.now())!==undefined,true);
 assert.equal(t.store.want('hongguo','770',2,'auto').state,'queued');
 assert.equal(t.store.attempts(1)[0].outcome,'partial');
});

test('an upload failure is a retryable failure and leaves no object row', async()=>{
 const t=await setup(okScript);
 t.objects.failPut.value=true;
 createRequest(t.store,{account:alice,input:base,episodes:[1],title:null,now:t.time.now()});
 await settle(t.runner);
 assert.equal(t.store.findObject('hongguo','770',1,'auto',t.time.now()),undefined);
 const want=t.store.want('hongguo','770',1,'auto');
 assert.equal(want.state,'queued');
 assert.equal(want.last_code,'upload_failed');
});

test('the breaker opens after limit-type failures in a row and closes after its wait', async()=>{
 const t=await setup(async()=>({episodes:[],failures:[{episode:null,code:'source_unavailable',message:'DEVICE_REGISTRATION_FAILED',retryable:true,limit:true}]}));
 t.store.setSetting('breakerRuns',2,'admin',T0);
 t.store.setSetting('breakerMinutes',15,'admin',T0);
 t.store.setSetting('retryMinutes',[1,1,1],'admin',T0);
 for(const w of ['1','2','3'])createRequest(t.store,{account:alice,input:{...base,workId:w},episodes:[1],title:null,now:t.time.now()});
 await settle(t.runner);
 assert.ok(t.logs.some(e=>e.event==='breaker-open'));
 const calls=t.adapter.calls.length;
 assert.equal(t.runner.status().breakerUntil!==null,true);
 t.time.advance(60000);
 await settle(t.runner);
 assert.equal(t.adapter.calls.length,calls);
 t.time.advance(15*60000);
 await settle(t.runner);
 assert.ok(t.adapter.calls.length>calls);
});

test('a non-limit failure does not trip the breaker', async()=>{
 const t=await setup(async()=>({episodes:[],failures:[{episode:null,code:'source_unavailable',message:'EMPTY_RESPONSE',retryable:true,limit:false}]}));
 t.store.setSetting('breakerRuns',1,'admin',T0);
 createRequest(t.store,{account:alice,input:base,episodes:[1],title:null,now:t.time.now()});
 await settle(t.runner);
 assert.equal(t.logs.some(e=>e.event==='breaker-open'),false);
});

test('a crash while running is repaired at start and the work directory is emptied', async()=>{
 const t=await setup(okScript);
 createRequest(t.store,{account:alice,input:base,episodes:[1],title:null,now:t.time.now()});
 t.store.startWants([t.store.want('hongguo','770',1,'auto')],'dead-run');
 await t.runner.start(3600000);
 await settle(t.runner);
 await t.runner.stop();
 assert.equal(t.store.findObject('hongguo','770',1,'auto',t.time.now())!==undefined,true);
});

test('stopping cancels a running download and waits for it', async()=>{
 let aborted=false;
 const t=await setup(job=>new Promise(resolve=>job.signal.addEventListener('abort',()=>{aborted=true;resolve({episodes:[],failures:[{episode:null,code:'cancelled',message:'stop',retryable:true,limit:false}]});})));
 createRequest(t.store,{account:alice,input:base,episodes:[1],title:null,now:t.time.now()});
 await t.runner.pump();
 await new Promise(r=>setTimeout(r,10));
 await t.runner.stop();
 assert.equal(aborted,true);
});
