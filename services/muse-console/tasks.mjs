/**
 * The task table (任务表, mockup 第九版 tasks.html): one row per drama and visual style, three sets of tags people
 * define (分表, 风格, 小说版权; a row has one 分表 and one 风格, and any number of 小说版权 as Feishu's multi-select,
 * owner 12-11), and an append-only change log with undo and restore (plan: 任务表-标签和历史-一页.md).
 *
 * Every change runs in one transaction that first appends to `task_log` and then changes `tasks` or `task_tags`, so
 * the log replayed from empty gives the current tables. The log is never changed or deleted: an undo or a restore is a
 * new batch that names the batches it refers to. One save is one batch. Rows and tags are never deleted either; they
 * carry `deleted_at`, so a log entry can always name what it changed. Each row and tag has a `version`; a save made
 * against another version is refused (409) so two people never overwrite each other unseen.
 *
 * Actions decide who may change the table and supply the organization check for assigning crew.
 * Stages are computed by the system from the script library and the generation records (`refreshStages`) and logged
 * with `via` 'system'; they cannot be undone.
 */
import {transaction} from './state.mjs';

/** The three tag sets and their names. */
export const TAG_SETS={sheet:'分表',style:'风格',rights:'小说版权'};
/** The eight tag colours (html.mjs `chip`). */
export const TAG_COLORS=['gray','blue','teal','green','olive','orange','red','rose'];
/** Stages, computed: 待排, 剧本, 资产, 出片, 交付. */
export const STAGES=['待排','剧本','资产','出片','交付'];
/** Editable fields and their names in the log. */
export const FIELDS={title:'剧名',rename:'审核改名',note:'备注',novel:'原剧参考',episodes:'剧集',editor:'编辑',gens:'生成',asset:'资产师',group:'组别',week:'制作周',start:'开工',due:'交付日',
 style:'风格',rights:'小说版权',sheet:'分表',script:'剧本',project:'项目',delivered:'交付'};
// The tags a new table starts with, from the mockup; people change them afterwards.
const SEED_TAGS={sheet:[['仿真人','gray'],['IP剧','blue'],['推文','rose'],['技术测试','olive']],style:[['真人','gray'],['3D 漫','teal'],['2D 国风','olive'],['推文','rose']],
 rights:[['女频','rose'],['男频','teal'],['爆款迭代','gray'],['不上抖端','red'],['自家剧','blue'],['待确认版权','orange']]};
// 小说版权 tags the Feishu sheet uses that a table made before 12-11 lacks; added once, so a tag someone deletes stays deleted.
const LATER_TAGS={rights:[['女频','rose'],['男频','teal']]};
const COLUMNS={title:'title',rename:'rename',note:'note',novel:'novel',episodes:'episodes',editor:'editor',gens:'gens_json',asset:'asset',group:'group_lead',week:'week',start:'start',due:'due',
 style:'style_tag',rights:'rights_json',sheet:'sheet_tag',script:'script_id',project:'project',delivered:'delivered'};
const TEXT_MAX={title:200,rename:200,note:500,novel:200,project:100};
/** Fields that hold a list compared as a set: 生成 (people) and 小说版权 (tags). */
const LIST_FIELDS=new Set(['gens','rights']);
// A list field's value; a 小说版权 logged before it took several tags is one id or null.
const listOf=value=>Array.isArray(value)?value:value===null||value===undefined||value===''?[]:[value];
const ACCOUNT=/^[A-Za-z0-9_-]{1,64}$/;
const DAY_MS=86_400_000;

/**
 * Create the task tables and, on first creation, the starting tags.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {void}
 */
export function tasksSchema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS task_tags(id INTEGER PRIMARY KEY,set_name TEXT NOT NULL,name TEXT NOT NULL,color TEXT NOT NULL,position INTEGER NOT NULL,deleted_at INTEGER,version INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY,title TEXT NOT NULL DEFAULT '',rename TEXT NOT NULL DEFAULT '',note TEXT NOT NULL DEFAULT '',novel TEXT NOT NULL DEFAULT '',episodes INTEGER,
   editor TEXT,gens_json TEXT NOT NULL DEFAULT '[]',asset TEXT,group_lead TEXT,week TEXT,start TEXT,due TEXT,style_tag INTEGER,rights_tag INTEGER,rights_json TEXT NOT NULL DEFAULT '[]',sheet_tag INTEGER,script_id INTEGER,project TEXT NOT NULL DEFAULT '',
   delivered INTEGER NOT NULL DEFAULT 0,stage INTEGER,created_at INTEGER NOT NULL,created_by TEXT,via TEXT NOT NULL DEFAULT 'web',deleted_at INTEGER,version INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS task_log(seq INTEGER PRIMARY KEY AUTOINCREMENT,batch INTEGER NOT NULL,at INTEGER NOT NULL,actor TEXT,via TEXT NOT NULL,task_id INTEGER,tag_set TEXT,kind TEXT NOT NULL,
   field TEXT,before_json TEXT,after_json TEXT,note TEXT,refs_json TEXT);
  CREATE INDEX IF NOT EXISTS task_log_batch ON task_log(batch);
  CREATE INDEX IF NOT EXISTS task_log_task ON task_log(task_id,seq);
  CREATE TABLE IF NOT EXISTS task_groups(lead TEXT PRIMARY KEY,name TEXT NOT NULL,set_by TEXT,set_at INTEGER);`);
 // A table from before 12-11 kept one 小说版权 in rights_tag; the column stays, read no more.
 if(!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get('tasks','rights_json')){
  db.exec("ALTER TABLE tasks ADD COLUMN rights_json TEXT NOT NULL DEFAULT '[]'");
  db.exec("UPDATE tasks SET rights_json='['||rights_tag||']' WHERE rights_tag IS NOT NULL");
 }
 const insert=db.prepare('INSERT INTO task_tags(set_name,name,color,position) VALUES(?,?,?,?)');
 if(!db.prepare('SELECT 1 FROM task_tags LIMIT 1').get()){
  for(const [set,tags] of Object.entries(SEED_TAGS))tags.forEach(([name,color],index)=>insert.run(set,name,color,index));
 }else{
  for(const [set,tags] of Object.entries(LATER_TAGS))tags.forEach(([name,color],index)=>{
   if(db.prepare('SELECT 1 FROM task_tags WHERE set_name=? AND name=?').get(set,name))return;
   db.prepare('UPDATE task_tags SET position=position+1 WHERE set_name=? AND position>=?').run(set,index);
   insert.run(set,name,color,index);
  });
 }
}

const fail=(code,status,extra={})=>Object.assign(Error(code),{status,...extra});
const parse=text=>{if(text===null||text===undefined)return null;try{return JSON.parse(text);}catch{return null;}};
/** One written form of a tag name for uniqueness: NFKC, trimmed, inner spaces folded, lower case. */
const tagKey=name=>String(name??'').normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
const isDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;

/**
 * A task row as pages and the log use it.
 * @param {object} row Database row.
 * @returns {object} Task.
 */
function taskOf(row){
 return {id:row.id,title:row.title,rename:row.rename,note:row.note,novel:row.novel,episodes:row.episodes,editor:row.editor,gens:parse(row.gens_json)??[],asset:row.asset,group:row.group_lead,
  week:row.week,start:row.start,due:row.due,style:row.style_tag,rights:listOf(parse(row.rights_json)),sheet:row.sheet_tag,script:row.script_id,project:row.project,delivered:!!row.delivered,stage:row.stage,
  createdAt:row.created_at,createdBy:row.created_by,via:row.via,deletedAt:row.deleted_at,version:row.version};
}
const valueOf=(task,field)=>LIST_FIELDS.has(field)?[...task[field]]:task[field]??(field==='delivered'?false:TEXT_MAX[field]?'':null);
/** Whether two values of a field are the same; 生成 and 小说版权 are compared as sets. */
const same=(field,a,b)=>LIST_FIELDS.has(field)?listOf(a).map(String).sort().join('|')===listOf(b).map(String).sort().join('|'):JSON.stringify(a??null)===JSON.stringify(b??null);
const stored=(field,value)=>LIST_FIELDS.has(field)?JSON.stringify(listOf(value)):field==='delivered'?(value?1:0):value;
function checkAssignees(field,before,after,isDisabled){
 if(!isDisabled)return;
 const added=field==='gens'?(after??[]).filter(id=>!(before??[]).includes(id)):field==='editor'||field==='asset'?[after]:[];
 if(added.some(id=>id&&isDisabled(id)))throw fail('assignee_disabled',409);
}

/**
 * Check and normalise one field value from a form or the interface.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {string} field Field name (FIELDS).
 * @param {unknown} value Raw value: text, a number, an account id, a list of account ids, a date, a tag id.
 * @param {{isPerson?:(id:string)=>boolean,isLead?:(id:string)=>boolean}} checks Who counts as a person and as a lead.
 * @returns {unknown} The value to store; throws 400 `invalid_<field>` when it is not acceptable.
 */
export function cleanValue(db,field,value,{isPerson=()=>true,isLead=()=>true}={}){
 const bad=()=>{throw fail('invalid_'+field,400);};
 if(TEXT_MAX[field]){const text=String(value??'').replace(/[\x00-\x1f\x7f]/g,' ').trim();if([...text].length>TEXT_MAX[field])bad();if(field==='title'&&!text)bad();return text;}
 if(field==='episodes'){if(value===''||value===null||value===undefined)return null;const n=Number(value);if(!Number.isInteger(n)||n<0||n>10000)bad();return n;}
 if(field==='editor'||field==='asset'){if(value===''||value===null||value===undefined)return null;if(!ACCOUNT.test(String(value))||!isPerson(String(value)))bad();return String(value);}
 if(field==='group'){if(value===''||value===null||value===undefined)return null;if(!ACCOUNT.test(String(value))||!isLead(String(value)))bad();return String(value);}
 if(field==='gens'){const list=[...new Set((Array.isArray(value)?value:[value]).filter(item=>item!==''&&item!==null&&item!==undefined).map(String))];if(list.length>20||list.some(id=>!ACCOUNT.test(id)||!isPerson(id)))bad();return list;}
 if(field==='week'){if(!value)return null;if(!isDate(value)||new Date(value+'T00:00:00Z').getUTCDay()!==1)bad();return value;}
 if(field==='start'||field==='due'){if(!value)return null;if(!isDate(value)||value<'2020-01-01'||value>'2100-12-31')bad();return value;}
 const liveTag=id=>Number.isSafeInteger(id)&&!!db.prepare('SELECT 1 FROM task_tags WHERE id=? AND set_name=? AND deleted_at IS NULL').get(id,field);
 if(field==='rights'){const list=[...new Set((Array.isArray(value)?value:[value]).filter(item=>item!==''&&item!==null&&item!==undefined).map(Number))];if(list.length>20||!list.every(liveTag))bad();return list;}
 if(field==='style'||field==='sheet'){
  if(value===''||value===null||value===undefined)return null;const id=Number(value);
  if(!liveTag(id))bad();return id;
 }
 if(field==='script'){if(value===''||value===null||value===undefined)return null;const id=Number(value);if(!Number.isSafeInteger(id)||!db.prepare('SELECT 1 FROM scripts WHERE id=?').get(id))bad();return id;}
 if(field==='delivered')return value===true||value==='1'||value==='on';
 throw fail('invalid_field',400);
}

// ---- reading ----

/**
 * Every row, or only the live ones.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{deleted?:boolean}} [options] Whether deleted rows are included.
 * @returns {object[]} Tasks, oldest first.
 */
export function allTasks(db,{deleted=false}={}){
 return db.prepare(`SELECT * FROM tasks${deleted?'':' WHERE deleted_at IS NULL'} ORDER BY id`).all().map(taskOf);
}
/**
 * One row, deleted or not.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {number} id Row.
 * @returns {object|null} Task.
 */
export function getTask(db,id){const row=db.prepare('SELECT * FROM tasks WHERE id=?').get(Number(id));return row?taskOf(row):null;}

/**
 * The tag sets in their order (live tags), and every tag by id (deleted ones too, so old log entries can name them).
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {{sets:Record<string,{id:number,name:string,color:string,position:number,version:number}[]>,byId:Map<number,{id:number,set:string,name:string,color:string,deleted:boolean,version:number}>}} Tags.
 */
export function tagsOf(db){
 const sets=Object.fromEntries(Object.keys(TAG_SETS).map(set=>[set,[]])),byId=new Map();
 for(const row of db.prepare('SELECT * FROM task_tags ORDER BY set_name,position,id').all()){
  const tag={id:row.id,set:row.set_name,name:row.name,color:row.color,position:row.position,deleted:row.deleted_at!==null,version:row.version};
  byId.set(tag.id,tag);
  if(!tag.deleted&&Object.hasOwn(sets,tag.set))sets[tag.set].push(tag);
 }
 return {sets,byId};
}

/**
 * Group names by lead: the stored name, else 「<lead's name>组」.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {string[]} leads Leads.
 * @param {(id:string)=>string} nameOf Names.
 * @returns {Map<string,string>} Names by lead.
 */
export function groupNames(db,leads,nameOf){
 const stored=new Map(db.prepare('SELECT lead,name FROM task_groups').all().map(row=>[row.lead,row.name]));
 return new Map(leads.map(lead=>[lead,stored.get(lead)??nameOf(lead).replace(/^账号 .*/,'未命名')+'组']));
}

// ---- writing ----

const nextBatch=db=>Number(db.prepare('SELECT coalesce(max(batch),0)+1 n FROM task_log').get().n);
const writeLog=(db,{batch,at,actor,via,task=null,set=null,kind,field=null,before,after,note=null,refs=null})=>db.prepare('INSERT INTO task_log(batch,at,actor,via,task_id,tag_set,kind,field,before_json,after_json,note,refs_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
 .run(batch,at,actor,via,task,set,kind,field,before===undefined?null:JSON.stringify(before),after===undefined?null:JSON.stringify(after),note,refs?JSON.stringify(refs):null);
const setColumn=(db,id,field,value,bump=true)=>db.prepare(`UPDATE tasks SET ${COLUMNS[field]}=?${bump?',version=version+1':''} WHERE id=?`).run(stored(field,value),id);

/**
 * Add a row. `fields` are checked with `cleanValue`; a title is required. With `checks.isDisabled`, a stopped crew member
 * refuses the whole creation with 409 `assignee_disabled`.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{actor:string,via?:'web'|'muse',fields:object,now:number,checks?:object,from?:number|null}} input Who adds it, from where, the fields, the time, the value checks, and the row it repeats in another style (同一份剧本再做一个风格).
 * @returns {{id:number,batch:number}} The new row and its log batch.
 */
export function createTask(db,{actor,via='web',fields,now,checks={},from=null}){
 const clean=Object.fromEntries(Object.entries(fields).filter(([field])=>FIELDS[field]).map(([field,value])=>[field,cleanValue(db,field,value,checks)]));
 if(!clean.title)throw fail('invalid_title',400);
 if(clean.start&&clean.due&&clean.due<clean.start)throw fail('invalid_due',400);
 return transaction(db,()=>{
  for(const [field,value] of Object.entries(clean))checkAssignees(field,null,value,checks.isDisabled);
  const columns=Object.keys(clean).map(field=>COLUMNS[field]);
  const run=db.prepare(`INSERT INTO tasks(${[...columns,'created_at','created_by','via'].join(',')}) VALUES(${[...columns,'a','b','c'].map(()=>'?').join(',')})`)
   .run(...Object.entries(clean).map(([field,value])=>stored(field,value)),now,actor,via);
  const id=Number(run.lastInsertRowid),batch=nextBatch(db);
  writeLog(db,{batch,at:now,actor,via,task:id,kind:'new',after:{...clean,...from?{from}:{}}});
  return {id,batch};
 });
}

/**
 * Save some fields of a row against the version the editor saw. With `checks.isDisabled`, adding a stopped crew member
 * refuses the whole save with 409 `assignee_disabled`. Unchanged fields are left out of the log.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{id:number,version:number,actor:string,via?:'web'|'muse',changes:object,now:number,checks?:object}} input Row, version seen, who, from where, the new values and the value checks.
 * @returns {{changed:string[],batch:number|null,version:number}} Fields that changed, their batch and the row's version afterwards.
 */
export function saveTask(db,{id,version,actor,via='web',changes,now,checks={}}){
 const clean=Object.fromEntries(Object.entries(changes).filter(([field])=>FIELDS[field]).map(([field,value])=>[field,cleanValue(db,field,value,checks)]));
 return transaction(db,()=>{
  const task=getTask(db,id);
  if(!task||task.deletedAt)throw fail('task_not_found',404);
  if(task.version!==version)throw fail('version_changed',409,{task});
  const start=Object.hasOwn(clean,'start')?clean.start:task.start,due=Object.hasOwn(clean,'due')?clean.due:task.due;
  if(start&&due&&due<start)throw fail('invalid_due',400);
  const changed=Object.entries(clean).filter(([field,value])=>!same(field,valueOf(task,field),value));
  if(!changed.length)return {changed:[],batch:null,version:task.version};
  for(const [field,value] of changed)checkAssignees(field,valueOf(task,field),value,checks.isDisabled);
  const batch=nextBatch(db);
  for(const [field,value] of changed){writeLog(db,{batch,at:now,actor,via,task:id,kind:'set',field,before:valueOf(task,field),after:value});setColumn(db,id,field,value,false);}
  db.prepare('UPDATE tasks SET version=version+1 WHERE id=?').run(id);
  return {changed:changed.map(([field])=>field),batch,version:task.version+1};
 });
}

/**
 * Delete a row (it stays, marked deleted, so the log keeps naming it and an undo brings it back).
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{id:number,actor:string,now:number}} input Row, who and when.
 * @returns {{batch:number}} Log batch.
 */
export function deleteTask(db,{id,actor,now}){
 return transaction(db,()=>{
  const task=getTask(db,id);
  if(!task||task.deletedAt)throw fail('task_not_found',404);
  const batch=nextBatch(db);
  writeLog(db,{batch,at:now,actor,via:'web',task:id,kind:'gone'});
  db.prepare('UPDATE tasks SET deleted_at=?,version=version+1 WHERE id=?').run(now,id);
  return {batch};
 });
}

/**
 * Take an account off every live row, when the account stops using the console: 编辑 and 资产师 are cleared and 生成
 * drops the account. The group, stage, title and dates are left as they are, and every row stays (nothing is marked
 * deleted). Each row's cleared fields are one `set` batch written as the system with the reason, so the change is in
 * the log but cannot be undone by hand; the row's version goes up as after any save.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{account:string,now:number,actor:string}} input The account, when, and who acts (`'system'`).
 * @returns {{task:number,fields:string[],removed:{editor?:string,gens?:string[],asset?:string},batch:number}[]} Rows
 * that changed; empty when the account was on none.
 */
export function unassignTasksOf(db,{account,now,actor}){
 return transaction(db,()=>{
  const changed=[];
  for(const task of allTasks(db)){
   const gens=task.gens.includes(account)?task.gens.filter(id=>id!==account):null,fields=[],removed={};
   if(task.editor===account){fields.push('editor');removed.editor=task.editor;}
   if(gens){fields.push('gens');removed.gens=[...task.gens];}
   if(task.asset===account){fields.push('asset');removed.asset=task.asset;}
   if(!fields.length)continue;
   const batch=nextBatch(db);
   for(const field of fields){
    const after=field==='gens'?gens:null;
    writeLog(db,{batch,at:now,actor,via:'system',task:task.id,kind:'set',field,before:valueOf(task,field),after,note:'账号停用，退回组里'});
    setColumn(db,task.id,field,after,false);
   }
   db.prepare('UPDATE tasks SET version=version+1 WHERE id=?').run(task.id);
   changed.push({task:task.id,fields,removed,batch});
  }
  return changed;
 });
}

const liveTag=(db,id)=>db.prepare('SELECT * FROM task_tags WHERE id=?').get(id)??null;
// The 小说版权 lists that hold a tag, deleted rows too, by row.
const listsWith=(db,id)=>Object.fromEntries(db.prepare("SELECT id,rights_json v FROM tasks WHERE EXISTS(SELECT 1 FROM json_each(tasks.rights_json) WHERE value=?) ORDER BY id").all(id).map(row=>[row.id,listOf(parse(row.v))]));
const setList=(db,id,list)=>db.prepare('UPDATE tasks SET rights_json=? WHERE id=?').run(JSON.stringify([...new Set(list.filter(item=>item!==null&&item!==undefined))]),id);
function tagNameFree(db,set,name,except=null){
 const key=tagKey(name);
 return !db.prepare('SELECT name,id FROM task_tags WHERE set_name=? AND deleted_at IS NULL').all(set).some(row=>row.id!==except&&tagKey(row.name)===key);
}
const cleanTagName=name=>{const text=String(name??'').replace(/[\x00-\x1f\x7f]/g,' ').trim().replace(/\s+/g,' ');if(!text||[...text].length>20)throw fail('invalid_tag_name',400);return text;};
const order=(db,set)=>db.prepare('SELECT id FROM task_tags WHERE set_name=? AND deleted_at IS NULL ORDER BY position,id').all(set).map(row=>row.id);
const setOrder=(db,set,ids)=>{const update=db.prepare('UPDATE task_tags SET position=? WHERE id=?');ids.forEach((id,index)=>update.run(index,id));};

/**
 * Add a tag at the end of its set.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{set:string,name:string,color:string,actor:string,now:number}} input Set, name (1–20 characters, unique in the set), colour, who and when.
 * @returns {{id:number,batch:number}} The tag and its log batch.
 */
export function addTag(db,{set,name,color,actor,now}){
 if(!Object.hasOwn(TAG_SETS,set))throw fail('invalid_set',400);
 const text=cleanTagName(name);
 if(!TAG_COLORS.includes(color))throw fail('invalid_color',400);
 return transaction(db,()=>{
  if(!tagNameFree(db,set,text))throw fail('tag_exists',409);
  const position=order(db,set).length;
  const id=Number(db.prepare('INSERT INTO task_tags(set_name,name,color,position) VALUES(?,?,?,?)').run(set,text,color,position).lastInsertRowid),batch=nextBatch(db);
  writeLog(db,{batch,at:now,actor,via:'web',set,kind:'tag+',after:{id,name:text,color,position}});
  return {id,batch};
 });
}

/**
 * Rename a tag; every row with it shows the new name.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{id:number,name:string,actor:string,now:number}} input Tag, new name, who and when.
 * @returns {{batch:number|null}} Log batch, or null when the name did not change.
 */
export function renameTag(db,{id,name,actor,now}){
 const text=cleanTagName(name);
 return transaction(db,()=>{
  const tag=liveTag(db,id);if(!tag||tag.deleted_at!==null)throw fail('tag_not_found',404);
  if(tag.name===text)return {batch:null};
  if(!tagNameFree(db,tag.set_name,text,tag.id))throw fail('tag_exists',409);
  const batch=nextBatch(db);
  writeLog(db,{batch,at:now,actor,via:'web',set:tag.set_name,kind:'tagname',before:{id,name:tag.name},after:{id,name:text}});
  db.prepare('UPDATE task_tags SET name=?,version=version+1 WHERE id=?').run(text,id);
  return {batch};
 });
}

/**
 * Change a tag's colour.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{id:number,color:string,actor:string,now:number}} input Tag, colour, who and when.
 * @returns {{batch:number|null}} Log batch, or null when the colour did not change.
 */
export function colorTag(db,{id,color,actor,now}){
 if(!TAG_COLORS.includes(color))throw fail('invalid_color',400);
 return transaction(db,()=>{
  const tag=liveTag(db,id);if(!tag||tag.deleted_at!==null)throw fail('tag_not_found',404);
  if(tag.color===color)return {batch:null};
  const batch=nextBatch(db);
  writeLog(db,{batch,at:now,actor,via:'web',set:tag.set_name,kind:'tagcolor',before:{id,color:tag.color},after:{id,color}});
  db.prepare('UPDATE task_tags SET color=?,version=version+1 WHERE id=?').run(color,id);
  return {batch};
 });
}

/**
 * Move a tag to another place in its set.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{id:number,to:number,actor:string,now:number}} input Tag, its new index, who and when.
 * @returns {{batch:number|null}} Log batch, or null when the order did not change.
 */
export function moveTag(db,{id,to,actor,now}){
 return transaction(db,()=>{
  const tag=liveTag(db,id);if(!tag||tag.deleted_at!==null)throw fail('tag_not_found',404);
  const before=order(db,tag.set_name),after=before.filter(item=>item!==id);
  after.splice(Math.max(0,Math.min(Number(to)||0,after.length)),0,id);
  if(after.join('|')===before.join('|'))return {batch:null};
  const batch=nextBatch(db);
  writeLog(db,{batch,at:now,actor,via:'web',set:tag.set_name,kind:'tagorder',before,after});
  setOrder(db,tag.set_name,after);
  return {batch};
 });
}

/**
 * Delete a tag; the rows with it get `to` (another tag of the set, or nothing).
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{id:number,to:number|null,actor:string,now:number}} input Tag, the tag its rows get instead, who and when.
 * @returns {{batch:number,moved:number[]}} Log batch and the rows that changed.
 */
export function dropTag(db,{id,to=null,actor,now}){
 return transaction(db,()=>{
  const tag=liveTag(db,id);if(!tag||tag.deleted_at!==null)throw fail('tag_not_found',404);
  const target=to===null||to===undefined||to===''?null:Number(to);
  if(target!==null&&(target===id||!db.prepare('SELECT 1 FROM task_tags WHERE id=? AND set_name=? AND deleted_at IS NULL').get(target,tag.set_name)))throw fail('invalid_tag',400);
  const column=COLUMNS[tag.set_name],batch=nextBatch(db);
  if(tag.set_name==='rights'){
   // A row's list loses the tag, or has the other in its place; `was` keeps each list as it stood, for an undo.
   const was=listsWith(db,id),moved=Object.keys(was).map(Number);
   writeLog(db,{batch,at:now,actor,via:'web',set:tag.set_name,kind:'tag-',before:{id,name:tag.name,color:tag.color,position:tag.position},after:{to:target,moved,was}});
   db.prepare('UPDATE task_tags SET deleted_at=?,version=version+1 WHERE id=?').run(now,id);
   for(const [row,list] of Object.entries(was))setList(db,Number(row),list.map(item=>item===id?target:item));
   setOrder(db,tag.set_name,order(db,tag.set_name));
   return {batch,moved};
  }
  const moved=db.prepare(`SELECT id FROM tasks WHERE ${column}=? ORDER BY id`).all(id).map(row=>row.id);
  writeLog(db,{batch,at:now,actor,via:'web',set:tag.set_name,kind:'tag-',before:{id,name:tag.name,color:tag.color,position:tag.position},after:{to:target,moved}});
  db.prepare('UPDATE task_tags SET deleted_at=?,version=version+1 WHERE id=?').run(now,id);
  if(moved.length)db.prepare(`UPDATE tasks SET ${column}=? WHERE ${column}=?`).run(target,id);
  setOrder(db,tag.set_name,order(db,tag.set_name));
  return {batch,moved};
 });
}

/**
 * Rename a group (shown in the task table and its filters).
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{lead:string,name:string,actor:string,now:number}} input Group lead, name (1–20 characters), who and when.
 * @returns {void}
 */
export function nameGroup(db,{lead,name,actor,now}){
 const text=cleanTagName(name);
 db.prepare('INSERT INTO task_groups(lead,name,set_by,set_at) VALUES(?,?,?,?) ON CONFLICT(lead) DO UPDATE SET name=excluded.name,set_by=excluded.set_by,set_at=excluded.set_at').run(lead,text,actor,now);
}

// ---- the log: liveness, undo and restore ----

const rowOf=entry=>({...entry,before:parse(entry.before_json),after:parse(entry.after_json),refs:parse(entry.refs_json)??[]});
/** Every log row of some batches, oldest first. */
const batchRows=(db,batches)=>batches.length?db.prepare(`SELECT * FROM task_log WHERE batch IN (${batches.map(()=>'?').join(',')}) ORDER BY seq`).all(...batches).map(rowOf):[];
const tagRow=(db,id)=>db.prepare('SELECT * FROM task_tags WHERE id=?').get(id)??null;
const setSnapshot=(db,set)=>({tags:db.prepare('SELECT id,name,color,position,deleted_at IS NOT NULL deleted FROM task_tags WHERE set_name=? ORDER BY id').all(set).map(row=>({id:row.id,name:row.name,color:row.color,position:row.position,deleted:!!row.deleted})),
 values:Object.fromEntries(db.prepare(`SELECT id,${COLUMNS[set]} v FROM tasks ORDER BY id`).all().map(row=>[row.id,row.v??null]))});
const equalJson=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

/**
 * Whether one logged change still holds, so undoing it changes something: a later change of the same thing by
 * someone else takes it out of this entry's undo.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {object} change Log row (with parsed `before` and `after`).
 * @returns {boolean} Whether it is live.
 */
export function isLive(db,change,batches=[]){
 switch(change.kind){
  case 'set':{
   const task=getTask(db,change.task_id);if(!task||task.deletedAt)return false;
   // 生成 is a set: each person added or removed is judged on their own, so a later save of other people does not close it.
   if(change.field==='gens'){const before=change.before??[],after=change.after??[];return after.some(id=>!before.includes(id)&&task.gens.includes(id))||before.some(id=>!after.includes(id)&&!task.gens.includes(id));}
   // Only the newest change of a field can be put back: a later save of the same field is someone's newer decision,
   // even when it wrote the same value again. The batches being undone together do not count as later.
   const later=db.prepare(`SELECT 1 FROM task_log WHERE seq>? AND task_id=? AND kind='set' AND field=?${batches.length?` AND batch NOT IN (${batches.map(()=>'?').join(',')})`:''} LIMIT 1`)
    .get(change.seq,change.task_id,change.field,...batches);
   if(later)return false;
   return same(change.field,valueOf(task,change.field),change.after)&&!same(change.field,change.before,change.after);
  }
  case 'new':{const task=getTask(db,change.task_id);return !!task&&!task.deletedAt;}
  case 'gone':{const task=getTask(db,change.task_id);return !!task&&!!task.deletedAt;}
  case 'tag+':{const tag=tagRow(db,change.after.id);return !!tag&&tag.deleted_at===null;}
  case 'tag-':{const tag=tagRow(db,change.before.id);return !!tag&&tag.deleted_at!==null;}
  case 'tagname':{const tag=tagRow(db,change.after.id);return !!tag&&tag.deleted_at===null&&tag.name===change.after.name&&tagNameFree(db,tag.set_name,change.before.name,tag.id);}
  case 'tagcolor':{const tag=tagRow(db,change.after.id);return !!tag&&tag.deleted_at===null&&tag.color===change.after.color;}
  case 'tagorder':{const now=order(db,change.tag_set),keep=list=>list.filter(id=>now.includes(id)).join('|');return now.filter(id=>change.after.includes(id)).join('|')===keep(change.after)&&keep(change.after)!==keep(change.before);}
  case 'tagsnap':return equalJson(setSnapshot(db,change.tag_set),change.after);
  default:return false;
 }
}

// Put one change back, without writing the log; returns the change as logged, or null when nothing changed.
function revert(db,change,now,isDisabled){
 switch(change.kind){
  case 'set':{
   const task=getTask(db,change.task_id);
   let value=change.before;
   if(change.field==='gens'){const before=change.before??[],after=change.after??[],added=after.filter(id=>!before.includes(id)),removed=before.filter(id=>!after.includes(id));value=[...task.gens.filter(id=>!added.includes(id)),...removed.filter(id=>!task.gens.includes(id))];}
   if(same(change.field,valueOf(task,change.field),value))return null;
   // Putting back one date must not leave the pair in an order the page refuses to save.
   const start=change.field==='start'?value:task.start,due=change.field==='due'?value:task.due;
   if(start&&due&&due<start)return null;
   checkAssignees(change.field,valueOf(task,change.field),value,isDisabled);
   const done={kind:'set',task:task.id,field:change.field,before:valueOf(task,change.field),after:value};
   setColumn(db,task.id,change.field,value);return done;
  }
  case 'new':db.prepare('UPDATE tasks SET deleted_at=?,version=version+1 WHERE id=?').run(now,change.task_id);return {kind:'gone',task:change.task_id};
  case 'gone':{
   const task=getTask(db,change.task_id);
   for(const field of ['editor','asset','gens'])checkAssignees(field,null,valueOf(task,field),isDisabled);
   db.prepare('UPDATE tasks SET deleted_at=NULL,version=version+1 WHERE id=?').run(task.id);
   return {kind:'new',task:task.id,after:{back:true}};
  }
  case 'tag+':{
   const tag=tagRow(db,change.after.id),column=COLUMNS[change.tag_set];
   let moved;
   if(change.tag_set==='rights'){const was=listsWith(db,tag.id);moved=Object.keys(was).map(Number);for(const [row,list] of Object.entries(was))setList(db,Number(row),list.filter(item=>item!==tag.id));}
   else{moved=db.prepare(`SELECT id FROM tasks WHERE ${column}=? ORDER BY id`).all(tag.id).map(row=>row.id);if(moved.length)db.prepare(`UPDATE tasks SET ${column}=NULL WHERE ${column}=?`).run(tag.id);}
   db.prepare('UPDATE task_tags SET deleted_at=?,version=version+1 WHERE id=?').run(now,tag.id);
   setOrder(db,change.tag_set,order(db,change.tag_set));
   return {kind:'tag-',set:change.tag_set,before:{id:tag.id,name:tag.name,color:tag.color,position:tag.position},after:{to:null,moved}};
  }
  case 'tag-':{
   const tag=tagRow(db,change.before.id),column=COLUMNS[change.tag_set];
   if(!tagNameFree(db,change.tag_set,tag.name))return null;
   db.prepare('UPDATE task_tags SET deleted_at=NULL,version=version+1 WHERE id=?').run(tag.id);
   const ids=order(db,change.tag_set).filter(id=>id!==tag.id);ids.splice(Math.min(change.before.position??ids.length,ids.length),0,tag.id);setOrder(db,change.tag_set,ids);
   // Only the rows still on the tag they were moved to come back; a 小说版权 list gets back the list it had.
   if(change.tag_set==='rights'){
    const to=change.after.to??null,was=change.after.was??{};
    const back=(change.after.moved??[]).filter(id=>{const row=db.prepare('SELECT rights_json v FROM tasks WHERE id=?').get(id);const list=row?listOf(parse(row.v)):null;return list&&!list.includes(tag.id)&&(to===null||list.includes(to));});
    for(const id of back){const list=listOf(parse(db.prepare('SELECT rights_json v FROM tasks WHERE id=?').get(id).v));setList(db,id,was[id]??[...list.filter(item=>item!==to),tag.id]);}
    return {kind:'tag+',set:change.tag_set,after:{id:tag.id,name:tag.name,color:tag.color,position:ids.indexOf(tag.id),back}};
   }
   const back=(change.after.moved??[]).filter(id=>{const row=db.prepare(`SELECT ${column} v,deleted_at FROM tasks WHERE id=?`).get(id);return row&&(row.v??null)===(change.after.to??null);});
   for(const id of back)db.prepare(`UPDATE tasks SET ${column}=? WHERE id=?`).run(tag.id,id);
   return {kind:'tag+',set:change.tag_set,after:{id:tag.id,name:tag.name,color:tag.color,position:ids.indexOf(tag.id),back}};
  }
  case 'tagname':db.prepare('UPDATE task_tags SET name=?,version=version+1 WHERE id=?').run(change.before.name,change.after.id);return {kind:'tagname',set:change.tag_set,before:change.after,after:change.before};
  case 'tagcolor':db.prepare('UPDATE task_tags SET color=?,version=version+1 WHERE id=?').run(change.before.color,change.after.id);return {kind:'tagcolor',set:change.tag_set,before:change.after,after:change.before};
  case 'tagorder':{
   const now=order(db,change.tag_set),rank=id=>{const at=change.before.indexOf(id);return at<0?change.before.length+now.indexOf(id):at;};
   const after=[...now].sort((a,b)=>rank(a)-rank(b));if(after.join('|')===now.join('|'))return null;
   setOrder(db,change.tag_set,after);return {kind:'tagorder',set:change.tag_set,before:now,after};
  }
  case 'tagsnap':{const before=setSnapshot(db,change.tag_set);applySnapshot(db,change.tag_set,change.before,now);return {kind:'tagsnap',set:change.tag_set,before,after:setSnapshot(db,change.tag_set)};}
  default:return null;
 }
}
function applySnapshot(db,set,snapshot,now){
 for(const tag of snapshot.tags)db.prepare('UPDATE task_tags SET name=?,color=?,position=?,deleted_at=CASE WHEN ? THEN coalesce(deleted_at,?) ELSE NULL END,version=version+1 WHERE id=?').run(tag.name,tag.color,tag.position,tag.deleted?1:0,now,tag.id);
 const update=db.prepare(`UPDATE tasks SET ${COLUMNS[set]}=? WHERE id=?`);
 for(const [id,value] of Object.entries(snapshot.values))update.run(value,Number(id));
}
const logDone=(db,batch,{at,actor,note,refs},done)=>{for(const item of done)writeLog(db,{batch,at,actor,via:'web',task:item.task??null,set:item.set??null,kind:item.kind,field:item.field??null,before:item.before,after:item.after,note,refs});};

/**
 * Undo some batches: put back their changes that still hold (newest first) and log that as one new batch. System
 * changes are excluded. With `isDisabled`, putting a stopped crew member back refuses the whole undo.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{batches:number[],actor:string,now:number,isDisabled?:(id:string)=>boolean}} input Batches (one shown entry may
 * join several), who and when, and the optional stopped-account check.
 * @returns {{batch:number}|null} The undo batch, or null when nothing still held.
 */
export function undoBatches(db,{batches,actor,now,isDisabled}){
 return transaction(db,()=>{
  const rows=batchRows(db,batches).filter(row=>row.kind!=='stage'&&row.via!=='system').reverse();
  const done=[];
  for(const row of rows)if(isLive(db,row,batches)){const item=revert(db,row,now,isDisabled);if(item)done.push(item);}
  if(!done.length)return null;
  const batch=nextBatch(db);
  logDone(db,batch,{at:now,actor,note:'undo',refs:batches},done);
  return {batch};
 });
}

/**
 * What putting a row back as it was after some batch would change: for each field changed after that batch, the
 * value it had then, where it differs from now.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{task:number,batch:number}} point Row and batch.
 * @returns {{field:string,before:unknown,after:unknown}[]} Changes (now → then).
 */
export function planTaskRestore(db,{task,batch}){
 const current=getTask(db,task);if(!current||current.deletedAt)return [];
 const last=db.prepare('SELECT max(seq) s FROM task_log WHERE batch=?').get(batch)?.s;if(!last)return [];
 const then=new Map();
 for(const row of db.prepare("SELECT * FROM task_log WHERE task_id=? AND seq>? AND kind='set' ORDER BY seq").all(task,last).map(rowOf))if(!then.has(row.field))then.set(row.field,row.before);
 return [...then].filter(([field,value])=>!same(field,valueOf(current,field),value)).map(([field,value])=>({field,before:valueOf(current,field),after:value}));
}
/**
 * Put a row back as it was after some batch (one new batch noting the point). With `isDisabled`, putting a stopped
 * crew member back refuses the whole restore.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{task:number,batch:number,actor:string,now:number,isDisabled?:(id:string)=>boolean}} input Row, batch, who and
 * when, and the optional stopped-account check.
 * @returns {{batch:number}|null} The restore batch, or null when the row is already so.
 */
export function restoreTask(db,{task,batch,actor,now,isDisabled}){
 return transaction(db,()=>{
  const plan=planTaskRestore(db,{task,batch});
  if(!plan.length)return null;
  for(const {field,before,after} of plan)checkAssignees(field,before,after,isDisabled);
  const done=plan.map(change=>{setColumn(db,task,change.field,change.after);return {kind:'set',task,field:change.field,before:change.before,after:change.after};});
  const made=nextBatch(db);
  logDone(db,made,{at:now,actor,note:'back',refs:[batch]},done);
  return {batch:made};
 });
}
// Undo, newest first, every change of a tag set after a batch that still holds; leaves the database changed.
function rollSetBack(db,set,batch,now){
 const last=db.prepare('SELECT max(seq) s FROM task_log WHERE batch=?').get(batch)?.s;
 if(!last)throw fail('not_found',404);
 for(const row of db.prepare("SELECT * FROM task_log WHERE tag_set=? AND seq>? ORDER BY seq DESC").all(set,last).map(rowOf))if(isLive(db,row))revert(db,row,now);
}
/**
 * The whole tag set as it would be after some batch (names, colours, order and which tag each row has), without
 * changing anything.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{set:string,batch:number,now:number}} point Set, batch and time.
 * @returns {{before:object,after:object}} The set now and then.
 */
export function previewSetRestore(db,{set,batch,now}){
 if(db.isTransaction)throw fail('busy',503);
 db.exec('BEGIN IMMEDIATE');
 try{const before=setSnapshot(db,set);rollSetBack(db,set,batch,now);return {before,after:setSnapshot(db,set)};}
 finally{db.exec('ROLLBACK');}
}
/**
 * Put a tag set back as it was after some batch, logged as one entry that holds the set before and after.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{set:string,batch:number,actor:string,now:number}} input Set, batch, who and when.
 * @returns {{batch:number}|null} The restore batch, or null when the set is already so.
 */
export function restoreSet(db,{set,batch,actor,now}){
 return transaction(db,()=>{
  const before=setSnapshot(db,set);
  rollSetBack(db,set,batch,now);
  const after=setSnapshot(db,set);
  if(equalJson(before,after))return null;
  const made=nextBatch(db);
  writeLog(db,{batch:made,at:now,actor,via:'web',set,kind:'tagsnap',before,after,note:'back',refs:[batch]});
  return {batch:made};
 });
}

/**
 * Log entries for display, newest first: one entry per batch, except that saves of the same row by the same person
 * within 5 minutes with nobody else changing that row in between show as one, and fields that end as they began
 * are left out (the stored log keeps everything).
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{task?:number|null,tags?:boolean,limit?:number}} [filter] One row, only tags, and how many entries.
 * @returns {{batches:number[],at:number,actor:string|null,via:string,task:number|null,set:string|null,note:string|null,refs:number[],changes:object[],undone:boolean}[]} Entries.
 */
export function logEntries(db,{task=null,tags=false,limit=200}={}){
 const where=task!==null?'WHERE task_id=?':tags?'WHERE tag_set IS NOT NULL':'';
 const rows=db.prepare(`SELECT * FROM task_log ${where} ORDER BY seq DESC LIMIT ?`).all(...task!==null?[task]:[],limit*8).map(rowOf);
 const undone=new Set(db.prepare("SELECT refs_json FROM task_log WHERE note='undo'").all().flatMap(row=>parse(row.refs_json)??[]));
 const byBatch=[];
 for(const row of rows){const last=byBatch.at(-1);if(last&&last.batch===row.batch)last.rows.unshift(row);else byBatch.push({batch:row.batch,rows:[row]});}
 const entries=[];
 for(const {batch,rows:list} of byBatch){
  const head=list[0],plain=list.every(row=>row.kind==='set')&&!head.note&&head.via!=='system';
  const entry={batches:[batch],at:head.at,actor:head.actor,via:head.via,task:head.task_id,set:head.tag_set,note:head.note,refs:head.refs,changes:list,undone:undone.has(batch),plain};
  const prev=entries.at(-1);
  // Merge into the newer entry when it is a plain save of the same row by the same person, at most 5 minutes later.
  if(prev&&prev.plain&&plain&&prev.actor===entry.actor&&prev.task===entry.task&&prev.task!==null&&prev.at-entry.at<=300_000&&prev.undone===entry.undone){
   prev.batches.push(batch);
   const merged=new Map();
   for(const change of [...list,...prev.changes]){const seen=merged.get(change.field);merged.set(change.field,seen?{...seen,after:change.after,seq:change.seq}:{...change});}
   prev.changes=[...merged.values()];
   continue;
  }
  entries.push(entry);
  if(entries.length>limit)break;
 }
 for(const entry of entries)entry.changes=entry.changes.filter(change=>change.kind!=='set'||!same(change.field,change.before,change.after));
 return entries.filter(entry=>entry.changes.length).slice(0,limit);
}
/**
 * Whether undoing an entry would change something.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{changes:object[],via:string}} entry Entry from `logEntries`.
 * @returns {boolean} Whether it can be undone.
 */
export const canUndo=(db,entry)=>!entry.undone&&entry.via!=='system'&&entry.changes.some(change=>change.kind!=='stage'&&isLive(db,change,entry.batches));

// ---- stages ----

/**
 * The stage of a row: 交付 when marked, 出片 once its project has a video, 资产 once it has an asset image, 剧本 while
 * its script is not final, 待排 before it has a start day, else 资产 when the script is final and 剧本 when not.
 * @param {object} task Row.
 * @param {{project:{videoEpisodes:number,assets:number}|null,script:{state:string,episodes:number,episodes_total:number|null}|null}} facts Its project and script.
 * @returns {{i:number,done?:number,total?:number}} Stage, with episodes done and total for 剧本 and 出片.
 */
export function stageOf(task,{project,script}){
 const total=task.episodes||script?.episodes_total||null;
 if(task.delivered)return {i:4};
 if(project?.videoEpisodes)return {i:3,done:project.videoEpisodes,...total?{total}:{}};
 if(project?.assets)return {i:2};
 if(script&&script.state!=='final')return {i:1,done:script.episodes,...script.episodes_total?{total:script.episodes_total}:{}};
 if(!task.start)return {i:0};
 return {i:script?.state==='final'?2:1};
}
/**
 * How far a row is, as a share: 剧本 25 %, 资产 15 %, 出片 60 % by the episodes made (owner question 3, mockup default).
 * @param {{i:number,done?:number,total?:number}} stage Stage from `stageOf`.
 * @returns {number} 0–1.
 */
export const doneShare=stage=>Math.min(1,[0,0,.25,.40,1][stage.i]+[0,.25,.15,.60,0][stage.i]*(stage.total?Math.min(1,(stage.done??0)/stage.total):0));

/**
 * Compute every live row's stage and log the ones that changed (as the system); the first stage of a new row is
 * stored without a log entry.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{factsOf:(task:object)=>{project:object|null,script:object|null},now:number}} input The facts of a row and the time.
 * @returns {{changed:number}} Rows whose stage changed.
 */
export function refreshStages(db,{factsOf,now}){
 return transaction(db,()=>{
  let changed=0,batch=null;
  for(const task of allTasks(db)){
   const stage=stageOf(task,factsOf(task)).i;
   if(task.stage===stage)continue;
   if(task.stage!==null){batch??=nextBatch(db);writeLog(db,{batch,at:now,actor:null,via:'system',task:task.id,kind:'stage',before:task.stage,after:stage});changed++;}
   db.prepare('UPDATE tasks SET stage=? WHERE id=?').run(stage,task.id);
  }
  return {changed};
 });
}

// ---- dates ----

/** Today in Beijing as YYYY-MM-DD. */
export const todayOf=now=>new Date(now+8*3_600_000).toISOString().slice(0,10);
/** Days from one YYYY-MM-DD to another. */
export const daysBetween=(from,to)=>Math.round((Date.parse(to+'T00:00:00Z')-Date.parse(from+'T00:00:00Z'))/DAY_MS);
/** The date `n` days after a YYYY-MM-DD. */
export const addDays=(date,n)=>new Date(Date.parse(date+'T00:00:00Z')+n*DAY_MS).toISOString().slice(0,10);
/** The Monday of the week of a YYYY-MM-DD. */
export const mondayOf=date=>addDays(date,-((new Date(date+'T00:00:00Z').getUTCDay()+6)%7));
/**
 * A production week's name: the month of its Thursday and which week of that month it is, like 11月第四周.
 * @param {string} monday The week's Monday.
 * @returns {string} Name.
 */
export function weekName(monday){
 const thursday=new Date(Date.parse(monday+'T00:00:00Z')+3*DAY_MS);
 return `${thursday.getUTCMonth()+1}月第${['一','二','三','四','五'][Math.ceil(thursday.getUTCDate()/7)-1]}周`;
}
