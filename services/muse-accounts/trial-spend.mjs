/** Supplier liabilities for short, server-authorized trials. Independent of estimates and wallet refunds. */
import {createHash,createPublicKey,verify} from 'node:crypto';
import {validatedModelClientId,UPSTREAM_REQUEST_ID} from './model-request-metadata.mjs';
import {validId} from './store.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const id=value=>typeof value==='string'&&/^[a-zA-Z0-9_.:-]{1,96}$/.test(value);
const modelId=value=>typeof value==='string'&&/^[^\x00-\x1f\x7f]{1,200}$/.test(value)&&value.trim()===value;
const amount=value=>Number.isSafeInteger(value)&&value>=0;
const positive=value=>amount(value)&&value>0;
const digest=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const source=session=>hash('muse:trial:session:v1:'+session.token);
const exact=(value,keys)=>object(value)&&Object.keys(value).every(key=>keys.includes(key));
const matches=(grant,session)=>grant.account===session.id&&grant.revision===session.revision;
const evidenceVersion='muse-trial-spend-v1';
const prefix=evidenceVersion+':';

function check(condition){if(!condition)throw Error('Invalid trial spending authorization');}
// Older complete rounds used one statement for both amounts. Keep its serialized terms intact.
const walletEvidence=history=>history.walletUpperMicros===undefined?null:history.walletEvidenceId??history.evidenceId;
function termsOf(input){
 check(exact(input,['roundId','limitMicros','history','batches'])&&id(input.roundId)&&positive(input.limitMicros));
 const {roundId,limitMicros,history}=input;
 check(exact(history,['protectedMicros','upperMicros','walletUpperMicros','evidenceId','walletEvidenceId'])&&amount(history.protectedMicros));
 if(history.upperMicros!=null||history.evidenceId!=null)check(amount(history.upperMicros)&&id(history.evidenceId));
 if(history.walletUpperMicros!==undefined||history.walletEvidenceId!==undefined){
  check(amount(history.walletUpperMicros)&&id(walletEvidence(history)));
  if(history.walletEvidenceId!==undefined)check(id(history.walletEvidenceId));
 }
 const rows=input.batches;
 check(Array.isArray(rows)&&rows.length>0&&new Set(rows.map(row=>row.id)).size===rows.length);
 const batches=rows.map(row=>{
  check(exact(row,['id','limitMicros'])&&id(row.id)&&positive(row.limitMicros)&&row.limitMicros<=limitMicros);
  return {id:row.id,limitMicros:row.limitMicros,used:0};
 });
 return {roundId,limitMicros,history:{protectedMicros:history.protectedMicros,upperMicros:history.upperMicros??null,
  evidenceId:history.evidenceId??null,walletUpperMicros:history.walletUpperMicros,
  walletEvidenceId:history.walletEvidenceId===history.evidenceId?undefined:history.walletEvidenceId},batches};
}
function allocation(round,grant){
 const batch=round.batches.find(value=>value.id===grant.batchId);
 check(batch);
 return {batch,left:Math.min(round.limitMicros-round.used,batch.limitMicros-batch.used)};
}
function termsHash(round){
 const {roundId,limitMicros,history}=round;
 const batches=round.batches.map(({id,limitMicros})=>({id,limitMicros}));
 return hash(JSON.stringify(termsOf({roundId,limitMicros,history,batches})));
}
const historyTotal=history=>Math.max(history.protectedMicros,history.upperMicros??0,history.walletUpperMicros??0);
function stopped(round,grant,now){
 if(round.stopped)return round.stopped;
 if(grant.stopped)return 'stopped';
 if(!round.history.evidenceId)return 'history_unknown';
 if(!amount(round.history.walletUpperMicros))return 'wallet_history_unknown';
 if(now<grant.validFrom||now>=grant.expiresAt)return 'outside_window';
 return null;
}
// Omit object key order from the retry key. Client labels, transport options and a new UUID cannot turn the same messages into a new attempt.
function canonical(value){
 if(Array.isArray(value))return value.map(canonical);
 if(!object(value))return value;
 return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
}

/** Bytes the trusted final payer signs. A ceiling includes all fees, internal attempts, failures and later adjustments.
 * @param {'ceiling'|'final'} kind A maximum for one dispatch or an irrevocable final statement for that dispatch.
 * @param {object} proof The request binding and signed terms. 'final' amounts are cumulative, never deltas.
 * @returns {Buffer} Domain-separated UTF-8 bytes without a trailing newline.
 */
export function trialEvidenceBytes(kind,proof){
 check(kind==='ceiling'||kind==='final');
 const fields=kind==='ceiling'?[proof.maxMicros,proof.validFrom,proof.expiresAt]:[proof.micros];
 return Buffer.from(JSON.stringify([evidenceVersion,kind,'CNY',kind==='ceiling'?'all-including-failures-retries-and-adjustments':'final-no-adjustments',
  proof.requestSha256,proof.evidenceId,...fields]));
}
function verified(key,kind,proof,requestSha256){
 if(!object(proof)||proof.requestSha256!==requestSha256||!id(proof.evidenceId)||
    typeof proof.signature!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(proof.signature))return false;
 return key?.type==='public'&&key.asymmetricKeyType==='ed25519'&&verify(null,trialEvidenceBytes(kind,proof),key,Buffer.from(proof.signature,'base64url'));
}

function publicSigner(authority){
 const key=authority?.publicKey;
 if(key?.type!=='public'||key.asymmetricKeyType!=='ed25519')return null;
 return key.export({type:'spki',format:'der'}).toString('base64url');
}
function ceiling(authority,context,at){
 try{
  const requestSha256=hash(JSON.stringify(context)),key=authority.publicKey,signer=publicSigner(authority);
  if(!signer)return;
  const result=authority.quote(Object.freeze({...structuredClone(context),requestSha256}));
  if(result instanceof Promise){result.catch(error=>{void error;});return;}
  if(!object(result))return;
  const {validFrom,expiresAt,maxMicros,evidenceId,signature}=result;
  const proof={requestSha256:result.requestSha256,validFrom,expiresAt,maxMicros,evidenceId,signature};
  if(!positive(maxMicros)||!amount(validFrom)||!positive(expiresAt)||at<validFrom||at>=expiresAt||
   !verified(key,'ceiling',proof,requestSha256))return;
  return {proof,signer,requestSha256};
 }catch(error){return;}
}

// The company must authorize this exact request and amount independently of the supplier's price.
// The policy runs synchronously with no I/O. A supplier signature alone never authorizes a wallet debit.
function walletApproval(meter,context,proof){
 if(typeof meter?.walletPolicy!=='function')return;
 const {requestSha256,maxMicros}=proof;
 try{
  const result=meter.walletPolicy(Object.freeze({...structuredClone(context),requestSha256,maxMicros}));
  if(result instanceof Promise){result.catch(error=>{void error;});return;}
  if(result?.basis==='supplier_final'&&id(result.evidenceId)&&result.requestSha256===requestSha256&&result.maxMicros===maxMicros)
   return result.evidenceId;
 }catch(error){return;}
}
function matchesTarget(grant,target){
 if(!target||!digest(target.connectionSha256)||!positive(target.maxTokens))return false;
 const mapping=grant.mapping;
 if(!mapping)return target.upstreamModel===grant.model;
 return target.upstreamModel===mapping.upstreamModelId&&target.catalogRevision===mapping.revision&&target.connectionSha256===mapping.connectionSha256;
}

const trialReads=new Set(['/api/muse.account','/api/muse/identity','/api/muse/profile','/api/muse/credit/me',
 '/api/desktop-models/providers','/api/desktop-models/trial-budget']);

/**
 * Only local handlers required for an authenticated trial can consume this login, even after the trial ends.
 * @param {object} req Original incoming HTTP request.
 * @param {string} path Parsed service path.
 * @param {string} workspaceMode The account gateway's active workspace mode.
 * @returns {boolean} Whether this method and path terminate at a permitted native handler.
 */
export function trialRouteAllowed(req,path,workspaceMode){
 if(req.url.split('?')[0]!==path||req.url.includes('#'))return false;
 const params=new URL(req.url,'http://localhost').searchParams;
 if(req.method==='POST')return !params.size&&(path==='/logout'||/^\/api\/desktop-models\/[a-z][a-z0-9-]{0,63}\/chat\/completions$/.test(path));
 if(req.method!=='GET'||params.has('muse_admin'))return false;
 if(path==='/api/workbench')return workspaceMode==='desktop'&&params.getAll('scope').length===1&&params.get('scope')==='self'&&
  [...params.keys()].every(key=>['scope','from','to'].includes(key));
 if(path==='/api/muse/usage')return true; // The native personal handler validates its filters and fixes the viewer.
 return !params.size&&trialReads.has(path);
}

/** The public error for a rejection before a supplier POST. Deliberately contains no tenant or provider identifiers.
 * @param {string} reason Fixed server refusal reason.
 * @returns {object} Non-retryable quota error for the Desktop relay.
 */
export function trialError(reason){
 const message=reason==='route'?'这次登录仅供授权试写，无法使用该服务。请核对试写范围。':
  reason==='limit'?'试写剩余额度不足，已停止新增请求。请核对已用和未结金额。':
  reason==='wallet'?'当前可用额度不足以覆盖本次最高费用，已停止发送。请核对钱包余额。':
  reason==='wallet_policy'||reason==='wallet_history_unknown'?'无法确认公司额度与试写收费使用同一结算依据，本次未发送。请核对公司授权和历史占用。':
  reason==='metering'?'试写计量暂不可用，本次未发送。请联系管理员核对计量状态。':
  reason==='source_missing'?'本次登录的试写账不可用，已停止发送。请恢复原有试写记录。':
  reason==='duplicate'?'这次试写请求已登记，未重复发送。请查原请求状态。':
  reason==='disputed'?'试写费用记录有冲突，已暂停。请核对原单和供应商账单。':
  '试写授权或费用上限无法确认，本次未发送。请核对授权时段、模型和收费依据。';
 return {code:'quota_exhausted',type:'quota_exhausted',quota_kind:'trial_budget',trial_reason:reason,message};
}

/**
 * The credit ledger owns the connection and its BEGIN IMMEDIATE transaction. Only trusted server code opens a round,
 * binds an existing authenticated sign-in, or submits a supplier statement. No request body selects a grant.
 * @param {object} options Existing SQLite connection, synchronous transaction, server clock and operations on the same wallet charge.
 * @returns {object} Server operations and a restricted relay view.
 */
export function createTrialSpendStore({db,atomic,now,coverChat,settleChat,readChat}){
 const getRow=db.prepare('SELECT value FROM meta WHERE key=?');
 const putRow=db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
 function get(key){
  const row=getRow.get(prefix+key);
  if(!row)return;
  const value=JSON.parse(row.value);check(object(value));return value;
 }
 const put=(key,value)=>putRow.run(prefix+key,JSON.stringify(value));
 const grantOf=session=>session?.token?get('source:'+source(session)):undefined;
 function roundOf({roundId}){
  const round=get('round:'+roundId);
  check(round?.roundId===roundId&&round.termsSha256===termsHash(round));
  const total=round.batches.reduce((sum,batch)=>{
   check(amount(batch.used)||round.stopped==='disputed'&&/^\d+$/.test(batch.used));
   return sum+BigInt(batch.used);
  },BigInt(historyTotal(round.history)));
  check(total===BigInt(round.used)&&(amount(round.used)||round.stopped==='disputed'));
  return round;
 }
 function save(round){put('round:'+round.roundId,round);}
 // On enrollment only, check the trial metadata ranges, including rounds written before split statements.
 const otherOwner=db.prepare(`SELECT 1 FROM meta WHERE key>=? AND key<? AND key<>? AND
  (json_extract(value,'$.history.evidenceId') IN (?,?) OR json_extract(value,'$.history.walletEvidenceId') IN (?,?)) LIMIT 1`);
 const wasSent=db.prepare("SELECT 1 FROM meta WHERE key>=? AND key<? AND json_extract(value,'$.roundId')=? LIMIT 1");
 function ownedElsewhere(roundId,history){
  const supplier=history.evidenceId??null,wallet=walletEvidence(history);
  return (supplier||wallet)&&otherOwner.get(prefix+'round:',prefix+'round;',prefix+'round:'+roundId,supplier,wallet,supplier,wallet);
 }
 // The transaction commits the refusal before the caller gets an error. No free-form input enters the receipt.
 function refuseHistory(round,evidence,reason){
  const ref=value=>id(value)?hash(value):null;
  const entry={roundId:round.roundId,termsSha256:round.termsSha256,reason,source:ref(evidence?.roundId),
   supplier:ref(evidence?.evidenceId),wallet:ref(evidence?.walletEvidenceId),
   upperMicros:amount(evidence?.upperMicros)?evidence.upperMicros:null,
   walletUpperMicros:amount(evidence?.walletUpperMicros)?evidence.walletUpperMicros:null};
  const key='history-refusal:'+hash(JSON.stringify(entry));
  if(!get(key))put(key,{...entry,at:now()});
  return null;
 }
 function openRound(input){
  const terms=termsOf(input),termsSha256=hash(JSON.stringify(terms));
  const result=atomic(()=>{
   const old=get('round:'+terms.roundId);
   if(old){
    const current=roundOf(terms);
    if(current.termsSha256===termsSha256||current.originalTermsSha256===termsSha256)return current.termsSha256;
    return refuseHistory(current,terms.history,'different_terms');
   }
   if(ownedElsewhere(terms.roundId,terms.history))return refuseHistory({...terms,termsSha256},terms.history,'foreign_statement');
   save({...terms,termsSha256,used:historyTotal(terms.history),stopped:null});
   return termsSha256;
  });
  check(result);return result;
 }
 // A late statement names its round, repeats the established amount and reference, and proves the missing side.
 // Selecting a login reserves nothing. Locking the signer or making any attempt closes the edit window.
 function confirmHistory(roundId,evidence){
  check(id(roundId));
  const result=atomic(()=>{
   const round=roundOf({roundId}),prior=round.history;
   const refuse=reason=>refuseHistory(round,evidence,reason);
   if(!exact(evidence,['roundId','upperMicros','walletUpperMicros','evidenceId','walletEvidenceId'])||
      !amount(evidence.upperMicros)||!amount(evidence.walletUpperMicros)||!id(evidence.evidenceId)||
      evidence.walletEvidenceId!==undefined&&!id(evidence.walletEvidenceId))return refuse('incomplete');
   const supplierKnown=amount(prior.upperMicros),walletKnown=amount(prior.walletUpperMicros);
   const walletId=walletEvidence(evidence);
   const changed=supplierKnown&&(prior.upperMicros!==evidence.upperMicros||prior.evidenceId!==evidence.evidenceId)||
    walletKnown&&(prior.walletUpperMicros!==evidence.walletUpperMicros||walletEvidence(prior)!==walletId);
   if(supplierKnown&&walletKnown&&!changed&&evidence.roundId===undefined)return round.termsSha256;
   if(evidence.roundId!==roundId)return refuse('wrong_round');
   if(ownedElsewhere(roundId,evidence))return refuse('foreign_statement');
   if(changed){
    if(supplierKnown&&walletKnown){round.stopped='disputed';save(round);}
    return refuse('conflict');
   }
   if(supplierKnown&&walletKnown)return round.termsSha256;
   if(supplierKnown!==walletKnown&&walletId===evidence.evidenceId)return refuse('missing_separate_statement');
   if(round.stopped||round.signer||round.used!==historyTotal(prior)||round.batches.some(batch=>batch.used!==0)||
      wasSent.get(prefix+'attempt:',prefix+'attempt;',roundId))return refuse('locked');
   round.originalTermsSha256=round.termsSha256;
   if(!supplierKnown){prior.upperMicros=evidence.upperMicros;prior.evidenceId=evidence.evidenceId;}
   if(!walletKnown)prior.walletUpperMicros=evidence.walletUpperMicros;
   if(walletId!==prior.evidenceId)prior.walletEvidenceId=walletId;
   round.termsSha256=termsHash(round);round.used=historyTotal(round.history);save(round);
   return round.termsSha256;
  });
  check(result);return result;
 }
 function bind(session,input){
  check(validId(session?.id)&&positive(session.revision)&&typeof session.token==='string'&&session.token.length>=32&&session.expiry>now());
  check(exact(input,['roundId','batchId','projectId','route','model','mapping','validFrom','expiresAt'])&&
   [input.roundId,input.batchId,input.projectId].every(id)&&modelId(input.model)&&typeof input.route==='string'&&/^[a-z][a-z0-9-]{0,63}$/.test(input.route)&&
   amount(input.validFrom)&&positive(input.expiresAt)&&input.validFrom<input.expiresAt&&input.expiresAt>now()&&input.expiresAt<=session.expiry);
  const {roundId,batchId,projectId,route,model,validFrom,expiresAt}=input;
  const grant={roundId,batchId,projectId,route,model,validFrom,expiresAt,account:session.id,revision:session.revision};
  if(input.mapping!==undefined){
   check(exact(input.mapping,['upstreamModelId','revision','connectionSha256']));
   const {upstreamModelId,revision,connectionSha256}=input.mapping;
   check(modelId(upstreamModelId)&&amount(revision)&&digest(connectionSha256));
   grant.mapping={upstreamModelId,revision,connectionSha256};
  }
  return atomic(()=>{
   const round=roundOf(grant),old=grantOf(session);
   allocation(round,grant);
   if(old){check(JSON.stringify(old)===JSON.stringify(grant));return;}
   check(!round.stopped);put('source:'+source(session),grant);
  });
 }
 function stop(session){
  atomic(()=>{const grant=grantOf(session);check(grant&&matches(grant,session));put('source:'+source(session),{...grant,stopped:true});});
 }
 // A launch check is not a paid request. Its ceiling covers an eligible call at the selected maximum output.
 // Each actual POST still needs its own independently bound price and a committed debit.
 function prepare(session,input,target,authority,meter){
  bind(session,input);
  const blocked=reason=>({ready:false,managed:true,reason});
  const grant=grantOf(session),round=roundOf(grant),reason=stopped(round,grant,now());
  if(reason)return blocked(reason);
  if(!meter||meter.mode()==='off')return blocked('metering');
  if(!matchesTarget(grant,target))return blocked('route');
  const {upstreamModel,connectionSha256,maxTokens,catalogRevision}=target;
  const context={purpose:'handoff',...grant,termsSha256:round.termsSha256,sourceSha256:source(session),
   upstreamModel,connectionSha256,maxTokens,catalogRevision};
  const admissionKey='admission:'+source(session);
  // Repeating a handoff reads its original signed maximum and expiry. Concurrent callers cannot replace the winner.
  const offer=get(admissionKey)?null:ceiling(authority,context,now());
  return atomic(()=>{
   const current=grantOf(session),at=now();
   if(!current||!matches(current,session)||at>=session.expiry)return blocked('scope');
   const live=roundOf(current),error=stopped(live,current,at);
   if(error)return blocked(error);
   const existing=get(admissionKey);
   if(!existing&&!offer)return blocked('no_ceiling');
   const proof=existing?existing.proof:offer.proof;
   let walletEvidenceId;
   if(existing){
    const cached=admission(session,current,live,authority,meter,at);
    if(cached.reason)return blocked(cached.reason);
    if(cached.scopeSha256!==hash(JSON.stringify(context)))return blocked('route');
   }else{
    if(live.signer&&live.signer!==offer.signer)return blocked('no_ceiling');
    walletEvidenceId=walletApproval(meter,context,proof);
    if(!walletEvidenceId)return blocked('wallet_policy');
   }
   const {left}=allocation(live,current);
   if(left<proof.maxMicros)return blocked('limit');
   if(meter.mode()==='off')return blocked('metering');
   const approvedAt=now();
   if(approvedAt>=session.expiry||stopped(live,current,approvedAt))return blocked('outside_window');
   if(approvedAt<proof.validFrom||approvedAt>=proof.expiresAt)return blocked('no_ceiling');
   if((meter.wallet(session.id)?.available??0)<proof.maxMicros)return blocked('wallet');
   if(!existing){
    live.signer=offer.signer;save(live);
    put(admissionKey,{proof,walletEvidenceId,upstreamModel,connectionSha256,maxTokens,catalogRevision});
   }
   return {ready:true,managed:true,metered:true,scopeSha256:proof.requestSha256,remainingMicros:left,maxMicros:proof.maxMicros,
    expiresAt:Math.min(current.expiresAt,proof.expiresAt)};
  });
 }
 function admission(session,grant,round,authority,meter,at){
  if(!meter||meter.mode()==='off')return {reason:'metering'};
  if(!authority||typeof authority.quote!=='function')return {reason:'no_ceiling'};
  if(typeof meter.walletPolicy!=='function')return {reason:'wallet_policy'};
  if(!round.signer||publicSigner(authority)!==round.signer)return {reason:'no_ceiling'};
  const activation=get('admission:'+source(session));
  if(!activation)return {reason:'not_prepared'};
  const {proof,upstreamModel,connectionSha256,maxTokens,catalogRevision,walletEvidenceId}=activation;
  if(!matchesTarget(grant,activation))return {reason:'route'};
  const context={purpose:'handoff',...grant,termsSha256:round.termsSha256,sourceSha256:source(session),
   upstreamModel,connectionSha256,maxTokens,catalogRevision};
  const scopeSha256=hash(JSON.stringify(context));
  if(!positive(proof.maxMicros)||!amount(proof.validFrom)||!positive(proof.expiresAt)||
     at<proof.validFrom||at>=proof.expiresAt||!verified(authority.publicKey,'ceiling',proof,scopeSha256))return {reason:'no_ceiling'};
  if(!id(walletEvidenceId)||walletApproval(meter,context,proof)!==walletEvidenceId)return {reason:'wallet_policy'};
  return {scopeSha256,connectionSha256,maxTokens,catalogRevision,maxMicros:proof.maxMicros,expiresAt:proof.expiresAt};
 }
 function status(session,clientId,authority,meter,currentTarget){
  const grant=grantOf(session);
  if(!grant||!matches(grant,session))return null;
  const round=roundOf(grant),{batch,left}=allocation(round,grant),at=now(),inactive=stopped(round,grant,at);
  const access=inactive?{reason:inactive}:admission(session,grant,round,authority,meter,at);
  let reason=inactive??(left<=0?'limit':access.reason??null);
  if(!reason&&currentTarget){
   try{
    const active=currentTarget(grant);
    if(!matchesTarget(grant,active)||active.connectionSha256!==access.connectionSha256||
       active.catalogRevision!==access.catalogRevision||active.maxTokens!==access.maxTokens)reason='route';
   }catch(error){reason='route';}
  }
  let attempt;
  if(clientId!==undefined){
   const uuid=validatedModelClientId(clientId),ref=uuid&&get('client:'+session.id+':'+uuid);
   const row=ref&&get('attempt:'+ref.serverId);
   if(!row||row.source!==source(session))return null;
   attempt={state:row.state,protectedMicros:row.used,maxMicros:row.maxMicros,finalMicros:row.finalMicros??null,
    observedMicros:row.observedMicros??null,serverRequestId:row.serverId,wallet:readChat(row)};
  }
  const summary=row=>({limitMicros:row.limitMicros,protectedMicros:row.used});
  const readyForMaximum=!reason&&left>=access.maxMicros&&(meter.wallet(session.id)?.available??0)>=access.maxMicros;
  return {version:1,currency:'CNY',managed:true,metered:!!meter&&meter.mode()!=='off',scopeSha256:access.scopeSha256,readyForMaximum,
   state:reason?'blocked':'active',reason,maxMicros:access.maxMicros,expiresAt:Math.min(grant.expiresAt,access.expiresAt??grant.expiresAt),
   round:{...summary(round),historyProtectedMicros:round.history.protectedMicros,historyUpperMicros:round.history.upperMicros,
    walletHistoryUpperMicros:round.history.walletUpperMicros??null},
   batch:summary(batch),remainingMicros:reason?0:left,attempt};
 }
 function reserve(session,call,authority,meter){
  const grant=grantOf(session);
  if(!grant||!matches(grant,session)||call.route!==grant.route||call.model!==grant.model||!matchesTarget(grant,call)||!call.valid())return 'scope';
  if(!validatedModelClientId(call.clientId)||!validatedModelClientId(call.serverId))return 'request_id';
  const read=roundOf(grant),reason=stopped(read,grant,now());
  if(reason)return reason;
  const clientKey='client:'+session.id+':'+call.clientId;
  const inputKey='input:'+hash(JSON.stringify([grant.roundId,grant.batchId,canonical(call.messages)]));
  if(get(clientKey)||get(inputKey))return 'duplicate';
  if(allocation(read,grant).left<=0)return 'limit';
  const approval=admission(session,grant,read,authority,meter,now());
  if(approval.reason)return approval.reason;
  if(approval.connectionSha256!==call.connectionSha256||approval.catalogRevision!==call.catalogRevision||call.maxTokens>approval.maxTokens||
    ![call.bodySha256,call.wireSha256].every(digest)||!positive(call.bytes))return 'no_ceiling';
  const context=Object.freeze({purpose:'dispatch',...grant,termsSha256:read.termsSha256,scopeSha256:approval.scopeSha256,clientId:call.clientId,serverId:call.serverId,upstreamModel:call.upstreamModel,
   catalogRevision:call.catalogRevision,connectionSha256:call.connectionSha256,bodySha256:call.bodySha256,wireSha256:call.wireSha256,bytes:call.bytes,maxTokens:call.maxTokens});
  const offer=ceiling(authority,context,now());
  if(!offer||offer.proof.maxMicros>approval.maxMicros)return 'no_ceiling';
  const {proof,signer,requestSha256}=offer;
  return atomic(()=>{
   const current=grantOf(session),at=now();
   if(!current||!matches(current,session)||!call.valid()||at>=session.expiry)return 'scope';
   const round=roundOf(current),error=stopped(round,current,at);
   if(error)return error;
   const currentApproval=admission(session,current,round,authority,meter,at);
   if(currentApproval.reason)return currentApproval.reason;
   if(at<proof.validFrom||at>=proof.expiresAt||round.signer!==signer||approval.scopeSha256!==currentApproval.scopeSha256||
      proof.maxMicros>currentApproval.maxMicros)return 'no_ceiling';
   if(get(clientKey)||get(inputKey)||get('attempt:'+call.serverId))return 'duplicate';
   const {batch,left}=allocation(round,current),cost=proof.maxMicros;
   if(cost>left)return 'limit';
   const walletEvidenceId=walletApproval(meter,context,proof);
   if(!walletEvidenceId)return 'wallet_policy';
   const labels={...call.labels,...meter.placeLabels(session.id)};
   if(meter.mode()==='off')return 'metering';
   const authorizedAt=now();
   if(!call.valid()||authorizedAt>=session.expiry)return 'scope';
   if(stopped(round,current,authorizedAt))return 'outside_window';
   if(authorizedAt<proof.validFrom||authorizedAt>=Math.min(proof.expiresAt,currentApproval.expiresAt))return 'no_ceiling';
   const walletError=coverChat(call.serverId,current,cost,labels);
   if(walletError)return walletError;
   for(const level of [round,batch])level.used+=cost;
   save(round);
   put('attempt:'+call.serverId,{serverId:call.serverId,source:source(session),roundId:grant.roundId,batchId:grant.batchId,
    state:'unsettled',requestSha256,maxMicros:cost,used:cost,proof,authorizedAt,account:session.id,walletEvidenceId});
   put(clientKey,{serverId:call.serverId});put(inputKey,{serverId:call.serverId});
   return null;
  });
 }
 // A supplier feed is provisional. Only a signed, irrevocable final may reduce protection.
 function reconcile(row,micros,proof,conflict=false){
  const round=roundOf(row),{batch}=allocation(round,row);
  const disputed=conflict||row.state==='disputed'||micros>row.maxMicros||row.finalMicros!==undefined&&micros!==row.finalMicros||
   proof&&(!id(row.walletEvidenceId)||!settleChat(row,micros));
  let next=row.used;
  if(disputed){
   row.state='disputed';round.stopped='disputed';
   next=Math.max(row.used,row.maxMicros,micros);
   const entry={micros,final:!!proof,conflict,evidenceId:proof?.evidenceId??null,signature:proof?.signature};
   put('dispute:'+row.serverId+':'+hash(JSON.stringify(entry)),entry);
  }else if(proof){
   row.state='final';row.finalMicros=micros;row.finalEvidenceId=proof.evidenceId;row.finalSignature=proof.signature;next=micros;
  }
  row.observedMicros=micros;
  for(const level of [round,batch]){
   const total=BigInt(level.used)+BigInt(next)-BigInt(row.used);
   level.used=total>BigInt(Number.MAX_SAFE_INTEGER)?total.toString():Number(total);
  }
  row.used=next;save(round);put('attempt:'+row.serverId,row);
  return row.state;
 }
 function settle(serverId,proof){
  check(validatedModelClientId(serverId)&&amount(proof?.micros));
  return atomic(()=>{
   const row=get('attempt:'+serverId);check(row);
   const key=createPublicKey({key:Buffer.from(roundOf(row).signer,'base64url'),type:'spki',format:'der'});
   check(verified(key,'final',proof,row.requestSha256));
   return reconcile(row,proof.micros,proof);
  });
 }
 function link(serverId,upstreamId){
  if(typeof upstreamId!=='string'||!UPSTREAM_REQUEST_ID.test(upstreamId)||!get('attempt:'+serverId))return;
  const key='upstream:'+hash(upstreamId);
  atomic(()=>{
   const prior=get(key);
   if(!prior){put(key,{serverId});return;}
   if(prior.serverId!==serverId)for(const index of [serverId,prior.serverId]){
    const row=get('attempt:'+index);reconcile(row,row.used,null,true);
   }
  });
 }
 function observe(upstreamId,micros){
  if(!amount(micros)||typeof upstreamId!=='string')return;
  const ref=get('upstream:'+hash(upstreamId));
  if(ref)atomic(()=>reconcile(get('attempt:'+ref.serverId),micros));
 }
 return {
  openRound,confirmHistory,bind,stop,settle,link,observe,
  forRelay(authority,meter){
   return {
    select:bind,
    managed:session=>!!grantOf(session),
    prepare:(session,input,target)=>prepare(session,input,target,authority,meter),
    status:(session,clientId,currentTarget)=>status(session,clientId,authority,meter,currentTarget),
    reserve(session,call){
     try{return reserve(session,call,authority,meter);}catch(error){return 'unavailable';}
    },
   };
  },
 };
}
