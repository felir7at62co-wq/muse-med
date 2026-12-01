#!/usr/bin/env node
/**
 * `muse-feedback`: the inbox command the feedback processor runs on the owner's own computer.
 *
 * It uses the Muse sign-in already saved on this computer (`~/.muse/muse-account/session.json` by default, or `--session`
 * / `$MUSE_SESSION_FILE`), which it reads itself: the token never appears in output, in an error, or in the results file.
 * Reads go through the console's Muse interface, so what this command may see is what that account may see there. Writes
 * prepare a change and immediately perform it — the owner authorised this command once, so it asks nothing — and the
 * gateway records them; the console marks them `x-muse-via: muse` on the loopback hop, which shows 经 Muse in the inbox
 * history until the gateway learns a processor's own mark.
 *
 * Only the inbox is reachable: list, get, attachment, update (status with a reply), reply (a reply alone), archive and
 * restore, and `apply` for a decisions file. Nothing deletes an entry.
 *
 * Files are exchanged only in the handover folder the person configured (`$MUSE_FEEDBACK_INBOX`); `--inbox` may only name
 * that folder, and a path is refused unless its real location stays inside it, so a symbolic link or `..` cannot move the
 * boundary. The command never reads the sign-in as a handover file.
 *
 * Usage: node muse-feedback-cli.mjs <command> [options] --help for the whole list.
 */
import {readFile, writeFile, rename, mkdir, lstat, realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname, join, resolve, sep} from 'node:path';
import {randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const STATUSES=['new','reviewing','planned','resolved','closed'];
const FEEDBACK_ID=/^[a-f0-9]{32}$/;
/** The gateway allows 12 writes per account per minute; five seconds apart keeps a batch under it. */
const WRITE_PACE_MS=5_000;
/** Reads are cheaper: 60 a minute, so a batch's reads share a shorter pause. */
// The console allows 60 requests a minute per account, reads included; one a second stays under it.
const READ_PACE_MS=1_000;
const RETRY_AFTER_MS=60_000;
const RETRIES=3;

const USAGE=`muse-feedback — 意见箱命令（跑在主人这台电脑上，用本机保存的 Muse 登录）

  list [--status unresolved|<状态>] [--limit 1-100] [--offset N]
  get <id>
  attachment <id> <序号 0-2> --out <文件>
  update <id> --revision N --status <状态> [--reply 文字 | --reply-file 文件] [--archive]
  reply <id> --revision N --reply-file 文件 [--status new|reviewing|planned|resolved|closed]
  archive <id> --revision N
  restore <id> --revision N
  apply --decisions <清单.json> [--results <结果.json>] [--dry-run] [--pace 毫秒]

公共选项：--session <登录文件>  默认 ~/.muse/muse-account/session.json，或 $MUSE_SESSION_FILE
          --inbox <交接文件夹>    --inbox 只能指到 $MUSE_FEEDBACK_INBOX 那个文件夹；读写文件都必须在它的真实
                                  路径里（软链接、.. 绕出去一律拒绝）。主站地址只认登录文件里那个，命令不接受换地址。
不能用这条命令提交意见、删意见、导出全部；那些不在这一份权限里。

退出码：0 成功；1 服务器拒绝（看回包的 code）；2 参数或文件不对；3 连不上或超时`;

/** A failure with the exit code the command answers with. */
class CommandError extends Error {
  /**
   * @param {number} code Exit code.
   * @param {string} message What to say.
   */
  constructor(exit,message){
    super(message);
    // The exit code, kept apart from `code`, which a refusal from the console fills with its own short name.
    this.exit=exit;
  }
}

/** The console's own failure wording, for the person reading the command's output. */
const GUIDANCE={
  'sign-in-required':'这台电脑上的 Muse 登录没有了或过期了。请主人重新登录 Muse。',
  forbidden:'这个账号不是意见箱管理员，不能处理意见。',
  'not-found':'没有这条意见。',
  conflict:'这条意见已经变了（别人改过）。重新 get 一次，再决定。',
  'rate-limited':'一分钟里改得太多了。等一分钟再试。',
  'invalid-response':'管理台的回答看不懂。Muse 可能需要更新。',
  timeout:'管理台没有及时回答，结果不确定。',
  unavailable:'连不上管理台，结果不确定。',
};

/**
 * Read a saved Muse sign-in without ever printing it.
 * @param {string} file Session file path.
 * @returns {Promise<{baseUrl:string,token:string}>} Origin the session belongs to and the bare token.
 */
async function readSession(file,{allowInsecure=false}={}){
  let text;
  try{text=await readFile(file,'utf8');}
  catch{throw new CommandError(2,`读不到本机登录文件 ${file}。用 --session 指到它，或先在这台电脑上登录 Muse。`);}
  let value;
  try{value=JSON.parse(text);}
  catch{throw new CommandError(2,'本机登录文件不是 JSON。');}
  const cookie=value?.cookie,baseUrl=value?.baseUrl;
  // The token travels in a request header, so it is held to the characters a header may carry: anything else would come
  // back in a transport error that quotes it.
  if(typeof cookie!=='string')throw new CommandError(2,'本机登录文件里没有可用的登录。');
  const bare=cookie.startsWith('__Host-muse=')?cookie.slice('__Host-muse='.length):'';
  if(!/^[A-Za-z0-9._~+/=-]{1,4096}$/u.test(bare))throw new CommandError(2,'本机登录文件里没有可用的登录。');
  // The console is reached at its https origin only. A test may hand in a loopback http origin through its own hook.
  if(typeof baseUrl!=='string')throw new CommandError(2,'本机登录文件里没有主站地址。');
  const secure=/^https:\/\/[^/\s]+/u.test(baseUrl);
  if(!secure&&!(allowInsecure&&/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/u.test(baseUrl)))throw new CommandError(2,'本机登录文件里的主站地址不是 https。');
  return {baseUrl,token:bare};
}

/**
 * The console's Muse interface, as this command uses it.
 * @param {{origin:string,token:string,fetch?:typeof fetch,sleep?:(ms:number)=>Promise<void>,pace?:number}} options Origin, token and test seams.
 * @returns {object} The calls this command makes.
 */
export function createFeedbackClient({origin,token,fetch:request=globalThis.fetch,sleep=ms=>new Promise(done=>setTimeout(done,ms)),pace=WRITE_PACE_MS}){
  const base=origin.replace(/\/+$/u,'');
  let lastWrite=0,lastRead=0;
  /** One request; the token goes in the header and never into an error. */
  async function call(method,path,body){
    // Nothing written goes out carrying the sign-in: a reply is read by the person who wrote the feedback.
    const payload=body===undefined?undefined:JSON.stringify(body);
    if(payload!==undefined&&payload.includes(token))throw new CommandError(2,'要发出去的内容里有登录令牌，没有发。');
    const response=await request(base+'/console/api/muse/'+path,{
      method,redirect:'manual',headers:{'x-muse-account-token':token,accept:'application/json',
        ...payload===undefined?{}:{'content-type':'application/json'}},
      ...payload===undefined?{}:{body:payload},
      signal:AbortSignal.timeout(30_000),
    });
    if(response.status===204){await response.body?.cancel();return {};}
    let value=null;
    try{value=await response.json();}
    catch{await response.body?.cancel().catch(()=>{});throw new CommandError(response.ok?1:3,response.ok?'管理台的回答不是 JSON。':'管理台没有正常回答，结果不确定。');}
    if(!response.ok){
      // The console writes codes with underscores; this command speaks them with hyphens.
      const code=typeof value?.error==='string'?value.error.replace(/_+([a-z])/gu,(_,letter)=>'-'+letter):'unavailable';
      throw Object.assign(new CommandError(code==='conflict'||code==='forbidden'||code==='not-found'?1:3,
        GUIDANCE[code]??`管理台拒绝了（${code}）。`),{code,status:response.status,value});
    }
    return value;
  }
  async function paced(kind,run){
    const gap=kind==='write'?pace:READ_PACE_MS;
    const since=kind==='write'?lastWrite:lastRead;
    const wait=Math.max(0,since+gap-Date.now());
    if(wait>0)await sleep(wait);
    for(let attempt=0;;attempt+=1){
      try{
        const value=await run();
        if(kind==='write')lastWrite=Date.now();else lastRead=Date.now();
        return value;
      }
      catch(error){
        if(error?.code!=='rate-limited'||attempt>=RETRIES)throw error;
        await sleep(RETRY_AFTER_MS);
      }
    }
  }
  return {
    /** @param {object} query `status`, `limit`, `offset`. @returns {Promise<object>} One page. */
    list:query=>paced('read',async()=>{
      const params=new URLSearchParams();
      for(const [key,value] of Object.entries(query))if(value!==undefined&&value!=='')params.set(key,String(value));
      const found=params.size?`?${params}`:'';
      return (await call('GET','abilities/feedback.list'+found)).result;
    }),
    /** @param {string} id Feedback id. @returns {Promise<object>} The entry. */
    get:id=>paced('read',async()=>(await call('GET','abilities/feedback.get?id='+encodeURIComponent(id))).result),
    /** @param {object} change `id`, `status`, `reply`, `archive`. @returns {Promise<object>} The committed entry. */
    change:change=>paced('write',async()=>{
      const prepared=await call('POST','prepare',{ability:'feedback.handle',...change});
      return (await call('POST','commit',{token:prepared.token})).result?.item;
    }),
    /** @param {object} change `id`, `archived`, `revision`. @returns {Promise<object>} The committed entry. */
    setArchived:change=>paced('write',async()=>{
      const prepared=await call('POST','prepare',{ability:'feedback.archive',id:change.id,revision:change.revision,archived:change.archived});
      return (await call('POST','commit',{token:prepared.token})).result?.item;
    }),
    /**
     * Download one attachment, written by the gateway route that already applies the account's own read access.
     * @param {string} id Feedback id.
     * @param {number} index Attachment index, 0–2.
     * @returns {Promise<{bytes:number,type:string}>} What was written.
     */
    attachment:async(id,index)=>{
      await paced('read',async()=>null);
      const response=await request(base+'/api/muse.feedback/'+encodeURIComponent(id)+'/attachments/'+index,{
        headers:{cookie:'__Host-muse='+token,accept:'*/*'},
        signal:AbortSignal.timeout(60_000),
      });
      if(!response.ok){await response.body?.cancel().catch(()=>{});throw new CommandError(response.status===404?1:3,response.status===404?'没有这个附件。':'取附件失败，结果不确定。');}
      const bytes=Buffer.from(await response.arrayBuffer());
      return {bytes:bytes.length,type:response.headers.get('content-type')??'application/octet-stream',data:bytes};
    },
  };
}

/**
 * Parse the arguments one command takes.
 * @param {string[]} argv Arguments after the command name.
 * @param {string[]} valued Options that take a value.
 * @returns {{positional:string[],options:Record<string,string|true>}} Parsed arguments.
 */
function parse(argv,valued){
  const positional=[],options={};
  for(let index=0;index<argv.length;index+=1){
    const token=argv[index];
    if(!token.startsWith('--')){positional.push(token);continue;}
    const [name,inline]=token.slice(2).split('=',2);
    if(valued.includes(name)){
      const value=inline??argv[++index];
      if(value===undefined)throw new CommandError(2,`--${name} 后面要跟一个值。`);
      options[name]=value;
    }else options[name]=inline??true;
  }
  return {positional,options};
}

/**
 * Check one inbox id and revision.
 * @param {string|undefined} id Id from the command line.
 * @param {string|undefined} revision Revision from the command line.
 * @returns {{id:string,revision:number}} Checked values.
 */
function idAndRevision(id,revision){
  if(typeof id!=='string'||!FEEDBACK_ID.test(id))throw new CommandError(2,'id 是 32 位小写十六进制。');
  const value=Number(revision);
  if(!Number.isSafeInteger(value)||value<1)throw new CommandError(2,'--revision 要填 get 看到的那一版。');
  return {id,revision:value};
}

/**
 * The reply text: from `--reply` or a file, never empty.
 * @param {Record<string,string|true>} options Parsed options.
 * @returns {Promise<string>} The reply.
 */
async function replyOf(options,inbox,sessionFile){
  const text=typeof options.reply==='string'?options.reply
    :typeof options['reply-file']==='string'?await readFile(await inFile(inbox,options['reply-file'],'--reply-file',{sessionFile}),'utf8')
      .catch(error=>{throw error instanceof CommandError?error:new CommandError(2,'读不到 --reply-file 那份文件。');}):undefined;
  if(text===undefined)throw new CommandError(2,'要写回复：--reply 或 --reply-file。只改状态时状态要给。');
  const value=text.trim();
  if(!value)throw new CommandError(2,'回复不能是空的。');
  if(value.length>2000)throw new CommandError(2,'回复最多 2000 字。');
  return value;
}

/** Where the command looks for a file when no `--inbox` was given: the folder the person and Muse exchange files in. */
const defaultInbox=()=>process.env.MUSE_FEEDBACK_INBOX;

/**
 * The handover folder the person configured, as its real path. `--inbox` may only name it: the boundary is the configured
 * folder, so a caller cannot move it by handing in another one.
 * @param {string|undefined} option `--inbox`, when the caller gave one.
 * @returns {Promise<string>} The folder's real path.
 */
async function handover(option){
 const configured=defaultInbox();
 if(typeof configured!=='string'||!configured)throw new CommandError(2,'交接文件夹由 $MUSE_FEEDBACK_INBOX 指定：主人先设好它，文件只在这个文件夹里交换。');
 let folder;
 try{folder=await realpath(configured);}
 catch{throw new CommandError(2,`交接文件夹 $MUSE_FEEDBACK_INBOX 指向的 ${configured} 不存在。`);}
 if(option!==undefined){
  const named=await realpath(resolve(option)).catch(()=>null);
  if(named!==folder)throw new CommandError(2,`--inbox 只能指到交接文件夹 ${folder}；文件就放在那里。`);
 }
 return folder;
}

/**
 * One path inside the handover folder, or a refusal. The command reads and writes only files the person and Muse put
 * there: the path is resolved first, so a symbolic link or `..` that leaves the folder is refused, as are the sign-in
 * file and `~/.muse`. The check is made once per path; it keeps an honest caller inside the folder rather than
 * sandboxing a process that already holds it.
 * @param {string|undefined} inbox Handover folder from `--inbox` or the environment.
 * @param {unknown} value Path the argument names.
 * @param {string} what The option, for the refusal.
 * @param {{sessionFile?:string}} [where] The sign-in file this run reads, never a handover file.
 * @returns {Promise<string>} The path to read or write.
 */
async function inFile(inbox,value,what,{sessionFile}={}){
 const folder=await handover(inbox);
 if(typeof value!=='string'||!value)throw new CommandError(2,`${what} 后面要跟一个文件名。`);
 const target=resolve(folder,value);
 // Where the path really lands decides it: an absolute path that reaches the same folder through a link is fine, one that
 // leaves it is not. The deepest part that exists is resolved; the rest is created inside it afterwards.
 let existing=target;
 for(;;){
  const info=await lstat(existing).catch(()=>null);
  if(info!==null){
   if(info.isSymbolicLink())throw new CommandError(2,`${what} 不能是符号链接。`);
   const real=await realpath(existing).catch(()=>null);
   if(real===null||(real!==folder&&!real.startsWith(folder+sep)))throw new CommandError(2,`${what} 解析后不在交接文件夹里。`);
   break;
  }
  const parent=dirname(existing);
  if(parent===existing)throw new CommandError(2,`${what} 不在交接文件夹里。`);
  existing=parent;
 }
 // A sign-in file is never a handover file, even when someone points the folder at the folder that holds it.
 if(sessionFile!==undefined){
  const signIn=await realpath(sessionFile).catch(()=>resolve(sessionFile));
  const real=await realpath(target).catch(()=>target);
  if(real===signIn)throw new CommandError(2,`${what} 不能是登录文件。`);
 }
 if(target.split(sep).includes('.muse'))throw new CommandError(2,`${what} 不能是 ~/.muse 里的文件。`);
 return target;
}

/** Write a JSON file by renaming a complete temporary file, so a reader never sees half of it. */
async function writeJson(file,value){
  await mkdir(dirname(file),{recursive:true,mode:0o700});
  const temporary=join(dirname(file),'.'+randomBytes(6).toString('hex')+'.tmp');
  await writeFile(temporary,JSON.stringify(value,null,2)+'\n',{mode:0o600});
  await rename(temporary,file);
}

/**
 * Run one command.
 * @param {string[]} argv Command line without `node` and the script.
 * @param {{fetch?:typeof fetch,sleep?:Function,now?:()=>number}} [seams] Test seams.
 * @returns {Promise<{code:number,value:object}>} Exit code and the JSON to print.
 */
export async function run(argv,seams={}){
  const [command,...rest]=argv;
  if(command===undefined||command==='--help'||command==='help')return {code:0,value:{usage:USAGE}};
  const valued=['session','inbox','status','limit','offset','revision','reply','reply-file','out','decisions','results','pace'];
  const {positional,options}=parse(rest,valued);
  const sessionFile=typeof options.session==='string'?resolve(options.session):process.env.MUSE_SESSION_FILE??join(homedir(),'.muse','muse-account','session.json');
  const session=await readSession(sessionFile,{allowInsecure:seams.loopback===true});
  const inbox=typeof options.inbox==='string'?options.inbox:defaultInbox();
  const pace=options.pace===undefined?WRITE_PACE_MS:Number(options.pace);
  if(!Number.isFinite(pace)||pace<0)throw new CommandError(2,'--pace 是毫秒数。');
  const client=createFeedbackClient({origin:session.baseUrl,token:session.token,pace,...seams.fetch?{fetch:seams.fetch}:{},...seams.sleep?{sleep:seams.sleep}:{}});

  switch(command){
    case 'list':{
      const status=typeof options.status==='string'?options.status:undefined;
      if(status!==undefined&&status!=='unresolved'&&!STATUSES.includes(status))throw new CommandError(2,'状态是 unresolved、new、reviewing、planned、resolved、closed 之一。');
      const limit=options.limit===undefined?30:Number(options.limit);
      const offset=options.offset===undefined?0:Number(options.offset);
      if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw new CommandError(2,'--limit 是 1 到 100。');
      if(!Number.isSafeInteger(offset)||offset<0)throw new CommandError(2,'--offset 是 0 或更大。');
      const page=await client.list({status,limit,offset});
      return {code:0,value:{state:'ok',command:'list',count:page.items.length,total:page.total,next:page.next,items:page.items}};
    }
    case 'get':{
      const [id]=positional;
      if(typeof id!=='string'||!FEEDBACK_ID.test(id))throw new CommandError(2,'用法：get <32 位十六进制 id>');
      return {code:0,value:{state:'ok',command:'get',item:await client.get(id)}};
    }
    case 'attachment':{
      const [id,index]=positional;
      const out=options.out;
      if(typeof id!=='string'||!FEEDBACK_ID.test(id))throw new CommandError(2,'用法：attachment <id> <0-2> --out <文件>');
      const target=await inFile(inbox,out,'--out',{sessionFile});
      const number=Number(index);
      if(![0,1,2].includes(number))throw new CommandError(2,'附件序号是 0、1、2。');
      const found=await client.attachment(id,number);
      await mkdir(dirname(target),{recursive:true,mode:0o700});
      await writeFile(target,found.data,{mode:0o600});
      return {code:0,value:{state:'ok',command:'attachment',id,index:number,path:target,bytes:found.bytes,type:found.type}};
    }
    case 'update':{
      const [id]=positional;
      const checked=idAndRevision(id,options.revision);
      const status=typeof options.status==='string'?options.status:undefined;
      if(status!==undefined&&!STATUSES.includes(status))throw new CommandError(2,'状态是 new、reviewing、planned、resolved、closed 之一。');
      const reply=await replyOf(options,inbox,sessionFile);
      const item=await client.change({...checked,status,reply,archive:options.archive===true});
      return {code:0,value:{state:'ok',command:'update',item}};
    }
    case 'reply':{
      const [id]=positional;
      const checked=idAndRevision(id,options.revision);
      const status=typeof options.status==='string'?options.status:undefined;
      if(status!==undefined&&!STATUSES.includes(status))throw new CommandError(2,'--status 是 new、reviewing、planned、resolved、closed 之一。');
      const reply=await replyOf(options,inbox,sessionFile);
      // Only the reply changes: ask for the status it already has.
      const current=await client.get(checked.id);
      const item=await client.change({...checked,status:status??current.status,reply,archive:false});
      return {code:0,value:{state:'ok',command:'reply',item}};
    }
    case 'archive':
    case 'restore':{
      const [id]=positional;
      const checked=idAndRevision(id,options.revision);
      const item=await client.setArchived({...checked,archived:command==='archive'});
      return {code:0,value:{state:'ok',command,item}};
    }
    case 'apply':return await apply({options,client,positional,inbox,sessionFile});
    default:throw new CommandError(2,`没有 ${command} 这条命令。\n\n${USAGE}`);
  }
}

/** One decisions file: its batch name and every decision in it. */
const DECISIONS=value=>{
  if(!value||typeof value!=='object'||!Array.isArray(value.items))throw new CommandError(2,'清单要写成 {"batch":"…","items":[…]}。');
  const items=value.items.map((item,index)=>{
    const at=`第 ${index+1} 条`;
    if(!item||typeof item!=='object')throw new CommandError(2,`${at}不是对象。`);
    if(typeof item.id!=='string'||!FEEDBACK_ID.test(item.id))throw new CommandError(2,`${at}的 id 不对。`);
    if(!Number.isSafeInteger(item.revision)||item.revision<1)throw new CommandError(2,`${at}缺 revision。`);
    if(typeof item.status!=='string'||!STATUSES.includes(item.status))throw new CommandError(2,`${at}的 status 不对。`);
    if(typeof item.reply!=='string'||item.reply.length>2000)throw new CommandError(2,`${at}的 reply 要写，可以是空的，最多 2000 字。`);
    return {id:item.id,revision:item.revision,status:item.status,reply:item.reply,archive:item.archive===true};
  });
  return {batch:typeof value.batch==='string'&&value.batch?value.batch:'batch',items};
};

/**
 * Work through a decisions file, writing each result as it lands.
 * @param {{options:object,client:object,positional:string[]}} input Parsed options and the client.
 * @returns {Promise<{code:number,value:object}>} Exit code and a summary.
 */
async function apply({options,client,inbox,sessionFile}){
  const file=await inFile(inbox,options.decisions,'--decisions',{sessionFile});
  let parsed;
  try{parsed=DECISIONS(JSON.parse(await readFile(file,'utf8')));}
  catch(error){throw error instanceof CommandError?error:new CommandError(2,'读不到或看不懂这份清单。');}
  const results=options.results===undefined?join(dirname(file),`results-${parsed.batch}.json`)
    :await inFile(inbox,options.results,'--results',{sessionFile});
  const report={version:1,batch:parsed.batch,at:new Date().toISOString(),source:resolve(file),items:[]};
  const dry=options['dry-run']===true;
  const counts={done:0,already:0,conflict:0,forbidden:0,not_found:0,invalid:0,unknown:0};
  for(const decision of parsed.items){
    if(dry){
      report.items.push({id:decision.id,...decision,result:'dry-run'});
      continue;
    }
    const outcome=await one(decision,client);
    counts[outcome.result]=(counts[outcome.result]??0)+1;
    report.items.push({id:decision.id,...outcome});
    report.at=new Date().toISOString();
    // Written after each entry, so a run that stops keeps what it already did.
    await writeJson(results,report);
  }
  if(dry)return {code:0,value:{state:'ok',command:'apply',dry:true,batch:parsed.batch,items:parsed.items.length,results}};
  // A conflict needs the reader to look again, so a run with any of these did not finish the whole list.
  const failed=counts.conflict+counts.forbidden+counts.not_found+counts.invalid+counts.unknown;
  return {code:failed>0?1:0,value:{state:failed>0?'partial':'ok',command:'apply',batch:parsed.batch,counts,results,
    guidance:failed>0?'有没做成的，看结果文件里每一条的原因。':'整份清单都照做了。'}};
}

/**
 * Do one decision and say what happened.
 * @param {{id:string,revision:number}} decision One item.
 * @param {object} client Feedback client.
 * @returns {Promise<object>} `{result, revision?, status?, reply?}`.
 */
async function one(decision,client){
  try{
    const item=await client.change(decision);
    return {result:'done',revision:item?.revision??null,status:item?.status??null,reply:item?.reply??''};
  }catch(error){
    const code=error?.code;
    // A stale revision may mean an earlier attempt already did it: read now and compare.
    if(code==='conflict'){
      const current=await client.get(decision.id).catch(()=>null);
      // What the decision asked for, in the entry's own terms: an archive asked for means archived now.
      const wanted=decision.archive===true?current?.archivedAt!=null:current?.archivedAt==null;
      if(current&&wanted&&current.status===decision.status&&(current.reply??'')===decision.reply.trim()){
        return {result:'already',revision:current.revision,status:current.status,reply:current.reply??''};
      }
      return {result:'conflict',revision:current?.revision??null,status:current?.status??null,reply:current?.reply??''};
    }
    if(code==='forbidden')return {result:'forbidden'};
    if(code==='not-found')return {result:'not_found'};
    if(code===2)return {result:'invalid'};
    return {result:'unknown',reason:String(error?.message??'').slice(0,200)};
  }
}

/**
 * Run a command and word its failure the way the command answers, so a test reads what a person would.
 * @param {string[]} argv Command line without `node` and the script.
 * @param {object} [seams] Test seams.
 * @returns {Promise<{code:number,value:object}>} Exit code and the JSON to print.
 */
export async function invoke(argv,seams={}){
  try{return await run(argv,seams);}
  catch(error){
    const code=error instanceof CommandError?error.exit:3;
    return {code,value:{state:'failed',code,message:String(error?.message??error).slice(0,400)}};
  }
}

/**
 * Print one answer and set the exit code.
 * @param {string[]} argv Command line.
 * @returns {Promise<number>} Exit code.
 */
async function main(argv){
  const {code,value}=await invoke(argv);
  process.stdout.write(JSON.stringify(value)+'\n');
  return code;
}

// Compare real paths: the tool may be started through a symlink.
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main(process.argv.slice(2)).then(code=>{process.exitCode=code;});
