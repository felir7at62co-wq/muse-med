/**
 * Video project records (owner 12-01, video workbench): projects, episodes, shots and clips that the console workbench and
 * Muse's cut card read and write. One private SQLite file holds text only; generated video stays in TOS (our entrance) or
 * in the 剧变 project (剧变 entrance, ids only).
 *
 * A clip is one generated video covering one or more adjacent shots of an episode, with its trace: who asked, through which
 * entrance, the prompt as sent, the model and parameters, the asset versions used, the quote and the cost. Clips are never
 * deleted; a regeneration is a new clip that names the one it `replaces`. A clip that finishes `done` becomes the chosen clip
 * of each shot it covers that has none yet; a shot that already has one keeps it until someone chooses another. A 剧变 task someone started on
 * the 剧变 website is recorded by the gateway's 剧变 copy as an unmatched clip (`via: jubian_web`) with no shots and, when the
 * episode is unknown, no episode.
 *
 * An asset (owner 12-11: which version of an asset is in use is the gateway's) is one character, scene, prop or poster of a project,
 * unique by category and name among the project's live assets. Each version is one picture with its trace, numbered from 1 per asset;
 * versions are never deleted. A version that finishes `done` becomes the asset's picked version when it has none; after that only
 * `chooseAssetVersion` changes it.
 */
import {mkdir,lstat,open} from 'node:fs/promises';
import {dirname,isAbsolute} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';

const SCHEMA_VERSION=5;
/** Clip states. `uncertain` means a paid request may have reached the provider without a definite answer. */
export const CLIP_STATES=Object.freeze(['queued','running','done','failed','uncertain']);
/** Clip entrances: our gateway relay or the 剧变 platform. */
export const CLIP_ENTRANCES=Object.freeze(['ours','jubian']);
/** Cost states, as in the generation records. */
export const COST_STATES=Object.freeze(['estimated','exact','unpriced','refunded']);
/** Asset categories, as on Muse's asset card. */
export const ASSET_CATEGORIES=Object.freeze(['character','scene','prop','poster']);
/** Asset version states; `uncertain` as for clips. */
export const ASSET_VERSION_STATES=Object.freeze(['making','done','failed','uncertain']);
/** Where an asset version came from: generated for Muse or from the console, uploaded, or imported from Muse's own card. */
export const ASSET_ENTRANCES=Object.freeze(['muse','console','upload','import']);
const NEXT={queued:['running','done','failed','uncertain'],running:['done','failed','uncertain'],uncertain:['done','failed'],done:[],failed:[]};
const VERSION_NEXT={making:['done','failed','uncertain'],uncertain:['done','failed'],done:[],failed:[]};
const LIMITS=Object.freeze({name:80,style:40,title:80,script:200000,prompt:8000,line:2000,ask:4000,reason:400,members:50,assets:20,shots:500,episodes:2000,clipShots:30,
 projectAssets:500,versions:200,files:16});
const SHOT_PAGE_LIMIT=8;
const SHOT_PAGE_CURSOR=/^(ep_[0-9a-f]{16})\.([1-9][0-9]*)\.([1-9][0-9]*)$/;

/** A refusal with a stable code, an HTTP status and a Chinese reason. */
export class VideoProjectError extends Error{
 /**
  * @param {string} code Stable code.
  * @param {number} status HTTP status.
  * @param {string} reason Chinese text shown as is.
  * @param {object} [extra] Fields added to the answer, such as `current` on a stale write.
  */
 constructor(code,status,reason,extra={}){super(code);this.code=code;this.status=status;this.reason=reason;this.extra=extra;}
}
const refuse=(code,reason,status=400,extra)=>new VideoProjectError(code,status,reason,extra);
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const parse=(text,fallback)=>{try{return JSON.parse(text);}catch{return fallback;}};
const ACCOUNT=/^[A-Za-z0-9_.:@-]{1,128}$/;
const ID={project:/^pj_[0-9a-f]{16}$/,episode:/^ep_[0-9a-f]{16}$/,shot:/^sh_[0-9a-f]{16}$/,clip:/^cl_[0-9a-f]{16}$/,asset:/^as_[0-9a-f]{16}$/};
// A version's picture: a generation output of our gateway, or a picture the knowledge base keeps (uploads).
const PICTURE_REF=/^(?:go_[0-9a-f]{24}_[0-9]{1,2}|kb:kb\/assets\/[0-9a-f]{2}\/[0-9a-f]{64}\.(?:png|jpg|webp))$/;
const FILE_REF=/^[A-Za-z0-9_.:\/-]{1,200}$/;
const newId=prefix=>prefix+'_'+randomBytes(8).toString('hex');

/**
 * Check a text field.
 * @param {unknown} value Input.
 * @param {string} name Field name for the reason.
 * @param {number} max Maximum length in code units.
 * @param {boolean} [required] Whether an empty value is refused.
 * @returns {string|null} Trimmed text, or null when optional and absent.
 */
function text(value,name,max,required=false){
 if(value===undefined||value===null||value===''){if(required)throw refuse('invalid',`${name} 不能空`);return null;}
 if(typeof value!=='string')throw refuse('invalid',`${name} 要是文字`);
 const out=value.trim();
 if(required&&!out)throw refuse('invalid',`${name} 不能空`);
 if(out.length>max)throw refuse('invalid',`${name} 太长（最多 ${max} 字）`);
 return out;
}
/** Asset references a shot or clip uses; only clip writes retain optional historical picture snapshots. */
function assetsOf(value,{snapshots=false}={}){
 if(value===undefined||value===null)return [];
 if(!Array.isArray(value)||value.length>LIMITS.assets)throw refuse('invalid',`资产最多 ${LIMITS.assets} 个`);
 return value.map(item=>{
  if(!plain(item))throw refuse('invalid','资产要写成 {asset, version}');
  const asset=text(item.asset,'资产名',LIMITS.name,true),version=item.version===undefined||item.version===null?null:item.version;
  if(version!==null&&(!Number.isSafeInteger(version)||version<1))throw refuse('invalid','资产版本要是正整数');
  const kind=text(item.kind,'资产类别',20),jubian=text(item.jubian_asset_id,'剧变资产编号',64),hosting=text(item.hs_asset_id,'剧变素材库编号',64);
  const material=item.material_id===undefined||item.material_id===null?null:item.material_id;
  if(material!==null&&(!Number.isSafeInteger(material)||material<1))throw refuse('invalid','剧变素材版本编号要是正整数');
  let snapshot;
  if(snapshots&&item.snapshot!==undefined){
   const source=item.snapshot;
   if(!plain(source))throw refuse('invalid','资产图片快照不对');
   const id=source.id??null,account=source.account??null,ref=source.ref??null;
   if(id!==null&&(typeof id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(id))||
    account!==null&&(typeof account!=='string'||!ACCOUNT.test(account))||ref!==null&&(typeof ref!=='string'||!FILE_REF.test(ref))||
    ref!==null&&(version===null||id===null||account===null))throw refuse('invalid','资产图片快照缺少版本、身份或有效引用');
   snapshot={id,account,ref};
  }
  return {asset,version,...kind?{kind}:{},...jubian?{jubian_asset_id:jubian}:{},...hosting?{hs_asset_id:hosting}:{},...material===null?{}:{material_id:material},
   ...snapshot===undefined?{}:{snapshot}};
 });
}
/** Generation parameters a shot asks for; unknown keys are refused so typos are visible. */
function paramsOf(value){
 if(value===undefined||value===null)return {};
 if(!plain(value))throw refuse('invalid','参数要是对象');
 const out={};
 for(const [key,item] of Object.entries(value)){
  if(['model','resolution','ratio'].includes(key)){out[key]=text(item,key,80,true);continue;}
  if(key==='seconds'){if(typeof item!=='number'||!Number.isFinite(item)||item<1||item>60)throw refuse('invalid','时长要在 1–60 秒');out.seconds=item;continue;}
  if(key==='audio'){if(typeof item!=='boolean')throw refuse('invalid','audio 要是 true 或 false');out.audio=item;continue;}
  throw refuse('invalid',`参数里没有 ${key}`);
 }
 return out;
}
function secondsOf(value,required){
 if(value===undefined||value===null){if(required)throw refuse('invalid','时长不能空');return null;}
 if(typeof value!=='number'||!Number.isFinite(value)||value<=0||value>600)throw refuse('invalid','时长要在 0–600 秒');
 return Math.round(value*1000)/1000;
}
function membersOf(value,owner){
 if(value===undefined||value===null)return [];
 if(!Array.isArray(value)||value.length>LIMITS.members)throw refuse('invalid',`成员最多 ${LIMITS.members} 个`);
 const out=[];for(const id of value){if(typeof id!=='string'||!ACCOUNT.test(id))throw refuse('invalid','成员账号不对');if(id!==owner&&!out.includes(id))out.push(id);}
 return out;
}
const fenOf=(value,name)=>{if(value===undefined||value===null)return null;if(!Number.isSafeInteger(value)||value<0)throw refuse('invalid',`${name} 要是非负整数（分）`);return value;};
/** A project's planned episode count; null when unset. */
const episodeCountOf=value=>{if(value===undefined||value===null)return null;if(!Number.isSafeInteger(value)||value<1||value>LIMITS.episodes)throw refuse('invalid',`集数要是 1–${LIMITS.episodes} 的整数`);return value;};
/** Durations as text: `4–15 秒的整数` for a run of whole seconds, else the list. */
const durationsText=list=>list.length>1&&list.every((value,index)=>index===0||value===list[index-1]+1)?`${list[0]}–${list.at(-1)} 秒的整数`:`${list.join('、')} 秒`;
const DEFAULT_CHECKS=Object.freeze([
 {field:'seconds',offer:'durations',name:'时长',show:value=>`${value} 秒`,list:durationsText},
 {field:'resolution',offer:'resolutions',name:'清晰度',show:String,list:values=>values.join('、')},
 {field:'ratio',offer:'ratios',name:'比例',show:String,list:values=>values.join('、')},
]);

/**
 * Check a project's default generation parameters against the video models the generation relay accepts (owner 12-11: a value
 * no model can make is refused, never stored or changed). `seconds` is whole seconds. With `model`, the seconds, resolution and
 * ratio must be ones that model makes; without it, ones every video model makes. Without models (generation off) only the
 * general parameter checks apply.
 * @param {unknown} defaults Requested defaults.
 * @param {Array<{id:string, durations:number[], resolutions:string[], ratios:string[]}>|undefined} models Video models, as gen-relay `videoModels()` lists them.
 * @returns {object} The defaults as the store saves them.
 * @throws {VideoProjectError} `invalid`, with `field` and, for a value the models do not offer, `allowed`.
 */
export function checkVideoDefaults(defaults,models){
 const params=paramsOf(defaults);
 if(params.seconds!==undefined&&!Number.isInteger(params.seconds))throw refuse('invalid','默认时长要是整数秒',400,{field:'seconds'});
 if(!models?.length)return params;
 let offer,who;
 if(params.model===undefined){
  const common=key=>models.map(entry=>entry[key]).reduce((left,right)=>left.filter(value=>right.includes(value)));
  offer={durations:common('durations'),resolutions:common('resolutions'),ratios:common('ratios')};
 }else{
  offer=models.find(entry=>entry.id===params.model);
  const ids=models.map(entry=>entry.id);
  if(!offer)throw refuse('invalid',`默认模型 ${params.model} 不是视频模型；可选：${ids.join('、')}`,400,{field:'model',allowed:ids});
  who=`模型 ${offer.id}`;
 }
 for(const check of DEFAULT_CHECKS){
  const value=params[check.field],allowed=offer[check.offer];
  if(value===undefined||allowed.includes(value))continue;
  const shown=check.show(value),gap=/[!-~]$/.test(shown)?' ':'';
  const reason=who?`${who} 出不了 ${shown}；可选${check.name}：${check.list(allowed)}`:`默认${check.name} ${shown}${gap}不是每个视频模型都能出；都能出的${check.name}：${check.list(allowed)}`;
  throw refuse('invalid',reason,400,{field:check.field,allowed});
 }
 return params;
}

/**
 * Open the video project database, creating its private directory (0700) and file (0600) when missing.
 * @param {string} file Absolute database path, for example `<accounts dir>/video-projects/video-projects.sqlite`.
 * @param {object} [options] `{now}` clock in ms.
 * @returns {Promise<ReturnType<typeof createVideoProjectStore>>} Record operations and `close`.
 * @throws {Error} A relative path, a shared or linked directory or file, or a schema newer than this gateway.
 */
export async function openVideoProjectStore(file,{now=Date.now}={}){
 if(!isAbsolute(file))throw Error('Video project database path must be absolute');
 const parent=dirname(file);await mkdir(parent,{recursive:true,mode:0o700});
 const directory=await lstat(parent);if(!directory.isDirectory()||directory.isSymbolicLink()||process.platform!=='win32'&&(directory.mode&0o077)!==0)throw Error('Video project database directory must be private');
 try{const handle=await open(file,'wx',0o600);await handle.close();}catch(error){if(error.code!=='EEXIST')throw error;}
 const metadata=await lstat(file);if(!metadata.isFile()||metadata.isSymbolicLink()||process.platform!=='win32'&&(metadata.mode&0o077)!==0)throw Error('Video project database file must be private');
 const {DatabaseSync}=await import('node:sqlite');
 return createVideoProjectStore(new DatabaseSync(file),{now});
}

/**
 * Video project operations over an open database. All writes are synchronous, so the generation relay can insert a clip in the
 * same step as its job row.
 * @param {object} db `node:sqlite` DatabaseSync.
 * @param {object} [options] `{now}` clock in ms.
 * @returns {object} Operations; every refusal is a {@link VideoProjectError}.
 */
export function createVideoProjectStore(db,{now=Date.now}={}){
 try{
  db.exec('PRAGMA busy_timeout=2000;PRAGMA foreign_keys=ON;');
  const version=db.prepare('PRAGMA user_version').get().user_version;
  if(version>SCHEMA_VERSION)throw Error('Video project database schema is newer than this gateway');
  // Version 1 is the schema first released (r51): clips always had an episode and no 剧变 task column. A new file is made at
  // version 1 and then moved forward like an old one, so every file goes through the same steps.
  if(version===0){
   db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE projects(id TEXT PRIMARY KEY,owner TEXT NOT NULL,name TEXT NOT NULL,ratio TEXT,style TEXT,defaults_json TEXT NOT NULL DEFAULT '{}',
     jubian_script_id INTEGER,members_json TEXT NOT NULL DEFAULT '[]',rev INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,deleted_at INTEGER);
    CREATE UNIQUE INDEX projects_owner_name ON projects(owner,name) WHERE deleted_at IS NULL;
    CREATE INDEX projects_updated ON projects(updated_at);
    CREATE TABLE episodes(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),number INTEGER NOT NULL,title TEXT,script TEXT,
     shot_order_json TEXT NOT NULL DEFAULT '[]',rev INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,deleted_at INTEGER);
    CREATE UNIQUE INDEX episodes_number ON episodes(project_id,number) WHERE deleted_at IS NULL;
    CREATE TABLE shots(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),episode_id TEXT NOT NULL REFERENCES episodes(id),seconds REAL NOT NULL,
     prompt TEXT NOT NULL,line TEXT,assets_json TEXT NOT NULL DEFAULT '[]',params_json TEXT NOT NULL DEFAULT '{}',chosen_clip TEXT,rev INTEGER NOT NULL,
     created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,deleted_at INTEGER);
    CREATE INDEX shots_episode ON shots(episode_id);
    CREATE TABLE clips(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),episode_id TEXT NOT NULL REFERENCES episodes(id),shots_json TEXT NOT NULL,
     replaces TEXT,entrance TEXT NOT NULL,account TEXT NOT NULL,via TEXT NOT NULL,job_id TEXT,jubian_json TEXT,model_json TEXT NOT NULL DEFAULT '{}',
     prompt TEXT,prompt_sha256 TEXT,assets_json TEXT NOT NULL DEFAULT '[]',ask TEXT,quote_fen INTEGER,cost_fen INTEGER,cost_state TEXT,state TEXT NOT NULL,
     reason TEXT,media_json TEXT,seconds REAL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,finished_at INTEGER);
    CREATE UNIQUE INDEX clips_job ON clips(job_id) WHERE job_id IS NOT NULL;
    CREATE INDEX clips_episode ON clips(episode_id,created_at);
    CREATE INDEX clips_project ON clips(project_id,created_at);`);
   try{db.exec('PRAGMA user_version=1;COMMIT;');}catch(error){db.exec('ROLLBACK');throw error;}
  }
  // Version 2: a clip may have no episode (a 剧变 task started on the 剧变 website), and one 剧变 task has at most one clip. SQLite
  // cannot drop NOT NULL in place, so the clips table is copied into a new one; a 剧变 task recorded twice keeps its first clip's id.
  if(version<=1){
   db.exec('BEGIN IMMEDIATE;');
   try{
    db.exec(`CREATE TABLE clips_v2(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),episode_id TEXT REFERENCES episodes(id),shots_json TEXT NOT NULL,
      replaces TEXT,entrance TEXT NOT NULL,account TEXT NOT NULL,via TEXT NOT NULL,job_id TEXT,jubian_task_id TEXT,jubian_json TEXT,model_json TEXT NOT NULL DEFAULT '{}',
      prompt TEXT,prompt_sha256 TEXT,assets_json TEXT NOT NULL DEFAULT '[]',ask TEXT,quote_fen INTEGER,cost_fen INTEGER,cost_state TEXT,state TEXT NOT NULL,
      reason TEXT,media_json TEXT,seconds REAL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,finished_at INTEGER);
     INSERT INTO clips_v2(id,project_id,episode_id,shots_json,replaces,entrance,account,via,job_id,jubian_task_id,jubian_json,model_json,prompt,prompt_sha256,assets_json,ask,
      quote_fen,cost_fen,cost_state,state,reason,media_json,seconds,created_at,updated_at,finished_at)
      SELECT id,project_id,episode_id,shots_json,replaces,entrance,account,via,job_id,NULL,jubian_json,model_json,prompt,prompt_sha256,assets_json,ask,
      quote_fen,cost_fen,cost_state,state,reason,media_json,seconds,created_at,updated_at,finished_at FROM clips;
     UPDATE clips_v2 SET jubian_task_id=CAST(json_extract(jubian_json,'$.task_id') AS TEXT)
      WHERE rowid IN (SELECT MIN(rowid) FROM clips_v2 WHERE jubian_json IS NOT NULL AND json_extract(jubian_json,'$.task_id') IS NOT NULL GROUP BY json_extract(jubian_json,'$.task_id'));
     DROP TABLE clips;
     ALTER TABLE clips_v2 RENAME TO clips;
     CREATE UNIQUE INDEX clips_job ON clips(job_id) WHERE job_id IS NOT NULL;
     CREATE UNIQUE INDEX clips_jubian_task ON clips(jubian_task_id) WHERE jubian_task_id IS NOT NULL;
     CREATE INDEX clips_episode ON clips(episode_id,created_at);
     CREATE INDEX clips_project ON clips(project_id,created_at);
     CREATE INDEX projects_jubian ON projects(jubian_script_id) WHERE deleted_at IS NULL;
     PRAGMA user_version=2;COMMIT;`);
   }catch(error){db.exec('ROLLBACK');throw error;}
  }
  // Version 3 saves source durations on new clips and tracks changes to episode shot pages independently of edits to the episode.
  if(version<=2){
   db.exec('BEGIN IMMEDIATE;');
   try{db.exec(`ALTER TABLE clips ADD COLUMN shot_seconds_json TEXT;
    ALTER TABLE episodes ADD COLUMN shot_page_rev INTEGER NOT NULL DEFAULT 1;
    PRAGMA user_version=3;COMMIT;`);}
   catch(error){db.exec('ROLLBACK');throw error;}
  }
  // Version 4 adds a project's planned episode count (owner 12-11); existing projects have none.
  if(version<=3){
   db.exec('BEGIN IMMEDIATE;');
   try{db.exec('ALTER TABLE projects ADD COLUMN episode_count INTEGER;PRAGMA user_version=4;COMMIT;');}
   catch(error){db.exec('ROLLBACK');throw error;}
  }
  // Version 5 adds assets and their versions; nothing earlier changes.
  if(version<=4){
   db.exec('BEGIN IMMEDIATE;');
   try{db.exec(`CREATE TABLE assets(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id),category TEXT NOT NULL,name TEXT NOT NULL,prompt TEXT,
     ratio TEXT,model TEXT,base TEXT,allow_text INTEGER NOT NULL DEFAULT 0,picked INTEGER,rev INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
     deleted_at INTEGER);
    CREATE UNIQUE INDEX assets_name ON assets(project_id,category,name) WHERE deleted_at IS NULL;
    CREATE TABLE asset_versions(asset_id TEXT NOT NULL REFERENCES assets(id),n INTEGER NOT NULL,state TEXT NOT NULL,entrance TEXT NOT NULL,account TEXT NOT NULL,
     job_id TEXT,ref TEXT,model TEXT,prompt TEXT,prompt_sha256 TEXT,files_json TEXT NOT NULL DEFAULT '[]',quote_fen INTEGER,cost_fen INTEGER,cost_state TEXT,reason TEXT,
     created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,finished_at INTEGER,PRIMARY KEY(asset_id,n)) WITHOUT ROWID;
    CREATE UNIQUE INDEX asset_versions_job ON asset_versions(job_id) WHERE job_id IS NOT NULL;
    PRAGMA user_version=5;COMMIT;`);}
   catch(error){db.exec('ROLLBACK');throw error;}
  }
  db.exec('PRAGMA journal_mode=WAL;PRAGMA synchronous=NORMAL;');
 }catch(error){db.close();throw error;}

 const one=(sql,...args)=>db.prepare(sql).get(...args);
 const all=(sql,...args)=>db.prepare(sql).all(...args);
 const run=(sql,...args)=>db.prepare(sql).run(...args);
 function tx(work,{readOnly=false}={}){db.exec(readOnly?'BEGIN':'BEGIN IMMEDIATE');try{const out=work();db.exec('COMMIT');return out;}catch(error){db.exec('ROLLBACK');throw error;}}

 const projectView=row=>row&&{id:row.id,owner:row.owner,name:row.name,ratio:row.ratio,style:row.style,defaults:parse(row.defaults_json,{}),episode_count:row.episode_count,
  jubian_script_id:row.jubian_script_id,members:parse(row.members_json,[]),rev:row.rev,created_at:row.created_at,updated_at:row.updated_at};
 const episodeView=row=>row&&{id:row.id,project_id:row.project_id,number:row.number,title:row.title,script:row.script,shot_order:parse(row.shot_order_json,[]),rev:row.rev,
  created_at:row.created_at,updated_at:row.updated_at};
 const shotView=row=>row&&{id:row.id,project_id:row.project_id,episode_id:row.episode_id,seconds:row.seconds,prompt:row.prompt,line:row.line,assets:parse(row.assets_json,[]),
  params:parse(row.params_json,{}),chosen_clip:row.chosen_clip,rev:row.rev,created_at:row.created_at,updated_at:row.updated_at};
 const clipView=row=>{
  if(!row)return row;
  const timing=parse(row.shot_seconds_json,null);
  return {id:row.id,project_id:row.project_id,episode_id:row.episode_id,shots:parse(row.shots_json,[]),replaces:row.replaces,entrance:row.entrance,
   account:row.account,via:row.via,job_id:row.job_id,jubian:parse(row.jubian_json,null),model:parse(row.model_json,{}),prompt:row.prompt,prompt_sha256:row.prompt_sha256,
   assets:parse(row.assets_json,[]),ask:row.ask,quote_fen:row.quote_fen,cost_fen:row.cost_fen,cost_state:row.cost_state,state:row.state,reason:row.reason,
   media:parse(row.media_json,null),seconds:row.seconds,...timing===null?{}:{shot_seconds:timing},
   created_at:row.created_at,updated_at:row.updated_at,finished_at:row.finished_at};
 };

 const versionView=row=>({n:row.n,state:row.state,entrance:row.entrance,account:row.account,job_id:row.job_id,ref:row.ref,model:row.model,prompt:row.prompt,
  prompt_sha256:row.prompt_sha256,files:parse(row.files_json,[]),quote_fen:row.quote_fen,cost_fen:row.cost_fen,cost_state:row.cost_state,reason:row.reason,
  created_at:row.created_at,updated_at:row.updated_at,finished_at:row.finished_at});
 const assetView=row=>row&&{id:row.id,project_id:row.project_id,category:row.category,name:row.name,prompt:row.prompt,ratio:row.ratio,model:row.model,base:row.base,
  allow_text:row.allow_text===1,picked:row.picked,rev:row.rev,created_at:row.created_at,updated_at:row.updated_at,
  versions:all('SELECT * FROM asset_versions WHERE asset_id=? ORDER BY n',row.id).map(versionView)};
 const liveAsset=id=>{if(typeof id!=='string'||!ID.asset.test(id))throw refuse('not_found','没有这个资产',404);const row=one('SELECT * FROM assets WHERE id=? AND deleted_at IS NULL',id);if(!row)throw refuse('not_found','没有这个资产',404);return row;};
 const liveProject=id=>{if(typeof id!=='string'||!ID.project.test(id))throw refuse('not_found','没有这个项目',404);const row=one('SELECT * FROM projects WHERE id=? AND deleted_at IS NULL',id);if(!row)throw refuse('not_found','没有这个项目',404);return row;};
 const liveEpisode=id=>{if(typeof id!=='string'||!ID.episode.test(id))throw refuse('not_found','没有这一集',404);const row=one('SELECT * FROM episodes WHERE id=? AND deleted_at IS NULL',id);if(!row)throw refuse('not_found','没有这一集',404);return row;};
 const liveShot=id=>{if(typeof id!=='string'||!ID.shot.test(id))throw refuse('not_found','没有这个镜头',404);const row=one('SELECT * FROM shots WHERE id=? AND deleted_at IS NULL',id);if(!row)throw refuse('not_found','没有这个镜头',404);return row;};
 const anyClip=id=>{if(typeof id!=='string'||!ID.clip.test(id))throw refuse('not_found','没有这条片子',404);const row=one('SELECT * FROM clips WHERE id=?',id);if(!row)throw refuse('not_found','没有这条片子',404);return row;};
 const checkRev=(row,rev,view)=>{if(rev!==row.rev)throw refuse('stale','别人刚改过，这是现在的样子',409,{current:view(row)});};
 const touchProject=(id,time)=>run('UPDATE projects SET updated_at=? WHERE id=?',time,id);
 const touchShotPage=id=>run('UPDATE episodes SET shot_page_rev=shot_page_rev+1 WHERE id=?',id);

 /** Whether an account may change a project: its owner or a member. */
 const mayWrite=(project,account)=>project.owner===account||parse(project.members_json,[]).includes(account);

 /** Ordered shots with chosen and latest clips. A page omits media and includes the source shot durations. */
 function shotsOf(episode,selected){
  const order=selected??parse(episode.shot_order_json,[]);
  if(!order.length)return [];
  const placeholders=selected?.map(()=>'?').join(',');
  const rowFilter=selected?` AND id IN (${placeholders})`:'';
  const clipFilter=selected?` AND EXISTS (SELECT 1 FROM json_each(shots_json) WHERE value IN (${placeholders}))`:'';
  const extraColumn=selected?',shot_seconds_json':',media_json';
  const rows=all('SELECT * FROM shots WHERE episode_id=? AND deleted_at IS NULL'+rowFilter,episode.id,...(selected??[]));
  const byId=new Map(rows.map(row=>[row.id,row]));
  const clips=all('SELECT id,shots_json,entrance,state,reason,seconds,cost_fen,quote_fen,cost_state,created_at,finished_at'+extraColumn+' FROM clips WHERE episode_id=?'+clipFilter+
   ' ORDER BY created_at DESC,id DESC',episode.id,...(selected??[])).map(clipSummary);
  return order.filter(id=>byId.has(id)).map(id=>{
   const shot=shotView(byId.get(id));
   const touching=clips.filter(clip=>clip.shots.includes(id));
   const chosen=shot.chosen_clip?touching.find(clip=>clip.id===shot.chosen_clip)??null:null;
   return {...shot,chosen,latest:touching[0]??null,clips:touching.length};
  });
 }
 /** The asset versions the covered shots name, once each, for a clip whose caller gave none. */
 const shotAssets=ids=>{const seen=new Map();for(const id of ids)for(const item of parse(one('SELECT assets_json FROM shots WHERE id=?',id)?.assets_json??'[]',[]))seen.set(item.asset+'#'+(item.version??''),item);return [...seen.values()].slice(0,LIMITS.assets);};
 const clipSummary=clip=>{
  const shots=parse(clip.shots_json,[]);
  const timing=parse(clip.shot_seconds_json,null);
  return {id:clip.id,shots,entrance:clip.entrance,state:clip.state,reason:clip.reason,seconds:clip.seconds,cost_fen:clip.cost_fen,
   quote_fen:clip.quote_fen,cost_state:clip.cost_state,...timing===null?{}:{shot_seconds:timing},
   ...'media_json' in clip?{media:parse(clip.media_json,null)}:{},
   created_at:clip.created_at,finished_at:clip.finished_at};
 };

 /** Validate a clip record and build its column values after `id`, up to `seconds`; nothing is written. */
 function clipRow(input){
   const unmatched=input.entrance==='jubian'&&input.via==='jubian_web';
   let shots=[];
   if(unmatched){
    if(Array.isArray(input.shot_ids)&&input.shot_ids.length)throw refuse('invalid','剧变网页上出的片子不对镜头；对上镜头的由 Muse 提交时记下');
    if(typeof input.account!=='string'||!ACCOUNT.test(input.account))throw refuse('invalid','账号不对');
    liveProject(input.project_id);
    if(input.episode_id!==undefined&&input.episode_id!==null&&liveEpisode(input.episode_id).project_id!==input.project_id)throw refuse('invalid','这一集不在这个项目里');
   }else({shots}=api.checkTarget({account:input.account,project_id:input.project_id,episode_id:input.episode_id,shot_ids:input.shot_ids,replaces:input.replaces}));
   if(!CLIP_ENTRANCES.includes(input.entrance))throw refuse('invalid','入口要是 ours 或 jubian');
   const state=input.state??'queued';if(!CLIP_STATES.includes(state))throw refuse('invalid','状态不对');
   let jubian=null;
   if(input.entrance==='ours'){if(typeof input.job_id!=='string'||!/^gj_[0-9a-f]{8,64}$/.test(input.job_id))throw refuse('invalid','我们的片子要有任务号');}
   else{
    if(!plain(input.jubian))throw refuse('invalid','剧变的片子要有剧变任务号');
    const id=value=>value===undefined||value===null?null:String(value);
    const task=id(input.jubian.task_id);if(!task||!/^[0-9A-Za-z_-]{1,40}$/.test(task))throw refuse('invalid','剧变任务号不对');
    jubian={task_id:task,sub_task_id:id(input.jubian.sub_task_id),storyboard_id:id(input.jubian.storyboard_id),script_id:id(input.jubian.script_id)};
   }
   const prompt=text(input.prompt,'提示词',LIMITS.prompt),model=plain(input.model)?paramsOf(Object.fromEntries(Object.entries(input.model).filter(([key])=>['model','resolution','ratio','seconds','audio'].includes(key)))):{};
   return {jubian,shots,values:[input.project_id,input.episode_id??null,JSON.stringify(shots),unmatched?null:input.replaces??null,input.entrance,input.account,
    ['muse','console','jubian_web'].includes(input.via)?input.via:'muse',input.entrance==='ours'?input.job_id:null,jubian?.task_id??null,jubian&&JSON.stringify(jubian),JSON.stringify(model),
    prompt,prompt===null?null:createHash('sha256').update(prompt).digest('hex'),JSON.stringify(input.assets===undefined||input.assets===null?shotAssets(shots):assetsOf(input.assets,{snapshots:input.entrance==='ours'})),
    text(input.ask,'引用和意见',LIMITS.ask),fenOf(input.quote_fen,'报价'),fenOf(input.cost_fen,'花费'),input.cost_state&&COST_STATES.includes(input.cost_state)?input.cost_state:null,state,
    text(input.reason,'原因',LIMITS.reason),null,secondsOf(input.seconds,false)]};
 }

 /** The editable fields of an asset, from `fields` over `row` (absent on create). */
 function assetFields(fields,row,projectId){
  const next={prompt:row?.prompt??null,ratio:row?.ratio??null,model:row?.model??null,base:row?.base??null,allow_text:row?.allow_text??0};
  if('prompt' in fields)next.prompt=text(fields.prompt,'提示词',LIMITS.prompt);
  if('ratio' in fields)next.ratio=text(fields.ratio,'比例',10);
  if('model' in fields)next.model=text(fields.model,'模型',80);
  if('allow_text' in fields){if(typeof fields.allow_text!=='boolean')throw refuse('invalid','allow_text 要是 true 或 false');next.allow_text=fields.allow_text?1:0;}
  if('base' in fields){
   const base=fields.base;
   if(base!==null&&base!==undefined){
    if(base===row?.id)throw refuse('invalid','主造型不能是它自己');
    if(liveAsset(base).project_id!==projectId)throw refuse('invalid','主造型要是同一个项目里的资产');
   }
   next.base=base??null;
  }
  return next;
 }
 /** Validate an asset version and build its columns after `n`; nothing is written. */
 function versionRow(input){
  if(!ASSET_ENTRANCES.includes(input.entrance))throw refuse('invalid','入口要是 muse、console、upload 或 import');
  if(typeof input.account!=='string'||!ACCOUNT.test(input.account))throw refuse('invalid','账号不对');
  const generated=input.entrance==='muse'||input.entrance==='console';
  if(generated!==(typeof input.job_id==='string'))throw refuse('invalid','出的图要有任务号，上传和导入的不要');
  if(generated&&!/^gj_[0-9a-f]{8,64}$/.test(input.job_id))throw refuse('invalid','任务号不对');
  const state=input.state??(generated?'making':'done');
  if(!ASSET_VERSION_STATES.includes(state))throw refuse('invalid','状态不对');
  if(!generated&&state!=='done')throw refuse('invalid','上传和导入的版本只能是 done');
  const ref=input.ref??null;
  if(ref!==null&&(typeof ref!=='string'||!PICTURE_REF.test(ref)))throw refuse('invalid','图片编号不对');
  if(state==='done'&&ref===null)throw refuse('invalid','出好的版本要有图片编号');
  if(input.entrance==='upload'&&!ref.startsWith('kb:')||input.entrance==='import'&&!ref.startsWith('go_'))throw refuse('invalid','上传的图存在知识库里，导入的图是我们网关出的');
  const files=input.files===undefined||input.files===null?[]:input.files;
  if(!Array.isArray(files)||files.length>LIMITS.files||files.some(file=>typeof file!=='string'||!FILE_REF.test(file)))throw refuse('invalid',`参考图最多 ${LIMITS.files} 张，每张写它的编号`);
  const prompt=text(input.prompt,'提示词',LIMITS.prompt);
  return [state,input.entrance,input.account,generated?input.job_id:null,ref,text(input.model,'模型',80),prompt,prompt===null?null:createHash('sha256').update(prompt).digest('hex'),
   JSON.stringify(files),fenOf(input.quote_fen,'报价'),fenOf(input.cost_fen,'花费'),input.cost_state&&COST_STATES.includes(input.cost_state)?input.cost_state:null,text(input.reason,'原因',LIMITS.reason)];
 }

 const api={
  mayWrite,
  /**
   * Whether an account owns or belongs to a live project.
   * @param {string} id Project id.
   * @param {string} account Account id.
   * @returns {boolean} False for a missing, deleted or malformed project id.
   */
  isMember(id,account){
   if(typeof id!=='string'||!ID.project.test(id))return false;
   const row=one('SELECT * FROM projects WHERE id=? AND deleted_at IS NULL',id);
   return !!row&&mayWrite(row,account);
  },
  /**
   * Live projects a viewer may read, newest change first, at most `limit`: the viewer's own, those listing the viewer as a member,
   * and those of `owners` (the owners whose work the viewer list lets the viewer see). The filter applies before the limit.
   * @param {{viewer:string, owners?:string[], limit?:number}} options Viewer, visible owners and page size.
   * @returns {object[]} Projects.
   */
  listProjects({viewer,owners=[],limit=500}){
   return all(`SELECT * FROM projects WHERE deleted_at IS NULL AND (owner=? OR owner IN (SELECT value FROM json_each(?))
     OR EXISTS (SELECT 1 FROM json_each(projects.members_json) WHERE value=?))
     ORDER BY updated_at DESC,id DESC LIMIT ?`,viewer,JSON.stringify(owners),viewer,Math.min(Math.max(1,limit|0),2000)).map(projectView);
  },
  /** @returns {string[]} The owners of live projects, each once. */
  projectOwners(){return all('SELECT DISTINCT owner FROM projects WHERE deleted_at IS NULL ORDER BY owner').map(row=>row.owner);},
  /** @returns {object} One live project with its episodes summarised. */
  getProject(id){
   const row=liveProject(id);
   const episodes=all('SELECT * FROM episodes WHERE project_id=? AND deleted_at IS NULL ORDER BY number',id).map(episode=>{
    const shots=shotsOf(episode);
    return {id:episode.id,number:episode.number,title:episode.title,rev:episode.rev,updated_at:episode.updated_at,shots:shots.length,
     done:shots.filter(shot=>shot.chosen?.state==='done').length,making:shots.filter(shot=>['queued','running','uncertain'].includes(shot.latest?.state)).length,
     failed:shots.filter(shot=>shot.latest?.state==='failed'&&shot.chosen?.state!=='done').length,seconds:Math.round(shots.reduce((sum,shot)=>sum+shot.seconds,0)*10)/10};
   });
   return {...projectView(row),episodes};
  },
  /** Raw project row for access checks. */
  projectRow:liveProject,
  createProject({owner,name,ratio,style,defaults,episode_count,jubian_script_id,members}){
   if(typeof owner!=='string'||!ACCOUNT.test(owner))throw refuse('invalid','账号不对');
   const clean=text(name,'项目名',LIMITS.name,true),time=now();
   const taken=one('SELECT id FROM projects WHERE owner=? AND name=? AND deleted_at IS NULL',owner,clean);
   if(taken)throw refuse('name_taken','你已经有一个同名项目',409,{id:taken.id});
   if(jubian_script_id!==undefined&&jubian_script_id!==null&&(!Number.isSafeInteger(jubian_script_id)||jubian_script_id<1))throw refuse('invalid','剧变项目编号不对');
   const id=newId('pj');
   run('INSERT INTO projects(id,owner,name,ratio,style,defaults_json,episode_count,jubian_script_id,members_json,rev,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,1,?,?)',
    id,owner,clean,text(ratio,'比例',10),text(style,'风格',LIMITS.style),JSON.stringify(paramsOf(defaults)),episodeCountOf(episode_count),jubian_script_id??null,
    JSON.stringify(membersOf(members,owner)),time,time);
   return projectView(one('SELECT * FROM projects WHERE id=?',id));
  },
  updateProject(id,rev,fields){
   const row=liveProject(id);checkRev(row,rev,projectView);
   const next={name:row.name,ratio:row.ratio,style:row.style,defaults_json:row.defaults_json,episode_count:row.episode_count,jubian_script_id:row.jubian_script_id,members_json:row.members_json};
   if('name' in fields){next.name=text(fields.name,'项目名',LIMITS.name,true);const taken=one('SELECT id FROM projects WHERE owner=? AND name=? AND deleted_at IS NULL AND id<>?',row.owner,next.name,id);if(taken)throw refuse('name_taken','你已经有一个同名项目',409,{id:taken.id});}
   if('ratio' in fields)next.ratio=text(fields.ratio,'比例',10);
   if('style' in fields)next.style=text(fields.style,'风格',LIMITS.style);
   if('defaults' in fields)next.defaults_json=JSON.stringify(paramsOf(fields.defaults));
   if('episode_count' in fields)next.episode_count=episodeCountOf(fields.episode_count);
   if('jubian_script_id' in fields){const value=fields.jubian_script_id;if(value!==null&&(!Number.isSafeInteger(value)||value<1))throw refuse('invalid','剧变项目编号不对');next.jubian_script_id=value;}
   if('members' in fields)next.members_json=JSON.stringify(membersOf(fields.members,row.owner));
   run('UPDATE projects SET name=?,ratio=?,style=?,defaults_json=?,episode_count=?,jubian_script_id=?,members_json=?,rev=rev+1,updated_at=? WHERE id=?',
    next.name,next.ratio,next.style,next.defaults_json,next.episode_count,next.jubian_script_id,next.members_json,now(),id);
   return projectView(one('SELECT * FROM projects WHERE id=?',id));
  },
  deleteProject(id,rev){
   const row=liveProject(id);checkRev(row,rev,projectView);const time=now();
   tx(()=>{run('UPDATE projects SET deleted_at=?,updated_at=? WHERE id=?',time,time,id);run('UPDATE episodes SET deleted_at=? WHERE project_id=? AND deleted_at IS NULL',time,id);run('UPDATE shots SET deleted_at=? WHERE project_id=? AND deleted_at IS NULL',time,id);});
   return {id,deleted:true};
  },

  createEpisode({project_id,number,title,script}){
   const project=liveProject(project_id);
   if(!Number.isSafeInteger(number)||number<1||number>9999)throw refuse('invalid','集数要是 1–9999 的整数');
   if(one('SELECT id FROM episodes WHERE project_id=? AND number=? AND deleted_at IS NULL',project.id,number))throw refuse('episode_taken',`第 ${number} 集已经有了`,409);
   if(one('SELECT COUNT(*) n FROM episodes WHERE project_id=? AND deleted_at IS NULL',project.id).n>=LIMITS.episodes)throw refuse('too_many',`一个项目最多 ${LIMITS.episodes} 集`);
   const id=newId('ep'),time=now();
   tx(()=>{run('INSERT INTO episodes(id,project_id,number,title,script,shot_order_json,rev,created_at,updated_at) VALUES(?,?,?,?,?,\'[]\',1,?,?)',id,project.id,number,text(title,'标题',LIMITS.title),text(script,'剧本',LIMITS.script),time,time);touchProject(project.id,time);});
   return api.getEpisode(id);
  },
  /** @returns {object} One episode with its shots in order, each with chosen and newest clip. */
  getEpisode(id){const row=liveEpisode(id);return {...episodeView(row),shots:shotsOf(row)};},
  /**
   * Read a bounded page of ordered shots. The cursor expires when the episode number, shots or their clip summaries change.
   * @param {string} id Episode ID.
   * @param {{cursor?:string,limit?:number}} options Previous continuation cursor and maximum shots.
   * @returns {{episode_id:string,number:number,shots:object[],next_cursor:string|null}} The page and its continuation.
   */
  listEpisodeShots(id,{cursor,limit=SHOT_PAGE_LIMIT}={}){
   return tx(()=>{
    const row=liveEpisode(id),order=parse(row.shot_order_json,[]);
    if(!Number.isSafeInteger(limit)||limit<1||limit>SHOT_PAGE_LIMIT)throw refuse('invalid',`每页镜头数要是 1–${SHOT_PAGE_LIMIT} 的整数`);
    let offset=0;
    if(cursor!==undefined){
     const parts=SHOT_PAGE_CURSOR.exec(cursor);
     if(!parts||parts[1]!==id||!Number.isSafeInteger(Number(parts[2]))||!Number.isSafeInteger(Number(parts[3])))throw refuse('invalid','要用上一页返回的镜头游标');
     if(Number(parts[2])!==row.shot_page_rev)throw refuse('stale','这一集刚改过，请从第一页重新读取镜头',409);
     offset=Number(parts[3]);
     if(offset>=order.length)throw refuse('invalid','镜头游标超出了这一集的范围');
    }
    const end=offset+limit;
    return {episode_id:id,number:row.number,shots:shotsOf(row,order.slice(offset,end)),next_cursor:end<order.length?`${id}.${row.shot_page_rev}.${end}`:null};
   },{readOnly:true});
  },
  episodeRow:liveEpisode,
  updateEpisode(id,rev,fields){
   const row=liveEpisode(id);checkRev(row,rev,episodeView);
   let title=row.title,script=row.script,order=row.shot_order_json,number=row.number;
   if('title' in fields)title=text(fields.title,'标题',LIMITS.title);
   if('script' in fields)script=text(fields.script,'剧本',LIMITS.script);
   if('number' in fields){number=fields.number;if(!Number.isSafeInteger(number)||number<1||number>9999)throw refuse('invalid','集数要是 1–9999 的整数');if(one('SELECT id FROM episodes WHERE project_id=? AND number=? AND deleted_at IS NULL AND id<>?',row.project_id,number,id))throw refuse('episode_taken',`第 ${number} 集已经有了`,409);}
   if('shot_order' in fields){
    const want=fields.shot_order,live=all('SELECT id FROM shots WHERE episode_id=? AND deleted_at IS NULL',id).map(shot=>shot.id);
    if(!Array.isArray(want)||want.length!==live.length||new Set(want).size!==want.length||!want.every(item=>live.includes(item)))throw refuse('invalid','镜头顺序要列出这一集现有的每个镜头，各一次');
    order=JSON.stringify(want);
   }
   const time=now();
   tx(()=>{run('UPDATE episodes SET number=?,title=?,script=?,shot_order_json=?,rev=rev+1,shot_page_rev=shot_page_rev+1,updated_at=? WHERE id=?',number,title,script,order,time,id);touchProject(row.project_id,time);});
   return api.getEpisode(id);
  },
  deleteEpisode(id,rev){
   const row=liveEpisode(id);checkRev(row,rev,episodeView);const time=now();
   tx(()=>{run('UPDATE episodes SET deleted_at=?,updated_at=? WHERE id=?',time,time,id);run('UPDATE shots SET deleted_at=? WHERE episode_id=? AND deleted_at IS NULL',time,id);touchProject(row.project_id,time);});
   return {id,deleted:true};
  },

  createShot({episode_id,after,seconds,prompt,line,assets,params}){
   const episode=liveEpisode(episode_id),order=parse(episode.shot_order_json,[]);
   if(order.length>=LIMITS.shots)throw refuse('too_many',`一集最多 ${LIMITS.shots} 个镜头`);
   let at=order.length;
   if(after!==undefined){if(after===null)at=0;else{const index=order.indexOf(after);if(index<0)throw refuse('invalid','after 要是这一集里的镜头');at=index+1;}}
   const id=newId('sh'),time=now();
   const row={seconds:secondsOf(seconds,true),prompt:text(prompt,'提示词',LIMITS.prompt,true),line:text(line,'台词',LIMITS.line),assets:assetsOf(assets),params:paramsOf(params)};
   order.splice(at,0,id);
   tx(()=>{
    run('INSERT INTO shots(id,project_id,episode_id,seconds,prompt,line,assets_json,params_json,rev,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,1,?,?)',
     id,episode.project_id,episode.id,row.seconds,row.prompt,row.line,JSON.stringify(row.assets),JSON.stringify(row.params),time,time);
    run('UPDATE episodes SET shot_order_json=?,rev=rev+1,shot_page_rev=shot_page_rev+1,updated_at=? WHERE id=?',JSON.stringify(order),time,episode.id);touchProject(episode.project_id,time);
   });
   return shotView(one('SELECT * FROM shots WHERE id=?',id));
  },
  shotRow:liveShot,
  updateShot(id,rev,fields){
   const row=liveShot(id);checkRev(row,rev,shotView);
   const next={seconds:row.seconds,prompt:row.prompt,line:row.line,assets_json:row.assets_json,params_json:row.params_json};
   if('seconds' in fields)next.seconds=secondsOf(fields.seconds,true);
   if('prompt' in fields)next.prompt=text(fields.prompt,'提示词',LIMITS.prompt,true);
   if('line' in fields)next.line=text(fields.line,'台词',LIMITS.line);
   if('assets' in fields)next.assets_json=JSON.stringify(assetsOf(fields.assets));
   if('params' in fields)next.params_json=JSON.stringify(paramsOf(fields.params));
   const time=now();
   tx(()=>{run('UPDATE shots SET seconds=?,prompt=?,line=?,assets_json=?,params_json=?,rev=rev+1,updated_at=? WHERE id=?',next.seconds,next.prompt,next.line,next.assets_json,next.params_json,time,id);touchShotPage(row.episode_id);touchProject(row.project_id,time);});
   return shotView(one('SELECT * FROM shots WHERE id=?',id));
  },
  deleteShot(id,rev){
   const row=liveShot(id);checkRev(row,rev,shotView);const episode=liveEpisode(row.episode_id),time=now();
   const order=parse(episode.shot_order_json,[]).filter(item=>item!==id);
   tx(()=>{run('UPDATE shots SET deleted_at=?,updated_at=? WHERE id=?',time,time,id);run('UPDATE episodes SET shot_order_json=?,rev=rev+1,shot_page_rev=shot_page_rev+1,updated_at=? WHERE id=?',JSON.stringify(order),time,episode.id);touchProject(row.project_id,time);});
   return {id,deleted:true};
  },
  /** Make a finished clip the one a shot uses. */
  chooseClip(shotId,clipId){
   const shot=liveShot(shotId),clip=anyClip(clipId);
   if(!parse(clip.shots_json,[]).includes(shot.id))throw refuse('invalid','这条片子不是这个镜头的');
   if(clip.state!=='done')throw refuse('not_done','这条片子还没出好');
   const time=now();
   tx(()=>{run('UPDATE shots SET chosen_clip=?,rev=rev+1,updated_at=? WHERE id=?',clip.id,time,shot.id);touchShotPage(shot.episode_id);touchProject(shot.project_id,time);});
   return shotView(one('SELECT * FROM shots WHERE id=?',shot.id));
  },

  /**
   * Check where a clip will go before anything is charged: the shots exist, belong to the episode, are adjacent in its order,
   * and the account may write the project.
   * @param {{account:string, project_id:string, episode_id:string, shot_ids:string[], replaces?:string|null}} target Where.
   * @returns {{project:object, episode:object, shots:string[]}} The checked target.
   */
  checkTarget({account,project_id,episode_id,shot_ids,replaces}){
   const project=liveProject(project_id),episode=liveEpisode(episode_id);
   if(episode.project_id!==project.id)throw refuse('invalid','这一集不在这个项目里');
   if(!mayWrite(project,account))throw refuse('forbidden','你不能改这个项目',403);
   if(!Array.isArray(shot_ids)||!shot_ids.length||shot_ids.length>LIMITS.clipShots||new Set(shot_ids).size!==shot_ids.length)throw refuse('invalid',`一条片子要对上 1–${LIMITS.clipShots} 个镜头`);
   const order=parse(episode.shot_order_json,[]),indexes=shot_ids.map(id=>order.indexOf(id));
   if(indexes.some(index=>index<0))throw refuse('invalid','有的镜头不在这一集里');
   const sorted=[...indexes].sort((a,b)=>a-b);
   if(sorted.some((index,i)=>i&&index!==sorted[i-1]+1))throw refuse('invalid','一条片子只能对上相邻的镜头');
   if(replaces!==undefined&&replaces!==null){const old=anyClip(replaces);if(old.episode_id!==episode.id)throw refuse('invalid','replaces 要是这一集的片子');}
   return {project:projectView(project),episode:episodeView(episode),shots:sorted.map(index=>order[index])};
  },
  /**
   * Check a clip record exactly as {@link insertClip} would, without writing it, so a caller can refuse before spending.
   * @param {object} input Clip fields.
   * @returns {void}
   */
  checkClip(input){clipRow(input);},
  /**
   * Record a clip. Our entrance needs the generation `job_id`; the 剧变 entrance needs `jubian.task_id`.
   * @param {object} input Clip fields (see the module comment).
   * @returns {object} The stored clip.
   */
  insertClip(input){
   const id=newId('cl'),time=now();
   let taskId;
   try{
    return tx(()=>{
     const {values,jubian,shots}=clipRow(input);
     taskId=jubian?.task_id;
     const timing=shots.length?JSON.stringify(shots.map(shot=>liveShot(shot).seconds)):null;
     run(`INSERT INTO clips(id,project_id,episode_id,shots_json,replaces,entrance,account,via,job_id,jubian_task_id,jubian_json,model_json,prompt,prompt_sha256,assets_json,ask,quote_fen,cost_fen,cost_state,state,reason,media_json,seconds,created_at,updated_at,finished_at,shot_seconds_json)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,id,...values,time,time,null,timing);
     if(shots.length)touchShotPage(input.episode_id);
     touchProject(input.project_id,time);
     return clipView(one('SELECT * FROM clips WHERE id=?',id));
    });
   }catch(error){if(/UNIQUE/.test(String(error?.message)))throw refuse('clip_exists','这个任务已经有片子记录了',409,{id:(input.entrance==='ours'?api.clipByJob(input.job_id):api.clipByJubianTask(taskId))?.id});throw error;}
  },
  /**
   * Discard an unsubmitted clip after the ledger refuses its hold.
   * @param {string} jobId Generation job of the provisional clip.
   * @returns {boolean} Whether the clip was removed.
   */
  discardProvisionalOurClip(jobId){
   return tx(()=>{
    const removed=one("DELETE FROM clips WHERE job_id=? AND entrance='ours' AND state='queued' RETURNING episode_id",jobId);
    if(removed===undefined)return false;
    touchShotPage(removed.episode_id);
    return true;
   });
  },
  getClip(id){return clipView(anyClip(id));},
  clipByJob(jobId){return clipView(one('SELECT * FROM clips WHERE job_id=?',jobId));},
  /** Clips awaiting a definitive outcome from their recorded generation job.
   * @returns {Array<{id:string,job_id:string,account:string,state:string}>} Our queued, running and uncertain clips.
   */
  pendingOurClips(){
   return all("SELECT id,job_id,account,state FROM clips WHERE entrance='ours' AND state IN ('queued','running','uncertain') AND job_id IS NOT NULL");
  },
  /** @returns {object|undefined} The clip recorded for a 剧变 video task. */
  clipByJubianTask(taskId){return taskId===undefined||taskId===null?undefined:clipView(one('SELECT * FROM clips WHERE jubian_task_id=?',String(taskId)));},
  /** @returns {object[]} Live projects linked to a 剧变 project. */
  projectsByJubianScript(scriptId){return Number.isSafeInteger(scriptId)?all('SELECT * FROM projects WHERE jubian_script_id=? AND deleted_at IS NULL ORDER BY updated_at DESC',scriptId).map(projectView):[];},
  /** @returns {object[]} Clips newest first for one shot, episode or project. */
  listClips({project_id,episode_id,shot_id,limit=200}){
   const cap=Math.min(Math.max(1,limit|0),500);
   if(shot_id){const shot=liveShot(shot_id);return all('SELECT * FROM clips WHERE episode_id=? ORDER BY created_at DESC,id DESC',shot.episode_id).map(clipView).filter(clip=>clip.shots.includes(shot.id)).slice(0,cap);}
   if(episode_id){liveEpisode(episode_id);return all('SELECT * FROM clips WHERE episode_id=? ORDER BY created_at DESC,id DESC LIMIT ?',episode_id,cap).map(clipView);}
   liveProject(project_id);return all('SELECT * FROM clips WHERE project_id=? ORDER BY created_at DESC,id DESC LIMIT ?',project_id,cap).map(clipView);
  },
  /**
   * Move a clip forward: state, reason, cost, media and length. Identity fields never change; states only move forward.
   * A clip that becomes `done` is chosen for each live shot it covers that has no chosen clip yet.
   * @param {string} id Clip id.
   * @param {object} fields `{state?, reason?, cost_fen?, cost_state?, media?, seconds?, sub_task_id?}`.
   * @returns {object} The updated clip.
   */
  updateClip(id,fields){
   const row=anyClip(id),time=now();
   const next={state:row.state,reason:row.reason,cost_fen:row.cost_fen,cost_state:row.cost_state,media_json:row.media_json,seconds:row.seconds,jubian_json:row.jubian_json,finished_at:row.finished_at};
   if(fields.state!==undefined&&fields.state!==row.state){
    if(!CLIP_STATES.includes(fields.state)||!NEXT[row.state].includes(fields.state))throw refuse('invalid_state',`片子不能从 ${row.state} 变成 ${fields.state}`,409);
    next.state=fields.state;if(['done','failed'].includes(fields.state))next.finished_at=time;
   }
   if('reason' in fields)next.reason=text(fields.reason,'原因',LIMITS.reason);
   if('cost_fen' in fields)next.cost_fen=fenOf(fields.cost_fen,'花费');
   if('cost_state' in fields){if(fields.cost_state!==null&&!COST_STATES.includes(fields.cost_state))throw refuse('invalid','花费状态不对');next.cost_state=fields.cost_state;}
   if('seconds' in fields)next.seconds=secondsOf(fields.seconds,false);
   if('media' in fields){
    const media=fields.media;
    // Our clips play a stored output of their own job, written by the relay; a 剧变 clip names 剧变 task ids only.
    if(media!==null&&row.entrance==='ours'&&!(plain(media)&&typeof media.tos_key==='string'&&/^muse-gen\/out\/[\w-]+\/gj_[0-9a-f]{8,64}\/[\w-]+\.[\w-]+$/.test(media.tos_key)&&media.tos_key.split('/')[3]===row.job_id))throw refuse('invalid','我们的片子只记它自己任务的存储位置');
    if(media!==null&&row.entrance==='jubian'&&!(plain(media)&&plain(media.jubian)&&media.tos_key===undefined))throw refuse('invalid','剧变的片子只记剧变任务号');
    next.media_json=media===null?null:JSON.stringify(media.tos_key?{tos_key:media.tos_key}:{jubian:{task_id:String(media.jubian.task_id??''),sub_task_id:media.jubian.sub_task_id==null?null:String(media.jubian.sub_task_id)}});
   }
   if('sub_task_id' in fields&&row.jubian_json){const jubian=parse(row.jubian_json,{});jubian.sub_task_id=fields.sub_task_id==null?null:String(fields.sub_task_id).slice(0,40);next.jubian_json=JSON.stringify(jubian);}
   tx(()=>{
    run('UPDATE clips SET state=?,reason=?,cost_fen=?,cost_state=?,media_json=?,seconds=?,jubian_json=?,finished_at=?,updated_at=? WHERE id=?',
     next.state,next.reason,next.cost_fen,next.cost_state,next.media_json,next.seconds,next.jubian_json,next.finished_at,time,id);
    const shots=parse(row.shots_json,[]);
    if(next.state==='done'&&row.state!=='done')for(const shot of shots)run('UPDATE shots SET chosen_clip=?,rev=rev+1,updated_at=? WHERE id=? AND deleted_at IS NULL AND chosen_clip IS NULL',id,time,shot);
    if(shots.length)touchShotPage(row.episode_id);
    touchProject(row.project_id,time);
   });
   return clipView(one('SELECT * FROM clips WHERE id=?',id));
  },
  /**
   * A project's live assets in the order they were made, each with all its versions.
   * @param {string} projectId Project id.
   * @returns {object[]} Assets.
   */
  listAssets(projectId){liveProject(projectId);return all('SELECT * FROM assets WHERE project_id=? AND deleted_at IS NULL ORDER BY created_at,id',projectId).map(assetView);},
  /** @returns {object} One live asset with its versions. */
  getAsset(id){return assetView(liveAsset(id));},
  assetRow:liveAsset,
  /**
   * Make an asset, or answer the live one of the same category and name, so a retried request makes nothing twice.
   * @param {{project_id:string, category:string, name:string, prompt?:string, ratio?:string, model?:string, base?:string|null, allow_text?:boolean}} input Fields.
   * @returns {{asset:object, existed:boolean}} The asset and whether it was there already (its fields are then unchanged).
   */
  createAsset({project_id,category,name,...fields}){
   const project=liveProject(project_id);
   if(!ASSET_CATEGORIES.includes(category))throw refuse('invalid','类别要是 character、scene、prop 或 poster');
   const clean=text(name,'资产名',LIMITS.name,true);
   const taken=one('SELECT * FROM assets WHERE project_id=? AND category=? AND name=? AND deleted_at IS NULL',project.id,category,clean);
   if(taken)return {asset:assetView(taken),existed:true};
   if(one('SELECT COUNT(*) n FROM assets WHERE project_id=? AND deleted_at IS NULL',project.id).n>=LIMITS.projectAssets)throw refuse('too_many',`一个项目最多 ${LIMITS.projectAssets} 个资产`);
   const next=assetFields(fields,undefined,project.id),id=newId('as'),time=now();
   tx(()=>{run('INSERT INTO assets(id,project_id,category,name,prompt,ratio,model,base,allow_text,rev,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,1,?,?)',
    id,project.id,category,clean,next.prompt,next.ratio,next.model,next.base,next.allow_text,time,time);touchProject(project.id,time);});
   return {asset:api.getAsset(id),existed:false};
  },
  /** Change an asset's prompt, ratio, model, base or allow_text; its category and name stay. */
  updateAsset(id,rev,fields){
   const row=liveAsset(id);checkRev(row,rev,assetView);
   const next=assetFields(fields,row,row.project_id),time=now();
   tx(()=>{run('UPDATE assets SET prompt=?,ratio=?,model=?,base=?,allow_text=?,rev=rev+1,updated_at=? WHERE id=?',next.prompt,next.ratio,next.model,next.base,next.allow_text,time,id);touchProject(row.project_id,time);});
   return api.getAsset(id);
  },
  /** Soft-delete an asset; its versions stay, and another asset may then take its name. */
  deleteAsset(id,rev){
   const row=liveAsset(id);checkRev(row,rev,assetView);const time=now();
   tx(()=>{run('UPDATE assets SET deleted_at=?,updated_at=? WHERE id=?',time,time,id);run('UPDATE assets SET base=NULL,rev=rev+1,updated_at=? WHERE base=? AND deleted_at IS NULL',time,id);touchProject(row.project_id,time);});
   return {id,deleted:true};
  },
  /** Make a finished version the one the asset uses. */
  chooseAssetVersion(id,rev,n){
   const row=liveAsset(id);checkRev(row,rev,assetView);
   const version=Number.isSafeInteger(n)?one('SELECT state FROM asset_versions WHERE asset_id=? AND n=?',id,n):undefined;
   if(!version)throw refuse('not_found','没有这一版',404);
   if(version.state!=='done')throw refuse('not_done','这一版还没出好');
   const time=now();
   tx(()=>{run('UPDATE assets SET picked=?,rev=rev+1,updated_at=? WHERE id=?',n,time,id);touchProject(row.project_id,time);});
   return api.getAsset(id);
  },
  /**
   * Check that an account may add a version to an asset, before anything is charged.
   * @param {{account:string, asset_id:string}} target Who and which asset.
   * @returns {object} The asset.
   */
  checkAssetTarget({account,asset_id}){
   const row=liveAsset(asset_id);
   if(!mayWrite(liveProject(row.project_id),account))throw refuse('forbidden','你不能改这个项目',403);
   if(one('SELECT COUNT(*) n FROM asset_versions WHERE asset_id=?',row.id).n>=LIMITS.versions)throw refuse('too_many',`一个资产最多 ${LIMITS.versions} 版`);
   return assetView(row);
  },
  /** Check a version record exactly as {@link insertAssetVersion} would, without writing it. */
  checkAssetVersion(input){api.checkAssetTarget(input);versionRow(input);},
  /**
   * Record a version: generated ones (`muse`, `console`) need the generation `job_id` and start `making`; `upload` and `import`
   * are `done` with their picture. The version number is the next one of the asset, except an import keeps the `n` it was given
   * on Muse's card when that number is free.
   * @param {object} input `{asset_id, entrance, account, job_id?, ref?, n?, model?, prompt?, files?, quote_fen?, cost_fen?, cost_state?, state?, reason?, at?}`.
   * @returns {object} The version, with `asset_id`.
   */
  insertAssetVersion(input){
   const time=now();
   try{
    return tx(()=>{
     const asset=api.checkAssetTarget(input),values=versionRow(input);
     let n=one('SELECT COALESCE(MAX(n),0)+1 n FROM asset_versions WHERE asset_id=?',asset.id).n;
     if(input.n!==undefined){
      if(input.entrance!=='import'||!Number.isSafeInteger(input.n)||input.n<1||input.n>9999)throw refuse('invalid','只有导入能带版本号，要是 1–9999');
      if(one('SELECT 1 FROM asset_versions WHERE asset_id=? AND n=?',asset.id,input.n))throw refuse('version_taken',`第 ${input.n} 版已经有了`,409);
      n=input.n;
     }
     const at=input.entrance==='import'&&Number.isSafeInteger(input.at)&&input.at>0&&input.at<=time?input.at:time;
     run(`INSERT INTO asset_versions(asset_id,n,state,entrance,account,job_id,ref,model,prompt,prompt_sha256,files_json,quote_fen,cost_fen,cost_state,reason,created_at,updated_at,finished_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,asset.id,n,...values,at,time,values[0]==='done'?at:null);
     if(values[0]==='done')run('UPDATE assets SET picked=?,rev=rev+1,updated_at=? WHERE id=? AND picked IS NULL',n,time,asset.id);
     touchProject(asset.project_id,time);
     return {asset_id:asset.id,...versionView(one('SELECT * FROM asset_versions WHERE asset_id=? AND n=?',asset.id,n))};
    });
   }catch(error){if(/UNIQUE/.test(String(error?.message)))throw refuse('version_exists','这个任务已经有版本记录了',409);throw error;}
  },
  /** @returns {object|undefined} The version a generation job made, with `asset_id`. */
  assetVersionByJob(jobId){const row=typeof jobId==='string'?one('SELECT * FROM asset_versions WHERE job_id=?',jobId):undefined;return row&&{asset_id:row.asset_id,...versionView(row)};},
  /**
   * Discard an unsubmitted version after the ledger refuses its hold.
   * @param {string} jobId Generation job of the provisional version.
   * @returns {boolean} Whether the version was removed.
   */
  discardProvisionalAssetVersion(jobId){return run("DELETE FROM asset_versions WHERE job_id=? AND state='making'",jobId).changes>0;},
  /** @returns {Array<{asset_id:string,n:number,job_id:string,account:string,state:string}>} Generated versions without a definite outcome. */
  pendingAssetVersions(){return all("SELECT asset_id,n,job_id,account,state FROM asset_versions WHERE state IN ('making','uncertain') AND job_id IS NOT NULL").map(row=>({...row}));},
  /**
   * Move a generated version forward: state, picture, reason and cost. States only move forward; a version that becomes `done`
   * needs its picture and is picked when its asset has none.
   * @param {string} jobId Generation job.
   * @param {object} fields `{state?, ref?, reason?, cost_fen?, cost_state?}`.
   * @returns {object} The updated version, with `asset_id`.
   */
  updateAssetVersion(jobId,fields){
   const row=typeof jobId==='string'?one('SELECT * FROM asset_versions WHERE job_id=?',jobId):undefined;
   if(!row)throw refuse('not_found','没有这一版',404);
   const time=now(),next={state:row.state,ref:row.ref,reason:row.reason,cost_fen:row.cost_fen,cost_state:row.cost_state,finished_at:row.finished_at};
   if(fields.state!==undefined&&fields.state!==row.state){
    if(!VERSION_NEXT[row.state]?.includes(fields.state))throw refuse('invalid_state',`版本不能从 ${row.state} 变成 ${fields.state}`,409);
    next.state=fields.state;if(['done','failed'].includes(fields.state))next.finished_at=time;
   }
   if('ref' in fields){if(fields.ref!==null&&(typeof fields.ref!=='string'||!fields.ref.startsWith('go_'+jobId.slice(3))||!PICTURE_REF.test(fields.ref)))throw refuse('invalid','版本的图要是它自己任务的出图');next.ref=fields.ref;}
   if(next.state==='done'&&next.ref===null)throw refuse('invalid','出好的版本要有图片编号');
   if('reason' in fields)next.reason=text(fields.reason,'原因',LIMITS.reason);
   if('cost_fen' in fields)next.cost_fen=fenOf(fields.cost_fen,'花费');
   if('cost_state' in fields){if(fields.cost_state!==null&&!COST_STATES.includes(fields.cost_state))throw refuse('invalid','花费状态不对');next.cost_state=fields.cost_state;}
   tx(()=>{
    run('UPDATE asset_versions SET state=?,ref=?,reason=?,cost_fen=?,cost_state=?,finished_at=?,updated_at=? WHERE asset_id=? AND n=?',
     next.state,next.ref,next.reason,next.cost_fen,next.cost_state,next.finished_at,time,row.asset_id,row.n);
    if(next.state==='done'&&row.state!=='done')run('UPDATE assets SET picked=?,rev=rev+1,updated_at=? WHERE id=? AND picked IS NULL AND deleted_at IS NULL',row.n,time,row.asset_id);
    touchProject(one('SELECT project_id FROM assets WHERE id=?',row.asset_id).project_id,time);
   });
   return api.assetVersionByJob(jobId);
  },
  close(){db.close();},
 };
 return api;
}
