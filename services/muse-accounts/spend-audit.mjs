/**
 * Daily spend audit (owner 12-07, 主脑's plan 「花钱事后核对」): for one Shanghai day, whether each spending decision in the money ledger
 * has an explicit confirmation behind it. It only reads and reports: it changes no charge, refunds nothing, blocks nothing and tells
 * no one but the report's reader. 「可疑」 means no explicit confirmation was found, not that the money was spent wrongly.
 *
 * Checked one by one: images, videos, upscales, subtitle erases (the generation store's jobs), transcriptions and credit transfers.
 * Chat and web search are the cost of conversation itself: the report gives their totals and the calls or Bots above a threshold.
 * A charge counts as confirmed by the first of: the owner's money card (`carded` on its generation job); an approval in its
 * conversation after the person's last message; the person's last message before it saying explicitly to spend (`EXPLICIT`); work
 * dispatched to the Bot by another agent, the team coordinator or a schedule; an administrator's transfer in the console. A person's
 * message made only of vague words (`VAGUE`) is 「含糊」 and does not count. A charge with no session label, or whose session is not on
 * this server (a desktop's), is 「对不上」 unless its money card confirms it.
 *
 * Conversations are the cloud Muse session logs (`session.vN.jsonl.zstd`, concatenated Zstandard frames of JSONL); a charge's
 * `session_key` is the SHA-256 of its DSH session id. The report never quotes what anyone wrote: it names the matched word only.
 * Only Node built-ins are imported, so the script runs from its own folder beside any gateway release.
 */
import {DatabaseSync} from 'node:sqlite';
import {zstdDecompressSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {chmodSync,closeSync,existsSync,mkdirSync,mkdtempSync,openSync,readFileSync,readSync,readdirSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const MICROS=1_000_000,SHANGHAI=8*3600_000,DAY=86400_000;
/** Words that make a person's message an explicit instruction to spend. */
export const EXPLICIT=Object.freeze(['确认','提交','花吧','花钱','可以花','发吧','发出去','生成','出图','画','做视频','出视频','转高清','擦字幕','转写','跑吧','开始','开工','开干','去做','做吧','上吧','批准','同意','买','go','yes','confirm','submit']);
/** Words that, alone, are too vague to count as a confirmation (owner: 「可以的」 is not a yes). */
export const VAGUE=Object.freeze(['可以','可以的','好','好的','好吧','嗯','嗯嗯','行','行吧','ok','okay','都行','随便','继续']);
/** Session message sources: a person; another agent, the coordinator or a schedule; an approval answer. Others are injected context. */
const PERSON=new Set(['user','bot','user-question-reply']),DISPATCH=new Set(['agent-message','muse-coordination','schedule']),APPROVAL=new Set(['user-approval']);
const AUDITED=['image','video','upscale','erase','asr'],GEN=new Set(['image','video','upscale','erase']);
const KIND_NAMES={image:'出图',video:'出视频',upscale:'转高清',erase:'擦字幕',asr:'转写',chat:'聊天',search:'联网搜索',embedding:'知识库向量',transfer:'额度转账'};
/** Result piles, in report order. */
export const PILES=Object.freeze({card:'有确认：花钱卡',approval:'有确认：会话里批准',said:'有确认：明说',dispatched:'有确认：派活',console:'有确认：管理员转账',automatic:'自动发放（规则）',vague:'含糊',suspicious:'可疑',unlabelled:'对不上：没有会话标签',offserver:'对不上：会话不在服务器上'});
const CONFIRMED=new Set(['card','approval','said','dispatched','console','automatic']);
const READ_BYTES=8*1024*1024,HEADER_READ_BYTES=262144,ZSTD_MAGIC=0xFD2FB528;

/**
 * The Shanghai day `YYYY-MM-DD` as a half-open epoch-millisecond window.
 * @param {string} day Date in Shanghai time.
 * @returns {{start:number,end:number}} Window start and end.
 */
export function dayWindow(day){
 if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||Number.isNaN(Date.parse(day+'T00:00:00Z')))throw Error('--day must be YYYY-MM-DD');
 const start=Date.parse(day+'T00:00:00Z')-SHANGHAI;return {start,end:start+DAY};
}

// Complete Zstandard frames at the front of `buffer` (the session log's own framing) and the bytes they use; a torn last frame
// waits for the next read, and bytes that do not start a frame end the log (`bad`).
function frames(buffer){
 const out=[];let used=0;
 while(used+4<=buffer.length){
  if(buffer.readUInt32LE(used)!==ZSTD_MAGIC)return {frames:out,used,bad:true};
  let offset=used+4;if(offset>=buffer.length)break;
  const descriptor=buffer.readUInt8(offset);offset+=1;
  const sizeFlag=descriptor>>>6,single=(descriptor&0x20)!==0,checksum=(descriptor&0x04)!==0,dictionary=descriptor&0x03;
  offset+=(single?0:1)+(dictionary===3?4:dictionary)+(sizeFlag===0?(single?1:0):1<<sizeFlag);
  let complete=false;
  while(offset+3<=buffer.length){const header=buffer.readUIntLE(offset,3);offset+=3;const type=(header>>>1)&3;offset+=type===1?1:header>>>3;if(header&1){complete=true;break;}}
  if(checksum)offset+=4;
  if(!complete||offset>buffer.length)break;
  out.push(buffer.subarray(used,offset));used=offset;
 }
 return {frames:out,used,bad:false};
}
function* parse(text,keep){for(const line of text.split('\n')){if(!line||!keep(line))continue;try{yield JSON.parse(line);}catch(error){void error;/* A torn last line is not an event. */}}}
// The JSON lines of a session log for which `keep(line)` holds, read `chunkBytes` at a time so a large log never sits in memory whole.
function* events(file,{chunkBytes=READ_BYTES,keep=()=>true}={}){
 const compressed=file.endsWith('.zstd'),fd=openSync(file,'r'),chunk=Buffer.alloc(chunkBytes);
 try{
  let carry=Buffer.alloc(0),position=0;
  for(;;){
   const read=readSync(fd,chunk,0,chunk.length,position);if(read===0)break;position+=read;
   const buffer=carry.length?Buffer.concat([carry,chunk.subarray(0,read)]):chunk.subarray(0,read);
   if(!compressed){const end=buffer.lastIndexOf(10)+1;yield* parse(buffer.subarray(0,end).toString('utf8'),keep);carry=Buffer.from(buffer.subarray(end));continue;}
   const found=frames(buffer);
   for(const frame of found.frames)yield* parse(zstdDecompressSync(frame).toString('utf8'),keep);
   if(found.bad)return;
   carry=Buffer.from(buffer.subarray(found.used));
  }
  if(!compressed&&carry.length)yield* parse(carry.toString('utf8'),keep);
 }finally{closeSync(fd);}
}
// Every session under `root/<project>/<session id>/` by the SHA-256 of its folder name, which is the session id: `hash → {id, file}`
// for the folder's current log generation. Only folders are listed; no log is opened.
function sessionIndex(root){
 const out=new Map();
 for(const project of safeList(root))for(const session of safeList(join(root,project))){
  const names=safeList(join(root,project,session)).filter(name=>/^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/.test(name));
  const best=names.map(name=>({name,version:Number(/\.v(\d+)\./.exec(name)?.[1]??0)})).sort((a,b)=>b.version-a.version)[0];
  if(best)out.set(createHash('sha256').update(session).digest('hex'),{id:session,file:join(root,project,session,best.name)});
 }
 return out;
}
function safeList(dir){try{return readdirSync(dir);}catch(error){void error;/* An unreadable folder adds no sessions. */return [];}}
// The session id from the header line, reading only the front of the file.
function sessionId(file){
 try{for(const head of events(file,{chunkBytes:HEADER_READ_BYTES}))return typeof head?.id==='string'?head.id:null;return null;}
 catch(error){void error;/* An unreadable header names no session. */return null;}
}
const STEERING_LINE=line=>line.includes('"user/message"')||line.includes('"agent/inbox/spliced"');
const textOf=message=>Array.isArray(message?.content)?message.content.filter(part=>part?.type==='text'&&typeof part.text==='string').map(part=>part.text).join('\n'):typeof message?.content==='string'?message.content:'';
// The messages that start or steer work in one session, oldest first: `{time, source, text}`.
function steering(events){
 const out=[];
 for(const event of events){
  const time=Number(event?.time);if(!Number.isFinite(time))continue;
  const messages=event.type==='user/message'?[event.data]:event.type==='agent/inbox/spliced'&&Array.isArray(event.data?.inserted)?event.data.inserted:[];
  for(const message of messages){const source=message?.source?.kind;if(PERSON.has(source)||DISPATCH.has(source)||APPROVAL.has(source))out.push({time,source,text:textOf(message)});}
 }
 return out.sort((a,b)=>a.time-b.time);
}

/**
 * How a person's message reads: only vague words, an explicit instruction to spend (and the first word found), or neither.
 * @param {string} text What the person wrote.
 * @param {{explicit?:readonly string[],vague?:readonly string[]}} [words] Word lists (default EXPLICIT and VAGUE).
 * @returns {{kind:'vague'|'said'|'none',word?:string}} The reading.
 */
export function readInstruction(text,{explicit=EXPLICIT,vague=VAGUE}={}){
 const bare=String(text??'').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu,'');
 if(bare&&vague.some(word=>bare===word.toLowerCase()||bare===word.toLowerCase().repeat(2)))return {kind:'vague'};
 const lower=String(text??'').toLowerCase(),word=explicit.find(entry=>lower.includes(entry.toLowerCase()));
 return word?{kind:'said',word}:{kind:'none'};
}

/**
 * Audit one Shanghai day from copies of the ledger and the generation store and the live session logs, all read-only.
 * @param {{ledgerFile:string,genFile?:string,sessionsRoot?:string,day:string,names?:(id:string)=>string,words?:object,chatCallMicros?:number,botDayMicros?:number}} input
 *   The ledger copy, the generation store copy, the cloud sessions root, the day, an account-name lookup, word lists, and the chat
 *   thresholds (default ¥5 a call and ¥100 a Bot a day).
 * @returns {object} `{day, totals, piles, rows, chat, corrections, sessions}` for renderReport and summaryLine.
 */
export function auditDay({ledgerFile,genFile,sessionsRoot,day,names:lookup=id=>id,words={},chatCallMicros=5*MICROS,botDayMicros=100*MICROS}){
 const {start,end}=dayWindow(day),names=id=>mask(String(lookup(id))),botOf=row=>{const bot=row.bot_name??row.bot_id;return bot==null?null:mask(String(bot));};
 const ledger=new DatabaseSync(ledgerFile,{readOnly:true});
 let charges,transfers,corrections;
 try{
  charges=ledger.prepare(`SELECT key,account,kind,state,held,micros,model_requested,model_answered,bot_id,bot_name,session_key,basis,created_at FROM charges
   WHERE created_at>=? AND created_at<? AND state<>'released' ORDER BY created_at,key`).all(start,end);
  transfers=ledger.prepare('SELECT request_key,from_id,to_id,micros,actor,via,reason,created_at FROM transfers WHERE created_at>=? AND created_at<? ORDER BY seq').all(start,end);
  corrections=ledger.prepare('SELECT correction_id,charge_key,account,micros,reason,created_at FROM corrections WHERE created_at>=? AND created_at<? ORDER BY seq').all(start,end);
 }finally{ledger.close();}
 const amount=row=>Number(row.state==='held'?row.held:row.micros??0);
 // Money cards: the generation store's jobs by account and request id.
 const carded=new Map();
 if(genFile&&existsSync(genFile)){
  const gen=new DatabaseSync(genFile,{readOnly:true});
  try{for(const row of gen.prepare('SELECT account_id,request_id,carded FROM generations WHERE created_at>=? AND created_at<?').all(start-DAY,end+DAY))carded.set(row.account_id+'\0'+row.request_id,row.carded===1);}
  finally{gen.close();}
 }
 const audited=charges.filter(row=>AUDITED.includes(row.kind));
 // Sessions: a charge's `session_key` finds its folder by name; only the logs a checked charge names are opened, and a log whose
 // header names another id is left out.
 const index=sessionsRoot?sessionIndex(sessionsRoot):new Map();
 const wanted=new Set(audited.map(row=>row.session_key).filter(Boolean)),found=new Map();
 for(const hash of wanted){const entry=index.get(hash);if(entry&&sessionId(entry.file)===entry.id)found.set(hash,entry.file);}
 const steeringOf=new Map();
 for(const [hash,file] of found){try{steeringOf.set(hash,steering(events(file,{keep:STEERING_LINE})));}catch(error){void error;/* An unreadable log leaves its charges unmatched. */}}
 const rows=[];
 for(const row of audited){
  const gen=/^gen:([^:]+):(.+)$/.exec(row.key),isCarded=GEN.has(row.kind)&&gen!==null&&carded.get(gen[1]+'\0'+gen[2])===true;
  const base={time:row.created_at,account:names(row.account),bot:botOf(row),kind:row.kind,micros:amount(row),model:row.model_answered??row.model_requested??null};
  if(isCarded){rows.push({...base,pile:'card'});continue;}
  if(!row.session_key){rows.push({...base,pile:'unlabelled',why:row.kind==='asr'?'转写扣费不带会话标签':'扣费没有会话标签'});continue;}
  const messages=steeringOf.get(row.session_key);
  if(!messages){rows.push({...base,pile:'offserver',why:'会话不在服务器上（多半是桌面）'});continue;}
  const before=messages.filter(message=>message.time<=row.created_at+5000);
  const lead=[...before].reverse().find(message=>PERSON.has(message.source)||DISPATCH.has(message.source));
  if(before.some(message=>APPROVAL.has(message.source)&&(!lead||message.time>=lead.time))){rows.push({...base,pile:'approval'});continue;}
  if(!lead){rows.push({...base,pile:'suspicious',why:'会话里扣费前找不到人或派活的话'});continue;}
  const ago=Math.max(0,Math.round((row.created_at-lead.time)/60000));
  if(DISPATCH.has(lead.source)){rows.push({...base,pile:'dispatched',why:`${lead.source}，${ago} 分钟前`});continue;}
  const reading=readInstruction(lead.text,words);
  rows.push(reading.kind==='said'?{...base,pile:'said',why:`「${reading.word}」，${ago} 分钟前`}:
   reading.kind==='vague'?{...base,pile:'vague',why:`人最后一句只有含糊的话，${ago} 分钟前`}:{...base,pile:'suspicious',why:`人最后一句没有明说要花钱，${ago} 分钟前`});
 }
 // Transfers: one row per request (its legs move the same money down the tree), by the largest leg.
 const requests=new Map();
 for(const leg of transfers){const seen=requests.get(leg.request_key);if(!seen||leg.micros>seen.micros)requests.set(leg.request_key,leg);}
 for(const leg of requests.values()){
  const base={time:leg.created_at,account:names(leg.to_id.replace(/^p:/,'')),bot:null,kind:'transfer',micros:Number(leg.micros),model:null};
  rows.push(leg.via==='console'?{...base,pile:'console',why:`操作人 ${names(leg.actor)}`}:leg.via==='opening'||leg.via==='system'?{...base,pile:'automatic',why:leg.via==='opening'?'开户额度':'系统'}:
   {...base,pile:'unlabelled',why:'Muse 代办的转账不带会话标签'});
 }
 rows.sort((a,b)=>a.time-b.time);
 const piles=Object.fromEntries(Object.keys(PILES).map(pile=>[pile,{count:0,micros:0}]));
 for(const row of rows){piles[row.pile].count++;piles[row.pile].micros+=row.micros;}
 const totals={};
 for(const row of charges){totals[row.kind]??={count:0,micros:0};totals[row.kind].count++;totals[row.kind].micros+=amount(row);}
 totals.transfer={count:requests.size,micros:[...requests.values()].reduce((sum,leg)=>sum+Number(leg.micros),0)};
 const talk=charges.filter(row=>row.kind==='chat'||row.kind==='search'),perBot=new Map();
 // Calls without a Bot label come from many clients at once, so their sum is reported apart and is no anomaly.
 let unlabelled=0;
 for(const row of talk){const bot=botOf(row);if(bot===null)unlabelled+=amount(row);else perBot.set(bot,(perBot.get(bot)??0)+amount(row));}
 const chat={calls:talk.filter(row=>amount(row)>chatCallMicros).map(row=>({time:row.created_at,account:names(row.account),bot:botOf(row),kind:row.kind,micros:amount(row),model:row.model_answered??row.model_requested??null})),
  bots:[...perBot].filter(([,micros])=>micros>botDayMicros).map(([bot,micros])=>({bot,micros})).sort((a,b)=>b.micros-a.micros),unlabelled,chatCallMicros,botDayMicros};
 const manual=corrections.filter(row=>row.reason!=='剧变 reconciled').map(row=>({time:row.created_at,account:names(row.account),micros:Number(row.micros),reason:row.reason,id:row.correction_id}));
 // A check of the folder lookup on real data: how many of the day's labelled chat and search sessions have a log here, per Bot.
 // Desktop sessions are never here, so a share below 100% is expected; a cloud Bot's sessions should all be found.
 const talkSessions=new Map();
 for(const row of talk)if(row.session_key&&!talkSessions.has(row.session_key))talkSessions.set(row.session_key,botOf(row)??'（没有 Bot 标签）');
 const talkBots=new Map();let talkFound=0;
 for(const [key,bot] of talkSessions){const hit=index.has(key),seen=talkBots.get(bot)??{bot,sessions:0,found:0};seen.sessions++;if(hit){seen.found++;talkFound++;}talkBots.set(bot,seen);}
 const check={sessions:talkSessions.size,found:talkFound,bots:[...talkBots.values()].sort((a,b)=>b.sessions-a.sessions||(a.bot<b.bot?-1:1)).slice(0,8)};
 return {day,totals,piles,rows,chat,corrections:{manual,supplier:corrections.length-manual.length},sessions:{wanted:wanted.size,found:found.size,indexed:index.size,chat:check}};
}

const yuan=micros=>'¥'+(micros/MICROS).toFixed(2);
const share=(found,total)=>total?Math.round(found*100/total)+'%':'—';
const lookupLine=lookup=>`- 找会话的检查：当天带会话标签的聊天和搜索涉及 ${lookup.sessions} 个会话，服务器上找到 ${lookup.found} 个（${share(lookup.found,lookup.sessions)}）。桌面的会话不在服务器上，所以不会是 100%；云上 Bot 的会话应该都找得到。`
 +(lookup.bots.length?'按 Bot：'+lookup.bots.map(row=>`${cell(row.bot)} ${row.found}/${row.sessions}`).join('，')+'。':'');
const clock=ms=>new Date(ms+SHANGHAI).toISOString().slice(11,16);
// Phone and ID numbers in names and reasons, by the feedback inbox's rule (P-Z15): a phone keeps its first 3 and last 4 digits.
const mask=text=>text.replace(/(?<![0-9A-Za-z_-])(1[3-9]\d)\d{4}(\d{4})(?![0-9A-Za-z_-])/g,'$1****$2')
 .replace(/(?<![0-9A-Za-z_-])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9A-Za-z_-])/g,'[已打码]');
const cell=value=>mask(String(value??'—')).replace(/[|\n\r]/g,' ');

/**
 * The one line 主脑 relays to the owner: the four kinds of result with counts and amounts, and the first suspicious charges.
 * @param {object} result auditDay's result plus `copiesDeleted`.
 * @returns {string} The line.
 */
export function summaryLine(result){
 const sum=keys=>keys.reduce((acc,key)=>({count:acc.count+result.piles[key].count,micros:acc.micros+result.piles[key].micros}),{count:0,micros:0});
 const ok=sum([...CONFIRMED]),vague=sum(['vague']),bad=sum(['suspicious']),off=sum(['unlabelled','offserver']);
 const first=result.rows.filter(row=>row.pile==='suspicious').slice(0,3).map(row=>`${clock(row.time)} ${row.account} ${row.bot??''} ${KIND_NAMES[row.kind]} ${yuan(row.micros)}`.replace(/\s+/g,' ').trim());
 const talk=['chat','search'].reduce((acc,kind)=>acc+(result.totals[kind]?.micros??0),0);
 const rule=result.piles.automatic,ruleNote=rule.count?`（含自动发放 ${rule.count} 笔 ${yuan(rule.micros)}）`:'';
 return `花钱核对 ${result.day}：有确认 ${ok.count} 笔 ${yuan(ok.micros)}${ruleNote}；含糊 ${vague.count} 笔 ${yuan(vague.micros)}；可疑 ${bad.count} 笔 ${yuan(bad.micros)}；对不上 ${off.count} 笔 ${yuan(off.micros)}`
  +(first.length?`；可疑前几条：${first.join('、')}`:'')+`；聊天和搜索 ${yuan(talk)}，异常 ${result.chat.calls.length+result.chat.bots.length} 条`+(result.copiesDeleted?'；账本和生成库副本已删':'');
}

/**
 * The day's report in Chinese Markdown. It names matched words only and quotes nothing anyone wrote.
 * @param {object} result auditDay's result plus `copiesDeleted`.
 * @returns {string} The report.
 */
export function renderReport(result){
 const out=[`# 花钱核对 ${result.day}（上海时间）`,'',summaryLine(result),'','只核、只报：不改账、不退款、不拦。「可疑」= 没找到明说的确认，不代表花错了。','','## 当天花费','','| 类别 | 笔数 | 金额 |','|---|---|---|'];
 for(const [kind,total] of Object.entries(result.totals))out.push(`| ${KIND_NAMES[kind]??kind} | ${total.count} | ${yuan(total.micros)} |`);
 out.push('','## 逐笔核对（出图、出视频、转高清、擦字幕、转写、额度转账）','','| 结果 | 笔数 | 金额 |','|---|---|---|');
 for(const [pile,label] of Object.entries(PILES))out.push(`| ${label} | ${result.piles[pile].count} | ${yuan(result.piles[pile].micros)} |`);
 for(const [pile,title] of [['suspicious','可疑'],['vague','含糊']]){
  const list=result.rows.filter(row=>row.pile===pile);if(!list.length)continue;
  out.push('',`## ${title}（${list.length} 笔）`,'','| 时间 | 账号 | Bot | 类别 | 金额 | 缺什么 |','|---|---|---|---|---|---|');
  for(const row of list)out.push(`| ${clock(row.time)} | ${cell(row.account)} | ${cell(row.bot)} | ${KIND_NAMES[row.kind]} | ${yuan(row.micros)} | ${cell(row.why)} |`);
 }
 const off=result.rows.filter(row=>row.pile==='unlabelled'||row.pile==='offserver'),reasons=new Map();
 for(const row of off){const key=row.why;const seen=reasons.get(key)??{count:0,micros:0};seen.count++;seen.micros+=row.micros;reasons.set(key,seen);}
 if(off.length){out.push('','## 对不上（按原因）','','| 原因 | 笔数 | 金额 |','|---|---|---|');for(const [why,seen] of reasons)out.push(`| ${cell(why)} | ${seen.count} | ${yuan(seen.micros)} |`);}
 out.push('',`## 聊天和搜索：异常（单笔超过 ${yuan(result.chat.chatCallMicros)}，或一个 Bot 一天超过 ${yuan(result.chat.botDayMicros)}）`,'');
 if(!result.chat.calls.length&&!result.chat.bots.length)out.push('没有。');
 for(const row of result.chat.calls)out.push(`- ${clock(row.time)} ${cell(row.account)} ${cell(row.bot)} ${KIND_NAMES[row.kind]} ${cell(row.model)} ${yuan(row.micros)}`);
 for(const row of result.chat.bots)out.push(`- Bot ${cell(row.bot)} 当天 ${yuan(row.micros)}`);
 if(result.chat.unlabelled)out.push('',`没有 Bot 标签的聊天和搜索当天共 ${yuan(result.chat.unlabelled)}，来自多个客户端，不按 Bot 分，不算异常。`);
 out.push('','## 手工更正（不是剧变对账的）','');
 if(!result.corrections.manual.length)out.push('没有。');
 for(const row of result.corrections.manual)out.push(`- ${clock(row.time)} ${cell(row.account)} ${yuan(row.micros)}：${cell(row.reason)}（${cell(row.id)}）`);
 out.push('',`剧变自己对账的更正 ${result.corrections.supplier} 条，不列。`,'','## 说明','',
  `- 会话：逐笔核对的扣费点到 ${result.sessions.wanted} 个会话，服务器上找到 ${result.sessions.found} 个（服务器上共 ${result.sessions.indexed} 个会话，按文件夹名找，只打开点到的）。`,
  lookupLine(result.sessions.chat),
  '- 报告不含任何人写的原文，只写命中的词。',`- 账本和生成库是当天复制出来核的${result.copiesDeleted?'，核完已删':''}。`,'- 转写扣费现在不带会话标签，所以都在「对不上」；要核得先让转写带上 Bot 和会话标签。','');
 return out.join('\n');
}

function args(argv){
 const out={};
 for(let i=0;i<argv.length;i+=2){if(!argv[i].startsWith('--')||argv[i+1]===undefined)throw Error('expected --name value pairs');out[argv[i].slice(2)]=argv[i+1];}
 return out;
}
// Account names from the account file, read-only; ids stand in when it cannot be read.
function accountNames(file){
 if(!file)return id=>id;
 try{
  const data=JSON.parse(readFileSync(file,'utf8')),list=Array.isArray(data)?data:Array.isArray(data?.accounts)?data.accounts:Object.values(data?.accounts??{});
  const nameOf=item=>(Array.isArray(item.feishuIdentities)?item.feishuIdentities.find(entry=>typeof entry?.name==='string'&&entry.name)?.name:undefined)??item.name??item.username??item.id;
  const map=new Map(list.filter(item=>item&&typeof item.id==='string').map(item=>[item.id,String(nameOf(item))]));return id=>map.get(id)??id;
 }catch(error){void error;/* Without the account file the report names account ids. */return id=>id;}
}
// A consistent private copy of a live SQLite file (read-only open, VACUUM INTO), checked with quick_check.
function copyDatabase(file,target){
 const db=new DatabaseSync(file,{readOnly:true});
 try{db.prepare('VACUUM INTO ?').run(target);}finally{db.close();}
 chmodSync(target,0o600);
 const copy=new DatabaseSync(target,{readOnly:true});
 try{if(copy.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw Error('the copy of '+file+' failed its quick_check');}finally{copy.close();}
}
function writePrivate(file,text){const temp=file+'.'+process.pid+'.tmp';writeFileSync(temp,text,{mode:0o600});renameSync(temp,file);}

/**
 * Copy the live ledger and generation store into a private folder under `--tmp`, audit the day, write `<day>.md` and `<day>.json`
 * to `--out`, delete the copies, and print the summary line.
 * @param {string[]} argv `--day` (default yesterday in Shanghai), `--out`, `--ledger`, `--gen`, `--sessions`, `--accounts`, `--tmp`.
 * @param {(line:string)=>void} [print] Output.
 * @returns {number} Exit code.
 */
export function main(argv,print=line=>console.log(line)){
 const options=args(argv),day=options.day??new Date(Date.now()+SHANGHAI-DAY).toISOString().slice(0,10);dayWindow(day);
 if(!options.out||!options.ledger)throw Error('--out and --ledger are required');
 const out=resolve(options.out);mkdirSync(out,{recursive:true,mode:0o700});
 const work=mkdtempSync(join(resolve(options.tmp??'/var/tmp'),'spend-audit-'));chmodSync(work,0o700);
 let result;
 try{
  const ledgerFile=join(work,'credit.sqlite');copyDatabase(resolve(options.ledger),ledgerFile);
  let genFile;if(options.gen&&existsSync(options.gen)){genFile=join(work,'generations.sqlite');copyDatabase(resolve(options.gen),genFile);}
  result=auditDay({ledgerFile,genFile,sessionsRoot:options.sessions,day,names:accountNames(options.accounts)});
 }finally{rmSync(work,{recursive:true,force:true});}
 result.copiesDeleted=!existsSync(work);
 writePrivate(join(out,day+'.json'),JSON.stringify(result,null,1)+'\n');
 writePrivate(join(out,day+'.md'),renderReport(result));
 print('[spend-audit] '+summaryLine(result));
 return 0;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href){
 try{process.exitCode=main(process.argv.slice(2));}catch(error){console.error('[spend-audit] '+String(error?.message??error).slice(0,300));process.exitCode=1;}
}
