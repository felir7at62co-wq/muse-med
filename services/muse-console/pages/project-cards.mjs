/**
 * The 项目 page: one card per drama with its cover, name, progress bar and episodes made. Above them, the place shown
 * (全公司 / a company / a group) and a filter by step; the last card adds a drama. No script.
 */
import {escape,number,seg,tint} from '../html.mjs';
import {STEP_WORDS,stageOfRow} from '../project-view.mjs';
import {stageBar,projectTabHref,STAGE_CSS} from './project-head.mjs';

/**
 * Address of the cards.
 * @param {string} base Console path prefix.
 * @param {{at?:string,stage?:string,did?:string,e?:string}} [view] The place, the step filtered to (1–4) and what the last form did.
 * @returns {string} Page address.
 */
export function projectCardsHref(base,view={}){
 const params=new URLSearchParams(Object.entries(view).filter(([,value])=>value));
 return base+'/projects'+(params.size?'?'+params:'');
}

const cover=(row,link)=>link?`<img src="${escape(link.url)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
 :`<span aria-hidden="true" style="background:linear-gradient(160deg,color-mix(in srgb,${tint(row.name)} 22%,var(--card)),color-mix(in srgb,${tint(row.name)} 62%,var(--card)))">${escape([...row.name][0]??'')}</span>`;

/**
 * Page body.
 * @param {{base:string,place:ReturnType<typeof import('../project-data.mjs').projectsAt>,stage:string,covers:Map<string,{url:string}>,csrf:string,notice?:string,connected:boolean,tabs?:string}} data
 * The place and its rows, the step filtered to ('' for all), each drama's signed cover, the form token, what a refused
 * form said, whether generation records are copied, and the Muse/剧变 tabs when 剧变 is connected.
 * @returns {string} Page body.
 */
export function projectCardsBody({base,place,stage,covers,csrf,notice='',connected,tabs=''}){
 const rows=place.rows.map(row=>({row,step:stageOfRow(row)}));
 const crumbs=place.crumbs.map((crumb,index)=>{
  if(index<place.crumbs.length-1)return `<a href="${escape(projectCardsHref(base,{at:crumb.at,stage}))}">${escape(crumb.label)}</a><em>/</em>`;
  return place.below.length?`<button type="button" popovertarget="pj-places">${escape(crumb.label)}<i aria-hidden="true"></i></button>`:`<b>${escape(crumb.label)}</b>`;
 }).join('');
 const places=place.below.length?`<div id="pj-places" class="pjpop" popover>${place.below.map(item=>`<a href="${escape(projectCardsHref(base,{at:item.at,stage}))}">${escape(item.label)}<span>${number(item.count)}</span></a>`).join('')}</div>`:'';
 const filter=seg([['','全部'],...STEP_WORDS.map((word,index)=>[String(index+1),word])].map(([id,word])=>({label:`${word} <small>${number(id?rows.filter(item=>String(item.step.at)===id).length:rows.length)}</small>`,on:stage===id,href:projectCardsHref(base,{at:place.at,stage:id})})),'阶段');
 const cards=rows.filter(item=>!stage||String(item.step.at)===stage).map(({row,step})=>{
  const total=row.episodesPlanned,made=row.episodesMade;
  return `<a class="pjc" href="${escape(projectTabHref(base,row.name,'assets'))}"><span class="pjcv">${cover(row,covers.get(row.name))}</span><span class="pjcb"><b>${escape(row.name)}</b>${stageBar(step)}
<span class="pjep"><span><i style="width:${total?Math.min(100,100*made/total).toFixed(1):0}%"></i></span>${number(made)}${total?'/'+number(total):''} 集</span></span></a>`;
 }).join('');
 return `<style>${PROJECT_CARDS_CSS}</style><div class="head"><h1 class="pjcr">${crumbs}</h1>${tabs}<span class="sp"></span>${filter}</div>${places}
${notice?`<p class="note" role="status" style="color:var(--danger)">${escape(notice)}</p>`:''}${connected?'':'<p class="note">生成记录还没接上</p>'}
<div class="pjg">${cards}<button type="button" class="pjc pjadd" popovertarget="pj-new"><span aria-hidden="true">＋</span>新项目</button></div>
<form id="pj-new" class="pjpop pjnew" popover method="post" action="${escape(base)}/projects/new"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="at" value="${escape(place.at)}"><input name="name" maxlength="100" required placeholder="剧名" aria-label="剧名" autofocus><button class="btn">新建</button></form>`;
}

/** Styles of the cards. */
export const PROJECT_CARDS_CSS=STAGE_CSS+`.pjcr{display:flex;align-items:center;gap:8px}.pjcr a{color:var(--ink2);text-decoration:none;font-weight:500}.pjcr a:hover{color:var(--ink)}.pjcr em{font-style:normal;color:var(--line2);font-weight:400}.pjcr b{font-weight:600}
.pjcr button{display:inline-flex;align-items:center;gap:6px;border:0;padding:0;background:none;color:inherit;font:inherit;cursor:pointer}.pjcr button i{width:7px;height:7px;border:solid var(--ink2);border-width:0 1.5px 1.5px 0;transform:rotate(45deg);margin-top:-4px}
.seg small{margin-left:5px;font-size:inherit;opacity:.6}
.pjg{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:16px;margin-top:14px}
.pjc{display:flex;flex-direction:column;min-width:0;border:.5px solid var(--rim);border-radius:16px;background:var(--card);box-shadow:var(--shadow);overflow:hidden;text-decoration:none;color:inherit;transition:transform .15s,border-color .15s}
.pjc:hover{border-color:var(--line2);transform:translateY(-1px)}
.pjcv{display:block;aspect-ratio:2/1;background:var(--hover);overflow:hidden}.pjcv img{display:block;width:100%;height:100%;object-fit:cover}.pjcv>span{display:grid;place-items:center;width:100%;height:100%;font-size:34px;font-weight:600;color:#fff}
.pjcb{display:flex;flex-direction:column;align-items:flex-start;gap:6px;padding:12px 14px 14px;min-width:0}.pjcb>b{max-width:100%;font-size:15px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pjep{display:flex;align-items:center;gap:8px;align-self:stretch;margin-top:4px;font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums;white-space:nowrap}.pjep>span{flex:1;height:4px;border-radius:999px;background:var(--hover);overflow:hidden}.pjep>span i{display:block;height:100%;background:var(--accent)}
.pjadd{align-items:center;justify-content:center;gap:6px;min-height:180px;border:1.5px dashed var(--line2);background:none;box-shadow:none;color:var(--ink2);font:inherit;cursor:pointer}.pjadd span{font-size:22px;line-height:24px}.pjadd:hover{color:var(--accent);border-color:var(--accent)}
.pjpop{margin:auto;padding:8px;border:.5px solid var(--rim);border-radius:14px;background:var(--card);color:var(--ink);box-shadow:0 20px 60px -10px rgba(0,0,0,.35)}.pjpop::backdrop{background:rgba(20,20,20,.12)}
#pj-places:popover-open{display:flex;flex-direction:column;min-width:220px;max-height:70vh;overflow:auto}#pj-places a{display:flex;justify-content:space-between;gap:24px;padding:8px 12px;border-radius:9px;color:inherit;text-decoration:none}#pj-places a:hover{background:var(--hover)}#pj-places span{color:var(--ink2);font-variant-numeric:tabular-nums}
/* Under the place's name where the browser can anchor it, else in the middle of the window. */
.pjcr button{anchor-name:--pj-place}@supports (position-anchor:--pj-place){#pj-places{position-anchor:--pj-place;inset:auto;top:anchor(bottom);left:anchor(left);margin:6px 0 0}}
.pjnew:popover-open{display:flex;gap:8px;padding:12px}.pjnew input{width:min(260px,60vw);height:34px;padding:0 10px;border:.5px solid var(--line2);border-radius:9px;background:var(--main);color:var(--ink);font:inherit}
@media (prefers-reduced-motion:reduce){.pjc{transition:none}.pjc:hover{transform:none}}
@media (max-width:760px){.pjg{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.pjcb{padding:10px 10px 12px}.pjcb>b{font-size:14px}}`;
