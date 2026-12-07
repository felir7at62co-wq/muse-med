/** Server-side Feishu login with browser-bound, single-use authorization attempts. */
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {isAbsolute} from 'node:path';
import {FEISHU_ORGANIZATION_SCOPES,readFeishuOrganization} from './feishu-organization.mjs';
import {SESSION_COOKIE_MAX_AGE_S} from './session-store.mjs';

const AUTHORIZATION_URL='https://accounts.feishu.cn/open-apis/authen/v1/authorize';
const TOKEN_URLS=Object.freeze({v3:'https://accounts.feishu.cn/oauth/v3/token',v2:'https://open.feishu.cn/open-apis/authen/v2/oauth/token'});
const USER_INFO_URL='https://open.feishu.cn/open-apis/authen/v1/user_info';
const CALLBACK_PATH='/auth/feishu/callback';
const digest=value=>createHash('sha256').update(value).digest();
const token=()=>randomBytes(32).toString('base64url');
const validToken=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value);
const identifier=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(value);
const text=(value,max)=>typeof value==='string'&&value.length>0&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value);
const attribute=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const pageHeaders={'content-type':'text/html; charset=utf-8','referrer-policy':'no-referrer','content-security-policy':"default-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"};
const failureMetadata=new WeakMap();

function operationFailure(reason,{httpStatus,providerCode}={}){
 const error=Error('Feishu operation failed');
 failureMetadata.set(error,{reason,...Number.isInteger(httpStatus)&&httpStatus>=100&&httpStatus<=599?{httpStatus}:{},...Number.isSafeInteger(providerCode)?{providerCode}:{}});
 return error;
}

function failureReason(error,stage,signal){
 const known=failureMetadata.get(error);if(known)return known;
 if(signal.reason?.name==='TimeoutError'||error?.name==='TimeoutError')return {reason:'timeout'};
 if(signal.aborted||error?.name==='AbortError')return {reason:'aborted'};
 if(error?.code==='FEISHU_PROFILE_INVALID'||stage==='profile_validate')return {reason:'profile_invalid'};
 if(error?.code==='FEISHU_IDENTITY_CONFLICT')return {reason:'identity_conflict'};
 if(['ACCOUNT_DISABLED','ACCOUNT_REVISION_CHANGED','ACCOUNT_NOT_FOUND'].includes(error?.code))return {reason:'account_unavailable'};
 if(['token_exchange','user_info'].includes(stage))return {reason:'network'};
 if(['identity_store','login_record'].includes(stage))return {reason:'store_failure'};
 if(stage==='session_issue')return {reason:'session_failure'};
 if(stage==='desktop_approval')return {reason:'desktop_authorization_expired'};
 return {reason:'internal_error'};
}

function reportFailure(diagnostic){console.warn('[muse-feishu-login] verification_failed '+JSON.stringify(diagnostic));}

function resolveConfig(value,publicOrigin,environment='production'){
 if(!['development','production'].includes(environment))throw Error('Invalid Feishu login environment');
 if(!value||typeof value!=='object'||Array.isArray(value)
  ||Object.keys(value).some(key=>!['appId','appSecret','appType','redirectUri','tokenEndpointVersion','requestTimeoutMs','attemptTtlMs','maxAttempts','requestRatePerMinute','organizationSync'].includes(key))
  ||!/^cli_[A-Za-z0-9_-]{1,128}$/.test(value.appId)||!text(value.appSecret,4096)||value.appSecret.length<16||!['custom','store'].includes(value.appType))throw Error('Invalid Feishu login configuration');
 let origin,redirect;
 try{origin=new URL(publicOrigin);redirect=new URL(value.redirectUri);}catch{throw Error('Invalid Feishu login callback');}
 const localDevelopment=environment==='development'&&origin.protocol==='http:'&&['localhost','127.0.0.1'].includes(origin.hostname);
 if(origin.protocol!=='https:'&&!localDevelopment||origin.username||origin.password||redirect.href!==origin.origin+CALLBACK_PATH)throw Error('Feishu login requires the exact HTTPS callback, or a development loopback callback');
 const config={...value,tokenEndpointVersion:value.tokenEndpointVersion===undefined?'v3':value.tokenEndpointVersion,requestTimeoutMs:value.requestTimeoutMs??15000,attemptTtlMs:value.attemptTtlMs??300000,maxAttempts:value.maxAttempts??1000,requestRatePerMinute:value.requestRatePerMinute??60};
 if(!['v3','v2'].includes(config.tokenEndpointVersion))throw Error('Invalid Feishu token endpoint version');
 if(config.organizationSync!==undefined&&typeof config.organizationSync!=='boolean')throw Error('Invalid Feishu organization sync policy');
 if(!Number.isSafeInteger(config.requestTimeoutMs)||config.requestTimeoutMs<1000||config.requestTimeoutMs>60000
  ||!Number.isSafeInteger(config.attemptTtlMs)||config.attemptTtlMs<60000||config.attemptTtlMs>600000
  ||!Number.isSafeInteger(config.maxAttempts)||config.maxAttempts<1||config.maxAttempts>10000
  ||!Number.isSafeInteger(config.requestRatePerMinute)||config.requestRatePerMinute<1||config.requestRatePerMinute>1000)throw Error('Invalid Feishu login policy');
 return Object.freeze(config);
}

/** Load server-only Feishu credentials and OAuth policy; tokenEndpointVersion selects fixed v3 (default) or v2 URLs without fallback.
 * @param {string|undefined} file Absolute private JSON file, omitted when login is disabled.
 * @param {object} options Public origin and environment; HTTP is limited to explicit development on localhost or 127.0.0.1.
 * @returns {Promise<object|undefined>} Validated credentials and policy, or undefined when disabled.
 */
export async function loadFeishuLoginConfig(file,{publicOrigin,environment='production'}={}){
 if(file===undefined)return;
 if(typeof file!=='string'||!isAbsolute(file))throw Error('MUSE_FEISHU_LOGIN_CONFIG must be an absolute private file');
 const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  const info=await handle.stat();
  if(!info.isFile()||info.size>16384||process.platform!=='win32'&&(info.mode&0o077)!==0)throw Error('Feishu login configuration must be an owner-only regular file');
  let value;try{value=JSON.parse(await handle.readFile('utf8'));}catch{throw Error('Invalid Feishu login configuration JSON');}
  return resolveConfig(value,publicOrigin,environment);
 }finally{await handle.close();}
}

function cookieValue(req,name){
 const values=(req.headers.cookie??'').split(';').map(part=>part.trim()).filter(part=>part.startsWith(name+'='));
 return values.length===1?values[0].slice(name.length+1):undefined;
}

async function responseJson(response){
 if(!response.body)throw operationFailure(response.ok?'invalid_response':'http_error',{httpStatus:response.status});
 const chunks=[];let size=0;
 for await(const chunk of response.body){size+=chunk.length;if(size>65536)throw operationFailure('response_too_large',{httpStatus:response.status});chunks.push(chunk);}
 let value;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw operationFailure(response.ok?'invalid_response':'http_error',{httpStatus:response.status});}
 const object=value&&typeof value==='object'&&!Array.isArray(value),providerCode=object&&Number.isSafeInteger(value.code)?value.code:undefined;
 if(!response.ok)throw operationFailure('http_error',{httpStatus:response.status,providerCode});
 if(!object||value.code!==0)throw operationFailure(providerCode===undefined?'invalid_response':'provider_rejected',{httpStatus:response.status,providerCode});
 return value;
}

function profileOf(data,appId){
 if(!data||!identifier(data.open_id)||!text(data.name,200)
  ||data.tenant_key!=null&&data.tenant_key!==''&&!identifier(data.tenant_key)
  ||data.union_id!=null&&data.union_id!==''&&!identifier(data.union_id))throw Error('Invalid Feishu profile');
 let avatarUrl;
 if(data.avatar_url!=null&&data.avatar_url!==''){
  if(!text(data.avatar_url,2048))throw Error('Invalid Feishu profile');
  try{const url=new URL(data.avatar_url);if(url.protocol!=='https:'||url.username||url.password)throw Error('Invalid avatar');avatarUrl=url.href;}catch{throw Error('Invalid Feishu profile');}
 }
 return {appId,openId:data.open_id,name:data.name,...data.tenant_key?{tenantKey:data.tenant_key}:{},...data.union_id?{unionId:data.union_id}:{},...avatarUrl?{avatarUrl}:{}};
}

/** Create browser OAuth routes; access tokens never leave the current callback operation.
 * @param {object} options Gateway dependencies and optional onFailure sink receiving only a fixed stage, reason, elapsed milliseconds and numeric HTTP/provider codes; the default logs these safe fields.
 * @returns {object} Route handler and shutdown method; disabled configuration handles no routes.
 */
export function createFeishuLogin({config,publicOrigin,environment='production',store,session,sessionStore,sessionTtlMs,cookieName,originOK,rate,form,reply,page,returnPath,desktopConsent,now=Date.now,fetchImpl=fetch,allowAccount=()=>true,onFailure=reportFailure}){
 if(config===undefined)return {enabled:false,handle:async()=>false,close:async()=>{}};
 config=resolveConfig(config,publicOrigin,environment);
 const tokenUrl=TOKEN_URLS[config.tokenEndpointVersion];
 if(typeof onFailure!=='function')throw Error('Invalid Feishu failure diagnostic sink');
 if(!/^__Host-[A-Za-z0-9_-]+$/.test(cookieName)||!Number.isSafeInteger(sessionTtlMs)||sessionTtlMs<=0)throw Error('Invalid Feishu session policy');
 const nonceCookie=cookieName+'-feishu',attempts=new Map(),usedCodes=new Map(),operations=new Set(),controllers=new Set();let closed=false;
 const clearCookie=`${nonceCookie}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
 function prune(){const time=now();for(const[id,a]of attempts)if(a.expiresAt<=time)attempts.delete(id);for(const[key,expiresAt]of usedCodes)if(expiresAt<=time)usedCodes.delete(key);}
 function failure(res,status,message){reply(res,status,page('飞书登录未完成',`<h1>飞书登录未完成</h1><p>${message}</p><p><a href="/login">返回登录</a></p>`,true),pageHeaders);}
 function bindCurrent(a){
  if(a.desktopConsent&&!desktopConsent.feishuConsentCurrent(a.desktopConsent))return false;
  if(a.bindAccountId===undefined)return true;
  const current=sessionStore.get(a.browserToken),account=store.get(a.bindAccountId);
  return !!current&&current.id===a.bindAccountId&&current.revision===a.bindRevision&&!!account&&!account.disabled&&account.revision===a.bindRevision;
 }
 async function callback(req,res,url){
  prune();const state=url.searchParams.get('state'),a=validToken(state)&&attempts.get(state),nonce=cookieValue(req,nonceCookie);
  if(!a||!validToken(nonce)||!timingSafeEqual(a.nonceHash,digest(nonce))||url.searchParams.getAll('state').length!==1){failure(res,410,'登录链接已失效，请重新发起。');return;}
  // Consume before the first await so concurrent callbacks cannot redeem the same attempt.
  attempts.delete(state);res.setHeader('set-cookie',clearCookie);
  if(url.searchParams.has('error')){failure(res,400,'已取消飞书授权，请按需要重新登录。');return;}
  const code=url.searchParams.get('code');
  if(typeof code!=='string'||!/^[A-Za-z0-9_-]{1,2048}$/.test(code)||url.searchParams.getAll('code').length!==1){failure(res,400,'授权信息无效，请重新发起登录。');return;}
  const codeHash=digest(code).toString('hex');
  if(usedCodes.has(codeHash)){failure(res,410,'授权信息已使用，请重新发起登录。');return;}
  if(usedCodes.size>=config.maxAttempts){failure(res,503,'登录繁忙，请稍后重新发起。');return;}
  usedCodes.set(codeHash,now()+300000);
  if(!bindCurrent(a)){failure(res,403,'原 Muse 登录已失效，请重新登录后绑定飞书。');return;}
  const controller=new AbortController(),abort=()=>controller.abort();controllers.add(controller);
  req.once('aborted',abort);res.once('close',abort);
  let signal=AbortSignal.any([controller.signal,AbortSignal.timeout(config.requestTimeoutMs)]);
  let credential,stage='token_exchange';const startedAt=performance.now();
  try{
   const tokenResponse=await fetchImpl(tokenUrl,{method:'POST',redirect:'error',signal,headers:{'content-type':'application/json; charset=utf-8'},body:JSON.stringify({grant_type:'authorization_code',client_id:config.appId,client_secret:config.appSecret,redirect_uri:config.redirectUri,code,code_verifier:a.verifier})});
   const tokenResult=await responseJson(tokenResponse);
   if(!text(tokenResult.access_token,16384)||tokenResult.token_type!=='Bearer')throw operationFailure('invalid_response',{httpStatus:tokenResponse.status});
   signal.throwIfAborted();if(closed||!bindCurrent(a))throw Object.assign(Error('Account revision changed'),{code:'ACCOUNT_REVISION_CHANGED'});
   stage='user_info';
   const userResult=await responseJson(await fetchImpl(USER_INFO_URL,{method:'GET',redirect:'error',signal,headers:{authorization:'Bearer '+tokenResult.access_token}}));
   signal.throwIfAborted();if(closed||!bindCurrent(a))throw Object.assign(Error('Account revision changed'),{code:'ACCOUNT_REVISION_CHANGED'});
   stage='profile_validate';
   const profile=profileOf(userResult.data,config.appId);
   // Departments are read unless the configuration sets organizationSync to false; then sign-in stores no department record.
   if(config.organizationSync!==false){
    profile.organization=await readFeishuOrganization({accessToken:tokenResult.access_token,openId:profile.openId,
     signal:AbortSignal.any([controller.signal,AbortSignal.timeout(config.requestTimeoutMs)]),fetchImpl,now});
    signal=AbortSignal.any([controller.signal,AbortSignal.timeout(config.requestTimeoutMs)]);
    signal.throwIfAborted();if(closed||!bindCurrent(a))throw Object.assign(Error('Account revision changed'),{code:'ACCOUNT_REVISION_CHANGED'});
   }
   stage='identity_store';
   const account=await store.resolveFeishuIdentity(profile,a.bindAccountId===undefined?{}:{bindAccountId:a.bindAccountId,bindRevision:a.bindRevision,validateBinding:()=>!signal.aborted&&!closed&&bindCurrent(a)});
   signal.throwIfAborted();if(closed||!bindCurrent(a)||account.disabled||!allowAccount(account)||store.get(account.id)?.revision!==account.revision)throw Object.assign(Error('Account unavailable'),{code:'ACCOUNT_DISABLED'});
   stage='session_issue';
   credential=await sessionStore.issue({id:account.id,revision:account.revision,expiry:now()+sessionTtlMs});
   const loginValid=()=>{const current=store.get(account.id),issued=sessionStore.get(credential);return !signal.aborted&&!closed&&!!current&&!current.disabled&&current.revision===account.revision&&!!issued&&issued.id===account.id&&issued.revision===account.revision&&bindCurrent(a);};
   if(!loginValid())throw Object.assign(Error('Account unavailable'),{code:'ACCOUNT_REVISION_CHANGED'});
   stage='login_record';
   await store.recordLogin(account.id,{at:new Date(now()).toISOString(),feishuIdentity:profile,expectedRevision:account.revision,validateLogin:loginValid});
   if(!loginValid())throw Object.assign(Error('Account unavailable'),{code:'ACCOUNT_REVISION_CHANGED'});
   stage='desktop_approval';
   if(a.desktopConsent&&!desktopConsent.approveFeishuConsent(a.desktopConsent,{token:credential,account}))throw Object.assign(Error('Device authorization expired'),{code:'ACCOUNT_REVISION_CHANGED'});
   const destination=attribute(a.bindAccountId===undefined?returnPath(a.desktopLogin):'/account?feishu=bound');
   // A rendered first-party document starts the next navigation with the Strict session cookie.
   const content=a.desktopConsent?'<h1>登录成功</h1><p>请返回 MUSE，桌面端将自动完成登录。</p>':`<h1>MUSE</h1><p>飞书身份已确认，正在继续登录。</p><p><a href="${destination}">继续 →</a></p><meta http-equiv="refresh" content="0;url=${destination}">`;
   reply(res,200,page('MUSE',content,true),{...pageHeaders,'set-cookie':[clearCookie,`${cookieName}=${credential}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${SESSION_COOKIE_MAX_AGE_S}`]});
  }catch(error){
   const diagnostic={stage,elapsedMs:Math.max(0,Math.round(performance.now()-startedAt)),...failureReason(error,stage,signal)};
   try{await onFailure(diagnostic);}catch(diagnosticError){
    // An unavailable diagnostic sink cannot suppress revocation or the original failure response.
    void diagnosticError;
   }
   if(credential){
    try{await sessionStore.revoke(credential);}catch(revokeError){
     // A failed durable revocation must not be presented as a completed login.
     void revokeError;if(!res.destroyed)failure(res,500,'登录未完成，请稍后重新发起。');return;
    }
   }
   if(res.destroyed)return;
   if(error.code==='FEISHU_IDENTITY_CONFLICT')failure(res,409,'这个飞书身份已绑定其他 Muse 账号，请使用原账号登录。');
   else if(['ACCOUNT_DISABLED','ACCOUNT_REVISION_CHANGED','ACCOUNT_NOT_FOUND'].includes(error.code))failure(res,403,'Muse 账号不可用或原登录已失效，请重新登录后重试。');
   else failure(res,502,'未能完成飞书身份验证，请重新发起；如仍失败，请联系管理员检查应用配置和可用范围。');
  }finally{controllers.delete(controller);req.off('aborted',abort);res.off('close',abort);}
 }
 async function handle(req,res,path){
  if(!['/auth/feishu/start','/auth/feishu/bind',CALLBACK_PATH].includes(path))return false;
  if(closed){failure(res,503,'登录服务正在重启，请稍后重试。');return true;}
  const methods=path==='/auth/feishu/start'?['GET','POST']:path==='/auth/feishu/bind'?['POST']:['GET'];
  if(!methods.includes(req.method)){reply(res,405,'',{allow:methods.join(', ')});return true;}
  if(!rate(req,'feishu-login:'+path,config.requestRatePerMinute)){reply(res,429,'请稍后再试',{'retry-after':'60'});return true;}
  const url=new URL(req.url,publicOrigin);
  if(path===CALLBACK_PATH){const work=callback(req,res,url);operations.add(work);try{await work;}finally{operations.delete(work);}return true;}
  if(!originOK(req,req.method==='POST')){reply(res,403);return true;}
  const browser=path==='/auth/feishu/bind'?session(req):undefined;
  if(path==='/auth/feishu/bind'&&!browser){reply(res,303,'',{location:'/login'});return true;}
  const fields=req.method==='POST'?await form(req):url.searchParams;
  if(closed){failure(res,503,'登录服务正在重启，请稍后重试。');return true;}
  prune();if(attempts.size>=config.maxAttempts){failure(res,503,'登录繁忙，请稍后重试。');return true;}
  const consent=path==='/auth/feishu/start'&&req.method==='POST'?desktopConsent?.consumeFeishuConsent(req,fields):undefined;
  if(path==='/auth/feishu/start'&&req.method==='POST'&&!consent){failure(res,410,'设备授权已失效，请返回 Muse 重新发起。');return true;}
  const state=token(),nonce=token(),verifier=token();
  attempts.set(state,{nonceHash:digest(nonce),verifier,expiresAt:now()+config.attemptTtlMs,desktopLogin:fields.get('desktop_login'),...consent?{desktopConsent:consent}:{},...browser?{bindAccountId:browser.id,bindRevision:browser.account.revision,browserToken:browser.token}:{}});
  const authorize=new URL(AUTHORIZATION_URL);
  if(config.organizationSync!==false)authorize.searchParams.set('scope',FEISHU_ORGANIZATION_SCOPES);
  for(const[key,value]of Object.entries({client_id:config.appId,response_type:'code',redirect_uri:config.redirectUri,state,code_challenge:digest(verifier).toString('base64url'),code_challenge_method:'S256',...browser?{prompt:'consent'}:{}}))authorize.searchParams.set(key,value);
  reply(res,303,'',{location:authorize.href,'set-cookie':`${nonceCookie}=${nonce}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${Math.ceil(config.attemptTtlMs/1000)}`});return true;
 }
 return {enabled:true,appType:config.appType,handle,async close(){closed=true;attempts.clear();usedCodes.clear();for(const controller of controllers)controller.abort();await Promise.allSettled([...operations]);}};
}
