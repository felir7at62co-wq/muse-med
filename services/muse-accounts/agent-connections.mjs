/**
 * What a signed-in person asks about the agents connected to their own account: see them, and disconnect one.
 *
 * The console calls these two routes behind its page with the person's session cookie. A request that carries an
 * `Authorization` header is refused, so neither an agent's credential nor a desktop sign-in reaches them. No answer
 * carries a credential, a part of one, or a digest: a connection is named by its id, which opens nothing.
 */
import {MCP_PATH} from './agent-oauth.mjs';

export const CONNECTIONS_PATH='/api/muse/agent-connections';
const DISCONNECT=/^\/api\/muse\/agent-connections\/([^/]+)\/disconnect$/;
const JSON_HEADERS={'content-type':'application/json; charset=utf-8','cache-control':'no-store'};

/**
 * Build the handler for `GET /api/muse/agent-connections` and `POST /api/muse/agent-connections/<id>/disconnect`.
 * @param {{access:{live(account:object):object[], owned(account:object,id:unknown):{id:string,agent:string}|null, disconnect(account:object,id:unknown):boolean}, publicOrigin:string, originOK:(req:object,required?:boolean)=>boolean, rate:(req:object,type:string,limit:number)=>boolean, reply:(res:object,status:number,text:string,extra?:object)=>void}} options The connection store, the site's public origin, and the gateway's own origin check, rate limiter and reply.
 * @returns {{handle(req:object,res:object,context:{path:string,session:{id:string,account:object}}):void}} `handle` answers every request under the connections path for the signed-in person.
 */
export function createAgentConnections({access,publicOrigin,originOK,rate,reply}){
 const out=(res,status,body,extra)=>reply(res,status,JSON.stringify(body),{...JSON_HEADERS,...extra});
 const missing=res=>out(res,404,{code:'not_found',reason:'没有这条连接'});
 return {
  handle(req,res,{path,session}){
   if(req.headers.authorization!==undefined)return out(res,403,{code:'browser_only',reason:'这里只给登录后的管理台页面用'});
   if(path===CONNECTIONS_PATH){
    if(req.method!=='GET')return out(res,405,{code:'method_not_allowed',reason:'这个地址只能读'},{allow:'GET'});
    return out(res,200,{items:access.live(session.account),mcp_url:publicOrigin+MCP_PATH});
   }
   const id=DISCONNECT.exec(path)?.[1];
   if(id===undefined)return missing(res);
   if(req.method!=='POST')return out(res,405,{code:'method_not_allowed',reason:'断开要用 POST'},{allow:'POST'});
   if(!originOK(req,true))return out(res,403,{code:'origin_rejected',reason:'请求不是从本站的页面发出的'});
   if(!rate(req,'agent-disconnect:'+session.id,30))return out(res,429,{code:'rate_limited',reason:'请稍后再试'},{'retry-after':'60'});
   const connection=access.owned(session.account,id);
   if(!connection)return missing(res);
   access.disconnect(session.account,id);
   return out(res,200,connection);
  },
 };
}
