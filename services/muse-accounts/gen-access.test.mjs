import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createStopList,createViewers,resolveGenAccessOptions,QUOTA_DEFAULT_REASON} from './gen-access.mjs';

const quiet=()=>{};
async function dir(t){const path=await mkdtemp(join(tmpdir(),'muse-gen-access-'));t.after(()=>rm(path,{recursive:true,force:true}));return path;}

test('settings default to the console paths and reject an unknown stale policy',()=>{
 assert.deepEqual(resolveGenAccessOptions({}),{blockedFile:'/var/lib/muse-console/quota/blocked.json',staleOpen:true,viewersFile:'/var/lib/muse-console/access/viewers.json'});
 assert.equal(resolveGenAccessOptions({MUSE_QUOTA_STALE_OPEN:'off'}).staleOpen,false);
 assert.throws(()=>resolveGenAccessOptions({MUSE_QUOTA_STALE_OPEN:'yes'}),/MUSE_QUOTA_STALE_OPEN/);
 assert.throws(()=>resolveGenAccessOptions({MUSE_QUOTA_BLOCKED_FILE:'relative.json'}),/absolute/);
});

test('stop list answers from memory, rereads at most every recheck interval, keeps the last good list and opens when stale',async t=>{
 const root=await dir(t),file=join(root,'blocked.json');let clock=1_000_000;
 const list=createStopList({file,now:()=>clock,recheckMs:30000,staleMs:600000,onWarn:quiet});
 assert.equal(await list.check('u1'),null,'a missing file blocks nobody');
 await writeFile(file,JSON.stringify({version:1,generated_at:clock,month:'2026-11',blocked:[{account:'u1',quota_fen:500000,used_fen:501200,since:clock},{account:'u2'},{account:'u3',reason:'组长暂停了你的生成'}]}));
 assert.equal(await list.check('u1'),null,'no reread inside the recheck interval');
 clock+=30000;
 assert.deepEqual(await list.check('u1'),{reason:'你本月的额度 ¥5,000 已用完（已用 ¥5,012），请找主人或管理员在管理台加额度',limitFen:500000,usedFen:501200});
 assert.deepEqual(await list.check('u2'),{reason:QUOTA_DEFAULT_REASON});
 assert.deepEqual(await list.check('u3'),{reason:'组长暂停了你的生成'});
 assert.equal(await list.check('u4'),null);
 await writeFile(file,'{"version":1,"generated_at":');clock+=30000;
 assert.ok(await list.check('u1'),'an invalid file keeps the last good list');
 assert.equal(list.status().fileError,'invalid');
 clock+=600001;
 assert.equal(await list.check('u1'),null,'a list older than ten minutes is treated as empty');
 assert.equal(list.status().stale,true);
});

test('the stop list carries every quota for the quota view, and a bad quotas section keeps the last good list',async t=>{
 const root=await dir(t),file=join(root,'blocked.json');let clock=2_000_000;
 const list=createStopList({file,now:()=>clock,recheckMs:30000,staleMs:600000,onWarn:quiet});
 assert.deepEqual(await list.quota('u1'),{month:null,limitFen:null,usedFen:null,unpriced:null,blocked:false,enforced:false,generatedAt:null,stale:true});
 await writeFile(file,JSON.stringify({version:1,generated_at:clock,month:'2026-11',blocked:[{account:'u1',quota_fen:1000,used_fen:1200}],quotas:{u1:{quota_fen:1000,used_fen:1200},u2:{quota_fen:50000,used_fen:1234,unpriced:3,later:'ignored'}}}));
 clock+=30000;
 const reason='你本月的额度 ¥10 已用完（已用 ¥12），请找主人或管理员在管理台加额度';
 assert.deepEqual(await list.quota('u2'),{month:'2026-11',limitFen:50000,usedFen:1234,unpriced:3,blocked:false,enforced:true,generatedAt:2_000_000,stale:false});
 assert.deepEqual(await list.quota('u1'),{month:'2026-11',limitFen:1000,usedFen:1200,unpriced:null,blocked:true,reason,enforced:true,generatedAt:2_000_000,stale:false});
 assert.deepEqual(await list.quota('u9'),{month:'2026-11',limitFen:null,usedFen:null,unpriced:null,blocked:false,enforced:true,generatedAt:2_000_000,stale:false});
 assert.deepEqual(await list.check('u1'),{reason,limitFen:1000,usedFen:1200});
 assert.equal(await list.check('u2'),null,'a quota alone never blocks');
 for(const quotas of [[],{u2:{quota_fen:-1,used_fen:0}},{'bad id':{quota_fen:1,used_fen:0}},{u2:{quota_fen:1}}]){
  await writeFile(file,JSON.stringify({version:1,generated_at:clock,blocked:[],quotas}));clock+=30000;
  assert.equal((await list.quota('u2')).limitFen,50000,`a malformed quotas section keeps the last good list: ${JSON.stringify(quotas)}`);
 }
 await writeFile(file,JSON.stringify({version:1,generated_at:clock,blocked:[{account:'u5',quota_fen:100,used_fen:120,reason:'这个月的额度用完了，找组长 王五 加',kind:'used_up',lead_name:'王五'},
  {account:'u6',reason:'停用',kind:'other',lead_name:'x'.repeat(41)},{account:'u7',reason:'停用',lead_name:'名\u0007字'}],quotas:{u2:{quota_fen:50000,used_fen:1234}}}));clock+=30000;
 assert.deepEqual(await list.check('u5'),{reason:'这个月的额度用完了，找组长 王五 加',limitFen:100,usedFen:120,kind:'used_up',leadName:'王五'});
 assert.deepEqual(await list.check('u6'),{reason:'停用'},'an unknown kind and an overlong name are left out');
 assert.deepEqual(await list.check('u7'),{reason:'停用'},'a name with a control character is left out');
 const u5=await list.quota('u5');assert.deepEqual({kind:u5.kind,leadName:u5.leadName,blocked:u5.blocked},{kind:'used_up',leadName:'王五',blocked:true});
 clock+=600001;
 const old=await list.quota('u5');
 assert.deepEqual({stale:old.stale,blocked:old.blocked,enforced:old.enforced,limitFen:old.limitFen,kind:old.kind},{stale:true,blocked:false,enforced:false,limitFen:100,kind:undefined},'stale-open blocks nobody but still shows the last amounts');
 await writeFile(file,JSON.stringify({version:1,generated_at:clock,blocked:[]}));clock+=30000;
 const off=await list.quota('u2');
 assert.deepEqual({enforced:off.enforced,limitFen:off.limitFen,stale:off.stale},{enforced:false,limitFen:null,stale:false},'a list without quotas means the console is not enforcing');
});

test('stop list stays in force when stale-open is off',async t=>{
 const root=await dir(t),file=join(root,'blocked.json');let clock=5_000_000;
 await writeFile(file,JSON.stringify({version:1,generated_at:clock,blocked:[{account:'u1'}]}));
 const list=createStopList({file,staleOpen:false,now:()=>clock,onWarn:quiet});
 assert.ok(await list.check('u1'));clock+=3600000;
 assert.ok(await list.check('u1'));
});

test('stop list rejects malformed entries without dropping the previous list',async t=>{
 const root=await dir(t),file=join(root,'blocked.json');let clock=7_000_000;
 await writeFile(file,JSON.stringify({version:1,generated_at:clock,blocked:[{account:'u1'}]}));
 const list=createStopList({file,now:()=>clock,onWarn:quiet});assert.ok(await list.check('u1'));
 for(const bad of [{version:2,generated_at:clock,blocked:[]},{version:1,generated_at:clock,blocked:[{account:'bad id'}]},{version:1,blocked:[]}]){
  await writeFile(file,JSON.stringify(bad)+' '.repeat(Math.floor(Math.random()*50)));clock+=30000;
  assert.ok(await list.check('u1'));
 }
});

test('viewers: owner always, all and sees from a fresh file, owner only when missing, invalid or stale',async t=>{
 const root=await dir(t),file=join(root,'viewers.json');let clock=10_000_000;
 const viewers=createViewers({file,now:()=>clock,recheckMs:30000,staleMs:3600000,onWarn:quiet});
 assert.equal(await viewers.canSee('a','a'),true);
 assert.equal(await viewers.canSee('boss','a'),false,'missing file: owner only');
 await writeFile(file,JSON.stringify({version:1,generated_at:clock,all:['boss'],sees:{lead:['a','b']}}));clock+=30000;
 assert.equal(await viewers.canSee('boss','z'),true);
 assert.equal(await viewers.canSee('lead','b'),true);
 assert.equal(await viewers.canSee('lead','z'),false);
 assert.equal(await viewers.canSee('a','b'),false);
 clock+=3600001;
 assert.equal(await viewers.canSee('boss','z'),false,'stale file: owner only');
 await writeFile(file,JSON.stringify({version:1,generated_at:clock,all:['boss'],sees:{lead:'a'}}));clock+=30000;
 assert.equal(await viewers.canSee('boss','z'),false,'invalid file: owner only, no last-good fallback');
 assert.equal(viewers.status().usable,false);
});

test('viewers: by default a withdrawn view ends within a second, and nothing is checked before the second is up',async t=>{
 const root=await dir(t),file=join(root,'viewers.json');let clock=20_000_000;
 const viewers=createViewers({file,now:()=>clock,onWarn:quiet});
 await writeFile(file,JSON.stringify({version:1,generated_at:clock,all:[],sees:{lead:['a']}}));
 assert.equal(await viewers.canSee('lead','a'),true);
 await writeFile(file,JSON.stringify({version:1,generated_at:clock,all:[],sees:{lead:[]}}));
 clock+=999;
 assert.equal(await viewers.canSee('lead','a'),true,'inside the second: the copy in memory answers');
 clock+=1;
 assert.equal(await viewers.canSee('lead','a'),false,'one second after the last check: withdrawn');
 await writeFile(file,JSON.stringify({version:1,generated_at:clock,all:[],sees:{lead:['a']}}));clock+=1000;
 assert.equal(await viewers.canSee('lead','a'),true,'granted again a second later');
 await writeFile(file,'not json at all, same file name');
 clock+=500;
 assert.equal(await viewers.canSee('lead','a'),true,'no check before the second is up');
});

test('stop list keeps its 30-second check',async t=>{
 const root=await dir(t),file=join(root,'blocked.json');let clock=30_000_000;
 const list=createStopList({file,now:()=>clock,onWarn:quiet});
 await writeFile(file,JSON.stringify({version:1,generated_at:clock,blocked:[]}));
 assert.equal(await list.check('u1'),null);
 await writeFile(file,JSON.stringify({version:1,generated_at:clock,blocked:[{account:'u1'}]}));
 clock+=1000;
 assert.equal(await list.check('u1'),null,'a second later the stop list is not checked yet');
 clock+=29000;
 assert.ok(await list.check('u1'),'thirty seconds after the last check it is');
});
