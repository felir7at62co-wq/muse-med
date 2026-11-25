import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {openStore} from './store.mjs';import {openAdminAccess} from './admin-access.mjs';import {createAccountServer} from './gateway.mjs';import {resolveOwnerId} from './administrators.mjs';

const origin='https://muse.test';
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r('http://127.0.0.1:'+s.address().port)));

test('a missing, empty or malformed owner id never stops the gateway; it only switches administrator changes off',()=>{
 const warnings=[];
 for(const raw of [undefined,'','  '])assert.equal(resolveOwnerId(raw,message=>warnings.push(message)),undefined);
 assert.deepEqual(warnings,[]);
 assert.equal(resolveOwnerId('not-an-id',message=>warnings.push(message)),undefined);
 assert.equal(warnings.length,1);assert.doesNotMatch(warnings[0],/not-an-id/);
 assert.equal(resolveOwnerId(' 0123456789abcdef '),'0123456789abcdef');
});

for(const [name,withPassword] of [['no administrator password service',false],['a password service without a password',true]])
 test(`without an owner id and with ${name}, the gateway serves normally and administrator changes answer not_configured`,async t=>{
  const dir=await mkdtemp(join(tmpdir(),'muse-admin-startup-'));
  const seed=await openStore(join(dir,'accounts.json'));await seed.create('boss','pw',{admin:true});
  const store=await openStore(join(dir,'accounts.json'),{});
  const adminAccess=withPassword?await openAdminAccess(join(dir,'privileged')):undefined;
  const server=createAccountServer({store,runtime:{ensure:async()=>{throw Error('no workspace in this test');}},adminAccess,publicOrigin:origin});
  const base=await listen(server);t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});});
  const login=await fetch(base+'/login',{method:'POST',headers:{origin},body:new URLSearchParams({username:'boss',password:'pw'}),redirect:'manual'});
  assert.equal(login.status,303);const token=login.headers.get('set-cookie').split(';')[0].split('=')[1];
  const headers={authorization:'Bearer '+token};
  const list=await fetch(base+'/api/muse/administrators',{headers});assert.equal(list.status,200);
  const body=await list.json();assert.equal(body.available,false);assert.equal(body.ownerId,null);
  const other=await store.create('other','pw');
  const prepare=await fetch(base+'/api/muse/administrators/prepare',{method:'POST',headers:{...headers,origin,'content-type':'application/json'},body:JSON.stringify({id:other.id,admin:true,expected:false})});
  assert.equal(prepare.status,503);assert.equal((await prepare.json()).error.code,'not_configured');
  assert.equal(store.get(other.id).admin,false);
 });
