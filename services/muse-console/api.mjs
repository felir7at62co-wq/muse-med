/**
 * JSON twins of the console pages, for a person's Muse and other agents.
 *
 * The caller sends that person's own Muse account token; the gateway says who it is and the console applies the same
 * role rule as the pages (access.mjs), so an agent sees exactly what its person sees. Everything is read-only except
 * `POST /scripts`, where Muse hands in a script (scripts.mjs `handIn`): it adds a script or a version, never deletes. The task
 * table is read with `tasks` and `tasks/history` under the page's rules.
 * Browser cookies are ignored and a request that carries an `Origin` is refused, so a web page cannot read it.
 * Answers carry metadata, names and figures; never conversation content, keys or tokens. Episode text of scripts is
 * returned at most 20 episodes per request.
 */
import {usageData,personData,recordsData,quotaData,generationsData,callsData,routeHealth} from './pagedata.mjs';
import {contextOf} from './server.mjs';
import {manages} from './access.mjs';
import {listScripts,scriptStats,getScript,getEpisodes,handIn} from './scripts.mjs';
import {serviceStates} from './status.mjs';
import {groupsOf,rightsOf,factsReader,visibleRows,visibleLog,tagsOf} from './taskdata.mjs';
import {STAGES} from './tasks.mjs';
import {answerMuse,storeOf,createMuseFeedback} from './muse-api.mjs';

const VERSION=2;
const TOKEN=/^[A-Za-z0-9._~+/=-]{1,4096}$/;
/** Requests per account per minute. */
export const RATE_PER_MINUTE=60;
const fail=(code,status)=>Object.assign(Error(code),{status});
// A drama's claim with its claimant's name, so Muse can say who is doing it.
const named=(ctx,claim)=>claim?{...claim,name:ctx.names.nameOf(claim.account)}:null;

function record(row,names){
 return {id:row.id,startedAt:row.started_at,account:row.account_id,name:names.nameOf(row.account_id),department:names.departmentOf(row.account_id),provider:row.provider,model:row.model,
  state:row.failed?'failed':row.outcome,httpStatus:row.http_status??null,inputTokens:row.input_tokens??null,cacheReadTokens:row.cache_read_tokens??null,outputTokens:row.output_tokens??null,
  durationMs:row.finished_at===null||row.finished_at===undefined?null:Number(row.finished_at)-Number(row.started_at),yuan:null};
}

const answers={
 'connector-calls'(ctx){
  if(!ctx.sources?.connectors)throw fail('not_found',404);
  const data=callsData(ctx,ctx.params);
  return {items:data.items.map(({account,...item})=>({...item,who:{account,name:ctx.names.nameOf(account)}})),next:data.next,window:{from:new Date(data.filters.from).toISOString(),to:new Date(data.filters.to).toISOString()}};
 },
 usage:ctx=>usageData(ctx,ctx.params),
 person:ctx=>personData(ctx,ctx.params),
 records(ctx){
  const wanted=Number(ctx.params.get('limit')??50),limit=Number.isInteger(wanted)&&wanted>=1&&wanted<=200?wanted:50;
  const data=recordsData(ctx,ctx.params,{limit});
  return {range:data.filters.range,rows:data.rows.map(row=>record(row,ctx.names)),next:data.next?data.next.startedAt+'.'+data.next.id:null,priceVersion:data.priceVersion,estimated:true,exportedAt:data.exportedAt};
 },
 generations:ctx=>generationsData(ctx,ctx.params),
 quota(ctx){
  const data=quotaData(ctx);
  // A lead's page has no reminder queue or administrator change record; the same keys keep the answer one shape.
  if(data.view==='lead')return {...data,history:[],notices:[]};
  return {...data,notices:data.notices.map(item=>({...item,recipients:item.recipients.map(ctx.names.nameOf)}))};
 },
 people(ctx){
  if(!manages(ctx.scope))throw fail('administrator_required',403);
  return {organizationAt:ctx.org.current()?.at??null,members:ctx.names.members.map(member=>({id:member.id,name:member.name||member.username,department:ctx.names.departmentOf(member.id),disabled:member.disabled===true,
   lead:[...ctx.leads].filter(([,members])=>members.has(member.id)).map(([lead])=>lead)}))};
 },
 async systems(ctx){
  if(!manages(ctx.scope))throw fail('administrator_required',403);
  return {services:await serviceStates(ctx.config.services),routes:routeHealth(ctx)};
 },
 scripts(ctx){
  if(!ctx.readsScripts)throw fail('forbidden',403);
  const status=['final','transcribing','adapting','checking','missing'].includes(ctx.params.get('status'))?ctx.params.get('status'):undefined;
  const listing=listScripts(ctx.state,{status,mine:ctx.params.get('mine')==='1'?ctx.me.id:undefined,claimed:ctx.params.get('claimed')==='me'?ctx.me.id:undefined,q:ctx.params.get('q')?.slice(0,100)||undefined,sort:ctx.params.get('sort')??'finished',cursor:ctx.params.get('cursor')??undefined});
  return {stats:scriptStats(ctx.state),rows:listing.rows.map(({script_key,source_ref,origin_json,...row})=>({...row,claim:named(ctx,row.claim)})),next:listing.next};
 },
 tasks(ctx){
  const place=groupsOf(ctx),rights=rightsOf(ctx,place),tags=tagsOf(ctx.state),tagName=id=>id?tags.byId.get(id)?.name??null:null;
  const rows=visibleRows(ctx,{rights,facts:factsReader(ctx)});
  // A member gets their own group; the whole company's groups and rosters are the administrators' list.
  return {groups:[...place.groups].filter(([lead])=>manages(ctx.scope)||place.mine.has(lead)).map(([lead,name])=>({lead,name,members:[...place.members.get(lead)??[]]})),tags:Object.fromEntries(Object.entries(tags.sets).map(([set,list])=>[set,list.map(({id,name,color})=>({id,name,color}))])),
   rows:rows.map(({task,stage,facts})=>({id:task.id,title:task.title,rename:task.rename,note:task.note,novel:task.novel,episodes:task.episodes,editor:task.editor,gens:task.gens,asset:task.asset,group:task.group,week:task.week,start:task.start,due:task.due,
    style:tagName(task.style),rights:tagName(task.rights),sheet:tagName(task.sheet),script:task.script,project:facts.projectName,delivered:task.delivered,stage:{name:STAGES[stage.i],...stage.total?{done:stage.done??0,total:stage.total}:{}},version:task.version}))};
 },
 'tasks/history'(ctx){
  const place=groupsOf(ctx),rights=rightsOf(ctx,place),task=/^\d{1,9}$/.test(ctx.params.get('task')??'')?Number(ctx.params.get('task')):null;
  const {entries}=visibleLog(ctx,{rights,rf:task??(ctx.params.get('tags')==='1'?'tags':''),peek:null});
  return {entries:entries.map(entry=>({at:entry.at,who:entry.via==='system'?null:entry.actor,via:entry.via,task:entry.task,set:entry.set,note:entry.note,undone:entry.undone,
   changes:entry.changes.map(change=>({kind:change.kind,field:change.field,before:change.before,after:change.after}))}))};
 },
 script(ctx){
  if(!ctx.readsScripts)throw fail('forbidden',403);
  const id=Number(ctx.params.get('id'));
  const found=Number.isInteger(id)?getScript(ctx.state,id):null;
  if(!found)throw fail('not_found',404);
  const version=/^\d{1,6}$/.test(ctx.params.get('version')??'')?Number(ctx.params.get('version')):null;
  const episodes=getEpisodes(ctx.state,id,version,Number(ctx.params.get('from')??0)||0,Math.min(Number(ctx.params.get('count')??20)||20,20));
  const {script_key,source_ref,final_by,...script}=found.script;
  const {origin_json,...shown}=script;
  return {script:{...shown,claim:named(ctx,shown.claim)},versions:found.versions.map(({account,...version})=>version),related:found.related,children:found.children,originRecord:found.originRecord,lineage:found.lineage,episodes};
 },
};

/**
 * Answer one JSON request.
 * @param {import('node:http').IncomingMessage} req Request.
 * @param {import('node:http').ServerResponse} res Response.
 * @param {{path:string,params:URLSearchParams,deps:object,headers:object}} input Route path, query, console dependencies and response headers.
 * @returns {Promise<void>} Completion after the answer is written.
 */
export async function answerApi(req,res,{path,params,deps,headers}){
 const send=(status,value,extra={})=>{res.writeHead(status,{...headers,'content-type':'application/json; charset=utf-8',...extra});res.end(JSON.stringify(value));};
 const name=path.slice(1);
 // Muse's own interface: what this account may do, and its prepared changes. `museApi` owns those routes.
 const muse=path.startsWith('/muse/');
 if(!muse&&!Object.hasOwn(answers,name)){send(404,{error:'not_found'});return;}
 const posting=req.method==='POST'&&name==='scripts',changing=muse&&req.method==='POST'&&(name==='muse/prepare'||name==='muse/commit');
 if(req.method!=='GET'&&!posting&&!changing){send(405,{error:'method_not_allowed'},{allow:muse?'GET, POST':name==='scripts'?'GET, POST':'GET'});return;}
 if(req.headers.origin!==undefined){send(403,{error:'origin_refused'});return;}
 const token=req.headers['x-muse-account-token'];
 if(typeof token!=='string'||!TOKEN.test(token)){send(401,{error:'sign_in_required'});return;}
 try{
  const viewer=await deps.gateway.viewer(deps.config.cookieName+'='+token);
  if(viewer.state==='anonymous'){send(401,{error:'sign_in_required'});return;}
  if(!allow(deps,viewer.account.id)){send(429,{error:'rate_limited'},{'retry-after':'60'});return;}
  const ctx={...contextOf(viewer,deps),params};
  if(muse){
   // The body of `prepare` and `commit` is JSON; the inbox is reached with the viewer's own cookie.
   const body=req.method==='POST'?await readJson(req,64*1024):{};
   const answer=await answerMuse({...ctx,feedback:feedbackFor(deps),plans:plansOf(deps)},name,body,params);
   send(answer.status,answer.value);return;
  }
  if(posting){
   // Muse hands in a script: only people who may read the library, JSON only, at most 8 MB.
   if(!ctx.readsScripts)throw Object.assign(Error('forbidden'),{status:403});
   if(!/^application\/json\b/i.test(req.headers['content-type']??''))throw Object.assign(Error('json_required'),{status:400});
   const body=await readJson(req,HAND_IN_MAX);
   let stored;
   try{stored=handIn(ctx.state,{body,account:ctx.me.id,accountName:ctx.me.name,group:ctx.names.departmentOf(ctx.me.id),canEditAny:manages(ctx.scope),now:ctx.now});}
   catch(error){
    // Someone else's drama or a final script: say which, and who is doing it, so Muse can tell the person.
    if(error?.message==='claimed_by_other'){send(409,{error:'claimed_by_other',claim:named(ctx,error.claim)});return;}
    if(error?.message==='final_locked'){send(409,{error:'final_locked'});return;}
    throw error;
   }
   send(stored.created?201:200,{version:VERSION,at:ctx.now,script:stored});return;
  }
  send(200,{version:VERSION,at:ctx.now,...await answers[name](ctx)});
 }catch(error){
  const status=error?.status;
  if(!res.headersSent)send([400,403,404,413].includes(status)?status:status===502?502:500,{error:[400,403,404,413].includes(status)?String(error.message):status===502?'gateway_unavailable':'unavailable'});
  if(![400,403,404,413].includes(status))console.error(JSON.stringify({level:'error',api:name,code:String(error?.message??'unknown').slice(0,80)}));
 }
}

const HAND_IN_MAX=8*1024*1024;

// The inbox client and the plan store of one console, made once and kept for its lifetime. A deployment, or a test, may
// hand its own reader in as `sources.museFeedback`.
const feedbackClients=new WeakMap(),planStores=new WeakMap();
function feedbackFor(deps){
 if(deps.sources?.museFeedback!==undefined)return deps.sources.museFeedback;
 let client=feedbackClients.get(deps);
 if(client===undefined){
  client=createMuseFeedback({origin:deps.config.gatewayOrigin,cookieName:deps.config.cookieName});
  feedbackClients.set(deps,client);
 }
 return client;
}
const plansOf=deps=>{
 let store=planStores.get(deps);
 if(store===undefined){store=storeOf(deps);planStores.set(deps,store);}
 return store;
};
// Read a JSON body up to `max` bytes; larger or unreadable bodies are a 400 (413 for size).
async function readJson(req,max){
 const chunks=[];let size=0;
 for await(const chunk of req){size+=chunk.length;if(size>max)throw Object.assign(Error('body_too_large'),{status:413});chunks.push(chunk);}
 try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Object.assign(Error('invalid_json'),{status:400});}
}

const windows=new Map();
function allow(deps,account){
 const now=deps.now(),minute=Math.floor(now/60_000),entry=windows.get(account);
 if(!entry||entry.minute!==minute){windows.set(account,{minute,count:1});if(windows.size>2000)for(const [key,item] of windows)if(item.minute!==minute)windows.delete(key);return true;}
 entry.count++;
 return entry.count<=RATE_PER_MINUTE;
}
