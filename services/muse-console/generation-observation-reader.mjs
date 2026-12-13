/** Read generation facts in a standalone console release. Only a stored row can carry the fraction paired with a time. */
const publicFields=new Set(['phase','phase_recorded_at','progress_recorded_at']);
const ratio=value=>Number.isFinite(value)&&value>=0&&value<=1;
const recordedAt=value=>Number.isSafeInteger(value)&&value>=0&&value<=8_640_000_000_000_000;

/**
 * Read the gateway's public fields or a stored observation. An older writer may have changed just the progress column.
 * @param {object|string|null} value Public observation or up to 512 bytes of stored JSON.
 * @param {number|null} [progress] Current fraction for a stored row.
 * @returns {object|null} Phase and verified recording times, or null for an invalid record.
 */
export function providerObservation(value,progress){
 const stored=typeof value==='string';
 if(stored){
  if(Buffer.byteLength(value)>512)return null;
  try{value=JSON.parse(value);}catch(error){return null;} // An unreadable observation leaves the job's other facts intact.
 }
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 for(const key of Object.keys(value))if(!publicFields.has(key)&&!(stored&&key==='recorded_progress'))return null;
 const {phase,phase_recorded_at,progress_recorded_at,recorded_progress}=value;
 if(phase!=='queued'&&phase!=='running'||!recordedAt(phase_recorded_at))return null;
 if(progress_recorded_at!==undefined&&!recordedAt(progress_recorded_at)||recorded_progress!==undefined&&!ratio(recorded_progress))return null;
 const facts={phase,phase_recorded_at};
 if(progress_recorded_at!==undefined&&(!stored||ratio(progress)&&progress===recorded_progress))facts.progress_recorded_at=progress_recorded_at;
 return facts;
}

/**
 * Keep the matching fraction inside the console's SQLite export so a later read can verify it again.
 * @param {object} row Generation with optional progress and observation columns.
 * @returns {string|null} Only verified storage fields, or null when the phase is unknown.
 */
export function copyProviderObservation(row){
 const value=row.provider_observation_json;
 const facts=providerObservation(value,row.progress);
 if(!facts)return null;
 if(typeof value==='string'&&facts.progress_recorded_at!==undefined)return JSON.stringify({...facts,recorded_progress:row.progress});
 return JSON.stringify({phase:facts.phase,phase_recorded_at:facts.phase_recorded_at});
}

/**
 * Select the display fields without exposing the upstream task identifier or filling gaps from the job update time.
 * @param {object} row Generation from a current or older source.
 * @returns {object} Available submission state, fraction and public observation.
 */
export function generationObservation(row){
 const facts={};
 if(row.kind==='video'&&row.status==='running'){
  let submission=row.submission;
  if(submission===undefined&&Object.hasOwn(row,'upstream_task_id'))submission=row.upstream_task_id?'tracking':'submitting';
  if(submission==='tracking'||submission==='submitting')facts.submission=submission;
 }
 if(ratio(row.progress))facts.progress=row.progress;
 const observation=providerObservation(row.provider_observation_json,row.progress);
 if(observation)facts.provider_observation=observation;
 return facts;
}
