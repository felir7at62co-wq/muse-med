/** Desktop-only knowledge reads. Login credentials stay at the gateway and never enter the public OAuth store. */
import {createHmac,randomBytes} from 'node:crypto';
import {KNOWLEDGE_SCOPE} from './agent-access.mjs';
import {createGenMcp,MCP_MAX_BODY,refuse} from './gen-mcp.mjs';

/** Same-origin native route, separate from both public OAuth MCP and the legacy personal wiki. */
export const DESKTOP_KNOWLEDGE_PATH='/api/muse/desktop/knowledge/mcp';
const TOKEN=/^[A-Za-z0-9._~+/=-]{1,4096}$/;
const READS=['company_knowledge_search','company_knowledge_read'];
const SESSION_TASK=/^[0-9a-f]{64}$/;
const RESPONSE={'content-type':'application/json; charset=utf-8','x-muse-desktop-knowledge':'1','cache-control':'no-store'};
const FORBIDDEN=['origin','referer','sec-fetch-site','sec-fetch-user','sec-fetch-dest','cookie','authorization','proxy-authorization'];
const PROTOCOL=['mcp-protocol-version','mcp-method','mcp-name'];

// A verified, older console has no edition marker. An invalid marker cannot stand in for a legacy response.
function verifiedEpoch(member){
 if(member===true)return undefined;
 if(member&&typeof member==='object'&&Object.keys(member).length===1&&Object.hasOwn(member,'catalogEpoch')
   &&typeof member.catalogEpoch==='string'&&/^[0-9a-f]{64}$/.test(member.catalogEpoch))return member.catalogEpoch;
 throw refuse('knowledge_unavailable','管理台无法核对公司技能目录，请稍后再试');
}

// The public OAuth dispatcher shares the original contribution. Only the native copies
// can request that a new task continue a different task owned by the signed-in account.
function desktopTool(tool,verifyMember){
 const resume={type:'string',minLength:64,maxLength:64,pattern:SESSION_TASK.source,
  description:'明确接续原任务时填写其标识。原任务和目标 task_ref 都须为 64 位小写十六进制且互不相同。查目录和首次读方法正文时同传，绑定后可省略。'};
 const inputSchema={...tool.inputSchema,properties:{...tool.inputSchema.properties,resume_from_task:resume}};
 return {...tool,inputSchema,async run(args,ctx){
  if(args.resume_from_task!==undefined&&(!SESSION_TASK.test(args.task_ref)||args.task_ref===args.resume_from_task)){
   throw refuse('invalid_request','承接任务需要不同的原任务与目标任务标识，均为 64 位小写十六进制。');
  }
  const result=await tool.run(args,{...ctx,desktopKnowledge:true});
  // A private read may already have been authorized when a member is removed from the organization.
  // Check the live organization again after receiving the entire response, before publishing any of it.
  const member=await verifyMember(ctx);
  if(member===false)throw refuse('identity_unavailable','管理台不能核实当前成员，未返回公司知识');
  // The catalog may have withdrawn a method after the private handler had already authorized its body.
  // A transition in either direction between a marked and an unmarked edition also invalidates this reply.
  const {catalogEpoch,...page}=result;
  if(catalogEpoch!==verifiedEpoch(member))throw refuse('knowledge_changed','公司技能目录已经变化，请重新读取目录');
  return tool.name==='company_knowledge_read'?page:result;
 }};
}

/**
 * Reuse the gateway's MCP dispatcher with one verified, read-only contribution. The private dispatcher accepts
 * a random one-request handle only while that request is running. Its authorization checks re-read the login.
 * @param {object} options The gateway's account/session stores, read restrictions, admission checks and HTTP helpers.
 * @returns {{open:(knowledge:object)=>void,handle:(req:import('node:http').IncomingMessage,res:import('node:http').ServerResponse)=>Promise<void>}} Native route.
 */
export function createDesktopKnowledgeMcp({accounts,sessionStore,trialLogin,devOnlyAdmin,publicOrigin,now,enabled,rate,reply}){
 const pending=new Map(),salt=randomBytes(32);
 let dispatch,verifyMember;
 function open(knowledge){
  if(dispatch)throw Error('Desktop knowledge is already open');
  if(knowledge.scope!==KNOWLEDGE_SCOPE||!Array.isArray(knowledge.tools)||typeof knowledge.verifyMember!=='function')return;
  const tools=knowledge.tools.filter(tool=>READS.includes(tool.name)&&tool.scope===KNOWLEDGE_SCOPE
   &&tool.annotations?.readOnlyHint===true&&tool.annotations.openWorldHint===false);
  if(tools.length!==READS.length||!READS.every(name=>tools.some(tool=>tool.name===name)))return;
  const access={verify:key=>pending.get(key)?.()??null};
  verifyMember=knowledge.verifyMember;
  dispatch=createGenMcp({accounts,access,publicOrigin,now,contributions:[{...knowledge,tools:tools.map(tool=>desktopTool(tool,verifyMember))}]});
 }
 // Take an immutable identity snapshot. Revocation, expiry, a revision change or a trial assignment ends this read.
 function accountOf(token){
  const login=sessionStore.get(token);
  if(!login||!(login.expiry>now())||trialLogin({token,...login}))return null;
  const account=accounts.get(login.id);
  if(!account||account.id!==login.id||account.disabled||account.revision!==login.revision||devOnlyAdmin&&!account.admin)return null;
  return {id:login.id,revision:login.revision};
 }
 async function handle(req,res){
  const fail=(status,code,extra={})=>reply(res,status,JSON.stringify({code}),{...RESPONSE,...extra});
  try{
   const headers=req.headers;
   if(req.url!==DESKTOP_KNOWLEDGE_PATH||FORBIDDEN.some(name=>headers[name]!==undefined))return fail(403,'forbidden');
   const check=req.method==='HEAD'&&headers['x-muse-knowledge-revalidate']==='1';
   if(!check&&req.method!=='POST')return fail(405,'method_not_allowed',{allow:'POST'});
   if(!rate(req,'desktop-knowledge',300))return fail(429,'rate_limited',{'retry-after':'60'});
   const token=headers['x-muse-account-token'];
   if(typeof token!=='string'||!TOKEN.test(token))return fail(401,'sign_in_required');
   const account=accountOf(token);
   if(!account)return fail(401,'sign_in_required');
   if(!dispatch||!enabled())return fail(503,'desktop_knowledge_unavailable');
   // The console accepts only an opaque 12-hex connection label. Keep its per-connection limits stable
   // across requests without disclosing the login or creating a reusable grant.
   const grantId=createHmac('sha256',salt).update(token).digest('hex').slice(0,12);
   const principal={account,grantId,clientId:'muse-desktop',scopes:new Set([KNOWLEDGE_SCOPE])};
   const verify=()=>{
    if(!enabled())return null;
    const current=accountOf(token);
    return current?.id===account.id&&current.revision===account.revision?principal:null;
   };
   // An unmarked HEAD is still the credential-free capability probe. A marked one validates a cached catalog
   // without reading a directory, binding a task, or publishing member information.
   if(check){
    const allowed=await verifyMember(principal);
    if(!enabled())return fail(503,'desktop_knowledge_unavailable');
    if(!verify())return fail(401,'sign_in_required');
    if(allowed===false)return fail(403,'forbidden');
    const epoch=verifiedEpoch(allowed);
    return reply(res,204,'',epoch?{...RESPONSE,'x-muse-knowledge-epoch':epoch}:RESPONSE);
   }
   if(!/^application\/json(?:\s*;\s*charset\s*=\s*"?utf-8"?)?$/i.test(headers['content-type']??''))return fail(415,'json_required');
   const chunks=[];
   let size=0;
   for await(const chunk of req.iterator({destroyOnReturn:false})){
    size+=chunk.length;
    if(size>MCP_MAX_BODY){req.resume();return fail(413,'request_too_large');}
    chunks.push(chunk);
   }
   const key=randomBytes(32).toString('base64url');
   const protocol=Object.fromEntries(PROTOCOL.filter(name=>headers[name]!==undefined).map(name=>[name,headers[name]]));
   pending.set(key,verify);
   try{
    const prepared=await dispatch({method:'POST',headers:{...protocol,authorization:'Bearer '+key},body:Buffer.concat(chunks).toString('utf8')});
    const result=prepared.beforeReply?.()??prepared;
    if(!enabled())return fail(503,'desktop_knowledge_unavailable');
    if(result.status===401||!verify())return fail(401,'sign_in_required');
    reply(res,result.status,result.body??'',RESPONSE);
   }finally{pending.delete(key);}
  }catch{
   if(!res.destroyed&&!res.headersSent)fail(503,'desktop_knowledge_unavailable');
  }
 }
 return {open,handle};
}
