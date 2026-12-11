import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createCreditStore} from '../muse-accounts/credit-store.mjs';
import {createCredit} from '../muse-accounts/credit.mjs';
import {createCreditHttp} from '../muse-accounts/credit-http.mjs';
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
 assert.match(html,/收到<\/span><span class="sv">¥1,500.00/);assert.match(html,/可用余额<\/span><span class="sv">¥100.00/);
 assert.match(html,/<div class="stats ustats n4" style="--n:4"><div class="stat"><span class="sl">已花 · 本月<\/span><span class="sv big">/,'已花 leads');
 // A service's line on the 服务 card: [money, what was used].
 const tile=name=>{const found=html.match(new RegExp(name+'</b><span>(.*?)</span></span><span class="sb">.*?<span class="rnum"><b>(.*?)</b></span>'));return found?[found[2],found[1]]:[];};
 assert.equal(tile('语言模型')[1],'5,000 tokens');
 assert.deepEqual(tile('生图'),['¥0.80 <small class="est">估</small>','2 张'],'a list price not yet checked against the bill is 估');
 assert.deepEqual(tile('视频'),['¥3.00 <small class="est">估</small>','15 秒'],'a quote is marked 估');
 assert.equal(tile('搜索')[0],'未定价');assert.doesNotMatch(html,/没分|未分配|本月生成额度/);
});

test('a person page draws each day by service: money stacked and chat tokens, one more ledger read per day with calls',async()=>{
 const ledger=createFakeLedger(),asked=[];
 const read=async path=>{asked.push(path);const answer=await ledger.credit('c',path);if(path.includes('by=kind'))answer.body.rows=answer.body.rows.map(row=>row.key==='chat'?{...row,units:6000}:row);return answer;};
 const now=Date.now(),span={from:now-6*86_400_000,to:now+1};
 const data=await usageLedger({read,params:new URLSearchParams(),names,span,chatTokens,focusAccount:'u3'});
 assert.equal(data.daily.length,7);
 assert.deepEqual(data.daily.filter(item=>Object.keys(item.kinds).length).map(item=>item.kinds.chat),[{fen:12.5,units:6000}]);
 assert.equal(asked.filter(path=>path.includes('by=kind')).length,2,'the whole range, then the one day with calls');
 const html=personBody({base:'/console',person:{id:'u3',name:'丙'},range:'month',ranges,data,recordsHref:'/r',backHref:null,quotaHref:'/console/quota?who=u3'});
 assert.match(html,/<b>每天花费<\/b>[^]*?语言模型[^]*?生图[^]*?视频[^]*?其他/);
 assert.match(html,/<b>每天聊天 tokens<\/b>/);
 assert.match(html,/<b>模型<\/b>[^]*?deepseek-v4/);
 assert.match(html,/href="\/console\/quota\?who=u3">额度</);
});

test('an unknown ledger kind still shows under its raw kind, counted in calls',async()=>{
 const ledger=createFakeLedger(),read=async path=>{const answer=await ledger.credit('own',path);if(path.includes('by=kind'))answer.body.rows.push({key:'voice',calls:4,fen:50,held_fen:0,estimated:0});return answer;};
 const now=Date.now(),span={from:now-86_400_000,to:now+1};
 const data=await usageLedger({read,params:new URLSearchParams(),names,span,chatTokens});
 const html=usageBody({base:'/console',range:'month',ranges,span,data});
 assert.match(html,/voice[^]*?4 次[^]*?¥0\.50</);
});

test('the overview lists the ledger tree with its figures and opens a department by wallet',async()=>{
 const {data,span}=await run('own','wallet=d:d0');
 assert.equal(data.focus.id,'d:d0');
 assert.ok(data.rows.length>=4);
 const html=usageBody({base:'/console',range:'month',ranges,span,data});
 assert.match(html,/<b>&lt;丙&gt;<\/b>/);assert.match(html,/usage\/person\?[^"]*id=u3/);assert.doesNotMatch(html,/没分|未分配/);
});

test('the 已停用 list links keep the filter into the person page',async()=>{
 const now=Date.now(),span={from:now-30*86_400_000,to:now+1},ledger=createFakeLedger();
 const disabledNames={...names,members:[{id:'u4',name:'丁',disabled:true}]};
 const data=await usageLedger({read:path=>ledger.credit('own',path),params:new URLSearchParams('state=disabled&wallet=d:d0'),names:disabledNames,span,chatTokens});
 assert.equal(data.retired,true);
 assert.ok(data.rows.some(row=>row.kind==='person'&&row.account==='u4'),'the disabled person is listed under the filter');
 const html=usageBody({base:'/console',range:'month',ranges,span,data});
 assert.match(html,/usage\/person\?[^"]*id=u4[^"]*state=disabled|usage\/person\?[^"]*state=disabled[^"]*id=u4/,'an entry keeps state=disabled');
});

const personLinks=html=>[...html.matchAll(/usage\/person\?[^"]*?id=([^"&]+)/g)].map(match=>match[1]).sort();

test('the overview lists people only under the chosen department or group, and names the people outside both',async()=>{
 const now=Date.now(),span={from:now-30*86_400_000,to:now+1},ledger=createFakeLedger();
 const loose={id:'p:u9',kind:'person',received_fen:0,given_fen:0,spent_fen:0,held_fen:0,left_fen:0,name:'戊',group:null,dept:null};
 const read=async path=>{const answer=await ledger.credit('own',path);if(path.startsWith('/api/muse/credit/wallets'))answer.body.items.push(loose);return answer;};
 const page=async query=>usageBody({base:'/console',range:'month',ranges,span,data:await usageLedger({read,params:new URLSearchParams(query),names,span,chatTokens})});
 const company=await page('');
 assert.deepEqual(personLinks(company),[],'the company view lists departments and groups only');
 assert.match(company,/<b>制作部<\/b>/);assert.match(company,/<b>组长乙 组<\/b>/);
 assert.match(company,/选一个部门或组看每个人 · <a href="\/console\/usage\?range=month&amp;loose=1">另有 1 人不在上面的部门或组里<\/a>/);
 assert.deepEqual(personLinks(await page('wallet=d:d0')),['u2','u3','u4'],'a department lists everyone under it, its groups included');
 assert.deepEqual(personLinks(await page('wallet=g:u2')),['u2','u3'],'a group lists its own people');
 const outside=await page('loose=1');
 assert.deepEqual(personLinks(outside),['u9'],'loose=1 lists the people outside every department and group');
 assert.match(outside,/选一个部门或组看每个人<\/p>/);
 assert.match(outside,/aria-label="时间"><a href="\/console\/usage\?range=month&amp;loose=1"/,'the range switch keeps that list');
});

test('departments and groups without a wallet of their own still get rows to open, and the people list 50 to a page (P-A28)',async()=>{
 const now=Date.now(),span={from:now-30*86_400_000,to:now+1},ledger=createFakeLedger();
 const extra=Array.from({length:120},(_,at)=>({id:'p:x'+String(at).padStart(3,'0'),received_fen:0,given_fen:0,spent_fen:0,held_fen:0,left_fen:0,name:'外'+at,group:null,dept:null}));
 // The live ledger holds no 部门 or 组 wallets: only the company and the people, who still name their 部门 and 组.
 const read=async path=>{const answer=await ledger.credit('own',path);
  if(path.startsWith('/api/muse/credit/wallets'))answer.body.items=[...answer.body.items.filter(item=>!/^[dg]:/.test(item.id)),...extra];return answer;};
 const page=async query=>usageBody({base:'/console',range:'month',ranges,span,data:await usageLedger({read,params:new URLSearchParams(query),names,span,chatTokens})});
 const company=await page('');
 assert.match(company,/<b>制作部<\/b>/);assert.match(company,/<b>组长乙 组<\/b>/);
 assert.match(company,/另有 120 人不在上面的部门或组里/);
 const dept=await page('wallet=d:d0');
 assert.deepEqual(personLinks(dept),['u2','u3','u4'],'the department opens with its people');
 assert.match(dept,/<b>制作部<\/b><\/a>\n<span class="num spent[^"]*">[^<]*<\/span><span class="num">—<\/span>/,'no wallet: no 可用余额');
 assert.deepEqual(personLinks(await page('wallet=g:u2')),['u2','u3']);
 const first=await page('loose=1');
 assert.equal(personLinks(first).length,50);assert.match(first,/第 1 \/ 3 页/);
 assert.match(first,/href="\/console\/usage\?range=month&amp;loose=1&amp;page=2#usage-tree">下一页/);
 const last=await page('loose=1&page=3');
 assert.equal(personLinks(last).length,20);assert.match(last,/第 3 \/ 3 页/);
 const lead=await usageLedger({read:path=>ledger.credit('lead',path),params:new URLSearchParams(),names,span,chatTokens});
 assert.ok(!lead.rows.some(row=>row.unpooled),'a viewer who does not see the company gets no rows without a wallet');
});

test('days of a range are filled in, Beijing dates',()=>{
 const to=Date.parse('2026-12-03T10:00:00+08:00'),from=Date.parse('2026-12-01T00:00:00+08:00');
 const out=daySeries({from,to},[{key:'2026-12-02',fen:5}]);
 assert.deepEqual(out.map(item=>item.fen),[0,5,0]);
});

function realLedger(t){
 const time=Date.parse('2026-12-02T10:00:00+08:00');let at=time;
 const now=()=>at,store=createCreditStore(new DatabaseSync(':memory:'),{migrate:true,now});
 t.after(()=>store.close());
 const people=[{id:'owner'},{id:'lead'},{id:'member'},{id:'other'}];
 const accounts={ownerId:'owner',get:id=>people.find(person=>person.id===id),list:()=>people};
 const tree=()=>({generatedAt:time,groups:new Map([['lead',new Set(['member'])]]),heads:new Map(),names:new Map()});
 const organization={getSnapshot:()=>({updatedAt:'stamp',departments:[{id:'city',name:'杭州',parentId:'0'},{id:'design',name:'设计部',parentId:'city'}],
  accounts:{lead:{departmentIds:['design']},member:{departmentIds:['design']}}})};
 const credit=createCredit({store,now,accounts,mode:()=>'record',tree,organization});
 credit.transfer({actor:'owner',from:'company',to:'g:lead',fen:1000,via:'console',requestId:'open-group'});
 credit.transfer({actor:'owner',from:'g:lead',to:'p:member',fen:500,via:'console',requestId:'fund-member'});
 credit.transfer({actor:'owner',from:'company',to:'p:lead',fen:500,via:'console',requestId:'fund-lead'});
 const route=createCreditHttp({credit,store,now,accounts}),calls=[];
 const read=async(path,viewer='owner')=>{
  calls.push(path);
  let status,body;
  await route.handle({method:'GET',url:path},{writeHead(value){status=value;},end(value){body=JSON.parse(value);}},
   {path:new URL(path,'http://fixture').pathname,session:{id:viewer}});
  return {status,body};
 };
 const span={from:time-100,to:time+10};
 return {read,store,calls,span,advance(){at++;}};
}

test('group and department usage use the real gateway IDs, refund-adjusted spend and service units',async t=>{
 const {read,store,span}=realLedger(t);
 store.settle({key:'asr:work',micros:550_000,kind:'asr',account:'member',units:{seconds:120},labels:{basis:'list'}});
 store.correct({correctionId:'part',chargeKey:'asr:work',micros:-300_000,reason:'supplier correction'});
 store.settle({key:'search:unpriced',micros:0,kind:'search',account:'member',units:{searches:1},labels:{basis:'unpriced'}});
 store.hold({key:'chat:pending',micros:20_000,kind:'chat',account:'lead'});
 for(const wallet of ['g:lead','d:design','company']){
  const data=await usageLedger({read,params:new URLSearchParams({wallet}),names,span,
   chatTokens:accounts=>{if(wallet!=='company')assert.deepEqual(new Set(accounts),new Set(['lead','member']));return {total:20,models:new Map()};}});
  const {focus,services}=data;
  assert.equal(focus.wallet.spent,25);assert.equal(focus.wallet.held,2);
  assert.equal(data.rows.find(row=>row.account==='member').dept,'d:design');
  assert.deepEqual(services.find(row=>row.key==='asr').units,[{kind:'asr',value:120,partial:false}]);
  assert.equal(services.find(row=>row.key==='search').unpriced,true);
  assert.deepEqual(services.map(row=>row.key),['chat','image','video','upscale','erase','asr','search'],'every service, 转高清 on its own row');
  assert.equal(services.find(row=>row.key==='upscale').idle,true);
  const html=usageBody({base:'/console',range:'month',ranges,span,data});
  assert.match(html,/2 分钟/);
  assert.match(html,/未定价/);
  assert.match(html,/<div class="line idle"><span class="rbody"><span class="rline"><b><span class="sw"[^>]*><\/span>转高清<\/b><\/span><span class="sb"><\/span><\/span><span class="rnum"><b>—<\/b>/);
 }
});

test('personal usage keeps charges tied at the page boundary and kind filtering sees older rows',async t=>{
 const {read,store,span,calls,advance}=realLedger(t);
 store.settle({key:'search:older',micros:5000,kind:'search',account:'member',units:{searches:1}});
 advance();
 store.settle({key:'asr:boundary',micros:10000,kind:'asr',account:'member',units:{seconds:123},labels:{model_answered:'tie-model'}});
 for(let i=0;i<200;i++)store.settle({key:'gen:tie-'+i,kind:'image',account:'member',micros:1});
 const data=await usageLedger({read,params:new URLSearchParams(),names,span,chatTokens,focusAccount:'member'});
 assert.deepEqual(data.models.find(row=>row.key==='tie-model').units,[{kind:'asr',value:123,partial:false}]);
 assert.ok(calls.some(path=>path.includes('before_key=gen%3Atie-')));
 const searches=await read('/api/muse/credit/charges?who=member&kind=search');
 assert.deepEqual(searches.body.items.map(item=>item.key),['search:older']);
});
