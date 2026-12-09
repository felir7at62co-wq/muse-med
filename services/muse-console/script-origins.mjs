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
 * - 来源, 做法, 上一版 and the station work (owner 11-30) are kept and logged the same way, one value each (`LINEAGE_KINDS`).
 *   A Muse inference (`infer`) is marked and never overwrites what a person set.
 * - 受众 is plain text (owner 11-30: 「受众直接写什么受众就可以了」). The 受众分组 ids an earlier build stored (甲 to 戊) are
 *   read once into 受众 by their names (`migrateSegments`) and are no longer written.
 */
import {setOrigin,CHOICES,SOURCES,METHOD_CODES,methodName,sourceFor} from './scripts.mjs';
import {guessSegment} from './segments.mjs';
import {categoryId} from './categories.mjs';

export {CHOICES};

/** Tag kinds, in the order pages show them. */
export const TAG_KINDS=['genre','audience','custom'];
/** Chinese name of each kind. */
export const TAG_KIND_LABELS={genre:'题材',audience:'受众',custom:'标签'};
/** The choice kinds, in the order pages show them. */
export const CHOICE_KINDS=Object.freeze(Object.keys(CHOICES));
/** Chinese name of each choice kind. */
export const CHOICE_LABELS=Object.freeze({release:'上线平台',license:'授权',category:'风格'});
/** The 受众分组 ids an earlier build stored; read by `migrateSegments` and shown in old log entries, never written. */
export const SEGMENT_KIND='segment';
/** Chinese name of the segment kind in old log entries. */
export const SEGMENT_LABEL='受众分组';
/**
 * 来源 (a key of SOURCES), 做法 (a name), 上一版 (`<script id>@<version>`, kept in the script row), the station work of a
 * first version (its work id, kept in the origin row) and the name of the drama a script was made from (`drama`, kept
 * there too).
 */
export const LINEAGE_KINDS=Object.freeze(['source','method','parent','work','drama']);
/** Chinese name of each lineage kind. */
export const LINEAGE_LABELS=Object.freeze({source:'来源',method:'做法',parent:'上一版',work:'原剧',drama:'原剧名'});
const WRITE_KINDS=[...TAG_KINDS,...CHOICE_KINDS,...LINEAGE_KINDS];
const ALL_KINDS=[...WRITE_KINDS,SEGMENT_KIND];
/**
 * The Chinese name of one stored value: a choice code's label, or the value itself for the free kinds.
 * @param {string} kind Tag or choice kind.
 * @param {string} value Stored value.
 * @returns {string} Label.
 */
export const valueLabel=(kind,value)=>kind==='source'?SOURCES[value]??value:kind==='parent'?value.replace(/^(\d+)@(\d*)$/,(_,id,version)=>'#'+id+(version?' v'+version:'')):CHOICES[kind]?.[value]??value;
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
 // A value Muse inferred rather than knew (shown 「Muse 推断」).
 if(!db.prepare('SELECT name FROM pragma_table_info(?)').all('script_tags').some(row=>row.name==='inferred'))db.exec('ALTER TABLE script_tags ADD COLUMN inferred INTEGER NOT NULL DEFAULT 0');
 const now=Date.now();
 backfillOrigins(db,now);
 migrateLineage(db,now);
 guessAll(db,now);
}

/**
 * Give every script that has no 来源 or 做法 yet, and never had one, what its old kind and platform tell (design 11-30 §7):
 * a transcription the 来源 of its platform, an import or an original its kind, a novel's 改编 without a parent the
 * novel's 来源, and 换梗, 改编 or 精修 their 做法. Nothing is guessed beyond that; old columns stay as they are.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {number} now Time.
 * @returns {number} Scripts filled.
 */
export function migrateLineage(db,now){
 const done=new Set(db.prepare("SELECT script_id FROM script_tag_log WHERE kind IN ('source','method') UNION SELECT script_id FROM script_tags WHERE kind IN ('source','method')").all().map(row=>row.script_id));
 let filled=0;
 for(const row of db.prepare('SELECT s.id,s.kind,s.parent_id,COALESCE(o.drama_platform,s.platform) platform,COALESCE(o.drama_work_id,s.work_id) work FROM scripts s LEFT JOIN script_origin o ON o.script_id=s.id').all()){
  if(done.has(row.id))continue;
  const source=sourceFor(row.kind,row.platform??(row.work?.includes(':')?row.work.split(':')[0]:null),!!row.parent_id),method=source?null:METHOD_CODES[row.kind]??null;
  if(source)writeKind(db,{id:row.id,kind:'source',values:[source],actor:SYSTEM,action:'migrate',now});
  if(method)writeKind(db,{id:row.id,kind:'method',values:[method],actor:SYSTEM,action:'migrate',now});
  if(source||method)filled++;
 }
 return filled;
}

/**
 * Put each 受众分组 a person or a hand-in chose into 受众 by its name, once per script, in front of the 受众 it has; the
 * system's own group guesses are left to `guessAll`, which now guesses 受众 by name. The old rows stay.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {number} now Time.
 * @param {ReturnType<import('./segments.mjs').loadSegments>} segments Audience groups, for their names.
 * @returns {number} Scripts changed.
 */
export function migrateSegments(db,now,segments){
 const done=new Set(db.prepare("SELECT script_id FROM script_tag_log WHERE kind='audience' AND action='migrate'").all().map(row=>row.script_id));
 let changed=0;
 for(const row of db.prepare('SELECT script_id,value,by FROM script_tags WHERE kind=? AND by<>?').all(SEGMENT_KIND,SYSTEM)){
  if(done.has(row.script_id))continue;
  const name=segments.segments.find(item=>item.id===row.value)?.name??row.value,before=valuesOf(db,row.script_id,'audience');
  if(before.includes(name))continue;
  if(writeKind(db,{id:row.script_id,kind:'audience',values:[name,...before].slice(0,TAG_MAX),actor:row.by,action:'migrate',lock:isLocked(db,row.script_id,SEGMENT_KIND),now}))changed++;
 }
 return changed;
}

/**
 * A 受众分组 id or name as the 受众 text it stands for.
 * @param {ReturnType<import('./segments.mjs').loadSegments>|null} segments Audience groups.
 * @param {string} value Id (甲) or name.
 * @returns {string} The name, or the value itself.
 */
export const audienceName=(segments,value)=>segments?.segments.find(item=>item.id===value||item.name===value)?.name??value;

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
 * Guess 受众 for every script (the data station adds 题材 when its work is read): with `segments`, by the name of the
 * audience group its titles and tags point to, else by platform. With `segments` the older 受众分组 choices are first
 * moved into 受众 (`migrateSegments`).
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {number} now Time.
 * @param {ReturnType<import('./segments.mjs').loadSegments>|null} [segments] Audience groups; null guesses by platform only.
 * @returns {number} Scripts whose tags changed.
 */
export function guessAll(db,now,segments=null){
 let changed=0;
 if(segments)migrateSegments(db,now,segments);
 for(const row of db.prepare('SELECT s.id,s.title,COALESCE(o.drama_platform,s.platform) platform,o.drama_title FROM scripts s LEFT JOIN script_origin o ON o.script_id=s.id').all()){
  // 受众 by name from the titles and the script's 题材, 受众 and custom tags (a Hongguo work's own tags join in when its
  // page reads the station), else by platform.
  const tags=segments?db.prepare("SELECT value FROM script_tags WHERE script_id=? AND kind IN ('genre','audience','custom')").all(row.id).map(item=>item.value):[];
  const guess=segments?guessSegment(segments,{title:[row.title,row.drama_title].filter(Boolean).join(' '),tags}):null;
  const audience=guess?[audienceName(segments,guess.segment)]:guessAudience(row.platform);
  if(audience.length&&systemGuess(db,{id:row.id,tags:{audience},now}))changed++;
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

// 上一版 lives in the script row, the work and the drama's name in the origin row; every other kind in script_tags.
const valuesOf=(db,id,kind)=>{
 if(kind==='parent'){const row=db.prepare('SELECT parent_id,parent_version FROM scripts WHERE id=?').get(id);return row?.parent_id?[`${row.parent_id}@${row.parent_version??''}`]:[];}
 if(kind==='work'){const row=db.prepare('SELECT drama_work_id FROM script_origin WHERE script_id=?').get(id);return row?.drama_work_id?[row.drama_work_id]:[];}
 if(kind==='drama'){const row=db.prepare('SELECT drama_title FROM script_origin WHERE script_id=?').get(id);return row?.drama_title?[row.drama_title]:[];}
 return db.prepare('SELECT value FROM script_tags WHERE script_id=? AND kind=? ORDER BY at,rowid').all(id,kind).map(row=>row.value);
};
const same=(a,b)=>a.length===b.length&&a.every(value=>b.includes(value));
const isLocked=(db,id,kind)=>!!db.prepare('SELECT 1 FROM script_tag_locks WHERE script_id=? AND kind=?').get(id,kind);

// Replace one kind's values, keeping who added and when for the values that stay, and log the change. Returns the log
// entry id, or null when nothing changed.
function writeKind(db,{id,kind,values,actor,action,ofEntry=null,lock=false,now}){
 const before=valuesOf(db,id,kind);
 if(lock)db.prepare('INSERT OR IGNORE INTO script_tag_locks(script_id,kind) VALUES(?,?)').run(id,kind);
 if(same(before,values))return null;
 const inferred=action==='infer'?1:0;
 if(kind==='parent'){
  const [parent,version]=values[0]?.split('@')??[];
  db.prepare('UPDATE scripts SET parent_id=?,parent_version=?,parent_inferred=? WHERE id=?').run(parent?Number(parent):null,version?Number(version):null,inferred,id);
 }else if(kind==='work'){
  const work=values[0]??null;
  setOrigin(db,id,{drama_platform:work?.includes(':')?work.split(':')[0]:undefined},now);
  db.prepare("UPDATE script_origin SET drama_work_id=?,heat_fetched_at=NULL,state=CASE WHEN ? IS NOT NULL OR drama_title IS NOT NULL THEN 'known' ELSE state END WHERE script_id=?").run(work,work,id);
 }else if(kind==='drama'){
  const title=values[0]??null;
  setOrigin(db,id,{},now);
  db.prepare("UPDATE script_origin SET drama_title=?,state=CASE WHEN ? IS NOT NULL OR drama_work_id IS NOT NULL THEN 'known' ELSE state END WHERE script_id=?").run(title,title,id);
 }else{
  const drop=db.prepare('DELETE FROM script_tags WHERE script_id=? AND kind=? AND value=?'),add=db.prepare('INSERT INTO script_tags(script_id,kind,value,by,at,inferred) VALUES(?,?,?,?,?,?)');
  for(const value of before)if(!values.includes(value))drop.run(id,kind,value);
  for(const value of values)if(!before.includes(value))add.run(id,kind,value,actor,now,inferred);
 }
 return Number(db.prepare('INSERT INTO script_tag_log(script_id,kind,at,actor,action,before_json,after_json,of_entry) VALUES(?,?,?,?,?,?,?,?)')
  .run(id,kind,now,actor,action,JSON.stringify(before),JSON.stringify(values),ofEntry).lastInsertRowid);
}

const scriptExists=(db,id)=>{if(!db.prepare('SELECT 1 FROM scripts WHERE id=?').get(id))throw fail('not_found',404);};
const kindOk=kind=>{if(!WRITE_KINDS.includes(kind))throw fail('invalid_kind');};
const one=values=>Array.isArray(values)?values.filter(value=>value!==''&&value!==null&&value!==undefined):values===null||values===undefined||values===''?[]:[values];
// A choice kind takes no value or one of its codes, a lineage kind no value or one of its own; the free kinds take cleaned tags.
function cleanFor(kind,values){
 if(LINEAGE_KINDS.includes(kind)){
  const list=one(values);
  if(list.length>1)throw fail('invalid_'+kind);
  if(!list.length)return [];
  const [value]=list;
  if(kind==='source'){if(!Object.hasOwn(SOURCES,value)||value==='video')throw fail('invalid_source');return [value];}
  if(kind==='method'){const name=methodName(value);if(!name)throw fail('invalid_method');return [name];}
  if(kind==='work'){if(typeof value!=='string'||!/^[A-Za-z0-9:_.-]{1,100}$/.test(value))throw fail('invalid_work');return [value];}
  if(kind==='drama'){const title=typeof value==='string'?value.normalize('NFC').trim():'';if(!title||title.length>200||/[\x00-\x1f\x7f]/.test(title))throw fail('invalid_drama');return [title];}
  // 上一版: {scriptId,version}, or `<id>@<version>` as the page's form and the log write it.
  const match=typeof value==='string'?/^(\d{1,9})@(\d{1,6})$/.exec(value.trim()):null;
  const parent=match?{scriptId:Number(match[1]),version:Number(match[2])}:value;
  if(!parent||typeof parent!=='object'||!Number.isSafeInteger(parent.scriptId)||!Number.isSafeInteger(parent.version))throw fail('invalid_parent');
  return [`${parent.scriptId}@${parent.version}`];
 }
 if(!CHOICES[kind])return cleanValues(values);
 // 风格 is written by its id or by a name Muse and people use (漫剧, AI剧, 真人剧; categories.mjs).
 const list=one(values).map(value=>kind==='category'?categoryId(value)??value:value);
 if(list.length>1||list.some(value=>!Object.hasOwn(CHOICES[kind],value)))throw fail(kind==='category'?'invalid_category':'invalid_choice');
 return list;
}
// A 上一版 must be a stored version of another script that was not itself made from this one.
function parentOk(db,id,value){
 if(!value)return;
 const [parent,version]=value.split('@').map(Number);
 if(parent===id||!db.prepare('SELECT 1 FROM script_versions WHERE script_id=? AND number=?').get(parent,version))throw fail('invalid_parent');
 const seen=new Set();let at=parent;
 while(at&&!seen.has(at)){if(at===id)throw fail('invalid_parent');seen.add(at);at=db.prepare('SELECT parent_id FROM scripts WHERE id=?').get(at)?.parent_id??null;}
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
 * One kind's value with who wrote it and whether Muse inferred it, for the lineage kinds kept in script_tags.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {number} id Script.
 * @param {'source'|'method'} kind Kind.
 * @returns {{value:string,by:string,inferred:boolean}|null} The value, or null.
 */
export function markOf(db,id,kind){
 const row=db.prepare('SELECT value,by,inferred FROM script_tags WHERE script_id=? AND kind=?').get(id,kind);
 return row?{value:row.value,by:row.by,inferred:!!row.inferred}:null;
}

/**
 * A person sets one kind of a script's tags, choices or lineage; from then on the system and Muse's inferences leave that
 * kind alone. With `infer` it is Muse's inference instead (owner 11-30: Muse fills 来源待补 and 上一版待补 daily, people
 * correct it): marked as inferred, nothing locked, and a kind a person set is left as it is.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{id:number,kind:string,values:unknown,actor:string,now:number,infer?:boolean}} input Script, kind, the values it should hold (for a choice or lineage kind one value, or none to clear it), who, and whether it is an inference.
 * @returns {{entry:number|null,values:string[],kept?:true}} The log entry (null when nothing changed), the values, and `kept` when an inference met a person's choice. Throws 400 `invalid_choice`, `invalid_source`, `invalid_method`, `invalid_parent` or `invalid_work` for a value its kind does not take.
 */
export function setTags(db,{id,kind,values,actor,now,infer=false}){
 scriptExists(db,id);kindOk(kind);
 const clean=cleanFor(kind,values);
 if(kind==='parent')parentOk(db,id,clean[0]);
 if(infer&&isLocked(db,id,kind))return {entry:null,values:valuesOf(db,id,kind),kept:true};
 // The 来源 · 做法 form sends all four lineage kinds; only the ones a person changed stop Muse's inferences.
 const lock=!infer&&(!LINEAGE_KINDS.includes(kind)||!same(valuesOf(db,id,kind),clean));
 return {entry:writeKind(db,{id,kind,values:clean,actor,action:infer?'infer':'set',lock,now}),values:clean};
}

/**
 * The values one kind would hold after `setTags`, checked the same way and without writing.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{id:number,kind:string,values:unknown}} input Script, kind (a tag, choice or lineage kind) and the values.
 * @returns {{before:string[],after:string[]}} What the kind holds now and what it would hold. Throws what `setTags` throws.
 */
export function checkTags(db,{id,kind,values}){
 scriptExists(db,id);kindOk(kind);
 const after=cleanFor(kind,values);
 if(kind==='parent')parentOk(db,id,after[0]);
 return {before:valuesOf(db,id,kind),after};
}

/**
 * 来源 and 做法 of a new script Muse handed in (scripts.mjs `handIn` `lineage`), as the account's.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{id:number,lineage:{source:string|null,method:string|null}|null,actor:string,now:number}} input Script, what `handIn` returned, who.
 * @returns {void}
 */
export function handInLineage(db,{id,lineage,actor,now}){
 if(!lineage)return;
 for(const kind of ['source','method'])if(lineage[kind])writeKind(db,{id,kind,values:[lineage[kind]],actor,action:'hand_in',now});
}

/**
 * Tags Muse brings with a hand-in, recorded as the account's. They do not lock the kind: Muse is guessing too, but the
 * system still never overwrites them, since they are not its own.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * An older Muse's 受众分组 `segment` (an id such as 甲, or a name) is put in front of 受众 by its name.
 * @param {{id:number,tags:unknown,actor:string,now:number,segments?:object|null}} input Script, `{genre?,audience?,custom?}` lists and `{release?,license?}` codes (null clears), who, and the audience groups.
 * @returns {number} Kinds changed.
 */
export function handInTags(db,{id,tags,actor,now,segments=null}){
 if(tags===undefined||tags===null)return 0;
 if(typeof tags!=='object'||Array.isArray(tags)||Object.keys(tags).some(kind=>![...TAG_KINDS,...CHOICE_KINDS,SEGMENT_KIND].includes(kind)))throw fail('invalid_tags');
 const {[SEGMENT_KIND]:segment,...rest}=tags;
 const named=one(segment).filter(value=>typeof value==='string').map(value=>audienceName(segments,value));
 if(named.length)rest.audience=[...new Set([...named,...Array.isArray(rest.audience)?rest.audience:valuesOf(db,id,'audience')])].slice(0,TAG_MAX);
 const clean=Object.fromEntries(Object.entries(rest).map(([kind,values])=>[kind,cleanFor(kind,values)]));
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
  if(!TAG_KINDS.includes(kind)||kind==='custom'||isLocked(db,id,kind))continue;
  if(db.prepare('SELECT 1 FROM script_tags WHERE script_id=? AND kind=? AND by<>?').get(id,kind,SYSTEM))continue;
  let clean;try{clean=cleanValues(values).slice(0,6);}catch{continue;}
  if(!clean.length&&!valuesOf(db,id,kind).length)continue;
  if(writeKind(db,{id,kind,values:clean,actor:SYSTEM,action:'guess',now}))changed=true;
 }
 return changed;
}

/**
 * Give a script its 风格 when nobody has: a value a person, Muse's hand-in or a transcription folder wrote, and a kind a person
 * changed (even to empty), stay as they are. `action` says why it is written: `default` (the configured 默认风格, by the
 * system), `folder` (a transcription or import description named it, by the Bot or import that wrote it) or `decide`
 * (the owner's decision, `lock` so that nothing else writes it).
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{id:number,value:string,actor:string,action:'default'|'folder'|'decide',lock?:boolean,now:number}} input Script, the 大类 id, who is named in the record, why, and the time.
 * @returns {boolean} Whether it was written.
 */
export function fillCategory(db,{id,value,actor,action,lock=false,now}){
 if(!Object.hasOwn(CHOICES.category,value)||!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='script_tags'").get())return false;
 if(isLocked(db,id,'category')||valuesOf(db,id,'category').length)return false;
 return writeKind(db,{id,kind:'category',values:[value],actor,action,lock,now})!==null;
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
 const changed=systemGuess(db,{id,tags:{genre,audience:segment?[audienceName(segments,segment.segment)]:guessAudience(work.platform,tags)},now});
 return {heat:true,tags:changed};
}

/**
 * What the library's filters offer: every group a script was made in, every 题材 and 标签 value, every 做法 in use (the
 * three named ones first), and the common 受众 followed by every other 受众 written.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{audiences?:string[]}} [options] The common 受众, in the order to offer them.
 * @returns {{groups:string[],tags:string[],methods:string[],audiences:string[]}} Names.
 */
export function libraryOptions(db,{audiences=[]}={}){
 const sort=list=>list.sort((a,b)=>a.localeCompare(b,'zh-CN'));
 const values=kinds=>db.prepare(`SELECT DISTINCT value v FROM script_tags WHERE kind IN (${kinds.map(()=>'?').join(',')})`).all(...kinds).map(row=>row.v);
 return {groups:sort(db.prepare('SELECT DISTINCT group_name v FROM script_origin WHERE group_name IS NOT NULL').all().map(row=>row.v)),
  tags:sort(values(['genre','custom'])).slice(0,300),
  methods:[...new Set([...Object.values(METHOD_CODES),...sort(values(['method']))])].slice(0,100),
  audiences:[...new Set([...audiences,...sort(values(['audience']))])].slice(0,100)};
}
