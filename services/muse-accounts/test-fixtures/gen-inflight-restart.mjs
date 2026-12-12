/** Real task/credit stores and the native interval callback, driven by Node's per-test mock interval clock. */
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {openGenStore} from '../gen-store.mjs';
import {createGenRelay} from '../gen-relay.mjs';
import {openCreditStore} from '../credit-store.mjs';
import {createCredit} from '../credit.mjs';

/**
 * @param {AbortSignal} signal Existing provider cancellation signal.
 * @returns {object} Abortable synthetic query with explicit completion controls.
 */
export function blockedQuery(signal){
 let resolve,reject;
 const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
 const abort=()=>reject(new DOMException('Synthetic query aborted','AbortError'));
 if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
 return {promise:promise.finally(()=>signal.removeEventListener('abort',abort)),resolve,reject};
}

/**
 * @param {import('node:test').TestContext} t Owner of the mock interval and private files.
 * @param {object} [options] Relay limits, provider query and optional synthetic output storage and pricing.
 * @returns {Promise<object>} Synthetic persisted originals, native clock pulses and read-only state.
 */
export async function inflightRestartFixture(t,{limits={},query=async()=>({state:'queued'}),tos={},videoCost}={}){
 const root=await mkdtemp(join(realpathSync(tmpdir()),'muse-inflight-restart-'));
 let store,ledger,credit,relay,epoch=0,time=Date.parse('2026-12-12T00:00:00Z'),maximum=0;
 const active=new Set(),calls=[],pulses=[],ids=[];
 const policy={pollTracked:5000,pollsInFlight:20,pollMs:1000,pollJitterMs:1,tickMs:1,closeWaitMs:1000,...limits};
 const accounts={ownerId:'owner',list:()=>[{id:'owner',username:'owner'},{id:'A',username:'A'}],get:id=>({id,username:id})};
 const close=async()=>{
  if(relay!==undefined){await relay.close();relay=undefined;store=undefined;}else store?.close();
  assert.equal(active.size,0,'fake queries have settled before their credit store is closed');
  ledger?.close();ledger=undefined;
 };
 t.after(async()=>{try{await close();}finally{t.mock.timers.reset();await rm(root,{recursive:true,force:true});}});
 t.mock.timers.enable({apis:['setInterval']});
 const now=()=>time;
 const open=async()=>{
  epoch++;
  store=await openGenStore(join(root,'jobs','jobs.sqlite'),{now});
  ledger=await openCreditStore(join(root,'credit','credit.sqlite'),{migrate:true,now});
  credit=createCredit({store:ledger,accounts,mode:()=>'enforce',now});
  relay=createGenRelay({store,credit,now,tos,pricing:{video:()=>({fen:1,capFen:1,basis:'synthetic',version:'fixture'}),videoCost},
   jubian:{configured:()=>true,listModels:async()=>new Set(['doubao-seedance-2-5-260628']),
    submitVideo:async()=>{throw Error('Never submit an already accepted original');},
    videoStatus:async(id,{signal})=>{
     const call={id,epoch,at:time};calls.push(call);active.add(call);maximum=Math.max(maximum,active.size);
     try{return await query({id,epoch,signal,at:time});}finally{active.delete(call);}
    }},limits:policy});
 };
 await open();
 credit.transfer({actor:'owner',requestId:'synthetic-funding',from:'company',to:'p:A',fen:10000,via:'console'});
 const seed=count=>{
  for(let i=1;i<=count;i++){
   const number=String(i).padStart(5,'0'),id='gj_'+i.toString(16).padStart(24,'0'),requestId='accepted-'+number,task='existing-'+number;
   const row={id,account_id:'A',request_id:requestId,params_hash:'synthetic-original',kind:'video',provider:'jubian',model:'doubao-seedance-2-5-260628',
    status:'running',upstream_task_id:task,quote_fen:1,cost_fen:1,cost_state:'estimated',carded:1,
    params_json:JSON.stringify({model:'doubao-seedance-2-5-260628',prompt:'synthetic-'+number,refs:[],duration_sec:5}),
    units_json:'{}',outputs_json:'[]',attempts_json:'[]',created_at:time-count+i,started_at:time-count+i};
   assert.equal(store.insert(row),true);
   assert.equal(credit.genHold({account:'A',requestId,kind:'video',model:row.model,quoteFen:1}),null);
   ids.push({id,task,requestId,params:row.params_json});
  }
 };
 const wait=async check=>{
  const until=Date.now()+30000;
  while(!check()){assert.ok(Date.now()<until,'native query callbacks reached their barrier');await new Promise(resolve=>setImmediate(resolve));}
 };
 const pulse=async(advance=0,{busy=0}={})=>{
  const before=calls.length,occupied=relay.status().polls.running;time+=advance;
  t.mock.timers.tick(policy.tickMs);
  await wait(()=>relay.status().polls.running===busy&&active.size===busy);
  const dispatched=calls.length-before;
  assert.ok(dispatched<=policy.pollsInFlight-occupied,'one native tick keeps the existing dispatch budget');
  assert.ok(maximum<=policy.pollsInFlight);
  pulses.push({epoch,at:time,dispatched,occupied,busy});
  return dispatched;
 };
 const request=async(method,path,body)=>{
  const req=Readable.from(body===undefined?[]:[Buffer.from(JSON.stringify(body))]);req.method=method;req.url=path;req.headers={'content-type':'application/json'};
  const session={id:'A',token:'synthetic-only'};let status,text;
  const res={headersSent:false,destroyed:false,writeHead(code){status=code;this.headersSent=true;},end(value){text=value;}};
  await relay.handle(req,res,{path,session,currentSession:()=>session});return {status,body:JSON.parse(text)};
 };
 return {root,ids,calls,pulses,seed,wait,pulse,request,start:()=>relay.start(),
  restart:async(next={})=>{await close();Object.assign(policy,next);await open();return relay.start();},
  get store(){return store;},get ledger(){return ledger;},get relay(){return relay;},get maximum(){return maximum;}};
}
