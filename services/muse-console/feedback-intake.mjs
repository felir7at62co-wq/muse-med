/**
 * Feedback a person types into the box at the bottom of the console's feedback page. `composeFeedback` turns the form into
 * the gateway's create request (`POST /api/muse.feedback`): a title from the first line, the text, at most three attachments,
 * and a request id starting `console-`. Before anything leaves the console, values that look like keys, tokens, cookies or
 * passwords are replaced by `[已打码]` in the text and in every text attachment; when any were, the body ends with one
 * paragraph starting `〔已打码〕` that says where and how many, so every reader of the entry (this page, the gateway page, the
 * handler's command) sees it. `fromMuse` tells the entries Muse wrote itself from the ones people wrote.
 */

/** Text put in place of one masked value. */
export const MASK='[已打码]';
/** Attachments per entry and bytes per attachment; the gateway's own limits. */
export const MAX_FILES=3,MAX_FILE_BYTES=2*1024*1024;
/** Characters of typed text; the gateway takes 8000 in the body, the rest is kept for the masking paragraph. */
export const MAX_TEXT=7600;
/** What the input box says when a send is refused, by code. */
export const FEEDBACK_REFUSALS=Object.freeze({
 feedback_text:`写一段话再发，最多 ${MAX_TEXT} 字。`,feedback_category:'选一个类型再发。',feedback_id:'页面过期了，刷新后再发。',
 feedback_files:`最多 ${MAX_FILES} 个附件。`,feedback_file_size:'每个附件最多 2 MB。',feedback_file_type:'附件只收图片、视频和文本日志。',
 feedback_taken:'这一条刚才已经发过了。',feedback_busy:'没有发出去：发得太频繁，或这个账号今天已发满 20 条（每天早上 8 点重新计数）。内容还在，稍后再发。',feedback_full:'意见箱存储满了，请告诉管理员。',
 feedback_signin:'登录过期了，重新登录后再发。',feedback_failed:'没有发出去，稍后再试。',
});
const CATEGORIES=['bug','suggestion','other'];
const NOTE='〔已打码〕';
const fail=code=>Object.assign(Error(code),{code,status:400});

// A value that is not itself a mask, a placeholder or a plain flag.
const VALUE=String.raw`(?!\[已打码\])(?!(?:undefined|null|true|false|none|redacted)\b)`;
// Each rule masks one kind of secret and keeps the words around it, so a log still says which header or field it was.
const RULES=[
 [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,()=>MASK],
 [/^(\s*(?:cookie|set-cookie|authorization|proxy-authorization|x-api-key|x-muse-account-token)\s*:\s*)(?!\[已打码\])(\S.*)$/gim,(_,head)=>head+MASK],
 [/\b(Bearer|Basic)\s+(?!\[已打码\])[A-Za-z0-9._~+/=-]{8,}/g,(_,kind)=>kind+' '+MASK],
 [/(__Host-muse=)(?!\[已打码\])[^;\s"']+/g,(_,head)=>head+MASK],
 [/\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{16,}|gh[opsu]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/g,()=>MASK],
 [/([?&](?:access_token|refresh_token|id_token|token|api_key|apikey|key|secret|signature|sig|password|X-(?:Tos|Amz)-(?:Signature|Credential|Security-Token))=)(?!\[已打码\])[^&\s"'#]+/gi,(_,head)=>head+MASK],
 [new RegExp(String.raw`(["']?\b(?:[A-Za-z0-9]+[_-])*(?:api[_-]?key|apikey|secret|token|cookie|session[_-]?id|sessionid|credentials?|private[_-]?key|access[_-]?key)\b["']?\s*[:=]\s*["']?)${VALUE}([^\s"',;&}\]]{8,})`,'gi'),(_,head)=>head+MASK],
 [new RegExp(String.raw`(["']?\b(?:[A-Za-z0-9]+[_-])*(?:password|passwd|pwd)\b["']?\s*[:=]\s*["']?)${VALUE}([^\s"',;&}\]]{1,})`,'gi'),(_,head)=>head+MASK],
];

/**
 * Mask values that look like secrets.
 * @param {string} text Any text.
 * @returns {{text:string,count:number}} The text with each such value replaced by `MASK`, and how many were.
 */
export function maskSecrets(text){
 let count=0,out=text;
 for(const [pattern,replace] of RULES)out=out.replace(pattern,(...match)=>{count++;return replace(...match);});
 return {text:out,count};
}

/**
 * What one attachment is, from its bytes.
 * @param {Buffer} data File bytes.
 * @returns {'image'|'video'|'text'|null} PNG, JPEG or WebP; MP4, MOV, WebM or Matroska; UTF-8 text without NUL; otherwise null.
 */
export function fileKind(data){
 if(data.length>=8&&data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image';
 if(data.length>=3&&data[0]===255&&data[1]===216&&data[2]===255)return 'image';
 if(data.length>=12&&data.toString('latin1',0,4)==='RIFF'&&data.toString('latin1',8,12)==='WEBP')return 'image';
 if(data.length>=12&&data.toString('latin1',4,8)==='ftyp')return 'video';
 if(data.length>=4&&data.readUInt32BE(0)===0x1a45dfa3)return 'video';
 if(data.includes(0))return null;
 try{new TextDecoder('utf-8',{fatal:true}).decode(data);return 'text';}catch{return null;}
}

const cleanName=(name,index)=>String(name??'').toWellFormed().replace(/[\x00-\x1f\x7f/\\]/g,'_').trim().slice(0,120)||`附件${index+1}`;

/**
 * Build the gateway create request from what a person typed.
 * @param {{text:string,category:string,files:{name:string,data:string}[],requestId:string}} input Typed text, `bug`|`suggestion`|`other`, attachments as base64, and the draft's id (24 lower-case hex, fixed for one draft so a repeated send is the same entry).
 * @returns {{request:{title:string,body:string,category:string,attachments:{name:string,data:string}[],requestId:string},masked:number}} The request and how many values were masked in all.
 * Throws a coded error with `status` 400: `feedback_text` (empty or longer than MAX_TEXT), `feedback_category`, `feedback_id`, `feedback_files` (more than MAX_FILES or not base64), `feedback_file_size`, `feedback_file_type`.
 */
export function composeFeedback({text,category,files,requestId}){
 const typed=typeof text==='string'?text.replace(/\r\n?/g,'\n').trim():'';
 if(!typed||typed.length>MAX_TEXT||typed.includes('\0'))throw fail('feedback_text');
 if(!CATEGORIES.includes(category))throw fail('feedback_category');
 if(typeof requestId!=='string'||!/^[a-f0-9]{24}$/.test(requestId))throw fail('feedback_id');
 if(!Array.isArray(files)||files.length>MAX_FILES)throw fail('feedback_files');
 const where=[],body=maskSecrets(typed);let masked=body.count;
 if(body.count)where.push(`正文 ${body.count} 处`);
 const attachments=files.map((file,index)=>{
  const encoded=String(file?.data??'');
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))throw fail('feedback_files');
  const data=Buffer.from(encoded,'base64');
  if(data.length>MAX_FILE_BYTES)throw fail('feedback_file_size');
  const kind=fileKind(data),name=cleanName(file.name,index);
  if(!kind)throw fail('feedback_file_type');
  if(kind!=='text')return {name,data:encoded};
  const clean=maskSecrets(data.toString('utf8'));
  if(!clean.count)return {name,data:encoded};
  where.push(`${name} ${clean.count} 处`);masked+=clean.count;
  const out=Buffer.from(clean.text,'utf8');
  if(out.length>MAX_FILE_BYTES)throw fail('feedback_file_size');
  return {name,data:out.toString('base64')};
 });
 const first=body.text.split('\n').find(line=>line.trim())?.replace(/\s+/g,' ').trim()??'';
 const title=first.length>40?first.slice(0,40)+'…':first;
 return {request:{title,body:where.length?`${body.text}\n\n${NOTE}${where.join(' · ')}`:body.text,category,attachments,requestId:'console-'+requestId},masked};
}

/**
 * Where the console masked values in one entry.
 * @param {{body?:string}} item Gateway entry.
 * @returns {string|null} The text after `〔已打码〕` in the body's last paragraph, or null.
 */
export function maskedNote(item){
 const match=typeof item?.body==='string'?/\n\n〔已打码〕([^\n]{1,400})$/.exec(item.body):null;
 return match?match[1]:null;
}

/**
 * Whether Muse wrote this entry itself. Only the desktop's `muse_feedback_submit` tool adds the product-version paragraph
 * after `Source: Muse Desktop`; the start-failure log a person sends from the desktop adds it too and is told apart by its
 * request id. Entries from this page, the gateway's own page and the desktop's feedback dialog are people's.
 * @param {{body?:string,requestId?:string}} item Gateway entry.
 * @returns {boolean} True for an entry Muse wrote.
 */
export function fromMuse(item){
 return typeof item?.body==='string'&&item.body.startsWith('Source: Muse Desktop\n')&&item.body.includes('\nProduct version: ')
  &&!String(item.requestId??'').startsWith('ds-bot-start-');
}

/**
 * Whether Muse filed this entry on its own while idle (自查) rather than for a person: its body carries the line
 * `Origin: Muse automatic idle review`, which every idle review writes and nothing else does.
 * @param {{body?:string}} item Gateway entry.
 * @returns {boolean} True for an idle self-check entry.
 */
export function museSelfCheck(item){
 return /(?:^|\n)Origin: Muse automatic idle review\s*(?:\n|$)/.test(String(item?.body??''));
}

/**
 * Whether this entry is the adaptation team's scheduled reflection: its title starts with 「改编团队自省」.
 * @param {{title?:string}} item Gateway entry.
 * @returns {boolean} True for the 改编主编's reflection.
 */
export function teamReflection(item){
 return String(item?.title??'').trimStart().startsWith('改编团队自省');
}
