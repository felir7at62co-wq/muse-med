/**
 * The top of a drama's pages (资产 · 视频生成 · 交付): back to the cards, the 剧名 over its progress bar, what it is made
 * with (its video project at the gateway) and what it cost, the three tabs, and the viewer's own money left. Someone who
 * may change the drama renames it by double-clicking the 剧名 (assets/project.js) and changes the video model, 清晰度, 尺寸 and 时长 from
 * the line under it (owner 12-11); the money opens who made the drama's pictures and videos and what each spent. The
 * progress bar is also what each card on the 项目 page shows.
 */
import {escape,seg,icon,number,tint,initial} from '../html.mjs';
import {projectSetForm,madeWith,PROJECT_FORM_CSS} from './project-new.mjs';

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
 * @param {{base:string,hideArchived?:boolean,name:string,tab?:'assets'|'video'|'delivery'|null,stage?:{at:number,done:boolean,word:string}|null,me?:{left_fen:number,total_fen:number}|null,
 *  row?:{name:string,label:string,version:number,mayEdit:boolean}|null,
 *  edit?:{made:ReturnType<typeof import('../video-models.mjs').madeOf>|null,spend?:{word:string,records:string,fen:number,unpriced:number,people:{account:string,name:string,images:number,videos:number,fen:number|null,unpriced:number}[]}|null,
 *  csrf?:string,models?:object[]|null,back?:string,script?:string,notice?:string}|null}} data
 * The tab the page is (none on 总览), the drama's step when the project table has it, the viewer's own money when it
 * could be read, the drama's project-table row, what it is made with (null when the gateway could not say), who made its
 * pictures and videos and what the viewer may see of their money (with what to call that money and where its records
 * are) and — for a viewer who may change the drama — what changing it takes: the form token, the video models (null when
 * unread), this page's address, the page script and what a refused change said.
 * @returns {string} HTML, with its styles.
 */
export function projectHead({base,hideArchived=false,name,tab=null,stage=null,me=null,row=null,edit=null}){
 const money=me&&Number.isFinite(me.left_fen)&&Number.isFinite(me.total_fen)?`<span class="pjm">额度剩 <b>${fen(me.left_fen)}</b><span><i style="width:${me.total_fen>0?Math.max(0,Math.min(100,Math.round(100*me.left_fen/me.total_fen))):0}%"></i></span></span>`:'';
 const may=!!row?.mayEdit&&!!edit?.csrf,made=edit?.made??null,label=row?.label??name;
 const title=may?`<h1 class="pjrn" data-pj-rename="${escape(row.name)}" data-pj-version="${row.version}" data-pj-csrf="${escape(edit.csrf)}" data-pj-action="${escape(base+'/projects/edit')}" title="双击改剧名">${escape(label)}</h1>`:`<h1>${escape(label)}</h1>`;
 const madeLine=row&&made?(may?`<button class="pjw" type="button" popovertarget="pj-set">${escape(madeWith(made))}</button>`:`<span class="pjw">${escape(madeWith(made))}</span>`):'';
 const spend=edit?.spend?.people.length?edit.spend:null;
 const spendLine=spend?`<button class="pjw" type="button" popovertarget="pj-spend">${escape(spend.word)} ${spend.unpriced?'至少 ':''}${fen(spend.fen)}</button>`:'';
 const tabs=hideArchived?TABS.filter(([id])=>id!=='video'):TABS;
 return `<style>${PROJECT_HEAD_CSS}</style><div class="head pjh"><a class="pjback" href="${escape(hideArchived?base:base+'/projects')}" aria-label="${hideArchived?'回管理台':'回项目'}">${icon('<path d="M10 3.5 5.5 8l4.5 4.5"></path>')}</a><div class="pjt">${title}<span class="pjl">${stage?stageBar(stage):''}${madeLine}${spendLine}</span></div>
${seg(tabs.map(([id,label])=>({label,on:id===tab,href:projectTabHref(base,name,id)})),'项目')}<span class="sp"></span>${money}</div>
${edit?.notice?`<p class="note pjsay" role="status" style="color:var(--danger)">${escape(edit.notice)}</p>`:'<p class="note pjsay" role="status" hidden></p>'}
${spend?spendList(spend):''}${may&&made?projectSetForm({base,csrf:edit.csrf,name:row.name,made,models:edit.models,back:edit.back}):''}${may?`<script src="${escape(edit.script)}" defer></script>`:''}`;
}

// Who made the drama's pictures and videos, and what each spent where the viewer may see it, in a popover.
const spendList=spend=>`<div id="pj-spend" class="pjpop pjsp" popover>${spend.people.map(person=>`<div class="pjsr"><span class="av" style="background:${tint(person.account)}" aria-hidden="true">${escape(initial(person.name))}</span><b>${escape(person.name)}</b>
<span class="pjsn">${[person.images?`图 ${number(person.images)}`:'',person.videos?`视频 ${number(person.videos)}`:''].filter(Boolean).join(' · ')}</span><span class="pjsf">${person.fen===null?'—':(person.unpriced?'至少 ':'')+fen(person.fen)}</span></div>`).join('')}
<p class="note pjsx">只算经我们网关生成的，剧变网页上生成的不在里面 · <a href="${escape(spend.records)}">生成记录</a></p></div>`;

/** Styles of the progress bar. */
export const STAGE_CSS=`.pjs{display:inline-flex;align-items:center;gap:3px}.pjs i{display:block;width:16px;height:4px;border-radius:999px;background:var(--hover)}.pjs i.on{background:var(--accent)}.pjs i.done{background:color-mix(in srgb,var(--accent) 45%,transparent)}.pjs b{font-weight:500;font-size:12px;margin-left:6px;white-space:nowrap;color:var(--ink2)}`;
const PROJECT_HEAD_CSS=STAGE_CSS+PROJECT_FORM_CSS+`.pjl{display:flex;align-items:center;gap:10px;min-width:0}.pjw{flex:none;padding:0;border:0;background:none;color:var(--ink2);font:inherit;font-size:12px;white-space:nowrap}
button.pjw{cursor:pointer}button.pjw:hover{color:var(--accent)}
.pjsp:popover-open{display:flex;flex-direction:column;gap:2px;padding:10px;width:min(420px,calc(100vw - 32px));max-height:min(70vh,560px);overflow:auto}
.pjsr{display:grid;grid-template-columns:auto minmax(0,1fr) auto auto;align-items:center;gap:10px;padding:6px 8px;border-radius:10px}.pjsr:hover{background:var(--hover)}
.pjsr b{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pjsn{font-size:12px;color:var(--ink2);white-space:nowrap}.pjsf{min-width:76px;text-align:right;font-variant-numeric:tabular-nums;font-weight:600}
.pjsx{margin:6px 8px 2px;font-size:12px}.pjsx a{color:var(--accent)}.pjrn{cursor:text}.pjrn input{width:min(60vw,420px);font:inherit;color:inherit;padding:0 6px;margin:0 -7px;border:.5px solid var(--accent);border-radius:8px;background:var(--main)}
.pjsay{display:flex;align-items:center;gap:8px;margin:-4px 0 10px}.pjsay[hidden]{display:none}.pjsay button{padding:0;border:0;background:none;color:var(--accent);font:inherit;cursor:pointer}
.pjh{gap:12px}.pjback{width:32px;height:32px;flex:none;display:grid;place-items:center;border-radius:9px;border:.5px solid var(--line2);background:var(--card);color:var(--ink)}.pjback:hover{background:var(--hover)}
.pjt{display:flex;flex-direction:column;gap:2px;min-width:0;margin-right:6px}.pjt h1{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:min(60vw,420px)}
.pjm{display:inline-flex;align-items:center;gap:8px;font-size:12px;color:var(--ink2);font-variant-numeric:tabular-nums;white-space:nowrap}.pjm b{color:var(--ink);font-weight:600}.pjm>span{display:block;width:64px;height:4px;border-radius:999px;background:var(--hover);overflow:hidden}.pjm>span i{display:block;height:100%;background:var(--accent)}`;
