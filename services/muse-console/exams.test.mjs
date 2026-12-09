import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {openExport} from './export.mjs';
import {openRecords} from './records.mjs';
import {createPrices} from './prices.mjs';
import {createConsole,STATE_SCHEMAS} from './server.mjs';
import {openState,formSecret} from './state.mjs';
import {createOrganizationStore} from './org.mjs';
import {formToken} from './forms.mjs';
import {addVersion,dramaKey} from './scripts.mjs';
import {loadConfig} from './config.mjs';
import {addExam,openExam,openExamAsRoot,removeExam,listExams,examFamilies,examHolds,examDocument,examNote,EXAM_WIDE,addGrader,removeGrader,listGraders,GRADERS_MAX} from './exams.mjs';
import {examOriginals} from './exam-originals.mjs';
import {examsBody} from './pages/exams.mjs';

const PUBLIC='https://muse.test';
const HERE=dirname(fileURLToPath(import.meta.url));
const prices=createPrices({version:'t1',currency:'CNY',rows:[]});
const org={administrator:true,organization:{departments:[]},members:[{id:'u0',name:'主人',departmentPaths:[]},{id:'u1',name:'管理员',departmentPaths:[]},
 {id:'u3',name:'丙',departmentPaths:[]}]};
// Each value is both the account token Muse sends and the session cookie a browser sends.
const accounts={'tok-own':'u0','tok-adm':'u1','tok-c':'u3'};
const episode=content=>[{order:1,title:'第1集',content}];
const LEARN=examNote('learn','script');

// Two families. One drama: its 剧壳 official script (剧目 「顾先生的失约」, 上线剧名 「顾先生的失约挚爱」), a transcription under
// the 上线剧名 with a 红果 id, another under a third name with the same 红果 id, and a 换梗 made from the official script. One
// base: a 剧壳 template and two 换梗 made from it, one of them the market hit. Then a drama the spend table knows by its
// 剧目 and its 上线剧名, and a drama that has nothing to do with any of them.
function seed(state){
 const shell=addVersion(state,{scriptKey:'shell:625',meta:{title:'顾先生的失约挚爱',kind:'shell',status:'final',dramaKey:dramaKey('顾先生的失约'),
  origin:{shellId:'625',originalTitle:'顾先生的失约',onlineTitle:'顾先生的失约挚爱'}},episodes:episode('原稿正文'),submittedBy:'剧壳导入',submittedAt:1,source:'shell'}).id;
 const online=addVersion(state,{scriptKey:'folder:顾先生的失约挚爱',meta:{title:'顾先生的失约挚爱',kind:'transcribe',status:'final',workId:'hongguo:111'},episodes:episode('转写一'),submittedBy:'转写1',submittedAt:2,source:'folder'}).id;
 const renamed=addVersion(state,{scriptKey:'folder:失约的顾总',meta:{title:'失约的顾总',kind:'transcribe',status:'final',workId:'hongguo:111'},episodes:episode('转写二'),submittedBy:'转写2',submittedAt:3,source:'folder'}).id;
 const swap=addVersion(state,{scriptKey:'muse:swap',meta:{title:'替身新娘的反击',kind:'swap',status:'checking',workId:'hongguo:111'},episodes:episode('换梗正文'),account:'u3',submittedAt:4,source:'muse'}).id;
 state.prepare('UPDATE scripts SET parent_id=?,parent_version=1 WHERE id=?').run(shell,swap);
 const template=addVersion(state,{scriptKey:'shell:900',meta:{title:'豪门模板',kind:'shell',status:'final',origin:{shellId:'900'}},episodes:episode('模板正文'),submittedAt:5,source:'shell'}).id;
 const hit=addVersion(state,{scriptKey:'muse:hit',meta:{title:'豪门爆款',kind:'swap',status:'final',workId:'hongguo:900'},episodes:episode('爆款正文'),account:'u3',submittedAt:6,source:'muse'}).id;
 const sibling=addVersion(state,{scriptKey:'muse:hit2',meta:{title:'豪门爆款二',kind:'swap',status:'checking',workId:'hongguo:900'},episodes:episode('另一个换梗'),account:'u3',submittedAt:6,source:'muse'}).id;
 for(const id of [hit,sibling])state.prepare('UPDATE scripts SET parent_id=?,parent_version=1 WHERE id=?').run(template,id);
 const released=addVersion(state,{scriptKey:'folder:闪婚后大佬宠疯了',meta:{title:'闪婚后大佬宠疯了',kind:'transcribe',status:'final',workId:'hongguo:333'},episodes:episode('上线名转写'),submittedAt:7,source:'folder'}).id;
 const other=addVersion(state,{scriptKey:'folder:别的剧',meta:{title:'别的剧',kind:'transcribe',status:'final',workId:'hongguo:222'},episodes:episode('别的正文'),submittedAt:8,source:'folder'}).id;
 return {shell,online,renamed,swap,template,hit,sibling,released,other};
}

// The spend table's copy: 「闪婚总裁」 went on air as 「闪婚后大佬宠疯了」.
function spendCopy(){
 const records=new DatabaseSync(':memory:');
 records.exec('CREATE TABLE drama_spend(drama_title TEXT PRIMARY KEY,online_title TEXT,spend_fen INTEGER NOT NULL,spend_through TEXT,fetched_at INTEGER NOT NULL)');
 records.prepare('INSERT INTO drama_spend VALUES(?,?,?,?,?)').run('闪婚总裁','闪婚后大佬宠疯了',100,'2026-12-02',1);
 return records;
}

const owner=(state,now=10)=>({state,scope:{role:'owner'},me:{id:'u0'},now});
const entry=(fields)=>({category:'learn',hide:'script',...fields});
const held=(state,records)=>[...examHolds(state,{records})?.scripts.keys()??[]].sort((a,b)=>a-b);
const handIn=(state,{key,title,kind,workId,parent,at,status='final'})=>{
 const id=addVersion(state,{scriptKey:key,meta:{title,kind,status,workId},episodes:episode('交卷正文'),account:'u3',submittedAt:at,source:'muse'}).id;
 if(parent)state.prepare('UPDATE scripts SET parent_id=?,parent_version=1 WHERE id=?').run(parent,id);
 return id;
};

test('a family is held by any of its marks, with its other names, its transcriptions, what was made from it and the other 换梗 of its base',()=>{
 const state=openState(':memory:',{schemas:STATE_SCHEMAS}),records=spendCopy();
 try{
  const ids=seed(state),drama=[ids.shell,ids.online,ids.renamed,ids.swap];
  assert.equal(examHolds(state),null,'an empty list holds nothing');
  for(const marks of [{shells:'625'},{names:'《顾先生的失约》'},{works:'hongguo:111'},{names:'顾先生的失约挚爱'}]){
   const {entry:added}=addExam(owner(state),entry(marks));
   assert.deepEqual(held(state),drama,`held by ${JSON.stringify(marks)}`);
   removeExam(owner(state),{id:added.id});
  }
  // A name is one line, so a title keeps its commas: it holds the drama whole, and neither half stands for another drama.
  const whole=addVersion(state,{scriptKey:'folder:狂龙出狱',meta:{title:'狂龙出狱，医武通天',kind:'transcribe',status:'final'},episodes:episode('正文'),submittedAt:9,source:'folder'}).id;
  addVersion(state,{scriptKey:'folder:医武通天',meta:{title:'医武通天',kind:'transcribe',status:'final'},episodes:episode('正文'),submittedAt:9,source:'folder'});
  const {entry:titled}=addExam(owner(state),entry({names:'狂龙出狱，医武通天\r\n医仙、归来；第二季'}));
  assert.deepEqual([titled.hold.names,held(state)],[['医仙、归来;第二季','狂龙出狱,医武通天'],[whole]]);
  removeExam(owner(state),{id:titled.id});
  // The hit holds the other 换梗 of its template, never the template.
  addExam(owner(state),entry({names:'豪门爆款'}));
  assert.deepEqual(held(state),[ids.hit,ids.sibling]);
  // A 剧目 reaches the transcription filed under its 上线剧名 through the spend table.
  addExam(owner(state),entry({names:'闪婚总裁'}));
  assert.ok(!held(state).includes(ids.released),'without the spend table the 上线剧名 is unknown');
  assert.ok(held(state,records).includes(ids.released));
  const document=examDocument(state,{records,now:20});
  assert.equal(document.version,1);
  assert.deepEqual(document.holds.map(group=>group.note),[LEARN]);
  const [group]=document.holds;
  for(const name of ['豪门爆款','豪门爆款二','闪婚总裁','闪婚后大佬宠疯了'])assert.ok(group.names.includes(dramaKey(name)),name);
  assert.ok(!group.names.includes(dramaKey('豪门模板'))&&!group.shells.includes('900'),'the template is not held');
  assert.ok(!group.names.includes(dramaKey('别的剧')));
 }finally{state.close();records.close();}
});

test('an entry gives the scripts it names, which stay readable and leave the gateway file, while the rest of the family is held',()=>{
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  const ids=seed(state);
  // Holding the template holds everything made from it; giving it holds the 换梗 alone, reached by their names.
  const {entry:whole}=addExam(owner(state),entry({shells:'900'}));
  assert.deepEqual(held(state),[ids.template,ids.hit,ids.sibling]);
  removeExam(owner(state),{id:whole.id});
  for(const give of [{giveScripts:'剧本'+ids.template},{giveShells:'900'}]){
   const {entry:added}=addExam(owner(state),entry({hide:'video',names:'豪门爆款',...give}));
   assert.deepEqual(held(state),[ids.hit,ids.sibling],JSON.stringify(give));
   const [group]=examDocument(state,{now:1}).holds;
   assert.ok(!group.shells.includes('900')&&!group.names.includes(dramaKey('豪门模板')),JSON.stringify(give));
   removeExam(owner(state),{id:added.id});
  }
  assert.throws(()=>addExam(owner(state),entry({shells:'900',giveShells:'900'})),{status:400,message:'give_conflict'});
  assert.throws(()=>addExam(owner(state),entry({names:'豪门爆款',giveScripts:'99999'})),{status:400,message:'give_script_not_found'});
 }finally{state.close();}
});

test('a 学习 entry opens when marked handed in or once a final hand-in arrives; a person cannot open a 考题',()=>{
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  const ids=seed(state);
  // Transcription: the drama's own hand-in, a draft first.
  const {entry:learn}=addExam(owner(state),entry({works:'hongguo:111'}));
  const {entry:exam}=addExam(owner(state),entry({category:'exam',shells:'625'}));
  handIn(state,{key:'muse:exam-draft',title:'顾先生的失约挚爱',kind:'transcribe',workId:'hongguo:111',at:20,status:'checking'});
  assert.equal(examHolds(state).scripts.get(ids.online),examNote('learn','script'),'a draft is not a hand-in');
  const final=handIn(state,{key:'muse:exam-final',title:'顾先生的失约挚爱',kind:'transcribe',workId:'hongguo:111',at:21});
  assert.deepEqual(examFamilies(state).find(family=>family.entry.id===learn.id).open,{by:'hand-in',script:final,version:1},'the hand-in to grade');
  // The 学习 entry opened; the 考题 still holds the same family, with its own sentence.
  assert.equal(examHolds(state).scripts.get(ids.online),examNote('exam','script'));
  assert.throws(()=>openExam(owner(state),{id:exam.id}),{status:409,message:'exam_opened_by_root'});
  removeExam(owner(state),{id:exam.id});
  assert.equal(examHolds(state),null);
  assert.equal(listExams(state).find(row=>row.id===learn.id).openedAt,null,'opening by hand-in is read from the library, not stored');
  // Adaptation: the base is given, the hit held; a final script made from the base after the entry was added opens it.
  const {entry:adapt}=addExam(owner(state,30),entry({hide:'video',names:'豪门爆款',giveScripts:String(ids.template)}));
  assert.deepEqual(held(state),[ids.hit,ids.sibling],'the hit handed in before the entry was added does not open it');
  handIn(state,{key:'muse:adapt',title:'豪门新编',kind:'swap',parent:ids.template,at:31});
  assert.equal(examHolds(state),null);
  removeExam(owner(state),{id:adapt.id});
  // An administrator marks one handed in.
  const {entry:marked}=addExam(owner(state,40),entry({names:'别的剧'}));
  assert.deepEqual(held(state),[ids.other]);
  assert.deepEqual(openExam({state,scope:{role:'admin'},me:{id:'u1'},now:41},{id:marked.id}),{state:'opened'});
  assert.deepEqual(openExam(owner(state),{id:marked.id}),{state:'already'});
  assert.deepEqual(openExam(owner(state),{id:999}),{state:'missing'});
  assert.equal(examHolds(state),null);
  assert.equal(listExams(state).find(row=>row.id===marked.id).openedBy,'u1');
 }finally{state.close();}
});

test('each entry tells Muse what it may use, and the gateway file groups the marks by that sentence',()=>{
 assert.equal(examNote('learn','script'),'这部剧在做对照考试，考完再开放。现在请只根据成片来写。');
 assert.equal(examNote('learn','video'),'这部剧在做对照考试，考完再开放。成片也别找，现在请只根据给你的底子来写。');
 assert.equal(examNote('exam','script'),'这部剧是对照考试的考题，考完再开放。现在请只根据成片来写。');
 assert.equal(examNote('exam','video'),'这部剧是对照考试的考题，考完再开放。成片也别找，现在请只根据给你的底子来写。');
 assert.equal(examNote('exam','footage'),'这部剧是对照考试的考题，考完再开放。成片、切片和评论也别找，现在请只根据给你的剧本来写。');
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  const ids=seed(state);
  addExam(owner(state),entry({category:'exam',shells:'625'}));
  addExam(owner(state),entry({hide:'video',names:'豪门爆款',giveScripts:String(ids.template)}));
  const holds=examHolds(state);
  assert.equal(holds.scripts.get(ids.shell),examNote('exam','script'));
  assert.equal(holds.scripts.get(ids.hit),examNote('learn','video'));
  const document=examDocument(state,{now:5});
  assert.deepEqual(document.holds.map(group=>[group.note,group.shells]),[[examNote('exam','script'),['625']],[examNote('learn','video'),[]]].sort((a,b)=>a[0].localeCompare(b[0])));
 }finally{state.close();}
});

test('only the owner and full administrators change the list, every change is logged, and bad entries are refused',()=>{
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  const ids=seed(state);
  for(const role of ['member','lead']){
   const ctx={state,scope:{role},me:{id:'u3'},now:1};
   assert.throws(()=>addExam(ctx,entry({shells:'625'})),{status:403,message:'administrator_required'});
   assert.throws(()=>openExam(ctx,{id:1}),{status:403});
  }
  const admin={state,scope:{role:'admin'},me:{id:'u1'},now:2};
  const {entry:added,created}=addExam(admin,{category:'exam',hide:'script',shells:' 625 ',names:'顾先生的失约\n顾先生的失约挚爱',works:'hongguo:111',giveScripts:'#'+ids.swap,note:'学习循环第一批'});
  assert.equal(created,true);
  assert.deepEqual({...added,id:undefined},{id:undefined,category:'exam',hide:'script',title:'顾先生的失约',hold:{shells:['625'],names:['顾先生的失约','顾先生的失约挚爱'],works:['hongguo:111']},
   give:{shells:[],scripts:[ids.swap]},note:'学习循环第一批',addedBy:'u1',addedAt:2,openedBy:null,openedAt:null});
  assert.equal(addExam(admin,{category:'exam',hide:'script',shells:'625',names:' 顾先生的失约挚爱\r\n\n顾先生的失约 ',works:'hongguo:111',giveScripts:String(ids.swap)}).created,false,'the same entry is listed once');
  assert.throws(()=>removeExam({state,scope:{role:'member'},me:{id:'u3'},now:3},{id:added.id}),{status:403});
  for(const [fields,code] of [[{shells:'625',category:''},'invalid_category'],[{shells:'625',hide:'all'},'invalid_hide'],[{},'exam_marks_required'],
   [{shells:'6/25'},'invalid_shell_id'],[{works:'111'},'invalid_work_id'],[{works:'Douyin:1'},'invalid_work_id'],[{works:'_mix:1'},'invalid_work_id'],[{shells:'1',hide:'footage'},'give_required'],[{names:'《》'},'invalid_title'],[{shells:'1',giveScripts:'剧本x'},'invalid_script_id'],
   [{shells:Array.from({length:21},(_,index)=>String(index)).join(' ')},'too_many_marks'],[{shells:'1',note:'x'.repeat(201)},'invalid_note']]){
   assert.throws(()=>addExam(admin,entry(fields)),{status:400,message:code},code);
  }
  assert.deepEqual(removeExam(owner(state,4),{id:added.id}),{removed:true});
  assert.deepEqual(removeExam(owner(state,4),{id:added.id}),{removed:false});
  assert.deepEqual(listExams(state),[]);
  const log=state.prepare("SELECT actor,subject,before IS NOT NULL removed FROM changes WHERE kind='exam' ORDER BY id").all().map(row=>({...row}));
  assert.deepEqual(log,[{actor:'u1',subject:String(added.id),removed:0},{actor:'u0',subject:String(added.id),removed:1}]);
 }finally{state.close();}
});

test('graders read what an entry holds from the state database with exam-originals, before and after it opens',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exam-originals-'));
 try{
  const path=join(dir,'state.sqlite'),state=openState(path,{schemas:STATE_SCHEMAS});
  const ids=seed(state);
  const {entry:added}=addExam(owner(state),entry({hide:'video',names:'豪门爆款',giveScripts:String(ids.template)}));
  const before=examOriginals(state,{entry:added.id});
  assert.deepEqual(before.scripts.map(script=>[script.id,script.episodes[0].content]),[[ids.hit,'爆款正文'],[ids.sibling,'另一个换梗']]);
  assert.equal(before.note,examNote('learn','video'));assert.equal(before.open,null);
  openExam(owner(state,11),{id:added.id});
  assert.equal(examOriginals(state,{entry:added.id}).scripts.length,2,'an open entry still lists its family');
  assert.equal(examOriginals(state,{entry:999}),null);
  state.close();
  const printed=JSON.parse(execFileSync(process.execPath,[join(HERE,'exam-originals.mjs'),'--db',path,'--entry',String(added.id)],{encoding:'utf8'}));
  assert.deepEqual(printed.scripts.map(script=>script.title),['豪门爆款','豪门爆款二']);
  assert.deepEqual(printed.open,{by:'u0',at:11});
  assert.throws(()=>execFileSync(process.execPath,[join(HERE,'exam-originals.mjs'),'--db',path],{stdio:'pipe'}),/usage/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('entries from the first list become 学习 entries that hide the script, and hold what they held',()=>{
 const state=new DatabaseSync(':memory:');
 state.exec(`CREATE TABLE exam_dramas(id INTEGER PRIMARY KEY,shell_id TEXT,drama_key TEXT,work_id TEXT,title TEXT,note TEXT,
  added_by TEXT NOT NULL,added_at INTEGER NOT NULL,CHECK(shell_id IS NOT NULL OR drama_key IS NOT NULL OR work_id IS NOT NULL))`);
 state.exec(`INSERT INTO exam_dramas VALUES(3,'625',NULL,NULL,NULL,'第一批','u0',5),(7,NULL,'${dramaKey('豪门 爆款')}','hongguo:9','豪门 爆款',NULL,'u1',6)`);
 for(const schema of STATE_SCHEMAS)schema(state);
 const entries=listExams(state).map(({id,category,hide,title,hold,give,note,addedBy,addedAt,openedAt})=>({id,category,hide,title,hold,give,note,addedBy,addedAt,openedAt}));
 assert.deepEqual(entries,[
  {id:3,category:'learn',hide:'script',title:null,hold:{shells:['625'],names:[],works:[]},give:{shells:[],scripts:[]},note:'第一批',addedBy:'u0',addedAt:5,openedAt:null},
  {id:7,category:'learn',hide:'script',title:'豪门 爆款',hold:{shells:[],names:['豪门 爆款'],works:['hongguo:9']},give:{shells:[],scripts:[]},note:null,addedBy:'u1',addedAt:6,openedAt:null}]);
 for(const schema of STATE_SCHEMAS)schema(state);
 assert.equal(listExams(state).length,2,'opening again changes nothing');
 state.close();
});

test('work ids take any platform, Douyin collections and episodes included, and hold the family they name',()=>{
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  seed(state);
  const douyin=addVersion(state,{scriptKey:'folder:抖音版',meta:{title:'抖音版',kind:'transcribe',status:'final',workId:'douyin_mix:7301928000000000001'},episodes:episode('抖音转写'),submittedAt:9,source:'folder'}).id;
  const {entry:added}=addExam(owner(state),entry({works:'douyin_mix:7301928000000000001, douyin:7301928000000000002'}));
  assert.deepEqual(added.hold.works,['douyin:7301928000000000002','douyin_mix:7301928000000000001']);
  assert.deepEqual(held(state),[douyin]);
 }finally{state.close();}
});

test('a production exam hides the video and gives the drama\'s own script: its other versions are held, the given script and its 剧壳 file stay readable',()=>{
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  const ids=seed(state);
  const form={category:'exam',hide:'footage',names:'顾先生的失约\n顾先生的失约挚爱',works:'hongguo:111'};
  for(const give of [{giveShells:'625'},{giveScripts:String(ids.shell)}]){
   const {entry:added}=addExam(owner(state),{...form,...give});
   assert.deepEqual(held(state),[ids.online,ids.renamed],JSON.stringify(give));
   assert.equal(examHolds(state).scripts.get(ids.online),examNote('exam','footage'));
   // The gateway leaves the given script's 剧壳 id and names readable; only another name of a held version stays.
   assert.deepEqual(examDocument(state,{now:1}).holds.map(group=>[group.note,group.shells,group.names]),[[examNote('exam','footage'),[],[dramaKey('失约的顾总')]]]);
   removeExam(owner(state),{id:added.id});
  }
  assert.throws(()=>addExam(owner(state),form),{status:400,message:'give_required'});
 }finally{state.close();}
});

test('a list table made before 只藏成片 is copied into one that takes it, rows and ids unchanged',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exam-footage-'));
 try{
  const path=join(dir,'state.sqlite'),old=new DatabaseSync(path);
  old.exec(`CREATE TABLE exam_dramas(id INTEGER PRIMARY KEY,category TEXT NOT NULL CHECK(category IN ('learn','exam')),
   hide TEXT NOT NULL CHECK(hide IN ('script','video')),title TEXT,hold_json TEXT NOT NULL,give_json TEXT NOT NULL,note TEXT,
   added_by TEXT NOT NULL,added_at INTEGER NOT NULL,opened_by TEXT,opened_at INTEGER)`);
  old.exec(`INSERT INTO exam_dramas VALUES(4,'exam','video','豪门爆款','{"shells":[],"names":["豪门爆款"],"works":[]}','{"shells":[],"scripts":[]}',NULL,'exam-import',5,NULL,NULL),
   (9,'learn','script',NULL,'{"shells":["625"],"names":[],"works":[]}','{"shells":[],"scripts":[]}','第一批','u0',6,'u1',7)`);
  old.close();
  let state=openState(path,{schemas:STATE_SCHEMAS});
  const rows=()=>listExams(state).map(({id,category,hide,title,note,addedBy,addedAt,openedBy,openedAt})=>({id,category,hide,title,note,addedBy,addedAt,openedBy,openedAt}));
  const before=[{id:4,category:'exam',hide:'video',title:'豪门爆款',note:null,addedBy:'exam-import',addedAt:5,openedBy:null,openedAt:null},
   {id:9,category:'learn',hide:'script',title:null,note:'第一批',addedBy:'u0',addedAt:6,openedBy:'u1',openedAt:7}];
  assert.deepEqual(rows(),before);
  state.close();state=openState(path,{schemas:STATE_SCHEMAS});
  assert.deepEqual(rows(),before,'opening again changes nothing');
  const ids=seed(state);
  assert.equal(addExam(owner(state),{category:'exam',hide:'footage',names:'别的剧',giveScripts:String(ids.other)}).created,true);
  assert.equal(state.prepare("SELECT count(*) n FROM sqlite_master WHERE name='exam_dramas_before_footage'").get().n,0);
  state.close();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('root opens a 考题 once its exam is over with exam-open: it keeps when, the gateway file follows, and the output names no drama',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exam-open-'));
 try{
  const path=join(dir,'state.sqlite'),examFile=join(dir,'exams.json'),state=openState(path,{schemas:STATE_SCHEMAS});
  const ids=seed(state);
  const {entry:exam}=addExam(owner(state,5),entry({category:'exam',shells:'625'}));
  const {entry:learn}=addExam(owner(state,7),entry({names:'豪门爆款'}));
  const {entry:still}=addExam(owner(state,8),entry({category:'exam',names:'闪婚总裁'}));
  assert.deepEqual(openExamAsRoot(state,{id:exam.id,actor:'exam-open',now:50}),{state:'opened'});
  assert.deepEqual(openExamAsRoot(state,{id:exam.id,actor:'exam-open',now:60}),{state:'already'});
  assert.deepEqual(openExamAsRoot(state,{id:999,actor:'exam-open',now:60}),{state:'missing'});
  assert.deepEqual(examFamilies(state).find(family=>family.entry.id===exam.id).open,{by:'exam-open',at:50});
  assert.deepEqual(held(state),[ids.hit,ids.sibling],'the opened 考题 holds nothing');
  const log=state.prepare("SELECT actor,at,json_extract(after,'$.openedAt') opened FROM changes WHERE kind='exam' AND subject=? ORDER BY id").all(String(exam.id)).map(row=>({...row}));
  assert.deepEqual(log.at(-1),{actor:'exam-open',at:50,opened:50});
  // The page says when a 考题 opened and offers 标交卷 only on a 学习 entry.
  const body=examsBody({base:'/console',families:examFamilies(state),csrf:'t',titleOf:()=>null,nameOf:id=>id});
  const rowOf=id=>body.slice(body.indexOf(`id="e${id}"`)).split('<div class="row exr"')[0];
  assert.match(rowOf(exam.id),/已开放[^]*考完开放 · /);assert.doesNotMatch(rowOf(exam.id),/>标交卷</);
  assert.match(rowOf(learn.id),/交卷后开放[^]*>标交卷</);
  assert.match(body,/<option value="footage">只藏成片（给剧本）<\/option>/);
  const familyIds=new Map(examFamilies(state).map(family=>[family.entry.id,[...family.scripts].sort((a,b)=>a-b)]));
  state.close();
  // The command runs here as the database's owner already; as root it would become that owner first. It runs in the
  // temporary folder, so on Windows that folder's drive is the root of a path that starts with /.
  const run=args=>{
   try{return {code:0,out:execFileSync(process.execPath,[join(HERE,'exam-open.mjs'),'--db',path,...args],{encoding:'utf8',stdio:'pipe',cwd:dir})};}
   catch(error){return {code:error.status,out:String(error.stdout),err:String(error.stderr)};}
  };
  // The export database's spend table knows 「闪婚总裁」 by its 上线剧名 too, so the copy keeps holding it there.
  const records=join(dir,'export.sqlite'),copy=spendCopy();
  copy.exec(`VACUUM INTO '${records}'`);copy.close();
  // exam-open takes the gateway's exam file as an absolute path from / (it runs as root on the Linux server).
  const rooted=process.platform==='win32'?examFile.slice(examFile.indexOf(':')+1).replaceAll('\\','/'):examFile;
  const opened=run(['--entry',String(learn.id),'--entry','999','--exam-file',rooted,'--records',records,'--actor','root:exam_ops']);
  assert.deepEqual([opened.code,opened.err],[1,'exam-open: not on the list: 999\n'],'a missing entry is an error, named on stderr');
  const result=JSON.parse(opened.out);
  assert.deepEqual(result.entries.map(row=>[row.id,row.category,row.state,row.openedBy,row.scripts]),[[learn.id,'learn','opened','root:exam_ops',2],[999,null,'missing',null,null]]);
  assert.equal(result.wroteFile,true);
  assert.deepEqual(JSON.parse(readFileSync(examFile,'utf8')).holds.map(group=>[group.note,group.names]),[[examNote('exam','script'),[dramaKey('闪婚后大佬宠疯了'),dramaKey('闪婚总裁')].sort()]],
   'only the drama still under exam is held, by both its names');
  assert.doesNotMatch(opened.out,/豪门|顾先生|闪婚/,'the output names no drama');
  const listed=JSON.parse(run(['--list']).out);
  assert.deepEqual(listed.entries.map(row=>[row.id,row.state,row.openedAt!==null,row.open?.by??null]),[[exam.id,'listed',true,'exam-open'],[learn.id,'listed',true,'root:exam_ops'],[still.id,'listed',false,null]]);
  assert.deepEqual(listed.entries.map(row=>row.scriptIds),[...familyIds.values()],'each row carries its family\'s script ids, ascending');
  assert.ok(listed.entries.every(row=>row.scriptIds.length===row.scripts));
  assert.equal(listed.wroteFile,false);
  const again=run(['--entry',String(exam.id),'--actor','root:exam_ops']),answer=JSON.parse(again.out);
  assert.deepEqual([again.code,answer.entries[0].state,answer.wroteFile],[0,'already',false],'an entry already open is a success with nothing to write');
  for(const args of [[],['--list','--entry','1'],['--entry','x'],['--entry','1','--actor','有 空格'],['--entry','1','--exam-file','exams.json','--records',records],['--entry','1','--exam-file',rooted]]){
   const refused=run(args);
   assert.deepEqual([refused.code,/usage/.test(refused.err)],[2,true],args.join(' '));
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('the exam file and the fingerprint file are optional absolute paths',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exam-config-'));
 try{
  const roles=join(dir,'roles.json'),services=join(dir,'services.json');
  writeFileSync(roles,JSON.stringify({owner:'u0',admins:['u1']}));writeFileSync(services,'[]');
  const env={MUSE_CONSOLE_PORT:'29620',MUSE_CONSOLE_GATEWAY_ORIGIN:'http://127.0.0.1:19400',MUSE_CONSOLE_EXPORT_DB:'/x/export.sqlite',MUSE_CONSOLE_PRICES_FILE:'/x/prices.json',
   MUSE_CONSOLE_SERVICES_FILE:services,MUSE_CONSOLE_PUBLIC_ORIGIN:PUBLIC,MUSE_CONSOLE_STATE_DB:'/x/state.sqlite',MUSE_CONSOLE_ROLES_FILE:roles,MUSE_CONSOLE_ORGANIZATION_FILE:'/x/org.json'};
  assert.equal(loadConfig(env).examFile,null);
  assert.equal(loadConfig({...env,MUSE_CONSOLE_EXAM_FILE:'/x/exams.json'}).examFile,'/x/exams.json');
  assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_EXAM_FILE:'exams.json'}),/absolute/);
  assert.equal(loadConfig(env).examGuardFile,null);
  assert.equal(loadConfig({...env,MUSE_CONSOLE_EXAM_GUARD_FILE:'/x/exam-guard.json'}).examGuardFile,'/x/exam-guard.json');
  assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_EXAM_GUARD_FILE:'exam-guard.json'}),/absolute/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

async function serve(){
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exams-'));
 const exportPath=join(dir,'export.sqlite');openExport(exportPath).close();
 const records=openRecords(exportPath),state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 const store=createOrganizationStore({path:join(dir,'org.json')});store.update(org,Date.now());
 const gateway={viewer:async cookie=>{const value=String(cookie??'').split('=').slice(1).join('=');const id=accounts[value];return id?{state:'signed-in',account:{id,name:id},gatewayAdmin:false,session:value}:{state:'anonymous'};}};
 const examFile=join(dir,'exams.json'),examGuardFile=join(dir,'exam-guard.json');
 const config={basePath:'/console',loginPath:'/account',signIn:'feishu',services:[],publicOrigin:PUBLIC,roles:{owner:'u0',admins:['u1']},cookieName:'__Host-muse',
  stopListFile:null,viewersFile:null,examFile,examGuardFile};
 const secret=formSecret(state);
 const server=createServer(createConsole({config,prices,gateway,records:()=>records,state,org:store,secret}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const api=async(token,path,headers={})=>{const response=await fetch(origin+'/console/api/'+path,{headers:{'x-muse-account-token':token,...headers}});return {status:response.status,body:await response.json()};};
 const page=(token,path)=>fetch(origin+'/console'+path,{redirect:'manual',headers:{cookie:'__Host-muse='+token}});
 const post=(token,path,fields)=>fetch(origin+'/console'+path,{method:'POST',redirect:'manual',
  headers:{cookie:'__Host-muse='+token,origin:PUBLIC,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({...fields,csrf:formToken(secret,token)}).toString()});
 return {state,api,page,post,examFile,examGuardFile,close:async()=>{await new Promise(resolve=>server.close(resolve));records.close();state.close();rmSync(dir,{recursive:true,force:true});}};
}

test('every Muse sees a held drama listed with its entry\'s sentence and no text, while people read it on the web as before',async()=>{
 const app=await serve();
 try{
  const ids=seed(app.state);
  // Before the drama is listed, Muse reads its text.
  const before=await app.api('tok-c','script?id='+ids.shell);
  assert.equal(before.body.episodes.episodes[0].content,'原稿正文');assert.equal(before.body.exam,undefined);
  addExam(owner(app.state),entry({category:'exam',shells:'625'}));
  const sentence=examNote('exam','script');
  for(const path of ['script?id='+ids.shell,'muse/abilities/scripts.read?id='+ids.online,'script?id='+ids.swap]){
   const read=await app.api('tok-c',path),body=read.body.result??read.body;
   assert.equal(read.status,200,path);assert.equal(body.episodes,null,path);assert.equal(body.exam,sentence,path);
   assert.ok(!JSON.stringify(body).includes('正文')&&!JSON.stringify(body).includes('转写一'),path+' carries no text');
  }
  // The owner's and an administrator's Muse are held too: Muse is kept from the drama whoever it works for.
  for(const token of ['tok-own','tok-adm'])assert.equal((await app.api(token,'script?id='+ids.shell)).body.episodes,null,token);
  // A drama not on the list answers as before.
  const free=await app.api('tok-c','script?id='+ids.other);
  assert.equal(free.body.episodes.episodes[0].content,'别的正文');assert.equal(free.body.exam,undefined);
  // The list keeps the held row, marked, so Muse knows the drama exists and why it cannot be fetched.
  const list=await app.api('tok-c','scripts?q='+encodeURIComponent('顾先生'));
  assert.equal(list.body.rows.find(item=>item.id===ids.shell).exam,sentence);
  const listed=(await app.api('tok-c','muse/abilities/scripts.list')).body.result.rows;
  assert.equal(listed.find(item=>item.id===ids.other).exam,undefined);
  // A person reads the official script on the web as before.
  const web=await app.page('tok-c','/scripts/'+ids.shell);
  assert.equal(web.status,200);assert.ok((await web.text()).includes('原稿正文'));
 }finally{await app.close();}
});

test('grading Bots are listed by DS Bot id by the owner and full administrators only, logged, and named in the gateway file',()=>{
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  seed(state);
  addExam(owner(state),entry({shells:'625'}));
  assert.equal(examDocument(state,{now:1}).grader_bots,undefined,'without grading Bots the file is as it was');
  for(const role of ['member','lead']){
   const ctx={state,scope:{role},me:{id:'u3'},now:1};
   assert.throws(()=>addGrader(ctx,{bot:'bot-grader'}),{status:403,message:'administrator_required'});
   assert.throws(()=>removeGrader(ctx,{bot:'bot-grader'}),{status:403});
  }
  const admin={state,scope:{role:'admin'},me:{id:'u1'},now:2};
  for(const [fields,code] of [[{bot:''},'invalid_bot_id'],[{bot:'bot/1'},'invalid_bot_id'],[{bot:'b'.repeat(65)},'invalid_bot_id'],[{bot:'b1',note:'x'.repeat(201)},'invalid_note']])
   assert.throws(()=>addGrader(admin,fields),{status:400,message:code},code);
  assert.deepEqual(addGrader(admin,{bot:' 9f1c-2a.b:c ',note:'阅卷1'}),{grader:{bot:'9f1c-2a.b:c',note:'阅卷1',addedBy:'u1',addedAt:2},created:true});
  assert.equal(addGrader(admin,{bot:'9f1c-2a.b:c'}).created,false,'listed once');
  assert.deepEqual(examDocument(state,{now:3}).grader_bots,['9f1c-2a.b:c']);
  for(let n=1;n<GRADERS_MAX;n++)addGrader(admin,{bot:'g'+n});
  assert.throws(()=>addGrader(admin,{bot:'one-more'}),{status:409,message:'graders_full'});
  assert.deepEqual(removeGrader(owner(state,4),{bot:'9f1c-2a.b:c'}),{removed:true});
  assert.deepEqual(removeGrader(owner(state,4),{bot:'9f1c-2a.b:c'}),{removed:false});
  assert.equal(listGraders(state).length,GRADERS_MAX-1);
  const log=state.prepare("SELECT actor,subject,before IS NOT NULL removed FROM changes WHERE kind='exam' AND subject LIKE 'grader:9f1c%' ORDER BY id").all().map(row=>({...row}));
  assert.deepEqual(log,[{actor:'u1',subject:'grader:9f1c-2a.b:c',removed:0},{actor:'u0',subject:'grader:9f1c-2a.b:c',removed:1}]);
 }finally{state.close();}
});

test('a call labelled with a grading Bot reads what the list holds, and every other call is held as before',async()=>{
 const app=await serve();
 try{
  const ids=seed(app.state);
  addExam(owner(app.state),entry({category:'exam',shells:'625'}));
  const read=async(path,bot)=>{const answer=await app.api('tok-own',path,bot===undefined?{}:{'x-muse-bot-id':bot});return answer.body.result??answer.body;};
  const sentence=examNote('exam','script');
  // Without grading Bots, a label changes nothing.
  assert.equal((await read('script?id='+ids.shell,'bot-grader')).exam,sentence);
  addGrader(owner(app.state),{bot:'bot-grader',note:'阅卷1'});
  for(const path of ['script?id='+ids.shell,'muse/abilities/scripts.read?id='+ids.online]){
   const graded=await read(path,'bot-grader');
   assert.equal(graded.exam,undefined,path);assert.ok(JSON.stringify(graded.episodes).includes(path.startsWith('script')?'原稿正文':'转写一'),path);
  }
  assert.equal((await read('scripts?q='+encodeURIComponent('顾先生'),'bot-grader')).rows.find(item=>item.id===ids.shell).exam,undefined);
  // Another Bot, no label, or a label that is not an id: held.
  for(const bot of ['bot-writer',undefined,'bot/grader'])assert.equal((await read('script?id='+ids.shell,bot)).exam,sentence,String(bot));
  removeGrader(owner(app.state),{bot:'bot-grader'});
  assert.equal((await read('script?id='+ids.shell,'bot-grader')).exam,sentence,'taken off, it is held again');
 }finally{await app.close();}
});

test('the owner and administrators keep the list on the 对照考试 page, the gateway file follows at once, and nobody else may',async()=>{
 const app=await serve();
 try{
  const ids=seed(app.state);
  const html=async(token,path)=>{const response=await app.page(token,path);return {status:response.status,text:await response.text()};};
  const fields={category:'learn',hide:'video',shell:'',title:'豪门爆款',work:'',give_shell:'',give_script:String(ids.template),note:'改编考试'};
  // Nobody else opens the page or changes the list.
  assert.equal((await html('tok-c','/exams')).status,403);
  const refused=await app.post('tok-c','/exams',fields);
  assert.equal(refused.status,403);assert.deepEqual(listExams(app.state),[]);
  assert.match((await html('tok-adm','/exams')).text,/名单是空的/);
  // Adding comes back to the page, which shows what went through and the new row.
  const added=await app.post('tok-adm','/exams',fields);
  const [listed]=listExams(app.state);
  assert.equal(added.status,303);assert.equal(added.headers.get('location'),`/console/exams?done=added&id=${listed.id}&held=2#e${listed.id}`);
  assert.deepEqual([listed.hold.names,listed.give.scripts,listed.addedBy],[['豪门爆款'],[ids.template],'u1']);
  const file=JSON.parse(readFileSync(app.examFile,'utf8'));
  assert.deepEqual(file.holds.map(group=>group.note),[examNote('learn','video')]);
  assert.ok(file.holds[0].names.includes(dramaKey('豪门爆款二')));
  assert.deepEqual(JSON.parse(readFileSync(app.examGuardFile,'utf8')).entries,[],'the fingerprints are written beside it, and hold 考题 entries only');
  const shown=(await html('tok-adm',`/exams?done=added&id=${listed.id}&held=2`)).text;
  assert.match(shown,/已加入对照考试名单，Muse 现在读不到这一族的剧本。这一条拦下 2 个剧本/);assert.match(shown,new RegExp(`id="e${listed.id}" data-did="1"`));
  assert.match(shown,/2 个剧本/);assert.match(shown,/剧本和成片/);assert.match(shown,/《豪门模板》/);assert.match(shown,/标交卷/);assert.match(shown,/改编考试/);
  // A refusal shows the page again with why, and what was typed.
  const bad=await app.post('tok-own','/exams',{...fields,title:'狂龙出狱，医武通天\n医仙归来',work:'111'});
  const badText=await bad.text();
  assert.equal(bad.status,400);assert.match(badText,/hongguo:7301928/);assert.match(badText,/name="work" value="111"/);assert.match(badText,/<option value="video" selected>/);
  assert.match(badText,/<textarea class="t" name="title" rows="1" aria-label="剧名" placeholder="剧名，可填多个，一行一个">狂龙出狱，医武通天\n医仙归来<\/textarea>/,'titles are typed one per line');
  const unnamed=await app.post('tok-own','/exams',{...fields,category:''});
  assert.equal(unnamed.status,400);assert.match(await unnamed.text(),/学习或考题/);
  // An entry that would hold many scripts asks first, and 仍然加入 adds it as typed.
  for(let n=0;n<EXAM_WIDE;n++){const id=addVersion(app.state,{scriptKey:'muse:wide'+n,meta:{title:'豪门换梗'+n,kind:'swap',status:'checking'},episodes:episode('换梗'),account:'u3',submittedAt:20+n,source:'muse'}).id;
   app.state.prepare('UPDATE scripts SET parent_id=?,parent_version=1 WHERE id=?').run(ids.template,id);}
  const wideFields={category:'exam',hide:'script',shell:'',title:'豪门爆款二',work:'',give_shell:'',give_script:'',note:''};
  const asked=await app.post('tok-own','/exams',wideFields),askedText=await asked.text();
  assert.equal(asked.status,409);assert.equal(listExams(app.state).length,1,'nothing is stored before 仍然加入');
  assert.match(askedText,new RegExp(`这一条会连带拦住 ${EXAM_WIDE+2} 个剧本，其中 ${EXAM_WIDE+2} 个是从《豪门模板》做出来的`));
  assert.match(askedText,/name="wide" value="1"[^]*name="title" value="豪门爆款二"[^]*仍然加入/);
  const confirmed=await app.post('tok-own','/exams',{...wideFields,wide:'1'});
  assert.equal(confirmed.status,303);assert.match(confirmed.headers.get('location'),new RegExp(`held=${EXAM_WIDE+2}`));
  removeExam(owner(app.state),{id:listExams(app.state).at(-1).id});
  // The library shows the owner and administrators 考试中 on the held rows and the way to the page; nobody else sees either.
  const library=(await html('tok-adm','/scripts')).text;
  assert.match(library,/<span class="acts"><a class="btn sm outlined" href="\/console\/exams"><svg[^]*?<\/svg>对照考试<\/a>/,'apart from the sort buttons, outlined, with an icon');
  const rowOf=id=>library.slice(library.indexOf(`id="s${id}"`)).split('id="s')[1];
  for(const id of [ids.hit,ids.sibling])assert.match(rowOf(id),/考试中/);
  assert.ok(!library.includes(`id="s${ids.template}"`),'a 剧壳 script nobody edited is in 储备栏, not in this list');
  assert.doesNotMatch(rowOf(ids.swap),/考试中/,'a script outside the family is not held');
  const member=(await html('tok-c','/scripts')).text;
  assert.doesNotMatch(member,/考试中|对照考试/);
  // 标交卷 opens a 学习 entry; a 考题 is opened by root alone, and the page says so.
  assert.equal((await app.post('tok-c','/exams/open',{id:String(listed.id)})).status,403);
  const opened=await app.post('tok-own','/exams/open',{id:String(listed.id)});
  assert.equal(opened.status,303);assert.match(opened.headers.get('location'),/done=opened/);
  assert.deepEqual(JSON.parse(readFileSync(app.examFile,'utf8')).holds,[]);
  const after=(await html('tok-own',`/exams?done=opened&id=${listed.id}`)).text;
  assert.match(after,/已交卷，开放了/);assert.match(after,/已开放/);assert.match(after,/主人 标交卷/);assert.doesNotMatch(after,/>标交卷</);
  const {entry:exam}=addExam(owner(app.state),entry({category:'exam',shells:'625'}));
  const never=await app.post('tok-own','/exams/open',{id:String(exam.id)});
  assert.equal(never.status,409);assert.match(await never.text(),/考题考完由 root 自动开放，网页上不点/);assert.equal(listExams(app.state).find(row=>row.id===exam.id).openedAt,null);
  // 拿掉 takes it off.
  assert.equal((await app.post('tok-c','/exams/remove',{id:String(listed.id)})).status,403);
  for(const id of [listed.id,exam.id]){
   const removed=await app.post('tok-own','/exams/remove',{id:String(id)});
   assert.equal(removed.status,303);assert.equal(removed.headers.get('location'),`/console/exams?done=removed&id=${id}`);
  }
  assert.deepEqual(listExams(app.state),[]);
  const gone=(await html('tok-own','/exams?done=removed&id='+exam.id)).text;
  assert.match(gone,/已从对照考试名单拿掉/);assert.match(gone,/名单是空的/);
  // Grading Bots: listed and taken off on the same page, said in their own card, and written to the gateway file at once.
  assert.match(gone,/id="graders"[^]*阅卷 Bot[^]*name="bot"/);
  assert.equal((await app.post('tok-c','/exams/graders',{bot:'bot-grader',grader_note:''})).status,403);
  const listedBot=await app.post('tok-adm','/exams/graders',{bot:'bot-grader',grader_note:'阅卷1'});
  assert.equal(listedBot.status,303);assert.equal(listedBot.headers.get('location'),'/console/exams?done=grader_added#graders');
  assert.deepEqual(JSON.parse(readFileSync(app.examFile,'utf8')).grader_bots,['bot-grader']);
  const withBot=(await html('tok-adm','/exams?done=grader_added')).text;
  assert.match(withBot,/id="graders"[^]*已加入阅卷 Bot，它照常读得到名单上的剧本[^]*<code title="bot-grader">bot-grader<\/code><span>阅卷1<\/span><span>管理员 · /);
  const badBot=await app.post('tok-adm','/exams/graders',{bot:'bot grader',grader_note:'阅卷2'});
  const badBotText=await badBot.text();
  assert.equal(badBot.status,400);assert.match(badBotText,/id="graders"[^]*Bot 编号只能是字母/);assert.match(badBotText,/name="bot" value="bot grader"/);
  const takenOff=await app.post('tok-own','/exams/graders/remove',{bot:'bot-grader'});
  assert.equal(takenOff.headers.get('location'),'/console/exams?done=grader_removed#graders');
  assert.equal(JSON.parse(readFileSync(app.examFile,'utf8')).grader_bots,undefined);
  assert.match((await html('tok-own','/exams?done=grader_missing')).text,/阅卷 Bot 里没有这个编号/);
  // Muse has no ability for the list, so a Bot cannot take its own exam off it or hand it in.
  const abilities=(await app.api('tok-own','muse/abilities')).body.abilities.map(item=>item.name);
  assert.ok(!abilities.some(name=>name.startsWith('exam')));
 }finally{await app.close();}
});
