import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createAgentAccessStore} from './agent-access.mjs';
import {openLibraryTools} from './library-tools.mjs';
import {webFixture} from '../muse-download/novel-web-testing.mjs';
import {openStore} from './store.mjs';import {createAccountServer} from './gateway.mjs';

const origin='https://muse.test';
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r('http://127.0.0.1:'+s.address().port)));

async function fixture(t,{owner=true}={}){
 const dir=await mkdtemp(join(tmpdir(),'muse-admin-rule-'));
 const seed=await openStore(join(dir,'accounts.json'));
 const ylk=await seed.create('ylk','pw',{admin:true}),li=await seed.create('li','pw',{admin:true}),xu=await seed.create('xu','pw',{admin:true}),qiu=await seed.create('qiu','pw');
 const store=await openStore(join(dir,'accounts.json'),owner?{ownerId:ylk.id}:{});
 const server=createAccountServer({store,runtime:{ensure:async()=>{throw Error('no workspace in this test');}},publicOrigin:origin});
 const base=await listen(server);
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});});
 const login=async username=>(await fetch(base+'/login',{method:'POST',headers:{origin},body:new URLSearchParams({username,password:'pw'}),redirect:'manual'})).headers.get('set-cookie').split(';')[0];
 const page=cookie=>(path,body)=>fetch(base+path,{method:'POST',headers:{cookie,origin},body:new URLSearchParams(body),redirect:'manual'});
 const signedIn=async cookie=>(await fetch(base+'/api/muse/identity',{headers:{cookie},redirect:'manual'})).status===200;
 const access=cookie=>async body=>{const response=await fetch(base+'/api/admin/accounts/access',{method:'POST',headers:{cookie,origin},body:new URLSearchParams(body),redirect:'manual'});return {status:response.status,body:await response.json()};};
 return {server,store,ylk,li,xu,qiu,login,page,signedIn,access,base};
}

test('on the account page an administrator manages members, and only the owner disables, resets or regroups an administrator',async t=>{
 const f=await fixture(t),li=f.page(await f.login('li')),owner=f.page(await f.login('ylk'));
 assert.equal((await li('/admin/disable',{id:f.xu.id,disabled:'true'})).status,403);
 assert.equal((await li('/admin/reset',{id:f.xu.id,password:'taken-over'})).status,403);
 assert.equal((await li('/admin/disable',{id:f.ylk.id,disabled:'true'})).status,403);
 assert.equal((await li('/admin/groups',{id:f.xu.id,groupName:'别组',groupDescription:''})).status,403);
 assert.equal(f.store.get(f.xu.id).disabled,false);assert.equal(await f.store.authenticate('xu','taken-over'),null);assert.deepEqual(f.store.get(f.xu.id).groups,[]);
 assert.equal((await li('/admin/disable',{id:f.qiu.id,disabled:'true'})).status,303);
 assert.equal((await li('/admin/groups',{id:f.qiu.id,groupName:'一组',groupDescription:''})).status,303);
 assert.equal(f.store.get(f.qiu.id).disabled,true);assert.deepEqual(f.store.get(f.qiu.id).groups.map(group=>group.name),['一组']);
 assert.equal((await owner('/admin/disable',{id:f.xu.id,disabled:'true'})).status,303);
 assert.equal((await owner('/admin/groups',{id:f.li.id,groupName:'技术',groupDescription:''})).status,303);
 assert.equal(f.store.get(f.xu.id).disabled,true);assert.deepEqual(f.store.get(f.li.id).groups.map(group=>group.name),['技术']);
});

test('without a configured owner no administrator account can be changed, not even by the account that would be the owner',async t=>{
 const f=await fixture(t,{owner:false}),li=f.page(await f.login('li')),ylk=f.page(await f.login('ylk'));
 assert.equal((await ylk('/admin/disable',{id:f.xu.id,disabled:'true'})).status,403);
 assert.equal((await ylk('/admin/reset',{id:f.li.id,password:'taken-over'})).status,403);
 assert.equal((await ylk('/admin/groups',{id:f.xu.id,groupName:'别组',groupDescription:''})).status,403);
 assert.equal((await li('/admin/disable',{id:f.ylk.id,disabled:'true'})).status,403);
 assert.equal((await li('/admin/disable',{id:f.xu.id,disabled:'true'})).status,403);
 assert.equal(f.store.get(f.ylk.id).disabled,false);assert.equal(f.store.get(f.xu.id).disabled,false);
 assert.equal((await li('/admin/disable',{id:f.qiu.id,disabled:'true'})).status,303);
});

test('the store judges the actor, and setup scripts that name no actor are not judged',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-admin-rule-store-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const seed=await openStore(join(dir,'accounts.json'));
 const owner=await seed.create('ylk','pw',{admin:true}),li=await seed.create('li','pw',{admin:true}),qiu=await seed.create('qiu','pw');
 const store=await openStore(join(dir,'accounts.json'),{ownerId:owner.id});
 await assert.rejects(store.setDisabled(li.id,true,{actorId:qiu.id}),{code:'ADMINISTRATOR_REQUIRED'});
 await assert.rejects(store.setGroups(li.id,[],{actorId:li.id}),{code:'ADMINISTRATOR_PROTECTED'},'an administrator does not regroup themselves either');
 await assert.rejects(store.resetPassword(owner.id,'other',{actorId:li.id}),{code:'ACCOUNT_PROTECTED'});
 assert.equal((await store.setGroups(li.id,[{name:'技术',description:''}],{actorId:owner.id})).groups[0].name,'技术');
 assert.equal((await store.setDisabled(qiu.id,true,{actorId:li.id})).disabled,true);
 assert.equal((await store.resetPassword(li.id,'new-secret')).id,li.id,'a script without an actor resets as before');
});

test('signing a person out on every device ends each of their logins at once and leaves the account usable',async t=>{
 const f=await fixture(t),li=f.page(await f.login('li')),owner=f.page(await f.login('ylk'));
 const laptop=await f.login('qiu'),phone=await f.login('qiu'),xu=await f.login('xu');
 assert.equal((await li('/admin/signout',{id:f.xu.id})).status,403,'an administrator does not sign out another administrator');
 assert.equal(await f.signedIn(xu),true);
 const done=await li('/admin/signout',{id:f.qiu.id});
 assert.equal(done.status,303);assert.equal(done.headers.get('location'),'/admin?signed_out='+f.qiu.id);
 assert.equal(await f.signedIn(laptop),false);assert.equal(await f.signedIn(phone),false);
 assert.equal(f.store.get(f.qiu.id).disabled,false);assert.equal(await f.signedIn(await f.login('qiu')),true,'signing in again works');
 assert.equal((await owner('/admin/signout',{id:f.xu.id})).status,303);assert.equal(await f.signedIn(xu),false);
 const self=await f.login('li'),selfOut=await f.page(self)('/admin/signout',{id:f.li.id});
 assert.equal(selfOut.status,303);assert.equal(selfOut.headers.get('location'),'/login');assert.equal(await f.signedIn(self),false);
 assert.equal((await owner('/admin/signout',{id:'0000000000000000'})).status,400);
});

test('the console access route disables, enables and signs out under the account page rules',async t=>{
 const f=await fixture(t),li=f.access(await f.login('li')),owner=f.access(await f.login('ylk')),member=f.access(await f.login('qiu'));
 assert.deepEqual(await member({id:f.xu.id,action:'signout'}),{status:403,body:{error:{code:'forbidden'}}});
 assert.deepEqual(await li({id:f.xu.id,action:'disable'}),{status:403,body:{error:{code:'administrator_protected'}}});
 assert.deepEqual(await li({id:f.ylk.id,action:'signout'}),{status:403,body:{error:{code:'account_protected'}}});
 assert.equal((await li({id:f.li.id,action:'disable'})).status,400,'nobody disables themselves here');
 assert.equal((await li({id:f.qiu.id,action:'delete'})).status,400);
 const qiu=await f.login('qiu');
 assert.deepEqual(await li({id:f.qiu.id,action:'disable'}),{status:200,body:{version:1,id:f.qiu.id,action:'disable',disabled:true}});
 assert.equal(await f.signedIn(qiu),false,'a disabled person is offline when the answer arrives');
 assert.deepEqual(await li({id:f.qiu.id,action:'enable'}),{status:200,body:{version:1,id:f.qiu.id,action:'enable',disabled:false}});
 assert.equal(await f.signedIn(qiu),false,'enabling again does not bring an old login back');
 assert.deepEqual(await owner({id:f.xu.id,action:'signout'}),{status:200,body:{version:1,id:f.xu.id,action:'signout',disabled:false}});
 const forged=await fetch(f.base+'/api/admin/accounts/access',{method:'POST',headers:{cookie:await f.login('ylk')},body:new URLSearchParams({id:f.qiu.id,action:'disable'}),redirect:'manual'});
 assert.equal(forged.status,403,'a write without the public origin is refused');assert.equal(f.store.get(f.qiu.id).disabled,false);
});

test('a refused change on the account page says who may make it',async t=>{
 const f=await fixture(t),li=f.page(await f.login('li'));
 const admin=await li('/admin/disable',{id:f.xu.id,disabled:'true'});
 assert.equal(admin.status,403);assert.match(await admin.text(),/只有主人能改管理员的账号/);
 const owner=await li('/admin/reset',{id:f.ylk.id,password:'taken-over'});
 assert.equal(owner.status,403);assert.match(await owner.text(),/只有主人能改/);
 const groups=await li('/admin/groups',{id:f.xu.id,groupName:'别组',groupDescription:''});
 assert.equal(groups.status,403);assert.match(await groups.text(),/只有主人能改管理员的账号/);
});

test('the gateway enforces account administration rules before changing novel access on the private socket',async t=>{
 const f=await fixture(t),s=await webFixture(t);
 const agentAccess=createAgentAccessStore(new DatabaseSync(':memory:'));
 t.after(()=>agentAccess.close());
 const library=await openLibraryTools({download:{socket:s.socket}});
 f.server.openAgentDoor({access:agentAccess,library});
 const own=f.access(await f.login('ylk')),admin=f.access(await f.login('li')),member=f.access(await f.login('qiu'));
 const change={id:f.qiu.id,action:'novel_off'},summary={action:'novel_summary'};
 assert.equal((await member(summary)).status,403);
 assert.equal((await member(change)).status,403);
 assert.equal((await admin({...change,id:f.xu.id})).status,403);
 assert.equal((await admin({...change,id:f.ylk.id})).status,403);
 assert.equal((await own({...change,id:f.ylk.id})).status,400);
 assert.equal((await admin(change)).body.allowed,false);
 assert.deepEqual((await admin(summary)).body.denied,[f.qiu.id]);
 assert.equal(f.store.get(f.qiu.id).disabled,false);
 assert.equal((await f.signedIn(await f.login('qiu'))),true);
 assert.equal((await own({...change,action:'novel_on'})).body.allowed,true);
 assert.deepEqual((await own(summary)).body.denied,[]);
});
