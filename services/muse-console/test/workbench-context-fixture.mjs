/** Native management pages with synthetic identities, wallets and projects; generation is refused. */
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {createServer} from 'node:http';
import {createConsole,STATE_SCHEMAS} from '../server.mjs';
import {openExport} from '../export.mjs';
import {openRecords} from '../records.mjs';
import {openState,formSecret} from '../state.mjs';
import {createOrganizationStore} from '../org.mjs';
import {createPrices} from '../prices.mjs';
import {createVideoProjectsSource} from '../video-workbench.mjs';
import {readForm} from '../forms.mjs';
import {openVideoProjectStore} from '../../muse-accounts/video-projects-store.mjs';
import {createVideoProjectsHttp} from '../../muse-accounts/video-projects-http.mjs';
import {DEFAULT_GEN_MODELS} from '../../muse-accounts/gen-relay.mjs';

class Reply extends EventEmitter{
 constructor(req){super();this.req=req;this.statusCode=200;this.parts=[];this.headers={};}
 setHeader(name,value){this.headers[name.toLowerCase()]=value;}
 getHeader(name){return this.headers[name.toLowerCase()];}
 writeHead(status,headers={}){this.statusCode=status;this.headersSent=true;for(const [name,value]of Object.entries(headers))this.setHeader(name,value);return this;}
 write(value){if(value!==undefined)this.parts.push(Buffer.from(value));return true;}
 end(value){this.write(value);this.emit('finish');}
 text(){return Buffer.concat(this.parts).toString();}
}

/**
 * Start a private fixture with two distinct accounts that deliberately share their display name.
 * @param {{member?:boolean}} [options] Show A as B's removable project member instead of its own project owner.
 * @returns {Promise<object>} Owned address, identity/membership controls, counters and awaited disposal.
 */
export async function contextFixture({member=false}={}){
 const root=await mkdtemp(join(tmpdir(),'muse-workbench-61-'));
 let state,records,video,server;const streams=new Set();
 const close=async()=>{for(const stream of streams)stream.end();if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});video?.close();records?.close();state?.close();await rm(root,{recursive:true,force:true});};
 try{
  openExport(join(root,'export.sqlite')).close();records=openRecords(join(root,'export.sqlite'));state=openState(join(root,'state.sqlite'),{schemas:STATE_SCHEMAS});
  video=await openVideoProjectStore(join(root,'projects.sqlite'));
  const org=createOrganizationStore({path:join(root,'org.json')});
  org.update({administrator:true,organization:{departments:[]},members:['A','B','Z'].map(id=>({id,name:'合成同名',departmentPaths:[]}))},Date.now());
  let actor='A',sessionVersion=0,event=0,viewOnly=false;const name='合成身份与确认',made={};
  for(const owner of member?['B']:['A','B']){
   const project=video.createProject({owner,name,members:member?['A']:[],defaults:{model:'doubao-seedance-2-0-260128',resolution:'480p',seconds:5}});
   const episode=video.createEpisode({project_id:project.id,number:1});
   const shot=video.createShot({episode_id:episode.id,seconds:5,prompt:'合成镜头 '+owner});
   const clip=video.insertClip({account:owner,project_id:project.id,episode_id:episode.id,shot_ids:[shot.id],entrance:'ours',via:'console',job_id:'gj_'+owner.repeat(24).toLowerCase(),prompt:'合成镜头 '+owner,
    model:{model:'doubao-seedance-2-0-260128',seconds:5,resolution:'480p',ratio:'9:16'},state:'running'});
   video.updateClip(clip.id,{state:'done',seconds:5,cost_fen:37,cost_state:'exact',media:{tos_key:'muse-gen/out/'+owner+'/'+('gj_'+owner.repeat(24).toLowerCase())+'/video.mp4'}});
   made[owner]={project,episode,shot,clip};
  }
  const calls={quotes:0,generation:0,posts:0,full:0,parts:0},backend='https://synthetic-gateway.invalid';
  const router=createVideoProjectsHttp({store:video,viewers:{canSee:async(who,owner)=>viewOnly&&who==='A'&&owner==='B'},presign:()=>({url:'https://synthetic-media.invalid/fixture.mp4',expires_at:Date.now()+60000})});
  const transport=async(target,init)=>{
   const url=new URL(target),who=String(new Headers(init.headers).get('cookie')).includes('fixture-B-')?'B':'A';
   if(url.origin!==backend)throw Error('fixture refuses external transport');
   if(url.pathname==='/api/muse/credit/me')return Response.json({left_fen:who==='A'?11111:22222,total_fen:33333});
   if(url.pathname==='/api/muse/gen/models'&&init.method==='GET')return Response.json({video:{models:DEFAULT_GEN_MODELS.video.models}});
   if(url.pathname==='/api/muse/gen/video/quote'){calls.quotes++;return Response.json({fen:37,cap_fen:42,basis:'synthetic',model:'doubao-seedance-2-0-260128'});}
   if(init.method!=='GET'||!url.pathname.startsWith('/api/muse/video-projects/')){calls.generation++;throw Error('fixture refuses generation and writes');}
   const req=Object.assign(Readable.from([]),{url:url.pathname+url.search,method:'GET',headers:{}}),res=new Reply(req);
   await router.handle(req,res,{path:url.pathname,session:{id:who}});
   return new Response(res.text(),{status:res.statusCode,headers:res.headers});
  };
  const config={basePath:'/console',publicOrigin:'http://127.0.0.1',services:[],loginPath:'/account',signIn:'feishu',roles:{owner:'Z',admins:[]},cookieName:'isolated',stopListFile:null,viewersFile:null};
  const app=createConsole({state,records:()=>records,org,secret:formSecret(state),config,prices:createPrices({version:'synthetic',currency:'CNY',rows:[]}),
   gateway:{viewer:async()=>actor==='anon'?{state:'anonymous',reason:'expired'}:{state:'signed-in',account:{id:actor,name:'合成同名'},gatewayAdmin:false,session:'fixture-'+actor+'-'+sessionVersion}},
   sources:{videoProjects:createVideoProjectsSource({origin:backend,cookieName:'isolated',fetch:transport})},segments:[]});
  const notify=()=>{for(const stream of streams)stream.write('event: change\ndata: '+JSON.stringify({topic:'video',at:++event})+'\n\n');};
  server=createServer((req,res)=>{
   const url=new URL(req.url,'http://fixture');
   if(req.method==='POST'){calls.posts++;res.writeHead(405);res.end('synthetic fixture refuses submission');return;}
   if(url.pathname==='/console/live'&&actor!=='anon'&&String(req.headers.accept??'').includes('text/event-stream')){
    streams.add(res);res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});res.write('event: hello\ndata: '+JSON.stringify({at:event})+'\n\n');req.on('close',()=>streams.delete(res));return;
   }
   if(url.pathname==='/console/workbench'){if(url.searchParams.has('part'))calls.parts++;else calls.full++;}
   void app(req,res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;config.publicOrigin=origin;
  const current=()=>made[member?'B':actor==='B'?'B':'A'];
  return {origin,path:'/console/workbench?p='+encodeURIComponent(name)+'&ep=1',calls,made,current,close,
   confirmPath:()=>'/console/workbench?'+new URLSearchParams({p:name,ep:'1',confirm:current().shot.id}),
   switchTo(who){actor=who;notify();},rotateSession(){sessionVersion++;notify();},notify,
   withdraw({keepRead=false}={}){viewOnly=keepRead;const project=video.getProject(made.B.project.id);video.updateProject(project.id,project.rev,{members:[]});notify();},
   restore(){viewOnly=false;const project=video.getProject(made.B.project.id);video.updateProject(project.id,project.rev,{members:['A']});notify();},
   async markerRefusedAsFormToken(marker){
    const req=Object.assign(Readable.from([Buffer.from(new URLSearchParams({csrf:marker}).toString())]),{headers:{origin,'content-type':'application/x-www-form-urlencoded'}});
    try{await readForm(req,{secret:formSecret(state),session:'fixture-'+actor+'-'+sessionVersion,publicOrigin:origin});return false;}
    catch(error){return error.status===403&&error.message==='form_token';}
   }};
 }catch(error){await close();throw error;}
}
