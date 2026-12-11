/**
 * How long a console response waited for the gateway, sent as its `Server-Timing` header and, for a page, logged with the
 * time it spent in the console's own databases; and a short reuse of the ledger's spending totals
 * (`/api/muse/credit/summary`). Every request runs in its own timing store; gateway calls and statements made outside a
 * request (timers) are neither timed nor reused.
 */
import {AsyncLocalStorage} from 'node:async_hooks';
import {StatementSync} from 'node:sqlite';

const requests=new AsyncLocalStorage();
// The databases are synchronous, so each statement's time is added to the request that ran it. `node:sqlite` has no hook
// for this, hence the wrapped methods.
for(const name of ['all','get','run']){
 const statement=StatementSync.prototype[name];
 StatementSync.prototype[name]=function(...args){
  const request=requests.getStore();
  if(!request)return statement.apply(this,args);
  const from=performance.now();
  try{return statement.apply(this,args);}
  finally{request.db+=performance.now()-from;}
 };
}

// One line per page: where it was, how long it took, and how much of that was the gateway and the databases. Of the query
// only the range and kind are kept, which decide how much a page reads and name nobody.
function pageLine(req,status,ms,request){
 const url=new URL(req.url,'http://console');
 const asked=Object.fromEntries(['range','kind'].map(key=>[key,url.searchParams.get(key)]).filter(([,value])=>/^[a-z0-9]{1,12}$/.test(value??'')));
 return JSON.stringify({level:'info',code:'page_time',path:url.pathname,...asked,status,ms:Math.round(ms),gateway_ms:Math.round(request.parts.get('gw')?.ms??0),db_ms:Math.round(request.db)});
}

/**
 * How long one session's spending totals are reused for the same query. 额度, 用户管理 and 用量 each sum the month, and
 * every filter or page change asks again; within this time they show the same answer, at most this much behind.
 */
export const SUMMARY_REUSE_MS=30_000;
/** Most reused answers kept at once; the oldest goes first. */
const SUMMARY_KEEP=500;
/** A window ending later than this before the call counts as ending now. */
const NOW_SLACK_MS=5_000;

const partOf=path=>{
 const name=/^\/api\/muse\/credit\/(summary|wallets|recipients)\b/.exec(path)?.[1];
 return name??'ledger';
};

/**
 * Wrap the gateway reader with per-request timing and the spending-total reuse.
 * @param {{viewer:Function,credit:Function,access?:Function}} gateway The gateway reader (`createGatewayReader`).
 * @param {{now?:()=>number,clock?:()=>number,log?:((line:string)=>void)|null}} [options] Wall clock for the reuse, the monotonic clock the durations are read from (milliseconds), and where a page's `page_time` line goes (none without it).
 * @returns {{gateway:object,serve:(res:import('node:http').ServerResponse,run:()=>Promise<void>)=>Promise<void>}} The wrapped reader, used like the
 *  original, and `serve`, which runs one request so that its response head carries `Server-Timing`: per gateway read
 *  (`gw-viewer`, `gw-summary`, `gw-wallets`, `gw-recipients`, `gw-ledger` for the other money reads, `gw-access`), the time
 *  any of them was in flight (`gw`), the reused totals (`summary-reused`) and the whole request up to the head (`total`).
 *  A read's time counts while at least one call of it is in flight, so reads made together are not added twice. With `log`,
 *  a page (a GET answered with HTML) also gets one JSON line once it is sent: `path`, `status`, the milliseconds it took
 *  (`ms`), of those the ones this reader waited for the gateway (`gateway_ms`) and the ones spent in SQLite (`db_ms`).
 */
export function timeGateway(gateway,{now=Date.now,clock=()=>performance.now(),log=null}={}){
 const summaries=new Map();
 async function waited(names,call){
  const request=requests.getStore();
  if(!request)return await call();
  const parts=names.map(name=>{
   const part=request.parts.get(name)??{pending:0,from:0,ms:0};
   request.parts.set(name,part);
   if(part.pending++===0)part.from=clock();
   return part;
  });
  try{return await call();}
  finally{for(const part of parts)if(--part.pending===0)part.ms+=clock()-part.from;}
 }
 async function summary(session,path,options){
  const url=new URL(path,'http://ledger'),at=now(),to=Number(url.searchParams.get('to'));
  // A window that ends now is the same window a moment later; one that ended earlier keeps its own end in the key.
  if(Number.isFinite(to)&&to>=at-NOW_SLACK_MS)url.searchParams.set('to','now');
  const key=session+'\n'+url.pathname+'?'+url.searchParams,hit=summaries.get(key);
  if(hit&&at-hit.at<SUMMARY_REUSE_MS){
   requests.getStore().reused+=1;
   return structuredClone(hit.answer);
  }
  const answer=await waited(['gw','gw-summary'],()=>gateway.credit(session,path,options));
  if(answer?.status===200){
   summaries.delete(key);
   summaries.set(key,{at,answer:structuredClone(answer)});
   if(summaries.size>SUMMARY_KEEP)summaries.delete(summaries.keys().next().value);
  }
  return answer;
 }
 // Only the methods the reader has are wrapped: a console without a ledger is told by `credit` being absent.
 const credit=(session,path,options={})=>{
  // A money movement may change what any total shows; the next reads ask the ledger again.
  if((options.method??'GET')!=='GET'){summaries.clear();return waited(['gw','gw-'+partOf(path)],()=>gateway.credit(session,path,options));}
  if(partOf(path)==='summary'&&requests.getStore())return summary(session,path,options);
  return waited(['gw','gw-'+partOf(path)],()=>gateway.credit(session,path,options));
 };
 const wrapped={
  ...gateway,
  ...typeof gateway.viewer==='function'?{viewer:(...args)=>waited(['gw','gw-viewer'],()=>gateway.viewer(...args))}:{},
  ...typeof gateway.credit==='function'?{credit}:{},
  ...typeof gateway.access==='function'?{access:(...args)=>waited(['gw','gw-access'],()=>gateway.access(...args))}:{},
 };
 function serve(res,run){
  const request={parts:new Map(),reused:0,db:0,from:clock()};
  const writeHead=res.writeHead;
  let status=0,html=false;
  res.writeHead=function(...args){
   if(!this.headersSent){
    const entries=[...request.parts].map(([name,part])=>`${name};dur=${part.ms.toFixed(1)}`);
    if(request.reused)entries.push(`summary-reused;desc="${request.reused}"`);
    entries.push(`total;dur=${(clock()-request.from).toFixed(1)}`);
    this.setHeader('server-timing',entries.join(', '));
    status=args[0];
    html=String(args.at(-1)?.['content-type']??'').startsWith('text/html');
   }
   return writeHead.apply(this,args);
  };
  if(log)res.once('finish',()=>{if(html&&res.req.method==='GET')log(pageLine(res.req,status,clock()-request.from,request));});
  return requests.run(request,run);
 }
 return {gateway:wrapped,serve};
}
