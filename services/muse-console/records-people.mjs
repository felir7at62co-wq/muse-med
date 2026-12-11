/**
 * 生成记录 by person (owner 12-11: 「能看到谁调用了我们的服务」, opening on one row per person): who used the paid services,
 * how often and for how much, and for one person every call, newest first. Money and counts are the gateway ledger's; the
 * pictures and clips of image and video calls come from the console's copy of the generation jobs.
 */
import {taken} from './credit-data.mjs';
import {figures,allServices,byKindOrder} from './usage-data.mjs';
import {filterOf} from './filters.mjs';
import {spanOf} from './views.mjs';
import {pageOf,pageAt} from './html.mjs';
import {generationsConnected,KINDS} from './generations.mjs';

/** People on one page, and calls the ledger gives for one page of a person's list. */
export const PEOPLE_PAGE=20,CALLS_PAGE=50;
// The ledger is asked about this many people at once.
const READS=5;
// More image and video jobs than one page of calls can reach back over.
const MADE_MOST=500;
// The most pictures or clips one call shows.
const SHOTS=6;

const parsed=(text,fallback)=>{try{return JSON.parse(text)??fallback;}catch(error){if(error.name!=='SyntaxError')throw error;return fallback;}};

// Rows of several people added up by service, most money first.
function byService(rows){
 const sums=new Map();
 for(const row of rows){
  const sum=sums.get(row.key)??{key:row.key};
  for(const field of ['calls','fen','held_fen','estimated','priced','unpriced','units'])if(Number.isFinite(row[field]))sum[field]=(sum[field]??0)+row[field];
  sums.set(row.key,sum);
 }
 return [...sums.values()].sort((a,b)=>(b.fen??0)-(a.fen??0));
}

// Service accounts (`svc-…`, such as the knowledge base's embeddings) have nobody behind them: they share one row, 系统.
function withSystem(rows){
 const own=rows.filter(row=>row.key.startsWith('svc-'));
 if(!own.length)return rows;
 const total=field=>own.reduce((sum,row)=>sum+(row[field]??0),0);
 const system={key:'system',members:own.map(row=>row.key),calls:total('calls'),fen:total('fen'),held_fen:total('held_fen')};
 return [...rows.filter(row=>!row.key.startsWith('svc-')),system].sort((a,b)=>b.fen-a.fen);
}

// A call the ledger has, as the list shows it.
const charged=item=>({at:item.created_at,kind:item.kind,model:item.model??null,bot:item.bot??null,project:item.project??null,units:item.units??{},
 fen:item.state==='held'?item.held_fen:item.fen,unpriced:item.basis==='unpriced',estimated:item.state==='estimated'&&item.basis!=='unpriced',
 state:item.state==='held'?'running':item.state==='released'?'free':'done',outputs:[]});

// An image or video job of the console's copy, with what it made.
const made=row=>({at:row.started_at,kind:row.kind,model:row.model,bot:null,project:row.project??null,units:parsed(row.units_json,{}),
 fen:row.cost_micros===null?row.cost_fen:row.cost_micros/10_000,unpriced:row.cost_fen===null||row.cost_state==='unpriced',estimated:row.cost_state==='estimated',
 state:row.status,id:row.id,outputs:(Array.isArray(parsed(row.outputs_json,[]))?parsed(row.outputs_json,[]):[]).slice(0,SHOTS)
  .map(output=>({ref:String(output?.ref??''),type:output?.kind??output?.type??null})).filter(output=>output.ref)});

// A person's jobs of these kinds that started in [from, before), and those at `before` itself with an id under `beforeId`.
function jobsOf(db,{account,kinds,from,before,beforeId='',limit}){
 return db.prepare(`SELECT id,kind,model,status,project,units_json,outputs_json,cost_fen,cost_micros,cost_state,started_at FROM generations
  WHERE account_id=? AND kind IN (${kinds.map(()=>'?').join(',')}) AND started_at>=? AND (started_at<? OR (started_at=? AND id<?)) ORDER BY started_at DESC,id DESC LIMIT ?`)
  .all(account,...kinds,from,before,before,beforeId,limit);
}

/**
 * What 生成记录 shows: everyone who used a paid service in the window, or, with a person chosen (or for a viewer who only
 * sees themself), that person's calls.
 * @param {object} ctx Request context: `gateway.credit`, `viewer`, `me`, `now`, `records` and what the shared filter reads.
 * @param {URLSearchParams} params The shared filter (`range`, today by default, `dept`, `group`, `person`), `page` of the
 *  people list, and for one person `service` (a ledger kind) and `before` (where the last page of calls ended).
 * @returns {Promise<{filter:object,range:string,person:string|null,services:object[],people:object[],paging:object|null,calls:object[],service:string|null,next:string|null,error:string|null}>}
 *  `services` sums the window by service for everyone shown, every service in the usage pages' order, unused ones
 *  `idle`. For the list, `people` is one page, most money first, each
 *  with its own `services` in that order; what service accounts used is one entry marked `system`. For one person, `calls` is one page, newest first, with the `outputs` of image and video jobs,
 *  and `next` asks for the calls before it. When the ledger cannot be read the lists are empty and `error` says why.
 */
export async function peopleRecords(ctx,params){
 let filter=filterOf(ctx,params,{range:'today'});
 if(filter.single&&!filter.person)filter=filterOf(ctx,new URLSearchParams({...Object.fromEntries(params),person:ctx.me.id}),{range:'today'});
 const person=filter.person||null,span=spanOf(filter.range,ctx.now);
 const empty={filter,range:filter.range,person,services:[],people:[],paging:null,calls:[],service:null,next:null,error:null};
 if(!ctx.gateway?.credit)return {...empty,error:'这里没有接额度服务'};
 const read=path=>ctx.gateway.credit(ctx.viewer.session,path);
 const sum=async(by,who)=>(await taken(read,`/api/muse/credit/summary?by=${by}&who=${encodeURIComponent(who)}&from=${span.from}&to=${span.to}`)).rows??[];
 try{
  if(person){
   // A person the viewer may not choose is shown as nobody, without their name.
   if(!filter.covers(person))return {...empty,person:null};
   return {...empty,...await callsOf(ctx,params,{person,span,read,sum})};
  }
  const accounts=withSystem((await sum('account','all')).filter(row=>row.key&&row.calls>0&&filter.covers(row.key)));
  const used=async row=>row.members?byService((await Promise.all(row.members.map(id=>sum('kind',id)))).flat()):sum('kind',row.key);
  const at=pageAt(pageOf(params),accounts.length,PEOPLE_PAGE),shown=accounts.slice(at.offset,at.offset+PEOPLE_PAGE);
  // The ledger groups by one thing at a time: each person's services are one read. A narrowed list needs everyone's to add up.
  const kinds=new Map(),wanted=filter.active?accounts:shown;
  for(let start=0;start<wanted.length;start+=READS)await Promise.all(wanted.slice(start,start+READS).map(async row=>kinds.set(row.key,await used(row))));
  const services=allServices(figures(filter.active?byService([...kinds.values()].flat()):await sum('kind','all'))).sort(byKindOrder);
  const people=shown.map(row=>({account:row.key,system:Boolean(row.members),calls:row.calls,fen:row.fen,held:row.held_fen,services:figures(kinds.get(row.key)).sort(byKindOrder)}));
  return {...empty,services,people,paging:at};
 }catch(error){
  if(!error?.reason&&error?.status!==502)throw error;
  return {...empty,error:error.reason?error.message:'额度服务连不上，请稍后再试'};
 }
}

// One person's window by service and one page of calls. The ledger's calls come a page at a time; the image and video
// calls are taken from the job copy instead, over the same stretch of time, because only it knows what they made.
async function callsOf(ctx,params,{person,span,read,sum}){
 const services=allServices(figures(await sum('kind',person))).sort(byKindOrder);
 const service=services.some(item=>!item.idle&&item.key===params.get('service'))?params.get('service'):null;
 const cursor=/^(\d{1,15})\.(\S{0,200})$/.exec(params.get('before')??'');
 const before=cursor?Number(cursor[1]):span.to,db=ctx.records(),copied=generationsConnected(db);
 if(copied&&KINDS.includes(service)){
  const rows=jobsOf(db,{account:person,kinds:[service],from:span.from,before,beforeId:cursor?.[2],limit:CALLS_PAGE+1});
  const shown=rows.slice(0,CALLS_PAGE),last=shown.at(-1);
  return {services,service,calls:shown.map(made),next:rows.length>CALLS_PAGE?last.started_at+'.'+last.id:null};
 }
 const query=new URLSearchParams({who:person,limit:String(CALLS_PAGE),before:String(before),...cursor?.[2]?{before_key:cursor[2]}:{},...service?{kind:service}:{}});
 const answer=await taken(read,'/api/muse/credit/charges?'+query);
 const items=answer.items??[],inside=items.filter(item=>item.created_at>=span.from);
 const more=answer.next!==null&&answer.next!==undefined&&inside.length===items.length&&items.length>0;
 let calls=inside.filter(item=>!copied||!KINDS.includes(item.kind)).map(charged);
 if(copied&&!service)calls=calls.concat(jobsOf(db,{account:person,kinds:KINDS,from:more?answer.next:span.from,before,limit:MADE_MOST}).map(made));
 return {services,service,calls:calls.sort((a,b)=>b.at-a.at),next:more?answer.next+'.'+(answer.next_key??''):null};
}
