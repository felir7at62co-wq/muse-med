import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorkbench} from './workbench.mjs';

const admin={id:'1111111111111111',username:'admin',admin:true,disabled:false,feishuIdentities:[{name:'主管'}]};
const writer={id:'2222222222222222',username:'writer',admin:false,disabled:false,feishuIdentities:[{name:'编剧'}]};
const newcomer={id:'3333333333333333',username:'newcomer',admin:false,disabled:false};
const snapshot=()=>({status:'ready',updatedAt:'2026-11-26T00:00:00.000Z',
 departments:[{id:'0',name:'公司',parentId:null},{id:'od_writer',name:'编剧组',parentId:'0'}],
 accounts:{
  [admin.id]:{status:'ready',departmentIds:['od_writer'],jobTitle:'制片人'},
  [writer.id]:{status:'ready',departmentIds:['od_writer'],jobTitle:'编剧',managerName:'制片人',managerOpenId:'ou_lead',managerAccountId:admin.id},
  [newcomer.id]:{status:'unknown',departmentIds:[],jobTitle:'未同步的职位',managerOpenId:'ou_stale'},
 }});
const workbench=(orgSnapshot=snapshot)=>createWorkbench({store:{list:()=>[admin,writer,newcomer]},desktopRelay:{devices:()=>[]},orgSnapshot,now:()=>Date.parse('2026-11-26T08:00:00.000Z')});
const session=account=>({id:account.id,account});
const person=({jobTitle,managerName,managerOpenId,managerAccountId})=>({jobTitle,managerName,managerOpenId,managerAccountId});

test('organization members carry job title, manager name, manager open_id and manager account id, null when unknown',()=>{
 const view=workbench().read(session(admin),{scope:'organization'});
 const byId=new Map(view.members.map(member=>[member.id,member]));
 assert.deepEqual(person(byId.get(writer.id)),{jobTitle:'编剧',managerName:'制片人',managerOpenId:'ou_lead',managerAccountId:admin.id});
 assert.deepEqual(person(byId.get(admin.id)),{jobTitle:'制片人',managerName:null,managerOpenId:null,managerAccountId:null});
 // A membership that is not synchronized contributes nothing, like its department paths.
 assert.deepEqual(person(byId.get(newcomer.id)),{jobTitle:null,managerName:null,managerOpenId:null,managerAccountId:null});
 assert.equal(byId.get(newcomer.id).departmentPaths,null);
 const unavailable=workbench(()=>({...snapshot(),status:'unavailable'})).read(session(admin),{scope:'organization'});
 for(const member of unavailable.members)assert.deepEqual(person(member),{jobTitle:null,managerName:null,managerOpenId:null,managerAccountId:null});
});

test('the read model carries accounts, departments, usage and online computers, and none of the retired task or production board fields',()=>{
 const deviceId='4f837d19-df71-4505-ab17-da4be5e2f9e2';
 const desktopRelay={devices:({id})=>id===writer.id?[{id:deviceId,name:'剪辑电脑',platform:'win32',state:'online'}]:[]};
 const view=createWorkbench({store:{list:()=>[admin,writer,newcomer]},desktopRelay,orgSnapshot:snapshot,now:()=>Date.parse('2026-11-26T08:00:00.000Z')}).read(session(writer),{view:'production'});
 assert.deepEqual(Object.keys(view).sort(),['administrator','counts','filters','me','members','organization','scope','serverTime','usage']);
 assert.deepEqual(Object.keys(view.filters).sort(),['department','from','q','scope','to']);
 assert.deepEqual(Object.keys(view.members[0].devices[0]).sort(),['canOpenRemote','connectionState','id','name','platform','remotePath','role','viewerOwnsDevice']);
 assert.equal(view.counts.onlineDevices,1);
});

test('the organization view keeps its administrator-only permission; the self view shows only the signed-in account',()=>{
 assert.throws(()=>workbench().read(session(writer),{scope:'organization'}),{status:403});
 const own=workbench().read(session(writer),{});
 assert.equal(own.scope,'self');assert.deepEqual(own.members.map(member=>member.id),[writer.id]);
 assert.deepEqual(person(own.members[0]),{jobTitle:'编剧',managerName:'制片人',managerOpenId:'ou_lead',managerAccountId:admin.id});
});
