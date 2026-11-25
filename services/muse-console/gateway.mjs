/**
 * Reads identity and team data from the account gateway with the viewer's own session cookie.
 *
 * The console holds no gateway credential: whatever it shows is what the gateway already lets this viewer see.
 * An administrator is whoever the gateway calls one in `/api/muse/identity`.
 */
import {createHash} from 'node:crypto';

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
 * Who the viewer is comes from `/api/muse/identity`, which the gateway answers from memory. The organization view also
 * totals a day's usage with several scans on the gateway's only thread, so one copy is read at most every
 * `organizationMs`, by one request at a time, and shown only to viewers the gateway has just called administrators.
 * @param {{origin:string,cookieName:string,fetch?:typeof fetch,timeoutMs?:number,cacheMs?:number,organizationMs?:number,now?:()=>number}} options Loopback gateway origin, session cookie name and test seams.
 * @returns {{viewer(cookieHeader:string|undefined,needs?:{organization?:boolean}):Promise<object>}} Viewer resolver.
 */
export function createGatewayReader({origin,cookieName,fetch:request=globalThis.fetch,timeoutMs=15_000,cacheMs=30_000,organizationMs=300_000,now=Date.now}){
 const cache=new Map();
 let organization=null,reading=null;
 async function get(path,value){
  let response;
  try{response=await request(origin+path,{headers:{cookie:cookieName+'='+value,accept:'application/json'},signal:AbortSignal.timeout(timeoutMs),redirect:'manual'});}
  catch(error){throw Object.assign(Error(error?.name==='TimeoutError'?'gateway_timeout':'gateway_unreachable'),{status:502});}
  if(response.status!==200){await response.body?.cancel().catch(()=>{});return {status:response.status};}
  return {status:200,body:await response.json()};
 }
 async function identify(value){
  const key=createHash('sha256').update(value).digest('hex'),hit=cache.get(key);
  if(hit&&hit.expires>now())return hit.result;
  const identity=await get('/api/muse/identity',value);
  let result;
  if(identity.status===401||identity.status===403||identity.status===303)result={state:'anonymous'};
  else if(identity.status!==200)throw Object.assign(Error('gateway_identity_unavailable'),{status:502});
  else{
   const account={id:String(identity.body?.accountId??''),name:String(identity.body?.username??'')};
   if(!account.id)throw Object.assign(Error('gateway_identity_invalid'),{status:502});
   result={state:identity.body.admin===true?'admin':'member',account};
  }
  cache.set(key,{expires:now()+cacheMs,result});
  if(cache.size>500)for(const [entry,item] of cache)if(item.expires<=now())cache.delete(entry);
  return result;
 }
 async function organizationOf(value){
  if(organization&&organization.expires>now())return organization;
  reading??=(async()=>{
   const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(now());
   const team=await get('/api/workbench?scope=organization&from='+today+'&to='+today,value);
   if(team.status!==200||team.body?.administrator!==true)throw Object.assign(Error('gateway_workbench_unavailable'),{status:502});
   organization={at:now(),expires:now()+organizationMs,value:team.body};
   return organization;
  })().finally(()=>{reading=null;});
  return reading;
 }
 /**
  * Resolve who is viewing and, for administrators, the organization view.
  * @param {string|undefined} cookieHeader Raw Cookie header from the browser.
  * @param {{organization?:boolean}} [needs] Pass `organization:false` where names and departments are not shown.
  * @returns {Promise<{state:'anonymous'}|{state:'member',account:object}|{state:'admin',account:object,organization:object|null,organizationAt:number|null}>} Viewer state.
  */
 async function viewer(cookieHeader,{organization:wanted=true}={}){
  const value=cookieValue(cookieHeader,cookieName);
  if(!value)return {state:'anonymous'};
  const found=await identify(value);
  if(found.state!=='admin')return found;
  const copy=wanted?await organizationOf(value):null;
  const name=copy?.value.members?.find(member=>member.id===found.account.id)?.name;
  return {...found,account:{...found.account,name:name||found.account.name},organization:copy?.value??null,organizationAt:copy?.at??null};
 }
 return {viewer};
}
