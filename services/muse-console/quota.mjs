/**
 * Monthly quotas per person: one amount in fen for language, image and video together.
 *
 * Owner rule (2026-11-26): when a person's quota is used up the gateway stops their model, image and video requests
 * until the owner or a full administrator raises it; before that, reminders go to the person, their lead and the
 * owner. The console computes usage every minute and writes the stop list the gateway reads (`stopListDocument`);
 * the gateway refuses with 402 `quota_exhausted`. No quota set means no limit. Amounts are fen (integers).
 */
import {byAccount} from './records.mjs';
import {recordChange} from './state.mjs';

/** Reminder steps as percentages of the quota; 100 is the stop. */
export const STEPS=[80,95,100];
/** Default daily spend without an approval card that reminds the owner, in fen. */
export const NO_CARD_DAILY_FEN=400_000;
const ACCOUNT=/^[A-Za-z0-9_-]{1,64}$/;

/**
 * Whether the gateway accepts an account id in the stop list.
 * @param {string} account Account id.
 * @returns {boolean} False for ids the stop list leaves out.
 */
export const listedAccount=account=>ACCOUNT.test(account);
const MAX_FEN=100_000_000_00;

/**
 * Create the quota tables.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {void}
 */
export function quotaSchema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS quotas(account TEXT PRIMARY KEY,monthly_fen INTEGER NOT NULL,set_by TEXT NOT NULL,set_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS quota_defaults(department TEXT PRIMARY KEY,monthly_fen INTEGER NOT NULL,set_by TEXT NOT NULL,set_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS quota_stops(month TEXT NOT NULL,account TEXT NOT NULL,since INTEGER NOT NULL,PRIMARY KEY(month,account));
  CREATE TABLE IF NOT EXISTS notices(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,kind TEXT NOT NULL,account TEXT,period TEXT NOT NULL,step INTEGER NOT NULL,
   text TEXT NOT NULL,recipients TEXT NOT NULL,state TEXT NOT NULL,sent_at INTEGER,UNIQUE(kind,account,period,step));`);
}

const monthKey=ms=>{const local=new Date(ms+8*3_600_000);return local.getUTCFullYear()+'-'+String(local.getUTCMonth()+1).padStart(2,'0');};
const dayKey=ms=>new Date(ms+8*3_600_000).toISOString().slice(0,10);
/** Start of the Asia/Shanghai month containing a time. */
export const monthStart=ms=>{const local=new Date(ms+8*3_600_000);return Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),1)-8*3_600_000;};

function checkFen(value){
 if(value!==null&&(!Number.isSafeInteger(value)||value<0||value>MAX_FEN))throw Object.assign(Error('invalid_amount'),{status:400});
}

/**
 * Set, change or clear one person's monthly quota and record the change.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{account:string,fen:number|null,actor:string,now:number}} change Null clears it (back to the department default or no limit).
 * @returns {boolean} False when nothing changed.
 */
export function setQuota(db,{account,fen,actor,now}){
 if(!ACCOUNT.test(account))throw Object.assign(Error('invalid_account'),{status:400});
 checkFen(fen);
 const before=db.prepare('SELECT monthly_fen FROM quotas WHERE account=?').get(account)?.monthly_fen??null;
 if(before===fen)return false;
 if(fen===null)db.prepare('DELETE FROM quotas WHERE account=?').run(account);
 else db.prepare('INSERT INTO quotas(account,monthly_fen,set_by,set_at) VALUES(?,?,?,?) ON CONFLICT(account) DO UPDATE SET monthly_fen=excluded.monthly_fen,set_by=excluded.set_by,set_at=excluded.set_at').run(account,fen,actor,now);
 recordChange(db,{at:now,actor,kind:'quota',subject:account,before:before===null?null:{fen:before},after:fen===null?null:{fen}});
 return true;
}

/**
 * Set, change or clear a department's default monthly quota and record the change.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{department:string,fen:number|null,actor:string,now:number}} change Null clears it.
 * @returns {boolean} False when nothing changed.
 */
export function setDepartmentQuota(db,{department,fen,actor,now}){
 if(!/^[A-Za-z0-9_:.-]{1,128}$/.test(department))throw Object.assign(Error('invalid_department'),{status:400});
 checkFen(fen);
 const before=db.prepare('SELECT monthly_fen FROM quota_defaults WHERE department=?').get(department)?.monthly_fen??null;
 if(before===fen)return false;
 if(fen===null)db.prepare('DELETE FROM quota_defaults WHERE department=?').run(department);
 else db.prepare('INSERT INTO quota_defaults(department,monthly_fen,set_by,set_at) VALUES(?,?,?,?) ON CONFLICT(department) DO UPDATE SET monthly_fen=excluded.monthly_fen,set_by=excluded.set_by,set_at=excluded.set_at').run(department,fen,actor,now);
 recordChange(db,{at:now,actor,kind:'quota-department',subject:department,before:before===null?null:{fen:before},after:fen===null?null:{fen}});
 return true;
}

/**
 * Every person's quota: their own, else the default of the deepest department on any of their paths, else none.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {Array<{id:string,departmentPaths?:Array<Array<{id:string}>>|null}>} members Organization members.
 * @returns {Map<string,{fen:number,source:string}>} Accounts that have a quota.
 */
export function quotasOf(db,members){
 const own=new Map(db.prepare('SELECT account,monthly_fen FROM quotas').all().map(row=>[row.account,Number(row.monthly_fen)]));
 const defaults=new Map(db.prepare('SELECT department,monthly_fen FROM quota_defaults').all().map(row=>[row.department,Number(row.monthly_fen)]));
 const result=new Map();
 for(const [account,fen] of own)result.set(account,{fen,source:'person'});
 for(const member of members){
  if(result.has(member.id))continue;
  let best=null;
  for(const path of member.departmentPaths??[])for(let depth=path.length-1;depth>=0;depth--){
   const fen=defaults.get(path[depth].id);
   if(fen!==undefined){if(!best||depth>best.depth)best={depth,fen,department:path[depth].id};break;}
  }
  if(best)result.set(member.id,{fen:best.fen,source:'department:'+best.department});
 }
 return result;
}

/**
 * Spend per person in a range, in fen: language from the console's copy of the gateway requests, image and video from
 * the copy of the gateway's generation records when present.
 * @param {{records:import('node:sqlite').DatabaseSync,prices:object,media?:(range:{from:number,to:number})=>Map<string,{imageFen:number,videoFen:number,unpriced:number}>,range:{from:number,to:number}}} input Sources and range.
 * @returns {Map<string,{languageFen:number,imageFen:number,videoFen:number,totalFen:number,unpriced:number}>} Per account.
 */
export function spendOf({records,prices,media,range}){
 const result=new Map();
 const entry=account=>{let item=result.get(account);if(!item){item={languageFen:0,imageFen:0,videoFen:0,totalFen:0,unpriced:0};result.set(account,item);}return item;};
 for(const [account,item] of byAccount(records,prices,range)){const row=entry(account);row.languageFen=Math.round(item.yuan*100);row.unpriced+=item.unpricedRequests;}
 if(media)for(const [account,item] of media(range)){const row=entry(account);row.imageFen+=item.imageFen;row.videoFen+=item.videoFen;row.unpriced+=item.unpriced;}
 for(const row of result.values())row.totalFen=row.languageFen+row.imageFen+row.videoFen;
 return result;
}

/**
 * Compare this month's spend with each quota.
 * @param {{quotas:Map<string,{fen:number,source:string}>,spend:Map<string,object>}} input Quotas and month spend.
 * @returns {Array<{account:string,quotaFen:number,source:string,usedFen:number,step:number,unpriced:number,split:object}>} People with a quota; `step` is the highest reached step (0, 80, 95 or 100).
 */
export function quotaStates({quotas,spend}){
 return [...quotas].map(([account,quota])=>{
  const used=spend.get(account)??{languageFen:0,imageFen:0,videoFen:0,totalFen:0,unpriced:0};
  const ratio=quota.fen===0?(used.totalFen>0?1:0):used.totalFen/quota.fen;
  const step=[...STEPS].reverse().find(value=>ratio*100>=value)??0;
  return {account,quotaFen:quota.fen,source:quota.source,usedFen:used.totalFen,step,unpriced:used.unpriced,split:{language:used.languageFen,image:used.imageFen,video:used.videoFen}};
 });
}

/**
 * The stop list the gateway reads: people whose quota is used up this month. Remembers when each was first stopped.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{states:ReturnType<typeof quotaStates>,now:number,enforced?:boolean,leadNameOf?:(account:string)=>string|null}} input This month's states, time, whether the gateway enforces the list (without enforcement the start times are not recorded, so they mark when stopping really began) and the name of the person's lead for the sentence the gateway shows.
 * @returns {{version:1,generated_at:number,month:string,blocked:Array<{account:string,quota_fen:number,used_fen:number,since:number}>,quotas?:Record<string,{quota_fen:number,used_fen:number,unpriced:number}>}} File content. Without enforcement `blocked` is empty and `quotas` is left out; with it, `quotas` lists everyone with a quota this month, stopped or not, so the gateway can tell a person how much is left (`unpriced` counts calls without a price, which `used_fen` leaves out). Entries with a malformed account are left out.
 */
export function stopListDocument(db,{states,now,enforced=true,leadNameOf=()=>null}){
 const month=monthKey(now);
 // The gateway rejects the whole list over one malformed account, so leave such entries out.
 const listed=states.filter(state=>listedAccount(state.account)),stopped=listed.filter(state=>state.step===100);
 // Forget earlier start times while not enforced, so turning enforcement on again starts counting from then.
 if(!enforced){db.prepare('DELETE FROM quota_stops WHERE month=?').run(month);return {version:1,generated_at:now,month,blocked:[]};}
 const keep=new Set(stopped.map(state=>state.account));
 for(const row of db.prepare('SELECT account FROM quota_stops WHERE month=?').all(month))if(!keep.has(row.account))db.prepare('DELETE FROM quota_stops WHERE month=? AND account=?').run(month,row.account);
 const blocked=stopped.map(state=>{
  db.prepare('INSERT OR IGNORE INTO quota_stops(month,account,since) VALUES(?,?,?)').run(month,state.account,now);
  const since=Number(db.prepare('SELECT since FROM quota_stops WHERE month=? AND account=?').get(month,state.account).since);
  // The gateway shows at most 200 characters without control characters; bidirectional marks could reorder the sentence.
  const lead=String(leadNameOf(state.account)??'').replace(/[\x00-\x1f\x7f؜‎‏‪-‮⁦-⁩]/g,'').slice(0,40)||null;
  // `reason` is shown to the person as it is by the gateway (r39 and later); `kind` and `lead_name` are for clients.
  return {account:state.account,quota_fen:state.quotaFen,used_fen:state.usedFen,since,reason:`这个月的额度用完了，${lead?'找组长 '+lead+' 加':'找主人或管理员加'}`,kind:'used_up',...lead?{lead_name:lead}:{}};
 }).sort((a,b)=>a.account<b.account?-1:1);
 const quotas={};
 for(const state of [...listed].sort((x,y)=>x.account<y.account?-1:1))quotas[state.account]={quota_fen:state.quotaFen,used_fen:state.usedFen,unpriced:state.unpriced};
 return {version:1,generated_at:now,month,blocked,quotas};
}

const yuanText=fen=>'¥'+(fen/100).toLocaleString('en-US',{minimumFractionDigits:fen%100?2:0,maximumFractionDigits:2});

/**
 * Queue reminders for quota steps reached this month: each step once per person per month, to the person, their leads
 * and the owner. Texts are fixed templates and carry no conversation content.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{states:ReturnType<typeof quotaStates>,nameOf:(id:string)=>string,leadsOf:(id:string)=>string[],owner:string,linkOf:(id:string)=>string,enforced:boolean,now:number}} input States, names, recipients, a link every recipient can open (the person's usage page) and whether the gateway enforces the stop list.
 * @returns {number} Reminders queued.
 */
export function queueQuotaNotices(db,{states,nameOf,leadsOf,owner,linkOf,enforced,now}){
 const insert=db.prepare('INSERT OR IGNORE INTO notices(at,kind,account,period,step,text,recipients,state) VALUES(?,?,?,?,?,?,?,?)');
 const period=monthKey(now);let queued=0;
 for(const state of states){
  if(!state.step)continue;
  const main=Object.entries(state.split).sort((a,b)=>b[1]-a[1])[0]?.[0];
  const kind={language:'语言模型',image:'生图',video:'生视频'}[main]??'模型';
  const used=(state.unpriced?'至少 ':'')+yuanText(state.usedFen);
  const link=linkOf(state.account);
  const text=state.step===100
   ?(enforced
    ?`${nameOf(state.account)} 本月额度 ${yuanText(state.quotaFen)} 已用完（已用 ${used}，主要花在${kind}）。网关已停用他的语言模型、生图和生视频，主人或管理员加额度后恢复。明细：${link}`
    :`${nameOf(state.account)} 本月额度 ${yuanText(state.quotaFen)} 已用完（已用 ${used}，主要花在${kind}）。现在只提醒，不会停用。明细：${link}`)
   :`${nameOf(state.account)} 本月额度 ${yuanText(state.quotaFen)} 已用到 ${state.step}%（已用 ${used}，主要花在${kind}）。明细：${link}`;
  const recipients=[...new Set([state.account,...leadsOf(state.account),owner])];
  for(const step of STEPS.filter(value=>value<=state.step))
   if(step===state.step)queued+=Number(insert.run(now,'quota',state.account,period,step,text,JSON.stringify(recipients),'pending').changes);
   else insert.run(now,'quota',state.account,period,step,'(跳过：同一轮已到更高一档)','[]','skipped');
 }
 return queued;
}

/**
 * Queue the owner reminder for a person whose spend without an approval card passed the daily line. Chat calls never
 * raise a card, so all language spend counts; image and video count when the gateway marks them as without a card.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{daily:Map<string,number>,limitFen?:number,nameOf:(id:string)=>string,owner:string,link:string,now:number}} input Today's no-card spend per person in fen.
 * @returns {number} Reminders queued.
 */
export function queueNoCardNotices(db,{daily,limitFen=NO_CARD_DAILY_FEN,nameOf,owner,link,now}){
 const insert=db.prepare('INSERT OR IGNORE INTO notices(at,kind,account,period,step,text,recipients,state) VALUES(?,?,?,?,?,?,?,?)');
 let queued=0;
 for(const [account,fen] of daily)if(fen>limitFen)
  queued+=Number(insert.run(now,'no-card',account,dayKey(now),0,`${nameOf(account)} 今天没弹审批卡的花费已到 ${yuanText(fen)}，超过 ${yuanText(limitFen)}。只提醒，不停用。明细：${link}`,JSON.stringify([owner]),'pending').changes);
 return queued;
}

/**
 * Newest reminders.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{limit?:number,accounts?:string[]|null}} [filter] Page size (≤100) and visible accounts (null for all).
 * @returns {Array<{id:number,at:number,kind:string,account:string|null,step:number,text:string,recipients:string[],state:string}>} Newest first.
 */
export function recentNotices(db,{limit=30,accounts=null}={}){
 const rows=db.prepare("SELECT * FROM notices WHERE state<>'skipped' ORDER BY at DESC,id DESC LIMIT ?").all(Math.min(Math.max(limit,1),100)*(accounts?5:1));
 return rows.filter(row=>!accounts||accounts.includes(row.account)).slice(0,limit).map(row=>({id:row.id,at:row.at,kind:row.kind,account:row.account,step:row.step,text:row.text,recipients:JSON.parse(row.recipients),state:row.state}));
}
