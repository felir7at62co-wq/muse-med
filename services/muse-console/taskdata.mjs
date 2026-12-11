/**
 * The task table for one viewer: groups, who sees and changes which rows, each row's stage and facts, and the log
 * entries the viewer may see. Shared by the page (server.mjs) and the JSON interface (api.mjs).
 *
 * Owner rules (11-27, and 12-11: 「同一个组里的能互相看到也能互相改」):
 * - A group is a lead and the people the console says that lead sees; its name defaults to 「<lead>组」.
 * - The owner and full administrators see and change every row. Everyone in a group sees and changes that group's rows:
 *   adds them, fills them, deletes them (`MEMBERS_DELETE`) and undoes their changes. Anyone also sees the rows they are
 *   on (editor, generation, asset artist).
 * - The tags are the whole company's: leads, the owner and administrators change them and undo their changes.
 * - A drama opens for whoever made it, the people in the maker's groups, the maker's lead and whoever works on it
 *   (`projectOpener`); the money of a drama shows for one's own group (`projectScope`).
 */
import {manages} from './access.mjs';
import {LEADLESS} from './people.mjs';
import {listProjects} from './projects.mjs';
import {projectRows} from './project-table.mjs';
import {stateOf,claimKeyOf,claimKeyReader,latestDraftReader,OFFICIAL_KINDS} from './scripts.mjs';
import {allTasks,tagsOf,groupNames,stageOf,refreshStages,logEntries,canUndo,planTaskRestore,previewSetRestore,getTask,createTask,saveTask,todayOf} from './tasks.mjs';

/**
 * The groups and the viewer's place in them. A group is named by the account it started from; its lead may be someone
 * else, or nobody (people.mjs). A group without a lead carries 「缺组长」 after its name wherever the name shows.
 * @param {object} ctx Request context (server.mjs `contextOf`: `groups` from `currentPeople`; a context with `leads` alone
 *  reads each lead's group as named by that lead).
 * @returns {{groups:Map<string,string>,members:Map<string,Set<string>>,heads:Map<string,string|null>,mine:Set<string>,headed:string|null,isLead:boolean,leadNameOf:(group:string)=>string|null}}
 *  Group names and everyone in each group (its lead included), each group's lead (null: 缺组长), the groups the viewer is
 *  in, the group the viewer leads, and the name of a group's lead.
 */
export function groupsOf(ctx){
 const owner=ctx.config.roles.owner;
 const all=ctx.groups??new Map([...ctx.leads].map(([lead,members])=>[lead,{head:lead,people:new Map([[lead,'founder'],...members])}]));
 const ids=[...all.keys()].filter(id=>id!==owner);
 const heads=new Map(ids.map(id=>[id,all.get(id).head]));
 // A group nobody named is called after its lead, or after the person it started from while it has none.
 const names=groupNames(ctx.state,ids,id=>ctx.names.nameOf(heads.get(id)??id));
 const groups=new Map([...names].map(([id,name])=>[id,heads.get(id)?name:`${name}（${LEADLESS}）`]).sort((a,b)=>a[1].localeCompare(b[1],'zh-CN')));
 const members=new Map(ids.map(id=>[id,new Set(all.get(id).people.keys())]));
 const mine=new Set([...members].filter(([,set])=>set.has(ctx.me.id)).map(([id])=>id));
 const headed=ids.find(id=>heads.get(id)===ctx.me.id)??null;
 return {groups,members,heads,mine,headed,isLead:headed!==null,leadNameOf:id=>heads.get(id)?ctx.names.nameOf(heads.get(id)):null};
}

const crewOf=task=>[task.editor,...task.gens,task.asset].filter(Boolean);

/**
 * Whether everyone in a group deletes the group's rows, or only its lead (with the owner and administrators). The owner
 * chose 「组员能改本组所有行」 (12-11); deleting is read as part of changing, as a deletion is undone from the record.
 */
export const MEMBERS_DELETE=true;

/**
 * What the viewer may do in the task table.
 * @param {object} ctx Request context.
 * @param {{members:Map<string,Set<string>>,mine:Set<string>,headed:string|null,isLead:boolean}} place From `groupsOf`.
 * @returns {{sees:(task:object)=>boolean,assigns:(task:object)=>boolean,deletes:(task:object)=>boolean,create:boolean,tags:boolean,allGroups:boolean,undoes:(entry:object)=>boolean}} Checks.
 */
export function rightsOf(ctx,place){
 const all=manages(ctx.scope),me=ctx.me.id,ours=task=>place.mine.has(task.group);
 const sees=task=>all||ours(task)||crewOf(task).includes(me);
 const assigns=task=>all||ours(task);
 const deletes=task=>all||ours(task)&&(MEMBERS_DELETE||task.group===place.headed);
 return {sees,assigns,deletes,create:all||place.mine.size>0,tags:all||place.isLead,allGroups:all,
  undoes:entry=>{if(all)return true;if(entry.set)return place.isLead;const task=entry.task?getTask(ctx.state,entry.task):null;return !!task&&ours(task);}};
}

/**
 * The group a row the viewer adds goes to: the one asked for when the viewer is in it, else the group they lead, else
 * the first one listing them.
 * @param {object} ctx Request context.
 * @param {{members:Map<string,Set<string>>,heads:Map<string,string|null>,mine:Set<string>}} place From `groupsOf`.
 * @param {unknown} wanted The group the form names.
 * @returns {string|null} The group; null for a viewer in no group.
 */
export const rowGroupOf=(ctx,place,wanted)=>typeof wanted==='string'&&place.mine.has(wanted)?wanted:groupOfReader(place)(ctx.me.id);

// Everyone in the viewer's groups, the viewer included.
const matesOf=place=>new Set([...place.mine].flatMap(id=>[...place.members.get(id)??[]]));

/**
 * The group a person works in: the group they lead, else the first group listing them.
 * @param {object} ctx Request context.
 * @param {string} account Person.
 * @returns {string|null} The group (by the account it is named by), or null when the person is in no group.
 */
export function groupOfPerson(ctx,account){
 return groupOfReader(groupsOf(ctx))(account);
}

/**
 * `groupOfPerson` for many people at once: the group each person leads, else the first group listing them.
 * @param {{members:Map<string,Set<string>>,heads:Map<string,string|null>}} place From `groupsOf`.
 * @returns {(account:string|null|undefined)=>string|null} Group by person; null for nobody or a person in no group.
 */
export function groupOfReader(place){
 const of=new Map();
 for(const [id,head] of place.heads)if(head&&!of.has(head))of.set(head,id);
 for(const [id,people] of place.members)for(const person of people)if(!of.has(person))of.set(person,id);
 return account=>account?of.get(account)??null:null;
}

/**
 * Move one row to the group of the person the drama went to, retrying against the row as another change left it; a row
 * deleted meanwhile has nothing to move.
 * @param {object} ctx Request context.
 * @param {{task:object,group:string,checks:object}} input The row, the group and the value checks.
 * @returns {void}
 * @throws {Error} `claim_row_not_moved` (409) when the row stays in its old group after retries.
 */
function moveTaskRow(ctx,{task,group,checks}){
 let row=task;
 for(let attempt=0;attempt<3;attempt++){
  try{saveTask(ctx.state,{id:row.id,version:row.version,actor:ctx.me.id,changes:{group},now:ctx.now,checks});return;}
  catch(error){
   if(error?.message==='task_not_found')return;
   if(error?.message!=='version_changed')throw error;
   if(attempt===2)throw Object.assign(Error('claim_row_not_moved'),{status:409,task:row.id});
   row=error.task;
  }
 }
}

/**
 * When a group takes a drama (selects it, is given it, or uploads it for itself), the task table gets a row for it in
 * that group (owner 11-29, 12-03); live rows that already work on the drama move to that group instead (跟着换到新组), each
 * move a logged change by whoever handed it on. The row makes no project: a project is made from the row or on the 项目
 * page (owner 12-11). A row that cannot move is an error, never a warning: the caller runs this and the hold in one
 * transaction, so the hold is taken back too and the action can be tried again.
 * @param {object} ctx Request context; its viewer is recorded as the row's maker and as the one who handed it on.
 * @param {{scriptId:number,title:string,account:string,group?:string|null,via?:string}} input A script of the drama, its
 *  title, who holds it now, the group it is held for (default the group that person is in) and where the row was made
 *  (`library` for 选中 and 进任务, `upload` for an upload that selects, `muse` for Muse's 我来做; the task log keeps it, and
 *  deleting an `upload` row archives the script with it).
 * @returns {{id:number}|null} The new row, or null when rows were already there (moved when the group changed).
 */
export function taskForClaim(ctx,{scriptId,title,account,group:held,via='web'}){
 const key=claimKeyOf(ctx.state,scriptId);
 const {groups}=groupsOf(ctx),group=held===undefined?groupOfPerson(ctx,account):held;
 const checks={isPerson:id=>ctx.names.members.some(member=>member.id===id),isLead:id=>groups.has(id)};
 const rows=allTasks(ctx.state).filter(task=>task.script&&claimKeyOf(ctx.state,task.script)===key);
 if(rows.length){
  if(group&&groups.has(group))for(const task of rows)if(task.group!==group)moveTaskRow(ctx,{task,group,checks});
  return null;
 }
 // A row the table refuses (a title it cannot take) leaves the claim as it is; the caller logs it.
 try{return createTask(ctx.state,{actor:ctx.me.id,via,fields:{title:String(title).slice(0,200),script:scriptId,...group&&groups.has(group)?{group}:{}},now:ctx.now,checks});}
 catch(error){if(error?.status!==400)throw error;console.warn(JSON.stringify({level:'warn',code:'claim_task_refused',reason:String(error.message).slice(0,40)}));return null;}
}

/**
 * The live task rows of each drama, read once.
 * @param {object} ctx Request context.
 * @returns {(scriptId:number)=>object[]} The live rows working on the drama of any of its scripts, oldest first.
 */
export function dramaTasksReader(ctx){
 const keyOf=claimKeyReader(ctx.state),byDrama=new Map();
 for(const task of allTasks(ctx.state)){
  if(!task.script)continue;
  const key=keyOf(task.script);
  if(key)byDrama.set(key,[...byDrama.get(key)??[],task]);
 }
 return scriptId=>[...byDrama.get(keyOf(scriptId))??[]].sort((a,b)=>a.id-b.id);
}

/**
 * Whether a task row has started (owner 12-03, 开工): its project is made (generation records under its project name,
 * or a project written on the row), its start day has come, or it is marked delivered. A started row keeps its drama
 * held: putting the drama back waits until the row is withdrawn in the task table.
 * @param {object} ctx Request context (`records` for the projects, `now` for today in Beijing).
 * @returns {(task:object)=>boolean} Check by row.
 */
export function startedReader(ctx){
 const made=new Set(listProjects(ctx.records(),{scope:{all:true,sees:null},state:ctx.state}).projects.map(project=>project.name));
 const today=todayOf(ctx.now);
 return task=>task.delivered||!!task.project||made.has(task.title)||!!task.start&&task.start<=today;
}

/**
 * Who opens which project (owner 12-11, 「能看」收窄到组): whoever made its first record, everyone in a group with the maker,
 * the maker's lead, the owner and full administrators; someone the task table or the project table puts on a drama (编辑,
 * 生成, 资产师, 负责人, 成员) opens that one project from any group. Someone in no group opens only their own and those they
 * are put on. Tagging a generation with a project's name opens nothing.
 * @param {object} ctx Request context.
 * @returns {(project:{name:string,creator:string|null})=>boolean} Check for `listProjects` and `projectDetail`.
 */
export function projectOpener(ctx){
 if(manages(ctx.scope))return ()=>true;
 const mates=matesOf(groupsOf(ctx));
 const assigned=new Set(allTasks(ctx.state).filter(task=>[task.editor,...task.gens,task.asset].includes(ctx.me.id)).map(task=>task.project||task.title));
 for(const row of projectRows(ctx.state))if(row.owner===ctx.me.id||row.members.some(item=>item.id===ctx.me.id))assigned.add(row.name);
 return ({name,creator})=>assigned.has(name)||creator!==null&&(creator===ctx.me.id||!!ctx.scope.sees?.has(creator)||mates.has(creator));
}

/**
 * The scope a drama's money, the people who made it and Muse's asset cards on it show in (owner 12-11: the same group
 * sees each other's work and spend on a drama): the viewer's own scope and everyone in the viewer's groups. Spend
 * elsewhere (用量, 生成记录) keeps the viewer's own scope.
 * @param {object} ctx Request context.
 * @returns {{all:boolean,sees:Set<string>|null}} Scope for `listProjects` and `projectDetail`.
 */
export function projectScope(ctx){
 if(ctx.scope.all)return ctx.scope;
 return {...ctx.scope,sees:new Set([ctx.me.id,...ctx.scope.sees??[],...matesOf(groupsOf(ctx))])};
}

/**
 * The facts a row's stage and cells come from: its project (by the project name, else the title) as the system sees
 * it, the same project as the viewer may see it, whether a project of that name is made at all (in the records or the
 * project table) and whether the viewer opens it (项目 cell: 打开, else 建项目 when none is made), its script and the newest
 * 改编 or 精修 of the script's drama (改剧本).
 * @param {object} ctx Request context.
 * @returns {(task:object)=>{projectName:string,project:{videoEpisodes:number,assets:number}|null,projectSeen:boolean,projectMade:boolean,projectOpen:boolean,assets:number,fen:number|null,script:{id:number,title:string,kind:string,state:string,status:string,episodes:number,episodes_total:number|null}|null,draft:{id:number,title:string,kind:string}|null}} Facts of one row.
 */
export function factsReader(ctx){
 const opens=projectOpener(ctx),db=ctx.records(),every=listProjects(db,{scope:{all:true,sees:null},state:ctx.state}),mine=listProjects(db,{scope:projectScope(ctx),state:ctx.state,opens});
 const byName=new Map(every.projects.map(project=>[project.name,project])),seen=new Map(mine.projects.map(project=>[project.name,project]));
 const made=new Map(projectRows(ctx.state).map(row=>[row.name,row]));
 const scripts=new Map(ctx.state.prepare('SELECT id,title,kind,status,episodes,episodes_total FROM scripts').all().map(row=>[row.id,{id:row.id,title:row.title,kind:row.kind,state:stateOf(row),status:row.status,episodes:row.episodes,episodes_total:row.episodes_total}]));
 const draftOf=latestDraftReader(ctx.state);
 return task=>{
  const projectName=task.project||task.title,project=byName.get(projectName),visible=seen.get(projectName),row=made.get(projectName);
  return {projectName,project:project?{videoEpisodes:project.episodes.length,assets:project.counts.assets}:null,projectSeen:!!visible,
   projectMade:!!project||!!row,projectOpen:!!visible||!!row&&opens({name:projectName,creator:row.createdBy}),assets:visible?.counts.assets??0,
   fen:visible&&(visible.fen||visible.unpriced)?visible.fen:null,script:task.script?scripts.get(task.script)??null:null,draft:draftOf(task.script)};
 };
}

/** What a held drama needs next (owner 12-03), by key, as the library, the script page and Muse's answers say it. */
export const NEXT_STEPS=Object.freeze({task:'进任务',transcribe:'接着转写',check:'查稿定稿',adapt:'改完定稿',rework:'换梗或出片',assets:'做资产',video:'出片',more:'接着出片',deliver:'交付'});
// Scripts a drama is worked from as they are: the official ones and transcriptions; a final one is reworked (换梗) or made.
const BASE_KINDS=new Set([...OFFICIAL_KINDS,'transcribe']);
const nextKey=(task,facts)=>{
 if(task.delivered)return null;
 const stage=stageOf(task,facts);
 if(stage.i===3)return stage.total&&stage.done>=stage.total?'deliver':'more';
 if(facts.project?.assets)return 'video';
 const script=facts.script;
 if(!script)return null;
 if(script.state==='final')return BASE_KINDS.has(script.kind)?'rework':'assets';
 return {transcribing:'transcribe',checking:'check',adapting:'adapt'}[script.state]??null;
};

/**
 * The next step of one task row and how many episodes it has made, read from the row, its project and its script only
 * (owner 12-03: what cannot be read is not said). Videos made count as progress; a script's own episode count does not.
 * @param {object} task Task row.
 * @param {{project:{videoEpisodes:number,assets:number}|null,script:{kind:string,state:string,episodes_total:number|null}|null}} facts From `factsReader`.
 * @returns {{nextStep:{key:string,label:string}|null,progress:{done:number,total:number|null}|null}} The step (null when
 *  the row is delivered or nothing says what comes next) and the episodes with a video out of the row's total (null
 *  before the first video).
 */
export function stepOf(task,facts){
 const key=nextKey(task,facts),stage=task.delivered?null:stageOf(task,facts);
 return {nextStep:key?{key,label:NEXT_STEPS[key]}:null,progress:stage?.i===3?{done:stage.done,total:stage.total??null}:null};
}

/**
 * The next step and progress of each held drama, from its live task rows: the oldest row not delivered speaks for the
 * drama; a drama with no row needs 进任务. Project facts are read once, when the first drama asks.
 * @param {object} ctx Request context.
 * @returns {(tasks:object[],sees:(task:object)=>boolean)=>{nextStep:{key:string,label:string,task:number|null}|null,progress:{done:number,total:number|null}|null}}
 *  Guide of one drama by its live rows and whether the viewer sees a row; `task` is the row to open (null when hidden or none).
 */
export function guideReader(ctx){
 let facts=null;
 return (tasks,sees)=>{
  if(!tasks.length)return {nextStep:{key:'task',label:NEXT_STEPS.task,task:null},progress:null};
  const task=tasks.find(item=>!item.delivered);
  if(!task)return {nextStep:null,progress:null};
  const found=stepOf(task,(facts??=factsReader(ctx))(task));
  return {nextStep:found.nextStep&&{...found.nextStep,task:sees(task)?task.id:null},progress:found.progress};
 };
}

/**
 * Bring every row's stage up to date (the system's log entries) and return the rows the viewer sees.
 * @param {object} ctx Request context.
 * @param {{rights:object,facts:(task:object)=>object}} input Rights and the facts reader.
 * @returns {object[]} Rows: `{task,stage,facts,canAssign,canDelete,siblings}`.
 */
export function visibleRows(ctx,{rights,facts}){
 refreshStages(ctx.state,{factsOf:facts,now:ctx.now});
 const tasks=allTasks(ctx.state),byScript=new Map();
 for(const task of tasks)if(task.script)byScript.set(task.script,(byScript.get(task.script)??0)+1);
 return tasks.filter(rights.sees).map(task=>{const fact=facts(task);return {task,stage:stageOf(task,fact),facts:fact,canAssign:rights.assigns(task),canDelete:rights.deletes(task),siblings:task.script?(byScript.get(task.script)??1)-1:0};});
}

/**
 * The log entries the viewer may see, with what each would undo or restore.
 * @param {object} ctx Request context.
 * @param {{rights:object,rf:''|number|'tags',peek:number|null}} input Rights, the filter (all, one row, tags) and the entry whose restore is previewed.
 * @returns {{entries:object[],tasksById:Map<number,object>}} Entries and the rows they name (deleted ones too).
 */
export function visibleLog(ctx,{rights,rf,peek}){
 // Only the rows this viewer may see: the record column names a row by its id, and an id is guessable.
 const tasksById=new Map(allTasks(ctx.state,{deleted:true}).filter(rights.sees).map(task=>[task.id,task]));
 const entries=logEntries(ctx.state,{task:typeof rf==='number'?rf:null,tags:rf==='tags',limit:150})
  .filter(entry=>entry.set||(entry.task&&tasksById.has(entry.task)&&rights.sees(tasksById.get(entry.task))))
  .map(entry=>{
   const mayUndo=rights.undoes(entry);
   const item={...entry,mayUndo,canUndo:mayUndo&&canUndo(ctx.state,entry)};
   if(mayUndo&&typeof rf==='number'&&entry.task===rf)item.plan=planTaskRestore(ctx.state,{task:rf,batch:entry.batches[0]});
   if(mayUndo&&rf==='tags'&&entry.set&&peek===entry.batches[0])item.preview=previewSetRestore(ctx.state,{set:entry.set,batch:peek,now:ctx.now});
   return item;
  });
 return {entries,tasksById};
}

export {tagsOf};
