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

/**
 * Every account's settled money in one window, in one request. Both pages print a person's 已花 from this map, so a
 * person's row on 额度 and their row on 用量 are the same number whatever the range.
 * @param {(path:string)=>Promise<{status:number,body:any}>} read Gateway read as the viewer.
 * @param {{from:number,to:number}} span Window.
 * @returns {Promise<Map<string,number>>} Account → whole fen.
 */
export async function spentByAccount(read,{from,to}){
 const answer=await taken(read,'/api/muse/credit/summary?by=account&who=all&from='+from+'&to='+to);
 return new Map((answer.rows??[]).map(row=>[row.key,roundFen(row.fen)]));
}

/** Ledger charge kinds that are a paid generation; the rest is chat, speech and search. */
const GENERATION=new Set(['image','video','upscale','erase']);

/** Ledger charge kinds that cost money and are neither chat nor a paid generation. */
const OTHER_PAID=new Set(['asr','search']);

/** The ledger's chat kind. */
const CHAT=new Set(['chat']);

/** Micro-yuan in one fen. */
const MICROS_PER_FEN=10_000;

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
 * @returns {Promise<{byKind:Array<{key:string,calls:number,fen:number,held:number,estimated:number,unpriced:boolean}>,actual:number,held:number,quote:number,generation:number,chat:number,other:number,total:number}>}
 *  Settled money by kind and the four amounts; `actual` equals `total`.
 */
export async function spentQuery(read,{who,from,to}){
 const query=encodeURIComponent(who);
 const answer=await taken(read,'/api/muse/credit/summary?by=kind&who='+query+'&from='+from+'&to='+to);
 // `/summary` carries no price basis, so 未定价 on a kind's row reads as "calls recorded and no money moved either way".
 // The per-charge list states 未定价 where the basis is known.
 const byKind=(answer.rows??[]).map(row=>{
  const fen=roundFen(row.fen),held_fen=roundFen(row.held_fen);
  return {key:row.key,calls:row.calls,fen,held_fen,estimated:row.estimated,unpriced:row.calls>0&&fen+held_fen===0};
 });
 const held=byKind.reduce((sum,row)=>sum+row.held_fen,0),total=byKind.reduce((sum,row)=>sum+row.fen,0);
 const sumOf=keys=>byKind.filter(row=>keys.has(row.key)).reduce((sum,row)=>sum+row.fen,0);
 return {byKind,actual:total,held,quote:held,generation:sumOf(GENERATION),chat:sumOf(CHAT),other:sumOf(OTHER_PAID),total};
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
