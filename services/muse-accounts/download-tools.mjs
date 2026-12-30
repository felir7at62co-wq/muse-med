/**
 * Five Hongguo tools on the authenticated MCP door. The private service owns sources and job ownership; callers cannot
 * supply an account. A failed submit or stop after dispatch has an unknown result, so callers must query before retrying.
 * Discovery checks service presence, not source authorization or successful delivery.
 */
import {request} from 'node:http';
import {isAbsolute} from 'node:path';
import {refuse} from './gen-mcp.mjs';

/** The scope a connection needs for the download tools. */
export const DOWNLOAD_SCOPE='dl.use';
/** The paragraph the door adds to its instructions when these tools are on. */
export const DOWNLOAD_NOTE='还开放了红果短剧下载（dl_ 开头的工具，按人记用量）：dl_start 按剧名、红果编号或剧集页链接开一个下载任务，马上返回，不等下完；dl_job 看进度；dl_links 拿限时下载链接；dl_jobs 列出自己的任务；dl_stop 停掉一条。按剧名下载时，返回里的 series 是实际下的哪一部，要告诉用户；剧名对不上时不下载，返回 candidates，让用户挑一部，再用它的 series_id 调用。';
const TIMEOUT_MS=60000,MAX_ANSWER=8*1024*1024;
const UNAVAILABLE=['download_unavailable','下载服务暂时不可用，请过一会儿再试'];
const STATES=['queued','running','done','partial','refused','failed','stopped','interrupted'];
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);

/**
 * Read which download service carries Hongguo dramas. A deployment that runs dramas beside a separate novel service
 * names the drama one here; without it the shared `MUSE_DOWNLOAD_SOCKET` service is asked.
 * @param {object} env Gateway environment.
 * @returns {{socket?:string}} The private socket of the drama service, when the deployment names one.
 * @throws {Error} `MUSE_HONGGUO_DOWNLOAD_SOCKET` is not an absolute path of at most 100 bytes.
 */
export function resolveDownloadMcpOptions(env){
 const socket=env.MUSE_HONGGUO_DOWNLOAD_SOCKET||undefined;
 if(socket!==undefined&&(typeof socket!=='string'||!isAbsolute(socket)||Buffer.byteLength(socket)>100))throw Error('MUSE_HONGGUO_DOWNLOAD_SOCKET must be an absolute path of at most 100 bytes');
 return {socket};
}

// One request to the service: the status and the JSON object it answered. Rejects when the service cannot be reached,
// answers late, answers too much, or answers something that is not a JSON object.
function post(socketPath,name,body,timeoutMs){
 return new Promise((resolve,reject)=>{
  const text=JSON.stringify(body);
  const sent=request({socketPath,method:'POST',path:'/v1/'+name,headers:{'content-type':'application/json','content-length':Buffer.byteLength(text)},signal:AbortSignal.timeout(timeoutMs)},answer=>{
   const chunks=[];let size=0;
   answer.on('data',chunk=>{size+=chunk.length;if(size>MAX_ANSWER){sent.destroy(Error('answer too large'));return;}chunks.push(chunk);});
   answer.on('error',reject);
   answer.on('end',()=>{
    let value;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{value=null;}
    if(plain(value))resolve({status:answer.statusCode,value});else reject(Error('answer is not a JSON object'));
   });
  });
  sent.on('error',reject);
  sent.end(text);
 });
}

const EPISODES={type:'array',items:{type:'integer',minimum:1},minItems:1,maxItems:2000,uniqueItems:true};
const JOB_ID={type:'string',maxLength:80,description:'任务号，dl_start 或 dl_jobs 结果里的 job_id'};

/**
 * Create the download tools.
 * @param {{socket?:string, timeoutMs?:number, localRequest?:Function}} options Private Unix socket and timeout, or a server-owned test transport.
 * @returns {{tools:object[], note:string, scope:string}} The tools for `createGenMcp`, the paragraph for its instructions, and the scope they need.
 */
export function createDownloadTools({socket,timeoutMs=TIMEOUT_MS,localRequest}){
 if(!localRequest&&(typeof socket!=='string'||!socket.startsWith('/')))throw Error('The download tools need the absolute path of the download service socket');
 // `name` is the service's route. The person and the agent come from the connection, never from the arguments.
 async function forward(name,args,{account,agent}){
  const person={id:account.id};
  let answer;
  try{answer=await (localRequest?localRequest('/v1/'+name,{...args,account:person,client:'mcp',...agent?{agent}:{}}):post(socket,name,{...args,account:person,client:'mcp',...agent?{agent}:{}},timeoutMs));}
  catch{
   if(name==='start')throw refuse('download_outcome_unknown','提交结果未确认，请先查看自己的下载任务，不要直接重新提交。');
   if(name==='stop')throw refuse('download_stop_unconfirmed','停止结果未确认，请查询原任务。');
   throw refuse(...UNAVAILABLE);
  }
  const {status,value}=answer;
  if(status===200&&value.ok===true)return value;
  if(status>=400&&status<500&&typeof value.code==='string'&&/^[a-z_]{1,40}$/.test(value.code)&&typeof value.reason==='string'){
   const more={};
   if(Number.isSafeInteger(value.retry_after_sec)&&value.retry_after_sec>=0&&value.retry_after_sec<=86400)more.retry_after_sec=value.retry_after_sec;
   if(Array.isArray(value.candidates))more.candidates=value.candidates.slice(0,50).filter(item=>typeof item?.series_id==='string'&&/^\d{1,40}$/.test(item.series_id)&&typeof item.title==='string'&&item.title.length<=200).map(({series_id,title,episodes})=>({series_id,title,...Number.isSafeInteger(episodes)&&episodes>=0?{episodes}:{}}));
   throw refuse(value.code,value.reason.slice(0,1000),more);
  }
  if(name==='start')throw refuse('download_outcome_unknown','提交结果未确认，请先查看自己的下载任务，不要直接重新提交。');
  if(name==='stop')throw refuse('download_stop_unconfirmed','停止结果未确认，请查询原任务。');
  throw refuse(...UNAVAILABLE);
 }
 const tool=(name,route,title,annotations,description,required,properties)=>({name,title,description,annotations,scope:DOWNLOAD_SCOPE,
  inputSchema:{type:'object',additionalProperties:false,...required.length?{required}:{},properties},run:(args,context)=>forward(route,args,context)});
 const READS={readOnlyHint:true,openWorldHint:false};
 return {scope:DOWNLOAD_SCOPE,note:DOWNLOAD_NOTE,tools:[
  tool('dl_start','start','下载一部红果短剧',{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:true},
   '在 Muse 服务器上下载一部红果短剧。title（剧名）、series_id（红果剧集编号）、url（红果剧集页链接）三样只给一样；省略 episodes 会请求全集，也可指定集号。请只下载有权使用的内容。马上返回任务，不等下载完；之后用 dl_job 看进度，用 dl_links 拿限时链接。剧名只有和红果上恰好一部剧完全一样才会下载，返回里的 series 说明下的是哪一部，请告诉用户；对不上时不下载，返回 candidates（每项有 series_id、title、episodes），请让用户挑一部，再用它的 series_id 调用。相同剧号和清晰度下仍在缓存的集可以复用。按人记用量。返回 search_pending 时搜索还在进行，过十几秒用同样的参数再调一次；返回 search_refused 或 search_paused 时红果暂时拒绝了我们的服务器，不要马上重试，把 reason 告诉用户。',
   [],{
    title:{type:'string',maxLength:100,description:'剧名，要和红果上的名字完全一样，最多 100 个字'},
    series_id:{type:'string',maxLength:30,description:'红果剧集编号，一串数字'},
    url:{type:'string',maxLength:2048,description:'hongguoduanju.com 或 www.hongguoduanju.com 上的 /detail?series_id=剧号 或 /player/剧号 链接'},
    episodes:{...EPISODES,description:'要下载的集号列表，例如 [1,2,3]，正整数、不重复，最多 2000 个；不填是全部'},
    quality:{type:'string',enum:['auto','720p','1080p'],description:'清晰度：auto、720p 或 1080p，不填是 auto'},
    pages:{type:'integer',minimum:1,maximum:3,description:'按剧名找时，第一页没有完全同名的剧，最多再往后读到第几页搜索结果，1 到 3；不填是 1'},
   }),
  tool('dl_job','job','一条下载任务',READS,
   '看这个人自己的一条下载任务：状态 state（queued 排队、running 在下、done 下完、partial 下了一部分、refused 被红果拒绝、failed 失败、stopped 已停、interrupted 服务重启时中断）、已下好的集 done_episodes、每一集的实际时长 seconds、红果标的时长 expected_seconds 和大小、没下成的集和原因 failed。有的剧本来就是三四十秒一集，短不等于没下全。failed 里某一集的 code 是 shorter_than_stated 时，是下到的比红果标的时长短，这一集没有交付，请照它的 reason 那句话告诉用户，不要说成网络问题或文件坏了。遇 daily_limit 时，先用 dl_links 核对已下载和缺集。任务不会自动续下，次日经确认后用相同剧号和清晰度再请求，仍在缓存的集会复用。waiting_for 不为空时是在等什么。preview_notice 不为空时，说明有的集很可能只是开头一段，请原样告诉用户。state 是 refused 表示红果暂时拒绝了我们的服务器，任务已停下，不要马上重试，按 reason 里说的时间之后再要。code 是 series_unavailable 表示红果上现在没有这部剧了（多半已下架），不是网络问题，请照实告诉用户，不要重试。',
   ['job_id'],{job_id:JOB_ID}),
  tool('dl_jobs','jobs','我的下载任务',READS,
   '列出这个人自己的下载任务，新的在前。可以按 state 只看一种状态；limit 最多 50；结果里的 next 不为空时还有下一页，把它原样填进 cursor 再查。',
   [],{
    state:{type:'string',enum:STATES,description:'只看一种状态：queued、running、done、partial、refused、failed、stopped、interrupted'},
    limit:{type:'integer',minimum:1,maximum:50,description:'一页几条，1 到 50，默认 20'},
    cursor:{type:'integer',minimum:0,description:'上一页结果里的 next，原样填回'},
   }),
  tool('dl_links','links','下载链接',READS,
   '给一条任务里已经下好的集各开一个限时下载链接，每集带到期时间、大小、时长和 SHA-256。默认 1 小时有效，ttl_sec 最长 24 小时，而且不会超过片子在服务器上的保留期（7 天）。episodes 可以只要其中几集；结果里的 missing 是还没下好的集。链接是私密的，不要贴到公开的地方。',
   ['job_id'],{
    job_id:JOB_ID,
    episodes:{...EPISODES,description:'只要这几集的链接，例如 [1,2]，只能是这条任务里要过的集号；不填是已下好的全部'},
    ttl_sec:{type:'integer',minimum:60,maximum:86400,description:'链接有效多少秒，60 到 86400，默认 3600'},
   }),
  tool('dl_stop','stop','停掉一条下载任务',{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
   '停掉这个人自己的一条下载任务。已经下好的集都留着，还能用 dl_links 拿链接。',
   ['job_id'],{job_id:JOB_ID}),
 ]};
}

/**
 * Discover the configured service without submitting a download. A ready process does not prove source availability.
 * A service that runs novels only reports no drama engine and contributes no drama tools.
 * @param {{socket?:string, timeoutMs?:number, localRequest?:Function}} [options] Private Unix socket and timeout, or a server-owned test transport.
 * @returns {Promise<{status:'disabled'|'unavailable'}|{status:'enabled', tools:object[], note:string, scope:string}>} The contribution for `openAgentDoor` when the service answers with its engine.
 * @throws {Error} The socket is not an absolute path.
 */
export async function openDownloadTools({socket,timeoutMs=TIMEOUT_MS,localRequest}={}){
 if(!socket&&!localRequest)return {status:'disabled'};
 if(!localRequest&&(typeof socket!=='string'||!socket.startsWith('/')))throw Error('The download socket must be an absolute path');
 let out;
 try{
  if(localRequest)out=await localRequest('/v1/status');
  else out=await new Promise((resolve,reject)=>{
   const sent=request({socketPath:socket,path:'/v1/status',method:'GET',signal:AbortSignal.timeout(timeoutMs)},res=>{
    const chunks=[];let bytes=0;res.on('error',reject);
    res.on('data',chunk=>{if((bytes+=chunk.length)>MAX_ANSWER)res.destroy(Error('answer too large'));else chunks.push(chunk);});
    res.on('end',()=>{try{resolve({status:res.statusCode,value:JSON.parse(Buffer.concat(chunks).toString())});}catch{reject(Error('invalid status'));}});
   });sent.on('error',reject);sent.end();
  });
 }catch{return {status:'unavailable'};}
 if(out.status!==200||out.value?.ok!==true||typeof out.value.engine!=='string'||!out.value.engine)return {status:'unavailable'};
 return {status:'enabled',...createDownloadTools({socket,timeoutMs,localRequest})};
}
