/**
 * Who may see whom. One rule serves the console pages, its JSON answers and, through the viewers file, the gateway's
 * own generation lookups and media links:
 * - the owner and the full administrators named in the roles file see everyone;
 * - a team lead sees themself and the members under them;
 * - everyone else sees only themself.
 *
 * Leads come from two places. Administrators assign departments to a lead on the quota page (`lead_departments`).
 * When the gateway's organization view carries `managerAccountId`, everyone below a manager in that tree is added.
 */
import {writeFileSync,renameSync,rmSync} from 'node:fs';
import {dirname,basename,join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {recordChange} from './state.mjs';

const ACCOUNT=/^[A-Za-z0-9_-]{1,64}$/;
const DEPARTMENT=/^[A-Za-z0-9_:.-]{1,128}$/;

/**
 * Members each lead sees, from assigned departments and from the organization's manager links.
 * @param {{members:Array<{id:string,departmentPaths?:Array<Array<{id:string}>>|null,managerAccountId?:string|null}>}} org Organization copy.
 * @param {Array<{lead:string,department:string}>} assignments Departments assigned to leads.
 * @returns {Map<string,Map<string,'department'|'manager'>>} Lead account to member accounts, each with where the link came from.
 */
export function leadMembers(org,assignments){
 const members=org?.members??[],result=new Map();
 const add=(lead,member,source)=>{if(lead===member)return;const set=result.get(lead)??new Map();if(!set.has(member))set.set(member,source);result.set(lead,set);};
 for(const {lead,department} of assignments)
  for(const member of members)if((member.departmentPaths??[]).some(path=>path.some(node=>node.id===department)))add(lead,member.id,'department');
 const reports=new Map();
 for(const member of members)if(member.managerAccountId&&member.managerAccountId!==member.id){const list=reports.get(member.managerAccountId)??[];list.push(member.id);reports.set(member.managerAccountId,list);}
 for(const manager of reports.keys()){
  const queue=[...reports.get(manager)],seen=new Set([manager]);
  while(queue.length){const next=queue.shift();if(seen.has(next))continue;seen.add(next);add(manager,next,'manager');queue.push(...(reports.get(next)??[]));}
 }
 return result;
}

/**
 * The viewer's scope.
 * @param {string} accountId Viewer account.
 * @param {{roles:{owner:string,admins:ReadonlyArray<string>},leads:Map<string,Map<string,string>>}} context Roles file and lead links.
 * @returns {{role:'owner'|'admin'|'lead'|'member',id:string,all:boolean,sees:Set<string>|null}} `sees` is null when `all`.
 */
export function scopeOf(accountId,{roles,leads}){
 if(accountId===roles.owner)return {role:'owner',id:accountId,all:true,sees:null};
 if(roles.admins.includes(accountId))return {role:'admin',id:accountId,all:true,sees:null};
 const members=leads.get(accountId);
 // A lead the 账号 page turned on leads a group even before anyone is in it.
 if(members)return {role:'lead',id:accountId,all:false,sees:new Set([accountId,...members.keys()])};
 return {role:'member',id:accountId,all:false,sees:new Set([accountId])};
}

/**
 * Whether a scope may see an account.
 * @param {{all:boolean,sees:Set<string>|null}} scope Viewer scope.
 * @param {string} accountId Account in question.
 * @returns {boolean} True when visible.
 */
export const canSee=(scope,accountId)=>scope.all||scope.sees.has(accountId);

/**
 * Whether an account is in one of the named Feishu departments or a department below one, by the organization copy.
 * @param {{members?:Array<{id:string,departmentPaths?:Array<Array<{id:string,name:string}>>|null}>}|null} org Organization copy.
 * @param {string} accountId Account in question.
 * @param {ReadonlyArray<string>} departments Department ids (`od-…`) or names.
 * @returns {boolean} False when the account is not in the copy or its departments are unknown.
 */
export function inDepartments(org,accountId,departments){
 const wanted=new Set(departments),member=(org?.members??[]).find(item=>item.id===accountId);
 return (member?.departmentPaths??[]).some(path=>path.some(node=>wanted.has(node.id)||wanted.has(node.name)));
}

/**
 * Whether a scope may change quotas, leads and projects and handle feedback.
 * @param {{role:string}} scope Viewer scope.
 * @returns {boolean} True for the owner and full administrators.
 */
export const manages=scope=>scope.role==='owner'||scope.role==='admin';

/**
 * Accounts a query should be limited to.
 * @param {{all:boolean,sees:Set<string>|null}} scope Viewer scope.
 * @param {string|null} [wanted] One account asked for, if any.
 * @returns {string[]|null} Account list, or null for everyone; an empty list when the wanted account is not visible.
 */
export function accountFilter(scope,wanted=null){
 if(wanted)return canSee(scope,wanted)?[wanted]:[];
 return scope.all?null:[...scope.sees];
}

/**
 * The departments a person's own work belongs to: the last node of each of their department paths. Feishu paths start
 * at the company root, so a path with that one node names no department and the root never puts everyone together.
 * @param {{departmentPaths?:Array<Array<{id:string}>>}|null|undefined} member Organization member.
 * @returns {Set<string>} Department ids.
 */
export const homeDepartments=member=>new Set((member?.departmentPaths??[]).filter(path=>path.length>1).map(path=>path.at(-1).id));
/**
 * Whether `viewer` is in a department `maker`'s work belongs to, sub-departments included (owner 11-28: a project
 * belongs to its maker's department and everyone in that department sees it).
 * @param {{departmentPaths?:Array<Array<{id:string}>>}|null|undefined} viewer Who looks.
 * @param {{departmentPaths?:Array<Array<{id:string}>>}|null|undefined} maker Whose work it is.
 * @returns {boolean} Whether they share it.
 */
export function sharesDepartment(viewer,maker){
 const nodes=new Set((viewer?.departmentPaths??[]).flatMap(path=>path.map(node=>node.id)));
 return [...homeDepartments(maker)].some(id=>nodes.has(id));
}

/**
 * The viewers file the gateway reads to decide whose generated pictures, videos and video projects an account may open
 * (`sees`), and who may change whose video projects (`groups`). The owner and full administrators open all; everyone
 * else opens those of the people in their own groups and, for a lead, of their members (owner 12-11: 「能看」收窄到组;
 * someone in no group opens only their own). `groups` lists each person's group mates; the gateway lets them change
 * each other's video projects and skips the section where it does not know it.
 * @param {{roles:{owner:string,admins:ReadonlyArray<string>},leads:Map<string,Map<string,string>>,now:number,groups?:Map<string,Set<string>>}} input
 *  Roles, lead links, time and everyone in each group (cycle.mjs `groupPeople`).
 * @returns {{version:1,generated_at:number,all:string[],sees:Record<string,string[]>,groups:Record<string,string[]>}} File content. Oneself is
 *  implied and not listed; an account that sees nobody else, or has no group mate, is left out of that section.
 */
export function viewersDocument({roles,leads,now,groups=new Map()}){
 const sees={},mates={},matesOf=new Map();
 for(const people of groups.values())for(const person of people){const set=matesOf.get(person)??new Set();for(const other of people)set.add(other);matesOf.set(person,set);}
 const accounts=new Set([...matesOf.keys(),...leads.keys()]);
 for(const viewer of [...accounts].sort()){
  if(viewer===roles.owner||roles.admins.includes(viewer))continue;
  const same=new Set(matesOf.get(viewer)??[]);
  same.delete(viewer);
  const set=new Set([...leads.get(viewer)?.keys()??[],...same]);
  set.delete(viewer);
  if(set.size)sees[viewer]=[...set].sort();
  if(same.size)mates[viewer]=[...same].sort();
 }
 return {version:1,generated_at:now,all:[roles.owner,...roles.admins],sees,groups:mates};
}

/**
 * Replace a file atomically: write a temporary file beside it, then rename, so a reader never sees half a file.
 * @param {string} path Target path.
 * @param {string} text New content.
 * @param {number} [mode] File mode; the directory's setgid bit gives the file the reader's group.
 * @returns {void}
 */
export function writeAtomic(path,text,mode=0o640){
 const temporary=join(dirname(path),'.'+basename(path)+'.'+randomBytes(6).toString('hex'));
 try{writeFileSync(temporary,text,{mode,flag:'wx'});renameSync(temporary,path);}
 catch(error){rmSync(temporary,{force:true});throw error;}
}

/**
 * Departments assigned to leads.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {Array<{lead:string,department:string,setBy:string,setAt:number}>} Assignments.
 */
export function leadAssignments(db){
 return db.prepare('SELECT lead,department,set_by setBy,set_at setAt FROM lead_departments ORDER BY lead,department').all().map(row=>({...row}));
}

/**
 * Assign or remove one department of a lead and record who did it.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {{lead:string,department:string,assign:boolean,actor:string,now:number}} change The change.
 * @returns {boolean} False when nothing changed.
 */
export function setLeadDepartment(db,{lead,department,assign,actor,now}){
 if(!ACCOUNT.test(lead)||!DEPARTMENT.test(department))throw Object.assign(Error('invalid_lead'),{status:400});
 const exists=!!db.prepare('SELECT 1 FROM lead_departments WHERE lead=? AND department=?').get(lead,department);
 if(exists===assign)return false;
 if(assign)db.prepare('INSERT INTO lead_departments(lead,department,set_by,set_at) VALUES(?,?,?,?)').run(lead,department,actor,now);
 else db.prepare('DELETE FROM lead_departments WHERE lead=? AND department=?').run(lead,department);
 recordChange(db,{at:now,actor,kind:'lead',subject:lead,before:assign?null:{department},after:assign?{department}:null});
 return true;
}
