/** The creator centre's four work rankings, shared by the page and read adapter. */
export const SHORTDRAMAS_BOARDS=Object.freeze([
 {id:'hongguo_hot',label:'红果热榜',official:'红果热播榜',measure:'短剧热度'},
 {id:'hongguo_rating',label:'红果评分榜',official:'红果好评榜',measure:'短剧评分'},
 {id:'hongguo_upcoming',label:'红果待播榜',official:'红果预约榜',measure:'短剧期待值'},
 {id:'douyin_hot',label:'抖音热榜',official:'抖音热播榜',measure:'短剧热度'},
]);

/** Retain an explicit board even on the first visit, so a dropped view is recoverable. */
export const creatorEntry=base=>base+'/data?view=shortdramas&board=hongguo_hot';

/** Read identity for history-capable stations. The latest pointer can change between two GETs. */
export function creatorRevision(snapshot){
 if(snapshot.state!=='ok'||typeof snapshot.period!=='string')return {};
 const observed=Date.parse(snapshot.observedAt);
 return {date:snapshot.period,...Number.isFinite(observed)?{snapshotAt:String(observed)}:{}};
}

/** Recognize only the creator navigation grammar if an intermediary dropped view.
 * Explicit views and other data-page controls retain their existing routing. */
export function recoverCreatorView(params){
 if(params.has('view')||!isShortdramasBoard(params.get('board')))return false;
 const seen=new Set();
 for(const [key,value] of params){
  if(seen.has(key))return false;
  seen.add(key);
  switch(key){
   case 'board': break;
   case 'embed': if(value!=='card'&&value!=='off')return false;break;
   case 'page': if(!/^[1-9]\d{0,5}$/.test(value))return false;break;
   case 'date': {
    if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
    const time=Date.parse(value+'T00:00:00Z');
    if(!Number.isFinite(time)||new Date(time).toISOString().slice(0,10)!==value)return false;
    break;
   }
   case 'snapshotAt': if(!params.has('date')||!/^\d{1,16}$/.test(value)||!Number.isFinite(new Date(Number(value)).getTime()))return false;break;
   default:return false;
  }
 }
 return true;
}

/** Only these source failures may be presented to a person or a model. */
export const SHORTDRAMAS_FAILURES=Object.freeze(['login-expired','access-denied','risk-control','rate-limited','network','site-changed',
 'incomplete','paused','budget-exhausted','not-configured']);

/** Whether a requested board is one of the source's supported work rankings. */
export const isShortdramasBoard=value=>SHORTDRAMAS_BOARDS.some(item=>item.id===value);
