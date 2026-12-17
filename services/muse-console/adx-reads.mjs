/** ADX read arguments and the fields that Muse and an external data reader may receive. */
const windowKeys=['windowDays','endDate','page','limit'];

/**
 * @param {unknown} value Requested Beijing calendar date.
 * @returns {boolean} Whether the date exists and is in the station's supported range.
 */
export const adxDay=value=>typeof value==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))
 &&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;

/**
 * @param {unknown} value Topic identifier from the station.
 * @returns {boolean} Whether it can be used as one topic path segment.
 */
export const adxId=value=>typeof value==='string'&&/^[a-z0-9-]{1,120}$/.test(value);

/**
 * @param {object} args Untrusted read arguments.
 * @param {boolean} works Whether the request selects the works of one topic.
 * @returns {boolean} Whether every field belongs to this read and meets its limits.
 */
export function adxTopicArgs(args,works){
 if(!args||typeof args!=='object'||Array.isArray(args))return false;
 const {page=1,limit=5,windowDays=7,endDate}=args;
 return Object.keys(args).every(key=>windowKeys.includes(key)||key===(works?'topicId':'direction'))
  &&[7,30].includes(windowDays)&&(endDate===undefined||adxDay(endDate))
  &&Number.isInteger(page)&&page>=1&&page<=100000&&Number.isInteger(limit)&&limit>=1&&limit<=10
  &&(works?adxId(args.topicId):args.direction===undefined||args.direction==='hit');
}

const topic=({id,label,group,kind})=>({id,label,group,kind});
const hits=items=>items?.map(({direction,evidenceTag,distinctWorks})=>
 ({direction,evidenceTag,...Number.isSafeInteger(distinctWorks)?{distinctWorks}:{}}))??null;
function daily({date,matchedWorks,heat,leader},held){
 return {date,matchedWorks,heat:{metric:'consumeNum',validSamples:heat.validSamples,
  unitTotals:heat.unitTotals?.map(({unit,value,validSamples})=>({unit,value,validSamples}))??null,
  missingSamples:heat.missingSamples??null,unsupportedSamples:heat.unsupportedSamples??null},
  leader:leader?.title&&!held({title:leader.title})?{sourceId:leader.sourceId,title:leader.title,rank:leader.rank}:null};
}

/**
 * @param {object} answer Validated station response for a single ADX window.
 * @param {(work:object)=>boolean} held Exam titles hidden from this viewer.
 * @param {boolean} works Whether the source validated a page of works.
 * @returns {object} Source-specific counts and evidence, with no private station fields.
 */
export function adxTopicPage(answer,held,works){
 const {configured,source,board,windowDays,startDate,endDate,latestBoardDate,latestObservedAt,generatedAt,directionsAvailable,page,limit,total}=answer;
 const scope={configured,source,board,windowDays,startDate,endDate,latestBoardDate,latestObservedAt,generatedAt,directionsAvailable,
  page,limit,total,next:page*limit<total?page+1:null};
 if(works){
  return {...scope,topic:topic(answer.topic),items:answer.items.filter(item=>item.title&&!held({title:item.title})).map(item=>{
   const {sourceId,title,rank,lastBoardDate,observedAt,tags,materialCount,evidence,sourceMetrics:{consumeNum,totalConsumeNum}}=item;
   return {sourceId,title,rank,lastBoardDate,observedAt,tags,materialCount,evidence,sourceMetrics:{consumeNum,totalConsumeNum},
    directionHits:hits(item.directionHits),appearances:item.appearances.map(({date,rank,observedAt,evidence})=>({date,rank,observedAt,evidence}))};
  })};
 }
 const {expectedDays,completeDays,suspectDays,missingDays,days}=answer.coverage;
 return {...scope,coverage:{expectedDays,completeDays,suspectDays,missingDays,
  days:days.map(({date,status,hasSuspect,observedAt,total,uniqueWorks,taggedWorks,untaggedWorks,unclassifiedTaggedWorks})=>
   ({date,status,hasSuspect,observedAt,total,uniqueWorks,taggedWorks,untaggedWorks,unclassifiedTaggedWorks}))},
  themes:answer.themes.map(row=>({...topic(row),distinctWorks:row.distinctWorks,consecutiveWorks:row.consecutiveWorks,
   directionHits:hits(row.directionHits),series:row.series.map(point=>daily(point,held))}))};
}
