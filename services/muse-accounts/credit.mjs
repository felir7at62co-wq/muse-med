/**
 * Money rules on top of the ledger (credit-store.mjs): what each paid call holds and costs, when a call is refused,
 * who may move money to whom, the one-time opening grant, and reminders.
 *
 * - Mode comes from a small JSON file (`{"mode":"off"|"record"|"enforce"}`), re-read at most every 30 s, so switching
 *   needs no restart. `off` records nothing; `record` records every charge and refuses nothing; `enforce` also refuses.
 *   A missing or unreadable file means `off`.
 * - The payer is always the account of the session that made the call. Bot, session, batch and project travel as labels
 *   for reports only.
 * - Chat needs something left (overdraft is bounded by the call in flight); generation needs its whole quote left.
 * - Money only moves down company → department → group → person, or back up as a take-back. A grant from the company
 *   to a person or group is booked through that person's (or lead's) Feishu department, so the department's ledger shows it.
 * - Who may move what: the owner and administrators anything; a department head (named in the console's money-tree file)
 *   from the department's wallet to its groups and people; a group lead from the group's wallet to the group's people.
 */
import {createHash} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import {MICROS_PER_YUAN,CreditError} from './credit-store.mjs';
import {UPSTREAM_REQUEST_ID as UPSTREAM_ID} from './model-request-metadata.mjs';
import {createChatRates} from './chat-rates.mjs';

/** Ledger modes. */
export const CREDIT_MODES=Object.freeze(['off','record','enforce']);
/** The one-time opening grant per person (owner, 12-01): ¥5000. */
export const OPENING_YUAN=5000;
/** Prices that do not come from 剧变's list: Volcengine speech recognition per audio hour by service (volc.bigasr.auc_turbo 极速版, volc.bigasr.auc 1.0, volc.seedasr.auc 2.0; public list prices read 11-25), web search per successful search by source (null = unpriced, recorded at 0), and `chatPerMillion`: per-model chat prices in 元 per million tokens `{input, cached, output, estimate?}` that replace 剧变's list for that model (for a model the list prices only with a placeholder ratio); `estimate: true` marks a provisional price, recorded with basis `estimate` (shown 「估」).
 * `chatRatioCapPerMillion` caps, in 元 per million tokens (input and output together), a chat price taken from a model's bare 剧变 ratio while the gateway has learned no price for that model (chat-rates.mjs); `chatHoldCapYuan` caps what one chat request holds before it runs. */
export const DEFAULT_CREDIT_PRICES=Object.freeze({asrPerHour:{flash:4.5,'standard-v1':2.3,'standard-v2':0.8},searchPerCall:{deepseek:0.005,gpt:null,claude:null},chatPerMillion:{},embeddingPerMillion:{'doubao-embedding-vision-251215':0.7},chatRatioCapPerMillion:5,chatHoldCapYuan:2});
/** What a transcription costs at its list price, in micros, as the ledger charges it.
 * @param {number} duration Verified audio seconds.
 * @param {number} yuanPerHour List price per audio hour.
 * @returns {number} Micros, rounded up.
 */
export function asrMicros(duration,yuanPerHour){return Math.ceil(duration/3600*yuanPerHour*MICROS_PER_YUAN);}
const RUNWAY_CHECK_MS=600000,STEPS=[80,95,100],OWNER_STEPS=[50,80,95,100],RUNWAY_STEP=1,RUNWAY_DAYS=3;
const FEN=MICROS_PER_YUAN/100;
const yuanText=micros=>'¥'+(Math.max(0,micros)/MICROS_PER_YUAN).toFixed(2);
const ACCOUNT=/^[A-Za-z0-9_-]{1,64}$/;

/**
 * Re-read a JSON file when it changes, at most once per `recheckMs`; the last good value stays when a read fails.
 * @param {string|undefined} file Absolute path, or undefined for none.
 * @param {(value:any)=>any} parse Validates and converts the parsed JSON; throws when invalid.
 * @param {object} [options] `{now, recheckMs}`.
 * @returns {() => any} Current value, or undefined when there is none.
 */
export function watchedJson(file,parse,{now=Date.now,recheckMs=30000}={}){
 let value,mtime=-1,checked=-Infinity;
 return ()=>{
  if(!file||now()-checked<recheckMs)return value;
  checked=now();
  try{const stat=statSync(file);if(stat.mtimeMs!==mtime){value=parse(JSON.parse(readFileSync(file,'utf8')));mtime=stat.mtimeMs;}}
  catch(error){if(error?.code==='ENOENT'){value=undefined;mtime=-1;}else console.error('[muse-credit] '+String(file).split('/').pop()+' is unreadable; the last good copy stays');}
  return value;
 };
}

/** Validate the mode file. @param {any} value Parsed JSON. @returns {'off'|'record'|'enforce'} Mode. */
export function parseMode(value){if(!CREDIT_MODES.includes(value?.mode))throw Error('invalid mode');return value.mode;}

/**
 * Validate the console's money-tree file: `{version:1, generated_at, groups:{lead:[accounts]}, departments:{id:{heads:[accounts]}}, names?:{account:name}}`.
 * @param {any} value Parsed JSON.
 * @returns {{generatedAt:number,groups:Map<string,Set<string>>,heads:Map<string,Set<string>>,names:Map<string,string>}} Tree.
 */
export function parseMoneyTree(value){
 if(value?.version!==1||!Number.isSafeInteger(value.generated_at))throw Error('invalid money tree');
 const list=items=>{if(!Array.isArray(items)||items.length>5000||items.some(item=>!ACCOUNT.test(item)))throw Error('invalid money tree');return new Set(items);};
 const groups=new Map(Object.entries(value.groups??{}).map(([lead,members])=>{if(!ACCOUNT.test(lead))throw Error('invalid money tree');return [lead,list(members)];}));
 const heads=new Map(Object.entries(value.departments??{}).map(([id,item])=>{if(!/^[A-Za-z0-9_.:-]{1,96}$/.test(id))throw Error('invalid money tree');return [id,list(item?.heads??[])];}));
 const names=new Map(Object.entries(value.names??{}).filter(([id,name])=>ACCOUNT.test(id)&&typeof name==='string'&&name.length<=40&&!/[\x00-\x1f\x7f]/.test(name)));
 return {generatedAt:value.generated_at,groups,heads,names};
}

/**
 * Money rules.
 * @param {object} options `{store, pricing, prices?, mode, tree?, organization?, accounts, notify?, link?, openingBefore?, supplierUnmatchedMs?, supplierImageWaitMs?, supplierCatchUpMs?, supplierCatchUpEveryMs?, onSupplierSettled?, onSupplierQuoted?, now?}`: `mode` and `tree` are
 * getters (see `watchedJson`); `organization` has `getSnapshot()` (the gateway's Feishu sync); `accounts` has `get(id)`, `list()` and `ownerId`;
 * `notify({accounts, text})` delivers a reminder; `link(account)` is the page a reminder points to; `openingBefore` (ms) gives an account created
 * before it the opening grant on its first paid call if the batch (`opening`) has not reached it yet. `supplierUnmatchedMs`, when set, makes
 * every chat and image charge that names 剧变's request id wait for 剧变's own charge (`supplierCharges`): it stays `estimated` (pending
 * reconciliation) until 剧变's amount settles it, and one that 剧变's call log has not named within `supplierUnmatchedMs` is reported, not settled.
 * An image charge waits up to `supplierImageWaitMs` instead (default one hour; owner, 12-07): 剧变 logs some image calls at ¥0 and fills in
 * the amount on the same entry minutes later, so a ¥0 entry does not settle an image; the first amount above ¥0 settles it at 剧变's charge,
 * and one still without such an amount when the wait ends settles `exact` at the amount it was held at (its quote), with one journal line.
 * `onSupplierSettled({key, micros})` runs synchronously after the ledger write each time a charge's amount becomes 剧变's: when 剧变's amount
 * settles it and when a reconciliation by 剧变 corrects it (`micros` is then the corrected total). `onSupplierQuoted({key, micros})` runs when an
 * image settles at its quote that way. A throw from either is logged once and never undoes the write.
 * An optional server-only `trialAuthority` provides the final payer's pinned Ed25519 public key and synchronous, inclusive
 * ceilings for dedicated logins. The independent, synchronous `trialWalletPolicy` must authorize the same request and
 * maximum with `{basis:'supplier_final', evidenceId, requestSha256, maxMicros}`. Without either, trials cannot dispatch.
 * `chatRates` (chat-rates.mjs, one per gateway by default) learns each model's price from the chat calls 剧变's amount settles, seeded at
 * creation from the calls the ledger settled that way in the last day; a model 剧变's list prices only with a ratio is charged at the
 * learned price (basis `learned`, never above the ratio's price) and, without one, at the ratio's price capped by
 * `prices.chatRatioCapPerMillion`. `supplierCatchUpMs` (default two days, 0 for none) and `supplierCatchUpEveryMs` (default 30 minutes)
 * set how far back and how often the catch-up looks up charges that missed 剧变's amount (`supplierSweep`, `supplierLookups`).
 * @returns {object} Call hooks (`chatBegin`, `chatAttempt`, `chatFinish`, `genHold`, `genSettle`, `check`, `asrRate`, `asrSettle`, `searchCharge`, `embeddingCharge`), 剧变's own charges
 * (`supplierResume`, `supplierLookups`, `supplierCharges`, `supplierSweep`), reads (`me`, `canSee`, `scope`), `transfer`, `opening`, `mode`.
 */
export function createCredit({store,trialAuthority,trialWalletPolicy,pricing,prices=DEFAULT_CREDIT_PRICES,mode:modeOf=()=>'off',tree:treeOf=()=>undefined,organization,accounts,notify=()=>{},link=()=>'',openingBefore=NaN,supplierUnmatchedMs=null,supplierImageWaitMs=3600000,supplierCatchUpMs=172800000,supplierCatchUpEveryMs=1800000,onSupplierSettled=()=>{},onSupplierQuoted=()=>{},now=Date.now,chatRates=createChatRates({now})}){
 const mode=()=>CREDIT_MODES.includes(modeOf())?modeOf():'off';
 const tree=()=>{const value=treeOf();return value&&now()-value.generatedAt<=3600000?value:undefined;};
 const account=id=>accounts.get(id);
 const nameOf=id=>tree()?.names.get(id)??(()=>{const a=account(id);return a?[...new Set((a.feishuIdentities??[]).map(identity=>identity.name).filter(Boolean))].join(' / ')||a.username:id;})();
 const isOwner=id=>accounts.ownerId!==undefined&&id===accounts.ownerId;
 const isAdmin=id=>isOwner(id)||account(id)?.admin===true&&account(id)?.disabled!==true;

 let runwayCheckedAt=-Infinity,orgStamp,deptByAccount=new Map(),deptNames=new Map();
 /**
  * A person's 部门 (owner 12-02 10:37: 「按照aigc制作部 作为部门吧；我看飞书的那个层级里都是有标什么什么部的」): the nearest
  * Feishu department at or above their own whose name ends in 「部」, below the city (the first level under the root);
  * without one, the first level below the city. Departments with the same name are told apart by their parent's last
  * 「-」 part (「AIGC制作部（国内）」). Read from the gateway's organization snapshot.
  */
 function deptOf(id){
  const snapshot=organization?.getSnapshot?.();
  if(snapshot&&snapshot.updatedAt!==orgStamp){
   orgStamp=snapshot.updatedAt;deptByAccount=new Map();deptNames=new Map();
   const byId=new Map((snapshot.departments??[]).map(department=>[department.id,department]));
   const nameOf=departmentId=>String(byId.get(departmentId)?.name??'');
   const chosen=departmentId=>{
    const path=[];let next=departmentId;
    while(next&&next!=='0'&&byId.has(next)&&path.length<64){path.unshift(next);next=byId.get(next).parentId;}
    if(next!=='0'||!path.length)return undefined;
    for(let at=path.length-1;at>=1;at--)if(nameOf(path[at]).endsWith('部'))return path[at];
    return path[1]??path[0];
   };
   for(const [accountId,item] of Object.entries(snapshot.accounts??{})){
    const found=[...(item.departmentIds??[])].sort().map(chosen).find(Boolean);
    if(found)deptByAccount.set(accountId,found);
   }
   const used=[...new Set(deptByAccount.values())],count=new Map();
   for(const department of used)count.set(nameOf(department),(count.get(nameOf(department))??0)+1);
   for(const department of used){
    const name=nameOf(department)||department,parent=nameOf(byId.get(department)?.parentId);
    deptNames.set(department,count.get(name)>1&&parent?`${name}（${parent.split('-').at(-1)}）`:name);
   }
  }
  return deptByAccount.get(id);
 }
 const groupOf=id=>{const value=tree();if(!value)return undefined;if(value.groups.has(id))return id;for(const [lead,members] of value.groups)if(members.has(id))return lead;return undefined;};
 const placeLabels=id=>{const group=groupOf(id),dept=deptOf(id);return {...group?{group_id:'g:'+group}:{},...dept?{dept_id:'d:'+dept}:{}};};

 /** The sentence a person sees when a call is refused, naming who can add money. */
 function refusal(id,result,needMicros){
  const lead=groupOf(id);const leadName=lead&&lead!==id?nameOf(lead):null;
  const who=isAdmin(id)?'你是管理员，可以在管理台额度页给自己加，或者跟 Muse 说「给我加额度」':leadName?'找组长 '+leadName+' 加':'找组长或管理员加';
  const reason=result.refusal==='unallocated'?`你还没有分到额度，先停一下；${who.replace(/加$/,'分')}`
   :result.refusal==='not_enough'?`这一单要 ${yuanText(needMicros)}，你只剩 ${yuanText(result.available)}；${who}`
   :`你的额度用完了，先停一下；${who}，加完就能接着用`;
  return {status:402,code:'quota_exhausted',reason,quota_kind:result.refusal,left_fen:Math.max(0,Math.floor(result.available/FEN)),...needMicros?{need_fen:Math.ceil(needMicros/FEN)}:{},...leadName?{lead_name:leadName}:{}};
 }

 /** Queue the highest reminder step a person newly reached, and the owner's runway warning. */
 function remind(id){
  const wallet=store.wallet('p:'+id);if(!wallet||wallet.received===0)return;
  const used=(wallet.spent+wallet.held)*100/wallet.received;let reached;
  for(const step of isOwner(id)?OWNER_STEPS:STEPS)if(used>=step){const notice=store.reach({account:id,step});if(notice)reached=notice;}
  if(isOwner(id)&&wallet.available>0&&now()-runwayCheckedAt>=RUNWAY_CHECK_MS){
   runwayCheckedAt=now();
   const day=ms=>new Date(ms+28800000).toISOString().slice(0,10);
   const spent=store.spending({account:id,from:day(now()-RUNWAY_DAYS*86400000),to:day(now())}).byDay.reduce((sum,row)=>sum+row.micros,0);
   if(spent>0&&wallet.available/(spent/RUNWAY_DAYS)<RUNWAY_DAYS){const notice=store.reach({account:id,step:RUNWAY_STEP});if(notice&&!reached)reached={...notice,runway:true};}
  }
  if(!reached)return;
  // A service account (`svc-…`, such as svc-kb-embedding) has nobody behind it: its reminders go to the owner and say whose they are.
  const service=id.startsWith('svc-');
  const usedMicros=wallet.spent+wallet.held,left=wallet.available,name=service?`服务账号 ${nameOf(id)}`:nameOf(id);
  const text=reached.runway?`${name}，照这三天的花法，你的额度撑不过 ${RUNWAY_DAYS} 天了（还剩 ${yuanText(left)}）。生产机器人花的也在里面，用完就会停。加额度：${link(id)}`
   :reached.step===100?(service?`${name} 的额度用完了（共 ${yuanText(wallet.received)}）。用它的功能先停了，加了额度就能接着用。加额度：${link(id)}`
    :`${name} 的额度用完了（共 ${yuanText(wallet.received)}）。模型、出图、出视频、转写都先停了，加了额度就能接着用。加额度：${link(id)}`)
   :`${name} 的额度已用到 ${reached.step}%（已用 ${yuanText(usedMicros)}，共 ${yuanText(wallet.received)}，还剩 ${yuanText(left)}）。明细和加额度：${link(id)}`;
  const lead=groupOf(id);
  const recipients=service?(accounts.ownerId===undefined?[]:[accounts.ownerId]):[...new Set([id,...lead&&lead!==id&&reached.step>=80?[lead]:[]])];
  Promise.resolve().then(()=>notify({accounts:recipients,text})).then(()=>store.noticeState(reached.id,'sent'),()=>store.noticeState(reached.id,'failed'));
 }

 /**
  * Whether `actor` may move money from one wallet to another: administrators anything (but nothing into the company from
  * the company); a department head from the department to its groups and people, and back; a lead from the group to its
  * people, and back.
  * @param {string} actor Account.
  * @param {string} from Wallet id.
  * @param {string} to Wallet id.
  * @returns {boolean} Allowed.
  */
 function allowed(actor,from,to){
  if(typeof from!=='string'||typeof to!=='string'||from===to)return false;
  if(isAdmin(actor))return true;
  const value=tree();if(!value)return false;
  const inDept=(dept,wallet)=>wallet.startsWith('p:')?deptOf(wallet.slice(2))===dept:wallet.startsWith('g:')?deptOf(wallet.slice(2))===dept:false;
  for(const [dept,heads] of value.heads)if(heads.has(actor)){
   if(from==='d:'+dept&&inDept(dept,to))return true;
   if(to==='d:'+dept&&inDept(dept,from))return true;
  }
  const members=value.groups.get(actor);
  if(members){
   const mine=wallet=>wallet.startsWith('p:')&&(members.has(wallet.slice(2))||wallet.slice(2)===actor);
   if(from==='g:'+actor&&mine(to))return true;
   if(to==='g:'+actor&&mine(from))return true;
  }
  return false;
 }
 /** Give one account its opening grant (booked through its department when known); false when it does not qualify or already had it.
  * An account without a readable `createdAt` predates the field, so it counts as existing before the cutoff. */
 function openOne(item,before){
  const created=Date.parse(item?.createdAt);
  if(!item||item.disabled||Number.isFinite(created)&&!(created<before))return false;
  const micros=OPENING_YUAN*MICROS_PER_YUAN,dept=deptOf(item.id),to='p:'+item.id;
  const legs=dept?[{from:'company',to:'d:'+dept,micros},{from:'d:'+dept,to,micros}]:[{from:'company',to,micros}];
  try{return !store.transfer({requestKey:'opening:'+item.id,legs,actor:'system',via:'opening',reason:'开户一次性额度'}).repeated;}
  catch(error){if(error?.code==='request_conflict')return false;throw error;}
 }
 const openingChecked=new Set();
 /** Before a refusal could be for "unallocated", make sure a qualifying account has had its opening grant. */
 function ensureOpened(id){
  if(!Number.isFinite(openingBefore)||openingChecked.has(id))return;
  openingChecked.add(id);
  if((store.wallet('p:'+id)?.received??0)===0)openOne(account(id),openingBefore);
 }
 /**
  * Chat price of one call: the configured per-model price when there is one, else 剧变's list. A model the list prices only with a
  * ratio (剧变's placeholder before it reconciles the call with its upstream) is priced at the price learned from 剧变's own
  * amounts for that model, never above the ratio's; without a learned price, at the ratio's price capped by `chatRatioCapPerMillion`.
  */
 function chatYuan(model,{input,cached,output}){
  const own=prices.chatPerMillion?.[model];
  if(own&&[own.input,own.cached,own.output].every(value=>typeof value==='number'&&value>=0)){
   const hit=Math.min(cached,input);
   return {yuan:((input-hit)*own.input+hit*own.cached+output*own.output)/1e6,state:own.estimate===true?'estimate':'configured',version:null};
  }
  const list=pricing?.tokenYuan(model,{input,cached,output});
  if(list?.state!=='estimated'||list.yuan===null||list.yuan===undefined)return list;
  const learned=chatRates.yuan(model,{input,cached,output});
  if(learned)return {yuan:Math.min(learned.yuan,list.yuan),state:'learned',version:list.version};
  const cap=prices.chatRatioCapPerMillion;
  return typeof cap==='number'&&cap>=0?{...list,yuan:Math.min(list.yuan,(input+output)*cap/1e6)}:list;
 }
 const basisOf=price=>!price||price.yuan===null||price.yuan===undefined?'unpriced':price.state==='exact'?'list':['configured','estimate','learned'].includes(price.state)?price.state:'ratio';
 // The input and cache hits of each conversation's last finished call (by `session_key`, else account and model), so that a hold
 // counts the part of the next call's input the supplier will likely read from its cache. Bounded; kept in memory only.
 const lastUsage=new Map(),LAST_USAGE_LIMIT=5000;
 const usageKey=(account,sessionKey,model)=>sessionKey?'s:'+sessionKey:'a:'+account+':'+model;
 // Input, output and cache-hit tokens as the supplier reported them (OpenAI or Responses field names).
 const tokensOf=(usage={})=>({input:usage?.prompt_tokens??usage?.input_tokens,output:usage?.completion_tokens??usage?.output_tokens,
  cached:usage?.prompt_cache_hit_tokens??usage?.prompt_tokens_details?.cached_tokens??usage?.input_tokens_details?.cached_tokens??0});
 const CARRIED=['provider','bot_id','bot_name','session_key','batch_id','project','group_id','dept_id'];
 // An attempt the model chain moved past after its supplier reported usage (an empty answer) was charged by the supplier: it is
 // its own charge `<chat key>:f<n>` at that attempt's model price, whatever the request's own answer did.
 function chargeSkipped(key,charge,attempts){
  if(!Array.isArray(attempts))return;
  const carried=Object.fromEntries(CARRIED.filter(name=>charge[name]!==null&&charge[name]!==undefined).map(name=>[name,charge[name]]));
  attempts.forEach((attempt,index)=>{
   const status=attempt?.upstream_status;
   if(attempt?.code!=='empty_answer'||!attempt.usage||!Number.isInteger(status)||status<200||status>=300)return;
   const {input,output,cached}=tokensOf(attempt.usage);
   if(!Number.isSafeInteger(input)&&!Number.isSafeInteger(output))return;
   const model=typeof attempt.model==='string'&&attempt.model?attempt.model:charge.model_requested;
   const price=chatYuan(attempt.forwarded_model??model,{input:input??0,cached,output:output??0});
   const micros=price?.yuan===null||price?.yuan===undefined?0:Math.ceil(price.yuan*MICROS_PER_YUAN);
   store.settle({key:key+':f'+index,account:charge.account,kind:'chat',micros,
    state:'estimated',units:{input:input??0,cached,output:output??0},labels:{...carried,model_requested:model,model_answered:model,
     price_version:price?.version??undefined,basis:basisOf(price),...typeof attempt.upstream_request_id==='string'?{upstream_request_id:attempt.upstream_request_id}:{}}});
   awaitSupplier(key+':f'+index,attempt.upstream_request_id,attempt.forwarded_model??model,basisOf(price),micros);
  });
 }
 /**
  * What a chat request holds before it runs: its input (request bytes ÷ 3 tokens) and output limit (`max_tokens`, else 8192) at the
  * price of the model it goes to, with the part of the input its conversation's last call read from the supplier's cache counted at
  * the cached price, and at most `chatHoldCapYuan`. A call that costs more than it held is charged in full when it settles.
  */
 function chatEstimate(model,bytes,maxTokens,usageAt){
  const input=Math.ceil(Math.max(0,bytes)/3),output=Number.isSafeInteger(maxTokens)&&maxTokens>0?maxTokens:8192;
  const last=lastUsage.get(usageAt);
  const cached=last&&last.input>0?Math.floor(Math.min(last.input,input)*Math.min(1,last.cached/last.input)):0;
  const price=chatYuan(model,{input,cached,output});
  const micros=price&&price.yuan!==null&&price.yuan!==undefined?Math.ceil(price.yuan*MICROS_PER_YUAN):0;
  const cap=prices.chatHoldCapYuan;
  return typeof cap==='number'&&cap>=0?Math.min(micros,Math.ceil(cap*MICROS_PER_YUAN)):micros;
 }
 function rememberUsage(at,{input,cached}){
  if(!Number.isSafeInteger(input)||input<=0)return;
  lastUsage.delete(at);lastUsage.set(at,{input,cached:Number.isSafeInteger(cached)?Math.min(cached,input):0});
  while(lastUsage.size>LAST_USAGE_LIMIT)lastUsage.delete(lastUsage.keys().next().value);
 }
 function settleGeneration(row,fields){
  if(fields.status==='uncertain'||fields.status==='running'||fields.status==='queued')return;
  const key='gen:'+row.account_id+':'+row.request_id;
  const charge=store.charge(key);if(!charge)return;
  if(fields.status==='canceled'||fields.cost_fen===0){store.release(key);return;}
  let units={};try{units=JSON.parse(fields.units_json??row.units_json??'{}');}catch(error){void error;}
  if(units&&typeof units==='object')delete units.clip_target;
  const priced=Number.isSafeInteger(fields.cost_fen),micros=priced?fields.cost_fen*FEN:0,model=fields.model??row.model,basis=!priced?'unpriced':fields.cost_state==='exact'?'list':'quote';
  // An image made through 剧变 names its request id in `units`: its charge waits for 剧变's amount like a chat call's.
  const requestId=typeof units?.upstream_request_id==='string'&&UPSTREAM_ID.test(units.upstream_request_id)?units.upstream_request_id:undefined;
  // A cost priced again names its price's version; when the quote stood (`price_version` null) the hold's version stays.
  store.settle({key,micros,state:'estimated',units,labels:{model_answered:model,basis,price_version:fields.price_version,...requestId?{upstream_request_id:requestId}:{}}});
  // A video keeps 剧变's submit request id for reconciliation but does not wait for 剧变's log entry: how 剧变 logs a
  // video task (at submit, at completion, or both) is not yet known, so its charge stays at the provider-token price.
  if(charge.kind!=='video')awaitSupplier(key,requestId,model,basis,micros,now(),charge.kind==='image');
  remind(row.account_id);
 }
 const chatKey=id=>'chat:'+id;
 // 剧变's own charge per chat or image call (supplier-charges.mjs): a charge settled `estimated` waits here by 剧变's request id,
 // an entry that arrived first waits in `early`, and a charge settled from 剧变's entry stays in `settled` so that a later
 // reconciliation by 剧变 moves only the difference. All three are bounded and kept in memory; the ledger keeps every waiting
 // charge `estimated` with its request id, so `supplierResume` rebuilds `awaiting` after a restart.
 const awaiting=new Map(),early=new Map(),settled=new Map(),SUPPLIER_LIMIT=50000;
 // Learned chat prices start from the chat calls 剧变's amount settled in the last day.
 for(const row of store.supplierChatSamples(now()-86400000))chatRates.observe(row.model,row.key,row.units,row.micros,row.updatedAt);
 // Image charges wait apart, for `supplierImageWaitMs`; `zero` marks one whose entry 剧变 has logged at ¥0 so far.
 const images=new Map();
 // 剧变's own name for a model the gateway priced (glm-5.3-flash-260828 is ZHIPU/GLM-5.3-Flash in its log), learned from the entries
 // that settled a charge; a lookup of a model with no learned name uses the gateway's name.
 const supplierNames=new Map();
 const supplierName=model=>typeof model==='string'&&model?supplierNames.get(model)??model:null;
 function learnName(model,named){
  if(typeof model!=='string'||!model||typeof named!=='string'||!named||supplierNames.get(model)===named)return;
  supplierNames.set(model,named);while(supplierNames.size>1000)supplierNames.delete(supplierNames.keys().next().value);
 }
 // The catch-up (owner 12-08: only charges written since r59 started): every `supplierCatchUpEveryMs`, the chat charges written in
 // the last `supplierCatchUpMs` (not before the ledger's `supplier_catchup_from` mark) and older than `supplierUnmatchedMs` that are
 // still estimated at a price other than 剧变's list (the list is near 剧变's amount), the `BACKLOG_LIMIT` largest, wait for 剧变's
 // amount again in `catching`, and `supplierLookups` reads each one's model from its start to a minute after it was settled, in turn.
 const catching=new Map(),SUPPLIER_LOOKUPS=3,BACKLOG_LIMIT=200;
 // 剧变 logs a call it reconciles with its upstream (a model priced other than by its list: the Gemini models) at ¥0 first and fills
 // in the amount on the same entry later (12-08: ¥0 at 18:05, ¥0.79 after reconciling): such a ¥0 entry does not settle the charge;
 // it waits in `zeroChats` for up to `supplierImageWaitMs`, looked up by its model, and one still at ¥0 then stays estimated.
 const zeroChats=new Map();
 const waitsForFill=(basis,micros)=>micros===0&&basis!=='list'&&basis!=='supplier';
 let backlogWindows=[],backlogTurn=0,caughtUpAt=-Infinity;
 function catchUp(){
  caughtUpAt=now();catching.clear();backlogWindows=[];backlogTurn=0;
  const from=store.catchUpFrom();
  if(from===null||!(supplierCatchUpMs>0))return;
  const floor=Math.max(from,now()-supplierCatchUpMs);
  const rows=store.supplierBacklog(floor,now()-supplierUnmatchedMs).filter(row=>row.basis!=='list'&&!awaiting.has(row.requestId)&&!zeroChats.has(row.requestId))
   .sort((a,b)=>b.micros-a.micros).slice(0,BACKLOG_LIMIT);
  const spans=new Map();
  for(const row of rows){
   const name=supplierName(row.model);if(!name)continue;
   catching.set(row.requestId,{key:row.key,model:row.model,basis:row.basis,micros:row.micros});
   if(!spans.has(name))spans.set(name,[]);
   spans.get(name).push([row.createdAt-5000,(row.settledAt??row.createdAt)+60000]);
  }
  for(const [model,list] of spans){
   list.sort((a,b)=>a[0]-b[0]);
   for(const [start,end] of list){const last=backlogWindows.at(-1);if(last?.model===model&&start<=last.end)last.end=Math.max(last.end,end);else backlogWindows.push({model,start,end});}
  }
  if(catching.size)console.log(`[muse-credit] catch-up: ${catching.size} charges written since ${new Date(floor).toISOString()} still wait for 剧变's amount; looking them up in ${backlogWindows.length} windows`);
 }
 const bounded=(map,id,value)=>{map.delete(id);map.set(id,value);while(map.size>SUPPLIER_LIMIT)map.delete(map.keys().next().value);};
 let settledHookFailed=false,quotedHookFailed=false;
 function supplierBooked(key,micros){
  try{onSupplierSettled({key,micros});}
  catch(error){void error;if(!settledHookFailed){settledHookFailed=true;console.error("[muse-credit] a call record did not take 剧变's amount; the ledger keeps it");}}
 }
 // An image still without an amount above ¥0 when its wait ends: its estimated charge settles at the amount it holds, its quote.
 function imageQuoted(requestId,item){
  images.delete(requestId);
  const result=store.settle({key:item.key,micros:item.micros,state:'exact',labels:{basis:'quote'}});
  console.error(`[muse-credit] 剧变 ${item.zero?'logged image call '+requestId+' at ¥0':'did not log image call '+requestId} for ${Math.round(supplierImageWaitMs/60000)} minutes; charged its quote of ${item.micros} micro-yuan (${item.model??'?'})`);
  if(!result)return;
  try{onSupplierQuoted({key:item.key,micros:item.micros});}
  catch(error){void error;if(!quotedHookFailed){quotedHookFailed=true;console.error('[muse-credit] a call record did not take its quote; the ledger keeps it');}}
 }
 // An image entry: an amount above ¥0 settles the image; ¥0 keeps it waiting, and the first ¥0 is logged once.
 function imageEntry(requestId,item,micros){
  if(micros>0){images.delete(requestId);supplierSettle(item.key,micros,requestId);return true;}
  if(!item.zero){item.zero=true;console.log(`[muse-credit] 剧变 logged image call ${requestId} at ¥0; waiting up to ${Math.round(supplierImageWaitMs/60000)} minutes for its amount`);}
  return false;
 }
 // A chat charge 剧变's amount settled or corrected teaches its model's price (chat-rates.mjs), under the model the call was priced as.
 function learn(key,micros,model){
  const charge=store.charge(key);
  if(charge?.kind==='chat')chatRates.observe(model??charge.model_answered,key,charge.units,micros);
 }
 function supplierSettle(key,micros,requestId,model){
  const result=store.settle({key,micros,state:'exact',labels:{basis:'supplier'}});
  if(result)bounded(settled,requestId,{key,micros,corrections:0,model});
  if(result?.micros===micros){supplierBooked(key,micros);learn(key,micros,model);}
 }
 function awaitSupplier(key,requestId,model,basis,micros,at=now(),image=false){
  if(supplierUnmatchedMs===null||typeof requestId!=='string'||!requestId)return;
  const entry=early.get(requestId);
  if(image){
   const item={key,at,model,basis,micros,zero:false};bounded(images,requestId,item);
   if(entry){early.delete(requestId);imageEntry(requestId,item,entry.micros);}
   return;
  }
  if(entry){
   early.delete(requestId);
   if(waitsForFill(basis,entry.micros))bounded(zeroChats,requestId,{key,at,model,basis,micros});else supplierSettle(key,entry.micros,requestId,model);
   return;
  }
  bounded(awaiting,requestId,{key,at,model,basis,micros});
 }

 /** The rule every charge's department label follows; `restampDepartments` brings older charges in line once. */
 const DEPT_RULE='bu-suffix-1';
 return {
  trialSpend:store.trialSpend?.forRelay(trialAuthority,{mode,placeLabels,walletPolicy:trialWalletPolicy,wallet:id=>store.wallet('p:'+id)}),
  mode,deptOf,groupOf,nameOf,isAdmin,allowed,
  /** A department's display name. @param {string} id Department id. @returns {string|null} Name, or null when unknown. */
  deptName(id){deptOf('');return deptNames.get(id)??null;},
  /**
   * Re-stamp every charge's department label with today's rule, once per rule and only after the organization snapshot
   * has loaded. Transfers are left as they were written.
   * @returns {number|null} Charges changed, or null when the snapshot is not ready or the rule was applied before.
   */
  restampDepartments(){
   if(!organization?.getSnapshot?.()?.updatedAt)return null;deptOf('');
   if(!deptByAccount.size)return null;
   return store.restamp({rule:DEPT_RULE,departments:new Map(accounts.list().map(item=>[item.id,deptOf(item.id)?'d:'+deptOf(item.id):null]))});
  },
  /**
   * Hold money for a chat request before it reaches a model, at most what the person has left. Null means go on.
   * @param {object} input `{account, requestId, model, bytes, maxTokens, labels}`.
   * @returns {object|null} Refusal (`{status, code, reason, quota_kind, left_fen, lead_name?}`) or null.
   */
  chatBegin({account:id,requestId,model,bytes,maxTokens,labels={}}){
   const current=mode();if(current==='off')return null;
   ensureOpened(id);
   const result=store.hold({key:chatKey(requestId),account:id,kind:'chat',micros:chatEstimate(model,bytes,maxTokens,usageKey(id,labels.session_key,model)),need:'positive',enforce:current==='enforce',within:true,
    labels:{...labels,...placeLabels(id),model_requested:model}});
   return result.ok?null:refusal(id,result);
  },
  /** Re-estimate the hold when another model of the chain answers. @param {object} input `{requestId, model, bytes, maxTokens}`. @returns {void} */
  chatAttempt({requestId,model,bytes,maxTokens}){
   if(mode()==='off')return;
   const charge=store.charge(chatKey(requestId));if(!charge||charge.state!=='held')return;
   store.rehold(chatKey(requestId),chatEstimate(model,bytes,maxTokens,usageKey(charge.account,charge.session_key,model)),{model_answered:model},{within:true});
  },
  /**
   * Settle a finished chat request from its metadata record: measured usage at the answering model's 剧变 price; no usage
   * after the supplier answered charges the input estimate. A request no supplier answered is released.
   * A dedicated trial keeps its full hold until a signed terminal statement settles it.
   * @param {object} input `{requestId, bytes, record}` (`record` from model-request-metadata `finish`).
   * @returns {void}
   */
  chatFinish({requestId,bytes,record}){
   const upstreamId=record?.upstream_request_id;
   if(upstreamId&&store.trialSpend){
    store.trialSpend.link(requestId,upstreamId);
    if(early.has(upstreamId))store.trialSpend.observe(upstreamId,early.get(upstreamId).micros);
   }
   const key=chatKey(requestId),charge=store.charge(key);if(!charge||charge.state!=='held')return;
   if(charge.basis==='trial_hold')return;
   chargeSkipped(key,charge,record?.model_fallbacks);
   const model=record?.answered_model??record?.requested_model??charge.model_requested;
   const priceModel=record?.forwarded_model??model;
   const {input,output,cached}=tokensOf(record?.usage);
   const labels={model_answered:model,...record?.upstream_request_id?{upstream_request_id:record.upstream_request_id}:{}};
   // A supplier that answered with an error charges nothing here, even when it reported the input it read.
   const status=record?.upstream_status??record?.client_status;
   if(Number.isInteger(status)&&(status<200||status>=300)){store.release(key);return;}
   // A supplier that reported an error and produced no output charges nothing either. No output without a normal finish
   // is still charged until 剧变's own per-call charge says otherwise.
   if((record?.upstream_error||record?.upstream_answer_error)&&!(output>0)&&!record?.upstream_answer_output){store.release(key);return;}
   if(Number.isSafeInteger(input)||Number.isSafeInteger(output)){
    rememberUsage(usageKey(charge.account,charge.session_key,charge.model_requested),{input,cached});
    const price=chatYuan(priceModel,{input:input??0,cached,output:output??0});
    const micros=price?.yuan===null||price?.yuan===undefined?0:Math.ceil(price.yuan*MICROS_PER_YUAN);
    store.settle({key,micros,state:'estimated',units:{input:input??0,cached,output:output??0},labels:{...labels,price_version:price?.version??undefined,basis:basisOf(price)}});
    awaitSupplier(key,record?.upstream_request_id,priceModel,basisOf(price),micros);
   }else if(record?.upstream_status===200||record?.client_status===200){
    const price=chatYuan(priceModel,{input:Math.ceil(Math.max(0,bytes)/3),cached:0,output:0});
    const priced=price?.yuan!==null&&price?.yuan!==undefined,micros=priced?Math.ceil(price.yuan*MICROS_PER_YUAN):0;
    store.settle({key,micros,state:'estimated',units:{},labels:{...labels,basis:priced?'quote':'unpriced'}});
    awaitSupplier(key,record?.upstream_request_id,priceModel,priced?'quote':'unpriced',micros);
   }else{store.release(key);return;}
   remind(charge.account);
  },
  /**
   * After a restart, wait again for 剧变's amount for every charge the ledger still holds `estimated` with 剧变's request id and
   * settled within the last `supplierUnmatchedMs`, or `supplierImageWaitMs` for an image; older ones are left to the catch-up.
   * Call before the call log is read.
   * @returns {number} Charges waiting again (0 without the call log).
   */
  supplierResume(){
   if(supplierUnmatchedMs===null)return 0;
   const rows=store.supplierPending(now()-Math.max(supplierUnmatchedMs,supplierImageWaitMs))
    .filter(row=>row.kind!=='video'&&(row.kind==='image'||!(row.settledAt<now()-supplierUnmatchedMs)));
   for(const row of rows)awaitSupplier(row.key,row.upstream_request_id,row.model_answered,row.basis,row.micros??0,row.settledAt,row.kind==='image');
   return rows.length;
  },
  /**
   * The narrow reads of 剧变's personal log the gateway needs now (supplier-charges.mjs `lookups`), as `{model, start, end}` in epoch
   * milliseconds with 剧变's model name: for each model with an image or a chat call 剧变 logged at ¥0 waiting for its amount, from
   * five minutes before the oldest such call to now; then the next `SUPPLIER_LOOKUPS` windows of the catch-up, in turn.
   * @returns {Array<{model:string,start:number,end:number}>} Reads.
   */
  supplierLookups(){
   const oldest=new Map();
   for(const item of [...images.values(),...zeroChats.values()]){const name=supplierName(item.model);if(name)oldest.set(name,Math.min(oldest.get(name)??Infinity,item.at));}
   const reads=[...oldest].map(([model,at])=>({model,start:at-300000,end:now()}));
   for(let taken=0;taken<SUPPLIER_LOOKUPS&&taken<backlogWindows.length;taken++){reads.push(backlogWindows[backlogTurn%backlogWindows.length]);backlogTurn++;}
   return reads;
  },
  /**
   * Charge chat and image calls what 剧变 charged (entries of `createSupplierCharges`, a settled task's under its pre-charge's request id): a waiting charge is settled `exact` at 剧变's amount with
   * basis `supplier`; an entry for a call not settled yet waits for it; a changed entry for a charge already settled this way
   * (剧变 reconciling with its own supplier) is booked as a correction of the difference. Each settlement and correction then calls `onSupplierSettled`.
   * @param {{requestId:string,micros:number}[]} entries 剧变's charges in micro-yuan.
   * @returns {number} Charges settled or corrected.
   */
  supplierCharges(entries){
   let changed=0;
   for(const {requestId,micros,model:named} of entries){
    store.trialSpend?.observe(requestId,micros);
    const waiting=awaiting.get(requestId)??catching.get(requestId)??zeroChats.get(requestId);
    if(waiting){
     awaiting.delete(requestId);catching.delete(requestId);learnName(waiting.model,named);
     if(waitsForFill(waiting.basis,micros)){if(!zeroChats.has(requestId))bounded(zeroChats,requestId,{...waiting,at:waiting.at??now()});continue;}
     zeroChats.delete(requestId);supplierSettle(waiting.key,micros,requestId,waiting.model);changed++;continue;
    }
    const image=images.get(requestId);
    if(image){learnName(image.model,named);if(imageEntry(requestId,image,micros))changed++;continue;}
    const done=settled.get(requestId);
    if(done){
     if(done.micros!==micros){
      const corrections=done.corrections+1;
      const moved=store.correct({correctionId:'supplier-'+corrections,chargeKey:done.key,micros:micros-done.micros,reason:'剧变 reconciled'});
      bounded(settled,requestId,{key:done.key,micros,corrections,model:done.model});changed++;
      if(moved){supplierBooked(done.key,micros);learn(done.key,micros,done.model);}
     }
     continue;
    }
    if(supplierUnmatchedMs!==null)bounded(early,requestId,{micros,at:now()});
   }
   return changed;
  },
  /**
   * Stop waiting for 剧变's charge after `supplierUnmatchedMs`: such charges stay `estimated` at the amount they were settled
   * at, pending reconciliation, and one journal line counts them and their amount by model and basis; the catch-up (run from here
   * every `supplierCatchUpEveryMs`) looks up those not at 剧变's list price again. Unmatched entries are dropped after the same time.
   * An image whose `supplierImageWaitMs` has passed without an amount above ¥0 settles at its quote instead (one line each).
   * @returns {number} Charges reported as unmatched.
   */
  supplierSweep(){
   if(supplierUnmatchedMs===null)return 0;
   if(now()-caughtUpAt>=supplierCatchUpEveryMs)catchUp();
   const imageCutoff=now()-supplierImageWaitMs;
   for(const [id,item] of [...images])if(item.at<=imageCutoff)imageQuoted(id,item);
   const cutoff=now()-supplierUnmatchedMs,counts={};let unmatched=0,micros=0;
   for(const [id,item] of awaiting){
    if(item.at>cutoff)break;
    awaiting.delete(id);unmatched++;micros+=item.micros;
    const name=(item.model??'?')+' '+item.basis;counts[name]=(counts[name]??0)+1;
   }
   for(const [id,item] of early){if(item.at>cutoff)break;early.delete(id);}
   let unfilled=0;for(const [id,item] of [...zeroChats])if(item.at<=imageCutoff){zeroChats.delete(id);unfilled++;}
   if(unfilled)console.error('[muse-credit] '+JSON.stringify({code:'supplier_charge_zero_unfilled',charges:unfilled}));
   if(unmatched)console.error('[muse-credit] '+JSON.stringify({code:'supplier_charge_unmatched',charges:unmatched,micros,by_model:counts}));
   return unmatched;
  },
  /**
   * Hold a generation job's quote (all of it must be left) right before the job is created; same request, same hold.
   * @param {object} input `{account, requestId, kind, model, quoteFen, labels}`; `labels.price_version` names the quote's price.
   * @returns {object|null} Refusal or null.
   */
  genHold({account:id,requestId,kind,model,quoteFen,labels={}}){
   const current=mode();if(current==='off')return null;
   ensureOpened(id);
   const micros=Number.isSafeInteger(quoteFen)&&quoteFen>0?quoteFen*FEN:0;
   const result=store.hold({key:'gen:'+id+':'+requestId,account:id,kind,micros,need:micros?'full':'positive',enforce:current==='enforce',labels:{...labels,...placeLabels(id),model_requested:model}});
   return result.ok?null:refusal(id,result,micros);
  },
  /**
   * Settle a generation job when it ends: its cost in fen (unpriced counts 0 with basis `unpriced`); a job with cost 0 or
   * cancelled releases its hold; an uncertain job keeps it.
   * @param {object} row Job row (`account_id`, `request_id`, `kind`, `model`, `units_json`).
   * @param {object} fields Final fields (`status`, `cost_fen`, `cost_state`, and `price_version` naming the price the cost used, or null
   *  when the quote stood and the hold's `price_version` stays).
   * @returns {void}
   */
  genSettle:settleGeneration,
  /**
   * The ledger charge of a generation job: its state and what it holds, or null when it has none.
   * @param {{account_id:string, request_id:string}} row Job row.
   * @returns {{state:string, held_fen:number, fen:number|null, units:object}|null} The charge.
   */
  genCharge(row){
   const charge=store.charge('gen:'+row.account_id+':'+row.request_id);
   return charge&&{state:charge.state,held_fen:charge.held/FEN,fen:charge.micros===null?null:charge.micros/FEN,units:charge.units??{}};
  },
  /**
   * Settle the hold of a job whose outcome was unknown, by evidence (gen-hold-check.mjs: 剧变's answer, or an administrator): `charge`
   * charges `fen` as an ordinary finished job is charged, `release` gives the hold back. Only a charge still held changes, once.
   * @param {object} row Job row (`account_id`, `request_id`, `model`, `units_json`).
   * @param {{action:'charge'|'release', fen?:number, exact?:boolean, priceVersion?:string|null, check:{id:number, by:'auto'|'admin'}}} input
   *  What to do; `exact` marks a cost priced from 剧变's reported usage rather than the quote; `check` names the evidence, recorded in the
   *  charge's units as `hold_check` and `hold_check_by`.
   * @returns {boolean} True when the hold was settled now; false when it was not held any more.
   */
  genResolve(row,{action,fen,exact=false,priceVersion=null,check}){
   const key='gen:'+row.account_id+':'+row.request_id,charge=store.charge(key);
   if(charge?.state!=='held')return false;
   let units={};try{units=JSON.parse(row.units_json??'{}');}catch(error){void error;}
   if(!units||typeof units!=='object'||Array.isArray(units))units={};
   delete units.clip_target;
   units={...units,hold_check:check.id,hold_check_by:check.by};
   if(action==='release'){
    const released=store.release(key,{units});
    if(released)remind(row.account_id);
    return released;
   }
   if(action!=='charge'||!Number.isSafeInteger(fen)||fen<0)throw new CreditError('invalid_amount');
   const requestId=typeof units.upstream_request_id==='string'&&UPSTREAM_ID.test(units.upstream_request_id)?units.upstream_request_id:undefined;
   store.settle({key,micros:fen*FEN,state:'estimated',units,labels:{model_answered:row.model,basis:exact?'list':'quote',price_version:priceVersion,...requestId?{upstream_request_id:requestId}:{}}});
   remind(row.account_id);
   return true;
  },
  /**
   * Settle held generation charges from their recorded terminal jobs before generation resumes.
   * Missing jobs and queued, running or uncertain outcomes retain their holds. Payer, request and operation must match.
   * An old unusable supplier answer may still carry its quote in `cost_fen`. Its charge is unpriced.
   * @param {(account:string,requestId:string)=>object|undefined} findJob Recovered job lookup.
   * @returns {void}
   * @throws {Error} A ledger read or write fails. The caller must keep generation stopped until recovery succeeds.
   */
  reconcileGenHolds(findJob){
   for(const {key,account,kind} of store.generationHolds()){
    const prefix='gen:'+account+':';
    const job=key.startsWith(prefix)?findJob(account,key.slice(prefix.length)):undefined;
    if(!job)continue;
    if(job.account_id!==account||job.kind!==kind||prefix+job.request_id!==key){
     console.error('[muse-credit] generation recovery skipped a mismatched job');
     continue;
    }
    if(!['done','failed','canceled'].includes(job.status))continue;
    const legacyUnpriced=job.status==='failed'&&job.error_kind==='upstream_failed'&&job.error_text==='供应商回了结果，但没有成品'
     &&job.cost_state==='estimated'&&job.cost_fen===job.quote_fen;
    settleGeneration(job,legacyUnpriced?{...job,cost_fen:null,cost_state:'unpriced'}:job);
   }
  },
  /**
   * Apply correction runs once each (owner 12-02 11:26: refunds as append-only corrections with a reason). A run names its
   * rule; `dryRun` only reports the amounts. `chat-zero-output` refunds the remaining amount of estimated chat charges
   * without output tokens before `before` (ISO time). Each write checks the remaining amount inside its transaction.
   * @param {Array<{id:string,rule:string,before?:string,reason:string,dryRun?:boolean}>} runs Correction runs.
   * @returns {Array<{id:string,applied:boolean,dryRun:boolean,charges:number,micros:number,people:Array<{account:string,charges:number,micros:number}>}>} What each run did or would do (skipped runs are left out).
   */
  applyCorrections(runs){
   const out=[];
   for(const run of runs??[]){
    if(!run||typeof run.id!=='string'||store.meta('correction:'+run.id)!==null)continue;
    if(run.rule!=='chat-zero-output')throw new CreditError('unknown_correction_rule');
    const before=Date.parse(run.before??'');if(!Number.isFinite(before))throw new CreditError('invalid_correction_before');
    const people=new Map();
    let micros=0,charges=0,after='';
    for(;;){
     const targets=store.zeroOutputChats({before,after});
     if(!targets.length)break;
     for(const charge of targets){
      const moved=run.dryRun?-charge.micros:store.refundZeroOutput({correctionId:run.id,chargeKey:charge.key,before,reason:run.reason});
      if(!moved)continue;
      const person=people.get(charge.account)??{account:charge.account,charges:0,micros:0};
      person.charges++;person.micros+=moved;people.set(charge.account,person);
      charges++;micros+=moved;
     }
     after=targets.at(-1).key;
    }
    if(!run.dryRun)store.meta('correction:'+run.id,new Date(now()).toISOString());
    out.push({id:run.id,applied:!run.dryRun,dryRun:!!run.dryRun,charges,micros,people:[...people.values()].sort((a,b)=>a.micros-b.micros)});
   }
   return out;
  },
  /** Refuse a new paid call (transcription, search) when nothing is left. @param {string} id Account. @returns {object|null} Refusal or null. */
  check(id){
   if(mode()!=='enforce')return null;
   ensureOpened(id);
   const wallet=store.wallet('p:'+id),result={available:wallet?.available??0,refusal:!wallet||wallet.received===0?'unallocated':wallet.available<=0?'used_up':undefined};
   return result.refusal?refusal(id,result):null;
  },
  /** The list price per audio hour `asrSettle` charges for a transcription service. @param {string} serviceVersion `flash`, `standard-v1` or `standard-v2`.
   * @returns {number|null} Yuan per hour, or null while the ledger is off or the service has no list price. */
  asrRate(serviceVersion){
   const rate=prices.asrPerHour?.[serviceVersion];
   return mode()!=='off'&&typeof rate==='number'?rate:null;
  },
  /** Charge a finished transcription by its verified audio length and service. @param {string} id Account. @param {object} job `{id, duration, serviceVersion}`. @returns {void} */
  asrSettle(id,job){
   if(mode()==='off'||!Number.isFinite(job?.duration))return;
   const rate=prices.asrPerHour?.[job.serviceVersion];
   if(job.serviceVersion==='flash'&&job.flashSettlement===1){
    // Never overwrite an existing task (including another account's or a correction).
    if(!['complete','silent'].includes(job.status)||job.duration<=0||!Number.isFinite(rate)||rate<=0||
       !Number.isSafeInteger(asrMicros(job.duration,rate))||store.charge('asr:'+job.id))return;
   }
   store.settle({key:'asr:'+job.id,account:id,kind:'asr',micros:typeof rate==='number'?asrMicros(job.duration,rate):0,state:'estimated',
    units:{seconds:Math.round(job.duration*10)/10},labels:{...placeLabels(id),model_requested:job.serviceVersion,basis:typeof rate==='number'?'list':'unpriced'}});
   remind(id);
  },
  /** Charge one successful web search by its source. @param {string} id Account. @param {object} input `{searchId, source}`. @returns {void} */
  searchCharge(id,{searchId,source}){
   if(mode()==='off')return;
   const rate=prices.searchPerCall?.[source];
   store.settle({key:'search:'+searchId,account:id,kind:'search',micros:typeof rate==='number'?Math.ceil(rate*MICROS_PER_YUAN):0,state:'estimated',units:{searches:1},
    labels:{...placeLabels(id),model_requested:source,basis:typeof rate==='number'?'list':'unpriced'}});
   remind(id);
  },
  /**
   * Book the tokens of one embedding request (the knowledge base's meaning search) as an `embedding` charge to a service account (`svc-kb-embedding`).
   * An unknown model is booked at ¥0 as unpriced. The reminder steps run as for a person; they reach the account's own notices, so who is told about a service account is the notifier's to decide.
   * @param {string} id The account the charge is booked to.
   * @param {{requestId:string,model:string,tokens:number}} input The request, the model that answered and the tokens it billed.
   * @returns {void}
   */
  embeddingCharge(id,{requestId,model,tokens}){
   if(mode()==='off'||!Number.isSafeInteger(tokens)||tokens<0)return;
   const rate=prices.embeddingPerMillion?.[model];
   store.settle({key:'embed:'+requestId,account:id,kind:'embedding',micros:typeof rate==='number'?Math.ceil(tokens/1e6*rate*MICROS_PER_YUAN):0,state:'estimated',units:{tokens},
    labels:{model_requested:model,basis:typeof rate==='number'?'list':'unpriced'}});
   remind(id);
  },
  /** A person's money and reminder line, for their own progress bar and for Muse. @param {string} id Account. @returns {object} Money in fen. */
  me(id){
   const wallet=store.wallet('p:'+id)??{received:0,spent:0,held:0,available:0};
   const lead=groupOf(id);
   return {mode:mode(),total_fen:Math.floor(wallet.received/FEN),used_fen:Math.ceil((wallet.spent+wallet.held)/FEN),left_fen:Math.floor(wallet.available/FEN),
    spent_micros:wallet.spent,held_micros:wallet.held,received_micros:wallet.received,
    lead_name:lead&&lead!==id?nameOf(lead):null,admin:isAdmin(id),group:lead?'g:'+lead:null,dept:deptOf(id)?'d:'+deptOf(id):null,dept_name:deptOf(id)?deptNames.get(deptOf(id))??null:null};
  },
  /**
   * Which accounts a viewer may see money for: everyone (owner, administrators), the department (head), the group (lead), or only self.
   * @param {string} viewer Account.
   * @returns {{all:boolean,accounts:Set<string>,wallets:Set<string>}} Visible people and wallets they may give from.
   */
  scope(viewer){
   if(isAdmin(viewer))return {all:true,accounts:new Set(),wallets:new Set(['company'])};
   const value=tree(),accountsSeen=new Set([viewer]),wallets=new Set();
   if(value){
    for(const [dept,heads] of value.heads)if(heads.has(viewer)){wallets.add('d:'+dept);for(const item of accounts.list())if(deptOf(item.id)===dept)accountsSeen.add(item.id);}
    const members=value.groups.get(viewer);if(members){wallets.add('g:'+viewer);for(const member of members)accountsSeen.add(member);}
   }
   return {all:false,accounts:accountsSeen,wallets};
  },
  /**
   * Move money as `actor`. An authorized replay returns the original transfer. A new company grant is booked through the receiver's department.
   * @param {object} input `{actor, requestId, from, to, fen, reason?, via:'console'|'muse', expectedDept?}`. A confirmed personal grant carries the expected department id, or null for an unassigned recipient.
   * @returns {object} Transfer result plus `from`, `to` money after it.
   * @throws {CreditError} `forbidden` (403), `not_enough` (409), `request_conflict` (409) or invalid input (400).
   */
  transfer({actor,requestId,from,to,fen,reason=null,via,expectedDept}){
   if(!Number.isSafeInteger(fen)||fen<=0||fen>100_000_000)throw new CreditError('invalid_amount');
   if(via!=='console'&&via!=='muse')throw new CreditError('invalid_via');
   const micros=fen*FEN;
   if(!allowed(actor,from,to))throw new CreditError('forbidden',403);
   const requestKey='tx:'+actor+':'+requestId;
   const requestHash=createHash('sha256').update(JSON.stringify({from,to,fen,via,reason,expectedDept})).digest('hex');
   const receipt=store.transferReceipt({requestKey,actor,via,reason});
   if(receipt){
    if(receipt.requestHash!==null){
     if(receipt.requestHash!==requestHash)throw new CreditError('request_conflict',409);
    }else{
     const first=receipt.legs[0],last=receipt.legs.at(-1);
     if(first.from!==from||last.to!==to||receipt.legs.some(leg=>leg.micros!==micros))throw new CreditError('request_conflict',409);
     if(expectedDept!==undefined){
      // Older company transfers carry the original department in their legs. Other old transfers have no placement receipt.
      const dept=from==='company'?(receipt.legs.length===2&&first.to.startsWith('d:')?first.to.slice(2):null):deptOf(to.slice(2))??null;
      if(dept!==expectedDept)throw new CreditError('request_conflict',409);
     }
    }
    return {repeated:true,legs:receipt.legs};
   }
   const receiverDept=to.startsWith('p:')?deptOf(to.slice(2)):to.startsWith('g:')?deptOf(to.slice(2)):undefined;
   if(expectedDept!==undefined){
    const recipient=to.startsWith('p:')?account(to.slice(2)):null;
    if(!recipient||recipient.disabled)throw new CreditError('recipient_unavailable',409);
    if((receiverDept??null)!==expectedDept)throw new CreditError('placement_changed',409);
   }
   const legs=from==='company'&&receiverDept&&!to.startsWith('d:')?[{from,to:'d:'+receiverDept,micros},{from:'d:'+receiverDept,to,micros}]:[{from,to,micros}];
   return store.transfer({requestKey,legs,actor,via,reason,requestHash});
  },
  /**
   * Give every account created before `before` the one-time opening grant, booked through its department. Repeating it
   * grants nobody twice; accounts created later get nothing from it.
   * @param {object} input `{before}` ms; accounts with `createdAt` before it qualify.
   * @returns {{granted:number,skipped:number}} New grants and accounts already granted or not qualifying.
   */
  opening({before}){
   let granted=0,skipped=0;
   for(const item of accounts.list()){if(openOne(item,before))granted++;else skipped++;}
   return {granted,skipped};
  },
 };
}
