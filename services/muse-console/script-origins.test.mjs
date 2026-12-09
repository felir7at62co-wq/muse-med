import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {scriptsSchema,addVersion,setOrigin,originRecordOf,handIn,listScripts,libraryFilters,lineageReader,familyOf,getScript} from './scripts.mjs';
import {originsSchema,backfillOrigins,guessAll,guessAudience,setTags,handInTags,handInLineage,systemGuess,tagsOf,choicesOf,tagLog,undoTagEntry,restoreTagEntry,applyStationWork,stationDue,libraryOptions,migrateLineage,markOf,STATION_FRESH_MS} from './script-origins.mjs';
import {scriptBody,scriptsBody,lineageBody} from './pages/scripts.mjs';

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
 assert.deepEqual(libraryFilters(new URLSearchParams('kind=swap&spend=nope&tag=%00x&group=一组')),{source:undefined,method:undefined,pending:undefined,kind:'swap',platform:undefined,group:'一组',tag:undefined,genre:undefined,audience:undefined,base:undefined,spend:undefined,release:undefined,license:undefined,category:undefined,from:undefined});
 assert.deepEqual(['purchase','bogus','toString'].map(value=>libraryFilters(new URLSearchParams({from:value})).from),['purchase',undefined,undefined]);
 assert.deepEqual(libraryFilters(new URLSearchParams('source=hongguo_video&method=换梗&pending=1')),{...libraryFilters(new URLSearchParams()),source:'hongguo_video',method:'换梗',pending:true});
 assert.equal(libraryFilters(new URLSearchParams('source=bogus')).source,undefined);
 setTags(db,{id:base.id,kind:'genre',values:['都市'],actor:'u3',now:4});setTags(db,{id:swap.id,kind:'audience',values:['都市'],actor:'u4',now:4});
 assert.deepEqual(ids({genre:'都市'}),[base.id],'genre= looks at 题材 only');
 assert.deepEqual(ids({audience:'都市'}),[swap.id]);
 assert.deepEqual(ids({base:true}),[base.id],'a transcription is a base, a 换梗 is not');
 assert.equal(libraryFilters(new URLSearchParams('base=1')).base,true);
 assert.deepEqual(libraryFilters(new URLSearchParams('release=hongguo&license=bogus')).release,'hongguo');
 assert.equal(libraryFilters(new URLSearchParams('release=hongguo&license=bogus')).license,undefined);
 assert.deepEqual(libraryOptions(db,{audiences:['熟龄女性·家庭婚姻']}),{groups:['二组','一组'].sort((a,b)=>a.localeCompare(b,'zh-CN')),tags:['都市','加急'],methods:['换梗','改编','精修'],audiences:['熟龄女性·家庭婚姻','都市']});
 const lineage=id=>listScripts(db,{all:true}).rows.find(row=>row.id===id).lineage;
 assert.equal(lineage(base.id).source.value,'hongguo_video','a transcription\'s 来源 is its platform\'s');
 assert.deepEqual([lineage(swap.id).method.value,lineage(swap.id).parent.id,lineage(swap.id).origin.source],['换梗',base.id,'hongguo_video'],'a 换梗 comes from its first version\'s 来源');
 assert.deepEqual(ids({source:'hongguo_video'}),[base.id,swap.id].sort());
 assert.deepEqual(ids({method:'换梗'}),[swap.id]);
});

test('上线平台 and 授权 hold one code each, share the tag log with undo, never get guessed, and filter the library',()=>{
 const db=fresh();originsSchema(db);
 const a=handIn(db,{body:{title:'甲',kind:'transcribe',drama:{title:'甲剧',platform:'fanqie'},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:1});
 const b=handIn(db,{body:{title:'乙',kind:'transcribe',drama:{title:'乙剧',platform:'hongguo'},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:2});
 assert.deepEqual(choicesOf(db,a.id),{release:null,license:null,category:null});
 setTags(db,{id:a.id,kind:'release',values:'hongguo',actor:'u2',now:3});
 setTags(db,{id:a.id,kind:'license',values:['pending'],actor:'u2',now:4});
 assert.deepEqual(choicesOf(db,a.id),{release:'hongguo',license:'pending',category:null});
 assert.throws(()=>setTags(db,{id:a.id,kind:'license',values:['pending','granted'],actor:'u2',now:5}),/invalid_choice/);
 assert.throws(()=>setTags(db,{id:a.id,kind:'release',values:'douyin',actor:'u2',now:5}),/invalid_choice/);
 // The free tags never show them, and the system never guesses them.
 assert.deepEqual(Object.keys(tagsOf(db,a.id)),['genre','audience','custom']);
 systemGuess(db,{id:b.id,tags:{release:['all']},now:6});
 assert.deepEqual(choicesOf(db,b.id),{release:null,license:null,category:null});
 // A hand-in may bring them; a kind a person set stays as the person set it.
 handInTags(db,{id:b.id,tags:{release:'all',license:'none'},actor:'u3',now:7});
 handInTags(db,{id:a.id,tags:{license:'granted'},actor:'u3',now:8});
 assert.deepEqual(choicesOf(db,b.id),{release:'all',license:'none',category:null});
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

test('the library shows 来源 and 受众与题材, never 做法, 上线平台 or 授权, and the script page counts each episode\'s 字数 (letters and digits, no punctuation)',()=>{
 const none={title:null,named:false,workId:null,platform:null,mark:null};
 const drama={kind:'drama',title:'盛夏芬德拉',named:true,workId:'hongguo:7',platform:'hongguo',mark:null};
 const lineage={source:{value:'hongguo_video',by:'system',inferred:false},method:null,parent:null,root:null,origin:{source:'hongguo_video',drama:{title:'盛夏芬德拉',workId:'hongguo:7',platform:'hongguo'}},pending:null,from:drama};
 const made={source:null,method:{value:'换梗',by:'u3',inferred:false},parent:{id:1,title:'甲',version:2,inferred:true},root:{id:1,title:'甲'},origin:{source:'original',drama:null},pending:null,from:{kind:'original',...none}};
 const unknown={...lineage,source:null,origin:{source:null,drama:null},pending:'source',from:{kind:null,...none}};
 const tags={audience:[{value:'熟龄女性·家庭婚姻',by:'system'}],genre:[{value:'都市',by:'u3'}],custom:[{value:'加急',by:'u3'}]};
 const row=(id,l)=>({id,title:'甲',kind:'transcribe',status:'final',state:'final',episodes:1,episodes_total:1,chars:10,cpm:null,release:'hongguo',license:'none',claim:null,lineage:l,tags});
 const list=scriptsBody({base:'/console',rows:[row(1,lineage),row(2,made),row(3,unknown)],stats:{final:1,episodes:1,chars:10,medianCpm:null,lowDensity:0},from:'drama',options:{groups:[],tags:['都市','加急'],audiences:['熟龄女性·家庭婚姻']}});
 assert.match(list,/<span>剧名<\/span><span>来源<\/span><span>受众与题材<\/span><span>集数<\/span>/);
 assert.match(list,/<div class="seg" role="group" aria-label="来源"><a href="\/console\/scripts\?sort=heat">全部<\/a><a [^>]*from=original">原创<\/a><a [^>]*from=purchase">商务购本<\/a><a [^>]*from=drama" aria-current="page">原剧<\/a><\/div>/,'来源 is the slider at the top');
 assert.ok(list.indexOf('aria-label="来源"')<list.indexOf('class="stats"'),'above the figures');
 assert.doesNotMatch(list,/上线平台|授权|只上红果|未授权|做法|原剧消耗|换梗|aria-label="状态"|aria-label="谁在做"|aria-label="风格"/);
 assert.match(list,/<span class="og"><span class="l1"><a href="\/console\/data\?platform=hongguo&amp;q=%E7%9B%9B%E5%A4%8F%E8%8A%AC%E5%BE%B7%E6%8B%89&amp;open=hongguo%3A7"><svg[^]*?<\/svg>《盛夏芬德拉》<\/a><\/span><\/span>/);
 assert.match(list,/<span class="og"><span class="l1"><span class="tg c-green">原创<\/span><\/span><\/span>/);
 assert.match(list,/<span class="miss">来源待补<\/span>/);
 assert.match(list,/<span class="aud"><span class="tg c-gray">风格未分<\/span><span class="tg aw">熟龄女性·家庭婚姻<\/span><span class="sys">系统<\/span><span class="tg c-gray">都市<\/span><span class="tg c-gray">加急<\/span><\/span>/,'受众 first, then 题材');
 assert.match(list,/<select name="tag" aria-label="题材"><option value="">题材<\/option><option value="都市">/);
 assert.doesNotMatch(list,/name="(?:source|method|spend|pending)"[ >]/);
 const episodes=[{order:1,title:'第1集',content:'白清枚：今天这局，我不让。'},{order:2,title:'第2集',content:'▲灯灭了。'}];
 const page=scriptBody({base:'/console',script:{id:1,title:'甲',kind:'transcribe',status:'checking',current_version:1,episodes:2,chars:20,cpm:null,claim:null},versions:[],version:1,episodes,
  tags:{genre:[],audience:[],custom:[]},facts:lineage,lineageOf:()=>lineage,tagLog:[],canEdit:true,csrf:'t'});
 assert.doesNotMatch(page,/上线平台|choice_release|lineage_method|原剧消耗/);
 assert.match(page,/<span class="ec" title="字数（不含标点），生产标准按它算">10 字数<\/span>/,'punctuation is not counted');
 assert.match(page,/<span title="字数（不含标点），生产标准按它算">每集 <b>7<\/b> 字数 · <b>3<\/b>–<b>10<\/b><\/span>/);
});

test('a version that went in with reminders says so on the script page, with who allowed it and what the reminders were',()=>{
 const episodes=[{order:1,title:'第1集',content:'白清枚：今天这局，我不让。'}];
 const lineage={source:{value:'original',by:'system',inferred:false},method:null,parent:null,root:null,origin:{source:'original'},pending:null};
 const page=versions=>scriptBody({base:'/console',script:{id:1,title:'甲',kind:'original',status:'checking',current_version:2,episodes:1,chars:10,cpm:null,claim:null},versions,version:2,episodes,
  tags:{genre:[],audience:[],custom:[]},facts:lineage,lineageOf:()=>lineage,tagLog:[],canEdit:false,csrf:''});
 const row=(number,extra)=>({number,chars:10,submitted_by:'丙',account:'u3',bot:null,changed:null,submitted_at:number,source:'muse',episodes:1,reminders:null,allowed_by:null,...extra});
 const shown=page([row(2,{reminders:['隔离评审（continuity）核过：第 1 集；没有有效复核：第 2 集（没复核过）','<script>x</script>'],allowed_by:'番茄主编'}),row(1,{})]);
 assert.match(shown,/<summary>带提醒交的 · 谁让交的：番茄主编<\/summary>/);
 assert.match(shown,/没有有效复核：第 2 集（没复核过）/);
 assert.doesNotMatch(shown,/<script>x/,'reminders are escaped');
 assert.equal((shown.match(/带提醒交的/g)??[]).length,1,'only the version that went in with them');
 assert.match(page([row(2,{reminders:['没有有效复核：第 1 集'],allowed_by:null})]),/带提醒交的 · 没写谁让交的/);
 assert.doesNotMatch(page([row(1,{})]),/带提醒交的/);
});

test('the script page shows 溯源, 来源 and 受众与题材; only people who may change it see the forms',()=>{
 const db=fresh();originsSchema(db);
 const base=handIn(db,{body:{title:'盛夏',kind:'transcribe',drama:{title:'<盛夏芬德拉>',platform:'hongguo',workId:'hongguo:1'},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:1});
 handInLineage(db,{id:base.id,lineage:base.lineage,actor:'u3',now:1});
 const swap=handIn(db,{body:{title:'新名字',method:'swap',parent:{scriptId:base.id,version:1},bot:'换梗1',episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:2});
 handInLineage(db,{id:swap.id,lineage:swap.lineage,actor:'u3',now:2});
 const refine=handIn(db,{body:{title:'新名字（精修）',method:'精修',parent:{scriptId:swap.id,version:1},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:3});
 handInLineage(db,{id:refine.id,lineage:refine.lineage,actor:'u3',now:3});
 setTags(db,{id:swap.id,kind:'audience',values:['熟龄女性·家庭婚姻'],actor:'u3',now:3});
 setTags(db,{id:swap.id,kind:'genre',values:['甜宠'],actor:'u3',now:3});
 const found=getScript(db,swap.id),lineageOf=lineageReader(db);
 const page=edit=>scriptBody({base:'/console',script:{...found.script,cpm:null,claim:null},versions:[],version:1,episodes:[],lineage:found.lineage,children:found.children,
  origin:found.originRecord,tags:tagsOf(db,swap.id),facts:lineageOf(swap.id),lineageOf,tagLog:tagLog(db,swap.id),canEdit:edit,csrf:'t',nameOf:id=>id==='u3'?'丙':id,audiences:['熟龄女性·家庭婚姻','女频·古装宅斗']});
 const html=page(true);
 assert.match(html,/<h3>溯源<a href="\/console\/scripts\/2\/lineage">看整张图 →<\/a><\/h3>/);
 assert.match(html,/<a class="nd ext first" href="\/console\/data\?platform=hongguo[^"]*"><span class="dt"><i><\/i><\/span><span class="bx"><b>《&lt;盛夏芬德拉&gt;》 原剧<\/b>/);
 assert.match(html,/<a class="nd" href="\/console\/scripts\/1\?version=1">[^]*?<b>盛夏 v1<\/b><span><span class="tg c-gray">《&lt;盛夏芬德拉&gt;》<\/span>/);
 assert.match(html,/<div class="nd here"><span class="dt"><i><\/i><\/span><span class="bx"><b>新名字（这份）<\/b><span><span class="tg c-gray">《&lt;盛夏芬德拉&gt;》<\/span>/,'a made script has the 来源 of its first version');
 assert.match(html,/<h3>来源<\/h3><div class="kv3"><span>来源<\/span><span><a href="\/console\/data\?platform=hongguo[^"]*"><svg[^]*?<\/svg>《&lt;盛夏芬德拉&gt;》<\/a>/);
 assert.doesNotMatch(html.slice(html.indexOf('id="origin"'),html.indexOf('id="tags"')),/做法|原剧消耗|name="lineage_method"/,'做法 and the drama\'s spend are gone from the 来源 card');
 assert.match(html,/<span>上一版<\/span><span><a href="\/console\/scripts\/1\?version=1">盛夏 v1<\/a><\/span>/);
 assert.match(html,/<span>谁做的<\/span><span>丙 · 换梗1<\/span>/);
 assert.match(html,/<input type="text" name="lineage_parent" value="1@1"/);
 assert.match(html,/<h3>受众与题材<\/h3><div class="aud"><span class="note">风格<\/span><span class="tg c-gray">风格未分<\/span><\/div><div class="aud"><span class="tg aw">熟龄女性·家庭婚姻<\/span><span class="sys">丙<\/span><\/div>/);
 assert.match(html,/常用受众：熟龄女性·家庭婚姻、女频·古装宅斗；也可以直接写别的/);
 assert.match(html,/action="\/console\/scripts\/2\/tags\/undo"/);
 assert.match(html,/甜宠/);
 const readOnly=page(false);
 assert.doesNotMatch(readOnly,/\/tags"|\/tags\/undo|\/tags\/restore|lineage_|drama_name/);
 assert.match(readOnly,/记录/);
 const list=scriptsBody({base:'/console',rows:[],stats:{final:0,episodes:0,chars:0,medianCpm:null,lowDensity:0},filters:{tag:'甜宠'},options:{groups:['一组'],tags:['甜宠'],audiences:[]}});
 assert.match(list,/<option value="甜宠" selected>甜宠<\/option>/);
 assert.match(list,/>清除<\/a>/);
 // The whole family as a graph: the station work, the first version, then each round.
 const family=familyOf(db,refine.id);
 assert.deepEqual(family.nodes.map(node=>[node.id,node.depth,node.parent]),[[base.id,0,null],[swap.id,1,base.id],[refine.id,2,swap.id]]);
 const graph=lineageBody({base:'/console',script:family.nodes[1],family,lineageOf});
 assert.match(graph,/<h1>溯源 · 盛夏<\/h1>/);
 assert.match(graph,/<span class="colh"[^>]*>原剧 \/ 原著<\/span><span class="colh"[^>]*>第一版（来源）<\/span><span class="colh"[^>]*>再做 1 轮<\/span><span class="colh"[^>]*>再做 2 轮<\/span>/);
 assert.match(graph,/<a class="gn here" href="\/console\/scripts\/2"/);
 assert.equal((graph.match(/<path /g)??[]).length,3,'work → first version → 换梗 → 精修');
});

test('a hand-in names 来源 for a first version and 做法 with 上一版 for a made one; the older kind is still read',()=>{
 const db=fresh();originsSchema(db);
 const who={account:'u3',accountName:'丙',group:'一组',holdGroup:'u2',canEditAny:false};
 const hand=(body,now=1)=>handIn(db,{...who,body:{episodes:ep,...body},now});
 assert.throws(()=>hand({title:'无来源'}),{status:400,message:'source_required'});
 assert.throws(()=>hand({title:'无原剧',source:'hongguo_video'}),{status:400,message:'work_required'});
 assert.throws(()=>hand({title:'剧壳',source:'shell'}),{status:400,message:'invalid_source'},'imports are not handed in');
 assert.throws(()=>hand({title:'无上一版',method:'swap'}),{status:400,message:'parent_required'});
 assert.throws(()=>hand({title:'坏做法',method:'换,梗',parent:{scriptId:1,version:1}}),{status:400,message:'invalid_method'});
 const first=hand({title:'盛夏',source:'hongguo_video',work:{platform:'hongguo',workId:'hongguo:7',title:'盛夏芬德拉'}});
 assert.deepEqual(first.lineage,{source:'hongguo_video',method:null});
 assert.equal(first.kind,'transcribe');
 assert.equal(originRecordOf(db,first.id).origin.drama_work_id,'hongguo:7','`work` is stored where `drama` was');
 const novel=hand({title:'小饭馆',source:'fanqie_novel',work:{workId:'fanqie:7276',title:'重生八零小饭馆'}},2);
 assert.deepEqual([novel.kind,originRecordOf(db,novel.id).origin.drama_platform],['adapt','fanqie']);
 // A new 做法 name of Muse's own; the 来源 it sent is not stored, the first version's is used.
 const made=hand({title:'续写版',method:'续写',source:'original',parent:{scriptId:first.id,version:1}},3);
 assert.deepEqual(made.lineage,{source:null,method:'续写'});
 for(const item of [first,novel,made])handInLineage(db,{id:item.id,lineage:item.lineage,actor:'u3',now:4});
 const read=lineageReader(db);
 assert.deepEqual([read(made.id).method.value,read(made.id).origin.source,read(made.id).origin.drama.workId],['续写','hongguo_video','hongguo:7']);
 assert.equal(markOf(db,first.id,'source').by,'u3');
 // A version added to a script needs no 来源 again.
 assert.equal(handIn(db,{...who,body:{title:'盛夏',scriptId:first.id,episodes:ep},now:5}).lineage,null);
 // The older kind: a transcription without a platform is 来源待补; a 换梗 without a parent is 上一版待补.
 const old=hand({title:'旧转写',kind:'transcribe'},6),loose=hand({title:'旧换梗',kind:'swap'},7);
 assert.deepEqual([old.lineage,loose.lineage],[{source:'video',method:null},{source:null,method:'换梗'}]);
 for(const item of [old,loose])handInLineage(db,{id:item.id,lineage:item.lineage,actor:'u3',now:8});
 const again=lineageReader(db);
 assert.deepEqual([again(old.id).pending,again(loose.id).pending,again(first.id).pending],['source','parent',null]);
 assert.deepEqual(listScripts(db,{all:true,pending:true}).rows.map(row=>row.id).sort(),[old.id,loose.id].sort());
});

test('来源, 做法, 上一版 and 原剧 are set like tags: one value, logged and undoable; Muse\'s inference never overrides a person',()=>{
 const db=fresh();originsSchema(db);
 const who={account:'u3',accountName:'丙',group:'一组',canEditAny:true};
 const a=handIn(db,{...who,body:{title:'原',source:'original',episodes:ep},now:1});
 const b=handIn(db,{...who,body:{title:'改',kind:'adapt',episodes:ep},now:2});
 const c=handIn(db,{...who,body:{title:'再改',method:'refine',parent:{scriptId:b.id,version:1},episodes:ep},now:3});
 assert.throws(()=>setTags(db,{id:b.id,kind:'parent',values:`${b.id}@1`,actor:'u2',now:4}),/invalid_parent/,'not itself');
 assert.throws(()=>setTags(db,{id:b.id,kind:'parent',values:`${c.id}@1`,actor:'u2',now:4}),/invalid_parent/,'not a script made from it');
 assert.throws(()=>setTags(db,{id:b.id,kind:'parent',values:`${a.id}@9`,actor:'u2',now:4}),/invalid_parent/,'a stored version');
 assert.throws(()=>setTags(db,{id:b.id,kind:'source',values:'video',actor:'u2',now:4}),/invalid_source/);
 assert.throws(()=>setTags(db,{id:b.id,kind:'work',values:'not a work',actor:'u2',now:4}),/invalid_work/);
 // Muse infers b's 上一版; it is marked and the page says 推测.
 const inferred=setTags(db,{id:b.id,kind:'parent',values:{scriptId:a.id,version:1},actor:'muse-admin',now:5,infer:true});
 assert.ok(inferred.entry);
 assert.deepEqual(lineageReader(db)(b.id).parent,{id:a.id,title:'原',version:1,inferred:true});
 setTags(db,{id:b.id,kind:'method',values:'改编',actor:'muse-admin',now:5,infer:true});
 assert.equal(markOf(db,b.id,'method').inferred,true);
 // A person corrects it; later inferences leave it.
 setTags(db,{id:b.id,kind:'method',values:'换梗',actor:'u2',now:6});
 assert.deepEqual(setTags(db,{id:b.id,kind:'method',values:'改编',actor:'muse-admin',now:7,infer:true}).kept,true);
 assert.deepEqual(markOf(db,b.id,'method'),{value:'换梗',by:'u2',inferred:false});
 // A form sending an unchanged 上一版 does not stop Muse from filling it later.
 setTags(db,{id:a.id,kind:'parent',values:null,actor:'u2',now:8});
 assert.equal(setTags(db,{id:a.id,kind:'work',values:'hongguo:5',actor:'muse-admin',now:9,infer:true}).values[0],'hongguo:5');
 assert.equal(originRecordOf(db,a.id).origin.drama_work_id,'hongguo:5');
 // 撤回 of the inferred 上一版 clears it again.
 const entry=tagLog(db,b.id).find(item=>item.kind==='parent');
 assert.equal(entry.action,'infer');
 undoTagEntry(db,{id:b.id,entry:entry.id,actor:'u2',now:10});
 assert.equal(lineageReader(db)(b.id).parent,null);
});

test('older scripts get 来源 and 做法 from their kind and platform once; what cannot be told is left 待补',()=>{
 const db=fresh();
 const rows=[['folder:a',{title:'红果转写',platform:'hongguo',workId:'hongguo:1',kind:'transcribe'}],['folder:b',{title:'没平台',kind:'transcribe'}],['shell:c',{title:'剧壳',kind:'shell'}],['jubian:d',{title:'剧变',kind:'jubian'}],
  ['web:e',{title:'番茄改编',platform:'fanqie',kind:'adapt'}],['web:f',{title:'换梗',kind:'swap'}],['web:g',{title:'原创',kind:'original'}],['web:h',{title:'不明'}]];
 const ids=rows.map(([scriptKey,meta])=>addVersion(db,{scriptKey,meta:{status:'checking',...meta},episodes:ep,submittedAt:1,source:'folder'}).id);
 originsSchema(db);
 const read=lineageReader(db);
 assert.deepEqual(ids.map(id=>[read(id).source?.value??null,read(id).method?.value??null,read(id).pending]),[
  ['hongguo_video',null,null],['video',null,'source'],['shell',null,null],['jubian',null,null],['fanqie_novel',null,'source'],[null,'换梗','parent'],['original',null,null],[null,null,'source']]);
 assert.equal(markOf(db,ids[0],'source').by,'system');
 assert.ok(tagLog(db,ids[0]).some(entry=>entry.kind==='source'&&entry.action==='migrate'));
 assert.equal(migrateLineage(db,2),0,'once');
 // The old columns stay.
 assert.equal(db.prepare('SELECT kind FROM scripts WHERE id=?').get(ids[5]).kind,'swap');
});
