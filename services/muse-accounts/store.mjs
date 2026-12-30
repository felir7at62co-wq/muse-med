/** Serialized account updates, including revocation of credentials bound to an older account revision. */
import {randomBytes,scrypt as derive,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {readFile,writeFile,rename,mkdir,chmod} from 'node:fs/promises';
import {dirname} from 'node:path';
import {EventEmitter} from 'node:events';
import {validDeviceId} from './desktop-route.mjs';
import {accountGroups} from './account-groups.mjs';
const scrypt=promisify(derive);
export const validId=id=>typeof id==='string'&&/^[a-f0-9]{16}$/.test(id);
function name(value){if(typeof value!=='string')throw Error('用户名格式不正确');const display=value.normalize('NFKC');if(!/^[\p{Script=Han}A-Za-z0-9_-]{2,32}$/u.test(display))throw Error('用户名须为 2–32 位中文、字母、数字、下划线或连字符');return {display,key:display.toLowerCase()};}
function password(value){if(typeof value!=='string'||value.length<1||value.length>128)throw Error('密码须为 1–128 位');return value;}
async function hash(value){const salt=randomBytes(24).toString('hex');return {salt,hash:(await scrypt(password(value),salt,64)).toString('hex')};}
const hasPassword=a=>typeof a.salt==='string'&&typeof a.hash==='string';
const publicIdentity=({appId,tenantKey=null,openId,unionId,name,avatarUrl,boundAt,lastLoginAt,organization})=>({appId,tenantKey,openId,...unionId!==undefined?{unionId}:{},name,...avatarUrl!==undefined?{avatarUrl}:{},boundAt,lastLoginAt,...organization===undefined?{}:{organization:validateOrganization(organization)}});
const publicRecord=a=>a?(({id,username,admin,disabled,createdAt,revision,lastLoginAt=null,lastActivityAt=null,feishuIdentities=[],groups=[]})=>({id,username,admin,disabled,createdAt,revision,passwordLogin:hasPassword(a),lastLoginAt,lastActivityAt,feishuIdentities:feishuIdentities.map(publicIdentity),groups:accountGroups(groups)}))(a):null;
function reject(code,message){throw Object.assign(Error(message),{code});}
const externalId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(value);
const instant=value=>typeof value==='string'&&Number.isFinite(new Date(value).getTime())&&new Date(value).toISOString()===value;
function validateOrganization(value){
 const label=(item,max)=>typeof item==='string'&&item.length>0&&item.length<=max&&!/[\x00-\x1f\x7f-\x9f]/.test(item);
 if(!value||!['available','permission-required','unavailable'].includes(value.status)||!instant(value.syncedAt)||!Array.isArray(value.departments)||value.departments.length>100
  ||value.status!=='available'&&value.departments.length>0)reject('FEISHU_PROFILE_INVALID','Invalid Feishu organization profile');
 const departments=value.departments.map(department=>{
  if(!department||!externalId(department.id)||!label(department.name,200)||!label(department.path,20000)||!Array.isArray(department.pathIds)||department.pathIds.length>100||department.pathIds.some(id=>!externalId(id)))reject('FEISHU_PROFILE_INVALID','Invalid Feishu department');
  return {id:department.id,name:department.name,path:department.path,pathIds:[...department.pathIds]};
 });
 if(new Set(departments.map(department=>department.id)).size!==departments.length)reject('FEISHU_PROFILE_INVALID','Duplicate Feishu department');
 return {status:value.status,syncedAt:value.syncedAt,departments};
}
function feishuProfile(value){
 if(!value||!externalId(value.appId)||!externalId(value.openId)||value.tenantKey!=null&&!externalId(value.tenantKey)
  ||value.unionId!==undefined&&!externalId(value.unionId)||typeof value.name!=='string'||!value.name.trim()||value.name.length>200||/[\x00-\x1f\x7f-\x9f]/.test(value.name))reject('FEISHU_PROFILE_INVALID','Invalid Feishu identity profile');
 const profile={appId:value.appId,tenantKey:value.tenantKey??null,openId:value.openId,name:value.name};
 if(value.unionId!==undefined)profile.unionId=value.unionId;
 if(value.organization!==undefined)profile.organization=validateOrganization(value.organization);
 if(value.avatarUrl!==undefined){
  let avatar;try{avatar=new URL(value.avatarUrl);}catch{reject('FEISHU_PROFILE_INVALID','Invalid Feishu avatar URL');}
  if(typeof value.avatarUrl!=='string'||value.avatarUrl.length>2048||avatar.protocol!=='https:'||avatar.username||avatar.password||avatar.hash)reject('FEISHU_PROFILE_INVALID','Invalid Feishu avatar URL');
  profile.avatarUrl=value.avatarUrl;
 }
 return profile;
}
const identityKey=value=>JSON.stringify([value.appId,value.tenantKey??null,value.openId]);
// A directory response has no departure time. After a reactivation the same binding must
// first return an explicit non-resigned status before another undated departure is actionable.
function restartMembership(identity,at){
 identity.membership={since:Math.max(at,identity.membership?.since??0),awaitingActive:true};
}
function validateIdentityRecords(a,keys){
 if(a.lastDepartureAt!==undefined&&(!Number.isSafeInteger(a.lastDepartureAt)||a.lastDepartureAt<=0))throw Error('Invalid departure time');
 if(a.feishuIdentities===undefined)return;
 if(!Array.isArray(a.feishuIdentities))throw Error('Invalid Feishu identity records');
 for(const identity of a.feishuIdentities){
  feishuProfile(identity);
  if(identity.lastDepartureEventId!==undefined&&!externalId(identity.lastDepartureEventId))throw Error('Invalid Feishu departure event');
  const state=identity.membership;
  if(state!==undefined&&(!Number.isSafeInteger(state?.since)||state.since<=0||typeof state.awaitingActive!=='boolean'))throw Error('Invalid Feishu membership state');
  if(!instant(identity.boundAt)||identity.lastLoginAt!==null&&!instant(identity.lastLoginAt)||keys.has(identityKey(identity)))throw Error('Invalid or duplicate Feishu identity records');
  keys.add(identityKey(identity));
 }
}
const desktops=a=>a.desktopDevices??(validDeviceId(a.desktopDeviceId)?[{id:a.desktopDeviceId,name:`电脑 · ${a.desktopDeviceId.slice(0,8)}`,platform:'unknown',lastSeenAt:null}]:[]);
function validateDevices(a){
 if(a.desktopDevices===undefined)return;
 const list=a.desktopDevices;
 if(!Array.isArray(list)||list.length>1000||new Set(list.map(d=>d?.id)).size!==list.length||list.some(d=>!d||!validDeviceId(d.id)
  ||typeof d.name!=='string'||!d.name.trim()||d.name.length>80||/[\x00-\x1f\x7f]/.test(d.name)||!['win32','darwin','linux','unknown'].includes(d.platform)
  ||d.lastSeenAt!==null&&(!Number.isSafeInteger(d.lastSeenAt)||d.lastSeenAt<0||!Number.isFinite(new Date(d.lastSeenAt).getTime()))))throw Error('Invalid desktop device records');
}
// A full administrator role change, checked against the rows it will be written to.
function checkAdministrator(rows,find,{actorId,targetId,admin,expected,ownerId,feishuAppId}){
 if(typeof admin!=='boolean'||typeof expected!=='boolean'||admin===expected)reject('ADMINISTRATOR_INVALID','Invalid administrator change');
 const actor=find(rows,actorId),target=find(rows,targetId);
 if(!actor.admin||actor.disabled)reject('ADMINISTRATOR_REQUIRED','Only an enabled administrator can change administrators');
 if(actor.id===target.id)reject('ADMINISTRATOR_SELF','Administrators cannot change their own role');
 if(target.admin!==expected)reject('ADMINISTRATOR_CHANGED','The account role changed since it was shown');
 if(admin){
  if(ownerId===undefined)reject('OWNER_NOT_CONFIGURED','The owner account is not configured, so no other account can become an administrator');
  if(target.disabled)reject('ACCOUNT_DISABLED','Account disabled');
  if(feishuAppId!==undefined){
   // Organization synchronization runs as the administrators' Feishu identities and stops when they span enterprises.
   const ofApp=account=>(account.feishuIdentities??[]).filter(identity=>identity.appId===feishuAppId);
   const company=new Set(rows.filter(account=>account.admin&&!account.disabled).flatMap(ofApp).map(identity=>identity.tenantKey));
   const own=ofApp(target);
   if(company.size!==1||!externalId([...company][0])||own.length===0||own.some(identity=>!company.has(identity.tenantKey)))reject('FEISHU_COMPANY_REQUIRED','The account has no Feishu sign-in from the company');
  }
 }else{
  if(target.id===ownerId)reject('ACCOUNT_PROTECTED','The owner account keeps its administrator role');
  if(!rows.some(account=>account.id!==target.id&&account.admin&&!account.disabled))reject('LAST_ADMINISTRATOR','At least one enabled administrator must remain');
 }
 return target;
}
// Whether `actorId` may change `target`'s access, groups or password: nobody but the owner changes the owner or an administrator.
// Without a configured owner nobody is the owner, so no administrator account can be changed through an actor at all.
// A caller without an actor (setup and maintenance scripts) is not judged here.
function checkManaged(rows,find,{actorId,target,ownerId}){
 if(actorId===undefined)return;
 const actor=find(rows,actorId);
 if(!actor.admin||actor.disabled)reject('ADMINISTRATOR_REQUIRED','Only an enabled administrator can change accounts');
 if(target.id===ownerId&&actorId!==ownerId)reject('ACCOUNT_PROTECTED','Only the owner changes the owner account');
 if(target.admin&&actorId!==ownerId)reject('ADMINISTRATOR_PROTECTED','Only the owner changes an administrator account');
}
/** Open the account file.
 * @param {string} file Account file path.
 * @param {{ownerId?:string}} [options] `ownerId` is the company owner's account: it cannot be disabled, given a reset password or lose its administrator role, and other accounts can become administrators only when it is set.
 * @returns {Promise<object>} The account store.
 */
export async function openStore(file,{ownerId}={}){
 if(ownerId!==undefined&&!validId(ownerId))throw Error('Invalid owner account id');
 await mkdir(dirname(file),{recursive:true,mode:0o700});let accounts=[];
 try{
  const data=JSON.parse(await readFile(file,'utf8'));if(![1,2].includes(data.version)||!Array.isArray(data.accounts))throw Error('Invalid account store');accounts=data.accounts;
  const identities=new Set(),ids=new Set(),usernames=new Set();
  for(const a of accounts){
   const credentials=hasPassword(a)&&a.salt.length>0&&/^[a-f0-9]{128}$/.test(a.hash);
   const feishuOnly=data.version===2&&a.passwordLogin===false&&a.salt===undefined&&a.hash===undefined&&Array.isArray(a.feishuIdentities)&&a.feishuIdentities.length>0;
   if(!validId(a.id)||ids.has(a.id)||typeof a.key!=='string'||usernames.has(a.key)||!credentials&&!feishuOnly)throw Error('Invalid account record');
   if(a.lastLoginAt!==undefined&&!instant(a.lastLoginAt)||a.lastActivityAt!==undefined&&!instant(a.lastActivityAt))throw Error('Invalid account activity record');
   ids.add(a.id);usernames.add(a.key);validateDevices(a);validateIdentityRecords(a,identities);accountGroups(a.groups??[]);
  }
 }catch(e){if(e.code!=='ENOENT')throw e;}
 const events=new EventEmitter();let queue=Promise.resolve();
 function transaction(fn,commitIf){
  const run=queue.then(async()=>{
   const next=structuredClone(accounts),result=await fn(next);
   if(commitIf&&!commitIf(result))return result;
   const temp=file+'.'+randomBytes(8).toString('hex')+'.tmp';
   await writeFile(temp,JSON.stringify({version:2,accounts:next}),{mode:0o600});await chmod(temp,0o600);
   await rename(temp,file);accounts=next;return result;
  });
  queue=run.catch(()=>{});
  return run;
 }
 function find(rows,id){if(!validId(id))throw Error('Invalid account id');const a=rows.find(x=>x.id===id);if(!a)throw Error('Account not found');return a;}
 // A signed event names an instant. A directory read instead carries the membership
 // state from before the request, so a late reply cannot cross a binding or status change.
 async function applyFeishuStatus({id,revision,identity,stillTrusted,eventAt,eventId},resigned){
  const outcome=await transaction(rows=>{
   const a=rows.find(row=>row.id===id);
   if(!a||!Number.isSafeInteger(revision)||revision<1||revision>=Number.MAX_SAFE_INTEGER||
      a.revision!==revision||!identity?.tenantKey||!stillTrusted())return 'stale';
   const bindings=a.feishuIdentities?.filter(bound=>bound.appId===identity.appId)??[];
   const bound=bindings.find(value=>identityKey(value)===identityKey(identity));
   if(!bound)return 'stale';
   if(bindings.length!==1)return 'ambiguous';
   if(a.disabled)return 'disabled';
   const state=bound.membership;
   if(eventAt!==undefined||eventId!==undefined){
    if(!resigned||!externalId(eventId)||!Number.isSafeInteger(eventAt)||eventAt>Date.now())return 'ambiguous';
    if(eventId===bound.lastDepartureEventId||eventAt<=Math.max(Date.parse(bound.boundAt),state?.since??0,a.lastDepartureAt??0))return 'historical';
   }else{
    if(bound.boundAt!==identity.boundAt||state?.since!==identity.membership?.since||
       state?.awaitingActive!==identity.membership?.awaitingActive)return 'stale';
    if(!resigned){
     if(!state?.awaitingActive)return 'unchanged';
     state.awaitingActive=false;
     return 'active';
    }
    if(state?.awaitingActive)return 'unconfirmed';
   }
   if(a.id===ownerId||a.admin&&!rows.some(row=>row.id!==id&&row.admin&&!row.disabled))return 'protected';
   if(eventId!==undefined)bound.lastDepartureEventId=eventId;
   a.lastDepartureAt=Math.max(a.lastDepartureAt??0,eventAt??Date.now());
   a.disabled=true;a.revision++;
   return 'revoked';
  },result=>result==='active'||result==='revoked');
  if(outcome==='revoked')events.emit('change',id);
  return outcome;
 }
 return Object.assign(events,{
 get:id=>publicRecord(accounts.find(a=>a.id===id)),list:()=>accounts.map(publicRecord),
 create:(username,secret,{admin=false}={})=>transaction(async rows=>{const n=name(username);password(secret);if(rows.some(a=>a.key===n.key))throw Error('用户名已被使用');const a={id:randomBytes(8).toString('hex'),username:n.display,key:n.key,admin:!!admin,disabled:false,createdAt:new Date().toISOString(),revision:1,...await hash(secret)};rows.push(a);return publicRecord(a);}),
 authenticate:async(username,secret)=>{let n;try{n=name(username);password(secret);}catch{return null;}const a=accounts.find(x=>x.key===n.key);const candidate=await scrypt(secret,a?.salt||'muse-invalid-user-constant-salt',64);if(!a||!hasPassword(a)||!timingSafeEqual(candidate,Buffer.from(a.hash,'hex')))return null;const current=accounts.find(x=>x.id===a.id);return current&&!current.disabled&&current.revision===a.revision?publicRecord(current):null;},
 /** Resolve one verified application/tenant/open-ID identity without merging names. */
 resolveFeishuIdentity:(value,{bindAccountId,bindRevision,validateBinding}={})=>transaction(rows=>{
  const profile=feishuProfile(value),key=identityKey(profile),at=new Date().toISOString();
  let account;
  if(bindAccountId!==undefined){
   if(!validId(bindAccountId))reject('ACCOUNT_NOT_FOUND','Account not found');
   account=rows.find(a=>a.id===bindAccountId);if(!account)reject('ACCOUNT_NOT_FOUND','Account not found');
   if(account.disabled)reject('ACCOUNT_DISABLED','Account disabled');
   if(bindRevision!==undefined&&account.revision!==bindRevision)reject('ACCOUNT_REVISION_CHANGED','Account authorization changed');
   if(validateBinding!==undefined&&!validateBinding())reject('ACCOUNT_REVISION_CHANGED','Account authorization changed');
  }
  const owner=rows.find(a=>a.feishuIdentities?.some(identity=>identityKey(identity)===key));
  if(owner&&account&&owner.id!==account.id)reject('FEISHU_IDENTITY_CONFLICT','Feishu identity is already bound');
  account??=owner;
  if(account?.disabled)reject('ACCOUNT_DISABLED','Account disabled');
  if(!account){
   let id,username;do{id=randomBytes(8).toString('hex');username='feishu_'+id;}while(rows.some(a=>a.id===id||a.key===username));
   account={id,username,key:username,admin:false,disabled:false,createdAt:at,revision:1,passwordLogin:false,feishuIdentities:[]};rows.push(account);
  }
  const identities=account.feishuIdentities??[],previous=identities.find(identity=>identityKey(identity)===key);
  const identity={...profile,boundAt:previous?.boundAt??at,lastLoginAt:previous?.lastLoginAt??null};
  if(previous?.lastDepartureEventId)identity.lastDepartureEventId=previous.lastDepartureEventId;
  if(previous?.membership)identity.membership=previous.membership;
  if(previous&&bindAccountId!==undefined)restartMembership(identity,Date.parse(at));
  if(previous)identities.splice(identities.indexOf(previous),1,identity);else identities.push(identity);
  account.feishuIdentities=identities;
  return publicRecord(account);
 }),
 /** Record successful authentication; it does not revoke account sessions. */
 recordLogin:(id,{at=new Date().toISOString(),feishuIdentity,expectedRevision,validateLogin}={})=>transaction(rows=>{
  if(!instant(at))throw Error('Invalid account login time');const a=find(rows,id);if(a.disabled)reject('ACCOUNT_DISABLED','Account disabled');
  if(expectedRevision!==undefined&&a.revision!==expectedRevision||validateLogin!==undefined&&!validateLogin())reject('ACCOUNT_REVISION_CHANGED','Account authorization changed');
  if(feishuIdentity!==undefined){
   if(!externalId(feishuIdentity?.appId)||!externalId(feishuIdentity.openId)||feishuIdentity.tenantKey!=null&&!externalId(feishuIdentity.tenantKey))reject('FEISHU_PROFILE_INVALID','Invalid Feishu identity profile');
   const identity=a.feishuIdentities?.find(value=>identityKey(value)===identityKey(feishuIdentity));
   if(!identity)reject('FEISHU_IDENTITY_CONFLICT','Feishu identity is not bound to this account');
   if(!identity.lastLoginAt||identity.lastLoginAt<at)identity.lastLoginAt=at;
  }
  if(!a.lastLoginAt||a.lastLoginAt<at)a.lastLoginAt=at;return publicRecord(a);
 }),
 /** Record an explicit user task operation, excluding background heartbeats. */
 recordActivity:(id,{at=new Date().toISOString()}={})=>transaction(rows=>{
  if(!instant(at))throw Error('Invalid account activity time');const a=find(rows,id);if(a.disabled)reject('ACCOUNT_DISABLED','Account disabled');
  if(!a.lastActivityAt||a.lastActivityAt<at)a.lastActivityAt=at;return publicRecord(a);
 }),
 /** Save informational group assignments without changing sign-in authority or revoking sessions. */
 setGroups:(id,groups,{validateAssignment,actorId}={})=>transaction(rows=>{if(validateAssignment!==undefined&&!validateAssignment())reject('ACCOUNT_REVISION_CHANGED','Group assignment authorization changed');const a=find(rows,id);checkManaged(rows,find,{actorId,target:a,ownerId});a.groups=accountGroups(groups);return publicRecord(a);}),
 ownerId,
 /** Run the same target and actor checks before a separate service changes an account entitlement. */
 checkManagedAccess(actorId,id){checkManaged(accounts,find,{actorId,target:find(accounts,id),ownerId});},
 /** Private polling snapshot. Membership checks never enter public account profiles or session data. */
 feishuPollSnapshot:()=>accounts.map(({id,revision,disabled,feishuIdentities=[]})=>({
  id,revision,disabled,feishuIdentities:feishuIdentities.map(({appId,tenantKey,openId,boundAt,membership})=>
   ({appId,tenantKey,openId,boundAt,membership:membership&&{...membership}})),
 })),
 /** A current, verified departure invalidates all earlier login, MCP access and refresh credentials. */
 disableDeparted:evidence=>applyFeishuStatus(evidence,true),
 /** A positive directory observation only permits future checks. It never enables an account. */
 confirmFeishuActive:evidence=>applyFeishuStatus(evidence,false),
 setDisabled:async(id,disabled,{actorId}={})=>{const a=await transaction(rows=>{const a=find(rows,id);checkManaged(rows,find,{actorId,target:a,ownerId});
  if(disabled&&!a.disabled){if(a.id===ownerId)reject('ACCOUNT_PROTECTED','The owner account cannot be disabled');if(a.admin&&!rows.some(other=>other.id!==a.id&&other.admin&&!other.disabled))reject('LAST_ADMINISTRATOR','At least one enabled administrator must remain');}
  if(!disabled&&a.disabled){
   const at=Date.now();
   for(const identity of a.feishuIdentities??[])restartMembership(identity,at);
  }
  a.disabled=!!disabled;a.revision++;return publicRecord(a);});events.emit('change',id);return a;},
 /** Sign an account out on every device without changing anything else: the revision moves, so every session issued before
  * stops working and the gateway closes its live connections. A person may sign themselves out; anyone else follows the
  * same rules as disabling (only the owner signs out the owner or an administrator). */
 signOutEverywhere:async(id,{actorId}={})=>{const a=await transaction(rows=>{const a=find(rows,id);if(actorId!==id)checkManaged(rows,find,{actorId,target:a,ownerId});
  a.revision++;return publicRecord(a);});events.emit('change',id);return a;},
 /** Check a full administrator change without writing it; throws the coded refusal `setAdministrator` would. */
 checkAdministrator:(actorId,targetId,admin,{expected,feishuAppId}={})=>publicRecord(checkAdministrator(accounts,find,{actorId,targetId,admin,expected,ownerId,feishuAppId})),
 /** Grant or remove full administration after checking actor, target, enterprise and the remaining administrators in one transaction; removal signs the account out everywhere. */
 setAdministrator:async(actorId,targetId,admin,{expected,feishuAppId,validate}={})=>{
  const a=await transaction(rows=>{
   if(validate!==undefined&&!validate())reject('ACCOUNT_REVISION_CHANGED','Administrator authorization changed');
   const target=checkAdministrator(rows,find,{actorId,targetId,admin,expected,ownerId,feishuAppId});
   target.admin=admin;if(!admin)target.revision++;return publicRecord(target);
  });
  if(!admin)events.emit('change',targetId);return a;
 },
 resetPassword:async(id,secret,{actorId}={})=>{const a=await transaction(async rows=>{const a=find(rows,id);checkManaged(rows,find,{actorId,target:a,ownerId});if(a.id===ownerId)reject('ACCOUNT_PROTECTED','The owner account password cannot be reset by another administrator');Object.assign(a,await hash(secret));if(a.passwordLogin===false)a.passwordLogin=true;a.revision++;return publicRecord(a);});events.emit('change',id);return a;},
 // Verification and replacement share the serialized transaction, so a stale
 // original password cannot win a race against another password change.
 changePassword:async(id,original,secret)=>{const a=await transaction(async rows=>{const a=find(rows,id);password(original);password(secret);const candidate=await scrypt(original,a.salt||'muse-invalid-user-constant-salt',64);if(a.disabled||!hasPassword(a)||!timingSafeEqual(candidate,Buffer.from(a.hash,'hex')))throw Error('原密码不正确');Object.assign(a,await hash(secret));a.revision++;return publicRecord(a);});events.emit('change',id);return a;},
 desktopDevices:id=>structuredClone(desktops(find(accounts,id))),
 // Installation metadata belongs only to its authenticated account. At the limit, the offline installation seen
 // longest ago makes room for a new one; `online` names installations that must stay, and with all of them online
 // the new installation is refused.
 bindDesktop:(id,device,{maxDevices=20,online=()=>false}={})=>transaction(rows=>{
  if(!validDeviceId(device.id)||typeof device.name!=='string'||!device.name.trim()||device.name.length>80||/[\x00-\x1f\x7f]/.test(device.name)
   ||!['win32','darwin','linux','unknown'].includes(device.platform)||!Number.isSafeInteger(device.lastSeenAt)||device.lastSeenAt<0)throw Error('Invalid desktop metadata');
  const a=find(rows,id);if(a.disabled)throw Error('Account disabled');
  const list=desktops(a),existing=list.find(d=>d.id===device.id);
  if(!existing)while(list.length>=maxDevices){
   const stale=list.filter(d=>!online(d.id)).reduce((oldest,d)=>oldest===undefined||(d.lastSeenAt??-1)<(oldest.lastSeenAt??-1)?d:oldest,undefined);
   if(stale===undefined)throw Error('Desktop device limit reached');
   list.splice(list.indexOf(stale),1);
  }
  if(existing)Object.assign(existing,device);else list.push({...device});
  a.desktopDevices=list;
 })
 });
}
