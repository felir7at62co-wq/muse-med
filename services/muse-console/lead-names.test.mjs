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
 assert.deepEqual(result.matched.map(item=>[item.name,item.leadName,item.where]),[['曾佳好组','曾佳好','department'],['李四组','李四','parent']]);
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
