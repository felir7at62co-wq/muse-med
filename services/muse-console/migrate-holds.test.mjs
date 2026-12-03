import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {openState} from './state.mjs';
import {scriptsSchema,addVersion,claimOfScript} from './scripts.mjs';
import {tasksSchema,createTask,deleteTask} from './tasks.mjs';
import {groupsOf} from './taskdata.mjs';
import {migrateHolds,planHolds} from './migrate-holds.mjs';

// 甲 leads a and b, 乙 leads c; ding is in no group; gone has stopped.
function fixture(){
 const state=openState(':memory:',{schemas:[scriptsSchema,tasksSchema]});
 const groups=new Map([['jia',{head:'jia',people:new Map([['jia','founder'],['a','member'],['b','member'],['gone','member']])}],['yi',{head:'yi',people:new Map([['yi','founder'],['c','member']])}]]);
 const place=groupsOf({config:{roles:{owner:'own'}},groups,leads:new Map(),state,names:{nameOf:id=>id},me:{id:''}});
 const script=title=>addVersion(state,{scriptKey:'k:'+title,meta:{title},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'}).id;
 // An earlier build's claim: a person, no group.
 const claim=(id,account)=>state.prepare("INSERT INTO script_claims(drama,account,claimed_at) VALUES(?,?,?)").run('drama:'+state.prepare('SELECT drama_key FROM scripts WHERE id=?').get(id).drama_key,account,5);
 return {state,place,script,claim,disabled:new Set(['gone'])};
}

test('migrateHolds reads each earlier claim into a group hold, or releases it, by the confirmed rules',()=>{
 const {state,place,script,claim,disabled}=fixture();
 const withRow=script('有行'),movedRow=script('行在别组'),free=script('没行'),stopped=script('停用没行'),stoppedRow=script('停用有行'),outside=script('不在组');
 for(const [id,account] of [[withRow,'a'],[movedRow,'a'],[free,'b'],[stopped,'gone'],[stoppedRow,'gone'],[outside,'ding']])claim(id,account);
 createTask(state,{actor:'jia',fields:{title:'有行',script:withRow,group:'jia'},now:6});
 // 阿's drama has a row that a lead moved to 乙组: the row wins.
 createTask(state,{actor:'yi',fields:{title:'行在别组',script:movedRow,group:'yi'},now:6});
 createTask(state,{actor:'jia',fields:{title:'停用有行',script:stoppedRow,group:'jia'},now:6});
 // A deleted row is no row.
 const gone=createTask(state,{actor:'jia',fields:{title:'没行',script:free,group:'yi'},now:6});deleteTask(state,{id:gone.id,actor:'jia',now:7});
 const plan=planHolds(state,{place,disabled});
 assert.deepEqual(plan.map(entry=>[entry.script,entry.action,entry.group]).sort((x,y)=>x[0]-y[0]),[[withRow,'group','jia'],[movedRow,'group','yi'],[free,'group','jia'],[stopped,'release',null],[stoppedRow,'group','jia'],[outside,'pending',null]]);
 assert.equal(state.prepare('SELECT count(*) n FROM script_claims WHERE group_lead IS NULL').get().n,6,'planning writes nothing');

 const done=migrateHolds(state,{place,disabled,now:100});
 assert.deepEqual([done.grouped,done.released,done.pending],[4,1,1]);
 assert.deepEqual(claimOfScript(state,withRow),{account:'a',at:5,group:'jia',bot:null},'who selected it and when stay');
 assert.equal(claimOfScript(state,movedRow).group,'yi');
 assert.equal(claimOfScript(state,stoppedRow).account,'gone','a stopped claimant with a row keeps the hold');
 assert.equal(claimOfScript(state,stopped),null,'a stopped claimant without a row is released');
 assert.equal(state.prepare("SELECT free_since FROM script_dramas WHERE drama LIKE 'drama:停用没行%'").get().free_since,100,'its 30 days start now');
 assert.deepEqual(claimOfScript(state,outside),{account:'ding',at:5,group:null,bot:null},'待归组 stays a person\'s claim');
 assert.equal(state.prepare('SELECT count(*) n FROM tasks WHERE deleted_at IS NULL').get().n,3,'no row is made or moved');
 assert.equal(state.prepare("SELECT count(*) n FROM changes WHERE actor='system' AND kind='script'").get().n,4);
 assert.equal(state.prepare("SELECT count(*) n FROM changes WHERE kind='account-disabled'").get().n,1);

 // Again: nothing more happens; once ding is in a group, the next run reads that claim too.
 assert.deepEqual(migrateHolds(state,{place,disabled,now:200}).plan.map(entry=>entry.action),['pending']);
 assert.equal(state.prepare('SELECT count(*) n FROM changes').get().n,5);
 place.members.get('yi').add('ding');
 assert.equal(migrateHolds(state,{place,disabled,now:300}).grouped,1);
 assert.equal(claimOfScript(state,outside).group,'yi');
});

test('migrateHolds writes all of a run or none of it',()=>{
 const {state,place,script,claim,disabled}=fixture();
 claim(script('一'),'a');claim(script('二'),'gone');
 // The release's record cannot be written: the run stops and the first claim keeps no group either.
 state.exec("CREATE TRIGGER no_release BEFORE INSERT ON changes WHEN NEW.kind='account-disabled' BEGIN SELECT RAISE(ABORT,'refused'); END");
 assert.throws(()=>migrateHolds(state,{place,disabled,now:9}),/refused/);
 assert.equal(state.prepare('SELECT count(*) n FROM script_claims WHERE group_lead IS NULL').get().n,2);
 assert.equal(state.prepare('SELECT count(*) n FROM changes').get().n,0);
 state.exec('DROP TRIGGER no_release');
 assert.deepEqual([migrateHolds(state,{place,disabled,now:10}).grouped,claimOfScript(state,1).group],[1,'jia'],'the next run does it');
});

test('migrateHolds with apply false only plans',()=>{
 const {state,place,script,claim,disabled}=fixture();
 claim(script('一'),'a');
 assert.equal(migrateHolds(state,{place,disabled,now:9,apply:false}).grouped,1);
 assert.equal(claimOfScript(state,1).group,null);
});

test('node migrate-holds.mjs prints the plan of a copy and writes only with --apply',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-holds-'));
 try{
  const path=join(dir,'state.sqlite'),state=openState(path,{schemas:[scriptsSchema,tasksSchema]});
  const id=addVersion(state,{scriptKey:'k:一',meta:{title:'一'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'}).id;
  state.prepare("INSERT INTO script_claims(drama,account,claimed_at) VALUES('drama:一','a',5)").run();state.close();
  writeFileSync(join(dir,'org.json'),JSON.stringify({at:1,organization:{status:'ok',departments:[]},members:[{id:'jia',name:'甲',departmentPaths:[]},{id:'a',name:'阿',departmentPaths:[],managerAccountId:'jia'}]}));
  writeFileSync(join(dir,'roles.json'),JSON.stringify({owner:'own',admins:[]}));
  const run=(...extra)=>execFileSync(process.execPath,[fileURLToPath(new URL('./migrate-holds.mjs',import.meta.url)),'--state',path,'--org',join(dir,'org.json'),'--roles',join(dir,'roles.json'),...extra],{encoding:'utf8'});
  const planned=run();
  assert.match(planned,/^group\tdrama:一\ta\t[^\t]+\t没有任务$/m);assert.match(planned,/plan: 1 grouped, 0 released, 0 pending/);
  const read=()=>{const db=openState(path);try{return claimOfScript(db,id);}finally{db.close();}};
  assert.equal(read().group,null,'a plan writes nothing');
  assert.match(run('--apply'),/done: 1 grouped/);
  assert.equal(read().group,'jia');
  assert.match(run('--apply'),/done: 0 grouped, 0 released, 0 pending/,'again: nothing left to do');
 }finally{rmSync(dir,{recursive:true,force:true});}
});
