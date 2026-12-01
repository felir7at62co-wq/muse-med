import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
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
 return {store,ylk,li,xu,qiu,login,page};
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

test('a refused change on the account page says who may make it',async t=>{
 const f=await fixture(t),li=f.page(await f.login('li'));
 const admin=await li('/admin/disable',{id:f.xu.id,disabled:'true'});
 assert.equal(admin.status,403);assert.match(await admin.text(),/只有主人能改管理员的账号/);
 const owner=await li('/admin/reset',{id:f.ylk.id,password:'taken-over'});
 assert.equal(owner.status,403);assert.match(await owner.text(),/只有主人能改/);
 const groups=await li('/admin/groups',{id:f.xu.id,groupName:'别组',groupDescription:''});
 assert.equal(groups.status,403);assert.match(await groups.text(),/只有主人能改管理员的账号/);
});
