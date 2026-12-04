import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {loadSegments,guessSegment,formOf} from './segments.mjs';
import {scriptsSchema,handIn,listScripts,libraryFilters} from './scripts.mjs';
import {originsSchema,guessAll,applyStationWork,setTags,handInTags,tagLog,tagsOf,audienceName,migrateSegments} from './script-origins.mjs';
import {audienceOf,buildCandidates,libraryRows} from './candidates.mjs';

const segments=loadSegments();
const ep=[{order:1,title:'第1集',content:'正文'}];
const fresh=()=>{const db=new DatabaseSync(':memory:');scriptsSchema(db);originsSchema(db);return db;};
const hand=(db,title,platform='hongguo')=>handIn(db,{body:{title,kind:'transcribe',drama:{title,platform},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:1}).id;

test('the bundled file has the five draft 受众, the main three first; a file on its own path renames them',()=>{
 assert.deepEqual(segments.segments.map(item=>[item.name,item.main]),[['熟龄女性·家庭婚姻',true],['熟龄女性·长辈归来',true],['熟龄男性·年代致富',true],['全年龄·甜宠豪门',false],['女频·古装宅斗',false]]);
 assert.equal(segments.undecided,'未定');
 const dir=mkdtempSync(join(tmpdir(),'segments-'));
 try{
  writeFileSync(join(dir,'s.json'),JSON.stringify({version:'x',segments:[{id:'A',name:'婆媳',main:true,words:['婆婆']}]}));
  const other=loadSegments(join(dir,'s.json'));
  assert.equal(audienceName(other,'A'),'婆媳','an id an earlier build stored reads as its name');
  assert.equal(audienceName(other,'甲'),'甲','an id the file no longer has shows as itself');
  assert.equal(audienceName(other,'都市白领'),'都市白领','any other 受众 text is itself');
  writeFileSync(join(dir,'bad.json'),JSON.stringify({segments:[{id:'A',name:'x',words:[]},{id:'A',name:'y',words:[]}]}));
  assert.throws(()=>loadSegments(join(dir,'bad.json')),/each segment needs its own short id/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('a drama is placed by the words in its title and tags, a 男频 or 女频 tag tipping a tie, and nothing found is no guess',()=>{
 assert.equal(guessSegment(segments,{title:'一场追尾，撕开假面婚姻'}).segment,'甲');
 assert.equal(guessSegment(segments,{title:'十八岁太奶奶驾到，重整家族荣耀'}).segment,'乙');
 assert.equal(guessSegment(segments,{title:'分家住破屋，我赶山带妻女吃肉',tags:['年代','种田']}).segment,'丙');
 assert.equal(guessSegment(segments,{title:'隐婚五年离开后他悔疯了'}).segment,'丁');
 assert.equal(guessSegment(segments,{title:'千金谋',tags:['宫斗宅斗']}).segment,'戊');
 // 打脸 counts for 甲, 致富 for 丙: one each, and 男频 tips it to 丙.
 assert.equal(guessSegment(segments,{title:'打脸致富',tags:['男频']}).segment,'丙');
 assert.deepEqual(guessSegment(segments,{title:'打脸致富'}).segment,'甲','a tie goes to the group listed first');
 assert.equal(guessSegment(segments,{title:'星际机甲'}),null);
 assert.deepEqual(formOf(['3D漫剧']),{form:'漫剧',note:'收藏虚高'});
 assert.deepEqual(formOf(['AI仿真人']),{form:'AI 仿真人',note:null});
 assert.equal(formOf(['都市']),null);
});

test('the library guesses 受众 by name as the system, a person\'s 受众 holds, and the list filters by it',()=>{
 const db=fresh();
 const a=hand(db,'我女儿的月子，谁也别想抢'),b=hand(db,'挖矿三年终归家'),c=hand(db,'无名剧');
 guessAll(db,2,segments);
 const audience=id=>tagsOf(db,id).audience.map(tag=>[tag.value,tag.by]);
 assert.deepEqual(audience(a),[['熟龄女性·家庭婚姻','system']]);
 assert.deepEqual(audience(b),[['熟龄男性·年代致富','system']]);
 assert.deepEqual(audience(c),[],'no word and a platform with no 受众 of its own is no guess');
 // A Hongguo work's own tags reach it when its page reads the station.
 applyStationWork(db,{id:c,work:{platform:'hongguo',tags:['女频','宫斗宅斗'],topics:[],category:'古言',metrics:[]},now:3,segments});
 assert.deepEqual(audience(c),[['女频·古装宅斗','system']]);
 setTags(db,{id:a,kind:'audience',values:['都市白领'],actor:'u2',now:4});
 guessAll(db,5,segments);
 assert.deepEqual(audience(a),[['都市白领','u2']],'the system leaves a person\'s 受众, any text');
 assert.throws(()=>setTags(db,{id:a,kind:'segment',values:'甲',actor:'u2',now:6}),/invalid_kind/,'the old 受众分组 is no longer written');
 // An older Muse still sends 受众分组: it becomes the 受众 by its name, in front.
 handInTags(db,{id:b,tags:{segment:'丁',audience:['下沉']},actor:'u3',now:7,segments});
 assert.deepEqual(audience(b).map(([value])=>value),['全年龄·甜宠豪门','下沉']);
 const ids=filter=>listScripts(db,{all:true,...filter}).rows.map(row=>row.id).sort();
 assert.deepEqual(ids({audience:'都市白领'}),[a]);
 assert.deepEqual(ids({audience:'unset'}),[]);
 assert.deepEqual(listScripts(db,{all:true}).rows.find(row=>row.id===c).tags.audience.map(tag=>tag.value),['女频·古装宅斗']);
 assert.equal(libraryFilters(new URLSearchParams('segment=甲'),segments).audience,'熟龄女性·家庭婚姻','an older segment filter reads as the 受众 it became');
 assert.equal(libraryFilters(new URLSearchParams('segment=unset'),segments).audience,'unset');
 assert.ok(tagLog(db,a).some(entry=>entry.kind==='audience'&&entry.canUndo));
});

test('a 受众分组 a person or a hand-in chose moves into 受众 by name once; the old row stays',()=>{
 const db=fresh();
 const a=hand(db,'甲剧'),b=hand(db,'乙剧');
 // What an earlier build stored: a person's group on a, the system's on b.
 db.prepare("INSERT INTO script_tags(script_id,kind,value,by,at) VALUES(?,'segment','乙','u2',1),(?,'segment','丙','system',1)").run(a,b);
 db.prepare("INSERT INTO script_tag_locks(script_id,kind) VALUES(?,'segment')").run(a);
 assert.equal(migrateSegments(db,2,segments),1);
 assert.deepEqual(tagsOf(db,a).audience.map(tag=>[tag.value,tag.by]),[['熟龄女性·长辈归来','u2']]);
 assert.deepEqual(tagsOf(db,b).audience,[],'a system group is left to guessAll');
 setTags(db,{id:a,kind:'audience',values:[],actor:'u2',now:3});
 assert.equal(migrateSegments(db,4,segments),0,'a 受众 a person cleared is not filled again');
 assert.equal(db.prepare("SELECT COUNT(*) n FROM script_tags WHERE kind='segment'").get().n,2);
});

test('a candidate takes a person\'s 受众 from the library, else the system\'s guess with its evidence, else 未定; all by name',()=>{
 const base={id:9,segment:'熟龄女性·长辈归来',segmentBy:'person'};
 assert.deepEqual(audienceOf(segments,{title:'婆婆来了',tags:[],platform:'红果',base}),
  {audience_segment:'熟龄女性·长辈归来',audience_source:'person',audience_evidence:[{kind:'管理台受众',value:'熟龄女性·长辈归来',source:'剧本库 #9',observedAt:null}]});
 assert.equal(audienceOf(segments,{title:'x',tags:[],platform:'红果',base:{id:9,segment:'乙',segmentBy:'person'}}).audience_segment,'熟龄女性·长辈归来','an id from before 11-30 reads as its name');
 assert.deepEqual(audienceOf(segments,{title:'婆婆来了',tags:['离婚'],platform:'红果',observedAt:'2026-11-30T00:00:00Z'}),
  {audience_segment:'熟龄女性·家庭婚姻',audience_source:'system',audience_evidence:[{kind:'平台标签',value:'婆婆、离婚',source:'红果',observedAt:'2026-11-30T00:00:00Z'}]});
 assert.deepEqual(audienceOf(segments,{title:'星际',tags:[],platform:'红果'}),{audience_segment:'未定',audience_source:'system',audience_evidence:[]});
 const db=fresh();const id=hand(db,'挖矿三年终归家');guessAll(db,2,segments);
 const {rows}=buildCandidates({perLine:30,now:Date.now(),segments,library:libraryRows(db,{heat:new Map([['挖矿三年终归家',4]])}),spend:null,douyin:null,
  hits:[{work:{id:'w',title:'闪婚后豪门总裁追妻',tags:['3D漫剧'],observedAt:'2026-11-30T00:00:00Z'},evaluation:null}],books:[]});
 const a=rows.find(row=>row.line==='A'),c=rows.find(row=>row.line==='C');
 assert.equal(a.data.audience_segment,'全年龄·甜宠豪门');
 assert.deepEqual([a.data.form,a.data.form_note,a.data.spend_split,a.data.spend_split_note],['漫剧','收藏虚高',null,'消耗数据里没有']);
 assert.equal(c.data.scriptId,id);
 assert.equal(c.data.audience_segment,'熟龄男性·年代致富');
});
