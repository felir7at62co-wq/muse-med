/**
 * Data behind every console page. Each function serves both the HTML page and its JSON twin under `/console/api/`,
 * so a person's agent sees exactly what that person sees in the browser. Every function applies the viewer's scope
 * itself; callers never pass wider account lists. Amounts are fen.
 */
import {pageAt} from './html.mjs';
import {placementOf,tree} from './placement.mjs';
import {summary,byAccount,byModel,dailySeries,byProvider,list,choices,exportedAt} from './records.mjs';
import {DAY,RANGES,spanOf,filtersOf} from './views.mjs';
import {filterOf} from './filters.mjs';
import {canSee,manages,accountFilter} from './access.mjs';
import {monthQuotas} from './cycle.mjs';
import {mediaByAccount,mediaByModel,mediaDaily,mediaByProject,generationsConnected,generationQuery,listGenerations,listJobs,jobTotals,jobChoices} from './generations.mjs';
import {SYSTEM_ACTOR,recentNotices,groupQuotas} from './quota.mjs';
import {groupsOf} from './taskdata.mjs';
import {LEADLESS} from './people.mjs';
import {changes} from './state.mjs';
import {callQuery,listCalls,callsConnected} from './connectors.mjs';
import {leadAssignments} from './access.mjs';
import {dayStart} from './export.mjs';
import {usageLedger} from './usage-data.mjs';

/** Ranges of the usage pages: the console's one range switch. */
export const USAGE_RANGES=RANGES;
const fail=(code,status)=>Object.assign(Error(code),{status});
const chosen=(value,list,fallback)=>list.some(item=>item.id===value)?value:fallback;

// Chat is not charged (owner 11-28): it is counted in tokens; money is paid generation only.
const totalTokens=tokens=>tokens.input+tokens.output;
const noMedia=()=>({imageFen:0,videoFen:0,images:0,videos:0,seconds:0,unpriced:0});

/**
 * Where a person stands with their generation quota this month: no limit (the owner), nobody gave one, or a quota and
 * how far it is used.
 * @param {{account:string,owner:string,quotas:Map<string,object>,states:object[],spend:Map<string,object>}} input The person and this month's quota data (cycle.mjs `monthQuotas`).
 * @returns {{kind:'free'|'unset'|'ok'|'near'|'stop',quotaFen:number|null,usedFen:number,unpriced:number,step:number,source:string|null,group:string|null,setBy:string|null}} Status.
 */
export function quotaStatus({account,owner,quotas,states,spend}){
 const used=spend.get(account)??{totalFen:0,unpriced:0},quota=quotas.get(account),state=states.find(item=>item.account===account);
 const base={usedFen:used.totalFen,unpriced:used.unpriced,source:quota?.source??null,group:quota?.group??null,setBy:quota?.setBy??null};
 if(account===owner&&!quota)return {...base,kind:'free',quotaFen:null,step:0};
 if(!quota)return {...base,kind:'unset',quotaFen:null,step:0};
 return {...base,kind:state.step===100?'stop':state.step>=80?'near':'ok',quotaFen:quota.fen,step:state.step};
}
function chatPeople(db,prices,range,accountIds){
 const result=new Map();
 for(const [account,item] of byAccount(db,prices,{...range,accountIds}))result.set(account,{tokens:item.tokens,calls:item.requests});
 return result;
}

/**
 * Chat tokens from the console's own request records, for the 用量 pages that take their money from the ledger.
 * @param {object} ctx Request context (`records`, `prices`).
 * @param {{from:number,to:number}} span Range.
 * @returns {(accounts:string[]|null)=>{total:number,models:Map<string,number>}} Reader for the given accounts (null: everyone).
 */
export function chatTokensOf(ctx,span){
 return accountIds=>{
  const db=ctx.records(),sum=summary(db,ctx.prices,{...span,accountIds});
  return {total:totalTokens(sum.tokens),models:new Map(byModel(db,ctx.prices,{...span,accountIds}).map(item=>[item.model,totalTokens(item.tokens)]))};
 };
}

/**
 * The ledger figures behind the 用量 pages and their JSON twins: one range, the viewer's own gateway session.
 * @param {object} ctx Request context (`gateway`, `viewer`, `names`, `now`, records).
 * @param {URLSearchParams} params `range`, and `who` or `wallet` for the row to open.
 * @param {{account?:string}} [options] `account` to open one person (the person page).
 * @returns {Promise<{range:string,ranges:object[],span:{from:number,to:number},data:object}>} Range and ledger figures.
 */
export async function ledgerUsageData(ctx,params,{account=null}={}){
 const range=chosen(params.get('range'),USAGE_RANGES,'month'),span=spanOf(range,ctx.now);
 const data=await usageLedger({read:path=>ctx.gateway.credit(ctx.viewer.session,path),params,names:ctx.names,span,chatTokens:chatTokensOf(ctx,span),focusAccount:account});
 return {range,ranges:USAGE_RANGES,span,data};
}

/**
 * The dramas a person's generation money went to in a range (the console's generation copy).
 * @param {object} ctx Request context. @param {string} id Account. @param {{from:number,to:number}} span Range.
 * @returns {object[]} Rows of `mediaByProject`.
 */
export const personProjects=(ctx,id,span)=>mediaByProject(ctx.records(),{...span,accountIds:[id]});

/**
 * The usage overview for owners, administrators and leads (a lead sees their members only).
 * @param {object} ctx Request context: records, prices, scope, names, now.
 * @param {URLSearchParams} params `range` (one of `RANGES`, this month by default), `kind` all|language|image|video, and the
 *  people filter `dept`, `group`, `person` (filters.mjs): figures, series, people, tree and models cover only the chosen people.
 * @returns {object} Totals, daily series, people, departments, `tree` (部门 → 组 with each level's sums and its people's accounts) and models: chat in tokens (input plus output), paid generation in fen.
 *  `scope` says whom the figures cover: `everyone` for the owner and full administrators, otherwise the lead and their members;
 *  `filter` the chosen 部门, 组 and 人 and `choices` what may be chosen.
 * @param {{filter?:ReturnType<typeof filterOf>}} [options] The filter already read from `params`, when the caller has it.
 */
export function usageData(ctx,params,{filter=filterOf(ctx,params,{range:'month'})}={}){
 if(ctx.scope.role==='member')throw fail('own_page_only',403);
 const db=ctx.records(),range=filter.range,kind=['all','language','image','video'].includes(params.get('kind'))?params.get('kind'):'all';
 const span=spanOf(range,ctx.now),accountIds=filter.accounts;
 const chat=summary(db,ctx.prices,{...span,accountIds});
 const media=new Map([...mediaByAccount(db,span)].filter(([account])=>filter.covers(account)));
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
 // 部门 → 组 → 人 (owner 11-29): the people rows under their department and group, each level summed.
 const zero=()=>({people:0,tokens:0,calls:0,totalFen:0,split:{image:0,video:0},unpriced:0});
 const add=(sum,row)=>({people:sum.people+1,tokens:sum.tokens+row.tokens,calls:sum.calls+row.calls,totalFen:sum.totalFen+row.totalFen,
  split:{image:sum.split.image+row.split.image,video:sum.split.video+row.split.video},unpriced:sum.unpriced+row.unpriced});
 const order=kind==='language'?(a,b)=>b.total.tokens-a.total.tokens:(a,b)=>b.total.totalFen-a.total.totalFen||b.total.tokens-a.total.tokens;
 const byPlace=tree(rows,row=>row.account,placementOf(ctx),{zero,add}).map(item=>({...item,groups:item.groups.sort(order).map(({items,...group})=>({...group,people:items.map(row=>row.account)}))})).sort(order);
 return {range,ranges:USAGE_RANGES,kind,scope:{role:ctx.scope.role,everyone:ctx.scope.all&&!filter.active},filter:filter.state,choices:filter.choices,totals,series,people:rows,departments,tree:byPlace,models,mediaConnected:generationsConnected(db),coverage:null,exportedAt:exportedAt(db)};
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
 const db=ctx.records(),range=chosen(params.get('range'),USAGE_RANGES,'month'),span=spanOf(range,ctx.now),accountIds=[id];
 const chat=summary(db,ctx.prices,{...span,accountIds}),media=mediaByAccount(db,span).get(id)??noMedia();
 const {states,spend,quotas}=monthQuotas({org:ctx.org,state:ctx.state,records:db,now:ctx.now,owner:ctx.config.roles.owner});
 const own=states.find(item=>item.account===id)??null;
 const status=quotaStatus({account:id,owner:ctx.config.roles.owner,quotas,states,spend});
 // The lead to ask: the group the quota came from, else one of the leads who see this person.
 const lead=[...ctx.leads].find(([,members])=>members.has(id))?.[0]??null;
 const daily=mediaDaily(db,{...span,accountIds});
 return {person:{id,name:ctx.names.nameOf(id),department:ctx.names.departmentOf(id)},range,ranges:USAGE_RANGES,
  totals:{tokens:chat.tokens,chatCalls:chat.requests,...media},
  quota:own?{quotaFen:own.quotaFen,usedFen:own.usedFen,step:own.step,unpriced:own.unpriced,monthSpendFen:spend.get(id)?.totalFen??0}:null,
  status:{...status,giver:status.setBy?ctx.names.nameOf(status.setBy):null,lead:status.group?groupsOf(ctx).leadNameOf(status.group):lead?ctx.names.nameOf(lead):null},enforced:ctx.config.quotaEnforced,
  projects:mediaByProject(db,{...span,accountIds}),
  series:dailySeries(db,ctx.prices,{...span,accountIds}).map(item=>({dayStart:item.dayStart,tokens:item.tokens,image:daily.get(item.dayStart)?.image??0,video:daily.get(item.dayStart)?.video??0})),
  models:[...byModel(db,ctx.prices,{...span,accountIds}).map(item=>({kind:'language',provider:item.provider,model:item.model,tokens:totalTokens(item.tokens),count:item.requests,unit:'次'})),...mediaByModel(db,{...span,accountIds})].sort((a,b)=>(b.fen??0)-(a.fen??0)||(b.tokens??0)-(a.tokens??0)),
  mediaConnected:generationsConnected(db)};
}

/**
 * Model requests, newest first, limited to visible accounts.
 * @param {object} ctx Request context.
 * @param {URLSearchParams} params Kind (language, image, video), provider, model, status and cursor, and the shared filter
 *  (filters.mjs: `range`, today by default, `dept`, `group`, `person`; older `department` and `account` too).
 * @param {{limit:number,parts?:string[]|null,page?:number|null}} options Page size, a numbered page (from 1; null pages by `before`), and the live regions asked for (`stats`, `rows`, `at`) when only those are rendered:
 *  `rows` then reads the rows newer than `after` (`<startedAt>.<id>`) and those named in `ids` (up to 50, comma-separated), and
 *  the totals and filter choices are read only for `stats`.
 * @returns {object} Filters (the page's own plus `range`), the shared `filter`, totals, rows, choices, the next cursor and, for a numbered page, `paging`.
 */
export function recordsData(ctx,params,{limit,parts=null,page=null}){
 const filter=filterOf(ctx,params,{range:'today'}),filters={...filtersOf(params),range:filter.range},range=spanOf(filter.range,ctx.now),db=ctx.records();
 const accountIds=filter.accounts;
 const people={filter,exportedAt:exportedAt(db),priceVersion:ctx.prices.version};
 // 图片 and 视频 list the paid generation jobs of the same people; the filters mean the same, the states are the jobs' own.
 if(filters.kind!=='language'){
  const jobScope={...range,accountIds,family:filters.kind,provider:filters.provider,model:filters.model,status:filters.status};
  if(parts){
   const rows=wants(parts,'rows')?liveRows(params,query=>listJobs(db,{...jobScope,...query}).rows):[];
   return {filters,range,totals:wants(parts,'stats')?jobTotals(db,jobScope):{jobs:0,people:0,failed:0,active:0,fen:0,unpriced:0,estimated:0},rows,next:null,seen:{providers:[],models:[]},connected:generationsConnected(db),...people};
  }
  const found=numbered(page,limit,at=>listJobs(db,{...jobScope,...at}))??listJobs(db,{...jobScope,before:filters.before,limit});
  return {filters,range,totals:jobTotals(db,jobScope),rows:found.rows,next:found.next,paging:found.paging??null,seen:jobChoices(db,jobScope),connected:generationsConnected(db),...people};
 }
 const scope={...range,accountIds,provider:filters.provider,model:filters.model,status:filters.status};
 if(parts){
  const rows=wants(parts,'rows')?liveRows(params,query=>list(db,ctx.prices,{...scope,...query}).rows):[];
  return {filters,range,totals:wants(parts,'stats')?summary(db,ctx.prices,{...range,accountIds}):{requests:0,people:0,failed:0,active:0,tokens:{input:0,output:0,cacheRead:0}},rows,next:null,seen:{providers:[],models:[]},...people};
 }
 const found=numbered(page,limit,at=>list(db,ctx.prices,{...scope,...at}))??list(db,ctx.prices,{...scope,before:filters.before,limit});
 return {filters,range,totals:summary(db,ctx.prices,{...range,accountIds}),rows:found.rows,next:found.next,paging:found.paging??null,seen:choices(db,{...range,accountIds}),...people};
}
// A numbered page (from 1) of a listing that can skip and count; null when the caller pages by cursor.
function numbered(page,limit,read){
 if(page===null)return null;
 const paging=pageAt(page,read({limit:1,count:true}).total??0,limit);
 return {...read({limit,offset:paging.offset}),paging};
}
const wants=(parts,name)=>parts.includes(name);
// The rows a live page asks for: newer than its newest row (at most 100), then the shown rows it names that may still change.
function liveRows(params,read){
 const after=/^(\d{1,15})\.(.{1,200})$/.exec(params.get('after')??'');
 const ids=[...new Set((params.get('ids')??'').split(',').filter(id=>/^[^\s,]{1,200}$/.test(id)))].slice(0,50);
 const newer=read({after:after?{startedAt:Number(after[1]),id:after[2]}:null,limit:100});
 const named=ids.length?read({ids,limit:ids.length}):[];
 const seen=new Set(newer.map(row=>row.id));
 return [...newer,...named.filter(row=>!seen.has(row.id))];
}

/**
 * The quota page: everyone's quota and month spend, department defaults, leads, reminders and changes.
 * @param {object} ctx Request context.
 * @param {URLSearchParams} [params] The people filter `dept`, `group`, `person` (filters.mjs): the group, person and
 *  outside lists, their counts and the month total cover only the chosen people.
 * @param {{filter?:ReturnType<typeof filterOf>}} [options] The filter already read from `params`, when the caller has it.
 * @returns {object} Page data, with `filter` (the chosen values) and `choices`.
 */
export function quotaData(ctx,params=new URLSearchParams(),{filter=filterOf(ctx,params)}={}){
 const shared={filter:filter.state,choices:filter.choices};
 // An administrator who also leads a group shares that group's amount out as its lead does (owner 11-29).
 if(manages(ctx.scope)){const data={...adminQuotaData(ctx,filter),...shared};return groupsOf(ctx).headed?{...data,ownGroup:leadQuotaData(ctx,filter)}:data;}
 if(ctx.scope.role==='lead')return {...leadQuotaData(ctx,filter),...shared};
 throw fail('administrator_required',403);
}

// This month's quota data and each person's status, shared by both views.
function monthOf(ctx){
 const db=ctx.records(),owner=ctx.config.roles.owner,month=monthQuotas({org:ctx.org,state:ctx.state,records:db,now:ctx.now,owner});
 const statusOf=account=>quotaStatus({account,owner,...month});
 return {db,...month,statusOf};
}
const personRow=(ctx,account,status,spend,filter)=>{const item=spend.get(account);return {account,name:ctx.names.nameOf(account),department:ctx.names.departmentOf(account),place:filter.placeOf(account).text,...status,giver:status.setBy?ctx.names.nameOf(status.setBy):null,split:{image:item?.imageFen??0,video:item?.videoFen??0}};};
const sumOf=(rows,key)=>rows.reduce((total,row)=>total+(row[key]??0),0);

/**
 * The quota page of the owner and full administrators: each group's monthly amount, what its lead shared out and used,
 * the people outside groups with their own quotas, reminders and the change record.
 * @param {object} ctx Request context.
 * @returns {object} Page data (`view` 'admin').
 */
function adminQuotaData(ctx,filter){
 const {db,spend,statusOf}=monthOf(ctx),place=groupsOf(ctx),pools=groupQuotas(ctx.state);
 const inGroups=new Set([...place.members.values()].flatMap(set=>[...set]));
 // A group stays when it is the chosen group, or holds chosen people; it then lists only them.
 const groups=[...place.groups].filter(([lead])=>!filter.active||filter.group==='lead:'+lead||[...place.members.get(lead)].some(filter.covers)).map(([lead,name])=>{
  const members=[...place.members.get(lead)].filter(account=>filter.group==='lead:'+lead&&!filter.person||filter.covers(account)).map(account=>personRow(ctx,account,statusOf(account),spend,filter)).sort((a,b)=>(a.account===place.heads.get(lead))-(b.account===place.heads.get(lead))||b.usedFen-a.usedFen);
  const pool=pools.get(lead);
  return {lead,name,size:place.members.get(lead).size,leadName:place.leadNameOf(lead)??LEADLESS,poolFen:pool?.fen??null,givenFen:pool?.given??0,usedFen:sumOf(members,'usedFen'),unpriced:sumOf(members,'unpriced'),
   split:members.reduce((total,row)=>({image:total.image+row.split.image,video:total.video+row.split.video}),{image:0,video:0}),
   counts:{near:members.filter(row=>row.kind==='near').length,stop:members.filter(row=>row.kind==='stop').length,unset:members.filter(row=>row.kind==='unset').length},members};
 });
 // People outside every group: listed when they have a quota or spent this month; the rest are offered in the picker.
 const outside=ctx.names.members.filter(member=>!member.disabled&&!inGroups.has(member.id));
 const others=outside.filter(member=>filter.covers(member.id)).map(member=>personRow(ctx,member.id,statusOf(member.id),spend,filter)).filter(row=>row.quotaFen!==null||row.usedFen||row.kind==='free').sort((a,b)=>b.usedFen-a.usedFen||a.name.localeCompare(b.name,'zh-CN'));
 const everyone=[...groups.flatMap(group=>group.members),...others];
 const departmentName=new Map(ctx.names.departmentOptions);
 const defaults=ctx.state.prepare('SELECT department,monthly_fen fen,set_by setBy,set_at setAt FROM quota_defaults ORDER BY department').all().map(row=>({...row,fen:Number(row.fen),departmentName:departmentName.get(row.department)??row.department}));
 const assigned=leadAssignments(ctx.state);
 const leads=[...ctx.leads].map(([lead,members])=>({account:lead,name:ctx.names.nameOf(lead),members:members.size,
  departments:[...assigned.filter(item=>item.lead===lead).map(item=>({id:item.department,name:departmentName.get(item.department)??item.department,source:'department'})),
   ...([...members.values()].includes('manager')?[{id:'manager',name:'飞书下属',source:'manager'}]:[]),
   ...([...members.values()].includes('console')?[{id:'console',name:'账号页分进来的人',source:'console'}]:[])]})).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
 const month=[...spend].filter(([account])=>!filter.active||filter.covers(account)).map(([,item])=>item);
 const history=changes(ctx.state,{kinds:['quota','quota-group','quota-department','lead'],limit:40}).map(item=>({at:item.at,actor:item.actor===SYSTEM_ACTOR?null:item.actor,text:changeText(item,ctx.names,departmentName)}));
 return {view:'admin',month:{totalFen:month.reduce((sum,item)=>sum+item.totalFen,0),unpriced:month.reduce((sum,item)=>sum+item.unpriced,0)},
  poolsFen:groups.reduce((sum,group)=>sum+(group.poolFen??0),0),groups,others,
  counts:{near:everyone.filter(row=>row.kind==='near').length,stop:everyone.filter(row=>row.kind==='stop').length,unset:everyone.filter(row=>row.kind==='unset').length},
  outside:outside.filter(member=>!others.some(row=>row.account===member.id)).map(member=>[member.id,member.name||member.username]).sort((a,b)=>a[1].localeCompare(b[1],'zh-CN')),
  departments:ctx.names.departmentOptions,defaults,leads,people:ctx.names.members.filter(member=>!member.disabled).map(member=>[member.id,member.name||member.username]).sort((a,b)=>a[1].localeCompare(b[1],'zh-CN')),
  notices:recentNotices(ctx.state,{limit:30}),history,enforced:ctx.config.quotaEnforced,today:{totalFen:[...mediaByAccount(db,{from:dayStart(ctx.now),to:ctx.now+1})].filter(([account])=>!filter.active||filter.covers(account)).map(([,item])=>item).reduce((sum,item)=>sum+item.imageFen+item.videoFen,0)}};
}

/**
 * The quota page of a lead: their group's monthly amount and each person's share of it, themself included.
 * @param {object} ctx Request context.
 * @returns {object} Page data (`view` 'lead').
 */
function leadQuotaData(ctx,filter){
 // `lead` is the group the viewer leads, named by the account it started from (after a takeover, someone else's).
 const {statusOf,spend}=monthOf(ctx),place=groupsOf(ctx),lead=place.headed??ctx.me.id,me=ctx.me.id,pool=groupQuotas(ctx.state).get(lead);
 // The owner and full administrators are not a lead's to allocate, even when the organization puts them in the group.
 const mine=account=>account!==ctx.config.roles.owner&&!ctx.config.roles.admins.includes(account);
 const all=[...(place.members.get(lead)??[me])].filter(mine);
 const rows=all.filter(filter.covers).map(account=>({...personRow(ctx,account,statusOf(account),spend,filter),editable:true})).sort((a,b)=>(a.account===me)-(b.account===me)||b.usedFen-a.usedFen||a.name.localeCompare(b.name,'zh-CN'));
 return {view:'lead',lead,head:me,name:place.groups.get(lead)??ctx.names.nameOf(lead)+'组',poolFen:pool?.fen??null,givenFen:pool?.given??0,usedFen:sumOf(rows,'usedFen'),unpriced:sumOf(rows,'unpriced'),rows,enforced:ctx.config.quotaEnforced};
}

function changeText(item,names,departmentName){
 const amount=value=>value?.fen===undefined||value?.fen===null?'不限':'¥'+(value.fen/100).toLocaleString('en-US');
 const yuanOf=fen=>'¥'+(fen/100).toLocaleString('en-US');
 // A share given back when a group change was undone (owner 11-30), with what the group's amount could not cover.
 if(item.kind==='quota'&&item.actor===SYSTEM_ACTOR&&item.after?.restored!==undefined)return `${names.nameOf(item.subject)} 回到原组，${item.after.missing?`额度只恢复了 ${yuanOf(item.after.fen)}，差 ${yuanOf(item.after.missing)}`:`额度恢复 ${yuanOf(item.after.fen)}`}`;
 if(item.kind==='quota'&&item.actor===SYSTEM_ACTOR&&item.before?.group&&!item.after)return `${names.nameOf(item.subject)} 换了组，${names.nameOf(item.before.group)}组分的 ${amount(item.before)} 退回原组`;
 if(item.kind==='quota')return `${names.nameOf(item.subject)} 的本月生成额度：${amount(item.before)} → ${amount(item.after)}${item.after?.group?'（'+names.nameOf(item.after.group)+'组）':''}`;
 if(item.kind==='quota-group')return `${names.nameOf(item.subject)}组的本月额度：${amount(item.before)} → ${amount(item.after)}`;
 if(item.kind==='quota-department')return `部门「${departmentName.get(item.subject)??item.subject}」每人额度：${amount(item.before)} → ${amount(item.after)}`;
 if(item.kind==='lead'){const dep=item.after?.department??item.before?.department;return `${names.nameOf(item.subject)} ${item.after?'开始':'不再'}看「${departmentName.get(dep)??dep}」的人`;}
 return item.kind;
}

/**
 * The connector call record, by the same rule as usage (owner decision 11-27): the owner and full administrators see
 * everyone's calls, a lead also sees the members under them, everyone else only their own.
 * @param {object} ctx Request context.
 * @param {URLSearchParams} params Query, see `callQuery`.
 * @param {{page?:number|null}} [options] A numbered page for the console page (null: by `cursor`).
 * @returns {{items:object[],next:string|null,paging?:{number:number,pages:number,offset:number},filters:object,connected:boolean,people:Array<[string,string]>|null}} One page, where it sits among the pages when numbered, filters, whether calls were copied yet, and who the viewer may pick.
 */
export function callsData(ctx,params,{page=null}={}){
 const filters=callQuery(params,ctx.now);
 if(filters.who&&!canSee(ctx.scope,filters.who))throw fail('forbidden',403);
 const db=ctx.records(),accounts=accountFilter(ctx.scope,filters.who);
 // A person who sees only themself gets no picker.
 const people=ctx.scope.role==='member'?null:ctx.names.members.filter(member=>!member.disabled&&canSee(ctx.scope,member.id)).map(member=>[member.id,member.name||member.username]).sort((a,b)=>a[1].localeCompare(b[1],'zh-CN'));
 // The console page asks for a numbered page (`page`, from 1); Muse and the API keep the cursor.
 if(page!==null){
  const {total}=listCalls(db,{...filters,accounts,cursor:null,limit:1,count:true}),paging=pageAt(page,total,filters.limit);
  return {...listCalls(db,{...filters,accounts,cursor:null,offset:paging.offset}),paging,filters,connected:callsConnected(db),people};
 }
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
