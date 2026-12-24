/**
 * The console's changes with their rights, shared by the web forms (server.mjs) and Muse (muse-api.mjs), so who may do
 * what is written once.
 *
 * Each action takes the request context (server.mjs `contextOf`) and a plain input: it checks the viewer's rights, makes
 * and records the change, and returns what the store returned. Errors created here carry a stable `code` and an HTTP
 * `status`: 403 when the viewer may not, 404 when the subject does not exist, 400 for a bad input, 409 when the subject's state refuses it
 * (`message` is the store's code, for example `claimed_by_other` with the `claim`, `final_locked`, `version_changed`).
 * Callers turn those into pages or answers; nothing here renders or reads a request.
 */
import {isDeepStrictEqual} from 'node:util';
import {MUSE} from './who.mjs';
import {manages} from './access.mjs';
import {recordChange,transaction} from './state.mjs';
import {getScript,claimKeyOf,claimScript,releaseClaim,assignClaim,archiveDrama,restoreDrama,finalizeScript,unfinalizeScript,editEpisode,uploadScript,lineageReader} from './scripts.mjs';
import {groupsOf,groupOfReader,rightsOf,rowGroupOf,taskForClaim,dramaTasksReader,startedReader} from './taskdata.mjs';
import {setTags,undoTagEntry,restoreTagEntry,fillCategory,SYSTEM} from './script-origins.mjs';
import {writePeople,undoPeople,overridesOf,withManagers,noteQuota,quotaNotes,peopleLog,LEADLESS} from './people.mjs';
import {currentPeople,groupPeople,writeViewers,quotaTick} from './cycle.mjs';
import {clearMovedQuotas,restoreShare} from './quota.mjs';
import {TAG_SETS,TAG_COLORS,createTask,saveTask,deleteTask,getTask,addTag,renameTag,colorTag,moveTag,dropTag,undoBatches,restoreTask,restoreSet} from './tasks.mjs';

const refuse=(code,status)=>Object.assign(Error(code),{code,status});
const stoppedNow=(ctx,id)=>ctx.org.current()?.members.some(member=>member.id===id&&member.disabled===true)===true;

// ---- 剧本库 ----

/**
 * Whether the viewer may change a script (owner 11-29): whoever holds its drama, the owner, full administrators, and
 * the lead of the holder's own group. Once a drama is held the script's maker has no say in it, the maker's lead only
 * counts when that lead is also the holder's lead (the same group), and another group's lead never does. A script
 * nobody holds is its maker's and their lead's to change, as a script handed in stays unheld (owner 12-11); anyone else
 * selects it first.
 * @param {object} ctx Request context.
 * @param {{script:{claim:{account:string}|null},originRecord?:{made_by_account?:string|null}|null}} found Script from `getScript`.
 * @returns {boolean} Whether the viewer may change it.
 */
export function canEditScript(ctx,found){
 if(manages(ctx.scope))return true;
 const writer=found.script.claim?.account??found.originRecord?.made_by_account??null;
 return !!writer&&(writer===ctx.me.id||!!ctx.leads.get(ctx.me.id)?.has(writer));
}
/**
 * Whether the viewer archives and restores dramas: leads, the owner and full administrators.
 * @param {object} ctx Request context.
 * @returns {boolean} Whether they may.
 */
export const mayShelve=ctx=>manages(ctx.scope)||ctx.leads.has(ctx.me.id);
/**
 * Whether the viewer hands a drama to someone else: the owner, full administrators, and a lead for their own members.
 * @param {object} ctx Request context.
 * @returns {boolean} Whether they may.
 */
export const mayAssignClaims=ctx=>manages(ctx.scope)||ctx.leads.has(ctx.me.id);
const claimTargets=ctx=>manages(ctx.scope)?ctx.names.members.map(member=>member.id):[...(ctx.leads.get(ctx.me.id)?.keys()??[])];

/**
 * Check who may receive a drama. Clearing the claim requires dispatch rights too.
 * @param {object} ctx Request context.
 * @param {string|null} target Account to receive it, or null to clear the claim.
 * @returns {void}
 * @throws {Error} 403 outside the viewer's dispatch scope, or 409 when the account is stopped.
 */
export function checkClaimTarget(ctx,target){
 if(!mayAssignClaims(ctx)||target&&!claimTargets(ctx).includes(target))throw refuse('forbidden',403);
 if(target&&stoppedNow(ctx,target))throw refuse('assignee_disabled',409);
}
/**
 * Whether the viewer withdraws 定稿: leads, the owner and full administrators (owner 11-28).
 * @param {object} ctx Request context.
 * @returns {boolean} Whether they may.
 */
export const mayWithdrawFinal=ctx=>manages(ctx.scope)||ctx.scope.role==='lead';
/**
 * The people the viewer may hand a drama to, by name: people in a group (a drama is held for a group, owner 12-03), all
 * of them for the owner and full administrators, a lead's own members for a lead.
 * @param {object} ctx Request context.
 * @returns {[string,string][]} Account and name, sorted by name; empty when the viewer hands nothing on.
 */
export function claimAssignees(ctx){
 if(!mayAssignClaims(ctx))return [];
 const groupOf=groupOfReader(groupsOf(ctx));
 return [...new Set(claimTargets(ctx))].filter(id=>!ctx.names.isDisabled(id)&&groupOf(id)!==null).map(id=>[id,ctx.names.nameOf(id)]).sort((a,b)=>a[1].localeCompare(b[1],'zh-CN'));
}

const scriptOf=(ctx,id)=>{const found=getScript(ctx.state,Number(id));if(!found)throw refuse('not_found',404);return found;};
const recordScript=(ctx,id,change)=>recordChange(ctx.state,{at:ctx.now,actor:ctx.me.id,kind:'script',subject:String(id),...change});
const placeOf=ctx=>{const place=groupsOf(ctx);return {place,groupOf:groupOfReader(place)};};

/**
 * The group the viewer selects for: the group they lead, else the first one listing them.
 * @param {object} ctx Request context.
 * @returns {string} The group.
 * @throws {Error} 409 `no_group` when the viewer is in no group.
 */
function ownGroup(ctx){
 const {place,groupOf}=placeOf(ctx),group=groupOf(ctx.me.id);
 if(!group||!place.groups.has(group))throw refuse('no_group',409);
 return group;
}

/**
 * Capture the exact script, originating drama, holder and receiving group for a Muse change.
 * The web actions below retain their own task-row workflow.
 * @param {object} ctx Request context.
 * @param {object} found The current script and its drama-wide claim.
 * @param {string|null} target Account receiving the claim, or null to put it back.
 * @returns {object} Values rechecked inside the write transaction.
 */
export function libraryClaimBasis(ctx,found,target){
 const {id,claim,current_version,archived}=found.script;
 const group=target===null?null:placeOf(ctx).groupOf(target);
 if(target!==null&&!group)throw refuse('no_group',409);
 return {detachedClaim:true,key:claimKeyOf(ctx.state,id),version:current_version,archived:!!archived,claim,group};
}

/**
 * Commit a prepared Muse library change and its audit entry together. Only the library owns
 * this change. Historical task rows, dates, projects and task undo logs are independent.
 * @param {object} ctx Request context at commit time.
 * @param {object} plan The server-held plan, including its libraryClaimBasis.
 * @returns {{changed:boolean,claim:object|null}} The resulting claim, or the previous one on release.
 */
export function commitLibraryClaim(ctx,plan){
 return transaction(ctx.state,()=>{
  const {id,basis}=plan,found=scriptOf(ctx,id),before=found.script.claim;
  const select=plan.do==='scripts.claim',release=plan.do==='scripts.release';
  const target=select?ctx.me.id:release?null:plan.to;
  if(!ctx.readsScripts)throw refuse('forbidden',403);
  if(select){
   if(stoppedNow(ctx,ctx.me.id))throw refuse('assignee_disabled',409);
  }else if(release){
   if(before&&!mayReleaseHold(ctx,before))throw refuse('forbidden',403);
  }else if(plan.do==='scripts.assign'){
   checkClaimTarget(ctx,target);
   if(before&&!mayReleaseHold(ctx,before))throw refuse('forbidden',403);
  }else throw refuse('invalid',400);
  const current=libraryClaimBasis(ctx,found,target);
  if(basis?.detachedClaim!==true||basis.key!==current.key||basis.version!==current.version||basis.archived!==current.archived||basis.group!==current.group
    ||(!isDeepStrictEqual(basis.claim,before)&&!(select&&!basis.claim&&before?.group===current.group)))throw refuse('conflict',409);
  const input={id,now:ctx.now};
  const result=select?claimScript(ctx.state,{...input,account:ctx.me.id,group:current.group,bot:MUSE})
   :release?releaseClaim(ctx.state,{...input,account:ctx.me.id,force:before.account!==ctx.me.id})
   :assignClaim(ctx.state,{...input,to:target,group:current.group});
  if(result.changed)recordScript(ctx,id,{
   before:{claim:before?.account??null,group:before?.group??null},
   after:{claim:target,group:current.group,via:'muse'},
  });
  return result;
 });
}

// Hold a drama for a group and give the group its task row, as one change.
function holdFor(ctx,{found,account,group,via,bot=null}){
 const made=claimScript(ctx.state,{id:found.script.id,account,group,bot,now:ctx.now});
 let task=null;
 if(made.changed){recordScript(ctx,found.script.id,{after:{claim:account,group}});task=taskForClaim(ctx,{scriptId:found.script.id,title:found.script.title,account,group,via});}
 return {...made,task:task?.id??null};
}

/**
 * Select a script's drama for the viewer's group (owner 12-03, 选中即进任务): the group holds it and its task table gets a
 * row for it, as one change; any member selects for their group.
 * @param {object} ctx Request context.
 * @param {{id:number,bot?:string|null}} input Any script of the drama, and the Bot that selects it for the viewer (null when
 *  they click 我来做 themselves).
 * @returns {{changed:boolean,claim:{account:string,at:number,group:string|null,bot:string|null},task:number|null}} The hold afterwards and the row made.
 * @throws {Error} 409 `no_group`, `held_by_other_group` (with `claim`), `archived`, `claim_row_not_moved`.
 */
export function claimDrama(ctx,{id,bot=null}){
 const found=scriptOf(ctx,id);
 if(stoppedNow(ctx,ctx.me.id))throw refuse('assignee_disabled',409);
 const group=ownGroup(ctx);
 // The hold and its task row are one change: a row that cannot move takes the hold back too, so selecting again does
 // the whole thing again.
 return transaction(ctx.state,()=>holdFor(ctx,{found,account:ctx.me.id,group,via:bot?'muse':'library',bot}));
}

/**
 * Whether the viewer puts a held drama back (owner 12-03): whoever selected it, the lead of the group it is held for,
 * the owner and full administrators. A claim not yet read into a group keeps its earlier rule (its claimant's lead).
 * @param {object} ctx Request context.
 * @param {{account:string,group:string|null}} claim The hold.
 * @returns {boolean} Whether they may.
 */
export function mayReleaseHold(ctx,claim){
 if(!claim)return false;
 if(claim.account===ctx.me.id||manages(ctx.scope))return true;
 return claim.group?groupsOf(ctx).heads.get(claim.group)===ctx.me.id:!!ctx.leads.get(ctx.me.id)?.has(claim.account);
}

/**
 * What putting a drama back would withdraw: its live task rows, each with whether it has started. A started row keeps
 * the drama held.
 * @param {object} ctx Request context.
 * @param {{id:number}} input Any script of the drama.
 * @returns {{tasks:Array<{task:object,started:boolean}>,blocked:boolean}} The rows, oldest first, and whether any started.
 */
export function releasePlan(ctx,{id}){
 const found=scriptOf(ctx,id),started=startedReader(ctx);
 const tasks=dramaTasksReader(ctx)(found.script.id).map(task=>({task,started:started(task)}));
 return {tasks,blocked:tasks.some(item=>item.started)};
}

/**
 * Put a drama back (owner 12-03, 放回): the rows that have not started are withdrawn (deleted, so the task log keeps them
 * and an undo brings them back), the hold goes and the drama is free again, its 30 days counted from now; all as one
 * change. A drama whose row has started is put back only after that row is withdrawn in the task table.
 * @param {object} ctx Request context.
 * @param {{id:number}} input Any script of the drama.
 * @returns {{changed:boolean,claim:{account:string,at:number,group:string|null}|null,tasks:number[]}} The hold before and the rows withdrawn.
 * @throws {Error} 404 when nobody holds it; 403 `forbidden`; 409 `task_started` (with `tasks`, the started rows).
 */
export function releaseDrama(ctx,{id}){
 const found=scriptOf(ctx,id),claim=found.script.claim;
 if(!claim)throw refuse('not_found',404);
 if(!mayReleaseHold(ctx,claim))throw refuse('forbidden',403);
 return putBack(ctx,found,claim);
}
// The rows that have not started go, then the hold; a started row stops it all.
function putBack(ctx,found,claim){
 return transaction(ctx.state,()=>{
  const plan=releasePlan(ctx,{id:found.script.id});
  if(plan.blocked)throw Object.assign(Error('task_started'),{status:409,tasks:plan.tasks.filter(item=>item.started).map(item=>item.task.id)});
  for(const {task} of plan.tasks)deleteTask(ctx.state,{id:task.id,actor:ctx.me.id,now:ctx.now});
  const done=releaseClaim(ctx.state,{id:found.script.id,account:ctx.me.id,now:ctx.now,force:claim.account!==ctx.me.id});
  const withdrawn=plan.tasks.map(item=>item.task.id);
  recordScript(ctx,found.script.id,{before:{claim:claim.account,group:claim.group},after:{claim:null,tasks:withdrawn}});
  return {...done,tasks:withdrawn};
 });
}

/**
 * Give a drama a task row again (进任务): for a drama its group holds without a live row, by anyone of that group.
 * @param {object} ctx Request context.
 * @param {{id:number}} input Any script of the drama.
 * @returns {{task:number|null}} The row made, or null when one was there.
 * @throws {Error} 404 when nobody holds it; 403 for someone outside the group it is held for.
 */
export function holdTaskDrama(ctx,{id}){
 const found=scriptOf(ctx,id),claim=found.script.claim;
 if(!claim?.group)throw refuse('not_found',404);
 if(!manages(ctx.scope)&&!groupsOf(ctx).members.get(claim.group)?.has(ctx.me.id))throw refuse('forbidden',403);
 return transaction(ctx.state,()=>({task:taskForClaim(ctx,{scriptId:found.script.id,title:found.script.title,account:claim.account,group:claim.group,via:'library'})?.id??null}));
}

/**
 * Hand a drama to someone, or clear it (`to` null, which puts it back as 放回 does: its rows that have not started are
 * withdrawn); a drama handed on is held for that person's group, which gets a task row for it.
 * @param {object} ctx Request context.
 * @param {{id:number,to:string|null}} input Any script of the drama and the account to give it to.
 * @returns {{changed:boolean,claim:{account:string,at:number,group:string|null}|null}} The hold afterwards.
 * @throws {Error} 403 `forbidden`; 409 `no_group` when that person is in no group, `task_started` when clearing a drama whose row started.
 */
export function assignDrama(ctx,{id,to}){
 const found=scriptOf(ctx,id);
 const target=to||null;
 checkClaimTarget(ctx,target);
 const group=target?placeOf(ctx).groupOf(target):null;
 if(target&&!group)throw refuse('no_group',409);
 if(!target){const claim=found.script.claim;if(!claim)return {changed:false,claim:null};putBack(ctx,found,claim);return {changed:true,claim:null};}
 // The new hold and the row's move to the new group are one change; handing it to the person who already has it is
 // no change at all, so nothing is recorded.
 return transaction(ctx.state,()=>{
  const before=found.script.claim,done=assignClaim(ctx.state,{id:found.script.id,to:target,group,now:ctx.now});
  if(!done.changed)return done;
  if(target)taskForClaim(ctx,{scriptId:found.script.id,title:found.script.title,account:target,group,via:'library'});
  recordScript(ctx,found.script.id,{before:{claim:before?.account??null,group:before?.group??null},after:{claim:target,group}});
  return done;
 });
}

/**
 * Upload a script on the web (owner 12-03), from one of two places. From 剧本库 (`entry` 'library') anyone in a group,
 * and the owner and full administrators, adds it to the shared library unselected; `select` selects it for the
 * uploader's group straight away. From 任务表 (`entry` 'tasks', 上传剧本并建任务) those who add task rows add it and hold
 * it for a group with its row: a lead for their own group, the owner and administrators for the group they name.
 * @param {object} ctx Request context.
 * @param {{entry:'library'|'tasks',title:string,text:string,source:string,drama?:string,rid:string,into?:number|null,select?:boolean,group?:string|null}} input
 * @returns {{id:number,created:boolean,episodes:number,before:number,claim:object|null,task:number|null}} The script, whether this try stored it, its episodes, the characters before its first episode, and its hold and row.
 * @throws {Error} 403 `forbidden`; 400 `group_required` and the upload's refusals (`uploadScript`); 409 those of selecting.
 */
export function uploadScriptFor(ctx,{entry,title,text,source,drama,rid,into=null,select=false,group:named=null}){
 const {place,groupOf}=placeOf(ctx),admin=manages(ctx.scope),mine=groupOf(ctx.me.id);
 let group=null;
 if(entry==='tasks'){
  if(!rightsOf(ctx,place).create)throw refuse('forbidden',403);
  group=admin?named:rowGroupOf(ctx,place,named);
  if(!group||!place.groups.has(group))throw refuse('group_required',400);
 }else{
  if(!admin&&!mine)throw refuse('forbidden',403);
  if(select)group=ownGroup(ctx);
 }
 return transaction(ctx.state,()=>{
  const stored=uploadScript(ctx.state,{title,text,source,drama,rid,into,account:ctx.me.id,accountName:ctx.me.name,group:ctx.names.departmentOf(ctx.me.id),
   mayAddToAny:admin,heldByOthers:claim=>claim.group===null?claim.account!==ctx.me.id:!place.members.get(claim.group)?.has(ctx.me.id),now:ctx.now});
  if(stored.created){
   setTags(ctx.state,{id:stored.id,kind:'source',values:[stored.source],actor:ctx.me.id,now:ctx.now});
   // 风格 (owner 12-07): a script uploaded new takes the default; the person can change it on the script page.
   if(ctx.config?.defaultCategory&&stored.version===1)fillCategory(ctx.state,{id:stored.id,value:ctx.config.defaultCategory,actor:SYSTEM,action:'default',now:ctx.now});
   recordScript(ctx,stored.id,{after:{uploaded:{source:stored.source,entry}}});
  }
  const found=getScript(ctx.state,stored.id);
  // The row of an upload that selects is the group's own script: deleting the row deletes the script too (`deleteTaskRow`).
  const held=group?holdFor(ctx,{found,account:ctx.me.id,group,via:'upload'}):null;
  return {...stored,claim:held?.claim??found.script.claim,task:held?.task??null};
 });
}
/**
 * Archive a drama nobody holds, or restore an archived one.
 * @param {object} ctx Request context.
 * @param {{id:number,archive:boolean}} input Any script of the drama, and true to archive, false to restore.
 * @returns {{changed:boolean}} Whether anything changed.
 */
export function shelveDrama(ctx,{id,archive}){
 const found=scriptOf(ctx,id);
 if(!mayShelve(ctx))throw refuse('forbidden',403);
 const done=archive?archiveDrama(ctx.state,{id:found.script.id,actor:ctx.me.id,now:ctx.now}):restoreDrama(ctx.state,{id:found.script.id,now:ctx.now});
 if(done.changed)recordScript(ctx,found.script.id,{after:{archived:archive}});
 return done;
}
/**
 * 定稿 one version of a script; the caller has asked the person once more.
 * @param {object} ctx Request context.
 * @param {{id:number,version:number}} input Script and the version the viewer looked at.
 * @returns {{changed:boolean}} Whether it was not final before.
 */
export function finalize(ctx,{id,version}){
 const found=scriptOf(ctx,id);
 if(!canEditScript(ctx,found))throw refuse('forbidden',403);
 const done=finalizeScript(ctx.state,{id:found.script.id,account:ctx.me.id,now:ctx.now,version,force:true});
 if(done.changed)recordScript(ctx,found.script.id,{before:{status:found.script.status},after:{status:'final'}});
 return done;
}
/**
 * Withdraw 定稿, so the script can be worked on again; the caller has asked the person once more.
 * @param {object} ctx Request context.
 * @param {{id:number}} input Script.
 * @returns {{changed:boolean}} Whether it was final.
 */
export function withdrawFinal(ctx,{id}){
 if(!mayWithdrawFinal(ctx))throw refuse('forbidden',403);
 const found=scriptOf(ctx,id),done=unfinalizeScript(ctx.state,{id:found.script.id,account:ctx.me.id,now:ctx.now});
 if(done.changed)recordScript(ctx,found.script.id,{before:{status:'final'},after:{status:'checking'}});
 return done;
}
/**
 * Save one episode as the script's next version.
 * @param {object} ctx Request context.
 * @param {{id:number,order:number,content:string,version:number}} input Script, episode, its new text and the version it was edited on.
 * @returns {{version:number,created:boolean}} The current version afterwards.
 */
export function editScriptEpisode(ctx,{id,order,content,version}){
 const found=scriptOf(ctx,id);
 if(!canEditScript(ctx,found))throw refuse('forbidden',403);
 const saved=editEpisode(ctx.state,{id:found.script.id,order,content,baseVersion:version,account:ctx.me.id,name:ctx.me.name,now:ctx.now,force:true});
 if(saved.created)recordScript(ctx,found.script.id,{after:{episode:order,version:saved.version}});
 return saved;
}

/**
 * Set one kind of a script's tags (受众, 题材, 标签) or lineage (来源, 做法, 上一版, 原剧): whoever may change the script, even
 * once it is final, since these are not its text. From then on the system no longer guesses that kind. With `infer` it
 * is Muse's inference (script-origins.mjs `setTags`): marked 「Muse 推断」, and a kind a person set is left alone.
 * @param {object} ctx Request context.
 * @param {{id:number,kind:string,values:unknown,infer?:boolean}} input Script, kind, the values it should hold, and whether it is an inference.
 * @returns {{entry:number|null,values:string[],kept?:true}} The tag log entry (null when nothing changed), the values, and `kept` when an inference met a person's choice.
 */
export function setScriptTags(ctx,{id,kind,values,infer=false}){
 const found=scriptOf(ctx,id);
 if(!canEditScript(ctx,found))throw refuse('forbidden',403);
 return transaction(ctx.state,()=>{
  const made=setTags(ctx.state,{id:found.script.id,kind,values,actor:ctx.me.id,now:ctx.now,infer});
  if(made.entry)recordScript(ctx,found.script.id,{after:{tags:kind,entry:made.entry}});
  return made;
 });
}
/**
 * Set several kinds of a script's tags and lineage as one change, as the page's forms and `scripts.lineage` send them.
 * Who may change the script is checked once, before any write: a new 上一版 moves the script into another drama, whose
 * claim would otherwise decide the kinds written after it. A drama's name sent without a 来源 also replaces a recorded
 * 原创 or 商务购本, which would otherwise keep the name from showing.
 * @param {object} ctx Request context.
 * @param {{id:number,set:Record<string,unknown>,infer?:boolean}} input Script, the values by kind, and whether they are Muse's inference.
 * @returns {Record<string,{entry:number|null,values:string[],kept?:true}>} What `setTags` answered for each kind.
 */
export function setScriptKinds(ctx,{id,set,infer=false}){
 const found=scriptOf(ctx,id);
 if(!canEditScript(ctx,found))throw refuse('forbidden',403);
 const named=typeof set.drama==='string'&&set.drama.trim()!==''&&!Object.hasOwn(set,'source');
 const replaces=named&&['original','purchase'].includes(lineageReader(ctx.state)(found.script.id)?.from.kind);
 return transaction(ctx.state,()=>Object.fromEntries(Object.entries(replaces?{...set,source:'other'}:set).map(([kind,values])=>{
  const made=setTags(ctx.state,{id:found.script.id,kind,values,actor:ctx.me.id,now:ctx.now,infer});
  if(made.entry)recordScript(ctx,found.script.id,{after:{tags:kind,entry:made.entry}});
  return [kind,made];
 })));
}

/**
 * 撤回 a tag change while what it set is still there (409 `superseded` otherwise), or 恢复 what a change set.
 * @param {object} ctx Request context.
 * @param {{id:number,entry:number,restore?:boolean}} input Script, the tag log entry, and whether to restore instead.
 * @returns {{entry:number|null}} The new tag log entry.
 */
export function undoScriptTag(ctx,{id,entry,restore=false}){
 const found=scriptOf(ctx,id);
 if(!canEditScript(ctx,found))throw refuse('forbidden',403);
 return transaction(ctx.state,()=>{
  const made=(restore?restoreTagEntry:undoTagEntry)(ctx.state,{id:found.script.id,entry,actor:ctx.me.id,now:ctx.now});
  if(made.entry)recordScript(ctx,found.script.id,{after:{tags:restore?'restore':'undo',entry:made.entry,of:entry}});
  return made;
 });
}

// ---- 任务表 ----

const taskPlace=ctx=>{const place=groupsOf(ctx);return {place,rights:rightsOf(ctx,place),checks:{isPerson:id=>ctx.names.members.some(member=>member.id===id),isLead:id=>place.groups.has(id),isDisabled:id=>stoppedNow(ctx,id)}};};
const assignable=(ctx,rights,id,{hideInvisible=false}={})=>{
 const task=getTask(ctx.state,Number(id));
 const visible=task&&!task.deletedAt&&rights.sees(task);
 if(!visible&&(!task||hideInvisible))throw refuse('not_found',404);
 if(!visible||!rights.assigns(task))throw refuse('forbidden',403);
 return task;
};

/**
 * Read the current task and version for a Muse change. Missing and invisible tasks share a response.
 * @param {object} ctx Request context.
 * @param {number} id Task row number.
 * @returns {object} A visible task the caller may edit.
 */
export function editableTaskRow(ctx,id){
 return assignable(ctx,rightsOf(ctx,groupsOf(ctx)),id,{hideInvisible:true});
}

/**
 * Add a row for active crew. A lead's row is always in their own group.
 * @param {object} ctx Request context.
 * @param {{fields:Record<string,unknown>}} input The task fields.
 * @returns {{id:number,batch:number}} The new row.
 */
export function createTaskRow(ctx,{fields}){
 const {place,rights,checks}=taskPlace(ctx);
 if(!rights.create)throw refuse('forbidden',403);
 return createTask(ctx.state,{actor:ctx.me.id,fields:rights.allGroups?fields:{...fields,group:rowGroupOf(ctx,place,fields.group)},now:ctx.now,checks});
}
/**
 * Undo log entries the viewer may undo. If any would put a stopped account back on a task, the whole undo is refused.
 * A deleted row that comes back takes its drama back, and a row the undo deletes (undoing its 新建) puts its drama back,
 * as deleting it would (`deleteTaskRow`); all as one change.
 * @param {object} ctx Request context.
 * @param {{batches:number[]}} input The entries' batches (1–50).
 * @returns {object|null} The undo's own entry, or null when nothing of them still held.
 */
export function undoTaskEntries(ctx,{batches}){
 const {rights,checks}=taskPlace(ctx);
 if(!batches.length||batches.length>50||!batches.every(Number.isSafeInteger))throw refuse('invalid',400);
 const marks=batches.map(()=>'?').join(',');
 for(const row of ctx.state.prepare(`SELECT DISTINCT task_id task,tag_set "set" FROM task_log WHERE batch IN (${marks})`).all(...batches))
  if(!rights.undoes({task:row.task,set:row.set}))throw refuse('forbidden',403);
 return transaction(ctx.state,()=>{
  const rows=ctx.state.prepare(`SELECT DISTINCT task_id id,kind FROM task_log WHERE kind IN ('new','gone') AND batch IN (${marks})`).all(...batches);
  const done=undoBatches(ctx.state,{batches,actor:ctx.me.id,now:ctx.now,isDisabled:checks.isDisabled});
  for(const {id,kind} of rows){
   const task=getTask(ctx.state,id);
   if(!task?.script)continue;
   if(kind==='gone'&&!task.deletedAt)rejoinDrama(ctx,task);
   if(kind==='new'&&task.deletedAt)leaveDrama(ctx,task);
  }
  return done;
 });
}
// A row brought back takes its drama back: a script archived with it returns to the library, and the drama is held for
// the row's group again unless someone else selected it meanwhile (the row then stays, as any row can, without the hold).
function rejoinDrama(ctx,task){
 const found=getScript(ctx.state,task.script);
 if(!found)return;
 const restored=task.via==='upload'&&restoreDrama(ctx.state,{id:found.script.id,now:ctx.now}).changed;
 const account=task.createdBy??ctx.me.id;
 let held=false;
 if(!found.script.claim&&task.group){
  try{held=claimScript(ctx.state,{id:found.script.id,account,group:task.group,now:ctx.now}).changed;}
  catch(error){if(!['archived','held_by_other_group'].includes(error?.message))throw error;}
 }
 if(restored||held)recordScript(ctx,found.script.id,{after:{...held?{claim:account,group:task.group}:{},...restored?{archived:false}:{},task:{back:task.id}}});
}
/**
 * Put a row, or a tag set, back as it was at a log entry. A row restore that would add a stopped account is refused.
 * @param {object} ctx Request context.
 * @param {{batch:number,set?:string|null,task?:number|null}} input The entry, and the tag set or the row.
 * @returns {object|null} The restore's own entry, or null when it was already so.
 */
export function restoreTaskEntry(ctx,{batch,set=null,task=null}){
 const {rights,checks}=taskPlace(ctx);
 if(!Number.isSafeInteger(batch))throw refuse('invalid',400);
 if(set){if(!rights.tags||!Object.hasOwn(TAG_SETS,set))throw refuse('forbidden',403);return restoreSet(ctx.state,{set,batch,actor:ctx.me.id,now:ctx.now});}
 const row=getTask(ctx.state,Number(task));
 if(!row||!rights.undoes({task:row.id,set:null}))throw refuse('forbidden',403);
 return restoreTask(ctx.state,{task:row.id,batch,actor:ctx.me.id,now:ctx.now,isDisabled:checks.isDisabled});
}
/**
 * Add, rename, recolour, move or delete a tag.
 * @param {object} ctx Request context.
 * @param {{action:'new'|'rename'|'color'|'move'|'drop',id?:number,set?:string,name?:string,color?:string,to?:string|number|null}} input What to do; `to` is the new place (move) or the tag a deleted tag's rows get (drop).
 * @returns {object} The store's answer.
 */
export function changeTag(ctx,{action,id,set,name,color,to}){
 const {rights}=taskPlace(ctx),actor=ctx.me.id,now=ctx.now;
 if(!rights.tags)throw refuse('forbidden',403);
 if(action==='new')return addTag(ctx.state,{set:set??'',name:name??'',color:color??'',actor,now});
 if(action==='rename')return renameTag(ctx.state,{id,name:name??'',actor,now});
 if(action==='color')return colorTag(ctx.state,{id,color:color??'',actor,now});
 if(action==='move')return moveTag(ctx.state,{id,to:Number(to),actor,now});
 if(action==='drop')return dropTag(ctx.state,{id,to:to||null,actor,now});
 throw refuse('invalid',400);
}
/**
 * Delete a row the viewer may delete (owner 12-11: the task table is each group's list of dramas; `MEMBERS_DELETE`). When no live row works on
 * its drama any more, the drama is put back: free in the library for anyone to select. A row made by uploading its
 * script (`via` 'upload') deletes the group's own script too: the drama is archived, out of the library's list. The
 * task log keeps the row, and undoing the deletion (`undoTaskEntries`) brings all of it back.
 * @param {object} ctx Request context.
 * @param {{id:number}} input Row.
 * @returns {{batch:number,script:number|null,archived:boolean}} The deletion's batch, the drama put back (any of its scripts) and whether it was archived.
 */
export function deleteTaskRow(ctx,{id}){
 const {rights}=taskPlace(ctx),task=assignable(ctx,rights,id);
 if(!rights.deletes(task))throw refuse('forbidden',403);
 return transaction(ctx.state,()=>({...deleteTask(ctx.state,{id:task.id,actor:ctx.me.id,now:ctx.now}),...leaveDrama(ctx,task)}));
}
// A row just deleted puts its drama back when no live row works on it any more, and archives it when it was the
// group's own upload.
function leaveDrama(ctx,task){
 const found=task.script?getScript(ctx.state,task.script):null;
 if(!found||dramaTasksReader(ctx)(found.script.id).length)return {script:null,archived:false};
 const claim=found.script.claim;
 if(claim)releaseClaim(ctx.state,{id:found.script.id,account:ctx.me.id,now:ctx.now,force:true});
 const archived=task.via==='upload'&&archiveDrama(ctx.state,{id:found.script.id,actor:ctx.me.id,now:ctx.now}).changed;
 if(claim||archived)recordScript(ctx,found.script.id,{before:{claim:claim?.account??null,group:claim?.group??null},after:{claim:null,...archived?{archived:true}:{},task:{gone:task.id}}});
 return {script:found.script.id,archived};
}
/**
 * Make the same drama again in another style: a new row copying the drama's facts.
 * @param {object} ctx Request context.
 * @param {{id:number,style:string}} input The row to copy and the new row's style tag.
 * @returns {{id:number,batch:number}} The new row.
 */
export function againTaskRow(ctx,{id,style}){
 const {rights,checks}=taskPlace(ctx),task=assignable(ctx,rights,id);
 if(!rights.create)throw refuse('forbidden',403);
 return createTask(ctx.state,{actor:ctx.me.id,fields:{title:task.title,novel:task.novel,episodes:task.episodes,rights:task.rights,sheet:task.sheet,script:task.script,group:task.group,style:style??''},now:ctx.now,checks,from:task.id});
}
/**
 * Save a row's changed fields and new tags together under the row's version check.
 * @param {object} ctx Request context.
 * @param {{id:number,version:number,fields:Record<string,unknown>,newTags?:Record<string,{name:string,color:string}>,via?:'web'|'muse'}} input Row, version seen, new values, tags, and source of the edit.
 * @returns {object} The store's answer (changed fields, new version, batch).
 */
export function saveTaskRow(ctx,{id,version,fields,newTags={},via='web'}){
 return transaction(ctx.state,()=>{
  const {rights,checks}=taskPlace(ctx),task=assignable(ctx,rights,id,{hideInvisible:via==='muse'}),changes={...fields};
  if(!rights.allGroups)changes.group=task.group;
  for(const set of Object.keys(TAG_SETS)){
   const name=(newTags[set]?.name??'').trim();
   if(!name||!rights.tags)continue;
   const made=addTag(ctx.state,{set,name,color:TAG_COLORS.includes(newTags[set].color)?newTags[set].color:'blue',actor:ctx.me.id,now:ctx.now}).id;
   // 小说版权 takes several: a new one joins the row's list.
   changes[set]=set==='rights'?[...[changes.rights??task.rights].flat().filter(item=>item!==''&&item!==null&&item!==undefined),String(made)]:String(made);
  }
  return saveTask(ctx.state,{id:task.id,version,actor:ctx.me.id,via,changes,now:ctx.now,checks});
 });
}

// ---- 账号 ----

/**
 * Whether the viewer changes groups, leads and managers on the 账号 page: the owner and full administrators only.
 * Leads do not: the page is theirs to read neither (owner 11-29 named the owner and administrators), so no lead can move
 * a person out of another group. 部门 is Feishu's and nobody changes it here.
 * @param {object} ctx Request context.
 * @returns {boolean} Whether they may.
 */
export const mayRegroup=ctx=>manages(ctx.scope);

/** What a person's group, role or manager reads as in the record. */
export const NO_GROUP_LABEL='不在任何组',NO_MANAGER_LABEL='无';

/**
 * Where people stand now: the groups each is in (the group they lead left out), the group each leads, the groups without
 * a lead, and each manager.
 * @param {object} ctx Request context.
 * @returns {{groups:Map<string,string>,memberOf:(account:string)=>string[],headedBy:(account:string)=>string|null,leaderless:(account:string)=>string|null,managerOf:(account:string)=>string|null,managerLabel:(account:string)=>string,groupLabel:(groups:string[])=>string}} Lookups.
 */
function peopleNow(ctx){
 const {groups,leads}=currentPeople({org:ctx.org,state:ctx.state});
 const place=groupsOf({...ctx,groups,leads});
 const copy=withManagers(ctx.org.current()??{members:[]},overridesOf(ctx.state).managers);
 const managers=new Map((copy?.members??[]).map(member=>[member.id,member])),label=id=>id?ctx.names.nameOf(id):NO_MANAGER_LABEL;
 const headedBy=account=>[...place.heads].find(([,head])=>head===account)?.[0]??null;
 return {groups:place.groups,headedBy,
  memberOf:account=>[...place.members].filter(([id,set])=>set.has(account)&&place.heads.get(id)!==account).map(([id])=>id).sort(),
  // The first group without a lead the person is in: 「设为组长」 makes them its lead.
  leaderless:account=>[...place.members].find(([id,set])=>set.has(account)&&!place.heads.get(id))?.[0]??null,
  managerOf:account=>managers.get(account)?.managerAccountId||null,
  // Feishu may name a manager it gives no account for.
  managerLabel:account=>{const member=managers.get(account);return member?.managerAccountId?label(member.managerAccountId):member?.managerName||NO_MANAGER_LABEL;},
  groupLabel:list=>list.length?list.map(id=>place.groups.get(id)??ctx.names.nameOf(id)+'组').join('、'):NO_GROUP_LABEL};
}

/**
 * After a change of groups, leads or managers: the viewers file and the quota tick. Both are retried by the background
 * ticks on failure.
 * @param {object} ctx Request context.
 * @returns {void}
 */
function afterPeopleChange(ctx){
 const deps={config:ctx.config,org:ctx.org,state:ctx.state,now:ctx.now};
 try{writeViewers({...deps,records:ctx.records});}catch(error){console.error(JSON.stringify({level:'error',code:'viewers_write_failed',reason:String(error?.message??'').slice(0,60)}));}
 try{quotaTick({...deps,records:ctx.records()});}catch(error){console.error(JSON.stringify({level:'error',code:'quota_tick_failed',reason:String(error?.message??'').slice(0,60)}));}
}

/**
 * Clear the shares of people who are no longer in the group that gave them (owner 11-29 「换组清零退回原组」), inside the
 * change's own transaction, with the groups as the change left them, and note them on the batch so its undo gives them
 * back. A group without a lead keeps its people's shares.
 * @param {object} ctx Request context.
 * @param {number} batch The change's batch.
 * @returns {void}
 */
function clearShares(ctx,batch){
 const listed=new Set((ctx.org.current()?.members??[]).map(member=>member.id));
 if(!listed.size)return;
 const cleared=clearMovedQuotas(ctx.state,{groups:groupPeople({org:ctx.org,state:ctx.state,owner:ctx.config.roles.owner}),listed,now:ctx.now});
 noteQuota(ctx.state,{batch,kind:'cleared',items:cleared});
}

/**
 * Change one field of several people at once, as one logged batch that takes effect at once.
 * - `group`: `value` is a group (the account it is named by) or '' (不在任何组). A lead named among the people keeps the
 *   group they lead; one moved to the group they lead is left as they are.
 * - `lead`: true makes a person 组长: of the first group without a lead they are in, which they take over with its people,
 *   amount and shares (owner 11-30), else of a group of their own. False makes them 组员: the group they led stays, with
 *   everyone and every share in it, marked 「缺组长」 until someone takes it over. Two people of one group without a lead
 *   cannot both take it over.
 * - `manager`: `value` is a person's account or '' (no 上级); a person is never their own.
 * People already so are left out of the batch. Nobody changes the owner, who sees everyone whatever groups say.
 * @param {object} ctx Request context.
 * @param {{accounts:string[],field:string,value:string|boolean}} input People (1–200), the field and its new value.
 * @returns {{batch:number|null,changed:number,targets:Array<{target:string,field:string}>}} The batch (null when nobody needed the change), how many fields changed, and each changed person (or, for `head`, group) with its field.
 * @throws {Error} 403 `forbidden` or `owner_protected`; 400 `invalid_field` (部门 among them), `nobody`, `unknown_person`, `invalid_group`, `invalid_manager`, `one_lead`.
 */
export function regroupPeople(ctx,{accounts,field,value}){
 if(!mayRegroup(ctx))throw refuse('forbidden',403);
 if(!['group','lead','manager'].includes(field))throw refuse('invalid_field',400);
 const people=[...new Set(accounts)];
 if(!people.length||people.length>200)throw refuse('nobody',400);
 const members=new Set(ctx.names.members.map(member=>member.id));
 if(!people.every(account=>members.has(account)))throw refuse('unknown_person',400);
 if(people.includes(ctx.config.roles.owner))throw refuse('owner_protected',403);
 const now=peopleNow(ctx),changes=[];
 if(field==='group'){
  if(typeof value!=='string'||value!==''&&!now.groups.has(value))throw refuse('invalid_group',400);
  const after=value?now.groupLabel([value]):NO_GROUP_LABEL;
  for(const account of people){
   if(value&&now.headedBy(account)===value)continue;
   const before=now.memberOf(account);
   if(before.join()===(value?[value]:[]).join())continue;
   changes.push({account,field,value,before:now.groupLabel(before),after});
  }
 }else if(field==='lead'){
  if(typeof value!=='boolean')throw refuse('invalid_field',400);
  const taken=new Set();
  for(const account of people){
   const led=now.headedBy(account);
   if(value){
    if(led)continue;
    const group=now.leaderless(account);
    if(!group){changes.push({account,field:'lead',value:true,before:'组员',after:'组长'});continue;}
    if(taken.has(group))throw refuse('one_lead',400);
    taken.add(group);
    changes.push({account:group,field:'head',value:account,before:LEADLESS,after:ctx.names.nameOf(account),subject:now.groups.get(group)?.replace(`（${LEADLESS}）`,'')});
   }else if(led)changes.push({account:led,field:'head',value:'',before:ctx.names.nameOf(account),after:LEADLESS,subject:now.groups.get(led)});
  }
 }else{
  if(typeof value!=='string'||value!==''&&!members.has(value))throw refuse('invalid_manager',400);
  for(const account of people){
   if(account===value||(now.managerOf(account)??'')===value)continue;
   changes.push({account,field,value,before:now.managerLabel(account),after:value?ctx.names.nameOf(value):NO_MANAGER_LABEL});
  }
 }
 if(!changes.length)return {batch:null,changed:0,targets:[]};
 const batch=transaction(ctx.state,()=>{const made=writePeople(ctx.state,{changes,actor:ctx.me.id,now:ctx.now});clearShares(ctx,made);return made;});
 afterPeopleChange(ctx);
 return {batch,changed:changes.length,targets:changes.map(change=>({target:change.account,field:change.field}))};
}

/**
 * 撤回 a batch of the 账号 page while every field it set still holds; the undo is a batch of its own. The shares the
 * batch cleared come back (owner 11-30) to the people who are in the group that gave them again, out of that group's
 * monthly amount as far as it still has room, all in the undo's transaction; what did not fit is noted as `missing`.
 * @param {object} ctx Request context.
 * @param {{batch:number}} input The batch.
 * @returns {{batch:number,restored:Array<{account:string,group:string,fen:number,missing:number}>,targets:Array<{target:string,field:string}>}} The undo's batch, the shares given back, and each person (or group) the undo changed with its field.
 * @throws {Error} 403 `forbidden`; 400 `invalid`; 404 `not_found`; 409 `undone` or `superseded`.
 */
export function undoPeopleChange(ctx,{batch}){
 if(!mayRegroup(ctx))throw refuse('forbidden',403);
 if(!Number.isSafeInteger(batch)||batch<1)throw refuse('invalid',400);
 const made=transaction(ctx.state,()=>{
  const undo=undoPeople(ctx.state,{batch,actor:ctx.me.id,now:ctx.now});
  clearShares(ctx,undo);
  const groups=groupPeople({org:ctx.org,state:ctx.state,owner:ctx.config.roles.owner});
  const restored=quotaNotes(ctx.state,batch).filter(item=>item.kind==='cleared'&&groups.get(item.group)?.has(item.account))
   .map(item=>restoreShare(ctx.state,{account:item.account,group:item.group,fen:item.fen,now:ctx.now}));
  noteQuota(ctx.state,{batch:undo,kind:'restored',items:restored});
  const targets=peopleLog(ctx.state,{batch:undo})[0].rows.map(row=>({target:row.account,field:row.field}));
  return {batch:undo,restored,targets};
 });
 afterPeopleChange(ctx);
 return made;
}
