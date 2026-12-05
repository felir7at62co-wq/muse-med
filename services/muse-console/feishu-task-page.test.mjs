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
