/**
 * The 项目 page: the 新项目 card, then one card per drama, newest made first, with its cover, name, the day it was made and
 * its progress. Above them, a search by project or drama name and by the day or days made, and a filter by step. No script.
 */
import {escape,number,seg,tint} from '../html.mjs';
import {todayOf} from '../tasks.mjs';
import {STEP_WORDS,stageOfRow} from '../project-view.mjs';
import {stageBar,projectTabHref,STAGE_CSS} from './project-head.mjs';

/**
 * Address of the cards.
 * @param {string} base Console path prefix.
 * @param {{q?:string,from?:string,to?:string,stage?:string,e?:string}} [view] The search, the days made, the step filtered
 *  to (1–4) and what the last form did.
 * @returns {string} Page address.
 */
export function projectCardsHref(base,view={}){
 const params=new URLSearchParams(Object.entries(view).filter(([,value])=>value));
 return base+'/projects'+(params.size?'?'+params:'');
}

const cover=(row,link)=>link?`<img src="${escape(link.url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
 :`<span aria-hidden="true" style="background:linear-gradient(160deg,color-mix(in srgb,${tint(row.name)} 22%,var(--card)),color-mix(in srgb,${tint(row.name)} 62%,var(--card)))">${escape([...row.name][0]??'')}</span>`;

/**
 * A card's progress (owner 12-11): the step it is on, then the asset pictures made and the episodes with a video out of
 * those planned, each left out while it is nothing.
 * @param {object} row A row of `projectTableOf`.
 * @param {{at:number,done:boolean,word:string}} step From `stageOfRow`.
 * @returns {string} HTML.
 */
function progressOf(row,step){
 const planned=row.episodesPlanned,episodes=row.episodesMade||planned?`${number(row.episodesMade)}${planned?'/'+number(planned):''} 集`:'';
 const said=[row.assetPictures?`资产图 ${number(row.assetPictures)} 张`:'',episodes?'出片 '+episodes:''].filter(Boolean).join('，');
 const shown=[row.assetPictures?`${number(row.assetPictures)} 图`:'',episodes].filter(Boolean).join(' · ');
 return `<span class="pjpr">${stageBar(step)}${shown?`<span class="pjn" title="${escape(said)}">${shown}</span>`:''}</span>`;
}

// The day a drama was made, as a card says it: month and day, the year too when it is not this year's.
const madeDay=(at,thisYear)=>{const day=todayOf(at),[year,month,date]=day.split('-');return {day,text:(year===thisYear?'':year+'/')+Number(month)+'/'+Number(date)};};

/**
 * Page body.
 * @param {{base:string,rows:object[],q:string,days?:{from:string,to:string}|null,stage:string,covers:Map<string,{url:string}>,csrf:string,notice?:string,connected:boolean,now?:number}} data
 * The rows found, newest first; the search, the days made (null for any day) and the step filtered to ('' for all);
 * each drama's signed cover; the form token; what a refused form said; whether generation records are copied; and the
 * time now, for the year.
 * @returns {string} Page body.
 */
export function projectCardsBody({base,rows:found,q,days=null,stage,covers,csrf,notice='',connected,now=Date.now()}){
 const rows=found.map(row=>({row,step:stageOfRow(row)})),thisYear=todayOf(now).slice(0,4);
 const from=days?.from??'',to=days&&days.to!==days.from?days.to:'';
 const search=`<form class="pjq" method="get" action="${escape(base)}/projects" role="search">${stage?`<input type="hidden" name="stage" value="${escape(stage)}">`:''}<input type="search" name="q" value="${escape(q)}" placeholder="搜项目或剧名" aria-label="搜项目或剧名">
<span class="pjd"><span>建于</span><input type="date" name="from" value="${escape(from)}" aria-label="建于哪天，或从哪天起"><span>–</span><input type="date" name="to" value="${escape(to)}" aria-label="到哪天"></span><button class="btn">筛选</button>${days?`<a class="pjx" href="${escape(projectCardsHref(base,{q,stage}))}">清除日期</a>`:''}</form>`;
 const filter=seg([['','全部'],...STEP_WORDS.map((word,index)=>[String(index+1),word])].map(([id,word])=>({label:`${word} <small>${number(id?rows.filter(item=>String(item.step.at)===id).length:rows.length)}</small>`,on:stage===id,href:projectCardsHref(base,{q,from,to,stage:id})})),'阶段');
 const cards=rows.filter(item=>!stage||String(item.step.at)===stage).map(({row,step})=>{const made=madeDay(row.createdAt,thisYear);
  return `<a class="pjc" href="${escape(projectTabHref(base,row.name,'assets'))}"><span class="pjcv">${cover(row,covers.get(row.name))}</span><span class="pjcb"><span class="pjnm"><b>${escape(row.name)}</b><time datetime="${made.day}" title="${made.day} 建">${made.text}</time></span>${progressOf(row,step)}</span></a>`;}).join('');
 const missing=q?`没有找到「${escape(q)}」${days?'，在这些日子建的里面':''}`:'这些日子没有建项目';
 return `<style>${PROJECT_CARDS_CSS}</style><div class="head">${search}<span class="sp"></span>${filter}</div>
${notice?`<p class="note" role="status" style="color:var(--danger)">${escape(notice)}</p>`:''}${connected?'':'<p class="note">生成记录还没接上</p>'}${(q||days)&&!cards?`<p class="note">${missing}</p>`:''}
<div class="pjg"><button type="button" class="pjc pjadd" popovertarget="pj-new"><span aria-hidden="true">＋</span>新项目</button>${cards}</div>
<form id="pj-new" class="pjpop pjnew" popover method="post" action="${escape(base)}/projects/new"><input type="hidden" name="csrf" value="${escape(csrf)}"><input name="name" maxlength="100" required placeholder="剧名" aria-label="剧名" autofocus><button class="btn">新建</button></form>`;
}

/** Styles of the cards. */
export const PROJECT_CARDS_CSS=STAGE_CSS+`.pjq input[type=search]{width:min(240px,52vw);height:34px;padding:0 12px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit}
.seg small{margin-left:5px;font-size:inherit;opacity:.6}
.pjg{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:16px;margin-top:14px}
.pjc{display:flex;flex-direction:column;min-width:0;border:.5px solid var(--rim);border-radius:16px;background:var(--card);box-shadow:var(--shadow);overflow:hidden;text-decoration:none;color:inherit;transition:transform .15s,border-color .15s}
.pjc:hover{border-color:var(--line2);transform:translateY(-1px)}
.pjcv{display:block;aspect-ratio:2/1;background:var(--hover);overflow:hidden}.pjcv img{display:block;width:100%;height:100%;object-fit:cover}.pjcv>span{display:grid;place-items:center;width:100%;height:100%;font-size:34px;font-weight:600;color:#fff}
.pjcb{display:flex;flex-direction:column;align-items:flex-start;gap:6px;padding:12px 14px 14px;min-width:0}
.pjnm{display:flex;align-items:baseline;gap:8px;align-self:stretch;min-width:0}.pjnm b{flex:1;min-width:0;font-size:15px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pjnm time{flex:none;font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums}
.pjq{display:flex;align-items:center;flex-wrap:wrap;gap:8px}.pjd{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--ink2)}.pjd input{height:34px;padding:0 8px;border-radius:10px;border:.5px solid var(--line2);background:var(--card);color:var(--ink);font:inherit;font-size:13px}.pjx{font-size:13px;color:var(--ink2)}
.pjpr{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px 10px;align-self:stretch}.pjn{font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums;white-space:nowrap}
.pjadd{align-items:center;justify-content:center;gap:6px;min-height:180px;border:1.5px dashed var(--line2);background:none;box-shadow:none;color:var(--ink2);font:inherit;cursor:pointer}.pjadd span{font-size:22px;line-height:24px}.pjadd:hover{color:var(--accent);border-color:var(--accent)}
.pjpop{margin:auto;padding:8px;border:.5px solid var(--rim);border-radius:14px;background:var(--card);color:var(--ink);box-shadow:0 20px 60px -10px rgba(0,0,0,.35)}.pjpop::backdrop{background:rgba(20,20,20,.12)}
.pjnew:popover-open{display:flex;gap:8px;padding:12px}.pjnew input{width:min(260px,60vw);height:34px;padding:0 10px;border:.5px solid var(--line2);border-radius:9px;background:var(--main);color:var(--ink);font:inherit}
@media (prefers-reduced-motion:reduce){.pjc{transition:none}.pjc:hover{transform:none}}
@media (max-width:760px){.pjq{flex:1 1 100%}.pjq input[type=search]{width:100%}.pjd{flex:1 1 auto}.pjd input{flex:1 1 0;min-width:0}.pjg{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.pjcb{padding:10px 10px 12px}.pjnm b{font-size:14px}}`;
