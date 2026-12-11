/**
 * What a drama is made with (owner 12-11): its video model, 清晰度, 尺寸, 时长 and 剧种, kept on the drama's video project at
 * the gateway (`defaults.model`, `.resolution`, `.ratio`, `.seconds`, and `visual_medium`), which Muse reads when it makes the
 * drama's videos. The models offered are the
 * gateway's model list (`GET /api/muse/gen/models`, the list Muse and outside agents read), asked with the viewer's OWN
 * session cookie.
 */
import {jsonCaller,cookieHeader,SourceError} from './sources.mjs';

/** Display names of the video models; an id not listed shows as it is. */
export const VIDEO_MODEL_NAMES=Object.freeze({'doubao-seedance-2-0-260128':'豆包视频 2.0','doubao-seedance-2-5-260628':'豆包视频 2.5',
 'doubao-seedance-2-0-fast-260128':'2.0 快速版','doubao-seedance-2-5-flash-261115':'2.5 闪电版'});
const UNITS=Object.freeze({second:'秒',image:'张'});
/** 剧种, with the values of Muse's project settings and the gateway project's `visual_medium` (仿真人 keeps the ending and watermark, 3D 动画 adds neither). */
export const MEDIUMS=Object.freeze({photorealistic:'仿真人',animation_3d:'3D 动画'});
/** A video model as the gateway names it in its model list. */
export const MODEL_ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
/** A 清晰度 and a 尺寸 as the gateway's model list names them. */
export const RESOLUTION=/^[0-9A-Za-z]{1,12}$/,RATIO=/^\d{1,2}:\d{1,2}$/;
/** What a new drama starts with (owner 12-11: 480p, and the agent decides on making it sharper; 竖屏 for short dramas). */
export const NEW_DEFAULTS=Object.freeze({resolution:'480p',ratio:'9:16'});
const RATIO_WORDS=Object.freeze({'9:16':'竖屏 9:16','16:9':'横屏 16:9','1:1':'方形 1:1','21:9':'宽屏 21:9'});
/** A 尺寸 in words. */
export const ratioWord=ratio=>RATIO_WORDS[ratio]??ratio;
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);

/**
 * A video model's name on pages.
 * @param {unknown} id The gateway's model id.
 * @returns {string} Its name, the id itself when it has none, or — for no model.
 */
export const videoModelName=id=>VIDEO_MODEL_NAMES[id]??(typeof id==='string'&&id?id:'—');

/**
 * The video models of the gateway's model list, in its order.
 * @param {unknown} body The gateway's `/api/muse/gen/models` answer.
 * @returns {{id:string,name:string,usable:boolean,reason:string,price:string,resolutions:string[]|null,ratios:string[]|null,durations:number[]|null}[]}
 * Each model: whether it can be used now, the gateway's sentence when it cannot, its price in words (empty when the list
 * gives none), and the 清晰度, 尺寸 and 时长 (seconds) it makes, each null when the list does not say.
 */
export function videoModelsOf(body){
 const models=plain(body)&&plain(body.video)&&Array.isArray(body.video.models)?body.video.models:[];
 return models.filter(model=>plain(model)&&typeof model.id==='string'&&MODEL_ID.test(model.id)).slice(0,64).map(model=>{
  const status=typeof model.status==='string'?model.status:'',usable=!model.unavailable&&(status===''||['available','failing','unknown'].includes(status));
  const said=[model.unavailable?.reason,model.reason].find(item=>typeof item==='string'&&item.trim())??'';
  const each=model.price?.yuan_per_unit,unit=UNITS[model.price?.unit];
  return {id:model.id,name:videoModelName(model.id),usable,reason:usable?'':said.trim().slice(0,120)||'暂不可用',
   price:Number.isFinite(each)&&each>=0&&unit?`¥${each.toFixed(2)}/${unit}`:'',
   resolutions:Array.isArray(model.resolutions)?model.resolutions.filter(item=>typeof item==='string'&&RESOLUTION.test(item)).slice(0,16):null,
   ratios:Array.isArray(model.ratios)?model.ratios.filter(item=>typeof item==='string'&&RATIO.test(item)).slice(0,16):null,
   durations:Array.isArray(model.durations)?model.durations.filter(item=>Number.isSafeInteger(item)&&item>=1&&item<=60).slice(0,60):null};
 });
}

/**
 * What a drama is made with, from the video projects the viewer may read: the one its pages show (`pickProject`), and
 * whether this gateway keeps 剧种 at all (its projects carry `visual_medium`, null for 未定).
 * @param {object[]} projects The viewer's video projects.
 * @param {object|null} project The drama's video project, null when it has none yet.
 * @returns {{id:string|null,rev:number|null,video:string|null,resolution:string|null,ratio:string|null,seconds:number|null,medium:string|null,mediums:boolean,defaults:object}}
 * The project id and rev; the model, 清晰度, 尺寸, 时长 and 剧种 (null for 未定); whether 剧种 can be kept; and the project's
 * generation defaults as they are.
 */
export function madeOf(projects,project){
 const defaults=plain(project?.defaults)?project.defaults:{};
 return {id:typeof project?.id==='string'?project.id:null,rev:Number.isSafeInteger(project?.rev)?project.rev:null,
  video:typeof defaults.model==='string'&&defaults.model?defaults.model:null,
  resolution:typeof defaults.resolution==='string'&&RESOLUTION.test(defaults.resolution)?defaults.resolution:null,
  ratio:typeof defaults.ratio==='string'&&RATIO.test(defaults.ratio)?defaults.ratio:null,
  seconds:Number.isSafeInteger(defaults.seconds)&&defaults.seconds>=1&&defaults.seconds<=60?defaults.seconds:null,
  medium:Object.hasOwn(MEDIUMS,project?.visual_medium??'')?project.visual_medium:null,
  mediums:projects.some(item=>plain(item)&&Object.hasOwn(item,'visual_medium')),defaults};
}

// The form fields that set a video project's defaults, and the key each is kept under.
const KEYS=Object.freeze({video:'model',resolution:'resolution',ratio:'ratio',seconds:'seconds'});

/**
 * A video project's defaults with what was chosen. The gateway replaces the defaults as a whole and refuses a null, so the
 * keys not chosen are carried over and one made 未定 is left out. Then a 清晰度, 尺寸 or 时长 the model does not make goes
 * (when the gateway's list says what it makes), so the model makes its own.
 * @param {object} defaults The project's defaults now.
 * @param {{video?:string,resolution?:string,ratio?:string,seconds?:number|''}} choice What was chosen: a field left out keeps its
 * value, an empty one makes it 未定.
 * @param {ReturnType<typeof videoModelsOf>|null} models The gateway's models, null when unread.
 * @returns {object} The defaults to write.
 */
export function defaultsWith(defaults,choice,models){
 const next={...defaults};
 for(const [field,key] of Object.entries(KEYS)){
  if(choice[field]===undefined)continue;
  if(choice[field]===''||choice[field]===null)delete next[key];else next[key]=choice[field];
 }
 const makes=typeof next.model==='string'?models?.find(item=>item.id===next.model):null;
 if(makes){
  if(typeof next.resolution==='string'&&Array.isArray(makes.resolutions)&&!makes.resolutions.includes(next.resolution))delete next.resolution;
  if(typeof next.ratio==='string'&&Array.isArray(makes.ratios)&&!makes.ratios.includes(next.ratio))delete next.ratio;
  if(typeof next.seconds==='number'&&Array.isArray(makes.durations)&&!makes.durations.includes(next.seconds))delete next.seconds;
 }
 return next;
}

/**
 * Whether two sets of defaults say the same.
 * @param {object} a One.
 * @param {object} b The other.
 * @returns {boolean} The same keys with the same values.
 */
export const sameDefaults=(a,b)=>{const keys=Object.keys(a);return keys.length===Object.keys(b).length&&keys.every(key=>Object.hasOwn(b,key)&&JSON.stringify(a[key])===JSON.stringify(b[key]));};

/**
 * The gateway's video models, for the viewer's bare cookie value; a refusal or a gateway that cannot be reached throws
 * `SourceError`.
 * @param {{origin:string,cookieName:string,fetch?:typeof fetch,timeoutMs?:number}} options Loopback gateway origin, cookie name and test seams.
 * @returns {{list:(cookie:string)=>Promise<ReturnType<typeof videoModelsOf>>}} The source.
 */
export function createVideoModelSource({origin,cookieName,fetch:request=globalThis.fetch,timeoutMs=4_000}){
 const call=jsonCaller({origin,fetch:request,timeoutMs});
 return {async list(cookie){return videoModelsOf(await call('GET','/api/muse/gen/models',{cookie:cookieHeader(cookieName,cookie)}));}};
}
export {SourceError};
