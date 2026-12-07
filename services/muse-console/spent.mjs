/**
 * The one query behind both money pages. 额度 (`已花`) and 用量 (`合计`) show the same figure because both call
 * `spentQuery` with the same window and the same identity range; neither page scans the ledger itself.
 *
 * The ledger is the single source. A spent total is the money settled in a window — charges in state `estimated` or
 * `exact`, plus corrections — never money still held for a running call. The four amounts a page may name:
 * - 报价 (`quote`): the amount a running generation call holds from its quote, not yet settled.
 * - 冻结中 (`held`): all money held for calls still running, quote or not.
 * - 未定价 (`unpriced`): calls the ledger recorded without a price; they are counted, never shown as ¥0.
 * - 实收 (`actual`): the settled money, the same number both pages print as 已花 / 合计.
 *
 * Amounts are fen (integers). A fractional fen in the ledger is rounded once here, so every page printing the same
 * total prints the same string.
 */
import {taken} from './credit-data.mjs';

/** The four amount names fixed across both pages, in the order a detail list shows them. */
export const AMOUNT_NAMES=Object.freeze({quote:'报价',held:'冻结中',unpriced:'未定价',actual:'实收'});

/** The two lines 已花 splits into, which add up to it. */
export const SPEND_LINES=Object.freeze({made:'制作',chat:'聊天'});

/** A range id as the word both pages put beside 已花, so one window is named the same on both. */
export const MONEY_LABEL=Object.freeze({today:'今天',d7:'7 天','7d':'7 天',d30:'30 天','30d':'30 天',month:'本月',last:'上月'});

/** How a total is rounded, stated on both pages beside the figure. */
export const ROUNDING='四舍五入到分，分项尾差计入制作';

/**
 * Every account's settled money in one window, in one request. Both pages print a person's 已花 from this map, so a
 * person's row on 额度 and their row on 用量 are the same number whatever the range.
 * @param {(path:string)=>Promise<{status:number,body:any}>} read Gateway read as the viewer.
 * @param {{from:number,to:number}} span Window.
 * @returns {Promise<Map<string,number>>} Account → whole fen.
 */
export async function spentByAccount(read,{from,to}){
 const amounts=await accountMicros(read,{from,to});
 return new Map([...amounts].map(([account,micros])=>[account,fenOfMicros(micros)]));
}

async function accountMicros(read,{from,to}){
 const answer=await taken(read,'/api/muse/credit/summary?by=account&who=all&from='+from+'&to='+to);
 return new Map((answer.rows??[]).map(row=>[row.key,Math.round(row.fen*MICROS_PER_FEN)]));
}

/**
 * Settled money for each visible wallet row, aggregating micro-yuan before rounding each row once.
 * @param {(path:string)=>Promise<{status:number,body:any}>} read Gateway read as the viewer.
 * @param {{from:number,to:number}} span Window.
 * @param {Array<{id:string,kind:string,account?:string,dept?:string,group?:string}>} rows Visible wallet tree.
 * @returns {Promise<Map<string,number>>} Wallet row ID to whole fen, including the visible people's total under `company`.
 */
export async function spentByRow(read,span,rows){
 const accounts=await accountMicros(read,span),totals=new Map();
 for(const person of rows.filter(row=>row.kind==='person')){
  const amount=accounts.get(person.account)??0;
  for(const id of [person.id,'company',person.dept,person.group].filter(Boolean))totals.set(id,(totals.get(id)??0)+amount);
 }
 return new Map([...rows.map(row=>[row.id,fenOfMicros(totals.get(row.id)??0)]),['company',fenOfMicros(totals.get('company')??0)]]);
}

/** Ledger charge kinds that are a paid generation; the rest is chat, speech and search. */
const GENERATION=new Set(['image','video','upscale','erase']);

/** Ledger charge kinds that cost money and are neither chat nor a paid generation. */
const OTHER_PAID=new Set(['asr','search']);

/** The ledger's chat kind. */
const CHAT=new Set(['chat']);

/** Micro-yuan in one fen. */
const MICROS_PER_FEN=10_000;

const sumFen=(rows,field)=>fenOfMicros(rows.reduce((amount,row)=>amount+Math.round(row[field]*MICROS_PER_FEN),0));

/**
 * The two displayed spend lines. Chat rounds once; production receives the remaining fen of the rounded total,
 * so the displayed lines reconcile without changing ledger entries.
 * @param {Array<{key:string,fen:number}>} rows Kind totals with their fractional fen preserved.
 * @returns {{actual:number,made:number,chat:number}} Whole fen for the total, non-chat production and chat.
 */
export function spendLines(rows){
 const actual=sumFen(rows,'fen'),chat=sumFen(rows.filter(row=>CHAT.has(row.key)),'fen');
 return {actual,made:actual-chat,chat};
}

/**
 * The `who` a tree row reads as: everyone, a department, a group or one account.
 * @param {{kind:string,id:string,lead?:string,account?:string}} row Tree row from `buildTree`.
 * @returns {string} `all`, `dept:<id>`, `group:<lead>` or the account.
 */
export const whoFor=row=>row.kind==='company'?'all':row.kind==='dept'?'dept:'+row.id.slice(2):row.kind==='group'?'group:'+row.lead:row.account;

/**
 * Query one identity range's money for one window. Callers pass the answer straight to their page; nothing is recomputed.
 * @param {(path:string)=>Promise<{status:number,body:any}>} read Gateway read as the viewer.
 * @param {{who:string,from:number,to:number}} input Identity range and window.
 * @returns {Promise<{byKind:Array<{key:string,calls:number,fen:number,held_fen:number,estimated:number,priced:number,unpriced:number,units?:number}>,actual:number,held:number,quote:number,generation:number,chat:number,other:number,made:number,total:number}>}
 *  Settled money by kind and the four amounts; `actual` equals `total`.
 */
export async function spentQuery(read,{who,from,to}){
 const query=encodeURIComponent(who);
 const answer=await taken(read,'/api/muse/credit/summary?by=kind&who='+query+'&from='+from+'&to='+to);
 const rows=answer.rows??[],byKind=rows.map(row=>({...row,fen:roundFen(row.fen),held_fen:roundFen(row.held_fen)}));
 const held=sumFen(rows,'held_fen'),{actual:total,made,chat}=spendLines(rows);
 const sumOf=keys=>sumFen(rows.filter(row=>keys.has(row.key)),'fen');
 const generation=sumOf(GENERATION),other=sumOf(OTHER_PAID);
 return {byKind,actual:total,held,quote:held,generation,chat,other,made,total};
}

/** Ledger reads `chatSpent` keeps in flight at once. */
const CHAT_READS=8;

/**
 * The chat money of exactly the accounts a page filtered, for one window. Each account is read on its own: the gateway's
 * `dept:` and `group:` place people by its own rules, which are not the console's 部门 and 组.
 * @param {(path:string)=>Promise<{status:number,body:any}>} read Gateway read as the viewer.
 * @param {{accounts:string[]|null,from:number,to:number}} input The accounts (null: everyone the viewer may see) and window.
 * @returns {Promise<{fen:number,held:number,unpriced:number}>} Settled chat money, money held for chat calls still running
 *  (whole fen) and chat calls the ledger recorded without a price. Rejects when any read fails, so a partial sum is never shown.
 */
export async function chatSpent(read,{accounts,from,to}){
 const whos=accounts===null?['all']:accounts;
 let micros=0,held=0,unpriced=0;
 for(let at=0;at<whos.length;at+=CHAT_READS){
  const answers=await Promise.all(whos.slice(at,at+CHAT_READS).map(who=>taken(read,'/api/muse/credit/summary?by=kind&who='+encodeURIComponent(who)+'&from='+from+'&to='+to)));
  for(const row of answers.flatMap(answer=>answer.rows??[]).filter(row=>CHAT.has(row.key))){
   micros+=Math.round(row.fen*MICROS_PER_FEN);held+=Math.round(row.held_fen*MICROS_PER_FEN);unpriced+=row.unpriced??0;
  }
 }
 return {fen:fenOfMicros(micros),held:fenOfMicros(held),unpriced};
}

/**
 * One fen figure as both pages print it: whole fen, rounded the same way every time.
 * @param {number|null} fen Micro-yuan or fen from a ledger answer.
 * @returns {number} Whole fen (0 for null).
 */
export const roundFen=fen=>Number.isFinite(fen)?Math.round(fen):0;

/**
 * Fold micro-yuan from the ledger into whole fen, rounding once. Kept beside `roundFen` so the gateway's `micros / 10000`
 * and every page's display are one decision, not two.
 * @param {number} micros Micro-yuan.
 * @returns {number} Whole fen.
 */
export const fenOfMicros=micros=>roundFen(micros/MICROS_PER_FEN);
