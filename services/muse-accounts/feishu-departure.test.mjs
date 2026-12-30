/** Exercise the real organization coordinator, account persistence and MCP grants with isolated employee fixtures. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {openStore} from './store.mjs';
import {createFeishuOrgCoordinator,resolveFeishuDeparturePoll} from './feishu-organization-coordinator.mjs';
import {createAgentAccessStore} from './agent-access.mjs';

const appId='cli_fixture',tenantKey='tenant_fixture',config={appType:'custom',appId,appSecret:'fixture-secret-value'};
const profile=openId=>({appId,tenantKey,openId,name:'Fixture'});
async function fixture(t,respond,options={departurePoll:true}){
 const dir=await mkdtemp(join(tmpdir(),'muse-offboard-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const path=join(dir,'accounts.json'),store=await openStore(path);
 const owner=await store.create('fixtureAdmin','test-only-secret-123',{admin:true});
 await store.resolveFeishuIdentity(profile('ou_lead'),{bindAccountId:owner.id});
 const actor=await store.resolveFeishuIdentity(profile('ou_staff'));
 const changes=[];store.on('change',id=>changes.push(id));
 const fetchImpl=async url=>{
  const id=new URL(url).pathname.split('/').at(-1);
  if(id==='internal')return Response.json({code:0,tenant_access_token:'fixture'});
  if(id==='ou_staff')return respond(store,actor);
  if(id==='0')return Response.json({code:0,data:{department:{department_id:'0'}}});
  return Response.json({code:0,data:{user:{open_id:id,department_ids:['0']}}});
 };
 const sync=createFeishuOrgCoordinator({config,store,fetchImpl,...options});t.after(()=>sync.close());
 return {sync,actor,store,path,changes,owner,fetchImpl};
}
const user=fields=>Response.json({code:0,data:{user:{open_id:'ou_staff',status:{is_resigned:true},...fields}}});
test('positive termination revokes every existing access and refresh pair even after re-enable',async t=>{
 const {store,actor,sync,changes,path,owner}=await fixture(t,()=>user({department_ids:[]}));
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const access=createAgentAccessStore(db);
 const pairs=['First','Second'].map(name=>{
  const client=access.registerClient({name,redirectUris:['http://localhost/callback']});
  return {...access.connect(actor,client.id,'knowledge.read'),client:client.id};
 });
 assert.ok(pairs.every(p=>access.verify(p.access,store)));
 await sync.refresh();await sync.refresh();
 assert.deepEqual(changes,[actor.id]);
 assert.equal(store.get(actor.id).revision,actor.revision+1);
 assert.equal((await openStore(path)).get(actor.id).disabled,true);
 assert.equal(store.get(owner.id).disabled,false);
 for(const enabled of [false,true]){
  if(enabled)await store.setDisabled(actor.id,false);
  for(const p of pairs){
   assert.equal(access.verify(p.access,store),null);
   assert.equal(access.renew(p.refresh,p.client,store),null);
  }
 }
});
for(const [label,reply] of Object.entries({
 refused:()=>Response.json({code:41050}),absent:()=>new Response(null,{status:404}),
 timeout:()=>{throw new Error('network');},missing:()=>user({status:{}}),
 frozen:()=>user({status:{is_frozen:true}}),mismatch:()=>user({open_id:'ou_else'}),
 wrongApp:()=>user({app_id:'other'}),noId:()=>user({open_id:undefined}),
 foreign:()=>user({tenant_key:'other'}),malformed:()=>user({status:{is_resigned:'true'}}),
 stale:async(store,actor)=>{await store.signOutEverywhere(actor.id);return user({});}
}))test('no false disable on '+label,async t=>{
 const {sync,store,actor}=await fixture(t,reply);await sync.refresh();assert.equal(store.get(actor.id).disabled,false);
});
test('last administrator and invalidated tenant are protected',async t=>{
 const {store,owner,actor}=await fixture(t,()=>user({}));
 assert.equal(await store.disableDeparted({...owner,identity:store.get(owner.id).feishuIdentities[0],stillTrusted:()=>true}),'protected');
 assert.equal(await store.disableDeparted({...actor,identity:profile('ou_staff'),stillTrusted:()=>false}),'stale');
 assert.equal(store.get(owner.id).disabled,false);assert.equal(store.get(actor.id).disabled,false);
});

test('poll revocation requires a separate explicit switch and does not disable organization refresh',async t=>{
 for(const value of [undefined,'','off'])assert.equal(resolveFeishuDeparturePoll(value),false);
 assert.equal(resolveFeishuDeparturePoll('on'),true);
 for(const value of ['true','1','enabled',false])assert.throws(()=>resolveFeishuDeparturePoll(value),/on or off/);
 const {store,sync,actor,owner}=await fixture(t,()=>user({department_ids:['0']}),{});
 const snapshot=await sync.refresh();
 assert.equal(snapshot.accounts[owner.id].status,'ready');
 assert.equal(snapshot.accounts[actor.id].status,'ready');
 assert.equal(store.get(actor.id).disabled,false);
 assert.throws(()=>createFeishuOrgCoordinator({config,store,departurePoll:'off'}),/polling configuration/);
});

test('the owner stays enabled even with another active administrator',async t=>{
 const {store,path,owner}=await fixture(t,()=>user({}));
 await store.create('second-admin','test-only-secret',{admin:true});
 const protectedStore=await openStore(path,{ownerId:owner.id});
 const target=protectedStore.get(owner.id);
 assert.equal(await protectedStore.disableDeparted({...target,identity:target.feishuIdentities[0],stillTrusted:()=>true}),'protected');
 assert.deepEqual(protectedStore.get(owner.id),target);
});

test('a reactivated binding survives restart and repeated undated resignations until an active observation',async t=>{
 let fields={};
 const {sync,actor,store,path,fetchImpl}=await fixture(t,()=>user(fields));
 await sync.refresh();
 assert.equal(store.get(actor.id).disabled,true);
 await store.setDisabled(actor.id,false);
 await store.resolveFeishuIdentity({...profile('ou_staff'),name:'Rehired'});
 const reopened=await openStore(path),current=reopened.get(actor.id);
 assert.equal(current.revision,3);
 assert.equal('membership' in current.feishuIdentities[0],false);
 assert.equal('lastDepartureAt' in current,false);
 const next=createFeishuOrgCoordinator({store:reopened,config,fetchImpl,departurePoll:true});
 t.after(()=>next.close());
 for(const status of [{is_resigned:true},{},{is_resigned:'false'},{is_resigned:false,is_frozen:true},{is_resigned:false,is_activated:false}]){
  fields={department_ids:['0'],status};await next.refresh();
  fields={};await next.refresh();
  assert.deepEqual(reopened.get(actor.id),current);
 }
 fields={department_ids:['0'],status:{is_resigned:false},tenant_key:'foreign'};await next.refresh();
 const old=reopened.feishuPollSnapshot().find(row=>row.id===actor.id);
 assert.equal(old.feishuIdentities[0].membership.awaitingActive,true);
 fields={department_ids:['0'],status:{is_resigned:false}};await next.refresh();
 assert.deepEqual(reopened.get(actor.id),current);
 assert.equal(await reopened.disableDeparted({...old,identity:old.feishuIdentities[0],stillTrusted:()=>true}),'stale');
 const again=await openStore(path);
 const verified=createFeishuOrgCoordinator({store:again,config,fetchImpl,departurePoll:true});
 t.after(()=>verified.close());
 fields={};await verified.refresh();
 assert.equal(again.get(actor.id).revision,4);
 assert.equal(again.get(actor.id).disabled,true);
});

test('a concurrent rebind or a second identity in the app prevents automatic revocation',async t=>{
 let rebind=true;
 const {sync,actor,store}=await fixture(t,async(store,actor)=>{
  if(rebind)await store.resolveFeishuIdentity(profile('ou_staff'),{bindAccountId:actor.id});
  return user({});
 });
 await sync.refresh();
 assert.deepEqual(store.get(actor.id),actor);
 rebind=false;
 await store.resolveFeishuIdentity(profile('ou_another'),{bindAccountId:actor.id});
 await sync.refresh();
 assert.equal(store.get(actor.id).revision,1);
 assert.equal(store.get(actor.id).disabled,false);
});

test('a tenant change while a directory request is outstanding invalidates the lookup',async t=>{
 const {sync,store,actor}=await fixture(t,async store=>{
  const other=await store.create('other-admin','fixture-password',{admin:true});
  await store.resolveFeishuIdentity({...profile('ou_other'),tenantKey:'other'},{bindAccountId:other.id});
  return user({});
 });
 assert.equal((await sync.refresh()).status,'unavailable');
 assert.deepEqual(store.get(actor.id),actor);
});

test('malformed private membership records stop loading instead of enabling an unsafe decision',async t=>{
 const {store,actor,path}=await fixture(t,()=>user({}));
 await store.setDisabled(actor.id,true);await store.setDisabled(actor.id,false);
 const data=JSON.parse(await readFile(path,'utf8'));
 const member=data.accounts.find(row=>row.id===actor.id);
 member.feishuIdentities[0].membership.awaitingActive='false';
 await writeFile(path,JSON.stringify(data));
 await assert.rejects(openStore(path),/membership state/);
});
