/** Media service capacity, recent tasks and an individual task in the shared service status page. */
import {escape,number,pill,time} from '../html.mjs';

const STYLE=`.service-panel{display:flex;flex-direction:column;gap:12px;padding:14px 16px}
.service-panel h2,.service-list-head h2{margin:0;font-size:15px;line-height:22px;font-weight:500}
.service-summary,.service-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.service-sample{margin-left:auto}
.service-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,92px),1fr));gap:12px;margin:0;padding-top:12px;border-top:.5px solid var(--line)}
.service-facts dt{color:var(--ink2);font-size:12px;margin-bottom:4px}
.service-facts dd{margin:0;font-weight:500;font-variant-numeric:tabular-nums}
.service-list-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:8px}
.service-list-title{display:flex;align-items:baseline;flex-wrap:wrap;gap:8px}
.service-search{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:0;max-width:100%}
.service-search input{flex:1;min-width:0;width:240px;height:34px;padding:0 10px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.service-task-row{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr) minmax(0,1fr);gap:8px 16px;align-items:center;padding:10px 16px;border-top:.5px solid var(--line)}
.service-task-row:first-child{border-top:0}
.service-task-key{display:flex;flex-direction:column;gap:3px;min-width:0}
.service-task-id{overflow-wrap:anywhere}
.service-task-message{padding:14px 16px}
.service-actions .btn{white-space:normal;text-align:center}
@media (max-width:520px){.service-task-row{grid-template-columns:minmax(0,1fr) auto}.service-task-key{grid-column:1/-1}.service-sample{margin-left:0}.service-search{width:100%}.service-search label{flex-basis:100%}}
@media (pointer:coarse){.service-search input{font-size:16px}}`;

const CAPACITY_STATES={available:['ok','有空位'],full:['warn','名额已满'],unconfirmed:['warn','空位待确认']};
const JOB_STATES={queued:['warn','排队中'],running:['run','进行中'],done:['ok','已完成'],failed:['bad','失败'],canceled:['off','已取消'],uncertain:['warn','结果未知']};
const KIND_LABELS={erase:'去字幕',upscale:'转高清'};

const metric=value=>Number.isFinite(value)?number(value):'未知';
const shownTime=value=>value&&Number.isFinite(Date.parse(value))?time(value):'未知';
const progressOf=task=>Number.isFinite(task.progress)?new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:1}).format(task.progress):'未知';
const jobStatus=task=>pill(...(JOB_STATES[task.state]??['off','未知']));
const taskLink=(url,id)=>url+'?'+new URLSearchParams({job:id});

function facts(items){
 return `<dl class="service-facts">${items.map(([label,value])=>`<div><dt>${escape(label)}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>`;
}

function retryMessage(read,{original=false}={}){
 if(read.error?.code!=='rate_limited')return null;
 const seconds=read.error.retryAfter,action=original?'按原号再查':'刷新再查';
 if(seconds===0)return `查询太频繁，可立即${action}`;
 return Number.isSafeInteger(seconds)&&seconds>0?`查询太频繁，请在 ${number(seconds)} 秒后${action}`:`查询太频繁，请稍后${action}`;
}

function capacityPanel(read){
 if(read.status!=='ready'){
  const limited=retryMessage(read);
  const message=limited?'共享容量'+limited+'；仍可查看我的任务':read.status==='not_connected'?'共享容量尚未接入，仍可查看我的任务':'暂时查不到共享容量，仍可查看我的任务';
  return `<p class="note" role="status">${escape(message)}</p>`;
 }
 const capacity=read.value;
 const status=CAPACITY_STATES[capacity?.state]??['off','未知'];
 const items=[['当前空位',capacity?.available],['总名额',capacity?.limit],['已占用',capacity?.occupied],['火山已确认',capacity?.confirmed],['排队中',capacity?.waiting],['其中我的任务',capacity?.own_waiting]]
  .filter(([,value])=>Number.isFinite(value)).map(([label,value])=>[label,metric(value)]);
 return `<section class="card service-panel" aria-labelledby="media-capacity-heading">
<div class="service-summary"><h2 id="media-capacity-heading">去字幕与转高清</h2>${pill(...status)}${capacity?.sampled_at?`<span class="note service-sample">查询时间 ${escape(shownTime(capacity.sampled_at))}</span>`:''}</div>
<p class="note">Muse 的火山服务共用以下名额</p>
${items.length?facts(items):'<p class="note">容量数值尚未读到</p>'}
${capacity?.state==='unconfirmed'?'<p class="note">部分占用正在等火山确认</p>':''}
<p class="note">本人任务的状态和进度来自网关回执，不能据此判断火山是否有空位</p>
</section>`;
}

function taskActivity(task){
 if(task.state==='queued')return `前方等待 ${metric(task.media_queue.earlier_waiting)}`;
 if(task.state==='running')return `进度 ${progressOf(task)}`;
 if(task.state==='done')return task.outputs.length?`${metric(task.outputs.length)} 个成片`:'暂无可打开的成片';
 return '';
}

function taskList(url,read){
 if(read.status==='not_connected')return '<div class="card service-task-message note" role="status">任务查询尚未接入</div>';
 if(read.status!=='ready')return `<div class="card service-task-message note" role="status">${escape(retryMessage(read)??'暂时读不到任务，请刷新重试')}</div>`;
 const recent=read.value;
 if(recent.length===0)return '<div class="card service-task-message note">没有去字幕或转高清任务</div>';
 const rows=recent.map(task=>`<div class="service-task-row" role="listitem">
<div class="service-task-key"><a class="t" href="${escape(taskLink(url,task.job_id))}">${escape(KIND_LABELS[task.kind])}<span class="mono service-task-id"> ${escape(task.job_id)}</span></a><span class="note tm">${escape(shownTime(task.started_at))}</span></div>
<div>${jobStatus(task)}</div><span class="note">${escape(taskActivity(task))}</span>
</div>`).join('');
 return `<div class="card" role="list" aria-label="最近的媒体任务">${rows}</div>`;
}

function taskDetails(url,lookup){
 const messages={not_found:'没有找到你可查看的媒体任务',not_connected:'任务查询尚未接入',unavailable:'暂时读不到任务，请刷新重试',invalid:'任务编号格式不对，请检查提交回执'};
 if(!lookup.task)return `<div class="card service-task-message note" role="status">${escape(retryMessage(lookup,{original:true})??messages[lookup.status]??'任务状态未知')}</div>`;
 const task=lookup.task,queue=task.media_queue;
 const accepted=queue.provider_accepted===true?'已受理':queue.provider_accepted===false?'未受理':'未知';
 const items=[['火山受理',accepted],['任务记录时间',shownTime(task.started_at)]];
 if(task.state==='queued')items.push(['前方等待',metric(queue.earlier_waiting)]);
 if(task.state==='queued'||task.state==='running'||Number.isFinite(task.progress))items.push(['进度',progressOf(task)]);
 if(task.finished_at)items.push(['结束时间',shownTime(task.finished_at)]);
 const outputs=task.state==='done'?task.outputs.map(({ref},index)=>{
  const href=url+'/result?'+new URLSearchParams({ref});
  const label=task.outputs.length===1?'打开成片':`打开成片 ${index+1}`;
  return `<a class="btn" href="${escape(href)}" target="_blank" rel="noopener">${escape(label)}</a>`;
 }).join(''):'';
 return `<div class="card service-panel">
<div class="service-summary"><h2>${escape(KIND_LABELS[task.kind])}</h2>${jobStatus(task)}<span class="mono service-task-id">${escape(task.job_id)}</span></div>
${facts(items)}
${task.state==='queued'?'<p class="note">账号和处理类型的名额会影响先后顺序</p>':''}
${task.error?.reason?`<p class="note">${escape(task.error.reason)}</p>`:''}
${outputs?`<div class="service-actions">${outputs}</div>`:task.state==='done'?'<p class="note">暂无可打开的成片</p>':''}
</div>`;
}

/**
 * Render the shared service status as a signed-in viewer's console page.
 * @param {{base:string,data:object}} input Console base path and the service status answer for this viewer.
 * @returns {string} Page body HTML with the task lookup, capacity and recent tasks or selected task.
 */
export function serviceStatusBody({base,data}){
 const url=base+'/service-status',{capacity,recent,lookup}=data.media;
 const reload=lookup?taskLink(url,lookup.id):url;
 return `<style>${STYLE}</style><div class="head"><h1>服务状态</h1><span class="sp"></span><a class="btn" href="${escape(reload)}">刷新</a></div>
<p><a class="t" href="${escape(base+'/records')}">返回生成记录</a></p>
<section aria-labelledby="media-tasks-heading">
<div class="service-list-head"><div class="service-list-title"><h2 id="media-tasks-heading">${lookup?'任务详情':'我的任务'}</h2>${lookup?'':'<span class="note">近 7 天 · 最多 12 笔</span>'}</div>
<form class="service-search" method="get" action="${escape(url)}"><label for="media-job">任务编号</label><input id="media-job" name="job" type="text" value="${escape(lookup?.id??'')}" maxlength="64" autocomplete="off" autocapitalize="off" spellcheck="false" required><button class="btn" type="submit">查询</button></form></div>
${lookup?taskDetails(url,lookup):taskList(url,recent)}
${lookup?`<p><a class="t" href="${escape(url)}">返回我的任务</a></p>`:''}
</section>
${capacityPanel(capacity)}`;
}
