/**
 * Image, video, upscale and subtitle-erase generations recorded by the gateway, copied into the console's export
 * database and answered per person.
 *
 * Source: the gateway's generation table (step 3a), one row per job, `updated_at` in milliseconds on every insert and
 * change, indexed. The exporter re-reads 2 extra minutes and overwrites by job id because several rows can share a
 * millisecond. A bounded pass through the gateway's native status index also refreshes unfinished jobs outside that
 * window; its local cursor survives older exporters without changing source rows. Prompts are kept only as the gateway
 * stores them: `prompt_preview` (first 120 characters, returned)
 * and `prompt_head` (first 500, searched only). Outputs are references; links are signed by the gateway, and the
 * storage path (`key`) is never passed on. `carded` is 1 when the person confirmed an approval card for the job.
 * `attempts_json` lists the channels the gateway tried in order (`model`, `error_kind`, `at`, `possible_double_charge`, and
 * `upstream_request_id` when 剧变 named the refused or unusable call); it is
 * kept for administrators and not part of the generation answers. `model` and the cost belong to the channel that delivered.
 * `cost_fen` is the gateway's quote (`estimated`) until settled (`exact`); a refunded failure is 0 `exact`; null is unpriced.
 * `cost_micros` is null unless 剧变's own charge settled the job: it then holds that amount in micro-yuan and `cost_fen` its whole-fen ceiling,
 * which the spend sums keep adding.
 */
import {copyProviderObservation,generationObservation} from './generation-observation-reader.mjs';
import {createHash} from 'node:crypto';

const SOURCE_COLUMNS=['id','account_id','kind','provider','model','status','project','prompt_preview','prompt_head','units_json','cost_fen','cost_micros','cost_state',
 'carded','outputs_json','error_kind','error_text','attempts_json','purpose','episode','progress','submission','provider_observation_json','started_at','finished_at','updated_at'];
/** Columns a gateway table of an earlier version may lack; they are copied as null until it has them. */
const OPTIONAL_COLUMNS=new Set(['attempts_json','purpose','episode','cost_micros','progress','submission','provider_observation_json']);
/** Purposes the gateway accepts for a generation job. */
export const PURPOSES=['asset','shot','poster','other'];
/** Kinds of generation jobs. */
export const KINDS=['image','video','upscale','erase'];
/** Job states. */
export const STATES=['queued','running','done','failed','canceled','uncertain'];
const DAY=86_400_000,OVERLAP=120_000,BATCH=5000,SCAN=2000,MAX_DAYS=31;
/** What the gateway stored for a failed named image model before 12-06. The gateway reads it back as MODEL_UNAVAILABLE, and the console does the same; the database keeps it. */
const OLD_EXPLICIT_IMAGE='这个模型的供应商暂时不可用；用 muse-image 会自动换其他渠道',MODEL_UNAVAILABLE='这个模型现在不能用';
const errorText=item=>item.kind==='image'&&item.error_text===OLD_EXPLICIT_IMAGE?MODEL_UNAVAILABLE:String(item.error_text??'').slice(0,160);

/**
 * Create the generation tables in the export database.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @returns {void}
 */
export function generationsSchema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS generations(id TEXT PRIMARY KEY,account_id TEXT NOT NULL,kind TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,status TEXT NOT NULL,
   project TEXT,prompt_preview TEXT,prompt_head TEXT,units_json TEXT,cost_fen INTEGER,cost_micros INTEGER,cost_state TEXT,carded INTEGER,outputs_json TEXT,error_kind TEXT,error_text TEXT,attempts_json TEXT,purpose TEXT,episode INTEGER,
   started_at INTEGER NOT NULL,finished_at INTEGER,updated_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS generations_time ON generations(started_at,id);
  CREATE INDEX IF NOT EXISTS generations_account_time ON generations(account_id,started_at,id);`);
 const have=new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all('generations').map(row=>row.name));
 for(const [column,type] of [['attempts_json','TEXT'],['purpose','TEXT'],['episode','INTEGER'],['cost_micros','INTEGER'],['progress','REAL'],['submission','TEXT'],['provider_observation_json','TEXT']])if(!have.has(column))db.exec(`ALTER TABLE generations ADD COLUMN ${column} ${type}`);
}

// The source is the native gateway table: its status index includes rowid as the ordered suffix.
function unfinishedScan(source,columns,saved){
 const select=source.prepare(`SELECT rowid AS export_rowid,${columns} FROM generations INDEXED BY generations_status WHERE status=? AND rowid>? AND rowid<=? ORDER BY rowid LIMIT ?`);
 let cursor;
 if(saved){
  try{cursor=JSON.parse(saved);}catch(error){throw Error('generation_active_scan_invalid');}
 }else cursor={state:0,after:0,until:source.prepare('SELECT coalesce(max(rowid),0) n FROM generations').get().n};
 if(!cursor||typeof cursor!=='object'||Array.isArray(cursor)||!Number.isInteger(cursor.state)||cursor.state<0||cursor.state>2||
  !Number.isSafeInteger(cursor.after)||cursor.after<0||!Number.isSafeInteger(cursor.until)||cursor.until<cursor.after)throw Error('generation_active_scan_invalid');
 return {select,cursor};
}

/**
 * Copy new and changed generation rows from the gateway database, plus one bounded pass over unfinished originals.
 * @param {import('node:sqlite').DatabaseSync} source Read-only native gateway database, including its generations_status index.
 * @param {import('node:sqlite').DatabaseSync} target Console export database.
 * @param {{retentionMs:number,now:number}} options Retention and current time.
 * @returns {{copied:number,syncedUntil:number,removed:number}} Rows written, newest change time seen and rows dropped by retention.
 */
export function exportGenerations(source,target,{retentionMs,now}){
 generationsSchema(target);
 const read=key=>target.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value;
 const previous=Number(read('generations.synced_until')??0);
 const present=new Set(source.prepare('SELECT name FROM pragma_table_info(?)').all('generations').map(row=>row.name));
 const missing=SOURCE_COLUMNS.filter(column=>!present.has(column));
 if(missing.some(column=>!OPTIONAL_COLUMNS.has(column)))throw Error('generation_columns_missing:'+missing.filter(column=>!OPTIONAL_COLUMNS.has(column)).join(','));
 const columns=SOURCE_COLUMNS.map(column=>column==='submission'&&present.has('upstream_task_id')?"CASE WHEN kind='video' AND status='running' THEN CASE WHEN upstream_task_id IS NULL THEN 'submitting' ELSE 'tracking' END END AS submission":present.has(column)?column:'NULL AS '+column).join(',');
 const select=source.prepare(`SELECT ${columns} FROM generations WHERE (updated_at>? OR (updated_at=? AND id>?)) ORDER BY updated_at,id LIMIT ${BATCH}`);
 const {select:unfinished,cursor:scan}=unfinishedScan(source,columns,read('generations.active_scan'));
 const changed=SOURCE_COLUMNS.filter(column=>column!=='id');
 const write=`INSERT INTO generations(${SOURCE_COLUMNS.join(',')}) VALUES(${SOURCE_COLUMNS.map(()=>'?').join(',')})
  ON CONFLICT(id) DO UPDATE SET ${changed.map(column=>column+'=excluded.'+column).join(',')}`;
 const upsert=target.prepare(write),refresh=target.prepare(write+' WHERE '+changed.map(column=>`generations.${column} IS NOT excluded.${column}`).join(' OR '));
 let cursor={updated_at:Math.max(0,previous-OVERLAP)-1,id:''},copied=0,syncedUntil=previous;
 for(;;){
  const rows=select.all(cursor.updated_at,cursor.updated_at,cursor.id);
  if(!rows.length)break;
  target.exec('BEGIN');
  try{for(const row of rows){
   const observed=copyProviderObservation(row);
   upsert.run(...SOURCE_COLUMNS.map(column=>column==='provider_observation_json'?observed:row[column]??null));
  }target.exec('COMMIT');}
  catch(error){target.exec('ROLLBACK');throw error;}
  copied+=rows.length;
  const last=rows.at(-1);cursor={updated_at:last.updated_at,id:last.id};syncedUntil=Math.max(syncedUntil,Number(last.updated_at));
  if(rows.length<BATCH)break;
 }
 const unfinishedStates=['queued','running','uncertain'];
 let remaining=BATCH;
 while(scan.state<unfinishedStates.length&&remaining>0){
  const limit=remaining,rows=unfinished.all(unfinishedStates[scan.state],scan.after,scan.until,limit);
  target.exec('BEGIN');
  try{for(const row of rows){
   if(row.started_at<now-retentionMs)continue;
   const observed=copyProviderObservation(row);
   copied+=Number(refresh.run(...SOURCE_COLUMNS.map(column=>column==='provider_observation_json'?observed:row[column]??null)).changes);
  }target.exec('COMMIT');}
  catch(error){target.exec('ROLLBACK');throw error;}
  remaining-=rows.length;
  if(rows.length<limit){scan.state++;scan.after=0;}
  else scan.after=rows.at(-1).export_rowid;
 }
 const removed=Number(target.prepare('DELETE FROM generations WHERE started_at<?').run(now-retentionMs).changes);
 const meta=target.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
 meta.run('generations.active_scan',scan.state===unfinishedStates.length?'':JSON.stringify(scan));
 meta.run('generations.synced_until',String(syncedUntil));meta.run('generations.exported_at',String(now));
 return {copied,syncedUntil,removed};
}

/**
 * Whether the export database has received generation rows at least once.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @returns {boolean} True after the first generation export.
 */
export function generationsConnected(db){
 return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='generations'").get()&&!!db.prepare("SELECT 1 FROM meta WHERE key='generations.exported_at'").get();
}

/** Last successful generation-export time, distinct from provider fact times.
 * @param {import('node:sqlite').DatabaseSync} db Console export database.
 * @returns {number|null} Local export milliseconds, or unknown.
 */
export function generationsExportedAt(db){
 const value=Number(db.prepare("SELECT value FROM meta WHERE key='generations.exported_at'").get()?.value);
 return Number.isSafeInteger(value)&&value>0?value:null;
}

const mediaKind=kind=>kind==='image'?'image':'video';

/**
 * Spend per person in fen, split into image (image jobs) and video (video, upscale and erase jobs).
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {{from:number,to:number}} range Time range by job start.
 * @returns {Map<string,{imageFen:number,videoFen:number,unpriced:number,images:number,videos:number,seconds:number}>} Per account; failed and canceled jobs count only when priced; `seconds` adds up the video seconds the jobs asked for.
 */
export function mediaByAccount(db,range){
 const result=new Map();
 if(!generationsConnected(db))return result;
 for(const row of db.prepare(`SELECT account_id,kind,count(*) jobs,sum(coalesce(cost_fen,0)) fen,sum(cost_fen IS NULL OR cost_state='unpriced') unpriced,
   sum(coalesce(json_extract(units_json,'$.images'),0)) images,sum(coalesce(json_extract(units_json,'$.seconds'),0)) seconds FROM generations WHERE started_at>=? AND started_at<? GROUP BY account_id,kind`).all(range.from,range.to)){
  const entry=result.get(row.account_id)??{imageFen:0,videoFen:0,unpriced:0,images:0,videos:0,seconds:0};
  if(mediaKind(row.kind)==='image'){entry.imageFen+=Number(row.fen);entry.images+=Number(row.images)||Number(row.jobs);}
  else{entry.videoFen+=Number(row.fen);entry.videos+=Number(row.jobs);if(row.kind==='video')entry.seconds+=Number(row.seconds)||0;}
  entry.unpriced+=Number(row.unpriced);
  result.set(row.account_id,entry);
 }
 return result;
}

/**
 * Paid generation per project for some accounts in a range, in fen: what 我的用量 shows under 花在哪些剧上.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {{from:number,to:number,accountIds:string[]}} range Range and accounts.
 * @returns {Array<{project:string|null,imageFen:number,videoFen:number,totalFen:number,unpriced:number}>} Most spent first; `project` null for jobs without one.
 */
export function mediaByProject(db,{from,to,accountIds}){
 if(!generationsConnected(db)||!accountIds.length)return [];
 const rows=new Map();
 for(const row of db.prepare(`SELECT project,kind,sum(coalesce(cost_fen,0)) fen,sum(cost_fen IS NULL OR cost_state='unpriced') unpriced FROM generations WHERE started_at>=? AND started_at<? AND account_id IN (${accountIds.map(()=>'?').join(',')}) GROUP BY project,kind`).all(from,to,...accountIds)){
  const key=row.project??null,entry=rows.get(key)??{project:key,imageFen:0,videoFen:0,totalFen:0,unpriced:0};
  entry[mediaKind(row.kind)==='image'?'imageFen':'videoFen']+=Number(row.fen);entry.totalFen+=Number(row.fen);entry.unpriced+=Number(row.unpriced);
  rows.set(key,entry);
 }
 return [...rows.values()].filter(entry=>entry.totalFen||entry.unpriced).sort((a,b)=>b.totalFen-a.totalFen);
}

/**
 * Spend per model of generation jobs.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {{from:number,to:number,accountIds?:string[]|null}} range Range and visible accounts.
 * @returns {Array<{kind:'image'|'video',provider:string,model:string,fen:number,count:number,unit:string,unpriced:number}>} Rows.
 */
export function mediaByModel(db,{from,to,accountIds=null}){
 if(!generationsConnected(db)||(accountIds&&!accountIds.length))return [];
 const who=accountIds?` AND account_id IN (${accountIds.map(()=>'?').join(',')})`:'';
 return db.prepare(`SELECT kind,provider,model,count(*) jobs,sum(coalesce(cost_fen,0)) fen,sum(cost_fen IS NULL OR cost_state='unpriced') unpriced,sum(coalesce(json_extract(units_json,'$.images'),0)) images
   FROM generations WHERE started_at>=? AND started_at<?${who} GROUP BY kind,provider,model`).all(from,to,...(accountIds??[]))
  .map(row=>{const kind=mediaKind(row.kind);return {kind,provider:row.provider,model:row.kind==='upscale'?'画质提升 · '+row.model:row.kind==='erase'?'字幕擦除 · '+row.model:row.model,
   fen:Number(row.fen),count:kind==='image'?(Number(row.images)||Number(row.jobs)):Number(row.jobs),unit:kind==='image'?'张':'条',unpriced:Number(row.unpriced)};});
}

/**
 * Today's paid generation without an approval card per person, in fen, for the owner's daily reminder (chat never counts):
 * generation jobs the gateway marked as without a card.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {{from:number,to:number}} range Today.
 * @returns {Map<string,number>} Generation spend without a card per account.
 */
export function mediaWithoutCard(db,range){
 if(!generationsConnected(db))return new Map();
 return new Map(db.prepare('SELECT account_id,sum(coalesce(cost_fen,0)) fen FROM generations WHERE started_at>=? AND started_at<? AND coalesce(carded,0)=0 GROUP BY account_id').all(range.from,range.to)
  .map(row=>[row.account_id,Number(row.fen)]));
}

const fail=(code,status=400)=>Object.assign(Error(code),{status});
const isoTime=value=>{if(value===null||value==='')return null;const ms=Date.parse(value);if(!Number.isFinite(ms)||!/[zZ]|[+-]\d\d:?\d\d$/.test(value))throw fail('invalid_time');return ms;};
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
const decode=value=>{try{return JSON.parse(Buffer.from(value,'base64url').toString('utf8'));}catch{throw fail('invalid_cursor');}};
const parseJson=(text,fallback)=>{if(typeof text!=='string')return fallback;try{return JSON.parse(text);}catch{return fallback;}};

/** Micro-yuan in one yuan: the unit of `cost_micros`. */
export const MICROS_PER_YUAN=1_000_000;

/**
 * The exact amount of a job settled at 剧变's own charge.
 * @param {{cost_fen?:number|null,cost_micros?:number|null,cost_state?:string|null}} item Job row.
 * @returns {number|null} Micro-yuan, or null while the job has only its whole-fen cost.
 */
export const exactMicros=item=>item.cost_state==='exact'&&item.cost_fen!==null&&item.cost_fen!==undefined&&Number.isSafeInteger(item.cost_micros)?item.cost_micros:null;

/**
 * Parse and check the list parameters of `/console/api/generations` (contract: generative-cards 「接口定稿」).
 * @param {URLSearchParams} params Query.
 * @param {{viewer:string,canSee:(id:string)=>boolean,now:number}} context Viewer and their scope.
 * @returns {{state:string|null,kind:string|null,from:number,to:number,q:string|null,who:string,project:string|null,limit:number,after:{s:number,i:string}|null,hash:string}} Validated query; `from`/`to` clamped to 31 days.
 */
export function generationQuery(params,{viewer,canSee,now}){
 const state=params.get('state')||null,kind=params.get('kind')||null;
 if(state&&!STATES.includes(state))throw fail('invalid_state');
 if(kind&&!KINDS.includes(kind))throw fail('invalid_kind');
 let to=isoTime(params.get('to'))??now+1,from=isoTime(params.get('from'))??to-7*DAY;
 if(to<=from)throw fail('invalid_range');
 if(to-from>MAX_DAYS*DAY)from=to-MAX_DAYS*DAY;
 const q=params.get('q')||null;
 if(q&&([...q].length>50||/[\x00-\x1f]/.test(q)))throw fail('invalid_q');
 const who=params.get('who')||viewer;
 if(!/^[A-Za-z0-9_-]{1,64}$/.test(who))throw fail('invalid_who');
 if(!canSee(who))throw fail('not_allowed',403);
 const project=params.get('project')||null;
 if(project&&(project.length>200||/[\x00-\x1f]/.test(project)))throw fail('invalid_project');
 const limitText=params.get('limit');
 const limit=limitText===null?20:Number(limitText);
 if(!Number.isInteger(limit)||limit<1||limit>50)throw fail('invalid_limit');
 // The cursor is bound to the filters as sent, not to the defaulted window, so a later page keeps working as time moves.
 const hash=createHash('sha256').update(JSON.stringify([state,kind,params.get('from')||null,params.get('to')||null,q?.toLocaleLowerCase()??null,who,project])).digest('base64url').slice(0,22);
 let after=null;
 const cursor=params.get('cursor');
 if(cursor){const value=decode(cursor);if(value?.h!==hash)throw fail('cursor_mismatch');after={s:Number(value.s),i:String(value.i)};}
 return {state,kind,from,to,q,who,project,limit,after,hash};
}

function row(item,nameOf){
 const outputs=parseJson(item.outputs_json,[]);
 const list=Array.isArray(outputs)?outputs:[],micros=exactMicros(item);
 return {id:item.id,kind:item.kind,status:item.status,...generationObservation(item),who:{account:item.account_id,name:nameOf(item.account_id)},project:item.project??null,purpose:item.purpose??null,episode:item.episode??null,model:item.model,
  prompt_preview:item.prompt_preview??'',startedAt:new Date(item.started_at).toISOString(),finishedAt:item.finished_at?new Date(item.finished_at).toISOString():null,
  cost:{fen:item.cost_fen===null||item.cost_state==='unpriced'?null:Number(item.cost_fen),state:item.cost_fen===null?'unpriced':(item.cost_state==='exact'?'exact':item.cost_state==='unpriced'?'unpriced':'estimated'),records:item.cost_fen===null?0:1,...micros===null?{}:{micros}},
  outputs:list.slice(0,12).map(output=>({ref:String(output?.ref??''),type:output?.kind??output?.type??null,w:output?.w??null,h:output?.h??null,sec:output?.sec??null,thumb:output?.thumb??null,adopted:output?.adopted===true})),
  moreOutputs:Math.max(0,list.length-12),error:item.error_kind?{kind:item.error_kind,text:errorText(item)}:null};
}

/**
 * One page of jobs, newest first. With filters at most 2000 rows are scanned per request; a short (even empty) page
 * with `next` means more may follow.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {ReturnType<typeof generationQuery>} query Validated query.
 * @param {{nameOf:(id:string)=>string}} names Account names.
 * @returns {{items:object[],next:string|null,window:{from:string,to:string},syncedAt:string|null}} Answer body.
 */
export function listGenerations(db,query,{nameOf}){
 const window={from:new Date(query.from).toISOString(),to:new Date(query.to).toISOString()};
 if(!generationsConnected(db))return {items:[],next:null,window};
 const clauses=['account_id=?','started_at>=?','started_at<?'],params=[query.who,query.from,query.to];
 if(query.state){clauses.push('status=?');params.push(query.state);}
 if(query.kind){clauses.push('kind=?');params.push(query.kind);}
 if(query.project){clauses.push('project=?');params.push(query.project);}
 if(query.after){clauses.push('(started_at<? OR (started_at=? AND id<?))');params.push(query.after.s,query.after.s,query.after.i);}
 const scanned=db.prepare(`SELECT * FROM generations WHERE ${clauses.join(' AND ')} ORDER BY started_at DESC,id DESC LIMIT ${SCAN}`).all(...params);
 const needle=query.q?.toLocaleLowerCase()??null,items=[];
 let last=null;
 for(const item of scanned){
  last=item;
  if(needle&&!String(item.prompt_head??'').toLocaleLowerCase().includes(needle))continue;
  items.push(item);
  if(items.length===query.limit)break;
 }
 const more=items.length===query.limit?scanned.indexOf(last)<scanned.length-1||scanned.length===SCAN:scanned.length===SCAN;
 const next=more&&last?encode({h:query.hash,s:last.started_at,i:last.id}):null;
 const exported=generationsExportedAt(db);
 return {items:items.map(item=>row(item,nameOf)),next,window,syncedAt:exported===null?null:new Date(exported).toISOString()};
}

/**
 * Generation spend per Asia/Shanghai day, split into image and video, in fen.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {{from:number,to:number,accountIds?:string[]|null}} range Range and visible accounts.
 * @returns {Map<number,{image:number,video:number}>} Day start to spend.
 */
export function mediaDaily(db,{from,to,accountIds=null}){
 const result=new Map();
 if(!generationsConnected(db)||(accountIds&&!accountIds.length))return result;
 const who=accountIds?` AND account_id IN (${accountIds.map(()=>'?').join(',')})`:'';
 for(const row of db.prepare(`SELECT ((started_at+28800000)/86400000)*86400000-28800000 day,kind,sum(coalesce(cost_fen,0)) fen FROM generations WHERE started_at>=? AND started_at<?${who} GROUP BY 1,2`).all(from,to,...(accountIds??[]))){
  const entry=result.get(Number(row.day))??{image:0,video:0};
  entry[mediaKind(row.kind)]+=Number(row.fen);
  result.set(Number(row.day),entry);
 }
 return result;
}

/** Job kinds of each records tab: video also holds the upscale and subtitle-erase jobs, which are video work. */
export const JOB_FAMILIES={image:['image'],video:['video','upscale','erase']};
/** Job states behind the records page's status filter. */
export const JOB_STATUSES={failed:['failed'],completed:['done'],active:['queued','running'],interrupted:['canceled','uncertain']};
const MAX_JOBS=200;

function jobWhere({from,to,accountIds=null,family,provider='',model='',status='',ids=null}){
 const clauses=['started_at>=?','started_at<?'],params=[from,to];
 const kinds=JOB_FAMILIES[family]??JOB_FAMILIES.image;
 clauses.push(`kind IN (${kinds.map(()=>'?').join(',')})`);params.push(...kinds);
 if(accountIds){clauses.push(`account_id IN (${accountIds.map(()=>'?').join(',')})`);params.push(...accountIds);}
 if(provider){clauses.push('provider=?');params.push(provider);}
 if(model){clauses.push('model=?');params.push(model);}
 if(JOB_STATUSES[status]){clauses.push(`status IN (${JOB_STATUSES[status].map(()=>'?').join(',')})`);params.push(...JOB_STATUSES[status]);}
 if(ids){clauses.push(ids.length?`id IN (${ids.map(()=>'?').join(',')})`:'0');params.push(...ids);}
 return {sql:clauses.join(' AND '),params};
}

/**
 * One page of image or video jobs of several people, newest first, for the records page; at most 200 rows.
 * A read-only column check selects missing observation fields as null until the existing exporter adds them.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {{from:number,to:number,accountIds:string[]|null,family:'image'|'video',provider?:string,model?:string,status?:string,before?:{startedAt:number,id:string}|null,after?:{startedAt:number,id:string}|null,ids?:string[]|null,limit?:number,offset?:number,count?:boolean}} filters `accountIds` null means everyone; an empty list matches nobody. `before` and `after` are keyset cursors (older, newer than a row); `ids` reads only those jobs.
 * @returns {{rows:object[],next:{startedAt:number,id:string}|null,total?:number}} Rows with their own columns (no prompt head, attempts or output links), the cursor of the next page and, with `count` (rows to skip in `offset`), how many jobs match.
 */
export function listJobs(db,filters){
 if(!generationsConnected(db)||(filters.accountIds&&!filters.accountIds.length))return {rows:[],next:null};
 const limit=Math.min(Math.max(filters.limit??100,1),MAX_JOBS),{sql,params}=jobWhere(filters);
 let cursor='';
 if(filters.before){cursor=' AND (started_at<? OR (started_at=? AND id<?))';params.push(filters.before.startedAt,filters.before.startedAt,filters.before.id);}
 if(filters.after){cursor+=' AND (started_at>? OR (started_at=? AND id>?))';params.push(filters.after.startedAt,filters.after.startedAt,filters.after.id);}
 const skip=Math.max(0,Math.floor(filters.offset??0)||0);
 const present=new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all('generations').map(row=>row.name));
 const observed=['progress','submission','provider_observation_json'].map(column=>present.has(column)?column:'NULL AS '+column).join(',');
 const found=db.prepare(`SELECT id,account_id,kind,provider,model,status,${observed},project,purpose,episode,prompt_preview,cost_fen,cost_micros,cost_state,error_kind,started_at,finished_at FROM generations WHERE ${sql}${cursor} ORDER BY started_at DESC,id DESC LIMIT ${limit+1} OFFSET ${skip}`).all(...params);
 const rows=found.slice(0,limit),last=rows.at(-1);
 return {rows,next:found.length>limit&&last?{startedAt:last.started_at,id:last.id}:null,...filters.count?{total:Number(db.prepare(`SELECT count(*) n FROM generations WHERE ${sql}${cursor}`).get(...params).n)}:{}};
}

/**
 * Totals of the same jobs: how many, how many people, what they cost and how many failed or are still running.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {Parameters<typeof listJobs>[1]} filters As `listJobs`; the status filter is left out so the totals show every state.
 * @returns {{jobs:number,people:number,failed:number,active:number,fen:number,unpriced:number,estimated:number}} `unpriced` counts jobs without a price, `estimated` priced jobs still on the gateway's quote.
 */
export function jobTotals(db,filters){
 const empty={jobs:0,people:0,failed:0,active:0,fen:0,unpriced:0,estimated:0};
 if(!generationsConnected(db)||(filters.accountIds&&!filters.accountIds.length))return empty;
 const {sql,params}=jobWhere({...filters,status:''});
 const row=db.prepare(`SELECT count(*) jobs,count(DISTINCT account_id) people,sum(status='failed') failed,sum(status IN ('queued','running')) active,sum(coalesce(cost_fen,0)) fen,
   sum(cost_fen IS NULL OR cost_state='unpriced') unpriced,sum(cost_fen IS NOT NULL AND coalesce(cost_state,'')<>'exact' AND cost_state<>'unpriced') estimated FROM generations WHERE ${sql}`).get(...params);
 return {jobs:Number(row.jobs),people:Number(row.people),failed:Number(row.failed??0),active:Number(row.active??0),fen:Number(row.fen??0),unpriced:Number(row.unpriced??0),estimated:Number(row.estimated??0)};
}

/**
 * Providers and models the filters of the jobs page can offer: those seen in the range for these people and tab.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {Parameters<typeof listJobs>[1]} filters As `listJobs`; provider, model and status are ignored.
 * @returns {{providers:string[],models:string[]}} Sorted, at most 200 each.
 */
export function jobChoices(db,filters){
 if(!generationsConnected(db)||(filters.accountIds&&!filters.accountIds.length))return {providers:[],models:[]};
 const {sql,params}=jobWhere({...filters,provider:'',model:'',status:''});
 const pick=column=>db.prepare(`SELECT DISTINCT ${column} v FROM generations WHERE ${sql} ORDER BY 1 LIMIT 200`).all(...params).map(row=>row.v);
 return {providers:pick('provider'),models:pick('model')};
}
