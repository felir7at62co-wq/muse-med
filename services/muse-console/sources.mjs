/**
 * Read adapters for the feedback box, the data station and the computers of an account.
 *
 * Every call goes to an origin the configuration allows (loopback, or the site itself for the data station) and carries the viewer's OWN session cookie, so each
 * service decides what this viewer may see; the console holds no credential. The one exception is the data station on its
 * private Unix socket: there the console names the viewer and role it already resolved, and sends no cookie. Cookies and response bodies are never
 * logged or put into errors. Every failure becomes a `SourceError` (`status` 502 for transport and server faults);
 * `code` and `upstream` say what happened so the page can word it.
 */
import http from 'node:http';
import {adxDay,adxId} from './adx-reads.mjs';
import {CATEGORIES} from './categories.mjs';
import {SHORTDRAMAS_FAILURES,isShortdramasBoard} from './shortdramas.mjs';

import {sourceQuery,stationIpPage} from './fanqie-sources-wire.mjs';
import {join as joinPath} from 'node:path';
import {readAdxSnapshot} from './fanqie-archived-adx.mjs';
import {readCopyrightSnapshot} from './fanqie-archived-copyright.mjs';

const STATUSES=['new','reviewing','planned','resolved','closed'];
const PLATFORMS=['hongguo','lvpaopao','douyin','fanqie','qimao'];
const PERIODS=['day','week','month'];
// 大类 ids are the library's 风格 ids too (categories.mjs), so the station's list is written once here.
const RANK_CATEGORIES=CATEGORIES,RANK_KINDS=['collected','board','douyin-gain','douyin-collected'];
const DAY=/^20\d{2}-\d{2}-\d{2}$/;
// A range of Beijing dates: both ends or neither when `closed`, otherwise either end alone; never backwards.
const rangeOK=(from,to,closed)=>(from===undefined||DAY.test(from))&&(to===undefined||DAY.test(to))&&(!closed||(from===undefined)===(to===undefined))&&!(from&&to&&from>to);
const pageOK=(page,limit)=>Number.isInteger(page)&&page>=1&&page<=100_000&&Number.isInteger(limit)&&limit>=1&&limit<=100;
const VIEWS=['all','active','archived'];

/** Typed failure of a source call. `status` is 502 unless the caller's arguments were wrong (400); a 429 may carry a validated `retryAfter` delay in seconds. */
export class SourceError extends Error{
 /**
  * @param {string} code Stable reason: unreachable, timeout, bad_response, unavailable, signin, forbidden, not_found, conflict, rate_limited, rejected, invalid, incompatible.
  * @param {number} [upstream] HTTP status the service answered, when it answered.
  * @param {string|null} [detail] The service's own error code (`code` of a JSON error answer, lower-case letters and underscores), when it gave one.
  */
 constructor(code,upstream,detail){super(code);this.name='SourceError';this.code=code;this.upstream=upstream??null;this.detail=detail??null;this.status=code==='invalid'?400:502;}
}
const reasonOf=status=>status===401||status===303?'signin':status===403?'forbidden':status===404?'not_found':status===409?'conflict':status===429?'rate_limited':status>=500?'unavailable':'rejected';

/**
 * Build one JSON caller over `fetch`; shared with the connector writer.
 * @param {{origin:string,fetch:typeof fetch,timeoutMs:number,headers?:Record<string,string>}} options Origin, carrier, timeout and fixed extra headers.
 * @returns {(method:string,path:string,init?:{cookie?:string,body?:object,headers?:Record<string,string>,accept?:number[]})=>Promise<unknown>} Resolves the parsed body of a 200 answer (or of a status in `accept`), otherwise throws `SourceError`.
 */
export function jsonCaller({origin,fetch:request,timeoutMs,headers:fixed={}}){
 // `wait` overrides the timeout for one slow call; `bytes` returns the answer's bytes instead of parsing JSON; `reason`
 // keeps the service's own refusal text (`error`, or `reason` for the gateway's `{code, reason}` answers) as `SourceError.reason`, for a service whose wording people should read.
 return async(method,path,{cookie,body,headers={},accept=[200],wait=timeoutMs,bytes=false,reason=false,reasonCode=false}={})=>{
  const init={method,headers:{accept:bytes?'*/*':'application/json',...fixed,...headers,...cookie?{cookie}:{}},signal:AbortSignal.timeout(wait),redirect:'manual'};
  if(body!==undefined){init.body=JSON.stringify(body);init.headers['content-type']='application/json';}
  let response;
  try{response=await request(origin+path,init);}
  catch(error){throw new SourceError(error?.name==='TimeoutError'||error?.name==='AbortError'?'timeout':'unreachable');}
  if(!accept.includes(response.status)){
   // Keep the service's own error code; its text only when the caller asked for it, cleaned and short.
   let detail=null,said=null,sourceReason=null;
   try{
    const text=await response.text(),answer=text.length<=4096?JSON.parse(text):null,code=answer?.code;
    detail=typeof code==='string'&&/^[a-z_]{1,40}$/.test(code)?code:null;
    sourceReason=reasonCode&&typeof answer?.reason==='string'&&/^[a-z][a-z0-9-]{0,39}$/.test(answer.reason)?answer.reason:null;
    const words=reason?[answer?.error,answer?.reason].find(item=>typeof item==='string'):undefined;
    if(words!==undefined)said=words.replace(/[\x00-\x1f\x7f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,200)||null;
   }catch{/* not a JSON error answer: the status says enough */}
   const delay=response.status===429?response.headers?.get?.('retry-after')??null:null;
   const retryAfter=delay!==null&&/^\d+$/.test(delay)&&Number.isSafeInteger(Number(delay))?Number(delay):undefined;
   throw Object.assign(new SourceError(reasonOf(response.status),response.status,detail),said?{reason:said}:{},sourceReason?{sourceReason}:{},retryAfter===undefined?{}:{retryAfter});
  }
  try{return bytes?Buffer.from(await response.arrayBuffer()):await response.json();}
  catch{throw new SourceError('bad_response',200);}
 };
}
/**
 * The Cookie header for one session value.
 * @param {string} name Cookie name.
 * @param {string} value Session value from the viewer's own request.
 * @returns {string} `name=value`; throws `SourceError('signin')` for a value that is not a plain token.
 */
export const cookieHeader=(name,value)=>{if(typeof value!=='string'||!/^[A-Za-z0-9._~+/=-]{1,4096}$/.test(value))throw new SourceError('signin');return name+'='+value;};
const record=value=>value&&typeof value==='object'&&!Array.isArray(value);
const count=value=>Number.isSafeInteger(value)&&value>=0;
const finiteOrNull=value=>value===null||typeof value==='number'&&Number.isFinite(value);
const heatOrNull=value=>value===null||typeof value==='number'&&Number.isFinite(value)&&value>=0;
const stampOrNull=value=>value===null||typeof value==='string'&&Number.isFinite(Date.parse(value));

// The catalog and the board are different populations; reject old board answers rather than relabel them.
function catalogThemesAnswer(body,windowDays){
 const day=value=>typeof value==='string'&&DAY.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))
  &&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
 const sources=value=>value===undefined||Array.isArray(value)&&value.every(source=>record(source)
  &&(source.board===null||typeof source.board==='string'&&source.board.length>0)&&count(source.sampleCount)
  &&stampOrNull(source.oldestObservedAt)&&stampOrNull(source.latestObservedAt));
 const dayRow=value=>record(value)&&day(value.date)&&count(value.onBoardCount)&&count(value.heatSampleCount)
  &&value.heatSampleCount<=value.onBoardCount&&(value.unsupportedHeatSamples===undefined||count(value.unsupportedHeatSamples)&&value.heatSampleCount+value.unsupportedHeatSamples<=value.onBoardCount)
  &&heatOrNull(value.heat)&&(value.heatSampleCount===0)===(value.heat===null);
 const evidenceGroup=value=>record(value)&&count(value.catalogCount)&&count(value.catalogHeatSampleCount)&&value.catalogHeatSampleCount<=value.catalogCount
  &&sources(value.catalogHeatSources)&&(value.onBoardCount===null||count(value.onBoardCount))&&(value.heatSampleCount===null||count(value.heatSampleCount))
  &&(value.unsupportedHeatSamples===undefined||value.unsupportedHeatSamples===null||count(value.unsupportedHeatSamples))
  &&(value.onBoardCount===null||value.unsupportedHeatSamples===undefined||value.unsupportedHeatSamples===null||value.heatSampleCount+value.unsupportedHeatSamples<=value.onBoardCount)
  &&heatOrNull(value.heat)&&(value.onBoardCount===null?value.heatSampleCount===null&&value.heat===null
   :value.heatSampleCount!==null&&value.heatSampleCount<=value.onBoardCount&&(value.heatSampleCount===0)===(value.heat===null))
  &&Array.isArray(value.series)&&value.series.every(dayRow);
 const evidence=value=>value.evidence===undefined||record(value.evidence)&&evidenceGroup(value.evidence.platform)&&evidenceGroup(value.evidence.textOnly)
  &&value.evidence.platform.catalogCount+value.evidence.textOnly.catalogCount===value.catalogCount;
 const theme=value=>record(value)&&typeof value.id==='string'&&/^[a-z0-9-]{1,120}$/.test(value.id)
  &&typeof value.label==='string'&&typeof value.group==='string'&&count(value.catalogCount)&&count(value.catalogHeatSampleCount)&&sources(value.catalogHeatSources)
  &&value.catalogHeatSampleCount<=value.catalogCount&&(value.onBoardCount===null||count(value.onBoardCount))
  &&(value.heatSampleCount===null||count(value.heatSampleCount))&&heatOrNull(value.heat)&&finiteOrNull(value.change)
  &&(value.onBoardCount===null?value.heatSampleCount===null&&value.heat===null
   :value.heatSampleCount!==null&&value.heatSampleCount<=value.onBoardCount&&(value.heatSampleCount===0)===(value.heat===null))
  &&(value.since===null||day(value.since))&&Array.isArray(value.series)&&value.series.every(dayRow)&&evidence(value);
 return record(body)&&body.platform==='hongguo'&&body.origin==='live'&&body.population==='collected'
  &&body.board==='综合热播榜'&&body.windowDays===windowDays&&record(body.metric)&&body.metric.key==='heat'
  &&body.metric.label==='热度'&&count(body.catalogCount)&&count(body.untagged)&&body.untagged<=body.catalogCount
  &&count(body.catalogHeatSampleCount)&&body.catalogHeatSampleCount<=body.catalogCount&&sources(body.catalogHeatSources)
  &&stampOrNull(body.latestCatalogObservationAt)&&stampOrNull(body.boardUpdatedAt)&&stampOrNull(body.generatedAt)
  &&Array.isArray(body.days)&&body.days.every(day)&&body.days.every((date,index)=>!index||body.days[index-1]<date)
  &&(body.evidenceCoverage===undefined||record(body.evidenceCoverage)&&count(body.evidenceCoverage.missingTagsWorks)&&count(body.evidenceCoverage.unclassifiedWorks)
   &&body.evidenceCoverage.missingTagsWorks<=body.catalogCount&&body.evidenceCoverage.unclassifiedWorks<=body.catalogCount)
  &&Array.isArray(body.themes)&&body.themes.every(theme)
  &&new Set(body.themes.map(item=>item.id)).size===body.themes.length
  &&body.themes.every(item=>item.catalogCount<=body.catalogCount&&item.series.every(point=>body.days.includes(point.date))
   &&(item.evidence===undefined||['platform','textOnly'].every(key=>item.evidence[key].series.every(point=>body.days.includes(point.date)))));
}

// ADX topics use only complete daily snapshots; missing and suspect days never become zero.
const adxDirection=(value,withCount)=>value===null||value===undefined||Array.isArray(value)&&value.every(hit=>record(hit)
 &&typeof hit.direction==='string'&&hit.direction.length>0&&hit.direction.length<=100
 &&typeof hit.evidenceTag==='string'&&hit.evidenceTag.length>0&&hit.evidenceTag.length<=200&&(!withCount||count(hit.distinctWorks)));
const adxCommon=(body,windowDays,endDate,page,limit)=>record(body)&&typeof body.configured==='boolean'&&typeof body.directionsAvailable==='boolean'&&body.source==='ADX'&&body.board==='短剧热力榜'
 &&body.windowDays===windowDays&&adxDay(body.startDate)&&adxDay(body.endDate)&&(!endDate||body.endDate===endDate)
 &&Date.parse(body.endDate+'T00:00:00Z')-Date.parse(body.startDate+'T00:00:00Z')===(windowDays-1)*86_400_000
 &&(body.latestBoardDate===null||adxDay(body.latestBoardDate))&&stampOrNull(body.latestObservedAt)&&stampOrNull(body.generatedAt)
 &&body.page===page&&body.limit===limit&&count(body.total);
function adxThemesAnswer(body,windowDays,endDate,page,limit,direction){
 if(!adxCommon(body,windowDays,endDate,page,limit)||!record(body.coverage)||body.coverage.expectedDays!==windowDays
  ||![body.coverage.completeDays,body.coverage.suspectDays,body.coverage.missingDays].every(count)
  ||body.coverage.completeDays+body.coverage.suspectDays+body.coverage.missingDays!==windowDays
  ||!Array.isArray(body.coverage.days)||body.coverage.days.length!==windowDays||!Array.isArray(body.themes)||body.themes.length>limit||body.themes.length>body.total)return false;
 const days=body.coverage.days;
 if(!days.every((day,index)=>record(day)&&adxDay(day.date)&&day.date===new Date(Date.parse(body.startDate+'T00:00:00Z')+index*86_400_000).toISOString().slice(0,10)
  &&['complete','suspect','missing'].includes(day.status)&&typeof day.hasSuspect==='boolean'&&stampOrNull(day.observedAt)
  &&['total','uniqueWorks','taggedWorks','untaggedWorks','unclassifiedTaggedWorks'].every(key=>day[key]===null||count(day[key]))
  &&(day.status==='complete'||day.observedAt===null&&['total','uniqueWorks','taggedWorks','untaggedWorks','unclassifiedTaggedWorks'].every(key=>day[key]===null))))return false;
 if(['complete','suspect','missing'].some(status=>days.filter(day=>day.status===status).length!==body.coverage[status+'Days']))return false;
 return body.themes.every(theme=>record(theme)&&adxId(theme.id)&&['dictionary','source-tag'].includes(theme.kind)
  &&(theme.kind!=='source-tag'||/^adx-tag-[0-9a-f]{64}$/.test(theme.id))&&typeof theme.label==='string'&&theme.label.length>0&&theme.label.length<=200
  &&typeof theme.group==='string'&&count(theme.distinctWorks)&&count(theme.consecutiveWorks)&&theme.consecutiveWorks<=theme.distinctWorks
  &&adxDirection(theme.directionHits,true)&&(!direction||Array.isArray(theme.directionHits)&&theme.directionHits.length>0)
  &&Array.isArray(theme.series)&&theme.series.length===windowDays&&theme.series.every((point,index)=>{
   if(!record(point)||point.date!==days[index].date||!(point.matchedWorks===null||count(point.matchedWorks))||!record(point.heat)
    ||point.heat.metric!=='consumeNum'||!(point.heat.validSamples===null||count(point.heat.validSamples))
    ||!['missingSamples','unsupportedSamples'].every(key=>point.heat[key]===undefined||point.heat[key]===null||count(point.heat[key]))
    ||!(point.heat.unitTotals===undefined||point.heat.unitTotals===null||Array.isArray(point.heat.unitTotals)&&point.heat.unitTotals.every(total=>record(total)
     &&(total.unit===null||typeof total.unit==='string'&&total.unit.length>0&&total.unit.length<=20)&&count(total.validSamples)
     &&typeof total.value==='string'&&/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(total.value)&&total.value.length<=100))
    ||!(point.heat.value===null||typeof point.heat.value==='string'&&/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(point.heat.value)&&point.heat.value.length<=100))return false;
   if(point.matchedWorks===null&&(point.heat.validSamples!==null||point.heat.value!==null||point.leader!==null)
    ||point.heat.validSamples===0&&point.heat.value!==null
    ||point.matchedWorks!==null&&point.heat.validSamples!==null&&point.heat.validSamples>point.matchedWorks)return false;
   const totals=point.heat.unitTotals;
   if(Array.isArray(totals)&&(new Set(totals.map(item=>item.unit)).size!==totals.length||point.heat.validSamples===null
    ||totals.reduce((sum,item)=>sum+item.validSamples,0)!==point.heat.validSamples))return false;
   if(days[index].status!=='complete'&&(point.matchedWorks!==null||point.heat.validSamples!==null||point.heat.value!==null||point.leader!==null
    ||['unitTotals','missingSamples','unsupportedSamples'].some(key=>point.heat[key]!==undefined&&point.heat[key]!==null)))return false;
   return point.leader===null||record(point.leader)&&typeof point.leader.sourceId==='string'&&/^\d{1,40}$/.test(point.leader.sourceId)
    &&(point.leader.title===null||typeof point.leader.title==='string')&&Number.isSafeInteger(point.leader.rank)&&point.leader.rank>0;
  }))&&new Set(body.themes.map(theme=>theme.id)).size===body.themes.length;
}
function adxThemeWorksAnswer(body,topicId,windowDays,endDate,page,limit){
 return adxCommon(body,windowDays,endDate,page,limit)&&record(body.topic)&&body.topic.id===topicId&&['dictionary','source-tag'].includes(body.topic.kind)
  &&(body.topic.kind!=='source-tag'||/^adx-tag-[0-9a-f]{64}$/.test(topicId))&&typeof body.topic.label==='string'
  &&typeof body.topic.group==='string'&&Array.isArray(body.items)&&body.items.length<=limit&&body.items.length<=body.total
  &&body.items.every(item=>record(item)&&typeof item.sourceId==='string'&&/^\d{1,40}$/.test(item.sourceId)
   &&(item.title===null||typeof item.title==='string')&&Number.isSafeInteger(item.rank)&&item.rank>0&&adxDay(item.lastBoardDate)
   &&stampOrNull(item.observedAt)&&Array.isArray(item.tags)&&item.tags.every(tag=>typeof tag==='string')
   &&record(item.sourceMetrics)&&(item.sourceMetrics.consumeNum===null||typeof item.sourceMetrics.consumeNum==='string')
   &&(item.sourceMetrics.totalConsumeNum===null||typeof item.sourceMetrics.totalConsumeNum==='string')
   &&(item.materialCount===null||count(item.materialCount))&&typeof item.evidence==='string'&&adxDirection(item.directionHits,false)
   &&Array.isArray(item.appearances)&&item.appearances.every(day=>record(day)&&adxDay(day.date)&&Number.isSafeInteger(day.rank)&&day.rank>0&&stampOrNull(day.observedAt)&&typeof day.evidence==='string'))
  &&new Set(body.items.map(item=>item.sourceId)).size===body.items.length;
}

function catalogWorksAnswer(body,topicId,page,limit){
 const work=value=>record(value)&&typeof value.sourceId==='string'&&value.id==='hongguo:'+value.sourceId
  &&(value.title===null||typeof value.title==='string')&&stampOrNull(value.firstCollectedAt)&&stampOrNull(value.observedAt)
  &&heatOrNull(value.catalogHeat)&&stampOrNull(value.catalogHeatObservedAt)
  &&(value.catalogHeatSourceBoard===null||typeof value.catalogHeatSourceBoard==='string'&&value.catalogHeatSourceBoard.length>0)
  &&(value.inBoard===null||typeof value.inBoard==='boolean')&&(value.rank===null||Number.isSafeInteger(value.rank)&&value.rank>0)
  &&heatOrNull(value.heat)&&stampOrNull(value.heatObservedAt)
  &&(value.topicEvidence===undefined||record(value.topicEvidence)&&['platform','text','unknown'].includes(value.topicEvidence.source)
   &&(value.topicEvidence.evidence===null||typeof value.topicEvidence.evidence==='string'&&value.topicEvidence.evidence.length<=500))
  &&(value.inBoard===true||value.rank===null&&value.heat===null&&value.heatObservedAt===null);
 return record(body)&&body.topicId===topicId&&count(body.total)&&body.page===page&&body.limit===limit
  &&stampOrNull(body.boardUpdatedAt)&&(body.latestCatalogObservationAt===undefined||stampOrNull(body.latestCatalogObservationAt))
  &&Array.isArray(body.items)&&body.items.length<=limit&&body.items.every(work);
}

/**
 * The station's 短剧创作者中心 status object, checked field by field and cut down to the fields the console uses: no credential is in it.
 * @param {unknown} body The station's answer.
 * @returns {{manageable:boolean,saved:boolean,updatedAt:string|null,cookieExpiresAt:string|null,paused:boolean,lastRead:{status:'ok'|'failed',reason:string|null,finishedAt:string,returned?:number}|null,budget?:{usedToday:number,limit:number}}} Status.
 * @throws {SourceError} `bad_response` when a field is missing or of another type.
 */
function shortdramasState(body){
 const text=value=>value===null||typeof value==='string',read=body?.lastRead,budget=body?.budget;
 if(!record(body)||typeof body.manageable!=='boolean'||typeof body.saved!=='boolean'||!text(body.updatedAt)||!(body.cookieExpiresAt===undefined||text(body.cookieExpiresAt))
  ||typeof body.paused!=='boolean'||!(read===null||record(read)&&(read.status==='ok'||read.status==='failed')&&text(read.reason)&&typeof read.finishedAt==='string')
  ||!(budget===undefined||record(budget)&&Number.isSafeInteger(budget.usedToday)&&Number.isSafeInteger(budget.limit)))throw new SourceError('bad_response',200);
 return {manageable:body.manageable,saved:body.saved,updatedAt:body.updatedAt,cookieExpiresAt:body.cookieExpiresAt??null,paused:body.paused,
  lastRead:read===null?null:{status:read.status,reason:read.reason,finishedAt:read.finishedAt,...Number.isSafeInteger(read.returned)?{returned:read.returned}:{}},
  ...budget===undefined?{}:{budget:{usedToday:budget.usedToday,limit:budget.limit}}};
}

/** A Beijing day as the station names its stored creator-centre readings. */
const SHORTDRAMAS_DAY=/^20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;

// A stored creator-centre snapshot is distinct from an older station's live ranking.
function shortdramasSnapshotAnswer(body,board,offset,limit,date){
 const text=value=>value===null||typeof value==='string',integer=value=>value===null||Number.isSafeInteger(value);
 const person=value=>record(value)&&typeof value.name==='string'&&text(value.role);
 const row=(value,index)=>record(value)&&(value.id===null||typeof value.id==='string'&&/^\d{1,40}$/.test(value.id))
  &&value.rank===offset+index+1&&typeof value.title==='string'&&integer(value.genreType)&&text(value.metricType)
  &&typeof value.metricValue==='number'&&Number.isFinite(value.metricValue)&&integer(value.changeType)&&text(value.changeAmount)
  &&['directors','writers','actors'].every(key=>Array.isArray(value[key])&&value[key].every(person))
  &&Array.isArray(value.heatTrend)&&value.heatTrend.every(point=>record(point)&&typeof point.date==='string'&&/^\d{8}$/.test(point.date)
   &&typeof point.value==='number'&&Number.isFinite(point.value))
  &&Array.isArray(value.companies)&&value.companies.every(item=>typeof item==='string')&&text(value.description)
  &&(value.previousRank===undefined||value.previousRank===null||Number.isSafeInteger(value.previousRank)&&value.previousRank>0)
  &&(value.previousRankAmbiguous===undefined||value.previousRankAmbiguous===true&&value.previousRank===null&&typeof body.previousPeriod==='string');
 const day=value=>typeof value==='string'&&SHORTDRAMAS_DAY.test(value);
 return record(body)&&(body.period===undefined?date===undefined:day(body.period)&&(date===undefined||body.period===date)
   &&(body.previousPeriod===null||day(body.previousPeriod)&&body.previousPeriod<body.period))
  &&body.source==='短剧创作者中心'&&body.sourceUrl==='https://www.shortdramas.com/'&&body.board===board
  &&typeof body.observedAt==='string'&&Number.isFinite(Date.parse(body.observedAt))&&body.cachedAt===body.observedAt
  &&body.fromCache===true&&typeof body.stale==='boolean'&&body.requested===100&&count(body.returned)&&body.returned<=100
  &&body.offset===offset&&Array.isArray(body.items)&&body.items.length===Math.min(limit,Math.max(0,body.returned-offset))
  &&body.items.every(row);
}

/**
 * Feedback box reader, entry creator and status writer (gateway routes `/api/muse.feedback`).
 * @param {{origin:string,cookieName:string,fetch?:typeof fetch,timeoutMs?:number}} options Loopback gateway origin, cookie name and test seams.
 * @returns {{list:(cookie:string,query?:{status?:string,view?:string,offset?:number,limit?:number})=>Promise<{total:number,items:object[]}>,get:(cookie:string,id:string)=>Promise<object>,update:(cookie:string,id:string,change:{status:string,reply?:string,revision:number},context:{origin:string})=>Promise<object>,create:(cookie:string,entry:object,context:{origin:string})=>Promise<object>,attachmentPath:(id:string,index:number)=>string}} Feedback source; `cookie` is the bare cookie value.
 */
export function createFeedbackSource({origin,cookieName,fetch:request=globalThis.fetch,timeoutMs=10_000}){
 const call=jsonCaller({origin,fetch:request,timeoutMs}),idOK=id=>typeof id==='string'&&/^[a-f0-9]{32}$/.test(id);
 return {
  /**
   * One page of feedback, newest first. Administrators see everyone's, members only their own.
   * @param {string} cookie Viewer's session cookie value.
   * @param {{status?:string,view?:string,offset?:number,limit?:number}} [query] Status new|reviewing|planned|resolved|closed, view all|active|archived, offset ≥0, limit 1–100 (default 30).
   * @returns {Promise<{total:number,items:object[]}>} Gateway answer.
   */
  async list(cookie,{status,view='active',offset=0,limit=30}={}){
   if(status&&!STATUSES.includes(status)||!VIEWS.includes(view)||!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>100)throw new SourceError('invalid');
   const query=new URLSearchParams({offset:String(offset),limit:String(limit),view});if(status)query.set('status',status);
   const body=await call('GET','/api/muse.feedback?'+query,{cookie:cookieHeader(cookieName,cookie)});
   if(!record(body)||!Array.isArray(body.items)||!Number.isSafeInteger(body.total))throw new SourceError('bad_response',200);
   return {total:body.total,items:body.items};
  },
  /**
   * One feedback record with its history and attachment metadata.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} id 32-hex feedback id.
   * @returns {Promise<object>} The record.
   */
  async get(cookie,id){
   if(!idOK(id))throw new SourceError('invalid');
   const body=await call('GET','/api/muse.feedback/'+id,{cookie:cookieHeader(cookieName,cookie)});
   if(!record(body)||body.id!==id)throw new SourceError('bad_response',200);
   return body;
  },
  /**
   * Change status and reply (administrators only; the gateway refuses others with 403). `revision` must be the one last read, else the gateway answers 409 (`conflict`).
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} id 32-hex feedback id.
   * @param {{status:string,reply?:string,revision:number}} change New status, reply up to 2000 characters, revision last read.
   * @param {{origin:string}} context The gateway's public origin, sent as `Origin` for its same-origin check on writes.
   * @returns {Promise<object>} The updated record.
   */
  async update(cookie,id,{status,reply='',revision},{origin:publicOrigin}){
   if(!idOK(id)||!STATUSES.includes(status)||typeof reply!=='string'||reply.length>2000||!Number.isSafeInteger(revision)||revision<1||typeof publicOrigin!=='string'||!publicOrigin)throw new SourceError('invalid');
   const body=await call('PATCH','/api/muse.feedback/'+id,{cookie:cookieHeader(cookieName,cookie),body:{status,reply,revision},headers:{origin:publicOrigin}});
   if(!record(body)||body.id!==id)throw new SourceError('bad_response',200);
   return body;
  },
  /**
   * Create one entry as the viewer (any signed-in person). The gateway keeps the first entry of one `requestId` and answers it again for the same content.
   * @param {string} cookie Viewer's session cookie value.
   * @param {{title:string,body:string,category:string,attachments:{name:string,data:string}[],requestId:string}} entry Request from `composeFeedback`.
   * @param {{origin:string}} context The gateway's public origin, sent as `Origin` for its same-origin check on writes.
   * @returns {Promise<object>} The stored entry; a refusal is `SourceError` with the gateway's status in `upstream` (409 another entry has this id, 413 too large, 429 too many today, 507 the box is full).
   */
  async create(cookie,entry,{origin:publicOrigin}){
   if(!record(entry)||typeof publicOrigin!=='string'||!publicOrigin)throw new SourceError('invalid');
   // The gateway's own refusal (a daily limit, a file it will not take, …) is what the writer should read.
   const body=await call('POST','/api/muse.feedback',{cookie:cookieHeader(cookieName,cookie),body:entry,headers:{origin:publicOrigin},accept:[200,201],reason:true});
   if(!record(body)||!idOK(body.id))throw new SourceError('bad_response',201);
   return body;
  },
  /**
   * Same-origin path of attachment `index` (0–2); the browser fetches it with its own cookie, the console does not proxy it.
   * @param {string} id Feedback id.
   * @param {number} index Attachment index.
   * @returns {string} Path on the public site.
   */
  attachmentPath:(id,index)=>`/api/muse.feedback/${idOK(id)?id:'invalid'}/attachments/${[0,1,2].includes(index)?index:0}`,
 };
}

/**
 * A `fetch` over one Unix socket with what `jsonCaller` uses: method, headers, a string body and `signal`; the answer
 * has `status`, a Retry-After header when present, `text()` and `json()`. An answer larger than `maxBytes` resolves with a `text()` and `json()` that throw.
 * @param {string} socketPath Socket path.
 * @param {{maxBytes?:number}} [options] Largest answer read, default 32 MiB.
 * @returns {(url:string,init?:{method?:string,headers?:Record<string,string>,body?:string,signal?:AbortSignal})=>Promise<{status:number,headers:Headers,text:()=>Promise<string>,json:()=>Promise<unknown>}>} Fetch-like caller; the URL's host is ignored.
 */
export function socketFetch(socketPath,{maxBytes=32*1024*1024}={}){
 return (url,{method='GET',headers={},body,signal}={})=>new Promise((resolve,reject)=>{
  const target=new URL(url);
  const sent=http.request({socketPath,path:target.pathname+target.search,method,headers:{...headers,host:'localhost'},signal},response=>{
   const chunks=[];let size=0,settled=false;
   const answer=over=>{if(settled)return;settled=true;const all=over?null:Buffer.concat(chunks),whole=()=>{if(all===null)throw Error('answer_too_large');return all;};
    const retry=response.headers['retry-after'];
    const headers=new Headers(typeof retry==='string'&&/^\d+$/.test(retry)?{'retry-after':retry}:{});
    resolve({status:response.statusCode??0,headers,text:async()=>whole().toString('utf8'),json:async()=>JSON.parse(whole().toString('utf8')),arrayBuffer:async()=>whole()});};
   response.on('data',chunk=>{size+=chunk.length;if(size>maxBytes){answer(true);sent.destroy();return;}chunks.push(chunk);});
   response.on('end',()=>answer(false));
   response.on('error',error=>{if(!settled)reject(error);});
  });
  sent.on('error',reject);
  if(body!==undefined)sent.end(body);else sent.end();
 });
}

const CONSOLE_ROLES=['owner','admin','lead','member'];
/**
 * The viewer of one console request as the data source needs it.
 * @param {{viewer:{session:string,account?:{name?:string}},me:{id:string,name:string},scope:{role:string}}} ctx Request context.
 * @returns {{session:string,account:string,name:string,username:string,role:string}} Session value (origin mode) and the account, display name, Muse username and console role (socket mode).
 */
export const dataViewer=ctx=>({session:ctx.viewer.session,account:ctx.me.id,name:ctx.me.name,username:ctx.viewer.account?.name??'',role:ctx.scope.role});

/**
 * Data station reader (Hono app; `/api/rank/options`, `/api/boards`, `/api/boards/period`, `/api/works`, `/api/douyin-topic/board`,
 * `/api/douyin-collection`, `/api/boards/themes`, `/api/hits/board`).
 *
 * Two ways to reach it. With `socketPath` (preferred) it is the station's private Unix socket: every call names the
 * viewer the console resolved (`X-Muse-Console-Account`, `-Name` and `-Username` percent-encoded, `-Role` owner|admin|lead|member) and
 * sends no cookie and no `Origin`; the station trusts these headers only on that socket. Otherwise it is `origin`
 * (the site's `/data`, or loopback) with the viewer's own session cookie, and the station checks the sign-in itself.
 *
 * Each read goes to the station as the current viewer; answers and authorizations are not cached because a viewer's
 * permitted records can change without a role change. A refusal or a station that does not answer is returned as a
 * `SourceError`. The older `ttlMs` and `now` options remain accepted but do not enable caching.
 * @param {{origin?:string,socketPath?:string|null,selectionEvidenceRoot?:string|null,cookieName:string,fetch?:Function,timeoutMs?:number,ttlMs?:number,now?:()=>number,headers?:Record<string,string>}} options Station origin or socket, cookie name, test seams and optional fixed headers.
 * @returns {{socket:boolean,health:()=>Promise<object>,fanqieCopyright?:Function,selectionAdx?:Function,fanqieSnapshot?:Function,selectionArchive?:boolean,adxBoard:Function,adxCredentials:Function,saveAdxCredentials:Function,shortdramasStatus:Function,saveShortdramasCredentials:Function,setShortdramasPaused:Function,probeShortdramas:Function,rankOptions:Function,period:Function,collected:Function,douyinGain:Function,douyinCollection:Function,douyinDays:Function,boards:Function,days:Function,day:Function,work:Function,douyinLatest:Function,douyinDaily:Function,themes:Function,catalogThemes:Function,catalogThemeWorks:Function,adxThemes:Function,adxThemeWorks:Function,fanqieTopicWorks:Function,hits:Function,collectors:Function,settings:Function,saveSettings:Function,collect:Function,douyinAccounts:Function,douyinAccount:Function,lvpaopao:Function,lvpaopaoScreen:Function,lvpaopaoCommand:Function,douyinClips:Function}} Data source. Each read and write takes the viewer (`dataViewer(ctx)`) first; the methods below document the rest.
 */
export function createDataSource({origin,socketPath=null,selectionEvidenceRoot=null,cookieName,fetch:request,timeoutMs=15_000,headers}){
 const socket=!!socketPath;
 const call=jsonCaller({origin:socket?'http://localhost':origin,fetch:request??(socket?socketFetch(socketPath):globalThis.fetch),timeoutMs,headers});
 // Who asks: the console's own resolution on the socket, the viewer's cookie otherwise.
 const who=viewer=>{
  if(!socket)return {cookie:cookieHeader(cookieName,viewer?.session)};
  if(!viewer||!/^[A-Za-z0-9_-]{1,64}$/.test(viewer.account??'')||!CONSOLE_ROLES.includes(viewer.role))throw new SourceError('signin');
  // The Muse username lets the station keep the id a person on its old private list already had.
  return {'x-muse-console-account':viewer.account,'x-muse-console-name':encodeURIComponent(String(viewer.name??'').slice(0,200)),
   'x-muse-console-username':encodeURIComponent(String(viewer.username??'').slice(0,64)),'x-muse-console-role':viewer.role};
 };
 const writeHeaders=(viewer,publicOrigin)=>socket?who(viewer):{...who(viewer),origin:publicOrigin};
 async function read(viewer,path,{wait}={}){
  return call('GET',path,{headers:who(viewer),wait});
 }
 const selectionArchive=Boolean(socket&&selectionEvidenceRoot);
 async function evidence(viewer,root,loadFile,params){
  // Use only the same console principal on the station's private member route.
  // A denial, stale permission, invalid response or timeout must prevent file access.
  const station=await read(viewer,'/api/rank/options');
  if(!record(station)||!Array.isArray(station.categories)||!Array.isArray(station.platforms)||
     !station.platforms.length||!record(station.defaults)||!Number.isInteger(station.maxRangeDays)||
     station.maxRangeDays<1)throw new SourceError('bad_response',200);
  try{return await loadFile({...params,dir:joinPath(selectionEvidenceRoot,root)});}
  catch(error){
   throw new SourceError('unavailable',503,error?.code==='index_not_configured'?'index_not_configured':'snapshot_unavailable');
  }
 }
 /**
  * Read saved copyright facts without contacting the upstream platform.
  * @param {object} viewer Current console identity.
  * @param {object} [query] Optional book number or title and pagination. Omit for the first page.
  * @returns {Promise<object>} Validated facts, preserving missing counts as null.
  */
 async function fanqieCopyright(viewer,query={}){
  const request=record(query)&&Object.keys(query).every(key=>['bookId','q','offset','limit'].includes(key))&&sourceQuery({...query,source:'copyright'});
  if(!request)throw new SourceError('invalid');
  const {offset,limit,bookId,q}=request;
  const params=new URLSearchParams({offset:String(offset),limit:String(limit),...bookId&&{bookId},...q&&{q}});
  const page=stationIpPage(request,selectionArchive
   ?await evidence(viewer,'copyright',readCopyrightSnapshot,{bookId,q,offset,limit})
   :await read(viewer,'/api/fanqie/copyright?'+params));
  if(!page)throw new SourceError('bad_response',200);
  return page;
 }
 /**
  * @param {object} viewer Current console identity.
  * @param {{date?:string}} [query] Exact Beijing date. Omit to read the latest complete board.
  * @returns {Promise<object>} Stored daily board and the separate collection status.
  */
 async function selectionAdx(viewer,query={}){
  if(!record(query)||Object.keys(query).some(k=>k!=='date')||query.date!==undefined&&!adxDay(query.date))throw new SourceError('invalid');
  const {date}=query;
  let body;
  try{body=selectionArchive?await evidence(viewer,'adx',readAdxSnapshot,{date})
   :await read(viewer,'/api/adx/board'+(date?'?date='+date:''));}
  catch(error){
   // An absent day has a 200 response with latest=null. A missing endpoint is an incompatible station.
   if(error.code==='not_found')throw new SourceError('incompatible',404);
   throw error;
  }
  const snapshot=body?.latest;
  if(!record(body)||typeof body.configured!=='boolean'||!(body.lastAttempt===null||record(body.lastAttempt))
   ||body.requestedDate!==date||date&&snapshot!==null&&snapshot?.boardDate!==date
   ||body.previousDate!=null&&!(adxDay(body.previousDate)&&body.previousDate<(date??snapshot?.boardDate))
   ||!(snapshot===null||record(snapshot)&&adxDay(snapshot.boardDate)&&typeof snapshot.observedAt==='string'
     &&record(snapshot.coverage)&&Number.isSafeInteger(snapshot.coverage.total)&&Number.isSafeInteger(snapshot.coverage.pagesRead)
     &&Array.isArray(snapshot.entries)&&snapshot.entries.length<=1000))throw new SourceError('bad_response',200);
  return body;
 }
 /**
  * @param {object} viewer Current console identity.
  * @param {{bookId:string,wait?:number}} query Decimal book ID. Optional remaining batch milliseconds can shorten the station timeout.
  * @returns {Promise<{work:object}|null>} Stored metadata without the script, history or viewer selection. Unknown books return null.
  */
 async function fanqieSnapshot(viewer,query={}){
  if(!record(query)||Object.keys(query).some(k=>k!=='bookId'&&k!=='wait')||typeof query.bookId!=='string'||!/^\d{1,30}$/.test(query.bookId)
   ||query.wait!==undefined&&(!Number.isSafeInteger(query.wait)||query.wait<=0))throw new SourceError('invalid');
  const id='fanqie:'+query.bookId,wait=Math.min(timeoutMs,query.wait??timeoutMs);
  let body;
  try{body=await read(viewer,'/api/works/'+encodeURIComponent(id),{wait});}
  catch(error){if(error.code==='not_found')return null;throw error;}
  if(!record(body?.work)||body.work.id!==id||body.work.sourceId!==query.bookId||body.work.platform!=='fanqie'||body.work.kind!=='novel'
   ||!Array.isArray(body.observations))throw new SourceError('bad_response',200);
  const {script,...work}=body.work;
  return {work};
 }
 return {
  socket,
  // Connectors keep using the live ADX route. Only selection reads can use dated evidence.
  ...socket&&{fanqieCopyright,selectionAdx,fanqieSnapshot},
  ...selectionArchive&&{selectionArchive:true},
  /**
   * Whether the station answers at all, without a viewer (`/api/health`); the server page shows it.
   * @returns {Promise<object>} The station's health answer; throws `SourceError` when it does not answer.
   */
  health:()=>call('GET','/api/health'),
  /**
   * @param {object} viewer The resolved station viewer.
   * @param {{date?:string}} query Exact Beijing board date, or the latest complete board when omitted.
   * @returns {Promise<object>} The matching board and independent collection status.
   */
  async adxBoard(viewer,query={}){
   if(!record(query)||Object.keys(query).some(key=>key!=='date')||query.date!==undefined&&!adxDay(query.date))throw new SourceError('invalid');
   const {date}=query;
   const body=await call('GET','/api/adx/board'+(date?'?date='+date:''),{headers:who(viewer)}),snapshot=body?.latest;
   const metric=value=>value===null||typeof value==='string';
   if(!record(body)||typeof body.configured!=='boolean'||!(body.lastAttempt===null||record(body.lastAttempt))
    ||body.requestedDate!==date||date&&snapshot!==null&&snapshot?.boardDate!==date
    ||body.previousDate!=null&&!(adxDay(body.previousDate)&&body.previousDate<(date??snapshot?.boardDate))
    ||!(snapshot===null||record(snapshot)&&adxDay(snapshot.boardDate)&&typeof snapshot.observedAt==='string'
      &&record(snapshot.coverage)&&Number.isSafeInteger(snapshot.coverage.total)&&Number.isSafeInteger(snapshot.coverage.pagesRead)
      &&Array.isArray(snapshot.entries)&&snapshot.entries.length<=1000&&snapshot.entries.every(item=>record(item)
       &&Number.isSafeInteger(item.rank)&&typeof item.sourceId==='string'&&typeof item.title==='string'&&record(item.sourceMetrics)
       &&metric(item.sourceMetrics.consumeNum)&&metric(item.sourceMetrics.totalConsumeNum)
       &&(item.tags===null||Array.isArray(item.tags)&&item.tags.every(tag=>typeof tag==='string')))))throw new SourceError('bad_response',200);
   return body;
  },
  /** Secret-free ADX credential status for an administrator. */
  async adxCredentials(viewer){
   let body;
   try{body=await call('GET','/api/admin/adx/credentials',{headers:who(viewer)});}
   catch(error){if(error.code==='not_found')return null;throw error;}
   if(!record(body)||typeof body.manageable!=='boolean'||typeof body.saved!=='boolean'||!(body.updatedAt===null||typeof body.updatedAt==='string')
    ||!(body.cookieExpiresAt===undefined||body.cookieExpiresAt===null||typeof body.cookieExpiresAt==='string'))throw new SourceError('bad_response',200);
   return body;
  },
  /** Forward a write-only ADX credential update (Cookie, VPN account, and the VPN profile with its three PEM files) to the station as the signed-in administrator. */
  async saveAdxCredentials(viewer,{cookieJson,vpnUsername,vpnPassword,vpnConfig='',vpnCa='',vpnCert='',vpnKey=''},{origin:publicOrigin}){
   const limits=[[vpnConfig,32_768],[vpnCa,16_384],[vpnCert,16_384],[vpnKey,16_384]],profile=limits.map(([text])=>typeof text==='string'&&text.trim()!=='');
   if(typeof publicOrigin!=='string'||!publicOrigin||typeof cookieJson!=='string'||cookieJson.length>16_384
    ||typeof vpnUsername!=='string'||vpnUsername.length>512||typeof vpnPassword!=='string'||vpnPassword.length>512
    ||limits.some(([text,max])=>typeof text!=='string'||text.length>max)||profile.some(Boolean)&&!profile.every(Boolean)
    ||Boolean(vpnUsername)!==Boolean(vpnPassword)||!cookieJson.trim()&&!vpnUsername&&!profile.every(Boolean))throw new SourceError('invalid');
   return call('POST','/api/admin/adx/credentials',{body:{cookieJson,vpnUsername,vpnPassword,vpnConfig,vpnCa,vpnCert,vpnKey},headers:writeHeaders(viewer,publicOrigin)});
  },
  /** Secret-free 短剧创作者中心 status for an administrator: credential record, pause switch, last read and today's budget; null from a station that has no such route. */
  async shortdramasStatus(viewer){
   let body;
   try{body=await call('GET','/api/admin/shortdramas/credentials',{headers:who(viewer)});}
   catch(error){if(error.code==='not_found')return null;throw error;}
   return shortdramasState(body);
  },
  /** Read only the stored work-ranking snapshot as this viewer; an old station is incompatible. */
  async shortdramasSnapshot(viewer,{board='hongguo_hot',offset=0,limit=25,date}={}){
   if(!isShortdramasBoard(board)||!Number.isInteger(offset)||offset<0||offset>99||!Number.isInteger(limit)||limit<1||limit>25
    ||!(date===undefined||typeof date==='string'&&SHORTDRAMAS_DAY.test(date)))throw new SourceError('invalid');
   const query=new URLSearchParams({board,offset:String(offset),limit:String(limit),...date===undefined?{}:{date}});let body;
   try{body=await call('GET','/api/shortdramas/snapshot?'+query,{headers:who(viewer),reasonCode:true});}
   catch(error){
    if(error.upstream===404&&error.sourceReason==='not-synced')return {state:'not-synced',board,offset,limit,...date===undefined?{}:{date}};
    if(error.upstream===404)throw new SourceError('incompatible',404);
    throw error;
   }
   if(!shortdramasSnapshotAnswer(body,board,offset,limit,date))throw new SourceError('incompatible',200);
   return {state:'ok',source:body.source,sourceUrl:body.sourceUrl,board:body.board,
    ...body.period===undefined?{}:{period:body.period,previousPeriod:body.previousPeriod},observedAt:body.observedAt,cachedAt:body.cachedAt,
    fromCache:true,stale:body.stale,returned:body.returned,requested:body.requested,offset:body.offset,
    items:body.items.map(item=>({id:item.id,rank:item.rank,title:item.title,genreType:item.genreType,metricType:item.metricType,metricValue:item.metricValue,
     changeType:item.changeType,changeAmount:item.changeAmount,...item.previousRank===undefined?{}:{previousRank:item.previousRank},
     ...item.previousRankAmbiguous===true?{previousRankAmbiguous:true}:{},directors:item.directors.map(({name,role})=>({name,role})),
     writers:item.writers.map(({name,role})=>({name,role})),actors:item.actors.map(({name,role})=>({name,role})),
     heatTrend:item.heatTrend.map(({date,value})=>({date,value})),companies:[...item.companies],description:item.description}))};
  },
  /**
   * The Beijing days with a stored reading of one creator-centre ranking, newest first, as this viewer.
   * @returns {Promise<{board:string,periods:{period:string,observedAt:string,returned:number}[]}>} The days; an old station is incompatible.
   */
  async shortdramasPeriods(viewer,{board='hongguo_hot'}={}){
   if(!isShortdramasBoard(board))throw new SourceError('invalid');
   let body;
   try{body=await call('GET','/api/shortdramas/periods?'+new URLSearchParams({board}),{headers:who(viewer),reasonCode:true});}
   catch(error){if(error.upstream===404)throw new SourceError('incompatible',404);throw error;}
   if(!record(body)||body.board!==board||!Array.isArray(body.periods)||body.periods.length>400||!body.periods.every((item,index)=>record(item)
    &&typeof item.period==='string'&&SHORTDRAMAS_DAY.test(item.period)&&(index===0||item.period<body.periods[index-1].period)
    &&typeof item.observedAt==='string'&&Number.isFinite(Date.parse(item.observedAt))&&count(item.returned)&&item.returned<=100))
    throw new SourceError('incompatible',200);
   return {board,periods:body.periods.map(({period,observedAt,returned})=>({period,observedAt,returned}))};
  },
  /** One explicit administrator synchronization of one work ranking. */
  async syncShortdramas(viewer,board,{origin:publicOrigin}){
   if(!isShortdramasBoard(board)||typeof publicOrigin!=='string'||!publicOrigin)throw new SourceError('invalid');
   let body;
   try{body=await call('POST','/api/admin/shortdramas/sync',{body:{board},headers:writeHeaders(viewer,publicOrigin),reasonCode:true,wait:120_000});}
   catch(error){if(error.upstream===404)throw new SourceError('incompatible',404);throw error;}
   if(record(body)&&body.ok===false&&SHORTDRAMAS_FAILURES.includes(body.reason))throw Object.assign(new SourceError('rejected',200),{sourceReason:body.reason});
   if(!record(body)||body.ok!==true||body.board!==board||typeof body.observedAt!=='string'||!Number.isFinite(Date.parse(body.observedAt))
    ||!count(body.returned)||body.returned>100)throw new SourceError('incompatible',200);
   return {ok:true,board,observedAt:body.observedAt,returned:body.returned};
  },
  /** Forward a write-only 短剧创作者中心 Cookie (a request-header line or a Cookie-Editor export) to the station as the signed-in administrator. */
  async saveShortdramasCredentials(viewer,{cookie},{origin:publicOrigin}){
   if(typeof publicOrigin!=='string'||!publicOrigin||typeof cookie!=='string'||!cookie.trim()||cookie.length>16_384)throw new SourceError('invalid');
   // The station's refusal says which kind of Cookie it was without repeating it, so its words are kept for the card.
   return shortdramasState(await call('POST','/api/admin/shortdramas/credentials',{body:{cookie},headers:writeHeaders(viewer,publicOrigin),reason:true}));
  },
  /** Pause or resume the station's reads of 短剧创作者中心. */
  async setShortdramasPaused(viewer,paused,{origin:publicOrigin}){
   if(typeof publicOrigin!=='string'||!publicOrigin||typeof paused!=='boolean')throw new SourceError('invalid');
   return shortdramasState(await call('POST','/api/admin/shortdramas/settings',{body:{paused},headers:writeHeaders(viewer,publicOrigin)}));
  },
  /** One supervised read of the 红果热榜: what it returned and the top three, or why it failed. It counts against the day's budget. */
  async probeShortdramas(viewer,{origin:publicOrigin}){
   if(typeof publicOrigin!=='string'||!publicOrigin)throw new SourceError('invalid');
   const body=await call('POST','/api/admin/shortdramas/probe',{body:{},headers:writeHeaders(viewer,publicOrigin)});
   if(!record(body)||typeof body.ok!=='boolean'||!(body.reason===null||typeof body.reason==='string')||typeof body.finishedAt!=='string'||!Number.isSafeInteger(body.returned)
    ||!Array.isArray(body.sample)||body.sample.length>3||!body.sample.every(item=>record(item)&&Number.isSafeInteger(item.rank)&&typeof item.title==='string'))throw new SourceError('bad_response',200);
   return {ok:body.ok,reason:body.reason,finishedAt:body.finishedAt,returned:body.returned,sample:body.sample.map(item=>({rank:item.rank,title:item.title}))};
  },
  /**
   * One board's day, week or month list. Without `board` the platform's default board is used.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {{platform:string,period?:'day'|'week'|'month',date?:string,board?:string}} query Platform hongguo|lvpaopao|douyin|fanqie|qimao, period (default day), Beijing date YYYY-MM-DD (default latest collected).
   * @returns {Promise<{platform:string,board:string|null,boards:string[],view:object|null}>} Board names plus the period view (`items[{position,daysOnBoard,averageRank,bestRank,lastDate,work}]`), or `view:null` when the platform has no board or no collection yet (station 404).
   */
  async boards(viewer,{platform,period='day',date,board}){
   if(!PLATFORMS.includes(platform)||!PERIODS.includes(period)||date!==undefined&&!/^20\d{2}-\d{2}-\d{2}$/.test(date)||board!==undefined&&(typeof board!=='string'||!board.trim()||board.length>200))throw new SourceError('invalid');
   const directory=await read(viewer,'/api/boards?'+new URLSearchParams({platform}));
   if(!record(directory)||!Array.isArray(directory.boards))throw new SourceError('bad_response',200);
   const chosen=board??directory.defaultBoard??null;
   if(!chosen)return {platform,board:null,boards:directory.boards,view:null};
   const query=new URLSearchParams({platform,board:chosen,period});if(date)query.set('date',date);
   let view;
   try{view=await read(viewer,'/api/boards/period?'+query);}
   catch(error){if(error.code==='not_found')return {platform,board:chosen,boards:directory.boards,view:null};throw error;}
   if(!record(view)||!Array.isArray(view.items))throw new SourceError('bad_response',200);
   return {platform,board:chosen,boards:directory.boards,view};
  },
  /**
   * The collected Beijing days of one board, newest first.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {{platform:string,board:string}} query Platform and board.
   * @returns {Promise<{date:string,observedAt:string}[]>} Days.
   */
  async days(viewer,{platform,board}){
   if(!PLATFORMS.includes(platform)||typeof board!=='string'||!board.trim()||board.length>200)throw new SourceError('invalid');
   const body=await read(viewer,'/api/boards/days?'+new URLSearchParams({platform,board}));
   if(!record(body)||!Array.isArray(body.days))throw new SourceError('bad_response',200);
   return body.days.filter(day=>record(day)&&/^20\d{2}-\d{2}-\d{2}$/.test(day.date));
  },
  /**
   * One collected day of one board, or null when that day has no collection.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {{platform:string,board:string,date:string}} query Platform, board and Beijing date.
   * @returns {Promise<object|null>} The day view (`items[{position,work}]`).
   */
  async day(viewer,{platform,board,date}){
   if(!PLATFORMS.includes(platform)||typeof board!=='string'||!board.trim()||board.length>200||!/^20\d{2}-\d{2}-\d{2}$/.test(date))throw new SourceError('invalid');
   try{const view=await read(viewer,'/api/boards/period?'+new URLSearchParams({platform,board,period:'day',date}));if(!record(view)||!Array.isArray(view.items))throw new SourceError('bad_response',200);return view;}
   catch(error){if(error.code==='not_found')return null;throw error;}
  },
  /**
   * One work with its observations on one board, or null when the station does not know it there.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {{id:string,board?:string}} query Station work and board. Omit the board only for a private Fanqie snapshot.
   * @returns {Promise<{work:object,observations?:{observedAt:string,rank:number|null}[]}|null>} Work and optional board history, oldest first.
   */
  async work(viewer,{id,board}){
   if(socket&&board===undefined&&typeof id==='string'&&id.startsWith('fanqie:'))return fanqieSnapshot(viewer,{bookId:id.slice(7)});
   if(typeof id!=='string'||!/^[A-Za-z0-9:_.-]{1,200}$/.test(id)||typeof board!=='string'||!board.trim()||board.length>200)throw new SourceError('invalid');
   try{const body=await read(viewer,'/api/works/'+encodeURIComponent(id)+'?'+new URLSearchParams({board}));if(!record(body)||!record(body.work)||!Array.isArray(body.observations))throw new SourceError('bad_response',200);return body;}
   catch(error){if(error.code==='not_found')return null;throw error;}
  },
  /**
   * 抖音逐日: every drama's newest daily reading of its Douyin topic, with the day's gain and whether it is rising
   * (station `GET /api/douyin-topic/latest`, read once a Beijing day by the station).
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @returns {Promise<{status:object,items:{workId:string,hashtagId:string,day:string,viewCount:number|null,gain:number|null,rising:boolean}[]}|null>} The readings, or null when the station has no daily reader (503) yet.
   */
  async douyinLatest(viewer){
   try{const body=await read(viewer,'/api/douyin-topic/latest');if(!record(body)||!Array.isArray(body.items))throw new SourceError('bad_response',200);return body;}
   catch(error){if(error.upstream===503)return null;throw error;}
  },
  /**
   * One drama's Douyin topic day by day (station `GET /api/works/:id/douyin-topic/daily`).
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {{id:string,days?:number}} query Station work id and how many days back, 1–365 (default 30).
   * @returns {Promise<{workId:string,topicName:string|null,points:{day:string,viewCount:number|null,gain:number|null}[]}|null>} The curve, or null when the work is unknown (404) or the station has no daily reader (503).
   */
  async douyinDaily(viewer,{id,days=30}){
   if(typeof id!=='string'||!/^[A-Za-z0-9:_.-]{1,200}$/.test(id)||!Number.isInteger(days)||days<1||days>365)throw new SourceError('invalid');
   try{const body=await read(viewer,'/api/works/'+encodeURIComponent(id)+'/douyin-topic/daily?'+new URLSearchParams({days:String(days)}));if(!record(body)||!Array.isArray(body.points))throw new SourceError('bad_response',200);return body;}
   catch(error){if(error.code==='not_found'||error.upstream===503)return null;throw error;}
  },
  /**
   * One drama's Douyin clips (newest numbers and recent readings), its hot comments (text only, most-liked first) and
   * the 「观众在说」 note a Bot wrote. Any member may read it.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {{id:string,readings?:number,comments?:number}} query Work id, readings per clip (1–60, default 8) and comments (1–200, default 30).
   * @returns {Promise<{workId:string,collectedAt:string|null,nextDueAt:string|null,note:string|null,clips:object[],comments:object[],audience:object|null}|null>} The station's `DramaClips` with malformed clips and comments dropped, or null when the station does not collect clips (503) or has no such work (404).
   */
  async douyinClips(viewer,{id,readings=8,comments=30}){
   if(typeof id!=='string'||!/^[A-Za-z0-9:_.-]{1,200}$/.test(id)||!Number.isInteger(readings)||readings<1||readings>60||!Number.isInteger(comments)||comments<1||comments>200)throw new SourceError('invalid');
   let body;
   try{body=await read(viewer,'/api/works/'+encodeURIComponent(id)+'/douyin-clips?'+new URLSearchParams({readings:String(readings),comments:String(comments)}));}
   catch(error){if(error.code==='not_found'||error.upstream===503)return null;throw error;}
   if(!record(body)||!Array.isArray(body.clips)||!Array.isArray(body.comments))throw new SourceError('bad_response',200);
   return {...body,clips:body.clips.filter(clip=>record(clip)&&typeof clip.clipId==='string'&&typeof clip.title==='string'),
    comments:body.comments.filter(comment=>record(comment)&&typeof comment.text==='string'),audience:record(body.audience)&&typeof body.audience.text==='string'?body.audience:null};
  },
  /**
   * 题材: each topic's summed heat over the collected days of a window ending at the board's latest day.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {{platform:string,board?:string,windowDays:number,fresh?:boolean}} query Platform, board (default the preferred one), calendar days 1–90, and whether to recheck this viewer without the shared cache.
   * @returns {Promise<object|null>} Station `ThemeBoard`, or null when that board has no collection (station 404).
   */
  async themes(viewer,{platform,board,windowDays,fresh=false}){
   if(!PLATFORMS.includes(platform)||!Number.isInteger(windowDays)||windowDays<1||windowDays>90||board!==undefined&&(typeof board!=='string'||!board.trim()||board.length>200))throw new SourceError('invalid');
   const search=new URLSearchParams({platform,windowDays:String(windowDays)});if(board)search.set('board',board);
   try{
    const path='/api/boards/themes?'+search,body=fresh?await call('GET',path,{headers:who(viewer)}):await read(viewer,path);
    if(!record(body)||!Array.isArray(body.themes)||!Array.isArray(body.days))throw new SourceError('bad_response',200);
    return body;
   }
   catch(error){if(error.code==='not_found')return null;throw error;}
  },
  /** Read 红果's collected-catalog topics without falling back to the board-only endpoint.
   * @param {{session:string,account:string,name:string,role:string}} viewer The resolved viewer.
   * @param {{windowDays:number}} query Inclusive window of 1–90 Beijing calendar days.
   * @returns {Promise<object|null>} Validated topic summary, or null when the endpoint is unavailable.
   */
  async catalogThemes(viewer,{windowDays}){
   if(!Number.isInteger(windowDays)||windowDays<1||windowDays>90)throw new SourceError('invalid');
   try{
    const body=await call('GET','/api/catalog/hongguo/themes?'+new URLSearchParams({windowDays:String(windowDays)}),{headers:who(viewer)});
    if(!catalogThemesAnswer(body,windowDays))throw new SourceError('bad_response',200);
    return body;
   }catch(error){if(error.code==='not_found')return null;throw error;}
  },
  /** Read one page of a collected topic using the caller's station identity.
   * @param {{session:string,account:string,name:string,role:string}} viewer The resolved viewer.
   * @param {{topicId:string,page?:number,limit?:number}} query Topic ID and one-based page of up to 100 works.
   * @returns {Promise<object|null>} Validated page, or null when the topic is absent.
   */
  async catalogThemeWorks(viewer,{topicId,page=1,limit=50}){
   if(typeof topicId!=='string'||!/^[a-z0-9-]{1,120}$/.test(topicId)||!pageOK(page,limit))throw new SourceError('invalid');
   const query=new URLSearchParams({page:String(page),limit:String(limit)});
   try{
    const body=await call('GET','/api/catalog/hongguo/themes/'+encodeURIComponent(topicId)+'/works?'+query,{headers:who(viewer)});
    if(!catalogWorksAnswer(body,topicId,page,limit))throw new SourceError('bad_response',200);
    return body;
   }catch(error){if(error.code==='not_found')return null;throw error;}
  },
  /** Read ADX topic summaries under the viewer's own identity, with no shared result cache.
   * @param {{session:string,account:string,name:string,role:string}} viewer The resolved viewer.
   * @param {{windowDays:number,endDate?:string,page?:number,limit?:number,direction?:string}} query Window and page.
   * @returns {Promise<object|null>} Validated page, or null when the station has no endpoint.
   */
  async adxThemes(viewer,{windowDays,endDate,page=1,limit=50,direction}={}){
   if(![7,30].includes(windowDays)||endDate!==undefined&&!adxDay(endDate)||!pageOK(page,limit)||limit>50||direction!==undefined&&direction!=='hit')throw new SourceError('invalid');
   const query=new URLSearchParams({windowDays:String(windowDays),page:String(page),limit:String(limit)});
   if(endDate)query.set('endDate',endDate);if(direction)query.set('direction',direction);
   try{const body=await call('GET','/api/adx/themes?'+query,{headers:who(viewer),wait:1800});
    if(!adxThemesAnswer(body,windowDays,endDate,page,limit,direction))throw new SourceError('bad_response',200);return body;
   }catch(error){if(error.code==='not_found')return null;throw error;}
  },
  /** Read one page of source-specific ADX works, without matching titles to other platforms.
   * @param {{session:string,account:string,name:string,role:string}} viewer The resolved viewer.
   * @param {{topicId:string,windowDays:number,endDate?:string,page?:number,limit?:number}} query Topic, window and page.
   * @returns {Promise<object|null>} Validated page, or null when the endpoint or topic is unavailable.
   */
  async adxThemeWorks(viewer,{topicId,windowDays,endDate,page=1,limit=20}){
   if(!adxId(topicId)||![7,30].includes(windowDays)||endDate!==undefined&&!adxDay(endDate)||!pageOK(page,limit)||limit>50)throw new SourceError('invalid');
   const query=new URLSearchParams({windowDays:String(windowDays),page:String(page),limit:String(limit)});if(endDate)query.set('endDate',endDate);
   try{const body=await call('GET','/api/adx/themes/'+encodeURIComponent(topicId)+'/works?'+query,{headers:who(viewer),wait:1800});
    if(!adxThemeWorksAnswer(body,topicId,windowDays,endDate,page,limit))throw new SourceError('bad_response',200);return body;
   }catch(error){if(error.code==='not_found')return null;throw error;}
  },
  /** Read one page of Fanqie works carrying a topic; only source-verified book IDs become links.
   * @param {{session:string,account:string,name:string,role:string}} viewer The resolved viewer.
   * @param {{topicId:string,page?:number,limit?:number}} query Topic ID and one-based page of at most 50 works.
   * @returns {Promise<object|null>} Candidates with their topic evidence, or null when the interface is unavailable.
   */
  async fanqieTopicWorks(viewer,{topicId,page=1,limit=20}){
   if(typeof topicId!=='string'||!/^[a-z0-9-]{1,120}$/.test(topicId)||topicId==='unclassified'||!pageOK(page,limit)||limit>50)throw new SourceError('invalid');
   const query=new URLSearchParams({platform:'fanqie',origin:'live',tag:topicId,sort:'recent',page:String(page),limit:String(limit)});
   try{
    const body=await call('GET','/api/works?'+query,{headers:who(viewer)});
    if(!record(body)||!count(body.total)||body.page!==page||body.limit!==limit||!Array.isArray(body.items)||body.items.length>limit||body.items.length>body.total)throw new SourceError('bad_response',200);
    const items=body.items.map(item=>{
     if(!record(item)||item.platform!=='fanqie'||item.kind!=='novel'||item.origin!=='live'||!(item.title===null||typeof item.title==='string'&&item.title.length<=500))throw new SourceError('bad_response',200);
     const matches=Array.isArray(item.topics)?item.topics.filter(topic=>record(topic)&&topic.id===topicId&&typeof topic.evidence==='string'&&topic.evidence.trim()):[];
     const match=matches.find(topic=>topic.source==='platform')??matches.find(topic=>topic.source==='text');
     const evidence=match?.source??null,evidenceText=match?.evidence.slice(0,200)??null;
     const bookId=typeof item.sourceId==='string'&&/^\d{1,30}$/.test(item.sourceId)&&item.id==='fanqie:'+item.sourceId
      &&item.sourceUrl==='https://fanqienovel.com/page/'+item.sourceId?item.sourceId:null;
     const observedAt=typeof item.observedAt==='string'&&Number.isFinite(Date.parse(item.observedAt))?item.observedAt:null;
     return {title:item.title,evidence,evidenceText,bookId,observedAt};
    });
    return {items,total:body.total,page,limit};
   }catch(error){if(error.code==='not_found')return null;throw error;}
  },
  /**
   * The 数据榜 filter choices the station's web page, the desktop and this console all draw: 大类, the platforms in
   * order with their lists, the default platform and list, and the longest 自选 range.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @returns {Promise<{categories:{id:string,label:string,hint:string|null}[],platforms:{id:string,label:string,categories:boolean,lists:{id:string,label:string,kind:string,category:string|null}[],defaultList:string}[],defaults:{platform:string,list:string},maxRangeDays:number}>} Station `RankOptions`, without platforms, lists or 大类 this console does not know.
   */
  async rankOptions(viewer){
   const body=await read(viewer,'/api/rank/options');
   if(!record(body)||!Array.isArray(body.categories)||!Array.isArray(body.platforms)||!record(body.defaults)||!Number.isInteger(body.maxRangeDays)||body.maxRangeDays<1)throw new SourceError('bad_response',200);
   const categories=body.categories.filter(item=>record(item)&&RANK_CATEGORIES.includes(item.id)&&typeof item.label==='string');
   const platforms=body.platforms.filter(item=>record(item)&&PLATFORMS.includes(item.id)&&typeof item.label==='string'&&Array.isArray(item.lists)).map(item=>({...item,categories:item.categories===true,
    lists:item.lists.filter(list=>record(list)&&typeof list.id==='string'&&list.id&&typeof list.label==='string'&&RANK_KINDS.includes(list.kind)).map(list=>({...list,category:RANK_CATEGORIES.includes(list.category)?list.category:null}))}));
   if(!platforms.length)throw new SourceError('bad_response',200);
   return {categories,platforms,defaults:body.defaults,maxRangeDays:body.maxRangeDays};
  },
  /**
   * One board over a range of Beijing dates, or its latest collected day without one.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {{platform:string,board:string,from?:string,to?:string,category?:string|null}} query Platform, board, both ends of the range or neither, and the 大类 to keep (红果 and 抖音 only).
   * @returns {Promise<object|null>} The station's `BoardPeriodView` (`period` day or range), or null when nothing was collected then (station 404).
   */
  async period(viewer,{platform,board,from,to,category=null}){
   if(!PLATFORMS.includes(platform)||typeof board!=='string'||!board.trim()||board.length>200||!rangeOK(from,to,true)||category!==null&&!RANK_CATEGORIES.includes(category))throw new SourceError('invalid');
   const query=new URLSearchParams({platform,board});
   if(from){query.set('from',from);query.set('to',to);}
   if(category)query.set('category',category);
   let view;
   try{view=await read(viewer,'/api/boards/period?'+query);}
   catch(error){if(error.code==='not_found')return null;throw error;}
   if(!record(view)||!Array.isArray(view.items))throw new SourceError('bad_response',200);
   return view;
  },
  /**
   * One page of a platform's 全部收录: every work the station collected there, by heat or by last collection.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {{platform:string,sort:'heat'|'recent',page:number,limit:number,category?:string|null,from?:string,to?:string,q?:string}} query Platform, order, page (from 1) and size (1–100), 大类 (红果 only), first-collected dates (either end may be left out) and a title search.
   * @returns {Promise<{items:object[],total:number,page:number,limit:number}>} The station's `CatalogResponse`; each item carries `firstCollectedAt`.
   */
  async collected(viewer,{platform,sort,page,limit,category=null,from,to,q=''}){
   if(!PLATFORMS.includes(platform)||!['heat','recent'].includes(sort)||!pageOK(page,limit)||category!==null&&!RANK_CATEGORIES.includes(category)||!rangeOK(from,to,false)||typeof q!=='string'||q.length>200)throw new SourceError('invalid');
   const query=new URLSearchParams({platform,origin:'live',sort,page:String(page),limit:String(limit)});
   for(const [key,value] of Object.entries({category,from,to,q:q.trim()}))if(value)query.set(key,value);
   const body=await read(viewer,'/api/works?'+query);
   if(!record(body)||!Array.isArray(body.items)||!Number.isSafeInteger(body.total))throw new SourceError('bad_response',200);
   return {...body,items:body.items.filter(item=>record(item)&&typeof item.id==='string')};
  },
  /**
   * 抖音日增榜: dramas ranked by how much their Douyin topic gained over the chosen days, from the daily topic readings.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {{from?:string,to?:string,category?:string|null}} query Both ends of the range or neither (the latest day with a reading), and the 大类 to keep.
   * @returns {Promise<object|null>} The station's `DouyinGainBoard`, or null when there is no reading then (404) or the station reads no topics (503).
   */
  async douyinGain(viewer,{from,to,category=null}){
   if(!rangeOK(from,to,true)||category!==null&&!RANK_CATEGORIES.includes(category))throw new SourceError('invalid');
   const query=new URLSearchParams();
   if(from){query.set('from',from);query.set('to',to);}
   if(category)query.set('category',category);
   let body;
   try{body=await read(viewer,'/api/douyin-topic/board'+(query.size?'?'+query:''));}
   catch(error){if(error.code==='not_found'||error.upstream===503)return null;throw error;}
   if(!record(body)||!Array.isArray(body.items)||!Array.isArray(body.days))throw new SourceError('bad_response',200);
   return {...body,items:body.items.filter(item=>record(item)&&record(item.work)&&typeof item.work.id==='string')};
  },
  /**
   * One page of Douyin's 全部收录: every drama seen in the daily topic readings or in a member's Douyin search.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {{sort:'heat'|'gain'|'recent',page:number,limit:number,category?:string|null,from?:string,to?:string,q?:string}} query Order, page and size (1–100), 大类, first-collected dates (either end may be left out) and a search over drama, topic and 合集 names.
   * @returns {Promise<{items:object[],total:number,page:number,limit:number,latestReadingDay?:string|null}|null>} The station's `DouyinCollectionPage` (`latestReadingDay` is the newest topic reading day), or null when the station reads no topics (503).
   */
  async douyinCollection(viewer,{sort,page,limit,category=null,from,to,q=''}){
   if(!['heat','gain','recent'].includes(sort)||!pageOK(page,limit)||category!==null&&!RANK_CATEGORIES.includes(category)||!rangeOK(from,to,false)||typeof q!=='string'||q.length>200)throw new SourceError('invalid');
   const query=new URLSearchParams({sort,page:String(page),limit:String(limit)});
   for(const [key,value] of Object.entries({category,from,to,q:q.trim()}))if(value)query.set(key,value);
   let body;
   try{body=await read(viewer,'/api/douyin-collection?'+query);}
   catch(error){if(error.upstream===503)return null;throw error;}
   if(!record(body)||!Array.isArray(body.items)||!Number.isSafeInteger(body.total))throw new SourceError('bad_response',200);
   return {...body,items:body.items.filter(item=>record(item)&&typeof item.id==='string'&&typeof item.title==='string')};
  },
  /**
   * One drama of Douyin's 全部收录 day by day: its topic reading and gain, and the posts seen in search.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {{id:string,days?:number}} query The drama's id in Douyin's 全部收录 and how many days back, 1–365 (default 30).
   * @returns {Promise<{id:string,days:{day:string,views:number|null,gain:number|null,posts:number|null,likes:number|null,episodes:number|null}[]}|null>} Days oldest first, or null when the drama is not collected (404) or the station reads no topics (503).
   */
  async douyinDays(viewer,{id,days=30}){
   if(typeof id!=='string'||!/^[A-Za-z0-9:_.-]{1,200}$/.test(id)||!Number.isInteger(days)||days<1||days>365)throw new SourceError('invalid');
   let body;
   try{body=await read(viewer,'/api/douyin-collection/'+encodeURIComponent(id)+'/days?'+new URLSearchParams({days:String(days)}));}
   catch(error){if(error.code==='not_found'||error.upstream===503)return null;throw error;}
   if(!record(body)||!Array.isArray(body.days))throw new SourceError('bad_response',200);
   return {...body,days:body.days.filter(day=>record(day)&&/^20\d{2}-\d{2}-\d{2}$/.test(day.day))};
  },
  /**
   * Each platform's collector state (administrators only; the station refuses others with 403).
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @returns {Promise<object[]>} Collector states.
   */
  async collectors(viewer){
   const body=await call('GET','/api/collectors',{headers:who(viewer)});
   if(!Array.isArray(body))throw new SourceError('bad_response',200);
   return body.filter(record);
  },
  /**
   * The collection interval (administrators only).
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @returns {Promise<{intervalHours:number}>} Settings.
   */
  async settings(viewer){
   const body=await call('GET','/api/admin/settings',{headers:who(viewer)});
   if(!record(body)||!Number.isFinite(body.intervalHours))throw new SourceError('bad_response',200);
   return body;
  },
  /**
   * Change the collection interval (administrators only); sent with the site's own origin for the station's write check.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {{intervalHours:number}} settings Whole hours, 1–168.
   * @param {{origin:string}} context The site's public origin, sent as `Origin` in origin mode (the socket needs none).
   * @returns {Promise<object>} Saved settings.
   */
  async saveSettings(viewer,{intervalHours},{origin:publicOrigin}){
   if(!Number.isInteger(intervalHours)||intervalHours<1||intervalHours>168||typeof publicOrigin!=='string'||!publicOrigin)throw new SourceError('invalid');
   return call('PUT','/api/admin/settings',{body:{intervalHours},headers:writeHeaders(viewer,publicOrigin)});
  },
  /**
   * Start one platform's collection now (administrators only).
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {string} platform Platform.
   * @param {{origin:string}} context The site's public origin, sent as `Origin` in origin mode (the socket needs none).
   * @returns {Promise<object>} The station's answer.
   */
  async collect(viewer,platform,{origin:publicOrigin}){
   if(!PLATFORMS.includes(platform)||typeof publicOrigin!=='string'||!publicOrigin)throw new SourceError('invalid');
   return call('POST','/api/collectors/'+platform+'/run',{body:{},headers:writeHeaders(viewer,publicOrigin),accept:[200,202]});
  },
  /**
   * The Douyin accounts the station searches with (administrators only): each account's label, pause and last login
   * check. The station keeps no cookie, so none is ever in this answer.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @returns {Promise<{identities:object[],maxIdentities:number,rotationPausedUntil:string|null,manageable:boolean,pauseMinutes:number,damaged?:true}>} The station's `DouyinIdentityList`.
   */
  async douyinAccounts(viewer){
   const body=await call('GET','/api/admin/douyin-identity',{headers:who(viewer)});
   if(!record(body)||!Array.isArray(body.identities))throw new SourceError('bad_response',200);
   return {...body,identities:body.identities.filter(item=>record(item)&&typeof item.id==='string')};
  },
  /**
   * Change the Douyin accounts (administrators only). `add` passes the pasted cookie to the station once; it is not kept,
   * returned or logged here. `check` waits for DTK's login check (up to 90 seconds at the station).
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {{action:'add'|'check'|'resume'|'remove'|'repair',id?:string,cookie?:string,userAgent?:string,label?:string}} change The action; `id` for check and remove (resume without one also lifts DTK's own rotation pause); cookie, optional user-agent and label for add.
   * @param {{origin:string}} context The site's public origin, sent as `Origin` in origin mode (the socket needs none).
   * @returns {Promise<object>} The station's new account list, with `added`, `removed` or `repaired` as it says.
   */
  async douyinAccount(viewer,{action,id,cookie,userAgent,label},{origin:publicOrigin}){
   const idOK=typeof id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(id),text=(value,max)=>value===undefined||typeof value==='string'&&value.length<=max;
   if(typeof publicOrigin!=='string'||!publicOrigin||!['add','check','resume','remove','repair'].includes(action)
    ||(action==='check'||action==='remove')&&!idOK||action==='resume'&&id!==undefined&&!idOK
    ||action==='add'&&(typeof cookie!=='string'||!cookie.trim()||!text(cookie,16_384)||!text(userAgent,1_024)||!text(label,100)))throw new SourceError('invalid');
   const headers=writeHeaders(viewer,publicOrigin);
   if(action==='add')return call('POST','/api/admin/douyin-identity',{body:{cookie,...userAgent?{userAgent}:{},...label?{label}:{}},headers,accept:[201],wait:120_000});
   if(action==='check')return call('POST','/api/admin/douyin-identity/check',{body:{id},headers,wait:120_000});
   if(action==='resume')return call('POST','/api/admin/douyin-identity/resume',{body:id===undefined?{}:{id},headers});
   if(action==='remove')return call('DELETE','/api/admin/douyin-identity/'+encodeURIComponent(id),{headers,wait:60_000});
   return call('POST','/api/admin/douyin-identity/reset',{body:{},headers});
  },
  /**
   * The 绿泡泡 collector on the Mac (administrators only): its state, last heartbeat and success, WeChat's login, the
   * login window screenshot it last uploaded and the commands still waiting for it.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @returns {Promise<object|null>} The station's `LvpaopaoAdminStatus`, or null when the station has no 绿泡泡 collector (404).
   */
  async lvpaopao(viewer){
   let body;
   try{body=await call('GET','/api/admin/lvpaopao',{headers:who(viewer)});}
   catch(error){if(error.code==='not_found')return null;throw error;}
   if(!record(body)||typeof body.state!=='string')throw new SourceError('bad_response',200);
   return body;
  },
  /**
   * The login window screenshot the 绿泡泡 collector last uploaded (administrators only).
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @returns {Promise<Buffer|null>} PNG bytes, or null when there is none now.
   */
  async lvpaopaoScreen(viewer){
   try{
    const png=await call('GET','/api/admin/lvpaopao/login-screen',{headers:who(viewer),bytes:true});
    // Only a PNG is passed on to the page, whatever else answered.
    return png.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))?png:null;
   }catch(error){if(error.code==='not_found')return null;throw error;}
  },
  /**
   * Ask the 绿泡泡 collector to open WeChat's login window (administrators only); it takes the command at its next
   * heartbeat and then uploads the screenshot.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {'start-login'|'collect-now'} action The command.
   * @param {{origin:string}} context The site's public origin, sent as `Origin` in origin mode (the socket needs none).
   * @returns {Promise<object>} The queued command.
   */
  async lvpaopaoCommand(viewer,action,{origin:publicOrigin}){
   if(!['start-login','collect-now'].includes(action)||typeof publicOrigin!=='string'||!publicOrigin)throw new SourceError('invalid');
   return call('POST','/api/admin/lvpaopao/commands',{body:{action},headers:writeHeaders(viewer,publicOrigin),accept:[200,202]});
  },
  /**
   * Attach the right Douyin topic to one reserve drama when search found none or the wrong one; the station reads its
   * counts at once. Any member may, as on the station's 储备看板.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {{workId:string,hashtagId:string}} topic The drama (`hongguo:<id>`) and the topic's numeric id.
   * @param {{origin:string}} context The site's public origin, sent as `Origin` in origin mode (the socket needs none).
   * @returns {Promise<object>} The station's topic check: state, name and views.
   */
  async topic(viewer,{workId,hashtagId},{origin:publicOrigin}){
   if(typeof workId!=='string'||!/^hongguo:\d{1,32}$/.test(workId)||typeof hashtagId!=='string'||!/^\d{1,32}$/.test(hashtagId)
    ||typeof publicOrigin!=='string'||!publicOrigin)throw new SourceError('invalid');
   return call('POST','/api/hits/'+encodeURIComponent(workId)+'/douyin-topic',{body:{hashtagId},headers:writeHeaders(viewer,publicOrigin)});
  },
  /**
   * The reserve board: summary counts (剧本储备, 今日新增, 排队, 转写中, …), `total` items for the filter and one page of them with their transcription job and script.
   * @param {{session:string,account:string,name:string,role:string}} viewer Viewer (`dataViewer(ctx)`).
   * @param {{filter?:string,q?:string,page?:number,limit?:number}} [query] filter all|script|active|queued|failed|rejected, limit 1–200 (default 200 here).
   * @returns {Promise<object>} Station `HitBoard`.
   */
  async hits(viewer,{filter='all',q,page=1,limit=200}={}){
   if(!['all','script','active','queued','failed','rejected'].includes(filter)||!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(limit)||limit<1||limit>200||q!==undefined&&(typeof q!=='string'||q.length>100))throw new SourceError('invalid');
   const query=new URLSearchParams({filter,page:String(page),limit:String(limit)});if(q)query.set('q',q);
   const body=await read(viewer,'/api/hits/board?'+query);
   if(!record(body)||!record(body.summary)||!Array.isArray(body.items))throw new SourceError('bad_response',200);
   return body;
  },
 };
}

const PLATFORM_NAMES=['win32','darwin','linux','unknown'];
/**
 * The computers this viewer's account is signed in on (gateway route `/api/desktop/devices`), for 我的电脑.
 * @param {{origin:string,cookieName:string,fetch?:typeof fetch,timeoutMs?:number}} options Loopback gateway origin, cookie name and test seams.
 * @returns {{list:(cookie:string)=>Promise<{id:string,name:string,platform:string,lastSeenAt:number|null,online:boolean}[]>}} Reader.
 */
export function createComputersSource({origin,cookieName,fetch:request=globalThis.fetch,timeoutMs=10_000}){
 const call=jsonCaller({origin,fetch:request,timeoutMs});
 return {
  /**
   * The account's computers with whether each is connected now; the gateway answers only for the signed-in account.
   * @param {string} cookie Viewer's session cookie value.
   * @returns {Promise<{id:string,name:string,platform:string,lastSeenAt:number|null,online:boolean}[]>} Computers as the gateway lists them.
   */
  async list(cookie){
   const body=await call('GET','/api/desktop/devices',{cookie:cookieHeader(cookieName,cookie)});
   if(!record(body)||!Array.isArray(body.devices))throw new SourceError('bad_response',200);
   return body.devices.filter(device=>record(device)&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(device.id)&&typeof device.name==='string'&&device.name.length<=80).slice(0,1000)
    .map(device=>({id:device.id,name:device.name,platform:PLATFORM_NAMES.includes(device.platform)?device.platform:'unknown',lastSeenAt:Number.isSafeInteger(device.lastSeenAt)?device.lastSeenAt:null,online:device.state==='online'}));
  },
 };
}

/**
 * The outside agents (Claude Code, Codex, …) the viewer connected to the gateway's MCP door, and disconnecting one (owner
 * 12-11: who is connected must show, with a way to disconnect, before the door goes to production). The gateway answers
 * only for the signed-in account; a door that is not on answers 503 `mcp_not_configured`, and a gateway from before the
 * door 404: then there is nothing to list.
 * @param {{origin:string,cookieName:string,fetch?:typeof fetch,timeoutMs?:number}} options Loopback gateway origin, cookie name and test seams.
 * @returns {{list:Function,disconnect:Function}} The source; refusals throw `SourceError`.
 */
export function createAgentConnectionsSource({origin,cookieName,fetch:request=globalThis.fetch,timeoutMs=8_000}){
 const call=jsonCaller({origin,fetch:request,timeoutMs});
 const when=value=>Number.isSafeInteger(value)&&value>0;
 return {
  /**
   * The viewer's connected agents, last used first. Older gateways omit the scope of the grant.
   * @param {string} cookie Viewer's session cookie value.
   * @returns {Promise<{items:{id:string,agent:string,scope:string|null,connectedAt:number,lastUsedAt:number|null}[],mcpUrl:string|null}|null>} The connections and
   * the door's address, or null when the door is not on or the gateway has none.
   */
  async list(cookie){
   let body;
   try{body=await call('GET','/api/muse/agent-connections',{cookie:cookieHeader(cookieName,cookie)});}
   catch(error){if(error?.upstream===503&&error.detail==='mcp_not_configured'||error?.upstream===404)return null;throw error;}
   if(!record(body)||!Array.isArray(body.items))throw new SourceError('bad_response',200);
   const url=typeof body.mcp_url==='string'&&/^https?:\/\/[^\s"'<>]{1,300}$/.test(body.mcp_url)?body.mcp_url:null;
   return {mcpUrl:url,items:body.items.filter(item=>record(item)&&typeof item.id==='string'&&/^[0-9a-f]{12}$/.test(item.id)&&typeof item.agent==='string'&&when(item.connected_at)).slice(0,50)
    .map(item=>({id:item.id,agent:item.agent.slice(0,80).trim()||'智能体',scope:typeof item.scope==='string'?item.scope:null,connectedAt:item.connected_at,lastUsedAt:when(item.last_used_at)?item.last_used_at:null}))};
  },
  /**
   * Disconnect one of the viewer's agents; its credentials stop working at once.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} id Connection id.
   * @param {string} publicOrigin The site's public origin, which the gateway asks of every change.
   * @returns {Promise<{id:string,agent:string}>} The connection disconnected.
   */
  async disconnect(cookie,id,publicOrigin){
   if(typeof id!=='string'||!/^[0-9a-f]{12}$/.test(id))throw new SourceError('invalid');
   const body=await call('POST','/api/muse/agent-connections/'+id+'/disconnect',{cookie:cookieHeader(cookieName,cookie),headers:{origin:publicOrigin}});
   if(!record(body))throw new SourceError('bad_response',200);
   return {id,agent:typeof body.agent==='string'&&body.agent.trim()?body.agent.slice(0,80).trim():'智能体'};
  },
 };
}

/**
 * Signed links to generation outputs (gateway route `POST /api/muse/gen/media`), asked for with the viewer's own sign-in,
 * so the gateway decides whose outputs this viewer may open; the console never sees a storage path.
 * @param {{origin:string,cookieName:string,fetch?:typeof fetch,timeoutMs?:number}} options Loopback gateway origin, cookie name and test seams.
 * @returns {{sign:(cookie:string,refs:string[],size:'thumb'|'full',context:{origin:string})=>Promise<Map<string,{url:string,kind:string|null}>>}} Signer.
 */
export function createMediaSource({origin,cookieName,fetch:request=globalThis.fetch,timeoutMs=10_000}){
 const call=jsonCaller({origin,fetch:request,timeoutMs});
 return {
  /**
   * Links for up to 120 output refs; refs the viewer may not open, or that have no file, are left out of the answer.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string[]} refs Output refs (`go_…`).
   * @param {'thumb'|'full'} size A small preview or the file itself.
   * @param {{origin:string}} context The gateway's public origin, sent as `Origin` for its same-origin check on every POST.
   * @returns {Promise<Map<string,{url:string,kind:string|null}>>} Signed https links by ref, valid for about an hour.
   */
  async sign(cookie,refs,size,{origin:publicOrigin}){
   const wanted=[...new Set(refs.filter(ref=>typeof ref==='string'&&/^go_[0-9a-f]{24}_[0-9]{1,2}$/.test(ref)))].slice(0,120);
   if(!wanted.length||!['thumb','full'].includes(size))return new Map();
   const body=await call('POST','/api/muse/gen/media',{cookie:cookieHeader(cookieName,cookie),body:{refs:wanted,size},headers:{origin:publicOrigin}});
   if(!record(body)||!Array.isArray(body.items))throw new SourceError('bad_response',200);
   const links=new Map();
   for(const item of body.items){
    if(!record(item)||item.ok!==true||!wanted.includes(item.ref)||typeof item.url!=='string'||item.url.length>4096)continue;
    let url;try{url=new URL(item.url);}catch{continue;}
    if(url.protocol==='https:')links.set(item.ref,{url:url.href,kind:typeof item.kind==='string'?item.kind:null});
   }
   return links;
  },
 };
}
