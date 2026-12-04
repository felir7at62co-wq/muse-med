import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openExport,COLUMNS} from './export.mjs';
import {unpaidLines,createAlerts,alertBanner} from './alerts.mjs';

function exportDb(rows){
 const dir=mkdtempSync(join(tmpdir(),'alerts-')),db=openExport(join(dir,'e.sqlite'));
 const add=db.prepare(`INSERT INTO requests(${COLUMNS.join(',')}) VALUES(${COLUMNS.map(()=>'?').join(',')})`);
 const base={account_id:'u1',model:'m',entry:'desktop',usage_state:'reported',outcome:'completed',http_status:200};
 rows.forEach((row,index)=>{const item={...base,id:'r'+index,...row};add.run(...COLUMNS.map(column=>item[column]??null));});
 return {db,close:()=>{db.close();rmSync(dir,{recursive:true,force:true});}};
}

test('a line is unpaid only while its latest call in the last 30 minutes was refused with 402',()=>{
 const now=10_000_000,{db,close}=exportDb([
  {provider:'a',started_at:now-60_000,http_status:402,outcome:'failed'},
  {provider:'b',started_at:now-120_000,http_status:402,outcome:'failed'},{provider:'b',started_at:now-30_000},
  {provider:'c',started_at:now-40*60_000,http_status:402,outcome:'failed'},
 ]);
 try{assert.deepEqual(unpaidLines(db,{now}),[{provider:'a',at:now-60_000}],'b recovered, c is too old');}finally{close();}
});

test('the top line names a broken connector to the viewer and an unpaid line to managers only, and nothing when all is well',async()=>{
 let now=1_000_000,calls=0;
 const {db,close}=exportDb([{provider:'jubian',started_at:now-1000,http_status:402,outcome:'failed'}]);
 try{
  const connectors={list:async session=>{calls++;return session==='s1'?[{id:'nexus',state:'expired'},{id:'jubian',state:'ready'}]:[{id:'nexus',state:'ready'}];}};
  const alerts=createAlerts({connectors,records:()=>db,now:()=>now});
  await alerts.warm({session:'s1'});await alerts.warm({session:'s1'});
  assert.equal(calls,1,'a minute per viewer');
  const html=alertBanner('/console',alerts.of({session:'s1'},false));
  assert.match(html,/<div class="alert" role="alert"><a class="alert-i" href="\/console\/connectors\?c=nexus"><b>消耗连接器过期了<\/b>/);
  assert.doesNotMatch(html,/线路/,'a member is not told about lines');
  assert.match(alertBanner('/console',alerts.of({session:'s1'},true)),/线路 jubian 余额不足/);
  await alerts.warm({session:'s2'});
  assert.equal(alertBanner('/console',alerts.of({session:'s2'},false)),'','nothing while all is well');
  now+=61_000;await alerts.warm({session:'s1'});assert.equal(calls,3,'read again after a minute');
  const slow=createAlerts({connectors:{list:()=>new Promise(()=>{})},records:()=>db,now:()=>now,waitMs:20});
  const started=Date.now();await slow.warm({session:'s3'});
  assert.ok(Date.now()-started<1000,'a slow gateway does not hold the page');
 }finally{close();}
});

test("the owner's 剧变 access token line says what happens to charges in each state",()=>{
 const line=state=>alertBanner('/console',{connectors:[{id:'jubian-billing',name:'剧变访问令牌',state}],lines:[]});
 assert.match(line('expired'),/剧变访问令牌连接器过期了/);assert.match(line('expired'),/扣费改回读剧变调用日志/);
 assert.match(line('failed'),/剧变访问令牌连接器连不上/);assert.match(line('failed'),/网关会再用它读剧变/);assert.doesNotMatch(line('failed'),/调用日志/);
});
