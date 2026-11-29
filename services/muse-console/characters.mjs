/**
 * Read-only reader of the reviewed character library (人物参考), the same one the desktop's asset library shows.
 *
 * The library lives in a public Volcengine TOS bucket that allows anonymous list and get on two fixed prefixes, so no
 * credential is involved here. Rules (key shape, byte bounds, metadata layouts) are copied from
 * `packages/drama/character-library-tos` and `packages/drama/character-asset-catalog`: one `metadata.json` per character
 * directory, the image named by the metadata next to it. Listings and metadata are cached in memory for a few minutes, a
 * page only reads the metadata of the characters it shows, and every request is bounded in time and bytes. Failures
 * become `SourceError`; the page words them.
 */
import {SourceError} from './sources.mjs';

/** Public origin of the bucket; images are linked straight from here. */
export const CHARACTER_ORIGIN='https://muse.tos-cn-beijing.volces.com';
/** The two reviewed prefixes by collection. */
export const CHARACTER_PREFIXES={ancient:'assets/reference/characters/stylized/ancient/ancient/',urban:'assets/reference/characters/stylized/urban/urban/'};
/** Collection labels as the desktop shows them. */
export const CHARACTER_LABELS={ancient:'古装',urban:'都市'};
const BUCKET='muse',LIST_BYTES=1024*1024,META_BYTES=256*1024,LIST_PAGE=128,LIST_PAGES=8,CONCURRENCY=6;
const UNSAFE=/[\\?#%:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u,ID=/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/,IMAGE=/\.(?:png|jpe?g|webp)$/iu;
const STATUS={pending_review:'待审核',approved:'已通过',rejected:'已驳回'};
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const text=value=>typeof value==='string'&&value.trim()?value:null;

/**
 * The image URL of a key the reader produced.
 * @param {string} key Object key inside one of the two prefixes.
 * @returns {string} https URL on the bucket's origin.
 */
export const characterImageUrl=key=>CHARACTER_ORIGIN+'/'+key.split('/').map(encodeURIComponent).join('/');

async function readBounded(response,limit){
 const reader=response.body?.getReader();
 if(!reader)throw new SourceError('bad_response',200);
 const chunks=[];let bytes=0;
 try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>limit)throw new SourceError('bad_response',200);chunks.push(part.value);}}
 finally{try{await reader.cancel();}catch{/* already closed */}}
 return Buffer.concat(chunks).toString('utf8');
}

/**
 * Parse one metadata object into what the page shows, or null when it is not a character the desktop would list.
 * Layouts: flat (`asset_id`, `file_name`, `style`), version 1 (`images[0]` a name), version 2 (`images[0].filename`, `style` is the setting) and the old `id` form.
 * @param {string} json Metadata text.
 * @param {string} prefix Reviewed prefix the key sits in.
 * @param {string} key Exact metadata key.
 * @returns {{id:string,collection:string,imageKey:string,style:string|null,category:string|null,era:string[],gender:string|null,appearance:string[],tags:string[],status:string}|null}
 */
export function parseCharacter(json,prefix,key){
 let raw;try{raw=JSON.parse(json);}catch{return null;}
 if(!plain(raw)||'schema_version' in raw&&raw.schema_version!==1&&raw.schema_version!==2)return null;
 const ids=['asset_id','id'].filter(name=>name in raw).map(name=>raw[name]);
 if(!ids.length||ids.some(id=>typeof id!=='string'||!ID.test(id)||id!==ids[0])||key!==prefix+ids[0]+'/metadata.json')return null;
 let name=null,image=null;
 if('file_name' in raw)name=raw.file_name;
 if(Array.isArray(raw.images)&&raw.images.length){
  image=raw.images[0];
  const fromImages=typeof image==='string'?image:plain(image)?image.filename:null;
  if(name!==null&&fromImages!==name)return null;
  name=fromImages;
 }
 if(typeof name!=='string'||!name||name!==name.trim()||/[/\\\u0000-\u001f\u007f:?*"<>|]/.test(name)||!IMAGE.test(name)||UNSAFE.test(name))return null;
 if(!('source' in raw)||!(text(raw.source)||plain(raw.source))||typeof raw.status!=='string'||!raw.status.trim())return null;
 const strings=value=>Array.isArray(value)&&value.every(item=>typeof item==='string'&&item.trim())?value:null;
 let era=[];
 if('era' in raw){if(text(raw.era))era=[raw.era];else if(strings(raw.era))era=raw.era;else return null;}
 let appearance=[];
 if('appearance' in raw){
  if(strings(raw.appearance))appearance=raw.appearance;
  else if(plain(raw.appearance)&&Array.isArray(raw.appearance.descriptors)&&raw.appearance.descriptors.every(item=>plain(item)&&text(item.value)))appearance=raw.appearance.descriptors.map(item=>item.value);
  else return null;
 }
 for(const field of ['category','style','gender'])if(field in raw&&!text(raw[field]))return null;
 const tags=Array.isArray(raw.tags)&&raw.tags.length<=32&&raw.tags.every(item=>typeof item==='string'&&item&&item.length<=80&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(item))?raw.tags:[];
 return {id:ids[0],collection:prefix===CHARACTER_PREFIXES.ancient?'ancient':'urban',imageKey:prefix+ids[0]+'/'+name,style:raw.style??null,category:raw.category??null,era,gender:raw.gender??null,appearance,tags,status:STATUS[raw.status]??'未知'};
}

/**
 * Build the reader.
 * @param {{fetch?:typeof fetch,now?:()=>number,timeoutMs?:number,deadlineMs?:number,ttlMs?:number,failTtlMs?:number}} [options] Carrier, clock, per-request and per-page time limits, cache lifetimes.
 * @returns {{page:(collection:'ancient'|'urban',options?:{from?:number,limit?:number})=>Promise<{items:object[],total:number,from:number,next:number|null,truncated:boolean}>}} Reader.
 */
export function createCharacterSource({fetch:request=globalThis.fetch,now=Date.now,timeoutMs=12_000,deadlineMs=15_000,ttlMs=300_000,failTtlMs=30_000}={}){
 const lists=new Map(),metas=new Map(),pending=new Map();
 // One cache for listings and metadata: values and failures keep their time, and a call already under way is shared.
 const cached=(map,id,load)=>{
  const hit=map.get(id),at=now();
  if(hit&&at-hit.at<(hit.error?failTtlMs:ttlMs)){if(hit.error)throw hit.error;return hit.value;}
  return (async()=>{
   if(pending.has(id))return pending.get(id);
   const task=load().then(value=>{map.set(id,{at:now(),value});return value;},error=>{map.set(id,{at:now(),error});throw error;}).finally(()=>pending.delete(id));
   pending.set(id,task);
   return task;
  })();
 };
 const get=async(url,limit,signal)=>{
  let response;
  try{response=await request(url,{method:'GET',redirect:'error',credentials:'omit',signal:AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)])});}
  catch(error){throw new SourceError(error?.name==='TimeoutError'||error?.name==='AbortError'?'timeout':'unreachable');}
  if(response.status===404){try{await response.body?.cancel();}catch{/* gone */}return null;}
  if(response.status!==200){try{await response.body?.cancel();}catch{/* gone */}throw new SourceError(response.status>=500?'unavailable':'rejected',response.status);}
  try{return await readBounded(response,limit);}
  catch(error){if(error instanceof SourceError)throw error;throw new SourceError(error?.name==='TimeoutError'||error?.name==='AbortError'?'timeout':'unreachable');}
 };
 // Every metadata key of one prefix, sorted; the walk follows continuation tokens up to a fixed number of pages.
 async function keysOf(collection,signal){
  const prefix=CHARACTER_PREFIXES[collection],keys=[],seen=new Set();
  let cursor,truncated=false;
  for(let pageNumber=0;pageNumber<LIST_PAGES;pageNumber++){
   const query=new URLSearchParams({'list-type':'2',prefix,'max-keys':String(LIST_PAGE),...cursor?{'continuation-token':cursor}:{}});
   const body=await get(CHARACTER_ORIGIN+'/?'+query,LIST_BYTES,signal);
   let value;try{value=JSON.parse(body??'');}catch{throw new SourceError('bad_response',200);}
   const contents=value?.KeyCount===0&&(value.Contents==null)?[]:value?.Contents;
   if(!plain(value)||!Array.isArray(contents)||contents.length>LIST_PAGE||typeof value.IsTruncated!=='boolean'||value.Prefix!==undefined&&value.Prefix!==prefix||value.Name!==undefined&&value.Name!==BUCKET)throw new SourceError('bad_response',200);
   for(const item of contents){
    const key=plain(item)?item.Key:null;
    if(typeof key!=='string'||key.length>1024||!key.startsWith(prefix)||UNSAFE.test(key))throw new SourceError('bad_response',200);
    const rest=key.slice(prefix.length).split('/');
    if(rest.length===2&&ID.test(rest[0])&&rest[1]==='metadata.json'&&!seen.has(key)&&Number.isSafeInteger(item.Size)&&item.Size<=META_BYTES){seen.add(key);keys.push(key);}
   }
   const next=value.NextContinuationToken;
   if(!value.IsTruncated){cursor=undefined;break;}
   if(typeof next!=='string'||!next||next.length>2048||next===cursor||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(next))throw new SourceError('bad_response',200);
   cursor=next;
   if(pageNumber===LIST_PAGES-1)truncated=true;
  }
  return {keys:keys.sort(),truncated:truncated&&cursor!==undefined};
 }
 return {
  /**
   * One page of one collection. A character whose metadata is missing or does not parse is left out, as the desktop does.
   * @param {'ancient'|'urban'} collection Which prefix.
   * @param {{from?:number,limit?:number}} [options] Offset into the sorted list and page size (at most 60).
   * @returns {Promise<{items:object[],total:number,from:number,next:number|null,truncated:boolean}>} Characters, how many there are, the next offset, and whether the listing was cut at the page bound.
   */
  async page(collection,{from=0,limit=24}={}){
   if(!(collection in CHARACTER_PREFIXES))throw new SourceError('invalid');
   const start=Number.isSafeInteger(from)&&from>0?Math.min(from,100_000):0,size=Number.isSafeInteger(limit)&&limit>0?Math.min(limit,60):24;
   const signal=AbortSignal.timeout(deadlineMs),prefix=CHARACTER_PREFIXES[collection];
   const listing=await cached(lists,collection,()=>keysOf(collection,signal));
   const wanted=listing.keys.slice(start,start+size),items=[];
   for(let at=0;at<wanted.length;at+=CONCURRENCY){
    const found=await Promise.all(wanted.slice(at,at+CONCURRENCY).map(key=>cached(metas,key,async()=>{
     const body=await get(CHARACTER_ORIGIN+'/'+key.split('/').map(encodeURIComponent).join('/'),META_BYTES,signal);
     return body===null?null:parseCharacter(body,prefix,key);
    })));
    items.push(...found.filter(Boolean));
   }
   if(metas.size>2000)for(const [key,entry] of metas)if(now()-entry.at>=ttlMs)metas.delete(key);
   const end=start+wanted.length;
   return {items,total:listing.keys.length,from:start,next:end<listing.keys.length?end:null,truncated:listing.truncated};
  },
 };
}
