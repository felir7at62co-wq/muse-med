import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import https from 'node:https';
import {Readable} from 'node:stream';
import {accountToken,createModelRelay,forwardModel} from './model-relay.mjs';
import {createDesktopModels} from './desktop-models.mjs';

const settings={model:'fixture-model',apiKey:'synthetic-private-key',maxTokens:1024,baseURL:'https://supplier.example/v1'};
const replyBody=JSON.stringify({model:settings.model,messages:[{role:'user',content:'fixture'}]});

function stubResponse(){
 const res=new EventEmitter();
 res.headers={};res.setHeader=()=>{};
 res.writeHead=(status,headers)=>{res.statusCode=status;res.headers={...res.headers,...headers};};
 res.write=()=>true;res.end=()=>{};
 return res;
}

function stubUpstream(t,status,body='{"error":{"code":"invalid_api_key","message":"fixture"}}'){
 const calls=[];
 t.mock.method(https,'request',(url,options,receive)=>{
  calls.push({url,options});
  const request=new EventEmitter();request.setTimeout=()=>request;
  request.destroy=()=>{request.emit('close');};
  request.end=()=>queueMicrotask(()=>{
   const response=Readable.from([Buffer.from(body)]);
   response.statusCode=status;response.headers={'content-type':'application/json'};
   receive(response);
  });
  return request;
 });
 return calls;
}

function desktopRequest(){
 const request=Readable.from([Buffer.from(replyBody)]);request.method='POST';
 return request;
}

function desktop(overrides={}){
 return createDesktopModels({globalModels:{resolve:()=>settings},forward:async({res})=>{res.end('done');},...overrides});
}

test('a Muse login that expires on the gateway answers 401 marked as a session failure',async()=>{
 const relay=desktop();
 const res=stubResponse();
 await relay.handle(desktopRequest(),res,{id:'alice',token:'session',expiry:Date.now()-1},'/api/desktop-models/studio/chat/completions');
 relay.close();
 assert.equal(res.statusCode,401);
 assert.equal(res.headers['x-muse-auth'],'session');
});

test('a model the administrator never configured answers 503 marked as a missing credential',async()=>{
 const relay=desktop({globalModels:{resolve:()=>({...settings,apiKey:undefined})}});
 const res=stubResponse();
 await relay.handle(desktopRequest(),res,{id:'alice',token:'session',expiry:Date.now()+60000},'/api/desktop-models/studio/chat/completions');
 relay.close();
 assert.equal(res.statusCode,503);
 assert.equal(res.headers['x-muse-auth'],'missing');
});

test('a supplier that refuses the gateway credential is relayed as an upstream rejection',async t=>{
 for(const status of [401,403]){
  stubUpstream(t,status);
  const res=stubResponse();
  await forwardModel({config:settings,body:JSON.parse(replyBody),res,signal:new AbortController().signal});
  assert.equal(res.statusCode,status);
  assert.equal(res.headers['x-muse-auth'],'upstream');
 }
});

test('a supplier out of balance is not marked as a refused credential',async t=>{
 for(const body of ['{"error":{"code":"insufficient_user_quota","message":"fixture"}}','{"error":{"code":"insufficient_quota","message":"余额不足"}}']){
  stubUpstream(t,403,body);
  const res=stubResponse();
  await forwardModel({config:settings,body:JSON.parse(replyBody),res,signal:new AbortController().signal});
  assert.equal(res.statusCode,403);
  assert.equal(res.headers['x-muse-auth'],undefined);
 }
});

test('ordinary supplier answers and gateway refusals carry no auth mark',async t=>{
 stubUpstream(t,400,'{"error":{"code":"invalid_request_error","message":"fixture"}}');
 const rejected=stubResponse();
 await forwardModel({config:settings,body:JSON.parse(replyBody),res:rejected,signal:new AbortController().signal});
 assert.equal(rejected.statusCode,400);
 assert.equal(rejected.headers['x-muse-auth'],undefined);

 const relay=desktop();
 const missing=stubResponse();
 const malformed=Readable.from([Buffer.from('{"messages":[]}')]);malformed.method='POST';
 await relay.handle(malformed,missing,{id:'alice',token:'session',expiry:Date.now()+60000},'/api/desktop-models/studio/chat/completions');
 relay.close();
 assert.equal(missing.statusCode,400);
 assert.equal(missing.headers['x-muse-auth'],undefined);
});

test('the cloud relay marks its own session and configuration refusals',async()=>{
 const id='0123456789abcdef',secret='synthetic-test-secret',accounts=new EventEmitter();
 accounts.get=()=>({id});
 const unresolved=createModelRelay({accounts,secret,globalModels:{resolve:()=>({...settings,apiKey:undefined})}});
 const usable=createModelRelay({accounts,secret,globalModels:{resolve:()=>settings}});
 for(const server of [unresolved,usable])await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const base=server=>'http://127.0.0.1:'+server.address().port;
  const post=(server,authorization,body={model:'muse-shared',messages:[]})=>fetch(base(server)+'/v1/chat/completions',{method:'POST',headers:{authorization,'content-type':'application/json'},body:JSON.stringify(body)});

  const expired=await post(usable,'Bearer 0000000000000000.'+'0'.repeat(64));
  assert.equal(expired.status,401);
  assert.equal(expired.headers.get('x-muse-auth'),'session');
  await expired.text();

  const unconfigured=await post(unresolved,'Bearer '+accountToken(secret,id));
  assert.equal(unconfigured.status,503);
  assert.equal(unconfigured.headers.get('x-muse-auth'),'missing');
  await unconfigured.text();
 }finally{
  for(const server of [unresolved,usable]){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 }
});

test('a refusal of the forwarded body for its size reports how many bytes were forwarded',async t=>{
 stubUpstream(t,400,JSON.stringify({error:{code:'upstream_rejected_request',type:'invalid_request_error',message:'Request Entity Too Large FUNCTION_PAYLOAD_TOO_LARGE'}}));
 const res=stubResponse();let sent;res.end=body=>{sent=body;};
 const body=JSON.parse(replyBody);
 await forwardModel({config:settings,body,res,signal:new AbortController().signal});
 assert.equal(res.statusCode,400);
 const error=JSON.parse(sent).error;
 assert.equal(error.code,'payload_too_large');assert.ok(error.request_bytes>=Buffer.byteLength(JSON.stringify(body)));
});

test('a refusal the owner\'s model chain moves on from comes back unwritten, for the next model to answer',async t=>{
 stubUpstream(t,403,JSON.stringify({error:{code:'insufficient_user_quota',message:'用户额度不足'}}));
 const {movesOn}=await import('./model-fallback.mjs');
 const res=stubResponse();let wrote=false;res.writeHead=()=>{wrote=true;};res.end=()=>{wrote=true;};
 const result=await forwardModel({config:settings,body:JSON.parse(replyBody),res,signal:new AbortController().signal,moveOn:movesOn});
 assert.equal(result.movedOn,true);assert.equal(result.code,'insufficient_quota');assert.equal(result.status,403);assert.equal(wrote,false);
});
