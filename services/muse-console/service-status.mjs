/** Live media capacity and job reads for the service status page and its JSON twin. */
import {SourceError,cookieHeader,jsonCaller} from './sources.mjs';

const JOB=/^gj_[0-9a-f]{24}$/;
const RESULT=/^go_[0-9a-f]{24}_[0-9]{1,2}$/;
const KINDS=['erase','upscale'];
const STATES=['queued','running','done','failed','canceled','uncertain'];
const RECENT_LIMIT=12;
const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const time=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?value:null;

function capacityView(value){
 if(!['available','full','unconfirmed'].includes(value?.state))throw new SourceError('bad_response',200);
 return {state:value.state,limit:count(value.limit),occupied:count(value.occupied),confirmed:count(value.confirmed),
  available:count(value.available),waiting:count(value.waiting),own_waiting:count(value.own_waiting),sampled_at:time(value.sampled_at)};
}

function taskView(job){
 if(typeof job?.job_id!=='string'||!JOB.test(job.job_id)||!KINDS.includes(job.kind)||!STATES.includes(job.state))throw new SourceError('bad_response',200);
 const queue=job.media_queue;
 return {job_id:job.job_id,kind:job.kind,state:job.state,
  progress:Number.isFinite(job.progress)&&job.progress>=0&&job.progress<=1?job.progress:null,
  media_queue:{provider_accepted:typeof queue?.provider_accepted==='boolean'?queue.provider_accepted:null,earlier_waiting:count(queue?.earlier_waiting)},
  started_at:time(job.started_at),finished_at:time(job.finished_at),
  outputs:Array.isArray(job.outputs)&&job.state==='done'?job.outputs.slice(0,12).flatMap(item=>typeof item?.ref==='string'&&RESULT.test(item.ref)?[{ref:item.ref}]:[]):[],
  error:job.error?{reason:typeof job.error.text==='string'?job.error.text.slice(0,240):null}:null};
}

/**
 * Read live generation data from the gateway with the viewer's own session cookie.
 * @param {{origin:string,cookieName:string,capacityEnabled:boolean,fetch?:typeof fetch,timeoutMs:number}} options Validated gateway location and timeout. Capacity reads are disabled unless the gateway's capacity interface is explicitly enabled.
 * @returns {{capacity:((session:string)=>Promise<object>)|null,recent:(session:string)=>Promise<object[]>,lookup:(session:string,id:string)=>Promise<object|null>}} Optional capacity reader, the viewer's recent media tasks and one permitted media task of any age. Lookup uses exact type-filtered reads without falling back to the general job route. All upstream calls are GETs; no account override is accepted.
 */
export function createMediaStatusSource({origin,cookieName,capacityEnabled,fetch=globalThis.fetch,timeoutMs}){
 const call=jsonCaller({origin,fetch,timeoutMs});
 const read=(session,path)=>call('GET','/api/muse/gen/'+path,{cookie:cookieHeader(cookieName,session)});
 return {
  capacity:capacityEnabled?async session=>capacityView(await read(session,'media-capacity')):null,
  async recent(session){
   const lists=await Promise.all(KINDS.map(async kind=>{
    const body=await read(session,'jobs?'+new URLSearchParams({kind,limit:String(RECENT_LIMIT)}));
    if(!Array.isArray(body?.items)||body.items.length>RECENT_LIMIT)throw new SourceError('bad_response',200);
    return body.items.map(taskView);
   }));
   return lists.flat().sort((left,right)=>(Date.parse(right.started_at)||0)-(Date.parse(left.started_at)||0)).slice(0,RECENT_LIMIT);
  },
  async lookup(session,id){
   for(const kind of KINDS){
    try{
     const body=await read(session,'jobs?'+new URLSearchParams({kind,id}));
     if(!Array.isArray(body?.items)||body.items.length>1)throw new SourceError('bad_response',200);
     if(body.items.length===0)continue;
     const job=body.items[0];
     if(job?.job_id!==id||job?.kind!==kind)throw new SourceError('bad_response',200);
     return taskView(job);
    }catch(error){
     if(error instanceof SourceError&&['not_found','forbidden'].includes(error.code))continue;
     throw error;
    }
   }
   return null;
  },
 };
}

async function readFact(call){
 try{return {status:'ready',value:await call()};}
 catch(error){
  if(error instanceof SourceError)return {status:'unavailable',value:null,
   ...error.code==='rate_limited'&&error.upstream===429?{error:{code:'rate_limited',retryAfter:count(error.retryAfter)}}:{}};
  throw error;
 }
}

const notConnected=()=>({status:'not_connected',value:null});

/**
 * Assemble the status shown in the console and returned to the Agent. A failed read leaves its facts unknown.
 * @param {{sources:object,viewer:{session:string},params:URLSearchParams}} ctx Current viewer and service-status query.
 * @returns {Promise<{media:{capacity:object,recent:object,lookup:object|null}}>} Reads distinguish not_connected, unavailable and ready (including an empty list). A rate-limited read carries error.code and nullable retryAfter seconds; a lookup retains these with the original id and leaves recent as not_requested. No capacity or provider acceptance is inferred from job state.
 */
export async function serviceStatusData(ctx){
 const source=ctx.sources.mediaStatus,session=ctx.viewer.session;
 const job=ctx.params.get('job')?.trim()||null;
 const readCapacity=source?.capacity?readFact(()=>source.capacity(session)):notConnected();
 if(job===null){
  const [capacity,recent]=await Promise.all([readCapacity,source?readFact(()=>source.recent(session)):notConnected()]);
  return {media:{capacity,recent,lookup:null}};
 }
 const id=job.slice(0,64);
 let status='invalid',task=null,error;
 if(JOB.test(job)){
  const result=source?await readFact(()=>source.lookup(session,job)):notConnected();
  status=result.status!=='ready'?result.status:result.value===null?'not_found':'found';
  task=result.value;
  error=result.error;
 }
 return {media:{capacity:await readCapacity,recent:{status:'not_requested',value:null},lookup:{id,status,task,...error?{error}:{}}}};
}

/**
 * Sign one result after the viewer requests it.
 * @param {{sources:object,viewer:{session:string},config:{publicOrigin:string}}} ctx Signed-in viewer and configured gateway origin.
 * @param {string|null} ref Result reference from the status view.
 * @returns {Promise<string|null>} Gateway-signed video URL, or null when the result cannot be opened by this viewer.
 */
export async function serviceResultUrl(ctx,ref){
 if(typeof ref!=='string'||!RESULT.test(ref)||!ctx.sources.media)return null;
 const links=await ctx.sources.media.sign(ctx.viewer.session,[ref],'full',{origin:ctx.config.publicOrigin});
 const result=links.get(ref);
 return result?.kind==='video'?result.url:null;
}
