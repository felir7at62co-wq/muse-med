/**
 * The project table for one viewer: which rows they see and may change, each row's group and company, the progress the
 * records show, and the changes. Muse's abilities (muse-abilities.mjs) read and change the table through these.
 *
 * - A row's group is the group of its 负责人; without one, of whoever made the drama's first record (owner 11-28), or added
 *   it. Its company is the department that group, or that person, sits in.
 * - A viewer sees the dramas they open (`projectOpener`). They change one when they are the owner or an administrator,
 *   are in its group, are its 负责人 or a member, or started it.
 */
import {manages} from './access.mjs';
import {groupsOf,groupOfReader,projectOpener} from './taskdata.mjs';
import {placementOf} from './placement.mjs';
import {listProjects,projectOrigins} from './projects.mjs';
import {todayOf} from './tasks.mjs';
import {PROJECT_FIELDS,DELIVERED_STATUS,addMissingProjects,projectRows,statusChoices,saveProjects,createProject,undoProjectBatch,projectLog} from './project-table.mjs';

const fail=(code,status,extra={})=>Object.assign(Error(code),{code,status,...extra});
/** The scope key of dramas whose people sit in no company. */
const NO_COMPANY='none';

/**
 * Every drama this viewer sees, most recently active first. Dramas that have records and no row yet get one here.
 * @param {object} ctx Request context.
 * @returns {{connected:boolean,unassigned:object|null,statuses:{id:number,name:string,color:string}[],rows:object[]}} Rows
 * with their fields, `group` and `company` (`{id,name}` or null), `steps` (剧本, 资产, 出片, 交付 reached), `overdue`,
 * `episodesMade` (episodes with a video) of `episodesPlanned` (集数, else the script's, else null), `lastAt`, `fen`
 * (money the viewer may see) and `mayEdit`.
 */
export function projectTableOf(ctx){
 const records=ctx.records(),origins=new Map(projectOrigins(records).map(item=>[item.name,item]));
 addMissingProjects(ctx.state,origins.values());
 const opens=projectOpener(ctx),facts=new Map(listProjects(records,{scope:{all:true,sees:null},state:ctx.state}).projects.map(item=>[item.name,item]));
 const mine=listProjects(records,{scope:ctx.scope,state:ctx.state,opens}),seen=new Map(mine.projects.map(item=>[item.name,item]));
 const place=groupsOf(ctx),groupOf=groupOfReader(place),placement=placementOf(ctx);
 const choices=statusChoices(ctx.state),today=todayOf(ctx.now),me=ctx.me.id,all=manages(ctx.scope);
 const rows=[];
 for(const row of projectRows(ctx.state)){
  const creator=origins.get(row.name)?.creator??row.createdBy;
  if(!opens({name:row.name,creator}))continue;
  const found=facts.get(row.name),person=row.owner??creator,group=person?groupOf(person):null;
  const status=row.status===null?null:choices.byId.get(row.status)??null,delivered=!!status&&DELIVERED_STATUS.includes(status.name);
  rows.push({name:row.name,version:row.version,status,owner:row.owner,members:row.members,start:row.start,due:row.due,episodes:row.episodes,
   group:group===null?null:{id:group,name:place.groups.get(group)??ctx.names.nameOf(group)+'组'},
   company:person?placement.of(group??person).department:null,
   steps:[!!found?.script,!!found?.counts.assets,!!found?.counts.videos,delivered],overdue:!!row.due&&row.due<today&&!delivered,
   episodesMade:found?.episodes.length??0,episodesPlanned:row.episodes??(found?.script?.episodes_total||found?.script?.episodes||null),
   lastAt:found?.lastAt??row.createdAt,hasRecords:!!found,fen:seen.get(row.name)?.fen??null,
   mayEdit:all||group!==null&&place.mine.has(group)||row.owner===me||row.members.some(item=>item.id===me)||creator===me});
 }
 rows.sort((a,b)=>b.lastAt-a.lastAt||a.name.localeCompare(b.name,'zh-CN'));
 return {connected:mine.connected,unassigned:mine.unassigned,statuses:choices.list,rows};
}

const companyKey=row=>row.company?.id??NO_COMPANY;
const companyName=row=>row.company?.name??'未分公司';
// One entry per distinct key, with how many rows it holds, largest first.
function tally(rows,keyOf,nameOf,prefix){
 const found=new Map();
 for(const row of rows){
  const key=keyOf(row);
  if(key===null)continue;
  const entry=found.get(key)??{at:prefix+key,label:nameOf(row),count:0};
  entry.count++;found.set(key,entry);
 }
 return [...found.values()].sort((a,b)=>b.count-a.count||a.label.localeCompare(b.label,'zh-CN'));
}

/**
 * Narrow rows to a place: the whole business (''), one company (`c:<id>`) or one group (`g:<id>`). A place the rows do
 * not hold falls back to the whole business.
 * @param {object[]} rows From `projectTableOf`.
 * @param {string} at The place.
 * @returns {{at:string,rows:object[],crumbs:{at:string,label:string}[],below:{at:string,label:string,count:number}[]}} The
 * place used, its rows, the way up to it, and the places one level down.
 */
export function projectsAt(rows,at){
 const top={at:'',label:'全公司'};
 if(at.startsWith('g:')){
  const inside=rows.filter(row=>row.group?.id===at.slice(2));
  if(inside.length)return {at,rows:inside,crumbs:[top,{at:'c:'+companyKey(inside[0]),label:companyName(inside[0])},{at,label:inside[0].group.name}],below:[]};
 }
 if(at.startsWith('c:')){
  const inside=rows.filter(row=>companyKey(row)===at.slice(2));
  if(inside.length)return {at,rows:inside,crumbs:[top,{at,label:companyName(inside[0])}],below:tally(inside,row=>row.group?.id??null,row=>row.group.name,'g:')};
 }
 return {at:'',rows,crumbs:[top],below:tally(rows,companyKey,companyName,'c:')};
}

/**
 * A field value as the log and Muse say it.
 * @param {object} ctx Request context.
 * @param {string} field Field name.
 * @param {unknown} value Stored value.
 * @returns {string} Words; 空 for no value.
 */
export function valueWords(ctx,field,value){
 if(value===null||value===undefined||value===''||Array.isArray(value)&&!value.length)return '空';
 if(field==='status')return statusChoices(ctx.state).byId.get(value)?.name??'已删掉的选项';
 if(field==='owner')return ctx.names.nameOf(value);
 if(field==='members')return value.map(item=>ctx.names.nameOf(item.id)+(item.role?`（${item.role}）`:'')).join('、');
 return String(value);
}

/**
 * The change log this viewer may see, newest first, with each change in words.
 * @param {object} ctx Request context.
 * @param {{name?:string|null,table?:ReturnType<typeof projectTableOf>}} [options] Only one drama, and rows already read.
 * @returns {{batch:number,at:number,actor:string|null,who:string,via:string,undoes:number|null,undoneBy:number|null,mayUndo:boolean,changes:{project:string,kind:string,field:string|null,label:string,from:string,to:string}[]}[]} Batches.
 */
export function projectLogFor(ctx,{name=null,table=projectTableOf(ctx)}={}){
 const rows=new Map(table.rows.map(row=>[row.name,row])),all=manages(ctx.scope);
 return projectLog(ctx.state,{name}).flatMap(batch=>{
  const changes=batch.changes.filter(change=>all||rows.has(change.project));
  if(!changes.length)return [];
  return [{batch:batch.batch,at:batch.at,actor:batch.actor,who:batch.actor?ctx.names.nameOf(batch.actor):'系统',via:batch.via,undoes:batch.undoes,undoneBy:batch.undoneBy,
   mayUndo:batch.undoneBy===null&&batch.changes.every(change=>all||rows.get(change.project)?.mayEdit===true),
   changes:changes.map(change=>({project:change.project,kind:change.kind,field:change.field,label:change.field?PROJECT_FIELDS[change.field]:'',
    from:change.field?valueWords(ctx,change.field,change.before):'',to:change.field?valueWords(ctx,change.field,change.after):''}))}];
 });
}

/**
 * What to tell someone whose save met a newer version of a row.
 * @param {object} ctx Request context.
 * @param {string} name Drama title.
 * @returns {string} Who changed what last.
 */
export function newerChangeWords(ctx,name){
 const last=projectLog(ctx.state,{name,limit:20})[0],change=last?.changes.find(item=>item.kind==='set');
 if(!change)return `《${name}》刚被改过，看一下现在的样子再改`;
 return `${last.actor?ctx.names.nameOf(last.actor):'系统'} 刚把《${name}》的${PROJECT_FIELDS[change.field]}改成 ${valueWords(ctx,change.field,change.after)}`;
}

// One person from an account id or a full name.
function personOf(ctx,value){
 const text=String(value??'').trim();
 if(!text)return '';
 const members=ctx.names.members;
 if(members.some(member=>member.id===text))return text;
 const named=members.filter(member=>!member.disabled&&ctx.names.nameOf(member.id)===text);
 if(named.length!==1)throw fail(named.length?'ambiguous_person':'unknown_person',400,{person:text});
 return named[0].id;
}

/**
 * Field values written with names, as Muse writes them, turned into stored values: 进度 by its name or id, people by
 * their full name or account id. Fields not named stay out.
 * @param {object} ctx Request context.
 * @param {object} fields Field values.
 * @returns {object} Values for `saveProjects`. Throws 400 `invalid_field`, `invalid_status`, `unknown_person` or `ambiguous_person`.
 */
export function resolveProjectFields(ctx,fields){
 const out={};
 for(const [field,value] of Object.entries(fields??{})){
  if(!Object.hasOwn(PROJECT_FIELDS,field))throw fail('invalid_field',400,{field});
  if(field==='status'&&typeof value==='string'&&value&&!/^\d+$/.test(value)){
   const found=statusChoices(ctx.state).list.find(choice=>choice.name===value.trim());
   if(!found)throw fail('invalid_status',400);
   out.status=found.id;
  }else if(field==='owner')out.owner=personOf(ctx,value);
  else if(field==='members'&&Array.isArray(value))out.members=value.map(item=>typeof item==='string'?{id:personOf(ctx,item),role:''}:{id:personOf(ctx,item?.id??item?.name),role:item?.role??''});
  else out[field]=value;
 }
 return out;
}

/**
 * Save changes the viewer may make, all or none, as one batch.
 * @param {object} ctx Request context.
 * @param {{edits:{name:string,version:number,changes:object}[],via:'web'|'muse'}} input The rows, the versions seen and the new values.
 * @returns {ReturnType<typeof saveProjects>} The batch and each row afterwards. Throws 403 `forbidden` and what `saveProjects` throws.
 */
export function editProjects(ctx,{edits,via}){
 const rows=new Map(projectTableOf(ctx).rows.map(row=>[row.name,row]));
 for(const edit of Array.isArray(edits)?edits:[]){
  const row=rows.get(edit?.name);
  if(!row)throw fail('project_not_found',404,{project:edit?.name});
  if(!row.mayEdit)throw fail('forbidden',403,{project:row.name});
 }
 const people=new Set(ctx.names.members.map(member=>member.id));
 return saveProjects(ctx.state,{edits,actor:ctx.me.id,via,now:ctx.now,isPerson:id=>people.has(id)});
}

/**
 * Add a drama that has no records yet; whoever adds it sees and changes it.
 * @param {object} ctx Request context.
 * @param {{name:string,via:'web'|'muse'}} input Title.
 * @returns {{name:string,batch:number}} The row and its log batch.
 */
export function addProject(ctx,{name,via}){
 addMissingProjects(ctx.state,projectOrigins(ctx.records()));
 return createProject(ctx.state,{name,actor:ctx.me.id,via,now:ctx.now});
}

/**
 * Revert one batch, when the viewer may change every row in it.
 * @param {object} ctx Request context.
 * @param {{batch:number,via:'web'|'muse'}} input The batch.
 * @returns {ReturnType<typeof undoProjectBatch>} The new batch and the rows it changed.
 */
export function undoProject(ctx,{batch,via}){
 const rows=new Map(projectTableOf(ctx).rows.map(row=>[row.name,row])),all=manages(ctx.scope);
 return undoProjectBatch(ctx.state,{batch,actor:ctx.me.id,via,now:ctx.now,may:name=>all||rows.get(name)?.mayEdit===true});
}
