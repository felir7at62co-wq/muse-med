/** Read-only wording shared by the task list and video workbench; no stage implies a free slot or an ETA. */
import {providerObservation} from './generation-observation-reader.mjs';

const recordedTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});

/** Describe only the provider facts recorded for a running job, otherwise its existing lifecycle label.
 * @param {object} row Job or authorized workbench clip.
 * @param {string} fallback Existing label for other lifecycle states.
 * @returns {string} Visible status.
 */
export function generationStatusText(row,fallback){
 const state=row.status??row.state;
 if(state==='queued')return '本机待发';
 if(state!=='running')return fallback;
 if(row.progressIssue)return row.progressIssue==='forbidden'?'本次无权核实服务方状态':'本次未核实服务方状态';
 if(row.submission==='submitting')return '提交中，等待服务方回执';
 const observation=providerObservation(row.provider_observation??row.provider_observation_json,row.progress);
 if(observation)return observation.phase==='queued'?'服务方排队（最近记录）':'服务方运行（最近记录）';
 return row.submission==='tracking'?'已取号；服务方阶段未核实':'服务方阶段未核实';
}

/** Read display facts without promoting an older or unverified value to the current running phase.
 * @param {object} row Job or authorized workbench clip.
 * @param {number} [scale] 1 for job fractions, 100 for workbench percentages.
 * @returns {object|null} Recorded phase, percentage and times, or null when progress must not be presented.
 */
export function generationProgressFacts(row,scale=1){
 const state=Object.hasOwn(row,'originalState')?row.originalState:row.status??row.state;
 if(state!=='running'||row.progressIssue)return null;
 const observation=providerObservation(row.provider_observation??row.provider_observation_json,Number.isFinite(row.progress)?row.progress/scale:undefined);
 const percent=Number.isFinite(row.progress)?Math.round(row.progress/scale*1000)/10:null;
 const phaseRecordedAt=observation?.phase_recorded_at??null,progressRecordedAt=observation?.progress_recorded_at??null;
 return {phase:observation?.phase??null,percent,phaseRecordedAt,progressRecordedAt,
  sameRecordedTime:phaseRecordedAt!==null&&progressRecordedAt===phaseRecordedAt,
  showRing:percent!==null&&observation?.phase==='running'&&progressRecordedAt!==null&&progressRecordedAt>=phaseRecordedAt};
}

/** Explain a running original's local recording times separately from provider time and export time.
 * @param {object} row Job or authorized workbench clip.
 * @param {number} [scale] 1 for job fractions, 100 for workbench percentages.
 * @returns {string} Recorded phase and progress notes; terminal or unverified originals have none.
 */
export function generationObservationText(row,scale=1){
 const facts=generationProgressFacts(row,scale);
 if(!facts)return '';
 const lines=[];
 if(facts.percent===null){
  lines.push('进度未核实');
  if(facts.phaseRecordedAt!==null)lines.push('阶段记录 '+recordedTime.format(new Date(facts.phaseRecordedAt)));
 }else{
  lines.push(`${facts.showRing?'最近记录进度':'上次进度'} ${facts.percent}%`);
  if(facts.sameRecordedTime)lines.push('阶段与进度记录',recordedTime.format(new Date(facts.progressRecordedAt)));
  else{
   lines.push(facts.progressRecordedAt===null?'时间未知':'进度记录 '+recordedTime.format(new Date(facts.progressRecordedAt)));
   if(facts.phaseRecordedAt!==null)lines.push('阶段记录 '+recordedTime.format(new Date(facts.phaseRecordedAt)));
  }
 }
 return [...lines,'平台记录 · 北京时间','非实时 · 服务方时间未知'].join('\n');
}
