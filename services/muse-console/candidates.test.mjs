import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {scriptsSchema,handIn,setOrigin} from './scripts.mjs';
import {originsSchema,setTags} from './script-origins.mjs';
import {createTask,deleteTask,tasksSchema} from './tasks.mjs';
import {examsSchema,addExam,openExam} from './exams.mjs';
import {openState} from './state.mjs';
import {candidatesSchema,buildCandidates,saveCandidates,candidatesOf,takeCandidate,libraryRows,spendMap,candidatesDue,collectCandidates,dayOf,KEEP_DAYS,producingIndex,madeOf} from './candidates.mjs';

const PER_LINE=30;

const ep=[{order:1,title:'第1集',content:'正文'}];
const now=Date.UTC(2026,10,30,1,0);
function fresh(){const db=new DatabaseSync(':memory:');scriptsSchema(db);originsSchema(db);tasksSchema(db);candidatesSchema(db);return db;}
const hit=(id,title,over={})=>({work:{id,sourceId:id,title,sourceUrl:'https://hongguo.test/'+id,tags:['都市'],episodeCount:80,board:'热播榜',observedAt:'2026-11-30T00:00:00Z'},
 evaluation:{qualified:false,unmet:['收藏不够'],collection:{value:100000},completion:'completed',sink:{score:3,directions:['熟龄']},ip:{level:'none'},
  douyin:{state:'pass',topicName:title,viewCount:60_000_000,checkedAt:'2026-11-30T00:00:00Z'},...over},job:null,script:null});
const book=(id,title,readers,board='都市新书榜')=>({position:1,work:{id,title,sourceUrl:'https://fanqie.test/'+id,category:'都市',tags:[],wordCount:30000,serialStatus:'已完结',metrics:[{key:'currentReaders',value:readers}],board}});

test('the rows kept per line and per 剧种 follow perLine, which has no default',()=>{
 const marked=(n,favorites)=>({work:{id:'w'+n,title:'剧'+n,platform:'hongguo',favorites,tags:[]},evaluation:{marks:{genre:'真人'}}});
 const args={hits:Array.from({length:60},(_,i)=>marked(i,100-i)),books:[],library:[],spend:new Map(),douyin:new Map(),now:Date.UTC(2026,11,4,4)};
 assert.equal(buildCandidates({...args,perLine:50}).rows.filter(row=>row.line==='A').length,50);
 assert.equal(buildCandidates({...args,perLine:30}).rows.filter(row=>row.line==='A').length,30);
 assert.throws(()=>buildCandidates(args),/perLine must be a positive whole number/);
});

test('A puts qualified dramas first and sends confirmed Fanqie IP to the end; B keeps each book once by readers; C lists bases with spend or heat',()=>{
 const db=fresh();
 const shell=handIn(db,{body:{title:'盛夏芬德拉',kind:'transcribe',drama:{title:'盛夏芬德拉',platform:'hongguo',workId:'hongguo:1'},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:1});
 const quiet=handIn(db,{body:{title:'无人问',kind:'transcribe',drama:{title:'无人问',platform:'hongguo'},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:1});
 setOrigin(db,shell.id,{spend_fen:2_000_000},2);
 setTags(db,{id:shell.id,kind:'genre',values:['都市'],actor:'u3',now:2});
 const library=libraryRows(db,{heat:new Map([['hongguo:1',3]])});
 const {rows,gaps}=buildCandidates({perLine:PER_LINE,now,library,previous:new Map(),douyin:null,
  spend:new Map([['盛夏芬德拉',{fen:5_000_000,through:'2026-11-29'}]]),
  hits:[hit('hongguo:9','番茄改的',{qualified:true,ip:{level:'confirmed'}}),hit('hongguo:1','盛夏芬德拉'),hit('hongguo:2','新剧',{qualified:true,unmet:[]})],
  books:[book('fq:1','书一',500),book('fq:2','书二',900),book('fq:1','书一',500,'都市阅读榜')]});
 assert.deepEqual(gaps,['douyin']);
 const a=rows.filter(row=>row.line==='A');
 assert.deepEqual(a.map(row=>row.title),['新剧','盛夏芬德拉','番茄改的']);
 assert.equal(a[1].data.base.id,shell.id,'the library already has this drama');
 assert.deepEqual(a[1].data.spend,{fen:5_000_000,through:'2026-11-29'});
 assert.equal(a[0].data.base,null);
 const b=rows.filter(row=>row.line==='B');
 assert.deepEqual(b.map(row=>row.title),['书二','书一']);
 assert.deepEqual(b[1].data.boards,['都市新书榜','都市阅读榜']);
 const c=rows.filter(row=>row.line==='C');
 assert.deepEqual(c.map(row=>row.data.scriptId),[shell.id],'a base with neither spend nor heat waits');
 assert.ok(!c.some(row=>row.data.scriptId===quiet.id));
 assert.equal(c[0].data.heat,3);
 assert.deepEqual(c[0].data.genre,['都市']);
});

test('a base reworked in the last 30 days leaves the C line',()=>{
 const db=fresh();
 const base=handIn(db,{body:{title:'甲',kind:'transcribe',drama:{title:'甲'},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:1});
 setOrigin(db,base.id,{spend_fen:100},1);
 handIn(db,{body:{title:'甲换梗',kind:'swap',parent:{scriptId:base.id,version:1},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:now-5*86_400_000});
 const c=libraryRows=>buildCandidates({perLine:PER_LINE,now,library:libraryRows,hits:[],books:[],spend:null,douyin:null}).rows.filter(row=>row.line==='C');
 assert.deepEqual(c(libraryRows(db)),[]);
 assert.equal(c(libraryRows(db).map(row=>({...row,lastChildAt:now-31*86_400_000}))).length,1);
});

test('Douyin daily growth is two readings apart when the station read again, or the curve once it exists',()=>{
 const old={views:50_000_000,checkedAt:'2026-11-29T00:00:00Z'};
 const previous=new Map([['A:w',{data:{douyin:{...old,hashtagId:'101'}}}],['B:b',{data:{readers:400}}]]);
 const build=(check,curve=null,hashtagId='101')=>buildCandidates({perLine:PER_LINE,now,library:[],previous,spend:null,douyin:curve,books:[book('b','书',500)],hits:[hit('w','剧',{douyin:{state:'pass',hashtagId,topicName:'剧',viewCount:62_000_000,checkedAt:check}})]}).rows;
 assert.equal(build('2026-11-30T00:00:00Z')[0].data.douyin.delta,12_000_000);
 assert.equal(build('2026-11-29T00:00:00Z')[0].data.douyin.delta,null,'the same reading twice says nothing about a day');
 assert.equal(build('2026-11-30T00:00:00Z',null,'901')[0].data.douyin.delta,null,'different topics do not share growth');
 assert.equal(build('2026-11-30T00:00:00Z',new Map())[0].data.douyin.delta,null,'a daily gap stays empty');
 assert.deepEqual(build('x',new Map([['w',{hashtagId:'101',views:70_000_000,delta:3_000_000,date:'2026-11-30'}]]))[0].data.douyin,{state:'pass',hashtagId:'101',topic:'剧',views:70_000_000,delta:3_000_000,checkedAt:'x',curve:true,rising:false});
 assert.equal(build('x',new Map([['w',{hashtagId:'901',views:70_000_000,delta:3_000_000,date:'2026-11-30'}]]))[0].data.douyin.topic,null);
 previous.set('A:w',{data:{douyin:old}});
 assert.equal(build('2026-11-30T00:00:00Z')[0].data.douyin.delta,null,'older lists without a topic id have no comparable reading');
 assert.equal(build('x').find(row=>row.line==='B').data.readersDelta,100);
});

test('a day is stored once, keeps who started what, and old days go',()=>{
 const db=fresh();
 const rows=[{line:'A',key:'A:1',title:'一',data:{workId:'1'}},{line:'A',key:'A:2',title:'二',data:{workId:'2'}},{line:'C',key:'C:5',title:'五',data:{scriptId:5}}];
 saveCandidates(db,{day:'2026-11-30',rows,gaps:['spend'],now});
 const {id:task}=createTask(db,{actor:'u2',fields:{title:'二'},now});
 assert.deepEqual(takeCandidate(db,{day:'2026-11-30',key:'A:2',actor:'u2',task,now}),{title:'二',line:'A',data:{workId:'2'}});
 assert.throws(()=>takeCandidate(db,{day:'2026-11-30',key:'A:2',actor:'u3',task:8,now}),/taken/);
 assert.throws(()=>takeCandidate(db,{day:'2026-11-30',key:'A:9',actor:'u3',task:8,now}),/not_found/);
 saveCandidates(db,{day:'2026-11-30',rows:[rows[1],rows[0]],gaps:[],now:now+1});
 const list=candidatesOf(db);
 assert.equal(list.day,'2026-11-30');
 assert.deepEqual(list.gaps,[]);
 assert.deepEqual(list.lines.A.map(row=>[row.position,row.title,row.taken?.task??null]),[[1,'一',null],[2,'二',task]],'a rebuild keeps the start, and a started row goes after the fresh ones');
 assert.deepEqual(list.lines.C,[]);
 assert.deepEqual(Object.keys(candidatesOf(db,{line:'A'}).lines),['A']);
 saveCandidates(db,{day:dayOf(now+(KEEP_DAYS+1)*86_400_000),rows:[],gaps:[],now:now+(KEEP_DAYS+1)*86_400_000});
 assert.deepEqual(candidatesOf(db).days,[dayOf(now+(KEEP_DAYS+1)*86_400_000)]);
 assert.equal(candidatesOf(db,{day:'2026-11-30'}).day,null);
});

test('the list is due from 08:30 Beijing once a day',()=>{
 const db=fresh();
 assert.equal(candidatesDue(db,Date.UTC(2026,10,30,0,29)),false);
 assert.equal(candidatesDue(db,Date.UTC(2026,10,30,0,30)),true);
 saveCandidates(db,{day:'2026-11-30',rows:[],gaps:[],now});
 assert.equal(candidatesDue(db,Date.UTC(2026,10,30,5,0)),false);
 assert.equal(candidatesDue(db,Date.UTC(2026,11,1,0,31)),true);
});

test('spend comes from the export copy of drama_spend by 剧目, then by 上线剧名',()=>{
 const records=new DatabaseSync(':memory:');
 assert.equal(spendMap(records),null);
 records.exec('CREATE TABLE drama_spend(drama_title TEXT,online_title TEXT,spend_fen INTEGER,spend_through TEXT,fetched_at INTEGER)');
 records.prepare('INSERT INTO drama_spend VALUES(?,?,?,?,?)').run('甲 剧','乙',100,'2026-11-29',1);
 records.prepare('INSERT INTO drama_spend VALUES(?,?,?,?,?)').run('乙','丙',200,'2026-11-29',1);
 const map=spendMap(records);
 assert.deepEqual(map.get('甲剧'),{fen:100,through:'2026-11-29'});
 assert.equal(map.get('乙').fen,200,'a 剧目 wins over another drama\'s 上线剧名');
 assert.equal(map.get('丙').fen,200);
});

test('collecting reads the station as the console itself, writes the gaps, and needs the socket',async()=>{
 const db=fresh(),records=()=>new DatabaseSync(':memory:');
 const asked=[];
 const data={socket:true,
  hits:async(viewer,query)=>{asked.push(['hits',viewer.account,query.page]);return {items:[hit('w','剧')],total:1};},
  boards:async(viewer,{platform,board})=>{asked.push(['boards',platform,board??null]);if(platform==='fanqie'&&!board)return {boards:['都市新书榜'],view:null};return platform==='fanqie'?{view:{items:[book('b','书',5)]}}:{view:{items:[{position:4,work:{id:'w',title:'剧'}}]}};}};
 const result=await collectCandidates({perLine:PER_LINE,state:db,records,data,now});
 assert.deepEqual(result,{day:'2026-11-30',rows:2,gaps:['spend','douyin']});
 assert.deepEqual(asked,[['hits','console-candidates',1],['boards','fanqie',null],['boards','fanqie','都市新书榜'],['boards','hongguo',null]]);
 const offline=await collectCandidates({perLine:PER_LINE,state:db,records,data:{socket:false},now:now+1});
 assert.deepEqual(offline.gaps,['station','hits','books','spend','douyin']);
 const failing=await collectCandidates({perLine:PER_LINE,state:db,records,data:{socket:true,hits:async()=>{throw Object.assign(Error('x'),{code:'timeout'});},boards:async()=>{throw Error('down');}},now:now+2});
 assert.deepEqual(failing.gaps,['hits','books','spend','douyin']);
});

test('the station\'s daily Douyin reading gives 抖音日增 and 在涨; a station without one leaves the gap',async()=>{
 const db=fresh(),records=()=>new DatabaseSync(':memory:');
 const base={socket:true,hits:async()=>({items:[hit('w','剧')],total:1}),boards:async(viewer,{platform,board})=>platform==='fanqie'&&!board?{boards:[],view:null}:{view:{items:[]}}};
 const withDaily={...base,douyinLatest:async viewer=>{assert.equal(viewer.account,'console-candidates');return {status:{},items:[{workId:'w',day:'2026-11-30',viewCount:90_000_000,gain:4_000_000,rising:true}]};}};
 const result=await collectCandidates({perLine:PER_LINE,state:db,records,data:withDaily,now});
 assert.ok(!result.gaps.includes('douyin'));
 const row=candidatesOf(db).lines.A[0];
 assert.deepEqual([row.douyin.views,row.douyin.delta,row.douyin.rising,row.douyin.curve],[90_000_000,4_000_000,true,true]);
 const unread=await collectCandidates({perLine:PER_LINE,state:db,records,data:{...base,douyinLatest:async()=>null},now:now+1});
 assert.ok(unread.gaps.includes('douyin'),'503 from the station is still a gap');
});

test('each A 线 drama carries its Douyin clip numbers and 「观众在说」 from the station; nothing while the station does not collect clips',async()=>{
 const db=fresh(),records=()=>new DatabaseSync(':memory:'),asked=[];
 const base={socket:true,hits:async()=>({items:[hit('w','剧'),hit('v','剧二')],total:2}),boards:async(viewer,{platform,board})=>platform==='fanqie'&&!board?{boards:[],view:null}:{view:{items:[]}}};
 const clip=likes=>({clipId:'c'+likes,title:'t',latest:{likes}});
 const data={...base,douyinClips:async(viewer,query)=>{asked.push([viewer.account,query.id,query.comments]);return query.id==='w'?{clips:[clip(1000),clip(250),{clipId:'x',title:'t',latest:null}],comments:[{text:'a'},{text:'b'}],audience:{text:'爽点在打脸。',stale:true}}:{clips:[],comments:[],audience:null};}};
 await collectCandidates({perLine:PER_LINE,state:db,records,data,now});
 const rows=candidatesOf(db).lines.A;
 assert.deepEqual(rows.find(row=>row.workId==='w').clips,{count:3,likes:1250,comments:2,audience:{text:'爽点在打脸。',stale:true}});
 assert.equal(rows.find(row=>row.workId==='v').clips,undefined,'a drama without clips gets no line');
 assert.deepEqual(asked.map(item=>item[0]),['console-candidates','console-candidates']);
 await collectCandidates({perLine:PER_LINE,state:db,records,data:{...base,douyinClips:async()=>null},now:now+86_400_000});
 assert.ok(candidatesOf(db).lines.A.every(row=>row.clips===undefined));
});

test('a failed clip read leaves a gap and preserves the other works’ clip summaries',async()=>{
 const db=fresh(),records=()=>new DatabaseSync(':memory:'),asked=[];
 const data={socket:true,hits:async()=>({items:[hit('w','剧'),hit('v','剧二')],total:2}),
  boards:async(_viewer,{platform,board})=>platform==='fanqie'&&!board?{boards:[],view:null}:{view:{items:[]}},
  douyinClips:async(_viewer,{id})=>{
   asked.push(id);
   if(asked.length===1)throw Object.assign(new Error('failed clip read'),{code:'timeout'});
   return {clips:[{clipId:'c',title:'切片',latest:{likes:7}}],comments:[],audience:null};
  }};
 const result=await collectCandidates({perLine:PER_LINE,state:db,records,data,now});
 assert.equal(asked.length,2);
 assert.ok(result.gaps.includes('douyin_clips'));
 const rows=candidatesOf(db).lines.A;
 assert.equal(rows.find(row=>row.workId===asked[0]).clips,undefined);
 assert.deepEqual(rows.find(row=>row.workId===asked[1]).clips,{count:1,likes:7,comments:0,audience:null});
});

test('with the station\'s 主编选题 marks A 线 goes by 剧种, each by its own score; a confirmed Fanqie IP goes last; old evaluations keep the old order',()=>{
 const hit=(id,marks,extra={})=>({work:{id:'hongguo:'+id,title:'剧'+id,tags:[]},evaluation:{qualified:true,collection:{value:1000},...marks===undefined?{}:{marks},...extra}});
 const {rows}=buildCandidates({perLine:PER_LINE,now:Date.now(),library:[],spend:null,douyin:null,books:[],hits:[
  hit(1,{line:'A',genre:'漫剧',score:30,collectionAdjusted:500,isNew:true}),hit(2,{line:'A',genre:'真人',score:5}),hit(3,{line:'A',genre:'真人',score:11,douyinOverLine:true,modern:true}),
  hit(4,{line:'B',genre:'真人',score:99}),hit(5,{line:'A',genre:'AI',score:1}),hit(6,undefined),hit(7,{genre:'bogus',score:'x',douyinGain:'1'})]});
 const a=rows.filter(row=>row.line==='A');
 assert.deepEqual(a.map(row=>[row.title,row.data.dramaGenre]),[['剧3','真人'],['剧2','真人'],['剧1','漫剧'],['剧5','AI'],['剧6',null],['剧7',null],['剧4','真人']],
  '真人 by score, then 漫剧, AI and the unmarked; the IP last');
 assert.deepEqual(a[0].data.marks,{line:'A',genre:'真人',isNew:false,firstSeenAt:null,douyinGain:null,douyinOverLine:true,douyinRising:false,collectionAdjusted:null,modern:true,score:11});
 assert.equal(a.find(row=>row.title==='剧6').data.marks,null,'an older evaluation has no marks');
 assert.deepEqual(a.find(row=>row.title==='剧7').data.marks,{line:'A',genre:null,isNew:false,firstSeenAt:null,douyinGain:null,douyinOverLine:false,douyinRising:false,collectionAdjusted:null,modern:null,score:null},'each field is checked');
 // No marks anywhere: qualified first, then 抖音 growth and 收藏, as before.
 const old=buildCandidates({perLine:PER_LINE,now:Date.now(),library:[],spend:null,douyin:null,books:[],hits:[hit(8,undefined,{qualified:false}),hit(9,undefined)]}).rows;
 assert.deepEqual(old.map(row=>row.title),['剧9','剧8']);
});

test('A 线 lists dramas nobody has made first: one the library has or one started on a kept list goes after the rest of its 剧种, before the 30 are cut',()=>{
 const db=fresh();
 handIn(db,{body:{title:'剧1',kind:'transcribe',drama:{title:'剧1',platform:'hongguo',workId:'hongguo:1'},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:1});
 const marked=(id,score,genre='真人')=>({work:{id:'hongguo:'+id,title:'剧'+id,tags:[]},evaluation:{qualified:true,collection:{value:1000},marks:{line:'A',genre,score}}});
 const start={by:'u2',at:now-86_400_000,task:7};
 const a=hits=>buildCandidates({perLine:PER_LINE,now,library:libraryRows(db),spend:null,douyin:null,books:[],started:new Map([['A:hongguo:2',start]]),hits}).rows.filter(row=>row.line==='A');
 const list=a([marked(1,99),marked(2,98),marked(3,5),marked(4,1,'漫剧')]);
 assert.deepEqual(list.map(row=>row.title),['剧3','剧1','剧2','剧4'],'made 真人 dramas go after the fresh one, still ahead of 漫剧');
 assert.equal(list[1].data.base.title,'剧1');
 assert.deepEqual(list.map(row=>row.data.started),[null,null,start,null]);
 const crowded=a([marked(1,99),marked(2,98),...Array.from({length:PER_LINE},(_,i)=>marked(100+i,10))]);
 assert.equal(crowded.length,PER_LINE);
 assert.ok(!crowded.some(row=>row.title==='剧1'||row.title==='剧2'),'fresh dramas take every place');
 // No marks: made goes after fresh ahead of qualified.
 const old=buildCandidates({perLine:PER_LINE,now,library:libraryRows(db),spend:null,douyin:null,books:[],hits:[hit('hongguo:1','剧1',{qualified:true}),hit('w','剧二')]}).rows;
 assert.deepEqual(old.map(row=>row.title),['剧二','剧1']);
});

test('a drama started on one day\'s list goes after the fresh ones on the next, and comes back once its task is deleted',async()=>{
 const db=fresh(),records=()=>new DatabaseSync(':memory:');
 const data={socket:true,hits:async()=>({items:[hit('w','剧',{qualified:true}),hit('v','剧二')],total:2}),
  boards:async(_viewer,{platform,board})=>platform==='fanqie'&&!board?{boards:[],view:null}:{view:{items:[]}}};
 await collectCandidates({perLine:PER_LINE,state:db,records,data,now});
 assert.deepEqual(candidatesOf(db).lines.A.map(row=>row.title),['剧','剧二']);
 const {id:task}=createTask(db,{actor:'u2',fields:{title:'剧'},now});
 takeCandidate(db,{day:dayOf(now),key:'A:w',actor:'u2',task,now});
 const next=now+86_400_000;
 await collectCandidates({perLine:PER_LINE,state:db,records,data,now:next});
 assert.deepEqual(candidatesOf(db).lines.A.map(row=>[row.title,row.started,row.taken]),[['剧二',null,null],['剧',{by:'u2',at:now,task},null]],
  'the new day\'s row is not taken, but says when it was started');
 deleteTask(db,{id:task,actor:'u2',now:next});
 await collectCandidates({perLine:PER_LINE,state:db,records,data,now:next+86_400_000});
 assert.deepEqual(candidatesOf(db).lines.A.map(row=>[row.title,row.started]),[['剧',null],['剧二',null]]);
});

test('a row the exam check names leaves its line before the line is cut, and the list says nothing about it',()=>{
 const db=fresh();
 const base=handIn(db,{body:{title:'考题底子',kind:'transcribe',drama:{title:'考题底子'},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:1});
 setOrigin(db,base.id,{spend_fen:100},1);
 const marked=(id,score)=>({work:{id:'hongguo:'+id,title:'剧'+id,tags:[]},evaluation:{qualified:true,collection:{value:1000},marks:{line:'A',genre:'真人',score}}});
 const skip=({data})=>data.workId==='hongguo:1'||data.workId==='fq:1'||data.scriptId===base.id;
 const {rows,gaps}=buildCandidates({perLine:PER_LINE,now,library:libraryRows(db),spend:null,douyin:null,skip,books:[book('fq:1','书一',900),book('fq:2','书二',500)],
  hits:[marked(1,99),...Array.from({length:PER_LINE},(_,i)=>marked(100+i,10))]});
 assert.equal(rows.filter(row=>row.line==='A').length,PER_LINE,'the place goes to the next drama');
 assert.ok(!rows.some(row=>['A:hongguo:1','B:fq:1','C:'+base.id].includes(row.key)));
 assert.deepEqual(rows.filter(row=>row.line==='B').map(row=>row.title),['书二']);
 assert.deepEqual(rows.filter(row=>row.line==='C'),[]);
 assert.deepEqual(gaps,['spend','douyin']);
});

test('with the exam file set, a held family leaves every line and the kept lists; an open 学习 entry and an unset file change nothing',async()=>{
 const db=openState(':memory:',{schemas:[scriptsSchema,originsSchema,tasksSchema,candidatesSchema,examsSchema]});
 const records=()=>new DatabaseSync(':memory:'),owner={state:db,scope:{role:'owner'},me:{id:'u0'},now:1};
 const person={account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:1};
 const held=handIn(db,{body:{title:'考题剧',kind:'transcribe',drama:{title:'考题剧',platform:'hongguo',workId:'hongguo:9'},episodes:ep},...person});
 const free=handIn(db,{body:{title:'普通剧',kind:'transcribe',drama:{title:'普通剧'},episodes:ep},...person});
 setOrigin(db,held.id,{spend_fen:500},1);
 setOrigin(db,free.id,{spend_fen:100},1);
 const data={socket:true,hits:async()=>({items:[hit('hongguo:9','考题剧改名',{qualified:true}),hit('hongguo:5','考题剧'),hit('w','别的剧')],total:3}),
  boards:async(_viewer,{platform,board})=>platform==='fanqie'&&!board?{boards:['都市新书榜'],view:null}:platform==='fanqie'?{view:{items:[book('fq:1','考题剧',9),book('fq:2','书',5)]}}:{view:{items:[]}}};
 saveCandidates(db,{day:'2026-11-29',now:now-86_400_000,gaps:[],rows:[{line:'A',key:'A:hongguo:9',title:'考题剧',data:{workId:'hongguo:9'}},
  {line:'A',key:'A:w',title:'别的剧',data:{workId:'w'}},{line:'C',key:'C:'+held.id,title:'考题剧',data:{scriptId:held.id}}]});
 addExam(owner,{category:'exam',hide:'script',works:'hongguo:9'});
 const keys=()=>Object.fromEntries(Object.entries(candidatesOf(db).lines).map(([line,rows])=>[line,rows.map(row=>[row.position,row.key])]));
 await collectCandidates({perLine:PER_LINE,state:db,records,data,now});
 assert.ok(keys().C.some(([,key])=>key==='C:'+held.id),'without the exam file the list is as before');
 await collectCandidates({perLine:PER_LINE,state:db,records,data,now,exams:true});
 assert.deepEqual(keys(),{A:[[1,'A:w']],B:[[1,'B:fq:2']],C:[[1,'C:'+free.id]]},'by work id, by the held script, and by name');
 const old=candidatesOf(db,{day:'2026-11-29'});
 assert.deepEqual(old.lines.A.map(row=>[row.position,row.key]),[[1,'A:w']],'a kept list loses the row and is numbered again');
 assert.deepEqual(old.lines.C,[]);
 const {entry:learn}=addExam(owner,{category:'learn',hide:'script',names:'别的剧'});
 await collectCandidates({perLine:PER_LINE,state:db,records,data,now:now+1,exams:true});
 assert.deepEqual(keys().A,[]);
 openExam(owner,{id:learn.id});
 await collectCandidates({perLine:PER_LINE,state:db,records,data,now:now+2,exams:true});
 assert.deepEqual(keys().A,[[1,'A:w']],'an open 学习 entry holds nothing');
});

test('a drama in 转写生产 is found by its work number even when its folder was renamed, and by title otherwise',()=>{
 const find=producingIndex([{title:'怪她太会撒娇',workId:'7562061259307224088'},{title:'千山暮雪',workId:'7673709754065112088'},{title:' ',workId:'7000000000000000009'}]);
 assert.equal(find('hongguo:7562061259307224088','平台上改过的名字').title,'怪她太会撒娇');
 assert.equal(find('hongguo:1','千山暮雪').workId,'7673709754065112088','the title finds one whose number is not the station\'s');
 assert.equal(find('hongguo:1','另一部'),null);
 assert.equal(find(null,null),null);
 assert.equal(find('hongguo:2',''),null,'a folder with no usable name is never matched by an empty title');
 assert.equal(madeOf({}),null);
 assert.deepEqual([madeOf({base:{},producing:{}}),madeOf({producing:{}}),madeOf({started:{}}),madeOf({taken:{}})],['已入库','转写中','已开工','已开工']);
});

test('a drama in 转写生产 goes after the fresh ones before the line is cut',()=>{
 const db=fresh();
 const marked=(id,score)=>({work:{id:'hongguo:'+id,title:'剧'+id,tags:[]},evaluation:{qualified:true,collection:{value:1000},marks:{line:'A',genre:'真人',score}}});
 const producing=producingIndex([{title:'剧22',workId:'22'}]);
 const rows=producing&&buildCandidates({perLine:2,now,library:libraryRows(db),spend:null,douyin:null,books:[],producing,hits:[marked(11,50),marked(22,99),marked(33,40)]}).rows;
 assert.deepEqual(rows.map(row=>row.title),['剧11','剧33'],'the made drama is the one cut, though it scores highest');
 assert.equal(rows.length,2);
});

test('what is made is read again when a list is read: the library, a live task and 转写生产 mark a drama and place it after the rest of its 剧种',()=>{
 const db=fresh();
 const marked=(id,score,genre='真人')=>({work:{id:'hongguo:'+id,title:'剧'+id,tags:[]},evaluation:{qualified:true,collection:{value:1000},marks:{line:'A',genre,score}}});
 const day=dayOf(now);
 const built=buildCandidates({perLine:PER_LINE,now,library:libraryRows(db),spend:null,douyin:null,books:[book('b1','书一',5)],hits:[marked(11,90),marked(22,80),marked(33,70),marked(44,60),marked(55,50,'漫剧')]});
 saveCandidates(db,{day,rows:built.rows,gaps:[],now});
 const order=list=>list.lines.A.map(row=>[row.position,row.title,row.made]);
 assert.deepEqual(order(candidatesOf(db)),[[1,'剧11',null],[2,'剧22',null],[3,'剧33',null],[4,'剧44',null],[5,'剧55',null]],'nothing is made when the list is built');
 // After the build: 剧11 reaches the library, 剧22 is in 转写生产 under another name, a candidate of 剧33 is started.
 handIn(db,{body:{title:'剧11',kind:'transcribe',drama:{title:'剧11',platform:'hongguo',workId:'hongguo:11'},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:1});
 const production={list:()=>[{title:'云上改过的名字',workId:'22'}]};
 const {id:task}=createTask(db,{actor:'u2',fields:{title:'剧33'},now});
 takeCandidate(db,{day,key:'A:hongguo:33',actor:'u2',task,now});
 const list=candidatesOf(db,{production});
 assert.deepEqual(order(list),[[1,'剧44',null],[2,'剧11','已入库'],[3,'剧22','转写中'],[4,'剧33','已开工'],[5,'剧55',null]],'made ones go after the fresh one of their 剧种, 漫剧 stays after 真人');
 assert.equal(list.lines.A[1].base.title,'剧11');
 assert.deepEqual(list.lines.A[2].producing,{title:'云上改过的名字',workId:'22'});
 assert.equal(list.lines.A[3].started,null,'a row\'s own start is its `taken`, not `started`');
 assert.equal(list.lines.B[0].made,null);
 assert.deepEqual(list.gaps,[]);
 // Without the reader nothing is learned about 转写生产; a reader that is not set up is a gap.
 assert.equal(order(candidatesOf(db)).find(row=>row[1]==='剧22')[2],null);
 assert.deepEqual(candidatesOf(db,{production:null}).gaps,['production']);
 assert.deepEqual(candidatesOf(db,{production:null,line:'C'}).gaps,[],'no A 线 asked, nothing to miss');
 // The task is deleted: 剧33 is fresh again and takes its old place.
 deleteTask(db,{id:task,actor:'u2',now});
 assert.deepEqual(order(candidatesOf(db,{production})),[[1,'剧33',null],[2,'剧44',null],[3,'剧11','已入库'],[4,'剧22','转写中'],[5,'剧55',null]]);
});

test('a list built with 转写生产 keeps what it found, and a library script of a book marks it too',()=>{
 const db=fresh();
 handIn(db,{body:{title:'书一',kind:'transcribe',drama:{title:'书一',platform:'fanqie',workId:'fanqie:b1'},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:1});
 const built=buildCandidates({perLine:PER_LINE,now,library:libraryRows(db),spend:null,douyin:null,books:[book('fanqie:b1','书一',5)],producing:producingIndex([{title:'剧22',workId:'22'}]),
  hits:[{work:{id:'hongguo:22',title:'剧22',tags:[]},evaluation:{qualified:true,collection:{value:1000}}}]});
 saveCandidates(db,{day:dayOf(now),rows:built.rows,gaps:[],now});
 const list=candidatesOf(db);
 assert.deepEqual([list.lines.A[0].made,list.lines.A[0].producing?.workId],['转写中','22']);
 assert.equal(list.lines.B[0].made,'已入库');
});
