/**
 * 考完开放: root's command that opens 对照考试名单 entries once their exam is over (owner 12-04: each drama is examined once and
 * then opened), so Muse reads their families again and the gateway's 剧壳 connector follows.
 * `node exam-open.mjs --db <state.sqlite> [--records <export.sqlite>] [--exam-file <path>] [--guard-file <path>] [--actor <name>] (--entry <id>... | --list)`
 *
 * It opens entries of either category (`openExamAsRoot` in exams.mjs) and records the change under `--actor` (default
 * `exam-open`), with `opened_at`, so exam-audit.mjs still checks an entry's calls from its addition to its opening. Which
 * entries are over (every attempt scored, or the exam 7 days old) is the caller's decision (`exam_ops open`); this command
 * only opens what it is given. People open only 学习 entries, on the 对照考试 page; Muse has no ability for the list and a Bot
 * cannot write the console's state database, so a 考题 is opened by root alone.
 *
 * Run as root, it takes the owner and group of the state database before opening anything, so the database's journal files
 * and the exam file belong to the console, as when the console writes them. With `--exam-file` (the console's
 * `MUSE_CONSOLE_EXAM_FILE`) it then writes the gateway's copy, which the gateway reads within 30 seconds; without it the
 * console's next write, at most 10 minutes later, carries the change. `--exam-file` needs `--records` (the console's
 * `MUSE_CONSOLE_EXPORT_DB`): without the spend table's other names the copy would stop holding a drama still under exam
 * by its 上线剧名 until the console's next write. `--guard-file` (the console's `MUSE_CONSOLE_EXAM_GUARD_FILE`, also with
 * `--records`) writes the 考题 fingerprints the same way, so the knowledge base takes the opened exam's pages at once.
 *
 * Output is one JSON line: per entry its id, category, what it hides, the state (`opened`, `already`, `missing`, or `listed`
 * for `--list`), when it was added and opened and by whom, why it is open (`open` as `examFamilies` gives it, so a 学习 entry
 * opened by its hand-in shows the script and version though `openedAt` stays null), and its family's library scripts (count
 * and ascending ids); then whether the exam file and the fingerprint file were written. It never prints names, 剧壳 ids or
 * script text. Exit code 0 when every entry is open (`opened` or `already`); 1 when an entry is not on the list or the
 * command failed, with the reason on stderr; 2 on a usage error.
 */
import {realpathSync,statSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {examFamilies,openExamAsRoot,writeExamFile} from './exams.mjs';
import {writeExamGuardFile} from './exam-guard.mjs';

const USAGE='usage: node exam-open.mjs --db <state.sqlite> [--records <export.sqlite>] [--exam-file <path>, with --records] [--guard-file <path>, with --records] [--actor <name>] (--entry <id>... | --list)';
/** Who the change record names when `--actor` is not given. */
export const ACTOR='exam-open';
// A name such as `exam-open` or `root:exam_ops`.
const ACTOR_ID=/^[A-Za-z0-9_.:-]{1,64}$/;

// Root writes as the database's owner: a journal file or exam file root created would lock the console out of it.
function becomeOwnerOf(path){
 if(process.getuid?.()!==0)return;
 const {uid,gid}=statSync(path);
 process.setgroups([gid]);process.setgid(gid);process.setuid(uid);
}

/**
 * Open the given entries, or list every entry, and write the gateway's copy and the fingerprints.
 * @param {{db:import('node:sqlite').DatabaseSync,records?:import('node:sqlite').DatabaseSync|null,examFile?:string|null,guardFile?:string|null,
 *  actor?:string,entries?:number[]|null,now:number}} input State database, export database (spend names), the exam file, the
 *  fingerprint file, who opens, the entries to open (null lists every entry without opening any), and the time.
 * @returns {{entries:Array<{id:number,category:string,hide:string,state:'opened'|'already'|'missing'|'listed',addedAt:number|null,
 *  openedAt:number|null,openedBy:string|null,open:ReturnType<typeof examFamilies>[number]['open'],scripts:number|null,
 *  scriptIds:number[]|null}>,wroteFile:boolean,wroteGuard:boolean}} Per entry asked (or listed), what happened and its fields after; a missing entry
 *  has only its id and state. `wroteFile` and `wroteGuard` are false without that file or when nothing opened.
 */
export function openExams({db,records=null,examFile=null,guardFile=null,actor=ACTOR,entries=null,now}){
 const states=new Map((entries??[]).map(id=>[id,openExamAsRoot(db,{id,actor,now}).state]));
 const families=new Map(examFamilies(db,{records}).map(family=>[family.entry.id,family]));
 const rows=(entries??[...families.keys()]).map(id=>{
  const state=states.get(id)??'listed',family=families.get(id);
  if(!family)return {id,category:null,hide:null,state,addedAt:null,openedAt:null,openedBy:null,open:null,scripts:null,scriptIds:null};
  const {entry}=family;
  return {id,category:entry.category,hide:entry.hide,state,addedAt:entry.addedAt,openedAt:entry.openedAt,openedBy:entry.openedBy,open:family.open,
   scripts:family.scripts.size,scriptIds:[...family.scripts].sort((a,b)=>a-b)};
 });
 const opened=[...states.values()].includes('opened');
 const write=(file,config)=>opened&&file({config,state:db,records:()=>records,now});
 return {entries:rows,wroteFile:write(writeExamFile,{examFile}),wroteGuard:write(writeExamGuardFile,{examGuardFile:guardFile})};
}

/**
 * Command entry: print the result as one JSON line.
 * @param {string[]} [args] Command arguments.
 * @returns {number} Exit code: 0, or 1 when an entry asked for was missing (named on stderr).
 * @throws {Error} The usage error.
 */
export function main(args=process.argv.slice(2)){
 const {values}=parseArgs({args,options:{db:{type:'string'},records:{type:'string'},'exam-file':{type:'string'},actor:{type:'string'},
  'guard-file':{type:'string'},entry:{type:'string',multiple:true},list:{type:'boolean'}}});
 const asked=values.entry??[],actor=values.actor??ACTOR;
 if(!values.db||!ACTOR_ID.test(actor)||!values.list===!asked.length||asked.some(id=>!/^[1-9]\d{0,11}$/.test(id))
  ||['exam-file','guard-file'].some(name=>values[name]!==undefined&&(!values[name].startsWith('/')||!values.records)))throw Object.assign(Error(USAGE),{usage:true});
 becomeOwnerOf(values.db);
 const db=new DatabaseSync(values.db),records=values.records?new DatabaseSync(values.records,{readOnly:true}):null;
 try{
  db.exec('PRAGMA busy_timeout=5000');
  const result=openExams({db,records,examFile:values['exam-file']??null,guardFile:values['guard-file']??null,actor,
   entries:values.list?null:[...new Set(asked.map(Number))],now:Date.now()});
  process.stdout.write(JSON.stringify(result)+'\n');
  const missing=result.entries.filter(row=>row.state==='missing').map(row=>row.id);
  if(missing.length)process.stderr.write(`exam-open: not on the list: ${missing.join(', ')}\n`);
  return missing.length?1:0;
 }finally{db.close();records?.close();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href){
 try{process.exitCode=main();}catch(error){console.error(String(error?.message??error));process.exitCode=error?.usage?2:1;}
}
