/**
 * Read-only JSON answers for a signed-in administrator's Muse: systems, people, spend and generation records.
 *
 * Muse sends its own account token; the gateway decides who the viewer is, exactly as it does for the pages. Answers
 * carry request metadata, names and device state. Prompts, task text, keys and tokens are never included.
 */
import {summary,list,byProvider,dailySeries,exportedAt} from './records.mjs';
import {DAY,RANGES,SPEND_RANGES,rangeOf,spendRangeOf,filtersOf,directory,ranking} from './views.mjs';

const VERSION=1;
/** Rows one generation-record answer may carry. */
const MAX_ROWS=200;
/** Ranked spend rows one answer may carry. */
const MAX_RANKED=200;
const TOKEN=/^[A-Za-z0-9_-]{1,512}$/;

const round=value=>value===null||value===undefined?null:Math.round(value*10_000)/10_000;
const departmentOf=member=>member.departmentPaths?.[0]?.map(node=>node.name).join(' / ')??null;

function person(member){
 return {id:member.id,name:member.name||member.username,department:departmentOf(member),admin:member.admin===true,disabled:member.disabled===true,
  requestsToday:member.usage?.metrics?.requests??null,
  devices:(member.devices??[]).map(device=>({name:device.name,role:device.role,platform:device.platform??null,botStatus:device.botStatus??'unreported',mainBot:device.mainBot?.name??null,activeTasks:device.activeTasks??0}))};
}

function record(row,org){
 return {id:row.id,startedAt:row.started_at,name:org.nameOf(row.account_id),department:org.departmentOf(row.account_id),provider:row.provider,model:row.model,
  state:row.failed?'failed':row.outcome,httpStatus:row.http_status??null,inputTokens:row.input_tokens??null,cacheReadTokens:row.cache_read_tokens??null,outputTokens:row.output_tokens??null,
  durationMs:row.finished_at===null||row.finished_at===undefined?null:Number(row.finished_at)-Number(row.started_at),yuan:round(row.cost)};
}

const answers={
 async systems({config,records,states,now}){
  const range={from:now-DAY,to:now+1};
  return {services:await states(config.services),routes:byProvider(records(),range),exportedAt:exportedAt(records())};
 },
 async people({org,viewer}){
  const members=org.members.map(person);
  return {organizationAt:viewer.organizationAt??null,organization:viewer.organization.organization?.status??'unavailable',departments:org.departmentOptions.map(([id,name])=>({id,name})),
   total:members.length,online:members.filter(member=>member.devices.length>0).length,members};
 },
 async spend({params,prices,records,org,now}){
  const range=SPEND_RANGES.some(item=>item.id===params.get('range'))?params.get('range'):'month';
  const group=['department','person','model'].includes(params.get('group'))?params.get('group'):'department';
  const span=spendRangeOf(range,now),db=records(),totals=summary(db,prices,span),ranked=ranking(db,prices,span,group,org);
  return {range,group,totals:{requests:totals.requests,people:totals.people,failed:totals.failed,yuan:round(totals.cost.yuan),unpricedRequests:totals.cost.unpricedRequests},
   days:dailySeries(db,prices,span).map(day=>({...day,yuan:round(day.yuan)})),ranking:ranked.slice(0,MAX_RANKED).map(({key,label,sub,requests,yuan})=>({key,label,sub,requests,yuan:round(yuan)})),ranked:ranked.length,
   priceVersion:prices.version,estimated:true,exportedAt:exportedAt(db)};
 },
 async records({params,prices,records,org,now}){
  const filters=filtersOf(params),db=records();
  const accountIds=filters.account?[filters.account]:filters.department?org.membersOf(filters.department):null;
  const wanted=Number(params.get('limit')??50),limit=Number.isInteger(wanted)&&wanted>=1&&wanted<=MAX_ROWS?wanted:50;
  const range=rangeOf(filters.range,now),page=list(db,prices,{...range,accountIds,provider:filters.provider,model:filters.model,status:filters.status,before:filters.before,limit});
  return {range:RANGES.find(item=>item.id===filters.range).id,rows:page.rows.map(row=>record(row,org)),next:page.next?page.next.startedAt+'.'+page.next.id:null,
   priceVersion:prices.version,estimated:true,exportedAt:exportedAt(db)};
 },
};

/**
 * Answer one JSON request. Only the account token authorizes it: browser cookies are ignored and a request that
 * carries an `Origin` is refused, so a page in the viewer's browser cannot read it.
 * @param {import('node:http').IncomingMessage} req Request.
 * @param {import('node:http').ServerResponse} res Response.
 * @param {object} deps Route path, query, configuration, data sources, current time and response headers.
 * @returns {Promise<void>} Completion after the answer is written.
 */
export async function answerApi(req,res,{path,params,config,prices,gateway,records,states,now,headers}){
 const send=(status,value,extra={})=>{res.writeHead(status,{...headers,'content-type':'application/json; charset=utf-8',...extra});res.end(JSON.stringify(value));};
 const name=path.slice(1);
 if(!Object.hasOwn(answers,name)){send(404,{error:'not_found'});return;}
 if(req.method!=='GET'){send(405,{error:'method_not_allowed'},{allow:'GET'});return;}
 if(req.headers.origin!==undefined){send(403,{error:'origin_refused'});return;}
 const token=req.headers['x-muse-account-token'];
 if(typeof token!=='string'||!TOKEN.test(token)){send(401,{error:'sign_in_required'});return;}
 try{
  const viewer=await gateway.viewer(config.cookieName+'='+token,{organization:name!=='systems'});
  if(viewer.state==='anonymous'){send(401,{error:'sign_in_required'});return;}
  if(viewer.state!=='admin'){send(403,{error:'administrator_required'});return;}
  send(200,{version:VERSION,at:now,...await answers[name]({params,config,prices,records,states,now,viewer,org:directory(viewer.organization)})});
 }catch(error){
  const gatewayFailed=error?.status===502;
  if(!res.headersSent)send(gatewayFailed?502:500,{error:gatewayFailed?'gateway_unavailable':'unavailable'});
  console.error(JSON.stringify({level:'error',api:name,code:error?.message?.slice(0,80)??'unknown'}));
 }
}
