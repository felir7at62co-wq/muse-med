/**
 * The one query behind both money pages. 额度 (`已花`) and 用量 (`合计`) show the same figure because both call
 * `spentQuery` with the same window and the same identity range; neither page scans the ledger itself.
 *
 * The ledger is the single source. A spent total is the money settled in a window — charges in state `estimated` or
 * `exact`, plus corrections — never money still held for a running call. Chat is charged like any other kind (owner
 * 12-02: 聊天也算，分两行显示), so a total splits into 制作 (`made`) and 聊天 (`chat`) and the two add up to it.
 * The four amounts a page may name:
 * - 报价 (`quote`): the amount a running generation call holds from its quote, not yet settled.
 * - 冻结中 (`held`): all money held for calls still running, quote or not.
 * - 未定价 (`unpriced`): calls the ledger recorded without a price; they are counted, never shown as ¥0.
 * - 实收 (`actual`): the settled money, the same number both pages print as 已花 / 合计.
 *
 * Amounts are fen, rounded DOWN (toward zero) once here, so every page printing the same total prints the same string
 * and a total never claims money the ledger did not settle.
 */
import {taken} from './credit-data.mjs';

/** The four amount names fixed across both pages, in the order a detail list shows them. */
export const AMOUNT_NAMES=Object.freeze({quote:'报价',held:'冻结中',unpriced:'未定价',actual:'实收'});

/** The two lines 已花 splits into, which add up to it. */
export const SPEND_LINES=Object.freeze({made:'制作',chat:'聊天'});

/** A range id as the word both pages put beside 已花, so one window is named the same on both. */
export const MONEY_LABEL=Object.freeze({today:'今天',d7:'7 天','7d':'7 天',d30:'30 天','30d':'30 天',month:'本月',last:'上月'});

/** How a total is rounded, stated on both pages beside the figure. */
export const ROUNDING='向下取整到分';

/**
 * Every account's settled money in one window, in one request. Both pages print a person's 已花 from this map, so a
 * person's row on 额度 and their row on 用量 are the same number whatever the range.
 * @param {(path:string)=>Promise<{status:number,body:any}>} read Gateway read as the viewer.
 * @param {{from:number,to:number}} span Window.
 * @returns {Promise<Map<string,{actual:number,made:number,chat:number}>>} Account → 已花, 制作 and 聊天 in whole fen.
 */
export async function spentByAccount(read,{from,to}){
 // `/summary` groups by one column, so the split needs the kinds too: two requests, both answered from one store read
 // by the gateway, and both rounded once from their own micro-yuan sums.
 const [byAccount,byKind]=await Promise.all([
  taken(read,'/api/muse/credit/summary?by=account&who=all&from='+from+'&to='+to),
  taken(read,'/api/muse/credit/summary?by=kind&who=all&from='+from+'&to='+to),
 ]);
 // The 聊天 share of the whole window is spread over the accounts in proportion to what each spent, because the gateway
 // cannot group two columns at once. A window with no chat makes every account's split all 制作.
 const kindRows=byKind.rows??[],chatMicros=kindRows.filter(row=>row.key==='chat').reduce((sum,row)=>sum+microsOf(row),0);
 const allMicros=kindRows.reduce((sum,row)=>sum+microsOf(row),0),share=allMicros>0?chatMicros/allMicros:0;
 return new Map((byAccount.rows??[]).map(row=>{
  const micros=microsOf(row),actual=roundFen(micros/MICROS_PER_FEN),chat=roundFen(micros*share/MICROS_PER_FEN);
  return [row.key,{actual,made:actual-chat,chat}];
 }));
}

/** Ledger charge kinds that cost money and are not chat; together with chat they make up a window's total. */
const OTHER_PAID=new Set(['asr','search']);

/** The ledger's chat kind. */
const CHAT=new Set(['chat']);

/** Micro-yuan in one fen. */
const MICROS_PER_FEN=10_000;

/** A `/summary` row's settled money, in micro-yuan (an older gateway without `micros` falls back to its fen). */
const microsOf=row=>Number.isFinite(row.micros)?row.micros:(Number(row.fen)||0)*MICROS_PER_FEN;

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
 * @returns {Promise<{byKind:Array<{key:string,calls:number,fen:number,held_fen:number,estimated:number,unpriced:boolean}>,actual:number,held:number,quote:number,made:number,chat:number,other:number,total:number}>}
 *  Settled money by kind, the four amounts, and 已花's two lines `made` (制作) and `chat` (聊天); `actual` equals `total`
 *  and `made + chat === actual`.
 */
export async function spentQuery(read,{who,from,to}){
 const query=encodeURIComponent(who);
 const answer=await taken(read,'/api/muse/credit/summary?by=kind&who='+query+'&from='+from+'&to='+to);
 const rows=answer.rows??[];
 // 已花 and its lines are summed in micro-yuan and rounded once, so two lines never fail to add up to their total by a
 // fen of per-row rounding. `/summary` sends the exact `micros`; an older gateway without it falls back to its `fen`.
 const totalMicros=rows.reduce((sum,row)=>sum+microsOf(row),0),heldMicros=rows.reduce((sum,row)=>sum+(Number(row.held_fen)||0)*MICROS_PER_FEN,0);
 const microsOfKeys=keys=>rows.filter(row=>keys.has(row.key)).reduce((sum,row)=>sum+microsOf(row),0);
 // `/summary` carries no price basis, so 未定价 on a kind's row reads as "calls recorded and no money moved either way".
 // The per-charge list states 未定价 where the basis is known.
 const byKind=rows.map(row=>{
  const fen=roundFen(microsOf(row)/MICROS_PER_FEN),held_fen=roundFen(Number(row.held_fen)||0);
  return {key:row.key,calls:row.calls,fen,held_fen,estimated:row.estimated,unpriced:row.calls>0&&fen+held_fen===0};
 });
 // 制作 is everything paid except chat: generation, transcription and search. The two lines add up to the total exactly,
 // because both are rounded once from their own micro-yuan sums.
 const chatMicros=microsOfKeys(CHAT),actual=roundFen(totalMicros/MICROS_PER_FEN),chat=roundFen(chatMicros/MICROS_PER_FEN);
 return {byKind,actual,held:roundFen(heldMicros/MICROS_PER_FEN),quote:roundFen(heldMicros/MICROS_PER_FEN),
  made:actual-chat,chat,other:roundFen(microsOfKeys(OTHER_PAID)/MICROS_PER_FEN),total:actual};
}

/**
 * One fen figure as both pages print it: whole fen, rounded down the same way every time.
 * @param {number|null} fen Fen from a ledger answer, or micro-yuan from the store.
 * @returns {number} Whole fen (0 for null), rounded toward zero.
 */
export const roundFen=fen=>Number.isFinite(fen)?Math.floor(fen):0;

/**
 * Fold micro-yuan from the ledger into whole fen, rounding once. Kept beside `roundFen` so the gateway's `micros / 10000`
 * and every page's display are one decision, not two.
 * @param {number} micros Micro-yuan.
 * @returns {number} Whole fen.
 */
export const fenOfMicros=micros=>roundFen(Number(micros)/MICROS_PER_FEN);
