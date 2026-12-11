/**
 * Making a drama and setting what it is made with (owner 12-11): 剧名, the video model, 清晰度, 尺寸 and 时长 are asked before
 * a drama is made, from the 项目 page and from a 任务表 row alike, and the drama's pages change them afterwards. All but 剧名
 * are kept on the drama's video project at the gateway. The models and what each makes are the gateway's list: 清晰度, 尺寸
 * and 时长 offer only what the chosen model makes (assets/project.js offers them again when the model changes; 时长 never
 * under 4 seconds, owner 12-11). When the list cannot be read the drama is made with 先不定 and its pages say so.
 */
import {escape} from '../html.mjs';
import {videoModelName,NEW_DEFAULTS,ratioWord} from '../video-models.mjs';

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

// 清晰度, 尺寸 and 时长: the form field, its label, the model list's key and the words for one value.
const PARAMS=[['resolution','清晰度','resolutions',String],['ratio','尺寸','ratios',ratioWord],['seconds','时长','durations',value=>value+' 秒']];

/**
 * 清晰度, 尺寸 and 时长, each 未定 or one of what the chosen model makes by the gateway's list; nothing but 未定 for a model
 * the list says nothing of, or none chosen. Left out when the list was not read.
 * @param {ReturnType<typeof import('../video-models.mjs').videoModelsOf>|null} models The gateway's models.
 * @param {string} pick The model chosen now, empty for none.
 * @param {(name:string,makes:any[])=>string|number|null} chosen The value chosen now for one field, of those the model makes.
 * @returns {string} Fields.
 */
function paramFields(models,pick,chosen){
 if(!models?.length)return '';
 const by=models.find(model=>model.id===pick)??null;
 return PARAMS.map(([name,label,key,word])=>{
  const makes=by?.[key]??[],now=chosen(name,makes);
  const options=makes.map(value=>`<option value="${escape(String(value))}"${value===now?' selected':''}>${escape(word(value))}</option>`).join('');
  return `<label class="pjf"><span>${label}</span><select name="${name}"><option value=""${now===null?' selected':''}>未定</option>${options}</select></label>`;
 }).join('\n');
}
// What each model makes and the words of each 尺寸, for assets/project.js.
const makesOf=models=>escape(JSON.stringify(Object.fromEntries((models??[]).map(model=>[model.id,{resolution:model.resolutions??[],ratio:model.ratios??[],seconds:model.durations??[]}]))));
const wordsOf=models=>escape(JSON.stringify(Object.fromEntries([...new Set((models??[]).flatMap(model=>model.ratios??[]))].map(ratio=>[ratio,ratioWord(ratio)]))));
const scriptData=models=>`data-pj-makes="${makesOf(models)}" data-pj-words="${wordsOf(models)}"`;

/**
 * The form that makes a drama, in a popover opened by any button with `popovertarget="pj-new"`; a button with
 * `data-pj-name` (and `data-pj-task`, a 任务表 row) fills 剧名 in first (assets/project.js).
 * @param {{base:string,csrf:string,models:object[]|null}} data Console path prefix, form token and the video models (null when
 * unread).
 * @returns {string} HTML.
 */
export function projectNewForm({base,csrf,models}){
 const anyModel=(models??[]).some(model=>model.usable),pick=(models??[]).find(model=>model.usable)?.id??'';
 const start=(name,makes)=>{const value=NEW_DEFAULTS[name]??null;return value!==null&&makes.includes(value)?value:null;};
 return `<form id="pj-new" class="pjpop pjform" popover method="post" action="${escape(base)}/projects/new" ${scriptData(models)}>${hidden('csrf',csrf)}${hidden('task','')}
<label class="pjf"><span>剧名</span><input name="name" maxlength="100" required autocomplete="off" autofocus></label>
<label class="pjf"><span>视频模型</span><select name="video"${anyModel?' required':''}>${modelOptions(models,null)}</select></label>
${paramFields(models,pick,start)}
<div class="pjfb"><button class="btn ghost" type="button" popovertarget="pj-new" popovertargetaction="hide">取消</button><button class="btn pri">新建</button></div></form>`;
}

/**
 * The form that changes a drama's video model, 清晰度, 尺寸 and 时长, in a popover opened from the drama's head.
 * @param {{base:string,csrf:string,name:string,made:ReturnType<typeof import('../video-models.mjs').madeOf>,models:object[]|null,back:string}} data
 * Console path prefix, form token, the drama, what it is made with now, the video models (null when unread) and the page to
 * come back to.
 * @returns {string} HTML.
 */
export function projectSetForm({base,csrf,name,made,models,back}){
 return `<form id="pj-set" class="pjpop pjform" popover method="post" action="${escape(base)}/projects/made" ${scriptData(models)}>${hidden('csrf',csrf)}${hidden('name',name)}${hidden('back',back)}
<label class="pjf"><span>视频模型</span><select name="video">${modelOptions(models,made.video,true)}</select></label>
${paramFields(models,made.video??'',(field,makes)=>makes.includes(made[field])?made[field]:null)}
<div class="pjfb"><button class="btn ghost" type="button" popovertarget="pj-set" popovertargetaction="hide">取消</button><button class="btn pri">保存</button></div></form>`;
}

/**
 * What a drama is made with, as its head shows it: the model (视频模型未定 when not chosen), then the 清晰度, 尺寸 and 时长
 * that are chosen.
 * @param {{video:string|null,resolution?:string|null,ratio?:string|null,seconds?:number|null}} made From `madeOf`.
 * @returns {string} Words.
 */
export const madeWith=made=>[made.video?videoModelName(made.video):'视频模型未定',made.resolution,made.ratio&&ratioWord(made.ratio),made.seconds&&made.seconds+' 秒'].filter(Boolean).join(' · ');

/** Styles of both forms. */
export const PROJECT_FORM_CSS=`.pjpop{margin:auto;padding:8px;border:.5px solid var(--rim);border-radius:14px;background:var(--card);color:var(--ink);box-shadow:0 20px 60px -10px rgba(0,0,0,.35)}.pjpop::backdrop{background:rgba(20,20,20,.12)}
.pjform:popover-open{display:grid;grid-template-columns:auto minmax(0,1fr);gap:12px 14px;align-items:center;padding:18px;width:min(380px,calc(100vw - 32px))}
.pjf{display:contents}.pjf>span:first-child{font-size:13px;color:var(--ink2);white-space:nowrap}
.pjform input[name=name],.pjform select{height:36px;min-width:0;width:100%;max-width:none;padding:0 10px;border:.5px solid var(--line2);border-radius:9px;background:var(--main);color:var(--ink);font:inherit}
.pjfb{grid-column:1/-1;display:flex;justify-content:flex-end;gap:8px;margin-top:4px}.pjform .btn.pri{background:var(--accent);color:#fff}.pjform .btn.ghost{background:none;color:var(--ink2)}`;
