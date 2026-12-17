/** Optional contributions for the existing OAuth and MCP registries. No listener, client-selected identity or default grant. */
import {refuse} from './gen-mcp.mjs';
import {openNovelDownloadTools} from './novel-download-tools.mjs';
import {openDownloadTools} from './download-tools.mjs';

const scope='data.read';
const platforms=['hongguo','lvpaopao','douyin','fanqie','qimao'];
const note='数据站只查已收录的作品。结果不代表可下载，也不能作为下载授权。';
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const boardNote='榜单工具读的是管理台和 Muse 看到的同一份数据，只读已采集的，不发起采集。';
const pageField={type:'integer',minimum:1,maximum:100000,description:'从 1 起的页码，默认 1'};
/** Board reads: each is the console's Muse read ability of the same data, so Muse, the console page and an agent see the same rows. */
const BOARDS=[
 {name:'data_station_board',tool:'board',title:'读数据站平台榜单',
  description:'读数据站已采集的某个平台榜单（红果、番茄等），不发起采集：有哪些榜、选的是哪一天或哪一段、前 100 名的名次、作品编号、题材标签、指标和名次变化。'
   +'作品编号形如 hongguo:<剧号>、fanqie:<书号>，一律是字符串。指标是该平台页面上的原值，不同平台之间不能相加或换算。ADX 和短剧创作者中心不在这里，用另外两个工具。',
  properties:{
   platform:{type:'string',enum:platforms,description:'平台，默认 hongguo'},
   period:{type:'string',enum:['day','week','month'],description:'看一天、一周还是一个月，默认 day'},
   date:{type:'string',pattern:'^20\\d{2}-\\d{2}-\\d{2}$',description:'北京日期 20xx-xx-xx；不填是最新'},
   board:{type:'string',minLength:1,maxLength:200,description:'榜名；不填是该平台的默认榜'},
  }},
 {name:'data_station_adx_board',tool:'adx',title:'读 ADX 短剧热力榜',
  description:'读数据站最后一版完整的 ADX 短剧热力日榜（市场数据，不含自营消耗），不发起采集。热力值是 ADX 给的原文（如 2w），不是播放量也不是金额，只在这张榜里比高低。'
   +'带榜单日期 date、采集时间 collectedAt、距今天数 daysOld；lastCollection 是最近一次采集的结果，失败时仍给最后一版完整的榜。',
  properties:{
   q:{type:'string',maxLength:100,description:'在剧名和标签里找；不填从第 1 名往下'},
   page:pageField,limit:{type:'integer',minimum:1,maximum:50,description:'每页几部，默认 20'},
  }},
 {name:'data_station_shortdramas',tool:'shortdramas',title:'读短剧创作者中心作品榜',
  description:'读数据站已保存的短剧创作者中心平台榜快照，不发起同步。observedAt 是同步的时刻；not-synced 表示这张榜还没有快照（或那一天没有采集），stale 表示快照已过期。和红果网页榜、ADX 分开。'
   +'每天留当天最后一次读数：period 是这份榜的北京日期，previousPeriod 是更早一天有读数的日期，previousRank 是那天的名次（null 表示那天不在榜上）。',
  properties:{
   board:{type:'string',enum:['hongguo_hot','hongguo_rating','hongguo_upcoming','douyin_hot'],description:'哪张榜，默认 hongguo_hot'},
   offset:{type:'integer',minimum:0,maximum:99,description:'从第几条开始，默认 0'},
   limit:{type:'integer',minimum:1,maximum:25,description:'每页几条，默认 10'},
   date:{type:'string',pattern:'^20\\d{2}-\\d{2}-\\d{2}$',description:'哪一天的榜，北京日期 YYYY-MM-DD；不填是最新一次。往前翻用 previousPeriod'},
  }},
];
function boardTools(search){
 return BOARDS.map(({name,tool,title,description,properties})=>({name,title,scope,description,
  annotations:{readOnlyHint:true,openWorldHint:false},
  inputSchema:{type:'object',additionalProperties:false,properties},
  async run(args,{account,grantId,stationIdentity}){
   try{
    const result=await search.board(account.id,{tool,args},{username:stationIdentity?.username,connection:grantId});
    if(!plain(result))throw Error();
    return result;
   }catch{throw refuse('data_unavailable','当前不可查询，请核对数据站权限与服务状态。');}
  },
 }));
}
function stationTools(search){
 const tool={
  name:'data_station_search',title:'查数据站收录作品',scope,description:note,
  annotations:{readOnlyHint:true,openWorldHint:false},
  inputSchema:{type:'object',additionalProperties:false,required:['platform','q'],properties:{
   platform:{type:'string',enum:platforms,description:'指定数据站平台'},
   q:{type:'string',minLength:1,maxLength:200,description:'作品检索词'},
   page:{type:'integer',minimum:1,maximum:100000,description:'从 1 起的页码'},
   limit:{type:'integer',minimum:1,maximum:100,description:'每页条数，默认 20'},
  }},
  async run({platform,q,page=1,limit=20},{account,grantId,stationIdentity}){
   if(!q.trim())throw refuse('invalid_request','请提供检索词。');
   try{
    const {items,total}=await search(account.id,{platform,q:q.trim(),page,limit,sort:'recent'},
     {username:stationIdentity?.username,connection:grantId});
    if(!Array.isArray(items)||items.length>limit||!Number.isSafeInteger(total)||total<items.length)throw Error();
    return {platform,page,limit,total,items:items.map(row=>{
     const {id,sourceId,title,author,observedAt}=row;
     if(row.platform!==platform||row.origin!=='live'||![id,sourceId,observedAt].every(v=>typeof v==='string'&&v.length>0)
       ||![title,author].every(v=>v===null||typeof v==='string'))throw Error();
     return {id,sourceId,title,author,observedAt};
    })};
   }catch{throw refuse('data_unavailable','当前不可查询，请核对数据站权限与服务状态。');}
  },
 };
 const available=typeof search.available==='function'?({account,grantId,stationIdentity})=>
  search.available(account.id,{username:stationIdentity?.username,connection:grantId}):undefined;
 const offered=typeof search.offered==='function'?{offered:search.offered}:{};
 const groups=[{scope,note,tools:[tool],...available?{available}:{},...offered}];
 // The board tools are listed only while the console offers them; it is asked again after a while, so a console that is
 // replaced after the gateway started (a deploy restarting the gateway first) adds them without restarting the gateway.
 if(typeof search.board==='function')groups.push({scope,note:boardNote,tools:boardTools(search),
  available:async context=>(typeof search.boards!=='function'||await search.boards())&&(!available||await available(context)),...offered});
 return groups;
}

/**
 * Pass only a trusted station reader. A null novel configuration disables novels without disabling the download service.
 * Hongguo dramas and novels are discovered separately, so one being absent or misconfigured leaves the other's tools.
 * `dramaDownload` names the service that carries dramas when it is not the shared `download` one.
 */
export async function openLibraryTools({download,dramaDownload=download,novelDownload=download,stationSearch}={}){
 const [novel,drama]=await Promise.all([openNovelDownloadTools({...novelDownload,stationSearch}),openDownloadTools(dramaDownload??{})]);
 const contributions=[];
 if(drama.status==='enabled')contributions.push(drama);
 if(novel.status==='enabled')contributions.push(novel);
 if(typeof stationSearch==='function')contributions.push(...stationTools(stationSearch));
 return {contributions,scopes:[...new Set(contributions.map(group=>group.scope))],novelStatus:novel.status,dramaStatus:drama.status,...novel.controls?{novelControls:novel.controls}:{}};
}
