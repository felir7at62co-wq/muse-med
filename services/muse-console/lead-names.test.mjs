import test from 'node:test';
import assert from 'node:assert/strict';
import {deriveNamedLeads} from './lead-names.mjs';

const node=(id,name)=>({id,name});
const ROOT=node('0','企业'),SALES=node('od-s','内容中心'),ZENG=node('od-z','曾佳好组'),ZENG_A=node('od-za','曾佳好组一队'),LI=node('od-l','李四组'),WRITE=node('od-w','编剧组'),WANG=node('od-x','王五组');
const org={members:[
 {id:'z1',name:'曾佳好',departmentPaths:[[ROOT,SALES,ZENG]]},
 {id:'z2',name:'小周',departmentPaths:[[ROOT,SALES,ZENG,ZENG_A]]},
 {id:'l1',name:'李四',departmentPaths:[[ROOT,SALES]]},
 {id:'l2',name:'阿明',departmentPaths:[[ROOT,SALES,LI]]},
 {id:'w1',name:'王五',departmentPaths:[[ROOT,SALES,WANG]]},
 {id:'w2',name:'王五 / Wang',departmentPaths:[[ROOT,SALES,WANG]]},
 {id:'off',name:'编剧',disabled:true,departmentPaths:[[ROOT,SALES,WRITE]]},
 {id:'e1',name:'某人',departmentPaths:[[ROOT,SALES,WRITE]]},
]};

test('a 「姓名组」 department is led by the one member with that name, inside it or directly in its parent',()=>{
 const result=deriveNamedLeads(org);
 assert.deepEqual(result.matched.map(item=>[item.name,item.leadName,item.where,item.by]),[['曾佳好组','曾佳好','department','name'],['李四组','李四','parent','name']]);
 assert.deepEqual(result.assignments,[{lead:'z1',department:'od-z'},{lead:'l1',department:'od-l'}]);
});

test('no match or several matches leave the department unset and listed; disabled people never lead',()=>{
 const result=deriveNamedLeads(org);
 assert.deepEqual(result.unmatched.map(item=>item.name),['编剧组'],'「曾佳好组一队」 does not end in 组, so it is not a lead department');
 assert.deepEqual(result.ambiguous.map(item=>[item.name,item.candidates.map(person=>person.id)]),[['王五组',['w1','w2']]]);
});

test('a department assigned on the quota page is never derived',()=>{
 const result=deriveNamedLeads(org,{explicit:['od-z']});
 assert.deepEqual(result.explicit,[{department:'od-z',name:'曾佳好组'}]);
 assert.equal(result.assignments.some(item=>item.department==='od-z'),false);
});

test('a group named with a given name is led by the one member whose name ends with it, after full names',()=>{
 const QIANG=node('od-q','文强组'),VIDEO=node('od-v','视频号组'),TWINS=node('od-t','小明组');
 const result=deriveNamedLeads({members:[
  {id:'q1',name:'王文强',departmentPaths:[[ROOT,SALES,QIANG]]},
  {id:'q2',name:'李四',departmentPaths:[[ROOT,SALES,QIANG]]},
  {id:'v1',name:'张三',departmentPaths:[[ROOT,SALES,VIDEO]]},
  {id:'t1',name:'王小明',departmentPaths:[[ROOT,SALES,TWINS]]},{id:'t2',name:'李小明',departmentPaths:[[ROOT,SALES,TWINS]]},
  {id:'t3',name:'小明',disabled:true,departmentPaths:[[ROOT,SALES,TWINS]]}]});
 assert.deepEqual(result.matched.map(item=>[item.name,item.leadName,item.by]),[['文强组','王文强','given']]);
 assert.deepEqual(result.ambiguous.map(item=>item.name),['小明组']);
 assert.deepEqual(result.unmatched.map(item=>item.name),['视频号组']);
});
