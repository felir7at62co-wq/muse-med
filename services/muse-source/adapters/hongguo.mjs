/**
 * Hongguo through the plugin's own command line (`dsh --profile <name> hongguo …`). The command runs as a child in its
 * own process group with a short allow-list of environment variables, so the third-party engine and its native helper
 * never see this service's secrets. The adapter then checks every file the command reports before handing it on.
 */
import {spawn as nodeSpawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {readFile,realpath,stat} from 'node:fs/promises';
import {isAbsolute,join,sep} from 'node:path';

/** Variables passed through from the service's own environment. Nothing else is inherited. */
export const PASS_THROUGH_ENV=Object.freeze(['PATH','LANG','LC_ALL','TZ']);
/** Platform answers that look like a rate limit rather than withheld content. */
const LIMIT_PATTERN=/DEVICE_REGISTRATION_FAILED|RATE_?LIMIT|TOO_MANY_REQUESTS/i;
const NOT_RETRYABLE=new Set(['invalid_arguments','quality_unavailable','invalid_cli_identity']);

/** The environment a child gets. @param {Record<string,string>} extra Fixed variables from configuration. @param {NodeJS.ProcessEnv} source Service env. */
export function childEnv(extra,source=process.env){
 const env={};
 for(const key of PASS_THROUGH_ENV)if(source[key]!==undefined)env[key]=source[key];
 return {...env,...extra};
}

function sha256Of(path){
 return new Promise((resolve,reject)=>{
  const hash=createHash('sha256');
  createReadStream(path).on('data',chunk=>hash.update(chunk)).on('error',reject).on('end',()=>resolve(hash.digest('hex')));
 });
}

/**
 * Run the command and collect its last JSON line.
 * @param {{command:string[],args:string[],cwd:string,env:Record<string,string>,signal:AbortSignal,timeoutMs:number,spawn?:typeof nodeSpawn}} run Process settings.
 * @returns {Promise<{result:object|null,code:number|null,stderr:string}>} Parsed result, exit code and the end of stderr.
 */
export function runCommand(run){
 return new Promise(resolve=>{
  const [bin,...fixed]=run.command;
  const child=(run.spawn??nodeSpawn)(bin,[...fixed,...run.args],{cwd:run.cwd,env:run.env,detached:true,stdio:['ignore','pipe','pipe']});
  let out='',err='',settled=false;
  const kill=signal=>{try{process.kill(-child.pid,signal);}catch{try{child.kill(signal);}catch{/* already gone */}}};
  const stop=()=>{kill('SIGTERM');setTimeout(()=>kill('SIGKILL'),5000).unref?.();};
  if(run.signal.aborted)stop();else run.signal.addEventListener('abort',stop,{once:true});
  const timer=setTimeout(stop,run.timeoutMs);
  child.stdout.on('data',chunk=>{out+=chunk;if(out.length>4_000_000)out=out.slice(-2_000_000);});
  child.stderr.on('data',chunk=>{err=(err+chunk).slice(-4000);});
  const finish=code=>{
   if(settled)return;settled=true;clearTimeout(timer);run.signal.removeEventListener('abort',stop);
   const last=out.trim().split('\n').filter(Boolean).at(-1);
   let result=null;
   try{result=last?JSON.parse(last):null;}catch{result=null;}
   resolve({result,code,stderr:err});
  };
  child.on('error',()=>finish(null));
  child.on('close',code=>finish(code));
 });
}

/** Completed episodes recorded in a checkpoint file, in whatever nesting the plugin uses. @param {unknown} value @returns {object[]} */
export function completedFromCheckpoint(value){
 const found=[];
 const walk=node=>{
  if(Array.isArray(node)){for(const item of node)walk(item);return;}
  if(node&&typeof node==='object'){
   const episode=node.episode;
   if(episode&&typeof episode==='object'&&Number.isInteger(episode.index)&&typeof episode.path==='string')found.push(episode);
   else for(const child of Object.values(node))walk(child);
  }
 };
 walk(value);
 return found;
}

/**
 * Create the Hongguo adapter.
 * @param {{command:string[],profiles:{default:string,transcribe?:string},env?:Record<string,string>,runTimeoutMs?:number,
 *  engineRevision?:string,spawn?:typeof nodeSpawn,source?:NodeJS.ProcessEnv}} options Command line and profiles.
 * @returns {{download:Function,info:Function}} Adapter used by the runner and the catalog lookup.
 */
export function createHongguoAdapter(options){
 const timeoutMs=options.runTimeoutMs??1200000;
 const env=childEnv(options.env??{},options.source);
 const capped=small=>small===true&&Boolean(options.profiles.transcribe);

 async function verified(episode,root){
  if(!isAbsolute(episode.path))return null;
  const real=await realpath(episode.path).catch(()=>null);
  if(!real||!(real===root||real.startsWith(root+sep)))return null;
  const info=await stat(real).catch(()=>null);
  if(!info?.isFile()||info.size!==episode.bytes||!/^[a-f0-9]{64}$/.test(episode.sha256??''))return null;
  if(await sha256Of(real)!==episode.sha256)return null;
  return real;
 }

 return {
  /**
   * Download episodes of one work into `workDir` and report the verified ones. `small` asks for the transcription copy:
   * the capped profile runs when one is configured, and `capped` in the answer says whether it did.
   * @param {{workId:string,episodes:number[],quality:string,small?:boolean,workDir:string,signal:AbortSignal}} job What to fetch.
   * @returns {Promise<{episodes:object[],failures:object[],engineRevision?:string,capped:boolean}>} Verified files and per-episode failures.
   */
  async download(job){
   const root=await realpath(job.workDir);
   const small=capped(job.small);
   const run=await runCommand({command:options.command,
    args:['--profile',small?options.profiles.transcribe:options.profiles.default,'hongguo','download','--series',job.workId,'--episodes',job.episodes.join(','),'--quality',job.quality,'--output','out','--json'],
    cwd:root,env,signal:job.signal,timeoutMs,spawn:options.spawn});
   const result=run.result;
   if(!result)return {episodes:[],engineRevision:options.engineRevision,capped:small,
    failures:[{episode:null,code:job.signal.aborted?'cancelled':'no_output',message:`下载命令没有给出结果（退出码 ${run.code}）`,retryable:true,limit:false}]};
   let reported=[];
   if(result.ok===true)reported=(result.items??[]).flatMap(item=>item.episodes??[]).map(e=>({...e,index:e.index}));
   else if(typeof result.checkpoint==='string'&&isAbsolute(result.checkpoint)){
    try{reported=completedFromCheckpoint(JSON.parse(await readFile(result.checkpoint,'utf8')));}catch{reported=[];}
   }
   const wanted=new Set(job.episodes),episodes=[];
   for(const e of reported){
    if(!wanted.has(e.index)||episodes.some(x=>x.episode===e.index))continue;
    const path=await verified(e,root);
    if(!path)continue;
    episodes.push({episode:e.index,path,bytes:e.bytes,sha256:e.sha256,width:e.width??null,height:e.height??null,
     durationMs:Number.isFinite(e.durationSeconds)?Math.round(e.durationSeconds*1000):null,videoCodec:e.videoCodec??null});
   }
   const missing=job.episodes.filter(n=>!episodes.some(e=>e.episode===n));
   const failures=[];
   if(missing.length){
    const code=result.ok===true?'missing_episode':String(result.code??'operation_failed');
    const limit=LIMIT_PATTERN.test(JSON.stringify(result));
    for(const n of missing)failures.push({episode:n,code,message:String(result.message??'下载没有完成该集').slice(0,300),
     retryable:result.retryable!==false&&!NOT_RETRYABLE.has(code),limit});
   }
   return {episodes,failures,engineRevision:options.engineRevision,capped:small};
  },

  /**
   * Danmaku of some episodes, read by the plugin's `danmaku` command (anonymous, read-only, no files).
   * @param {string} workId Hongguo series id.
   * @param {number[]} episodes Episode numbers.
   * @param {AbortSignal} signal Cancellation.
   * @param {string} workDir Existing temporary directory to run in.
   * @returns {Promise<object>} The command's answer: `{ok:true,seriesId,episodes}` or `{ok:false,code,message}`.
   */
  async danmaku(workId,episodes,signal,workDir){
   const run=await runCommand({command:options.command,args:['--profile',options.profiles.default,'hongguo','danmaku','--series',workId,'--episodes',episodes.join(','),'--json'],
    cwd:workDir,env,signal,timeoutMs:options.danmakuTimeoutMs??120000,spawn:options.spawn});
   if(!run.result)return {ok:false,code:signal.aborted?'cancelled':'no_output',message:`弹幕命令没有给出结果（退出码 ${run.code}）`,retryable:true};
   return run.result;
  },

  /**
   * Title and episode count of a work, without downloading.
   * @param {string} workId Hongguo series id.
   * @param {AbortSignal} signal Cancellation.
   * @param {string} workDir Existing temporary directory to run in.
   * @returns {Promise<{title:string|null,episodeCount:number}>} Catalog facts.
   */
  async info(workId,signal,workDir){
   const run=await runCommand({command:options.command,args:['--profile',options.profiles.default,'hongguo','info','--series',workId,'--json'],
    cwd:workDir,env,signal,timeoutMs:120000,spawn:options.spawn});
   const result=run.result;
   const item=result?.ok!==false?(result?.items??result?.series??[]).find?.(x=>String(x.seriesId??x.id)===workId)??result?.items?.[0]:null;
   const count=item?.episodeCount??item?.episode_count;
   if(!item||!Number.isInteger(count)||count<1)throw Object.assign(new Error(String(result?.message??'红果没有返回这部剧的目录')),{code:String(result?.code??'catalog_unavailable')});
   return {title:typeof item.title==='string'?item.title:null,episodeCount:count};
  },
 };
}
