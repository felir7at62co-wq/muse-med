import test from 'node:test';
import assert from 'node:assert/strict';
import {openState,changes} from './state.mjs';
import {STATE_SCHEMAS} from './server.mjs';
import {addVersion,claimScript,claimKeyOf,claimOfScript} from './scripts.mjs';
import {createTask,getTask} from './tasks.mjs';
import {reconcileDisabledMembers} from './deactivate.mjs';

const NOW=1_700_000_000_000;
const DAY=86_400_000;

const fresh=()=>openState(':memory:',{schemas:STATE_SCHEMAS});
const member=(id,disabled)=>({id,name:id,admin:false,disabled,departmentPaths:null,managerName:null,managerAccountId:null,jobTitle:null});
const orgOf=members=>({current:()=>({at:1,organization:{status:'ok',departments:[]},members})});
const freeSince=(db,key)=>db.prepare('SELECT free_since FROM script_dramas WHERE drama=?').get(key)?.free_since??null;

function seed(db){
 const episodes=[{order:1,title:'一',content:'甲'}];
 const summer=addVersion(db,{scriptKey:'k1',meta:{title:'盛夏'},episodes,submittedAt:1}).id;
 const winter=addVersion(db,{scriptKey:'k2',meta:{title:'寒冬'},episodes,submittedAt:1}).id;
 // Owner 12-03: a drama is held for a group; both are held for u2's group.
 claimScript(db,{id:summer,account:'u1',group:'u2',now:5});
 claimScript(db,{id:winter,account:'u2',group:'u2',now:6});
 const task=createTask(db,{actor:'u2',fields:{title:'人间烟火',group:'u2',editor:'u1',gens:['u1','u3'],asset:'u1'},now:10}).id;
 db.prepare('UPDATE tasks SET stage=2 WHERE id=?').run(task);
 const other=createTask(db,{actor:'u2',fields:{title:'另一部',group:'u2',editor:'u2'},now:11}).id;
 return {summer,winter,task,other};
}

test('a stopped account gives up its dramas: the claim is released and the 30 days start again at now',()=>{
 const db=fresh(),ids=seed(db),org=orgOf([member('u1',true),member('u2',false)]);
 const result=reconcileDisabledMembers({state:db,org,now:NOW});
 const key=claimKeyOf(db,ids.summer);
 assert.equal(claimOfScript(db,ids.summer),null,'the drama is free');
 assert.equal(freeSince(db,key),NOW,'its 30 days count from now');
 assert.deepEqual(result.claims.map(item=>({account:item.account,drama:item.drama,scriptId:item.scriptId,claimedAt:item.claimedAt})),
  [{account:'u1',drama:key,scriptId:ids.summer,claimedAt:5}]);
 assert.equal(claimOfScript(db,ids.winter)?.account,'u2','another person\'s claim is left alone');
});

test('a stopped account is taken off its task row without deleting the row or changing the group, stage, title or dates',()=>{
 const db=fresh(),ids=seed(db),org=orgOf([member('u1',true),member('u2',false)]);
 const before=getTask(db,ids.task);
 reconcileDisabledMembers({state:db,org,now:NOW});
 const after=getTask(db,ids.task);
 assert.equal(after.editor,null,'编辑 is cleared');
 assert.deepEqual(after.gens,['u3'],'生成 drops the account');
 assert.equal(after.asset,null,'资产师 is cleared');
 assert.notEqual(after,null);assert.equal(after.deletedAt,null,'the row stays');
 assert.equal(after.group,before.group,'the group is unchanged');
 assert.equal(after.stage,before.stage,'the stage is unchanged');
 assert.equal(after.title,before.title);assert.equal(after.due,before.due);
 assert.equal(getTask(db,ids.other).editor,'u2','a row without the account is untouched');
});

test('running it again changes nothing and appends no change record',()=>{
 const db=fresh(),ids=seed(db),org=orgOf([member('u1',true),member('u2',false)]);
 reconcileDisabledMembers({state:db,org,now:NOW});
 const count=changes(db,{kinds:['account-disabled'],limit:200}).length;
 const again=reconcileDisabledMembers({state:db,org,now:NOW+DAY});
 assert.deepEqual(again,{claims:[],tasks:[],leads:[]});
 assert.equal(changes(db,{kinds:['account-disabled'],limit:200}).length,count,'no new change');
 assert.equal(freeSince(db,claimKeyOf(db,ids.summer)),NOW,'the freed drama keeps its first release time');
});

test('each release and retreat says why it happened',()=>{
 const db=fresh(),ids=seed(db),org=orgOf([member('u1',true)]);
 reconcileDisabledMembers({state:db,org,now:NOW});
 const logged=changes(db,{kinds:['account-disabled'],limit:200});
 const texts=logged.map(item=>item.after?.note);
 assert.ok(texts.includes('账号停用，自动释放'),'the released claim says so');
 assert.ok(texts.includes('账号停用，退回组里'),'the retreated task says so');
 assert.ok(logged.every(item=>item.actor==='system'&&item.subject==='u1'));
 assert.ok(logged.some(item=>item.after?.drama===claimKeyOf(db,ids.summer)));
 assert.ok(logged.some(item=>item.after?.task===ids.task&&item.after?.fields.includes('editor')));
});

test('a first snapshot that already carries disabled accounts is handled too',()=>{
 const db=fresh(),ids=seed(db);
 // No earlier snapshot exists: the deployment's very first organization copy already says both are disabled.
 const org=orgOf([member('u1',true),member('u2',true)]);
 const result=reconcileDisabledMembers({state:db,org,now:NOW});
 assert.deepEqual(result.claims.map(item=>item.account),['u1','u2'],'both were already disabled in the first copy');
 assert.equal(claimOfScript(db,ids.summer),null);
 assert.equal(claimOfScript(db,ids.winter),null);
 const again=reconcileDisabledMembers({state:db,org,now:NOW+1});
 assert.deepEqual(again.claims,[]);
 assert.deepEqual(again.tasks,[]);
});

test('a released drama that is already archived keeps its archived state',()=>{
 const db=fresh(),ids=seed(db),key=claimKeyOf(db,ids.summer);
 db.prepare('INSERT INTO script_dramas(drama,archived_at,archived_by) VALUES(?,?,?) ON CONFLICT(drama) DO UPDATE SET archived_at=excluded.archived_at,archived_by=excluded.archived_by').run(key,NOW-5,'system');
 reconcileDisabledMembers({state:db,org:orgOf([member('u1',true)]),now:NOW});
 const row=db.prepare('SELECT archived_at,archived_by,free_since FROM script_dramas WHERE drama=?').get(key);
 assert.equal(claimOfScript(db,ids.summer),null,'the claim is still released');
 assert.equal(row.archived_at,NOW-5,'the archive is not lifted');
 assert.equal(row.archived_by,'system');
 assert.equal(row.free_since,null,'no new 30-day count for an archived drama');
});

test('a snapshot with nobody disabled leaves claims and rows alone',()=>{
 const db=fresh(),ids=seed(db);
 assert.deepEqual(reconcileDisabledMembers({state:db,org:orgOf([member('u1',false),member('u2',false)]),now:NOW}),{claims:[],tasks:[],leads:[]});
 assert.equal(claimOfScript(db,ids.summer)?.account,'u1');
 assert.deepEqual(getTask(db,ids.task).gens,['u1','u3']);
});

test('a stopped group lead keeps its rows and is reported once as needing a new lead',()=>{
 const db=fresh(),ids=seed(db),org=orgOf([member('u2',true)]);
 const result=reconcileDisabledMembers({state:db,org,now:NOW});
 assert.deepEqual(result.leads,[{account:'u2',tasks:[ids.task,ids.other]}]);
 const task=getTask(db,ids.task);
 assert.equal(task.group,'u2','the group is not handed to anyone else');
 assert.equal(task.deletedAt,null,'its rows stay');
 const logged=changes(db,{kinds:['account-disabled-lead'],limit:200});
 assert.equal(logged.length,1);
 assert.equal(logged[0].actor,'system');assert.equal(logged[0].subject,'u2');
 assert.equal(logged[0].after.note,'账号停用，组长待重新指派');
 const again=reconcileDisabledMembers({state:db,org,now:NOW+1});
 assert.deepEqual(again.leads,[{account:'u2',tasks:[ids.task,ids.other]}],'the situation is still reported');
 assert.equal(changes(db,{kinds:['account-disabled-lead'],limit:200}).length,1,'but the notice is written once');
});

test('a stopped account\'s drama with a live task row stays held for its group; one without a row is released',()=>{
 const db=fresh(),ids=seed(db);
 // The group is working on 盛夏: the task table is the queue, so the hold stays and pages mark the selector 已停用.
 const working=createTask(db,{actor:'u2',fields:{title:'盛夏',group:'u2',script:ids.summer},now:12}).id;
 const result=reconcileDisabledMembers({state:db,org:orgOf([member('u1',true)]),now:NOW});
 assert.deepEqual(result.claims,[]);
 assert.deepEqual(claimOfScript(db,ids.summer),{account:'u1',at:5,group:'u2',bot:null});
 // Once the row is withdrawn, the next run releases it.
 db.prepare('UPDATE tasks SET deleted_at=? WHERE id=?').run(NOW,working);
 assert.deepEqual(reconcileDisabledMembers({state:db,org:orgOf([member('u1',true)]),now:NOW+1}).claims.map(item=>item.scriptId),[ids.summer]);
 assert.equal(claimOfScript(db,ids.summer),null);
});
