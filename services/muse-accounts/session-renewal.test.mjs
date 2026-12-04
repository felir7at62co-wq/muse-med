import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {openStore} from './store.mjs';import {createAccountServer} from './gateway.mjs';import {createMemorySessionStore} from './session-store.mjs';

const origin='https://muse.test',minute=60_000;
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r('http://127.0.0.1:'+s.address().port)));

test('a login in use keeps renewing, and one left unused lapses after the lifetime',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-session-renewal-'));
 const store=await openStore(join(dir,'accounts.json'));await store.create('person','pw');await store.create('idle','pw');
 let clock=Date.now();const sessionStore=createMemorySessionStore({now:()=>clock});
 const server=createAccountServer({store,sessionStore,sessionTtlMs:60*minute,now:()=>clock,runtime:{ensure:async()=>{throw Error('no workspace in this test');}},publicOrigin:origin});
 const base=await listen(server);
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});});
 const login=async username=>(await fetch(base+'/login',{method:'POST',headers:{origin},body:new URLSearchParams({username,password:'pw'}),redirect:'manual'})).headers.get('set-cookie');
 const signedIn=async cookie=>(await fetch(base+'/api/muse/identity',{headers:{cookie},redirect:'manual'})).status===200;
 const header=await login('person'),cookie=header.split(';')[0],token=cookie.slice(cookie.indexOf('=')+1),idle=(await login('idle')).split(';')[0];
 assert.match(header,/Max-Age=34560000/,'the cookie outlives any server-side lifetime');
 const issued=sessionStore.get(token).expiry;
 clock+=minute/2;assert.equal(await signedIn(cookie),true);await sessionStore.flush();
 assert.equal(sessionStore.get(token).expiry,issued,'a move shorter than a thirtieth of the lifetime is not written');
 for(let step=0;step<3;step++){clock+=50*minute;assert.equal(await signedIn(cookie),true);await sessionStore.flush();}
 assert.equal(sessionStore.get(token).expiry,clock+60*minute);
 assert.equal(await signedIn(idle),false);
});
