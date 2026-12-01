import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openState} from './state.mjs';
import {peopleSchema,writePeople} from './people.mjs';
import {createOrganizationStore} from './org.mjs';
import {setLeadDepartment} from './access.mjs';
import {writeViewers,writeMoneyTree} from './cycle.mjs';
import {parseMoneyTree} from '../muse-accounts/credit.mjs';

const path=(...nodes)=>nodes.map(([id,name])=>({id,name}));
const TOP=['d0','制作部'],ONE=['d1','一组'],TWO=['d2','二组'],OTHER=['e0','投放部'],OTHER_SUB=['e1','投放一组'];
const answer={administrator:true,organization:{status:'ready',departments:[]},members:[
 {id:'u0',name:'主人',username:'o',departmentPaths:[]},
 {id:'u2',name:'组长乙',username:'b',departmentPaths:[path(TOP,ONE)]},
 {id:'u3',name:'丙'.repeat(50),username:'c',departmentPaths:[path(TOP,ONE)]},
 {id:'u4',name:'丁',username:'d',departmentPaths:[path(TOP,TWO)]},
 {id:'u5',name:'组长戊',username:'e',departmentPaths:[path(OTHER,OTHER_SUB)]},
 {id:'u6',name:'己',username:'f',departmentPaths:[path(OTHER,OTHER_SUB)]},
 {id:'bad id!',name:'坏',username:'x',departmentPaths:[path(OTHER,OTHER_SUB)]}]};

function setup(){
 const dir=mkdtempSync(join(tmpdir(),'muse-money-tree-'));
 const state=openState(join(dir,'state.sqlite'),{schemas:[peopleSchema]});
 const org=createOrganizationStore({path:join(dir,'org.json')});org.update(answer,1);
 const config={roles:{owner:'u0',admins:[]},moneyTreeFile:join(dir,'money-tree.json'),viewersFile:join(dir,'viewers.json')};
 return {dir,state,org,config};
}

test('a department\'s heads are the leads of the groups sitting in its first-level department, and the file passes the gateway\'s parser',()=>{
 const {state,org,config}=setup();
 setLeadDepartment(state,{lead:'u2',department:'d1',assign:true,actor:'u0',now:1});
 setLeadDepartment(state,{lead:'u2',department:'d2',assign:true,actor:'u0',now:1});
 setLeadDepartment(state,{lead:'u5',department:'e1',assign:true,actor:'u0',now:1});
 assert.equal(writeMoneyTree({config,org,state,now:42}),true);
 const document=JSON.parse(readFileSync(config.moneyTreeFile,'utf8'));
 assert.deepEqual(document.groups,{u2:['u3','u4'],u5:['u6']},'the owner and an account the gateway would refuse are left out');
 assert.deepEqual(document.departments,{d0:{heads:['u2']},e0:{heads:['u5']}},'the first entry of each path, under the root');
 assert.equal(document.names.u2,'组长乙');assert.equal(Array.from(document.names.u3).length,40);assert.equal(document.names.u0,undefined);
 assert.equal(document.generated_at,42);
 const tree=parseMoneyTree(document);
 assert.deepEqual([...tree.heads.get('d0')],['u2']);assert.ok(tree.groups.get('u5').has('u6'));
});

test('a changed lead heads the department the group sits in, a lead without a department heads none, and nothing is written when unset',()=>{
 const {state,org,config}=setup();
 setLeadDepartment(state,{lead:'u2',department:'d1',assign:true,actor:'u0',now:1});
 writePeople(state,{changes:[{account:'u2',field:'head',value:'u3',before:'组长乙',after:'丙'}],actor:'u0',now:2});
 writeMoneyTree({config,org,state,now:3});
 const document=JSON.parse(readFileSync(config.moneyTreeFile,'utf8'));
 assert.deepEqual(document.departments,{d0:{heads:['u3']}});assert.deepEqual(document.groups.u3,['u2']);
 const unset={...config,moneyTreeFile:null};
 assert.equal(writeMoneyTree({config:unset,org,state,now:4}),false);
});

test('writing the viewers file writes the money tree too, and a failed tree write does not stop it',()=>{
 const {dir,state,org,config}=setup();
 setLeadDepartment(state,{lead:'u2',department:'d1',assign:true,actor:'u0',now:1});
 writeViewers({config,org,state,now:5});
 assert.ok(existsSync(config.viewersFile)&&existsSync(config.moneyTreeFile));
 const original=console.error;let logged=0;console.error=()=>{logged++;};
 try{writeViewers({config:{...config,moneyTreeFile:join(dir,'missing','tree.json')},org,state,now:6});}finally{console.error=original;}
 assert.equal(logged,1);assert.equal(JSON.parse(readFileSync(config.viewersFile,'utf8')).generated_at,6);
});

test('paths that start at the Feishu root name the first-level department below it, as the gateway does',async()=>{
 const {moneyTreeDocument}=await import('./money-tree.mjs');
 const root=['0','企业（根部门）'];
 const document=moneyTreeDocument({people:{groups:new Map([['u2',{head:'u2',people:new Map([['u2','组长乙'],['u3','丙']])}]])},assignments:[{lead:'u2',department:'d1'}],
  org:{members:[{id:'u2',name:'组长乙',departmentPaths:[path(root,TOP,ONE)]},{id:'u3',name:'丙',departmentPaths:[path(root,TOP,ONE)]}]},owner:'u0',now:5});
 assert.deepEqual(document.departments,{d0:{heads:['u2']}});
 assert.equal(parseMoneyTree(document).heads.get('d0').has('u2'),true);
});
