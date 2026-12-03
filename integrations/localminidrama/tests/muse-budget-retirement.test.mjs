import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Module} from 'node:module';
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

test('the live budget hides retired prices and options, refuses new charges and preserves historical amounts',t=>{
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
 const db={exec:sql.exec.bind(sql),prepare:sql.prepare.bind(sql),transaction:fn=>({immediate(){
  sql.exec('BEGIN IMMEDIATE');
  try{const result=fn();sql.exec('COMMIT');return result;}catch(error){sql.exec('ROLLBACK');throw error;}
 }})};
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
  ['post','/muse/budget/entries/:id/reconcile',{expected_revision:2,operation_id:'new-invoice',amount_minor:55,
   source:'operator-confirmed-invoice',reference:'old receipt',final_invoice_confirmed:true},{id:pending.entry_id}],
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
});
