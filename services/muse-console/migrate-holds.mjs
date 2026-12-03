/**
 * 剧本库 (owner 12-03): a drama is held for a group, not a person. A claim an earlier build stored for one person (a
 * `script_claims` row without `group_lead`) is read into a group hold here, once, by the rules the 主脑 confirmed on
 * 12-03:
 * 1. The drama has live task rows: the rows stay as they are, and the hold takes the claimant's current group when one
 *    of those rows is in it, else the group of the newest row. A claimant who has stopped keeps the hold; pages mark the
 *    name 「已停用」.
 * 2. No live row, the claimant works on and is in a group: the hold takes that group. No row is made; the library shows
 *    「已选」 and the group adds the row with 「进任务」.
 * 3. No live row, the claimant has stopped: the drama is released as a stopped account's claims are (free from now,
 *    unless archived), recorded as `account-disabled`.
 * 4. No live row, the claimant is in no group (the owner, an administrator outside groups): nothing is written; the row
 *    stays a person's claim, listed as 待归组 for an administrator to put back or hand on, and is read again on the next
 *    run, once the person is in a group.
 *
 * The console runs it after reading the organization copy at start and after every organization snapshot. It touches
 * only rows without a group, so running it again changes nothing that was done; all of one run is one transaction, so a
 * failure leaves the database as it was and the next run tries again. `node migrate-holds.mjs` prints the plan of a copy
 * of the databases and writes only with `--apply`.
 */
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {openState,recordChange,transaction} from './state.mjs';
import {claimKeyReader,scriptsSchema} from './scripts.mjs';
import {allTasks,tasksSchema} from './tasks.mjs';
import {peopleSchema} from './people.mjs';
import {groupsOf,groupOfReader} from './taskdata.mjs';
import {currentPeople} from './cycle.mjs';
import {directory} from './views.mjs';

/**
 * What a run would do with each claim not yet read into a group.
 * @param {import('node:sqlite').DatabaseSync} state State database with the scripts and tasks tables.
 * @param {{place:{groups:Map<string,string>,members:Map<string,Set<string>>,heads:Map<string,string|null>},disabled:Set<string>}} input
 *  The groups (`groupsOf`) and the accounts the organization copy marks stopped.
 * @returns {Array<{drama:string,script:number|null,account:string,claimedAt:number,action:'group'|'release'|'pending',group:string|null,tasks:number[]}>}
 *  One entry per claim, by drama: what happens to it, the group it is held for (`group`), and its live rows.
 */
export function planHolds(state,{place,disabled}){
 const keyOf=claimKeyReader(state),groupOf=groupOfReader(place),known=group=>!!group&&place.groups.has(group);
 const rows=new Map(),first=new Map();
 for(const {id} of state.prepare('SELECT id FROM scripts ORDER BY id').all()){const key=keyOf(id);if(key&&!first.has(key))first.set(key,id);}
 for(const task of allTasks(state))if(task.script){const key=keyOf(task.script);if(key)rows.set(key,[...rows.get(key)??[],task]);}
 return state.prepare('SELECT drama,account,claimed_at FROM script_claims WHERE group_lead IS NULL ORDER BY drama').all().map(claim=>{
  const live=(rows.get(claim.drama)??[]).sort((a,b)=>a.id-b.id),own=groupOf(claim.account);
  const entry={drama:claim.drama,script:first.get(claim.drama)??null,account:claim.account,claimedAt:claim.claimed_at,tasks:live.map(task=>task.id)};
  if(live.length){
   const newest=live.at(-1).group,group=known(own)&&live.some(task=>task.group===own)?own:known(newest)?newest:known(own)?own:null;
   return {...entry,action:group?'group':'pending',group};
  }
  if(disabled.has(claim.account))return {...entry,action:'release',group:null};
  return known(own)?{...entry,action:'group',group:own}:{...entry,action:'pending',group:null};
 });
}

/**
 * Read every claim without a group into a group hold, or release it (see the module rules).
 * @param {import('node:sqlite').DatabaseSync} state State database.
 * @param {{place:object,disabled:Set<string>,now:number,apply?:boolean}} input Groups, stopped accounts, the time, and
 *  false to plan without writing.
 * @returns {{plan:ReturnType<typeof planHolds>,grouped:number,released:number,pending:number}} The plan and what it did
 *  (all three counts are what it would do when `apply` is false).
 */
export function migrateHolds(state,{place,disabled,now,apply=true}){
 const run=()=>{
  const plan=planHolds(state,{place,disabled});
  if(apply)for(const entry of plan){
   const subject=entry.script===null?null:String(entry.script);
   if(entry.action==='group'){
    state.prepare('UPDATE script_claims SET group_lead=? WHERE drama=? AND group_lead IS NULL').run(entry.group,entry.drama);
    recordChange(state,{at:now,actor:'system',kind:'script',subject,before:{claim:entry.account},after:{claim:entry.account,group:entry.group,note:'迁移'}});
   }else if(entry.action==='release'){
    state.prepare('DELETE FROM script_claims WHERE drama=? AND group_lead IS NULL').run(entry.drama);
    // As a stopped account's claims are released: the drama is free from now, unless it is archived.
    state.prepare('INSERT INTO script_dramas(drama,free_since) VALUES(?,?) ON CONFLICT(drama) DO UPDATE SET free_since=CASE WHEN archived_at IS NULL THEN excluded.free_since ELSE free_since END').run(entry.drama,now);
    recordChange(state,{at:now,actor:'system',kind:'account-disabled',subject:entry.account,before:{drama:entry.drama,account:entry.account,claimedAt:entry.claimedAt},after:{drama:entry.drama,scriptId:entry.script,note:'账号停用，自动释放'}});
   }
  }
  const count=action=>plan.filter(entry=>entry.action===action).length;
  return {plan,grouped:count('group'),released:count('release'),pending:count('pending')};
 };
 return apply?transaction(state,run):run();
}

/**
 * The groups and stopped accounts of one organization copy, as the console reads them for a request.
 * @param {{state:import('node:sqlite').DatabaseSync,org:{current:()=>object|null},roles:{owner:string}}} input State
 *  database, organization store and roles.
 * @returns {{place:ReturnType<typeof groupsOf>,disabled:Set<string>}} Groups and stopped accounts.
 */
export function holdPeople({state,org,roles}){
 const copy=org.current()??{members:[],organization:{departments:[]}},{groups,leads}=currentPeople({org,state});
 const place=groupsOf({config:{roles},groups,leads,state,names:directory(copy),me:{id:''}});
 return {place,disabled:new Set((copy.members??[]).filter(member=>member?.disabled===true&&member.id).map(member=>member.id))};
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2),flag=name=>{const at=args.indexOf(name);return at<0?undefined:args[at+1];};
 const statePath=flag('--state'),orgPath=flag('--org'),rolesPath=flag('--roles');
 if(!statePath||!orgPath||!rolesPath){console.error('usage: node migrate-holds.mjs --state <state.sqlite> --org <organization.json> --roles <roles.json> [--apply]');process.exit(2);}
 // The tables the plan reads: scripts and holds, task rows and groups, and the people the 账号 page regrouped.
 const state=openState(statePath,{schemas:[scriptsSchema,tasksSchema,peopleSchema]}),copy=JSON.parse(readFileSync(orgPath,'utf8')),roles=JSON.parse(readFileSync(rolesPath,'utf8'));
 const apply=args.includes('--apply'),{place,disabled}=holdPeople({state,org:{current:()=>copy},roles});
 const result=migrateHolds(state,{place,disabled,now:Date.now(),apply});
 for(const entry of result.plan)console.log([entry.action,entry.drama,entry.account,entry.group?place.groups.get(entry.group)??entry.group:'—',entry.tasks.length?'任务 '+entry.tasks.map(id=>'#'+id).join(' '):'没有任务'].join('\t'));
 console.log(`${apply?'done':'plan'}: ${result.grouped} grouped, ${result.released} released, ${result.pending} pending (待归组)`);
 state.close();
}
