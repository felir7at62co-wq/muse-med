/** Link Feishu scheduling drafts to native V2 script versions. */
import {manages} from './access.mjs';
import {getScript} from './scripts.mjs';

const SCRIPT_ID=/^[1-9]\d{0,8}$/u;
const VERSION=/^[1-9]\d{0,5}$/u;

const canonicalNumber=(value,pattern)=>
 (typeof value==='string'||Number.isSafeInteger(value))&&pattern.test(String(value))?Number(value):null;

const schedulable=(script,version)=>
 script.status==='final'&&!script.archived&&version===script.current_version;

const fail=(message,status)=>Object.assign(Error(message),{status});

/** Link the displayed revision to a new draft when it is the current finalized version.
 * @param {string} base V2 console base path.
 * @param {object} script Native script metadata from `getScript`.
 * @param {number} version Displayed version.
 * @returns {string|null} Draft URL, or null for a script that cannot be scheduled.
 */
export function feishuScheduleHrefForScript(base,script,version){
 const id=canonicalNumber(script.id,SCRIPT_ID),selected=canonicalNumber(version,VERSION);
 if(id===null||selected===null||!schedulable(script,selected))return null;
 const query=new URLSearchParams({new:'1',scriptId:String(id),version:String(selected)});
 return `${base}/tasks/feishu?${query}#task-editor`;
}

/** Read the exact current, finalized script revision for a manager's schedule draft.
 * @param {object} ctx Current V2 request context.
 * @param {{id:string|number,version:string|number}} reference Script and version selected by the manager.
 * @returns {{project:string,style:string,workshopScriptId:number,workshopVersion:number}} Verified draft fields.
 */
export function readFeishuScriptDraft(ctx,{id,version}){
 if(!manages(ctx.scope))throw fail('没有权限从剧本库建排期。',403);
 const scriptId=canonicalNumber(id,SCRIPT_ID),selected=canonicalNumber(version,VERSION);
 if(scriptId===null||selected===null)throw fail('请打开要排期的定稿剧本版本。',400);
 const found=getScript(ctx.state,scriptId);
 const revision=found?.versions.find(item=>item.number===selected);
 if(!revision)throw fail('找不到指定的剧本版本。',404);
 const {script}=found;
 if(!schedulable(script,selected)||revision.episodes<=0)throw fail('只能用当前未归档的定稿版本建排期。',409);
 return {project:script.title,style:script.style??'',workshopScriptId:scriptId,workshopVersion:selected};
}
