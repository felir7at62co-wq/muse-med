/** People and funding pools returned by the viewer's gateway ledger. Amounts are in fen. */
import {movesFor,taken} from './credit-data.mjs';
import {spentByAccount} from './spent.mjs';
import {SPEND_RANGES,spanOf} from './views.mjs';

const LOW_FEN=10_000;
const ID=/^[A-Za-z0-9_.:-]{1,96}$/;
// One 额度 (owner 12-04 「我们发的金额就是他们的额度啊」「钱用完要停的」): the money a person's wallet received. The gateway's
// ledger refuses paid calls once nothing is left while its mode is `enforce`; the console keeps no stop list of its own.
const STATES=['overdrawn','unallocated','empty','low','ok'];
const WORDS={overdrawn:['bad','已透支'],unallocated:['off','没收到钱'],empty:['bad','已用尽'],low:['warn','余额偏低'],ok:['ok','充足']};
/** Wallet states, most urgent first. */
export const WALLET_STATES=STATES;
const ORDERS=['attention','balance','name'];
const UNASSIGNED=':none:';
const collator=new Intl.Collator('zh-CN');
const compare=(a,b)=>collator.compare(a.label,b.label)||collator.compare(a.username,b.username)||a.account.localeCompare(b.account);
const legacyId=(prefix,id)=>id?.startsWith(prefix+':')?id.slice(2):id??null;
const poolId=(prefix,id)=>id?prefix+':'+id:null;
const walletPerson=item=>({id:item.id.slice(2),name:item.name,group:legacyId('g',item.group),dept:legacyId('d',item.dept)});

/**
 * One person's 额度 state from their wallet. 没收到钱 (`unallocated`) is the gateway's own rule: the wallet never received money.
 * @param {{left:number|null,received:number|null}|null} wallet Wallet figures in fen; null when the person has no wallet.
 * @returns {string} One of `WALLET_STATES`.
 */
export function walletState(wallet){
 const left=wallet?.left??0;
 return left<0?'overdrawn':!wallet?.received?'unallocated':left===0?'empty':left<=LOW_FEN?'low':'ok';
}

/**
 * The words 用户管理, 额度管理 and 任务表 print for a wallet state.
 * @param {string} state From `walletState`.
 * @param {string|null} [mode] Ledger mode; under `enforce` the spent-out states add 「，已停」, because the gateway refuses their paid calls.
 * @returns {[string,string]} Pill tone and label.
 */
export function walletWords(state,mode=null){
 const [tone,label]=WORDS[state];
 return [tone,mode==='enforce'&&(state==='empty'||state==='overdrawn')?label+'，已停':label];
}

/** @param {URLSearchParams} params Page query. @returns {string} Selected spend range, defaulting to this month. */
export function quotaRange(params){
 const wanted=params.get('range');
 return SPEND_RANGES.some(item=>item.id===wanted)?wanted:'month';
}

/** @param {URLSearchParams} params Input query. @returns {URLSearchParams} Filters and view suitable for return links. */
export function quotaQuery(params){
 const query=new URLSearchParams(),q=(params.get('q')??'').trim().slice(0,100);
 if(q)query.set('q',q);
 for(const key of ['dept','group']){const value=params.get(key)??'';if(ID.test(value))query.set(key,value);}
 const state=params.get('status');if(state==='attention'||STATES.includes(state))query.set('status',state);
 if(params.get('state')==='disabled')query.set('state','disabled');
 const sort=params.get('sort');if(ORDERS.includes(sort)&&sort!=='attention')query.set('sort',sort);
 const view=params.get('view');if(view==='people'||view==='pools')query.set('view',view);
 if(params.has('range'))query.set('range',quotaRange(params));
 return query;
}

/**
 * Read the roles, balances and identities for one quota page from the ledger. Older gateways may omit the covered people.
 * @param {{read:(path:string)=>Promise<{status:number,body:object}>,names:object,recovery?:boolean}} options Viewer-bound gateway, directory names, and whether to include other authorized wallets with recoverable balances.
 * @returns {Promise<object>} People and their sources, money labels and current enforcement mode, or a read error.
 */
export async function quotaPeople({read,names,recovery=false}){
 let result;
 try{
  result=await read('/api/muse/credit/recipients');
  if(result.status===404)result=await read('/api/muse/credit/wallets');
 }
 catch(error){if(error?.status===502)return {error:'额度服务连不上，请稍后再试'};throw error;}
 if(result.status!==200)return {error:result.body?.reason??'额度服务没有回答，请稍后再试'};
 const {mode,items=[],sources}=result.body,catalog=Array.isArray(result.body.people)&&Array.isArray(sources);
 const wallets=new Map(items.map(wallet=>[wallet.id,wallet]));
 const admin=catalog?sources.includes('company'):wallets.has('company');
 const owned=new Set((catalog?sources:[...wallets.keys()]).filter(id=>/^[dg]:/.test(id)));
 const directory=new Map((names.members??[]).map(person=>[person.id,person]));
 const deptNames=new Map((names.members??[]).flatMap(person=>(person.departmentPaths??[]).flat().map(node=>[node.id,node.name])));
 for(const [id,label] of names.departmentOptions??[])deptNames.set(id,String(label).split(' / ').at(-1));
 const people=catalog?[...result.body.people]:items.filter(item=>item.id.startsWith('p:')).map(walletPerson);
 let recoveryError=null;
 if(recovery&&catalog){
  try{
   const {items:visible=[]}=await taken(read,'/api/muse/credit/wallets');
   const active=new Set(people.map(person=>person.id));
   for(const item of visible){
    if(!item.id.startsWith('p:')||item.left_fen<=0||!Number.isFinite(item.left_fen)||active.has(item.id.slice(2)))continue;
    wallets.set(item.id,item);
    people.push({...walletPerson(item),reclaimOnly:true});
   }
  }catch(error){if(!error?.reason&&error?.status!==502)throw error;recoveryError='暂时无法读取仅可收回的人员钱包';}
 }
 for(const {dept,dept_name} of people)if(dept&&dept_name)deptNames.set(dept,dept_name);
 const deptName=id=>deptNames.get(id)??id;
 const groupName=id=>`${names.nameOf(id)} 组`;
 const labelFor=id=>id==='company'?'公司资金池':id.startsWith('d:')?deptName(id.slice(2)):groupName(id.slice(2));
 const funds=id=>({id,label:labelFor(id),left:id==='company'?null:wallets.get(id)?.left_fen??0});
 const rows=people.map(({id:account,name,username,dept,group,reclaimOnly=false})=>{
  const id='p:'+account,member=directory.get(account),wallet=wallets.get(id);
  const row={id,kind:'person',account,dept:poolId('d',dept),group:poolId('g',group),deptId:dept??null,groupId:group??null,
   label:name||member?.name||names.nameOf(account),username:username||member?.username||account,
   department:dept?deptName(dept):'未归属部门',team:group?groupName(group):'未分组',
   reclaimOnly,wallet:wallet?{left:wallet.left_fen,held:wallet.held_fen,received:wallet.received_fen,given:wallet.given_fen}:null};
  row.state=walletState(row.wallet);
  row.moves=movesFor(row,{admin,wallets:owned});
  if(catalog&&row.moves&&!reclaimOnly)row.source=funds(row.moves.give.from);
  return row;
 }).filter(row=>!row.reclaimOnly||row.moves);
 const pools=(admin?['company']:[...owned]).map(funds);
 return {mode,rows,pools,catalog,all:admin,recoveryError};
}

/**
 * Read settled spending for the same range used on the usage page.
 * @param {{read:(path:string)=>Promise<object>,range:string,now:number}} options Viewer-bound ledger reader and selected range.
 * @returns {Promise<{spent:Map<string,number>|null,spendError?:string}>} Visible accounts' spending or a read failure.
 */
export async function quotaSpend({read,range,now}){
 try{return {spent:await spentByAccount(read,spanOf(range,now))};}
 catch(error){
  if(!error?.reason&&error?.status!==502)throw error;
  return {spent:null,spendError:'已花暂时查不到，请稍后再试'};
 }
}

/**
 * Derive people, filter options and totals from a single authorized list.
 * @param {object[]} people Rows from `quotaPeople`.
 * @param {URLSearchParams} query Normalized filters from `quotaQuery`.
 * @returns {object} Visible rows, counts and options.
 */
export function filterQuotaPeople(people,query){
 const dept=query.get('dept'),group=query.get('group'),status=query.get('status'),sort=query.get('sort');
 const q=(query.get('q')??'').normalize('NFKC').toLocaleLowerCase('zh-CN');
 const inDept=people.filter(row=>!dept||(row.deptId??UNASSIGNED)===dept);
 const rows=inDept.filter(row=>(!group||(row.groupId??UNASSIGNED)===group)&&
  (!status||(status==='attention'?row.state!=='ok':row.state===status))&&
  (!q||[row.label,row.username,row.account].some(value=>value.normalize('NFKC').toLocaleLowerCase('zh-CN').includes(q))));
 const balance=(a,b)=>(a.wallet?.left??0)-(b.wallet?.left??0)||compare(a,b);
 rows.sort(sort==='name'?compare:sort==='balance'?balance:(a,b)=>STATES.indexOf(a.state)-STATES.indexOf(b.state)||balance(a,b));
 const choices=(list,id,name)=>[...new Map(list.map(row=>[row[id]??UNASSIGNED,row[name]])).entries()].sort((a,b)=>collator.compare(a[1],b[1]));
 return {rows,total:people.length,attention:people.filter(row=>row.state!=='ok').length,unallocated:people.filter(row=>row.state==='unallocated').length,
  departments:choices(people,'deptId','department'),groups:choices(inDept,'groupId','team')};
}
