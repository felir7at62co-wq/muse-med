/**
 * Live updates of the console pages: one push stream (Server-Sent Events) per open page names what changed, never the
 * data, and the page re-reads only the regions that show it, with the viewer's own sign-in (`assets/live.js`).
 *
 * A change is a topic and, for some topics, the item it was about (an account, a script); nothing else crosses the
 * stream. Changes are found once per server: the console's own writes land in the state database's change record, task
 * log and release table, the exporter's minute copy moves cheap watermarks of the export database, and the organization copy has its
 * time. `createWatcher` reads those few values every few seconds and runs a small per-account query only when one moved.
 * Each topic is sent at most once per `coalesceMs`, and a subscriber hears a change only when its page could show it.
 */
import {dayStart} from './export.mjs';

/**
 * Topics and who may hear them: `account` topics carry the account the change was about and reach whoever may see
 * that account (a change without one reaches the owner and full administrators only), `managers` topics reach the
 * owner and full administrators, `everyone` topics everyone signed in. `video` names no data: the gateway's video
 * records change where the console cannot see, so main() sends it as a clock and an open 工作台 re-reads at the pace its
 * region asks (`data-live-every`), with the viewer's own sign-in. `knowledge` names no page either: main() sends it when
 * a knowledge page arrived, left or changed, and an open 公司图 reads its graph again with the viewer's own sign-in.
 */
export const TOPICS=Object.freeze({requests:'account',generations:'account',quota:'account',org:'managers',scripts:'everyone',tasks:'everyone',jubian:'everyone',releases:'account',feedback:'account',assets:'account',video:'everyone',knowledge:'everyone'});
// Items named in one event at most; a burst touching more items says only the topic.
const MAX_IDS=20;
// Items one topic gathers between two sends; more in one window are dropped, the topic itself is still sent.
const MAX_PENDING=5000;
// A first change waits this long so the writes of one request go out as one event.
const GATHER_MS=100;

/**
 * Create the publish/subscribe bus of one console process.
 * @param {{now?:()=>number,setTimer?:typeof setTimeout,clearTimer?:typeof clearTimeout,coalesceMs?:number,perAccount?:number,total?:number,keepMs?:number}} [options] Clock and timer seams, the least time between two sends of one topic, the stream caps per account and in total, and how long changes are kept for `changedSince`.
 * @returns {{now():number,publish(topic:string,id?:string|null):void,subscribe(subscriber:{account:string,manager:boolean,sees:(account:string)=>boolean,topics:Set<string>,send:(event:object)=>void}):{close():void},changedSince(since:number,viewer:{manager:boolean,sees:(account:string)=>boolean},topics:Set<string>):string[],stats():{connections:number,pending:number},close():void}} Bus.
 */
export function createLiveBus({now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout,coalesceMs=1500,perAccount=6,total=600,keepMs=15*60_000}={}){
 const subscribers=new Set(),counts=new Map(),pending=new Map(),recent=new Map();
 let closed=false;
 // Whether a viewer may hear about one item of a topic; null is a change the console could not pin to an item.
 const hears=(viewer,topic,id)=>TOPICS[topic]==='everyone'||(TOPICS[topic]==='managers'?viewer.manager:id===null?viewer.manager:viewer.manager||viewer.sees(id));
 function deliver(topic,ids){
  const at=now(),kept=recent.get(topic)??[];
  for(const id of ids)kept.push({at,id});
  while(kept.length&&(kept.length>2000||at-kept[0].at>keepMs))kept.shift();
  recent.set(topic,kept);
  for(const subscriber of subscribers){
   if(!subscriber.topics.has(topic))continue;
   const heard=[...ids].filter(id=>hears(subscriber,topic,id));
   if(!heard.length)continue;
   const named=heard.includes(null)||heard.length>MAX_IDS?null:heard;
   try{subscriber.send(named?{topic,ids:named,at}:{topic,at});}catch{/* a broken stream is closed by its own handler */}
  }
 }
 return {
  now,
  publish(topic,id=null){
   if(!Object.hasOwn(TOPICS,topic))throw TypeError('unknown live topic: '+topic);
   if(closed)return;
   let entry=pending.get(topic);
   if(!entry){entry={ids:new Set(),timer:null,last:Number.NEGATIVE_INFINITY};pending.set(topic,entry);}
   if(entry.ids.size<MAX_PENDING)entry.ids.add(id===null||id===undefined?null:String(id).slice(0,200));
   if(entry.timer)return;
   entry.timer=setTimer(()=>{entry.timer=null;entry.last=now();const ids=entry.ids;entry.ids=new Set();deliver(topic,ids);},Math.max(GATHER_MS,entry.last+coalesceMs-now()));
  },
  subscribe(subscriber){
   const held=counts.get(subscriber.account)??0;
   if(closed||held>=perAccount||subscribers.size>=total)throw Object.assign(Error(closed?'closed':held>=perAccount?'account_streams_full':'streams_full'),{code:'busy',status:429});
   const entry={...subscriber};
   subscribers.add(entry);counts.set(subscriber.account,held+1);
   let open=true;
   return {close(){
    if(!open)return;open=false;
    subscribers.delete(entry);
    const left=(counts.get(subscriber.account)??1)-1;
    if(left>0)counts.set(subscriber.account,left);else counts.delete(subscriber.account);
   }};
  },
  changedSince(since,viewer,topics){
   return [...topics].filter(topic=>Object.hasOwn(TOPICS,topic)&&(recent.get(topic)??[]).some(item=>item.at>since&&hears(viewer,topic,item.id)));
  },
  stats:()=>({connections:subscribers.size,pending:[...pending.values()].filter(entry=>entry.timer).length}),
  close(){
   closed=true;
   for(const entry of pending.values())if(entry.timer)clearTimer(entry.timer);
   pending.clear();subscribers.clear();counts.clear();
  },
 };
}

/**
 * Answer one push stream: subscribe the viewer, send what changed since `since` first, then each change, a heartbeat
 * comment and, after `lifetimeMs`, close so the browser reconnects with a fresh sign-in check.
 * @param {import('node:http').IncomingMessage} req Request.
 * @param {import('node:http').ServerResponse} res Response.
 * @param {{bus:ReturnType<typeof createLiveBus>,viewer:{account:string,manager:boolean,sees:(account:string)=>boolean},topics:Set<string>,since?:number|null,headers?:object,heartbeatMs?:number,lifetimeMs?:number,now?:()=>number,timers?:{setInterval:typeof setInterval,clearInterval:typeof clearInterval,setTimeout:typeof setTimeout,clearTimeout:typeof clearTimeout}}} options Bus, viewer, topics and seams.
 * @returns {boolean} False when the caps refused the stream (answered 429).
 */
export function openStream(req,res,{bus,viewer,topics,since=null,headers={},heartbeatMs=25_000,lifetimeMs=10*60_000,now=Date.now,timers=globalThis}){
 let done=false,beat=null,end=null,subscription=null;
 const finish=()=>{
  if(done)return;done=true;
  subscription?.close();timers.clearInterval(beat);timers.clearTimeout(end);
  if(!res.writableEnded)res.end();
 };
 // A reader that stopped taking data loses its stream instead of piling up memory.
 const write=text=>{if(done)return;if(res.writableLength>65_536){finish();res.destroy();return;}res.write(text);};
 const event=item=>write(`id: ${item.at}\nevent: change\ndata: ${JSON.stringify(item)}\n\n`);
 try{subscription=bus.subscribe({...viewer,topics,send:event});}
 catch(error){
  if(error?.code!=='busy')throw error;
  res.writeHead(429,{...headers,'content-type':'text/plain; charset=utf-8','retry-after':'60'});res.end('busy');return false;
 }
 res.writeHead(200,{...headers,'content-type':'text/event-stream; charset=utf-8','cache-control':'no-cache, no-transform','x-accel-buffering':'no',connection:'keep-alive'});
 req.socket?.setNoDelay?.(true);
 const at=now();
 res.write(`retry: 5000\nid: ${at}\nevent: hello\ndata: {"at":${at}}\n\n`);
 if(since!==null)for(const topic of bus.changedSince(since,viewer,topics))event({topic,at});
 beat=timers.setInterval(()=>write(': \n\n'),heartbeatMs);
 end=timers.setTimeout(finish,lifetimeMs);
 res.on('close',finish);
 return true;
}

/**
 * Watch the stores for changes once per server and publish them. `check` is meant for a timer of a few seconds: when
 * nothing moved it reads one meta row set, two maxima and the organization copy's time; the per-account queries run only
 * after the exporter wrote, and the first check only learns where things stand.
 * @param {{records:()=>import('node:sqlite').DatabaseSync,state:import('node:sqlite').DatabaseSync,org:{current():object|null},bus:ReturnType<typeof createLiveBus>,now?:()=>number,requestsWindowMs?:number,jobsWindowMs?:number}} options Stores, bus, clock, and how far back changed request days and changed jobs are looked for.
 * @returns {{check():void}} Watcher.
 */
export function createWatcher({records,state,org,bus,now=Date.now,requestsWindowMs=31*60_000,jobsWindowMs=2*86_400_000}){
 let started=false,changeId=0,taskSeq=0,releaseSeq=0,assetRev=0,orgAt=null,orgSign=null,requestsMark,jobsMark,jubianMark,days=new Map(),jobs=new Map();
 // A table a store does not have yet (an older state database, an export before its first copy) reads as null.
 const value=(db,sql,...params)=>{try{return db.prepare(sql).get(...params)?.value??null;}catch{return null;}};
 const orgSignature=copy=>JSON.stringify([copy?.members??[],copy?.organization?.departments??[]]);
 // Kinds of the change record and the topics they move.
 const CHANGE_TOPICS={quota:['quota',true],'quota-group':['quota',false],'quota-department':['quota',false],lead:['org',false],people:['org',false],script:['scripts',true]};
 function stateChanges(){
  const top=Number(value(state,'SELECT coalesce(max(id),0) value FROM changes')??0);
  if(started&&top>changeId)for(const row of state.prepare('SELECT kind,subject FROM changes WHERE id>? ORDER BY id LIMIT 500').all(changeId)){
   const [topic,named]=CHANGE_TOPICS[row.kind]??[];
   if(topic)bus.publish(topic,named?row.subject:null);
  }
  changeId=Math.max(changeId,top);
  const seq=Number(value(state,'SELECT coalesce(max(seq),0) value FROM task_log')??0);
  if(started&&seq>taskSeq)bus.publish('tasks');
  taskSeq=Math.max(taskSeq,seq);
  // Appended release rows, named by the accounts that sent them; the bus gathers one batch into one event.
  const release=Number(value(state,'SELECT coalesce(max(seq),0) value FROM releases')??0);
  if(started&&release>releaseSeq)for(const row of state.prepare('SELECT DISTINCT account FROM releases WHERE seq>? LIMIT 500').all(releaseSeq))bus.publish('releases',row.account);
  releaseSeq=Math.max(releaseSeq,release);
  // Asset cards the Hosts sent, named by their accounts.
  const asset=Number(value(state,'SELECT coalesce(max(rev),0) value FROM asset_cards')??0);
  if(started&&asset>assetRev)for(const row of state.prepare('SELECT DISTINCT account FROM asset_cards WHERE rev>? LIMIT 500').all(assetRev))bus.publish('assets',row.account);
  assetRev=Math.max(assetRev,asset);
 }
 function organization(){
  const copy=org.current(),at=copy?.at??null;
  if(at===orgAt)return;
  orgAt=at;
  const sign=orgSignature(copy);
  if(started&&sign!==orgSign)bus.publish('org');
  orgSign=sign;
 }
 function exported(){
  let db;
  // The export database does not exist before the exporter's first run.
  try{db=records();}catch{return;}
  const marks=new Map();
  try{for(const row of db.prepare("SELECT key,value FROM meta WHERE key IN ('requests.exported_at','generations.synced_until','jubian.copied_at')").all())marks.set(row.key,row.value);}catch{/* no meta table yet: nothing exported */return;}
  // 剧变: the exporter copies the gateway's sync only when it changed, so a new copy time is a change; each page re-reads in its own scope.
  if(marks.get('jubian.copied_at')!==jubianMark){if(started)bus.publish('jubian');jubianMark=marks.get('jubian.copied_at');}
  // Requests: today's per-account sums in the daily table (a few rows per person) say who has new, finished or failed requests.
  if(marks.get('requests.exported_at')!==requestsMark){
   requestsMark=marks.get('requests.exported_at');
   const next=new Map();
   try{for(const row of db.prepare('SELECT day_start,account_id,sum(requests) n,sum(active) a,sum(failed) f,sum(input_tokens) i,sum(output_tokens) o FROM daily WHERE day_start>=? GROUP BY day_start,account_id').all(dayStart(now()-requestsWindowMs)))
    next.set(row.day_start+'\n'+row.account_id,[row.account_id,`${row.n}/${row.a}/${row.f}/${row.i}/${row.o}`]);}
   catch{/* the exporter has not made the daily table yet: nothing to compare */}
   if(started)for(const [key,[account,sums]] of next)if(days.get(key)?.[1]!==sums)bus.publish('requests',account);
   days=next;
  }
  // Jobs: the newest change time per account among jobs started in the last two days; an older job that changed is
  // still said, without its account.
  if(marks.get('generations.synced_until')!==jobsMark){
   jobsMark=marks.get('generations.synced_until');
   const next=new Map();
   try{for(const row of db.prepare('SELECT account_id,max(updated_at) u FROM generations WHERE started_at>=? GROUP BY account_id').all(now()-jobsWindowMs))next.set(row.account_id,Number(row.u));}
   catch{/* no generation table copied yet: nothing to compare */}
   if(started){
    let named=false;
    for(const [account,at] of next)if(jobs.get(account)!==at){bus.publish('generations',account);named=true;}
    if(!named)bus.publish('generations');
   }
   jobs=next;
  }
 }
 return {check(){
  for(const step of [stateChanges,organization,exported])try{step();}catch(error){console.error(JSON.stringify({level:'warn',code:'live_watch_failed',reason:String(error?.message??'').slice(0,60)}));}
  started=true;
 }};
}

/**
 * Cut named regions out of a rendered page body: each element carrying `data-live-part="<name>"`, whole, in the order
 * asked. The page and its fragments come from the same rendering, so they cannot drift apart.
 * @param {string} html Page body.
 * @param {string[]} names Region names.
 * @returns {string} The regions' markup, joined; empty when none is there.
 */
export function regionsOf(html,names){
 const out=[];
 for(const name of names){
  const mark=html.indexOf(`data-live-part="${name}"`);
  if(mark<0)continue;
  const start=html.lastIndexOf('<',mark),tag=/^<([a-z][a-z0-9]*)/.exec(html.slice(start,start+12))?.[1];
  if(!tag)continue;
  const pattern=new RegExp(`<(/?)${tag}(?=[\\s>])`,'g');pattern.lastIndex=start;
  let depth=0,match,end=-1;
  while((match=pattern.exec(html))){
   depth+=match[1]?-1:1;
   if(depth===0){end=html.indexOf('>',match.index)+1;break;}
  }
  if(end>0)out.push(html.slice(start,end));
 }
 return out.join('\n');
}

/**
 * A small cache of computed fragments, so many open pages of one scope share one computation for a few seconds.
 * @param {{ttlMs?:number,max?:number,now?:()=>number}} [options] Lifetime, size and clock.
 * @returns {{get(key:string,compute:()=>string):string,clear():void}} Cache; `clear` drops every fragment after a write the next read must show.
 */
export function createFragmentCache({ttlMs=4000,max=200,now=Date.now}={}){
 const items=new Map();
 return {clear(){items.clear();},get(key,compute){
  const hit=items.get(key),at=now();
  if(hit&&at-hit.at<ttlMs)return hit.value;
  const value=compute();
  items.delete(key);items.set(key,{at,value});
  if(items.size>max)for(const [entry,item] of items)if(items.size>max||at-item.at>=ttlMs)items.delete(entry);else break;
  return value;
 }};
}
