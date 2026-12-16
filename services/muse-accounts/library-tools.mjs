/** Optional contributions for the existing OAuth and MCP registries. No listener, client-selected identity or default grant. */
import {refuse} from './gen-mcp.mjs';
import {openNovelDownloadTools} from './novel-download-tools.mjs';

const scope='data.read';
const platforms=['hongguo','lvpaopao','douyin','fanqie','qimao'];
const note='数据站只查已收录的作品。结果不代表可下载，也不能作为下载授权。';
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
 return {scope,note,tools:[tool],...typeof search.available==='function'?{available:({account,grantId,stationIdentity})=>
  search.available(account.id,{username:stationIdentity?.username,connection:grantId})}:{}};
}

/** Pass only a trusted station reader. A null novel configuration disables novels without disabling the download service. */
export async function openLibraryTools({download,novelDownload=download,stationSearch}={}){
 const novel=await openNovelDownloadTools({...novelDownload,stationSearch});
 const contributions=[];
 if(novel.status==='enabled')contributions.push(novel);
 if(typeof stationSearch==='function')contributions.push(stationTools(stationSearch));
 return {contributions,scopes:contributions.map(group=>group.scope),novelStatus:novel.status,...novel.controls?{novelControls:novel.controls}:{}};
}
