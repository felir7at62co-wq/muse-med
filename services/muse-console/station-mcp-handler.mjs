/** Read the configured station through the console's private MCP socket and its current organization roles. */
import {abilitiesFor} from './muse-abilities.mjs';
import {createStationReader} from './station-mcp-reader.mjs';
import {adxDay,adxTopicArgs} from './adx-reads.mjs';

const ACCOUNT=/^[A-Za-z0-9_-]{1,64}$/,CONNECTION=/^[0-9a-f]{12}$/;
const PLATFORMS=['hongguo','lvpaopao','douyin','fanqie','qimao'];
const SHORTDRAMAS_BOARDS=['hongguo_hot','hongguo_rating','hongguo_upcoming','douyin_hot'];
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const username=value=>typeof value==='string'&&value.length>0&&value.length<=64&&value.trim()===value&&!/[\p{Cc}]/u.test(value);
const fail=(code,status=400)=>Object.assign(Error(code),{code,status});
const exact=(value,keys)=>plain(value)&&Object.keys(value).every(key=>keys.includes(key));
const whole=(value,low,high)=>value===undefined||Number.isSafeInteger(value)&&value>=low&&value<=high;
const words=(value,max)=>value===undefined||typeof value==='string'&&value.length<=max;
/** Arguments each board read accepts; the Muse ability applies its defaults to what is left out. */
const BOARD_ARGS={
 board:args=>exact(args,['platform','period','date','board'])&&(args.platform===undefined||PLATFORMS.includes(args.platform))
  &&(args.period===undefined||['day','week','month'].includes(args.period))&&(args.date===undefined||typeof args.date==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(args.date))
  &&words(args.board,200)&&args.board!=='',
 adx:args=>exact(args,['q','date','page','limit'])&&(args.date===undefined||adxDay(args.date))
  &&words(args.q,100)&&whole(args.page,1,100000)&&whole(args.limit,1,50),
 adxThemes:args=>adxTopicArgs(args,false),
 adxThemeWorks:args=>adxTopicArgs(args,true),
 shortdramas:args=>exact(args,['board','offset','limit','date'])&&(args.board===undefined||SHORTDRAMAS_BOARDS.includes(args.board))
  &&whole(args.offset,0,99)&&whole(args.limit,1,25)&&(args.date===undefined||typeof args.date==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(args.date)),
};

/**
 * Run a Muse read ability over the given station source, so an outside agent's board read and Muse's give the same rows.
 * @param {object} ctx Fresh console context of the verified account.
 * @param {string} name Read ability name.
 * @param {object} args Ability arguments.
 * @param {object} data Uncached station source.
 * @returns {Promise<object>} The ability's answer.
 */
function museRead(ctx,name,args,data){
 return abilitiesFor({manage:false,readsScripts:false,role:'member',sources:{data},candidates:false}).get(name).run(ctx,args);
}

/**
 * Create private status, catalog and board routes using the console's configured station socket.
 * The socket writer is trusted to assert the verified gateway account, username and connection.
 * @param {{socketPath?:string|null,resolveAuthorizedContext:Function,readAbility?:Function,fetch?:Function}} options Configured station,
 *  fresh console context, the runner of a read ability for `/v1/station/board` (default: the Muse read ability of the same name), and
 *  the station request function `createDataSource` takes (default: the socket).
 * @returns {Promise<Function>} Handler mounted only on the existing private console socket.
 */
export async function createStationMcpHandler({socketPath,resolveAuthorizedContext,readAbility=museRead,fetch}){
 const search=await createStationReader({socketPath,resolveAuthorizedContext,readAbility,fetch});
 return async(req,res)=>{
  const send=(status,value)=>{if(res.destroyed)return;res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(value));};
  try{
   if(req.method!=='POST')throw fail('method_not_allowed',405);
   const status=req.url==='/v1/station/status',check=req.url==='/v1/station/identity',read=req.url==='/v1/station/search';
   const board=req.url==='/v1/station/board';
   if(!status&&!check&&!read&&!board)throw fail('not_found',404);
   if(req.headers.origin!==undefined||req.headers.authorization!==undefined||req.headers.cookie!==undefined)throw fail('forbidden',403);
   if(!/^application\/json\b/i.test(req.headers['content-type']??''))throw fail('invalid_request');
   const parts=[];let bytes=0;
   for await(const part of req){bytes+=part.length;if(bytes>16*1024)throw fail('request_too_large',413);parts.push(part);}
   let input;try{input=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{throw fail('invalid_request');}
   if(status){
    if(!exact(input,['version'])||input.version!==1)throw fail('invalid_request');
    const enabled=typeof search==='function'&&await search.available();
    return send(200,{version:1,enabled,...enabled&&typeof search.board==='function'?{boards:true,adxTopics:true}:{}});
   }
   const fields=check?['version','account','connection','username']:board?['version','account','connection','username','tool','args']
    :['version','account','connection','username','args'];
   if(!exact(input,fields)||input.version!==1
     ||typeof input.account!=='string'||!ACCOUNT.test(input.account)||typeof input.connection!=='string'||!CONNECTION.test(input.connection)
     ||!username(input.username))throw fail('invalid_request');
   if(!search||!await search.available())throw fail('data_unavailable',503);
   if(check){
    const ctx=await resolveAuthorizedContext(input.account,input.username);
    if(!ctx||ctx.me.id!==input.account||ctx.me.disabled||ctx.viewer.state!=='signed-in'
      ||ctx.viewer.account?.disabled||ctx.viewer.account?.id!==input.account)throw fail('identity_unavailable',403);
    return send(200,{version:1,account:input.account,connection:input.connection,available:true});
   }
   if(board){
    if(typeof search.board!=='function'||!Object.hasOwn(BOARD_ARGS,input.tool))throw fail('not_found',404);
    if(!BOARD_ARGS[input.tool](input.args))throw fail('invalid_request');
    const result=await search.board(input.account,{tool:input.tool,args:input.args},input.username);
    if(!plain(result))throw fail('data_unavailable',503);
    return send(200,{version:1,account:input.account,connection:input.connection,result});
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
