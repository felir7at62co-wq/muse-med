/**
 * 选题数据包 (换梗方案 §5 第 1 项): once a day the console gathers what a selection Bot and a lead need to pick the day's
 * dramas and books into one candidate list per line, kept in the state database and shown as the 「候选」 view of the task
 * table; Muse reads it through the `tasks.candidates` ability.
 *
 * - A 线 (自制剧): Hongguo dramas from the data station's 爆款选片 board, with 收藏, the Douyin topic's views, 下沉 score,
 *   completion, whether it adapts a Fanqie novel (those belong to B 线) and the program's unmet conditions.
 * - B 线 (番茄小说): Fanqie books on the station's boards, with word count, serial status and 在读人数.
 * - C 线 (换梗): library scripts that can serve as a base (正版 or a transcription), with the original drama's spend and
 *   heat; a base reworked in the last 30 days is left out.
 *
 * Every row says whether the library already has a script of that drama, and an A 线 row also says whether a candidate of
 * it was started on any kept list with its task still live. A 线 lists dramas nobody has made yet first: such a made drama
 * goes after every other drama of its 剧种 (or of its line when the station has no marks) before the per-line cut (`perLine`).
 * What is made is read again every time a list is read (`candidatesOf`), not only when it was built at 08:30: the library, the
 * task table and 转写生产 (`production-folders.mjs`, when `MUSE_CONSOLE_PRODUCTION_ROOT` is set) are checked at that moment,
 * each A 线 row says which (`made`: 已入库, 转写中 or 已开工), and the made ones are placed after the others again. Spend is the gateway's per-drama total (the
 * export database's copy of `drama_spend`, with the day it runs through); per-day spend (网关线) is a slot until that line
 * delivers it. 抖音日增 and 在涨 come from the station's daily topic reading (`/api/douyin-topic/latest`, 视频线 第 7 项);
 * a station without it falls back to the difference between two days' readings when the station read the topic again. A missing input is named in `gaps` rather
 * than shown as zero.
 *
 * When the console writes the gateway's exam file (`MUSE_CONSOLE_EXAM_FILE`), the 对照考试名单's families that still hold
 * (every entry not yet open; exams.mjs) leave all three lines before each is cut, and leave the kept
 * lists too, whose lines are numbered again: nothing in a list says a drama was left out.
 */
import {transaction} from './state.mjs';
import {dramaKey} from './scripts.mjs';
import {guessSegment,formOf} from './segments.mjs';
import {audienceName} from './script-origins.mjs';
import {examFamilies,listExams} from './exams.mjs';

/** The three lines, in the order the page shows them. */
export const LINES=Object.freeze({A:'A 线 · 自制剧',B:'B 线 · 番茄小说',C:'C 线 · 换梗'});
/** Days of lists kept. */
export const KEEP_DAYS=30;
const BASE_KINDS=['shell','jubian','transcribe'];
const REWORK_MS=30*86_400_000;

/**
 * Create the candidate tables.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @returns {void}
 */
export function candidatesSchema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS candidate_days(day TEXT PRIMARY KEY,built_at INTEGER NOT NULL,gaps_json TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS candidates(day TEXT NOT NULL,line TEXT NOT NULL,key TEXT NOT NULL,position INTEGER NOT NULL,title TEXT NOT NULL,data_json TEXT NOT NULL,
   taken_by TEXT,taken_at INTEGER,task_id INTEGER,PRIMARY KEY(day,key));`);
}

// 形态 from a drama's platform tags; null when they do not say.
const formFields=tags=>{const found=formOf(tags);return {form:found?.form??null,form_note:found?.note??null};};
/** The 剧种 the data station's selection marks rank A 线 by, in the order the page shows them (换梗方案 第 8 项). */
export const GENRES=Object.freeze(['真人','漫剧','AI']);
/**
 * The data station's 主编选题 marks of one evaluation (`evaluation.marks`, live on the data station since 2026-11-30), checked field by field;
 * an older evaluation has none.
 * @param {unknown} marks The station's marks.
 * @returns {{line:'A'|'B',genre:string|null,isNew:boolean,firstSeenAt:string|null,douyinGain:number|null,douyinOverLine:boolean,douyinRising:boolean,collectionAdjusted:number|null,modern:boolean|null,score:number|null}|null} Marks, or null.
 */
export function marksOf(marks){
 if(!marks||typeof marks!=='object'||Array.isArray(marks))return null;
 return {line:marks.line==='B'?'B':'A',genre:GENRES.includes(marks.genre)?marks.genre:null,isNew:marks.isNew===true,firstSeenAt:typeof marks.firstSeenAt==='string'?marks.firstSeenAt.slice(0,40):null,
  douyinGain:num(marks.douyinGain),douyinOverLine:marks.douyinOverLine===true,douyinRising:marks.douyinRising===true,collectionAdjusted:num(marks.collectionAdjusted),
  modern:typeof marks.modern==='boolean'?marks.modern:null,score:num(marks.score)};
}
// A drama's 剧种: the station's mark, else its own platform tags (AI 仿真人 is AI).
const genreOf=data=>data.marks?.genre??(data.form==='AI 仿真人'?'AI':data.form)??null;
/** Beijing date of a time. */
export const dayOf=ms=>new Date(ms+8*3_600_000).toISOString().slice(0,10);
const num=value=>Number.isFinite(value)?value:null;
const norm=title=>dramaKey(title)??'';

/**
 * The library's script of a drama, by work id first and then by title; an official (剧壳, 剧变) one wins over a transcription.
 * @param {{id:number,title:string,kind:string,status:string,work_id:string|null,drama_title?:string|null,drama_work_id?:string|null}[]} library Library rows.
 * @returns {(workId:string|null,title:string|null)=>{id:number,title:string,kind:string,status:string,segment:string|null,segmentBy:'system'|'person'|null}|null} Lookup.
 */
export function libraryIndex(library){
 const rank=kind=>BASE_KINDS.indexOf(kind)===-1?9:BASE_KINDS.indexOf(kind);
 const byWork=new Map(),byTitle=new Map();
 const keep=(map,key,row)=>{if(!key)return;const had=map.get(key);if(!had||rank(row.kind)<rank(had.kind))map.set(key,row);};
 for(const row of library){
  const shown={id:row.id,title:row.title,kind:row.kind,status:row.status,segment:row.segment??null,segmentBy:row.segmentBy??null};
  keep(byWork,row.work_id,shown);keep(byWork,row.drama_work_id,shown);
  keep(byTitle,norm(row.title),shown);keep(byTitle,norm(row.drama_title),shown);
 }
 return (workId,title)=>(workId&&byWork.get(workId))||byTitle.get(norm(title))||null;
}

/**
 * The dramas in 转写生产 as one lookup: by the platform's work number first, so a folder renamed after the drama's first
 * transcription still matches, and then by title.
 * @param {{title:string,workId:string}[]} folders The folders (`createProductionFolders().list()`).
 * @returns {(workId:string|null|undefined,title:string|null|undefined)=>{title:string,workId:string}|null} Lookup; the work number is the part of a station id (`hongguo:7301928`) after the colon.
 */
export function producingIndex(folders){
 const byWork=new Map(),byTitle=new Map();
 for(const folder of folders){
  const key=norm(folder.title);
  byWork.set(folder.workId,folder);
  if(key&&!byTitle.has(key))byTitle.set(key,folder);
 }
 return (workId,title)=>{
  const number=typeof workId==='string'?workId.split(':').pop():'';
  return (number&&byWork.get(number))||byTitle.get(norm(title))||null;
 };
}

/**
 * What says a drama is already made, the strongest first.
 * @param {{base?:object|null,producing?:object|null,started?:object|null,taken?:object|null}} row A candidate row's own fields.
 * @returns {'已入库'|'转写中'|'已开工'|null} 已入库 when the library has a script of it, 转写中 when it is in 转写生产, 已开工 when a candidate of it was started and its task is live; null when nothing says so.
 */
export const madeOf=row=>row.base?'已入库':row.producing?'转写中':row.started||row.taken?'已开工':null;

// A row `buildCandidates` sends to B 线 (the station's mark, or a confirmed Fanqie IP) and lists last.
const sentToB=data=>data.marks?.line==='B'||data.fanqieIp==='confirmed';

/**
 * A 线 rows with the made ones after the rest of their group, in the order they were stored: the group is the 剧种 when the
 * rows carry the station's marks (each 剧种 is cut on its own), and the line otherwise; rows sent to B 线 stay at the end.
 * @param {{made:string|null,dramaGenre?:string|null,marks?:object|null,fanqieIp?:string,position:number}[]} rows A 线 rows in stored order.
 * @returns {object[]} The rows, numbered again from 1 in the new order.
 */
function madeLast(rows){
 const marked=rows.some(row=>row.marks),groups=new Map();
 for(const row of rows){
  const key=sentToB(row)?'B':'A'+(marked?'|'+(row.dramaGenre??''):'');
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(row);
 }
 return [...groups.values()].flatMap(group=>[...group.filter(row=>!row.made),...group.filter(row=>row.made)]).map((row,index)=>({...row,position:index+1}));
}

/**
 * The 对照考试名单's families that still hold (every entry not yet open) as one check for candidate rows:
 * a row is held when its library script, or the library's script of its drama, is one a family holds, when a family reaches
 * its data station work id, or when a family holds its title's drama key.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{records?:import('node:sqlite').DatabaseSync|null}} [sources] The export database, for the spend table's other names.
 * @returns {((row:{title:string,data:{scriptId?:number,base?:{id:number}|null,workId?:string}})=>boolean)|null} True for a held row; null when nothing holds.
 */
export function examSkip(db,sources){
 const scripts=new Set(),works=new Set(),names=new Set();
 for(const family of examFamilies(db,sources)){
  if(family.open!==null)continue;
  for(const id of family.scripts)scripts.add(id);
  for(const work of family.works)works.add(work);
  for(const name of family.names)names.add(name);
 }
 if(!scripts.size&&!works.size&&!names.size)return null;
 return ({title,data})=>scripts.has(data.scriptId)||scripts.has(data.base?.id)||works.has(data.workId)||names.has(norm(title));
}

/**
 * A candidate's 受众 (受众画像库 第 4 节), as the 受众 text itself (owner 11-30: no 甲乙丙): the first 受众 a person or Muse
 * wrote on the library's script of the drama wins; otherwise the system guesses a group's name from the drama's title and
 * platform tags, falling back to the library's own guess; otherwise 未定.
 * @param {ReturnType<import('./segments.mjs').loadSegments>|null} segments Audience groups; null leaves every row 未定.
 * @param {{title:string,tags:string[],category?:string|null,platform:string,observedAt?:string|null,base?:{id:number,segment:string|null,segmentBy:string|null}|null}} drama What the row knows.
 * @returns {{audience_segment:string,audience_source:'system'|'person',audience_evidence:{kind:string,value:string,source:string,observedAt:string|null}[]}} Fields of the row; `audience_segment` is the 受众 text or 未定.
 */
export function audienceOf(segments,{title,tags,category=null,platform,observedAt=null,base=null}){
 const undecided=segments?.undecided??'未定';
 const named=base?.segment?audienceName(segments,base.segment):null;
 const library=named?{kind:'管理台受众',value:named,source:'剧本库 #'+base.id,observedAt:null}:null;
 if(named&&base.segmentBy==='person')return {audience_segment:named,audience_source:'person',audience_evidence:[library]};
 const guess=segments?guessSegment(segments,{title,tags,category}):null;
 if(guess)return {audience_segment:audienceName(segments,guess.segment),audience_source:'system',audience_evidence:[{kind:'平台标签',value:guess.words.join('、'),source:platform,observedAt},...library?[library]:[]]};
 if(library)return {audience_segment:named,audience_source:'system',audience_evidence:[library]};
 return {audience_segment:undecided,audience_source:'system',audience_evidence:[]};
}

/**
 * Build one day's candidate lists from what the sources answered. Pure: the same inputs give the same rows.
 * @param {{hits:object[]|null,books:object[]|null,library:object[],spend:Map<string,{fen:number,through:string|null}>|null,douyin:Map<string,{hashtagId:string,views:number|null,delta:number|null,date:string}>|null,previous:Map<string,object>,started?:Map<string,{by:string,at:number,task:number}>,producing?:((workId:string,title:string)=>object|null)|null,skip?:((row:object)=>boolean)|null,now:number,segments?:object|null,perLine:number}} input
 *   `hits` the 爆款选片 board's items (null when the station did not answer), `books` Fanqie board rows `{position,work}`,
 *   `library` script rows with their origin, `spend` a drama's total spend by `dramaKey` of its title (`spendMap`), `douyin` the daily curve's
 *   latest point by work id, `previous` the last list's rows by key (for 抖音日增 before the curve exists), `started` the
 *   candidates started on kept lists by key (`startedOf`), `producing` the lookup of dramas in 转写生产 (`producingIndex`; none when the folder is not set), `skip` the held rows of the 对照考试名单 (`examSkip`), which
 *   leave their line before it is cut, `segments` the
 *   audience groups (segments.mjs) every row is placed in, `perLine` the rows kept per line and per 剧种 in A 线. `spend_split` (the share of spend by channel) stays null until
 *   per-channel spend reaches the export database.
 * @returns {{rows:{line:string,key:string,title:string,data:object}[],gaps:string[]}} Rows in each line's order, and what was missing.
 */
export function buildCandidates({hits,books,library,spend,douyin,previous=new Map(),started=new Map(),producing=null,skip=null,now,segments=null,perLine}){
 if(!Number.isSafeInteger(perLine)||perLine<1)throw TypeError('perLine must be a positive whole number');
 const gaps=[],base=libraryIndex(library),rows=[];
 if(!hits)gaps.push('hits');
 if(!books)gaps.push('books');
 if(!spend)gaps.push('spend');
 if(!douyin)gaps.push('douyin');
 const spendOf=title=>spend?.get(norm(title))??null;
 // A 线: the selection program's dramas, those nobody has made first, then qualified, Douyin growth and 收藏.
 const dramas=[];
 for(const item of hits??[]){
  const work=item?.work,evaluation=item?.evaluation;
  if(!work?.id||!work.title)continue;
  const check=evaluation?.douyin??null,key='A:'+work.id,before=previous.get(key)?.data?.douyin;
  const curve=douyin?.get(work.id)??null;
  const hashtagId=curve?.hashtagId??check?.hashtagId??null;
  const comparable=!douyin&&before&&!before.curve&&check?.hashtagId&&before.hashtagId===check.hashtagId
   &&check.checkedAt&&before.checkedAt&&before.checkedAt!==check.checkedAt&&num(check.viewCount)!==null&&num(before.views)!==null;
  const delta=curve?num(curve.delta):comparable?check.viewCount-before.views:null;
  const ip=evaluation?.ip?.level??'none';
  const drama={line:'A',key,title:work.title,data:{workId:work.id,url:work.sourceUrl??null,board:work.board??null,tags:(work.tags??[]).slice(0,8),episodes:num(work.episodeCount),
   collection:num(evaluation?.collection?.value),completion:evaluation?.completion??null,sink:num(evaluation?.sink?.score),directions:(evaluation?.sink?.directions??[]).slice(0,4),
   qualified:!!evaluation?.qualified,unmet:(evaluation?.unmet??[]).slice(0,6),fanqieIp:ip,
   douyin:check||curve?{state:check?.state??'pass',hashtagId,topic:hashtagId===(check?.hashtagId??null)?check?.topicName??null:null,
    views:curve?num(curve.views):num(check?.viewCount),delta,checkedAt:check?.checkedAt??null,curve:!!curve,rising:!!curve?.rising}:null,
   spend:spendOf(work.title),job:item.job?.state??null,base:base(work.id,work.title),started:started.get(key)??null,producing:producing?.(work.id,work.title)??null,
   ...audienceOf(segments,{title:work.title,tags:work.tags??[],platform:'红果',observedAt:work.observedAt??null,base:base(work.id,work.title)}),
   spend_split:null,spend_split_note:'消耗数据里没有',...formFields(work.tags??[]),marks:marksOf(evaluation?.marks)}};
  if(!skip?.(drama))dramas.push(drama);
 }
 for(const drama of dramas)drama.data.dramaGenre=genreOf(drama.data);
 const older=(a,b)=>b.data.qualified-a.data.qualified||(b.data.douyin?.delta??-1)-(a.data.douyin?.delta??-1)||(b.data.collection??-1)-(a.data.collection??-1)||a.title.localeCompare(b.title);
 const toB=drama=>sentToB(drama.data);
 const made=drama=>madeOf(drama.data)?1:0;
 if(dramas.some(drama=>drama.data.marks)){
  // With the station's marks (换梗方案 第 8 项): each 剧种 on its own by the station's score, never compared across 剧种,
  // up to perLine each, made dramas after the rest of their 剧种; a confirmed Fanqie IP goes to B 线 and is listed after them.
  const rank=genre=>{const at=GENRES.indexOf(genre);return at>=0?at:GENRES.length;};
  const ranked=dramas.filter(drama=>!toB(drama)).sort((a,b)=>rank(a.data.dramaGenre)-rank(b.data.dramaGenre)||made(a)-made(b)||(b.data.marks?.score??-1)-(a.data.marks?.score??-1)||older(a,b));
  const taken=new Map();
  rows.push(...ranked.filter(drama=>{const count=taken.get(drama.data.dramaGenre)??0;taken.set(drama.data.dramaGenre,count+1);return count<perLine;}),...dramas.filter(toB).sort(older).slice(0,10));
 }else rows.push(...dramas.sort((a,b)=>toB(a)-toB(b)||made(a)-made(b)||older(a,b)).slice(0,perLine));
 // B 线: books on any Fanqie board, once each, by 在读人数.
 const seen=new Map();
 for(const item of books??[]){
  const work=item?.work;
  if(!work?.id||!work.title)continue;
  const readers=num(work.metrics?.find(metric=>metric.key==='currentReaders')?.value);
  const had=seen.get(work.id);
  if(had){had.data.boards.push(work.board);continue;}
  seen.set(work.id,{line:'B',key:'B:'+work.id,title:work.title,data:{workId:work.id,url:work.sourceUrl??null,boards:[work.board],category:work.category??null,tags:(work.tags??[]).slice(0,8),
   words:num(work.wordCount),serial:work.serialStatus??null,readers,rank:num(item.position),
   readersDelta:(()=>{const before=previous.get('B:'+work.id)?.data?.readers;return readers!==null&&num(before)!==null?readers-before:null;})(),
   base:base(work.id,work.title),
   ...audienceOf(segments,{title:work.title,tags:[...(work.tags??[]),work.board].filter(Boolean),category:work.category??null,platform:'番茄',observedAt:work.observedAt??null,base:base(work.id,work.title)}),
   spend_split:null,spend_split_note:'消耗数据里没有',form:null,form_note:null}});
 }
 rows.push(...[...seen.values()].filter(book=>!skip?.(book)).sort((a,b)=>(b.data.readers??-1)-(a.data.readers??-1)||a.title.localeCompare(b.title)).slice(0,perLine));
 // C 线: bases in the library, by the original drama's spend, then heat; one reworked in the last 30 days waits.
 const bases=library.filter(row=>BASE_KINDS.includes(row.kind)&&!row.archived&&!(row.lastChildAt&&now-row.lastChildAt<REWORK_MS)).map(row=>{
  const total=spendOf(row.drama_title??row.title);
  return {line:'C',key:'C:'+row.id,title:row.title,data:{scriptId:row.id,kind:row.kind,status:row.status,episodes:num(row.episodes),platform:row.drama_platform??row.platform??null,
   genre:row.genre??[],audience:row.audience??[],spend:total??(num(row.spend_fen)!==null?{fen:row.spend_fen,through:row.spend_through??null}:null),heat:num(row.heat),lastChildAt:row.lastChildAt??null,
   ...audienceOf(segments,{title:[row.title,row.drama_title].filter(Boolean).join(' '),tags:[...(row.genre??[]),...(row.audience??[])],platform:'剧本库',base:{id:row.id,segment:row.segment??null,segmentBy:row.segmentBy??null}}),
   spend_split:null,spend_split_note:'消耗数据里没有',form:null,form_note:null}};
 }).filter(row=>(row.data.spend||row.data.heat)&&!skip?.(row));
 bases.sort((a,b)=>(b.data.spend?.fen??-1)-(a.data.spend?.fen??-1)||(a.data.heat??1e9)-(b.data.heat??1e9)||a.data.scriptId-b.data.scriptId);
 rows.push(...bases.slice(0,perLine));
 return {rows,gaps};
}

/**
 * Replace one day's lists, keeping who already started which candidate, and drop lists older than KEEP_DAYS.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{day:string,rows:{line:string,key:string,title:string,data:object}[],gaps:string[],now:number,skip?:((row:object)=>boolean)|null}} input
 *  Beijing date, rows, gaps, time, and the held rows of the 对照考试名单 (`examSkip`), which also leave the kept lists.
 * @returns {number} Rows stored.
 */
export function saveCandidates(db,{day,rows,gaps,now,skip=null}){
 return transaction(db,()=>{
  const taken=new Map(db.prepare('SELECT key,taken_by,taken_at,task_id FROM candidates WHERE day=? AND taken_at IS NOT NULL').all(day).map(row=>[row.key,row]));
  db.prepare('DELETE FROM candidates WHERE day=?').run(day);
  const add=db.prepare('INSERT INTO candidates(day,line,key,position,title,data_json,taken_by,taken_at,task_id) VALUES(?,?,?,?,?,?,?,?,?)');
  const positions={};
  for(const row of rows){
   positions[row.line]=(positions[row.line]??0)+1;
   const had=taken.get(row.key);
   add.run(day,row.line,row.key,positions[row.line],row.title.slice(0,200),JSON.stringify(row.data),had?.taken_by??null,had?.taken_at??null,had?.task_id??null);
  }
  db.prepare('INSERT INTO candidate_days(day,built_at,gaps_json) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET built_at=excluded.built_at,gaps_json=excluded.gaps_json').run(day,now,JSON.stringify(gaps));
  if(skip)dropHeld(db,day,skip);
  const oldest=dayOf(now-KEEP_DAYS*86_400_000);
  db.prepare('DELETE FROM candidates WHERE day<?').run(oldest);
  db.prepare('DELETE FROM candidate_days WHERE day<?').run(oldest);
  return rows.length;
 });
}

// The kept lists of other days lose their held rows, and a line that lost one is numbered again from 1.
function dropHeld(db,day,skip){
 const stored=db.prepare('SELECT day,line,key,title,data_json FROM candidates WHERE day<>? ORDER BY day,line,position').all(day);
 const gone=new Set(stored.filter(row=>skip({title:row.title,data:JSON.parse(row.data_json)})));
 if(!gone.size)return;
 const drop=db.prepare('DELETE FROM candidates WHERE day=? AND key=?'),number=db.prepare('UPDATE candidates SET position=? WHERE day=? AND key=?');
 for(const row of gone)drop.run(row.day,row.key);
 const touched=new Set([...gone].map(row=>row.day+'\n'+row.line)),counts=new Map();
 for(const row of stored){
  const group=row.day+'\n'+row.line;
  if(gone.has(row)||!touched.has(group))continue;
  counts.set(group,(counts.get(group)??0)+1);
  number.run(counts.get(group),row.day,row.key);
 }
}

// Keep the last task link so undoing a deletion restores the mark while that task is still the linked one.
const candidatesWithTask=`SELECT candidates.*,tasks.id AS active_task FROM candidates
 LEFT JOIN tasks ON tasks.id=candidates.task_id AND tasks.deleted_at IS NULL`;
const takenOf=row=>row.active_task===null||row.taken_at===null?null:{by:row.taken_by,at:row.taken_at,task:row.active_task};

/**
 * Candidates started on any kept list (the last KEEP_DAYS days) whose task is still live, by key; the latest start wins.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @returns {Map<string,{by:string,at:number,task:number}>} Who started each, when, and its task.
 */
export function startedOf(db){
 return new Map(db.prepare(candidatesWithTask+' WHERE candidates.taken_at IS NOT NULL AND tasks.id IS NOT NULL ORDER BY candidates.taken_at').all()
  .map(row=>[row.key,takenOf(row)]));
}

/**
 * The newest list on or before a day. What is made is read again now (`freshen`), so a drama that reached the library, a
 * task or 转写生产 after the 08:30 build is marked and placed after the others.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{day?:string,line?:string,category?:string,production?:{list:()=>{title:string,workId:string}[]}|null}} [query] Beijing date (default the newest list), one line, one 风格 (`manju`, `ai`, `real`, or `unset` for the rows with none; `categoryOfCandidate`), and the 转写生产 reader: left out keeps what the build stored in each row's `producing`, `null` (no folder set up) clears it and adds `production` to the gaps of a list that has A 线.
 * @returns {{day:string|null,builtAt:number|null,gaps:string[],days:string[],lines:Record<string,{position:number,key:string,title:string,taken:{by:string,at:number,task:number|null}|null,made?:string|null,[field:string]:unknown}[]>}} The list.
 */
export function candidatesOf(db,{day,line,category,production}={}){
 const days=db.prepare('SELECT day FROM candidate_days ORDER BY day DESC LIMIT 14').all().map(row=>row.day);
 const chosen=day?db.prepare('SELECT day,built_at,gaps_json FROM candidate_days WHERE day<=? ORDER BY day DESC LIMIT 1').get(day):db.prepare('SELECT day,built_at,gaps_json FROM candidate_days ORDER BY day DESC LIMIT 1').get();
 const lines=Object.fromEntries(Object.keys(LINES).filter(id=>!line||id===line).map(id=>[id,[]]));
 if(!chosen)return {day:null,builtAt:null,gaps:[],days,lines};
 for(const row of db.prepare(candidatesWithTask+' WHERE day=? ORDER BY line,position').all(chosen.day)){
  if(!lines[row.line])continue;
  lines[row.line].push({position:row.position,key:row.key,title:row.title,...JSON.parse(row.data_json),taken:takenOf(row)});
 }
 freshen(db,lines,production);
 if(category)for(const id of Object.keys(lines))lines[id]=lines[id].filter(row=>{const own=categoryOfCandidate(db,row,id);return category==='unset'?own===null:own===category;});
 const gaps=JSON.parse(chosen.gaps_json);
 return {day:chosen.day,builtAt:chosen.built_at,gaps:production===null&&lines.A&&!gaps.includes('production')?[...gaps,'production']:gaps,days,lines};
}

// What is made, read again when a list is read: the library's script of the drama, the started candidates whose task is live
// (a row's own start is `taken`, not `started`), and the dramas in 转写生产. Only A 线 rows get 转写生产 and are placed again.
function freshen(db,lines,production){
 if(!lines.A?.length&&!lines.B?.length)return;
 const base=libraryIndex(libraryRows(db)),started=startedOf(db),folders=production?producingIndex(production.list()):null;
 for(const row of [...lines.A??[],...lines.B??[]]){
  row.base=base(row.workId,row.title);
  if(row.key.startsWith('A:')){
   const live=started.get(row.key)??null;
   row.started=live&&row.taken&&live.task===row.taken.task&&live.at===row.taken.at?null:live;
   row.producing=production===undefined?row.producing??null:folders?folders(row.workId,row.title):null;
  }
  row.made=madeOf(row);
 }
 if(lines.A)lines.A=madeLast(lines.A);
}

// 风格 (owner 12-07) of a candidate row, in the data board's 大类 ids: A 线's 剧种 (the station's mark, else the 形态 its tags say), a library
// script's own 风格 on C 线, and none for a novel on B 线 or a row nothing places.
const GENRE_CATEGORY={'真人':'real','漫剧':'manju','AI':'ai'};
/**
 * The 风格 of one candidate row.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{dramaGenre?:string|null,scriptId?:number}} row The row.
 * @param {string} line `A`, `B` or `C`.
 * @returns {'manju'|'ai'|'real'|null} The 大类, or null.
 */
export function categoryOfCandidate(db,row,line){
 if(line==='A')return GENRE_CATEGORY[row.dramaGenre]??null;
 if(line!=='C'||!Number.isSafeInteger(row.scriptId))return null;
 try{return db.prepare("SELECT value FROM script_tags WHERE script_id=? AND kind='category'").get(row.scriptId)?.value??null;}catch{return null;}
}

/**
 * Read a candidate that has no active task. Recheck when recording the start.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{day:string,key:string}} input The list's day and the candidate.
 * @returns {{title:string,line:string,data:object}} The candidate. Throws 404 if missing or 409 if it already has a live task.
 */
export function candidateForStart(db,{day,key}){
 const row=db.prepare(candidatesWithTask+' WHERE day=? AND key=?').get(day,key);
 if(!row)throw Object.assign(Error('not_found'),{code:'not_found',status:404});
 const taken=takenOf(row);
 if(taken)throw Object.assign(Error('taken'),{code:'conflict',status:409,taken:{by:taken.by,task:taken.task}});
 return {title:row.title,line:row.line,data:JSON.parse(row.data_json)};
}

/**
 * Link a candidate to its newly created task, inside the transaction that creates the task.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{day:string,key:string,actor:string,task:number,now:number}} input The list's day, the candidate, who, the new task row.
 * @returns {{title:string,line:string,data:object}} The candidate. Throws as in candidateForStart.
 */
export function takeCandidate(db,{day,key,actor,task,now}){
 const candidate=candidateForStart(db,{day,key});
 db.prepare('UPDATE candidates SET taken_by=?,taken_at=?,task_id=? WHERE day=? AND key=?').run(actor,now,task,day,key);
 return candidate;
}

/**
 * Read the library rows the C line and every base lookup need.
 * @param {import('node:sqlite').DatabaseSync} db Console state database (scripts and origins).
 * @param {{heat?:Map<string,number>}} [options] Rank by work id or title on today's Hongguo board.
 * @returns {object[]} Rows for `buildCandidates`.
 */
export function libraryRows(db,{heat=new Map()}={}){
 // A script's first 受众 stands for its group (`segment`), with whether the system guessed it.
 const tags=new Map();
 for(const row of db.prepare("SELECT script_id,kind,value,by FROM script_tags WHERE kind IN ('genre','audience') ORDER BY at,rowid").all()){
  const entry=tags.get(row.script_id)??{genre:[],audience:[],segment:null,segmentBy:null};
  entry[row.kind].push(row.value);
  if(row.kind==='audience'&&entry.segment===null){entry.segment=row.value;entry.segmentBy=row.by==='system'?'system':'person';}
  tags.set(row.script_id,entry);
 }
 const shelved=new Set(db.prepare('SELECT drama FROM script_dramas WHERE archived_at IS NOT NULL').all().map(row=>row.drama));
 return db.prepare(`SELECT s.id,s.title,s.kind,s.status,s.work_id,s.platform,s.episodes,s.drama_key,o.drama_title,o.drama_work_id,o.drama_platform,o.spend_fen,o.spend_through,
  (SELECT MAX(c.created_at) FROM scripts c WHERE c.parent_id=s.id) last_child_at FROM scripts s LEFT JOIN script_origin o ON o.script_id=s.id`).all()
  .map(row=>({...row,lastChildAt:row.last_child_at,archived:shelved.has(row.drama_key?'drama:'+row.drama_key:'script:'+row.id),heat:heat.get(row.drama_work_id??row.work_id)??heat.get(row.title)??null,...(tags.get(row.id)??{genre:[],audience:[],segment:null,segmentBy:null})}));
}

/**
 * Each drama's total spend from the export database's copy of the gateway's `drama_spend`, by `dramaKey` of its 剧目 and of
 * its 上线剧名 (a 剧目 wins over another drama's 上线剧名).
 * @param {import('node:sqlite').DatabaseSync} records Export database.
 * @returns {Map<string,{fen:number,through:string|null}>|null} Spend by title key; null when the copy has no such table.
 */
export function spendMap(records){
 if(!records.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='drama_spend'").get())return null;
 const out=new Map(),online=new Map();
 for(const row of records.prepare('SELECT drama_title,online_title,spend_fen,spend_through FROM drama_spend').all()){
  const value={fen:Number(row.spend_fen),through:row.spend_through??null};
  const drama=dramaKey(row.drama_title),shown=dramaKey(row.online_title);
  if(drama&&!out.has(drama))out.set(drama,value);
  if(shown&&!online.has(shown))online.set(shown,value);
 }
 for(const [key,value] of online)if(!out.has(key))out.set(key,value);
 return out;
}

/** Who the console says it is when it reads the data station for the daily list (socket mode only). */
export const CANDIDATE_VIEWER=Object.freeze({account:'console-candidates',name:'选题数据包',username:'',role:'member'});
/** Rows read from each Fanqie board. */
const PER_BOARD=40;
const CLIP_READ_CONCURRENCY=6;

/**
 * Read the sources and store today's lists. Each source that fails is a gap; the list is still written.
 * @param {{state:import('node:sqlite').DatabaseSync,records:()=>import('node:sqlite').DatabaseSync,data:object|null,douyin?:(()=>Promise<Map<string,object>>)|null,production?:{list:()=>{title:string,workId:string}[]}|null,now:number,segments?:object|null,exams?:boolean,perLine:number}} input
 *   Stores, the data station reader (`createDataSource`; read on its socket as CANDIDATE_VIEWER), the Douyin daily curve
 *   reader once the station has one, the 转写生产 folder reader (`createProductionFolders`; none when `MUSE_CONSOLE_PRODUCTION_ROOT` is not set), the time, the audience groups, and whether the 对照考试名单 applies (true when the
 *   console writes the gateway's exam file), and rows per line (and per 剧种 in A 线; `candidatesPerLine` of config.mjs).
 * @returns {Promise<{day:string,rows:number,gaps:string[]}>} What was stored.
 */
export async function collectCandidates({state,records,data,douyin=null,production=null,now,segments=null,exams=false,perLine}){
 const viewer=CANDIDATE_VIEWER,day=dayOf(now);
 const quiet=async(code,read)=>{try{return await read();}catch(error){console.error(JSON.stringify({level:'warn',code,reason:String(error?.code??error?.message??'').slice(0,60)}));return null;}};
 const station=data?.socket?data:null;
 const hits=station?await quiet('candidates_hits_failed',async()=>{
  const items=[];
  for(let page=1;page<=3;page++){const answer=await station.hits(viewer,{filter:'all',page,limit:200});items.push(...answer.items);if(items.length>=answer.total||!answer.items.length)break;}
  return items;
 }):null;
 const books=station?await quiet('candidates_books_failed',async()=>{
  const directory=await station.boards(viewer,{platform:'fanqie'});
  const rows=[];
  for(const board of directory.boards){const answer=await station.boards(viewer,{platform:'fanqie',board,period:'day'});rows.push(...(answer.view?.items??[]).slice(0,PER_BOARD));}
  return rows;
 }):null;
 // Today's rank on the default Hongguo board, for the C line's heat.
 const heat=new Map();
 if(station)await quiet('candidates_heat_failed',async()=>{
  const answer=await station.boards(viewer,{platform:'hongguo',period:'day'});
  for(const item of answer.view?.items??[]){if(item.position===null)continue;heat.set(item.work.id,item.position);if(item.work.title&&!heat.has(item.work.title))heat.set(item.work.title,item.position);}
 });
 const spend=await quiet('candidates_spend_failed',async()=>spendMap(records()));
 // The station's own daily curve when it has one (视频线 第 7 项); a reader passed in otherwise.
 const daily=station?.douyinLatest?await quiet('candidates_douyin_failed',async()=>{
  const answer=await station.douyinLatest(viewer);
  return answer&&new Map(answer.items.map(item=>[item.workId,{hashtagId:item.hashtagId,views:item.viewCount,delta:item.gain,date:item.day,rising:!!item.rising}]));
 }):null;
 const curve=daily??(douyin?await quiet('candidates_douyin_failed',douyin):null);
 const last=state.prepare('SELECT day FROM candidate_days WHERE day<? ORDER BY day DESC LIMIT 1').get(day)?.day;
 const previous=new Map(last?state.prepare('SELECT key,data_json FROM candidates WHERE day=?').all(last).map(row=>[row.key,{data:JSON.parse(row.data_json)}]):[]);
 const skip=exams&&listExams(state).length?examSkip(state,{records:records()}):null;
 const built=buildCandidates({hits,books,library:libraryRows(state,{heat}),spend,douyin:curve,previous,started:startedOf(state),producing:production?producingIndex(production.list()):null,skip,now,segments,perLine});
 if(!station)built.gaps.unshift('station');
 if(station?.douyinClips){
  const dramas=built.rows.filter(row=>row.line==='A'&&typeof row.data.workId==='string');
  let clipReadFailed=false;
  for(let start=0;start<dramas.length;start+=CLIP_READ_CONCURRENCY){
   await Promise.all(dramas.slice(start,start+CLIP_READ_CONCURRENCY).map(async row=>{
    const result=await quiet('candidates_clips_failed',async()=>({
     answer:await station.douyinClips(viewer,{id:row.data.workId,readings:1,comments:200}),
    }));
    if(result===null){clipReadFailed=true;return;}
    const {answer}=result;
    if(!answer?.clips.length)return;
    row.data.clips={count:answer.clips.length,likes:answer.clips.reduce((sum,clip)=>sum+(Number.isFinite(clip.latest?.likes)?clip.latest.likes:0),0),comments:answer.comments.length,
     audience:answer.audience?{text:answer.audience.text.slice(0,300),stale:!!answer.audience.stale}:null};
   }));
  }
  if(clipReadFailed)built.gaps.push('douyin_clips');
 }
 saveCandidates(state,{day,rows:built.rows,gaps:built.gaps,now,skip});
 return {day,rows:built.rows.length,gaps:built.gaps};
}

/**
 * Whether the daily list is due: from 08:30 Beijing, once a day.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {number} now Time.
 * @returns {boolean} True when today's list has not been built and it is 08:30 or later in Beijing.
 */
export function candidatesDue(db,now){
 const clock=new Date(now+8*3_600_000);
 if(clock.getUTCHours()*60+clock.getUTCMinutes()<8*60+30)return false;
 return !db.prepare('SELECT 1 FROM candidate_days WHERE day=?').get(dayOf(now));
}
