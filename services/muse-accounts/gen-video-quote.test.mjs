import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createGenRelay} from './gen-relay.mjs';
import {openGenStore} from './gen-store.mjs';

test('a video quote changed before submit leaves no hold or job, and a retry returns the accepted receipt',async t=>{
 const root=await mkdtemp(join(tmpdir(),'muse-video-quote-'));
 const store=await openGenStore(join(root,'generation.sqlite'));
 const holds=[],submitted=[];
 let fen=596;
 const relay=createGenRelay({
  store,pricing:{video:()=>({fen,basis:'价目表',state:'estimated'})},
  credit:{genHold:hold=>{holds.push(hold);return null;},genSettle(){}},
  tos:{host:'example.test'},
  jubian:{
   configured:()=>true,
   async submitVideo(input){submitted.push(input);return {taskId:'video-quote-test'};},
   async videoStatus(){return {state:'running'};},
  },
  limits:{closeWaitMs:1000},
 });
 const session={id:'acct',token:'synthetic'};
 const server=createServer((req,res)=>{void relay.handle(req,res,{path:req.url,session,currentSession:()=>session});});
 t.after(async()=>{
  await new Promise(resolve=>server.close(resolve));
  await relay.close();
  await rm(root,{recursive:true,force:true});
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const job={model:'doubao-seedance-2-0-260128',prompt:'一只橘猫',resolution:'480p',duration_sec:5,carded:true};
 const post=async(path,body)=>{
  const response=await fetch(origin+'/api/muse/gen/video'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  return {status:response.status,body:await response.json()};
 };
 const submit=expected=>post('',{...job,request_id:'quote-check',expected_quote_fen:expected});
 const shown=await post('/quote',job);
 assert.equal(shown.status,200);
 assert.equal(shown.body.fen,596);
 fen=640;

 const stale=await submit(shown.body.fen);
 assert.equal(stale.status,409);
 assert.equal(stale.body.code,'quote_changed');
 assert.equal((await submit(null)).status,409,'the earlier unpriced confirmation cannot accept a new price');
 assert.equal((await submit(-1)).status,400);
 assert.deepEqual(holds,[]);
 assert.equal(store.byRequest('acct','quote-check'),undefined);
 assert.deepEqual(submitted,[]);

 const accepted=await submit(fen);
 assert.equal(accepted.status,202);
 assert.deepEqual(holds.map(hold=>hold.quoteFen),[fen]);
 assert.equal(store.byRequest('acct','quote-check').quote_fen,fen);
 const repeated=await submit(shown.body.fen);
 assert.equal(repeated.status,202);
 assert.equal(repeated.body.job_id,accepted.body.job_id);
 assert.equal(holds.length,1);
});
