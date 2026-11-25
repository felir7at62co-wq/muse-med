import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createMonitor,classify,lineKey} from './monitor.mjs';
import {T0,obs,refused,fine} from './fixtures.mjs';

const SEC=1000,MIN=60*SEC;
const feed=(m,rows)=>{for(const row of rows)m.observe(row);};

test('classify separates money, auth, rate limits, other failures and never-sent calls',()=>{
 assert.equal(classify(obs()),'ok');
 assert.equal(classify(obs({outcome:'rejected',http_status:402})),'money');
 assert.equal(classify(obs({outcome:'rejected',http_status:400,supplier_code:'Insufficient Balance'})),'money');
 assert.equal(classify(obs({outcome:'rejected',http_status:200,supplier_code:'Arrearage'})),'money');
 assert.equal(classify(obs({outcome:'rejected',http_status:401})),'auth');
 assert.equal(classify(obs({outcome:'rejected',http_status:403})),'auth');
 assert.equal(classify(obs({outcome:'rejected',http_status:429})),'rate');
 assert.equal(classify(obs({outcome:'failed_billed',http_status:500})),'other');
 assert.equal(classify(obs({outcome:'unknown',http_status:null})),'other');
 assert.equal(classify(obs({outcome:'not_sent',http_status:null})),null);
});

test('three 402s in two minutes with no success open one incident, once',()=>{
 const m=createMonitor();
 feed(m,[0,30*SEC,60*SEC].map(d=>refused(T0+d)));
 const first=m.check(T0+90*SEC);
 assert.equal(first.length,1);
 assert.equal(first[0].type,'open');
 assert.equal(first[0].reason,'no_balance');
 assert.equal(first[0].refusals,3);
 assert.equal(first[0].startedAt,T0+100);
 assert.equal(first[0].lastSuccessAt,null);
 feed(m,[100*SEC,110*SEC,120*SEC].map(d=>refused(T0+d)));
 assert.deepEqual(m.check(T0+130*SEC),[]);
 assert.equal(m.open().length,1);
});

test('a single 402 among successes raises nothing',()=>{
 const m=createMonitor();
 feed(m,[fine(T0),fine(T0+10*SEC),refused(T0+20*SEC),fine(T0+30*SEC),fine(T0+40*SEC)]);
 assert.deepEqual(m.check(T0+50*SEC),[]);
});

test('refusals with a success in the same two minutes are not an incident',()=>{
 const m=createMonitor();
 feed(m,[refused(T0),refused(T0+20*SEC),refused(T0+40*SEC),fine(T0+60*SEC)]);
 assert.deepEqual(m.check(T0+70*SEC),[]);
});

test('three refusals in a row on a quiet line open an incident even when they are far apart',()=>{
 const m=createMonitor();
 feed(m,[fine(T0),refused(T0+10*MIN),refused(T0+30*MIN),refused(T0+50*MIN)]);
 const notices=m.check(T0+51*MIN);
 assert.equal(notices.length,1);
 assert.equal(notices[0].reason,'no_balance');
 assert.equal(notices[0].startedAt,T0+10*MIN+100);
});

test('three 401 or 403 answers are reported as refused, not as no money',()=>{
 const m=createMonitor();
 feed(m,[0,1,2].map(i=>obs({outcome:'rejected',http_status:403,started_at:T0+i*10*MIN,finished_at:T0+i*10*MIN+50})));
 const notices=m.check(T0+25*MIN);
 assert.equal(notices.length,1);
 assert.equal(notices[0].reason,'refused');
});

test('429 floods only remind and are not called out of money',()=>{
 const m=createMonitor();
 feed(m,Array.from({length:40},(_,i)=>obs({outcome:'rejected',http_status:429,started_at:T0+i*5*SEC,finished_at:T0+i*5*SEC+50})));
 const notices=m.check(T0+200*SEC);
 assert.equal(notices.length,1);
 assert.equal(notices[0].reason,'rate_limited');
});

test('a worse reason is announced once as a change',()=>{
 const m=createMonitor();
 feed(m,Array.from({length:40},(_,i)=>obs({outcome:'rejected',http_status:429,started_at:T0+i*5*SEC,finished_at:T0+i*5*SEC+50})));
 assert.equal(m.check(T0+200*SEC)[0].reason,'rate_limited');
 feed(m,[refused(T0+210*SEC),refused(T0+220*SEC),refused(T0+230*SEC)]);
 const changed=m.check(T0+240*SEC);
 assert.equal(changed.length,1);
 assert.equal(changed[0].type,'changed');
 assert.equal(changed[0].reason,'no_balance');
 assert.equal(changed[0].from,'rate_limited');
 assert.deepEqual(m.check(T0+250*SEC),[]);
});

test('a tenfold jump in refusals is announced again',()=>{
 const m=createMonitor();
 feed(m,[0,10,20].map(d=>refused(T0+d*SEC)));
 assert.equal(m.check(T0+30*SEC)[0].type,'open');
 feed(m,Array.from({length:40},(_,i)=>refused(T0+(40+i)*SEC)));
 const worse=m.check(T0+90*SEC);
 assert.equal(worse.length,1);
 assert.equal(worse[0].type,'worse');
 assert.ok(worse[0].refusals>=30);
 assert.deepEqual(m.check(T0+95*SEC),[]);
});

test('five quiet minutes of successes end the incident, once',()=>{
 const m=createMonitor();
 feed(m,[0,30,60].map(d=>refused(T0+d*SEC)));
 assert.equal(m.check(T0+90*SEC)[0].type,'open');
 feed(m,Array.from({length:12},(_,i)=>fine(T0+(100+i*30)*SEC)));
 assert.deepEqual(m.check(T0+200*SEC),[]);
 const done=m.check(T0+(60+301)*SEC);
 assert.equal(done.length,1);
 assert.equal(done[0].type,'recovered');
 assert.equal(done[0].refusals,3);
 assert.deepEqual(m.check(T0+(60+330)*SEC),[]);
 assert.equal(m.open().length,0);
});

test('without new calls an incident is not declared over',()=>{
 const m=createMonitor();
 feed(m,[0,30,60].map(d=>refused(T0+d*SEC)));
 m.check(T0+90*SEC);
 assert.deepEqual(m.check(T0+30*MIN),[]);
 assert.equal(m.open().length,1);
});

test('calls that were never sent are not counted',()=>{
 const m=createMonitor();
 feed(m,Array.from({length:10},(_,i)=>obs({outcome:'not_sent',http_status:null,started_at:T0+i*SEC})));
 assert.deepEqual(m.check(T0+MIN),[]);
});

test('a call row still waiting for its result is data but not an attempt',()=>{
 const m=createMonitor();
 feed(m,[fine(T0),obs({outcome:'unknown',http_status:null,started_at:T0+SEC}),obs({outcome:'unknown',http_status:null,started_at:T0+2*SEC}),obs({outcome:'unknown',http_status:null,started_at:T0+3*SEC})]);
 assert.deepEqual(m.check(T0+10*SEC),[]);
});

test('a line that normally has traffic and then has none is reported once, and again when it returns',()=>{
 const m=createMonitor();
 feed(m,Array.from({length:13},(_,i)=>fine(T0+i*MIN)));
 const last=T0+12*MIN;
 assert.deepEqual(m.check(last+4*MIN),[]);
 const gone=m.check(last+5*MIN+SEC);
 assert.equal(gone.length,1);
 assert.equal(gone[0].type,'no_data');
 assert.equal(gone[0].since,last+100);
 assert.deepEqual(m.check(last+20*MIN),[]);
 m.observe(fine(last+30*MIN));
 const back=m.check(last+31*MIN);
 assert.equal(back.length,1);
 assert.equal(back[0].type,'no_data_recovered');
 assert.deepEqual(m.check(last+32*MIN),[]);
});

test('a line with little traffic is not reported when it goes quiet',()=>{
 const m=createMonitor();
 feed(m,[fine(T0),fine(T0+20*MIN),fine(T0+40*MIN)]);
 assert.deepEqual(m.check(T0+3*60*MIN),[]);
});

test('when every usual line goes silent together one notice is sent for the whole ledger',()=>{
 const m=createMonitor();
 for(const route of ['route-a','route-b'])feed(m,Array.from({length:13},(_,i)=>fine(T0+i*MIN,{route})));
 const notices=m.check(T0+12*MIN+6*MIN);
 assert.equal(notices.length,1);
 assert.equal(notices[0].type,'no_data_all');
 assert.equal(notices[0].lines.length,2);
 m.observe(fine(T0+40*MIN,{route:'route-a'}));
 const after=m.check(T0+41*MIN);
 assert.deepEqual(after.map(n=>n.type),['no_data_all_recovered','no_data']);
 assert.equal(after[1].line.route,'route-b');
});

test('one silent line while another still runs is reported on its own',()=>{
 const m=createMonitor();
 for(const route of ['route-a','route-b'])feed(m,Array.from({length:13},(_,i)=>fine(T0+i*MIN,{route})));
 feed(m,Array.from({length:10},(_,i)=>fine(T0+(13+i)*MIN,{route:'route-b'})));
 const notices=m.check(T0+22*MIN+30*SEC);
 assert.equal(notices.length,1);
 assert.equal(notices[0].type,'no_data');
 assert.equal(notices[0].line.route,'route-a');
});

test('a retired line raises no alert for going silent',()=>{
 const m=createMonitor({ignore:[lineKey(obs())]});
 feed(m,Array.from({length:13},(_,i)=>fine(T0+i*MIN)));
 assert.deepEqual(m.check(T0+60*MIN),[]);
 const other=createMonitor();
 feed(other,Array.from({length:13},(_,i)=>fine(T0+i*MIN)));
 other.retire(lineKey(obs()));
 assert.deepEqual(other.check(T0+60*MIN),[]);
});

test('thresholds can be changed per group',()=>{
 const m=createMonitor({config:{money:{min:2}}});
 feed(m,[refused(T0),refused(T0+SEC)]);
 assert.equal(m.check(T0+2*SEC).length,1);
});

test('a success stored first but finished later than the refusals gives a sound incident and no repeated worse notice',()=>{
 const m=createMonitor();
 m.observe(fine(T0+10*MIN));
 feed(m,[0,1,2].map(i=>obs({outcome:'rejected',http_status:401,started_at:T0+i*SEC,finished_at:T0+i*SEC+50})));
 const opened=m.check(T0+11*MIN);
 assert.equal(opened.length,1);
 assert.equal(opened[0].type,'open');
 assert.ok(opened[0].refusals>=1);
 assert.ok(Number.isFinite(opened[0].startedAt));
 for(let i=1;i<=5;i++)assert.deepEqual(m.check(T0+(11+i)*MIN),[]);
});

test('a worse notice needs a count that really grew',()=>{
 const m=createMonitor();
 feed(m,[refused(T0),refused(T0+10*SEC),refused(T0+20*SEC)]);
 assert.equal(m.check(T0+30*SEC)[0].type,'open');
 for(let i=1;i<=5;i++)assert.deepEqual(m.check(T0+30*SEC+i*MIN),[]);
});

test('a line that runs in a burst each hour is not reported as silent',()=>{
 const m=createMonitor();
 const notices=[];
 for(let h=0;h<3;h++){
  const start=T0+h*60*MIN;
  feed(m,Array.from({length:20},(_,i)=>fine(start+i*2*SEC)));
  for(let k=1;k<=59;k++)notices.push(...m.check(start+k*MIN));
 }
 assert.deepEqual(notices,[]);
});

test('a line with calls in many different minutes counts as usual even if each minute is light',()=>{
 const m=createMonitor({config:{silence:{minActiveMinutes:5}}});
 feed(m,Array.from({length:6},(_,i)=>fine(T0+i*3*MIN)));
 const notices=m.check(T0+15*MIN+6*MIN);
 assert.equal(notices.length,1);
 assert.equal(notices[0].type,'no_data');
});
