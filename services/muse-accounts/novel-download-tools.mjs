/** Novel tools on the existing authenticated MCP door; source access and job ownership belong to muse-download. */
import {request} from 'node:http';
import {isAbsolute} from 'node:path';
import {refuse} from './gen-mcp.mjs';

/** Explicit download consent, independent of drama and read permissions. */
export const NOVEL_DOWNLOAD_SCOPE='novel.use';
/** Instructions served only after the private service advertises the supported novel API. */
export const NOVEL_DOWNLOAD_NOTE='小说下载（novel_）：仅能搜索服务维护方配置并授权的离线书目，可临时取件；不查公司知识、不接七猫，也不更新数据站书架，data_station_novel 仍是独立的库内工具。先按书名/作者搜索，让用户选准一本，再用返回的 bookId 查目录或下载，不自动选第一本。目录分页带 catalog_sha256；目录变化要从第一页重读。已有版本以本次目录摘要为准，连载更新可由用户决定再取。下载的 request_id 对同一次操作始终不变，断线后用同键同参数重试，不自动换键重开。只有 state:done 且 complete 和 downloadVerified 都为 true 才交付，范围仅是本次核对的授权目录，bookFinished:null 不能说作者已完结。失败、拒绝或 interrupted 不自动重试；stop 返回 done 表示先已完成。取件链接是短时私密 bearer，持链接者在有效期可读，勿公开或记入日志/缓存。';
const MAX_ANSWER=8*1024*1024;
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const hash=value=>typeof value==='string'&&/^[0-9a-f]{64}$/u.test(value);
const text=(value,max=512)=>typeof value==='string'&&value.length<=max&&!/[\p{Cc}\p{Cs}]/u.test(value);
const number=value=>Number.isSafeInteger(value)&&value>=0;
const bookId=value=>typeof value==='string'&&/^\d{10,24}$/u.test(value);
const jobId=value=>typeof value==='string'&&/^novel-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(value);
const STATES=['queued','running','done','failed','refused','stopped','interrupted','expired'];
const FAILED=new Set(['failed','refused','interrupted','expired']);
const REASONS=Object.freeze({
 invalid_request:'参数不正确，请使用搜索返回的书籍标识和本次请求需要的参数。',
 not_found:'没有找到这条本人任务。',novels_disabled:'小说下载未启用，请联系服务维护者。',
 busy:'小说服务已到资源上限，请稍后再提交。',idempotency_conflict:'这个请求编号已用于不同参数，请核对原请求，不能改写重试请求。',
 not_ready:'这条任务目前没有可领取的完整文件。',expired:'文件已不可领取，请向用户说明后再决定是否重新提交。',
 source_refused:'来源已拒绝服务请求，本次工作已停止，不自动重试；冷却结束后须由用户重新明确请求。',
 authorization_required:'这本书要求额外授权或付费，服务不会继续尝试。',
 catalog_changed:'目录已变化，请从第一页重新核对；未交付过时或缺章文件。',
 invalid_catalog:'来源目录未通过校验，没有交付正文。',invalid_download:'TXT 或逐章收据未通过校验，没有交付正文。',
 source_failed:'来源读取未成功，没有交付正文，不自动重试。',internal_error:'小说服务处理失败，请联系维护者。',
 missing_runtime:'小说运行时不可用，请联系服务维护者。',cancelled:'任务已停止，没有发布部分正文。',
 interrupted:'服务曾中断，未完成任务不会自动续传。',cleanup_failed:'任务未成功，暂存文件清理未确认，请联系维护者。',
});
const unavailable=()=>refuse('novel_unavailable','小说服务暂时不可用，请稍后查询；不要自动重开下载任务。');

// Fixed local paths only. No user-controlled URL, redirect, retry, payload logging or result cache.
function exchange(socket,route,body,timeoutMs){
 return new Promise((resolve,reject)=>{
  const data=body===undefined?undefined:JSON.stringify(body);
  const sent=request({socketPath:socket,path:route,method:data===undefined?'GET':'POST',signal:AbortSignal.timeout(timeoutMs),
   headers:data===undefined?{}:{'content-type':'application/json','content-length':Buffer.byteLength(data)}},answer=>{
   const parts=[];let bytes=0;
   answer.on('data',part=>{bytes+=part.length;if(bytes>MAX_ANSWER){sent.destroy(Error('answer too large'));return;}parts.push(part);});
   answer.on('error',reject);
   answer.on('end',()=>{let value;try{value=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{value=null;}
    if(plain(value))resolve({status:answer.statusCode,value});else reject(Error('invalid service answer'));});
  });
  sent.on('error',reject);sent.end(data);
 });
}

function bibliographic(value,partial=false){
 if(!plain(value)||!bookId(value.bookId))throw unavailable();
 if(partial&&Object.keys(value).length===1)return {bookId:value.bookId};
 if(!text(value.title)||!value.title.trim()||!text(value.author)||!number(value.chapterCount)
   ||!(value.originalTitle===null||text(value.originalTitle)))throw unavailable();
 return {bookId:value.bookId,title:value.title,originalTitle:value.originalTitle,author:value.author,chapterCount:value.chapterCount,
  url:'https://fanqienovel.com/page/'+value.bookId};
}
function catalog(value){
 if(!plain(value)||!number(value.chapterCount)||!hash(value.sha256))throw unavailable();
 return {chapterCount:value.chapterCount,sha256:value.sha256};
}
function artifact(value){
 if(!plain(value)||!number(value.bytes)||!value.bytes||!hash(value.sha256)||!number(value.expires_at))throw unavailable();
 return {bytes:value.bytes,sha256:value.sha256,expires_at:value.expires_at};
}
function scope(value,complete){
 if(value.scope!=='current-published-directory'||value.bookFinished!==null||value.complete!==complete||value.downloadVerified!==complete)throw unavailable();
 return {scope:value.scope,bookFinished:null,complete,downloadVerified:complete};
}
function publicJob(value){
 if(!jobId(value.job_id)||!STATES.includes(value.state)||!number(value.created_at)||!number(value.updated_at))throw unavailable();
 const done=value.state==='done';
 const result={ok:true,job_id:value.job_id,state:value.state,book:bibliographic(value.book,true),created_at:value.created_at,updated_at:value.updated_at,
  ...scope(value,done),...value.catalog===undefined?{}:{catalog:catalog(value.catalog)},...done?{artifact:artifact(value.artifact)}:{}};
 if(value.code!==undefined){if(!Object.hasOwn(REASONS,value.code))throw unavailable();result.code=value.code;result.reason=REASONS[value.code];}
 if(FAILED.has(value.state))throw refuse(result.code??value.state,result.reason??'任务未成功，没有交付完整文件。',result);
 return result;
}
function publicAnswer(operation,value,args){
 if(value.ok!==true)throw unavailable();
 if(operation==='search'){
  if(!Array.isArray(value.items)||value.items.length>100000||typeof value.hasMore!=='boolean'
    ||(value.hasMore? !text(value.nextPassback,4096)||!value.nextPassback:value.nextPassback!==null))throw unavailable();
  return {ok:true,items:value.items.map(item=>bibliographic(item)),hasMore:value.hasMore,nextPassback:value.nextPassback};
 }
 if(operation==='info'){
  const meta=catalog(value.catalog),book=bibliographic(value.book),page=value.page;
  if(!plain(page)||!number(page.offset)||!number(page.limit)||!page.limit||!Array.isArray(value.chapters)||value.chapters.length>page.limit
    ||!(page.nextOffset===null||number(page.nextOffset)&&page.nextOffset===page.offset+page.limit)
    ||page.offset!== (args.offset??0)||value.chapters.some((chapter,index)=>!plain(chapter)||chapter.index!==page.offset+index+1||!bookId(chapter.itemId)||!text(chapter.title))
    ||book.bookId!==args.bookId||book.chapterCount!==meta.chapterCount||page.offset+value.chapters.length>meta.chapterCount)throw unavailable();
  return {ok:true,book,catalog:meta,chapters:value.chapters.map(({index,itemId,title})=>({index,itemId,title})),
   page:{offset:page.offset,limit:page.limit,nextOffset:page.nextOffset},...scope(value,false)};
 }
 if(operation==='links'){
  if(value.job_id!==args.job_id||!Array.isArray(value.items)||value.items.length!==1)throw unavailable();
  const items=value.items.map(item=>{
   if(!plain(item)||!bookId(item.bookId)||item.content_type!=='text/plain; charset=utf-8'||typeof item.url!=='string'||item.url.length>16384)throw unavailable();
   let url;try{url=new URL(item.url);}catch{throw unavailable();}
   if(!['https:','http:'].includes(url.protocol)||url.username||url.password)throw unavailable();
   return {bookId:item.bookId,url:item.url,...artifact(item),content_type:item.content_type};
  });
  return {ok:true,job_id:value.job_id,items};
 }
 if(args.job_id!==undefined&&value.job_id!==args.job_id||args.bookId!==undefined&&value.book?.bookId!==args.bookId)throw unavailable();
 return publicJob(value);
}

const HASH={type:'string',pattern:'^[0-9a-f]{64}$',minLength:64,maxLength:64};
const ID={type:'string',pattern:'^[0-9]{10,24}$',minLength:10,maxLength:24,description:'搜索结果中的 bookId，不让用户手填编号'};
const JOB={type:'string',pattern:'^novel-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',minLength:42,maxLength:42,description:'novel_download 返回的本人 job_id'};
const SELECT={book_id:ID,url:{type:'string',minLength:1,maxLength:2048,description:'已有的 https://fanqienovel.com/page/数字 官方书页；与 book_id 二选一'}};
const READ={readOnlyHint:true,openWorldHint:false};

/**
 * Resolve deployment options without opening a connection or asking a user for service credentials.
 * @param {object} env Gateway environment.
 * @returns {{socket?:string,timeoutMs:number}} Private socket and one-call deadline.
 */
export function resolveNovelMcpOptions(env){
 const socket=env.MUSE_DOWNLOAD_SOCKET||undefined,value=env.MUSE_NOVEL_MCP_TIMEOUT_MS;
 const timeoutMs=value===undefined?60000:Number(value);
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>120000)throw Error('MUSE_NOVEL_MCP_TIMEOUT_MS must be 100 to 120000');
 if(socket!==undefined&&(typeof socket!=='string'||!isAbsolute(socket)||Buffer.byteLength(socket)>100))throw Error('MUSE_DOWNLOAD_SOCKET must be an absolute path of at most 100 bytes');
 return {socket,timeoutMs};
}

/**
 * Discover the versioned novel API locally and contribute six fixed-source tools only when enabled with chapter paging.
 * Discovery is at gateway startup; old, missing or disabled services contribute no tools. A later call never retries a
 * source or invents a new request key. Transport uncertainty on submit/stop is explicit; the service owns completion.
 * @param {{socket?:string,timeoutMs?:number,localRequest?:Function}} options Private download socket and deadline in milliseconds.
 * @returns {Promise<{tools:object[],note:string,scope:string,status:string}>} Contribution for openAgentDoor.
 */
export async function openNovelDownloadTools({socket,timeoutMs=60000,localRequest}={}){
 const options=resolveNovelMcpOptions({MUSE_DOWNLOAD_SOCKET:socket,MUSE_NOVEL_MCP_TIMEOUT_MS:timeoutMs});
 const empty=status=>({tools:[],note:'',scope:NOVEL_DOWNLOAD_SCOPE,status});
 if(localRequest!==undefined&&(socket||typeof localRequest!=='function'))throw Error('Choose one private download transport');
 if(!options.socket&&!localRequest)return empty('disabled');
 const call=localRequest??((path,input)=>exchange(socket,path,input,timeoutMs));
 let discovered;
 try{discovered=await call('/v1/status');}catch{return empty('unavailable');}
 const capability=discovered.value.capabilities?.novels;
 if(discovered.status!==200||!plain(capability)||capability.version!==1)return empty('unsupported');
 if(capability.enabled!==true)return empty('disabled');
 if(capability.chapterPagination!==true)return empty('unsupported');
 async function forward(operation,input,{account}){
  const args={...input};
  if(['info','submit'].includes(operation)){
   if(Object.hasOwn(args,'book_id')===Object.hasOwn(args,'url'))throw refuse('invalid_request','book_id 与官方 url 必须只给一个。');
   if(args.url!==undefined){
    let url;try{url=new URL(args.url);}catch{throw refuse('invalid_request','请提供有效的官方书页。');}
    const match=/^\/page\/(\d{10,24})\/?$/u.exec(url.pathname);
    if(url.protocol!=='https:'||url.hostname!=='fanqienovel.com'||url.port||url.username||url.password||!match)throw refuse('invalid_request','只支持番茄官方书页，不访问任意地址。');
    args.bookId=match[1];delete args.url;
   }else{args.bookId=args.book_id;delete args.book_id;}
   if(operation==='info'&&(args.offset??0)>0&&args.catalog_sha256===undefined)throw refuse('invalid_request','续读目录请带上一页的 catalog.sha256。');
  }
  let response;
  try{response=await call('/v1/novels/'+operation,{...args,account:{id:account.id}});}catch{
   if(operation==='submit')throw refuse('novel_outcome_unknown','下载请求的结果未确认，请保留相同 request_id 和参数重试，不能自动换键重开。');
   if(operation==='stop')throw refuse('novel_stop_unconfirmed','尚未确认任务已停止，请先查 novel_job，不能报已取消。');
   throw unavailable();
  }
  const {status,value}=response;
  if(status===200&&value.ok===true)return publicAnswer(operation,value,args);
  if(status>=400&&status<=599&&Object.hasOwn(REASONS,value.code))throw refuse(value.code,REASONS[value.code]);
  if(operation==='submit')throw refuse('novel_outcome_unknown','下载请求的结果未确认，请保留相同 request_id 和参数重试，不能自动换键重开。');
  if(operation==='stop')throw refuse('novel_stop_unconfirmed','尚未确认任务已停止，请先查 novel_job，不能报已取消。');
  throw unavailable();
 }
 const tool=(name,title,description,operation,properties,required=[],annotations=READ,select=false)=>({name,title,description,scope:NOVEL_DOWNLOAD_SCOPE,annotations,
  inputSchema:{type:'object',additionalProperties:false,properties,...required.length?{required}:{},...select?{oneOf:[{required:['book_id']},{required:['url']}]}:{}},run:(args,context)=>forward(operation,args,context)});
 return {scope:NOVEL_DOWNLOAD_SCOPE,note:NOVEL_DOWNLOAD_NOTE,status:'enabled',tools:[
  tool('novel_search','搜索小说','按书名或作者查可合法获取的小说候选，返回书名、作者与 bookId。重名让用户选准一本，不自动选择第一项。hasMore 为 true 时把 nextPassback 原样作为 passback 翻页；没有候选不等于正文可下载。','search',{
   query:{type:'string',minLength:1,maxLength:256,description:'书名或作者，最多 256 个字'},author:{type:'string',minLength:1,maxLength:256,description:'可选，作者名精确匹配'},
   passback:{type:'string',minLength:1,maxLength:4096,description:'上一页的 nextPassback，原样传回'}},['query'],{...READ,openWorldHint:true}),
  tool('novel_info','查看小说目录','查看选定小说的书目和有界章节目录。page.nextOffset 不为空时传 offset 和 catalog_sha256 续读；catalog_changed 要从第一页重读。目录可读不等于正文已下载，也不代表作者完结。','info',{
   ...SELECT,offset:{type:'integer',minimum:0,description:'上一页 page.nextOffset，第一页省略'},limit:{type:'integer',minimum:1,maximum:1000,description:'一页章数，受服务配置上限约束；省略用服务默认'},
   catalog_sha256:{...HASH,description:'续读时必填上一页 catalog.sha256，防止混用不同目录'}},[],{...READ,openWorldHint:true},true),
  tool('novel_download','下载选定小说','提交一本已选准且可合法获取的小说，马上返回本人任务；不按标题自动下载，不解锁或绕过限制。request_id 对同一次操作始终保留，断线重试用同键同参数。expected_catalog_sha256 取自目录。只有 done、complete:true、downloadVerified:true 表示当前已发布目录齐全，bookFinished:null 不表示全书完结。失败后不自动换键重提。','submit',{
   ...SELECT,request_id:{type:'string',minLength:1,maxLength:128,pattern:'^[A-Za-z0-9_-]{1,128}$',description:'调用方为这一次下载生成并保留的请求键，同次重试绝不改变'},
   expected_catalog_sha256:{...HASH,description:'刚核对的目录 sha256；目录变化则拒绝交付'}},['request_id'],{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:true},true),
  tool('novel_job','查看我的小说任务','查看本人的小说任务。queued/running 还未完成；failed/refused/stopped/interrupted/expired 都不能报下载成功。done 必须同时有 complete、downloadVerified 和文件大小/sha256。bookFinished:null 不能报作者完结。服务中断不会自动重提。','job',{job_id:JOB},['job_id']),
  tool('novel_links','领取小说 TXT','仅给本人已完成且仍保留的小说开短时 TXT 链接，附大小、SHA-256 与到期时间。任何持链接者在有效期可取件，别公开、记日志或缓存；过期可按本人权限重新领，勿自动重下。非 done 不发部分结果。','links',{
   job_id:JOB,ttl_sec:{type:'integer',minimum:1,maximum:3600,description:'有效秒数，默认由服务配置（300 秒），最长受服务配置约束且不超过文件保留期'}},['job_id']),
  tool('novel_stop','停止我的小说任务','请求停止本人任务并等待服务确认。返回 stopped 才表示停下，返回 done 表示此前已完成，不能说已取消；请求超时先查询任务。取消不发布部分正文。','stop',{job_id:JOB},['job_id'],{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}),
 ]};
}
