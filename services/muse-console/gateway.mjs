/**
 * Reads identity and team data from the account gateway with the viewer's own session cookie.
 *
 * The console holds no gateway credential: whatever it shows is what the gateway already lets this viewer see.
 * An administrator is whoever the gateway calls one in `/api/muse/identity`.
 */
import {createHash} from 'node:crypto';

/** A reason code the gateway may give for a refused session: lowercase letters and underscores, at most 40. */
const REASON=/^[a-z_]{1,40}$/;

/**
 * Extract one cookie value from a Cookie header.
 * @param {string|undefined} header Raw Cookie header.
 * @param {string} name Cookie name.
 * @returns {string|null} Cookie value, or null when absent or malformed.
 */
export function cookieValue(header,name){
 if(typeof header!=='string')return null;
 for(const part of header.split(';')){
  const index=part.indexOf('=');
  if(index>0&&part.slice(0,index).trim()===name){
   const value=part.slice(index+1).trim();
   return /^[A-Za-z0-9._~+/=-]{1,4096}$/.test(value)?value:null;
  }
 }
 return null;
}

/**
 * Create the gateway reader.
 *
 * Who the viewer is comes from `/api/muse/identity`, which the gateway answers from memory. The gateway's own
 * administrator flag only decides whether the organization view can be read with this viewer's cookie; console roles
 * come from the roles file. The organization view totals a day's usage with several scans on the gateway's only
 * thread, so it is read at most every `organizationMs`, by one request at a time, and handed to `onOrganization`.
 * @param {{origin:string,cookieName:string,publicOrigin?:string|null,onOrganization?:(answer:object,at:number)=>void,fetch?:typeof fetch,timeoutMs?:number,cacheMs?:number,organizationMs?:number,now?:()=>number}} options Loopback gateway origin, session cookie name, the public origin a write names as its `origin` header, organization sink and test seams.
 * @returns {{viewer(cookieHeader:string|undefined,options?:{fresh?:boolean}):Promise<object>,credit(session:string,path:string,options?:{method?:'GET'|'POST',body?:object}):Promise<{status:number,body:any}>,novelSummary(session:string):Promise<object|null>,access(session:string,change:{id?:string,action:'disable'|'enable'|'signout'|'novel_off'|'novel_on'|'novel_summary'}):Promise<{status:number,body:any}>}} Viewer, ledger, account access and the administrator-only daily novel summary.
 */
export function createGatewayReader({origin,cookieName,publicOrigin=null,onOrganization=()=>{},fetch:request=globalThis.fetch,timeoutMs=15_000,cacheMs=30_000,organizationMs=300_000,now=Date.now}){
 const cache=new Map();
 let organizationReadAt=Number.NEGATIVE_INFINITY,reading=null;
 async function get(path,value){
  let response;
  try{response=await request(origin+path,{headers:{cookie:cookieName+'='+value,accept:'application/json'},signal:AbortSignal.timeout(timeoutMs),redirect:'manual'});}
  catch(error){throw Object.assign(Error(error?.name==='TimeoutError'?'gateway_timeout':'gateway_unreachable'),{status:502});}
  // A refused session's body may name why (`error.reason`); every other non-200 body is dropped unread.
  if(response.status===401)return {status:401,body:await response.json().catch(()=>null)};
  if(response.status!==200){await response.body?.cancel().catch(()=>{});return {status:response.status};}
  let body;
  try{body=await response.json();}
  catch(error){throw Object.assign(Error(error?.name==='TimeoutError'?'gateway_timeout':'gateway_invalid_json'),{status:502});}
  return {status:200,body};
 }
 async function identify(value,{fresh=false}={}){
  const key=createHash('sha256').update(value).digest('hex'),hit=cache.get(key);
  if(!fresh&&hit&&hit.expires>now())return hit.result;
  const identity=await get('/api/muse/identity',value);
  let result;
  if(identity.status===401||identity.status===403||identity.status===303){
   const reason=identity.body?.error?.reason;
   result={state:'anonymous',reason:typeof reason==='string'&&REASON.test(reason)?reason:'session_rejected'};
  }
  else if(identity.status!==200)throw Object.assign(Error('gateway_identity_unavailable'),{status:502});
  else{
   const id=identity.body?.accountId;
   if(typeof id!=='string'||!/^\S+$/.test(id))throw Object.assign(Error('gateway_identity_invalid'),{status:502});
   const account={id,name:String(identity.body.username??'')};
   result={state:'signed-in',account,gatewayAdmin:identity.body.admin===true};
  }
  cache.set(key,{expires:now()+cacheMs,result});
  if(cache.size>500)for(const [entry,item] of cache)if(item.expires<=now())cache.delete(entry);
  return result;
 }
 function refreshOrganization(value){
  if(reading||now()-organizationReadAt<organizationMs)return;
  organizationReadAt=now();
  reading=(async()=>{
   const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(now());
   const team=await get('/api/workbench?scope=organization&from='+today+'&to='+today,value);
   if(team.status===200&&team.body?.administrator===true)onOrganization(team.body,now());
  })().catch(error=>console.error(JSON.stringify({level:'warn',code:'organization_refresh_failed',reason:String(error?.message??'').slice(0,60)})))
   .finally(()=>{reading=null;});
 }
 /**
  * Resolve who is viewing. For a viewer the gateway calls an administrator, also refresh the organization copy in the
  * background when it is older than `organizationMs`; the answer never waits for that refresh.
  * @param {string|undefined} cookieHeader Raw Cookie header from the browser, or `name=token` built from an account token.
  * @param {{fresh?:boolean}} options Ask the gateway again for requests that require a current login, including knowledge reads.
  * @returns {Promise<{state:'anonymous',reason:string}|{state:'signed-in',account:{id:string,name:string},gatewayAdmin:boolean,session:string}>} Viewer state; an anonymous one says why: `no_cookie`, `session_rejected`, or the gateway's own reason code.
  */
 async function viewer(cookieHeader,options){
  const value=cookieValue(cookieHeader,cookieName);
  if(!value)return {state:'anonymous',reason:'no_cookie'};
  const found=await identify(value,options);
  if(found.state!=='signed-in')return found;
  if(found.gatewayAdmin)refreshOrganization(value);
  return {...found,session:value};
 }
 /**
  * One call to the gateway's money ledger (`/api/muse/credit/*`) as the viewer, with their own session cookie. A refusal
  * comes back as its status with the gateway's `{code, reason}` body; an unreachable gateway throws 502.
  * @param {string} session The viewer's session cookie value.
  * @param {string} path Path with query, under `/api/muse/credit/`.
  * @param {{method?:'GET'|'POST',body?:object}} [options] A POST sends the JSON body with the public origin.
  * @returns {Promise<{status:number,body:any}>} Status and parsed body (null when it is not JSON).
  */
 async function credit(session,path,{method='GET',body}={}){
  if(!path.startsWith('/api/muse/credit/'))throw Error('credit_path');
  const headers={cookie:cookieName+'='+session,accept:'application/json'};
  if(method==='POST'){headers['content-type']='application/json';if(publicOrigin)headers.origin=publicOrigin;}
  let response;
  try{response=await request(origin+path,{method,headers,...method==='POST'?{body:JSON.stringify(body)}:{},signal:AbortSignal.timeout(timeoutMs),redirect:'manual'});}
  catch(error){throw Object.assign(Error(error?.name==='TimeoutError'?'gateway_timeout':'gateway_unreachable'),{status:502});}
  let parsed=null;
  try{parsed=await response.json();}catch{await response.body?.cancel().catch(()=>{});}
  return {status:response.status,body:parsed};
 }
 /**
  * Disable, enable, or sign one account out on every device, as the viewer, through the gateway's
  * `/api/admin/accounts/access`. The gateway decides who may change whom and answers only after the account's sessions are
  * revoked and its connections closed. After a change it accepts, every cached identity is dropped, so the changed account's
  * next console request asks the gateway again instead of riding the cache for up to `cacheMs`.
  * @param {string} session The viewer's session cookie value.
  * @param {{id?:string,action:'disable'|'enable'|'signout'|'novel_off'|'novel_on'|'novel_summary'}} change The account and what to do to it.
  * @returns {Promise<{status:number,body:any}>} The gateway's status and account change, novel summary or refusal.
  */
 async function access(session,{id,action}){
  const headers={cookie:cookieName+'='+session,accept:'application/json','content-type':'application/x-www-form-urlencoded'};
  if(publicOrigin)headers.origin=publicOrigin;
  let response;
  try{response=await request(origin+'/api/admin/accounts/access',{method:'POST',headers,body:new URLSearchParams(id===undefined?{action}:{id,action}).toString(),signal:AbortSignal.timeout(timeoutMs),redirect:'manual'});}
  catch(error){throw Object.assign(Error(error?.name==='TimeoutError'?'gateway_timeout':'gateway_unreachable'),{status:502});}
  let parsed=null;
  try{parsed=await response.json();}catch{await response.body?.cancel().catch(()=>{});}
  if(response.status===200&&action!=='novel_summary')cache.clear();
  return {status:response.status,body:parsed};
 }
 async function novelSummary(session){
  const answer=await access(session,{action:'novel_summary'});
  if(answer.status===404)return null;
  const body=answer.body;
  if(answer.status!==200||body?.version!==1||typeof body.network!=='boolean'||!Array.isArray(body.denied)||!Array.isArray(body.today))throw Error('novel_unavailable');
  const denied=new Set(body.denied),today=new Map();
  for(const row of body.today){
   const item=today.get(row.account)??{calls:0,requested:0,chapters:0,bytes:0,refusals:0};
   for(const key of Object.keys(item)){
    if(!Number.isSafeInteger(row[key])||row[key]<0)throw Error('novel_unavailable');
    item[key]+=row[key];
   }
   today.set(row.account,item);
  }
  return {network:body.network,denied,today};
 }
 return {viewer,credit,access,novelSummary};
}
