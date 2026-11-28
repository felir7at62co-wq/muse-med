import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from './store.mjs';
import {validatePatch,effective,allowanceFor,DEFAULTS} from './settings.mjs';
import {T0,DAY,memoryStore} from './fixtures.mjs';

test('settings are validated, logged, and an invalid stored value falls back to its default', ()=>{
 assert.equal(validatePatch({perPersonDaily:5}).ok,true);
 for(const bad of [{perPersonDaily:-1},{perPersonDaily:1.5},{unknown:1},{},{botAccounts:['a','a']},{botAccounts:'x'},{retryMinutes:[]},{accountDaily:{'x y':1}},null,[]]){
  assert.equal(validatePatch(bad).ok,false,JSON.stringify(bad));
 }
 const store=memoryStore();
 store.setSetting('perPersonDaily',7,'acc',T0);
 store.setSetting('perPersonDaily',9,'acc',T0+1);
 assert.equal(effective(store.settings()).perPersonDaily,9);
 assert.deepEqual(store.settingsLog(5).map(r=>[r.old,r.new]),[['7','9'],[null,'7']]);
 assert.equal(effective({perPersonDaily:'many'}).perPersonDaily,DEFAULTS.perPersonDaily);
 const settings=effective({botAccounts:['b'],accountDaily:{c:5}});
 assert.deepEqual(allowanceFor(settings,'b'),{cap:2500,bot:true});
 assert.deepEqual(allowanceFor(settings,'c'),{cap:5,bot:false});
 assert.deepEqual(allowanceFor(settings,'z'),{cap:200,bot:false});
});

test('objects: the best qualifying unexpired object wins, duplicates are ignored, expiry removes rows', ()=>{
 const store=memoryStore();
 const add=(sha,edge,expires)=>store.addObject({platform:'hongguo',workId:'1',episode:1,width:edge,height:edge*2,shortEdge:edge,bytes:1,sha256:sha.padEnd(64,'0'),tosKey:`k/${sha}`,createdAt:T0,expiresAt:expires});
 add('a',480,T0+DAY);add('b',1080,T0+DAY);add('c',720,T0-1);
 assert.equal(store.findObject('hongguo','1',1,'auto',T0).tos_key,'k/b');
 assert.equal(store.findObject('hongguo','1',1,'720p',T0).tos_key,'k/b');
 assert.equal(store.findObject('hongguo','1',1,'1080p',T0).tos_key,'k/b');
 assert.equal(store.findObject('hongguo','2',1,'auto',T0),undefined);
 const first=add('a',480,T0+DAY),second=add('a',480,T0+DAY);
 assert.equal(first.id,second.id);
 assert.equal(store.expireObjects(T0),1);
 assert.equal(store.expireObjects(T0+2*DAY),2);
});

test('tiers: transcription takes the smallest copy, other tiers only full copies, and the same bytes uncapped clear the mark', ()=>{
 const store=memoryStore();
 const add=(sha,edge,capped)=>store.addObject({platform:'hongguo',workId:'1',episode:1,width:edge,height:edge*2,shortEdge:edge,bytes:1,sha256:sha.padEnd(64,'0'),
  tosKey:`k/${sha}`,capped,createdAt:T0,expiresAt:T0+DAY});
 add('s',480,true);
 assert.equal(store.findObject('hongguo','1',1,'small',T0).tos_key,'k/s');
 assert.equal(store.findObject('hongguo','1',1,'auto',T0),undefined);
 assert.equal(store.bestObject('hongguo','1',1,T0).tos_key,'k/s');
 add('f',720,false);
 assert.equal(store.findObject('hongguo','1',1,'small',T0).tos_key,'k/s');
 assert.equal(store.findObject('hongguo','1',1,'auto',T0).tos_key,'k/f');
 assert.equal(store.bestObject('hongguo','1',1,T0).tos_key,'k/f');
 assert.equal(add('s',480,true).capped,1);
 assert.equal(add('s',480,false).capped,0);
 assert.equal(add('s',480,true).capped,0);
});

test('transactions roll back and the schema version is checked', ()=>{
 const store=memoryStore();
 assert.throws(()=>store.transaction(()=>{store.addUsage('a','2026-11-28',1);throw new Error('boom');}),/boom/);
 assert.equal(store.usedOn('a','2026-11-28'),0);
 store.addUsage('a','2026-11-28',2);store.addUsage('a','2026-11-28',3);store.addUsage('b','2026-11-28',1);
 assert.deepEqual(store.usageTotals('2026-11-28'),{accounts:2,episodes:6});
 const path=`/tmp/muse-source-schema-${process.pid}.sqlite`;
 const other=openStore(path);
 other.db.prepare("UPDATE meta SET value='99' WHERE key='schema'").run();
 other.close();
 assert.throws(()=>openStore(path),/schema 99/);
});
