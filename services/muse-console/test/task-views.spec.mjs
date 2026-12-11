import assert from 'node:assert/strict';
import {test} from 'node:test';
import {cellChangeText,TASK_COLUMNS,taskRowHtml,tasksBody} from '../pages/tasks.mjs';

const rows=[
 {task:{id:1,title:'试拍样片',group:'former',gens:[],rights:[],episodes:10,version:1},stage:{i:1,done:2,total:10},facts:{fen:null},canAssign:true},
 {task:{id:2,title:'已交付样片',gens:[],rights:[],version:1},stage:{i:4},facts:{fen:null},canAssign:false},
];

function page({link,...state}={},tasks=rows,data={}){
 return tasksBody({
  base:'/console',csrf:'test',today:'2026-12-07',costWord:'花费',nameOf:id=>id,disabledOf:()=>false,
  groups:new Map(),members:new Map(),scripts:[],rows:tasks,
  can:{create:true,tags:false,scripts:true},tags:{sets:{sheet:[],rights:[],style:[]},byId:new Map()},
  ...data,state:{stage:null,q:'',link:{...link},...state},
 });
}
const rowOf=(html,id)=>html.match(new RegExp(`<tr id="t${id}"[\\s\\S]*?</tr>`))?.[0]??'';

test('one table: the Feishu columns in order, 项目 after 进度, and no views, number cards or timeline',()=>{
 const html=page();
 const heads=[...html.matchAll(/<th class="c-[a-z]+(?: sys)?" scope="col">([^<]+)<\/th>/g)].map(match=>match[1]);
 assert.deepEqual(heads,['剧名','进度','项目','审核改名','原剧参考','小说版权','制作周','编辑','剧本','改剧本','剧集','开工','交付',
  '生成','资产师','组别','资产','风格','花费','备注']);
 assert.equal(heads.length,TASK_COLUMNS.length);
 assert.equal(html.match(/<table class="tt">/g)?.length,1);
 for(const gone of [/name="view"/,/时间线/,/看板/,/人手/,/class="sv /,/timeline\.js/])assert.doesNotMatch(html,gone);
 assert.match(html,/<p class="tt-foot">2 部<\/p>/);
 assert.match(html,/<a class="po" href="\/console\/tasks\?new=1">空白一行<\/a><a class="po" href="\/console\/scripts\?upload=tasks#upload">上传剧本<\/a><\/div><\/details>/);
 assert.doesNotMatch(page({},rows,{can:{create:false,tags:false,scripts:true}}),/新增一行/);
});

test('progress is worked out by the system, including tasks whose group was removed, and only 交付 is ticked',()=>{
 const html=page();
 assert.match(rowOf(html,1),/<td class="c-stage sys" data-f="delivered" data-k="delivered" data-v="" tabindex="-1"><span class="stg s1"><i><\/i>剧本<small>2\/10<\/small><\/span><\/td>/);
 assert.match(rowOf(html,2),/<td class="c-stage sys"><span class="stg s4"><i><\/i>交付<\/span><\/td>/);
 assert.doesNotMatch(page({stage:4}),/试拍样片/);
 assert.match(page({stage:4}),/已交付样片/);
});

test('rows the viewer may change open their cells to editing; 组别 only for a viewer of every group',()=>{
 const html=page();
 const mine=rowOf(html,1),done=rowOf(html,2);
 for(const field of ['title','rename','novel','rights','week','editor','script','episodes','start','due','gens','asset','style','note']){
  assert.match(mine,new RegExp(`data-f="${field}"`),field);
 }
 for(const field of ['group','project','draft','assets','cost'])assert.doesNotMatch(mine,new RegExp(`data-f="${field}"`),field);
 assert.doesNotMatch(done,/data-f=/);
 assert.match(rowOf(page({},rows,{can:{create:true,tags:false,scripts:true,allGroups:true}}),1),/data-f="group" data-k="group" data-v="former"/);
 assert.match(html,/<script type="application\/json" id="tt-data">/);
 assert.doesNotMatch(page({},[rows[1]],{can:{create:false,tags:false,scripts:true}}),/id="tt-data"/);
});

test('the visible, assignable task opens once, after the table',()=>{
 const html=page({open:1});
 assert.equal(html.match(/<dialog open/g)?.length,1);
 assert.ok(html.indexOf('<div class="task-overlay">')>html.lastIndexOf('id="t2"'));
 assert.match(html,/<dialog open class="pop" aria-label="分派 试拍样片">/);
 assert.match(html,/<form method="post" action="\/console\/tasks\/1">/);
 assert.match(html,/<tr id="t1" data-id="1" data-version="1" data-group="former" class="lit">/);
 assert.doesNotMatch(page({open:2}),/<dialog open/);
 assert.doesNotMatch(page({open:1,q:'另一部'}),/<dialog open/);
 assert.match(page({new:true}),/<dialog open class="pop" aria-label="新建">/);
});

test('候选 has no place on the page (owner 12-11, archived)',()=>{
 const html=page({view:'candidates'});
 assert.match(html,/<h1>任务表<\/h1>/);
 assert.match(html,/<table class="tt">/);
 assert.doesNotMatch(html,/候选|candidates/);
});

const sheetTags=[{id:1,name:'短剧原表',color:'blue'},{id:2,name:'推文原表',color:'rose'}];
const rightsTags=[{id:7,name:'女频',color:'rose'},{id:8,name:'不上抖端',color:'red'}];
const names=new Map([
 ['editor','制作编辑秦小枝'],['g1','后期一徐安'],['g2','后期二沈禾'],['g3','后期三林雨'],
 ['g4','后期四顾山'],['g5','后期五程雪'],['asset','资产师王<仲>'],['p2','剪辑刘远'],
]);
const data={
 tags:{sets:{sheet:sheetTags,rights:rightsTags,style:[]},byId:new Map([...sheetTags,...rightsTags].map(tag=>[tag.id,tag]))},
 groups:new Map([['maker-one','海棠制作组'],['maker-two','原野制作组']]),
 nameOf:id=>names.get(id)??id,
 scripts:[{id:61,title:'试行剧本初版'}],
};
function task(id,title,fields={},options={}){
 return {task:{id,title,version:3,gens:[],rights:[],...fields},stage:{i:1},facts:{fen:null},canAssign:true,...options};
}
const late=task(11,'黎明回声',{
 start:'2026-12-01',due:'2026-12-03',week:'2026-12-14',sheet:1,group:'maker-one',rights:[7,8],
 editor:'editor',gens:['g1','g2','g3','g4','g5'],asset:'asset',script:61,
},{facts:{fen:12345,script:{id:61,title:'试行剧本初版'},draft:{id:62,title:'试行剧本·改编',kind:'adapt'},projectSeen:true,projectName:'黎明回声',projectOpen:true,projectMade:true,assets:3}});
const tomorrow=task(12,'布景联稿',{
 start:'2026-12-07',due:'2026-12-08',sheet:2,group:'maker-two',editor:'p2',
},{facts:{fen:null,projectName:'布景联稿'}});
const undated=task(13,'未排日期样片',{sheet:2,week:'2026-12-21'});
const today=task(14,'当日到期样片',{start:'2026-12-07',due:'2026-12-07',sheet:1});
const finished=task(15,'存档样片',{start:'2026-12-02',due:'2026-12-03',sheet:2,delivered:true},
 {stage:{i:4},canAssign:false});

const sectionLabels=html=>[...html.matchAll(/<tr class="gh"><th colspan="21" scope="rowgroup"><span>([^<]*(?:<span class="stg s\d"><i><\/i>[^<]+<\/span>)?)<small>(\d+) 部<\/small>/g)]
 .map(match=>match[1].replace(/<[^>]+>/g,'')+' '+match[2]);

test('the table is one section until a grouping is picked from 分组',()=>{
 const tasks=[tomorrow,undated,late];
 assert.deepEqual(sectionLabels(page({},tasks,data)),[]);
 assert.match(page({},tasks,data),/<summary>[\s\S]{0,400}<span>分组<\/span><\/summary>/);
 assert.deepEqual(sectionLabels(page({grouping:'week'},tasks,data)),['12月第一周 1','12月第二周 1','未填开工时间 1']);
 assert.deepEqual(sectionLabels(page({grouping:'sheet'},tasks,data)),['短剧原表 1','推文原表 2']);
 assert.deepEqual(sectionLabels(page({grouping:'group'},tasks,data)),['海棠制作组 1','原野制作组 1','未分组 1']);
 assert.deepEqual(sectionLabels(page({grouping:'editor'},tasks,data)),['剪辑刘远 1','制作编辑秦小枝 1','没有编辑 1']);
 assert.deepEqual(sectionLabels(page({grouping:'stage'},[...tasks,finished],data)),['剧本 3','交付 1']);
 const grouped=page({grouping:'stage',link:{grouping:'stage'}},tasks,data);
 assert.match(grouped,/<span>按进度<\/span><\/summary>/);
 assert.match(grouped,/<a class="po" href="\/console\/tasks" ><span class="ck"><\/span>不分组<\/a>|<a class="po" href="\/console\/tasks"><span class="ck"><\/span>不分组<\/a>/);
 const numbers=[...page({grouping:'sheet'},tasks,data).matchAll(/<span class="no">(\d+)<\/span>/g)].map(match=>match[1]);
 assert.deepEqual(numbers,['1','2','3']);
});

test('rows show full crew names, every 小说版权 tag, the newest draft and the project, escaped',()=>{
 const html=rowOf(page({},[late],data),11);
 for(const name of ['制作编辑秦小枝','后期一徐安','后期二沈禾','后期三林雨','后期四顾山','后期五程雪','资产师王&lt;仲&gt;']){
  assert.ok(html.includes(name),name);
 }
 assert.doesNotMatch(html,/资产师王<仲>/);
 assert.match(html,/<td class="c-rights" data-f="rights" data-k="tags" data-v="\[7,8\]" tabindex="-1"><span class="tg c-rose">女频<\/span><span class="tg c-red">不上抖端<\/span><\/td>/);
 assert.match(html,/<td class="c-draft sys"><a class="tl" href="\/console\/scripts\/62" title="试行剧本·改编">[\s\S]*试行剧本·改编<\/span><\/a><\/td>/);
 assert.match(html,/<td class="c-script"[^>]*><a class="tl" href="\/console\/scripts\/61"/);
 assert.match(html,/<td class="c-project"><a class="tl" href="\/console\/project\?p=%E9%BB%8E%E6%98%8E%E5%9B%9E%E5%A3%B0">[\s\S]*打开<\/span><\/a><\/td>/);
 assert.match(html,/<td class="c-assets sys"><a class="tl" href="\/console\/assets\?p=[^"]+">3 张<\/a><\/td>/);
 assert.match(html,/<td class="c-cost sys num">¥123\.45<\/td>/);
 assert.match(html,/<td class="c-week"[^>]*>12月第三周<\/td>/);
 const fresh=rowOf(page({},[tomorrow],data),12);
 assert.match(fresh,/<form class="pj" method="post" action="\/console\/projects\/new"><input type="hidden" name="csrf" value="test"><input type="hidden" name="name" value="布景联稿"><button class="tb" type="submit">[\s\S]*建项目<\/button><\/form>/);
 assert.match(fresh,/<td class="c-draft sys"><\/td>/);
});

test('a search looks across every sheet and highlights, while sheets and filters narrow the rows',()=>{
 const html=page({sheet:1,q:'联稿'},[late,tomorrow],data);
 assert.match(html,/<p class="tt-foot">共找到 1 部<\/p>/);
 assert.match(rowOf(html,12),/<td class="c-title"[^>]*>布景<mark>联稿<\/mark><\/td>/);
 assert.doesNotMatch(html,/id="t11"/);
 assert.doesNotMatch(page({sheet:1},[late,tomorrow],data),/id="t12"/);
 assert.match(page({rights:8},[late,tomorrow],data),/id="t11"/);
 assert.doesNotMatch(page({rights:8},[late,tomorrow],data),/id="t12"/);
 const both=page({},[late,finished],data);
 assert.match(both,/href="[^"]*open=11#t11">(?:<svg[\s\S]*?<\/svg>)?展开这一行<\/a>/);
 assert.doesNotMatch(both,/open=15#t15/);
});

test('the row menu says what deleting does to its drama',()=>{
 const word=fields=>rowOf(page({},[task(21,'某剧',fields)],data),21).match(/<button class="po dz" type="submit">(?:<svg[\s\S]*?<\/svg>)?([^<]+)<\/button>/)?.[1];
 assert.equal(word({}),'删除');
 assert.equal(word({script:61,via:'upload'}),'删除这一行和它的剧本');
 assert.equal(word({script:61,via:'library'}),'不做了，放回剧本库');
 assert.equal(word({script:61}),'不做了，放回剧本库');
 assert.match(page({open:21},[task(21,'某剧',{script:61})],data),/<button class="btn ghost sm danger" type="submit">[\s\S]{0,300}不做了，放回剧本库<\/button>/);
});

test('the task dialog links authorized scripts to the existing reader and download routes',()=>{
 const html=page({open:11},[late],data);
 const dialog=html.slice(html.indexOf('<dialog open'));
 assert.match(dialog,/href="\/console\/scripts\/61(?:[?#][^"]*)?"/);
 assert.match(dialog,/href="\/console\/scripts\/61\/download(?:[?][^"]*)?"/);
 assert.match(dialog,/<span>小说版权<\/span>[\s\S]*?type="checkbox" name="rights" value="7" checked/);
 assert.doesNotMatch(page({open:11},[late],{...data,can:{create:true,tags:false,scripts:false}}).slice(html.indexOf('<dialog open')),
  /href="\/console\/scripts\/61/);
});

test('late delivery dates stand out, and 到期 narrows to the late or the due today and tomorrow',()=>{
 const tasks=[late,today,tomorrow,finished];
 const html=page({},tasks,data);
 assert.match(rowOf(html,11),/<span class="late"><time datetime="2026-12-03">12\/03<\/time><\/span>/);
 assert.doesNotMatch(rowOf(html,14),/class="late"/);
 assert.doesNotMatch(rowOf(html,15),/class="late"/);
 const ids=state=>[...page(state,tasks,data).matchAll(/<tr id="t(\d+)"/g)].map(match=>Number(match[1]));
 assert.deepEqual(ids({alert:'late'}),[11]);
 assert.deepEqual(ids({alert:'soon'}).sort(),[12,14]);
 assert.deepEqual(ids({}),[15,14,12,11]);
 assert.deepEqual(ids({sort:'due'}),[15,11,14,12]);
});

test('a row sent back after a cell edit matches the row on the page',()=>{
 const full=page({},[late,tomorrow],data);
 const sent=taskRowHtml(tomorrow,{base:'/console',csrf:'test',today:'2026-12-07',nameOf:data.nameOf,tags:data.tags,
  groups:data.groups,can:{create:true,tags:false,scripts:true},state:{q:'',link:{}}},1);
 assert.equal(sent,rowOf(full,12));
});

test('a cell edit is told back in a sentence',()=>{
 const named={nameOf:id=>({a:'阿秋',b:'白露'})[id]??id,tags:data.tags,groups:data.groups,scriptsById:new Map([[61,{title:'试行剧本初版'}]])};
 const say=(field,value)=>cellChangeText({title:'黎明回声',[field]:value},field,named);
 assert.equal(say('editor','a'),'已把《黎明回声》的编辑改成 阿秋');
 assert.equal(say('gens',['a','b']),'已把《黎明回声》的生成改成 阿秋、白露');
 assert.equal(say('rights',[7,8]),'已把《黎明回声》的小说版权改成 女频、不上抖端');
 assert.equal(say('rights',[]),'清空了《黎明回声》的小说版权');
 assert.equal(say('novel','原作'),'已把《黎明回声》的原剧参考改成 原作');
 assert.equal(say('due','2026-12-19'),'已把《黎明回声》的交付日改成 12/19');
 assert.equal(say('week','2026-12-14'),'已把《黎明回声》的制作周改成 12月第三周');
 assert.equal(say('script',61),'已把《黎明回声》的剧本改成 试行剧本初版');
 assert.equal(say('group','maker-two'),'已把《黎明回声》的组别改成 原野制作组');
 assert.equal(say('delivered',true),'《黎明回声》交付了');
 assert.equal(say('delivered',false),'《黎明回声》改回没交付');
 assert.equal(say('note','长'.repeat(50)),'已把《黎明回声》的备注改成 '+'长'.repeat(40)+'…');
});
