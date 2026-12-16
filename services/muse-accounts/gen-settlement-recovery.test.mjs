import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {DatabaseSync} from 'node:sqlite';
import {openGenStore} from './gen-store.mjs';
import {openCreditStore} from './credit-store.mjs';
import {createCredit} from './credit.mjs';
import {createGenRelay} from './gen-relay.mjs';
import {createJubianGen} from './jubian-gen.mjs';
import {openVideoProjectStore} from './video-projects-store.mjs';

test('a malformed supplier receipt leaves the job uncertain with the same hold before and after a ledger failure and restart',async t=>{
 const results=[];
 for(const interrupted of [false,true])await t.test(interrupted?'interrupted ledger write':'normal settlement',async child=>{
  const root=await mkdtemp(join(tmpdir(),'muse-final-generation-cost-'));
  const jobsFile=join(root,'jobs','jobs.sqlite'),ledgerFile=join(root,'credit','credit.sqlite'),projectsFile=join(root,'video','video.sqlite');
  const model='doubao-seedance-2-0-260128',accounts={ownerId:'owner',list:()=>[{id:'owner'},{id:'acct'}],get:id=>({id})};
  let relay,ledger,projects,injection,upstreamCalls=0;
  const settled=Promise.withResolvers();
  const jubian=createJubianGen({baseUrl:'https://fixture.invalid',key:()=>'synthetic',transport:async({url})=>{
   if(url.endsWith('/v1/models'))return {status:200,contentType:'application/json',requestId:'',body:Buffer.from(JSON.stringify({data:[{id:model}]}))};
   assert.ok(url.endsWith('/doubao/api/v3/contents/generations/tasks'));
   upstreamCalls++;
   return {status:200,contentType:'application/json',requestId:'synthetic-receipt',body:Buffer.from('{}')};
  }});
  const close=async()=>{await relay?.close();projects?.close();ledger?.close();};
  child.after(async()=>{injection?.close();await close();await rm(root,{recursive:true,force:true});});
  const open=async()=>{
   const store=await openGenStore(jobsFile);
   ledger=await openCreditStore(ledgerFile,{migrate:true,migrate:true});projects=await openVideoProjectStore(projectsFile);
   const credit=createCredit({store:ledger,mode:()=>'enforce',accounts});
   relay=createGenRelay({store,jubian,tos:{},pricing:{video:()=>({fen:200,state:'estimated'})},videoProjects:projects,
    credit:{...credit,genSettle(row,fields){try{return credit.genSettle(row,fields);}finally{settled.resolve();}}},limits:{tickMs:60000,closeWaitMs:100}});
   relay.start();return {credit,store};
  };
  const {credit,store}=await open();
  credit.transfer({actor:'owner',requestId:'fund',from:'company',to:'p:acct',fen:2000,via:'console'});
  const project=projects.createProject({owner:'acct',name:'隔离项目'}),episode=projects.createEpisode({project_id:project.id,number:1});
  const shot=projects.createShot({episode_id:episode.id,seconds:5,prompt:'隔离镜头'});
  if(interrupted){
   injection=new DatabaseSync(ledgerFile);
   injection.exec("CREATE TRIGGER fail_settlement BEFORE UPDATE ON charges WHEN OLD.state='held' AND NEW.state='estimated' BEGIN SELECT RAISE(ABORT,'fixture'); END");
  }
  const path='/api/muse/gen/video',requestId='malformed-receipt';
  const body={request_id:requestId,model,prompt:'隔离镜头',resolution:'480p',duration_sec:5,carded:true,
   clip:{project_id:project.id,episode_id:episode.id,shot_ids:[shot.id]}};
  const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{method:'POST',url:path,headers:{'content-type':'application/json'}});
  let status,receipt;
  await relay.handle(req,{writeHead(code){status=code;},end(value){receipt=JSON.parse(value);}},
   {path,session:{id:'acct',token:'synthetic'},currentSession:()=>({token:'synthetic'})});
  assert.equal(status,202);
  await settled.promise;
  const job=store.get(receipt.job_id);
  // A 200 answer without a task id does not show whether the supplier accepted the request, so the job stays uncertain and keeps its hold.
  assert.equal(job.status,'uncertain');assert.equal(job.error_kind,'uncertain');
  assert.equal(job.quote_fen,200);assert.match(job.cost_basis,/结果不确定，可能已扣费/);
  assert.equal(JSON.parse(job.attempts_json).at(-1).diagnostic.admission,'unknown');
  assert.equal(ledger.wallet('p:acct').held,2000000);
  if(injection){injection.exec('DROP TRIGGER fail_settlement');injection.close();injection=undefined;}
  await close();await open();
  const wallet=ledger.wallet('p:acct'),charge=ledger.charge('gen:acct:'+requestId),clip=projects.clipByJob(receipt.job_id);
  assert.equal(wallet.held,2000000);assert.equal(wallet.spent,0);
  assert.equal(charge.state,'held');assert.equal(charge.settledAt,null);
  assert.equal(clip.state,'uncertain');
  await close();await open();
  assert.deepEqual(ledger.wallet('p:acct'),wallet);
  assert.deepEqual(projects.clipByJob(receipt.job_id),clip);
  assert.equal(upstreamCalls,1);
  results.push({held:wallet.held,spent:wallet.spent,state:charge.state,clip:clip.state});
 });
 assert.deepEqual(results[0],results[1]);
});
