/**
 * The project table (项目, owner 12-10): one row per drama with 进度, 负责人, 成员, 开工, 交付 and 集数 that people and Muse
 * change, and an append-only change log with undo. It has no page yet: Muse reads and changes it through the projects.*
 * abilities. The task table's rows stay as they were and are not copied here.
 *
 * A row is named by the drama title Muse records with its generation jobs, so records join it by name; that name never
 * changes. 剧名 (`title`) is what pages show when someone has renamed the drama (owner 12-11), so records, asset cards and
 * links keep finding it. What a drama is made with (video model, 清晰度, 尺寸, 时长) is kept on its video project at the gateway, not
 * here. A drama with
 * records and no row gets one with every field empty (`addMissingProjects`), which the log does not list. Every change
 * runs in one transaction that appends to `project_log` and then changes `projects`; one save is one batch, however
 * many rows it covers, so it is undone as one. The log is never changed or deleted: an undo is a new batch that names
 * the batch it reverts. A save made against another version of a row is refused, so nobody overwrites a change they
 * have not seen.
 */
import {transaction} from './state.mjs';

/** The fields people change, with their names in the log. */
export const PROJECT_FIELDS=Object.freeze({status:'进度',owner:'负责人',members:'成员',start:'开工',due:'交付',episodes:'集数',title:'剧名'});
/** What a member does on a drama. */
export const MEMBER_ROLES=Object.freeze(['编辑','生成','资产师']);
/** 进度 values that mean the drama was delivered. */
export const DELIVERED_STATUS=Object.freeze(['已交付','观测期','测出','爆量','未测出']);
// The 进度 choices a new table starts with (design 12-10).
const STATUS_SEED=[['待制作','gray'],['正在制作','blue'],['审核中','orange'],['修改中','orange'],['待交付','teal'],['已交付','green'],['观测期','olive'],['测出','green'],['爆量','rose'],['未测出','gray'],['拒审','red']];
const COLUMNS={status:'status_tag',owner:'owner',members:'members_json',start:'start',due:'due',episodes:'episodes',title:'title'};
const ACCOUNT=/^[A-Za-z0-9_-]{1,64}$/;
const NAME_MAX=100,EDITS_MAX=100,MEMBERS_MAX=30;

/**
 * Create the project tables and, on first creation, the 进度 choices.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {void}
 */
export function projectTableSchema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS projects(name TEXT PRIMARY KEY,status_tag INTEGER,owner TEXT,members_json TEXT NOT NULL DEFAULT '[]',start TEXT,due TEXT,episodes INTEGER,
   created_at INTEGER NOT NULL,created_by TEXT,via TEXT NOT NULL,deleted_at INTEGER,version INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS project_tags(id INTEGER PRIMARY KEY,set_name TEXT NOT NULL,name TEXT NOT NULL,color TEXT NOT NULL,position INTEGER NOT NULL,deleted_at INTEGER,version INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS project_log(seq INTEGER PRIMARY KEY AUTOINCREMENT,batch INTEGER NOT NULL,at INTEGER NOT NULL,actor TEXT,via TEXT NOT NULL,project TEXT NOT NULL,
   kind TEXT NOT NULL,field TEXT,before_json TEXT,after_json TEXT,undoes INTEGER);
  CREATE INDEX IF NOT EXISTS project_log_batch ON project_log(batch);
  CREATE INDEX IF NOT EXISTS project_log_project ON project_log(project,seq);`);
 const have=new Set(db.prepare('PRAGMA table_info(projects)').all().map(column=>column.name));
 if(!have.has('title'))db.exec('ALTER TABLE projects ADD COLUMN title TEXT');
 if(!db.prepare('SELECT 1 FROM project_tags LIMIT 1').get()){
  const insert=db.prepare("INSERT INTO project_tags(set_name,name,color,position) VALUES('status',?,?,?)");
  STATUS_SEED.forEach(([name,color],index)=>insert.run(name,color,index));
 }
}

const fail=(code,status,extra={})=>Object.assign(Error(code),{code,status,...extra});
const parse=text=>{if(text===null||text===undefined)return null;try{return JSON.parse(text);}catch{return null;}};
const rowOf=row=>({name:row.name,status:row.status_tag,owner:row.owner,members:parse(row.members_json)??[],start:row.start,due:row.due,episodes:row.episodes,
 title:row.title??null,createdAt:row.created_at,createdBy:row.created_by,via:row.via,deletedAt:row.deleted_at,version:row.version});
const same=(a,b)=>JSON.stringify(a??null)===JSON.stringify(b??null);
const stored=(field,value)=>field==='members'?JSON.stringify(value??[]):value;
const isDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const nameOk=value=>typeof value==='string'&&value.length>0&&[...value].length<=NAME_MAX&&!/[\x00-\x1f\x7f]/.test(value);

/**
 * The 进度 choices in their order, and every choice by id (removed ones too, so old log entries can name them).
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {{list:{id:number,name:string,color:string}[],byId:Map<number,{id:number,name:string,color:string}>}} Choices.
 */
export function statusChoices(db){
 const rows=db.prepare("SELECT id,name,color,deleted_at FROM project_tags WHERE set_name='status' ORDER BY position,id").all();
 const byId=new Map(rows.map(row=>[row.id,{id:row.id,name:row.name,color:row.color}]));
 return {list:rows.filter(row=>row.deleted_at===null).map(row=>byId.get(row.id)),byId};
}

/**
 * Every live row.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {object[]} Rows.
 */
export function projectRows(db){return db.prepare('SELECT * FROM projects WHERE deleted_at IS NULL').all().map(rowOf);}

/**
 * One live row.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {string} name Drama title.
 * @returns {object|null} The row, or null when there is none.
 */
export function getProject(db,name){const row=db.prepare('SELECT * FROM projects WHERE name=? AND deleted_at IS NULL').get(String(name));return row?rowOf(row):null;}

/**
 * Give every drama that has generation records a row. A row removed by an undo comes back once the drama has records.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {Iterable<{name:string,creator:string|null,at:number}>} found Dramas with records: title, who made the first one and when.
 * @returns {number} Rows added or brought back.
 */
export function addMissingProjects(db,found){
 const have=new Set(db.prepare('SELECT name FROM projects WHERE deleted_at IS NULL').all().map(row=>row.name));
 const missing=[...found].filter(item=>item.name&&!have.has(item.name));
 if(!missing.length)return 0;
 const insert=db.prepare("INSERT INTO projects(name,created_at,created_by,via) VALUES(?,?,?,'records') ON CONFLICT(name) DO UPDATE SET deleted_at=NULL,version=version+1");
 transaction(db,()=>{for(const item of missing)insert.run(item.name,item.at,item.creator);});
 return missing.length;
}

/**
 * Give a drama someone has just started its row, so it shows before it has any record. A drama already in the table is
 * left as it is; a title longer than the table takes is skipped.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{name:string,creator:string|null,at:number}} drama Title, who started it and when.
 * @returns {number} Rows added or brought back.
 */
export function addStartedProject(db,{name,creator,at}){
 const title=String(name??'').trim();
 return [...title].length>100?0:addMissingProjects(db,[{name:title,creator,at}]);
}

/**
 * Check and normalise one field value.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {string} field Field name (PROJECT_FIELDS).
 * @param {unknown} value Choice id, account id, member list `{id,role}`, date, number or 剧名; empty clears the field.
 * @param {(id:string)=>boolean} isPerson Who may be named.
 * @returns {unknown} The value to store; throws 400 `invalid_<field>` when it is not acceptable.
 */
export function cleanProjectValue(db,field,value,isPerson=()=>true){
 const bad=()=>{throw fail('invalid_'+field,400);};
 const empty=value===''||value===null||value===undefined;
 if(field==='status'){if(empty)return null;const id=Number(value);if(!Number.isSafeInteger(id)||!db.prepare("SELECT 1 FROM project_tags WHERE id=? AND set_name='status' AND deleted_at IS NULL").get(id))bad();return id;}
 if(field==='owner'){if(empty)return null;if(!ACCOUNT.test(String(value))||!isPerson(String(value)))bad();return String(value);}
 if(field==='members'){
  if(empty)return [];
  if(!Array.isArray(value)||value.length>MEMBERS_MAX)bad();
  const byId=new Map();
  for(const item of value){
   const id=String(item?.id??''),role=String(item?.role??'');
   if(!ACCOUNT.test(id)||!isPerson(id)||role&&!MEMBER_ROLES.includes(role))bad();
   byId.set(id,{id,role});
  }
  const order=item=>item.role?MEMBER_ROLES.indexOf(item.role):MEMBER_ROLES.length;
  return [...byId.values()].sort((a,b)=>order(a)-order(b)||a.id.localeCompare(b.id));
 }
 if(field==='start'||field==='due'){if(empty)return null;if(!isDate(value)||value<'2020-01-01'||value>'2100-12-31')bad();return value;}
 if(field==='episodes'){if(empty)return null;const n=Number(value);if(!Number.isInteger(n)||n<0||n>10000)bad();return n;}
 if(field==='title'){if(empty||typeof value==='string'&&!value.trim())return null;const text=String(value).trim();if(!nameOk(text))bad();return text;}
 throw fail('invalid_field',400);
}

const nextBatch=db=>Number(db.prepare('SELECT coalesce(max(batch),0)+1 n FROM project_log').get().n);
const writeLog=(db,{batch,at,actor,via,project,kind,field=null,before,after,undoes=null})=>db.prepare('INSERT INTO project_log(batch,at,actor,via,project,kind,field,before_json,after_json,undoes) VALUES(?,?,?,?,?,?,?,?,?,?)')
 .run(batch,at,actor,via,project,kind,field,before===undefined?null:JSON.stringify(before),after===undefined?null:JSON.stringify(after),undoes);

/**
 * Add a drama by hand, before it has any record.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{name:string,actor:string,via?:'web'|'muse',now:number}} input Title, who adds it, from where and when.
 * @returns {{name:string,batch:number}} The row and its log batch; throws 409 `project_exists` (also when another drama
 * shows that 剧名) or 400 `invalid_name`.
 */
export function createProject(db,{name,actor,via='web',now}){
 const title=String(name??'').trim();
 if(!nameOk(title))throw fail('invalid_name',400);
 return transaction(db,()=>{
  if(getProject(db,title)||titleHolder(db,title))throw fail('project_exists',409,{project:title});
  db.prepare(`INSERT INTO projects(name,created_at,created_by,via) VALUES(?,?,?,?)
   ON CONFLICT(name) DO UPDATE SET deleted_at=NULL,title=NULL,created_at=excluded.created_at,created_by=excluded.created_by,via=excluded.via,version=version+1`).run(title,now,actor,via);
  const batch=nextBatch(db);
  writeLog(db,{batch,at:now,actor,via,project:title,kind:'new'});
  return {name:title,batch};
 });
}

// The live drama other than `except` that is named or shown as `text`, if any.
const titleHolder=(db,text,except=null)=>db.prepare('SELECT name FROM projects WHERE deleted_at IS NULL AND (name=? OR title=?) AND name IS NOT ? LIMIT 1').get(text,text,except)?.name??null;

/**
 * Change fields of one or several rows as one batch, each against the version its editor saw. Nothing is saved when any
 * row is refused. Fields that keep their value are left out of the log.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{edits:{name:string,version:number,changes:object}[],actor:string,via?:'web'|'muse',now:number,isPerson?:(id:string)=>boolean}} input The rows and new values, who, from where, when and who may be named.
 * @returns {{batch:number|null,saved:{name:string,version:number,changed:string[]}[]}} The batch (null when nothing changed) and each row afterwards.
 * Throws 404 `project_not_found`, 409 `version_changed` with the row as it is, or 400 `invalid_<field>`.
 */
export function saveProjects(db,{edits,actor,via='web',now,isPerson=()=>true}){
 if(!Array.isArray(edits)||!edits.length||edits.length>EDITS_MAX||new Set(edits.map(edit=>edit?.name)).size!==edits.length)throw fail('invalid_edits',400);
 return transaction(db,()=>{
  let batch=null;
  const saved=edits.map(({name,version,changes})=>{
   const row=getProject(db,name);
   if(!row)throw fail('project_not_found',404,{project:name});
   if(row.version!==version)throw fail('version_changed',409,{project:name,row});
   const clean=Object.entries(changes??{}).map(([field,value])=>[field,cleanProjectValue(db,field,value,isPerson)])
    // A 剧名 equal to the drama's own name is no rename; one another drama is named or shown as is refused.
    .map(([field,value])=>[field,field==='title'&&value===name?null:value]);
   const taken=clean.find(([field,value])=>field==='title'&&value!==null&&titleHolder(db,value,name));
   if(taken)throw fail('title_taken',409,{project:name,title:taken[1]});
   const next={...row,...Object.fromEntries(clean)};
   if(next.start&&next.due&&next.due<next.start)throw fail('invalid_due',400,{project:name});
   const changed=clean.filter(([field,value])=>!same(row[field],value));
   if(!changed.length)return {name,version:row.version,changed:[]};
   batch??=nextBatch(db);
   for(const [field,value] of changed){
    writeLog(db,{batch,at:now,actor,via,project:name,kind:'set',field,before:row[field],after:value});
    db.prepare(`UPDATE projects SET ${COLUMNS[field]}=? WHERE name=?`).run(stored(field,value),name);
   }
   db.prepare('UPDATE projects SET version=version+1 WHERE name=?').run(name);
   return {name,version:row.version+1,changed:changed.map(([field])=>field)};
  });
  return {batch,saved};
 });
}

/**
 * Revert one batch: every field goes back to what it was before, and a drama added by hand in it is removed.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{batch:number,actor:string,via?:'web'|'muse',now:number,may:(name:string)=>boolean}} input The batch, who reverts it, from where, when, and which rows they may change.
 * @returns {{batch:number,projects:string[]}} The new batch and the rows it changed. Throws 404 `batch_not_found`, 403
 * `forbidden`, 409 `already_undone`, or 409 `changed_since` naming the row and field that were changed again afterwards.
 */
export function undoProjectBatch(db,{batch,actor,via='web',now,may}){
 return transaction(db,()=>{
  const entries=db.prepare('SELECT * FROM project_log WHERE batch=? ORDER BY seq DESC').all(batch);
  if(!entries.length)throw fail('batch_not_found',404);
  if(db.prepare('SELECT 1 FROM project_log WHERE undoes=?').get(batch))throw fail('already_undone',409);
  if(!entries.every(entry=>may(entry.project)))throw fail('forbidden',403);
  const made=nextBatch(db),touched=new Set();
  for(const entry of entries){
   const row=getProject(db,entry.project),name=entry.project;
   if(entry.kind==='new'){
    if(!row)throw fail('changed_since',409,{project:name});
    db.prepare('UPDATE projects SET deleted_at=?,version=version+1 WHERE name=?').run(now,name);
    writeLog(db,{batch:made,at:now,actor,via,project:name,kind:'gone',undoes:batch});
   }else if(entry.kind==='gone'){
    db.prepare('UPDATE projects SET deleted_at=NULL,version=version+1 WHERE name=?').run(name);
    writeLog(db,{batch:made,at:now,actor,via,project:name,kind:'new',undoes:batch});
   }else{
    const before=parse(entry.before_json),after=parse(entry.after_json);
    if(!row||!same(row[entry.field],after))throw fail('changed_since',409,{project:name,field:entry.field});
    if(entry.field==='title'&&before!==null&&titleHolder(db,before,name))throw fail('title_taken',409,{project:name,title:before});
    db.prepare(`UPDATE projects SET ${COLUMNS[entry.field]}=?,version=version+1 WHERE name=?`).run(stored(entry.field,before),name);
    writeLog(db,{batch:made,at:now,actor,via,project:name,kind:'set',field:entry.field,before:after,after:before,undoes:batch});
   }
   touched.add(name);
  }
  return {batch:made,projects:[...touched]};
 });
}

/**
 * The change log by batch, newest first.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{name?:string|null,limit?:number}} [options] Only one drama's batches, and how many log rows to read.
 * @returns {{batch:number,at:number,actor:string|null,via:string,undoes:number|null,undoneBy:number|null,changes:{project:string,kind:string,field:string|null,before:unknown,after:unknown}[]}[]} Batches.
 */
export function projectLog(db,{name=null,limit=500}={}){
 const rows=name===null?db.prepare('SELECT * FROM project_log ORDER BY seq DESC LIMIT ?').all(limit):db.prepare('SELECT * FROM project_log WHERE project=? ORDER BY seq DESC LIMIT ?').all(name,limit);
 const undone=new Map(db.prepare('SELECT DISTINCT undoes,batch FROM project_log WHERE undoes IS NOT NULL').all().map(row=>[row.undoes,row.batch]));
 const batches=new Map();
 for(const row of rows){
  const entry=batches.get(row.batch)??{batch:row.batch,at:row.at,actor:row.actor,via:row.via,undoes:row.undoes,undoneBy:undone.get(row.batch)??null,changes:[]};
  entry.changes.unshift({project:row.project,kind:row.kind,field:row.field,before:parse(row.before_json),after:parse(row.after_json)});
  batches.set(row.batch,entry);
 }
 return [...batches.values()];
}
