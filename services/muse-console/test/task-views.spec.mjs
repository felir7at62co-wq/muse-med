import assert from 'node:assert/strict';
import {test} from 'node:test';
import {tasksBody} from '../pages/tasks.mjs';

const rows=[
 {task:{id:1,title:'试拍样片',group:'former',gens:[],episodes:10},stage:{i:1,done:2,total:10},facts:{fen:null},canAssign:true},
 {task:{id:2,title:'已交付样片',gens:[]},stage:{i:4},facts:{fen:null},canAssign:false},
];

function page(view,{link,...state}={},tasks=rows,data={}){
 return tasksBody({
  base:'/console',csrf:'test',today:'2026-12-07',costWord:'花费',nameOf:id=>id,disabledOf:()=>false,
  groups:new Map(),members:new Map(),quota:null,scripts:[],rows:tasks,
  can:{create:true,tags:false,scripts:true},tags:{sets:{sheet:[],rights:[],style:[]},byId:new Map()},
  ...data,state:{view,stage:null,q:'',link:{view:view==='timeline'?null:view,...link},...state},
 });
}

test('unscheduled tasks keep their production stage, including tasks whose group was removed',()=>{
 const timeline=page('timeline');
 assert.match(timeline,/aria-label="待排 0，剧本 1，资产 0，出片 0，交付 1"/);
 assert.match(timeline,/id="t1"[^>]*><span class="stg s1"><i><\/i>剧本<small>2\/10<\/small><\/span><b>试拍样片/);
 assert.match(timeline,/id="t2"><span class="stg s4"><i><\/i>交付<\/span><b>已交付样片/);
 assert.doesNotMatch(page('timeline',{stage:4}),/试拍样片/);
 assert.match(page('table'),/class="pip s1" role="img" aria-label="剧本 2\/10"/);
 assert.match(page('board'),/class="kc hitrow s4" id="t2"/);
});

test('the visible, assignable task opens once, following the view and outside row scroll areas',()=>{
 for(const view of ['timeline','table','board']){
  const html=page(view,{open:1});
  assert.equal(html.match(/<dialog open/g)?.length,1);
  assert.ok(html.indexOf('<div class="task-overlay">')>html.lastIndexOf('id="t2"'));
  assert.match(html,/<dialog open class="pop" aria-label="分派 试拍样片">/);
  assert.match(html,/<form method="post" action="\/console\/tasks\/1">/);
  assert.doesNotMatch(page(view,{open:2}),/<dialog open/);
  assert.doesNotMatch(page(view,{open:1,q:'另一部'}),/<dialog open/);
 }
});

test('people and candidate views keep their own controls and can open the create form',()=>{
 for(const view of ['people','candidates']){
  assert.doesNotMatch(page(view,{open:1}),/<dialog open/);
  assert.match(page(view,{new:true}),/<dialog open class="pop" aria-label="新建">/);
 }
});

const sheetTags=[{id:1,name:'短剧原表',color:'blue'},{id:2,name:'推文原表',color:'rose'}];
const names=new Map([
 ['editor','制作编辑秦小枝'],['g1','后期一徐安'],['g2','后期二沈禾'],['g3','后期三林雨'],
 ['g4','后期四顾山'],['g5','后期五程雪'],['asset','资产师王<仲>'],['p2','剪辑刘远'],
]);
const data={
 tags:{sets:{sheet:sheetTags,rights:[],style:[]},byId:new Map(sheetTags.map(tag=>[tag.id,tag]))},
 groups:new Map([['maker-one','海棠制作组'],['maker-two','原野制作组']]),
 nameOf:id=>names.get(id)??id,
 scripts:[{id:61,title:'试行剧本初版'}],
};
function task(id,title,fields={},options={}){
 return {task:{id,title,version:3,gens:[],...fields},stage:{i:1},facts:{fen:null},canAssign:true,...options};
}
const late=task(11,'黎明回声',{
 start:'2026-12-01',due:'2026-12-03',week:'2026-12-14',sheet:1,group:'maker-one',
 editor:'editor',gens:['g1','g2','g3','g4','g5'],asset:'asset',script:61,
},{facts:{fen:null,script:{id:61,title:'试行剧本初版'},projectSeen:true,projectName:'黎明回声'}});
const tomorrow=task(12,'布景联稿',{
 start:'2026-12-07',due:'2026-12-08',sheet:2,group:'maker-two',editor:'p2',
});
const undated=task(13,'未排日期样片',{sheet:2,week:'2026-12-21'});
const today=task(14,'当日到期样片',{start:'2026-12-07',due:'2026-12-07',sheet:1});
const finished=task(15,'存档样片',{start:'2026-12-02',due:'2026-12-03',sheet:2,delivered:true},
 {stage:{i:4},canAssign:false});

const groupHeaders={
 timeline:/<div class="tlr gh"><span class="tll">(?:<span[^>]*>[^<]*<\/span>)?<b>([^<]+)<\/b>/g,
 table:/<div class="wkh"><b>([^<]+)<\/b>/g,
 board:/<div class="task-board-section">([^<]+)<\/div>/g,
 people:/<section aria-label="([^"]+)"><div class="task-board-section">/g,
};

test('all task data views group by actual opening week and offer the same source and crew groups',()=>{
 const tasks=[tomorrow,undated,late];
 for(const [view,pattern] of Object.entries(groupHeaders)){
  const labels=html=>[...html.matchAll(pattern)].map(match=>match[1]);
  const defaultPage=page(view,{},tasks,data);
  assert.match(defaultPage,/<select[^>]*name="grouping"[^>]*aria-label="分组方式"/,view);
  assert.match(defaultPage,/<option value="week" selected>按开工周<\/option>/,view);
  assert.deepEqual(labels(defaultPage),['12月第一周','12月第二周','未填开工时间'],view);
  const sheets=page(view,{grouping:'sheet',link:{grouping:'sheet'}},tasks,data);
  assert.match(sheets,/<option value="sheet" selected>按原表<\/option>/,view);
  assert.deepEqual(labels(sheets),['短剧原表','推文原表'],view);
  const groups=page(view,{grouping:'group',link:{grouping:'group'}},tasks,data);
  assert.match(groups,/<option value="group" selected>按制作组<\/option>/,view);
  assert.deepEqual(labels(groups),['海棠制作组','原野制作组','未分组'],view);
 }
 assert.doesNotMatch(page('candidates',{},[],data),/<select[^>]*name="grouping"/);
});

test('timeline, table and board layouts show full crew names, including beyond the fourth assignment',()=>{
 for(const view of ['timeline','table','board']){
  const html=page(view,{},[late],data);
  for(const name of ['制作编辑秦小枝','后期一徐安','后期二沈禾','后期三林雨','后期四顾山','后期五程雪','资产师王&lt;仲&gt;']){
   assert.ok(html.includes(name),view+' '+name);
  }
  assert.doesNotMatch(html,/资产师王<仲>/,view);
 }
});

test('a search matches every visible sheet while preserving title highlights and assignment permissions',()=>{
 const html=page('table',{sheet:1,q:'联稿',link:{sheet:1,q:'联稿'}},[late,tomorrow],data);
 assert.match(html,/<p class="note" role="status">共找到 1 部<\/p>/);
 assert.match(html,/<a[^>]*data-task-title[^>]*href="[^"]*open=12#t12">布景<mark>联稿<\/mark><\/a>/);
 assert.doesNotMatch(html,/id="t11"/);
 assert.doesNotMatch(page('table',{sheet:1},[late,tomorrow],data),/id="t12"/);
 for(const view of ['timeline','table','board']){
  const html=page(view,{},[late,finished],data);
  assert.match(html,/<a[^>]*data-task-title[^>]*href="[^"]*open=11#t11">黎明回声<\/a>/,view);
  assert.doesNotMatch(html,/href="[^"]*open=15#t15"/,view);
  assert.doesNotMatch(html,/<a[^>]*>存档样片<\/a>/,view);
 }
});

test('the task dialog links authorized scripts to the existing reader and download routes',()=>{
 const html=page('table',{open:11},[late],data);
 const dialog=html.slice(html.indexOf('<dialog open'));
 assert.match(dialog,/href="\/console\/scripts\/61(?:[?#][^"]*)?"/);
 assert.match(dialog,/href="\/console\/scripts\/61\/download(?:[?][^"]*)?"/);
 assert.doesNotMatch(page('table',{open:11},[late],{...data,can:{create:true,tags:false,scripts:false}}),
  /href="\/console\/scripts\/61/);
});

test('overdue, today, tomorrow and delivered labels agree between the timeline, table and board',()=>{
 const tasks=[late,today,tomorrow,finished];
 for(const view of ['timeline','table','board']){
  const html=page(view,{},tasks,data);
  assert.match(html,/<span class="sl">逾期<\/span><span class="sv bad">1<\/span>/,view);
  assert.match(html,/<span class="sl">今明两天交<\/span><span class="sv warn">2<\/span>/,view);
  assert.match(html,/<(?:span|time) class="chipd bad"[^>]*>拖 4 天<\/(?:span|time)>/,view);
  assert.match(html,/<(?:span|time) class="chipd warn"[^>]*>今天交<\/(?:span|time)>/,view);
  assert.match(html,/<(?:span|time) class="chipd warn"[^>]*>明天交<\/(?:span|time)>/,view);
  assert.match(html,/<(?:span|time) class="chipd ok"[^>]*>已交付<\/(?:span|time)>/,view);
  const overdue=page(view,{alert:'late'},tasks,data);
  for(const id of [14,12,15])assert.doesNotMatch(overdue,new RegExp('id="t'+id+'"'),view);
  assert.match(overdue,/id="t11"/,view);
 }
});

test('timeline rows can show a known due date without inventing a start date',()=>{
 const dueOnly=task(16,'只填交付日',{due:'2026-12-07'});
 const delivered=task(17,'未填日期的交付',{delivered:true},{stage:{i:4}});
 const html=page('timeline',{},[dueOnly,delivered],data);
 assert.match(html,/<b>未填开工时间<\/b>/);
 assert.match(html,/<time datetime="2026-12-07">交付 2026\/12\/07<\/time><b>剧本<\/b><span class="chipd warn"[^>]*>今天交<\/span>/);
 assert.match(html,/<b>未填日期的交付<\/b><span class="chipd ok"[^>]*>已交付<\/span>/);
 assert.doesNotMatch(html,/<span class="gb\b/);
});
