/**
 * Reads back one small object through the same upload, HeadObject and signed-link paths the runner uses, so a TOS key
 * that cannot write the prefix, cannot read back its own object or points at another bucket is reported before the
 * service fails its first real download. No key material is printed or returned.
 */
import {createHash,randomBytes} from 'node:crypto';
import {mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

/**
 * Check one TOS key against the bucket and prefix it is configured for.
 * @param {{bucket:string,region:string,endpoint:string,prefix:string}} settings Bucket coordinates and object prefix.
 * @param {(settings:object,credentials:object)=>Promise<{put:Function,head:Function,link:Function}>} open Object store factory.
 * @param {{accessKeyId:string,secretAccessKey:string}} credentials Sub-account keys.
 * @param {(url:string)=>Promise<{ok:boolean,status:number,text:()=>Promise<string>}>} [fetchImpl] HTTP client for the signed link.
 * @returns {Promise<{ok:boolean,steps:string[],key:string,failed?:string}>} Which steps passed and the probe object left behind.
 */
export async function probeTos(settings,open,credentials,fetchImpl=fetch){
 const {prefix}=settings,key=`${prefix.replace(/^\/+|\/+$/g,'')}/probe/${new Date().toISOString().slice(0,10)}/${randomBytes(8).toString('hex')}.txt`;
 const body=`muse-source probe ${new Date().toISOString()}\n`,sha256=createHash('sha256').update(body).digest('hex');
 const dir=join(tmpdir(),`muse-source-probe-${randomBytes(6).toString('hex')}`);
 const steps=[],fail=(step,detail)=>({ok:false,steps,key,failed:`${step}: ${detail}`});
 await mkdir(dir,{recursive:true,mode:0o700});
 try{
  const file=join(dir,'probe.txt');
  await writeFile(file,body,{mode:0o600});
  const objects=await open({bucket:settings.bucket,region:settings.region,endpoint:settings.endpoint},credentials);
  const controller=new AbortController();
  try{await objects.put(key,file,sha256,'text/plain',controller.signal);}catch(error){return fail('upload',String(error?.message??error));}
  steps.push('upload');
  let head;
  try{head=await objects.head(key);}catch(error){return fail('read back',String(error?.message??error));}
  if(!head||head.bytes!==Buffer.byteLength(body)||head.sha256!==sha256)return fail('read back',`unexpected object ${JSON.stringify(head)}`);
  steps.push('read back');
  const response=await fetchImpl(objects.link(key,60),{redirect:'error'});
  if(!response.ok)return fail('signed link',`HTTP ${response.status}`);
  if(await response.text()!==body)return fail('signed link','different bytes');
  steps.push('signed link');
  return {ok:true,steps,key};
 }finally{
  await rm(dir,{recursive:true,force:true});
 }
}
