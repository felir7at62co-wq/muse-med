/**
 * 「结果不明」冻住的额度 (owner 12-17, 第 210 条「照 a」): a generation whose outcome is unknown (`uncertain`) keeps its hold, because
 * nobody knows whether 剧变 charged for it. This checker asks 剧变 about each such 剧变 video now and then and settles the hold only on a
 * clear answer: a task that succeeded is charged as a finished video is (from 剧变's reported tokens, else at its quote), and a task that
 * failed without using tokens gives the hold back. Any other answer, no answer, or no task to ask about leaves the hold frozen.
 *
 * - Asking: the read-only task status read the polling uses (`jubian.videoStatus`), with the gateway's own 剧变 key. A job without a
 *   task id is asked about by the task id 剧变's call log recorded for its submit's request id (`taskOfRequest`, the log reader's memory;
 *   no extra log read); a job with neither is never asked about.
 * - Pace: one pass every `everyMs` (10 minutes) asks about at most `perPass` jobs (10), each at most once per `againMs` (an hour); a
 *   429 stops asking until its `Retry-After` has passed. A hold frozen `stopAfterMs` (7 days) is no longer asked about automatically.
 * - Evidence: every look and every manual settlement is a `hold_checks` row (what was asked, 剧变's answer as given, when, what was
 *   done, by whom); the ledger charge it settled names that row in its units (`hold_check`, `hold_check_by`), and the job's
 *   `cost_basis` gains one sentence saying what was found, with the video address 剧变 gave, if any.
 * - Manual settlement: an administrator may ask once more (at most once a minute per job; MediaKit and image jobs are never asked
 *   about) and may charge the quote or give the hold back, naming the evidence they were shown; newer evidence refuses the request.
 *
 * The job's own state stays `uncertain`: no output is fetched and no clip changes state; a clip's cost follows the settled charge.
 */

/** Pace and limits; tests and deployments may override any of them. */
export const HOLD_CHECK_LIMITS=Object.freeze({auto:true,everyMs:600_000,firstMs:60_000,perPass:10,againMs:3_600_000,stopAfterMs:7*86_400_000,
 manualAgainMs:60_000,quietMs:600_000,scan:5000,settledDays:30});
const LINK_NOTE='剧变的链接大约 24 小时内有效';
const REPLY_TEXT=4096;

/** A failure raised by a manual request; `status` is the HTTP status the route answers with. */
export class HoldCheckError extends Error{
 /** @param {string} code Machine code. @param {number} status HTTP status. @param {string} reason Chinese reason. */
 constructor(code,status,reason){super(code);this.code=code;this.status=status;this.reason=reason;}
}

const parse=(text,fallback)=>{try{return JSON.parse(text)??fallback;}catch(error){if(!(error instanceof SyntaxError))throw error;return fallback;}};
const yuan=fen=>'¥'+(fen/100).toFixed(2);
// Beijing month-day and minute of a moment, as the records write it.
const beijing=ms=>new Date(ms+28_800_000).toISOString().slice(5,16).replace('T',' ');
const clip=(value,size)=>typeof value==='string'?value.slice(0,size):value;

/** The submit's 剧变 request id a job recorded: in its units once accepted, else on the attempt that lost the answer. */
export function upstreamRequestIdOf(row){
 const units=parse(row.units_json??'{}',{});
 if(typeof units?.upstream_request_id==='string')return units.upstream_request_id;
 const attempts=parse(row.attempts_json??'[]',[]);
 const found=Array.isArray(attempts)?[...attempts].reverse().find(item=>typeof item?.upstream_request_id==='string'):undefined;
 return found?.upstream_request_id;
}

/** Whether 剧变 can be asked about a job: a 剧变 video. MediaKit work and pictures are settled by hand only. */
export const askable=row=>row.kind==='video'&&row.provider==='jubian';

/**
 * What 剧变's task answer decides for a held job.
 * @param {object} row Job row.
 * @param {object} state `jubian.videoStatus` answer.
 * @param {object} pricing Generation pricing (`videoCost`).
 * @returns {{outcome:'charged'|'released'|'kept', fen?:number, exact?:boolean, priceVersion?:string|null, tokens?:number, url?:string, why?:string}} Decision.
 */
export function decide(row,state,pricing){
 if(state.unconfirmed)return {outcome:'kept',why:'unconfirmed'};
 if(state.state==='succeeded'||state.state==='output_unavailable'){
  const params=parse(row.params_json??'{}',{});
  const cost=pricing.videoCost({model:row.model,tokens:state.tokens,resolution:params?.resolution,quoteFen:row.quote_fen});
  if(!Number.isSafeInteger(cost.fen)||cost.fen<0)return {outcome:'kept',why:'unpriced'};
  const tokens=Number.isSafeInteger(state.tokens)?state.tokens:undefined;
  return {outcome:'charged',fen:cost.fen,exact:tokens!==undefined&&cost.state==='exact',priceVersion:cost.version??null,
   ...tokens===undefined?{}:{tokens},...typeof state.resultUrl==='string'?{url:state.resultUrl}:{}};
 }
 if(state.state==='failed')return Number.isSafeInteger(state.tokens)&&state.tokens>0?{outcome:'kept',why:'failed_with_tokens'}:{outcome:'released'};
 return {outcome:'kept',why:state.state};
}

/**
 * The checker.
 * @param {object} options `{store, credit, jubian, pricing, taskOfRequest?, onSettled?, now?, limits?, signal?, setTimeout?, clearTimeout?}`:
 *  the generation store, the money ledger (`genCharge`, `genResolve`), 剧变 (`videoStatus`), pricing (`videoCost`), the log reader's
 *  request-to-task lookup, and a call after each settled hold (`(jobId, {cost_fen, cost_state})`, for the job's clip).
 * @returns {{start():void, stop():void, pass():Promise<number>, list():object, check(jobId:string, actor:string):Promise<object>,
 *  resolve(jobId:string, input:{action:'charge'|'release', evidenceId:number, actor:string, actorName?:string}):object}} The checker.
 */
export function createHoldCheck({store,credit,jubian,pricing,taskOfRequest=()=>undefined,onSettled=()=>{},now=Date.now,limits={},signal,
 setTimeout:later=setTimeout,clearTimeout:cancel=clearTimeout}){
 const opts={...HOLD_CHECK_LIMITS,...limits},busy=new Set();
 // Without 剧变 nothing is asked; the administrators' buttons still settle.
 const asks=typeof jubian?.videoStatus==='function'&&jubian.configured?.()!==false;
 const askableHere=row=>asks&&askable(row);
 let timer,quietUntil=0,running=null;
 const stopped=(row,at)=>at-row.created_at>=opts.stopAfterMs;
 const latest=jobId=>store.holdChecks(jobId,1)[0];

 // Record what was asked and answered, then settle on a clear answer; the ledger charge names the record.
 function settle(row,decision,check,heldFen,{actorName}={}){
  const charge=decision.outcome==='charged';
  const done=credit.genResolve(row,{action:charge?'charge':'release',fen:decision.fen,exact:decision.exact===true,priceVersion:decision.priceVersion??null,
   check:{id:check.id,by:check.source}});
  if(!done){store.setHoldCheckOutcome(check.id,'settled_elsewhere');return {...check,outcome:'settled_elsewhere'};}
  const when=beijing(check.at);
  const said=check.source==='admin'
   ?`${when} 管理员${actorName?' '+actorName:''}${charge?`按报价扣 ${yuan(decision.fen)}`:`退回冻结的 ${yuan(heldFen)}`}`
   :charge?`${when} 剧变核对：任务成功，${decision.exact?`按 token ${decision.tokens} 扣`:'按报价扣'} ${yuan(decision.fen)}${decision.url?`；成片地址 ${decision.url}（${LINK_NOTE}）`:''}`
    :`${when} 剧变核对：任务失败，冻结的 ${yuan(heldFen)} 已退回`;
  const cost=charge?{cost_fen:decision.fen,cost_state:decision.exact?'exact':'estimated'}:{cost_fen:0,cost_state:'exact'};
  store.update(row.id,{...cost,cost_basis:row.cost_basis?`${row.cost_basis}；${said}`:said},['uncertain']);
  onSettled(row.id,cost);
  return check;
 }

 // One look at 剧变 for one held job; the record says what was asked, what came back and what was done.
 async function look(row,{source,actor=null}){
  const requestId=upstreamRequestIdOf(row)??null;
  const taskId=row.upstream_task_id??(requestId?taskOfRequest(requestId):undefined)??null;
  const base={job_id:row.id,account_id:row.account_id,source,actor,task_id:taskId,request_id:requestId};
  const heldFen=credit.genCharge(row)?.held_fen??0;
  if(!taskId)return store.addHoldCheck({...base,reply:{asked:'none',why:requestId?'request_not_in_log':'no_ids'},outcome:'kept'});
  let state;
  try{state=await jubian.videoStatus(taskId,{signal});}
  catch(error){
   // Shutting down says nothing about the task.
   if(signal?.aborted)throw error;
   const kind=error?.kind??error?.code??'error',status=Number.isSafeInteger(error?.status)?error.status:null;
   const wait=Number.isSafeInteger(error?.retryAfter)?error.retryAfter:undefined;
   if(kind==='rate_limited'||status===429)quietUntil=now()+Math.min(Math.max(wait===undefined?opts.quietMs:wait*1000,1000),3_600_000);
   return store.addHoldCheck({...base,reply:{asked:'task',error:{kind:clip(String(kind),40),status,...wait===undefined?{}:{retry_after_seconds:wait}}},outcome:'kept'});
  }
  const decision=decide(row,state,pricing);
  const answer={state:state.state,...state.unconfirmed?{unconfirmed:true}:{},...Number.isSafeInteger(state.tokens)?{tokens:state.tokens}:{},
   ...state.errorCode?{error_code:clip(String(state.errorCode),80)}:{},...Number.isFinite(state.durationSec)?{duration_sec:state.durationSec}:{},
   ...typeof state.resultUrl==='string'?{result_url:clip(state.resultUrl,REPLY_TEXT)}:{}};
  const check=store.addHoldCheck({...base,reply:{asked:'task',answer,...decision.why?{kept_because:decision.why}:{}},outcome:decision.outcome,
   fen:decision.outcome==='charged'?decision.fen:decision.outcome==='released'?0:null,video_url:decision.url?clip(decision.url,REPLY_TEXT):null});
  return decision.outcome==='kept'?check:settle(row,decision,check,heldFen);
 }

 // Jobs still held whose outcome is unknown, oldest first, with their charge.
 function held(){
  const rows=[];
  for(const row of store.uncertain(opts.scan)){const charge=credit.genCharge(row);if(charge?.state==='held')rows.push({row,charge});}
  return rows;
 }

 function pass(){
  if(running)return running;
  if(now()<quietUntil)return Promise.resolve(0);
  running=sweep().finally(()=>{running=null;});
  return running;
 }
 async function sweep(){
  let asked=0;
  {
   for(const {row} of held()){
    if(asked>=opts.perPass||now()<quietUntil||signal?.aborted)break;
    const at=now(),last=latest(row.id);
    if(!askableHere(row)||stopped(row,at)||busy.has(row.id)||last&&at-last.at<opts.againMs)continue;
    busy.add(row.id);asked++;
    try{await look(row,{source:'auto'});}
    catch(error){if(signal?.aborted)break;console.error(`[muse-gen] hold check of job ${row.id} failed: ${String(error?.code??error?.message??'error').slice(0,80)}`);}
    finally{busy.delete(row.id);}
   }
  }
  return asked;
 }

 function schedule(ms){
  timer=later(()=>{pass().catch(error=>console.error('[muse-gen] hold check pass failed: '+String(error?.message??error).slice(0,120))).finally(()=>{if(timer)schedule(opts.everyMs);});},ms);
  timer?.unref?.();
 }

 const checkView=row=>({id:Number(row.id),job:row.job_id,account:row.account_id,at:Number(row.at),source:row.source,actor:row.actor??null,task_id:row.task_id??null,request_id:row.request_id??null,
  reply:parse(row.reply_json,{}),outcome:row.outcome,fen:row.fen===null||row.fen===undefined?null:Number(row.fen),video_url:row.video_url??null});

 // A held job, as an administrator sees it before settling it.
 function jobView({row,charge},at){
  const checks=store.holdChecks(row.id,5).map(checkView),last=checks[0];
  const auto=!askableHere(row)?'manual_only':stopped(row,at)?'stopped':opts.auto?'on':'off';
  return {job:row.id,account:row.account_id,kind:row.kind,provider:row.provider,model:row.model,quote_fen:row.quote_fen??null,held_fen:charge.held_fen,
   created_at:row.created_at,finished_at:row.finished_at??null,request_id:row.request_id,upstream_request_id:upstreamRequestIdOf(row)??null,
   task_id:row.upstream_task_id??null,error_text:row.error_text??null,cost_basis:row.cost_basis??null,auto,
   stops_at:row.created_at+opts.stopAfterMs,next_check_at:auto==='on'?Math.max(last?last.at+opts.againMs:at,quietUntil,at):null,
   evidence_id:last?.id??0,checks};
 }

 function target(jobId){
  const row=typeof jobId==='string'&&/^gj_[0-9a-f]{24}$/.test(jobId)?store.get(jobId):undefined;
  if(!row||row.status!=='uncertain')throw new HoldCheckError('not_found',404,'没有这条结果不明的生成');
  const charge=credit.genCharge(row);
  if(charge?.state!=='held')throw new HoldCheckError('not_held',409,'这条生成的额度已经不冻着了，请刷新');
  if(busy.has(row.id))throw new HoldCheckError('busy',409,'正在核对这条生成，请稍后刷新');
  return {row,charge};
 }

 return {
  /** Start the passes, the first `firstMs` after start; nothing when `auto` is off (MUSE_GEN_HOLD_CHECK=off). @returns {void} */
  start(){if(!timer&&opts.auto&&asks)schedule(opts.firstMs);},
  /** Stop the passes. @returns {void} */
  stop(){if(timer){cancel(timer);timer=undefined;}},
  /** One pass now (or the one running): asks about due jobs. @returns {Promise<number>} How many were asked about. */
  pass,
  /** @returns {Promise<void>} Resolves when no pass is running. */
  idle(){return running?running.then(()=>{},()=>{}):Promise.resolve();},
  /**
   * Held jobs whose outcome is unknown, with their latest evidence, and the holds settled from evidence in the last `settledDays`.
   * @returns {{frozen:object[], settled:object[], rules:object}} The list, oldest first, and the settled ones, newest first.
   */
  list(){
   const at=now();
   return {frozen:held().map(item=>jobView(item,at)),settled:store.settledHoldChecks(at-opts.settledDays*86_400_000,100).map(checkView),
    rules:{auto:opts.auto,every_minutes:opts.everyMs/60_000,per_pass:opts.perPass,again_minutes:opts.againMs/60_000,stop_after_days:opts.stopAfterMs/86_400_000,
     manual_again_seconds:opts.manualAgainMs/1000,paused_until:quietUntil>at?quietUntil:null}};
  },
  /**
   * Ask 剧变 once more about one held job, for an administrator; a clear answer settles it as a pass would.
   * @param {string} jobId Job id.
   * @param {string} actor Administrator's account.
   * @returns {Promise<object>} The new evidence.
   * @throws {HoldCheckError} The job is not held, cannot be asked about, was asked about within `manualAgainMs`, or 剧变 asked to wait.
   */
  async check(jobId,actor){
   const {row}=target(jobId),at=now(),last=latest(row.id);
   if(!askableHere(row))throw new HoldCheckError('manual_only',409,asks?'这条不是剧变的视频，不能去剧变查，只能手工结清':'剧变没配，现在不能去剧变查，只能手工结清');
   if(last&&at-last.at<opts.manualAgainMs)throw new HoldCheckError('too_soon',429,'这条刚查过，过一分钟再查');
   if(at<quietUntil)throw new HoldCheckError('supplier_busy',429,'剧变让稍后再查，请过几分钟再试');
   busy.add(row.id);
   try{return checkView(await look(row,{source:'admin',actor}));}finally{busy.delete(row.id);}
  },
  /**
   * Settle one held job by hand: `charge` charges its quote, `release` gives the hold back. The administrator names the latest evidence
   * they were shown; newer evidence refuses the request so they can look again.
   * @param {string} jobId Job id.
   * @param {{action:'charge'|'release', evidenceId:number, actor:string, actorName?:string}} input What to do, the evidence shown, and who.
   * @returns {object} The evidence recording the settlement.
   * @throws {HoldCheckError} The job is not held, the evidence changed, or it has no quote to charge.
   */
  resolve(jobId,{action,evidenceId,actor,actorName}){
   if(action!=='charge'&&action!=='release')throw new HoldCheckError('invalid_action',400,'只能「按报价扣」或「退回」');
   const {row,charge}=target(jobId),last=latest(row.id);
   if((last?.id??0)!==evidenceId)throw new HoldCheckError('evidence_changed',409,'这条生成有了新的核对结果，请刷新看过再操作');
   if(action==='charge'&&!(Number.isSafeInteger(row.quote_fen)&&row.quote_fen>=0))throw new HoldCheckError('no_quote',409,'这条生成没有报价，只能退回');
   const decision=action==='charge'?{outcome:'charged',fen:row.quote_fen,exact:false}:{outcome:'released'};
   const check=store.addHoldCheck({job_id:row.id,account_id:row.account_id,source:'admin',actor,task_id:row.upstream_task_id??null,
    request_id:upstreamRequestIdOf(row)??null,reply:{asked:'none',why:'manual',action,evidence_id:evidenceId},outcome:decision.outcome,fen:action==='charge'?row.quote_fen:0});
   return checkView(settle(row,decision,check,charge.held_fen,{actorName}));
  },
 };
}
