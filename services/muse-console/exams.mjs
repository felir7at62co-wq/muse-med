/**
 * 对照考试名单 (owner 12-03, learning loop): dramas whose scripts Muse may not read while an exam runs on them. A Bot
 * writes the drama from the video alone; afterwards its script is compared with the market-tested original. People keep
 * reading every script on the web: only the Muse interface (answers.mjs `scripts`, `script`) and the gateway's 剧壳
 * connector, through the file written here, apply the list.
 *
 * One entry names one drama by up to three marks, any of which matches: its 剧壳 id, its name (kept as `dramaKey`) and its
 * data station work id (`hongguo:123`). Several dramas are several entries. In the library, a script is held when one of
 * its own marks matches an entry, or matches the marks of a script matched that way (an official script brings its
 * 剧目 and 上线剧名, so transcriptions under either name are held), and every script made from a held script is held
 * too. The scripts a held script was made from are not: holding a 换梗 keeps its template readable.
 *
 * The owner and full administrators add and remove entries on the web; Muse has no ability for the list, so a Bot cannot
 * take its own exam off it. Accounts in `MUSE_CONSOLE_EXAM_GRADERS` read held scripts through Muse: the graders that
 * compare a handed-in script with the original.
 */
import {manages,writeAtomic} from './access.mjs';
import {dramaKey,MADE_FROM_KINDS} from './scripts.mjs';
import {recordChange,transaction} from './state.mjs';

/** What Muse is told instead of a held script's text. */
export const EXAM_NOTE='这部剧在做对照考试，考完再开放。现在请只根据成片来写。';
/** Most entries the list keeps. */
export const EXAM_MAX=500;

const SHELL_ID=/^[A-Za-z0-9_-]{1,64}$/,WORK_ID=/^[a-z]{1,32}:[A-Za-z0-9_-]{1,64}$/;
const fail=(message,status)=>Object.assign(Error(message),{status});
const clean=value=>typeof value==='string'?value.normalize('NFKC').trim():'';

/**
 * Create the list's table.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @returns {void}
 */
export function examsSchema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS exam_dramas(id INTEGER PRIMARY KEY,shell_id TEXT,drama_key TEXT,work_id TEXT,title TEXT,note TEXT,
  added_by TEXT NOT NULL,added_at INTEGER NOT NULL,CHECK(shell_id IS NOT NULL OR drama_key IS NOT NULL OR work_id IS NOT NULL))`);
}

/**
 * Every entry, oldest first.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @returns {Array<{id:number,shellId:string|null,dramaKey:string|null,workId:string|null,title:string|null,note:string|null,addedBy:string,addedAt:number}>} Entries.
 */
export function listExams(db){
 return db.prepare('SELECT id,shell_id shellId,drama_key dramaKey,work_id workId,title,note,added_by addedBy,added_at addedAt FROM exam_dramas ORDER BY id').all().map(row=>({...row}));
}

/**
 * Add one drama to the list. Only the owner and full administrators may; the change is logged.
 * @param {{state:import('node:sqlite').DatabaseSync,scope:object,me:{id:string},now:number}} ctx Request context.
 * @param {{shellId?:string,title?:string,workId?:string,note?:string}} input 剧壳 id, drama name and data station work id
 *  (at least one), and why it is on the list (at most 200 characters).
 * @returns {{entry:object,created:boolean}} The entry, and false when the same three marks were already listed.
 * @throws {Error} 403 `administrator_required`; 400 `exam_marks_required`, `invalid_shell_id`, `invalid_work_id`,
 *  `invalid_title` or `invalid_note`; 409 `exam_list_full`.
 */
export function addExam(ctx,{shellId,title,workId,note}={}){
 if(!manages(ctx.scope))throw fail('administrator_required',403);
 const shell=clean(shellId)||null,work=clean(workId)||null,name=clean(title)||null,why=clean(note)||null;
 if(shell!==null&&!SHELL_ID.test(shell))throw fail('invalid_shell_id',400);
 if(work!==null&&!WORK_ID.test(work))throw fail('invalid_work_id',400);
 if(name!==null&&(name.length>200||/[\x00-\x1f\x7f]/.test(name)||!dramaKey(name)))throw fail('invalid_title',400);
 if(why!==null&&(why.length>200||/[\x00-\x1f\x7f]/.test(why)))throw fail('invalid_note',400);
 if(shell===null&&name===null&&work===null)throw fail('exam_marks_required',400);
 const key=name===null?null:dramaKey(name);
 return transaction(ctx.state,()=>{
  const same=ctx.state.prepare('SELECT id FROM exam_dramas WHERE shell_id IS ? AND drama_key IS ? AND work_id IS ?').get(shell,key,work);
  if(same)return {entry:listExams(ctx.state).find(row=>row.id===same.id),created:false};
  if(ctx.state.prepare('SELECT count(*) total FROM exam_dramas').get().total>=EXAM_MAX)throw fail('exam_list_full',409);
  const {id}=ctx.state.prepare('INSERT INTO exam_dramas(shell_id,drama_key,work_id,title,note,added_by,added_at) VALUES(?,?,?,?,?,?,?) RETURNING id')
   .get(shell,key,work,name,why,ctx.me.id,ctx.now);
  const entry=listExams(ctx.state).find(row=>row.id===id);
  recordChange(ctx.state,{at:ctx.now,actor:ctx.me.id,kind:'exam',subject:String(id),after:entry});
  return {entry,created:true};
 });
}

/**
 * Take one entry off the list. Only the owner and full administrators may; the change is logged.
 * @param {{state:import('node:sqlite').DatabaseSync,scope:object,me:{id:string},now:number}} ctx Request context.
 * @param {{id:number}} input Entry id.
 * @returns {{removed:boolean}} False when no such entry was listed.
 * @throws {Error} 403 `administrator_required`.
 */
export function removeExam(ctx,{id}){
 if(!manages(ctx.scope))throw fail('administrator_required',403);
 if(!Number.isSafeInteger(id)||id<1)return {removed:false};
 return transaction(ctx.state,()=>{
  const entry=listExams(ctx.state).find(row=>row.id===id);
  if(!entry)return {removed:false};
  ctx.state.prepare('DELETE FROM exam_dramas WHERE id=?').run(id);
  recordChange(ctx.state,{at:ctx.now,actor:ctx.me.id,kind:'exam',subject:String(id),before:entry});
  return {removed:true};
 });
}

// A script's own marks: the 剧壳 id of an import, the names it goes by (an official script also by its 剧目 and 上线剧名),
// and the work id of the drama it is a copy of. A script made from another carries its source's work id, which says
// nothing about the script itself, so it brings none.
function marksOf(row){
 let origin={};
 try{origin=JSON.parse(row.origin_json??'{}')??{};}catch{/* an unreadable origin only loses its extra names */}
 const official=row.kind==='shell'||row.kind==='jubian',made=row.parent_id!==null||MADE_FROM_KINDS.includes(row.kind);
 const shell=row.script_key.startsWith('shell:')?row.script_key.slice(6):typeof origin.shellId==='string'?origin.shellId:null;
 const names=[row.drama_key,dramaKey(row.title),...official?[dramaKey(origin.originalTitle),dramaKey(origin.onlineTitle)]:[]].filter(Boolean);
 const works=made?[]:[row.work_id,row.drama_work_id].filter(Boolean);
 return {shell,names,works};
}

/**
 * What the list holds now: the library scripts held, and every 剧壳 id and name the gateway holds.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @returns {{scripts:Set<number>,shells:Set<string>,names:Set<string>}|null} Held script ids, 剧壳 ids and drama keys; null
 *  when the list is empty.
 */
export function examHolds(db){
 const entries=listExams(db);
 if(!entries.length)return null;
 const shells=new Set(entries.map(entry=>entry.shellId).filter(Boolean));
 const names=new Set(entries.map(entry=>entry.dramaKey).filter(Boolean));
 const works=new Set(entries.map(entry=>entry.workId).filter(Boolean));
 const rows=db.prepare('SELECT s.id,s.script_key,s.title,s.kind,s.work_id,s.drama_key,s.origin_json,s.parent_id,o.drama_work_id FROM scripts s LEFT JOIN script_origin o ON o.script_id=s.id').all()
  .map(row=>({...row,marks:marksOf(row)}));
 const hits=({marks})=>(marks.shell!==null&&shells.has(marks.shell))||marks.names.some(name=>names.has(name))||marks.works.some(work=>works.has(work));
 // Whatever matches brings its own marks, until nothing new matches: the 剧壳 id finds the official script, its 上线剧名
 // a transcription, and that transcription's 红果 id one filed under yet another name.
 const held=new Set();
 for(let found=rows.filter(hits);found.length;found=rows.filter(row=>!held.has(row.id)&&hits(row))){
  for(const {id,marks} of found){
   held.add(id);
   if(marks.shell!==null)shells.add(marks.shell);
   for(const name of marks.names)names.add(name);
   for(const work of marks.works)works.add(work);
  }
 }
 // Every script made from a held one, through any number of versions in between.
 const children=new Map();
 for(const row of rows)if(row.parent_id!==null)children.set(row.parent_id,[...children.get(row.parent_id)??[],row.id]);
 for(const queue=[...held];queue.length;)for(const child of children.get(queue.pop())??[])if(!held.has(child)){held.add(child);queue.push(child);}
 const byId=new Map(rows.map(row=>[row.id,row]));
 for(const id of held){
  const {marks}=byId.get(id);
  if(marks.shell!==null)shells.add(marks.shell);
  for(const name of marks.names)names.add(name);
 }
 return {scripts:held,shells,names};
}

/**
 * Whether Muse, asking as this account, is kept from a script: always false for a grader.
 * @param {{state:import('node:sqlite').DatabaseSync,me:{id:string},config:{examGraders?:ReadonlyArray<string>}}} ctx Request context.
 * @returns {(id:number)=>boolean} Held by script id, computed once for the request.
 */
export function heldFor(ctx){
 if(ctx.config.examGraders?.includes(ctx.me.id))return ()=>false;
 const holds=examHolds(ctx.state);
 return id=>holds!==null&&holds.scripts.has(id);
}

/**
 * The document the gateway's 剧壳 connector reads (`parseExamList` in services/muse-accounts/exam-list.mjs).
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{graders:ReadonlyArray<string>,now:number}} input Grader accounts and the time.
 * @returns {{version:1,generated_at:number,graders:string[],shells:string[],names:string[]}} Document.
 */
export function examDocument(db,{graders,now}){
 const holds=examHolds(db);
 return {version:1,generated_at:now,graders:[...graders].sort(),shells:[...holds?.shells??[]].filter(id=>SHELL_ID.test(id)).sort(),names:[...holds?.names??[]].sort()};
}

/**
 * Write the gateway's copy of the list now.
 * @param {{config:{examFile:string|null,examGraders?:ReadonlyArray<string>},state:import('node:sqlite').DatabaseSync,now:number}} deps Configuration, state and time.
 * @returns {boolean} False when no exam file is configured.
 */
export function writeExamFile({config,state,now}){
 if(!config.examFile)return false;
 writeAtomic(config.examFile,JSON.stringify(examDocument(state,{graders:config.examGraders??[],now})));
 return true;
}
