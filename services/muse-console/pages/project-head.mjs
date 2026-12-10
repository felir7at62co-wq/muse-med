/**
 * The top of a drama's pages (资产 · 视频生成 · 交付): back to the cards, the name over its progress bar, the three tabs, and
 * the viewer's own money left. The progress bar is also what each card on the 项目 page shows.
 */
import {escape,seg,icon} from '../html.mjs';

const TABS=[['assets','资产','/assets'],['video','视频生成','/workbench'],['delivery','交付','/delivery']];
const fen=value=>'¥'+(value/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});

/**
 * Address of one tab of a drama.
 * @param {string} base Console path prefix.
 * @param {string} name Drama title.
 * @param {'assets'|'video'|'delivery'} tab The tab.
 * @returns {string} Page address.
 */
export const projectTabHref=(base,name,tab)=>base+TABS.find(([id])=>id===tab)[2]+'?p='+encodeURIComponent(name);

/**
 * Four short bars, 剧本 · 资产 · 出片 · 交付, with the current one in words.
 * @param {{at:number,done:boolean,word:string}} stage From `stageOfRow`.
 * @returns {string} HTML.
 */
export const stageBar=stage=>`<span class="pjs" role="img" aria-label="${escape(stage.word)}">${[1,2,3,4].map(step=>`<i class="${stage.done||step<stage.at?'done':step===stage.at?'on':''}"></i>`).join('')}<b>${escape(stage.word)}</b></span>`;

/**
 * The head of a drama's pages.
 * @param {{base:string,name:string,tab?:'assets'|'video'|'delivery'|null,stage?:{at:number,done:boolean,word:string}|null,me?:{left_fen:number,total_fen:number}|null}} data
 * The tab the page is (none on 总览), the drama's step when the project table has it, and the viewer's own money when it
 * could be read.
 * @returns {string} HTML, with its styles.
 */
export function projectHead({base,name,tab=null,stage=null,me=null}){
 const money=me&&Number.isFinite(me.left_fen)&&Number.isFinite(me.total_fen)?`<span class="pjm">额度剩 <b>${fen(me.left_fen)}</b><span><i style="width:${me.total_fen>0?Math.max(0,Math.min(100,Math.round(100*me.left_fen/me.total_fen))):0}%"></i></span></span>`:'';
 return `<style>${PROJECT_HEAD_CSS}</style><div class="head pjh"><a class="pjback" href="${escape(base+'/projects')}" aria-label="回项目">${icon('<path d="M10 3.5 5.5 8l4.5 4.5"></path>')}</a><div class="pjt"><h1>${escape(name)}</h1>${stage?stageBar(stage):''}</div>
${seg(TABS.map(([id,label])=>({label,on:id===tab,href:projectTabHref(base,name,id)})),'项目')}<span class="sp"></span>${money}</div>`;
}

/** Styles of the progress bar. */
export const STAGE_CSS=`.pjs{display:inline-flex;align-items:center;gap:3px}.pjs i{display:block;width:16px;height:4px;border-radius:999px;background:var(--hover)}.pjs i.on{background:var(--accent)}.pjs i.done{background:color-mix(in srgb,var(--accent) 45%,transparent)}.pjs b{font-weight:500;font-size:12px;margin-left:6px;white-space:nowrap;color:var(--ink2)}`;
const PROJECT_HEAD_CSS=STAGE_CSS+`.pjh{gap:12px}.pjback{width:32px;height:32px;flex:none;display:grid;place-items:center;border-radius:9px;border:.5px solid var(--line2);background:var(--card);color:var(--ink)}.pjback:hover{background:var(--hover)}
.pjt{display:flex;flex-direction:column;gap:2px;min-width:0;margin-right:6px}.pjt h1{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:min(60vw,420px)}
.pjm{display:inline-flex;align-items:center;gap:8px;font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums;white-space:nowrap}.pjm b{color:var(--ink);font-weight:600}.pjm>span{display:block;width:64px;height:4px;border-radius:999px;background:var(--hover);overflow:hidden}.pjm>span i{display:block;height:100%;background:var(--accent)}`;
