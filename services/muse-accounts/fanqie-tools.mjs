/**
 * Fanqie MCP contributions use the console's private listener. The console owns business
 * permissions, receipts and version checks. No caller can supply a principal or a route.
 */
import {createHash} from 'node:crypto';
import {lstat} from 'node:fs/promises';
import {request} from 'node:http';
import {dirname,isAbsolute} from 'node:path';
import {refuse} from './gen-mcp.mjs';
import {fanqieArguments,fanqieDefinitions} from './fanqie-tool-schema.mjs';

const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const unavailable=()=>refuse('fanqie_unavailable','暂时无法核对管理台的番茄服务或权限，请检查管理台连接。');
const unknown=()=>refuse('operation_outcome_unknown','写入结果未确认。请先按原请求编号查询回执或核对原记录，不要自动重发。');
const notes={
 'fanqie.read':'书号和剧号传十进制字符串。全部书单含可见待核，按书号去重。reviewOnly 仅展示，不能计新增或放行制作。backfilled 为历史补录，不能计入新增。逐本看 ranked 是否上榜、eligible 是否已核制作资格、editionPending 是否待补红果及 reviewReason 待核原因。查阅和入储都不会开写。收录不授予小说正文使用权。',
 'fanqie.publish':'选材事实须核实后发布。证据不足只记入待核线索，保留原始时间和未知值。符合其余选材条件可先上榜，红果补齐不重复计新增。区分同套路对标和剧版归属。',
 'fanqie.reserve':'仅主人、管理员或组长可入储或补参考剧。先核对制作资格，不能仅凭已上榜入储。入储不领取、不生成、不扣费。',
};

async function privateSocket(socket){
 let directory,peer;
 try{[directory,peer]=await Promise.all([lstat(dirname(socket)),lstat(socket)]);}
 catch{return false;}
 return directory.isDirectory()&&peer.isSocket()&&((directory.mode|peer.mode)&0o007)===0;
}

async function answerOf(response,limit){
 const chunks=[];
 let size=0;
 for await(const chunk of response){
  size+=chunk.length;
  if(size>limit)throw Error('Oversized private response');
  chunks.push(chunk);
 }
 if(!response.complete||!/^application\/json\b/i.test(response.headers['content-type']??''))return null;
 const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
 return plain(value)?{status:response.statusCode,value}:null;
}

// One request, no redirects or retries. A lost or malformed answer can follow a committed write.
async function post(socket,operation,packet,timeoutMs){
 const text=JSON.stringify(packet),limit=operation==='status'?16*1024:4*1024*1024;
 try{
  return await new Promise((resolve,reject)=>{
   const req=request({socketPath:socket,agent:false,method:'POST',path:'/v1/fanqie/'+operation,
    headers:{'content-type':'application/json','content-length':Buffer.byteLength(text)},
    signal:AbortSignal.timeout(timeoutMs)},response=>{answerOf(response,limit).then(resolve,reject);});
   req.on('error',reject);
   req.end(text);
  });
 }catch{return null;}
}

function identityOf({account,grantId,stationIdentity}){
 if(!stationIdentity||typeof account.id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(account.id)
  ||typeof grantId!=='string'||!/^[0-9a-f]{12}$/.test(grantId))return null;
 return {version:1,account:account.id,username:stationIdentity.username,connection:grantId};
}

const matches=(value,identity)=>value.version===1&&value.account===identity.account&&value.connection===identity.connection;

// Never repeat an upstream error message, which may include the argument or private state.
const failureText={
 400:'请核对工具参数、原著来源、版本和约定范围。',
 401:'管理台无法核实当前账号，请重新登录。',
 403:'当前账号或连接没有此操作权限，请核对身份和任务归属。',
 404:'没有找到可访问的记录，请核对书号、任务和请求编号。',
 409:'记录、版本或请求编号有冲突，请先核对已有记录和回执，不要自动重发。',
 413:'本次内容超出限制，请保留原稿并核对单集或整稿大小，不要截断。',
 429:'访问受限，请停止请求并核对已有回执。',
};
const guidance={
 invalid_lead:'请核对线索书号、来源、原日期及分类必填项，不传账号或链接。',
 duplicate_lead:'同一批内请勿重复提交相同类型的书号、方向相同的对标或同日相同的历史观察原因。',
 lead_changed:'已有更新或处理结论。先用 fanqie_catalog_list(scope=leads) 回读最新版本，不要覆盖或自动重发。',
 invalid_lead_query:'待核线索使用 scope=leads，可选 leadType、reviewState、q、bookId、fromDate、toDate、offset 和 limit（1–100）。',
 selection_guide_unavailable:'公司知识库当前版番茄选材技能缺失或无法核验。请联系维护人，暂停选材和维护，不要沿用旧版。仍可查榜。',
 book_not_eligible:'当前书目未通过制作资格核验。用 fanqie_find_book 核对 eligible、reviewReason 和同书号剧版。请勿凭已上榜直接入储。',
 catalog_identity_conflict:'同一书号的书名或作者出现冲突。先按书号核对原记录和新版来源，原储备未更换。',
 catalog_observation_conflict:'同一时间的书目数据有冲突。请核对记录来源与观察时间，不要反复提交。',
 reserve_changed:'储备已有更新，请先用 fanqie_get_reserve 核对最新任务和版本，不要自动重发。',
 already_claimed:'该书已被领取，请用 fanqie_get_reserve 核对领取人和进度，不要重复领取。',
};
function rejected(status,{code,current},readOnly){
 if(code==='response_too_large')return readOnly?refuse(code,'结果超过单次返回上限。支持分页时保持筛选和 offset 不变，减小 limit，勿跳页。也可缩小查询范围。'):unknown();
 let reason=Object.hasOwn(guidance,code)?guidance[code]:failureText[status];
 if(status===409&&(code==='reserve_changed'||code==='already_claimed')&&plain(current)){
  const {revision,writtenThrough}=current;
  if(Number.isSafeInteger(revision)&&revision>0&&Number.isSafeInteger(writtenThrough)&&writtenThrough>=0&&writtenThrough<=2000){
   reason+=' 当前版本为 '+revision+'，显示进度为 '+writtenThrough+' 集，不代表已交稿。';
   return refuse(code,reason,{current:{revision,writtenThrough}});
  }
 }
 return refuse(code,reason);
}
function settled(answer,identity,readOnly){
 if(answer){
  const {status,value}=answer;
  if(status===200&&matches(value,identity)&&plain(value.result))return value.result;
  if(Object.hasOwn(failureText,status)&&typeof value.code==='string'&&/^[a-z][a-z0-9_]{0,63}$/.test(value.code))
   throw rejected(status,value,readOnly);
 }
 throw readOnly?unavailable():unknown();
}

// The file digest includes front matter. Only the separately hashed body travels over MCP.
function selectionGuide({title,skill,sha256,bodySha256,body,updated,source}){
 if(skill!=='fanqie-ip-selection'||source!=='公司知识库'||typeof title!=='string'||!title.trim()||
    typeof sha256!=='string'||!/^[0-9a-f]{64}$/.test(sha256)||typeof body!=='string'||!body.trim()||
    createHash('sha256').update(body,'utf8').digest('hex')!==bodySha256||
    !(typeof updated==='string'||Number.isSafeInteger(updated)||updated===null))
  throw refuse('selection_guide_unavailable',guidance.selection_guide_unavailable);
 return {title,skill,sha256,bodySha256,body,updated,source};
}

// Confirm the private reply accounts for each requested book, including unattempted ones.
function snapshotPage(page,{bookIds}){
 const {items,matched,complete,reason}=page;
 const fail=()=>{throw refuse('catalog_page_incomplete','批量快照与请求的书号或状态不符。保留旧数据，先核实本批结果。');};
 if(page.source!=='fanqie'||page.coverage!=='batch'||page.requested!==bookIds.length||
    !Array.isArray(items)||items.length!==bookIds.length)fail();
 let successes=0,stop;
 for(const [index,row] of items.entries()){
  if(!plain(row)||row.bookId!==bookIds[index])fail();
  if(row.status==='ok'&&!stop){
   const validTitle=typeof row.title==='string'&&row.title.trim()||row.title===null&&row.metadataStatus==='unavailable';
   if(!validTitle||!Number.isSafeInteger(row.observedAt)||row.observedAt<1||!Number.isSafeInteger(row.metricsObservedAt)||
     row.metricsObservedAt<1||row.metricsObservedAt>row.observedAt)fail();
   successes++;
  }else if(row.status==='unknown'&&!stop&&row.reason==='not_collected')continue;
  else if(row.status==='unavailable'&&!stop&&row.reason&&row.reason===reason)stop=row.reason;
  else if(row.status==='not_requested'&&row.reason&&row.reason===reason)stop=row.reason;
  else fail();
 }
 if(stop!==reason||matched!==successes||complete!==(successes===items.length)||
   page.status!==(complete?'ok':stop&&!successes?'unavailable':'partial'))fail();
 return page;
}

const leadKey=row=>row.leadType+'/'+row.bookId+'/'+(row.candidateId??row.reasonCode??'')+
 (row.leadType==='history'?'/'+(row.observedOn??'undated'):'');

// The console owns filtering and redaction. Check complete, numbered board pages without
// reconstructing data, changing order, or imposing new fields on older catalog responses.
function boardPage(page,args){
 const view=args.scope??(args.kind==='preview'?'history':'all');
 if(view!=='leads'&&(!['all','current','pending','benchmarks'].includes(view)||!Object.hasOwn(page,'view')))return page;
 const {items,total,offset=args.offset??0,limit=args.limit??100}=page;
 if(page.view!==view||offset!==(args.offset??0)||limit!==(args.limit??100)||
   !Number.isSafeInteger(total)||total<0||!Array.isArray(items)||
   items.length!==Math.max(0,Math.min(limit,total-offset))||
   items.some(item=>!plain(item)||typeof item.bookId!=='string'||!item.bookId)||
   new Set(items.map(item=>view==='leads'?leadKey(item):item.bookId)).size!==items.length){
  throw refuse('catalog_page_incomplete','书单分页信息不一致，无法确认本页是否完整。请保留查询范围和 offset，核对本页后再翻页。');
 }
 if(view==='leads'){
  const types=['oldLive','history','pair','benchmark'];
  if(page.ranked!==false||!plain(page.counts)||!types.every(type=>Number.isSafeInteger(page.counts[type])&&page.counts[type]>=0)||
    total!==(args.leadType?page.counts[args.leadType]:types.reduce((n,k)=>n+page.counts[k],0))||
    items.some(row=>!types.includes(row.leadType)||!['pending','recheck','closed'].includes(row.reviewState)||
      args.leadType&&args.leadType!==row.leadType||args.reviewState&&args.reviewState!==row.reviewState||
      row.reviewOnly!==true||row.ranked!==false||row.eligible!==false||
      row.leadType==='pair'&&!row.candidateId||row.leadType==='history'&&!row.reasonCode))throw unavailable();
 }
 if(view==='benchmarks' && (page.ranked!==false || items.some(item=>item.ranked!==false ||
   item.eligible!==false || item.kind!=='reference' || item.hasLead!==true)))throw unavailable();
 if(view==='current' && items.some(item=>item.backfilled===true))throw unavailable();
 if(items.some(item=>item.reviewOnly===true&&(view==='current'||item.ranked!==false||item.eligible!==false)))throw unavailable();
 return page;
}

/**
 * Register separately consented tools. Probe the site once per OAuth request and the caller
 * once per MCP request, including direct calls made without a prior list.
 * @param {{socket:string,timeoutMs?:number}} options Absolute console socket and call deadline (10 seconds by default).
 * @returns {{contributions:object[]}} Scoped groups for the existing gateway.
 */
export function createFanqieTools({socket,timeoutMs=10000}){
 if(typeof socket!=='string'||!isAbsolute(socket)||socket.includes('\0')||Buffer.byteLength(socket)>100)
  throw Error('MUSE_FANQIE_SOCKET must be an absolute path of at most 100 bytes');
 const seen=new WeakMap();
 async function status(packet,beforeSend){
  if(!await privateSocket(socket))return null;
  beforeSend?.();
  const answer=await post(socket,'status',packet,Math.min(timeoutMs,2000));
  const value=answer?.value;
  return answer?.status===200&&value.version===1&&value.enabled===true&&['read','on'].includes(value.mode)?value:null;
 }
 async function permissions(ctx,scope){
  const identity=identityOf(ctx);
  if(!identity)return null;
  const value=await status(identity,()=>ctx.requireActiveScope(scope));
  if(!value||!matches(value,identity)||!Array.isArray(value.tools)||!value.tools.every(name=>typeof name==='string'))return null;
  const tools=new Set(value.tools);
  if(value.mode==='read')for(const entry of fanqieDefinitions)if(!entry.readOnly)tools.delete(entry.name);
  return tools;
 }
 function current(ctx,scope){
  if(!seen.has(ctx))seen.set(ctx,permissions(ctx,scope));
  return seen.get(ctx);
 }
 const contributions=fanqieDefinitions.map(({scope,name,title,description,inputSchema,readOnly})=>{
  async function oauthOffered(checks=new Map(),account){
   // Authentication has no grant id yet. Only this status request may be made without a connection.
   if(!checks.has(status))checks.set(status,status(account
    ?{version:1,account:account.id,username:account.username,purpose:'authorization'}:{version:1}));
   const site=await checks.get(status);
   if(!site||site.mode==='read'&&!readOnly)return false;
   if(!account)return true;
   return site.purpose==='authorization'&&site.account===account.id&&!Object.hasOwn(site,'connection')&&
    Array.isArray(site.tools)&&site.tools.every(tool=>typeof tool==='string')&&site.tools.includes(name);
  }
  const available=async ctx=>(await current(ctx,scope))?.has(name)===true;
  async function run(args,ctx){
   const identity=identityOf(ctx);
   if(!identity)throw refuse('identity_unavailable','请重新登录，以核对管理台账号。');
   const fields=fanqieArguments(args);
   const allowed=await current(ctx,scope);
   if(!allowed)throw unavailable();
   if(!allowed.has(name))throw refuse('forbidden',failureText[403]);
   if(!await privateSocket(socket))throw unavailable();
   // The status and filesystem checks can outlive the grant that started the call.
   ctx.requireActiveScope(scope);
   const result=settled(await post(socket,'call',{...identity,tool:name,args:fields},timeoutMs),identity,readOnly);
   if(name==='fanqie_selection_guide')return selectionGuide(result);
   if(name==='fanqie_sources'&&fields.bookIds)return snapshotPage(result,fields);
   return name==='fanqie_catalog_list'?boardPage(result,fields):result;
  }
  const note=name==='fanqie_selection_guide'
   ?'选材、维护书单或入储前，先调用 fanqie_selection_guide 读完公司知识库当前版要求并遵循。仅查榜可直接查询。'
   :notes[scope];
  return {scope,note,title:'Muse 番茄 IP',bindUsername:true,oauthOffered,available,
   tools:[{scope,name,title,description,inputSchema,annotations:{readOnlyHint:readOnly,openWorldHint:name==='fanqie_refresh_editions'},run}]};
 });
 return {contributions};
}
