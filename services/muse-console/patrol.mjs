/**
 * Server status from the read-only patrol door: a socket client, a collector that stores log counts every ten minutes,
 * and the rules that turn the door's overview and the stored counts into problems, tiles and tables.
 * The page never reads logs; it reads what the collector stored.
 */
import net from 'node:net';

const HOUR=3600000,DAY=24*HOUR,ZONE_MS=8*HOUR;
const MAX_REPLY=1<<20;
// Route names a reader could mistake for something else: the jubian line is the gateway's own 剧变 service key, not a connector token.
const ROUTE_NAMES={jubian:'剧变（网关服务密钥）'};
/** Marker pattern: the collector read this unit's hour (a zero count is then a real zero). */
const READ_MARK='*';
export const DEFAULT_UNITS=['muse-minimal-accounts','muse-cloud','muse-data-web','muse-transcription-desk','kernel'];

/**
 * Typed door failure; `code` is one of `door_forbidden` (the socket refuses the console's user), `door_missing` (no socket
 * or nobody listening), `door_unavailable`, `door_timeout`, `door_refused:<CODE>`; the page also uses `door_not_configured`.
 */
export class DoorError extends Error{
 constructor(code){super(code);this.name='DoorError';this.code=code;}
}
const connectFailure=error=>['EACCES','EPERM'].includes(error?.code)?'door_forbidden':['ENOENT','ECONNREFUSED'].includes(error?.code)?'door_missing':'door_unavailable';

/** What the page says when the door does not answer, by its failure code. */
const DOOR_WORDS={
 door_not_configured:'巡查窗没配：管理台没设 MUSE_CONSOLE_PATROL_SOCKET',
 door_forbidden:'巡查窗不让管理台连：它的 socket 不对管理台的组开放',
 door_missing:'巡查窗没在跑：找不到它的 socket',
 door_timeout:'巡查窗没回话',
};
const doorWords=code=>DOOR_WORDS[code]??(String(code).startsWith('door_refused:')?'巡查窗拒绝了请求：'+String(code).slice(13):'巡查窗读不到');

/**
 * Client for the patrol door's Unix socket; one request per connection.
 * @param {{socketPath:string,timeoutMs?:number,connect?:typeof net.createConnection}} options Socket path, timeout and connection seam.
 * @returns {{overview:()=>Promise<object>,logCounts:(unit:string,hours:number)=>Promise<object>}} Only the two read operations the page needs.
 * @throws {DoorError} From either call (as a rejection); socket text never reaches the message.
 */
export function createDoorClient({socketPath,timeoutMs=25000,connect=net.createConnection}){
 const ask=request=>new Promise((resolve,reject)=>{
  let done=false,size=0,socket=null;const chunks=[];
  const finish=(error,value)=>{
   if(done)return;done=true;clearTimeout(timer);
   try{socket?.destroy();}catch{}
   error?reject(error):resolve(value);
  };
  const timer=setTimeout(()=>finish(new DoorError('door_timeout')),timeoutMs);
  try{socket=connect({path:socketPath});}catch(error){finish(new DoorError(connectFailure(error)));return;}
  socket.on('error',error=>finish(new DoorError(connectFailure(error))));
  socket.on('close',()=>finish(new DoorError('door_unavailable')));
  socket.on('data',chunk=>{
   size+=chunk.length;
   if(size>MAX_REPLY){finish(new DoorError('door_unavailable'));return;}
   chunks.push(chunk);
   if(chunk.includes(10)){
    let reply;
    try{reply=JSON.parse(Buffer.concat(chunks).toString('utf8').split('\n')[0]);}catch{finish(new DoorError('door_unavailable'));return;}
    if(reply?.ok===true)finish(null,reply.result);
    else if(reply?.ok===false)finish(new DoorError('door_refused:'+(/^[A-Z_]{1,40}$/.test(reply.code)?reply.code:'UNKNOWN')));
    else finish(new DoorError('door_unavailable'));
   }
  });
  try{socket.write(JSON.stringify(request)+'\n');}catch{finish(new DoorError('door_unavailable'));}
 });
 return {
  overview:()=>ask({operation:'overview'}),
  logCounts:(unit,hours)=>ask({operation:'log_counts',args:{unit,hours}}),
 };
}

/**
 * Read the overview without throwing.
 * @param {{overview:()=>Promise<object>}} door Door client.
 * @returns {Promise<object>} The overview, or `{error:<code>}` when the door could not answer.
 */
export async function safeOverview(door){
 try{return await door.overview();}catch(error){return {error:error?.code??'door_unavailable'};}
}

/**
 * Create the module's tables in the console's writable state database.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {void}
 */
export function patrolSchema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS patrol_counts(unit TEXT NOT NULL,pattern TEXT NOT NULL,hour_start INTEGER NOT NULL,count INTEGER NOT NULL,read_at INTEGER NOT NULL,PRIMARY KEY(unit,pattern,hour_start));
CREATE TABLE IF NOT EXISTS patrol_breakdowns(unit TEXT PRIMARY KEY,read_at INTEGER NOT NULL,hours INTEGER NOT NULL,json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS patrol_restarts(unit TEXT NOT NULL,hour_start INTEGER NOT NULL,restarts INTEGER NOT NULL,PRIMARY KEY(unit,hour_start));
CREATE TABLE IF NOT EXISTS patrol_counter(unit TEXT PRIMARY KEY,value INTEGER NOT NULL,read_at INTEGER NOT NULL);`);
}

/**
 * Turn the door's hour label ("11-26 14时", Shanghai time, no year) into epoch milliseconds of that hour's start.
 * @param {string} label Hour label from `log_counts` `byHour`.
 * @param {number} now Current epoch milliseconds, used to pick the year.
 * @returns {number|null} Hour start, or null for an unknown label.
 */
export function hourStart(label,now){
 const found=/^(\d\d)-(\d\d) (\d\d)时$/.exec(String(label));
 if(!found)return null;
 const [month,dayOfMonth,hour]=found.slice(1).map(Number);
 const year=new Date(now+ZONE_MS).getUTCFullYear();
 let start=Date.UTC(year,month-1,dayOfMonth,hour)-ZONE_MS;
 if(start>now+DAY)start=Date.UTC(year-1,month-1,dayOfMonth,hour)-ZONE_MS;
 return start;
}
const floorHour=ms=>Math.floor(ms/HOUR)*HOUR;

/**
 * Collector that asks the door for per-hour log counts, one unit at a time, and stores them.
 * @param {{door:{logCounts:Function,overview?:Function},db:import('node:sqlite').DatabaseSync,units?:string[],now?:()=>number,intervalMs?:number}} options Door, state database and schedule.
 * @returns {{runOnce:()=>Promise<{read:string[],failed:Array<{unit:string,code:string}>}>,start:()=>void,stop:()=>void}} Collector controls; `runOnce` never rejects.
 */
export function createCollector({door,db,units=DEFAULT_UNITS,now=Date.now,intervalMs=600000}){
 let timer=null,running=null;
 const upsert=db.prepare('INSERT INTO patrol_counts(unit,pattern,hour_start,count,read_at) VALUES(?,?,?,?,?) ON CONFLICT(unit,pattern,hour_start) DO UPDATE SET count=MAX(count,excluded.count),read_at=excluded.read_at');
 const snapshot=db.prepare('INSERT INTO patrol_breakdowns(unit,read_at,hours,json) VALUES(?,?,?,?) ON CONFLICT(unit) DO UPDATE SET read_at=excluded.read_at,hours=excluded.hours,json=excluded.json');
 const store=(unit,result,at)=>{
  db.exec('BEGIN');
  try{
   const current=floorHour(at);
   upsert.run(unit,READ_MARK,current,1,at);upsert.run(unit,READ_MARK,current-HOUR,1,at);
   for(const pattern of Array.isArray(result?.patterns)?result.patterns:[]){
    if(typeof pattern?.name!=='string'||!pattern.byHour||typeof pattern.byHour!=='object')continue;
    for(const [label,count] of Object.entries(pattern.byHour)){
     const start=hourStart(label,at);
     if(start!==null&&Number.isInteger(count)&&count>=0)upsert.run(unit,pattern.name,start,count,at);
    }
   }
   const rows=Array.isArray(result?.breakdown?.rows)?result.breakdown.rows:[];
   snapshot.run(unit,at,2,JSON.stringify({by:result?.breakdown?.by??[],rows}));
   db.prepare('DELETE FROM patrol_counts WHERE hour_start<?').run(at-7*DAY);
   db.prepare('DELETE FROM patrol_restarts WHERE hour_start<?').run(at-7*DAY);
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
 };
 const trackRestarts=async at=>{
  if(typeof door.overview!=='function')return;
  const overview=await safeOverview(door);
  for(const service of Array.isArray(overview.services)?overview.services:[]){
   if(typeof service?.unit!=='string'||!Number.isInteger(service.restarts))continue;
   const last=db.prepare('SELECT value FROM patrol_counter WHERE unit=?').get(service.unit);
   if(last&&service.restarts>last.value)db.prepare('INSERT INTO patrol_restarts(unit,hour_start,restarts) VALUES(?,?,?) ON CONFLICT(unit,hour_start) DO UPDATE SET restarts=restarts+excluded.restarts').run(service.unit,floorHour(at),service.restarts-last.value);
   db.prepare('INSERT INTO patrol_counter(unit,value,read_at) VALUES(?,?,?) ON CONFLICT(unit) DO UPDATE SET value=excluded.value,read_at=excluded.read_at').run(service.unit,service.restarts,at);
  }
 };
 const cycle=async()=>{
  const read=[],failed=[];
  for(const unit of units){
   try{store(unit,await door.logCounts(unit,2),now());read.push(unit);}
   catch(error){failed.push({unit,code:error?.code??'door_unavailable'});}
  }
  try{await trackRestarts(now());}catch{}
  return {read,failed};
 };
 const runOnce=()=>running??=cycle().finally(()=>{running=null;});
 return {
  runOnce,
  start(){if(timer)return;timer=setInterval(()=>{runOnce();},intervalMs);timer.unref?.();runOnce();},
  stop(){if(timer)clearInterval(timer);timer=null;},
 };
}

/**
 * Stored hourly counts for the evaluator.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {number} sinceMs Earliest hour start.
 * @returns {Array<{unit:string,pattern:string,hourStart:number,count:number}>} Counts, including `*` read markers.
 */
export function readCounts(db,sinceMs){
 return db.prepare('SELECT unit,pattern,hour_start AS hourStart,count FROM patrol_counts WHERE hour_start>=?').all(sinceMs).map(row=>({...row}));
}

/**
 * Latest stored breakdown snapshot per unit.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @returns {Record<string,{readAt:number,hours:number,by:string[],rows:Array<{key:object,count:number}>}>} Snapshots by unit.
 */
export function readBreakdowns(db){
 const out={};
 for(const row of db.prepare('SELECT unit,read_at,hours,json FROM patrol_breakdowns').all()){
  try{const value=JSON.parse(row.json);out[row.unit]={readAt:row.read_at,hours:row.hours,by:value.by??[],rows:value.rows??[]};}catch{}
 }
 return out;
}

/**
 * Restart deltas observed by the collector.
 * @param {import('node:sqlite').DatabaseSync} db State database.
 * @param {number} sinceMs Earliest hour start.
 * @returns {Array<{unit:string,hourStart:number,restarts:number}>} Restarts per unit and hour.
 */
export function readRestarts(db,sinceMs){
 return db.prepare('SELECT unit,hour_start AS hourStart,restarts FROM patrol_restarts WHERE hour_start>=?').all(sinceMs).map(row=>({...row}));
}

export const DEFAULT_THRESHOLDS={
 gatewayUnit:'muse-minimal-accounts',transcriptionUnit:'muse-transcription-desk',
 gatewayMemoryLimitMB:12288,gatewayMemoryWarn:2/3,gatewayMemoryBad:0.85,
 upstream429PerHour:30,routeMinRequests:50,routeErrorWarn:0.02,routeErrorBad:0.10,
 diskWarn:80,diskBad:90,inodeWarn:70,inodeBad:85,
 silentHours:6,dayStartHour:9,dayEndHour:22,
 loginWarnDays:7,loginBadDays:3,certWarnDays:14,certBadDays:3,
 stopListBadMs:10*60000,viewersWarnMs:20*60000,viewersBadMs:60*60000,
 staleMs:30*60000,restartWindowMs:DAY,
 ignoredFailedUnits:['pilot','smoke','bootstrap','-2026103'],
};

const WORD={ok:'正常',warn:'留意',bad:'不对',off:'读不到'};
const RANK={bad:0,warn:1,off:2,ok:3};
const isList=value=>Array.isArray(value);
const isRecord=value=>value&&typeof value==='object'&&!isList(value)&&!value.error;
const str=value=>typeof value==='string'?value:value===null||value===undefined?'':String(value);

function parseSince(label,now){
 const found=/^(\d\d)-(\d\d) (\d\d):(\d\d)$/.exec(str(label));
 if(!found)return null;
 const [month,dayOfMonth,hour,minute]=found.slice(1).map(Number),year=new Date(now+ZONE_MS).getUTCFullYear();
 let at=Date.UTC(year,month-1,dayOfMonth,hour,minute)-ZONE_MS;
 if(at>now+DAY)at=Date.UTC(year-1,month-1,dayOfMonth,hour,minute)-ZONE_MS;
 return at;
}
function parseAt(value,now){
 if(typeof value==='number'&&Number.isFinite(value))return value<1e12?value*1000:value;
 const text=str(value).trim();
 if(!text)return null;
 const short=parseSince(text,now);
 if(short!==null)return short;
 const parsed=Date.parse(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d)?$/.test(text)?text.replace(' ','T')+'+08:00':text);
 return Number.isNaN(parsed)?null:parsed;
}
const level=(value,warn,bad)=>value>bad?'bad':value>warn?'warn':'ok';
const levelLow=(value,warn,bad)=>value<bad?'bad':value<warn?'warn':'ok';
const mb=value=>value===null||value===undefined?'—':value>=1024?(value/1024).toFixed(1)+' GB':Math.round(value)+' MB';
const ago=ms=>Number.isFinite(ms)?ageText(ms)+'前':'没有文件';
const ageText=ms=>ms<60000?'不到 1 分钟':ms<HOUR?Math.round(ms/60000)+' 分钟':(ms/HOUR).toFixed(1)+' 小时';

/** Severity of a health event name; unknown names are informational and shown as text. */
function eventLevel(event){
 const name=event.toLowerCase();
 if(name.includes('gave-up')||name.includes('restart-failed'))return 'bad';
 if(name.includes('stuck')||name.includes('unit-inactive')||name.includes('address-missing'))return 'warn';
 return 'info';
}
function healthRecords(alerts,now){
 const out=[];
 for(const source of alerts){
  if(!source||typeof source!=='object')continue;
  const name=str(source.name);
  for(const record of isList(source.records)?source.records:[]){
   if(!record||typeof record!=='object')continue;
   const event=str(record.event??record.kind??record.type??record.status);
   const text=str(record.message??record.text??record.detail??record.note)||(event?'':Object.entries(record).slice(0,4).map(([key,value])=>key+'='+str(value).slice(0,40)).join(' '));
   const at=parseAt(record.at??record.time??record.ts??record.timestamp,now);
   out.push({source:name,at,event,text:text.slice(0,200),level:event?eventLevel(event):'info'});
  }
 }
 return out;
}

/**
 * Apply the status rules.
 * @param {{overview:object|null,counts:Array<{unit:string,pattern:string,hourStart:number,count:number}>|null,breakdowns:Record<string,{readAt:number,rows:Array<{key:object,count:number}>}>|null,routes?:Array<{provider:string,requests:number,failed:number}>|null,files?:{stopList:{ageMs:number}|null,viewers:{ageMs:number}|null}|null,restarts?:Array<{unit:string,hourStart:number,restarts:number}>,dataStation?:{ok:boolean}|null,systemd?:Array<{unit:string,state:string,sinceAt:number|null,endedAt?:number|null,restarts:number|null,oneshot?:boolean,result?:string|null}>|null,thresholds?:Partial<typeof DEFAULT_THRESHOLDS>,now:number}} input `overview` is the door's overview or `{error}`/null when the door failed; `systemd` is the configured units' own state (`serviceStates`), which fills the services when the overview has none; `counts`/`breakdowns` come from `readCounts`/`readBreakdowns`; `dataStation` is whether the console reached the data station (null when it has none, and then no tile).
 * @returns {{at:number,doorOk:boolean,problems:Array<{id:string,text:string,anchor:string}>,tiles:Array<{id:string,label:string,state:string,value:string,sub:string,anchor:string}>,services:object[],failed:Array<{unit:string,old:boolean}>,upstream:object[],health:object[],transcription:{hours:Array<{hourStart:number,claimed:number,published:number}>,covered:boolean}}} Never throws on missing or malformed input.
 */
export function evaluate({overview,counts,breakdowns,routes,files,restarts=[],dataStation=null,systemd=null,thresholds,now}){
 const t={...DEFAULT_THRESHOLDS,...thresholds};
 const problems=[],tiles=[];
 const tile=(id,label,state,value,sub,anchor,problem)=>{
  tiles.push({id,label,state,value,sub:sub??'',anchor});
  if(problem&&(state==='warn'||state==='bad'))problems.push({id:'p-'+id,text:problem,anchor,state});
 };
 const door=isRecord(overview);
 const part=name=>door?overview[name]:undefined;
 const unreadable=(id,label,anchor)=>tile(id,label,'off','读不到','',anchor);
 let doorProblem=!door;

 // services
 const services=[];
 // Without the door's list, each configured unit's own systemd state still shows whether it runs and when it last started.
 const label=at=>Number.isFinite(at)?new Date(at+ZONE_MS).toISOString().slice(5,16).replace('T',' '):null;
 const fromSystemd=!isList(part('services'))&&isList(systemd)&&systemd.length?systemd.filter(item=>item&&typeof item.unit==='string').map(item=>({unit:item.unit,
  state:item.state==='running'?'active/running':str(item.state),since:label(item.sinceAt),ended:label(item.endedAt),
  restarts:item.restarts,oneshot:item.oneshot===true,result:item.result??null})):null;
 const list=fromSystemd??part('services');
 const gateway=t.gatewayUnit;
 if(isList(list)){
  for(const item of list){
   if(!item||typeof item.unit!=='string')continue;
   const running=item.state==='active/running';
   // A one-shot job that ran to its end is not a stopped service.
   const finished=!running&&item.oneshot===true&&item.result==='success'&&!str(item.state).includes('failed');
   const since=parseSince(item.since,now);
   const recent=since!==null&&now-since<t.restartWindowMs;
   // systemd counts only the restarts it makes itself after the process exits; a deploy or a manual restart leaves the counter alone.
   const restartedDelta=restarts.some(r=>r.unit===item.unit&&r.hourStart>=now-t.restartWindowMs-HOUR&&r.restarts>0);
   const restarted=running&&(restartedDelta||(recent&&Number.isInteger(item.restarts)&&item.restarts>0));
   const rowLevel=finished?'ok':!running?'bad':restarted||item.startsAtBoot===false?'warn':'ok';
   const note=finished?`一次性任务${item.ended?'，'+item.ended+' ':'，'}正常跑完`:!running?'没在跑（'+str(item.state)+'）':restarted?'24 小时内退出过、被自动拉起':item.startsAtBoot===false?'开机不会自己起来':recent?'24 小时内启动过（发版或手动）':'';
   services.push({unit:item.unit,state:str(item.state),running,finished,restarted,restarts:Number.isInteger(item.restarts)?item.restarts:null,memoryMB:item.memoryMB?.process??item.memoryMB?.cgroup??null,since:item.since??null,level:rowLevel,note});
  }
 }
 if(isList(list)){
  const bad=services.filter(s=>s.level==='bad'),warned=services.filter(s=>s.level==='warn'),finished=services.filter(s=>s.finished);
  const state=bad.length?'bad':warned.length?'warn':'ok';
  const daemons=services.length-finished.length;
  tile('services','服务',state,`${daemons-bad.length}/${daemons} 在跑`,bad.length?bad.map(s=>s.unit).join('、'):warned.length?'要看 '+warned.length:finished.length?`另有 ${finished.length} 个一次性任务跑完了`:'',  '#services');
  for(const s of bad)problems.push({id:'svc-'+s.unit,text:`服务 ${s.unit} 没在跑`,anchor:'#services',state:'bad'});
  for(const s of warned)problems.push({id:'svc-'+s.unit,text:`服务 ${s.unit} ${s.note}`,anchor:'#services',state:'warn'});
 }else{unreadable('services','服务','#services');doorProblem=true;}

 // failed units
 const failed=isList(part('failedUnits'))?overview.failedUnits.filter(unit=>typeof unit==='string').map(unit=>({unit,old:t.ignoredFailedUnits.some(part=>unit.includes(part))})):[];
 for(const item of failed)if(!item.old)problems.push({id:'failed-'+item.unit,text:`${item.unit} 起不来`,anchor:'#services',state:'bad'});

 // host
 const host=part('host');
 const hostOk=isRecord(host);
 if(hostOk){
  const used=host.disk?.usedPercent,inode=host.disk?.inodesUsedPercent;
  const diskState=used===null||used===undefined?'off':level(used,t.diskWarn,t.diskBad);
  const inodeState=inode===null||inode===undefined?'ok':level(inode,t.inodeWarn,t.inodeBad);
  const worst=[diskState,inodeState].sort((a,b)=>RANK[a]-RANK[b])[0];
  tile('disk','磁盘',worst,used===null||used===undefined?'—':used+'%',`文件数 ${inode??'—'}%`,'#top',
   diskState==='warn'||diskState==='bad'?`磁盘用了 ${used}%`:`文件数用了 ${inode}%`);
  const kills=isList(host.oomKills24h)?host.oomKills24h.length:0;
  tile('oom','内存不够',kills?'bad':'ok',kills?kills+' 次':'没有','','#top',`24 小时内有 ${kills} 次内存不够被杀`);
 }else{unreadable('disk','磁盘','#top');unreadable('oom','内存不够','#top');doorProblem=true;}

 // gateway memory
 const gatewayRow=services.find(s=>s.unit===gateway);
 if(gatewayRow&&gatewayRow.memoryMB!==null){
  const limit=t.gatewayMemoryLimitMB,state=level(gatewayRow.memoryMB/limit,t.gatewayMemoryWarn,t.gatewayMemoryBad);
  tile('gateway-memory','网关内存',state,mb(gatewayRow.memoryMB),'上限 '+mb(limit),'#services',`网关内存 ${mb(gatewayRow.memoryMB)}，快到上限`);
 }else unreadable('gateway-memory','网关内存','#services');

 // counts
 const fresh=unit=>!!breakdowns&&!!breakdowns[unit]&&now-breakdowns[unit].readAt<=t.staleMs;
 const countRows=isList(counts)?counts:[];
 const countOf=(unit,pattern,from,to)=>countRows.filter(r=>r.unit===unit&&r.pattern===pattern&&r.hourStart>=from&&r.hourStart<=to).reduce((sum,r)=>sum+r.count,0);
 const nowHour=floorHour(now);

 // upstream
 const upstream=[];
 if(fresh(gateway)){
  const recent=pattern=>countOf(gateway,pattern,nowHour-HOUR,nowHour);
  const hourMax=pattern=>Math.max(countOf(gateway,pattern,nowHour,nowHour),countOf(gateway,pattern,nowHour-HOUR,nowHour-HOUR));
  const n402=recent('上游402'),n429=hourMax('上游429'),n5xx=recent('上游5xx');
  tile('quota','额度',n402>0?'bad':'ok',n402>0?'402 × '+n402:'没有 402','','#upstream','上游返回 402，额度可能用完了');
  tile('rate-limit','限流',n429>t.upstream429PerHour?'warn':'ok','429 × '+n429,'','#upstream',`上游 429 一小时 ${n429} 次`);
  tile('upstream-5xx','上游出错',n5xx>0?'warn':'ok','5xx × '+n5xx,'','#upstream');
  const byRoute=new Map();
  for(const row of breakdowns[gateway].rows??[]){
   const route=str(row?.key?.route)||'—',status=Number(row?.key?.upstream_status),entry=byRoute.get(route)??{name:route,kind:'route',s402:0,s429:0,s5xx:0,other:0,requests:null,failed:null,rate:null,state:'ok'};
   if(status===402)entry.s402+=row.count;else if(status===429)entry.s429+=row.count;else if(status>=500)entry.s5xx+=row.count;else entry.other+=row.count;
   byRoute.set(route,entry);
  }
  for(const entry of byRoute.values()){entry.state=entry.s402?'bad':entry.s429>t.upstream429PerHour*2?'warn':'ok';upstream.push(entry);}
 }else{
  for(const [id,label] of [['quota','额度'],['rate-limit','限流'],['upstream-5xx','上游出错']])unreadable(id,label,'#upstream');
  doorProblem=true;
 }
 // route error rates (the console's own copy)
 if(isList(routes)){
  let worst=null;
  for(const route of routes){
   const requests=Number(route.requests)||0,failedCount=Number(route.failed)||0,rate=requests?failedCount/requests:0;
   const state=requests>=t.routeMinRequests?level(rate,t.routeErrorWarn,t.routeErrorBad):'ok',name=ROUTE_NAMES[route.provider]??str(route.provider);
   upstream.push({name,kind:'provider',s402:null,s429:null,s5xx:null,other:null,requests,failed:failedCount,rate,state});
   if(requests>=t.routeMinRequests&&(!worst||rate>worst.rate))worst={name,rate,state};
  }
  const pct=rate=>(rate*100).toFixed(rate<0.01&&rate>0?2:1)+'%';
  tile('errors','出错率',worst?worst.state:'ok',worst?pct(worst.rate):'没有',worst?worst.name:'','#upstream',worst?`线路 ${worst.name} 出错率 ${pct(worst.rate)}`:'');
 }else unreadable('errors','出错率','#upstream');

 // health alerts
 let health=[];
 const alerts=part('alerts');
 if(isList(alerts)){
  health=healthRecords(alerts,now);
  const recentOnly=health.filter(h=>h.at===null||now-h.at<DAY);
  const recoveredAfter=index=>recentOnly.slice(index+1).some(h=>h.event.toLowerCase().includes('recovered'));
  let state='ok',text='';
  recentOnly.forEach((h,index)=>{
   if(h.level==='bad'||(h.level==='warn'&&!recoveredAfter(index))){
    if(h.level==='bad'||state!=='bad')state=h.level;text=h.event+(h.text?' '+h.text:'');
    problems.push({id:'health-'+index,text:`中央 Muse 体检：${h.event||'事件'}${h.text?' '+h.text:''}`,anchor:'#health',state:h.level});
   }
  });
  const gaveUp=alerts.some(a=>a?.status?.gaveUp===true);
  if(gaveUp){state='bad';problems.push({id:'health-gaveup',text:'中央 Muse 体检已放弃拉起',anchor:'#health',state:'bad'});}
  tile('health','中央 Muse 体检',state,state==='ok'?'没事':WORD[state],text||'','#health');
 }else{unreadable('health','中央 Muse 体检','#health');doorProblem=true;}

 // transcription
 const desk=t.transcriptionUnit;
 const hours=[];
 for(let index=23;index>=0;index--){const start=nowHour-index*HOUR;hours.push({hourStart:start,claimed:countOf(desk,'领剧',start,start),published:countOf(desk,'上架',start,start)});}
 const covered=n=>countRows.some(r=>r.unit===desk&&r.pattern===READ_MARK&&r.hourStart===n);
 if(fresh(desk)){
  const localHour=ms=>new Date(ms+ZONE_MS).getUTCHours();
  let silent=0;
  for(let index=hours.length-1;index>=0;index--){
   const entry=hours[index],local=localHour(entry.hourStart);
   if(local<t.dayStartHour||local>=t.dayEndHour)continue;
   if(entry.hourStart===nowHour&&entry.published===0)continue;
   if(entry.published>0||!covered(entry.hourStart))break;
   silent++;
  }
  const published=hours.reduce((sum,h)=>sum+h.published,0),honggu=countOf(desk,'红果下载失败',nowHour-23*HOUR,nowHour);
  const state=silent>=t.silentHours||honggu>0?'warn':'ok';
  tile('transcription','转写',state,published+' 上架',honggu?`红果下载失败 ${honggu}`:'','#transcription');
  if(silent>=t.silentHours)problems.push({id:'p-transcription-silent',text:`白天已连续 ${silent} 小时没有上架`,anchor:'#transcription',state:'warn'});
  if(honggu>0)problems.push({id:'p-transcription-honggu',text:`红果下载失败 ${honggu} 次`,anchor:'#transcription',state:'warn'});
 }else{unreadable('transcription','转写','#transcription');doorProblem=true;}

 // logins and certificates
 const logins=part('logins');
 if(isList(logins)&&logins.length){
  const days=logins.filter(l=>typeof l?.daysLeft==='number'),missing=logins.filter(l=>typeof l?.daysLeft!=='number');
  const low=days.length?days.reduce((a,b)=>a.daysLeft<=b.daysLeft?a:b):null;
  const state=missing.length?'bad':low?levelLow(low.daysLeft,t.loginWarnDays,t.loginBadDays):'off';
  tile('login','登录',state,low?Math.max(0,Math.floor(low.daysLeft))+' 天':str(missing[0]?.state),str(low?.name??missing[0]?.name),'#top',`${str(low?.name??missing[0]?.name)}登录${low?`还剩 ${Math.max(0,Math.floor(low.daysLeft))} 天`:'：'+str(missing[0]?.state)}`);
 }else unreadable('login','登录','#top');
 const certificates=part('certificates');
 if(isList(certificates)&&certificates.length){
  const days=certificates.filter(c=>typeof c?.daysLeft==='number'),broken=certificates.filter(c=>typeof c?.daysLeft!=='number');
  const low=days.length?days.reduce((a,b)=>a.daysLeft<=b.daysLeft?a:b):null;
  const state=broken.length&&!low?'off':levelLow(low?.daysLeft??0,t.certWarnDays,t.certBadDays);
  tile('certificate','证书',state,low?Math.max(0,Math.floor(low.daysLeft))+' 天':'读不到',str(low?.host??''),'#top',`证书 ${str(low?.host)} 还剩 ${Math.max(0,Math.floor(low?.daysLeft??0))} 天`);
 }else unreadable('certificate','证书','#top');

 // files written by the console host
 if(files&&typeof files==='object'){
  const stop=files.stopList,viewers=files.viewers;
  if(stop)tile('stop-list','额度检查',stop.ageMs>t.stopListBadMs?'bad':'ok',ago(stop.ageMs),'','#top','额度检查停了，网关已放行');
  else tile('stop-list','额度检查','off','没有文件','','#top');
  if(viewers)tile('viewers','权限名单',level(viewers.ageMs,t.viewersWarnMs,t.viewersBadMs),ago(viewers.ageMs),'','#top','权限名单过期，组长和管理员暂时只能看自己的');
  else tile('viewers','权限名单','off','没有文件','','#top');
 }else{unreadable('stop-list','额度检查','#top');unreadable('viewers','权限名单','#top');}

 // the data station backend, as the console reaches it (a restart within 24 hours shows on its service row)
 if(dataStation)tile('data-station','数据站后台',dataStation.ok?'ok':'bad',dataStation.ok?'在跑':'连不上','','#services','数据站后台连不上，数据榜那几页暂时读不到');
 if(doorProblem)problems.push({id:'door',text:doorWords(typeof overview?.error==='string'?overview.error:'door_unavailable'),anchor:'#top',state:'bad'});
 problems.sort((a,b)=>RANK[a.state]-RANK[b.state]);
 return {
  at:now,doorOk:!doorProblem,
  problems:problems.map(({id,text,anchor})=>({id,text,anchor})),
  tiles,services,failed,upstream,health,
  transcription:{hours,covered:fresh(desk)},
 };
}
