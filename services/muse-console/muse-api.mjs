/**
 * The Muse interface on the console: list what this account may do, prepare a change, and perform it.
 *
 * Reached only through `/console/api/muse/…`, which refuses browser origins and needs the person's own account token, so
 * a page cannot call it and a request that came from a browser gets nothing. What it answers is what the pages would:
 * every ability runs under the console's own role rules. A change is prepared first — the card text and the state it was
 * planned against — then performed with the token preparation returned; a change made by someone else in between is
 * refused rather than overwritten. Prepared changes live in memory and expire.
 *
 * A feedback change goes to the gateway with the viewer's own session cookie, exactly as the console page does, plus
 * `x-muse-via: muse`. That header marks the history entry (`via: "muse"`) and grants nothing.
 */
import {randomBytes} from 'node:crypto';
import {jsonCaller,cookieHeader,SourceError} from './sources.mjs';
import {abilitiesFor,shown,failureOf,STATUS,FEEDBACK_STATUSES,REPLY_MAX,MONEY_UNIT,VIA_HEADER} from './muse-abilities.mjs';

/** How long a prepared change waits for its confirmation, and how many one account may hold. */
const TTL_MS=600_000,HELD_PER_ACCOUNT=40;
const FEEDBACK_ID=/^[a-f0-9]{32}$/;
const fail=code=>Object.assign(Error(code),{code,status:STATUS[code]??400});

/**
 * The inbox as Muse reads and changes it: the gateway's own routes, with this viewer's cookie.
 * @param {{origin:string,cookieName:string,via:string,fetch?:typeof fetch,timeoutMs?:number}} options Loopback gateway origin, cookie name and the via header value.
 * @returns {{list:Function,get:Function,update:Function,archive:Function}} The calls this interface makes.
 */
export function createMuseFeedback({origin,cookieName,via='muse',fetch:request=globalThis.fetch,timeoutMs=10_000}){
 const call=jsonCaller({origin,fetch:request,timeoutMs});
 const check=value=>{
  if(typeof value!=='string'||!FEEDBACK_ID.test(value))throw fail('invalid');
  return value;
 };
 const entry=async(cookie,value,path)=>{
  const body=await call('GET',path,{cookie:cookieHeader(cookieName,cookie)});
  if(!body||body.id!==value)throw new SourceError('bad_response',200);
  return body;
 };
 return {
  async list(cookie,{status,offset=0,limit=30}={}){
   if(status!==undefined&&status!=='unresolved'&&!FEEDBACK_STATUSES.includes(status))throw fail('invalid');
   if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>100)throw fail('invalid');
   const query=new URLSearchParams({view:'all',offset:String(offset),limit:String(limit)});
   if(status)query.set('status',status);
   const body=await call('GET','/api/muse.feedback?'+query,{cookie:cookieHeader(cookieName,cookie)});
   if(!body||!Array.isArray(body.items))throw new SourceError('bad_response',200);
   const total=Number.isSafeInteger(body.total)?body.total:body.items.length;
   const next=offset+body.items.length<total?offset+body.items.length:null;
   return {total,next,items:body.items};
  },
  // Every method is asynchronous: a bad id must arrive as a rejection, the same way a refused write does.
  async get(cookie,value){return await entry(cookie,check(value),'/api/muse.feedback/'+value);},
  /**
   * Set the status and reply under a revision check; the header marks the history entry as made for Muse.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} value Inbox id.
   * @param {{status:string,reply:string,revision:number}} change New status, reply and the revision read.
   * @param {{origin:string}} options The site's own origin, which the gateway requires on writes.
   * @returns {Promise<object>} The committed entry.
   */
  async update(cookie,value,{status,reply,revision},{origin:publicOrigin}){
   check(value);
   // The gateway keeps at most REPLY_MAX characters and rejects the rest; refuse here so the reader hears why.
   if(typeof status!=='string'||!FEEDBACK_STATUSES.includes(status)||typeof reply!=='string'||reply.length>REPLY_MAX
     ||!Number.isSafeInteger(revision)||revision<1)throw fail('invalid');
   const body=await call('PATCH','/api/muse.feedback/'+value,{cookie:cookieHeader(cookieName,cookie),
    body:{status,reply,revision},headers:{origin:publicOrigin,[VIA_HEADER]:via}});
   if(!body||body.id!==value)throw new SourceError('bad_response',200);
   return body;
  },
  /**
   * Archive or restore one entry under a revision check.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} value Inbox id.
   * @param {{revision:number,archived:boolean}} change New state and the revision read.
   * @param {{origin:string}} options The site's own origin.
   * @returns {Promise<object>} The committed entry.
   */
  async archive(cookie,value,{revision,archived},{origin:publicOrigin}){
   check(value);
   if(typeof archived!=='boolean'||!Number.isSafeInteger(revision)||revision<1)throw fail('invalid');
   const body=await call('POST','/api/muse.feedback/'+value+'/archive',{cookie:cookieHeader(cookieName,cookie),
    body:{revision,archived},headers:{origin:publicOrigin,[VIA_HEADER]:via}});
   if(!body||body.id!==value)throw new SourceError('bad_response',200);
   return body;
  },
 };
}

/**
 * Prepared changes: one token each, named to one account, dropped when used or expired.
 * @returns {{put:Function,take:Function,held:Function}} Store.
 */
export function createPlans({now=Date.now}={}){
 const slots=new Map();
 const live=at=>{for(const [token,slot] of slots)if(slot.expires<=at)slots.delete(token);};
 return {
  /**
   * Hold one plan.
   * @param {string} account Owner of the plan.
   * @param {object} plan What `commit` will perform.
   * @returns {string} Token naming this plan.
   */
  put(account,plan){
   const at=now();live(at);
   let held=0;for(const slot of slots.values())if(slot.account===account)held++;
   if(held>=HELD_PER_ACCOUNT)throw fail('rate_limited');
   const token=randomBytes(18).toString('base64url');
   slots.set(token,{account,plan,expires:at+TTL_MS});
   return token;
  },
  /**
   * Claim one plan for its confirmation.
   * @param {string} account Viewer.
   * @param {string} token Token from `put`.
   * @returns {object} The plan.
   */
  take(account,token){
   const slot=slots.get(token);
   if(!slot||slot.expires<=now())throw fail('invalid');
   if(slot.account!==account)throw fail('forbidden');
   slots.delete(token);
   return slot.plan;
  },
  /**
   * Drop one plan without using it.
   * @param {string} account Owner of the plan.
   * @param {string} token Token from `put`.
   * @returns {boolean} Whether a plan was dropped.
   */
  drop(account,token){
   const slot=slots.get(token);
   if(!slot||slot.account!==account)return false;
   slots.delete(token);
   return true;
  },
  /** @param {string} account Viewer. @returns {number} Plans held for that account. */
  held(account){let held=0;for(const slot of slots.values())if(slot.account===account)held++;return held;},
 };
}

const stores=new WeakMap();
/**
 * The plan store of one console, made once and kept for its lifetime.
 * @param {object} deps Console dependencies.
 * @returns {ReturnType<typeof createPlans>} Store.
 */
function storeOf(deps){
 let store=stores.get(deps);
 if(store===undefined){store=createPlans();stores.set(deps,store);}
 return store;
}

/**
 * Answer one request under `/console/api/muse/`.
 * @param {object} ctx Request context from server.mjs `contextOf`, with `feedback` and `plans`.
 * @param {string} name Route name after `/console/api/`: `muse/abilities`, `muse/abilities/<ability>`, `muse/prepare` or `muse/commit`.
 * @param {object} body Parsed JSON body, or `{}` for a read.
 * @param {URLSearchParams} [params] Query of a read, whose values are that ability's arguments.
 * @returns {Promise<{status:number,value:object}>} Status and JSON answer.
 */
export async function answerMuse(ctx,name,body,params=new URLSearchParams()){
 const list=abilitiesFor({manage:ctx.scope.role==='owner'||ctx.scope.role==='admin',readsScripts:ctx.readsScripts,
  role:ctx.scope.role,sources:ctx.sources??{},candidates:ctx.config.candidates,...typeof ctx.buildCandidates==='function'?{buildCandidates:ctx.buildCandidates}:{},...typeof ctx.assetImportRows==='function'?{assetImportRows:ctx.assetImportRows}:{}});
 const find=ability=>{
  const found=typeof ability==='string'?list.get(ability):undefined;
  if(found===undefined||found.available===false)throw fail('not_found');
  return found;
 };
 try{
  if(name==='muse/abilities')return {status:200,value:{version:2,at:ctx.now,moneyUnit:MONEY_UNIT,
   me:{id:ctx.me.id,name:ctx.me.name,role:ctx.me.role},abilities:[...list.values()].map(shown)}};
  if(name.startsWith('muse/abilities/')){
   // One read ability: its name in the path, its arguments in the query, numbers where a number is written.
   const ability=find(decodeURIComponent(name.slice('muse/abilities/'.length)));
   if(ability.kind!=='read')throw fail('invalid');
   const args={};
   for(const [key,value] of params){
    if(value==='true'||value==='false')args[key]=value==='true';
    else if(/^-?\d{1,15}$/.test(value))args[key]=Number(value);
    else if(value.startsWith('{')||value.startsWith('[')){try{args[key]=JSON.parse(value);}catch{throw fail('invalid');}}
    else args[key]=value;
   }
   return {status:200,value:{version:2,at:ctx.now,do:ability.name,result:await ability.run(ctx,args)}};
  }
  if(name==='muse/prepare'){
   const ability=find(body?.ability);
   if(ability.kind!=='change')throw fail('invalid');
   const plan=await ability.plan(ctx,body);
   // A different node may have served discovery. Attest only a library-only plan created here.
   const detachedClaim=ability.detachedClaim===true&&plan.do===ability.name&&plan.basis?.detachedClaim===true;
   const token=ctx.plans.put(ctx.me.id,plan);
   // `ownerOnly` marks a change only the person may make: a schedule may not do it, because the approval card cannot
   // be shown where nobody is watching.
   return {status:200,value:{state:'prepared',token,ability:ability.name,card:plan.card,expiresInMs:TTL_MS,
    ...detachedClaim?{detachedClaim:true}:{},...plan.ownerOnly===true?{ownerOnly:true}:{}}};
  }
  if(name==='muse/commit'){
   if(typeof body?.token!=='string'||!body.token)throw fail('invalid');
   const plan=ctx.plans.take(ctx.me.id,body.token);
   const ability=find(plan.do);
   if(ability.kind!=='change')throw fail('invalid');
   const value=await ability.commit(ctx,plan);
   return {status:200,value:{state:'done',at:ctx.now,ability:ability.name,result:value}};
  }
  throw fail('not_found');
 }catch(error){
  const answer=failureOf(error),status=STATUS[answer.error]??400;
  if(status>=500)console.error(JSON.stringify({level:'warn',muse:name,code:answer.error}));
  return {status,value:answer};
 }
}

export {storeOf};
