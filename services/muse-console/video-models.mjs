/**
 * What a drama is made with (owner 12-11): its video model and 剧种, kept on the drama's video project at the gateway
 * (`defaults.model`, `visual_medium`), which Muse reads when it makes the drama's videos. The models offered are the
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
 * @returns {{id:string,name:string,usable:boolean,reason:string,price:string,resolutions:string[]|null}[]} Each model: whether it can be used
 * now, the gateway's sentence when it cannot, its price in words (empty when the list gives none) and the resolutions it
 * makes (null when the list does not say).
 */
export function videoModelsOf(body){
 const models=plain(body)&&plain(body.video)&&Array.isArray(body.video.models)?body.video.models:[];
 return models.filter(model=>plain(model)&&typeof model.id==='string'&&MODEL_ID.test(model.id)).slice(0,64).map(model=>{
  const status=typeof model.status==='string'?model.status:'',usable=!model.unavailable&&(status===''||['available','failing','unknown'].includes(status));
  const said=[model.unavailable?.reason,model.reason].find(item=>typeof item==='string'&&item.trim())??'';
  const each=model.price?.yuan_per_unit,unit=UNITS[model.price?.unit];
  return {id:model.id,name:videoModelName(model.id),usable,reason:usable?'':said.trim().slice(0,120)||'暂不可用',
   price:Number.isFinite(each)&&each>=0&&unit?`¥${each.toFixed(2)}/${unit}`:'',
   resolutions:Array.isArray(model.resolutions)?model.resolutions.filter(item=>typeof item==='string').slice(0,16):null};
 });
}

/**
 * What a drama is made with, from the video projects the viewer may read: the one its pages show (`pickProject`), and
 * whether this gateway keeps 剧种 at all (its projects carry `visual_medium`, null for 未定).
 * @param {object[]} projects The viewer's video projects.
 * @param {object|null} project The drama's video project, null when it has none yet.
 * @returns {{id:string|null,rev:number|null,video:string|null,medium:string|null,mediums:boolean,defaults:object}} The project id and rev,
 * the model and 剧种 (null for 未定), whether 剧种 can be kept, and the project's generation defaults.
 */
export function madeOf(projects,project){
 const defaults=plain(project?.defaults)?project.defaults:{};
 return {id:typeof project?.id==='string'?project.id:null,rev:Number.isSafeInteger(project?.rev)?project.rev:null,
  video:typeof defaults.model==='string'&&defaults.model?defaults.model:null,
  medium:Object.hasOwn(MEDIUMS,project?.visual_medium??'')?project.visual_medium:null,
  mediums:projects.some(item=>plain(item)&&Object.hasOwn(item,'visual_medium')),defaults};
}

/**
 * A video project's defaults with another model: the resolution stays when the new model makes it (or the list does not
 * say), and goes otherwise, so the new model makes its own default. An empty model leaves the model 未定.
 * @param {object} defaults The project's defaults now.
 * @param {string} video The model chosen; empty for 未定.
 * @param {ReturnType<typeof videoModelsOf>|null} models The gateway's models, null when unread.
 * @returns {object} The defaults to write.
 */
export function defaultsWith(defaults,video,models){
 const {model:_old,...next}=defaults;
 if(!video)return next;
 const makes=models?.find(item=>item.id===video)?.resolutions;
 if(typeof next.resolution==='string'&&Array.isArray(makes)&&!makes.includes(next.resolution))delete next.resolution;
 return {...next,model:video};
}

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
