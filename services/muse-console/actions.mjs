/**
 * The console's changes with their rights, shared by the web forms (server.mjs) and Muse (muse-api.mjs), so who may do
 * what is written once.
 *
 * Each action takes the request context (server.mjs `contextOf`) and a plain input: it checks the viewer's rights, makes
 * and records the change, and returns what the store returned. It throws an error whose `status` says why: 403 when the
 * viewer may not, 404 when the subject does not exist, 400 for a bad input, 409 when the subject's state refuses it
 * (`message` is the store's code, for example `claimed_by_other` with the `claim`, `final_locked`, `version_changed`).
 * Callers turn those into pages or answers; nothing here renders or reads a request.
 */
import {manages} from './access.mjs';
import {recordChange,transaction} from './state.mjs';
import {getScript,claimScript,releaseClaim,assignClaim,archiveDrama,restoreDrama,finalizeScript,unfinalizeScript,editEpisode} from './scripts.mjs';
import {groupsOf,rightsOf,taskForClaim} from './taskdata.mjs';
import {setTags,undoTagEntry,restoreTagEntry} from './script-origins.mjs';
import {TAG_SETS,TAG_COLORS,createTask,saveTask,deleteTask,getTask,addTag,renameTag,colorTag,moveTag,dropTag,undoBatches,restoreTask,restoreSet} from './tasks.mjs';

const refuse=(code,status)=>Object.assign(Error(code),{status});

// ---- 剧本库 ----

/**
 * Whether the viewer may change a script (owner 11-29): whoever holds its drama, the owner, full administrators, and
 * the lead of the holder's own group. Nobody else: the script's maker has no say in it, the maker's lead only counts
 * when that lead is also the holder's lead (the same group), and another group's lead never does. An unclaimed script
 * is claimed first.
 * @param {object} ctx Request context.
 * @param {{script:{claim:{account:string}|null}}} found Script from `getScript`.
 * @returns {boolean} Whether the viewer may change it.
 */
export function canEditScript(ctx,found){
 if(manages(ctx.scope))return true;
 const claim=found.script.claim;
 return !!claim&&(claim.account===ctx.me.id||!!ctx.leads.get(ctx.me.id)?.has(claim.account));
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
/**
 * Whether the viewer withdraws 定稿: leads, the owner and full administrators (owner 11-28).
 * @param {object} ctx Request context.
 * @returns {boolean} Whether they may.
 */
export const mayWithdrawFinal=ctx=>manages(ctx.scope)||ctx.scope.role==='lead';
/**
 * The people the viewer may hand a drama to, by name.
 * @param {object} ctx Request context.
 * @returns {[string,string][]} Account and name, sorted by name; empty when the viewer hands nothing on.
 */
export function claimAssignees(ctx){
 if(!mayAssignClaims(ctx))return [];
 const everyone=manages(ctx.scope)?ctx.names.members.filter(member=>!member.disabled).map(member=>member.id):[...(ctx.leads.get(ctx.me.id)?.keys()??[])];
 return [...new Set(everyone)].map(id=>[id,ctx.names.nameOf(id)]).sort((a,b)=>a[1].localeCompare(b[1],'zh-CN'));
}

const scriptOf=(ctx,id)=>{const found=getScript(ctx.state,Number(id));if(!found)throw refuse('not_found',404);return found;};
const recordScript=(ctx,id,change)=>recordChange(ctx.state,{at:ctx.now,actor:ctx.me.id,kind:'script',subject:String(id),...change});

/**
 * Claim a script's drama for the viewer; their group's task table gets a row for it.
 * @param {object} ctx Request context.
 * @param {{id:number}} input Any script of the drama.
 * @returns {{changed:boolean,claim:{account:string,at:number}}} The claim afterwards.
 */
export function claimDrama(ctx,{id}){
 const found=scriptOf(ctx,id);
 // The claim and its task row are one change: a row that cannot move takes the claim back too, so retrying the claim
 // does the whole thing again.
 return transaction(ctx.state,()=>{
  const made=claimScript(ctx.state,{id:found.script.id,account:ctx.me.id,now:ctx.now});
  if(made.changed){recordScript(ctx,found.script.id,{after:{claim:ctx.me.id}});taskForClaim(ctx,{scriptId:found.script.id,title:found.script.title,account:ctx.me.id});}
  return made;
 });
}
/**
 * Give a drama up (its claimant) or take it back (the claimant's lead, administrators, the owner).
 * @param {object} ctx Request context.
 * @param {{id:number}} input Any script of the drama.
 * @returns {{changed:boolean,claim:{account:string,at:number}|null}} The claim before.
 */
export function releaseDrama(ctx,{id}){
 const found=scriptOf(ctx,id),claim=found.script.claim;
 if(!claim)throw refuse('not_found',404);
 const own=claim.account===ctx.me.id;
 if(!own&&!(manages(ctx.scope)||ctx.leads.get(ctx.me.id)?.has(claim.account)))throw refuse('forbidden',403);
 const done=releaseClaim(ctx.state,{id:found.script.id,account:ctx.me.id,now:ctx.now,force:!own});
 recordScript(ctx,found.script.id,{before:{claim:claim.account},after:{claim:null}});
 return done;
}
/**
 * Hand a drama to someone, or clear it (`to` null); the new claimant's group gets a task row for it.
 * @param {object} ctx Request context.
 * @param {{id:number,to:string|null}} input Any script of the drama and the account to give it to.
 * @returns {{changed:boolean,claim:{account:string,at:number}|null}} The claim afterwards.
 */
export function assignDrama(ctx,{id,to}){
 const found=scriptOf(ctx,id);
 if(!mayAssignClaims(ctx))throw refuse('forbidden',403);
 const target=to||null,allowed=manages(ctx.scope)?ctx.names.members.map(member=>member.id):[...(ctx.leads.get(ctx.me.id)?.keys()??[])];
 if(target&&!allowed.includes(target))throw refuse('forbidden',403);
 // The new claim and the row's move to the new group are one change; handing it to the person who already has it is
 // no change at all, so nothing is recorded.
 return transaction(ctx.state,()=>{
  const before=found.script.claim,done=assignClaim(ctx.state,{id:found.script.id,to:target,now:ctx.now});
  if(!done.changed)return done;
  if(target)taskForClaim(ctx,{scriptId:found.script.id,title:found.script.title,account:target});
  recordScript(ctx,found.script.id,{before:{claim:before?.account??null},after:{claim:target}});
  return done;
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
 * Set one kind of a script's tags (题材, 受众 or 标签) as a person: whoever may change the script, even once it is final,
 * since tags are not its text. From then on the system no longer guesses that kind.
 * @param {object} ctx Request context.
 * @param {{id:number,kind:string,values:string[]}} input Script, kind and the values it should hold.
 * @returns {{entry:number|null,values:string[]}} The tag log entry (null when nothing changed) and the values.
 */
export function setScriptTags(ctx,{id,kind,values}){
 const found=scriptOf(ctx,id);
 if(!canEditScript(ctx,found))throw refuse('forbidden',403);
 return transaction(ctx.state,()=>{
  const made=setTags(ctx.state,{id:found.script.id,kind,values,actor:ctx.me.id,now:ctx.now});
  if(made.entry)recordScript(ctx,found.script.id,{after:{tags:kind,entry:made.entry}});
  return made;
 });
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

const taskPlace=ctx=>{const place=groupsOf(ctx);return {rights:rightsOf(ctx,place),checks:{isPerson:id=>ctx.names.members.some(member=>member.id===id),isLead:id=>place.groups.has(id)}};};
const assignable=(ctx,rights,id)=>{
 const task=getTask(ctx.state,Number(id));
 if(!task||task.deletedAt||!rights.sees(task)||!rights.assigns(task))throw refuse(task?'forbidden':'not_found',task?403:404);
 return task;
};

/**
 * Add a row; a lead's row is always their own group's.
 * @param {object} ctx Request context.
 * @param {{fields:Record<string,string>}} input Form values (title, group, script, episodes, style, sheet).
 * @returns {{id:number,batch:number}} The new row.
 */
export function createTaskRow(ctx,{fields}){
 const {rights,checks}=taskPlace(ctx);
 if(!rights.create)throw refuse('forbidden',403);
 return createTask(ctx.state,{actor:ctx.me.id,fields:rights.allGroups?fields:{...fields,group:ctx.me.id},now:ctx.now,checks});
}
/**
 * Undo log entries, each of which the viewer may undo.
 * @param {object} ctx Request context.
 * @param {{batches:number[]}} input The entries' batches (1–50).
 * @returns {object|null} The undo's own entry, or null when nothing of them still held.
 */
export function undoTaskEntries(ctx,{batches}){
 const {rights}=taskPlace(ctx);
 if(!batches.length||batches.length>50||!batches.every(Number.isSafeInteger))throw refuse('invalid',400);
 for(const row of ctx.state.prepare(`SELECT DISTINCT task_id task,tag_set "set" FROM task_log WHERE batch IN (${batches.map(()=>'?').join(',')})`).all(...batches))
  if(!rights.undoes({task:row.task,set:row.set}))throw refuse('forbidden',403);
 return undoBatches(ctx.state,{batches,actor:ctx.me.id,now:ctx.now});
}
/**
 * Put a row, or a tag set, back as it was at a log entry.
 * @param {object} ctx Request context.
 * @param {{batch:number,set?:string|null,task?:number|null}} input The entry, and the tag set or the row.
 * @returns {object|null} The restore's own entry, or null when it was already so.
 */
export function restoreTaskEntry(ctx,{batch,set=null,task=null}){
 const {rights}=taskPlace(ctx);
 if(!Number.isSafeInteger(batch))throw refuse('invalid',400);
 if(set){if(!rights.tags||!Object.hasOwn(TAG_SETS,set))throw refuse('forbidden',403);return restoreSet(ctx.state,{set,batch,actor:ctx.me.id,now:ctx.now});}
 const row=getTask(ctx.state,Number(task));
 if(!row||!rights.undoes({task:row.id,set:null}))throw refuse('forbidden',403);
 return restoreTask(ctx.state,{task:row.id,batch,actor:ctx.me.id,now:ctx.now});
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
 * Delete a row the viewer assigns.
 * @param {object} ctx Request context.
 * @param {{id:number}} input Row.
 * @returns {object} The deletion's entry.
 */
export function deleteTaskRow(ctx,{id}){
 const {rights}=taskPlace(ctx),task=assignable(ctx,rights,id);
 return deleteTask(ctx.state,{id:task.id,actor:ctx.me.id,now:ctx.now});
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
 return createTask(ctx.state,{actor:ctx.me.id,fields:{title:task.title,novel:task.novel,episodes:task.episodes,rights:task.rights,sheet:task.sheet,script:task.script,group:rights.allGroups?task.group:ctx.me.id,style:style??''},now:ctx.now,checks,from:task.id});
}
/**
 * Save a row's changed fields; tags named in a 「新建标签」 box are added first and chosen.
 * @param {object} ctx Request context.
 * @param {{id:number,version:number,fields:Record<string,unknown>,newTags?:Record<string,{name:string,color:string}>}} input Row, the version it was edited on, its form fields and new tags by set.
 * @returns {object} The store's answer (changed fields, new version, batch).
 */
export function saveTaskRow(ctx,{id,version,fields,newTags={}}){
 const {rights,checks}=taskPlace(ctx),task=assignable(ctx,rights,id),changes={...fields};
 if(!rights.allGroups)changes.group=task.group;
 for(const set of Object.keys(TAG_SETS)){
  const name=(newTags[set]?.name??'').trim();
  if(name&&rights.tags)changes[set]=String(addTag(ctx.state,{set,name,color:TAG_COLORS.includes(newTags[set].color)?newTags[set].color:'blue',actor:ctx.me.id,now:ctx.now}).id);
 }
 return saveTask(ctx.state,{id:task.id,version,actor:ctx.me.id,changes,now:ctx.now,checks});
}
