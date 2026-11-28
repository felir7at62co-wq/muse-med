/**
 * Data behind every console page. Each function serves both the HTML page and its JSON twin under `/console/api/`,
 * so a person's agent sees exactly what that person sees in the browser. Every function applies the viewer's scope
 * itself; callers never pass wider account lists. Amounts are fen.
 */
import {summary,byAccount,byModel,dailySeries,byProvider,list,choices,exportedAt} from './records.mjs';
import {DAY,RANGES,rangeOf,spendRangeOf,filtersOf} from './views.mjs';
import {canSee,manages,accountFilter} from './access.mjs';
import {monthQuotas} from './cycle.mjs';
import {mediaByAccount,mediaByModel,mediaDaily,generationsConnected,generationQuery,listGenerations} from './generations.mjs';
import {recentNotices} from './quota.mjs';
import {changes} from './state.mjs';
import {callQuery,listCalls,callsConnected} from './connectors.mjs';
import {leadAssignments} from './access.mjs';
import {dayStart} from './export.mjs';

/** Ranges of the usage pages. */
export const USAGE_RANGES=[{id:'today',label:'今天'},{id:'7d',label:'7 天'},{id:'month',label:'本月'},{id:'last',label:'上月'}];
const fail=(code,status)=>Object.assign(Error(code),{status});
const rangeFor=(id,now)=>id==='today'?rangeOf('today',now):spendRangeOf(id,now);
const chosen=(value,list,fallback)=>list.some(item=>item.id===value)?value:fallback;

// Chat is not charged (owner 11-28): it is counted in tokens; money is paid generation only.
const totalTokens=tokens=>tokens.input+tokens.output;
const noMedia=()=>({imageFen:0,videoFen:0,images:0,videos:0,unpriced:0});
function chatPeople(db,prices,range,accountIds){
 const result=new Map();
 for(const [account,item] of byAccount(db,prices,{...range,accountIds}))result.set(account,{tokens:item.tokens,calls:item.requests});
 return result;
}

/**
 * The usage overview for owners, administrators and leads (a lead sees their members only).
 * @param {object} ctx Request context: records, prices, scope, names, now.
 * @param {URLSearchParams} params `range` today|7d|month|last, `kind` all|language|image|video.
 * @returns {object} Totals, daily series, people, departments and models: chat in tokens (input plus output), paid generation in fen.
 */
export function usageData(ctx,params){
 if(ctx.scope.role==='member')throw fail('own_page_only',403);
 const db=ctx.records(),range=chosen(params.get('range'),USAGE_RANGES,'month'),kind=['all','language','image','video'].includes(params.get('kind'))?params.get('kind'):'all';
 const span=rangeFor(range,ctx.now),accountIds=accountFilter(ctx.scope);
 const chat=summary(db,ctx.prices,{...span,accountIds});
 const media=new Map([...mediaByAccount(db,span)].filter(([account])=>canSee(ctx.scope,account)));
 const people=chatPeople(db,ctx.prices,span,accountIds);
 for(const [account,item] of media){const entry=people.get(account)??{tokens:{input:0,output:0,cacheRead:0},calls:0};entry.media=item;people.set(account,entry);}
 const wanted=id=>kind==='all'||kind===id;
 const rows=[...people].map(([account,item])=>{
  const m=item.media??noMedia(),split={image:wanted('image')?m.imageFen:0,video:wanted('video')?m.videoFen:0};
  return {account,name:ctx.names.nameOf(account),department:ctx.names.departmentOf(account),split,totalFen:split.image+split.video,
   tokens:wanted('language')?totalTokens(item.tokens):0,calls:item.calls,images:m.images,videos:m.videos,unpriced:m.unpriced};
 }).filter(row=>row.totalFen>0||row.tokens>0||row.images+row.videos>0).sort(kind==='language'?(a,b)=>b.tokens-a.tokens:(a,b)=>b.totalFen-a.totalFen||b.tokens-a.tokens);
 // The same figures summed per department, for rankings by department.
 const departments=[...rows.reduce((map,row)=>{const key=row.department||'—',item=map.get(key)??{department:key,people:0,tokens:0,calls:0,totalFen:0,images:0,videos:0,unpriced:0};
  item.people++;item.tokens+=row.tokens;item.calls+=row.calls;item.totalFen+=row.totalFen;item.images+=row.images;item.videos+=row.videos;item.unpriced+=row.unpriced;return map.set(key,item);},new Map()).values()]
  .sort(kind==='language'?(a,b)=>b.tokens-a.tokens:(a,b)=>b.totalFen-a.totalFen||b.tokens-a.tokens);
 const models=[...(wanted('language')?byModel(db,ctx.prices,{...span,accountIds}).map(item=>({kind:'language',provider:item.provider,model:item.model,tokens:totalTokens(item.tokens),count:item.requests,unit:'次'})):[]),
  ...mediaByModel(db,{...span,accountIds}).filter(item=>wanted(item.kind))].sort((a,b)=>(b.fen??0)-(a.fen??0)||(b.tokens??0)-(a.tokens??0)||b.count-a.count);
 const mediaTotals=[...media.values()].reduce((sum,item)=>({imageFen:sum.imageFen+item.imageFen,videoFen:sum.videoFen+item.videoFen,images:sum.images+item.images,videos:sum.videos+item.videos,unpriced:sum.unpriced+item.unpriced}),noMedia());
 const totals={tokens:chat.tokens,chatCalls:chat.requests,...mediaTotals,totalFen:(wanted('image')?mediaTotals.imageFen:0)+(wanted('video')?mediaTotals.videoFen:0)};
 const daily=mediaDaily(db,{...span,accountIds});
 const series=dailySeries(db,ctx.prices,{...span,accountIds}).map(item=>({dayStart:item.dayStart,tokens:item.tokens,image:daily.get(item.dayStart)?.image??0,video:daily.get(item.dayStart)?.video??0}));
 return {range,ranges:USAGE_RANGES,kind,totals,series,people:rows,departments,models,mediaConnected:generationsConnected(db),coverage:null,exportedAt:exportedAt(db)};
}

/**
 * One person's usage. Members only see themselves; leads their members; owners and administrators everyone.
 * @param {object} ctx Request context.
 * @param {URLSearchParams} params `id` (default the viewer) and `range`.
 * @returns {object} Person, totals, quota, series and models.
 */
export function personData(ctx,params){
 const id=params.get('id')||ctx.me.id;
 if(!canSee(ctx.scope,id))throw fail('not_allowed',403);
 const db=ctx.records(),range=chosen(params.get('range'),USAGE_RANGES,'month'),span=rangeFor(range,ctx.now),accountIds=[id];
 const chat=summary(db,ctx.prices,{...span,accountIds}),media=mediaByAccount(db,span).get(id)??noMedia();
 const {states,spend}=monthQuotas({org:ctx.org,state:ctx.state,records:db,now:ctx.now});
 const own=states.find(item=>item.account===id)??null;
 const daily=mediaDaily(db,{...span,accountIds});
 return {person:{id,name:ctx.names.nameOf(id),department:ctx.names.departmentOf(id)},range,ranges:USAGE_RANGES,
  totals:{tokens:chat.tokens,chatCalls:chat.requests,...media},
  quota:own?{quotaFen:own.quotaFen,usedFen:own.usedFen,step:own.step,unpriced:own.unpriced,monthSpendFen:spend.get(id)?.totalFen??0}:null,
  series:dailySeries(db,ctx.prices,{...span,accountIds}).map(item=>({dayStart:item.dayStart,tokens:item.tokens,image:daily.get(item.dayStart)?.image??0,video:daily.get(item.dayStart)?.video??0})),
  models:[...byModel(db,ctx.prices,{...span,accountIds}).map(item=>({kind:'language',provider:item.provider,model:item.model,tokens:totalTokens(item.tokens),count:item.requests,unit:'次'})),...mediaByModel(db,{...span,accountIds})].sort((a,b)=>(b.fen??0)-(a.fen??0)||(b.tokens??0)-(a.tokens??0)),
  mediaConnected:generationsConnected(db)};
}

/**
 * Model requests, newest first, limited to visible accounts.
 * @param {object} ctx Request context.
 * @param {URLSearchParams} params Range, department, account, provider, model, status and cursor.
 * @param {{limit:number}} options Page size.
 * @returns {object} Filters, totals, rows, choices and the next cursor.
 */
export function recordsData(ctx,params,{limit}){
 const filters=filtersOf(params),range=rangeOf(filters.range,ctx.now),db=ctx.records();
 let accountIds=filters.account?accountFilter(ctx.scope,filters.account):accountFilter(ctx.scope);
 if(filters.department){const members=new Set(ctx.names.membersOf(filters.department));accountIds=(accountIds??[...members]).filter(id=>members.has(id));}
 const scope={...range,accountIds,provider:filters.provider,model:filters.model,status:filters.status};
 const page=list(db,ctx.prices,{...scope,before:filters.before,limit});
 const visible=ctx.names.members.filter(member=>canSee(ctx.scope,member.id));
 return {filters,range,totals:summary(db,ctx.prices,{...range,accountIds}),rows:page.rows,next:page.next,seen:choices(db,{...range,accountIds}),
  accounts:visible.map(member=>[member.id,member.name||member.username]).sort((a,b)=>a[1].localeCompare(b[1],'zh-CN')),
  departments:ctx.scope.all?ctx.names.departmentOptions:[],exportedAt:exportedAt(db),priceVersion:ctx.prices.version};
}

/**
 * The quota page: everyone's quota and month spend, department defaults, leads, reminders and changes.
 * @param {object} ctx Request context.
 * @returns {object} Page data.
 */
export function quotaData(ctx){
 if(!manages(ctx.scope))throw fail('administrator_required',403);
 const db=ctx.records(),{states,spend}=monthQuotas({org:ctx.org,state:ctx.state,records:db,now:ctx.now});
 const byAccountState=new Map(states.map(item=>[item.account,item]));
 const own=new Map(ctx.state.prepare('SELECT account,monthly_fen FROM quotas').all().map(row=>[row.account,Number(row.monthly_fen)]));
 const accounts=new Set([...ctx.names.members.filter(member=>!member.disabled).map(member=>member.id),...states.map(item=>item.account),...spend.keys()]);
 const order=row=>row.step===100?0:row.step>=80?1:row.quotaFen!==null?2:3;
 const rows=[...accounts].map(account=>{const item=byAccountState.get(account),used=spend.get(account);
  return {account,name:ctx.names.nameOf(account),department:ctx.names.departmentOf(account),quotaFen:item?.quotaFen??null,source:item?.source??null,ownFen:own.get(account)??null,
   usedFen:used?.totalFen??0,unpriced:used?.unpriced??0,step:item?.step??0};})
  .sort((a,b)=>order(a)-order(b)||b.usedFen-a.usedFen||a.name.localeCompare(b.name,'zh-CN'));
 const departmentName=new Map(ctx.names.departmentOptions);
 const defaults=ctx.state.prepare('SELECT department,monthly_fen fen,set_by setBy,set_at setAt FROM quota_defaults ORDER BY department').all().map(row=>({...row,fen:Number(row.fen),departmentName:departmentName.get(row.department)??row.department}));
 const assigned=leadAssignments(ctx.state);
 const leads=[...ctx.leads].map(([lead,members])=>({account:lead,name:ctx.names.nameOf(lead),members:members.size,
  departments:[...assigned.filter(item=>item.lead===lead).map(item=>({id:item.department,name:departmentName.get(item.department)??item.department,source:'department'})),
   ...([...members.values()].includes('manager')?[{id:'manager',name:'飞书下属',source:'manager'}]:[])]})).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
 const todayMedia=[...mediaByAccount(db,{from:dayStart(ctx.now),to:ctx.now+1}).values()];
 const month=[...spend.values()];
 const history=changes(ctx.state,{kinds:['quota','quota-department','lead'],limit:40}).map(item=>({at:item.at,actor:item.actor,text:changeText(item,ctx.names,departmentName)}));
 return {today:{totalFen:todayMedia.reduce((sum,item)=>sum+item.imageFen+item.videoFen,0),unpriced:todayMedia.reduce((sum,item)=>sum+item.unpriced,0)},
  month:{totalFen:month.reduce((sum,item)=>sum+item.totalFen,0),unpriced:month.reduce((sum,item)=>sum+item.unpriced,0)},rows,departments:ctx.names.departmentOptions,defaults,leads,
  people:ctx.names.members.filter(member=>!member.disabled).map(member=>[member.id,member.name||member.username]).sort((a,b)=>a[1].localeCompare(b[1],'zh-CN')),
  notices:recentNotices(ctx.state,{limit:30}),history,enforced:ctx.config.quotaEnforced};
}

function changeText(item,names,departmentName){
 const amount=value=>value?.fen===undefined||value?.fen===null?'不限':'¥'+(value.fen/100).toLocaleString('en-US');
 if(item.kind==='quota')return `${names.nameOf(item.subject)} 的本月生成额度：${amount(item.before)} → ${amount(item.after)}`;
 if(item.kind==='quota-department')return `部门「${departmentName.get(item.subject)??item.subject}」每人额度：${amount(item.before)} → ${amount(item.after)}`;
 if(item.kind==='lead'){const dep=item.after?.department??item.before?.department;return `${names.nameOf(item.subject)} ${item.after?'开始':'不再'}看「${departmentName.get(dep)??dep}」的人`;}
 return item.kind;
}

/**
 * The connector call record, by the same rule as usage (owner decision 11-27): the owner and full administrators see
 * everyone's calls, a lead also sees the members under them, everyone else only their own.
 * @param {object} ctx Request context.
 * @param {URLSearchParams} params Query, see `callQuery`.
 * @returns {{items:object[],next:string|null,filters:object,connected:boolean,people:Array<[string,string]>|null}} One page, filters, whether calls were copied yet, and who the viewer may pick.
 */
export function callsData(ctx,params){
 const filters=callQuery(params,ctx.now);
 if(filters.who&&!canSee(ctx.scope,filters.who))throw fail('forbidden',403);
 const db=ctx.records(),accounts=accountFilter(ctx.scope,filters.who);
 // A person who sees only themself gets no picker.
 const people=ctx.scope.role==='member'?null:ctx.names.members.filter(member=>!member.disabled&&canSee(ctx.scope,member.id)).map(member=>[member.id,member.name||member.username]).sort((a,b)=>a[1].localeCompare(b[1],'zh-CN'));
 return {...listCalls(db,{...filters,accounts}),filters,connected:callsConnected(db),people};
}

/**
 * Generation jobs of one person, for the console page, Muse cards and agents (contract: generative-cards 「接口定稿」).
 * @param {object} ctx Request context.
 * @param {URLSearchParams} params state, kind, from, to, cursor, q, who, project, limit.
 * @returns {{items:object[],next:string|null,window:object}} Answer.
 */
export function generationsData(ctx,params){
 const query=generationQuery(params,{viewer:ctx.me.id,canSee:id=>canSee(ctx.scope,id),now:ctx.now});
 return listGenerations(ctx.records(),query,{nameOf:ctx.names.nameOf});
}

/**
 * Route health over the last 24 hours, from the console's own copy.
 * @param {object} ctx Request context.
 * @returns {Array<{provider:string,requests:number,people:number,failed:number,averageMs:number|null}>} Routes.
 */
export const routeHealth=ctx=>byProvider(ctx.records(),{from:ctx.now-DAY,to:ctx.now+1});
export {RANGES};
