/** Read all bounded ADX topic-summary pages for one viewer; no work pages are read here. */
export async function readAdxTopics(source,viewer,{windowDays,endDate,direction,summaryPage=1}){
 if(typeof source?.adxThemes!=='function')return null;
 const query={windowDays,...endDate?{endDate}:{},...direction?{direction}:{},limit:50};
 const first=await source.adxThemes(viewer,{...query,page:1});
 if(!first)return null;
 const signature=value=>JSON.stringify([value.source,value.configured,value.directionsAvailable,value.windowDays,value.startDate,value.endDate,value.latestBoardDate,value.latestObservedAt,value.total,value.coverage]);
 const pages=Math.max(1,Math.ceil(first.total/50));
 if(first.total>100){
  if(summaryPage>pages)summaryPage=1;
  const selected=summaryPage===1?first:await source.adxThemes(viewer,{...query,page:summaryPage});
  if(!selected||signature(selected)!==signature(first))throw Object.assign(Error('adx_topics_changed'),{name:'SourceError',code:'unavailable'});
  if(selected.themes.length!==Math.min(50,first.total-(summaryPage-1)*50))throw Object.assign(Error('adx_topics_incomplete'),{name:'SourceError',code:'unavailable'});
  return {...selected,partial:true,summaryPage,totalPages:pages};
 }
 const items=[...first.themes];
 for(let page=2;page<=pages;page++){
  const next=await source.adxThemes(viewer,{...query,page});
  if(!next||signature(next)!==signature(first))throw Object.assign(Error('adx_topics_changed'),{name:'SourceError',code:'unavailable'});
  items.push(...next.themes);
 }
 if(items.length!==first.total||new Set(items.map(item=>item.id)).size!==items.length)throw Object.assign(Error('adx_topics_incomplete'),{name:'SourceError',code:'unavailable'});
 return {...first,themes:items,partial:false,summaryPage:1,totalPages:1};
}

/** Keep optional source failures and slow reads from blocking the Hongguo page. */
export async function optionalTopicRead(read,timeoutMs=1500){
 let timer;
 try{return await Promise.race([Promise.resolve().then(read).catch(error=>{if(error?.name==='SourceError')return null;throw error;}),
  new Promise(resolve=>{timer=setTimeout(()=>resolve(null),timeoutMs);})]);}
 finally{clearTimeout(timer);}
}
