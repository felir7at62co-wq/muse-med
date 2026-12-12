/**
 * Script library: the folder library written by transcription Bots (read-only) and the console's own versioned store.
 * All times are epoch milliseconds; text is UTF-8.
 */
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {lstatSync,readdirSync,readFileSync,openSync,readSync,closeSync} from 'node:fs';
import {join} from 'node:path';
import {transaction} from './state.mjs';
import {wordsOfEpisodes} from './words.mjs';
import {DEFAULT_CATEGORIES,categoryId} from './categories.mjs';

/** Chars per minute of video below which a script counts as thin (the standard is about 600). */
export const LOW_DENSITY=450;
const INFO_MAX=16*1024,EPISODE_MAX=200*1024,PAGE_MAX=20;

/**
 * Fields of `说明.json`, written by transcription Bots into `<剧名>/说明.json` (UTF-8 JSON object, at most 16 KB).
 * Unknown keys are ignored. Optional fields may be absent or null; a present field of the wrong type or length makes the whole file invalid.
 * - title: string 1-200, the drama's name (required)
 * - platform: 'hongguo' | 'douyin' | 'fanqie' | 'qimao' | 'lvpaopao' | other short text, 1-32 (required)
 * - workId: data-station id such as 'hongguo:123', 1-100
 * - episodesTotal, episodesDone: integers 0-10000
 * - durationSeconds: number, 0-10,000,000 (video length of the done episodes)
 * - chars: integer, 0-100,000,000 (script characters)
 * - status: 'transcribing' | 'checking' | 'final' (required)
 * - by: string 1-64, who transcribed
 * - finalizedAt: ISO 8601 time string
 * - category: 风格 of the drama (owner 12-07): `manju`, `ai`, `real`, or 漫剧 / AI剧 / 真人剧 as Muse writes them (categories.mjs)
 */
export const INFO_FIELDS=[
 {key:'title',type:'string',max:200,required:true},
 {key:'platform',type:'string',max:32,required:true},
 {key:'workId',type:'string',max:100},
 {key:'episodesTotal',type:'int',max:10000},
 {key:'episodesDone',type:'int',max:10000},
 {key:'durationSeconds',type:'number',max:10_000_000},
 {key:'chars',type:'int',max:100_000_000},
 {key:'status',type:'enum',values:['transcribing','checking','final'],required:true},
 {key:'by',type:'string',max:64},
 {key:'finalizedAt',type:'time'},
 {key:'category',type:'category'},
];

const textOk=(value,max)=>typeof value==='string'&&value.length>=1&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value);

/**
 * Validate the contents of a `说明.json`.
 * @param {string} text File text.
 * @returns {object|null} Object with every INFO_FIELDS key (absent optional ones are null), or null when invalid.
 */
export function parseInfo(text){
 if(typeof text!=='string'||Buffer.byteLength(text)>INFO_MAX)return null;
 let raw;
 try{raw=JSON.parse(text.replace(/^\uFEFF/,''));}catch{return null;}
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
 const info={};
 for(const field of INFO_FIELDS){
  const value=raw[field.key];
  if(value===undefined||value===null){if(field.required)return null;info[field.key]=null;continue;}
  // A 风格 that is none of the three is left out; it never makes the whole description invalid.
  if(field.type==='category'){info[field.key]=categoryId(value);continue;}
  const ok=field.type==='string'?textOk(value,field.max)
   :field.type==='int'?Number.isInteger(value)&&value>=0&&value<=field.max
   :field.type==='number'?typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=field.max
   :field.type==='enum'?field.values.includes(value)
   :typeof value==='string'&&value.length<=40&&Number.isFinite(Date.parse(value));
  if(!ok)return null;
  info[field.key]=value;
 }
 return info;
}

/**
 * Fill in `words` for every version saved before it was kept, and for the script from its current version.
 * @param {DatabaseSync} db Database with `scriptsSchema` columns.
 * @returns {void}
 */
function backfillWords(db){
 const missing=db.prepare('SELECT script_id,number FROM script_versions WHERE words IS NULL').all();
 if(missing.length){
  const own=!db.isTransaction;
  if(own)db.exec('BEGIN IMMEDIATE');
  try{
   const read=db.prepare('SELECT episodes_json FROM script_versions WHERE script_id=? AND number=?'),write=db.prepare('UPDATE script_versions SET words=? WHERE script_id=? AND number=?');
   for(const row of missing)write.run(wordsOfEpisodes(JSON.parse(read.get(row.script_id,row.number).episodes_json)),row.script_id,row.number);
   if(own)db.exec('COMMIT');
  }catch(error){if(own)db.exec('ROLLBACK');throw error;}
 }
 db.exec('UPDATE scripts SET words=(SELECT words FROM script_versions v WHERE v.script_id=scripts.id AND v.number=scripts.current_version) WHERE words IS NULL');
}

/**
 * Script characters per minute of video.
 * @param {{chars?:number|null,durationSeconds?:number|null}|null} info Info or row-like object.
 * @returns {number|null} Characters per minute, or null when either figure is missing or the duration is zero.
 */
export function charsPerMinute(info){
 const chars=info?.chars,seconds=info?.durationSeconds;
 return Number.isFinite(chars)&&Number.isFinite(seconds)&&seconds>0?chars/(seconds/60):null;
}

const DOCUMENT_HEADING=/read\s*me|转写|交付(?:说明|清单|记录)|入库说明/i;

/**
 * Give a folder script that carries its README's document heading as a title the drama's name. Its 原剧名 follows, and
 * so do the claim and shelf records of the old name when no other script shares it. Any other title is left alone.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {{key:string,title:string}} input The script's key and the title its folder reads as now.
 * @returns {boolean} Whether the script was renamed.
 */
export function renameDocumentTitle(db,{key,title}){
 const script=db.prepare('SELECT id,title,drama_key FROM scripts WHERE script_key=?').get(key);
 if(!script||!DOCUMENT_HEADING.test(script.title)||DOCUMENT_HEADING.test(title))return false;
 const next=dramaKey(title);
 db.prepare('UPDATE scripts SET title=?,drama_key=? WHERE id=?').run(title,next,script.id);
 db.prepare('UPDATE script_origin SET drama_title=? WHERE script_id=? AND drama_title=?').run(title,script.id,script.title);
 if(script.drama_key&&next&&!db.prepare('SELECT 1 FROM scripts WHERE drama_key=?').get(script.drama_key)){
  for(const table of ['script_claims','script_dramas'])db.prepare(`UPDATE OR IGNORE ${table} SET drama=? WHERE drama=?`).run('drama:'+next,'drama:'+script.drama_key);
 }
 return true;
}

/**
 * Read the `README.md` the cloud Muse writes into each delivered drama folder, used when the folder has no `说明.json`.
 * Recognised lines, in any order and with a full-width or ASCII colon: `# <title>`, `<platform> 编号：<platform>:<id>`,
 * `完成集数：<n> 集` (with 「全剧」 the total is the same number), `转写 Bot：<name>`, `入库日期：YYYY-MM-DD` and
 * `风格：漫剧 | AI剧 | 真人剧` (a value that is none of them is ignored).
 * A heading that names the document (README, 交付说明, 《X》转写收口 and the like) is not a title: the folder name, which
 * is the drama's name, is used.
 * A README with a section headed 验收记录, 验收结论, 验收数据, 验收状态, 交付与验收 or 放行条 carries its own acceptance record, so the status is
 * final and `review` says which heading and, when that heading names one (主编N, 主控), who accepted it; a README without one
 * is 待查 (owner 12-08).
 * @param {string} text README text.
 * @param {string} folder Folder name, used as the title when the README has no heading that names the drama.
 * @returns {object} Object with every INFO_FIELDS key; unrecognised fields are null.
 */
export function parseReadme(text,folder){
 const find=pattern=>pattern.exec(text)?.[1]?.trim()??null;
 const info=Object.fromEntries(INFO_FIELDS.map(field=>[field.key,null]));
 const heading=find(/^#[ \t]+(.+)$/m),workId=find(/编号[ \t]*[：:][ \t]*([a-z]{1,32}:[A-Za-z0-9_-]{1,64})/);
 const done=find(/完成集数[ \t]*[：:][ \t]*(\d{1,5})/),by=find(/转写[ \t]*Bot[ \t]*[：:][ \t]*([^\s，,（(]{1,64})/i),day=find(/入库日期[ \t]*[：:][ \t]*(\d{4}-\d{2}-\d{2})/);
 info.title=textOk(heading,200)&&!DOCUMENT_HEADING.test(heading)?heading:folder.slice(0,200);
 info.platform=workId?workId.split(':')[0]:null;
 info.workId=workId;
 info.episodesDone=done===null?null:Number(done);
 if(done!==null&&/完成集数[^\n]*全剧/.test(text))info.episodesTotal=Number(done);
 info.by=textOk(by,64)?by:null;
 info.category=categoryId(find(/风格[ \t]*[：:][ \t]*([^\s，,（(]{1,20}(?:[ \t]+剧)?)/));
 info.finalizedAt=day&&Number.isFinite(Date.parse(day+'T00:00:00+08:00'))?day+'T00:00:00+08:00':null;
 const record=/^#{1,4}[ \t]*((?:验收记录|验收结论|验收数据|验收状态|交付与验收|放行条)[^\n]*)$/m.exec(text)?.[1].trim().slice(0,120)??null;
 info.review=record===null?null:{heading:record,by:/(主编\s?\d*|主控)/.exec(record)?.[1].replace(/\s+/g,'')??null};
 info.status=record===null?'checking':'final';
 return info;
}

/**
 * Keep who accepted a folder script and where its README says so, for a script that is 定稿 on the folder import alone.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {{key:string,review:{heading:string,by:string|null}}} input The script's key and the README's acceptance record.
 * @returns {void}
 */
export function recordFolderReview(db,{key,review}){
 db.prepare("UPDATE scripts SET final_by=?,final_basis=? WHERE script_key=? AND source='folder' AND status='final' AND final_by IS NULL AND final_basis IS NULL").run(review.by,'README.md「'+review.heading+'」',key);
}

/**
 * How many versions a 定稿 script has gained since it was finalized (owner 12-08: the folder sync still adds versions to a final script).
 * @param {{status:string,current_version?:number|null,final_version?:number|null}} row Script row.
 * @returns {number} Versions after the final one; 0 when the script is not final or the final version is not known.
 */
export const versionsAfterFinal=row=>row.status==='final'&&Number.isInteger(row.final_version)&&Number.isInteger(row.current_version)&&row.current_version>row.final_version?row.current_version-row.final_version:0;

/**
 * Why a script has the status it has, for Muse and the people reading its row: how a folder script came to be 定稿 or 待查, and
 * that a final script has versions after the final one.
 * @param {{status:string,source:string|null,final_by?:string|null,final_basis?:string|null,final_version?:number|null,current_version?:number|null}} row Script row.
 * @returns {string|null} A sentence, or null when there is nothing to say.
 */
export function statusNote(row){
 const parts=[];
 if(row.source==='folder'){
  if(row.status==='final'){
   if(row.final_basis)parts.push(`凭 ${row.final_basis}算定稿${row.final_by?`，复核：${row.final_by}`:''}`);
   else if(!row.final_by)parts.push('入库时按旧规矩记为定稿，没有人在管理台确认，README 里也没有验收记录');
  }else if(row.status==='checking')parts.push('文件夹入库的转写，README 里没有验收记录或放行条的记待查；有人看过之后用 scripts.finalize 定稿');
 }
 const after=versionsAfterFinal(row);
 if(after>0)parts.push(`这本已经定稿（定稿的是第 ${row.final_version} 版），之后又多了 ${after} 个新版本；你的修改记成新版本，等复核`);
 return parts.length?parts.join('；'):null;
}


/** How a script was made: 转写, 换梗, 改编, 精修, 剧壳导入 and 剧变 (the official scripts), 原创. */
export const SCRIPT_KINDS=['transcribe','swap','adapt','refine','shell','jubian','original'];
/** The words shown for each kind. */
export const KIND_LABELS={transcribe:'转写',swap:'换梗',adapt:'改编',refine:'精修',shell:'剧壳导入',jubian:'剧变',original:'原创'};
/** Official scripts, in the order they are shown: 剧壳 first, then 剧变 (owner 11-30: both kept). */
export const OFFICIAL_KINDS=['shell','jubian'];
const officialRank=kind=>kind==='shell'?2:kind==='jubian'?1:0;
/**
 * 来源 of a script's first version (owner 11-30): what it was made from. `video` is a transcription whose platform nobody
 * recorded; only the migration writes it, and it counts as 来源待补.
 */
export const SOURCES=Object.freeze({douyin_video:'抖音视频转剧本',hongguo_video:'红果视频转剧本',lvpaopao_video:'绿泡泡视频转剧本',qimao_novel:'七猫小说转剧本',fanqie_novel:'番茄小说转剧本',shell:'剧壳导入',jubian:'剧变导入',original:'原创',purchase:'商务购本',other:'其他',video:'视频转剧本'});
/** The sources made from a data station work, each with the work's platform. */
export const WORK_SOURCES=Object.freeze({douyin_video:'douyin',hongguo_video:'hongguo',lvpaopao_video:'lvpaopao',qimao_novel:'qimao',fanqie_novel:'fanqie'});
/** The sources Muse may hand in: not the imports, not 商务购本 (people upload a bought script), and not the platform-less `video`. */
export const HAND_IN_SOURCES=Object.freeze(Object.keys(SOURCES).filter(source=>!['shell','jubian','purchase','video'].includes(source)));
/**
 * 来源 as the pages show it (owner 12-09): 原创, 商务购本, or the name of the drama the script was made from (`drama`).
 * `lineageReader` reads it into `from`; the older 来源 keys above stay as stored.
 */
export const FROM_LABELS=Object.freeze({original:'原创',purchase:'商务购本',drama:'原剧'});
/** What an upload on the web may say: the three of `FROM_LABELS` (the panel offers these; `drama` needs the drama's name), and the older 剧壳导入 and 其他. */
export const UPLOAD_SOURCES=Object.freeze([...Object.keys(FROM_LABELS),'shell','other']);
/** Kinds that are raw material until someone edits them (owner 12-09): a video transcription and a 剧壳 import. */
export const RAW_KINDS=Object.freeze(['transcribe','shell']);
/**
 * The raw scripts that wait in 储备 instead of 剧本库 (owner 12-09): transcriptions and 剧壳 imports nobody has edited.
 * An edit is a later version a person saved on the web or Muse handed in; a later copy from a folder or an import is not
 * one. A script leaves this set with its first edit, so nothing is ever moved or deleted.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @returns {Set<number>} Script ids.
 */
export function reserveIds(db){
 return new Set(db.prepare(`SELECT id FROM scripts s WHERE kind IN (${RAW_KINDS.map(()=>'?').join(',')}) AND NOT EXISTS(SELECT 1 FROM script_versions v WHERE v.script_id=s.id AND v.source IN ('web','muse') AND v.number>(SELECT min(number) FROM script_versions f WHERE f.script_id=s.id))`).all(...RAW_KINDS).map(row=>row.id));
}
/**
 * Whether a script takes no edit and no new version: it is 定稿 and not waiting in 储备. Imports marked most of those
 * 定稿 themselves, so their first edit goes through and puts them back to 待查.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {{id:number,status:string}} script Script row.
 * @returns {boolean} Whether a change is refused.
 */
export const finalLocks=(db,script)=>script.status==='final'&&!reserveIds(db).has(script.id);
/**
 * The raw scripts as 储备 lists them, newest first.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @returns {{id:number,title:string,kind:'transcribe'|'shell',workId:string|null,platform:string|null,dramaTitle:string,episodes:number,episodesTotal:number|null,category:string|null,status:string,updatedAt:number,claim:{account:string,at:number,group:string|null,bot:string|null}|null,archived:boolean}[]} One entry per script; `category` is its 风格 id and `archived` says its drama is shelved; `workId` and `platform` name its data station work where known, `dramaTitle` the drama it is of.
 */
export function reserveScripts(db){
 const ids=reserveIds(db),keyOf=claimKeyReader(db);
 const styles=new Map(hasTable(db,'script_tags')?db.prepare("SELECT script_id,value FROM script_tags WHERE kind='category'").all().map(row=>[row.script_id,row.value]):[]);
 return db.prepare('SELECT s.id,s.title,s.kind,s.platform,s.work_id,s.episodes,s.episodes_total,s.status,s.updated_at,o.drama_title,o.drama_platform,o.drama_work_id FROM scripts s LEFT JOIN script_origin o ON o.script_id=s.id ORDER BY s.updated_at DESC,s.id DESC').all()
  .filter(row=>ids.has(row.id)).map(row=>{const workId=row.drama_work_id??row.work_id??null,key=keyOf(row.id);
   return {id:row.id,title:row.title,kind:row.kind,workId,platform:row.drama_platform??row.platform??(workId?.includes(':')?workId.split(':')[0]:null),dramaTitle:row.drama_title??row.title,
    episodes:row.episodes,episodesTotal:row.episodes_total??null,category:styles.get(row.id)??null,status:row.status,updatedAt:row.updated_at,claim:claimAt(db,key),archived:!!dramaRow(db,key)?.archived_at};});
}
/**
 * 来源大类 shown in the library list (owner 12-03, with the 主脑's 12-03 rule for made scripts): a script made from another
 * is our own writing (自写) whatever its first version came from, and its original drama stays in 溯源; a first version is
 * 自写 when 原创, else 剧壳导入, 商务购本, or 其他 for everything else (transcriptions, novels, 剧变, 待补).
 */
export const SOURCE_CLASSES=Object.freeze({own:'自写',shell:'剧壳导入',purchase:'商务购本',other:'其他'});
/**
 * The 来源大类 of a script.
 * @param {{source:{value:string}|null,method:{value:string}|null}|null} lineage From `lineageReader`.
 * @returns {'own'|'shell'|'purchase'|'other'} A key of `SOURCE_CLASSES`.
 */
export function sourceClassOf(lineage){
 if(lineage?.method)return 'own';
 const source=lineage?.source?.value;
 return source==='original'?'own':source==='shell'||source==='purchase'?source:'other';
}
/** 做法 names behind the codes a hand-in may send; any other short name is a 做法 of its own (owner 11-30: Muse may add new ones). */
export const METHOD_CODES=Object.freeze({swap:'换梗',adapt:'改编',refine:'精修'});
/**
 * A 做法 as stored: a code's name, or a name of 1–20 characters without control characters or list separators.
 * @param {unknown} value Code or name.
 * @returns {string|null} The name, or null when it is not one.
 */
export function methodName(value){
 if(typeof value!=='string')return null;
 const name=METHOD_CODES[value]??value.normalize('NFKC').trim();
 return name&&[...name].length<=20&&!/[\x00-\x1f\x7f,，、;；]/.test(name)?name:null;
}
/**
 * The 来源 an older script's own row tells: a transcription by its platform (`video` when there is none), an import or an
 * original by its kind, and a 改编 of a novel that has no parent is that novel's first script.
 * @param {string|null} kind The script's old kind.
 * @param {string|null|undefined} platform The platform of its drama.
 * @param {boolean} hasParent Whether it was made from another script.
 * @returns {string|null} A key of SOURCES, or null for a script made from another.
 */
export function sourceFor(kind,platform,hasParent){
 const work=Object.entries(WORK_SOURCES).find(([source,of])=>of===platform&&(kind==='transcribe'||source.endsWith('_novel')))?.[0];
 if(kind==='transcribe')return work??'video';
 if(['shell','jubian','original'].includes(kind))return kind;
 if(kind==='adapt'&&!hasParent&&work?.endsWith('_novel'))return work;
 return null;
}
// The old kind a new hand-in is stored with, so states, claims and the 底子 filter read as before.
const kindFor=(source,method)=>method?Object.keys(METHOD_CODES).find(code=>METHOD_CODES[code]===method)??'adapt':source.endsWith('_novel')?'adapt':['original','purchase','other'].includes(source)?'original':source==='shell'?'shell':'transcribe';
/** Largest `说明.json` and episode file of the 剧壳 import folder; an unsplit script sits whole in 第001集. */
export const SHELL_INFO_MAX=64*1024,SHELL_EPISODE_MAX=2*1024*1024;

/**
 * One written form of a drama's name, for linking an official script with the transcriptions of the same drama:
 * NFKC, without title marks, punctuation, symbols and spaces, lower case, at most 100 characters.
 * @param {string|null|undefined} title Drama name.
 * @returns {string|null} The key, or null when nothing is left.
 */
export const dramaKey=title=>String(title??'').normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'').toLowerCase().slice(0,100)||null;

const isoDay=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'));
/**
 * Validate the `说明.json` of an import folder (contract: .artifacts/web-console/剧壳导入-剧本库字段.md). The 剧壳 import writes
 * source 'shell' with shellId; the gateway's 剧变 sync writes source 'jubian' with jubianId and the 剧变 projects made from it
 * (`projects`, at most 20 `{id, name}`). Required: title, status 'final', source, kind 'official' and that source's id. Unknown keys
 * are ignored; a known key of the wrong type makes the file invalid.
 * @param {string} text File text.
 * @returns {object|null} Checked fields (absent optional ones are null; `shellId` or `jubianId` by source), or null when invalid.
 */
export function parseShellInfo(text){
 if(typeof text!=='string'||Buffer.byteLength(text)>SHELL_INFO_MAX)return null;
 let raw;
 try{raw=JSON.parse(text.replace(/^\uFEFF/,''));}catch{return null;}
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
 if(!textOk(raw.title,200)||raw.status!=='final'||!['shell','jubian'].includes(raw.source)||raw.kind!=='official')return null;
 const idKey=raw.source==='shell'?'shellId':'jubianId';
 if(!textOk(raw[idKey],100))return null;
 const optional=(value,check)=>value===undefined||value===null?null:check(value)?value:undefined;
 const info={title:raw.title,status:'final',source:raw.source,kind:'official',[idKey]:raw[idKey],
  ...raw.source==='jubian'?{projects:optional(raw.projects,value=>Array.isArray(value)&&value.length<=20&&value.every(item=>item&&Number.isSafeInteger(item.id)&&item.id>0&&(item.name===null||textOk(item.name,300))))}:{},
  originalTitle:optional(raw.originalTitle,value=>textOk(value,200)),onlineTitle:optional(raw.onlineTitle,value=>textOk(value,200)),
  platform:optional(raw.platform,value=>textOk(value,32)),workId:optional(raw.workId,value=>textOk(value,100)),
  episodesTotal:optional(raw.episodesTotal,value=>Number.isInteger(value)&&value>=0&&value<=10000),episodesSplit:optional(raw.episodesSplit,value=>typeof value==='boolean'),
  spendYuan:optional(raw.spendYuan,value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<1e12),spendThrough:optional(raw.spendThrough,isoDay),
  importedAt:optional(raw.importedAt,value=>typeof value==='string'&&value.length<=40&&Number.isFinite(Date.parse(value))),
  // 风格, when the import says it: `manju`, `ai`, `real` or its name; anything else is left out, never invalid.
  category:raw.category===undefined||raw.category===null?null:categoryId(raw.category),
  files:optional(raw.files,value=>Array.isArray(value)&&value.length<=50&&value.every(file=>file&&textOk(file.name,200)&&/^[0-9a-f]{64}$/.test(file.sha256??'')&&Number.isSafeInteger(file.bytes)&&file.bytes>=0))};
 if(Object.values(info).includes(undefined))return null;
 if(info.files)info.files=info.files.map(({name,sha256,bytes})=>({name,sha256,bytes}));
 if(info.projects)info.projects=info.projects.map(({id,name})=>({id,name:name??null}));
 return info;
}

// Episode files are `第N集.md` with the number padded to three digits or not padded at all.
const orderOf=name=>{const match=/^第(\d{1,5})集\.md$/.exec(name);return match&&Number(match[1])>0?Number(match[1]):null;};
const plainDir=path=>{try{const stat=lstatSync(path);return stat.isDirectory()&&!stat.isSymbolicLink()?stat:null;}catch{return null;}};
// The newest time among the folder's own entries and those of its `episodes/` folder.
const newest=(path,since)=>{
 let latest=since;
 for(const dir of [path,join(path,'episodes')]){
  try{for(const name of readdirSync(dir)){try{latest=Math.max(latest,lstatSync(join(dir,name)).mtimeMs);}catch{/* removed while listing: its folder time already changed */}}}catch{/* unreadable or absent folder: keep the time so far */}
 }
 return latest;
};
function readSmall(path,max){
 let stat;
 try{stat=lstatSync(path);}catch{return null;}
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size>max)return null;
 const fd=openSync(path,'r');
 try{const buffer=Buffer.alloc(stat.size);readSync(fd,buffer,0,stat.size,0);return {text:buffer.toString('utf8'),mtime:stat.mtimeMs};}finally{closeSync(fd);}
}

/**
 * Read-only view of the folder library `<root>/<剧名>/{说明.json|README.md,第N集.md}`, whose `第N集.md` may instead be in the drama's `episodes/` folder when none is at the top.
 * @param {{root:string,now?:()=>number,ttlMs?:number,maxDramas?:number,shell?:boolean}} options Library root, clock, cache lifetime (default 10 minutes), cap on listed dramas, and whether this is the 剧壳 import folder (its `说明.json` follows `parseShellInfo`, files may be up to 2 MB, no README fallback).
 * @returns {{list:()=>{folder:string,info:object|null,mtime:number}[],orders:(folder:string)=>number[]|null,episodes:(folder:string,from:number,count:number)=>{order:number,title:string,content:string,chars:number}[]|null}} `list` reads only the first level (directories, no symlinks, no dot names) and is cached, newest first; `orders` returns the usable episode numbers (regular files up to 200 KB); `episodes` returns up to 20 episodes with order >= from, read on demand (unreadable files are skipped). Unknown folder names give null.
 */
export function createFolderLibrary({root,now=Date.now,ttlMs=600000,maxDramas=2000,shell=false}){
 let cache=null;
 const episodeMax=shell?SHELL_EPISODE_MAX:EPISODE_MAX;
 function list(){
  if(cache&&now()-cache.at<ttlMs)return cache.rows;
  const rows=[];
  let names=[];
  try{names=readdirSync(root);}catch{}
  for(const name of names){
   if(name.startsWith('.')||name.includes('/')||name.includes('\0'))continue;
   const stat=plainDir(join(root,name));
   if(!stat)continue;
   const file=readSmall(join(root,name,'说明.json'),shell?SHELL_INFO_MAX:INFO_MAX),readme=file||shell?null:readSmall(join(root,name,'README.md'),INFO_MAX);
   const info=shell?(file?parseShellInfo(file.text):null):file?parseInfo(file.text):readme?parseReadme(readme.text,name):null;
   // Episode files may be rewritten in place, which leaves the folder's own time unchanged, so take the newest file time.
   rows.push({folder:name,info,mtime:newest(join(root,name),stat.mtimeMs)});
  }
  rows.sort((a,b)=>b.mtime-a.mtime||(a.folder<b.folder?-1:1));
  cache={at:now(),rows:rows.slice(0,maxDramas)};
  return cache.rows;
 }
 const known=folder=>typeof folder==='string'&&list().some(row=>row.folder===folder);
 function orders(folder){
  if(!known(folder))return null;
  return [...files(folder).keys()].sort((a,b)=>a-b);
 }
 // Order to file path inside the folder, from `sub` ('' is the folder itself); when both `第1集.md` and `第001集.md` exist, the padded name wins.
 function filesIn(folder,sub){
  const usable=path=>{try{const stat=lstatSync(join(root,folder,path));return stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=episodeMax;}catch{return false;}};
  const map=new Map();
  let names=[];
  try{names=readdirSync(join(root,folder,sub));}catch{return map;}
  for(const name of names){const order=orderOf(name),path=join(sub,name);if(order!==null&&usable(path)&&(map.get(order)?.length??0)<path.length)map.set(order,path);}
  return map;
 }
 // The episodes sit at the top of the folder, or in its `episodes/` folder when there are none at the top; a whole-drama file beside them is not read.
 function files(folder){
  const top=filesIn(folder,'');
  return top.size||!plainDir(join(root,folder,'episodes'))?top:filesIn(folder,'episodes');
 }
 function episodes(folder,from,count){
  if(!known(folder))return null;
  const names=files(folder);
  const wanted=[...names.keys()].sort((a,b)=>a-b).filter(order=>order>=(Number(from)||0)).slice(0,Math.min(Math.max(Math.floor(Number(count))||PAGE_MAX,1),PAGE_MAX));
  const out=[];
  for(const order of wanted){
   const file=readSmall(join(root,folder,names.get(order)),episodeMax);
   if(file)out.push({order,title:`第${order}集`,content:file.text,chars:[...file.text].length});
  }
  return out;
 }
 return {list,orders,episodes};
}

/**
 * Encode like Python's `json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",",":"))`.
 * Supports null, booleans, safe integers, strings, arrays and plain objects; anything else (floats, undefined) throws.
 * @param {unknown} value JSON-compatible value.
 * @returns {string} Compact JSON with keys sorted by code point and non-ASCII kept raw.
 */
export function pythonJsonDumps(value){
 if(value===null)return 'null';
 if(value===true)return 'true';
 if(value===false)return 'false';
 if(typeof value==='number'){if(!Number.isSafeInteger(value))throw new TypeError('only integers are supported');return String(value);}
 if(typeof value==='string')return '"'+value.replace(/["\\\x00-\x1f]/g,char=>({'"':'\\"','\\':'\\\\','\n':'\\n','\r':'\\r','\t':'\\t','\b':'\\b','\f':'\\f'}[char]??'\\u'+char.charCodeAt(0).toString(16).padStart(4,'0')))+'"';
 if(Array.isArray(value))return '['+value.map(pythonJsonDumps).join(',')+']';
 if(value&&typeof value==='object'){
  const points=key=>Array.from(key,char=>char.codePointAt(0));
  const keys=Object.keys(value).sort((a,b)=>{const x=points(a),y=points(b);for(let i=0;i<Math.min(x.length,y.length);i++)if(x[i]!==y[i])return x[i]-y[i];return x.length-y.length;});
  return '{'+keys.map(key=>pythonJsonDumps(key)+':'+pythonJsonDumps(value[key])).join(',')+'}';
 }
 throw new TypeError('unsupported value');
}

/**
 * Checksum of an episode list as Workshop computes it: episodes sorted by `order`, Python-style JSON, UTF-8, SHA-256 hex.
 * @param {object[]} episodes Episode dicts (normally `{order,title,content}`).
 * @returns {string} Hex digest.
 */
export function episodesSha256(episodes){
 const sorted=episodes.map((episode,index)=>[episode,index]).sort((a,b)=>a[0].order-b[0].order||a[1]-b[1]).map(pair=>pair[0]);
 return createHash('sha256').update(pythonJsonDumps(sorted),'utf8').digest('hex');
}

/**
 * Create the console store tables. Beyond the contract columns, `scripts` has `script_key` (unique caller key), `episodes_total` and `duration_seconds`.
 * @param {DatabaseSync} db Console state database.
 * @returns {void}
 */
export function scriptsSchema(db){
 db.exec(`CREATE TABLE IF NOT EXISTS scripts(id INTEGER PRIMARY KEY,script_key TEXT NOT NULL UNIQUE,title TEXT NOT NULL,platform TEXT,work_id TEXT,kind TEXT,style TEXT,episodes INTEGER NOT NULL DEFAULT 0,episodes_total INTEGER,duration_seconds REAL,chars INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL,source TEXT,source_ref TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,current_version INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS script_versions(script_id INTEGER NOT NULL REFERENCES scripts(id),number INTEGER NOT NULL,episodes_json TEXT NOT NULL,chars INTEGER NOT NULL,sha256 TEXT NOT NULL,submitted_by TEXT,submitted_at INTEGER NOT NULL,source TEXT,UNIQUE(script_id,number));`);
 // Later columns: the drama an official script and its transcriptions share, the script and version a script was made from, and the 剧壳 import details.
 const have=new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all('scripts').map(row=>row.name));
 for(const [column,type] of [['drama_key','TEXT'],['parent_id','INTEGER'],['origin_json','TEXT'],['parent_version','INTEGER']])if(!have.has(column))db.exec(`ALTER TABLE scripts ADD COLUMN ${column} ${type}`);
 // A person's 定稿 on the web: who and when. The transcription folder never lowers a status set this way.
 for(const [column,type] of [['final_by','TEXT'],['final_at','INTEGER'],['parent_inferred','INTEGER'],['final_basis','TEXT'],['final_version','INTEGER']])if(!have.has(column))db.exec(`ALTER TABLE scripts ADD COLUMN ${column} ${type}`);
 // Which version was 定稿 (owner 12-08), so a version added after it shows. One finalized before this was kept: the last version
 // saved before its 定稿 time; one nobody finalized in the console and an import made final (folder, 剧壳, 剧变): its first.
 db.exec('UPDATE scripts SET final_version=COALESCE((SELECT max(number) FROM script_versions WHERE script_id=scripts.id AND submitted_at<=scripts.final_at),1) WHERE status=\'final\' AND final_version IS NULL AND final_at IS NOT NULL');
 db.exec("UPDATE scripts SET final_version=1 WHERE status='final' AND final_version IS NULL AND final_at IS NULL AND source IN ('folder','shell','jubian')");
 // Who is working on a drama: one person at a time for every script of it (owner 11-29: 一个本就是一个本), keyed by
 // `claimKeyOf`. Claims an earlier build kept on each script row move to their drama once.
 db.exec('CREATE TABLE IF NOT EXISTS script_claims(drama TEXT PRIMARY KEY,account TEXT NOT NULL,claimed_at INTEGER NOT NULL)');
 // Owner 12-03: a drama is held for a group (the task table's group key, as `tasks.group_lead`); `account` is who
 // selected it. A claim an earlier build stored has no group until `migrateHolds` (migrate-holds.mjs) reads it.
 const claimColumns=new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all('script_claims').map(row=>row.name));
 if(!claimColumns.has('group_lead'))db.exec('ALTER TABLE script_claims ADD COLUMN group_lead TEXT');
 // The Bot that selected it for its person (R55: 「人名 · Bot名」); null when the person did it on the web.
 if(!claimColumns.has('bot'))db.exec('ALTER TABLE script_claims ADD COLUMN bot TEXT');
 // A drama nobody holds: when it was last given up (its 30 days count from then) and whether it is archived.
 db.exec('CREATE TABLE IF NOT EXISTS script_dramas(drama TEXT PRIMARY KEY,free_since INTEGER,archived_at INTEGER,archived_by TEXT)');
 if(have.has('claim_account')){
  // Rows of one drama could carry different claims in the earlier build; the drama keeps the first row's claim and every
  // dropped one is named in the log, so the merge is not silent.
  const move=db.prepare('INSERT OR IGNORE INTO script_claims(drama,account,claimed_at) VALUES(?,?,?)');
  const held=db.prepare('SELECT account FROM script_claims WHERE drama=?');
  for(const row of db.prepare('SELECT id,claim_account,claim_at FROM scripts WHERE claim_account IS NOT NULL').all()){
   const key=claimKeyOf(db,row.id),kept=held.get(key)?.account;
   if(kept!==undefined&&kept!==row.claim_account){console.warn(JSON.stringify({level:'warn',code:'claim_merge_dropped',drama:key,kept,dropped:row.claim_account,script:row.id}));continue;}
   move.run(key,row.claim_account,row.claim_at??0);
  }
  db.exec('UPDATE scripts SET claim_account=NULL,claim_at=NULL WHERE claim_account IS NOT NULL');
 }
 // Each version: the account that saved it (web edits and Muse hand-ins; folders and imports have none), the episode
 // orders that differ from the version before it (JSON array; null for a first version) and the Bot a Muse hand-in came
 // from (who.mjs names it 「人名 · Bot名」).
 const versionColumns=new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all('script_versions').map(row=>row.name));
 for(const [column,type] of [['account','TEXT'],['changed_json','TEXT'],['bot','TEXT'],['reminders_json','TEXT'],['allowed_by','TEXT'],['words','INTEGER']])if(!versionColumns.has(column))db.exec(`ALTER TABLE script_versions ADD COLUMN ${column} ${type}`);
 // 字数 (letters and digits, owner 12-08) of each version and of the current one, next to `chars` (every character).
 if(!have.has('words'))db.exec('ALTER TABLE scripts ADD COLUMN words INTEGER');
 backfillWords(db);
 // Hand-ins saved before the column kept their Bot only on the script, for its current version.
 if(!versionColumns.has('bot'))db.exec("UPDATE script_versions SET bot=(SELECT source_ref FROM scripts s WHERE s.id=script_id AND s.current_version=number) WHERE source='muse'");
 db.exec('CREATE INDEX IF NOT EXISTS script_versions_account ON script_versions(account)');
 // Kinds were first written as official/adaptation and transcriptions had none; keep one vocabulary.
 db.exec(`UPDATE scripts SET kind='shell' WHERE kind='official';UPDATE scripts SET kind='adapt' WHERE kind='adaptation';
  UPDATE scripts SET kind='transcribe' WHERE kind IS NULL AND script_key LIKE 'folder:%';`);
 // Where each script came from, filled by the system: the original drama, who made it, and the drama's spend and heat with the time they were read.
 db.exec(`CREATE TABLE IF NOT EXISTS script_origin(script_id INTEGER PRIMARY KEY REFERENCES scripts(id),drama_title TEXT,drama_platform TEXT,drama_work_id TEXT,video_url TEXT,
   made_by_account TEXT,made_by_bot TEXT,group_name TEXT,episodes_scope TEXT,spend_fen INTEGER,spend_through TEXT,spend_fetched_at INTEGER,heat_rank INTEGER,heat_value REAL,heat_fetched_at INTEGER,
   state TEXT NOT NULL DEFAULT 'unknown',updated_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS script_origin_work ON script_origin(drama_work_id);`);
 db.exec('CREATE INDEX IF NOT EXISTS scripts_drama ON scripts(drama_key)');
 const fill=db.prepare('UPDATE scripts SET drama_key=? WHERE id=?');
 for(const row of db.prepare('SELECT id,title FROM scripts WHERE drama_key IS NULL').all())fill.run(dramaKey(row.title),row.id);
}

function normalize(episodes){
 if(!Array.isArray(episodes)||!episodes.length)throw new Error('episodes must be a non-empty list');
 const seen=new Set();
 return episodes.map(episode=>{
  if(!episode||!Number.isInteger(episode.order)||episode.order<1||typeof episode.title!=='string'||typeof episode.content!=='string')throw new Error('bad episode');
  if(seen.has(episode.order))throw new Error('duplicate episode order '+episode.order);
  seen.add(episode.order);
  return {order:episode.order,title:episode.title,content:episode.content};
 }).sort((a,b)=>a.order-b.order);
}

/**
 * Episode orders that differ between two versions: added, removed, retitled or with other text.
 * @param {{order:number,title:string,content:string}[]} before Earlier episodes.
 * @param {{order:number,title:string,content:string}[]} after Later episodes.
 * @returns {number[]} Orders, ascending.
 */
export function changedOrders(before,after){
 const old=new Map(before.map(episode=>[episode.order,episode])),orders=new Set([...old.keys(),...after.map(episode=>episode.order)]);
 const now=new Map(after.map(episode=>[episode.order,episode]));
 return [...orders].filter(order=>{const a=old.get(order),b=now.get(order);return !a||!b||a.title!==b.title||a.content!==b.content;}).sort((x,y)=>x-y);
}

/**
 * Add a version of a script, creating the script on first sight. Idempotent: a version whose episodes hash like the latest version adds nothing.
 * With `number`, that exact version number is used (import); an existing number with the same hash is skipped, with another hash it throws.
 * Each version records which episodes differ from the version before it.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {{scriptKey:string,meta:{title:string,platform?:string,workId?:string,kind?:string,style?:string,status?:string,episodesTotal?:number,durationSeconds?:number,createdAt?:number,dramaKey?:string,origin?:object},episodes:{order:number,title:string,content:string}[],submittedBy?:string,account?:string,bot?:string,submittedAt:number,source?:string,sourceRef?:string,number?:number,keepFinal?:boolean}} entry The version; `account` is the signed-in account that saved it, and with `keepFinal` a 定稿 made on the web keeps its status whatever `meta.status` says.
 * @returns {{id:number,version:number,created:boolean}} Script id, version number now current or matched, and whether a row was written.
 */
export function addVersion(db,{scriptKey,meta,episodes,submittedBy,account,bot,submittedAt,source,sourceRef,number,keepFinal=false}){
 if(typeof scriptKey!=='string'||!scriptKey||typeof meta?.title!=='string'||!meta.title)throw new Error('scriptKey and meta.title are required');
 const list=normalize(episodes),sha=episodesSha256(list),chars=list.reduce((sum,episode)=>sum+[...episode.content].length,0),words=wordsOfEpisodes(list);
 const own=!db.isTransaction;
 if(own)db.exec('BEGIN IMMEDIATE');
 try{
  let script=db.prepare('SELECT * FROM scripts WHERE script_key=?').get(scriptKey);
  if(!script){
   const run=db.prepare('INSERT INTO scripts(script_key,title,status,created_at,updated_at,drama_key) VALUES(?,?,?,?,?,?)').run(scriptKey,meta.title,meta.status??'final',meta.createdAt??submittedAt,submittedAt,meta.dramaKey??dramaKey(meta.title));
   script={id:Number(run.lastInsertRowid),current_version:0,updated_at:submittedAt};
  }
  const latest=db.prepare('SELECT number,sha256 FROM script_versions WHERE script_id=? ORDER BY number DESC LIMIT 1').get(script.id);
  let version;
  if(number!==undefined){
   if(!Number.isInteger(number)||number<1)throw new Error('bad version number');
   const same=db.prepare('SELECT sha256 FROM script_versions WHERE script_id=? AND number=?').get(script.id,number);
   if(same){
    if(same.sha256!==sha)throw new Error(`version ${number} of ${scriptKey} already exists with other content`);
    if(own)db.exec('COMMIT');
    return {id:script.id,version:number,created:false};
   }
   version=number;
  }else{
   if(latest?.sha256===sha){if(own)db.exec('COMMIT');return {id:script.id,version:latest.number,created:false};}
   version=(latest?.number??0)+1;
  }
  const before=db.prepare('SELECT episodes_json FROM script_versions WHERE script_id=? AND number<? ORDER BY number DESC LIMIT 1').get(script.id,version);
  const changed=before?JSON.stringify(changedOrders(JSON.parse(before.episodes_json),list)):null;
  db.prepare('INSERT INTO script_versions(script_id,number,episodes_json,chars,words,sha256,submitted_by,submitted_at,source,account,changed_json,bot) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(script.id,version,JSON.stringify(list),chars,words,sha,submittedBy??null,submittedAt,source??null,account??null,changed,bot??null);
  if(version>=(latest?.number??0)){
   db.prepare(`UPDATE scripts SET title=?,platform=COALESCE(?,platform),work_id=COALESCE(?,work_id),kind=COALESCE(?,kind),style=COALESCE(?,style),status=CASE WHEN ? AND final_at IS NOT NULL THEN status ELSE COALESCE(?,status) END,episodes=?,episodes_total=COALESCE(?,episodes_total),duration_seconds=COALESCE(?,duration_seconds),chars=?,words=?,source=?,source_ref=?,updated_at=max(updated_at,?),current_version=?,drama_key=?,origin_json=COALESCE(?,origin_json) WHERE id=?`)
    .run(meta.title,meta.platform??null,meta.workId??null,meta.kind??null,meta.style??null,keepFinal?1:0,meta.status??null,list.length,meta.episodesTotal??null,meta.durationSeconds??null,chars,words,source??null,sourceRef??null,submittedAt,version,meta.dramaKey??dramaKey(meta.title),meta.origin?JSON.stringify(meta.origin):null,script.id);
  }else db.prepare('UPDATE scripts SET updated_at=max(updated_at,?) WHERE id=?').run(submittedAt,script.id);
  if(own)db.exec('COMMIT');
  return {id:script.id,version,created:true};
 }catch(error){
  if(own&&db.isTransaction)db.exec('ROLLBACK');
  throw error;
 }
}

const SORTS=['heat','finished','chars'];
/** Kinds made from another script; until 定稿 they read 改编中. */
/** The spend filter's ranges of the original drama's accumulated spend, in fen: from (inclusive) to (exclusive). */
export const SPEND_RANGES={lt1w:[0,1_000_000],'1w-10w':[1_000_000,10_000_000],'10w-100w':[10_000_000,100_000_000],gt100w:[100_000_000,Number.MAX_SAFE_INTEGER]};
export const MADE_FROM_KINDS=['swap','adapt','refine'];
/**
 * The state a script is shown and filtered by: 定稿, else 改编中 for a script made from another, else its own status.
 * @param {{status:string,kind?:string|null}} row Script row.
 * @returns {'final'|'adapting'|'transcribing'|'checking'|'missing'|string} State.
 */
export const stateOf=row=>row.status==='final'?'final':MADE_FROM_KINDS.includes(row.kind)?'adapting':row.status;
/**
 * A script the folder library took in as 定稿 and no person has finalized: it shows 定稿, but nobody checked it in the console.
 * @param {{status:string,source:string|null,final_by?:string|null}} row Script row.
 * @returns {boolean} Whether the 定稿 came from the import alone.
 */
export const unconfirmedFinal=row=>row.status==='final'&&row.source==='folder'&&!row.final_by&&!row.final_basis;

// Official scripts by every name they go by (drama key, 剧目, 上线剧名) and by work id; a 剧壳 script wins over a 剧变 one.
function officials(db){
 const byKey=new Map(),byWork=new Map();
 for(const row of db.prepare("SELECT id,title,work_id,drama_key,origin_json FROM scripts WHERE kind IN ('shell','jubian') ORDER BY kind='shell' DESC,id").all()){
  let origin={};try{origin=JSON.parse(row.origin_json??'{}')??{};}catch{/* an unreadable origin only loses its extra names */}
  for(const key of [row.drama_key,dramaKey(row.title),dramaKey(origin.originalTitle),dramaKey(origin.onlineTitle)])if(key&&!byKey.has(key))byKey.set(key,row.id);
  if(row.work_id&&!byWork.has(row.work_id))byWork.set(row.work_id,row.id);
 }
 return {byKey,byWork};
}
// The official script (剧壳 first, else 剧变) a transcription belongs to, if any; other kinds belong to none.
const officialOf=(row,links)=>row.kind&&row.kind!=='transcribe'?null:links.byKey.get(row.drama_key)??(row.work_id?links.byWork.get(row.work_id):undefined)??null;

/**
 * List scripts (no episode bodies).
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * Official scripts come first; a transcription of a drama that has an official script is left out unless `all` is true or `mine` matches it (it is shown on the official script's page).
 * @param {{status?:string|string[],q?:string,sort?:'heat'|'finished'|'chars',limit?:number,cursor?:string,heat?:Map<string,number>,all?:boolean,mine?:string}} [options] `status` filters by `stateOf` ('final','adapting','transcribing','checking','missing'); `mine` keeps the scripts that account made or saved a version of; `q` matches title or work id; `heat` maps work id or title to a rank (1 is hottest, unranked last); `cursor` is the `next` of the previous page.
 * @returns {{rows:object[],next:string|null}} Rows with `state`, `cpm`, `heat` and the current version's `submitted_by`, at most 50 per page, and the cursor of the next page.
 */
// The drama a script is claimed under: the first script of its 原剧本 chain, by that script's drama key (its id when the
// title has no letters). Inferred parents count: they were matched by the drama's work id.
function rootKey(lookup,id){
 let row=lookup(id);
 if(!row)return null;
 for(const seen=new Set([row.id]);row.parent_id&&!seen.has(row.parent_id);){const up=lookup(row.parent_id);if(!up)break;seen.add(up.id);row=up;}
 return row.drama_key?'drama:'+row.drama_key:'script:'+row.id;
}
/**
 * The claim key of a script: every script of one drama (its official script, transcriptions and what was made from
 * them) shares it.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {number} id Script id.
 * @returns {string|null} Key, or null when the script does not exist.
 */
export function claimKeyOf(db,id){
 const get=db.prepare('SELECT id,parent_id,drama_key FROM scripts WHERE id=?');
 return rootKey(key=>get.get(key),id);
}
/**
 * `claimKeyOf` for many scripts: every script's chain read once.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @returns {(id:number)=>string|null} Claim key by script id; null for a script that does not exist.
 */
export function claimKeyReader(db){
 const chain=new Map(db.prepare('SELECT id,parent_id,drama_key FROM scripts').all().map(row=>[row.id,row]));
 return id=>rootKey(key=>chain.get(key),id);
}
/**
 * The newest 改编 or 精修 of each drama (owner 12-11, the task table's 改剧本): for a script, the latest one made in its
 * drama's chain, or null while there is none.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @returns {(id:number|null)=>{id:number,title:string,kind:string}|null} The draft by any script of the drama.
 */
export function latestDraftReader(db){
 const keyOf=claimKeyReader(db),latest=new Map();
 for(const row of db.prepare("SELECT id,title,kind FROM scripts WHERE kind IN ('adapt','refine') ORDER BY created_at,id").all()){const key=keyOf(row.id);if(key)latest.set(key,{id:row.id,title:row.title,kind:row.kind});}
 return id=>{if(!id||!latest.size)return null;const key=keyOf(id);return key?latest.get(key)??null:null;};
}
const holdOf=row=>row?{account:row.account,at:row.claimed_at,group:row.group_lead??null,bot:row.bot??null}:null;
const claimAt=(db,key)=>holdOf(key?db.prepare('SELECT account,claimed_at,group_lead,bot FROM script_claims WHERE drama=?').get(key):null);
/**
 * Who is working on a script's drama.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {number} id Script id.
 * @returns {{account:string,at:number,group:string|null,bot:string|null}|null} The hold: who selected it, when, the group it
 *  is held for (null for a claim `migrateHolds` has not read yet) and the Bot that selected it for them (null when they did
 *  it themselves); null when nobody holds the drama.
 */
export const claimOfScript=(db,id)=>claimAt(db,claimKeyOf(db,id));
const claimFail=(code,claim)=>Object.assign(Error(code),{status:409,claim});
const refuseOthers=(claim,account,force)=>{if(claim&&claim.account!==account&&!force)throw claimFail('claimed_by_other',claim);return claim;};
/**
 * Refuses a write to a script whose drama another account is working on.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {number} id Script id.
 * @param {string} account Who is writing.
 * @param {{force?:boolean}} [options] `force` lets a lead, administrator or the owner write anyway.
 * @returns {{account:string,at:number}|null} The claim, or null when the drama is free.
 */
export function assertClaimedByMe(db,id,account,{force=false}={}){return refuseOthers(claimOfScript(db,id),account,force);}
const scriptExists=(db,id)=>{if(!db.prepare('SELECT 1 FROM scripts WHERE id=?').get(id))throw Object.assign(Error('script_not_found'),{status:404});};
/** Days a drama nobody claims stays in the library's list before it is archived (owner 11-29). */
export const ARCHIVE_DAYS=30;
const dramaRow=(db,key)=>key?db.prepare('SELECT free_since,archived_at,archived_by FROM script_dramas WHERE drama=?').get(key)??null:null;
const markFree=(db,key,now)=>db.prepare('INSERT INTO script_dramas(drama,free_since) VALUES(?,?) ON CONFLICT(drama) DO UPDATE SET free_since=excluded.free_since').run(key,now);
const archivedFail=()=>Object.assign(Error('archived'),{status:409});
/**
 * Whether a script's drama is archived.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {number} id Script id.
 * @returns {{at:number,by:string}|null} When and by whom (`system` for the 30-day rule), or null.
 */
export function archiveOfScript(db,id){const row=dramaRow(db,claimKeyOf(db,id));return row?.archived_at?{at:row.archived_at,by:row.archived_by}:null;}
/**
 * Archive a drama nobody holds: it leaves the library's list but stays searchable. Rights are the caller's to check.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {{id:number,actor:string,now:number}} input Any script of the drama, who archives it and the time.
 * @returns {{changed:boolean}} Whether it was not archived before.
 */
export function archiveDrama(db,{id,actor,now}){
 scriptExists(db,id);
 const key=claimKeyOf(db,id),claim=claimAt(db,key);
 if(claim)throw claimFail('claimed',claim);
 if(dramaRow(db,key)?.archived_at)return {changed:false};
 db.prepare('INSERT INTO script_dramas(drama,archived_at,archived_by) VALUES(?,?,?) ON CONFLICT(drama) DO UPDATE SET archived_at=excluded.archived_at,archived_by=excluded.archived_by').run(key,now,actor);
 return {changed:true};
}
/**
 * Bring an archived drama back; its 30 days start again. Rights are the caller's to check.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {{id:number,now:number}} input Any script of the drama and the time.
 * @returns {{changed:boolean}} Whether it was archived.
 */
export function restoreDrama(db,{id,now}){
 scriptExists(db,id);
 const key=claimKeyOf(db,id);
 if(!dramaRow(db,key)?.archived_at)return {changed:false};
 db.prepare('UPDATE script_dramas SET archived_at=NULL,archived_by=NULL,free_since=? WHERE drama=?').run(now,key);
 return {changed:true};
}
/**
 * Archive every drama nobody has held for `days`: counted from its first script entering the library, or from the
 * last time it was given up or restored, whichever is later.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {{now:number,days?:number}} input The time and the days (default `ARCHIVE_DAYS`).
 * @returns {number} How many dramas were archived.
 */
export function archiveStale(db,{now,days=ARCHIVE_DAYS}){
 const chain=new Map(db.prepare('SELECT id,parent_id,drama_key,created_at FROM scripts').all().map(row=>[row.id,row]));
 const entered=new Map();
 for(const row of chain.values()){const key=rootKey(id=>chain.get(id),row.id);entered.set(key,Math.min(entered.get(key)??Infinity,row.created_at));}
 const held=new Set(db.prepare('SELECT drama FROM script_claims').all().map(row=>row.drama));
 const states=new Map(db.prepare('SELECT drama,free_since,archived_at FROM script_dramas').all().map(row=>[row.drama,row]));
 const archive=db.prepare("INSERT INTO script_dramas(drama,archived_at,archived_by) VALUES(?,?,'system') ON CONFLICT(drama) DO UPDATE SET archived_at=excluded.archived_at,archived_by=excluded.archived_by");
 let count=0;
 for(const [key,at] of entered){
  const state=states.get(key);
  if(held.has(key)||state?.archived_at||now-Math.max(at,state?.free_since??0)<days*86_400_000)continue;
  archive.run(key,now);count++;
 }
 return count;
}
/**
 * Hold a script's drama for a group (owner 12-03: 选中), one group at a time; selecting a drama the same group already
 * holds changes nothing. Who may select for which group is the caller's to check.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {{id:number,account:string,group:string,bot?:string|null,now:number}} input Any script of the drama, who selects it, the group it is held for, the Bot that selects it for them (null when they do it themselves) and the time.
 * @returns {{changed:boolean,claim:{account:string,at:number,group:string|null,bot:string|null}}} The hold as it stands afterwards.
 * @throws {Error} 409 `held_by_other_group` with the `claim` when another group holds it; 409 `archived`.
 */
export function claimScript(db,{id,account,group,bot=null,now}){
 scriptExists(db,id);
 const key=claimKeyOf(db,id),claim=claimAt(db,key);
 if(claim){
  // A claim not yet read into a group is its person's: the same person selecting again changes nothing.
  if(claim.group===null?claim.account===account:claim.group===group)return {changed:false,claim};
  throw claimFail('held_by_other_group',claim);
 }
 // An archived drama is restored by a lead, an administrator or the owner before anyone takes it.
 if(dramaRow(db,key)?.archived_at)throw archivedFail();
 // Two people selecting at once: the primary key lets one in, the other reads who got it.
 try{db.prepare('INSERT INTO script_claims(drama,account,claimed_at,group_lead,bot) VALUES(?,?,?,?,?)').run(key,account,now,group,bot);}
 catch(error){const won=claimAt(db,key);if(!won)throw error;throw claimFail('held_by_other_group',won);}
 return {changed:true,claim:{account,at:now,group,bot}};
}
/**
 * Give a drama up, or take it away from the person who had it.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {{id:number,account:string,now:number,force?:boolean}} input Any script of the drama, who is releasing and the time (its 30 days start again); `force` releases someone else's claim.
 * @returns {{changed:boolean,claim:{account:string,at:number}|null}} The claim before, null when there was none.
 */
export function releaseClaim(db,{id,account,now,force=false}){
 scriptExists(db,id);
 const key=claimKeyOf(db,id),claim=claimAt(db,key);
 if(!claim)return {changed:false,claim:null};
 refuseOthers(claim,account,force);
 db.prepare('DELETE FROM script_claims WHERE drama=?').run(key);
 markFree(db,key,now);
 return {changed:true,claim};
}
/**
 * Release the dramas an account holds when the account stops using the console. A drama whose group has a live task
 * row for it stays held (owner 12-03: the task table is the queue and the group keeps working on it; pages mark the
 * selector 已停用); every other one counts as free from `now`, so its 30 days start again, and a drama that is archived
 * keeps its archived state and gets no new free time. Other accounts' holds are left alone.
 * @param {DatabaseSync} db Database with `scriptsSchema` (and the task table when the console has one).
 * @param {{account:string,now:number}} input The account and when its holds end.
 * @returns {{drama:string,scriptId:number|null,claimedAt:number}[]} The holds released, with one script of each
 * drama; empty when the account held none or every one has a live row.
 */
export function releaseClaimsOf(db,{account,now}){
 return transaction(db,()=>{
  const claims=db.prepare('SELECT drama,claimed_at FROM script_claims WHERE account=? ORDER BY drama').all(account);
  if(!claims.length)return [];
  const chain=new Map(db.prepare('SELECT id,parent_id,drama_key FROM scripts').all().map(row=>[row.id,row])),scriptOf=new Map();
  for(const row of chain.values()){const key=rootKey(id=>chain.get(id),row.id);if(key&&!scriptOf.has(key))scriptOf.set(key,row.id);}
  const working=new Set(hasTable(db,'tasks')?db.prepare('SELECT DISTINCT script_id FROM tasks WHERE deleted_at IS NULL AND script_id IS NOT NULL').all().map(row=>rootKey(id=>chain.get(id),row.script_id)):[]);
  const released=[];
  for(const claim of claims){
   if(working.has(claim.drama))continue;
   db.prepare('DELETE FROM script_claims WHERE drama=?').run(claim.drama);
   if(!dramaRow(db,claim.drama)?.archived_at)markFree(db,claim.drama,now);
   released.push({drama:claim.drama,scriptId:scriptOf.get(claim.drama)??null,claimedAt:claim.claimed_at});
  }
  return released;
 });
}
/**
 * Give a drama to another person and their group, or clear it when `to` is null. Rights are the caller's to check.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {{id:number,to:string|null,group?:string|null,now:number}} input Any script of the drama, the account to hold it (null clears), the group it is held for and the time.
 * @returns {{changed:boolean,claim:{account:string,at:number,group:string|null}|null}} The hold as it stands afterwards.
 */
export function assignClaim(db,{id,to,group=null,now}){
 scriptExists(db,id);
 const key=claimKeyOf(db,id),claim=claimAt(db,key);
 if(to===null){if(!claim)return {changed:false,claim:null};db.prepare('DELETE FROM script_claims WHERE drama=?').run(key);markFree(db,key,now);return {changed:true,claim:null};}
 if(!claim&&dramaRow(db,key)?.archived_at)throw archivedFail();
 if(claim?.account===to&&claim.group===group)return {changed:false,claim};
 db.prepare('INSERT INTO script_claims(drama,account,claimed_at,group_lead,bot) VALUES(?,?,?,?,NULL) ON CONFLICT(drama) DO UPDATE SET account=excluded.account,claimed_at=excluded.claimed_at,group_lead=excluded.group_lead,bot=NULL').run(key,to,now,group);
 return {changed:true,claim:{account:to,at:now,group,bot:null}};
}

/**
 * Kinds that hold one fixed value or none (owner 11-30, 换梗方案 §5 第 2 项): 上线平台 says where a script may go out, 授权
 * whether the rights to its source are in hand. They share the tag tables, their log, undo and restore with the free
 * kinds, are set only by people or a hand-in, and are never guessed.
 */
export const CHOICES=Object.freeze({release:Object.freeze({hongguo:'只上红果',all:'全平台'}),license:Object.freeze({none:'未授权',pending:'待授权',granted:'已授权'}),
 // 风格 (owner 12-07): the data station's 大类 ids with its default names (categories.mjs). A person, Muse's hand-in, a transcription folder's
 // description and the system's 「系统推断」 (category-plan.mjs) write it; the 受众 guess never touches it.
 category:Object.freeze(Object.fromEntries(DEFAULT_CATEGORIES.map(item=>[item.id,item.label])))});
/**
 * The library filters of a page or API query: `source` 来源, `method` 做法, `pending` (来源、做法 or 上一版 missing), `kind`,
 * `platform`, `group`, `tag`, `genre`, `audience` (or 'unset'), `base`, `spend`, `release`, `license` and `category` (风格:
 * `manju`, `ai`, `real` or 'unset'); unknown values are dropped. The older 受众分组 `segment` (an id such as 甲, a name, or 'unset') is read as the `audience` it became.
 * @param {URLSearchParams} params Query.
 * @param {{segments:{id:string,name:string}[]}|null} [segments] Audience groups, to read an older `segment` id.
 * @returns {{source?:string,from?:string,method?:string,pending?:true,kind?:string,platform?:string,group?:string,tag?:string,genre?:string,audience?:string,base?:true,spend?:string,release?:string,license?:string,category?:string}} Filters for `listScripts`.
 */
export function libraryFilters(params,segments=null){
 const text=name=>{const value=(params.get(name)??'').trim();return value&&value.length<=100&&!/[\x00-\x1f\x7f]/.test(value)?value:undefined;};
 const segment=text('segment');
 const audience=text('audience')??(segment==='unset'?'unset':segment?segments?.segments.find(item=>item.id===segment||item.name===segment)?.name??segment:undefined);
 return {source:Object.hasOwn(SOURCES,params.get('source')??'')?params.get('source'):undefined,from:Object.hasOwn(FROM_LABELS,params.get('from')??'')?params.get('from'):undefined,method:text('method'),pending:['1','true'].includes(params.get('pending'))||undefined,
  kind:SCRIPT_KINDS.includes(params.get('kind'))?params.get('kind'):undefined,platform:text('platform'),group:text('group'),tag:text('tag'),
  spend:Object.hasOwn(SPEND_RANGES,params.get('spend')??'')?params.get('spend'):undefined,genre:text('genre'),audience,base:['1','true'].includes(params.get('base'))||undefined,
  // A choice is read by its code; 风格 also by the names Muse writes (漫剧, AI剧, 真人剧).
  ...Object.fromEntries(Object.keys(CHOICES).map(kind=>{const raw=params.get(kind)??'',value=kind==='category'&&raw!=='unset'?categoryId(raw)??'':raw;return [kind,value==='unset'||Object.hasOwn(CHOICES[kind],value)?value:undefined];}))};
}

/**
 * The script library list. `status` keeps states of `stateOf`; `mine` the scripts an account made or saved a version of;
 * `only` one script by id, as the list shows it (archived and unofficial ones too); `groups` the dramas held for any of these groups (我们组的); `free` the dramas nobody holds (没人做); `sourceClass` one
 * key of `SOURCE_CLASSES`; `pin` a script shown first on the first page whatever the sort (the one just uploaded);
 * `archived: 'only'` just archived dramas; `q` matches title, work id or the
 * original drama's title; `kind` keeps one 做法; `platform` one platform (the script's, else its drama's); `group` the
 * scripts made in that group; `tag` the scripts carrying that tag value in any kind; `spend` a key of `SPEND_RANGES`;
 * `genre` and `audience` one tag value of that kind (`audience` 'unset' finds the scripts with none); `base` only official
 * scripts and transcriptions (a base to work from); `source` the scripts whose first version has that 来源 (a script made
 * from another counts its first version's); `method` one 做法; `pending` the scripts whose 来源, 做法 or 上一版 is missing;
 * `from` one key of `FROM_LABELS`; `shelf` 'library' leaves out the raw scripts that wait in 储备 (`reserveIds`) and
 * 'reserve' keeps only them;
 * `release` and `license` one code of `CHOICES`, or 'unset'; `heat` maps work id or title to a rank;
 * `cursor` is the offset of the page (the `next` of the previous page).
 * @param {DatabaseSync} db Database with `scriptsSchema` (and `originsSchema` when `tag`, `release` or `license` is given).
 * @param {object} [options] Filters, sort and page.
 * @returns {{rows:object[],next:string|null,offset:number,size:number,total:number}} One page of rows, the next page's cursor, where this page starts, the page size and how many rows match; each row carries `reserve` (whether it waits in 储备), `release` and `license` (a value, or null when unset or without `originsSchema`), its tags by kind, its `lineage` (`lineageReader`) and who saved its current version (`submitted_by`, `submitted_account`, `submitted_bot`).
 */
export function listScripts(db,{status,q,sort='finished',limit=50,cursor,heat,all=false,only,mine,groups,free=false,sourceClass,pin,archived,kind,platform,group,tag,spend,release,license,category,genre,audience,base,source,method,pending,from,shelf}={}){
 const links=officials(db);
 // Claims belong to dramas: read every script's chain and every claim once.
 const chain=new Map(db.prepare('SELECT id,parent_id,drama_key FROM scripts').all().map(row=>[row.id,row]));
 const claims=new Map(db.prepare('SELECT drama,account,claimed_at,group_lead,bot FROM script_claims').all().map(row=>[row.drama,holdOf(row)]));
 const claimOfRow=id=>claims.get(rootKey(key=>chain.get(key),id))??null;
 // Archived dramas leave the list; a search finds them, and `archived: 'only'` lists just them.
 const shelved=new Set(db.prepare('SELECT drama FROM script_dramas WHERE archived_at IS NOT NULL').all().map(row=>row.drama));
 const archivedRow=id=>shelved.has(rootKey(key=>chain.get(key),id));
 const clauses=[],params=[];
 const states=new Set([status].flat().filter(Boolean));
 // One row as the list shows it, whatever it is: a row a page swaps in place after acting on it.
 if(only!==undefined){clauses.push('id=?');params.push(Number(only));all=true;}
 if(mine){clauses.push('(id IN (SELECT script_id FROM script_origin WHERE made_by_account=?) OR id IN (SELECT script_id FROM script_versions WHERE account=?))');params.push(mine,mine);}
 if(q){const like='%'+String(q).replace(/[\\%_]/g,'\\$&')+'%';clauses.push("(title LIKE ? ESCAPE '\\' OR work_id LIKE ? ESCAPE '\\' OR id IN (SELECT script_id FROM script_origin WHERE drama_title LIKE ? ESCAPE '\\'))");params.push(like,like,like);}
 // 做法, 平台, 组, 标签 and the original drama's spend (owner 11-28: the library filters by each of them).
 if(SCRIPT_KINDS.includes(kind)){clauses.push('kind=?');params.push(kind);}
 if(platform){clauses.push('COALESCE(platform,(SELECT drama_platform FROM script_origin WHERE script_id=scripts.id))=?');params.push(String(platform));}
 if(group){clauses.push('id IN (SELECT script_id FROM script_origin WHERE group_name=?)');params.push(String(group));}
 if(tag){clauses.push('id IN (SELECT script_id FROM script_tags WHERE value=?)');params.push(String(tag));}
 // 题材 and 受众 by kind, and 有底子: an official script (剧壳, 剧变) or a transcription.
 if(audience==='unset')clauses.push("id NOT IN (SELECT script_id FROM script_tags WHERE kind='audience')");
 for(const [kind,value] of [['genre',genre],['audience',audience==='unset'?undefined:audience]])if(value){clauses.push(`id IN (SELECT script_id FROM script_tags WHERE kind='${kind}' AND value=?)`);params.push(String(value));}
 if(base)clauses.push("kind IN ('shell','jubian','transcribe')");
 // 上线平台 and 授权 (choice kinds of the tag tables); 'unset' finds the scripts nobody has set it on.
 for(const [kind,value] of [['release',release],['license',license],['category',category]]){
  if(!value)continue;
  if(value==='unset')clauses.push(`id NOT IN (SELECT script_id FROM script_tags WHERE kind='${kind}')`);
  else{clauses.push(`id IN (SELECT script_id FROM script_tags WHERE kind='${kind}' AND value=?)`);params.push(String(value));}
 }
 // A database without the tag tables (originsSchema) has no choices to show.
 // 风格 also says who set it and whether it is an inference (`category_by`, `category_inferred`), for 「系统推断」 and 「Muse 推断」.
 const choiceColumns=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='script_tags'").get()
  ?Object.keys(CHOICES).map(kind=>`(SELECT value FROM script_tags WHERE script_id=scripts.id AND kind='${kind}') ${kind}`).join(',')
   +",(SELECT by FROM script_tags WHERE script_id=scripts.id AND kind='category') category_by,(SELECT inferred FROM script_tags WHERE script_id=scripts.id AND kind='category') category_inferred"
  :Object.keys(CHOICES).map(kind=>`NULL ${kind}`).join(',')+',NULL category_by,NULL category_inferred';
 const lineageOf=lineageReader(db),tagsOf=tagReader(db),raw=reserveIds(db);
 const range=SPEND_RANGES[spend];
 if(range){clauses.push('id IN (SELECT script_id FROM script_origin WHERE spend_fen>=? AND spend_fen<?)');params.push(range[0],range[1]);}
 // 剧本库 holds what is not raw material; a row asked for by id, and the one just uploaded, show wherever they belong.
 const onShelf=row=>!shelf||only!==undefined||row.id===pin||row.reserve===(shelf==='reserve');
 // A transcription goes under its drama's official script, unless that one is not on this shelf to hold it.
 const standsAlone=row=>row.officialId===null||shelf==='library'&&raw.has(row.officialId);
 const rows=db.prepare(`SELECT id,script_key,title,platform,work_id,kind,style,episodes,episodes_total,duration_seconds,chars,words,status,final_by,final_basis,final_version,source,source_ref,created_at,updated_at,current_version,drama_key,parent_id,origin_json,(SELECT submitted_by FROM script_versions WHERE script_id=scripts.id AND number=scripts.current_version) submitted_by,(SELECT account FROM script_versions WHERE script_id=scripts.id AND number=scripts.current_version) submitted_account,(SELECT coalesce(bot,CASE WHEN source='muse' THEN scripts.source_ref END) FROM script_versions WHERE script_id=scripts.id AND number=scripts.current_version) submitted_bot,${choiceColumns} FROM scripts${clauses.length?' WHERE '+clauses.join(' AND '):''}`).all(...params)
  .map(row=>({...row,state:stateOf(row),officialId:officialOf(row,links),claim:claimOfRow(row.id),archived:archivedRow(row.id),reserve:raw.has(row.id),cpm:charsPerMinute({chars:row.chars,durationSeconds:row.duration_seconds}),heat:heat?(heat.get(row.work_id)??heat.get(row.title)??null):null,
   lineage:lineageOf(row.id),tags:tagsOf(row.id)}))
  .filter(row=>(!source||row.lineage.origin.source===source)&&(!method||row.lineage.method?.value===method)&&(!pending||row.lineage.pending!==null)&&(!sourceClass||sourceClassOf(row.lineage)===sourceClass)&&(!from||row.lineage.from.kind===from))
  .filter(row=>onShelf(row)&&(!states.size||states.has(row.state))&&(!groups||groups.has(row.claim?.group))&&(!free||!row.claim)&&(all||mine||groups||standsAlone(row)||row.id===pin)
   &&(archived==='only'?row.archived:!row.archived||!!q||all));
 const order=SORTS.includes(sort)?sort:'finished';
 rows.sort((a,b)=>(b.id===pin)-(a.id===pin)||officialRank(b.kind)-officialRank(a.kind)||(order==='heat'?(a.heat??1e9)-(b.heat??1e9)||b.updated_at-a.updated_at||a.id-b.id
  :order==='chars'?(b.words??0)-(a.words??0)||a.id-b.id:b.updated_at-a.updated_at||b.id-a.id));
 const size=Math.min(Math.max(Math.floor(Number(limit))||50,1),50),offset=/^\d{1,9}$/.test(cursor??'')?Number(cursor):0;
 return {rows:rows.slice(offset,offset+size),next:offset+size<rows.length?String(offset+size):null,offset,size,total:rows.length};
}

const hasTable=(db,name)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

/**
 * 来源, 做法 and 上一版 of every script, read once for a list or a page. A script made from another (it has a 做法) takes its
 * 来源 and original drama from the first version up its 上一版 chain. `pending` names what is missing: `source` for a first
 * version without a 来源, with the platform-less `video`, or with a station 来源 but no work; `method` for a script with a
 * 上一版 but neither; `parent` for a 做法 without a 上一版. `from` is 来源 as the pages show it (`FROM_LABELS`; `kind`
 * null when nothing says): for `drama` its name in `title` (`named` false when it is only the first version's own title),
 * and its data station work where known; `mark` is the stored 来源 it was read from.
 * @param {DatabaseSync} db Database with `scriptsSchema` (`originsSchema` for 来源 and 做法).
 * @returns {(id:number)=>{source:{value:string,by:string,inferred:boolean}|null,method:{value:string,by:string,inferred:boolean}|null,parent:{id:number,title:string|null,version:number|null,inferred:boolean}|null,root:{id:number,title:string}|null,origin:{source:string|null,drama:{title:string|null,workId:string|null,platform:string|null}|null},pending:'source'|'method'|'parent'|null,from:{kind:'original'|'purchase'|'drama'|null,title:string|null,named:boolean,workId:string|null,platform:string|null,mark:{value:string,by:string,inferred:boolean}|null}}|null} Reader by script id.
 */
export function lineageReader(db){
 const scripts=new Map(db.prepare('SELECT s.id,s.title,s.kind,s.platform,s.work_id,s.parent_id,s.parent_version,s.parent_inferred,o.drama_title,o.drama_work_id,o.drama_platform FROM scripts s LEFT JOIN script_origin o ON o.script_id=s.id').all().map(row=>[row.id,row]));
 const marks=new Map();
 if(hasTable(db,'script_tags'))for(const row of db.prepare("SELECT script_id,kind,value,by,inferred FROM script_tags WHERE kind IN ('source','method')").all()){
  const mark=marks.get(row.script_id)??{};mark[row.kind]={value:row.value,by:row.by,inferred:!!row.inferred};marks.set(row.script_id,mark);
 }
 // A script nobody gave a 来源 or 做法 yet (an import or a folder copy since the last start) reads as the migration would fill it.
 const markOf=id=>{
  const found=marks.get(id);if(found)return found;
  const row=scripts.get(id),platform=row.drama_platform??row.platform??(row.work_id?.includes(':')?row.work_id.split(':')[0]:null);
  const source=sourceFor(row.kind,platform,!!row.parent_id),method=source?null:METHOD_CODES[row.kind]??null;
  return {...source?{source:{value:source,by:'system',inferred:false}}:{},...method?{method:{value:method,by:'system',inferred:false}}:{}};
 };
 const rootOf=id=>{const seen=new Set([id]);let row=scripts.get(id);while(row.parent_id&&scripts.has(row.parent_id)&&!seen.has(row.parent_id)&&seen.size<50){seen.add(row.parent_id);row=scripts.get(row.parent_id);}return row;};
 return id=>{
  const row=scripts.get(id);
  if(!row)return null;
  const own=markOf(id),parent=row.parent_id?scripts.get(row.parent_id)??null:null,root=rootOf(id),first=markOf(root.id);
  const source=own.method?null:own.source??null;
  const drama=root.drama_title||root.drama_work_id?{title:root.drama_title??null,workId:root.drama_work_id??null,platform:root.drama_platform??null}:null;
  const pending=own.method?row.parent_id?null:'parent':source?source.value==='video'||WORK_SOURCES[source.value]&&!row.drama_work_id?'source':null:row.parent_id?'method':'source';
  return {source,method:own.method??null,parent:row.parent_id?{id:row.parent_id,title:parent?.title??null,version:row.parent_version??null,inferred:!!row.parent_inferred}:null,
   root:root.id===id?null:{id:root.id,title:root.title},origin:{source:(root.id===id?source:first.method?null:first.source)?.value??null,drama},pending,from:fromOf(row,root,own.source??first.source??null)};
 };
}
// 来源 as the pages show it: what was said on this script, else on its first version. A named drama is the script's own,
// else the first version's; one made from video or an import that never named it is the drama its first version is titled.
function fromOf(row,root,mark){
 const value=mark?.value??null,none={title:null,named:false,workId:null,platform:null,script:null};
 if(value==='original'||value==='purchase')return {kind:value,...none,mark};
 const title=row.drama_title??root.drama_title??null,workId=row.drama_work_id??root.drama_work_id??null;
 if(!title&&!workId&&(!value||value==='other'))return {kind:null,...none,mark};
 return {kind:'drama',title:title??root.title,named:!!title,workId,platform:row.drama_platform??root.drama_platform??(workId?.includes(':')?workId.split(':')[0]:null),
  // The first version when it is a transcription or 剧壳 import: what 储备 is searched by without a station work.
  script:RAW_KINDS.includes(root.kind)?root.id:null,mark};
}

/**
 * Every script's 受众, 题材 and 标签 at once, oldest first, with who added each.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @returns {(id:number)=>{genre:{value:string,by:string}[],audience:{value:string,by:string}[],custom:{value:string,by:string}[]}} Reader by script id.
 */
export function tagReader(db){
 const all=new Map();
 if(hasTable(db,'script_tags'))for(const row of db.prepare("SELECT script_id,kind,value,by FROM script_tags WHERE kind IN ('genre','audience','custom') ORDER BY at,rowid").all()){
  const entry=all.get(row.script_id)??{genre:[],audience:[],custom:[]};entry[row.kind].push({value:row.value,by:row.by});all.set(row.script_id,entry);
 }
 return id=>all.get(id)??{genre:[],audience:[],custom:[]};
}

/**
 * Every script of one family: the first version up the 上一版 chain of `id` and everything made from it, for the 溯源 page.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {number} id Any script of the family.
 * @returns {{root:number,nodes:{id:number,title:string,parent:number|null,version:number|null,inferred:boolean,depth:number,kind:string|null,current_version:number,updated_at:number,submitted_by:string|null}[]}|null} Nodes in depth order (at most 200), or null when the script does not exist.
 */
export function familyOf(db,id){
 const rows=new Map(db.prepare(`SELECT id,title,kind,source,parent_id,parent_version,parent_inferred,current_version,updated_at,(SELECT submitted_by FROM script_versions v WHERE v.script_id=scripts.id AND v.number=scripts.current_version) submitted_by,(SELECT account FROM script_versions v WHERE v.script_id=scripts.id AND v.number=scripts.current_version) submitted_account,(SELECT coalesce(v.bot,CASE WHEN v.source='muse' THEN scripts.source_ref END) FROM script_versions v WHERE v.script_id=scripts.id AND v.number=scripts.current_version) submitted_bot FROM scripts`).all().map(row=>[row.id,row]));
 if(!rows.has(id))return null;
 let root=id;const seen=new Set([id]);
 while(rows.get(root).parent_id&&rows.has(rows.get(root).parent_id)&&!seen.has(rows.get(root).parent_id)){root=rows.get(root).parent_id;seen.add(root);}
 const kids=new Map();for(const row of rows.values())if(row.parent_id&&row.id!==row.parent_id)kids.set(row.parent_id,[...kids.get(row.parent_id)??[],row]);
 const nodes=[],placed=new Set([root]);let level=[rows.get(root)];
 for(let depth=0;level.length&&nodes.length<200;depth++){
  for(const row of level)nodes.push({id:row.id,title:row.title,kind:row.kind,parent:depth?row.parent_id:null,version:depth?row.parent_version??null:null,inferred:!!row.parent_inferred&&depth>0,depth,current_version:row.current_version,updated_at:row.updated_at,submitted_by:row.submitted_by,source:row.source,submitted_account:row.submitted_account,submitted_bot:row.submitted_bot});
  level=level.flatMap(row=>(kids.get(row.id)??[]).filter(kid=>!placed.has(kid.id)&&placed.add(kid.id))).sort((a,b)=>a.id-b.id);
 }
 return {root,nodes:nodes.slice(0,200)};
}

/**
 * Page header figures over all scripts, or with `shelf` over those of 剧本库 ('library') or 储备 ('reserve').
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @returns {{final:number,episodes:number,chars:number,words:number,sample:number,medianCpm:number|null,lowDensity:number}} Final count, episode and character totals over all scripts, how many scripts have a duration, median chars/min and how many of those fall under LOW_DENSITY.
 */
export function scriptStats(db,{shelf}={}){
 const raw=shelf?reserveIds(db):null;
 const rows=db.prepare('SELECT id,status,episodes,chars,words,duration_seconds FROM scripts').all().filter(row=>!raw||raw.has(row.id)===(shelf==='reserve'));
 const cpms=rows.map(row=>charsPerMinute({chars:row.chars,durationSeconds:row.duration_seconds})).filter(value=>value!==null).sort((a,b)=>a-b);
 const mid=cpms.length>>1;
 return {final:rows.filter(row=>row.status==='final').length,episodes:rows.reduce((sum,row)=>sum+row.episodes,0),chars:rows.reduce((sum,row)=>sum+row.chars,0),words:rows.reduce((sum,row)=>sum+(row.words??0),0),
  sample:cpms.length,medianCpm:cpms.length?(cpms.length%2?cpms[mid]:(cpms[mid-1]+cpms[mid])/2):null,lowDensity:cpms.filter(value=>value<LOW_DENSITY).length};
}

/**
 * One script with its version list.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {number} id Script id.
 * @returns {{script:object,versions:{number:number,chars:number,sha256:string,submitted_by:string|null,account:string|null,changed:number[]|null,submitted_at:number,source:string|null,episodes:number}[],related:{id:number,title:string,kind:string|null,status:string,episodes:number}[],children:{id:number,title:string,kind:string|null,version:number|null,inferred:boolean}[],originRecord:object|null,lineage:object[]}|null} Row (with `state`, and the 剧壳 import details in `origin`), versions newest first with the episodes each changed, the scripts of the same drama (an official script lists its transcriptions, a transcription its official script), the scripts made from this one, where it came from and the scripts it was made from; or null.
 */
export function getScript(db,id){
 const script=db.prepare('SELECT * FROM scripts WHERE id=?').get(Number(id));
 if(!script)return null;
 const versions=db.prepare(`SELECT number,chars,words,sha256,submitted_by,account,CASE WHEN number=? AND source='muse' THEN coalesce(bot,?) ELSE bot END bot,changed_json,reminders_json,allowed_by,submitted_at,source,json_array_length(episodes_json) episodes FROM script_versions WHERE script_id=? ORDER BY number DESC`).all(script.current_version,script.source_ref,script.id)
  .map(({changed_json,reminders_json,...row})=>({...row,changed:changed_json?JSON.parse(changed_json):null,reminders:reminders_json?JSON.parse(reminders_json):null}));
 const children=db.prepare('SELECT id,title,kind,parent_version version,coalesce(parent_inferred,0) inferred FROM scripts WHERE parent_id=? AND id<>? ORDER BY created_at').all(script.id,script.id).map(row=>({...row,inferred:!!row.inferred}));
 let origin=null;try{origin=JSON.parse(script.origin_json??'null');}catch{/* shown without its origin */}
 const links=officials(db),short=row=>({id:row.id,title:row.title,kind:row.kind,status:row.status,episodes:row.episodes});
 // An official script lists its transcriptions and the other source's official script of the same drama.
 const related=OFFICIAL_KINDS.includes(script.kind)
  ?[...db.prepare("SELECT id,title,kind,status,episodes,work_id,drama_key FROM scripts WHERE id<>? AND kind IN ('shell','jubian') AND kind<>? AND drama_key=? ORDER BY kind='shell' DESC,updated_at DESC").all(script.id,script.kind,script.drama_key??'').map(short),
   ...db.prepare("SELECT id,title,kind,status,episodes,work_id,drama_key FROM scripts WHERE id<>? AND (kind IS NULL OR kind='transcribe') ORDER BY updated_at DESC").all(script.id)
    .filter(row=>{const official=officialOf(row,links);return official===script.id||official!==null&&script.kind==='jubian'&&row.drama_key===script.drama_key;}).map(short)]
  :[officialOf(script,links)].filter(id=>id!==null).map(id=>short(db.prepare('SELECT id,title,kind,status,episodes FROM scripts WHERE id=?').get(id)));
 const {origin:originRecord,lineage}=originRecordOf(db,script.id);
 return {script:{...script,state:stateOf(script),claim:claimOfScript(db,script.id),archived:archiveOfScript(db,script.id),origin,cpm:charsPerMinute({chars:script.chars,durationSeconds:script.duration_seconds})},versions,related,children,originRecord,lineage};
}

/**
 * Episodes of one version, read on demand.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {number} id Script id.
 * @param {number|null} version Version number; null or undefined means the current one.
 * @param {number} from First episode order wanted.
 * @param {number} count How many (at most 20).
 * @returns {{version:number,total:number,episodes:{order:number,title:string,content:string}[]}|null} Page of episodes, or null when the script or version does not exist.
 */
export function getEpisodes(db,id,version,from,count){
 const script=db.prepare('SELECT current_version FROM scripts WHERE id=?').get(Number(id));
 if(!script)return null;
 const number=version??script.current_version;
 const row=db.prepare('SELECT episodes_json FROM script_versions WHERE script_id=? AND number=?').get(Number(id),number);
 if(!row)return null;
 const all=JSON.parse(row.episodes_json);
 const size=Math.min(Math.max(Math.floor(Number(count))||PAGE_MAX,1),PAGE_MAX);
 return {version:number,total:all.length,episodes:all.filter(episode=>episode.order>=(Number(from)||0)).slice(0,size)};
}

/**
 * Copy every folder-library drama into the store once as version 1 (`source='folder'`); dramas already present are skipped, and folders are never changed or deleted.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {ReturnType<typeof createFolderLibrary>} library Folder library.
 * @returns {{copied:number,skipped:number,empty:number}} Counts; `empty` are folders without any episode file.
 */
export function copyFolderLibrary(db,library){
 let copied=0,skipped=0,empty=0;
 for(const {folder,info,mtime} of library.list()){
  const key='folder:'+folder;
  if(db.prepare('SELECT 1 FROM scripts WHERE script_key=?').get(key)){skipped++;continue;}
  const orders=library.orders(folder)??[],episodes=[];
  for(let at=0;at<orders.length;at+=PAGE_MAX)episodes.push(...library.episodes(folder,orders[at],PAGE_MAX));
  if(!episodes.length){empty++;continue;}
  addVersion(db,{scriptKey:key,meta:{title:info?.title??folder,platform:info?.platform,workId:info?.workId,status:info?.status??'missing',episodesTotal:info?.episodesTotal,durationSeconds:info?.durationSeconds},
   episodes,submittedBy:info?.by,submittedAt:info?.finalizedAt?Date.parse(info.finalizedAt):mtime,source:'folder',sourceRef:folder});
  copied++;
 }
 return {copied,skipped,empty};
}

const ORIGIN_COLUMNS=['drama_title','drama_platform','drama_work_id','video_url','made_by_account','made_by_bot','group_name','episodes_scope','spend_fen','spend_through','spend_fetched_at','heat_rank','heat_value','heat_fetched_at'];

/**
 * Record where a script came from. Given fields replace the stored ones; absent or null fields keep what is stored.
 * The state is known when the original drama, the parent script or an original kind is known, otherwise unknown (出处不明).
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {number} scriptId Script.
 * @param {Partial<Record<string,string|number|null>>} fields Columns of `script_origin`.
 * @param {number} now Time.
 * @returns {object} The stored row.
 */
export function setOrigin(db,scriptId,fields,now){
 const current=db.prepare('SELECT * FROM script_origin WHERE script_id=?').get(scriptId)??{};
 const next=Object.fromEntries(ORIGIN_COLUMNS.map(column=>[column,fields[column]!==undefined&&fields[column]!==null?fields[column]:current[column]??null]));
 const script=db.prepare('SELECT kind,parent_id FROM scripts WHERE id=?').get(scriptId);
 const state=next.drama_work_id||next.drama_title||script?.parent_id||script?.kind==='original'?'known':'unknown';
 db.prepare(`INSERT INTO script_origin(script_id,${ORIGIN_COLUMNS.join(',')},state,updated_at) VALUES(?,${ORIGIN_COLUMNS.map(()=>'?').join(',')},?,?)
  ON CONFLICT(script_id) DO UPDATE SET ${ORIGIN_COLUMNS.map(column=>column+'=excluded.'+column).join(',')},state=excluded.state,updated_at=excluded.updated_at`)
  .run(scriptId,...ORIGIN_COLUMNS.map(column=>next[column]),state,now);
 return db.prepare('SELECT * FROM script_origin WHERE script_id=?').get(scriptId);
}

/**
 * Where a script came from and the chain of scripts it was made from, nearest first (at most 10 steps).
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {number} scriptId Script.
 * @returns {{origin:object|null,lineage:Array<{id:number,title:string,kind:string|null,version:number|null,inferred:boolean}>}} Origin row (null before anything was recorded) and lineage; `inferred` marks a parent the server guessed from the drama.
 */
export function originRecordOf(db,scriptId){
 const origin=db.prepare('SELECT * FROM script_origin WHERE script_id=?').get(scriptId)??null;
 const lineage=[],seen=new Set([scriptId]);
 let row=db.prepare('SELECT parent_id,parent_version,parent_inferred FROM scripts WHERE id=?').get(scriptId);
 while(row?.parent_id&&!seen.has(row.parent_id)&&lineage.length<10){
  const parent=db.prepare('SELECT id,title,kind,parent_id,parent_version,parent_inferred FROM scripts WHERE id=?').get(row.parent_id);
  if(!parent)break;
  lineage.push({id:parent.id,title:parent.title,kind:parent.kind,version:row.parent_version??null,inferred:!!row.parent_inferred});seen.add(parent.id);row=parent;
 }
 return {origin,lineage};
}

const HAND_IN_KINDS=SCRIPT_KINDS.filter(kind=>!OFFICIAL_KINDS.includes(kind));
const MADE_FROM=new Set(['swap','adapt','refine']);
const handInFail=code=>Object.assign(Error(code),{status:400});

/**
 * A script handed in by Muse (POST /console/api/scripts). New script, or a new version of one the account made
 * (administrators may add to any). A new script goes into the library only (owner 12-11): nobody holds its drama and no
 * group's task table gets it until someone selects it, a Bot with `scripts.claim` too. For 换梗, 改编 and 精修 the parent is the script and version it was made from; when
 * the tool does not know them, the latest transcription or official script of `drama.workId` is taken and marked inferred.
 * A version added to a script without a `parent` keeps the script's own, and the result's `parent` is that one.
 * `scope` 'episodes' says the delivery holds only some episodes of the parent. Who made it and the group come from the
 * signed-in account; spend, heat and the video entry are filled by the server later.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {{body:object,account:string,accountName:string,group:string|null,canEditAny:boolean,now:number,members?:Set<string>}} input Parsed JSON body and the caller; `group` is the name written as the script's maker's group, `members` the accounts the caller leads.
 * @returns {{id:number,version:number,created:boolean,kind:string,parent:{scriptId:number,version:number,inferred:boolean}|null}} What was stored.
 */
/** Most reminders, and characters of each and of the name, a hand-in keeps with its version. */
const NOTES_MAX=20,NOTE_CHARS=300,ALLOWED_BY_CHARS=100;
/**
 * The reminders and the name of who allowed a hand-in, as they are kept: only what is text, cut to length.
 * @param {object} body The hand-in's body.
 * @returns {{reminders:string[],allowedBy:string|null}|null} Nothing when the hand-in names no reminder.
 */
export function handInNotes(body){
 const reminders=Array.isArray(body?.reminders)?body.reminders.filter(item=>typeof item==='string'&&item.trim()).slice(0,NOTES_MAX).map(item=>item.trim().slice(0,NOTE_CHARS)):[];
 if(!reminders.length)return null;
 const by=typeof body.allowedBy==='string'?body.allowedBy.trim().slice(0,ALLOWED_BY_CHARS):'';
 return {reminders,allowedBy:by||null};
}

export function handIn(db,{body,account,accountName,group,canEditAny,now,members=new Set()}){
 if(!body||typeof body!=='object'||Array.isArray(body))throw handInFail('invalid_body');
 // A hand-in is a draft unless it says otherwise: 定稿 is a person's confirmed act (owner 11-29), and a final script takes no more versions.
 const {title,status='checking',scope='whole',parent,bot,episodes,scriptId}=body;
 // `work` is the data station work of a transcription; `drama` is its older name.
 const drama=body.work??body.drama,adding=scriptId!==undefined&&scriptId!==null;
 let {kind,source=null,method=null}=body;
 if(!textOk(title,200))throw handInFail('invalid_title');
 // 来源 and 做法 (owner 11-30): a first version names its 来源, a script made from another its 做法 and 上一版, which it
 // takes its 来源 from; a version added to a script keeps that script's. The older `kind` is still read.
 if(source!==null&&!HAND_IN_SOURCES.includes(source))throw handInFail('invalid_source');
 if(method!==null&&!(method=methodName(method)))throw handInFail('invalid_method');
 if(method)source=null;
 if(source||method)kind=kindFor(source,method);
 else if(kind===undefined||kind===null){if(!adding)throw handInFail('source_required');}
 else if(!HAND_IN_KINDS.includes(kind))throw handInFail('invalid_kind');
 if(!adding&&WORK_SOURCES[source]&&!drama?.workId)throw handInFail('work_required');
 if(!adding&&method&&(parent===undefined||parent===null))throw handInFail('parent_required');
 if(!['final','checking'].includes(status))throw handInFail('invalid_status');
 if(!['whole','episodes'].includes(scope))throw handInFail('invalid_scope');
 if(bot!==undefined&&bot!==null&&!textOk(bot,64))throw handInFail('invalid_bot');
 if(drama!==undefined&&drama!==null&&(typeof drama!=='object'||Array.isArray(drama)||(drama.title!==undefined&&!textOk(drama.title,200))||(drama.platform!==undefined&&!textOk(drama.platform,32))||(drama.workId!==undefined&&!textOk(drama.workId,100))))throw handInFail('invalid_drama');
 if(!Array.isArray(episodes)||!episodes.length||episodes.length>2000)throw handInFail('invalid_episodes');
 const list=episodes.map(item=>{
  if(!item||!Number.isInteger(item.order)||item.order<1||item.order>10000||typeof item.content!=='string'||!item.content.trim()||item.content.length>SHELL_EPISODE_MAX||(item.title!==undefined&&!textOk(item.title,200)))throw handInFail('invalid_episodes');
  return {order:item.order,title:item.title??`第${item.order}集`,content:item.content};
 });
 let target=null;
 if(scriptId!==undefined&&scriptId!==null){
  if(!Number.isSafeInteger(scriptId))throw handInFail('invalid_script');
  target=db.prepare('SELECT s.id,s.script_key,s.kind,s.status,o.made_by_account FROM scripts s LEFT JOIN script_origin o ON o.script_id=s.id WHERE s.id=?').get(scriptId);
  if(!target)throw Object.assign(Error('script_not_found'),{status:404});
  if(finalLocks(db,target))throw Object.assign(Error('final_locked'),{status:409});
  // Owner 11-29: its claimant, that claimant's own lead, administrators and the owner write; the maker has no say, and
  // another group's lead never does. A script nobody holds takes versions from whoever made it and their lead, as a new
  // script handed in stays unheld (owner 12-11); anyone else selects it first.
  const claim=claimOfScript(db,target.id);
  if(!canEditAny&&!claim&&target.made_by_account!==account&&!members.has(target.made_by_account))throw Object.assign(Error('claim_first'),{status:409});
  if(!canEditAny&&claim&&claim.account!==account&&!members.has(claim.account))throw claimFail('claimed_by_other',claim);
 }
 let from=null;
 if(parent!==undefined&&parent!==null){
  if(typeof parent!=='object'||!Number.isSafeInteger(parent.scriptId)||!Number.isSafeInteger(parent.version))throw handInFail('invalid_parent');
  if(target&&parent.scriptId===target.id)throw handInFail('invalid_parent');
  if(!db.prepare('SELECT 1 FROM script_versions WHERE script_id=? AND number=?').get(parent.scriptId,parent.version))throw Object.assign(Error('parent_not_found'),{status:404});
  from={scriptId:parent.scriptId,version:parent.version,inferred:false};
 }else if(MADE_FROM.has(kind)&&drama?.workId){
  const guess=db.prepare("SELECT id,current_version FROM scripts WHERE work_id=? AND kind IN ('transcribe','shell','jubian') ORDER BY kind='transcribe' DESC,kind='shell' DESC,updated_at DESC LIMIT 1").get(drama.workId);
  if(guess)from={scriptId:guess.id,version:guess.current_version,inferred:true};
 }
 // A new script joins the drama of the script it is made from, else the drama of its own title; nobody else starts
 // work on a drama someone claimed.
 const dramaOfNew=target?null:from?claimKeyOf(db,from.scriptId):dramaKey(title)?'drama:'+dramaKey(title):null;
 if(!target)refuseOthers(claimAt(db,dramaOfNew),account,!!canEditAny||members.has(claimAt(db,dramaOfNew)?.account));
 if(!target&&!canEditAny&&dramaRow(db,dramaOfNew)?.archived_at)throw archivedFail();
 const scriptKey=target?.script_key??'muse:'+randomUUID();
 const stored=addVersion(db,{scriptKey,meta:{title,kind:target?.kind??kind,status,workId:drama?.workId},episodes:list,submittedBy:accountName,account,bot:bot??null,submittedAt:now,source:'muse',sourceRef:bot??null});
 // A new draft from Muse is not final any more, even when a person had marked the script final on the web.
 if(stored.created&&status!=='final')db.prepare('UPDATE scripts SET final_by=NULL,final_at=NULL,final_basis=NULL,final_version=NULL WHERE id=?').run(stored.id);
 // Muse hands in with what the reviews said (reminders) and who in the conversation said it could go in; both stay with the
 // version, so the editor and people see later what it went in with (owner 12-07). They are notes: a malformed one is left out.
 const notes=handInNotes(body);
 if(notes&&stored.created)db.prepare('UPDATE script_versions SET reminders_json=?,allowed_by=? WHERE script_id=? AND number=?').run(JSON.stringify(notes.reminders),notes.allowedBy,stored.id,stored.version);
 // A final hand-in is a 定稿 like the web's (owner 12-07, the Agent hands final scripts in): it records who and when, so the library
 // shows who finalized it and a later folder sync keeps the status, as it keeps a person's 定稿.
 if(status==='final')db.prepare('UPDATE scripts SET final_by=?,final_at=?,final_basis=NULL,final_version=? WHERE id=?').run(account,now,stored.version,stored.id);
 if(from)db.prepare('UPDATE scripts SET parent_id=?,parent_version=?,parent_inferred=? WHERE id=?').run(from.scriptId,from.version,from.inferred?1:0,stored.id);
 // Who made a script and their group are set when it is created; a version someone else adds does not take them over.
 const platform=drama?.platform??WORK_SOURCES[source]??(drama?.workId?.includes(':')?drama.workId.split(':')[0]:undefined);
 setOrigin(db,stored.id,{drama_title:drama?.title,drama_platform:platform,drama_work_id:drama?.workId,
  made_by_account:target?undefined:account,made_by_bot:target?undefined:bot,group_name:target?undefined:group,episodes_scope:scope},now);
 // What a new script's 来源 and 做法 are (script-origins.mjs `handInLineage` stores them); an older hand-in's kind is read
 // as the migration reads it.
 const legacy=source||method?null:sourceFor(kind,platform,!!from);
 const lineage=target?null:{source:source??legacy,method:method??(source||legacy?null:METHOD_CODES[kind]??null)};
 // A version added to a script keeps that script's 上一版, which the receipt names.
 const kept=target&&!from?db.prepare('SELECT parent_id,parent_version,parent_inferred FROM scripts WHERE id=?').get(stored.id):null;
 const parentOfStored=from??(kept?.parent_id&&kept.parent_version?{scriptId:kept.parent_id,version:kept.parent_version,inferred:!!kept.parent_inferred}:null);
 return {id:stored.id,version:stored.version,created:stored.created,kind:target?.kind??kind,parent:parentOfStored,lineage};
}

/** Largest script text one web upload carries, in characters (about 3 MB of Chinese). */
export const UPLOAD_TEXT_MAX=1_000_000;
const DIGITS=new Map(Object.entries({零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9}));
const UNITS=new Map([['十',10],['百',100],['千',1000]]);
/**
 * A number written in Chinese below ten thousand (一, 十二, 一百零三, 两千), or null when it is not one.
 * @param {string} text Characters.
 * @returns {number|null} Value.
 */
function chineseNumber(text){
 let total=0,digit=null;
 for(const char of text){
  if(DIGITS.has(char)){digit=DIGITS.get(char);continue;}
  const unit=UNITS.get(char);
  if(!unit)return null;
  total+=(digit??1)*unit;digit=null;
 }
 return total+(digit??0)||null;
}
const HEADING=/^[ \t\u3000]*第[ \t\u3000]*([0-9０-９]{1,4}|[零〇一二两三四五六七八九十百千]{1,8})[ \t\u3000]*集(.*)$/u;
/**
 * Cut a pasted or uploaded script into episodes at lines starting 「第N集」 (Arabic or Chinese numerals below ten
 * thousand); a heading's line is the episode's title and the lines after it up to the next heading its text. Text
 * before the first heading is not an episode; its length is returned so the page can say it was left out.
 * @param {string} text The whole script.
 * @returns {{episodes:{order:number,title:string,content:string}[],before:number}} Episodes in order of appearance, and
 *  the characters before the first heading.
 * @throws {Error} 400 `no_episodes` when no heading is found, `duplicate_episode` (with `order`) when one number comes
 *  twice, `empty_episode` (with `order`) for a heading with no text after it.
 */
export function splitEpisodes(text){
 const lines=String(text??'').replace(/\r\n?/g,'\n').split('\n'),episodes=[],seen=new Set();
 let current=null,before=0;
 for(const line of lines){
  const heading=HEADING.exec(line);
  if(heading){
   const raw=heading[1].normalize('NFKC'),order=/^\d+$/.test(raw)?Number(raw):chineseNumber(raw);
   if(order!==null&&order>=1){
    if(seen.has(order))throw Object.assign(Error('duplicate_episode'),{status:400,order});
    seen.add(order);current={order,title:line.trim().slice(0,200),lines:[]};episodes.push(current);continue;
   }
  }
  if(current)current.lines.push(line);else before+=[...line.trim()].length;
 }
 if(!episodes.length)throw Object.assign(Error('no_episodes'),{status:400});
 return {before,episodes:episodes.map(({order,title,lines:body})=>{
  const content=body.join('\n').trim();
  if(!content)throw Object.assign(Error('empty_episode'),{status:400,order});
  return {order,title,content};
 })};
}

/**
 * Store a script a person uploads on the web (owner 12-03): a new script in the shared library, never a new version of
 * one. Retrying the same draft (`rid`) returns the script the first try stored. A title whose drama is already in the
 * library is refused unless `into` names a script of that drama (「给这部剧加一份稿」); the new script then joins it.
 * Nothing is held here: selecting it is the caller's.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {{title:string,text:string,source:string,drama?:string,rid:string,into?:number|null,account:string,accountName:string,group:string|null,mayAddToAny:boolean,heldByOthers:(claim:{account:string,group:string|null})=>boolean,now:number}} input
 *  Title, text and 来源 (one of `UPLOAD_SOURCES`; with `drama`, the name of the drama it was made from), the draft's
 *  request id (24 hex), the script of the same drama to add to, the uploader with their group's name, whether they may
 *  add to any drama (administrators), and whether a hold keeps them out.
 * @returns {{id:number,version:number,created:boolean,episodes:number,before:number,source:string}} The stored script, and
 *  the 来源 to record for it (`drama` is recorded as `other` with the drama's name in its origin).
 * @throws {Error} 400 `invalid_title`, `invalid_source`, `drama_required`, `invalid_rid`, `text_too_long` and those of
 *  `splitEpisodes`; 404 `script_not_found`; 409 `drama_exists` (with `script`, a script of that drama),
 *  `held_by_other_group` (with `claim`), `archived`.
 */
export function uploadScript(db,{title,text,source,drama,rid,into=null,account,accountName,group,mayAddToAny,heldByOthers,now}){
 const name=typeof title==='string'?title.normalize('NFC').trim():'';
 if(!textOk(name,200)||!dramaKey(name))throw handInFail('invalid_title');
 if(!UPLOAD_SOURCES.includes(source))throw handInFail('invalid_source');
 const original=source==='drama'&&typeof drama==='string'?drama.normalize('NFC').trim():'';
 if(source==='drama'&&!textOk(original,200))throw handInFail('drama_required');
 const recorded=source==='drama'?'other':source;
 if(typeof rid!=='string'||!/^[0-9a-f]{24}$/.test(rid))throw handInFail('invalid_rid');
 if(typeof text!=='string'||text.length>UPLOAD_TEXT_MAX)throw handInFail('text_too_long');
 const scriptKey='web:'+rid,again=db.prepare('SELECT id,current_version,episodes FROM scripts WHERE script_key=?').get(scriptKey);
 if(again)return {id:again.id,version:again.current_version,created:false,episodes:again.episodes,before:0,source:recorded};
 const {episodes,before}=splitEpisodes(text);
 const key='drama:'+dramaKey(name),same=db.prepare('SELECT id FROM scripts WHERE drama_key=? ORDER BY id LIMIT 1').get(dramaKey(name));
 if(same){
  const target=into===null?null:db.prepare('SELECT id FROM scripts WHERE id=?').get(into);
  if(into!==null&&!target)throw Object.assign(Error('script_not_found'),{status:404});
  if(!target||claimKeyOf(db,target.id)!==key)throw Object.assign(Error('drama_exists'),{status:409,script:same.id});
  const claim=claimAt(db,key);
  if(claim&&!mayAddToAny&&heldByOthers(claim))throw claimFail('held_by_other_group',claim);
  if(!mayAddToAny&&dramaRow(db,key)?.archived_at)throw archivedFail();
 }
 const kind=kindFor(recorded,null);
 const stored=addVersion(db,{scriptKey,meta:{title:name,kind,status:'checking'},episodes,submittedBy:accountName,account,submittedAt:now,source:'web'});
 setOrigin(db,stored.id,{made_by_account:account,group_name:group??undefined,episodes_scope:'whole',drama_title:original||undefined},now);
 return {id:stored.id,version:stored.version,created:stored.created,episodes:episodes.length,before,source:recorded};
}

/** Longest episode text that can be edited on the web, in characters. */
export const WEB_EPISODE_MAX=100_000;
const fail=(code,status)=>Object.assign(Error(code),{status});

/**
 * Save one episode edited on the web as a new version (`source` 'web'); the text before stays in the older versions.
 * Refused with 409 when the script has a newer version than the one the editor opened, so a save never drops someone
 * else's version.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {{id:number,order:number,content:string,baseVersion:number,account:string,name:string,now:number}} edit Script, episode order, the new text (line breaks are stored as \n), the version the editor saw, and who saves it.
 * @returns {{version:number,created:boolean}} The current version afterwards and whether a version was added.
 */
export function editEpisode(db,{id,order,content,baseVersion,account,name,now,force=false}){
 const text=String(content??'').replace(/\r\n?/g,'\n');
 if(!text.trim()||[...text].length>WEB_EPISODE_MAX)throw fail('invalid_content',400);
 db.exec('BEGIN IMMEDIATE');
 try{
  const script=db.prepare('SELECT * FROM scripts WHERE id=?').get(id);
  if(!script)throw fail('script_not_found',404);
  // 定稿 is final (owner 11-29): withdraw it first. `finalLocks` names the exception.
  if(finalLocks(db,script))throw fail('final_locked',409);
  assertClaimedByMe(db,id,account,{force});
  if(script.current_version!==baseVersion)throw fail('version_changed',409);
  const list=JSON.parse(db.prepare('SELECT episodes_json FROM script_versions WHERE script_id=? AND number=?').get(id,script.current_version).episodes_json);
  const at=list.findIndex(episode=>episode.order===order);
  if(at<0)throw fail('episode_not_found',404);
  let result={version:script.current_version,created:false};
  if(list[at].content!==text){
   list[at]={...list[at],content:text};
   const stored=addVersion(db,{scriptKey:script.script_key,meta:{title:script.title,dramaKey:script.drama_key??undefined},episodes:list,submittedBy:name,account,submittedAt:now,source:'web'});
   result={version:stored.version,created:stored.created};
   // Only a script from 储备 is saved while 定稿, and that first edit puts it back to 待查.
   if(stored.created&&script.status==='final')db.prepare("UPDATE scripts SET status='checking',final_by=NULL,final_at=NULL,final_basis=NULL,final_version=NULL WHERE id=?").run(id);
  }
  db.exec('COMMIT');
  return result;
 }catch(error){
  if(db.isTransaction)db.exec('ROLLBACK');
  throw error;
 }
}

/**
 * Mark a script final from the web (定稿) with who and when, for the version the person saw: when a newer version came
 * in since, nothing changes (409). A final script is left as it is; a folder without its description (缺说明) cannot
 * be marked final.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {{id:number,account:string,now:number,version:number}} input Script, who marks it, when, and the version shown.
 * @returns {{changed:boolean}} Whether the status changed.
 */
/**
 * The heading a downloaded script gives an episode: its number, and its title when that says more than the number.
 * @param {{order:number,title?:string|null}} episode Episode.
 * @returns {string} A Markdown heading line.
 */
export function episodeHeading(episode){
 // A title that begins with the episode's own number (第2集, 第2集 钩子) says it once: only what follows is the title.
 const title=String(episode.title??'').trim().replace(new RegExp(`^第\\s*0*${episode.order}\\s*集[\\s:：、.-]*`),'');
 return `# 第${episode.order}集${title===''?'':' '+title}`;
}

/**
 * Take a script back out of 定稿, so it can be worked on again (owner 11-28: 组长, administrators and the owner may).
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {{id:number,account:string,now:number}} input Script, who withdrew it and the time.
 * @returns {{changed:boolean}} Whether it was final.
 */
export function unfinalizeScript(db,{id,account,now}){
 const script=db.prepare('SELECT status FROM scripts WHERE id=?').get(id);
 if(!script)throw Object.assign(Error('script_not_found'),{status:404});
 if(script.status!=='final')return {changed:false};
 db.prepare("UPDATE scripts SET status='checking',final_by=NULL,final_at=NULL,final_basis=NULL,final_version=NULL,updated_at=max(updated_at,?) WHERE id=?").run(now,id);
 return {changed:true};
}

export function finalizeScript(db,{id,account,now,version,force=false}){
 const script=db.prepare('SELECT status,current_version FROM scripts WHERE id=?').get(id);
 if(!script)throw fail('script_not_found',404);
 assertClaimedByMe(db,id,account,{force});
 if(script.current_version!==version)throw fail('version_changed',409);
 if(script.status==='final')return {changed:false};
 if(script.status==='missing')throw fail('not_finalizable',409);
 db.prepare("UPDATE scripts SET status='final',final_by=?,final_at=?,final_basis=NULL,final_version=?,updated_at=max(updated_at,?) WHERE id=?").run(account,now,script.current_version,now,id);
 return {changed:true};
}

/** Version sources that are a person's or Muse's work in the console; a folder copy never takes their episodes back. */
export const CONSOLE_SOURCES=['web','muse'];
/**
 * The episodes a person or Muse changed in the console (web edits, Muse hand-ins) at any version, with their current
 * text. Folder sync puts them over the folder's copy every time, so no later folder copy takes a console change back.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {string} scriptKey Script.
 * @returns {Map<number,{order:number,title:string,content:string}>} Episodes by order; empty when the console changed none.
 */
export function consoleEpisodes(db,scriptKey){
 const script=db.prepare('SELECT id,current_version FROM scripts WHERE script_key=?').get(scriptKey);
 if(!script)return new Map();
 const orders=new Set();
 for(const version of db.prepare(`SELECT changed_json FROM script_versions WHERE script_id=? AND source IN (${CONSOLE_SOURCES.map(()=>'?').join(',')})`).all(script.id,...CONSOLE_SOURCES))
  for(const order of JSON.parse(version.changed_json??'[]'))orders.add(order);
 if(!orders.size)return new Map();
 const current=JSON.parse(db.prepare('SELECT episodes_json FROM script_versions WHERE script_id=? AND number=?').get(script.id,script.current_version).episodes_json);
 return new Map(current.filter(episode=>orders.has(episode.order)).map(episode=>[episode.order,episode]));
}

/**
 * Write each script's original-drama spend into its origin record from the console's copy of the gateway's per-drama
 * table (export database, `drama_spend`). A script matches by the one written form (`dramaKey`) of its original drama:
 * the recorded drama name, else the 剧壳 剧目 or 上线剧名, and only when no drama is recorded its own title. Each name
 * is looked up among the table's 剧目 first and only then among its 上线剧名. Rows whose fetch time is already stored are
 * skipped.
 * @param {DatabaseSync} db Database with `scriptsSchema`.
 * @param {DatabaseSync} records Console export database.
 * @param {number} now Time.
 * @returns {{matched:number,updated:number}} Scripts with a spend row and scripts whose spend changed.
 */
export function refreshDramaSpend(db,records,now){
 if(!records.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='drama_spend'").get())return {matched:0,updated:0};
 // A name matches a drama's 剧目 first and only then another drama's 上线剧名.
 const byDrama=new Map(),byOnline=new Map();
 for(const row of records.prepare('SELECT drama_title,online_title,spend_fen,spend_through,fetched_at FROM drama_spend').all()){
  const drama=dramaKey(row.drama_title),online=dramaKey(row.online_title);
  if(drama&&!byDrama.has(drama))byDrama.set(drama,row);
  if(online&&!byOnline.has(online))byOnline.set(online,row);
 }
 const byKey={get:key=>byDrama.get(key)??byOnline.get(key)};
 let matched=0,updated=0;
 for(const script of db.prepare('SELECT s.id,s.title,s.origin_json,o.drama_title,o.spend_fetched_at FROM scripts s LEFT JOIN script_origin o ON o.script_id=s.id').all()){
  let extra={};try{extra=JSON.parse(script.origin_json??'{}')??{};}catch{/* an unreadable 剧壳 detail only loses its extra names */}
  const names=script.drama_title?[script.drama_title,extra.originalTitle,extra.onlineTitle]:[extra.originalTitle,extra.onlineTitle,script.title];
  const row=names.map(dramaKey).map(key=>key?byKey.get(key):undefined).find(Boolean);
  if(!row)continue;
  matched++;
  if(Number(script.spend_fetched_at)===Number(row.fetched_at))continue;
  setOrigin(db,script.id,{spend_fen:Number(row.spend_fen),spend_through:row.spend_through,spend_fetched_at:Number(row.fetched_at)},now);updated++;
 }
 return {matched,updated};
}
