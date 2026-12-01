/**
 * Where each person sits, as 部门 → 组 → 人 (owner 11-29: the account page and usage read by department, then group,
 * then person).
 *
 * - 部门 is the first department of a person's first Feishu path below the departments everyone shares (the company
 *   root at least).
 * - 组 is the console's own group (a lead and their members, the task table's groups; `key` names it, `lead` is its lead
 *   or null while it has none). Someone in no group falls back to the deepest Feishu department below their 部门 (`key`
 *   null), else stays 未分组.
 * - A group belongs to the 部门 of the person it started from.
 * - 角色 is 主人, 管理员, 组长 or 组员.
 */
import {groupsOf} from './taskdata.mjs';

/** 角色 ids, in the order lists show them. */
export const ROLE_ORDER=['owner','admin','lead','member'];
/** Name of each 角色. */
export const ROLE_LABELS={owner:'主人',admin:'管理员',lead:'组长',member:'组员'};
/** What a missing department or group is shown as. */
export const NO_DEPARTMENT='未分部门',NO_GROUP='未分组';

/**
 * How many leading Feishu departments every path shares (the company root, and any department everyone is under). A
 * department everyone shares tells nobody apart, so 部门 starts below it; at least one node of the longest path stays.
 * @param {object[]} members Organization members.
 * @returns {number} Shared leading nodes.
 */
export function sharedDepth(members){
 // A path of the root alone names no department (access.mjs `homeDepartments`), so it does not hold the depth back.
 const paths=members.flatMap(member=>(member.departmentPaths??[]).filter(path=>path.length>1).slice(0,1));
 if(!paths.length)return 0;
 let depth=0;
 while(paths.every(path=>path.length>depth+1&&path[depth].id===paths[0][depth].id))depth++;
 return depth;
}

/**
 * Everyone's place, and the departments and groups in display order.
 * @param {object} ctx Request context (`names`, `leads`, `config.roles`, `state`, `me`).
 * @returns {{of:(id:string)=>{department:{id:string,name:string}|null,group:{id:string,name:string,lead:string|null,key:string|null}|null,role:string,jobTitle:string|null,manager:string|null},role:(id:string)=>string}} Lookups.
 */
export function placementOf(ctx){
 const members=ctx.names.members,byId=new Map(members.map(member=>[member.id,member])),depth=sharedDepth(members);
 const owner=ctx.config.roles.owner,admins=new Set(ctx.config.roles.admins??[]);
 const role=id=>id===owner?'owner':admins.has(id)?'admin':ctx.leads.has(id)?'lead':'member';
 const path=id=>(byId.get(id)?.departmentPaths?.find(item=>item.length)??[]).slice(depth);
 const place=groupsOf(ctx);
 const groupOfPerson=new Map(),soloOf=new Map();
 // The group a person leads first, then the first group a person is in. A group only its lead is in (组长 just given a
 // group of their own) does not take the lead out of where they are: they stay in their other group or Feishu
 // department, first in it as 组长, and are shown in their own group only when they belong nowhere else.
 const solo=group=>(place.members.get(group)?.size??0)<=1;
 for(const [group,head] of place.heads)if(head){if(solo(group))soloOf.set(head,group);else groupOfPerson.set(head,group);}
 for(const [group,set] of place.members)for(const id of set)if(!groupOfPerson.has(id)&&!(solo(group)&&place.heads.get(group)===id))groupOfPerson.set(id,group);
 const cache=new Map();
 const of=id=>{
  if(cache.has(id))return cache.get(id);
  // A group belongs to the 部门 of the person it started from, whoever leads it now.
  const own=path(id),lead=groupOfPerson.get(id)??(own.length>1?null:soloOf.get(id)??null);
  const leadPath=lead?path(lead):own;
  const top=(lead?leadPath:own)[0]??own[0]??null;
  const department=top?{id:top.id,name:top.name||NO_DEPARTMENT}:null;
  const sub=own.length>1?own.at(-1):null;
  const group=lead?{id:'lead:'+lead,name:place.groups.get(lead)??ctx.names.nameOf(lead)+'组',lead:place.heads.get(lead)??null,key:lead}:sub?{id:sub.id,name:sub.name,lead:null,key:null}:null;
  const member=byId.get(id);
  const value={department,group,role:role(id),jobTitle:member?.jobTitle||null,manager:member?.managerName||(member?.managerAccountId?ctx.names.nameOf(member.managerAccountId):null)};
  cache.set(id,value);
  return value;
 };
 return {of,role};
}

/**
 * Arrange items under 部门 → 组, each level summed by `add`. Departments and groups sort by name, the unplaced last.
 * @template T, S
 * @param {T[]} items Items, already in the order they should keep within a group.
 * @param {(item:T)=>string} accountOf The item's account.
 * @param {ReturnType<typeof placementOf>} placement From `placementOf`.
 * @param {{zero:()=>S,add:(sum:S,item:T)=>S}} totals Sum of a level.
 * @returns {{id:string|null,name:string,total:S,groups:{id:string|null,name:string,lead:string|null,total:S,items:T[]}[]}[]} Tree.
 */
export function tree(items,accountOf,placement,{zero,add}){
 const departments=new Map();
 for(const item of items){
  const at=placement.of(accountOf(item)),dKey=at.department?.id??null,gKey=at.group?.id??null;
  if(!departments.has(dKey))departments.set(dKey,{id:dKey,name:at.department?.name??NO_DEPARTMENT,total:zero(),groups:new Map()});
  const department=departments.get(dKey);
  if(!department.groups.has(gKey))department.groups.set(gKey,{id:gKey,name:at.group?.name??NO_GROUP,lead:at.group?.lead??null,total:zero(),items:[]});
  const group=department.groups.get(gKey);
  group.items.push(item);group.total=add(group.total,item);department.total=add(department.total,item);
 }
 const byName=(a,b)=>(a.id===null)-(b.id===null)||a.name.localeCompare(b.name,'zh-CN');
 return [...departments.values()].sort(byName).map(department=>({...department,groups:[...department.groups.values()].sort(byName)}));
}
