/**
 * Chat prices learned from 剧变's own per-call charges, for the models that 剧变's price list prices only with a ratio.
 *
 * 剧变 lists such a model (the Gemini models on 12-08) at its default ratio 37.5, about 75 元 per million tokens with cached input
 * charged in full, and then settles each call at what its own upstream charged (`upstream_reconcile` in the call log), 50 to 700
 * times less. A chat charge that still waits for 剧变's amount is therefore estimated from the calls of the same model that 剧变's
 * amount already settled, not from the ratio.
 *
 * For each model the newest `maxSamples` settled calls no older than `maxAgeMs` give one price per million tokens for uncached
 * input, cached input and output: least squares on each call's price per token against the shares of its tokens in the three
 * classes, with no negative price (the best fit over the subsets of the three classes), then the tenth of the calls that fit worst
 * dropped and the rest fitted again, so that a call 剧变 logged before it reconciled the amount does not move the price. A model
 * with fewer than `minSamples` such calls has no learned price. A call settled at ¥0 teaches nothing: 剧变 logs a call it
 * reconciles at ¥0 first and fills in the amount later (12-08: ¥0 at 18:05, ¥0.79 after reconciling). A call settled again (剧变
 * corrected its amount) replaces its earlier sample.
 */

const CLASSES=3,TRIM_SHARE=0.1,REFIT_MS=60000;

/**
 * Least squares with non-negative coefficients over the subsets of the columns, for at most three columns.
 * @param {number[][]} rows Feature rows.
 * @param {number[]} target Values to fit.
 * @returns {number[]|null} Coefficients (0 for a column left out), or null when no subset gives a solvable, non-negative fit.
 */
export function nonNegativeFit(rows,target){
 let best=null,bestError=Infinity;
 for(let mask=1;mask<1<<CLASSES;mask++){
  const columns=[...Array(CLASSES).keys()].filter(index=>mask&1<<index);
  const size=columns.length,matrix=columns.map(()=>new Array(size+1).fill(0));
  rows.forEach((row,at)=>{columns.forEach((a,i)=>{columns.forEach((b,j)=>{matrix[i][j]+=row[a]*row[b];});matrix[i][size]+=row[a]*target[at];});});
  const solved=solve(matrix);
  if(!solved||solved.some(value=>value<0))continue;
  const coefficients=new Array(CLASSES).fill(0);columns.forEach((column,i)=>{coefficients[column]=solved[i];});
  const error=rows.reduce((sum,row,at)=>sum+(target[at]-row.reduce((total,value,k)=>total+value*coefficients[k],0))**2,0);
  if(error<bestError){best=coefficients;bestError=error;}
 }
 return best;
}

// Gaussian elimination with partial pivoting on an augmented matrix; null when it is singular.
function solve(matrix){
 const size=matrix.length;
 for(let column=0;column<size;column++){
  let pivot=column;for(let row=column+1;row<size;row++)if(Math.abs(matrix[row][column])>Math.abs(matrix[pivot][column]))pivot=row;
  if(Math.abs(matrix[pivot][column])<1e-12)return null;
  [matrix[column],matrix[pivot]]=[matrix[pivot],matrix[column]];
  for(let row=0;row<size;row++){
   if(row===column)continue;
   const factor=matrix[row][column]/matrix[column][column];
   for(let k=column;k<=size;k++)matrix[row][k]-=factor*matrix[column][k];
  }
 }
 return matrix.map((row,index)=>row[size]/row[index]);
}

/**
 * Fit one model's prices from its samples.
 * @param {{uncached:number,cached:number,output:number,micros:number}[]} samples Settled calls.
 * @returns {{input:number,cached:number,output:number}|null} 元 per million tokens, or null without a fit.
 */
export function fitRates(samples){
 const usable=samples.filter(item=>item.micros>0&&item.uncached+item.cached+item.output>0);
 const fit=list=>{
  const totals=list.map(item=>item.uncached+item.cached+item.output);
  const rows=list.map((item,index)=>[item.uncached/totals[index],item.cached/totals[index],item.output/totals[index]]);
  // micro-元 per token is 元 per million tokens.
  const target=list.map((item,index)=>item.micros/totals[index]);
  return {rows,target,coefficients:nonNegativeFit(rows,target)};
 };
 const first=fit(usable);if(!first.coefficients)return null;
 const residual=index=>Math.abs(first.target[index]-first.rows[index].reduce((sum,value,k)=>sum+value*first.coefficients[k],0));
 const kept=usable.map((item,index)=>({item,error:residual(index)})).sort((a,b)=>a.error-b.error).slice(0,usable.length-Math.floor(usable.length*TRIM_SHARE)).map(entry=>entry.item);
 const second=fit(kept).coefficients??first.coefficients;
 return {input:second[0],cached:second[1],output:second[2]};
}

/**
 * Learn chat prices per model from settled calls.
 * @param {{minSamples?:number,maxSamples?:number,maxAgeMs?:number,now?:()=>number}} [options] Fewest calls for a price (default 20), most calls
 *   kept per model (default 200), oldest call kept (default 7 days) and the clock.
 * @returns {{observe:(model:string,key:string,units:object,micros:number,at?:number)=>void,yuan:(model:string,usage:{input:number,cached?:number,output:number})=>({yuan:number,perMillion:{input:number,cached:number,output:number},samples:number}|null),status:()=>object}}
 *   `observe` records one settled call (`units` as the ledger keeps them: input with cached included, cached, output); `yuan` prices a
 *   call when the model has a learned price; `status` lists each model's sample count and price for the journal.
 */
export function createChatRates({minSamples=20,maxSamples=200,maxAgeMs=7*86400000,now=Date.now}={}){
 const models=new Map();
 const whole=value=>Number.isSafeInteger(value)&&value>=0?value:0;
 function observe(model,key,units,micros,at=now()){
  if(typeof model!=='string'||!model||typeof key!=='string'||!Number.isSafeInteger(micros)||micros<=0)return;
  const input=whole(units?.input),cached=Math.min(whole(units?.cached),input),output=whole(units?.output);
  if(input+output===0)return;
  let entry=models.get(model);if(!entry){entry={samples:new Map(),rates:null,fittedAt:-Infinity,dirty:true};models.set(model,entry);}
  entry.samples.delete(key);entry.samples.set(key,{uncached:input-cached,cached,output,micros,at});
  while(entry.samples.size>maxSamples)entry.samples.delete(entry.samples.keys().next().value);
  entry.dirty=true;
 }
 function current(model){
  const entry=models.get(model);if(!entry)return null;
  const cutoff=now()-maxAgeMs;
  for(const [key,item] of entry.samples){if(item.at>=cutoff)break;entry.samples.delete(key);entry.dirty=true;}
  if(entry.samples.size<minSamples){entry.rates=null;return null;}
  // A new sample refits at most once a minute; the first price after start (or after the samples fell below the minimum) fits at once.
  if(entry.dirty&&(now()-entry.fittedAt>=REFIT_MS||!entry.rates)){entry.rates=fitRates([...entry.samples.values()]);entry.fittedAt=now();entry.dirty=false;}
  return entry.rates;
 }
 return {
  observe,
  yuan(model,{input=0,cached=0,output=0}){
   const rates=current(model);if(!rates)return null;
   const hit=Math.min(Math.max(0,cached),Math.max(0,input));
   return {yuan:((Math.max(0,input)-hit)*rates.input+hit*rates.cached+Math.max(0,output)*rates.output)/1e6,perMillion:rates,samples:models.get(model).samples.size};
  },
  status(){return Object.fromEntries([...models.keys()].map(model=>{const rates=current(model);return [model,{samples:models.get(model).samples.size,...rates?{per_million:rates}:{}}];}));},
 };
}
