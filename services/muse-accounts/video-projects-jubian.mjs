/**
 * 剧变 clips of the video projects, kept up from the gateway's own copy of 剧变 (jubian-sync.mjs, `jubian_tasks`). This module makes
 * no 剧变 call; it reads the copy every few minutes and the copy itself moves every 30 minutes.
 *
 * - A clip Muse recorded when it submitted a storyboard card (`jubian.task_id`) takes its task's state and charge as the copy moves.
 * - A video task of a 剧变 project that a video project links (`jubian_script_id`), started after that video project and at least
 *   `settleMs` ago, and named by no clip, is recorded once as an unmatched clip (`via: jubian_web`, no shots): someone started it on
 *   the 剧变 website. Its episode is the video project's episode of the same number when the copy knows the 剧变 episode. The clip is
 *   recorded under the video project's owner; who on 剧变 started the task is not in the copy.
 *
 * 剧变 charges a whole task in yuan (`realCost`); the copy's amount is kept as fen and marked exact. A clip's state only moves forward
 * (the store refuses anything else), so a late or repeated copy changes nothing.
 */
import {VideoProjectError} from './video-projects-store.mjs';

/** 剧变 task statuses (lower-cased) and the clip state each one means; any other status leaves the clip as it is. */
export const JUBIAN_TASK_STATES=Object.freeze({succeeded:'done',success:'done',failed:'failed',failure:'failed',running:'running',in_progress:'running',queued:'queued',pending:'queued'});
const FAILED_REASON='剧变那边没出来，原因在剧变上看';
const fenOf=yuan=>typeof yuan==='number'&&Number.isFinite(yuan)&&yuan>=0?Math.round(yuan*100):null;

/**
 * Keep 剧变 clips up from the 剧变 copy.
 * @param {{videoProjects:object,db:import('node:sqlite').DatabaseSync,now?:()=>number,intervalMs?:number,settleMs?:number,batch?:number,setTimer?:typeof setInterval,clearTimer?:typeof clearInterval,log?:(line:string)=>void}} options
 *  The video project store (video-projects-store.mjs), the 剧变 copy (`openJubianDb`), the clock, how often to read the copy
 *  (default 5 minutes), how old a task must be before it may become an unmatched clip (default 10 minutes, so Muse's own record at
 *  submit comes first), the most tasks one pass reads, timer seams and a log line writer.
 * @returns {{run():{moved:number,added:number},start():void,stop():void}} One pass now, and the timer; the first timed pass comes one
 *  interval after `start`, so starting the gateway reads nothing.
 */
export function createJubianClipSync({videoProjects,db,now=Date.now,intervalMs=5*60_000,settleMs=10*60_000,batch=2000,setTimer=setInterval,clearTimer=clearInterval,log=line=>console.error(line)}){
 let since=0,timer=null;
 const note=(what,error)=>log(`[muse-video-projects] 剧变 ${what}: ${String(error?.code??error?.message??'error').slice(0,80)}`);

 /** Episodes of a project by number, read once per pass. */
 function episodesOf(project,cache){
  if(!cache.has(project.id)){let map=new Map();try{map=new Map(videoProjects.getProject(project.id).episodes.map(item=>[item.number,item.id]));}catch(error){note('episodes not read',error);}cache.set(project.id,map);}
  return cache.get(project.id);
 }

 function move(clip,row){
  const state=JUBIAN_TASK_STATES[String(row.status??'').toLowerCase()],fen=fenOf(row.real_cost),fields={};
  if(state&&state!==clip.state&&!['done','failed'].includes(clip.state)){fields.state=state;if(state==='failed')fields.reason=FAILED_REASON;}
  if(fen!==null&&(fen!==clip.cost_fen||clip.cost_state!=='exact')){fields.cost_fen=fen;fields.cost_state='exact';}
  if(!Object.keys(fields).length)return false;
  try{videoProjects.updateClip(clip.id,fields);return true;}
  catch(error){if(!(error instanceof VideoProjectError))throw error;note(`clip ${clip.id} not moved`,error);return false;}
 }

 function add(row,cache){
  if(!Number.isSafeInteger(row.created_at)||now()-row.created_at<settleMs)return 0;
  let added=0;
  for(const project of videoProjects.projectsByJubianScript(row.script_id)){
   if(row.created_at<project.created_at)continue;
   const state=JUBIAN_TASK_STATES[String(row.status??'').toLowerCase()]??'queued',fen=fenOf(row.real_cost);
   const episode=Number.isSafeInteger(row.episode_number)?episodesOf(project,cache).get(row.episode_number):undefined;
   try{
    videoProjects.insertClip({entrance:'jubian',via:'jubian_web',account:project.owner,project_id:project.id,...episode?{episode_id:episode}:{},
     jubian:{task_id:row.task_id,...row.storyboard_id?{storyboard_id:row.storyboard_id}:{},script_id:row.script_id},state,...state==='failed'?{reason:FAILED_REASON}:{},
     ...fen===null?{}:{cost_fen:fen,cost_state:'exact'},...row.model?{model:{model:String(row.model).slice(0,80)}}:{}});
    added++;
   }catch(error){if(!(error instanceof VideoProjectError))throw error;if(error.code!=='clip_exists')note(`task ${row.task_id} not recorded`,error);}
   // One task belongs to one clip; a second linked project would only be refused as a repeat.
   break;
  }
  return added;
 }

 const api={
  run(){
   let rows;
   try{rows=db.prepare(`SELECT t.task_id,t.script_id,t.status,t.model,t.real_cost,t.storyboard_id,t.created_at,t.seen_at,e.number AS episode_number
    FROM jubian_tasks t LEFT JOIN jubian_episodes e ON e.episode_id=t.episode_id WHERE t.seen_at>? ORDER BY t.seen_at,t.task_id LIMIT ?`).all(since,batch);}
   catch(error){note('copy not read',error);return {moved:0,added:0};}
   let moved=0,added=0;const cache=new Map();
   for(const row of rows){
    const clip=videoProjects.clipByJubianTask(row.task_id);
    if(clip){if(move(clip,row))moved++;}
    else added+=add(row,cache);
   }
   // A task too fresh to record is read again on the next pass: the cursor stops just before it (rows read twice change nothing).
   const fresh=rows.find(row=>!videoProjects.clipByJubianTask(row.task_id)&&Number.isSafeInteger(row.created_at)&&now()-row.created_at<settleMs&&videoProjects.projectsByJubianScript(row.script_id).length);
   if(fresh)since=Math.max(since,fresh.seen_at-1);
   else if(rows.length)since=Math.max(since,rows.at(-1).seen_at);
   return {moved,added};
  },
  start(){if(timer)return;timer=setTimer(()=>{try{api.run();}catch(error){note('pass failed',error);}},intervalMs);timer.unref?.();},
  stop(){if(timer){clearTimer(timer);timer=null;}},
 };
 return api;
}
