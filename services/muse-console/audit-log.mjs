/**
 * Journal lines for refused sign-ins and management actions (P-C31, owner decisions 12-06).
 *
 * `console_401` says why the console answered 401: `no_cookie` (no sign-in cookie), `no_token` (an interface request
 * without a well-formed account token), `session_rejected` (the gateway did not accept the session), or the reason code
 * the gateway gave for that refusal. One line per reason, method and path every 60 seconds carries how often it happened,
 * so a line comes up to a minute after the first refusal and counts still pending when the process stops are lost.
 *
 * `console_admin_action` is written once per person or wallet an administrator changes: who (`actor`), whom (`target`),
 * which action and its result (`ok`, `refused:<code>` or `failed:<code>`), and for money moved `from`, `to` and `fen`.
 *
 * Lines carry account, wallet and group ids, reason codes, paths and fen only: never names, cookies, tokens, session
 * hashes, addresses or query strings. A line that cannot be written is dropped and never changes the action it describes.
 */

const CODE=/^[a-z0-9_]{1,40}$/;
const ID=/^[A-Za-z0-9:_.@-]{1,80}$/;
const METHODS=new Set(['GET','HEAD','POST']);
const MAX_PATH=120;

/**
 * A reason or result code as it may appear in a line.
 * @param {unknown} value Code from the gateway or a thrown error.
 * @returns {string} The code when it is 1–40 lowercase letters, digits and underscores, else `unknown`.
 */
export const codeOf=value=>typeof value==='string'&&CODE.test(value)?value:'unknown';

const idOf=value=>typeof value==='string'&&ID.test(value)?value:'unknown';

/**
 * The result of a gateway answer for `action`.
 * @param {{status:number,body?:any}} answer Gateway status and parsed body.
 * @returns {string} `ok` for 200 and 201, else `refused:<code>` with the gateway's code or `http_<status>`.
 */
export function answerResult(answer){
 if(answer.status===200||answer.status===201)return 'ok';
 const code=answer.body?.error?.code??answer.body?.code;
 return 'refused:'+(typeof code==='string'&&CODE.test(code)?code:'http_'+answer.status);
}

/**
 * The result of an action that threw.
 * @param {unknown} error Thrown value; a status below 500 is a refusal.
 * @returns {string} `refused:<code>` or `failed:<code>`, the code taken from the error message.
 */
export function errorResult(error){
 const status=Number(error?.status);
 return (status>=400&&status<500?'refused:':'failed:')+codeOf(error?.message);
}

/**
 * Create the journal writer.
 * @param {{write?:(line:string)=>void,windowMs?:number,maxKeys?:number,schedule?:(run:()=>void,ms:number)=>void}} [options] Line sink (standard output by default), the 401 merge window, the most distinct 401 lines per window (further paths are counted under `(other)`) and the timer.
 * @returns {{unauthorized(entry:{reason:unknown,path:string,method:string}):void,action(entry:{actor:string,target:string,action:string,result:string,from?:string,to?:string,fen?:number}):void,flush():void}} 401 counter, action line and an immediate write of pending 401 counts.
 */
export function createAuditLog({write=line=>process.stdout.write(line+'\n'),windowMs=60_000,maxKeys=200,schedule=(run,ms)=>setTimeout(run,ms).unref()}={}){
 const pending=new Map();
 let scheduled=false;
 function emit(line){
  try{write(JSON.stringify(line));}
  catch{/* a journal that cannot be written loses this line; the request it describes is already decided */}
 }
 function flush(){
  scheduled=false;
  const lines=[...pending.values()];
  pending.clear();
  for(const line of lines)emit({level:'info',code:'console_401',...line,window_s:windowMs/1000});
 }
 return {
  unauthorized({reason,path,method}){
   const entry={reason:codeOf(reason),method:METHODS.has(method)?method:'OTHER',path:String(path).slice(0,MAX_PATH)};
   let key=entry.reason+' '+entry.method+' '+entry.path;
   if(!pending.has(key)&&pending.size>=maxKeys){entry.path='(other)';key=entry.reason+' '+entry.method+' (other)';}
   const found=pending.get(key);
   if(found)found.count++;else pending.set(key,{...entry,count:1});
   if(!scheduled){scheduled=true;schedule(flush,windowMs);}
  },
  action({actor,target,action,result,from,to,fen}){
   emit({level:'info',code:'console_admin_action',actor:idOf(actor),target:idOf(target),action:codeOf(action),result:String(result).slice(0,60),
    ...from===undefined?{}:{from:idOf(from)},...to===undefined?{}:{to:idOf(to)},...Number.isSafeInteger(fen)?{fen}:{}});
  },
  flush,
 };
}
