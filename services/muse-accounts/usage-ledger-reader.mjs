/** Usage record reads on one separate thread: totals over many small files neither occupy the gateway's event loop nor its shared file workers. */
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {mkdirSync,readFileSync,readdirSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {validId} from './store.mjs';

/** Request directory names. */
export const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** UTC day directory names. */
export const DAY=/^\d{4}-\d{2}-\d{2}$/;
/** Directory under the usage root that holds the saved totals of settled account days; its name is not a UTC day, so record listings skip it. */
export const SUMMARIES='day-summaries';
/** File under SUMMARIES/<day> that marks a day packed by usage-archive.mjs; the leading dot keeps it apart from account totals. */
export const ARCHIVED='.archived.json';
// Finished records kept in memory: about 110 bytes each in the reading thread's 256 MB heap.
const ROLE='muse-usage-reader',IDLE_MS=900000,CACHED_RECORDS=400000;
// Share of time spent reading, files per second, reading time allowed before pacing starts, and the longest wait for one record while ledger writes are pending.
const PACING={readShare:0.25,filesPerSecond:4000,burstMs:2000,writeWaitMs:100};
const STATES={completed:'completedRequests',failed:'failedRequests',pending:'pendingRequests',unknown:'unknownRequests'};
const REPORTS={reported:'reportedUsageRequests',partial:'partialUsageRequests'};
const TOKENS={inputTokens:['input_tokens','prompt_tokens'],outputTokens:['output_tokens','completion_tokens'],totalTokens:['total_tokens']};
/** Accept a provider counter. */
export const count=value=>Number.isSafeInteger(value)&&value>=0;
/** Serialize a record key for ordering and comparison. */
export const canonical=value=>JSON.stringify(value);
/** Name the fields that order records. */
export const key=record=>[record.startedAt,record.accountId,record.requestId];

/** Create totals; a token total stays null until a value is reported, and NaN once it leaves the safe integer range. */
export const emptySummary=()=>({requests:0,completedRequests:0,failedRequests:0,pendingRequests:0,unknownRequests:0,reportedUsageRequests:0,partialUsageRequests:0,unreportedUsageRequests:0,inputTokens:null,outputTokens:null,totalTokens:null});
function addTokens(summary,name,value){if(value===null||value===undefined)return;const next=(summary[name]??0)+value;summary[name]=Number.isSafeInteger(next)?next:NaN;}
function addRecord(summary,item){
 summary.requests++;
 if(Object.hasOwn(STATES,item.state))summary[STATES[item.state]]++;
 if(Object.hasOwn(REPORTS,item.usageStatus))summary[REPORTS[item.usageStatus]]++;
 if(item.usage===null)summary.unreportedUsageRequests++;
 for(const [name,fields]of Object.entries(TOKENS))addTokens(summary,name,fields.map(field=>item.usage?.[field]).find(count));
}
/** Add one part's totals to another, keeping unreported and overflowed tokens distinct. */
export function addSummary(summary,part){for(const [name,value]of Object.entries(part))if(Object.hasOwn(TOKENS,name))addTokens(summary,name,value);else summary[name]+=value;}
/** Return totals for a reply, where an overflowed token total is unreported rather than rounded. */
export const publicSummary=summary=>Object.fromEntries(Object.entries(summary).map(([name,value])=>[name,Number.isNaN(value)?null:value]));
const SUMMARY_FIELDS=Object.keys(emptySummary());
// JSON has no NaN, so a saved token total that left the safe integer range is written as "overflow".
const encodeSummary=summary=>Object.fromEntries(Object.entries(summary).map(([name,value])=>[name,Number.isNaN(value)?'overflow':value]));
function decodeSummary(value){
 if(value===null||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==SUMMARY_FIELDS.length)return null;
 const summary={};
 for(const name of SUMMARY_FIELDS){
  const field=value[name];
  if(Object.hasOwn(TOKENS,name)&&(field===null||field==='overflow'))summary[name]=field===null?null:NaN;else if(count(field))summary[name]=field;else return null;
 }
 return summary;
}

/** Keep only the newest records after a cursor, plus one that proves a following page exists.
 * @param {number} limit Records on the page.
 * @param {Array|null} cursor Key of the last record on the previous page.
 * @returns {object} Day and record admission, insertion, kept records and the finished page.
 */
export function newestPage(limit,cursor){
 const kept=[],before=cursor===null?null:canonical(cursor),cursorDay=cursor===null?'':cursor[0].slice(0,10);
 const position=name=>{let low=0,high=kept.length;while(low<high){const middle=low+high>>1;if(kept[middle].name.localeCompare(name)>0)low=middle+1;else high=middle;}return low;};
 return {
  /** Report whether a day can still contribute, given that newer days were inserted first. */
  wants:day=>!(DAY.test(cursorDay)&&day>cursorDay)&&!(kept.length>limit&&kept[limit].day>day),
  accepts(record){const name=canonical(key(record));return (before===null||name.localeCompare(before)<0)&&position(name)<=limit;},
  insert(day,item){const name=canonical(key(item));kept.splice(position(name),0,{name,day,item});if(kept.length>limit+1)kept.pop();},
  items:()=>kept.map(entry=>entry.item),
  result(){const items=kept.slice(0,limit).map(entry=>entry.item);return {items,nextCursor:kept.length>limit?Buffer.from(canonical(key(items.at(-1)))).toString('base64url'):null};},
 };
}

const corrupt=()=>Object.assign(Error('usage_corrupt'),{code:'usage_corrupt'});
const readJson=file=>{let text;try{text=readFileSync(file,'utf8');}catch(error){if(error.code==='ENOENT')return null;throw error;}return JSON.parse(text);};
const present=operation=>{try{return operation();}catch(error){if(error.code==='ENOENT')return null;throw error;}};

/** Keep reading to a share of wall time, so a slow disk is read more slowly, and to a number of files per second.
 * @param {object} options Limits, pending ledger writes, clock and sleep.
 * @returns {object} Wait before a record, and account for files read and the time they took.
 */
export function createPacer({readShare,filesPerSecond,burstMs,writeWaitMs,writes,clock=()=>performance.now(),sleep}){
 const minimumMs=readShare*1000/filesPerSecond;let balance=burstMs,at=clock();
 return {
  /** Wait while ledger writes are pending, for a bounded time. */
  yield(){
   const until=clock()+writeWaitMs;
   for(let pending=Atomics.load(writes,0);pending>0;pending=Atomics.load(writes,0)){const left=until-clock();if(left<=0)return;sleep(left,writes,pending);}
  },
  charge(files,spentMs){
   const now=clock();balance=Math.min(burstMs,balance+(now-at)*readShare)-Math.max(spentMs,files*minimumMs);at=now;
   // Short sleeps are inaccurate; a few milliseconds of reading are collected first.
   if(balance<-5)sleep(-balance/readShare);
  },
 };
}

/** Identify the record set of an account day: adding or removing a record directory changes the link count and modification time.
 * @param {import('node:fs').Stats} info The account-day directory's status.
 * @returns {string} The stamp that saved totals carry.
 */
export const stampOf=info=>[info.ino,info.mtimeMs,info.nlink].join(':');
const summaryFile=(root,day,accountId)=>join(root,SUMMARIES,day,accountId+'.json');
/** Read the saved totals of an account day; none when the file is missing, torn by a crash, or saved for another record set. */
function savedSummary(root,day,accountId,stamp,pacer,problems){
 const at=performance.now();let value=null;
 try{value=JSON.parse(readFileSync(summaryFile(root,day,accountId),'utf8'));}
 catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))problems.failed=true;}
 pacer.charge(1,performance.now()-at);
 return value?.version===1&&value.stamp===stamp?decodeSummary(value.summary):null;
}
/** Save the totals of an account day whose records no longer change, replacing any earlier file at once.
 * @returns {boolean} Whether the file was written; the day is then read from its records until a later save succeeds.
 */
function saveSummary(root,day,accountId,stamp,summary){
 const file=summaryFile(root,day,accountId),temp=file+'.'+randomUUID()+'.tmp';let created=false;
 try{
  mkdirSync(join(root,SUMMARIES,day),{recursive:true,mode:0o700});
  writeFileSync(temp,JSON.stringify({version:1,stamp,summary:encodeSummary(summary)})+'\n',{flag:'wx',mode:0o600});created=true;renameSync(temp,file);return true;
 }catch(error){
  void error;
  // Readers open only <account>.json, so a temporary file left behind changes no totals.
  if(created)try{rmSync(temp,{force:true});}catch(cleanupError){void cleanupError;}
  return false;
 }
}

/** Read the marker of a day that usage-archive.mjs packed.
 * @param {string} root Usage root.
 * @param {string} day UTC day.
 * @returns {{version:1, day:string, file:string, sha256:string, bytes:number, records:number, accounts:Record<string,{stamp:string, records:number}>}|null}
 * The marker, or null when the day is not archived.
 * @throws {Error} `usage_corrupt` when the marker is not one usage-archive.mjs writes.
 */
export function archivedDay(root,day){
 const value=readJson(join(root,SUMMARIES,day,ARCHIVED));if(value===null)return null;
 const entries=value&&typeof value.accounts==='object'&&value.accounts!==null?Object.entries(value.accounts):null;
 if(value.version!==1||value.day!==day||entries===null||!entries.every(([id,entry])=>validId(id)&&typeof entry?.stamp==='string'&&Number.isSafeInteger(entry.records)&&entry.records>=0))throw corrupt();
 return value;
}

// Archive markers live in SUMMARIES; when it is missing or not a directory no day is archived, and saved totals are reported failed elsewhere.
function summaryDays(root){try{return readdirSync(join(root,SUMMARIES),{withFileTypes:true});}catch(error){if(error.code==='ENOENT'||error.code==='ENOTDIR')return [];throw error;}}

/** List the account days of a range, newest day first, without opening a record; days before `before` carry their saved totals when the record set is unchanged.
 * An archived day (no record directory, a marker under SUMMARIES) lists the accounts its marker names with the totals saved before packing, marked
 * `archived`; a missing or mismatched total fails the listing as `usage_corrupt`.
 */
function listAccountDays({root,from,to,accountId,before},pacer){
 const rows=[],problems={failed:false},inRange=name=>DAY.test(name)&&name>=from&&name<=to;
 const live=new Set(readdirSync(root,{withFileTypes:true}).filter(entry=>entry.isDirectory()&&inRange(entry.name)).map(entry=>entry.name));
 const archived=summaryDays(root).filter(entry=>entry.isDirectory()&&inRange(entry.name)&&!live.has(entry.name)).map(entry=>entry.name);
 for(const day of [...live,...archived].sort().reverse()){
  if(!live.has(day)){
   const marker=archivedDay(root,day);if(marker===null)continue;
   for(const [id,{stamp,records}]of Object.entries(marker.accounts)){
    if(accountId&&id!==accountId)continue;
    // The records are gone, so totals that cannot be read would otherwise count as zero.
    const saved=savedSummary(root,day,id,stamp,pacer,problems);if(saved===null)throw corrupt();
    rows.push({day,accountId:id,stamp,records,saved,archived:true});
   }
   continue;
  }
  const accounts=accountId?[accountId]:readdirSync(join(root,day),{withFileTypes:true}).filter(row=>row.isDirectory()&&validId(row.name)).map(row=>row.name);
  for(const id of accounts){
   const at=performance.now(),info=present(()=>statSync(join(root,day,id)));pacer.charge(1,performance.now()-at);if(info===null)continue;
   const stamp=stampOf(info);
   // A directory's link count is its subdirectories plus two; a filesystem that does not count them reports fewer.
   rows.push({day,accountId:id,stamp,records:info.nlink>=2?info.nlink-2:null,saved:day<before?savedSummary(root,day,id,stamp,pacer,problems):null});
  }
 }
 return {rows,summaryFailed:problems.failed};
}

// Finished records of recently read account days, least recently read first: request ID to start time, and totals over those records.
// A record with a result never changes, so a later read opens only new and unfinished records and page candidates.
const finished=new Map();let finishedRecords=0;
function forget(name){const entry=finished.get(name);if(entry!==undefined){finished.delete(name);finishedRecords-=entry.ids.size;}}
function trim(limit){while(finishedRecords>limit&&finished.size)forget(finished.keys().next().value);}
/** Read one account's records of one UTC day; only totals, page candidates and unsettled IDs are kept.
 * With `save`, totals of a day without unfinished records, or of a day settled long ago, are saved when the record set still matches its stamp.
 */
function readAccountDay({root,day,accountId,totals,page,cancelled,save=null},pacer,cachedRecords){
 const path=join(root,day,accountId),newest=page===null?null:newestPage(page.limit,page.cursor),open=[];let records=0;
 pacer.yield();const listed=performance.now(),requests=present(()=>readdirSync(path,{withFileTypes:true}))??[];pacer.charge(1,performance.now()-listed);
 let entry=finished.get(path);
 // A remembered record that is no longer listed means records were removed; the day is then read again in full.
 if(entry!==undefined&&requests.reduce((hits,request)=>entry.ids.has(request.name)?hits+1:hits,0)!==entry.ids.size){forget(path);entry=undefined;}
 if(entry===undefined)entry={ids:new Map(),summary:emptySummary()};else finished.delete(path);
 finished.set(path,entry);
 const summary=totals?{...entry.summary}:null;
 for(const request of requests){
  if(Atomics.load(cancelled,0)){trim(cachedRecords);return {cancelled:true};}
  if(!request.isDirectory()||!UUID.test(request.name))continue;
  const remembered=entry.ids.get(request.name);
  if(remembered!==undefined&&(newest===null||!newest.accepts({startedAt:new Date(remembered).toISOString(),accountId,requestId:request.name})))continue;
  pacer.yield();const began=performance.now(),done=files=>pacer.charge(files,performance.now()-began),dir=join(path,request.name),file=join(dir,'request.json');let start=readJson(file);
  if(start===null){
   // The reservation may have been published, or its leftovers removed, since that read.
   const names=present(()=>readdirSync(dir))??[];if(names.includes('request.json'))start=readJson(file);done(2);
   if(start===null){if(names.every(name=>/^request\.json\.[a-f0-9-]+\.tmp$/.test(name)))continue;throw corrupt();}
  }
  if(!start||start.version!==1||start.accountId!==accountId||start.requestId!==request.name||start.startedAt.slice(0,10)!==day)throw corrupt();
  records++;const candidate=newest!==null&&newest.accepts(start);if(summary===null&&!candidate){done(1);continue;}
  const result=readJson(join(dir,'result.json'));done(2);if(result&&(result.version!==1||result.requestId!==start.requestId))throw corrupt();
  if(!result)open.push(start.requestId);
  const item={...start,...result??{state:'unknown',finishedAt:null,usage:null,usageStatus:'unreported'}};
  if(remembered===undefined){
   if(summary!==null)addRecord(summary,item);
   // Only a start time that its millisecond value reproduces is remembered, so the page order of a remembered record is exact.
   if(result&&new Date(Date.parse(start.startedAt)).toISOString()===start.startedAt){entry.ids.set(start.requestId,Date.parse(start.startedAt));finishedRecords++;addRecord(entry.summary,item);}
  }
  if(candidate)newest.insert(day,item);
 }
 trim(cachedRecords);
 let saved=null;
 if(save!==null&&summary!==null&&(open.length===0||save.settledLongAgo)){const info=present(()=>statSync(path));if(info!==null&&stampOf(info)===save.stamp)saved=saveSummary(root,day,accountId,save.stamp,summary);}
 // Saved totals replace the remembered records, which keeps memory for days that cannot be saved yet.
 if(saved)forget(path);
 return {summary,items:newest===null?[]:newest.items(),open,records,saved};
}

if(!isMainThread&&workerData?.role===ROLE){
 const idle=new Int32Array(new SharedArrayBuffer(4)),sleep=(ms,until,value)=>{Atomics.wait(until??idle,0,value??0,Math.min(ms,50));};
 const pacer=createPacer({...workerData.pacing,writes:workerData.writes,sleep});
 parentPort.on('message',({id,list,job})=>{
  try{parentPort.postMessage({id,value:list?listAccountDays(job,pacer):readAccountDay(job,pacer,workerData.cachedRecords)});}
  catch(error){parentPort.postMessage({id,error:{code:error.code??null,message:String(error.message)}});}
 });
}

/** Start the reading thread on demand and stop it when idle; finished records it remembers end with it.
 * @param {object} options Idle time before the thread ends, the finished records it may remember, and reading limits.
 * @returns {object} Account-day listing and reading, both rejecting when the thread fails, and the count of pending ledger writes it waits for.
 */
export function createUsageReader({idleMs=IDLE_MS,cachedRecords=CACHED_RECORDS,...limits}={}){
 const pacing={...PACING,...limits};
 if(!Object.keys(pacing).every(name=>name in PACING)||!(pacing.readShare>0&&pacing.readShare<=1)||!(pacing.filesPerSecond>0)||!(pacing.burstMs>=0)||!(pacing.writeWaitMs>=0)||!Number.isSafeInteger(cachedRecords)||cachedRecords<0)throw new Error('Invalid usage reader configuration');
 const writes=new Int32Array(new SharedArrayBuffer(4)),jobs=new Map();let worker=null,nextId=0,idle;
 function retire(target,error){
  if(worker!==target)return;worker=null;clearTimeout(idle);
  const abandoned=[...jobs.values()];jobs.clear();for(const job of abandoned)job.reject(error);
 }
 function start(){
  // The thread needs no environment, and only its own bounded heap; process-wide V8 options still apply to it.
  const target=new Worker(new URL(import.meta.url),{workerData:{role:ROLE,pacing,writes,cachedRecords},env:{},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:256},name:ROLE});
  target.on('message',({id,value,error})=>{
   const job=jobs.get(id);if(job===undefined)return;jobs.delete(id);
   if(!jobs.size){target.unref();idle=setTimeout(()=>{if(worker===target&&!jobs.size){worker=null;void target.terminate();}},idleMs);idle.unref();}
   if(error)job.reject(Object.assign(Error(error.message),error.code===null?{}:{code:error.code}));else job.resolve(value);
  });
  target.on('error',error=>retire(target,error));target.on('exit',()=>retire(target,Error('Usage reader stopped')));
  return target;
 }
 function submit(message){
  clearTimeout(idle);worker??=start();worker.ref();
  return new Promise((resolve,reject)=>{const id=nextId++;jobs.set(id,{resolve,reject});worker.postMessage({id,...message});});
 }
 return {list:job=>submit({list:true,job}),read:job=>submit({list:false,job}),writing:change=>{Atomics.add(writes,0,change);Atomics.notify(writes,0);}};
}
