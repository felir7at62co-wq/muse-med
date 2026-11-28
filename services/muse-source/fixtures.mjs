/** Test helpers: an in-memory bucket, a scripted platform adapter and a movable clock. */
import {createHash} from 'node:crypto';
import {mkdtemp,realpath,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from './store.mjs';

export const DAY=86400000;
export const T0=Date.UTC(2026,10,28,4,0,0);

/** A clock tests can move. @param {number} [start] @returns {{now:()=>number,advance:(ms:number)=>void}} */
export function clock(start=T0){
 let t=start;
 return {now:()=>t,advance:ms=>{t+=ms;}};
}

/** @returns {import('./store.mjs').Store} Fresh in-memory store. */
export function memoryStore(){return openStore(':memory:');}

/**
 * A bucket in memory.
 * @returns {{head:Function,put:Function,link:Function,keys:Map<string,{bytes:number,path:string}>,puts:string[],failPut:{value:boolean}}} Bucket with test hooks.
 */
export function memoryObjects(){
 const keys=new Map(),puts=[],failPut={value:false};
 return {keys,puts,failPut,
  async head(key){const found=keys.get(key);return found?{bytes:found.bytes,sha256:null}:null;},
  async put(key,path,sha256){
   if(failPut.value)throw new Error('TOS upload failed (503)');
   const {size}=await import('node:fs').then(fs=>fs.statSync(path));
   keys.set(key,{bytes:size,path});puts.push(key);
  },
  link(key,seconds){return `https://tos.example/${key}?expires=${seconds}`;},
 };
}

/**
 * Write a pretend episode file and describe it as an adapter result.
 * @param {string} dir Directory.
 * @param {number} episode Episode number.
 * @param {{width?:number,height?:number,content?:string}} [options] Size and content.
 * @returns {Promise<object>} Adapter episode record.
 */
export async function episodeFile(dir,episode,options={}){
 const content=options.content??`episode ${episode} bytes`;
 const path=join(dir,`${String(episode).padStart(4,'0')}.mp4`);
 await writeFile(path,content);
 return {episode,path,bytes:Buffer.byteLength(content),sha256:createHash('sha256').update(content).digest('hex'),width:options.width??720,height:options.height??1280,durationMs:77000,videoCodec:'h264'};
}

/**
 * A scripted adapter: `script(job)` returns `{episodes?,failures?}`; every call is recorded.
 * @param {(job:object)=>Promise<object>|object} script Behavior per download.
 * @param {{title?:string,episodeCount?:number}} [catalog] Answer for `info`.
 * @returns {{download:Function,info:Function,calls:object[],infoCalls:string[]}} Adapter.
 */
export function scriptedAdapter(script,catalog={title:'测试剧',episodeCount:5}){
 const calls=[],infoCalls=[];
 return {calls,infoCalls,
  async download(job){calls.push({workId:job.workId,episodes:[...job.episodes],quality:job.quality,small:job.small});return {engineRevision:'rev1',capped:job.small===true,...await script(job)};},
  async info(workId){infoCalls.push(workId);return catalog;},
 };
}

/** A temporary directory, as its real path (macOS temp folders sit behind a symbolic link). @returns {Promise<string>} Path. */
export const tempDir=async()=>realpath(await mkdtemp(join(tmpdir(),'muse-source-test-')));
