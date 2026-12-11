/** The task table's groups, order and delivery labels. */
import {daysBetween,mondayOf,weekName,STAGES} from './tasks.mjs';

/** Task grouping choices in display order (the 分组 menu). */
export const TASK_GROUPINGS=Object.freeze({none:'不分组',stage:'按进度',week:'按开工周',group:'按组别',editor:'按编辑',sheet:'按原表'});

/** The table opens as one list. */
export const DEFAULT_TASK_GROUPING='none';

/** Orders of the rows (the 排序 menu): the newest row first unless chosen otherwise. */
export const TASK_SORTS=Object.freeze({new:'新加的在上',start:'按开工',due:'按交付',title:'按剧名'});

/**
 * The rows in a chosen order; rows without the date go last, then newest first.
 * @param {object[]} rows Visible task page rows.
 * @param {string} sort A `TASK_SORTS` key; anything else is 'new'.
 * @returns {object[]} A sorted copy.
 */
export function sortTaskRows(rows,sort){
 const newest=(a,b)=>b.task.id-a.task.id;
 const by=field=>(a,b)=>{const x=civilDate(a.task[field]),y=civilDate(b.task[field]);return (x===null)-(y===null)||(x&&y?x.localeCompare(y):0)||newest(a,b);};
 const order=sort==='start'||sort==='due'?by(sort):sort==='title'?(a,b)=>a.task.title.localeCompare(b.task.title,'zh-CN')||newest(a,b):newest;
 return [...rows].sort(order);
}

function civilDate(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
 const date=new Date(value+'T00:00:00Z');
 return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value?value:null;
}

/**
 * Group the already visible task rows without changing their order inside a group. 不分组 gives one section with no
 * label.
 * @param {object[]} rows Visible task page rows.
 * @param {string} grouping A `TASK_GROUPINGS` key; anything else is the default.
 * @param {object} [options] The source sheet tags, group names and account names from the task page.
 * @param {object} [options.tags] Task tags with the sheet set in display order.
 * @param {Map<string,string>} [options.groups] Production group names keyed by lead ID.
 * @param {(id:string)=>string} [options.nameOf] Account names, for 按编辑.
 * @returns {{key:string|number,label:string,rows:object[]}[]} Sections, with unassigned tasks last.
 */
export function groupTaskRows(rows,grouping,{tags,groups,nameOf=id=>id}={}){
 const mode=Object.hasOwn(TASK_GROUPINGS,grouping)?grouping:DEFAULT_TASK_GROUPING;
 if(mode==='none')return [{key:'',label:'',rows:[...rows]}];
 const sections=new Map();
 const sheets=new Map((tags?.sets?.sheet??[]).map(tag=>[tag.id,tag.name]));
 const unassigned={week:'未填开工时间',sheet:'未分表',group:'未分组',editor:'没有编辑'};
 for(const row of rows){
  const {task}=row;
  const start=mode==='week'?civilDate(task.start):null;
  const key=mode==='stage'?row.stage.i:(mode==='week'?start&&mondayOf(start):task[mode])??'';
  let section=sections.get(key);
  if(!section){
   const label=mode==='stage'?STAGES[key]:!key?unassigned[mode]:mode==='week'?weekName(key)
    :mode==='sheet'?sheets.get(key)??'未命名原表':mode==='editor'?nameOf(key):groups?.get(key)??'未命名制作组';
   section={key,label,rows:[]};
   sections.set(key,section);
  }
  section.rows.push(row);
 }
 const ranking=new Map([...(mode==='sheet'?sheets.keys():mode==='group'?groups?.keys()??[]:[])].map((key,index)=>[key,index]));
 return [...sections.values()].sort((a,b)=>{
  if(mode==='stage')return a.key-b.key;
  const last=Number(a.key==='')-Number(b.key==='');
  if(last)return last;
  if(mode==='week')return String(a.key).localeCompare(String(b.key));
  return (ranking.get(a.key)??ranking.size)-(ranking.get(b.key)??ranking.size)
   ||a.label.localeCompare(b.label,'zh-CN');
 });
}

/**
 * Describe the recorded delivery date and urgency relative to the Beijing civil day.
 * @param {object} row Visible task page row with its computed stage.
 * @param {string} today Beijing date in YYYY-MM-DD form.
 * @returns {{kind:'overdue'|'today'|'tomorrow'|'delivered'|'scheduled'|'none',date:string|null,daysLate:number}} Delivery state.
 */
export function taskDueState({task,stage},today){
 const date=civilDate(task.due);
 if(task.delivered||stage.i===4)return {kind:'delivered',date,daysLate:0};
 if(!date)return {kind:'none',date,daysLate:0};
 const scheduled={kind:'scheduled',date,daysLate:0};
 if(task.deletedAt!=null||!civilDate(today)||task.start&&(!civilDate(task.start)||task.start>date))return scheduled;
 const difference=daysBetween(date,today);
 if(difference>0)return {kind:'overdue',date,daysLate:difference};
 if(difference===0)return {kind:'today',date,daysLate:0};
 if(difference===-1)return {kind:'tomorrow',date,daysLate:0};
 return scheduled;
}
