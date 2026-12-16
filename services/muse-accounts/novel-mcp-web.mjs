/** Helpers for the optional web reader. Only the authenticated gateway can use the private access endpoint. */
import {refuse} from './gen-mcp.mjs';

/** Additional guidance published only when the service supports chapter ranges. */
export const WEB_NOTE='小说取件按来源和目录序号核对。source 默认 fanqie，七猫选 qimao。书名默认查授权书目，有数据站权限时也可查收录作品。查平台公开书名可指定 search_in: platform，只发送书名关键词，不发送内部选题、剧本或身份。结果只代表候选，和目录核对作者、书号后再取件。红果剧号只查授权的对应表。seriesTitle 为剧名，title 为关联书名。只用 verified 的书号，pending、conflict、not_found 均不认定原著，不按同名推断。书目命中不代表获准使用正文。edition 为 approved 时只读公司已授权的版本，不能当作官网最新内容。请用户选准版本，再按书号读目录并指定所需章节，不自动选择第一本。目录变更从头核对。只交付 done、complete 和 downloadVerified 均确认的本次 range，bookFinished:null 不代表全书完结。断线后保留同一 request_id 与参数查询，不自动换键、续取、换来源或重试拒绝。取件链接只给本人，勿记入日志或缓存。';
const privateFailure=()=>refuse('novel_unavailable','无法核对小说服务权限，请稍后查询。');
const safeInt=value=>Number.isSafeInteger(value)&&value>=0;

/** Limit refusal metadata to safe categories and counts. No untrusted source text or addresses.
 * @param {object} value Private error payload.
 * @returns {object} Error details for the calling Agent.
 */
export function novelDetails(value){
 const selected={},d=value?.details;
 if(['catalog','directory','search','chapter-download','catalog-recheck'].includes(d?.stage))selected.stage=d.stage;
 if(['platform_rejected','source_limited','authorization_required','source_missing','incomplete_chapter','invalid_catalog',
  'network_error','timeout','invalid_response','search_unavailable','body_unreadable','network_disabled'].includes(d?.source_code))selected.source_code=d.source_code;
 if(Number.isSafeInteger(d?.platform_code)&&Math.abs(d.platform_code)<1e10)selected.platform_code=d.platform_code;
 for(const key of ['chapter','retry_after_ms','http_status'])if(safeInt(d?.[key]))selected[key]=d[key];
 return Object.keys(selected).length?{details:selected}:{};
}

/** Separate the admin surface from tools and avoid advertising the group to a revoked member.
 * @param {Function} call Private socket transport.
 * @returns {object} Account checks and administrator operations.
 */
export function novelControls(call){
 async function access(action,id){
  const {status,value}=await call('/v1/novels/access',{action,...id?{account:{id}}:{}});
  if(status!==200||value?.ok!==true)throw privateFailure();
  return value;
 }
 return {
  async available({account}){
   try{return (await access('check',account.id)).allowed===true;}
   catch(error){void error;return false;}
  },
  async set(id,allow){
   if((await access(allow?'grant':'deny',id)).allowed!==allow)throw privateFailure();
  },
  async summary(){
   const data=await access('summary');
   if(!Array.isArray(data.denied)||!data.denied.every(id=>typeof id==='string')||typeof data.network!=='boolean'||!Array.isArray(data.today))throw privateFailure();
   const today=data.today.map(({account,date,source,calls,requested,chapters,bytes,refusals})=>{
    if(typeof account!=='string'||!['fanqie','qimao','unknown','offline'].includes(source)||!/^\d{4}-\d{2}-\d{2}$/u.test(date)
      ||![calls,requested,chapters,bytes,refusals].every(safeInt))throw privateFailure();
    return {account,date,source,calls,requested,chapters,bytes,refusals};
   });
   return {denied:data.denied,today,network:data.network};
  },
 };
}

/** Look up catalog candidates only under the caller's separate station authorization.
 * @param {Function} search Existing data-station contribution with its identity checks.
 * @param {object} args Validated search fields.
 * @param {object} context Current MCP caller, never client-supplied identity.
 * @returns {Promise<object|null>} Station candidates, or null if this lookup is not available.
 */
export async function stationBooks(search,args,context){
 const {account,grantId,scopes,stationIdentity}=context;
 if(!search||!scopes?.has('data.read')||!stationIdentity?.username||!args.query||args.query.length>200||/^\d+(?:_0)?$/u.test(args.query))return null;
 const page=args.passback?Number(args.passback.slice(8)):1,limit=50;
 if(!Number.isSafeInteger(page)||page<1||page>100000)return null;
 const identity={username:stationIdentity.username,connection:grantId};
 try{
  if(search.available&&!await search.available(account.id,identity))return null;
  const {items,total}=await search(account.id,{platform:args.source,q:args.query.trim(),page,limit,sort:'recent'},identity);
  if(!Array.isArray(items)||items.length>limit||!safeInt(total)||total<items.length)throw privateFailure();
  const matches=new Map();
  for(const row of items){
   if(row?.platform!==args.source||row.origin!=='live'||typeof row.sourceId!=='string'||!row.sourceId||typeof row.title!=='string'||!row.title.trim())throw privateFailure();
   if(args.author&&row.author!==args.author.trim())continue;
   matches.set(row.sourceId,{source:args.source,bookId:row.sourceId,title:row.title,author:row.author??'',originalTitle:null,chapterCount:null});
  }
  const hasMore=page*limit<total;
  return {ok:true,source:args.source,match:'data_station',items:[...matches.values()],hasMore,nextPassback:hasMore?'station:'+(page+1):null};
 }catch(error){void error;throw refuse('data_unavailable','数据站书目查询未完成，可以改用已知书号查询目录。');}
}
