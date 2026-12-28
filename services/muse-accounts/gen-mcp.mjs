/**
 * Scoped MCP (`POST /api/muse/mcp`). The gateway contributes only services enabled at this site. Each connection
 * sees the instructions and tools its owner approved. Generation reads still use `relay.read` and `credit.me`.
 *
 * The wire follows the MCP specification (modelcontextprotocol.io), Streamable HTTP with plain JSON answers:
 *   * a request answers `application/json`; a notification answers 202 with no body; GET and DELETE answer 405, the
 *     documented reply of a server without a push stream; one message per POST (no batches);
 *   * both eras are served, because a client of one era cannot reach a server that speaks only the other (the
 *     specification's compatibility matrix). An `initialize` request, or a request without the modern marks, gets the
 *     handshake revisions (2024-11-05 to 2025-11-25). A request with an `Mcp-Method` header or a protocol version in
 *     `params._meta` gets revision 2026-07-28: no handshake, `server/discover`, the request headers checked against the
 *     body, and `resultType` (with `ttlMs` and `cacheScope` on cacheable results);
 *   * no session id is issued in either era and the door keeps no state per connection.
 *
 * Every request carries `Authorization: Bearer <access credential>` (agent-access.mjs); anything else answers 401 without
 * saying why, and the 401 names where an agent signs in (agent-oauth.mjs `doorChallenge`). An `Origin` header that is not
 * this site answers 403.
 */
import {AGENT_SCOPES,DEFAULT_SCOPE,KNOWLEDGE_SCOPE} from './agent-access.mjs';
import {doorChallenge} from './agent-oauth.mjs';

const MODERN='2026-07-28';
const HANDSHAKE=Object.freeze(['2025-11-25','2025-06-18','2025-03-26','2024-11-05']);
const SUPPORTED=Object.freeze([MODERN,...HANDSHAKE]);
const META_VERSION='io.modelcontextprotocol/protocolVersion',META_CAPABILITIES='io.modelcontextprotocol/clientCapabilities',META_SERVER='io.modelcontextprotocol/serverInfo';
/** Largest request body the door reads; the gateway stops reading one byte past it. */
export const MCP_MAX_BODY=256*1024;
const LIST_TTL_MS=300000,CALLS_PER_MINUTE=120;

const PARSE_ERROR=-32700,INVALID_REQUEST=-32600,METHOD_NOT_FOUND=-32601,INVALID_PARAMS=-32602,HEADER_MISMATCH=-32020,UNSUPPORTED_VERSION=-32022;

const SERVER_INFO=Object.freeze({name:'muse-gen',title:'Muse 生成服务',version:'1.0.0'});
/** The instructions for generation reads. Clients cut long instructions (Claude Code at 4096 characters), so this stays short. */
export const INSTRUCTIONS=[
 '这是 Muse 生成服务（出图、出视频）的门。你是某个人用飞书登录后连上来的，查到的都是这个人自己的东西。',
 '',
 '以下生成查询工具都是只读的，不花钱：',
 '- gen_models：有哪些模型、每个的价格、现在通不通、能出什么比例、分辨率和时长。估价或做计划之前先查它，不要凭记忆报价，价格会变。',
 '- gen_jobs、gen_job：这个人的生成任务和成品。state 是 queued（排队）、running（在做）、done（做完）、failed（失败）、canceled（取消）、uncertain（先核原单，不能假定未受理或未扣费）。视频 error.diagnostic 是脱敏诊断码、阶段、受理证据、已确认的上游码或参数、上游明确给出的可重试性和等待、已报告的用量以及供应商扣费是否已核；null 和 unknown 表示未知。error.alternatives 是当时可以换的模型，不代表应当重试。成品要下载链接，在 gen_job 里带 links:true，链接一小时内有效。',
 '- account_balance：余额和本月额度。',
 '',
 '钱的单位：名字以 _fen 结尾的是分，yuan 或 yuan_per_unit 是元。任务的 cost.state：estimated 是估算，exact 是已结算，unpriced 是没有价格，refunded 是已退回。',
 '',
 '提交生成（出图、出视频）还没有在这个门上开放；用户要出图出视频，请他在 Muse 或管理台里做。',
].join('\n');

const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
// Match the data station's Muse username rules; this value comes only from the verified gateway account.
const stationUsername=value=>typeof value==='string'&&value.length>0&&value.length<=64&&value.trim()===value&&!/[\p{Cc}]/u.test(value);
const JOB_STATES=['queued','running','done','failed','canceled','uncertain'],JOB_KINDS=['image','video','upscale','erase'];

/** A tool call that cannot be answered: the model reads the code and the Chinese reason and can correct itself. */
class ToolRefusal extends Error{
 constructor(code,reason,details){super(code);this.code=code;this.reason=reason;this.details=details;}
}
/** Internal refusal when a connection ends during a read. */
class ConnectionEnded extends Error{}
/**
 * Refuse a tool call with a safe, actionable reason.
 * @param {string} code Public error code.
 * @param {string} reason Explanation for the caller.
 * @param {object} [details] Public JSON fields already validated by the contributing tool.
 * @returns {Error} Refusal recognized by the MCP handler.
 */
export const refuse=(code,reason,details)=>new ToolRefusal(code,reason,details);
// A read's HTTP-shaped answer as a tool value: any status but 200 is a refusal with the route's own code and reason.
const settled=outcome=>{
 if(outcome.status===200)return outcome.value;
 throw refuse(String(outcome.value?.code??'failed'),String(outcome.value?.reason??'这次没查到，请稍后再试'));
};
const scalarMatches=(value,rule)=>rule.type==='string'
 ?typeof value==='string'&&value.length>=(rule.minLength??0)&&value.length<=(rule.maxLength??Infinity)
   &&(!rule.enum||rule.enum.includes(value))&&(!rule.pattern||new RegExp(rule.pattern).test(value))
 :rule.type==='integer'?Number.isSafeInteger(value)&&value>=(rule.minimum??-Infinity)&&value<=(rule.maximum??Infinity)
 :rule.type==='boolean'&&typeof value==='boolean';

// The station accepts decimal string IDs; download tools use bounded integer arrays.
function argumentMatches(value,rule){
 if(rule.type!=='array')return scalarMatches(value,rule);
 if(!Array.isArray(value)||value.length<(rule.minItems??0)||value.length>(rule.maxItems??Infinity))return false;
 if(rule.items?.type==='string'){
  if(!Number.isSafeInteger(rule.maxItems)||rule.maxItems>50)return false;
 }else if(rule.items?.type!=='integer')return false;
 return (!rule.uniqueItems||new Set(value).size===value.length)&&value.every(item=>scalarMatches(item,rule.items));
}

// Arguments are checked here the way the schema states them; the route behind the tool checks values again.
function checked(args,schema){
 if(!plain(args))throw refuse('invalid_request','参数要是一个 JSON 对象');
 for(const key of Object.keys(args))if(!Object.hasOwn(schema.properties,key))throw refuse('invalid_request',`不认识的参数 ${key}`);
 for(const key of schema.required??[])if(args[key]===undefined)throw refuse('invalid_request',`缺少参数 ${key}`);
 for(const [key,value] of Object.entries(args)){
  const rule=schema.properties[key];
  if(!argumentMatches(value,rule))throw refuse('invalid_request',`参数 ${key} 不对：${rule.description}`);
 }
 return args;
}

const READ_ONLY=Object.freeze({readOnlyHint:true,openWorldHint:false});
/**
 * The tools, in the order clients list them. `run(args, context)` answers the structured value; `context` is
 * `{session:{id}, relay, credit, requireGenerationAccess}` where `relay.read` and `credit.me` are the gateway's own reads.
 */
const TOOLS=[
 {
  name:'gen_models',title:'模型和价格',annotations:READ_ONLY,
  description:'查现在能用的生成模型：出图（image）、出视频（video）、转高清（upscale）、去字幕（erase）。视频模型的 capabilities 是本渠道接受的参考素材、首帧、声音、数量和默认参数；durations 是可选整数秒。价格（price）、状态（status）和近期成功率（stats）会变化。估价和选模型之前先查。',
  inputSchema:{type:'object',additionalProperties:false,properties:{
   kind:{type:'string',enum:JOB_KINDS,description:'只看一类：image、video、upscale 或 erase；不填看全部'},
  }},
  async run(args,{session,relay}){
   const all=settled(await relay.read('models',{},session));
   return args.kind?{[args.kind]:all[args.kind]??null}:all;
  },
 },
 {
  name:'gen_jobs',title:'我的生成任务',annotations:READ_ONLY,
  description:'查这个人自己的生成任务，新的在前。每条有任务号 job_id、状态 state、模型、项目、花费 cost、出错原因 error、成品 outputs（成品编号和尺寸）。常规查询不填时间查最近 7 天，一次最多跨 31 天。结果里的 next 不为空时还有下一页，把它原样放进 cursor 再查。已登记的本人项目视频也可按项目编号和原号批量回读状态、进度与归属，不受时间窗口限制。',
  inputSchema:{type:'object',additionalProperties:false,properties:{
   state:{type:'string',enum:JOB_STATES,description:'只看一种状态：queued、running、done、failed、canceled、uncertain'},
   kind:{type:'string',enum:JOB_KINDS,description:'只看一类：image、video、upscale 或 erase'},
   project:{type:'string',maxLength:100,description:'只看一个项目，填项目名，最多 100 个字'},
   project_id:{type:'string',maxLength:19,description:'批量核本人视频片段时填已有项目编号 pj_…，须同时给 ids 和 kind:video，不与其他筛选混用'},
   ids:{type:'string',maxLength:1399,description:'批量核已有本人视频片段的 1–50 个 gj_… 原号，用逗号分隔，重复号去重；须有 project_id 和 kind:video；不返回无权或归属未核的原单'},
   q:{type:'string',maxLength:50,description:'在提示词开头里找这段字，最多 50 个字'},
   from:{type:'string',maxLength:40,description:'开始时间，带时区，例如 2026-12-01T00:00:00+08:00'},
   to:{type:'string',maxLength:40,description:'结束时间，带时区，例如 2026-12-11T23:59:59+08:00'},
   limit:{type:'integer',minimum:1,maximum:50,description:'一页几条，1 到 50，默认 20'},
   cursor:{type:'string',maxLength:400,description:'上一页结果里的 next，原样填回；换了筛选条件要从第一页重新查'},
  }},
  async run(args,{session,relay}){
   const search=new URLSearchParams();
   for(const [key,value] of Object.entries(args))search.set(key,String(value));
   return settled(await relay.read('jobs',{search},session));
  },
 },
 {
  name:'gen_job',title:'一条生成任务',annotations:READ_ONLY,
  description:'查这个人自己的一条生成任务：原 job_id 和 request_id、状态、进度、提示词开头、模型、花费、脱敏失败诊断、可见镜头目标和成品。诊断的 supplier_usage_tokens 是供应商报告的用量，supplier_charge 是供应商扣费证据，cost 是网关记录；未知不作零。本人 input_snapshot 是原请求参数、引用编号及可核实的资产版本快照；null 是未知，资产版本列表不保证涵盖所有参考。成品要下载链接时带 links:true，每个成品会多一个 link（url 一小时内有效）；任务没做完时没有链接。',
  inputSchema:{type:'object',additionalProperties:false,required:['job_id'],properties:{
   job_id:{type:'string',maxLength:40,description:'任务号，gen_jobs 结果里的 job_id，样子是 gj_ 加 24 位十六进制'},
   links:{type:'boolean',description:'true 时给每个成品一个临时下载链接'},
  }},
  async run(args,{session,relay,requireGenerationAccess}){
   const job=settled(await relay.read('job',{id:args.job_id},session));
   if(!args.links||!job.outputs.length)return job;
   requireGenerationAccess();
   const {items}=settled(await relay.read('links',{refs:job.outputs.map(output=>output.ref)},session,{beforeLink:requireGenerationAccess}));
   const byRef=new Map(items.map(item=>[item.ref,item.ok?{url:item.url,expires_at:item.expires_at,mime:item.mime,bytes:item.bytes}:{unavailable:item.reason}]));
   return {...job,outputs:job.outputs.map(output=>({...output,link:byRef.get(output.ref)??{unavailable:'签名链接暂时出不来，请稍后再试'}}))};
  },
 },
 {
  name:'account_balance',title:'余额和额度',annotations:READ_ONLY,
  description:'查这个人的钱：balance 是余额（total_fen 一共分到多少、used_fen 已用加已预留、left_fen 还剩多少，单位都是分；by_kind 是按种类的花费；days_left 是按近 7 天的花法估还能用几天），quota 是本月生成额度（limit_fen 上限、used_fen 已用、left_fen 还剩、blocked 为 true 时生成已被停，reason 是原因）。哪一项是 null 表示这个环境没开那一项。',
  inputSchema:{type:'object',additionalProperties:false,properties:{}},
  async run(_args,{session,relay,credit}){
   return {balance:credit?credit.me(session.id):null,quota:settled(await relay.read('quota',{},session))};
  },
 },
];
// Discovery and dispatch share a table. A contribution cannot reuse an existing name or inherit a different scope.
function catalog(relay,contributions){
 const groups=[],byName=new Map(),bound=new Set(['data.read']);
 if(contributions.some(group=>group.scope===DEFAULT_SCOPE))throw Error('Extra tools cannot use the default generation scope');
 for(const {scope,note,tools,available,oauthOffered,bindUsername} of [...relay?.read?[{scope:DEFAULT_SCOPE,note:INSTRUCTIONS,tools:TOOLS}]:[],...contributions]){
  if(!Object.hasOwn(AGENT_SCOPES,scope)||!tools.length)throw Error('Invalid MCP contribution');
  const book=scope.startsWith('fanqie.');
  if(book&&(!bindUsername||typeof available!=='function'||typeof oauthOffered!=='function'))throw Error('Invalid Fanqie MCP contribution');
  if(bindUsername)bound.add(scope);
  const listed=tools.map(({name,title,description,inputSchema,annotations,run,scope:required=scope})=>{
   if(byName.has(name)||required!==scope)throw Error('Duplicate MCP tool or mismatched scope: '+name);
   if(book!==name.startsWith('fanqie_')||book&&annotations?.readOnlyHint!==(scope==='fanqie.read'))
    throw Error('Invalid Fanqie tool or mismatched scope');
   // An unannotated contribution is treated as state-changing if its authorization expires during a call.
   byName.set(name,{scope,inputSchema,run,readOnly:annotations?.readOnlyHint===true});
   return {name,title,description,inputSchema,annotations};
  });
  groups.push({scope,note,listed,available,oauthOffered});
 }
 if(!groups.length)throw Error('The MCP door needs an enabled service');
 const cache=contributions.length?{ttlMs:0,cacheScope:'private'}:{ttlMs:LIST_TTL_MS,cacheScope:'public'};
 return {byName,cache,bound,initialScope:groups[0].scope,async forCaller(scopes,context){
  const visible=[];
  for(const group of groups){
   if(!scopes.has(group.scope))continue;
   if(bound.has(group.scope))context.requireActiveScope(group.scope);
   if(!group.available||await group.available(context))visible.push(group);
  }
  const knowledge=visible.find(group=>group.scope===KNOWLEDGE_SCOPE);
  const books=visible.some(group=>group.scope.startsWith('fanqie.'));
  const info=books?{...SERVER_INFO,title:visible.every(group=>group.scope.startsWith('fanqie.'))?'Muse 番茄 IP':'Muse 管理台'}:knowledge?{...SERVER_INFO,title:visible.length>1?'Muse 生成服务与公司知识':'Muse 公司知识'}:SERVER_INFO;
  // Clients can show only the beginning of the instructions. Keep the tool list in registration order.
  const guidance=knowledge?[knowledge,...visible.filter(group=>group!==knowledge)]:visible;
  return {info,instructions:[...new Set(guidance.map(group=>group.note))].join('\n\n'),tools:visible.flatMap(group=>group.listed)};
 }};
}

// An `Mcp-Name` header value: plain, or `=?base64?<base64 of the UTF-8 name>?=` for names a header cannot carry.
function headerName(value){
 const encoded=/^=\?base64\?([A-Za-z0-9+/=_-]*)\?=$/.exec(value);
 return encoded?Buffer.from(encoded[1],'base64').toString('utf8'):value;
}

/**
 * Create the door.
 * @param {object} options `{access, accounts, relay?, credit?, publicOrigin, contributions?, now?, onWarn?}`: the connection store
 *  (agent-access.mjs `verify`), the account store, the generation relay (gen-relay.mjs `read`), the money routes
 *  (credit-http.mjs `me`; without them a balance reads null), this site's origin and enabled scoped contributions.
 * @returns {(request:{method:string, headers:object, body:string})=>Promise<{status:number, headers:object, body:string|null, beforeReply?:()=>{status:number, headers:object, body:string|null}}>} The handler; a carrier calls `beforeReply`, when present, immediately before writing.
 */
export function createGenMcp({access,accounts,relay,credit,publicOrigin,contributions=[],now=Date.now,onWarn=()=>{}}){
 if(!access||!accounts)throw Error('The MCP door needs the agent connections and the accounts');
 const catalogOf=catalog(relay,contributions);
 const json={'content-type':'application/json; charset=utf-8','cache-control':'no-store'};
 const out=(status,value,extra={})=>({status,headers:{...json,...extra},body:value===null?null:JSON.stringify(value)});
 const result=(id,value)=>({jsonrpc:'2.0',id,result:value});
 const fault=(id,code,message,data)=>({jsonrpc:'2.0',id:id??null,error:{code,message,...data===undefined?{}:{data}}});
 const unsupported=(id,requested)=>out(400,fault(id,UNSUPPORTED_VERSION,'Unsupported protocol version',{supported:SUPPORTED,requested}));

 // Calls per connection in the current minute; reads behind a tool keep their own per-account limits.
 const calls=new Map();
 function admit(grantId){
  const time=now();
  for(const [key,entry] of calls)if(time-entry.start>=60000)calls.delete(key);
  const entry=calls.get(grantId)??{start:time,count:0};calls.set(grantId,entry);
  return ++entry.count<=CALLS_PER_MINUTE;
 }

 /** Run one tool. @returns {Promise<object>} A `tools/call` result without `resultType`. @throws {Error} `unknownTool` for a name not in the table. */
 async function call(name,args,context){
  const tool=catalogOf.byName.get(name);
  if(!tool)throw Object.assign(Error('Unknown tool'),{unknownTool:true});
  const failed=(code,reason,details)=>{
   const value={...plain(details)?details:{},code,reason};delete value.ok;
   return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value,isError:true};
  };
  const {scope}=tool;
  if(!context.scopes.has(scope))throw Object.assign(Error('Insufficient scope'),{insufficientScope:scope});
  if(catalogOf.bound.has(scope)&&!context.stationIdentity)return failed('identity_unavailable','无法核实当前连接对应的数据站账号，请重新登录或联系管理员。');
  if(!admit(context.grantId))return failed('rate_limited','查得太快了，请过一分钟再试');
  try{
   const value=await tool.run(checked(args??{},tool.inputSchema),context);
   return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value};
  }catch(error){
   if(error instanceof ConnectionEnded)throw error;
   if(error instanceof ToolRefusal)return failed(error.code,error.reason,error.details);
   onWarn(`tool ${name} failed: ${String(error?.code??error?.name??'error').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,40)}`);
   return failed('failed','这次没查到，请稍后再试');
  }
 }

 // Revision 2026-07-28: every request names its version and method in headers that must match the body.
 async function modern(message,headers,context){
  const id=message.id,params=message.params,meta=plain(params)&&plain(params._meta)?params._meta:{};
  const headerVersion=headers['mcp-protocol-version'],headerMethod=headers['mcp-method'];
  if(headerVersion===undefined||headerMethod===undefined)return out(400,fault(id,HEADER_MISMATCH,`Header mismatch: the ${headerVersion===undefined?'MCP-Protocol-Version':'Mcp-Method'} header is missing`));
  if(typeof meta[META_VERSION]!=='string'||!plain(meta[META_CAPABILITIES]))return out(400,fault(id,INVALID_PARAMS,`Invalid params: params._meta needs ${META_VERSION} and ${META_CAPABILITIES}`));
  if(headerVersion!==meta[META_VERSION])return out(400,fault(id,HEADER_MISMATCH,'Header mismatch: the MCP-Protocol-Version header does not match the version in params._meta'));
  if(headerVersion!==MODERN)return unsupported(id,String(headerVersion).slice(0,40));
  if(headerMethod!==message.method)return out(400,fault(id,HEADER_MISMATCH,'Header mismatch: the Mcp-Method header does not match the method in the body'));
  const done=value=>out(200,result(id,{resultType:'complete',...value}));
  if(message.method==='server/discover')return done({supportedVersions:SUPPORTED,capabilities:{tools:{}},_meta:{[META_SERVER]:context.discovery.info},instructions:context.discovery.instructions,...catalogOf.cache});
  if(message.method==='tools/list'){
   if(params.cursor!==undefined)return out(200,fault(id,INVALID_PARAMS,'Invalid params: this list has one page and issues no cursor'));
   return done({tools:context.discovery.tools,...catalogOf.cache});
  }
  if(message.method==='tools/call'){
   const name=params.name;
   if(typeof name!=='string')return out(200,fault(id,INVALID_PARAMS,'Invalid params: params.name is required'));
   if(headers['mcp-name']===undefined)return out(400,fault(id,HEADER_MISMATCH,'Header mismatch: the Mcp-Name header is missing'));
   if(headerName(String(headers['mcp-name']))!==name)return out(400,fault(id,HEADER_MISMATCH,'Header mismatch: the Mcp-Name header does not match params.name'));
   try{return done(await call(name,params.arguments,context));}
   catch(error){if(error.unknownTool)return out(200,fault(id,INVALID_PARAMS,`Unknown tool: ${name.slice(0,80)}`));throw error;}
  }
  return out(404,fault(id,METHOD_NOT_FOUND,`Method not found: ${message.method.slice(0,80)}`));
 }

 // The handshake revisions: `initialize` settles the version; later requests are served the same with or without it.
 async function handshake(message,context){
  const id=message.id,params=plain(message.params)?message.params:{};
  if(message.method==='initialize'){
   const requested=params.protocolVersion;
   return out(200,result(id,{protocolVersion:HANDSHAKE.includes(requested)?requested:HANDSHAKE[0],capabilities:{tools:{}},serverInfo:context.discovery.info,instructions:context.discovery.instructions}));
  }
  if(message.method==='ping')return out(200,result(id,{}));
  if(message.method==='tools/list'){
   if(params.cursor!==undefined)return out(200,fault(id,INVALID_PARAMS,'Invalid params: this list has one page and issues no cursor'));
   return out(200,result(id,{tools:context.discovery.tools}));
  }
  if(message.method==='tools/call'){
   if(typeof params.name!=='string')return out(200,fault(id,INVALID_PARAMS,'Invalid params: params.name is required'));
   try{return out(200,result(id,await call(params.name,params.arguments,context)));}
   catch(error){if(error.unknownTool)return out(200,fault(id,INVALID_PARAMS,`Unknown tool: ${params.name.slice(0,80)}`));throw error;}
  }
  return out(200,fault(id,METHOD_NOT_FOUND,`Method not found: ${message.method.slice(0,80)}`));
 }

 return async function handle({method,headers={},body}={}){
  if(headers.origin!==undefined&&headers.origin!==publicOrigin)return out(403,fault(null,INVALID_REQUEST,'Origin not allowed'));
  // Only `Bearer` and one credential opens the door; any other shape of the header is no credential at all.
  const token=/^Bearer ([A-Za-z0-9_-]{1,200})$/.exec(String(headers.authorization??''))?.[1];
  const holder=token===undefined?null:access.verify(token,accounts);
  // The 401 tells an agent where to sign in (agent-oauth.mjs); it does not say why a credential was refused.
  const unauthorized=(outcomeUnknown=false)=>out(401,{code:'unauthorized',reason:outcomeUnknown
   ?'连接已失效，刚才操作的结果未确认。请重新连接后先查看自己的原任务，再决定下一步。'
   :'还没有登录，或者登录已经失效。请在智能体里重新连接 Muse，用飞书登录。'},
   {'www-authenticate':doorChallenge(publicOrigin,{scope:catalogOf.initialScope,error:token===undefined?undefined:'invalid_token'})
    +(outcomeUnknown?', error_description="operation_outcome_unknown: reconnect and check your own previous jobs"':'')});
  if(!holder)return unauthorized();
  if(method!=='POST')return {status:405,headers:{allow:'POST','cache-control':'no-store'},body:null};
  if(typeof body!=='string'||body.length>MCP_MAX_BODY)return out(413,fault(null,INVALID_REQUEST,'Request too large'));
  let message;
  try{message=JSON.parse(body);}catch{return out(400,fault(null,PARSE_ERROR,'Parse error'));}
  if(Array.isArray(message))return out(400,fault(null,INVALID_REQUEST,'Invalid request: send one message per POST; batches are not supported'));
  if(!plain(message)||message.jsonrpc!=='2.0'||typeof message.method!=='string')return out(400,fault(plain(message)&&['string','number'].includes(typeof message.id)?message.id:null,INVALID_REQUEST,'Invalid JSON-RPC request'));
  // A notification is accepted and needs no answer in either era.
  if(message.id===undefined||message.id===null)return {status:202,headers:{'cache-control':'no-store'},body:null};
  if(!['string','number'].includes(typeof message.id))return out(400,fault(null,INVALID_REQUEST,'Invalid JSON-RPC request'));
  if(message.params!==undefined&&!plain(message.params))return out(400,fault(message.id,INVALID_PARAMS,'Invalid params: params must be an object'));
  const {id:accountId,username,revision}=holder.account;
  const authorizedFor=scope=>{
   const active=access.verify(token,accounts);
   return !!active&&active.grantId===holder.grantId&&active.account.id===accountId&&active.scopes.has(scope)
    &&(!catalogOf.bound.has(scope)||active.account.username===username&&active.account.revision===revision&&active.clientId===holder.clientId);
  };
  const availableScopes=new Set(holder.scopes);
  if(!stationUsername(username))for(const scope of catalogOf.bound)availableScopes.delete(scope);
  const context={grantId:holder.grantId,scopes:holder.scopes,account:{id:holder.account.id},session:{id:holder.account.id},relay,credit,
   stationIdentity:stationUsername(username)?{username}:undefined,
   requireActiveScope(scope){if(!authorizedFor(scope))throw new ConnectionEnded();},
   requireGenerationAccess:()=>{if(!authorizedFor(DEFAULT_SCOPE))throw new ConnectionEnded();}};
  const version=headers['mcp-protocol-version'];
  const marked=headers['mcp-method']!==undefined||message.params?._meta?.[META_VERSION]!==undefined;
  try{
   if(['initialize','tools/list','server/discover'].includes(message.method))context.discovery=await catalogOf.forCaller(availableScopes,context);
   const current=message.method!=='initialize'&&(marked||version===MODERN);
   if(!current&&message.method!=='initialize'&&version!==undefined&&!HANDSHAKE.includes(version))return unsupported(message.id,String(version).slice(0,40));
   const answer=current?await modern({...message,params:message.params??{}},headers,context):await handshake(message,context);
   // A private read can outlive the permission that started it. Recheck before releasing its contents.
   const dispatched=message.method==='tools/call'&&catalogOf.byName.get(message.params?.name);
   const permission=dispatched?.scope;
   if(permission&&answer.status===200&&!authorizedFor(permission))return unauthorized(!dispatched.readOnly);
   // Check each visible private scope immediately before releasing the HTTP body.
   const checks=new Set(context.discovery?.tools.map(tool=>catalogOf.byName.get(tool.name)?.scope)
    .filter(scope=>scope===KNOWLEDGE_SCOPE||catalogOf.bound.has(scope)));
   if(permission==='dl.use'||permission===DEFAULT_SCOPE||permission===KNOWLEDGE_SCOPE||catalogOf.bound.has(permission))checks.add(permission);
   if(checks.size&&answer.status===200){
    const beforeReply=()=>[...checks].every(authorizedFor)?answer:unauthorized(!!dispatched&&!dispatched.readOnly);
    const ready=beforeReply();
    return ready===answer?{...answer,beforeReply}:ready;
   }
   return answer;
  }catch(error){
   if(error instanceof ConnectionEnded)return unauthorized();
   // The connection was not allowed what this tool needs: the agent asks the person again, for that scope.
   if(error.insufficientScope)return out(403,{code:'insufficient_scope',reason:'这个连接没有被允许做这件事，请在智能体里重新连接 Muse'},{'www-authenticate':doorChallenge(publicOrigin,{error:'insufficient_scope',scope:error.insufficientScope})});
   throw error;
  }
 };
}
