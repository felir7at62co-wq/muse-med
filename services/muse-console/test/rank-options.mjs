/** Station `RankOptions` for console tests: 红果 and 抖音 with 大类, 七猫 without. */
export const RANK_OPTIONS={
 categories:[{id:'manju',label:'漫剧',hint:'3D 漫剧'},{id:'ai',label:'AI 剧',hint:'AI 真人短剧'},{id:'real',label:'真人剧',hint:null}],
 platforms:[
  {id:'hongguo',label:'红果',categories:true,defaultList:'all',lists:[
   {id:'all',label:'全部收录',kind:'collected',category:null},
   {id:'漫剧热播榜',label:'漫剧热播',kind:'board',category:'manju'},
   {id:'真人热播榜',label:'真人热播',kind:'board',category:'real'},
   {id:'热播榜',label:'综合新剧',kind:'board',category:null}]},
  {id:'douyin',label:'抖音',categories:true,defaultList:'all',lists:[
   {id:'all',label:'全部收录',kind:'douyin-collected',category:null},
   {id:'douyin-gain',label:'抖音日增榜',kind:'douyin-gain',category:null}]},
  {id:'qimao',label:'七猫',categories:false,defaultList:'all',lists:[
   {id:'all',label:'全部收录',kind:'collected',category:null},
   {id:'七猫 · 热读榜',label:'热读榜',kind:'board',category:null}]},
 ],
 defaults:{platform:'hongguo',list:'all'},
 maxRangeDays:92,
};
