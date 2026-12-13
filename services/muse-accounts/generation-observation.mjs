/** Bounded provider reports; timestamps are local fact-recording times, never provider start times or freshness guarantees. */
const MAX_BYTES=512,MAX_TIME=8640000000000000;
const time=value=>Number.isSafeInteger(value)&&value>=0&&value<=MAX_TIME;
const fraction=value=>Number.isFinite(value)&&value>=0&&value<=1;

function decode(value){
 const stored=typeof value==='string';
 if(stored){
  if(Buffer.byteLength(value)>MAX_BYTES)return null;
  try{value=JSON.parse(value);}catch(error){return null;/* Invalid durable data is unknown. */}
 }
 if(!value||typeof value!=='object'||Array.isArray(value)||!['queued','running'].includes(value.phase)||!time(value.phase_recorded_at)||
  Object.keys(value).some(key=>!['phase','phase_recorded_at','progress_recorded_at'].includes(key)&&!(stored&&key==='recorded_progress'))||
  value.progress_recorded_at!==undefined&&!time(value.progress_recorded_at)||
  value.recorded_progress!==undefined&&!fraction(value.recorded_progress))return null;
 return value;
}

// Older writers can change the progress column without touching the observation.
const boundTime=(record,progress)=>fraction(progress)&&record?.recorded_progress===progress?record.progress_recorded_at:undefined;
const encode=(phase,phaseAt,progress,progressAt)=>JSON.stringify({phase,phase_recorded_at:phaseAt,
 ...progressAt===undefined?{}:{progress_recorded_at:progressAt,recorded_progress:progress}});

/** Read a public observation or verify a stored timestamp against the accompanying fraction.
 * @param {string|object|null} value Stored JSON or a gateway observation.
 * @param {number|null} [progress] Current progress column for stored JSON. Without it only the phase is verified.
 * @returns {object|null} Public fields only, or null for corrupt, oversized or unsupported records.
 */
export function providerObservation(value,progress){
 const record=decode(value);
 if(!record)return null;
 const at=typeof value==='string'?boundTime(record,progress):record.progress_recorded_at;
 return {phase:record.phase,phase_recorded_at:record.phase_recorded_at,...at===undefined?{}:{progress_recorded_at:at}};
}

/** Copy verified facts into the console export without assigning a timestamp to an unverified value.
 * @param {object} row Source row with optional observation and progress columns.
 * @returns {string|null} Bounded storage JSON, or null if the phase is unknown.
 */
export function copyProviderObservation(row){
 const record=decode(row.provider_observation_json);
 return record?encode(record.phase,record.phase_recorded_at,row.progress,boundTime(record,row.progress)):null;
}

/** Record changed, confirmed facts and the first confirmation of an undated fraction. Repeats do not refresh times.
 * @param {object} row Current generation row, with the existing progress fraction.
 * @param {object} report Provider status after identity validation.
 * @param {number} at Local receipt time in milliseconds; older local observations cannot replace newer facts.
 * @returns {object} Columns for the existing guarded running-job update, or no change.
 */
export function providerObservationPatch(row,report,at){
 if(row.status!=='running'||!row.upstream_task_id||report.unconfirmed||!['queued','running'].includes(report.state)||!time(at))return {};
 const prior=decode(row.provider_observation_json);
 if(prior&&at<Math.max(prior.phase_recorded_at,prior.progress_recorded_at??0))return {};
 const progress=fraction(report.progress)?Math.round(report.progress*1000)/1000:undefined;
 const changed=progress!==undefined&&progress!==row.progress,phaseChanged=prior?.phase!==report.state;
 const previous=boundTime(prior,row.progress);
 const recordProgress=progress!==undefined&&(changed||previous===undefined);
 if(!recordProgress&&!phaseChanged)return {};
 return {...changed?{progress}:{},provider_observation_json:encode(report.state,phaseChanged?at:prior.phase_recorded_at,
  progress??row.progress,recordProgress?at:previous)};
}

/** Read the same job facts for the original-job response and the console export; absent values stay unknown.
 * @param {object} row Generation row with optional columns from an older source.
 * @returns {object} Additive public fields; they never change the lifecycle state.
 */
export function generationObservation(row){
 const observation=providerObservation(row.provider_observation_json,row.progress);
 const submission=row.submission!==undefined?row.submission:Object.hasOwn(row,'upstream_task_id')?(row.upstream_task_id?'tracking':'submitting'):null;
 return {...row.kind==='video'&&row.status==='running'&&['tracking','submitting'].includes(submission)?{submission}:{},
  ...fraction(row.progress)?{progress:row.progress}:{},
  ...observation?{provider_observation:observation}:{}};
}
