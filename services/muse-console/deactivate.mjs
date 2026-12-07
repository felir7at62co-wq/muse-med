/**
 * What the console does when the organization marks an account disabled: the work that account held goes back to
 * the pool. A drama it claimed becomes free again (its 30 days start over), and its task rows keep their place but
 * lose 编辑, 生成 and 资产师 so the group's lead can assign them again. A stopped account that is a group lead is not
 * handed a successor automatically: its rows keep their group, and the console records that the group needs a new
 * lead for an administrator to decide. Nothing is deleted and no other account's work is touched.
 *
 * The organization snapshot is the only trigger (server.mjs calls `reconcileDisabledMembers` from `onOrganization`
 * after `org.update`). There is no comparison with an earlier snapshot, so accounts already disabled in the first
 * snapshot of a deployment are handled on that first run.
 *
 * Every release, retreat and lead notice is one change of the person, naming the drama or task. The work runs in one
 * transaction: a failure rolls back both the changes and their records, and the next snapshot tries again. Releases
 * and retreats are idempotent — what the first run freed or cleared is no longer held — and a lead notice is written
 * only when the changes table has none for that person yet.
 */
import {recordChange,transaction} from './state.mjs';
import {releaseClaimsOf} from './scripts.mjs';
import {unassignTasksOf} from './tasks.mjs';

/**
 * Hand a stopped account's work back after an organization snapshot.
 * @param {{state:import('node:sqlite').DatabaseSync,org:{current:()=>object|null},now:number,record?:(change:object)=>void}} input
 * The state database, the organization store already updated with the snapshot, the time of the release, and where a
 * change record goes (default `recordChange` on `state`).
 * @returns {{claims:Array<{account:string,drama:string,scriptId:number|null,claimedAt:number}>,
 * tasks:Array<{account:string,task:number,fields:string[]}>,
 * leads:Array<{account:string,tasks:number[]}>}} The dramas released and the task rows retreated this run, and every
 * stopped account that still leads rows (it stays until an administrator assigns the group again, so the same
 * accounts are reported on later runs while their notice is written once); all empty when the snapshot disabled
 * nobody who held work.
 */
export function reconcileDisabledMembers({state,org,now,record=change=>recordChange(state,change)}){
 const copy=org?.current?.()??null;
 const accounts=[...new Set((copy?.members??[]).filter(member=>member?.disabled===true&&typeof member.id==='string'&&member.id).map(member=>member.id))];
 if(!accounts.length)return {claims:[],tasks:[],leads:[]};
 return transaction(state,()=>{
  const claims=[],tasks=[],leads=[];
  const noticed=state.prepare("SELECT 1 FROM changes WHERE kind='account-disabled-lead' AND subject=? LIMIT 1");
  for(const account of accounts){
   for(const released of releaseClaimsOf(state,{account,now})){
    record({at:now,actor:'system',kind:'account-disabled',subject:account,
     before:{drama:released.drama,account,claimedAt:released.claimedAt},
     after:{drama:released.drama,scriptId:released.scriptId,note:'账号停用，自动释放'}});
    claims.push({account,...released});
   }
   for(const row of unassignTasksOf(state,{account,now,actor:'system'})){
    record({at:now,actor:'system',kind:'account-disabled',subject:account,
     before:{task:row.task,removed:row.removed},
     after:{task:row.task,fields:row.fields,note:'账号停用，退回组里'}});
    tasks.push({account,task:row.task,fields:row.fields});
   }
   const led=state.prepare('SELECT id FROM tasks WHERE deleted_at IS NULL AND group_lead=? ORDER BY id').all(account).map(row=>row.id);
   if(!led.length)continue;
   leads.push({account,tasks:led});
   if(!noticed.get(account))record({at:now,actor:'system',kind:'account-disabled-lead',subject:account,
    after:{note:'账号停用，组长待重新指派',tasks:led}});
  }
  return {claims,tasks,leads};
 });
}
