/**
 * The HTTP interface, on loopback behind nginx. Muse clients send their account token and use `/api/muse-client/source/…`;
 * the console reads figures and per-work availability with the service key under `/api/service/source/…`.
 */
import http from 'node:http';
import {readFileSync} from 'node:fs';
import {timingSafeEqual} from 'node:crypto';
import {RequestError} from './planner.mjs';

const BODY_LIMIT=16*1024;
const CLIENT='/api/muse-client/source/';
const SERVICE='/api/service/source/';

/**
 * Read the service key (64 hex characters) from a private file.
 * @param {string} path Key file.
 * @returns {Buffer} Key bytes.
 */
export function readServiceKey(path){
 const text=readFileSync(path,'utf8').trim();
 if(!/^[0-9a-fA-F]{64}$/.test(text))throw new Error('MUSE_SOURCE_SERVICE_KEY_FILE must hold 64 hex characters');
 return Buffer.from(text,'hex');
}

function keyMatches(headers,key){
 const supplied=headers['x-muse-source-key'];
 if(!key||typeof supplied!=='string'||!/^[0-9a-fA-F]{64}$/.test(supplied))return false;
 const candidate=Buffer.from(supplied,'hex');
 return candidate.length===key.length&&timingSafeEqual(candidate,key);
}

async function readJson(request){
 const chunks=[];let size=0;
 for await(const chunk of request){
  size+=chunk.length;
  if(size>BODY_LIMIT)throw new RequestError(413,'too-large','请求体太大');
  chunks.push(chunk);
 }
 try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
 catch{throw new RequestError(400,'invalid-json','请求体不是 JSON');}
}

/**
 * Create the HTTP server (not yet listening).
 * @param {{service:ReturnType<typeof import('./service.mjs').createService>,identity:Function,serviceKey:Buffer|null,log?:(entry:object)=>void}} deps Collaborators.
 * @returns {http.Server} Server.
 */
export function createServer(deps){
 const log=deps.log??(()=>{});
 const send=(response,status,body)=>{
  const text=JSON.stringify(body);
  response.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','content-length':Buffer.byteLength(text)});
  response.end(text);
 };

 async function route(request,response){
  const url=new URL(request.url,'http://local');
  const method=request.method;
  if(url.pathname==='/healthz'&&method==='GET')return send(response,200,{ok:true});

  if(url.pathname.startsWith(SERVICE)){
   if(!keyMatches(request.headers,deps.serviceKey))throw new RequestError(401,'service-key-required','需要服务密钥');
   const path=url.pathname.slice(SERVICE.length);
   if(path==='works'&&method==='GET'){
    const ids=(url.searchParams.get('ids')??'').split(',').filter(Boolean);
    if(!ids.length||ids.length>100)throw new RequestError(400,'invalid-input','ids 须有 1 到 100 个');
    return send(response,200,{works:deps.service.works(ids)});
   }
   const link=/^link\/([a-z]+)\/(\d{1,32})\/(\d{1,6})$/.exec(path);
   if(link&&method==='GET'){
    const found=deps.service.linkFor(link[1],link[2],Number(link[3]));
    if(!found)throw new RequestError(404,'not-found','这一集没有现成的文件');
    return send(response,200,found);
   }
   throw new RequestError(404,'not-found','没有这个接口');
  }

  if(!url.pathname.startsWith(CLIENT))throw new RequestError(404,'not-found','没有这个接口');
  const who=await deps.identity(request.headers);
  if(who.denied==='login')throw new RequestError(401,'sign-in-required','请先登录 Muse');
  if(who.denied)throw new RequestError(503,'identity-unavailable','暂时无法确认 Muse 账号，请稍后再试');
  const path=url.pathname.slice(CLIENT.length);
  const origin=request.headers['x-muse-client'];

  if(path==='status'&&method==='GET')return send(response,200,deps.service.status(who));
  if(path==='danmaku'&&method==='GET'){
   return send(response,200,await deps.service.danmaku({platform:url.searchParams.get('platform')??undefined,
    workId:url.searchParams.get('workId')??undefined,episodes:url.searchParams.get('episodes')??undefined}));
  }
  if(path==='downloads'&&method==='POST'){
   const result=await deps.service.submit(who,await readJson(request),Array.isArray(origin)?origin[0]:origin);
   return send(response,result.state==='preparing'?202:200,result);
  }
  if(path==='downloads'&&method==='GET'){
   return send(response,200,deps.service.list(who,{scope:url.searchParams.get('scope')??undefined,platform:url.searchParams.get('platform')??undefined,
    workId:url.searchParams.get('workId')??undefined,limit:url.searchParams.get('limit')??undefined,before:Number(url.searchParams.get('before'))||undefined}));
  }
  const one=/^downloads\/([0-9a-f-]{36})$/.exec(path);
  if(one&&method==='GET')return send(response,200,deps.service.get(who,one[1]));
  if(path==='settings'&&method==='GET')return send(response,200,deps.service.settings(who,who.admin));
  if(path==='settings'&&method==='PUT')return send(response,200,deps.service.updateSettings(who,who.admin,await readJson(request)));
  if(path==='summary'&&method==='GET')return send(response,200,deps.service.summary(who,who.admin,Number(url.searchParams.get('days'))||7));
  throw new RequestError(404,'not-found','没有这个接口');
 }

 return http.createServer((request,response)=>{
  route(request,response).catch(error=>{
   if(error instanceof RequestError)return send(response,error.status,{error:error.code,message:error.message});
   log({level:'error',event:'request-failed',path:request.url?.split('?')[0],message:String(error?.message??error)});
   return send(response,500,{error:'internal',message:'服务内部出错'});
  });
 });
}
