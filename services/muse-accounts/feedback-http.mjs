/** Authenticated feedback submission, reading, and administrator processing. */
import {readFile} from 'node:fs/promises';
import {feedbackPage} from './feedback-page.mjs';

function attachmentDisposition({name,file}){
 const extension=file.match(/\.(png|jpg|webp|bin)$/)?.[1]??'bin';
 const fallback='attachment.'+extension;
 const cleaned=name.toWellFormed().replace(/[\x00-\x1f\x7f-\x9f/\\\u202a-\u202e\u2066-\u2069]/g,'_').trim();
 const filename=cleaned&&!/^\.+$/.test(cleaned)?cleaned:fallback;
 const encoded=encodeURIComponent(filename).replace(/['()*]/g,char=>'%'+char.charCodeAt(0).toString(16).toUpperCase());
 return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/** Dispatch feedback requests after gateway session and Origin checks.
 * @param {object} context HTTP request, authenticated actor and gateway-owned stores.
 * @returns {Promise<boolean>} Whether the request belongs to the feedback routes.
 */
export async function feedbackRoute({req,res,path,actor,environment,feedback,rate}){
 if(path!=='/feedback'&&!path.startsWith('/feedback/')&&path!=='/api/muse.feedback'&&!path.startsWith('/api/muse.feedback/'))return false;
 const send=(status,body,type='application/json; charset=utf-8',extra={})=>{res.writeHead(status,{'content-type':type,'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer',...extra});res.end(type.startsWith('application/json')?JSON.stringify(body):body);};
 const reject=(message,status=400)=>{throw Object.assign(Error(message),{status});};
 const requireAdmin=()=>{if(!actor.admin)reject('仅管理员可使用此功能',403);};
 try{
  if(!feedback){send(503,{error:'意见箱暂不可用'});return true;}
  if(path==='/feedback'&&req.method==='GET'){send(200,feedbackPage(actor,environment),'text/html; charset=utf-8',{'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"});return true;}
  if(req.method==='GET'&&['/feedback/client.js','/feedback/style.css'].includes(path)){const js=path.endsWith('.js');send(200,await readFile(new URL(js?'./feedback-client.js':'./feedback-style.css',import.meta.url)),js?'text/javascript; charset=utf-8':'text/css; charset=utf-8');return true;}
  if(path==='/api/muse.feedback/export'&&req.method==='GET'){send(200,await feedback.export(actor),'application/json; charset=utf-8',{'content-disposition':'attachment; filename="muse-feedback.json"'});return true;}
  const match=path.match(/^\/api\/muse\.feedback\/([a-f0-9]{32})(?:\/(attachments\/([0-2])|archive))?$/);
  if(req.method==='GET'){
   if(path==='/api/muse.feedback'){
    const url=new URL(req.url,'http://localhost'),offset=Number(url.searchParams.get('offset')||0),limit=Number(url.searchParams.get('limit')||30),status=url.searchParams.get('status')||undefined,view=url.searchParams.get('view')||'all';
    send(200,await feedback.list(actor,{offset,limit,status,archive:view}));
   }else if(match?.[3]!==undefined){
    const attachment=await feedback.attachment(actor,match[1],Number(match[3]));
    send(200,attachment.data,attachment.type,{
     'content-length':attachment.data.length,
     'content-disposition':attachmentDisposition(attachment),
     'content-security-policy':"default-src 'none'; sandbox",
    });
   }
   else if(match&&!match[2])send(200,await feedback.get(actor,match[1]));
   else send(404,{error:'页面不存在'});
   return true;
  }
  const create=path==='/api/muse.feedback'&&req.method==='POST',update=match&&!match[2]&&req.method==='PATCH';
  const archive=match?.[2]==='archive'&&req.method==='POST';
  if(!create&&!update&&!archive){send(405,{error:'操作不支持'});return true;}
  if(!create)requireAdmin();
  // A burst guard only (owner 2026-12-02: no daily cap): 30 writes per account and address per minute.
  if(!rate(req,'feedback:'+actor.id,30)){send(429,{error:'提交过于频繁，请稍后重试'});return true;}
  const limit=create?9*1024*1024:16384;if(Number(req.headers['content-length'])>limit){send(413,{error:'提交内容过大'});req.resume();return true;}
  let bytes=0;const chunks=[];for await(const chunk of req){bytes+=chunk.length;if(bytes>limit){send(413,{error:'提交内容过大'});return true;}chunks.push(chunk);}
  let input;try{input=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');}catch(error){reject('提交格式不正确');}
  if(!input||typeof input!=='object'||Array.isArray(input))reject('提交格式不正确');
  // The console adds `x-muse-via: muse` to the changes it makes for Muse; nginx removes the header from public requests. It marks history only.
  const via=req.headers['x-muse-via']==='muse'?{via:'muse'}:{};
  if(archive)send(200,await feedback.setArchived(actor,match[1],input,via));
  else send(create?201:200,create?await feedback.create(actor,input):await feedback.update(actor,match[1],input,via));
 }catch(error){if(res.headersSent||res.destroyed)res.destroy();else send(error.status||500,{error:error.status?error.message:'意见保存或读取失败，请稍后重试'});}
 return true;
}
