/**
 * Money ledger of the gateway: one private SQLite file (`credit.sqlite`) with wallets, transfers between wallets and one
 * charge per paid call. Every operation is synchronous (`node:sqlite`), so a caller can check, hold and record in one step
 * with no other request in between.
 *
 * Amounts are whole micro-yuan (1 元 = 1,000,000). A wallet's available money is `received − given − spent − held`;
 * the `company` wallet has no limit. Wallet ids: `company`, `d:<department>`, `g:<group lead>`, `p:<account>`.
 * A charge is keyed by its request (`chat:<server request id>`, `gen:<job id>`, `asr:<receipt id>`, `search:<id>`):
 * holding, settling and releasing the same key again never moves money twice. Transfers are keyed by their request key
 * and never change once written.
 */
import {DatabaseSync} from 'node:sqlite';
import {mkdir,lstat,open} from 'node:fs/promises';
import {dirname,isAbsolute} from 'node:path';
import {createTrialSpendStore} from './trial-spend.mjs';

const SCHEMA_VERSION=2;
// Another process (for example the registration-credit worker) may hold the write lock briefly; a write waits for it.
const BUSY_TIMEOUT_MS=5000;
/** Micro-yuan in one 元. */
export const MICROS_PER_YUAN=1_000_000;
/** Charge kinds. */
export const CHARGE_KINDS=Object.freeze(['chat','image','video','upscale','erase','asr','search','embedding']);
/** Charge states: `held` before the call ends, `estimated` priced from list prices or a quote, `exact` matched with the supplier's own charge, `released` nothing charged. */
export const CHARGE_STATES=Object.freeze(['held','estimated','exact','released']);
const WALLET=/^(?:company|[dgp]:[A-Za-z0-9_.:-]{1,96})$/;
const KEY=/^[a-z]{2,8}:[A-Za-z0-9_.:-]{1,160}$/;
const LABEL=/^[^\x00-\x1f\x7f]{1,200}$/;
const MAX_MICROS=1_000_000*MICROS_PER_YUAN;
const LABELS=['model_requested','model_answered','provider','price_version','basis','bot_id','bot_name','session_key','batch_id','project','group_id','dept_id','upstream_request_id'];

/** Ledger failure with a fixed public code. */
export class CreditError extends Error{
 /** @param {string} code Public error code. @param {number} [status] HTTP status. */
 constructor(code,status=400){super(code);this.code=code;this.status=status;}
}

const micros=(value,name)=>{if(!Number.isSafeInteger(value)||value<0||value>MAX_MICROS)throw new CreditError('invalid_'+name);return value;};
const label=value=>typeof value==='string'&&LABEL.test(value)?value:null;
const kindOf=id=>id==='company'?'company':{d:'dept',g:'group',p:'person'}[id[0]];
const transferNote=reason=>reason===null?null:label(String(reason).slice(0,100));
const transferLeg=row=>({from:row.from_id,to:row.to_id,micros:Number(row.micros)});

const DAY_MS=86_400_000,BEIJING_MS=28_800_000,LAST_MS=8.64e15;
/** Epoch ms of the Beijing midnight at or before `ms` (clamped to the times a `Date` can hold). */
const beijingDay=ms=>{const at=Math.min(Math.max(ms,-LAST_MS),LAST_MS);return at-((at+BEIJING_MS)%DAY_MS+DAY_MS)%DAY_MS;};
const beijingDaySql=at=>`${at}-((${at}+${BEIJING_MS})%${DAY_MS}+${DAY_MS})%${DAY_MS}`;
const unitsSql=(kind,json)=>`CASE ${kind} WHEN 'chat' THEN COALESCE(json_extract(${json},'$.input'),0)+COALESCE(json_extract(${json},'$.output'),0)
 WHEN 'image' THEN json_extract(${json},'$.images') WHEN 'search' THEN json_extract(${json},'$.searches') WHEN 'embedding' THEN json_extract(${json},'$.tokens')
 ELSE json_extract(${json},'$.seconds') END`;
// What one charge row (columns prefixed `t`) adds to each summary column; `charge_days` and `totals` both use these.
const SUMS=['calls','micros','held','estimated','priced','unpriced','units','units_n'];
const sumsSql=t=>{
 const units=unitsSql(t+'kind',t+'units_json'),settled=`${t}state IN ('estimated','exact')`;
 return ['1',`COALESCE(${t}micros,0)`,t+'held',`${t}state='estimated'`,`(${t}basis IS NOT 'unpriced' AND ${settled})`,`(${t}basis IS 'unpriced' AND ${settled})`,units,`(${units}) IS NOT NULL`];
};
const chargeDayUpsert=(t,sign)=>`INSERT INTO charge_days(day,account,kind,${SUMS.join(',')})
 VALUES(${beijingDaySql(t+'created_at')},${t}account,${t}kind,${sumsSql(t).map(sql=>sign+'('+sql+')').join(',')})
 ON CONFLICT(day,account,kind) DO UPDATE SET ${SUMS.filter(name=>name!=='units').map(name=>`${name}=${name}+excluded.${name}`).join(',')},
 units=CASE WHEN units_n+excluded.units_n=0 THEN NULL WHEN excluded.units IS NULL THEN units ELSE COALESCE(units,0)+excluded.units END;`;
// After a charge leaves its day (deleted, or its day, person or kind changed) that day's row goes when no charge is left in it.
const chargeDayEmptied=`DELETE FROM charge_days WHERE day=${beijingDaySql('OLD.created_at')} AND account=OLD.account AND kind=OLD.kind AND calls=0;`;
const CHARGE_DAYS=`CREATE TABLE IF NOT EXISTS charge_days(day INTEGER NOT NULL,account TEXT NOT NULL,kind TEXT NOT NULL,calls INTEGER NOT NULL,micros INTEGER NOT NULL,held INTEGER NOT NULL,
  estimated INTEGER NOT NULL,priced INTEGER NOT NULL,unpriced INTEGER NOT NULL,units,units_n INTEGER NOT NULL,PRIMARY KEY(day,account,kind)) WITHOUT ROWID;
 DROP TRIGGER IF EXISTS charge_days_insert;DROP TRIGGER IF EXISTS charge_days_update;DROP TRIGGER IF EXISTS charge_days_delete;
 CREATE TRIGGER charge_days_insert AFTER INSERT ON charges BEGIN ${chargeDayUpsert('NEW.','')} END;
 CREATE TRIGGER charge_days_update AFTER UPDATE OF account,kind,state,held,micros,units_json,basis,created_at ON charges BEGIN ${chargeDayUpsert('OLD.','-')}${chargeDayUpsert('NEW.','')}${chargeDayEmptied} END;
 CREATE TRIGGER charge_days_delete AFTER DELETE ON charges BEGIN ${chargeDayUpsert('OLD.','-')}${chargeDayEmptied} END;
 DELETE FROM charge_days;
 INSERT INTO charge_days(day,account,kind,${SUMS.join(',')}) SELECT ${beijingDaySql('created_at')},account,kind,${sumsSql('').map(sql=>`sum(${sql})`).join(',')} FROM charges GROUP BY 1,2,3;`;

// `charge_labels`: the same sums without units per person, Beijing day, model (the one that answered, else the one asked for)
// and Bot (name, else id); '' stands for a missing model or Bot so each group has one row.
const MODEL_OF=t=>`COALESCE(${t}model_answered,${t}model_requested,'')`,BOT_OF=t=>`COALESCE(${t}bot_name,${t}bot_id,'')`,LABEL_SUMS=SUMS.slice(0,6);
const chargeLabelUpsert=(t,sign)=>`INSERT INTO charge_labels(day,account,model,bot,${LABEL_SUMS.join(',')})
 VALUES(${beijingDaySql(t+'created_at')},${t}account,${MODEL_OF(t)},${BOT_OF(t)},${sumsSql(t).slice(0,6).map(sql=>sign+'('+sql+')').join(',')})
 ON CONFLICT(day,account,model,bot) DO UPDATE SET ${LABEL_SUMS.map(name=>`${name}=${name}+excluded.${name}`).join(',')};`;
const chargeLabelEmptied=`DELETE FROM charge_labels WHERE day=${beijingDaySql('OLD.created_at')} AND account=OLD.account AND model=${MODEL_OF('OLD.')} AND bot=${BOT_OF('OLD.')} AND calls=0;`;
const CHARGE_LABELS=`CREATE TABLE IF NOT EXISTS charge_labels(day INTEGER NOT NULL,account TEXT NOT NULL,model TEXT NOT NULL,bot TEXT NOT NULL,calls INTEGER NOT NULL,micros INTEGER NOT NULL,
  held INTEGER NOT NULL,estimated INTEGER NOT NULL,priced INTEGER NOT NULL,unpriced INTEGER NOT NULL,PRIMARY KEY(day,account,model,bot)) WITHOUT ROWID;
 DROP TRIGGER IF EXISTS charge_labels_insert;DROP TRIGGER IF EXISTS charge_labels_update;DROP TRIGGER IF EXISTS charge_labels_delete;
 CREATE TRIGGER charge_labels_insert AFTER INSERT ON charges BEGIN ${chargeLabelUpsert('NEW.','')} END;
 CREATE TRIGGER charge_labels_update AFTER UPDATE OF account,state,held,micros,basis,created_at,model_requested,model_answered,bot_name,bot_id ON charges
  BEGIN ${chargeLabelUpsert('OLD.','-')}${chargeLabelUpsert('NEW.','')}${chargeLabelEmptied} END;
 CREATE TRIGGER charge_labels_delete AFTER DELETE ON charges BEGIN ${chargeLabelUpsert('OLD.','-')}${chargeLabelEmptied} END;
 DELETE FROM charge_labels;
 INSERT INTO charge_labels(day,account,model,bot,${LABEL_SUMS.join(',')}) SELECT ${beijingDaySql('created_at')},account,${MODEL_OF('')},${BOT_OF('')},
  ${sumsSql('').slice(0,6).map(sql=>`sum(${sql})`).join(',')} FROM charges GROUP BY 1,2,3,4;`;

/**
 * Pieces of the window `[from, to)` for a summary from `charge_days` or `charge_labels`: one run of whole Beijing days (`days`, or null) and
 * charge time ranges added (`sign` '') or taken away ('-'). A partial day at either end is scanned directly, or taken
 * whole minus the rest of that day, whichever spans less time. Times outside the dates a `Date` can hold are scanned directly.
 * @param {number} from Window start in ms (inclusive).
 * @param {number} to Window end in ms (exclusive).
 * @returns {{days:{from:number,to:number}|null,ranges:Array<{from:number,to:number,sign:''|'-'}>}} Day run and charge ranges.
 */
function splitDays(from,to){
 const ranges=[],lo=Math.min(Math.max(from,0),LAST_MS),hi=Math.max(Math.min(to,LAST_MS),lo);
 if(from<lo)ranges.push({from,to:Math.min(to,lo),sign:''});
 if(hi<to)ranges.push({from:Math.max(from,hi),to,sign:''});
 if(lo>=hi)return {days:null,ranges};
 // The part [a, b) of the day starting at `day`: true when that day is read from the summary table.
 const edge=(day,a,b)=>{
  if(b-a<=DAY_MS/2){ranges.push({from:a,to:b,sign:''});return false;}
  if(a>day)ranges.push({from:day,to:a,sign:'-'});
  if(b<day+DAY_MS)ranges.push({from:b,to:day+DAY_MS,sign:'-'});
  return true;
 };
 const first=beijingDay(lo),last=beijingDay(hi-1);let start=first,end=last+DAY_MS;
 if(first===last){if(!edge(first,lo,hi))return {days:null,ranges};}
 else{if(!edge(first,lo,first+DAY_MS))start+=DAY_MS;if(!edge(last,last,hi))end-=DAY_MS;}
 return {days:start<end?{from:start,to:end}:null,ranges};
}

/**
 * Open the ledger, creating its private directory (0700) and file (0600) when missing.
 * @param {string} file Absolute database path, for example `<accounts dir>/credit/credit.sqlite`.
 * @param {object} [options] `{now, migrate}`: clock in ms; `migrate` only in the gateway process (see `createCreditStore`).
 * @returns {Promise<ReturnType<typeof createCreditStore>>} Ledger operations.
 * @throws {Error} A relative path, a linked directory or file, a schema newer than this code, or without `migrate` a schema older than it.
 */
export async function openCreditStore(file,{now=Date.now,migrate=false}={}){
 if(!isAbsolute(file))throw Error('Credit ledger path must be absolute');
 await mkdir(dirname(file),{recursive:true,mode:0o700});
 const dir=await lstat(dirname(file));if(!dir.isDirectory()||dir.isSymbolicLink())throw Error('Credit ledger directory must be a real directory');
 const handle=await open(file,'a',0o600);await handle.close();
 const info=await lstat(file);if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1)throw Error('Credit ledger file must be a private regular file');
 return createCreditStore(new DatabaseSync(file),{now,migrate});
}

/**
 * Ledger operations over an open database (tests pass `new DatabaseSync(':memory:')`). Every write waits up to five seconds
 * for another connection's write lock. With `migrate` (the gateway process only) opening creates or upgrades the schema and
 * runs each one-time backfill whose `meta` mark is missing; without it opening writes nothing, so a process that loads the
 * gateway's module never blocks the gateway's writes while it opens, and a ledger older than this code is refused.
 * @param {DatabaseSync} db Database.
 * @param {object} [options] `{now, migrate}` clock in ms and whether this connection owns schema changes.
 * @returns {object} Wallet, charge, transfer and notice operations plus `close`.
 * @throws {Error} A schema newer than this code, or without `migrate` a schema older than it.
 */
export function createCreditStore(db,{now=Date.now,migrate=false}={}){
 db.exec(`PRAGMA busy_timeout=${BUSY_TIMEOUT_MS};PRAGMA synchronous=NORMAL;`);
 const version=db.prepare('PRAGMA user_version').get().user_version;
 if(version>SCHEMA_VERSION)throw Error('Credit ledger schema is newer than this gateway');
 if(version<SCHEMA_VERSION&&!migrate)throw Error('Credit ledger schema is older than this code; only the gateway process upgrades it');
 if(version===0){
  db.exec(`BEGIN IMMEDIATE;
   CREATE TABLE wallets(id TEXT PRIMARY KEY,kind TEXT NOT NULL,received INTEGER NOT NULL DEFAULT 0,given INTEGER NOT NULL DEFAULT 0,spent INTEGER NOT NULL DEFAULT 0,held INTEGER NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL);
   CREATE TABLE transfers(seq INTEGER PRIMARY KEY AUTOINCREMENT,request_key TEXT NOT NULL,leg INTEGER NOT NULL,from_id TEXT NOT NULL,to_id TEXT NOT NULL,micros INTEGER NOT NULL CHECK(micros>0),
    actor TEXT NOT NULL,via TEXT NOT NULL,reason TEXT,created_at INTEGER NOT NULL,UNIQUE(request_key,leg));
   CREATE INDEX transfers_to ON transfers(to_id,seq);CREATE INDEX transfers_from ON transfers(from_id,seq);
   CREATE TABLE charges(key TEXT PRIMARY KEY,account TEXT NOT NULL,kind TEXT NOT NULL,state TEXT NOT NULL,held INTEGER NOT NULL DEFAULT 0,micros INTEGER,units_json TEXT NOT NULL DEFAULT '{}',
    ${LABELS.map(name=>name+' TEXT').join(',')},created_at INTEGER NOT NULL,settled_at INTEGER,updated_at INTEGER NOT NULL);
   CREATE INDEX charges_account_time ON charges(account,created_at);CREATE INDEX charges_updated ON charges(updated_at);CREATE INDEX charges_state ON charges(state);
   CREATE TABLE notices(id INTEGER PRIMARY KEY,account TEXT NOT NULL,step INTEGER NOT NULL,received INTEGER NOT NULL,at INTEGER NOT NULL,state TEXT NOT NULL,UNIQUE(account,step,received));
   CREATE TABLE daily(account TEXT NOT NULL,day TEXT NOT NULL,kind TEXT NOT NULL,micros INTEGER NOT NULL DEFAULT 0,calls INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(account,day,kind));
   CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
   CREATE TABLE corrections(seq INTEGER PRIMARY KEY AUTOINCREMENT,correction_id TEXT NOT NULL,charge_key TEXT NOT NULL,account TEXT NOT NULL,micros INTEGER NOT NULL,reason TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(correction_id,charge_key));CREATE INDEX corrections_account ON corrections(account,seq);
   PRAGMA user_version=${SCHEMA_VERSION};COMMIT;`);
 }else if(version===1){
  db.exec(`BEGIN IMMEDIATE;CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);CREATE TABLE corrections(seq INTEGER PRIMARY KEY AUTOINCREMENT,correction_id TEXT NOT NULL,charge_key TEXT NOT NULL,account TEXT NOT NULL,micros INTEGER NOT NULL,reason TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(correction_id,charge_key));CREATE INDEX corrections_account ON corrections(account,seq);PRAGMA user_version=${SCHEMA_VERSION};COMMIT;`);
 }
 if(migrate){
  db.exec('PRAGMA journal_mode=WAL;CREATE INDEX IF NOT EXISTS corrections_charge ON corrections(charge_key);');
  // Charges written without a basis (before every charge carried one, or by an older gateway): a hold says `hold`, a release
  // `released`, anything else `unrecorded`. One full scan per `basis_backfill` mark; removing the mark runs it again.
  atomic(()=>{
   if(db.prepare("SELECT 1 FROM meta WHERE key='basis_backfill'").get())return;
   db.exec("UPDATE charges SET basis=CASE state WHEN 'held' THEN 'hold' WHEN 'released' THEN 'released' ELSE 'unrecorded' END WHERE basis IS NULL");
   db.prepare("INSERT INTO meta(key,value) VALUES('basis_backfill',?)").run(String(now()));
  });
  // `charge_days`: per person, Beijing day of creation and kind, the sums `totals` takes over charges, kept by triggers in
  // the transaction of every charge write from any connection. Built from all charges once per `charge_days_build` mark,
  // in the transaction that creates the triggers (one full scan); removing the mark rebuilds it on the next open.
  atomic(()=>{
   if(db.prepare("SELECT 1 FROM meta WHERE key='charge_days_build'").get())return;
   db.exec(CHARGE_DAYS);
   db.prepare("INSERT INTO meta(key,value) VALUES('charge_days_build',?)").run(String(now()));
  });
  // `charge_labels`, kept and built the same way once per `charge_labels_build` mark.
  atomic(()=>{
   if(db.prepare("SELECT 1 FROM meta WHERE key='charge_labels_build'").get())return;
   db.exec(CHARGE_LABELS);
   db.prepare("INSERT INTO meta(key,value) VALUES('charge_labels_build',?)").run(String(now()));
  });
  // The first start of a gateway that catches up on charges still waiting for 剧变's amount (r59, owner 12-08: only from then on):
  // the catch-up never reaches charges written before this mark. Removing the mark sets it again at the next open.
  db.prepare("INSERT OR IGNORE INTO meta(key,value) VALUES('supplier_catchup_from',?)").run(String(now()));
 }
 const getWallet=db.prepare('SELECT * FROM wallets WHERE id=?');
 const getCharge=db.prepare('SELECT * FROM charges WHERE key=?');
 const chargeDaysBuilt=db.prepare("SELECT 1 FROM meta WHERE key='charge_days_build'"),chargeLabelsBuilt=db.prepare("SELECT 1 FROM meta WHERE key='charge_labels_build'");
 const transferRows=db.prepare(`SELECT t.*,m.value AS request_hash FROM transfers t
  LEFT JOIN meta m ON m.key='transfer_request:'||t.request_key WHERE t.request_key=? ORDER BY t.leg`);
 const ensure=id=>{if(!WALLET.test(id))throw new CreditError('invalid_wallet');db.prepare('INSERT OR IGNORE INTO wallets(id,kind,updated_at) VALUES(?,?,?)').run(id,kindOf(id),now());};
 // Running per-person totals by Beijing day and kind, so balance views never scan charges.
 const dayOf=ms=>new Date(Number(ms)+28800000).toISOString().slice(0,10);
 const tally=(account,createdAt,kind,delta,calls)=>{if(delta===0&&calls===0)return;db.prepare('INSERT INTO daily(account,day,kind,micros,calls) VALUES(?,?,?,?,?) ON CONFLICT(account,day,kind) DO UPDATE SET micros=micros+excluded.micros,calls=calls+excluded.calls').run(account,dayOf(createdAt),kind,delta,calls);};
 const move=(id,column,delta)=>db.prepare(`UPDATE wallets SET ${column}=${column}+?,updated_at=? WHERE id=?`).run(delta,now(),id);
 const view=row=>row?{id:row.id,kind:row.kind,received:Number(row.received),given:Number(row.given),spent:Number(row.spent),held:Number(row.held),
  available:row.id==='company'?null:Number(row.received)-Number(row.given)-Number(row.spent)-Number(row.held)}:null;
 const chargeView=row=>row?{...Object.fromEntries(LABELS.map(name=>[name,row[name]??null])),key:row.key,account:row.account,kind:row.kind,state:row.state,held:Number(row.held),
  micros:row.micros===null?null:Number(row.micros),units:JSON.parse(row.units_json),createdAt:Number(row.created_at),settledAt:row.settled_at===null?null:Number(row.settled_at)}:null;
 function atomic(work){db.exec('BEGIN IMMEDIATE');try{const result=work();db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}}
 const cleanLabels=labels=>Object.fromEntries(LABELS.map(name=>[name,label(labels?.[name])]));
 const checkKey=key=>{if(typeof key!=='string'||!KEY.test(key))throw new CreditError('invalid_key');return key;};
 const checkAccount=account=>{if(typeof account!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(account))throw new CreditError('invalid_account');return account;};
 const zeroOutputBefore="kind='chat' AND state='estimated' AND micros>0 AND COALESCE(json_extract(units_json,'$.output'),0)=0 AND created_at<?";
 const refundRemaining=`micros+COALESCE((SELECT sum(refund.micros) FROM corrections refund
  WHERE refund.charge_key=charges.key AND refund.micros<0),0)`;
 const refundableCharge=db.prepare(`SELECT key,account,kind,created_at,${refundRemaining} AS remaining
  FROM charges WHERE key=? AND ${zeroOutputBefore}`);
 const insertCorrection=db.prepare('INSERT OR IGNORE INTO corrections(correction_id,charge_key,account,micros,reason,created_at) VALUES(?,?,?,?,?,?)');
 const checkCorrection=(id,reason)=>{
  if(typeof id!=='string'||!/^[A-Za-z0-9_.:-]{1,80}$/.test(id)||!label(reason))throw new CreditError('invalid_correction');
 };
 function writeCorrection(row,correctionId,amount,reason){
  if(!insertCorrection.run(correctionId,row.key,row.account,amount,reason,now()).changes)return 0;
  move('p:'+row.account,'spent',amount);tally(row.account,row.created_at,row.kind,amount,0);
  return amount;
 }

 const protectedChat=row=>row?.kind==='chat'&&(row.basis==='trial_hold'||row.basis==='trial_final');
 function updateHold(key,amount,labels,within){
  const row=getCharge.get(key);if(!row||row.state!=='held'||protectedChat(row))return false;
  const values=cleanLabels(labels),set=LABELS.filter(name=>values[name]!==null);
  const held=within?Math.min(amount,Math.max(0,view(getWallet.get('p:'+row.account)).available+Number(row.held))):amount;
  db.prepare(`UPDATE charges SET held=?,${set.map(name=>name+'=?,').join('')}updated_at=? WHERE key=?`).run(held,...set.map(name=>values[name]),now(),key);
  move('p:'+row.account,'held',held-Number(row.held));return true;
 }
 function insertHold(key,account,kind,held,units,labels){
  const time=now(),values=cleanLabels({basis:'hold',...labels});
  db.prepare(`INSERT INTO charges(key,account,kind,state,held,micros,units_json,${LABELS.join(',')},created_at,updated_at) VALUES(?,?,?,'held',?,NULL,?,${LABELS.map(()=>'?').join(',')},?,?)`)
   .run(key,account,kind,held,JSON.stringify(units),...LABELS.map(name=>values[name]),time,time);
  move('p:'+account,'held',held);
 }
 function finishCharge(row,state,amount,units,values,time){
  const wallet='p:'+row.account,before=row.micros===null?0:Number(row.micros);
  if(row.state==='exact'||row.state==='released'||(row.state==='estimated'&&state==='estimated'))return {moved:0,micros:before,account:row.account};
  const set=LABELS.filter(name=>values[name]!==null);
  db.prepare(`UPDATE charges SET state=?,held=0,micros=?,${units?'units_json=?,':''}${set.map(name=>name+'=?,').join('')}settled_at=COALESCE(settled_at,?),updated_at=? WHERE key=?`)
   .run(state,amount,...units?[JSON.stringify(units)]:[],...set.map(name=>values[name]),time,time,row.key);
  if(row.state==='held')move(wallet,'held',-Number(row.held));
  move(wallet,'spent',amount-before);tally(row.account,row.created_at,row.kind,amount-before,row.state==='held'?1:0);
  return {moved:amount-before,micros:amount,account:row.account};
 }
 // Trial holds and settlements run inside the same ledger transaction as their supplier commitments.
 function coverChat(serverId,grant,ceiling,labels){
  const key='chat:'+serverId,{account,model,batchId,projectId}=grant;
  if(getCharge.get(key))return 'duplicate';
  if(ceiling>MAX_MICROS||(view(getWallet.get('p:'+account))?.available??0)<ceiling)return 'wallet';
  insertHold(key,account,'chat',ceiling,{},{
   ...labels,model_requested:model,model_answered:model,batch_id:batchId,project:projectId,basis:'trial_hold',
  });
  return null;
 }
 function readChat(attempt){
  const row=getCharge.get('chat:'+attempt.serverId);
  if(!protectedChat(row)||row.account!==attempt.account)return null;
  return {state:row.state,heldMicros:row.held,spentMicros:row.micros};
 }
 function settleChat(attempt,amount){
  const row=getCharge.get('chat:'+attempt.serverId);
  if(!protectedChat(row)||row.account!==attempt.account)return false;
  if(attempt.state==='final')return row.basis==='trial_final'&&row.state==='exact'&&row.micros===amount;
  if(row.basis!=='trial_hold'||row.state!=='held'||row.held!==attempt.maxMicros||row.micros!==null)return false;
  finishCharge(row,'exact',amount,null,cleanLabels({basis:'trial_final'}),now());
  return true;
 }
 return {
  trialSpend:createTrialSpendStore({db,atomic,now,coverChat,settleChat,readChat}),
  /** One wallet with its available money (`null` for the company), or null when it never held money.
   * @param {string} id Wallet id.
   * @returns {object|null} `{id, kind, received, given, spent, held, available}`.
   */
  wallet(id){return view(getWallet.get(id));},
  /** Wallets by id prefix (`p:`, `g:`, `d:`), newest change first.
   * @param {string} prefix Prefix.
   * @returns {object[]} Wallets.
   */
  wallets(prefix){return db.prepare('SELECT * FROM wallets WHERE id>=? AND id<? ORDER BY id').all(prefix,prefix+'￿').map(view);},
  /**
   * Hold money for one paid call before it starts. Refuses only when `enforce` is set: `unallocated` when the person
   * never received money, `used_up` when nothing is left (any call), `not_enough` when `need` is `full` and the hold is
   * more than what is left. A key already held or settled answers `{ok:true, repeated:true}` and moves nothing.
   * With `within`, the hold is at most what is available (never below 0), so that an estimate larger than the person's money does not
   * take the displayed balance below 0; the call settles at its own cost whatever it held.
   * @param {object} input `{key, account, kind, micros, need:'positive'|'full', enforce, within?, units?, labels?}`.
   * @returns {{ok:boolean,repeated?:boolean,refusal?:'unallocated'|'used_up'|'not_enough',available:number,received:number}} Outcome and the person's money after it.
   */
  hold({key,account,kind,micros:amount,need='positive',enforce=false,within=false,units={},labels={}}){
   checkKey(key);checkAccount(account);micros(amount,'amount');if(!CHARGE_KINDS.includes(kind))throw new CreditError('invalid_kind');
   return atomic(()=>{
    const id='p:'+account;ensure(id);
    const current=view(getWallet.get(id));
    if(getCharge.get(key))return {ok:true,repeated:true,available:current.available,received:current.received};
    if(enforce){
     const refusal=current.received===0?'unallocated':current.available<=0?'used_up':need==='full'&&amount>current.available?'not_enough':undefined;
     if(refusal)return {ok:false,refusal,available:current.available,received:current.received};
    }
    const held=within?Math.min(amount,Math.max(0,current.available)):amount;
    insertHold(key,account,kind,held,units,labels);
    return {ok:true,available:current.available-held,received:current.received};
   });
  },
  /** Change the amount held for a call that is still running (another model of the chain answers it). A settled or unknown key is left alone.
   * @param {string} key Charge key.
   * @param {number} amount New hold in micro-yuan.
   * @param {object} [labels] Labels to update (for example `model_answered`).
   * @param {{within?:boolean}} [options] With `within`, the new hold is at most what the person's money leaves for this call (its own
   *   hold counts as available), never below 0, as in `hold`.
   * @returns {boolean} True when the hold changed.
   */
  rehold(key,amount,labels={},{within=false}={}){
   checkKey(key);micros(amount,'amount');
   return atomic(()=>updateHold(key,amount,labels,within));
  },
  /**
   * Charge a call: the hold (if any) is replaced by the amount. Settling a settled key again changes only `exact`
   * corrections of an `estimated` charge (the difference moves); the same amount again moves nothing. A key that was
   * never held is recorded directly for `account`.
   * @param {object} input `{key, micros, state:'estimated'|'exact', account?, kind?, units?, labels?}`.
   * @returns {{moved:number,micros:number,account:string}|null} Money moved by this call, or null for an unknown key without `account`.
   */
  settle({key,micros:amount,state='estimated',account,kind,units,labels={}}){
   checkKey(key);micros(amount,'amount');if(state!=='estimated'&&state!=='exact')throw new CreditError('invalid_state');
   return atomic(()=>{
    const row=getCharge.get(key),time=now(),values=cleanLabels(labels);
    if(protectedChat(row))throw new CreditError('trial_settlement_required');
    if(!row){
     if(account===undefined)return null;checkAccount(account);if(!CHARGE_KINDS.includes(kind))throw new CreditError('invalid_kind');
     ensure('p:'+account);
     db.prepare(`INSERT INTO charges(key,account,kind,state,held,micros,units_json,${LABELS.join(',')},created_at,settled_at,updated_at) VALUES(?,?,?,?,0,?,?,${LABELS.map(()=>'?').join(',')},?,?,?)`)
      .run(key,account,kind,state,amount,JSON.stringify(units??{}),...LABELS.map(name=>values[name]),time,time,time);
     move('p:'+account,'spent',amount);tally(account,time,kind,amount,1);return {moved:amount,micros:amount,account};
    }
    return finishCharge(row,state,amount,units,values,time);
   });
  },
  /** Release a held call that charged nothing (failed before the supplier charged, or stopped). Only a held key changes.
   * @param {string} key Charge key.
   * @param {{units?:object}} [options] Units to record in place of the held call's (a settled hold names the evidence it was settled by).
   * @returns {boolean} True when money was released.
   */
  release(key,{units}={}){
   checkKey(key);
   return atomic(()=>{
    const row=getCharge.get(key);if(!row||row.state!=='held'||protectedChat(row))return false;
    if(units)db.prepare('UPDATE charges SET units_json=? WHERE key=?').run(JSON.stringify(units),key);
    db.prepare("UPDATE charges SET state='released',held=0,micros=0,basis='released',settled_at=?,updated_at=? WHERE key=?").run(now(),now(),key);
    move('p:'+row.account,'held',-Number(row.held));return true;
   });
  },
  /** Outstanding generation holds, including the payer and operation for identity checks during recovery.
   * @returns {Array<{key:string,account:string,kind:string}>} Held generation charges.
   */
  generationHolds(){
   return db.prepare("SELECT key,account,kind FROM charges WHERE state='held' AND key>='gen:' AND key<'gen;'").all();
  },
  /** One charge. @param {string} key Charge key. @returns {object|null} Charge. */
  charge(key){return chargeView(getCharge.get(key));},
  /** Read only. A corrected charge no longer confirms the original price. */
  asrUncorrected(key){
   return chargeView(db.prepare('SELECT * FROM charges WHERE key=? AND NOT EXISTS (SELECT 1 FROM corrections WHERE charge_key=charges.key)').get(key));
  },
  /**
   * Charges of one person, newest first.
   * @param {object} input `{account, kind?, from, to, limit?, before?, beforeKey?}`. A key breaks ties at the cursor timestamp.
   * @returns {object[]} Charges.
   */
  charges({account,kind,from=0,to=Number.MAX_SAFE_INTEGER,limit=50,before=Number.MAX_SAFE_INTEGER,beforeKey}){
   checkAccount(account);
   if(kind!==undefined&&!CHARGE_KINDS.includes(kind))throw new CreditError('invalid_kind');
   if(beforeKey!==undefined)checkKey(beforeKey);
   const cursor=beforeKey===undefined?'created_at<?':'(created_at,key)<(?,?)';
   return db.prepare(`SELECT * FROM charges WHERE account=? AND created_at>=? AND created_at<?
     AND ${cursor}${kind===undefined?'':' AND kind=?'} ORDER BY created_at DESC,key DESC LIMIT ?`)
    .all(account,from,to,before,...beforeKey===undefined?[]:[beforeKey],...kind===undefined?[]:[kind],Math.min(Math.max(limit,1),200)).map(chargeView);
  },
  /**
   * Totals of settled and held money in a range: every charge created in it, plus every correction booked in it under
   * its original charge's labels. Grouped by account, kind or day, whole Beijing days come from `charge_days`, and grouped
   * by model or Bot from `charge_labels`, each while its build mark is present; only the charges of a partial first or last
   * day are scanned. Groupings by group or department scan the range's charges.
   * @param {object} input `{accounts?:string[], by:'account'|'kind'|'model'|'bot'|'day'|'group_id'|'dept_id', from, to}` (accounts null for everyone).
   * @returns {Array<{key:string|null,calls:number,micros:number,held:number,estimated:number,priced:number,unpriced:number,units?:number}>} All groups, largest `micros + held` first, then by key descending. Units are summed when grouped by kind.
   */
  totals({accounts=null,by,from=0,to=Number.MAX_SAFE_INTEGER}){
   const key={account:t=>t+'account',kind:t=>t+'kind',model:t=>`COALESCE(${t}model_answered,${t}model_requested)`,bot:t=>`COALESCE(${t}bot_name,${t}bot_id)`,
    day:(t,at)=>`strftime('%Y-%m-%d',(${at}+28800000)/1000,'unixepoch')`,group_id:t=>t+'group_id',dept_id:t=>t+'dept_id'}[by];
   if(!key)throw new CreditError('invalid_group_by');
   if(accounts&&(!Array.isArray(accounts)||accounts.length>5000))throw new CreditError('invalid_accounts');
   const one=accounts?.length===1,among=column=>one?` AND ${column}=?`:accounts?` AND ${column} IN (SELECT value FROM json_each(?))`:'';
   const selected=one?[accounts[0]]:accounts?[JSON.stringify(accounts)]:[];
   const units=by==='kind',labelled=by==='model'||by==='bot';
   const table=labelled?chargeLabelsBuilt.get()&&'charge_labels':['account','kind','day'].includes(by)&&chargeDaysBuilt.get()&&'charge_days';
   const fast=Boolean(table),{days,ranges}=fast?splitDays(from,to):{days:null,ranges:[{from,to,sign:''}]};
   const parts=[],params=[];
   if(days){
    const summaryKey=labelled?`NULLIF(${by},'')`:key('','day');
    parts.push(`SELECT ${summaryKey},calls,${(units?SUMS:[...SUMS.slice(0,6),'NULL','0']).join(',')} FROM ${table} WHERE day>=? AND day<?${among('account')}`);
    params.push(days.from,days.to,...selected);
   }
   for(const range of ranges){
    // Without named accounts the charges index (account, created_at) is reached through the accounts charged in the range.
    const everyone=fast&&!accounts,sums=sumsSql('');
    parts.push(`SELECT ${key('','created_at')},${range.sign}1,${(units?sums:[...sums.slice(0,6),'NULL','0']).map(sql=>range.sign+'('+sql+')').join(',')}
     FROM charges WHERE created_at>=? AND created_at<?${everyone?` AND account IN (SELECT account FROM ${table} WHERE day>=? AND day<?)`:among('account')}`);
    params.push(range.from,range.to,...everyone?[beijingDay(range.from),range.to]:selected);
   }
   // CROSS JOIN keeps the small corrections table outermost; otherwise named accounts lead SQLite through all their charges.
   const correctionUnits=unitsSql('k.kind','NULL');
   parts.push(`SELECT ${key('k.','c.created_at')},1,0,c.micros,0,0,0,0,${units?`${correctionUnits},(${correctionUnits}) IS NOT NULL`:'NULL,0'}
    FROM corrections c CROSS JOIN charges k ON k.key=c.charge_key WHERE c.created_at>=? AND c.created_at<?${among('k.account')}`);
   params.push(from,to,...selected);
   return db.prepare(`WITH ledger_events(key,events,${SUMS.join(',')}) AS (${parts.join(' UNION ALL ')})
    SELECT key,sum(calls) calls,sum(micros) micros,sum(held) held,sum(estimated) estimated,sum(unpriced) unpriced,sum(priced) priced,
     CASE WHEN sum(units_n)>0 THEN sum(units) END units
    FROM ledger_events GROUP BY key HAVING sum(events)>0 ORDER BY sum(micros)+sum(held) DESC,key DESC`).all(...params)
    .map(row=>({key:row.key??null,calls:Number(row.calls),micros:Number(row.micros),held:Number(row.held),estimated:Number(row.estimated),
     priced:Number(row.priced),unpriced:Number(row.unpriced),...row.units==null?{}:{units:Number(row.units)}}));
  },
  /**
   * Correction-only money in a booking window, grouped by account or the original charge's kind.
   * @param {object} input `{accounts?:string[], by:'account'|'kind', from, to}`; the correction inherits its charge's kind.
   * @returns {Array<{key:string|null,micros:number}>} Correction micro-yuan per key, positive or negative.
   */
  correctionsTotal({accounts=null,by='account',from=0,to=Number.MAX_SAFE_INTEGER}){
   if(by!=='account'&&by!=='kind')throw new CreditError('invalid_group_by');
   if(accounts&&(!Array.isArray(accounts)||accounts.length>5000))throw new CreditError('invalid_accounts');
   const column=by==='kind'?'k.kind':'k.account',one=accounts?.length===1;
   const filter=one?' AND k.account=?':accounts?` AND k.account IN (SELECT value FROM json_each(?))`:'';
   return db.prepare(`SELECT ${column} AS key,COALESCE(sum(c.micros),0) micros FROM corrections c JOIN charges k ON k.key=c.charge_key
     WHERE c.created_at>=? AND c.created_at<?${filter} GROUP BY 1`).all(from,to,...one?[accounts[0]]:accounts?[JSON.stringify(accounts)]:[])
    .map(row=>({key:row.key??null,micros:Number(row.micros)}));
  },
  /**
   * Read one completed transfer for the original actor and receipt metadata.
   * @param {object} input Request key, actor, channel and reason.
   * @returns {{legs:object[],requestHash:string|null}|null} Original legs and request hash, or null when unwritten.
   */
  transferReceipt({requestKey,actor,via,reason}){
   const rows=transferRows.all(requestKey),first=rows[0];
   if(!first)return null;
   if(first.actor!==actor||first.via!==via||first.reason!==transferNote(reason))throw new CreditError('request_conflict',409);
   return {legs:rows.map(transferLeg),requestHash:first.request_hash};
  },
  /**
   * Move money down or back up the tree in one transaction. Replays with an original request hash match that hash.
   * Other replays match the stored legs. Every leg except one from `company` needs its amount available in the source wallet.
   * @param {object} input `{requestKey, legs:[{from,to,micros}], actor, via:'console'|'muse'|'system'|'opening', reason?, requestHash?}`.
   * @returns {{repeated:boolean,legs:object[]}} The legs as written.
   * @throws {CreditError} `not_enough` (409), `request_conflict` (409) or invalid input.
   */
  transfer({requestKey,legs,actor,via,reason=null,requestHash}){
   if(typeof requestKey!=='string'||!/^[A-Za-z0-9_.:-]{1,160}$/.test(requestKey))throw new CreditError('invalid_request_id');
   if(!Array.isArray(legs)||!legs.length||legs.length>4)throw new CreditError('invalid_legs');
   for(const leg of legs){if(!WALLET.test(leg?.from)||!WALLET.test(leg?.to)||leg.from===leg.to)throw new CreditError('invalid_wallet');micros(leg.micros,'amount');if(leg.micros===0)throw new CreditError('invalid_amount');}
   if(typeof actor!=='string'||!actor||!['console','muse','system','opening'].includes(via))throw new CreditError('invalid_actor');
   const note=transferNote(reason);
   return atomic(()=>{
    const existing=transferRows.all(requestKey);
    if(existing.length){
     const priorHash=existing[0].request_hash;
     const same=requestHash!==undefined&&priorHash!==null?requestHash===priorHash:
      existing.length===legs.length&&existing.every((row,index)=>row.from_id===legs[index].from&&row.to_id===legs[index].to&&Number(row.micros)===legs[index].micros);
     if(!same)throw new CreditError('request_conflict',409);
     return {repeated:true,legs:existing.map(transferLeg)};
    }
    const time=now();
    legs.forEach((leg,index)=>{
     ensure(leg.from);ensure(leg.to);
     if(leg.from!=='company'){const source=view(getWallet.get(leg.from));if(source.available<leg.micros)throw new CreditError('not_enough',409);}
     db.prepare('INSERT INTO transfers(request_key,leg,from_id,to_id,micros,actor,via,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(requestKey,index,leg.from,leg.to,leg.micros,actor,via,note,time);
     move(leg.from,'given',leg.micros);move(leg.to,'received',leg.micros);
    });
    if(requestHash!==undefined)db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run('transfer_request:'+requestKey,requestHash);
    return {repeated:false,legs:legs.map(({from,to,micros:amount})=>({from,to,micros:amount}))};
   });
  },
  /** Transfers into or out of a wallet, newest first, optionally limited to one exact request key.
   * @param {object} input `{wallet, limit?, requestKey?}`.
   * @returns {object[]} `{seq, requestKey, leg, from, to, micros, actor, via, reason, at}`.
   */
  transfers({wallet,limit=50,requestKey}){
   if(!WALLET.test(wallet))throw new CreditError('invalid_wallet');
   const rows=requestKey===undefined?db.prepare('SELECT * FROM transfers WHERE from_id=? OR to_id=? ORDER BY seq DESC LIMIT ?').all(wallet,wallet,Math.min(Math.max(limit,1),200)):
    transferRows.all(requestKey).filter(row=>row.from_id===wallet||row.to_id===wallet).reverse();
   return rows.map(row=>({seq:Number(row.seq),requestKey:row.request_key,leg:Number(row.leg),...transferLeg(row),actor:row.actor,via:row.via,reason:row.reason,at:Number(row.created_at)}));
  },
  /** Transfers made with a request key prefix (for example `opening:`), to check a batch. @param {string} prefix Prefix. @returns {number} Count. */
  countTransfers(prefix){return Number(db.prepare('SELECT count(DISTINCT request_key) n FROM transfers WHERE request_key>=? AND request_key<?').get(prefix,prefix+'￿').n);},
  /**
   * Record that a person reached a reminder step for the money they have received so far; a step is recorded once per
   * received total, so it can fire again after a top-up.
   * @param {object} input `{account, step}`.
   * @returns {{id:number,account:string,step:number,spent:number,received:number}|null} The new notice, or null when already recorded or not reached.
   */
  reach({account,step}){
   checkAccount(account);
   return atomic(()=>{
    const wallet=view(getWallet.get('p:'+account));if(!wallet||wallet.received===0)return null;
    const used=wallet.spent+wallet.held;if(used*100<wallet.received*step)return null;
    const result=db.prepare('INSERT OR IGNORE INTO notices(account,step,received,at,state) VALUES(?,?,?,?,?)').run(account,step,wallet.received,now(),'pending');
    return result.changes?{id:Number(result.lastInsertRowid),account,step,spent:wallet.spent,received:wallet.received}:null;
   });
  },
  /** Mark a notice delivered or failed. @param {number} id Notice id. @param {'sent'|'failed'} state New state. @returns {void} */
  noticeState(id,state){db.prepare('UPDATE notices SET state=? WHERE id=?').run(state,id);},
  /** Newest notices. @param {object} [input] `{account?, limit?}`. @returns {object[]} Notices. */
  notices({account=null,limit=50}={}){
   const rows=account?db.prepare('SELECT * FROM notices WHERE account=? ORDER BY id DESC LIMIT ?').all(account,limit):db.prepare('SELECT * FROM notices ORDER BY id DESC LIMIT ?').all(limit);
   return rows.map(row=>({id:Number(row.id),account:row.account,step:Number(row.step),received:Number(row.received),at:Number(row.at),state:row.state}));
  },
  /** Holds eligible for age-based recovery, oldest first. Trials require a signed final. @param {number} olderThan ms timestamp. @returns {object[]} Charges. */
  staleHolds(olderThan){return db.prepare("SELECT * FROM charges WHERE state='held' AND basis IS NOT 'trial_hold' AND created_at<? ORDER BY created_at LIMIT 500").all(olderThan).map(chargeView);},
  /**
   * Charges last written at or after `since` that are still `estimated` and name 剧变's request id, in the order they were
   * settled: the charges waiting for 剧变's own amount (credit.mjs `supplierResume`). At most 50000.
   * @param {number} since ms timestamp.
   * @returns {object[]} Charges.
   */
  supplierPending(since){
   return db.prepare("SELECT * FROM charges WHERE updated_at>=? AND state='estimated' AND upstream_request_id IS NOT NULL ORDER BY settled_at,key LIMIT 50000").all(since).map(chargeView);
  },
  /**
   * Chat charges 剧变's own amount settled (basis `supplier`) and last written at or after `since`, the newest `limit` of them, oldest
   * first: what the gateway's learned chat prices start from (credit.mjs).
   * @param {number} since Epoch milliseconds.
   * @param {number} [limit] Most rows (default 100000).
   * @returns {Array<{key:string,model:string|null,units:object,micros:number,updatedAt:number}>} Charges.
   */
  /** When the catch-up on charges waiting for 剧变's amount may start (the `supplier_catchup_from` mark). @returns {number|null} Epoch milliseconds, or null without the mark. */
  catchUpFrom(){const row=db.prepare("SELECT value FROM meta WHERE key='supplier_catchup_from'").get();return row?Number(row.value):null;},
  /**
   * Chat charges still `estimated` with 剧变's request id, last written in `[from, to)`: what the catch-up looks up in 剧变's log.
   * @param {number} from Epoch milliseconds.
   * @param {number} to Epoch milliseconds.
   * @param {number} [limit] Most rows (default 20000), oldest first.
   * @returns {Array<{key:string,model:string|null,requestId:string,createdAt:number,settledAt:number|null,micros:number,basis:string|null}>} Charges.
   */
  supplierBacklog(from,to,limit=20000){
   return db.prepare("SELECT key,model_answered,upstream_request_id,created_at,settled_at,micros,basis FROM charges WHERE updated_at>=? AND updated_at<? AND state='estimated' AND kind='chat' AND upstream_request_id IS NOT NULL ORDER BY updated_at LIMIT ?")
    .all(from,to,limit).map(row=>({key:row.key,model:row.model_answered,requestId:row.upstream_request_id,createdAt:Number(row.created_at),settledAt:row.settled_at===null?null:Number(row.settled_at),micros:Number(row.micros??0),basis:row.basis}));
  },
  supplierChatSamples(since,limit=100000){
   return db.prepare("SELECT key,model_answered,units_json,micros,updated_at FROM charges WHERE updated_at>=? AND kind='chat' AND basis='supplier' AND state='exact' ORDER BY updated_at DESC LIMIT ?")
    .all(since,limit).reverse().map(row=>({key:row.key,model:row.model_answered,units:JSON.parse(row.units_json),micros:Number(row.micros),updatedAt:Number(row.updated_at)}));
  },
  /**
   * One person's spending from the running daily totals.
   * @param {object} input `{account, from?, to?}` Beijing days `YYYY-MM-DD` (inclusive).
   * @returns {{byKind:Array<{kind:string,calls:number,micros:number}>,byDay:Array<{day:string,micros:number}>}} Totals.
   */
  spending({account,from='0000-00-00',to='9999-99-99'}){
   checkAccount(account);
   const byKind=db.prepare('SELECT kind,sum(calls) calls,sum(micros) micros FROM daily WHERE account=? AND day>=? AND day<=? GROUP BY kind ORDER BY micros DESC').all(account,from,to).map(row=>({kind:row.kind,calls:Number(row.calls),micros:Number(row.micros)}));
   const byDay=db.prepare('SELECT day,sum(micros) micros FROM daily WHERE account=? AND day>=? AND day<=? GROUP BY day ORDER BY day').all(account,from,to).map(row=>({day:row.day,micros:Number(row.micros)}));
   return {byKind,byDay};
  },
  /**
   * Set each listed person's charges to their department under `rule`, once per rule (kept in `meta`).
   * @param {{rule:string,departments:Map<string,string|null>}} input Rule name and each account's department wallet id (or null).
   * @returns {number|null} Charges changed, or null when this rule was applied before.
   */
  restamp({rule,departments}){
   return atomic(()=>{
    if(db.prepare("SELECT value FROM meta WHERE key='dept_rule'").get()?.value===rule)return null;
    const update=db.prepare('UPDATE charges SET dept_id=? WHERE account=? AND dept_id IS NOT ?');let changed=0;
    for(const [account,dept] of departments)changed+=Number(update.run(dept,account,dept).changes);
    db.prepare("INSERT INTO meta(key,value) VALUES('dept_rule',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(rule);
    return changed;
   });
  },
  /**
   * Append one correction to a charge: the charge row stays as written, the correction (negative = refund) moves the
   * person's spent money and daily total. A correction id applies to a charge once.
   * @param {{correctionId:string,chargeKey:string,micros:number,reason:string}} input Correction id, charge, signed amount and reason.
   * @returns {number} Money moved (0 when this correction was already applied to the charge).
   */
  correct({correctionId,chargeKey,micros:amount,reason}){
   checkKey(chargeKey);if(!Number.isSafeInteger(amount)||Math.abs(amount)>MAX_MICROS)throw new CreditError('invalid_amount');
   checkCorrection(correctionId,reason);
   return atomic(()=>{
    const row=getCharge.get(chargeKey);if(!row)throw new CreditError('unknown_charge',404);
    if(protectedChat(row))throw new CreditError('trial_settlement_required');
    return writeCorrection(row,correctionId,amount,reason);
   });
  },
  /**
   * Refund an eligible chat charge up to its remaining amount. The write transaction checks eligibility and prior refunds
   * again so overlapping batches cannot refund the same amount.
   * @param {{correctionId:string,chargeKey:string,before:number,reason:string}} input Batch id, charge, exclusive cutoff in ms and reason.
   * @returns {number} Signed money moved, or 0 when no refund was written.
   */
  refundZeroOutput({correctionId,chargeKey,before,reason}){
   checkKey(chargeKey);checkCorrection(correctionId,reason);
   return atomic(()=>{
    const row=refundableCharge.get(chargeKey,before);
    return row?.remaining>0?writeCorrection(row,correctionId,-row.remaining,reason):0;
   });
  },
  /** A person's corrections, newest first. @param {{account:string,limit?:number}} input Account and page size. @returns {object[]} `{seq, correctionId, chargeKey, micros, reason, at}`. */
  corrections({account,limit=50}){
   checkAccount(account);
   return db.prepare('SELECT * FROM corrections WHERE account=? ORDER BY seq DESC LIMIT ?').all(account,Math.min(Math.max(limit,1),200))
    .map(row=>({seq:Number(row.seq),correctionId:row.correction_id,chargeKey:row.charge_key,micros:Number(row.micros),reason:row.reason,at:Number(row.created_at)}));
  },
  /**
   * Outstanding refunds on estimated chat charges with no recorded output tokens, in charge key order.
   * @param {{before:number,after?:string}} input Exclusive cutoff in ms and previous page's last key.
   * @returns {Array<{key:string,account:string,micros:number}>} Up to 1,000 charges with their unpaid refund amounts.
   */
  zeroOutputChats({before,after=''}){
   return db.prepare(`SELECT * FROM (
     SELECT key,account,${refundRemaining} AS remaining
     FROM charges WHERE ${zeroOutputBefore} AND key>?
    ) WHERE remaining>0 ORDER BY key LIMIT 1000`).all(before,after)
    .map(row=>({key:row.key,account:row.account,micros:Number(row.remaining)}));
  },
  /** Read or set one meta value. @param {string} key Key. @param {string} [value] New value. @returns {string|null} Current value. */
  meta(key,value){
   if(value!==undefined)db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,value);
   return db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value??null;
  },
  /** Close the database. @returns {void} */
  close(){db.close();},
 };
}
