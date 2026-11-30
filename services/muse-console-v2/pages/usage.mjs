/**
 * Usage pages (overview and one person) and the quota page. Bodies only; the shell comes from `layout` in html.mjs.
 * Chat is not charged and has no limit (owner 11-28): it is shown in tokens. Money and quota are paid generation only
 * (images; video, upscale and erase), in fen. Language, image and video keep fixed colours on every page.
 */
import {escape,number,yuan,time,day,percent,tint,initial,seg,tokenText,departmentText,nameAndDepartment,pill} from '../html.mjs';

/** Series colours: language, image, video. */
// Mockup colours, kept apart from the amber of 「快用完」: language olive, image teal, video blue; light and dark come from the theme.
export const KINDS=[{id:'language',label:'语言',color:'var(--k-language)'},{id:'image',label:'图片',color:'var(--k-image)'},{id:'video',label:'视频',color:'var(--k-video)'}];

/** Classes these bodies add to the console stylesheet. */
export const USAGE_CSS=`details.pl>summary{list-style:none;cursor:pointer}details.pl>summary::-webkit-details-marker{display:none}details.pl>summary:hover{background:var(--hover)}details.pl>summary .rline b::before{content:'▸';display:inline-block;width:14px;color:var(--ink2);transition:transform .15s}details.pl[open]>summary .rline b::before{transform:rotate(90deg)}details.pl.g{margin-left:14px}details.pl.g>.line{margin-left:14px}details.pl>summary .rline b{font-weight:600}details.pl.g>summary .rline b{font-weight:500}
.stk{display:flex;flex-direction:column-reverse;gap:2px;width:72%;max-width:22px;border-radius:4px 4px 0 0;overflow:hidden}.stk i{display:block;width:100%}
.sw{display:inline-block;width:10px;height:10px;border-radius:3px;flex:none}.leg{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--ink2);white-space:nowrap}
.kbar{display:flex;gap:2px;height:6px;border-radius:999px;background:var(--hover);overflow:hidden}.kbar i{display:block;height:100%}
a.line,a.who{text-decoration:none;color:inherit}
.two-col{display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:16px}
.meter{display:block;height:6px;border-radius:999px;background:var(--hover);overflow:hidden}.meter i{display:block;height:100%;border-radius:999px;background:var(--green)}.meter i.warn{background:var(--amber)}.meter i.bad{background:var(--danger)}
.qrow{grid-template-columns:minmax(160px,1.3fr) 100px 100px minmax(120px,1fr) 96px minmax(170px,1.2fr);min-width:820px}
.qform{display:flex;gap:6px;align-items:center;justify-content:flex-end}.qform input{width:92px;height:30px;padding:0 8px;border-radius:8px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;text-align:right}
.qform .btn{height:30px;padding:0 10px}.state{display:inline-flex;align-items:center;gap:6px;font-size:12px;white-space:nowrap}.state.warn{color:var(--amber)}.state.bad{color:var(--danger)}.state.ok{color:var(--ink2)}
.qf{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:12px 16px}.qf select,.qf input{height:32px;padding:0 8px;border-radius:8px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.log{display:grid;grid-template-columns:110px minmax(0,1fr) minmax(120px,auto);gap:14px;padding:10px 16px;border-top:.5px solid var(--line);font-size:13px}
.s6{grid-template-columns:1.3fr 1fr 1fr 1fr 1fr 1fr}.stat .sub{font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums;white-space:nowrap}.sv.warn{color:var(--amber)}
.ban1{display:flex;align-items:center;gap:10px;padding:12px 16px;color:var(--danger)}.ban1 .dot{flex:none;justify-self:auto}
.sb{display:flex;gap:2px;height:6px;border-radius:999px;background:var(--hover);overflow:hidden}.sb i{display:block;height:100%}
.qt{grid-template-columns:minmax(150px,1fr) 130px minmax(160px,1.6fr) 130px;min-width:620px}
.qg{grid-template-columns:minmax(170px,1fr) 130px 100px minmax(200px,1.6fr);min-width:660px}
.qm{grid-template-columns:minmax(170px,1fr) 130px 100px minmax(200px,1.6fr);min-width:660px;min-height:46px;background:color-mix(in srgb,var(--card) 96%,var(--ink))}.qm .who{padding-left:22px}
.money{display:inline-flex;align-items:center;height:32px;border:.5px solid var(--line2);border-radius:10px;background:var(--card);padding:0 8px;gap:2px;max-width:124px}
.money span{color:var(--ink2)}.money input{border:0;background:none;color:var(--ink);font:inherit;font-variant-numeric:tabular-nums;width:100%;min-width:0;outline:none;text-align:right}
.money:focus-within{outline:2px solid var(--accent);outline-offset:-1px}
.used{display:flex;flex-direction:column;gap:6px;min-width:0}.used>span:not(.sb){display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums}
.left{display:flex;flex-direction:column;align-items:flex-end;gap:2px}
.qform2{display:contents}.qsave{display:flex;justify-content:flex-end;padding:10px 16px;border-top:.5px solid var(--line)}
.btn.dark{background:var(--ink);color:var(--main)}.notice{margin:0;padding:8px 12px;border-radius:10px;background:color-mix(in srgb,var(--amber) 14%,transparent);color:var(--ink);font-size:12px}
a.qg{color:inherit;text-decoration:none}
@media (max-width:760px){.s6{grid-template-columns:repeat(2,minmax(0,1fr))}.qt,.qg,.qm{grid-template-columns:minmax(0,1fr) 124px;min-width:0;row-gap:8px;padding:10px 14px}.qt.th,.qg.th{display:none}
.qt .used,.qg .used{grid-column:1;grid-row:2}.qt .left{grid-column:2;grid-row:2}.qg .num{grid-column:2;grid-row:2;align-self:start}.qm>span:nth-child(3){display:none}.qm .num{grid-column:2;grid-row:1}.qm .used{grid-column:1 / -1;grid-row:2}.qm .who{padding-left:0}}`;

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
  return `<span class="col" data-key="${item.dayStart}" title="${escape(label)}" role="img" aria-label="${escape(label)}"><span class="stk" style="height:${(total/top*100).toFixed(1)}%">${parts}</span></span>`;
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
 * @param {{base:string,range:string,kind:string,totals:object,series:object[],people:object[],models:object[],mediaConnected:boolean,coverage:string|null,exportedAt:number|null,personHref:(id:string)=>string,href?:(changes:object)=>string,bar?:string}} data Prepared figures: chat in tokens, paid generation in fen;
 *  `href` a link to this page with the filter or `kind` changed and `bar` the shared filter bar (filters.mjs).
 * @returns {string} Page body.
 */
export function usageBody({base,range,kind,totals,series,people,tree=[],models,mediaConnected,coverage,exportedAt,personHref,href=changes=>base+'/usage?'+new URLSearchParams({range,kind,...changes}),bar=''}){
 const link=href;
 const showKinds=kind==='all'?KINDS.map(item=>item.id):[kind];
 const media=value=>mediaConnected?value:'还没接上';
 const stat=(item,value,sub)=>`<div class="stat"><span class="sl"><span class="sw" style="background:${item.color}"></span>${item.label}</span><span class="sv">${value}</span><span class="sl">${sub}</span></div>`;
 const byTokens=kind==='language',lead=byTokens?people[0]?.tokens||0:people[0]?.totalFen||0;
 const personLine=item=>`<a class="line" data-key="p:${escape(item.account)}" href="${escape(personHref(item.account))}"><span class="av" style="background:${tint(item.account)}" aria-hidden="true">${escape(initial(item.name))}</span>
<span class="rbody"><span class="rline"><b>${escape(item.name)}</b></span>${byTokens?tokenBar(item.tokens,lead):splitBar(item.split,lead)}</span>
<span class="rnum"><b>${byTokens?escape(tokenText(item.tokens)):atLeast(item.totalFen,item.unpriced)}</b><span>${byTokens?number(item.calls)+' 次':escape(tokenText(item.tokens))+' tokens'}</span></span></a>`;
 // 部门 → 组 → 人: a department opens to its groups, a group lists its people; bars share one scale per level.
 const byAccount=new Map(people.map(item=>[item.account,item]));
 const levelLead=list=>Math.max(0,...list.map(item=>byTokens?item.total.tokens:item.total.totalFen));
 const sumLine=(name,total,scale,sub)=>`<span class="rbody"><span class="rline"><b>${escape(name)}</b><span>${number(total.people)} 人${sub?' · '+sub:''}</span></span>${byTokens?tokenBar(total.tokens,scale):splitBar(total.split,scale)}</span>
<span class="rnum"><b>${byTokens?escape(tokenText(total.tokens)):atLeast(total.totalFen,total.unpriced)}</b><span>${byTokens?number(total.calls)+' 次':escape(tokenText(total.tokens))+' tokens'}</span></span>`;
 const deptScale=levelLead(tree);
 const placeLines=tree.map(department=>{
  const groupScale=levelLead(department.groups);
  return `<details class="pl" data-key="d:${escape(department.id??department.name)}"${tree.length===1?' open':''}><summary class="line">${sumLine(department.name,department.total,deptScale,number(department.groups.length)+' 组')}</summary>
${department.groups.map(group=>`<details class="pl g" data-key="g:${escape(group.id??group.name)}" open><summary class="line">${sumLine(group.name,group.total,groupScale,'')}</summary>${group.people.map(id=>byAccount.get(id)).filter(Boolean).map(personLine).join('')}</details>`).join('')}</details>`;
 });
 const fenLead=Math.max(0,...models.map(item=>item.fen??0)),tokenLead=Math.max(0,...models.map(item=>item.tokens??0));
 const modelLines=models.slice(0,30).map(item=>{const k=KINDS.find(entry=>entry.id===item.kind)??CHAT,chat=item.kind==='language';return `<div class="line" data-key="m:${escape(item.kind+'/'+item.provider+'/'+item.model)}"><span class="leg" style="width:52px"><span class="sw" style="background:${k.color}"></span>${k.label}</span>
<span class="rbody"><span class="rline"><b class="mono" style="color:var(--ink)">${escape(item.model)}</b><span>${escape(item.provider)}${item.unpriced?' · 未定价':''}</span></span><span class="kbar"><i style="background:${k.color};width:${chat?(tokenLead?(100*item.tokens/tokenLead).toFixed(1):0):(fenLead?(100*item.fen/fenLead).toFixed(1):0)}%"></i></span></span>
<span class="rnum"><b>${chat?escape(tokenText(item.tokens)):item.unpriced&&!item.fen?'—':fen(item.fen)}</b><span>${number(item.count)} ${escape(item.unit)}</span></span></div>`;});
 return `<div class="head"><h1>用量</h1><span class="sp"></span>${seg([{id:'all',label:'全部'},...KINDS].map(item=>({label:item.label,on:item.id===kind,href:link({kind:item.id})})),'模型种类')}</div>
${bar?`<div class="bar">${bar}</div>`:''}
<div class="lvc" data-live-part="figures" data-live="requests,generations" data-live-every="20">
<div class="stats"><div class="stat"><span class="sl">生成花费</span><span class="sv big">${media(atLeast(totals.totalFen,totals.unpriced))}</span>${coverage?`<span class="sl">${escape(coverage)}</span>`:''}</div>
${stat(CHAT,escape(tokenText(totals.tokens.input+totals.tokens.output))+' <small class="sl">tokens</small>',number(totals.chatCalls)+' 次'+cacheShare(totals.tokens))}${stat(KINDS[1],media(fen(totals.imageFen)),mediaConnected?number(totals.images)+' 张':'')}${stat(KINDS[2],media(fen(totals.videoFen)),mediaConnected?number(totals.videos)+' 条':'')}</div>
${dayCharts(series,showKinds,{title:'每天'})}
<div class="two-col"><div class="card"><div class="bh"><b>按部门</b></div><div class="rows">${placeLines.length?placeLines.join(''):'<p class="note" style="padding:10px 8px">没有记录</p>'}</div></div>
<div class="card"><div class="bh"><b>按模型</b></div><div class="rows">${modelLines.length?modelLines.join(''):'<p class="note" style="padding:10px 8px">没有记录</p>'}</div></div></div>
<p class="note">${escape(time(exportedAt))}</p></div>`;
}

// A quota status as a word and a pill state; while the console does not enforce quotas nothing is stopped.
const STATUS_WORDS={free:['ok','不设上限'],unset:['bad','没分'],stop:['bad','用完'],near:['warn','快用完'],ok:['ok','']};
const statusPill=(status,enforced)=>{const [state,word]=STATUS_WORDS[status.kind]??['off',''];return word&&status.kind!=='ok'&&status.kind!=='free'?pill(state,enforced&&(status.kind==='unset'||status.kind==='stop')?word+'，已停':word):'';};

/**
 * One person's usage (我的用量 for the person themself): the quota and who gave it, used and left, images, video and
 * chat, spend per day, models, and the dramas the money went to.
 * @param {{base:string,person:object,range:string,ranges:object[],totals:object,status:object,enforced:boolean,series:object[],models:object[],projects:object[],mediaConnected:boolean,recordsHref:string,backHref:string|null,projectHref:(name:string)=>string}} data Prepared figures: chat in tokens, paid generation and quota in fen; `status` from `quotaStatus` with the giver's and the lead's names.
 * @returns {string} Page body.
 */
export function personBody({base,person,range,ranges,totals,status,enforced,series,models,projects=[],mediaConnected,recordsHref,backHref,projectHref=name=>base+'/project?p='+encodeURIComponent(name)}){
 const link=changes=>base+'/usage/person?'+new URLSearchParams({id:person.id,range,...changes});
 const left=status.quotaFen===null?null:status.quotaFen-status.usedFen;
 const giver=status.kind==='free'?'':status.giver??status.lead??'';
 const who=status.lead||'主人或管理员';
 const notice=status.kind==='unset'?`<div class="card ban1"><span class="dot bad"></span><span>${escape(who)}还没给你分生成额度${enforced?'，生图、生视频先停着，聊天照常':''}</span></div>`
  :status.kind==='stop'?`<div class="card ban1"><span class="dot bad"></span><span>这个月的生成额度用完了${enforced?'，生图、生视频先停着，聊天照常':''}，找${escape(who)}加</span></div>`:'';
 const quotaValue=status.kind==='free'?'不设上限':status.kind==='unset'?'没分':fen(status.quotaFen);
 const lines=models.map(item=>{const k=KINDS.find(entry=>entry.id===item.kind)??CHAT,chat=item.kind==='language';return `<div class="row" style="grid-template-columns:52px minmax(0,1fr) 100px 100px"><span class="leg"><span class="sw" style="background:${k.color}"></span>${k.label}</span><span class="mono" style="color:var(--ink)">${escape(item.model)}</span><span class="num off">${number(item.count)} ${escape(item.unit)}</span><span class="num">${chat?escape(tokenText(item.tokens)):item.unpriced&&!item.fen?'未定价':fen(item.fen)}</span></div>`;});
 const top=projects[0]?.totalFen||1;
 const projectLines=projects.map(item=>`<div class="line"><span class="rbody"><span class="rline"><b>${item.project?`<a class="t" href="${escape(projectHref(item.project))}">${escape(item.project)}</a>`:'<span class="note" style="font-weight:500">没归项目</span>'}</b><span>${[item.videoFen?'视频 '+fen(item.videoFen):'',item.imageFen?'图片 '+fen(item.imageFen):''].filter(Boolean).join(' · ')}</span></span><span class="sb"><i style="background:var(--k-video);width:${(100*item.videoFen/top).toFixed(1)}%"></i><i style="background:var(--k-image);width:${(100*item.imageFen/top).toFixed(1)}%"></i></span></span><span class="rnum"><b>${(item.unpriced?'至少 ':'')+fen(item.totalFen)}</b></span></div>`);
 const stat=(label,value,sub='',cls='')=>`<div class="stat"><span class="sl">${label}</span><span class="sv${cls}">${value}</span>${sub?`<span class="sub">${sub}</span>`:''}</div>`;
 return `${backHref?`<a class="note" href="${escape(backHref)}">← 用量</a>`:''}
<div class="head"><span class="av" style="background:${tint(person.id)};width:36px;height:36px" aria-hidden="true">${escape(initial(person.name))}</span><h1>${escape(person.name)}</h1>${person.department?`<span class="tag" title="${escape(person.department)}">${escape(departmentText(person.department))}</span>`:''}${statusPill(status,enforced)}${enforced?'':'<span class="tag">只提醒</span>'}<span class="sp"></span>
${seg(ranges.map(item=>({label:item.label,on:item.id===range,href:link({range:item.id})})),'时间')}</div>
<div class="stats s6">${stat('本月生成额度'+(giver?' · '+escape(giver):''),escape(quotaValue),'',status.kind==='unset'?' big bad':' big')}
${stat('本月已用',(status.unpriced?'至少 ':'')+fen(status.usedFen))}
${stat('剩余',left===null?'—':fen(Math.max(0,left)),'',status.kind==='stop'?' bad':status.kind==='near'?' warn':'')}
${stat(`<span class="sw" style="background:${KINDS[1].color}"></span>图片`,mediaConnected?number(totals.images)+' 张':'还没接上',mediaConnected?fen(totals.imageFen):'')}
${stat(`<span class="sw" style="background:${KINDS[2].color}"></span>视频`,mediaConnected?(totals.seconds?number(Math.round(totals.seconds))+' 秒':number(totals.videos)+' 条'):'还没接上',mediaConnected?fen(totals.videoFen):'')}
${stat(`<span class="sw" style="background:${CHAT.color}"></span>语言`,escape(tokenText(totals.tokens.input+totals.tokens.output))+' <small class="sl">tokens</small>',number(totals.chatCalls)+' 次'+cacheShare(totals.tokens))}</div>
${notice}
${dayCharts(series,KINDS.map(kind=>kind.id),{title:'每天'})}
<div class="card"><div class="bh"><b>用了哪些模型</b><span class="sp"></span><a class="btn" href="${escape(recordsHref)}">生成记录</a></div><div class="tw">${lines.length?lines.join(''):'<p class="note" style="padding:10px 16px">没有记录</p>'}</div></div>
${projectLines.length?`<div class="card"><div class="bh"><b>花在哪些剧上</b><span class="sp"></span>${legend(['image','video'])}</div><div class="rows">${projectLines.join('')}</div></div>`:''}`;
}

const hidden=csrf=>`<input type="hidden" name="csrf" value="${escape(csrf)}">`;
const yuanInput=fenValue=>fenValue===null||fenValue===undefined?'':String(fenValue/100);

const money=(name,fenValue,label)=>`<label class="money"><span>¥</span><input name="${escape(name)}" inputmode="decimal" placeholder="—" value="${escape(yuanInput(fenValue))}" aria-label="${escape(label)}"></label>`;
const usedBar=(split,whole)=>{const base=Math.max(whole||0,split.image+split.video,1);return `<span class="sb" role="img" aria-label="视频 ${fen(split.video)}，图片 ${fen(split.image)}"><i style="background:var(--k-video);width:${(100*split.video/base).toFixed(2)}%"></i><i style="background:var(--k-image);width:${(100*split.image/base).toFixed(2)}%"></i></span>`;};
const quotaLegend=`<span class="leg"><span class="sw" style="background:var(--k-video)"></span>视频</span><span class="leg"><span class="sw" style="background:var(--k-image)"></span>图片</span>`;

/**
 * The quota page of the owner and full administrators (mockup quota.html): each group's monthly amount in one form,
 * a group opening in place to show how its lead shared it out, the people outside groups, leads, reminders and the record.
 * @param {object} data `adminQuotaData` plus `base`, `csrf`, `open` (the lead whose group is open), `stopListAgeMs`, `nameOf`, `personHref`, `notice`,
 *  `bar` (the shared filter bar) and `href` (this page with the filter or `open` changed).
 * @returns {string} Page body.
 */
export function adminQuotaBody({base,csrf,open,bar='',href=changes=>base+'/quota'+(changes.open?'?open='+encodeURIComponent(changes.open):''),month,poolsFen,groups,others,counts,outside,departments,defaults,leads,people,notices,history,enforced,stopListAgeMs,nameOf,personHref,notice,today}){
 const options=(list,current)=>list.map(([value,text])=>`<option value="${escape(value)}"${value===current?' selected':''}>${escape(text)}</option>`).join('');
 const flags=group=>[['near','warn','快用完'],['stop','bad',enforced?'已停':'用完'],['unset','bad',enforced?'没分，已停':'没分']].map(([key,state,word])=>group.counts[key]?pill(state,word+' '+group.counts[key]):'').filter(Boolean).join(' ');
 const groupRows=groups.map(group=>{
  const opened=open===group.lead;
  const members=opened?group.members.map(row=>`<div class="row qm"><a class="who" href="${escape(personHref(row.account))}"><span class="av mini" style="background:${tint(row.account)};width:20px;height:20px;font-size:10px" aria-hidden="true">${escape(initial(row.name))}</span>${nameAndDepartment(row.name,'')}</a><span class="num off">${row.kind==='free'?'不设上限':row.quotaFen===null?'没分':fen(row.quotaFen)}</span><span></span><span class="used">${usedBar(row.split,row.quotaFen)}<span>${fen(row.usedFen)} ${statusPill(row,enforced)}</span></span></div>`).join(''):'';
  return `<div class="row qg"><a class="who" href="${escape(href({open:opened?null:group.lead}))}" aria-expanded="${opened}"><span class="av" style="background:${tint(group.lead)}" aria-hidden="true">${escape(initial(group.leadName))}</span><span class="two"><b>${escape(group.name)}</b><span>${escape(group.leadName)} · ${number(group.size??group.members.length)} 人</span></span></a>
${money('pool_'+group.lead,group.poolFen,group.name+' 本月额度（元）')}
<span class="num${group.poolFen!==null&&group.givenFen>group.poolFen?' bad':' off'}">${fen(group.givenFen)}</span>
<span class="used">${usedBar(group.split,group.poolFen)}<span>${(group.unpriced?'至少 ':'')+fen(group.usedFen)} ${flags(group)}</span></span></div>${members}`;
 }).join('');
 const otherRows=others.map(row=>`<div class="row qt"><a class="who" href="${escape(personHref(row.account))}"><span class="av" style="background:${tint(row.account)}" aria-hidden="true">${escape(initial(row.name))}</span>${nameAndDepartment(row.name,row.place??row.department,'',row.department)}</a>
${row.kind==='free'?'<span class="note">不设上限</span>':money('person_'+row.account,row.source==='person'?row.quotaFen:null,row.name+' 本月生成额度（元）')}
<span class="used">${usedBar(row.split,row.quotaFen)}<span>${(row.unpriced?'至少 ':'')+fen(row.usedFen)}${row.source&&row.source!=='person'?' · 部门统一':''}</span></span>
<span class="left"><span class="num${row.kind==='stop'?' bad':row.kind==='near'?' warn':''}">${row.quotaFen===null?'—':fen(Math.max(0,row.quotaFen-row.usedFen))}</span>${statusPill(row,enforced)}</span></div>`).join('');
 const defaultRows=defaults.map(item=>`<div class="log"><span>${escape(item.departmentName)}</span><span>${fen(item.fen)} / 人 / 月</span><span class="tm"><form method="post" action="${escape(base+'/quota/department')}" style="display:inline">${hidden(csrf)}<input type="hidden" name="department" value="${escape(item.department)}"><input type="hidden" name="yuan" value=""><button class="btn" type="submit" style="height:26px;padding:0 10px">清掉</button></form></span></div>`);
 const leadRows=leads.map(item=>`<div class="log"><span><b>${escape(item.name)}</b></span><span>${item.departments.length?item.departments.map(dep=>escape(dep.name)+(dep.source==='manager'?'（飞书上级）':'')).join('、'):'—'} · 看 ${number(item.members)} 人</span><span class="tm">${escape(item.note??'')}</span></div>`);
 const noticeRows=notices.map(item=>`<div class="log"><span class="tm">${escape(time(item.at))}</span><span>${escape(item.text)}</span><span class="tm">${escape(item.recipients.map(nameOf).join('、'))} · ${item.state==='pending'?'待发（飞书出口还没接）':item.state==='sent'?'已发':'没发出去'}</span></div>`);
 const historyRows=history.map(item=>`<div class="log"><span class="tm">${escape(time(item.at))}</span><span>${escape(item.text)}</span><span class="tm">${escape(item.actor?nameOf(item.actor):'系统')}</span></div>`);
 const stale=stopListAgeMs!==null&&stopListAgeMs>600_000,stopped=counts.stop+counts.unset;
 return `<div class="head"><h1>额度</h1>${enforced?'':'<span class="tag">只提醒</span>'}<span class="sp"></span></div>
${bar?`<div class="bar">${bar}</div>`:''}
${notice?`<p class="notice" role="alert">${escape(notice)}</p>`:''}
<div class="stats"><div class="stat"><span class="sl">本月生成花费 · 今天 ${fen(today.totalFen)}</span><span class="sv big">${(month.unpriced?'至少 ':'')+fen(month.totalFen)}</span></div>
<div class="stat"><span class="sl">分给各组</span><span class="sv">${fen(poolsFen)}</span></div>
<div class="stat"><span class="sl">快用完</span><span class="sv${counts.near?' warn':''}">${number(counts.near)} 人</span></div>
<div class="stat"><span class="sl">${enforced?'已停（含没分）':'用完或没分'}</span><span class="sv${stopped?' bad':''}">${number(stopped)} 人</span></div></div>
${stale?'<p class="note" style="color:var(--danger)">停用名单 10 分钟没更新，网关已放行</p>':''}
<form method="post" action="${escape(base+'/quota/groups')}" class="card">${hidden(csrf)}<div class="bh"><b>各组本月额度</b><span class="sp"></span>${quotaLegend}</div>
<div class="tw"><div class="row qg th"><span>组</span><span>组额度</span><span style="text-align:right">已分</span><span>已用</span></div>${groupRows||'<div class="row" style="grid-template-columns:1fr"><span class="note">还没有组：先在下面给组长配部门</span></div>'}</div>
${groups.length?'<div class="qsave"><button class="btn dark" type="submit">保存</button></div>':''}</form>
<form method="post" action="${escape(base+'/quota/people')}" class="card">${hidden(csrf)}<div class="bh"><b>不在组里的人</b><span class="sp"></span><label><span hidden>加一个人</span><select name="add" aria-label="加一个人"><option value="">加一个人</option>${options(outside,'')}</select></label>${money('add_yuan',null,'这个人的本月生成额度（元）')}</div>
<div class="tw"><div class="row qt th"><span>人</span><span>额度</span><span>已用</span><span style="text-align:right">剩余</span></div>${otherRows||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有</span></div>'}</div>
<div class="qsave"><button class="btn dark" type="submit">保存</button></div></form>
<div class="two-col"><div class="card"><div class="bh"><b>组长看哪些人</b></div>
<form class="qf" method="post" action="${escape(base+'/leads')}">${hidden(csrf)}<select name="lead" aria-label="组长">${options(people,'')}</select><select name="department" aria-label="部门">${options(departments,'')}</select>
<select name="action" aria-label="操作"><option value="add">加上</option><option value="remove">去掉</option></select><button class="btn" type="submit">确定</button></form>
${leadRows.join('')}</div>
${defaultRows.length?`<div class="card"><div class="bh"><b>按部门统一的旧额度</b></div>${defaultRows.join('')}</div>`:''}</div>
<div class="card"><div class="bh"><b>提醒</b></div>${noticeRows.length?noticeRows.join(''):'<p class="note" style="padding:10px 16px">还没有提醒</p>'}</div>
<div class="card"><div class="bh"><b>改动记录</b></div>${historyRows.length?historyRows.join(''):'<p class="note" style="padding:10px 16px">还没有改动</p>'}</div>`;
}

// The small line under a person in the lead's list: the lead, or where a quota the lead did not give came from.
const noteOf=(row,lead,head=lead)=>row.account===head?'组长':row.quotaFen===null?'':row.source!=='person'?'部门统一':row.group===null?(row.giver?row.giver+' 分的':''):row.group!==lead?'别的组分的':'';

/**
 * The quota page of a lead (mockup quota.html, 组长): the group's monthly amount, what is shared out and left, and each
 * person's share in one form; shares that pass the group's amount are refused when saved.
 * @param {object} data `leadQuotaData` plus `base`, `csrf`, `personHref`, `notice`, `values` (amounts in fen to show again after a refused save) and `bar` (the shared filter bar).
 * @returns {string} Page body.
 */
export function leadQuotaBody({base,csrf,lead,head=lead,name,poolFen,givenFen,usedFen,unpriced,rows,enforced,personHref,notice,values=null,section=false,bar=''}){
 const shown=account=>values&&Object.hasOwn(values,account)?values[account]:rows.find(row=>row.account===account)?.quotaFen??null;
 const free=(poolFen??0)-givenFen;
 const lines=rows.map(row=>`<div class="row qt"><a class="who" href="${escape(personHref(row.account))}"><span class="av" style="background:${tint(row.account)}" aria-hidden="true">${escape(initial(row.name))}</span>${nameAndDepartment(row.name,noteOf(row,lead,head))}</a>
${row.editable===false?`<span class="used">${row.quotaFen===null?'':fen(row.quotaFen)}</span>`:money('q_'+row.account,shown(row.account),row.name+' 本月生成额度（元）')}
<span class="used">${usedBar(row.split,row.quotaFen)}<span>${(row.unpriced?'至少 ':'')+fen(row.usedFen)}</span></span>
<span class="left"><span class="num${row.kind==='stop'?' bad':row.kind==='near'?' warn':''}">${row.quotaFen===null?'—':fen(Math.max(0,row.quotaFen-row.usedFen))}</span>${statusPill(row,enforced)}</span></div>`).join('');
 return `${section?`<h2 class="st" id="own-group">我带的组：${escape(name)}</h2>`:`<div class="head"><h1>额度</h1><span class="tag">${escape(name)}</span>${enforced?'':'<span class="tag">只提醒</span>'}<span class="sp"></span></div>${bar?`<div class="bar">${bar}</div>`:''}`}
${notice?`<p class="notice" role="alert">${escape(notice)}</p>`:''}
<div class="stats"><div class="stat"><span class="sl">本组额度</span><span class="sv big">${poolFen===null?'没分':fen(poolFen)}</span></div><div class="stat"><span class="sl">已分</span><span class="sv">${fen(givenFen)}</span></div>
<div class="stat"><span class="sl">${free<0?'超出':'未分'}</span><span class="sv${free<0?' bad':''}">${fen(Math.abs(free))}</span></div><div class="stat"><span class="sl">本月已用</span><span class="sv">${(unpriced?'至少 ':'')+fen(usedFen)}</span></div></div>
<form method="post" action="${escape(base+'/quota/members')}" class="card">${hidden(csrf)}<div class="bh"><b>每人本月生成额度</b><span class="sp"></span>${quotaLegend}</div>
<div class="tw"><div class="row qt th"><span>人</span><span>额度</span><span>已用</span><span style="text-align:right">剩余</span></div>${lines}</div>
<div class="qsave"><button class="btn dark" type="submit">保存</button></div></form>`;
}
