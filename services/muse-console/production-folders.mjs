/**
 * 转写生产: the cloud Muse's folder of dramas being transcribed, one folder per drama named `<剧名>-<作品号>`. The cloud
 * workspace is private, so the console reads a copy that holds the folder names only (`muse-console-scripts-copy.service`);
 * what is inside a folder is never read. The work number is the platform's own (Hongguo's series number), so a folder
 * that was renamed after the drama's first transcription still names the same drama.
 */
import {readdirSync,lstatSync} from 'node:fs';
import {join} from 'node:path';

// `<剧名>-<作品号>`: the number is the last run of digits after the final hyphen, six or more of them.
const NAME=/^(.+)-(\d{6,30})$/u;

/**
 * Read-only list of the dramas in 转写生产.
 * @param {{root:string,now?:()=>number,ttlMs?:number,max?:number}} options Folder of the copy, clock, cache lifetime (default one minute) and cap on listed folders.
 * @returns {{list:()=>{title:string,workId:string}[]}} `list` gives each folder's drama name and work number; hidden entries, links, files and names without a work number are left out, and a folder that cannot be read is an empty list.
 */
export function createProductionFolders({root,now=Date.now,ttlMs=60_000,max=5000}){
 let cache=null;
 return {
  list(){
   if(cache&&now()-cache.at<ttlMs)return cache.rows;
   const rows=[];
   let names=[];
   try{names=readdirSync(root);}catch{}
   for(const raw of names){
    const name=raw.normalize('NFC'),found=NAME.exec(name);
    if(!found||name.startsWith('.')||rows.length>=max)continue;
    try{if(!lstatSync(join(root,raw)).isDirectory())continue;}catch{continue;}
    rows.push({title:found[1].trim(),workId:found[2]});
   }
   cache={at:now(),rows};
   return rows;
  },
 };
}
