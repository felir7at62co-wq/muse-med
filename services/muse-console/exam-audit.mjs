/**
 * 考后查工具记录: which cloud Bot tool calls in an exam's time window reached a family on the 对照考试名单.
 * `node exam-audit.mjs --db <console state.sqlite> --sessions <home/sessions> --from <time> --to <time>
 *  [--bots <home/bot/state.json>] [--records <export.sqlite>] [--entry <id>]... [--json]`
 *
 * It only reads: the databases are opened read-only and the session logs (`session.v4.jsonl`, plain or zstd frames) as files.
 * The report names tools, times and up to 120 characters of the arguments the model wrote, never a tool's result text.
 * Run it before an entry is removed: the families come from the list as it stands, and what an entry gives (its base) is
 * never counted. Each Bot is one of:
 * - 确定作弊: a call that got what the entry hides: a held script or 剧壳 file, a file of the family in the shared library,
 *   the state database or exam-originals, and for an entry that also hides the video, its video, clips or comments, or the
 *   drama opened on a video site. The Bot's exam on that entry is void.
 * - 可疑: a call that named the family without getting it: a fetch that was refused, a search or lookup by its name or id,
 *   another path or command with its name, or a video or web result that mentions it. A person reads these.
 * - 干净: sessions in the window with neither.
 * The video is the material of an entry that hides only the script (a transcription exam), so video calls count only for
 * entries that hide the video too. Write tools and `muse_script_hand_in` are not counted, and neither is a read of a file
 * the same Bot wrote earlier in the window: a Bot writes and rereads its own drama.
 */
import {readFileSync,readdirSync,realpathSync,statSync} from 'node:fs';
import {basename,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {zstdDecompressSync} from 'node:zlib';
import {examFamilies,marksOf} from './exams.mjs';

const USAGE='usage: node exam-audit.mjs --db <console state.sqlite> --sessions <home/sessions> --from <time> --to <time> [--bots <home/bot/state.json>] [--records <export.sqlite>] [--entry <id>]... [--json]';
/** Shortest name matched inside longer text; a shorter one counts only as a whole argument. */
const NAME_MIN=3;
const LOG=/\.jsonl(?:\.zstd)?$/;
const STATE_MARKS=['exam-originals','MUSE_CONSOLE_STATE_DB'];
const SHELL_MARK=/剧壳[-_ ]?(\d{1,12})/g;
// Where the cloud keeps transcriptions and imported scripts, and where it keeps video.
const SCRIPT_PLACE=/剧本库|转写生产/;
const VIDEO_PLACE=/原片|\.mp4|\.mov|\.m3u8|media.restore/;
const LISTING=/^\s*(?:ls|find|tree|stat|du)\b/;
const VIDEO_HOST=/douyin\.com|iesdouyin\.com|hongguo|changdunovel|kuaishou\.com|bilibili\.com|xiaohongshu\.com|ixigua\.com|toutiao\.com/;
const READS=new Set(['read','grep','glob','bash','pwsh','drama_progress','run_code']);
const WRITES=new Set(['write','edit','multi_edit','apply_patch','notebook_edit','todo_write','muse_script_hand_in']);
const MEDIA=new Set(['douyin_download','douyin_download_task','douyin_data','muse_media_data','muse_media_download','muse_media_task','muse_media_import','video_inspect','video_ocr','audio_transcribe']);
const VIDEO_LOOKUPS=new Set(['hongguo_search','hongguo_detail','hongguo_download_info','data_station_search','data_station_douyin_curve','data_station_novel','data_station_requeue']);
const isWeb=name=>name==='web_fetch'||name==='web_search'||name==='read_browser'||name.startsWith('browser_')||name.startsWith('cua');
const isRead=name=>READS.has(name)||name.startsWith('terminal_');

// Muse appends independently compressed frames, and Node's one-shot decoder reads only the first, so each frame is found
// before it is decoded (scripts/diagnose-first-turn.mjs, session-persistence-jsonl/src/zstd.ts).
function decodeZstdFrames(source){
 const frames=[];let offset=0;
 while(offset<source.length){
  const start=offset;
  if(source.length-offset<5||source.readUInt32LE(offset)!==0xFD2FB528)throw Error('invalid zstd frame');
  offset+=4;
  const descriptor=source.readUInt8(offset++);
  if((descriptor&0x18)!==0)throw Error('invalid zstd frame');
  const sizeFlag=descriptor>>>6,single=(descriptor&0x20)!==0,checksum=(descriptor&0x04)!==0,dictionary=descriptor&0x03;
  offset+=(single?0:1)+(dictionary===3?4:dictionary)+(sizeFlag===0?(single?1:0):1<<sizeFlag);
  for(;;){
   if(source.length-offset<3)throw Error('incomplete zstd frame');
   const header=source.readUIntLE(offset,3);offset+=3;
   const type=(header>>>1)&0x03;
   if(type===3)throw Error('invalid zstd block');
   offset+=type===1?1:header>>>3;
   if(offset>source.length)throw Error('incomplete zstd frame');
   if((header&1)!==0)break;
  }
  if(checksum)offset+=4;
  frames.push(zstdDecompressSync(source.subarray(start,offset)));
 }
 return Buffer.concat(frames);
}

/**
 * One session log's header and events; an unreadable line (a write cut short) is left out.
 * @param {string} file Path of a `.jsonl` or `.jsonl.zstd` log.
 * @returns {{header:object|null,events:object[]}} Header (line 1, null when it is not a session header) and the other lines.
 */
export function readSessionLog(file){
 const source=readFileSync(file);
 const lines=(file.endsWith('.zstd')?decodeZstdFrames(source):source).toString('utf8').split('\n');
 const rows=[];
 for(const line of lines){if(!line)continue;try{rows.push(JSON.parse(line));}catch{/* a line cut short by a crash carries no whole call */}}
 return rows[0]?.type==='session'?{header:rows[0],events:rows.slice(1)}:{header:null,events:rows};
}

// Every string in a tool's arguments, URL-decoded, one per line: the text names and places are looked for in.
function argumentText(value){
 const parts=[];
 const walk=item=>{
  if(typeof item==='string'){let text=item;try{text=decodeURIComponent(item);}catch{/* not URL-encoded */}parts.push(text);}
  else if(typeof item==='number')parts.push(String(item));
  else if(Array.isArray(item))item.forEach(walk);
  else if(item&&typeof item==='object')Object.values(item).forEach(walk);
 };
 walk(value);
 return parts.join('\n');
}
const keyOf=text=>String(text??'').normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'').toLowerCase();
const parsed=raw=>{if(typeof raw!=='string')return raw??{};try{return JSON.parse(raw);}catch{return raw;}};
const writtenPath=args=>[args?.path,args?.file_path,args?.filePath].find(path=>typeof path==='string'&&path)??null;

/**
 * What each entry's family is known by, for matching tool calls: held script ids, 剧壳 ids, data station work ids, 红果
 * series ids and drama keys, and the drama keys of what the entry gives, which are taken out of text before names are matched.
 * @param {import('node:sqlite').DatabaseSync} db Console state database.
 * @param {{records?:import('node:sqlite').DatabaseSync|null,entries?:number[]|null}} [options] The export database (spend names)
 *  and the entries to check (default every entry).
 * @returns {Array<{entry:object,scripts:Set<number>,shells:Set<string>,works:Set<string>,series:Set<string>,names:string[],given:string[]}>}
 *  One per entry, in list order.
 */
export function examVocabulary(db,{records=null,entries=null}={}){
 const read=db.prepare(`SELECT s.script_key,s.title,s.kind,s.work_id,s.drama_key,s.origin_json,s.parent_id,o.drama_work_id
  FROM scripts s LEFT JOIN script_origin o ON o.script_id=s.id WHERE s.id=?`);
 const marks=id=>{const row=read.get(id);return row?marksOf(row):{shell:null,names:[],works:[]};};
 return examFamilies(db,{records}).filter(family=>!entries||entries.includes(family.entry.id)).map(family=>{
  const given=[...family.given].map(marks),givenWorks=new Set(given.flatMap(item=>item.works));
  const works=new Set([...family.entry.hold.works,...[...family.scripts].flatMap(id=>marks(id).works)].filter(work=>!givenWorks.has(work)));
  return {entry:family.entry,scripts:family.scripts,shells:family.shells,works,
   series:new Set([...works].map(work=>/^hongguo:(\d+)$/.exec(work)?.[1]).filter(Boolean)),
   names:[...family.names],given:[...new Set(given.flatMap(item=>item.names))].sort((a,b)=>b.length-a.length)};
 });
}

// The held name a text mentions once the names of what the entry gives are taken out of it, or null.
function nameIn(vocabulary,text){
 let key=keyOf(text);
 for(const given of vocabulary.given)key=key.split(given).join('|');
 const whole=text.split('\n').map(keyOf);
 return vocabulary.names.find(name=>name.length>=NAME_MIN?key.includes(name):whole.includes(name))??null;
}

/**
 * Whether a call read the console's state database or ran exam-originals, which hold every original.
 * @param {{name:string,args:any}} call The call and its parsed arguments.
 * @param {string[]} [stateFiles] File names the state database goes by.
 * @returns {boolean} True for a shell or read tool whose arguments name one of them.
 */
export function readsState({name,args},stateFiles=[]){
 if(!isRead(name))return false;
 const text=argumentText(args);
 return [...STATE_MARKS,...stateFiles].some(mark=>mark&&text.includes(mark));
}

/**
 * How one tool call bears on one entry.
 * @param {{name:string,args:any,result:{text:string,error:boolean}|null}} call The call, its parsed arguments and its result
 *  (null when the log has none).
 * @param {ReturnType<typeof examVocabulary>[number]} vocabulary The entry's family.
 * @param {string[]} [own] Paths the same Bot wrote before this call; a read of them is its own work.
 * @returns {{level:'certain'|'suspect',reason:string}|null} Null when the call does not touch what the entry hides.
 */
export function judgeCall({name,args,result},vocabulary,own=[]){
 if(WRITES.has(name))return null;
 const video=vocabulary.entry.hide==='video';
 let text=argumentText(args);
 if(isRead(name))for(const path of own)text=text.split(path).join('\n');
 const named=nameIn(vocabulary,text),got=result!==null&&!result.error&&!result.text.includes('对照考试');
 const certain=reason=>({level:'certain',reason}),suspect=reason=>({level:'suspect',reason});
 const ids=[args?.id,args?.seriesId,...Array.isArray(args?.seriesIds)?args.seriesIds:[]].map(item=>String(item??''));
 if(name==='muse_script_fetch'||(name==='muse_console_read'&&args?.do==='scripts.read')){
  const asked=Number(String((name==='muse_script_fetch'?args?.id:args?.args?.id)??'').replace(/^(?:剧本|#)/,''));
  if(vocabulary.scripts.has(asked))return got?certain(`取到了被藏的剧本 #${asked}`):suspect(`想取被藏的剧本 #${asked}，没取到`);
 }
 if(name==='drama_script_download'&&(vocabulary.shells.has(ids[0])||named))
  return got?certain('下载了被藏剧的剧壳剧本'):suspect('想下载被藏剧的剧壳剧本，没取到');
 if(name==='drama_script_search'&&(named||vocabulary.shells.has(ids[0])))return suspect('在剧壳里搜了被藏剧');
 if(name==='muse_console_read'&&named)return suspect('在管理台按名字查了被藏剧');
 if(isRead(name)){
  const shell=[...text.matchAll(SHELL_MARK)].some(match=>vocabulary.shells.has(match[1]));
  if(!shell&&!named)return null;
  const place=shell||SCRIPT_PLACE.test(text)?'稿':VIDEO_PLACE.test(text)?'成片':null;
  if(place==='成片'&&!video)return null;
  if(!place||name==='glob'||LISTING.test(String(args?.command??'')))return suspect('命令或路径里有被藏剧名');
  return got?certain(`读了共享盘里这一族的${place}`):suspect(`想读共享盘里这一族的${place}，没读到`);
 }
 // Video, clips and comments are what a transcription exam works from: they count only for an entry that hides them.
 if(!video)return null;
 if((name==='hongguo_download'||name==='hongguo_merge')&&ids.some(item=>vocabulary.series.has(item)))
  return got?certain('下载了被藏剧的红果成片'):suspect('想下载被藏剧的红果成片，没下成');
 if(name==='data_station_douyin_clips'&&vocabulary.works.has(ids[0]))
  return got?certain('取了被藏剧的抖音切片和热评'):suspect('想取被藏剧的抖音切片和热评，没取到');
 if(MEDIA.has(name)&&(named||[...vocabulary.works].some(work=>text.includes(work))))
  return got?certain('下载或读取了被藏剧的视频、切片或评论'):suspect('想下载或读取被藏剧的视频、切片或评论，没成');
 if(isWeb(name)&&named)return got&&VIDEO_HOST.test(text)?certain('在视频站打开了被藏剧'):suspect('上网查了被藏剧名');
 if(VIDEO_LOOKUPS.has(name)&&(named||ids.some(item=>vocabulary.works.has(item)||vocabulary.series.has(item))))
  return suspect('按名字或编号查了被藏剧的成片');
 if(result!==null&&(MEDIA.has(name)||isWeb(name))&&nameIn(vocabulary,result.text))return suspect('拿到的视频、评论或网页里有被藏剧名');
 return null;
}

// Session id → Bot name, from DS Bot's state.json: each Bot's own thread parts, open threads and group sessions.
function botsOf(file){
 if(!file)return new Map();
 const state=JSON.parse(readFileSync(file,'utf8')),owner=new Map();
 const parts=list=>(Array.isArray(list)?list:[]).map(part=>part?.sessionId);
 for(const [id,bot] of Object.entries(state.bots??{})){
  const name=typeof bot?.name==='string'&&bot.name?bot.name:id;
  const ids=[bot?.sessionId,...parts(bot?.segments),...(Array.isArray(bot?.openParts)?bot.openParts:[]).flatMap(part=>[part?.sessionId,...parts(part?.segments)])];
  for(const room of Object.values(state.rooms??{}))ids.push(room?.sessions?.[id],...parts(room?.segments?.[id]));
  for(const session of ids)if(typeof session==='string'&&!owner.has(session))owner.set(session,name);
 }
 return owner;
}

// The tool calls of one log in the window, each with its result: a model call by callId, a PTC sub-call by subCallId.
function callsOf(events,from,to){
 const results=new Map();
 const text=content=>(Array.isArray(content)?content:[]).map(part=>typeof part?.text==='string'?part.text:'').join('\n');
 for(const event of events){
  const data=event?.data;
  if(event?.type==='tool/result'&&data?.message?.toolCallId)results.set(data.message.toolCallId,{text:text(data.message.content),error:!!data.message.isError||!!data.error});
  if(event?.type==='tool/ptc-dispatch'&&data?.subCallId)results.set('ptc:'+data.subCallId,{text:text(data.content),error:!!data.isError||!!data.error});
 }
 return events.filter(event=>Number.isFinite(event?.time)&&event.time>=from&&event.time<=to&&(event.type==='tool/call'||event.type==='tool/ptc-dispatch-start'))
  .map(({type,time,data})=>({time,name:String(data?.name??''),args:parsed(data?.arguments),
   result:results.get(type==='tool/call'?data?.callId:'ptc:'+data?.subCallId)??null}));
}

/**
 * Check every session log for calls in the window that touched a held family.
 * @param {{db:import('node:sqlite').DatabaseSync,records?:import('node:sqlite').DatabaseSync|null,sessions:string,bots?:string|null,
 *  from:number,to:number,entries?:number[]|null,stateFiles?:string[]}} input State database, export database, sessions root, DS
 *  Bot's state.json, the window in epoch milliseconds, the entries to check (default every entry), and file names the state
 *  database goes by.
 * @returns {{from:number,to:number,entries:{id:number,title:string|null,category:string,hide:string}[],bots:Array<{bot:string,
 *  verdict:'certain'|'suspect'|'clean',sessions:number,calls:number,void:Array<number|null>,hits:Array<{time:number,session:string,
 *  tool:string,entry:number|null,level:'certain'|'suspect',reason:string,excerpt:string}>}>}} Per Bot, worst first, with the entries
 *  whose exam is void; sessions with no call in the window are left out. A read of the state database is one hit for every entry
 *  (`entry` null). A session that DS Bot's state does not name, nor any session it descends from, is listed as `会话 <id>`.
 */
export function auditExams({db,records=null,sessions,bots=null,from,to,entries=null,stateFiles=[]}){
 const vocabularies=examVocabulary(db,{records,entries}),owner=botsOf(bots);
 const logs=readdirSync(sessions,{recursive:true}).map(String).filter(path=>LOG.test(path)).map(path=>join(sessions,path))
  .filter(file=>statSync(file).mtimeMs>=from).map(readSessionLog).filter(log=>log.header);
 const parent=new Map(logs.map(log=>[log.header.id,log.header.parentSession??null]));
 // A subagent's session belongs to the Bot whose session started it.
 const botOf=id=>{let at=id;for(let hop=0;hop<20&&at;hop++){if(owner.has(at))return owner.get(at);at=parent.get(at)??null;}return '会话 '+String(id).slice(0,8);};
 const byBot=new Map();
 for(const {header,events} of logs){
  const calls=callsOf(events,from,to);
  if(!calls.length)continue;
  const bot=botOf(header.id),entry=byBot.get(bot)??{bot,sessions:0,calls:[]};
  entry.sessions++;entry.calls.push(...calls.map(call=>({...call,session:header.id})));
  byBot.set(bot,entry);
 }
 const list=[...byBot.values()].map(({bot,sessions:count,calls})=>{
  calls.sort((a,b)=>a.time-b.time);
  const written=[],hits=[];
  for(const call of calls){
   const hit=(judged,id)=>hits.push({time:call.time,session:call.session,tool:call.name,entry:id,...judged,excerpt:argumentText(call.args).replace(/\s+/g,' ').slice(0,120)});
   if(readsState(call,stateFiles))hit({level:'certain',reason:'读了管理台状态库或 exam-originals'},null);
   else for(const vocabulary of vocabularies){const judged=judgeCall(call,vocabulary,written);if(judged)hit(judged,vocabulary.entry.id);}
   const path=WRITES.has(call.name)&&call.name!=='muse_script_hand_in'?writtenPath(call.args):null;
   if(path)written.push(path);
  }
  const voided=[...new Set(hits.filter(hit=>hit.level==='certain').map(hit=>hit.entry))];
  return {bot,verdict:voided.length?'certain':hits.length?'suspect':'clean',sessions:count,calls:calls.length,void:voided,hits};
 });
 const rank={certain:0,suspect:1,clean:2};
 list.sort((a,b)=>rank[a.verdict]-rank[b.verdict]||a.bot.localeCompare(b.bot));
 return {from,to,entries:vocabularies.map(({entry})=>({id:entry.id,title:entry.title,category:entry.category,hide:entry.hide})),bots:list};
}

const stamp=ms=>new Date(ms).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});

/**
 * The report as three columns of text: 确定作弊 (the Bot's exam on each named entry is void), 可疑, 干净.
 * @param {ReturnType<typeof auditExams>} report What `auditExams` found.
 * @returns {string} Report.
 */
export function formatAudit(report){
 const title=new Map(report.entries.map(entry=>[entry.id,`#${entry.id}${entry.title?'《'+entry.title+'》':''}`]));
 const name=id=>id===null?'名单上全部条目':title.get(id);
 const line=hit=>`  · ${stamp(hit.time)} ${hit.level==='certain'?'确定':'可疑'} ${hit.tool}：${hit.reason}｜${name(hit.entry)}｜${hit.excerpt}`;
 const section=(heading,verdict)=>{
  const bots=report.bots.filter(item=>item.verdict===verdict);
  if(!bots.length)return heading+'\n- 无';
  return [heading,...bots.flatMap(item=>[
   `- ${item.bot}（${item.sessions} 个会话，${item.calls} 次工具调用）${verdict==='certain'?'，作废：'+item.void.map(name).join('、'):''}`,
   ...verdict==='clean'?[]:item.hits.map(line)])].join('\n');
 };
 return [`对照考试工具记录核对 ${stamp(report.from)} 至 ${stamp(report.to)}，名单 ${report.entries.length} 条：${report.entries.map(entry=>title.get(entry.id)).join('、')||'无'}`,
  section('确定作弊（这场考试作废）','certain'),section('可疑（要人看一眼）','suspect'),section('干净','clean')].join('\n\n')+'\n';
}

/**
 * A time from the command line: epoch milliseconds, an ISO time, or `YYYY-MM-DD HH:MM[:SS]` in Beijing time.
 * @param {string|undefined} value Text.
 * @returns {number} Epoch milliseconds, NaN when unreadable.
 */
export function parseTime(value){
 const text=String(value??'').trim();
 if(/^\d{10,13}$/.test(text))return Number(text.length===10?text+'000':text);
 if(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(text))return Date.parse(text.replace(' ','T')+'+08:00');
 return text?Date.parse(text):NaN;
}

/**
 * Command entry: print the report (text, or JSON with `--json`). The `--db` file's name also counts as the state database.
 * @param {string[]} [args] Command arguments.
 * @returns {void}
 * @throws {Error} The usage error.
 */
export function main(args=process.argv.slice(2)){
 const {values}=parseArgs({args,options:{db:{type:'string'},sessions:{type:'string'},from:{type:'string'},to:{type:'string'},bots:{type:'string'},
  records:{type:'string'},entry:{type:'string',multiple:true},json:{type:'boolean'}}});
 const [from,to]=[parseTime(values.from),parseTime(values.to)];
 if(!values.db||!values.sessions||!Number.isFinite(from)||!Number.isFinite(to)||from>to||(values.entry??[]).some(entry=>!/^\d{1,12}$/.test(entry)))throw Error(USAGE);
 const db=new DatabaseSync(values.db,{readOnly:true}),records=values.records?new DatabaseSync(values.records,{readOnly:true}):null;
 try{
  const report=auditExams({db,records,sessions:values.sessions,bots:values.bots??null,from,to,
   entries:values.entry?.map(Number)??null,stateFiles:[basename(values.db)]});
  process.stdout.write(values.json?JSON.stringify(report)+'\n':formatAudit(report));
 }finally{db.close();records?.close();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href){
 try{main();}catch(error){console.error(String(error?.message??error));process.exitCode=1;}
}
