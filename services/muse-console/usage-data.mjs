/**
 * Data of the 用量 pages: money by service, model, Bot (机器人) and day from the gateway's money ledger
 * (`/api/muse/credit/*`, read with the viewer's own session; the gateway already limits every answer to their reach),
 * for the company, a department, a group or a person. The wallet figures (收到, 已花, 占着, 剩) come from `/wallets` as
 * the 额度 page reads them (credit-data.mjs). Amounts are fen; `held` is money kept back for calls still running.
 *
 * An amount is an estimate (估) while its charge is in state `estimated` (not yet checked against the supplier's bill, which
 * every charge is until reconciliation) or its basis is `ratio`, `estimate` or `quote` (the other bases are `hold`, `list`,
 * `configured`, `unpriced`, `released`, `unrecorded`). `/summary` does not carry the basis, so a person's rows are read from their charges (the newest `CHARGE_CAP`
 * in the range) and a group's, department's or company's rows are marked when any of their charges is in state
 * `estimated`. A charge whose basis is `unpriced` is 未定价, never ¥0.
 */
import {serviceName,SERVICES,UNITS,buildTree,deptNameOf,taken,ACCOUNT,walletId} from './credit-data.mjs';
import {spentQuery,spentByAccount,whoFor} from './spent.mjs';

const DAY=86_400_000,PAGE=200,CHARGE_CAP=1000;
const q=encodeURIComponent;
const isEstimate=charge=>charge.state==='estimated'||['ratio','estimate','quote'].includes(charge.basis);

/**
 * Charges of one account inside a range, newest first, up to `CHARGE_CAP`.
 * @param {(path:string)=>Promise<{status:number,body:any}>} read Gateway read as the viewer.
 * @param {string} account Account.
 * @param {number} from Range start. @param {number} to Range end.
 * @returns {Promise<{items:object[],partial:boolean}>} Charges; `partial` when older ones in the range were not read.
 */
async function chargesIn(read,account,from,to){
 const items=[];let before=to;
 for(;;){
  const answer=await taken(read,'/api/muse/credit/charges?who='+q(account)+'&limit='+PAGE+'&before='+before);
  const page=answer.items??[];
  for(const item of page)if(item.created_at>=from&&item.created_at<to)items.push(item);
  const older=page.length&&page.at(-1).created_at<from;
  if(!answer.next||older||!page.length)return {items,partial:false};
  if(items.length>=CHARGE_CAP)return {items,partial:true};
  before=answer.next;
 }
}

/**
 * Add one charge's units and flags to the groups of a person's figures.
 * @param {Map<string,object>} map Groups by key. @param {string|null} key Group key. @param {object} charge Ledger charge.
 * @returns {void}
 */
function addCharge(map,key,charge){
 const entry=map.get(key)??{units:new Map(),estimated:false,unpriced:0,priced:0};
 const fields=UNITS[charge.kind]?.fields??[];
 const sum=fields.reduce((total,field)=>total+(Number(charge.units?.[field])||0),0);
 entry.units.set(charge.kind,(entry.units.get(charge.kind)??0)+sum);
 if(charge.basis==='unpriced')entry.unpriced++;else if(charge.fen!==null)entry.priced++;
 if(charge.fen!==null&&isEstimate(charge))entry.estimated=true;
 map.set(key,entry);
}

/** Summary rows as figures; `extra` carries what the charges say about the same key. */
const figures=(rows,extra,{partial=false}={})=>(rows??[]).map(row=>{
 const more=extra?.get(row.key);
 return {key:row.key,calls:row.calls,fen:row.fen,held:row.held_fen,
  estimated:more&&!partial?more.estimated:row.estimated>0,
  unpriced:more?more.unpriced>0&&more.priced===0:false,someUnpriced:more?more.unpriced>0&&more.priced>0:false,
  units:more?[...more.units].map(([kind,value])=>({kind,value,partial})):[]};
});
const byKindOrder=(a,b)=>{const at=kind=>{const i=SERVICES.findIndex(([id])=>id===kind);return i<0?99:i;};return at(a.key)-at(b.key)||b.fen-a.fen;};

/**
 * Everything one 用量 page shows.
 * @param {{read:(path:string)=>Promise<{status:number,body:any}>,params:URLSearchParams,names:{nameOf:(id:string)=>string,departmentOptions:Array<[string,string]>,members?:object[]},span:{from:number,to:number},
 *  chatTokens:(accounts:string[]|null)=>{total:number,models:Map<string,number>},focusAccount?:string|null}} input Gateway read, the query (`who` an account or `wallet` a department or group wallet id), the range and the chat token reader (the console's own request records).
 * @returns {Promise<object>} `{error, rows, focus, services, spent, models, bots, days, tokens, partial, hasCompany}`; `error` is a Chinese sentence when the ledger could not be read and `spent` is the window's settled money from `spent.mjs`.
 */
export async function usageLedger({read,params,names,span,chatTokens,focusAccount=null}){
 const deptName=deptNameOf(names);
 let wallets;
 try{wallets=await taken(read,'/api/muse/credit/wallets');}
 catch(error){if(error.reason||error.status===502)return {error:error.reason?error.message:'额度服务连不上，请稍后再试',rows:[],focus:null,services:[],models:[],bots:[],days:[],tokens:null};throw error;}
 const items=wallets.items??[];
 // A 停用 account stays out of the tree until the 已停用 filter asks for it, exactly as on 额度 and 账号.
 const retired=new Set((names.members??[]).filter(member=>member.disabled).map(member=>member.id));
 const showRetired=params.get('state')==='disabled';
 const rows=buildTree(items,{deptName,nameOf:names.nameOf,retired,showRetired});
 const asked=focusAccount&&ACCOUNT.test(focusAccount)?focusAccount:ACCOUNT.test(params.get('who')??'')?params.get('who'):null;
 const wallet=walletId(params.get('wallet'))?params.get('wallet'):null;
 const focus=(asked?rows.find(row=>row.id==='p:'+asked):wallet?rows.find(row=>row.id===wallet):null)??(asked||wallet?null:rows[0]??null);
 if(!focus)return {error:asked||wallet?'这里没有你能看的':null,rows,focus:null,services:[],models:[],bots:[],days:[],tokens:null,hasCompany:items.some(item=>item.id==='company')};
 const who=whoFor(focus),{from,to}=span;
 let failure=null;
 const quiet=async path=>{try{return await taken(read,path);}catch(error){failure??=error.reason?error.message:'额度服务连不上，请稍后再试';return null;}};
 // The settled money of this window through the same query the 额度 page uses, so the two pages print one figure.
 const spent=await spentQuery(read,{who,from,to}).catch(error=>{failure??=error.reason?error.message:'额度服务连不上，请稍后再试';return null;});
 // Every tree row's 已花 is the same window's settled money the 额度 page prints, not the wallet's lifetime spent.
 const pools=rows.filter(item=>item.kind!=='person');
 const [byAccount,...pooled]=await Promise.all([spentByAccount(read,span).catch(()=>null),
  ...pools.map(item=>spentQuery(read,{who:whoFor(item),from,to}).catch(()=>null))]);
 const poolSpent=new Map(pools.map((item,at)=>[item.id,pooled[at]?.actual??null]));
 for(const item of rows)item.spentFen=item.kind==='person'?byAccount?.get(item.account)?.actual??null:poolSpent.get(item.id)??null;
 const summary=by=>quiet('/api/muse/credit/summary?by='+by+'&who='+q(who)+'&from='+from+'&to='+to);
 const person=focus.kind==='person';
 const [models,bots,days,charged]=await Promise.all([summary('model'),summary('bot'),summary('day'),
  person?chargesIn(read,focus.account,from,to).catch(error=>{failure??=error.reason?error.message:'额度服务连不上，请稍后再试';return null;}):null]);
 const maps={kind:new Map(),model:new Map(),bot:new Map(),day:new Map()};
 for(const charge of charged?.items??[]){
  addCharge(maps.kind,charge.kind,charge);addCharge(maps.model,charge.model??null,charge);addCharge(maps.bot,charge.bot??null,charge);
  addCharge(maps.day,new Date(charge.created_at+28_800_000).toISOString().slice(0,10),charge);
 }
 const use=person&&charged;
 const accounts=focus.kind==='company'?null:person?[focus.account]:rows.filter(row=>row.kind==='person'&&(focus.kind==='dept'?row.dept===focus.id:row.group===focus.id)).map(row=>row.account);
 const tokens=chatTokens(accounts);
 return {error:failure,mode:wallets.mode??null,rows,focus:{...focus,who},hasCompany:items.some(item=>item.id==='company'),partial:!!charged?.partial,spent,retired:showRetired,retiredCount:retired.size,
  services:figures(spent?.byKind,use?maps.kind:null,{partial:charged?.partial}).sort(byKindOrder).map(item=>({...item,label:serviceName(item.key)})),
  models:figures(models?.rows,use?maps.model:null,{partial:charged?.partial}),bots:figures(bots?.rows,use?maps.bot:null,{partial:charged?.partial}),
  days:(days?.rows??[]).map(row=>({key:row.key,fen:row.fen,calls:row.calls})),tokens};
}

/** The days of a range as Beijing dates with their money, empty days included (at most 62). @param {{from:number,to:number}} span Range. @param {Array<{key:string,fen:number}>} days Ledger days. @returns {Array<{dayStart:number,fen:number}>} Series. */
export function daySeries(span,days){
 const byKey=new Map(days.map(row=>[row.key,row.fen])),out=[];
 const first=Date.parse(new Date(span.from+28_800_000).toISOString().slice(0,10)+'T00:00:00+08:00');
 for(let at=first,n=0;at<span.to&&n<62;at+=DAY,n++)out.push({dayStart:at,fen:byKey.get(new Date(at+28_800_000).toISOString().slice(0,10))??0});
 return out;
}
