import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createNotifier} from './notify.mjs';
import {createMonitor} from './monitor.mjs';
import {openLedger} from './store.mjs';
import {T0,base} from './fixtures.mjs';

const SEC=1000;
const line={key:'deepseek|official-a|deepseek-official',supplier:'deepseek',supplier_account:'official-a',route:'deepseek-official'};
const stub=()=>{
 const queue=[];
 return {queue,check:()=>queue.splice(0)};
};
const open=()=>({type:'open',reason:'no_balance',line,startedAt:T0,openedAt:T0,refusals:3,lastSuccessAt:null});

test('a notice goes to every sink and counts as delivered when one takes it',async()=>{
 const monitor=stub(),got=[];
 const notifier=createNotifier({monitor,sinks:[()=>{throw new Error('muse down');},(text)=>{got.push(text);}],clock:()=>T0});
 monitor.queue.push(open());
 await notifier.tick();
 assert.equal(got.length,1);
 assert.ok(got[0].startsWith('【花费监控】'));
 assert.equal(notifier.pending(),0);
 await notifier.tick();
 assert.equal(got.length,1);
});

test('a notice that no sink took is retried on the next tick',async()=>{
 const monitor=stub(),got=[];
 let up=false;
 const notifier=createNotifier({monitor,sinks:[(text)=>{if(!up)throw new Error('offline');got.push(text);}],clock:()=>T0});
 monitor.queue.push(open());
 await notifier.tick();
 assert.equal(notifier.pending(),1);
 assert.equal(got.length,0);
 up=true;
 await notifier.tick();
 assert.equal(got.length,1);
 assert.equal(notifier.pending(),0);
 assert.ok(notifier.errors().length>=1);
});

test('after 20 failed rounds a notice is listed as failed instead of retried forever',async()=>{
 const monitor=stub();
 const notifier=createNotifier({monitor,sinks:[()=>{throw new Error('offline');}],clock:()=>T0});
 monitor.queue.push(open());
 for(let i=0;i<20;i++)await notifier.tick();
 assert.equal(notifier.pending(),0);
 assert.equal(notifier.failed().length,1);
 assert.equal(notifier.failed()[0].type,'open');
});

test('two ticks at once do not send a notice twice',async()=>{
 const monitor=stub(),got=[];
 let release;
 const gate=new Promise(r=>{release=r;});
 const notifier=createNotifier({monitor,sinks:[async(text)=>{await gate;got.push(text);}],clock:()=>T0});
 monitor.queue.push(open());
 const first=notifier.tick(),second=notifier.tick();
 release();
 await Promise.all([first,second]);
 assert.equal(got.length,1);
});

test('a failing count query does not stop the alert; the text says the counts are missing',async()=>{
 const monitor=stub(),got=[];
 const notifier=createNotifier({monitor,impactOf:()=>{throw new Error('db busy');},sinks:[(text)=>{got.push(text);}],clock:()=>T0});
 monitor.queue.push(open());
 await notifier.tick();
 assert.ok(got[0].includes('这次没查到'));
 assert.equal(notifier.errors().length,1);
});

test('top-up page and fallback lines come from the owner configuration',async()=>{
 const monitor=stub(),got=[];
 const notifier=createNotifier({monitor,sinks:[(text)=>{got.push(text);}],clock:()=>T0,topupUrls:{deepseek:'https://example.test/pay'},fallbacks:{[line.key]:['jubian/default']}});
 monitor.queue.push(open());
 await notifier.tick();
 assert.ok(got[0].includes('https://example.test/pay'));
 assert.ok(got[0].includes('jubian/default'));
});

test('refusals written to the ledger reach the owner with counts and a last success from the ledger',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-ledger-notify-'));
 const monitor=createMonitor(),got=[];
 const ledger=openLedger(join(dir,'ledger.sqlite'),{clock:()=>T0+90*SEC,observer:row=>monitor.observe(row)});
 t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
 ledger.append(base({source_key:'good',started_at:T0-600*SEC,finished_at:T0-599*SEC}));
 const refusedRow=(i)=>base({
  source_key:`refused-${i}`,outcome:'rejected',http_status:402,
  units_state:'unknown',input_tokens:null,cache_read_tokens:null,output_tokens:null,
  cost_state:'free',cost_micros:0,cost_basis:'none',cost_price_version:null,currency:null,
  started_at:T0+i*30*SEC,finished_at:T0+i*30*SEC+200,bot_id:'bot-a',task:'t1',
 });
 for(let i=0;i<3;i++)assert.equal(ledger.append(refusedRow(i)).status,'stored');
 const notifier=createNotifier({monitor,impactOf:l=>ledger.impact(l,T0-24*3600e3),sinks:[(text)=>{got.push(text);}],clock:()=>T0+90*SEC});
 await notifier.tick();
 assert.equal(got.length,1);
 assert.ok(got[0].includes('被拒'));
 assert.ok(got[0].includes('4 次调用'));
 assert.ok(got[0].includes('1 人'));
 assert.ok(got[0].includes('11月25日 13:35'));
 assert.ok(!got[0].includes('近期没有成功记录'));
});

test('the error list keeps only the last 200',async()=>{
 const monitor=stub();
 const notifier=createNotifier({monitor,sinks:[()=>{throw new Error('offline');}],clock:()=>T0});
 for(let i=0;i<250;i++)monitor.queue.push(open());
 await notifier.tick();
 assert.equal(notifier.errors().length,200);
});
