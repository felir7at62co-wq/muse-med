/**
 * Muse's abilities on the console: the inbox slice, its cards, one-time plans, and the guard that a new console route
 * must decide what Muse does with it.
 *
 * The guard reads the routes out of server.mjs and api.mjs as text and compares them with the table in
 * muse-abilities.mjs. A route with no entry, and an entry for a route that no longer exists, both fail, so adding a page
 * without saying what Muse does with it cannot reach main quietly.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {createPrices} from './prices.mjs';
import {openExport} from './export.mjs';
import {openRecords} from './records.mjs';
import {exportGenerations} from './generations.mjs';
import {handIn,lineageReader} from './scripts.mjs';
import {systemGuess,tagsOf,tagLog,choicesOf,markOf,setTags} from './script-origins.mjs';
import {answers} from './answers.mjs';
import {candidatesOf,saveCandidates} from './candidates.mjs';
import {addExam,addGrader} from './exams.mjs';
import {createConsole,STATE_SCHEMAS,contextOf} from './server.mjs';
import {openState,formSecret,changes} from './state.mjs';
import {claimDrama} from './actions.mjs';
import {createTask} from './tasks.mjs';
import {createOrganizationStore} from './org.mjs';
import {setLeadDepartment} from './access.mjs';
import {abilitiesFor,shown,failureOf,STATUS,ROUTES,ROUTE_PATTERNS,PLANNED_ABILITIES} from './muse-abilities.mjs';
import {SourceError} from './sources.mjs';
import {createPlans,createMuseFeedback,answerMuse} from './muse-api.mjs';
import {CHARACTER_PREFIXES,characterImageUrl} from './characters.mjs';

const prices=createPrices({version:'t1',currency:'CNY',rows:[]});
const PUBLIC='https://muse.test';
const org={administrator:true,organization:{departments:[]},members:[
 {id:'u0',name:'主人',departmentPaths:[]},{id:'u1',name:'管理员',departmentPaths:[]},{id:'u2',name:'组长',departmentPaths:[]},
 {id:'u3',name:'员工',departmentPaths:[]}]};
const tokens={'tok-own':'u0','tok-adm':'u1','tok-lead':'u2','tok-c':'u3'};

// One inbox entry as the gateway answers it.
const entry=overrides=>({id:'a'.repeat(32),ownerId:'u3',username:'员工',title:'导出太慢',body:'导出要等很久',category:'bug',
 status:'new',reply:'',revision:3,createdAt:'2026-11-28T01:00:00.000Z',updatedAt:'2026-11-28T01:00:00.000Z',
 attachments:[{name:'a.png',type:'image/png',size:10}],history:[{at:'2026-11-28T01:00:00.000Z',by:'员工',status:'new',reply:''}],...overrides});

// A gateway stub that records what Muse sent it.
function inboxStub({scoped=false}={}){
 const calls=[];
 let record=entry();
 const server=createServer(async(req,res)=>{
  const chunks=[];
  for await(const chunk of req)chunks.push(chunk);
  const url=new URL(req.url,'http://gateway.invalid');
  calls.push({method:req.method,path:url.pathname,query:url.search,headers:req.headers,body:chunks.length?JSON.parse(Buffer.concat(chunks)):null});
  const send=value=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(value));};
  const actor=tokens[req.headers.cookie?.split('=')[1]];
  const visible=!scoped||actor==='u0'||actor==='u1'||actor===record.ownerId;
  if(req.method==='GET'&&url.pathname==='/api/muse.feedback')return send(visible?{total:1,items:[record]}:{total:0,items:[]});
  if(req.method==='GET'&&url.pathname.startsWith('/api/muse.feedback/')){
   if(visible&&url.pathname==='/api/muse.feedback/'+record.id)return send(record);
   res.writeHead(404,{'content-type':'application/json'});res.end('{}');return;
  }
  if(req.method==='PATCH'){
   const body=JSON.parse(Buffer.concat(chunks));
   if(body.revision!==record.revision){res.writeHead(409,{'content-type':'application/json'});res.end(JSON.stringify({error:'意见已变化'}));return;}
   record={...record,...body,revision:record.revision+1,history:[...record.history,{at:'2026-11-28T02:00:00.000Z',by:'管理员',status:body.status,reply:body.reply,...req.headers['x-muse-via']==='muse'?{via:'muse'}:{}}]};
   return send(record);
  }
  if(req.method==='POST'&&url.pathname.endsWith('/archive')){
   const body=JSON.parse(Buffer.concat(chunks));
   if(body.revision!==record.revision){res.writeHead(409,{'content-type':'application/json'});res.end(JSON.stringify({error:'意见已变化'}));return;}
   record={...record,revision:record.revision+1,...body.archived?{archivedAt:'2026-11-28T03:00:00.000Z'}:{},history:[...record.history,{at:'2026-11-28T03:00:00.000Z',by:'管理员',status:record.status,reply:record.reply,action:body.archived?'archive':'restore'}]};
   return send(record);
  }
  res.writeHead(404,{'content-type':'application/json'});res.end('{}');
 });
 return {server,calls,reset(){record=entry();},
  /** Put the entry in the state a test starts from. @param {object} next The entry. @returns {void} */
  set(next){record=next;},
  get record(){return record;}};
}

async function serve(stub){
 const dir=mkdtempSync(join(tmpdir(),'muse-abilities-'));
 const state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 const store=createOrganizationStore({path:join(dir,'org.json')});
 store.update(org,Date.now());
 setLeadDepartment(state,{lead:'u2',department:'d1',assign:true,actor:'u0',now:Date.now()});
 const gateway={viewer:async cookie=>{const value=cookie.split('=').slice(1).join('=');const id=tokens[value];
  return id?{state:'signed-in',account:{id,name:id},gatewayAdmin:false,session:value}:{state:'anonymous'};}};
 const config={basePath:'/console',loginPath:'/account',signIn:'feishu',services:[],publicOrigin:PUBLIC,roles:{owner:'u0',admins:['u1']},
  cookieName:'__Host-muse',stopListFile:null,viewersFile:null,scriptsDepartments:null,
  gatewayOrigin:'http://127.0.0.1:'+stub.server.address().port};
 const server=createServer(createConsole({config,prices,gateway,records:()=>{throw Error('no records');},state,org:store,
  secret:formSecret(state),sources:{museFeedback:createMuseFeedback({origin:config.gatewayOrigin,cookieName:'__Host-muse'})}}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const call=async(token,path,{method='GET',body,headers={}}={})=>{
  const response=await fetch(origin+'/console/api/'+path,{method,headers:{...token?{'x-muse-account-token':token}:{},...body?{'content-type':'application/json'}:{},...headers},body:body?JSON.stringify(body):undefined});
  return {status:response.status,value:await response.json()};
 };
 return {call,config,state,org:store,close:async()=>{
  await new Promise(resolve=>{server.closeAllConnections();server.close(resolve);});
  state.close();rmSync(dir,{recursive:true,force:true});
 }};
}

const gatewayOf=stub=>new Promise(resolve=>stub.server.listen(0,'127.0.0.1',resolve));

test('abilities answer for the viewer, and what only an administrator sees stays hidden',async()=>{
 const stub=inboxStub();await gatewayOf(stub);
 const app=await serve(stub);
 try{
  const own=await app.call('tok-own','muse/abilities');
  assert.equal(own.status,200);
  const names=own.value.abilities.map(item=>item.name);
  assert.ok(names.includes('feedback.list')&&names.includes('feedback.handle'));
  const handle=own.value.abilities.find(item=>item.name==='feedback.handle');
  assert.equal(handle.confirm,'none','handling an entry is a daily edit: no card');
  const member=(await app.call('tok-c','muse/abilities')).value.abilities.map(item=>item.name);
  assert.ok(!member.includes('feedback.handle')&&!member.includes('feedback.archive'));
  assert.ok(member.includes('feedback.list'));
  const handed=(await app.call('tok-c','muse/abilities')).value.abilities.find(item=>item.name==='feedback.submit');
  assert.equal(handed.available,false);
  assert.equal(handed.reason.includes('muse_feedback_'),true);
  const lead=(await app.call('tok-lead','muse/abilities')).value.abilities.map(item=>item.name);
  assert.ok(!lead.includes('feedback.handle'));
 } finally{await app.close();stub.server.close();}
});

test('an old knowledge suggestion plan cannot be committed even with no release selection',async()=>{
 const plans=createPlans(),ctx={plans,config:{},scope:{role:'owner'},me:{id:'u0'}};
 const token=plans.put(ctx.me.id,{do:'knowledge.suggest',page:'rule-quality',expected:1,body:'历史待处理建议',references:[]});
 const answer=await answerMuse(ctx,'muse/commit',{token});
 assert.equal(answer.status,404);assert.equal(answer.value.error,'not_found');assert.equal(plans.held(ctx.me.id),0);
});

test('the Muse interface refuses a browser origin, a missing token and unknown routes',async()=>{
 const stub=inboxStub();await gatewayOf(stub);
 const app=await serve(stub);
 try{
  assert.equal((await app.call(null,'muse/abilities')).status,401);
  assert.equal((await app.call('tok-own','muse/abilities',{headers:{origin:'https://evil.test'}})).status,403);
  assert.equal((await app.call('tok-own','muse/nope')).status,404);
  assert.equal((await app.call('tok-own','muse/prepare',{method:'POST',body:{ability:'feedback.list'}})).status,400);
 } finally{await app.close();stub.server.close();}
});

test('a change is prepared against the version read, confirmed once, and marked 经 Muse',async()=>{
 const stub=inboxStub();await gatewayOf(stub);
 const app=await serve(stub);
 try{
  const prepared=await app.call('tok-own','muse/prepare',{method:'POST',body:{ability:'feedback.handle',
   id:entry().id,status:'resolved',reply:'修好了，提交 1234abc。'}});
  assert.equal(prepared.status,200);
  assert.equal(prepared.value.state,'prepared');
  assert.match(prepared.value.card,/导出太慢/);
  assert.match(prepared.value.card,/new → resolved/);
  // Nothing was written yet.
  assert.equal(stub.calls.filter(call=>call.method!=='GET').length,0);
  const done=await app.call('tok-own','muse/commit',{method:'POST',body:{token:prepared.value.token}});
  assert.equal(done.status,200);
  assert.equal(done.value.result.item.status,'resolved');
  assert.equal(done.value.result.item.history.at(-1).via,'muse');
  const write=stub.calls.find(call=>call.method==='PATCH');
  assert.equal(write.headers['x-muse-via'],'muse');
  assert.equal(write.headers.origin,PUBLIC);
  assert.equal(write.body.revision,3);
  // A token works once.
  assert.equal((await app.call('tok-own','muse/commit',{method:'POST',body:{token:prepared.value.token}})).status,400);
 } finally{await app.close();stub.server.close();}
});

test('a feedback approval shows the entire multiline reply unchanged at the 2,000 character limit',async()=>{
 const fixture=await readFixture();
 try{
  const item=entry({title:'题'.repeat(120)}),writes=[];
  const feedback={
   get:async()=>item,
   update:async(session,id,change)=>{
    writes.push(change);
    return {...item,...change,revision:item.revision+1};
   },
  };
  const owner={...fixture.contextOfViewer('u0'),plans:createPlans(),feedback};
  const reply='第一行\r\n第二行 <b>“原文”</b> & "引号"\n'.padEnd(1996,'字')+'\n末行 ';
  const prepare=reply=>answerMuse(owner,'muse/prepare',{ability:'feedback.handle',id:item.id,reply});
  assert.equal(reply.length,2000);
  assert.equal((await prepare(reply+'字')).status,400);
  const made=await prepare(reply);
  assert.equal(made.status,200);
  const {card,token}=JSON.parse(JSON.stringify(made.value));
  assert.ok(card.length<=4000);
  assert.ok(card.endsWith('回复：'+reply));
  assert.equal(writes.length,0);
  const done=await answerMuse(owner,'muse/commit',{token});
  assert.equal(done.status,200);
  assert.deepEqual(writes,[{status:item.status,reply,revision:item.revision}]);
 }finally{fixture.close();}
});

test('a feedback status change never clears or resends an existing reply and archive alone remains available',async()=>{
 const fixture=await readFixture();
 try{
  let item=entry({status:'resolved',reply:'已回复的原文'});
  const writes=[];
  const feedback={
   get:async()=>item,
   update:async(session,id,change)=>{
    writes.push({action:'update',...change});
    return {...item,...change,revision:item.revision+1};
   },
   archive:async(session,id,change)=>{
    writes.push({action:'archive',...change});
    return {...item,archivedAt:'2026-12-01T00:00:00.000Z',revision:item.revision+1};
   },
  };
  const owner={...fixture.contextOfViewer('u0'),plans:createPlans(),feedback};
  const prepare=args=>answerMuse(owner,'muse/prepare',{ability:'feedback.handle',id:item.id,...args});
  const change=async args=>{
   const plan=await prepare(args);
   assert.equal(plan.status,200);
   const done=await answerMuse(owner,'muse/commit',{token:plan.value.token});
   assert.equal(done.status,200);
   return done.value.result.item;
  };
  for(const args of [{status:'closed'},{status:'planned',reply:''},{status:'closed',archive:true},{reply:' \n\t'}]){
   assert.deepEqual(await prepare(args),{status:409,value:{error:'feedback_reply_required'}});
  }
  assert.equal(owner.plans.held(owner.me.id),0);
  assert.deepEqual(writes,[]);
  assert.equal((await change({archive:true})).reply,item.reply);
  assert.deepEqual(writes.pop(),{action:'archive',archived:true,revision:item.revision});
  await change({status:'closed',reply:'明确的新答复'});
  assert.deepEqual(writes.pop(),{action:'update',status:'closed',reply:'明确的新答复',revision:item.revision});
  item=entry({reply:''});
  await change({status:'planned'});
  assert.deepEqual(writes,[{action:'update',status:'planned',reply:'',revision:item.revision}]);
 }finally{fixture.close();}
});

test('a change made by someone else in between is refused, not overwritten',async()=>{
 const stub=inboxStub();await gatewayOf(stub);
 const app=await serve(stub);
 try{
  const prepared=await app.call('tok-own','muse/prepare',{method:'POST',body:{ability:'feedback.handle',
   id:entry().id,status:'planned',reply:'先记着'}});
  assert.equal(prepared.status,200);
  // Someone else answers the entry meanwhile.
  stub.server.emit('note',0);
  const other=await fetch('http://127.0.0.1:'+stub.server.address().port+'/api/muse.feedback/'+entry().id,{method:'PATCH',
   headers:{'content-type':'application/json'},body:JSON.stringify({status:'reviewing',reply:'另一个人改的',revision:3})});
  assert.equal(other.status,200);
  const done=await app.call('tok-own','muse/commit',{method:'POST',body:{token:prepared.value.token}});
  assert.equal(done.status,409);
  assert.equal(done.value.error,'conflict');
 } finally{await app.close();stub.server.close();}
});

test('a member may look but not change, and an administrator is still required by the gateway',async()=>{
 const stub=inboxStub();await gatewayOf(stub);
 const app=await serve(stub);
 try{
  const list=await app.call('tok-c','muse/prepare',{method:'POST',body:{ability:'feedback.handle',id:entry().id,status:'resolved',reply:'x'}});
  assert.equal(list.status,404);
  assert.equal(stub.calls.filter(call=>call.method!=='GET').length,0);
 } finally{await app.close();stub.server.close();}
});

test('a change read at an older version is refused instead of overwriting what is there now',async()=>{
 const stub=inboxStub();await gatewayOf(stub);
 const app=await serve(stub);
 try{
  // The entry is at revision 4; the caller decided on revision 3 and asks in that light.
  stub.set({...entry(),revision:4});
  const writes=()=>stub.calls.filter(call=>call.method!=='GET').length;
  const stale=await app.call('tok-own','muse/prepare',{method:'POST',body:{ability:'feedback.handle',
   id:entry().id,revision:3,status:'resolved',reply:'照旧结论'}});
  assert.equal(stale.status,409);
  assert.equal(stale.value.error,'conflict');
  assert.equal(writes(),0);
  // The same change read at the current version is planned, and the gate itself is still the gateway's revision check.
  const fresh=await app.call('tok-own','muse/prepare',{method:'POST',body:{ability:'feedback.handle',
   id:entry().id,revision:4,status:'resolved',reply:'照旧结论'}});
  assert.equal(fresh.status,200);
  assert.equal(fresh.value.state,'prepared');
  // Archive and restore read the version the same way.
  const archive=await app.call('tok-own','muse/prepare',{method:'POST',body:{ability:'feedback.archive',
   id:entry().id,revision:3,archived:true}});
  assert.equal(archive.status,409);
  const done=await app.call('tok-own','muse/prepare',{method:'POST',body:{ability:'feedback.archive',
   id:entry().id,revision:4,archived:true}});
  assert.equal(done.status,200);
  assert.match(done.value.card,/归档意见：导出太慢/);
 } finally{await app.close();stub.server.close();}
});

test('archiving after a handle is one card and two marked writes',async()=>{
 const stub=inboxStub();await gatewayOf(stub);
 const app=await serve(stub);
 try{
  const prepared=await app.call('tok-own','muse/prepare',{method:'POST',body:{ability:'feedback.handle',
   id:entry().id,status:'closed',reply:'不处理：是重复的。',archive:true}});
  assert.match(prepared.value.card,/顺手归档/);
  const done=await app.call('tok-own','muse/commit',{method:'POST',body:{token:prepared.value.token}});
  assert.equal(done.status,200);
  assert.equal(done.value.result.item.archivedAt!==undefined,true);
  const writes=stub.calls.filter(call=>call.method!=='GET');
  assert.equal(writes.length,2);
  assert.equal(writes.every(call=>call.headers['x-muse-via']==='muse'),true);
 } finally{await app.close();stub.server.close();}
});

test('the inbox client refuses a malformed id and an unknown status before calling the gateway',async()=>{
 const stub=inboxStub();await gatewayOf(stub);
 const client=createMuseFeedback({origin:'http://127.0.0.1:'+stub.server.address().port,cookieName:'__Host-muse'});
 await assert.rejects(()=>client.get('session','not-an-id'),error=>error.code==='invalid');
 await assert.rejects(()=>client.list('session',{status:'waiting'}),error=>error.code==='invalid');
 await assert.rejects(()=>client.update('session','a'.repeat(32),{status:'resolved',reply:'x'.repeat(2001),revision:1},{origin:PUBLIC}),error=>error.code==='invalid');
 assert.equal(stub.calls.length,0);
 stub.server.close();
});

test('plans are for one account, expire, and cap what one account holds',async()=>{
 let at=1_000_000;
 const plans=createPlans({now:()=>at});
 const token=plans.put('u1',{do:'feedback.handle'});
 assert.throws(()=>plans.take('u0',token),error=>error.code==='forbidden');
 assert.deepEqual(plans.take('u1',token),{do:'feedback.handle'});
 assert.throws(()=>plans.take('u1',token),error=>error.code==='invalid');
 const old=plans.put('u0',{do:'feedback.handle'});
 at+=600_001;
 assert.throws(()=>plans.take('u0',old),error=>error.code==='invalid');
 for(let index=0;index<40;index+=1)plans.put('u0',{});
 assert.throws(()=>plans.put('u0',{}),error=>error.code==='rate_limited');
 assert.equal(plans.held('u0')>0,true);
});

test('every console route has an entry: an ability, or a stated reason Muse cannot have it',async()=>{
 const routes=consoleRoutes();
 const declared=new Set(Object.keys(ROUTES));
 const missing=routes.filter(route=>!declared.has(route));
 assert.deepEqual(missing,[],`管理台多了这些路由，在 muse-abilities.mjs 的 ROUTES 里补一行（能力或不给的理由）：${missing.join(', ')}`);
 const stale=[...declared].filter(route=>!routes.includes(route));
 assert.deepEqual(stale,[],`ROUTES 里有对不上任何路由的条目：${stale.join(', ')}`);
 const blank=Object.entries(ROUTES).filter(([,entry])=>!entry.ability&&!entry.abilities?.length&&!entry.never).map(([route])=>route);
 assert.deepEqual(blank,[],`这些路由什么都没写：${blank.join(', ')}`);
});

test('every pattern route has an entry too, copied from server.mjs as written',async()=>{
 const written=[...readFileSync(new URL('./server.mjs',import.meta.url),'utf8').matchAll(/\/(\^[^\n]*?\$)\/\.exec\(path\)/gu)].map(match=>match[1]);
 const declared=ROUTE_PATTERNS.map(entry=>entry.pattern.source);
 const missing=written.filter(source=>!declared.includes(source));
 assert.deepEqual(missing,[],`管理台多了这些按模式匹配的路由，在 muse-abilities.mjs 的 ROUTE_PATTERNS 里照抄一行：${missing.join(', ')}`);
 const stale=declared.filter(source=>!written.includes(source));
 assert.deepEqual(stale,[],`ROUTE_PATTERNS 里有 server.mjs 已经没有的模式：${stale.join(', ')}`);
 assert.ok(written.length>=6,'the scan found the pattern routes');
});

test('a route that names an ability names one the table has, or one still planned',async()=>{
 const known=new Set([...allAbilities().keys(),...PLANNED_ABILITIES]);
 const unknown=[];
 for(const entry of ROUTE_PATTERNS){
  for(const name of entry.abilities??[entry.ability])if(!known.has(name))unknown.push(`${entry.pattern.source} → ${name}`);
 }
 for(const [route,entry] of Object.entries(ROUTES)){
  if(entry.never!==undefined)continue;
  for(const name of entry.abilities??[entry.ability]){
   if(!known.has(name))unknown.push(`${route} → ${name}`);
  }
 }
 assert.deepEqual(unknown,[],`这些路由写了 Muse 没有、也没列进 PLANNED_ABILITIES 的能力名：${unknown.join(', ')}`);
});

test('a planned ability that is built is dropped from the planned list',async()=>{
 const offered=new Set(allAbilities().keys());
 const built=PLANNED_ABILITIES.filter(name=>offered.has(name));
 assert.deepEqual(built,[],`这些能力已经做出来了，从 PLANNED_ABILITIES 里删掉：${built.join(', ')}`);
});

// One export database holding 15 image jobs of u3 at 100 fen each, with the state and organization stores the console
// reads, so a read ability is measured against the page's own numbers.
async function readFixture(){
 const dir=mkdtempSync(join(tmpdir(),'muse-abilities-read-'));
 const exportPath=join(dir,'export.sqlite'),target=openExport(exportPath),source=new DatabaseSync(join(dir,'gateway.sqlite'));
 source.exec(`CREATE TABLE generations(id TEXT PRIMARY KEY,account_id TEXT,kind TEXT,provider TEXT,model TEXT,status TEXT,
  project TEXT,prompt_preview TEXT,prompt_head TEXT,units_json TEXT,cost_fen INTEGER,cost_state TEXT,carded INTEGER,
  outputs_json TEXT,error_kind TEXT,error_text TEXT,attempts_json TEXT,started_at INTEGER,finished_at INTEGER,updated_at INTEGER,purpose TEXT)`);
 source.exec('CREATE INDEX generations_status ON generations(status)');
 const at=Date.now(),add=source.prepare('INSERT INTO generations(id,account_id,kind,provider,model,status,project,prompt_preview,'
  +'prompt_head,units_json,cost_fen,cost_state,carded,outputs_json,error_kind,error_text,started_at,finished_at,updated_at,purpose)'
  +' VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
 // One of them is an asset picture, so the asset page of a project has one to show.
 // An asset picture carries an output, so the asset tab has a picture in it, not only a count.
 const assetOutputs=JSON.stringify([{ref:'go_0123456789abcdef01234567_1',kind:'image',key:'store/asset-1',mime:'image/png',bytes:10}]);
 for(let index=0;index<15;index++)add.run('g'+index,'u3','image','jubian','m','done','proj-a','提示','提示',null,100,'estimated',null,index===0?assetOutputs:'[]',null,null,
  at-index*1000,at-index*1000+500,at-index*1000+500,index===0?'asset':null);
 exportGenerations(source,target,{retentionMs:120*86_400_000,now:at});source.close();
 // Model requests come from their own export; fifteen for u3, so a records read has rows to page.
 const request=target.prepare('INSERT INTO requests(id,account_id,provider,model,entry,started_at,finished_at,outcome,usage_state,'
  +'http_status,input_tokens,output_tokens,total_tokens,cache_read_tokens,cache_write_tokens,reasoning_tokens)'
  +' VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
 for(let index=0;index<15;index++)request.run('r'+index,'u3','deepseek','chat','main',at-index*1000,at-index*1000+500,'completed','ok',200,100,50,150,0,0,0);
 target.close();
 const records=openRecords(exportPath),state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 const store=createOrganizationStore({path:join(dir,'org.json')});
 store.update({administrator:true,organization:{departments:[{id:'d1',name:'一组'}]},members:[
  {id:'u0',name:'主人',departmentPaths:[]},{id:'u2',name:'组长',departmentPaths:[[{id:'d1',name:'一组'}]]},
  {id:'u3',name:'丙',departmentPaths:[[{id:'d1',name:'一组'}]]},{id:'u4',name:'丁',departmentPaths:[]}]},at);
 setLeadDepartment(state,{lead:'u2',department:'d1',assign:true,actor:'u0',now:at});
 const config={basePath:'/console',loginPath:'/account',signIn:'feishu',services:[],publicOrigin:PUBLIC,roles:{owner:'u0',admins:[]},
  cookieName:'__Host-muse',stopListFile:null,viewersFile:null,scriptsDepartments:null};
 // The context the console builds for one viewer, as answerMuse hands it to an ability.
 const contextOfViewer=id=>contextOf({state:'signed-in',account:{id,name:id},gatewayAdmin:false,session:'s1'},
  {config,prices,gateway:null,records:()=>records,state,org:store,secret:null,sources:{},now:Date.now});
 return {contextOfViewer,state(){return state;},close(){records.close();state.close();rmSync(dir,{recursive:true,force:true});}};
}

test('what a member and an owner may read is decided once, by the console',async()=>{
 const stub=inboxStub();await gatewayOf(stub);
 const app=await serve(stub);
 try{
  const named=async token=>(await app.call(token,'muse/abilities')).value;
  const member=(await named('tok-c')).abilities.map(item=>item.name);
  assert.ok(member.includes('usage.person')&&member.includes('records.list')&&member.includes('tasks.list'));
  assert.ok(!member.includes('usage.overview')&&!member.includes('quota.view'));
  assert.ok(!member.includes('people.list')&&!member.includes('server.status'));
  const owner=(await named('tok-own')).abilities.map(item=>item.name);
  assert.ok(owner.includes('people.list')&&owner.includes('server.status'));
  assert.equal((await named('tok-own')).moneyUnit,'fen');
 } finally{await app.close();stub.server.close();}
});

test('a read answers with the page\'s own numbers, and a person is found by name',async()=>{
 const fixture=await readFixture();
 try{
  const ctx=fixture.contextOfViewer('u2'),list=abilitiesFor({manage:false,readsScripts:false,role:'lead',sources:{}});
  assert.equal(ctx.scope.role,'lead');
  assert.ok(list.has('usage.overview')&&list.has('quota.view')&&!list.has('people.list'));
  const person=await list.get('usage.person').run(ctx,{person:'丙'});
  assert.equal(person.person.id,'u3');
  assert.equal(person.totals.imageFen,1500);
  const records=await list.get('records.list').run(ctx,{person:'丙',range:'30d'});
  assert.equal(records.rows.length,15);
  assert.ok(records.rows.every(row=>row.account==='u3'&&row.name==='丙'));
  await assert.rejects(()=>list.get('usage.person').run(ctx,{person:'没有这个人'}),error=>error.code==='not_found');
 } finally{fixture.close();}
});

test('a read of someone this viewer may not see is forbidden, not unexplained',async()=>{
 const fixture=await readFixture();
 try{
  const ctx=fixture.contextOfViewer('u3'),list=abilitiesFor({manage:false,readsScripts:false,role:'member',sources:{}});
  const failure=await list.get('usage.person').run(ctx,{person:'组长'}).then(()=>null,error=>error);
  assert.notEqual(failure,null);
  assert.equal(failureOf(failure).error,'forbidden');
 } finally{fixture.close();}
});

// One script in the library, handed in by u3 as a transcription: a 转写 brings a drama into the library without holding it
// (scripts.mjs), so a claim ability has something unclaimed to work on.
function seedScript(state,{title='导出太慢',episodes=3}={}){
 const stored=handIn(state,{body:{title,kind:'transcribe',episodes:Array.from({length:episodes},(_,index)=>({order:index+1,title:`第${index+1}集`,content:`第${index+1}集的正文`}))},
  account:'u3',accountName:'丙',group:'一组',canEditAny:true,now:Date.now(),members:new Set(['u3'])});
 const row=state.prepare('SELECT id,current_version FROM scripts WHERE title=? ORDER BY id DESC').get(title);
 return {id:Number(stored.id??row.id),version:Number(row.current_version)};
}

test('scripts.list says what its total counts, and scripts.count gives the numbers behind it',async()=>{
 const fixture=await readFixture();
 try{
  seedScript(fixture.state(),{title:'数总数',episodes:2});
  const reader=fixture.contextOfViewer('u3'),abilities=abilitiesFor({manage:false,readsScripts:true,role:'member',sources:{}});
  const listed=await abilities.get('scripts.list').run(reader,{limit:1});
  assert.equal(typeof listed.total,'number');
  assert.match(listed.scope,/口径：每部剧一行/);
  const counted=await abilities.get('scripts.count').run(reader,{});
  assert.equal(counted.counts.list,listed.total,'the count behind the total is the total');
  assert.equal(counted.folders,null,'no folder copy, no comparison');
  assert.match(counted.line,/^剧本库 \d+ 部，储备 \d+ 部，清单共 \d+ 部/);
  assert.equal(abilitiesFor({manage:false,readsScripts:false,role:'member',sources:{}}).has('scripts.count'),false,'only those who read scripts are offered it');
 } finally{fixture.close();}
});

test('scripts.read gives each episode its 字数 (letters and digits, the production count) beside its Chinese characters and its whole length',async()=>{
 const fixture=await readFixture();
 try{
  const {id}=seedScript(fixture.state(),{title:'数字数',episodes:2});
  const reader=fixture.contextOfViewer('u3'),abilities=abilitiesFor({manage:false,readsScripts:true,role:'member',sources:{}});
  const read=await abilities.get('scripts.read').run(reader,{id});
  assert.deepEqual(read.episodes.episodes.map(episode=>[episode.words,episode.han,episode.content.length]),[[6,5,6],[6,5,6]],'第1集的正文: 6 letters and digits, 5 Chinese characters');
  assert.equal(read.script.words,12);
  assert.match(shown(abilities.get('scripts.read')).summary,/每集带字数 `words`（不含标点，生产标准按它算/);
  assert.match(shown(abilities.get('scripts.list')).summary,/字数（不含标点，`words`，生产标准的口径）、字符数（含标点，`chars`）/);
 } finally{fixture.close();}
});

test('a script change is planned from the drama and performed through the action\'s own rule',async()=>{
 const fixture=await readFixture();
 try{
  const {id,version}=seedScript(fixture.state());
  const claimer=fixture.contextOfViewer('u3');
  // Nobody holds it: claiming is what the card offers, and the rule allows the person in front of it.
  const script=abilitiesFor({manage:false,readsScripts:true,role:'member',sources:{}});
  const plan=await script.get('scripts.claim').plan(claimer,{id});
  assert.match(plan.card,/我来做：导出太慢/);
  assert.match(plan.card,/现在没人做。选中以后归.+组，记作「.+ · Muse」/);
  const claimed=await script.get('scripts.claim').commit(claimer,plan);
  assert.equal(claimed.claim.account,'u3');
  assert.equal(claimed.claim.bot,'Muse','a claim Muse makes reads 「人名 · Muse」');
  // The native answer retains the library identity without linking to the archived production workflow.
  const listed=(await script.get('scripts.list').run(claimer,{})).rows.find(row=>row.id===id);
  assert.match(listed.hold.who,/ · Muse$/);
  assert.deepEqual(Object.keys(listed.hold).sort(),['account','at','bot','group','groupName','name','who']);
  assert.deepEqual((await script.get('scripts.read').run(claimer,{id})).script.hold,listed.hold,'scripts.read says the same');
  assert.equal((await script.get('scripts.list').run(claimer,{who:'free'})).rows.some(row=>row.id===id),false,'who=free leaves a held drama out');
  // The same group choosing again (a retry, a repeat) gets the first answer back and nothing is written twice.
  const again=await script.get('scripts.claim').plan(claimer,{id});
  assert.match(again.card,/已经是.+选的（.+），没有重复认领/);
  const repeated=await script.get('scripts.claim').commit(claimer,again);
  assert.equal(repeated.changed,false);
  assert.equal(Object.hasOwn(repeated,'task'),false);
  assert.equal(repeated.claim.account,'u3');
  // Another group's person is refused as a plan, before anything is written, and the answer says who holds it.
  await assert.rejects(()=>script.get('scripts.claim').plan(fixture.contextOfViewer('u4'),{id}),error=>error.code==='conflict'&&/已经被.+选了/.test(error.reason));
  assert.deepEqual(failureOf(Object.assign(Error('conflict'),{code:'conflict',reason:'已经被一组选了'})),{error:'conflict',reason:'已经被一组选了'});
  // After the claim, the claimant may change the script; someone outside the drama may not.
  assert.equal(await script.get('scripts.finalize').plan(claimer,{id,version}).then(plan=>plan.version),version);
  const outsider=fixture.contextOfViewer('u4');
  await assert.rejects(()=>script.get('scripts.finalize').plan(outsider,{id,version}),error=>error.code==='forbidden');
  await assert.rejects(()=>script.get('scripts.save').plan(outsider,{id,order:1,content:'改写',version}),error=>error.code==='forbidden');
  // Editing plans against the version read, and refuses an older one.
  const edit=await script.get('scripts.save').plan(claimer,{id,order:1,content:'重写的第一集',version});
  assert.match(edit.card,/改剧本：导出太慢 第 1 集/);
  await assert.rejects(()=>script.get('scripts.save').plan(claimer,{id,order:1,content:'x',version:version+1}),error=>error.code==='conflict');
  const saved=await script.get('scripts.save').commit(claimer,edit);
  assert.equal(saved.created,true);
  // 定稿, then no direct edit until it is withdrawn.
  const done=await script.get('scripts.finalize').commit(claimer,await script.get('scripts.finalize').plan(claimer,{id,version:saved.version}));
  assert.equal(done.changed,true);
  await assert.rejects(()=>script.get('scripts.save').plan(claimer,{id,order:1,content:'定稿后再改',version:saved.version}),error=>error.code==='conflict');
  await assert.rejects(()=>script.get('scripts.unfinal').plan(claimer,{id}),error=>error.code==='forbidden');
 } finally{fixture.close();}
});

test('Muse changes and reads only the library even when an old task is running, scheduled or delivered',async()=>{
 const fixture=await readFixture();
 try{
  const db=fixture.state(),plans=createPlans(),{id,version}=seedScript(db),free=seedScript(db,{title:'另一部'}).id;
  const viewer=id=>({...fixture.contextOfViewer(id),plans});
  const member=viewer('u3'),lead=viewer('u2'),owner=viewer('u0'),outside=viewer('u4');
  const offered=(await answerMuse(member,'muse/abilities',{})).value.abilities;
  assert.deepEqual(offered.filter(row=>row.detachedClaim===true).map(row=>row.name).sort(),['scripts.assign','scripts.claim','scripts.release']);
  assert.ok(offered.some(row=>row.name==='scripts.task'&&!row.detachedClaim),'legacy tools keep their separate contract');
  const details=ctx=>answerMuse(ctx,'muse/abilities/scripts.read',{},new URLSearchParams({id:String(id)}));
  const prepare=async(ctx,ability,args={})=>{
   const response=await answerMuse(ctx,'muse/prepare',{ability,id,...args});
   if(response.status===200&&['scripts.claim','scripts.release','scripts.assign'].includes(ability)){
    assert.equal(response.value.detachedClaim,true,ability);
    assert.equal(Object.hasOwn(response.value,'basis'),false);
   }else assert.equal(Object.hasOwn(response.value,'detachedClaim'),false,ability);
   return response;
  };
  const commit=(ctx,token)=>answerMuse(ctx,'muse/commit',{token});
  const change=async(ctx,name,args={})=>{
   const made=await prepare(ctx,name,args);
   assert.equal(made.status,200,JSON.stringify(made.value));
   assert.doesNotMatch(made.value.card,/任务表|任务行|进任务|撤掉|建任务/);
   const done=await commit(ctx,made.value.token);
   assert.equal(done.status,200,JSON.stringify(done.value));
   return done.value.result;
  };
  const tables=['tasks','task_log','task_groups','task_tags','projects','project_log','project_tags'];
  const snapshot=()=>tables.map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all());
  const empty=snapshot();
  const old=plans.put(member.me.id,{do:'scripts.claim',id:free});
  assert.equal((await commit(member,old)).status,409,'a stale plan cannot use this node to commit');
  assert.equal((await change(member,'scripts.claim',{id:free})).changed,true);
  const legacy=await prepare(member,'scripts.task',{id:free,detachedClaim:true,basis:{detachedClaim:true},do:'scripts.claim'});
  assert.equal(legacy.status,200,'a legacy preparation cannot accept a caller-supplied attestation');
  assert.equal(legacy.value.ability,'scripts.task');
  await change(member,'scripts.release',{id:free});
  assert.deepEqual(snapshot(),empty,'a new claim creates no task or task log');
  const row={title:'旧剧',group:'u2',script:id,editor:'u3',gens:['u2'],week:'2024-02-05',start:'2024-02-06',due:'2024-02-10',project:'旧剧',delivered:true};
  createTask(db,{actor:'u2',fields:row,now:lead.now});
  createTask(db,{actor:'u2',fields:{title:'尚未开工',group:'u2',script:id,editor:'u3',start:'2099-02-02',due:'2099-02-03'},now:lead.now});
  db.prepare("INSERT INTO projects(name,owner,start,due,created_at,created_by,via) VALUES('旧剧','u3',?,?,?,'u2','web')").run(row.start,row.due,lead.now);
  const history=snapshot();
  // Catch even a write subsequently rolled back, or a write that restores the same values.
  for(const table of tables)for(const op of ['INSERT','UPDATE','DELETE']){
   db.exec("CREATE TEMP TRIGGER stop_"+table+"_"+op+" BEFORE "+op+" ON "+table+" BEGIN SELECT RAISE(ABORT,'history write'); END");
  }
  const selected=await change(member,'scripts.claim');
  assert.equal(selected.claim.bot,'Muse');
  assert.equal((await change(lead,'scripts.claim')).changed,false);
  const read=(await details(member)).value.result.script.hold;
  assert.deepEqual(Object.keys(read).sort(),['account','at','bot','group','groupName','name','who']);
  assert.equal(read.account,'u3');
  assert.equal(read.group,'u2');
  assert.equal((await prepare(outside,'scripts.release')).status,403);
  assert.equal((await prepare(member,'scripts.assign',{to:'u2'})).status,403);
  assert.equal((await prepare(lead,'scripts.assign',{to:'u4'})).status,403);
  assert.equal((await prepare(lead,'scripts.assign',{to:false})).status,400);
  assert.equal((await prepare(lead,'scripts.assign',{person:'丙',to:'u3'})).status,400);
  const release=await prepare(lead,'scripts.release');
  assert.equal((await commit(outside,release.value.token)).status,403);
  assert.equal((await commit(lead,release.value.token)).status,200);
  assert.equal((await commit(lead,release.value.token)).status,400);
  assert.equal((await details(lead)).value.result.script.hold,null);
  await change(lead,'scripts.shelve',{archive:true});
  await change(lead,'scripts.shelve',{archive:false});
  await change(lead,'scripts.assign',{person:'丙'});
  assert.equal((await details(member)).value.result.script.hold.account,'u3');
  await change(member,'scripts.finalize',{version});
  await change(lead,'scripts.unfinal');
  const stale=await prepare(lead,'scripts.release');
  await change(owner,'scripts.assign',{to:'u2'});
  assert.equal((await commit(lead,stale.value.token)).status,409);
  assert.equal((await details(member)).value.result.script.hold.account,'u2');
  await change(owner,'scripts.assign',{to:null});
  assert.equal((await details(lead)).value.result.script.hold,null);
  const before=await prepare(member,'scripts.claim');
  await change(owner,'scripts.save',{version,order:1,content:'保存到新版'});
  assert.equal((await commit(member,before.value.token)).status,409);
  assert.equal((await details(lead)).value.result.script.hold,null);
  const log=changes(db,{kinds:['script']}).filter(item=>item.subject===String(id)&&item.after?.via==='muse');
  assert.deepEqual(log.map(item=>[item.actor,item.after.claim]),[['u0',null],['u0','u2'],['u2','u3'],['u2',null],['u3','u3']]);
  assert.deepEqual(snapshot(),history);
 }finally{fixture.close();}
});

test('a pending Muse confirmation cannot withdraw a later final or change another version or drama',async()=>{
 const fixture=await readFixture();
 try{
  const db=fixture.state(),plans=createPlans(),{id,version}=seedScript(db);
  const owner={...fixture.contextOfViewer('u0'),plans},lead={...fixture.contextOfViewer('u2'),plans};
  const prepare=async(ctx,ability,args={})=>{
   const made=await answerMuse(ctx,'muse/prepare',{id,ability,...args});
   assert.equal(made.status,200,JSON.stringify(made.value));
   return made.value.token;
  };
  const commit=(ctx,token)=>answerMuse(ctx,'muse/commit',{token});
  const change=async(ability,args={})=>{
   const done=await commit(owner,await prepare(owner,ability,args));
   assert.equal(done.status,200,JSON.stringify(done.value));
   return done.value.result;
  };
  const read=()=>db.prepare('SELECT current_version,status,final_version,final_at,final_by FROM scripts WHERE id=?').get(id);
  const stale=async(ctx,token)=>{
   const previous=read(),log=changes(db,{kinds:['script']});
   const reply=await commit(ctx,token);
   assert.equal(reply.status,409,JSON.stringify(reply.value));
   assert.equal(reply.value.error,'conflict');
   assert.deepEqual(read(),previous);
   assert.deepEqual(changes(db,{kinds:['script']}),log);
   assert.equal((await commit(ctx,token)).status,400);
  };
  for(const invalid of ['unknown',true,null]){
   assert.equal((await answerMuse(owner,'muse/prepare',{ability:'scripts.finalize',id,version:invalid})).status,400);
  }
  await change('scripts.finalize',{version});
  const old=await prepare(lead,'scripts.unfinal');
  await change('scripts.unfinal');
  const saved=await change('scripts.save',{order:1,version,content:'另一版正文'});
  assert.equal(saved.version,version+1);
  await change('scripts.finalize',{version:saved.version});
  await stale(lead,old);
  assert.equal(read().final_version,saved.version);
  const same=await prepare(lead,'scripts.unfinal');
  await change('scripts.unfinal');
  const pending=await prepare(owner,'scripts.finalize');
  owner.now+=1;
  await change('scripts.finalize');
  await stale(lead,same);
  await change('scripts.unfinal');
  await stale(owner,pending);
  const archive=await prepare(lead,'scripts.shelve',{archive:true});
  await change('scripts.save',{order:1,version:saved.version,content:'第三版正文'});
  await stale(lead,archive);
  const different=await prepare(lead,'scripts.shelve',{archive:true});
  db.prepare('UPDATE scripts SET drama_key=? WHERE id=?').run('归属已变',id);
  await stale(lead,different);
  assert.equal(db.prepare('SELECT count(*) n FROM script_dramas WHERE archived_at IS NOT NULL').get().n,0);
  await change('scripts.shelve',{archive:true});
  const restore=await prepare(lead,'scripts.shelve',{archive:false});
  await change('scripts.shelve',{archive:false});
  owner.now+=1;
  await change('scripts.shelve',{archive:true});
  await stale(lead,restore);
  assert.equal(db.prepare('SELECT count(*) n FROM script_dramas WHERE archived_at IS NOT NULL').get().n,1);
 }finally{fixture.close();}
});

test('Muse can read and release a web hold without inheriting the web task lifecycle',async()=>{
 const fixture=await readFixture();
 try{
  const db=fixture.state(),{id}=seedScript(db),viewer=fixture.contextOfViewer('u3');
  const web=claimDrama(viewer,{id});
  assert.ok(web.task>0);
  const before=db.prepare('SELECT * FROM tasks').all();
  const abilities=abilitiesFor({manage:false,readsScripts:true,role:'member'});
  const release=abilities.get('scripts.release');
  const ctx={...viewer,records:()=>{throw Error('legacy project reader requested');}};
  const read=await abilities.get('scripts.read').run(ctx,{id});
  assert.equal(read.script.hold.bot,null);
  assert.equal(read.script.hold.account,'u3');
  const plan=await release.plan(ctx,{id});
  await release.commit(ctx,plan);
  assert.deepEqual(db.prepare('SELECT * FROM tasks').all(),before);
  assert.equal((await abilities.get('scripts.read').run(ctx,{id})).script.hold,null);
  assert.equal(abilitiesFor({manage:false,readsScripts:false}).has('scripts.claim'),false);
 }finally{fixture.close();}
});

test('scripts.lineage fills and corrects 来源, 做法, 上一版, 受众 and 标签 without a card, logged and undoable; an inference never overrides a person',async()=>{
 const fixture=await readFixture();
 try{
  const state=fixture.state();
  const {id}=seedScript(state,{title:'来源剧'});
  const base=seedScript(state,{title:'底子'}).id;
  const abilities=abilitiesFor({manage:false,readsScripts:true,role:'member',sources:{}});
  const ability=abilities.get('scripts.lineage');
  assert.equal(shown(ability).confirm,'none','no card: it costs nothing');
  const claimer=fixture.contextOfViewer('u3'),outsider=fixture.contextOfViewer('u4');
  // A script made from another belongs to that drama's claim, so the person holds both.
  for(const which of [id,base])await abilities.get('scripts.claim').commit(claimer,await abilities.get('scripts.claim').plan(claimer,{id:which}));
  await assert.rejects(()=>ability.plan(outsider,{id,method:'换梗'}),error=>error.code==='forbidden');
  // Muse infers a 做法, a 上一版 and a 受众; they are marked and shown as such.
  const plan=await ability.plan(claimer,{id,method:'swap',parent:{scriptId:base,version:1},audience:['熟龄女性·家庭婚姻'],genre:['婆媳'],infer:true});
  assert.match(plan.card,/Muse 推断：来源剧/);
  assert.match(plan.card,/做法：（空） → 换梗/);
  assert.match(plan.card,new RegExp(`上一版：（空） → #${base} v1`));
  await ability.commit(claimer,plan);
  const facts=lineageReader(state)(id);
  assert.deepEqual([facts.method.value,facts.method.inferred,facts.parent.id,facts.parent.inferred],['换梗',true,base,true]);
  assert.deepEqual(tagsOf(state,id).audience.map(tag=>tag.value),['熟龄女性·家庭婚姻']);
  // A person corrects the 做法; a later inference leaves it.
  await ability.commit(claimer,await ability.plan(claimer,{id,method:'改编'}));
  const kept=await ability.commit(claimer,await ability.plan(claimer,{id,method:'精修',infer:true}));
  assert.equal(kept.changed.method.kept,true);
  assert.equal(lineageReader(state)(id).method.value,'改编');
  // 撤回 the inferred 上一版.
  const entry=tagLog(state,id).find(row=>row.kind==='parent');
  const undo=await ability.plan(claimer,{id,undo:entry.id});
  assert.match(undo.card,new RegExp(`撤回：来源剧\\n上一版：#${base} v1 → （空）`));
  await ability.commit(claimer,undo);
  assert.equal(lineageReader(state)(id).parent,null);
  for(const args of [{},{source:'video'},{parent:{scriptId:id,version:1}},{method:'换,梗'},{work:'not a work'},{genre:['x'],undo:entry.id},{method:'换梗',infer:'yes'}])
   await assert.rejects(()=>ability.plan(claimer,{id,...args}),error=>error.code==='invalid',JSON.stringify(args));
 }finally{await fixture.close();}
});

test('scripts.lineage sets 风格 by id or by the names Muse writes, one value, without a card; an inference leaves a person\'s choice, and a wrong name is refused',async()=>{
 const fixture=await readFixture();
 try{
  const state=fixture.state();
  const {id}=seedScript(state,{title:'风格剧'});
  const abilities=abilitiesFor({manage:false,readsScripts:true,role:'member',sources:{}});
  const ability=abilities.get('scripts.lineage'),claimer=fixture.contextOfViewer('u3');
  assert.match(ability.summary,/`category` 是风格/);assert.ok('category' in ability.args);
  await abilities.get('scripts.claim').commit(claimer,await abilities.get('scripts.claim').plan(claimer,{id}));
  const plan=await ability.plan(claimer,{id,category:'漫剧'});
  assert.match(plan.card,/风格：（空） → 漫剧/);
  await ability.commit(claimer,plan);
  assert.deepEqual(markOf(state,id,'category'),{value:'manju',by:'u3',inferred:false});
  const kept=await ability.commit(claimer,await ability.plan(claimer,{id,category:'AI剧',infer:true}));
  assert.equal(kept.changed.category.kept,true,'a person\'s choice is kept against an inference');
  assert.equal(choicesOf(state,id).category,'manju');
  const changed=await ability.commit(claimer,await ability.plan(claimer,{id,category:'real'}));
  assert.equal(choicesOf(state,id).category,'real');assert.ok(changed.changed.category.entry);
  const entry=tagLog(state,id).find(row=>row.kind==='category');
  assert.match((await ability.plan(claimer,{id,undo:entry.id})).card,/风格：真人剧 → 漫剧/,'the log reads the names, and an entry undoes');
  await ability.commit(claimer,await ability.plan(claimer,{id,category:null}));
  assert.equal(choicesOf(state,id).category,null,'null clears it to 未分');
  for(const args of [{category:'推文'},{category:['漫剧','AI剧']},{category:'2D 国风'}])
   await assert.rejects(()=>ability.plan(claimer,{id,...args}),error=>error.code==='invalid'&&error.reason==='invalid_category',JSON.stringify(args));
 }finally{await fixture.close();}
});

test('scripts.categories.plan only reads and only for administrators; apply asks a card, writes the owner\'s decision for every script without a 风格 and records one change',async()=>{
 const fixture=await readFixture();
 try{
  const state=fixture.state();
  const a=seedScript(state,{title:'甲剧'}).id,b=seedScript(state,{title:'乙剧'}).id,c=seedScript(state,{title:'丙剧'}).id,d=seedScript(state,{title:'丁剧'}).id;
  setTags(state,{id:c,kind:'category',values:'漫剧',actor:'u3',now:1});
  setTags(state,{id:d,kind:'category',values:null,actor:'u3',now:2});
  const abilities=abilitiesFor({manage:true,readsScripts:true,role:'owner',sources:{}});
  const plan=abilities.get('scripts.categories.plan'),apply=abilities.get('scripts.categories.apply');
  assert.equal(plan.kind,'read');assert.equal(shown(apply).confirm,'card');
  const owner=fixture.contextOfViewer('u0'),member=fixture.contextOfViewer('u3');
  await assert.rejects(()=>plan.run(member,{}),error=>error.code==='forbidden');
  await assert.rejects(()=>apply.plan(member,{}),error=>error.code==='forbidden');
  const listed=await plan.run(owner,{});
  assert.deepEqual([listed.value,listed.name,listed.basis],['ai','AI 剧','主人 12-07：现在管理台里的全部都是仿真人']);
  assert.deepEqual(listed.rows.map(row=>row.id),[a,b]);
  assert.deepEqual(listed.counts,{total:4,has:1,locked:1,planned:2});
  assert.deepEqual((await plan.run(owner,{limit:1})).rows.map(row=>row.id),[a]);
  assert.equal(choicesOf(state,a).category,null,'planning writes nothing');
  const prepared=await apply.plan(owner,{});
  assert.match(prepared.card,/还没有风格的剧本都标成「AI 剧」（主人 12-07：现在管理台里的全部都是仿真人）/);assert.match(prepared.card,/共 4 本，已有风格 1 本，人清空过、不动的 1 本，这次写 2 本/);assert.match(prepared.card,/每本记成「主人定」/);
  const done=await apply.commit(owner,prepared);
  assert.deepEqual(done,{written:2,kept:0});
  assert.deepEqual(markOf(state,a,'category'),{value:'ai',by:'u0',inferred:false});
  assert.equal(tagLog(state,a).find(row=>row.kind==='category').action,'decide');
  assert.equal(choicesOf(state,c).category,'manju');assert.equal(choicesOf(state,d).category,null);
  assert.equal(state.prepare("SELECT COUNT(*) n FROM changes WHERE kind='script' AND subject='categories'").get().n,1);
  await assert.rejects(()=>apply.plan(owner,{}),error=>error.code==='not_found','nothing left to write');
 }finally{await fixture.close();}
});

test('assets.library: anyone signed in lists and reads what is in it; the import is planned read-only, and an administrator applies it after a card, once, with the log kept',async()=>{
 const fixture=await readFixture();
 try{
  const state=fixture.state();
  const url=key=>characterImageUrl(CHARACTER_PREFIXES.urban+key);
  const rows=[
   {id:'a',tags:['女频','甜宠'],text:'甲',images:[{url:url('a/1.png'),label:'甲一'},{url:url('a/2.png'),label:'甲二'}],notes:[]},
   {id:'b',tags:['男频','悬疑'],text:'乙',images:[{url:url('b/1.png'),label:'乙一'},{url:'/console/asset-library/media/9.png',label:'本地'}],notes:[]}];
  let current=rows,notice='';
  const owner=fixture.contextOfViewer('u0'),member=fixture.contextOfViewer('u3');
  const admin=abilitiesFor({manage:true,readsScripts:true,role:'owner',sources:{},assetImportRows:async()=>({rows:current,notice})});
  const plain=abilitiesFor({manage:false,readsScripts:false,role:'member',sources:{}});
  const [list,read,plan,apply]=['assets.library.list','assets.library.read','assets.library.import.plan','assets.library.import.apply'].map(name=>admin.get(name));
  assert.deepEqual([list.kind,read.kind,plan.kind,apply.kind],['read','read','read','change']);assert.equal(shown(apply).confirm,'card');
  assert.deepEqual(await plain.get('assets.library.list').run(member,{}),{total:0,from:0,counts:[],items:[],next:null});
  await assert.rejects(()=>plain.get('assets.library.import.plan').run(member,{}),error=>error.code==='forbidden');
  await assert.rejects(()=>apply.plan(member,{}),error=>error.code==='forbidden');
  await assert.rejects(()=>plain.get('assets.library.import.plan').run(owner,{}),error=>error.code==='unavailable','a deployment without the source cannot plan');
  const planned=await plan.run(owner,{});
  assert.deepEqual(planned.report,{rows:2,images:4,newRecords:2,newImages:3,alreadyThere:0,notBucket:1,idsChanged:0});
  assert.deepEqual(planned.sample.map(item=>[item.id,item.category,item.images]),[['ref:a','女频',2],['ref:b','男频',1]]);
  assert.equal(listRecordsTotal(state),0,'planning writes nothing');
  const prepared=await apply.plan(owner,{});
  assert.match(prepared.card,/新增 2 条记录、3 张图，库里已有 0 张跳过，1 张不在公共图库里没法导/);assert.match(prepared.card,/#393 导入/);
  current=[...rows,{id:'c',tags:[],text:'丙',images:[{url:url('c/1.png'),label:'丙一'}],notes:[]}];
  await assert.rejects(()=>apply.commit(owner,prepared),error=>error.code==='conflict','a plan made before the source changed is refused');
  const again=await apply.plan(owner,{});
  assert.deepEqual(await apply.commit(owner,again),{records:3,images:4,skipped:0});
  assert.equal(state.prepare("SELECT COUNT(*) n FROM changes WHERE kind='asset' AND subject='library-import'").get().n,1);
  await assert.rejects(()=>apply.plan(owner,{}),error=>error.code==='not_found','a second import adds nothing');
  const all=await plain.get('assets.library.list').run(member,{});
  assert.equal(all.total,3);assert.deepEqual(all.counts,[{category:'女频',count:1},{category:'男频',count:1},{category:null,count:1}]);
  assert.deepEqual(all.items.map(item=>item.id),['ref:a','ref:b','ref:c']);
  assert.equal(all.items[0].standard,true);assert.deepEqual(all.items[0].source,{kind:'reference',import:'#393 导入'});
  assert.deepEqual(all.items[0].images.map(image=>[image.role,image.label,image.pointer,image.url]),[
   ['image','甲一','tos:'+CHARACTER_PREFIXES.urban+'a/1.png',url('a/1.png')],['image','甲二','tos:'+CHARACTER_PREFIXES.urban+'a/2.png',url('a/2.png')]]);
  assert.deepEqual((await list.run(member,{q:'悬疑'})).items.map(item=>item.id),['ref:b']);
  assert.deepEqual((await list.run(member,{category:'unset'})).items.map(item=>item.id),['ref:c']);
  assert.deepEqual((await list.run(member,{standard:'true',tag:'甜宠'})).items.map(item=>item.id),['ref:a']);
  const page=await list.run(member,{limit:1,from:1});
  assert.deepEqual([page.items.map(item=>item.id),page.next,page.total],[['ref:b'],2,3]);
  const one=await read.run(member,{id:'ref:a'});
  assert.deepEqual([one.id,one.revision,one.caption,one.tags],['ref:a',1,'甲',['女频','甜宠']]);
  assert.deepEqual(one.log.map(line=>[line.via,line.action,line.who]),[['import','add','主人']]);
  await assert.rejects(()=>read.run(member,{id:'ref:none'}),error=>error.code==='not_found');
  await assert.rejects(()=>read.run(member,{}),error=>error.code==='not_found');
 }finally{await fixture.close();}
});
const listRecordsTotal=state=>state.prepare('SELECT COUNT(*) n FROM asset_records').get().n;

test('assets.library writes ask no card: a member picks a project picture in and edits what is not standard, only an administrator touches standard ones, and every change can be taken back',async()=>{
 const fixture=await readFixture();
 try{
  const ref='go_0123456789abcdef01234567_1',other='go_ffffffffffffffffffffffff_9';
  const member=abilitiesFor({manage:false,readsScripts:false,role:'member',sources:{}});
  const admin=abilitiesFor({manage:true,readsScripts:true,role:'owner',sources:{}});
  const owner=fixture.contextOfViewer('u0'),u3=fixture.contextOfViewer('u3'),u4=fixture.contextOfViewer('u4');
  const names=['add','edit','remove','restore','undo'].map(name=>'assets.library.'+name);
  for(const name of names){assert.equal(shown(member.get(name)).confirm,'none',name);assert.match(member.get(name).summary,/不弹卡/,name);}
  const run=async(abilities,ctx,name,args)=>{const ability=abilities.get('assets.library.'+name);return await ability.commit(ctx,await ability.plan(ctx,args));};
  const refused=(promise,code,reason)=>assert.rejects(()=>promise,error=>failureOf(error).error===code&&(reason===undefined||error.reason===reason));
  await refused(member.get('assets.library.add').plan(u4,{project:'proj-a',refs:[ref]}),'not_found');
  await refused(member.get('assets.library.add').plan(u3,{project:'proj-a',refs:[other]}),'invalid','ref_not_in_project');
  await refused(member.get('assets.library.add').plan(u3,{project:'proj-a',refs:[]}),'invalid','refs');
  // What Muse adds is described, or it could not be found again.
  const described={project:'proj-a',refs:[ref],caption:'林小满',category:'角色',tags:['古风']};
  await refused(member.get('assets.library.add').plan(u3,{...described,caption:' '}),'invalid','caption_required');
  await refused(member.get('assets.library.add').plan(u3,{...described,category:undefined}),'invalid','category_required');
  await refused(member.get('assets.library.add').plan(u3,{...described,category:'女频'}),'invalid','category');
  await refused(member.get('assets.library.add').plan(u3,{...described,tags:[]}),'invalid','tags_required');
  const added=await run(member,u3,'add',described);
  assert.deepEqual(added,{id:'pick:'+ref,created:true,added:1,skipped:0});
  assert.deepEqual(await run(member,u3,'add',described),{id:'pick:'+ref,created:false,added:0,skipped:1});
  const id=added.id,list=args=>member.get('assets.library.list').run(u4,args);
  const [item]=(await list({})).items;
  assert.deepEqual([item.id,item.standard,item.source,item.images.map(image=>image.pointer)],[id,false,{kind:'project',project:'proj-a',who:'u3'},['go:'+ref]]);
  assert.equal(item.images[0].url,undefined,'a project output is only an id; the gateway signs the link');
  assert.deepEqual((await list({incomplete:true})).items,[]);
  assert.deepEqual((await list({q:'林小满 没有这个词'})).items.map(row=>row.matched),[['林小满']],'one word that hits is enough, and the answer says which');
  // Reading one record gives Muse a link to look at the picture.
  const signing=abilitiesFor({manage:false,readsScripts:false,role:'member',sources:{media:{sign:async(session,refs)=>new Map(refs.map(key=>[key,{url:'https://signed.example/'+key}]))}}});
  assert.equal((await signing.get('assets.library.read').run(u4,{id})).images[0].url,'https://signed.example/'+ref);
  // Anyone edits a record that is not standard; the version it was read at protects a change someone else made since.
  const edit=await run(member,u4,'edit',{id,addTags:['新标签'],removeTags:['古风'],caption:'林小满 定妆'});
  assert.deepEqual([edit.changed,edit.revision],[true,2]);
  assert.deepEqual((await member.get('assets.library.read').run(u4,{id})).tags,['新标签']);
  const stale=member.get('assets.library.edit');
  await refused(stale.plan(u3,{id,category:'男频'}),'invalid','category');
  const planned=await stale.plan(u3,{id,revision:1,category:'场景'});
  await refused(stale.commit(u3,planned),'conflict');
  await refused(member.get('assets.library.edit').plan(u3,{id,standard:true}),'forbidden');
  await refused(member.get('assets.library.edit').plan(u3,{id}),'invalid','nothing_to_change');
  assert.deepEqual((await run(admin,owner,'edit',{id,standard:true})).changed,true);
  await refused(member.get('assets.library.edit').plan(u3,{id,category:'场景'}),'forbidden');
  await refused(member.get('assets.library.remove').plan(u3,{id}),'forbidden');
  assert.deepEqual((await list({standard:true})).items.map(row=>row.id),[id]);
  // The log names who and how; undo takes a change back for its author or an administrator, and is refused once a later change touched the same fields.
  const log=(await member.get('assets.library.read').run(u4,{id})).log;
  assert.deepEqual(log.map(line=>[line.action,line.who,line.via]),[['standard','主人','muse'],['edit','丁','muse'],['add','丙','muse']]);
  await refused(member.get('assets.library.undo').plan(u3,{seq:edit.undo}),'forbidden');
  await run(admin,owner,'edit',{id,standard:false});
  await refused(run(member,u4,'undo',{seq:log[1].seq}).then(()=>run(member,u4,'undo',{seq:log[1].seq})),'conflict');
  assert.deepEqual((await member.get('assets.library.read').run(u4,{id})).tags,['古风'],'the first undo put the tags and the caption back');
  await refused(member.get('assets.library.undo').plan(u4,{seq:999}),'not_found');
  // Removing keeps the record: it leaves the page and the list, shows under removed:true and comes back.
  const gone=await run(member,u3,'remove',{id});
  assert.equal((await list({})).total,0);
  assert.deepEqual((await list({removed:'true'})).items.map(row=>row.id),[id]);
  assert.equal((await member.get('assets.library.read').run(u4,{id})).removed,true);
  await refused(member.get('assets.library.remove').plan(u3,{id}),'conflict');
  await refused(member.get('assets.library.restore').plan(u4,{id}),'forbidden');
  await run(member,u3,'restore',{id});
  assert.equal((await list({})).total,1);
  await refused(member.get('assets.library.restore').plan(u3,{id}),'conflict');
  assert.equal(typeof gone.undo,'number');
  assert.equal(fixture.state().prepare('SELECT COUNT(*) n FROM asset_log WHERE via=?').get('muse').n,7);
 }finally{await fixture.close();}
});

test('tasks.candidates keeps one 风格 by id or by the names Muse writes: A 线 by its 剧种, C 线 by the library script\'s own, and says what it kept',async()=>{
 const fixture=await readFixture();
 try{
  const state=fixture.state();
  const {id:scriptId}=seedScript(state,{title:'底子剧'});
  setTags(state,{id:scriptId,kind:'category',values:'AI剧',actor:'u3',now:1});
  const day=new Date(Date.now()+8*3_600_000).toISOString().slice(0,10);
  saveCandidates(state,{day,gaps:[],now:Date.now(),rows:[
   {line:'A',key:'A:1',title:'真人甲',data:{workId:'1',dramaGenre:'真人'}},{line:'A',key:'A:2',title:'漫剧乙',data:{workId:'2',dramaGenre:'漫剧'}},{line:'A',key:'A:3',title:'没有剧种',data:{workId:'3'}},
   {line:'B',key:'B:1',title:'一本书',data:{workId:'fq:1'}},{line:'C',key:'C:'+scriptId,title:'底子剧',data:{scriptId,workId:'x'}}]});
  const ctx=fixture.contextOfViewer('u0'),ask=async params=>await answers['tasks/candidates']({...ctx,params:new URLSearchParams(params)});
  const titles=answer=>Object.values(answer.lines).flat().map(row=>row.title).sort();
  assert.deepEqual(titles(await ask('category=漫剧')),['漫剧乙']);
  assert.deepEqual(titles(await ask('category=real')),['真人甲']);
  assert.deepEqual(titles(await ask('category=AI 剧')),['底子剧']);
  assert.deepEqual(titles(await ask('category=unset')),['一本书','没有剧种']);
  const all=await ask('');assert.equal(all.filter,null);
  const asked=await ask('category=manju');assert.deepEqual(asked.filter,{query:null,work:null,category:'manju',matched:1,of:5});
  await assert.rejects(()=>ask('category=推文'),error=>error.status===400&&error.message==='invalid_category');
  assert.ok('category' in abilitiesFor({manage:true,readsScripts:true,role:'owner',sources:{}}).get('tasks.candidates').args);
 }finally{await fixture.close();}
});

test('scripts.lineage changes 受众, 题材 and 标签 through the page\'s own rule, logs each change, keeps the system off, and undoes and restores',async()=>{
 const fixture=await readFixture();
 try{
  const state=fixture.state();
  const {id}=seedScript(state,{title:'标签剧'});
  const abilities=abilitiesFor({manage:false,readsScripts:true,role:'member',sources:{}});
  assert.equal(abilities.has('scripts.tags'),false,'retired: scripts.lineage covers tags');
  const ability=abilities.get('scripts.lineage');
  const claimer=fixture.contextOfViewer('u3'),outsider=fixture.contextOfViewer('u4');
  await abilities.get('scripts.claim').commit(claimer,await abilities.get('scripts.claim').plan(claimer,{id}));
  // The system guessed an audience; whoever may change the script may change it, someone outside may not.
  systemGuess(state,{id,tags:{audience:['下沉熟龄']},now:1});
  await assert.rejects(()=>ability.plan(outsider,{id,genre:['甜宠']}),error=>error.code==='forbidden');
  const plan=await ability.plan(claimer,{id,audience:['全年龄'],genre:['甜宠','萌宝']});
  assert.match(plan.card,/改：标签剧/);
  assert.match(plan.card,/受众：下沉熟龄 → 全年龄/);
  assert.match(plan.card,/题材：（空） → 甜宠、萌宝/);
  // Nothing changes before the commit.
  assert.deepEqual(tagsOf(state,id).audience.map(item=>item.value),['下沉熟龄']);
  await ability.commit(claimer,plan);
  const now=tagsOf(state,id);
  assert.deepEqual([now.audience.map(item=>item.value),now.genre.map(item=>item.value)],[['全年龄'],['甜宠','萌宝']]);
  assert.ok(now.audience.every(item=>item.by==='u3'),'recorded as the person');
  // The system no longer overwrites a kind a person set.
  systemGuess(state,{id,tags:{audience:['下沉熟龄'],genre:['都市']},now:2});
  assert.deepEqual(tagsOf(state,id).audience.map(item=>item.value),['全年龄']);
  assert.deepEqual(tagsOf(state,id).genre.map(item=>item.value),['甜宠','萌宝']);
  // Each change is in the log; the newest one can be undone, an undone one is refused a second time, and any can be restored.
  const genre=tagLog(state,id).find(row=>row.kind==='genre'&&row.actor==='u3');
  assert.ok(genre.canUndo);
  const undo=await ability.plan(claimer,{id,undo:genre.id});
  assert.match(undo.card,/撤回：标签剧/);
  await ability.commit(claimer,undo);
  assert.deepEqual(tagsOf(state,id).genre,[]);
  await assert.rejects(()=>ability.plan(claimer,{id,undo:genre.id}),error=>error.code==='conflict');
  const restore=await ability.plan(claimer,{id,restore:genre.id});
  assert.match(restore.card,/恢复：标签剧\n题材恢复成：甜宠、萌宝/);
  await ability.commit(claimer,restore);
  assert.deepEqual(tagsOf(state,id).genre.map(item=>item.value),['甜宠','萌宝']);
  // The page's refusals: a comma, too long a value, too many values, nothing asked, or two actions at once.
  for(const args of [{genre:['甜宠,萌宝']},{genre:['长'.repeat(21)]},{genre:Array.from({length:13},(_,n)=>'题材'+n)},
   {},{genre:['x'],undo:genre.id},{undo:genre.id,restore:genre.id}])
   await assert.rejects(()=>ability.plan(claimer,{id,...args}),error=>error.code==='invalid',JSON.stringify(args));
  await assert.rejects(()=>ability.plan(claimer,{id,undo:999999}),error=>error.code==='not_found');
 } finally{fixture.close();}
});

test('the hand-in is offered by the desktop tool, with the reason saying so',()=>{
 const item=abilitiesFor({manage:false,readsScripts:true,role:'member',sources:{}}).get('scripts.hand_in');
 assert.equal(item.available,false);
 assert.match(item.reason,/muse_script_hand_in/);
});

test('a person finds the drama to claim by name, and a lead hands it on',async()=>{
 const fixture=await readFixture();
 try{
  const {id}=seedScript(fixture.state(),{title:'换剧本'});
  const list=abilitiesFor({manage:false,readsScripts:true,role:'lead',sources:{}});
  const lead=fixture.contextOfViewer('u2');
  // The lead may hand it to a member they lead, by name; an unknown name is refused instead of guessed.
  const assigned=await list.get('scripts.assign').plan(lead,{id,person:'丙'});
  assert.equal(assigned.to,'u3');
  assert.match(assigned.card,/没人认领 → 丙/);
  await assert.rejects(()=>list.get('scripts.assign').plan(lead,{id,person:'没有这个人'}),error=>error.code==='not_found');
  // Only people they lead: the owner is not the lead's to give it to.
  await assert.rejects(()=>list.get('scripts.assign').plan(lead,{id,person:'主人'}),error=>error.code==='forbidden');
  // Archiving needs the drama to be unclaimed: once the lead claims it, archiving is refused; an untouched one is not.
  const held=seedScript(fixture.state(),{title:'已认领'}).id;
  await list.get('scripts.claim').commit(lead,await list.get('scripts.claim').plan(lead,{id:held}));
  await assert.rejects(()=>list.get('scripts.shelve').plan(lead,{id:held,archive:true}),error=>error.code==='conflict');
  const archived=await list.get('scripts.shelve').plan(lead,{id,archive:true});
  assert.match(archived.card,/归档剧本：换剧本/);
  // Restoring what is not archived is refused as nothing to do, until the archive has happened.
  await assert.rejects(()=>list.get('scripts.shelve').plan(lead,{id,archive:false}),error=>error.code==='invalid');
  await list.get('scripts.shelve').commit(lead,archived);
  const back=await list.get('scripts.shelve').plan(lead,{id,archive:false});
  assert.match(back.card,/现在是已归档/);
  const restored=await list.get('scripts.shelve').commit(lead,back);
  assert.equal(restored.changed,true);
 } finally{fixture.close();}
});

test('a task change says what each field becomes and refuses a version someone else moved',async()=>{
 const fixture=await readFixture();
 try{
  // A row is the page's for anyone in a group (rights.create, owner 12-11); someone in no group plans nothing.
  const user=fixture.contextOfViewer('u2');
  const list=abilitiesFor({manage:false,readsScripts:true,role:'lead',sources:{}});
  const member=abilitiesFor({manage:false,readsScripts:true,role:'member',sources:{}});
  assert.match((await member.get('tasks.create').plan(fixture.contextOfViewer('u3'),{fields:{title:'新戏'}})).card,/新建任务：新戏/);
  await assert.rejects(()=>member.get('tasks.create').plan(fixture.contextOfViewer('u4'),{fields:{title:'新戏'}}),error=>error.code==='forbidden');
  const made=await list.get('tasks.create').plan(user,{fields:{title:'新戏',episodes:12,note:'先做前六集'}});
  assert.match(made.card,/新建任务：新戏/);
  assert.match(made.card,/剧集：12/);
  const row=await list.get('tasks.create').commit(user,made);
  const task=fixture.state().prepare('SELECT id,version FROM tasks WHERE id=?').get(Number(row.id));
  const edit=await list.get('tasks.edit').plan(user,{id:task.id,version:task.version,fields:{due:'2026-12-31',note:'往后挪一周'}});
  assert.match(edit.card,/交付日：2026-12-31/);
  assert.match(edit.card,/备注：往后挪一周/);
  await assert.rejects(()=>list.get('tasks.edit').plan(user,{id:task.id,version:task.version+1,fields:{note:'x'}}),error=>error.code==='conflict');
  const saved=await list.get('tasks.edit').commit(user,edit);
  assert.ok(saved.version>task.version);
  // Undo asks for the batches a log entry carries: undo the edit just made, and the note goes back.
  const history=await answers['tasks/history']({...user,params:new URLSearchParams({task:String(task.id)})});
  const batch=history.entries[0].batches[0];
  assert.ok(Number.isSafeInteger(batch));
  const undo=await list.get('tasks.undo').plan(user,{batches:[batch]});
  assert.match(undo.card,/撤回任务表的改动：1 批/);
  await list.get('tasks.undo').commit(user,undo);
  assert.equal(fixture.state().prepare('SELECT note FROM tasks WHERE id=?').get(task.id).note,'先做前六集');
 } finally{fixture.close();}
});

test('tasks.list answers in pages, cuts a long note and says so, and gives the whole note on request',async()=>{
 const fixture=await readFixture();
 try{
  const user=fixture.contextOfViewer('u2');
  const list=abilitiesFor({manage:false,readsScripts:true,role:'lead',sources:{}});
  const long='备'.repeat(300);
  for(const title of ['甲戏','乙戏','丙戏'])await list.get('tasks.create').commit(user,await list.get('tasks.create').plan(user,{fields:{title,episodes:3,note:long}}));
  const first=await list.get('tasks.list').run(user,{limit:2});
  assert.equal(first.rows.length,2);
  assert.ok(first.total>=3);
  assert.equal(first.next,'2');
  assert.equal(first.rows[0].note_more,true);
  assert.equal(Array.from(first.rows[0].note).length,201,'200 characters and the cut mark');
  const second=await list.get('tasks.list').run(user,{limit:2,cursor:first.next});
  assert.equal(second.rows.length,Math.min(2,first.total-2));
  assert.equal(new Set([...first.rows,...second.rows].map(row=>row.id)).size,first.rows.length+second.rows.length,'a page starts where the last ended');
  const whole=await list.get('tasks.list').run(user,{limit:1,note_full:true});
  assert.equal(whole.rows[0].note,long);
  assert.equal(whole.rows[0].note_more,undefined);
  const all=await list.get('tasks.list').run(user,{});
  assert.equal(all.rows.length,all.total,'under the default page everything is there');
  assert.equal(all.next,null);
 } finally{fixture.close();}
});

test('a script the folder library took in as 定稿 is marked as not confirmed by anyone, and a lead can take it back out',async()=>{
 const fixture=await readFixture();
 try{
  const state=fixture.state();
  const {id}=seedScript(state,{title:'转写收口'});
  // What the folder sync leaves: 定稿 from its description, nobody behind it.
  state.prepare("UPDATE scripts SET status='final',source='folder',final_by=NULL,final_at=NULL WHERE id=?").run(id);
  const lead=fixture.contextOfViewer('u2'),abilities=abilitiesFor({manage:false,readsScripts:true,role:'lead',sources:{}});
  const row=(await abilities.get('scripts.list').run(lead,{q:'转写收口'})).rows.find(item=>item.id===id);
  assert.equal(row.final_unconfirmed,true);
  assert.match(row.status_note,/入库时按旧规矩记为定稿，没有人在管理台确认/);
  assert.equal(Object.hasOwn(row,'final_by'),false,'the account stays out of the list');
  assert.equal((await abilities.get('scripts.read').run(lead,{id})).script.final_unconfirmed,true);
  // Taking it back out works although nobody finalized it; a script that is not final says so.
  const plan=await abilities.get('scripts.unfinal').plan(lead,{id});
  await abilities.get('scripts.unfinal').commit(lead,plan);
  assert.equal(state.prepare('SELECT status FROM scripts WHERE id=?').get(id).status,'checking');
  const after=(await abilities.get('scripts.list').run(lead,{q:'转写收口'})).rows.find(item=>item.id===id);
  assert.equal(after.final_unconfirmed,undefined);
  assert.match(after.status_note,/没有验收记录或放行条的记待查/);
  state.prepare("UPDATE scripts SET status='final',final_by=?,final_basis=? WHERE id=?").run('主编1','README.md「验收记录（主编1 实跑）」',id);
  const reviewed=(await abilities.get('scripts.list').run(lead,{q:'转写收口'})).rows.find(item=>item.id===id);
  assert.equal(reviewed.final_unconfirmed,undefined);
  assert.match(reviewed.status_note,/凭 README\.md「验收记录（主编1 实跑）」算定稿，复核：主编1/);
  state.prepare("UPDATE scripts SET status='checking',final_by=NULL,final_basis=NULL WHERE id=?").run(id);
  await assert.rejects(()=>abilities.get('scripts.unfinal').plan(lead,{id}),error=>error.code==='invalid'&&/不是定稿/.test(error.reason));
  await assert.rejects(()=>abilities.get('scripts.unfinal').plan(lead,{scriptId:id}),error=>error.code==='invalid'&&/参数 id/.test(error.reason));
 } finally{fixture.close();}
});

test('a final script with versions after the final one says so to Muse, and one without says nothing about it',async()=>{
 const fixture=await readFixture();
 try{
  const state=fixture.state();
  const {id}=seedScript(state,{title:'定稿过的剧'}),quiet=seedScript(state,{title:'没变过的剧'}).id;
  state.prepare("UPDATE scripts SET status='final',final_version=1,current_version=3 WHERE id=?").run(id);
  state.prepare("UPDATE scripts SET status='final',final_version=1 WHERE id=?").run(quiet);
  const lead=fixture.contextOfViewer('u2'),abilities=abilitiesFor({manage:false,readsScripts:true,role:'lead',sources:{}});
  const listed=(await abilities.get('scripts.list').run(lead,{q:'定稿过的剧'})).rows.find(row=>row.id===id);
  assert.equal(listed.versions_after_final,2);
  assert.equal(listed.final_version,1);
  assert.match(listed.status_note,/这本已经定稿（定稿的是第 1 版），之后又多了 2 个新版本；你的修改记成新版本，等复核/);
  assert.equal((await abilities.get('scripts.read').run(lead,{id})).script.versions_after_final,2);
  const calm=(await abilities.get('scripts.list').run(lead,{q:'没变过的剧'})).rows.find(row=>row.id===quiet);
  assert.deepEqual([calm.versions_after_final,calm.status_note],[undefined,undefined]);
 } finally{fixture.close();}
});

test('scripts.list takes a page size and a brief form that keeps what picks a script out',async()=>{
 const fixture=await readFixture();
 try{
  const state=fixture.state();
  for(const title of ['一号剧','二号剧','三号剧'])seedScript(state,{title});
  const claimer=fixture.contextOfViewer('u3');
  const abilities=abilitiesFor({manage:false,readsScripts:true,role:'member',sources:{}});
  const held=seedScript(state,{title:'有人做的剧'}).id;
  await abilities.get('scripts.claim').commit(claimer,await abilities.get('scripts.claim').plan(claimer,{id:held}));
  const page=await abilities.get('scripts.list').run(claimer,{limit:2,brief:true});
  assert.equal(page.rows.length,2);
  assert.ok(page.total>=4&&page.next==='2');
  for(const row of page.rows)assert.deepEqual(Object.keys(row).sort(),['episodes','hold','id','kind','reserve','state','status','title']);
  const mine=(await abilities.get('scripts.list').run(claimer,{brief:true,q:'有人做'})).rows;
  assert.equal(mine.length,1);
  assert.match(mine[0].hold.who,/ · Muse$/);
  assert.deepEqual(Object.keys(mine[0].hold).sort(),['groupName','who']);
  const full=(await abilities.get('scripts.list').run(claimer,{q:'有人做'})).rows[0];
  assert.equal(full.hold.account,'u3');
  assert.equal(Object.hasOwn(full.hold,'nextStep'),false);
 } finally{fixture.close();}
});

test('daily edits ask no card, while deleting, dropping a tag and the data station still do',async()=>{
 const data={settings:async()=>({}),saveSettings:async()=>({}),collect:async()=>({}),topic:async()=>({})};
 const admin=abilitiesFor({manage:true,readsScripts:true,role:'owner',sources:{data},buildCandidates:async()=>({day:'2026-12-07',rows:0,gaps:[]})});
 const confirmOf=name=>shown(admin.get(name)).confirm;
 const daily=['scripts.claim','scripts.release','scripts.task','scripts.assign','scripts.shelve','scripts.finalize','scripts.unfinal','scripts.save','scripts.lineage',
  'tasks.candidates.start','tasks.candidates.build','tasks.create','tasks.edit','tasks.again','tasks.tags','tasks.undo','tasks.restore','feedback.handle','feedback.archive',
  'assets.library.add','assets.library.edit','assets.library.remove','assets.library.restore','assets.library.undo','data.reserve.add','data.reserve.remove','projects.add','projects.edit','projects.undo'];
 for(const name of daily){
  assert.equal(confirmOf(name),'none',name);
  assert.match(admin.get(name).summary,/不弹卡/,`${name} tells Muse it asks no card`);
 }
 // The two lists cover every change, including actions that need no confirmation.
 const changes=[...admin.values()].filter(item=>item.kind==='change'&&item.available!==false);
 const named=items=>items.map(item=>item.name).sort();
 assert.deepEqual(named(changes.filter(item=>item.card===true)),['assets.library.import.apply','data.collect','data.settings','data.topic','scripts.categories.apply','tasks.delete','tasks.tags.drop']);
 assert.deepEqual(named(changes.filter(item=>item.card!==true)),[...daily].sort());
 for(const name of ['assets.library.import.apply','data.collect','data.settings','data.topic','scripts.categories.apply','tasks.delete','tasks.tags.drop'])assert.equal(confirmOf(name),'card',name);
 // 撤回 and 恢复 tell Muse to look for someone else's newer change first.
 for(const name of ['tasks.undo','tasks.restore'])assert.match(admin.get(name).summary,/恢复前先看有没有别人更新的改动，有就先问/,name);
 // Dropping a tag is a deletion: tasks.tags refuses it, tasks.tags.drop plans it, and both keep the page's tag checks.
 await assert.rejects(()=>admin.get('tasks.tags').plan({},{action:'drop',id:3}),error=>error.code==='invalid');
 const dropped=await admin.get('tasks.tags.drop').plan({},{id:3,to:4,action:'rename'});
 assert.deepEqual([dropped.do,dropped.action,dropped.id,dropped.to],['tasks.tags.drop','drop',3,4]);
 assert.match(dropped.card,/删掉标签：3/);
 await assert.rejects(()=>admin.get('tasks.tags.drop').plan({},{to:4}),error=>error.code==='invalid');
 const renamed=await admin.get('tasks.tags').plan({},{action:'rename',id:3,name:'古装'});
 assert.deepEqual([renamed.do,renamed.action],['tasks.tags','rename']);
});

test('a project is read by the pages\' department rule: its maker\'s department sees it, someone outside sees nothing',async()=>{
 const fixture=await readFixture();
 try{
  const list=role=>abilitiesFor({manage:false,readsScripts:true,role,sources:{}});
  const names=async(id,role)=>(await list(role).get('projects.list').run(fixture.contextOfViewer(id),{})).projects.map(project=>project.name);
  assert.deepEqual(await names('u3','member'),['proj-a']);
  assert.deepEqual(await names('u2','lead'),['proj-a']);
  assert.deepEqual(await names('u4','member'),[]);
  const own=fixture.contextOfViewer('u3');
  const [project]=(await list('member').get('projects.list').run(own,{})).projects;
  assert.equal((await list('member').get('projects.list').run(own,{stage:project.stage})).projects.length,1);
  assert.equal((await list('member').get('projects.list').run(own,{stage:project.stage+1})).projects.length,0);
  assert.deepEqual((await list('member').get('projects.list').run(own,{q:' '+project.name+' '})).projects.map(item=>item.name),[project.name],'the same search as the page');
  assert.equal((await list('member').get('projects.list').run(own,{q:project.name+' 没有这个词'})).projects.length,0);
  // 建于 as on the page: one day, or from one day to another.
  assert.match(project.created,/^\d{4}-\d{2}-\d{2}$/,'each project says the day it was made');
  assert.deepEqual((await list('member').get('projects.list').run(own,{from:project.created})).projects.map(item=>item.name),[project.name]);
  assert.equal((await list('member').get('projects.list').run(own,{from:'2020-01-01',to:'2020-01-31'})).projects.length,0);
  assert.equal((await list('member').get('projects.detail').run(own,{name:'proj-a'})).name,'proj-a');
  assert.ok(Array.isArray((await list('member').get('assets.list').run(own,{})).projects));
  await assert.rejects(()=>list('member').get('projects.detail').run(fixture.contextOfViewer('u4'),{name:'proj-a'}),error=>error.code==='not_found');
  // The asset page of one project answers with the same rule: each picture's maker, cost and prompt.
  const assets=await list('member').get('assets.project').run(own,{name:'proj-a'});
  assert.equal(assets.name,'proj-a');
  // The same picture the page's asset tab lists, under the same rule: it is the maker's department's project.
  assert.equal(assets.counts.assets,1);
  assert.deepEqual(assets.assets.map(item=>item.account),['u3']);
  assert.equal(assets.assets[0].name,'丙');
  assert.equal(assets.assets[0].fen,100);
  await assert.rejects(()=>list('member').get('assets.project').run(fixture.contextOfViewer('u4'),{name:'proj-a'}),error=>error.code==='not_found');
 } finally{fixture.close();}
});

test('Muse reads the 储备栏 the page shows, and 管理员 and 组长 have it put a drama in and take it out',async()=>{
 const fixture=await readFixture();
 try{
  const summary={stock:5,addedToday:1,active:1,queued:2,failures:0};
  const data={hits:async()=>({summary,total:2,items:[{work:{id:'hongguo:1',title:'盛夏芬德拉',tags:['AI剧']},evaluation:null,job:{state:'transcribing'},script:null},
   {work:{id:'hongguo:2',title:'另一部',tags:['漫剧']},evaluation:null,job:{state:'queued'},script:null}]})};
  const owner={...fixture.contextOfViewer('u0'),sources:{data}},member={...fixture.contextOfViewer('u3'),sources:{data}};
  const admin=abilitiesFor({manage:true,readsScripts:true,role:'owner',sources:{data}});
  const plain=abilitiesFor({manage:false,readsScripts:true,role:'member',sources:{data}});
  const read=await plain.get('data.reserve').run(member,{filter:'queued'});
  assert.deepEqual([read.summary,read.total,read.page,read.filter],[summary,1,1,'queued']);
  assert.deepEqual(read.items.map(item=>[item.work.id,item.category,item.platforms]),[['hongguo:2','manju',['hongguo']]]);
  assert.deepEqual((await plain.get('data.reserve').run(member,{category:'AI 剧'})).items.map(item=>item.work.title),['盛夏芬德拉']);
  await assert.rejects(()=>plain.get('data.reserve.add').plan(member,{title:'想要的剧',platform:'fanqie'}),error=>error.code==='forbidden');
  await assert.rejects(()=>admin.get('data.reserve.add').plan(owner,{title:'想要的剧',platform:'shell'}),error=>error.code==='invalid');
  assert.equal(shown(admin.get('data.reserve.add')).confirm,'none','daily edits ask no card');
  await admin.get('data.reserve.add').commit(owner,await admin.get('data.reserve.add').plan(owner,{title:'想要的剧',platform:'fanqie'}));
  const picked=(await admin.get('data.reserve').run(owner,{platform:'fanqie'})).items;
  assert.deepEqual(picked.map(item=>[item.work.title,item.pick.viaMuse]),[['想要的剧',true]]);
  await admin.get('data.reserve.remove').commit(owner,await admin.get('data.reserve.remove').plan(owner,{title:'想要的剧'}));
  assert.equal((await admin.get('data.reserve').run(owner,{platform:'fanqie'})).total,0);
  await assert.rejects(()=>admin.get('data.reserve.remove').plan(owner,{work:'hongguo:1'}),error=>error.code==='not_found','a drama the station selected is not taken out');
  // Without the station connected, none of them is offered.
  assert.equal(abilitiesFor({manage:false,readsScripts:true,role:'member',sources:{}}).has('data.reserve'),false);
 } finally{fixture.close();}
});

// Every ability the shipped console offers: all three sources connected, an owner's reach.
const allAbilities=()=>abilitiesFor({manage:true,readsScripts:true,role:'owner',
 sources:{connectors:{},computers:{},data:{},characters:{}}});// Every page, form and JSON route server.mjs and answers.mjs answer, from their own source text.
function consoleRoutes(){
 const read=name=>readFileSync(new URL('./'+name,import.meta.url),'utf8');
 const routes=new Set();
 for(const match of read('server.mjs').matchAll(/path==='([^']+)'/gu))routes.add(match[1]);
 // The retired monthly quota entries keep their paths and answer 410, so they are still routes the console owns.
 const retired=/const RETIRED_QUOTA_WRITES=new Set\(\[([^\]]*)\]\)/u.exec(read('server.mjs'))?.[1]??'';
 for(const match of retired.matchAll(/'([^']+)'/gu))routes.add(match[1]);
 // The JSON answers are written as `name(ctx)`, `'name'(ctx)` or `name:ctx=>…` at one space of indent.
 const answers=read('answers.mjs').split('export const answers={')[1]?.split('\n};')[0]??'';
 for(const line of answers.split('\n')){
  const match=/^ (?:'([a-z-]+(?:\/[a-z-]+)*)'|(?:async )?([a-z]+)(?:\(|:))/u.exec(line);
  if(match&&match[1]!=='async')routes.add('/api/'+(match[1]??match[2]));
 }
 routes.add('/api/muse/abilities');routes.add('/api/muse/prepare');routes.add('/api/muse/commit');
 return [...routes].sort();
}

test('changes to the reserve are Muse abilities under the page rule: administrators collect and set, every member names a topic',async()=>{
 const fixture=await readFixture();
 try{
  const calls=[];
  const data={
   settings:async()=>({intervalHours:6}),
   saveSettings:async(viewer,settings,context)=>{calls.push(['settings',viewer.account,settings,context.origin]);return settings;},
   collect:async(viewer,platform)=>{calls.push(['collect',viewer.account,platform]);return {started:true};},
   topic:async(viewer,topic)=>{calls.push(['topic',viewer.account,topic]);return {state:'pass',topicName:'盛夏芬德拉',viewCount:31000000};},
  };
  const owner={...fixture.contextOfViewer('u0'),sources:{data}},member={...fixture.contextOfViewer('u3'),sources:{data}};
  const admin=abilitiesFor({manage:true,readsScripts:true,role:'owner',sources:{data}});
  const plain=abilitiesFor({manage:false,readsScripts:true,role:'member',sources:{data}});
  for(const name of ['data.settings','data.collect','data.topic'])assert.equal(shown(admin.get(name)).confirm,'card',name);
  // Selection runs were dropped with the automatic selection workflow (owner, 11-30 16:28): editors choose in their group.
  assert.equal(admin.has('data.select'),false);
  // The interval: the card says what it is and what it becomes; the change is logged as the page logs it.
  const interval=await admin.get('data.settings').plan(owner,{hours:2});
  assert.match(interval.card,/每 6 小时 → 每 2 小时/);
  await admin.get('data.settings').commit(owner,interval);
  await assert.rejects(()=>admin.get('data.settings').plan(owner,{hours:0}),error=>error.code==='invalid');
  const collect=await admin.get('data.collect').plan(owner,{platform:'fanqie'});
  assert.match(collect.card,/番茄小说/);
  await admin.get('data.collect').commit(owner,collect);
  const logged=fixture.state().prepare("SELECT actor,kind,subject,after FROM changes WHERE kind LIKE 'data-%' ORDER BY rowid").all().map(row=>({...row}));
  assert.deepEqual(logged,[{actor:'u0',kind:'data-settings',subject:null,after:'{"intervalHours":2}'},{actor:'u0',kind:'data-collect',subject:'fanqie',after:null}]);
  // A member is refused what only an administrator may do on the page, before anything reaches the station.
  for(const [name,args] of [['data.settings',{hours:2}],['data.collect',{platform:'hongguo'}]]){
   await assert.rejects(()=>plain.get(name).plan(member,args),error=>error.code==='forbidden',name);
  }
  // Every member may name a reserve drama's Douyin topic, as on the station's board.
  const topic=await plain.get('data.topic').plan(member,{id:'hongguo:7550544718799588376',hashtag:'1234567'});
  assert.match(topic.card,/hongguo:7550544718799588376/);
  assert.equal((await plain.get('data.topic').commit(member,topic)).check.viewCount,31000000);
  await assert.rejects(()=>plain.get('data.topic').plan(member,{id:'fanqie:1',hashtag:'1'}),error=>error.code==='invalid');
  // A refusal from the station is kept as the ability's own failure.
  data.collect=async()=>{throw new SourceError('forbidden',403,null);};
  await assert.rejects(()=>admin.get('data.collect').commit(owner,collect),error=>error.code==='forbidden');
  assert.deepEqual(calls.map(call=>call.slice(0,2)),[['settings','u0'],['collect','u0'],['topic','u3']]);
  assert.equal(calls[0][3],PUBLIC);
 } finally{fixture.close();}
});


test('shortdramas ability reads only the chosen stored snapshot and preserves exam visibility',async()=>{
 const fixture=await readFixture();
 try{
  const calls=[],at='2026-12-13T06:00:00.000Z';let mode='ok';
  const row=(rank,title)=>({id:String(rank),rank,title,genreType:1,metricType:'热度',metricValue:10,changeType:null,changeAmount:null,previousRank:rank===1?null:1,description:'不向模型输出'});
  const data={shortdramasSnapshot:async(viewer,query)=>{
   calls.push({viewer,query});
   if(mode==='none')return {state:'not-synced',...query};
   if(mode==='old')throw new SourceError('incompatible',404);
   return {state:'ok',source:'短剧创作者中心',sourceUrl:'https://www.shortdramas.com/',board:query.board,period:query.date??'2026-12-13',previousPeriod:'2026-12-11',
    observedAt:at,cachedAt:at,fromCache:true,stale:true,returned:2,requested:100,offset:query.offset,items:[row(1,'考题剧'),{...row(2,'其他合成剧'),...mode==='ambiguous'?{previousRank:null,previousRankAmbiguous:true}:{}}]};
  }};
  const owner={...fixture.contextOfViewer('u0'),sources:{data}};
  addExam(owner,{category:'exam',hide:'script',names:'考题剧',works:''});
  const member={...fixture.contextOfViewer('u3'),sources:{data}},abilities=abilitiesFor({manage:false,readsScripts:true,role:'member',sources:{data}});
  const ability=abilities.get('data.shortdramas');
  assert.equal(ability.kind,'read');assert.equal(abilities.has('data.shortdramas.sync'),false);
  const first=await ability.run(member,{});
  assert.deepEqual(calls[0].query,{board:'hongguo_hot',offset:0,limit:10});assert.equal(calls[0].viewer.account,'u3');
  assert.equal(first.stale,true);assert.deepEqual(first.items.map(item=>item.title),['其他合成剧']);
  assert.equal(first.period,'2026-12-13');assert.equal(first.previousPeriod,'2026-12-11');assert.equal(first.items[0].previousRank,1);
  assert.equal((await ability.run(member,{date:'2026-12-11'})).period,'2026-12-11');assert.deepEqual(calls.at(-1).query,{board:'hongguo_hot',offset:0,limit:10,date:'2026-12-11'});
  for(const date of ['2026-12-1','20261211',11]){const count=calls.length;await assert.rejects(()=>ability.run(member,{date}),error=>error.code==='invalid');assert.equal(calls.length,count);}
  assert.doesNotMatch(JSON.stringify(first),/不向模型输出/);
  await ability.run(member,{board:'douyin_hot',offset:25,limit:25});
  assert.deepEqual(calls.at(-1).query,{board:'douyin_hot',offset:25,limit:25});
  const before=calls.length;await assert.rejects(()=>ability.run(member,{limit:26}),error=>error.code==='invalid');assert.equal(calls.length,before);
  mode='ambiguous';
  const [ambiguous]=(await ability.run(member,{})).items;
  assert.deepEqual([ambiguous.rank,ambiguous.previousRank,ambiguous.previousRankAmbiguous],[2,null,true]);
  mode='none';assert.equal((await ability.run(member,{})).state,'not-synced');
  mode='old';await assert.rejects(()=>ability.run(member,{}),error=>error.code==='unavailable'&&error.reason==='数据站版本不兼容');
 }finally{fixture.close();}
});

test('data.adx reads the last complete ADX board, and an outside agent reading it through the private socket gets the same answer',async()=>{
 const fixture=await readFixture();
 try{
  const entry=(rank,title,heat)=>({rank,sourceId:'adx-'+rank,title,sourceMetrics:{consumeNum:heat,totalConsumeNum:null},materialCount:3,tags:['都市']});
  let latest={schema:1,source:'ADX',board:'短剧热力榜',sourceUrl:'https://example.invalid/',boardDate:'2026-12-15',observedAt:'2026-12-15T03:00:00.000Z',
   coverage:{total:3,pagesRead:1,partial:false},entries:[entry(1,'考题剧','2w'),entry(2,'合成甲','1.5w'),entry(3,'合成乙',null)]};
  const attempt={status:'failed',reason:'vpn-auth',finishedAt:'2026-12-16T15:05:35.000Z'},asked=[];
  const data={adxBoard:async viewer=>{asked.push(viewer.account);return {configured:true,lastAttempt:attempt,latest};}};
  const now=Date.parse('2026-12-16T16:30:00.000Z');
  addExam({...fixture.contextOfViewer('u0'),sources:{data}},{category:'exam',hide:'script',names:'考题剧',works:''});
  const member={...fixture.contextOfViewer('u3'),now},adx=abilitiesFor({manage:false,readsScripts:true,role:'member',sources:{data}}).get('data.adx');
  const first=await adx.run(member,{});
  assert.deepEqual(first.works.map(work=>work.title),['合成甲','合成乙']);
  assert.equal(first.works[1].heat,undefined);assert.equal(first.date,'2026-12-15');assert.equal(first.daysOld,2);assert.equal(first.covered,3);
  assert.equal(first.lastCollection.state,'failed');assert.match(first.lastCollection.reason,/VPN/);
  assert.doesNotMatch(JSON.stringify(first),/adx-\d|materialCount/);
  assert.deepEqual((await adx.run(member,{q:'乙'})).works.map(work=>work.title),['合成乙']);
  await assert.rejects(()=>adx.run(member,{limit:51}),error=>error.code==='invalid');
  // The private socket route runs the same ability over the station; the agent's answer equals Muse's.
  const {createStationMcpHandler}=await import('./station-mcp-handler.mjs');
  const fetch=async(url,init)=>{
   const path=new URL(url).pathname,body=path==='/api/health'?{app:'muse-data-web',mode:'server',auth:'console'}
    :path==='/api/adx/board'?(asked.push(init.headers['x-muse-console-account']),{configured:true,lastAttempt:attempt,latest}):null;
   return {status:body?200:404,json:async()=>body,text:async()=>JSON.stringify(body)};
  };
  const handler=await createStationMcpHandler({socketPath:'/offline/data.sock',fetch,
   resolveAuthorizedContext:async id=>id==='u3'?{...fixture.contextOfViewer('u3'),now}:null});
  const post=async(url,input)=>{
   const req={method:'POST',url,headers:{'content-type':'application/json'},async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(input));}};
   const res={destroyed:false,writeHead(status){this.status=status;},end(text){this.value=JSON.parse(text);}};
   await handler(req,res);return res;
  };
  const envelope={version:1,account:'u3',connection:'0123456789ab',username:'丙'};
  const viaAgent=await post('/v1/station/board',{...envelope,tool:'adx',args:{}});
  assert.equal(viaAgent.status,200,JSON.stringify(viaAgent.value));
  assert.deepEqual(viaAgent.value.result,first);assert.equal(asked.at(-1),'u3');
  assert.equal((await post('/v1/station/board',{...envelope,tool:'adx',args:{limit:51}})).value.code,'invalid_request');
  for(const [tool,args] of [['adx',{date:'2026-02-29'}],['adxThemes',{windowDays:14}],['adxThemes',{page:0}],
   ['adxThemes',{account:'u0'}],['adxThemeWorks',{}],['adxThemeWorks',{topicId:'family',direction:'hit'}]]){
   assert.equal((await post('/v1/station/board',{...envelope,tool,args})).value.code,'invalid_request');
  }
  assert.equal((await post('/v1/station/board',{...envelope,tool:'shortdramas',args:{board:'other'}})).value.code,'invalid_request');
  assert.equal((await post('/v1/station/board',{...envelope,tool:'shortdramas',args:{date:'2026-12-1'}})).value.code,'invalid_request');
  assert.equal((await post('/v1/station/board',{...envelope,tool:'reserve',args:{}})).status,404);
  assert.equal((await post('/v1/station/board',{...envelope,account:'u4',tool:'adx',args:{}})).status,503);
  latest=null;
  assert.deepEqual((await adx.run(member,{})).works,[]);
 }finally{fixture.close();}
});

test('ADX topics keep dates, evidence and raw units without showing held titles or private fields',async()=>{
 const fixture=await readFixture();
 try{
  const summary=JSON.parse(readFileSync(new URL('./test/adx-themes-summary.synthetic.json',import.meta.url),'utf8'));
  const works=JSON.parse(readFileSync(new URL('./test/adx-themes-works.synthetic.json',import.meta.url),'utf8'));
  const seen=[];
  const data={adxThemes:async(viewer,args)=>{seen.push([viewer.account,args]);return summary;},
   adxThemeWorks:async(viewer,args)=>{seen.push([viewer.account,args]);return works;}};
  const member=fixture.contextOfViewer('u3');
  const abilities=abilitiesFor({role:'member',sources:{data}}),themes=abilities.get('data.adx.themes'),items=abilities.get('data.adx.works');
  const last=summary.themes[0].series.at(-1);
  last.heat.unitTotals=[{unit:'w',value:'9.20',validSamples:1,internal:'private'}];
  last.leader.internal='private';works.items[0].sourceMetrics.internal='private';
  summary.coverage.days[0].internal='private';works.items[0].appearances[0].internal='private';
  summary.topic={id:'unknown-field'};
  const page=await themes.run(member,{}),id=page.themes[0].id;
  assert.deepEqual(page.themes[0].series.at(-1).heat.unitTotals,[{unit:'w',value:'9.20',validSamples:1}]);
  assert.equal(page.themes[0].series[0].heat.validSamples,null);
  const detail=await items.run(member,{topicId:id,endDate:page.endDate});
  assert.equal(detail.items[0].sourceId,'9007199254740995');
  assert.equal(detail.items[0].sourceMetrics.consumeNum,'1.2万');
  assert.doesNotMatch(JSON.stringify([page,detail]),/private|unknown-field/);
  assert.deepEqual(seen,[['u3',{windowDays:7,page:1,limit:5}],['u3',{topicId:'family',windowDays:7,page:1,limit:5,endDate:'2026-12-15'}]]);
  await assert.rejects(themes.run(member,{windowDays:8}),{code:'invalid'});
  await assert.rejects(items.run(member,{topicId:'../'}),{code:'invalid'});
  assert.equal(seen.length,2);
  addExam({...fixture.contextOfViewer('u0'),sources:{data}},{category:'exam',hide:'script',names:'合成示例甲',works:''});
  const after=fixture.contextOfViewer('u3');
  assert.equal((await themes.run(after,{})).themes[0].series.at(-1).leader,null);
  assert.deepEqual((await items.run(after,{topicId:id})).items,[]);
  data.adxThemes=async()=>null;
  await assert.rejects(themes.run(after,{}),{code:'unavailable'});
 }finally{fixture.close();}
});

test('the data station reads leave out a drama the 对照考试名单 holds by name or work id, except to a grading Bot',async()=>{
 const fixture=await readFixture();
 try{
  const works=[{id:'hongguo:1',title:'考题剧',tags:[]},{id:'hongguo:2',title:'按编号压着',tags:[]},{id:'hongguo:3',title:'别的剧',tags:[]}];
  const data={
   boards:async()=>({platform:'hongguo',board:'热播榜',boards:['热播榜'],view:{items:works.map((work,index)=>({position:index+1,work}))}}),
   hits:async()=>({summary:{},total:works.length,items:works.map(work=>({work,evaluation:null,job:{state:'queued'},script:null}))}),
   douyinLatest:async()=>({status:{},items:[{workId:'hongguo:2',gain:5},{workId:'hongguo:3',gain:1}]}),
   douyinDaily:async(viewer,{id})=>({workId:id,topicName:works.find(work=>work.id===id).title,points:[]}),
  };
  const owner={...fixture.contextOfViewer('u0'),sources:{data}};
  addExam(owner,{category:'exam',hide:'script',names:'考题剧',works:'hongguo:2'});
  const list=abilitiesFor({manage:true,readsScripts:true,role:'owner',sources:{data}});
  const seen=async ctx=>{
   const board=await list.get('data.boards').run(ctx,{});
   const reserve=await list.get('data.reserve').run(ctx,{});
   const daily=await list.get('data.douyin').run(ctx,{});
   return {board:board.items.map(item=>item.work.id),whole:board.view.items.map(item=>item.work.id),
    reserve:[reserve.total,...reserve.items.map(item=>item.work.id).sort()],daily:daily.items.map(item=>item.workId)};
  };
  assert.deepEqual(await seen(owner),{board:['hongguo:3'],whole:['hongguo:3'],reserve:[1,'hongguo:3'],daily:['hongguo:3']});
  for(const id of ['hongguo:1','hongguo:2'])await assert.rejects(()=>list.get('data.douyin').run(owner,{id}),error=>error.code==='not_found',id);
  assert.equal((await list.get('data.douyin').run(owner,{id:'hongguo:3'})).id,'hongguo:3');
  addGrader(owner,{bot:'bot-grader'});
  const all=works.map(work=>work.id);
  assert.deepEqual(await seen({...owner,bot:'bot-grader'}),{board:all,whole:all,reserve:[3,...all],daily:['hongguo:2','hongguo:3']});
  assert.equal((await list.get('data.douyin').run({...owner,bot:'bot-grader'},{id:'hongguo:1'})).topic,'考题剧');
 } finally{fixture.close();}
});

test('data.douyin reads the newest day for every drama, gains first, or one drama day by day',async()=>{
 const fixture=await readFixture();
 try{
  const asked=[];
  const data={
   douyinLatest:async viewer=>{asked.push(['latest',viewer.account]);return {status:{paused:false},items:[
    {workId:'hongguo:1',day:'2026-11-30',viewCount:900,gain:10,rising:false},{workId:'hongguo:2',day:'2026-11-30',viewCount:5000,gain:300,rising:true},
    {workId:'hongguo:3',day:'2026-11-30',viewCount:null,gain:null,rising:false}]};},
   douyinDaily:async(viewer,query)=>{asked.push(['daily',viewer.account,query]);return query.id==='hongguo:2'?{workId:'hongguo:2',topicName:'盛夏',points:[{day:'2026-11-29',viewCount:4700,gain:null},{day:'2026-11-30',viewCount:5000,gain:300}]}:null;},
  };
  const ctx={...fixture.contextOfViewer('u3'),sources:{data}};
  const list=abilitiesFor({manage:false,readsScripts:true,role:'member',sources:{data}});
  const all=await list.get('data.douyin').run(ctx,{limit:2});
  assert.deepEqual(all.items.map(item=>item.workId),['hongguo:2','hongguo:1']);
  assert.equal(all.total,3);
  const one=await list.get('data.douyin').run(ctx,{id:'hongguo:2',days:7});
  assert.deepEqual([one.topic,one.days,one.points.length],['盛夏',7,2]);
  await assert.rejects(()=>list.get('data.douyin').run(ctx,{id:'hongguo:9'}),error=>error.code==='not_found');
  assert.deepEqual(asked.map(call=>call.slice(0,2)),[['latest','u3'],['daily','u3'],['daily','u3']]);
  // The station without a daily reader yet answers null: unavailable, not an empty list.
  data.douyinLatest=async()=>null;
  await assert.rejects(()=>list.get('data.douyin').run(ctx,{}),error=>error.code==='unavailable');
 } finally{fixture.close();}
});

test('a candidate is started into a task row once, by whoever may add rows, and the list is rebuilt only by an administrator',async()=>{
 const fixture=await readFixture();
 try{
  const db=fixture.state(),day='2026-11-30';
  db.prepare('INSERT INTO candidates(day,line,key,position,title,data_json) VALUES(?,?,?,?,?,?)').run(day,'A','c:42',1,'盛夏芬德拉',JSON.stringify({episodes:80}));
  const lead=fixture.contextOfViewer('u2'),nobody=fixture.contextOfViewer('u4');
  const lists=abilitiesFor({manage:false,readsScripts:true,role:'lead',sources:{}});
  await assert.rejects(()=>abilitiesFor({manage:false,readsScripts:true,role:'member',sources:{}})
   .get('tasks.candidates.start').plan(nobody,{day,key:'c:42'}),error=>error.code==='forbidden','someone in no group adds no row');
  // No card (owner 2026-12-01): the account's role decides, and the row's batch is what tasks.undo takes back.
  assert.equal(shown(lists.get('tasks.candidates.start')).confirm,'none');
  const plan=await lists.get('tasks.candidates.start').plan(lead,{day,key:'c:42'});
  assert.match(plan.card,/候选开工：盛夏芬德拉（A 线/);
  assert.match(plan.card,/剧集：80/);
  const row=await lists.get('tasks.candidates.start').commit(lead,plan);
  assert.ok(Number.isSafeInteger(row.batch));
  const taken=db.prepare('SELECT taken_by,task_id FROM candidates WHERE day=? AND key=?').get(day,'c:42');
  assert.deepEqual({...taken},{taken_by:'u2',task_id:Number(row.id)});
  assert.equal(db.prepare('SELECT title FROM tasks WHERE id=?').get(Number(row.id)).title,'盛夏芬德拉');
  // Started once: a second plan, or a commit raced by someone else, is a conflict, and no second row is made.
  await assert.rejects(()=>lists.get('tasks.candidates.start').plan(lead,{day,key:'c:42'}),error=>error.code==='conflict');
  const rows=db.prepare('SELECT COUNT(*) n FROM tasks').get().n;
  await assert.rejects(()=>lists.get('tasks.candidates.start').commit(lead,plan),error=>error.code==='conflict');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM tasks').get().n,rows);
  await assert.rejects(()=>lists.get('tasks.candidates.start').plan(lead,{day,key:'c:nope'}),error=>error.code==='not_found');
  // Rebuilding is the administrators' page button; without the server's build it is unavailable, not faked.
  let built=0;
  const owner=fixture.contextOfViewer('u0');
  const admin=abilitiesFor({manage:true,readsScripts:true,role:'owner',sources:{},buildCandidates:async()=>{built++;return {day,rows:12,gaps:['spend']};}});
  await assert.rejects(()=>lists.get('tasks.candidates.build').plan(lead,{}),error=>error.code==='forbidden');
  const rebuild=await admin.get('tasks.candidates.build').plan(owner,{});
  assert.deepEqual(await admin.get('tasks.candidates.build').commit(owner,rebuild),{day,rows:12,gaps:['spend']});
  assert.equal(built,1);
  await assert.rejects(()=>abilitiesFor({manage:true,readsScripts:true,role:'owner',sources:{}}).get('tasks.candidates.build').plan(owner,{}),
   error=>error.code==='unavailable');
 } finally{fixture.close();}
});

test('a candidate can be started again after its task is undone',async()=>{
 const fixture=await readFixture();
 try{
  const db=fixture.state(),lead=fixture.contextOfViewer('u2'),day='2026-11-30',key='A:42';
  saveCandidates(db,{day,now:lead.now,gaps:[],rows:[{line:'A',key,title:'新剧',data:{episodes:80}}]});
  const list=abilitiesFor({manage:false,readsScripts:true,role:'lead',sources:{}});
  const start=list.get('tasks.candidates.start'),undo=list.get('tasks.undo');
  const args={day,key},candidate=()=>candidatesOf(db,{day}).lines.A[0];
  const first=await start.commit(lead,await start.plan(lead,args));
  assert.equal(candidate().taken?.task,first.id);

  const reversed=await undo.commit(lead,await undo.plan(lead,{batches:[first.batch]}));
  assert.equal(candidate().taken,null);
  await undo.commit(lead,await undo.plan(lead,{batches:[reversed.batch]}));
  assert.equal(candidate().taken?.task,first.id);

  await undo.commit(lead,await undo.plan(lead,{batches:[first.batch]}));
  const second=await start.commit(lead,await start.plan(lead,args));
  assert.notEqual(second.id,first.id);
  assert.equal(candidate().taken?.task,second.id);
  const live=db.prepare('SELECT id FROM tasks WHERE title=? AND deleted_at IS NULL').all('新剧');
  assert.deepEqual(live.map(row=>row.id),[second.id]);
 }finally{fixture.close();}
});

test('the table answers through the console context, not through a second permission rule',async()=>{
 const stub=inboxStub();await gatewayOf(stub);
 const app=await serve(stub);
 try{
  const ctx=contextOf({state:'signed-in',account:{id:'u1',name:'管理员'},gatewayAdmin:false,session:'s1'},
   {config:app.config,prices,gateway:null,records:()=>{throw Error('x');},state:app.state,org:app.org,secret:null,sources:{},now:Date.now});
  const manage=shown(abilitiesFor({manage:true,readsScripts:true}).get('feedback.handle'));
  const read=shown(abilitiesFor({manage:false,readsScripts:false}).get('feedback.list'));
  assert.equal(manage.confirm,'none');
  assert.equal(manage.asker,'owner');
  assert.equal(read.kind,'read');
  assert.equal(STATUS.conflict,409);
  assert.equal(ctx.scope.role,'admin');
 } finally{await app.close();stub.server.close();}
});

test('assets.characters reads the reference library only when it is connected, and gives image addresses',async()=>{
 assert.equal(abilitiesFor({manage:false,readsScripts:false,role:'member',sources:{}}).has('assets.characters'),false);
 const asked=[];
 const characters={page:async(collection,options)=>{asked.push([collection,options]);return {items:[{id:'a1',imageKey:'assets/reference/characters/stylized/urban/urban/a1/a1.png',style:'写实',category:null,era:[],gender:null,appearance:['长发'],tags:[]}],total:1,from:0,next:null,truncated:false};}};
 const list=abilitiesFor({manage:false,readsScripts:false,role:'member',sources:{characters}});
 const answer=await list.get('assets.characters').run({sources:{characters}},{collection:'urban',from:-3});
 assert.deepEqual(asked,[['urban',{from:0,limit:24}]]);
 assert.equal(answer.items[0].image,'https://muse.tos-cn-beijing.volces.com/assets/reference/characters/stylized/urban/urban/a1/a1.png');
 assert.equal(answer.total,1);
});

test('feedback.list and feedback.get name the writer and each handling step for Muse, with mobile numbers masked',async()=>{
 const fixture=await readFixture();
 try{
  const ctx=fixture.contextOfViewer('u2'),list=abilitiesFor({manage:false,readsScripts:false,role:'lead',sources:{}});
  const item={id:'a'.repeat(32),ownerId:'u3',username:'13812345678',history:[{at:'t',by:'13812345678',status:'new'}]};
  const read={...ctx,feedback:{list:async()=>({total:1,items:[item]}),get:async()=>item}};
  const listed=await list.get('feedback.list').run(read,{});
  assert.equal(listed.total,1);assert.equal(listed.items[0].who.name,'丙');assert.equal(listed.items[0].username,'138****5678');
  const one=await list.get('feedback.get').run(read,{id:item.id});
  assert.deepEqual([one.who.name,one.history[0].by,one.history[0].byName],['丙','138****5678','138****5678']);
  assert.ok(!JSON.stringify([listed,one]).includes('12345678'));
 }finally{fixture.close();}
});

test('feedback JSON keeps the names and masked identity fields after handle and archive',async()=>{
 const stub=inboxStub({scoped:true});await gatewayOf(stub);
 const app=await serve(stub);
 try{
  const item=entry({username:'acct+86 138-1234-5678',history:[{at:'2026-11-28T01:00:00.000Z',by:'acct+86 138-1234-5678',status:'new'},
   {at:'2026-11-28T01:30:00.000Z',by:'139-2345-6789',status:'reviewing'}]});
  stub.set(item);
  const get='muse/abilities/feedback.get?id='+item.id,list='muse/abilities/feedback.list';
  assert.equal((await app.call('tok-lead',list)).value.result.total,0);
  assert.equal((await app.call('tok-lead',get)).status,404);
  const own=(await app.call('tok-c',get)).value.result;
  const shown=answer=>{
   assert.equal(answer.who?.name,'员工');
   assert.equal(answer.username,'acct+86 138****5678');
   assert.equal(answer.history[0].byName,'员工');
   assert.equal(answer.history[1].byName,'139****6789');
   assert.ok(!JSON.stringify(answer).includes('1234-5678'));
   assert.ok(!JSON.stringify(answer).includes('2345-6789'));
  };
  const post=(operation,body)=>app.call('tok-own','muse/'+operation,{method:'POST',body});
  const handle=await post('prepare',{ability:'feedback.handle',id:item.id,status:'resolved',reply:'已处理'});
  const handled=await post('commit',{token:handle.value.token});
  assert.equal(handled.status,200);
  shown(handled.value.result.item);
  const archive=await post('prepare',{ability:'feedback.archive',id:item.id,archived:true,revision:handled.value.result.item.revision});
  const archived=await post('commit',{token:archive.value.token});
  assert.equal(archived.status,200);
  shown(archived.value.result.item);
  shown(own);
  shown((await app.call('tok-own',list)).value.result.items[0]);
 }finally{await app.close();stub.server.close();}
});

test('Muse adds a project, changes it by names as one batch, and undoes it',async()=>{
 const fixture=await readFixture();
 try{
  const user=fixture.contextOfViewer('u2'),list=abilitiesFor({manage:false,readsScripts:true,role:'lead',sources:{}});
  await list.get('projects.add').commit(user,await list.get('projects.add').plan(user,{name:'新戏'}));
  const read=await list.get('projects.list').run(user,{});
  assert.ok(read.statuses.includes('审核中'));
  assert.equal(read.projects.find(project=>project.name==='新戏').table.version,1);
  assert.equal((await list.get('projects.detail').run(user,{name:'新戏'})).table.version,1,'a drama with no records yet is read from the table');
  const name=user.names.nameOf('u3');
  const plan=await list.get('projects.edit').plan(user,{rows:[{name:'新戏',version:1,fields:{status:'审核中',owner:name,members:[{name,role:'编辑'}],episodes:60}}]});
  assert.match(plan.card,/《新戏》进度：审核中/);
  const saved=await list.get('projects.edit').commit(user,plan);
  await assert.rejects(()=>list.get('projects.edit').commit(user,plan),error=>error.code==='conflict');
  const log=await list.get('projects.log').run(user,{name:'新戏'});
  assert.equal(log.entries[0].via,'muse');
  await list.get('projects.undo').commit(user,await list.get('projects.undo').plan(user,{batch:saved.batch}));
  const back=(await list.get('projects.list').run(user,{})).projects.find(project=>project.name==='新戏').table;
  assert.equal(back.status,null);
  assert.equal(back.owner,null);
  await assert.rejects(()=>list.get('projects.edit').plan(user,{rows:[{name:'新戏',version:3,fields:{status:'没有这个'}}]}),error=>error.code==='invalid');
 }finally{fixture.close();}
});
