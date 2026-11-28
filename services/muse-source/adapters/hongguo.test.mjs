import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {childEnv,completedFromCheckpoint,createHongguoAdapter,runCommand} from './hongguo.mjs';
import {tempDir} from '../fixtures.mjs';

const FAKE=`
import {createHash} from 'node:crypto';
import {mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
const args=process.argv.slice(2);
const at=name=>args[args.indexOf(name)+1];
const mode=process.env.FAKE_MODE;
const series=at('--series');
const command=args.slice(args.indexOf('--profile')+2)[1];
writeFileSync('profile.txt',at('--profile')+' '+args.join(' '));
const out=resolve(at('--output')??'out');
const dir=join(out,'剧-'+series);
mkdirSync(dir,{recursive:true});
const sha=text=>createHash('sha256').update(text).digest('hex');
const episode=(index,path,content)=>({index,path,bytes:Buffer.byteLength(content),sha256:sha(content),width:720,height:1280,durationSeconds:77,videoCodec:'h264',quality:'720p'});
const write=(index,content=\`ep \${index}\`)=>{const path=join(dir,String(index).padStart(4,'0')+'.mp4');writeFileSync(path,content);return episode(index,path,content);};
if(mode==='hang'){setInterval(()=>{},1000);}
else if(command==='info'){console.log(JSON.stringify({ok:true,items:[{seriesId:series,title:'测试剧',episodeCount:7}]}));}
else if(command==='danmaku'){
 if(mode==='silent'){}
 else console.log(JSON.stringify({ok:true,seriesId:series,episodes:at('--episodes').split(',').map(Number).map(episode=>({episode,ok:true,total:2,pages:1,truncated:false,items:[{offsetMs:1000,text:'好看',likes:1,plusOnes:0}]}))}));
}
else{
 const wanted=at('--episodes').split(',').map(Number);
 if(mode==='ok')console.log(JSON.stringify({ok:true,items:[{seriesId:series,title:'剧',episodeCount:5,complete:false,episodes:wanted.map(n=>write(n))}]}));
 if(mode==='partial'){
  const first=write(wanted[0]);
  const checkpoint=join(out,'.checkpoint.json');
  writeFileSync(checkpoint,JSON.stringify({completed:[{seriesId:series,vid:'v',episode:first}]}));
  console.log(JSON.stringify({ok:false,complete:false,code:'source_unavailable',message:'第 2 集延后重试仍未取到片源',retryable:true,checkpoint}));
 }
 if(mode==='tamper'){const e=write(wanted[0]);e.sha256='0'.repeat(64);console.log(JSON.stringify({ok:true,items:[{seriesId:series,episodes:[e]}]}));}
 if(mode==='outside'){const path=join(tmpdir(),'muse-source-outside-'+process.pid+'.mp4');writeFileSync(path,'x');console.log(JSON.stringify({ok:true,items:[{seriesId:series,episodes:[episode(wanted[0],path,'x')]}]}));}
 if(mode==='limit')console.log(JSON.stringify({ok:false,code:'source_unavailable',message:'x',sourceFailures:[{code:'DEVICE_REGISTRATION_FAILED'}]}));
 if(mode==='invalid')console.log(JSON.stringify({ok:false,code:'invalid_arguments',message:'bad'}));
 if(mode==='silent'){}
 if(mode==='env')console.log(JSON.stringify({ok:true,items:[],envKeys:Object.keys(process.env)}));
}
`;

async function setup(mode,extra={}){
 const dir=await tempDir();
 const script=join(dir,'fake.mjs');
 await writeFile(script,FAKE);
 const workDir=join(dir,'work');
 await mkdir(workDir);
 const adapter=createHongguoAdapter({command:[process.execPath,script],profiles:{default:'hongguo',transcribe:'hongguo-480'},env:{FAKE_MODE:mode},
  runTimeoutMs:5000,engineRevision:'rev9',source:{PATH:process.env.PATH,SECRET_TOKEN:'nope'},...extra});
 return {adapter,workDir,dir};
}
const job=(workDir,extra={})=>({workId:'770',episodes:[1,2],quality:'auto',workDir,signal:new AbortController().signal,...extra});

test('a successful command yields verified episodes with their measurements', async()=>{
 const {adapter,workDir}=await setup('ok');
 const result=await adapter.download(job(workDir));
 assert.deepEqual(result.episodes.map(e=>[e.episode,e.width,e.height,e.durationMs,e.videoCodec]),[[1,720,1280,77000,'h264'],[2,720,1280,77000,'h264']]);
 assert.deepEqual(result.failures,[]);
 assert.equal(result.engineRevision,'rev9');
 const args=await readFile(join(workDir,'profile.txt'),'utf8');
 assert.match(args,/^hongguo --profile hongguo|^hongguo /);
 assert.match(args,/download --series 770 --episodes 1,2 --quality auto --output out --json/);
});

test('the transcription copy uses the capped profile and says so; without that profile it is a full copy', async()=>{
 const {adapter,workDir}=await setup('ok');
 assert.equal((await adapter.download(job(workDir))).capped,false);
 assert.equal((await adapter.download(job(workDir,{small:true}))).capped,true);
 assert.match(await readFile(join(workDir,'profile.txt'),'utf8'),/^hongguo-480 /);
 const plain=await setup('ok',{profiles:{default:'hongguo',transcribe:null}});
 const result=await plain.adapter.download(job(plain.workDir,{small:true}));
 assert.equal(result.capped,false);
 assert.match(await readFile(join(plain.workDir,'profile.txt'),'utf8'),/^hongguo /);
});

test('danmaku runs the plugin command with the default profile and returns its answer; a silent command is a retryable failure', async()=>{
 const {adapter,workDir}=await setup('ok');
 const answer=await adapter.danmaku('770',[2,3],new AbortController().signal,workDir);
 assert.deepEqual(answer.episodes.map(e=>[e.episode,e.items[0].text]),[[2,'好看'],[3,'好看']]);
 assert.match(await readFile(join(workDir,'profile.txt'),'utf8'),/^hongguo --profile hongguo hongguo danmaku --series 770 --episodes 2,3 --json$/);
 const silent=await setup('silent');
 assert.deepEqual(await silent.adapter.danmaku('770',[1],new AbortController().signal,silent.workDir),
  {ok:false,code:'no_output',message:'弹幕命令没有给出结果（退出码 0）',retryable:true});
});

test('a failed command still yields the episodes its checkpoint recorded, and fails the others', async()=>{
 const {adapter,workDir}=await setup('partial');
 const result=await adapter.download(job(workDir));
 assert.deepEqual(result.episodes.map(e=>e.episode),[1]);
 assert.deepEqual(result.failures.map(f=>[f.episode,f.code,f.retryable,f.limit]),[[2,'source_unavailable',true,false]]);
});

test('a file whose hash does not match, or that lies outside the work directory, is not accepted', async()=>{
 for(const mode of ['tamper','outside']){
  const {adapter,workDir}=await setup(mode);
  const result=await adapter.download(job(workDir,{episodes:[1]}));
  assert.deepEqual(result.episodes,[],mode);
  assert.equal(result.failures[0].episode,1,mode);
 }
});

test('limit-type answers are flagged and invalid requests are not retried', async()=>{
 const limited=await setup('limit');
 assert.equal((await limited.adapter.download(job(limited.workDir))).failures[0].limit,true);
 const invalid=await setup('invalid');
 const failure=(await invalid.adapter.download(job(invalid.workDir))).failures[0];
 assert.equal(failure.code,'invalid_arguments');
 assert.equal(failure.retryable,false);
});

test('a command with no output fails every episode as retryable', async()=>{
 const {adapter,workDir}=await setup('silent');
 const result=await adapter.download(job(workDir));
 assert.equal(result.failures.length,1);
 assert.equal(result.failures[0].episode,null);
 assert.equal(result.failures[0].code,'no_output');
 assert.equal(result.failures[0].retryable,true);
});

test('cancelling stops a command that never ends', async()=>{
 const {adapter,workDir}=await setup('hang');
 const controller=new AbortController();
 setTimeout(()=>controller.abort(),150);
 const started=Date.now();
 const result=await adapter.download(job(workDir,{signal:controller.signal}));
 assert.ok(Date.now()-started<4000);
 assert.equal(result.failures[0].code,'cancelled');
});

test('the child sees only the allow-listed environment', async()=>{
 const env=childEnv({FAKE_MODE:'env',HOME:'/h'},{PATH:'/usr/bin',LANG:'C',SECRET_TOKEN:'x',MUSE_SOURCE_TOS_ENV_FILE:'/etc/x',DEEPSEEK_API_KEY:'k'});
 assert.deepEqual(Object.keys(env).sort(),['FAKE_MODE','HOME','LANG','PATH']);
 const dir=await tempDir();
 const script=join(dir,'fake.mjs');
 await writeFile(script,FAKE);
 const {result}=await runCommand({command:[process.execPath,script],args:['--profile','p','hongguo','download','--series','1','--episodes','1','--output','out'],cwd:dir,env:{...env,PATH:process.env.PATH},
  signal:new AbortController().signal,timeoutMs:5000});
 assert.ok(result.envKeys.includes('FAKE_MODE'));
 for(const key of ['SECRET_TOKEN','MUSE_SOURCE_TOS_ENV_FILE','DEEPSEEK_API_KEY'])assert.equal(result.envKeys.includes(key),false,key);
});

test('info reads title and episode count', async()=>{
 const {adapter,workDir}=await setup('ok');
 assert.deepEqual(await adapter.info('770',new AbortController().signal,workDir),{title:'测试剧',episodeCount:7});
});

test('completedFromCheckpoint finds episodes at any depth', ()=>{
 const found=completedFromCheckpoint({a:{completed:[{seriesId:'1',episode:{index:2,path:'/x/2.mp4'}},{episode:{index:'x'}}]},b:[{episode:{index:3,path:'/x/3.mp4'}}]});
 assert.deepEqual(found.map(e=>e.index),[2,3]);
});
