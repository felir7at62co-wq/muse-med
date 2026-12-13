/**
 * The next picture of an asset on a drama's 资产 tab: the frames it offers, the frame each kind starts with, and the price
 * of one picture from the generation relay's image route (`/api/muse/gen/image/quote`), asked with the viewer's OWN session
 * cookie and the site's public origin, which the gateway checks. Making the picture waits for the gateway to keep which
 * asset and version each picture is; the console keeps no record of its own.
 */
import {jsonCaller,cookieHeader,SourceError} from './sources.mjs';

/**
 * Frame ratios the tab offers, in the order its menu lists them: the ones GPT Image makes. It makes 1:1 and 2:3 itself and
 * 9:16, 3:2 and 16:9 when 剧变's catalogue has them; the gateway's quote says when it cannot.
 */
export const ASSET_RATIOS=Object.freeze(['9:16','2:3','1:1','3:2','16:9']);
/** The ratio a new picture of each kind starts with. */
export const KIND_RATIO=Object.freeze({character:'16:9',scene:'9:16',prop:'1:1',poster:'2:3',other:'1:1'});
/** Longest prompt an asset card or the tab takes, in characters: the gateway's limit for an image prompt. */
export const PROMPT_MAX=8000;
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);

/**
 * Image prices over the gateway.
 * @param {{origin:string,cookieName:string,fetch?:typeof fetch,timeoutMs?:number}} options Loopback gateway origin, cookie name and test seams.
 * @returns {{quote:(cookie:string,job:object,context:{origin:string})=>Promise<{fen:number|null,basis:string,model:string}>}} The price of
 *  one image job, nothing held, for the viewer's bare cookie value; a refusal throws `SourceError` whose `reason` is the
 *  gateway's own Chinese sentence when it gave one.
 */
export function createImageSource({origin,cookieName,fetch:request=globalThis.fetch,timeoutMs=10_000}){
 const call=jsonCaller({origin,fetch:request,timeoutMs});
 return {
  async quote(cookie,job,{origin:publicOrigin}){
   const quote=await call('POST','/api/muse/gen/image/quote',{cookie:cookieHeader(cookieName,cookie),body:job,headers:{origin:publicOrigin},accept:[200],reason:true});
   if(!plain(quote)||quote.fen!==null&&(!Number.isSafeInteger(quote.fen)||quote.fen<0))throw new SourceError('bad_response',200);
   return quote;
  },
 };
}

/**
 * Fields of the job that makes one picture of an asset.
 * @param {{project:string,prompt:string,ratio:string}} input Drama title, the prompt and the frame.
 * @returns {object} Body for the quote call.
 */
export function imageJob({project,prompt,ratio}){
 return {project:project.slice(0,100),purpose:'asset',prompt:prompt.slice(0,PROMPT_MAX),ratio,count:1,carded:true};
}
