/** Fixed read calls to the two connector upstreams with a person's own token.
 * nexus (RuoYi `finder` module) answers drama ad spend; 剧壳 (the drama-shell FastAPI service) answers drama search,
 * script file lists and signed file links. Only these reads exist: no other path, method or write is reachable.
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
 * @param {object} options `nexusBase` and `shellBase` (no trailing slash), `timeoutMs`, `maxBytes` per reply, optional `fetch`, `pageSize` and `maxPages` for nexus.
 * @returns {object} `nexus.test|day` and `shell.test|search|scripts|fileUrl`; each resolves with the mapped value and the reply bytes read.
 */
export function createConnectorUpstreams({nexusBase,shellBase,timeoutMs=30000,maxBytes=16*1024*1024,fetch:fetcher=globalThis.fetch,pageSize=1000,maxPages=200}){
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
  async test(token,{signal}={}){const result=ruoyi(await call(nexusBase+'/getInfo',{token,signal}));return {value:null,bytes:result.bytes};},
  /** Every drama's spend on one date, read page by page, checked against nexus' own summary. */
  async day(token,date,{signal}={}){
   const rows=[];let bytes=0;
   for(let page=1;;page++){
    if(page>maxPages)throw new ConnectorUpstreamError('failed');
    const query=new URLSearchParams({pageNum:String(page),pageSize:String(pageSize),orderByColumn:'all_expend',isAsc:'descending'});
    const result=ruoyi(await call(nexusBase+'/finder/dramaExpend/list?'+query,{token,method:'POST',body:{dateStart:date,dateEnd:date},signal}));
    bytes+=result.bytes;
    const chunk=Array.isArray(result.value?.rows)?result.value.rows:[],total=Number(result.value?.total);
    for(const item of chunk)rows.push({drama:text(item?.dramaName,200),online:text(item?.onlineName,200),type:text(item?.dramaType,200),
     total:amount(item?.allExpend),sphd:amount(item?.sphDExpend),sphmp:amount(item?.sphMpExpend),sphgx:amount(item?.sphGxExpend),adq:amount(item?.adqExpend),jl:amount(item?.jlExpend)});
    if(!chunk.length||!Number.isFinite(total)||rows.length>=total)break;
   }
   let summary=null;
   try{
    const result=ruoyi(await call(nexusBase+'/finder/dramaExpend/summary',{token,method:'POST',body:{dateStart:date,dateEnd:date},signal}));bytes+=result.bytes;
    const data=result.value?.data??result.value;
    const reported=[data?.allExpend,data?.all_expend,data?.total].map(value=>typeof value==='string'&&value.trim()?Number(value):value).find(value=>typeof value==='number'&&Number.isFinite(value));
    const detail=Math.round(rows.reduce((sum,row)=>sum+row.total,0)*10000)/10000;
    summary=reported===undefined?{matches:null,detail_total:detail,summary_total:null}:{matches:Math.abs(detail-reported)<0.01,detail_total:detail,summary_total:reported};
   }catch(error){if(error instanceof ConnectorUpstreamError&&error.kind==='unauthorized')throw error;summary=null;}
   return {value:{rows,summary},bytes};
  },
 };
 const shell={
  async test(token,{signal}={}){const result=await call(shellBase+'/dramas?page=1&page_size=1',{token,signal});return {value:null,bytes:result.bytes};},
  async search(token,keyword,page,{signal,pageSize:size=20}={}){
   const result=await call(shellBase+'/dramas?'+new URLSearchParams({keyword,page:String(page),page_size:String(size)}),{token,signal});
   const items=(Array.isArray(result.value?.items)?result.value.items:[]).slice(0,200).map(item=>({
    id:Number.isSafeInteger(item?.id)&&item.id>=0?item.id:text(item?.id,64),name:text(item?.title,300),episodes:count(item?.episode_count),
    status:optionalText(item?.status,60),market:optionalText(item?.market,60),summary:optionalText(item?.profile,4000),
    group:optionalText(typeof item?.owner_group==='object'&&item?.owner_group?item.owner_group.name:item?.owner_group,200)}));
   const total=Number(result.value?.total);
   return {value:{items,page,has_more:Number.isFinite(total)?page*size<total:items.length===size},bytes:result.bytes};
  },
  async scripts(token,dramaId,{signal}={}){
   const result=await call(shellBase+'/dramas/'+encodeURIComponent(dramaId)+'/files',{token,signal});
   const files=Array.isArray(result.value)?result.value:Array.isArray(result.value?.items)?result.value.items:[];
   const items=files.filter(file=>file?.resource_type==='script').slice(0,2000).map(file=>({
    id:Number.isSafeInteger(file?.id)&&file.id>=0?file.id:text(file?.id,64),name:text(file?.file_name,300),bytes:count(file?.file_size),episode:Number.isSafeInteger(file?.episode_no)?file.episode_no:null}));
   return {value:{items},bytes:result.bytes};
  },
  async fileUrl(token,fileId,{signal}={}){
   const result=await call(shellBase+'/files/'+encodeURIComponent(fileId)+'/url',{token,signal});
   const url=result.value?.url;
   if(typeof url!=='string'||url.length>8192||!/^https?:\/\//.test(url))throw new ConnectorUpstreamError('failed');
   const expires=result.value?.expires_at;
   return {value:{url,expires_at:typeof expires==='number'||typeof expires==='string'?expires:null},bytes:result.bytes};
  },
 };
 return {nexus,shell};
}
