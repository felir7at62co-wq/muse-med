/**
 * Who is in which group, who leads one and who reports to whom, as set on the 账号 page (owner 11-29: 「账号管理还可以就是
 * 调整用户的分组啊，归类啊」). Three overrides lie over what the console derives from Feishu and the quota page:
 *
 * - `person_groups`: a person's group. They leave every group the console derived for them and, unless `lead` is ''
 *   (不在任何组), join that lead's group with the source 'console'.
 * - `console_leads`: 组长 on (a group exists even with no members or departments) or off (no group, whatever a
 *   department assignment or a manager chain says). Turning a lead off leaves `lead_departments` as it is, so an undo
 *   puts back exactly what was there.
 * - `manager_overrides`: 上级, used instead of Feishu's `managerAccountId` for display and for the manager chains;
 *   `manager` '' means none.
 *
 * 部门 is never overridden: it is Feishu's. Every reader of leads goes through `effectiveLeads` (cycle.mjs
 * `currentLeads`), so scope, groups, quotas, the viewers file and placement agree. Every change appends one row per
 * person and field to `people_log`; a batch is undone while each of its fields still holds what it set, and the undo is
 * itself a batch.
 */
import {leadMembers,leadAssignments} from './access.mjs';
import {transaction,recordChange} from './state.mjs';

/** Fields the 账号 page changes. 部门 is not one of them. */
export const PEOPLE_FIELDS=Object.freeze({group:'组',lead:'角色',manager:'上级'});
const TABLES={group:['person_groups','lead'],lead:['console_leads','on'],manager:['manager_overrides','manager']};

/**
 * Create the override and log tables.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {void}
 */
export function peopleSchema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS person_groups(account TEXT PRIMARY KEY,lead TEXT NOT NULL,set_by TEXT NOT NULL,set_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS console_leads(account TEXT PRIMARY KEY,"on" INTEGER NOT NULL,set_by TEXT NOT NULL,set_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS manager_overrides(account TEXT PRIMARY KEY,manager TEXT NOT NULL,set_by TEXT NOT NULL,set_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS people_log(id INTEGER PRIMARY KEY,batch INTEGER NOT NULL,at INTEGER NOT NULL,actor TEXT NOT NULL,account TEXT NOT NULL,field TEXT NOT NULL,
   before TEXT,after TEXT,undone_by INTEGER,undoes INTEGER);
  CREATE INDEX IF NOT EXISTS people_log_batch ON people_log(batch);`);
}

/**
 * Every override now.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {{groups:Map<string,string>,leads:Map<string,boolean>,managers:Map<string,string>}} By account.
 */
export function overridesOf(db){
 return {groups:new Map(db.prepare('SELECT account,lead FROM person_groups').all().map(row=>[row.account,row.lead])),
  leads:new Map(db.prepare('SELECT account,"on" FROM console_leads').all().map(row=>[row.account,Number(row.on)===1])),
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
 * Lay the group and lead overrides over the derived lead links.
 * @param {Map<string,Map<string,string>>} leads Lead to members, from `leadMembers`.
 * @param {{groups:Map<string,string>,leads:Map<string,boolean>}} overrides From `overridesOf`.
 * @returns {Map<string,Map<string,string>>} A new map (the input is left alone); a lead with nobody left is dropped unless turned on.
 */
export function applyOverrides(leads,overrides){
 const result=new Map([...leads].map(([lead,members])=>[lead,new Map(members)]));
 for(const [account,on] of overrides.leads)if(!on)result.delete(account);else if(!result.has(account))result.set(account,new Map());
 for(const [account,lead] of overrides.groups){
  for(const members of result.values())members.delete(account);
  if(lead&&lead!==account)result.get(lead)?.set(account,'console');
 }
 // A derived lead whose people all moved away leads nothing, as before; one turned on keeps an empty group.
 for(const [lead,members] of result)if(!members.size&&overrides.leads.get(lead)!==true)result.delete(lead);
 return result;
}

/**
 * Lead links with every override applied: the one reader of who leads whom.
 * @param {{members?:object[]}|null} org Organization copy.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {Map<string,Map<string,string>>} Lead to members, each with where the link came from.
 */
export function effectiveLeads(org,db){
 const overrides=overridesOf(db);
 return applyOverrides(leadMembers(withManagers(org??{members:[]},overrides.managers),leadAssignments(db)),overrides);
}

/**
 * One override's stored value.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {'group'|'lead'|'manager'} field Field.
 * @param {string} account Person.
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
 * @param {{changes:Array<{account:string,field:'group'|'lead'|'manager',value:string|boolean,before:string,after:string}>,actor:string,now:number,undoes?:number|null}} input Each change with the labels the record shows before and after; `undoes` is the batch an undo takes back.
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
   insert.run(batch,now,actor,change.account,change.field,JSON.stringify({v:was,label:change.before}),JSON.stringify({v:change.value,label:change.after}),undoes);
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
  const undo=writePeople(db,{changes:rows.map(row=>({account:row.account,field:row.field,value:row.before.v,before:row.after.label,after:row.before.label})),actor,now,undoes:batch});
  db.prepare('UPDATE people_log SET undone_by=? WHERE batch=?').run(undo,batch);
  return undo;
 });
}

/**
 * The newest batches, each with its rows and whether it can still be undone.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{limit?:number,batch?:number|null}} [filter] How many batches (at most 100), or just one.
 * @returns {Array<{batch:number,at:number,actor:string,undoes:number|null,undone:boolean,canUndo:boolean,rows:object[]}>} Newest first.
 */
export function peopleLog(db,{limit=30,batch=null}={}){
 const batches=batch===null
  ?db.prepare('SELECT DISTINCT batch FROM people_log ORDER BY batch DESC LIMIT ?').all(Math.min(Math.max(limit,1),100)).map(row=>Number(row.batch))
  :[batch];
 return batches.map(id=>{
  const rows=db.prepare('SELECT * FROM people_log WHERE batch=? ORDER BY id').all(id).map(rowOf);
  if(!rows.length)return null;
  return {batch:id,at:rows[0].at,actor:rows[0].actor,undoes:rows[0].undoes,undone:rows.some(row=>row.undoneBy!==null),canUndo:holds(db,id),rows};
 }).filter(Boolean);
}
