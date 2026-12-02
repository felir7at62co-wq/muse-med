import test from 'node:test';
import assert from 'node:assert/strict';
import {createFakeLedger} from './test/credit-fake.mjs';
import {usageLedger,daySeries} from './usage-data.mjs';
import {usageBody,personBody} from './pages/usage.mjs';

const names={nameOf:id=>id,departmentOptions:[['d0','制作部']],members:[]};
const ranges=[{id:'month',label:'本月'}];
const chatTokens=()=>({total:5000,models:new Map([['deepseek-v4',5000]])});
const run=(session,params='',focusAccount=null)=>{const now=Date.now(),span={from:now-30*86_400_000,to:now+1},ledger=createFakeLedger();
 return usageLedger({read:path=>ledger.credit(session,path),params:new URLSearchParams(params),names,span,chatTokens,focusAccount}).then(data=>({data,span}));};

test('a person sees money by service from the ledger: units next to ¥, 估 on charges not yet checked against the bill, 未定价 for unpriced, and no quota words',async()=>{
 const {data,span}=await run('c','','u3');
 const html=personBody({base:'/console',person:{id:'u3',name:'丙'},range:'month',ranges,span,data,recordsHref:'/r',backHref:null});
 assert.match(html,/收到<\/span><span class="sv">¥1,500.00/);assert.match(html,/剩<\/span><span class="sv big">¥100.00/);
 assert.match(html,/语言模型[^]*?5,000 tokens/);assert.match(html,/生图[^]*?2 张[^]*?¥0.8000 <small class="est">估<\/small>/,'a list price not yet checked against the bill is 估');
 assert.match(html,/视频[^]*?15 秒[^]*?¥3.00 <small class="est">估<\/small>/,'a quote is marked 估');
 assert.match(html,/搜索[^]*?未定价/);assert.doesNotMatch(html,/没分|未分配|本月生成额度/);
});

test('an unknown ledger kind still shows under its raw kind, counted in calls',async()=>{
 const ledger=createFakeLedger(),read=async path=>{const answer=await ledger.credit('own',path);if(path.includes('by=kind'))answer.body.rows.push({key:'voice',calls:4,fen:50,held_fen:0,estimated:0});return answer;};
 const now=Date.now(),span={from:now-86_400_000,to:now+1};
 const data=await usageLedger({read,params:new URLSearchParams(),names,span,chatTokens});
 const html=usageBody({base:'/console',range:'month',ranges,span,data});
 assert.match(html,/voice[^]*?4 次[^]*?¥0.5000/);
});

test('the overview lists the ledger tree with its figures and opens a department by wallet',async()=>{
 const {data,span}=await run('own','wallet=d:d0');
 assert.equal(data.focus.id,'d:d0');
 assert.ok(data.rows.length>=4);
 const html=usageBody({base:'/console',range:'month',ranges,span,data});
 assert.match(html,/<b>&lt;丙&gt;<\/b>/);assert.match(html,/usage\/person\?id=u3/);assert.doesNotMatch(html,/没分|未分配/);
});

test('days of a range are filled in, Beijing dates',()=>{
 const to=Date.parse('2026-12-03T10:00:00+08:00'),from=Date.parse('2026-12-01T00:00:00+08:00');
 const out=daySeries({from,to},[{key:'2026-12-02',fen:5}]);
 assert.deepEqual(out.map(item=>item.fen),[0,5,0]);
});
