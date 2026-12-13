/**
 * Machine entry for the company knowledge base's own copy of a picture (the console's asset library, owner 12-08): the console names a
 * picture, the gateway copies its bytes under `kb/assets/` and answers the key. The storage key stays in the gateway.
 *
 * The routes are under `/api/internal/kb-assets/` and are answered before the browser session gate. Each needs the shared service token
 * in `x-muse-kb-token`: a request without it, or with a wrong one, gets the answer of a path that does not exist (404). Without the
 * token file the routes do not exist at all.
 *
 * - `POST copy` `{source:{go:"go_…"}|{tos:"<bucket>/<key>"}, picked_by, reason?, via?}`
 * - `PUT upload?picked_by=…&reason=…&via=…`, the body being the picture's bytes
 * - `GET link?key=…&ttl=…` answers `{url, expires_at}`
 * - `POST links` `{keys, ttl?}` answers `{links:{<key>:{url, expires_at}}}`; a key that is not an asset is left out
 * - `GET log?limit=…&before=…` answers `{items, next}`, newest first
 *
 * `copy` and `upload` answer `{key, sha256, mime, width, height, bytes, existed, thumb_key}`. A picture is named by its content,
 * `kb/assets/<first two of the sha256>/<sha256>.<ext>`, so it is stored once. Objects are written with a private ACL and every address
 * given out is a signed link with an expiry, so nothing depends on the bucket being publicly readable. `thumb_key` names a 480-pixel
 * WebP made by TOS image processing, or is null when that failed. There is no delete route, and nothing is booked to the money ledger.
 *
 * A refusal is `{error}`: 400 `invalid_request` or `source_not_allowed`, 410 `source_gone`, 413 `too_large`, 415 `not_image`,
 * 429 `daily_limit` with `retry_after` seconds, 502 `source_unreachable` or `storage_unavailable`.
 */
import {createHash,timingSafeEqual} from 'node:crypto';
import {chmod,mkdir} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {readSecretText} from './embed-http.mjs';
import {sniffImage} from './gen-relay.mjs';
import {createTosClient,loadTosConfig} from './tos-client.mjs';

/** The path every route starts with. */
export const KB_ASSETS_PREFIX='/api/internal/kb-assets/';
/** Largest picture, in bytes. */
export const KB_ASSET_MAX_BYTES=20*1024*1024;
/** The TOS image processing that makes a thumbnail. */
export const KB_THUMB_PROCESS='image/resize,w_480/format,webp';
const EXTENSIONS={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'};
const ASSET_KEY=/^kb\/assets\/[0-9a-f]{2}\/[0-9a-f]{64}(?:\.(?:png|jpg|webp)|_t\.webp)$/;
const GO_REF=/^go_[0-9a-f]{24}_[0-9]{1,2}$/;
const VIA=['web','muse','import'];
const DAY=86_400_000,SHANGHAI=8*3_600_000,MAX_JSON=64*1024,MAX_LINKS=120;

class Refusal extends Error{
 constructor(status,code,extra={}){super(code);this.status=status;this.code=code;this.extra=extra;}
}
const invalid=reason=>new Refusal(400,'invalid_request',{reason});
const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const only=(value,names)=>{if(!plain(value)||Object.keys(value).some(name=>!names.includes(name)))throw invalid(`只收这些字段：${names.join('、')}`);};

/**
 * The settings the routes are built from.
 * @param {object} env `MUSE_KB_ASSETS_TOKEN_FILE` (the shared service token, 32 characters or more) turns the routes on and needs the `FW_TOS_*` storage settings. Optional: `MUSE_KB_ASSETS_BUCKET` (where copies are written, default the storage bucket), `MUSE_KB_ASSETS_SOURCE_BUCKETS` (comma list a `tos` source may name, default `muse`), `MUSE_KB_ASSETS_DAILY_FILES` (default 500) and `MUSE_KB_ASSETS_DAILY_BYTES` (default 2 GiB) for new pictures per Shanghai day, `MUSE_KB_ASSETS_DB`.
 * @param {{accountFile:string}} paths The account file; the log database defaults to `kb-assets/kb-assets.sqlite` beside it.
 * @returns {Promise<{token:string,storage:object,bucket:string,sourceBuckets:string[],dailyFiles:number,dailyBytes:number,database:string}|undefined>} The settings, or undefined without a token file.
 * @throws {Error} When the token file is unusable, storage is not configured, or a limit is malformed.
 */
export async function resolveKbAssetsConfig(env,{accountFile}){
 const tokenFile=env.MUSE_KB_ASSETS_TOKEN_FILE;
 if(!tokenFile)return undefined;
 const token=await readSecretText(tokenFile,env);
 if(token.length<32)throw Error('MUSE_KB_ASSETS_TOKEN_FILE must hold at least 32 characters');
 const storage=loadTosConfig(env);
 if(!storage)throw Error('the asset routes need the FW_TOS_* storage settings');
 const limit=(name,fallback)=>{
  const value=env[name]===undefined?fallback:Number(env[name]);
  if(!Number.isSafeInteger(value)||value<1)throw Error(name+' must be a positive whole number');
  return value;
 };
 const sourceBuckets=(env.MUSE_KB_ASSETS_SOURCE_BUCKETS??'muse').split(',').map(name=>name.trim()).filter(Boolean);
 return {token,storage,bucket:env.MUSE_KB_ASSETS_BUCKET||storage.bucket,sourceBuckets,
  dailyFiles:limit('MUSE_KB_ASSETS_DAILY_FILES',500),dailyBytes:limit('MUSE_KB_ASSETS_DAILY_BYTES',2*1024**3),
  database:env.MUSE_KB_ASSETS_DB||join(dirname(accountFile),'kb-assets','kb-assets.sqlite')};
}

/**
 * Open the log database and build the routes.
 * @param {object} options `config` (from {@link resolveKbAssetsConfig}); `outputOf(ref)` returns `{key, kind}` for a stored generation output or undefined when there is none, and is left out when the generation relay is not running; `createClient`, `fetchImpl`, `now` and `log` are for tests and logging.
 * @returns {Promise<{prefix:string,handle:(req:import('node:http').IncomingMessage,res:import('node:http').ServerResponse)=>Promise<void>,close:()=>void}>} The routes.
 * @throws {Error} When a bucket name is malformed or the database cannot be opened.
 */
export async function openKbAssetsHttp({config,outputOf,createClient=createTosClient,fetchImpl=globalThis.fetch,now=Date.now,log=()=>{}}){
 const client=bucket=>createClient({...config.storage,bucket});
 const assets=client(config.bucket),outputs=client(config.storage.bucket);
 const sources=new Map(config.sourceBuckets.map(name=>[name,client(name)]));
 await mkdir(dirname(config.database),{recursive:true,mode:0o700});
 const {DatabaseSync}=await import('node:sqlite');
 const db=new DatabaseSync(config.database);
 db.exec(`PRAGMA journal_mode=WAL;PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS actions(seq INTEGER PRIMARY KEY AUTOINCREMENT,at INTEGER NOT NULL,action TEXT NOT NULL,source TEXT,key TEXT NOT NULL,
   sha256 TEXT NOT NULL,bytes INTEGER NOT NULL,existed INTEGER NOT NULL,picked_by TEXT NOT NULL,reason TEXT,via TEXT);
  CREATE INDEX IF NOT EXISTS actions_at ON actions(at);`);
 await chmod(config.database,0o600);
 const record=db.prepare('INSERT INTO actions(at,action,source,key,sha256,bytes,existed,picked_by,reason,via) VALUES(?,?,?,?,?,?,?,?,?,?)');
 const usedSince=db.prepare('SELECT count(*) AS files,coalesce(sum(bytes),0) AS bytes FROM actions WHERE existed=0 AND at>=?');
 const page=db.prepare('SELECT * FROM actions WHERE seq<? ORDER BY seq DESC LIMIT ?');

 // New pictures being written count against the day's limit before their row exists.
 const pending={files:0,bytes:0};
 function reserve(bytes){
  const time=now(),start=Math.floor((time+SHANGHAI)/DAY)*DAY-SHANGHAI,used=usedSince.get(start);
  if(used.files+pending.files+1>config.dailyFiles||used.bytes+pending.bytes+bytes>config.dailyBytes)throw new Refusal(429,'daily_limit',{retry_after:Math.max(1,Math.ceil((start+DAY-time)/1000))});
  pending.files++;pending.bytes+=bytes;
  return ()=>{pending.files--;pending.bytes-=bytes;};
 }
 // One writer per picture, so two requests for the same bytes store them once.
 const writing=new Map();
 async function oneAtATime(key,work){
  const next=(writing.get(key)??Promise.resolve()).then(work),tail=next.then(()=>{},()=>{});
  writing.set(key,tail);
  try{return await next;}finally{if(writing.get(key)===tail)writing.delete(key);}
 }

 async function stored(key){
  try{return !!(await assets.headObject(key));}
  catch(error){
   // A storage key without list permission is told 403 for an object that is not there; writing it again is harmless.
   if(error?.code==='forbidden')return false;
   log(`storage check failed: ${String(error?.code??'error').slice(0,40)}`);throw new Refusal(502,'storage_unavailable');
  }
 }
 async function write(key,bytes,mime){
  try{await assets.putObject(key,bytes,{contentType:mime,acl:'private'});}
  catch(error){log(`storage write failed: ${String(error?.code??'error').slice(0,40)}`);throw new Refusal(502,'storage_unavailable');}
 }
 async function thumbnail(key,thumbKey){
  try{
   if(await stored(thumbKey))return thumbKey;
   const response=await fetchImpl(assets.presignGet(key,{expiresSec:300,process:KB_THUMB_PROCESS}),{redirect:'error',signal:AbortSignal.timeout(30_000)});
   if(!response.ok){await response.body?.cancel();throw Error('status '+response.status);}
   const bytes=Buffer.from(await response.arrayBuffer());
   if(bytes.length>KB_ASSET_MAX_BYTES||sniffImage(bytes)?.mime!=='image/webp')throw Error('not a WebP');
   await write(thumbKey,bytes,'image/webp');
   return thumbKey;
  }catch(error){log(`thumbnail not made: ${String(error?.code??error?.message??'error').slice(0,60)}`);return null;}
 }
 async function keep(bytes,{action,source,pickedBy,reason,via}){
  const image=sniffImage(bytes);
  if(!image?.w||!image.h)throw new Refusal(415,'not_image');
  const sha256=createHash('sha256').update(bytes).digest('hex'),stem=`kb/assets/${sha256.slice(0,2)}/${sha256}`,key=`${stem}.${EXTENSIONS[image.mime]}`;
  return oneAtATime(key,async()=>{
   const existed=await stored(key),release=existed?()=>{}:reserve(bytes.length);
   try{
    if(!existed)await write(key,bytes,image.mime);
    record.run(now(),action,source,key,sha256,bytes.length,existed?1:0,pickedBy,reason,via);
   }finally{release();}
   log(`${action} ${existed?'already stored':'stored'} ${key} (${bytes.length} bytes) for ${pickedBy}`);
   return {key,sha256,mime:image.mime,width:image.w,height:image.h,bytes:bytes.length,existed,thumb_key:await thumbnail(key,`${stem}_t.webp`)};
  });
 }

 /** Where a `copy` source's bytes are. */
 function locate(source){
  if(plain(source)&&Object.keys(source).length===1){
   if(typeof source.go==='string'&&GO_REF.test(source.go)){
    if(!outputOf)throw new Refusal(502,'source_unreachable');
    const found=outputOf(source.go);
    if(!found)throw new Refusal(410,'source_gone');
    if(found.kind!=='image')throw new Refusal(415,'not_image');
    return {from:outputs,key:found.key,label:'go:'+source.go};
   }
   if(typeof source.tos==='string'&&source.tos.length<=1024){
    const [bucket,...parts]=source.tos.split('/');
    if(sources.has(bucket)&&parts.length&&parts.every(part=>part&&part!=='.'&&part!=='..'))return {from:sources.get(bucket),key:parts.join('/'),label:'tos:'+source.tos};
   }
  }
  throw new Refusal(400,'source_not_allowed');
 }
 async function readSource({from,key}){
  try{
   const object=await from.getObjectStream(key,{maxBytes:KB_ASSET_MAX_BYTES}),chunks=[];
   for await(const chunk of object.stream)chunks.push(chunk);
   return Buffer.concat(chunks);
  }catch(error){
   if(error?.code==='not_found')throw new Refusal(410,'source_gone');
   if(error?.code==='too_large')throw new Refusal(413,'too_large');
   log(`source read failed: ${String(error?.code??'error').slice(0,40)}`);throw new Refusal(502,'source_unreachable');
  }
 }
 /** The whole body, or 413. An oversized body is read to its end so the refusal reaches the caller. */
 async function readBody(req,max){
  const chunks=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size<=max)chunks.push(chunk);}
  if(size>max)throw new Refusal(413,'too_large');
  return Buffer.concat(chunks);
 }
 async function readJson(req){
  const raw=await readBody(req,MAX_JSON);
  try{return JSON.parse(raw.toString('utf8'));}catch{throw invalid('请求体要是 JSON');}
 }
 function picker({picked_by:pickedBy,reason,via}){
  if(typeof pickedBy!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(pickedBy))throw invalid('picked_by 要是账号 id');
  if(reason!==undefined&&(typeof reason!=='string'||reason.length>500))throw invalid('reason 最多 500 个字');
  if(via!==undefined&&!VIA.includes(via))throw invalid('via 要是 web、muse 或 import');
  return {pickedBy,reason:reason??null,via:via??null};
 }
 function lifetime(value){
  if(value===undefined)return 3600;
  if(!Number.isSafeInteger(value)||value<60||value>86400)throw invalid('ttl 要是 60 到 86400 秒');
  return value;
 }
 const sign=(key,ttl)=>({url:assets.presignGet(key,{expiresSec:ttl}),expires_at:Math.floor(now()/1000)+ttl});

 const routes={
  async 'POST copy'(req){
   const body=await readJson(req);only(body,['source','picked_by','reason','via']);
   const who=picker(body),found=locate(body.source);
   return keep(await readSource(found),{action:'copy',source:found.label,...who});
  },
  async 'PUT upload'(req,query){
   const bytes=await readBody(req,KB_ASSET_MAX_BYTES),fields=Object.fromEntries(query);only(fields,['picked_by','reason','via']);
   return keep(bytes,{action:'upload',source:null,...picker(fields)});
  },
  async 'GET link'(_req,query){
   const key=query.get('key'),ttl=lifetime(query.has('ttl')?Number(query.get('ttl')):undefined);
   if(!key||!ASSET_KEY.test(key))throw invalid('key 要是 kb/assets/ 下的素材');
   return sign(key,ttl);
  },
  async 'POST links'(req){
   const body=await readJson(req);only(body,['keys','ttl']);
   if(!Array.isArray(body.keys)||body.keys.length>MAX_LINKS)throw invalid(`keys 要是最多 ${MAX_LINKS} 个键`);
   const ttl=lifetime(body.ttl);
   return {links:Object.fromEntries(body.keys.filter(key=>typeof key==='string'&&ASSET_KEY.test(key)).map(key=>[key,sign(key,ttl)]))};
  },
  async 'GET log'(_req,query){
   const limit=query.has('limit')?Number(query.get('limit')):50,before=query.has('before')?Number(query.get('before')):Number.MAX_SAFE_INTEGER;
   if(!Number.isSafeInteger(limit)||limit<1||limit>200||!Number.isSafeInteger(before)||before<1)throw invalid('limit 要是 1 到 200，before 要是上一页给的 next');
   const rows=page.all(before,limit+1),items=rows.slice(0,limit).map(row=>({seq:row.seq,at:new Date(row.at).toISOString(),action:row.action,...row.source?{source:row.source}:{},key:row.key,sha256:row.sha256,bytes:row.bytes,existed:row.existed===1,picked_by:row.picked_by,...row.reason?{reason:row.reason}:{},...row.via?{via:row.via}:{}}));
   return {items,next:rows.length>limit?items.at(-1).seq:null};
  },
 };

 const expected=Buffer.from(config.token);
 const allowed=header=>{
  if(typeof header!=='string')return false;
  const given=Buffer.from(header);
  return given.length===expected.length&&timingSafeEqual(given,expected);
 };
 const send=(res,status,body,headers={})=>{res.writeHead(status,{'cache-control':'no-store','x-content-type-options':'nosniff','content-type':'application/json; charset=utf-8',...headers});res.end(JSON.stringify(body));};
 /** Answer one request. */
 async function handle(req,res){
  const url=new URL(req.url,'http://localhost'),name=`${req.method} ${url.pathname.slice(KB_ASSETS_PREFIX.length)}`;
  if(!allowed(req.headers['x-muse-kb-token'])||!Object.hasOwn(routes,name)){send(res,404,{});return;}
  try{send(res,200,await routes[name](req,url.searchParams));}
  catch(error){
   if(!(error instanceof Refusal)){log(`${name} failed: ${String(error?.code??error?.name??'error').slice(0,60)}`);send(res,500,{error:'failed'});return;}
   log(`${name} refused: ${error.code}`);
   send(res,error.status,{error:error.code,...error.extra},error.extra.retry_after?{'retry-after':String(error.extra.retry_after)}:{});
  }
 }
 /**
  * Keep a picture a person uploaded to an asset (video-projects-http.mjs), as the `upload` route does, with the day's limits.
  * @param {Buffer} bytes The picture.
  * @param {string} account Who uploaded it.
  * @returns {Promise<{key:string}>} Where it is kept.
  * @throws {Error} With `status` and `code`: 415 `not_image`, 429 `daily_limit`, 502 `storage_unavailable`.
  */
 const keepUpload=(bytes,account)=>keep(bytes,{action:'upload',source:null,pickedBy:account,reason:null,via:'web'});
 /**
  * An hour's signed link to a kept picture, for a reader the caller has already let read it.
  * @param {string} key A key under `kb/assets/`.
  * @returns {{url:string,expires_at:number}|undefined} The link, or undefined for any other key.
  */
 const link=key=>ASSET_KEY.test(key)?sign(key,3600):undefined;
 return {prefix:KB_ASSETS_PREFIX,handle,keepUpload,link,close:()=>db.close()};
}
