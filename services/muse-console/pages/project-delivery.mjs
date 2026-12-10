/**
 * A drama's 交付 tab: the eight things it delivers as labels on one sliding track, and below them what the console holds
 * of the chosen one. A dot on each label says whether there is anything yet.
 *
 * Without a script each label is a link; `assets/delivery.js` switches in place, slides the white block under the chosen
 * label and moves with the left and right keys.
 */
import {escape,number} from '../html.mjs';

/** The eight things a drama delivers, in the order their labels show. */
export const DELIVERABLES=Object.freeze(['海报','资产截图','精彩片段','剧本 & 简介','AI 工程文件','剪辑工程文件','协议','AI 制作视频']);

/**
 * The tab below the drama's head.
 * @param {{base:string,name:string,chosen:number,posters:string[],thumbs:Map<string,{url:string}>,fulls:Map<string,{url:string}>,script:{id:number,title:string,episodes:number}|null}} data
 * Which label is chosen (0–7), the drama's poster pictures with their signed links, and its script in the library.
 * @returns {string} HTML.
 */
export function projectDeliveryPage({base,name,chosen,posters,thumbs,fulls,script}){
 const shown=posters.filter(ref=>thumbs.get(ref));
 const content=DELIVERABLES.map(()=>'');
 content[0]=shown.length?`<div class="pdv-posters">${shown.map(ref=>{const image=`<img src="${escape(thumbs.get(ref).url)}" alt="${escape(name)}" loading="lazy" referrerpolicy="no-referrer">`,full=fulls.get(ref);
  return full?`<a href="${escape(full.url)}" target="_blank" rel="noopener noreferrer">${image}</a>`:`<span>${image}</span>`;}).join('')}</div>`:'';
 content[3]=script?`<a class="btn" href="${escape(base+'/scripts/'+script.id)}">${escape(script.title)} · ${number(script.episodes)} 集</a>`:'';
 const ready=content.filter(Boolean).length;
 const labels=DELIVERABLES.map((label,index)=>`<a role="tab" id="pdv-tab-${index}" aria-controls="pdv-${index}" aria-selected="${index===chosen}" href="${escape(base+'/delivery?'+new URLSearchParams({p:name,d:String(index)}))}"><i${content[index]?'':' class="no"'}></i>${escape(label)}</a>`).join('');
 const panels=content.map((html,index)=>`<div class="card pdv-panel" role="tabpanel" id="pdv-${index}" aria-labelledby="pdv-tab-${index}"${index===chosen?'':' hidden'}>${html||'<p class="note">还没有</p>'}</div>`).join('');
 return `<style>${PROJECT_DELIVERY_CSS}</style><div class="pdv-top"><div class="pdv-slider" role="tablist" aria-label="交付"><span class="pdv-thumb" aria-hidden="true"></span>${labels}</div><span class="sp"></span>
<span class="pdv-ring" role="img" aria-label="齐了 ${ready} 样，共 ${DELIVERABLES.length} 样"><svg width="26" height="26" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15" fill="none" stroke="var(--hover)" stroke-width="5"/><circle cx="18" cy="18" r="15" fill="none" stroke="var(--green)" stroke-width="5" stroke-dasharray="${(ready/DELIVERABLES.length*94.2).toFixed(1)} 94.2" transform="rotate(-90 18 18)"/></svg>${ready}/${DELIVERABLES.length}</span></div>${panels}`;
}

/** Styles of the tab. */
export const PROJECT_DELIVERY_CSS=`.pdv-top{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin:14px 0 10px}
.pdv-slider{position:relative;display:flex;gap:2px;max-width:100%;padding:3px;border-radius:12px;background:var(--hover);overflow-x:auto;scrollbar-width:none}.pdv-slider::-webkit-scrollbar{display:none}
.pdv-slider a{position:relative;z-index:1;flex:none;display:inline-flex;align-items:center;gap:6px;padding:6px 14px;border-radius:9px;color:var(--ink2);text-decoration:none;white-space:nowrap;transition:color .2s}.pdv-slider a:hover{color:var(--ink)}
.pdv-slider a[aria-selected=true]{color:var(--ink);font-weight:600;background:var(--thumb);box-shadow:var(--thumb-shadow)}
.pdv-slider i{width:6px;height:6px;border-radius:50%;background:var(--green)}.pdv-slider i.no{background:none;box-shadow:inset 0 0 0 1.5px var(--ink2)}
.pdv-thumb{display:none;position:absolute;left:0;top:3px;bottom:3px;border-radius:9px;background:var(--thumb);box-shadow:var(--thumb-shadow);transition:transform .32s cubic-bezier(.3,.8,.2,1),width .32s cubic-bezier(.3,.8,.2,1)}
.pdv-slider.slides .pdv-thumb{display:block}.pdv-slider.slides a[aria-selected=true]{background:none;box-shadow:none}
.pdv-ring{display:inline-flex;align-items:center;gap:8px;font-weight:600;font-variant-numeric:tabular-nums}
.pdv-panel{padding:14px 16px}.pdv-panel[hidden]{display:none}
.pdv-posters{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end}.pdv-posters a,.pdv-posters span{display:block;border-radius:8px;overflow:hidden;background:var(--hover)}.pdv-posters img{display:block;height:220px;width:auto;max-width:100%}
@media (prefers-reduced-motion:reduce){.pdv-thumb{transition:none}}
@media (max-width:760px){.pdv-posters img{height:160px}}`;
