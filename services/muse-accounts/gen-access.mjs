/** Quota stop list and record viewers for the generation relay: two small files the console writes, reread by mtime and held in memory; the stop list is checked at most every 30 s, the viewers file at most every second so a withdrawn view ends within about a second. */
import {stat,readFile} from 'node:fs/promises';

/** 402 `quota_exhausted` text when the stop list gives no reason or amounts. */
export const QUOTA_DEFAULT_REASON='你本月的额度已用完，请找主人或管理员在管理台加额度';
const ACCOUNT=/^[A-Za-z0-9_-]{1,64}$/;
const QUOTA_KINDS=['unallocated','used_up'];
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const stamp=value=>Number.isSafeInteger(value)&&value>0;
const yuan=fen=>'¥'+(fen/100).toLocaleString('en-US',{minimumFractionDigits:fen%100?2:0,maximumFractionDigits:2});

/** Resolve the stop-list and viewers settings.
 * @param {object} env Deployment environment.
 * @returns {{blockedFile:string,staleOpen:boolean,viewersFile:string}} Validated paths and the stale-list policy.
 * @throws {Error} `MUSE_QUOTA_STALE_OPEN` is not `on` or `off`, or a path is not absolute.
 */
export function resolveGenAccessOptions(env=process.env){
 const blockedFile=env.MUSE_QUOTA_BLOCKED_FILE||'/var/lib/muse-console/quota/blocked.json';
 const viewersFile=env.MUSE_GEN_VIEWERS_FILE||'/var/lib/muse-console/access/viewers.json';
 const open=env.MUSE_QUOTA_STALE_OPEN??'on';
 if(!['on','off'].includes(open))throw Error('Invalid MUSE_QUOTA_STALE_OPEN; use on or off');
 for(const file of [blockedFile,viewersFile])if(!file.startsWith('/'))throw Error('Quota and viewers files must be absolute paths');
 return {blockedFile,staleOpen:open==='on',viewersFile};
}

// One file watched by mtime+size: stat at most every `recheckMs`, reread only when either changed, one refresh at a time.
function watchedFile({file,parse,recheckMs,maxBytes,now,onWarn}){
 let checkedAt=-Infinity,signature,refreshing;
 const state={value:undefined,error:undefined};
 async function refresh(){
  checkedAt=now();
  let info;
  try{info=await stat(file);}catch(error){signature=undefined;state.error=error.code==='ENOENT'?'missing':'unreadable';state.missing=true;return;}
  const next=info.mtimeMs+':'+info.size;
  if(next===signature)return;
  signature=next;state.missing=false;
  try{
   if(!info.isFile()||info.size>maxBytes)throw Error('size');
   state.value=parse(JSON.parse(await readFile(file,'utf8')));state.error=undefined;
  }catch(error){state.error='invalid';onWarn('invalid');}
 }
 return {state,async current(){
  if(now()-checkedAt>=recheckMs){refreshing??=refresh().finally(()=>{refreshing=undefined;});}
  if(refreshing)await refreshing;
  return state;
 }};
}

/** Read the console's stop list: `{version:1, generated_at, month?, blocked:[{account, quota_fen?, used_fen?, since?, reason?, kind?, lead_name?}], quotas?:{<account>:{quota_fen, used_fen}}}`.
 * `kind` (`unallocated` or `used_up`) and `lead_name` (up to 40 characters) are passed to clients as written; other values of either are ignored.
 * `quotas` lists everyone with a quota this period, blocked or not (optional `unpriced`: calls without a price); a blocked entry's own amounts fill in an account missing there.
 * The console writes `quotas` only while it enforces quotas, so its presence is what `enforced` reports; unknown keys in an entry are ignored.
 * An invalid file keeps the last good list; a list older than `staleMs` counts as empty while `staleOpen` is on. Checks never read the file on the request path more than once per `recheckMs`.
 * @param {object} options `{file, staleOpen, now?, recheckMs?, staleMs?, maxBytes?, onWarn?}`.
 * @returns {{check:(accountId:string)=>Promise<{reason:string, limitFen?:number, usedFen?:number, kind?:string, leadName?:string}|null>, quota:(accountId:string)=>Promise<object>, status:()=>object}} Membership check with the person's amounts, the person's quota view, and a health view without account ids.
 */
export function createStopList({file,staleOpen=true,now=Date.now,recheckMs=30000,staleMs=600000,maxBytes=2*1024*1024,onWarn=()=>console.error('[muse-gen] Quota stop list is unreadable; the last good list stays in force')}){
 let good;let staleReported=false;
 const parse=value=>{
  if(!plain(value)||value.version!==1||!stamp(value.generated_at)||!Array.isArray(value.blocked)||value.blocked.length>100000)throw Error('format');
  const entries=new Map(),amounts=new Map(),labels=new Map();
  for(const item of value.blocked){
   if(!plain(item)||typeof item.account!=='string'||!ACCOUNT.test(item.account))throw Error('format');
   const reason=typeof item.reason==='string'&&item.reason.length<=200&&!/[\x00-\x1f\x7f]/.test(item.reason)&&item.reason.trim()?item.reason.trim()
    :Number.isSafeInteger(item.quota_fen)&&Number.isSafeInteger(item.used_fen)&&item.quota_fen>=0&&item.used_fen>=0?`你本月的额度 ${yuan(item.quota_fen)} 已用完（已用 ${yuan(item.used_fen)}），请找主人或管理员在管理台加额度`:QUOTA_DEFAULT_REASON;
   const kind=QUOTA_KINDS.includes(item.kind)?item.kind:undefined,leadName=typeof item.lead_name==='string'&&item.lead_name.trim()&&[...item.lead_name].length<=40&&!/[\x00-\x1f\x7f]/.test(item.lead_name)?item.lead_name.trim():undefined;
   entries.set(item.account,reason);if(kind||leadName)labels.set(item.account,{...kind?{kind}:{},...leadName?{leadName}:{}});
   if(Number.isSafeInteger(item.quota_fen)&&Number.isSafeInteger(item.used_fen)&&item.quota_fen>=0&&item.used_fen>=0)amounts.set(item.account,{limitFen:item.quota_fen,usedFen:item.used_fen});
  }
  if(value.quotas!==undefined){
   if(!plain(value.quotas)||Object.keys(value.quotas).length>100000)throw Error('format');
   for(const [account,item] of Object.entries(value.quotas)){
    if(!ACCOUNT.test(account)||!plain(item)||!Number.isSafeInteger(item.quota_fen)||!Number.isSafeInteger(item.used_fen)||item.quota_fen<0||item.used_fen<0)throw Error('format');
    amounts.set(account,{limitFen:item.quota_fen,usedFen:item.used_fen,...Number.isSafeInteger(item.unpriced)&&item.unpriced>=0?{unpriced:item.unpriced}:{}});
   }
  }
  const month=typeof value.month==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(value.month)?value.month:null;
  good={generatedAt:value.generated_at,entries,amounts,labels,month,hasQuotas:value.quotas!==undefined};return good;
 };
 const watched=watchedFile({file,parse,recheckMs,maxBytes,now,onWarn});
 const stale=()=>!good||now()-good.generatedAt>staleMs;
 return {
  async check(accountId){
   await watched.current();
   if(!good)return null;
   if(stale()){
    if(!staleReported){staleReported=true;console.error(staleOpen?'[muse-gen] Quota stop list is stale; quota checks are open':'[muse-gen] Quota stop list is stale; the last list stays in force');}
    if(staleOpen)return null;
   }else staleReported=false;
   const reason=good.entries.get(accountId);return reason===undefined?null:{reason,...good.amounts.get(accountId),...good.labels.get(accountId)};
  },
  /** One person's quota as the console last wrote it: `{month, limitFen, usedFen, unpriced, blocked, reason?, kind?, leadName?, enforced, generatedAt, stale}`; amounts are null without a quota or a list; `enforced` is whether a current list carries `quotas`. */
  async quota(accountId){
   await watched.current();
   if(!good)return {month:null,limitFen:null,usedFen:null,unpriced:null,blocked:false,enforced:false,generatedAt:null,stale:true};
   const old=stale(),reason=good.entries.get(accountId),own=good.amounts.get(accountId),blocked=reason!==undefined&&!(old&&staleOpen);
   return {month:good.month,limitFen:own?.limitFen??null,usedFen:own?.usedFen??null,unpriced:own?.unpriced??null,blocked,...blocked?{reason,...good.labels.get(accountId)}:{},
    enforced:good.hasQuotas&&!(old&&staleOpen),generatedAt:good.generatedAt,stale:old};
  },
  status(){return {loaded:!!good,generatedAt:good?.generatedAt??null,blocked:good?.entries.size??0,stale:stale(),staleOpen,fileError:watched.state.error??null};},
 };
}

/** Read the console's viewers file: `{version:1, generated_at, all:[ids], sees:{viewerId:[ids]}}`.
 * A missing, unreadable, invalid or older-than-`staleMs` file leaves only the owner rule: permissions fail closed.
 * The file is checked by modification time at most every `recheckMs` (1 s): one `stat` a second while requests come in, a reread only when it changed.
 * @param {object} options `{file, now?, recheckMs?, staleMs?, maxBytes?, onWarn?}`.
 * @returns {{canSee:(viewerId:string,ownerId:string)=>Promise<boolean>, status:()=>object}} Permission check and a health view.
 */
export function createViewers({file,now=Date.now,recheckMs=1000,staleMs=3600000,maxBytes=4*1024*1024,onWarn=()=>console.error('[muse-gen] Viewers file is invalid; only owners can see their records')}){
 const parse=value=>{
  if(!plain(value)||value.version!==1||!stamp(value.generated_at)||!Array.isArray(value.all)||!plain(value.sees)||value.all.length>10000)throw Error('format');
  let total=0;
  const ids=list=>{if(!Array.isArray(list))throw Error('format');total+=list.length;if(total>500000)throw Error('format');for(const id of list)if(typeof id!=='string'||!ACCOUNT.test(id))throw Error('format');return new Set(list);};
  const sees=new Map();
  for(const [viewer,list] of Object.entries(value.sees)){if(!ACCOUNT.test(viewer))throw Error('format');sees.set(viewer,ids(list));}
  return {generatedAt:value.generated_at,all:ids(value.all),sees};
 };
 const watched=watchedFile({file,parse,recheckMs,maxBytes,now,onWarn});
 const usable=state=>!state.error&&!state.missing&&state.value&&now()-state.value.generatedAt<=staleMs?state.value:undefined;
 return {
  async canSee(viewerId,ownerId){
   if(viewerId===ownerId)return true;
   const value=usable(await watched.current());
   return !!value&&(value.all.has(viewerId)||!!value.sees.get(viewerId)?.has(ownerId));
  },
  status(){const value=usable(watched.state);return {usable:!!value,generatedAt:watched.state.value?.generatedAt??null,fileError:watched.state.error??null};},
 };
}
