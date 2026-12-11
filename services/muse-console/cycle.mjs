/**
 * Background work of the console process:
 * - every minute, the stop list the gateway reads (always empty) and the reminder queue;
 * - at least every 10 minutes and after every role or organization change, the viewers file, the money-tree file and the
 *   对照考试名单 file the gateway reads, and the 考题 fingerprints the cloud Muse reads (the list also writes both at once when it
 *   changes, exams.mjs and exam-guard.mjs).
 * All files are written atomically. A failure is logged and retried on the next tick; it never stops the pages.
 */
import {statSync} from 'node:fs';
import {viewersDocument,writeAtomic} from './access.mjs';
import {moneyTreeDocument,assignmentsOf} from './money-tree.mjs';
import {writeExamFile} from './exams.mjs';
import {writeExamGuardFile} from './exam-guard.mjs';
import {effectivePeople} from './people.mjs';
import {clearMovedQuotas,stopListDocument,queueNoCardNotices} from './quota.mjs';
import {mediaWithoutCard} from './generations.mjs';
import {dayStart} from './export.mjs';
import {directory} from './views.mjs';
import {dramaKey,setOrigin,consoleEpisodes,recordFolderReview,renameDocumentTitle} from './scripts.mjs';
import {fillCategory,SYSTEM} from './script-origins.mjs';

/**
 * Groups and lead links from the stored organization copy and the assigned departments, with the groups, leads and
 * managers set on the 账号 page laid over them (people.mjs). Every reader of groups and of who leads whom goes through here.
 * @param {{org:{current():object|null},state:import('node:sqlite').DatabaseSync}} deps Organization store and state database.
 * @returns {ReturnType<typeof effectivePeople>} Groups (by the account each is named by) and lead links.
 */
export const currentPeople=({org,state})=>effectivePeople(org.current()??{members:[]},state);
/**
 * Lead links: each lead to the other people of the group they lead (`currentPeople(...).leads`). A group without a lead
 * gives nobody a lead link.
 * @param {{org:{current():object|null},state:import('node:sqlite').DatabaseSync}} deps Organization store and state database.
 * @returns {Map<string,Map<string,string>>} Lead to members.
 */
export const currentLeads=deps=>currentPeople(deps).leads;
/**
 * Everyone in each group, by the account the group is named by, the owner's left out: what a quota share is checked
 * against (a group without a lead keeps its shares).
 * @param {{org:{current():object|null},state:import('node:sqlite').DatabaseSync,owner:string}} deps Stores and the owner.
 * @returns {Map<string,Set<string>>} Group to its people.
 */
export const groupPeople=({org,state,owner})=>new Map([...currentPeople({org,state}).groups].filter(([id])=>id!==owner).map(([id,group])=>[id,new Set(group.people.keys())]));

/**
 * Write the viewers file now, after the money-tree, exam and fingerprint files; a failed one of those is logged and does
 * not stop the others. The exam files follow the library too: a script added since names more of a held drama.
 * @param {{config:object,org:object,state:import('node:sqlite').DatabaseSync,records?:()=>import('node:sqlite').DatabaseSync,now:number}} deps
 *  Configuration, stores and time; `records` (the export database) gives the exam file the spend table's 剧目 and 上线剧名.
 * @returns {boolean} False when no viewers file is configured.
 */
export function writeViewers({config,org,state,records,now}){
 try{writeMoneyTree({config,org,state,now});}catch(error){console.error(JSON.stringify({level:'error',code:'money_tree_write_failed',reason:String(error?.message??'').slice(0,60)}));}
 try{writeExamFile({config,state,records,now});}catch(error){console.error(JSON.stringify({level:'error',code:'exam_file_write_failed',reason:String(error?.message??'').slice(0,60)}));}
 try{writeExamGuardFile({config,state,records,now});}catch(error){console.error(JSON.stringify({level:'error',code:'exam_guard_write_failed',reason:String(error?.message??'').slice(0,60)}));}
 if(!config.viewersFile)return false;
 writeAtomic(config.viewersFile,JSON.stringify(viewersDocument({roles:config.roles,leads:currentLeads({org,state}),now,groups:groupPeople({org,state,owner:config.roles.owner})})));
 return true;
}

/**
 * Write the money-tree file now: groups by lead, first-level departments with their heads (money-tree.mjs) and display names.
 * Written on the viewers file's schedule (`writeViewers` calls it).
 * @param {{config:object,org:object,state:import('node:sqlite').DatabaseSync,now:number}} deps Configuration, stores and time.
 * @returns {boolean} False when no money-tree file is configured.
 */
export function writeMoneyTree({config,org,state,now}){
 if(!config.moneyTreeFile)return false;
 const document=moneyTreeDocument({people:currentPeople({org,state}),assignments:assignmentsOf(state),org:org.current(),owner:config.roles.owner,now});
 writeAtomic(config.moneyTreeFile,JSON.stringify(document));
 return true;
}

/**
 * One quota tick (owner 12-04: the one 额度 is the wallet, and only the gateway's ledger stops anyone): move the shares
 * of people who changed groups back, queue the no-card reminders, and write the stop list empty so a gateway that still
 * reads it finds a fresh file that stops nobody.
 * @param {{config:object,org:object,state:import('node:sqlite').DatabaseSync,records:import('node:sqlite').DatabaseSync,now:number}} deps Configuration, stores, data and time.
 * @returns {{queued:number}} Reminders queued.
 */
export function quotaTick({config,org,state,records,now}){
 const listed=new Set((org.current()?.members??[]).map(member=>member.id));
 if(listed.size){
  clearMovedQuotas(state,{groups:groupPeople({org,state,owner:config.roles.owner}),listed,now});
 }
 const names=directory(org.current()??{});
 const today={from:dayStart(now),to:now+1},daily=new Map();
 for(const [account,fen] of mediaWithoutCard(records,today))daily.set(account,(daily.get(account)??0)+fen);
 const queued=queueNoCardNotices(state,{daily,nameOf:names.nameOf,owner:config.roles.owner,link:config.publicOrigin+config.basePath+'/usage',now});
 if(config.stopListFile)writeAtomic(config.stopListFile,JSON.stringify(stopListDocument(now)));
 return {queued};
}

/**
 * Age of a file the gateway reads, for the server status page.
 * @param {string|null} path File path.
 * @param {number} now Current time.
 * @returns {{ageMs:number}|null} Age (infinite when configured but missing), or null when not configured.
 */
export function fileAge(path,now){
 if(!path)return null;
 try{return {ageMs:Math.max(0,now-statSync(path).mtimeMs)};}catch{return {ageMs:Number.POSITIVE_INFINITY};}
}

/**
 * Mirror a script folder library into the console's script store. A drama is re-read only when one of its files
 * changed since the last sync; unchanged content adds no version.
 * - The cloud workspace's library (default): each folder is one transcription, keyed by folder name.
 * - The import folder (`shell`): each folder is one official script, keyed by the `shellId` (剧壳 import) or `jubianId` (the
 *   gateway's 剧变 sync) in its `说明.json`; a folder without a valid `说明.json` is skipped until it has one.
 * Episodes a person or Muse changed in the console (web edits, Muse hand-ins) keep their console text over every folder
 * copy, and the folder's description changes neither a 定稿 made on the web nor the status of a script changed in the console.
 * @param {{state:import('node:sqlite').DatabaseSync,library:{list():object[],orders(folder:string):number[]|null,episodes(folder:string,from:number,count:number):object[]|null},addVersion:Function,shell?:boolean,now?:number}} deps State database, folder library, the store's version writer, which library this is and the time.
 * @returns {{read:number,versions:number}} Dramas re-read and new versions written.
 */
export function syncFolders({state,library,addVersion,shell=false,defaultCategory=null,now=Date.now()}){
 state.exec('CREATE TABLE IF NOT EXISTS folder_sync(folder TEXT PRIMARY KEY,mtime INTEGER NOT NULL)');
 let read=0,versions=0;
 for(const {folder,info,mtime} of library.list()){
  if(shell&&!info)continue;
  const syncKey=(shell?'shell/':'')+folder;
  // A script already 定稿 on the import alone gets who accepted it and where the README says so, whether or not its folder changed.
  if(!shell&&info?.review)recordFolderReview(state,{key:'folder:'+folder,review:info.review});
  // Likewise a script titled after its README's own heading takes the drama's name.
  if(!shell&&info?.title)renameDocumentTitle(state,{key:'folder:'+folder,title:info.title});
  const seen=state.prepare('SELECT mtime FROM folder_sync WHERE folder=?').get(syncKey)?.mtime;
  // Times are stored in whole milliseconds; compare the same way, or every folder is read again on every pass.
  if(seen!==undefined&&Number(seen)>=Math.floor(mtime))continue;
  const orders=library.orders(folder)??[],episodes=[];
  for(let at=0;at<orders.length;at+=20)episodes.push(...(library.episodes(folder,orders[at],20)??[]));
  read++;
  if(episodes.length){
   const jubian=shell&&info.source==='jubian',by=jubian?'剧变':'剧壳导入';
   const scriptKey=jubian?'jubian:'+info.jubianId:shell?'shell:'+info.shellId:'folder:'+folder;
   const existing=state.prepare('SELECT status FROM scripts WHERE script_key=?').get(scriptKey),known=!!existing;
   // A README folder is 定稿 on its acceptance record and 待查 without one when it is new to the library (owner 12-08); a script already there keeps its status, which a person may have taken back out.
   const kept=!shell&&info?.review!==undefined&&known&&existing.status!=='missing';
   const meta=jubian
    ?{title:info.title,platform:info.platform??undefined,workId:info.workId??undefined,status:'final',kind:'jubian',episodesTotal:info.episodesTotal??undefined,dramaKey:dramaKey(info.originalTitle??info.title),
     origin:{jubianId:info.jubianId,originalTitle:info.originalTitle,projects:info.projects,importedAt:info.importedAt,episodesSplit:info.episodesSplit,files:info.files}}
    :shell
    ?{title:info.title,platform:info.platform??undefined,workId:info.workId??undefined,status:'final',kind:'shell',episodesTotal:info.episodesTotal??undefined,dramaKey:dramaKey(info.originalTitle??info.title),
     origin:{shellId:info.shellId,originalTitle:info.originalTitle,onlineTitle:info.onlineTitle,spendYuan:info.spendYuan,spendThrough:info.spendThrough,importedAt:info.importedAt,episodesSplit:info.episodesSplit,files:info.files}}
    :{title:info?.title??folder,platform:info?.platform,workId:info?.workId,kind:'transcribe',status:kept?undefined:info?.status??'missing',episodesTotal:info?.episodesTotal,durationSeconds:info?.durationSeconds};
   const submittedAt=shell&&info.importedAt?Date.parse(info.importedAt):mtime;
   // A script a person or Muse changed in the console keeps their episodes over every folder copy, and its status: a
   // re-read never makes it 定稿 again.
   const copy=new Map(episodes.map(({order,title,content})=>[order,{order,title,content}])),changed=consoleEpisodes(state,scriptKey);
   for(const [order,episode] of changed)copy.set(order,episode);
   if(changed.size)meta.status=undefined;
   const result=addVersion(state,{scriptKey,meta,episodes:[...copy.values()],submittedBy:shell?by:info?.by,submittedAt,source:jubian?'jubian':shell?'shell':'folder',sourceRef:folder,keepFinal:true});
   if(result.created)versions++;
   // Where it came from: the drama named in the folder, the Bot that transcribed it, or the 剧壳 import with its spend.
   setOrigin(state,result.id,shell
    ?{drama_title:info.originalTitle??info.title,drama_platform:info.platform,drama_work_id:info.workId,made_by_bot:by,episodes_scope:'whole',
     spend_fen:typeof info.spendYuan==='number'?Math.round(info.spendYuan*100):null,spend_through:info.spendThrough,spend_fetched_at:info.importedAt?Date.parse(info.importedAt):null}
    :{drama_title:info?.title??folder,drama_platform:info?.platform??(info?.workId?.includes(':')?info.workId.split(':')[0]:null),drama_work_id:info?.workId,made_by_bot:info?.by,episodes_scope:'whole'},now);
   // 风格 (owner 12-07): the one the description names, by whoever wrote it, else the default for a script new to the library; only while nobody has set one.
   if(info?.category)fillCategory(state,{id:result.id,value:info.category,actor:(shell?by:info.by)||'folder',action:'folder',now});
   else if(!known&&defaultCategory)fillCategory(state,{id:result.id,value:defaultCategory,actor:SYSTEM,action:'default',now});
   // A person's 定稿 on the web stays whatever the folder's description says.
   state.prepare('UPDATE scripts SET status=CASE WHEN final_at IS NOT NULL THEN status ELSE COALESCE(?,status) END,platform=COALESCE(?,platform),work_id=COALESCE(?,work_id),episodes_total=COALESCE(?,episodes_total),duration_seconds=COALESCE(?,duration_seconds) WHERE script_key=?')
    .run(meta.status??null,meta.platform??null,meta.workId??null,meta.episodesTotal??null,meta.durationSeconds??null,scriptKey);
   // The version this import made final: kept when later versions come, so they show as after it.
   state.prepare("UPDATE scripts SET final_version=current_version WHERE script_key=? AND status='final' AND final_version IS NULL").run(scriptKey);
   if(!shell&&info?.review)recordFolderReview(state,{key:scriptKey,review:info.review});
  }
  state.prepare('INSERT INTO folder_sync(folder,mtime) VALUES(?,?) ON CONFLICT(folder) DO UPDATE SET mtime=excluded.mtime').run(syncKey,Math.floor(mtime));
 }
 return {read,versions};
}
