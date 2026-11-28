import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createServer} from './server.mjs';
import {createService} from './service.mjs';
import {createRunner} from './runner.mjs';
import {createIdentity,gatewayOrigin} from './identity.mjs';
import {createViewers,readViewers,STALE_MS} from './viewers.mjs';
import {clock,episodeFile,memoryObjects,memoryStore,scriptedAdapter,tempDir,T0} from './fixtures.mjs';

const KEY='ab'.repeat(32);
const tokens={'alice-token-0000000000':{accountId:'acc-alice',username:'alice',admin:false},'admin-token-00000000000':{accountId:'acc-admin',username:'admin',admin:true},
 'bob-token-000000000000':{accountId:'acc-bob',username:'bob',admin:false},'lead-token-0000000000':{accountId:'acc-lead',username:'lead',admin:false}};

const open=new Set();
test.afterEach(async()=>{for(const done of open)await done();open.clear();});

async function boot(options={}){
 const store=memoryStore(),objects=memoryObjects(),time=clock(),workDir=await tempDir();
 const adapter=scriptedAdapter(async job=>({episodes:await Promise.all(job.episodes.map(e=>episodeFile(job.workDir,e)))}),{title:'测试剧',episodeCount:3});
 const runner=createRunner({store,objects,adapters:{hongguo:adapter},workDir,keyPrefix:'muse-source',runTimeoutMs:60000,retentionDays:30,now:time.now});
 const viewersFile=join(await tempDir(),'viewers.json');
 await writeFile(viewersFile,JSON.stringify({version:1,generated_at:time.now(),all:['acc-admin'],sees:{'acc-lead':['acc-alice']}}));
 const viewers=createViewers(viewersFile,{now:time.now,refreshMs:0});
 const danmakuCalls=[];
 adapter.danmaku=options.danmaku??(async(workId,episodes)=>{
  danmakuCalls.push([workId,[...episodes]]);
  return {ok:true,seriesId:workId,episodes:episodes.map(episode=>episode===9?{episode,ok:false,code:'RATE_LIMITED',retryable:true}
   :{episode,ok:true,total:1,pages:1,truncated:false,items:[{offsetMs:500,text:`第${episode}集弹幕`,likes:0,plusOnes:0}]})};
 });
 const service=createService({store,objects,adapters:{hongguo:adapter},runner,viewers,workDir,linkSeconds:3600,retentionDays:30,
  danmaku:{cacheMs:60000,maxEpisodes:3,concurrency:1,...options.danmakuLimits},now:time.now});
 const identity=createIdentity({lookup:async token=>tokens[token]??(token==='broken-token-0000000000'?Promise.reject(new Error('down')):null),cacheMs:0,now:time.now});
 const server=createServer({service,identity,serviceKey:Buffer.from(KEY,'hex'),...options.server});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base=`http://127.0.0.1:${server.address().port}`;
 const call=async(path,{method='GET',token,body,headers={}}={})=>{
  const response=await fetch(base+path,{method,headers:{...(token?{'x-muse-account-token':token}:{}),...(body?{'content-type':'application/json'}:{}),...headers},body:body?JSON.stringify(body):undefined});
  return {status:response.status,body:await response.json()};
 };
 let closed=false;
 const done=async()=>{if(closed)return;closed=true;open.delete(done);await runner.stop();await new Promise(resolve=>server.close(resolve));};
 open.add(done);
 return {call,store,runner,done,time,adapter,danmakuCalls};
}
const P='/api/muse-client/source/';
const wait=async runner=>{for(let i=0;i<10;i++){await runner.pump();await new Promise(r=>setTimeout(r,15));}};

test('health needs no sign-in and unknown paths are 404', async()=>{
 const t=await boot();
 assert.deepEqual((await t.call('/healthz')).body,{ok:true});
 assert.equal((await t.call('/nothing')).status,404);
 await t.done();
});

test('missing, rejected and unverifiable tokens are told apart', async()=>{
 const t=await boot();
 assert.equal((await t.call(P+'status')).status,401);
 assert.equal((await t.call(P+'status',{token:'who-is-this-0000000000'})).status,401);
 assert.equal((await t.call(P+'status',{token:'broken-token-0000000000'})).status,503);
 await t.done();
});

test('a download of a whole work: accepted, then ready with links', async()=>{
 const t=await boot();
 const alice='alice-token-0000000000';
 const accepted=await t.call(P+'downloads',{method:'POST',token:alice,body:{workId:'770',purpose:'transcribe'}});
 assert.equal(accepted.status,202);
 assert.equal(accepted.body.total,3);
 assert.equal(accepted.body.title,'测试剧');
 await wait(t.runner);
 const status=await t.call(P+'downloads/'+accepted.body.id,{token:alice});
 assert.equal(status.status,200);
 assert.equal(status.body.state,'done');
 assert.ok(status.body.episodes.every(e=>e.state==='ready'&&e.url.startsWith('https://tos.example/')));
 const again=await t.call(P+'downloads',{method:'POST',token:alice,body:{workId:'770',purpose:'transcribe'}});
 assert.equal(again.status,200);
 assert.equal(again.body.state,'done');
 assert.equal(t.adapter.calls.length,1);
 const quota=await t.call(P+'status',{token:alice});
 assert.equal(quota.body.usedToday,3);
 assert.equal(quota.body.remainingToday,197);
 // Viewing needs a full copy, so the small transcription copy does not serve it.
 const viewing=await t.call(P+'downloads',{method:'POST',token:alice,body:{workId:'770'}});
 assert.equal(viewing.status,202);
 await wait(t.runner);
 assert.deepEqual(t.adapter.calls.map(c=>c.small),[true,false]);
 await t.done();
});

test('a request for some episodes learns the work from the catalog, and goes ahead without it', async()=>{
 const t=await boot();
 const alice='alice-token-0000000000';
 const some=await t.call(P+'downloads',{method:'POST',token:alice,body:{workId:'770',episodes:[2]}});
 assert.equal(some.status,202);
 assert.deepEqual([some.body.title,some.body.episodeCount,some.body.total],['测试剧',3,1]);
 t.adapter.info=async()=>{throw new Error('catalog down');};
 const other=await t.call(P+'downloads',{method:'POST',token:alice,body:{workId:'771',episodes:[1]}});
 assert.equal(other.status,202);
 assert.deepEqual([other.body.title,other.body.episodeCount],[null,null]);
 await wait(t.runner);
 assert.equal((await t.call(P+'downloads/'+other.body.id,{token:alice})).body.state,'done');
 await t.done();
});

test('danmaku answers any signed-in account, reuses episodes it read for a while, and asks again for refused ones', async()=>{
 const t=await boot();
 const alice='alice-token-0000000000';
 const first=await t.call(P+'danmaku?workId=770&episodes=1,9',{token:alice});
 assert.equal(first.status,200);
 assert.deepEqual(first.body.episodes.map(e=>[e.episode,e.ok]),[[1,true],[9,false]]);
 const again=await t.call(P+'danmaku?workId=770&episodes=9,1,2',{token:'bob-token-000000000000'});
 assert.deepEqual(again.body.episodes.map(e=>e.episode),[9,1,2]);
 assert.equal(again.body.episodes[1].items[0].text,'第1集弹幕');
 assert.deepEqual(t.danmakuCalls,[['770',[1,9]],['770',[9,2]]]);
 t.time.advance(60001);
 await t.call(P+'danmaku?workId=770&episodes=1',{token:alice});
 assert.deepEqual(t.danmakuCalls.at(-1),['770',[1]]);
 for(const bad of ['workId=x&episodes=1','workId=770','workId=770&episodes=1,1','workId=770&episodes=0','workId=770&episodes=1,2,3,4','platform=douyin&workId=1&episodes=1']){
  assert.equal((await t.call(P+'danmaku?'+bad,{token:alice})).status,400,bad);
 }
 assert.equal((await t.call(P+'danmaku?workId=770&episodes=1')).status,401);
 await t.done();
});

test('identical danmaku reads join, at most the configured number run at once, and a refused read is a 502', async()=>{
 let running=0,peak=0;
 const gate=Promise.withResolvers();
 const t=await boot({danmaku:async(workId,episodes)=>{
  running++;peak=Math.max(peak,running);
  await gate.promise;running--;
  if(workId==='771')return {ok:false,code:'DEVICE_REGISTRATION_FAILED'};
  if(workId==='772')throw new Error('command crashed');
  return {ok:true,seriesId:workId,episodes:episodes.map(episode=>({episode,ok:true,items:[]}))};
 }});
 const alice='alice-token-0000000000';
 const reads=[t.call(P+'danmaku?workId=770&episodes=1',{token:alice}),t.call(P+'danmaku?workId=770&episodes=1',{token:alice}),
  t.call(P+'danmaku?workId=771&episodes=1',{token:alice}),t.call(P+'danmaku?workId=772&episodes=1',{token:alice})];
 await new Promise(resolve=>setTimeout(resolve,30));
 gate.resolve();
 const [a,b,refused,crashed]=await Promise.all(reads);
 assert.deepEqual([a.status,b.status,refused.status,crashed.status],[200,200,502,502]);
 assert.equal(refused.body.error,'danmaku-unavailable');
 assert.match(refused.body.message,/DEVICE_REGISTRATION_FAILED/);
 assert.equal(peak,1);
 await t.done();
});

test('bad bodies are 400 and an over-large work is refused with advice', async()=>{
 const t=await boot();
 const alice='alice-token-0000000000';
 assert.equal((await t.call(P+'downloads',{method:'POST',token:alice,body:{workId:'abc'}})).status,400);
 t.store.setSetting('maxEpisodesPerRequest',2,'admin',T0);
 const big=await t.call(P+'downloads',{method:'POST',token:alice,body:{workId:'770'}});
 assert.equal(big.status,400);
 assert.equal(big.body.error,'too-many-episodes');
 await t.done();
});

test('people see their own requests; leads see their members; administrators see everyone', async()=>{
 const t=await boot();
 const made=await t.call(P+'downloads',{method:'POST',token:'alice-token-0000000000',body:{workId:'770',episodes:[1]}});
 const id=made.body.id;
 assert.equal((await t.call(P+'downloads/'+id,{token:'bob-token-000000000000'})).status,404);
 assert.equal((await t.call(P+'downloads/'+id,{token:'lead-token-0000000000'})).status,200);
 assert.equal((await t.call(P+'downloads/'+id,{token:'admin-token-00000000000'})).status,200);
 assert.equal((await t.call(P+'downloads',{token:'bob-token-000000000000'})).body.requests.length,0);
 assert.equal((await t.call(P+'downloads?scope=visible',{token:'lead-token-0000000000'})).body.requests.length,1);
 assert.equal((await t.call(P+'downloads?scope=visible',{token:'admin-token-00000000000'})).body.requests.length,1);
 assert.equal((await t.call(P+'downloads?scope=visible',{token:'bob-token-000000000000'})).body.requests.length,0);
 await t.done();
});

test('only administrators read and change settings, and bad values are refused', async()=>{
 const t=await boot();
 const admin='admin-token-00000000000',alice='alice-token-0000000000';
 assert.equal((await t.call(P+'settings',{token:alice})).status,403);
 assert.equal((await t.call(P+'settings',{method:'PUT',token:alice,body:{perPersonDaily:5000}})).status,403);
 assert.equal((await t.call(P+'settings',{token:admin})).body.settings.perPersonDaily,200);
 const changed=await t.call(P+'settings',{method:'PUT',token:admin,body:{perPersonDaily:3,botAccounts:['acc-bob']}});
 assert.equal(changed.body.settings.perPersonDaily,3);
 assert.equal((await t.call(P+'status',{token:alice})).body.dailyLimit,3);
 assert.equal((await t.call(P+'status',{token:'bob-token-000000000000'})).body.bot,true);
 assert.equal((await t.call(P+'settings',{method:'PUT',token:admin,body:{streams:0}})).status,400);
 assert.equal((await t.call(P+'settings',{method:'PUT',token:admin,body:{nothing:1}})).status,400);
 assert.equal((await t.call(P+'settings',{token:admin})).body.log[0].key,'botAccounts');
 await t.done();
});

test('the service key opens the console routes and nothing else does', async()=>{
 const t=await boot();
 await t.call(P+'downloads',{method:'POST',token:'alice-token-0000000000',body:{workId:'770',episodes:[1,2]}});
 await wait(t.runner);
 const S='/api/service/source/';
 assert.equal((await t.call(S+'works?ids=hongguo:770')).status,401);
 assert.equal((await t.call(S+'works?ids=hongguo:770',{headers:{'x-muse-source-key':'cd'.repeat(32)}})).status,401);
 const works=await t.call(S+'works?ids=hongguo:770,hongguo:999,bad',{headers:{'x-muse-source-key':KEY}});
 assert.equal(works.status,200);
 assert.deepEqual(works.body.works[0].readyEpisodes,[1,2]);
 assert.deepEqual([works.body.works[0].title,works.body.works[0].episodeCount],['测试剧',3]);
 assert.deepEqual(works.body.works[1].readyEpisodes,[]);
 assert.equal(works.body.works[2].error,'invalid-id');
 const link=await t.call(S+'link/hongguo/770/1',{headers:{'x-muse-source-key':KEY}});
 assert.match(link.body.url,/^https:\/\/tos\.example\/muse-source\/hongguo\/770\/0001-720p-/);
 assert.equal((await t.call(S+'link/hongguo/770/9',{headers:{'x-muse-source-key':KEY}})).status,404);
 assert.equal((await t.call(P+'summary',{token:'alice-token-0000000000'})).status,403);
 const summary=await t.call(P+'summary',{token:'admin-token-00000000000'});
 assert.equal(summary.body.runs,1);
 assert.equal(summary.body.ok,1);
 await t.done();
});

test('a body over the limit is refused', async()=>{
 const t=await boot();
 const response=await t.call(P+'downloads',{method:'POST',token:'alice-token-0000000000',body:{workId:'770',pad:'x'.repeat(20000)}});
 assert.equal(response.status,413);
 await t.done();
});

test('identity caches a token digest and viewers fail closed when stale', async()=>{
 let lookups=0,now=T0;
 const identity=createIdentity({lookup:async()=>{lookups++;return {accountId:'a',username:'u',admin:false};},cacheMs:1000,now:()=>now});
 const headers={'x-muse-account-token':'t'.repeat(20)};
 await identity(headers);await identity(headers);
 assert.equal(lookups,1);
 now+=2000;await identity(headers);
 assert.equal(lookups,2);
 assert.deepEqual(await identity({}),{denied:'login'});
 assert.throws(()=>gatewayOrigin('http://example.com'),/loopback/);
 const dir=await tempDir();
 const file=join(dir,'v.json');
 await writeFile(file,JSON.stringify({version:1,generated_at:T0,all:['boss'],sees:{lead:['m1']}}));
 assert.ok(readViewers(file,T0+STALE_MS));
 assert.equal(readViewers(file,T0+STALE_MS+1),null);
 assert.equal(readViewers(join(dir,'missing.json'),T0),null);
 const stale=createViewers(file,{now:()=>T0+STALE_MS+1,refreshMs:0});
 assert.deepEqual(stale.scope('boss'),{all:false,accounts:['boss']});
 assert.equal(stale.canManage('boss',true),false);
 const none=createViewers(null);
 assert.equal(none.canManage('x',true),true);
 assert.equal(none.canManage('x',false),false);
});
