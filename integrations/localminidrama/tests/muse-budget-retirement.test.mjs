import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {Module} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

function load(name,overrides){
 const file=fileURLToPath(new URL('../extensions/'+name,import.meta.url)),module=new Module(file),require=module.require.bind(module);
 module.require=key=>Object.hasOwn(overrides,key)?overrides[key]:require(key);
 module._compile(readFileSync(file,'utf8'),file);
 return module.exports;
}
const profile=(id,provider,origin,currency='CNY')=>({id,service:'image',provider,origin,currency,model:id,reserve_minor:60,
 source:'operator-entered',effective_at:'2026-01-01T00:00:00.000Z',expires_at:'2099-01-01T00:00:00.000Z',estimate_kind:'per-dispatch-estimate'});

function connect(t,filename=':memory:'){
 const sql=new DatabaseSync(filename);t.after(()=>{if(sql.isOpen)sql.close();});
 const db={exec:sql.exec.bind(sql),prepare:sql.prepare.bind(sql),transaction:fn=>({immediate(){
  sql.exec('BEGIN IMMEDIATE');
  try{const result=fn();sql.exec('COMMIT');return result;}catch(error){sql.exec('ROLLBACK');throw error;}
 }})};
 return {sql,db};
}

test('the live budget hides retired prices and options, refuses new charges and preserves historical amounts',t=>{
 const {sql,db}=connect(t);
 sql.exec(`CREATE TABLE dramas(id INTEGER PRIMARY KEY,deleted_at TEXT);INSERT INTO dramas VALUES(1,NULL),(2,NULL),(3,NULL);
 CREATE TABLE ai_service_configs(id INTEGER PRIMARY KEY,name TEXT,service_type TEXT,provider TEXT,base_url TEXT,model TEXT,is_active INTEGER,deleted_at TEXT);
 INSERT INTO ai_service_configs VALUES(1,'Current','image','fixture','https://active.example/v1','current',1,NULL),
 (2,'Old host','image','openai','https://api.liblib.tv/v1','legacy-host',1,NULL),
 (3,'Old provider','image','LibTV-API','https://proxy.example/v1','legacy-provider',1,NULL);`);
 const budget=load('muse-budget.cjs',{'./museAdmission':{configureBudget(){}}});
 const old=profile('legacy','libtv-cli','https://api.liblib.tv','LTV'),current=profile('current','fixture','https://active.example');
 const cfg={muse_budget:{prices:[old,current,profile('legacy-rmb','openai','https://api.liblib.tv')]}};
 const limit=(currency,operation_id,expected_revision=0)=>({currency,operation_id,expected_revision,limit_minor:1000,
  allow_estimates:true,allow_task_envelopes:false});
 budget.updateProject(db,cfg,1,limit('LTV','old-limit'));
 budget.updateProject(db,cfg,2,limit('CNY','live-limit'));
 const spec={source:'libtv-cli',operation_id:'old-charge',request_sha256:'a'.repeat(64),project_id:1,
  service:old.service,provider:old.provider,origin:old.origin,model:old.model,quantity:1};
 const original=budget.reserve(db,cfg,spec);
 budget.outcome(db,cfg,'libtv-cli',original.operation_id,'completed');
 const entry=budget.ledger(db,cfg,1).items[0];
 budget.reconcile(db,cfg,entry.entry_id,{expected_revision:entry.revision,operation_id:'old-invoice',amount_minor:45,
  source:'operator-confirmed-invoice',reference:'test invoice',final_invoice_confirmed:true});
 const pending=budget.reserve(db,cfg,{...spec,operation_id:'other-invoice',request_sha256:'c'.repeat(64)});
 budget.outcome(db,cfg,'libtv-cli',pending.operation_id,'completed');
 const originalLedger=budget.ledger(db,cfg,1);

 budget.retireLibTv(db);
 const {register}=load('muse-budget-routes.cjs',{'../services/museBudget':budget});
 const routes=new Map(),router=Object.fromEntries(['get','put','post'].map(method=>[method,(path,handle)=>routes.set(method+' '+path,handle)]));
 register(router,db,cfg);
 const call=(method,path,body={},params={})=>{
  let status=200,response;
  routes.get(method+' '+path)({method:method.toUpperCase(),query:{},params,body:{database_id:budget.databaseId(db,cfg),...body}},
   {status(code){status=code;return this;},json(value){response=value;}});
  return {status,response};
 };
 const catalog=call('get','/muse/budget/catalog').response.data;
 assert.deepEqual(catalog.items.map(item=>item.id),['current']);
 assert.deepEqual(catalog.configs.map(item=>item.id),[1]);
 for(const [method,path,body,params] of [
  ['put','/muse/budget/projects/:id',limit('LTV','new-limit'),{id:'3'}],
  ['put','/muse/budget/projects/:id',limit('CNY','convert-old',1),{id:'1'}],
  ['put','/muse/budget/catalog/:id',{...old,currency:'CNY',operation_id:'new-price',expected_revision:0,operator_accepted:true},{id:old.id}],
  ['post','/muse/budget/quote',{...spec,project_id:2,provider:'openai'},{}],
 ]){
  const denied=call(method,path,body,params);
  assert.equal(denied.status,410);assert.equal(denied.response.error.code,'budget_channel_retired');
 }
 assert.throws(()=>budget.reserve(db,cfg,{...spec,operation_id:'new-bill',request_sha256:'b'.repeat(64)}),{code:'budget_channel_retired'});
 assert.equal(budget.reserve(db,cfg,spec).dispatch_allowed,false);
 budget.bindNative(db,cfg,'native-legacy','d'.repeat(64),'/images/generate',{drama_id:2});
 assert.throws(()=>budget.nativeTransport(db,cfg,'native-legacy','request-1','https://api.liblib.tv/v1/images',{model:'legacy-rmb'}),
  {code:'budget_channel_retired'});
 assert.equal(call('put','/muse/budget/projects/:id',limit('CNY','ordinary-update',1),{id:'2'}).status,200);
 assert.deepEqual(call('get','/muse/budget/projects/:id/entries',{}, {id:'1'}).response.data,originalLedger);
 assert.equal(originalLedger.project.settled_minor,45);
 const invoice={expected_revision:2,operation_id:'new-invoice',amount_minor:55,
  source:'operator-confirmed-invoice',reference:'old receipt',final_invoice_confirmed:true};
 const invoicePath='/muse/budget/entries/:id/reconcile',invoiceParams={id:pending.entry_id};
 const missingEvidence=call('post',invoicePath,{...invoice,reference:''},invoiceParams);
 assert.equal(missingEvidence.status,400);
 const settled=call('post',invoicePath,invoice,invoiceParams);
 assert.equal(settled.status,200,JSON.stringify(settled.response));
 assert.equal(settled.response.data.entry.settled_minor,55);
 assert.equal(settled.response.data.project.settled_minor,100);
 assert.deepEqual(call('post',invoicePath,invoice,invoiceParams),settled);
 assert.equal(call('post',invoicePath,{...invoice,amount_minor:56},invoiceParams).status,409);
});

test('only matched pre-dispatch failures release old holds, retaining the original reservation and release receipt',t=>{
 const directory=mkdtempSync(join(tmpdir(),'muse-budget-retirement-')),filename=join(directory,'drama.db');
 const {sql,db}=connect(t,filename);
 let reopenedSql;
 t.after(()=>{if(reopenedSql?.isOpen)reopenedSql.close();rmSync(directory,{recursive:true,force:true});});
 sql.exec("CREATE TABLE dramas(id INTEGER PRIMARY KEY,deleted_at TEXT);INSERT INTO dramas VALUES(1,NULL);"
  +"CREATE TABLE muse_libtv_tasks(operation_id TEXT PRIMARY KEY,request_sha256 TEXT,drama_id INTEGER,state TEXT,sent_message TEXT,references_json TEXT,operator_note TEXT);");
 const old=profile('old','libtv','https://im.liblib.tv'),current=profile('current','fixture','https://active.example');
 const cfg={muse_budget:{prices:[old,current],max_project_limit_minor:500}};
 const service=load('muse-budget.cjs',{});
 service.updateProject(db,cfg,1,{currency:'CNY',operation_id:'current-limit',expected_revision:0,limit_minor:500,
  allow_estimates:true,allow_task_envelopes:false});
 const add=(suffix,source,outcome,taskState,sent,{references='[]',matching=true,note=null}={})=>{
  const id='legacy-op-'+suffix,digest=suffix.repeat(64);
  const entry=service.reserve(db,cfg,{source,operation_id:id,request_sha256:digest,project_id:1,
   service:old.service,provider:old.provider,origin:old.origin,model:old.model,quantity:1});
  service.outcome(db,cfg,source,id,outcome);
  if(taskState)sql.prepare('INSERT INTO muse_libtv_tasks VALUES(?,?,?,?,?,?,?)').run(id,matching?digest:'0'.repeat(64),1,taskState,sent,references,note);
  return entry;
 };
 const safe=add('a','libtv','failed','preparation_failed',null);
 const uncertain=add('b','libtv','unknown','unknown','already sent');
 const conflicting=add('c','libtv','failed','preparation_failed','already sent');
 const cli=add('d','libtv-cli','failed',null,null);
 const uploads=add('e','libtv','failed','preparation_failed',null,{references:'[{"id":1}]'});
 const mismatched=add('f','libtv','failed','preparation_failed',null,{matching:false});
 const confirmed=add('1','libtv','unknown','operator_confirmed','already sent',{note:'saved operator confirmation'});
 const oldProject=service.readProject(db,cfg,1);
 assert.equal(oldProject.reserved_minor,420);
 sql.exec('DROP TABLE muse_budget_releases; UPDATE muse_budget_schema SET version=1');
 const migrated=load('muse-budget.cjs',{});
 migrated.retireLibTv(db,cfg);
 const first=migrated.ledger(db,cfg,1),released=first.items.find(entry=>entry.entry_id===safe.entry_id);
 assert.equal(first.project.database_id,oldProject.database_id);
 assert.equal(sql.prepare('SELECT version FROM muse_budget_schema').get().version,2);
 assert.equal(first.project.reserved_minor,360);
 assert.equal(first.project.settled_minor,0);
 assert.equal(released.reserved_minor,60);
 assert.equal(released.settled_minor,null);
 assert.deepEqual(released.release,{reason:'libtv_retired_before_dispatch',amount_minor:60,released_at:released.release.released_at});
 assert.equal(new Date(released.release.released_at).toISOString(),released.release.released_at);
 for(const entry of [uncertain,conflicting,cli,uploads,mismatched,confirmed])assert.equal(first.items.find(item=>item.entry_id===entry.entry_id).release,undefined);
 migrated.retireLibTv(db,cfg);
 assert.deepEqual(migrated.ledger(db,cfg,1),first);
 sql.close();
 const {db: reopened,sql: freshSql}=connect(t,filename);reopenedSql=freshSql;
 const restarted=load('muse-budget.cjs',{});
 restarted.retireLibTv(reopened,cfg);
 assert.deepEqual(restarted.ledger(reopened,cfg,1),first);
 const invoice={operation_id:'new-invoice',expected_revision:2,amount_minor:0,
  source:'operator-confirmed-invoice',reference:'fixture',final_invoice_confirmed:true};
 assert.throws(()=>restarted.reconcile(reopened,cfg,safe.entry_id,invoice),{code:'budget_reservation_released'});
 assert.throws(()=>restarted.reconcile(reopened,cfg,uncertain.entry_id,invoice),{code:'budget_outcome_unknown'});
 const recovered=first.items.find(item=>item.entry_id===confirmed.entry_id);
 assert.equal(recovered.operation_id,confirmed.operation_id);
 assert.equal(recovered.outcome,'operator-confirmed');
 const finalInvoice={...invoice,expected_revision:recovered.revision,amount_minor:15};
 const settlement=restarted.reconcile(reopened,cfg,recovered.entry_id,finalInvoice);
 assert.equal(settlement.entry.settled_minor,15);
 assert.equal(settlement.project.reserved_minor,300);
 assert.deepEqual(restarted.reconcile(reopened,cfg,recovered.entry_id,finalInvoice),settlement);
 assert.equal(restarted.reserve(reopened,cfg,{source:'libtv',operation_id:safe.operation_id,request_sha256:'a'.repeat(64),project_id:1,
   service:old.service,provider:old.provider,origin:old.origin,model:old.model,quantity:1}).dispatch_allowed,false);
});

test('retirement keeps the authorization and spending checks for native, TTS, and Fal',t=>{
 const {sql,db}=connect(t);
 sql.exec('CREATE TABLE dramas(id INTEGER PRIMARY KEY,deleted_at TEXT); INSERT INTO dramas VALUES(1,NULL),(2,NULL),(3,NULL)');
 const budget=load('muse-budget.cjs',{});
 const active=[
  ['native',profile('image','native-fixture','https://native.example')],
  ['tts',{...profile('voice','tts-fixture','https://tts.example'),service:'tts'}],
  ['fal',{...profile('upscale','fal','https://queue.fal.run'),service:'postproduction'}],
 ];
 const cfg={muse_budget:{prices:active.map(([,price])=>price)}};
 budget.retireLibTv(db,cfg);
 for(const [index,[source,price]] of active.entries()){
  const projectId=index+1;
  const spec={source,operation_id:source+'-operation-1',request_sha256:'a'.repeat(64),project_id:projectId,
   service:price.service,provider:price.provider,origin:price.origin,model:price.model,quantity:1};
  assert.throws(()=>budget.reserve(db,cfg,spec),{code:'budget_limit_required'});
  budget.updateProject(db,cfg,projectId,{currency:'CNY',operation_id:source+'-limit',expected_revision:0,
   limit_minor:60,allow_estimates:true,allow_task_envelopes:false});
  assert.throws(()=>budget.reserve(db,cfg,{...spec,model:'unpriced'}),{code:'budget_price_unknown'});
  assert.equal(budget.reserve(db,cfg,spec).dispatch_allowed,true);
  assert.throws(()=>budget.reserve(db,cfg,{...spec,operation_id:source+'-operation-2',request_sha256:'b'.repeat(64)}),{code:'budget_limit_exceeded'});
  assert.equal(budget.readProject(db,cfg,projectId).reserved_minor,60);
 }
});
