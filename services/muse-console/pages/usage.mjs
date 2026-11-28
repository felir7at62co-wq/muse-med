/**
 * Usage pages (overview and one person) and the quota page. Bodies only; the shell comes from `layout` in html.mjs.
 * Chat is not charged and has no limit (owner 11-28): it is shown in tokens. Money and quota are paid generation only
 * (images; video, upscale and erase), in fen. Language, image and video keep fixed colours on every page.
 */
import {escape,number,yuan,time,day,percent,tint,initial,seg,tokenText} from '../html.mjs';

/** Series colours: language, image, video. */
// Mockup colours, kept apart from the amber of 「快用完」: language olive, image teal, video blue; light and dark come from the theme.
export const KINDS=[{id:'language',label:'语言',color:'var(--k-language)'},{id:'image',label:'图片',color:'var(--k-image)'},{id:'video',label:'视频',color:'var(--k-video)'}];

/** Classes these bodies add to the console stylesheet. */
export const USAGE_CSS=`.stk{display:flex;flex-direction:column-reverse;gap:2px;width:72%;max-width:22px;border-radius:4px 4px 0 0;overflow:hidden}.stk i{display:block;width:100%}
.sw{display:inline-block;width:10px;height:10px;border-radius:3px;flex:none}.leg{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--ink2);white-space:nowrap}
.kbar{display:flex;gap:2px;height:6px;border-radius:999px;background:var(--hover);overflow:hidden}.kbar i{display:block;height:100%}
a.line,a.who{text-decoration:none;color:inherit}
.two-col{display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:16px}
.meter{display:block;height:6px;border-radius:999px;background:var(--hover);overflow:hidden}.meter i{display:block;height:100%;border-radius:999px;background:var(--green)}.meter i.warn{background:var(--amber)}.meter i.bad{background:var(--danger)}
.qrow{grid-template-columns:minmax(160px,1.3fr) 100px 100px minmax(120px,1fr) 96px minmax(170px,1.2fr);min-width:820px}
.qform{display:flex;gap:6px;align-items:center;justify-content:flex-end}.qform input{width:92px;height:30px;padding:0 8px;border-radius:8px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;text-align:right}
.qform .btn{height:30px;padding:0 10px}.state{display:inline-flex;align-items:center;gap:6px;font-size:12px;white-space:nowrap}.state.warn{color:var(--amber)}.state.bad{color:var(--danger)}.state.ok{color:var(--ink2)}
.qf{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:12px 16px}.qf select,.qf input{height:32px;padding:0 8px;border-radius:8px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.log{display:grid;grid-template-columns:110px minmax(0,1fr) minmax(120px,auto);gap:14px;padding:10px 16px;border-top:.5px solid var(--line);font-size:13px}`;

const fen=value=>value===null||value===undefined?'—':yuan(value/100);
const atLeast=(value,unpriced)=>(unpriced?'至少 ':'')+fen(value);
const STEP_STATE={100:['bad','已停'],95:['warn','快用完'],80:['warn','到 80%'],0:['ok','正常']};

// Bars per day for the given kinds; `key` picks each kind's value in a series item and `format` writes values.
function stackedChart(series,{kinds,key=kind=>kind.id,format}){
 const value=(item,kind)=>item[key(kind)]??0;
 const max=Math.max(...series.map(item=>kinds.reduce((sum,kind)=>sum+value(item,kind),0)),0);
 const top=max>0?(()=>{const step=10**Math.floor(Math.log10(max));return Math.ceil(max/step)*step;})():100;
 const n=series.length;
 const bars=series.map(item=>{
  const total=kinds.reduce((sum,kind)=>sum+value(item,kind),0);
  const label=day(item.dayStart)+' '+format(total)+(kinds.length>1?' · '+kinds.map(kind=>kind.label+' '+format(value(item,kind))).join(' · '):'');
  const parts=kinds.filter(kind=>value(item,kind)>0).map(kind=>`<i style="background:${kind.color};flex:${value(item,kind)} 1 0"></i>`).join('');
  return `<span class="col" title="${escape(label)}" role="img" aria-label="${escape(label)}"><span class="stk" style="height:${(total/top*100).toFixed(1)}%">${parts}</span></span>`;
 }).join('');
 const xs=series.map((item,index)=>`<span>${index%7===0||index===n-1?escape(day(item.dayStart)):''}</span>`).join('');
 return `<div class="plot"><div class="yax" aria-hidden="true"><span style="bottom:0%">${escape(format(0).replace(/\.00$/,''))}</span><span style="bottom:50%">${escape(format(top/2).replace(/\.00$/,''))}</span><span style="bottom:100%">${escape(format(top).replace(/\.00$/,''))}</span></div>
<div class="area"><span class="grid base" style="bottom:0%"></span><span class="grid" style="bottom:50%"></span><span class="grid" style="bottom:100%"></span><div class="bars">${bars}</div></div></div>
<div class="xax" aria-hidden="true">${xs}</div>`;
}
const MEDIA=KINDS.slice(1),CHAT=KINDS[0];
// The two day charts: paid generation in money, chat in tokens; each only when its kinds are shown.
function dayCharts(series,showKinds,{title}){
 const media=MEDIA.filter(kind=>showKinds.includes(kind.id)),chat=showKinds.includes('language');
 return (media.length?`<div class="card chart"><div class="bh" style="padding:0 0 4px"><b>${title}生成花费</b><span class="sp"></span>${legend(media.map(kind=>kind.id))}</div>${stackedChart(series,{kinds:media,format:fen})}</div>`:'')
  +(chat?`<div class="card chart"><div class="bh" style="padding:0 0 4px"><b>${title}聊天 tokens</b><span class="sp"></span>${legend(['language'])}</div>${stackedChart(series,{kinds:[CHAT],key:()=>'tokens',format:value=>value?tokenText(value):'0'})}</div>`:'');
}
const cacheShare=tokens=>tokens.input?' · 缓存 '+percent(tokens.cacheRead,tokens.input):'';

const legend=showKinds=>KINDS.filter(kind=>showKinds.includes(kind.id)).map(kind=>`<span class="leg"><span class="sw" style="background:${kind.color}"></span>${kind.label}</span>`).join('');
const splitBar=(split,lead)=>`<span class="kbar">${MEDIA.map(kind=>split[kind.id]>0?`<i style="background:${kind.color};width:${lead?(100*split[kind.id]/lead).toFixed(1):0}%"></i>`:'').join('')}</span>`;
const tokenBar=(tokens,lead)=>`<span class="kbar"><i style="background:${CHAT.color};width:${lead?(100*tokens/lead).toFixed(1):0}%"></i></span>`;

/**
 * The usage overview: totals by kind, spend per day, ranking by person and by model.
 * @param {{base:string,range:string,ranges:object[],kind:string,totals:object,series:object[],people:object[],models:object[],mediaConnected:boolean,coverage:string|null,exportedAt:number|null,personHref:(id:string)=>string}} data Prepared figures: chat in tokens, paid generation in fen.
 * @returns {string} Page body.
 */
export function usageBody({base,range,ranges,kind,totals,series,people,models,mediaConnected,coverage,exportedAt,personHref}){
 const link=changes=>base+'/usage?'+new URLSearchParams({range,kind,...changes});
 const showKinds=kind==='all'?KINDS.map(item=>item.id):[kind];
 const media=value=>mediaConnected?value:'还没接上';
 const stat=(item,value,sub)=>`<div class="stat"><span class="sl"><span class="sw" style="background:${item.color}"></span>${item.label}</span><span class="sv">${value}</span><span class="sl">${sub}</span></div>`;
 const byTokens=kind==='language',lead=byTokens?people[0]?.tokens||0:people[0]?.totalFen||0;
 const personLines=people.slice(0,30).map(item=>`<a class="line" href="${escape(personHref(item.account))}"><span class="av" style="background:${tint(item.account)}" aria-hidden="true">${escape(initial(item.name))}</span>
<span class="rbody"><span class="rline"><b>${escape(item.name)}</b><span>${escape(item.department)}</span></span>${byTokens?tokenBar(item.tokens,lead):splitBar(item.split,lead)}</span>
<span class="rnum"><b>${byTokens?escape(tokenText(item.tokens)):atLeast(item.totalFen,item.unpriced)}</b><span>${byTokens?number(item.calls)+' 次':escape(tokenText(item.tokens))+' tokens'}</span></span></a>`);
 const fenLead=Math.max(0,...models.map(item=>item.fen??0)),tokenLead=Math.max(0,...models.map(item=>item.tokens??0));
 const modelLines=models.slice(0,30).map(item=>{const k=KINDS.find(entry=>entry.id===item.kind)??CHAT,chat=item.kind==='language';return `<div class="line"><span class="leg" style="width:52px"><span class="sw" style="background:${k.color}"></span>${k.label}</span>
<span class="rbody"><span class="rline"><b class="mono" style="color:var(--ink)">${escape(item.model)}</b><span>${escape(item.provider)}${item.unpriced?' · 未定价':''}</span></span><span class="kbar"><i style="background:${k.color};width:${chat?(tokenLead?(100*item.tokens/tokenLead).toFixed(1):0):(fenLead?(100*item.fen/fenLead).toFixed(1):0)}%"></i></span></span>
<span class="rnum"><b>${chat?escape(tokenText(item.tokens)):item.unpriced&&!item.fen?'—':fen(item.fen)}</b><span>${number(item.count)} ${escape(item.unit)}</span></span></div>`;});
 return `<div class="head"><h1>用量</h1><span class="sp"></span>${seg(ranges.map(item=>({label:item.label,on:item.id===range,href:link({range:item.id})})),'时间')}
${seg([{id:'all',label:'全部'},...KINDS].map(item=>({label:item.label,on:item.id===kind,href:link({kind:item.id})})),'模型种类')}</div>
<div class="stats"><div class="stat"><span class="sl">生成花费</span><span class="sv big">${media(atLeast(totals.totalFen,totals.unpriced))}</span>${coverage?`<span class="sl">${escape(coverage)}</span>`:''}</div>
${stat(CHAT,escape(tokenText(totals.tokens.input+totals.tokens.output))+' <small class="sl">tokens</small>',number(totals.chatCalls)+' 次'+cacheShare(totals.tokens))}${stat(KINDS[1],media(fen(totals.imageFen)),mediaConnected?number(totals.images)+' 张':'')}${stat(KINDS[2],media(fen(totals.videoFen)),mediaConnected?number(totals.videos)+' 条':'')}</div>
${dayCharts(series,showKinds,{title:'每天'})}
<div class="two-col"><div class="card"><div class="bh"><b>按人</b></div><div class="rows">${personLines.length?personLines.join(''):'<p class="note" style="padding:10px 8px">没有记录</p>'}</div></div>
<div class="card"><div class="bh"><b>按模型</b></div><div class="rows">${modelLines.length?modelLines.join(''):'<p class="note" style="padding:10px 8px">没有记录</p>'}</div></div></div>
<p class="note">${escape(time(exportedAt))}</p>`;
}

/**
 * One person's usage: totals by kind, quota, spend per day, models and a link to their records.
 * @param {{base:string,person:object,range:string,ranges:object[],totals:object,quota:object|null,series:object[],models:object[],mediaConnected:boolean,recordsHref:string,backHref:string|null}} data Prepared figures: chat in tokens, paid generation and quota in fen.
 * @returns {string} Page body.
 */
export function personBody({base,person,range,ranges,totals,quota,series,models,mediaConnected,recordsHref,backHref}){
 const link=changes=>base+'/usage/person?'+new URLSearchParams({id:person.id,range,...changes});
 const ratio=quota?Math.min(1,quota.usedFen/Math.max(quota.quotaFen,1)):0;
 const [state,label]=STEP_STATE[quota?.step??0];
 const quotaStat=quota?`<div class="stat"><span class="sl">本月生成额度</span><span class="sv">${fen(quota.quotaFen)}</span><span class="meter" role="img" aria-label="已用 ${percent(quota.usedFen,quota.quotaFen)}"><i class="${state==='ok'?'':state}" style="width:${(ratio*100).toFixed(1)}%"></i></span><span class="state ${state}">${escape(label)} · 已用 ${atLeast(quota.usedFen,quota.unpriced)}</span></div>`
  :`<div class="stat"><span class="sl">本月生成额度</span><span class="sv">不限</span></div>`;
 const lines=models.map(item=>{const k=KINDS.find(entry=>entry.id===item.kind)??CHAT,chat=item.kind==='language';return `<div class="row" style="grid-template-columns:52px minmax(0,1fr) 100px 100px"><span class="leg"><span class="sw" style="background:${k.color}"></span>${k.label}</span><span class="mono" style="color:var(--ink)">${escape(item.model)}</span><span class="num off">${number(item.count)} ${escape(item.unit)}</span><span class="num">${chat?escape(tokenText(item.tokens)):item.unpriced&&!item.fen?'未定价':fen(item.fen)}</span></div>`;});
 return `${backHref?`<a class="note" href="${escape(backHref)}">← 用量</a>`:''}
<div class="head"><span class="av" style="background:${tint(person.id)};width:36px;height:36px" aria-hidden="true">${escape(initial(person.name))}</span><h1>${escape(person.name)}</h1>${person.department?`<span class="tag">${escape(person.department)}</span>`:''}<span class="sp"></span>
${seg(ranges.map(item=>({label:item.label,on:item.id===range,href:link({range:item.id})})),'时间')}</div>
<div class="stats">${quotaStat}
<div class="stat"><span class="sl"><span class="sw" style="background:${CHAT.color}"></span>语言</span><span class="sv">${escape(tokenText(totals.tokens.input+totals.tokens.output))} <small class="sl">tokens</small></span><span class="sl">${number(totals.chatCalls)} 次${cacheShare(totals.tokens)}</span></div>
<div class="stat"><span class="sl"><span class="sw" style="background:${KINDS[1].color}"></span>图片</span><span class="sv">${mediaConnected?fen(totals.imageFen):'还没接上'}</span>${mediaConnected?`<span class="sl">${number(totals.images)} 张</span>`:''}</div>
<div class="stat"><span class="sl"><span class="sw" style="background:${KINDS[2].color}"></span>视频</span><span class="sv">${mediaConnected?fen(totals.videoFen):'还没接上'}</span>${mediaConnected?`<span class="sl">${number(totals.videos)} 条</span>`:''}</div></div>
${dayCharts(series,KINDS.map(kind=>kind.id),{title:'每天'})}
<div class="card"><div class="bh"><b>用了哪些模型</b><span class="sp"></span><a class="btn" href="${escape(recordsHref)}">生成记录</a></div><div class="tw">${lines.length?lines.join(''):'<p class="note" style="padding:10px 16px">没有记录</p>'}</div></div>`;
}

const hidden=csrf=>`<input type="hidden" name="csrf" value="${escape(csrf)}">`;
const yuanInput=fenValue=>fenValue===null||fenValue===undefined?'':String(fenValue/100);

/**
 * The quota page: who is stopped or close, every person's quota with a form, department defaults, leads, reminders and
 * the change record. Only shown to the owner and full administrators.
 * @param {{base:string,csrf:string,today:object,month:object,rows:object[],departments:Array<[string,string]>,defaults:object[],leads:object[],people:Array<[string,string]>,notices:object[],history:object[],enforced:boolean,stopListAgeMs:number|null,nameOf:(id:string)=>string,personHref:(id:string)=>string}} data Prepared state.
 * @returns {string} Page body.
 */
export function quotaBody({base,csrf,today,month,rows,departments,defaults,leads,people,notices,history,enforced,stopListAgeMs,nameOf,personHref}){
 const stopped=rows.filter(row=>row.step===100).length,near=rows.filter(row=>row.step>=80&&row.step<100).length;
 const options=(list,current)=>list.map(([value,text])=>`<option value="${escape(value)}"${value===current?' selected':''}>${escape(text)}</option>`).join('');
 const quotaRows=rows.map(row=>{
  const [state,label]=row.quotaFen===null?['ok','不限']:STEP_STATE[row.step];
  const ratio=row.quotaFen?Math.min(1,row.usedFen/row.quotaFen):0;
  return `<div class="row qrow"><a class="who" href="${escape(personHref(row.account))}"><span class="av" style="background:${tint(row.account)}" aria-hidden="true">${escape(initial(row.name))}</span><span class="two"><b>${escape(row.name)}</b><span>${escape(row.department)}${row.source&&row.source!=='person'?' · 部门统一':''}</span></span></a>
<span class="num">${atLeast(row.usedFen,row.unpriced)}</span><span class="num">${row.quotaFen===null?'不限':fen(row.quotaFen)}</span>
<span class="meter" role="img" aria-label="已用 ${row.quotaFen?percent(row.usedFen,row.quotaFen):'—'}"><i class="${state==='ok'?'':state}" style="width:${(ratio*100).toFixed(1)}%"></i></span>
<span class="state ${state}">${escape(label)}</span>
<form class="qform" method="post" action="${escape(base+'/quota/person')}">${hidden(csrf)}<input type="hidden" name="account" value="${escape(row.account)}"><label><span hidden>本月生成额度（元）</span><input name="yuan" inputmode="decimal" placeholder="不限" value="${escape(yuanInput(row.ownFen))}" aria-label="${escape(row.name)} 本月生成额度（元）"></label><button class="btn" type="submit">${row.step===100?'加额度':'设'}</button></form></div>`;
 });
 const defaultRows=defaults.map(item=>`<div class="log"><span>${escape(item.departmentName)}</span><span>${fen(item.fen)} / 人 / 月</span><span class="tm">${escape(nameOf(item.setBy))} · ${escape(time(item.setAt))}</span></div>`);
 const leadRows=leads.map(item=>`<div class="log"><span><b>${escape(item.name)}</b></span><span>${item.departments.length?item.departments.map(dep=>escape(dep.name)+(dep.source==='manager'?'（飞书上级）':'')).join('、'):'—'} · 看 ${number(item.members)} 人</span><span class="tm">${escape(item.note??'')}</span></div>`);
 const noticeRows=notices.map(item=>`<div class="log"><span class="tm">${escape(time(item.at))}</span><span>${escape(item.text)}</span><span class="tm">${escape(item.recipients.map(nameOf).join('、'))} · ${item.state==='pending'?'待发（飞书出口还没接）':item.state==='sent'?'已发':'没发出去'}</span></div>`);
 const historyRows=history.map(item=>`<div class="log"><span class="tm">${escape(time(item.at))}</span><span>${escape(item.text)}</span><span class="tm">${escape(nameOf(item.actor))}</span></div>`);
 const stale=stopListAgeMs!==null&&stopListAgeMs>600_000;
 return `<div class="head"><h1>用量管理</h1>${enforced?'':'<span class="tag">只提醒</span>'}</div>
<div class="stats"><div class="stat"><span class="sl">今天生成</span><span class="sv">${atLeast(today.totalFen,today.unpriced)}</span></div>
<div class="stat"><span class="sl">本月生成</span><span class="sv">${atLeast(month.totalFen,month.unpriced)}</span></div>
<div class="stat"><span class="sl">额度用完${enforced?'、已停':''}</span><span class="sv${stopped?' bad':''}">${number(stopped)} 人</span></div>
<div class="stat"><span class="sl">快用完</span><span class="sv">${number(near)} 人</span></div></div>
${stale?'<p class="note" style="color:var(--danger)">停用名单 10 分钟没更新，网关已放行</p>':''}
<div class="card"><div class="bh"><b>每人生成额度</b></div>
<div class="tw"><div class="row qrow th"><span>人</span><span style="text-align:right">本月已用</span><span style="text-align:right">本月额度</span><span></span><span>状态</span><span style="text-align:right">改（元）</span></div>${quotaRows.length?quotaRows.join(''):'<div class="row"><span class="note">没有人</span></div>'}</div></div>
<div class="two-col"><div class="card"><div class="bh"><b>按部门统一设</b></div>
<form class="qf" method="post" action="${escape(base+'/quota/department')}">${hidden(csrf)}<select name="department" aria-label="部门">${options(departments,'')}</select><input name="yuan" inputmode="decimal" placeholder="元/人/月" aria-label="每人每月额度（元）"><button class="btn" type="submit">设</button></form>
${defaultRows.join('')}</div>
<div class="card"><div class="bh"><b>组长看哪些人</b></div>
<form class="qf" method="post" action="${escape(base+'/leads')}">${hidden(csrf)}<select name="lead" aria-label="组长">${options(people,'')}</select><select name="department" aria-label="部门">${options(departments,'')}</select>
<select name="action" aria-label="操作"><option value="add">加上</option><option value="remove">去掉</option></select><button class="btn" type="submit">确定</button></form>
${leadRows.join('')}</div></div>
<div class="card"><div class="bh"><b>提醒</b></div>${noticeRows.length?noticeRows.join(''):'<p class="note" style="padding:10px 16px">还没有提醒</p>'}</div>
<div class="card"><div class="bh"><b>改动记录</b></div>${historyRows.length?historyRows.join(''):'<p class="note" style="padding:10px 16px">还没有改动</p>'}</div>`;
}
