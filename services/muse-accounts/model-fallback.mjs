/** The owner's ordered model chain: a request whose model cannot answer moves down the chain, and retired models answer from it. */
import {PUBLIC_MODEL_ROUTE} from './public-model-catalog.mjs';

const MODEL_ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/,ROUTE_ID=/^[a-z][a-z0-9-]{0,63}$/;
// Refusals after which the next model in the chain may still answer the same request.
const MOVE_ON=new Set(['model_unavailable','insufficient_quota','authentication_error','rate_limit_exceeded','upstream_error','content_filter','context_length_exceeded']);

function entries(value,name,{min,max}){
 const ids=String(value).split(',').map(id=>id.trim());
 const parsed=ids.map(id=>{const at=id.indexOf('/'),route=at<0?PUBLIC_MODEL_ROUTE:id.slice(0,at),model=at<0?id:id.slice(at+1);
  return ROUTE_ID.test(route)&&MODEL_ID.test(model)?{route,id:model,key:route+'/'+model}:undefined;});
 if(ids.length<min||ids.length>max||parsed.some(entry=>!entry)||new Set(parsed.map(entry=>entry.key)).size!==parsed.length)
  throw Error(`${name} must list ${min} to ${max} distinct entries (<route>/<model id> or a bare id) separated by commas`);
 return parsed;
}

/** Whether a classified refusal lets the next model in the chain try the same request.
 * @param {object} failure Public failure from `modelFailure` (`{error:{code}}`).
 * @param {number} status Upstream HTTP status.
 * @returns {boolean} True for supplier, balance, channel, rate, content-check, context and server failures.
 */
export function movesOn(failure,status){return MOVE_ON.has(failure?.error?.code)||Number.isSafeInteger(status)&&status>=500;}

/** Read `MUSE_MODEL_FALLBACK_CHAIN` (the owner's model order) and `MUSE_RETIRED_MODEL_IDS` (models withdrawn from the list).
 * @param {object} env Deployment settings.
 * @returns {object|undefined} The chain operations, or undefined when no chain is set.
 * @throws {Error} A malformed list, retired models without a chain, or a model in both lists.
 */
export function resolveModelFallback(env={}){
 const chainValue=env.MUSE_MODEL_FALLBACK_CHAIN,retiredValue=env.MUSE_RETIRED_MODEL_IDS;
 if(chainValue===undefined||chainValue===''){
  if(retiredValue!==undefined&&retiredValue!=='')throw Error('MUSE_RETIRED_MODEL_IDS requires MUSE_MODEL_FALLBACK_CHAIN');
  return;
 }
 const chain=entries(chainValue,'MUSE_MODEL_FALLBACK_CHAIN',{min:2,max:16});
 const retired=retiredValue===undefined||retiredValue===''?[]:entries(retiredValue,'MUSE_RETIRED_MODEL_IDS',{min:1,max:64});
 if(retired.some(entry=>chain.some(link=>link.key===entry.key)))throw Error('A model cannot be both in MUSE_MODEL_FALLBACK_CHAIN and in MUSE_RETIRED_MODEL_IDS');
 return createModelFallback(chain,retired);
}

/** Chain operations over parsed entries.
 * @param {{route:string,id:string,key:string}[]} chain Models in the owner's order.
 * @param {{route:string,id:string,key:string}[]} retired Models withdrawn from the list.
 * @returns {object} `chain`, `retired`, `catalogIds`, `annotate`, `plan`.
 */
export function createModelFallback(chain,retired=[]){
 const retiredKeys=new Set(retired.map(entry=>entry.key));
 const head=chain[0];
 const modelOf=(meta,route,id)=>meta?.providers?.[route]?.models?.find(model=>model.id===id);
 return {
  chain:chain.map(({route,id})=>({route,id})),retired:retired.map(({route,id})=>({route,id})),
  /** Published entries plus the retired models, which stay listed so saved Sessions keep a callable model.
   * @param {readonly string[]} publicIds Entries the catalog publishes.
   * @returns {string[]} The published entries followed by retired entries not already among them.
   */
  catalogIds(publicIds){
   const keys=new Set(publicIds.map(id=>id.includes('/')?id:PUBLIC_MODEL_ROUTE+'/'+id));
   return [...publicIds,...retired.filter(entry=>!keys.has(entry.key)).map(entry=>entry.route===PUBLIC_MODEL_ROUTE?entry.id:entry.key)];
  },
  /** Mark retired models unavailable (callable for saved Sessions, never offered anew) and say which model answers instead.
   * @param {object|undefined} meta Public metadata whose `providers` are keyed by route.
   * @returns {object|undefined} A copy with each retired model's `unavailable` and `description` set.
   */
  annotate(meta){
   if(!meta?.providers||!retired.length)return meta;
   return {...meta,providers:Object.fromEntries(Object.entries(meta.providers).map(([route,provider])=>[route,{...provider,models:(provider.models??[]).map(model=>
    retiredKeys.has(route+'/'+model.id)?{...model,unavailable:{reason:'retired'},description:`已下架，由 ${head.id} 起依次代答`}:model)}]))};
  },
  /** The models that try one request, in order.
   * @param {string} route Requested route.
   * @param {string} id Requested model.
   * @param {object} body Request body (`messages`).
   * @param {object} [options] Directory metadata and the availability marks.
   * @param {object} [options.metadata] Directory metadata whose models carry `input`.
   * @param {object} [options.availability] `status(route,id)` of models currently refused for their whole route.
   * @returns {{candidates:{route:string,id:string}[],retired:boolean}|undefined} Undefined for a model outside the chain and not retired.
   */
  plan(route,id,body,{metadata,availability}={}){
   const key=route+'/'+id,at=chain.findIndex(entry=>entry.key===key),isRetired=retiredKeys.has(key);
   if(at<0&&!isRetired)return;
   const needsImage=Array.isArray(body?.messages)&&body.messages.some(message=>Array.isArray(message?.content)
    &&message.content.some(part=>part?.type==='image_url'||part?.type==='image'));
   const later=chain.slice(isRetired?0:at+1).filter(entry=>!needsImage||(modelOf(metadata,entry.route,entry.id)?.input??['text']).includes('image'));
   const ready=later.filter(entry=>!availability?.status?.(entry.route,entry.id)),marked=later.filter(entry=>availability?.status?.(entry.route,entry.id));
   const candidates=[...isRetired?[]:[{route,id}],...[...ready,...marked].map(({route,id})=>({route,id}))];
   return candidates.length?{candidates,retired:isRetired}:undefined;
  },
 };
}

// The request fields a model attempt rewrites (model, output limit, reasoning); everything else, messages included, is shared.
const SHAPED=['model','max_tokens','max_completion_tokens','reasoning_effort','thinking'];

/** Remember what a model attempt will rewrite, so a later model starts from the request as the client sent it without
 * copying its messages (a chat body is often megabytes).
 * @param {object} body The parsed request body, before any attempt shapes it.
 * @returns {() => object} A fresh body for the next model: the shared fields plus the remembered ones.
 */
export function requestSnapshot(body){
 const saved=Object.fromEntries(SHAPED.filter(key=>Object.hasOwn(body,key)).map(key=>[key,structuredClone(body[key])]));
 return ()=>{const copy={...body};for(const key of SHAPED)delete copy[key];return Object.assign(copy,structuredClone(saved));};
}

/** Try candidates in order until one answers; a refusal `movesOn` accepts, or a connection failure, moves to the next one
 * while no response byte has been written. The last candidate always writes its own answer.
 * @param {object} options Candidates and the per-candidate attempt.
 * @param {{route:string,id:string}[]} options.candidates Models in order.
 * @param {(candidate:object,context:{index:number,last:boolean})=>Promise<object|undefined>} options.attempt Returns `{movedOn:true,code,status,detail}` when it left the response unwritten.
 * @param {import('node:http').ServerResponse} options.res Client response.
 * @param {AbortSignal} [options.signal] Request cancellation.
 * @param {(candidate:object,outcome:object)=>void} [options.onMove] Called for each candidate passed over.
 * @param {(line:string)=>void} [options.log] Receives one `[muse-model-chain]` line per candidate passed over, naming it, the
 *   status and the gateway's code for why, and the candidate tried next.
 * @returns {Promise<object|undefined>} The answering attempt's result.
 */
export async function forwardAlongChain({candidates,attempt,res,signal,onMove,log=line=>console.error(line)}){
 const passed=(index,outcome)=>{
  onMove?.(candidates[index],outcome);
  const code=typeof outcome.code==='string'&&/^[a-z_]{1,40}$/.test(outcome.code)?outcome.code:'unknown';
  log(`[muse-model-chain] passed over ${candidates[index].id} (${outcome.status??'no status'}, ${code}); trying ${candidates[index+1].id}`);
 };
 for(let index=0;index<candidates.length;index++){
  const last=index===candidates.length-1;let result;
  try{result=await attempt(candidates[index],{index,last});}
  catch(error){if(last||res.headersSent||signal?.aborted)throw error;passed(index,{code:'transport',status:null});continue;}
  if(result?.movedOn&&!last&&!res.headersSent){passed(index,result);continue;}
  return result;
 }
}
