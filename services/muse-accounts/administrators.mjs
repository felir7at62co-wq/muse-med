/** Full administrator grants and removals over the Muse host's account token, each behind a one-time confirmation and the administrator password. */
import {randomBytes} from 'node:crypto';
import {validId} from './store.mjs';
import {accountProfile} from './account-profile.mjs';

const ROOT='/api/muse/administrators';
const PATHS=new Set([ROOT,ROOT+'/prepare',ROOT+'/confirm']);
const MAX_BODY=4096;
const MAX_PENDING=100;
const REFUSALS={
 ADMINISTRATOR_INVALID:[400,'invalid_change'],ADMINISTRATOR_REQUIRED:[403,'administrator_required'],ADMINISTRATOR_SELF:[409,'own_role'],
 ADMINISTRATOR_CHANGED:[409,'role_changed'],OWNER_NOT_CONFIGURED:[409,'owner_not_configured'],ACCOUNT_DISABLED:[409,'account_disabled'],
 FEISHU_COMPANY_REQUIRED:[409,'feishu_company_required'],ACCOUNT_PROTECTED:[409,'owner_protected'],LAST_ADMINISTRATOR:[409,'last_administrator'],
 ACCOUNT_REVISION_CHANGED:[401,'account_session_expired'],ADMINISTRATOR_PROTECTED:[409,'administrator_protected'],
};
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
const displayName=account=>[...new Set((account.feishuIdentities??[]).map(identity=>identity.name).filter(Boolean))].join(' / ')||account.username;

/** Read the owner account id from deployment settings without ever stopping the gateway: a missing, empty or malformed value leaves administrator grants and removals off.
 * @param {string|undefined} raw Setting value.
 * @param {(message:string)=>void} [warn] Receives one line when a non-empty value is unusable; the value itself is not repeated.
 * @returns {string|undefined} The owner account id, or undefined when grants and removals stay off.
 */
export function resolveOwnerId(raw,warn=message=>console.error(message)){
 const value=raw?.trim();
 if(!value)return undefined;
 if(validId(value))return value;
 warn('[muse-administrators] MUSE_OWNER_ACCOUNT_ID is not a valid account id; administrator grants and removals stay off.');
 return undefined;
}

function replyJson(res,status,value){res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(value));}

async function readJson(req){
 if(req.headers['content-type']?.split(';')[0].trim()!=='application/json')throw fail(415,'unsupported_media_type');
 if(Number(req.headers['content-length'])>MAX_BODY){req.resume();throw fail(413,'too_large');}
 const chunks=[];let size=0;
 for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY)throw fail(413,'too_large');chunks.push(chunk);}
 try{const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!value||typeof value!=='object'||Array.isArray(value))throw Error('not an object');return value;}
 catch{throw fail(400,'invalid_json');}
}

/**
 * Create the administrator routes.
 * Only a Bearer account token that a Muse host sends is accepted, and a request carrying Sec-Fetch-Site (a browser) is refused, so pages on the gateway's own domain cannot use an administrator's cookie here. Nothing here is a model tool.
 * @param {object} options Account store, administrator password service, the Feishu login application id (enterprise check), organization snapshot reader, clock, confirmation lifetime and kill switch.
 * @returns {{route:(req:import('node:http').IncomingMessage,res:import('node:http').ServerResponse,context:object)=>Promise<boolean>}} Route handler; true when it answered.
 */
export function createAdministrators({store,adminAccess,feishuAppId,organization,now=Date.now,confirmationMs=120_000,enabled=true}){
 const pending=new Map();
 const prune=()=>{for(const [key,value] of pending)if(value.expires<=now())pending.delete(key);};
 const view=account=>{
  const profile=accountProfile(account,{organizationSnapshot:organization?.getSnapshot?.()});
  return {id:account.id,name:displayName(account),admin:account.admin===true,disabled:account.disabled===true,createdAt:account.createdAt,lastLoginAt:account.lastLoginAt??null,
   departments:profile.organization.status==='available'?profile.organization.departments.map(department=>department.path):[]};
 };
 const available=()=>store.ownerId!==undefined&&adminAccess?.configured()===true;
 async function route(req,res,{path,session:s,currentSession,rate}){
  if(!PATHS.has(path))return false;
  try{
   if(!enabled)throw fail(404,'not_found');
   const bearer=req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1];
   // The gateway has already required Origin for a POST. A page script on this domain can send the HttpOnly cookie but cannot read
   // it, so it cannot name the token here. Browsers also mark every request with Sec-Fetch-Site; Node's fetch in the host does not.
   if(bearer===undefined||bearer!==s.token||req.headers['sec-fetch-site']!==undefined)throw fail(403,'host_token_required');
   if(!s.account.admin)throw fail(403,'administrator_required');
   if(path===ROOT){
    if(req.method!=='GET')throw fail(405,'method_not_allowed');
    const administrators=store.list().filter(account=>account.admin&&!account.disabled).map(account=>({id:account.id,name:displayName(account)}));
    replyJson(res,200,{version:1,self:s.id,ownerId:store.ownerId??null,available:available(),administrators});return true;
   }
   if(req.method!=='POST')throw fail(405,'method_not_allowed');
   if(!rate())throw fail(429,'rate_limited');
   const body=await readJson(req);
   if(path===ROOT+'/prepare'){
    if(!validId(body.id)||typeof body.admin!=='boolean'||typeof body.expected!=='boolean'||Object.keys(body).length!==3)throw fail(400,'invalid_change');
    if(!available())throw fail(503,'not_configured');
    const target=store.checkAdministrator(s.id,body.id,body.admin,{expected:body.expected,feishuAppId});
    prune();if(pending.size>=MAX_PENDING)throw fail(429,'rate_limited');
    const confirmation=randomBytes(24).toString('hex'),expiresAt=now()+confirmationMs;
    pending.set(confirmation,{actor:s.id,token:s.token,target:target.id,admin:body.admin,expected:body.expected,expires:expiresAt});
    replyJson(res,200,{version:1,confirmation,expiresAt,account:view(store.get(target.id)),to:body.admin});return true;
   }
   if(typeof body.confirmation!=='string'||typeof body.password!=='string'||Object.keys(body).length!==2)throw fail(400,'invalid_confirmation');
   const held=pending.get(body.confirmation);pending.delete(body.confirmation);
   if(!held||held.expires<=now()||held.actor!==s.id||held.token!==s.token)throw fail(409,'confirmation_expired');
   if(!available())throw fail(503,'not_configured');
   try{await adminAccess.verify(s.account,body.password,held.admin?'administrator-grant-password':'administrator-remove-password');}
   catch(error){throw fail(error.status===429?429:error.status===503?503:401,error.status===429?'password_locked':error.status===503?'not_configured':'password_incorrect');}
   const event=held.admin?'administrator-grant':'administrator-remove';
   try{await adminAccess.record(s.account,event,held.target);}
   catch(error){
    void error;
    // A grant that cannot be recorded does not happen; a removal still does.
    if(held.admin){console.error('[muse-administrators] The grant could not be recorded and was refused.');throw fail(503,'record_unavailable');}
    console.error('[muse-administrators] UNRECORDED administrator removal: actor='+s.id+' target='+held.target);
   }
   const authorized=()=>{const current=currentSession();return current?.token===s.token&&current.id===s.id&&current.account.admin===true;};
   const account=await store.setAdministrator(s.id,held.target,held.admin,{expected:held.expected,feishuAppId,validate:authorized});
   await adminAccess.record(s.account,event+'-done',held.target).catch(()=>console.error('[muse-administrators] The outcome of an administrator change was not recorded.'));
   replyJson(res,200,{version:1,account:{id:account.id,admin:account.admin}});return true;
  }catch(error){
   const [status,code]=error.status!==undefined?[error.status,error.code]:REFUSALS[error.code]??(/^(Account not found|Invalid account id)$/.test(error.message)?[404,'account_not_found']:[500,'unavailable']);
   if(status===500)console.error('[muse-administrators] An administrator change failed.');
   if(!res.headersSent)replyJson(res,status,{error:{code}});else res.destroy();
   return true;
  }
 }
 return {route};
}
