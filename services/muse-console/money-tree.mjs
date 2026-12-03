/**
 * The money-tree file the gateway's money ledger reads (`parseMoneyTree` in services/muse-accounts/credit.mjs): who leads
 * which group and who heads which first-level Feishu department, so the gateway knows who may move whose money.
 *
 * A department's heads are the leads of the groups that sit in it (owner 12-01: 「新来的人由他那个部门的组长加，部门没钱了才是
 * 管理员」). A group sits in the first-level department (the first entry of a department path, under the Feishu root) that holds
 * a department assigned to the group on the quota page; its 部门 follows the gateway's rule (nearest 「…部」 below the city, else
 * the first level below the city); the group's current lead is the head, whoever it started from.
 */
import {leadAssignments} from './access.mjs';

const ACCOUNT=/^[A-Za-z0-9_-]{1,64}$/,DEPARTMENT=/^[A-Za-z0-9_.:-]{1,96}$/;
const name=value=>typeof value==='string'?Array.from(value.replace(/[\x00-\x1f\x7f‪-‮⁦-⁩‎‏]/g,'')).slice(0,40).join(''):'';

/**
 * The money-tree document.
 * @param {{people:{groups:Map<string,{head:string|null,people:Map<string,string>}>},assignments:Array<{lead:string,department:string}>,org:{members?:object[]}|null,owner:string,now:number}} input Effective groups (`currentPeople`), the departments assigned to leads, the organization copy, the owner (who leads no group here) and the time.
 * @returns {{version:1,generated_at:number,groups:Record<string,string[]>,departments:Record<string,{heads:string[]}>,names:Record<string,string>}} Document; accounts the gateway would refuse are left out.
 */
export function moneyTreeDocument({people,assignments,org,owner,now}){
 const members=org?.members??[],byId=new Map(members.map(member=>[member.id,member]));
 // The 部门 a department sits in (owner 12-02 10:37): the nearest department at or above it whose name ends in 「部」, below
 // the city (the first level under the Feishu root); else the first level below the city. Same rule as the gateway ledger.
 const departmentOf=department=>{
  for(const member of members)for(const full of member.departmentPaths??[]){
   const path=full[0]?.id==='0'?full.slice(1):full,at=path.findIndex(node=>node.id===department);
   if(at<0)continue;
   for(let step=at;step>=1;step--)if(String(path[step]?.name??'').endsWith('部'))return path[step].id;
   return (path[1]??path[0])?.id??null;
  }
  return null;
 };
 const assigned=new Map();
 for(const {lead,department} of assignments)assigned.set(lead,[...assigned.get(lead)??[],department]);
 const groups={},heads=new Map(),seen=new Set();
 for(const [founder,group] of people.groups){
  const head=group.head;
  if(founder===owner||!head||head===owner||!ACCOUNT.test(head))continue;
  const list=[...group.people.keys()].filter(id=>id!==head&&id!==owner&&ACCOUNT.test(id));
  groups[head]=[...new Set([...groups[head]??[],...list])].sort();
  seen.add(head);for(const id of list)seen.add(id);
  for(const department of assigned.get(founder)??[]){
   const top=departmentOf(department);
   if(top&&DEPARTMENT.test(top))heads.set(top,new Set([...heads.get(top)??[],head]));
  }
 }
 const departments={};
 for(const [id,set] of [...heads].sort(([a],[b])=>a<b?-1:1))departments[id]={heads:[...set].sort()};
 const names={};
 for(const id of [...seen].sort()){const text=name(byId.get(id)?.name||byId.get(id)?.username);if(text)names[id]=text;}
 return {version:1,generated_at:now,groups,departments,names};
}

/**
 * Read the stored assignments for the document.
 * @param {import('node:sqlite').DatabaseSync} state State database.
 * @returns {Array<{lead:string,department:string}>} Assignments.
 */
export const assignmentsOf=state=>leadAssignments(state).map(({lead,department})=>({lead,department}));
