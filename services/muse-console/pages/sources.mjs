/**
 * Page bodies for the feedback, data-station and skills pages. Plain HTML strings without script; every dynamic value
 * passes through `escape`, and every status is a dot plus a word. Forms exist only where the viewer may act.
 */
import {escape,number,time,seg,icon,ICONS,tint,initial,pager} from '../html.mjs';

/** Extra styles for these pages, appended to the shared console style. */
export const SOURCES_CSS=`.sd{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}.sd i{width:8px;height:8px;border-radius:50%;background:var(--line2);flex:none}
.sd.new i{background:var(--accent);box-shadow:0 0 0 3px var(--soft)}.sd.reviewing i{background:var(--amber)}.sd.planned i{background:var(--accent)}.sd.resolved i{background:var(--green)}.sd.closed i{background:var(--line2)}
.sd.have i{background:var(--green)}.sd.running i{background:var(--accent);box-shadow:0 0 0 3px var(--soft)}.sd.none{color:var(--ink2)}
.split{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:16px;align-items:start}
.fbl{display:flex;flex-direction:column;padding:6px}.fi{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border-radius:10px;text-decoration:none}.fi:hover,.fi[aria-current=true]{background:var(--hover)}
.fi b{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fi .l{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--ink2)}
.fd{padding:16px 18px;display:flex;flex-direction:column;gap:12px}.fd h2{margin:0;font-size:16px;line-height:24px}.fd p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.fh{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:6px}.fh li{overflow-wrap:anywhere}
.fd form{display:flex;flex-direction:column;gap:8px}textarea{min-height:84px;padding:8px 10px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;resize:vertical}
.leg{display:flex;gap:14px;font-size:12px;color:var(--ink2)}.leg span{display:inline-flex;align-items:center;gap:6px}.leg i{width:8px;height:8px;border-radius:2px}
.wk{display:flex;align-items:flex-end;gap:10px;height:120px}.wk div{flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;height:100%;justify-content:flex-end;min-width:0}
.wk .pair{display:flex;align-items:flex-end;gap:3px;height:100%;width:100%;justify-content:center}.wk .pair i{display:block;width:40%;max-width:14px;border-radius:3px 3px 0 0}.wk small{font-size:11px;color:var(--ink2);white-space:nowrap}
.meter{display:block;height:4px;border-radius:999px;background:var(--hover);overflow:hidden;margin-top:6px}.meter i{display:block;height:100%;background:var(--green)}
.spark{display:block;color:var(--accent)}
.up{color:var(--green)}.down{color:var(--danger)}.fresh{color:var(--accent)}
.chips{display:flex;gap:6px;flex-wrap:wrap}.chips a{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:999px;background:var(--hover);color:var(--ink2);text-decoration:none;font-size:12px}.chips a[aria-current=page]{background:var(--thumb);box-shadow:var(--thumb-shadow);color:var(--ink);font-weight:500}
@media (max-width:760px){.chips a{height:40px}.fsave .btn{height:40px}}
.grid3{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}.sk{padding:14px 16px;display:flex;flex-direction:column;gap:8px}.sk .who b{font-weight:500}
.sk .desc{display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.skguide{padding:0 2px}
.pend{display:flex;flex-direction:column;padding:4px 8px 8px}.pend a{display:flex;align-items:center;gap:10px;padding:10px 8px;border-radius:10px;text-decoration:none}.pend a:hover{background:var(--hover)}
@media (max-width:900px){.split{grid-template-columns:1fr}}`;

const KIND={bug:'问题',suggestion:'建议',other:'其他'};
const STATE={new:'待看',reviewing:'在看',planned:'计划做',resolved:'已解决',closed:'已关闭'};
const dot=(kind,label)=>`<span class="sd ${escape(kind)}" role="img" aria-label="${escape(label)}"><i></i>${escape(label)}</span>`;
const stamp=iso=>{const ms=Date.parse(iso);return Number.isFinite(ms)?time(ms):'—';};
const query=params=>{const pairs=Object.entries(params).filter(([,value])=>value!==''&&value!==null&&value!==undefined);return pairs.length?'?'+pairs.map(([key,value])=>key+'='+encodeURIComponent(value)).join('&'):'';};

/** Styles of the feedback page's entry rows and its input box. */
const FEEDBACK_CSS=`.fi{flex-direction:row;align-items:center;gap:10px}.fi .two{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1}
.fi .av{width:26px;height:26px;font-size:11px}.av.mu{background:var(--card);box-shadow:inset 0 0 0 .5px var(--line2);object-fit:contain;padding:3px;box-sizing:border-box}
.msk,.fi .l .msk{display:inline-flex;color:var(--amber)}.msk svg{width:13px;height:13px}
.fa{display:flex;gap:8px;flex-wrap:wrap}.fa a{display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:6px 10px;border-radius:10px;background:var(--hover);color:var(--ink);text-decoration:none;font-size:12px}
.fa a span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fa img{display:block;width:120px;height:80px;object-fit:cover;border-radius:8px}.fa a.pic{padding:4px;flex-direction:column;align-items:stretch}
.fbx{display:flex;flex-direction:column;gap:16px;height:calc(100dvh - 62px);min-height:560px}.embed .fbx{height:calc(100dvh - 38px);min-height:420px}.fbx>.split{flex:1;min-height:0;grid-template-rows:minmax(0,1fr);align-items:stretch}
.fbx .fbl,.fbx .fd{min-height:0;height:100%;overflow:auto;scrollbar-width:thin}.fbx .chart{padding:10px 18px 8px}.fbx .wk{height:64px}
.cmp{flex:none;padding:10px 10px 10px 14px;display:flex;flex-direction:column;gap:8px;border-radius:18px;box-shadow:0 8px 28px rgba(0,0,0,.08),0 0 0 .5px var(--line)}
.cmp.drag{box-shadow:0 0 0 2px var(--accent)}
.cmpr{display:flex;align-items:flex-end;gap:8px}.cmp textarea{flex:1;min-height:36px;max-height:180px;padding:8px 2px;border:0;border-radius:0;background:transparent;resize:none;outline:none;line-height:20px}
.cmpb{flex:none;width:34px;height:34px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;border:0;background:var(--hover);color:var(--ink2);cursor:pointer}
.cmpb:hover{color:var(--ink)}.cmps{background:var(--accent);color:#fff}.cmps:disabled{background:var(--hover);color:var(--line2);cursor:default}
.cmpk{display:inline-flex;gap:2px;padding:3px;border-radius:999px;background:var(--hover);flex:none}.cmpk input{position:absolute;opacity:0;pointer-events:none}
.cmpk label{display:inline-flex;align-items:center;height:28px;padding:0 10px;border-radius:999px;color:var(--ink2);font-size:12px;cursor:pointer}.cmpk input:checked+label{background:var(--thumb);box-shadow:var(--thumb-shadow);color:var(--ink);font-weight:500}
.cmpk input:focus-visible+label{outline:2px solid var(--accent)}
.cmpf{display:flex;gap:6px;flex-wrap:wrap}.cmpf:empty{display:none}.cmpf span{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 4px 0 10px;border-radius:999px;background:var(--hover);font-size:12px;max-width:260px}
.cmpf span b{font-weight:400;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.cmpf span small{color:var(--ink2)}.cmpf button{width:20px;height:20px;border:0;border-radius:50%;background:transparent;color:var(--ink2);cursor:pointer;font:inherit;line-height:1}
.cmpf span.bad{background:var(--soft-danger,rgba(220,60,60,.12));color:var(--danger)}
.cmpn{font-size:12px;color:var(--danger)}.cmpn:empty{display:none}
.fsearch{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.fsearch input[type=search]{flex:1;min-width:180px;height:34px;padding:0 12px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.fsearch .fscan{flex-basis:100%}
.fsave{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
@media (max-width:900px){.fbx{height:auto;min-height:0}.fbx>.split{grid-template-rows:none}.fbx .fbl{max-height:46vh}.fbx .fd{height:auto;overflow:visible}.cmp{position:sticky;bottom:8px;z-index:5}.cmpk label{padding:0 8px}}`;
const CLIP='<path d="M10.5 5.5 6.2 9.8a1.4 1.4 0 0 0 2 2l4.6-4.6a2.8 2.8 0 0 0-4-4L4.2 7.8a4.2 4.2 0 0 0 6 6l3.3-3.3"></path>';
const SEND='<path d="M8 13V3.5M4 7.5l4-4 4 4"></path>';
const SHIELD='<path d="M8 2 13 4v3.6c0 3-2.1 5.4-5 6.4-2.9-1-5-3.4-5-6.4V4z"></path><path d="M5.8 8h4.4"></path>';
const MASKED=`<span class="msk" role="img" aria-label="已打码" title="已打码">${icon(SHIELD)}</span>`;

/**
 * Feedback page body: filters, a weekly chart, the entries with who wrote them (a person's initial, or Muse's spider for
 * an entry Muse wrote itself), a detail panel with the attachments, and the input box that stays at the bottom of the window.
 * The regions marked `data-live-part` are read again when an entry is written or handled through the console.
 * @param {{base:string,filter:{status:string,kind:string},counts:Record<string,number>,q:string,scan:{total:number,scanned:number,truncated:boolean},items:object[],selected:object|null,weeks:{label:string,bug:number,suggestion:number}[],csrf:string,canManage:boolean,logo:string,draft:string,attachmentHref:(id:string,index:number)=>string,notice?:string|null}} data `filter.status` is ''|new|planned|resolved, `filter.kind` ''|bug|suggestion; `counts` has gateway statuses plus `all`, over the search result; `q` is the search term; `scan` says how much of the box the search read; `weeks` run oldest first; each item carries `muse` and `masked` from feedback-intake.mjs; `draft` is the input box's request id; `notice` a refusal of the last send.
 * @returns {string} Page body.
 */
export function feedbackBody({base,filter,counts,q,scan,items,selected,weeks,csrf,canManage,logo,draft,attachmentHref,notice=null,paging=null}){
 // The page number stays while an entry is opened; a new filter starts again at page 1.
 const at=paging&&paging.number>1?String(paging.number):'';
 const page=`${base}/feedback`,link=changes=>page+query({status:filter.status,kind:filter.kind,q,page:at,...changes});
 const statuses=[['new','待看'],['planned','计划做'],['resolved','已解决'],['','全部']].map(([id,label])=>({label:`${label} ${number(id?counts[id]??0:counts.all??0)}`,on:filter.status===id,href:link({status:id,id:'',page:''})}));
 const kinds=[['','全部'],['bug','问题'],['suggestion','建议']].map(([id,label])=>({label,on:filter.kind===id,href:link({kind:id,id:'',page:''})}));
 const top=Math.max(1,...weeks.map(week=>Math.max(week.bug,week.suggestion)));
 const bars=weeks.map(week=>{const text=`${week.label} 问题 ${week.bug} · 建议 ${week.suggestion}`;
  return `<div role="img" aria-label="${escape(text)}" title="${escape(text)}"><span class="pair"><i style="height:${(week.bug/top*100).toFixed(1)}%;background:var(--accent)"></i><i style="height:${(week.suggestion/top*100).toFixed(1)}%;background:var(--amber)"></i></span><small>${escape(week.label)}</small></div>`;}).join('');
 const nameOf=item=>item.who?.name??item.username??'—';
 const who=item=>item.muse?`<img class="av mu" src="${escape(logo)}" alt="Muse">`:`<span class="av" style="background:${tint(nameOf(item))}" aria-hidden="true">${escape(initial(nameOf(item)))}</span>`;
 const writer=item=>`<span title="${escape(item.who?.title??'')}">${escape(nameOf(item))}${item.who?.place&&!item.muse?` · ${escape(item.who.place)}`:''}${item.who?.disabled&&!item.muse?' <span class="tag">已停用</span>':''}</span>`;
 const rows=items.map(item=>`<a class="fi" href="${escape(link({id:item.id}))}"${selected?.id===item.id?' aria-current="true"':''}>${who(item)}<span class="two"><b>${escape(item.title)}</b><span class="l">${dot(item.status,STATE[item.status]??item.status)}<span>${escape(KIND[item.category]??'其他')}</span>${writer(item)}<span>${escape(stamp(item.createdAt))}</span>${item.masked?MASKED:''}</span></span></a>`).join('');
 const files=(selected?.attachments??[]).map((file,index)=>{
  const href=escape(attachmentHref(selected.id,index)),name=escape(file?.name??''),size=escape(bytes(file?.size));
  return String(file?.type??'').startsWith('image/')?`<a class="pic" href="${href}" title="${name}"><img src="${href}" alt="${name}" loading="lazy"><span>${name}</span></a>`:`<a href="${href}" title="${name}"><span>${name}</span><small class="note">${size}</small></a>`;}).join('');
 // Who handled the entry and when. 「经 Muse」 marks a change made through Muse's console interface, so a person reading
 // the history can tell it from one typed in a browser; it says nothing about who was allowed to make it.
 const action=entry=>entry.action==='archive'?'归档':entry.action==='restore'?'恢复':STATE[entry.status]??entry.status;
 const handled=(selected?.history??[]).filter(entry=>entry&&typeof entry.at==='string').slice(-20);
 const history=handled.length?`<p class="note">处理记录</p><ul class="fh">${handled.map(entry=>`<li><span class="note">${escape(stamp(entry.at))}</span> ${escape(entry.byName??entry.by??'')} · ${escape(action(entry)??'')}${entry.via==='muse'?' · 经 Muse':''}${entry.reply?`<br><span class="note">${escape(String(entry.reply).split('\n')[0].slice(0,120))}</span>`:''}</li>`).join('')}</ul>`:'';
 const form=selected&&canManage?`<form method="post" action="${escape(page+'/update')}" data-feedback-change><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="id" value="${escape(selected.id)}"><input type="hidden" name="revision" value="${escape(selected.revision)}">
<select name="status" aria-label="状态">${Object.entries(STATE).map(([id,label])=>`<option value="${id}"${id===selected.status?' selected':''}>${label}</option>`).join('')}</select>
<textarea name="reply" maxlength="2000" aria-label="回复">${escape(selected.reply)}</textarea><div class="fsave"><button class="btn" type="submit" data-feedback-save disabled>保存</button><span class="note" data-feedback-unchanged>没有改动</span></div>
<noscript><style>[data-feedback-save]{display:none}</style><button class="btn" type="submit">保存</button></noscript></form>`:selected?.reply?`<p class="note">回复</p><p>${escape(selected.reply)}</p>`:'';
 const detail=selected?`<div class="card fd" data-live-part="detail" data-live="feedback"><span class="who">${who({...selected,muse:selected.muse})}<h2>${escape(selected.title)}</h2></span><span class="l1">${dot(selected.status,STATE[selected.status]??selected.status)}<span class="tag">${escape(KIND[selected.category]??'其他')}</span><span class="note">${writer(selected)} · ${escape(stamp(selected.createdAt))}</span>${selected.masked?MASKED:''}</span><p>${escape(selected.body)}</p>${files?`<div class="fa">${files}</div>`:''}${history}${form}</div>`:`<div class="card fd" data-live-part="detail" data-live="feedback"><p class="note">选一条查看</p></div>`;
 const kindsIn=[['bug','问题'],['suggestion','建议'],['other','其他']].map(([id,label])=>`<input type="radio" name="category" id="ck-${id}" value="${id}"${id==='suggestion'?' checked':''}><label for="ck-${id}">${label}</label>`).join('');
 const composer=`<form class="card cmp" method="post" action="${escape(page+'/new')}" data-composer><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="rid" value="${escape(draft)}">
<div class="cmpf" aria-live="polite"></div>
<div class="cmpr"><label class="cmpb" title="附件"><input type="file" multiple hidden aria-label="附件" accept="image/png,image/jpeg,image/webp,video/mp4,video/quicktime,video/webm,text/*,.log,.txt,.json,.md,.csv,.yml,.yaml,.jsonl">${icon(CLIP)}</label>
<textarea name="text" rows="1" maxlength="7600" required placeholder="写下问题或建议" aria-label="意见"></textarea>
<span class="cmpk" role="radiogroup" aria-label="类型">${kindsIn}</span><button class="cmpb cmps" type="submit" aria-label="发送" title="发送">${icon(SEND)}</button></div>
<span class="cmpn" role="status">${escape(notice??'')}</span></form><script src="${escape(base+'/assets/feedback.js')}" defer></script>`;
 // The gateway's list has no text search, so the console answers from the whole box it read (server.mjs); when it could
 // not read all of it, the note says how far the search went instead of letting a missing hit look like an absent entry.
 const search=`<form class="fsearch" role="search" method="get" action="${escape(page)}">${filter.status?`<input type="hidden" name="status" value="${escape(filter.status)}">`:''}${filter.kind?`<input type="hidden" name="kind" value="${escape(filter.kind)}">`:''}
<input type="search" name="q" value="${escape(q)}" placeholder="搜索标题、编号、提交人、正文" aria-label="搜索意见"><button class="btn" type="submit">搜索</button>${q?`<a class="btn" href="${escape(link({q:'',id:'',page:''}))}">清除</a>`:''}
${q?scan?.truncated?`<span class="note fscan">本次在最近 ${number(scan.scanned)} 条里搜（意见箱共 ${number(scan.total)} 条）；更早的记录请用编号直接打开。</span>`:`<span class="note fscan">搜索范围为全部 ${number(scan?.scanned??counts.all)} 条。</span>`:''}</form>`;
 return `<style>${FEEDBACK_CSS}</style><div class="fbx"><div class="head" data-live-part="head" data-live="feedback"><h1>意见</h1><span class="sp"></span>${seg(statuses,'状态')}${seg(kinds,'类型')}</div>
${search}
<div class="card chart" data-live-part="chart" data-live="feedback"><div class="leg"><span><i style="background:var(--accent)"></i>问题</span><span><i style="background:var(--amber)"></i>建议</span></div><div class="wk">${bars}</div></div>
<div class="split"><div class="card fbl" id="list" data-live-part="list" data-live="feedback">${rows||`<p class="note" style="padding:10px 12px">${q?'没有匹配的意见':'没有意见'}</p>`}${paging?pager({page:paging.number,pages:paging.pages,href:number=>link({page:number>1?String(number):'',id:''})}):''}</div>${detail}</div>
${composer}</div>`;
}

const bytes=size=>!Number.isFinite(size)?'':size>=1048576?(size/1048576).toFixed(1)+' MB':size>=1024?Math.round(size/1024)+' KB':size+' B';


/**
 * Skills page body: review queue (reviewers only), category chips and skill cards. The published catalog is all this
 * page reads, so a card shows the catalog's own description and the page says where a skill is installed and used.
 * @param {{base:string,catalog:{id:string,name:string,category:string,version:string,description?:string}[],pending:{id:string,name:string,publisher?:string,version?:string,createdAt?:string}[],category:string,canReview:boolean}} data `category` '' means all.
 * @returns {string} Page body.
 */
export function skillsBody({base,catalog,pending,category,canReview}){
 const counts=new Map();for(const item of catalog)counts.set(item.category||'其他',(counts.get(item.category||'其他')??0)+1);
 const chip=(id,label,count)=>`<a href="${escape(base+'/skills'+query({category:id}))}"${category===id?' aria-current="page"':''}>${escape(label)} ${number(count)}</a>`;
 const chips=chip('','全部',catalog.length)+[...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).map(([name,count])=>chip(name,name,count)).join('');
 const shown=category?catalog.filter(item=>(item.category||'其他')===category):catalog;
 const cards=shown.map(item=>`<div class="card sk"><span class="who"><span class="av sq" style="background:${tint(item.id)}" aria-hidden="true">${escape(initial(item.name))}</span><span class="two"><b>${escape(item.name)}</b><span>${escape(item.version?'v'+item.version:'')}</span></span></span><span><span class="tag">${escape(item.category||'其他')}</span></span>${item.description?`<p class="note desc">${escape(item.description)}</p>`:''}</div>`).join('');
 const queue=canReview?`<div class="card"><p class="st" style="margin:12px 16px 0">等待审核 · ${number(pending.length)}</p><div class="pend">${pending.length?pending.map(item=>`<a href="/market/manage"><span class="two" style="flex:1"><b>${escape(item.name)}</b><span>${escape([item.publisher,item.version?'v'+item.version:''].filter(Boolean).join(' · '))}</span></span>${dot('new','待审核')}</a>`).join(''):'<p class="note" style="padding:6px 8px">没有待审核</p>'}</div></div>`:'';
 return `<div class="head"><h1>技能</h1><span class="sp"></span>${canReview?`<a class="btn" href="/market/manage">${icon(ICONS.records)}管理</a>`:''}</div>${queue}
<p class="note skguide">这里只陈列；安装、更新和使用技能请在 Muse 客户端里打开「技能」。</p>
<div class="chips" role="group" aria-label="分类">${chips}</div>
<div class="grid3">${cards||'<p class="note">没有技能</p>'}</div>`;
}
