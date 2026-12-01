/**
 * Append-only cost ledger on SQLite.
 *
 * One process writes. A row is never updated or deleted: triggers refuse both, and each row carries
 * the hash of the row before it. A later fact (the result of a call, a price added afterwards) is a
 * new row. The same (writer, source_key) twice is a duplicate when the content matches and a
 * conflict when it differs; conflicts are kept, never merged.
 */
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {DATA_COLUMNS,LIST_COLUMNS,FIELDS,RESULT_GROUP,normalize,canonical,sha256} from './entry.mjs';

const GENESIS='0'.repeat(64);
const HASHED=['entry_id','ref_entry_id','written_at',...DATA_COLUMNS,'content_hash'];
const INSERT_COLUMNS=['entry_id','ref_entry_id','written_at',...DATA_COLUMNS,'content_hash','prev_hash','row_hash'];
const q=name=>`"${name}"`;
const MAX_BATCH=500;

const SCHEMA=`
CREATE TABLE IF NOT EXISTS entries(
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 entry_id TEXT NOT NULL UNIQUE,
 ref_entry_id TEXT,
 written_at INTEGER NOT NULL,
 ${DATA_COLUMNS.map(n=>`${q(n)} ${FIELDS[n].sql}${FIELDS[n].required?' NOT NULL':''}`).join(',\n ')},
 content_hash TEXT NOT NULL,
 prev_hash TEXT NOT NULL,
 row_hash TEXT NOT NULL,
 UNIQUE(writer,source_key)
);
CREATE INDEX IF NOT EXISTS entries_line ON entries(supplier,started_at);
CREATE INDEX IF NOT EXISTS entries_payer ON entries(payer_id,started_at);
CREATE INDEX IF NOT EXISTS entries_ref ON entries(ref_entry_id);
CREATE INDEX IF NOT EXISTS entries_supplier_ref ON entries(supplier,supplier_ref) WHERE supplier_ref IS NOT NULL;
CREATE TABLE IF NOT EXISTS conflicts(
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 written_at INTEGER NOT NULL,
 reason TEXT NOT NULL,
 writer TEXT NOT NULL,
 source_key TEXT NOT NULL,
 existing_entry_id TEXT,
 incoming_hash TEXT NOT NULL,
 incoming TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS entries_no_update BEFORE UPDATE ON entries BEGIN SELECT RAISE(ABORT,'ledger entries are append-only'); END;
CREATE TRIGGER IF NOT EXISTS entries_no_delete BEFORE DELETE ON entries BEGIN SELECT RAISE(ABORT,'ledger entries are append-only'); END;
CREATE TRIGGER IF NOT EXISTS conflicts_no_update BEFORE UPDATE ON conflicts BEGIN SELECT RAISE(ABORT,'ledger conflicts are append-only'); END;
CREATE TRIGGER IF NOT EXISTS conflicts_no_delete BEFORE DELETE ON conflicts BEGIN SELECT RAISE(ABORT,'ledger conflicts are append-only'); END;
`;

function decode(row){
 const out={...row};
 for(const name of LIST_COLUMNS)if(out[name]!==null&&out[name]!==undefined)out[name]=JSON.parse(out[name]);
 return out;
}

function rowHash(prev,row){
 const hashed={};
 for(const name of HASHED)hashed[name]=row[name];
 return sha256(prev+'\n'+canonical(hashed));
}

/**
 * Open (or create) a ledger.
 * @param {string} path SQLite file; `:memory:` for tests.
 * @param {{clock?:()=>number,newId?:()=>string,observer?:((row:Record<string,unknown>)=>void)|null}} [options] `clock` returns epoch milliseconds and assigns `written_at`; `observer` sees every newly stored row (for the monitor) and cannot make a write fail.
 * @returns {{append:Function,appendBatch:Function,get:Function,current:Function,verify:Function,tip:Function,impact:Function,rowsSince:Function,close:Function,observerErrors:()=>number,lastObserverError:()=>unknown}} Ledger handle; there is no way to change or remove a row through it.
 */
export function openLedger(path,{clock=Date.now,newId=randomUUID,observer=null}={}){
 const db=new DatabaseSync(path);
 db.exec('PRAGMA journal_mode=WAL');
 db.exec('PRAGMA synchronous=FULL');
 db.exec('PRAGMA busy_timeout=3000');
 db.exec(SCHEMA);
 const sql={
  bySource:db.prepare('SELECT entry_id,content_hash FROM entries WHERE writer=? AND source_key=?'),
  callBySource:db.prepare("SELECT entry_id FROM entries WHERE writer=? AND source_key=? AND kind='call'"),
  bySupplierRef:db.prepare("SELECT entry_id FROM entries WHERE supplier=? AND COALESCE(supplier_account,'')=? AND supplier_ref=? AND COALESCE(ref_entry_id,entry_id)<>? LIMIT 1"),
  last:db.prepare('SELECT row_hash FROM entries ORDER BY seq DESC LIMIT 1'),
  tip:db.prepare('SELECT seq,row_hash FROM entries ORDER BY seq DESC LIMIT 1'),
  bySeq:db.prepare('SELECT row_hash FROM entries WHERE seq=?'),
  insert:db.prepare(`INSERT INTO entries(${INSERT_COLUMNS.map(q).join(',')}) VALUES(${INSERT_COLUMNS.map(()=>'?').join(',')})`),
  conflict:db.prepare('INSERT INTO conflicts(written_at,reason,writer,source_key,existing_entry_id,incoming_hash,incoming) VALUES(?,?,?,?,?,?,?)'),
  get:db.prepare('SELECT * FROM entries WHERE entry_id=?'),
  results:db.prepare('SELECT * FROM entries WHERE ref_entry_id=? ORDER BY seq'),
  page:db.prepare('SELECT * FROM entries WHERE seq>? ORDER BY seq LIMIT 1000'),
  since:db.prepare("SELECT * FROM entries WHERE started_at>=? AND kind IN ('call','result') ORDER BY seq"),
 };
 let observerErrors=0,lastObserverError=null;

 function tx(fn){
  db.exec('BEGIN IMMEDIATE');
  let result;
  try{result=fn();}catch(error){db.exec('ROLLBACK');throw error;}
  db.exec('COMMIT');
  return result;
 }

 function refuse(reason,row,hash,existing){
  sql.conflict.run(clock(),reason,row.writer,row.source_key,existing??null,hash,JSON.stringify(row));
  return {status:'conflict',reason,...existing&&{entry_id:existing}};
 }

 function store(row,hash){
  const same=sql.bySource.get(row.writer,row.source_key);
  if(same)return same.content_hash===hash?{status:'duplicate',entry_id:same.entry_id}:refuse('source_key_content_differs',row,hash,same.entry_id);
  let refEntry=null;
  if(row.kind==='result'){
   const call=sql.callBySource.get(row.writer,row.ref_source_key);
   if(!call)return {status:'retry',reason:'ref_missing'};
   refEntry=call.entry_id;
  }
  const entryId=newId();
  if(row.supplier_ref!==null){
   const clash=sql.bySupplierRef.get(row.supplier,row.supplier_account??'',row.supplier_ref,refEntry??entryId);
   if(clash)return refuse('supplier_ref_collision',row,hash,clash.entry_id);
  }
  const prev=sql.last.get()?.row_hash??GENESIS;
  const full={...row,entry_id:entryId,ref_entry_id:refEntry,written_at:clock(),content_hash:hash};
  const chain=rowHash(prev,full);
  const info=sql.insert.run(...INSERT_COLUMNS.map(n=>n==='prev_hash'?prev:n==='row_hash'?chain:full[n]));
  return {status:'stored',entry_id:entryId,seq:Number(info.lastInsertRowid),row:full};
 }

 function append(entry){
  const checked=normalize(entry);
  if(!checked.ok)return {status:'invalid',errors:checked.errors};
  const result=tx(()=>store(checked.row,checked.contentHash));
  if(result.status!=='stored')return result;
  const {row,...answer}=result;
  if(observer){
   try{observer(decode(row));}catch(error){observerErrors++;lastObserverError=error;}
  }
  return answer;
 }

 return {
  /**
   * Store one row.
   * @param {unknown} entry Writer row (see `entry.mjs`).
   * @returns {{status:'stored'|'duplicate'|'conflict'|'retry'|'invalid',entry_id?:string,seq?:number,reason?:string,errors?:string[]}} What happened; `retry` means the call this result belongs to has not arrived yet.
   */
  append,
  /**
   * Store up to 500 rows, each on its own; one bad row does not stop the others.
   * @param {unknown[]} entries Writer rows.
   * @returns {Array<ReturnType<typeof append>>} One answer per row, in order.
   */
  appendBatch(entries){
   if(!Array.isArray(entries)||entries.length>MAX_BATCH)return [{status:'invalid',errors:[`a batch is an array of at most ${MAX_BATCH} rows`]}];
   return entries.map(append);
  },
  /**
   * @param {string} entryId Ledger row id.
   * @returns {Record<string,unknown>|null} The stored row, or null.
   */
  get(entryId){
   const row=sql.get.get(entryId);
   return row?decode(row):null;
  },
  /**
   * What a call is now: the call row with its latest result row laid over the result columns.
   * @param {string} entryId Id of a `call` row.
   * @returns {Record<string,unknown>|null} Folded view with `results` = number of result rows, or null.
   */
  current(entryId){
   const call=sql.get.get(entryId);
   if(!call||call.kind!=='call')return null;
   const results=sql.results.all(entryId);
   const out={...call};
   const latest=results.at(-1);
   if(latest)for(const name of RESULT_GROUP)out[name]=latest[name];
   out.results=results.length;
   return decode(out);
  },
  /**
   * Recompute the hash chain. The chain alone cannot show that the last rows were deleted: keep the value of `tip()` somewhere outside the ledger and pass it back here.
   * @param {{tip?:{seq:number,row_hash:string}|null}} [options] A `tip()` value saved earlier.
   * @returns {{ok:boolean,checked:number,brokenAt:number|null,reason?:string}} `brokenAt` is the first `seq` whose hash does not match, or the saved tip's `seq` when that row is missing or different (`reason` = `tip_missing_or_changed`).
   */
  verify({tip=null}={}){
   let prev=GENESIS,after=0,checked=0;
   for(;;){
    const rows=sql.page.all(after);
    if(!rows.length)break;
    for(const row of rows){
     if(row.prev_hash!==prev||rowHash(prev,row)!==row.row_hash)return {ok:false,checked,brokenAt:row.seq};
     prev=row.row_hash;after=row.seq;checked++;
    }
   }
   if(tip){
    const row=sql.bySeq.get(tip.seq);
    if(!row||row.row_hash!==tip.row_hash)return {ok:false,checked,brokenAt:tip.seq,reason:'tip_missing_or_changed'};
   }
   return {ok:true,checked,brokenAt:null};
  },
  /**
   * The last row's position and hash, to be stored outside the ledger on a schedule.
   * @returns {{seq:number,row_hash:string}|null} Null while the ledger is empty.
   */
  tip(){
   const row=sql.tip.get();
   return row?{seq:row.seq,row_hash:row.row_hash}:null;
  },
  /**
   * Who a supplier line touched since a time, for an alert.
   * @param {{supplier:string,supplier_account?:string|null,route?:string|null}} line Supplier line (aliases only).
   * @param {number} sinceMs Epoch milliseconds.
   * @returns {{calls:number,payers:number,bots:number,tasks:number,models:string[],lastOkAt:number|null}} Counts of distinct payers, Bots and tasks, up to 8 model names, and the start time of the last successful call on the line.
   */
  impact(line,sinceMs){
   const key=[line.supplier,line.supplier_account??'',line.route??''];
   const base="FROM entries WHERE kind='call' AND supplier=? AND COALESCE(supplier_account,'')=? AND COALESCE(route,'')=? AND started_at>=?";
   const counts=db.prepare(`SELECT COUNT(*) calls,COUNT(DISTINCT payer_id) payers,COUNT(DISTINCT bot_id) bots,COUNT(DISTINCT task) tasks ${base}`).get(...key,sinceMs);
   const models=db.prepare(`SELECT DISTINCT COALESCE(model_served,model_requested) AS model ${base} AND COALESCE(model_served,model_requested) IS NOT NULL LIMIT 8`).all(...key,sinceMs).map(r=>r.model);
   const last=db.prepare("SELECT MAX(started_at) AS t FROM entries WHERE supplier=? AND COALESCE(supplier_account,'')=? AND COALESCE(route,'')=? AND outcome='ok'").get(...key);
   return {...counts,models,lastOkAt:last.t};
  },
  /**
   * Rows whose call started at or after a time, oldest first, for refilling the monitor after a restart.
   * @param {number} sinceMs Epoch milliseconds.
   * @returns {Array<Record<string,unknown>>} Call and result rows.
   */
  rowsSince(sinceMs){return sql.since.all(sinceMs).map(decode);},
  /** Close the database. */
  close(){db.close();},
  /** @returns {number} How many observer calls threw since the ledger opened. */
  observerErrors:()=>observerErrors,
  /** @returns {unknown} The most recent error an observer threw, or null. */
  lastObserverError:()=>lastObserverError,
 };
}
