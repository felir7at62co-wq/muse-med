import test from 'node:test'
import assert from 'node:assert/strict'
import { workbenchData } from './video-workbench.mjs'
import { workbenchBody } from './pages/video-workbench.mjs'
import { SourceError } from './sources.mjs'

const model = 'synthetic-video'
const owner = 'synthetic-viewer'
const projectId = 'pj_' + '1'.repeat(16), episodeId = 'ep_' + '2'.repeat(16), shotId = 'sh_' + '3'.repeat(16)

async function renderCase({ references = ['go_a','go_b','go_c'], limit = 2, seconds = 7,
  missingVersion = false, modelsFail = false, quoteFail = false, viewer = owner } = {}) {
 const shots = references.map((ref,index)=>({asset:'synthetic-'+(index+1),version:missingVersion&&index===0?2:null}))
 const shot = {id:shotId,project_id:projectId,episode_id:episodeId,prompt:'synthetic prompt',seconds:5,params:{},assets:shots,
  chosen_clip:null,latest:null,rev:1,clips:1}
 const episode = {id:episodeId,number:1,shots:[shot]}
 const project = {id:projectId,owner,name:'synthetic-project',ratio:'9:16',members:[],defaults:{model,resolution:'480p',seconds:5},
  episodes:[{id:episodeId,number:1,shots:1,done:0,making:0,failed:0,seconds:5}]}
 const items=references.map((ref,index)=>({id:'synthetic-id-'+index,name:'synthetic-'+(index+1),category:'character',picked:1,
  versions:ref===null?[]:[{n:1,state:'done',ref}]}))
 let quotes=0, confirms=0, submits=0
 const source={projects:async()=>[project],project:async()=>project,episode:async()=>episode,clips:async()=>[],
  models:async()=>{if(modelsFail)throw Object.assign(new SourceError('invalid'),{reason:'合成目录不可用'});return {video:{models:[{id:model,
   durations:[4,7,11,15],ratios:['9:16'],resolutions:['480p'],capabilities:{reference_images:{max_count:limit}}}]}}},
  quote:async(_cookie,job)=>{quotes++;if(quoteFail)throw Object.assign(new SourceError('invalid'),{reason:'合成报价不可用'});
   return {fen:123,cap_fen:150,model:job.model,basis:'synthetic'}} ,
  submit:async()=>{submits++;throw Error('unexpected submit')}}
 const data=await workbenchData({source,cookie:'synthetic',viewer,name:'synthetic-project',tab:'video',episode:1,confirm:shotId,seconds,
  cards:[{account:owner,items}],sign:async()=>new Map(),origin:'https://synthetic.invalid',money:false,now:1,
  saveConfirmation:()=>{confirms++;return 'wb-synthetic'}})
 const html=workbenchBody({...data,projectVisible:true,base:'/console',csrf:'synthetic',nameOf:()=>owner,now:1})
 return {data,html,counts:()=>({quotes,confirms,submits})}
}


test('over-limit references retain selected and resolved counts without quoting or submitting',async()=>{
 const {data,html,counts}=await renderCase()
 assert.equal(data.confirm.selectedAssets,3)
 assert.equal(data.confirm.referenceCount,3)
 assert.match(html,/<dt>参考图<\/dt><dd>已选素材 3 项 · 图片引用 3 张（最多 2 张）/)
 assert.match(html,/synthetic-1 · 第 1 版/)
 assert.match(html,/这个模型最多参考 2 张图片，请减少参考图后重新报价/)
 assert.doesNotMatch(html,/name="op" value="generate"/)
 assert.deepEqual(counts(),{quotes:0,confirms:0,submits:0})
})

test('three selected assets sharing two pictures submit the same two deduplicated references to the quote',async()=>{
 const {data,html,counts}=await renderCase({references:['go_a','go_a','go_b']})
 assert.match(html,/<dt>参考图<\/dt><dd>已选素材 3 项 · 图片引用 2 张（最多 2 张）/)
 assert.deepEqual(data.confirm.job.refs,['go_a','go_b'])
 assert.deepEqual(counts(),{quotes:1,confirms:1,submits:0})
 assert.match(html,/name="op" value="generate"/)
})

test('an unbound selected asset is not counted as an image reference',async()=>{
 const {data,html,counts}=await renderCase({references:['go_a',null,'go_c']})
 assert.match(html,/<dt>参考图<\/dt><dd>已选素材 3 项 · 图片引用 2 张（最多 2 张）/)
 assert.match(html,/synthetic-2 · 未绑定图片/)
 assert.deepEqual(data.confirm.job.refs,['go_a','go_c'])
 assert.deepEqual(counts(),{quotes:1,confirms:1,submits:0})
})

test('an unavailable explicit asset version retains the counts and refuses the quote',async()=>{
 const {data,html,counts}=await renderCase({missingVersion:true})
 assert.match(html,/<dt>参考图<\/dt><dd>已选素材 3 项 · 图片引用 2 张/)
 assert.match(data.confirm.why,/指定的第 2 版图片不可用/)
 assert.doesNotMatch(html,/name="op" value="generate"/)
 assert.deepEqual(counts(),{quotes:0,confirms:0,submits:0})
})

test('counts stay visible when the model catalog or quote is unavailable',async()=>{
 for(const variant of [{modelsFail:true},{quoteFail:true}]){
  const {data,html,counts}=await renderCase({...variant,references:['go_a','go_b']})
  assert.match(html,/<dt>参考图<\/dt><dd>已选素材 2 项 · 图片引用 2 张/)
  assert.match(data.confirm.why,/合成(?:目录|报价)不可用/)
  assert.doesNotMatch(html,/name="op" value="generate"/)
  assert.equal(counts().quotes,variant.quoteFail?1:0)
  assert.equal(counts().confirms,0)
  assert.equal(counts().submits,0)
 }
})

test('invalid duration and malformed capacity preserve counts while refusing before the quote',async()=>{
 for(const variant of [{seconds:5},{limit:-1}]){
  const {data,html,counts}=await renderCase(variant)
  assert.match(html,/<dt>参考图<\/dt><dd>已选素材 3 项 · 图片引用 3 张/)
  assert(data.confirm.why)
  assert.doesNotMatch(html,/name="op" value="generate"/)
  assert.deepEqual(counts(),{quotes:0,confirms:0,submits:0})
 }
})

test('no selected assets stays zero and a non-member never gets a confirmation',async()=>{
 const empty=await renderCase({references:[]})
 assert.match(empty.html,/<dt>参考图<\/dt><dd>已选素材 0 项 · 图片引用 0 张（最多 2 张）/)
 assert.deepEqual(empty.counts(),{quotes:1,confirms:1,submits:0})
 const outsider=await renderCase({viewer:'synthetic-outsider'})
 assert.equal(outsider.data.confirm,null)
 assert.doesNotMatch(outsider.html,/aria-labelledby="wconfirm"/)
 assert.deepEqual(outsider.counts(),{quotes:0,confirms:0,submits:0})
})
