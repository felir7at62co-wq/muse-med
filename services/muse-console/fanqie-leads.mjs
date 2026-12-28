/** Review evidence is an append-only catalog event. It never creates books, pair confirmations, ranks or reserve tasks. */
import {createHash} from 'node:crypto';
import {manages} from './access.mjs';
import {pageHeldFor} from './exams.mjs';
import {adxDay} from './fanqie-date.mjs';
import {evidenceNote,fields,label,platformId,reject} from './fanqie-catalog-rules.mjs';
import {recordChange,transaction} from './state.mjs';

const types=['oldLive','history','benchmark','pair'];
const reasons=['low_readers','overadapted','unlisted','seasons','mixed'];
const common=['leadType','bookId','title','author','source','observedOn','reason','readers','words','revision'];
const byType={
 oldLive:['dramaId','dramaTitle','favorites','followCount'],
 history:['reasonCode'],
 benchmark:[],
 pair:['candidateId','candidateTitle','candidateAuthor','same','difference','hook'],
};
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const cnDay=at=>new Date(at+28_800_000).toISOString().slice(0,10);
const invalid=()=>reject('invalid_lead','请核对线索类型、书号、原始数据、来源及日期。');
const conflict=()=>reject('lead_changed','这条线索已有更新，请回读后按当前版本复核。',409);
const unavailable=()=>reject('book_not_found','没有找到当前可核的书目。',404);
// An observation from a different date is a distinct review event. Reading or closing it
// must not conceal another day's reason for the same book.
const identity=x=>x.leadType+'/'+x.bookId+'/'+(x.candidateId??x.reasonCode??'')+
 (x.leadType==='history'?'/'+(x.observedOn??'undated'):'');
const object=x=>x && typeof x==='object' && !Array.isArray(x) && [Object.prototype,null].includes(Object.getPrototypeOf(x));
const ordered=x=>Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]]));

function note(value,max=300) {
 const text=evidenceNote(value,max);
 // User-supplied notes are shared with the team. No local paths, credential-bearing links or markup.
 if(/(?:[\\<>]|\/(?:Users|home|var|etc|private|tmp)\/|~\/|(?:^|[\s（(])www\.|\b[\w.-]+@[\w.-]+\.[a-z]{2,}\b)/iu.test(text))invalid();
 return text;
}

function version(value){
 if(typeof value!=='string'||!/^[0-9a-f]{24}$/u.test(value))invalid();
 return value;
}

function positive(value,min){
 if(!Number.isSafeInteger(value)||value<min)invalid();
 return value;
}

function leadIdentity(value){
 if(!object(value)||!types.includes(value.leadType))invalid();
 const {leadType}=value,bookId=platformId(value.bookId);
 if(leadType==='pair'){
  const candidateId=platformId(value.candidateId);
  if(candidateId===bookId)invalid();
  return {leadType,bookId,candidateId};
 }
 if(leadType==='history'){
  if(!reasons.includes(value.reasonCode))invalid();
  return {leadType,bookId,reasonCode:value.reasonCode};
 }
 return {leadType,bookId};
}

function normalized(input,today) {
 const ids=leadIdentity(input);
 if(Object.hasOwn(input,'decision')){
  fields(input,[...Object.keys(ids),'decision','reviewNote','revision',...ids.leadType==='history'?['observedOn']:[]]);
  if(ids.leadType==='history'){
   const {observedOn=null}=input;
   if(observedOn!==null&&(!adxDay(observedOn)||observedOn>today))invalid();
   ids.observedOn=observedOn;
  }
  if(!['close','reopen'].includes(input.decision))invalid();
  return {...ids,decision:input.decision,reviewNote:note(input.reviewNote),revision:version(input.revision)};
 }
 fields(input,[...common,...byType[ids.leadType]]);
 const {observedOn=null}=input;
 if(observedOn!==null&&(!adxDay(observedOn)||observedOn>today))invalid();
 const row={...ids,title:note(input.title,200),source:note(input.source,200),observedOn};
 if(Object.hasOwn(input,'revision'))row.revision=version(input.revision);
 for(const key of ['author','reason','candidateAuthor','same','difference','hook']){
  if(input[key]!=null)row[key]=note(input[key],key==='reason'||key==='hook'?500:300);
 }
 for(const key of ['readers','words']){
  if(input[key]!=null)row[key]=positive(input[key],key==='readers'?0:1);
 }
 if(ids.leadType==='pair'){
  row.candidateTitle=note(input.candidateTitle,200);
 }else if(ids.leadType==='oldLive'){
  row.dramaId=platformId(input.dramaId);
  if(row.dramaId===ids.bookId)invalid();
  row.dramaTitle=note(input.dramaTitle,200);
  for(const key of ['favorites','followCount'])row[key]=input[key]==null?null:positive(input[key],0);
  // A follow count lets an editor investigate a lead. Only the exact favorite count can support the actual filter.
  if((row.favorites??row.followCount??0)<1_000_000)invalid();
 }else if(ids.leadType==='history'&&!row.reason)invalid();
 return row;
}

// Both IDs, the original observation and the currently registered titles have to be readable.
function visibility(ctx){
 const held=ctx.hasExam?pageHeldFor(ctx):null;
 const current=ctx.state.prepare('SELECT data FROM fanqie_books WHERE book_id=?');
 const visible=book=>{
  if(ctx.fanqieVisible(book)!==true)return false;
  const entry=current.get(book.bookId);
  return !entry || ctx.fanqieVisible(JSON.parse(entry.data))===true;
 };
 return row=>visible({bookId:row.bookId,title:row.title}) &&
  (!row.candidateId||visible({bookId:row.candidateId,title:row.candidateTitle})) &&
  (!row.dramaId||visible({bookId:row.bookId,dramaId:row.dramaId,title:row.dramaTitle})) &&
  !held?.({scripts:[],shells:[],title:row.title,body:JSON.stringify(row)});
}

const entryOrder=Symbol('review receipt order');
function latest(db,end,onlyPairs=false){
 const map=new Map();
 const query="SELECT seq,result FROM fanqie_catalog_log WHERE op='lead' AND at<=? "+
   (onlyPairs?"AND subject IN ('pair','mixed') ":"")+"ORDER BY seq";
 for(const {seq,result} of db.prepare(query).iterate(end)){
  for(const item of JSON.parse(result).changes){
   if(!onlyPairs||item.leadType==='pair')map.set(identity(item),Object.defineProperty(item,entryOrder,{value:seq}));
  }
 }
 return map;
}

function pairDecisions(db,end) {
 const decided=new Map();
 for(const row of db.prepare("SELECT seq,result FROM fanqie_catalog_log WHERE op='pair' AND at<=? ORDER BY seq").iterate(end)){
  const {originalId,candidateId,status}=JSON.parse(row.result);
  const key=originalId+'/'+candidateId;
  const terminal=['confirmed','rejected'].includes(status)?{status,at:row.seq}:decided.get(key)?.terminal;
  decided.set(key,{status,terminal});
 }
 return decided;
}

function activePair(row,decisions){
 return !['confirmed','rejected'].includes(decisions.get(row.bookId+'/'+row.candidateId)?.status);
}

/**
 * Project the visible current lead per book (or directed comparison or historical reason) as of acceptance time.
 * @param {object} ctx Rechecked member context with current exam filters.
 * @param {number} end Inclusive server acceptance time, at most now.
 * @param {boolean} [onlyPairs] When true skip logs without comparison suggestions.
 * @returns {object[]} Filtered current observations with no actor or internal request identifiers.
 */
export function savedLeads(ctx,end,onlyPairs=false){
 const cutoff=Math.min(ctx.now,end);
 const rows=latest(ctx.state,cutoff,onlyPairs);
 if(!rows.size)return [];
 const visible=visibility(ctx);
 const decisions=pairDecisions(ctx.state,cutoff);
 return [...rows.values()].filter(visible).map(item=>{
  const decision=item.leadType==='pair'?decisions.get(item.bookId+'/'+item.candidateId)?.terminal:undefined;
  if(decision&&decision.at>=item[entryOrder])return {...item,reviewState:'closed',decisionStatus:decision.status};
  return item;
 });
}

/**
 * Attach pending comparisons to the already visible original, respecting explicit closures.
 * @param {object} ctx Authenticated selection read.
 * @param {number} end Inclusive ranking cut-off.
 * @returns {object[]} Active or closed pair events for the original's left column.
 */
export function pairLeads(ctx,end) {
 return savedLeads(ctx,end,true);
}

function change(input,previous,now){
 const {revision,decision,reviewNote,...facts}=input;
 if(decision){
  if(!previous||previous.revision!==revision)conflict();
  const next=decision==='close'?'closed':'pending';
  if(previous.reviewState===next)return null;
  return {...previous,reviewState:next,reviewNote,recordedAt:now,
   revision:digest([revision,decision,reviewNote,now]).slice(0,24)};
 }
 const snapshot=digest(ordered(facts)).slice(0,24);
 if(previous){
  if(previous.snapshot===snapshot)return null;
  // Backfills must not silently override a decision, new information or a prior source.
  if(previous.revision!==revision || previous.reviewState==='closed' ||
     (previous.observedOn && (!facts.observedOn || facts.observedOn<previous.observedOn)))conflict();
 }else if(revision!==undefined)conflict();
 return {...facts,reviewState:'pending',recordedAt:now,snapshot,
  revision:digest([revision??null,snapshot,now]).slice(0,24)};
}

// A retry with the same parameters returns the same receipt, but never replays now-hidden information.
function publicReceipt(receipt){
 const {changes, ...result}=receipt;
 return result;
}

/**
 * Record one small atomic batch of lead observations or versioned reviews. No selection batch is opened.
 * @param {object} ctx Live console role and visibility filters resolved by callFanqie.
 * @param {{requestId:string,leads:object[]}} args One to fifty records with a stable retry id.
 * @returns {object} Counts of saved, unchanged and already decided observations.
 */
export function publishLeads(ctx,args){
 if(!manages(ctx.scope)||ctx.config.fanqieIP!=='on'||ctx.readsScripts!==true||
  !ctx.me?.id||ctx.scope.id!==ctx.me.id||ctx.viewer?.account?.id!==ctx.me.id||
  ctx.viewer.state!=='signed-in'||ctx.me.disabled||ctx.viewer.account.disabled||ctx.names?.isDisabled?.(ctx.me.id)){
  reject('forbidden','请核实当前的书单维护权限。',403);
 }
 fields(args,['requestId','leads']);
 const requestId=label(args.requestId);
 if(!Array.isArray(args.leads)||!args.leads.length||args.leads.length>50)invalid();
 const records=args.leads.map(row=>normalized(row,cnDay(ctx.now)));
 const ids=records.map(identity);
 if(new Set(ids).size!==ids.length)reject('duplicate_lead','一批内不可重复提交同一个线索。');
 const db=ctx.state,actor=ctx.me.id;
 const input={leads:records.map(ordered)}, stamp=digest(input);
 return transaction(db,()=>{
  const visible=visibility(ctx);
  const current=latest(db,ctx.now);
  for(const row of records){
   const before=current.get(identity(row));
   if(before&&!visible(before))unavailable();
   if(row.decision?!before:!visible(row))unavailable();
   if(row.decision&&!visible({...before,reviewNote:row.reviewNote}))unavailable();
  }
  const logged=db.prepare('SELECT op,digest,result FROM fanqie_catalog_log WHERE actor=? AND request_id=?').get(actor,requestId);
  if(logged){
   if(logged.op!=='lead'||logged.digest!==stamp)reject('catalog_request_conflict','请求编号已使用。',409);
   const receipt=JSON.parse(logged.result);
   if(!receipt.changes.every(visible))unavailable();
   return publicReceipt(receipt);
  }
  const decisions=pairDecisions(db,ctx.now);
  const changes=[];
  let decided=0;
  for(const row of records){
   const before=current.get(identity(row));
   if(row.leadType==='pair'&&!activePair(row,decisions)){
    if(row.decision)conflict();
    decided++;
    continue;
   }
   const next=change(row,before,ctx.now);
   if(next)changes.push(next);
  }
  const typesSeen=new Set(records.map(row=>row.leadType));
  const subject=typesSeen.size===1?records[0].leadType:'mixed';
  const receipt={received:records.length,saved:changes.length,decided,unchanged:records.length-changes.length-decided,
   added:false,ranked:false,eligible:false,reviewOnly:true,changes};
  db.prepare("INSERT INTO fanqie_catalog_log(actor,request_id,op,subject,at,input,digest,result) VALUES (?,?,'lead',?,?,?,?,?)")
   .run(actor,requestId,subject,ctx.now,JSON.stringify(input),stamp,JSON.stringify(receipt));
  if(changes.length&&db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='changes'").get()){
   recordChange(db,{actor,at:ctx.now,kind:'fanqie_catalog',subject,after:{op:'lead',saved:changes.length}});
  }
  return publicReceipt(receipt);
 });
}

/**
 * Import a single comparison through the existing publication tool without relaxing confirmation.
 * @param {object} ctx Authorized selection-maintenance context.
 * @param {object} args Pair identities and a brief source; no confirmed evidence.
 * @returns {object} Non-admitting receipt with the direction of comparison.
 */
export function suggestPair(ctx,args){
 fields(args,['requestId','originalId','candidateId','status','originalTitle','candidateTitle','source','observedOn',
  'same','difference','hook','reason','revision']);
 const {requestId,originalId,originalTitle,status,...other}=args;
 if(status!=='lead')invalid();
 const titleFor=id=>{
  const current=ctx.state.prepare("SELECT json_extract(data,'$.title') AS title FROM fanqie_books WHERE book_id=?").get(platformId(id));
  return current?.title??ctx.fanqieArchivedBook?.(id)?.title??ctx.fanqiePendingBook?.(id)?.title;
 };
 const row={...other,leadType:'pair',bookId:originalId,title:originalTitle??titleFor(originalId),
  candidateTitle:other.candidateTitle??titleFor(other.candidateId)};
 return {...publishLeads(ctx,{requestId,leads:[row]}),originalId,candidateId:other.candidateId,status};
}
