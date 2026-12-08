/** The fixed reads the gateway makes on 剧变 (web.jubianai.net/prod-api) with a person's own saved token.
 *
 * The token is the person's 剧变 web sign-in, which can also move money (`/quota/account/transfer`) and start paid generation.
 * This module is the only path the gateway has to 剧变 with it, and it can only send `GET` to the paths in
 * {@link JUBIAN_READ_PATHS}, plus one read that 剧变 answers only to `POST` ({@link JUBIAN_POST_READ_PATHS}): every request is
 * checked against its list before it leaves, the method is fixed by the list, redirects are refused and the reply is capped.
 * Nothing here writes, pays, signs out or follows a link to 剧变 that it did not build itself.
 *
 * Every request of every person goes through one queue: one request at a time, and at least `minIntervalMs` between the
 * starts of two requests, so the whole gateway never sends 剧变 more than one request per second by default.
 *
 * A manuscript file is fetched from the https address 剧变 hands out for it, without the token and without following
 * redirects; that address is never one of 剧变's own API paths.
 *
 * Refusals throw {@link ConnectorUpstreamError}: `unauthorized` (HTTP 401 or RuoYi `code: 401`), `not_found`, or `failed`
 * with the HTTP status and, for a RuoYi refusal, `error.code` (403 when the account lacks the permission). No 剧变 text
 * leaves this module.
 */
import {ConnectorUpstreamError} from './connector-upstreams.mjs';

/** Default 剧变 API origin, the one 剧变's own web pages call. */
export const JUBIAN_DEFAULT_BASE='https://web.jubianai.net/prod-api';

const ID='[1-9][0-9]{0,17}',PAGE=`pageNum=${ID}&pageSize=${ID}`;
/** Every path (with its query) the gateway may send to 剧变, all with `GET`. Paths are matched whole. */
export const JUBIAN_READ_PATHS=Object.freeze([
 // Who the token belongs to.
 /^\/getInfo$/,
 // The account quota page: one person's row, and the single available amount.
 new RegExp(`^/quota/account/listUser\\?userId=${ID}&${PAGE}$`),
 new RegExp(`^/quota/account/userAvailable\\?userId=${ID}$`),
 // Projects (剧变 calls a project a script) and what is in one.
 new RegExp(`^/aigc/script/list\\?${PAGE}$`),
 new RegExp(`^/aigc/episode/list\\?scriptId=${ID}&${PAGE}$`),
 new RegExp(`^/aigc/storyboard/list\\?scriptId=${ID}&${PAGE}$`),
 new RegExp(`^/admin/aigc/video/task/list\\?scriptId=${ID}&${PAGE}$`),
 // A project's assets of one kind (1 character, 2 scene, 3 prop, 4 audio), parent assets only.
 new RegExp(`^/aigc/asset/list\\?scriptId=${ID}&assetType=[1-4]&isParent=1&${PAGE}$`),
 // The image model catalogue (taskType 2) with the sizes 剧变 lists for each model.
 /^\/model\/charge\/getSelectList\?taskType=2$/,
 // The script center: manuscripts, one manuscript, and its file address.
 new RegExp(`^/script/center/pool/list\\?${PAGE}$`),
 new RegExp(`^/script/center/pool/detail/${ID}$`),
 new RegExp(`^/script/center/pool/manuscriptFile/${ID}$`),
]);

/** Whether one path may be sent to 剧变.
 * @param {string} path Path and query after the base.
 * @returns {boolean} True only for a whole match of one {@link JUBIAN_READ_PATHS} entry.
 */
export function isJubianReadPath(path){return typeof path==='string'&&JUBIAN_READ_PATHS.some(pattern=>pattern.test(path));}

/** The only path sent with `POST`: a task's child results (model, resolution, length, storyboard), which 剧变 serves from a request body
 * naming the task. It reads and changes nothing. The body is made by {@link createJubianReads}'s `subtasks` from one task id, and the
 * transport refuses any other body, so nothing a caller sends reaches it. Paths are matched whole. */
export const JUBIAN_POST_READ_PATHS=Object.freeze([
 new RegExp(`^/admin/aigc/video/task/sub/list\\?${PAGE}$`),
]);
const POST_READ_BODY=/^\{"aigcVideoTaskId":[1-9][0-9]{0,17}\}$/;

/** Whether one path may be sent to 剧变 with `POST`.
 * @param {string} path Path and query after the base.
 * @returns {boolean} True only for a whole match of one {@link JUBIAN_POST_READ_PATHS} entry.
 */
export function isJubianPostReadPath(path){return typeof path==='string'&&JUBIAN_POST_READ_PATHS.some(pattern=>pattern.test(path));}

const text=(value,limit)=>typeof value==='string'&&value.length?value.slice(0,limit):typeof value==='number'&&Number.isFinite(value)?String(value).slice(0,limit):null;
const id=value=>{const number=typeof value==='string'&&/^\d{1,17}$/.test(value)?Number(value):value;return Number.isSafeInteger(number)&&number>0?number:null;};
const count=value=>{const number=typeof value==='string'&&/^\d{1,15}$/.test(value)?Number(value):value;return Number.isSafeInteger(number)&&number>=0?number:null;};
// A length in seconds: a positive number or decimal string up to an hour.
const seconds=value=>{const number=typeof value==='number'?value:typeof value==='string'&&/^\d{1,4}(\.\d{1,3})?$/.test(value.trim())?Number(value):null;return number!==null&&Number.isFinite(number)&&number>0&&number<=3600?number:null;};
// 剧变 writes money as a number or a decimal string, in yuan.
const money=value=>{const number=typeof value==='number'?value:typeof value==='string'&&/^-?\d{1,15}(\.\d{1,8})?$/.test(value.trim())?Number(value):null;return number!==null&&Number.isFinite(number)?Math.round(number*10000)/10000:null;};
// 剧变 writes times as `YYYY-MM-DD HH:mm:ss` in Beijing time.
const time=value=>{
 if(typeof value!=='string')return null;
 const match=/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(value);
 if(!match)return null;
 const ms=Date.UTC(+match[1],+match[2]-1,+match[3],+match[4]-8,+match[5],+match[6]);
 return Number.isFinite(ms)?ms:null;
};
const rowsOf=value=>{
 const page=value&&typeof value==='object'&&!Array.isArray(value)?Array.isArray(value.rows)?value:value.data&&Array.isArray(value.data.rows)?value.data:null:null;
 if(!page)throw new ConnectorUpstreamError('failed',200);
 return {rows:page.rows.filter(row=>row&&typeof row==='object'&&!Array.isArray(row)),total:count(page.total)};
};
const dataOf=value=>value&&typeof value==='object'&&!Array.isArray(value)&&'data' in value?value.data:value;

/** Create the reader.
 * @param {object} [options] `base` (no trailing slash), `timeoutMs`, `maxBytes` per API reply, `maxFileBytes` per manuscript file,
 *  `minIntervalMs` between request starts across the whole gateway, optional `fetch`, `now` and `sleep`.
 * @returns {object} `me`, `balance`, `imageCatalog`, `projects`, `episodes`, `storyboards`, `tasks`, `subtasks`, `assets`, `manuscripts`, `manuscript`, `manuscriptFile`,
 *  `download` and `test`; each resolves with `{value, bytes}`.
 */
export function createJubianReads({base=JUBIAN_DEFAULT_BASE,timeoutMs=30000,maxBytes=8*1024*1024,maxFileBytes=20*1024*1024,minIntervalMs=1000,
 fetch:fetcher=globalThis.fetch,now=Date.now,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
 if(!/^https:\/\/[^/?#]+(\/[^?#]*)?$/.test(base)||base.endsWith('/'))throw Error('剧变 base must be an https address without a trailing slash');
 const origin=new URL(base).origin;
 let queue=Promise.resolve(),lastStart=-Infinity;
 // One request at a time across every person, spaced by minIntervalMs.
 function paced(work){
  const turn=queue.then(async()=>{
   const wait=lastStart+minIntervalMs-now();
   if(wait>0)await sleep(wait);
   lastStart=now();
   return work();
  });
  queue=turn.catch(()=>{});
  return turn;
 }
 async function bounded(response,limit){
  const declared=Number(response.headers.get('content-length'));
  if(Number.isFinite(declared)&&declared>limit){await response.body?.cancel();throw new ConnectorUpstreamError('failed',response.status);}
  let bytes;try{bytes=new Uint8Array(await response.arrayBuffer());}catch(error){throw new ConnectorUpstreamError('failed',response.status);}
  if(bytes.byteLength>limit)throw new ConnectorUpstreamError('failed',response.status);
  return bytes;
 }
 // `body` is set only for the one POST read: the path must be in JUBIAN_POST_READ_PATHS and the body exactly `{"aigcVideoTaskId":<id>}`.
 async function send(token,path,{signal,body}={}){
  const post=body!==undefined;
  if(post?!isJubianPostReadPath(path)||typeof body!=='string'||!POST_READ_BODY.test(body):!isJubianReadPath(path))throw Error('剧变 path not allowed');
  if(typeof token!=='string'||!token||/[\s\x00-\x1f\x7f]/.test(token))throw new ConnectorUpstreamError('unauthorized');
  return paced(async()=>{
   let response;
   try{
    response=await fetcher(base+path,{method:post?'POST':'GET',redirect:'manual',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs),
     headers:{authorization:'Bearer '+token,accept:'application/json',...post?{'content-type':'application/json'}:{}},...post?{body}:{}});
   }catch(error){throw new ConnectorUpstreamError('failed');}
   const bytes=await bounded(response,maxBytes);
   if(response.status===401)throw new ConnectorUpstreamError('unauthorized',401);
   if(response.status===404)throw new ConnectorUpstreamError('not_found',404);
   if(response.status<200||response.status>=300)throw new ConnectorUpstreamError('failed',response.status);
   let value;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch(error){throw new ConnectorUpstreamError('failed',response.status);}
   // RuoYi answers HTTP 200 with its own code: 401 for a lapsed token, 403 for a missing permission.
   const code=value&&typeof value==='object'&&!Array.isArray(value)?value.code:undefined;
   if(code===401)throw new ConnectorUpstreamError('unauthorized',200);
   if(code!==undefined&&code!==200){const error=new ConnectorUpstreamError('failed',200);error.code=Number.isSafeInteger(code)?code:null;throw error;}
   return {value,bytes:bytes.byteLength};
  });
 }
 const get=(token,path,options)=>send(token,path,options);
 const page=(number,size)=>{
  if(!Number.isSafeInteger(number)||number<1||!Number.isSafeInteger(size)||size<1||size>100)throw Error('bad page');
  return `pageNum=${number}&pageSize=${size}`;
 };
 const need=value=>{if(!Number.isSafeInteger(value)||value<1)throw Error('bad 剧变 id');return value;};
 const project=row=>({script_id:id(row.id??row.scriptId),name:text(row.scriptName??row.name,300),manuscript_name:text(row.manuscriptName,300),
  manuscript_id:id(row.manuscriptId),episode_count:count(row.episodeCount),creator_id:id(row.userId),creator_name:text(row.nickName??row.createBy,100),
  created_at:time(row.createTime),updated_at:time(row.updateTime)});
 const reads={
  /** Who the token belongs to: 剧变 account id, names and department. */
  async me(token,options){
   const result=await get(token,'/getInfo',options),user=result.value?.user;
   if(!user||typeof user!=='object')throw new ConnectorUpstreamError('failed',200);
   const userId=id(user.userId);if(userId===null)throw new ConnectorUpstreamError('failed',200);
   return {value:{user_id:userId,user_name:text(user.userName,100),nick_name:text(user.nickName,100),dept:text(user.dept?.deptName,200)},bytes:result.bytes};
  },
  /** Saving a token tests it with {@link reads.me}. */
  async test(token,options){const result=await reads.me(token,options);return {value:null,bytes:result.bytes};},
  /** One person's quota row as the account quota page shows it; `available` = remaining − withheld. When 剧变 refuses the row
   * (no permission, or no row for this person) the single available amount is read instead, and `source` says which one answered.
   */
  async balance(token,userId,options){
   need(userId);
   let first;
   try{
    first=await get(token,`/quota/account/listUser?userId=${userId}&${page(1,10)}`,options);
    const row=rowsOf(first.value).rows.find(item=>id(item.userId)===userId);
    if(row){
     const total=money(row.totalAmount),remaining=money(row.remainingAmount),withheld=money(row.withholdAmount);
     return {value:{source:'listUser',total,remaining,withheld,available:remaining===null?null:Math.round((remaining-(withheld??0))*10000)/10000,
      company:text(row.companyName,200),main_dept:text(row.mainDeptName,200),second_dept:text(row.secondDeptName,200)},bytes:first.bytes};
    }
   }catch(error){if(!(error instanceof ConnectorUpstreamError)||error.kind==='unauthorized')throw error;}
   const second=await get(token,`/quota/account/userAvailable?userId=${userId}`,options),available=money(dataOf(second.value));
   if(available===null)throw new ConnectorUpstreamError('failed',200);
   return {value:{source:'userAvailable',total:null,remaining:null,withheld:null,available,company:null,main_dept:null,second_dept:null},bytes:(first?.bytes??0)+second.bytes};
  },
  /** The image model catalogue as 剧变 answers it (parsed by gen-image-catalog.mjs). */
  async imageCatalog(token,options){const result=await get(token,'/model/charge/getSelectList?taskType=2',options);return {value:result.value,bytes:result.bytes};},
  /** One page of the projects this token sees. */
  async projects(token,number,size,options){
   const result=await get(token,`/aigc/script/list?${page(number,size)}`,options),{rows,total}=rowsOf(result.value);
   return {value:{total,rows:rows.map(project).filter(row=>row.script_id!==null)},bytes:result.bytes};
  },
  async episodes(token,scriptId,number,size,options){
   const result=await get(token,`/aigc/episode/list?scriptId=${need(scriptId)}&${page(number,size)}`,options),{rows,total}=rowsOf(result.value);
   return {value:{total,rows:rows.map(row=>({episode_id:id(row.id??row.episodeId),number:count(row.episodeCount),name:text(row.episodeName??row.name,200)})).filter(row=>row.episode_id!==null)},bytes:result.bytes};
  },
  async storyboards(token,scriptId,number,size,options){
   const result=await get(token,`/aigc/storyboard/list?scriptId=${need(scriptId)}&${page(number,size)}`,options),{rows,total}=rowsOf(result.value);
   return {value:{total,rows:rows.filter(row=>id(row.scriptId)===scriptId).map(row=>({storyboard_id:id(row.id),episode_id:id(row.episodeId),name:text(row.storyboardName??row.name,200),
    sort:count(row.sortOrder),created_at:time(row.createTime),updated_at:time(row.updateTime)})).filter(row=>row.storyboard_id!==null)},bytes:result.bytes};
  },
  /** One page of a project's generation tasks; `real_cost` is what 剧变 charged, in yuan. */
  async tasks(token,scriptId,number,size,options){
   const result=await get(token,`/admin/aigc/video/task/list?scriptId=${need(scriptId)}&${page(number,size)}`,options),{rows,total}=rowsOf(result.value);
   return {value:{total,rows:rows.map(row=>({task_id:id(row.id??row.taskId),name:text(row.taskName,200),status:text(row.taskStatus,40),task_type:count(row.taskType),
    model:text(row.modelId,100),real_cost:money(row.realCost),episode_id:id(row.episodeId),storyboard_id:id(row.storyboardId),created_at:time(row.createTime),updated_at:time(row.updateTime)}))
    .filter(row=>row.task_id!==null)},bytes:result.bytes};
  },
  /** One page of a task's child results (one task, `pageSize` up to 100): the model, resolution, length and storyboard that the task list
   * does not carry. Sent with `POST`; the body is `{"aigcVideoTaskId": <task id>}` made here, never a caller's. Only rows that name this task are kept.
   * @param {string} token The person's 剧变 token.
   * @param {number} taskId 剧变 task id.
   * @param {number} number Page, from 1.
   * @param {number} size Rows per page, 1–100.
   * @param {object} [options] `signal`.
   * @returns {Promise<{value:{total:number|null,rows:{task_id:number,storyboard_id:number|null,status:string|null,model:string|null,resolution:string|null,duration:number|null,gen_num:number|null}[]},bytes:number}>} The page.
   */
  async subtasks(token,taskId,number,size,options){
   const body=JSON.stringify({aigcVideoTaskId:need(taskId)});
   const result=await send(token,`/admin/aigc/video/task/sub/list?${page(number,size)}`,{...options,body}),{rows,total}=rowsOf(result.value);
   return {value:{total,rows:rows.map(row=>({task_id:id(row.aigcVideoTaskId),storyboard_id:id(row.storyboardId),status:text(row.taskStatus,40),model:text(row.modelId,100),
    resolution:text(typeof row.resolution==='string'?row.resolution.trim():row.resolution,20),duration:seconds(row.duration),gen_num:count(row.genNum)})).filter(row=>row.task_id===taskId)},bytes:result.bytes};
  },
  /** One page of a project's parent assets of one kind. `status` follows the desktop's reading: 剧变's `hsAssetStatus`, else
   * `Processing` while a hosting id exists, else `Failed` when a failure reason exists; the preview address, the failure text
   * and the hosting id are not kept.
   * @param {string} token The person's 剧变 token.
   * @param {number} scriptId 剧变 project id.
   * @param {1|2|3|4} assetType 1 character, 2 scene, 3 prop, 4 audio.
   * @param {number} number Page number from 1.
   * @param {number} size Rows per page, at most 100.
   * @param {object} [options] `signal`.
   * @returns {Promise<{value:{total:number|null,rows:object[]},bytes:number}>} Rows with `asset_id`, `asset_type`, `name`, `status`,
   *  `failed`, `is_local` and `created_at`; rows of another project are dropped.
   */
  async assets(token,scriptId,assetType,number,size,options){
   if(![1,2,3,4].includes(assetType))throw Error('bad 剧变 asset type');
   const result=await get(token,`/aigc/asset/list?scriptId=${need(scriptId)}&assetType=${assetType}&isParent=1&${page(number,size)}`,options),{rows,total}=rowsOf(result.value);
   return {value:{total,rows:rows.filter(row=>row.scriptId===undefined||row.scriptId===null||id(row.scriptId)===scriptId).map(row=>{
    const status=typeof row.hsAssetStatus==='string'?row.hsAssetStatus:row.hsAssetId?'Processing':typeof row.failReason==='string'?'Failed':null;
    return {asset_id:id(row.id??row.assetId),asset_type:typeof row.assetType==='number'?row.assetType:assetType,
     name:typeof (row.assetName??row.name)==='string'?String(row.assetName??row.name).replace(/[\u0000-\u001f\u007f]+/g,' ').trim().slice(0,200):null,
     status:status===null?null:status.replace(/[\u0000-\u001f\u007f]+/g,' ').slice(0,40),failed:status?.toLowerCase()==='failed',is_local:row.isLocal===1||row.isLocal===true,
     created_at:time(row.createTime)};
   }).filter(row=>row.asset_id!==null)},bytes:result.bytes};
  },
  /** One page of the script center. */
  async manuscripts(token,number,size,options){
   const result=await get(token,`/script/center/pool/list?${page(number,size)}`,options),{rows,total}=rowsOf(result.value);
   return {value:{total,rows:rows.map(row=>({manuscript_id:id(row.id),name:text(row.scriptName??row.manuscriptName,300),episode_count:count(row.episodeCount),status:text(row.status,60),
    updated_at:time(row.updateTime)})).filter(row=>row.manuscript_id!==null)},bytes:result.bytes};
  },
  async manuscript(token,manuscriptId,options){
   const result=await get(token,`/script/center/pool/detail/${need(manuscriptId)}`,options),data=dataOf(result.value),row=data?.manuscript;
   if(!row||typeof row!=='object')throw new ConnectorUpstreamError('failed',200);
   if(id(row.id)!==manuscriptId)throw new ConnectorUpstreamError('failed',200);
   return {value:{manuscript_id:manuscriptId,name:text(row.scriptName,300),episode_count:count(row.episodeCount),status:text(row.status,60),
    source_name:text(row.sourceScriptName,300),version:count(row.versionNo)},bytes:result.bytes};
  },
  /** The manuscript's file name and its https address. */
  async manuscriptFile(token,manuscriptId,options){
   const result=await get(token,`/script/center/pool/manuscriptFile/${need(manuscriptId)}`,options),data=dataOf(result.value);
   const url=typeof data?.manuscriptFileUrl==='string'&&data.manuscriptFileUrl.length<=8192&&/^https:\/\//.test(data.manuscriptFileUrl)?data.manuscriptFileUrl:null;
   return {value:{file_name:text(data?.manuscriptFileName,300),url},bytes:result.bytes};
  },
  /** Fetch one manuscript file: https only, no token, no redirects, at most `maxFileBytes`, and never 剧变's own API. */
  async download(url,{signal}={}){
   let target;try{target=new URL(url);}catch(error){throw new ConnectorUpstreamError('failed');}
   if(target.protocol!=='https:'||target.origin===origin||target.username||target.password)throw new ConnectorUpstreamError('failed');
   return paced(async()=>{
    let response;
    try{response=await fetcher(target.href,{method:'GET',redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(300000)]):AbortSignal.timeout(300000)});}
    catch(error){throw new ConnectorUpstreamError('failed');}
    if(!response.ok){await response.body?.cancel();throw new ConnectorUpstreamError(response.status===404?'not_found':'failed',response.status);}
    const bytes=Buffer.from(await bounded(response,maxFileBytes));
    if(!bytes.length)throw new ConnectorUpstreamError('failed',response.status);
    return {value:bytes,bytes:bytes.length};
   });
  },
 };
 return reads;
}
