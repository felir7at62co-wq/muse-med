/**
 * Where each script came from beyond what a hand-in or a folder says, and its tags (owner 11-28: 题材 and 受众 guessed by
 * the system and changed by people, plus custom tags, with every change kept and undoable like the task table).
 *
 * - Origins of scripts stored before origins were recorded are filled once from the script row; what cannot be filled
 *   stays 出处不明 (`script_origin.state = 'unknown'`).
 * - Tags are per script and kind (`genre` 题材, `audience` 受众, `custom` 标签). Each row says who added it: `system` for a
 *   guess, else the account. The system only fills a kind that is empty or holds nothing but its own guesses, and never
 *   a kind a person changed (`script_tag_locks`), so a person's choice, even an empty one, stays.
 * - `script_tag_log` only grows: one entry per change of one kind, with the values before and after. 撤回 puts an
 *   entry's before back only while its after is still what the script has; 恢复 puts an entry's after back. Both are
 *   entries too, so nothing is lost.
 * - The data station's work for a script's drama (heat, the platform page, 题材) is applied by `applyStationWork`.
 */
import {setOrigin,CHOICES} from './scripts.mjs';
import {guessSegment} from './segments.mjs';

export {CHOICES};

/** Tag kinds, in the order pages show them. */
export const TAG_KINDS=['genre','audience','custom'];
/** Chinese name of each kind. */
export const TAG_KIND_LABELS={genre:'题材',audience:'受众',custom:'标签'};
/** The choice kinds, in the order pages show them. */
export const CHOICE_KINDS=Object.freeze(Object.keys(CHOICES));
/** Chinese name of each choice kind. */
export const CHOICE_LABELS=Object.freeze({release:'上线平台',license:'授权'});
/**
 * 受众分组 (segments.mjs): one group id or none. Unlike the choice kinds the system guesses it, from the title and tags,
 * until a person or a hand-in sets it; its ids come from the segments file, so any short value is stored.
 */
export const SEGMENT_KIND='segment';
/** Chinese name of the segment kind. */
export const SEGMENT_LABEL='受众分组';
const ALL_KINDS=[...TAG_KINDS,...CHOICE_KINDS,SEGMENT_KIND];
/**
 * The Chinese name of one stored value: a choice code's label, or the value itself for the free kinds.
 * @param {string} kind Tag or choice kind.
 * @param {string} value Stored value.
 * @returns {string} Label.
 */
export const valueLabel=(kind,value)=>CHOICES[kind]?.[value]??value;
/** Most values one kind holds, and the longest value. */
export const TAG_MAX=12,TAG_VALUE_MAX=20;
/** What the system writes as the actor of its guesses. */
export const SYSTEM='system';

const fail=(code,status=400)=>Object.assign(Error(code),{status});

/**
 * Create the tag tables, fill missing origins and guess what can be guessed without the data station.
 * @param {import('node:sqlite').DatabaseSync} db Console state database (after `scriptsSchema`).
 * @returns {void}
 */
export function originsSchema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS script_tags(script_id INTEGER NOT NULL REFERENCES scripts(id),kind TEXT NOT NULL,value TEXT NOT NULL,by TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(script_id,kind,value));
  CREATE TABLE IF NOT EXISTS script_tag_locks(script_id INTEGER NOT NULL,kind TEXT NOT NULL,PRIMARY KEY(script_id,kind));
  CREATE TABLE IF NOT EXISTS script_tag_log(id INTEGER PRIMARY KEY,script_id INTEGER NOT NULL,kind TEXT NOT NULL,at INTEGER NOT NULL,actor TEXT NOT NULL,action TEXT NOT NULL,before_json TEXT NOT NULL,after_json TEXT NOT NULL,of_entry INTEGER);
  CREATE INDEX IF NOT EXISTS script_tags_value ON script_tags(kind,value);
  CREATE INDEX IF NOT EXISTS script_tag_log_script ON script_tag_log(script_id,id);`);
 const now=Date.now();
 backfillOrigins(db,now);
 guessAll(db,now);
}

/**
 * Give every script without an origin row the origin its own row tells: a transcription is of the drama it is named
 * after, with the Bot that handed in its first version; a 剧壳 or 剧变 import names its drama in its import details. Anything
 * else is recorded as it is, which leaves it 出处不明 unless it has a parent or is original.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {number} now Time.
 * @returns {number} Scripts filled.
 */
export function backfillOrigins(db,now){
 const rows=db.prepare(`SELECT s.id,s.title,s.platform,s.work_id,s.kind,s.origin_json,(SELECT submitted_by FROM script_versions v WHERE v.script_id=s.id ORDER BY number LIMIT 1) first_by
  FROM scripts s LEFT JOIN script_origin o ON o.script_id=s.id WHERE o.script_id IS NULL`).all();
 for(const row of rows){
  const platform=row.platform??(row.work_id?.includes(':')?row.work_id.split(':')[0]:null);
  if(row.kind==='transcribe')setOrigin(db,row.id,{drama_title:row.title,drama_platform:platform,drama_work_id:row.work_id,made_by_bot:row.first_by,episodes_scope:'whole'},now);
  else if(row.kind==='shell'||row.kind==='jubian'){
   let extra={};try{extra=JSON.parse(row.origin_json??'{}')??{};}catch{/* an unreadable import detail only loses its names */}
   setOrigin(db,row.id,{drama_title:extra.originalTitle??row.title,drama_platform:platform,drama_work_id:row.work_id,made_by_bot:row.kind==='shell'?'剧壳导入':'剧变',episodes_scope:'whole'},now);
  }
  else setOrigin(db,row.id,{drama_platform:platform,drama_work_id:row.work_id},now);
 }
 return rows.length;
}

/**
 * 受众 by platform where the owner named one (11-28: 微信系是下沉熟龄，抖音是全年龄), and by the platform's own 男频 or 女频.
 * @param {string|null|undefined} platform Platform id.
 * @param {string[]} [tags] The platform's tags for the work.
 * @returns {string[]} Guessed audiences.
 */
export function guessAudience(platform,tags=[]){
 const out=[];
 if(platform==='lvpaopao')out.push('下沉熟龄');
 if(platform==='douyin')out.push('全年龄');
 for(const tag of tags)if(['男频','女频'].includes(tag)&&!out.includes(tag))out.push(tag);
 return out;
}

/**
 * Guess 受众 for every script whose platform is known (the data station adds 题材 when its work is read), and with
 * `segments` each script's 受众分组.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {number} now Time.
 * @param {ReturnType<import('./segments.mjs').loadSegments>|null} [segments] Audience groups; null leaves 受众分组 alone.
 * @returns {number} Scripts whose tags changed.
 */
export function guessAll(db,now,segments=null){
 let changed=0;
 for(const row of db.prepare('SELECT s.id,s.title,COALESCE(o.drama_platform,s.platform) platform,o.drama_title FROM scripts s LEFT JOIN script_origin o ON o.script_id=s.id').all()){
  const audience=guessAudience(row.platform);
  if(audience.length&&systemGuess(db,{id:row.id,tags:{audience},now}))changed++;
  // 受众分组 from the titles and the script's 题材, 受众 and custom tags; a Hongguo work's own tags join in when its page reads the station.
  if(segments){
   const tags=db.prepare("SELECT value FROM script_tags WHERE script_id=? AND kind IN ('genre','audience','custom')").all(row.id).map(item=>item.value);
   const guess=guessSegment(segments,{title:[row.title,row.drama_title].filter(Boolean).join(' '),tags});
   if(guess&&systemGuess(db,{id:row.id,tags:{[SEGMENT_KIND]:[guess.segment]},now}))changed++;
  }
 }
 return changed;
}

/**
 * Clean a list of tag values: trimmed, 1–20 characters, no control characters or commas, no repeats, at most 12.
 * @param {unknown} values Values.
 * @returns {string[]} Clean values.
 */
export function cleanValues(values){
 if(!Array.isArray(values))throw fail('invalid_tags');
 const out=[];
 for(const raw of values){
  if(typeof raw!=='string')throw fail('invalid_tags');
  const value=raw.normalize('NFKC').trim();
  if(!value)continue;
  if([...value].length>TAG_VALUE_MAX||/[\x00-\x1f\x7f,，、;；]/.test(value))throw fail('invalid_tags');
  if(!out.includes(value))out.push(value);
 }
 if(out.length>TAG_MAX)throw fail('too_many_tags');
 return out;
}

/**
 * A script's tags by kind, oldest first.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {number} id Script.
 * @returns {Record<'genre'|'audience'|'custom',{value:string,by:string,at:number}[]>} Tags, with whether each kind a person set (`locked`).
 */
export function tagsOf(db,id){
 const out=Object.fromEntries(TAG_KINDS.map(kind=>[kind,[]]));
 for(const row of db.prepare('SELECT kind,value,by,at FROM script_tags WHERE script_id=? ORDER BY at,rowid').all(id))if(out[row.kind])out[row.kind].push({value:row.value,by:row.by,at:row.at});
 return out;
}

const valuesOf=(db,id,kind)=>db.prepare('SELECT value FROM script_tags WHERE script_id=? AND kind=? ORDER BY at,rowid').all(id,kind).map(row=>row.value);
const same=(a,b)=>a.length===b.length&&a.every(value=>b.includes(value));
const isLocked=(db,id,kind)=>!!db.prepare('SELECT 1 FROM script_tag_locks WHERE script_id=? AND kind=?').get(id,kind);

// Replace one kind's values, keeping who added and when for the values that stay, and log the change. Returns the log
// entry id, or null when nothing changed.
function writeKind(db,{id,kind,values,actor,action,ofEntry=null,lock=false,now}){
 const before=valuesOf(db,id,kind);
 if(lock)db.prepare('INSERT OR IGNORE INTO script_tag_locks(script_id,kind) VALUES(?,?)').run(id,kind);
 if(same(before,values))return null;
 const drop=db.prepare('DELETE FROM script_tags WHERE script_id=? AND kind=? AND value=?'),add=db.prepare('INSERT INTO script_tags(script_id,kind,value,by,at) VALUES(?,?,?,?,?)');
 for(const value of before)if(!values.includes(value))drop.run(id,kind,value);
 for(const value of values)if(!before.includes(value))add.run(id,kind,value,actor,now);
 return Number(db.prepare('INSERT INTO script_tag_log(script_id,kind,at,actor,action,before_json,after_json,of_entry) VALUES(?,?,?,?,?,?,?,?)')
  .run(id,kind,now,actor,action,JSON.stringify(before),JSON.stringify(values),ofEntry).lastInsertRowid);
}

const scriptExists=(db,id)=>{if(!db.prepare('SELECT 1 FROM scripts WHERE id=?').get(id))throw fail('not_found',404);};
const kindOk=kind=>{if(!ALL_KINDS.includes(kind))throw fail('invalid_kind');};
// A choice kind takes no value or one of its codes; the free kinds take cleaned tags.
function cleanFor(kind,values){
 if(kind===SEGMENT_KIND){
  const list=Array.isArray(values)?values.filter(value=>value!==''&&value!==null):values===null||values===undefined||values===''?[]:[values];
  if(list.length>1||list.some(value=>typeof value!=='string'||!/^\S{1,20}$/.test(value)))throw fail('invalid_segment');
  return list;
 }
 if(!CHOICES[kind])return cleanValues(values);
 const list=Array.isArray(values)?values.filter(value=>value!==''&&value!==null):values===null||values===undefined||values===''?[]:[values];
 if(list.length>1||list.some(value=>!Object.hasOwn(CHOICES[kind],value)))throw fail('invalid_choice');
 return list;
}

/**
 * A script's choice kinds.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {number} id Script.
 * @returns {{release:string|null,license:string|null}} Each kind's code, or null when nobody set it.
 */
export function choicesOf(db,id){
 return Object.fromEntries(CHOICE_KINDS.map(kind=>[kind,valuesOf(db,id,kind)[0]??null]));
}

/**
 * A script's 受众分组 and who set it.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {number} id Script.
 * @returns {{segment:string|null,by:'system'|'person'|null}} The group id, and whether the system guessed it or a person (or a hand-in) set it.
 */
export function segmentOf(db,id){
 const row=db.prepare('SELECT value,by FROM script_tags WHERE script_id=? AND kind=?').get(id,SEGMENT_KIND);
 return row?{segment:row.value,by:row.by===SYSTEM?'system':'person'}:{segment:null,by:null};
}

/**
 * A person sets one kind of a script's tags. From then on the system leaves that kind alone.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{id:number,kind:string,values:unknown,actor:string,now:number}} input Script, kind (a tag kind or a choice kind), the values it should hold (for a choice kind one code, or none to clear it), who.
 * @returns {{entry:number|null,values:string[]}} The log entry (null when nothing changed) and the values. Throws 400 `invalid_choice` for a code a choice kind does not have.
 */
export function setTags(db,{id,kind,values,actor,now}){
 scriptExists(db,id);kindOk(kind);
 const clean=cleanFor(kind,values);
 return {entry:writeKind(db,{id,kind,values:clean,actor,action:'set',lock:true,now}),values:clean};
}

/**
 * Tags Muse brings with a hand-in, recorded as the account's. They do not lock the kind: Muse is guessing too, but the
 * system still never overwrites them, since they are not its own.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{id:number,tags:unknown,actor:string,now:number}} input Script, `{genre?,audience?,custom?}` lists and `{release?,license?}` codes (null clears), who.
 * @returns {number} Kinds changed.
 */
export function handInTags(db,{id,tags,actor,now}){
 if(tags===undefined||tags===null)return 0;
 if(typeof tags!=='object'||Array.isArray(tags)||Object.keys(tags).some(kind=>!ALL_KINDS.includes(kind)))throw fail('invalid_tags');
 const clean=Object.fromEntries(Object.entries(tags).map(([kind,values])=>[kind,cleanFor(kind,values)]));
 let changed=0;
 for(const [kind,values] of Object.entries(clean))if(!isLocked(db,id,kind)&&writeKind(db,{id,kind,values,actor,action:'hand_in',now}))changed++;
 return changed;
}

/**
 * The system's guess for some kinds of one script. A kind is written only while nobody else has put a value in it and no
 * person has changed it.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{id:number,tags:Partial<Record<string,string[]>>,now:number}} input Script and guessed values by kind.
 * @returns {boolean} Whether anything changed.
 */
export function systemGuess(db,{id,tags,now}){
 let changed=false;
 for(const [kind,values] of Object.entries(tags)){
  if(!(TAG_KINDS.includes(kind)||kind===SEGMENT_KIND)||kind==='custom'||isLocked(db,id,kind))continue;
  if(db.prepare('SELECT 1 FROM script_tags WHERE script_id=? AND kind=? AND by<>?').get(id,kind,SYSTEM))continue;
  let clean;try{clean=kind===SEGMENT_KIND?cleanFor(kind,values):cleanValues(values).slice(0,6);}catch{continue;}
  if(!clean.length&&!valuesOf(db,id,kind).length)continue;
  if(writeKind(db,{id,kind,values:clean,actor:SYSTEM,action:'guess',now}))changed=true;
 }
 return changed;
}

/**
 * A script's tag changes, newest first, with whether each one may still be undone.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {number} id Script.
 * @param {{limit?:number}} [options] At most this many (default 50, at most 200).
 * @returns {{id:number,kind:string,at:number,actor:string,action:string,before:string[],after:string[],ofEntry:number|null,undone:boolean,canUndo:boolean}[]} Entries.
 */
export function tagLog(db,id,{limit=50}={}){
 const rows=db.prepare('SELECT * FROM script_tag_log WHERE script_id=? ORDER BY id DESC LIMIT ?').all(id,Math.min(Math.max(Number(limit)||50,1),200));
 const undone=new Set(db.prepare("SELECT of_entry FROM script_tag_log WHERE script_id=? AND action='undo' AND of_entry IS NOT NULL").all(id).map(row=>row.of_entry));
 const current=Object.fromEntries(ALL_KINDS.map(kind=>[kind,valuesOf(db,id,kind)]));
 // Only the newest entry of a kind can hold what the kind has now; an older one with the same after was overtaken.
 const newest=new Map();for(const row of db.prepare('SELECT kind,MAX(id) id FROM script_tag_log WHERE script_id=? GROUP BY kind').all(id))newest.set(row.kind,row.id);
 return rows.map(row=>{
  const before=JSON.parse(row.before_json),after=JSON.parse(row.after_json);
  return {id:row.id,kind:row.kind,at:row.at,actor:row.actor,action:row.action,before,after,ofEntry:row.of_entry??null,undone:undone.has(row.id),
   canUndo:row.action!=='undo'&&!undone.has(row.id)&&newest.get(row.kind)===row.id&&same(current[row.kind]??[],after)};
 });
}

const entryOf=(db,id,entry)=>{
 const row=Number.isSafeInteger(entry)?db.prepare('SELECT * FROM script_tag_log WHERE id=? AND script_id=?').get(entry,id):null;
 if(!row)throw fail('not_found',404);
 return row;
};

/**
 * 撤回: put a change's before back, while what it set is still what the script has.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{id:number,entry:number,actor:string,now:number}} input Script, the log entry, who.
 * @returns {{entry:number|null}} The new log entry.
 */
export function undoTagEntry(db,{id,entry,actor,now}){
 const row=entryOf(db,id,entry);
 if(!tagLog(db,id,{limit:200}).find(item=>item.id===row.id)?.canUndo)throw fail('superseded',409);
 return {entry:writeKind(db,{id,kind:row.kind,values:JSON.parse(row.before_json),actor,action:'undo',ofEntry:row.id,lock:true,now})};
}

/**
 * 恢复到这时: put what a change set back, whatever came after it.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{id:number,entry:number,actor:string,now:number}} input Script, the log entry, who.
 * @returns {{entry:number|null}} The new log entry (null when the script already has those values).
 */
export function restoreTagEntry(db,{id,entry,actor,now}){
 const row=entryOf(db,id,entry);
 return {entry:writeKind(db,{id,kind:row.kind,values:JSON.parse(row.after_json),actor,action:'restore',ofEntry:row.id,lock:true,now})};
}

/** How long the data station's figures for a script stay fresh before a page view reads them again. */
export const STATION_FRESH_MS=24*3600_000;

/**
 * Whether a script's station figures are missing or older than a day, and the work to read them from.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {number} id Script.
 * @param {number} now Time.
 * @returns {{workId:string,platform:string|null}|null} The work, or null when there is none or it is fresh.
 */
export function stationDue(db,id,now){
 const row=db.prepare('SELECT COALESCE(o.drama_work_id,s.work_id) work,COALESCE(o.drama_platform,s.platform) platform,o.heat_fetched_at at FROM scripts s LEFT JOIN script_origin o ON o.script_id=s.id WHERE s.id=?').get(id);
 if(!row?.work||!/^[A-Za-z0-9:_.-]{1,200}$/.test(row.work))return null;
 if(row.at&&now-Number(row.at)<STATION_FRESH_MS)return null;
 return {workId:row.work,platform:row.platform??(row.work.includes(':')?row.work.split(':')[0]:null)};
}

/**
 * Write what the data station knows of a script's drama: its rank and heat, the platform page as the video entry when
 * there is none yet, and its 题材 and 受众 as the system's guess. A work the station does not know still marks the read
 * time, so it is asked again only the next day.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{id:number,work:object|null,now:number}} input Script, the station work (`/api/works/:id` `work`) or null.
 * @returns {{heat:boolean,tags:boolean}} What changed.
 */
export function applyStationWork(db,{id,work,now,segments=null}){
 const current=db.prepare('SELECT video_url FROM script_origin WHERE script_id=?').get(id);
 if(!work||typeof work!=='object'){setOrigin(db,id,{heat_fetched_at:now},now);return {heat:false,tags:false};}
 const metric=Array.isArray(work.metrics)?work.metrics.find(item=>typeof item?.value==='number'&&/热/.test(item.label??''))??work.metrics.find(item=>typeof item?.value==='number'):null;
 const url=typeof work.sourceUrl==='string'&&/^https:\/\//.test(work.sourceUrl)&&work.sourceUrl.length<=2000?work.sourceUrl:null;
 setOrigin(db,id,{heat_rank:Number.isSafeInteger(work.rank)?work.rank:null,heat_value:metric?metric.value:null,heat_fetched_at:now,
  video_url:current?.video_url?undefined:url},now);
 const genre=Array.isArray(work.topics)?work.topics.map(topic=>topic?.label).filter(label=>typeof label==='string'):[];
 const tags=Array.isArray(work.tags)?work.tags.filter(tag=>typeof tag==='string'):[];
 // A Hongguo work's 男频 or 女频 and its 下沉 tags point to its 受众分组 too.
 const script=db.prepare('SELECT title FROM scripts WHERE id=?').get(id);
 const segment=segments?guessSegment(segments,{title:[script?.title,work.title].filter(Boolean).join(' '),tags:[...tags,...genre],category:work.category}):null;
 const changed=systemGuess(db,{id,tags:{genre,audience:guessAudience(work.platform,tags),...segment?{[SEGMENT_KIND]:[segment.segment]}:{}},now});
 return {heat:true,tags:changed};
}

/**
 * What the library's 组 and 标签 filters offer: every group a script was made in and every tag value, by name.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @returns {{groups:string[],tags:string[]}} Names, sorted.
 */
export function libraryOptions(db){
 const sort=list=>list.sort((a,b)=>a.localeCompare(b,'zh-CN'));
 return {groups:sort(db.prepare('SELECT DISTINCT group_name v FROM script_origin WHERE group_name IS NOT NULL').all().map(row=>row.v)),
  tags:sort(db.prepare('SELECT DISTINCT value v FROM script_tags').all().map(row=>row.v)).slice(0,300)};
}
