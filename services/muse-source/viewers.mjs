/**
 * Who may see whose downloads and change the settings, from the console's viewers file
 * (`{version:1,generated_at,all:[account…],sees:{lead:[member…]}}`). A missing, unreadable or stale file (older than an
 * hour) leaves everyone able to see only themselves and nobody able to change settings.
 */
import {readFileSync} from 'node:fs';

export const STALE_MS=60*60*1000;

/**
 * Read the file now.
 * @param {string|null} path Viewers file, or null when none is configured.
 * @param {number} now Milliseconds.
 * @returns {{all:Set<string>,sees:Map<string,string[]>}|null} The parsed file, or null when absent or stale.
 */
export function readViewers(path,now){
 if(!path)return null;
 try{
  const value=JSON.parse(readFileSync(path,'utf8'));
  if(value?.version!==1||!Number.isFinite(value.generated_at)||now-value.generated_at>STALE_MS)return null;
  if(!Array.isArray(value.all)||value.sees===null||typeof value.sees!=='object')return null;
  return {all:new Set(value.all.filter(a=>typeof a==='string')),sees:new Map(Object.entries(value.sees).map(([k,v])=>[k,Array.isArray(v)?v.filter(a=>typeof a==='string'):[]]))};
 }catch{return null;}
}

/**
 * Create a reader that re-reads the file at most every few seconds.
 * @param {string|null} path Viewers file path.
 * @param {{now?:()=>number,refreshMs?:number}} [options] Clock and refresh time.
 * @returns {{scope:(accountId:string)=>{all:boolean,accounts:string[]|null},canManage:(accountId:string,gatewayAdmin:boolean)=>boolean}} Reader.
 */
export function createViewers(path,options={}){
 const now=options.now??Date.now;
 const refreshMs=options.refreshMs??5000;
 let cached=null,at=-Infinity;
 const current=()=>{
  if(now()-at>=refreshMs){cached=readViewers(path,now());at=now();}
  return cached;
 };
 return {
  /** @returns {{all:boolean,accounts:string[]|null}} `accounts` null means everyone. */
  scope(accountId){
   const file=current();
   if(file?.all.has(accountId))return {all:true,accounts:null};
   return {all:false,accounts:[accountId,...(file?.sees.get(accountId)??[])]};
  },
  /** Settings may be changed by console administrators; without a viewers file, by gateway administrators. */
  canManage(accountId,gatewayAdmin){
   if(!path)return gatewayAdmin;
   return current()?.all.has(accountId)===true;
  },
 };
}
