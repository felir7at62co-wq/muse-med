import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createCreditStore} from '../../muse-accounts/credit-store.mjs';
import {createCreditHttp} from '../../muse-accounts/credit-http.mjs';
import {creditData} from '../credit-data.mjs';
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
  assert.equal(ann.spentFen,byAccount.get('ann')?.actual??0,`安 agrees on ${range}`);
  assert.equal(ben.spentFen,byAccount.get('ben')?.actual??0,`本 agrees on ${range}`);
  // The two lines add up to 已花 on the row itself, and match the same account's map entry.
  for(const [row,key] of [[ann,'ann'],[ben,'ben']]){
   const split=byAccount.get(key)??{made:0,chat:0};
   assert.equal(row.splitFen.made+row.splitFen.chat,row.spentFen,`${key}'s 制作 + 聊天 is 已花 on ${range}`);
   assert.deepEqual(row.splitFen,{made:split.made,chat:split.chat},`${key}'s split matches the map on ${range}`);
  }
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
 assert.equal(kinds.get('image').unpriced,true,'an unpriced kind says so');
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
 assert.ok(credit.includes('制作')&&credit.includes('聊天'),'额度 splits 已花 into 制作 and 聊天');
 const usageHtml=usageBody({base:'/console',range:'month',ranges:SPEND_RANGES,span,data:usage});
 assert.ok(usageHtml.includes(`${yuan(2_900)}`),'用量 已花 card prints the same money');
 assert.ok(usageHtml.includes('制作')&&usageHtml.includes('聊天'),'用量 splits 已花 into 制作 and 聊天');
 assert.ok(usageHtml.includes('向下取整到分'),'用量 says how the figure is rounded');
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
