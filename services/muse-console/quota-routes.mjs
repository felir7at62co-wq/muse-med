/** The quota browser routes. Gateway authorization and the ledger own every transfer. */
import {randomBytes} from 'node:crypto';
import {canSee,manages} from './access.mjs';
import {creditData,fenOfYuan,personCreditData,walletId} from './credit-data.mjs';
import {formToken,readForm} from './forms.mjs';
import {yuan} from './html.mjs';
import {creditBody} from './pages/credit.mjs';
import {quotaBody} from './pages/quota.mjs';
import {readQuota,signQuota} from './quota-confirm.mjs';
import {quotaPeople,quotaQuery,quotaRange,quotaSpend} from './quota-people.mjs';
import {answerResult,errorResult} from './audit-log.mjs';

const FAILED='额度服务没有回答，请稍后再试';
const OUT_OF_SCOPE='你不能动这笔钱（只能分你管得着的额度）';
const INVALID_AMOUNT='请输入大于 0 且不超过 ¥1,000,000 的金额，最多两位小数';
const UNCERTAIN='发放结果待核对。请先查看流水，或使用同一请求核对';
const CHANGED='收款人或资金来源已变化，请先核对原请求流水';
const newId=()=>randomBytes(16).toString('hex');
const failure=(code,status)=>Object.assign(Error(code),{status});
const allow=ctx=>{if(ctx.scope.role==='member')throw failure('administrator_required',403);};
const amountText=fen=>(fen/100).toFixed(2);

// Only the identity and balances displayed during review travel on the signed grant.
function reviewedPerson({account,label,username,department,team,deptId,groupId,source,wallet}){
 return {account,label,username,department,team,deptId,groupId,source,wallet:wallet?{left:wallet.left}:null};
}

async function recordedGrant(read,actor,{person,requestId,fen}){
 const wallet='p:'+person.account,key='tx:'+actor+':'+requestId;
 const from=person.source.id==='company'&&person.deptId?'d:'+person.deptId:person.source.id;
 try{
  const query=new URLSearchParams({wallet,request_id:requestId,limit:'200'});
  const answer=await read('/api/muse/credit/transfers?'+query),items=answer.body?.items;
  if(answer.status!==200||!Array.isArray(items))return null;
  if(items.some(item=>item.requestKey===key&&item.actor===actor&&item.via==='console'&&item.from===from&&item.to===wallet&&item.fen===fen))return true;
  return items.length<200?false:null;
 }catch(error){if(error?.status!==502)throw error;return null;}
}

/**
 * Serve the quota list, reviewed personal grants, and existing pool transfers.
 * @param {object} options Server shell renderer, redirect writer, gateway client, form secret and the journal (`audit-log.mjs`), which gets one line per transfer sent to the ledger.
 * @returns {object} Page and POST handlers.
 */
export function createQuotaRoutes({base,gateway,secret,render,redirect,audit}){
 const reader=ctx=>path=>gateway.credit(ctx.viewer.session,path);
 const inputs=ctx=>({read:reader(ctx),names:ctx.names,viewer:{id:ctx.me.id,admin:manages(ctx.scope)},now:ctx.now});
 const csrf=ctx=>formToken(secret,ctx.viewer.session);
 const signed=(ctx,purpose,data)=>signQuota(secret,ctx.viewer.session,purpose,data);
 const opened=(ctx,purpose,token)=>readQuota(secret,ctx.viewer.session,purpose,token);
 const url=query=>base+'/quota'+(query.size?'?'+query:'');
 const postForm=(req,ctx)=>readForm(req,{secret,session:ctx.viewer.session,publicOrigin:ctx.config.publicOrigin});
 const receipt=(ctx,query,result)=>{
  query.set('receipt',signed(ctx,'receipt',result));
  return url(query);
 };

 async function page(res,ctx,{params=new URLSearchParams(),notice=null,values=null,code=200,grant=null,data=null}={}){
  // A member opening the ledger page is sent to their own 用量: the same 剩, 占着 and 已花 with their own charges, not a refusal.
  if(ctx.scope.role==='member'){redirect(res,base+'/usage/person');return;}
  const query=quotaQuery(params),completed=opened(ctx,'receipt',params.get('receipt'));
  // A 停用 account stays out of the list; the 已停用 filter lists exactly those accounts. A direct link to a person still opens.
  const retired=new Set((ctx.names.members??[]).filter(member=>member.disabled).map(member=>member.id));
  const showRetired=params.get('state')==='disabled';
  const range=quotaRange(query),view=query.get('view');
  // The existing pool range links may carry just `range` or `range` and `wallet`.
  const poolView=view==='pools'||params.has('wallet')||(!view&&query.has('range')&&!params.has('who')&&!params.has('grant'));
  query.set('view','people');
  if(poolView){
   const ledgerParams=new URLSearchParams({range});
   for(const key of ['wallet','who','state','q'])if(params.has(key))ledgerParams.set(key,params.get(key));
   const pooled=await creditData({...inputs(ctx),params:ledgerParams});
   const done=completed?{op:completed.op,yuan:amountText(completed.fen)}:null;
   const body=creditBody({base,csrf:csrf(ctx),data:{...pooled,rows:pooled.rows.filter(row=>row.kind!=='person')},notice,values,done,newId,query,isDisabled:ctx.names.isDisabled});
   render(res,ctx,body,pooled.error&&code===200?502:code);return;
  }
  // The people and their settled spending are independent ledger reads, made together.
  const [listed,spent]=await Promise.all([data??quotaPeople({...inputs(ctx),recovery:true}),quotaSpend({...inputs(ctx),range})]);
  data=listed;
  const everyone=data.rows??[];
  if(!data.error)data={...data,rows:everyone.filter(row=>retired.has(row.account)===showRetired)};
  if(!data.error)data={...data,rows:(data.rows??[]).map(row=>({...row,disabled:retired.has(row.account)})),retired:showRetired,retiredCount:everyone.filter(row=>retired.has(row.account)).length};
  const spending=data.error?{spent:null}:spent;
  let detail=null;
  if(!data.error&&!grant){
   const edit=params.get('grant'),who=params.get('who');
   // A link to a person the list leaves out (停用, or in use while the 已停用 filter is on) still opens their ledger row.
   const outside=who&&!data.rows.some(item=>item.account===who)?everyone.find(item=>item.account===who):null;
   const row=data.rows.find(item=>item.account===(edit??who))??(outside?{...outside,disabled:retired.has(outside.account)}:null);
   if(edit&&row?.source)grant={stage:'edit',person:row,...values};
   else if(who&&!edit&&row){
    const full=await personCreditData({read:reader(ctx),row,now:ctx.now,range});
    const firstDay=new Date(ctx.now-6*86_400_000+8*3_600_000).toISOString().slice(0,10);
    const weekFen=full.error?null:full.days.filter(day=>day.key>=firstDay).reduce((sum,day)=>sum+day.fen,0);
    detail={...full,row,values,weekFen};
   }else if(edit||who){notice??=OUT_OF_SCOPE;code=code===200?403:code;}
  }
  const recipient=completed?.account?data.rows?.find(row=>row.account===completed.account):null;
  const done=completed?`${completed.op==='take'?'已收回':'已加额度'} ${yuan(completed.fen/100)}${recipient?' · '+recipient.label:''}`:null;
  render(res,ctx,quotaBody({base,csrf:csrf(ctx),data:{...data,...spending},query,range,notice,done,detail,grant,newId,isDisabled:ctx.names.isDisabled,canOpen:id=>canSee(ctx.scope,id),
   holdsHref:manages(ctx.scope)?base+'/quota/holds':null}),data.error&&code===200?502:code);
 }

 async function grantPost(req,res,ctx){
  allow(ctx);
  const form=await postForm(req,ctx),params=quotaQuery(new URLSearchParams(form.get('at')??'')),stage=form.get('stage');
  params.set('view','people');
  if(!['review','edit','confirm'].includes(stage))throw failure('invalid_transfer',400);
  const ticket=form.get('ticket'),saved=stage==='review'?null:opened(ctx,'grant',ticket);
  if(stage!=='review'&&!saved)throw failure('invalid_transfer',400);
  const data=await quotaPeople(inputs(ctx)),account=saved?.person.account??form.get('account');
  const current=data.rows?.find(row=>row.account===account),person=saved?.person??current;
  const reason=(saved?.reason??form.get('reason')??'').trim().slice(0,100);
  const amount=saved?amountText(saved.fen):(form.get('yuan')??'').slice(0,20);
  const show=(grant,code=200,notice=null)=>page(res,ctx,{params,data,grant,code,notice});
  const edit=(error=null,code=200)=>show({stage:'edit',person:current,amount,reason,error},code);
  const uncertain=(error=UNCERTAIN,code=503)=>show({...saved,stage:'confirm',ticket,error,uncertain:true},code);
  const done=()=>redirect(res,receipt(ctx,params,{op:'give',fen:saved.fen,account}));
  const findReceipt=()=>recordedGrant(reader(ctx),ctx.me.id,saved);
  if(data.error){
   if(stage!=='confirm')return show(null,502);
   return await findReceipt()?done():uncertain();
  }
  if(stage==='confirm'&&(!current?.source||person.source.id!==current.source.id||person.deptId!==current.deptId||person.groupId!==current.groupId||
     person.username!==current.username||person.label!==current.label)){
   if(await findReceipt())return done();
   return current?.source?uncertain(CHANGED,409):show(null,403,OUT_OF_SCOPE);
  }
  if(!current?.source)return show(null,403,OUT_OF_SCOPE);
  if(stage==='edit'){
   const previous=await findReceipt();
   return previous===true?done():previous===null?uncertain():edit();
  }
  if(stage==='review'){
   const fen=fenOfYuan(amount);
   if(fen===null)return edit(INVALID_AMOUNT,400);
   if(current.source.left!==null&&fen>current.source.left)return edit('这个池子里剩的钱不够',409);
   const proposal={person:reviewedPerson(person),fen,reason,requestId:newId()};
   return show({...proposal,stage:'confirm',ticket:signed(ctx,'grant',proposal)});
  }
  let result;
  const line=outcome=>audit.action({actor:ctx.me.id,target:'p:'+person.account,action:'credit_grant',result:outcome,from:person.source.id,to:'p:'+person.account,fen:saved.fen});
  try{
   result=await gateway.credit(ctx.viewer.session,'/api/muse/credit/transfer',{method:'POST',body:{request_id:saved.requestId,
    from:person.source.id,to:'p:'+person.account,expected_dept:person.deptId,fen:saved.fen,...reason?{reason}:{},via:'console'}});
  }catch(error){line(errorResult(error));if(error?.status===502)return uncertain();throw error;}
  line(answerResult(result));
  if(result.status===200||result.status===201){done();return;}
  if(['placement_changed','recipient_unavailable','forbidden'].includes(result.body?.code))return await findReceipt()?done():uncertain(CHANGED,result.status);
  if(result.status<400||result.status>=500||result.body?.code==='request_conflict')return uncertain();
  return edit(result.body?.reason??FAILED,result.status);
 }

 async function transferPost(req,res,ctx){
  allow(ctx);
  const form=await postForm(req,ctx),op=form.get('op')==='take'?'take':'give';
  const at=new URLSearchParams(form.get('at')??''),params=quotaQuery(at);
  const from=form.get(op+'_from'),to=form.get(op+'_to'),requestId=form.get('request_id')??'';
  if(!walletId(from)||!walletId(to)||from===to||!/^[A-Za-z0-9_-]{8,64}$/.test(requestId))throw failure('invalid_transfer',400);
  const fen=fenOfYuan(form.get('quick')??form.get('yuan'));
  const values={yuan:(form.get('quick')??form.get('yuan')??'').slice(0,20),reason:(form.get('reason')??'').trim().slice(0,100)};
  if(to.startsWith('p:')){
   if(op!=='give')throw failure('invalid_transfer',400);
   params.set('view','people');
   params.set('grant',to.slice(2));
   await page(res,ctx,{params,values:{amount:values.yuan,reason:values.reason,error:'请先核对收款人和金额，再确认发放'},code:409});return;
  }
  if(op==='take'&&from.startsWith('p:')){params.set('view','people');params.set('who',from.slice(2));}
  else{params.set('view','pools');const wallet=op==='give'?to:from;if(wallet!=='company')params.set('wallet',wallet);}
  if(fen===null){await page(res,ctx,{params,notice:INVALID_AMOUNT,values,code:400});return;}
  // 发 names the wallet that receives, 收回 the one taken from.
  const line=outcome=>audit.action({actor:ctx.me.id,target:op==='give'?to:from,action:'credit_'+op,result:outcome,from,to,fen});
  let result;
  try{result=await gateway.credit(ctx.viewer.session,'/api/muse/credit/transfer',{method:'POST',body:{request_id:requestId,from,to,fen,...values.reason?{reason:values.reason}:{},via:'console'}});}
  catch(error){line(errorResult(error));throw error;}
  line(answerResult(result));
  if(result.status===200||result.status===201){redirect(res,receipt(ctx,params,{op,fen}));return;}
  await page(res,ctx,{params,notice:result.body?.reason??FAILED,values,code:result.status>=400&&result.status<600?result.status:502});
 }
 return {page,grantPost,transferPost};
}
