/**
 * The TOS bucket, through the pinned `@volcengine/tos-sdk`. The service keeps no media: a file is uploaded once without
 * overwriting anything, checked with HeadObject, and later handed out as a time-limited signed link. The credentials come
 * from a private env-style file that only this process can read; the child commands never see it.
 */
import {constants} from 'node:fs';
import {lstat,open,realpath} from 'node:fs/promises';
import {isAbsolute,resolve} from 'node:path';

/**
 * Read the two key lines from a private file (absolute path, regular file, mode 0600 or 0640, at most 4 KiB).
 * @param {string} path Credentials file.
 * @returns {Promise<{accessKeyId:string,secretAccessKey:string}>} Keys; errors never include file contents.
 */
export async function readCredentials(path){
 const bad=why=>new Error(`MUSE_SOURCE_TOS_ENV_FILE ${why}`);
 if(!isAbsolute(path)||resolve(path)!==path)throw bad('must be an absolute path');
 const info=await lstat(path).catch(()=>null);
 if(!info?.isFile()||await realpath(path)!==path)throw bad('must be a regular file without symbolic links');
 if(![0o600,0o640].includes(info.mode&0o7777))throw bad('must have mode 0600 or 0640');
 if(info.size===0||info.size>4096)throw bad('must hold the two key lines');
 const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
 let text;
 try{text=new TextDecoder('utf-8',{fatal:true}).decode(await handle.readFile());}catch{throw bad('must be UTF-8 text');}finally{await handle.close();}
 const values=new Map();
 for(const line of text.split(/\r?\n/)){
  const match=/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
  if(match&&!line.trim().startsWith('#'))values.set(match[1],match[2].replace(/^(['"])(.*)\1$/,'$2'));
 }
 const accessKeyId=values.get('VOLCENGINE_ACCESS_KEY_ID')??'',secretAccessKey=values.get('VOLCENGINE_SECRET_ACCESS_KEY')??'';
 if(!/^[\x21-\x7e]{8,256}$/.test(accessKeyId)||!/^[\x21-\x7e]{8,256}$/.test(secretAccessKey))throw bad('must set VOLCENGINE_ACCESS_KEY_ID and VOLCENGINE_SECRET_ACCESS_KEY');
 return {accessKeyId,secretAccessKey};
}

const META_SHA256='sha256';

const statusOf=error=>{
 const code=error?.statusCode??error?.status;
 return Number.isInteger(code)?code:null;
};

/**
 * Open the bucket. The SDK is loaded here and nowhere else, so tests never need it.
 * @param {{bucket:string,region:string,endpoint:string}} settings Bucket coordinates; the bucket stays private.
 * @param {{accessKeyId:string,secretAccessKey:string}} credentials Keys.
 * @param {string} [sdk] Module to import, overridden in tests.
 * @returns {Promise<{head:Function,put:Function,link:Function}>} Object store used by the runner and for signed links.
 */
export async function createTosStore(settings,credentials,sdk='@volcengine/tos-sdk'){
 const loaded=await import(sdk);
 const TosClient=loaded.TosClient??loaded.default?.TosClient;
 if(typeof TosClient!=='function')throw new Error('TOS SDK is unavailable');
 const client=new TosClient({accessKeyId:credentials.accessKeyId,accessKeySecret:credentials.secretAccessKey,region:settings.region,
  endpoint:settings.endpoint,secure:true,enableCRC:true,maxRetryCount:2,requestTimeout:120000,connectionTimeout:10000});
 const {bucket}=settings;
 return {
  /** @param {string} key @returns {Promise<{bytes:number,sha256:string|null}|null>} Object facts, null when absent. */
  async head(key){
   try{
    const data=(await client.headObject({bucket,key})).data;
    const bytes=Number(data['content-length']);
    const sha256=data[`x-tos-meta-${META_SHA256}`];
    return {bytes:Number.isSafeInteger(bytes)?bytes:-1,sha256:typeof sha256==='string'&&/^[0-9a-f]{64}$/.test(sha256)?sha256:null};
   }catch(error){
    if(statusOf(error)===404)return null;
    throw new Error(`TOS head failed (${statusOf(error)??'connection lost'})`);
   }
  },
  /** Upload a file once; an object that appeared meanwhile is left alone. */
  async put(key,path,sha256,contentType,signal){
   signal.throwIfAborted();
   const cancel=TosClient.CancelToken.source();
   const abort=()=>cancel.cancel('cancelled');
   signal.addEventListener('abort',abort,{once:true});
   try{
    await client.uploadFile({bucket,key,file:path,contentType,meta:{[META_SHA256]:sha256},forbidOverwrite:true,acl:'private',
     partSize:20*1024*1024,taskNum:2,cancelToken:cancel.token});
   }catch(error){
    signal.throwIfAborted();
    const code=statusOf(error);
    if(code===409||code===412)return;
    throw new Error(`TOS upload failed (${code??'connection lost'})`);
   }finally{signal.removeEventListener('abort',abort);}
  },
  /** @param {string} key @param {number} seconds @returns {string} Signed GET link. */
  link(key,seconds){return client.getPreSignedUrl({bucket,key,method:'GET',expires:seconds});},
 };
}
