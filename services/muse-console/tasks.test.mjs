import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {scriptsSchema} from './scripts.mjs';
import {stepOf} from './taskdata.mjs';
import {tasksSchema,tagsOf,createTask,saveTask,deleteTask,getTask,allTasks,addTag,renameTag,colorTag,moveTag,dropTag,undoBatches,logEntries,canUndo,
 planTaskRestore,restoreTask,previewSetRestore,restoreSet,refreshStages,stageOf,doneShare,weekName,mondayOf,cleanValue} from './tasks.mjs';

const fresh=()=>{const db=new DatabaseSync(':memory:');scriptsSchema(db);tasksSchema(db);return db;};
const tag=(db,set,name)=>tagsOf(db).sets[set].find(item=>item.name===name);
const MIN=60_000;

test('a new table starts with the mockup\'s tags; tag names are unique per set however they are written',()=>{
 const db=fresh();
 assert.deepEqual(tagsOf(db).sets.sheet.map(item=>item.name),['仿真人','IP剧','推文','技术测试']);
 assert.deepEqual(tagsOf(db).sets.style.map(item=>item.name),['真人','3D 漫','2D 国风','推文']);
 assert.deepEqual(tagsOf(db).sets.rights.map(item=>item.name),['女频','男频','爆款迭代','不上抖端','自家剧','待确认版权']);
 tasksSchema(db);assert.equal(tagsOf(db).sets.rights.length,6,'the starting tags are added once');
 assert.throws(()=>addTag(db,{set:'style',name:' ３d  漫 ',color:'blue',actor:'u0',now:1}),{status:409});
 assert.throws(()=>addTag(db,{set:'style',name:'x',color:'violet',actor:'u0',now:1}),{status:400},'only the eight colours');
 assert.equal(weekName('2026-11-16'),'11月第三周');assert.equal(weekName('2026-11-23'),'11月第四周');assert.equal(weekName('2026-11-30'),'12月第一周');
 assert.equal(mondayOf('2026-11-28'),'2026-11-23');
 assert.throws(()=>cleanValue(db,'week','2026-11-25'),{status:400},'a week starts on a Monday');
 assert.throws(()=>cleanValue(db,'due','2026-02-30'),{status:400});
});

test('a tag set is one of the three the page names, not an inherited object key',()=>{
 const db=fresh();
 for(const set of ['constructor','__proto__','toString','hasOwnProperty'])assert.throws(()=>addTag(db,{set,name:'x',color:'blue',actor:'u0',now:1}),{status:400},set);
 assert.equal(db.prepare('SELECT count(*) n FROM task_tags').get().n,14,'nothing was written');
 // A row written under an older build still names no set: it must not take the whole table down.
 db.prepare("INSERT INTO task_tags(set_name,name,color,position) VALUES('constructor','stale','blue',0)").run();
 assert.equal(tagsOf(db).sets.sheet.length,4);
 assert.equal(tagsOf(db).byId.size,15);
});

test('a save is one batch of the fields that changed; a save against another version is refused',()=>{
 const db=fresh(),style=tag(db,'style','真人').id;
 const {id}=createTask(db,{actor:'u2',fields:{title:'人间烟火小厨娘',style,group:'u2'},now:1});
 assert.throws(()=>createTask(db,{actor:'u2',fields:{title:'  '},now:1}),{status:400});
 const first=saveTask(db,{id,version:1,actor:'u2',changes:{due:'2026-11-28',gens:['u3','u4'],title:'人间烟火小厨娘'},now:2});
 assert.deepEqual(first.changed.sort(),['due','gens']);
 assert.throws(()=>saveTask(db,{id,version:1,actor:'u1',changes:{due:'2026-11-29'},now:3}),error=>error.status===409&&error.task.due==='2026-11-28','the second editor is told, with the row as it is now');
 assert.deepEqual(saveTask(db,{id,version:2,actor:'u2',changes:{gens:['u4','u3']},now:3}).changed,[],'生成 in another order is the same');
 assert.throws(()=>saveTask(db,{id,version:2,actor:'u2',changes:{start:'2026-11-29'},now:3}),{status:400,message:'invalid_due'},'the due day may not come before the start');
 const log=db.prepare('SELECT batch,kind,field FROM task_log ORDER BY seq').all().map(row=>({...row}));
 assert.deepEqual(log.map(row=>row.kind+':'+(row.field??'')),['new:','set:due','set:gens']);
 assert.equal(new Set(log.slice(1).map(row=>row.batch)).size,1,'one save, one batch');
});

test('undo puts back only what still holds: a field someone changed later stays, and an entry with nothing left cannot be undone',()=>{
 const db=fresh();
 const {id}=createTask(db,{actor:'u2',fields:{title:'甲',group:'u2'},now:1});
 const a=saveTask(db,{id,version:1,actor:'u2',changes:{due:'2026-11-28',note:'A 写的'},now:2});
 saveTask(db,{id,version:2,actor:'u1',changes:{due:'2026-11-30'},now:3});
 undoBatches(db,{batches:[a.batch],actor:'u1',now:4});
 const after=getTask(db,id);
 assert.equal(after.due,'2026-11-30','B changed the due day later: undoing A leaves it');
 assert.equal(after.note,'','A\'s note is put back');
 const onlyDue=saveTask(db,{id,version:after.version,actor:'u2',changes:{due:'2026-12-01'},now:5});
 saveTask(db,{id,version:after.version+1,actor:'u1',changes:{due:'2026-12-02'},now:6});
 assert.equal(undoBatches(db,{batches:[onlyDue.batch],actor:'u1',now:7}),null,'nothing of it still holds');
 const entry=logEntries(db,{task:id}).find(item=>item.batches.includes(onlyDue.batch));
 assert.equal(canUndo(db,entry),false);
 // 生成: added people still there are taken out, removed people still away come back.
 const gens=saveTask(db,{id,version:getTask(db,id).version,actor:'u2',changes:{gens:['u3','u4']},now:8});
 saveTask(db,{id,version:getTask(db,id).version,actor:'u1',changes:{gens:['u3','u5']},now:9});
 undoBatches(db,{batches:[gens.batch],actor:'u1',now:10});
 assert.deepEqual(getTask(db,id).gens.sort(),['u5'],'u3 was added by the undone save; u4 had already left');
});

test('a deleted row comes back with an undo, and an undo can itself be undone',()=>{
 const db=fresh();
 const {id}=createTask(db,{actor:'u2',fields:{title:'甲'},now:1});
 const gone=deleteTask(db,{id,actor:'u2',now:2});
 assert.equal(allTasks(db).length,0);assert.ok(getTask(db,id).deletedAt,'the row stays, marked deleted');
 const back=undoBatches(db,{batches:[gone.batch],actor:'u1',now:3});
 assert.equal(allTasks(db).length,1);
 undoBatches(db,{batches:[back.batch],actor:'u1',now:4});
 assert.equal(allTasks(db).length,0,'undoing the undo deletes it again');
 const entries=logEntries(db,{});
 assert.deepEqual(entries.map(entry=>entry.note??entry.changes[0].kind),['undo','undo','gone','new']);
 assert.equal(entries.find(entry=>entry.batches.includes(gone.batch)).undone,true,'the undone entry is marked');
});

test('a deleted tag moves its rows; undoing the delete brings the tag back and only the rows still where they were moved',()=>{
 const db=fresh(),cartoon=tag(db,'style','3D 漫').id,real=tag(db,'style','真人').id;
 const one=createTask(db,{actor:'u2',fields:{title:'甲',style:cartoon},now:1}).id,two=createTask(db,{actor:'u2',fields:{title:'乙',style:cartoon},now:1}).id;
 const drop=dropTag(db,{id:cartoon,to:real,actor:'u0',now:2});
 assert.deepEqual(drop.moved,[one,two]);assert.equal(getTask(db,one).style,real);
 assert.equal(tagsOf(db).sets.style.some(item=>item.id===cartoon),false);
 saveTask(db,{id:two,version:getTask(db,two).version,actor:'u2',changes:{style:''},now:3});
 undoBatches(db,{batches:[drop.batch],actor:'u0',now:4});
 assert.equal(getTask(db,one).style,cartoon,'still on 真人: comes back');
 assert.equal(getTask(db,two).style,null,'changed by someone since: left alone');
 assert.equal(tagsOf(db).sets.style.map(item=>item.name).join(),'真人,3D 漫,2D 国风,推文','back in its place');
 // Rename, colour and order, then undo each.
 const rename=renameTag(db,{id:real,name:'实拍',actor:'u0',now:5}),color=colorTag(db,{id:real,color:'orange',actor:'u0',now:6}),move=moveTag(db,{id:real,to:3,actor:'u0',now:7});
 assert.deepEqual(tagsOf(db).sets.style.map(item=>item.name),['3D 漫','2D 国风','推文','实拍']);
 for(const batch of [move.batch,color.batch,rename.batch])undoBatches(db,{batches:[batch],actor:'u0',now:8});
 assert.deepEqual(tagsOf(db).sets.style.map(item=>item.name+':'+item.color),['真人:gray','3D 漫:teal','2D 国风:olive','推文:rose']);
});

test('小说版权 holds several tags as a set; deleting one takes it out of each list, and undoing puts each list back as it was',()=>{
 const db=fresh(),female=tag(db,'rights','女频').id,hot=tag(db,'rights','爆款迭代').id,pending=tag(db,'rights','待确认版权').id;
 const one=createTask(db,{actor:'u2',fields:{title:'甲',rights:[female,pending]},now:1}).id,two=createTask(db,{actor:'u2',fields:{title:'乙',rights:[pending,hot]},now:1}).id;
 assert.deepEqual(getTask(db,one).rights,[female,pending]);
 assert.throws(()=>cleanValue(db,'rights',[female,tag(db,'style','真人').id]),{status:400},'only 小说版权 tags');
 assert.deepEqual(saveTask(db,{id:one,version:1,actor:'u2',changes:{rights:[pending,female]},now:2}).changed,[],'the same tags in another order are no change');
 const drop=dropTag(db,{id:pending,to:hot,actor:'u0',now:3});
 assert.deepEqual(drop.moved,[one,two]);
 assert.deepEqual(getTask(db,one).rights,[female,hot]);assert.deepEqual(getTask(db,two).rights,[hot],'never the same tag twice');
 saveTask(db,{id:one,version:getTask(db,one).version,actor:'u2',changes:{rights:[female]},now:4});
 undoBatches(db,{batches:[drop.batch],actor:'u0',now:5});
 assert.deepEqual(getTask(db,two).rights,[pending,hot],'the list as it stood');
 assert.deepEqual(getTask(db,one).rights,[female],'changed by someone since: left alone');
 // Undoing a save puts the list back.
 const save=saveTask(db,{id:two,version:getTask(db,two).version,actor:'u2',changes:{rights:[]},now:6});
 undoBatches(db,{batches:[save.batch],actor:'u2',now:7});
 assert.deepEqual(getTask(db,two).rights,[pending,hot]);
 // A tag added and then undone leaves the lists.
 const made=addTag(db,{set:'rights',name:'自家起量',color:'green',actor:'u0',now:8});
 saveTask(db,{id:two,version:getTask(db,two).version,actor:'u2',changes:{rights:[pending,made.id]},now:9});
 undoBatches(db,{batches:[made.batch],actor:'u0',now:10});
 assert.deepEqual(getTask(db,two).rights,[pending]);
});

test('a table from before 12-11 keeps each row\'s one 小说版权 in its list and gains 女频 and 男频 once',()=>{
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE task_tags(id INTEGER PRIMARY KEY,set_name TEXT NOT NULL,name TEXT NOT NULL,color TEXT NOT NULL,position INTEGER NOT NULL,deleted_at INTEGER,version INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE tasks(id INTEGER PRIMARY KEY,title TEXT NOT NULL DEFAULT '',rename TEXT NOT NULL DEFAULT '',note TEXT NOT NULL DEFAULT '',novel TEXT NOT NULL DEFAULT '',episodes INTEGER,
   editor TEXT,gens_json TEXT NOT NULL DEFAULT '[]',asset TEXT,group_lead TEXT,week TEXT,start TEXT,due TEXT,style_tag INTEGER,rights_tag INTEGER,sheet_tag INTEGER,script_id INTEGER,project TEXT NOT NULL DEFAULT '',
   delivered INTEGER NOT NULL DEFAULT 0,stage INTEGER,created_at INTEGER NOT NULL,created_by TEXT,via TEXT NOT NULL DEFAULT 'web',deleted_at INTEGER,version INTEGER NOT NULL DEFAULT 1);
  INSERT INTO task_tags(id,set_name,name,color,position) VALUES(1,'rights','爆款迭代','gray',0),(2,'rights','不上抖端','red',1);
  INSERT INTO tasks(id,title,rights_tag,created_at) VALUES(1,'甲',2,1),(2,'乙',NULL,1);`);
 tasksSchema(db);
 assert.deepEqual(getTask(db,1).rights,[2]);assert.deepEqual(getTask(db,2).rights,[]);
 assert.deepEqual(tagsOf(db).sets.rights.map(item=>item.name),['女频','男频','爆款迭代','不上抖端']);
 dropTag(db,{id:tag(db,'rights','女频').id,actor:'u0',now:2});
 tasksSchema(db);
 assert.deepEqual(tagsOf(db).sets.rights.map(item=>item.name),['男频','爆款迭代','不上抖端'],'a deleted one stays deleted');
});

test('a row put back as it was at a log entry, and that restore undone, returns to before the restore',()=>{
 const db=fresh();
 const {id,batch:made}=createTask(db,{actor:'u2',fields:{title:'甲'},now:1});
 saveTask(db,{id,version:1,actor:'u2',changes:{due:'2026-11-28',note:'一'},now:2});
 const point=saveTask(db,{id,version:2,actor:'u2',changes:{note:'二'},now:3});
 saveTask(db,{id,version:3,actor:'u1',changes:{note:'三',due:'2026-12-01',episodes:80},now:4});
 assert.deepEqual(planTaskRestore(db,{task:id,batch:point.batch}).map(item=>item.field+':'+JSON.stringify(item.after)).sort(),['due:"2026-11-28"','episodes:null','note:"二"']);
 const restored=restoreTask(db,{task:id,batch:point.batch,actor:'u0',now:5});
 assert.deepEqual([getTask(db,id).note,getTask(db,id).due,getTask(db,id).episodes],['二','2026-11-28',null]);
 assert.equal(restoreTask(db,{task:id,batch:point.batch,actor:'u0',now:6}),null,'already so');
 undoBatches(db,{batches:[restored.batch],actor:'u0',now:7});
 assert.deepEqual([getTask(db,id).note,getTask(db,id).due,getTask(db,id).episodes],['三','2026-12-01',80]);
 assert.equal(planTaskRestore(db,{task:id,batch:made}).length,3,'back to the start: every field changed since');
});

test('a tag set put back as it was at an entry: the preview changes nothing, the restore is one entry holding the set before and after',()=>{
 const db=fresh(),sheet=tag(db,'sheet','仿真人').id;
 const row=createTask(db,{actor:'u2',fields:{title:'甲',sheet},now:1}).id;
 const point=addTag(db,{set:'sheet',name:'自制剧',color:'green',actor:'u0',now:2});
 renameTag(db,{id:sheet,name:'仿真',actor:'u0',now:3});
 dropTag(db,{id:sheet,to:point.id,actor:'u0',now:4});
 const before=JSON.stringify(tagsOf(db).sets.sheet);
 const preview=previewSetRestore(db,{set:'sheet',batch:point.batch,now:5});
 assert.equal(JSON.stringify(tagsOf(db).sets.sheet),before,'the preview writes nothing');
 assert.equal(getTask(db,row).sheet,point.id);
 assert.equal(preview.after.tags.find(item=>item.id===sheet).name,'仿真人');assert.equal(preview.after.values[row],sheet);
 const restored=restoreSet(db,{set:'sheet',batch:point.batch,actor:'u0',now:6});
 assert.deepEqual(tagsOf(db).sets.sheet.map(item=>item.name),['仿真人','IP剧','推文','技术测试','自制剧']);
 assert.equal(getTask(db,row).sheet,sheet);
 const entry=logEntries(db,{tags:true})[0];
 assert.deepEqual([entry.note,entry.changes.length,entry.changes[0].kind],['back',1,'tagsnap']);
 undoBatches(db,{batches:[restored.batch],actor:'u0',now:7});
 assert.equal(tagsOf(db).sets.sheet.some(item=>item.name==='仿真'),false,'the renamed tag was deleted then: still deleted');
 assert.equal(getTask(db,row).sheet,point.id,'undoing the restore puts the set back as it was before it');
});

test('saves of one row by one person within 5 minutes show as one entry; a field changed back is left out; the stored log keeps everything',()=>{
 const db=fresh();
 const {id}=createTask(db,{actor:'u2',fields:{title:'甲'},now:0});
 let version=1;
 for(const [at,changes] of [[MIN,{note:'x'}],[2*MIN,{due:'2026-11-28'}],[3*MIN,{note:''}]])version=saveTask(db,{id,version,actor:'u2',changes,now:at}).version;
 saveTask(db,{id,version,actor:'u1',changes:{episodes:60},now:4*MIN});
 version++;
 saveTask(db,{id,version,actor:'u2',changes:{episodes:70},now:30*MIN});
 const entries=logEntries(db,{task:id});
 assert.deepEqual(entries.map(entry=>[entry.actor,entry.changes.map(change=>change.kind==='set'?change.field:change.kind)]),[['u2',['episodes']],['u1',['episodes']],['u2',['due']],['u2',['new']]]);
 assert.equal(entries[2].batches.length,3,'three saves shown as one');
 assert.equal(db.prepare("SELECT count(*) n FROM task_log WHERE kind='set'").get().n,5);
 undoBatches(db,{batches:entries[2].batches,actor:'u0',now:31*MIN});
 assert.equal(getTask(db,id).due,null,'undoing the shown entry undoes its saves');
});

test('stages come from the script and the project; the system logs a change, which cannot be undone',()=>{
 const db=fresh();
 const {id}=createTask(db,{actor:'u2',fields:{title:'甲',episodes:80},now:1});
 let facts={project:null,script:null};
 refreshStages(db,{factsOf:()=>facts,now:2});
 assert.equal(getTask(db,id).stage,0);assert.equal(db.prepare("SELECT count(*) n FROM task_log WHERE kind='stage'").get().n,0,'the first stage is not a change');
 facts={project:null,script:{state:'transcribing',episodes:20,episodes_total:80}};
 refreshStages(db,{factsOf:()=>facts,now:3});
 facts={project:{videoEpisodes:40,assets:12},script:{state:'final',episodes:80,episodes_total:80}};
 refreshStages(db,{factsOf:()=>facts,now:4});
 const stages=logEntries(db,{task:id}).filter(entry=>entry.via==='system');
 assert.deepEqual(stages.map(entry=>[entry.changes[0].before,entry.changes[0].after]),[[1,3],[0,1]]);
 assert.equal(canUndo(db,stages[0]),false);
 assert.equal(undoBatches(db,{batches:stages[0].batches,actor:'u0',now:5}),null);
 assert.deepEqual(stageOf({episodes:80,start:null,delivered:false},facts),{i:3,done:40,total:80});
 assert.equal(doneShare({i:3,done:40,total:80}),0.7);assert.equal(doneShare({i:1,done:0,total:80}),0);
 assert.equal(stageOf({delivered:true},facts).i,4);
});

test('replaying the log from empty gives the current tables',()=>{
 const db=fresh();
 const style=tag(db,'style','3D 漫').id;
 const a=createTask(db,{actor:'u2',fields:{title:'甲',style},now:1}).id,b=createTask(db,{actor:'u2',fields:{title:'乙'},now:1}).id;
 const s1=saveTask(db,{id:a,version:1,actor:'u2',changes:{gens:['u3'],due:'2026-11-28'},now:2});
 deleteTask(db,{id:b,actor:'u2',now:3});
 const extra=addTag(db,{set:'style',name:'水墨',color:'teal',actor:'u0',now:4});
 saveTask(db,{id:a,version:2,actor:'u2',changes:{style:extra.id},now:5});
 undoBatches(db,{batches:[s1.batch],actor:'u0',now:6});
 dropTag(db,{id:extra.id,to:style,actor:'u0',now:7});
 // Replay: apply each logged change forward onto empty tables seeded the same way.
 const replay=fresh();
 for(const row of db.prepare('SELECT * FROM task_log ORDER BY seq').all()){
  const after=JSON.parse(row.after_json??'null'),before=JSON.parse(row.before_json??'null');
  if(row.kind==='new'&&!after?.back){const {from,...fields}=after;createTask(replay,{actor:row.actor,fields,now:row.at});}
  else if(row.kind==='new')replay.prepare('UPDATE tasks SET deleted_at=NULL WHERE id=?').run(row.task_id);
  else if(row.kind==='gone')replay.prepare('UPDATE tasks SET deleted_at=? WHERE id=?').run(row.at,row.task_id);
  else if(row.kind==='set'){const column={gens:'gens_json',due:'due',style:'style_tag'}[row.field];replay.prepare(`UPDATE tasks SET ${column}=? WHERE id=?`).run(row.field==='gens'?JSON.stringify(after):after,row.task_id);}
  else if(row.kind==='tag+')addTag(replay,{set:row.tag_set,name:after.name,color:after.color,actor:row.actor,now:row.at});
  else if(row.kind==='tag-')dropTag(replay,{id:before.id,to:after.to,actor:row.actor,now:row.at});
 }
 const shape=d=>allTasks(d,{deleted:true}).map(({version,stage,...task})=>({...task,deletedAt:!!task.deletedAt}));
 assert.deepEqual(shape(replay),shape(db));
 assert.deepEqual(tagsOf(replay).sets,tagsOf(db).sets);
});

test('a held drama\'s next step and episode progress are read from its task row, project and script, and nothing else',()=>{
 const script=(kind,state,total=null)=>({kind,state,episodes:10,episodes_total:total});
 const of=(task,project,found)=>stepOf({delivered:false,start:null,episodes:null,...task},{project,script:found});
 const key=(...input)=>of(...input).nextStep?.key??null;
 assert.deepEqual(of({},null,script('transcribe','transcribing',60)),{nextStep:{key:'transcribe',label:'接着转写'},progress:null},'a script\'s own episodes are not progress');
 assert.equal(key({},null,script('transcribe','checking')),'check');
 assert.equal(key({},null,script('swap','adapting')),'adapt');
 assert.equal(key({},null,script('transcribe','missing')),null,'missing says nothing about what comes next');
 assert.deepEqual(['transcribe','shell','jubian','swap','original'].map(kind=>key({},null,script(kind,'final'))),['rework','rework','rework','assets','assets'],'a final base is reworked or made; a final made script goes to assets');
 assert.equal(key({start:'2026-12-01'},{videoEpisodes:0,assets:3},script('swap','final')),'video');
 assert.deepEqual(of({episodes:42},{videoEpisodes:12,assets:3},script('swap','final')),{nextStep:{key:'more',label:'接着出片'},progress:{done:12,total:42}});
 assert.equal(key({episodes:42},{videoEpisodes:42,assets:3},script('swap','final')),'deliver');
 assert.deepEqual(of({},{videoEpisodes:3,assets:1},null).progress,{done:3,total:null},'progress without a known total keeps the count');
 assert.deepEqual(of({delivered:true},{videoEpisodes:42,assets:3},script('swap','final')),{nextStep:null,progress:null});
 assert.equal(key({},null,null),null,'a row without a script has no step to read');
});
