/** Pre-connection retry, lookup error codes and validated DNS answer reuse for model forwarding over real TLS sockets. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import https from 'node:https';
import net from 'node:net';
import {Writable} from 'node:stream';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {forwardModel,createPublicLookup,publicLookup,resolveModelTransportPolicy,NON_PUBLIC_ADDRESS_CODE} from './model-relay.mjs';
import {createModelRequestMetadata} from './model-request-metadata.mjs';

// The fixture supplier uses TLS 1.2 PSK so the client socket emits a real secureConnect without a certificate.
const psk=Buffer.alloc(32,7),ciphers='PSK-AES128-GCM-SHA256';
const tlsClient={pskCallback:()=>({psk,identity:'muse-test'}),ciphers,maxVersion:'TLSv1.2',checkServerIdentity:()=>undefined};
const originalRequest=https.request;
const config={baseURL:'https://supplier.test/v1',model:'wire-model',apiKey:'PRIVATE_PROVIDER_KEY'};
const policy={dnsCacheMs:0,connectRetries:1,connectRetryDelayMs:5};
const failure=code=>Object.assign(Error('synthetic '+code),{code});
const loopback=(options,callback)=>setImmediate(()=>options.all?callback(null,[{address:'127.0.0.1',family:4}]):callback(null,'127.0.0.1',4));
const ok=(req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({id:'fixture-response',choices:[]}));};

function clientResponse(){
 const chunks=[],res=new Writable({write(chunk,encoding,callback){chunks.push(chunk);callback();}});
 res.writeHead=status=>{res.statusCode=status;return res;};res.text=()=>Buffer.concat(chunks).toString();
 return res;
}

async function closedPort(){
 const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const {port}=server.address();await new Promise(resolve=>server.close(resolve));return port;
}

// Resets each connection after its TLS ClientHello arrives, so the client saw TCP connect but never secureConnect.
async function resetPort(t){
 const server=net.createServer(socket=>socket.once('data',()=>socket.resetAndDestroy()));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));return server.address().port;
}

async function supplier(t,respond=ok){
 const seen=[],server=https.createServer({pskCallback:()=>psk,ciphers,minVersion:'TLSv1.2',maxVersion:'TLSv1.2'},async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  seen.push(JSON.parse(Buffer.concat(chunks).toString()));respond(req,res,seen.length);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 // TLS options live on the agent: Node 24 never shares a socket opened with a per-request checkServerIdentity.
 const agent=new https.Agent({keepAlive:true,...tlsClient});
 t.after(async()=>{agent.destroy();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 // One lookup function serves every attempt; the current step decides its answer.
 let step;
 const lookup=(host,options,callback)=>step.lookup?step.lookup(host,options,callback):step.error?setImmediate(callback,step.error):loopback(options,callback);
 /** Each step names one attempt's lookup (`error`, or a `lookup` function) and optional `port`; the last step repeats. */
 async function forward({steps=[{}],signal=new AbortController().signal,transport=policy,allowSupplierFailover,body={model:'wire-model',messages:[]},moveOn}={}){
  const requests=[];
  const mocked=t.mock.method(https,'request',(url,options,receive)=>{
   assert.equal(url.origin,'https://supplier.test');assert.equal(options.lookup,publicLookup);
   step=steps[Math.min(requests.length,steps.length-1)];
   const request=originalRequest(url,{...options,agent,port:step.port??server.address().port,lookup},receive);
   requests.push(request);return request;
  });
  const records=[],metadata=createModelRequestMetadata({sink:record=>records.push(record)}),res=clientResponse();
  let result,error;
  try{result=await forwardModel({config,body,res,signal,metadata,transport,allowSupplierFailover,...moveOn?{moveOn}:{}});}
  catch(caught){error=caught;}
  finally{mocked.mock.restore();}
  metadata.finish(res.statusCode);
  return {result,error,res,record:records[0],requests};
 }
 return {forward,seen,agent};
}

test('a failed lookup is retried once and the supplier receives the request once',async t=>{
 const forget=t.mock.method(publicLookup,'forget'),s=await supplier(t),run=await s.forward({steps:[{error:failure('EAI_AGAIN')},{}]});
 assert.deepEqual(forget.mock.calls.map(call=>call.arguments),[['supplier.test']]);
 assert.equal(run.error,undefined);assert.equal(run.res.statusCode,200);assert.match(run.res.text(),/fixture-response/);
 assert.equal(run.requests.length,2);assert.equal(s.seen.length,1);
 assert.equal(run.record.connect_retries,1);assert.equal(run.record.connect_retry_error_code,'EAI_AGAIN');
 assert.equal(run.record.error_kind,null);assert.equal(run.record.upstream_status,200);
});

test('a second lookup failure reports its own resolver code as a transport failure',async t=>{
 const s=await supplier(t),run=await s.forward({steps:[{error:failure('EAI_AGAIN')},{error:failure('ENOTFOUND')}]});
 assert.equal(run.error.code,'ENOTFOUND');assert.equal(run.requests.length,2);assert.equal(s.seen.length,0);assert.equal(run.res.statusCode,undefined);
 assert.equal(run.record.error_kind,'transport');assert.equal(run.record.error_code,'ENOTFOUND');
 assert.equal(run.record.connect_retries,1);assert.equal(run.record.connect_retry_error_code,'EAI_AGAIN');
});

test('a non-public lookup answer fails with its own code and is not retried',async t=>{
 const s=await supplier(t),privateLookup=createPublicLookup({cacheMs:0,resolve:(host,options,callback)=>setImmediate(callback,null,[{address:'10.1.2.3',family:4}])});
 const run=await s.forward({steps:[{lookup:privateLookup},{}]});
 assert.equal(run.error.code,NON_PUBLIC_ADDRESS_CODE);assert.doesNotMatch(run.error.message,/10\.1\.2\.3/);
 assert.equal(run.requests.length,1);assert.equal(s.seen.length,0);
 assert.equal(run.record.error_code,NON_PUBLIC_ADDRESS_CODE);assert.equal('connect_retries' in run.record,false);
});

test('a refused TCP connection is retried once before TLS',async t=>{
 const s=await supplier(t),run=await s.forward({steps:[{port:await closedPort()},{}]});
 assert.equal(run.error,undefined);assert.equal(run.res.statusCode,200);assert.equal(run.requests.length,2);assert.equal(s.seen.length,1);
 assert.equal(run.record.connect_retry_error_code,'ECONNREFUSED');
});

test('a TCP connection reset before the TLS handshake completes is retried once',async t=>{
 const s=await supplier(t),run=await s.forward({steps:[{port:await resetPort(t)},{}]});
 assert.equal(run.error,undefined);assert.equal(run.res.statusCode,200);assert.equal(run.requests.length,2);assert.equal(s.seen.length,1);
 assert.equal(run.record.connect_retry_error_code,'ECONNRESET');
});

test('a connection that fails after secureConnect is never retried',async t=>{
 const forget=t.mock.method(publicLookup,'forget'),s=await supplier(t,req=>req.socket.destroy()),run=await s.forward();
 assert.equal(forget.mock.callCount(),0);
 assert.equal(run.error.code,'ECONNRESET');assert.equal(run.requests.length,1);assert.equal(s.seen.length,1);
 assert.equal(run.record.error_kind,'transport');assert.equal(run.record.error_code,'ECONNRESET');assert.equal('connect_retries' in run.record,false);
});

test('a reused keep-alive socket that fails is never retried',async t=>{
 const s=await supplier(t,(req,res,count)=>{if(count===1)ok(req,res);else req.socket.destroy();});
 const freed=once(s.agent,'free'),first=await s.forward();
 assert.equal(first.error,undefined);await freed;
 const second=await s.forward();
 assert.equal(second.requests[0].reusedSocket,true);assert.equal(second.error.code,'ECONNRESET');
 assert.equal(second.requests.length,1);assert.equal(s.seen.length,2);assert.equal('connect_retries' in second.record,false);
});

test('client cancellation during the lookup or the retry delay is never retried',async t=>{
 const s=await supplier(t),controller=new AbortController();
 const during=await s.forward({signal:controller.signal,steps:[{lookup:(host,options,callback)=>setImmediate(()=>{controller.abort();setImmediate(callback,failure('EAI_AGAIN'));})},{}]});
 assert.equal(during.error.name,'AbortError');assert.equal(during.requests.length,1);
 assert.equal(during.record.error_kind,'cancelled');assert.equal('connect_retries' in during.record,false);
 const waiting=new AbortController(),started=performance.now();
 const delayed=s.forward({signal:waiting.signal,transport:{...policy,connectRetryDelayMs:5000},steps:[{error:failure('EAI_AGAIN')},{}]});
 setTimeout(()=>waiting.abort(),100);
 const run=await delayed;
 assert.equal(run.error.name,'AbortError');assert.ok(performance.now()-started<4000);assert.equal(run.requests.length,1);
 assert.equal(run.record.error_kind,'cancelled');assert.equal(run.record.connect_retries,1);assert.equal(s.seen.length,0);
});

test('an upstream HTTP 503 is answered once without a retry',async t=>{
 const s=await supplier(t,(req,res)=>{res.writeHead(503,{'content-type':'application/json'});res.end('{"error":{"message":"fixture"}}');});
 const run=await s.forward();
 assert.equal(run.error,undefined);assert.equal(run.res.statusCode,502);assert.equal(run.requests.length,1);assert.equal(s.seen.length,1);
 assert.equal(run.record.upstream_status,503);assert.equal(run.record.error_kind,'upstream_http');assert.equal('connect_retries' in run.record,false);
});

test('a policy without retries forwards a lookup failure unchanged',async t=>{
 const s=await supplier(t),run=await s.forward({transport:{...policy,connectRetries:0},steps:[{error:failure('EAI_AGAIN')},{}]});
 assert.equal(run.error.code,'EAI_AGAIN');assert.equal(run.requests.length,1);assert.equal(run.record.error_code,'EAI_AGAIN');
});

test('validated answers are reused per host until they expire or are forgotten and failures are never cached',async()=>{
 let clock=0,answer=[{address:'93.184.216.34',family:4}],error;const calls=[];
 const resolve=(host,options,callback)=>{calls.push([host,options]);setImmediate(()=>error?callback(error):callback(null,answer));};
 const lookup=createPublicLookup({cacheMs:30000,resolve,now:()=>clock});
 const ask=(host,options={})=>new Promise(done=>{let sync=true;lookup(host,options,(...result)=>done({sync,result}));sync=false;});
 assert.deepEqual((await ask('a.test')).result,[null,'93.184.216.34',4]);
 const hit=await ask('a.test',{all:true});assert.equal(hit.sync,false);assert.deepEqual(hit.result,[null,[{address:'93.184.216.34',family:4}]]);
 assert.deepEqual(calls,[['a.test',{family:4,all:true}]]);
 await ask('b.test');assert.equal(calls.length,2);
 clock=29999;await ask('a.test');assert.equal(calls.length,2);
 lookup.forget('b.test');await ask('b.test');assert.equal(calls.length,3);await ask('b.test');assert.equal(calls.length,3);
 clock=30000;answer=[{address:'93.184.216.35',family:4}];assert.deepEqual((await ask('a.test')).result,[null,'93.184.216.35',4]);assert.equal(calls.length,4);
 clock=60000;error=failure('EAI_AGAIN');assert.equal((await ask('a.test')).result[0],error);
 error=undefined;await ask('a.test');assert.equal(calls.length,6);
 answer=[{address:'93.184.216.36',family:4},{address:'192.168.1.1',family:4}];
 const refused=(await ask('c.test')).result[0];assert.equal(refused.code,NON_PUBLIC_ADDRESS_CODE);assert.doesNotMatch(refused.message,/192\.168/);
 await ask('c.test');assert.equal(calls.length,8);
 const disabled=createPublicLookup({cacheMs:0,resolve,now:()=>clock});answer=[{address:'93.184.216.34',family:4}];
 for(let index=0;index<2;index++)await new Promise(done=>disabled('d.test',{},done));
 assert.equal(calls.length,10);
 for(const cacheMs of [-1,1.5,undefined])assert.throws(()=>createPublicLookup({cacheMs,resolve}),/Invalid model DNS cache time/);
});

test('transport policy defaults, bounds and loud startup failure',async()=>{
 assert.deepEqual(resolveModelTransportPolicy({}),{dnsCacheMs:30000,connectRetries:1,connectRetryDelayMs:250});
 assert.deepEqual(resolveModelTransportPolicy({MUSE_MODEL_DNS_CACHE_MS:'0',MUSE_MODEL_CONNECT_RETRIES:'0',MUSE_MODEL_CONNECT_RETRY_DELAY_MS:'5000'}),
  {dnsCacheMs:0,connectRetries:0,connectRetryDelayMs:5000});
 for(const [name,value] of [['MUSE_MODEL_DNS_CACHE_MS','300001'],['MUSE_MODEL_DNS_CACHE_MS',''],['MUSE_MODEL_DNS_CACHE_MS','-1'],['MUSE_MODEL_DNS_CACHE_MS','1e3'],
  ['MUSE_MODEL_CONNECT_RETRIES','2'],['MUSE_MODEL_CONNECT_RETRIES',' 1'],['MUSE_MODEL_CONNECT_RETRY_DELAY_MS','5001'],['MUSE_MODEL_CONNECT_RETRY_DELAY_MS','0.5']])
  assert.throws(()=>resolveModelTransportPolicy({[name]:value}),new RegExp('Invalid Muse model transport policy: '+name+'$'));
 const relay=pathToFileURL(fileURLToPath(new URL('./model-relay.mjs',import.meta.url))).href;
 const load=env=>new Promise(resolve=>execFile(process.execPath,['--input-type=module','-e','await import('+JSON.stringify(relay)+')'],
  {env:{...process.env,NODE_TEST_CONTEXT:undefined,...env}},(error,stdout,stderr)=>resolve({code:error?.code??0,stderr})));
 const bad=await load({MUSE_MODEL_CONNECT_RETRY_DELAY_MS:'later'});
 assert.notEqual(bad.code,0);assert.match(bad.stderr,/Invalid Muse model transport policy: MUSE_MODEL_CONNECT_RETRY_DELAY_MS/);
 assert.equal((await load({MUSE_MODEL_DNS_CACHE_MS:'0'})).code,0);
});

const sseReply=(...events)=>(req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.end(events.map(e=>'data: '+(e==='[DONE]'?e:JSON.stringify(e))+'\n\n').join(''));};
const roleOnly={choices:[{index:0,delta:{role:'assistant'},finish_reason:null}]},emptyUsage={choices:[],usage:{prompt_tokens:113439,completion_tokens:0,total_tokens:113439}};
const streamed={model:'wire-model',messages:[],stream:true},notLast=()=>false;

test('a chain model that answers 200 with nothing moves on before any byte is written, and its usage stays recorded',async t=>{
 const s=await supplier(t,sseReply(roleOnly,emptyUsage,'[DONE]')),run=await s.forward({body:streamed,moveOn:notLast});
 assert.equal(run.error,undefined);assert.deepEqual(run.result,{movedOn:true,code:'empty_answer',status:200});
 assert.equal(run.res.statusCode,undefined);assert.equal(run.res.text(),'');
 assert.equal(run.record.usage.prompt_tokens,113439);assert.equal(run.record.usage.completion_tokens,0);
});

test('a chain model whose answer starts is relayed byte for byte, and the last model relays even an empty answer',async t=>{
 const text={choices:[{index:0,delta:{content:'好'},finish_reason:null}]},stop={choices:[{index:0,delta:{},finish_reason:'stop'}]};
 const events=[roleOnly,text,stop,emptyUsage],wire=events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join('')+'data: [DONE]\n\n';
 const answered=await (await supplier(t,sseReply(...events,'[DONE]'))).forward({body:streamed,moveOn:notLast});
 assert.equal(answered.result,undefined);assert.equal(answered.res.statusCode,200);assert.equal(answered.res.text(),wire);
 const last=await (await supplier(t,sseReply(roleOnly,emptyUsage,'[DONE]'))).forward({body:streamed});
 assert.equal(last.result,undefined);assert.equal(last.res.statusCode,200);assert.match(last.res.text(),/113439/);
});
