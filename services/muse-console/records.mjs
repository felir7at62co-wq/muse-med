/** Read-only queries over the exported model-request metadata. All times are epoch milliseconds. */
import {DatabaseSync} from 'node:sqlite';
import {dayStart} from './export.mjs';

const FAILED="(outcome='failed' OR http_status>=400)";

/**
 * Open the export database for reading.
 * @param {string} path Export database written by `export.mjs`.
 * @returns {DatabaseSync} Read-only handle that waits briefly while the exporter writes.
 */
export function openRecords(path){
 const db=new DatabaseSync(path,{readOnly:true});
 db.exec('PRAGMA busy_timeout=3000');
 return db;
}

function where({from,to,accountIds,provider,model,status}){
 const clauses=['started_at>=?','started_at<?'],params=[from,to];
 if(accountIds){
  if(!accountIds.length)return {sql:'0',params:[]};
  clauses.push(`account_id IN (${accountIds.map(()=>'?').join(',')})`);params.push(...accountIds);
 }
 if(provider){clauses.push('provider=?');params.push(provider);}
 if(model){clauses.push('model=?');params.push(model);}
 if(status==='failed')clauses.push(FAILED);
 else if(status==='active')clauses.push("outcome='active'");
 else if(status==='interrupted')clauses.push("outcome='interrupted'");
 else if(status==='completed')clauses.push(`outcome='completed' AND NOT ${FAILED}`);
 return {sql:clauses.join(' AND '),params};
}

function dailyWhere({from,to,accountIds,provider,model}){
 const clauses=['day_start>=?','day_start<?'],params=[dayStart(from),to];
 if(accountIds){
  if(!accountIds.length)return {sql:'0',params:[]};
  clauses.push(`account_id IN (${accountIds.map(()=>'?').join(',')})`);params.push(...accountIds);
 }
 if(provider){clauses.push('provider=?');params.push(provider);}
 if(model){clauses.push('model=?');params.push(model);}
 return {sql:clauses.join(' AND '),params};
}

// Token sums of grouped rows; cache reads are part of the input.
const noTokens=()=>({input:0,output:0,cacheRead:0});
const addTokens=(sum,group)=>{sum.input+=Number(group.input_tokens??0);sum.output+=Number(group.output_tokens??0);sum.cacheRead+=Number(group.cache_read_tokens??0);return sum;};

function priced(groups,prices){
 let known=0,unpriced=0;
 for(const group of groups){const value=prices.cost(group);if(value===null)unpriced+=group.requests;else known+=value;}
 return {yuan:known,unpricedRequests:unpriced};
}

/**
 * Totals for whole Asia/Shanghai days, read from the per-day table the exporter maintains.
 * @param {DatabaseSync} db Export database.
 * @param {object} prices Price lookup from `prices.mjs`.
 * @param {{from:number,to:number,accountIds?:string[]|null,provider?:string,model?:string}} range Range widened to the start of `from`'s day, and optional restrictions.
 * @returns {{requests:number,people:number,failed:number,active:number,tokens:{input:number,output:number,cacheRead:number},cost:{yuan:number,unpricedRequests:number}}} Totals; `cost` is the price-table estimate, which the pages do not show: chat's money comes from the gateway's ledger.
 */
export function summary(db,prices,range){
 const {sql,params}=dailyWhere(range);
 const totals=db.prepare(`SELECT sum(requests) requests,count(DISTINCT account_id) people,sum(failed) failed,sum(active) active FROM daily WHERE ${sql}`).get(...params);
 const groups=db.prepare(`SELECT provider,model,sum(requests) requests,sum(input_tokens) input_tokens,sum(cache_read_tokens) cache_read_tokens,sum(output_tokens) output_tokens FROM daily WHERE ${sql} GROUP BY provider,model`).all(...params);
 return {requests:Number(totals.requests??0),people:Number(totals.people??0),failed:Number(totals.failed??0),active:Number(totals.active??0),tokens:groups.reduce(addTokens,noTokens()),cost:priced(groups,prices)};
}

// The column of the per-day table that counts the requests of a status.
const DAILY_COUNT=Object.freeze({'':'requests',failed:'failed',active:'active'});

/**
 * How many requests match, added up from the per-day table: counting a month of requests one by one takes seconds.
 * @param {DatabaseSync} db Export database.
 * @param {{from:number,to:number,accountIds?:string[]|null,provider?:string,model?:string,status?:string}} filters As `list` takes them, over a range that ends at a day's end or now.
 * @returns {number|null} The count, or null when only the requests themselves can say: a status the table does not keep, or a range that starts inside a day.
 */
export function countByDay(db,filters){
 const column=DAILY_COUNT[filters.status??''];
 if(column===undefined||filters.from!==dayStart(filters.from))return null;
 const {sql,params}=dailyWhere(filters);
 return Number(db.prepare(`SELECT sum(${column}) n FROM daily WHERE ${sql}`).get(...params).n??0);
}

/**
 * One page of requests, newest first.
 * @param {DatabaseSync} db Export database.
 * @param {object} prices Price lookup.
 * @param {{from:number,to:number,accountIds?:string[]|null,provider?:string,model?:string,status?:string,before?:{startedAt:number,id:string}|null,after?:{startedAt:number,id:string}|null,ids?:string[]|null,limit?:number,offset?:number,count?:boolean}} filters Filters, rows to skip and whether to count every match (a numbered page), keyset cursors (`before` older, `after` newer than a row) and `ids` to read only those rows.
 * @returns {{rows:object[],next:{startedAt:number,id:string}|null,total?:number}} Rows with an estimated cost each, the cursor for the next page and, with `count`, how many requests match.
 */
export function list(db,prices,filters){
 const limit=Math.min(Math.max(filters.limit??100,1),10_000);
 const {sql,params}=where(filters);
 let cursor='';
 if(filters.before){cursor=' AND (started_at<? OR (started_at=? AND id<?))';params.push(filters.before.startedAt,filters.before.startedAt,filters.before.id);}
 if(filters.after){cursor+=' AND (started_at>? OR (started_at=? AND id>?))';params.push(filters.after.startedAt,filters.after.startedAt,filters.after.id);}
 if(filters.ids){if(!filters.ids.length)return {rows:[],next:null};cursor+=` AND id IN (${filters.ids.map(()=>'?').join(',')})`;params.push(...filters.ids);}
 const skip=Math.max(0,Math.floor(filters.offset??0)||0);
 const rows=db.prepare(`SELECT * FROM requests WHERE ${sql}${cursor} ORDER BY started_at DESC,id DESC LIMIT ${limit+1} OFFSET ${skip}`).all(...params);
 const page=rows.slice(0,limit).map(row=>({...row,failed:row.outcome==='failed'||Number(row.http_status)>=400,cost:prices.cost({...row})}));
 const last=page.at(-1);
 const total=()=>(cursor?null:countByDay(db,filters))??Number(db.prepare(`SELECT count(*) n FROM requests WHERE ${sql}${cursor}`).get(...params).n);
 return {rows:page,next:rows.length>limit&&last?{startedAt:last.started_at,id:last.id}:null,...filters.count?{total:total()}:{}};
}

/**
 * Spend and volume per account for whole Asia/Shanghai days.
 * @param {DatabaseSync} db Export database.
 * @param {object} prices Price lookup.
 * @param {{from:number,to:number,accountIds?:string[]|null}} range Range widened to the start of `from`'s day.
 * @returns {Map<string,{requests:number,failed:number,tokens:{input:number,output:number,cacheRead:number},yuan:number,unpricedRequests:number}>} Per-account totals.
 */
export function byAccount(db,prices,range){
 const {sql,params}=dailyWhere(range);
 const result=new Map();
 for(const group of db.prepare(`SELECT account_id,provider,model,sum(requests) requests,sum(failed) failed,sum(input_tokens) input_tokens,sum(cache_read_tokens) cache_read_tokens,sum(output_tokens) output_tokens FROM daily WHERE ${sql} GROUP BY account_id,provider,model`).all(...params)){
  const entry=result.get(group.account_id)??{requests:0,failed:0,tokens:noTokens(),yuan:0,unpricedRequests:0};
  const value=prices.cost(group);
  entry.requests+=Number(group.requests);entry.failed+=Number(group.failed??0);addTokens(entry.tokens,group);
  if(value===null)entry.unpricedRequests+=Number(group.requests);else entry.yuan+=value;
  result.set(group.account_id,entry);
 }
 return result;
}

/**
 * Spend and volume per route and model for whole Asia/Shanghai days.
 * @param {DatabaseSync} db Export database.
 * @param {object} prices Price lookup.
 * @param {{from:number,to:number,accountIds?:string[]|null}} range Range widened to the start of `from`'s day.
 * @returns {Array<{provider:string,model:string,requests:number,failed:number,tokens:{input:number,output:number,cacheRead:number},yuan:number,unpricedRequests:number}>} One row per route and model.
 */
export function byModel(db,prices,range){
 const {sql,params}=dailyWhere(range);
 return db.prepare(`SELECT provider,model,sum(requests) requests,sum(failed) failed,sum(input_tokens) input_tokens,sum(cache_read_tokens) cache_read_tokens,sum(output_tokens) output_tokens FROM daily WHERE ${sql} GROUP BY provider,model`).all(...params)
  .map(group=>{const value=prices.cost(group);return {provider:group.provider,model:group.model,requests:Number(group.requests),failed:Number(group.failed??0),tokens:addTokens(noTokens(),group),yuan:value??0,unpricedRequests:value===null?Number(group.requests):0};});
}

/**
 * One entry per Asia/Shanghai day in the range, including days without requests.
 * @param {DatabaseSync} db Export database.
 * @param {object} prices Price lookup.
 * @param {{from:number,to:number,accountIds?:string[]|null}} range Range widened to the start of `from`'s day.
 * @returns {Array<{dayStart:number,requests:number,tokens:number,yuan:number}>} Days in order; `tokens` is input plus output.
 */
export function dailySeries(db,prices,range){
 const {sql,params}=dailyWhere(range);
 const days=new Map();
 for(const group of db.prepare(`SELECT day_start,provider,model,sum(requests) requests,sum(input_tokens) input_tokens,sum(cache_read_tokens) cache_read_tokens,sum(output_tokens) output_tokens FROM daily WHERE ${sql} GROUP BY day_start,provider,model`).all(...params)){
  const entry=days.get(group.day_start)??{dayStart:group.day_start,requests:0,tokens:0,yuan:0};
  entry.requests+=Number(group.requests);entry.tokens+=Number(group.input_tokens??0)+Number(group.output_tokens??0);entry.yuan+=prices.cost(group)??0;
  days.set(group.day_start,entry);
 }
 const result=[];
 for(let start=dayStart(range.from);start<range.to;start+=86_400_000)result.push(days.get(start)??{dayStart:start,requests:0,tokens:0,yuan:0});
 return result;
}

/**
 * Volume, failure rate and latency per route.
 * @param {DatabaseSync} db Export database.
 * @param {{from:number,to:number}} range Time range.
 * @returns {Array<{provider:string,requests:number,people:number,failed:number,averageMs:number|null}>} One row per route, busiest first.
 */
export function byProvider(db,range){
 const {sql,params}=where(range);
 return db.prepare(`SELECT provider,count(*) requests,count(DISTINCT account_id) people,sum(${FAILED}) failed,avg(CASE WHEN finished_at IS NOT NULL THEN finished_at-started_at END) average_ms FROM requests WHERE ${sql} GROUP BY provider ORDER BY requests DESC`).all(...params)
  .map(row=>({provider:row.provider,requests:Number(row.requests),people:Number(row.people),failed:Number(row.failed??0),averageMs:row.average_ms===null?null:Math.round(Number(row.average_ms))}));
}

/**
 * Distinct providers and models seen on the range's days, for filter menus.
 * @param {DatabaseSync} db Export database.
 * @param {{from:number,to:number,accountIds?:string[]|null}} range Time range and the accounts the viewer may see (null for everyone).
 * @returns {{providers:string[],models:string[]}} Sorted values seen on those accounts' requests.
 */
export function choices(db,range){
 const {sql,params}=dailyWhere(range);
 const rows=db.prepare(`SELECT DISTINCT provider,model FROM daily WHERE ${sql}`).all(...params);
 return {providers:[...new Set(rows.map(row=>row.provider))].sort(),models:[...new Set(rows.map(row=>row.model))].sort()};
}

/**
 * When the exporter last ran.
 * @param {DatabaseSync} db Export database.
 * @returns {number|null} Epoch milliseconds, or null before the first export.
 */
export function exportedAt(db){
 const value=db.prepare("SELECT value FROM meta WHERE key='requests.exported_at'").get()?.value;
 return value===undefined?null:Number(value);
}
