/**
 * 对照考试名单 (owner 12-03, learning loop v2): dramas whose scripts Muse may not read while an exam runs on them. A Bot
 * writes the drama from the video alone (transcription) or from a base script it is given (adaptation); afterwards its
 * script is compared with the market-tested original. People keep reading every script on the web: only the Muse interface
 * (answers.mjs `scripts`, `script`) and the gateway's 剧壳 connector, through the file written here, apply the list.
 *
 * One entry is one drama family, named by any number of marks: 剧壳 ids, names (kept as `dramaKey`) and work ids
 * (`platform:id`: the data station's `hongguo:123`, a Douyin collection `douyin_mix:…` or one Douyin episode `douyin:…`).
 * From those marks a library script is held when one of its own marks is reached. A held script
 * brings its own marks (an official script also its 剧目 and 上线剧名), and a name brings the other name of its drama in
 * the spend table (剧目 and 上线剧名), so a drama released under a new name stays one family. Every script made from a
 * held script is held, and so is every other script made from the same script as a held one: the other 换梗 of one base.
 * The base itself is not held. Scripts the entry gives (by library id or 剧壳 id) are never held and bring no marks: an
 * adaptation exam gives the base and holds the hit made from it.
 *
 * Each entry has a category and says what it hides. 学习 (`learn`) opens when an administrator marks it handed in, or by
 * itself once a script of the family, or one made from a script it gives, is final and has a version Muse handed in after
 * the entry was added. 考题 (`exam`) is examined once and opens when its exam is over (owner 12-04): root's exam-open.mjs
 * opens it (`openExamAsRoot`), never a person on the page and never a Bot, and the entry keeps when it opened so
 * exam-audit.mjs checks the calls from its addition to its opening. `hide` chooses the sentence Muse is told: `script`
 * (transcription: write from the video), `video` (adaptation: do not look for the video either, write from the base it was
 * given) or `footage` (production: the entry gives the drama's own script and hides its video, clips, Douyin text and
 * comments, so only the family's other versions, such as transcriptions with their ▲ picture lines, are held).
 * No video entry point applies the list: the Bot taking an exam keeps every tool, its identity prompt tells it what not to
 * look for, and exam-audit.mjs finds afterwards the tool calls that reached a held family.
 *
 * Grading Bots (阅卷 Bot) are the exception: DS Bot ids the owner and full administrators list, whose Muse calls the list
 * does not hold, so they read the originals to judge structure and write trope cards. Muse labels each call with the Bot of
 * its session (`x-muse-bot-id`, set by the desktop host, never by the model); exam-audit.mjs checks what a grading Bot sends
 * out instead. Without grading Bots every call is held alike.
 *
 * The owner and full administrators add and remove entries and mark 学习 entries handed in on the web; Muse has no ability
 * for the list and a Bot cannot write the state database, so a Bot cannot take its own exam off it. Graders read the
 * scripts an entry holds with exam-originals.mjs, a read-only command over the state database.
 */
import {manages,writeAtomic} from './access.mjs';
import {dramaKey,MADE_FROM_KINDS} from './scripts.mjs';
import {recordChange,transaction} from './state.mjs';

/** Entry categories: 学习, which opens once handed in, and 考题, which root opens once its exam is over. */
export const EXAM_CATEGORIES=Object.freeze(['learn','exam']);
/** What an entry hides: the scripts; the scripts and, by what Muse is told, the video; or the video alone, giving the drama's script. */
export const EXAM_HIDES=Object.freeze(['script','video','footage']);
/** Most entries the list keeps. */
export const EXAM_MAX=500;
/** Most scripts an entry holds before adding it asks to be confirmed: a popular base brings every 换梗 made from it. */
export const EXAM_WIDE=20;
/** Most grading Bots the list keeps (the gateway reads at most as many). */
export const GRADERS_MAX=50;
/** A DS Bot id as Muse labels a call with it (`x-muse-bot-id`, services/muse-accounts/credit-labels.mjs). */
export const BOT_ID=/^[A-Za-z0-9_.:-]{1,64}$/;

const HEADS={learn:'这部剧在做对照考试，考完再开放。',exam:'这部剧是对照考试的考题，考完再开放。'};
const TAILS={script:'现在请只根据成片来写。',video:'成片也别找，现在请只根据给你的底子来写。',footage:'成片、切片和评论也别找，现在请只根据给你的剧本来写。'};
/**
 * What Muse is told instead of a held script's text.
 * @param {'learn'|'exam'} category Entry category.
 * @param {'script'|'video'|'footage'} hide What the entry hides.
 * @returns {string} One sentence.
 */
export const examNote=(category,hide)=>HEADS[category]+TAILS[hide];

const MARKS_MAX=20;
const SHELL_ID=/^[A-Za-z0-9_-]{1,64}$/,WORK_ID=/^[a-z][a-z_]{0,31}:[A-Za-z0-9_-]{1,64}$/,SCRIPT_ID=/^(?:剧本|#)?(\d{1,12})$/,CONTROL=/[\x00-\x1f\x7f]/;
const fail=(message,status)=>Object.assign(Error(message),{status});
const text=value=>typeof value==='string'?value.normalize('NFKC'):'';
// Several values in one form field: ids apart by spaces or commas, names one per line, since a title may hold commas
// (「狂龙出狱，医武通天」, whose full-width comma NFKC makes a plain one).
const idsOf=value=>text(value).split(/[\s,、;]+/).filter(Boolean);
const namesOf=value=>text(value).split(/[\r\n]+/).map(item=>item.trim()).filter(Boolean);
const unique=list=>[...new Set(list)].sort();

/**
 * Create the list's tables; a table from the first list (12-03, one drama per entry) becomes 学习 entries that hide the script,
 * and a table whose `hide` check predates `footage` is copied into one that takes it, rows and ids unchanged.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @returns {void}
 */
export function examsSchema(db){
 db.exec('CREATE TABLE IF NOT EXISTS exam_graders(bot TEXT PRIMARY KEY,note TEXT,added_by TEXT NOT NULL,added_at INTEGER NOT NULL)');
 const create=`CREATE TABLE IF NOT EXISTS exam_dramas(id INTEGER PRIMARY KEY,category TEXT NOT NULL CHECK(category IN ('learn','exam')),
  hide TEXT NOT NULL CHECK(hide IN ('script','video','footage')),title TEXT,hold_json TEXT NOT NULL,give_json TEXT NOT NULL,note TEXT,
  added_by TEXT NOT NULL,added_at INTEGER NOT NULL,opened_by TEXT,opened_at INTEGER)`;
 const columns=new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all('exam_dramas').map(row=>row.name));
 if(!columns.size||columns.has('category'))db.exec(create);
 // The first list (one drama per entry by 剧壳 id, name or work id): each entry becomes a 学习 entry that hides the script.
 else transaction(db,()=>{
  const old=db.prepare('SELECT * FROM exam_dramas ORDER BY id').all();
  db.exec('DROP TABLE exam_dramas');db.exec(create);
  const insert=db.prepare(`INSERT INTO exam_dramas(id,category,hide,title,hold_json,give_json,note,added_by,added_at) VALUES(?,'learn','script',?,?,?,?,?,?)`);
  for(const row of old){
   const name=row.title??row.drama_key;
   insert.run(row.id,name,JSON.stringify({shells:row.shell_id?[row.shell_id]:[],names:name?[name]:[],works:row.work_id?[row.work_id]:[]}),
    JSON.stringify({shells:[],scripts:[]}),row.note,row.added_by,row.added_at);
  }
 });
 // SQLite cannot change a check in place.
 if(!db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='exam_dramas'").get().sql.includes("'footage'"))transaction(db,()=>{
  db.exec('ALTER TABLE exam_dramas RENAME TO exam_dramas_before_footage');db.exec(create);
  const fields='id,category,hide,title,hold_json,give_json,note,added_by,added_at,opened_by,opened_at';
  db.exec(`INSERT INTO exam_dramas(${fields}) SELECT ${fields} FROM exam_dramas_before_footage`);
  db.exec('DROP TABLE exam_dramas_before_footage');
 });
}

/**
 * Every entry, oldest first.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @returns {Array<{id:number,category:'learn'|'exam',hide:'script'|'video'|'footage',title:string|null,hold:{shells:string[],names:string[],works:string[]},
 *  give:{shells:string[],scripts:number[]},note:string|null,addedBy:string,addedAt:number,openedBy:string|null,openedAt:number|null}>} Entries;
 *  `openedBy` and `openedAt` say who opened an entry and when: an administrator marking a 学习 entry handed in, or root's
 *  exam-open.mjs. A 学习 entry opened by a hand-in keeps them null.
 */
export function listExams(db){
 return db.prepare('SELECT * FROM exam_dramas ORDER BY id').all().map(row=>({id:row.id,category:row.category,hide:row.hide,title:row.title,
  hold:JSON.parse(row.hold_json),give:JSON.parse(row.give_json),note:row.note,addedBy:row.added_by,addedAt:row.added_at,openedBy:row.opened_by,openedAt:row.opened_at}));
}

/**
 * Add one drama family to the list. Only the owner and full administrators may; the change is logged.
 * @param {{state:import('node:sqlite').DatabaseSync,scope:object,me:{id:string},now:number}} ctx Request context.
 * @param {{category?:string,hide?:string,shells?:string,names?:string,works?:string,giveShells?:string,giveScripts?:string,note?:string,wide?:boolean}} input
 *  Form fields: `category` learn|exam and `hide` script|video|footage (both required); the 剧壳 ids, names and work ids
 *  (`platform:id`) of the family (at least one, at most 20 of each); the 剧壳 ids and library script ids it gives (at least
 *  one for `footage`, the drama's own script); why it is listed; and whether the person confirmed holding more than
 *  `EXAM_WIDE` scripts.
 * @returns {{entry:object,created:boolean,held:number}} The entry, false when the same entry was already listed, and how many
 *  library scripts it holds now.
 * @throws {Error} 403 `administrator_required`; 400 `invalid_category`, `invalid_hide`, `exam_marks_required`, `too_many_marks`,
 *  `invalid_shell_id`, `invalid_work_id`, `invalid_title`, `invalid_script_id`, `give_required`, `give_script_not_found`,
 *  `give_conflict` or `invalid_note`; 409 `exam_list_full`, or `exam_wide` with `held` and `base` (the script most of them were
 *  made from, with how many) when it would hold more than `EXAM_WIDE` unconfirmed; nothing is stored then.
 */
export function addExam(ctx,{category,hide,shells,names,works,giveShells,giveScripts,note,wide=false}={}){
 if(!manages(ctx.scope))throw fail('administrator_required',403);
 if(!EXAM_CATEGORIES.includes(category))throw fail('invalid_category',400);
 if(!EXAM_HIDES.includes(hide))throw fail('invalid_hide',400);
 const titles=namesOf(names),lists=[idsOf(shells),titles,idsOf(works),idsOf(giveShells),idsOf(giveScripts)];
 if(lists.some(list=>list.length>MARKS_MAX))throw fail('too_many_marks',400);
 const [holdShells,,holdWorks,givenShells,givenScripts]=lists;
 if(!holdShells.length&&!titles.length&&!holdWorks.length)throw fail('exam_marks_required',400);
 if([...holdShells,...givenShells].some(id=>!SHELL_ID.test(id)))throw fail('invalid_shell_id',400);
 if(holdWorks.some(id=>!WORK_ID.test(id)))throw fail('invalid_work_id',400);
 if(titles.some(title=>title.length>200||CONTROL.test(title)||!dramaKey(title)))throw fail('invalid_title',400);
 if(givenScripts.some(id=>!SCRIPT_ID.test(id)))throw fail('invalid_script_id',400);
 if(hide==='footage'&&!givenShells.length&&!givenScripts.length)throw fail('give_required',400);
 const why=text(note).trim()||null;
 if(why!==null&&(why.length>200||CONTROL.test(why)))throw fail('invalid_note',400);
 const hold={shells:unique(holdShells),names:[...new Map(titles.map(title=>[dramaKey(title),title])).values()].sort(),works:unique(holdWorks)};
 const give={shells:unique(givenShells),scripts:[...new Set(givenScripts.map(id=>Number(SCRIPT_ID.exec(id)[1])))].sort((a,b)=>a-b)};
 if(give.shells.some(id=>hold.shells.includes(id)))throw fail('give_conflict',400);
 return transaction(ctx.state,()=>{
  if(give.scripts.some(id=>!ctx.state.prepare('SELECT 1 FROM scripts WHERE id=?').get(id)))throw fail('give_script_not_found',400);
  const [holdJson,giveJson]=[JSON.stringify(hold),JSON.stringify(give)];
  const same=ctx.state.prepare('SELECT id FROM exam_dramas WHERE category=? AND hide=? AND hold_json=? AND give_json=?').get(category,hide,holdJson,giveJson);
  const heldBy=id=>examFamilies(ctx.state,{records:ctx.records?.()??null}).find(family=>family.entry.id===id).scripts;
  if(same)return {entry:listExams(ctx.state).find(row=>row.id===same.id),created:false,held:heldBy(same.id).size};
  if(ctx.state.prepare('SELECT count(*) total FROM exam_dramas').get().total>=EXAM_MAX)throw fail('exam_list_full',409);
  const {id}=ctx.state.prepare('INSERT INTO exam_dramas(category,hide,title,hold_json,give_json,note,added_by,added_at) VALUES(?,?,?,?,?,?,?,?) RETURNING id')
   .get(category,hide,titles[0]??null,holdJson,giveJson,why,ctx.me.id,ctx.now);
  const scripts=heldBy(id);
  if(scripts.size>EXAM_WIDE&&!wide){
   const base=ctx.state.prepare(`SELECT p.id,p.title,count(*) count FROM scripts s JOIN scripts p ON p.id=s.parent_id
    WHERE s.id IN (SELECT value FROM json_each(?)) GROUP BY p.id ORDER BY count DESC,p.id LIMIT 1`).get(JSON.stringify([...scripts]));
   throw Object.assign(fail('exam_wide',409),{held:scripts.size,base:base?{id:base.id,title:base.title,count:base.count}:null});
  }
  const entry=listExams(ctx.state).find(row=>row.id===id);
  recordChange(ctx.state,{at:ctx.now,actor:ctx.me.id,kind:'exam',subject:String(id),after:entry});
  return {entry,created:true,held:scripts.size};
 });
}

/**
 * Mark a 学习 entry handed in on the web: Muse reads its family again. Only the owner and full administrators may; the change
 * is logged.
 * @param {{state:import('node:sqlite').DatabaseSync,scope:object,me:{id:string},now:number}} ctx Request context.
 * @param {{id:number}} input Entry id.
 * @returns {{state:'opened'|'already'|'missing'}} Whether this call opened it.
 * @throws {Error} 403 `administrator_required`; 409 `exam_opened_by_root` for a 考题, which only `openExamAsRoot` opens.
 */
export function openExam(ctx,{id}){
 if(!manages(ctx.scope))throw fail('administrator_required',403);
 return openEntry(ctx.state,{id,actor:ctx.me.id,now:ctx.now,categories:['learn']});
}

/**
 * Open an entry of either category once its exam is over: Muse reads its family again, and the gateway's copy drops it at
 * the next write. Only root's exam-open.mjs calls it; no web route does and Muse has no ability for the list. The change is
 * logged under `actor`, and `opened_at` keeps when it opened.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{id:number,actor:string,now:number}} input Entry id, the name written as who opened it, and the time.
 * @returns {{state:'opened'|'already'|'missing'}} Whether this call opened it; `already` for an entry an earlier call or an
 *  administrator opened.
 */
export function openExamAsRoot(db,{id,actor,now}){
 return openEntry(db,{id,actor,now,categories:EXAM_CATEGORIES});
}

function openEntry(db,{id,actor,now,categories}){
 if(!Number.isSafeInteger(id)||id<1)return {state:'missing'};
 return transaction(db,()=>{
  const entry=listExams(db).find(row=>row.id===id);
  if(!entry)return {state:'missing'};
  if(!categories.includes(entry.category))throw fail('exam_opened_by_root',409);
  if(entry.openedAt!==null)return {state:'already'};
  db.prepare('UPDATE exam_dramas SET opened_by=?,opened_at=? WHERE id=?').run(actor,now,id);
  recordChange(db,{at:now,actor,kind:'exam',subject:String(id),before:entry,after:listExams(db).find(row=>row.id===id)});
  return {state:'opened'};
 });
}

/**
 * The grading Bots, oldest first.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @returns {Array<{bot:string,note:string|null,addedBy:string,addedAt:number}>} DS Bot id, why it is listed, who added it and when.
 */
export function listGraders(db){
 return db.prepare('SELECT * FROM exam_graders ORDER BY added_at,bot').all().map(row=>({bot:row.bot,note:row.note,addedBy:row.added_by,addedAt:row.added_at}));
}

/**
 * List one grading Bot. Only the owner and full administrators may; the change is logged.
 * @param {{state:import('node:sqlite').DatabaseSync,scope:object,me:{id:string},now:number}} ctx Request context.
 * @param {{bot?:string,note?:string}} input Form fields: the DS Bot id and why it is listed.
 * @returns {{grader:ReturnType<typeof listGraders>[number],created:boolean}} The grading Bot, and false when it was already listed.
 * @throws {Error} 403 `administrator_required`; 400 `invalid_bot_id` or `invalid_note`; 409 `graders_full`.
 */
export function addGrader(ctx,{bot,note}={}){
 if(!manages(ctx.scope))throw fail('administrator_required',403);
 const id=text(bot).trim(),why=text(note).trim()||null;
 if(!BOT_ID.test(id))throw fail('invalid_bot_id',400);
 if(why!==null&&(why.length>200||CONTROL.test(why)))throw fail('invalid_note',400);
 return transaction(ctx.state,()=>{
  const listed=listGraders(ctx.state),found=listed.find(row=>row.bot===id);
  if(found)return {grader:found,created:false};
  if(listed.length>=GRADERS_MAX)throw fail('graders_full',409);
  ctx.state.prepare('INSERT INTO exam_graders(bot,note,added_by,added_at) VALUES(?,?,?,?)').run(id,why,ctx.me.id,ctx.now);
  const grader=listGraders(ctx.state).find(row=>row.bot===id);
  recordChange(ctx.state,{at:ctx.now,actor:ctx.me.id,kind:'exam',subject:'grader:'+id,after:grader});
  return {grader,created:true};
 });
}

/**
 * Take one grading Bot off the list, so the list holds its calls like any other. Only the owner and full administrators
 * may; the change is logged.
 * @param {{state:import('node:sqlite').DatabaseSync,scope:object,me:{id:string},now:number}} ctx Request context.
 * @param {{bot?:string}} input The DS Bot id.
 * @returns {{removed:boolean}} False when it was not listed.
 * @throws {Error} 403 `administrator_required`.
 */
export function removeGrader(ctx,{bot}={}){
 if(!manages(ctx.scope))throw fail('administrator_required',403);
 const id=text(bot).trim();
 return transaction(ctx.state,()=>{
  const found=listGraders(ctx.state).find(row=>row.bot===id);
  if(!found)return {removed:false};
  ctx.state.prepare('DELETE FROM exam_graders WHERE bot=?').run(id);
  recordChange(ctx.state,{at:ctx.now,actor:ctx.me.id,kind:'exam',subject:'grader:'+id,before:found});
  return {removed:true};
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

/**
 * A script's own marks: the 剧壳 id of an import, the names it goes by (an official script also by its 剧目 and 上线剧名),
 * and the work id of the drama it is a copy of. A script made from another carries its source's work id, which says
 * nothing about the script itself, so it brings none.
 * @param {{script_key:string,title:string,kind:string|null,work_id:string|null,drama_key:string|null,origin_json:string|null,
 *  parent_id:number|null,drama_work_id:string|null}} row A `scripts` row with its `script_origin` work id.
 * @returns {{shell:string|null,names:string[],works:string[]}} Its 剧壳 id, drama keys and work ids.
 */
export function marksOf(row){
 let origin={};
 try{origin=JSON.parse(row.origin_json??'{}')??{};}catch{/* an unreadable origin only loses its extra names */}
 const official=row.kind==='shell'||row.kind==='jubian',made=row.parent_id!==null||MADE_FROM_KINDS.includes(row.kind);
 const shell=row.script_key.startsWith('shell:')?row.script_key.slice(6):typeof origin.shellId==='string'?origin.shellId:null;
 const names=[row.drama_key,dramaKey(row.title),...official?[dramaKey(origin.originalTitle),dramaKey(origin.onlineTitle)]:[]].filter(Boolean);
 return {shell,names:[...new Set(names)],works:made?[]:[row.work_id,row.drama_work_id].filter(Boolean)};
}

// 剧目 and 上线剧名 of one drama in the spend table (the export database's copy of the gateway's), each leading to the other.
function spendNames(records){
 const other=new Map();
 if(!records?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='drama_spend'").get())return other;
 for(const row of records.prepare('SELECT drama_title,online_title FROM drama_spend').all()){
  const [drama,online]=[dramaKey(row.drama_title),dramaKey(row.online_title)];
  if(!drama||!online||drama===online)continue;
  other.set(drama,[...other.get(drama)??[],online]);other.set(online,[...other.get(online)??[],drama]);
 }
 return other;
}

/**
 * Every entry with its family as the library stands now.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{records?:import('node:sqlite').DatabaseSync|null}} [sources] The export database, for the spend table's 剧目 and 上线剧名.
 * @returns {Array<{entry:ReturnType<typeof listExams>[number],note:string,scripts:Set<number>,shells:Set<string>,names:Set<string>,
 *  works:Set<string>,given:Set<number>,open:null|{by:string,at:number}|{by:'hand-in',script:number,version:number}}>} Per entry:
 *  the scripts it holds, the 剧壳 ids and drama keys the gateway holds for it, the work ids it reaches, the scripts it gives
 *  (by script id or 剧壳 id), and why it is open: who opened it and when (an administrator marking a 学习 entry handed in, or
 *  root's exam-open.mjs), or for a 学习 entry the final script that opened it and its version, the one to grade (a final
 *  script takes no more versions until a person withdraws its 定稿).
 */
export function examFamilies(db,{records=null}={}){
 const entries=listExams(db);
 if(!entries.length)return [];
 const rows=db.prepare(`SELECT s.id,s.script_key,s.title,s.kind,s.status,s.current_version,s.work_id,s.drama_key,s.origin_json,s.parent_id,o.drama_work_id
  FROM scripts s LEFT JOIN script_origin o ON o.script_id=s.id`).all().map(row=>({...row,marks:marksOf(row)}));
 const byId=new Map(rows.map(row=>[row.id,row])),index={shell:new Map(),name:new Map(),work:new Map()},children=new Map();
 const file=(map,key,id)=>map.set(key,[...map.get(key)??[],id]);
 for(const row of rows){
  if(row.marks.shell!==null)file(index.shell,row.marks.shell,row.id);
  for(const name of row.marks.names)file(index.name,name,row.id);
  for(const work of row.marks.works)file(index.work,work,row.id);
  if(row.parent_id!==null)file(children,row.parent_id,row.id);
 }
 const other=spendNames(records);
 const handedIn=new Map(db.prepare("SELECT script_id id,max(submitted_at) at FROM script_versions WHERE source='muse' GROUP BY script_id").all().map(row=>[row.id,row.at]));
 return entries.map(entry=>{
  const given=new Set(rows.filter(row=>entry.give.scripts.includes(row.id)||(row.marks.shell!==null&&entry.give.shells.includes(row.marks.shell))).map(row=>row.id));
  const scripts=new Set(),shells=new Set(),names=new Set(),works=new Set(),queue=[];
  const hold=id=>{
   if(scripts.has(id)||given.has(id))return;
   scripts.add(id);
   const row=byId.get(id);
   if(row.marks.shell!==null)queue.push(['shell',row.marks.shell]);
   for(const name of row.marks.names)queue.push(['name',name]);
   for(const work of row.marks.works)queue.push(['work',work]);
   // What was made from it, and the other scripts made from what it was made from.
   for(const child of children.get(id)??[])queue.push(['script',child]);
   if(row.parent_id!==null)for(const sibling of children.get(row.parent_id)??[])queue.push(['script',sibling]);
  };
  for(const shell of entry.hold.shells)queue.push(['shell',shell]);
  for(const name of entry.hold.names)queue.push(['name',dramaKey(name)]);
  for(const work of entry.hold.works)queue.push(['work',work]);
  const seen=new Set();
  while(queue.length){
   const [kind,value]=queue.pop();
   if(kind==='script'){hold(value);continue;}
   if(seen.has(kind+'\n'+value))continue;
   seen.add(kind+'\n'+value);
   if(kind==='shell')shells.add(value);
   if(kind==='work')works.add(value);
   if(kind==='name'){names.add(value);for(const name of other.get(value)??[])queue.push(['name',name]);}
   for(const id of index[kind].get(value)??[])hold(id);
  }
  // The gateway never holds a given script's 剧壳 id or names.
  for(const id of given){const {marks}=byId.get(id);if(marks.shell!==null)shells.delete(marks.shell);for(const name of marks.names)names.delete(name);}
  let open=null;
  if(entry.openedAt!==null)open={by:entry.openedBy,at:entry.openedAt};
  else if(entry.category==='learn'){
   const madeFromGiven=[...given].flatMap(id=>children.get(id)??[]);
   const done=[...scripts,...madeFromGiven].find(id=>byId.get(id).status==='final'&&(handedIn.get(id)??-Infinity)>entry.addedAt);
   if(done!==undefined)open={by:'hand-in',script:done,version:byId.get(done).current_version};
  }
  return {entry,note:examNote(entry.category,entry.hide),scripts,shells,names,works,given,open};
 });
}

/**
 * What the list holds now: per library script and per 剧壳 mark, the sentence Muse is told. An open entry holds nothing.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{records?:import('node:sqlite').DatabaseSync|null}} [sources] The export database (see `examFamilies`).
 * @returns {{scripts:Map<number,string>,groups:Map<string,{shells:Set<string>,names:Set<string>}>}|null} Held script ids, and the
 *  gateway's 剧壳 ids and drama keys by sentence; null when nothing is held.
 */
export function examHolds(db,sources){
 const scripts=new Map(),groups=new Map();
 for(const family of examFamilies(db,sources)){
  if(family.open!==null)continue;
  for(const id of family.scripts)if(!scripts.has(id))scripts.set(id,family.note);
  const group=groups.get(family.note)??{shells:new Set(),names:new Set()};
  for(const shell of family.shells)group.shells.add(shell);
  for(const name of family.names)group.names.add(name);
  groups.set(family.note,group);
 }
 return groups.size?{scripts,groups}:null;
}

/**
 * The sentence Muse is told for a held script, or null; computed once for the request. Every account is kept alike; a call
 * labelled with a grading Bot on the list is held nothing.
 * @param {{state:import('node:sqlite').DatabaseSync,records?:()=>import('node:sqlite').DatabaseSync,bot?:string|null}} ctx Request
 *  context, with the DS Bot id the call is labelled with.
 * @returns {(id:number)=>string|null} Sentence by script id.
 */
export function heldFor(ctx){
 const holds=holdsFor(ctx);
 return id=>holds?.scripts.get(id)??null;
}

function holdsFor(ctx){
 if(ctx.bot&&listGraders(ctx.state).some(row=>row.bot===ctx.bot))return null;
 return listExams(ctx.state).length?examHolds(ctx.state,{records:ctx.records?.()??null}):null;
}

// A name is matched inside a page's text the way `dramaKey` writes it: NFKC, no spaces, punctuation or symbols, lower case.
const folded=value=>String(value??'').normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'').toLowerCase();
/** Shortest held name looked for inside a page's text; a one-character name would hold almost every page. */
export const PAGE_NAME_MIN=2;

/**
 * The sentence Muse is told for a markdown knowledge page that reaches a held family, or null. A page is held when its
 * frontmatter `scripts` names a held library script or its `shells` a held 剧壳, or when its title, summary, text or
 * frontmatter `dramas` contains a held name or 「剧壳-<held id>」. Every account is kept alike; a call labelled with a
 * grading Bot on the list is held nothing.
 * @param {{state:import('node:sqlite').DatabaseSync,records?:()=>import('node:sqlite').DatabaseSync,bot?:string|null}} ctx Request context.
 * @returns {(page:{title:string,summary:string|null,body:string,scripts:ReadonlyArray<string>,shells:ReadonlyArray<string>,dramas?:ReadonlyArray<string>})=>string|null} Sentence by page.
 */
export function pageHeldFor(ctx){
 const holds=holdsFor(ctx);
 if(!holds)return ()=>null;
 const groups=[...holds.groups].map(([note,group])=>({note,shells:group.shells,names:[...group.names].filter(name=>name.length>=PAGE_NAME_MIN)}));
 return page=>{
  for(const id of page.scripts){const note=/^\d{1,12}$/.test(id)?holds.scripts.get(Number(id)):undefined;if(note)return note;}
  const text=folded([page.title,page.summary??'',page.body,...page.dramas??[]].join('\n'));
  for(const group of groups){
   if(page.shells.some(shell=>group.shells.has(shell)))return group.note;
   // 「剧壳-625」 in the text, as the cloud names a fetched 剧壳 script, folds to 剧壳625.
   if(group.names.some(name=>text.includes(name))||[...group.shells].some(shell=>text.includes(folded('剧壳'+shell))))return group.note;
  }
  return null;
 };
}

/**
 * The document the gateway's 剧壳 connector reads (`parseExamList` in services/muse-accounts/exam-list.mjs).
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{records?:import('node:sqlite').DatabaseSync|null,now:number}} input The export database (see `examFamilies`) and the time.
 * @returns {{version:1,generated_at:number,holds:Array<{note:string,shells:string[],names:string[]}>,grader_bots?:string[]}} Document;
 *  `grader_bots` only when grading Bots are listed.
 */
export function examDocument(db,{records=null,now}){
 const holds=examHolds(db,{records}),graders=listGraders(db).map(row=>row.bot);
 return {version:1,generated_at:now,holds:[...holds?.groups??[]].map(([note,group])=>({note,shells:[...group.shells].filter(id=>SHELL_ID.test(id)).sort(),names:[...group.names].sort()}))
  .filter(group=>group.shells.length||group.names.length).sort((a,b)=>a.note.localeCompare(b.note)),...graders.length?{grader_bots:graders}:{}};
}

/**
 * Write the gateway's copy of the list now.
 * @param {{config:{examFile:string|null},state:import('node:sqlite').DatabaseSync,records?:()=>import('node:sqlite').DatabaseSync,now:number}} deps
 *  Configuration, state, the export database when there is one, and the time.
 * @returns {boolean} False when no exam file is configured.
 */
export function writeExamFile({config,state,records,now}){
 if(!config.examFile)return false;
 const copy=listExams(state).length?records?.()??null:null;
 writeAtomic(config.examFile,JSON.stringify(examDocument(state,{records:copy,now})));
 return true;
}
