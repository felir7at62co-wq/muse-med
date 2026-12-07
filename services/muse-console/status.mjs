/** Running state and version of the watched systemd services, read without privileges. */
import {execFile} from 'node:child_process';
import {readlink} from 'node:fs/promises';
import {basename} from 'node:path';

function systemctlShow(unit,run){
 return new Promise(resolve=>{
  run('systemctl',['show',unit,'--property=ActiveState,SubState,ActiveEnterTimestamp,InactiveEnterTimestamp,NRestarts,Type,Result','--no-pager'],{timeout:5000},(error,stdout)=>{
   if(error){resolve(null);return;}
   resolve(Object.fromEntries(String(stdout).split('\n').filter(Boolean).map(line=>{const index=line.indexOf('=');return [line.slice(0,index),line.slice(index+1)];})));
  });
 });
}

// systemd prints a start time in the host's zone; the console's host keeps Beijing time (CST), and UTC is read too.
const ZONES={CST:'+08:00',UTC:'Z',GMT:'Z'};
function startedAt(text){
 const found=/^\w{3} (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([A-Z]{3,5})$/.exec(String(text??'').trim());
 const at=found&&ZONES[found[3]]?Date.parse(`${found[1]}T${found[2]}${ZONES[found[3]]}`):NaN;
 return Number.isFinite(at)?at:null;
}

/**
 * Read state and version for each configured service.
 * @param {ReadonlyArray<{id:string,name:string,unit:string,release:string|null}>} services Watched services from the configuration.
 * @param {{run?:typeof execFile,link?:typeof readlink}} [seams] Test seams.
 * @returns {Promise<Array<{id:string,name:string,unit:string,state:string,since:string|null,sinceAt:number|null,endedAt:number|null,restarts:number|null,oneshot:boolean,result:string|null,version:string|null}>>} One entry per service; `state` is `unknown` when systemd could not be asked; `sinceAt` is the last start and `endedAt` the last stop in epoch milliseconds when its zone is known; `restarts` counts only systemd's own automatic restarts (`NRestarts`), not a deploy or a manual restart; `oneshot` marks a `Type=oneshot` unit and `result` is systemd's `Result` of its last run.
 */
export async function serviceStates(services,{run=execFile,link=readlink}={}){
 return Promise.all(services.map(async service=>{
  const shown=await systemctlShow(service.unit,run);
  let version=null;
  if(service.release){try{version=basename(await link(service.release));}catch{version=null;}}
  return {
   id:service.id,name:service.name,unit:service.unit,
   state:shown?.ActiveState==='active'?(shown.SubState==='running'?'running':shown.SubState||'active'):shown?.ActiveState||'unknown',
   since:shown?.ActiveEnterTimestamp||null,sinceAt:startedAt(shown?.ActiveEnterTimestamp),endedAt:startedAt(shown?.InactiveEnterTimestamp),
   restarts:shown?.NRestarts===undefined?null:Number(shown.NRestarts),oneshot:shown?.Type==='oneshot',result:shown?.Result||null,
   version,
  };
 }));
}
