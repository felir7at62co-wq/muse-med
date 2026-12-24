/**
 * The JSON twins of the console pages: one answer per route under `/console/api/`, shaped from the same page data the
 * HTML pages use, so a person's agent sees exactly what that person sees in the browser.
 *
 * Muse's read abilities (muse-abilities.mjs) answer from this map wherever a twin exists, so a page and the ability named
 * after it cannot drift apart. `muse-abilities.test.mjs` reads the answer names out of this file and fails when a new one
 * has no row in its route table.
 *
 * Every answer applies the viewer's own scope through the page data function or the rule stated beside it; none widens a
 * permission. Answers carry metadata, names and figures; never conversation content, keys or tokens. One rule applies here
 * and not on the pages: a script of the 对照考试名单 (exams.mjs) keeps its row but carries `exam`, the entry's sentence,
 * instead of its text.
 */
import {wordCount} from './words.mjs';
import {usageData,personData,recordsData,recordsSpend,generationsData,callsData,routeHealth,ledgerUsageData} from './pagedata.mjs';
import {quotaPeople,quotaQuery,filterQuotaPeople,walletWords} from './quota-people.mjs';
import {manages,canSee} from './access.mjs';
import {listScripts,scriptStats,getScript,getEpisodes,libraryFilters,lineageReader,unconfirmedFinal,statusNote,versionsAfterFinal} from './scripts.mjs';
import {tagsOf as scriptTagsOf,choicesOf,tagLog,audienceName} from './script-origins.mjs';
import {candidatesOf,LINES} from './candidates.mjs';
import {countScripts} from './scripts-count.mjs';
import {categoryId} from './categories.mjs';
import {serviceStates} from './status.mjs';
import {serviceStatusData} from './service-status.mjs';
import {groupsOf,groupOfReader,rightsOf,projectScope,factsReader,visibleRows,visibleLog,tagsOf,dramaTasksReader,startedReader,guideReader} from './taskdata.mjs';
import {STAGES} from './tasks.mjs';
import {filterOf} from './filters.mjs';
import {listReleases,apiFilter} from './releases.mjs';
import {assetCardsOf} from './asset-cards.mjs';
import {whoFor,releaseWho} from './who.mjs';
import {heldFor} from './exams.mjs';
import {exactMicros,MICROS_PER_YUAN} from './generations.mjs';

const fail=(code,status)=>Object.assign(Error(code),{status});

// The 用量 answer from the money ledger: wallet figures per row, and for the opened row the money by service, model, Bot and day (fen).
const ledgerAnswer=({range,span,data})=>({range,from:span.from,to:span.to,error:data.error,
 rows:data.rows.map(row=>({id:row.id,kind:row.kind,label:row.label,account:row.account??null,wallet:row.wallet})),
 focus:data.focus?{id:data.focus.id,kind:data.focus.kind,label:data.focus.label,wallet:data.focus.wallet}:null,
 services:data.services,models:data.models,bots:data.bots,days:data.days,chatTokens:data.tokens?.total??null,partialUnits:!!data.partial});

// A CSV cell as spreadsheets read it: a leading formula character is made literal, and quotes and line breaks are kept
// inside one quoted cell.
const csvCell=value=>{let cell=String(value??'');if(/^[=+\-@\t\r]/.test(cell))cell="'"+cell;return /[",\n]/.test(cell)?'"'+cell.replace(/"/g,'""')+'"':cell;};

/** The export's header row, as the records page writes it. */
export const RECORDS_CSV_HEADER=['时间','人','部门','模型','线路','状态','HTTP','输入','缓存命中','输出','耗时秒'].join(',');

/**
 * One exported request as a CSV line, without its line break: no conversation content, only what the records page shows.
 * @param {object} ctx Request context with `names`.
 * @param {{started_at:number,account_id:string,model:string,provider:string,failed:boolean,outcome:string,http_status:number|null,input_tokens:number|null,cache_read_tokens:number|null,output_tokens:number|null,finished_at:number|null}} row Exported row.
 * @returns {string} The line.
 */
export const recordsCsvLine=(ctx,row)=>[new Date(row.started_at).toISOString(),ctx.names.nameOf(row.account_id),ctx.names.departmentOf(row.account_id),row.model,row.provider,row.failed?'失败':row.outcome,row.http_status,row.input_tokens,row.cache_read_tokens,row.output_tokens,row.finished_at?((row.finished_at-row.started_at)/1000).toFixed(1):''].map(csvCell).join(',');

/** The header row of the image and video export: one generation job per line. */
export const JOBS_CSV_HEADER=['时间','人','部门','项目','集','种类','模型','线路','状态','花费（元）','价格'].join(',');
const JOB_LABEL={queued:'排队',running:'进行中',done:'成功',failed:'失败',canceled:'取消',uncertain:'结果不明'};
const JOB_KIND={image:'图片',video:'视频',upscale:'画质提升',erase:'字幕擦除'};
const jobPrice=row=>row.cost_fen===null||row.cost_fen===undefined||row.cost_state==='unpriced'?'未定价':row.cost_state==='exact'?'实价':'估价';
// Yuan as text: four decimals for an amount settled at 剧变's own charge, two for a whole-fen cost.
const jobYuan=row=>{const micros=exactMicros(row);return micros===null?(row.cost_fen/100).toFixed(2):(micros/MICROS_PER_YUAN).toFixed(4);};

/**
 * One exported generation job as a CSV line: who, which project, model, state and money; never the prompt.
 * @param {object} ctx Request context with `names`.
 * @param {object} row Job row of `listJobs`.
 * @returns {string} The line.
 */
export const jobsCsvLine=(ctx,row)=>[new Date(row.started_at).toISOString(),ctx.names.nameOf(row.account_id),ctx.names.departmentOf(row.account_id),row.project,row.episode,JOB_KIND[row.kind]??row.kind,row.model,row.provider,
 JOB_LABEL[row.status]??row.status,jobPrice(row)==='未定价'?'':jobYuan(row),jobPrice(row)].map(csvCell).join(',');

/**
 * Generation jobs as the records page exports them (image or video tab).
 * @param {object} ctx Request context with `names`.
 * @param {object[]} rows Job rows.
 * @returns {{lines:string[],count:number}} The header and one line per job.
 */
export const jobsCsv=(ctx,rows)=>({lines:[JOBS_CSV_HEADER].concat(rows.map(row=>jobsCsvLine(ctx,row))),count:rows.length});

/**
 * Model requests as the records page exports them: one row per request, no conversation content.
 * @param {object} ctx Request context with `names`.
 * @param {object[]} rows Exported rows.
 * @returns {{lines:string[],count:number}} The header and one line per row, and how many rows it holds.
 */
export const recordsCsv=(ctx,rows)=>({lines:[RECORDS_CSV_HEADER].concat(rows.map(row=>recordsCsvLine(ctx,row))),count:rows.length});
// A drama's claim with its claimant's name, so Muse can say who is doing it.
export const named=(ctx,claim)=>claim?{...claim,name:ctx.names.nameOf(claim.account)}:null;

/**
 * Who holds each drama, as the JSON answers say it (owner 12-03): the group it is held for and its name, who selected it
 * and when, 「人名 · Bot名」 as the library shows it (`who`; the name alone when the person clicked 我来做 themselves),
 * the drama's live task rows (null for a row the viewer does not see), whether one has started, what it needs next
 * (`nextStep`) and how many episodes have a video (`progress`), as `guideReader` reads them for the library row.
 * Muse requests only the library identity with detachedClaim and never consults the task table.
 * @param {object} ctx Request context.
 * @returns {(id:number,claim:{account:string,at:number,group:string|null,bot?:string|null}|null)=>{group:string|null,groupName:string|null,account:string,name:string,bot:string|null,who:string,at:number,tasks?:Array<number|null>,started?:boolean,nextStep?:{key:string,label:string,task:number|null}|null,progress?:{done:number,total:number|null}|null}|null} Hold by script.
 */
export function holdReader(ctx){
 const place=groupsOf(ctx),groupOf=groupOfReader(place),who=whoFor(ctx);
 const identity=claim=>{
  const group=claim.group??groupOf(claim.account),bot=claim.bot??null;
  return {group:claim.group,groupName:group?place.groups.get(group)??null:null,account:claim.account,name:ctx.names.nameOf(claim.account),bot,who:who.of({account:claim.account,bot}),at:claim.at};
 };
 if(ctx.detachedClaim===true)return (_id,claim)=>claim?identity(claim):null;
 const rights=rightsOf(ctx,place),tasksOf=dramaTasksReader(ctx),guideOf=guideReader(ctx);
 let started=null;
 return (id,claim)=>{
  if(!claim)return null;
  const live=tasksOf(id);
  return {...identity(claim),
   tasks:live.map(task=>rights.sees(task)?task.id:null),started:live.some(task=>(started??=startedReader(ctx))(task)),...guideOf(live,rights.sees)};
 };
}

function job(row,names){
 const priced=row.cost_fen!==null&&row.cost_fen!==undefined&&row.cost_state!=='unpriced',micros=exactMicros(row);
 return {id:row.id,startedAt:row.started_at,account:row.account_id,name:names.nameOf(row.account_id),department:names.departmentOf(row.account_id),kind:row.kind,provider:row.provider,model:row.model,state:row.status,
  project:row.project??null,episode:row.episode??null,purpose:row.purpose??null,prompt:row.prompt_preview??'',fen:priced?Number(row.cost_fen):null,costState:priced?(row.cost_state==='exact'?'exact':'estimated'):'unpriced',
  ...micros===null?{}:{micros},errorKind:row.error_kind??null,durationMs:row.finished_at?Number(row.finished_at)-Number(row.started_at):null};
}

function record(row,names){
 return {id:row.id,startedAt:row.started_at,account:row.account_id,name:names.nameOf(row.account_id),department:names.departmentOf(row.account_id),provider:row.provider,model:row.model,
  state:row.failed?'failed':row.outcome,httpStatus:row.http_status??null,inputTokens:row.input_tokens??null,cacheReadTokens:row.cache_read_tokens??null,outputTokens:row.output_tokens??null,
  durationMs:row.finished_at===null||row.finished_at===undefined?null:Number(row.finished_at)-Number(row.started_at),yuan:null};
}

// What `total` of the script list counts, in the words the list's readers get (`scripts.count` gives the numbers behind it).
const SCRIPTS_SCOPE='口径：每部剧一行，归档的剧不列（搜索 q 或按编号找时才出来）；剧壳、剧变正版下面的转写折在正版里，不单列（按「我交过的」或组筛选时才列）；shelf=library 不含储备栏里没人编辑过的稿，shelf=reserve 只有它们。各口径的数和按剧本库目录对账用 scripts.count。';

/**
 * One answer per route name, taking the request context (`ctx.params` holds the query).
 *
 * Each function returns the answer's own fields; `answerApi` adds the version and time to every response.
 */
export const answers={
 'connector-calls'(ctx){
  if(!ctx.sources?.connectors)throw fail('not_found',404);
  const data=callsData(ctx,ctx.params);
  return {items:data.items.map(({account,...item})=>({...item,who:{account,name:ctx.names.nameOf(account)}})),next:data.next,window:{from:new Date(data.filters.from).toISOString(),to:new Date(data.filters.to).toISOString()}};
 },
 // The request-record figures that installed Muse clients read (totals, series, people, models), unchanged, with the money
 // ledger's figures that the 用量 pages show under `ledger` (usage-data.mjs); a console without the ledger answers no `ledger`.
 async usage(ctx){
  const records=usageData(ctx,ctx.params);
  if(!ctx.gateway?.credit)return records;
  return {...records,ledger:ledgerAnswer(await ledgerUsageData(ctx,ctx.params))};
 },
 async person(ctx){
  const records=personData(ctx,ctx.params);
  if(!ctx.gateway?.credit)return records;
  const id=ctx.params.get('id')||ctx.me.id;
  if(!canSee(ctx.scope,id))throw fail('not_allowed',403);
  return {...records,ledger:ledgerAnswer(await ledgerUsageData(ctx,ctx.params,{account:id}))};
 },
 // 语言 also answers `spend`, the chat money of the same people and range from the ledger (`fen` null when it was not read).
 async records(ctx){
  const wanted=Number(ctx.params.get('limit')??50),limit=Number.isInteger(wanted)&&wanted>=1&&wanted<=200?wanted:50;
  const data=recordsData(ctx,ctx.params,{limit});
  if(data.filters.kind!=='language')return {kind:data.filters.kind,range:data.filters.range,filter:data.filter.state,rows:data.rows.map(row=>job(row,ctx.names)),next:data.next?data.next.startedAt+'.'+data.next.id:null,totals:data.totals,exportedAt:data.exportedAt};
  const spend=await recordsSpend(ctx,ctx.params);
  return {kind:'language',range:data.filters.range,filter:data.filter.state,rows:data.rows.map(row=>record(row,ctx.names)),next:data.next?data.next.startedAt+'.'+data.next.id:null,
   spend:{chatFen:spend.fen,heldFen:spend.held,unpriced:spend.unpriced,error:spend.error},priceVersion:data.priceVersion,estimated:true,exportedAt:data.exportedAt};
 },
 generations:ctx=>generationsData(ctx,ctx.params),
 'service-status':ctx=>serviceStatusData(ctx),
 // The 额度管理 page's people (quota-people.mjs), in the viewer's ledger scope: 额度 is the money each wallet received,
 // `state` and `label` are the page's words, and `mode` says whether the gateway stops a person whose money is spent.
 async quota(ctx){
  if(ctx.scope.role==='member')throw fail('administrator_required',403);
  if(!ctx.gateway?.credit)throw fail('ledger_unavailable',502);
  const data=await quotaPeople({read:path=>ctx.gateway.credit(ctx.viewer.session,path),names:ctx.names});
  if(data.error)throw fail('ledger_unavailable',502);
  const view=filterQuotaPeople(data.rows,quotaQuery(ctx.params));
  return {mode:data.mode,counts:{people:view.total,attention:view.attention,unallocated:view.unallocated},
   people:view.rows.map(row=>({account:row.account,name:row.label,department:row.department,group:row.team,leftFen:row.wallet?.left??null,heldFen:row.wallet?.held??null,
    receivedFen:row.wallet?.received??null,state:row.state,label:walletWords(row.state,data.mode)[1]})),
   pools:data.pools.map(pool=>({id:pool.id,name:pool.label,leftFen:pool.left}))};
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
  // `who` picks 没人做, 我们组的 or 商务购本. Without `shelf` the list holds both shelves, so a Bot also finds a transcription
  // nobody has edited yet.
  const tab=ctx.params.get('who'),holdOf=holdReader(ctx),shelf=['library','reserve'].includes(ctx.params.get('shelf'))?ctx.params.get('shelf'):undefined;
  const listing=listScripts(ctx.state,{shelf,status,mine:ctx.params.get('mine')==='1'?ctx.me.id:undefined,free:tab==='free',groups:tab==='ours'?groupsOf(ctx).mine:undefined,sourceClass:tab==='purchase'?'purchase':undefined,q:ctx.params.get('q')?.slice(0,100)||undefined,sort:ctx.params.get('sort')??'finished',cursor:ctx.params.get('cursor')??undefined,limit:/^\d{1,3}$/.test(ctx.params.get('limit')??'')?Number(ctx.params.get('limit')):undefined,...libraryFilters(ctx.params,ctx.segments??null)});
  // `who` is who saved the current version, 「人名 · Bot名」 as the pages show it (who.mjs). A drama under exam stays
  // listed with `exam`, so Muse knows it exists and why it cannot be fetched.
  const who=whoFor(ctx),held=heldFor(ctx);
  const rows=listing.rows.map(({script_key,source_ref,origin_json,submitted_account,submitted_bot,claim,final_by,...row})=>({...row,...unconfirmedFinal({...row,final_by})?{final_unconfirmed:true}:{},...versionsAfterFinal(row)>0?{versions_after_final:versionsAfterFinal(row)}:{},...statusNote({...row,final_by})===null?{}:{status_note:statusNote({...row,final_by})},who:who.version({...row,account:submitted_account,bot:submitted_bot}),hold:holdOf(row.id,claim),
   ...held(row.id)===null?{}:{exam:held(row.id)}}));
  // `brief` keeps what picks a script out of the list: which one it is, how far it is, and who has it (the rest is in scripts.read).
  const brief=({id,title,kind,episodes,state,status,reserve,hold,exam})=>({id,title,kind,episodes,state,status,reserve,hold:hold===null?null:{groupName:hold.groupName,who:hold.who},...exam===undefined?{}:{exam}});
  return {stats:scriptStats(ctx.state,{shelf}),total:listing.total,scope:SCRIPTS_SCOPE,rows:ctx.params.get('brief')==='1'?rows.map(brief):rows,next:listing.next};
 },
 // 剧本库 totals under each way of counting, and the library lined up with the 剧本库 folder (scripts-count.mjs).
 'scripts/count'(ctx){
  if(!ctx.readsScripts)throw fail('forbidden',403);
  return countScripts(ctx.state,{library:ctx.library??null});
 },
 tasks(ctx){
  const place=groupsOf(ctx),rights=rightsOf(ctx,place),tags=tagsOf(ctx.state),tagName=id=>id?tags.byId.get(id)?.name??null:null;
  // The page's people filter (filters.mjs): `dept`, `group` (or a lead's account, as older links name it) and `person`.
  const filter=filterOf(ctx,ctx.params);
  const rows=visibleRows(ctx,{rights,facts:factsReader(ctx)}).filter(row=>filter.coversTask(row.task));
  // A member gets their own group; the whole company's groups and rosters are the administrators' list.
  const groups=[...place.groups].filter(([lead])=>manages(ctx.scope)||place.mine.has(lead)).map(([lead,name])=>({lead,name,members:[...place.members.get(lead)??[]]}));
  // The names of the people on these rows and groups whom this account may already see (access.mjs `canSee`): an
  // administrator everyone, a lead their group, a member themself. The Muse app groups its 组里 page by them.
  const people=new Set([...rows.flatMap(({task})=>[task.editor,...(task.gens??[]),task.asset,task.group]),...groups.flatMap(group=>[group.lead,...group.members])]);
  const names=Object.fromEntries([...people].filter(id=>typeof id==='string'&&id!==''&&canSee(ctx.scope,id)).sort().map(id=>[id,ctx.names.nameOf(id)]));
  return {filter:filter.state,groups,names,tags:Object.fromEntries(Object.entries(tags.sets).map(([set,list])=>[set,list.map(({id,name,color})=>({id,name,color}))])),
   rows:rows.map(({task,stage,facts,canAssign})=>({id:task.id,title:task.title,rename:task.rename,note:task.note,novel:task.novel,episodes:task.episodes,editor:task.editor,gens:task.gens,asset:task.asset,group:task.group,week:task.week,start:task.start,due:task.due,canEdit:canAssign,
    style:tagName(task.style),rights:task.rights.map(tagName).filter(Boolean),sheet:tagName(task.sheet),script:task.script,project:facts.projectName,delivered:task.delivered,stage:{name:STAGES[stage.i],...stage.total?{done:stage.done??0,total:stage.total}:{}},version:task.version}))};
 },
 'tasks/history'(ctx){
  const place=groupsOf(ctx),rights=rightsOf(ctx,place),task=/^\d{1,9}$/.test(ctx.params.get('task')??'')?Number(ctx.params.get('task')):null;
  const {entries}=visibleLog(ctx,{rights,rf:task??(ctx.params.get('tags')==='1'?'tags':''),peek:null});
  // `batches` is what `tasks.undo` and `tasks.restore` take: one entry may cover several saves.
  return {entries:entries.map(entry=>({at:entry.at,who:entry.via==='system'?null:entry.actor,via:entry.via,task:entry.task,set:entry.set,note:entry.note,undone:entry.undone,batches:entry.batches,
   canUndo:entry.canUndo,changes:entry.changes.map(change=>({kind:change.kind,field:change.field,before:change.before,after:change.after}))}))};
 },
 // 选题数据包: the newest candidate list on or before `day`, one line or all three; built at 08:30 Beijing (candidates.mjs).
 // `query` (part of the title) and `work` (the data station's work number, or a library script id on line C) keep only the
 // matching rows, so one drama can be looked up without reading all three lists; `filter` says what was asked and how many
 // rows of how many matched, and is null when nothing was asked.
 'tasks/candidates'(ctx){
  const day=/^\d{4}-\d{2}-\d{2}$/.test(ctx.params.get('day')??'')?ctx.params.get('day'):undefined,line=Object.hasOwn(LINES,ctx.params.get('line')??'')?ctx.params.get('line'):undefined;
  const query=(ctx.params.get('query')??'').trim().slice(0,100),work=(ctx.params.get('work')??'').trim().slice(0,100);
  // 风格 (owner 12-07): the data board's 大类, by id or by the name Muse writes; `unset` keeps the rows with none.
  const asked_category=(ctx.params.get('category')??'').trim(),category=asked_category===''?undefined:asked_category==='unset'?'unset':categoryId(asked_category)??undefined;
  if(asked_category!==''&&category===undefined)throw fail('invalid_category',400);
  const list=candidatesOf(ctx.state,{day,line,production:ctx.production??null});
  const folded=text=>String(text).normalize('NFKC').toLowerCase();
  const wanted=row=>(query===''||folded(row.title).includes(folded(query)))
   &&(work===''||[row.workId,row.scriptId,row.key].some(id=>id!==undefined&&id!==null&&String(id)===work));
  const asked=query!==''||work!==''||category!==undefined;
  const all=Object.values(list.lines).reduce((total,rows)=>total+rows.length,0);
  const styled=category===undefined?list.lines:candidatesOf(ctx.state,{day,line,category,production:ctx.production??null}).lines;
  const kept=Object.fromEntries(Object.entries(styled).map(([id,rows])=>[id,asked?rows.filter(wanted):rows]));
  const matched=Object.values(kept).reduce((total,rows)=>total+rows.length,0);
  // The common 受众 (`groups`, main ones first in the file), so a reader never needs the file: `audience_segment` is the
  // 受众 text, or `undecided`; a list built before 11-30 named groups by id (甲), which reads as its name.
  const segments=ctx.segments?{undecided:ctx.segments.undecided,groups:ctx.segments.segments.map(({name,main})=>({name,main}))}:null;
  return {...list,segments,filter:asked?{query:query||null,work:work||null,category:category??null,matched,of:all}:null,lines:Object.fromEntries(Object.entries(kept).map(([id,rows])=>[id,rows.map(row=>({...row,audience_segment:audienceName(ctx.segments??null,row.audience_segment),taken:row.taken&&{...row.taken,name:ctx.names.nameOf(row.taken.by)}}))]))};
 },
 // The account's own release rows (all accounts' with `all=1`, for the owner and full administrators), oldest first;
 // `next` is the `since` of the following page. `POST` of the same route appends (api.mjs).
 releases(ctx){
  const found=listReleases(ctx.state,apiFilter(ctx.params,{account:ctx.me.id,manager:manages(ctx.scope)}));
  // `who` names the sender as the page does: 「人名 · Bot名」 for a Bot (who.mjs).
  return {...found,rows:found.rows.map(row=>({...row,who:releaseWho(ctx.names.nameOf,row)}))};
 },
 // One drama's asset cards the account may see (`p` is the drama title), as the Host last sent them; `POST` keeps one (api.mjs).
 'asset-cards':ctx=>({cards:assetCardsOf(ctx.state,{project:String(ctx.params.get('p')??'').trim().slice(0,100),scope:projectScope(ctx)})}),
 'records/csv'(ctx){
  // The export's own metadata, for `records.save`: how many rows and what window, never the rows themselves, which
  // reach the file the page's CSV route streams rather than a model.
  const data=recordsData(ctx,ctx.params,{limit:10_000});
  const jobs=data.filters.kind!=='language';
  return {kind:data.filters.kind,range:data.filters.range,fileName:jobs?`muse-records-${data.filters.kind}.csv`:'muse-records.csv',rows:data.rows.length,columns:(jobs?JOBS_CSV_HEADER:RECORDS_CSV_HEADER).split(',').length,
   exportedAt:data.exportedAt,priceVersion:data.priceVersion};
 },
 script(ctx){
  if(!ctx.readsScripts)throw fail('forbidden',403);
  const id=Number(ctx.params.get('id'));
  const found=Number.isInteger(id)?getScript(ctx.state,id):null;
  if(!found)throw fail('not_found',404);
  const version=/^\d{1,6}$/.test(ctx.params.get('version')??'')?Number(ctx.params.get('version')):null;
  // A script under exam answers its details without any episode: `episodes` is null and `exam` says why.
  const exam=heldFor(ctx)(id);
  const part=exam!==null?null:getEpisodes(ctx.state,id,version,Number(ctx.params.get('from')??0)||0,Math.min(Number(ctx.params.get('count')??20)||20,20));
  // Each episode's 字数 (`words`: letters and digits, no punctuation, the count the production standards use), beside its Chinese characters alone (`han`) and its whole length.
  const episodes=part&&{...part,episodes:part.episodes.map(episode=>({...episode,words:wordCount(episode.content),han:(String(episode.content).match(/\p{Script=Han}/gu)??[]).length}))};
  const {script_key,source_ref,final_by,...script}=found.script;
  const {origin_json,claim,...shown}=script;
  return {script:{...shown,...unconfirmedFinal({...shown,final_by})?{final_unconfirmed:true}:{},...versionsAfterFinal(shown)>0?{versions_after_final:versionsAfterFinal(shown)}:{},...statusNote({...shown,final_by})===null?{}:{status_note:statusNote({...shown,final_by})},hold:holdReader(ctx)(found.script.id,claim)},...exam===null?{}:{exam},versions:found.versions.map(({account,...version})=>({...version,who:whoFor(ctx).version({...version,account})})),related:found.related,children:found.children,originRecord:found.originRecord,lineage:found.lineage,episodes,
   // 来源, 做法 and 上一版 (scripts.mjs `lineageReader`); 上线平台 and 授权 (`choices`) are archived on the pages and still read here.
   madeFrom:lineageReader(ctx.state)(found.script.id),tags:scriptTagsOf(ctx.state,found.script.id),choices:choicesOf(ctx.state,found.script.id),tagLog:tagLog(ctx.state,found.script.id,{limit:20})};
 },
};
