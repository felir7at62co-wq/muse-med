const bookId='991001', day='2026-12-24', at=day+'T09:00:00+08:00';
const cp={source:'copyright',bookId,coverage:'details',knownCount:1,offset:0,limit:50,hasMore:false,
 nextOffset:null,observedAt:101,observationMethod:null,total:null,complete:false,items:[
  {bookId,ipId:'881',title:'离线样本',observedAt:100,observationMethod:'ip_list',included:true,
   copyright:'番茄小说',tier:'精品',picked:0,adapting:null,listed:0,opaque:'skip-fixture'}]};
const heat={configured:true,lastAttempt:null,previousDate:'2026-12-22',requestedDate:day,
 latest:{schema:1,boardDate:day,observedAt:at,source:'ADX',board:'短剧热力榜',
  sourceUrl:'https://adxray-app.dataeye.com/rank/playlet-popularity',coverage:{total:1,pagesRead:1,partial:false},
  entries:[{rank:1,title:'离线热榜',sourceId:'000000000000001',tags:['样本'],materialCount:0,
    sourceMetrics:{consumeNum:'0',totalConsumeNum:null,other:'skip-fixture'}}]}};
const work=id=>({observations:[],selection:'skip-fixture',work:{
 id:'fanqie:'+id,sourceId:id,platform:'fanqie',kind:'novel',origin:'live',sourceUrl:'https://fanqienovel.com/page/'+id,
 title:'样本'+id,observedAt:at,author:'离线作者',metricsObservedAt:at,metadataStatus:'verified',
 serialStatus:'连载中',wordCount:311101,metrics:[{key:'currentReaders',label:'在读',unit:'人',value:0}],script:'skip-fixture'}});
export {cp,work,heat,day,bookId};
