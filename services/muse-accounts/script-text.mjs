/** Plain text of a script file and its split into episodes, for the 剧壳 import.
 * A `.docx`, `.txt` or `.md` is read by its leading bytes: a zip is read as a docx without extra dependencies (the central directory
 * names `word/document.xml`, stored or deflated; its paragraphs become lines), anything else as UTF-8 text, or GB18030 (which covers
 * GBK) when it is not UTF-8. Other formats (old `.doc`, `.pdf`) are refused with a fixed reason. Episodes start at a line that begins
 * with 「第N集」, or at a line that is nothing but 「N集」 (Arabic or Chinese numerals).
 */
import {inflateRawSync} from 'node:zlib';

/** Refusal of a file this module cannot read; `reason` is a short fixed Chinese phrase. */
export class ScriptTextError extends Error{
 /** @param {string} reason Fixed reason. */
 constructor(reason){super(reason);this.reason=reason;}
}

const MAX_XML=64*1024*1024;

function entry(zip,name){
 // The end-of-central-directory record sits in the last 64 KiB plus 22 bytes.
 let end=-1;
 for(let at=zip.length-22;at>=Math.max(0,zip.length-65557);at--)if(zip.readUInt32LE(at)===0x06054b50){end=at;break;}
 if(end<0)throw new ScriptTextError('不是有效的 docx');
 const count=zip.readUInt16LE(end+10),start=zip.readUInt32LE(end+16);
 for(let at=start,index=0;index<count;index++){
  if(at+46>zip.length||zip.readUInt32LE(at)!==0x02014b50)throw new ScriptTextError('不是有效的 docx');
  const method=zip.readUInt16LE(at+10),compressed=zip.readUInt32LE(at+20),size=zip.readUInt32LE(at+24);
  const nameLength=zip.readUInt16LE(at+28),extra=zip.readUInt16LE(at+30),comment=zip.readUInt16LE(at+32),local=zip.readUInt32LE(at+42);
  const found=zip.toString('utf8',at+46,at+46+nameLength);
  if(found===name){
   if(size>MAX_XML)throw new ScriptTextError('docx 正文太大');
   if(local+30>zip.length||zip.readUInt32LE(local)!==0x04034b50)throw new ScriptTextError('不是有效的 docx');
   const data=local+30+zip.readUInt16LE(local+26)+zip.readUInt16LE(local+28);
   const body=zip.subarray(data,data+compressed);
   if(method===0)return body;
   if(method===8)return inflateRawSync(body,{maxOutputLength:MAX_XML});
   throw new ScriptTextError('docx 用了不支持的压缩方式');
  }
  at+=46+nameLength+extra+comment;
 }
 throw new ScriptTextError('docx 里没有正文');
}

const ENTITIES={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
const decode=text=>text.replace(/&(amp|lt|gt|quot|apos|#x[0-9a-fA-F]+|#\d+);/g,(match,name)=>name[0]==='#'?String.fromCodePoint(name[1]==='x'?parseInt(name.slice(2),16):Number(name.slice(1))):ENTITIES[name]);

/** The paragraphs of a `.docx`, one per line.
 * @param {Buffer} file Whole file.
 * @returns {string} Text with `\n` between paragraphs; tabs and line breaks inside a paragraph kept.
 * @throws {ScriptTextError} When the file is not a readable docx.
 */
export function docxText(file){
 const xml=entry(file,'word/document.xml').toString('utf8');
 const lines=[];
 for(const paragraph of xml.split(/<\/w:p>/)){
  let line='';
  for(const match of paragraph.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>|<w:cr\/>/g))
   line+=match[1]!==undefined?decode(match[1]):match[0]==='<w:tab/>'?'\t':'\n';
  lines.push(line);
 }
 return lines.join('\n').replace(/\n{3,}/g,'\n\n').trim();
}

/** Whether `scriptText` reads a file of this name, judged from its extension before anything is downloaded.
 * @param {string} name File name.
 * @returns {string|null} The fixed reason `scriptText` would give for refusing it, or null when it can be read.
 */
export function unreadableReason(name){
 const ext=(/\.([A-Za-z0-9]{1,8})$/.exec(name)?.[1]??'').toLowerCase();
 return ['docx','txt','md'].includes(ext)?null:ext?'不支持 .'+ext+' 格式':'不认识的文件格式';
}

/** The text of one script file. A zip (`PK\x03\x04`) is read as a docx whatever its name says; any other `.docx`, `.txt` or `.md`
 * is read as text, UTF-8 or else GB18030 (which covers GBK), because 剧壳 also stores plain text under a `.docx` name.
 * @param {string} name File name; its extension decides whether the file may be read at all.
 * @param {Buffer} file Whole file.
 * @returns {string} Plain text.
 * @throws {ScriptTextError} For a format this module cannot read, or bytes that are neither a docx nor text.
 */
export function scriptText(name,file){
 const refused=unreadableReason(name);
 if(refused)throw new ScriptTextError(refused);
 if(file.length>=4&&file.readUInt32LE(0)===0x04034b50)return docxText(file);
 let text;
 try{text=new TextDecoder('utf-8',{fatal:true}).decode(file).replace(/^\ufeff/,'');}
 catch(utf8Error){
  // Many Chinese scripts are saved as GBK; GB18030 decodes GBK and is the only other encoding tried.
  try{text=new TextDecoder('gb18030',{fatal:true}).decode(file);}catch(gbError){text=null;}
 }
 // Binary files (an old .doc renamed, an image) decode with NUL characters or not at all.
 if(text===null||text.includes('\0'))throw new ScriptTextError(/\.docx$/i.test(name)?'不是有效的 docx':'txt 既不是 UTF-8 也不是 GBK');
 return text.replace(/\r\n?/g,'\n').trim();
}

const DIGITS={零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
/** A positive integer written in Arabic or Chinese numerals (up to 9999), or null. */
export function episodeNumber(text){
 if(/^\d{1,4}$/.test(text))return Number(text)||null;
 if(!/^[零〇一二两三四五六七八九十百千]{1,8}$/.test(text))return null;
 let total=0,current=0;
 for(const char of text){
  if(char in DIGITS)current=DIGITS[char];
  else{const unit=char==='十'?10:char==='百'?100:1000;total+=(current||1)*unit;current=0;}
 }
 return total+current||null;
}

// An episode heading: a line that begins with 「第N集」, or a line that is only 「N集」 (「09集」, 「【10集】」), as some scripts write every
// episode after the first few. Without 第 the number must stand alone on its line, so prose such as 「50集的剧」 is never a heading.
const HEADING=/^[ \t　#*【\[]*(?:第\s*([0-9]{1,4}|[零〇一二两三四五六七八九十百千]{1,8})\s*集|([0-9]{1,4}|[零〇一二两三四五六七八九十百千]{1,8})\s*集\s*[】\]]?[ \t　]*$)/;
/** The episode number a heading line names, or null when the line is not a heading. */
const headingNumber=line=>{const match=HEADING.exec(line);return match?episodeNumber(match[1]??match[2]):null;};

/** Split a script into episodes at heading lines (「第N集…」, or a line that is only 「N集」).
 * @param {string} text Whole script.
 * @returns {{split:boolean,episodes:Array<{number:number,content:string}>,repeated:number[]}} With fewer than two headings, one episode
 *  holding everything and `split: false`. Text before the first heading joins the first episode. `repeated` lists the numbers whose
 *  heading appears more than once, in order; their parts are joined in `episodes`, and a caller that must not guess refuses them.
 */
export function splitEpisodes(text){
 const lines=text.split('\n'),starts=[];
 for(let index=0;index<lines.length;index++){const number=headingNumber(lines[index]);if(number)starts.push({index,number});}
 if(starts.length<2)return {split:false,episodes:[{number:1,content:text.trim()}],repeated:[]};
 const episodes=[],repeated=[];
 const lead=lines.slice(0,starts[0].index).join('\n').trim();
 starts.forEach((start,position)=>{
  const end=position+1<starts.length?starts[position+1].index:lines.length;
  const content=lines.slice(start.index,end).join('\n').trim();
  const known=episodes.find(item=>item.number===start.number);
  if(known){known.content+='\n\n'+content;if(!repeated.includes(start.number))repeated.push(start.number);}else episodes.push({number:start.number,content});
 });
 if(lead&&episodes.length)episodes[0].content=lead+'\n\n'+episodes[0].content;
 return {split:true,episodes,repeated};
}

const listed=numbers=>numbers.slice(0,5).join('、')+(numbers.length>5?' 等':'');
// A heading line that carries text after 「第N集」, as an outline entry does (「第1集：女主被退婚」).
const HEADING_WITH_TEXT=/^[ \t　#*【\[]*第\s*(?:[0-9]{1,4}|[零〇一二两三四五六七八九十百千]{1,8})\s*集\s*[】\]]?\s*[：:｜|、，,.．—\-\s]*\S/;

/** The episodes of one whole script, or why they cannot be made without guessing.
 * An outline is the run of headings before the numbering first goes back down, when each of them carries text after 「第N集」 and
 * only blank lines lie between consecutive headings; it stays with the text before the script, which joins the first episode.
 * Text between two such headings means the run is episode body, not an outline: each heading then counts on its own, which either
 * repeats an episode number (refused) or pairs a summary heading with the heading right after it. After it, a
 * number may appear twice only as two adjacent headings (an episode's summary heading directly before its script heading), which
 * are joined; numbers must rise with no gap (from 1 unless `fromOne` is false, for one of several scripts), since a missing heading
 * would put its text into the episode before it.
 * @param {string} text Whole script.
 * @param {{fromOne?:boolean}} [options] Whether the episodes must start at 1.
 * @returns {{split:boolean,episodes:Array<{number:number,content:string}>}|{skipped:string}} Episodes in order, or a fixed Chinese reason.
 */
function planScript(text,{fromOne=true}={}){
 const lines=text.split('\n'),starts=[];
 for(let index=0;index<lines.length;index++){const number=headingNumber(lines[index]);if(number)starts.push({index,number});}
 if(starts.length<2)return {split:false,episodes:[{number:1,content:text.trim()}]};
 let body=starts;
 const restart=starts.findIndex((start,position)=>position>0&&start.number<=starts[position-1].number);
 if(restart>1){
  const outline=starts.slice(0,restart);
  const separated=outline.every((start,position)=>position+1===outline.length||lines.slice(start.index+1,outline[position+1].index).every(line=>line.trim()===''));
  if(outline.every(start=>HEADING_WITH_TEXT.test(lines[start.index]))&&separated)body=starts.slice(restart);
 }
 const groups=[];
 for(const start of body){
  const last=groups.at(-1);
  if(last&&last.number===start.number&&last.starts.length===1)last.starts.push(start);else groups.push({number:start.number,starts:[start]});
 }
 const repeated=[...new Set(groups.filter((group,position)=>position>0&&group.number<=groups[position-1].number).map(group=>group.number))];
 if(repeated.length)return {skipped:`剧本里第 ${listed(repeated.sort((a,b)=>a-b))} 集的标题出现了不止一次，分不清哪段是正文`};
 const missing=[];for(let number=fromOne?1:groups[0].number;number<=groups.at(-1).number&&missing.length<6;number++)if(!groups.some(group=>group.number===number))missing.push(number);
 if(missing.length)return {skipped:`剧本里找不到第 ${listed(missing)} 集的标题，分集会错位`};
 const lead=lines.slice(0,body[0].index).join('\n').trim();
 const episodes=groups.map((group,position)=>{
  const end=position+1<groups.length?groups[position+1].starts[0].index:lines.length;
  return {number:group.number,content:lines.slice(group.starts[0].index,end).join('\n').trim()};
 });
 if(lead)episodes[0].content=lead+'\n\n'+episodes[0].content;
 return {split:true,episodes};
}

/** The episodes of one drama's script files, or why they cannot be imported without guessing.
 * Files with identical bytes count once. A file whose text has two or more 「第N集」 headings is a whole script, planned by its
 * outline and headings (see `planScript`); any other file is one episode, numbered by 剧壳's episode number or else by its one
 * heading. Several whole scripts are joined only when they cover different episodes with no gap, since an overlap is usually two
 * versions. Episode files are refused when two different files carry one number, when a file's heading names another number than
 * 剧壳 gives it, or when one has no number at all; a single file without headings stays one unsplit episode. Whole scripts and
 * episode files are not mixed.
 * @param {Array<{episode:number|null,sha256:string,text:string}>} files The drama's script files, in 剧壳's order.
 * @returns {{split:boolean,episodes:Array<{number:number,content:string}>}|{skipped:string}} Episodes in order, or a fixed Chinese reason.
 */
export function planEpisodes(files){
 const seen=new Set(),distinct=files.filter(file=>!seen.has(file.sha256)&&seen.add(file.sha256));
 if(!distinct.length)return {skipped:'剧壳里没有剧本文件'};
 const parsed=distinct.map(file=>({file,split:splitEpisodes(file.text)}));
 const whole=parsed.filter(item=>item.split.split),single=parsed.filter(item=>!item.split.split);
 if(whole.length&&single.length)return {skipped:'剧本文件里有的分了集、有的没分，没法确定怎么拼'};
 if(whole.length){
  const plans=whole.map(item=>planScript(item.file.text,{fromOne:whole.length===1}));
  const refused=plans.find(plan=>plan.skipped);
  if(refused)return refused;
  if(plans.length===1)return plans[0];
  const episodes=plans.flatMap(plan=>plan.episodes),numbers=episodes.map(episode=>episode.number).sort((a,b)=>a-b);
  const overlap=[...new Set(numbers.filter((number,index)=>index>0&&number===numbers[index-1]))];
  if(overlap.length)return {skipped:`有 ${whole.length} 份不同的整部剧本，第 ${listed(overlap)} 集重复，可能是不同版本`};
  const missing=[];for(let number=1;number<=numbers.at(-1)&&missing.length<6;number++)if(!numbers.includes(number))missing.push(number);
  if(missing.length)return {skipped:`几份整部剧本里找不到第 ${listed(missing)} 集，分集会错位`};
  return {split:true,episodes:episodes.sort((a,b)=>a.number-b.number)};
 }
 if(single.length===1&&!(Number.isSafeInteger(single[0].file.episode)&&single[0].file.episode>0))return {split:false,episodes:single[0].split.episodes};
 const byNumber=new Map();
 for(const {file,split} of single){
  const named=headingNumber(split.episodes[0].content.split('\n').find(line=>HEADING.test(line))??''),given=Number.isSafeInteger(file.episode)&&file.episode>0?file.episode:null;
  if(given&&named&&given!==named)return {skipped:`剧壳标的第 ${given} 集文件里写的是第 ${named} 集`};
  const number=given??named;
  if(!number)return {skipped:`有 ${single.length} 份剧本文件，其中有的分不出是第几集`};
  byNumber.set(number,[...byNumber.get(number)??[],split.episodes[0].content]);
 }
 const repeated=[...byNumber].filter(([,list])=>list.length>1).map(([number])=>number).sort((a,b)=>a-b);
 if(repeated.length)return {skipped:`第 ${listed(repeated)} 集有不止一个不同的剧本文件`};
 return {split:true,episodes:[...byNumber].sort(([a],[b])=>a-b).map(([number,[content]])=>({number,content}))};
}
