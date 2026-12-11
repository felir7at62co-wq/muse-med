/**
 * Making a drama and setting what it is made with (owner 12-11): 剧名, the video model and 剧种 are asked before a drama is
 * made, from the 项目 page and from a 任务表 row alike, and the drama's pages change the model and 剧种 afterwards. Both
 * are kept on the drama's video project at the gateway; 剧种 is asked only of a gateway that keeps it. The models are the
 * gateway's list; when it cannot be read the drama is made with 先不定 and its pages say so.
 */
import {escape} from '../html.mjs';
import {videoModelName,MEDIUMS} from '../video-models.mjs';

const hidden=(name,value)=>`<input type="hidden" name="${name}" value="${escape(value)}">`;

/**
 * The model choices: every usable model with its price, the ones the gateway lists as unusable greyed out, and 先不定 when
 * none can be chosen. The drama's own model stays listed when the gateway no longer has it.
 * @param {{id:string,name:string,usable:boolean,reason:string,price:string}[]|null} models From `videoModelsOf`; null when the list could not be read.
 * @param {string|null} chosen The model chosen now; null picks the first usable one, or 未定 when `open`.
 * @param {boolean} [open] Offer 未定 first, for a drama whose model nobody has chosen yet.
 * @returns {string} Options.
 */
function modelOptions(models,chosen,open=false){
 const list=models??[],usable=list.filter(model=>model.usable),pick=chosen??(open?'':usable[0]?.id??'');
 const own=chosen&&!list.some(model=>model.id===chosen)?`<option value="${escape(chosen)}" selected>${escape(videoModelName(chosen))}</option>`:'';
 const options=list.map(model=>model.usable
  ?`<option value="${escape(model.id)}"${model.id===pick?' selected':''}>${escape(model.name)}${model.price?' · '+escape(model.price):''}</option>`
  :`<option value="${escape(model.id)}" disabled title="${escape(model.reason)}">${escape(model.name)} · 暂不可用</option>`).join('');
 const none=open&&!chosen?'<option value="" selected>未定</option>':usable.length||own?'':`<option value="" selected>先不定${models===null?'（模型清单没读到）':''}</option>`;
 return none+own+options;
}

// 剧种 as two choices; `chosen` null leaves both open, so whoever makes the drama picks one.
const mediumChoices=(chosen,required)=>`<span class="pjr" role="radiogroup" aria-label="剧种">${Object.entries(MEDIUMS).map(([value,word],index)=>
 `<label><input type="radio" name="medium" value="${value}"${value===chosen?' checked':''}${required&&index===0?' required':''}><span>${escape(word)}</span></label>`).join('')}</span>`;

/**
 * The form that makes a drama, in a popover opened by any button with `popovertarget="pj-new"`; a button with
 * `data-pj-name` (and `data-pj-task`, a 任务表 row) fills 剧名 in first (assets/project.js).
 * @param {{base:string,csrf:string,models:object[]|null,mediums?:boolean}} data Console path prefix, form token, the video models (null
 * when unread) and whether the gateway keeps 剧种.
 * @returns {string} HTML.
 */
export function projectNewForm({base,csrf,models,mediums=false}){
 const anyModel=(models??[]).some(model=>model.usable);
 return `<form id="pj-new" class="pjpop pjform" popover method="post" action="${escape(base)}/projects/new">${hidden('csrf',csrf)}${hidden('task','')}
<label class="pjf"><span>剧名</span><input name="name" maxlength="100" required autocomplete="off" autofocus></label>
<label class="pjf"><span>视频模型</span><select name="video"${anyModel?' required':''}>${modelOptions(models,null)}</select></label>
${mediums?`<div class="pjf"><span>剧种</span>${mediumChoices(null,true)}</div>`:''}
<div class="pjfb"><button class="btn ghost" type="button" popovertarget="pj-new" popovertargetaction="hide">取消</button><button class="btn pri">新建</button></div></form>`;
}

/**
 * The form that changes a drama's video model and 剧种, in a popover opened from the drama's head.
 * @param {{base:string,csrf:string,name:string,made:ReturnType<typeof import('../video-models.mjs').madeOf>,models:object[]|null,back:string}} data
 * Console path prefix, form token, the drama, what it is made with now, the video models (null when unread) and the page to
 * come back to.
 * @returns {string} HTML.
 */
export function projectSetForm({base,csrf,name,made,models,back}){
 return `<form id="pj-set" class="pjpop pjform" popover method="post" action="${escape(base)}/projects/made">${hidden('csrf',csrf)}${hidden('name',name)}${hidden('back',back)}
<label class="pjf"><span>视频模型</span><select name="video">${modelOptions(models,made.video,true)}</select></label>
${made.mediums?`<div class="pjf"><span>剧种</span>${mediumChoices(made.medium,false)}</div>`:''}
<div class="pjfb"><button class="btn ghost" type="button" popovertarget="pj-set" popovertargetaction="hide">取消</button><button class="btn pri">保存</button></div></form>`;
}

/**
 * What a drama is made with, as its head shows it: the model and, where the gateway keeps it, 剧种; 未定 for either not
 * chosen.
 * @param {{video:string|null,medium:string|null,mediums:boolean}} made From `madeOf`.
 * @returns {string} Words.
 */
export const madeWith=made=>[made.video?videoModelName(made.video):'视频模型未定',...made.mediums?[made.medium?MEDIUMS[made.medium]:'剧种未定']:[]].join(' · ');

/** Styles of both forms. */
export const PROJECT_FORM_CSS=`.pjpop{margin:auto;padding:8px;border:.5px solid var(--rim);border-radius:14px;background:var(--card);color:var(--ink);box-shadow:0 20px 60px -10px rgba(0,0,0,.35)}.pjpop::backdrop{background:rgba(20,20,20,.12)}
.pjform:popover-open{display:grid;grid-template-columns:auto minmax(0,1fr);gap:12px 14px;align-items:center;padding:18px;width:min(380px,calc(100vw - 32px))}
.pjf{display:contents}.pjf>span:first-child{font-size:13px;color:var(--ink2);white-space:nowrap}
.pjform input[name=name],.pjform select{height:36px;min-width:0;width:100%;max-width:none;padding:0 10px;border:.5px solid var(--line2);border-radius:9px;background:var(--main);color:var(--ink);font:inherit}
.pjr{display:inline-flex;gap:2px;padding:3px;border-radius:999px;background:var(--hover);justify-self:start}.pjr label{position:relative}.pjr input{position:absolute;opacity:0;pointer-events:none}
.pjr span{display:inline-flex;align-items:center;height:30px;padding:0 14px;border-radius:999px;color:var(--ink2);font-size:13px;cursor:pointer;white-space:nowrap}
.pjr input:checked+span{background:var(--thumb);box-shadow:var(--thumb-shadow);color:var(--ink);font-weight:500}.pjr input:focus-visible+span{outline:2px solid var(--accent);outline-offset:1px}
.pjfb{grid-column:1/-1;display:flex;justify-content:flex-end;gap:8px;margin-top:4px}.pjform .btn.pri{background:var(--accent);color:#fff}.pjform .btn.ghost{background:none;color:var(--ink2)}`;
