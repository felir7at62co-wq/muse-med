/**
 * Connectors: each person's tokens for 剧变, 消耗 (nexus) and 剧壳, kept by the gateway (r41), the owner's 剧变 access token
 * (`jubian-billing`, with the 剧变 user id it belongs to; the gateway lists it to the owner only and reads 剧变's per-call charges
 * with it), and the record of calls the gateway made with them.
 *
 * Tokens: the console only forwards what a person types to the gateway with that person's own session cookie
 * (`PUT`/`DELETE /api/muse/connectors/{id}/token`) and reads the state list (`GET /api/muse/connectors`). It never stores,
 * logs or shows a token.
 *
 * Calls: the gateway writes one row per finished call to `connectors/calls.sqlite`, table `connector_calls` (rows are never
 * changed). The exporter copies it into the console's export database every minute, re-reading 2 extra minutes by `at` and
 * overwriting by id, like the generation copy. `query_json` holds what was asked (date, keyword, drama id), never a token.
 */
import {SourceError,jsonCaller,cookieHeader} from './sources.mjs';

/** The connectors the console can name, in page order; the gateway says which it keeps and shows each viewer. */
// 剧变 has two tokens here, neither the gateway's own 剧变 service key that model calls use: each person's account token and the owner's billing token.
export const CONNECTORS=Object.freeze([{id:'jubian',name:'剧变账号令牌'},{id:'nexus',name:'消耗'},{id:'drama-shell',name:'剧壳'},{id:'jubian-billing',name:'剧变对账令牌'}]);
/** The connector whose token goes with a 剧变 user id. */
export const ACCESS_CONNECTOR='jubian-billing';
/** States the gateway reports for a person's connector. */
export const CONNECTOR_STATES=['none','ready','expired','failed'];
/** Call results the gateway records. */
export const CALL_RESULTS=['ok','unauthorized','failed'];
const IDS=new Set(CONNECTORS.map(item=>item.id));
const CALL_COLUMNS=['id','account_id','connector','endpoint','query_json','at','result','rows','bytes','ms','cached'];
const DAY=86_400_000,OVERLAP=120_000,BATCH=5000,MAX_DAYS=31;

/**
 * Create the call table in the export database.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @returns {void}
 */
export function callsSchema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS connector_calls(id TEXT PRIMARY KEY,account_id TEXT NOT NULL,connector TEXT NOT NULL,endpoint TEXT NOT NULL,query_json TEXT,
   at INTEGER NOT NULL,result TEXT NOT NULL,rows INTEGER,bytes INTEGER,ms INTEGER,cached INTEGER);
  CREATE INDEX IF NOT EXISTS connector_calls_time ON connector_calls(at,id);
  CREATE INDEX IF NOT EXISTS connector_calls_account_time ON connector_calls(account_id,at,id);`);
}

/**
 * Copy new call rows from the gateway database.
 * @param {import('node:sqlite').DatabaseSync} source Gateway call database opened read-only.
 * @param {import('node:sqlite').DatabaseSync} target Console export database.
 * @param {{retentionMs:number,now:number}} options Retention and current time.
 * @returns {{copied:number,syncedUntil:number,removed:number}} Rows written, newest call time seen and rows dropped by retention.
 */
export function exportCalls(source,target,{retentionMs,now}){
 callsSchema(target);
 const present=new Set(source.prepare('SELECT name FROM pragma_table_info(?)').all('connector_calls').map(row=>row.name));
 const missing=CALL_COLUMNS.filter(column=>!present.has(column));
 if(missing.length)throw Error('call_columns_missing:'+missing.join(','));
 const previous=Number(target.prepare("SELECT value FROM meta WHERE key='calls.synced_until'").get()?.value??0);
 const select=source.prepare(`SELECT ${CALL_COLUMNS.join(',')} FROM connector_calls WHERE (at>? OR (at=? AND id>?)) ORDER BY at,id LIMIT ${BATCH}`);
 const upsert=target.prepare(`INSERT INTO connector_calls(${CALL_COLUMNS.join(',')}) VALUES(${CALL_COLUMNS.map(()=>'?').join(',')})
  ON CONFLICT(id) DO UPDATE SET ${CALL_COLUMNS.filter(column=>column!=='id').map(column=>column+'=excluded.'+column).join(',')}`);
 let cursor={at:Math.max(0,previous-OVERLAP)-1,id:''},copied=0,syncedUntil=previous;
 for(;;){
  const rows=select.all(cursor.at,cursor.at,cursor.id);
  if(!rows.length)break;
  target.exec('BEGIN');
  try{for(const row of rows)upsert.run(...CALL_COLUMNS.map(column=>row[column]??null));target.exec('COMMIT');}
  catch(error){target.exec('ROLLBACK');throw error;}
  copied+=rows.length;
  const last=rows.at(-1);cursor={at:last.at,id:last.id};syncedUntil=Math.max(syncedUntil,Number(last.at));
  if(rows.length<BATCH)break;
 }
 const removed=Number(target.prepare('DELETE FROM connector_calls WHERE at<?').run(now-retentionMs).changes);
 const meta=target.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
 meta.run('calls.synced_until',String(syncedUntil));meta.run('calls.exported_at',String(now));
 return {copied,syncedUntil,removed};
}

const fail=(code,status)=>Object.assign(Error(code),{status});
const parseTime=(value,name)=>{if(value===null||value==='')return null;const ms=Date.parse(value);if(!/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(value)||!Number.isFinite(ms))throw fail('invalid_'+name,400);return ms;};

/**
 * Read and check the filters of a call listing.
 * @param {URLSearchParams} params Query: who, connector, result, from, to (ISO dates; the window is at most 31 days, clamped from `to`), cursor, limit (1-100, default 50).
 * @param {number} now Current time.
 * @returns {{who:string|null,connector:string|null,result:string|null,from:number,to:number,cursor:{at:number,id:string}|null,limit:number}} Checked filters.
 */
export function callQuery(params,now){
 const who=params.get('who')||null,connector=params.get('connector')||null,result=params.get('result')||null;
 if(who!==null&&!/^[A-Za-z0-9_-]{1,64}$/.test(who))throw fail('invalid_who',400);
 if(connector!==null&&!IDS.has(connector))throw fail('invalid_connector',400);
 if(result!==null&&!CALL_RESULTS.includes(result))throw fail('invalid_result',400);
 const to=parseTime(params.get('to'),'to')??now,from=Math.max(parseTime(params.get('from'),'from')??to-7*DAY,to-MAX_DAYS*DAY);
 if(from>to)throw fail('invalid_window',400);
 const rawLimit=params.get('limit'),limit=rawLimit===null?50:Number(rawLimit);
 if(!Number.isInteger(limit)||limit<1||limit>100)throw fail('invalid_limit',400);
 const rawCursor=params.get('cursor');let cursor=null;
 if(rawCursor){const match=/^(\d{1,15})\.([A-Za-z0-9_:.-]{1,128})$/.exec(rawCursor);if(!match)throw fail('invalid_cursor',400);cursor={at:Number(match[1]),id:match[2]};}
 return {who,connector,result,from,to,cursor,limit};
}

/**
 * Whether the export database has received call rows at least once.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @returns {boolean} True after the first call export.
 */
export function callsConnected(db){
 return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='connector_calls'").get()&&!!db.prepare("SELECT 1 FROM meta WHERE key='calls.exported_at'").get();
}

/**
 * Calls newest first.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {ReturnType<typeof callQuery>&{accounts:string[]|null,offset?:number,count?:boolean}} query Checked filters, the accounts the viewer may see (null: everyone), rows to skip (a numbered page) and whether to count every matching call.
 * @returns {{items:object[],next:string|null,total?:number}} One page, the cursor of the next and, with `count`, how many calls match.
 */
export function listCalls(db,{accounts,connector,result,from,to,cursor,limit,offset=0,count=false}){
 if(!callsConnected(db)||(accounts&&!accounts.length))return {items:[],next:null,...count?{total:0}:{}};
 const clauses=['at>=?','at<=?'],params=[from,to];
 if(accounts){clauses.push(`account_id IN (${accounts.map(()=>'?').join(',')})`);params.push(...accounts);}
 if(connector){clauses.push('connector=?');params.push(connector);}
 if(result){clauses.push('result=?');params.push(result);}
 if(cursor){clauses.push('(at<? OR (at=? AND id<?))');params.push(cursor.at,cursor.at,cursor.id);}
 const rows=db.prepare(`SELECT ${CALL_COLUMNS.join(',')} FROM connector_calls WHERE ${clauses.join(' AND ')} ORDER BY at DESC,id DESC LIMIT ? OFFSET ?`).all(...params,limit+1,Math.max(0,Math.floor(offset)||0));
 const total=count?Number(db.prepare(`SELECT count(*) n FROM connector_calls WHERE ${clauses.join(' AND ')}`).get(...params).n):undefined;
 const page=rows.slice(0,limit),last=page.at(-1);
 return {items:page.map(row=>({id:row.id,at:Number(row.at),account:row.account_id,connector:row.connector,endpoint:row.endpoint,query:queryOf(row.query_json),result:row.result,
  rows:row.rows===null?null:Number(row.rows),bytes:row.bytes===null?null:Number(row.bytes),ms:row.ms===null?null:Number(row.ms),cached:row.cached===1})),
  next:rows.length>limit&&last?last.at+'.'+last.id:null,...count?{total}:{}};
}

// What was asked, as short text pairs; anything that is not a plain value is left out.
function queryOf(text){
 let value;
 try{value=JSON.parse(text??'null');}catch{return {};}
 if(!value||typeof value!=='object'||Array.isArray(value))return {};
 const out={};
 for(const [key,item] of Object.entries(value).slice(0,8))if(['string','number','boolean'].includes(typeof item))out[String(key).slice(0,32)]=String(item).slice(0,80);
 return out;
}

/**
 * Gateway connector state reader and token writer, always with the viewer's own session cookie.
 * @param {{origin:string,cookieName:string,fetch?:typeof fetch,timeoutMs?:number}} options Loopback gateway origin, cookie name and test seams.
 * @returns {{list:(cookie:string)=>Promise<Array<{id:string,state:string,checkedAt:number|null,reason:string|null,expiresAt:number|null}>>,save:(cookie:string,id:string,token:string,context:{origin:string,user?:string})=>Promise<object>,remove:(cookie:string,id:string,context:{origin:string})=>Promise<void>,refreshJubian:(cookie:string,options:{project?:number},context:{origin:string})=>Promise<object>}} Calls; failures are `SourceError`.
 */
export function createConnectorSource({origin,cookieName,fetch:request=globalThis.fetch,timeoutMs=20_000}){
 const call=jsonCaller({origin,fetch:request,timeoutMs});
 // The gateway answers `{id, state, checked_at (ms), reason, expires_at (ms, the expiry a JWT token states; absent before it)}`.
 const time=value=>Number.isSafeInteger(value)&&value>0?value:null;
 const entry=item=>({id:item.id,state:CONNECTOR_STATES.includes(item?.state)?item.state:'failed',checkedAt:time(item?.checked_at),
  reason:typeof item?.reason==='string'&&item.reason?item.reason.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,120):null,expiresAt:time(item?.expires_at)});
 const check=(id,publicOrigin)=>{if(!IDS.has(id)||typeof publicOrigin!=='string'||!publicOrigin)throw new SourceError('invalid');};
 return {
  async list(cookie){
   const body=await call('GET','/api/muse/connectors',{cookie:cookieHeader(cookieName,cookie)});
   const items=Array.isArray(body?.connectors)?body.connectors:null;
   if(!items)throw new SourceError('bad_response',200);
   return items.filter(item=>IDS.has(item?.id)).map(entry);
  },
  // The token goes to the gateway once and is not kept, logged or put into an error. The 剧变 access token goes with the
  // 剧变 user id typed beside it.
  async save(cookie,id,token,{origin:publicOrigin,user}){
   check(id,publicOrigin);
   if(typeof token!=='string'||!token.trim()||token.length>4096||/[\x00-\x1f\x7f]/.test(token))throw new SourceError('invalid');
   const userId=typeof user==='string'?user.trim():'';
   if(id===ACCESS_CONNECTOR&&(!/^[1-9][0-9]{0,9}$/.test(userId)||Number(userId)>2147483647))throw new SourceError('invalid');
   const body=await call('PUT',`/api/muse/connectors/${id}/token`,{cookie:cookieHeader(cookieName,cookie),body:{token:token.trim(),...id===ACCESS_CONNECTOR?{user:Number(userId)}:{}},headers:{origin:publicOrigin}});
   return body&&typeof body==='object'&&body.id===id?entry(body):{id,state:'ready',checkedAt:null,reason:null};
  },
  async remove(cookie,id,{origin:publicOrigin}){
   check(id,publicOrigin);
   await call('DELETE',`/api/muse/connectors/${id}/token`,{cookie:cookieHeader(cookieName,cookie),headers:{origin:publicOrigin}});
  },
  // Ask the gateway to read this person's own 剧变 data again now; it answers 202 whether or not a read started.
  async refreshJubian(cookie,{project}={},{origin:publicOrigin}){
   check('jubian',publicOrigin);
   if(project!==undefined&&(!Number.isSafeInteger(project)||project<1))throw new SourceError('invalid');
   return await call('POST','/api/muse/connectors/jubian/refresh',{cookie:cookieHeader(cookieName,cookie),body:project?{project}:{},headers:{origin:publicOrigin}});
  },
 };
}

/**
 * Copy the gateway's per-drama cumulative spend (connectors/drama_spend.sqlite, table drama_spend, replaced whole every
 * four hours by the 剧壳 import task: 剧目, 上线剧名, fen up to yesterday, when it was fetched). The console copy is
 * replaced in one transaction whenever the gateway's newest fetch time changes.
 * @param {import('node:sqlite').DatabaseSync} source Gateway database opened read-only.
 * @param {import('node:sqlite').DatabaseSync} target Console export database.
 * @returns {{copied:number,fetchedAt:number|null}|{skipped:'unchanged'}} Rows copied and the fetch time, or that nothing changed.
 */
export function exportDramaSpend(source,target){
 target.exec('CREATE TABLE IF NOT EXISTS drama_spend(drama_title TEXT PRIMARY KEY,online_title TEXT,spend_fen INTEGER NOT NULL,spend_through TEXT,fetched_at INTEGER NOT NULL)');
 const present=new Set(source.prepare('SELECT name FROM pragma_table_info(?)').all('drama_spend').map(row=>row.name));
 const missing=['drama_title','online_title','spend_fen','spend_through','fetched_at'].filter(column=>!present.has(column));
 if(missing.length)throw Error('drama_spend_columns_missing:'+missing.join(','));
 const newest=source.prepare('SELECT max(fetched_at) at FROM drama_spend').get()?.at??null;
 const seen=target.prepare("SELECT value FROM meta WHERE key='spend.fetched_at'").get()?.value;
 if(newest!==null&&seen!==undefined&&Number(seen)===Number(newest))return {skipped:'unchanged'};
 const rows=source.prepare('SELECT drama_title,online_title,spend_fen,spend_through,fetched_at FROM drama_spend').all();
 target.exec('BEGIN');
 try{
  target.exec('DELETE FROM drama_spend');
  const insert=target.prepare('INSERT INTO drama_spend(drama_title,online_title,spend_fen,spend_through,fetched_at) VALUES(?,?,?,?,?)');
  for(const row of rows)insert.run(row.drama_title,row.online_title??null,Number(row.spend_fen),row.spend_through??null,Number(row.fetched_at));
  target.prepare("INSERT INTO meta(key,value) VALUES('spend.fetched_at',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(newest??0));
  target.exec('COMMIT');
 }catch(error){target.exec('ROLLBACK');throw error;}
 return {copied:rows.length,fetchedAt:newest};
}
