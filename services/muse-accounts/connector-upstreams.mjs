/** Fixed calls to the two connector upstreams with a person's own token.
 * nexus (RuoYi `finder` module) answers drama ad spend, per day or summed over a range; 剧壳 (the drama-shell FastAPI service)
 * answers drama search, script file lists and signed file links, and takes the control calls of an upload (`shellWrite`:
 * who am I, create a drama, read one, list its files, presign, register, instant upload, multipart init/complete/abort).
 * No other path or method is reachable: nothing deletes, renames or edits, and file bytes never pass through here.
 * A refusal throws {@link ConnectorUpstreamError} whose kind is `unauthorized`, `not_found` or `failed`; no upstream text
 * leaves this module.
 */

/** Upstream failure with a fixed kind. */
export class ConnectorUpstreamError extends Error{
 /** @param {'unauthorized'|'not_found'|'failed'} kind Fixed kind. @param {number|null} status Upstream HTTP status when one arrived. */
 constructor(kind,status=null){super('connector upstream '+kind);this.kind=kind;this.status=status;}
}

const text=(value,limit)=>typeof value==='string'?value.slice(0,limit):typeof value==='number'&&Number.isFinite(value)?String(value).slice(0,limit):'';
const amount=value=>{const number=typeof value==='number'?value:typeof value==='string'&&value.trim()?Number(value):0;return Number.isFinite(number)?number:0;};
const optionalText=(value,limit)=>typeof value==='string'&&value.length?value.slice(0,limit):null;
const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;

/** Create the upstream readers.
 * @param {object} options `bases` (`{nexus, 'drama-shell'}`, no trailing slash, read at every call so a startup https check can
 *  switch them) or `nexusBase` and `shellBase`; `timeoutMs`, `maxBytes` per reply, optional `fetch`, `pageSize` and `maxPages` for nexus.
 * @returns {object} `nexus.test|day|cumulative`, `shell.test|search|scripts|fileUrl` and `shellWrite.*`; each resolves with the mapped value and the reply bytes read.
 */
export function createConnectorUpstreams({bases:given,nexusBase,shellBase,timeoutMs=30000,maxBytes=16*1024*1024,fetch:fetcher=globalThis.fetch,pageSize=1000,maxPages=200}){
 const bases=given??{nexus:nexusBase,'drama-shell':shellBase};
 async function call(url,{token,method='GET',body,signal}){
  let response;
  try{
   response=await fetcher(url,{method,redirect:'manual',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs),
    headers:{authorization:'Bearer '+token,accept:'application/json',...body===undefined?{}:{'content-type':'application/json;charset=utf-8'}},
    ...body===undefined?{}:{body:JSON.stringify(body)}});
  }catch(error){throw new ConnectorUpstreamError('failed');}
  const declared=Number(response.headers.get('content-length'));
  if(Number.isFinite(declared)&&declared>maxBytes){await response.body?.cancel();throw new ConnectorUpstreamError('failed',response.status);}
  let bytes;try{bytes=new Uint8Array(await response.arrayBuffer());}catch(error){throw new ConnectorUpstreamError('failed',response.status);}
  if(bytes.byteLength>maxBytes)throw new ConnectorUpstreamError('failed',response.status);
  if(response.status===401)throw new ConnectorUpstreamError('unauthorized',401);
  if(response.status===404)throw new ConnectorUpstreamError('not_found',404);
  if(response.status<200||response.status>=300)throw new ConnectorUpstreamError('failed',response.status);
  let value;try{value=JSON.parse(new TextDecoder().decode(bytes));}catch(error){throw new ConnectorUpstreamError('failed',response.status);}
  return {value,bytes:bytes.byteLength};
 }
 // RuoYi answers a lapsed token with HTTP 200 and `code: 401`.
 function ruoyi(result){
  const code=result.value?.code;
  if(code===401)throw new ConnectorUpstreamError('unauthorized',200);
  if(code!==200&&code!==undefined)throw new ConnectorUpstreamError('failed',200);
  return result;
 }
 const nexus={
  async test(token,{signal}={}){const result=ruoyi(await call(bases.nexus+'/getInfo',{token,signal}));return {value:null,bytes:result.bytes};},
  /** Every drama's spend on one date, read page by page, checked against nexus' own summary. */
  async day(token,date,{signal}={}){
   const rows=[];let bytes=0;
   for(let page=1;;page++){
    if(page>maxPages)throw new ConnectorUpstreamError('failed');
    const query=new URLSearchParams({pageNum:String(page),pageSize:String(pageSize),orderByColumn:'all_expend',isAsc:'descending'});
    const result=ruoyi(await call(bases.nexus+'/finder/dramaExpend/list?'+query,{token,method:'POST',body:{dateStart:date,dateEnd:date},signal}));
    bytes+=result.bytes;
    const chunk=Array.isArray(result.value?.rows)?result.value.rows:[],total=Number(result.value?.total);
    for(const item of chunk)rows.push({drama:text(item?.dramaName,200),online:text(item?.onlineName,200),type:text(item?.dramaType,200),
     total:amount(item?.allExpend),sphd:amount(item?.sphDExpend),sphmp:amount(item?.sphMpExpend),sphgx:amount(item?.sphGxExpend),adq:amount(item?.adqExpend),jl:amount(item?.jlExpend)});
    if(!chunk.length||!Number.isFinite(total)||rows.length>=total)break;
   }
   let summary=null;
   try{
    const result=ruoyi(await call(bases.nexus+'/finder/dramaExpend/summary',{token,method:'POST',body:{dateStart:date,dateEnd:date},signal}));bytes+=result.bytes;
    const data=result.value?.data??result.value;
    const reported=[data?.allExpend,data?.all_expend,data?.total].map(value=>typeof value==='string'&&value.trim()?Number(value):value).find(value=>typeof value==='number'&&Number.isFinite(value));
    const detail=Math.round(rows.reduce((sum,row)=>sum+row.total,0)*10000)/10000;
    summary=reported===undefined?{matches:null,detail_total:detail,summary_total:null}:{matches:Math.abs(detail-reported)<0.01,detail_total:detail,summary_total:reported};
   }catch(error){if(error instanceof ConnectorUpstreamError&&error.kind==='unauthorized')throw error;summary=null;}
   return {value:{rows,summary},bytes};
  },
  /** Each drama's spend summed over an inclusive date range, read page by page (the 剧壳 import reads launch to yesterday).
   * A read that ends with fewer rows than nexus' own total fails, so a short answer never replaces a complete one.
   */
  async cumulative(token,{from,to},{signal}={}){
   const rows=[];let bytes=0;
   for(let page=1;;page++){
    if(page>maxPages)throw new ConnectorUpstreamError('failed');
    const query=new URLSearchParams({pageNum:String(page),pageSize:String(pageSize),orderByColumn:'all_expend',isAsc:'descending'});
    const result=ruoyi(await call(bases.nexus+'/finder/dramaExpend/list?'+query,{token,method:'POST',body:{dateStart:from,dateEnd:to},signal}));
    bytes+=result.bytes;
    const chunk=Array.isArray(result.value?.rows)?result.value.rows:[],total=Number(result.value?.total);
    for(const item of chunk)rows.push({drama:text(item?.dramaName,200),online:text(item?.onlineName,200),type:text(item?.dramaType,200),total:amount(item?.allExpend)});
    if(!chunk.length&&Number.isFinite(total)&&rows.length<total)throw new ConnectorUpstreamError('failed');
    if(!chunk.length||!Number.isFinite(total)||rows.length>=total)break;
   }
   return {value:{rows},bytes};
  },
 };
 const shell={
  async test(token,{signal}={}){const result=await call(bases['drama-shell']+'/dramas?page=1&page_size=1',{token,signal});return {value:null,bytes:result.bytes};},
  async search(token,keyword,page,{signal,pageSize:size=20}={}){
   const result=await call(bases['drama-shell']+'/dramas?'+new URLSearchParams({keyword,page:String(page),page_size:String(size)}),{token,signal});
   const items=(Array.isArray(result.value?.items)?result.value.items:[]).slice(0,200).map(item=>({
    id:Number.isSafeInteger(item?.id)&&item.id>=0?item.id:text(item?.id,64),name:text(item?.title,300),episodes:count(item?.episode_count),
    status:optionalText(item?.status,60),market:optionalText(item?.market,60),summary:optionalText(item?.profile,4000),
    group:optionalText(typeof item?.owner_group==='object'&&item?.owner_group?item.owner_group.name:item?.owner_group,200)}));
   const total=Number(result.value?.total);
   return {value:{items,page,has_more:Number.isFinite(total)?page*size<total:items.length===size},bytes:result.bytes};
  },
  async scripts(token,dramaId,{signal}={}){
   const result=await call(bases['drama-shell']+'/dramas/'+encodeURIComponent(dramaId)+'/files',{token,signal});
   const files=Array.isArray(result.value)?result.value:Array.isArray(result.value?.items)?result.value.items:[];
   const items=files.filter(file=>file?.resource_type==='script').slice(0,2000).map(file=>({
    id:Number.isSafeInteger(file?.id)&&file.id>=0?file.id:text(file?.id,64),name:text(file?.file_name,300),bytes:count(file?.file_size),episode:Number.isSafeInteger(file?.episode_no)?file.episode_no:null,
    md5:optionalText(file?.file_md5,64)}));
   return {value:{items},bytes:result.bytes};
  },
  async fileUrl(token,fileId,{signal}={}){
   const result=await call(bases['drama-shell']+'/files/'+encodeURIComponent(fileId)+'/url',{token,signal});
   const url=result.value?.url;
   if(typeof url!=='string'||url.length>8192||!/^https?:\/\//.test(url))throw new ConnectorUpstreamError('failed');
   const expires=result.value?.expires_at;
   return {value:{url,expires_at:typeof expires==='number'||typeof expires==='string'?expires:null},bytes:result.bytes};
  },
 };
 const groupOf=value=>typeof value==='object'&&value!==null?optionalText(value.name??value.title,200):optionalText(value,200);
 const fileOf=item=>({id:Number.isSafeInteger(item?.id)&&item.id>=0?item.id:text(item?.id,64),name:text(item?.file_name,300),resource_type:text(item?.resource_type,40),
  episode:Number.isSafeInteger(item?.episode_no)?item.episode_no:null,bytes:count(item?.file_size)??count(item?.size),md5:optionalText(item?.file_md5,64),status:optionalText(item?.status,40)});
 const dramaOf=item=>({id:Number.isSafeInteger(item?.id)&&item.id>=0?item.id:text(item?.id,64),title:text(item?.title,300),episodes:count(item?.episode_count),
  can_manage:item?.can_manage===true,group:groupOf(item?.owner_group),status:optionalText(item?.status,40)});
 const signed=value=>typeof value==='string'&&value.length<=8192&&/^https?:\/\//.test(value)?value:null;
 const at=drama=>bases['drama-shell']+'/dramas/'+encodeURIComponent(drama);
 const post=(url,token,body)=>call(url,{token,method:'POST',body});
 const shellWrite={
  // 剧壳's own front end reads `username`, `role` and `team` here; the person's group is not part of this answer.
  async me(token){const result=await call(bases['drama-shell']+'/auth/me',{token});const v=result.value;
   return {value:{name:optionalText(v?.username??v?.nickname??v?.name,100),role:optionalText(v?.role,40),team:optionalText(v?.team,100)},bytes:result.bytes};},
  async create(token,body){const result=await post(bases['drama-shell']+'/dramas',token,body);return {value:dramaOf(result.value),bytes:result.bytes};},
  async drama(token,drama){const result=await call(at(drama),{token});return {value:dramaOf(result.value),bytes:result.bytes};},
  async files(token,drama){const result=await call(at(drama)+'/files',{token});const list=Array.isArray(result.value)?result.value:Array.isArray(result.value?.items)?result.value.items:[];
   return {value:{items:list.slice(0,5000).map(fileOf)},bytes:result.bytes};},
  async presign(token,drama,body){const result=await post(at(drama)+'/files/presign-put',token,body);const v=result.value;
   const headers=v?.headers&&typeof v.headers==='object'?Object.fromEntries(Object.entries(v.headers).filter(([key,item])=>typeof item==='string'&&/^[A-Za-z0-9-]{1,64}$/.test(key)).slice(0,20)):{};
   const url=signed(v?.upload_url);if(!url&&v?.demo!==true)throw new ConnectorUpstreamError('failed');
   return {value:{upload_url:url,headers,object_key:text(v?.object_key,1000),demo:v?.demo===true},bytes:result.bytes};},
  async register(token,drama,body){const result=await post(at(drama)+'/files',token,body);return {value:fileOf(result.value),bytes:result.bytes};},
  async instant(token,drama,body){const result=await post(at(drama)+'/files/instant',token,body);
   return {value:{hit:result.value?.hit===true,file:result.value?.file?fileOf(result.value.file):null},bytes:result.bytes};},
  async multipartInit(token,drama,body){const result=await post(at(drama)+'/files/multipart/init',token,body);const v=result.value;
   const urls=Array.isArray(v?.part_urls)?v.part_urls.map(signed):[];
   if(!urls.length||urls.some(url=>url===null))throw new ConnectorUpstreamError('failed');
   return {value:{object_key:text(v?.object_key,1000),upload_id:text(v?.upload_id,1000),part_urls:urls},bytes:result.bytes};},
  async multipartComplete(token,drama,body){const result=await post(at(drama)+'/files/multipart/complete',token,body);return {value:fileOf(result.value),bytes:result.bytes};},
  async multipartAbort(token,drama,body){const result=await post(at(drama)+'/files/multipart/abort',token,body);return {value:{aborted:true},bytes:result.bytes};},
 };
 return {nexus,shell,shellWrite};
}

// A path per connector that answers JSON without a token (a 401 is fine), used only to see whether https works.
const PROBE_PATHS={nexus:'/getInfo','drama-shell':'/dramas?page=1&page_size=1'};

/** Whether a plain http connector base also works over https: one GET to its https form with certificate verification on and no
 * credential, which counts only when a JSON reply comes back. Never sends a token.
 * @param {string} connector Connector id.
 * @param {string} base The current http base.
 * @param {object} [options] Optional `fetch` and `timeoutMs` (default 8000).
 * @returns {Promise<{ok:boolean,base:string,why:string}>} The https base and whether it can replace the http one.
 */
export async function probeHttpsBase(connector,base,{fetch:fetcher=globalThis.fetch,timeoutMs=8000}={}){
 const secure=base.replace(/^http:\/\//,'https://');
 if(!base.startsWith('http://')||!PROBE_PATHS[connector])return {ok:false,base:secure,why:'not an http base'};
 try{
  const response=await fetcher(secure+PROBE_PATHS[connector],{method:'GET',redirect:'manual',headers:{accept:'application/json'},signal:AbortSignal.timeout(timeoutMs)});
  await response.body?.cancel();
  const json=/^application\/json\b/i.test(response.headers.get('content-type')??'');
  return json&&response.status<500?{ok:true,base:secure,why:'HTTP '+response.status+' JSON over verified TLS'}:{ok:false,base:secure,why:'HTTP '+response.status+(json?'':' without JSON')};
 }catch(error){
  const code=error?.cause?.code??error?.code??error?.name??'error';
  return {ok:false,base:secure,why:String(code).slice(0,60)};
 }
}
