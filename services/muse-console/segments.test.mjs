import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {loadSegments,guessSegment,formOf,segmentLabel} from './segments.mjs';
import {scriptsSchema,handIn,listScripts,libraryFilters} from './scripts.mjs';
import {originsSchema,guessAll,applyStationWork,segmentOf,setTags,handInTags,tagLog} from './script-origins.mjs';
import {audienceOf,buildCandidates,libraryRows} from './candidates.mjs';

const segments=loadSegments();
const ep=[{order:1,title:'第1集',content:'正文'}];
const fresh=()=>{const db=new DatabaseSync(':memory:');scriptsSchema(db);originsSchema(db);return db;};
const hand=(db,title,platform='hongguo')=>handIn(db,{body:{title,kind:'transcribe',drama:{title,platform},episodes:ep},account:'u3',accountName:'丙',group:'一组',canEditAny:false,now:1}).id;

test('the bundled file has the five draft groups, the main three first; a file on its own path renames them',()=>{
 assert.deepEqual(segments.segments.map(item=>[item.id,item.main]),[['甲',true],['乙',true],['丙',true],['丁',false],['戊',false]]);
 assert.equal(segments.undecided,'未定');
 const dir=mkdtempSync(join(tmpdir(),'segments-'));
 try{
  writeFileSync(join(dir,'s.json'),JSON.stringify({version:'x',segments:[{id:'A',name:'婆媳',main:true,words:['婆婆']}]}));
  const other=loadSegments(join(dir,'s.json'));
  assert.equal(segmentLabel(other,'A'),'A 婆媳');
  assert.equal(segmentLabel(other,'甲'),'甲','an id the file no longer has shows as itself');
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

test('the library guesses 受众分组 as the system, a person\'s choice holds, and the list filters by it',()=>{
 const db=fresh();
 const a=hand(db,'我女儿的月子，谁也别想抢'),b=hand(db,'挖矿三年终归家'),c=hand(db,'无名剧');
 guessAll(db,2,segments);
 assert.deepEqual(segmentOf(db,a),{segment:'甲',by:'system'});
 assert.deepEqual(segmentOf(db,b),{segment:'丙',by:'system'});
 assert.deepEqual(segmentOf(db,c),{segment:null,by:null});
 // A Hongguo work's own tags reach it when its page reads the station.
 applyStationWork(db,{id:c,work:{platform:'hongguo',tags:['女频','宫斗宅斗'],topics:[],category:'古言',metrics:[]},now:3,segments});
 assert.deepEqual(segmentOf(db,c),{segment:'戊',by:'system'});
 setTags(db,{id:a,kind:'segment',values:'乙',actor:'u2',now:4});
 guessAll(db,5,segments);
 assert.deepEqual(segmentOf(db,a),{segment:'乙',by:'person'},'the system leaves a person\'s choice');
 assert.throws(()=>setTags(db,{id:a,kind:'segment',values:['甲','乙'],actor:'u2',now:6}),/invalid_segment/);
 handInTags(db,{id:b,tags:{segment:'丁'},actor:'u3',now:7});
 assert.deepEqual(segmentOf(db,b),{segment:'丁',by:'person'},'a hand-in writes over a guess');
 assert.ok(tagLog(db,a).some(entry=>entry.kind==='segment'&&entry.canUndo));
 const ids=filter=>listScripts(db,{all:true,...filter}).rows.map(row=>row.id).sort();
 assert.deepEqual(ids({segment:'乙'}),[a]);
 assert.deepEqual(ids({segment:'unset'}),[]);
 assert.equal(listScripts(db,{all:true}).rows.find(row=>row.id===c).segment,'戊');
 assert.equal(libraryFilters(new URLSearchParams('segment=甲')).segment,'甲');
});

test('a candidate takes a person\'s group from the library, else the system\'s guess with its evidence, else 未定',()=>{
 const base={id:9,segment:'乙',segmentBy:'person'};
 assert.deepEqual(audienceOf(segments,{title:'婆婆来了',tags:[],platform:'红果',base}),
  {audience_segment:'乙',audience_source:'person',audience_evidence:[{kind:'管理台标签',value:'乙 熟龄女性 · 长辈归来',source:'剧本库 #9',observedAt:null}]});
 assert.deepEqual(audienceOf(segments,{title:'婆婆来了',tags:['离婚'],platform:'红果',observedAt:'2026-11-30T00:00:00Z'}),
  {audience_segment:'甲',audience_source:'system',audience_evidence:[{kind:'平台标签',value:'婆婆、离婚',source:'红果',observedAt:'2026-11-30T00:00:00Z'}]});
 assert.deepEqual(audienceOf(segments,{title:'星际',tags:[],platform:'红果'}),{audience_segment:'未定',audience_source:'system',audience_evidence:[]});
 const db=fresh();const id=hand(db,'挖矿三年终归家');guessAll(db,2,segments);
 const {rows}=buildCandidates({now:Date.now(),segments,library:libraryRows(db,{heat:new Map([['挖矿三年终归家',4]])}),spend:null,douyin:null,
  hits:[{work:{id:'w',title:'闪婚后豪门总裁追妻',tags:['3D漫剧'],observedAt:'2026-11-30T00:00:00Z'},evaluation:null}],books:[]});
 const a=rows.find(row=>row.line==='A'),c=rows.find(row=>row.line==='C');
 assert.equal(a.data.audience_segment,'丁');
 assert.deepEqual([a.data.form,a.data.form_note,a.data.spend_split,a.data.spend_split_note],['漫剧','收藏虚高',null,'消耗数据里没有']);
 assert.equal(c.data.scriptId,id);
 assert.equal(c.data.audience_segment,'丙');
});
