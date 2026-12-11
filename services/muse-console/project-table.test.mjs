import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {projectTableSchema,addMissingProjects,addStartedProject,saveProjects,undoProjectBatch,createProject,getProject,projectLog,statusChoices} from './project-table.mjs';
import {searchProjects} from './project-data.mjs';

const fresh=()=>{
 const db=new DatabaseSync(':memory:');
 projectTableSchema(db);
 addMissingProjects(db,[{name:'甲剧',creator:'u3',at:1},{name:'乙剧',creator:'u4',at:2}]);
 return db;
};
const anyone=()=>true;

test('a save of several rows is one batch and is undone as one',()=>{
 const db=fresh(),[,making]=statusChoices(db).list;
 const {batch}=saveProjects(db,{edits:[{name:'甲剧',version:1,changes:{status:making.id}},{name:'乙剧',version:1,changes:{owner:'u4',episodes:'60'}}],actor:'u1',via:'muse',now:10});
 assert.equal(projectLog(db).length,1);
 assert.equal(projectLog(db)[0].changes.length,3);
 const undone=undoProjectBatch(db,{batch,actor:'u1',now:11,may:anyone});
 assert.equal(getProject(db,'甲剧').status,null);
 assert.equal(getProject(db,'乙剧').owner,null);
 assert.equal(projectLog(db).find(entry=>entry.batch===batch).undoneBy,undone.batch);
 assert.throws(()=>undoProjectBatch(db,{batch,actor:'u1',now:12,may:anyone}),{message:'already_undone'});
});

test('one refused row saves nothing',()=>{
 const db=fresh();
 assert.throws(()=>saveProjects(db,{edits:[{name:'甲剧',version:1,changes:{episodes:10}},{name:'乙剧',version:9,changes:{episodes:10}}],actor:'u1',now:1}),{message:'version_changed'});
 assert.equal(getProject(db,'甲剧').episodes,null);
 assert.equal(projectLog(db).length,0);
});

test('a field changed again since cannot be undone, and a row the person may not change stays',()=>{
 const db=fresh();
 const {batch}=saveProjects(db,{edits:[{name:'甲剧',version:1,changes:{episodes:10}}],actor:'u1',now:1});
 assert.throws(()=>undoProjectBatch(db,{batch,actor:'u2',now:2,may:()=>false}),{message:'forbidden'});
 saveProjects(db,{edits:[{name:'甲剧',version:2,changes:{episodes:20}}],actor:'u2',now:3});
 assert.throws(()=>undoProjectBatch(db,{batch,actor:'u1',now:4,may:anyone}),{message:'changed_since'});
 assert.equal(getProject(db,'甲剧').episodes,20);
});

test('undoing a hand-added drama removes it, and records bring it back',()=>{
 const db=fresh();
 const {batch}=createProject(db,{name:'丙剧',actor:'u1',now:1});
 assert.throws(()=>createProject(db,{name:'丙剧',actor:'u1',now:1}),{message:'project_exists'});
 undoProjectBatch(db,{batch,actor:'u1',now:2,may:anyone});
 assert.equal(getProject(db,'丙剧'),null);
 assert.equal(addMissingProjects(db,[{name:'丙剧',creator:'u1',at:3}]),1);
 assert.ok(getProject(db,'丙剧'));
 assert.equal(addMissingProjects(db,[{name:'丙剧',creator:'u1',at:3}]),0);
});

test('values are checked',()=>{
 const db=fresh(),save=changes=>saveProjects(db,{edits:[{name:'甲剧',version:getProject(db,'甲剧').version,changes}],actor:'u1',now:1,isPerson:id=>id==='u3'});
 assert.throws(()=>save({owner:'nobody'}),{message:'invalid_owner'});
 assert.throws(()=>save({members:[{id:'u3',role:'老板'}]}),{message:'invalid_members'});
 assert.throws(()=>save({due:'2026-02-30'}),{message:'invalid_due'});
 assert.throws(()=>save({status:9999}),{message:'invalid_status'});
 assert.deepEqual(save({owner:''}).saved[0].changed,[],'clearing an empty field changes nothing');
});

test('a search finds a project by its name or its drama\'s titles, every word, case ignored',()=>{
 const row=(name,...titles)=>({name,titles});
 const rows=[row('新婚夜替嫁','新婚夜替嫁（换梗）','替嫁新娘'),row('Boss 的秘密'),row('人间烟火小厨娘')];
 const names=q=>searchProjects(rows,q).map(item=>item.name);
 assert.deepEqual(names(''),['新婚夜替嫁','Boss 的秘密','人间烟火小厨娘'],'an empty search keeps every row in order');
 assert.deepEqual(names('新娘'),['新婚夜替嫁'],'the drama a script was made from counts');
 assert.deepEqual(names('boss 秘密'),['Boss 的秘密']);
 assert.deepEqual(names('boss 小厨娘'),[],'every word has to be there');
});

test('a drama someone just started gets its row, and one already there keeps its fields',()=>{
 const db=fresh();
 saveProjects(db,{edits:[{name:'甲剧',version:1,changes:{episodes:10}}],actor:'u1',now:1});
 assert.equal(addStartedProject(db,{name:' 丁剧 ',creator:'u3',at:2}),1);
 assert.equal(addStartedProject(db,{name:'甲剧',creator:'u4',at:2}),0);
 assert.equal(getProject(db,'甲剧').episodes,10);
 assert.ok(getProject(db,'丁剧'));
 assert.equal(addStartedProject(db,{name:'长'.repeat(101),creator:'u3',at:2}),0);
 assert.equal(addStartedProject(db,{name:'  ',creator:'u3',at:2}),0);
});
