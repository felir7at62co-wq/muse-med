/** Bind to the existing trusted station socket and the console's fresh data access check. No browser cookies or caller roles. */
import {createDataSource,dataViewer} from './sources.mjs';
import {isAbsolute} from 'node:path';

/** The board reads an outside agent may make, each answered by the Muse read ability of the same name. */
export const STATION_BOARD_ABILITIES=Object.freeze({board:'data.boards',adx:'data.adx',shortdramas:'data.shortdramas',
 adxThemes:'data.adx.themes',adxThemeWorks:'data.adx.works'});

/**
 * Open the station in console authentication mode with a fresh context for each caller.
 * @param {{socketPath?:string|null,resolveAuthorizedContext?:Function,fetch?:Function,
 *  readAbility?:(ctx:object,name:string,args:object,data:object)=>Promise<object>}} options Configured socket, console-owned identity
 *  resolver, and the runner of a Muse read ability over a given data source; without `readAbility` the reader offers no board reads.
 * @returns {Promise<Function|undefined>} Uncached catalog reader with an availability check and, with `readAbility`, a `board` read;
 *  undefined when the station is unavailable.
 */
export async function createStationReader({socketPath,resolveAuthorizedContext,fetch,readAbility}={}){
 if(!socketPath||!isAbsolute(socketPath)||Buffer.byteLength(socketPath)>100||typeof resolveAuthorizedContext!=='function')return undefined;
 const source=()=>createDataSource({socketPath,fetch,ttlMs:0});
 const available=async()=>{
  const health=await source().health().catch(()=>null);
  return health?.app==='muse-data-web'&&health.mode==='server'&&health.auth==='console';
 };
 if(!await available())return undefined;
 async function context(id,identity){
  const ctx=await resolveAuthorizedContext(id,identity);
  if(!ctx||ctx.me.id!==id||!id||ctx.me.disabled||ctx.viewer.state!=='signed-in'||ctx.viewer.account?.disabled||ctx.viewer.account?.id!==id)throw Error('Access unavailable');
  return ctx;
 }
 // The viewer is checked again after the read, so a role or name changed during it fails the read.
 async function checked(id,identity,before){
  const after=dataViewer(await context(id,identity));
  if(before.role!==after.role||before.username!==after.username)throw Error('Viewer changed');
 }
 const read=async (id,query,identity)=>{
  const before=dataViewer(await context(id,identity));
  const result=await source().collected(before,query);
  await checked(id,identity,before);
  return {total:result.total,items:result.items.map(({id,sourceId,title,author,platform,origin,observedAt})=>
   ({id,sourceId,title,author,platform,origin,observedAt}))};
 };
 read.available=available;
 if(typeof readAbility==='function'){
  read.adxTopics=async()=>true;
  read.board=async(id,{tool,args},identity)=>{
   if(!Object.hasOwn(STATION_BOARD_ABILITIES,tool))throw Error('Unknown board');
   const ctx=await context(id,identity),before=dataViewer(ctx);
   const result=await readAbility(ctx,STATION_BOARD_ABILITIES[tool],args,source());
   await checked(id,identity,before);
   return result;
  };
 }
 return read;
}
