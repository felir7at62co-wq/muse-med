/**
 * A drama's 交付 over the gateway (`/api/muse/video-projects/…/delivery*`): its files, their versions and which one counts,
 * a signed link for each, and the calls that change them. Every call carries the viewer's OWN session cookie, so the
 * gateway decides who may read or change what; the console keeps no copy. Files never pass through the console: a browser
 * uploads to the storage link the gateway signs, and the package is streamed by the gateway itself.
 */
import {jsonCaller,cookieHeader,SourceError} from './sources.mjs';

const ROOT='/api/muse/video-projects/';
const ID={project:/^pj_[0-9a-f]{16}$/,file:/^df_[0-9a-f]{16}$/,upload:/^[A-Za-z0-9_-]{1,64}$/};
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const need=(value,kind)=>{if(typeof value!=='string'||!ID[kind].test(value))throw new SourceError('invalid');return value;};
const object=value=>{if(!plain(value))throw new SourceError('bad_response',200);return value;};

/**
 * The gateway address of a drama's package, which the browser downloads itself.
 * @param {string} project Project id (`pj_…`).
 * @returns {string} Path on the site.
 */
export const packagePath=project=>ROOT+'projects/'+need(project,'project')+'/delivery.zip';

/**
 * Whether a refusal means this gateway has no 交付 yet (an older gateway), so the page shows what the console knows.
 * @param {unknown} error A `SourceError`.
 * @returns {boolean} True for the gateway's 404 with its own 「没有这个地址」.
 */
export const noDelivery=error=>error instanceof SourceError&&error.upstream===404&&error.reason==='没有这个地址';

/**
 * 交付 reader and writer over the gateway.
 * @param {{origin:string,cookieName:string,fetch?:typeof fetch,timeoutMs?:number}} options Loopback gateway origin, cookie name and test seams.
 * @returns {{items:Function,delivery:Function,createProject:Function,upload:Function,finish:Function,text:Function,ref:Function,choose:Function,remove:Function,media:Function}}
 *  Calls taking the viewer's bare cookie value; refusals throw `SourceError` whose `reason` is the gateway's own sentence when it gave one.
 */
export function createDeliverySource({origin,cookieName,fetch:request=globalThis.fetch,timeoutMs=10_000}){
 const call=jsonCaller({origin,fetch:request,timeoutMs});
 const read=(cookie,path)=>call('GET',ROOT+path,{cookie:cookieHeader(cookieName,cookie),reason:true});
 // Writes send the site's public origin, which the gateway checks on every write.
 const write=(cookie,method,path,body,publicOrigin,accept=[200,201])=>call(method,ROOT+path,{cookie:cookieHeader(cookieName,cookie),body,headers:{origin:publicOrigin},accept,reason:true});
 const file=value=>{const body=object(value);if(!ID.file.test(String(body.id??'')))throw new SourceError('bad_response',200);return body;};
 return {
  /**
   * The eleven items with their folders and limits, without a project: an older gateway answers 404, so the page knows it has no 交付 yet.
   * @param {string} cookie Viewer's session cookie value.
   * @returns {Promise<object[]>} Items.
   */
  async items(cookie){
   const body=object(await read(cookie,'delivery/items'));
   if(!Array.isArray(body.items))throw new SourceError('bad_response',200);
   return body.items.filter(plain);
  },
  /**
   * A drama's 交付, with signed links to what counts in each file.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} project Project id.
   * @returns {Promise<{items:object[],rev:number}>} The gateway's list of items, each with its files and their versions.
   */
  async delivery(cookie,project){
   const body=object(await read(cookie,'projects/'+need(project,'project')+'/delivery?links=1'));
   if(!Array.isArray(body.items))throw new SourceError('bad_response',200);
   return {items:body.items.filter(plain),rev:Number(body.rev)||0};
  },
  /**
   * A gateway project for a drama that has none yet; the viewer owns it.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} name Drama title.
   * @param {string} publicOrigin The site's origin.
   * @returns {Promise<object>} The new project.
   */
  async createProject(cookie,name,publicOrigin){return object(await write(cookie,'POST','projects',{name},publicOrigin));},
  /**
   * Where to send one upload: a new file in an item (`item`, `name`) or a new version of a file (`file_id`). The link is the storage address
   * the gateway signed, or the gateway's own address on this site when it takes the bytes in itself.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string|null} project Project id, or null for the company's own files (协议), which administrators change.
   * @param {{item?:string,name?:string,file_id?:string,filename:string,content_type:string,size:number}} body What is uploaded.
   * @param {string} publicOrigin The site's origin.
   * @returns {Promise<{upload_id:string,url:string,headers:Record<string,string>,expires_at:number}>} Where the browser sends the bytes.
   */
  async upload(cookie,project,body,publicOrigin){
   const answer=object(await write(cookie,'POST',project===null?'delivery/company/uploads':'projects/'+need(project,'project')+'/delivery/uploads',body,publicOrigin));
   if(!ID.upload.test(String(answer.upload_id??''))||typeof answer.url!=='string'||!/^(https:\/\/|\/api\/muse\/)/.test(answer.url)||!plain(answer.headers??{}))throw new SourceError('bad_response',200);
   return {upload_id:answer.upload_id,url:answer.url,headers:Object.fromEntries(Object.entries(answer.headers??{}).filter(([key,value])=>/^[a-z0-9-]{1,64}$/i.test(key)&&typeof value==='string')),expires_at:Number(answer.expires_at)||0};
  },
  /**
   * The bytes are in storage: the gateway checks them and records the new version, which then counts.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} id Upload id.
   * @param {string} publicOrigin The site's origin.
   * @returns {Promise<object>} The file.
   */
  async finish(cookie,id,publicOrigin){return file(await write(cookie,'POST','delivery/uploads/'+need(id,'upload')+'/finish',{},publicOrigin));},
  /**
   * A short text (简介, the 付费点 episode, the script) as a new version of one file, which then counts.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} project Project id.
   * @param {{item:string,name:string,text:string}} body Which file, and the text.
   * @param {string} publicOrigin The site's origin.
   * @returns {Promise<object>} The file.
   */
  async text(cookie,project,body,publicOrigin){return file(await write(cookie,'POST','projects/'+need(project,'project')+'/delivery/text',body,publicOrigin));},
  /**
   * A picture our gateway made, put in as a new version of one file without copying it.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} project Project id.
   * @param {{item:string,name:string,ref:string}} body Which file, and the picture's result id.
   * @param {string} publicOrigin The site's origin.
   * @returns {Promise<object>} The file.
   */
  async ref(cookie,project,body,publicOrigin){return file(await write(cookie,'POST','projects/'+need(project,'project')+'/delivery/refs',body,publicOrigin));},
  /**
   * Which version of a file counts.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} id File id.
   * @param {{n:number,rev:number}} body The version and the file's rev as read.
   * @param {string} publicOrigin The site's origin.
   * @returns {Promise<object>} The file.
   */
  async choose(cookie,id,body,publicOrigin){return file(await write(cookie,'POST','delivery/files/'+need(id,'file')+'/choose',body,publicOrigin));},
  /**
   * Takes a file out of the 交付 (the gateway keeps its versions a while).
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} id File id.
   * @param {{rev:number}} body The file's rev as read.
   * @param {string} publicOrigin The site's origin.
   * @returns {Promise<object>} The gateway's answer.
   */
  async remove(cookie,id,body,publicOrigin){return object(await write(cookie,'DELETE','delivery/files/'+need(id,'file'),body,publicOrigin));},
  /**
   * A signed link to one version, to download it under its own file name.
   * @param {string} cookie Viewer's session cookie value.
   * @param {string} id File id.
   * @param {number} n Version number.
   * @returns {Promise<{url:string,expires_at:number}>} The link.
   */
  async media(cookie,id,n){
   if(!Number.isSafeInteger(n)||n<1)throw new SourceError('invalid');
   const body=object(await read(cookie,'delivery/files/'+need(id,'file')+'/versions/'+n+'/media'));
   if(typeof body.url!=='string'||!/^https:\/\//.test(body.url))throw new SourceError('bad_response',200);
   return {url:body.url,expires_at:Number(body.expires_at)||0};
  },
 };
}
