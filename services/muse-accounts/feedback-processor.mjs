/** Server-local feedback processing: HTTP over a Unix socket in a private directory, for the feedback processor command run by root. */
import http from 'node:http';
import net from 'node:net';
import {chmod,lstat,unlink} from 'node:fs/promises';
import {dirname,isAbsolute} from 'node:path';
import {FEEDBACK_NOTICE} from './feedback.mjs';

/** Name recorded in the processing history of every change made through the socket. */
export const FEEDBACK_PROCESSOR_NAME='意见处理员';
// The store grants administrator rights for feedback only; this actor exists nowhere but behind the private socket.
const processor=Object.freeze({id:'feedback-processor',username:FEEDBACK_PROCESSOR_NAME,admin:true});
const STATUSES=['new','reviewing','planned','resolved','closed'];
const MAX_BODY=16384;
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status});};

function answering(path){
 return new Promise(resolve=>{
  const socket=net.connect(path);
  socket.once('connect',()=>{socket.destroy();resolve(true);});
  socket.once('error',()=>resolve(false));
 });
}

async function prepareSocket(socketPath){
 if(typeof socketPath!=='string'||!isAbsolute(socketPath))throw Error('MUSE_FEEDBACK_PROCESSOR_SOCKET must be an absolute path');
 const parent=await lstat(dirname(socketPath));
 if(!parent.isDirectory()||parent.uid!==process.getuid()||(parent.mode&0o077)!==0)
  throw Error('The feedback processor socket directory must be a real directory owned by the gateway account with mode 0700');
 let existing;
 try{existing=await lstat(socketPath);}catch(error){if(error.code==='ENOENT')return;throw error;}
 if(!existing.isSocket())throw Error('The feedback processor socket path holds a file that is not a socket');
 if(await answering(socketPath))throw Error('Another process already serves the feedback processor socket');
 await unlink(socketPath);
}

async function readJson(req){
 if(Number(req.headers['content-length'])>MAX_BODY){req.resume();fail('提交内容过大',413);}
 let bytes=0;const chunks=[];
 for await(const chunk of req){bytes+=chunk.length;if(bytes>MAX_BODY)fail('提交内容过大',413);chunks.push(chunk);}
 let input;
 try{input=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');}catch(error){fail('提交格式不正确');}
 if(!input||typeof input!=='object'||Array.isArray(input))fail('提交格式不正确');
 return input;
}

async function counts(feedback){
 const total=async options=>(await feedback.list(processor,{...options,limit:1})).total;
 const result={unresolved:await total({status:'unresolved'})};
 for(const status of STATUSES)result[status]=await total({status});
 result.archived=await total({archive:'archived'});
 result.total=await total({});
 const oldest=result.unresolved?(await feedback.list(processor,{status:'unresolved',offset:result.unresolved-1,limit:1})).items[0]:undefined;
 result.oldestUnresolvedAt=oldest?.createdAt??null;
 return result;
}

function route(feedback){
 return async(req,res)=>{
  const send=(status,body,type='application/json; charset=utf-8',extra={})=>{
   res.writeHead(status,{'content-type':type,'cache-control':'no-store',...extra});
   res.end(type.startsWith('application/json')?JSON.stringify(body):body);
  };
  try{
   const url=new URL(req.url,'http://feedback-processor'),path=url.pathname;
   const match=path.match(/^\/feedback\/([a-f0-9]{32})(?:\/(attachments\/([0-2])|archive))?$/);
   if(req.method==='GET'){
    if(path==='/feedback/count')send(200,await counts(feedback));
    else if(path==='/feedback'){
     const number=(name,fallback)=>url.searchParams.has(name)?Number(url.searchParams.get(name)):fallback;
     const page=await feedback.list(processor,{offset:number('offset',0),limit:number('limit',30),
      status:url.searchParams.get('status')||undefined,archive:url.searchParams.get('view')||'all'});
     send(200,{notice:FEEDBACK_NOTICE,...page});
    }else if(match?.[3]!==undefined){
     const attachment=await feedback.attachment(processor,match[1],Number(match[3]));
     send(200,attachment.data,attachment.type,{'content-length':attachment.data.length});
    }else if(match&&!match[2])send(200,{notice:FEEDBACK_NOTICE,item:await feedback.get(processor,match[1])});
    else fail('没有这个接口',404);
    return;
   }
   const update=match&&!match[2]&&req.method==='PATCH',archive=match?.[2]==='archive'&&req.method==='POST';
   if(!update&&!archive)fail('操作不支持',405);
   const input=await readJson(req);
   send(200,{notice:FEEDBACK_NOTICE,item:update?await feedback.update(processor,match[1],input):await feedback.setArchived(processor,match[1],input)});
  }catch(error){
   if(!error.status)console.error('[muse-feedback-processor] request failed: '+String(error?.code??error?.name??'error').slice(0,40));
   if(res.headersSent||res.destroyed)res.destroy();else send(error.status||500,{error:error.status?error.message:'意见保存或读取失败，请稍后重试'});
  }
 };
}

/** Serve feedback processing on a Unix socket. Only root and the gateway's own account can open it, because its directory is private
 * to the gateway account; it takes no key or token and accepts no network client. Changes are recorded as {@link FEEDBACK_PROCESSOR_NAME}.
 * Routes: `GET /feedback/count`; `GET /feedback` with the `status`, `view`, `offset` and `limit` of `GET /api/muse.feedback`; `GET /feedback/<id>`;
 * `GET /feedback/<id>/attachments/<index>`; `PATCH /feedback/<id>` with `{status, reply, revision}`; `POST /feedback/<id>/archive` with `{revision, archived}`.
 * A stale socket left by a stopped gateway is replaced.
 * @param {object} options `{feedback, socketPath}`: the gateway's feedback store and an absolute path inside a directory the gateway account owns with mode 0700.
 * @returns {Promise<{socketPath:string, close:()=>Promise<void>}>} The listening processor; `close` stops it and removes the socket file.
 * @throws {Error} A relative path, a directory that other accounts can enter, a file at the path that is not a socket, or another listener on it.
 */
export async function openFeedbackProcessor({feedback,socketPath}){
 await prepareSocket(socketPath);
 const server=http.createServer(route(feedback));
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socketPath,()=>{server.off('error',reject);resolve();});});
 try{await chmod(socketPath,0o600);}
 catch(error){await new Promise(resolve=>server.close(resolve));throw error;}
 let closing;
 return {socketPath,close(){
  closing??=new Promise((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();});
  return closing;
 }};
}
