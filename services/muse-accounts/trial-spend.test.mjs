/** Exercises the original account, credit and HTTPS forwarding handlers with an in-process final payer. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash,generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import http from 'node:http';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import https from 'node:https';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable,Writable} from 'node:stream';
import {DatabaseSync} from 'node:sqlite';
import {Worker} from 'node:worker_threads';
import {createAccountServer} from './gateway.mjs';
import {createCreditStore} from './credit-store.mjs';
import {createCredit} from './credit.mjs';
import {openStore} from './store.mjs';
import {openSessionStore} from './session-store.mjs';
import {openGlobalModels} from './global-models.mjs';
import {trialModelMapping} from './desktop-models.mjs';
import {resolveModelFallback} from './model-fallback.mjs';
import {trialEvidenceBytes} from './trial-spend.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const endpoint='https://payer.invalid/v1/chat/completions';
const route='fixture',model='text',origin='https://desktop.invalid';
const history={protectedMicros:20,upperMicros:18,walletUpperMicros:19,evidenceId:'synthetic-close'};
const plan={roundId:'sample',limitMicros:100,history,batches:[
 {id:'first',limitMicros:40},
 {id:'second',limitMicros:60},
]};
const scope={roundId:plan.roundId,batchId:'first',projectId:'sample-project',route,model};
const messages=text=>[{role:'user',content:text}];

function payer(t,now){
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const signed=(kind,data)=>({...data,signature:sign(null,trialEvidenceBytes(kind,data),privateKey).toString('base64url')});
 const calls=[],quotes=[],pending=new Map();
 const state={cap:10,mode:'ok',quote:'ok',paid:0,requests:0,upstream:model};
 const authority={publicKey,quote(request){
  if(request.upstreamModel!==state.upstream||request.connectionSha256!==hash(JSON.stringify([route,endpoint,state.upstream,'private-fixture'])))return null;
  if(state.quote==='absent')return null;
  const proof=signed('ceiling',{requestSha256:request.requestSha256,evidenceId:'fixture-rate-v1',maxMicros:state.cap,
   validFrom:now()-100,expiresAt:now()+(state.quote==='expired'?0:state.expiryMs??60000)});
  if(state.quote==='invalid')proof.maxMicros++;
  if(request.purpose==='dispatch'){quotes.push(request);pending.set(request.wireSha256,request);}
  else assert.equal(request.purpose,'handoff');
  return proof;
 }};
 t.mock.method(https,'request',(url,options,receive)=>{
  state.onPost?.();
  state.requests++;assert.equal(url.href,endpoint);assert.equal(options.method,'POST');
  const request=new Writable({signal:options.signal,write(chunk,encoding,done){
   const key=hash(chunk),grant=pending.get(key);
   pending.delete(key);
   const upstreamId='supplier_'+(calls.length+1),item={grant,upstreamId,model:JSON.parse(chunk).model};
   calls.push(item);
   // Only the unrelated ordinary-login test has no price agreement.
   if(grant){assert.equal(chunk.length,grant.bytes);state.paid+=Math.min(state.cap,7);}
   if(state.mode==='connect'){done(Object.assign(Error('simulated'),{code:'ECONNREFUSED'}));return;}
   if(state.mode==='disconnect'){done(Object.assign(Error('simulated'),{code:'ECONNRESET'}));return;}
   if(state.mode==='timeout'){done(Object.assign(Error('simulated'),{code:'ETIMEDOUT'}));return;}
   if(state.mode==='hang'){state.entered();return;}
   const status=state.mode==='failure'?503:200;
   const result=status!==200?{error:{code:'upstream_error'}}:
    {choices:state.mode==='empty'?[]:[{index:0,message:{role:'assistant',content:'ok'},finish_reason:'stop'}],usage:{prompt_tokens:2,completion_tokens:1}};
   const stream=JSON.parse(chunk).stream;
   const data=stream?'data: '+JSON.stringify(result)+'\n\ndata: [DONE]\n\n':JSON.stringify(result);
   const response=Readable.from([Buffer.from(data)]);
   response.statusCode=status;response.headers={'content-type':stream?'text/event-stream':'application/json','x-oneapi-request-id':upstreamId};
   receive(response);done();
  }});
  request.setTimeout=()=>request;return request;
 });
 return {authority,state,calls,quotes,final:(index,micros)=>signed('final',{requestSha256:calls[index].grant.requestSha256,evidenceId:'close-'+index,micros})};
}

async function fixture(t,{round=plan,withAuthority=true,mode='enforce',workspaceMode='desktop',activate=true,withPolicy=true,directory}={}){
 t.mock.method(console,'info',()=>{});
 const home=await mkdtemp(join(tmpdir(),'trial-spend-'));
 t.after(()=>rm(home,{recursive:true,force:true}));
 let time=Date.now();
 const now=()=>time,mock=payer(t,now);
 const store=await openStore(join(home,'synthetic.json'));
 await store.create('editor','mock');await store.create('reader','mock');
 const [owner,other]=store.list(),accounts={ownerId:owner.id,get:id=>store.get(id),list:()=>store.list()};
 const models=directory??{key:'private-fixture',upstream:model,revision:3,
  metadata:()=>({revision:models.revision,providers:{fixture:{displayName:'Fixture',models:[{id:model},{id:'backup'}]}}}),
  resolve:(provider,id)=>provider===route&&[model,'backup'].includes(id)?
   {model:id===model?models.upstream:id,apiKey:models.key,baseURL:'https://payer.invalid/v1',maxTokens:64,reasoningEfforts:false}:undefined};
 const dbFile=join(home,'trial.sqlite');
 const state={withAuthority,mode,withCredit:true,blank:false,withPolicy,estimate:2,
  policy:request=>({basis:'supplier_final',evidenceId:'synthetic-company',requestSha256:request.requestSha256,maxMicros:request.maxMicros})};
 const forwarded={ensure:0,requests:0,upgrades:0};
 const runtime={async ensure(){
  forwarded.ensure++;
  if(!workspace)throw Error('Unexpected workspace request');
  return {upstream:'http://127.0.0.1:'+workspace.address().port,bootstrapPath:join(home,'bootstrap')};
 }};
 let workspace;
 if(workspaceMode==='cloud'){
  workspace=http.createServer((req,res)=>{
   if(req.url==='/bootstrap'){res.writeHead(200,{'set-cookie':'scope=synthetic'});res.end();return;}
   forwarded.requests++;res.writeHead(202,{'content-type':'application/json'});res.end('{"queued":true}');
  });
  workspace.on('upgrade',(req,socket)=>{forwarded.upgrades++;socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');});
  await new Promise(resolve=>workspace.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{workspace.closeAllConnections();workspace.close(resolve);}));
  await writeFile(join(home,'bootstrap'),'http://127.0.0.1:'+workspace.address().port+'/bootstrap');
 }
 async function start(){
  const ledger=createCreditStore(new DatabaseSync(state.blank?':memory:':dbFile),{now,migrate:true});
  const sessions=await openSessionStore(join(home,'sessions.json'),{now});
  const pricing={tokenYuan:()=>({yuan:state.estimate/1e6,state:'exact',version:'fixture'})};
  const credit=createCredit({store:ledger,mode:()=>state.mode,pricing,accounts,now,
   trialWalletPolicy:state.withPolicy?request=>state.policy(request):undefined,
   trialAuthority:state.withAuthority?mock.authority:undefined,supplierUnmatchedMs:1000});
  const server=createAccountServer({store,sessionStore:sessions,publicOrigin:origin,globalModels:models,publicModelIds:[model,'backup'],
   modelFallback:resolveModelFallback({MUSE_MODEL_FALLBACK_CHAIN:'fixture/text,fixture/backup'}),credit:state.withCredit?credit:undefined,now,workspaceMode,runtime});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port;
  const close=async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await sessions.flush?.();ledger.close();};
  return {ledger,sessions,credit,url,close,server};
 }
 let service=await start();
 t.after(()=>service.close());
 const restart=async()=>{await service.close();service=await start();};
 for(const a of [owner,other])service.credit.transfer({actor:owner.id,requestId:'fund-'+a.id,from:'company',to:'p:'+a.id,fen:1000,via:'console'});
 service.ledger.trialSpend.openRound(round);
 async function login(name='editor'){
  const response=await fetch(service.url+'/login',{method:'POST',headers:{origin},redirect:'manual',body:'username='+name+'&password=mock'});
  assert.equal(response.status,303);
  const token=response.headers.get('set-cookie').split(';')[0].split('=')[1];
  return {...service.sessions.get(token),token};
 }
 const assignment={...scope,validFrom:time-100,expiresAt:time+60000};
 function bind(session,input={}){
  return service.server.prepareTrial(session,{...assignment,...input});
 }
 const signedIn=await login(),decision=activate?await bind(signedIn):null;
 async function request(path,session,headers,body,signal){
  const response=await fetch(service.url+path,{method:body?'POST':'GET',headers:{origin,...headers.cookie?{}:{authorization:'Bearer '+session.token},'content-type':'application/json',...headers},
   body:body?JSON.stringify(body):undefined,signal});
  const data=await response.text();
  return {status:response.status,body:response.headers.get('content-type')?.includes('application/json')?JSON.parse(data):data,
   serverId:response.headers.get('x-muse-server-request-id')};
 }
 const chat=(text,{session=signedIn,clientId=randomUUID(),headers={},body={},signal,path='/api/desktop-models/fixture/chat/completions'}={})=>
  request(path,session,{...clientId?{'x-muse-client-request-id':clientId}:{},...headers},{model,messages:messages(text),...body},signal);
 const read=(clientId,session=signedIn)=>request('/api/desktop-models/trial-budget',session,clientId?{'x-muse-client-request-id':clientId}:{});
 return {mock,models,state,now,advance:ms=>{time+=ms;},get ledger(){return service.ledger;},get credit(){return service.credit;},dbFile,
  login,bind,signedIn,chat,read,restart,decision,forwarded,request,
  get url(){return service.url;},get sessions(){return service.sessions;}};
}
function refused(response,reason){
 assert.equal(response.status,402);assert.equal(response.body.error.code,'quota_exhausted');
 assert.equal(response.body.error.quota_kind,'trial_budget');assert.equal(response.body.error.trial_reason,reason);
}

test('no supplier bound, unknown history, bad signatures, and expired quotes send zero POSTs',async t=>{
 const f=await fixture(t,{withAuthority:false});
 const result=await f.chat('blocked');refused(result,'no_ceiling');
 assert.equal((await f.read()).body.reason,'no_ceiling');
 f.state.withAuthority=true;await f.restart();assert.equal((await f.bind(f.signedIn)).ready,true);
 for(const quote of ['absent','invalid','expired']){
  f.mock.state.quote=quote;refused(await f.chat('blocked'),'no_ceiling');
 }
 assert.equal(f.mock.calls.length,0);assert.equal((await f.read()).body.batch.protectedMicros,0);
 assert.equal(f.ledger.wallet('p:'+f.signedIn.id).held,0);
});

test('a protected history amount without a verified upper bound is never treated as final',async t=>{
 const f=await fixture(t,{round:{...plan,history:{protectedMicros:20}}});
 refused(await f.chat('blocked'),'history_unknown');
 assert.equal((await f.read()).body.round.protectedMicros,20);
 assert.equal(f.mock.calls.length,0);
});

test('ordinary turns, tools, compression, and review share one cap across reconnects and restarts',async t=>{
 const f=await fixture(t),id=randomUUID();
 const first=await f.chat('write',{clientId:id});assert.equal(first.status,200);
 assert.equal(f.mock.calls[0].grant.serverId,first.serverId);
 refused(await f.chat('write',{clientId:id}),'duplicate');
 refused(await f.chat('write',{body:{stream:true,temperature:0.3}}),'duplicate');
 refused(await f.chat('changed',{clientId:id}),'duplicate');
 assert.equal((await f.chat('',{body:{messages:[...messages('write'),{role:'tool',content:'result'}],stream:true}})).status,200);
 assert.equal((await f.chat('compress')).status,200);
 await f.restart();
 refused(await f.chat('write',{clientId:id}),'duplicate');
 assert.equal((await f.chat('review')).status,200);
 refused(await f.chat('more'),'limit');
 assert.equal(f.mock.calls.length,4);assert.equal(f.mock.state.paid,28);
 const read=await f.read(id);assert.equal(read.body.attempt.serverRequestId,first.serverId);
 assert.equal(read.body.round.protectedMicros,60);assert.equal(read.body.batch.protectedMicros,40);
 assert.equal(read.body.remainingMicros,0);assert.equal(read.body.attempt.finalMicros,null);
 assert.doesNotMatch(JSON.stringify(read.body),/payer\.invalid|private-fixture|write|project|account|session|requestSha256/);
});

test('two batches compete for one history-adjusted balance, including concurrent calls and reconnection',async t=>{
 const f=await fixture(t),other=await f.login('reader');assert.equal((await f.bind(other,{batchId:'second'})).ready,true);
 const burst=await Promise.all(Array.from({length:9},(_,index)=>f.chat('first '+index)));
 assert.equal(burst.filter(response=>response.status===200).length,4);
 for(const response of burst.filter(r=>r.status!==200))refused(response,'limit');
 assert.equal(f.mock.calls.length,4);assert.equal((await f.read()).body.reason,'limit');
 await f.restart();
 const terms=f.ledger.trialSpend.openRound(plan);
 assert.match(terms,/^[a-f0-9]{64}$/);
 assert.throws(()=>f.ledger.trialSpend.openRound({...plan,limitMicros:101}),/Invalid trial/);
 const more=await Promise.all(Array.from({length:8},(_,index)=>f.chat('second '+index,{session:other})));
 assert.equal(more.filter(response=>response.status===200).length,4);
 for(const response of more.filter(r=>r.status!==200))refused(response,'limit');
 const total=(await f.read(undefined,other)).body;
 assert.equal(total.round.protectedMicros,100);assert.equal(total.round.historyUpperMicros,18);
 assert.equal(total.batch.protectedMicros,40);assert.equal(total.batch.limitMicros,60);
 assert.equal(total.remainingMicros,0);assert.equal(f.mock.calls.length,8);assert.equal(f.mock.state.paid,56);
});

test('a dedicated sign-in owns all three turns, its scope, receipts and stop, leaving other logins unchanged',async t=>{
 const f=await fixture(t),ordinary=await f.login(),other=await f.login('reader'),id=randomUUID();
 refused(await f.chat('missing id',{clientId:null}),'request_id');
 refused(await f.chat('wrong model',{body:{model:'backup'}}),'scope');
 refused(await f.chat('image',{path:'/api/muse/gen/jobs'}),'route');
 f.models.key='another-fixture';refused(await f.chat('route changed'),'no_ceiling');f.models.key='private-fixture';
 assert.equal(f.mock.calls.length,0);
 for(let n=0;n<3;n++){
  const res=await f.chat('task '+n,{clientId:n===0?id:randomUUID(),
   headers:{'x-muse-trial-batch':'second','x-muse-session-key':'not-owner'},body:{batchId:'second',projectId:'not-owner',partId:'ignored'}});
  assert.equal(res.status,200);
 }
 assert.ok(f.mock.calls.every(({grant:g})=>g.batchId===scope.batchId&&g.projectId===scope.projectId&&g.account===f.signedIn.id));
 assert.equal((await f.read()).body.batch.protectedMicros,30);
 assert.equal((await f.bind(f.signedIn,{batchId:'second'})).ready,false);
 f.ledger.trialSpend.stop(f.signedIn);await f.restart();
 refused(await f.chat('stopped'),'stopped');
 assert.equal((await f.read(id)).body.attempt.protectedMicros,10);
 for(const session of [ordinary,other]){
  assert.equal((await f.read(id,session)).status,404);
  assert.equal((await f.chat('ordinary',{clientId:null,session})).status,200);
 }
 assert.equal(f.mock.calls.length,5);assert.equal(f.mock.quotes.length,3);
});

test('only a trusted terminal statement reduces the held maximum, once, even after expiry',async t=>{
 const f=await fixture(t),id=randomUUID(),original=await f.chat('publish',{clientId:id});
 assert.equal(original.status,200);
 const {upstreamId}=f.mock.calls[0];
 f.credit.supplierCharges([{requestId:upstreamId,micros:4}]);
 const prior=(await f.read(id)).body.attempt;
 assert.equal(prior.observedMicros,4);assert.equal(prior.protectedMicros,10);assert.equal(prior.finalMicros,null);
 const proof=f.mock.final(0,7);
 f.advance(60001);refused(await f.chat('late'),'outside_window');
 await f.restart();
 const ledger=f.ledger.trialSpend;
 assert.throws(()=>ledger.settle(original.serverId,{...proof,micros:1}),/Invalid trial/);
 assert.throws(()=>ledger.settle(randomUUID(),proof),/Invalid trial/);
 assert.equal(ledger.settle(original.serverId,proof),'final');
 assert.equal(ledger.settle(original.serverId,proof),'final');
 const result=(await f.read(id)).body;
 assert.equal(result.attempt.finalMicros,7);assert.equal(result.reason,'outside_window');
 assert.equal(result.batch.protectedMicros,7);assert.equal(result.round.protectedMicros,27);
 assert.equal(f.mock.calls.length,1);
});

test('supplier contradictions retain the uncapped observation and stop both batches across restart',async t=>{
 const f=await fixture(t),other=await f.login('reader'),id=randomUUID();assert.equal((await f.bind(other,{batchId:'second'})).ready,true);
 const original=await f.chat('publish',{clientId:id});
 const ledger=f.ledger.trialSpend;
 assert.equal(ledger.settle(original.serverId,f.mock.final(0,7)),'final');
 assert.equal(ledger.settle(original.serverId,f.mock.final(0,6)),'disputed');
 f.credit.supplierCharges([{requestId:f.mock.calls[0].upstreamId,micros:119}]);
 await f.restart();
 const result=(await f.read(id)).body;
 assert.equal(result.attempt.finalMicros,7);assert.equal(result.attempt.observedMicros,119);
 assert.equal(result.attempt.protectedMicros,119);assert.equal(result.round.protectedMicros,139);
 refused(await f.chat('late'),'disputed');refused(await f.chat('other',{session:other}),'disputed');
 assert.equal(f.mock.calls.length,1);
});

test('a connection error, uncertain write, timeout and refusal each hold one maximum with no fallback',async t=>{
 const f=await fixture(t);
 for(const mode of ['connect','disconnect','timeout','failure']){
  const id=randomUUID();f.mock.state.mode=mode;
  const response=await f.chat(mode,{clientId:id});assert.ok(response.status>=500);
  refused(await f.chat(mode,{clientId:id}),'duplicate');
  const row=(await f.read(id)).body.attempt;
  assert.equal(row.state,'unsettled');assert.equal(row.protectedMicros,10);
  assert.deepEqual(row.wallet,{state:'held',heldMicros:10,spentMicros:null});
 }
 assert.equal(f.mock.calls.length,4);assert.ok(f.mock.calls.every(entry=>entry.model===model));
 assert.equal((await f.read()).body.batch.protectedMicros,40);
 f.mock.state.mode='ok';refused(await f.chat('retry'),'limit');
});

test('cancellation after dispatch and a competing retry leave a single unresolved charge',async t=>{
 const f=await fixture(t),id=randomUUID(),controller=new AbortController();
 f.mock.state.mode='hang';
 const entered=new Promise(resolve=>{f.mock.state.entered=resolve;});
 const active=f.chat('in flight',{clientId:id,signal:controller.signal});
 await entered;
 refused(await f.chat('in flight',{clientId:id}),'duplicate');
 refused(await f.chat('in flight'),'duplicate');
 const closed=Promise.withResolvers(),finish=f.credit.chatFinish;
 f.credit.chatFinish=input=>{const result=finish(input);closed.resolve(input.requestId);return result;};
 controller.abort();await assert.rejects(active,{name:'AbortError'});
 assert.equal(await closed.promise,f.mock.calls[0].grant.serverId);
 f.mock.state.mode='ok';await f.restart();
 assert.equal((await f.read(id)).body.attempt.protectedMicros,10);
 assert.equal(f.ledger.wallet('p:'+f.signedIn.id).held,10);
 refused(await f.chat('in flight'),'duplicate');assert.equal(f.mock.calls.length,1);
});

function authorize(session){
 return {cookie:'__Host-muse='+session.token};
}
function upgrade(f,session,path){
 return new Promise((resolve,reject)=>{
  const req=http.request(f.url+path,{headers:{...authorize(session),origin,connection:'Upgrade',upgrade:'websocket',
   'sec-websocket-key':'dGhlIHNhbXBsZSBub25jZQ==','sec-websocket-version':'13'}});
  req.on('response',response=>{response.resume();resolve(response.statusCode);});
  req.on('upgrade',(response,socket)=>{socket.destroy();resolve(response.statusCode);});
  req.on('error',reject);req.setTimeout(3000,()=>req.destroy(Error('Synthetic upgrade timed out')));req.end();
 });
}

test('an ordinary login never implies trial readiness and the issuer and meter must remain available',async t=>{
 const f=await fixture(t,{activate:false}),session=f.signedIn;
 assert.equal((await f.read()).status,404);
 assert.equal((await f.bind({...session,id:'0000000000000000'})).ready,false);
 assert.equal((await f.bind({...session,revision:99})).ready,false);
 assert.equal((await f.read()).status,404);
 f.state.mode='off';assert.equal((await f.bind(session)).reason,'metering');
 refused(await f.chat('no meter'),'metering');
 f.state.mode='enforce';f.mock.state.quote='absent';
 assert.equal((await f.bind(session)).reason,'no_ceiling');assert.equal(f.mock.state.requests,0);
 f.mock.state.quote='ok';
 const launch=await f.bind(session),check=(await f.read()).body;
 assert.equal(launch.ready,true);assert.equal(launch.managed,true);assert.equal(launch.metered,true);
 assert.equal(launch.scopeSha256,check.scopeSha256);assert.match(check.scopeSha256,/^[a-f0-9]{64}$/);
 assert.equal(check.remainingMicros,40);
 f.state.mode='off';refused(await f.chat('meter stopped'),'metering');
 f.state.mode='enforce';f.models.upstream='other';refused(await f.chat('model changed'),'scope');
 f.models.upstream=model;f.mock.state.cap=11;refused(await f.chat('terms changed'),'no_ceiling');
 f.mock.state.cap=10;assert.equal(f.mock.state.requests,0);assert.equal((await f.chat('consented')).status,200);
 await f.sessions.revoke(session.token,'session_signed_out');
 assert.equal((await f.chat('invalid login')).status,401);assert.equal(f.mock.state.requests,1);
});

test('a dedicated sign-in cannot grant credentials, start other services, or upgrade after its window',async t=>{
 const f=await fixture(t);
 for(const path of ['/api/muse.account','/api/muse/identity','/api/muse/profile','/api/desktop-models/providers','/api/desktop-models/trial-budget']){
  const result=await f.request(path,f.signedIn,authorize(f.signedIn));assert.equal(result.status,200,path);
 }
 for(const path of ['/login','/api/desktop-login/start','/api/workbench-login/grant','/desktop-login','/api/kb/access','/auth/feishu/bind',
  '/api/muse/gen/jobs','/api/muse/credit/transfer','/api/muse/mcp','/api/web/search','/api/asr/jobs','/api/session/prompt','/api/session.prompt']){
  refused(await f.request(path,f.signedIn,authorize(f.signedIn),{sample:true}),'route');
 }
 for(const path of ['/api/session/subscribe','/api/workbench?scope=organization','/api/muse.account?muse_admin=unused','/workspace','/api/settings/describe']){
  refused(await f.request(path,f.signedIn,authorize(f.signedIn)),'route');
 }
 assert.equal(await upgrade(f,f.signedIn,'/api/desktop/connect'),403);
 f.advance(60001);
 refused(await f.request('/api/session/prompt',f.signedIn,authorize(f.signedIn),{sample:true}),'route');
 assert.equal(await upgrade(f,f.signedIn,'/api/session/subscribe'),403);
 assert.equal((await f.read()).body.reason,'outside_window');
 assert.equal(f.mock.state.requests,0);
});

test('a cloud workspace receives ordinary prompts and subscriptions but no managed ones, including after stop',async t=>{
 const f=await fixture(t,{workspaceMode:'cloud'}),ordinary=await f.login(),managed=f.signedIn;
 const prompt=session=>f.request('/api/session/prompt',session,authorize(session),{sample:true});
 const subscribe=session=>upgrade(f,session,'/api/session/subscribe');
 refused(await prompt(managed),'route');assert.equal(await subscribe(managed),403);
 refused(await f.request('/api/workbench?scope=self',managed,authorize(managed)),'route');
 f.ledger.trialSpend.stop(managed);await f.restart();
 refused(await prompt(managed),'route');assert.equal(await subscribe(managed),403);
 assert.deepEqual(f.forwarded,{ensure:0,requests:0,upgrades:0});
 assert.equal((await prompt(ordinary)).status,202);assert.equal(await subscribe(ordinary),101);
 assert.equal(f.forwarded.requests,1);assert.equal(f.forwarded.upgrades,1);
 assert.equal(f.mock.state.requests,0);
});

test('a durable restriction survives a missing meter or empty ledger without converting to an ordinary login',async t=>{
 const f=await fixture(t),ordinary=await f.login();
 assert.equal(f.decision.ready,true);
 assert.equal(f.sessions.get(f.signedIn.token).trialOnly,true);
 assert.equal(f.sessions.get(ordinary.token).trialOnly,undefined);
 const clientId=randomUUID();
 assert.equal((await f.chat('first',{clientId})).status,200);
 for(const withCredit of [false,true]){
  f.state.withCredit=withCredit;f.state.blank=withCredit;await f.restart();
  refused(await f.chat('lost source'),'source_missing');
  refused(await f.request('/api/session/prompt',f.signedIn,authorize(f.signedIn),{sample:true}),'route');
  assert.equal(await upgrade(f,f.signedIn,'/api/desktop/connect'),403);
  assert.equal((await f.bind(f.signedIn)).ready,false);
  if(withCredit)f.credit.transfer({actor:ordinary.id,requestId:'fund-blank',from:'company',to:'p:'+ordinary.id,fen:100,via:'console'});
  assert.equal((await f.chat('ordinary',{session:ordinary})).status,200);
 }
 f.state.blank=false;await f.restart();
 const restored=await f.read(clientId);
 assert.equal(restored.body.attempt.protectedMicros,10);
 refused(await f.chat('first',{clientId}),'duplicate');
 assert.equal(f.mock.state.requests,3);
});

async function connectedDesktop(f,ordinary){
 const socket=new WebSocket(f.url.replace('http:','ws:')+'/api/desktop/connect',{headers:{...authorize(ordinary),origin}});
 const deviceId=randomUUID(),seen={requests:0,subscriptions:0};
 await once(socket,'open');
 const ready=once(socket,'message');
 socket.send(JSON.stringify({type:'connect',version:1,deviceId}));
 assert.equal(JSON.parse((await ready)[0]).type,'ready');
 socket.on('message',bytes=>{
  const packet=JSON.parse(bytes);
  const send=body=>socket.send(JSON.stringify(body));
  if(packet.type==='request-start')seen.requests++;
  if(packet.type==='request-chunk')send({type:'request-ack',seq:packet.seq,id:packet.id});
  if(packet.type==='request-end'){
   send({type:'response-start',status:202,id:packet.id,headers:{}});
   send({type:'response-end',id:packet.id});
  }
  if(packet.type==='ws-open'){
   seen.subscriptions++;
   send({type:'ws-accept',statusCode:101,wsId:packet.wsId,replyHeaders:{}});
  }
 });
 return {seen,deviceId,close:()=>socket.terminate()};
}

for(const reason of ['history_unknown','no_ceiling','limit','stopped']){
 test('an online computer accepts ordinary work only when the trial is '+reason,async t=>{
  t.mock.method(console,'log',()=>{});
  const round=reason==='history_unknown'?{...plan,history:{protectedMicros:20}}:
   reason==='limit'?{...plan,history:{...history,upperMicros:100}}:plan;
  const f=await fixture(t,{round,withAuthority:reason!=='no_ceiling'}),trial=f.signedIn,ordinary=await f.login();
  if(reason==='stopped')f.ledger.trialSpend.stop(trial);
  assert.equal((await f.read()).body.reason,reason);
  const device=await connectedDesktop(f,ordinary);
  try{
   const prefix='/desktop/'+device.deviceId;
   assert.equal((await f.bind(ordinary)).reason,'in_use');
   for(const path of ['/api/session/prompt','/api/session.prompt',prefix+'/api/session/prompt']){
    refused(await f.request(path,trial,authorize(trial),{sample:true}),'route');
   }
   for(const path of ['/api/desktop/connect','/api/session/subscribe',prefix+'/api/remote.mux']){
    assert.equal(await upgrade(f,trial,path),403);
   }
   refused(await f.chat('denied'),reason);
   assert.deepEqual(device.seen,{requests:0,subscriptions:0});assert.equal(f.mock.state.requests,0);
   assert.equal((await f.request(prefix+'/api/session/prompt',ordinary,authorize(ordinary),{sample:true})).status,202);
   assert.equal(await upgrade(f,ordinary,prefix+'/api/remote.mux'),101);
   assert.deepEqual(device.seen,{requests:1,subscriptions:1});assert.equal(f.mock.state.requests,0);
  }finally{device.close();}
 });
}

test('a missing historical ceiling is completed once on the original round without reopening it or losing a hold',async t=>{
 const round={...plan,history:{protectedMicros:20}},f=await fixture(t,{round});
 assert.equal(f.decision.ready,false);assert.equal(f.decision.reason,'history_unknown');
 const evidence={roundId:round.roundId,upperMicros:85,walletUpperMicros:80,evidenceId:'synthetic-history'};
 const terms=f.ledger.trialSpend.confirmHistory(round.roundId,evidence);
 assert.equal((await f.bind(f.signedIn)).ready,true);
 assert.equal((await f.chat('new')).status,200);
 await f.restart();
 assert.equal(f.ledger.trialSpend.openRound(round),terms);
 assert.equal(f.ledger.trialSpend.confirmHistory(round.roundId,evidence),terms);
 assert.equal((await f.read()).body.round.protectedMicros,95);
 refused(await f.chat('newer'),'limit');assert.equal(f.mock.state.requests,1);
 assert.throws(()=>f.ledger.trialSpend.confirmHistory(round.roundId,{...evidence,upperMicros:0}),/Invalid trial/);
 assert.equal((await f.read()).body.round.protectedMicros,95);
 refused(await f.chat('after conflict'),'disputed');assert.equal(f.mock.state.requests,1);
});

test('restricted login renewal, sign-out, revocation and ordinary sign-ins survive reopening independently',async t=>{
 const home=await mkdtemp(join(tmpdir(),'trial-auth-'));t.after(()=>rm(home,{recursive:true,force:true}));
 const file=join(home,'temporary.json'),expiry=Date.now()+60000,id='1234567890abcdef';
 let sessions=await openSessionStore(file);
 const item={id,revision:1,expiry},active=await sessions.issue(item),ordinary=await sessions.issue(item);
 assert.equal(await sessions.restrictTrial(active),true);
 assert.equal(await sessions.restrictTrial(active),true);
 assert.equal(await sessions.extend(active,expiry+5000),true);
 sessions=await openSessionStore(file);
 assert.deepEqual(sessions.get(active),{...item,trialOnly:true,expiry:expiry+5000});assert.deepEqual(sessions.get(ordinary),item);
 assert.equal(sessions.size(),2);
 const ending=sessions.revoke(active,'session_signed_out');assert.equal(sessions.get(active),undefined);
 assert.equal(await ending,true);assert.equal(sessions.ended(active),'session_signed_out');
 assert.equal(await sessions.restrictTrial(active),false);
 const second=await sessions.issue(item);assert.equal(await sessions.restrictTrial(second),true);
 assert.equal(await sessions.revokeAccount(id,'disabled'),2);
 assert.equal(sessions.ended(second),'disabled');
 sessions=await openSessionStore(file);assert.equal(sessions.size(),0);
});

test('an approved scope cannot cold-start with an unallocated wallet, expire during an offer or lose its payer',async t=>{
 const f=await fixture(t,{activate:false,round:{...plan,limitMicros:50000000,batches:[{id:'first',limitMicros:20000000}]}});
 f.mock.state.cap=11000000;
 assert.equal((await f.bind(f.signedIn)).reason,'wallet');
 assert.equal(f.mock.state.requests,0);
 f.mock.state.cap=10;assert.equal((await f.bind(f.signedIn)).ready,true);
 f.state.withAuthority=false;await f.restart();
 refused(await f.chat('no payer'),'no_ceiling');
 f.state.withAuthority=true;await f.restart();
 const quote=f.mock.authority.quote;
 f.mock.authority.quote=input=>{const result=quote(input);f.advance(60001);return result;};
 refused(await f.chat('late offer'),'outside_window');assert.equal(f.mock.state.requests,0);
});

test('a successful but empty answer is counted once, and the active fallback chain still works for ordinary logins',async t=>{
 const f=await fixture(t),id=randomUUID(),ordinary=await f.login();
 f.mock.state.mode='empty';assert.equal((await f.chat('empty',{clientId:id})).status,200);
 assert.equal(f.mock.state.requests,1);assert.equal((await f.read(id)).body.attempt.protectedMicros,10);
 assert.equal((await f.chat('regular',{session:ordinary})).status,200);
 assert.deepEqual(f.mock.calls.map(item=>item.model),[model,model,'backup']);
 assert.equal((await f.read()).body.batch.protectedMicros,10);
});

for(const mode of ['record','enforce'])test('one '+mode+' wallet hold outlives estimates, cleanup and restart, then settles once with the supplier',async t=>{
 const f=await fixture(t,{mode}),account=f.signedIn.id,clientId=randomUUID();
 const money=()=>{const {spent,held}=f.ledger.wallet('p:'+account);return {spent,held};};
 let atPost;
 f.mock.state.onPost=()=>{atPost=money();f.state.estimate=125;};
 const response=await f.chat('trial',{clientId,headers:{'x-muse-project':'wrong','x-muse-batch':'other'}});
 const key='chat:'+response.serverId,proof=f.mock.final(0,7),requestId=f.mock.calls[0].upstreamId;
 assert.equal(response.status,200);
 assert.deepEqual(atPost,{spent:0,held:10});
 assert.deepEqual(money(),atPost);
 assert.equal(f.ledger.charge(key).batch_id,scope.batchId);assert.equal(f.ledger.charge(key).project,scope.projectId);
 assert.equal(f.credit.supplierCharges([{requestId,micros:9}]),0);
 f.advance(31*60000);
 assert.equal(f.ledger.staleHolds(f.now()-30*60000).length,0);
 assert.equal(f.ledger.release(key),false);
 assert.equal(f.ledger.rehold(key,1),false);
 assert.throws(()=>f.ledger.settle({key,micros:125}),/trial_settlement_required/);
 assert.throws(()=>f.ledger.correct({chargeKey:key,correctionId:'adjust',micros:20,reason:'test'}),/trial_settlement_required/);
 assert.deepEqual(money(),atPost);
 f.ledger.trialSpend.stop(f.signedIn);
 f.state.withPolicy=false;await f.restart();
 assert.deepEqual(money(),atPost);
 assert.equal(f.credit.supplierResume(),0);
 const ledger=f.ledger.trialSpend;
 assert.equal(ledger.settle(response.serverId,proof),'final');
 assert.equal(ledger.settle(response.serverId,proof),'final');
 assert.deepEqual(money(),{spent:7,held:0});
 assert.deepEqual((await f.read(clientId)).body.attempt.wallet,{state:'exact',spentMicros:7,heldMicros:0});
 assert.equal((await f.read(clientId)).body.round.protectedMicros,27);
 assert.equal(f.ledger.spending({account}).byKind[0].calls,1);
 f.credit.supplierCharges([{requestId,micros:7}]);assert.deepEqual(money(),{spent:7,held:0});
 assert.equal(f.ledger.charge(key).basis,'trial_final');
 assert.throws(()=>f.ledger.correct({chargeKey:key,correctionId:'redo',micros:99,reason:'test'}),/trial_settlement_required/);
 f.credit.supplierCharges([{requestId,micros:129}]);
 const disputed=(await f.read(clientId)).body;
 assert.equal(disputed.reason,'disputed');assert.equal(disputed.attempt.observedMicros,129);
 assert.equal(disputed.round.protectedMicros,149);assert.deepEqual(money(),{spent:7,held:0});
 assert.equal(f.mock.state.requests,1);
});

test('the same person can use ordinary pricing and corrections without releasing or recharging a dedicated request',async t=>{
 const f=await fixture(t),ordinary=await f.login(),account=f.signedIn.id;
 const wallet=()=>f.ledger.wallet('p:'+account);
 f.state.estimate=125;
 const dedicated=await f.chat('inside');
 assert.equal(wallet().held,10);assert.equal(wallet().spent,0);
 assert.equal((await f.chat('outside',{session:ordinary})).status,200);
 assert.equal(wallet().held,10);assert.equal(wallet().spent,125);
 const requestId=f.mock.calls[1].upstreamId;
 assert.equal(f.credit.supplierCharges([{requestId,micros:7}]),1);
 assert.equal(f.credit.supplierCharges([{requestId,micros:129}]),1);
 assert.equal(wallet().spent,129);assert.equal(wallet().held,10);
 assert.equal((await f.read()).body.batch.protectedMicros,10);
 assert.equal(f.ledger.trialSpend.settle(dedicated.serverId,f.mock.final(0,7)),'final');
 assert.equal(wallet().spent,136);assert.equal(wallet().held,0);
 assert.equal((await f.read()).body.batch.protectedMicros,7);
});

test('a supplier signature cannot authorize the wallet or replace its historical bound',async t=>{
 const f=await fixture(t,{withPolicy:false});
 assert.equal(f.decision.reason,'wallet_policy');
 assert.equal((await f.chat('no company approval')).status,402);
 f.state.withPolicy=true;await f.restart();
 const policy=f.state.policy,active=await f.bind(f.signedIn);assert.equal(active.ready,true);
 for(const wrong of [{basis:'estimate'},{requestSha256:hash('different')},{maxMicros:9},{evidenceId:''}]){
  f.state.policy=request=>request.purpose==='handoff'?policy(request):{...policy(request),...wrong};
  refused(await f.chat('invalid'), 'wallet_policy');
 }
 f.state.policy=async request=>policy(request);
 refused(await f.chat('asynchronous approval'),'wallet_policy');
 f.state.policy=()=>{throw Error('unavailable');};
 refused(await f.chat('missing policy'),'wallet_policy');
 f.state.withPolicy=false;await f.restart();
 assert.equal((await f.read()).body.reason,'wallet_policy');
 refused(await f.chat('lost authority'),'wallet_policy');
 assert.equal(f.mock.state.requests,0);
 assert.equal(f.ledger.charges({account:f.signedIn.id}).length,0);
});

test('missing wallet history refuses new spending and supplier coverage cannot fill that gap',async t=>{
 const f=await fixture(t,{round:{...plan,history:{...history,walletUpperMicros:undefined}}});
 assert.equal(f.decision.reason,'wallet_history_unknown');
 refused(await f.chat('unchecked history'),'wallet_history_unknown');
 assert.equal((await f.read()).body.round.walletHistoryUpperMicros,null);
 assert.equal(f.mock.state.requests,0);
});

test('one higher wallet history bound is counted once and the prior amount cannot be replaced',async t=>{
 const round={...plan,history:{...history,walletUpperMicros:90}},f=await fixture(t,{round});
 assert.equal(f.decision.remainingMicros,10);
 assert.equal((await f.chat('bounded')).status,200);
 assert.equal((await f.read()).body.round.protectedMicros,100);
 refused(await f.chat('too much'),'limit');
 assert.throws(()=>f.ledger.trialSpend.openRound(plan),/Invalid trial/);
 assert.equal(f.mock.state.requests,1);
});

test('a signed amount above the per-call maximum records the full risk and never turns into a smaller final',async t=>{
 const f=await fixture(t),clientId=randomUUID(),answer=await f.chat('excess',{clientId});
 assert.equal(f.ledger.trialSpend.settle(answer.serverId,f.mock.final(0,144)),'disputed');
 const state=(await f.read(clientId)).body;
 assert.equal(state.reason,'disputed');assert.equal(state.attempt.finalMicros,null);
 assert.equal(state.attempt.observedMicros,144);assert.equal(state.round.protectedMicros,164);
 assert.deepEqual(state.attempt.wallet,{state:'held',heldMicros:10,spentMicros:null});
 refused(await f.chat('late'),'disputed');
 assert.equal(f.mock.state.requests,1);
});

test('reservation and terminal settlement roll back both records on either write failure',async t=>{
 const f=await fixture(t),db=new DatabaseSync(f.dbFile),account=f.signedIn.id;
 t.after(()=>db.close());
 const clientId=randomUUID(),call=()=>f.chat('transaction',{clientId});
 for(const fault of [
  "BEFORE INSERT ON charges WHEN NEW.basis='trial_hold'",
  "BEFORE UPDATE ON wallets WHEN NEW.held>OLD.held",
  "BEFORE INSERT ON meta WHEN NEW.key LIKE '%:attempt:%'",
  "BEFORE INSERT ON meta WHEN NEW.key LIKE '%:input:%'",
 ]){
  db.exec("CREATE TRIGGER fail_write "+fault+" BEGIN SELECT RAISE(ABORT,'synthetic write fault'); END");
  refused(await call(),'unavailable');
  db.exec('DROP TRIGGER fail_write');
  assert.equal(f.mock.state.requests,0);
  assert.equal(f.ledger.wallet('p:'+account).held,0);
  assert.equal(f.ledger.charges({account}).length,0);
  assert.equal((await f.read(clientId)).status,404);
  assert.equal((await f.read()).body.round.protectedMicros,20);
 }
 const response=await call();assert.equal(response.status,200);assert.equal(f.mock.state.requests,1);
 const settle=()=>f.ledger.trialSpend.settle(response.serverId,f.mock.final(0,7));
 for(const fault of [
  "BEFORE UPDATE ON wallets WHEN NEW.spent>OLD.spent",
  "BEFORE UPDATE ON meta WHEN NEW.key LIKE '%:round:%'",
  "BEFORE UPDATE ON meta WHEN NEW.key LIKE '%:attempt:%'",
 ]){
  db.exec("CREATE TRIGGER fail_write "+fault+" BEGIN SELECT RAISE(ABORT,'synthetic write fault'); END");
  assert.throws(settle,/synthetic write fault/);db.exec('DROP TRIGGER fail_write');
  const prior=(await f.read(clientId)).body;
  assert.equal(prior.round.protectedMicros,30);assert.equal(prior.attempt.state,'unsettled');
  assert.deepEqual(prior.attempt.wallet,{state:'held',heldMicros:10,spentMicros:null});
  assert.equal(f.ledger.wallet('p:'+account).spent,0);
 }
 assert.equal(settle(),'final');assert.equal(settle(),'final');
 assert.equal(f.ledger.wallet('p:'+account).spent,7);
 assert.equal((await f.read()).body.round.protectedMicros,27);
});

async function testDirectory(t){
 const dir=await mkdtemp(join(tmpdir(),'trial-directory-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'directory.json');
 const provider={api:'openai-completions',baseURL:'https://payer.invalid/v1',apiKeyEnv:'FIXTURE',
  models:[{id:model,upstreamModelId:'lab/model-alpha',maxTokens:64},{id:'backup',maxTokens:64}]};
 const legacy={...provider,models:[{id:'gpt-6.1-sol'}]};
 const entry={version:2,revision:3,metadataRevision:3,providers:{fixture:provider,yunying:legacy,'jubian-gpt':{...legacy,baseURL:'https://other.invalid/v1'}},
  credentials:{FIXTURE:'private-fixture'}};
 await writeFile(file,JSON.stringify(entry),{mode:0o600});
 return openGlobalModels(file);
}

test('the native public model maps only to its approved upstream, version and connection',async t=>{
 const directory=await testDirectory(t);
 const f=await fixture(t,{directory,activate:false});
 const mapping=trialModelMapping(directory,route,model);
 assert.deepEqual(mapping,{revision:3,upstreamModelId:'lab/model-alpha',connectionSha256:hash(JSON.stringify([route,endpoint,'lab/model-alpha','private-fixture']))});
 f.mock.state.upstream=mapping.upstreamModelId;
 const owner=f.signedIn,decision=await f.bind(owner,{mapping});
 assert.equal(decision.ready,true);
 const policy=f.state.policy;
 f.state.policy=request=>{
  assert.equal(request.model,model);assert.equal(request.upstreamModel,mapping.upstreamModelId);
  assert.equal(request.catalogRevision,mapping.revision);assert.equal(request.connectionSha256,mapping.connectionSha256);
  return policy(request);
 };
 const clientId=randomUUID(),response=await f.chat('approved mapping',{clientId});
 assert.equal(response.status,200);
 const {model:actual,grant}=f.mock.calls[0];
 assert.equal(actual,mapping.upstreamModelId);
 assert.equal(grant.model,model);assert.equal(grant.upstreamModel,actual);
 assert.equal(f.ledger.trialSpend.settle(response.serverId,f.mock.final(0,7)),'final');
 assert.equal((await f.read(clientId)).body.attempt.wallet.spentMicros,7);
 refused(await f.chat('client selects private ID',{body:{model:mapping.upstreamModelId}}),'route');
 refused(await f.chat('client selects another public model',{body:{model:'backup'}}),'scope');
 await directory.mutate({ns:'llm-pi-ai',expectedRevision:3,ops:[{op:'set',path:['providers','fixture','displayName'],value:'updated'}]});
 assert.equal((await f.read(clientId)).body.reason,'route');
 refused(await f.chat('different revision'),'scope');
 assert.equal(f.mock.state.requests,1);
});

test('the account gateway refuses missing mapping approval and stale connection or directory approval before handoff',async t=>{
 const directory=await testDirectory(t),mapping=trialModelMapping(directory,route,model);
 const f=await fixture(t,{directory,activate:false});
 f.mock.state.upstream=mapping.upstreamModelId;
 for(const wrong of [undefined,{...mapping,upstreamModelId:'other'},{...mapping,connectionSha256:hash('bad')},{...mapping,revision:2}]){
  const session=await f.login();
  const result=await f.bind(session,wrong?{mapping:wrong}:{});
  assert.equal(result.ready,false);assert.equal(result.reason,'route');
  assert.equal((await f.chat('incorrect binding',{session})).status,402);
 }
 assert.equal((await f.bind(f.signedIn,{mapping})).ready,true);
 await directory.setCredential('FIXTURE','changed-fixture');
 assert.equal((await f.read()).body.reason,'route');
 refused(await f.chat('key changed'),'scope');
 assert.equal(f.mock.state.requests,0);
 assert.equal(f.ledger.charges({account:f.signedIn.id}).length,0);
});

test('a provider redirect stays available for ordinary chats but cannot serve a direct-only trial',async t=>{
 const directory=await testDirectory(t),id='gpt-6.1-sol';
 assert.equal(directory.resolve('yunying',id).baseURL,'https://other.invalid/v1');
 assert.equal(directory.resolve('yunying',id,{directOnly:true}),undefined);
 assert.equal(trialModelMapping(directory,'yunying',id),undefined);
 const f=await fixture(t,{directory,activate:false});
 assert.equal((await f.bind(f.signedIn,{route:'yunying',model:id})).reason,'route');
 refused(await f.chat('redirect',{path:'/api/desktop-models/yunying/chat/completions',body:{model:id}}),'route');
 assert.equal(f.mock.state.requests,0);
});

test('a dedicated assignment cannot take a login away from an active ordinary completion',async t=>{
 const f=await fixture(t,{activate:false}),controller=new AbortController();
 f.mock.state.mode='hang';
 const entered=new Promise(resolve=>{f.mock.state.entered=resolve;});
 const running=f.chat('ordinary action',{signal:controller.signal});
 await entered;
 try{
  assert.equal((await f.bind(f.signedIn)).reason,'in_use');
  assert.equal(f.sessions.get(f.signedIn.token).trialOnly,undefined);
  assert.equal((await f.read()).status,404);
 }finally{controller.abort();await assert.rejects(running,{name:'AbortError'});}
});

test('loss of wallet coverage, routing or time while approving the actual POST prevents dispatch',async t=>{
 const f=await fixture(t,{mode:'record'}),id=f.signedIn.id,policy=f.state.policy;
 assert.equal((await f.read()).body.readyForMaximum,true);
 const key='chat:'+randomUUID();
 f.ledger.hold({account:id,kind:'chat',key,micros:f.ledger.wallet('p:'+id).available});
 assert.equal((await f.read()).body.readyForMaximum,false);
 refused(await f.chat('no room'),'wallet');
 assert.equal(f.ledger.release(key),true);
 f.state.policy=request=>{
  if(request.purpose==='dispatch')f.models.key='another-connection';
  return policy(request);
 };
 refused(await f.chat('connection'),'scope');f.models.key='private-fixture';
 f.state.policy=request=>{
  if(request.purpose==='dispatch')f.advance(60001);
  return policy(request);
 };
 refused(await f.chat('expires'),'outside_window');
 assert.equal(f.mock.state.requests,0);assert.equal(f.ledger.wallet('p:'+id).held,0);
 assert.equal((await f.read()).body.batch.protectedMicros,0);
});

const supplierHistory={upperMicros:18,evidenceId:'earlier-supplier'};
const walletHistory={walletUpperMicros:25,walletEvidenceId:'earlier-wallet'};
const completeHistory={roundId:plan.roundId,...supplierHistory,...walletHistory};

for(const existing of [supplierHistory,walletHistory])test('complete a partial '+Object.keys(existing)[0]+' history on its original dedicated login',async t=>{
 const round={...plan,history:{protectedMicros:20,...existing}},f=await fixture(t,{round});
 const reason=existing===supplierHistory?'wallet_history_unknown':'history_unknown';
 assert.equal(f.decision.reason,reason);
 const original=f.ledger.trialSpend.openRound(round);
 refused(await f.chat('early'),reason);
 await f.restart();
 for(const invalid of [
  {...completeHistory,roundId:'other'}, {...completeHistory,roundId:undefined},
  {...completeHistory,walletUpperMicros:undefined}, {...completeHistory,upperMicros:null},
  {...completeHistory,walletEvidenceId:undefined}, {...completeHistory,evidenceId:''},
  {...completeHistory,protectedMicros:0}, {...completeHistory,walletEvidenceId:completeHistory.evidenceId},
  existing===supplierHistory?{...completeHistory,upperMicros:0}:{...completeHistory,walletUpperMicros:0},
  existing===supplierHistory?{...completeHistory,evidenceId:'changed'}:{...completeHistory,walletEvidenceId:'changed'},
 ]){
  assert.throws(()=>f.ledger.trialSpend.confirmHistory(round.roundId,invalid),/Invalid trial/);
  assert.equal(f.ledger.trialSpend.openRound(round),original);
 }
 refused(await f.chat('no permission yet'),reason);
 const updated=f.ledger.trialSpend.confirmHistory(round.roundId,completeHistory);
 assert.notEqual(updated,original);
 assert.equal(f.ledger.trialSpend.openRound(round),updated);
 assert.equal(f.ledger.trialSpend.confirmHistory(round.roundId,completeHistory),updated);
 assert.equal((await f.chat('requires original handoff')).status,402);
 assert.equal(f.mock.state.requests,0);
 const ready=await f.bind(f.signedIn);
 assert.equal(ready.ready,true);
 const detail=(await f.read()).body;
 assert.equal(detail.scopeSha256,ready.scopeSha256);
 assert.equal(detail.round.historyProtectedMicros,20);
 assert.equal(detail.round.historyUpperMicros,18);assert.equal(detail.round.walletHistoryUpperMicros,25);
 assert.equal(detail.round.protectedMicros,25);assert.equal(detail.batch.protectedMicros,0);
 assert.equal((await f.chat('one')).status,200);
 await f.restart();
 assert.equal(f.ledger.trialSpend.confirmHistory(round.roundId,completeHistory),updated);
 assert.equal(f.ledger.trialSpend.openRound(round),updated);
 assert.equal((await f.read()).body.round.protectedMicros,35);
 assert.equal(f.ledger.wallet('p:'+f.signedIn.id).held,10);
 refused(await f.chat('one'),'duplicate');
 assert.equal(f.mock.state.requests,1);
 const audit=new DatabaseSync(f.dbFile,{readOnly:true});
 try{
  const receipts=audit.prepare("SELECT value FROM meta WHERE key LIKE '%:history-refusal:%'").all();
  assert.ok(receipts.length>=6);
  assert.doesNotMatch(JSON.stringify(receipts),/earlier-supplier|earlier-wallet|changed/);
  const rounds=audit.prepare("SELECT value FROM meta WHERE key LIKE '%:round:%'").all();
  assert.equal(rounds.length,1);
  assert.deepEqual(JSON.parse(rounds[0].value).history,{protectedMicros:20,...supplierHistory,...walletHistory});
 }finally{audit.close();}
});

test('a history statement stays with its original round even under a new round name or a different side',async t=>{
 const f=await fixture(t,{round:{...plan,history:{protectedMicros:20,...supplierHistory}}}),guard=f.ledger.trialSpend;
 const second={...plan,roundId:'second-round',history:{protectedMicros:7}};
 assert.throws(()=>guard.openRound({...second,history:{protectedMicros:7,...supplierHistory}}),/Invalid trial/);
 const terms=guard.openRound(second);
 assert.throws(()=>guard.confirmHistory(second.roundId,completeHistory),/Invalid trial/);
 assert.throws(()=>guard.confirmHistory(second.roundId,{...completeHistory,roundId:second.roundId}),/Invalid trial/);
 assert.throws(()=>guard.confirmHistory(second.roundId,{...completeHistory,roundId:second.roundId,
  evidenceId:'different-supplier',walletEvidenceId:supplierHistory.evidenceId}),/Invalid trial/);
 assert.equal(guard.openRound(second),terms);
 guard.confirmHistory(plan.roundId,completeHistory);
 assert.throws(()=>guard.confirmHistory(second.roundId,{...completeHistory,roundId:second.roundId,evidenceId:'new'}),/Invalid trial/);
 assert.equal(guard.openRound(second),terms);
 assert.equal(f.mock.state.requests,0);
});

test('a failed historical update retains the original approval, subsequent identical proofs can only fill it once',async t=>{
 const round={...plan,history:{protectedMicros:20,...supplierHistory}},f=await fixture(t,{round});
 const db=new DatabaseSync(f.dbFile);
 const initial=f.ledger.trialSpend.openRound(round);
 try{
  db.exec("CREATE TRIGGER failed_history BEFORE UPDATE ON meta WHEN NEW.key LIKE '%:round:%' BEGIN SELECT RAISE(ABORT,'simulated rollback'); END");
  assert.throws(()=>f.ledger.trialSpend.confirmHistory(round.roundId,completeHistory),/simulated rollback/);
  db.exec('DROP TRIGGER failed_history');
  assert.equal(f.ledger.trialSpend.openRound(round),initial);
  refused(await f.chat('no write'),'wallet_history_unknown');
 }finally{db.close();}
 await f.restart();
 const final=f.ledger.trialSpend.confirmHistory(round.roundId,completeHistory);
 assert.notEqual(final,initial);
 assert.equal((await f.bind(f.signedIn)).ready,true);
 assert.equal(f.ledger.trialSpend.confirmHistory(round.roundId,completeHistory),final);
 assert.equal(f.mock.state.requests,0);
});

async function concurrentHistory(file,submissions){
 const signal=new Int32Array(new SharedArrayBuffer(4));
 const workerCode=`const {parentPort,workerData}=require('node:worker_threads');
  const {DatabaseSync}=require('node:sqlite');
  import(workerData.module).then(({createCreditStore})=>{
   const {file,signal,evidence}=workerData,store=createCreditStore(new DatabaseSync(file));
   parentPort.postMessage('ready');
   if(Atomics.wait(signal,0,0,5000)==='timed-out')throw Error('history check timed out');
   try{parentPort.postMessage(store.trialSpend.confirmHistory(evidence.roundId,evidence));}
   catch(error){if(error.message!=='Invalid trial spending authorization')throw error;parentPort.postMessage(null);}
   finally{store.close();}
  });`;
 const module=new URL('./credit-store.mjs',import.meta.url).href;
 const workers=submissions.map(evidence=>new Worker(workerCode,{eval:true,workerData:{module,file,signal,evidence}}));
 try{
  await Promise.all(workers.map(worker=>once(worker,'message')));
  const pending=workers.map(worker=>once(worker,'message'));
  Atomics.store(signal,0,1);Atomics.notify(signal,0);
  return (await Promise.all(pending)).map(([result])=>result);
 }finally{await Promise.all(workers.map(worker=>worker.terminate()));}
}

for(const conflicting of [false,true])test('racing historical statements on separate connections '+(conflicting?'preserve the first and freeze':'return the same approval'),async t=>{
 const round={...plan,history:{protectedMicros:20,...supplierHistory}},f=await fixture(t,{round});
 const submissions=[completeHistory,conflicting?{...completeHistory,walletUpperMicros:32,walletEvidenceId:'other-proof'}:completeHistory];
 const results=await concurrentHistory(f.dbFile,submissions);
 const committed=results.findIndex(Boolean);
 assert.ok(committed>=0);
 assert.equal(results.filter(Boolean).length,conflicting?1:2);
 await f.restart();
 const guard=f.ledger.trialSpend;
 assert.equal(guard.openRound(round),results[committed]);
 assert.equal(guard.confirmHistory(round.roundId,submissions[committed]),results[committed]);
 const view=(await f.read()).body;
 assert.equal(view.round.protectedMicros,submissions[committed].walletUpperMicros);
 assert.equal(view.batch.protectedMicros,0);
 if(conflicting){
  assert.equal(view.reason,'disputed');
  assert.equal((await f.bind(f.signedIn)).ready,false);
  refused(await f.chat('no dispatch'),'disputed');
  assert.equal(f.mock.state.requests,0);
 }else{
  assert.equal(results[0],results[1]);
  assert.equal((await f.bind(f.signedIn)).ready,true);
  const id=randomUUID();
  const [a,b]=await Promise.all([f.chat('once',{clientId:id}),f.chat('once',{clientId:id})]);
  assert.deepEqual([a.status,b.status].sort(),[200,402]);
  assert.equal(f.mock.state.requests,1);
  assert.equal((await f.read(id)).body.round.protectedMicros,35);
 }
});

test('signer, prior dispatch, stopped state or any batch hold independently prevent filling an incomplete round',()=>{
 const cases=[
  (round)=>{round.signer='already-selected';},
  (round)=>{round.stopped='disputed';},
  (round)=>{round.batches[1].used=1;round.used++;},
  (round,db,key)=>{db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run(key.replace('round:'+round.roundId,'attempt:prior'),JSON.stringify({roundId:round.roundId,used:0}));},
 ];
 for(const lock of cases){
  const db=new DatabaseSync(':memory:'),store=createCreditStore(db,{migrate:true});
  try{
   const guard=store.trialSpend;
   guard.openRound({...plan,history:{protectedMicros:20,...supplierHistory}});
   const {key,value}=db.prepare("SELECT key,value FROM meta WHERE key LIKE '%:round:%'").get();
   const round=JSON.parse(value);lock(round,db,key);
   const before=JSON.stringify(round);
   db.prepare('UPDATE meta SET value=? WHERE key=?').run(before,key);
   assert.throws(()=>guard.confirmHistory(plan.roundId,completeHistory),/Invalid trial/);
   assert.equal(db.prepare('SELECT value FROM meta WHERE key=?').get(key).value,before);
   const refusal=db.prepare("SELECT value FROM meta WHERE key LIKE '%:history-refusal:%'").get();
   assert.equal(JSON.parse(refusal.value).reason,'locked');
  }finally{store.close();}
 }
});

test('repeating a handoff cannot raise or extend its offer or replace its approved connection after restart',async t=>{
 const f=await fixture(t,{activate:false}),login=f.signedIn;
 f.mock.state.expiryMs=10000;
 const initial=await f.bind(login);
 assert.equal(initial.ready,true);assert.equal(initial.maxMicros,10);
 assert.equal((await f.chat('first')).status,200);
 await f.restart();f.advance(1000);f.mock.state.cap=19;
 const repeated=await f.bind(login);
 assert.equal(repeated.maxMicros,10);
 assert.equal(repeated.expiresAt,initial.expiresAt);
 assert.equal(repeated.scopeSha256,initial.scopeSha256);
 assert.equal(repeated.remainingMicros,30);
 refused(await f.chat('too much'),'no_ceiling');
 f.models.revision++;
 assert.equal((await f.bind(login)).reason,'route');
 assert.equal((await f.read()).body.reason,'route');
 f.models.revision--;f.mock.state.cap=10;
 const old=f.state.policy;
 f.state.policy=request=>({...old(request),evidenceId:'different-authority'});
 assert.equal((await f.bind(login)).reason,'wallet_policy');
 refused(await f.chat('policy replaced'),'wallet_policy');
 f.state.policy=old;
 f.advance(9000);
 assert.equal((await f.bind(login)).reason,'no_ceiling');
 refused(await f.chat('after expiry'),'no_ceiling');
 assert.equal(f.mock.state.requests,1);
 assert.equal(f.ledger.wallet('p:'+login.id).held,10);
 assert.equal((await f.read()).body.round.protectedMicros,30);
});

for(const mode of ['expired','revoked','stopped'])test('late wallet evidence leaves the login '+mode,async t=>{
 const round={...plan,history:{protectedMicros:20,...supplierHistory}},f=await fixture(t,{round});
 const original=f.signedIn;
 if(mode==='expired')f.advance(60001);
 if(mode==='revoked')await f.sessions.revoke(original.token,'session_signed_out');
 if(mode==='stopped')f.ledger.trialSpend.stop(original);
 await f.restart();
 const terms=f.ledger.trialSpend.confirmHistory(round.roundId,completeHistory);
 assert.equal(f.ledger.trialSpend.openRound(round),terms);
 assert.equal((await f.bind(original)).ready,false);
 const answer=await f.chat('late');
 if(mode==='revoked')assert.equal(answer.status,401);
 else{
  refused(answer,mode==='expired'?'outside_window':'stopped');
  assert.equal((await f.read()).body.readyForMaximum,false);
  assert.equal(f.sessions.get(original.token).trialOnly,true);
 }
 assert.equal(f.mock.state.requests,0);assert.equal(f.ledger.wallet('p:'+original.id).held,0);
});
