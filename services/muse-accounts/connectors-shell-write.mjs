/** 剧壳 upload routes under `/api/muse/connectors/drama-shell/`: create a drama and add files to it, as the signed-in person.
 *
 * Only control calls pass: `GET me`, `POST dramas`, `GET dramas/{id}`, `GET dramas/{id}/files`, and `POST dramas/{id}/files`
 * plus its `presign`, `instant` and `multipart/init|complete|abort`. File bytes never pass: the person's Muse PUTs them to
 * the signed storage address 剧壳 returns. There is no delete, rename or edit. Every call goes through the router's
 * `use()`, so the plaintext rule, the expired mark, the rate limit and the call record apply as to the reads. A write to
 * an existing drama first asks 剧壳 whether this person may manage it (`can_manage`, their own group); a yes is reused
 * for ten minutes. Request bodies are checked and reduced to the fields 剧壳 documents.
 */

/** Drama types, markets and age groups 剧壳 accepts on create. */
export const SHELL_DRAMA_TYPES=['anime','live_comic','digital_human'];
export const SHELL_MARKETS=['domestic','overseas'];
export const SHELL_AGE_GROUPS=['middle','old','young'];
/** File kinds a drama may receive (the 剧壳 front end's list). */
export const SHELL_RESOURCE_TYPES=['final','final_watermark','final_subtitled','final_no_subtitle','subtitle','lead','poster','asset','highlight','highlight_moment',
 'script','ai_project','edit_project','rights_letter','jimeng_agreement','adaptation_letter','cost_report','ai_proof'];

const DRAMA=/^[A-Za-z0-9_-]{1,64}$/,MD5=/^[0-9a-f]{32}$/,KEY=/^[^\u0000-\u001f]{1,1000}$/,MAX_BODY=256*1024;
const isInt=(value,min,max)=>Number.isSafeInteger(value)&&value>=min&&value<=max;
const fileName=value=>typeof value==='string'&&value.trim().length>=1&&value.length<=200&&!/[\u0000-\u001f/\\]/.test(value);
const contentType=value=>typeof value==='string'&&/^[A-Za-z0-9.+-]{1,60}\/[A-Za-z0-9.+-]{1,60}$/.test(value);

const BODIES={
 create(body){
  if(typeof body?.title!=='string'||!body.title.trim()||body.title.length>100||!isInt(body.episode_count,1,5000))return null;
  if(body.paid_episode!==undefined&&!isInt(body.paid_episode,0,body.episode_count))return null;
  const type=body.drama_type??'live_comic',market=body.market??'domestic';
  if(!SHELL_DRAMA_TYPES.includes(type)||!SHELL_MARKETS.includes(market))return null;
  if(body.age_group!==undefined&&body.age_group!==null&&!SHELL_AGE_GROUPS.includes(body.age_group))return null;
  return {title:body.title.trim(),episode_count:body.episode_count,...body.paid_episode===undefined?{}:{paid_episode:body.paid_episode},drama_type:type,market,...body.age_group?{age_group:body.age_group}:{}};
 },
 presign(body){
  if(!fileName(body?.file_name)||!SHELL_RESOURCE_TYPES.includes(body?.resource_type)||!contentType(body?.content_type))return null;
  return {file_name:body.file_name,resource_type:body.resource_type,content_type:body.content_type};
 },
 file(body,key=true){
  if(!fileName(body?.file_name)||!SHELL_RESOURCE_TYPES.includes(body?.resource_type)||!isInt(body?.size,1,Number.MAX_SAFE_INTEGER)||!MD5.test(body?.file_md5??''))return null;
  if(key&&!KEY.test(body?.object_key??''))return null;
  if(body.episode_no!==undefined&&body.episode_no!==null&&!isInt(body.episode_no,0,100000))return null;
  const out={file_name:body.file_name,resource_type:body.resource_type,size:body.size,file_md5:body.file_md5,...key?{object_key:body.object_key}:{}};
  if(Number.isSafeInteger(body.episode_no))out.episode_no=body.episode_no;
  for(const field of ['video_width','video_height'])if(isInt(body[field],1,100000))out[field]=body[field];
  if(typeof body.video_duration==='number'&&Number.isFinite(body.video_duration)&&body.video_duration>0&&body.video_duration<100000)out.video_duration=body.video_duration;
  return out;
 },
 init(body){
  if(!fileName(body?.file_name)||!SHELL_RESOURCE_TYPES.includes(body?.resource_type)||!isInt(body?.part_count,1,10000)||!contentType(body?.content_type))return null;
  return {file_name:body.file_name,resource_type:body.resource_type,part_count:body.part_count,content_type:body.content_type,...Number.isSafeInteger(body.episode_no)?{episode_no:body.episode_no}:{}};
 },
 complete(body){
  const base=BODIES.file(body);
  if(!base||!KEY.test(body?.upload_id??'')||!Array.isArray(body?.parts)||body.parts.length<1||body.parts.length>10000)return null;
  const parts=body.parts.map(part=>isInt(part?.part_number,1,10000)&&typeof part?.etag==='string'&&part.etag.length>=1&&part.etag.length<=200?{part_number:part.part_number,etag:part.etag}:null);
  return parts.includes(null)?null:{...base,upload_id:body.upload_id,parts};
 },
 abort(body){return KEY.test(body?.object_key??'')&&KEY.test(body?.upload_id??'')?{object_key:body.object_key,upload_id:body.upload_id}:null;},
};

const ACTIONS={
 'files/presign':{endpoint:'drama-shell/presign',body:BODIES.presign,call:'presign'},
 files:{endpoint:'drama-shell/register',body:BODIES.file,call:'register'},
 'files/instant':{endpoint:'drama-shell/instant',body:body=>BODIES.file(body,false),call:'instant'},
 'files/multipart/init':{endpoint:'drama-shell/multipart-init',body:BODIES.init,call:'multipartInit'},
 'files/multipart/complete':{endpoint:'drama-shell/multipart-complete',body:BODIES.complete,call:'multipartComplete'},
 'files/multipart/abort':{endpoint:'drama-shell/multipart-abort',body:BODIES.abort,call:'multipartAbort'},
};

async function readJson(req){
 let size=0;const chunks=[];
 for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY)return undefined;chunks.push(chunk);}
 try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch(error){return undefined;}
}

/** Answer one 剧壳 upload request when the path is one of them.
 * @param {object} context `req`, `parts` (path segments after `/api/muse/connectors`), the router's `use`, `send` and `fail`,
 *  `write` (`upstreams.shellWrite`), a `manageable` Map shared across requests, the signed-in `account` and `now`.
 * @returns {Promise<boolean>} Whether this module answered.
 */
export async function shellWriteRoute({req,parts,use,send,fail,write,manageable,account,now}){
 if(parts[0]!=='drama-shell')return false;
 const method=req.method;
 const answer=async(endpoint,query,read)=>{const result=await use('drama-shell',endpoint,query,read);if(result)send(200,result.value);return true;};
 if(parts.length===2&&parts[1]==='me'&&method==='GET')return await answer('drama-shell/me',{},async token=>await write.me(token));
 if(parts.length===2&&parts[1]==='dramas'&&method==='POST'){
  const body=BODIES.create(await readJson(req));
  if(!body){fail(400,'invalid_request');return true;}
  return await answer('drama-shell/create',{title:body.title,episodes:body.episode_count},async token=>{
   const result=await write.create(token,body);
   if(result.value.can_manage!==false)manageable.set(account+'|'+result.value.id,now());
   return result;
  });
 }
 if(parts[1]!=='dramas'||!DRAMA.test(parts[2]??''))return false;
 const drama=parts[2];
 if(parts.length===3&&method==='GET')return await answer('drama-shell/drama',{drama_id:drama},async token=>await write.drama(token,drama));
 if(parts.length===4&&parts[3]==='files'&&method==='GET')
  return await answer('drama-shell/files',{drama_id:drama},async token=>{const result=await write.files(token,drama);return {...result,rows:result.value.items.length};});
 const action=ACTIONS[parts.slice(3).join('/')];
 if(!action||method!=='POST')return false;
 const body=action.body(await readJson(req));
 if(!body){fail(400,'invalid_request');return true;}
 const key=account+'|'+drama,known=manageable.get(key);
 if(!known||now()-known>=600000){
  const checked=await use('drama-shell','drama-shell/drama',{drama_id:drama},async token=>await write.drama(token,drama));
  if(!checked)return true;
  if(!checked.value.can_manage){send(403,{code:'forbidden',reason:'这部剧不是你所在组的，不能往里传文件'});return true;}
  manageable.set(key,now());
  if(manageable.size>5000)manageable.delete(manageable.keys().next().value);
 }
 return await answer(action.endpoint,{drama_id:drama,...body.file_name?{file:body.file_name}:{},...body.resource_type?{type:body.resource_type}:{}},
  async token=>await write[action.call](token,drama,body));
}
