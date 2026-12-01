/**
 * The one filter of the console's people pages (owner 11-29: 账号, 用量, 额度, 任务表 and 生成记录 filter the same way):
 * 部门 → 组 → 人 by `placement.mjs`, plus a time range where the page has one.
 *
 * - Query parameters: `dept`, `group`, `person` and `range`. Older links still work: `department` (a Feishu department
 *   id, any depth) and `account` from 生成记录, and a task table `group` naming a lead's account.
 * - The choices are only the departments, groups and people the viewer may see (`canSee`). A malformed value is dropped;
 *   a department, group or person outside the viewer's scope covers nobody; a group or person outside the chosen
 *   department or group is dropped. A filter only narrows the viewer's scope.
 * - The same parameters serve the page, its live fragments (`?part=`, which repeat the page's query) and its JSON twin.
 */
import {escape,seg} from './html.mjs';
import {canSee,accountFilter} from './access.mjs';
import {placementOf,ROLE_ORDER,NO_DEPARTMENT,NO_GROUP} from './placement.mjs';
import {RANGES} from './views.mjs';

/** The id that chooses the people with no department, or with no group in their department. */
export const NONE='-';
/** Filter parameter names, in the order links write them. */
export const FILTER_KEYS=['range','dept','group','person','department'];

const ID=/^[A-Za-z0-9_:.-]{1,128}$/;
const idOf=value=>typeof value==='string'&&ID.test(value)?value:'';
const byCount=(a,b)=>(a.id===NONE)-(b.id===NONE)||b.count-a.count||a.name.localeCompare(b.name,'zh-CN');

/**
 * The viewer's filter from query parameters: what is chosen, whom it covers and what may be chosen.
 * @param {object} ctx Request context (`scope`, `names`, `leads`, `config.roles`, `state`, `me`).
 * @param {URLSearchParams} params Query parameters.
 * @param {{range?:string|null}} [options] The page's default range id, or null on a page without time.
 * @returns {{range:string|null,dept:string,group:string,person:string,department:string,active:boolean,accounts:string[]|null,
 *  covers:(account:string)=>boolean,coversTask:(task:{group:string|null,editor:string|null,gens:string[],asset:string|null})=>boolean,
 *  placeOf:(account:string)=>{text:string,title:string},query:(changes?:object)=>Record<string,string>,state:object,
 *  choices:{departments:{id:string,name:string,count:number}[],groups:{id:string,name:string,count:number}[],people:{id:string,name:string}[]},single:boolean}} Filter.
 *  `accounts` is the list to give record queries (null for everyone), `state` the chosen values for JSON answers.
 */
export function filterOf(ctx,params,{range:fallback=null}={}){
 const placement=placementOf(ctx);
 const range=fallback===null?null:RANGES.some(item=>item.id===params.get('range'))?params.get('range'):fallback;
 const members=ctx.names.members.filter(member=>canSee(ctx.scope,member.id));
 const deptOf=id=>placement.of(id).department?.id??NONE,groupOf=id=>placement.of(id).group?.id??NONE;
 const ids=members.map(member=>member.id);
 // 部门 and 组 names: a group carries its own name; the unplaced share one word.
 const names=new Map();
 for(const id of ids){const at=placement.of(id);names.set('d'+deptOf(id),at.department?.name??NO_DEPARTMENT);names.set('g'+groupOf(id),at.group?.name??NO_GROUP);}
 const known=(list,key)=>new Set(list.map(key));
 // An older 生成记录 link names a Feishu department by id: a 部门 or 组 when it is one, else every department below it.
 let dept=idOf(params.get('dept')),group=idOf(params.get('group')),person=idOf(params.get('person')||params.get('account')),department=idOf(params.get('department'));
 if(department&&!dept&&!group){if(known(ids,deptOf).has(department)){dept=department;department='';}else if(known(ids,groupOf).has(department)){group=department;department='';}}
 // An older task table link names a group by its lead.
 if(group&&!known(ids,groupOf).has(group)&&known(ids,groupOf).has('lead:'+group))group='lead:'+group;
 // A value the viewer may not choose covers nobody: a filter never widens to, or falls back on, the viewer's whole scope.
 // A group or person outside the chosen department or group is what a changed parent left behind, and is dropped.
 const outside=!!(dept&&!known(ids,deptOf).has(dept)||group&&!known(ids,groupOf).has(group)||person&&!canSee(ctx.scope,person));
 const deptPeople=dept&&!outside?ids.filter(id=>deptOf(id)===dept):ids;
 if(group&&!outside&&!deptPeople.some(id=>groupOf(id)===group))group='';
 const groupPeople=group&&!outside?deptPeople.filter(id=>groupOf(id)===group):deptPeople;
 if(person&&!outside&&(dept||group)&&!groupPeople.includes(person))person='';
 const legacy=department?new Set(ctx.names.membersOf(department)):null;
 const active=!!(dept||group||person||legacy);
 const chosen=outside?[]:(person?[person]:groupPeople).filter(id=>!legacy||legacy.has(id));
 const covered=new Set(chosen);
 const covers=account=>active?covered.has(account):canSee(ctx.scope,account);
 const count=(list,key,prefix)=>[...list.reduce((map,id)=>map.set(key(id),(map.get(key(id))??0)+1),new Map())].map(([id,n])=>({id,name:names.get(prefix+id),count:n})).sort(byCount);
 const byId=new Map(members.map(member=>[member.id,member]));
 const people=groupPeople.filter(id=>!byId.get(id)?.disabled||id===person)
  .map(id=>({id,name:ctx.names.nameOf(id),role:placement.role(id)}))
  .sort((a,b)=>ROLE_ORDER.indexOf(a.role)-ROLE_ORDER.indexOf(b.role)||a.name.localeCompare(b.name,'zh-CN')).map(({id,name})=>({id,name}));
 const values={range,dept,group,person,department};
 const query=(changes={})=>Object.fromEntries(FILTER_KEYS.map(key=>[key,Object.hasOwn(changes,key)?changes[key]:values[key]]).filter(([,value])=>value!==null&&value!==undefined&&value!==''));
 const crewOf=task=>[task.editor,...(task.gens??[]),task.asset].filter(Boolean);
 return {...values,active,
  accounts:active?chosen:accountFilter(ctx.scope),
  covers,
  // A task row: a person by the rows they work on; a group or department by the row's group, else by its crew.
  coversTask:task=>{
   if(!active)return true;
   if(outside)return false;
   const crew=crewOf(task);
   if(person)return crew.includes(person);
   if(task.group&&!legacy)return group?groupOf(task.group)===group:deptOf(task.group)===dept;
   return crew.some(id=>covered.has(id));
  },
  placeOf:account=>{const at=placement.of(account);return {text:[at.department?.name,at.group?.name].filter(Boolean).join(' · '),title:ctx.names.departmentOf(account)};},
  query,
  state:{range,dept,group,person,...department?{department}:{}},
  choices:{departments:count(ids,deptOf,'d'),groups:count(deptPeople,groupOf,'g'),people},
  single:ids.length<=1};
}

const option=(value,text,current)=>`<option value="${escape(value)}"${value===current?' selected':''}>${escape(text)}</option>`;
const select=(name,label,list,current)=>`<select name="${name}" aria-label="${label}"><option value="">${label}</option>${list.map(item=>option(item.id,item.name,current)).join('')}</select>`;

/**
 * The filter bar: the range switch (on a page with time), then 部门, 组 and 人 with 筛选, and 清除 when someone is chosen.
 * A select shows when it offers a choice; a viewer who sees only themself gets no people selects. Works without script:
 * the 组 and 人 lists narrow to the chosen 部门 and 组 after 筛选.
 * @param {ReturnType<typeof filterOf>} filter From `filterOf`.
 * @param {{action:string,href:(changes:Record<string,string|null>)=>string,keep?:Array<[string,string|null|undefined]>,before?:string,extras?:string}} options
 *  Where the form goes, a link to this page with filter values changed, the page's other values to keep, HTML between
 *  the range switch and the form, and the page's own selects inside the form.
 * @returns {string} HTML for inside a `.bar`.
 */
export function filterBar(filter,{action,href,keep=[],before='',extras=''}){
 const {choices}=filter;
 const ranges=filter.range===null?'':seg(RANGES.map(item=>({label:item.label,on:item.id===filter.range,href:href({range:item.id})})),'时间');
 const shows=(list,current)=>list.length>1||!!current;
 const selects=filter.single?'':[
  shows(choices.departments,filter.dept)?select('dept','部门',choices.departments,filter.dept):'',
  shows(choices.groups,filter.group)?select('group','组',choices.groups,filter.group):'',
  shows(choices.people,filter.person)?select('person','人',choices.people,filter.person):''].join('');
 if(!selects&&!extras)return ranges+before;
 const hidden=[...keep,['range',filter.range],['department',filter.department]].filter(([,value])=>value!==null&&value!==undefined&&value!=='')
  .map(([name,value])=>`<input type="hidden" name="${escape(name)}" value="${escape(value)}">`).join('');
 const clear=filter.active?`<a class="btn ghost sm" href="${escape(href({dept:null,group:null,person:null,department:null}))}">清除</a>`:'';
 return `${ranges}${before}<form class="fl" method="get" action="${escape(action)}">${hidden}${selects}${extras}<button class="btn sm" type="submit">筛选</button>${clear}</form>`;
}

/** Classes the filter bar adds to the console stylesheet. */
export const FILTER_CSS=`.fl{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.fl select{height:32px;max-width:180px}
.btn.sm{height:28px;padding:0 12px;font-size:12px}.btn.ghost{background:none;color:var(--ink2);padding:0 10px}.btn.ghost:hover{background:var(--hover);color:var(--ink)}`;
