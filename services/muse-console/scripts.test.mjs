import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,symlinkSync,rmSync,utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {reserveScripts,restoreDrama,archiveDrama,archiveOfScript,archiveStale,claimOfScript,claimKeyOf,claimScript,releaseClaim,assignClaim,unfinalizeScript,versionsAfterFinal,statusNote,parseInfo,parseReadme,parseShellInfo,dramaKey,originRecordOf,setOrigin,refreshDramaSpend,handIn,charsPerMinute,LOW_DENSITY,createFolderLibrary,scriptsSchema,addVersion,listScripts,getEpisodes,getScript,scriptStats,copyFolderLibrary,pythonJsonDumps,episodesSha256,editEpisode,finalizeScript,changedOrders,stateOf,lineageReader,latestDraftReader,splitEpisodes,sourceClassOf} from './scripts.mjs';
import {scriptsBody,scriptBody} from './pages/scripts.mjs';
import {planReserve} from './reserve-plan.mjs';
import {syncFolders} from './cycle.mjs';
import {originsSchema,choicesOf,markOf,setTags} from './script-origins.mjs';

const tmp=()=>mkdtempSync(join(tmpdir(),'muse-scripts-'));
const good={title:'盛夏',platform:'hongguo',workId:'hongguo:1',episodesTotal:30,episodesDone:30,durationSeconds:3600,chars:36000,status:'final',by:'转写1',finalizedAt:'2026-11-20T10:00:00Z',extra:1};

test('parseInfo validates the contract and ignores unknown keys',()=>{
 const info=parseInfo(JSON.stringify(good));
 assert.equal(info.title,'盛夏');assert.equal('extra' in info,false);
 assert.equal(parseInfo(JSON.stringify({title:'a',platform:'x',status:'final'})).chars,null);
 assert.equal(parseInfo('nope'),null);assert.equal(parseInfo('[]'),null);
 assert.equal(parseInfo(JSON.stringify({...good,status:'done'})),null);
 assert.equal(parseInfo(JSON.stringify({...good,chars:'5'})),null);
 assert.equal(parseInfo(JSON.stringify({...good,title:''})),null);
 assert.equal(parseInfo(JSON.stringify({...good,finalizedAt:'yesterday'})),null);
 assert.equal(parseInfo(JSON.stringify({...good,by:'x'.repeat(20000)})),null);
 assert.equal(parseInfo(JSON.stringify({platform:'x',status:'final'})),null);
});

test('charsPerMinute and the density threshold',()=>{
 assert.equal(charsPerMinute({chars:600,durationSeconds:60}),600);
 assert.equal(charsPerMinute({chars:600,durationSeconds:0}),null);
 assert.equal(charsPerMinute({chars:600}),null);
 assert.equal(LOW_DENSITY,450);
});

function folders(){
 const root=tmp();
 mkdirSync(join(root,'盛夏'));writeFileSync(join(root,'盛夏','说明.json'),JSON.stringify(good));
 writeFileSync(join(root,'盛夏','第001集.md'),'甲'.repeat(10));writeFileSync(join(root,'盛夏','第002集.md'),'乙'.repeat(5));writeFileSync(join(root,'盛夏','第004集.md'),'丙');
 writeFileSync(join(root,'盛夏','第005集.md'),'x'.repeat(200*1024+1));
 mkdirSync(join(root,'无说明'));writeFileSync(join(root,'无说明','第001集.md'),'x');
 mkdirSync(join(root,'.hidden'));mkdirSync(join(root,'空'));
 writeFileSync(join(root,'file.txt'),'x');
 const outside=tmp();mkdirSync(join(outside,'外'));symlinkSync(join(outside,'外'),join(root,'链接'));
 symlinkSync('/etc/hostname',join(root,'盛夏','第003集.md'));
 return {root,outside};
}

test('a folder with no episode file at the top is read from its episodes folder, and the whole-drama file beside them is left alone',()=>{
 const root=tmp();
 try{
  mkdirSync(join(root,'甲','episodes'),{recursive:true});
  writeFileSync(join(root,'甲','《甲》第1-2集.md'),'合订本'.repeat(20));
  writeFileSync(join(root,'甲','episodes','第1集.md'),'一');writeFileSync(join(root,'甲','episodes','第002集.md'),'二二');
  mkdirSync(join(root,'乙','episodes'),{recursive:true});
  writeFileSync(join(root,'乙','第1集.md'),'顶层');writeFileSync(join(root,'乙','episodes','第1集.md'),'子目录');writeFileSync(join(root,'乙','episodes','第2集.md'),'子目录二');
  mkdirSync(join(root,'丙'));writeFileSync(join(root,'丙','《丙》第1-2集.md'),'只有合订本');
  const lib=createFolderLibrary({root});
  assert.deepEqual(lib.orders('甲'),[1,2]);
  assert.deepEqual(lib.episodes('甲',0,20).map(item=>[item.order,item.content]),[[1,'一'],[2,'二二']]);
  assert.deepEqual(lib.orders('乙'),[1],'what is at the top wins whole; the two folders are never mixed');
  assert.equal(lib.episodes('乙',0,20)[0].content,'顶层');
  assert.deepEqual(lib.orders('丙'),[],'a whole-drama file alone is no episode');
  // A change inside episodes/ moves the folder's time, so the next copy reads it again.
  const later=new Date(Date.now()+3_600_000);
  utimesSync(join(root,'甲','episodes','第1集.md'),later,later);
  assert.ok(createFolderLibrary({root}).list().find(row=>row.folder==='甲').mtime>=later.getTime()-1000);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('folder library lists first level only, caches, and reads episodes safely',()=>{
 const {root,outside}=folders();
 try{
  let clock=1000;
  const lib=createFolderLibrary({root,now:()=>clock,ttlMs:600000});
  const rows=lib.list();
  assert.deepEqual(rows.map(row=>row.folder).sort(),['无说明','盛夏','空'].sort());
  assert.equal(rows.find(row=>row.folder==='无说明').info,null);
  assert.equal(rows.find(row=>row.folder==='盛夏').info.status,'final');
  mkdirSync(join(root,'新剧'));
  assert.equal(lib.list().length,3);
  clock+=600001;assert.equal(lib.list().length,4);
  assert.deepEqual(lib.orders('盛夏'),[1,2,4]);
  const page=lib.episodes('盛夏',2,20);
  assert.deepEqual(page.map(item=>item.order),[2,4]);
  assert.equal(page[0].chars,5);
  assert.equal(lib.episodes('..',1,5),null);assert.equal(lib.episodes('链接',1,5),null);assert.equal(lib.episodes('.hidden',1,5),null);
  assert.equal(lib.episodes('盛夏',1,1).length,1);
  assert.equal(createFolderLibrary({root,maxDramas:1}).list().length,1);
 }finally{rmSync(root,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true});}
});

const eps=[{order:2,title:'二',content:'bb'},{order:1,title:'一',content:'aaa'}];
function store(){const dir=tmp(),db=new DatabaseSync(join(dir,'s.sqlite'));scriptsSchema(db);return {dir,db};}

test('addVersion is idempotent, versions on change and keeps explicit numbers',()=>{
 const {dir,db}=store();
 try{
  const meta={title:'甲',platform:'hongguo',workId:'hongguo:9',status:'final',durationSeconds:60};
  const a=addVersion(db,{scriptKey:'k1',meta,episodes:eps,submittedBy:'u',submittedAt:10,source:'folder'});
  assert.deepEqual(a,{id:1,version:1,created:true});
  assert.deepEqual(addVersion(db,{scriptKey:'k1',meta,episodes:[...eps].reverse(),submittedAt:20}),{id:1,version:1,created:false});
  const b=addVersion(db,{scriptKey:'k1',meta,episodes:[...eps,{order:3,title:'三',content:'c'}],submittedAt:30});
  assert.equal(b.version,2);
  const row=getScript(db,1);
  assert.equal(row.script.episodes,3);assert.equal(row.script.chars,6);assert.equal(row.script.current_version,2);assert.equal(row.versions.length,2);assert.equal(row.script.cpm,6);
  assert.equal(getEpisodes(db,1,1,0,20).episodes.length,2);
  assert.equal(getEpisodes(db,1,null,2,1).episodes[0].order,2);
  assert.equal(getEpisodes(db,1,9,0,1),null);assert.equal(getEpisodes(db,7,1,0,1),null);
  assert.deepEqual(addVersion(db,{scriptKey:'k2',meta:{title:'乙'},episodes:eps,submittedAt:5,number:4}),{id:2,version:4,created:true});
  assert.equal(addVersion(db,{scriptKey:'k2',meta:{title:'乙'},episodes:eps,submittedAt:5,number:4}).created,false);
  assert.throws(()=>addVersion(db,{scriptKey:'k2',meta:{title:'乙'},episodes:[eps[0]],submittedAt:5,number:4}),/other content/);
  assert.throws(()=>addVersion(db,{scriptKey:'k3',meta:{title:'x'},episodes:[],submittedAt:1}),/non-empty/);
  assert.equal(db.prepare('SELECT count(*) n FROM scripts').get().n,2);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test('listScripts filters, sorts, pages and stats',()=>{
 const {dir,db}=store();
 try{
  const add=(key,title,status,chars,at,work)=>addVersion(db,{scriptKey:key,meta:{title,status,workId:work,durationSeconds:60},episodes:[{order:1,title:'t',content:'x'.repeat(chars)}],submittedAt:at});
  add('a','甲 100%','final',600,1,'h:1');add('b','乙','transcribing',300,3,'h:2');add('c','丙','final',900,2,'h:3');
  assert.deepEqual(listScripts(db,{sort:'finished'}).rows.map(r=>r.title),['乙','丙','甲 100%']);
  assert.deepEqual(listScripts(db,{sort:'chars'}).rows.map(r=>r.title),['丙','甲 100%','乙']);
  assert.deepEqual(listScripts(db,{sort:'heat',heat:new Map([['h:3',1],['甲 100%',2]])}).rows.map(r=>r.title),['丙','甲 100%','乙']);
  assert.deepEqual(listScripts(db,{status:['final']}).rows.length,2);
  assert.deepEqual(listScripts(db,{q:'%'}).rows.map(r=>r.title),['甲 100%']);
  assert.deepEqual(listScripts(db,{q:'h:2'}).rows.map(r=>r.title),['乙']);
  const first=listScripts(db,{limit:2,sort:'chars'});assert.equal(first.rows.length,2);
  assert.deepEqual(listScripts(db,{limit:2,sort:'chars',cursor:first.next}).rows.map(r=>r.title),['乙']);
  const stats=scriptStats(db);
  assert.equal(stats.final,2);assert.equal(stats.episodes,3);assert.equal(stats.chars,1800);assert.equal(stats.medianCpm,600);assert.equal(stats.lowDensity,1);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test('copyFolderLibrary copies once and leaves folders alone',()=>{
 const {root,outside}=folders(),{dir,db}=store();
 try{
  const lib=createFolderLibrary({root});
  const first=copyFolderLibrary(db,lib);
  assert.deepEqual(first,{copied:2,skipped:0,empty:1});
  assert.deepEqual(copyFolderLibrary(db,createFolderLibrary({root})),{copied:0,skipped:2,empty:1});
  const row=db.prepare("SELECT * FROM scripts WHERE script_key='folder:盛夏'").get();
  assert.equal(row.source,'folder');assert.equal(row.episodes,3);assert.equal(row.platform,'hongguo');assert.equal(row.current_version,1);
  assert.equal(db.prepare("SELECT status FROM scripts WHERE script_key='folder:无说明'").get().status,'missing');
 }finally{db.close();rmSync(root,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true});rmSync(dir,{recursive:true,force:true});}
});

test('pythonJsonDumps matches known Python output byte for byte',()=>{
 assert.equal(pythonJsonDumps({b:1,a:[true,null,'x']}),'{"a":[true,null,"x"],"b":1}');
 assert.equal(pythonJsonDumps('a"b\\c\n\t\r\b\f\x01\x1f\x7f/中文😀'),'"a\\"b\\\\c\\n\\t\\r\\b\\f\\u0001\\u001f\x7f/中文😀"');
 assert.equal(pythonJsonDumps({'😀':1,'\uffff':2,'z':3}),'{"z":3,"\uffff":2,"😀":1}');
 assert.throws(()=>pythonJsonDumps(1.5));
 assert.equal(episodesSha256([{order:2,title:'b',content:'y'},{order:1,title:'a',content:'x'}]),episodesSha256([{order:1,title:'a',content:'x'},{order:2,title:'b',content:'y'}]));
});

test('pythonJsonDumps agrees with python3 when available',t=>{
 let version;
 try{version=execFileSync('python3',['-I','--version'],{encoding:'utf8'});}catch{t.skip('no python3');return;}
 const samples=[[{order:2,title:'二\u0000"',content:'行1\n行2\t\\ \u007f   😀 é'},{order:1,title:'',content:'a/b'}],{z:[1,{y:null,'😀':true,'￿':0,'a':-5}],'é':'\u0001'}];
 for(const sample of samples){
  const out=execFileSync('python3',['-I','-c','import json,sys;print(json.dumps(json.loads(sys.stdin.read()),ensure_ascii=False,sort_keys=True,separators=(",",":")),end="")'],{input:JSON.stringify(sample),encoding:'utf8'});
  assert.equal(pythonJsonDumps(sample),out);
 }
});

test('pages escape values and show warnings',()=>{
 const {dir,db}=store();
 try{
  addVersion(db,{scriptKey:'a',meta:{title:'<b>薄</b>',platform:'douyin',status:'final',durationSeconds:600,episodesTotal:2},episodes:[{order:1,title:'<i>',content:'<script>x'}],submittedAt:1700000000000,submittedBy:'<u>'});
  const {rows}=listScripts(db,{});
  const html=scriptsBody({base:'/console',rows,stats:scriptStats(db),heat:new Map([['<b>薄</b>',3]])});
  assert.ok(!html.includes('<b>薄</b>'));assert.ok(html.includes('&lt;b&gt;薄'));assert.ok(html.includes('偏薄'));assert.ok(html.includes('#3'));assert.ok(html.includes('/console/scripts/1/download'));
  assert.deepEqual(html.match(/<script[^>]*>/gi),['<script src="/console/assets/library.js" defer>'],'no inline script; only the library\'s, loaded from the console');
  const one=getScript(db,1),page=getEpisodes(db,1,null,0,20);
  const detail=scriptBody({base:'/console',script:one.script,versions:one.versions,version:page.version,episodes:page.episodes});
  assert.ok(!detail.includes('<i>'));assert.deepEqual(detail.match(/<script[^>]*>/gi),['<script src="/console/assets/reader.js" defer>','<script src="/console/assets/library.js" defer>'],'no inline script; only the reader and the library\'s, loaded from the console');assert.ok(detail.includes('&lt;u&gt;'));
  assert.match(detail,/<section class="ep" id="e1" data-ep="1"><h2>[\s\S]*?<\/h2><div class="text">&lt;script&gt;x<\/div><\/section>/,'the text reads straight down, one section per episode');
  assert.match(detail,/<nav class="rlist" aria-label="集数"><span class="ind" hidden><\/span><a href="#e1" data-ep="1">/,'the list beside it links to each episode');
  assert.ok(html.includes('&lt;u&gt;'),'the list names who handed the script in');
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

const README='# 盛夏芬德拉\n\n- hongguo 编号：hongguo:7550544718799588376\n- 完成集数：82 集（全剧）\n- 转写 Bot：转写1\n- 入库日期：2026-11-26\n- 说明：按集定稿的分场剧本。\n';

test('a cloud library folder with README.md and unpadded episode names is listed as 待查 without an acceptance record and read in order',()=>{
 const root=tmp();
 try{
  mkdirSync(join(root,'盛夏芬德拉'));writeFileSync(join(root,'盛夏芬德拉','README.md'),README);
  for(const name of ['第1集.md','第2集.md','第10集.md','第9集.md','第002集.md','第0集.md'])writeFileSync(join(root,'盛夏芬德拉',name),name);
  const lib=createFolderLibrary({root});
  const [row]=lib.list();
  assert.deepEqual({title:row.info.title,platform:row.info.platform,workId:row.info.workId,episodesDone:row.info.episodesDone,episodesTotal:row.info.episodesTotal,by:row.info.by,status:row.info.status},
   {title:'盛夏芬德拉',platform:'hongguo',workId:'hongguo:7550544718799588376',episodesDone:82,episodesTotal:82,by:'转写1',status:'checking'});
  assert.equal(Date.parse(row.info.finalizedAt),Date.parse('2026-11-25T16:00:00Z'));
  assert.deepEqual(lib.orders('盛夏芬德拉'),[1,2,9,10]);
  assert.deepEqual(lib.episodes('盛夏芬德拉',0,20).map(item=>item.content),['第1集.md','第002集.md','第9集.md','第10集.md'],'the padded name wins when both exist');
  const before=row.mtime;
  utimesSync(join(root,'盛夏芬德拉','第9集.md'),new Date(before+60_000),new Date(before+60_000));
  assert.ok(createFolderLibrary({root}).list()[0].mtime>before,'rewriting an episode in place counts as a change');
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('parseReadme falls back to the folder name and leaves unknown fields empty',()=>{
 const info=parseReadme('没有标题的说明\n- 完成集数：12 集\n',"家里家外");
 assert.deepEqual([info.title,info.platform,info.workId,info.episodesDone,info.episodesTotal,info.by,info.finalizedAt,info.status],['家里家外',null,null,12,null,null,null,'checking']);
});

test('a README heading that names the document gives way to the folder name',()=>{
 const title=heading=>parseReadme('# '+heading+'\n','消失的那些年').title;
 for(const heading of ['README','交付说明','《先赴前程，再赴婚约》转写交付说明（README）','《一纸离书，四个春天》转写交付说明','《消失的那些年》转写收口（全 74 集）'])assert.equal(title(heading),'消失的那些年',heading);
 for(const heading of ['爱情说明书','错把真心交付你'])assert.equal(title(heading),heading,'a drama name that only holds 说明 or 交付 stays');
});

test('folder sync renames a script it once titled after its README, with its 原剧名 and claim, whether or not the folder changed',()=>{
 const {db}=store(),root=tmp();
 try{
  originsSchema(db);
  mkdirSync(join(root,'家里家外'));writeFileSync(join(root,'家里家外','README.md'),'# 交付说明\n');writeFileSync(join(root,'家里家外','第1集.md'),'正文');
  const {id}=addVersion(db,{scriptKey:'folder:家里家外',meta:{title:'交付说明',kind:'transcribe',status:'checking'},episodes:[{order:1,title:'第1集',content:'正文'}],submittedAt:1,source:'folder'});
  setOrigin(db,id,{drama_title:'交付说明'},1);
  claimScript(db,{id,account:'u1',group:'u1',now:2});
  db.exec('CREATE TABLE IF NOT EXISTS folder_sync(folder TEXT PRIMARY KEY,mtime INTEGER NOT NULL)');
  db.prepare('INSERT INTO folder_sync(folder,mtime) VALUES(?,?)').run('家里家外',Date.now()+60_000);
  assert.equal(syncFolders({state:db,library:createFolderLibrary({root}),addVersion}).read,0);
  assert.equal(db.prepare('SELECT title FROM scripts WHERE id=?').get(id).title,'家里家外');
  assert.equal(originRecordOf(db,id).origin.drama_title,'家里家外');
  assert.equal(claimOfScript(db,id).account,'u1');
  assert.equal(claimKeyOf(db,id),'drama:家里家外');
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('a 定稿 records which version it was, a later version shows as after it, taking it back out forgets it, and one finalized before this was kept is worked out',()=>{
 const {db}=store();
 const add=(key,at,text)=>addVersion(db,{scriptKey:key,meta:{title:key,kind:'transcribe',status:'checking'},episodes:[{order:1,title:'',content:text}],submittedAt:at,source:'folder',keepFinal:true});
 const {id}=add('甲',1000,'一');
 add('甲',2000,'二');
 finalizeScript(db,{id,account:'u1',now:2500,version:2,force:true});
 let row=db.prepare('SELECT * FROM scripts WHERE id=?').get(id);
 assert.deepEqual([row.status,row.final_version,versionsAfterFinal(row)],['final',2,0]);
 add('甲',3000,'三');
 add('甲',4000,'四');
 row=db.prepare('SELECT * FROM scripts WHERE id=?').get(id);
 assert.equal(row.final_version,2,'the final version stays what it was');
 assert.equal(versionsAfterFinal(row),2);
 assert.match(statusNote(row),/（定稿的是第 2 版），之后又多了 2 个新版本；你的修改记成新版本，等复核/);
 unfinalizeScript(db,{id,account:'u1',now:5000});
 row=db.prepare('SELECT * FROM scripts WHERE id=?').get(id);
 assert.deepEqual([row.status,row.final_version,versionsAfterFinal(row)],['checking',null,0]);
 assert.doesNotMatch(statusNote(row),/定稿后|之后又多了/,'nothing about versions after a 定稿 that is gone');
 // Finalized before the version was recorded: the last version saved before its time; an import's own 定稿: its first version.
 const old=add('乙',1000,'一').id;add('乙',2000,'二');add('乙',9000,'三');
 db.prepare("UPDATE scripts SET status='final',final_by='u1',final_at=2500,final_version=NULL WHERE id=?").run(old);
 const imported=addVersion(db,{scriptKey:'folder:丙',meta:{title:'丙',kind:'transcribe',status:'final'},episodes:[{order:1,title:'',content:'一'}],submittedAt:1,source:'folder'}).id;
 addVersion(db,{scriptKey:'folder:丙',meta:{title:'丙',kind:'transcribe',status:'final'},episodes:[{order:1,title:'',content:'改'}],submittedAt:2,source:'folder'});
 db.prepare('UPDATE scripts SET final_version=NULL WHERE id=?').run(imported);
 scriptsSchema(db);
 assert.equal(db.prepare('SELECT final_version v FROM scripts WHERE id=?').get(old).v,2);
 assert.equal(db.prepare('SELECT final_version v FROM scripts WHERE id=?').get(imported).v,1);
 assert.equal(versionsAfterFinal(db.prepare('SELECT * FROM scripts WHERE id=?').get(imported)),1,'the folder\'s later copy shows as after the 定稿');
 assert.equal(versionsAfterFinal({status:'checking',current_version:5,final_version:1}),0,'only a final script has versions after it');
});

test('a README with an acceptance record is 定稿 on it and names who accepted; one without is 待查',()=>{
 const reviewed=parseReadme('# 甲\n- 完成集数：3 集（全剧）\n\n## 验收记录（2026-11-28，主编1 独立复核）\n逐集核过\n','甲');
 assert.deepEqual([reviewed.status,reviewed.review],['final',{heading:'验收记录（2026-11-28，主编1 独立复核）',by:'主编1'}]);
 assert.deepEqual(parseReadme('# 乙\n## 验收结论\n通过\n','乙').review,{heading:'验收结论',by:null},'a record that names nobody still counts');
 assert.equal(parseReadme('# 丙\n## 本剧的验收口径\n只数汉字\n','丙').status,'checking','how to accept is not an acceptance');
 assert.equal(parseReadme('# 丁\n## 需原音复核清单\n','丁').review,null);
 assert.equal(parseReadme('# 戊\n## 放行条\n放行\n','戊').status,'final');
});

test('folder sync: a new README transcript is 定稿 on its record or 待查 without one, and a script already there keeps its status',()=>{
 const {db}=store(),root=tmp();
 try{
  originsSchema(db);
  const folder=(name,readme,body='正文')=>{mkdirSync(join(root,name));writeFileSync(join(root,name,'README.md'),readme);writeFileSync(join(root,name,'第1集.md'),body);};
  const row=title=>db.prepare('SELECT id,status,final_by,final_at,final_basis FROM scripts WHERE title=?').get(title);
  // An older import: 定稿 by the old rule, nobody behind it, and a README that does have a record.
  folder('旧入库','# 旧入库\n## 验收记录（主编1 实跑）\n');
  db.exec("CREATE TABLE IF NOT EXISTS folder_sync(folder TEXT PRIMARY KEY,mtime INTEGER NOT NULL)");
  addVersion(db,{scriptKey:'folder:旧入库',meta:{title:'旧入库',kind:'transcribe',status:'final'},episodes:[{order:1,title:'',content:'正文'}],submittedAt:1,source:'folder'});
  folder('旧无记录','# 旧无记录\n');
  addVersion(db,{scriptKey:'folder:旧无记录',meta:{title:'旧无记录',kind:'transcribe',status:'final'},episodes:[{order:1,title:'',content:'正文'}],submittedAt:1,source:'folder'});
  folder('新有记录','# 新有记录\n## 验收结论\n通过\n');
  folder('新无记录','# 新无记录\n');
  syncFolders({state:db,library:createFolderLibrary({root}),addVersion});
  assert.deepEqual([row('新有记录').status,row('新有记录').final_by,row('新有记录').final_basis],['final',null,'README.md「验收结论」']);
  assert.equal(row('新无记录').status,'checking');
  assert.equal(row('旧入库').status,'final');assert.deepEqual([row('旧入库').final_by,row('旧入库').final_basis],['主编1','README.md「验收记录（主编1 实跑）」'],'an import that was already 定稿 gets its basis, and the status stays');
  assert.equal(row('旧无记录').status,'final','nothing is taken back out in bulk');
  assert.equal([row('旧无记录').final_by,row('旧无记录').final_basis].filter(Boolean).length,0);
  // The folder changes: a status a script already has is kept, and one a lead took back out is not put back.
  unfinalizeScript(db,{id:row('旧无记录').id,account:'u1',now:5});
  for(const name of ['旧无记录','新无记录','新有记录']){writeFileSync(join(root,name,'第1集.md'),'改过的正文');utimesSync(join(root,name,'第1集.md'),new Date(Date.now()+8000),new Date(Date.now()+8000));}
  syncFolders({state:db,library:createFolderLibrary({root}),addVersion});
  assert.equal(row('旧无记录').status,'checking','taken back out stays out when its folder changes');
  assert.equal(row('新无记录').status,'checking');assert.equal(row('新有记录').status,'final');
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('a version keeps its 字数 (letters and digits) next to its characters, an older database gets them filled in, and the library sorts and totals by 字数',()=>{
 const {db}=store();
 const add=(key,text)=>addVersion(db,{scriptKey:key,meta:{title:key,kind:'transcribe',status:'checking'},episodes:[{order:1,title:'',content:text}],submittedAt:1,source:'muse'});
 const long=add('长',  '一二三四五，六七八九十。').id,wordy=add('标点多','好！！！！？？？……好').id;
 let rows=db.prepare('SELECT title,chars,words FROM scripts ORDER BY id').all();
 assert.deepEqual(rows.map(row=>[row.title,row.chars,row.words]),[['长',12,10],['标点多',11,2]],'chars is every character, words only letters and digits');
 assert.equal(db.prepare('SELECT words FROM script_versions WHERE script_id=?').get(long).words,10);
 // A database from before the column: every version and the script get it from the episodes.
 db.exec('UPDATE script_versions SET words=NULL');db.exec('UPDATE scripts SET words=NULL');
 scriptsSchema(db);
 rows=db.prepare('SELECT title,words FROM scripts ORDER BY id').all();
 assert.deepEqual(rows.map(row=>row.words),[10,2]);
 assert.deepEqual(db.prepare('SELECT words FROM script_versions ORDER BY script_id').all().map(row=>row.words),[10,2]);
 // The library lists, sorts and totals by 字数 and not by characters.
 assert.deepEqual(listScripts(db,{sort:'chars',all:true}).rows.map(row=>[row.title,row.words]),[['长',10],['标点多',2]]);
 add('第三',  'abc 123');
 assert.deepEqual(listScripts(db,{sort:'chars',all:true}).rows.map(row=>row.title),['长','第三','标点多']);
 const stats=scriptStats(db);
 assert.equal(stats.words,10+2+6);assert.equal(stats.chars,12+11+7);
 assert.equal(getScript(db,long).versions[0].words,10);
});

const SHELL={title:'盛夏芬德拉',status:'final',source:'shell',kind:'official',shellId:'shell-77',originalTitle:'《盛夏 芬德拉》',onlineTitle:'盛夏芬德拉',spendYuan:612345.5,spendThrough:'2026-11-27',importedAt:'2026-11-28T06:00:00Z',episodesSplit:false,files:[{name:'盛夏.docx',sha256:'a'.repeat(64),bytes:1234}],extra:1};

test('the 剧壳 import 说明.json follows its contract',()=>{
 const info=parseShellInfo(JSON.stringify(SHELL));
 assert.equal(info.shellId,'shell-77');assert.equal(info.spendYuan,612345.5);assert.equal(info.episodesSplit,false);assert.equal(info.extra,undefined);
 for(const bad of [{...SHELL,kind:'transcription'},{...SHELL,source:'剧壳导入'},{...SHELL,shellId:''},{...SHELL,spendThrough:'昨天'},{...SHELL,files:[{name:'x',sha256:'zz',bytes:1}]},{...SHELL,episodesSplit:'no'}])
  assert.equal(parseShellInfo(JSON.stringify(bad)),null,JSON.stringify(bad).slice(0,60));
 assert.equal(dramaKey('《盛夏 芬德拉》'),dramaKey('盛夏芬德拉'));assert.equal(dramaKey('ＡＢ・c！'),'abc');assert.equal(dramaKey('  '),null);
});

test('a folder description\'s 风格 is kept as its writer\'s, a script new to the library without one takes the default, and a script already there or set by a person does not',()=>{
 const {dir,db}=store(),root=tmp(),shellRoot=tmp();
 try{
  originsSchema(db);
  const folder=(name,files)=>{mkdirSync(join(root,name));for(const [file,text] of Object.entries(files))writeFileSync(join(root,name,file),text);};
  folder('戊剧',{'说明.json':JSON.stringify({...good,title:'戊剧',workId:'hongguo:5'}),'第1集.md':'五'});
  syncFolders({state:db,library:createFolderLibrary({root}),addVersion});
  folder('甲剧',{'说明.json':JSON.stringify({...good,title:'甲剧',workId:'hongguo:1',category:'漫剧'}),'第1集.md':'一'});
  folder('乙剧',{'README.md':'# 乙剧\n风格：真人 剧\n','第1集.md':'二'});
  folder('丙剧',{'说明.json':JSON.stringify({...good,title:'丙剧',workId:'hongguo:3',category:'推文'}),'第1集.md':'三'});
  folder('丁剧',{'说明.json':JSON.stringify({...good,title:'丁剧',workId:'hongguo:4'}),'第1集.md':'四'});
  writeFileSync(join(root,'戊剧','第1集.md'),'五改');utimesSync(join(root,'戊剧','第1集.md'),new Date(Date.now()+5000),new Date(Date.now()+5000));
  syncFolders({state:db,library:createFolderLibrary({root}),addVersion,defaultCategory:'ai'});
  const idOf=title=>db.prepare('SELECT id FROM scripts WHERE title=?').get(title).id;
  assert.deepEqual(markOf(db,idOf('甲剧'),'category'),{value:'manju',by:'转写1',inferred:false},'the description says it: the Bot that wrote it is named, and the default does not come into it');
  assert.deepEqual(markOf(db,idOf('乙剧'),'category'),{value:'real',by:'folder',inferred:false},'the README line 风格：… is read too');
  assert.deepEqual(markOf(db,idOf('丙剧'),'category'),{value:'ai',by:'system',inferred:false},'推文 is none of the three: left out, the drama is stored, and as it is new it takes the default');
  assert.deepEqual(markOf(db,idOf('丁剧'),'category'),{value:'ai',by:'system',inferred:false});
  assert.equal(markOf(db,idOf('戊剧'),'category'),null,'a script already in the library is not given the default when its folder changes: that is for scripts.categories.apply');
  // A person sets it; a later description does not take it back.
  setTags(db,{id:idOf('甲剧'),kind:'category',values:'真人剧',actor:'u1',now:5});
  writeFileSync(join(root,'甲剧','说明.json'),JSON.stringify({...good,title:'甲剧',workId:'hongguo:1',category:'AI剧'}));
  utimesSync(join(root,'甲剧','说明.json'),new Date(Date.now()+9000),new Date(Date.now()+9000));
  syncFolders({state:db,library:createFolderLibrary({root}),addVersion,defaultCategory:'ai'});
  assert.deepEqual(markOf(db,idOf('甲剧'),'category'),{value:'real',by:'u1',inferred:false});
  // With no default a new script stays 未分.
  folder('己剧',{'说明.json':JSON.stringify({...good,title:'己剧',workId:'hongguo:6'}),'第1集.md':'六'});
  syncFolders({state:db,library:createFolderLibrary({root}),addVersion});
  assert.equal(markOf(db,idOf('己剧'),'category'),null);
  // The 剧壳 import says it in 说明.json the same way, and takes the default when it does not.
  mkdirSync(join(shellRoot,'官方'));writeFileSync(join(shellRoot,'官方','说明.json'),JSON.stringify({...SHELL,category:'3D 漫剧'}));writeFileSync(join(shellRoot,'官方','第001集.md'),'正版');
  mkdirSync(join(shellRoot,'官方二'));writeFileSync(join(shellRoot,'官方二','说明.json'),JSON.stringify({...SHELL,shellId:'shell-78',title:'官方二'}));writeFileSync(join(shellRoot,'官方二','第001集.md'),'正版二');
  syncFolders({state:db,library:createFolderLibrary({root:shellRoot,shell:true}),addVersion,shell:true,defaultCategory:'ai'});
  assert.deepEqual(markOf(db,db.prepare("SELECT id FROM scripts WHERE script_key='shell:shell-77'").get().id,'category'),{value:'manju',by:'剧壳导入',inferred:false});
  assert.deepEqual(markOf(db,db.prepare("SELECT id FROM scripts WHERE script_key='shell:shell-78'").get().id,'category'),{value:'ai',by:'system',inferred:false});
 }finally{db.close();rmSync(dir,{recursive:true,force:true});rmSync(root,{recursive:true,force:true});rmSync(shellRoot,{recursive:true,force:true});}
});

test('an imported official script comes first and gathers the transcriptions of the same drama',()=>{
 const {dir,db}=store(),shellRoot=tmp(),root=tmp();
 try{
  mkdirSync(join(root,'盛夏芬德拉'));writeFileSync(join(root,'盛夏芬德拉','README.md'),'# 盛夏芬德拉\n');writeFileSync(join(root,'盛夏芬德拉','第1集.md'),'转写的第一集');
  mkdirSync(join(root,'另一部'));writeFileSync(join(root,'另一部','第1集.md'),'别的剧');
  syncFolders({state:db,library:createFolderLibrary({root}),addVersion});
  mkdirSync(join(shellRoot,'任意名字'));writeFileSync(join(shellRoot,'任意名字','说明.json'),JSON.stringify(SHELL));
  writeFileSync(join(shellRoot,'任意名字','第001集.md'),'正版全文'.repeat(70000));
  mkdirSync(join(shellRoot,'没有说明'));writeFileSync(join(shellRoot,'没有说明','第1集.md'),'x');
  mkdirSync(join(shellRoot,'.写到一半'));writeFileSync(join(shellRoot,'.写到一半','说明.json'),JSON.stringify({...SHELL,shellId:'half'}));writeFileSync(join(shellRoot,'.写到一半','第1集.md'),'x');
  const shell=createFolderLibrary({root:shellRoot,shell:true});
  assert.equal(syncFolders({state:db,library:shell,addVersion,shell:true}).read,1,'only folders with a valid 说明.json, never hidden ones');
  const official=db.prepare("SELECT * FROM scripts WHERE script_key='shell:shell-77'").get();
  assert.equal(official.kind,'shell');assert.ok(official.chars>200*1024/3,'an unsplit script over 200 KB is read whole');
  const listed=listScripts(db,{}).rows;
  assert.deepEqual(listed.map(row=>row.title),['盛夏芬德拉','另一部'],'official first; its transcription is left out of the list');
  assert.equal(listScripts(db,{all:true}).rows.length,3);
  const one=getScript(db,official.id);
  assert.deepEqual(one.related.map(item=>item.title),['盛夏芬德拉']);assert.equal(one.script.origin.shellId,'shell-77');
  const transcription=listScripts(db,{all:true}).rows.find(row=>row.kind!=='shell'&&row.title==='盛夏芬德拉');
  assert.deepEqual(getScript(db,transcription.id).related.map(item=>item.id),[official.id]);
  const page=scriptBody({base:'/console',script:one.script,versions:one.versions,version:1,episodes:[],related:one.related});
  assert.match(page,/正版/);assert.doesNotMatch(page,/累计消耗|¥612,346/,'the drama\'s spend is no longer shown');assert.match(page,/未分集/);assert.match(page,/转写版/);
  assert.ok(page.includes('/console/scripts/'+transcription.id));assert.match(page,/剧目 <b>《盛夏 芬德拉》<\/b>/,'剧目 written differently from the title is shown');assert.doesNotMatch(page,/上线剧名 <b>/,'上线剧名 equal to the title is not repeated');
  rmSync(join(shellRoot,'任意名字'),{recursive:true});mkdirSync(join(shellRoot,'改了名'));writeFileSync(join(shellRoot,'改了名','说明.json'),JSON.stringify({...SHELL,spendYuan:700000}));writeFileSync(join(shellRoot,'改了名','第001集.md'),'新的正版');
  syncFolders({state:db,library:createFolderLibrary({root:shellRoot,shell:true}),addVersion,shell:true});
  assert.equal(db.prepare("SELECT count(*) n FROM scripts WHERE kind='shell'").get().n,1,'the same shellId in another folder is the same script');
  assert.equal(db.prepare("SELECT current_version v FROM scripts WHERE script_key='shell:shell-77'").get().v,2);
 }finally{db.close();for(const path of [dir,shellRoot,root])rmSync(path,{recursive:true,force:true});}
});

const JUBIAN={title:'盛夏芬德拉',status:'final',source:'jubian',kind:'official',jubianId:'12',originalTitle:'盛夏芬德拉',episodesTotal:2,episodesSplit:true,importedAt:'2026-11-30T02:00:00Z',
 projects:[{id:9,name:'盛夏芬德拉-正式'}],files:[{name:'盛夏.txt',sha256:'b'.repeat(64),bytes:20}]};

test('the 剧变 sync 说明.json needs its own id and keeps its projects',()=>{
 const info=parseShellInfo(JSON.stringify(JUBIAN));
 assert.equal(info.source,'jubian');assert.equal(info.jubianId,'12');assert.deepEqual(info.projects,[{id:9,name:'盛夏芬德拉-正式'}]);assert.equal(info.shellId,undefined);
 for(const bad of [{...JUBIAN,jubianId:undefined,shellId:'12'},{...JUBIAN,source:'剧变'},{...JUBIAN,projects:[{id:0,name:'x'}]},{...JUBIAN,projects:'x'}])
  assert.equal(parseShellInfo(JSON.stringify(bad)),null,JSON.stringify(bad).slice(0,60));
});

test('a 剧变 script is official, comes after the 剧壳 one of the same drama, and each page lists the other',()=>{
 const {dir,db}=store(),importRoot=tmp(),root=tmp();
 try{
  mkdirSync(join(root,'盛夏芬德拉'));writeFileSync(join(root,'盛夏芬德拉','README.md'),'# 盛夏芬德拉\n');writeFileSync(join(root,'盛夏芬德拉','第1集.md'),'转写的第一集');
  syncFolders({state:db,library:createFolderLibrary({root}),addVersion});
  mkdirSync(join(importRoot,'剧变-12'));writeFileSync(join(importRoot,'剧变-12','说明.json'),JSON.stringify(JUBIAN));
  writeFileSync(join(importRoot,'剧变-12','第001集.md'),'剧变第一集');writeFileSync(join(importRoot,'剧变-12','第002集.md'),'剧变第二集');
  syncFolders({state:db,library:createFolderLibrary({root:importRoot,shell:true}),addVersion,shell:true});
  const fromJubian=db.prepare("SELECT * FROM scripts WHERE script_key='jubian:12'").get();
  assert.equal(fromJubian.kind,'jubian');assert.equal(fromJubian.status,'final');assert.equal(fromJubian.episodes,2);
  assert.equal(db.prepare("SELECT made_by_bot FROM script_origin WHERE script_id=?").get(fromJubian.id).made_by_bot,'剧变');
  // Alone, the 剧变 script is the drama's official script and gathers its transcription.
  assert.deepEqual(listScripts(db,{}).rows.map(row=>row.kind),['jubian']);
  mkdirSync(join(importRoot,'剧壳-77'));writeFileSync(join(importRoot,'剧壳-77','说明.json'),JSON.stringify(SHELL));writeFileSync(join(importRoot,'剧壳-77','第001集.md'),'正版全文');
  syncFolders({state:db,library:createFolderLibrary({root:importRoot,shell:true}),addVersion,shell:true});
  const fromShell=db.prepare("SELECT id FROM scripts WHERE script_key='shell:shell-77'").get();
  assert.deepEqual(listScripts(db,{}).rows.map(row=>row.kind),['shell','jubian'],'both officials stay, 剧壳 first; the transcription is left out');
  const jubianPage=getScript(db,fromJubian.id),shellPage=getScript(db,fromShell.id);
  assert.deepEqual(jubianPage.related.map(item=>item.kind),['shell','transcribe']);
  assert.deepEqual(shellPage.related.map(item=>item.kind),['jubian','transcribe']);
  const transcription=listScripts(db,{all:true}).rows.find(row=>row.kind==='transcribe');
  assert.deepEqual(getScript(db,transcription.id).related.map(item=>item.id),[fromShell.id],'a transcription points at the 剧壳 official script');
  const page=scriptBody({base:'/console',script:jubianPage.script,versions:jubianPage.versions,version:1,episodes:[],related:jubianPage.related});
  assert.match(page,/正版/);assert.match(page,/剧变/);assert.match(page,/项目 <b>盛夏芬德拉-正式<\/b>/);assert.match(page,/转写版/);assert.doesNotMatch(page,/剧壳导入/);
  assert.ok(page.includes('/console/scripts/'+fromShell.id));
 }finally{db.close();for(const path of [dir,importRoot,root])rmSync(path,{recursive:true,force:true});}
});

test('an unchanged library is not read again on the next pass',()=>{
 const {dir,db}=store(),root=tmp();
 try{
  mkdirSync(join(root,'甲'));writeFileSync(join(root,'甲','README.md'),'# 甲\n');writeFileSync(join(root,'甲','第1集.md'),'一');
  // Numeric seconds keep the sub-millisecond part a Date would drop; the folder and its files all get the same fractional time.
  const fractional=1_900_000_000.1234567;
  for(const path of [join(root,'甲','README.md'),join(root,'甲','第1集.md'),join(root,'甲')])utimesSync(path,fractional,fractional);
  assert.equal(syncFolders({state:db,library:createFolderLibrary({root}),addVersion}).read,1);
  assert.equal(syncFolders({state:db,library:createFolderLibrary({root}),addVersion}).read,0,'a fractional file time does not count as a change');
 }finally{db.close();rmSync(dir,{recursive:true,force:true});rmSync(root,{recursive:true,force:true});}
});

test('the folder sync records where a transcription came from; a script with nothing known is 出处不明',()=>{
 const {dir,db}=store(),root=tmp();
 try{
  mkdirSync(join(root,'盛夏芬德拉'));writeFileSync(join(root,'盛夏芬德拉','README.md'),README);writeFileSync(join(root,'盛夏芬德拉','第1集.md'),'一');
  syncFolders({state:db,library:createFolderLibrary({root}),addVersion,now:5});
  const id=db.prepare("SELECT id FROM scripts WHERE script_key='folder:盛夏芬德拉'").get().id;
  const {origin}=originRecordOf(db,id);
  assert.deepEqual([origin.drama_work_id,origin.drama_platform,origin.made_by_bot,origin.state],['hongguo:7550544718799588376','hongguo','转写1','known']);
  assert.equal(db.prepare('SELECT kind FROM scripts WHERE id=?').get(id).kind,'transcribe');
  const bare=addVersion(db,{scriptKey:'x',meta:{title:'无名'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1});
  assert.equal(setOrigin(db,bare.id,{},6).state,'unknown');
 }finally{db.close();rmSync(dir,{recursive:true,force:true});rmSync(root,{recursive:true,force:true});}
});

test('each script takes the spend of its original drama, a 换梗 by the drama it came from, not its new title',()=>{
 const {dir,db}=store(),records=new DatabaseSync(':memory:');
 try{
  records.exec('CREATE TABLE drama_spend(drama_title TEXT PRIMARY KEY,online_title TEXT,spend_fen INTEGER,spend_through TEXT,fetched_at INTEGER)');
  records.prepare('INSERT INTO drama_spend VALUES(?,?,?,?,?)').run('《盛夏 芬德拉》','盛夏芬德拉',61234550,'2026-11-27',1000);
  records.prepare('INSERT INTO drama_spend VALUES(?,?,?,?,?)').run('新剧名',null,999,'2026-11-27',1000);
  const ep=[{order:1,content:'x'}],who={account:'u1',accountName:'甲',group:'一组',canEditAny:false,now:1};
  const base=handIn(db,{...who,body:{title:'盛夏芬德拉',kind:'transcribe',drama:{title:'盛夏芬德拉',workId:'hongguo:1'},episodes:ep}});
  const swap=handIn(db,{...who,body:{title:'新剧名',kind:'swap',drama:{title:'盛夏芬德拉',workId:'hongguo:1'},episodes:ep}});
  const bare=handIn(db,{...who,body:{title:'新剧名',kind:'original',episodes:ep}});
  assert.deepEqual(refreshDramaSpend(db,records,5),{matched:3,updated:3});
  const spend=id=>originRecordOf(db,id).origin.spend_fen;
  assert.equal(spend(base.id),61234550);assert.equal(spend(swap.id),61234550,'换梗 counts the drama it came from');
  assert.equal(spend(bare.id),999,'without a recorded drama the title is used');
  assert.deepEqual(refreshDramaSpend(db,records,6),{matched:3,updated:0},'the same fetch is not written twice');
 }finally{db.close();records.close();rmSync(dir,{recursive:true,force:true});}
});

test('an episode edited on the web is the next version, says which episode changed, and refuses a stale save',()=>{
 const {dir,db}=store();
 try{
  const first=addVersion(db,{scriptKey:'k',meta:{title:'灶上有名',status:'checking',kind:'transcribe'},episodes:[{order:1,title:'第1集',content:'一'},{order:2,title:'第2集',content:'二'}],submittedBy:'转写1',submittedAt:1,source:'folder'});
  assert.throws(()=>editEpisode(db,{id:first.id,order:2,content:'新的二',baseVersion:0,account:'u3',name:'丙',now:2}),{message:'version_changed',status:409},'a version the editor did not see is never overwritten');
  assert.throws(()=>editEpisode(db,{id:first.id,order:2,content:' \r\n ',baseVersion:1,account:'u3',name:'丙',now:2}),{status:400});
  assert.throws(()=>editEpisode(db,{id:first.id,order:9,content:'x',baseVersion:1,account:'u3',name:'丙',now:2}),{status:404});
  const saved=editEpisode(db,{id:first.id,order:2,content:'新的\r\n二',baseVersion:1,account:'u3',name:'丙',now:2});
  assert.deepEqual(saved,{version:2,created:true});
  assert.deepEqual(editEpisode(db,{id:first.id,order:2,content:'新的\n二',baseVersion:2,account:'u3',name:'丙',now:3}),{version:2,created:false},'the same text adds no version');
  const {script,versions}=getScript(db,first.id);
  assert.deepEqual(versions.map(version=>[version.number,version.source,version.account,version.changed]),[[2,'web','u3',[2]],[1,'folder',null,null]]);
  assert.equal(getEpisodes(db,first.id,null,0,20).episodes[1].content,'新的\n二','line breaks are stored as \\n');
  assert.equal(getEpisodes(db,first.id,1,0,20).episodes[1].content,'二','the text before stays in the older version');
  assert.deepEqual([script.title,script.kind,script.status],['灶上有名','transcribe','checking'],'an edit keeps the title, kind and status');
  assert.deepEqual(changedOrders([{order:1,title:'a',content:'x'},{order:2,title:'b',content:'y'}],[{order:2,title:'b',content:'z'},{order:3,title:'c',content:'w'}]),[1,2,3]);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test('定稿 on the web holds against the folder, keeps web edits, and 我的 and 改编中 filter the list',()=>{
 const {dir,db}=store(),root=tmp();
 try{
  mkdirSync(join(root,'灶上有名'));writeFileSync(join(root,'灶上有名','说明.json'),JSON.stringify({...good,title:'灶上有名',status:'transcribing'}));
  writeFileSync(join(root,'灶上有名','第001集.md'),'一');writeFileSync(join(root,'灶上有名','第002集.md'),'二');
  utimesSync(join(root,'灶上有名'),1000,1000);
  syncFolders({state:db,library:createFolderLibrary({root}),addVersion});
  const id=db.prepare("SELECT id FROM scripts WHERE script_key='folder:灶上有名'").get().id;
  editEpisode(db,{id,order:2,content:'人改过的二',baseVersion:1,account:'u3',name:'丙',now:2});
  assert.throws(()=>finalizeScript(db,{id,account:'u3',now:3,version:1}),{status:409},'定稿 is for the version the person saw');
  assert.deepEqual(finalizeScript(db,{id,account:'u3',now:3,version:2}),{changed:true});
  assert.deepEqual(finalizeScript(db,{id,account:'u3',now:4,version:2}),{changed:false});
  // The Bot adds an episode and rewrites episode 2; its description still says transcribing.
  writeFileSync(join(root,'灶上有名','第002集.md'),'Bot 又改的二');writeFileSync(join(root,'灶上有名','第003集.md'),'三');utimesSync(join(root,'灶上有名'),2000,2000);
  syncFolders({state:db,library:createFolderLibrary({root}),addVersion});
  const after=getEpisodes(db,id,null,0,20).episodes.map(episode=>episode.content);
  assert.deepEqual(after,['一','人改过的二','三'],'the folder brings new episodes and does not drop the web edit');
  assert.equal(db.prepare('SELECT status FROM scripts WHERE id=?').get(id).status,'final','a person\'s 定稿 is not lowered by the folder');
  assert.deepEqual(getScript(db,id).versions[0].changed,[3]);
  // Another sync of the same folder adds nothing.
  utimesSync(join(root,'灶上有名'),3000,3000);syncFolders({state:db,library:createFolderLibrary({root}),addVersion});
  assert.equal(getScript(db,id).versions.length,3);
  const swap=handIn(db,{body:{title:'人间烟火小厨娘',kind:'swap',status:'checking',parent:{scriptId:id,version:1},episodes:[{order:1,content:'换过梗的一'}]},account:'u4',accountName:'丁',group:'一组',canEditAny:false,now:5});
  const missing=addVersion(db,{scriptKey:'folder:无说明',meta:{title:'无说明',status:'missing'},episodes:[{order:1,title:'',content:'x'}],submittedAt:6,source:'folder'});
  assert.throws(()=>finalizeScript(db,{id:missing.id,account:'u3',now:7,version:1}),{status:409},'a folder without its description cannot be marked final');
  assert.equal(stateOf({status:'checking',kind:'swap'}),'adapting');assert.equal(stateOf({status:'final',kind:'swap'}),'final');
  const titles=options=>listScripts(db,options).rows.map(row=>row.title);
  assert.deepEqual(titles({status:'adapting'}),['人间烟火小厨娘']);
  assert.deepEqual(titles({status:'checking'}),[],'a draft made from another script is 改编中, not 待查');
  assert.deepEqual(titles({mine:'u3'}),['灶上有名'],'what I saved a version of is mine');
  assert.deepEqual(titles({mine:'u4'}),['人间烟火小厨娘'],'what I handed in is mine');
  assert.deepEqual(getScript(db,id).children.map(child=>[child.id,child.kind,child.version]),[[swap.id,'swap',1]],'the original lists the scripts made from it');
  // 定稿 is final (owner 11-29): Muse's later draft is refused, even an administrator's, until 定稿 is withdrawn.
  assert.throws(()=>handIn(db,{body:{title:'灶上有名',kind:'refine',status:'checking',scriptId:id,episodes:[{order:1,content:'精修的一'}]},account:'u1',accountName:'管理员甲',group:null,canEditAny:true,now:8}),{status:409,message:'final_locked'});
  unfinalizeScript(db,{id,account:'u1',now:8});
  handIn(db,{body:{title:'灶上有名',kind:'refine',status:'checking',scriptId:id,episodes:[{order:1,content:'精修的一'}]},account:'u1',accountName:'管理员甲',group:null,canEditAny:true,now:9});
  assert.deepEqual(Object.values(db.prepare('SELECT status,final_at FROM scripts WHERE id=?').get(id)),['checking',null]);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});rmSync(root,{recursive:true,force:true});}
});

test('a console change stays over every later folder copy, also when the folder is only read again',()=>{
 const {dir,db}=store(),root=tmp();
 try{
  const folder=join(root,'盛夏');mkdirSync(folder);writeFileSync(join(folder,'说明.json'),JSON.stringify({...good,status:'transcribing'}));
  writeFileSync(join(folder,'第001集.md'),'一');writeFileSync(join(folder,'第002集.md'),'二');utimesSync(folder,1000,1000);
  const sync=at=>{utimesSync(folder,at,at);syncFolders({state:db,library:createFolderLibrary({root}),addVersion});};
  sync(1000);
  const id=db.prepare("SELECT id FROM scripts WHERE script_key='folder:盛夏'").get().id;
  editEpisode(db,{id,order:2,content:'网页改的二',baseVersion:1,account:'u1',name:'管理员甲',now:2});
  writeFileSync(join(folder,'第003集.md'),'三');sync(2000);
  writeFileSync(join(folder,'第004集.md'),'四');sync(3000);
  const texts=()=>getEpisodes(db,id,null,0,20).episodes.map(episode=>episode.content);
  assert.deepEqual(texts(),['一','网页改的二','三','四'],'two folder changes later the edit is still there');
  writeFileSync(join(folder,'说明.json'),JSON.stringify({...good,status:'transcribing',chars:99}));sync(4000);
  sync(5000);
  assert.deepEqual(texts(),['一','网页改的二','三','四'],'reading the folder again changes nothing');
  assert.equal(getScript(db,id).versions[0].changed.includes(2),false,'no version takes episode 2 back');
 }finally{db.close();rmSync(dir,{recursive:true,force:true});rmSync(root,{recursive:true,force:true});}
});

test('a parent the server guessed is marked, and a version someone else hands in keeps who made the script',()=>{
 const {dir,db}=store();
 try{
  const original=addVersion(db,{scriptKey:'folder:原剧',meta:{title:'原剧',workId:'hongguo:9',kind:'transcribe'},episodes:[{order:1,title:'',content:'原'}],submittedAt:1,source:'folder'});
  const swap=handIn(db,{body:{title:'换梗版',kind:'swap',status:'checking',drama:{workId:'hongguo:9'},episodes:[{order:1,content:'换'}]},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:2});
  assert.equal(swap.parent.inferred,true);
  assert.deepEqual(getScript(db,swap.id).lineage.map(item=>[item.id,item.inferred]),[[original.id,true]]);
  assert.deepEqual(getScript(db,original.id).children.map(item=>[item.id,item.inferred]),[[swap.id,true]]);
  const one=getScript(db,swap.id);
  const page=scriptBody({base:'/console',script:one.script,versions:one.versions,version:1,episodes:[],lineage:one.lineage,children:one.children,origin:one.originRecord,facts:lineageReader(db)(swap.id),lineageOf:lineageReader(db)});
  assert.match(page,/<span>上一版<\/span><span><a href="\/console\/scripts\/\d+\?version=1">原剧 v1<\/a> <span class="tg c-gray">推测<\/span>/);
  handIn(db,{body:{title:'换梗版',kind:'swap',status:'checking',scriptId:swap.id,episodes:[{order:1,content:'管理员改的'}]},account:'u1',accountName:'管理员甲',group:null,canEditAny:true,now:3});
  assert.deepEqual([getScript(db,swap.id).originRecord.made_by_account,getScript(db,swap.id).originRecord.group_name],['u3','一组'],'the maker and group stay');
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test('spend matches a drama\'s 剧目 before another drama\'s 上线剧名',()=>{
 const {dir,db}=store(),records=new DatabaseSync(':memory:');
 try{
  records.exec('CREATE TABLE drama_spend(drama_title TEXT,online_title TEXT,spend_fen INTEGER,spend_through TEXT,fetched_at INTEGER)');
  records.prepare('INSERT INTO drama_spend VALUES(?,?,?,?,?)').run('风雪夜归人','归途',100,'2026-11-27',5);
  records.prepare('INSERT INTO drama_spend VALUES(?,?,?,?,?)').run('归途','另一个名字',900,'2026-11-27',5);
  const {id}=addVersion(db,{scriptKey:'x',meta:{title:'归途'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1});
  setOrigin(db,id,{drama_title:'归途'},1);
  refreshDramaSpend(db,records,6);
  assert.equal(originRecordOf(db,id).origin.spend_fen,900,'the drama named 归途, not the one only shown as 归途');
 }finally{db.close();records.close();rmSync(dir,{recursive:true,force:true});}
});

test('a drama is claimed once: its official script, transcriptions and what was made from them share the claim, and nobody else writes to them',()=>{
 const {db}=store(),eps=[{order:1,title:'一',content:'a'},{order:2,title:'二',content:'b'}];
 const {id}=addVersion(db,{scriptKey:'k1',meta:{title:'《盛夏》',status:'checking',kind:'transcribe'},episodes:eps,submittedBy:'u2',account:'u2',submittedAt:10,source:'folder'});
 const copy=addVersion(db,{scriptKey:'k2',meta:{title:'盛夏',status:'checking',kind:'transcribe'},episodes:eps,submittedAt:11,source:'folder'}).id;
 assert.equal(claimOfScript(db,id),null);
 assert.equal(claimKeyOf(db,id),claimKeyOf(db,copy),'two transcriptions of one drama are one claim');
 // Owner 12-03: a drama is held for a group; anyone of that group selecting it again changes nothing.
 assert.deepEqual(claimScript(db,{id,account:'u3',group:'g1',now:20}),{changed:true,claim:{account:'u3',at:20,group:'g1',bot:null}});
 assert.deepEqual(claimScript(db,{id:copy,account:'u3',group:'g1',now:21}),{changed:false,claim:{account:'u3',at:20,group:'g1',bot:null}},'selecting any script of the drama again changes nothing');
 assert.deepEqual(claimScript(db,{id:copy,account:'u6',group:'g1',now:21}).changed,false,'nor does someone else of the same group');
 assert.throws(()=>claimScript(db,{id:copy,account:'u2',group:'g2',now:22}),error=>error.message==='held_by_other_group'&&error.status===409&&error.claim.account==='u3'&&error.claim.group==='g1');
 // A 换梗 made from it belongs to the same drama, so it is the claimant's as well.
 const swap=handIn(db,{body:{title:'人间烟火',kind:'swap',status:'checking',parent:{scriptId:id,version:1},episodes:[{order:1,content:'换梗'}]},account:'u3',accountName:'丙',now:22});
 assert.equal(claimKeyOf(db,swap.id),claimKeyOf(db,id));assert.equal(claimOfScript(db,swap.id).account,'u3');
 assert.throws(()=>handIn(db,{body:{title:'别人的换梗',kind:'swap',parent:{scriptId:copy,version:1},episodes:[{order:1,content:'x'}]},account:'u2',accountName:'乙',now:22}),{status:409,message:'claimed_by_other'},'nobody else starts on a claimed drama');
 assert.throws(()=>handIn(db,{body:{title:'盛夏',kind:'transcribe',episodes:[{order:1,content:'x'}]},account:'u2',accountName:'乙',now:22}),{status:409,message:'claimed_by_other'},'not even a fresh transcription under its title');
 // Writes: the maker is no exception (owner 11-29); a lead, administrator or the owner (force) still writes.
 assert.throws(()=>editEpisode(db,{id,order:1,content:'改过',baseVersion:1,account:'u2',name:'乙',now:23}),{message:'claimed_by_other',status:409},'its maker is refused');
 assert.equal(editEpisode(db,{id,order:1,content:'改过',baseVersion:1,account:'u3',name:'丙',now:23}).version,2,'the claimant edits');
 assert.equal(editEpisode(db,{id,order:1,content:'管理员改',baseVersion:2,account:'u2',name:'乙',now:24,force:true}).version,3,'a lead or administrator may still write');
 assert.equal(handIn(db,{body:{title:'人间烟火',kind:'swap',status:'checking',scriptId:swap.id,episodes:[{order:1,content:'第二版'}]},account:'u3',accountName:'丙',now:24}).version,2,'the claimant hands in its versions');
 assert.throws(()=>finalizeScript(db,{id,account:'u2',now:25,version:3}),{message:'claimed_by_other'});
 assert.deepEqual(finalizeScript(db,{id,account:'u3',now:25,version:3}),{changed:true});
 // 定稿 locks it for everyone, the claimant and administrators included, until it is withdrawn.
 assert.throws(()=>editEpisode(db,{id,order:2,content:'定稿后改',baseVersion:3,account:'u3',name:'丙',now:26}),{status:409,message:'final_locked'});
 assert.throws(()=>editEpisode(db,{id,order:2,content:'定稿后改',baseVersion:3,account:'u2',name:'乙',now:26,force:true}),{message:'final_locked'});
 assert.throws(()=>handIn(db,{body:{title:'《盛夏》',kind:'transcribe',scriptId:id,episodes:[{order:1,content:'x'}]},account:'u3',accountName:'丙',now:26,canEditAny:true}),{status:409,message:'final_locked'});
 assert.deepEqual(unfinalizeScript(db,{id,account:'u2',now:27}),{changed:true});
 assert.equal(editEpisode(db,{id,order:2,content:'撤回后改',baseVersion:3,account:'u3',name:'丙',now:28}).version,4,'withdrawn, it is worked on again');
 // Handing it on and taking it away, for the whole drama.
 assert.deepEqual(assignClaim(db,{id:copy,to:'u4',group:'g2',now:29}),{changed:true,claim:{account:'u4',at:29,group:'g2',bot:null}});
 assert.equal(claimOfScript(db,swap.id).account,'u4');
 assert.throws(()=>releaseClaim(db,{id,account:'u2',now:31}),{message:'claimed_by_other'});
 assert.deepEqual(releaseClaim(db,{id,account:'u2',now:31,force:true}).claim,{account:'u4',at:29,group:'g2',bot:null},'a lead takes it back');
 assert.equal(claimOfScript(db,swap.id),null);
 assert.deepEqual(releaseClaim(db,{id,account:'u2',now:31}),{changed:false,claim:null});
 // 我们组的: every script of the dramas held for my groups, transcriptions included.
 claimScript(db,{id,account:'u5',group:'g3',now:30});
 assert.deepEqual(listScripts(db,{groups:new Set(['g3','g9'])}).rows.map(row=>row.id).sort(),[id,copy,swap.id].sort());
 assert.deepEqual(listScripts(db,{groups:new Set(['g1'])}).rows,[],'a group that holds nothing gets nothing');
 assert.ok(listScripts(db,{all:true}).rows.every(row=>row.claim?.account==='u5'&&row.claim.group==='g3'),'the list says who is on each script, for which group');
 assert.deepEqual(listScripts(db,{only:swap.id}).rows.map(row=>row.id),[swap.id],'one row as the list shows it');
});

test('claims an earlier build kept on each row move to their drama once, and a row whose claim is dropped is named',()=>{
 const {db}=store();
 // The earlier build's columns on the current tables, as an upgraded database has them.
 db.exec('ALTER TABLE scripts ADD COLUMN claim_account TEXT;ALTER TABLE scripts ADD COLUMN claim_at INTEGER');
 const add=db.prepare('INSERT INTO scripts(script_key,title,status,created_at,updated_at,drama_key,parent_id,claim_account,claim_at) VALUES(?,?,?,?,?,?,?,?,?)');
 add.run('folder:a','盛夏','checking',1,1,'盛夏',null,'u2',5);
 const root=Number(db.prepare("SELECT id FROM scripts WHERE script_key='folder:a'").get().id);
 add.run('folder:a2','盛夏 第二版','checking',2,2,'盛夏',root,'u3',6);
 const warns=[],warn=console.warn;console.warn=message=>warns.push(String(message));
 try{scriptsSchema(db);}finally{console.warn=warn;}
 assert.deepEqual(db.prepare('SELECT drama,account,claimed_at FROM script_claims').all().map(row=>({...row})),[ {drama:'drama:盛夏',account:'u2',claimed_at:5} ],'the drama keeps the first row\'s claim');
 assert.deepEqual(db.prepare('SELECT claim_account FROM scripts').all().map(row=>row.claim_account),[null,null]);
 assert.equal(warns.length,1,'the dropped claim is named once');
 assert.match(warns[0],/"code":"claim_merge_dropped"/);
 assert.match(warns[0],/"kept":"u2"/);
 assert.match(warns[0],/"dropped":"u3"/);
});

test('a drama nobody holds is archived after 30 days, counted again from a release or a restore, and stays searchable',()=>{
 const {db}=store(),day=86_400_000,eps=[{order:1,title:'一',content:'a'}];
 const {id}=addVersion(db,{scriptKey:'k1',meta:{title:'冷门剧',status:'checking',kind:'transcribe'},episodes:eps,submittedAt:0,source:'folder'});
 const hot=addVersion(db,{scriptKey:'k2',meta:{title:'热门剧',status:'checking',kind:'transcribe'},episodes:eps,submittedAt:0,source:'folder'}).id;
 claimScript(db,{id:hot,account:'u3',group:'g1',now:day});
 assert.equal(archiveStale(db,{now:29*day}),0,'not yet');
 assert.equal(archiveStale(db,{now:30*day}),1,'30 days after it entered the library');
 assert.deepEqual(archiveOfScript(db,id),{at:30*day,by:'system'});assert.equal(archiveOfScript(db,hot),null,'a held drama is never archived');
 assert.deepEqual(listScripts(db,{}).rows.map(row=>row.id),[hot],'archived leaves the list');
 assert.deepEqual(listScripts(db,{q:'冷门'}).rows.map(row=>[row.id,row.archived]),[[id,true]],'a search still finds it, marked');
 assert.deepEqual(listScripts(db,{archived:'only'}).rows.map(row=>row.id),[id]);
 assert.throws(()=>claimScript(db,{id,account:'u4',group:'g2',now:31*day}),{status:409,message:'archived'},'restored first');
 assert.deepEqual(restoreDrama(db,{id,now:40*day}),{changed:true});
 assert.equal(archiveStale(db,{now:69*day}),0,'a restore starts its 30 days again');
 assert.equal(archiveStale(db,{now:70*day}),1);
 restoreDrama(db,{id,now:70*day});
 // A release starts the 30 days again too; a held drama cannot be archived by hand.
 releaseClaim(db,{id:hot,account:'u3',now:50*day});
 assert.equal(archiveStale(db,{now:79*day}),0);assert.equal(archiveStale(db,{now:80*day}),1,'30 days after it was given up');
 claimScript(db,{id,account:'u4',group:'g2',now:81*day});
 assert.throws(()=>archiveDrama(db,{id,actor:'u2',now:81*day}),{status:409,message:'claimed'});
 releaseClaim(db,{id,account:'u4',now:82*day});
 assert.deepEqual(archiveDrama(db,{id,actor:'u2',now:82*day}),{changed:true},'a lead archives a free drama by hand');
 assert.deepEqual(archiveOfScript(db,id),{at:82*day,by:'u2'});
});

test('a Muse hand-in keeps its Bot per version; the list pages by number and names who saved each row',()=>{
 const {dir,db}=store();
 try{
  for(let n=0;n<55;n++)addVersion(db,{scriptKey:'k'+n,meta:{title:'剧'+n,kind:'transcribe'},episodes:[{order:1,title:'第1集',content:'字'+n}],submittedBy:'转写1',submittedAt:1000+n,source:'folder'});
  addVersion(db,{scriptKey:'k0',meta:{title:'剧0'},episodes:[{order:1,title:'第1集',content:'改过'}],submittedBy:'杨礼楷',account:'u1',bot:'改编1',submittedAt:9000,source:'muse',sourceRef:'改编1'});
  assert.equal(db.prepare("SELECT bot FROM script_versions s JOIN scripts t ON t.id=s.script_id WHERE t.script_key='k0' AND s.number=2").get().bot,'改编1');
  const first=listScripts(db,{all:true});
  assert.equal(first.total,55);assert.equal(first.offset,0);assert.equal(first.rows.length,50);
  const top=first.rows[0];
  assert.equal(top.title,'剧0');assert.equal(top.submitted_account,'u1');assert.equal(top.submitted_bot,'改编1');
  const second=listScripts(db,{all:true,cursor:'50'});
  assert.equal(second.rows.length,5);assert.equal(second.next,null);assert.equal(second.offset,50);
  const html=scriptsBody({base:'/console',rows:first.rows,stats:{final:0,episodes:0,chars:0,medianCpm:null,lowDensity:0},page:{number:1,pages:2},nameOf:id=>({u1:'杨礼楷'})[id]??id});
  assert.match(html,/杨礼楷 · 改编1/);
  assert.match(html,/第 1 \/ 2 页/);
  assert.match(html,/href="\/console\/scripts\?[^"]*page=2#list">下一页/);
  assert.doesNotMatch(html,/>更多</);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test('an uploaded script is cut at 「第N集」 lines, Arabic or Chinese numerals, and says what it left out',()=>{
 const cut=splitEpisodes('剧名\r\n简介\r\n第1集 开端\r\n他回来了。\r\n\r\n  第十二集\r\n尾声\r\n第一百零三集 番外\r\n番外篇\r\n第 ２ 集\r\n全角');
 assert.deepEqual(cut.episodes.map(episode=>[episode.order,episode.title,episode.content]),[[1,'第1集 开端','他回来了。'],[12,'第十二集','尾声'],[103,'第一百零三集 番外','番外篇'],[2,'第 ２ 集','全角']]);
 assert.equal(cut.before,4,'剧名 and 简介 are not an episode');
 assert.deepEqual(['两','二十','九千九百九十九','十一'].map(number=>splitEpisodes(`第${number}集\nx`).episodes[0].order),[2,20,9999,11]);
 assert.throws(()=>splitEpisodes('只有一段话'),{status:400,message:'no_episodes'});
 assert.throws(()=>splitEpisodes('第1集\na\n第一集\nb'),error=>error.message==='duplicate_episode'&&error.order===1);
 assert.throws(()=>splitEpisodes('第1集\n\n第2集\nb'),error=>error.message==='empty_episode'&&error.order===1);
});

test('来源大类: a made script is our own writing, a first version by its 来源',()=>{
 const of=(source,method=null)=>sourceClassOf({source:source?{value:source}:null,method:method?{value:method}:null});
 assert.deepEqual([of('original'),of('shell'),of('purchase'),of('other'),of('douyin_video'),of('jubian'),of(null),of(null,'换梗')],['own','shell','purchase','other','other','other','other','own']);
});

test('储备栏: a transcription or 剧壳 import stays off the library until someone edits it; nothing is moved or deleted',()=>{
 const {dir,db}=store();
 try{
  originsSchema(db);
  const add=(key,title,kind,source,at,content='正文')=>addVersion(db,{scriptKey:key,meta:{title,kind,platform:'hongguo',workId:'hongguo:'+title},episodes:[{order:1,title:'',content}],submittedAt:at,source}).id;
  const raw=add('folder:没改过','没改过','transcribe','folder',1);
  add('folder:没改过','没改过','transcribe','folder',2,'转写又跑了一遍');
  const edited=add('folder:改过','改过','transcribe','folder',3);
  add('folder:改过','改过','transcribe','web',4,'网页改过');
  const handedIn=add('muse:刚转写','刚转写','transcribe','muse',5);
  const shell=add('shell:1','剧壳的','shell','shell',6);
  const swap=add('muse:换梗','换梗的','swap','muse',7);
  const shown=shelf=>listScripts(db,{shelf}).rows.map(row=>row.id).sort((a,b)=>a-b);
  assert.deepEqual(shown('library'),[edited,swap]);
  assert.deepEqual(shown('reserve'),[raw,handedIn,shell],'a newer transcription run, or the first hand-in, is not an edit');
  assert.deepEqual(listScripts(db,{}).rows.map(row=>[row.id,row.reserve]).sort(([a],[b])=>a-b),[[raw,true],[edited,false],[handedIn,true],[shell,true],[swap,false]],'a list without a shelf has both and says which');
  assert.equal(scriptStats(db,{shelf:'library'}).episodes,2);assert.equal(scriptStats(db).episodes,5);
  assert.deepEqual(reserveScripts(db).map(row=>[row.id,row.workId,row.dramaTitle]),[[shell,'hongguo:剧壳的','剧壳的'],[handedIn,'hongguo:刚转写','刚转写'],[raw,'hongguo:没改过','没改过']]);
  assert.deepEqual(planReserve(db),{total:5,library:2,reserve:3,transcribe:2,shell:1,claimed:0,final:3});
  // The first web edit brings it into the library.
  add('shell:1','剧壳的','shell','web',8,'人改了一版');
  assert.deepEqual(shown('library'),[edited,shell,swap]);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test('a 储备栏 script an import marked 定稿 takes its first edit and goes back to 待查; a re-import does not make it 定稿 again',()=>{
 const {dir,db}=store();
 try{
  originsSchema(db);
  let mtime=1,text='正版';
  const library={list:()=>[{folder:'f1',mtime,info:{shellId:'9',title:'导入的'}}],orders:()=>[1],episodes:()=>[{order:1,title:'',content:text}]};
  const sync=()=>syncFolders({state:db,library,addVersion,shell:true});
  sync();
  const id=db.prepare("SELECT id FROM scripts WHERE script_key='shell:9'").get().id;
  const row=()=>({...db.prepare('SELECT status,final_at,final_version,current_version FROM scripts WHERE id=?').get(id)});
  assert.equal(row().status,'final');
  const save=(content,baseVersion)=>editEpisode(db,{id,order:1,content,baseVersion,account:'u1',name:'甲',now:2,force:true});
  assert.equal(save('人改过',1).created,true);
  assert.deepEqual(row(),{status:'checking',final_at:null,final_version:null,current_version:2});
  mtime=2_000;text='重新导入';sync();
  assert.equal(row().status,'checking');
  // Out of 储备栏, 定稿 locks it like any script.
  finalizeScript(db,{id,account:'u1',now:3,version:row().current_version,force:true});
  assert.throws(()=>save('再改',row().current_version),{message:'final_locked'});
  const other=addVersion(db,{scriptKey:'shell:10',meta:{title:'另一部',kind:'shell',status:'final'},episodes:[{order:1,title:'',content:'正版'}],submittedAt:1,source:'shell'}).id;
  const hand=content=>handIn(db,{body:{title:'另一部',scriptId:other,episodes:[{order:1,content}]},account:'u1',accountName:'甲',canEditAny:true,now:4});
  assert.equal(hand('Muse 改过').created,true);
  assert.equal(db.prepare('SELECT status FROM scripts WHERE id=?').get(other).status,'checking');
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test('an edited transcription shows in the library although the drama\'s unedited 剧壳 script stays in 储备栏',()=>{
 const {dir,db}=store();
 try{
  originsSchema(db);
  const add=(key,kind,source,at,content)=>addVersion(db,{scriptKey:key,meta:{title:'同一部',kind,dramaKey:dramaKey('同一部')},episodes:[{order:1,title:'',content}],submittedAt:at,source}).id;
  add('shell:2','shell','shell',1,'正版');
  const transcription=add('folder:同一部','transcribe','folder',2,'转写');
  add('folder:同一部','transcribe','web',3,'改过的转写');
  assert.deepEqual(listScripts(db,{shelf:'library'}).rows.map(row=>row.id),[transcription]);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test('a task row\'s 改剧本 is the newest adapted or refined draft of its own drama, and nothing for a drama with none',()=>{
 const {dir,db}=store();
 try{
  const ep=[{order:1,title:'',content:'一'}],madeFrom=(id,parent)=>{db.prepare('UPDATE scripts SET parent_id=? WHERE id=?').run(parent,id);return id;};
  const original=addVersion(db,{scriptKey:'folder:盛夏',meta:{title:'盛夏',status:'checking',kind:'transcribe'},episodes:ep,submittedAt:1,source:'folder'}).id;
  const other=addVersion(db,{scriptKey:'folder:别的剧',meta:{title:'别的剧',status:'checking',kind:'transcribe'},episodes:ep,submittedAt:1,source:'folder'}).id;
  assert.equal(latestDraftReader(db)(original),null,'no draft yet');
  const adapt=addVersion(db,{scriptKey:'web:盛夏-改编',meta:{title:'盛夏·改编',status:'checking',kind:'adapt'},episodes:ep,submittedAt:2,source:'web'}).id;
  madeFrom(adapt,original);
  assert.deepEqual(latestDraftReader(db)(original),{id:adapt,title:'盛夏·改编',kind:'adapt'});
  const refine=addVersion(db,{scriptKey:'web:盛夏-精修',meta:{title:'盛夏·精修',status:'checking',kind:'refine'},episodes:ep,submittedAt:3,source:'web'}).id;
  madeFrom(refine,adapt);
  const draftOf=latestDraftReader(db);
  assert.deepEqual(draftOf(original),{id:refine,title:'盛夏·精修',kind:'refine'},'the newest one');
  assert.deepEqual(draftOf(adapt),draftOf(original),'the same for any script of the drama');
  assert.equal(draftOf(other),null,'another drama has its own');
  assert.equal(draftOf(null),null);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
