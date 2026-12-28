/** Keep synchronization bound to a verified enterprise administrator identity. */
import {createFeishuOrgSync} from './feishu-organization.mjs';
const id=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(value);
const empty=()=>({status:'unavailable',updatedAt:null,departments:[],accounts:{}});

/**
 * Identify one enterprise and the exact administrator bindings that currently authorize it.
 * @param {object[]} accounts Current public account records.
 * @param {string} appId Enterprise application receiving a notification or performing a lookup.
 * @returns {{tenantKey:string,key:string}|null} Comparison key, or null for absent or conflicting evidence.
 */
export function feishuOrganizationAnchor(accounts,appId){
 const identities=accounts.filter(account=>account.admin&&!account.disabled).flatMap(admin=>
  (admin.feishuIdentities??[]).filter(identity=>identity.appId===appId).map(identity=>({
   adminId:admin.id,revision:admin.revision,openId:identity.openId,tenantKey:identity.tenantKey,
  })));
 if(!identities.length||identities.some(identity=>!id(identity.adminId)||!id(identity.openId)||!id(identity.tenantKey)))return null;
 const tenantKey=identities[0].tenantKey;
 if(identities.some(identity=>identity.tenantKey!==tenantKey))return null;
 const key=JSON.stringify([tenantKey,identities.map(identity=>JSON.stringify([identity.adminId,identity.revision,identity.openId])).sort()]);
 return {key,tenantKey};
}

/**
 * Resolve automatic directory revocation independently of OAuth scopes and event subscription.
 * @param {string|undefined} value Deployment value for MUSE_FEISHU_DEPARTURE_POLL.
 * @returns {boolean} Only an explicit on enables revocation during organization refresh.
 */
export function resolveFeishuDeparturePoll(value){
 if(value===undefined||value===''||value==='off')return false;
 if(value==='on')return true;
 throw Error('MUSE_FEISHU_DEPARTURE_POLL must be on or off');
}

/**
 * Keep organization synchronization bound to the enabled administrators' current verified Feishu identities.
 * @param {object} options Feishu app credentials, account store, optional fetch and clock, and concurrency limit.
 * @param {boolean} [options.departurePoll] Explicitly enable departure checks. Otherwise refresh only updates the organization snapshot.
 * @returns {object} Synchronous fail-closed snapshot, serialized refresh, and async close.
 */
export function createFeishuOrgCoordinator({config,store,fetchImpl=fetch,now=Date.now,concurrency=4,departurePoll=false}={}){
 if(!config||config.appType!=='custom'||!id(config.appId)||typeof config.appSecret!=='string'||config.appSecret.length<16||!store||typeof store.list!=='function')throw Error('Invalid Feishu organization coordinator configuration');
 if(typeof departurePoll!=='boolean'||departurePoll&&[store.feishuPollSnapshot,store.disableDeparted,store.confirmFeishuActive].some(method=>typeof method!=='function'))throw Error('Invalid Feishu departure polling configuration');
 let active,pending,pendingKey,rerun=false,closed=false,closing=Promise.resolve();
 const unavailable=()=>({...empty(),syncing:Boolean(pending)});
 function anchor(){
  try{return feishuOrganizationAnchor(store.list(),config.appId);}catch{return null;}
 }
 function getSnapshot(){
  if(closed)return unavailable();
  const before=anchor();
  if(!before||active&&before.key!==active.key){if(active)invalidate();return unavailable();}
  if(!active)return unavailable();
  const result=active.sync.getSnapshot(),after=anchor();
  if(!after||after.key!==before.key){invalidate();return unavailable();}
  return {...result,syncing:Boolean(pending)||result.syncing};
 }
 async function discard(){
  if(active){const previous=active;active=undefined;closing=Promise.all([closing,previous.sync.close()]).then(()=>{});}
  await closing;
 }
 function invalidate(){
  rerun=true;
  void discard().catch(error=>{
   // The old cache stays inaccessible even if cleanup fails.
   void error;
  });
 }
 async function run(){
  for(let attempt=0;attempt<3&&!closed;attempt++){
   rerun=false;const trusted=anchor();pendingKey=trusted?.key;
   if(!trusted){await discard();if(rerun||anchor())continue;return unavailable();}
   if(active&&active.key!==trusted.key)await discard();
   await closing;if(closed)return unavailable();
   const latest=anchor();if(!latest||latest.key!==trusted.key)continue;
   if(!active){
    const onStatus=async (evidence,resigned)=>{
     const stillTrusted=()=>!closed&&active?.key===trusted.key&&anchor()?.key===trusted.key;
     if(!stillTrusted())return;
     try{
      const outcome=resigned?await store.disableDeparted({...evidence,stillTrusted}):await store.confirmFeishuActive({...evidence,stillTrusted});
      if(outcome==='protected')console.error('[muse-accounts] Confirmed departure requires protected account handover');
      else if(outcome==='revoked')console.info('[muse-accounts] Confirmed departure disabled an account and ended its grants');
      else if(outcome==='unconfirmed'||outcome==='ambiguous'||outcome==='stale')console.warn('[muse-accounts] Feishu status requires manual membership review',outcome);
     }catch(error){
      // Preserve the last committed state on a storage error. Never log account details.
      console.error('[muse-accounts] Failed to record Feishu membership status',error?.name);
      throw error;
     }
    };
    active={key:trusted.key,sync:createFeishuOrgSync({config,expectedTenantKey:trusted.tenantKey,store,fetchImpl,now,concurrency,onStatus:departurePoll?onStatus:undefined})};
   }
   const selected=active;await selected.sync.refresh();
   const after=anchor();
   if(closed||rerun||!after||after.key!==trusted.key){if(active===selected)await discard();continue;}
   const result=selected.sync.getSnapshot(),verified=anchor();
   if(!verified||verified.key!==trusted.key){if(active===selected)await discard();continue;}
   return result;
  }
  await discard();return unavailable();
 }
 return {getSnapshot,refresh(){
  if(closed)return Promise.reject(Error('Feishu organization coordinator is closed'));
  if(pending){
   if(anchor()?.key!==pendingKey){rerun=true;if(active)invalidate();}
   return pending;
  }
  pending=run().catch(async()=>{await discard();return unavailable();}).finally(()=>{pending=undefined;pendingKey=undefined;});
  return pending;
 },async close(){closed=true;if(active)await active.sync.close();await pending;await discard();}};
}
