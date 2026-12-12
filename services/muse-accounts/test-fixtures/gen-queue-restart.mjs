/** Disk-backed queue restarts with native handlers and a provider substitute that waits until this fixture aborts it. */
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {pathToFileURL} from 'node:url';

/**
 * @param {import('node:test').TestContext} t Test owning the private files and abortable fake work.
 * @param {object} [options] Module directory for a pinned Git replay and explicit reduced queue limits.
 * @returns {Promise<object>} Real stores, handler calls, restart and synthetic request records.
 */
export async function queueRestartFixture(t,{moduleRoot=new URL('../',import.meta.url),limits={}}={}){
 const directory=moduleRoot instanceof URL?moduleRoot:pathToFileURL(moduleRoot+'/');
 const load=name=>import(new URL(name+'.mjs',directory));
 const [{openGenStore},{createGenRelay,DEFAULT_GEN_MODELS},{openCreditStore},{createCredit},{openVideoProjectStore},{JubianGenError}]=await Promise.all([
  load('gen-store'),load('gen-relay'),load('credit-store'),load('credit'),load('video-projects-store'),load('jubian-gen')]);
 const root=await mkdtemp(join(realpathSync(tmpdir()),'muse-mixed-queue-restart-'));
 let store,ledger,projects,credit,relay,time=1000,phase=0;
 const calls=[],polls=[],active=new Set(),receipts=[],bodies=new Map(),places=new Map(),pollWaiters=new Map();
 const accounts={ownerId:'owner',list:()=>['owner','A','B','C'].map(id=>({id,username:id})),get:id=>({id,username:id})};
 const imageModel=DEFAULT_GEN_MODELS.image.models[0].id,videoModel='doubao-seedance-2-5-260628';
 const now=()=>time;
 const close=async()=>{
  if(relay!==undefined){await relay.close();relay=undefined;store=undefined;}else store?.close();
  assert.equal(active.size,0,'all fake provider work has settled before closing the other stores');
  projects?.close();projects=undefined;ledger?.close();ledger=undefined;
 };
 t.after(async()=>{await close();await rm(root,{recursive:true,force:true});});
 const waiting=(kind,body,signal)=>new Promise((_resolve,reject)=>{
  const work={kind,prompt:body.prompt,phase};calls.push(work);active.add(work);
  const aborted=()=>{active.delete(work);reject(new JubianGenError('timeout'));};
  if(signal.aborted)aborted();else signal.addEventListener('abort',aborted,{once:true});
 });
 const open=async()=>{
  phase++;
  store=await openGenStore(join(root,'jobs','jobs.sqlite'),{now});
  ledger=await openCreditStore(join(root,'credit','credit.sqlite'),{migrate:true,now});
  projects=await openVideoProjectStore(join(root,'projects','projects.sqlite'),{now});
  credit=createCredit({store:ledger,accounts,mode:()=>'enforce',now});
  relay=createGenRelay({store,credit,videoProjects:projects,now,tos:{},
   pricing:{image:()=>({fen:20,basis:'synthetic',version:'fixture'}),video:()=>({fen:30,capFen:35,basis:'synthetic',version:'fixture'})},
   jubian:{configured:()=>true,listModels:async()=>new Set([...DEFAULT_GEN_MODELS.image.models,...DEFAULT_GEN_MODELS.video.models].map(model=>model.id)),
    images:async body=>waiting('image',body,body.signal),submitVideo:async body=>waiting('video',body,body.signal),
    videoStatus:async id=>{polls.push(id);pollWaiters.get(id)?.();return {state:'queued'};}},
   limits:{imageTotal:1,imagePerAccount:1,submitTotal:1,submitPerAccount:1,queueTotal:3,queuePerAccount:3,
    pollMs:1000,pollJitterMs:1,tickMs:5,closeWaitMs:1000,...limits}});
 };
 await open();
 for(const id of ['A','B','C'])credit.transfer({actor:'owner',requestId:'fixture-fund-'+id,from:'company',to:'p:'+id,fen:10000,via:'console'});
 const call=async(method,path,account='A',body)=>{
  const request=Readable.from(body===undefined?[]:[Buffer.from(JSON.stringify(body))]);
  request.method=method;request.url=path;request.headers={'content-type':'application/json'};
  const session={id:account,token:'synthetic-'+account};let code,text;
  const response={headersSent:false,destroyed:false,writeHead(status){code=status;this.headersSent=true;},end(value){text=value;}};
  await relay.handle(request,response,{path:new URL(path,'https://fixture.invalid').pathname,session,currentSession:()=>session});
  return {status:code,body:JSON.parse(text)};
 };
 const submit=async(kind,key,account='A',{clip=false}={})=>{
  time++;
  const body={request_id:key,prompt:'synthetic-'+key,carded:true,model:kind==='image'?imageModel:videoModel,
   ...(kind==='image'?{ratio:'1:1',count:1}:{ratio:'9:16',resolution:'720p',duration_sec:5})};
  if(clip){
   let place=places.get(account);
   if(place===undefined){const project=projects.createProject({owner:account,name:'synthetic-'+account});
    const episode=projects.createEpisode({project_id:project.id,number:1});place={project_id:project.id,episode_id:episode.id};places.set(account,place);}
   const shot=projects.createShot({episode_id:place.episode_id,seconds:5,prompt:body.prompt});
   body.clip={...place,shot_ids:[shot.id],via:'console'};
  }
  const result=await call('POST','/api/muse/gen/'+kind,account,body);
  bodies.set(key,{kind,account,body});
  if(result.status===202)receipts.push({key,kind,account,id:result.body.job_id});
  return result;
 };
 const replay=async key=>{const {kind,account,body}=bodies.get(key);return await call('POST','/api/muse/gen/'+kind,account,body);};
 const rows=()=>receipts.map(receipt=>({...receipt,row:store.get(receipt.id)}));
 const fill=async()=>{
  for(const [kind,key,account] of [['image','i-A1','A'],['image','i-A2','A'],['image','i-B1','B'],
   ['video','v-A3','A'],['video','v-B2','B'],['video','v-B3','B']]){
   const result=await submit(kind,key,account,{clip:kind==='video'});assert.equal(result.status,202,JSON.stringify({key,...result}));
  }
  assert.deepEqual(relay.status().images,{queued:2,running:1});assert.deepEqual(relay.status().submits,{queued:2,running:1});
  assert.equal(rows().filter(item=>item.row.status==='queued').length,4);
 };
 return {root,receipts,bodies,calls,polls,fill,submit,replay,rows,call,close,
  get store(){return store;},get ledger(){return ledger;},get projects(){return projects;},get credit(){return credit;},get relay(){return relay;},
  advance:ms=>{time+=ms;},restart:async(next={})=>{Object.assign(limits,next);await close();await open();return relay.start();},
  waitForPoll:async id=>{
   if(polls.includes(id))return;
   let timer;
   try{await new Promise((resolve,reject)=>{pollWaiters.set(id,resolve);timer=setTimeout(()=>reject(Error('Expected the existing provider task to be polled')),3000);});}
   finally{clearTimeout(timer);pollWaiters.delete(id);}
  }};
}
