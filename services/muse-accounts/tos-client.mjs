/** Volcengine TOS object storage for the generation relay: TOS V4 signing (TOS4-HMAC-SHA256) on node:crypto, no SDK. */
import {createHash,createHmac} from 'node:crypto';
import {inspect} from 'node:util';

const ALGORITHM='TOS4-HMAC-SHA256',UNSIGNED='UNSIGNED-PAYLOAD',MAX_EXPIRES_SEC=7*24*3600,MAX_SINGLE_PUT=5*1024**3;
const hostname=/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/,bucketName=/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/,regionName=/^[a-z0-9]+(?:-[a-z0-9]+)*$/,printable=/^[\x21-\x7e]+$/;

/** TOS request failure. `message` and fields never carry credentials, signatures, signed URLs or source URLs. */
export class TosError extends Error{
 /**
  * @param op Client operation name (`putObject`, `headObject`, ...).
  * @param code `not_found|forbidden|precondition_failed|too_large|bad_request|throttled|unavailable|timeout|network|bad_response`.
  * @param details Optional `{status, tosCode, ec, requestId, netCode}`; `tosCode`/`ec` are TOS's own error code and EC number.
  */
 constructor(op,code,details={}){
  const {status,tosCode,ec,requestId,netCode}=details;
  super(`TOS ${op} failed: ${code}${status?` (HTTP ${status}${tosCode?' '+tosCode:''}${ec?' EC '+ec:''})`:netCode?` (${netCode})`:''}`);
  this.name='TosError';this.op=op;this.code=code;
  if(status)this.status=status;if(tosCode)this.tosCode=tosCode;if(ec)this.ec=ec;if(requestId)this.requestId=requestId;if(netCode)this.netCode=netCode;
 }
}

const hmac=(key,text)=>createHmac('sha256',key).update(text,'utf8').digest();
const sha256Hex=data=>createHash('sha256').update(data).digest('hex');
/** RFC 3986 encoding TOS expects: everything except `A-Za-z0-9-._~` as uppercase `%XX`; `/` kept only in object paths. */
const uriEncode=(text,keepSlash=false)=>{const encoded=encodeURIComponent(text).replace(/[!'()*]/g,char=>'%'+char.charCodeAt(0).toString(16).toUpperCase());return keepSlash?encoded.replace(/%2F/g,'/'):encoded;};
const tosDate=ms=>new Date(ms).toISOString().replace(/\.\d{3}Z$/,'Z').replace(/[-:]/g,'');
const canonicalQuery=query=>Object.entries(query).map(([name,value])=>[uriEncode(name),uriEncode(String(value))]).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([name,value])=>name+'='+value).join('&');
const objectPath=key=>'/'+uriEncode(key,true);

/**
 * Compute one TOS V4 signature (header or query auth share this core).
 * @param input `{method, path, query, headers, payloadHash, accessKeyId, secretAccessKey, region, datetime}`: `path` is the already encoded canonical URI, `query` the plain (unencoded) query parameters without `X-Tos-Signature`, `headers` the plain headers to sign (names any case; `host` included by the caller), `datetime` as `yyyyMMddTHHmmssZ`.
 * @returns `{canonicalRequest, stringToSign, signature, signedHeaders, scope, canonicalQueryString}`.
 */
export function tosV4Signature({method,path,query={},headers,payloadHash,accessKeyId,secretAccessKey,region,datetime}){
 const signed=Object.fromEntries(Object.entries(headers).map(([name,value])=>[name.trim().toLowerCase(),String(value).trim()]));
 const names=Object.keys(signed).sort(),signedHeaders=names.join(';'),scope=`${datetime.slice(0,8)}/${region}/tos/request`,canonicalQueryString=canonicalQuery(query);
 const canonicalRequest=[method,path,canonicalQueryString,names.map(name=>`${name}:${signed[name]}\n`).join(''),signedHeaders,payloadHash].join('\n');
 const stringToSign=[ALGORITHM,datetime,scope,sha256Hex(canonicalRequest)].join('\n');
 const signingKey=hmac(hmac(hmac(hmac(secretAccessKey,datetime.slice(0,8)),region),'tos'),'request');
 return {canonicalRequest,stringToSign,signature:createHmac('sha256',signingKey).update(stringToSign,'utf8').digest('hex'),signedHeaders,scope,canonicalQueryString};
}

function checkKey(key){
 if(typeof key!=='string'||!key||Buffer.byteLength(key)>1024||key.startsWith('/')||/[\x00-\x1f\x7f\\]/.test(key)||key.split('/').some(part=>part===''||part==='.'||part==='..'))throw new TypeError('Invalid TOS object key');
 return key;
}
function checkExpires(value){if(!Number.isSafeInteger(value)||value<1||value>MAX_EXPIRES_SEC)throw new TypeError('Invalid TOS link lifetime');return value;}
function mediaType(value){
 if(typeof value!=='string'||/[^\x20-\x7e]/.test(value))throw new TypeError('Invalid content type');
 const text=value.trim().replace(/ +/g,' ');
 if(!text||text.length>200)throw new TypeError('Invalid content type');
 return text;
}
function positive(value,fallback,label){const result=value??fallback;if(!Number.isSafeInteger(result)||result<=0)throw Error(`Invalid TOS configuration: ${label}`);return result;}
const etagOf=value=>typeof value==='string'?value.trim().replace(/^W\//,'').replace(/^"|"$/g,''):'';
const baseType=value=>(value??'').split(';',1)[0].trim().toLowerCase();
function byteCount(value){if(value===null)return null;const n=Number(value);return Number.isSafeInteger(n)&&n>=0?n:null;}

async function readCapped(response,limit){
 if(!response.body)return '';
 const reader=response.body.getReader(),chunks=[];let size=0;
 try{while(size<limit){const {done,value}=await reader.read();if(done)break;chunks.push(value);size+=value.byteLength;}}
 finally{reader.cancel().catch(error=>{void error;/* the body is no longer needed; a failed cancel only means it already ended */});}
 return Buffer.concat(chunks).subarray(0,limit).toString('utf8');
}
async function discard(response){try{await response.body?.cancel();}catch(error){void error;/* closing an unread body has no outcome to report */}}

async function failure(op,response){
 const status=response.status,text=await readCapped(response,4096).catch(()=>'');
 let tosCode,ec;
 try{const data=JSON.parse(text);tosCode=data?.Code;ec=data?.EC;}catch{tosCode=/<Code>([^<]{1,64})<\/Code>/.exec(text)?.[1];}
 const clean=(value,pattern)=>typeof value==='string'&&pattern.test(value)?value:undefined;
 const requestId=clean(response.headers.get('x-tos-request-id'),/^[A-Za-z0-9-]{1,80}$/);
 const code=status===404?'not_found':status===403?'forbidden':status===412?'precondition_failed':status===413?'too_large':status===429?'throttled':status>=500?'unavailable':status>=400?'bad_request':'bad_response';
 return new TosError(op,code,{status,tosCode:clean(tosCode,/^[A-Za-z0-9._-]{1,64}$/),ec:clean(ec,/^[0-9-]{1,24}$/),requestId});
}

/**
 * Create a TOS client bound to one bucket. Secrets stay in the closure; the returned object holds only methods and host names.
 * Server-side calls use header auth with the real body SHA-256 (`x-tos-content-sha256`); links use query auth with `UNSIGNED-PAYLOAD`.
 * @param options `{accessKeyId, secretAccessKey, sessionToken?, region, endpoint, bucket, publicEndpoint?, fetchImpl?, now?, timeoutMs?, fetchTimeoutMs?, bodyTimeoutMs?, maxPutBytes?}`. `endpoint` is a bare host such as `tos-cn-beijing.volces.com`; `publicEndpoint` (default `endpoint`) is the host signed into links given out to clients and providers. `now` returns epoch ms. Defaults: `timeoutMs` 30 s per call, `fetchTimeoutMs` 300 s for server-side fetch, `bodyTimeoutMs` 300 s to finish a `getObjectStream` body, `maxPutBytes` 64 MiB.
 * @returns `{host, serverHost, presignGet, presignPut, putObject, fetchFromUrl, headObject, getObjectStream}`; `host` is `<bucket>.<publicEndpoint>`, the only host links point at.
 * @throws Error `Invalid TOS configuration` (no values included) for malformed options.
 */
export function createTosClient(options){
 const {accessKeyId,secretAccessKey,sessionToken,region,endpoint,bucket,fetchImpl=globalThis.fetch,now=Date.now}=options??{};
 const publicEndpoint=options?.publicEndpoint||endpoint;
 if(typeof accessKeyId!=='string'||!printable.test(accessKeyId)||typeof secretAccessKey!=='string'||!secretAccessKey||sessionToken!==undefined&&(typeof sessionToken!=='string'||!printable.test(sessionToken))
  ||typeof region!=='string'||!regionName.test(region)||typeof endpoint!=='string'||!hostname.test(endpoint)||typeof publicEndpoint!=='string'||!hostname.test(publicEndpoint)
  ||typeof bucket!=='string'||!bucketName.test(bucket)||typeof fetchImpl!=='function'||typeof now!=='function')throw Error('Invalid TOS configuration');
 const timeoutMs=positive(options.timeoutMs,30_000,'timeoutMs'),fetchTimeoutMs=positive(options.fetchTimeoutMs,300_000,'fetchTimeoutMs'),bodyTimeoutMs=positive(options.bodyTimeoutMs,300_000,'bodyTimeoutMs'),maxPutBytes=positive(options.maxPutBytes,64*1024**2,'maxPutBytes');
 const host=`${bucket}.${publicEndpoint}`,serverHost=`${bucket}.${endpoint}`;
 const credentials={accessKeyId,secretAccessKey,region};

 function presign(method,key,expiresSec,query,headers){
  const datetime=tosDate(now()),path=objectPath(checkKey(key)),signedHeaders={host,...headers};
  const names=Object.keys(signedHeaders).map(name=>name.toLowerCase()).sort();
  const params={...query,'X-Tos-Algorithm':ALGORITHM,'X-Tos-Credential':`${accessKeyId}/${datetime.slice(0,8)}/${region}/tos/request`,'X-Tos-Date':datetime,'X-Tos-Expires':String(checkExpires(expiresSec)),'X-Tos-SignedHeaders':names.join(';')};
  if(sessionToken)params['X-Tos-Security-Token']=sessionToken;
  const {signature,canonicalQueryString}=tosV4Signature({...credentials,method,path,query:params,headers:signedHeaders,payloadHash:UNSIGNED,datetime});
  return `https://${host}${path}?${canonicalQueryString}&X-Tos-Signature=${signature}`;
 }

 /** Send one header-signed request; resolves with the response and a `done()` that stops its timer. */
 async function send(op,method,key,{query={},headers={},body,ms=timeoutMs}){
  const datetime=tosDate(now()),path=objectPath(checkKey(key)),payloadHash=sha256Hex(body??'');
  const signed={host:serverHost,...headers,'x-tos-date':datetime,'x-tos-content-sha256':payloadHash};
  if(sessionToken)signed['x-tos-security-token']=sessionToken;
  const {signature,signedHeaders,scope,canonicalQueryString}=tosV4Signature({...credentials,method,path,query,headers:signed,payloadHash,datetime});
  const {host:_host,...sent}=signed;
  sent.authorization=`${ALGORITHM} Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),ms);timer.unref?.();
  const done=()=>clearTimeout(timer);
  try{
   const response=await fetchImpl(`https://${serverHost}${path}${canonicalQueryString?'?'+canonicalQueryString:''}`,{method,headers:sent,body,redirect:'manual',signal:controller.signal});
   return {response,done,signal:controller.signal};
  }catch(error){
   done();const netCode=typeof error?.cause?.code==='string'&&/^[A-Z_]{2,40}$/.test(error.cause.code)?error.cause.code:undefined;
   throw new TosError(op,controller.signal.aborted?'timeout':'network',{netCode});
  }
 }
 /** Run a small, non-streaming exchange under the call timer. */
 async function exchange(op,method,key,request,handle){
  const {response,done,signal}=await send(op,method,key,request);
  try{
   if(response.status<200||response.status>299)throw await failure(op,response);
   return await handle(response);
  }catch(error){
   if(error instanceof TosError)throw error;
   throw new TosError(op,signal.aborted?'timeout':'bad_response');
  }finally{done();}
 }

 return {
  host,serverHost,
  /**
   * Query-signed GET link on the public host.
   * @param key Object key, for example `muse-gen/out/202611/<job>/0.png`.
   * @param options `{expiresSec, process?}`; `process` is an `x-tos-process` value (`image/resize,w_320`, `video/snapshot,t_0,f_jpg,w_320`) signed into the link.
   * @returns The link. Never log it.
   */
  presignGet(key,{expiresSec,process}={}){
   if(process!==undefined&&(typeof process!=='string'||!/^[^\s&#]{1,512}$/.test(process)))throw new TypeError('Invalid TOS process value');
   return presign('GET',key,expiresSec,process===undefined?{}:{'x-tos-process':process},{});
  },
  /**
   * Query-signed PUT link for a direct client upload. `content-type` and `content-length` are signed: the upload must send the returned headers and exactly `contentLength` bytes (the HTTP client sets Content-Length from a sized body; chunked uploads are rejected with 403).
   * @param key Object key.
   * @param options `{expiresSec, contentType, contentLength}`.
   * @returns `{url, headers}` where `headers` is `{'content-type': contentType}`.
   */
  presignPut(key,{expiresSec,contentType,contentLength}={}){
   const type=mediaType(contentType);
   if(!Number.isSafeInteger(contentLength)||contentLength<0||contentLength>MAX_SINGLE_PUT)throw new TypeError('Invalid TOS upload size');
   return {url:presign('PUT',key,expiresSec,{},{'content-type':type,'content-length':String(contentLength)}),headers:{'content-type':type}};
  },
  /**
   * Store bytes held in memory (PutObject). Content-MD5 and the body SHA-256 are sent, so TOS rejects a damaged body.
   * @param key Object key; an existing object is replaced.
   * @param bytes Uint8Array/Buffer up to `maxPutBytes`.
   * @param options `{contentType, acl?}`; `acl:'private'` stores the object with a private ACL (`x-tos-acl`), without it the bucket's default applies.
   * @returns `{etag}`.
   */
  async putObject(key,bytes,{contentType,acl}={}){
   if(!(bytes instanceof Uint8Array))throw new TypeError('TOS putObject needs bytes');
   if(acl!==undefined&&acl!=='private')throw new TypeError('Invalid TOS ACL');
   const type=mediaType(contentType);
   if(bytes.byteLength>maxPutBytes)throw new TosError('putObject','too_large');
   const md5=createHash('md5').update(bytes).digest('base64');
   return exchange('putObject','PUT',key,{headers:{'content-type':type,'content-md5':md5,...acl?{'x-tos-acl':acl}:{}},body:bytes},async response=>{const etag=etagOf(response.headers.get('etag'));await discard(response);return {etag};});
  },
  /**
   * Synchronous server-side fetch (`POST /<key>?fetch`, FetchObject): TOS downloads a public http(s) URL (≤5 GiB) into `key`, replacing an existing object.
   * A `timeout` rejection leaves the outcome unknown: TOS may still finish, so check with `headObject` before treating it as failed.
   * @param key Destination object key.
   * @param sourceUrl Public http(s) URL; it is never echoed in errors.
   * @param options `{contentType?}` stored as the object's Content-Type (`x-tos-fetch-content-type`); without it TOS keeps the source's type.
   * @returns `{etag}`.
   */
  async fetchFromUrl(key,sourceUrl,{contentType}={}){
   let parsed;try{parsed=new URL(sourceUrl);}catch{throw new TypeError('Invalid fetch source URL');}
   if(typeof sourceUrl!=='string'||sourceUrl.length>4096||!['http:','https:'].includes(parsed.protocol)||parsed.username||parsed.password)throw new TypeError('Invalid fetch source URL');
   const body=JSON.stringify({URL:sourceUrl}),headers={'content-type':'application/json','content-md5':createHash('md5').update(body).digest('base64')};
   if(contentType!==undefined)headers['x-tos-fetch-content-type']=mediaType(contentType);
   return exchange('fetchFromUrl','POST',key,{query:{fetch:''},headers,body,ms:fetchTimeoutMs},async response=>{
    const text=await readCapped(response,4096);let etag='';
    try{etag=etagOf(JSON.parse(text)?.ETag);}catch(error){void error;/* fall back to the header below */}
    return {etag:etag||etagOf(response.headers.get('etag'))};
   });
  },
  /**
   * Object metadata (HeadObject).
   * @param key Object key.
   * @returns `{bytes, contentType, etag}` or `null` when TOS answers 404. A key without read-list permission may answer 403 instead (TosError `forbidden`).
   */
  async headObject(key){
   const {response,done}=await send('headObject','HEAD',key,{});
   try{
    if(response.status===404){await discard(response);return null;}
    if(response.status<200||response.status>299)throw await failure('headObject',response);
    await discard(response);
    return {bytes:byteCount(response.headers.get('content-length')),contentType:baseType(response.headers.get('content-type')),etag:etagOf(response.headers.get('etag'))};
   }finally{done();}
  },
  /**
   * Stream one object (GetObject) for relaying, never to disk. Rejects with `too_large` before reading any body when Content-Length exceeds `maxBytes`; without Content-Length the stream errors with `too_large` once `maxBytes` is passed. The body must finish within `bodyTimeoutMs` or the stream errors with `timeout`.
   * @param key Object key.
   * @param options `{maxBytes}`.
   * @returns `{stream, bytes, contentType, etag}`; `stream` is a WHATWG ReadableStream<Uint8Array> (`Readable.fromWeb` for a Node stream); `bytes` is null when TOS sent no Content-Length. Cancel the stream when it is not consumed.
   */
  async getObjectStream(key,{maxBytes}={}){
   if(!Number.isSafeInteger(maxBytes)||maxBytes<=0)throw new TypeError('Invalid TOS read limit');
   const {response,done,signal}=await send('getObjectStream','GET',key,{});
   let bytes;
   try{
    if(response.status<200||response.status>299)throw await failure('getObjectStream',response);
    bytes=byteCount(response.headers.get('content-length'));
    if(bytes!==null&&bytes>maxBytes){await discard(response);throw new TosError('getObjectStream','too_large');}
    if(!response.body)throw new TosError('getObjectStream','bad_response');
   }catch(error){done();throw error;}
   done();
   const watchdog=new AbortController(),timer=setTimeout(()=>watchdog.abort(),bodyTimeoutMs);timer.unref?.();
   const reader=response.body.getReader();let seen=0;
   const abortBody=()=>{reader.cancel().catch(error=>{void error;/* the stream is being failed already */});};
   watchdog.signal.addEventListener('abort',abortBody,{once:true});
   const stop=()=>{clearTimeout(timer);watchdog.signal.removeEventListener('abort',abortBody);};
   const stream=new ReadableStream({
    async pull(controller){
     try{
      const {done:finished,value}=await reader.read();
      if(watchdog.signal.aborted)throw new TosError('getObjectStream','timeout');
      if(finished){stop();controller.close();return;}
      seen+=value.byteLength;
      if(seen>maxBytes){stop();abortBody();throw new TosError('getObjectStream','too_large');}
      controller.enqueue(value);
     }catch(error){
      stop();controller.error(error instanceof TosError?error:new TosError('getObjectStream',watchdog.signal.aborted||signal.aborted?'timeout':'network'));
     }
    },
    cancel(reason){stop();return reader.cancel(reason);},
   });
   return {stream,bytes,contentType:baseType(response.headers.get('content-type')),etag:etagOf(response.headers.get('etag'))};
  },
 };
}

function redacted(config){
 const hidden={...config,accessKeyId:'[redacted]',secretAccessKey:'[redacted]'};
 Object.defineProperties(config,{toJSON:{value:()=>hidden},[inspect.custom]:{value:()=>hidden}});
 return config;
}

/**
 * Read TOS settings from the environment names Jingliu used: `FW_TOS_ACCESS_KEY_ID`, `FW_TOS_ACCESS_KEY_SECRET`, `FW_TOS_BUCKET` (required), `FW_TOS_REGION`, `FW_TOS_ENDPOINT`, `FW_TOS_PUBLIC_ENDPOINT` (optional). Region and endpoint default to `cn-beijing` / `tos-cn-beijing.volces.com`; either one alone implies the other. `FW_TOS_KEY_PREFIX` is ignored: relay keys are full bucket keys.
 * @param env Environment object such as `process.env`.
 * @returns Options for `createTosClient` (JSON and `util.inspect` show the keys redacted), or undefined when a required name is missing or the region cannot be derived from the endpoint.
 */
export function loadTosConfig(env){
 const read=name=>typeof env?.[name]==='string'?env[name].trim():'';
 const host=value=>value.replace(/^https?:\/\//i,'').replace(/\/+$/,'').toLowerCase();
 const accessKeyId=read('FW_TOS_ACCESS_KEY_ID'),secretAccessKey=read('FW_TOS_ACCESS_KEY_SECRET'),bucket=read('FW_TOS_BUCKET');
 if(!accessKeyId||!secretAccessKey||!bucket)return undefined;
 let region=read('FW_TOS_REGION'),endpoint=host(read('FW_TOS_ENDPOINT'));
 if(!region&&endpoint)region=/^tos-([a-z0-9-]+)\.i?volces\.com$/.exec(endpoint)?.[1]??'';
 if(!region&&endpoint)return undefined;
 region||='cn-beijing';endpoint||=`tos-${region}.volces.com`;
 const config={accessKeyId,secretAccessKey,bucket,region,endpoint},publicEndpoint=host(read('FW_TOS_PUBLIC_ENDPOINT'));
 if(publicEndpoint)config.publicEndpoint=publicEndpoint;
 return redacted(config);
}
