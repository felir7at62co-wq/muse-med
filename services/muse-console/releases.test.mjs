import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {openExport} from './export.mjs';
import {openRecords} from './records.mjs';
import {createPrices} from './prices.mjs';
import {createConsole,STATE_SCHEMAS} from './server.mjs';
import {openState,formSecret} from './state.mjs';
import {createOrganizationStore} from './org.mjs';
import {setLeadDepartment} from './access.mjs';
import {createLiveBus,createWatcher} from './live.mjs';
import {appendRelease,normaliseEpisodes,episodesText,listReleases,releasesSchema} from './releases.mjs';
import {DatabaseSync} from 'node:sqlite';

const prices=createPrices({version:'t1',currency:'CNY',rows:[]});
const org={administrator:true,organization:{departments:[{id:'d1',name:'一组'}]},members:[
 {id:'u0',name:'主人',departmentPaths:[]},{id:'u1',name:'管理员甲',departmentPaths:[]},{id:'u2',name:'组长乙',departmentPaths:[[{id:'d1',name:'一组'}]]},
 {id:'u3',name:'丙',departmentPaths:[[{id:'d1',name:'一组'}]]},{id:'u4',name:'丁',departmentPaths:[]}]};
const tokens={own:'u0',adm:'u1',lead:'u2',c:'u3',d:'u4'};

async function serve(){
 const dir=mkdtempSync(join(tmpdir(),'muse-console-releases-'));
 openExport(join(dir,'export.sqlite')).close();
 const records=openRecords(join(dir,'export.sqlite')),state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 const store=createOrganizationStore({path:join(dir,'org.json')});store.update(org,Date.now());
 setLeadDepartment(state,{lead:'u2',department:'d1',assign:true,actor:'u0',now:Date.now()});
 const gateway={viewer:async cookie=>{const value=String(cookie??'').split('=').slice(1).join('=');const id=tokens[value];return id?{state:'signed-in',account:{id,name:id},gatewayAdmin:false,session:value}:{state:'anonymous'};}};
 const config={basePath:'/console',loginPath:'/account',services:[],publicOrigin:'https://muse.test',roles:{owner:'u0',admins:['u1']},quotaEnforced:false,cookieName:'__Host-muse',stopListFile:null,viewersFile:null};
 const server=createServer(createConsole({config,prices,gateway,records:()=>records,state,org:store,secret:formSecret(state),sources:{}}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const get=(token,path)=>fetch(origin+'/console/api/'+path,{headers:token?{'x-muse-account-token':token}:{}});
 const post=(token,body,{type='application/json'}={})=>fetch(origin+'/console/api/releases',{method:'POST',headers:{...token?{'x-muse-account-token':token}:{},'content-type':type},body:typeof body==='string'?body:JSON.stringify(body)});
 const page=(who,path)=>fetch(origin+path,{headers:{cookie:'__Host-muse='+who}});
 return {state,get,post,page,close:async()=>{await new Promise(resolve=>server.close(resolve));records.close();state.close();rmSync(dir,{recursive:true,force:true});}};
}

const grant=(id,extra={})=>({id,at:'2026-11-30T10:00:00+08:00',action:'grant',scope:'transcribe',project:'/team/剧/盛夏芬德拉',name:'盛夏芬德拉',episodes:[[1,12]],
 by:{kind:'bot',botId:'b1',name:'剧本管理'},session:'s-1',note:'先转前 12 集',...extra});

test('a row is appended with the server\'s account and time, read back as sent, and its at is the caller\'s own',async()=>{
 const app=await serve();
 try{
  const sent=grant('r-0001',{episodes:'1–3、7',from:'2026-11-30T09:00:00+08:00'});
  const made=await app.post('c',sent);
  assert.equal(made.status,201);
  const {row}=await made.json();
  assert.equal(row.at,'2026-11-30T10:00:00+08:00','the caller\'s at is stored untouched');
  assert.deepEqual(row.episodes,[[1,3],[7,7]],'episode text is stored as ranges');
  assert.equal(row.account,'u3');assert.ok(Number.isInteger(row.seq));
  assert.match(row.receivedAt,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/,'receivedAt is Beijing time in the Host\'s own style');
  assert.ok(Math.abs(Date.parse(row.receivedAt)-Date.now())<5000);
  assert.deepEqual(row.by,sent.by);assert.equal(row.note,sent.note);assert.equal(row.from,sent.from);
  const read=await (await app.get('c','releases')).json();
  assert.deepEqual(read.rows,[{...row,who:'丙 · 剧本管理'}],'a read names the sender as the page does: 人名 · Bot名');assert.equal(read.next,null);
 }finally{await app.close();}
});

test('the answer types the Host checks: id, action, scope, integer seq, string account and receivedAt, ranges or all, null next',async()=>{
 const app=await serve();
 try{
  await app.post('c',grant('r-t1'));await app.post('c',grant('r-t2',{episodes:'all'}));
  await app.post('c',{id:'x-t1',at:'2026-11-30T11:00:00+08:00',action:'revoke',revokes:'r-t1',scope:'transcribe',by:{kind:'person',name:'主理人'}});
  await app.post('c',{id:'u-t1',at:'2026-11-30T11:30:00+08:00',action:'unreleased',scope:'publish',workId:'hongguo:1',by:{kind:'bot',name:'转写1'}});
  const answer=await (await app.get('c','releases')).json();
  assert.equal(answer.next,null);assert.equal(answer.rows.length,4);
  for(const row of answer.rows){
   assert.equal(typeof row.id,'string');assert.ok(['grant','revoke','unreleased'].includes(row.action));assert.ok(['transcribe','publish'].includes(row.scope));
   assert.ok(Number.isInteger(row.seq));assert.equal(typeof row.account,'string');
   assert.match(row.receivedAt,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/);
   if(row.episodes!==undefined)assert.ok(row.episodes==='all'||Array.isArray(row.episodes)&&row.episodes.every(pair=>pair.length===2&&pair.every(Number.isInteger)));
  }
  assert.deepEqual(answer.rows.map(row=>row.episodes),[[[1,12]],'all',undefined,undefined]);
 }finally{await app.close();}
});

test('the same row again answers the stored one; other content under a used id is 409 id_taken',async()=>{
 const app=await serve();
 try{
  const first=await (await app.post('c',grant('r-0002'))).json();
  const again=await app.post('c',grant('r-0002',{episodes:'1-12'}));
  assert.equal(again.status,200,'the same episodes in another form are the same row');
  assert.deepEqual((await again.json()).row,first.row);
  const changed=await app.post('c',grant('r-0002',{note:'改了'}));
  assert.equal(changed.status,409);assert.deepEqual(await changed.json(),{error:'id_taken'});
  // An id is the caller's own: another account may use it.
  assert.equal((await app.post('d',grant('r-0002'))).status,201);
  assert.equal((await (await app.get('c','releases')).json()).rows.length,1);
 }finally{await app.close();}
});

test('the database itself refuses to change or remove a row',async()=>{
 const app=await serve();
 try{
  await app.post('c',grant('r-0003'));
  assert.throws(()=>app.state.exec("UPDATE releases SET body='{}' WHERE id='r-0003'"),/append-only/);
  assert.throws(()=>app.state.exec("UPDATE releases SET action='revoke'"),/append-only/);
  assert.throws(()=>app.state.exec('DELETE FROM releases'),/append-only/);
  const names=app.state.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='releases' ORDER BY name").all().map(row=>row.name);
  assert.deepEqual(names,['releases_no_delete','releases_no_update']);
  assert.equal(app.state.prepare('SELECT count(*) n FROM releases').get().n,1);
 }finally{await app.close();}
});

test('every field is checked, and a wrong one is named',async()=>{
 const app=await serve();
 try{
  const refused=async(body,field,error='invalid_field')=>{const answer=await app.post('c',body);assert.equal(answer.status,400,JSON.stringify(body));assert.deepEqual(await answer.json(),{error,field});};
  await refused({...grant('r-1'),extra:1},'extra','unknown_field');
  await refused(grant('r-1',{by:{kind:'bot',name:'x',seat:1}}),'by.seat','unknown_field');
  await refused(grant('r-1',{action:'delete'}),'action');
  await refused(grant('r-1',{scope:'all'}),'scope');
  await refused(grant('r-1',{at:'yesterday'}),'at');
  await refused(grant('r-1',{at:'2026-11-30T10:00:00'}),'at');
  await refused(grant('r-1',{from:'2026-13-40T10:00:00+08:00'}),'from');
  await refused(grant('r-1',{episodes:'1-x'}),'episodes');
  await refused(grant('r-1',{episodes:[[3,1]]}),'episodes');
  await refused(grant('r-1',{episodes:[[0,2]]}),'episodes');
  await refused(grant('r-1',{episodes:undefined}),'episodes');
  await refused(grant('r-1',{project:undefined}),'project');
  await refused(grant('r-1',{id:'有空格 的'}),'id');
  await refused(grant('r-1',{by:{kind:'robot',name:'x'}}),'by.kind');
  await refused(grant('r-1',{by:{kind:'bot',name:''}}),'by.name');
  await refused(grant('r-1',{note:'x'.repeat(4001)}),'note');
  await refused(grant('r-1',{name:'a\u0007b'}),'name');
  await refused({...grant('x-1',{action:'revoke'})},'revokes');
  await refused(grant('r-1',{revokes:'r-0'}),'revokes');
  await refused({id:'r-1',at:'2026-11-30T10:00:00Z',action:'grant',scope:'publish',by:{kind:'person',name:'主理人'}},'workId');
  await refused([],'body');
  const big=await app.post('c',grant('r-1',{note:'x'.repeat(17_000)}));
  assert.equal(big.status,413);
  assert.equal((await app.post('c','{not json')).status,400);
  assert.equal((await app.post('c',grant('r-1'),{type:'text/plain'})).status,400);
  assert.equal((await app.post(null,grant('r-1'))).status,401);
  // What the Host writes for an attempt whose files carry no episode number, and a withdrawal.
  assert.equal((await app.post('c',{id:'u-1',at:'2026-11-30T10:00:00+08:00',action:'unreleased',scope:'transcribe',project:'/p',name:'p',episodes:'',by:{kind:'bot',botId:'b',name:'转写1'},note:'没有放行'})).status,201);
  assert.equal((await app.post('c',{id:'x-1',at:'2026-11-30T11:00:00+08:00',action:'revoke',revokes:'r-9',scope:'transcribe',by:{kind:'person',name:'主理人',via:'剧本管理'}})).status,201);
  assert.equal((await (await app.get('c','releases')).json()).rows.length,2);
  assert.equal((await app.get('c','releases?limit=0')).status,400);
  assert.equal((await app.get('c','releases?episode=x')).status,400);
  assert.equal((await app.get('c','releases?action=burn')).status,400);
 }finally{await app.close();}
});

test('episodes are normalised once, and the episode filter matches ranges and all',async()=>{
 assert.deepEqual(normaliseEpisodes('7、1–3,2-4，9'),[[1,4],[7,7],[9,9]]);
 assert.equal(normaliseEpisodes('all'),'all');
 assert.equal(episodesText([[1,3],[7,7]]),'1–3、7');
 const app=await serve();
 try{
  await app.post('c',grant('r-a',{episodes:[[1,3],[7,7]]}));
  await app.post('c',grant('r-b',{episodes:'all'}));
  await app.post('c',grant('r-c',{episodes:[[10,12]],project:'/team/剧/另一部',name:'另一部'}));
  const ids=async query=>(await (await app.get('c','releases?'+query)).json()).rows.map(row=>row.id);
  assert.deepEqual(await ids('episode=2'),['r-a','r-b']);
  assert.deepEqual(await ids('episode=7'),['r-a','r-b']);
  assert.deepEqual(await ids('episode=11'),['r-b','r-c']);
  assert.deepEqual(await ids('episode=5'),['r-b']);
  assert.deepEqual(await ids('name=另一'),['r-c']);
  assert.deepEqual(await ids('project='+encodeURIComponent('/team/剧/盛夏芬德拉')),['r-a','r-b']);
  assert.deepEqual(await ids('project=/team'),[],'project is exact');
  assert.deepEqual(await ids('action=revoke'),[]);
 }finally{await app.close();}
});

test('an account reads its own rows; all=1 is for the owner and full administrators',async()=>{
 const app=await serve();
 try{
  await app.post('c',grant('r-c1'));await app.post('d',grant('r-d1'));await app.post('lead',grant('r-l1'));
  const ids=async (who,query='')=>(await (await app.get(who,'releases'+query)).json()).rows.map(row=>row.account+':'+row.id);
  assert.deepEqual(await ids('c'),['u3:r-c1']);
  assert.deepEqual(await ids('lead'),['u2:r-l1'],'a lead reads their own account too');
  assert.equal((await app.get('c','releases?all=1')).status,403);
  assert.equal((await app.get('lead','releases?all=1')).status,403);
  assert.deepEqual(await ids('own','?all=1'),['u3:r-c1','u4:r-d1','u2:r-l1']);
  assert.deepEqual(await ids('adm','?all=1'),['u3:r-c1','u4:r-d1','u2:r-l1']);
  assert.deepEqual(await ids('own'),[],'without all=1 the owner reads their own account');
 }finally{await app.close();}
});

test('since and limit page through the rows oldest first until next is null',async()=>{
 const app=await serve();
 try{
  for(let index=0;index<5;index+=1)await app.post('c',grant('r-p'+index));
  const seen=[];let since=0,pages=0;
  for(;;){
   const answer=await (await app.get('c','releases?limit=2&since='+since)).json();
   seen.push(...answer.rows.map(row=>row.id));pages+=1;
   if(answer.next===null)break;
   assert.equal(answer.next,answer.rows.at(-1).seq);since=answer.next;
  }
  assert.deepEqual(seen,['r-p0','r-p1','r-p2','r-p3','r-p4']);assert.equal(pages,3);
  const last=(await (await app.get('c','releases')).json()).rows.at(-1).seq;
  const tail=await (await app.get('c','releases?since='+last)).json();
  assert.deepEqual(tail,{...tail,rows:[],next:null},'nothing after the last row');
 }finally{await app.close();}
});

test('放行记录: a member sees their own rows, a manager every account, a withdrawn grant points at its withdrawal',async()=>{
 const app=await serve();
 try{
  const granted=(await (await app.post('c',grant('r-m1',{episodes:[[1,3]]}))).json()).row;
  await app.post('c',grant('r-m2',{episodes:[[4,6]],project:'/team/剧/<夜>',name:'<夜>'}));
  const revoked=(await (await app.post('c',{id:'x-m1',at:'2026-11-30T12:00:00+08:00',action:'revoke',revokes:'r-m1',scope:'transcribe',project:granted.project,name:granted.name,by:{kind:'person',name:'主理人'}})).json()).row;
  await app.post('d',{id:'u-d1',at:'2026-11-30T12:30:00+08:00',action:'unreleased',scope:'publish',workId:'hongguo:765',by:{kind:'bot',name:'转写2'},note:'作品 hongguo:765 没有上架放行'});
  const member=await (await app.page('c','/console/releases')).text();
  assert.match(member,/<h1>放行记录<\/h1>/);
  assert.match(member,/href="\/console\/releases" aria-current="page"/);
  assert.doesNotMatch(member,/<span>账号<\/span>/,'no account column for one\'s own rows');
  assert.doesNotMatch(member,/转写2/,'another account\'s row is not shown');
  assert.match(member,/&lt;夜&gt;/,'text is escaped');
  assert.match(member,new RegExp(`id="r${granted.seq}"[^]*?已撤回[^]*?href="/console/releases\\?before=${revoked.seq+1}#r${revoked.seq}">x-m1<`),'the withdrawn grant links to its withdrawal');
  assert.match(member,new RegExp(`id="r${revoked.seq}"[^]*?href="/console/releases\\?before=${granted.seq+1}#r${granted.seq}">r-m1<`),'the withdrawal links back');
  assert.match(member,/data-live-part="rows" data-live="releases" data-live-mode="merge"/);
  assert.doesNotMatch(member,/name="person"/,'no people filter for a member');
  const lead=await (await app.page('lead','/console/releases')).text();
  assert.doesNotMatch(lead,/r-m1/,'a lead sees their own account\'s rows only');
  const owner=await (await app.page('own','/console/releases')).text();
  assert.match(owner,/<span>账号<\/span>/);assert.match(owner,/转写2/);assert.match(owner,/r-m2|&lt;夜&gt;/);assert.match(owner,/上架/);
  assert.match(owner,/<select name="person"/,'managers filter people with the shared bar');
  const byPerson=await (await app.page('own','/console/releases?person=u4')).text();
  assert.match(byPerson,/转写2/);assert.doesNotMatch(byPerson,/&lt;夜&gt;/);
  const byEpisode=await (await app.page('own','/console/releases?ep=5')).text();
  assert.match(byEpisode,/&lt;夜&gt;/);assert.doesNotMatch(byEpisode,new RegExp(`id="r${granted.seq}"`));
  const byAction=await (await app.page('own','/console/releases?action=unreleased')).text();
  assert.equal((byAction.match(/class="row rl"/g)??[]).length,1);
  const byDrama=await (await app.page('c','/console/releases?q=夜')).text();
  assert.equal((byDrama.match(/class="row rl own"/g)??[]).length,1);
  // The live region answers on its own with the same rows.
  const part=await (await app.page('c','/console/releases?part=rows')).text();
  assert.match(part,/^<div class="lvc" data-live-part="rows"/);assert.match(part,/x-m1/);
 }finally{await app.close();}
});

test('the releases topic fires once per batch of appended rows, for the accounts that sent them',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'muse-console-releases-live-'));
 try{
  const state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
  const timers=[];
  const bus=createLiveBus({setTimer:(fn,ms)=>{timers.push(fn);return timers.length;},clearTimer:()=>{}});
  const heard={boss:[],c:[],d:[]};
  bus.subscribe({account:'u0',manager:true,sees:()=>true,topics:new Set(['releases']),send:event=>heard.boss.push(event)});
  bus.subscribe({account:'u3',manager:false,sees:id=>id==='u3',topics:new Set(['releases']),send:event=>heard.c.push(event)});
  bus.subscribe({account:'u4',manager:false,sees:id=>id==='u4',topics:new Set(['releases']),send:event=>heard.d.push(event)});
  const org={current:()=>null};
  const watcher=createWatcher({records:()=>{throw Error('no export');},state,org,bus});
  appendRelease(state,{account:'u3',body:grant('r-old'),now:1});
  watcher.check();
  assert.equal(timers.length,0,'the first check only learns where things stand');
  for(const id of ['r-1','r-2','r-3'])appendRelease(state,{account:'u3',body:grant(id),now:2});
  appendRelease(state,{account:'u0',body:grant('r-4'),now:2});
  watcher.check();watcher.check();
  assert.equal(timers.length,1,'one send for the whole batch');
  timers.shift()();
  assert.equal(heard.boss.length,1);assert.deepEqual(heard.boss[0].ids.sort(),['u0','u3']);
  assert.equal(heard.c.length,1);assert.deepEqual(heard.c[0].ids,['u3']);
  assert.equal(heard.d.length,0,'an account none of whose rows moved hears nothing');
  bus.close();state.close();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('releases page by number: rows to skip and how many match',()=>{
 const db=new DatabaseSync(':memory:');releasesSchema(db);
 for(let n=1;n<=7;n++)appendRelease(db,{account:'u3',body:grant('r-'+n),now:n});
 const counted=listReleases(db,{accounts:['u3'],limit:3,newest:true,count:true});
 assert.equal(counted.total,7);assert.deepEqual(counted.rows.map(row=>row.id),['r-7','r-6','r-5']);
 assert.deepEqual(listReleases(db,{accounts:['u3'],limit:3,offset:6,newest:true}).rows.map(row=>row.id),['r-1']);
 assert.equal('total' in listReleases(db,{accounts:['u3'],newest:true}),false,'the API answer keeps its shape');
 assert.equal(listReleases(db,{accounts:[],count:true}).total,0);
 db.close();
});
