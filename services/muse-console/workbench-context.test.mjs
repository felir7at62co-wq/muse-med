import test from 'node:test';
import assert from 'node:assert/strict';
import {contextFixture} from './test/workbench-context-fixture.mjs';

const marker=html=>/data-live-context="([0-9a-f]{64})"/.exec(html)?.[1];
const token=html=>/name="csrf" value="([^"]+)"/.exec(html)?.[1];

test('full pages and regions identify the checked account, independent of its display name and session values',async t=>{
 const f=await contextFixture();t.after(()=>f.close());
 const full=await (await fetch(f.origin+f.confirmPath())).text(),part=await (await fetch(f.origin+f.path+'&part=wb')).text();
 const a=marker(full);assert.equal(typeof a==='string',true);assert.equal(a===marker(part),true);
 assert.equal(a===token(full),false);assert.equal(await f.markerRefusedAsFormToken(a),true);
 f.rotateSession();
 const rotated=await (await fetch(f.origin+f.confirmPath())).text();
 assert.equal(a===marker(rotated),true,'the page marker contains no session value');
 assert.equal(token(full)===token(rotated),false,'existing form fields still distinguish sessions');
 f.switchTo('B');
 const b=await (await fetch(f.origin+f.confirmPath())).text();
 assert.equal(typeof marker(b)==='string',true);assert.equal(a===marker(b),false,'identical display names do not identify an account');
 assert.equal(await f.markerRefusedAsFormToken(marker(b)),true);assert.equal(f.calls.generation,0);assert.equal(f.calls.posts,0);
});

test('withdrawal reports either an unavailable workbench or a readable page without editable forms under the same account',async t=>{
 const f=await contextFixture({member:true});t.after(()=>f.close());
 const read=async()=>await (await fetch(f.origin+f.path+'&part=wb')).text();
 const initial=await read();assert.equal(!!token(initial),true);assert.equal(initial.includes('data-live-reset'),false);
 f.withdraw();
 const unavailable=await read();assert.equal(marker(initial)===marker(unavailable),true);assert.equal(unavailable.includes('data-live-reset'),true);assert.equal(!!token(unavailable),false);
 f.restore();f.withdraw({keepRead:true});
 const readable=await read();assert.equal(marker(initial)===marker(readable),true);assert.equal(readable.includes('data-live-reset'),false);assert.equal(!!token(readable),false);
 assert.equal(readable.includes('<video '),true,'view permission is separate from project membership');
 assert.equal(f.calls.generation,0);assert.equal(f.calls.posts,0);
});
