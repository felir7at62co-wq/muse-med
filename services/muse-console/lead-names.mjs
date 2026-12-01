/**
 * Group leads read from Feishu department names (owner 12-01 23:25: 「那个组长你看部门的名字都是按照组长的名字去命名组长的」,
 * so 「曾佳好组」 is led by 曾佳好). For each department named 「<姓名>组」, the lead is the one enabled member inside that
 * department, or else directly in its parent department, whose display name is that 姓名. A department named with a given
 * name only (「文强组」) is led by the one such member whose display name ends with it (owner 12-01 23:35: 「认」); a full-name
 * match always comes first. No such person, or more than one, leaves the department without a derived lead and lists it.
 * A department the quota page assigned to a lead explicitly is never derived: explicit settings win, and the 账号 page's
 * overrides apply on top of everything (people.mjs).
 */

const LEAD_DEPARTMENT=/^(\S.{0,19}?)组$/u;
const clean=value=>String(value??'').normalize('NFKC').replace(/\s+/g,' ').trim();

/**
 * Derive leads from department names.
 * @param {{members?:Array<{id:string,name?:string,disabled?:boolean,departmentPaths?:Array<Array<{id:string,name?:string}>>|null}>}|null} org Organization copy.
 * @param {{explicit?:Iterable<string>}} [options] Departments already assigned on the quota page.
 * @returns {{assignments:Array<{lead:string,department:string}>,matched:Array<{department:string,name:string,lead:string,leadName:string,where:'department'|'parent',by:'name'|'given'}>,unmatched:Array<{department:string,name:string}>,ambiguous:Array<{department:string,name:string,candidates:Array<{id:string,name:string}>}>,explicit:Array<{department:string,name:string}>}} The assignments to use and the full account of every 「…组」 department.
 */
export function deriveNamedLeads(org,{explicit=[]}={}){
 const members=(org?.members??[]).filter(member=>!member.disabled&&member.id);
 const assignedBefore=new Set(explicit);
 const departments=new Map();
 for(const member of members)for(const path of member.departmentPaths??[])path.forEach((node,at)=>{
  if(node?.id&&node.id!=='0'&&!departments.has(node.id))departments.set(node.id,{name:clean(node.name),parent:at>0?path[at-1]?.id??null:null});
 });
 // A display name may join several Feishu names with ' / '.
 const names=member=>new Set([clean(member.name),...clean(member.name).split(' / ').map(clean)].filter(Boolean));
 const inside=(member,id)=>(member.departmentPaths??[]).some(path=>path.some(node=>node?.id===id));
 const directlyIn=(member,id)=>(member.departmentPaths??[]).some(path=>path.at(-1)?.id===id);
 const result={assignments:[],matched:[],unmatched:[],ambiguous:[],explicit:[]};
 for(const [id,{name,parent}] of [...departments].sort(([,a],[,b])=>a.name<b.name?-1:a.name>b.name?1:0)){
  const want=LEAD_DEPARTMENT.exec(name)?.[1];
  if(!want)continue;
  if(assignedBefore.has(id)){result.explicit.push({department:id,name});continue;}
  // Full names first, inside the department and then directly in its parent; only then given names (a display name ending with it).
  const full=member=>names(member).has(want),given=member=>[...names(member)].some(text=>text.length>want.length&&text.endsWith(want));
  let where='department',by='name',found=members.filter(member=>inside(member,id)&&full(member));
  if(!found.length&&parent&&parent!=='0'){where='parent';found=members.filter(member=>directlyIn(member,parent)&&full(member));}
  if(!found.length){by='given';where='department';found=members.filter(member=>inside(member,id)&&given(member));}
  if(!found.length&&parent&&parent!=='0'){where='parent';found=members.filter(member=>directlyIn(member,parent)&&given(member));}
  if(found.length===1){
   result.assignments.push({lead:found[0].id,department:id});
   result.matched.push({department:id,name,lead:found[0].id,leadName:clean(found[0].name),where,by});
  }else if(!found.length)result.unmatched.push({department:id,name});
  else result.ambiguous.push({department:id,name,candidates:found.map(member=>({id:member.id,name:clean(member.name)}))});
 }
 return result;
}
