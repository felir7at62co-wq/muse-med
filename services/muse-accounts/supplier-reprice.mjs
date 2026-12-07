/**
 * Reprice past chat and image charges at what 剧变 charged for each call, read from the owner's personal log with the owner's 剧变
 * access token (connector `jubian-billing`, supplier-charges.mjs). Run as the gateway's user with the gateway's environment
 * (`MUSE_ACCOUNTS_FILE`, `MUSE_CREDIT_DB`, `MUSE_CONNECTORS_DIR`, `MUSE_CONNECTOR_KEY_FILE`, `MUSE_OWNER_ACCOUNT_ID`):
 *
 * - `list --origin <剧变 https origin> --from <ISO time> --to <ISO time> --out <file> [--models a,b] [--pages-per-minute N]`
 *   reads the ledger without writing and 剧变's log page by page, writes one TSV row per charge created in the range that names
 *   剧变's request id and was not settled from 剧变's amount, and prints totals by person and by model.
 * - `write --list <file> --id <correction id> --backup <file> [--reason <text>]` copies the ledger to `--backup`, then books each
 *   listed difference as a correction with that id. A charge whose amount or corrections changed since the list was made is skipped
 *   and counted.
 * - `undo --list <file> --id <correction id> --backup <file> [--reason <text>]` copies the ledger, then books `<id>-undo`
 *   corrections that take back exactly what `<id>` booked.
 * - `--reason` is the text every correction of the run records (1–200 characters, no control characters), for a correction that
 *   did not come from 剧变's per-call amounts; without it the reason is 「按剧变逐笔实收重算 <id>」, or 「撤回按剧变逐笔实收的重算 <id>」 for undo.
 *
 * Corrections only append: charge rows stay as written, and one correction id applies to a charge once, so running a command
 * again books nothing twice. Nothing here prints or writes the token; a list holds account ids, models, amounts and request ids.
 */
import {DatabaseSync} from 'node:sqlite';
import {chmod,readFile,writeFile} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {dirname,isAbsolute,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openConnectorStore} from './connector-store.mjs';
import {resolveConnectorOptions} from './connectors-http.mjs';
import {resolveOwnerId} from './administrators.mjs';
import {MICROS_PER_YUAN,openCreditStore} from './credit-store.mjs';
import {fetchSelfLogPage,readSupplierAccess,retryAfterMs} from './supplier-charges.mjs';

/** Columns of a list file, in order. */
export const LIST_COLUMNS=['key','account','kind','model','created_at','basis','recorded_micros','corrected_micros','jubian_micros','diff_micros','request_id'];
const PAGE_SIZE=100,FIRST_SPAN_SECONDS=600;

/**
 * Charges created in `[from, to)` that name 剧变's request id and were not settled from 剧变's amount, with their corrections.
 * @param {DatabaseSync} db Ledger opened read-only.
 * @param {{from:number,to:number,models?:string[]|null}} range Epoch milliseconds and, optionally, the answering models to keep.
 * @returns {{charges:object[],withoutId:number}} Charges oldest first (`key, account, kind, model, created_at, basis, micros,
 *   corrected, request_id`), and how many charges of the range name no request id and cannot be matched.
 */
export function rangeCharges(db,{from,to,models=null}){
 const rows=db.prepare(`SELECT c.key,c.account,c.kind,COALESCE(c.model_answered,c.model_requested) AS model,c.created_at,c.basis,c.micros,c.upstream_request_id AS request_id,
   COALESCE((SELECT sum(k.micros) FROM corrections k WHERE k.charge_key=c.key),0) AS corrected
  FROM charges c WHERE c.created_at>=? AND c.created_at<? AND c.kind IN ('chat','image') AND c.state IN ('estimated','exact') AND COALESCE(c.basis,'')<>'supplier'
  ORDER BY c.created_at,c.key`).all(from,to);
 const keep=row=>models===null||models.includes(row.model);
 const charges=rows.filter(row=>row.request_id!==null&&keep(row)).map(row=>({...row,micros:Number(row.micros??0),corrected:Number(row.corrected),created_at:Number(row.created_at)}));
 return {charges,withoutId:rows.filter(row=>row.request_id===null&&keep(row)).length};
}

/**
 * Read every consume entry of 剧变's personal log between two times, window by window from the oldest. A window whose first page
 * counts more entries than `maxPages` pages hold is shortened before it is read on; a 429 waits for its `Retry-After` and asks again.
 * @param {{origin:string,access:{user:number,token:string},from:number,to:number,quotaPerYuan:number,pagesPerMinute:number,maxPages?:number,fetch?:typeof fetch,now?:()=>number,sleep?:(ms:number)=>Promise<void>,progress?:(at:number,entries:number)=>void}} input
 *   剧变's origin, the access token, epoch seconds (both included), quota per 元, the page budget per minute, the most pages one
 *   window may take, test seams and a progress callback (seconds read up to, entries so far).
 * @returns {Promise<Map<string,number>>} 剧变's charge in micro-yuan by request id.
 * @throws {Error} When 剧变 refuses the token (`refused`) or a page cannot be read.
 */
export async function readLogRange({origin,access,from,to,quotaPerYuan,pagesPerMinute,maxPages=40,fetch:request=globalThis.fetch,now=Date.now,sleep=ms=>new Promise(done=>setTimeout(done,ms)),progress=()=>{}}){
 const found=new Map(),sent=[];
 const budget=async()=>{
  for(;;){
   while(sent.length&&sent[0]<=now()-60000)sent.shift();
   if(sent.length<pagesPerMinute){sent.push(now());return;}
   await sleep(sent[0]+60000-now());
  }
 };
 const page=async(start,end,number)=>{
  for(;;){
   await budget();
   try{return await fetchSelfLogPage({origin,access,start,end,page:number,quotaPerYuan,fetch:request});}
   catch(error){
    const wait=error?.status===429?retryAfterMs(error.retryAfter,now()):null;
    if(wait===null)throw error;
    await sleep(Math.max(wait,1000));
   }
  }
 };
 let start=from,span=FIRST_SPAN_SECONDS;
 while(start<=to){
  let end=Math.min(to,start+span-1);
  window:for(;;){
   for(let number=1;;number++){
    const read=await page(start,end,number);
    if(number===1&&read.total!==null&&read.total>maxPages*PAGE_SIZE&&end>start){end=start+Math.max(0,Math.floor((end-start)*maxPages*PAGE_SIZE/read.total)-1);continue window;}
    for(const entry of read.entries)found.set(entry.requestId,entry.micros);
    if(read.items<PAGE_SIZE)break window;
    if(number>=maxPages&&end>start){end=start+Math.floor((end-start)/2);continue window;}
   }
  }
  // The next window starts as long as the last one that fitted, so a dense stretch is not shortened again page by page.
  span=Math.max(1,Math.min(86400,end-start+1));
  progress(end,found.size);
  start=end+1;
 }
 return found;
}

/**
 * The list rows: each charge with 剧变's charge for its request id and the difference to book, or empty cells when 剧变's log has
 * no entry for it.
 * @param {object[]} charges From {@link rangeCharges}.
 * @param {Map<string,number>} amounts From {@link readLogRange}.
 * @returns {object[]} Rows with the {@link LIST_COLUMNS} fields.
 */
export function listRows(charges,amounts){
 return charges.map(charge=>{
  const jubian=amounts.get(charge.request_id);
  return {key:charge.key,account:charge.account,kind:charge.kind,model:charge.model??'',created_at:new Date(charge.created_at+8*3600000).toISOString().slice(0,19).replace('T',' '),
   basis:charge.basis??'',recorded_micros:charge.micros,corrected_micros:charge.corrected,jubian_micros:jubian??'',diff_micros:jubian===undefined?'':jubian-charge.micros-charge.corrected,request_id:charge.request_id};
 });
}

/**
 * Totals of a list by person and by model, in yuan with two decimals.
 * @param {object[]} rows List rows.
 * @param {(account:string)=>string} [nameOf] Display name of an account id.
 * @returns {{charges:number,matched:number,recorded:string,jubian:string,diff:string,byPerson:object[],byModel:object[]}} Totals,
 *   matched rows only in the money columns; groups sorted by the largest refund first.
 */
export function summarize(rows,nameOf=id=>id){
 const yuan=micros=>(micros/MICROS_PER_YUAN).toFixed(2);
 const matched=rows.filter(row=>row.diff_micros!=='');
 const group=field=>{
  const sums=new Map();
  for(const row of matched){const key=field(row),item=sums.get(key)??{name:key,charges:0,recorded:0,jubian:0,diff:0};item.charges++;item.recorded+=row.recorded_micros+row.corrected_micros;item.jubian+=row.jubian_micros;item.diff+=row.diff_micros;sums.set(key,item);}
  return [...sums.values()].sort((a,b)=>a.diff-b.diff).map(item=>({...item,recorded:yuan(item.recorded),jubian:yuan(item.jubian),diff:yuan(item.diff)}));
 };
 const total=field=>matched.reduce((sum,row)=>sum+field(row),0);
 return {charges:rows.length,matched:matched.length,recorded:yuan(total(row=>row.recorded_micros+row.corrected_micros)),jubian:yuan(total(row=>row.jubian_micros)),diff:yuan(total(row=>row.diff_micros)),
  byPerson:group(row=>nameOf(row.account)),byModel:group(row=>row.model||'?')};
}

/**
 * A list file's text: a header line and one tab-separated line per row.
 * @param {object[]} rows List rows.
 * @returns {string} TSV ending with a newline.
 */
export function formatList(rows){return [LIST_COLUMNS.join('\t'),...rows.map(row=>LIST_COLUMNS.map(column=>String(row[column]).replace(/[\t\n\r]/g,' ')).join('\t'))].join('\n')+'\n';}

/**
 * Read a list file back.
 * @param {string} text TSV from {@link formatList}.
 * @returns {object[]} Rows with numbers in the micro-yuan columns (empty cells stay '').
 * @throws {Error} When the header is not {@link LIST_COLUMNS} or a line has another number of cells.
 */
export function parseList(text){
 const lines=text.split('\n').filter(line=>line.length);
 if(lines[0]!==LIST_COLUMNS.join('\t'))throw Error('not a reprice list');
 return lines.slice(1).map((line,index)=>{
  const cells=line.split('\t');if(cells.length!==LIST_COLUMNS.length)throw Error('list line '+(index+2)+' has '+cells.length+' cells');
  const row=Object.fromEntries(LIST_COLUMNS.map((column,at)=>[column,cells[at]]));
  for(const column of ['recorded_micros','corrected_micros','jubian_micros','diff_micros'])if(row[column]!==''){const value=Number(row[column]);if(!Number.isSafeInteger(value))throw Error('list line '+(index+2)+' '+column+' is not a whole number');row[column]=value;}
  return row;
 });
}

/**
 * Book each listed difference as a correction with `id`, or with `undo` take back exactly what `id` booked as `<id>-undo`.
 * A charge whose amount or summed corrections differ from the list (it changed since the list was made) is skipped.
 * @param {object} store Ledger from openCreditStore.
 * @param {DatabaseSync} db The same ledger file, for reading charges and corrections.
 * @param {{rows:object[],id:string,undo?:boolean,reason?:string}} input List rows, correction id, direction and the reason every
 *   correction records (default: 「按剧变逐笔实收重算 <id>」, or 「撤回按剧变逐笔实收的重算 <id>」 for undo).
 * @returns {{booked:number,micros:number,skipped:number,unchanged:number}} Corrections written and their sum, charges skipped as
 *   changed, and rows that needed nothing (no difference, no entry, or already booked).
 */
export function bookList(store,db,{rows,id,undo=false,reason}){
 const charge=db.prepare('SELECT micros FROM charges WHERE key=?'),corrected=db.prepare('SELECT COALESCE(sum(micros),0) AS micros FROM corrections WHERE charge_key=?');
 const booked=db.prepare('SELECT micros FROM corrections WHERE correction_id=? AND charge_key=?');
 const result={booked:0,micros:0,skipped:0,unchanged:0};
 for(const row of rows){
  if(row.diff_micros===''||row.diff_micros===0){result.unchanged++;continue;}
  if(undo){
   const done=booked.get(id,row.key);
   if(!done||booked.get(id+'-undo',row.key)){result.unchanged++;continue;}
   const moved=store.correct({correctionId:id+'-undo',chargeKey:row.key,micros:-Number(done.micros),reason:reason??'撤回按剧变逐笔实收的重算 '+id});
   result.booked++;result.micros+=moved;continue;
  }
  if(booked.get(id,row.key)){result.unchanged++;continue;}
  const now=charge.get(row.key);
  if(!now||Number(now.micros??0)!==row.recorded_micros||Number(corrected.get(row.key).micros)!==row.corrected_micros){result.skipped++;continue;}
  const moved=store.correct({correctionId:id,chargeKey:row.key,micros:row.diff_micros,reason:reason??'按剧变逐笔实收重算 '+id});
  result.booked++;result.micros+=moved;
 }
 return result;
}

function args(argv){
 const out={_:argv[0]};
 for(let i=1;i<argv.length;i+=2){if(!argv[i].startsWith('--')||argv[i+1]===undefined)throw Error('expected --name value pairs');out[argv[i].slice(2)]=argv[i+1];}
 return out;
}
const time=(value,name)=>{const ms=Date.parse(value??'');if(!Number.isFinite(ms))throw Error('--'+name+' must be an ISO time with its offset');return ms;};
const idOf=value=>{if(typeof value!=='string'||!/^[A-Za-z0-9_.:-]{1,70}$/.test(value))throw Error('--id must be 1-70 letters, digits or _.:-');return value;};
// The ledger keeps a correction reason of 1–200 characters without control characters (credit-store.mjs).
const reasonOf=value=>{if(value===undefined)return undefined;if(!/^[^\x00-\x1f\x7f]{1,200}$/u.test(value))throw Error('--reason must be 1-200 characters without control characters');return value;};

async function names(env){
 try{
  const data=JSON.parse(await readFile(resolve(env.MUSE_ACCOUNTS_FILE||'/var/lib/muse/accounts.json'),'utf8'));
  const list=Array.isArray(data)?data:Array.isArray(data?.accounts)?data.accounts:Object.values(data?.accounts??{});
  const map=new Map(list.filter(item=>item&&typeof item.id==='string').map(item=>[item.id,String(item.name??item.username??item.id)]));
  return id=>map.get(id)??id;
 }catch(error){void error;/* Without the account file the totals name account ids. */return id=>id;}
}

async function backup(file,target){
 if(typeof target!=='string'||!isAbsolute(target))throw Error('--backup must be an absolute path');
 const db=new DatabaseSync(file,{readOnly:true});
 try{db.prepare('VACUUM INTO ?').run(target);}finally{db.close();}
 await chmod(target,0o600);
 const copy=new DatabaseSync(target,{readOnly:true});
 try{if(copy.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw Error('backup failed its quick_check');}finally{copy.close();}
}

/**
 * Run one command.
 * @param {string[]} argv Command and `--name value` pairs.
 * @param {Record<string,string|undefined>} [env] Gateway environment.
 * @param {(line:string)=>void} [print] Output.
 * @returns {Promise<number>} Exit code.
 */
export async function main(argv,env=process.env,print=line=>console.log(line)){
 const options=args(argv);
 const ledger=resolve(env.MUSE_CREDIT_DB||dirname(resolve(env.MUSE_ACCOUNTS_FILE||'/var/lib/muse/accounts.json'))+'/credit/credit.sqlite');
 if(options._==='list'){
  const origin=new URL(options.origin??'');if(origin.protocol!=='https:')throw Error('--origin must be 剧变\'s https origin');
  const from=time(options.from,'from'),to=time(options.to,'to');if(to<=from)throw Error('--to must be after --from');
  if(typeof options.out!=='string'||!isAbsolute(options.out))throw Error('--out must be an absolute path');
  const pagesPerMinute=Number(options['pages-per-minute']??'30');if(!Number.isSafeInteger(pagesPerMinute)||pagesPerMinute<1||pagesPerMinute>600)throw Error('--pages-per-minute must be 1-600');
  const quotaPerYuan=Number(env.MUSE_CREDIT_SUPPLIER_QUOTA_PER_YUAN||500000);if(!Number.isSafeInteger(quotaPerYuan)||quotaPerYuan<1)throw Error('MUSE_CREDIT_SUPPLIER_QUOTA_PER_YUAN must be a positive whole number');
  const owner=resolveOwnerId(env.MUSE_OWNER_ACCOUNT_ID,line=>print(line));
  if(owner===undefined)throw Error('MUSE_OWNER_ACCOUNT_ID names no owner account');
  const connectorOptions=resolveConnectorOptions(env,dirname(resolve(env.MUSE_ACCOUNTS_FILE||'/var/lib/muse/accounts.json')));
  const store=await openConnectorStore({dir:connectorOptions.dir,keyFile:connectorOptions.keyFile});
  let access;try{access=readSupplierAccess(store,owner);}finally{await store.close();}
  if(!access)throw Error('the owner has no usable 剧变 access token: save it on the console connector page first');
  const db=new DatabaseSync(ledger,{readOnly:true});
  let charges,withoutId;
  try{({charges,withoutId}=rangeCharges(db,{from,to,models:options.models?options.models.split(',').map(item=>item.trim()).filter(Boolean):null}));}finally{db.close();}
  print(`${charges.length} charges to look up, ${withoutId} without 剧变's request id; reading 剧变's log at most ${pagesPerMinute} pages per minute`);
  let last=0;
  const amounts=await readLogRange({origin:origin.origin,access,from:Math.floor(from/1000),to:Math.ceil(to/1000),quotaPerYuan,pagesPerMinute,
   progress:(at,count)=>{if(Date.now()-last>60000){last=Date.now();print(`read up to ${new Date(at*1000+8*3600000).toISOString().slice(0,16).replace('T',' ')} CST, ${count} entries`);}}});
  const rows=listRows(charges,amounts);
  await writeFile(options.out,formatList(rows),{mode:0o600});
  print(JSON.stringify(summarize(rows,await names(env)),null,1));
  return 0;
 }
 if(options._==='write'||options._==='undo'){
  const id=idOf(options.id),reason=reasonOf(options.reason);
  const rows=parseList(await readFile(options.list??'','utf8'));
  await backup(ledger,options.backup);
  const store=await openCreditStore(ledger),db=new DatabaseSync(ledger,{readOnly:true});
  try{print(JSON.stringify({command:options._,id,backup:options.backup,...reason===undefined?{}:{reason},...bookList(store,db,{rows,id,undo:options._==='undo',reason})}));}
  finally{db.close();store.close();}
  return 0;
 }
 print('usage: supplier-reprice.mjs list --origin <https origin> --from <ISO> --to <ISO> --out <file> [--models a,b] [--pages-per-minute N]\n       supplier-reprice.mjs write|undo --list <file> --id <correction id> --backup <file> [--reason <text>]');
 return 2;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href)main(process.argv.slice(2)).then(code=>{process.exitCode=code;},error=>{console.error('[supplier-reprice] '+String(error?.message??error).slice(0,300));process.exitCode=1;});
