/** Authenticate Feishu v2 departure notifications with settings separate from the login configuration. */
import {createHash,createDecipheriv,timingSafeEqual} from 'node:crypto';
import {open,constants} from 'node:fs/promises';
import {feishuOrganizationAnchor} from './feishu-organization-coordinator.mjs';
const sha=x=>createHash('sha256').update(x).digest();
const equal=(a,b)=>typeof a==='string'&&timingSafeEqual(sha(a),sha(b));
const valid=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(x);

/**
 * Read private configuration on delivery to allow secure rotation without restarting the gateway.
 * @param {string|undefined} path Private JSON file, or unset to disable event processing.
 * @returns {Promise<object|null>} Settings for this delivery, or null when disabled.
 */
export async function eventKeys(path){
 if(!path)return null;
 const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  const stat=await file.stat();
  if(!stat.isFile()||stat.size>4096||(stat.mode&0o037)||![0,process.getuid()].includes(stat.uid))throw Error('event configuration');
  return JSON.parse(await file.readFile('utf8'));
 }finally{await file.close();}
}

/**
 * Process a bounded, authenticated event before browser session checks.
 * @param {import('node:http').IncomingMessage} req Incoming Feishu event.
 * @param {import('node:http').ServerResponse} res Response without account or credential details.
 * @param {object} options Application, store, private settings reader and optional request clock.
 * @returns {Promise<void>} Resolves after acknowledging or rejecting the delivery.
 */
export async function departureEvent(req,res,{config,store,keys,clock=Date.now}){
 const end=(code,value={})=>{
  res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'});
  res.end(JSON.stringify(value));
 };
 if(req.method!=='POST')return end(405);
 if(config?.appType!=='custom'||!valid(config.appId)||!keys)return end(503);
 let secret;
 try{secret=await keys();}catch{return end(503);}
 if(!secret||![secret.encryptKey,secret.verificationToken].every(k=>typeof k==='string'&&k.length>=16)||secret.appId!==config.appId)return end(503);
 const {encryptKey,verificationToken}=secret;
 const chunks=[];let bytes=0,data;
 try{
  for await(const c of req){bytes+=c.length;if(bytes>131072)return end(413);chunks.push(c);}
  const raw=Buffer.concat(chunks),encrypted=Buffer.from(JSON.parse(raw).encrypt,'base64');
  const ts=req.headers['x-lark-request-timestamp'],nonce=req.headers['x-lark-request-nonce'],sig=req.headers['x-lark-signature'];
  const signed=/^\d{10}$/.test(ts)&&Math.abs(clock()-Number(ts)*1000)<=300000&&valid(nonce)
   &&equal(sig,createHash('sha256').update(ts+nonce+encryptKey).update(raw).digest('hex'));
  const cipher=createDecipheriv('aes-256-cbc',sha(encryptKey),encrypted.subarray(0,16));
  data=JSON.parse(Buffer.concat([cipher.update(encrypted.subarray(16)),cipher.final()]));
  if(data.type==='url_verification'&&equal(data.token,verificationToken)&&valid(data.challenge))return end(200,{challenge:data.challenge});
  if(!signed)return end(403);
 }catch{return end(403);}
 const h=data?.header;
 if(data?.schema!=='2.0'||!equal(h?.token,verificationToken)||h.app_id!==config.appId||!valid(h.tenant_key)||!valid(h.event_id))return end(403);
 if(h.event_type!=='contact.user.deleted_v3')return end(200);
 const user=data.event?.object,openId=user?.open_id;
 if(!valid(openId)||!['string','number'].includes(typeof h.create_time)||!/^\d{13}$/.test(h.create_time))return end(400);
 if(user.status?.is_resigned!==undefined&&user.status.is_resigned!==true)return end(400);
 const eventAt=Number(h.create_time);
 if(eventAt>clock())return end(400);
 if(user.tenant_key!==undefined&&user.tenant_key!==h.tenant_key||user.app_id!==undefined&&user.app_id!==h.app_id)return end(403);
 const accounts=store.list(),anchor=feishuOrganizationAnchor(accounts,h.app_id);
 if(!anchor||anchor.tenantKey!==h.tenant_key)return end(403);
 const matches=i=>i.appId===h.app_id&&i.tenantKey===h.tenant_key&&i.openId===openId;
 const owners=accounts.filter(a=>a.feishuIdentities.some(matches));
 if(!owners.length)return end(200);
 if(owners.length!==1)return end(403);
 const account=owners[0];
 if(account.disabled)return end(200);
 const stillTrusted=()=>feishuOrganizationAnchor(store.list(),h.app_id)?.key===anchor.key;
 try{
  const outcome=await store.disableDeparted({id:account.id,identity:account.feishuIdentities.find(matches),revision:account.revision,stillTrusted,eventAt,eventId:h.event_id});
  if(outcome==='stale')return end(503);
  if(outcome==='protected'||outcome==='ambiguous')console.warn('[muse-accounts] Departure requires manual membership review',outcome);
  else console.info('[muse-accounts] departure event',outcome);
 }catch(error){
  console.error('[muse-accounts] Failed to record Feishu departure',error?.name);
  return end(503);
 }
 return end(200);
}
