/**
 * Measured results per generation model (出片结果数据, owner 12-07: an agent that errs lacks knowledge and data, not wit).
 *
 * The model table's `quality` sentence is the owner's judgement; `stats` is what the gateway has measured, listed beside it by
 * `/api/muse/gen/models` and carried with a failed video's alternatives. The two never replace each other.
 *
 * Only finished jobs with a known outcome count: `done` and `failed`. A job the gateway itself interrupted (a restart), a
 * refused admission, a canceled job and a job whose outcome is unknown (`uncertain`) say nothing about the model and are left
 * out. Rates are shown only from {@link MIN_SAMPLE} finished jobs on, so a handful of test runs never reads as a trend.
 */

/** Window the gateway looks back over, in days. */
export const STATS_DAYS=30;
/** Fewest finished jobs (done + failed) a model needs before its rates and average cost are shown. */
export const MIN_SAMPLE=10;
/** The failure kind of a supplier that refused the content; counted on its own because it says how strict the model's review is. */
const REJECTED='content_rejected';

/**
 * Turn grouped job counts into one measured summary per model.
 * @param {{kind:string,model:string,status:string,error_kind?:string|null,n:number,priced?:number,fen?:number}[]} rows Jobs grouped by kind, model, status and failure kind; `priced` of the `n` carry a cost and `fen` is their total in fen.
 * @param {{days?:number,minSample?:number}} [options] Window in days and the smallest sample that shows rates.
 * @returns {Map<string,{window_days:number,jobs:number,done:number,failed:number,enough:boolean,fail_rate?:number,content_rejected?:number,avg_cost_yuan?:number|null}>} Summary by `<kind>:<model id>`.
 */
export function modelStats(rows,{days=STATS_DAYS,minSample=MIN_SAMPLE}={}){
 const sums=new Map();
 for(const row of rows){
  if(row.status!=='done'&&row.status!=='failed')continue;
  const key=row.kind+':'+row.model,sum=sums.get(key)??{done:0,failed:0,rejected:0,priced:0,fen:0};
  if(row.status==='done'){sum.done+=row.n;sum.priced+=row.priced??0;sum.fen+=row.fen??0;}
  else{sum.failed+=row.n;if(row.error_kind===REJECTED)sum.rejected+=row.n;}
  sums.set(key,sum);
 }
 const out=new Map();
 for(const [key,sum] of sums)out.set(key,summary(sum,days,minSample));
 return out;
}

/**
 * The summary of a model nothing was measured for: the window and no jobs, so "no data yet" is stated and never guessed.
 * @param {number} [days] Window in days.
 * @returns {{window_days:number,jobs:number,done:number,failed:number,enough:boolean}} Empty summary.
 */
export function noStats(days=STATS_DAYS){return {window_days:days,jobs:0,done:0,failed:0,enough:false};}

function summary({done,failed,rejected,priced,fen},days,minSample){
 const jobs=done+failed,out={window_days:days,jobs,done,failed,enough:jobs>=minSample};
 if(!out.enough)return out;
 out.fail_rate=Math.round(1000*failed/jobs)/1000;
 out.content_rejected=rejected;
 out.avg_cost_yuan=priced>0?Math.round(fen/priced)/100:null;
 return out;
}
