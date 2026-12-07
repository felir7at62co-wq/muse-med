/** Shared task group headings and delivery labels for the console views. */
import {daysBetween,mondayOf,weekName} from './tasks.mjs';

/** Task grouping choices in display order. */
export const TASK_GROUPINGS=Object.freeze({week:'按开工周',sheet:'按原表',group:'按制作组'});

/** Tasks open grouped by their recorded start week. */
export const DEFAULT_TASK_GROUPING='week';

function civilDate(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
 const date=new Date(value+'T00:00:00Z');
 return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value?value:null;
}

/**
 * Group the already visible task rows without changing their order inside a group.
 * @param {object[]} rows Visible task page rows.
 * @param {string} grouping Start week, source sheet or production group.
 * @param {object} [options] The source sheet tags and group names from the task page.
 * @param {object} [options.tags] Task tags with the sheet set in display order.
 * @param {Map<string,string>} [options.groups] Production group names keyed by lead ID.
 * @returns {{key:string|number,label:string,rows:object[]}[]} Sections, with unassigned tasks last.
 */
export function groupTaskRows(rows,grouping,{tags,groups}={}){
 const sections=new Map();
 const sheets=new Map((tags?.sets?.sheet??[]).map(tag=>[tag.id,tag.name]));
 const unassigned={week:'未填开工时间',sheet:'未分表',group:'未分组'};
 const mode=Object.hasOwn(TASK_GROUPINGS,grouping)?grouping:DEFAULT_TASK_GROUPING;
 for(const row of rows){
  const {task}=row;
  const start=mode==='week'?civilDate(task.start):null;
  const key=(mode==='week'?start&&mondayOf(start):task[mode])??'';
  let section=sections.get(key);
  if(!section){
   const label=!key?unassigned[mode]:mode==='week'?weekName(key)
    :mode==='sheet'?sheets.get(key)??'未命名原表':groups?.get(key)??'未命名制作组';
   section={key,label,rows:[]};
   sections.set(key,section);
  }
  section.rows.push(row);
 }
 const ranking=new Map([...(mode==='sheet'?sheets.keys():groups?.keys()??[])].map((key,index)=>[key,index]));
 return [...sections.values()].sort((a,b)=>{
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
