/**
 * Who is in which group, who leads one and who reports to whom, as set on the 账号 page (owner 11-29: 「账号管理还可以就是
 * 调整用户的分组啊，归类啊」). A group is named by the account it started from (its key in `task_groups`, task rows,
 * `group_quotas` and `quotas.group_lead`); who leads it can change. Four overrides lie over what the console derives from
 * Feishu (manager links, and departments named 「<姓名>组」 led by that person, lead-names.mjs) and the quota page:
 *
 * - `person_groups`: a person's group. They leave every group the console derived for them, the one they started included,
 *   and, unless `lead` is '' (不在任何组), join that group with the source 'console'.
 * - `group_heads`: who leads a group. '' leaves it 缺组长 (owner 11-30): the group, its people, its amount and every share
 *   stay, and only the owner and full administrators see its people until someone takes it over. A person set as 组长
 *   while in a group without one takes that group over.
 * - `console_leads`: 组长 on gives a person a group of their own, even with nobody in it yet. (Rows written off before
 *   `group_heads` existed read as 缺组长.) Departments assigned on the quota page stay with the group whoever leads it.
 * - `manager_overrides`: 上级, used instead of Feishu's `managerAccountId` for display and for the manager chains;
 *   `manager` '' means none.
 *
 * 部门 is never overridden: it is Feishu's. Every reader goes through `effectivePeople` (cycle.mjs `currentPeople` and
 * `currentLeads`), so scope, groups, quotas, the viewers file and placement agree. Every change appends one row per
 * person (or group) and field to `people_log`; a batch is undone while each of its fields still holds what it set, and the
 * undo is itself a batch. The quota shares a batch cleared are kept in `people_quota`, so its undo gives them back.
 */
import {leadMembers,leadAssignments} from './access.mjs';
import {deriveNamedLeads} from './lead-names.mjs';
import {transaction,recordChange} from './state.mjs';

/** Fields the 账号 page changes. 部门 is not one of them. */
export const PEOPLE_FIELDS=Object.freeze({group:'组',lead:'角色',head:'组长',manager:'上级'});
/** What a group without a lead is marked with wherever its name shows. */
export const LEADLESS='缺组长';
const TABLES={group:['person_groups','lead'],lead:['console_leads','on'],head:['group_heads','head'],manager:['manager_overrides','manager']};

/**
 * Create the override and log tables.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {void}
 */
export function peopleSchema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS person_groups(account TEXT PRIMARY KEY,lead TEXT NOT NULL,set_by TEXT NOT NULL,set_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS console_leads(account TEXT PRIMARY KEY,"on" INTEGER NOT NULL,set_by TEXT NOT NULL,set_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS group_heads(account TEXT PRIMARY KEY,head TEXT NOT NULL,set_by TEXT NOT NULL,set_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS manager_overrides(account TEXT PRIMARY KEY,manager TEXT NOT NULL,set_by TEXT NOT NULL,set_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS people_log(id INTEGER PRIMARY KEY,batch INTEGER NOT NULL,at INTEGER NOT NULL,actor TEXT NOT NULL,account TEXT NOT NULL,field TEXT NOT NULL,
   before TEXT,after TEXT,undone_by INTEGER,undoes INTEGER);
  CREATE INDEX IF NOT EXISTS people_log_batch ON people_log(batch);
  CREATE TABLE IF NOT EXISTS people_quota(id INTEGER PRIMARY KEY,batch INTEGER NOT NULL,account TEXT NOT NULL,group_lead TEXT NOT NULL,kind TEXT NOT NULL,fen INTEGER NOT NULL,missing INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX IF NOT EXISTS people_quota_batch ON people_quota(batch);`);
}

/**
 * Every override now.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {{groups:Map<string,string>,leads:Map<string,boolean>,heads:Map<string,string>,managers:Map<string,string>}} By account (`heads` by group).
 */
export function overridesOf(db){
 return {groups:new Map(db.prepare('SELECT account,lead FROM person_groups').all().map(row=>[row.account,row.lead])),
  leads:new Map(db.prepare('SELECT account,"on" FROM console_leads').all().map(row=>[row.account,Number(row.on)===1])),
  heads:new Map(db.prepare('SELECT account,head FROM group_heads').all().map(row=>[row.account,row.head])),
  managers:new Map(db.prepare('SELECT account,manager FROM manager_overrides').all().map(row=>[row.account,row.manager]))};
}

/**
 * The organization copy with the 上级 set on the 账号 page in place of Feishu's.
 * @param {{members?:object[]}|null} org Organization copy.
 * @param {Map<string,string>} managers Manager overrides by account ('' for none).
 * @returns {object} A copy whose overridden members carry the console's `managerAccountId` and no Feishu `managerName`.
 */
export function withManagers(org,managers){
 if(!org||!managers.size)return org;
 return {...org,members:(org.members??[]).map(member=>managers.has(member.id)?{...member,managerAccountId:managers.get(member.id)||null,managerName:null}:member)};
}

/**
 * Lay the overrides over the derived lead links.
 * @param {Map<string,Map<string,string>>} derived Lead to members, from `leadMembers`: each lead's group, named by the lead.
 * @param {{groups:Map<string,string>,leads:Map<string,boolean>,heads?:Map<string,string>,assigned?:Set<string>}} overrides From `overridesOf`, with the leads the quota page assigned departments to (`assigned`).
 * @returns {{groups:Map<string,{head:string|null,people:Map<string,string>}>,leads:Map<string,Map<string,string>>}} Every group by
 *  the account it started from, with who leads it (null: 缺组长) and everyone in it with where the link came from (the one it
 *  started from as 'founder'); and the lead links scope reads: each lead to the other people of the group they lead. A
 *  group only a Feishu manager chain made is dropped once all its people moved away, as before; one with departments
 *  assigned on the quota page, turned on, or left without a lead stays.
 */
export function applyOverrides(derived,overrides){
 const heads=overrides.heads??new Map();
 const groups=new Map([...derived].map(([founder,members])=>[founder,new Map([[founder,'founder'],...members])]));
 for(const [account,on] of overrides.leads)if(on&&!groups.has(account))groups.set(account,new Map([[account,'founder']]));
 for(const [account,target] of overrides.groups){
  for(const people of groups.values())people.delete(account);
  if(target)groups.get(target)?.set(account,'console');
 }
 const headOf=founder=>heads.has(founder)?heads.get(founder)||null:overrides.leads.get(founder)===false?null:founder;
 const result=new Map();
 for(const [founder,people] of groups){
  const head=headOf(founder),others=[...people.keys()].filter(id=>id!==head);
  const kept=heads.has(founder)||overrides.leads.has(founder)||!!overrides.assigned?.has(founder);
  if(!others.length&&!kept&&(head===founder||!people.size))continue;
  if(head&&!people.has(head))people.set(head,'head');
  result.set(founder,{head,people});
 }
 const leads=new Map();
 for(const {head,people} of result.values()){
  if(!head)continue;
  const set=leads.get(head)??new Map();
  for(const [id,source] of people)if(id!==head&&!set.has(id))set.set(id,source);
  leads.set(head,set);
 }
 return {groups:result,leads};
}

/**
 * Groups and lead links with every override applied: the one reader of who is in which group and who leads whom.
 * @param {{members?:object[]}|null} org Organization copy.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {ReturnType<typeof applyOverrides>} Groups and lead links.
 */
export function effectivePeople(org,db){
 const overrides=overridesOf(db),explicit=leadAssignments(db);
 // Departments named 「<姓名>组」 lead themselves (lead-names.mjs); a department the quota page assigned is never derived.
 const assignments=[...explicit,...deriveNamedLeads(org,{explicit:explicit.map(item=>item.department)}).assignments];
 return applyOverrides(leadMembers(withManagers(org??{members:[]},overrides.managers),assignments),{...overrides,assigned:new Set(assignments.map(item=>item.lead))});
}

/**
 * Lead links with every override applied (`effectivePeople(...).leads`).
 * @param {{members?:object[]}|null} org Organization copy.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {Map<string,Map<string,string>>} Lead to the other people of the group they lead.
 */
export const effectiveLeads=(org,db)=>effectivePeople(org,db).leads;

/**
 * One override's stored value.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {'group'|'lead'|'head'|'manager'} field Field.
 * @param {string} account Person, or for `head` the group.
 * @returns {string|boolean|null} Null when the console derives it.
 */
export function overrideValue(db,field,account){
 const [table,column]=TABLES[field],row=db.prepare(`SELECT "${column}" value FROM ${table} WHERE account=?`).get(account);
 if(!row)return null;
 return field==='lead'?Number(row.value)===1:String(row.value);
}

function writeOverride(db,{field,account,value,actor,now}){
 const [table,column]=TABLES[field];
 if(value===null){db.prepare(`DELETE FROM ${table} WHERE account=?`).run(account);return;}
 db.prepare(`INSERT INTO ${table}(account,"${column}",set_by,set_at) VALUES(?,?,?,?) ON CONFLICT(account) DO UPDATE SET "${column}"=excluded."${column}",set_by=excluded.set_by,set_at=excluded.set_at`)
  .run(account,field==='lead'?(value?1:0):value,actor,now);
}

const nextBatch=db=>Number(db.prepare('SELECT coalesce(max(batch),0)+1 n FROM people_log').get().n);
const same=(a,b)=>JSON.stringify(a??null)===JSON.stringify(b??null);

/**
 * Write several overrides as one logged batch.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{changes:Array<{account:string,field:'group'|'lead'|'head'|'manager',value:string|boolean|null,before:string,after:string,subject?:string}>,actor:string,now:number,undoes?:number|null}} input Each change with the labels the record shows before and after (and, for a group's lead, the group's name as `subject`); `undoes` is the batch an undo takes back.
 * @returns {number|null} The batch, or null when there was nothing to write.
 */
export function writePeople(db,{changes,actor,now,undoes=null}){
 if(!changes.length)return null;
 return transaction(db,()=>{
  const batch=nextBatch(db);
  const insert=db.prepare('INSERT INTO people_log(batch,at,actor,account,field,before,after,undoes) VALUES(?,?,?,?,?,?,?,?)');
  for(const change of changes){
   if(!Object.hasOwn(TABLES,change.field))throw Object.assign(Error('invalid_field'),{status:400});
   const was=overrideValue(db,change.field,change.account);
   writeOverride(db,{field:change.field,account:change.account,value:change.value,actor,now});
   const subject=change.subject?{subject:change.subject}:{};
   insert.run(batch,now,actor,change.account,change.field,JSON.stringify({v:was,label:change.before,...subject}),JSON.stringify({v:change.value,label:change.after,...subject}),undoes);
  }
  // One line in the change record per batch, so the live pages hear of it (live.mjs, topic org).
  recordChange(db,{at:now,actor,kind:'people',subject:String(batch),after:{people:changes.length,undoes}});
  return batch;
 });
}

const rowOf=row=>({id:Number(row.id),batch:Number(row.batch),at:Number(row.at),actor:row.actor,account:row.account,field:row.field,
 before:JSON.parse(row.before),after:JSON.parse(row.after),undoneBy:row.undone_by===null?null:Number(row.undone_by),undoes:row.undoes===null?null:Number(row.undoes)});

/**
 * Whether a batch can be undone: not undone yet, and every field it set still holds that value.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {number} batch Batch.
 * @returns {boolean} Whether `undoPeople` would take it.
 */
export function holds(db,batch){
 const rows=db.prepare('SELECT * FROM people_log WHERE batch=?').all(batch).map(rowOf);
 return rows.length>0&&rows.every(row=>row.undoneBy===null&&same(overrideValue(db,row.field,row.account),row.after.v));
}

/**
 * Undo a batch: put every field back as it was before, as a new batch.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{batch:number,actor:string,now:number}} input The batch, who undoes it and the time.
 * @returns {number} The undo's own batch.
 * @throws {Error} 404 `not_found`; 409 `undone` when it was undone already, 409 `superseded` when a field changed since.
 */
export function undoPeople(db,{batch,actor,now}){
 return transaction(db,()=>{
  const rows=db.prepare('SELECT * FROM people_log WHERE batch=? ORDER BY id').all(batch).map(rowOf);
  if(!rows.length)throw Object.assign(Error('not_found'),{status:404});
  if(rows.some(row=>row.undoneBy!==null))throw Object.assign(Error('undone'),{status:409});
  if(!rows.every(row=>same(overrideValue(db,row.field,row.account),row.after.v)))throw Object.assign(Error('superseded'),{status:409});
  const undo=writePeople(db,{changes:rows.map(row=>({account:row.account,field:row.field,value:row.before.v,before:row.after.label,after:row.before.label,subject:row.after.subject})),actor,now,undoes:batch});
  db.prepare('UPDATE people_log SET undone_by=? WHERE batch=?').run(undo,batch);
  return undo;
 });
}

/**
 * The newest batches, each with its rows and whether it can still be undone.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{limit?:number,batch?:number|null}} [filter] How many batches (at most 100), or just one.
 * @returns {Array<{batch:number,at:number,actor:string,undoes:number|null,undone:boolean,canUndo:boolean,rows:object[],quota:object[]}>} Newest first; `quota` from `quotaNotes`.
 */
export function peopleLog(db,{limit=30,batch=null}={}){
 const batches=batch===null
  ?db.prepare('SELECT DISTINCT batch FROM people_log ORDER BY batch DESC LIMIT ?').all(Math.min(Math.max(limit,1),100)).map(row=>Number(row.batch))
  :[batch];
 return batches.map(id=>{
  const rows=db.prepare('SELECT * FROM people_log WHERE batch=? ORDER BY id').all(id).map(rowOf);
  if(!rows.length)return null;
  return {batch:id,at:rows[0].at,actor:rows[0].actor,undoes:rows[0].undoes,undone:rows.some(row=>row.undoneBy!==null),canUndo:holds(db,id),rows,quota:quotaNotes(db,id)};
 }).filter(Boolean);
}

/**
 * Note what a batch did to quota shares: the shares it cleared (`cleared`, the whole share) and, for an undo, the shares
 * it gave back (`restored`, with what the group's amount could not cover as `missing`).
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{batch:number,kind:'cleared'|'restored',items:Array<{account:string,group:string,fen:number,missing?:number}>}} input The batch and its shares.
 * @returns {void}
 */
export function noteQuota(db,{batch,kind,items}){
 const insert=db.prepare('INSERT INTO people_quota(batch,account,group_lead,kind,fen,missing) VALUES(?,?,?,?,?,?)');
 for(const item of items)insert.run(batch,item.account,item.group,kind,item.fen,item.missing??0);
}

/**
 * The quota shares a batch cleared or gave back.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {number} batch Batch.
 * @returns {Array<{account:string,group:string,kind:'cleared'|'restored',fen:number,missing:number}>} In the order written.
 */
export function quotaNotes(db,batch){
 return db.prepare('SELECT account,group_lead,kind,fen,missing FROM people_quota WHERE batch=? ORDER BY id').all(batch)
  .map(row=>({account:row.account,group:row.group_lead,kind:row.kind,fen:Number(row.fen),missing:Number(row.missing)}));
}
