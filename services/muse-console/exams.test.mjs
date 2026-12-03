import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {openExport} from './export.mjs';
import {openRecords} from './records.mjs';
import {createPrices} from './prices.mjs';
import {createConsole,STATE_SCHEMAS} from './server.mjs';
import {openState,formSecret} from './state.mjs';
import {createOrganizationStore} from './org.mjs';
import {formToken} from './forms.mjs';
import {addVersion,dramaKey} from './scripts.mjs';
import {loadConfig} from './config.mjs';
import {addExam,removeExam,listExams,examHolds,examDocument,EXAM_NOTE} from './exams.mjs';

const PUBLIC='https://muse.test';
const prices=createPrices({version:'t1',currency:'CNY',rows:[]});
const org={administrator:true,organization:{departments:[]},members:[{id:'u0',name:'主人',departmentPaths:[]},{id:'u1',name:'管理员',departmentPaths:[]},
 {id:'u3',name:'丙',departmentPaths:[]},{id:'u7',name:'判卷',departmentPaths:[]}]};
// Each value is both the account token Muse sends and the session cookie a browser sends.
const accounts={'tok-own':'u0','tok-adm':'u1','tok-c':'u3','tok-grader':'u7'};
const episode=content=>[{order:1,title:'第1集',content}];

// The library of one exam drama: its 剧壳 official script (剧目 「顾先生的失约」, 上线剧名 「顾先生的失约挚爱」), a
// transcription under the 上线剧名 with a 红果 id, another transcription under a third name with the same 红果 id, a 换梗
// made from the official script, a 换梗 that is a template of its own and a drama that has nothing to do with it.
function seed(state){
 const shell=addVersion(state,{scriptKey:'shell:625',meta:{title:'顾先生的失约挚爱',kind:'shell',status:'final',dramaKey:dramaKey('顾先生的失约'),
  origin:{shellId:'625',originalTitle:'顾先生的失约',onlineTitle:'顾先生的失约挚爱'}},episodes:episode('原稿正文'),submittedBy:'剧壳导入',submittedAt:1,source:'shell'}).id;
 const online=addVersion(state,{scriptKey:'folder:顾先生的失约挚爱',meta:{title:'顾先生的失约挚爱',kind:'transcribe',status:'final',workId:'hongguo:111'},episodes:episode('转写一'),submittedBy:'转写1',submittedAt:2,source:'folder'}).id;
 const renamed=addVersion(state,{scriptKey:'folder:失约的顾总',meta:{title:'失约的顾总',kind:'transcribe',status:'final',workId:'hongguo:111'},episodes:episode('转写二'),submittedBy:'转写2',submittedAt:3,source:'folder'}).id;
 const swap=addVersion(state,{scriptKey:'muse:swap',meta:{title:'替身新娘的反击',kind:'swap',status:'checking',workId:'hongguo:111'},episodes:episode('换梗正文'),account:'u3',submittedAt:4,source:'muse'}).id;
 state.prepare('UPDATE scripts SET parent_id=?,parent_version=1 WHERE id=?').run(shell,swap);
 const template=addVersion(state,{scriptKey:'shell:900',meta:{title:'豪门模板',kind:'shell',status:'final',origin:{shellId:'900'}},episodes:episode('模板正文'),submittedAt:5,source:'shell'}).id;
 const hit=addVersion(state,{scriptKey:'muse:hit',meta:{title:'豪门爆款',kind:'swap',status:'final',workId:'hongguo:900'},episodes:episode('爆款正文'),account:'u3',submittedAt:6,source:'muse'}).id;
 state.prepare('UPDATE scripts SET parent_id=?,parent_version=1 WHERE id=?').run(template,hit);
 const other=addVersion(state,{scriptKey:'folder:别的剧',meta:{title:'别的剧',kind:'transcribe',status:'final',workId:'hongguo:222'},episodes:episode('别的正文'),submittedAt:7,source:'folder'}).id;
 return {shell,online,renamed,swap,template,hit,other};
}

const owner=(state,now=10)=>({state,scope:{role:'owner'},me:{id:'u0'},now});
const held=state=>[...examHolds(state)?.scripts??[]].sort((a,b)=>a-b);

test('a drama is held by its 剧壳 id, its name or its 红果 id, with its transcriptions and what was made from it, and nothing else',()=>{
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  const ids=seed(state),family=[ids.shell,ids.online,ids.renamed,ids.swap];
  assert.equal(examHolds(state),null,'an empty list holds nothing');
  for(const marks of [{shellId:'625'},{title:'《顾先生的失约》'},{workId:'hongguo:111'}]){
   const {entry}=addExam(owner(state),marks);
   assert.deepEqual(held(state),family,`held by ${JSON.stringify(marks)}`);
   removeExam(owner(state),{id:entry.id});
  }
  // The 上线剧名 alone reaches the official script, whose 剧目 and 红果 transcriptions follow.
  addExam(owner(state),{title:'顾先生的失约挚爱'});
  assert.deepEqual(held(state),family);
  const document=examDocument(state,{graders:['u7'],now:20});
  assert.deepEqual(document.shells,['625']);assert.deepEqual(document.graders,['u7']);assert.equal(document.version,1);
  for(const name of ['顾先生的失约','顾先生的失约挚爱','失约的顾总','替身新娘的反击'])assert.ok(document.names.includes(dramaKey(name)),name);
  assert.ok(!document.names.includes(dramaKey('别的剧')));
 }finally{state.close();}
});

test('holding a 换梗 keeps the template it was made from readable',()=>{
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  const ids=seed(state);
  // The hit carries its template's 红果 id as the drama it came from; that id says nothing about the hit itself.
  addExam(owner(state),{title:'豪门爆款'});
  assert.deepEqual(held(state),[ids.hit]);
  assert.deepEqual(examDocument(state,{graders:[],now:1}).shells,[],'the template\'s 剧壳 id is not held');
 }finally{state.close();}
});

test('only the owner and full administrators change the list, every change is logged, and bad marks are refused',()=>{
 const state=openState(':memory:',{schemas:STATE_SCHEMAS});
 try{
  for(const role of ['member','lead']){
   assert.throws(()=>addExam({state,scope:{role},me:{id:'u3'},now:1},{shellId:'625'}),{status:403,message:'administrator_required'});
  }
  const admin={state,scope:{role:'admin'},me:{id:'u1'},now:2};
  const {entry,created}=addExam(admin,{shellId:' 625 ',title:'顾先生的失约',workId:'hongguo:111',note:'学习循环第一批'});
  assert.equal(created,true);
  assert.deepEqual({...entry,id:undefined},{id:undefined,shellId:'625',dramaKey:dramaKey('顾先生的失约'),workId:'hongguo:111',title:'顾先生的失约',note:'学习循环第一批',addedBy:'u1',addedAt:2});
  assert.equal(addExam(admin,{shellId:'625',title:'顾先生的失约',workId:'hongguo:111'}).created,false,'the same marks are listed once');
  assert.throws(()=>removeExam({state,scope:{role:'member'},me:{id:'u3'},now:3},{id:entry.id}),{status:403});
  for(const [marks,code] of [[{},'exam_marks_required'],[{shellId:'6 25'},'invalid_shell_id'],[{workId:'111'},'invalid_work_id'],[{title:'《》'},'invalid_title'],[{shellId:'1',note:'x'.repeat(201)},'invalid_note']]){
   assert.throws(()=>addExam(admin,marks),{status:400,message:code});
  }
  assert.deepEqual(removeExam(owner(state,4),{id:entry.id}),{removed:true});
  assert.deepEqual(removeExam(owner(state,4),{id:entry.id}),{removed:false});
  assert.deepEqual(listExams(state),[]);
  const log=state.prepare("SELECT actor,subject,before IS NOT NULL removed FROM changes WHERE kind='exam' ORDER BY id").all().map(row=>({...row}));
  assert.deepEqual(log,[{actor:'u1',subject:String(entry.id),removed:0},{actor:'u0',subject:String(entry.id),removed:1}]);
 }finally{state.close();}
});

test('graders may not include the owner, whose account runs the cloud production Bots',()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exam-config-'));
 try{
  const roles=join(dir,'roles.json'),services=join(dir,'services.json');
  writeFileSync(roles,JSON.stringify({owner:'u0',admins:['u1']}));writeFileSync(services,'[]');
  const env={MUSE_CONSOLE_PORT:'29620',MUSE_CONSOLE_GATEWAY_ORIGIN:'http://127.0.0.1:19400',MUSE_CONSOLE_EXPORT_DB:'/x/export.sqlite',MUSE_CONSOLE_PRICES_FILE:'/x/prices.json',
   MUSE_CONSOLE_SERVICES_FILE:services,MUSE_CONSOLE_PUBLIC_ORIGIN:PUBLIC,MUSE_CONSOLE_STATE_DB:'/x/state.sqlite',MUSE_CONSOLE_ROLES_FILE:roles,MUSE_CONSOLE_ORGANIZATION_FILE:'/x/org.json'};
  assert.deepEqual(loadConfig(env).examGraders,[]);assert.equal(loadConfig(env).examFile,null);
  const set=loadConfig({...env,MUSE_CONSOLE_EXAM_GRADERS:'u7, u8,u7',MUSE_CONSOLE_EXAM_FILE:'/x/exams.json'});
  assert.deepEqual(set.examGraders,['u7','u8']);assert.equal(set.examFile,'/x/exams.json');
  assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_EXAM_GRADERS:'u7,u0'}),/must not name the owner/);
  assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_EXAM_GRADERS:'u 7'}),/account ids/);
  assert.throws(()=>loadConfig({...env,MUSE_CONSOLE_EXAM_FILE:'exams.json'}),/absolute/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

async function serve(){
 const dir=mkdtempSync(join(tmpdir(),'muse-console-exams-'));
 const exportPath=join(dir,'export.sqlite');openExport(exportPath).close();
 const records=openRecords(exportPath),state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 const store=createOrganizationStore({path:join(dir,'org.json')});store.update(org,Date.now());
 const gateway={viewer:async cookie=>{const value=String(cookie??'').split('=').slice(1).join('=');const id=accounts[value];return id?{state:'signed-in',account:{id,name:id},gatewayAdmin:false,session:value}:{state:'anonymous'};}};
 const examFile=join(dir,'exams.json');
 const config={basePath:'/console',loginPath:'/account',services:[],publicOrigin:PUBLIC,roles:{owner:'u0',admins:['u1']},quotaEnforced:false,cookieName:'__Host-muse',
  stopListFile:null,viewersFile:null,examFile,examGraders:['u7']};
 const secret=formSecret(state);
 const server=createServer(createConsole({config,prices,gateway,records:()=>records,state,org:store,secret}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const api=async(token,path)=>{const response=await fetch(origin+'/console/api/'+path,{headers:{'x-muse-account-token':token}});return {status:response.status,body:await response.json()};};
 const page=(token,path)=>fetch(origin+'/console'+path,{redirect:'manual',headers:{cookie:'__Host-muse='+token}});
 const post=(token,path,fields)=>fetch(origin+'/console'+path,{method:'POST',redirect:'manual',
  headers:{cookie:'__Host-muse='+token,origin:PUBLIC,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({...fields,csrf:formToken(secret,token)}).toString()});
 return {state,api,page,post,examFile,close:async()=>{await new Promise(resolve=>server.close(resolve));records.close();state.close();rmSync(dir,{recursive:true,force:true});}};
}

test('Muse sees a held drama listed with the exam sentence and no text; the web page and the graders read it as before',async()=>{
 const app=await serve();
 try{
  const ids=seed(app.state);
  // Before the drama is listed, Muse reads its text.
  const before=await app.api('tok-c','script?id='+ids.shell);
  assert.equal(before.body.episodes.episodes[0].content,'原稿正文');assert.equal(before.body.exam,undefined);
  addExam(owner(app.state),{shellId:'625'});
  for(const path of ['script?id='+ids.shell,'muse/abilities/scripts.read?id='+ids.online,'script?id='+ids.swap]){
   const read=await app.api('tok-c',path),body=read.body.result??read.body;
   assert.equal(read.status,200,path);assert.equal(body.episodes,null,path);assert.equal(body.exam,EXAM_NOTE,path);
   assert.ok(!JSON.stringify(body).includes('正文')&&!JSON.stringify(body).includes('转写一'),path+' carries no text');
  }
  // The owner's own Muse is held too: Muse is kept from the drama whoever it works for.
  assert.equal((await app.api('tok-own','script?id='+ids.shell)).body.episodes,null);
  // A drama not on the list answers as before.
  const free=await app.api('tok-c','script?id='+ids.other);
  assert.equal(free.body.episodes.episodes[0].content,'别的正文');assert.equal(free.body.exam,undefined);
  // The list keeps the held row, marked, so Muse knows the drama exists and why it cannot be fetched.
  const list=await app.api('tok-c','scripts?q='+encodeURIComponent('顾先生'));
  const row=list.body.rows.find(item=>item.id===ids.shell);
  assert.equal(row.exam,EXAM_NOTE);
  const listed=(await app.api('tok-c','muse/abilities/scripts.list')).body.result.rows;
  assert.equal(listed.find(item=>item.id===ids.other).exam,undefined);
  // A person reads the official script on the web as before.
  const web=await app.page('tok-c','/scripts/'+ids.shell);
  assert.equal(web.status,200);assert.ok((await web.text()).includes('原稿正文'));
  // A grader's Muse reads it to compare a handed-in script with the original.
  const graded=await app.api('tok-grader','script?id='+ids.shell);
  assert.equal(graded.body.episodes.episodes[0].content,'原稿正文');assert.equal(graded.body.exam,undefined);
 }finally{await app.close();}
});

test('the owner and administrators add and remove entries on the web, the gateway file follows at once, and nobody else may',async()=>{
 const app=await serve();
 try{
  seed(app.state);
  const refused=await app.post('tok-c','/exams',{shell:'625'});
  assert.equal(refused.status,403);assert.deepEqual(listExams(app.state),[]);
  const added=await app.post('tok-adm','/exams',{shell:'625',title:'',work:'',note:'学习循环'});
  assert.equal(added.status,200);assert.match(await added.text(),/已加入对照考试名单/);
  const [entry]=listExams(app.state);
  assert.equal(entry.shellId,'625');assert.equal(entry.addedBy,'u1');
  const file=JSON.parse(readFileSync(app.examFile,'utf8'));
  assert.deepEqual(file.shells,['625']);assert.deepEqual(file.graders,['u7']);assert.ok(file.names.includes(dramaKey('顾先生的失约挚爱')));
  const bad=await app.post('tok-own','/exams',{work:'111'});
  assert.equal(bad.status,400);assert.match(await bad.text(),/hongguo:7301928/);
  assert.equal((await app.post('tok-c','/exams/remove',{id:String(entry.id)})).status,403);
  assert.equal(listExams(app.state).length,1);
  const removed=await app.post('tok-own','/exams/remove',{id:String(entry.id)});
  assert.equal(removed.status,200);assert.match(await removed.text(),/已从对照考试名单拿掉/);
  assert.deepEqual(listExams(app.state),[]);
  assert.deepEqual(JSON.parse(readFileSync(app.examFile,'utf8')).shells,[]);
  // Muse has no ability for the list, so a Bot cannot take its own exam off it.
  const abilities=(await app.api('tok-own','muse/abilities')).body.abilities.map(item=>item.name);
  assert.ok(!abilities.some(name=>name.startsWith('exam')));
 }finally{await app.close();}
});
