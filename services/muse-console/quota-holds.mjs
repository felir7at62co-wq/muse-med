/**
 * 冻住的额度 routes (owner 12-17, 照 a), for the owner and administrators only: the list, one hold's evidence, asking 剧变 again, and
 * settling a hold by the evidence shown. The gateway (`/api/muse/credit/holds*`) checks the administrator again and owns every
 * settlement; each settlement sent writes one journal line.
 */
import {manages} from './access.mjs';
import {readForm,formToken} from './forms.mjs';
import {holdBody,holdsBody} from './pages/quota-holds.mjs';
import {answerResult,errorResult} from './audit-log.mjs';

const JOB=/^gj_[0-9a-f]{24}$/;
const FAILED='额度服务没有回答，请稍后再试';
const failure=(code,status)=>Object.assign(Error(code),{status});

/**
 * @param {object} options `{base, gateway, secret, render, redirect, audit}`: console base path, gateway client, form secret, page renderer
 *  `(res, ctx, body, code)`, redirect writer and the journal (`audit-log.mjs`).
 * @returns {{list:Function, one:Function, checkPost:Function, resolvePost:Function}} Page and POST handlers.
 */
export function createQuotaHolds({base,gateway,secret,render,redirect,audit}){
 const allow=ctx=>{if(!manages(ctx.scope))throw failure('administrator_required',403);};
 const read=async ctx=>{
  try{const answer=await gateway.credit(ctx.viewer.session,'/api/muse/credit/holds');return answer.status===200?{data:answer.body}:{error:answer.body?.reason??FAILED,status:answer.status};}
  catch(error){if(error?.status!==502)throw error;return {error:FAILED,status:502};}
 };
 const done=params=>['charge','release','check'].includes(params.get('done'))?params.get('done'):null;

 async function list(res,ctx,{params=new URLSearchParams(),notice=null,code=200}={}){
  allow(ctx);
  const {data,error,status}=await read(ctx);
  render(res,ctx,holdsBody({base,data:data??null,notice:notice??error??null,done:done(params)}),error&&code===200?(status>=400&&status<600?status:502):code);
 }
 async function one(res,ctx,job,{params=new URLSearchParams(),notice=null,code=200}={}){
  allow(ctx);
  if(!JOB.test(job))throw failure('not_found',404);
  const {data,error,status}=await read(ctx);
  if(error){render(res,ctx,holdsBody({base,data:null,notice:error}),status>=400&&status<600?status:502);return;}
  const item=data.frozen.find(entry=>entry.job===job)??null;
  render(res,ctx,holdBody({base,csrf:formToken(secret,ctx.viewer.session),item,notice,done:done(params)}),code);
 }
 const form=(req,ctx)=>readForm(req,{secret,session:ctx.viewer.session,publicOrigin:ctx.config.publicOrigin});

 async function checkPost(req,res,ctx){
  allow(ctx);
  const body=await form(req,ctx),job=body.get('job')??'';
  if(!JOB.test(job))throw failure('invalid_job',400);
  const answer=await gateway.credit(ctx.viewer.session,'/api/muse/credit/holds/check',{method:'POST',body:{job}});
  if(answer.status===200){redirect(res,base+'/quota/holds/'+job+'?done=check');return;}
  await one(res,ctx,job,{notice:answer.body?.reason??FAILED,code:answer.status>=400&&answer.status<600?answer.status:502});
 }
 async function resolvePost(req,res,ctx){
  allow(ctx);
  const body=await form(req,ctx),job=body.get('job')??'',action=body.get('action'),evidence=body.get('evidence_id')??'';
  if(!JOB.test(job)||!['charge','release'].includes(action)||!/^\d{1,15}$/.test(evidence))throw failure('invalid_hold',400);
  const line=result=>audit.action({actor:ctx.me.id,target:job,action:'credit_hold_'+action,result});
  let answer;
  try{answer=await gateway.credit(ctx.viewer.session,'/api/muse/credit/holds/resolve',{method:'POST',body:{job,action,evidence_id:Number(evidence)}});}
  catch(error){line(errorResult(error));throw error;}
  line(answerResult(answer));
  if(answer.status===200){redirect(res,base+'/quota/holds?done='+action);return;}
  await one(res,ctx,job,{notice:answer.body?.reason??FAILED,code:answer.status>=400&&answer.status<600?answer.status:502});
 }
 return {list,one,checkPost,resolvePost};
}
