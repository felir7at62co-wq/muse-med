/** 剧变's image catalogue (`/model/charge/getSelectList?taskType=2` on the 剧变 platform, read through jubian-reads.mjs with the owner's
 * saved 剧变 sign-in, connector `jubian`): the sizes 剧变 lists for each image model. The generation relay offers a GPT image size beyond
 * its built-in 1:1 and 2:3 only while this catalogue lists it (owner 12-07); the built-in sizes never depend on it.
 */
import {ConnectorUpstreamError} from './connector-upstreams.mjs';

const RATIO=/^[1-9][0-9]?:[1-9][0-9]?$/,RESOLUTION=/^[124]K$/,MODEL=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const side=value=>{const number=typeof value==='string'&&/^\d{2,5}$/.test(value)?Number(value):value;return Number.isSafeInteger(number)&&number>=64&&number<=8192?number:null;};

/** Read the sizes out of 剧变's image catalogue reply.
 * @param {unknown} value The reply: RuoYi's `{code, data: [...]}` or the bare list of model rows, each with `modelId` and
 *  `videoStandards: [{ratio, resolution, width, height}]` (剧变 uses that field name for image sizes too).
 * @returns {{model:string, ratio:string, resolution:string, width:number, height:number}[]} One entry per model row and size; a row
 *  without a model id, or a size without a ratio such as 16:9, a resolution of 1K, 2K or 4K and a whole width and height from 64 to
 *  8192, is left out.
 * @throws {ConnectorUpstreamError} `failed` when the reply holds no list.
 */
export function parseImageCatalog(value){
 const list=Array.isArray(value)?value:value&&typeof value==='object'&&Array.isArray(value.data)?value.data:null;
 if(!list)throw new ConnectorUpstreamError('failed',200);
 const out=[];
 for(const row of list){
  if(!row||typeof row!=='object'||typeof row.modelId!=='string'||!MODEL.test(row.modelId)||!Array.isArray(row.videoStandards))continue;
  for(const size of row.videoStandards){
   if(!size||typeof size!=='object'||typeof size.ratio!=='string'||!RATIO.test(size.ratio)||typeof size.resolution!=='string'||!RESOLUTION.test(size.resolution))continue;
   const width=side(size.width),height=side(size.height);
   if(width!==null&&height!==null)out.push({model:row.modelId,ratio:size.ratio,resolution:size.resolution,width,height});
  }
 }
 return out;
}

/** Read 剧变's image catalogue with the owner's saved 剧变 sign-in, first after `firstDelayMs` and then every `intervalMs`, and hand the
 * result to `onCatalog`. Each read is one GET through the shared 剧变 queue and one call record (`jubian/image-catalog`) on the owner's
 * connector; a refused token is recorded and reported but its state is left to the 剧变 sync, which reads the same token.
 * @param {object} options `store` (connector store), `reads` (jubian-reads.mjs), `owner` (account id), `onCatalog` (receives
 *  `{specs, at}` after a read or `{error}` with a reason in Chinese), optional `intervalMs` (default one hour), `firstDelayMs`
 *  (default 10 s), `log`, `now`, `setTimeout` and `clearTimeout`.
 * @returns {{readOnce:()=>Promise<'ok'|'no-token'|'failed'>, close:()=>void}} One read now, and stopping the timer.
 */
export function createImageCatalogReader({store,reads,owner,onCatalog,intervalMs=3600000,firstDelayMs=10000,log=()=>{},now=Date.now,
 setTimeout:later=setTimeout,clearTimeout:cancel=clearTimeout}){
 let timer,closed=false;
 async function readOnce(){
  let credential=null;
  try{credential=store.credential(owner,'jubian');}catch(error){void error;/* A token sealed under another key cannot be opened; it reads as none. */}
  if(!credential||credential.state==='expired'){onCatalog({error:'主人存的剧变平台令牌没有或已过期'});return 'no-token';}
  const started=now();
  const record=(result,extra={})=>{try{store.record({account:owner,connector:'jubian',endpoint:'jubian/image-catalog',query:{job:'image-catalog'},at:started,result,ms:Math.round(now()-started),...extra});}
   catch(error){log('call record failed: '+String(error?.message??error).slice(0,120));}};
  try{
   const {value,bytes}=await reads.imageCatalog(credential.token);
   const specs=parseImageCatalog(value);
   record('ok',{rows:specs.length,bytes});
   onCatalog({specs,at:now()});
   return 'ok';
  }catch(error){
   const refused=error instanceof ConnectorUpstreamError&&error.kind==='unauthorized';
   record(refused?'unauthorized':'failed');
   log(`image catalogue not read (${refused?'token refused':error instanceof ConnectorUpstreamError?'HTTP '+(error.status??'-'):'error'})`);
   onCatalog({error:refused?'剧变不认主人存的平台令牌':'剧变的生图目录这次没读到'});
   return 'failed';
  }
 }
 // The timer never keeps the process alive by itself.
 const arm=ms=>{timer=later(tick,ms);timer?.unref?.();};
 const tick=async()=>{
  if(closed)return;
  try{await readOnce();}catch(error){log('image catalogue read stopped: '+String(error?.message??error).slice(0,120));}
  finally{if(!closed)arm(intervalMs);}
 };
 arm(firstDelayMs);
 return {readOnce,close(){closed=true;cancel(timer);}};
}

/** Minutes between two reads of 剧变's image catalogue, from `MUSE_GEN_IMAGE_CATALOG_MINUTES`.
 * @param {object} env Environment.
 * @returns {number} Whole minutes from 5 to 1440; 60 when unset or empty.
 * @throws {Error} Any other value.
 */
export function resolveImageCatalogMinutes(env){
 const value=env.MUSE_GEN_IMAGE_CATALOG_MINUTES;
 if(value===undefined||value==='')return 60;
 if(!/^[1-9][0-9]{0,3}$/.test(value)||Number(value)<5||Number(value)>1440)throw Error('MUSE_GEN_IMAGE_CATALOG_MINUTES must be whole minutes from 5 to 1440');
 return Number(value);
}
