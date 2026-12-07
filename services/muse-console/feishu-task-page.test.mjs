import test from 'node:test';
import assert from 'node:assert/strict';
import {renderFeishuTaskPage} from './feishu-task-page.mjs';

const columns=[{id:'fldA',name:'剧名',type:1,mapped:true},{id:'fldB',name:'交付时间',type:5,mapped:true},{id:'fldC',name:'备注',type:1,mapped:false},{id:'fldD',name:'文本 5',type:1,mapped:false}];
const row=(id,project,values)=>({id,project,revision:1,display:columns.map((column,index)=>({id:column.id,name:column.name,value:values[index]??''}))});
const page=rows=>renderFeishuTaskPage({base:'/console',csrf:'t',params:new URLSearchParams(),store:{
 feishu:{name:'排期',url:'https://fixture.feishu.cn/base/x',columns,refreshMs:30_000,newToken:()=>'',has:()=>true},list:()=>rows,get:()=>undefined}});

test('the Feishu grid leaves out blank records and empty unused fields and says how many and which',()=>{
 const html=page([row('recA','剧一',['剧一','','备注一','']),row('recB','',['','','','']),row('recC','',[]),row('recD','',['','2026-12-08','',''])]);
 assert.match(html,/2 条记录 · 3 个字段/);
 assert.equal((html.match(/<tr>/g)??[]).length,3,'the header and the two records with content');
 assert.match(html,/edit=recD/);assert.doesNotMatch(html,/edit=recB|edit=recC/);
 assert.match(html,/>剧名</);assert.match(html,/>交付时间</,'a field the schedule uses stays though empty');assert.match(html,/>备注</);
 assert.doesNotMatch(html,/title="文本 5"/);
 assert.match(html,/另有 2 条空记录没显示，在飞书里填写或删除。/);assert.match(html,/没有内容的字段没显示：文本 5。/);
});

test('an empty Feishu view says so and keeps the fields the schedule uses',()=>{
 const html=page([]);
 assert.match(html,/当前飞书视图没有记录。/);assert.match(html,/0 条记录 · 2 个字段/);assert.match(html,/没有内容的字段没显示：备注、文本 5。/);
 assert.doesNotMatch(html,/空记录/);
});

test('a 父记录 link shows the parent\'s 剧名 and does not make a record count as filled',async()=>{
 const {createFeishuScheduleFields}=await import('./feishu-schedule-fields.mjs');
 const fields=createFeishuScheduleFields({mapping:{project:{id:'fldA',type:1},delivered:{id:'fldE',type:7}},
  fields:[{field_id:'fldA',field_name:'剧名',type:1},{field_id:'fldE',field_name:'已交付',type:7},{field_id:'fldP',field_name:'父记录',type:18},{field_id:'fldC',field_name:'备注',type:1}],
  visibleFieldIds:['fldA','fldP','fldC']});
 const record=(id,cells)=>({id,project:typeof cells['剧名']==='string'?cells['剧名']:'',revision:1,display:fields.display({record_id:id,fields:cells})});
 assert.deepEqual(fields.display({record_id:'recK1',fields:{'父记录':{link_record_ids:['recP']}}})[1],{id:'fldP',name:'父记录',value:'',links:['recP']});
 const linkColumns=[{id:'fldA',name:'剧名',type:1,mapped:true},{id:'fldP',name:'父记录',type:18,mapped:false},{id:'fldC',name:'备注',type:1,mapped:false}];
 const html=renderFeishuTaskPage({base:'/console',csrf:'t',params:new URLSearchParams(),store:{
  feishu:{name:'排期',url:'https://fixture.feishu.cn/base/x',columns:linkColumns,refreshMs:30_000,newToken:()=>'',has:()=>true},get:()=>undefined,
  list:()=>[record('recP',{'剧名':'剧一'}),record('recK1',{'父记录':{link_record_ids:['recP']}}),record('recK2',{'父记录':{link_record_ids:['recP']}}),
   record('recK3',{'父记录':{link_record_ids:['recP']},'备注':'第二季'}),record('recK4',{'父记录':{link_record_ids:['recGone']},'备注':'外链'})]}});
 assert.doesNotMatch(html,/暂无法显示/);
 assert.match(html,/3 条记录 · 3 个字段/);assert.doesNotMatch(html,/edit=recK1|edit=recK2/);
 assert.match(html,/另有 2 条空记录没显示，在飞书里填写或删除。/);
 assert.match(html,/<span class="task-grid-value" title="剧一">剧一<\/span><\/td><td data-format="[^"]*"><span class="task-grid-value" title="第二季">/,'a child names its parent');
 assert.match(html,/title="1 条记录">1 条记录</,'a record not in the view is counted');
});
