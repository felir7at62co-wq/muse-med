import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createModelFallback,forwardAlongChain,movesOn,requestSnapshot,resolveModelFallback} from './model-fallback.mjs';
import {createModelRequestMetadata} from './model-request-metadata.mjs';

const CHAIN='deepseek-v4.1-flash-1017,deepseek-v4.1-flash,deepseek-v4-flash,gemini-4-argon,gemini-4-carbon,gemini-4-hydrogen';

test('MUSE_MODEL_FALLBACK_CHAIN and MUSE_RETIRED_MODEL_IDS parse into the owner\'s order and refuse bad lists',()=>{
 assert.equal(resolveModelFallback({}),undefined);
 const fallback=resolveModelFallback({MUSE_MODEL_FALLBACK_CHAIN:CHAIN,MUSE_RETIRED_MODEL_IDS:'gpt-6.1-sol, kimi-k3.1-pro'});
 assert.deepEqual(fallback.chain.map(entry=>entry.id),CHAIN.split(','));
 assert.deepEqual(fallback.chain[0],{route:'jubian',id:'deepseek-v4.1-flash-1017'});
 assert.deepEqual(fallback.retired,[{route:'jubian',id:'gpt-6.1-sol'},{route:'jubian',id:'kimi-k3.1-pro'}]);
 for(const env of [{MUSE_MODEL_FALLBACK_CHAIN:'one'},{MUSE_MODEL_FALLBACK_CHAIN:'a,a'},{MUSE_MODEL_FALLBACK_CHAIN:'a,Bad/x'},{MUSE_RETIRED_MODEL_IDS:'x'},
  {MUSE_MODEL_FALLBACK_CHAIN:'a,b',MUSE_RETIRED_MODEL_IDS:'b'}])assert.throws(()=>resolveModelFallback(env),/MUSE_/,JSON.stringify(env));
});

test('a plan starts at the requested model, skips text-only models for images, tries marked models last, and serves retired models from the head',()=>{
 const fallback=resolveModelFallback({MUSE_MODEL_FALLBACK_CHAIN:'a,b,c,d',MUSE_RETIRED_MODEL_IDS:'old'});
 const metadata={providers:{jubian:{models:[{id:'a',input:['text']},{id:'b',input:['text']},{id:'c',input:['text','image']},{id:'d',input:['text','image']}]}}};
 const ids=plan=>plan.candidates.map(entry=>entry.id);
 const text={messages:[{role:'user',content:'hi'}]},image={messages:[{role:'user',content:[{type:'text',text:'x'},{type:'image_url',image_url:{url:'data:'}}]}]};
 assert.deepEqual(ids(fallback.plan('jubian','b',text,{metadata})),['b','c','d']);
 assert.deepEqual(ids(fallback.plan('jubian','a',image,{metadata})),['a','c','d']);
 assert.deepEqual(ids(fallback.plan('jubian','a',text,{metadata,availability:{status:(route,id)=>id==='b'?{reason:'quota'}:undefined}})),['a','c','d','b']);
 const retired=fallback.plan('jubian','old',text,{metadata});assert.equal(retired.retired,true);assert.deepEqual(ids(retired),['a','b','c','d']);
 assert.equal(fallback.plan('jubian','other',text,{metadata}),undefined);
 assert.equal(fallback.plan('elsewhere','a',text,{metadata}),undefined);
 assert.deepEqual(ids(fallback.plan('jubian','d',text,{metadata})),['d']);
});

test('retired models stay listed as unavailable so saved Sessions keep a callable model',()=>{
 const fallback=createModelFallback([{route:'jubian',id:'a',key:'jubian/a'},{route:'jubian',id:'b',key:'jubian/b'}],[{route:'jubian',id:'old',key:'jubian/old'},{route:'other',id:'x',key:'other/x'}]);
 assert.deepEqual(fallback.catalogIds(['a','b']),['a','b','old','other/x']);
 assert.deepEqual(fallback.catalogIds(['a','old']),['a','old','other/x']);
 const meta=fallback.annotate({providers:{jubian:{models:[{id:'a',description:'默认'},{id:'old',description:'旧的'}]}}});
 assert.deepEqual(meta.providers.jubian.models[0],{id:'a',description:'默认'});
 assert.deepEqual(meta.providers.jubian.models[1],{id:'old',description:'已下架，由 a 起依次代答',unavailable:{reason:'retired'}});
});

test('supplier, balance, channel, rate, content, context and server refusals move on; a request\'s own faults do not',()=>{
 for(const code of ['model_unavailable','insufficient_quota','authentication_error','rate_limit_exceeded','upstream_error','content_filter','context_length_exceeded'])
  assert.equal(movesOn({error:{code}},400),true,code);
 for(const code of ['invalid_request_error','payload_too_large','output_limit_exceeded'])assert.equal(movesOn({error:{code}},400),false,code);
 assert.equal(movesOn({error:{code:'invalid_request_error'}},502),true);
});

test('the chain passes over refusals and connection failures until a model answers, and never after a response has started',async()=>{
 const tried=[],res={headersSent:false};
 const outcomes={a:{movedOn:true,code:'insufficient_quota',status:403},b:'throw',c:{ok:true}};
 const moved=[];
 const lines=[];
 const result=await forwardAlongChain({candidates:['a','b','c','d'].map(id=>({route:'jubian',id})),res,onMove:(candidate,outcome)=>moved.push([candidate.id,outcome.code]),log:line=>lines.push(line),
  attempt:async(candidate,{last})=>{tried.push([candidate.id,last]);const outcome=outcomes[candidate.id];if(outcome==='throw')throw Error('connect');return outcome;}});
 assert.deepEqual(result,{ok:true});assert.deepEqual(tried,[['a',false],['b',false],['c',false]]);assert.deepEqual(moved,[['a','insufficient_quota'],['b','transport']]);
 assert.deepEqual(lines,['[muse-model-chain] passed over a (403, insufficient_quota); trying b','[muse-model-chain] passed over b (no status, transport); trying c']);
 await assert.rejects(forwardAlongChain({candidates:[{id:'a'},{id:'b'}],res:{headersSent:true},attempt:async()=>{throw Error('mid-stream');}}),/mid-stream/);
 await assert.rejects(forwardAlongChain({candidates:[{id:'a'}],res:{headersSent:false},attempt:async()=>{throw Error('last');}}),/last/);
});

test('request metadata keeps the passed-over models and which model answered, with the refusal of the last one only',()=>{
 let row;const metadata=createModelRequestMetadata({clientId:undefined,route:'jubian',sink:record=>{row=record;}});
 metadata.request('a');metadata.forwarded({model:'a',bytes:10,stream:false});metadata.upstream(403);metadata.upstreamRequestId('202612011900000000000000000000000000a');metadata.upstreamError({code:'insufficient_user_quota',type:null,message:'x'});metadata.failed('upstream_http');metadata.client(403);
 metadata.modelFallback({model:'a',upstreamStatus:403,code:'insufficient_quota'});
 metadata.answeredBy('b');metadata.forwarded({model:'b',bytes:10,stream:false});metadata.upstream(200);metadata.client(200);
 metadata.finish(200);
 assert.deepEqual(row.model_fallbacks,[{model:'a',upstream_status:403,code:'insufficient_quota',upstream_request_id:'202612011900000000000000000000000000a',upstream_error:{code:'insufficient_user_quota',type:null,message:'x'}}]);
 assert.equal(row.upstream_request_id,undefined,'the passed-over attempt\'s request id stays with its own entry');
 assert.equal(row.requested_model,'a');assert.equal(row.answered_model,'b');assert.equal(row.forwarded_model,'b');
 assert.equal(row.upstream_status,200);assert.equal(row.error_kind,null);assert.equal(row.upstream_error,undefined);assert.equal(row.client_status,200);
});

async function gateway(t,{forward,availability}){
 const {createAccountServer}=await import('./gateway.mjs'),{openStore}=await import('./store.mjs');
 const dir=await mkdtemp(join(tmpdir(),'muse-model-chain-'));
 const store=await openStore(join(dir,'accounts.json'));await store.create('editor','pw');
 const models=['a','b','c','old'].map(id=>({id,name:id.toUpperCase(),contextWindow:128000,maxTokens:8192,input:['text'],reasoningEfforts:false}));
 const globalModels={metadata:()=>({providers:{jubian:{displayName:'剧变',models}}}),
  resolve:(route,id)=>route==='jubian'&&models.some(model=>model.id===id)?{model:id,apiKey:'server-only-key',baseURL:'https://gw.jubianai.net/v1',maxTokens:8192,reasoningEfforts:false}:undefined};
 const fallback=resolveModelFallback({MUSE_MODEL_FALLBACK_CHAIN:'a,b,c',MUSE_RETIRED_MODEL_IDS:'old'});
 const origin='https://muse.test',server=createAccountServer({store,runtime:{ensure:()=>{throw Error('No workspace backend needed');}},globalModels,modelCatalog:'selected',
  publicModelIds:['a','b','c'],publicOrigin:origin,modelForward:forward,modelFallback:fallback,...availability?{modelAvailability:availability}:{}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+server.address().port;
 const login=await fetch(base+'/login',{method:'POST',redirect:'manual',headers:{origin},body:'username=editor&password=pw'});
 const cookie=login.headers.get('set-cookie').split(';')[0],token=cookie.slice(cookie.indexOf('=')+1);
 const chat=model=>fetch(base+'/api/desktop-models/jubian/chat/completions',{method:'POST',headers:{authorization:'Bearer '+token,origin,'content-type':'application/json'},body:JSON.stringify({model,messages:[{role:'user',content:'hi'}]})});
 const catalog=async()=>(await fetch(base+'/api/desktop-models/providers',{headers:{authorization:'Bearer '+token}})).json();
 return {chat,catalog};
}

test('the Desktop relay moves down the owner\'s chain, says which model answered, and serves retired models from the head',async t=>{
 const calls=[];let refuse=new Set(['a']);
 const forward=async({config,body,res,moveOn})=>{
  calls.push({model:body.model,moveOn:typeof moveOn==='function'});
  if(refuse.has(body.model)){
   const failure={error:{code:'insufficient_quota',message:'x'}};
   if(moveOn?.(failure,403))return {movedOn:true,code:'insufficient_quota',status:403,detail:{code:'insufficient_user_quota'}};
   res.writeHead(403,{'content-type':'application/json'});res.end(JSON.stringify(failure));return;
  }
  res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({model:config.model,choices:[]}));
 };
 const {chat,catalog}=await gateway(t,{forward});
 let response=await chat('a');
 assert.equal(response.status,200);assert.equal(response.headers.get('x-muse-model-answered'),'b');assert.equal((await response.json()).model,'b');
 assert.deepEqual(calls,[{model:'a',moveOn:true},{model:'b',moveOn:true}]);
 calls.length=0;response=await chat('old');
 assert.equal(response.status,200);assert.equal(response.headers.get('x-muse-model-answered'),'b');await response.text();
 assert.deepEqual(calls.map(call=>call.model),['a','b'],'a retired model is never called itself');
 calls.length=0;refuse=new Set(['a','b','c']);response=await chat('a');
 assert.equal(response.status,503,'the last model\'s balance refusal reaches the client as upstream_unavailable');await response.text();
 assert.deepEqual(calls,[{model:'a',moveOn:true},{model:'b',moveOn:true},{model:'c',moveOn:false}]);
 calls.length=0;refuse=new Set();response=await chat('c');assert.equal(response.status,200);assert.equal(response.headers.get('x-muse-model-answered'),null);await response.text();
 const listed=(await catalog()).providers.flatMap(provider=>provider.models);
 assert.deepEqual(listed.map(model=>model.id),['a','b','c','old']);
 assert.equal(listed.find(model=>model.id==='old').unavailable.reason,'retired');
 assert.equal(listed.find(model=>model.id==='a').unavailable,undefined);
});

test('a later model starts from the request as sent, sharing its messages instead of copying them',()=>{
 const messages=[{role:'user',content:'x'.repeat(1000)}];
 const body={model:'a',messages,stream:true,reasoning_effort:'high'};
 const fresh=requestSnapshot(body);
 body.model='upstream-a';body.max_tokens=8192;delete body.reasoning_effort;body.thinking={type:'disabled'};
 const next=fresh();
 assert.deepEqual(next,{model:'a',messages,stream:true,reasoning_effort:'high'});
 assert.equal(next.messages,messages,'messages are shared, not copied');
 next.model='b';assert.equal(fresh().model,'a','each later model gets its own copy of the rewritten fields');
});
