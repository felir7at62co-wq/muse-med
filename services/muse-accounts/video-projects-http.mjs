/**
 * `/api/muse/video-projects/*`: projects, episodes, shots and clips for the console workbench and Muse's cut card.
 *
 * Reading a project needs its owner, a member, or someone the viewer list lets see the owner's work (gen-access.mjs `canSee`);
 * changing it needs the owner or a member; deleting it needs the owner. Our clips are written by the generation relay when a
 * video job names a `clip`; this module writes only 剧变-entrance clips, which Muse records from the frozen submission it sent.
 * A project's `defaults` must be values the video models offer (`checkVideoDefaults`).
 */
import {VideoProjectError,checkVideoDefaults} from './video-projects-store.mjs';

const PREFIX='/api/muse/video-projects/';
const MAX_BODY=1024*1024;
const reply=(res,status,value)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(value));};
const refuse=(code,reason,status=400)=>new VideoProjectError(code,status,reason);
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);

async function readJson(req){
 let size=0;const chunks=[];
 for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY)throw refuse('body_too_large','内容太大',413);chunks.push(chunk);}
 if(!size)return {};
 let value;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw refuse('invalid_json','请求体要是 JSON');}
 if(!plain(value))throw refuse('invalid_json','请求体要是 JSON 对象');
 return value;
}
/** Refuse keys a route does not take, so a misspelt field is reported instead of ignored. */
function only(body,keys){for(const key of Object.keys(body))if(!keys.includes(key))throw refuse('invalid',`不认识的字段 ${key}`);return body;}
const revOf=(body,params)=>{const rev=body.rev??(params.has('rev')?Number(params.get('rev')):undefined);if(!Number.isSafeInteger(rev)||rev<1)throw refuse('invalid','要带上读到的 rev');return rev;};

/**
 * Video project routes.
 * @param {{store:object, viewers?:{canSee(viewer:string, owner:string):Promise<boolean>}, presign?:(clip:{key:string, jobId:string, account:string})=>{url:string,expires_at:number}|undefined,
 *  jubianLink?:(clip:object)=>{url:string,expires_at:number}|undefined, videoModels?:Array<{id:string, durations:number[], resolutions:string[], ratios:string[]}>}} options
 *  The store from video-projects-store.mjs, the viewer list, a TOS link signer for our clips (given the key, job and account), a reader of a 剧变 clip's
 *  current video link (from the gateway's 剧变 copy) that answers undefined when it has none, and the generation relay's video models (`videoModels()`),
 *  absent when generation is off.
 * @returns {{handle(req:object,res:object,context:{path:string,session:{id:string}}):Promise<boolean>}} Handler; false for paths it does not own.
 */
export function createVideoProjectsHttp({store,viewers,presign,jubianLink,videoModels}){
 const checked=fields=>'defaults' in fields?{...fields,defaults:checkVideoDefaults(fields.defaults,videoModels)}:fields;
 async function readable(projectId,viewer){
  const project=store.projectRow(projectId);
  if(!store.mayWrite(project,viewer)&&!await viewers?.canSee(viewer,project.owner))throw refuse('not_found','没有这个项目',404);
 }
 function writable(projectId,viewer){
  const row=store.projectRow(projectId);
  if(!store.mayWrite(row,viewer))throw refuse('forbidden','你不能改这个项目',403);
  return row;
 }
 const projectOfEpisode=id=>store.episodeRow(id).project_id;
 const projectOfShot=id=>store.shotRow(id).project_id;

 async function route(req,res,path,viewer){
  const url=new URL(req.url,'http://gateway'),params=url.searchParams,parts=path.slice(PREFIX.length).split('/'),method=req.method;
  const [kind,id,action]=parts;
  if(parts.length>3)throw refuse('not_found','没有这个地址',404);
  if(kind==='projects'&&!id){
   if(method==='GET'){
    // Visibility is decided per owner first, so the page holds the newest projects this viewer may read, however old.
    const owners=[];
    if(viewers)for(const owner of store.projectOwners())if(owner!==viewer&&await viewers.canSee(viewer,owner))owners.push(owner);
    return reply(res,200,{projects:store.listProjects({viewer,owners,limit:Number(params.get('limit')??500)})});
   }
   if(method==='POST'){const body=only(await readJson(req),['name','ratio','style','defaults','episode_count','jubian_script_id','members']);return reply(res,201,store.createProject({...checked(body),owner:viewer}));}
  }
  if(kind==='projects'&&id&&!action){
   if(method==='GET'){await readable(id,viewer);return reply(res,200,store.getProject(id));}
   if(method==='PATCH'){const body=only(await readJson(req),['rev','name','ratio','style','defaults','episode_count','jubian_script_id','members']);writable(id,viewer);const {rev,...fields}=body;return reply(res,200,store.updateProject(id,revOf({rev},params),checked(fields)));}
   if(method==='DELETE'){const row=store.projectRow(id);if(row.owner!==viewer)throw refuse('forbidden','只有项目的主人能删项目',403);return reply(res,200,store.deleteProject(id,revOf(await readJson(req),params)));}
  }
  if(kind==='episodes'&&!id&&method==='POST'){const body=only(await readJson(req),['project_id','number','title','script']);writable(body.project_id,viewer);return reply(res,201,store.createEpisode(body));}
  if(kind==='episodes'&&id&&action==='shots'&&method==='GET'){
   await readable(projectOfEpisode(id),viewer);
   return reply(res,200,store.listEpisodeShots(id,{cursor:params.get('cursor')??undefined,limit:params.has('limit')?Number(params.get('limit')):undefined}));
  }
  if(kind==='episodes'&&id&&!action){
   if(method==='GET'){await readable(projectOfEpisode(id),viewer);return reply(res,200,store.getEpisode(id));}
   if(method==='PATCH'){const body=only(await readJson(req),['rev','number','title','script','shot_order']);writable(projectOfEpisode(id),viewer);const {rev,...fields}=body;return reply(res,200,store.updateEpisode(id,revOf({rev},params),fields));}
   if(method==='DELETE'){writable(projectOfEpisode(id),viewer);return reply(res,200,store.deleteEpisode(id,revOf(await readJson(req),params)));}
  }
  if(kind==='shots'&&!id&&method==='POST'){const body=only(await readJson(req),['episode_id','after','seconds','prompt','line','assets','params']);writable(projectOfEpisode(body.episode_id),viewer);return reply(res,201,store.createShot(body));}
  if(kind==='shots'&&id&&action==='choose'&&method==='POST'){const body=only(await readJson(req),['clip_id']);writable(projectOfShot(id),viewer);return reply(res,200,store.chooseClip(id,body.clip_id));}
  if(kind==='shots'&&id&&!action){
   if(method==='PATCH'){const body=only(await readJson(req),['rev','seconds','prompt','line','assets','params']);writable(projectOfShot(id),viewer);const {rev,...fields}=body;return reply(res,200,store.updateShot(id,revOf({rev},params),fields));}
   if(method==='DELETE'){writable(projectOfShot(id),viewer);return reply(res,200,store.deleteShot(id,revOf(await readJson(req),params)));}
  }
  if(kind==='clips'&&!id){
   if(method==='GET'){
    const shot=params.get('shot'),episode=params.get('episode'),project=params.get('project'),limit=Number(params.get('limit')??200);
    const projectId=shot?projectOfShot(shot):episode?projectOfEpisode(episode):project;
    if(!projectId)throw refuse('invalid','要给 shot、episode 或 project 其中一个');
    await readable(projectId,viewer);
    return reply(res,200,{clips:store.listClips({project_id:projectId,episode_id:episode??undefined,shot_id:shot??undefined,limit})});
   }
   if(method==='POST'){
    const body=only(await readJson(req),['entrance','jubian','project_id','episode_id','shot_ids','replaces','prompt','model','assets','ask','quote_fen','cost_fen','cost_state','state','reason','seconds']);
    if(body.entrance!=='jubian')throw refuse('invalid','这里只记剧变出的片子；我们自己出的片子由出视频时自动记下');
    return reply(res,201,store.insertClip({...body,account:viewer,via:'muse'}));
   }
  }
  if(kind==='clips'&&id&&!action){
   const clip=store.getClip(id);
   if(method==='GET'){await readable(clip.project_id,viewer);return reply(res,200,clip);}
   if(method==='PATCH'){
    const body=only(await readJson(req),['state','reason','cost_fen','cost_state','media','seconds','sub_task_id']);
    writable(clip.project_id,viewer);
    if(clip.entrance!=='jubian')throw refuse('forbidden','我们自己出的片子由出视频服务更新',403);
    return reply(res,200,store.updateClip(id,body));
   }
  }
  if(kind==='clips'&&id&&action==='media'&&method==='GET'){
   const clip=store.getClip(id);await readable(clip.project_id,viewer);
   // Only our clip's own job output is signed; the relay signs a key only when that job recorded it as an output.
   if(clip.entrance==='ours'&&clip.media?.tos_key){
    if(clip.state!=='done'||!clip.job_id||clip.media.tos_key.split('/')[3]!==clip.job_id)throw refuse('not_ready','这条片子还没有视频',409);
    const link=presign?.({key:clip.media.tos_key,jobId:clip.job_id,account:clip.account});
    if(!link)throw refuse('storage_unavailable','存储暂时签不出链接，请稍后再试',503);
    return reply(res,200,{url:link.url,expires_at:link.expires_at});
   }
   if(clip.entrance==='jubian'&&(clip.media?.jubian||clip.jubian)){
    const ids=clip.media?.jubian??{task_id:clip.jubian.task_id,sub_task_id:clip.jubian.sub_task_id},link=jubianLink?.(clip);
    return reply(res,200,link?{url:link.url,expires_at:link.expires_at,jubian:ids}:{jubian:ids});
   }
   throw refuse('not_ready','这条片子还没有视频',409);
  }
  throw refuse('not_found','没有这个地址',404);
 }

 return {
  async handle(req,res,{path,session}){
   if(!path.startsWith(PREFIX))return false;
   try{await route(req,res,path,session.id);}
   catch(error){
    if(error instanceof VideoProjectError)reply(res,error.status,{code:error.code,reason:error.reason,...error.extra});
    else{console.error('[muse-video-projects] '+String(error?.message??error).slice(0,200));reply(res,500,{code:'internal',reason:'视频项目服务出错了'});}
   }
   return true;
  },
 };
}
