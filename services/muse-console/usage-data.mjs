/**
 * Data of the 用量 pages: money by service, model, Bot (机器人) and day from the gateway's money ledger
 * (`/api/muse/credit/*`, read with the viewer's own session; the gateway already limits every answer to their reach),
 * for the company, a department, a group or a person. The wallet figures (收到, 已花, 占着, 剩) come from `/wallets` as
 * the 额度 page reads them (credit-data.mjs). Amounts are fen; `held` is money kept back for calls still running.
 *
 * An amount is an estimate (估) while its charge is in state `estimated` (not yet checked against the supplier's bill, which
 * every charge is until reconciliation) or its basis is `ratio`, `estimate` or `quote` (the other bases are `hold`, `list`,
 * `configured`, `unpriced`, `released`, `unrecorded`). `/summary` groups settled and held amounts, pricing counts and
 * service units. The newest `CHARGE_CAP` personal charges supplement model and Bot units. Unpriced charges display 未定价.
 */
import {serviceName,SERVICES,UNITS,buildTree,deptNameOf,taken,ACCOUNT,walletId} from './credit-data.mjs';
import {spentQuery,spentByRow,whoFor} from './spent.mjs';
import {pageOf} from './html.mjs';

const DAY=86_400_000,PAGE=200,CHARGE_CAP=1000,DAY_READS=8;
const beijingDate=at=>new Date(at+28_800_000).toISOString().slice(0,10);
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
 const items=[];let before=to,key=null;
 for(;;){
  const limit=Math.min(PAGE,CHARGE_CAP-items.length);
  const query=new URLSearchParams({who:account,limit:String(limit),before:String(before),...key?{before_key:key}:{}});
  const answer=await taken(read,'/api/muse/credit/charges?'+query);
  const page=answer.items??[];
  for(const item of page)if(item.created_at>=from&&item.created_at<to)items.push(item);
  const older=page.length&&page.at(-1).created_at<from;
  if(answer.next==null||older||!page.length)return {items,partial:false};
  if(items.length>=CHARGE_CAP||answer.next===before&&(answer.next_key??null)===key)return {items,partial:true};
  before=answer.next;key=answer.next_key??null;
 }
}

/**
 * Each day's money and units by service. `/summary` groups by one thing at a time, so every day with calls is one read,
 * `DAY_READS` of them at once.
 * @param {(path:string)=>Promise<{rows?:object[]}|null>} read Ledger read; null when it could not be read.
 * @param {{who:string,from:number,to:number}} input Whose, and the range. @param {Array<{key:string,calls:number,fen:number}>} days Ledger days.
 * @returns {Promise<Array<{dayStart:number,kinds:Record<string,{fen:number,units:number}>}>>} Every day of the range; one without calls has no kinds.
 */
async function daysByKind(read,{who,from,to},days){
 const active=new Set(days.filter(row=>row.calls>0||row.fen).map(row=>row.key));
 const series=daySeries({from,to},days).map(item=>({dayStart:item.dayStart,kinds:{}}));
 const wanted=series.filter(item=>active.has(beijingDate(item.dayStart)));
 for(let at=0;at<wanted.length;at+=DAY_READS)await Promise.all(wanted.slice(at,at+DAY_READS).map(async item=>{
  const answer=await read('/api/muse/credit/summary?by=kind&who='+q(who)+'&from='+Math.max(from,item.dayStart)+'&to='+Math.min(to,item.dayStart+DAY));
  for(const row of answer?.rows??[])item.kinds[row.key]={fen:row.fen,units:row.units??0};
 }));
 return series;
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
/**
 * Ledger summary rows as the pages show them.
 * @param {object[]|undefined} rows Rows of `/summary`.
 * @param {Map<string,object>} [extra] What the charges themselves added up to, by the same key.
 * @param {{partial?:boolean}} [options] Whether `extra` covers only part of the window.
 * @returns {{key:string,calls:number,fen:number,held:number,estimated:boolean,unpriced:boolean,someUnpriced:boolean,units:{kind:string,value:number,partial:boolean}[]}[]} Figures.
 */
export const figures=(rows,extra,{partial=false}={})=>(rows??[]).map(row=>{
 const more=extra?.get(row.key),unpriced=row.unpriced??more?.unpriced??0,priced=row.priced??more?.priced??0;
 const units=Number.isFinite(row.units)&&UNITS[row.key]?[{kind:row.key,value:row.units,partial:false}]
  :more?[...more.units].map(([kind,value])=>({kind,value,partial})):[];
 return {key:row.key,calls:row.calls,fen:row.fen,held:row.held_fen,
  estimated:row.estimated>0||more?.estimated===true,unpriced:unpriced>0&&priced===0,someUnpriced:unpriced>0&&priced>0,units};
});
// Pool balances track allocations. Spending and holds belong to the visible people's wallets.
function usageRows(items,rows){
 const wallets=new Map(items.map(item=>[item.id,item])),totals=new Map();
 for(const person of rows.filter(row=>row.kind==='person')){
  const wallet=wallets.get(person.id);
  const spent=Number.isFinite(wallet.spent_micros)?wallet.spent_micros:wallet.spent_fen*10_000;
  const held=Number.isFinite(wallet.held_micros)?wallet.held_micros:wallet.held_fen*10_000;
  for(const id of ['company',person.dept,person.group].filter(Boolean)){
   const sum=totals.get(id)??{spent:0,held:0};
   sum.spent+=spent;sum.held+=held;totals.set(id,sum);
  }
 }
 return rows.map(row=>{
  const sum=totals.get(row.id);
  return sum?{...row,wallet:{...row.wallet,spent:sum.spent/10_000,held:sum.held/10_000}}:row;
 });
}
/**
 * Every service of the ledger gets a row (owner 12-04: 转高清 is a service of its own); one without charges in the window
 * is `idle`. A window with no charges at all keeps no rows, so the page says there is nothing.
 * @param {object[]} list `figures` of the services that have charges.
 * @returns {object[]} The same rows followed by an idle row for each service without any.
 */
export const allServices=list=>list.length?[...list,...SERVICES.filter(([id])=>!list.some(item=>item.key===id))
 .map(([id])=>({key:id,calls:0,fen:0,held:0,estimated:false,unpriced:false,someUnpriced:false,units:[],idle:true}))]:list;
/**
 * The order the pages list services in; a kind they do not know comes last, most money first.
 * @param {{key:string,fen:number}} a One service row.
 * @param {{key:string,fen:number}} b Another.
 * @returns {number} Sort order.
 */
export const byKindOrder=(a,b)=>{const at=kind=>{const i=SERVICES.findIndex(([id])=>id===kind);return i<0?99:i;};return at(a.key)-at(b.key)||b.fen-a.fen;};

/**
 * Everything one 用量 page shows.
 * @param {{read:(path:string)=>Promise<{status:number,body:any}>,params:URLSearchParams,names:{nameOf:(id:string)=>string,departmentOptions:Array<[string,string]>,members?:object[]},span:{from:number,to:number},
 *  chatTokens:(accounts:string[]|null)=>{total:number,models:Map<string,number>},focusAccount?:string|null}} input Gateway read, the query (`who` an account or `wallet` a department or group wallet id), the range and the chat token reader (the console's own request records).
 * @returns {Promise<object>} `{error, rows, focus, services, spent, models, bots, days, daily, tokens, partial, hasCompany, loose, page}`; `daily` is `daysByKind` for a person and null otherwise, `error` is a Chinese sentence when the ledger could not be read, `spent` is the window's settled money from `spent.mjs`, `loose` is `loose=1` in the query (list the people the tree puts under no department or group row) and `page` the page of people asked for (`page`, from 1).
 */
export async function usageLedger({read,params,names,span,chatTokens,focusAccount=null}){
 const deptName=deptNameOf(names);
 let wallets;
 try{wallets=await taken(read,'/api/muse/credit/wallets');}
 catch(error){if(error.reason||error.status===502)return {error:error.reason?error.message:'额度服务连不上，请稍后再试',rows:[],focus:null,services:[],models:[],bots:[],days:[],tokens:null};throw error;}
 const items=wallets.items??[];
 // A 停用 account stays out of the tree; the 已停用 filter lists exactly those people, as on 额度 and 账号.
 const retired=new Set((names.members??[]).filter(member=>member.disabled).map(member=>member.id));
 const showRetired=params.get('state')==='disabled';
 // For a viewer who sees the company, every 部门 and 组 the people's wallets name gets a row to open, wallet or not.
 const allRows=usageRows(items,buildTree(items,{deptName,nameOf:names.nameOf,retired,showRetired:true,unpooled:items.some(item=>item.id==='company')}));
 const rows=allRows.filter(row=>row.kind!=='person'||row.disabled===showRetired);
 const retiredCount=allRows.filter(row=>row.kind==='person'&&row.disabled).length;
 // A link straight to one person still opens even when the list hides 停用 accounts; the tree keeps hiding them.
 const asked=focusAccount&&ACCOUNT.test(focusAccount)?focusAccount:ACCOUNT.test(params.get('who')??'')?params.get('who'):null;
 const wallet=walletId(params.get('wallet'))?params.get('wallet'):null;
 const focus=(asked?allRows.find(row=>row.id==='p:'+asked):wallet?allRows.find(row=>row.id===wallet):null)??(asked||wallet?null:rows[0]??null);
 if(!focus)return {error:asked||wallet?'这里没有你能看的':null,rows,focus:null,services:[],models:[],bots:[],days:[],tokens:null,hasCompany:items.some(item=>item.id==='company'),retired:showRetired,retiredCount,page:pageOf(params)};
 const who=whoFor(focus),{from,to}=span;
 let failure=null;
 const quiet=async path=>{try{return await taken(read,path);}catch(error){failure??=error.reason?error.message:'额度服务连不上，请稍后再试';return null;}};
 // The settled money of this window through the same query the 额度 page uses, so the two pages print one figure.
 const unavailable=error=>{failure??=error.reason?error.message:'额度服务连不上，请稍后再试';return null;};
 const [spent,spendOfRow]=await Promise.all([
  spentQuery(read,{who,from,to}).catch(unavailable),spentByRow(read,span,allRows).catch(unavailable),
 ]);
 for(const row of rows)row.spentFen=spendOfRow?.get(row.id)??null;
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
 const accounts=focus.kind==='company'?null:person?[focus.account]:allRows.filter(row=>row.kind==='person'&&(focus.kind==='dept'?row.dept===focus.id:row.group===focus.id)).map(row=>row.account);
 const tokens=chatTokens(accounts);
 const daily=person?await daysByKind(quiet,{who,from,to},days?.rows??[]):null;
 return {error:failure,mode:wallets.mode??null,rows,focus:{...focus,who},hasCompany:items.some(item=>item.id==='company'),partial:!!charged?.partial,spent,retired:showRetired,retiredCount,loose:params.get('loose')==='1',page:pageOf(params),
  services:allServices(figures(spent?.byKind,use?maps.kind:null,{partial:charged?.partial})).sort(byKindOrder).map(item=>({...item,label:serviceName(item.key)})),
  models:figures(models?.rows,use?maps.model:null,{partial:charged?.partial}),bots:figures(bots?.rows,use?maps.bot:null,{partial:charged?.partial}),
  days:(days?.rows??[]).map(row=>({key:row.key,fen:row.fen,calls:row.calls})),daily,tokens};
}

/** The days of a range as Beijing dates with their money, empty days included (at most 62). @param {{from:number,to:number}} span Range. @param {Array<{key:string,fen:number}>} days Ledger days. @returns {Array<{dayStart:number,fen:number}>} Series. */
export function daySeries(span,days){
 const byKey=new Map(days.map(row=>[row.key,row.fen])),out=[];
 const first=Date.parse(new Date(span.from+28_800_000).toISOString().slice(0,10)+'T00:00:00+08:00');
 for(let at=first,n=0;at<span.to&&n<62;at+=DAY,n++)out.push({dayStart:at,fen:byKey.get(new Date(at+28_800_000).toISOString().slice(0,10))??0});
 return out;
}
