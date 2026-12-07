import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCreditStore,openCreditStore} from './credit-store.mjs';
import {LIST_COLUMNS,bookList,formatList,listRows,main,parseList,rangeCharges,readLogRange,summarize} from './supplier-reprice.mjs';

const Y=1_000_000,T0=Date.UTC(2026,11,3,12),FROM=T0-3600000,TO=T0+3600000;

/** A ledger with charges around T0: four that name a request id in range, one without, and ones the range leaves out. */
function ledger(store,clock){
 const at=(ms,work)=>{clock.t=ms;work();};
 const chat=(key,account,micros,labels,kind='chat')=>store.settle({key,account,kind,micros,state:'estimated',labels});
 at(T0,()=>chat('chat:a1','aaaa',5*Y,{upstream_request_id:'request-0001',model_answered:'gemini-x',basis:'ratio'}));
 at(T0+1000,()=>chat('chat:a2','bbbb',3*Y,{upstream_request_id:'request-0002',model_answered:'claude-y',basis:'quote'}));
 at(T0+2000,()=>chat('chat:a3','aaaa',1*Y,{model_answered:'gemini-x',basis:'ratio'}));
 at(T0+3000,()=>chat('chat:a4','aaaa',1*Y,{upstream_request_id:'request-0004',model_answered:'gemini-x',basis:'supplier'}));
 at(T0+4000,()=>chat('image:a5','cccc',10*Y,{upstream_request_id:'request-0005',model_answered:'img-z',basis:'ratio'},'image'));
 at(T0+5000,()=>chat('gen:a6','aaaa',7*Y,{upstream_request_id:'request-0006',basis:'quote'},'video'));
 at(TO,()=>chat('chat:a7','aaaa',1*Y,{upstream_request_id:'request-0007',model_answered:'gemini-x',basis:'ratio'}));
 at(T0+6000,()=>chat('chat:a8','bbbb',2*Y,{upstream_request_id:'request-0008',model_answered:'claude-y',basis:'ratio'}));
 store.correct({correctionId:'earlier',chargeKey:'chat:a2',micros:-0.5*Y,reason:'earlier refund'});
}
const AMOUNTS=new Map([['request-0001',4*Y],['request-0002',2.5*Y],['request-0005',12*Y],['request-0004',9*Y]]);

test('a list names each charge in range with 剧变\'s amount and the difference, and its totals put the largest refund first',()=>{
 const clock={t:T0},db=new DatabaseSync(':memory:'),store=createCreditStore(db,{migrate:true,now:()=>clock.t});ledger(store,clock);
 const {charges,withoutId}=rangeCharges(db,{from:FROM,to:TO});
 assert.deepEqual(charges.map(charge=>[charge.key,charge.micros,charge.corrected,charge.request_id]),
  [['chat:a1',5*Y,0,'request-0001'],['chat:a2',3*Y,-0.5*Y,'request-0002'],['image:a5',10*Y,0,'request-0005'],['chat:a8',2*Y,0,'request-0008']]);
 assert.equal(withoutId,1);
 assert.deepEqual(rangeCharges(db,{from:FROM,to:TO,models:['gemini-x']}),{charges:[charges[0]],withoutId:1});
 const rows=listRows(charges,AMOUNTS);
 assert.deepEqual(rows[0],{key:'chat:a1',account:'aaaa',kind:'chat',model:'gemini-x',created_at:'2026-12-03 20:00:00',basis:'ratio',recorded_micros:5*Y,corrected_micros:0,jubian_micros:4*Y,diff_micros:-1*Y,request_id:'request-0001'});
 assert.deepEqual(rows.map(row=>[row.jubian_micros,row.diff_micros]),[[4*Y,-1*Y],[2.5*Y,0],[12*Y,2*Y],['','']]);
 const names={aaaa:'甲',bbbb:'乙'};
 assert.deepEqual(summarize(rows,id=>names[id]??id),{charges:4,matched:3,recorded:'17.50',jubian:'18.50',diff:'1.00',
  byPerson:[{name:'甲',charges:1,recorded:'5.00',jubian:'4.00',diff:'-1.00'},{name:'乙',charges:1,recorded:'2.50',jubian:'2.50',diff:'0.00'},{name:'cccc',charges:1,recorded:'10.00',jubian:'12.00',diff:'2.00'}],
  byModel:[{name:'gemini-x',charges:1,recorded:'5.00',jubian:'4.00',diff:'-1.00'},{name:'claude-y',charges:1,recorded:'2.50',jubian:'2.50',diff:'0.00'},{name:'img-z',charges:1,recorded:'10.00',jubian:'12.00',diff:'2.00'}]});
 const text=formatList(rows);
 assert.equal(text.split('\n')[0],LIST_COLUMNS.join('\t'));assert.ok(text.endsWith('\n'));
 assert.deepEqual(parseList(text),rows.map(row=>({...row})));
 assert.throws(()=>parseList('key\taccount\n'),/not a reprice list/);
 assert.throws(()=>parseList(LIST_COLUMNS.join('\t')+'\nchat:a1\taaaa\n'),/line 2 has 2 cells/);
 assert.throws(()=>parseList(text.replace('\t-1000000\t','\t-1.5\t')),/diff_micros is not a whole number/);
});

test('booking a list appends one correction per difference once, skips charges changed since, and undo takes back exactly that',()=>{
 const clock={t:T0},db=new DatabaseSync(':memory:'),store=createCreditStore(db,{migrate:true,now:()=>clock.t});ledger(store,clock);
 const rows=listRows(rangeCharges(db,{from:FROM,to:TO}).charges,AMOUNTS);
 const spent=account=>store.wallet('p:'+account).spent;
 const before={aaaa:spent('aaaa'),cccc:spent('cccc')};
 assert.deepEqual(bookList(store,db,{rows,id:'reprice-1'}),{booked:2,micros:1*Y,skipped:0,unchanged:2});
 assert.deepEqual([spent('aaaa')-before.aaaa,spent('cccc')-before.cccc],[-1*Y,2*Y]);
 assert.deepEqual(store.corrections({account:'aaaa'}).map(item=>[item.correctionId,item.chargeKey,item.micros,item.reason]),[['reprice-1','chat:a1',-1*Y,'按剧变逐笔实收重算 reprice-1']]);
 assert.equal(store.charge('chat:a1').micros,5*Y);
 assert.deepEqual(bookList(store,db,{rows,id:'reprice-1'}),{booked:0,micros:0,skipped:0,unchanged:4});
 // The same list under another id: both charges now carry reprice-1, so the list no longer describes them.
 assert.deepEqual(bookList(store,db,{rows,id:'reprice-2'}),{booked:0,micros:0,skipped:2,unchanged:2});
 assert.deepEqual(bookList(store,db,{rows,id:'reprice-1',undo:true}),{booked:2,micros:-1*Y,skipped:0,unchanged:2});
 assert.deepEqual([spent('aaaa'),spent('cccc')],[before.aaaa,before.cccc]);
 assert.deepEqual(bookList(store,db,{rows,id:'reprice-1',undo:true}),{booked:0,micros:0,skipped:0,unchanged:4});
 assert.deepEqual(bookList(store,db,{rows,id:'never-booked',undo:true}),{booked:0,micros:0,skipped:0,unchanged:4});
});

/** A fake 剧变 personal log: entries at given seconds, newest id first, `total` capped at 10000 like new-api. */
function fakeLog(entries){
 const requests=[];
 const fetch=async url=>{
  const query=new URL(url).searchParams;requests.push({start:Number(query.get('start_timestamp')),end:Number(query.get('end_timestamp')),page:Number(query.get('p'))});
  if(requests.limited){requests.limited--;return {ok:false,status:429,headers:new Headers({'retry-after':'5'}),body:null};}
  const start=Number(query.get('start_timestamp')),end=Number(query.get('end_timestamp')),page=Number(query.get('p')),size=Number(query.get('page_size'));
  const inside=entries.filter(entry=>entry.at>=start&&entry.at<=end).sort((a,b)=>b.id-a.id);
  const items=inside.slice((page-1)*size,page*size).map(entry=>({id:entry.id,type:2,request_id:entry.requestId,quota:entry.quota,created_at:entry.at,model_name:'m',other:'{}'}));
  return {ok:true,status:200,text:async()=>JSON.stringify({success:true,data:{page,page_size:size,total:Math.min(inside.length,10000),items}})};
 };
 return {fetch,requests};
}

test('a log range is read window by window from the oldest, shortening dense windows, within the page budget and after a 429',async()=>{
 const from=1_800_000_000,to=from+3599;
 // 450 entries in the first minute, then one every 20 seconds.
 const entries=[...Array.from({length:450},(_,index)=>({at:from+Math.floor(index/8),requestId:'request-'+String(index).padStart(5,'0'),quota:500000})),
  ...Array.from({length:177},(_,index)=>({at:from+60+index*20,requestId:'later-'+String(index).padStart(5,'0'),quota:250000}))].map((entry,id)=>({...entry,id}));
 const log=fakeLog(entries);log.requests.limited=1;
 let clock=0;const slept=[],seen=[];
 const found=await readLogRange({origin:'https://gw.example',access:{user:42,token:'sk-access'},from,to,quotaPerYuan:500000,pagesPerMinute:5,maxPages:2,fetch:log.fetch,
  now:()=>clock,sleep:async ms=>{slept.push(ms);clock+=ms;},progress:(at,count)=>seen.push([at,count])});
 assert.equal(found.size,entries.length);
 assert.equal(found.get('request-00000'),Y);assert.equal(found.get('later-00000'),0.5*Y);
 assert.equal(slept[0],5000,'waited out the 429');
 assert.ok(slept.slice(1).every(ms=>ms>0)&&slept.length>1,'kept to five pages a minute');
 assert.ok(log.requests.every(request=>request.page<=2),'no window took more than two pages');
 assert.ok(log.requests.some(request=>request.page===1&&request.end-request.start<599),'a dense window was shortened');
 assert.equal(seen.at(-1)[0],to);assert.equal(seen.at(-1)[1],entries.length);
 const covered=[];for(const request of log.requests)if(request.page===1)covered.push([request.start,request.end]);
 assert.equal(covered[0][0],from);
 await assert.rejects(readLogRange({origin:'https://gw.example',access:{user:42,token:'x'},from,to,quotaPerYuan:500000,pagesPerMinute:5,
  fetch:async()=>({ok:false,status:401,headers:new Headers(),body:null}),sleep:async()=>{}}),error=>error.refused===true);
});

test('write and undo copy the ledger to a checked private backup before booking, and refuse incomplete arguments',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'muse-reprice-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'credit.sqlite'),clock={t:T0};
 const store=await openCreditStore(file,{migrate:true,now:()=>clock.t});ledger(store,clock);
 const db=new DatabaseSync(file,{readOnly:true});const rows=listRows(rangeCharges(db,{from:FROM,to:TO}).charges,AMOUNTS);db.close();store.close();
 const list=join(dir,'list.tsv');await writeFile(list,formatList(rows),{mode:0o600});
 const env={MUSE_CREDIT_DB:file},printed=[],print=line=>printed.push(line);
 assert.equal(await main(['write','--list',list,'--id','reprice-1','--backup',join(dir,'before.sqlite'),'--reason','主人 12-06 同意补收'],env,print),0);
 assert.deepEqual(JSON.parse(printed.at(-1)),{command:'write',id:'reprice-1',backup:join(dir,'before.sqlite'),reason:'主人 12-06 同意补收',booked:2,micros:1*Y,skipped:0,unchanged:2});
 const reasons=file=>{const read=new DatabaseSync(file,{readOnly:true});try{return read.prepare('SELECT DISTINCT correction_id,reason FROM corrections ORDER BY seq').all().map(row=>[row.correction_id,row.reason]);}finally{read.close();}};
 assert.deepEqual(reasons(file).filter(([id])=>id.startsWith('reprice-1')),[['reprice-1','主人 12-06 同意补收']],'--reason is what every correction of the run records');
 if(process.platform!=='win32')assert.equal((await stat(join(dir,'before.sqlite'))).mode&0o777,0o600);
 const copy=new DatabaseSync(join(dir,'before.sqlite'),{readOnly:true});
 assert.equal(copy.prepare("SELECT count(*) AS n FROM corrections WHERE correction_id='reprice-1'").get().n,0);copy.close();
 assert.equal(await main(['undo','--list',list,'--id','reprice-1','--backup',join(dir,'after.sqlite')],env,print),0);
 assert.equal(JSON.parse(printed.at(-1)).micros,-1*Y);
 assert.deepEqual(reasons(file).filter(([id])=>id==='reprice-1-undo'),[['reprice-1-undo','撤回按剧变逐笔实收的重算 reprice-1']],'without --reason the undo keeps its own reason');
 for(const bad of ['','line\nbreak','x'.repeat(201)])
  await assert.rejects(main(['write','--list',list,'--id','reprice-9','--backup',join(dir,'r.sqlite'),'--reason',bad],env,print),/--reason must be 1-200 characters/);
 await assert.rejects(main(['write','--list',list,'--id','reprice-1','--backup','relative.sqlite'],env,print),/--backup must be an absolute path/);
 await assert.rejects(main(['write','--list',list,'--id','bad id','--backup',join(dir,'x.sqlite')],env,print),/--id must be/);
 await assert.rejects(main(['list','--origin','http://gw.example','--from','2026-12-03T19:12+08:00','--to','2026-12-04T14:34+08:00','--out',join(dir,'l.tsv')],env,print),/https origin/);
 await assert.rejects(main(['list','--origin','https://gw.example','--from','2026-12-04T14:34+08:00','--to','2026-12-03T19:12+08:00','--out',join(dir,'l.tsv')],env,print),/--to must be after --from/);
 await assert.rejects(main(['list','--origin','https://gw.example','--from','yesterday','--to','2026-12-04T14:34+08:00','--out',join(dir,'l.tsv')],env,print),/--from must be an ISO time/);
 await assert.rejects(main(['list','--origin','https://gw.example','--from','2026-12-03T19:12+08:00','--to','2026-12-04T14:34+08:00','--out',join(dir,'l.tsv')],env,print),/MUSE_OWNER_ACCOUNT_ID names no owner/);
 await assert.rejects(main(['list','--origin'],env,print),/--name value pairs/);
 assert.equal(await main([],env,print),2);
});
