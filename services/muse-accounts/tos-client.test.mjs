/** TOS client: published V4 signature vectors, Jingliu-compatible links, and every request and failure path through a fake fetch. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {inspect} from 'node:util';
import test from 'node:test';
import {TosError,createTosClient,loadTosConfig,tosV4Signature} from './tos-client.mjs';

// Volcengine TOS docs, "URL 中包含签名" and "单分块上传的签名机制": bucket examplebucket, object exampleobject, cn-beijing, 2022-01-01T00:00:00Z, testAK/testSK.
const docOptions={accessKeyId:'testAK',secretAccessKey:'testSK',region:'cn-beijing',endpoint:'tos-cn-beijing.volces.com',bucket:'examplebucket',now:()=>Date.UTC(2022,0,1)};
const docPresignedUrl='https://examplebucket.tos-cn-beijing.volces.com/exampleobject?X-Tos-Algorithm=TOS4-HMAC-SHA256&X-Tos-Credential=testAK%2F20220101%2Fcn-beijing%2Ftos%2Frequest&X-Tos-Date=20220101T000000Z&X-Tos-Expires=86400&X-Tos-SignedHeaders=host&X-Tos-Signature=353aa55583eceb222aad4bdcb70d4045a202a4af9a3096f25a656b82c8ec2f56';
const EMPTY_SHA256='e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const docHeaderCanonical=['GET','/exampleobject','','host:examplebucket.tos-cn-beijing.volces.com','x-tos-content-sha256:'+EMPTY_SHA256,'x-tos-date:20220101T000000Z','','host;x-tos-content-sha256;x-tos-date',EMPTY_SHA256].join('\n');
const docAuthorization='TOS4-HMAC-SHA256 Credential=testAK/20220101/cn-beijing/tos/request, SignedHeaders=host;x-tos-content-sha256;x-tos-date, Signature=d40b66cf0054d1642843670d10fa095e1609c7896f25df217770b0abe717693b';

// Production-shaped settings; expected links come from Jingliu's storage.presign() (Python, ran in production) at the same clock.
const museOptions={accessKeyId:'AKLTexample',secretAccessKey:'c2VjcmV0LWV4YW1wbGU=',region:'cn-beijing',endpoint:'tos-cn-beijing.volces.com',bucket:'muse',now:()=>Date.UTC(2026,10,26,17,30,5)};
const jingliuThumbUrl='https://muse.tos-cn-beijing.volces.com/muse-gen/out/202611/job_01/0.png?X-Tos-Algorithm=TOS4-HMAC-SHA256&X-Tos-Credential=AKLTexample%2F20261126%2Fcn-beijing%2Ftos%2Frequest&X-Tos-Date=20261126T173005Z&X-Tos-Expires=3600&X-Tos-SignedHeaders=host&x-tos-process=image%2Fresize%2Cw_320&X-Tos-Signature=558957d072e71ad67cefe5a87122a7105acbbea9ba9f675a785255f6bc506393';
const jingliuPutUrl='https://muse.tos-cn-beijing.volces.com/muse-gen/in/202611/gi_a%20b%2B%E4%B8%AD%281%29.png?X-Tos-Algorithm=TOS4-HMAC-SHA256&X-Tos-Credential=AKLTexample%2F20261126%2Fcn-beijing%2Ftos%2Frequest&X-Tos-Date=20261126T173005Z&X-Tos-Expires=900&X-Tos-SignedHeaders=content-length%3Bcontent-type%3Bhost&X-Tos-Signature=4fbe8182fbc4fb4a4af3acee53f8d488502bf51024afb4fe94155c31a297be44';

const secrets=[museOptions.accessKeyId,museOptions.secretAccessKey];
function fake(handler){
 const calls=[];
 const fetchImpl=async(url,init)=>{calls.push({url,init});return handler(url,init,calls.length);};
 return {fetchImpl,calls};
}
const hang=(_url,init)=>new Promise((_resolve,reject)=>init.signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true}));
const tosJson=(status,data,headers={})=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json','x-tos-request-id':'req-123',...headers}});
function client(handler,extra={}){const {fetchImpl,calls}=fake(handler);return {tos:createTosClient({...museOptions,fetchImpl,...extra}),calls};}
/** Re-derive the signature from what was actually sent, so signed and sent headers can never drift apart. */
function assertSignedAsSent({url,init},options=museOptions){
 const parsed=new URL(url),auth=/^TOS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/tos\/request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(init.headers.authorization);
 assert.ok(auth,'authorization header format');
 assert.equal(auth[1],options.accessKeyId);assert.equal(auth[3],options.region);
 const headers={};
 for(const name of auth[4].split(';')){const value=name==='host'?parsed.host:init.headers[name];assert.equal(typeof value,'string',`signed header ${name} is sent`);headers[name]=value;}
 for(const name of Object.keys(init.headers))if(name==='content-type'||name.startsWith('x-tos-'))assert.ok(auth[4].split(';').includes(name),`${name} is signed`);
 assert.equal(init.headers['x-tos-content-sha256'],createHash('sha256').update(init.body??'').digest('hex'));
 const query=Object.fromEntries(parsed.searchParams);
 const {signature}=tosV4Signature({...options,method:init.method,path:parsed.pathname,query,headers,payloadHash:init.headers['x-tos-content-sha256'],datetime:init.headers['x-tos-date']});
 assert.equal(auth[5],signature);
}
function assertClean(error){
 const text=[error.message,JSON.stringify(error),String(error.stack)].join('\n');
 for(const secret of [...secrets,'testSK','X-Tos-Signature','Signature='])assert.ok(!text.includes(secret),`error text leaks ${secret}`);
}
async function drain(stream){const reader=stream.getReader(),chunks=[];for(;;){const {done,value}=await reader.read();if(done)return Buffer.concat(chunks);chunks.push(value);}}
async function rejectsWith(promise,code){
 const error=await promise.then(()=>assert.fail('expected a rejection'),error=>error);
 assert.ok(error instanceof TosError,`TosError, got ${error?.name}: ${error?.message}`);
 assert.equal(error.code,code);assertClean(error);return error;
}

test('presigned GET reproduces the TOS documentation vector byte for byte',()=>{
 const tos=createTosClient(docOptions);
 assert.equal(tos.presignGet('exampleobject',{expiresSec:86400}),docPresignedUrl);
 assert.equal(tos.host,'examplebucket.tos-cn-beijing.volces.com');
});

test('header signing reproduces the TOS documentation canonical request, string to sign and signature',async()=>{
 const signed=tosV4Signature({...docOptions,method:'GET',path:'/exampleobject',query:{},headers:{host:'examplebucket.tos-cn-beijing.volces.com','x-tos-content-sha256':EMPTY_SHA256,'x-tos-date':'20220101T000000Z'},payloadHash:EMPTY_SHA256,datetime:'20220101T000000Z'});
 assert.equal(signed.canonicalRequest,docHeaderCanonical);
 assert.equal(signed.stringToSign,'TOS4-HMAC-SHA256\n20220101T000000Z\n20220101/cn-beijing/tos/request\nc5b4f2fac36f0a3351d91753998bd811d1c446c186a2b3fb2b9e420630f13534');
 assert.equal(signed.signature,'d40b66cf0054d1642843670d10fa095e1609c7896f25df217770b0abe717693b');
 const {fetchImpl,calls}=fake(()=>new Response('x',{status:200,headers:{'content-length':'1'}}));
 const {stream}=await createTosClient({...docOptions,fetchImpl}).getObjectStream('exampleobject',{maxBytes:10});
 await stream.cancel();
 assert.equal(calls[0].url,'https://examplebucket.tos-cn-beijing.volces.com/exampleobject');
 assert.equal(calls[0].init.method,'GET');
 assert.equal(calls[0].init.headers.authorization,docAuthorization);
 assert.deepEqual(Object.keys(calls[0].init.headers).sort(),['authorization','x-tos-content-sha256','x-tos-date']);
});

test('thumbnail and upload links match Jingliu production signing, including x-tos-process and encoded keys',()=>{
 const tos=createTosClient(museOptions);
 assert.equal(tos.presignGet('muse-gen/out/202611/job_01/0.png',{expiresSec:3600,process:'image/resize,w_320'}),jingliuThumbUrl);
 assert.deepEqual(tos.presignPut('muse-gen/in/202611/gi_a b+中(1).png',{expiresSec:900,contentType:'image/png',contentLength:1048576}),{url:jingliuPutUrl,headers:{'content-type':'image/png'}});
});

test('links use the public endpoint while server calls use the configured endpoint',async()=>{
 const {tos,calls}=client(()=>new Response(null,{status:200,headers:{'content-length':'3'}}),{endpoint:'tos-cn-beijing.ivolces.com',publicEndpoint:'tos-cn-beijing.volces.com'});
 assert.equal(tos.host,'muse.tos-cn-beijing.volces.com');assert.equal(tos.serverHost,'muse.tos-cn-beijing.ivolces.com');
 assert.ok(tos.presignGet('a.png',{expiresSec:60}).startsWith('https://muse.tos-cn-beijing.volces.com/a.png?'));
 await tos.headObject('a.png');
 assert.ok(calls[0].url.startsWith('https://muse.tos-cn-beijing.ivolces.com/a.png'));
 assertSignedAsSent(calls[0]);
});

test('a session token is signed into links and header requests',async()=>{
 const options={...museOptions,sessionToken:'STS.token-value'};
 const {fetchImpl,calls}=fake(()=>new Response(null,{status:200}));
 const tos=createTosClient({...options,fetchImpl});
 const link=new URL(tos.presignGet('a.png',{expiresSec:60}));
 assert.equal(link.searchParams.get('X-Tos-Security-Token'),'STS.token-value');
 const query=Object.fromEntries([...link.searchParams].filter(([name])=>name!=='X-Tos-Signature'));
 assert.equal(tosV4Signature({...options,method:'GET',path:link.pathname,query,headers:{host:link.host},payloadHash:'UNSIGNED-PAYLOAD',datetime:query['X-Tos-Date']}).signature,link.searchParams.get('X-Tos-Signature'));
 await tos.headObject('a.png');
 assert.equal(calls[0].init.headers['x-tos-security-token'],'STS.token-value');
 assertSignedAsSent(calls[0],options);
});

test('putObject sends a signed PUT with Content-MD5 and the body SHA-256 and returns the ETag',async()=>{
 const bytes=Buffer.from('png bytes');
 const {tos,calls}=client(()=>new Response(null,{status:200,headers:{etag:'"5d41402abc4b2a76b9719d911017c592"'}}));
 assert.deepEqual(await tos.putObject('muse-gen/out/202611/job_01/0.png',bytes,{contentType:' image/png '}),{etag:'5d41402abc4b2a76b9719d911017c592'});
 const [{url,init}]=calls;
 assert.equal(url,'https://muse.tos-cn-beijing.volces.com/muse-gen/out/202611/job_01/0.png');
 assert.equal(init.method,'PUT');assert.equal(init.body,bytes);assert.equal(init.redirect,'manual');
 assert.equal(init.headers['content-type'],'image/png');
 assert.equal(init.headers['content-md5'],createHash('md5').update(bytes).digest('base64'));
 assert.ok(init.signal instanceof AbortSignal);
 assertSignedAsSent(calls[0]);
});

test('putObject maps TOS errors without leaking credentials and refuses oversize bodies before any request',async()=>{
 const {tos}=client(()=>tosJson(403,{Code:'AccessDenied',EC:'0003-00000001',Message:`denied for ${museOptions.accessKeyId} Signature=abc`}));
 const denied=await rejectsWith(tos.putObject('a.png',Buffer.from('x'),{contentType:'image/png'}),'forbidden');
 assert.equal(denied.status,403);assert.equal(denied.tosCode,'AccessDenied');assert.equal(denied.ec,'0003-00000001');assert.equal(denied.requestId,'req-123');
 const small=client(()=>assert.fail('no request expected'),{maxPutBytes:4});
 await rejectsWith(small.tos.putObject('a.png',Buffer.from('12345'),{contentType:'image/png'}),'too_large');
 assert.equal(small.calls.length,0);
 await assert.rejects(tos.putObject('a.png','not bytes',{contentType:'image/png'}),TypeError);
 await assert.rejects(tos.putObject('a.png',Buffer.from('x'),{contentType:'image/png\r\nx-evil: 1'}),TypeError);
 for(const [status,code] of [[400,'bad_request'],[412,'precondition_failed'],[429,'throttled'],[500,'unavailable'],[503,'unavailable'],[302,'bad_response']]){
  const other=client(()=>new Response('<Error><Code>Some.Code</Code></Error>',{status}));
  const error=await rejectsWith(other.tos.putObject('a.png',Buffer.from('x'),{contentType:'image/png'}),code);
  assert.equal(error.status,status);
 }
});

test('fetchFromUrl runs a synchronous signed FetchObject and keeps the source URL out of errors',async()=>{
 const source='https://cdn.example.com/out.mp4?auth_key=provider-secret-token';
 const {tos,calls}=client(()=>tosJson(200,{ETag:'"883abc8623528daf10b7e1bb1b2774ba"'}));
 assert.deepEqual(await tos.fetchFromUrl('muse-gen/out/202611/job_02/0.mp4',source,{contentType:'video/mp4'}),{etag:'883abc8623528daf10b7e1bb1b2774ba'});
 const [{url,init}]=calls;
 assert.equal(url,'https://muse.tos-cn-beijing.volces.com/muse-gen/out/202611/job_02/0.mp4?fetch=');
 assert.equal(init.method,'POST');assert.deepEqual(JSON.parse(init.body),{URL:source});
 assert.equal(init.headers['content-type'],'application/json');
 assert.equal(init.headers['content-md5'],createHash('md5').update(init.body).digest('base64'));
 assert.equal(init.headers['x-tos-fetch-content-type'],'video/mp4');
 assertSignedAsSent(calls[0]);
 const headerOnly=client(()=>new Response('',{status:200,headers:{etag:'"e2"'}}));
 assert.deepEqual(await headerOnly.tos.fetchFromUrl('k.mp4',source),{etag:'e2'});
 assert.equal(headerOnly.calls[0].init.headers['x-tos-fetch-content-type'],undefined);
 const bad=client(()=>tosJson(400,{Code:'InvalidArgument',Message:`cannot fetch ${source}`}));
 const error=await rejectsWith(bad.tos.fetchFromUrl('k.mp4',source),'bad_request');
 assert.ok(!error.message.includes('provider-secret-token'));
 await assert.rejects(tos.fetchFromUrl('k.mp4','ftp://example.com/x'),TypeError);
 await assert.rejects(tos.fetchFromUrl('k.mp4','not a url'),TypeError);
 await assert.rejects(tos.fetchFromUrl('k.mp4','https://user:pass@example.com/x'),TypeError);
});

test('fetchFromUrl reports a timeout and network failures with their own codes',async()=>{
 const slow=client(hang,{fetchTimeoutMs:20});
 await rejectsWith(slow.tos.fetchFromUrl('k.mp4','https://cdn.example.com/x.mp4'),'timeout');
 const broken=client(()=>{throw new TypeError('fetch failed',{cause:Object.assign(Error('reset'),{code:'ECONNRESET'})});});
 const error=await rejectsWith(broken.tos.fetchFromUrl('k.mp4','https://cdn.example.com/x.mp4'),'network');
 assert.equal(error.netCode,'ECONNRESET');
});

test('headObject returns size and type, null for 404, and errors for 403 and timeouts',async()=>{
 const {tos,calls}=client(()=>new Response(null,{status:200,headers:{'content-length':'1234','content-type':'Image/PNG; charset=binary',etag:'"e1"'}}));
 assert.deepEqual(await tos.headObject('muse-gen/in/202611/gi_x.png'),{bytes:1234,contentType:'image/png',etag:'e1'});
 assert.equal(calls[0].init.method,'HEAD');assert.equal(calls[0].init.body,undefined);
 assertSignedAsSent(calls[0]);
 assert.equal(await client(()=>new Response(null,{status:404})).tos.headObject('missing.png'),null);
 await rejectsWith(client(()=>new Response(null,{status:403})).tos.headObject('a.png'),'forbidden');
 await rejectsWith(client(hang,{timeoutMs:20}).tos.headObject('a.png'),'timeout');
});

test('getObjectStream streams within the limit and rejects oversize objects before reading the body',async()=>{
 const {tos,calls}=client(()=>new Response('hello world',{status:200,headers:{'content-length':'11','content-type':'image/png'}}));
 const read=await tos.getObjectStream('a.png',{maxBytes:100});
 assert.equal(read.bytes,11);assert.equal(read.contentType,'image/png');
 assert.equal((await drain(read.stream)).toString(),'hello world');
 assertSignedAsSent(calls[0]);
 let cancelled=false;
 const body=new ReadableStream({pull(controller){controller.enqueue(new Uint8Array(10));},cancel(){cancelled=true;}},{highWaterMark:0});
 const big=client(()=>new Response(body,{status:200,headers:{'content-length':'100'}}));
 await rejectsWith(big.tos.getObjectStream('a.png',{maxBytes:10}),'too_large');
 assert.equal(cancelled,true);
 await rejectsWith(client(()=>tosJson(404,{Code:'NoSuchKey'})).tos.getObjectStream('a.png',{maxBytes:10}),'not_found');
 await rejectsWith(client(hang,{timeoutMs:20}).tos.getObjectStream('a.png',{maxBytes:10}),'timeout');
 await assert.rejects(tos.getObjectStream('a.png',{}),TypeError);
});

test('getObjectStream without Content-Length stops at maxBytes and a stalled body times out',async()=>{
 let sent=0;
 const endless=new ReadableStream({pull(controller){sent++;controller.enqueue(new Uint8Array(4));}});
 const {tos}=client(()=>new Response(endless,{status:200}));
 const read=await tos.getObjectStream('a.bin',{maxBytes:10});
 assert.equal(read.bytes,null);
 await rejectsWith(drain(read.stream),'too_large');
 assert.ok(sent<10);
 const stalled=new ReadableStream({start(controller){controller.enqueue(new Uint8Array(2));},pull(){return new Promise(()=>{});}});
 const slow=client(()=>new Response(stalled,{status:200}),{bodyTimeoutMs:30});
 const pending=await slow.tos.getObjectStream('a.bin',{maxBytes:100});
 await rejectsWith(drain(pending.stream),'timeout');
});

test('keys, lifetimes, content types and process values are validated before signing',()=>{
 const tos=createTosClient(museOptions);
 for(const key of ['','/abs.png','a//b.png','a/../b.png','./a.png','a/','a\\b.png','a\nb.png','x'.repeat(1025),42])assert.throws(()=>tos.presignGet(key,{expiresSec:60}),TypeError);
 for(const expiresSec of [0,1.5,604801,undefined,'60'])assert.throws(()=>tos.presignGet('a.png',{expiresSec}),TypeError);
 assert.throws(()=>tos.presignGet('a.png',{expiresSec:60,process:'image/resize, w_1'}),TypeError);
 assert.throws(()=>tos.presignGet('a.png',{expiresSec:60,process:'a&b'}),TypeError);
 assert.throws(()=>tos.presignPut('a.png',{expiresSec:60,contentType:'',contentLength:1}),TypeError);
 assert.throws(()=>tos.presignPut('a.png',{expiresSec:60,contentType:'image/png',contentLength:-1}),TypeError);
 assert.throws(()=>tos.presignPut('a.png',{expiresSec:60,contentType:'image/png',contentLength:5*1024**3+1}),TypeError);
});

test('configuration errors and the client object never expose credentials',()=>{
 for(const change of [{bucket:'Bad_Bucket'},{endpoint:'https://tos-cn-beijing.volces.com'},{region:'CN BEIJING'},{accessKeyId:''},{secretAccessKey:undefined},{sessionToken:''},{timeoutMs:0},{fetchImpl:'x'}]){
  assert.throws(()=>createTosClient({...museOptions,...change}),error=>error.message.startsWith('Invalid TOS configuration')&&!error.message.includes(museOptions.secretAccessKey));
 }
 const tos=createTosClient(museOptions);
 const shown=JSON.stringify(tos)+inspect(tos,{depth:5});
 for(const secret of secrets)assert.ok(!shown.includes(secret));
});

test('loadTosConfig reads Jingliu names, derives region and endpoint, and redacts keys',()=>{
 const base={FW_TOS_ACCESS_KEY_ID:'AKLT-visible-id',FW_TOS_ACCESS_KEY_SECRET:'very-secret-value',FW_TOS_BUCKET:' muse '};
 assert.equal(loadTosConfig({}),undefined);
 assert.equal(loadTosConfig(undefined),undefined);
 for(const name of Object.keys(base))assert.equal(loadTosConfig({...base,[name]:'  '}),undefined);
 const config=loadTosConfig({...base,FW_TOS_KEY_PREFIX:'muse-jingliu/'});
 assert.deepEqual({...config},{accessKeyId:'AKLT-visible-id',secretAccessKey:'very-secret-value',bucket:'muse',region:'cn-beijing',endpoint:'tos-cn-beijing.volces.com'});
 const shown=JSON.stringify(config)+inspect(config);
 assert.ok(!shown.includes('very-secret-value')&&!shown.includes('AKLT-visible-id'));
 assert.equal(createTosClient(config).host,'muse.tos-cn-beijing.volces.com');
 const internal=loadTosConfig({...base,FW_TOS_ENDPOINT:'https://tos-cn-shanghai.ivolces.com/',FW_TOS_PUBLIC_ENDPOINT:'tos-cn-shanghai.volces.com'});
 assert.equal(internal.region,'cn-shanghai');assert.equal(internal.endpoint,'tos-cn-shanghai.ivolces.com');assert.equal(internal.publicEndpoint,'tos-cn-shanghai.volces.com');
 assert.equal(loadTosConfig({...base,FW_TOS_REGION:'cn-guangzhou'}).endpoint,'tos-cn-guangzhou.volces.com');
 assert.equal(loadTosConfig({...base,FW_TOS_ENDPOINT:'storage.example.com'}),undefined);
 assert.equal(loadTosConfig({...base,FW_TOS_ENDPOINT:'storage.example.com',FW_TOS_REGION:'cn-beijing'}).endpoint,'storage.example.com');
});
