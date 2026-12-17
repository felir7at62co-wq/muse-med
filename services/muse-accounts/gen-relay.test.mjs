import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {chmod,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readFileSync,realpathSync} from 'node:fs';
import {openGenStore} from './gen-store.mjs';
import {createGenPricing} from './gen-pricing.mjs';
import {JubianGenError,classifyJubianFailure} from './jubian-gen.mjs';
import {createGenRelay,validateGenModels,DEFAULT_GEN_MODELS,resolveGenConfig,parseGenUnavailable,applyGenUnavailable,parseGenNotes,applyGenNotes,probeVideo,parseVideoProbe} from './gen-relay.mjs';
import {MediaKitError} from './volc-mediakit.mjs';
import {DatabaseSync} from 'node:sqlite';
// The built-in table prices gpt-image-2.6-sunburst at 剧变's flat ¥0.20; tests of token pricing price the head model by its tokens.
const TOKEN_PRICED=validateGenModels({...DEFAULT_GEN_MODELS,image:{...DEFAULT_GEN_MODELS.image,models:DEFAULT_GEN_MODELS.image.models.map(m=>m.id!=='gpt-image-2.6-sunburst'?m:
 (({fenPerImage:_flat,...rest})=>({...rest,quoteTokens:{input:300,output:{'1:1':1200,'2:3':1800},perRef:1100}}))(m))}});
import {createVideoProjectStore} from './video-projects-store.mjs';
import {createCredit} from './credit.mjs';
import {createCreditStore, MICROS_PER_YUAN} from './credit-store.mjs';

const GPT='tier("standard", p * 5 + cr * 1.25 + img * 8 + img_cr * 2 + c * 30)';
const PRICES={success:true,pricing_version:'relay-test',group_ratio:{default:1},data:[
 {model_name:'gpt-image-2.5-sunburst',quota_type:0,model_ratio:37.5,completion_ratio:2,billing_expr:GPT},
 {model_name:'gpt-image-2.6-sunburst',quota_type:0,model_ratio:37.5,completion_ratio:2},
 {model_name:'doubao-seedance-2-0-260128',quota_type:0,billing_expr:'u("resolution") == "1080p" ? tier("1080p", u("tokens") * 51 / 1000000) : tier("480p_720p", u("tokens") * 46 / 1000000)'},
 {model_name:'doubao-seedance-2-0-fast-260128',quota_type:0,billing_expr:'tier("480p_720p", u("tokens") * 37 / 1000000)'},
]};
const ALL_IDS=[...DEFAULT_GEN_MODELS.image.models,...DEFAULT_GEN_MODELS.video.models].map(m=>m.id);
const PROMPT='一只在雨夜里奔跑的橘猫 secret-prompt-text';
const png=(w,h)=>{const b=Buffer.alloc(40);Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]).copy(b,0);b.writeUInt32BE(13,8);b.write('IHDR',12,'latin1');b.writeUInt32BE(w,16);b.writeUInt32BE(h,20);return b;};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(check,ms=4000){const end=Date.now()+ms;for(;;){const value=await check();if(value)return value;if(Date.now()>end)throw Error('timed out waiting');await sleep(10);}}

function fakeTos(){
 const objects=new Map(),fetches=[],puts=[],signed=[];
 return {objects,fetches,puts,signed,host:'muse.tos-cn-beijing.volces.com',
  presignGet(key,{expiresSec,process}={}){signed.push({key,expiresSec,process});return `https://muse.tos-cn-beijing.volces.com/${key}?X-Tos-Signature=s${process?'&x-tos-process='+process:''}`;},
  presignPut(key,{contentType,contentLength}){puts.push({key,contentType,contentLength});return {url:`https://muse.tos-cn-beijing.volces.com/${key}?X-Tos-Signature=p`,headers:{'content-type':contentType}};},
  async putObject(key,bytes,{contentType}){objects.set(key,{bytes:bytes.length,contentType,data:Buffer.from(bytes)});return {etag:'e'};},
  async fetchFromUrl(key,url,{contentType}={}){fetches.push({key,url,contentType});objects.set(key,{bytes:4321,contentType:contentType??'image/png'});return {etag:'e'};},
  async headObject(key){const o=objects.get(key);return o?{bytes:o.bytes,contentType:o.contentType}:null;},
  async getObjectStream(key){const o=objects.get(key);return {stream:new Blob([o.data??Buffer.alloc(o.bytes)]).stream(),bytes:o.bytes,contentType:o.contentType};},
 };
}
function fakeJubian({images,submit,status,models=ALL_IDS}={}){
 const calls=[];
 return {calls,configured:()=>true,
  async images(input){calls.push({op:'images',model:input.model,refs:input.refs.length,input});return images(input,calls.filter(c=>c.op==='images').length);},
  async submitVideo(input){calls.push({op:'submit',model:input.model,input});return submit(input);},
  async videoStatus(id){calls.push({op:'status',id});return status(id,calls.filter(c=>c.op==='status').length);},
  async listModels(){return new Set(models);}};
}
const success=(extra={})=>async()=>({images:[{url:'https://cdn.jubian.example/out/1.png?token=abc'}],usage:{input:82,output:229,image:0,cached:0},...extra});

async function setup(t,{jubian=fakeJubian({images:success()}),tos=fakeTos(),mediakit,stopList,credit,viewers,videoProjects,probe,probeVideo=mediaProbe,models,limits={},offset={ms:0},storeFile,start=true}={}){
 const root=await mkdtemp(join(realpathSync(tmpdir()),'muse-gen-relay-'));
 const now=()=>Date.now()+offset.ms;
 const store=await openGenStore(storeFile??join(root,'generations','generations.sqlite'),{now});
 const pricing=createGenPricing({fetchImpl:async()=>new Response(JSON.stringify(PRICES),{status:200}),onWarn:()=>{}});await pricing.ready();
 const relay=createGenRelay({store,jubian,tos,mediakit,pricing,stopList,credit,viewers,videoProjects,probe,probeVideo,now,...models?{models}:{},limits:{pollMs:20,pollJitterMs:1,tickMs:10,storageRetryMs:1,closeWaitMs:500,...limits}});
 const recovered=start?relay.start():undefined;
 const server=http.createServer((req,res)=>{void relay.handle(req,res,{path:new URL(req.url,'http://x').pathname,session:{id:req.headers['x-account'],token:'t'},currentSession:()=>({token:'t'})});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base=`http://127.0.0.1:${server.address().port}`;
 const logs=[],original={error:console.error,log:console.log};console.error=(...args)=>logs.push(args.join(' '));console.log=(...args)=>logs.push(args.join(' '));
 t.after(async()=>{console.error=original.error;console.log=original.log;server.close();await relay.close();await rm(root,{recursive:true,force:true});
  const joined=logs.join('\n');assert.doesNotMatch(joined,/secret-prompt-text|X-Tos-Signature|cdn\.jubian|token=abc/,'logs carry no prompts or links');});
 const call=async(method,path,{account='acct',body,raw}={})=>{
  const response=await fetch(base+path,{method,headers:{'x-account':account,...body!==undefined||raw!==undefined?{'content-type':'application/json'}:{}},body:raw??(body===undefined?undefined:JSON.stringify(body))});
  return {status:response.status,headers:response.headers,body:await response.json()};
 };
 const job=async(id,account='acct')=>(await call('GET','/api/muse/gen/jobs/'+id,{account})).body;
 const settled=async(id,account='acct')=>waitFor(async()=>{const value=await job(id,account);return ['done','failed','uncertain','canceled'].includes(value.state)?value:undefined;});
 return {root,store,relay,tos,jubian,mediakit,call,job,settled,logs,offset,recovered};
}

test('ffprobe reads a source over HTTPS with the MOV demuxer only; every failure names a reason and never the link',{skip:process.platform==='win32'&&'uses a shell script as ffprobe'},async t=>{
 const dir=await mkdtemp(join(realpathSync(tmpdir()),'muse-gen-probe-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const script=async(name,body)=>{const file=join(dir,name);await writeFile(file,'#!/bin/sh\n'+body+'\n');await chmod(file,0o755);return file;};
 const args=join(dir,'args.txt');
 const good=await script('good',`printf '%s\\n' "$@" > '${args}'; echo '{"streams":[{"avg_frame_rate":"30000/1001","r_frame_rate":"30/1"}],"format":{"duration":"12.480000"}}'`);
 const url='https://muse.tos-cn-beijing.volces.com/muse-gen/in/a.mp4?X-Tos-Signature=s';
 assert.deepEqual(await probeVideo(url,good),{seconds:12.48,fps:30000/1001});
 const passed=readFileSync(args,'utf8').trim().split('\n');
 assert.deepEqual(passed.slice(0,6),['-v','error','-protocol_whitelist','https,tls,tcp','-f','mov']);assert.equal(passed.at(-1),url);
 assert.deepEqual(await probeVideo(url,await script('exit','exit 1')),{failed:'exit 1'});
 assert.deepEqual(await probeVideo(url,await script('text','echo not json')),{failed:'unreadable output'});
 assert.deepEqual(await probeVideo(url,await script('empty',`echo '{"format":{}}'`)),{failed:'no duration'});
 assert.deepEqual(await probeVideo(url,await script('slow','sleep 5'),{timeoutMs:100}),{failed:'timed out'});
 assert.deepEqual(await probeVideo(url,join(dir,'missing')),{failed:'ffprobe unavailable'});
 assert.deepEqual(parseVideoProbe({streams:[{avg_frame_rate:'0/0',r_frame_rate:'25/1'}],format:{duration:'3'}}),{seconds:3,fps:25},'an empty average falls back to the base rate');
 assert.deepEqual(parseVideoProbe({streams:[{avg_frame_rate:'90000/1'}],format:{duration:'3'}}),{seconds:3,fps:null},'an implausible rate is unknown');
 assert.ok(passed.includes('format=duration:stream=avg_frame_rate,r_frame_rate,width,height'),'the frame size is asked for');
 assert.deepEqual(parseVideoProbe({streams:[{avg_frame_rate:'25/1',width:1080,height:1920}],format:{duration:'3'}}),{seconds:3,fps:25,width:1080,height:1920});
 assert.deepEqual(parseVideoProbe({streams:[{avg_frame_rate:'25/1',width:1080,height:0}],format:{duration:'3'}}),{seconds:3,fps:25},'a size with an unusable side is left out');
 assert.equal(parseVideoProbe({format:{duration:'0'}}),null);
});

test('model table and settings validate strictly',()=>{
 const table=validateGenModels(DEFAULT_GEN_MODELS);
 assert.deepEqual(table.image.chain,['gpt-image-2.6-sunburst','gpt-image-2.5-sunburst','gpt-image-2.5-flare','gpt-image-2-high','gemini-3.1-flash-image']);
 assert.deepEqual(Object.keys(table.image),['chain','models'],'no cool-down or move-on list: an image job never changes models');
 // GPT image models quote output tokens by size: the medium-quality counts measured on gpt-image-2.6-sunburst (12-07) with a margin, and
 // gpt-image-2-high the high-quality counts; flare and the Gemini models quote what 剧变 charged per image on 12-05.
 const MEDIUM={'1:1':1200,'2:3':1800},HIGH={'1:1':4200,'2:3':6300};
 assert.deepEqual(['gpt-image-2.5-sunburst','gpt-image-2-high','gpt-image-2.6-flare'].map(id=>table.image.models.get(id).quoteTokens.output),[MEDIUM,HIGH,MEDIUM]);
 const withOutput=output=>({...DEFAULT_GEN_MODELS,image:{...DEFAULT_GEN_MODELS.image,models:DEFAULT_GEN_MODELS.image.models.map(m=>m.id==='gpt-image-2.5-sunburst'?{...m,quoteTokens:{...m.quoteTokens,output}}:m)}});
 assert.equal(validateGenModels(withOutput(5000)).image.models.get('gpt-image-2.5-sunburst').quoteTokens.output,5000,'one count for every ratio still loads');
 for(const bad of [{},{'16:9':1200},{'1:1':-1},{'1:1':1.5},'1200'])assert.throws(()=>validateGenModels(withOutput(bad)),/quoteTokens/,JSON.stringify(bad));
 assert.deepEqual(['gpt-image-2.6-sunburst','gpt-image-2.5-flare','gemini-3.1-flash-lite-image','gemini-3.1-flash-image'].map(id=>table.image.models.get(id).fenPerImage),[20,20,40,9]);
 const withVideo=(unavailable)=>({...DEFAULT_GEN_MODELS,video:{models:DEFAULT_GEN_MODELS.video.models.map((m,i)=>i?m:{...m,unavailable})}});
 assert.equal(validateGenModels(withVideo({reason:'无权限'})).video.models.get('doubao-seedance-2-0-260128').unavailable.reason,'无权限');
 for(const bad of [{reason:''},{reason:' 无权限'},{reason:'a,b'},{reason:'a=b'},{reason:'x'.repeat(101)},{reason:'无权限',since:1},'无权限',{}])assert.throws(()=>validateGenModels(withVideo(bad)),/unavailable/,JSON.stringify(bad));
 assert.throws(()=>validateGenModels(applyGenUnavailable(DEFAULT_GEN_MODELS,new Map(DEFAULT_GEN_MODELS.image.chain.map(id=>[id,'无权限'])))),/no available model/);
 assert.deepEqual([...parseGenUnavailable('doubao-seedance-2-0-fast-260128=无权限,gpt-image-2-high=停用')],[['doubao-seedance-2-0-fast-260128','无权限'],['gpt-image-2-high','停用']]);
 assert.equal(parseGenUnavailable(undefined).size,0);assert.equal(parseGenUnavailable('').size,0);
 for(const bad of ['x','=r','a=','a=b,a=c','a=b=c','a b=c','a=b,'])assert.throws(()=>parseGenUnavailable(bad),/MUSE_GEN_UNAVAILABLE/,bad);
 assert.throws(()=>applyGenUnavailable(DEFAULT_GEN_MODELS,new Map([['nope','无权限']])),/not in the generation model table/);
 assert.equal(applyGenUnavailable(DEFAULT_GEN_MODELS,new Map()),DEFAULT_GEN_MODELS);
 const NOTE='审核较严，涉及真人形象容易被拒';
 assert.deepEqual([...parseGenNotes(`doubao-seedance-2-5-260628=${NOTE}`)],[['doubao-seedance-2-5-260628',NOTE]]);
 assert.equal(parseGenNotes(undefined).size,0);
 for(const bad of ['x','=r','a=','a=b,a=c','a=b=c','a b=c','a= b'])assert.throws(()=>parseGenNotes(bad),/MUSE_GEN_NOTES/,bad);
 assert.throws(()=>applyGenNotes(DEFAULT_GEN_MODELS,new Map([['nope',NOTE]])),/MUSE_GEN_NOTES names nope/);
 assert.equal(validateGenModels(applyGenNotes(DEFAULT_GEN_MODELS,new Map([['doubao-seedance-2-5-260628',NOTE]]))).video.models.get('doubao-seedance-2-5-260628').note,NOTE);
 assert.throws(()=>validateGenModels({...DEFAULT_GEN_MODELS,video:{models:[{...DEFAULT_GEN_MODELS.video.models[0],note:'a,b'}]}}),/note/);
 assert.deepEqual([...resolveGenConfig({MUSE_GEN_NOTES:`doubao-seedance-2-5-260628=${NOTE}`},{accountFile:'/a/b.json'}).notes],[['doubao-seedance-2-5-260628',NOTE]]);
 assert.throws(()=>resolveGenConfig({MUSE_GEN_NOTES:'a='},{accountFile:'/a/b.json'}),/MUSE_GEN_NOTES/);
 assert.equal(resolveGenConfig({MUSE_GEN_HOLD_CHECK:'off'},{accountFile:'/a/b.json'}).holdCheckAuto,false);
 assert.throws(()=>resolveGenConfig({MUSE_GEN_HOLD_CHECK:'no'},{accountFile:'/a/b.json'}),/MUSE_GEN_HOLD_CHECK/);
 assert.deepEqual((({refetchTries,refetchMs})=>({refetchTries,refetchMs}))(resolveGenConfig({MUSE_GEN_OUTPUT_REFETCH_TRIES:'0',MUSE_GEN_OUTPUT_REFETCH_MINUTES:'240'},{accountFile:'/a/b.json'})),{refetchTries:0,refetchMs:14400000});
 for(const [name,bad] of [['MUSE_GEN_OUTPUT_REFETCH_TRIES','49'],['MUSE_GEN_OUTPUT_REFETCH_TRIES','-1'],['MUSE_GEN_OUTPUT_REFETCH_MINUTES','0'],['MUSE_GEN_OUTPUT_REFETCH_MINUTES','241'],['MUSE_GEN_OUTPUT_REFETCH_MINUTES','1.5']])assert.throws(()=>resolveGenConfig({[name]:bad},{accountFile:'/a/b.json'}),new RegExp(name),name+'='+bad);
  const portrait=config=>(({portraitMaxBytes,portraitCheckMs,portraitCheckTries,portraitSubmitMs})=>({portraitMaxBytes,portraitCheckMs,portraitCheckTries,portraitSubmitMs}))(config);
 assert.deepEqual(portrait(resolveGenConfig({MUSE_GEN_PORTRAIT_MAX_MB:'30',MUSE_GEN_PORTRAIT_CHECK_SECONDS:'5',MUSE_GEN_PORTRAIT_CHECK_TRIES:'0',MUSE_GEN_PORTRAIT_SUBMIT_SECONDS:'600'},{accountFile:'/a/b.json'})),
  {portraitMaxBytes:30*1048576,portraitCheckMs:5000,portraitCheckTries:0,portraitSubmitMs:600000});
 for(const [name,bad] of [['MUSE_GEN_PORTRAIT_MAX_MB','0'],['MUSE_GEN_PORTRAIT_MAX_MB','31'],['MUSE_GEN_PORTRAIT_CHECK_SECONDS','4'],['MUSE_GEN_PORTRAIT_CHECK_TRIES','121'],['MUSE_GEN_PORTRAIT_SUBMIT_SECONDS','59'],['MUSE_GEN_PORTRAIT_SUBMIT_SECONDS','1.5']])
  assert.throws(()=>resolveGenConfig({[name]:bad},{accountFile:'/a/b.json'}),new RegExp('Invalid '+name),name+'='+bad);
 assert.deepEqual([...resolveGenConfig({MUSE_GEN_UNAVAILABLE:'doubao-seedance-2-0-fast-260128=无权限'},{accountFile:'/var/lib/muse/accounts/accounts.json'}).unavailable],[['doubao-seedance-2-0-fast-260128','无权限']]);
 const mediakit=config=>(({ffprobe,mediakitMaxSeconds})=>({ffprobe,mediakitMaxSeconds}))(config);
 assert.deepEqual(mediakit(resolveGenConfig({},{accountFile:'/a/b.json'})),{ffprobe:'ffprobe',mediakitMaxSeconds:600});
 assert.deepEqual(mediakit(resolveGenConfig({MUSE_GEN_FFPROBE:'/usr/bin/ffprobe',MUSE_GEN_MEDIAKIT_MAX_SECONDS:'7200'},{accountFile:'/a/b.json'})),{ffprobe:'/usr/bin/ffprobe',mediakitMaxSeconds:7200});
 for(const [name,bad] of [['MUSE_GEN_FFPROBE','bin/ffprobe'],['MUSE_GEN_MEDIAKIT_MAX_SECONDS','9'],['MUSE_GEN_MEDIAKIT_MAX_SECONDS','7201']])
  assert.throws(()=>resolveGenConfig({[name]:bad},{accountFile:'/a/b.json'}),new RegExp('Invalid '+name),name+'='+bad);
 assert.ok(table.image.models.has('gpt-image-2.6-flare'),'gpt-image-2.6-flare is optional, outside the chain');
 assert.deepEqual([...table.video.models.keys()],['doubao-seedance-2-0-260128','doubao-seedance-2-5-260628','doubao-seedance-2-0-fast-260128','doubao-seedance-2-5-flash-261115']);
 assert.throws(()=>validateGenModels({...DEFAULT_GEN_MODELS,image:{...DEFAULT_GEN_MODELS.image,chain:['nope']}}),/image chain/);
 const former=validateGenModels({...DEFAULT_GEN_MODELS,image:{...DEFAULT_GEN_MODELS.image,cooldownMinutes:15,moveOn:['content_rejected']}});
 assert.deepEqual(Object.keys(former.image),['chain','models'],'a table written for the channel chain still loads; its cool-down and move-on list are ignored');
 assert.deepEqual(resolveGenConfig({},{accountFile:'/var/lib/muse/accounts/accounts.json'}),{mediaKit:{total:20,erase:20,upscale:20,perAccount:3},dbFile:'/var/lib/muse/accounts/generations/generations.sqlite',imageTotal:60,imagePerAccount:20,holdCheckAuto:true,jubianBaseUrl:'https://gw.jubianai.net',thumbs:true,refusedHoldMs:21600000,videoCapMarginPercent:10,refetchTries:6,refetchMs:600000,
  portraitMaxBytes:10485760,portraitCheckMs:30000,portraitCheckTries:20,portraitSubmitMs:180000,ffprobe:'ffprobe',mediakitMaxSeconds:600});
 assert.deepEqual(resolveGenConfig({MUSE_GEN_MEDIAKIT_TOTAL:'60',MUSE_GEN_MEDIAKIT_ERASE:'50',MUSE_GEN_MEDIAKIT_UPSCALE:'20',MUSE_GEN_MEDIAKIT_PER_ACCOUNT:'10'},{accountFile:'/a/b.json'}).mediaKit,{total:60,erase:50,upscale:20,perAccount:10});
 for(const bad of ['0','excess','1e2','501','1.5'])assert.throws(()=>resolveGenConfig({MUSE_GEN_MEDIAKIT_TOTAL:bad},{accountFile:'/a/b.json'}),/MUSE_GEN_MEDIAKIT_TOTAL/);
 assert.throws(()=>resolveGenConfig({MUSE_GEN_THUMBS:'maybe'},{accountFile:'/a/b.json'}),/MUSE_GEN_THUMBS/);
 assert.equal(resolveGenConfig({MUSE_GEN_REFUSED_HOLD_MINUTES:'30'},{accountFile:'/a/b.json'}).refusedHoldMs,1800000);
 for(const bad of ['0','10081','1.5','soon',''])assert.throws(()=>resolveGenConfig({MUSE_GEN_REFUSED_HOLD_MINUTES:bad},{accountFile:'/a/b.json'}),/MUSE_GEN_REFUSED_HOLD_MINUTES/);
 for(const bad of ['101','-1','5.5',''])assert.throws(()=>resolveGenConfig({MUSE_GEN_VIDEO_CAP_MARGIN_PERCENT:bad},{accountFile:'/a/b.json'}),/MUSE_GEN_VIDEO_CAP_MARGIN_PERCENT/);
});

test('gpt-image-2.6-sunburst is quoted and charged 剧变\'s flat ¥0.20 per image whatever its size and tokens',async t=>{
 const s=await setup(t);
 for(const ratio of ['1:1','2:3']){const quote=(await s.call('POST','/api/muse/gen/image/quote',{body:{prompt:PROMPT,ratio}})).body;assert.deepEqual([quote.model,quote.fen],['gpt-image-2.6-sunburst',20],ratio);}
 const done=await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'flat-1',prompt:PROMPT,ratio:'2:3',carded:false}})).body.job_id);
 assert.deepEqual(done.cost,{fen:20,yuan:'0.20',state:'estimated',basis:'剧变 gpt-image-2.6-sunburst，按实测每张约 ¥0.20 估算'},'the reported tokens do not change it');
 const listed=(await s.call('GET','/api/muse/gen/models')).body.image.models.find(m=>m.id==='gpt-image-2.6-sunburst').price;
 assert.equal(listed.yuan_per_unit,0.2);
});

test('an image submit answers 202 at once, copies the URL result into our bucket and prices the reported usage; repeats return the receipt',async t=>{
 const s=await setup(t,{models:TOKEN_PRICED});
 const body={request_id:'batch1-0',project:'剧A',purpose:'shot',episode:3,prompt:PROMPT,carded:false};
 const first=await s.call('POST','/api/muse/gen/image',{body});
 assert.equal(first.status,202);assert.equal(first.body.state,'queued');assert.equal(first.body.request_id,'batch1-0');assert.match(first.body.job_id,/^gj_[0-9a-f]{24}$/);
 assert.equal(first.headers.get('cache-control'),'no-store');
 const done=await s.settled(first.body.job_id);
 assert.equal(done.state,'done');assert.equal(done.model,'gpt-image-2.6-sunburst');assert.equal(done.prompt,PROMPT);assert.equal(done.project,'剧A');
 assert.equal(done.purpose,'shot');assert.equal(done.episode,3);
 assert.deepEqual(done.outputs,[{ref:`go_${first.body.job_id.slice(3)}_0`,kind:'image'}]);
 assert.deepEqual(done.cost,{fen:5,yuan:'0.05',state:'estimated',basis:'剧变 gpt-image-2.6-sunburst，按 token：输入 82、输出 229（按价目倍率折算）'});
 assert.equal(done.attempts,undefined);assert.match(done.started_at,/^\d{4}-\d{2}-\d{2}T/);assert.ok(done.finished_at);
 assert.match(s.tos.fetches[0].key,new RegExp(`^muse-gen/out/\\d{6}/${first.body.job_id}/0\\.png$`));
 assert.deepEqual(s.relay.outputObject(done.outputs[0].ref),{key:s.tos.fetches[0].key,kind:'image'},'the asset library finds the stored file by its ref');
 for(const unknown of [`go_${first.body.job_id.slice(3)}_1`,'go_'+'0'.repeat(24)+'_0'])assert.equal(s.relay.outputObject(unknown),undefined);
 assert.deepEqual(s.relay.imageOutput(done.outputs[0].ref),{account:'acct',key:s.tos.fetches[0].key},'an asset version finds who made the picture');
 assert.match(s.relay.presignImage(done.outputs[0].ref).url,/X-Tos-Signature/);
 for(const unknown of [`go_${first.body.job_id.slice(3)}_1`,'go_'+'0'.repeat(24)+'_0','kb:kb/assets/x.png',null])assert.equal(s.relay.presignImage(unknown),undefined);
 const row=s.store.get(first.body.job_id);
 assert.equal(row.carded,0);assert.equal(row.purpose,'shot');assert.equal(row.episode,3);assert.deepEqual(JSON.parse(row.units_json),{images:1,requested_model:'muse-image',tokens_in:82,tokens_out:229});
 assert.doesNotMatch(row.params_json,/secret-prompt-text/,'the full prompt is dropped once the job ends');
 assert.equal(row.prompt_preview.length<=120,true);
 const again=await s.call('POST','/api/muse/gen/image',{body});
 assert.deepEqual(again.body,{job_id:first.body.job_id,request_id:'batch1-0',state:'done'});assert.equal(again.status,202);
 const conflict=await s.call('POST','/api/muse/gen/image',{body:{...body,prompt:'别的'}});
 assert.equal(conflict.status,409);assert.equal(conflict.body.code,'request_conflict');
 // A retry that only flips the spending card or changes a label is the same job: the original receipt, never a 409.
 for(const retry of [{...body,carded:true},{...body,project:'剧B'},{...body,purpose:'cover'},{...body,episode:4}]){
  const same=await s.call('POST','/api/muse/gen/image',{body:retry});
  assert.equal(same.status,202,JSON.stringify(retry));assert.deepEqual(same.body,{job_id:first.body.job_id,request_id:'batch1-0',state:'done'});
 }
 assert.equal(s.jubian.calls.filter(c=>c.op==='images').length,1,'never sent twice');
 // A row stored under the earlier hash (everything but request_id, carded included) still matches a retry with carded flipped.
 const {createHash}=await import('node:crypto');const legacyBody={...body,request_id:'legacy-1'};
 const legacyFirst=await s.call('POST','/api/muse/gen/image',{body:legacyBody});await s.settled(legacyFirst.body.job_id);
 const canonicalJson=value=>Array.isArray(value)?'['+value.map(canonicalJson).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonicalJson(value[key])).join(',')+'}':JSON.stringify(value);
 const {request_id:_omit,...withoutId}=legacyBody;const {DatabaseSync}=await import('node:sqlite');const raw=new DatabaseSync(join(s.root,'generations','generations.sqlite'));
 try{raw.exec('PRAGMA busy_timeout=5000');raw.prepare('UPDATE generations SET params_hash=? WHERE id=?').run(createHash('sha256').update('image\n'+canonicalJson(withoutId)).digest('hex'),legacyFirst.body.job_id);}finally{raw.close();}
 const legacyRetry=await s.call('POST','/api/muse/gen/image',{body:{...legacyBody,carded:!legacyBody.carded}});
 assert.equal(legacyRetry.status,202);assert.equal(legacyRetry.body.job_id,legacyFirst.body.job_id);
 assert.equal(s.jubian.calls.filter(c=>c.op==='images').length,2,'the legacy job ran once and its retry was not sent');
 for(const bad of [{...body,request_id:'b2',extra:1},{...body,request_id:'b3',carded:'yes'},{...body,request_id:'b4',count:5},{...body,request_id:'has space'},{...body,request_id:'b5',ratio:'5:4'},{...body,request_id:'b6',refs:['gi_'+'0'.repeat(24)]},
  {...body,request_id:'b7',purpose:'banner'},{...body,request_id:'b8',episode:0},{...body,request_id:'b9',episode:1.5},{...body,request_id:'b10',episode:'3'},{...body,request_id:'b11',episode:10001}]){
  const answer=await s.call('POST','/api/muse/gen/image',{body:bad});assert.equal(answer.status,400,JSON.stringify(bad));assert.equal(answer.body.code,'invalid_request');assert.ok(answer.body.reason);
 }
 assert.equal((await s.call('POST','/api/muse/gen/image',{raw:'null'})).status,400);
 const unlabeled=await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'plain-1',prompt:PROMPT,carded:false,purpose:null}})).body.job_id);
 assert.equal(unlabeled.project,null);assert.equal(unlabeled.purpose,null);assert.equal(unlabeled.episode,null);
});

test('muse-image runs one default model; its failure is final, lists other models with their price per image, and nothing sticks',async t=>{
 const failing=new Set(['gpt-image-2.6-sunburst']);
 const jubian=fakeJubian({images:async input=>{if(failing.has(input.model))throw new JubianGenError('upstream_quota',{status:403});return {images:[{b64:png(1024,1536).toString('base64')}],usage:{input:100,output:6000,image:0,cached:0}};}});
 const s=await setup(t,{jubian});
 const one=await s.call('POST','/api/muse/gen/image',{body:{request_id:'c1',prompt:PROMPT,ratio:'2:3',carded:true}});
 const failed=await s.settled(one.body.job_id);
 assert.equal(failed.state,'failed');assert.equal(failed.model,'gpt-image-2.6-sunburst');assert.equal(s.jubian.calls.length,1,'no other model is tried');
 assert.deepEqual(failed.attempts,[{model:'gpt-image-2.6-sunburst',error_kind:'upstream_quota'}]);
 assert.equal(failed.error.kind,'upstream_unavailable');
 assert.equal(failed.error.text,'出图模型 gpt-image-2.6-sunburst 现在不能用（余额或额度不足），没有自动换别的模型；要换就点名一个模型再试');
 assert.deepEqual({fen:failed.cost.fen,state:failed.cost.state},{fen:0,state:'exact'});
 const offered=failed.error.alternatives;
 assert.equal(offered.some(item=>item.id==='gpt-image-2.6-sunburst'),false,'the failing model is not offered');
 const {stats:flareStats,...flare}=offered.find(item=>item.id==='gpt-image-2.5-flare');assert.equal(typeof flareStats,'object','an alternative lists its measured stats');
 assert.deepEqual(flare,{id:'gpt-image-2.5-flare',price:{unit:'image',yuan_per_unit:0.2,basis:'按剧变实际扣费估算：每张约 ¥0.20'},status:'unknown',quality:DEFAULT_GEN_MODELS.image.models.find(m=>m.id==='gpt-image-2.5-flare').quality});
 assert.ok(offered.length>=4&&offered.every(item=>item.price.unit==='image'),'each other image model with its price per image');
 const quote=await s.call('POST','/api/muse/gen/image/quote',{body:{prompt:PROMPT}});
 assert.equal(quote.status,200);assert.equal(quote.body.model,'gpt-image-2.6-sunburst','an unnamed request still gets the default after a failure');assert.equal(quote.body.fen,20);
 const flat=await s.call('POST','/api/muse/gen/image/quote',{body:{model:'gpt-image-2.5-sunburst',prompt:PROMPT}});
 assert.equal(flat.body.fen,4);assert.equal(flat.body.yuan,'0.04');
 const tall=await s.call('POST','/api/muse/gen/image/quote',{body:{model:'gpt-image-2.5-sunburst',prompt:PROMPT,ratio:'2:3'}});
 assert.ok(tall.body.fen>flat.body.fen,'a 2:3 image is quoted above a 1:1 one');
 const listed=(await s.call('GET','/api/muse/gen/models')).body.image.models.find(m=>m.id==='gpt-image-2.5-sunburst').price;
 assert.equal(listed.yuan_per_unit,0.04,'the list prices one 1:1 image');assert.match(listed.basis,/^按剧变价目估算：1:1 每张约 ¥0\.04，2:3 每张约 ¥0\.\d\d，出图后按实际用量结算$/);
 const models=(await s.call('GET','/api/muse/gen/models')).body;
 assert.equal(models.image.logical.current,'gpt-image-2.6-sunburst');assert.equal(models.image.logical.switches,false);assert.equal(models.image.logical.cooldown_min,undefined);
 assert.deepEqual(models.image.models.find(m=>m.id==='gpt-image-2.6-sunburst').status,'failing');
 const two=await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'c2',prompt:PROMPT,carded:false}})).body.job_id);
 assert.equal(two.state,'failed');assert.equal(s.jubian.calls.at(-1).model,'gpt-image-2.6-sunburst');assert.equal(s.jubian.calls.length,2);
 // The agent names another model itself.
 const named=await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'c3',model:'gpt-image-2.5-sunburst',prompt:PROMPT,ratio:'2:3',carded:true}})).body.job_id);
 assert.equal(named.state,'done');assert.equal(named.model,'gpt-image-2.5-sunburst');assert.equal(named.attempts,undefined);
 assert.deepEqual(named.outputs,[{ref:`go_${named.job_id.slice(3)}_0`,kind:'image',w:1024,h:1536}]);
 assert.deepEqual(named.cost,{fen:19,yuan:'0.19',state:'exact',basis:'剧变 gpt-image-2.5-sunburst，按 token：输入 100、输出 6000'});
 assert.equal(s.jubian.calls.at(-1).input.size,'1024x1536');
 const stored=[...s.tos.objects.entries()].find(([key])=>key.includes(named.job_id));assert.equal(stored[1].contentType,'image/png');assert.match(stored[0],/0\.png$/);
 failing.clear();
 const three=await s.call('POST','/api/muse/gen/image',{body:{request_id:'c4',prompt:PROMPT,carded:false}});
 assert.equal((await s.settled(three.body.job_id)).model,'gpt-image-2.6-sunburst','a success elsewhere moves nothing');
 // The default is the first model that can do the ratio, count and references, chosen once at submit.
 const nine=await s.call('POST','/api/muse/gen/image',{body:{request_id:'c5',prompt:PROMPT,ratio:'9:16',carded:false}});
 assert.equal((await s.settled(nine.body.job_id)).model,'gemini-3.1-flash-image');
 assert.equal(s.jubian.calls.at(-1).input.aspect,'9:16');
 assert.equal((await s.call('POST','/api/muse/gen/image',{body:{request_id:'c6',prompt:PROMPT,ratio:'9:16',count:2,carded:false}})).status,400);
});

test('an image timeout stays uncertain on its model; refusals and supplier failures end the job after one try, named or not',async t=>{
 let mode;
 const jubian=fakeJubian({images:async input=>{
  if(mode==='timeout'&&input.model==='gpt-image-2.6-sunburst')throw new JubianGenError('timeout');
  if(mode==='content')throw new JubianGenError('content_rejected',{status:400});
  if(mode==='down')throw new JubianGenError('rate_limited',{status:429});
  return {images:[{url:'https://cdn.jubian.example/2.png'}]};
 }});
 const s=await setup(t,{jubian,limits:{rateRetries:0}});
 mode='timeout';
 const a=await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'t1',prompt:PROMPT,carded:false}})).body.job_id);
 assert.equal(a.state,'uncertain');assert.equal(a.model,'gpt-image-2.6-sunburst');assert.equal(s.jubian.calls.length,1,'a timeout is not retried on another model');
 assert.deepEqual(a.attempts,[{model:'gpt-image-2.6-sunburst',error_kind:'timeout',possible_double_charge:true}]);
 assert.equal(a.error.kind,'uncertain');assert.equal(a.error.alternatives,undefined);assert.match(a.cost.basis,/结果不确定，可能已扣费/);
 mode='content';let before=s.jubian.calls.length;
 const b=await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'t2',prompt:PROMPT,carded:false}})).body.job_id);
 assert.equal(b.state,'failed');assert.equal(b.error.kind,'content_rejected');assert.equal(s.jubian.calls.length-before,1);
 assert.deepEqual({fen:b.cost.fen,state:b.cost.state},{fen:0,state:'exact'});
 mode='down';before=s.jubian.calls.length;
 const c=await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'t3',model:'gpt-image-2.5-flare',prompt:PROMPT,carded:false}})).body.job_id);
 assert.equal(c.state,'failed');assert.equal(s.jubian.calls.length-before,1,'a named model is never switched');
 assert.equal(c.error.kind,'upstream_unavailable');assert.equal(c.error.text,'出图模型 gpt-image-2.5-flare 现在不能用（请求太多），没有自动换别的模型；要换就点名一个模型再试');
 assert.equal(c.error.alternatives.some(item=>item.id==='gpt-image-2.5-flare'),false);
 // A job stored before 12-06 kept a sentence that pointed at muse-image and no reason; it reads back as the plain sentence.
 const stored=new DatabaseSync(join(s.root,'generations','generations.sqlite'));
 try{stored.exec('PRAGMA busy_timeout=5000');stored.prepare('UPDATE generations SET error_text=? WHERE id=?').run('这个模型的供应商暂时不可用；用 muse-image 会自动换其他渠道',c.job_id);}finally{stored.close();}
 assert.equal((await s.job(c.job_id)).error.text,'这个模型现在不能用');
 before=s.jubian.calls.length;
 const d=await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'t4',prompt:PROMPT,carded:false}})).body.job_id);
 assert.equal(s.jubian.calls.length-before,1,'an unnamed job tries its one model');assert.equal(d.model,'gpt-image-2.6-sunburst');assert.equal(d.error.hint,undefined);
 assert.equal(d.error.text,'出图模型 gpt-image-2.6-sunburst 现在不能用（请求太多），没有自动换别的模型；要换就点名一个模型再试');
 assert.deepEqual(d.error.alternatives.map(item=>item.id).filter(id=>['gpt-image-2.6-sunburst','gpt-image-2.5-flare'].includes(id)),[],'failing models are not offered');
 assert.equal(d.attempts.length,1);assert.deepEqual({fen:d.cost.fen,state:d.cost.state},{fen:0,state:'exact'});
});

test('the quota stop refuses submits with its reason and leaves reads alone',async t=>{
 const reason='你本月的额度 ¥10 已用完（已用 ¥12），请找主人或管理员在管理台加额度';
 const at=1_795_000_000_000;
 const s=await setup(t,{stopList:{check:async id=>id==='blocked'?{reason}:id==='counted'?{reason,limitFen:1000,usedFen:1200,kind:'used_up',leadName:'王五'}:null,
  quota:async id=>id==='counted'?{month:'2026-11',limitFen:1000,usedFen:1200,unpriced:null,blocked:true,reason,kind:'used_up',leadName:'王五',enforced:true,generatedAt:at,stale:false}:{month:'2026-11',limitFen:id==='set'?50000:null,usedFen:id==='set'?1234:null,unpriced:id==='set'?2:null,blocked:false,enforced:true,generatedAt:at,stale:false}}});
 const refused=await s.call('POST','/api/muse/gen/image',{account:'blocked',body:{request_id:'q1',prompt:PROMPT,carded:false}});
 assert.equal(refused.status,402);assert.deepEqual(refused.body,{code:'quota_exhausted',reason});
 assert.equal(s.jubian.calls.length,0);
 assert.equal((await s.call('GET','/api/muse/gen/jobs',{account:'blocked'})).status,200);
 assert.equal((await s.call('POST','/api/muse/gen/image/quote',{account:'blocked',body:{prompt:PROMPT}})).status,200);
 assert.equal((await s.call('POST','/api/muse/gen/image',{body:{request_id:'q1',prompt:PROMPT,carded:false}})).status,202);
 const counted=await s.call('POST','/api/muse/gen/image',{account:'counted',body:{request_id:'q2',prompt:PROMPT,carded:false}});
 assert.equal(counted.status,402);assert.deepEqual(counted.body,{code:'quota_exhausted',reason,limit_fen:1000,left_fen:0,quota_kind:'used_up',lead_name:'王五'});
 const view=async account=>(await s.call('GET','/api/muse/gen/quota',{account})).body;
 assert.deepEqual(await view('counted'),{period:'month',month:'2026-11',limit_fen:1000,used_fen:1200,left_fen:0,unpriced:null,enforced:true,blocked:true,reason,quota_kind:'used_up',lead_name:'王五',as_of:new Date(at).toISOString(),stale:false});
 assert.deepEqual(await view('set'),{period:'month',month:'2026-11',limit_fen:50000,used_fen:1234,left_fen:48766,unpriced:2,enforced:true,blocked:false,as_of:new Date(at).toISOString(),stale:false});
 assert.deepEqual(await view('free'),{period:'month',month:'2026-11',limit_fen:null,used_fen:null,left_fen:null,unpriced:null,enforced:true,blocked:false,as_of:new Date(at).toISOString(),stale:false});
 assert.equal((await s.call('POST','/api/muse/gen/quota',{account:'free',body:{}})).status,405);
 const bare=await setup(t);
 assert.deepEqual((await bare.call('GET','/api/muse/gen/quota')).body,{period:'month',month:null,limit_fen:null,used_fen:null,left_fen:null,unpriced:null,enforced:false,blocked:false,as_of:null,stale:true});
});

test('videos must name a model, poll to the end, store the clip and price the reported tokens',async t=>{
 const jubian=fakeJubian({images:success(),submit:async()=>({taskId:'cgt-1',requestId:'jubianvidreq01'}),status:async(id,n)=>n<2?{state:'running'}:{state:'succeeded',resultUrl:'https://ark.example/v.mp4?sig=1',tokens:48038}});
 const s=await setup(t,{jubian});
 for(const model of [undefined,'muse-video']){
  const answer=await s.call('POST','/api/muse/gen/video',{body:{request_id:'v0',prompt:PROMPT,carded:false,...model?{model}:{}}});
  assert.equal(answer.status,400);assert.equal(answer.body.reason,'出视频要指定一个模型');
 }
 const upload=await s.call('POST','/api/muse/gen/upload',{body:{kind:'image',mime:'image/png',bytes:40,sha256:'a'.repeat(64)}});
 assert.equal(upload.status,200);s.tos.objects.set(s.tos.puts[0].key,{bytes:40,contentType:'image/png',data:png(8,8)});
 const sent=await s.call('POST','/api/muse/gen/video',{body:{request_id:'v1',model:'doubao-seedance-2-0-260128',prompt:PROMPT,refs:[upload.body.ref],resolution:'480p',duration_sec:5,carded:true}});
 assert.equal(sent.status,202);
 const done=await s.settled(sent.body.job_id);
 assert.equal(done.state,'done');assert.deepEqual(done.outputs,[{ref:`go_${sent.body.job_id.slice(3)}_0`,kind:'video',sec:5}]);
 assert.deepEqual(done.cost,{fen:221,yuan:'2.21',state:'exact',basis:'剧变 doubao-seedance-2-0-260128，按 token：48038（480p 5 秒）'});
 assert.equal(JSON.parse(s.store.get(sent.body.job_id).units_json).upstream_request_id,'jubianvidreq01','剧变\'s submit request id rides to the charge');
 const submit=s.jubian.calls.find(c=>c.op==='submit').input;
 assert.deepEqual({ratio:submit.ratio,durationSec:submit.durationSec,resolution:submit.resolution,audio:submit.audio},{ratio:'9:16',durationSec:5,resolution:'480p',audio:true});
 assert.equal(submit.images[0].role,'reference_image');assert.match(submit.images[0].url,/X-Tos-Signature/);
 assert.equal(s.tos.signed.find(item=>item.key===s.tos.puts[0].key).expiresSec,3600);
 const fetched=s.tos.fetches.at(-1);assert.equal(fetched.contentType,'video/mp4');assert.match(fetched.key,/\/0\.mp4$/);
 assert.equal((await s.call('POST','/api/muse/gen/video',{body:{request_id:'v2',model:'doubao-seedance-2-0-fast-260128',prompt:PROMPT,resolution:'1080p',carded:false}})).status,400);
 assert.equal((await s.call('POST','/api/muse/gen/video',{body:{request_id:'v3',model:'doubao-seedance-2-0-260128',prompt:PROMPT,duration_sec:16,carded:false}})).status,400);
});

test('an unavailable model is listed with its reason, refused at once, priced as unavailable and never tried or offered',async t=>{
 const models=validateGenModels(applyGenUnavailable(DEFAULT_GEN_MODELS,new Map([['doubao-seedance-2-0-fast-260128','无权限'],['gpt-image-2.6-sunburst','无权限']])));
 const jubian=fakeJubian({images:success(),submit:async()=>{throw new JubianGenError('upstream_quota',{status:402});}});
 const s=await setup(t,{jubian,models});
 const list=(await s.call('GET','/api/muse/gen/models')).body;
 const fast=list.video.models.find(m=>m.id==='doubao-seedance-2-0-fast-260128');
 assert.deepEqual({status:fast.status,reason:fast.reason},{status:'unavailable',reason:'无权限'});
 const head=list.image.models.find(m=>m.id==='gpt-image-2.6-sunburst');
 assert.deepEqual({status:head.status,reason:head.reason},{status:'unavailable',reason:'无权限'});
 assert.equal(list.image.logical.chain.includes('gpt-image-2.6-sunburst'),false);assert.equal(list.image.logical.current,'gpt-image-2.5-sunburst');
 const video=await s.call('POST','/api/muse/gen/video',{body:{request_id:'u1',model:'doubao-seedance-2-0-fast-260128',prompt:PROMPT,carded:false}});
 assert.equal(video.status,400);assert.deepEqual(video.body,{code:'model_unavailable',reason:'出视频模型 doubao-seedance-2-0-fast-260128 暂不可用：无权限'});
 const named=await s.call('POST','/api/muse/gen/image',{body:{request_id:'u2',model:'gpt-image-2.6-sunburst',prompt:PROMPT,carded:false}});
 assert.equal(named.status,400);assert.equal(named.body.code,'model_unavailable');
 const done=await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'u3',prompt:PROMPT,carded:false}})).body.job_id);
 assert.equal(done.state,'done');assert.equal(done.model,'gpt-image-2.5-sunburst');
 assert.deepEqual(s.jubian.calls.filter(c=>c.op==='images').map(c=>c.model),['gpt-image-2.5-sunburst'],'the unavailable channel is never tried');
 const estimate=(await s.call('POST','/api/muse/gen/video/estimate',{body:{items:[{model:'doubao-seedance-2-0-fast-260128',resolution:'480p',duration_sec:5,shots:2}]}})).body;
 assert.equal(estimate.fen,null);assert.match(estimate.basis,/暂不可用：无权限/);assert.deepEqual(estimate.items[0].unavailable,{reason:'无权限'});
 const failed=await s.settled((await s.call('POST','/api/muse/gen/video',{body:{request_id:'u4',model:'doubao-seedance-2-0-260128',prompt:PROMPT,carded:false}})).body.job_id);
 assert.equal(failed.error.kind,'upstream_unavailable');
 assert.ok(failed.error.alternatives.length>=1);assert.equal(failed.error.alternatives.some(item=>item.id==='doubao-seedance-2-0-fast-260128'),false);
 assert.equal(s.jubian.calls.filter(c=>c.op==='submit').length,1,'only the available model was submitted');
});

test('a video model 剧变 refuses is unavailable for the refusal hold, then offered again',async t=>{
 const jubian=fakeJubian({submit:async input=>{if(input.model==='doubao-seedance-2-0-fast-260128')throw new JubianGenError('supplier_refused',{status:403,code:'AccessDenied'});return {taskId:'cgt-ok'};},status:async()=>({state:'running'})});
 const s=await setup(t,{jubian,limits:{refusedHoldMs:3600000}});
 const fast='doubao-seedance-2-0-fast-260128',submit=id=>s.call('POST','/api/muse/gen/video',{body:{request_id:id,model:fast,prompt:PROMPT,resolution:'480p',carded:false}});
 const refused=await s.settled((await submit('h1')).body.job_id);
 assert.equal(refused.error.kind,'upstream_unavailable');
 const listed=async()=>(await s.call('GET','/api/muse/gen/models')).body.video.models.find(item=>item.id===fast);
 const held=await listed();
 assert.equal(held.status,'unavailable');assert.match(held.reason,/^供应商拒绝了这个模型，\d\d-\d\d \d\d:\d\d 后再试$/);assert.ok(Date.parse(held.until)>Date.now());
 const again=await submit('h2');
 assert.equal(again.status,400);assert.equal(again.body.code,'model_unavailable');assert.match(again.body.reason,/暂不可用：供应商拒绝了这个模型/);
 const estimate=(await s.call('POST','/api/muse/gen/video/estimate',{body:{items:[{model:fast,resolution:'480p',duration_sec:5,shots:1}]}})).body;
 assert.equal(estimate.fen,null);assert.match(estimate.items[0].unavailable.reason,/供应商拒绝了这个模型/);
 assert.equal(s.jubian.calls.filter(c=>c.op==='submit').length,1,'a held model is not sent to 剧变');
 s.offset.ms+=3600000;
 assert.equal((await listed()).status,'failing');
 assert.equal((await submit('h3')).status,202);
});

test('a content refusal or a rejected key does not hold a video model',async t=>{
 let mode;
 const jubian=fakeJubian({submit:async()=>{throw mode==='content'?new JubianGenError('content_rejected',{status:400,code:'InputTextSensitiveContentDetected'}):new JubianGenError('supplier_refused',{status:401});},status:async()=>({state:'running'})});
 const s=await setup(t,{jubian,limits:{refusedHoldMs:3600000}});
 const model='doubao-seedance-2-5-260628',submit=id=>s.call('POST','/api/muse/gen/video',{body:{request_id:id,model,prompt:PROMPT,resolution:'480p',carded:false}});
 const listed=async()=>(await s.call('GET','/api/muse/gen/models')).body.video.models.find(item=>item.id===model);
 mode='content';
 assert.equal((await s.settled((await submit('c1')).body.job_id)).error.kind,'content_rejected');
 assert.notEqual((await listed()).status,'unavailable');
 mode='key';
 assert.equal((await s.settled((await submit('c2')).body.job_id)).error.kind,'upstream_unavailable');
 const after=await listed();
 assert.equal(after.status,'failing');assert.equal(after.until,undefined);
 assert.equal((await submit('c3')).status,202);
});

test('a model note is listed with the model and nowhere else',async t=>{
 const NOTE='审核较严，涉及真人形象容易被拒';
 const models=validateGenModels(applyGenNotes(DEFAULT_GEN_MODELS,new Map([['doubao-seedance-2-5-260628',NOTE],['gpt-image-2-high','慢']])));
 const s=await setup(t,{jubian:fakeJubian({images:success(),submit:async()=>({taskId:'cgt-n'}),status:async()=>({state:'running'})}),models});
 const list=(await s.call('GET','/api/muse/gen/models')).body;
 assert.equal(list.video.models.find(m=>m.id==='doubao-seedance-2-5-260628').note,NOTE);
 assert.equal(list.video.models.find(m=>m.id==='doubao-seedance-2-0-260128').note,undefined);
 assert.equal(list.image.models.find(m=>m.id==='gpt-image-2-high').note,'慢');
 assert.equal(list.video.models.find(m=>m.id==='doubao-seedance-2-5-260628').status==='unavailable',false);
});

test('a model\'s quality sentence comes from the table, is listed with the model and travels with a failed video\'s alternatives',async t=>{
 const BEST='现在效果最好的模型',WEAKER='效果没有 2.5 好';
 const withQuality=(video,image={})=>({...DEFAULT_GEN_MODELS,
  video:{...DEFAULT_GEN_MODELS.video,models:DEFAULT_GEN_MODELS.video.models.map(m=>video[m.id]===undefined?m:{...m,quality:video[m.id]})},
  image:{...DEFAULT_GEN_MODELS.image,models:DEFAULT_GEN_MODELS.image.models.map(m=>image[m.id]===undefined?m:{...m,quality:image[m.id]})}});
 const models=validateGenModels(withQuality({'doubao-seedance-2-5-260628':BEST,'doubao-seedance-2-0-260128':WEAKER},{'gpt-image-2-high':'细节多，慢'}));
 for(const bad of ['',' 好',`好${'\n'}`,'x'.repeat(201),7])assert.throws(()=>validateGenModels(withQuality({'doubao-seedance-2-5-260628':bad})),/quality/,JSON.stringify(bad));
 assert.equal(validateGenModels(withQuality({'doubao-seedance-2-5-260628':'一，二=三'})).video.models.get('doubao-seedance-2-5-260628').quality,'一，二=三','commas and = are fine in the table');
 const jubian=fakeJubian({images:success(),submit:async()=>{throw new JubianGenError('upstream_quota',{status:402});},status:async()=>({state:'running'})});
 const s=await setup(t,{jubian,models});
 const list=(await s.call('GET','/api/muse/gen/models')).body;
 assert.equal(list.video.models.find(m=>m.id==='doubao-seedance-2-5-260628').quality,BEST);
 assert.equal(list.image.models.find(m=>m.id==='gpt-image-2.6-sunburst').quality,'首选，平时就用它；要哪个比例就直接出那个比例，能出哪些看 specs，不用裁','the built-in sentence where the test sets none');
 assert.equal(list.image.models.find(m=>m.id==='gpt-image-2-high').quality,'细节多，慢');
 const failed=await s.settled((await s.call('POST','/api/muse/gen/video',{body:{request_id:'q1',model:'doubao-seedance-2-0-260128',prompt:PROMPT,carded:false}})).body.job_id);
 assert.equal(failed.error.kind,'upstream_unavailable');
 assert.equal(failed.error.alternatives.find(item=>item.id==='doubao-seedance-2-5-260628').quality,BEST);
 assert.equal(failed.error.alternatives.some(item=>item.id==='doubao-seedance-2-0-260128'),false);
 assert.equal(list.video.resolution_note,'480p 便宜，是常用的');
 assert.throws(()=>validateGenModels({...DEFAULT_GEN_MODELS,video:{...DEFAULT_GEN_MODELS.video,resolutionNote:' '}}),/resolutionNote/);
});

test('the built-in table carries the owner\'s quality sentences: Seedance 2.5 first, 2.0 retired, fast and 2.5 flash unstable, gpt-image preferred',()=>{
 const table=validateGenModels(DEFAULT_GEN_MODELS),video=id=>table.video.models.get(id).quality,image=id=>table.image.models.get(id).quality;
 assert.equal(video('doubao-seedance-2-5-260628'),'现在效果最好，不管什么画风基本都用它');
 assert.equal(video('doubao-seedance-2-0-260128'),'老模型，已被 2.5 淘汰；只在用户特别要省预算，或者要 2.0 的画风时用；有观众反映 2.0 的 3D 画风更好');
 assert.equal(video('doubao-seedance-2-0-fast-260128'),'不稳定');
 assert.equal(video('doubao-seedance-2-5-flash-261115'),'不稳定');
 assert.equal(table.video.resolutionNote,'480p 便宜，是常用的');
 for(const id of table.image.models.keys())assert.equal(image(id),id.startsWith('gpt-image')?'首选，平时就用它；要哪个比例就直接出那个比例，能出哪些看 specs，不用裁':'gpt-image 做不了时再用',id);
});

test('/models lists the measured results beside the quality sentence: no data, counts of a thin sample, rates from ten finished jobs; a failed video\'s alternatives carry them',async t=>{
 const jubian=fakeJubian({images:success(),submit:async()=>{throw new JubianGenError('upstream_quota',{status:402});},status:async()=>({state:'running'})});
 const s=await setup(t,{jubian});
 const stats=async(kind,id)=>(await s.call('GET','/api/muse/gen/models')).body[kind].models.find(m=>m.id===id).stats;
 const NONE={window_days:30,jobs:0,done:0,failed:0,enough:false};
 assert.deepEqual(await stats('video','doubao-seedance-2-5-260628'),NONE,'a model nothing was measured for says so');
 assert.deepEqual(await stats('image','gpt-image-2-high'),NONE);
 let count=0;
 const add=(kind,model,status,fields={})=>{
  const at=Date.now()+s.offset.ms,id='gj_'+String(++count).padStart(24,'0');
  assert.ok(s.store.insert({id,account_id:'acct',request_id:'m'+count,params_hash:'h',kind,provider:'jubian',model,status,cost_state:'exact',units_json:'{}',outputs_json:'[]',attempts_json:'[]',params_json:'{}',carded:0,
   created_at:at,started_at:at,finished_at:at,...fields}));
 };
 for(let i=0;i<4;i++)add('video','doubao-seedance-2-5-260628','done',{cost_fen:700});
 add('video','doubao-seedance-2-5-260628','failed',{error_kind:'content_rejected',cost_fen:0});
 s.offset.ms+=61000;
 assert.deepEqual(await stats('video','doubao-seedance-2-5-260628'),{window_days:30,jobs:5,done:4,failed:1,enough:false},'five finished jobs are too few for a rate');
 for(let i=0;i<4;i++)add('video','doubao-seedance-2-5-260628','done',{cost_fen:800});
 add('video','doubao-seedance-2-5-260628','failed',{error_kind:'upstream_unavailable',cost_fen:0});
 add('video','doubao-seedance-2-5-260628','failed',{error_kind:'interrupted'});
 s.offset.ms+=1000;
 assert.equal((await stats('video','doubao-seedance-2-5-260628')).jobs,5,'the answer is kept for a minute');
 s.offset.ms+=61000;
 assert.deepEqual(await stats('video','doubao-seedance-2-5-260628'),{window_days:30,jobs:10,done:8,failed:2,enough:true,fail_rate:0.2,content_rejected:1,avg_cost_yuan:7.5});
 for(let i=0;i<10;i++)add('image','gpt-image-2-high','done',{cost_fen:20});
 add('image','gpt-image-2-high','done',{finished_at:Date.now()+s.offset.ms-31*86400000});
 s.offset.ms+=61000;
 assert.deepEqual(await stats('image','gpt-image-2-high'),{window_days:30,jobs:10,done:10,failed:0,enough:true,fail_rate:0,content_rejected:0,avg_cost_yuan:0.2},'a job finished before the window is not counted');
 const failed=await s.settled((await s.call('POST','/api/muse/gen/video',{body:{request_id:'st1',model:'doubao-seedance-2-0-260128',prompt:PROMPT,carded:false}})).body.job_id);
 assert.equal(failed.error.kind,'upstream_unavailable');
 const next=failed.error.alternatives.find(item=>item.id==='doubao-seedance-2-5-260628');
 assert.equal(next.stats.jobs,10,'an alternative carries its measured results');
 assert.equal(next.stats.fail_rate,0.2);
});

test('a video supplier failure offers alternatives and never resubmits; unanswered submits and lost tasks stay uncertain',async t=>{
 let mode;
 const jubian=fakeJubian({submit:async()=>{if(mode==='quota')throw new JubianGenError('upstream_quota',{status:402});if(mode==='timeout')throw new JubianGenError('timeout');return {taskId:'cgt-9'};},
  status:async()=>{throw new JubianGenError('not_found',{status:404});}});
 const s=await setup(t,{jubian});
 mode='quota';
 const a=await s.settled((await s.call('POST','/api/muse/gen/video',{body:{request_id:'w1',model:'doubao-seedance-2-0-260128',prompt:PROMPT,carded:false}})).body.job_id);
 assert.equal(a.state,'failed');assert.equal(a.error.kind,'upstream_unavailable');
 assert.equal(a.error.text,'供应商未接受这次请求；可核实的原因见诊断信息。');
 assert.deepEqual({code:a.error.diagnostic.code,admission:a.error.diagnostic.admission,http_status:a.error.diagnostic.http_status},
  {code:'VIDEO_BALANCE_OR_QUOTA',admission:'refused',http_status:402});
 assert.ok(a.error.alternatives.length>=1);assert.ok(a.error.alternatives.every(item=>item.id!=='doubao-seedance-2-0-260128'&&item.price.unit==='second'));
 assert.ok(a.error.alternatives.every(item=>item.price.by_resolution!==null&&typeof item.price.by_resolution==='object'),'each alternative carries its price per resolution');
 assert.deepEqual({fen:a.cost.fen,state:a.cost.state},{fen:0,state:'exact'});
 mode='timeout';
 const b=await s.settled((await s.call('POST','/api/muse/gen/video',{body:{request_id:'w2',model:'doubao-seedance-2-0-260128',prompt:PROMPT,carded:false}})).body.job_id);
 assert.equal(b.state,'uncertain');assert.equal(b.cost.state,'estimated');
 mode='ok';
 const c=await s.settled((await s.call('POST','/api/muse/gen/video',{body:{request_id:'w3',model:'doubao-seedance-2-0-260128',prompt:PROMPT,carded:false}})).body.job_id);
 assert.equal(c.state,'uncertain');assert.equal(c.error.text,'供应商查不到这个任务，结果不确定');
 assert.equal(s.jubian.calls.filter(call=>call.op==='submit').length,3);
});

test('MediaKit upscale and erase quote Muse\'s source length at Volcengine list prices and settle at MediaKit\'s output; both name our signed source',async t=>{
 let durationSec=12.4;
 const calls=[];
 const mediakit={async submitUpscale(input){calls.push(['upscale',input]);return {taskId:'mk-1'};},async submitErase(input){calls.push(['erase',input]);return {taskId:'mk-2'};},
  async status(kind){return {state:'succeeded',resultUrl:'https://mediakit.example/out.mp4',durationSec:kind==='upscale'?12.4:8};}};
 const s=await setup(t,{mediakit,probeVideo:async()=>({durationSec,frames:Math.round(durationSec*25)})});
 const upload=await s.call('POST','/api/muse/gen/upload',{body:{kind:'video',mime:'video/mp4',bytes:5_000_000,sha256:'b'.repeat(64)}});
 s.tos.objects.set(s.tos.puts[0].key,{bytes:5_000_000,contentType:'video/mp4'});
 const quote=await s.call('POST','/api/muse/gen/upscale/quote',{body:{source:upload.body.ref,source_seconds:12.4}});
 assert.deepEqual(quote.body,{fen:31,yuan:'0.31',source_seconds:12.4,basis:'MediaKit 画质提升，标准版 12.4 秒 × 每分钟 ¥0.75 × 系数 2（1080p）；按实际输出结算',model:'mediakit-upscale'});
 assert.ok(s.logs.includes(`[muse-gen] source ${upload.body.ref} length unreadable (no probe configured); using the length Muse read`));
 const up=await s.settled((await s.call('POST','/api/muse/gen/upscale',{body:{request_id:'u1',source:upload.body.ref,source_seconds:12.4,carded:false}})).body.job_id);
 assert.equal(up.state,'done');assert.deepEqual(up.cost,{fen:31,yuan:'0.31',state:'exact',basis:'MediaKit 画质提升标准版，按火山输出 12.4 秒、1080p'});
 assert.ok(s.logs.includes(`[muse-gen] job ${up.job_id} output frame rate and size unreadable (no probe configured); charged at the quoted frame rate and 1080p`));
 assert.ok(s.logs.some(line=>new RegExp(`^\\[muse-gen\\] job ${up.job_id} upscale done at \\d{4}-\\d\\d-\\d\\dT[0-9:.]+Z, [0-9.]+ s after it was created, [0-9.]+ s after it started$`).test(line)),'a finished job logs when it finished and how long it took');
 assert.equal(calls[0][1].resolution,'1080p');assert.equal(calls[0][1].clientToken,up.job_id);assert.match(calls[0][1].videoUrl,/X-Tos-Signature/);
 assert.equal(s.tos.signed[0].expiresSec,6*3600);
 durationSec=8;
 const er=await s.settled((await s.call('POST','/api/muse/gen/erase',{body:{request_id:'e1',source:upload.body.ref,source_seconds:8,region:{x:0,y:0.7,w:1,h:0.2},carded:false}})).body.job_id);
 assert.equal(er.state,'done');assert.deepEqual(er.cost,{fen:14,yuan:'0.14',state:'exact',basis:'MediaKit 字幕擦除精细化版，按火山输出 8 秒'});
 assert.deepEqual(calls[1][1].region,{x:0,y:0.7,w:1,h:0.2});
 assert.equal((await s.call('POST','/api/muse/gen/erase',{body:{request_id:'e2',source:upload.body.ref,source_seconds:8,region:{x:0.5,y:0,w:0.6,h:1},carded:false}})).status,400);
 const again=await s.call('POST','/api/muse/gen/upscale',{body:{request_id:'u2',source:up.outputs[0].ref,carded:false}});
 assert.equal(again.status,202,'a generated clip can be upscaled without Muse\'s reading');
 const stored=await s.call('POST','/api/muse/gen/upscale/quote',{body:{source:up.outputs[0].ref}});
 assert.deepEqual([stored.body.fen,stored.body.source_seconds],[31,12.4],'its stored length prices the quote');
 const checked=await s.call('POST','/api/muse/gen/upscale/quote',{body:{source:up.outputs[0].ref,source_seconds:20}});
 assert.equal(checked.body.source_seconds,12.4,'Muse\'s reading of a generated clip is only compared');
 assert.ok(s.logs.includes(`[muse-gen] source ${up.outputs[0].ref} length differs: Muse read 20 s, gateway read 12.4 s`));
});

test('a source neither Muse nor the gateway can measure is refused with 422 before anything is held or recorded',async t=>{
 const probe=async()=>({failed:'exit 1'});
 const mediakit={async submitUpscale(){return {taskId:'mk-1'};},async submitErase(){return {taskId:'mk-2'};},async status(){return {state:'running'};}};
 const s=await setup(t,{mediakit,probe});
 const upload=await s.call('POST','/api/muse/gen/upload',{body:{kind:'video',mime:'video/mp4',bytes:5_000_000,sha256:'e'.repeat(64)}});
 s.tos.objects.set(s.tos.puts.at(-1).key,{bytes:5_000_000,contentType:'video/mp4'});
 for(const [path,body] of [['upscale/quote',{}],['erase/quote',{}],['upscale',{request_id:'x1',carded:false}],['erase',{request_id:'x2',carded:false}]]){
  const answer=await s.call('POST','/api/muse/gen/'+path,{body:{source:upload.body.ref,...body}});
  assert.deepEqual([answer.status,answer.body],[422,{code:'source_length_unknown',reason:'量不出这段视频的时长，换个文件试试'}],path);
 }
 assert.ok(s.logs.includes(`[muse-gen] source ${upload.body.ref} length unreadable (exit 1); refused`));
 assert.equal((await s.call('GET','/api/muse/gen/jobs')).body.items.length,0,'no job is recorded, so nothing is held');
 assert.ok(!s.store.byRequest('acct','x1'));
});

test('an upscale or erase is charged at MediaKit\'s output length and the output\'s frame-rate and resolution rows; without a reported length its quote stands',async t=>{
 let phase='done',output={seconds:30,fps:50,width:1080,height:1920};const reported={upscale:30,erase:8};
 const probes=[];
 const probe=async url=>{probes.push(url);return url.includes('/muse-gen/out/')?output:{seconds:12.4,fps:25};};
 const mediakit={async submitUpscale(){return {taskId:'mk-1'};},async submitErase(){return {taskId:'mk-2'};},
  async status(kind){return phase==='running'?{state:'running'}:{state:'succeeded',resultUrl:'https://mediakit.example/out.mp4',...Number.isFinite(reported[kind])?{durationSec:reported[kind]}:{}};}};
 const s=await setup(t,{mediakit,probe});
 const upload=await s.call('POST','/api/muse/gen/upload',{body:{kind:'video',mime:'video/mp4',bytes:5_000_000,sha256:'d'.repeat(64)}});
 s.tos.objects.set(s.tos.puts.at(-1).key,{bytes:5_000_000,contentType:'video/mp4'});
 const upscale=async requestId=>s.settled((await s.call('POST','/api/muse/gen/upscale',{body:{request_id:requestId,source:upload.body.ref,carded:false}})).body.job_id);
 // Quoted at 12.4 s, 25 fps, 1080p (31 fen); MediaKit made 30 s at 50 fps, so the 1080p row's 31–60 fps column applies: 30/60 × 4 × ¥0.75.
 const up=await upscale('m1');
 assert.equal(s.store.get(up.job_id).quote_fen,31);
 assert.deepEqual(up.cost,{fen:150,yuan:'1.50',state:'exact',basis:'MediaKit 画质提升标准版，按火山输出 30 秒、1080p 50fps'});
 assert.ok(s.logs.includes(`[muse-gen] job ${up.job_id} output length differs: quoted 12.4 s, MediaKit reported 30 s`));
 assert.ok(s.logs.includes(`[muse-gen] job ${up.job_id} output frame rate differs: quoted 25 fps, output 50 fps`));
 assert.match(probes.at(-1),new RegExp(`/muse-gen/out/\\d{6}/${up.job_id}/0\\.mp4\\?X-Tos-Signature`),'the stored copy is read, never MediaKit\'s link');
 assert.equal(s.tos.signed.at(-1).expiresSec,300);
 const units=JSON.parse(s.store.get(up.job_id).units_json);
 assert.deepEqual([units.seconds,units.fps,units.gateway_seconds,units.gateway_fps,units.mediakit_seconds,units.output_fps,units.output_width,units.output_height,units.muse_seconds],
  [12.4,25,12.4,25,30,50,1080,1920,undefined],'the quote\'s readings stay beside the output\'s');
 assert.equal(up.outputs[0].sec,30,'the output keeps the length MediaKit reported');
 // An output whose short edge passes 1080 is in the 2k row; one that cannot be read is charged at the quote's frame rate and the requested resolution.
 reported.upscale=12.4;output={seconds:12.4,fps:25,width:2560,height:1440};
 const wide=await upscale('m2');
 assert.deepEqual(wide.cost,{fen:62,yuan:'0.62',state:'exact',basis:'MediaKit 画质提升标准版，按火山输出 12.4 秒、2k 25fps'});
 assert.ok(s.logs.includes(`[muse-gen] job ${wide.job_id} output resolution differs: requested 1080p, output 2560×1440 (2k)`));
 output={failed:'exit 1'};
 const unread=await upscale('m3');
 assert.deepEqual(unread.cost,{fen:31,yuan:'0.31',state:'exact',basis:'MediaKit 画质提升标准版，按火山输出 12.4 秒、1080p 25fps'});
 assert.ok(s.logs.includes(`[muse-gen] job ${unread.job_id} output frame rate and size unreadable (exit 1); charged at the quoted frame rate and 1080p`));
 // Without a reported length the quote is charged and no output is read.
 delete reported.upscale;const before=probes.length;
 const noLength=await upscale('m4');
 assert.deepEqual(noLength.cost,{fen:31,yuan:'0.31',state:'estimated',basis:'MediaKit 画质提升，火山没回输出时长，按报价扣'});
 assert.equal(probes.length,before,'nothing is read when MediaKit reported no length, since the quote stands');
 const er=await s.settled((await s.call('POST','/api/muse/gen/erase',{body:{request_id:'e1',source:upload.body.ref,carded:false}})).body.job_id);
 assert.deepEqual(er.cost,{fen:14,yuan:'0.14',state:'exact',basis:'MediaKit 字幕擦除精细化版，按火山输出 8 秒'});
 delete reported.erase;
 const erQuoted=await s.settled((await s.call('POST','/api/muse/gen/erase',{body:{request_id:'e2',source:upload.body.ref,carded:false}})).body.job_id);
 assert.deepEqual(erQuoted.cost,{fen:21,yuan:'0.21',state:'estimated',basis:'MediaKit 字幕擦除，火山没回输出时长，按报价扣'});
 // A job quoted before quotes needed a length is charged at MediaKit's length, and at its quote when MediaKit reported none.
 phase='running';reported.erase=8;
 const legacy=async requestId=>{
  const id=(await s.call('POST','/api/muse/gen/erase',{body:{request_id:requestId,source:upload.body.ref,carded:false}})).body.job_id;
  await waitFor(()=>s.store.get(id)?.upstream_task_id);
  assert.ok(s.store.update(id,{units_json:'{}'},['running']));return id;
 };
 const measured=await legacy('n3');phase='done';
 assert.deepEqual((await s.settled(measured)).cost,{fen:14,yuan:'0.14',state:'exact',basis:'MediaKit 字幕擦除精细化版，按火山回报 8 秒'});
 phase='running';delete reported.erase;
 const quoted=await legacy('n4');phase='done';
 assert.deepEqual((await s.settled(quoted)).cost,{fen:21,yuan:'0.21',state:'estimated',basis:'MediaKit 字幕擦除，火山没回时长，按报价估算'});
});

test('an uploaded MediaKit source is measured once through a short signed link; too long is refused, an unreadable one is read again',async t=>{
 const probes=[],lengths={};
 const probe=async url=>{probes.push(url);const ref=Object.keys(lengths).find(key=>url.includes(key));return lengths[ref];};
 const mediakit={async submitUpscale(){return {taskId:'mk-1'};},async submitErase(){return {taskId:'mk-2'};},async status(){return {state:'running'};}};
 const s=await setup(t,{mediakit,probe});
 const upload=async length=>{
  const answer=await s.call('POST','/api/muse/gen/upload',{body:{kind:'video',mime:'video/mp4',bytes:5_000_000,sha256:'c'.repeat(64)}});
  const key=s.tos.puts.at(-1).key;s.tos.objects.set(key,{bytes:5_000_000,contentType:'video/mp4'});lengths[answer.body.ref]=length;return answer.body.ref;
 };
 const fast=await upload({seconds:20,fps:50});
 const up=await s.call('POST','/api/muse/gen/upscale/quote',{body:{source:fast}});
 assert.deepEqual([up.body.fen,up.body.source_seconds,up.body.basis],[100,20,'MediaKit 画质提升，标准版 20 秒 × 每分钟 ¥0.75 × 系数 4（1080p 50fps）；按实际输出结算']);
 assert.equal((await s.call('POST','/api/muse/gen/erase/quote',{body:{source:fast}})).body.fen,34);
 assert.equal(probes.length,1,'an upload is measured once');
 assert.match(probes[0],/X-Tos-Signature/);assert.equal(s.tos.signed.at(-1).expiresSec,300);
 const long=await upload({seconds:700.4,fps:25});
 const refused=await s.call('POST','/api/muse/gen/upscale',{body:{request_id:'l1',source:long,carded:false}});
 assert.deepEqual([refused.status,refused.body.reason],[400,'源视频超过 10 分钟，请先剪短或分段再转']);
 const shorter=await s.call('POST','/api/muse/gen/upscale',{body:{request_id:'l2',source:long,source_seconds:590,carded:false}});
 assert.deepEqual([shorter.status,shorter.body.reason],[400,'源视频超过 10 分钟，请先剪短或分段再转'],'a shorter reading from Muse does not get past the gateway\'s');
 assert.ok(s.logs.includes(`[muse-gen] source ${long} length differs: Muse read 590 s, gateway read 700.4 s`));
 const broken=await upload({failed:'exit 1'});
 const quoted=await s.call('POST','/api/muse/gen/erase/quote',{body:{source:broken,source_seconds:30}});
 assert.deepEqual([quoted.body.fen,quoted.body.source_seconds],[50,30]);
 assert.ok(s.logs.includes(`[muse-gen] source ${broken} length unreadable (exit 1); using the length Muse read`));
 await s.call('POST','/api/muse/gen/erase/quote',{body:{source:broken,source_seconds:30}});
 assert.equal(probes.filter(url=>url.includes(broken)).length,2,'an unreadable upload is read again next time');
});

test('Muse\'s reading prices a job while it agrees with the gateway\'s; past 1 s or 2 % the longer length and the dearer frame-rate tier are charged and logged',async t=>{
 const lengths={};
 const probe=async url=>lengths[Object.keys(lengths).find(key=>url.includes(key))];
 const mediakit={async submitUpscale(){return {taskId:'mk-1'};},async submitErase(){return {taskId:'mk-2'};},async status(){return {state:'running'};}};
 const s=await setup(t,{mediakit,probe});
 const answer=await s.call('POST','/api/muse/gen/upload',{body:{kind:'video',mime:'video/mp4',bytes:5_000_000,sha256:'f'.repeat(64)}});
 s.tos.objects.set(s.tos.puts.at(-1).key,{bytes:5_000_000,contentType:'video/mp4'});
 const ref=answer.body.ref;lengths[ref]={seconds:20,fps:25};
 const quote=async(body,kind='upscale')=>s.call('POST',`/api/muse/gen/${kind}/quote`,{body:{source:ref,...body}});
 const agreed=(await quote({source_seconds:20.4,source_fps:29.97})).body;
 assert.deepEqual([agreed.source_seconds,agreed.fen],[20.4,51],'0.4 s apart on 20 s is within 1 s and 2 %');
 const short=(await quote({source_seconds:19.5})).body;
 assert.deepEqual([short.source_seconds,short.fen],[20,50],'0.5 s apart on 20 s is past 2 %, so the longer is charged');
 assert.ok(s.logs.includes(`[muse-gen] source ${ref} length differs: Muse read 19.5 s, gateway read 20 s`));
 assert.equal((await quote({source_seconds:25})).body.source_seconds,25);
 const fps=(await quote({source_seconds:20,source_fps:50})).body;
 assert.deepEqual([fps.fen,fps.basis],[100,'MediaKit 画质提升，标准版 20 秒 × 每分钟 ¥0.75 × 系数 4（1080p 50fps）；按实际输出结算']);
 assert.ok(s.logs.includes(`[muse-gen] source ${ref} frame rate differs: Muse read 50 fps, gateway read 25 fps`));
 assert.equal(s.logs.filter(line=>/^\[muse-gen\] source .* differs/.test(line)).length,3,'agreeing readings log nothing');
 assert.equal((await quote({source_seconds:20.0004})).body.source_seconds,20,'readings are rounded to three decimals');
 const SECONDS='source_seconds 要是大于 0 的秒数',FPS='source_fps 要是大于 0、不超过 1000 的帧率';
 for(const [body,reason,kind] of [[{source_seconds:0},SECONDS],[{source_seconds:null},SECONDS],[{source_seconds:'12'},SECONDS],[{source_seconds:0.0004},SECONDS],
  [{source_seconds:12,source_fps:0},FPS],[{source_seconds:12,source_fps:1001},FPS],[{source_seconds:12,source_fps:30},'擦字幕不收 source_fps，只带 source_seconds','erase']]){
  const refused=await quote(body,kind);
  assert.deepEqual([refused.status,refused.body.code,refused.body.reason],[400,'invalid_request',reason],JSON.stringify(body));
 }
 assert.equal((await s.call('POST','/api/muse/gen/upscale',{body:{request_id:'r1',source:ref,source_seconds:20,carded:false}})).status,202);
 const changed=await s.call('POST','/api/muse/gen/upscale',{body:{request_id:'r1',source:ref,source_seconds:20.4,carded:false}});
 assert.deepEqual([changed.status,changed.body.code],[409,'request_conflict'],'a retry carries the same reading');
});

const mediaProbe=async()=>({durationSec:8,frames:200});
const mediaSuccess={state:'succeeded',resultUrl:'https://mediakit.example/out.mp4',durationSec:8};
async function mediaSource(s,account='acct'){
 const upload=await s.call('POST','/api/muse/gen/upload',{account,body:{kind:'video',mime:'video/mp4',bytes:1000,sha256:'b'.repeat(64)}});
 assert.equal(upload.status,200);
 s.tos.objects.set(s.tos.puts.at(-1).key,{bytes:1000,contentType:'video/mp4'});
 return upload.body.ref;
}

test('MediaKit retries a rate-limit refusal from the stored queue after the gateway restarts',async t=>{
 const tokens=[],holds=[],charges=[],offset={ms:0},tos=fakeTos();
 const credit={reconcileGenHolds(){},genHold(input){holds.push(input.requestId);},genSettle(row){charges.push(row.request_id);}};
 const mediakit={
  async submitErase({clientToken}){
   tokens.push(clientToken);
   if(tokens.length===1)throw new MediaKitError('submitErase','throttled',{status:429,retryAfterMs:60_000});
   return {taskId:'mk-1'};
  },
  async status(){return mediaSuccess;},
 };
 const first=await setup(t,{mediakit,tos,offset,credit,probeVideo:mediaProbe});
 const source=await mediaSource(first);
 const receipt=(await first.call('POST','/api/muse/gen/erase',{body:{request_id:'retry',source_seconds:8,source,carded:false}})).body;
 await waitFor(()=>tokens.length===1&&first.store.get(receipt.job_id)?.status==='queued');
 assert.ok(JSON.parse(first.store.get(receipt.job_id).params_json).mediaKitRetryAt>Date.now());
 assert.deepEqual(charges,[]);
 await first.relay.close();
 const resumed=await setup(t,{mediakit,tos,offset,credit,probeVideo:mediaProbe,storeFile:join(first.root,'generations','generations.sqlite')});
 assert.equal(resumed.recovered.queued,1);
 assert.equal((await resumed.job(receipt.job_id)).state,'queued');
 assert.deepEqual(tokens,[receipt.job_id]);
 offset.ms=61_000;
 assert.equal((await resumed.settled(receipt.job_id)).state,'done');
 assert.deepEqual(tokens,[receipt.job_id,receipt.job_id]);
 assert.deepEqual([holds,charges],[['retry'],['retry']]);
 assert.deepEqual(tos.signed.map(item=>item.expiresSec),[21600,21600]);
});

test('MediaKit limits accepted tasks by kind and in total until a provider task completes',async t=>{
 const submitted=[],ready=new Set();
 const start=kind=>async({clientToken})=>{submitted.push({kind,clientToken});return {taskId:clientToken};};
 const mediakit={submitUpscale:start('upscale'),submitErase:start('erase'),async status(_kind,id){return ready.has(id)?mediaSuccess:{state:'running'};}};
 const s=await setup(t,{mediakit,probeVideo:mediaProbe,limits:{mediaKit:{total:2,erase:1,upscale:2,perAccount:2}}});
 const source=await mediaSource(s);
 const submit=async(kind,request_id)=>(await s.call('POST','/api/muse/gen/'+kind,{body:{source_seconds:8,source,request_id,carded:false}})).body.job_id;
 const eraseA=await submit('erase','erase-a'),eraseB=await submit('erase','erase-b');
 const upscaleA=await submit('upscale','up-a'),upscaleB=await submit('upscale','up-b');
 await waitFor(()=>submitted.length===2);
 assert.deepEqual(submitted.map(row=>row.clientToken),[eraseA,upscaleA]);
 assert.deepEqual([(await s.job(eraseB)).state,(await s.job(upscaleB)).state],['queued','queued']);
 ready.add(eraseA);
 await waitFor(()=>submitted.length===3);
 assert.equal(submitted[2].clientToken,eraseB);
 assert.equal((await s.job(upscaleB)).state,'queued');
 ready.add(upscaleA);
 await waitFor(()=>submitted.length===4);
 assert.equal(submitted[3].clientToken,upscaleB);
});

test('MediaKit account caps apply across both tools and leave room for a second account',async t=>{
 const submitted=[],ready=new Set();
 const start=async({clientToken})=>{submitted.push(clientToken);return {taskId:clientToken};};
 const mediakit={submitUpscale:start,submitErase:start,async status(_kind,id){return ready.has(id)?mediaSuccess:{state:'running'};}};
 const s=await setup(t,{mediakit,probeVideo:mediaProbe,limits:{mediaKit:{total:3,erase:3,upscale:3,perAccount:1}}});
 const first=await mediaSource(s),second=await mediaSource(s,'another');
 const submit=async(kind,request_id,account,source)=>{
  const receipt=await s.call('POST','/api/muse/gen/'+kind,{account,body:{source_seconds:8,source,request_id,carded:false}});
  assert.equal(receipt.status,202);
  return receipt.body.job_id;
 };
 const a=await submit('erase','a','acct',first);
 const b=await submit('upscale','b','acct',first);
 const c=await submit('upscale','c','another',second);
 await waitFor(()=>submitted.includes(c));
 assert.deepEqual(submitted,[a,c]);
 assert.equal((await s.job(b)).state,'queued');
 ready.add(a);
 await waitFor(()=>submitted.includes(b));
});

test('the same media entry offers a choice only while the shared slots are confirmed full',async t=>{
 const accepted=[],holds=[];
 const states=new Map();
 const submit=async({clientToken})=>{accepted.push(clientToken);return {taskId:clientToken};};
 const mediakit={submitErase:submit,submitUpscale:submit,async status(_kind,id){
  const state=states.get(id);
  if(state==='network')throw new MediaKitError('status','network');
  return state==='done'?mediaSuccess:{state:'running'};
 }};
 const credit={reconcileGenHolds(){},genHold(row){holds.push(row.requestId);},genSettle(){}};
 const s=await setup(t,{mediakit,credit,probeVideo:mediaProbe,limits:{mediaKit:{total:2,erase:2,upscale:2,perAccount:1}}});
 const source={};
 for(const acc of ['erase-owner','scale-owner','choice-owner','retry-owner'])source[acc]=await mediaSource(s,acc);
 const send=(kind,account,request_id,offer=true)=>s.call('POST','/api/muse/gen/'+kind+(offer?'?capacity=offer':''),{
  account,body:{source_seconds:8,source:source[account],request_id,carded:true}});
 const erase=await send('erase','erase-owner','erase');
 const upscale=await send('upscale','scale-owner','scale');
 assert.equal(erase.status,202);assert.equal(upscale.status,202);
 assert.equal(erase.body.media_capacity.limit,2);
 assert.equal(erase.body.media_queue.provider_accepted,null);
 await waitFor(()=>s.relay.status().mediaKit.confirmed===2);
 const full=await s.call('GET','/api/muse/gen/media-capacity',{account:'choice-owner'});
 assert.equal(full.status,200);assert.deepEqual([full.body.occupied,full.body.available,full.body.state],[2,0,'full']);
 for(const kind of ['erase','upscale']){
  const choice=await send(kind,'choice-owner',kind+'-choice');
  assert.equal(choice.status,409);assert.equal(choice.body.code,'mediakit_shared_capacity');assert.match(choice.body.reason,/剧变/);
  assert.equal(choice.body.media_capacity.state,'full');
  assert.equal(choice.body.media_options.jubian.operation,kind==='erase'?'erase_subtitle':'upscale');
  assert.equal(choice.body.media_options.jubian.quote,null);assert.ok(choice.body.media_options.muse.basis);
  assert.equal(s.store.byRequest('choice-owner',kind+'-choice'),undefined);
 }
 assert.deepEqual(holds,['erase','scale']);
 const repeats=await send('erase','erase-owner','erase');
 assert.equal(repeats.body.job_id,erase.body.job_id);
 const personal=await send('upscale','erase-owner','personal');
 assert.equal(personal.status,202);
 const wait=await send('upscale','choice-owner','upscale-choice',false);
 assert.equal(wait.status,202);
 assert.equal(s.store.get(wait.body.job_id).status,'queued');
 assert.deepEqual(wait.body.media_queue,{provider_accepted:false,earlier_waiting:1});
 assert.equal(wait.body.media_capacity.own_waiting,1);
 assert.deepEqual((await s.job(wait.body.job_id,'choice-owner')).media_queue,wait.body.media_queue);
 assert.equal((await s.call('GET','/api/muse/gen/jobs/'+wait.body.job_id,{account:'retry-owner'})).status,403);
 states.set(upscale.body.job_id,'network');
 await waitFor(()=>s.relay.status().mediaKit.confirmed===1);
 const uncertainCapacity=await s.call('GET','/api/muse/gen/media-capacity',{account:'retry-owner'});
 assert.equal(uncertainCapacity.body.state,'unconfirmed');
 const unconfirmed=await send('erase','retry-owner','network');
 assert.equal(unconfirmed.status,202);
 assert.equal(s.store.get(unconfirmed.body.job_id).status,'queued');
 assert.equal(accepted.length,2,'a failed query keeps its slot reserved for Muse');
 states.set(upscale.body.job_id,'done');
 await waitFor(()=>accepted.includes(wait.body.job_id));
 assert.ok(s.relay.status().mediaKit.peak>=2);assert.ok(s.relay.status().mediaKit.fullCount>=1);
 states.set(erase.body.job_id,'done');
 states.set(wait.body.job_id,'done');
 states.set(unconfirmed.body.job_id,'done');
 states.set(personal.body.job_id,'done');
 await s.settled(personal.body.job_id,'erase-owner');
 const restored=await send('erase','choice-owner','erase-choice');
 assert.equal(restored.status,202);
 assert.deepEqual(holds,['erase','scale','personal','upscale-choice','network','erase-choice']);
});

test('MediaKit polling survives intermittent 404 and throttling, and never publishes a frame mismatch',async t=>{
 const replies=['not_found','not_found','running','not_found','throttled','not_found','done'];
 const mediakit={async submitErase(){return {taskId:'mk-1'};},async status(){
  const reply=replies.shift();
  if(reply==='running')return {state:'running'};
  if(reply==='done')return mediaSuccess;
  throw new MediaKitError('status',reply);
 }};
 const probes=[];
 const probeVideo=async(_tos,key)=>{probes.push(key);return {durationSec:8,frames:key.includes('/out/')?197:200};};
 const s=await setup(t,{mediakit,probeVideo,limits:{pollMs:5}});
 const source=await mediaSource(s);
 const id=(await s.call('POST','/api/muse/gen/erase',{body:{source_seconds:8,source,request_id:'mismatch',carded:false}})).body.job_id;
 const failed=await s.settled(id);
 assert.equal(failed.state,'failed');
 assert.deepEqual(failed.error,{kind:'media_verification_failed',text:'成片的视频帧数与原片不符，请联系管理员核对'});
 assert.deepEqual(failed.outputs,[]);
 assert.equal(failed.cost.fen,0);
 assert.deepEqual(replies,[]);
 assert.equal(probes.length,2);
 const ref='go_'+id.slice(3)+'_0';
 assert.equal((await s.call('POST','/api/muse/gen/media',{body:{refs:[ref]}})).body.items[0].ok,false);
});

test('MediaKit queue expiration releases the hold while ambiguous submits stay uncertain',async t=>{
 const offset={ms:0},attempts=[];
 const mediakit={async submitErase(){
  attempts.push('submit');
  if(attempts.length===1)throw new MediaKitError('submitErase','throttled',{status:429,retryAfterMs:1000});
  throw new MediaKitError('submitErase','network',{uncertain:true});
 }};
 const s=await setup(t,{mediakit,offset,limits:{mediakitDeadlineMs:800}});
 const source=await mediaSource(s);
 const submit=async(request_id)=>(await s.call('POST','/api/muse/gen/erase',{body:{source_seconds:8,source,request_id,carded:false}})).body.job_id;
 const expires=await submit('expire');
 await waitFor(()=>attempts.length===1&&s.store.get(expires)?.status==='queued');
 offset.ms=1200;
 const expired=await s.settled(expires);
 assert.equal(expired.state,'failed');
 assert.equal(expired.cost.fen,0);
 assert.match(expired.error.text,/尚未提交/);
 const unknown=await s.settled(await submit('unknown'));
 assert.equal(unknown.state,'uncertain');
 assert.equal(attempts.length,2);
});

test('media links: owner, viewers, readiness, thumbnails and unknown refs',async t=>{
 let release;const gate=new Promise(resolve=>{release=resolve;});
 const jubian=fakeJubian({images:async(input,n)=>{if(n===2)await gate;return {images:[{b64:png(64,32).toString('base64')}]};}});
 const viewers={canSee:async(viewer,owner)=>viewer==='boss'||viewer==='lead'&&owner==='acct'};
 const s=await setup(t,{jubian,viewers});
 const done=await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'m1',prompt:PROMPT,carded:false}})).body.job_id);
 const pending=(await s.call('POST','/api/muse/gen/image',{body:{request_id:'m2',prompt:PROMPT,carded:false}})).body.job_id;
 const ref=done.outputs[0].ref,waiting=`go_${pending.slice(3)}_0`;
 const mine=await s.call('POST','/api/muse/gen/media',{body:{refs:[ref,waiting,'go_'+'0'.repeat(24)+'_0','nonsense',ref],size:'thumb'}});
 assert.equal(mine.status,200);assert.equal(mine.body.items.length,5);
 const [ok,notReady,missing,bad,repeat]=mine.body.items;
 assert.equal(ok.ok,true);assert.equal(ok.kind,'image');assert.equal(ok.mime,'image/png');assert.equal(ok.width,64);assert.equal(ok.height,32);assert.equal(ok.thumb,true);
 assert.match(ok.url,/x-tos-process=image\/resize,w_480/);assert.ok(Math.abs(ok.expires_at-(Math.floor(Date.now()/1000)+3600))<5);
 assert.deepEqual([notReady.code,missing.code,bad.code,repeat.ok],['not_ready','not_found','not_found',true]);
 const stranger=await s.call('POST','/api/muse/gen/media',{account:'stranger',body:{refs:[ref]}});
 assert.deepEqual(stranger.body.items[0],{ref,ok:false,code:'forbidden',reason:'你没有权限看这条生成记录（只有本人、上级、主人和管理员能看）'});
 assert.equal((await s.call('POST','/api/muse/gen/media',{account:'boss',body:{refs:[ref]}})).body.items[0].ok,true);
 assert.equal((await s.call('POST','/api/muse/gen/media',{account:'lead',body:{refs:[ref]}})).body.items[0].ok,true);
 assert.equal((await s.call('GET','/api/muse/gen/jobs/'+done.job_id,{account:'stranger'})).status,403);
 assert.equal((await s.call('GET','/api/muse/gen/jobs/'+done.job_id,{account:'lead'})).status,200);
 const full=await s.call('POST','/api/muse/gen/media',{body:{refs:[ref]}});assert.equal(full.body.items[0].thumb,undefined);assert.doesNotMatch(full.body.items[0].url,/x-tos-process/);
 assert.equal((await s.call('POST','/api/muse/gen/media',{body:{refs:Array(121).fill(ref)}})).status,400);
 assert.equal((await s.call('POST','/api/muse/gen/media',{body:{refs:[ref],size:'huge'}})).status,400);
 const upload=await s.call('POST','/api/muse/gen/upload',{account:'stranger',body:{kind:'image',mime:'image/png',bytes:10,sha256:'c'.repeat(64)}});
 assert.equal((await s.call('POST','/api/muse/gen/media',{body:{refs:[upload.body.ref]}})).body.items[0].code,'not_found','uploads are private to their owner');
 assert.equal((await s.call('POST','/api/muse/gen/image',{account:'stranger',body:{request_id:'m3',prompt:PROMPT,refs:[ref],carded:false}})).status,403,'references follow the same rule');
 release();await s.settled(pending);
});

test('uploads sign one PUT into our bucket and validate strictly',async t=>{
 const s=await setup(t);
 const ok=await s.call('POST','/api/muse/gen/upload',{body:{kind:'video',mime:'video/quicktime',bytes:1_000_000_000,sha256:'d'.repeat(64)}});
 assert.equal(ok.status,200);assert.match(ok.body.ref,/^gi_[0-9a-f]{24}$/);assert.match(ok.body.put_url,/^https:\/\/muse\.tos-cn-beijing\.volces\.com\/muse-gen\/in\/\d{6}\/gi_[0-9a-f]{24}\.mov\?/);
 assert.deepEqual(ok.body.headers,{'content-type':'video/quicktime'});assert.ok(ok.body.expires_at>Date.now()/1000+800);
 assert.deepEqual(s.tos.puts[0].contentLength,1_000_000_000);
 assert.equal(s.store.input(ok.body.ref).sha256,'d'.repeat(64));
 for(const body of [{kind:'image',mime:'image/png',bytes:21*1024*1024,sha256:'d'.repeat(64)},{kind:'image',mime:'image/gif',bytes:10,sha256:'d'.repeat(64)},{kind:'video',mime:'video/mp4',bytes:3*1024**3,sha256:'d'.repeat(64)},
  {kind:'image',mime:'image/png',bytes:10,sha256:'D'.repeat(64)},{kind:'image',mime:'image/png',bytes:10,sha256:'d'.repeat(64),name:'x.png'},{kind:'audio',mime:'image/png',bytes:10,sha256:'d'.repeat(64)}])
  assert.equal((await s.call('POST','/api/muse/gen/upload',{body})).status,400,JSON.stringify(body));
});

test('the list shows one person newest first, pages with a bound cursor, filters by prompt and checks who may see',async t=>{
 const s=await setup(t,{viewers:{canSee:async viewer=>viewer==='boss'}});
 const base=Date.now()-3600000;
 for(let i=0;i<5;i++)s.store.insert({id:'gj_'+String(i).padStart(24,'0'),account_id:'acct',request_id:'l'+i,params_hash:'h',kind:i===4?'video':'image',provider:'jubian',model:'m',status:'done',cost_state:'exact',cost_fen:i,
  prompt_preview:'Prompt '+i,prompt_head:(i%2?'Red fox ':'blue whale ')+i,project:i<2?'剧A':'剧B',units_json:'{}',outputs_json:'[]',attempts_json:'[]',params_json:'{}',carded:0,created_at:base+i*1000,started_at:base+i*1000});
 const first=await s.call('GET','/api/muse/gen/jobs?limit=2');
 assert.equal(first.status,200);assert.deepEqual(first.body.items.map(item=>item.job_id),['gj_'+'0'.repeat(23)+'4','gj_'+'0'.repeat(23)+'3']);
 assert.equal(first.body.items[0].prompt_preview,'Prompt 4');assert.equal(first.body.items[0].prompt,undefined);
 assert.ok(first.body.next);assert.ok(first.body.window.from&&first.body.window.to);
 const second=await s.call('GET','/api/muse/gen/jobs?limit=2&cursor='+first.body.next);
 assert.deepEqual(second.body.items.map(item=>item.job_id.at(-1)),['2','1']);
 assert.equal((await s.call('GET','/api/muse/gen/jobs?limit=2&q=fox&cursor='+first.body.next)).body.code,'cursor_mismatch');
 assert.deepEqual((await s.call('GET','/api/muse/gen/jobs?q=RED%20FOX')).body.items.map(item=>item.job_id.at(-1)),['3','1']);
 assert.deepEqual((await s.call('GET','/api/muse/gen/jobs?project=%E5%89%A7A&kind=image')).body.items.map(item=>item.job_id.at(-1)),['1','0']);
 assert.equal((await s.call('GET','/api/muse/gen/jobs?who=acct',{account:'stranger'})).status,403);
 assert.equal((await s.call('GET','/api/muse/gen/jobs?who=acct',{account:'boss'})).body.items.length,5);
 assert.equal((await s.call('GET','/api/muse/gen/jobs',{account:'stranger'})).body.items.length,0);
 const wide=await s.call('GET','/api/muse/gen/jobs?from=2026-01-01T00:00:00Z&to=2026-11-27T00:00:00%2B08:00');
 assert.equal(wide.status,200);assert.equal(Date.parse(wide.body.window.to)-Date.parse(wide.body.window.from),31*86400000);
 for(const query of ['?limit=51','?state=bogus','?who=a&who=b','?sort=x','?from=2026-01-01','?q='+'x'.repeat(51)])assert.equal((await s.call('GET','/api/muse/gen/jobs'+query)).status,400,query);
});

test('models list the logical image model first, concrete models with price and live status, and concrete video models only',async t=>{
 const jubian=fakeJubian({images:success(),models:ALL_IDS.filter(id=>id!=='gpt-image-2.5-flare')});
 const s=await setup(t,{jubian,mediakit:{}});
 await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'x1',prompt:PROMPT,carded:false}})).body.job_id);
 const {body}=await s.call('GET','/api/muse/gen/models');
 assert.deepEqual(body.image.logical,{id:'muse-image',default:true,chain:['gpt-image-2.6-sunburst','gpt-image-2.5-sunburst','gpt-image-2-high','gemini-3.1-flash-image'],current:'gpt-image-2.6-sunburst',switches:false,ratios:['1:1','2:3','3:4','9:16','16:9','21:9'],resolutions:['1K'],counts:[1,2,3,4]});
 const head=body.image.models.find(m=>m.id==='gpt-image-2.6-sunburst');
 assert.equal(head.status,'available');assert.ok(head.last_at);assert.equal(head.price.unit,'image');assert.equal(typeof head.price.yuan_per_unit,'number');
 assert.equal(body.image.models.some(m=>m.id==='gpt-image-2.5-flare'),false,'models 剧变 does not list are left out');
 assert.equal(body.image.models.find(m=>m.id==='gemini-3.1-flash-image').price.yuan_per_unit,0.09);
 assert.equal(body.video.logical,undefined);
 const seedance=body.video.models.find(m=>m.id==='doubao-seedance-2-0-260128');
 assert.equal(seedance.status,'unknown');assert.equal(seedance.price.unit,'second');assert.match(seedance.price.basis,/720p 每秒约/);assert.deepEqual(seedance.resolutions,['480p','720p','1080p']);
 // `by_resolution` carries the basis sentence's figures as numbers (yuan per second), one per priced resolution; the 480p one is the unit price.
 const byResolution=seedance.price.by_resolution,said=Object.fromEntries([...seedance.price.basis.matchAll(/(\d+p) 每秒约 ¥([\d.]+)/g)].map(([,r,y])=>[r,y]));
 assert.deepEqual(Object.keys(byResolution),Object.keys(said));assert.ok(Object.keys(byResolution).includes('480p'));
 for(const [resolution,yuan] of Object.entries(byResolution)){assert.equal(typeof yuan,'number');assert.equal(yuan.toFixed(2),said[resolution]);}
 assert.equal(seedance.price.yuan_per_unit,byResolution['480p']);
 assert.equal(body.video.models.find(m=>m.id==='doubao-seedance-2-5-260628').price.yuan_per_unit,null);
 assert.deepEqual(body.video.models.find(m=>m.id==='doubao-seedance-2-5-260628').price.by_resolution,{},'a model 剧变 does not price has no figures');
 // Upscale is listed per resolution (standard tool, ≤30 fps), its single price at the resolution a submit without one gets; erase is ¥1 a minute.
 assert.deepEqual(body.upscale,{resolutions:['720p','1080p','2k','4k'],max_seconds:600,
  price:{unit:'second',yuan_per_unit:0.025,basis:'标准版每分钟 ¥0.75 × 分辨率系数，30 帧以内：720p 每秒 ¥0.0125，1080p 每秒 ¥0.025，2k 每秒 ¥0.05，4k 每秒 ¥0.1；31–60 帧 ×2，60 帧以上 ×4；不选分辨率时按 1080p；按实际输出结算'},
  prices:[{resolution:'720p',yuan_per_unit:0.0125},{resolution:'1080p',yuan_per_unit:0.025},{resolution:'2k',yuan_per_unit:0.05},{resolution:'4k',yuan_per_unit:0.1}]});
 assert.deepEqual(body.erase,{max_seconds:600,price:{unit:'second',yuan_per_unit:1/60,basis:'精细化版每分钟 ¥1，按实际输出结算'}});
});

test('batch video estimates add up per item and name the item that cannot be priced, recording nothing',async t=>{
 const s=await setup(t);
 const ok=await s.call('POST','/api/muse/gen/video/estimate',{body:{items:[{model:'doubao-seedance-2-0-260128',resolution:'720p',duration_sec:5,shots:3},{model:'doubao-seedance-2-0-fast-260128',duration_sec:5,shots:2}]}});
 assert.equal(ok.status,200);assert.equal(ok.body.items[0].fen,1503);assert.equal(ok.body.fen,1503+ok.body.items[1].fen);
 // An item without a resolution is priced at 480p (owner 12-07: cheap and the common choice).
 const at480=(await s.call('POST','/api/muse/gen/video/estimate',{body:{items:[{model:'doubao-seedance-2-0-fast-260128',resolution:'480p',duration_sec:5,shots:2}]}})).body;
 assert.equal(ok.body.items[1].fen,at480.items[0].fen);assert.ok(ok.body.items[1].fen<2*Math.ceil(108900*37/1e6*100-1e-9),'cheaper than 720p');
 assert.equal(ok.body.items[0].cap_fen,1656);assert.equal(ok.body.cap_fen,ok.body.items[0].cap_fen+ok.body.items[1].cap_fen);
 const single=(await s.call('POST','/api/muse/gen/video/quote',{body:{model:'doubao-seedance-2-0-260128',prompt:PROMPT,resolution:'480p',duration_sec:5}})).body;
 assert.deepEqual([single.fen,single.cap_fen,single.cap_yuan],[233,233,'2.33']);
 const missing=await s.call('POST','/api/muse/gen/video/estimate',{body:{items:[{model:'doubao-seedance-2-0-260128',duration_sec:5,shots:1},{model:'doubao-seedance-2-5-260628',duration_sec:5,shots:1}]}});
 assert.equal(missing.body.fen,null);assert.equal(missing.body.yuan,null);assert.match(missing.body.basis,/第 2 项（doubao-seedance-2-5-260628）算不出价/);assert.equal(missing.body.items[0].fen,233,'480p, as the single 480p quote');
 assert.equal((await s.call('POST','/api/muse/gen/video/estimate',{body:{items:Array(201).fill({model:'doubao-seedance-2-0-260128',duration_sec:5,shots:1})}})).status,400);
 assert.equal((await s.call('POST','/api/muse/gen/video/estimate',{body:{items:[{model:'muse-video',duration_sec:5,shots:1}]}})).status,400);
 assert.equal((await s.call('GET','/api/muse/gen/jobs')).body.items.length,0);
});

test('restart: queued jobs run again, unanswered calls become uncertain, provider tasks resume polling',async t=>{
 const root=await mkdtemp(join(realpathSync(tmpdir()),'muse-gen-restart-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const file=join(root,'g','g.sqlite'),before=await openGenStore(file),time=Date.now();
 const row=(id,fields)=>({id:'gj_'+id.padStart(24,'0'),account_id:'acct',request_id:'r'+id,params_hash:'h',provider:'jubian',cost_state:'estimated',quote_fen:20,cost_fen:20,cost_basis:'报价',units_json:'{}',outputs_json:'[]',attempts_json:'[]',carded:0,created_at:time,started_at:time,...fields});
 before.insert(row('1',{kind:'image',model:'gpt-image-2.6-sunburst',status:'queued',params_json:JSON.stringify({prompt:PROMPT,ratio:'1:1',count:1,refs:[],chain:['gpt-image-2.6-sunburst'],explicit:false})}));
 before.insert(row('2',{kind:'image',model:'gpt-image-2.6-sunburst',status:'running',params_json:JSON.stringify({prompt:PROMPT})}));
 before.insert(row('3',{kind:'video',model:'doubao-seedance-2-0-260128',status:'running',upstream_task_id:'cgt-old',params_json:JSON.stringify({prompt:PROMPT,resolution:'720p',duration_sec:5})}));
 before.close();
 const jubian=fakeJubian({images:success(),status:async()=>({state:'succeeded',resultUrl:'https://ark.example/v.mp4',tokens:108000})});
 const s=await setup(t,{jubian,storeFile:file});
 assert.deepEqual(s.recovered,{interrupted:0,uncertain:1,queued:1,polling:1});
 assert.equal((await s.settled('gj_'+'1'.padStart(24,'0'))).state,'done');
 const lost=await s.job('gj_'+'2'.padStart(24,'0'));assert.equal(lost.state,'uncertain');assert.match(lost.cost.basis,/^报价/);
 const video=await s.settled('gj_'+'3'.padStart(24,'0'));assert.equal(video.state,'done');assert.equal(video.cost.fen,497);
 assert.deepEqual(s.jubian.calls.filter(call=>call.op==='status').map(call=>call.id),['cgt-old']);
 assert.equal(s.jubian.calls.filter(call=>call.op==='submit').length,0,'nothing is resubmitted');
});

test('closing aborts provider calls and records them as uncertain',async t=>{
 const jubian=fakeJubian({images:input=>new Promise((resolve,reject)=>{input.signal.addEventListener('abort',()=>reject(new JubianGenError('aborted')),{once:true});})});
 const root=await mkdtemp(join(realpathSync(tmpdir()),'muse-gen-close-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const file=join(root,'g','g.sqlite'),store=await openGenStore(file);
 const pricing=createGenPricing({fetchImpl:async()=>new Response(JSON.stringify(PRICES)),onWarn:()=>{}});await pricing.ready();
 const relay=createGenRelay({store,jubian,tos:fakeTos(),pricing,limits:{tickMs:10,closeWaitMs:1000}});relay.start();
 const server=http.createServer((req,res)=>{void relay.handle(req,res,{path:new URL(req.url,'http://x').pathname,session:{id:'acct',token:'t'}});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
 const errors=console.error;console.error=()=>{};t.after(()=>{console.error=errors;});
 const answer=await fetch(`http://127.0.0.1:${server.address().port}/api/muse/gen/image`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({request_id:'z1',prompt:PROMPT,carded:false})}).then(r=>r.json());
 await waitFor(()=>jubian.calls.length===1);
 relay.stopAdmission();
 const refused=await fetch(`http://127.0.0.1:${server.address().port}/api/muse/gen/image`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({request_id:'z2',prompt:PROMPT,carded:false})});
 assert.equal(refused.status,503);assert.equal((await refused.json()).code,'gateway_restarting');
 await relay.close();
 const after=await openGenStore(file);t.after(()=>after.close());
 assert.equal(after.get(answer.job_id).status,'uncertain');
});

test('routes answer 429 with Retry-After, 405, 404 and 503 when a part is missing',async t=>{
 const s=await setup(t,{mediakit:undefined});
 let last;for(let i=0;i<61;i++)last=await s.call('GET','/api/muse/gen/models');
 assert.equal(last.status,429);assert.equal(last.body.code,'rate_limited');assert.ok(Number(last.headers.get('retry-after'))>=1);
 assert.equal((await s.call('DELETE','/api/muse/gen/jobs')).status,405);
 assert.equal((await s.call('GET','/api/muse/gen/nothing')).status,404);
 assert.equal((await s.call('GET','/api/muse/gen/jobs/gj_'+'f'.repeat(24))).status,404);
 const missing=await s.call('POST','/api/muse/gen/upscale',{body:{request_id:'n1',source:'gi_'+'0'.repeat(24),carded:false}});
 assert.equal(missing.status,503);assert.deepEqual(missing.body,{code:'gen_not_configured',reason:'生成服务还没配置好'});
});

test('a finished image job keeps 剧变 request id beside its token usage, so its real charge can be looked up later',async t=>{
 const s=await setup(t,{jubian:fakeJubian({images:success({requestId:'202611280740386271597238268d9d6vGCWsZsS'})})});
 const first=await s.call('POST','/api/muse/gen/image',{body:{request_id:'charge-1',prompt:PROMPT,carded:false}});
 await s.settled(first.body.job_id);
 const units=JSON.parse(s.store.get(first.body.job_id).units_json);
 assert.equal(units.upstream_request_id,'202611280740386271597238268d9d6vGCWsZsS');assert.equal(units.tokens_in,82);
});

test('剧变\'s own charge for an image reaches its job as exact micro-yuan with a whole-fen ceiling; other keys and unfinished jobs stay as they were',async t=>{
 const upstream='202611280740386271597238268d9d6vGCWsZsS',relay={};
 const ledger=createCreditStore(new DatabaseSync(':memory:'),{migrate:true});
 const credit=createCredit({store:ledger,accounts:{ownerId:'acct',get:id=>({id}),list:()=>[{id:'acct'}]},mode:()=>'enforce',supplierUnmatchedMs:600000,onSupplierSettled:charge=>relay.current.supplierSettled(charge)});
 credit.transfer({actor:'acct',requestId:'fund-supplier',from:'company',to:'p:acct',fen:10000,via:'console'});
 const s=await setup(t,{credit,models:TOKEN_PRICED,jubian:fakeJubian({images:success({requestId:upstream})})});relay.current=s.relay;
 t.after(()=>ledger.close());
 const first=await s.call('POST','/api/muse/gen/image',{body:{request_id:'supplier-1',prompt:PROMPT,carded:false}});
 const estimate='剧变 gpt-image-2.6-sunburst，按 token：输入 82、输出 229（按价目倍率折算）';
 assert.deepEqual((await s.settled(first.body.job_id)).cost,{fen:5,yuan:'0.05',state:'estimated',basis:estimate});
 assert.equal(credit.supplierCharges([{requestId:upstream,micros:84100}]),1);
 assert.equal(ledger.charge('gen:acct:supplier-1').micros,84100);
 assert.equal(ledger.charge('gen:acct:supplier-1').price_version,'relay-test','the charge names the list version its estimate used');
 assert.deepEqual((await s.job(first.body.job_id)).cost,{fen:9,yuan:'0.09',state:'exact',basis:estimate+'；按剧变实际扣费 ¥0.0841 结算',micros:84100});
 assert.equal(credit.supplierCharges([{requestId:upstream,micros:41000}]),1,'剧变 reconciles the call');
 const listed=(await s.call('GET','/api/muse/gen/jobs')).body.items.find(item=>item.job_id===first.body.job_id);
 assert.deepEqual(listed.cost,{fen:5,yuan:'0.05',state:'exact',basis:estimate+'；按剧变实际扣费 ¥0.0410 结算',micros:41000},'the list shows the corrected total, and the basis names it once');
 const row=s.store.get(first.body.job_id);assert.deepEqual([row.cost_micros,row.cost_fen,row.cost_state],[41000,5,'exact']);
 assert.equal(s.relay.supplierSettled({key:'chat:supplier-1',micros:1}),false);
 assert.equal(s.relay.supplierSettled({key:'gen:acct:unknown',micros:1}),false);
 s.store.insert({id:'gj_'+'9'.repeat(24),account_id:'acct',request_id:'still-running',params_hash:'h',kind:'image',provider:'jubian',model:'m',status:'running',cost_fen:20,cost_state:'estimated',
  units_json:'{}',outputs_json:'[]',attempts_json:'[]',params_json:'{}',carded:0,created_at:1,started_at:1});
 assert.equal(s.relay.supplierSettled({key:'gen:acct:still-running',micros:1}),false);
 assert.equal(s.store.byRequest('acct','still-running').cost_micros,null);
 // An image 剧变 never charged above ¥0 within the wait is final at its quote: no 剧变 amount, and the basis says so once.
 const second=await s.call('POST','/api/muse/gen/image',{body:{request_id:'supplier-2',prompt:PROMPT,carded:false}});await s.settled(second.body.job_id);
 assert.equal(s.relay.supplierQuoted({key:'gen:acct:supplier-2',micros:200000}),true);
 assert.equal(s.relay.supplierQuoted({key:'gen:acct:supplier-2',micros:200000}),true);
 const quoted=s.store.get(second.body.job_id);
 assert.deepEqual([quoted.cost_fen,quoted.cost_state,quoted.cost_micros,quoted.cost_basis],[20,'exact',null,estimate+'；剧变一直没回实扣，按出图时的估价结算']);
 assert.equal(s.relay.supplierQuoted({key:'chat:supplier-2',micros:1}),false);assert.equal(s.relay.supplierQuoted({key:'gen:acct:unknown',micros:1}),false);
 await s.relay.close();
 assert.equal(s.relay.supplierSettled({key:'gen:acct:supplier-1',micros:1}),false,'a closed relay records nothing');
 assert.equal(s.relay.supplierQuoted({key:'gen:acct:supplier-2',micros:1}),false);
});

test('a hold above the actual cost settles at the actual cost: ledger, wallet and job record agree (P-B45)',async t=>{
 const ledger=createCreditStore(new DatabaseSync(':memory:'),{migrate:true});t.after(()=>ledger.close());
 const credit=createCredit({store:ledger,accounts:{ownerId:'acct',get:id=>({id}),list:()=>[{id:'acct'}]},mode:()=>'enforce'});
 credit.transfer({actor:'acct',requestId:'fund-hold',from:'company',to:'p:acct',fen:10000,via:'console'});
 const mediakit={async submitUpscale(){return {taskId:'mk-1'};},async submitErase(){return {taskId:'mk-2'};},async status(){return {state:'succeeded',resultUrl:'https://mediakit.example/out.mp4',durationSec:12.4};}};
 const s=await setup(t,{credit,mediakit,models:TOKEN_PRICED});
 const upload=await s.call('POST','/api/muse/gen/upload',{body:{kind:'video',mime:'video/mp4',bytes:5_000_000,sha256:'e'.repeat(64)}});
 s.tos.objects.set(s.tos.puts.at(-1).key,{bytes:5_000_000,contentType:'video/mp4'});
 const up=await s.settled((await s.call('POST','/api/muse/gen/upscale',{body:{request_id:'hold-1',source:upload.body.ref,source_seconds:12.4,carded:false}})).body.job_id);
 assert.equal(s.store.get(up.job_id).quote_fen,31,'an upscale holds its quote at the source length and settles at it');
 const charge=ledger.charge('gen:acct:hold-1');
 assert.deepEqual([charge.held,charge.micros,up.cost.fen,up.cost.state],[0,310000,31,'exact']);
 assert.deepEqual([ledger.wallet('p:acct').held,ledger.wallet('p:acct').spent],[0,310000],'the rest of the hold went back');
 const image=await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'hold-2',prompt:PROMPT,carded:false}})).body.job_id);
 assert.ok(s.store.get(image.job_id).quote_fen>image.cost.fen,'the image hold was above its cost');
 assert.deepEqual([ledger.charge('gen:acct:hold-2').held,ledger.charge('gen:acct:hold-2').micros],[0,image.cost.fen*10000]);
 assert.deepEqual([ledger.wallet('p:acct').held,ledger.wallet('p:acct').spent],[0,310000+image.cost.fen*10000]);
});

test('a model that answered with text instead of a picture fails as its own kind: retryable, nothing charged',async t=>{
 const jubian=fakeJubian({images:async()=>{throw classifyJubianFailure(400,JSON.stringify({error:{code:'upstream_text_reply',message:'I would rather describe it, for safety'}}));}});
 const s=await setup(t,{jubian});
 const view=await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'text-1',prompt:PROMPT,carded:false}})).body.job_id);
 assert.deepEqual([view.state,view.error],['failed',{kind:'upstream_text_reply',text:'模型这次回了文字、没出图，可以再试一次；没扣钱',retryable:true}]);
 assert.deepEqual([view.cost.fen,view.cost.state],[0,'exact']);
 assert.equal(jubian.calls.filter(call=>call.op==='images').length,1,'not sent again by the gateway');
});

test('a refused image attempt keeps 剧变 request id in its stored attempt and out of the job view',async t=>{
 const id='202611280740386271597238268d9d6vGCWsZsS';
 const s=await setup(t,{jubian:fakeJubian({images:async()=>{throw new JubianGenError('content_rejected',{status:400,requestId:id});}})});
 const first=await s.call('POST','/api/muse/gen/image',{body:{request_id:'charge-2',prompt:PROMPT,carded:false}});
 const view=await s.settled(first.body.job_id);
 assert.equal(view.state,'failed');assert.equal(view.error.kind,'content_rejected');
 assert.deepEqual(JSON.parse(s.store.get(first.body.job_id).attempts_json).map(item=>item.upstream_request_id),[id]);
 assert.doesNotMatch(JSON.stringify(view),new RegExp(id));
});

test('a finished video whose output was not stored reads its task again for a fresh address and is delivered',async t=>{
 let reads=0,fails=4;
 const tos=fakeTos(),store=tos.fetchFromUrl;
 tos.fetchFromUrl=async(key,url,options)=>{if(fails-->0)throw Object.assign(Error('tos down'),{code:'server_error'});return store.call(tos,key,url,options);};
 const jubian=fakeJubian({submit:async()=>({taskId:'cgt-r'}),status:async()=>({state:'succeeded',resultUrl:`https://ark.example/v.mp4?sig=${++reads}`,tokens:50639,durationSec:5.04})});
 const s=await setup(t,{jubian,tos,limits:{refetchTries:2,refetchMs:30}});
 const sent=await s.call('POST','/api/muse/gen/video',{body:{request_id:'r1',model:'doubao-seedance-2-0-260128',prompt:PROMPT,resolution:'480p',carded:false}});
 const done=await s.settled(sent.body.job_id);
 assert.equal(done.state,'done');assert.equal(done.outputs.length,1);
 assert.equal(reads,2,'the task is read again after the first copy failed');
 assert.match(s.tos.fetches.at(-1).url,/sig=2$/,'the stored copy came from the fresh address');
 assert.equal(JSON.parse(s.store.get(sent.body.job_id).units_json).output_refetches,1);
 assert.ok(s.logs.some(line=>/output not stored; reading the task again in 0 s \(1 of 2\)/.test(line)));
});

test('a finished video whose output is never stored ends failed, keeps the gateway amount and asks for the original and its charge to be checked',async t=>{
 let reads=0;
 const tos=fakeTos();tos.fetchFromUrl=async()=>{throw Object.assign(Error('tos down'),{code:'server_error'});};
 const jubian=fakeJubian({submit:async()=>({taskId:'cgt-l'}),status:async()=>({state:'succeeded',resultUrl:`https://ark.example/v.mp4?sig=${++reads}`,tokens:50639,durationSec:5.04})});
 const s=await setup(t,{jubian,tos,limits:{refetchTries:2,refetchMs:30}});
 const sent=await s.call('POST','/api/muse/gen/video',{body:{request_id:'l1',model:'doubao-seedance-2-0-260128',prompt:PROMPT,resolution:'480p',carded:false}});
 const lost=await s.settled(sent.body.job_id);
 assert.equal(lost.state,'failed');assert.equal(lost.error.kind,'storage_failed');
 assert.equal(lost.error.text,'供应商报告任务完成，但成品传输或存储失败；请核对原单及费用。');assert.doesNotMatch(lost.error.text,/退款/);
 assert.deepEqual({code:lost.error.diagnostic.code,stage:lost.error.diagnostic.stage},{code:'VIDEO_OUTPUT_STORAGE',stage:'output_storage'});
 assert.equal(reads,3,'the first read and two more');
 assert.equal(lost.cost.fen,233);
 assert.equal(JSON.parse(s.store.get(sent.body.job_id).units_json).output_lost,true);
 assert.ok(s.logs.some(line=>/output not stored after 3 reads of the task; gateway amount 233 fen \(\w+\); supplier charge requires reconciliation/.test(line)));
 assert.ok(s.logs.some(line=>/^\[muse-gen\] job gj_\w+ video failed storage_failed at \S+Z, [0-9.]+ s after it was created, [0-9.]+ s after it started$/.test(line)));
});

test('a video job that names shots records its clip before it runs and lands it in place when done',async t=>{
 let finish=false;
 const jubian=fakeJubian({images:success(),submit:async input=>({taskId:input.prompt.includes('拒绝')?'cgt-no':'cgt-ok'}),
  status:async id=>id==='cgt-no'?{state:'failed',errorCode:'content risk'}:finish?{state:'succeeded',resultUrl:'https://ark.example/v.mp4?sig=1',tokens:48038,durationSec:5.04}:{state:'running',progress:0.4}});
 const projects=createVideoProjectStore(new DatabaseSync(':memory:'));
 const project=projects.createProject({owner:'acct',name:'新婚夜替嫁'}),episode=projects.createEpisode({project_id:project.id,number:3});
 const shots=[1,2,3].map(n=>projects.createShot({episode_id:episode.id,seconds:2,prompt:'镜头 '+n}));
 const s=await setup(t,{jubian,videoProjects:projects});
 const body={model:'doubao-seedance-2-0-260128',prompt:PROMPT,resolution:'480p',duration_sec:5,carded:true};
 const apart=await s.call('POST','/api/muse/gen/video',{body:{...body,request_id:'c0',clip:{project_id:project.id,episode_id:episode.id,shot_ids:[shots[0].id,shots[2].id]}}});
 assert.equal(apart.status,400);assert.equal(apart.body.reason,'一条片子只能对上相邻的镜头');
 const stranger=await s.call('POST','/api/muse/gen/video',{account:'other',body:{...body,request_id:'c0',clip:{project_id:project.id,episode_id:episode.id,shot_ids:[shots[0].id]}}});
 assert.equal(stranger.status,403);
 assert.equal(s.jubian.calls.filter(c=>c.op==='submit').length,0,'nothing is sent before the place is checked');
 const sent=await s.call('POST','/api/muse/gen/video',{body:{...body,request_id:'c1',clip:{project_id:project.id,episode_id:episode.id,shot_ids:[shots[1].id,shots[0].id],ask:'第 3 集 · 镜头 1–2 · 推近慢一点',via:'console'}}});
 assert.equal(sent.status,202);
 const clip=projects.clipByJob(sent.body.job_id);
 assert.deepEqual(clip.shots,[shots[0].id,shots[1].id]);assert.equal(clip.entrance,'ours');assert.equal(clip.prompt,PROMPT);assert.equal(clip.via,'console');
 const bogus=await s.call('POST','/api/muse/gen/video',{body:{...body,request_id:'c9',clip:{project_id:project.id,episode_id:episode.id,shot_ids:[shots[0].id],via:'jubian_web'}}});
 assert.equal(bogus.status,400);assert.equal(bogus.body.reason,'clip.via 要是 muse 或 console');
 assert.deepEqual(clip.model,{model:'doubao-seedance-2-0-260128',resolution:'480p',ratio:'9:16',seconds:5,audio:true});
 await waitFor(()=>projects.clipByJob(sent.body.job_id).state==='running');
 const again=await s.call('POST','/api/muse/gen/video',{body:{...body,request_id:'c1',clip:{project_id:project.id,episode_id:episode.id,shot_ids:[shots[0].id,shots[1].id]}}});
 assert.equal(again.body.job_id,sent.body.job_id,'a resend returns the receipt and records no second clip');
 assert.equal(projects.listClips({episode_id:episode.id}).length,1);
 finish=true;
 assert.equal((await s.settled(sent.body.job_id)).state,'done');
 const landed=projects.clipByJob(sent.body.job_id);
 assert.equal(landed.state,'done');assert.equal(landed.cost_fen,221);assert.equal(landed.cost_state,'exact');assert.match(landed.media.tos_key,/^muse-gen\/out\/.+\/0\.mp4$/);
 assert.equal(projects.getEpisode(episode.id).shots[0].chosen.id,landed.id);
 const target={key:landed.media.tos_key,jobId:sent.body.job_id,account:'acct'};
 assert.match(s.relay.presignOutput(target).url,/X-Tos-Signature/);
 assert.equal(s.relay.imageOutput(`go_${sent.body.job_id.slice(3)}_0`),undefined,'a video is not a picture for an asset');
 assert.equal(s.relay.presignOutput({...target,key:'muse-gen/in/x.png'}),undefined);
 assert.equal(s.relay.presignOutput({...target,jobId:'gj_0000000000000000'}),undefined);
 assert.equal(s.relay.presignOutput({...target,account:'other'}),undefined);
 assert.equal(s.relay.presignOutput({...target,key:target.key.replace(/0\.mp4$/,'1.mp4')}),undefined);
 const rejected=await s.call('POST','/api/muse/gen/video',{body:{...body,request_id:'c2',prompt:'会被拒绝的提示词',clip:{project_id:project.id,episode_id:episode.id,shot_ids:[shots[2].id],replaces:landed.id}}});
 assert.equal((await s.settled(rejected.body.job_id)).state,'failed');
 const failed=projects.clipByJob(rejected.body.job_id);
 assert.equal(failed.state,'failed');assert.ok(failed.reason);assert.equal(failed.replaces,landed.id);
 assert.equal(projects.getEpisode(episode.id).shots[2].chosen,null);
});

test('clip picture snapshots must match authorized submitted references and survive original recovery',async t=>{
 const projects=createVideoProjectStore(new DatabaseSync(':memory:'));
 const project=projects.createProject({owner:'acct',name:'合成历史引用',members:['member']}),episode=projects.createEpisode({project_id:project.id,number:1});
 const shot=projects.createShot({episode_id:episode.id,seconds:5,prompt:'合成镜头',assets:[{asset:'合成人物',version:null}]});
 let holds=0;
 const credit={genHold(){holds++;return null;},genSettle(){},reconcileGenHolds(){}};
 const jubian=fakeJubian({submit:async()=>({taskId:'synthetic-history'}),status:async()=>({state:'succeeded',resultUrl:'https://ark.example/history.mp4',tokens:100,durationSec:5})});
 const s=await setup(t,{videoProjects:projects,jubian,credit,start:false});
 const ref=await uploadedImage(s);
 const asset={asset:'合成人物',version:2,kind:'character',snapshot:{id:'character-1',account:'acct',ref}};
 const body={request_id:'asset-history',model:'doubao-seedance-2-0-260128',prompt:'合成历史镜头',resolution:'480p',duration_sec:5,carded:true,refs:[ref],
  clip:{project_id:project.id,episode_id:episode.id,shot_ids:[shot.id],via:'console',assets:[asset]}};
 const forged={...body,clip:{...body.clip,assets:[{...asset,snapshot:{...asset.snapshot,ref:'go_'+'f'.repeat(24)+'_0'}}]}};
 for(const path of ['/api/muse/gen/video/quote','/api/muse/gen/video']){
  const denied=await s.call('POST',path,{body:forged});assert.equal(denied.status,400);assert.match(denied.body.reason,/快照要和本次参考图一致/);
 }
 const privateInput=await s.call('POST','/api/muse/gen/video',{account:'member',body});
 assert.equal(privateInput.status,400);assert.equal(privateInput.body.reason,'参考文件不存在或还没上传','project membership does not grant access to a private input');
 const missingIdentity={...body,clip:{...body.clip,assets:[{...asset,snapshot:{...asset.snapshot,account:null}}]}};
 assert.equal((await s.call('POST','/api/muse/gen/video',{body:missingIdentity})).status,400);
 assert.equal(holds,0);assert.equal(s.store.byRequest('acct',body.request_id),undefined);assert.equal(jubian.calls.length,0);
 const {refs:_refs,...firstFrame}=body;
 assert.equal((await s.call('POST','/api/muse/gen/video/quote',{body:{...firstFrame,first_frame:ref}})).status,200,'a saved first frame is also an authorized image actually used');
 const accepted=await s.call('POST','/api/muse/gen/video',{body});assert.equal(accepted.status,202);assert.equal(holds,1);
 assert.deepEqual(projects.clipByJob(accepted.body.job_id).assets,[asset]);
 projects.updateShot(shot.id,shot.rev,{assets:[{asset:'合成人物',version:1}]});
 const recovered=await s.call('POST','/api/muse/gen/video',{body:{...body,receipt_only:true}});
 assert.equal(recovered.body.job_id,accepted.body.job_id);assert.equal(holds,1);
 const originalOnly=await s.call('POST','/api/muse/gen/video',{body:{...forged,receipt_only:true}});
 assert.equal(originalOnly.status,202);assert.equal(originalOnly.body.job_id,accepted.body.job_id);
 assert.deepEqual(projects.clipByJob(accepted.body.job_id).assets,[asset],'receipt metadata cannot replace the original snapshot');
 assert.equal((await s.call('POST','/api/muse/gen/video',{body:{...body,refs:[],receipt_only:true}})).status,409,'changed provider inputs cannot reuse the request');
 assert.equal((await s.call('POST','/api/muse/gen/video',{account:'member',body:{...body,receipt_only:true}})).status,404);
 assert.equal((await s.call('POST','/api/muse/gen/media',{account:'member',body:{refs:[ref]}})).body.items[0].code,'not_found');
 s.relay.start();assert.equal((await s.settled(accepted.body.job_id)).state,'done');
 assert.deepEqual(projects.clipByJob(accepted.body.job_id).assets,[asset]);
 assert.equal(jubian.calls.filter(call=>call.op==='submit').length,1);
 await s.relay.close();
 const never=fakeJubian({submit:async()=>{assert.fail('recovering a completed video cannot submit again');}});
 const reopened=await setup(t,{videoProjects:projects,jubian:never,credit,storeFile:join(s.root,'generations','generations.sqlite')});
 await reopened.recovered;
 const receipt=await reopened.call('POST','/api/muse/gen/video',{body:{...body,receipt_only:true}});
 assert.equal(receipt.body.job_id,accepted.body.job_id);assert.equal(receipt.body.state,'done');
 assert.deepEqual(projects.clipByJob(accepted.body.job_id).assets,[asset]);assert.equal(holds,1);assert.equal(never.calls.length,0);
 await reopened.relay.close();projects.close();
});

test('a clip named while video projects are off is refused before anything is charged',async t=>{
 const s=await setup(t,{jubian:fakeJubian({images:success(),submit:async()=>({taskId:'x'}),status:async()=>({state:'running'})})});
 const answer=await s.call('POST','/api/muse/gen/video',{body:{request_id:'d1',model:'doubao-seedance-2-0-260128',prompt:PROMPT,carded:true,clip:{project_id:'pj_0000000000000000',episode_id:'ep_0000000000000000',shot_ids:['sh_0000000000000000']}}});
 assert.equal(answer.status,400);assert.match(answer.body.reason,/视频项目还没开/);
 assert.equal(s.jubian.calls.length,0);
});

test('a rejected generation write restores the balance and the same request can be retried',async t=>{
 const ledger=createCreditStore(new DatabaseSync(':memory:'),{migrate:true,migrate:true});
 const credit=createCredit({store:ledger,accounts:{ownerId:'acct',get:id=>({id}),list:()=>[{id:'acct'}]},mode:()=>'enforce'});
 credit.transfer({actor:'acct',requestId:'fund-write-test',from:'company',to:'p:acct',fen:10000,via:'console'});
 const s=await setup(t,{credit,limits:{imageTotal:0}});
 t.after(()=>ledger.close());
 const raw=new DatabaseSync(join(s.root,'generations','generations.sqlite'));
 try{
  raw.exec("CREATE TRIGGER fail_insert BEFORE INSERT ON generations BEGIN SELECT RAISE(ABORT,'fixture'); END");
  const body={request_id:'gen-write',prompt:PROMPT,carded:false};
  const send=()=>s.call('POST','/api/muse/gen/image',{body});
  assert.equal((await send()).status,500);
  assert.equal(ledger.wallet('p:acct').held,0);
  assert.equal(ledger.charge('gen:acct:gen-write'),null);
  assert.equal(s.store.byRequest('acct','gen-write'),undefined);
  assert.equal(s.jubian.calls.length,0);
  raw.exec('DROP TRIGGER fail_insert');
  const receipt=await send();
  assert.equal(receipt.status,202);
  assert.equal(s.store.get(receipt.body.job_id).status,'queued');
  assert.ok(ledger.wallet('p:acct').held>0);
  assert.equal(ledger.charge('gen:acct:gen-write').state,'held');
 }finally{raw.close();}
});

test('concurrent generation requests cannot release the winning request hold',async t=>{
 for(const conflict of [false,true])await t.test(conflict?'different parameters':'same parameters',async child=>{
  const ledger=createCreditStore(new DatabaseSync(':memory:'),{migrate:true,migrate:true});
  const credit=createCredit({store:ledger,accounts:{ownerId:'acct',get:id=>({id}),list:()=>[{id:'acct'}]},mode:()=>'enforce'});
  credit.transfer({actor:'acct',requestId:'fund-race',from:'company',to:'p:acct',fen:10000,via:'console'});
  const gates=[Promise.withResolvers(),Promise.withResolvers()],entered=Promise.withResolvers();let checked=0;
  const stopList={check(){const i=checked++;if(checked===2)entered.resolve();return gates[i].promise;}};
  const s=await setup(child,{credit,stopList,limits:{imageTotal:0}});
  child.after(()=>ledger.close());
  const body={request_id:'same-request',prompt:PROMPT,carded:false};
  const requests=[s.call('POST','/api/muse/gen/image',{body}),s.call('POST','/api/muse/gen/image',{body:{...body,...conflict?{prompt:'另一个镜头'}:{}}})];
  const first=Promise.race(requests);
  try{
   await entered.promise;gates[0].resolve(null);
   const accepted=await first;assert.equal(accepted.status,202);
   const held=ledger.wallet('p:acct');assert.ok(held.held>0);
   gates[1].resolve(null);
   const answers=await Promise.all(requests);
   assert.deepEqual(answers.map(answer=>answer.status).sort(),conflict?[202,409]:[202,202]);
   assert.deepEqual(ledger.wallet('p:acct'),held);
   assert.equal(ledger.charge('gen:acct:same-request').state,'held');
   if(!conflict)assert.equal(answers[0].body.job_id,answers[1].body.job_id);
   assert.equal(s.jubian.calls.length,0);
  }finally{for(const gate of gates)gate.resolve(null);await Promise.allSettled(requests);}
 });
});

test('#43 concurrent video receipts share one clip, upstream call and ledger charge',async t=>{
 const ledger=createCreditStore(new DatabaseSync(':memory:'),{migrate:true});
 let s,projects;
 t.after(async()=>{if(s)await s.relay.close();projects?.close();ledger.close();});
 const credit=createCredit({store:ledger,accounts:{ownerId:'acct',get:id=>({id}),list:()=>[{id:'acct'}]},mode:()=>'enforce'});
 credit.transfer({actor:'acct',requestId:'fund-video-pair',from:'company',to:'p:acct',fen:10000,via:'console'});
 projects=createVideoProjectStore(new DatabaseSync(':memory:'));
 const project=projects.createProject({owner:'acct',name:'合成并发镜头'}),episode=projects.createEpisode({project_id:project.id,number:1});
 const shot=projects.createShot({episode_id:episode.id,seconds:5,prompt:'合成镜头'});
 const entered=Promise.withResolvers(),release=Promise.withResolvers();let checked=0;
 const stopList={async check(){if(++checked===2)entered.resolve();await release.promise;return null;}};
 const jubian=fakeJubian({submit:async()=>({taskId:'cgt-synthetic-once'}),status:async()=>({state:'succeeded',resultUrl:'https://ark.example/synthetic.mp4',tokens:48038,durationSec:5})});
 s=await setup(t,{credit,stopList,jubian,videoProjects:projects});
 const body={request_id:'wg-'+'b'.repeat(48),model:'doubao-seedance-2-0-260128',prompt:'合成镜头',resolution:'480p',duration_sec:5,carded:true,
  clip:{project_id:project.id,episode_id:episode.id,shot_ids:[shot.id],via:'console'}};
 const quote=await s.call('POST','/api/muse/gen/video/quote',{body});
 assert.equal(quote.body.previous_job_id,null);
 const requests=[s.call('POST','/api/muse/gen/video',{body}),s.call('POST','/api/muse/gen/video',{body})];
 try{
  await Promise.race([entered.promise,...requests.map(request=>request.then(()=>{throw Error('a submit ended before both admission checks');}))]);release.resolve();
  const answers=await Promise.all(requests);
  assert.deepEqual(answers.map(answer=>answer.status),[202,202]);
  assert.equal(answers[0].body.job_id,answers[1].body.job_id);
  assert.equal((await s.call('POST','/api/muse/gen/video/quote',{body})).body.previous_job_id,answers[0].body.job_id);
  const otherShot=projects.createShot({episode_id:episode.id,seconds:5,prompt:'合成镜头'});
  const otherQuote=await s.call('POST','/api/muse/gen/video/quote',{body:{...body,clip:{...body.clip,shot_ids:[otherShot.id]}}});
  assert.equal(otherQuote.body.previous_job_id,null,'a different shot with the same content has no prior request');
  const done=await s.settled(answers[0].body.job_id);
  assert.equal(done.state,'done');
  assert.equal(jubian.calls.filter(call=>call.op==='submit').length,1);
  assert.equal(projects.getEpisode(episode.id).shots[0].clips,1);
  const wallet=ledger.wallet('p:acct');assert.equal(wallet.held,0);assert.ok(wallet.spent>0);
  const receipt=await s.call('POST','/api/muse/gen/video',{body});
  assert.equal(receipt.body.job_id,answers[0].body.job_id);
  assert.deepEqual(ledger.wallet('p:acct'),wallet,'an original receipt is recovered without spending again');
 }finally{release.resolve();await Promise.allSettled(requests);}
});

test('#43 a failed clip admission advances the quote receipt without holding money or sending upstream',async t=>{
 const projects=createVideoProjectStore(new DatabaseSync(':memory:'));
 let s;t.after(async()=>{if(s)await s.relay.close();projects.close();});
 const project=projects.createProject({owner:'acct',name:'合成失败后重确认'}),episode=projects.createEpisode({project_id:project.id,number:1});
 const shot=projects.createShot({episode_id:episode.id,seconds:5,prompt:'合成镜头'}),original=projects.insertClip;
 const jubian=fakeJubian({submit:async()=>({taskId:'cgt-reconfirmed'}),status:async()=>({state:'succeeded',resultUrl:'https://ark.example/synthetic.mp4',tokens:48038})});
 s=await setup(t,{jubian,videoProjects:projects});
 const body={request_id:'wg-'+'c'.repeat(48),model:'doubao-seedance-2-0-260128',prompt:'合成镜头',resolution:'480p',duration_sec:5,carded:true,
  clip:{project_id:project.id,episode_id:episode.id,shot_ids:[shot.id],via:'console'}};
 projects.insertClip=()=>{throw Error('synthetic clip write refusal');};
 const failed=await s.call('POST','/api/muse/gen/video',{body});assert.equal(failed.status,500);
 assert.equal(projects.getEpisode(episode.id).shots[0].clips,0);
 const first=s.store.byRequest('acct',body.request_id);assert.equal(first.status,'failed');
 assert.equal((await s.call('POST','/api/muse/gen/video/quote',{body})).body.previous_job_id,first.id);
 assert.equal(jubian.calls.filter(call=>call.op==='submit').length,0);
 assert.equal((await s.call('POST','/api/muse/gen/video',{body})).body.job_id,first.id);
 projects.insertClip=original;
 const accepted=await s.call('POST','/api/muse/gen/video',{body:{...body,request_id:'wg-'+'d'.repeat(48)}});
 assert.equal(accepted.status,202);assert.notEqual(accepted.body.job_id,first.id);
 assert.equal((await s.settled(accepted.body.job_id)).state,'done');
 assert.equal(jubian.calls.filter(call=>call.op==='submit').length,1);
});

test('#43 an unanswered video request retrieves its paid receipt after rebuilding the gateway',async t=>{
 const ledger=createCreditStore(new DatabaseSync(':memory:'),{migrate:true});
 let original,reopened;
 t.after(async()=>{if(reopened)await reopened.relay.close();if(original)await original.relay.close();ledger.close();});
 const credit=createCredit({store:ledger,accounts:{ownerId:'acct',get:id=>({id}),list:()=>[{id:'acct'}]},mode:()=>'enforce'});
 credit.transfer({actor:'acct',requestId:'fund-restart-video',from:'company',to:'p:acct',fen:10000,via:'console'});
 const jubian=fakeJubian({submit:input=>new Promise((resolve,reject)=>input.signal.addEventListener('abort',()=>reject(Object.assign(Error('synthetic abort'),{name:'AbortError'})),{once:true}))});
 original=await setup(t,{credit,jubian});
 const body={request_id:'wg-'+'e'.repeat(48),model:'doubao-seedance-2-0-260128',prompt:'合成未回号镜头',resolution:'480p',duration_sec:5,carded:true};
 const accepted=await original.call('POST','/api/muse/gen/video',{body});assert.equal(accepted.status,202);
 await waitFor(()=>jubian.calls.some(call=>call.op==='submit'));
 await original.relay.close();
 const wallet=ledger.wallet('p:acct');assert.ok(wallet.held>0);
 const never=fakeJubian({submit:async()=>{assert.fail('an unknown request must not be sent again');}});
 reopened=await setup(t,{credit,jubian:never,storeFile:join(original.root,'generations','generations.sqlite')});
 const receipt=await reopened.call('POST','/api/muse/gen/video',{body});
 assert.equal(receipt.status,202);assert.equal(receipt.body.job_id,accepted.body.job_id);assert.equal(receipt.body.state,'uncertain');
 assert.deepEqual(ledger.wallet('p:acct'),wallet);
 assert.equal(never.calls.filter(call=>call.op==='submit').length,0);
 await reopened.relay.close();
});

test('video receipt-only requests recover originals but never admit a missing, refused or foreign request',async t=>{
 let refuse=true,holds=0;
 const credit={genHold:()=>refuse?{reason:'合成额度拒绝',left_fen:0,quota_kind:'test'}:(holds++,null),genSettle(){},reconcileGenHolds(){}};
 const jubian=fakeJubian({submit:async()=>({taskId:'synthetic-readonly'}),status:async()=>({state:'queued'})});
 const s=await setup(t,{credit,jubian,start:false});
 const body={request_id:'receipt-only',model:'doubao-seedance-2-0-260128',prompt:'合成原单',resolution:'480p',duration_sec:5,carded:true};
 const read=changes=>s.call('POST','/api/muse/gen/video',{body:{...body,receipt_only:true,...changes}});
 assert.equal((await read()).body.code,'receipt_missing');assert.equal(holds,0);
 assert.equal((await s.call('POST','/api/muse/gen/video',{body})).status,402);
 assert.equal(s.store.byRequest('acct',body.request_id),undefined);
 refuse=false;
 assert.equal((await read()).status,404);assert.equal(holds,0);
 const accepted=await s.call('POST','/api/muse/gen/video',{body});assert.equal(accepted.status,202);assert.equal(holds,1);
 assert.equal((await read()).body.job_id,accepted.body.job_id);
 const {createHash}=await import('node:crypto'),raw=new DatabaseSync(join(s.root,'generations','generations.sqlite'));
 try{
  const legacy=Object.fromEntries(Object.entries(body).filter(([key])=>key!=='request_id').sort(([a],[b])=>a.localeCompare(b)));
  raw.prepare('UPDATE generations SET params_hash=? WHERE id=?').run(createHash('sha256').update('video\n'+JSON.stringify(legacy)).digest('hex'),accepted.body.job_id);
 }finally{raw.close();}
 const before=s.store.byRequest('acct',body.request_id);
 jubian.configured=()=>false;
 const recovered=await read();assert.equal(recovered.status,202);assert.equal(recovered.body.job_id,accepted.body.job_id);
 assert.deepEqual(s.store.byRequest('acct',body.request_id),before);assert.equal(holds,1);
 assert.equal((await read({prompt:'不同的实际内容'})).status,409);
 assert.equal((await s.call('POST','/api/muse/gen/video',{account:'other',body:{...body,receipt_only:true}})).status,404);
 for(const value of [false,1,'true'])assert.equal((await read({receipt_only:value})).status,400);
 assert.equal((await s.call('POST','/api/muse/gen/image',{body:{request_id:'receipt-only',prompt:'合成',receipt_only:true}})).status,400);
 assert.equal(holds,1);
});

test('receipt-only reads share the bounded job-read allowance without consuming or bypassing video admission limits',async t=>{
 let holds=0;
 const credit={genHold:()=>{holds++;return null;},genSettle(){},reconcileGenHolds(){}};
 const jubian=fakeJubian({submit:async()=>({taskId:'synthetic-rate'}),status:async()=>({state:'queued'})});
 const s=await setup(t,{credit,jubian,start:false,limits:{jobReadsPerMinute:3,submitTotal:0}});
 const body={request_id:'rate-original',model:'doubao-seedance-2-0-260128',prompt:'合成限流原单',resolution:'480p',duration_sec:5,carded:true};
 const accepted=await s.call('POST','/api/muse/gen/video',{body});assert.equal(accepted.status,202);
 const read=()=>s.call('POST','/api/muse/gen/video',{body:{...body,receipt_only:true}});
 for(let i=0;i<2;i++)assert.equal((await read()).body.job_id,accepted.body.job_id);
 assert.equal((await s.call('GET','/api/muse/gen/jobs/'+accepted.body.job_id)).status,200);
 const limited=await read();assert.equal(limited.status,429);assert.equal(limited.body.code,'rate_limited');
 assert.ok(Number(limited.headers.get('retry-after'))>0);assert.ok(Number(limited.headers.get('retry-after'))<=60);
 assert.equal(holds,1);assert.equal(jubian.calls.length,0);
 for(let i=1;i<60;i++)assert.equal((await s.call('POST','/api/muse/gen/video',{body:{...body,request_id:'rate-'+i}})).status,202);
 const refused=await s.call('POST','/api/muse/gen/video',{body:{...body,request_id:'rate-overflow'}});
 assert.equal(refused.status,429);assert.equal(holds,60);assert.equal(s.store.byRequest('acct','rate-overflow'),undefined);
 const missing=await s.call('POST','/api/muse/gen/video',{account:'other',body:{...body,receipt_only:true}});
 assert.equal(missing.status,404);assert.equal(missing.body.code,'receipt_missing');assert.equal(holds,60);
 s.offset.ms+=60000;
 assert.equal((await read()).body.job_id,accepted.body.job_id);assert.equal(holds,60);assert.equal(jubian.calls.length,0);
});

test('receipt-only lookup before a concurrent admission completes cannot create it or prevent later recovery',async t=>{
 const entered=Promise.withResolvers(),release=Promise.withResolvers();let holds=0;
 const stopList={check:async()=>{entered.resolve();await release.promise;return null;}};
 const credit={genHold:()=>{holds++;return null;},genSettle(){},reconcileGenHolds(){}};
 const jubian=fakeJubian({submit:async()=>({taskId:'synthetic-pending'}),status:async()=>({state:'queued'})});
 const s=await setup(t,{stopList,credit,jubian,start:false});
 const body={request_id:'in-flight-receipt',model:'doubao-seedance-2-0-260128',prompt:'合成在途',resolution:'480p',duration_sec:5,carded:true};
 const pending=s.call('POST','/api/muse/gen/video',{body});
 try{
  await Promise.race([entered.promise,pending.then(()=>{throw Error('admission ended before its gate');})]);
  const missing=await s.call('POST','/api/muse/gen/video',{body:{...body,receipt_only:true}});
  assert.equal(missing.status,404);assert.equal(holds,0);assert.equal(s.store.byRequest('acct',body.request_id),undefined);
  release.resolve();const accepted=await pending;
  const recovered=await s.call('POST','/api/muse/gen/video',{body:{...body,receipt_only:true}});
  assert.equal(recovered.body.job_id,accepted.body.job_id);assert.equal(holds,1);
 }finally{release.resolve();await pending;}
});

test('video reference overflow uses the configured model capacity before pricing or admission',async t=>{
 for(const maxImages of [0,2,9])await t.test(String(maxImages),async t=>{
  const models=validateGenModels({...DEFAULT_GEN_MODELS,video:{models:DEFAULT_GEN_MODELS.video.models.map((m,i)=>i?m:{...m,maxImages})}});
  const s=await setup(t,{models,start:false});
  const refs=Array.from({length:maxImages+1},(_,i)=>'gi_'+String(i+1).padStart(24,'0'));
  for(const ref of refs)s.store.addInput({ref,account_id:'acct',key:'synthetic/'+ref,kind:'image',mime:'image/png',bytes:32,sha256:'a'.repeat(64)});
  const body={request_id:'too-many-pictures',model:models.video.models.keys().next().value,prompt:'合成引用',resolution:'480p',duration_sec:5,carded:true,refs};
  for(const path of ['/api/muse/gen/video/quote','/api/muse/gen/video']){
   const reply=await s.call('POST',path,{body:path.endsWith('/quote')?(({request_id:_request,...job})=>job)(body):body});
   assert.equal(reply.status,400);assert.match(reply.body.reason,new RegExp('最多参考 '+maxImages+' 张'));assert.match(reply.body.reason,/减少参考图后重新报价/);
  }
  assert.equal(s.store.byRequest('acct',body.request_id),undefined);assert.equal(s.jubian.calls.length,0);
  const quote=await s.call('POST','/api/muse/gen/video/quote',{body:{...(({request_id:_request,...job})=>job)(body),refs:refs.slice(0,maxImages)}});
  assert.equal(quote.status,200);
 });
});

test('a non-clip job that cannot enter the queue refunds only its own hold',async t=>{
 const ledger=createCreditStore(new DatabaseSync(':memory:'),{migrate:true,migrate:true});
 const credit=createCredit({store:ledger,accounts:{ownerId:'acct',get:id=>({id}),list:()=>[{id:'acct'}]},mode:()=>'enforce'});
 credit.transfer({actor:'acct',requestId:'fund-queue',from:'company',to:'p:acct',fen:10000,via:'console'});
 const s=await setup(t,{credit,limits:{imageTotal:0}});
 t.after(()=>ledger.close());
 const original=await s.call('POST','/api/muse/gen/image',{body:{request_id:'original',prompt:PROMPT,carded:false}});
 assert.equal(original.status,202);
 const held=ledger.wallet('p:acct'),raw=new DatabaseSync(join(s.root,'generations','generations.sqlite'));
 try{
  raw.exec("CREATE TRIGGER fail_queue BEFORE UPDATE ON generations WHEN NEW.status='queued' BEGIN SELECT RAISE(ABORT,'fixture'); END");
  const body={request_id:'queue-write',prompt:PROMPT,carded:false};
  const answer=await s.call('POST','/api/muse/gen/image',{body});
  assert.equal(answer.status,500);assert.equal(answer.body.code,'job_not_recorded');
  assert.deepEqual(ledger.wallet('p:acct'),held);
  assert.equal(ledger.charge('gen:acct:original').state,'held');
  assert.equal(ledger.charge('gen:acct:queue-write').state,'released');
  const row=s.store.byRequest('acct','queue-write');
  assert.equal(row.status,'failed');assert.equal(row.cost_fen,0);
  const repeated=await s.call('POST','/api/muse/gen/image',{body});
  assert.equal(repeated.status,202);assert.equal(repeated.body.job_id,row.id);
  assert.deepEqual(ledger.wallet('p:acct'),held);
  assert.equal(s.jubian.calls.length,0);
 }finally{raw.close();}
});

test('startup releases a staged non-clip hold and a refused hold leaves the request reusable',async t=>{
 const ledger=createCreditStore(new DatabaseSync(':memory:'),{migrate:true,migrate:true});
 const credit=createCredit({store:ledger,accounts:{ownerId:'acct',get:id=>({id}),list:()=>[{id:'acct'}]},mode:()=>'enforce'});
 const s=await setup(t,{credit,start:false,limits:{imageTotal:0}});
 t.after(()=>ledger.close());
 const body={request_id:'unfunded',prompt:PROMPT,carded:false};
 assert.equal((await s.call('POST','/api/muse/gen/image',{body})).status,402);
 assert.equal(s.store.byRequest('acct','unfunded'),undefined);
 credit.transfer({actor:'acct',requestId:'fund-pending',from:'company',to:'p:acct',fen:10000,via:'console'});
 const row={id:'gj_'+'9'.repeat(24),account_id:'acct',request_id:'pending-image',kind:'image',model:'muse-image',provider:'jubian',params_hash:'fixture',
  status:'failed',error_kind:'interrupted',quote_fen:97,cost_fen:0,cost_state:'exact',carded:0,units_json:'{}',
  params_json:'{"admission_pending":true}',outputs_json:'[]',attempts_json:'[]',created_at:Date.now()};
 assert.equal(s.store.insert(row),true);
 assert.equal(credit.genHold({account:'acct',requestId:row.request_id,kind:row.kind,model:row.model,quoteFen:97}),null);
 assert.ok(ledger.wallet('p:acct').held>0);
 s.relay.start();
 assert.equal(ledger.wallet('p:acct').held,0);
 assert.equal(ledger.charge('gen:acct:pending-image').state,'released');
 assert.deepEqual(s.store.pendingAdmissions(),[]);
 assert.equal((await s.call('POST','/api/muse/gen/image',{body})).status,202);
 assert.equal(s.jubian.calls.length,0);
});

test('an image job that names an asset records its version before it runs and lands the picture in it; a version that cannot be made sends nothing',async t=>{
 let mode='ok';
 const jubian=fakeJubian({images:async input=>{if(mode==='content')throw new JubianGenError('content_rejected',{status:400});return success()(input);}});
 const projects=createVideoProjectStore(new DatabaseSync(':memory:'));t.after(()=>projects.close());
 const project=projects.createProject({owner:'acct',name:'新婚夜替嫁'}),other=projects.createProject({owner:'someone',name:'别人的'});
 const asset=projects.createAsset({project_id:project.id,category:'character',name:'林晚'}).asset,theirs=projects.createAsset({project_id:other.id,category:'prop',name:'刀'}).asset;
 const s=await setup(t,{jubian,videoProjects:projects});
 const send=(request_id,extra)=>s.call('POST','/api/muse/gen/image',{body:{prompt:PROMPT,carded:true,request_id,...extra}});
 assert.equal((await send('a0',{count:2,asset:{asset_id:asset.id}})).body.reason,'记到资产上的出图一次只出 1 张');
 assert.equal((await send('a0',{asset:{asset_id:asset.id,n:3}})).body.reason,'asset 里没有 n');
 assert.equal((await send('a0',{asset:{asset_id:asset.id,via:'jubian_web'}})).body.reason,'asset.via 要是 muse 或 console');
 assert.equal((await send('a0',{asset:{asset_id:theirs.id}})).status,403);
 assert.equal((await send('a0',{asset:{asset_id:'as_'+'0'.repeat(16)}})).status,404);
 assert.equal(s.store.byRequest('acct','a0'),undefined,'a refused asset leaves no job');
 const sent=await send('a1',{asset:{asset_id:asset.id,via:'console'}});
 assert.equal(sent.status,202);assert.deepEqual(sent.body.asset,{asset_id:asset.id,n:1});
 const done=await s.settled(sent.body.job_id);
 const version=projects.assetVersionByJob(sent.body.job_id);
 assert.deepEqual([version.state,version.entrance,version.account,version.prompt,version.model,version.ref,version.quote_fen,version.cost_fen,version.cost_state],
  ['done','console','acct',PROMPT,'gpt-image-2.6-sunburst',done.outputs[0].ref,s.store.get(sent.body.job_id).quote_fen,done.cost.fen,'estimated']);
 assert.equal(projects.getAsset(asset.id).picked,1,'the first finished version is the one in use');
 const again=await send('a1',{asset:{asset_id:asset.id,via:'console'}});
 assert.deepEqual([again.status,again.body.job_id,again.body.asset],[202,sent.body.job_id,{asset_id:asset.id,n:1}]);
 assert.equal(projects.getAsset(asset.id).versions.length,1,'a resend records no second version');
 mode='content';
 const refused=await send('a2',{asset:{asset_id:asset.id}});
 assert.equal((await s.settled(refused.body.job_id)).state,'failed');
 const failed=projects.assetVersionByJob(refused.body.job_id);
 assert.deepEqual([failed.n,failed.state,failed.entrance,failed.cost_fen,failed.cost_state],[2,'failed','muse',0,'exact']);assert.ok(failed.reason);
 assert.equal(projects.getAsset(asset.id).picked,1);
});

test('an asset version whose hold is refused is removed with its job, and one that cannot be written stops the job before money is held',async t=>{
 const projectDb=new DatabaseSync(':memory:'),projects=createVideoProjectStore(projectDb);
 const ledger=createCreditStore(new DatabaseSync(':memory:'),{migrate:true});
 t.after(()=>{projects.close();ledger.close();});
 const people=[{id:'acct',username:'acct'},{id:'owner',username:'owner'}];
 const credit=createCredit({store:ledger,mode:()=>'enforce',accounts:{ownerId:'owner',get:id=>people.find(person=>person.id===id),list:()=>people}});
 const asset=projects.createAsset({project_id:projects.createProject({owner:'acct',name:'雨夜'}).id,category:'scene',name:'婚房'}).asset;
 const s=await setup(t,{credit,videoProjects:projects});
 const send=request_id=>s.call('POST','/api/muse/gen/image',{body:{prompt:PROMPT,carded:true,request_id,asset:{asset_id:asset.id}}});
 const broke=await send('v0');
 assert.equal(broke.status,402);assert.equal(s.store.byRequest('acct','v0'),undefined);assert.equal(projects.getAsset(asset.id).versions.length,0);
 credit.transfer({actor:'owner',requestId:'fund-asset-test',from:'company',to:'p:acct',fen:10000,via:'console'});
 const wallet=ledger.wallet('p:acct');
 projectDb.exec("CREATE TRIGGER reject_version BEFORE INSERT ON asset_versions BEGIN SELECT RAISE(ABORT, 'test write failure'); END;");
 const broken=await send('v1');
 assert.equal(broken.status,500);assert.deepEqual(broken.body,{code:'asset_not_recorded',reason:'资产版本记录没写上，这次没有出图，也没有扣钱'});
 assert.equal(ledger.charge('gen:acct:v1'),null);assert.deepEqual(ledger.wallet('p:acct'),wallet);
 const row=s.store.byRequest('acct','v1');assert.equal(row.status,'failed');assert.equal(row.error_kind,'interrupted');assert.equal(row.params_json,'{}');
 assert.equal(s.jubian.calls.length,0,'nothing is sent');
});

test('restart: an asset version follows its finished job, an unanswered one becomes uncertain and an interrupted admission fails',async t=>{
 const root=await mkdtemp(join(realpathSync(tmpdir()),'muse-gen-asset-restart-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const projects=createVideoProjectStore(new DatabaseSync(':memory:'));t.after(()=>projects.close());
 const asset=projects.createAsset({project_id:projects.createProject({owner:'acct',name:'雨夜'}).id,category:'character',name:'林晚'}).asset;
 const file=join(root,'g','g.sqlite'),before=await openGenStore(file),time=Date.now(),id=n=>'gj_'+String(n).padStart(24,'0');
 const row=(n,fields)=>({id:id(n),account_id:'acct',request_id:'r'+n,params_hash:'h',kind:'image',provider:'jubian',model:'gpt-image-2.6-sunburst',cost_state:'estimated',quote_fen:5,cost_fen:5,cost_basis:'报价',
  units_json:'{}',outputs_json:'[]',attempts_json:'[]',carded:0,created_at:time,started_at:time,...fields});
 const ref=`go_${id(1).slice(3)}_0`;
 before.insert(row(1,{status:'done',finished_at:time,params_json:'{}',outputs_json:JSON.stringify([{ref,kind:'image',key:'muse-gen/out/202612/'+id(1)+'/0.png'}])}));
 before.insert(row(2,{status:'running',params_json:JSON.stringify({prompt:PROMPT})}));
 before.insert(row(3,{status:'failed',error_kind:'interrupted',cost_fen:0,cost_state:'exact',finished_at:time,params_json:'{"asset_admission_pending":true}'}));
 before.close();
 for(const n of [1,2,3])projects.insertAssetVersion({asset_id:asset.id,entrance:'muse',account:'acct',job_id:id(n),prompt:PROMPT,model:'gpt-image-2.6-sunburst',quote_fen:5});
 const s=await setup(t,{storeFile:file,videoProjects:projects});
 assert.deepEqual(projects.getAsset(asset.id).versions.map(version=>[version.n,version.state,version.ref]),[[1,'done',ref],[2,'uncertain',null],[3,'failed',null]]);
 assert.equal(projects.getAsset(asset.id).picked,1);
 assert.deepEqual(projects.pendingAssetVersions().map(version=>version.state),['uncertain']);
 assert.equal(s.store.get(id(3)).params_json,'{}');
});

test('a refused hold leaves no job or clip, and failed writes leave the enforced wallet untouched',async t=>{
 const jubian=fakeJubian({images:success(),submit:async()=>({taskId:'cgt-x'}),status:async()=>({state:'running'})});
 const projectDb=new DatabaseSync(':memory:');
 const projects=createVideoProjectStore(projectDb);
 const ledger=createCreditStore(new DatabaseSync(':memory:'),{migrate:true,migrate:true});
 t.after(()=>{projects.close();ledger.close();});
 const people=[{id:'acct',username:'acct'},{id:'owner',username:'owner'}];
 const credit=createCredit({store:ledger,mode:()=>'enforce',accounts:{ownerId:'owner',get:id=>people.find(person=>person.id===id),list:()=>people}});
 const project=projects.createProject({owner:'acct',name:'雨夜'}),episode=projects.createEpisode({project_id:project.id,number:1});
 const shot=projects.createShot({episode_id:episode.id,seconds:5,prompt:'一'});
 const s=await setup(t,{jubian,credit,videoProjects:projects});
 const body={model:'doubao-seedance-2-0-260128',prompt:PROMPT,resolution:'480p',duration_sec:5,carded:true};
 const place={project_id:project.id,episode_id:episode.id,shot_ids:[shot.id]};
 const quote=await s.call('POST','/api/muse/gen/video/quote',{body:{...body,clip:place}});
 assert.equal(quote.status,200);assert.ok(quote.body.fen>0);
 const broke=await s.call('POST','/api/muse/gen/video',{body:{...body,request_id:'k0',clip:place}});
 assert.equal(broke.status,402);assert.equal(broke.body.code,'quota_exhausted');assert.equal(broke.body.quota_kind,'unallocated');
 assert.equal(s.store.byRequest('acct','k0'),undefined);assert.equal(projects.listClips({episode_id:episode.id}).length,0);
 credit.transfer({actor:'owner',requestId:'fund-video-test',from:'company',to:'p:acct',fen:10000,via:'console'});
 const wallet=ledger.wallet('p:acct');
 assert.equal(wallet.available,100*MICROS_PER_YUAN);
 const long=await s.call('POST','/api/muse/gen/video',{body:{...body,request_id:'k1',clip:{...place,ask:'长'.repeat(4001)}}});
 assert.equal(long.status,400);assert.match(long.body.reason,/引用和意见/);
 const assets=await s.call('POST','/api/muse/gen/video',{body:{...body,request_id:'k2',clip:{...place,assets:[{version:2}]}}});
 assert.equal(assets.status,400);assert.match(assets.body.reason,/资产名/);
 assert.equal(ledger.charge('gen:acct:k1'),null);
 assert.equal(ledger.charge('gen:acct:k2'),null);
 projectDb.exec("CREATE TRIGGER reject_clip_touch BEFORE UPDATE ON projects BEGIN SELECT RAISE(ABORT, 'test write failure'); END;");
 const broken=await s.call('POST','/api/muse/gen/video',{body:{...body,request_id:'k3',clip:place}});
 assert.equal(broken.status,500);assert.deepEqual(broken.body,{code:'clip_not_recorded',reason:'片子记录没写上，这次没有出片，也没有扣钱'});
 assert.equal(ledger.charge('gen:acct:k3'),null);
 assert.deepEqual(ledger.wallet('p:acct'),wallet);
 const row=s.store.byRequest('acct','k3');assert.equal(row.status,'failed');assert.equal(row.error_kind,'interrupted');
 assert.equal(projects.listClips({episode_id:episode.id}).length,0);
 projectDb.exec('DROP TRIGGER reject_clip_touch');
 const genDb=new DatabaseSync(join(s.root,'generations','generations.sqlite'));
 try{
  genDb.exec("CREATE TRIGGER reject_video_queue BEFORE UPDATE ON generations WHEN NEW.status='queued' BEGIN SELECT RAISE(ABORT, 'test write failure'); END;");
  const queueFailed=await s.call('POST','/api/muse/gen/video',{body:{...body,request_id:'k4',clip:place}});
  assert.equal(queueFailed.status,500);assert.equal(queueFailed.body.code,'clip_not_recorded');
  assert.equal(ledger.charge('gen:acct:k4').state,'released');
  assert.deepEqual(ledger.wallet('p:acct'),wallet);
  const failed=s.store.byRequest('acct','k4');
  assert.equal(projects.clipByJob(failed.id).state,'failed');
 }finally{genDb.close();}
 assert.equal(s.jubian.calls.filter(c=>c.op==='submit').length,0);
 assert.ok(s.logs.some(line=>line.includes('was not recorded; the job is not sent')));
});

test('startup releases the hold left by an interrupted video admission without sending the job',async t=>{
 const jubian=fakeJubian({submit:async()=>({taskId:'unexpected'})});
 const people=[{id:'acct',username:'acct'},{id:'owner',username:'owner'}];
 const ledger=createCreditStore(new DatabaseSync(':memory:'),{migrate:true,migrate:true});
 t.after(()=>ledger.close());
 const credit=createCredit({store:ledger,mode:()=>'enforce',accounts:{ownerId:'owner',get:id=>people.find(person=>person.id===id),list:()=>people}});
 credit.transfer({actor:'owner',requestId:'fund-video-recovery',from:'company',to:'p:acct',fen:10000,via:'console'});
 const wallet=ledger.wallet('p:acct');
 const s=await setup(t,{jubian,credit,start:false});
 const id='gj_1a2b3c4d5e6f000011112222',requestId='staged';
 const row={id,account_id:'acct',request_id:requestId,params_hash:'h',kind:'video',provider:'jubian',model:'doubao-seedance-2-0-260128',
  status:'failed',cost_fen:0,cost_state:'exact',error_kind:'interrupted',carded:0,units_json:'{}',outputs_json:'[]',attempts_json:'[]',
  params_json:'{"clip_admission_pending":true}',created_at:Date.now()};
 assert.equal(s.store.insert(row),true);
 assert.equal(credit.genHold({account:'acct',requestId,kind:'video',model:row.model,quoteFen:200}),null);
 assert.equal(ledger.wallet('p:acct').held,2*MICROS_PER_YUAN);
 assert.equal(s.relay.start().queued,0);
 assert.equal(ledger.charge('gen:acct:staged').state,'released');
 assert.deepEqual(ledger.wallet('p:acct'),wallet);
 assert.equal(s.store.get(id).status,'failed');
 assert.deepEqual(s.store.pendingAdmissions(),[]);
 assert.equal(s.jubian.calls.length,0);
});

function portraitJubian({submit=async()=>({taskId:'cgt-p'}),status=async()=>({state:'running'})}={}){
 const base=fakeJubian({images:success(),submit,status}),ids=new Map(),states={};
 return Object.assign(base,{states,
  async uploadPortrait({bytes,mime}){base.calls.push({op:'portrait_upload',mime,bytes:bytes.length});const sha=bytes.toString('hex'),reused=ids.has(sha);if(!reused)ids.set(sha,'c_test'+ids.size);return {charId:ids.get(sha),reused};},
  async portraitStatus(charId){base.calls.push({op:'portrait_status',charId});return states[charId]??{status:'pending'};}});
}
async function uploadedImage(s,{account='acct',data=png(8,8),bytes=data.length}={}){
 const upload=await s.call('POST','/api/muse/gen/upload',{account,body:{kind:'image',mime:'image/png',bytes,sha256:'a'.repeat(64)}});
 assert.equal(upload.status,200);s.tos.objects.set(s.tos.puts.at(-1).key,{bytes:data.length,contentType:'image/png',data});
 return upload.body.ref;
}

test('portraits upload once, belong to their uploaders and project members, and are read from 剧变 again only when stale',async t=>{
 const jubian=portraitJubian();
 const projects=createVideoProjectStore(new DatabaseSync(':memory:'));
 const project=projects.createProject({owner:'acct',name:'人像',members:['member']});
 const s=await setup(t,{jubian,videoProjects:projects,limits:{portraitCheckMs:60000,portraitMaxBytes:1048576}});
 const ref=await uploadedImage(s);
 const first=await s.call('POST','/api/muse/gen/portraits',{body:{ref,project_id:project.id}});
 assert.equal(first.status,200);
 assert.deepEqual({char_id:first.body.char_id,status:first.body.status,reused:first.body.reused,project_id:first.body.project_id},{char_id:'c_test0',status:'pending',reused:false,project_id:project.id});
 assert.deepEqual(s.jubian.calls.filter(c=>c.op==='portrait_upload'),[{op:'portrait_upload',mime:'image/png',bytes:40}]);
 const otherRef=await uploadedImage(s,{account:'other'});
 const again=await s.call('POST','/api/muse/gen/portraits',{account:'other',body:{ref:otherRef}});
 assert.deepEqual({char_id:again.body.char_id,reused:again.body.reused},{char_id:'c_test0',reused:true},'剧变 returns the same id for the same image');
 assert.deepEqual(s.store.portraitGrants('c_test0').map(g=>g.account_id+'/'+g.project_id).sort(),['acct/'+project.id,'other/']);
 jubian.states.c_test0={status:'active'};
 assert.equal((await s.call('GET','/api/muse/gen/portraits/c_test0',{account:'member'})).body.status,'active','a never-read state is read from 剧变');
 jubian.states.c_test0={status:'failed',failReason:'人脸不清晰'};
 assert.equal((await s.call('GET','/api/muse/gen/portraits/c_test0',{account:'member'})).body.status,'active','a fresh stored state is not read again');
 s.offset.ms+=61000;
 const stale=(await s.call('GET','/api/muse/gen/portraits/c_test0',{account:'other'})).body;
 assert.deepEqual({status:stale.status,fail_reason:stale.fail_reason,fallback_text:stale.fallback_text},{status:'failed',fail_reason:'人脸不清晰',fallback_text:'这个人像入库没通过（原因：人脸不清晰），会改用原图生成，可能被审核拦下；被拦下不扣钱'});
 for(const [account,id] of [['stranger','c_test0'],['acct','c_nope'],['acct','c_../x']])assert.equal((await s.call('GET','/api/muse/gen/portraits/'+id,{account})).status,404,account+' '+id);
 assert.deepEqual((await s.call('GET','/api/muse/gen/portraits?project_id='+project.id,{account:'member'})).body.portraits.map(p=>p.char_id),['c_test0']);
 assert.equal((await s.call('GET','/api/muse/gen/portraits?project_id='+project.id,{account:'stranger'})).status,403);
 assert.deepEqual((await s.call('GET','/api/muse/gen/portraits',{account:'other'})).body.portraits.map(p=>p.char_id),['c_test0']);
 assert.deepEqual((await s.call('GET','/api/muse/gen/portraits',{account:'stranger'})).body.portraits,[]);
 assert.equal((await s.call('POST','/api/muse/gen/portraits',{account:'other',body:{ref:otherRef,project_id:project.id}})).status,403,'only members add a portrait to a project');
 assert.equal((await s.call('POST','/api/muse/gen/portraits',{account:'stranger',body:{ref}})).status,400,'an upload of another account is not a reference');
 const large=await s.call('POST','/api/muse/gen/portraits',{body:{ref:await uploadedImage(s,{bytes:2_000_000})}});
 assert.equal(large.status,400);assert.equal(large.body.reason,'人像图片最大 1 MB');
 const notImage=await s.call('POST','/api/muse/gen/portraits',{body:{ref:await uploadedImage(s,{data:Buffer.alloc(40)})}});
 assert.equal(notImage.status,400);assert.equal(notImage.body.reason,'人像图片读出来不是 png、jpeg 或 webp');
 assert.equal(s.jubian.calls.filter(c=>c.op==='portrait_upload').length,2,'refused uploads never reach 剧变');
});

test('a video names portraits as portrait:<id>: 剧变 receives portrait://, a failed enrolment needs confirmation, and a pending one is read until settled',async t=>{
 let finish=false;
 const jubian=portraitJubian({status:async()=>finish?{state:'succeeded',resultUrl:'https://ark.example/v.mp4?sig=1',tokens:48038,durationSec:5.04}:{state:'running'}});
 const s=await setup(t,{jubian,limits:{portraitCheckMs:20,portraitSubmitMs:120000}});
 const ref=await uploadedImage(s);
 const charId=(await s.call('POST','/api/muse/gen/portraits',{body:{ref}})).body.char_id;
 const body={model:'doubao-seedance-2-0-260128',prompt:PROMPT,resolution:'480p',duration_sec:5,carded:false};
 assert.equal((await s.call('POST','/api/muse/gen/video',{account:'stranger',body:{...body,request_id:'p0',refs:['portrait:'+charId]}})).status,403);
 assert.equal((await s.call('POST','/api/muse/gen/video',{body:{...body,request_id:'p0',refs:['portrait:c_unknown']}})).status,403);
 const sent=await s.call('POST','/api/muse/gen/video',{body:{...body,request_id:'p1',refs:['portrait:'+charId,ref]}});
 assert.equal(sent.status,202);
 await waitFor(()=>s.jubian.calls.some(c=>c.op==='submit'));
 const submit=s.jubian.calls.find(c=>c.op==='submit').input;
 assert.deepEqual(submit.images[0],{url:'portrait://'+charId,role:'reference_image'});assert.match(submit.images[1].url,/X-Tos-Signature/);
 assert.equal(submit.timeoutMs,120000,'剧变 enrols the portrait during the submit');
 assert.deepEqual(JSON.parse(s.store.get(sent.body.job_id).units_json).portraits,[charId]);
 jubian.states[charId]={status:'active'};
 await waitFor(()=>s.store.portrait(charId).status==='active');
 finish=true;assert.equal((await s.settled(sent.body.job_id)).state,'done');
 jubian.states[charId]={status:'failed',failReason:'人脸不清晰'};
 s.offset.ms+=1000;
 const quote=await s.call('POST','/api/muse/gen/video/quote',{body:{...body,refs:['portrait:'+charId]}});
 assert.deepEqual(quote.body.portrait_fallback,[{char_id:charId,fail_reason:'人脸不清晰',text:'这个人像入库没通过（原因：人脸不清晰），会改用原图生成，可能被审核拦下；被拦下不扣钱'}]);
 const refused=await s.call('POST','/api/muse/gen/video',{body:{...body,request_id:'p2',refs:['portrait:'+charId]}});
 assert.equal(refused.status,409);assert.equal(refused.body.code,'portrait_fallback_unconfirmed');assert.deepEqual(refused.body.portrait_fallback,quote.body.portrait_fallback);
 const confirmed=await s.call('POST','/api/muse/gen/video',{body:{...body,request_id:'p2',refs:['portrait:'+charId],confirm_portrait_fallback:true}});
 assert.equal(confirmed.status,202);
 assert.equal(s.jubian.calls.filter(c=>c.op==='submit').length,2,'the refused submit sent nothing');
});

test('a batch estimate checks each item\'s portraits and answers one portrait_fallback for the whole batch',async t=>{
 const jubian=portraitJubian();
 const s=await setup(t,{jubian,limits:{portraitCheckMs:60000}});
 const good=(await s.call('POST','/api/muse/gen/portraits',{body:{ref:await uploadedImage(s)}})).body.char_id;
 const bad=(await s.call('POST','/api/muse/gen/portraits',{body:{ref:await uploadedImage(s,{data:png(9,9)})}})).body.char_id;
 jubian.states[good]={status:'active'};jubian.states[bad]={status:'failed',failReason:'人脸不清晰'};
 const item={model:'doubao-seedance-2-0-260128',resolution:'480p',duration_sec:5,shots:1};
 const bare=(await s.call('POST','/api/muse/gen/video/estimate',{body:{items:[item]}})).body;
 assert.equal(Object.hasOwn(bare,'portrait_fallback'),false);
 const named=await s.call('POST','/api/muse/gen/video/estimate',{body:{items:[{...item,portraits:[good,bad]},{...item,portraits:[bad]},item]}});
 assert.equal(named.status,200);
 assert.equal(named.body.fen,3*bare.fen,'portraits do not change the price');
 assert.deepEqual(named.body.portrait_fallback,[{char_id:bad,fail_reason:'人脸不清晰',text:'这个人像入库没通过（原因：人脸不清晰），会改用原图生成，可能被审核拦下；被拦下不扣钱'}]);
 assert.deepEqual(s.jubian.calls.filter(c=>c.op==='portrait_status').map(c=>c.charId),[good,bad],'each named portrait is read once');
 jubian.states[bad]={status:'active'};
 assert.deepEqual((await s.call('POST','/api/muse/gen/video/estimate',{body:{items:[{...item,portraits:[bad]}]}})).body.portrait_fallback?.map(f=>f.char_id),[bad],'a fresh stored state is not read again');
 const stranger=await s.call('POST','/api/muse/gen/video/estimate',{account:'stranger',body:{items:[item,{...item,portraits:[good]}]}});
 assert.equal(stranger.status,403);assert.match(stranger.body.reason,/^第 2 项：没有这个人像/);
 assert.equal((await s.call('POST','/api/muse/gen/video/estimate',{body:{items:[{...item,portraits:['c_unknown']}]}})).status,403);
 for(const portraits of [[good,good],['portrait:'+good],good,Array.from({length:10},(_,i)=>'c_'+i)])
  assert.equal((await s.call('POST','/api/muse/gen/video/estimate',{body:{items:[{...item,portraits}]}})).status,400,JSON.stringify(portraits));
 const many=Array.from({length:101},(_,i)=>'c_many'+i);
 for(const char_id of many)s.store.addPortrait({char_id,sha256:'b'.repeat(64),key:'k',mime:'image/png',bytes:40,status:'active',account_id:'acct',project_id:''});
 const items=Array.from({length:12},(_,i)=>({...item,portraits:many.slice(i*9,i*9+9)}));
 const tooMany=await s.call('POST','/api/muse/gen/video/estimate',{body:{items}});
 assert.equal(tooMany.status,400);assert.equal(tooMany.body.reason,'一次估价最多引用 100 个不同的人像');
 assert.equal((await s.call('POST','/api/muse/gen/video/estimate',{body:{items:items.slice(0,11)}})).status,200,'99 distinct portraits are allowed');
 assert.equal((await s.call('GET','/api/muse/gen/jobs')).body.items.length,0);
});

test('GPT image sizes beyond 1:1 and 2:3 open only while 剧变\'s image catalogue lists them, at its width and height; resolution picks 1K, 2K or 4K',async t=>{
 const s=await setup(t);
 // Before any catalogue read: the extra sizes are listed unavailable with the reason, an unnamed 16:9 goes to the first model that makes
 // it (Gemini), and a GPT model named for 16:9 is refused with the reason.
 let list=(await s.call('GET','/api/muse/gen/models')).body,gpt=list.image.models.find(m=>m.id==='gpt-image-2.6-sunburst');
 assert.deepEqual([gpt.ratios,gpt.resolutions],[['1:1','2:3'],['1K']]);
 assert.deepEqual(gpt.specs.find(spec=>spec.ratio==='16:9'&&spec.resolution==='1K'),{ratio:'16:9',resolution:'1K',size:'2048x1152',status:'unavailable',reason:'剧变的生图目录还没读到'});
 assert.deepEqual(gpt.specs[0],{ratio:'1:1',resolution:'1K',size:'1024x1024',status:'available'});
 assert.deepEqual(list.image.catalog,{read_at:null,reason:'剧变的生图目录还没读到'});
 assert.equal((await s.call('POST','/api/muse/gen/image/quote',{body:{prompt:PROMPT,ratio:'16:9'}})).body.model,'gemini-3.1-flash-image');
 let refused=await s.call('POST','/api/muse/gen/image/quote',{body:{model:'gpt-image-2.6-sunburst',prompt:PROMPT,ratio:'16:9'}});
 assert.deepEqual([refused.status,refused.body.code,refused.body.reason],[400,'invalid_request','这个模型的 16:9 1K 现在出不了：剧变的生图目录还没读到']);
 refused=await s.call('POST','/api/muse/gen/image/quote',{body:{prompt:PROMPT,ratio:'16:9',resolution:'2K'}});
 assert.deepEqual([refused.status,refused.body.reason],[400,'没有出图模型支持这组比例、清晰度、张数和参考图'],'Gemini makes 1K only');
 refused=await s.call('POST','/api/muse/gen/image/quote',{body:{prompt:PROMPT,resolution:'8K'}});
 assert.deepEqual([refused.status,refused.body.reason],[400,'resolution 要是 1K、2K 或 4K']);
 // A catalogue read: gpt-image rows list 16:9 at 1K (at a size other than the table's) and 2K; other rows and malformed sizes count for nothing.
 const at=Date.parse('2026-12-08T03:00:00Z');
 s.relay.setImageCatalog({at,specs:[{model:'gpt-image-2',ratio:'16:9',resolution:'1K',width:1920,height:1080},{model:'gpt-image-2.5-sunburst-c',ratio:'16:9',resolution:'2K',width:2560,height:1440},
  {model:'seedream-4',ratio:'9:16',resolution:'1K',width:1152,height:2048}]});
 list=(await s.call('GET','/api/muse/gen/models')).body;gpt=list.image.models.find(m=>m.id==='gpt-image-2.6-sunburst');
 assert.deepEqual([gpt.ratios,gpt.resolutions],[['1:1','2:3','16:9'],['1K','2K']]);
 assert.deepEqual(gpt.specs.filter(spec=>spec.status==='available').map(spec=>`${spec.ratio} ${spec.resolution} ${spec.size}`),['1:1 1K 1024x1024','2:3 1K 1024x1536','16:9 1K 1920x1080','16:9 2K 2560x1440']);
 assert.equal(gpt.specs.find(spec=>spec.ratio==='9:16'&&spec.resolution==='1K').reason,'剧变的生图目录里没有这个规格','a size listed only for another model family stays closed');
 assert.deepEqual(list.image.catalog,{read_at:new Date(at).toISOString()});
 assert.deepEqual(list.image.logical.resolutions,['1K','2K']);
 // An unnamed 16:9 now runs on the default GPT model at the catalogue's size; 2K picks the 2K size; the job records the resolution.
 const wide=await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'cat1',prompt:PROMPT,ratio:'16:9',carded:false}})).body.job_id);
 assert.equal(wide.model,'gpt-image-2.6-sunburst');assert.equal(s.jubian.calls.at(-1).input.size,'1920x1080');
 const big=await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'cat2',prompt:PROMPT,ratio:'16:9',resolution:'2K',carded:false}})).body.job_id);
 assert.equal(big.state,'done');assert.equal(s.jubian.calls.at(-1).input.size,'2560x1440');
 const square=await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'cat3',prompt:PROMPT,carded:false}})).body.job_id);
 assert.equal(square.state,'done');assert.equal(s.jubian.calls.at(-1).input.size,'1024x1024','the built-in sizes never depend on the catalogue');
 // A token-priced model quotes a catalogue size by its pixels: 2K 16:9 (3.5 megapixels) above 1K 1:1.
 const small=(await s.call('POST','/api/muse/gen/image/quote',{body:{model:'gpt-image-2.5-sunburst',prompt:PROMPT}})).body.fen;
 const large=(await s.call('POST','/api/muse/gen/image/quote',{body:{model:'gpt-image-2.5-sunburst',prompt:PROMPT,ratio:'16:9',resolution:'2K'}})).body.fen;
 assert.ok(large>small*2,`2K 16:9 ${large} fen against 1K 1:1 ${small} fen`);
 // A failed later read keeps the last good catalogue.
 s.relay.setImageCatalog({error:'剧变不认主人存的平台令牌'});
 list=(await s.call('GET','/api/muse/gen/models')).body;
 assert.deepEqual(list.image.models.find(m=>m.id==='gpt-image-2.6-sunburst').resolutions,['1K','2K']);assert.deepEqual(list.image.catalog,{read_at:new Date(at).toISOString()});
});

test('image specs in a model table are checked: GPT models only, a catalogue prefix, known ratios and resolutions, no size twice',()=>{
 const withGpt=change=>({...DEFAULT_GEN_MODELS,image:{...DEFAULT_GEN_MODELS.image,models:DEFAULT_GEN_MODELS.image.models.map(m=>m.id==='gpt-image-2.5-sunburst'?change(m):m)}});
 assert.equal(validateGenModels(withGpt(m=>m)).image.models.get('gpt-image-2.5-sunburst').specs.length,8);
 const {specs,catalogPrefix,...plainGpt}=DEFAULT_GEN_MODELS.image.models.find(m=>m.id==='gpt-image-2.5-sunburst');void specs;void catalogPrefix;
 assert.equal(validateGenModels(withGpt(()=>plainGpt)).image.models.get('gpt-image-2.5-sunburst').specs,undefined,'a model without specs keeps its built-in sizes only');
 for(const bad of [m=>({...m,catalogPrefix:undefined}),m=>({...m,specs:[{ratio:'1:1',resolution:'1K',size:'1024x1024'}]}),m=>({...m,specs:[{ratio:'16:9',resolution:'8K',size:'1x1'}]}),
  m=>({...m,specs:[{ratio:'16:9',resolution:'2K',size:'2560x1440'},{ratio:'16:9',resolution:'2K',size:'2560x1440'}]}),m=>({...m,specs:[{ratio:'5:4',resolution:'1K',size:'1280x1024'}]}),
  m=>({...m,specs:[{ratio:'16:9',resolution:'2K',size:'2560x1440',price:1}]})])assert.throws(()=>validateGenModels(withGpt(bad)),/image specs/);
 const gemini=DEFAULT_GEN_MODELS.image.models.find(m=>m.id==='gemini-3.1-flash-image');
 assert.throws(()=>validateGenModels({...DEFAULT_GEN_MODELS,image:{...DEFAULT_GEN_MODELS.image,models:DEFAULT_GEN_MODELS.image.models.map(m=>m===gemini?{...m,catalogPrefix:'gemini',specs:[]}:m)}}),/image specs/);
});

test('an image 剧变 turns away with 429 is sent again on the same model until it is taken, and fails uncharged when it never is',async t=>{
 let busy=2;
 const jubian=fakeJubian({images:async()=>{if(busy-->0)throw new JubianGenError('rate_limited',{status:429});return {images:[{url:'https://cdn.jubian.example/1.png'}]};}});
 const s=await setup(t,{jubian,limits:{rateRetries:3,rateRetryMs:1}});
 const made=await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'r1',model:'gpt-image-2.5-flare',prompt:PROMPT,carded:false}})).body.job_id);
 assert.equal(made.state,'done');assert.equal(s.jubian.calls.length,3);assert.equal(made.attempts,undefined,'a turned-away send is not a try of another channel');
 busy=99;const before=s.jubian.calls.length;
 const refused=await s.settled((await s.call('POST','/api/muse/gen/image',{body:{request_id:'r2',model:'gpt-image-2.5-flare',prompt:PROMPT,carded:false}})).body.job_id);
 assert.equal(refused.state,'failed');assert.equal(refused.error.kind,'upstream_unavailable');assert.equal(s.jubian.calls.length-before,4);
 assert.deepEqual({fen:refused.cost.fen,state:refused.cost.state},{fen:0,state:'exact'});
});

test('twenty images of one person run at once and the others wait their turn',async t=>{
 let running=0,most=0,release;const gate=new Promise(resolve=>{release=resolve;});
 const jubian=fakeJubian({images:async()=>{most=Math.max(most,++running);await gate;running--;return {images:[{url:'https://cdn.jubian.example/1.png'}]};}});
 const s=await setup(t,{jubian});
 const ids=[];for(let i=0;i<45;i++)ids.push((await s.call('POST','/api/muse/gen/image',{body:{request_id:'many-'+i,model:'gpt-image-2.5-flare',prompt:PROMPT,carded:false}})).body.job_id);
 await waitFor(()=>running===20);assert.equal(most,20);assert.ok(ids.every(Boolean),'all forty-five are accepted');
 release();for(const id of ids)assert.equal((await s.settled(id)).state,'done');
 assert.equal(most,20);
});

test('image limits come from the environment',()=>{
 const defaults=resolveGenConfig({},{accountFile:'/x/accounts.json'});
 assert.deepEqual([defaults.imageTotal,defaults.imagePerAccount],[60,20]);
 const set=resolveGenConfig({MUSE_GEN_IMAGE_TOTAL:'30',MUSE_GEN_IMAGE_PER_ACCOUNT:'5'},{accountFile:'/x/accounts.json'});
 assert.deepEqual([set.imageTotal,set.imagePerAccount],[30,5]);
 assert.throws(()=>resolveGenConfig({MUSE_GEN_IMAGE_PER_ACCOUNT:'0'},{accountFile:'/x/accounts.json'}),/MUSE_GEN_IMAGE_PER_ACCOUNT/);
});

test('videoModels lists every video model with the durations, resolutions and ratios a video submit accepts',async t=>{
 const s=await setup(t);
 const listed=s.relay.videoModels();
 assert.deepEqual(listed.map(entry=>entry.id),DEFAULT_GEN_MODELS.video.models.map(entry=>entry.id));
 for(const entry of listed){
  const table=DEFAULT_GEN_MODELS.video.models.find(item=>item.id===entry.id);
  assert.deepEqual(entry,{id:table.id,durations:[...table.durations],resolutions:[...table.resolutions],ratios:[...table.ratios]});
  assert.ok(Math.min(...entry.durations)>=4,'no video model makes under 4 seconds');
 }
 listed[0].durations.push(99);
 assert.ok(!s.relay.videoModels()[0].durations.includes(99),'callers get copies');
});


test('#58 a terminal clip write recovers through an ordinary repeat of the original request without new paid work; a receipt lookup only reads',async t=>{
 const projects=createVideoProjectStore(new DatabaseSync(':memory:'));
 let s;t.after(async()=>{if(s)await s.relay.close();projects.close();});
 const project=projects.createProject({owner:'acct',name:'合成原单终态'}),episode=projects.createEpisode({project_id:project.id,number:1});
 const shot=projects.createShot({episode_id:episode.id,seconds:5,prompt:'合成原单镜头'});
 let blocked=true,holds=0,settles=0;
 const write=projects.updateClip;projects.updateClip=(id,fields)=>{if(blocked&&fields.state==='done')throw Error('synthetic final clip write');return write(id,fields);};
 const jubian=fakeJubian({submit:async()=>({taskId:'synthetic-original'}),status:async()=>({state:'succeeded',resultUrl:'https://synthetic.invalid/clip.mp4',tokens:48038})});
 const credit={genHold(){holds++;return null;},genSettle(){settles++;},reconcileGenHolds(){}};
 s=await setup(t,{jubian,credit,videoProjects:projects});
 const body={request_id:'synthetic-original',model:'doubao-seedance-2-0-260128',prompt:'合成原单镜头',resolution:'480p',duration_sec:5,carded:true,
  clip:{project_id:project.id,episode_id:episode.id,shot_ids:[shot.id],via:'muse'}};
 const first=await s.call('POST','/api/muse/gen/video',{body});assert.equal(first.status,202);
 const id=first.body.job_id;
 await waitFor(()=>s.store.get(id).status==='done');
 assert.equal(projects.clipByJob(id).state,'running');assert.equal(holds,1);assert.equal(settles,1);
 const before={supplier:jubian.calls.length,copies:s.tos.fetches.length,record:s.store.get(id)};
 blocked=false;
 assert.equal((await s.call('GET','/api/muse/gen/jobs/'+id,{account:'other'})).status,403);
 assert.equal(projects.clipByJob(id).state,'running');
 const receipt=await s.call('POST','/api/muse/gen/video',{body:{...body,receipt_only:true}});
 assert.equal(receipt.status,202);assert.equal(receipt.body.job_id,id);assert.equal(receipt.body.state,'done');
 assert.equal(projects.clipByJob(id).state,'running','a receipt lookup only reads');
 const repeat=await s.call('POST','/api/muse/gen/video',{body});
 assert.equal(repeat.status,202);assert.equal(repeat.body.job_id,id);assert.equal(repeat.body.state,'done');
 const repaired=projects.clipByJob(id);assert.equal(repaired.state,'done');
 await s.job(id);await s.call('GET','/api/muse/gen/jobs');
 assert.deepEqual(projects.clipByJob(id),repaired);assert.deepEqual(s.store.get(id),before.record);
 assert.equal(jubian.calls.length,before.supplier);assert.equal(s.tos.fetches.length,before.copies);assert.equal(holds,1);assert.equal(settles,1);
});

test('M02 failed clip admission retains its checked IDs across reads and restart without another hold or dispatch',async t=>{
 const projects=createVideoProjectStore(new DatabaseSync(':memory:'));
 t.after(()=>projects.close());
 const project=projects.createProject({owner:'acct',name:'演示·镜头归属'}),episode=projects.createEpisode({project_id:project.id,number:1});
 const shots=[1,2].map(()=>projects.createShot({episode_id:episode.id,seconds:5,prompt:'同一句演示画面'}));
 const target={project_id:project.id,episode_id:episode.id,shot_ids:[shots[0].id]};
 const jubian=fakeJubian(),s=await setup(t,{jubian,videoProjects:projects});
 const body={request_id:'m02-original',project:project.name,episode:1,model:'doubao-seedance-2-0-260128',prompt:'同一句演示画面',
  resolution:'480p',duration_sec:5,carded:true,clip:{...target,via:'console'}};
 const insert=projects.insertClip;
 projects.insertClip=()=>{throw Error('synthetic clip admission failure');};
 try{assert.equal((await s.call('POST','/api/muse/gen/video',{body})).status,500);}finally{projects.insertClip=insert;}
 const row=s.store.byRequest('acct',body.request_id);
 assert.equal(row.status,'failed');assert.equal(projects.clipByJob(row.id),undefined);
 assert.equal(JSON.parse(row.units_json).clip_target,undefined,'target IDs stay out of generic consumption metadata');
 assert.deepEqual(JSON.parse(row.params_json).clip_target,target);
 assert.deepEqual((await s.job(row.id)).clip_target,target);
 assert.deepEqual((await s.call('GET','/api/muse/gen/jobs?kind=video')).body.items[0].clip_target,target);
 assert.deepEqual((await s.relay.read('job',{id:row.id},{id:'acct'})).value.clip_target,target);
 assert.equal((await s.call('POST','/api/muse/gen/video',{body})).body.job_id,row.id);
 assert.equal(s.store.list({accountId:'acct',from:0,to:Date.now()+1000,limit:50,match:()=>true}).rows.length,1);
 await s.relay.close();
 const reopened=await setup(t,{storeFile:join(s.root,'generations','generations.sqlite'),jubian,videoProjects:projects});
 assert.deepEqual((await reopened.job(row.id)).clip_target,target);
 assert.equal((await reopened.relay.read('jobs',{}, {id:'acct'})).value.items[0].clip_target.shot_ids[0],shots[0].id);
 assert.equal(projects.listClips({episode_id:episode.id}).length,0);
 assert.equal(jubian.calls.length,0,'no submit, poll, image registration or other supplier operation');
 assert.equal((await reopened.job(row.id)).cost.fen,0);
});

test('M02 a readable original does not disclose target IDs after project membership is revoked',async t=>{
 const projects=createVideoProjectStore(new DatabaseSync(':memory:'));
 t.after(()=>projects.close());
 const project=projects.createProject({owner:'creator',members:['acct'],name:'演示·成员项目'}),episode=projects.createEpisode({project_id:project.id,number:1});
 const shot=projects.createShot({episode_id:episode.id,seconds:5,prompt:'演示画面'});
 const target={project_id:project.id,episode_id:episode.id,shot_ids:[shot.id]},id='gj_000000000000000000000063';
 const s=await setup(t,{videoProjects:projects,viewers:{canSee:async(viewer,owner)=>viewer==='lead'&&owner==='acct'}});
 assert.equal(s.store.insert({id,account_id:'acct',request_id:'m02-membership',params_hash:'fixture',kind:'video',provider:'jubian',model:'fixture',status:'failed',carded:0,
  cost_fen:0,cost_state:'exact',units_json:JSON.stringify({clip_target:target}),params_json:'{}',outputs_json:'[]',attempts_json:'[]',created_at:Date.now()}),true);
 assert.deepEqual((await s.job(id)).clip_target,target);
 assert.equal((await s.call('GET','/api/muse/gen/jobs/'+id,{account:'stranger'})).status,403);
 assert.equal((await s.job(id,'lead')).clip_target,undefined,'job hierarchy does not imply visibility of a different project owner');
 projects.updateProject(project.id,project.rev,{members:[]});
 const own=await s.job(id);assert.equal(own.job_id,id);assert.equal(own.clip_target,undefined);
 assert.equal((await s.call('GET','/api/muse/gen/jobs?kind=video')).body.items[0].clip_target,undefined);
 assert.equal((await s.relay.read('job',{id},{id:'acct'})).value.clip_target,undefined);
 assert.equal((await s.relay.read('job',{id},{id:'lead'})).status,404,'MCP keeps its existing own-account scope');
 assert.equal(s.jubian.calls.length,0);
});

test('M02 successful video billing and supplier input never receive target IDs from private admission metadata',async t=>{
 const projects=createVideoProjectStore(new DatabaseSync(':memory:')),ledger=createCreditStore(new DatabaseSync(':memory:'),{migrate:true});
 t.after(()=>{projects.close();ledger.close();});
 const accounts={ownerId:'owner',get:id=>({id,username:id}),list:()=>[{id:'owner',username:'owner'},{id:'acct',username:'acct'}]};
 const credit=createCredit({store:ledger,mode:()=>'enforce',accounts});
 credit.transfer({actor:'owner',requestId:'m02-private-funding',from:'company',to:'p:acct',fen:10000,via:'console'});
 const project=projects.createProject({owner:'acct',name:'演示·私有归属'}),episode=projects.createEpisode({project_id:project.id,number:1});
 const shot=projects.createShot({episode_id:episode.id,seconds:5,prompt:'演示门口'}),target={project_id:project.id,episode_id:episode.id,shot_ids:[shot.id]};
 const jubian=fakeJubian({submit:async()=>({taskId:'synthetic-private-target'}),status:async()=>({state:'succeeded',resultUrl:'https://ark.example/synthetic.mp4',tokens:48038})});
 const s=await setup(t,{jubian,credit,videoProjects:projects});
 const accepted=await s.call('POST','/api/muse/gen/video',{body:{request_id:'m02-private-ledger',project:project.name,episode:1,
  model:'doubao-seedance-2-0-260128',prompt:'演示门口',resolution:'480p',duration_sec:5,carded:true,clip:{...target,via:'console'}}});
 assert.equal(accepted.status,202);
 const done=await s.settled(accepted.body.job_id);assert.equal(done.state,'done');assert.deepEqual(done.clip_target,target);
 assert.equal(JSON.parse(s.store.get(done.job_id).units_json).clip_target,undefined);
 assert.equal(ledger.charge('gen:acct:m02-private-ledger').units.clip_target,undefined);
 assert.equal(ledger.wallet('p:acct').held,0);
 assert.doesNotMatch(JSON.stringify(jubian.calls.find(call=>call.op==='submit').input),/clip_target|project_id|episode_id|shot_ids/);
});


test('T04 recorded provider facts use the same authorized HTTP and Agent owner read, including permission withdrawal',async t=>{
 let allowed=true;
 const s=await setup(t,{start:false,viewers:{canSee:async(viewer,owner)=>allowed&&viewer==='lead'&&owner==='acct'}});
 const id='gj_'+'8'.repeat(24),at=Date.now();
 s.store.insert({id,account_id:'acct',request_id:'observation-only',params_hash:'h',kind:'video',provider:'jubian',model:'m',status:'running',carded:0,
  upstream_task_id:'synthetic-original',progress:0.45,provider_observation_json:JSON.stringify({phase:'running',phase_recorded_at:at,progress_recorded_at:at}),
  units_json:'{}',cost_state:'unpriced',outputs_json:'[]',attempts_json:'[]',params_json:'{}',created_at:at,started_at:at});
 const before=s.store.get(id),http=await s.call('GET','/api/muse/gen/jobs/'+id);
 const agent=await s.relay.read('job',{id},{id:'acct'});
 assert.deepEqual(http.body,agent.value);assert.equal(http.body.provider_observation.phase,'running');assert.equal(http.body.progress,0.45);
 assert.equal((await s.call('GET','/api/muse/gen/jobs/'+id,{account:'lead'})).status,200);
 allowed=false;
 const denied=await s.call('GET','/api/muse/gen/jobs/'+id,{account:'lead'});assert.equal(denied.status,403);assert.equal(denied.body.provider_observation,undefined);
 assert.deepEqual(s.store.get(id),before);assert.equal(s.jubian.calls.length,0,'readback adds no provider traffic or submissions');
});

test('MediaKit rejects unreadable and short output after a storage retry and releases the actual hold',async t=>{
 const ledger=createCreditStore(new DatabaseSync(':memory:'),{migrate:true});
 t.after(()=>ledger.close());
 const credit=createCredit({store:ledger,accounts:{ownerId:'acct',get:id=>({id}),list:()=>[{id:'acct'}]},mode:()=>'enforce'});
 credit.transfer({actor:'acct',requestId:'fund-media',from:'company',to:'p:acct',fen:10000,via:'console'});
 const tos=fakeTos(),copy=tos.fetchFromUrl,before=ledger.wallet('p:acct');
 let reads=0,attempts=0;
 const mediakit={async submitUpscale({clientToken}){return {taskId:clientToken};},async status(){reads++;return mediaSuccess;}};
 tos.fetchFromUrl=async(...args)=>{if(!attempts++)throw Error('temporary');return copy(...args);};
 const probeVideo=async(_tos,key)=>{
  if(!key.includes('/out/'))return mediaProbe();
  if(attempts===2)return {durationSec:7.9,frames:200};
  throw Error('private probe details');
 };
 const s=await setup(t,{credit,tos,mediakit,probeVideo,limits:{storageAttempts:1,refetchMs:20}});
 const source=await mediaSource(s);
 for(const [request_id,reason] of [['short','时长与原片不符'],['broken','无法读取']]){
  const receipt=await s.call('POST','/api/muse/gen/upscale',{body:{source,source_seconds:8,request_id,carded:false}});
  assert.equal(receipt.status,202);
  const key='gen:acct:'+request_id;
  assert.equal(ledger.charge(key).state,'held');
  const result=await s.settled(receipt.body.job_id);
  assert.equal(result.error.kind,'media_verification_failed');
  assert.ok(result.error.text.includes(reason));
  assert.deepEqual(result.outputs,[]);
  assert.equal(ledger.charge(key).state,'released');
  assert.deepEqual(ledger.wallet('p:acct'),before);
 }
 assert.equal(reads,3);
 assert.equal(s.relay.status().mediaKit.tracked,0);
});

test('the default twenty slots serve both methods and a duplicate racing for the last slot gets its receipt',async t=>{
 const blocked=Promise.withResolvers(),resume=Promise.withResolvers();
 let pause=false,started=0;
 const submit=async({clientToken})=>{started++;return {taskId:clientToken};};
 const mediakit={submitErase:submit,submitUpscale:submit,async status(){return {state:'running'};}};
 const stopList={async check(){if(pause){pause=false;blocked.resolve();await resume.promise;}}};
 const s=await setup(t,{mediakit,stopList});
 const send=async(index,offer=false)=>{
  const account='member-'+index,source=await mediaSource(s,account);
  const path='/api/muse/gen/'+(index%2?'erase':'upscale')+(offer?'?capacity=offer':'');
  return ()=>s.call('POST',path,{account,body:{source,source_seconds:8,request_id:'media-'+index,carded:false}});
 };
 for(let i=0;i<19;i++)assert.equal((await (await send(i))()).status,202);
 const last=await send(19,true);
 pause=true;
 const racing=last();
 await blocked.promise;
 try{
  const first=await last();
  assert.equal(first.status,202);
  await waitFor(()=>s.relay.status().mediaKit.confirmed===20);
  resume.resolve();
  assert.equal((await racing).body.job_id,first.body.job_id);
 }finally{resume.resolve();}
 const next=await send(20,true);
 assert.equal((await next()).body.code,'mediakit_shared_capacity');
 assert.equal(started,20);
});
