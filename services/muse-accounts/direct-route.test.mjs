import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import https from 'node:https';
import {createAccountServer} from './gateway.mjs';
import {openStore} from './store.mjs';
import {createMemorySessionStore} from './session-store.mjs';
import {resolveModelFallback} from './model-fallback.mjs';

const originalRequest=https.request;
const psk=Buffer.alloc(32,7),ciphers='PSK-AES128-GCM-SHA256';
const origin='http://localhost';
const id='a';
const metadataModel=(name,input=['text','image'])=>({id:name,name,contextWindow:1000,maxTokens:100,input,reasoningEfforts:false});

async function fixture(t,{retiredImageOnly=false,credit}={}){
 const dir=await mkdtemp(join(tmpdir(),'direct-test-'));
 const store=await openStore(join(dir,'accounts.json'));const account=await store.create('editor','pw');
 const sessions=createMemorySessionStore();
 const sent=[],attempts=[];
 let denyA=true,failFirstLookup=false;
 const upstream=https.createServer({pskCallback:()=>psk,ciphers,minVersion:'TLSv1.2',maxVersion:'TLSv1.2'},async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const body=JSON.parse(Buffer.concat(chunks).toString());sent.push(body.model);
  if(body.model==='a'&&denyA){res.writeHead(503,{'content-type':'application/json'});res.end('{"error":{"message":"synthetic unavailable"}}');return;}
  res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({model:body.model,choices:[{message:{role:'assistant',content:'synthetic'},finish_reason:'stop'}]}));
 });
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
 const agent=new https.Agent({keepAlive:false,pskCallback:()=>({psk,identity:'synthetic'}),ciphers,maxVersion:'TLSv1.2',checkServerIdentity:()=>undefined});
 const lookup=(host,options,callback)=>{
  if(failFirstLookup&&attempts.length===1){setImmediate(callback,Object.assign(Error('synthetic lookup'),{code:'EAI_AGAIN'}));return;}
  setImmediate(()=>options.all?callback(null,[{address:'127.0.0.1',family:4}]):callback(null,'127.0.0.1',4));
 };
 const mock=t.mock.method(https,'request',(url,options,receive)=>{
  assert.equal(url.hostname,'supplier.test');attempts.push(true);
  return originalRequest(url,{...options,agent,port:upstream.address().port,lookup},receive);
 });
 const models=['a','b','old','mapped','legacy','flash'].map(name=>metadataModel(name,retiredImageOnly&&['a','b'].includes(name)?['text']:undefined));
 const globalModels={
  metadata:()=>({providers:{jubian:{displayName:'synthetic',models},'zhipu-official':{models:[metadataModel('a')]}}}),
  credentialPool:route=>route==='zhipu-official'?['synthetic']:undefined,
  resolve:(route,model,options)=>{
   if(route!=='jubian'&&route!=='zhipu-official')return;
   if(!models.some(row=>row.id===model))return;
   if(model==='legacy'&&options?.directOnly)return;
   return {model:model==='mapped'?'rewritten':model,apiKey:'synthetic',baseURL:'https://supplier.test',maxTokens:100,reasoningEfforts:false};
  },
 };
 const fallback=resolveModelFallback({MUSE_MODEL_FALLBACK_CHAIN:'a,b',MUSE_RETIRED_MODEL_IDS:'old'});
 const flashRouting={matches:(route,model)=>route==='jubian'&&model==='flash',resolve:()=>({})};
 const server=createAccountServer({store,sessionStore:sessions,runtime:{ensure:()=>{throw Error('synthetic');}},globalModels,flashRouting,
   modelCatalog:'all',publicOrigin:origin,modelFallback:fallback,...credit?{credit}:{}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port;
 const response=await fetch(base+'/login',{method:'POST',redirect:'manual',headers:{origin},body:'username=editor&password=pw'});
 assert.equal(response.status,303);
 const token=response.headers.get('set-cookie').split(';')[0].split('=')[1];
 t.after(async()=>{mock.mock.restore();agent.destroy();server.closeAllConnections();await new Promise(r=>server.close(r));upstream.closeAllConnections();await new Promise(r=>upstream.close(r));await rm(dir,{recursive:true,force:true});});
 async function chat({direct=true,route='jubian',model=id,image=false,auth=true,requestOrigin=origin}={}){
  const content=image?[{type:'text',text:'synthetic'},{type:'image_url',image_url:{url:'data:image/png;base64,AA=='}}]:'synthetic';
  const headers={origin:requestOrigin,'content-type':'application/json',...auth?{authorization:'Bearer '+token}:{}};
  return fetch(base+'/api/desktop-models/'+route+(direct?'/direct':'')+'/chat/completions',{
   method:'POST',headers,body:JSON.stringify({model,messages:[{role:'user',content}],max_tokens:10})});
 }
 return {chat,sent,attempts,sessions,token,store,account,
  reset(){sent.length=0;attempts.length=0;},setDenyA(v){denyA=v;},setFailFirstLookup(v){failFirstLookup=v;}};
}

test('direct text and image failures each make one upstream dispatch; ordinary chat still falls back',async t=>{
 const f=await fixture(t);
 for(const image of [false,true]){
  const response=await f.chat({image});assert.equal(response.status,502);await response.text();
  assert.deepEqual(f.sent,['a']);assert.equal(f.attempts.length,1);f.reset();
 }
 const normal=await f.chat({direct:false,image:true});assert.equal(normal.status,200);await normal.text();
 assert.deepEqual(f.sent,['a','b']);assert.equal(f.attempts.length,2);
});

test('direct pre-connect failure does not retry; ordinary transport retains its existing retry',async t=>{
 const f=await fixture(t);f.setDenyA(false);f.setFailFirstLookup(true);
 const response=await f.chat();assert.equal(response.status,502);await response.text();
 assert.equal(f.attempts.length,1);assert.deepEqual(f.sent,[]);
 f.reset();const normal=await f.chat({direct:false});assert.equal(normal.status,200);await normal.text();
 assert.equal(f.attempts.length,2);assert.deepEqual(f.sent,['a']);
});

test('retired, remapped, non-direct, pooled, automatic and missing models fail closed',async t=>{
 const f=await fixture(t,{retiredImageOnly:true});
 for(const c of [{model:'old',image:true},{model:'mapped'},{model:'legacy'},{model:'missing'},{model:'flash'},{route:'zhipu-official'}]){
  const response=await f.chat(c);assert.equal(response.status,409,JSON.stringify(c));assert.equal((await response.json()).error.code,'direct_route_unavailable');
 }
 assert.equal(f.attempts.length,0);
});

test('direct path keeps login, origin, quota, accounting and revocation checks',async t=>{
 const events=[],credit={trialSpend:{managed:()=>false},chatBegin:()=>{events.push('hold');return null;},chatFinish:()=>events.push('settle')};
 const f=await fixture(t,{credit});f.setDenyA(false);
 for(const c of [{auth:false},{requestOrigin:'http://wrong.invalid'}]){
  const response=await f.chat(c);assert.ok([401,403].includes(response.status));await response.text();
 }
 assert.equal(f.attempts.length,0);
 const ok=await f.chat();assert.equal(ok.status,200);await ok.text();assert.deepEqual(events,['hold','settle']);assert.deepEqual(f.sent,['a']);
 await f.store.setDisabled(f.account.id,true);const revoked=await f.chat();assert.equal(revoked.status,401);await revoked.text();
 assert.equal(f.attempts.length,1);
});

test('a budget refusal and a trial-restricted session cannot use the direct path',async t=>{
 const credit={trialSpend:{managed:()=>false},chatBegin:()=>({reason:'synthetic quota',quota_kind:'person',left_fen:0}),chatFinish:()=>{}};
 const f=await fixture(t,{credit});
 const refused=await f.chat();assert.equal(refused.status,402);await refused.text();assert.equal(f.attempts.length,0);
 assert.equal(await f.sessions.restrictTrial(f.token),true);
 const restricted=await f.chat();assert.equal(restricted.status,402);await restricted.text();assert.equal(f.attempts.length,0);
});
