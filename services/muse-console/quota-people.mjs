/** People and funding pools returned by the viewer's gateway ledger. Amounts are in fen. */
import {movesFor} from './credit-data.mjs';

const LOW_FEN=10_000;
const ID=/^[A-Za-z0-9_.:-]{1,96}$/;
const STATES=['overdrawn','unallocated','empty','low','ok'];
const ORDERS=['attention','balance','name'];
const UNASSIGNED=':none:';
const collator=new Intl.Collator('zh-CN');
const compare=(a,b)=>collator.compare(a.label,b.label)||collator.compare(a.username,b.username)||a.account.localeCompare(b.account);
const legacyId=(prefix,id)=>id?.startsWith(prefix+':')?id.slice(2):id??null;
const poolId=(prefix,id)=>id?prefix+':'+id:null;

/** @param {URLSearchParams} params Input query. @returns {URLSearchParams} Search, filters and sort suitable for return links. */
export function quotaQuery(params){
 const query=new URLSearchParams(),q=(params.get('q')??'').trim().slice(0,100);
 if(q)query.set('q',q);
 for(const key of ['dept','group']){const value=params.get(key)??'';if(ID.test(value))query.set(key,value);}
 const state=params.get('status');if(state==='attention'||STATES.includes(state))query.set('status',state);
 if(params.get('state')==='disabled')query.set('state','disabled');
 const sort=params.get('sort');if(ORDERS.includes(sort)&&sort!=='attention')query.set('sort',sort);
 return query;
}

/**
 * Read the roles, balances and identities for one quota page from the ledger. Older gateways may omit the covered people.
 * @param {{read:(path:string)=>Promise<{status:number,body:object}>,names:object}} options Viewer-bound gateway and directory names.
 * @returns {Promise<object>} People and their sources, money labels and current enforcement mode, or a read error.
 */
export async function quotaPeople({read,names}){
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
 const people=catalog?result.body.people:items.filter(item=>item.id.startsWith('p:')).map(item=>({id:item.id.slice(2),name:item.name,group:legacyId('g',item.group),dept:legacyId('d',item.dept)}));
 for(const {dept,dept_name} of people)if(dept&&dept_name)deptNames.set(dept,dept_name);
 const deptName=id=>deptNames.get(id)??id;
 const groupName=id=>`${names.nameOf(id)} 组`;
 const labelFor=id=>id==='company'?'公司资金池':id.startsWith('d:')?deptName(id.slice(2)):groupName(id.slice(2));
 const funds=id=>({id,label:labelFor(id),left:id==='company'?null:wallets.get(id)?.left_fen??0});
 const rows=people.map(({id:account,name,username,dept,group})=>{
  const id='p:'+account,member=directory.get(account),wallet=wallets.get(id);
  const row={id,kind:'person',account,dept:poolId('d',dept),group:poolId('g',group),deptId:dept??null,groupId:group??null,
   label:name||member?.name||names.nameOf(account),username:username||member?.username||account,
   department:dept?deptName(dept):'未归属部门',team:group?groupName(group):'未分组',
   wallet:wallet?{left:wallet.left_fen,spent:wallet.spent_fen,held:wallet.held_fen,received:wallet.received_fen,given:wallet.given_fen}:null};
  const left=row.wallet?.left??0;
  row.state=left<0?'overdrawn':!wallet?'unallocated':left===0?'empty':left<=LOW_FEN?'low':'ok';
  row.moves=movesFor(row,{admin,wallets:owned});
  if(catalog&&row.moves)row.source=funds(row.moves.give.from);
  return row;
 });
 const pools=(admin?['company']:[...owned]).map(funds);
 return {mode,rows,pools,catalog,all:admin};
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
