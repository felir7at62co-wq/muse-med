import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import test from 'node:test';
import {createQuotaRoutes} from './quota-routes.mjs';
import {createAuditLog} from './audit-log.mjs';
import {formToken} from './forms.mjs';
import {spanOf} from './views.mjs';
import {createFakeLedger,CREDIT_PEOPLE} from './test/credit-fake.mjs';

const now=Date.UTC(2026,11,14,4),origin='https://muse.test';
const owners={own:{id:'u0',role:'owner'},lead:{id:'u2',role:'lead'}};
const secret=Buffer.alloc(32,2);
const names={nameOf:id=>id,departmentOptions:[],members:[]};
const ticketOf=body=>body.match(/name="ticket" value="([^"]+)"/)?.[1];

async function serve(t,credit,lines=[]){
 const routes=createQuotaRoutes({base:'/console',secret,gateway:{credit},audit:createAuditLog({write:line=>lines.push(JSON.parse(line))}),render:(res,_ctx,body,code)=>{res.writeHead(code);res.end(body);},
  redirect:(res,location)=>{res.writeHead(303,{location});res.end();}});
 const server=createServer(async (req,res)=>{
  const session=req.headers['x-fixture-session'],viewer=owners[session],url=new URL(req.url,origin);
  const ctx={viewer:{session},me:viewer,scope:viewer.role==='owner'?{role:'owner',all:true,sees:null}:{role:viewer.role,all:false,sees:new Set(['u2','u3'])},names,now,config:{publicOrigin:origin}};
  try{
   if(req.method==='GET')await routes.page(res,ctx,{params:url.searchParams});
   else if(url.pathname==='/console/quota/grant')await routes.grantPost(req,res,ctx);
   else await routes.transferPost(req,res,ctx);
  }catch(error){res.writeHead(error.status??500);res.end(error.message);}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port;
 const get=(path,session='own')=>fetch(base+path,{redirect:'manual',headers:{'x-fixture-session':session}});
 const post=(path,fields,session='own')=>fetch(base+path,{method:'POST',redirect:'manual',
  headers:{'x-fixture-session':session,origin,'content-type':'application/x-www-form-urlencoded'},
  body:new URLSearchParams({csrf:formToken(secret,session),...fields})});
 return {get,post};
}

const settledCell=(html,account)=>html.match(new RegExp('<tr[^>]*data-account="'+account+'"[^>]*>[\\s\\S]*?</tr>'))?.[0]
 ?.match(/已花<\/span><span class="quota-money">([^<]+)/)?.[1];
const anchor=(html,text)=>[...html.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([^<]+)<\/a>/g)]
 .find(match=>match[2]===text)?.[1].replaceAll('&amp;','&');

test('person spending, detail and the pool switch use the selected ledger window',async t=>{
 const ledger=createFakeLedger(),month=spanOf('month',now),last=spanOf('last',now);
 const windows=[];
 const app=await serve(t,async(session,path,options)=>{
  const {pathname,searchParams}=new URL(path,origin),by=searchParams.get('by'),requested=Number(searchParams.get('from'));
  if(pathname.endsWith('/summary')){
   windows.push([by,requested,Number(searchParams.get('to'))]);
   if(by==='account')return {status:200,body:{rows:[{key:'u3',fen:requested===last.from?80600.25:70000.49}]}};
  }
  return ledger.credit(session,path,options);
 });
 const root='/console/quota';
 const people=await (await app.get(root)).text();
 assert.equal(settledCell(people,'u3'),'¥700.00');
 assert.ok(windows.some(([by,from,to])=>by==='account'&&from===month.from&&to===month.to));
 const selected=await (await app.get(root+'?view=people&range=last&q=c&who=u3')).text();
 assert.equal(settledCell(selected,'u3'),'¥806.00');
 assert.match(selected,/<dt>已花<\/dt><dd>¥806\.00<\/dd>/);
 assert.match(selected,/name="range" value="last"/);
 assert.equal(new URL(anchor(selected,'资金池'),origin).searchParams.get('range'),'last');
 assert.equal(new URL(anchor(selected,'本月'),origin).searchParams.get('q'),'c');

 const before=windows.length;
 const pool=await (await app.get(root+'?view=pools')).text();
 const lastLink=anchor(pool,'上月');
 assert.ok(lastLink);
 const lastPool=await (await app.get(lastLink)).text();
 assert.match(lastPool,/aria-current="page">上月<\/a>/);
 assert.doesNotMatch(lastPool,/<h2>人员额度<\/h2>/);
 assert.ok(windows.slice(before).some(([by,from,to])=>by==='account'&&from===last.from&&to===last.to));
 const back=anchor(lastPool,'人员额度');
 assert.ok(back);
 const restored=await (await app.get(back)).text();
 assert.equal(settledCell(restored,'u3'),'¥806.00');
});

test('unavailable settled spending is reported without replacing it with lifetime spending',async t=>{
 const ledger=createFakeLedger();
 const app=await serve(t,(session,path,options)=>path.includes('/summary?by=account')?
  {status:503,body:{reason:'暂不可用'}}:ledger.credit(session,path,options));
 const people=await (await app.get('/console/quota')).text();
 assert.match(people,/已花暂时查不到/);
 assert.equal(settledCell(people,'u3'),'—');
 assert.match(people,/可用余额<\/span><span class="quota-money warn">¥100\.00/);
});

const rowOf=(html,account)=>html.match(new RegExp('<tr[^>]*data-account="'+account+'"[^>]*>[\\s\\S]*?</tr>'))?.[0];
const statOf=(html,label)=>html.match(new RegExp('<a class="stat"[^>]*><span class="sl">'+label+'</span><span class="sv[^"]*">([\\d,]+) <small'))?.[1];
const statLink=(html,label)=>html.match(new RegExp('<a class="stat" href="([^"]+)"[^>]*><span class="sl">'+label+'<'))?.[1].replaceAll('&amp;','&');
const listed=html=>[...html.matchAll(/<tr[^>]*data-account="([^"]+)"/g)].map(match=>match[1]);

test('a visible wallet outside the recipient catalog can be reclaimed, with personal grants disabled',async t=>{
 const ledger=createFakeLedger({people:CREDIT_PEOPLE.filter(person=>person.id!=='u4')});
 ledger.wallets.set('p:u9',{id:'p:u9',kind:'person',received_fen:2000,given_fen:0,spent_fen:0,held_fen:0,left_fen:2000,name:'戊',group:null,dept:null});
 const lines=[],app=await serve(t,ledger.credit,lines),root='/console/quota';
 const list=await (await app.get(root)).text();
 const row=rowOf(list,'u4');
 assert.match(row,/仅可收回/);assert.doesNotMatch(row,/加额度/);
 assert.deepEqual([statOf(list,'在管人员'),statOf(list,'待收回')],['3','2'],'在管人员 counts the catalog; 待收回 counts the wallets to take back');
 assert.match(list,/在管人员<\/span>[^]*?<span class="sl">网关里启用、能发钱的账号<\/span>/);
 assert.deepEqual(listed(list).slice(-2).sort(),['u4','u9'],'the wallets to take back come after everyone else');
 assert.match(rowOf(list,'u9'),/<span class="quota-org">不在名单<\/span>/);
 assert.equal(new URL(statLink(list,'待收回'),origin).searchParams.get('status'),'reclaim');
 const reclaim=await (await app.get(root+'?status=reclaim')).text();
 assert.deepEqual(listed(reclaim).sort(),['u4','u9']);
 assert.match(reclaim,/<option value="reclaim" selected>待收回<\/option>/);
 const view=await app.get(root+'?who=u4');
 assert.equal(view.status,200);
 const detail=await view.text();
 assert.match(detail,/name="take_from" value="p:u4"/);
 assert.equal((await app.get(root+'?who=u4','lead')).status,403);
 assert.equal((await app.post(root+'/grant',{stage:'review',account:'u4',yuan:'10'})).status,403);
 const result=await app.post(root+'/transfer',{request_id:detail.match(/name="request_id" value="([^"]+)"/)[1],
  take_from:'p:u4',take_to:'d:d0',op:'take',yuan:'5'});
 assert.equal(result.status,303);
 assert.equal(ledger.wallets.get('p:u4').left_fen,498300);
 assert.deepEqual([...ledger.requests.values()].map(({from,to,fen})=>[from,to,fen]),[['p:u4','d:d0',500]]);
 assert.deepEqual(lines,[{level:'info',code:'console_admin_action',actor:'u0',target:'p:u4',action:'credit_take',result:'ok',from:'p:u4',to:'d:d0',fen:500}],
  'one journal line per transfer: who, whom, what, result and the amount, ids only');
});

test('a changed recipient placement recovers the same recorded grant after the reply was lost',async t=>{
 const ledger=createFakeLedger({loseFirstGrant:true}),root='/console/quota/grant';
 let hideReceipt=false;
 const lines=[];
 const app=await serve(t,async(session,path,options)=>{
  if(path.startsWith('/api/muse/credit/transfers?wallet=p%3Anew')){
   const original=[...ledger.requests.values()][0];
   assert.equal(new URL(path,origin).searchParams.get('request_id'),original.request_id);
   const record={requestKey:'tx:u0:'+original.request_id,actor:'u0',via:'console',from:'d:'+original.expected_dept,to:original.to,fen:original.fen};
   return {status:200,body:{items:[{...record,fen:original.fen+1},...hideReceipt?[]:[record]]}};
  }
  return ledger.credit(session,path,options);
 },lines);
 const proposal={stage:'review',account:'new',yuan:'12.34'};
 const ticket=ticketOf(await (await app.post(root,proposal)).text());
 assert.ok(ticket);
 const unknown=await app.post(root,{stage:'confirm',ticket});
 assert.equal(unknown.status,503);
 assert.equal(ticketOf(await unknown.text()),ticket);
 ledger.people.find(person=>person.id==='new').dept='d1';
 hideReceipt=true;
 const stillUnknown=await app.post(root,{stage:'confirm',ticket});
 assert.equal(stillUnknown.status,409);
 const unresolved=await stillUnknown.text();
 assert.equal(ticketOf(unresolved),ticket);
 assert.doesNotMatch(unresolved,/name="stage" value="review"/);
 hideReceipt=false;
 const retry=await app.post(root,{stage:'confirm',ticket});
 assert.equal(retry.status,303);
 assert.match(await (await app.get(retry.headers.get('location'))).text(),/已加额度 ¥12\.34/);
 assert.equal(ledger.wallets.get('p:new').left_fen,1234);
 assert.equal(ledger.requests.size,1);
 assert.equal(ledger.calls.filter(entry=>entry.method==='POST').length,1);
 assert.deepEqual(lines.map(line=>[line.action,line.target,line.result,line.fen]),[['credit_grant','p:new','failed:gateway_unreachable',1234]],
  'the one grant sent is logged once, as failed while its answer was lost');
});

test('the people, the recoverable wallets and the settled spending are read together',async t=>{
 const ledger=createFakeLedger(),held=new Set(),answeredEarly=[];
 let release;const together=new Promise(resolve=>{release=resolve;});
 const app=await serve(t,async(session,path,options)=>{
  const {pathname,searchParams}=new URL(path,origin),name=pathname.endsWith('/summary')?'summary:'+searchParams.get('by'):pathname.split('/').at(-1);
  if(['recipients','wallets','summary:account'].includes(name)){
   held.add(name);if(held.size===3)release();
   await Promise.race([together,new Promise(resolve=>setTimeout(resolve,1000).unref())]);
   if(held.size<3)answeredEarly.push(name);
  }
  return ledger.credit(session,path,options);
 });
 const response=await app.get('/console/quota');
 assert.equal(response.status,200);
 await response.text();
 assert.deepEqual(answeredEarly,[],'no read waits for another to answer');
 assert.equal(held.size,3);
});

test('the list shows 50 people a page and every link and form returns to the page shown',async t=>{
 const extra=Array.from({length:60},(_,index)=>({id:'m'+String(index).padStart(2,'0'),username:'m'+index,name:'成员'+String(index).padStart(2,'0'),group:'u2',dept:'d0'}));
 const ledger=createFakeLedger({people:[...CREDIT_PEOPLE.map(row=>({...row})),...extra]});
 const app=await serve(t,ledger.credit),root='/console/quota';
 const first=await (await app.get(root)).text();
 assert.equal(listed(first).length,50);
 assert.equal(statOf(first,'在管人员'),'64','the counts cover every page');
 assert.match(first,/<span class="note">64 人<\/span>/);
 assert.match(first,/<nav class="pager" aria-label="翻页">[^]*?第 1 \/ 2 页/);
 const next=anchor(first,'下一页');
 assert.equal(new URL(next,origin).searchParams.get('page'),'2');
 const filters=first.match(/<form class="bar fl quota-filters"[^]*?<\/form>/)[0];
 assert.doesNotMatch(filters,/name="page"/,'a new filter starts at page 1');
 const second=await (await app.get(next)).text();
 const onSecond=listed(second);
 assert.equal(onSecond.length,14);
 assert.ok(onSecond.every(account=>!listed(first).includes(account)));
 assert.equal(new URL(statLink(second,'需处理'),origin).searchParams.get('page'),null,'a count link starts at page 1');
 const target=onSecond.find(account=>account.startsWith('m'));
 const opened=await (await app.get(root+'?who='+target)).text();
 assert.match(opened,/人员详情/);
 assert.ok(listed(opened).includes(target),'a linked person opens on the page that holds them');
 const usage='href="/console/usage/person?id='+target+'"';
 assert.ok(rowOf(second,target).includes(usage),'a name opens the 用量 page of that person');
 assert.ok(opened.match(/<dialog[^]*?<\/dialog>/)[0].includes(usage),'and so does the detail');
 const back=opened.match(/data-back="([^"]+)"/)[1].replaceAll('&amp;','&');
 assert.equal(new URL(back,origin).searchParams.get('page'),'2','closing returns to that page');
 const grant=await (await app.get(root+'?grant='+target)).text();
 assert.match(grant,/name="at" value="[^"]*page=2[^"]*"/,'the grant returns to that page');
});
