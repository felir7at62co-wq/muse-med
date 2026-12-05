import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {scheduleSessionExpiry} from './session-expiry.mjs';
import {createMemorySessionStore,DEFAULT_SESSION_TTL_MS,openSessionStore,resolveSessionFile,resolveSessionTtlMs,SESSION_COOKIE_MAX_AGE_S} from './session-store.mjs';

async function fixture(t){const root=await mkdtemp(join(tmpdir(),'muse-sessions-'));t.after(()=>rm(root,{recursive:true,force:true}));return {root,file:join(root,'sessions.json')};}

test('durable session tokens are hashed at rest and survive reopening',async t=>{
 const {file}=await fixture(t),accountId='0123456789abcdef',expiry=Date.now()+60000;
 const first=await openSessionStore(file);const token=await first.issue({id:accountId,revision:3,expiry});
 const stored=await readFile(file,'utf8');assert.ok(!stored.includes(token));assert.match(stored,/"tokenHash":"[a-f0-9]{64}"/);
 if(process.platform!=='win32')assert.equal((await stat(file)).mode&0o077,0);
 const reopened=await openSessionStore(file);assert.deepEqual(reopened.get(token),{id:accountId,revision:3,expiry});
});

test('expired sessions are neither restored nor retained',async t=>{
 const {file}=await fixture(t);let clock=1000;const first=await openSessionStore(file,{now:()=>clock});const token=await first.issue({id:'0123456789abcdef',revision:1,expiry:2000});
 clock=2000;const reopened=await openSessionStore(file,{now:()=>clock});assert.equal(reopened.get(token),undefined);assert.equal(reopened.size(),0);assert.deepEqual(JSON.parse(await readFile(file,'utf8')).sessions,[]);
});

test('logout and account revocation remain effective after reopening',async t=>{
 const {file}=await fixture(t),sessions=await openSessionStore(file),expiry=Date.now()+60000;
 const loggedOut=await sessions.issue({id:'0123456789abcdef',revision:1,expiry});
 const reset=await sessions.issue({id:'0123456789abcdef',revision:1,expiry});
 const other=await sessions.issue({id:'fedcba9876543210',revision:1,expiry});
 assert.equal(await sessions.revoke(loggedOut),true);assert.equal(await sessions.revokeAccount('0123456789abcdef'),1);
 const reopened=await openSessionStore(file);assert.equal(reopened.get(loggedOut),undefined);assert.equal(reopened.get(reset),undefined);assert.deepEqual(reopened.get(other),{id:'fedcba9876543210',revision:1,expiry});
});

test('logout blocks in-memory lookup before its durable mutation completes',async()=>{
 const sessions=createMemorySessionStore(),expiry=Date.now()+60000,token=await sessions.issue({id:'0123456789abcdef',revision:1,expiry});
 const pending=sessions.revoke(token);assert.equal(sessions.get(token),undefined);assert.equal(await pending,true);
});

test('session deployment defaults stay bounded and old gateway configuration remains valid',async()=>{
 assert.equal(resolveSessionTtlMs({}),DEFAULT_SESSION_TTL_MS);assert.equal(DEFAULT_SESSION_TTL_MS,90*24*60*60*1000);
 assert.equal(SESSION_COOKIE_MAX_AGE_S,400*24*60*60);
 assert.equal(resolveSessionTtlMs({MUSE_SESSION_TTL_MS:'86400000'}),86400000);
 for(const value of ['', '0','59999','7776000001','forever'])assert.throws(()=>resolveSessionTtlMs({MUSE_SESSION_TTL_MS:value}),/MUSE_SESSION_TTL_MS/);
 const accountFile=join(tmpdir(),'muse-private','accounts.json');assert.equal(resolveSessionFile(accountFile,undefined),join(tmpdir(),'muse-private','sessions.json'));
 assert.throws(()=>resolveSessionFile(accountFile,'sessions.json'),/absolute/);
});

test('long session expiry is scheduled in bounded timeout segments',()=>{
 let clock=0,expired=0,cleared;const scheduled=[];
 const setTimer=(callback,delay)=>{const timer={callback,delay,unref(){}};scheduled.push(timer);return timer;};
 const cancel=scheduleSessionExpiry(3000000000,()=>{expired++;},{now:()=>clock,setTimer,clearTimer:timer=>{cleared=timer;}});
 assert.equal(scheduled[0].delay,2147483647);clock=2147483647;scheduled[0].callback();assert.equal(scheduled[1].delay,852516353);assert.equal(expired,0);
 clock=3000000000;scheduled[1].callback();assert.equal(expired,1);cancel();assert.equal(cleared,scheduled[1]);
});

test('a renewed login moves its expiry later, and the move survives reopening',async t=>{
 const {file}=await fixture(t);let clock=1000;const first=await openSessionStore(file,{now:()=>clock});
 const token=await first.issue({id:'0123456789abcdef',revision:2,expiry:5000});
 assert.equal(await first.extend(token,9000),true);assert.deepEqual(first.get(token),{id:'0123456789abcdef',revision:2,expiry:9000});
 assert.equal(await first.extend(token,8000),false,'an earlier expiry changes nothing');assert.equal(first.get(token).expiry,9000);
 assert.equal(await first.extend('unknown-token',20000),false);assert.equal(await first.extend(token,Number.NaN),false);
 clock=6000;const reopened=await openSessionStore(file,{now:()=>clock});assert.deepEqual(reopened.get(token),{id:'0123456789abcdef',revision:2,expiry:9000});
});

test('a revoked or expired login cannot be renewed back',async()=>{
 let clock=1000;const sessions=createMemorySessionStore({now:()=>clock});
 const revoked=await sessions.issue({id:'0123456789abcdef',revision:1,expiry:5000}),expired=await sessions.issue({id:'0123456789abcdef',revision:1,expiry:2000});
 const pending=sessions.revoke(revoked);assert.equal(await sessions.extend(revoked,9000),false);await pending;assert.equal(sessions.get(revoked),undefined);
 clock=2000;assert.equal(await sessions.extend(expired,9000),false);assert.equal(sessions.get(expired),undefined);
 const signedOut=await sessions.issue({id:'0123456789abcdef',revision:1,expiry:5000});await sessions.revokeAccount('0123456789abcdef');assert.equal(await sessions.extend(signedOut,9000),false);
});

test('an ended login keeps the reason it ended with, for at most as many tokens as the session capacity (P-C31)',async()=>{
 let clock=1000;const sessions=createMemorySessionStore({now:()=>clock,maxSessions:3}),alice='0123456789abcdef',bob='fedcba9876543210';
 const signedOut=await sessions.issue({id:alice,revision:1,expiry:9000}),first=await sessions.issue({id:bob,revision:1,expiry:9000}),second=await sessions.issue({id:bob,revision:1,expiry:9000});
 assert.equal(sessions.ended(signedOut),undefined,'a live login has not ended');
 const pending=sessions.revoke(signedOut,'session_signed_out');assert.equal(sessions.ended(signedOut),'session_signed_out','the reason is readable before the revocation is saved');await pending;
 assert.equal(await sessions.revokeAccount(bob,'account_disabled'),2);assert.equal(sessions.ended(first),'account_disabled');assert.equal(sessions.ended(second),'account_disabled');
 const lapsed=await sessions.issue({id:alice,revision:1,expiry:2000});clock=2000;
 assert.equal(sessions.get(lapsed),undefined);assert.equal(sessions.ended(lapsed),'session_expired','a record past its expiry reads as expired');
 await sessions.issue({id:alice,revision:1,expiry:9000});assert.equal(sessions.ended(lapsed),'session_expired','cleaning the expired record keeps its reason');
 assert.equal(sessions.ended(signedOut),undefined,'the oldest reason makes room at capacity');assert.equal(sessions.ended('never-issued'),undefined);
});

test('at capacity the login used longest ago makes room',async()=>{
 const sessions=createMemorySessionStore({now:()=>1000,maxSessions:2});
 const kept=await sessions.issue({id:'0123456789abcdef',revision:1,expiry:5000}),idle=await sessions.issue({id:'fedcba9876543210',revision:1,expiry:6000});
 await sessions.extend(kept,9000);
 const fresh=await sessions.issue({id:'0123456789abcdef',revision:1,expiry:8000});
 assert.equal(sessions.size(),2);assert.equal(sessions.get(idle),undefined);assert.equal(sessions.get(kept).expiry,9000);assert.equal(sessions.get(fresh).expiry,8000);
});

test('session expiry waits for a renewed login and expires once renewal stops',()=>{
 let clock=0,expired=0,latest=1000;const scheduled=[];
 const setTimer=(callback,delay)=>{const timer={callback,delay,unref(){}};scheduled.push(timer);return timer;};
 scheduleSessionExpiry(1000,()=>{expired++;},{now:()=>clock,setTimer,clearTimer(){},current:()=>latest});
 latest=4000;clock=1000;scheduled[0].callback();assert.equal(expired,0);assert.equal(scheduled[1].delay,3000);
 clock=4000;scheduled[1].callback();assert.equal(expired,1);
 clock=0;let gone=0;scheduleSessionExpiry(1000,()=>{gone++;},{now:()=>clock,setTimer,clearTimer(){},current:()=>undefined});
 clock=1000;scheduled.at(-1).callback();assert.equal(gone,1,'a revoked login (no current expiry) expires at its old time');
});
