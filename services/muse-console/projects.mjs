/**
 * Video projects as the gateway's generation records show them, read from the console's copy (export database,
 * `generations`, kept 120 days). A project is the drama title Muse recorded with its jobs (`project`); each job says
 * what its output is for (`purpose`: asset, shot, poster, other) and may name an episode. Nothing is guessed: what the
 * records do not hold (looks, which version is in use, shots per episode planned) is left out.
 *
 * Who opens a project is the caller's `opens` check (taskdata.mjs `projectOpener`, owner 11-28: a project belongs to the
 * department of the person who made its first record); the owner and full administrators open all. Everyone who opens
 * a project sees its records; money is shown only for the people the viewer sees (themself, a lead's members, everyone
 * for administrators).
 */
import {generationsConnected} from './generations.mjs';
import {dramaKey,stateOf,charsPerMinute} from './scripts.mjs';

/** Project stages in order; 交付 needs a mark the records do not have yet. */
export const PROJECT_STAGES=['待排','剧本','资产','出片','交付'];
const SCAN=20_000,IMAGE_PAGE=60,RECORD_PAGE=50;
const parse=(text,fallback)=>{try{return JSON.parse(text??'')??fallback;}catch{return fallback;}};
const outputsOf=row=>{const list=parse(row.outputs_json,[]);return Array.isArray(list)?list.filter(item=>item&&typeof item.ref==='string'&&/^go_[0-9a-f]{24}_[0-9]{1,2}$/.test(item.ref)&&!item.gone):[];};
const isVideo=row=>row.kind==='video'||row.kind==='upscale'||row.kind==='erase';
const purposeOf=row=>['asset','shot','poster','other'].includes(row.purpose)?row.purpose:isVideo(row)?'shot':'other';

/**
 * Who may be shown: `all`, or the accounts in `sees` (the viewer, and a lead's members).
 * @typedef {{all:boolean,sees:Set<string>|null}} Scope
 */
const seesAccount=(scope,account)=>scope.all||!!scope.sees?.has(account);

/**
 * The stage of a project: 出片 once a video was made, 资产 once an asset image was, 剧本 while its script is not final,
 * else 待排.
 * @param {{videos:number,assets:number}} counts Jobs of the project.
 * @param {{state:string}|null} script The project's script, when one matches.
 * @returns {number} Index into PROJECT_STAGES.
 */
export function stageOf(counts,script){
 if(counts.videos>0)return 3;
 if(counts.assets>0)return 2;
 if(script&&script.state!=='final')return 1;
 return 0;
}

/**
 * The script a project is made from: the script whose title is written the same way as the project (`dramaKey`);
 * a 换梗, 改编 or 精修 wins over a transcription of the same name, then the newest.
 * @param {import('node:sqlite').DatabaseSync|null} state State database with the script library, or null.
 * @param {string} name Project name.
 * @returns {{id:number,title:string,state:string,status:string,episodes:number,episodes_total:number|null,chars:number,cpm:number|null,current_version:number,parent:{id:number,title:string}|null}|null} Script with the script it was made from, or null.
 */
export function scriptOfProject(state,name){
 const key=dramaKey(name);
 if(!state||!key)return null;
 const row=state.prepare(`SELECT id,title,kind,status,episodes,episodes_total,chars,duration_seconds,current_version,parent_id FROM scripts WHERE drama_key=? OR title=?
   ORDER BY kind IN ('swap','adapt','refine') DESC,updated_at DESC LIMIT 1`).get(key,name);
 if(!row)return null;
 const parent=row.parent_id?state.prepare('SELECT id,title FROM scripts WHERE id=?').get(row.parent_id)??null:null;
 return {id:row.id,title:row.title,state:stateOf(row),status:row.status,episodes:row.episodes,episodes_total:row.episodes_total,chars:row.chars,cpm:charsPerMinute({chars:row.chars,durationSeconds:row.duration_seconds}),current_version:row.current_version,parent:parent?{id:parent.id,title:parent.title}:null};
}

/**
 * Every project the viewer may see, newest activity first, and what was made without a project (for administrators).
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {{scope:Scope,state?:import('node:sqlite').DatabaseSync|null,opens?:(project:{name:string,creator:string|null})=>boolean}} options Viewer scope, the state database for scripts and who opens which project (required unless the scope sees everything).
 * @returns {{connected:boolean,projects:object[],unassigned:{members:string[],fen:number,unpriced:number,lastAt:number|null}|null}} Projects with members (most jobs first), counts by purpose, video episodes, last activity and visible money in fen.
 */
// The account of each project's first record: earliest start, then lowest id. The list and the page read the same
// subquery, so a project the list shows is one the page opens.
const FIRST_RECORD=`SELECT project,account_id FROM (SELECT project,account_id,ROW_NUMBER() OVER (PARTITION BY project ORDER BY started_at,id) AS n FROM generations WHERE project IS NOT NULL) WHERE n=1`;
const creatorsOf=db=>new Map(db.prepare(FIRST_RECORD).all().map(row=>[row.project,row.account_id]));
const creatorOf=(db,project)=>db.prepare(`${FIRST_RECORD} AND project=?`).get(project)?.account_id??null;
/**
 * Each project's first record: who made it and when.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @returns {{name:string,creator:string|null,at:number}[]} One per project with records.
 */
export function projectOrigins(db){
 if(!generationsConnected(db))return [];
 return db.prepare(`SELECT project name,account_id creator,started_at at FROM (SELECT project,account_id,started_at,ROW_NUMBER() OVER (PARTITION BY project ORDER BY started_at,id) AS n
  FROM generations WHERE project IS NOT NULL AND project!='') WHERE n=1`).all();
}
const opener=(scope,opens)=>{
 if(scope.all)return ()=>true;
 if(typeof opens!=='function')throw new TypeError('opens is required for a viewer who does not see everything');
 return opens;
};

/**
 * Collect image output references for asset jobs in projects the viewer may open. The media gateway decides which files these references can open.
 * @param {import('node:sqlite').DatabaseSync} db Console export of the gateway generation records.
 * @param {{scope:Scope,opens?:(project:{name:string,creator:string|null})=>boolean,offset?:number,limit?:number}} options Viewer scope, project access check and optional visible record window.
 * @returns {{id:string,project:string,text:string,refs:string[]}[]} Asset jobs, newest first, with their output references in original order.
 */
export function projectAssetRecords(db,{scope,opens=null,offset=0,limit=Infinity}){
 if(!generationsConnected(db))return [];
 const may=opener(scope,opens),creators=creatorsOf(db),records=[];
 const jobs=db.prepare(`SELECT id,project,prompt_preview,outputs_json FROM generations
  WHERE kind='image' AND purpose='asset' AND status='done' AND project IS NOT NULL AND project!='' ORDER BY started_at DESC,id`);
 let skipped=0;
 for(const job of jobs.iterate()){
  if(!may({name:job.project,creator:creators.get(job.project)??null}))continue;
  const refs=outputsOf(job).filter(output=>output.kind!=='video').map(output=>output.ref);
  if(!refs.length||skipped++<offset)continue;
  records.push({id:'project:'+job.id,project:job.project,text:job.prompt_preview??'',refs});
  if(records.length===limit)break;
 }
 return records;
}

export function listProjects(db,{scope,state=null,opens=null}){
 if(!generationsConnected(db))return {connected:false,projects:[],unassigned:null};
 const may=opener(scope,opens),creators=creatorsOf(db);
 const byName=new Map(),loose={members:new Map(),fen:0,unpriced:0,lastAt:null};
 for(const row of db.prepare('SELECT account_id,kind,status,project,purpose,episode,cost_fen,cost_state,outputs_json,started_at FROM generations ORDER BY started_at DESC LIMIT ?').all(SCAN)){
  const priced=row.cost_fen!==null&&row.cost_state!=='unpriced',fen=priced?Number(row.cost_fen):0;
  if(!row.project){
   if(!scope.all)continue;
   loose.members.set(row.account_id,(loose.members.get(row.account_id)??0)+1);loose.fen+=fen;loose.unpriced+=priced?0:1;loose.lastAt=Math.max(loose.lastAt??0,row.started_at);
   continue;
  }
  const entry=byName.get(row.project)??{name:row.project,members:new Map(),assets:0,shots:0,posters:0,others:0,images:0,videos:0,episodes:new Set(),lastAt:0,fen:0,unpriced:0,jobs:0};
  entry.jobs++;entry.members.set(row.account_id,(entry.members.get(row.account_id)??0)+1);entry.lastAt=Math.max(entry.lastAt,row.started_at);
  const purpose=purposeOf(row),made=row.status==='done'?Math.max(outputsOf(row).length,1):0;
  if(isVideo(row)){if(row.kind==='video'&&made){entry.videos++;if(Number.isInteger(row.episode))entry.episodes.add(row.episode);}}
  else if(made){entry.images+=made;entry[{asset:'assets',shot:'shots',poster:'posters',other:'others'}[purpose]]+=made;}
  if(seesAccount(scope,row.account_id)){entry.fen+=fen;entry.unpriced+=priced?0:1;}
  byName.set(row.project,entry);
 }
 const projects=[...byName.values()].filter(entry=>may({name:entry.name,creator:creators.get(entry.name)??null})).map(entry=>{
  const script=scriptOfProject(state,entry.name);
  return {name:entry.name,members:[...entry.members].sort((a,b)=>b[1]-a[1]).map(([id])=>id),jobs:entry.jobs,counts:{assets:entry.assets,shots:entry.shots,posters:entry.posters,others:entry.others,images:entry.images,videos:entry.videos},
   episodes:[...entry.episodes].sort((a,b)=>a-b),lastAt:entry.lastAt,fen:entry.fen,unpriced:entry.unpriced,script,stage:stageOf({videos:entry.videos,assets:entry.assets},script)};
 });
 return {connected:true,projects,unassigned:scope.all&&loose.members.size?{members:[...loose.members].sort((a,b)=>b[1]-a[1]).map(([id])=>id),fen:loose.fen,unpriced:loose.unpriced,lastAt:loose.lastAt}:null};
}

/**
 * One project for its page: members, images by purpose, episodes with videos, the latest records and money per person.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {string} name Project name, exactly as recorded.
 * @param {{scope:Scope,state?:import('node:sqlite').DatabaseSync|null,opens?:(project:{name:string,creator:string|null})=>boolean}} options Viewer scope, the state database for scripts and who opens which project (required unless the scope sees everything).
 * @returns {object|null} The project, or null when it has no records or the viewer may not open it.
 */
export function projectDetail(db,name,{scope,state=null,opens=null}){
 if(!generationsConnected(db)||typeof name!=='string'||!name)return null;
 const may=opener(scope,opens);
 const rows=db.prepare('SELECT id,account_id,kind,provider,model,status,purpose,episode,prompt_preview,units_json,cost_fen,cost_state,outputs_json,error_kind,started_at,finished_at FROM generations WHERE project=? ORDER BY started_at DESC LIMIT ?').all(name,SCAN);
 if(!rows.length)return null;
 const creator=creatorOf(db,name);
 if(!may({name,creator}))return null;
 const members=new Map(),images={asset:[],shot:[],poster:[],other:[]},episodes=new Map(),spend=new Map();
 let assets=0,videos=0;
 for(const row of rows){
  members.set(row.account_id,(members.get(row.account_id)??0)+1);
  const priced=row.cost_fen!==null&&row.cost_state!=='unpriced',fen=priced?Number(row.cost_fen):0,visible=seesAccount(scope,row.account_id);
  if(visible){const entry=spend.get(row.account_id)??{account:row.account_id,image:0,video:0,unpriced:0};entry[isVideo(row)?'video':'image']+=fen;entry.unpriced+=priced?0:1;spend.set(row.account_id,entry);}
  const purpose=purposeOf(row),outputs=row.status==='done'?outputsOf(row):[];
  if(isVideo(row)){
   if(row.kind==='video'&&row.status==='done')videos++;
   if(row.kind==='video'&&Number.isInteger(row.episode)){
    const entry=episodes.get(row.episode)??{episode:row.episode,done:0,running:0,failed:0,seconds:0,by:new Map(),fen:0,unpriced:0,priceVisible:true,refs:[]};
    if(row.status==='done'){entry.done++;entry.seconds+=outputs.reduce((sum,item)=>sum+(Number.isFinite(item.sec)?item.sec:0),0);entry.refs.push(...outputs.map(item=>item.ref));}
    else if(row.status==='queued'||row.status==='running')entry.running++;else entry.failed++;
    entry.by.set(row.account_id,(entry.by.get(row.account_id)??0)+1);
    if(visible){entry.fen+=fen;entry.unpriced+=priced?0:1;}else entry.priceVisible=false;
    episodes.set(row.episode,entry);
   }
  }
  if(row.kind==='image'&&purpose==='asset'&&outputs.length)assets++;
  for(const output of outputs)if(images[purpose].length<IMAGE_PAGE)images[purpose].push({ref:output.ref,video:output.kind==='video'||isVideo(row),job:row.id,account:row.account_id,at:row.started_at,model:row.model,prompt:row.prompt_preview??'',episode:Number.isInteger(row.episode)?row.episode:null,fen:visible&&priced?fen:null});
 }
 const script=scriptOfProject(state,name);
 return {name,script,stage:stageOf({videos,assets},script),members:[...members].sort((a,b)=>b[1]-a[1]).map(([id])=>id),images,
  episodes:[...episodes.values()].sort((a,b)=>a.episode-b.episode).map(entry=>({...entry,by:[...entry.by].sort((a,b)=>b[1]-a[1])[0]?.[0]??null,refs:entry.refs.slice(0,14)})),
  records:rows.slice(0,RECORD_PAGE).map(row=>({id:row.id,account:row.account_id,kind:row.kind,purpose:purposeOf(row),status:row.status,model:row.model,prompt:row.prompt_preview??'',episode:Number.isInteger(row.episode)?row.episode:null,at:row.started_at,error:row.error_kind??null,
   refs:row.status==='done'?outputsOf(row).map(item=>item.ref):[],
   fen:seesAccount(scope,row.account_id)&&row.cost_fen!==null&&row.cost_state!=='unpriced'?Number(row.cost_fen):null,priceVisible:seesAccount(scope,row.account_id)})),
  spend:[...spend.values()].map(entry=>({...entry,total:entry.image+entry.video})).sort((a,b)=>b.total-a.total),
  jobs:rows.length};
}

/**
 * Each drama's cover picture: its newest poster, else its newest asset picture.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {string[]} names Projects.
 * @returns {Map<string,string>} Output ref by project; a project without either picture is absent.
 */
export function projectCovers(db,names){
 const result=new Map();
 if(!generationsConnected(db)||!names.length)return result;
 const wanted=new Set(names);
 for(const row of db.prepare("SELECT project,outputs_json FROM generations WHERE kind='image' AND purpose IN ('poster','asset') AND status='done' AND project IS NOT NULL ORDER BY purpose='poster' DESC,started_at DESC LIMIT ?").all(SCAN)){
  if(!wanted.has(row.project)||result.has(row.project))continue;
  const ref=outputsOf(row)[0]?.ref;
  if(ref)result.set(row.project,ref);
 }
 return result;
}

/**
 * The newest asset pictures of some projects, for the asset library's project directory.
 * @param {import('node:sqlite').DatabaseSync} db Export database.
 * @param {string[]} names Projects.
 * @param {number} [per] Pictures per project.
 * @returns {Map<string,string[]>} Output refs by project, newest first.
 */
export function assetPreviews(db,names,per=4){
 const result=new Map();
 if(!generationsConnected(db)||!names.length)return result;
 const wanted=new Set(names);
 for(const row of db.prepare("SELECT project,outputs_json FROM generations WHERE kind='image' AND purpose='asset' AND status='done' AND project IS NOT NULL ORDER BY started_at DESC LIMIT ?").all(SCAN)){
  if(!wanted.has(row.project))continue;
  const list=result.get(row.project)??[];
  if(list.length>=per)continue;
  list.push(...outputsOf(row).map(item=>item.ref).slice(0,per-list.length));
  result.set(row.project,list);
 }
 return result;
}
