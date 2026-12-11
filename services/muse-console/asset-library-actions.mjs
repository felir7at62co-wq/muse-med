/**
 * What a signed-in person may do to the asset library, as one rule for the page's forms and Muse's abilities: pick a project's
 * pictures in, change a record's words, take a record out and put it back, and take a change back. Every change is a line of the
 * library's log (`asset-library-store.mjs`) naming the account and how it came (`web` or `muse`).
 *
 * Nothing asks a card (owner 12-08, 「给数据不给门」). The team's standard images are the bar the Agent measures by, so only an
 * administrator changes or marks those; everyone else changes what is not standard. A record is taken out by an administrator or
 * by whoever put it in. A function `plan…` checks and answers what it would do and the version it saw; its `commit` twin writes
 * exactly that, and the store refuses it when somebody changed the record in between.
 */
import {manages} from './access.mjs';
import {projectDetail} from './projects.mjs';
import {projectOpener} from './taskdata.mjs';
import {addRecord,editRecord,getRecord,undoChange,cleanTags,CATEGORIES} from './asset-library-store.mjs';

/** Most pictures one pick puts into one record. */
export const PICK_MAX=12;

const fail=(code,status,reason)=>Object.assign(Error(code),{code,status,...reason===undefined?{}:{reason}});
const who=(ctx,via)=>({actor:ctx.me.id,bot:ctx.bot??null,via,now:ctx.now});

/**
 * Whether the viewer may change a record's words: an administrator any, everyone else one that is not standard.
 * @param {object} ctx Console context of the viewer.
 * @param {{standard:boolean}} record Record.
 * @returns {boolean} True when allowed.
 */
export const mayEdit=(ctx,record)=>manages(ctx.scope)||!record.standard;

/**
 * Whether the viewer may take a record out or put it back: an administrator any, everyone else only their own that is not standard.
 * @param {object} ctx Console context of the viewer.
 * @param {{standard:boolean,addedBy:string|null}} record Record.
 * @returns {boolean} True when allowed.
 */
export const mayRemove=(ctx,record)=>manages(ctx.scope)||(!record.standard&&record.addedBy===ctx.me.id);

function recordOf(ctx,id){
 const found=typeof id==='string'&&id!==''?getRecord(ctx.state,id.slice(0,200)):null;
 if(found===null)throw fail('not_found',404);
 return found.record;
}
const text=(value,field)=>{
 if(value===undefined)return undefined;
 if(typeof value!=='string')throw fail('invalid',400,field);
 return value;
};

/**
 * Refuse a pick that is not described: what goes into the library has a caption, a category and at least one tag, so a word search finds it again.
 * @param {{caption?:unknown,category?:unknown,tags?:unknown}} args The pick.
 * @returns {void}
 * @throws {Error} `invalid` with `reason` `caption_required`, `category_required` or `tags_required`.
 */
export function requireDescribed(args){
 if(typeof args.caption!=='string'||!args.caption.trim())throw fail('invalid',400,'caption_required');
 if(!args.category)throw fail('invalid',400,'category_required');
 if(!cleanTags(args.tags).length)throw fail('invalid',400,'tags_required');
}

/**
 * Check a pick of project pictures: the project is one the viewer opens and every picture is one of its images (not a video).
 * @param {object} ctx Console context of the viewer, with `records`.
 * @param {{project?:unknown,refs?:unknown,caption?:unknown,category?:unknown,tags?:unknown}} args The pick.
 * @returns {{id:string,project:string,images:{pointer:string,label:string}[],caption:string,category:string|null,tags:string[]}} What `pick` writes.
 * @throws {Error} `not_found` for a project the viewer cannot open, `invalid` (with `reason`) for anything else wrong.
 */
export function planPick(ctx,args){
 const name=typeof args.project==='string'?args.project.slice(0,100):'';
 const project=projectDetail(ctx.records(),name,{scope:ctx.scope,state:ctx.state,opens:projectOpener(ctx)});
 if(project===null)throw fail('not_found',404);
 const refs=Array.isArray(args.refs)?args.refs:[];
 if(!refs.length||refs.length>PICK_MAX||refs.some(ref=>typeof ref!=='string'))throw fail('invalid',400,'refs');
 const labels=new Map(Object.values(project.images).flat().filter(item=>!item.video).map(item=>[item.ref,item.prompt??'']));
 if(refs.some(ref=>!labels.has(ref)))throw fail('invalid',400,'ref_not_in_project');
 text(args.caption,'caption');text(args.category,'category');
 if(args.category&&!CATEGORIES.includes(args.category))throw fail('invalid',400,'category');
 return {id:'pick:'+refs[0],project:project.name,images:[...new Set(refs)].map(ref=>({pointer:'go:'+ref,label:labels.get(ref).slice(0,40)})),
  caption:args.caption??'',category:args.category||null,tags:cleanTags(args.tags)};
}

/**
 * Put a checked pick into the library; a picture already there is left out.
 * @param {object} ctx Console context of the viewer.
 * @param {ReturnType<typeof planPick>} plan What `planPick` answered.
 * @param {'web'|'muse'} via How it came.
 * @returns {{id:string,created:boolean,added:number,skipped:number}} The record and how many pictures went in.
 */
export function pick(ctx,plan,via){
 const done=addRecord(ctx.state,{id:plan.id,caption:plan.caption,category:plan.category,tags:plan.tags,source:{kind:'project',project:plan.project,who:ctx.me.id},
  standard:false,images:plan.images,...who(ctx,via)});
 return {id:done.id,created:done.created,added:done.added,skipped:done.skipped};
}

/**
 * Check a change of a record's words, category, tags or standard mark.
 * @param {object} ctx Console context of the viewer.
 * @param {{id?:unknown,caption?:unknown,category?:unknown,tags?:unknown,addTags?:unknown,removeTags?:unknown,standard?:unknown,revision?:unknown}} args What to change; `tags` replaces the list, `addTags` and `removeTags` change it; `revision` is the version the person read.
 * @returns {{id:string,fields:object,expected:number,title:string}} What `edit` writes.
 * @throws {Error} `not_found`, `forbidden`, `conflict` for a removed record, `invalid` (with `reason`).
 */
export function planEdit(ctx,args){
 const record=recordOf(ctx,args.id);
 if(record.status!=='active')throw fail('conflict',409);
 if(!mayEdit(ctx,record))throw fail('forbidden',403);
 const fields={};
 if(args.caption!==undefined)fields.caption=text(args.caption,'caption');
 if(args.category!==undefined){
  fields.category=text(args.category,'category');
  // A record that came in under another name keeps it until somebody files it under one of the categories.
  if(fields.category&&fields.category!==record.category&&!CATEGORIES.includes(fields.category))throw fail('invalid',400,'category');
 }
 if(args.tags!==undefined)fields.tags=cleanTags(args.tags);
 if(args.addTags!==undefined||args.removeTags!==undefined){
  const drop=new Set(cleanTags(args.removeTags));
  fields.tags=cleanTags([...fields.tags??record.tags,...cleanTags(args.addTags)]).filter(tag=>!drop.has(tag));
 }
 if(args.standard!==undefined){
  if(typeof args.standard!=='boolean')throw fail('invalid',400,'standard');
  if(!manages(ctx.scope))throw fail('forbidden',403);
  fields.standard=args.standard;
 }
 if(!Object.keys(fields).length)throw fail('invalid',400,'nothing_to_change');
 return {id:record.id,fields,expected:Number.isSafeInteger(args.revision)?args.revision:record.revision,title:record.caption||record.id};
}

/**
 * Write a checked change.
 * @param {object} ctx Console context of the viewer.
 * @param {ReturnType<typeof planEdit>} plan What `planEdit` answered.
 * @param {'web'|'muse'} via How it came.
 * @returns {{id:string,changed:boolean,revision:number,undo:number|null}} The record's version now and the log line that takes it back.
 * @throws {Error} `conflict` when the record changed since the version the plan saw.
 */
export function edit(ctx,plan,via){
 const done=editRecord(ctx.state,{id:plan.id,fields:plan.fields,expected:plan.expected,...who(ctx,via)});
 return {id:plan.id,changed:done.changed,revision:done.revision,undo:done.seq};
}

/**
 * Check taking a record out of the library, or putting a removed one back.
 * @param {object} ctx Console context of the viewer.
 * @param {{id?:unknown}} args The record.
 * @param {boolean} remove True to take it out, false to put it back.
 * @returns {{id:string,status:'removed'|'active',expected:number,title:string}} What `setStatus` writes.
 * @throws {Error} `not_found`, `conflict` when it is already in that state, `forbidden`.
 */
export function planStatus(ctx,args,remove){
 const record=recordOf(ctx,args.id);
 if(record.status!==(remove?'active':'removed'))throw fail('conflict',409);
 if(!mayRemove(ctx,record))throw fail('forbidden',403);
 return {id:record.id,status:remove?'removed':'active',expected:record.revision,title:record.caption||record.id};
}

/**
 * Write a checked removal or restore.
 * @param {object} ctx Console context of the viewer.
 * @param {ReturnType<typeof planStatus>} plan What `planStatus` answered.
 * @param {'web'|'muse'} via How it came.
 * @returns {{id:string,revision:number,undo:number|null}} The record's version now and the log line that takes it back.
 */
export function setStatus(ctx,plan,via){
 const done=editRecord(ctx.state,{id:plan.id,fields:{status:plan.status},expected:plan.expected,...who(ctx,via)});
 return {id:plan.id,revision:done.revision,undo:done.seq};
}

/**
 * Check taking a change back: it is the viewer's own, or the viewer is an administrator, and the record may be changed by the viewer.
 * @param {object} ctx Console context of the viewer.
 * @param {{seq?:unknown}} args The log line.
 * @returns {{seq:number,id:string,title:string}} What `undo` writes.
 * @throws {Error} `invalid`, `not_found`, `forbidden`.
 */
export function planUndo(ctx,args){
 if(!Number.isSafeInteger(args.seq)||args.seq<1)throw fail('invalid',400,'seq');
 const line=ctx.state.prepare('SELECT seq,record_id,actor FROM asset_log WHERE seq=?').get(args.seq);
 if(line===undefined)throw fail('not_found',404);
 if(line.actor!==ctx.me.id&&!manages(ctx.scope))throw fail('forbidden',403);
 const record=recordOf(ctx,line.record_id);
 if(!mayEdit(ctx,record))throw fail('forbidden',403);
 return {seq:Number(line.seq),id:record.id,title:record.caption||record.id};
}

/**
 * Take a checked change back.
 * @param {object} ctx Console context of the viewer.
 * @param {ReturnType<typeof planUndo>} plan What `planUndo` answered.
 * @param {'web'|'muse'} via How it came.
 * @returns {{id:string,revision:number}} The record and its version now.
 * @throws {Error} `superseded` when a later change touched the same fields, `undone` when it was already taken back.
 */
export function undo(ctx,plan,via){
 const done=undoChange(ctx.state,{seq:plan.seq,...who(ctx,via)});
 return {id:done.id,revision:done.revision};
}
