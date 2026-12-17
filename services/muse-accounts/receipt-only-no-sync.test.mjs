import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import { createGenRelay } from './gen-relay.mjs'
import { createVideoProjectStore } from './video-projects-store.mjs'

function fixture(t) {
 const projectStore=createVideoProjectStore(new DatabaseSync(':memory:'))
 const project=projectStore.createProject({owner:'synthetic',name:'synthetic'})
 const episode=projectStore.createEpisode({project_id:project.id,number:1})
 const shot=projectStore.createShot({episode_id:episode.id,seconds:2,prompt:'synthetic'})
 const jobId='gj_'+ 'a'.repeat(24)
 const clip=projectStore.insertClip({entrance:'ours',account:'synthetic',job_id:jobId,project_id:project.id,episode_id:episode.id,shot_ids:[shot.id]})
 const fields={duration_sec:5,model:'synthetic',prompt:'synthetic',resolution:'720p'}
 const stable=JSON.stringify(Object.fromEntries(Object.entries(fields).sort(([a],[b])=>a.localeCompare(b))))
 const row={id:jobId,account_id:'synthetic',request_id:'synthetic-request',params_hash:createHash('sha256').update('video\n'+stable).digest('hex'),
  kind:'video',status:'done',params_json:'{}',outputs_json:JSON.stringify([{kind:'video',key:`muse-gen/out/2026-12/${jobId}/0.mp4`,sec:5}]),
  cost_fen:0,cost_state:'exact'}
 const calls={insert:0,hold:0,provider:0}
 const store={byRequest:(account,key)=>account===row.account_id&&key===row.request_id?row:undefined,
  insert:()=>{calls.insert++;throw Error('unexpected insert')},close:()=>{}}
 const credit={genHold:()=>{calls.hold++;throw Error('unexpected hold')}}
 const jubian={configured:()=>false,submitVideo:()=>{calls.provider++;throw Error('unexpected supplier')}}
 const relay=createGenRelay({store,credit,jubian,videoProjects:projectStore,pricing:{status:()=>({})}})
 t.after(async()=>{await relay.close();projectStore.close()})
 const body={request_id:row.request_id,...fields,carded:true}
 const call=async(input,account='synthetic')=>{
  const req=Readable.from([Buffer.from(JSON.stringify(input))])
  req.method='POST';req.url='/api/muse/gen/video';req.headers={'content-type':'application/json'}
  let status,answer
  const res={headersSent:false,destroyed:false,writeHead(code){status=code;this.headersSent=true},end(data){answer=JSON.parse(data)}}
  await relay.handle(req,res,{path:req.url,session:{id:account,token:'fake'}})
  return {status,body:answer}
 }
 return {projectStore,shot,clip,body,call,calls,row}
}

test('receipt_only returns the existing receipt without synchronizing or selecting a clip', async t=>{
 const f=fixture(t)
 const before=f.projectStore.getClip(f.clip.id)
 assert.equal(before.state,'queued')
 assert.equal(f.projectStore.getEpisode(f.shot.episode_id).shots[0].chosen,null)
 const receipt=await f.call({...f.body,receipt_only:true})
 assert.equal(receipt.status,202)
 assert.equal(receipt.body.state,'done')
 assert.equal(f.projectStore.getEpisode(f.shot.episode_id).shots[0].chosen,null)
 assert.deepEqual(f.projectStore.getClip(f.clip.id),before)
 assert.deepEqual(f.calls,{insert:0,hold:0,provider:0})
})

test('an ordinary duplicate submit keeps the existing reconciliation behavior', async t=>{
 const f=fixture(t)
 const receipt=await f.call(f.body)
 assert.equal(receipt.status,202)
 assert.equal(f.projectStore.getClip(f.clip.id).state,'done')
 assert.equal(f.projectStore.getEpisode(f.shot.episode_id).shots[0].chosen.id,f.clip.id)
 assert.deepEqual(f.calls,{insert:0,hold:0,provider:0})
})

test('missing, foreign or mismatched receipt lookups never insert, hold or update a clip', async t=>{
 const f=fixture(t)
 const missing=await f.call({...f.body,request_id:'never-seen',receipt_only:true})
 assert.equal(missing.status,404)
 assert.equal(missing.body.code,'receipt_missing')
 const foreign=await f.call({...f.body,receipt_only:true},'another-user')
 assert.equal(foreign.status,404)
 const mismatch=await f.call({...f.body,prompt:'different synthetic prompt',receipt_only:true})
 assert.equal(mismatch.status,409)
 assert.equal(f.projectStore.getClip(f.clip.id).state,'queued')
 assert.equal(f.projectStore.getEpisode(f.shot.episode_id).shots[0].chosen,null)
 assert.deepEqual(f.calls,{insert:0,hold:0,provider:0})
})

test('an uncertain receipt does not write the clip status', async t=>{
 const f=fixture(t)
 f.row.status='uncertain'
 const receipt=await f.call({...f.body,receipt_only:true})
 assert.equal(receipt.status,202)
 assert.equal(receipt.body.state,'uncertain')
 assert.equal(f.projectStore.getClip(f.clip.id).state,'queued')
 assert.equal(f.projectStore.getEpisode(f.shot.episode_id).shots[0].chosen,null)
 assert.deepEqual(f.calls,{insert:0,hold:0,provider:0})
})

test('legacy request hashes still return the receipt without clip synchronization', async t=>{
 const f=fixture(t)
 const {request_id: _requestId,...legacyBody}=f.body
 const canonical=JSON.stringify(Object.fromEntries(Object.entries(legacyBody).sort(([a],[b])=>a.localeCompare(b))))
 f.row.params_hash=createHash('sha256').update('video\n'+canonical).digest('hex')
 const receipt=await f.call({...f.body,receipt_only:true})
 assert.equal(receipt.status,202)
 assert.equal(f.projectStore.getClip(f.clip.id).state,'queued')
 assert.equal(f.projectStore.getEpisode(f.shot.episode_id).shots[0].chosen,null)
 assert.deepEqual(f.calls,{insert:0,hold:0,provider:0})
})

test('receipt lookup does not treat the caller clip metadata as evidence of the original target', async t=>{
 const f=fixture(t)
 const receipt=await f.call({...f.body,receipt_only:true,clip:{
  project_id:'pj_0000000000000009',episode_id:'ep_0000000000000009',shot_ids:['sh_0000000000000009'],
 }})
 assert.equal(receipt.status,202)
 assert.equal(receipt.body.job_id,f.row.id)
 assert.equal('clip' in receipt.body,false)
 assert.equal(f.projectStore.getClip(f.clip.id).state,'queued')
 assert.equal(f.projectStore.getEpisode(f.shot.episode_id).shots[0].chosen,null)
 assert.deepEqual(f.calls,{insert:0,hold:0,provider:0})
})
