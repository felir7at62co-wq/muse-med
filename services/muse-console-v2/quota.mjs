/**
 * Monthly quotas for paid generation (images, upscale and erase, video), in two levels (owner 11-27): the owner and the
 * full administrators give each group a monthly amount (`group_quotas`, by lead), and the lead shares it out among the
 * group's people, themself included (`quotas` with `group_lead`); what a lead shares out cannot pass the group's amount.
 * The owner and administrators also give quotas to people outside groups. Chat is not charged and has no limit (owner
 * 11-28); its use is shown in tokens on the usage pages.
 *
 * When a person's quota is used up, or nobody gave them one, the gateway stops their image, upscale, erase and video
 * submits while the console enforces quotas (`MUSE_CONSOLE_QUOTA_ENFORCED`); before a quota runs out, reminders go to
 * the person, their lead and the owner. The owner has no limit. The console computes usage every minute and writes the
 * stop list the gateway reads (`stopListDocument`); the gateway refuses with 402 `quota_exhausted`. Amounts are fen
 * (integers). Department defaults set before the two levels still count for the people of those departments.
 */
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
   text TEXT NOT NULL,recipients TEXT NOT NULL,state TEXT NOT NULL,sent_at INTEGER,UNIQUE(kind,account,period,step));
  CREATE TABLE IF NOT EXISTS group_quotas(lead TEXT PRIMARY KEY,monthly_fen INTEGER NOT NULL,set_by TEXT NOT NULL,set_at INTEGER NOT NULL);`);
 // The group whose amount a person's quota comes out of; null for quotas the owner or an administrator gave directly.
 if(!db.prepare('SELECT name FROM pragma_table_info(?)').all('quotas').some(row=>row.name==='group_lead'))db.exec('ALTER TABLE quotas ADD COLUMN group_lead TEXT');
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
 * @param {{account:string,fen:number|null,actor:string,now:number,group?:string|null}} change Null clears it; `group` is the lead whose group's amount it comes out of (null when the owner or an administrator gives it directly).
 * @returns {boolean} False when nothing changed.
 */
export function setQuota(db,{account,fen,actor,now,group=null}){
 if(!ACCOUNT.test(account))throw Object.assign(Error('invalid_account'),{status:400});
 if(group!==null&&!ACCOUNT.test(group))throw Object.assign(Error('invalid_group'),{status:400});
 checkFen(fen);
 const current=db.prepare('SELECT monthly_fen,group_lead FROM quotas WHERE account=?').get(account);
 const before=current?.monthly_fen??null;
 if(before===fen&&(fen===null||(current?.group_lead??null)===group))return false;
 if(fen===null)db.prepare('DELETE FROM quotas WHERE account=?').run(account);
 else db.prepare('INSERT INTO quotas(account,monthly_fen,set_by,set_at,group_lead) VALUES(?,?,?,?,?) ON CONFLICT(account) DO UPDATE SET monthly_fen=excluded.monthly_fen,set_by=excluded.set_by,set_at=excluded.set_at,group_lead=excluded.group_lead').run(account,fen,actor,now,group);
 recordChange(db,{at:now,actor,kind:'quota',subject:account,before:before===null?null:{fen:before},after:fen===null?null:{fen,...group?{group}:{}}});
 return true;
}

/**
 * Set, change or clear the monthly amount of a group (by its lead) and record the change.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{lead:string,fen:number|null,actor:string,now:number}} change Null clears it.
 * @returns {boolean} False when nothing changed.
 */
export function setGroupQuota(db,{lead,fen,actor,now}){
 if(!ACCOUNT.test(lead))throw Object.assign(Error('invalid_group'),{status:400});
 checkFen(fen);
 const before=db.prepare('SELECT monthly_fen FROM group_quotas WHERE lead=?').get(lead)?.monthly_fen??null;
 if(before===fen)return false;
 if(fen===null)db.prepare('DELETE FROM group_quotas WHERE lead=?').run(lead);
 else db.prepare('INSERT INTO group_quotas(lead,monthly_fen,set_by,set_at) VALUES(?,?,?,?) ON CONFLICT(lead) DO UPDATE SET monthly_fen=excluded.monthly_fen,set_by=excluded.set_by,set_at=excluded.set_at').run(lead,fen,actor,now);
 recordChange(db,{at:now,actor,kind:'quota-group',subject:lead,before:before===null?null:{fen:before},after:fen===null?null:{fen}});
 return true;
}

/** The actor recorded for changes the console makes by itself. */
export const SYSTEM_ACTOR='system';

/**
 * Clear the quotas a lead gave to people who are no longer in that lead's group (owner 11-29: 换组 clears the quota
 * and its amount goes back to the old group; the new lead gives a new one). A person the organization copy does not
 * list is left alone, so a copy that has not loaded yet clears nothing.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{groups:Map<string,Set<string>>,listed:Set<string>,now:number}} input Everyone in each group, by the account the group is named by (a group without a lead included), the accounts the organization copy lists, and the time.
 * @returns {Array<{account:string,group:string,fen:number}>} The shares cleared.
 */
export function clearMovedQuotas(db,{groups,listed,now}){
 const cleared=[];
 for(const row of db.prepare('SELECT account,monthly_fen,group_lead FROM quotas WHERE group_lead IS NOT NULL').all()){
  if(!listed.has(row.account)||groups.get(row.group_lead)?.has(row.account))continue;
  db.prepare('DELETE FROM quotas WHERE account=? AND group_lead=?').run(row.account,row.group_lead);
  recordChange(db,{at:now,actor:SYSTEM_ACTOR,kind:'quota',subject:row.account,before:{fen:Number(row.monthly_fen),group:row.group_lead},after:null});
  cleared.push({account:row.account,group:row.group_lead,fen:Number(row.monthly_fen)});
 }
 return cleared;
}

/**
 * Give back a share a group change cleared, when that change is undone (owner 11-30): out of the group's monthly amount,
 * as much as is still free in it. Recorded as the console's own change, with what could not be given back. A person who
 * has a quota again by then keeps it and gets nothing back.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{account:string,group:string,fen:number,now:number}} input The person, the group the share came from, the share and the time.
 * @returns {{account:string,group:string,fen:number,missing:number}} What was given back (`fen`) and what was not (`missing`).
 */
export function restoreShare(db,{account,group,fen,now}){
 const pool=groupQuotas(db).get(group),free=Math.max(0,(pool?.fen??0)-(pool?.given??0));
 const has=!!db.prepare('SELECT 1 FROM quotas WHERE account=?').get(account);
 const given=has?0:Math.min(fen,free),missing=fen-given;
 if(given>0)db.prepare('INSERT INTO quotas(account,monthly_fen,set_by,set_at,group_lead) VALUES(?,?,?,?,?)').run(account,given,SYSTEM_ACTOR,now,group);
 recordChange(db,{at:now,actor:SYSTEM_ACTOR,kind:'quota',subject:account,before:null,after:{fen:given,group,restored:fen,missing}});
 return {account,group,fen:given,missing};
}

/**
 * Each group's monthly amount and what its lead has shared out of it.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {Map<string,{fen:number|null,given:number}>} By lead; `fen` null when no amount is set.
 */
export function groupQuotas(db){
 const result=new Map(db.prepare('SELECT lead,monthly_fen FROM group_quotas').all().map(row=>[row.lead,{fen:Number(row.monthly_fen),given:0}]));
 for(const row of db.prepare('SELECT group_lead,sum(monthly_fen) given FROM quotas WHERE group_lead IS NOT NULL GROUP BY group_lead').all()){
  const entry=result.get(row.group_lead)??{fen:null,given:0};entry.given=Number(row.given);result.set(row.group_lead,entry);
 }
 return result;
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
 * @returns {Map<string,{fen:number,source:string,group?:string|null,setBy?:string}>} Accounts that have a quota; a person's own quota says which group it came from and who gave it.
 */
export function quotasOf(db,members){
 const own=db.prepare('SELECT account,monthly_fen,group_lead,set_by FROM quotas').all();
 const defaults=new Map(db.prepare('SELECT department,monthly_fen FROM quota_defaults').all().map(row=>[row.department,Number(row.monthly_fen)]));
 const result=new Map();
 for(const row of own)result.set(row.account,{fen:Number(row.monthly_fen),source:'person',group:row.group_lead??null,setBy:row.set_by});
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
 * Paid generation spend per person in a range, in fen, from the copy of the gateway's generation records (image jobs as
 * image; video, upscale and erase as video). Chat is not counted.
 * @param {{media?:(range:{from:number,to:number})=>Map<string,{imageFen:number,videoFen:number,unpriced:number}>,range:{from:number,to:number}}} input Generation source and range.
 * @returns {Map<string,{imageFen:number,videoFen:number,totalFen:number,unpriced:number}>} Per account.
 */
export function spendOf({media,range}){
 const result=new Map();
 if(media)for(const [account,item] of media(range))result.set(account,{imageFen:item.imageFen,videoFen:item.videoFen,totalFen:item.imageFen+item.videoFen,unpriced:item.unpriced});
 return result;
}

/**
 * Compare this month's spend with each quota.
 * @param {{quotas:Map<string,{fen:number,source:string}>,spend:Map<string,object>}} input Quotas and month spend.
 * @returns {Array<{account:string,quotaFen:number,source:string,usedFen:number,step:number,unpriced:number,split:object}>} People with a quota; `step` is the highest reached step (0, 80, 95 or 100).
 */
export function quotaStates({quotas,spend}){
 return [...quotas].map(([account,quota])=>{
  const used=spend.get(account)??{imageFen:0,videoFen:0,totalFen:0,unpriced:0};
  const ratio=quota.fen===0?(used.totalFen>0?1:0):used.totalFen/quota.fen;
  const step=[...STEPS].reverse().find(value=>ratio*100>=value)??0;
  return {account,quotaFen:quota.fen,source:quota.source,usedFen:used.totalFen,step,unpriced:used.unpriced,split:{image:used.imageFen,video:used.videoFen}};
 });
}

/**
 * The stop list the gateway reads: people whose quota is used up this month. Remembers when each was first stopped.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{states:ReturnType<typeof quotaStates>,unallocated?:string[],now:number,enforced?:boolean,leadNameOf?:(account:string)=>string|null}} input This month's states, the people nobody gave a quota (listed as `unallocated` while enforced), time, whether the gateway enforces the list (without enforcement the start times are not recorded, so they mark when stopping really began) and the name of the person's lead for the sentence the gateway shows.
 * @returns {{version:1,generated_at:number,month:string,blocked:Array<{account:string,quota_fen:number,used_fen:number,since:number}>,quotas?:Record<string,{quota_fen:number,used_fen:number,unpriced:number}>}} File content. Without enforcement `blocked` is empty and `quotas` is left out; with it, `quotas` lists everyone with a quota this month, stopped or not, so the gateway can tell a person how much is left (`unpriced` counts calls without a price, which `used_fen` leaves out). Entries with a malformed account are left out.
 */
export function stopListDocument(db,{states,unallocated=[],now,enforced=true,leadNameOf=()=>null}){
 const month=monthKey(now);
 // The gateway rejects the whole list over one malformed account, so leave such entries out.
 const listed=states.filter(state=>listedAccount(state.account)),stopped=listed.filter(state=>state.step===100);
 const unset=unallocated.filter(listedAccount);
 // Forget earlier start times while not enforced, so turning enforcement on again starts counting from then.
 if(!enforced){db.prepare('DELETE FROM quota_stops WHERE month=?').run(month);return {version:1,generated_at:now,month,blocked:[]};}
 const keep=new Set([...stopped.map(state=>state.account),...unset]);
 for(const row of db.prepare('SELECT account FROM quota_stops WHERE month=?').all(month))if(!keep.has(row.account))db.prepare('DELETE FROM quota_stops WHERE month=? AND account=?').run(month,row.account);
 const sinceOf=account=>{db.prepare('INSERT OR IGNORE INTO quota_stops(month,account,since) VALUES(?,?,?)').run(month,account,now);return Number(db.prepare('SELECT since FROM quota_stops WHERE month=? AND account=?').get(month,account).since);};
 // The gateway shows at most 200 characters without control characters; bidirectional marks could reorder the sentence.
 const leadOf=account=>String(leadNameOf(account)??'').replace(/[\x00-\x1f\x7f؜‎‏‪-‮⁦-⁩]/g,'').slice(0,40)||null;
 // `reason` is shown to the person as it is by the gateway (r39 and later); `kind` and `lead_name` are for clients.
 const blocked=[...stopped.map(state=>{
  const lead=leadOf(state.account);
  return {account:state.account,quota_fen:state.quotaFen,used_fen:state.usedFen,since:sinceOf(state.account),reason:`这个月的生成额度用完了，生图、生视频先停，聊天照常；${lead?'找组长 '+lead+' 加':'找主人或管理员加'}`,kind:'used_up',...lead?{lead_name:lead}:{}};
 }),...unset.map(account=>{
  const lead=leadOf(account);
  return {account,since:sinceOf(account),reason:`你还没有生成额度，生图、生视频先停，聊天照常；${lead?'找组长 '+lead+' 分':'找主人或管理员分'}`,kind:'unallocated',...lead?{lead_name:lead}:{}};
 })].sort((a,b)=>a.account<b.account?-1:1);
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
  const kind={image:'生图',video:'生视频'}[main]??'生成';
  const used=(state.unpriced?'至少 ':'')+yuanText(state.usedFen);
  const link=linkOf(state.account);
  const text=state.step===100
   ?(enforced
    ?`${nameOf(state.account)} 本月生成额度 ${yuanText(state.quotaFen)} 已用完（已用 ${used}，主要花在${kind}）。网关已停用生图和生视频，聊天照常；主人或管理员加额度后恢复。明细：${link}`
    :`${nameOf(state.account)} 本月生成额度 ${yuanText(state.quotaFen)} 已用完（已用 ${used}，主要花在${kind}）。现在只提醒，不会停用。明细：${link}`)
   :`${nameOf(state.account)} 本月生成额度 ${yuanText(state.quotaFen)} 已用到 ${state.step}%（已用 ${used}，主要花在${kind}）。明细：${link}`;
  const recipients=[...new Set([state.account,...leadsOf(state.account),owner])];
  for(const step of STEPS.filter(value=>value<=state.step))
   if(step===state.step)queued+=Number(insert.run(now,'quota',state.account,period,step,text,JSON.stringify(recipients),'pending').changes);
   else insert.run(now,'quota',state.account,period,step,'(跳过：同一轮已到更高一档)','[]','skipped');
 }
 return queued;
}

/**
 * Queue the owner reminder for a person whose paid generation without an approval card passed the daily line (image
 * and video jobs the gateway marks as without a card; chat is not charged and never counts).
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
