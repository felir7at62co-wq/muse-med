/**
 * Page bodies for the feedback, data-station and skills pages. Plain HTML strings without script; every dynamic value
 * passes through `escape`, and every status is a dot plus a word. Forms exist only where the viewer may act.
 */
import {escape,number,time,seg,icon,ICONS,tint,initial} from '../html.mjs';

/** Extra styles for these pages, appended to the shared console style. */
export const SOURCES_CSS=`.sd{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}.sd i{width:8px;height:8px;border-radius:50%;background:var(--line2);flex:none}
.sd.new i{background:var(--accent);box-shadow:0 0 0 3px var(--soft)}.sd.reviewing i{background:var(--amber)}.sd.planned i{background:var(--accent)}.sd.resolved i{background:var(--green)}.sd.closed i{background:var(--line2)}
.sd.have i{background:var(--green)}.sd.running i{background:var(--accent);box-shadow:0 0 0 3px var(--soft)}.sd.none{color:var(--ink2)}
.split{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:16px;align-items:start}
.fbl{display:flex;flex-direction:column;padding:6px}.fi{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border-radius:10px;text-decoration:none}.fi:hover,.fi[aria-current=true]{background:var(--hover)}
.fi b{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fi .l{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--ink2)}
.fd{padding:16px 18px;display:flex;flex-direction:column;gap:12px}.fd h2{margin:0;font-size:16px;line-height:24px}.fd p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.fd form{display:flex;flex-direction:column;gap:8px}textarea{min-height:84px;padding:8px 10px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;resize:vertical}
.leg{display:flex;gap:14px;font-size:12px;color:var(--ink2)}.leg span{display:inline-flex;align-items:center;gap:6px}.leg i{width:8px;height:8px;border-radius:2px}
.wk{display:flex;align-items:flex-end;gap:10px;height:120px}.wk div{flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;height:100%;justify-content:flex-end;min-width:0}
.wk .pair{display:flex;align-items:flex-end;gap:3px;height:100%;width:100%;justify-content:center}.wk .pair i{display:block;width:40%;max-width:14px;border-radius:3px 3px 0 0}.wk small{font-size:11px;color:var(--ink2);white-space:nowrap}
.meter{display:block;height:4px;border-radius:999px;background:var(--hover);overflow:hidden;margin-top:6px}.meter i{display:block;height:100%;background:var(--green)}
.rk{grid-template-columns:44px minmax(180px,1.6fr) 90px 90px 110px 100px;min-width:700px}.spark{display:block;color:var(--accent)}
.up{color:var(--green)}.down{color:var(--danger)}.fresh{color:var(--accent)}
.chips{display:flex;gap:6px;flex-wrap:wrap}.chips a{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:999px;background:var(--hover);color:var(--ink2);text-decoration:none;font-size:12px}.chips a[aria-current=page]{background:var(--thumb);box-shadow:var(--thumb-shadow);color:var(--ink);font-weight:500}
.grid3{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}.sk{padding:14px 16px;display:flex;flex-direction:column;gap:8px}.sk .who b{font-weight:500}
.pend{display:flex;flex-direction:column;padding:4px 8px 8px}.pend a{display:flex;align-items:center;gap:10px;padding:10px 8px;border-radius:10px;text-decoration:none}.pend a:hover{background:var(--hover)}
@media (max-width:900px){.split{grid-template-columns:1fr}}`;

const KIND={bug:'问题',suggestion:'建议',other:'其他'};
const STATE={new:'待看',reviewing:'在看',planned:'计划做',resolved:'已解决',closed:'已关闭'};
const dot=(kind,label)=>`<span class="sd ${escape(kind)}" role="img" aria-label="${escape(label)}"><i></i>${escape(label)}</span>`;
const stamp=iso=>{const ms=Date.parse(iso);return Number.isFinite(ms)?time(ms):'—';};
const query=params=>{const pairs=Object.entries(params).filter(([,value])=>value!==''&&value!==null&&value!==undefined);return pairs.length?'?'+pairs.map(([key,value])=>key+'='+encodeURIComponent(value)).join('&'):'';};

/**
 * Feedback page body with filters, a weekly chart, and a detail panel that counts submitted attachments.
 * @param {{base:string,filter:{status:string,kind:string},counts:Record<string,number>,items:object[],selected:object|null,weeks:{label:string,bug:number,suggestion:number}[],csrf:string,canManage:boolean}} data `filter.status` is ''|new|planned|resolved, `filter.kind` ''|bug|suggestion; `counts` has gateway statuses plus `all`; `weeks` run oldest first.
 * @returns {string} Page body.
 */
export function feedbackBody({base,filter,counts,items,selected,weeks,csrf,canManage}){
 const page=`${base}/feedback`,link=changes=>page+query({status:filter.status,kind:filter.kind,...changes});
 const statuses=[['new','待看'],['planned','计划做'],['resolved','已解决'],['','全部']].map(([id,label])=>({label:`${label} ${number(id?counts[id]??0:counts.all??0)}`,on:filter.status===id,href:link({status:id,id:''})}));
 const kinds=[['','全部'],['bug','问题'],['suggestion','建议']].map(([id,label])=>({label,on:filter.kind===id,href:link({kind:id,id:''})}));
 const top=Math.max(1,...weeks.map(week=>Math.max(week.bug,week.suggestion)));
 const bars=weeks.map(week=>{const text=`${week.label} 问题 ${week.bug} · 建议 ${week.suggestion}`;
  return `<div role="img" aria-label="${escape(text)}" title="${escape(text)}"><span class="pair"><i style="height:${(week.bug/top*100).toFixed(1)}%;background:var(--accent)"></i><i style="height:${(week.suggestion/top*100).toFixed(1)}%;background:var(--amber)"></i></span><small>${escape(week.label)}</small></div>`;}).join('');
 const rows=items.map(item=>`<a class="fi" href="${escape(link({id:item.id}))}"${selected?.id===item.id?' aria-current="true"':''}><b>${escape(item.title)}</b><span class="l">${dot(item.status,STATE[item.status]??item.status)}<span>${escape(KIND[item.category]??'其他')}</span><span>${escape(item.username)}</span><span>${escape(stamp(item.createdAt))}</span></span></a>`).join('');
 const attachments=selected?.attachments?.length?`<p class="note">附件 ${number(selected.attachments.length)} 个</p>`:'';
 const form=selected&&canManage?`<form method="post" action="${escape(page+'/'+selected.id)}"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="revision" value="${escape(selected.revision)}">
<select name="status" aria-label="状态">${Object.entries(STATE).map(([id,label])=>`<option value="${id}"${id===selected.status?' selected':''}>${label}</option>`).join('')}</select>
<textarea name="reply" maxlength="2000" aria-label="回复">${escape(selected.reply)}</textarea><button class="btn" type="submit">保存</button></form>`:selected?.reply?`<p class="note">回复</p><p>${escape(selected.reply)}</p>`:'';
 const detail=selected?`<div class="card fd"><h2>${escape(selected.title)}</h2><span class="l1">${dot(selected.status,STATE[selected.status]??selected.status)}<span class="tag">${escape(KIND[selected.category]??'其他')}</span><span class="note">${escape(selected.username)} · ${escape(stamp(selected.createdAt))}</span></span><p>${escape(selected.body)}</p>${attachments}${form}</div>`:`<div class="card fd"><p class="note">选一条查看</p></div>`;
 return `<div class="head"><h1>意见</h1><span class="sp"></span>${seg(statuses,'状态')}${seg(kinds,'类型')}</div>
<div class="card chart"><div class="leg"><span><i style="background:var(--accent)"></i>问题</span><span><i style="background:var(--amber)"></i>建议</span></div><div class="wk">${bars}</div></div>
<div class="split"><div class="card fbl">${rows||'<p class="note" style="padding:10px 12px">没有意见</p>'}</div>${detail}</div>`;
}

const spark=ranks=>{
 const label='近 7 天名次 '+ranks.map(rank=>rank??'无').join('、'),known=ranks.filter(rank=>rank!==null);
 if(known.length<2)return `<svg class="spark" width="84" height="24" role="img" aria-label="${escape(label)}"></svg>`;
 const low=Math.min(...known),high=Math.max(...known),span=Math.max(1,high-low),step=ranks.length>1?80/(ranks.length-1):0;
 const runs=[];let run=[];
 ranks.forEach((rank,index)=>{if(rank===null){if(run.length)runs.push(run);run=[];return;}run.push((2+index*step).toFixed(1)+','+(2+(rank-low)/span*20).toFixed(1));});
 if(run.length)runs.push(run);
 return `<svg class="spark" width="84" height="24" viewBox="0 0 84 24" role="img" aria-label="${escape(label)}">${runs.filter(points=>points.length>1).map(points=>`<polyline points="${points.join(' ')}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"></polyline>`).join('')}</svg>`;
};

/**
 * Data-station page body: platform and period filters, counts and the ranking table.
 * @param {{base:string,platform:string,period:string,date:string,rows:{workId:string,title:string,meta:string,heat:number|null,rank:number|null,change:number|null,isNew:boolean,ranks:(number|null)[]}[],ours:Map<string,string>,updatedAt:number|null}} data `ours` maps a work id, then its title, to `script` or `running`; `ranks` are up to 7 daily ranks oldest first, null where off the board.
 * @returns {string} Page body.
 */
export function dataBody({base,platform,period,date,rows,ours,updatedAt}){
 const link=changes=>`${base}/data${query({platform,period,date:'',...changes})}`;
 const platforms=[['hongguo','红果'],['lvpaopao','绿泡泡'],['fanqie','番茄'],['qimao','七猫'],['douyin','抖音']].map(([id,label])=>({label,on:platform===id,href:link({platform:id})}));
 const periods=[['day','日榜'],['week','周榜'],['month','月榜']].map(([id,label])=>({label,on:period===id,href:link({period:id})}));
 const stateOf=row=>ours.get(row.workId)??ours.get(row.title)??null;
 const have=rows.filter(row=>stateOf(row)==='script').length,running=rows.filter(row=>stateOf(row)==='running').length;
 const move=row=>row.isNew?'<span class="fresh">新上榜</span>':row.change>0?`<span class="up">↑ ${number(row.change)}</span>`:row.change<0?`<span class="down">↓ ${number(-row.change)}</span>`:'<span class="note">—</span>';
 const mine=state=>state==='script'?dot('have','有剧本'):state==='running'?dot('running','转写中'):dot('none','没有');
 const lines=rows.map(row=>`<div class="row rk"><span class="num off">${row.rank===null?'—':number(row.rank)}</span><span class="two"><b>${escape(row.title)}</b><span>${escape(row.meta)}</span></span><span class="num">${number(row.heat)}</span><span class="num" style="text-align:left">${move(row)}</span>${spark(row.ranks)}${mine(stateOf(row))}</div>`).join('');
 return `<div class="head"><h1>数据</h1>${date?`<span class="tag">${escape(date)}</span>`:''}<span class="sp"></span>${seg(platforms,'平台')}${seg(periods,'周期')}</div>
<div class="stats" style="grid-template-columns:repeat(3,1fr)"><div class="stat"><span class="sl">上榜</span><span class="sv big">${number(rows.length)}</span></div>
<div class="stat"><span class="sl">我们有剧本</span><span class="sv">${number(have)}<span class="note"> / ${number(rows.length)}</span></span><span class="meter" role="img" aria-label="${escape(`有剧本 ${have} / ${rows.length}`)}"><i style="width:${rows.length?(100*have/rows.length).toFixed(1):0}%"></i></span></div>
<div class="stat"><span class="sl">正在转写</span><span class="sv">${number(running)}</span></div></div>
<div class="card"><div class="tw"><div class="row rk th"><span>名次</span><span>作品</span><span style="text-align:right">热度</span><span>变化</span><span>7 天</span><span>我们</span></div>${lines||'<div class="row" style="grid-template-columns:1fr"><span class="note">没有数据</span></div>'}</div></div>
<p class="note">数据更新于 ${escape(updatedAt?time(updatedAt):'—')}</p>`;
}

/**
 * Skills page body: review queue (reviewers only), category chips and skill cards.
 * @param {{base:string,catalog:{id:string,name:string,category:string,version:string}[],pending:{id:string,name:string,publisher?:string,version?:string,createdAt?:string}[],category:string,canReview:boolean}} data `category` '' means all.
 * @returns {string} Page body.
 */
export function skillsBody({base,catalog,pending,category,canReview}){
 const counts=new Map();for(const item of catalog)counts.set(item.category||'其他',(counts.get(item.category||'其他')??0)+1);
 const chip=(id,label,count)=>`<a href="${escape(base+'/skills'+query({category:id}))}"${category===id?' aria-current="page"':''}>${escape(label)} ${number(count)}</a>`;
 const chips=chip('','全部',catalog.length)+[...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).map(([name,count])=>chip(name,name,count)).join('');
 const shown=category?catalog.filter(item=>(item.category||'其他')===category):catalog;
 const cards=shown.map(item=>`<div class="card sk"><span class="who"><span class="av sq" style="background:${tint(item.id)}" aria-hidden="true">${escape(initial(item.name))}</span><span class="two"><b>${escape(item.name)}</b><span>${escape(item.version?'v'+item.version:'')}</span></span></span><span><span class="tag">${escape(item.category||'其他')}</span></span></div>`).join('');
 const queue=canReview?`<div class="card"><p class="st" style="margin:12px 16px 0">等待审核 · ${number(pending.length)}</p><div class="pend">${pending.length?pending.map(item=>`<a href="/market/manage"><span class="two" style="flex:1"><b>${escape(item.name)}</b><span>${escape([item.publisher,item.version?'v'+item.version:''].filter(Boolean).join(' · '))}</span></span>${dot('new','待审核')}</a>`).join(''):'<p class="note" style="padding:6px 8px">没有待审核</p>'}</div></div>`:'';
 return `<div class="head"><h1>技能</h1><span class="sp"></span>${canReview?`<a class="btn" href="/market/manage">${icon(ICONS.records)}管理</a>`:''}</div>${queue}
<div class="chips" role="group" aria-label="分类">${chips}</div>
<div class="grid3">${cards||'<p class="note">没有技能</p>'}</div>`;
}
