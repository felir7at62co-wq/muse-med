/**
 * 冻住的额度 (owner 12-17, 照 a): generations whose outcome is unknown keep their quote frozen until 剧变's answer or an
 * administrator settles it. The list shows each frozen hold, whether the gateway still asks 剧变 about it (自动查, 已停查 after
 * seven days, 只能手工 for MediaKit and pictures) and its latest evidence; one hold's page shows all its evidence before the
 * administrator asks again, charges the quote or gives the hold back. Every value passes through `escape`.
 */
import {escape,yuan,time,pill} from '../html.mjs';

const fen=value=>value===null||value===undefined?'—':yuan(value/100);
const link=(href,label,style='')=>`<a class="btn${style?' '+style:''}" href="${escape(href)}">${label}</a>`;
const note=text=>text?`<p class="notice" role="alert">${escape(text)}</p>`:'';
const kv=(label,value)=>`<div><dt>${escape(label)}</dt><dd>${value}</dd></div>`;
const KINDS={video:'视频',image:'图片',upscale:'转高清',erase:'去字幕'};
const ERRORS={not_found:'剧变说没有这个任务（404）',timeout:'剧变没回（超时）',network:'连不上剧变',rate_limited:'剧变让稍后再查（429）',
 bad_response:'剧变回的不是这个任务，或回得不对',server_error:'剧变出错',aborted:'网关停机，没查完'};
const STATES={succeeded:'任务成功',output_unavailable:'任务成功，但成片取不到',failed:'任务失败',queued:'还在排队',running:'还在生成'};
const KEPT={queued:'还没做完',running:'还没做完',unconfirmed:'剧变的状态还没确认',failed_with_tokens:'失败了但剧变记了用量，不猜',unpriced:'算不出价'};
const OUTCOMES={charged:'已扣',released:'已退回',kept:'继续冻着',settled_elsewhere:'别处已结清'};
const DONE={charge:'已按报价扣费',release:'已退回冻结的额度',check:'已重新去剧变查了一次，结果见下方第一条证据'};
const safeUrl=value=>typeof value==='string'&&/^https?:\/\//i.test(value)?value:null;

/** What 剧变 was asked and how it answered, in one sentence. */
export function replyText(reply){
 if(!reply||typeof reply!=='object')return '—';
 if(reply.asked==='none'){
  if(reply.why==='manual')return `管理员手工${reply.action==='charge'?'按报价扣':'退回'}（看过证据 #${Number(reply.evidence_id)||'无'}）`;
  return reply.why==='request_not_in_log'?'没有剧变任务号；剧变的调用日志里还没找到这个请求号对应的任务，没去查':'没有剧变任务号，也没有请求号，没法去查';
 }
 if(reply.error){
  const kind=String(reply.error.kind??'');
  return (ERRORS[kind]??`剧变出错（${kind}）`)+(reply.error.status&&!/\d{3}/.test(ERRORS[kind]??'')?`，HTTP ${reply.error.status}`:'')+(reply.error.retry_after_seconds?`，${reply.error.retry_after_seconds} 秒后再查`:'');
 }
 const answer=reply.answer??{};
 const parts=[STATES[answer.state]??`状态 ${answer.state}`];
 if(answer.unconfirmed)parts.push('未确认');
 if(Number.isSafeInteger(answer.tokens))parts.push(`用量 ${answer.tokens} token`);
 if(answer.error_code)parts.push(`错误码 ${answer.error_code}`);
 if(Number.isFinite(answer.duration_sec))parts.push(`${answer.duration_sec} 秒`);
 return parts.join('，')+(reply.kept_because?`；不结清：${KEPT[reply.kept_because]??reply.kept_because}`:'');
}

const outcomeText=check=>check.outcome==='charged'?`${OUTCOMES.charged} ${fen(check.fen)}`:OUTCOMES[check.outcome]??check.outcome;
const whoText=check=>check.source==='admin'?`管理员 ${check.actor_name??check.actor??''}`:'网关自动';

function autoPill(item){
 if(item.auto==='stopped')return pill('warn','已停查');
 if(item.auto==='manual_only')return pill('off','只能手工');
 if(item.auto==='off')return pill('off','自动核对已关');
 return pill('run','自动查')+(item.next_check_at?`<span class="note"> 下次 ${escape(time(item.next_check_at))}</span>`:'');
}

/**
 * The list of frozen holds and the ones settled from evidence lately.
 * @param {{base:string, data:{frozen:object[], settled:object[], rules:object}|null, notice?:string|null, done?:string|null}} input Console base path, the gateway's answer, a refusal and the move just made.
 * @returns {string} Page body.
 */
export function holdsBody({base,data,notice=null,done=null}){
 const head=`<div class="head"><h1>冻住的额度</h1><span class="sp"></span>${link(base+'/quota','返回额度管理')}</div>`;
 if(!data)return `<section class="quota-page">${head}${note(notice??'额度服务没有回答，请稍后再试')}</section>`;
 const {frozen,settled,rules}=data;
 const rulesText=`生成结果不明时，报价一直冻着。${rules.auto?`网关每 ${rules.every_minutes} 分钟去剧变查一批（每批最多 ${rules.per_pass} 单，每单最多 ${rules.again_minutes} 分钟查一次），剧变说成功就按用量扣、说失败且没记用量就退回，别的情况继续冻着`:'自动核对现在关着，只能在这里手工处理'}；冻满 ${rules.stop_after_days} 天停止自动查，留给管理员。MediaKit 转高清、去字幕和图片只能手工处理。`;
 const rows=frozen.map(item=>{
  const last=item.checks[0];
  return `<tr><td><b>${escape(item.account_name??item.account)}</b><br><span class="note">${escape(item.job)}</span></td>
<td>${escape(KINDS[item.kind]??item.kind)} · ${escape(item.model)}</td><td>${fen(item.held_fen)}</td><td>${escape(time(item.created_at))}</td>
<td>${autoPill(item)}</td><td>${last?`${escape(time(last.at))} · ${escape(outcomeText(last))}<br><span class="note">${escape(replyText(last.reply))}</span>`:'<span class="note">还没查过</span>'}</td>
<td>${link(base+'/quota/holds/'+item.job,'看证据','sm')}</td></tr>`;
 }).join('');
 const table=frozen.length?`<table class="quota-table"><thead><tr>${['人员 / 生成单号','生成','冻结','冻住时间','自动核对','最近一次核对','操作'].map(label=>`<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>`
  :'<p class="note">现在没有冻住的额度。</p>';
 const settledRows=settled.map(check=>`<tr><td>${escape(time(check.at))}</td><td>${escape(check.account_name??check.account)}</td><td>${escape(check.job)}</td><td>${escape(outcomeText(check))}</td><td>${escape(whoText(check))}</td><td>${escape(replyText(check.reply))}${safeUrl(check.video_url)?'<br><span class="note">剧变回了成片地址（见证据）</span>':''}</td></tr>`).join('');
 const settledTable=settled.length?`<h2>最近 30 天结清的</h2><table class="quota-table"><thead><tr>${['时间','人员','生成单号','结果','谁','剧变怎么回的'].map(label=>`<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${settledRows}</tbody></table>`:'';
 const paused=rules.paused_until?`<p class="notice" role="status">剧变让稍后再查，自动核对 ${escape(time(rules.paused_until))} 后继续。</p>`:'';
 return `<section class="quota-page">${head}<p class="note">${escape(rulesText)}</p>${paused}${note(notice)}${done?`<p class="notice quota-success" role="status">${escape(DONE[done]??done)}</p>`:''}
<h2>冻着的 ${frozen.length} 单</h2>${table}${settledTable}</section>`;
}

/**
 * One frozen hold with all its evidence and the administrator's three actions.
 * @param {{base:string, csrf:string, item:object|null, notice?:string|null, done?:string|null}} input Console base path, form token, the hold as the list shows it (null when it is not frozen any more), a refusal and the move just made.
 * @returns {string} Page body.
 */
export function holdBody({base,csrf,item,notice=null,done=null}){
 const head=`<div class="head"><h1>冻住的额度 · 证据</h1><span class="sp"></span>${link(base+'/quota/holds','返回列表')}</div>`;
 const doneText=done?`<p class="notice quota-success" role="status">${escape(DONE[done]??done)}</p>`:'';
 if(!item)return `<section class="quota-page">${head}${doneText}${note(notice??'这单已经不冻着了（已结清或不存在），请回列表看。')}</section>`;
 const facts=`<dl class="quota-kv">${[
  ['人员',escape(item.account_name??item.account)],['生成单号',escape(item.job)],['生成',`${escape(KINDS[item.kind]??item.kind)} · ${escape(item.model)}`],
  ['报价',fen(item.quote_fen)],['冻结',fen(item.held_fen)],['冻住时间',escape(time(item.created_at))],['自动核对',autoPill(item)],
  ['原请求号',escape(item.request_id)],['剧变请求号',escape(item.upstream_request_id??'—')],['剧变任务号',escape(item.task_id??'—')],
  ['出错说明',escape(item.error_text??'—')],['生成记录',escape(item.cost_basis??'—')],
 ].map(([label,value])=>kv(label,value)).join('')}</dl>`;
 const evidence=item.checks.length?`<table class="quota-table"><thead><tr>${['#','时间','谁','问的','剧变怎么回的','结果'].map(label=>`<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${item.checks.map(check=>{
  const url=safeUrl(check.video_url);
  return `<tr><td>${check.id}</td><td>${escape(time(check.at))}</td><td>${escape(whoText(check))}</td><td>${escape(check.task_id?'任务 '+check.task_id:'没问')}</td>
<td>${escape(replyText(check.reply))}${url?`<br>成片地址 <a href="${escape(url)}" target="_blank" rel="noreferrer noopener">${escape(url.length>80?url.slice(0,80)+'…':url)}</a><span class="note">（剧变的链接大约 24 小时内有效）</span>`:''}
<details><summary class="note">剧变原样回的</summary><pre>${escape(JSON.stringify(check.reply,null,1))}</pre></details></td><td>${escape(outcomeText(check))}</td></tr>`;
 }).join('')}</tbody></table>`:'<p class="note">还没查过。</p>';
 const hidden=`<input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="job" value="${escape(item.job)}">`;
 const recheck=item.auto==='manual_only'?'<p class="note">这单不是剧变的视频，不能去剧变查，只能手工处理。</p>'
  :`<form method="post" action="${escape(base+'/quota/holds/check')}">${hidden}<button class="btn" type="submit">再查一次剧变</button></form>`;
 const resolve=action=>`<form method="post" action="${escape(base+'/quota/holds/resolve')}">${hidden}<input type="hidden" name="evidence_id" value="${Number(item.evidence_id)}"><input type="hidden" name="action" value="${action}">
<button class="btn${action==='charge'?' dark':''}" type="submit">${action==='charge'?`按报价扣 ${fen(item.quote_fen)}`:`退回 ${fen(item.held_fen)}`}</button></form>`;
 const actions=`<div class="quota-row-actions" style="justify-content:flex-start;gap:8px">${recheck}${Number.isSafeInteger(item.quote_fen)?resolve('charge'):''}${resolve('release')}</div>
<p class="note">扣和退只按上面看到的证据办：这期间要是有了新的核对结果，会要求刷新再看。扣或退之后这单在生成记录里写一句，人员流水里这笔记账写明是哪条证据。</p>`;
 return `<section class="quota-page">${head}${doneText}${note(notice)}${facts}<h2>证据（最近 5 条，最新在上）</h2>${evidence}<h2>处理</h2>${actions}</section>`;
}
