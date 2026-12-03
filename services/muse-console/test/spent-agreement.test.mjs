import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createCreditStore} from '../../muse-accounts/credit-store.mjs';
import {createCreditHttp} from '../../muse-accounts/credit-http.mjs';
import {creditData,personCreditData} from '../credit-data.mjs';
import {usageLedger} from '../usage-data.mjs';
import {creditBody} from '../pages/credit.mjs';
import {usageBody} from '../pages/usage.mjs';
import {spentQuery,spentByAccount,AMOUNT_NAMES} from '../spent.mjs';
import {spanOf,SPEND_RANGES} from '../views.mjs';

/**
 * The 额度 page's 已花 and the 用量 page's 合计 for one shelf of ledger rows — a running hold, an unpriced call, a
 * re-priced charge and a refund — read through the real ledger, the real `/summary` route and both page queries.
 *
 * The two pages must print one number for one window. Break either side (round only one way, drop corrections, read a
 * pool wallet instead of the window) and this fails.
 */

const NOW=Date.UTC(2026,11,3,4);
const DAY=86_400_000;
/** The ledger counts micro-yuan: 1 fen is 10,000. */
const fen=n=>n*10_000;
const EARLIEST=NOW-399*DAY;
const names={nameOf:id=>({ann:'安',ben:'本'}[id]??id),departmentOptions:[['d1','制作部']],members:[]};

/** One ledger with a running hold, an unpriced call, a re-priced charge and a refund, all inside this month. */
function shelf(){
 const store=createCreditStore(new DatabaseSync(':memory:'),{now:()=>NOW});
 // Pools only pass money through; charges always land on a person's wallet.
 store.transfer({requestKey:'opening:co',legs:[{from:'company',to:'d:d1',micros:fen(9_000)}],actor:'system',via:'opening'});
 store.transfer({requestKey:'opening:ann',legs:[{from:'d:d1',to:'p:ann',micros:fen(5_000)}],actor:'system',via:'opening'});
 store.transfer({requestKey:'opening:ben',legs:[{from:'d:d1',to:'p:ben',micros:fen(3_000)}],actor:'system',via:'opening'});
 // Running: its quote is held, settled money stays 0.
 store.hold({key:'gen:ann:run1',account:'ann',kind:'video',micros:fen(1_200),labels:{model_requested:'seedance'}});
 // Settled at its quote, then re-priced up: the charge row moves and the summary follows it.
 store.settle({key:'gen:ann:done1',account:'ann',kind:'video',micros:fen(2_000),state:'estimated',units:{seconds:10},labels:{model_requested:'seedance',basis:'quote'}});
 store.settle({key:'gen:ann:done1',micros:fen(2_600),state:'exact',labels:{basis:'list'}});
 // Nothing priced: counted, no money moved.
 store.settle({key:'gen:ben:x1',account:'ben',kind:'image',micros:0,state:'estimated',units:{images:1},labels:{model_requested:'gemini',basis:'unpriced'}});
 // A refund: the charge row stays as written, the wallet's spent goes back down.
 store.settle({key:'chat:ben:1',account:'ben',kind:'chat',micros:fen(900),state:'estimated',units:{input:1000,output:200},labels:{model_requested:'deepseek'}});
 store.correct({correctionId:'refund-1',chargeKey:'chat:ben:1',micros:fen(-600),reason:'没有输出'});
 return store;
}

/** The gateway's own routes over that store, read as the owner. */
function gateway(store,{accounts=['ann','ben']}={}){
 const credit={
  scope:()=>({all:true,accounts:new Set(accounts),wallets:new Set(['d:d1','g:ann'])}),
  nameOf:id=>names.nameOf(id),groupOf:()=>null,deptOf:id=>({ann:'d1',ben:'d1'}[id]??null),deptName:()=>'制作部',mode:()=>'record',
 };
 const http=createCreditHttp({credit,store,accounts:{list:()=>accounts.map(id=>({id})),byId:id=>({id})},now:()=>NOW});
 const read=path=>new Promise((resolve,reject)=>{
  const url=new URL(path,'http://gateway');
  const response={
   status:200,
   writeHead(status){this.status=status;},
   end(body){const value=JSON.parse(body);if(this.status>=400)reject(Object.assign(Error(value.reason??value.code),{status:this.status,reason:true}));else resolve({status:this.status,body:value});},
  };
  http.handle({url:url.pathname+url.search,method:'GET'},response,{path:url.pathname,session:'owner'}).catch(reject);
 });
 return {read};
}

const runBoth=async(store,range)=>{
 const {read}=gateway(store);
 const params=new URLSearchParams('range='+range),useSpan=spanOf(range,NOW);
 const page=await creditData({read,params,names,viewer:{id:'owner',admin:true},now:NOW});
 const usage=await usageLedger({read,params,names,span:useSpan,chatTokens:()=>({total:0,models:new Map()})});
 return {page,usage,read,span:useSpan};
};

test('额度 已花 and 用量 合计 are one number for every row and every range',async()=>{
 const store=shelf();
 for(const range of SPEND_RANGES.map(item=>item.id)){
  const {page,usage,read}=await runBoth(store,range);
  const company=page.rows.find(row=>row.kind==='company'),dept=page.rows.find(row=>row.kind==='dept');
  assert.equal(company.spentFen,usage.spent.actual,`公司 row agrees on ${range}`);
  assert.equal(dept.spentFen,usage.spent.actual,`部门 row agrees on ${range}`);
  const byAccount=await spentByAccount(read,spanOf(range,NOW));
  const ann=page.rows.find(row=>row.account==='ann'),ben=page.rows.find(row=>row.account==='ben');
  assert.equal(ann.spentFen,byAccount.get('ann')??0,`安 agrees on ${range}`);
  assert.equal(ben.spentFen,byAccount.get('ben')??0,`本 agrees on ${range}`);
  // The two lines add up to 已花 wherever they are shown: 制作 = generation + other, 聊天 = chat.
  assert.equal(usage.spent.made+usage.spent.chat,usage.spent.actual,`制作 + 聊天 is 合计 on ${range}`);
 }
});

test('settled money is the window\'s charges plus its refunds, never the running hold',async()=>{
 const {read}=gateway(shelf());
 const spent=await spentQuery(read,{who:'all',from:spanOf('month',NOW).from,to:spanOf('month',NOW).to});
 // 2,600 video (re-priced up) + 900 chat − 600 refund; the 1,200 hold is 冻结中, not 已花.
 assert.equal(spent.actual,2_900,'settled money, refund included, hold excluded');
 assert.equal(spent.total,spent.actual,'实收 is the total both pages print');
 assert.equal(spent.held,1_200,'the running quote is held, not spent');
 assert.equal(spent.made,2_600,'制作 is every paid kind except chat');
 assert.equal(spent.chat,300,'chat is 900 − 600');
 assert.equal(spent.made+spent.chat,spent.actual,'the two lines add up to 已花');
 const kinds=new Map(spent.byKind.map(row=>[row.key,row]));
 assert.equal(kinds.get('image').unpriced,1,'the unpriced count is preserved');
 assert.equal(kinds.get('video').fen,2_600,'a re-priced charge counts its new amount');
 // Someone with no charge in this window has no row, which reads as 0 on the page.
});

test('a 停用收回 is a transfer, so it never counts as 已花',async()=>{
 const store=shelf();
 store.transfer({requestKey:'cleanup:ben',legs:[{from:'p:ben',to:'company',micros:fen(300)}],actor:'system',via:'system',reason:'停用收回'});
 const {read}=gateway(store);
 const spent=await spentQuery(read,{who:'all',...spanOf('month',NOW)});
 assert.equal(spent.actual,2_900,'the reclaim moved money back without spending any');
 assert.equal((await spentQuery(read,{who:'ben',...spanOf('month',NOW)})).actual,300,"ben's own 已花 is unchanged");
});

test('both rendered pages print the same settled money, so breaking either body turns this red',async()=>{
 const store=shelf();
 const {page,usage,span}=await runBoth(store,'month');
 const yuan=fen=>'¥'+(fen/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
 // 实收 2,900 fen: the company's 已花 cell on 额度 and the 已花 card on 用量 are one string.
 let n=0;const credit=creditBody({base:'/console',csrf:'t',data:page,newId:()=>'id'+(n++).toString().padStart(8,'0')});
 assert.ok(credit.includes(yuan(2_900)),'额度 已花 column prints the settled money');
 assert.ok(credit.includes('制作')&&credit.includes('聊天'),'额度 explains that 制作 and 聊天 make 已花');
 const usageHtml=usageBody({base:'/console',range:'month',ranges:SPEND_RANGES,span,data:usage});
 assert.ok(usageHtml.includes(`${yuan(2_900)}`),'用量 已花 card prints the same money');
 assert.ok(usageHtml.includes('制作')&&usageHtml.includes('聊天'),'用量 splits 已花 into 制作 and 聊天');
 assert.ok(usageHtml.includes('四舍五入到分'),'用量 says how the figure is rounded');
 // Both pages offer the same time switch, so the reader can put them on one window.
 assert.ok(credit.includes('aria-label="时间"'),'额度 offers the range switch');
 assert.ok(usageHtml.includes('aria-label="时间"'),'用量 offers the range switch');
});

test('the company figure never comes from its own wallet, which records no spent',async()=>{ const {page,usage}=await runBoth(shelf(),'month');
 const company=page.rows.find(row=>row.id==='company');
 assert.equal(company.wallet.spent,0,'a pool wallet records no spent of its own');
 assert.ok(company.spentFen>0,'the company still shows what its people spent');
 assert.equal(company.spentFen,usage.spent.actual);
});

test('the four amount names are fixed and name four different amounts',()=>{
 assert.deepEqual(AMOUNT_NAMES,{quote:'报价',held:'冻结中',unpriced:'未定价',actual:'实收'});
});

test('a summary grouped by account keeps every account, not the first five hundred',async()=>{
 const store=createCreditStore(new DatabaseSync(':memory:'),{now:()=>NOW});
 const accounts=Array.from({length:520},(_,at)=>'a'+at);
 for(const id of accounts)store.settle({key:'chat:'+id,account:id,kind:'chat',micros:fen(1),state:'estimated'});
 const {read}=gateway(store,{accounts});
 const answer=await read('/api/muse/credit/summary?by=account&who=all');
 assert.equal(answer.body.rows.length,520,'every account with a charge is listed');
 const spent=await spentByAccount(read,{from:EARLIEST,to:NOW+1});
 assert.equal(spent.size,520,'and the page reads all of them');
});

test('a person with fractional-fen charges in two services has one displayed total',async()=>{
 const store=shelf();
 for(const kind of ['chat','image'])store.settle({key:'fraction:'+kind,account:'ann',kind,micros:4_900,state:'exact',labels:{basis:'list'}});
 const {read}=gateway(store),params=new URLSearchParams({range:'month',who:'ann'}),span=spanOf('month',NOW);
 const quota=await creditData({read,params,names,viewer:{id:'owner',admin:true},now:NOW});
 const usage=await usageLedger({read,params,names,span,chatTokens:()=>({total:0,models:new Map()})});
 assert.equal(quota.rows.find(row=>row.account==='ann').spentFen,2_601);
 assert.equal(usage.spent.actual,2_601,'round the complete 2600.98 fen once');
});

test('range and row links keep the selected person or pool and time range',async()=>{
 const {read}=gateway(shelf());
 for(const selection of [{who:'ann'},{wallet:'d:d1'}]){
  const data=await creditData({read,params:new URLSearchParams({range:'7d',...selection}),names,viewer:{id:'owner',admin:true},now:NOW});
  const html=creditBody({base:'/console',csrf:'t',data,newId:()=> 'id12345678'});
  const links=[...html.matchAll(/href="([^"]+)"/g)].map(match=>new URL(match[1].replaceAll('&amp;','&'),'http://console'));
  for(const {id} of SPEND_RANGES)assert.ok(links.some(link=>link.searchParams.get('range')===id&&Object.entries(selection).every(([key,value])=>link.searchParams.get(key)===value)),id+' preserves the selected row');
  assert.ok(links.some(link=>link.pathname==='/console/quota'&&link.searchParams.get('who')==='ben'&&link.searchParams.get('range')==='7d'),'changing rows preserves the range');
 }
});

test('an unavailable selected-window total is reported instead of displayed as zero',async()=>{
 const source=gateway(shelf()),span=spanOf('month',NOW);
 const read=path=>{
  const url=new URL(path,'http://gateway');
  if(url.pathname.endsWith('/summary')&&Number(url.searchParams.get('from'))===span.from)throw Object.assign(new Error('summary unavailable'),{status:502});
  return source.read(path);
 };
 const page=await creditData({read,params:new URLSearchParams({range:'month'}),names,viewer:{id:'owner',admin:true},now:NOW});
 assert.ok(page.error,'the primary total could not be read');
 const html=creditBody({base:'/console',csrf:'t',data:page,newId:()=> 'id12345678'});
 assert.ok(html.includes('role="alert"'));
 assert.ok(!html.includes('class="row crow company'),'no unverified company total');
});

test('every grouping includes a refund in its booking window exactly once',async()=>{
 let clock=Date.UTC(2026,10,15);
 const store=createCreditStore(new DatabaseSync(':memory:'),{now:()=>clock});
 store.settle({key:'chat:ann:prior',account:'ann',kind:'chat',micros:600_000,state:'exact',labels:{basis:'list',model_requested:'deepseek'}});
 clock=NOW;
 store.correct({correctionId:'later-refund',chargeKey:'chat:ann:prior',micros:-400_000,reason:'supplier correction'});
 const {read}=gateway(store);
 for(const by of ['account','kind','model','bot','day','group_id','dept_id']){
  for(const [range,expected] of [['month',-40],['last',60]]){
   const span=spanOf(range,NOW),answer=await read('/api/muse/credit/summary?'+new URLSearchParams({by,who:'all',from:String(span.from),to:String(span.to)}));
   assert.equal(answer.body.rows.reduce((sum,row)=>sum+row.fen,0),expected,by+' '+range);
  }
 }
});

test('the usage table shows the chosen window rather than lifetime spending',async()=>{
 const store=createCreditStore(new DatabaseSync(':memory:'),{now:()=>Date.UTC(2026,10,15)});
 store.transfer({requestKey:'open:ann',legs:[{from:'company',to:'p:ann',micros:fen(100)}],actor:'system',via:'opening'});
 store.settle({key:'chat:prior',account:'ann',kind:'chat',micros:fen(60),state:'exact'});
 const {read}=gateway(store),span=spanOf('month',NOW);
 const data=await usageLedger({read,params:new URLSearchParams(),names,span,chatTokens:()=>({total:0,models:new Map()})});
 const html=usageBody({base:'/console',range:'month',ranges:SPEND_RANGES,span,data});
 const row=[...html.matchAll(/<div class="row urow person[^>]*>([\s\S]*?)<\/div>/g)].find(match=>match[1].includes('id=ann'));
 assert.ok(row,'the visible person row');
 const amounts=[...row[1].matchAll(/<span class="num[^"]*">([^<]*)<\/span>/g)].map(match=>match[1]);
 assert.equal(amounts[1],'¥0.00','this month has no settled calls');
 assert.equal(store.wallet('p:ann').spent,fen(60),'the lifetime wallet is retained');
});


test('pool navigation opens people with the same explicit range',async()=>{
 const {page}=await runBoth(shelf(),'last');
 const body=creditBody({base:'/console',csrf:'t',data:page,newId:()=> 'navigation-fixture',query:new URLSearchParams('view=pools&range=last')});
 const link=[...body.matchAll(/<a[^>]+href="([^"]+)"[^>]*>人员额度<\/a>/g)][0]?.[1];
 assert.ok(link,'people navigation is available from pools');
 const url=new URL(link.replaceAll('&amp;','&'),'http://console.test');
 assert.equal(url.searchParams.get('view'),'people');
 assert.equal(url.searchParams.get('range'),'last');
});


test('personal detail service amounts use the selected month',async()=>{
 let time=Date.UTC(2026,10,29);
 const store=createCreditStore(new DatabaseSync(':memory:'),{now:()=>time});
 store.settle({key:'chat:ann:prior-detail',account:'ann',kind:'chat',micros:fen(60),state:'exact'});
 time=NOW;
 store.settle({key:'gen:ann:current-detail',account:'ann',kind:'video',micros:fen(100),state:'exact'});
 const {read}=gateway(store),row={id:'p:ann',account:'ann',label:'安'};
 const detail=await personCreditData({read,row,now:NOW,range:'last'});
 assert.equal(detail.kinds.find(row=>row.key==='chat')?.fen,60);
 assert.equal(detail.kinds.find(row=>row.key==='video'),undefined);
});
