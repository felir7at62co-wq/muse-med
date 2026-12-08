/**
 * Read-only reader of the reviewed character library (人物参考), the same one the desktop's asset library shows.
 *
 * The library lives in a public Volcengine TOS bucket that allows anonymous list and get on two fixed prefixes, so no
 * credential is involved here. Rules (key shape, byte bounds, metadata layouts) are copied from
 * `packages/drama/character-library-tos` and `packages/drama/character-asset-catalog`: one `metadata.json` per character
 * directory, the image named by the metadata next to it. Listings refresh after 30 seconds. The listed object revision
 * identifies cached metadata and image URLs. A page only reads the metadata it shows and bounds each request in time and bytes. Failures
 * become `SourceError`; the page words them.
 */
import {SourceError} from './sources.mjs';

/** Public origin of the bucket; images are linked straight from here. */
export const CHARACTER_ORIGIN='https://muse.tos-cn-beijing.volces.com';
/** The two reviewed prefixes by collection. */
export const CHARACTER_PREFIXES={ancient:'assets/reference/characters/stylized/ancient/ancient/',urban:'assets/reference/characters/stylized/urban/urban/'};
/** Labels used by direct links to the collection views. */
export const CHARACTER_LABELS={ancient:'古装',urban:'都市'};
const BUCKET='muse',LIST_BYTES=1024*1024,META_BYTES=256*1024,LIST_PAGE=128,LIST_PAGES=8,CONCURRENCY=6;
const UNSAFE=/[\\?#%:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u,ID=/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/,IMAGE=/\.(?:png|jpe?g|webp)$/iu;
const STATUS={pending_review:'待审核',approved:'已通过',rejected:'已驳回'};
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const text=value=>typeof value==='string'&&value.trim()?value:null;

/**
 * The image URL of a key the reader produced.
 * @param {string} key Object key inside one of the two prefixes.
 * @param {string} [revision] Revision from the TOS object listing.
 * @returns {string} https URL on the bucket's origin.
 */
export const characterImageUrl=(key,revision)=>CHARACTER_ORIGIN+'/'+key.split('/').map(encodeURIComponent).join('/')+
 (revision?'?'+new URLSearchParams({v:revision}):'');

/**
 * Combine imported row layout with the public character catalog. Completed prefixes determine membership.
 * During incomplete reads, preserve the previously observed entries for that prefix.
 * @param {ReturnType<typeof createCharacterSource>|undefined} source Reader of the reviewed public object prefixes.
 * @returns {(imported:object[])=>Promise<{rows:object[],notice:string}>} Assemble the table from current images and the supplied groups.
 */
export function createCharacterLibraryReader(source){
 const snapshots=new Map();
 let pending;
 async function readPrefix(collection,prefix){
  const observed=new Map();
  const signal=AbortSignal.timeout(15_000);
  let from=0,incomplete=false;
  try{
   do{
    const page=await source.page(collection,{from,limit:60,signal});
    for(const item of page.items)observed.set(prefix+item.id+'/metadata.json',item);
    incomplete ||= page.truncated;
    const next=page.next;
    if(next!==null&&(signal.aborted||!Number.isSafeInteger(next)||next<=from||next>=LIST_PAGE*LIST_PAGES||next>=page.total)){
     incomplete=true;
     break;
    }
    from=next;
   }while(from!==null);
  }catch(error){
   if(error?.name!=='SourceError')throw error;
   incomplete=true;
  }
  const previous=snapshots.get(prefix);
  const items=incomplete && previous?new Map([...previous.items,...observed]):observed;
  const snapshot={prefix,items,incomplete,hasComplete:!incomplete || Boolean(previous?.hasComplete)};
  snapshots.set(prefix,snapshot);
  return snapshot;
 }
 return async function readLibrary(imported){
  if(!source)return {rows:imported,notice:''};
  pending??=Promise.all(Object.entries(CHARACTER_PREFIXES).map(([collection,prefix])=>readPrefix(collection,prefix)))
   .finally(()=>{pending=undefined;});
  const catalogs=await pending;
  const live=new Map(catalogs.flatMap(catalog=>[...catalog.items]));
  const grouped=new Set();
  const rows=[];
  for(const row of imported){
   const images=[],tags=new Set();
   let keepLocalTags=false;
   for(const image of row.images){
    const item=live.get(image.sourceKey);
    if(item){
     images.push({url:characterImageUrl(item.imageKey,item.imageRevision),label:image.label});
     item.tags.forEach(tag=>tags.add(tag));
     grouped.add(image.sourceKey);
    }else{
     const catalog=image.sourceKey && catalogs.find(entry=>image.sourceKey.startsWith(entry.prefix));
     if(catalog?.hasComplete || !image.url)continue;
     images.push(image);
     keepLocalTags=true;
    }
   }
   if(row.images.length && !images.length)continue;
   if(keepLocalTags || !row.images.length)row.tags.forEach(tag=>tags.add(tag));
   rows.push({...row,images,tags:[...tags]});
  }
  for(const [key,item] of live){
   if(grouped.has(key))continue;
   const url=characterImageUrl(item.imageKey,item.imageRevision);
   rows.push({id:item.imageKey,tags:[...new Set([...item.tags,...item.era,item.style].filter(Boolean))],
    images:[{url,label:item.id}],text:[item.id,item.category,item.gender,...item.appearance,item.status].filter(Boolean).join(' · '),notes:[]});
  }
  return {rows,notice:catalogs.some(catalog=>catalog.incomplete)?'部分资产记录未能读取，已保留上次可用图片。':''};
 };
}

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
 * @returns {{page:(collection:'ancient'|'urban',options?:{from?:number,limit?:number,signal?:AbortSignal})=>Promise<{items:object[],total:number,from:number,next:number|null,truncated:boolean}>}} Reader.
 */
export function createCharacterSource({fetch:request=globalThis.fetch,now=Date.now,timeoutMs=12_000,deadlineMs=15_000,ttlMs=30_000,failTtlMs=30_000}={}){
 const lists=new Map(),metas=new Map(),pending=new Map();
 // One cache for listings and metadata: values and failures keep their time, and a call already under way is shared.
 const cached=(map,id,load,versioned=false)=>{
  const hit=map.get(id),at=now();
  if(hit&&at-hit.at<(hit.error?failTtlMs:versioned&&hit.value!==null?Infinity:ttlMs)){if(hit.error)throw hit.error;return hit.value;}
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
  const prefix=CHARACTER_PREFIXES[collection],metadata=new Map(),images=new Map();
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
    if(rest.length!==2||!ID.test(rest[0])||!Number.isSafeInteger(item.Size)||item.Size<0)continue;
    const revision=typeof item.ETag==='string'&&item.ETag.length<=256&&item.ETag?item.ETag
     :typeof item.LastModified==='string'&&item.LastModified.length<=64&&item.LastModified?item.LastModified+'/'+item.Size:undefined;
    if(rest[1]==='metadata.json'&&item.Size<=META_BYTES)metadata.set(key,revision);
    if(IMAGE.test(rest[1]))images.set(key,revision);
   }
   const next=value.NextContinuationToken;
   if(!value.IsTruncated){cursor=undefined;break;}
   if(typeof next!=='string'||!next||next.length>2048||next===cursor||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(next))throw new SourceError('bad_response',200);
   cursor=next;
   if(pageNumber===LIST_PAGES-1)truncated=true;
  }
  return {keys:[...metadata.keys()].sort(),metadata,images,truncated:truncated&&cursor!==undefined};
 }
 return {
  /**
   * One page of character metadata. A complete listing also omits characters whose named image is absent.
   * @param {'ancient'|'urban'} collection Which prefix.
   * @param {{from?:number,limit?:number,signal?:AbortSignal}} [options] Offset into the sorted list, page size (at most 60), and optional overall deadline.
   * @returns {Promise<{items:object[],total:number,from:number,next:number|null,truncated:boolean}>} Characters, how many there are, the next offset, and whether the listing was cut at the page bound.
   */
  async page(collection,{from=0,limit=24,signal:overall}={}){
   if(!Object.hasOwn(CHARACTER_PREFIXES,collection))throw new SourceError('invalid');
   const start=Number.isSafeInteger(from)&&from>0?Math.min(from,100_000):0,size=Number.isSafeInteger(limit)&&limit>0?Math.min(limit,60):24;
   const deadline=AbortSignal.timeout(deadlineMs),prefix=CHARACTER_PREFIXES[collection];
   const signal=overall?AbortSignal.any([overall,deadline]):deadline;
   const listing=await cached(lists,collection,()=>keysOf(collection,signal));
   const wanted=listing.keys.slice(start,start+size),items=[];
   for(let at=0;at<wanted.length;at+=CONCURRENCY){
    const found=await Promise.all(wanted.slice(at,at+CONCURRENCY).map(key=>{
     const revision=listing.metadata.get(key);
     return cached(metas,key+'\0'+(revision??''),async()=>{
      const body=await get(characterImageUrl(key,revision),META_BYTES,signal);
      return body===null?null:parseCharacter(body,prefix,key);
     },Boolean(revision));
    }));
    for(const item of found){
     if(item&&(listing.truncated||listing.images.has(item.imageKey)))items.push({...item,imageRevision:listing.images.get(item.imageKey)});
    }
   }
   if(metas.size>2000)for(const [key,entry] of metas)if(now()-entry.at>=ttlMs)metas.delete(key);
   const end=start+wanted.length;
   return {items,total:listing.keys.length,from:start,next:end<listing.keys.length?end:null,truncated:listing.truncated};
  },
 };
}
