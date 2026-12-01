import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSpendWatch,SPEND_DEFAULTS,yuan} from './spend.mjs';
import {renderNotice} from './notice.mjs';
import {createNotifier} from './notify.mjs';
import {T0,spend} from './fixtures.mjs';

const feed=(watch,rows)=>{for(const row of rows)watch.observe(row);};
const hundreds=n=>Array.from({length:n},()=>spend(yuan(100)));

test('a day below the limit raises nothing, and exactly the limit is not over it',()=>{
 const w=createSpendWatch({config:{dailyLimitMicros:yuan(3000)}});
 feed(w,hundreds(30));
 assert.deepEqual(w.check(T0),[]);
});

test('passing the limit gives one notice, and another at each further multiple',()=>{
 const w=createSpendWatch({config:{dailyLimitMicros:yuan(3000)}});
 feed(w,hundreds(31));
 const first=w.check(T0);
 assert.equal(first.length,1);
 assert.equal(first[0].type,'spend_over');
 assert.equal(first[0].step,1);
 assert.equal(first[0].totalMicros,yuan(3100));
 assert.equal(first[0].calls,31);
 feed(w,hundreds(4));
 assert.deepEqual(w.check(T0),[]);
 feed(w,hundreds(26));
 const second=w.check(T0);
 assert.equal(second.length,1);
 assert.equal(second[0].step,2);
 assert.deepEqual(w.check(T0),[]);
});

test('calls that raise an approval card are not counted here, and a call just under the line is',()=>{
 const w=createSpendWatch();
 feed(w,[spend(yuan(1000)),spend(yuan(1500)),spend(yuan(5000))]);
 assert.deepEqual(w.check(T0),[]);
 assert.equal(w.snapshot().length,0);
 w.observe(spend(yuan(999.99)));
 assert.equal(w.snapshot()[0].totalMicros,yuan(999.99));
});

test('every channel counts and the notice says where the money came from',()=>{
 const w=createSpendWatch({config:{dailyLimitMicros:yuan(1000)}});
 feed(w,[
  spend(yuan(400),{channel:'feishu_dm',payer_id:'u2'}),
  spend(yuan(300),{channel:'schedule'}),
  spend(yuan(200),{channel:'bot',payer_id:'u3'}),
  spend(yuan(150),{channel:null}),
  spend(yuan(100),{channel:'muse'}),
 ]);
 const [notice]=w.check(T0);
 assert.equal(notice.totalMicros,yuan(1150));
 assert.equal(notice.channels.length,5);
 assert.equal(notice.payers,3);
 assert.equal(notice.topPayerMicros,yuan(550));
 assert.equal(notice.maxMicros,yuan(400));
 const text=renderNotice(notice);
 for(const part of ['11月25日','合计已超过 ¥1,000','合计至少 ¥1,150.00','共 5 次调用、3 人','单笔都在 ¥1,000 以下','飞书私聊 ¥400.00（1 次）','定时','别的 Bot','没有条子','最多的一位花了 ¥550.00','最大一笔 ¥400.00','不会停活','不会拦截']){
  assert.ok(text.includes(part),part);
 }
 assert.ok(!text.includes('没算进去'));
});

test('cost that is not known is counted apart and never added as zero',()=>{
 const w=createSpendWatch({config:{dailyLimitMicros:yuan(100)}});
 feed(w,[spend(null,{cost_state:'unpriced'}),spend(null,{cost_state:'units_unknown'}),spend(yuan(150))]);
 const [notice]=w.check(T0);
 assert.equal(notice.unknown,2);
 assert.equal(notice.totalMicros,yuan(150));
 const text=renderNotice(notice);
 assert.ok(text.includes('另有 2 次调用没有价格或用量，没算进去，实际可能更多'));
 assert.ok(text.includes('合计至少'));
});

test('a day with only unknown cost raises nothing but shows the unknown calls',()=>{
 const w=createSpendWatch({config:{dailyLimitMicros:yuan(100)}});
 feed(w,[spend(null,{cost_state:'unpriced'}),spend(null,{cost_state:'units_unknown'}),spend(null,{cost_state:'outcome_unknown',outcome:'unknown'})]);
 assert.deepEqual(w.check(T0),[]);
 const [day]=w.snapshot();
 assert.equal(day.unknown,3);
 assert.equal(day.totalMicros,0);
});

test('a result row settles the pending call it belongs to',()=>{
 const w=createSpendWatch();
 w.observe(spend(null,{entry_id:'c1',cost_state:'outcome_unknown',outcome:'unknown'}));
 assert.equal(w.snapshot()[0].unknown,1);
 w.observe(spend(yuan(200),{kind:'result',entry_id:'r1',ref_entry_id:'c1'}));
 const [day]=w.snapshot();
 assert.equal(day.unknown,0);
 assert.equal(day.totalMicros,yuan(200));
 assert.equal(day.calls,1);
});

test('a result that turns out free removes the unknown mark without adding money',()=>{
 const w=createSpendWatch();
 w.observe(spend(null,{entry_id:'c2',cost_state:'outcome_unknown',outcome:'unknown'}));
 w.observe(spend(0,{kind:'result',entry_id:'r2',ref_entry_id:'c2',cost_state:'free'}));
 const [day]=w.snapshot();
 assert.equal(day.unknown,0);
 assert.equal(day.totalMicros,0);
});

test('calls that were never sent or were rejected are not money',()=>{
 const w=createSpendWatch();
 feed(w,[spend(0,{outcome:'not_sent',cost_state:'free'}),spend(0,{outcome:'rejected',cost_state:'free'})]);
 assert.equal(w.snapshot().length,0);
});

test('days are Beijing calendar days',()=>{
 const w=createSpendWatch({config:{dailyLimitMicros:yuan(100)}});
 const before=Date.UTC(2026,10,25,15,59,0);
 const after=Date.UTC(2026,10,25,16,1,0);
 feed(w,[spend(yuan(80),{started_at:before}),spend(yuan(80),{started_at:after})]);
 assert.deepEqual(w.check(after),[]);
 w.observe(spend(yuan(30),{started_at:after}));
 const [notice]=w.check(after);
 assert.equal(notice.day,'2026-11-26');
 assert.equal(notice.totalMicros,yuan(110));
});

test('the limit and the card line can be changed and must be positive',()=>{
 assert.throws(()=>createSpendWatch({config:{dailyLimitMicros:0}}),/dailyLimitMicros/);
 assert.throws(()=>createSpendWatch({config:{cardThresholdMicros:-1}}),/cardThresholdMicros/);
 assert.throws(()=>createSpendWatch({config:{keepDays:0}}),/keepDays/);
 const w=createSpendWatch({config:{cardThresholdMicros:yuan(50),dailyLimitMicros:yuan(100)}});
 feed(w,[spend(yuan(49)),spend(yuan(49)),spend(yuan(49)),spend(yuan(60))]);
 const [notice]=w.check(T0);
 assert.equal(notice.totalMicros,yuan(147));
});

test('only the last few days stay in memory',()=>{
 const w=createSpendWatch({config:{keepDays:2}});
 const day=86400e3;
 feed(w,[0,1,2].map(i=>spend(yuan(10),{started_at:T0+i*day})));
 assert.equal(w.snapshot().length,2);
});

test('the notifier delivers a spend notice once, together with another monitor',async()=>{
 const watch=createSpendWatch({config:{dailyLimitMicros:yuan(100)}});
 const got=[];
 const notifier=createNotifier({monitors:[{check:()=>[]},watch],sinks:[text=>{got.push(text);}],clock:()=>T0});
 watch.observe(spend(yuan(150)));
 await notifier.tick();
 assert.equal(got.length,1);
 assert.ok(got[0].includes('没弹审批卡'));
 await notifier.tick();
 assert.equal(got.length,1);
});

test('a later row of the same call replaces its amount instead of adding to it',()=>{
 const w=createSpendWatch();
 w.observe(spend(yuan(800),{entry_id:'g1'}));
 w.observe(spend(yuan(820),{kind:'result',entry_id:'g1-result',ref_entry_id:'g1',payer_id:'u2',channel:'schedule'}));
 const [day]=w.snapshot();
 assert.equal(day.totalMicros,yuan(820));
 assert.equal(day.calls,1);
 assert.equal(day.payers,1);
 assert.deepEqual(day.channels.map(ch=>ch.channel),['schedule']);
 w.observe(spend(yuan(1200),{kind:'result',entry_id:'g1-result2',ref_entry_id:'g1'}));
 const [after]=w.snapshot();
 assert.equal(after.totalMicros,0);
 assert.equal(after.calls,0);
 assert.equal(after.payers,0);
});

test('the same row sent twice is counted once',()=>{
 const w=createSpendWatch();
 feed(w,[spend(yuan(100),{entry_id:'dup'}),spend(yuan(100),{entry_id:'dup'})]);
 const [day]=w.snapshot();
 assert.equal(day.totalMicros,yuan(100));
 assert.equal(day.calls,1);
});

test('a restart does not announce a day again when it is told what was announced',()=>{
 const w=createSpendWatch({config:{dailyLimitMicros:yuan(100),notifiedSteps:{'2026-11-25':1}}});
 feed(w,[spend(yuan(150))]);
 assert.deepEqual(w.check(T0),[]);
 feed(w,[spend(yuan(70))]);
 assert.equal(w.check(T0)[0].step,2);
 assert.equal(w.snapshot()[0].notifiedStep,2);
});

test('forgetting the oldest calls keeps the money already counted',()=>{
 const w=createSpendWatch({config:{maxTracked:2}});
 feed(w,[spend(yuan(10),{entry_id:'m1'}),spend(yuan(20),{entry_id:'m2'}),spend(yuan(30),{entry_id:'m3'})]);
 assert.equal(w.snapshot()[0].totalMicros,yuan(60));
 assert.throws(()=>createSpendWatch({config:{maxTracked:0}}),/maxTracked/);
});

test('the owner\'s numbers are the defaults: a 4,000 yuan limit and a 1,000 yuan card line',()=>{
 assert.equal(SPEND_DEFAULTS.dailyLimitMicros,yuan(4000));
 assert.equal(SPEND_DEFAULTS.cardThresholdMicros,yuan(1000));
 const w=createSpendWatch();
 feed(w,hundreds(40));
 assert.deepEqual(w.check(T0),[]);
 w.observe(spend(yuan(100)));
 const [notice]=w.check(T0);
 assert.equal(notice.limitMicros,yuan(4000));
 assert.ok(renderNotice(notice).includes('合计已超过 ¥4,000'));
});
