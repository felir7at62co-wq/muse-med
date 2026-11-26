/**
 * Delivery of monitor notices. Each notice goes to every sink (the owner's Muse notification and the
 * owner's Feishu direct message); it counts as delivered when at least one sink took it, and is
 * retried on later ticks while none did. Sinks are functions the caller supplies; this module holds
 * no credential and does not decide who the recipient is.
 */
import {renderNotice} from './notice.mjs';

const MAX_TRIES=20;
const MAX_ERRORS=200;
const WITH_IMPACT=new Set(['open','changed','worse']);

/**
 * @param {{monitor?:{check:(now:number)=>Array<Record<string,any>>},monitors?:Array<{check:(now:number)=>Array<Record<string,any>>}>,impactOf?:(line:Record<string,any>)=>Record<string,any>|null,sinks:Array<(text:string,notice:Record<string,any>)=>Promise<void>|void>,clock?:()=>number,topupUrls?:Record<string,string>,fallbacks?:Record<string,string[]>}} options `impactOf` reads counts from the ledger for a line; `topupUrls` is keyed by supplier and `fallbacks` by line key.
 * @returns {{tick:()=>Promise<void>,pending:()=>number,failed:()=>Array<Record<string,any>>,errors:()=>unknown[]}} `tick` checks the monitor and delivers what is due; `failed` lists notices dropped after 20 failed rounds; `errors` keeps the last 200.
 */
export function createNotifier({monitor=null,monitors=[],impactOf=()=>null,sinks,clock=Date.now,topupUrls={},fallbacks={}}){
 let pending=[];
 const watchers=[...(monitor?[monitor]:[]),...monitors];
 const failed=[],errors=[];
 const note=error=>{errors.push(error);if(errors.length>MAX_ERRORS)errors.splice(0,errors.length-MAX_ERRORS);};

 function build(notice){
  let impact=null;
  if(WITH_IMPACT.has(notice.type)){
   try{impact=impactOf(notice.line);}catch(error){note(error);}
  }
  const known=notice.lastSuccessAt==null&&impact?.lastOkAt!=null?{...notice,lastSuccessAt:impact.lastOkAt}:notice;
  const text=renderNotice(known,{impact,topupUrl:topupUrls[notice.line?.supplier],fallbacks:fallbacks[notice.line?.key]});
  return {notice,text,tries:0};
 }

 let busy=false;

 return {
  async tick(){
   if(busy)return;
   busy=true;
   try{
    for(const watcher of watchers)for(const notice of watcher.check(clock()))pending.push(build(notice));
    const keep=[];
    for(const item of pending){
     const results=await Promise.allSettled(sinks.map(async sink=>sink(item.text,item.notice)));
     item.tries++;
     if(results.some(r=>r.status==='fulfilled'))continue;
     for(const r of results)note(r.reason);
     if(item.tries<MAX_TRIES)keep.push(item);
     else failed.push(item.notice);
    }
    pending=keep;
   }finally{busy=false;}
  },
  pending:()=>pending.length,
  failed:()=>[...failed],
  errors:()=>[...errors],
 };
}
