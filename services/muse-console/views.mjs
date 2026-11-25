/** Ranges, filters, names and rankings shared by the console's pages and its JSON answers. */
import {byAccount,byModel} from './records.mjs';
import {dayStart} from './export.mjs';

/** Milliseconds in one day. */
export const DAY=86_400_000;
/** Ranges of the generation records. */
export const RANGES=[{id:'today',label:'今天'},{id:'7d',label:'7 天'},{id:'30d',label:'30 天'}];
/** Ranges of the spend totals. */
export const SPEND_RANGES=[{id:'month',label:'本月'},{id:'last',label:'上月'},{id:'7d',label:'7 天'},{id:'30d',label:'30 天'}];

/**
 * Start and end of a generation-record range in whole Asia/Shanghai days.
 * @param {string} id Range id; anything unknown means today.
 * @param {number} now Current time in epoch milliseconds.
 * @returns {{from:number,to:number}} Half-open range.
 */
export function rangeOf(id,now){
 const today=dayStart(now);
 return {from:id==='7d'?today-6*DAY:id==='30d'?today-29*DAY:today,to:now+1};
}

function monthStart(ms,offset=0){
 const local=new Date(ms+8*3_600_000);
 return Date.UTC(local.getUTCFullYear(),local.getUTCMonth()+offset,1)-8*3_600_000;
}

/**
 * Start and end of a spend range; anything unknown means this month.
 * @param {string} id Range id.
 * @param {number} now Current time in epoch milliseconds.
 * @returns {{from:number,to:number}} Half-open range.
 */
export function spendRangeOf(id,now){
 if(id==='last')return {from:monthStart(now,-1),to:monthStart(now)};
 if(id==='7d'||id==='30d')return rangeOf(id,now);
 return {from:monthStart(now),to:now+1};
}

const text=(value,max=200)=>typeof value==='string'&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value)?value:'';

/**
 * Validated generation-record filters from query parameters; invalid values are dropped.
 * @param {URLSearchParams} params Query parameters.
 * @returns {object} Range, department, account, provider, model, status and keyset cursor.
 */
export function filtersOf(params){
 const before=/^(\d{1,15})\.(.{1,200})$/.exec(params.get('before')??'');
 return {range:RANGES.some(item=>item.id===params.get('range'))?params.get('range'):'today',department:text(params.get('department')),account:text(params.get('account')),
  provider:text(params.get('provider')),model:text(params.get('model')),status:['failed','completed','active','interrupted'].includes(params.get('status'))?params.get('status'):'',
  before:before?{startedAt:Number(before[1]),id:before[2]}:null};
}

/**
 * Names and departments of the gateway's organization view.
 * @param {object} organization Answer of the gateway's organization workbench.
 * @returns {object} Members and lookups by account and department.
 */
export function directory(organization){
 const members=organization?.members??[];
 const names=new Map(members.map(member=>[member.id,member.name||member.username]));
 const departments=new Map(members.map(member=>[member.id,member.departmentPaths?.[0]?.map(node=>node.name).join(' / ')||'—']));
 return {members,nameOf:id=>names.get(id)??'账号 '+String(id).slice(0,8),departmentOf:id=>departments.get(id)??'—',
  departmentOptions:(organization?.organization?.departments??[]).map(item=>[item.id,item.name]),
  membersOf:department=>members.filter(member=>(member.departmentPaths??[]).some(path=>path.some(node=>node.id===department))).map(member=>member.id)};
}

/**
 * Spend ranked by department, person or model, largest first.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {object} prices Price lookup.
 * @param {{from:number,to:number}} range Range widened to the start of `from`'s day.
 * @param {'department'|'person'|'model'} group Ranked dimension.
 * @param {ReturnType<typeof directory>} org Names and departments.
 * @returns {Array<{key:string,label:string,sub:string,requests:number,yuan:number}>} Ranked rows.
 */
export function ranking(db,prices,range,group,org){
 let rows;
 if(group==='model')rows=byModel(db,prices,range).map(item=>({key:item.provider+'/'+item.model,label:item.model,sub:item.provider+(item.unpricedRequests?' · 未定价':''),requests:item.requests,yuan:item.yuan}));
 else{
  const perAccount=byAccount(db,prices,range);
  if(group==='person')rows=[...perAccount].map(([key,item])=>({key,label:org.nameOf(key),sub:org.departmentOf(key),requests:item.requests,yuan:item.yuan}));
  else{
   const grouped=new Map();
   for(const [key,item] of perAccount){const label=org.departmentOf(key),entry=grouped.get(label)??{key:label,label,people:0,requests:0,yuan:0};entry.people++;entry.requests+=item.requests;entry.yuan+=item.yuan;grouped.set(label,entry);}
   rows=[...grouped.values()].map(item=>({...item,sub:item.people+' 人'}));
  }
 }
 return rows.sort((a,b)=>b.yuan-a.yuan||b.requests-a.requests);
}
