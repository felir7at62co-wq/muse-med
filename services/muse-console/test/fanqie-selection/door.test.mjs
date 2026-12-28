/** Offline test. Actual HTTP entry, scopes, private console and web. Last socket only serves synthetic observations. */
import {fixture,read,publish,allScopes,bookId,finish,publishFields,saveFields,batch,day,at,permit,start,stop} from './door-base.mjs';
import {cp,work,heat,day as on,bookId as code} from './loop-fixture.mjs';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import test from 'node:test';
import {createDataSource} from '../../sources.mjs';
import {addExam} from '../../exams.mjs';
const queue='/console/fanqie/ranking?include=leads';
const count=(db,table)=>db.prepare('SELECT count(*) as n FROM '+table).get().n;
const online=Date.parse('2026-12-27T16:00:00+08:00');
async function linked(t,fixtureRights=cp,simulatedFault=null){
 const root=await mkdtemp('/tmp/fq-history-link-');
 const path=root+'/station.sock';permit(path);
 const calls=[];
 const srv=createServer((req,res)=>{
  const {url,method}=req;
  calls.push({url,method});
  const id=/^\/api\/works\/fanqie%3A([0-9]+)$/.exec(url)?.[1];
  let body=url==='/api/fanqie/copyright?offset=0&limit=50&bookId='+code?fixtureRights:
   url==='/api/adx/board?date='+on?heat:id&&id!=='7000'?work(id):null;
  if(id==='7001')body.work.wordCount=null;
  if(id==='7002')body.work.metrics=[];
  if(id==='7004'){body.work.title=null;body.work.metadataStatus='unavailable';}
  const status=simulatedFault&&url.startsWith('/api/fanqie/copyright')?503:
    id==='8888'?429:id==='8887'?403:body?200:404;
  res.writeHead(status,{'content-type':'application/json','connection':'close'});
  res.end(JSON.stringify(status===200?body:{code:simulatedFault,error:'skip-fixture'}));
 });
 await start(srv,path);
 t.after(async()=>{await stop(srv);await rm(root,{recursive:true,force:true});});
 const data=createDataSource({socketPath:path,timeoutMs:1500});
 const f=await fixture(t,'on',true,null,{clock:()=>online,data});
 const user=await f.auth('member',read);
 const query=args=>f.run(user,'sources',args);
 return {calls,f,user,query};
}
const jsonError=r=>r.body.result?.structuredContent?.code??r.body.error?.code??r.body.code??r.status;
const expectDenied=async promise=>{
 const r=await promise;
 assert.ok(r.status>=400||r.body.error||r.body.result?.isError);
 return jsonError(r);
};
const leads=(requestId,rows)=>({requestId,leadsJson:JSON.stringify(rows)});
const source='离线样本 · 编辑选材核对';
const head={bookId:'99123456',title:'花开河畔',source,observedOn:'2026-12-15'};
const lead=(extra)=>({...head,...extra});
const samples=[
 lead({leadType:'benchmark'}),
 lead({leadType:'oldLive',dramaTitle:'花开如故',dramaId:'7700',favorites:1000000}),
 lead({leadType:'oldLive',bookId:'9988',title:'花开风吹',dramaTitle:'又一季',dramaId:'7701',followCount:1222333}),
 lead({leadType:'pair',candidateId:'77123001',candidateTitle:'春风已渡',same:'原表比较母子相认',hook:'从母子相认切入'}),
 lead({leadType:'pair',candidateId:'77123002',candidateTitle:'春风又渡'}),
 ...['low_readers','seasons','mixed','unlisted','overadapted'].map(reasonCode=>lead({leadType:'history',reasonCode,reason:'早期选材记录，需核新依据'}))
];

test('full MCP and console make three authenticated batches for 121 saved works and retain native source numbers',async t=>{
 const {calls,f,user,query}=await linked(t);
 const schema=(await f.rpc(user,'tools/list')).body.result.tools.find(x=>x.name==='fanqie_sources').inputSchema.properties.bookIds;
 assert.equal(schema.maxItems,50);assert.equal(schema.items.type,'string');
 const ids=Array.from({length:121},(_,i)=>String(8100000000000000000n+BigInt(i)));
 const n=performance.now(),received=[],lengths=[];
 for(let i=0;i<121;i+=50){
  const result=await query({source:'fanqie',bookIds:ids.slice(i,i+50)});
  assert.equal(result.status,'ok');assert.equal(result.complete,true);lengths.push(result.matched);
  assert.ok(result.items.every(r=>r.readers===0&&r.words===311101&&r.observedAt===Date.parse(on+'T09:00:00+08:00')));
  assert.ok(!JSON.stringify(result).includes('skip-fixture'));
  received.push(...result.items.map(r=>r.bookId));
 }
 assert.deepEqual(lengths,[50,50,21]);assert.deepEqual(received,ids);assert.equal(calls.length,121);
 t.diagnostic('synthetic public MCP=3 local station GET=121 order=121/121 elapsed-ms='+Math.ceil(performance.now()-n));
 const copyright=await query({source:'copyright',bookId:code});
 assert.equal(copyright.status,'partial');
 assert.deepEqual(copyright.items.map(r=>[r.bookId,r.picked,r.adapting,r.listed]),[[code,0,null,0]]);
 const adx=await query({source:'adx',date:on});
 assert.equal(adx.status,'ok');assert.equal(adx.date,on);
 assert.equal(adx.items[0].sourceMetrics.consumeNum,'0');
 const single=await query({source:'fanqie',bookId:code});assert.equal(single.items[0].bookId,code);
 assert.equal(calls.length,124);assert.ok(calls.every(c=>c.method==='GET'));
});
test('unknown fields, missing books and a stopped upstream remain distinct through tools/call',async t=>{
 const {calls,query}=await linked(t);
 const part=await query({source:'fanqie',bookIds:['7000','7001','7002','8888','7003']});
 assert.deepEqual(part.items.map(x=>x.status),['unknown','ok','ok','unavailable','not_requested']);
 assert.equal(part.matched,2);assert.equal(part.complete,false);assert.equal(part.reason,'rate_limited');
 assert.equal(part.items[1].words,null);assert.equal(part.items[2].readers,null);
 assert.equal(calls.length,4);assert.equal(JSON.stringify(part).includes('skip-fixture'),false);
});
test('a station refusal discards prior rows and no further lookup follows',async t=>{
 const {calls,f,user}=await linked(t);
 await expectDenied(f.call(user,'sources',{source:'fanqie',bookIds:['7001','8887','7003']}));
 assert.equal(calls.length,2);
});
test('public schema forbids duplicate, non-string, overlong or mixed selectors before the station',async t=>{
 const {calls,f,user}=await linked(t);
 for(const arg of [{bookIds:[]},{bookIds:['1','1']},{bookIds:[1]},{bookIds:['1a']},{bookIds:['1'],bookId:'1'},
  {bookIds:['1'],source:'copyright'},{bookIds:['1'],limit:50},{bookIds:Array.from({length:51},(_,i)=>String(i+1))}]){
  await expectDenied(f.call(user,'sources',{source:'fanqie',...arg}));
 }
 assert.equal(calls.length,0);
});
test('the existing maintain-only grant can log leads; everyone with reading access can verify the same queue',async t=>{
 const f=await fixture(t),user=await f.auth('member',read);
 const g=await f.auth('owner',undefined,[],true,'fanqie_catalog');
 assert.equal(g.scope,[read,publish].join(' '));
 assert.ok(!(await f.listed(user)).includes('fanqie_publish_leads'));
 assert.ok((await f.listed(g)).includes('fanqie_publish_leads'));
 const req=leads('fixture-01',samples);
 assert.equal((await f.call(user,'publish_leads',req)).status,403);
 assert.equal((await f.site(null,queue)).status,401);
 const result=await f.run(g,'publish_leads',req);
 assert.deepEqual([result.saved,result.ranked,result.added,result.eligible],[10,false,false,false]);
 assert.deepEqual(await f.run(g,'publish_leads',req),result);
 const dedupe=await f.run(g,'publish_leads',{...req,requestId:'fixture-02'});
 assert.deepEqual([dedupe.saved,dedupe.unchanged],[0,10]);
 const page=await f.run(user,'catalog_list',{scope:'leads'});
 assert.deepEqual(page.counts,{benchmark:1,pair:2,history:5,oldLive:2});
 assert.ok(page.items.every(i=>i.reviewOnly&&!i.ranked&&!i.eligible&&!i.snapshot&&!i.actor&&!i.requestId));
 const old=page.items.filter(i=>i.leadType==='oldLive');
 assert.ok(old.some(x=>x.favorites===1000000&&x.followCount===null));
 assert.ok(old.some(x=>x.favorites===null&&x.followCount===1222333&&x.missing.includes('收藏原数待核')));
 const web=await f.site('member',queue);
 assert.equal(web.status,200);assert.deepEqual(web.body,page);
 assert.match(web.headers['cache-control'],/no-store/);
 const second=await f.run(user,'catalog_list',{scope:'leads',leadType:'history',offset:3,limit:2});
 assert.equal(second.total,5);assert.equal(second.items.length,2);
 assert.deepEqual(second,(await f.site('member',queue+'&leadType=history&offset=3&limit=2')).body);
 const selected=await f.run(user,'catalog_list',{scope:'leads',bookId:samples[3].candidateId});
 assert.equal(selected.total,1);
 assert.equal((await f.run(user,'catalog_list',{scope:'leads',fromDate:'2026-12-16'})).total,0);
 for(const scope of ['all','current','excluded','history','benchmarks']){
   assert.equal((await f.run(user,'catalog_list',{scope})).total,0);
 }
 assert.equal(count(f.state,'fanqie_reserves'),0);
 assert.equal(count(f.state,'fanqie_books'),0);
 assert.equal((await f.call(g,'add_reserve',{bookId:head.bookId})).status,403);
});
test('nonstandard leads cannot append flags or untrusted data, and a bad row cancels the batch',async t=>{
 const f=await fixture(t),g=await f.auth('owner',allScopes);
 const invalid=[{...samples[1],favorites:999999,followCount:2000000},{...samples[0],eligible:true},{...samples[0],reason:'https://example.invalid/'},
  {...samples[0],source:' /Users/test/local '},{...samples[0],observedOn:'2026-12-30'},{...samples[3],candidateId:head.bookId}];
 for(const row of invalid){
  await expectDenied(f.call(g,'publish_leads',leads('invalid-test',[samples[5],row])));
 }
 await expectDenied(f.call(g,'publish_leads',leads('repeat-test',[samples[1],samples[1]])));
 await expectDenied(f.call(g,'publish_leads',leads('over-test',Array.from({length:51},(_,i)=>({...samples[0],bookId:String(i+1)})))));
 assert.equal(count(f.state,'fanqie_catalog_log'),0);
});
test('single comparison can be proposed without promoting it, while review decisions require the latest revision',async t=>{
 const f=await fixture(t),g=await f.auth('admin',allScopes);
 const proposal={requestId:'suggested',originalId:'44441',candidateId:'44442',status:'lead',originalTitle:'松花',candidateTitle:'杏花',source};
 const one=await f.run(g,'publish_pair',proposal);assert.equal(one.saved,1);
 const p=async()=> (await f.run(g,'catalog_list',{scope:'leads'})).items[0];
 const read0=await p();assert.equal(read0.reviewState,'pending');
 const original={leadType:'pair',bookId:'44441',candidateId:'44442',revision:read0.revision};
 const review={...original,decision:'close',reviewNote:'核对原表后保留备查'};
 const first=await f.run(g,'publish_leads',leads('close',[review]));
 assert.equal(first.saved,1);const closed=await p();assert.equal(closed.reviewState,'closed');
 await expectDenied(f.call(g,'publish_leads',leads('stale',[{...review,decision:'reopen'}])));
 await f.run(g,'publish_leads',leads('reopen',[{...review,decision:'reopen',revision:closed.revision}]));
 assert.equal((await p()).reviewState,'pending');
 await expectDenied(f.call(g,'publish_pair',{...proposal,source:'这条记录变了'}));
 assert.equal((await p()).source,source);
});
test('new observations prompt a second look without removing old evidence or rewriting any edition or episode',async t=>{
 const f=await fixture(t),g=await f.auth('owner',allScopes);
 const row={...samples[5],bookId,title:'离线联调·灶台上的星光',observedOn:'2026-12-19',readers:9888};
 await f.run(g,'publish_leads',leads('reader-change',[row]));
 const check=async()=> (await f.run(g,'catalog_list',{scope:'leads',leadType:'history'})).items[0];
 assert.equal((await check()).reviewState,'pending');
 await f.run(g,'finish_batch',finish('running'));
 await f.run(g,'publish_book',publishFields);
 await f.run(g,'save_editions',saveFields);
 const updated=await check();assert.equal(updated.latestReaders,82500);
 assert.equal(updated.reviewState,'recheck');assert.equal(updated.readers,9888);
 assert.deepEqual((await f.site('member',queue+'&reviewState=recheck')).body.items,[updated]);
 assert.equal((await f.run(g,'catalog_list',{scope:'excluded'})).total,0);
 assert.equal((await f.run(g,'catalog_list',{scope:'current'})).total,1);
});
test('separate review histories for the same book, date range and decision target',async t=>{
 const f=await fixture(t),g=await f.auth('owner',allScopes);
 const a=samples[5],b={...a,observedOn:'2026-12-16'};
 const first=await f.run(g,'publish_leads',leads('dated',[a,b]));
 assert.equal(first.saved,2);
 const items=async()=> (await f.run(g,'catalog_list',{scope:'leads',leadType:'history',bookId:a.bookId})).items;
 const prior=await items();
 assert.deepEqual(prior.map(x=>x.observedOn),[b.observedOn,a.observedOn]);
 const close={bookId:a.bookId,leadType:'history',reasonCode:a.reasonCode,revision:prior[0].revision,decision:'close',reviewNote:'复查记录日期'};
 await expectDenied(f.call(g,'publish_leads',leads('bad-day',[{...close,observedOn:a.observedOn}])));
 await f.run(g,'publish_leads',leads('decision',[{...close,observedOn:b.observedOn}]));
 const after=await items();
 assert.deepEqual(after.map(x=>x.reviewState),['pending','closed']);
 assert.equal(after[0].revision,prior[1].revision);
 assert.equal((await f.site('member',queue+'&fromDate=2026-12-16')).body.items[0].reviewNote,'复查记录日期');
});
test('both names and evidence are held on the private and web path when an exam is opened',async t=>{
 const f=await fixture(t),g=await f.auth('owner',allScopes),user=await f.auth('member',read);
 const entry={...samples[3],candidateTitle:'只给本机核查的候选甲'};
 const req=leads('masked',[entry,samples[1],{...samples[5],reason:'只给本机核查的候选甲'}]);
 await f.run(g,'publish_leads',req);
 const context={state:f.state,scope:{role:'owner',id:f.users.owner.id,all:true},me:{id:f.users.owner.id},now:at,records:()=>null};
 addExam(context,{category:'exam',hide:'script',names:entry.candidateTitle});
 const page=await f.run(user,'catalog_list',{scope:'leads'});
 assert.equal(page.total,1);assert.equal(page.items[0].leadType,'oldLive');
 assert.equal(page.items[0].source,undefined);
 assert.deepEqual((await f.site('member',queue)).body,page);
 assert.ok(!JSON.stringify(page).includes(entry.candidateTitle));
 await expectDenied(f.call(g,'publish_leads',req));
});
test('earlier copyright and adapting evidence are dated and separate from the latest nulls',async t=>{
 const fixtureRights=structuredClone(cp);
 fixtureRights.items[0].copyright=null;
 fixtureRights.items[0].previousEvidence={copyright:{value:'番茄小说',observedAt:95,origin:'ip_detail',actor:'skip-fixture'},
    adapting:{value:0,observedAt:99,origin:'shortdramas_ip'}};
 const {query}=await linked(t,fixtureRights);
 const page=await query({source:'copyright',bookId:code}),row=page.items[0];
 assert.deepEqual([row.copyright,row.adapting],[null,null]);
 assert.deepEqual(row.previousEvidence.copyright,{value:'番茄小说',observedAt:95,origin:'ip_detail'});
 assert.equal(row.previousEvidence.adapting.value,0);assert.ok(!JSON.stringify(page).includes('skip-fixture'));
 fixtureRights.items[0].previousEvidence.copyright.observedAt=102;
 const later=await query({source:'copyright',bookId:code});
 assert.equal(later.status,'unavailable');assert.equal(later.items.length,0);
});
test('missing copyright index, malformed station state and arbitrary source text are separated safely',async t=>{
 for(const [code503,reason] of [['index_not_configured','index_not_configured'],['snapshot_unavailable','snapshot_unavailable'],['private_message','unavailable']]){
  const {query}=await linked(t,cp,code503);
  const page=await query({source:'copyright',bookId:code});
  assert.equal(page.status,'unavailable');assert.equal(page.reason,reason);
  assert.ok(!JSON.stringify(page).includes('skip-fixture'));
 }
});

test('one unavailable title does not drop adjacent valid station snapshots',async t=>{
 const {query}=await linked(t);
 const page=await query({source:'fanqie',bookIds:['7003','7004','7005']});
 assert.deepEqual(page.items.map(it=>it.title),['样本7003',null,'样本7005']);
 assert.equal(page.items[1].metadataStatus,'unavailable');
 assert.equal(page.matched,3);
});

test('metrics evidence is still auditable by the owner but not exposed to readers in ranking, detail, list and reserve',async t=>{
 const f=await fixture(t),g=await f.auth('owner',allScopes),v=await f.auth('member',read);
 await f.run(g,'finish_batch',finish('running'));
 await f.run(g,'publish_book',publishFields);
 await f.run(g,'save_editions',saveFields);
 await f.run(g,'finish_batch',finish('complete'));
 const current=()=>f.run(v,'catalog_list',{scope:'current'});
 assert.equal((await current()).total,1);
 const tag='synthetic-metric-audit',src='仅限维护者标记';
 await f.run(g,'finish_batch',{batch:tag,status:'running',requestId:'marker-start'});
 const update={bookId,readers:82345,checkedAt:at-1,source:src};
 const mr=await f.run(g,'publish_book',{batch:tag,requestId:'marker-update',bookJson:JSON.stringify(update)});
 assert.equal(mr.applied,true);
 await f.run(g,'finish_batch',{batch:tag,status:'complete',requestId:'marker-end'});
 const today=await current();assert.equal(today.total,1);assert.equal(today.batch,batch);
 assert.equal(today.items[0].readers,82345);
 assert.equal((await f.site('member','/console/fanqie/ranking')).body.fresh[0].bookId,bookId);
 assert.ok(JSON.stringify(await f.run(g,'find_book',{bookId})).includes(src));
 const safe=b=>{const s=JSON.stringify(b);
  assert.ok(!s.includes(src)&&!s.includes(tag)&&!s.includes('"fieldSources"')&&!s.includes('"conflicts"'));};
 const detail=await f.run(v,'find_book',{bookId});safe(detail);
 assert.equal(detail.book.readers,82345);
 await f.run(g,'add_reserve',{bookId,requestId:'marker-pick'});
 for(const [tool,args] of [['catalog_list',{scope:'all'}],['catalog_list',{scope:'history'}],
    ['list_reserves',{}],['get_reserve',{bookId}]])safe(await f.run(v,tool,args));
 for(const path of ['ranking','list','list?view=board','list?view=reserve','detail?bookId='+bookId]){
  const result=await f.site('member','/console/fanqie/'+path);
  assert.equal(result.status,200,path);safe(result.body);
 }
 await f.run(g,'finish_batch',{batch:'real-empty',status:'complete',requestId:'actual-no-books'});
 const empty=await current();
 assert.equal(empty.total,0);assert.equal(empty.batch,'real-empty');
});

test('a late import of older season evidence does not masquerade as a new finding',async t=>{
 const f=await fixture(t),g=await f.auth('owner',allScopes);
 const row={...samples[6],bookId,title:'离线联调·灶台上的星光',observedOn:'2026-12-18'};
 await f.run(g,'publish_leads',leads('season-recheck',[row]));
 await f.run(g,'finish_batch',finish('running'));
 await f.run(g,'publish_book',publishFields);
 const state=async()=> (await f.run(g,'catalog_list',{scope:'leads',leadType:'history'})).items[0];
 await f.run(g,'save_editions',{...saveFields,requestId:'season-before',observedAt:at-4*86400000});
 assert.equal((await state()).reviewState,'pending');
 await f.run(g,'save_editions',saveFields);
 assert.equal((await state()).reviewState,'recheck');
 assert.equal((await state()).latestOn,day);
});

test('232 synthetic live leads and 288 historical reviews stay out of the ranked, excluded and reserve collections',async t=>{
 const f=await fixture(t),g=await f.auth('owner',undefined,[],true,'fanqie_catalog'),v=await f.auth('member',read);
 const lives=Array.from({length:232},(_,i)=>({...samples[1],bookId:String(7600000+i),
   title:'隔离老剧原著'+i,dramaId:String(7770000+i),dramaTitle:'隔离真人剧'+i}));
 const split=[105,30,81,32,40];
 let index=0;
 const history=split.flatMap((n,i)=>Array.from({length:n},()=>({...samples[5+i],bookId:String(7800000+(index++)),title:'离线复核'+index})));
 assert.equal(history.length,288);
 const first=await f.site('member','/console/fanqie/ranking');
 assert.equal(first.status,200);
 for(const [label,rows] of [['oldLive',lives],['history',history]]){
  let imported=0;
  for(let i=0;i<rows.length;i+=50){
   const p=leads('bulk-'+label+'-'+i,rows.slice(i,i+50));
   const receipt=await f.run(g,'publish_leads',p);
   imported+=receipt.saved;
   assert.equal(receipt.saved,Math.min(50,rows.length-i));
  }
  assert.equal(imported,rows.length);
 }
 const seen=new Set();
 for(let offset=0;offset<520;offset+=100){
  const page=await f.run(v,'catalog_list',{scope:'leads',offset,limit:100});
  assert.equal(page.total,520);
  assert.equal(page.counts.history,288);assert.equal(page.counts.oldLive,232);
  assert.deepEqual((await f.site('member',queue+'&offset='+offset+'&limit=100')).body,page);
  for(const x of page.items){
   assert.ok(x.reviewOnly&&!x.ranked&&!x.eligible);seen.add(x.bookId);
  }
 }
 assert.equal(seen.size,520);
 const end=await f.site('member','/console/fanqie/ranking');
 assert.equal(end.status,200);assert.deepEqual(end.body.dates,first.body.dates);
 for(const scope of ['all','current','excluded'])assert.equal((await f.run(v,'catalog_list',{scope})).total,0);
 assert.equal(count(f.state,'fanqie_reserves'),0);
});

test('pair hook accepts 500 units; no wider cap for other fields or text safety checks',async t=>{
 const f=await fixture(t),g=await f.auth('owner',undefined,[],true,'fanqie_catalog');
 const hook='改编'.repeat(250);
 const proposal=samples[3];
 for(const [i,patch] of [{hook:hook+'后'},{same:'同'.repeat(301)},{difference:'异'.repeat(301)},{hook:'<strong>分析</strong>'},{hook:'https://example.test/'}].entries()){
  await expectDenied(f.call(g,'publish_leads',leads('max-test-'+i,[{...proposal,...patch}])));
 }
 assert.equal((await f.run(g,'catalog_list',{scope:'leads'})).total,0);
 const result=await f.run(g,'publish_leads',leads('hook500',[{...proposal,hook}]));
 assert.equal(result.saved,1);
 const row=(await f.run(g,'catalog_list',{scope:'leads'})).items[0];
 assert.ok(row.reviewOnly&&!row.ranked&&!row.eligible&&row.hook===hook&&!row.reason);
});
