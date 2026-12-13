/** Current project visibility and exact generation targets shared by native project and job reads. */
import {VideoProjectError} from './video-projects-store.mjs';

/**
 * Require the native project's current read permission, including membership and the existing viewer hierarchy.
 * @param {object} store Native video project store.
 * @param {object|undefined} viewers Existing account visibility service.
 * @param {string} projectId Project to read.
 * @param {string} viewer Authenticated caller.
 * @returns {Promise<object>} Live project row; an inaccessible project answers the same not-found error as a missing one.
 */
export async function readableVideoProject(store,viewers,projectId,viewer){
 const project=store.projectRow(projectId);
 if(!store.mayWrite(project,viewer)&&!await viewers?.canSee(viewer,project.owner))throw new VideoProjectError('not_found',404,'没有这个项目');
 return project;
}

const ID={project:/^pj_[0-9a-f]{16}$/,episode:/^ep_[0-9a-f]{16}$/,shot:/^sh_[0-9a-f]{16}$/};
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);

/**
 * Read only an originally checked target, under the caller's current project permission. No name or prompt matching.
 * @param {object} row Authorized generation row.
 * @param {{store?:object,viewers?:object,viewer:string}} options Native project store, visibility service and caller.
 * @returns {Promise<object|null>} Minimal project, episode and shot IDs, or null when the relation is unknown or no longer readable.
 */
export async function generationClipTarget(row,{store,viewers,viewer}){
 if(!store||row.kind!=='video')return null;
 const clip=store.clipByJob(row.id);
 let target;
 if(clip){
  if(clip.entrance!=='ours'||clip.account!==row.account_id)return null;
  target={project_id:clip.project_id,episode_id:clip.episode_id,shot_ids:clip.shots};
 }else{
  try{
   const params=JSON.parse(row.params_json??'{}');
   if(!plain(params))return null;
   target=Object.hasOwn(params,'clip_target')?params.clip_target:JSON.parse(row.units_json)?.clip_target;
  }catch(error){void error;return null;}// Old or damaged metadata cannot identify shots.
 }
 if(!plain(target)||!ID.project.test(target.project_id)||!ID.episode.test(target.episode_id)||
  !Array.isArray(target.shot_ids)||!target.shot_ids.length||target.shot_ids.length>30||
  target.shot_ids.some(id=>typeof id!=='string'||!ID.shot.test(id))||new Set(target.shot_ids).size!==target.shot_ids.length)return null;
 try{
  await readableVideoProject(store,viewers,target.project_id,viewer);
  const episode=store.episodeRow(target.episode_id);
  if(episode.project_id!==target.project_id)return null;
  const order=JSON.parse(episode.shot_order_json);
  for(const id of target.shot_ids){
   const shot=store.shotRow(id);
   if(shot.project_id!==target.project_id||shot.episode_id!==target.episode_id||!order.includes(id))return null;
  }
  return {project_id:target.project_id,episode_id:target.episode_id,shot_ids:[...target.shot_ids]};
 }catch(error){
  if(error instanceof VideoProjectError&&error.status===404)return null;
  throw error;
 }
}
