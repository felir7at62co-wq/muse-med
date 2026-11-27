/**
 * Reads identity and team data from the account gateway with the viewer's own session cookie.
 *
 * Identity and role are checked against the gateway on each request. The
 * organization directory is fetched only for administrator pages that use it.
 */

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
 * @param {{origin:string,cookieName:string,fetch?:typeof fetch,timeoutMs?:number,now?:()=>number}} options Loopback gateway origin, session cookie name and test seams.
 * @returns {{viewer(cookieHeader:string|undefined,options?:{includeOrganization?:boolean}):Promise<object>}} Viewer resolver.
 */
export function createGatewayReader({origin,cookieName,fetch:request=globalThis.fetch,timeoutMs=15_000,now=Date.now}){
 async function get(path,value){
  let response;
  try{response=await request(origin+path,{headers:{cookie:cookieName+'='+value,accept:'application/json'},signal:AbortSignal.timeout(timeoutMs),redirect:'manual'});}
  catch(error){throw Object.assign(Error(error?.name==='TimeoutError'?'gateway_timeout':'gateway_unreachable'),{status:502});}
  if(response.status!==200){await response.body?.cancel().catch(()=>{});return {status:response.status};}
  try{return {status:200,body:await response.json()};}
  catch(error){throw Object.assign(Error('gateway_response_invalid',{cause:error}),{status:502});}
 }
 /**
  * Resolve who is viewing and, for administrators, the organization view.
  * @param {string|undefined} cookieHeader Raw Cookie header from the browser.
  * @param {{includeOrganization?:boolean}} options Whether this page needs the administrator directory.
  * @returns {Promise<{state:'anonymous'}|{state:'member',account:object}|{state:'admin',account:object,organization?:object}>} Viewer state.
  */
 async function viewer(cookieHeader,{includeOrganization=false}={}){
  const value=cookieValue(cookieHeader,cookieName);
  if(!value)return {state:'anonymous'};
  const identity=await get('/api/muse/identity',value);
  if(identity.status===401||identity.status===403)return {state:'anonymous'};
  if(identity.status!==200)throw Object.assign(Error('gateway_identity_unavailable'),{status:502});
  const {accountId,username,admin}=identity.body??{};
  if(typeof accountId!=='string'||!accountId||typeof username!=='string'||!username||typeof admin!=='boolean')
   throw Object.assign(Error('gateway_identity_invalid'),{status:502});
  const account={id:accountId,name:username};
  if(!admin)return {state:'member',account};
  if(!includeOrganization)return {state:'admin',account};
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(now());
  const team=await get('/api/workbench?scope=organization&from='+today+'&to='+today,value);
  if(team.status===401)return {state:'anonymous'};
  if(team.status===403)return {state:'member',account};
  if(team.status!==200||team.body?.administrator!==true||!Array.isArray(team.body.members))
   throw Object.assign(Error('gateway_workbench_unavailable'),{status:502});
  const name=team.body.members.find(member=>member.id===accountId)?.name||username;
  return {state:'admin',account:{...account,name},organization:team.body};
 }
 return {viewer};
}
