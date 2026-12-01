import {test} from 'node:test';
import assert from 'node:assert/strict';
import {renderNotice,beijing,lineLabel} from './notice.mjs';
import {T0} from './fixtures.mjs';

const line={key:'deepseek|official-a|deepseek-official',supplier:'deepseek',supplier_account:'official-a',route:'deepseek-official'};
const open=(over={})=>({type:'open',reason:'no_balance',line,startedAt:T0,openedAt:T0+90e3,refusals:471,lastSuccessAt:T0-60e3,...over});
const impact={calls:120,payers:3,bots:2,tasks:4,models:['deepseek-v4.1-flash','deepseek-v4-pro']};

test('Beijing time is fixed at UTC+8',()=>{
 assert.equal(beijing(T0),'11月25日 13:45');
 assert.equal(beijing(Date.UTC(2026,11,31,16,5)),'1月1日 00:05');
 assert.equal(beijing(null),'没有记录');
});

test('an out-of-money notice names the line, the times, the count and who was touched',()=>{
 const text=renderNotice(open(),{impact,topupUrl:'https://example.test/topup',fallbacks:['jubian/default']});
 for(const part of ['deepseek/official-a（deepseek-official）','账户没钱','11月25日 13:45','11月25日 13:44','被拒 471 次','120 次调用、3 人、2 个 Bot、4 个任务','deepseek-v4.1-flash、deepseek-v4-pro','https://example.test/topup','jubian/default','要你点头才换','不会自己充值']){
  assert.ok(text.includes(part),part);
 }
});

test('what is not known is said, not shown as zero',()=>{
 const text=renderNotice(open({lastSuccessAt:null}),{});
 assert.ok(text.includes('近期没有成功记录'));
 assert.ok(text.includes('这次没查到'));
 assert.ok(text.includes('充值页面：没有配置'));
 assert.ok(text.includes('备用线路：没有配置'));
 assert.ok(text.includes('还能撑多久：没有余额数据，算不出来'));
});

test('a rate-limit notice only reminds and offers no top-up or switch',()=>{
 const text=renderNotice(open({reason:'rate_limited'}),{impact});
 assert.ok(text.includes('只提醒'));
 assert.ok(text.includes('在限流'));
 assert.ok(!text.includes('充值页面'));
 assert.ok(!text.includes('备用线路'));
});

test('a refused-key notice says the key may be invalid without naming a key',()=>{
 const text=renderNotice(open({reason:'refused'}),{impact});
 assert.ok(text.includes('401 或 403'));
});

test('the text is built only from known fields: credentials in a row never reach it',()=>{
 const secret='sk-should-not-appear';
 const text=renderNotice({...open(),authorization:secret,line:{...line,api_key:secret}},{impact});
 assert.ok(!text.includes(secret));
});

test('names from rows cannot break the message layout',()=>{
 const label=lineLabel({supplier:'bad\nsupplier',supplier_account:'a\rb',route:'x'.repeat(200)});
 assert.ok(!/[\n\r]/.test(label));
 assert.ok(label.length<=60+2+60+2+2);
});

test('changed, worse and recovered notices say what changed',()=>{
 assert.ok(renderNotice({...open(),type:'changed',from:'rate_limited'},{impact}).includes('原因变了'));
 assert.ok(renderNotice({...open(),type:'worse',refusals:4710},{impact}).includes('变严重，已经被拒 4710 次'));
 const done=renderNotice({type:'recovered',reason:'no_balance',line,startedAt:T0,recoveredAt:T0+3600e3,refusals:471});
 assert.ok(done.includes('恢复：连续 5 分钟全部成功'));
 assert.ok(done.includes('被拒 471 次'));
});

test('no-data notices give the gap and the last row',()=>{
 const one=renderNotice({type:'no_data',line,since:T0,at:T0+5*60e3+1000,gapMs:5*60e3+1000});
 assert.ok(one.includes('已经 5 分钟一行都没有'));
 assert.ok(one.includes('11月25日 13:45'));
 const all=renderNotice({type:'no_data_all',lines:[line,{...line,route:'other'}],since:T0,at:T0+6*60e3,gapMs:6*60e3});
 assert.ok(all.includes('整本账没有数据'));
 assert.ok(all.includes('2 条平时有量的线路'));
 assert.ok(renderNotice({type:'no_data_recovered',line,recoveredAt:T0}).includes('又有数据了'));
 assert.ok(renderNotice({type:'no_data_all_recovered',recoveredAt:T0}).includes('账本又有数据了'));
});

test('an unknown notice type is shown, not dropped',()=>{
 assert.ok(renderNotice({type:'surprise'}).includes('未知通知类型 surprise'));
});
