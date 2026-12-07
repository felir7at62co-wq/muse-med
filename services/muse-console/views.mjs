/** Ranges, filters and names shared by the console's pages and its JSON answers. */
import {dayStart} from './export.mjs';

/** Milliseconds in one day. */
export const DAY=86_400_000;
/** The time ranges every page with time offers, in one switch (filters.mjs); each page keeps its own default. */
export const RANGES=[{id:'today',label:'今天'},{id:'7d',label:'7 天'},{id:'30d',label:'30 天'},{id:'month',label:'本月'},{id:'last',label:'上月'}];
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

/**
 * Start and end of any range of `RANGES`: today, 7 or 30 whole days, this month or last month (Asia/Shanghai).
 * @param {string} id Range id; anything unknown means today.
 * @param {number} now Current time in epoch milliseconds.
 * @returns {{from:number,to:number}} Half-open range.
 */
export const spanOf=(id,now)=>id==='month'||id==='last'?spendRangeOf(id,now):rangeOf(id,now);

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
 * Validated generation-record filters of the page's own, from query parameters; invalid values are dropped. Range and
 * people are the shared filter's (filters.mjs).
 * @param {URLSearchParams} params Query parameters.
 * @returns {object} Kind (language, image or video), provider, model, status and keyset cursor.
 */
export function filtersOf(params){
 const before=/^(\d{1,15})\.(.{1,200})$/.exec(params.get('before')??'');
 return {kind:['image','video'].includes(params.get('kind'))?params.get('kind'):'language',
  provider:text(params.get('provider')),model:text(params.get('model')),status:['failed','completed','active','interrupted'].includes(params.get('status'))?params.get('status'):'',
  before:before?{startedAt:Number(before[1]),id:before[2]}:null};
}

/**
 * Names and departments of the gateway's organization view.
 * @param {object} organization Answer of the gateway's organization workbench.
 * @returns {object} Members, lookups by account and department, and `isDisabled` for the accounts the organization copy
 *  marks `disabled` (an account switched off in the gateway; its past work still shows, marked 已停用).
 */
export function directory(organization){
 const members=organization?.members??[];
 const names=new Map(members.map(member=>[member.id,member.name||member.username]));
 const departments=new Map(members.map(member=>[member.id,member.departmentPaths?.[0]?.map(node=>node.name).join(' / ')||'—']));
 const disabled=new Set(members.filter(member=>member.disabled===true).map(member=>member.id));
 return {members,nameOf:id=>names.get(id)??'账号 '+String(id).slice(0,8),departmentOf:id=>departments.get(id)??'—',isDisabled:id=>disabled.has(id),
  departmentOptions:(organization?.organization?.departments??[]).map(item=>[item.id,item.name]),
  membersOf:department=>members.filter(member=>(member.departmentPaths??[]).some(path=>path.some(node=>node.id===department))).map(member=>member.id)};
}
