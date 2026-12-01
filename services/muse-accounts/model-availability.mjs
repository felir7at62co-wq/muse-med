/** Which published models are currently refused by their supplier for the whole route, learned only from finished relay requests. */
import {modelFailure} from './model-errors.mjs';

/** Public `reason` of an unavailable model: the company's supplier balance ran out, or the supplier has no channel for the model. */
export const UNAVAILABLE_REASONS=Object.freeze({quota:'剧变额度用完',no_channel:'剧变没有该模型通道'});

/** Classify one supplier refusal that makes a model unusable for every account.
 * @param {number|null} status Upstream HTTP status.
 * @param {object|null|undefined} detail The metadata row's `upstream_error` (`code`, `type`, `message`).
 * @returns {'quota'|'no_channel'|undefined} The route-wide reason, or undefined for a refusal of one request or one account.
 */
export function routeRefusal(status,detail){
 if(!Number.isSafeInteger(status)||status<400)return;
 const code=modelFailure(status,JSON.stringify({error:detail??{}})).error.code;
 return code==='insufficient_quota'?'quota':code==='model_unavailable'?'no_channel':undefined;
}

/** Track route-wide refusals per published model in memory; a gateway restart forgets every mark.
 * A model is marked after `threshold` refusals of one of the two kinds within `windowMs` with no success in between; the first
 * success on that model from any account clears it, and otherwise the mark lasts `holdMs` after the latest refusal.
 * @param {object} [options] Clock and bounds.
 * @param {() => number} [options.now] Milliseconds clock.
 * @param {number} [options.windowMs] Span in which refusals count together (5 minutes).
 * @param {number} [options.threshold] Refusals that mark the model (2).
 * @param {number} [options.holdMs] Life of a mark after its latest refusal (10 minutes).
 * @returns {object} `observe` for finished metadata rows, `status` for one model, `annotate` for public metadata.
 */
export function createModelAvailability({now=Date.now,windowMs=5*60_000,threshold=2,holdMs=10*60_000}={}){
 if(![windowMs,threshold,holdMs].every(value=>Number.isSafeInteger(value)&&value>0))throw Error('Invalid model availability bounds');
 const models=new Map(),key=(route,id)=>route+'/'+id;
 const status=(route,id)=>{
  const entry=models.get(key(route,id));if(!entry?.mark)return;
  if(entry.mark.until<=now()){models.delete(key(route,id));return;}
  return {reason:entry.mark.reason,since:new Date(entry.mark.since).toISOString(),until:new Date(entry.mark.until).toISOString()};
 };
 return {
  /** Record one finished request from its metadata row (`route`, `requested_model`, `client_status`, `done`, `upstream_status`, `upstream_error`). */
  observe(record){
   const route=record?.route,id=record?.answered_model??record?.requested_model;if(typeof route!=='string'||typeof id!=='string')return;
   if(record.client_status===200&&record.done===true){models.delete(key(route,id));return;}
   const reason=routeRefusal(record.upstream_status,record.upstream_error);if(!reason)return;
   const at=now(),entry=models.get(key(route,id))??{refusals:[]};
   entry.refusals=[...entry.refusals.filter(time=>at-time<windowMs),at].slice(-threshold);
   if(entry.refusals.length>=threshold)entry.mark={reason,since:entry.mark?.since??entry.refusals[0],until:at+holdMs};
   else if(entry.mark)entry.mark={...entry.mark,reason,until:at+holdMs};
   models.set(key(route,id),entry);
   if(models.size>1024)for(const name of models.keys()){if(models.size<=1024)break;models.delete(name);}
  },
  status,
  /** Mark the published models of public metadata that are currently unavailable.
   * @param {object|undefined} meta Public metadata whose `providers` are keyed by route.
   * @returns {object|undefined} A copy where each unavailable model has `unavailable: {reason, since, until}` and its
   * `description` begins with `暂不可用：<reason>`; other models are unchanged.
   */
  annotate(meta){
   if(!meta?.providers)return meta;
   return {...meta,providers:Object.fromEntries(Object.entries(meta.providers).map(([route,provider])=>[route,{...provider,models:(provider.models??[]).map(model=>{
    const current=status(route,model.id);if(!current)return model;
    const label='暂不可用：'+UNAVAILABLE_REASONS[current.reason];
    return {...model,unavailable:{...current,reason:current.reason},description:typeof model.description==='string'&&model.description?label+'。'+model.description:label};
   })}]))};
  },
 };
}
