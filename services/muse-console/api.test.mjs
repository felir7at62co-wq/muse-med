import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {openExport,rebuildDaily,COLUMNS} from './export.mjs';
import {openRecords} from './records.mjs';
import {createPrices} from './prices.mjs';
import {createConsole} from './server.mjs';

const prices=createPrices({version:'t1',currency:'CNY',rows:[{provider:'deepseek-official',model:'*',inputMissPerMillion:1,inputHitPerMillion:0.02,outputPerMillion:4}]});
const organization={administrator:true,organization:{status:'ready',departments:[{id:'d1',name:'制作部 / 一组'}]},
 coordination:{tasks:[{id:'t1',ownerAccountId:'u1',prompt:'SECRET PROMPT',state:'delivered'}]},
 members:[{id:'u1',name:'甲',username:'a',admin:true,disabled:false,departmentPaths:[[{id:'d0',name:'制作部'},{id:'d1',name:'一组'}]],usage:{metrics:{requests:3}},
   devices:[{id:'dev1',name:'甲的电脑',platform:'macOS',role:'local',botStatus:'running',mainBot:{id:'m',name:'Muse'},activeTasks:1,remotePath:'/desktop/dev1'}]},
  {id:'u2',name:'乙',username:'b',admin:false,disabled:true,departmentPaths:null,devices:[]}]};

async function serve({viewer,seen=[],failing=false}={}){
 const dir=mkdtempSync(join(tmpdir(),'muse-console-api-')),path=join(dir,'export.sqlite'),db=openExport(path),now=Date.now();
 const add=row=>db.prepare(`INSERT INTO requests(${COLUMNS.join(',')}) VALUES(${COLUMNS.map(()=>'?').join(',')})`).run(...COLUMNS.map(column=>row[column]??null));
 add({id:'r1',account_id:'u1',provider:'deepseek-official',model:'m1',entry:'desktop',started_at:now-1000,finished_at:now-500,outcome:'completed',usage_state:'reported',http_status:200,input_tokens:1000,cache_read_tokens:0,output_tokens:100});
 add({id:'r2',account_id:'u2',provider:'other',model:'m2',entry:'desktop',started_at:now-900,outcome:'failed',usage_state:'reported',http_status:402});
 rebuildDaily(db,now-86_400_000);db.close();
 const records=openRecords(path);
 const gateway={viewer:async(cookie,needs)=>{seen.push(cookie);if(needs?.organization===false)return viewer??{state:'admin',account:{id:'u1',name:'甲'},organization:null,organizationAt:null};if(failing)throw Object.assign(Error('gateway_timeout'),{status:502});return viewer??{state:'admin',account:{id:'u1',name:'甲'},organization};}};
 const server=createServer(createConsole({config:{basePath:'/console',loginPath:'/account',cookieName:'__Host-muse',services:[]},prices,gateway,records:()=>records,
  states:async()=>[{id:'gateway',name:'账号网关',state:'running',since:'Fri 2026-11-20 10:00:00 CST',restarts:0,version:'r36'}]}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 return {get:(path,headers={'x-muse-account-token':'tok_1'},method='GET')=>fetch(origin+'/console/api'+path,{headers,method}),
  close:async()=>{await new Promise(resolve=>server.close(resolve));records.close();rmSync(dir,{recursive:true,force:true});}};
}

test('only an administrator account token opens the interface',async()=>{
 const seen=[],app=await serve({seen});
 try{
  assert.equal((await app.get('/systems',{})).status,401);
  assert.equal((await app.get('/systems',{cookie:'__Host-muse=tok_1'})).status,401);
  assert.equal((await app.get('/systems',{'x-muse-account-token':'bad value'})).status,401);
  assert.equal((await app.get('/systems',{'x-muse-account-token':'tok_1',origin:'https://muse.example'})).status,403);
  assert.deepEqual(seen,[]);
  assert.equal((await app.get('/systems',undefined,'POST')).status,405);
  assert.equal((await app.get('/constructor')).status,404);
  assert.equal((await app.get('/systems')).status,200);
  assert.deepEqual(seen,['__Host-muse=tok_1']);
 }finally{await app.close();}
 for(const [viewer,status,error] of [[{state:'anonymous'},401,'sign_in_required'],[{state:'member',account:{id:'u2'}},403,'administrator_required']]){
  const refused=await serve({viewer});
  try{const response=await refused.get('/people');assert.equal(response.status,status);assert.deepEqual(await response.json(),{error});}
  finally{await refused.close();}
 }
 const down=await serve({failing:true});
 try{const response=await down.get('/people');assert.equal(response.status,502);assert.deepEqual(await response.json(),{error:'gateway_unavailable'});}
 finally{await down.close();}
});

test('systems report service states and route health',async()=>{
 const app=await serve();
 try{
  const value=await (await app.get('/systems')).json();
  assert.equal(value.version,1);assert.deepEqual(value.services.map(item=>[item.id,item.state,item.version]),[['gateway','running','r36']]);
  assert.deepEqual(value.routes.map(route=>[route.provider,route.requests,route.failed]).sort(),[['deepseek-official',1,0],['other',1,1]]);
 }finally{await app.close();}
});

test('people carry roles, departments and devices without prompts, remote paths or account names',async()=>{
 const app=await serve();
 try{
  const text=await (await app.get('/people')).text(),value=JSON.parse(text);
  assert.doesNotMatch(text,/SECRET PROMPT|remotePath|\/desktop\/|username/);
  assert.equal(value.total,2);assert.equal(value.online,1);
  assert.deepEqual(value.members[0],{id:'u1',name:'甲',department:'制作部 / 一组',admin:true,disabled:false,requestsToday:3,
   devices:[{name:'甲的电脑',role:'local',platform:'macOS',botStatus:'running',mainBot:'Muse',activeTasks:1}]});
  assert.deepEqual([value.members[1].department,value.members[1].disabled,value.members[1].requestsToday],[null,true,null]);
 }finally{await app.close();}
});

test('spend ranks one dimension and records page by cursor',async()=>{
 const app=await serve();
 try{
  const spend=await (await app.get('/spend?range=7d&group=person')).json();
  assert.equal(spend.range,'7d');assert.equal(spend.days.length,7);assert.equal(spend.totals.yuan,0.0014);assert.equal(spend.totals.unpricedRequests,1);
  assert.deepEqual(spend.ranking.map(row=>row.label),['甲','乙']);assert.equal(spend.ranked,2);assert.equal(spend.estimated,true);
  const first=await (await app.get('/records?limit=1')).json();
  assert.deepEqual([first.rows.length,first.rows[0].id,first.rows[0].state,first.rows[0].httpStatus,first.rows[0].yuan],[1,'r2','failed',402,null]);
  const second=await (await app.get('/records?limit=1&before='+encodeURIComponent(first.next))).json();
  assert.deepEqual([second.rows[0].id,second.rows[0].name,second.rows[0].department,second.rows[0].yuan,second.next],['r1','甲','制作部 / 一组',0.0014,null]);
  assert.deepEqual((await (await app.get('/records?status=failed')).json()).rows.map(row=>row.id),['r2']);
  assert.deepEqual((await (await app.get('/records?department=d1&limit=9999')).json()).rows.map(row=>row.id),['r1']);
 }finally{await app.close();}
});
