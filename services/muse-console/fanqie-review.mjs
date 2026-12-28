/** Team-facing observations use the same authenticated, exam-filtered projection on the web and in MCP. */
import {boardList} from './fanqie-board.mjs';
import {fields,label,platformId,reject} from './fanqie-catalog-rules.mjs';
import {normalizeBookQuery} from './fanqie-aliases.mjs';
import {adxDay} from './fanqie-date.mjs';
import {savedLeads} from './fanqie-leads.mjs';

const day=value=>new Date(value+28_800_000).toISOString().slice(0,10);
const types=['oldLive','pair','history','benchmark'];
const states=['pending','recheck','closed'];
const reasons={
 low_readers:'复查在读是否回升至 1 万',overadapted:'逐剧复核改编空间',unlisted:'核对版权中心现状',
 seasons:'逐季核对实际制作形式',mixed:'拆分原始排除依据',
};
const invalid=()=>reject('invalid_lead_query','请核对线索类型、日期、状态和分页。');

function readOptions(args){
 fields(args,['scope','leadType','reviewState','q','bookId','offset','limit','fromDate','toDate']);
 const {scope,leadType,reviewState,q,bookId,offset=0,limit=100,fromDate,toDate=fromDate}=args;
 if(scope!=='leads'||(leadType!==undefined&&!types.includes(leadType))||
  (reviewState!==undefined&&!states.includes(reviewState))||
  !Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset<0||
  (fromDate!==undefined||toDate!==undefined)&&(!adxDay(fromDate)||!adxDay(toDate)||fromDate>toDate))invalid();
 if(bookId!==undefined)platformId(bookId);
 const query=q===undefined||q===''?'':normalizeBookQuery(label(q,200));
 if(q!==undefined&&q!==''&&!query)invalid();
 return {leadType,reviewState,query,bookId,offset,limit,fromDate,toDate};
}

function missing(row){
 const incomplete=[];
 if(row.observedOn===null)incomplete.push('原始日期待核');
 if(row.leadType==='oldLive'){
  if(row.favorites===null)incomplete.push('收藏原数待核');
  incomplete.push('核实版权及挑选次数','核齐同书号剧版','核实未做 AI');
 }else if(row.leadType==='pair'){
  incomplete.push('核实双方版权与题材','补充人物和情节出处');
 }else if(row.leadType==='benchmark'){
  incomplete.push('核实版权','补齐市场成绩依据');
 }else incomplete.push(reasons[row.reasonCode]);
 return incomplete;
}

// Reuse archive suggestions already allowed through the ranking (including its supplemental anchors).
// Never expose the raw editorial index. An unresolved entry never changes a reserve or ranking.
function archivedPairs(ctx,rows) {
 if(!ctx.fanqieArchive)return;
 const seen=new Set(rows.filter(x=>x.leadType==='pair').map(x=>x.bookId+'/'+x.candidateId));
 const anchors=[];
 let offset=0;
 do{
  const page=boardList(ctx,{scope:'all',offset,limit:500},offset===0?anchors:undefined);
  anchors.push(...page.items);
  offset+=page.items.length;
  if(!page.items.length||offset>=page.total)break;
 }while(true);
 for(const anchor of anchors)for(const pair of anchor.candidateLeads??[]){
  const key=anchor.bookId+'/'+pair.candidateId;
  if(pair.submitted||seen.has(key)||!pair.candidate?.title)continue;
  seen.add(key);
  rows.push({leadType:'pair',bookId:anchor.bookId,title:anchor.title,author:anchor.author??null,
   candidateId:pair.candidateId,candidateTitle:pair.candidate.title,candidateAuthor:pair.candidate.author??null,
   source:pair.source||'历史选材书单',observedOn:pair.recommendedDate??null,recordedAt:pair.recommendedAt,
   same:pair.same,difference:pair.difference,hook:pair.hook,reviewState:'pending',archived:true});
 }
}

// Compare each fact with its own time. An editor must reconfirm selection after a change.
function reviewChanges(ctx){
 const book=ctx.state.prepare('SELECT data FROM fanqie_books WHERE book_id=?');
 // Acceptance time alone is not market evidence. A late historical import cannot
 // trigger a new review for an observation that already covered that day.
 const editions=ctx.state.prepare("SELECT snapshot FROM fanqie_edition_versions WHERE book_id=? AND at<=? AND origin<>'archive' ORDER BY revision DESC LIMIT 1");
 return row=>{
  if(row.leadType!=='history')return {};
  const live=book.get(row.bookId);
  const facts=live?JSON.parse(live.data):ctx.fanqiePendingBook?.(row.bookId)??ctx.fanqieArchivedBook?.(row.bookId);
  if(facts&&!ctx.fanqieVisible(facts))return {};
  const newer=at=>Number.isSafeInteger(at)&&at>0&&at<=ctx.now&&
   (row.observedOn ? day(at)>row.observedOn||day(at)===row.observedOn&&at>row.recordedAt : at>row.recordedAt);
  if(row.reasonCode==='low_readers'){
   const at=facts?.fieldDates?.readers??facts?.readersAt;
   if(newer(at)&&Number.isSafeInteger(facts.readers)){
    return {latestReaders:facts.readers,latestOn:day(at),...(facts.readers>=10000&&{recheckReason:'在读已回升至 1 万及以上'})};
   }
  }else if(row.reasonCode==='unlisted'){
   const at=facts?.fieldDates?.listed;
   if(newer(at)&&Number.isSafeInteger(facts.listed))return {latestListed:facts.listed,latestOn:day(at),
    ...(facts.listed>0&&{recheckReason:'版权中心已记录上架作品'})};
  }else if(!ctx.hasExam&&['overadapted','seasons'].includes(row.reasonCode)){
   const raw=editions.get(row.bookId,ctx.now)?.snapshot;
   if(!raw)return {};
   const snapshot=JSON.parse(raw);
   const at=Math.max(0,...[snapshot.checkedAt,...(snapshot.items??[]).map(item=>item.observedAt)]
    .filter(time=>Number.isSafeInteger(time)&&time>0&&time<=ctx.now));
   if(newer(at))return {latestOn:day(at),recheckReason:'剧版资料有更新'};
  }
  return {};
 };
}

function detail(row,changes,hasExam){
 const {snapshot,...visible}=row;
 // When an exam is active, use the same minimal projection as the published pair columns.
 if(hasExam)for(const key of ['source','reason','same','difference','hook','reviewNote'])delete visible[key];
 const latest=row.reviewState==='closed'?{}:changes(row);
 return {...visible,...latest,reviewState:latest.recheckReason?'recheck':row.reviewState,ranked:false,
  eligible:false,reviewOnly:true,missing:row.reviewState==='closed'?[]:missing(row)};
}

/**
 * Fetch the review queue, independently of admission, terminal exclusions, or confirmed comparisons.
 * @param {object} ctx Authenticated context produced by fanqieView.
 * @param {object} args Optional type, state, source-day range, book, search phrase and pagination.
 * @returns {object} Per-category facet counts and total after permission filtering, prior to pagination.
 */
export function reviewPage(ctx,args){
 const {leadType,reviewState,query,bookId,offset,limit,fromDate,toDate}=readOptions(args);
 const rows=savedLeads(ctx,ctx.now);
 archivedPairs(ctx,rows);
 const changes=reviewChanges(ctx), counts=Object.fromEntries(types.map(t=>[t,0])), items=[];
 for(const row of rows){
  if(bookId!==undefined&&bookId!==row.bookId&&bookId!==row.candidateId)continue;
  if(fromDate!==undefined&&(!row.observedOn||row.observedOn<fromDate||row.observedOn>toDate))continue;
  if(query&&![row.title,row.bookId,row.author,row.dramaTitle,row.dramaId,row.candidateTitle,row.candidateId,row.candidateAuthor]
     .some(s=>s&&normalizeBookQuery(s).includes(query)))continue;
  const item=detail(row,changes,ctx.hasExam);
  if(reviewState!==undefined&&item.reviewState!==reviewState)continue;
  counts[item.leadType]++;
  if(leadType===undefined||item.leadType===leadType)items.push(item);
 }
 const priority={recheck:0,pending:1,closed:2};
 items.sort((a,b)=>priority[a.reviewState]-priority[b.reviewState]||
   (b.observedOn??'').localeCompare(a.observedOn??'')||(b.recordedAt??0)-(a.recordedAt??0)||
   a.bookId.localeCompare(b.bookId)||(a.candidateId??'').localeCompare(b.candidateId??'')||
   (a.reasonCode??'').localeCompare(b.reasonCode??'')||a.leadType.localeCompare(b.leadType));
 return {view:'leads',ranked:false,counts,total:items.length,offset,limit,items:items.slice(offset,offset+limit)};
}
