/** Read the configured station through the console's private MCP socket and its current organization roles. */
import {createStationReader} from './station-mcp-reader.mjs';

const ACCOUNT=/^[A-Za-z0-9_-]{1,64}$/,CONNECTION=/^[0-9a-f]{12}$/;
const PLATFORMS=['hongguo','lvpaopao','douyin','fanqie','qimao'];
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const username=value=>typeof value==='string'&&value.length>0&&value.length<=64&&value.trim()===value&&!/[\p{Cc}]/u.test(value);
const fail=(code,status=400)=>Object.assign(Error(code),{code,status});
const exact=(value,keys)=>plain(value)&&Object.keys(value).every(key=>keys.includes(key));

/**
 * Create private status and catalog routes using the console's configured station socket.
 * The socket writer is trusted to assert the verified gateway account, username and connection.
 * @param {{socketPath?:string|null,resolveAuthorizedContext:Function}} options Configured station and fresh console context.
 * @returns {Promise<Function>} Handler mounted only on the existing private console socket.
 */
export async function createStationMcpHandler({socketPath,resolveAuthorizedContext}){
 const search=await createStationReader({socketPath,resolveAuthorizedContext});
 return async(req,res)=>{
  const send=(status,value)=>{if(res.destroyed)return;res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(value));};
  try{
   if(req.method!=='POST')throw fail('method_not_allowed',405);
   const status=req.url==='/v1/station/status',check=req.url==='/v1/station/identity',read=req.url==='/v1/station/search';
   if(!status&&!check&&!read)throw fail('not_found',404);
   if(req.headers.origin!==undefined||req.headers.authorization!==undefined||req.headers.cookie!==undefined)throw fail('forbidden',403);
   if(!/^application\/json\b/i.test(req.headers['content-type']??''))throw fail('invalid_request');
   const parts=[];let bytes=0;
   for await(const part of req){bytes+=part.length;if(bytes>16*1024)throw fail('request_too_large',413);parts.push(part);}
   let input;try{input=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{throw fail('invalid_request');}
   if(status){
    if(!exact(input,['version'])||input.version!==1)throw fail('invalid_request');
    return send(200,{version:1,enabled:typeof search==='function'&&await search.available()});
   }
   if(!exact(input,check?['version','account','connection','username']:['version','account','connection','username','args'])||input.version!==1
     ||typeof input.account!=='string'||!ACCOUNT.test(input.account)||typeof input.connection!=='string'||!CONNECTION.test(input.connection)
     ||!username(input.username))throw fail('invalid_request');
   if(!search||!await search.available())throw fail('data_unavailable',503);
   if(check){
    const ctx=await resolveAuthorizedContext(input.account,input.username);
    if(!ctx||ctx.me.id!==input.account||ctx.me.disabled||ctx.viewer.state!=='signed-in'
      ||ctx.viewer.account?.disabled||ctx.viewer.account?.id!==input.account)throw fail('identity_unavailable',403);
    return send(200,{version:1,account:input.account,connection:input.connection,available:true});
   }
   if(!exact(input.args,['platform','q','page','limit','sort']))throw fail('invalid_request');
   const {platform,q,page,limit,sort}=input.args;
   if(!PLATFORMS.includes(platform)||typeof q!=='string'||!q.trim()||q!==q.trim()||q.length>200
     ||!Number.isSafeInteger(page)||page<1||page>100000||!Number.isSafeInteger(limit)||limit<1||limit>100||sort!=='recent')throw fail('invalid_request');
   const result=await search(input.account,{platform,q,page,limit,sort},input.username);
   return send(200,{version:1,account:input.account,connection:input.connection,result});
  }catch(error){send(error.status??503,{code:error.code??'data_unavailable'});}
 };
}
