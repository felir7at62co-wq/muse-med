import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {scriptsSchema,addVersion,setOrigin,originRecordOf,handIn,listScripts,libraryFilters} from './scripts.mjs';
import {originsSchema,backfillOrigins,guessAll,guessAudience,setTags,handInTags,systemGuess,tagsOf,choicesOf,tagLog,undoTagEntry,restoreTagEntry,applyStationWork,stationDue,libraryOptions,STATION_FRESH_MS} from './script-origins.mjs';
import {scriptBody,scriptsBody} from './pages/scripts.mjs';

const ep=[{order:1,title:'第1集',content:'正文'}];
function fresh(){
 const db=new DatabaseSync(':memory:');
 scriptsSchema(db);
 return db;
}
const values=(db,id,kind)=>tagsOf(db,id)[kind].map(tag=>tag.value);

test('scripts stored before origins were recorded get the origin their row tells, and the rest stay 出处不明',()=>{
 const db=fresh();
 const folder=addVersion(db,{scriptKey:'folder:盛夏',meta:{title:'盛夏芬德拉',platform:'hongguo',workId:'hongguo:7',status:'checking',kind:'transcribe'},episodes:ep,submittedBy:'转写1',submittedAt:1,source:'folder'});
 const web=addVersion(db,{scriptKey:'web:x',meta:{title:'无名',status:'checking',kind:'adapt'},episodes:ep,submittedAt:1,source:'web'});
 originsSchema(db);
 const known=originRecordOf(db,folder.id).origin;
 assert.equal(known.state,'known');assert.equal(known.drama_title,'盛夏芬德拉');assert.equal(known.drama_work_id,'hongguo:7');assert.equal(known.made_by_bot,'转写1');
 assert.equal(originRecordOf(db,web.id).origin.state,'unknown');
 assert.equal(backfillOrigins(db,2),0,'a second pass fills nothing twice');
});

test('受众 is guessed from the platform where the owner named one, and a person\'s choice, even an empty one, stays',()=>{
 assert.deepEqual(guessAudience('lvpaopao'),['下沉熟龄']);
 assert.deepEqual(guessAudience('douyin',['女频','古言']),['全年龄','女频']);
 assert.deepEqual(guessAudience('hongguo'),[]);
 const db=fresh();
 const a=addVersion(db,{scriptKey:'folder:a',meta:{title:'甲',platform:'lvpaopao',status:'checking',kind:'transcribe'},episodes:ep,submittedAt:1,source:'folder'});
 originsSchema(db);
 assert.deepEqual(values(db,a.id,'audience'),['下沉熟龄']);
 assert.equal(tagsOf(db,a.id).audience[0].by,'system');
 setTags(db,{id:a.id,kind:'audience',values:[],actor:'u3',now:5});
 assert.equal(guessAll(db,6),0,'the system does not put back what a person took away');
 assert.deepEqual(values(db,a.id,'audience'),[]);
});

test('Muse\'s tags are the account\'s: the system never writes over them, and they are checked like a person\'s',()=>{
 const db=fresh();originsSchema(db);
 const made=handIn(db,{body:{title:'换梗版',kind:'swap',episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:1});
 assert.equal(handInTags(db,{id:made.id,tags:{genre:['甜宠','甜宠',' 萌宝 '],custom:['首发']},actor:'u3',now:2}),2);
 assert.deepEqual(values(db,made.id,'genre'),['甜宠','萌宝']);
 assert.equal(systemGuess(db,{id:made.id,tags:{genre:['复仇']},now:3}),false);
 assert.deepEqual(values(db,made.id,'genre'),['甜宠','萌宝']);
 assert.throws(()=>handInTags(db,{id:made.id,tags:{genre:['a,b']},actor:'u3',now:4}),{status:400,message:'invalid_tags'});
 assert.throws(()=>handInTags(db,{id:made.id,tags:{mood:['x']},actor:'u3',now:4}),{status:400,message:'invalid_tags'});
 assert.throws(()=>setTags(db,{id:made.id,kind:'custom',values:Array.from({length:13},(_,i)=>'t'+i),actor:'u3',now:4}),{status:400,message:'too_many_tags'});
});

test('every tag change is kept: 撤回 only while it still holds, 恢复 puts any entry back, and both are entries too',()=>{
 const db=fresh();originsSchema(db);
 const {id}=addVersion(db,{scriptKey:'web:t',meta:{title:'标签',status:'checking',kind:'original'},episodes:ep,submittedAt:1,source:'web'});
 const first=setTags(db,{id,kind:'custom',values:['首发'],actor:'u3',now:1}).entry;
 const second=setTags(db,{id,kind:'custom',values:['首发','加急'],actor:'u3',now:2}).entry;
 assert.equal(setTags(db,{id,kind:'custom',values:['加急','首发'],actor:'u3',now:3}).entry,null,'the same values in another order change nothing');
 let log=tagLog(db,id);
 assert.deepEqual(log.map(entry=>[entry.id,entry.canUndo]),[[second,true],[first,false]]);
 assert.throws(()=>undoTagEntry(db,{id,entry:first,actor:'u3',now:4}),{status:409,message:'superseded'});
 undoTagEntry(db,{id,entry:second,actor:'u2',now:5});
 assert.deepEqual(values(db,id,'custom'),['首发']);
 log=tagLog(db,id);
 assert.equal(log[0].action,'undo');assert.equal(log[0].actor,'u2');assert.equal(log.find(entry=>entry.id===second).undone,true);
 assert.equal(log.some(entry=>entry.canUndo&&entry.action==='undo'),false,'an undo is not itself undone; 恢复 does that');
 restoreTagEntry(db,{id,entry:second,actor:'u2',now:6});
 assert.deepEqual(values(db,id,'custom'),['首发','加急']);
 assert.equal(tagLog(db,id)[0].action,'restore');
 assert.throws(()=>undoTagEntry(db,{id:id+1,entry:second,actor:'u2',now:7}),{status:404},'an entry belongs to its script');
});

test('the data station\'s work gives heat, the platform page and 题材, at most once a day per script',()=>{
 const db=fresh();
 const {id}=addVersion(db,{scriptKey:'folder:h',meta:{title:'热剧',platform:'hongguo',workId:'hongguo:9',status:'checking',kind:'transcribe'},episodes:ep,submittedAt:1,source:'folder'});
 originsSchema(db);
 assert.deepEqual(stationDue(db,id,10),{workId:'hongguo:9',platform:'hongguo'});
 applyStationWork(db,{id,now:10,work:{platform:'hongguo',rank:3,sourceUrl:'https://hongguo.example/9',metrics:[{label:'在读',value:5},{label:'热度',value:812}],tags:['女频'],topics:[{label:'甜宠'},{label:'萌宝'}]}});
 const origin=originRecordOf(db,id).origin;
 assert.equal(origin.heat_rank,3);assert.equal(origin.heat_value,812);assert.equal(origin.video_url,'https://hongguo.example/9');
 assert.deepEqual(values(db,id,'genre'),['甜宠','萌宝']);assert.deepEqual(values(db,id,'audience'),['女频']);
 assert.equal(stationDue(db,id,10+STATION_FRESH_MS-1),null);
 applyStationWork(db,{id,now:20,work:{platform:'hongguo',rank:1,sourceUrl:'https://other.example/9',topics:[]}});
 assert.equal(originRecordOf(db,id).origin.video_url,'https://hongguo.example/9','a video entry already there stays');
 assert.deepEqual(values(db,id,'genre'),[],'the system follows the station while only it has written the kind');
 applyStationWork(db,{id,now:30,work:null});
 assert.equal(originRecordOf(db,id).origin.heat_fetched_at,30,'a work the station does not know is asked again the next day');
});

test('the library filters by 做法, platform, group, tag and the original drama\'s spend, and finds a script by its drama',()=>{
 const db=fresh();originsSchema(db);
 const base=handIn(db,{body:{title:'盛夏',kind:'transcribe',drama:{title:'盛夏芬德拉',platform:'hongguo',workId:'hongguo:1'},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:1});
 const swap=handIn(db,{body:{title:'新名字',kind:'swap',drama:{title:'盛夏芬德拉',workId:'hongguo:1'},episodes:ep},account:'u4',accountName:'丁',group:'二组',canEditAny:false,now:2});
 setOrigin(db,swap.id,{spend_fen:5_000_000},3);
 setTags(db,{id:swap.id,kind:'custom',values:['加急'],actor:'u4',now:3});
 const ids=options=>listScripts(db,{all:true,...options}).rows.map(row=>row.id).sort();
 assert.deepEqual(ids({kind:'swap'}),[swap.id]);
 assert.deepEqual(ids({group:'一组'}),[base.id]);
 assert.deepEqual(ids({tag:'加急'}),[swap.id]);
 assert.deepEqual(ids({spend:'1w-10w'}),[swap.id]);
 assert.deepEqual(ids({spend:'gt100w'}),[]);
 assert.deepEqual(ids({platform:'hongguo'}),[base.id,swap.id].sort(),'a script without its own platform has its drama\'s');
 assert.deepEqual(ids({q:'芬德拉'}),[base.id,swap.id].sort());
 assert.deepEqual(libraryFilters(new URLSearchParams('kind=swap&spend=nope&tag=%00x&group=一组')),{kind:'swap',platform:undefined,group:'一组',tag:undefined,genre:undefined,audience:undefined,base:undefined,segment:undefined,spend:undefined,release:undefined,license:undefined});
 setTags(db,{id:base.id,kind:'genre',values:['都市'],actor:'u3',now:4});setTags(db,{id:swap.id,kind:'audience',values:['都市'],actor:'u4',now:4});
 assert.deepEqual(ids({genre:'都市'}),[base.id],'genre= looks at 题材 only');
 assert.deepEqual(ids({audience:'都市'}),[swap.id]);
 assert.deepEqual(ids({base:true}),[base.id],'a transcription is a base, a 换梗 is not');
 assert.equal(libraryFilters(new URLSearchParams('base=1')).base,true);
 assert.deepEqual(libraryFilters(new URLSearchParams('release=hongguo&license=bogus')).release,'hongguo');
 assert.equal(libraryFilters(new URLSearchParams('release=hongguo&license=bogus')).license,undefined);
 assert.deepEqual(libraryOptions(db),{groups:['二组','一组'].sort((a,b)=>a.localeCompare(b,'zh-CN')),tags:['都市','加急']});
});

test('上线平台 and 授权 hold one code each, share the tag log with undo, never get guessed, and filter the library',()=>{
 const db=fresh();originsSchema(db);
 const a=handIn(db,{body:{title:'甲',kind:'transcribe',drama:{title:'甲剧',platform:'fanqie'},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:1});
 const b=handIn(db,{body:{title:'乙',kind:'transcribe',drama:{title:'乙剧',platform:'hongguo'},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:2});
 assert.deepEqual(choicesOf(db,a.id),{release:null,license:null});
 setTags(db,{id:a.id,kind:'release',values:'hongguo',actor:'u2',now:3});
 setTags(db,{id:a.id,kind:'license',values:['pending'],actor:'u2',now:4});
 assert.deepEqual(choicesOf(db,a.id),{release:'hongguo',license:'pending'});
 assert.throws(()=>setTags(db,{id:a.id,kind:'license',values:['pending','granted'],actor:'u2',now:5}),/invalid_choice/);
 assert.throws(()=>setTags(db,{id:a.id,kind:'release',values:'douyin',actor:'u2',now:5}),/invalid_choice/);
 // The free tags never show them, and the system never guesses them.
 assert.deepEqual(Object.keys(tagsOf(db,a.id)),['genre','audience','custom']);
 systemGuess(db,{id:b.id,tags:{release:['all']},now:6});
 assert.deepEqual(choicesOf(db,b.id),{release:null,license:null});
 // A hand-in may bring them; a kind a person set stays as the person set it.
 handInTags(db,{id:b.id,tags:{release:'all',license:'none'},actor:'u3',now:7});
 handInTags(db,{id:a.id,tags:{license:'granted'},actor:'u3',now:8});
 assert.deepEqual(choicesOf(db,b.id),{release:'all',license:'none'});
 assert.equal(choicesOf(db,a.id).license,'pending');
 assert.throws(()=>handInTags(db,{id:b.id,tags:{license:'yes'},actor:'u3',now:9}),/invalid_choice/);
 // 撤回 clears what the change set; clearing is a change of its own.
 const entry=tagLog(db,a.id).find(item=>item.kind==='license');
 assert.equal(entry.canUndo,true);
 undoTagEntry(db,{id:a.id,entry:entry.id,actor:'u2',now:10});
 assert.equal(choicesOf(db,a.id).license,null);
 setTags(db,{id:a.id,kind:'release',values:null,actor:'u2',now:11});
 assert.equal(choicesOf(db,a.id).release,null);
 setTags(db,{id:a.id,kind:'release',values:'hongguo',actor:'u2',now:12});
 const ids=options=>listScripts(db,{all:true,...options}).rows.map(row=>row.id).sort();
 assert.deepEqual(ids({release:'hongguo'}),[a.id]);
 assert.deepEqual(ids({release:'all'}),[b.id]);
 assert.deepEqual(ids({license:'unset'}),[a.id]);
 assert.deepEqual(ids({license:'none'}),[b.id]);
 const row=listScripts(db,{all:true}).rows.find(item=>item.id===a.id);
 assert.deepEqual([row.release,row.license],['hongguo',null]);
});

test('the library shows 上线平台 and 授权, and the script page edits them and counts each episode\'s Chinese characters',()=>{
 const list=scriptsBody({base:'/console',rows:[{id:1,title:'甲',kind:'transcribe',status:'final',state:'final',episodes:1,episodes_total:1,chars:10,cpm:null,release:'hongguo',license:'none',claim:null}],stats:{final:1,episodes:1,chars:10,medianCpm:null,lowDensity:0},filters:{license:'none'},options:{groups:[],tags:[]}});
 assert.match(list,/<span>状态<\/span><span>上线平台<\/span><span>授权<\/span><span>热度<\/span>/);
 assert.match(list,/<span><span class="tg c-orange">只上红果<\/span><\/span><span><span class="tg c-red">未授权<\/span><\/span>/);
 assert.match(list,/<select name="license" aria-label="授权"><option value="">授权<\/option><option value="none" selected>未授权<\/option><option value="pending">待授权<\/option><option value="granted">已授权<\/option><option value="unset">没填<\/option><\/select>/);
 const episodes=[{order:1,title:'第1集',content:'白清枚：今天这局，我不让。'},{order:2,title:'第2集',content:'▲灯灭了。'}];
 const page=scriptBody({base:'/console',script:{id:1,title:'甲',kind:'transcribe',status:'checking',current_version:1,episodes:2,chars:20,cpm:null,claim:null},versions:[],version:1,episodes,
  tags:{genre:[],audience:[],custom:[]},choices:{release:'all',license:null},tagLog:[],canEdit:true,csrf:'t'});
 assert.match(page,/<span>上线平台<\/span><span><span class="tg c-gray">全平台<\/span><\/span><span>授权<\/span><span><span class="note">—<\/span><\/span>/);
 assert.match(page,/<select name="choice_release" aria-label="上线平台"><option value="">没填<\/option><option value="hongguo">只上红果<\/option><option value="all" selected>全平台<\/option><\/select>/);
 assert.match(page,/<span class="ec" title="汉字">10 字<\/span>/,'punctuation is not counted');
 assert.match(page,/<span>每集 <b>7<\/b> 字 · <b>3<\/b>–<b>10<\/b><\/span>/);
});

test('the script page shows where a script came from and its tags; only people who may change it see the forms',()=>{
 const db=fresh();originsSchema(db);
 const base=handIn(db,{body:{title:'盛夏',kind:'transcribe',drama:{title:'<盛夏芬德拉>',platform:'hongguo',workId:'hongguo:1'},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:1});
 const swap=handIn(db,{body:{title:'新名字',kind:'swap',parent:{scriptId:base.id,version:1},bot:'换梗1',episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:2});
 setTags(db,{id:swap.id,kind:'genre',values:['甜宠'],actor:'u3',now:3});
 const {origin,lineage}=originRecordOf(db,swap.id);
 const page=edit=>scriptBody({base:'/console',script:{id:swap.id,title:'新名字',kind:'swap',status:'checking',current_version:1,episodes:1,chars:2,cpm:null,claim:null},versions:[],version:1,episodes:[],lineage,
  origin,tags:tagsOf(db,swap.id),tagLog:tagLog(db,swap.id),canEdit:edit,csrf:'t',nameOf:id=>id==='u3'?'丙':id});
 const html=page(true);
 assert.match(html,/<span>做法<\/span><span>换梗<\/span>/);
 assert.match(html,/<span>谁做的<\/span><span>丙 · 换梗1<\/span>/);
 assert.match(html,/<span>组<\/span><span>一组<\/span>/);
 assert.match(html,/<span>来历<\/span>[^]*?← 转写 <a href="\/console\/scripts\/1\?version=1">盛夏<\/a> v1/);
 assert.match(html,/action="\/console\/scripts\/2\/tags"/);
 assert.match(html,/action="\/console\/scripts\/2\/tags\/undo"/);
 assert.match(html,/甜宠/);
 const readOnly=page(false);
 assert.doesNotMatch(readOnly,/\/tags"|\/tags\/undo|\/tags\/restore/);
 assert.match(readOnly,/记录/);
 const list=scriptsBody({base:'/console',rows:[],stats:{final:0,episodes:0,chars:0,medianCpm:null,lowDensity:0},filters:{kind:'swap'},options:{groups:['一组'],tags:['甜宠']}});
 assert.match(list,/<option value="swap" selected>换梗<\/option>/);
 assert.match(list,/<select name="tag"[^]*?甜宠/);
 assert.match(list,/>清除<\/a>/);
});
