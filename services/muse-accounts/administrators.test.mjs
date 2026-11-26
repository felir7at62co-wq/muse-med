import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {openStore} from './store.mjs';import {openAdminAccess} from './admin-access.mjs';import {createAccountServer} from './gateway.mjs';

const origin='https://muse.test';
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r('http://127.0.0.1:'+s.address().port)));
const company=(openId,overrides={})=>({appId:'cli_synthetic_app',tenantKey:'synthetic_company',openId,name:openId,...overrides});

async function fixture(t,{owner=true,password=true,roles}={}){
 const dir=await mkdtemp(join(tmpdir(),'muse-administrators-'));
 const seed=await openStore(join(dir,'accounts.json'));
 const ylk=await seed.create('ylk','pw',{admin:true}),li=await seed.create('li','pw'),qiu=await seed.create('qiu','pw');
 const store=await openStore(join(dir,'accounts.json'),owner?{ownerId:ylk.id}:{});
 let now=Date.now();
 const adminAccess=await openAdminAccess(join(dir,'privileged'),{now:()=>now});if(password)await adminAccess.configure('test-admin-secret');
 const previous=process.env.MUSE_ADMINISTRATOR_ROLES;if(roles===undefined)delete process.env.MUSE_ADMINISTRATOR_ROLES;else process.env.MUSE_ADMINISTRATOR_ROLES=roles;
 const server=createAccountServer({store,runtime:{ensure:async()=>{throw Error('no workspace in this test');}},adminAccess,publicOrigin:origin,now:()=>now});
 if(previous===undefined)delete process.env.MUSE_ADMINISTRATOR_ROLES;else process.env.MUSE_ADMINISTRATOR_ROLES=previous;
 const base=await listen(server);
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});});
 const login=async username=>(await fetch(base+'/login',{method:'POST',headers:{origin},body:new URLSearchParams({username,password:'pw'}),redirect:'manual'})).headers.get('set-cookie').split(';')[0].split('=')[1];
 const host=token=>({
  list:(headers={})=>fetch(base+'/api/muse/administrators',{headers:{authorization:'Bearer '+token,...headers}}),
  post:(path,body,headers={})=>fetch(base+'/api/muse/administrators/'+path,{method:'POST',headers:{authorization:'Bearer '+token,origin,'content-type':'application/json',...headers},body:JSON.stringify(body)}),
 });
 return {dir,store,adminAccess,ylk,li,qiu,login,host,advance:ms=>{now+=ms;}};
}
const json=async response=>({status:response.status,body:await response.json()});

test('the owner grants full administration with a one-time confirmation and the administrator password',async t=>{
 const f=await fixture(t),owner=f.host(await f.login('ylk'));
 const listed=await json(await owner.list());
 assert.equal(listed.status,200);assert.equal(listed.body.available,true);assert.equal(listed.body.ownerId,f.ylk.id);assert.deepEqual(listed.body.administrators.map(a=>a.id),[f.ylk.id]);
 const prepared=await json(await owner.post('prepare',{id:f.li.id,admin:true,expected:false}));
 assert.equal(prepared.status,200);assert.equal(prepared.body.account.name,'li');assert.equal(prepared.body.account.admin,false);assert.equal(prepared.body.to,true);
 assert.equal(f.store.get(f.li.id).admin,false,'preparing changes nothing');
 const wrong=await json(await owner.post('confirm',{confirmation:prepared.body.confirmation,password:'wrong'}));
 assert.equal(wrong.status,401);assert.equal(wrong.body.error.code,'password_incorrect');assert.equal(f.store.get(f.li.id).admin,false);
 const reused=await json(await owner.post('confirm',{confirmation:prepared.body.confirmation,password:'test-admin-secret'}));
 assert.equal(reused.status,409,'a confirmation is spent by any attempt');assert.equal(f.store.get(f.li.id).admin,false);
 const again=await json(await owner.post('prepare',{id:f.li.id,admin:true,expected:false}));
 const done=await json(await owner.post('confirm',{confirmation:again.body.confirmation,password:'test-admin-secret'}));
 assert.equal(done.status,200);assert.deepEqual(done.body.account,{id:f.li.id,admin:true});assert.equal(f.store.get(f.li.id).admin,true);
 assert.equal(f.store.get(f.li.id).revision,1,'a grant signs nobody out');
 const audit=(await readFile(join(f.dir,'privileged','audit.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(audit.map(line=>line.event),['administrator-grant-password-failed','administrator-grant-password','administrator-grant','administrator-grant-done']);
 assert.equal(audit.at(-1).target,f.li.id);assert.equal(audit.at(-1).actor,f.ylk.id);
 assert.equal((await readFile(join(f.dir,'privileged','audit.jsonl'),'utf8')).includes('test-admin-secret'),false);
});

test('the password confirms one change and opens no elevated administrator window',async t=>{
 const f=await fixture(t),token=await f.login('ylk'),owner=f.host(token);
 const prepared=await json(await owner.post('prepare',{id:f.li.id,admin:true,expected:false}));
 assert.equal((await owner.post('confirm',{confirmation:prepared.body.confirmation,password:'test-admin-secret'})).status,200);
 assert.equal(f.adminAccess.elevated(f.store.get(f.ylk.id),token),false);
});

test('only an administrator Muse host token is accepted, never a browser or another person',async t=>{
 const f=await fixture(t),token=await f.login('ylk'),member=f.host(await f.login('li'));
 const cookieOnly=await fetch((await f.host(token).list()).url,{headers:{cookie:'__Host-muse='+token}});
 assert.equal(cookieOnly.status,403);assert.equal((await cookieOnly.json()).error.code,'host_token_required');
 const browser=await json(await f.host(token).list({'sec-fetch-site':'same-origin','sec-fetch-mode':'cors'}));
 assert.equal(browser.status,403);assert.equal(browser.body.error.code,'host_token_required');
 const notAdmin=await json(await member.post('prepare',{id:f.qiu.id,admin:true,expected:false}));
 assert.equal(notAdmin.status,403);assert.equal(f.store.get(f.qiu.id).admin,false);
 const anonymous=await fetch((await f.host(token).list()).url,{headers:{authorization:'Bearer '+'x'.repeat(43)}});
 assert.equal(anonymous.status,401);
});

test('a confirmation belongs to the session that asked for it and lasts two minutes',async t=>{
 const f=await fixture(t),owner=f.host(await f.login('ylk'));
 const first=await json(await owner.post('prepare',{id:f.li.id,admin:true,expected:false}));
 assert.equal((await owner.post('confirm',{confirmation:first.body.confirmation,password:'test-admin-secret'})).status,200);
 const second=f.host(await f.login('li'));
 const taken=await json(await owner.post('prepare',{id:f.qiu.id,admin:true,expected:false}));
 assert.equal((await second.post('confirm',{confirmation:taken.body.confirmation,password:'test-admin-secret'})).status,409);
 const late=await json(await owner.post('prepare',{id:f.qiu.id,admin:true,expected:false}));f.advance(120_001);
 assert.equal((await owner.post('confirm',{confirmation:late.body.confirmation,password:'test-admin-secret'})).status,409);
 assert.equal(f.store.get(f.qiu.id).admin,false);
});

test('removing an administrator signs them out at once; the owner and the last administrator stay',async t=>{
 const f=await fixture(t),owner=f.host(await f.login('ylk'));
 const grant=async id=>{const p=await json(await owner.post('prepare',{id,admin:true,expected:false}));assert.equal((await owner.post('confirm',{confirmation:p.body.confirmation,password:'test-admin-secret'})).status,200);};
 await grant(f.li.id);
 const li=f.host(await f.login('li'));
 assert.equal((await li.list()).status,200);
 const protectedOwner=await json(await li.post('prepare',{id:f.ylk.id,admin:false,expected:true}));
 assert.equal(protectedOwner.status,409);assert.equal(protectedOwner.body.error.code,'owner_protected');
 const self=await json(await owner.post('prepare',{id:f.ylk.id,admin:false,expected:true}));assert.equal(self.body.error.code,'own_role');
 const stale=await json(await owner.post('prepare',{id:f.qiu.id,admin:false,expected:true}));assert.equal(stale.body.error.code,'role_changed');
 const removal=await json(await owner.post('prepare',{id:f.li.id,admin:false,expected:true}));
 assert.equal((await owner.post('confirm',{confirmation:removal.body.confirmation,password:'test-admin-secret'})).status,200);
 assert.equal(f.store.get(f.li.id).admin,false);assert.equal(f.store.get(f.li.id).revision,2);
 assert.equal((await li.list()).status,401,'the removed administrator is signed out');
});

test('without the owner account or the administrator password nobody new becomes an administrator',async t=>{
 for(const options of [{owner:false},{password:false}]){
  const f=await fixture(t,options),owner=f.host(await f.login('ylk'));
  assert.equal((await json(await owner.list())).body.available,false);
  const refused=await json(await owner.post('prepare',{id:f.li.id,admin:true,expected:false}));
  assert.equal(refused.status,503);assert.equal(refused.body.error.code,'not_configured');assert.equal(f.store.get(f.li.id).admin,false);
 }
});

test('the switch turns the routes off',async t=>{
 const f=await fixture(t,{roles:'off'}),owner=f.host(await f.login('ylk'));
 assert.equal((await owner.list()).status,404);
 assert.equal((await owner.post('prepare',{id:f.li.id,admin:true,expected:false})).status,404);
});

test('a grant that cannot be recorded does not happen',async t=>{
 const f=await fixture(t),owner=f.host(await f.login('ylk'));
 const prepared=await json(await owner.post('prepare',{id:f.li.id,admin:true,expected:false}));
 const record=f.adminAccess.record;f.adminAccess.record=async()=>{throw Object.assign(Error('disk full'),{code:'ENOSPC'});};
 t.after(()=>{f.adminAccess.record=record;});
 const refused=await json(await owner.post('confirm',{confirmation:prepared.body.confirmation,password:'test-admin-secret'}));
 assert.equal(refused.status,503);assert.equal(refused.body.error.code,'record_unavailable');assert.equal(f.store.get(f.li.id).admin,false);
});

test('the store keeps the owner and at least one enabled administrator, and checks the enterprise',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-administrator-store-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const seed=await openStore(join(dir,'accounts.json'));
 const owner=await seed.create('ylk','pw',{admin:true});
 await assert.rejects(openStore(join(dir,'accounts.json'),{ownerId:'../owner'}),/Invalid owner account id/);
 const store=await openStore(join(dir,'accounts.json'),{ownerId:owner.id});
 await assert.rejects(store.setDisabled(owner.id,true),{code:'ACCOUNT_PROTECTED'});
 await assert.rejects(store.resetPassword(owner.id,'other'),{code:'ACCOUNT_PROTECTED'});
 const plain=await openStore(join(dir,'accounts.json'));
 await assert.rejects(plain.setDisabled(owner.id,true),{code:'LAST_ADMINISTRATOR'});
 assert.equal(plain.get(owner.id).disabled,false);

 const ownerFeishu=await store.resolveFeishuIdentity(company('ou_owner'),{bindAccountId:owner.id});
 const colleague=await store.resolveFeishuIdentity(company('ou_colleague'));
 const outsider=await store.resolveFeishuIdentity(company('ou_outsider',{tenantKey:'other_company'}));
 const unbound=await store.create('unbound','pw');
 const options={expected:false,feishuAppId:'cli_synthetic_app'};
 await assert.rejects(store.setAdministrator(owner.id,outsider.id,true,options),{code:'FEISHU_COMPANY_REQUIRED'});
 await assert.rejects(store.setAdministrator(owner.id,unbound.id,true,options),{code:'FEISHU_COMPANY_REQUIRED'});
 assert.equal((await store.setAdministrator(owner.id,colleague.id,true,options)).admin,true);
 assert.equal(ownerFeishu.id,owner.id);
 await assert.rejects(store.setAdministrator(colleague.id,owner.id,false,{expected:true}),{code:'ACCOUNT_PROTECTED'});
 await store.setDisabled(colleague.id,true);
 await assert.rejects(store.setAdministrator(colleague.id,unbound.id,true,{expected:false}),{code:'ADMINISTRATOR_REQUIRED'},'a disabled administrator changes nothing');
 const unowned=await openStore(join(dir,'accounts.json'));
 await assert.rejects(unowned.setAdministrator(owner.id,unbound.id,true,{expected:false}),{code:'OWNER_NOT_CONFIGURED'});
 const changes=[];store.on('change',id=>changes.push(id));
 await store.setDisabled(colleague.id,false);changes.length=0;
 await store.setAdministrator(owner.id,colleague.id,false,{expected:true});assert.deepEqual(changes,[colleague.id]);
 await assert.rejects(store.setAdministrator(owner.id,colleague.id,false,{expected:true}),{code:'ADMINISTRATOR_CHANGED'});
});

test('a Feishu organization change never makes anyone an administrator',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-administrator-org-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=await openStore(join(dir,'accounts.json'));
 const person=await store.resolveFeishuIdentity(company('ou_lead',{organization:{status:'available',syncedAt:new Date(0).toISOString(),departments:[{id:'od_root',name:'管理部',path:'公司 / 管理部',pathIds:['od_root']}]}}));
 assert.equal(person.admin,false);
 const again=await store.resolveFeishuIdentity(company('ou_lead',{name:'总经理'}));
 assert.equal(again.admin,false);
});
