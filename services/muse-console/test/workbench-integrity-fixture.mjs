/** Native console/project handlers on private synthetic SQLite records; no generation or external transport. */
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
import {openVideoProjectStore} from '../../muse-accounts/video-projects-store.mjs';
import {createVideoProjectsHttp} from '../../muse-accounts/video-projects-http.mjs';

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
 * Start a private native-handler fixture without generation or external transport.
 * @param {{withdrawal?:boolean,omitSummaries?:boolean}} [options] Read through another owner, or deliberately omit summary fields for a legacy-data case.
 * @returns {Promise<object>} Owned HTTP address, synthetic controls, read counters and an awaited close operation.
 */
export async function integrityFixture({withdrawal=false,omitSummaries=false}={}){
 const root=await mkdtemp(join(tmpdir(),'muse-workbench-51-'));
 let state,records,video,server;const streams=new Set();
 const close=async()=>{for(const stream of streams)stream.end();if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});video?.close();records?.close();state?.close();await rm(root,{recursive:true,force:true});};
 try{
  openExport(join(root,'export.sqlite')).close();records=openRecords(join(root,'export.sqlite'));
  state=openState(join(root,'state.sqlite'),{schemas:STATE_SCHEMAS});
  let clock=Date.now()-60000;
  video=await openVideoProjectStore(join(root,'video','projects.sqlite'),{now:()=>clock++});
  const org=createOrganizationStore({path:join(root,'org.json')});
  org.update({administrator:true,organization:{departments:[]},members:['A','B','Z'].map(id=>({id,name:'合成'+id,departmentPaths:[]}))},Date.now());
  const owner=withdrawal?'B':'A',name='合成选片与可见性',viewer='A';let allowed=true,signedIn=true,serial=0;
  const project=video.createProject({owner,name,defaults:{model:'doubao-seedance-2-0-260128',resolution:'480p'}});
  const episode=video.createEpisode({project_id:project.id,number:1});
  const shots=Array.from({length:13},(_,index)=>video.createShot({episode_id:episode.id,seconds:5,prompt:'合成镜头 '+(index+1)}));
  function add(index){
   const job='gj_'+(++serial).toString(16).padStart(24,'0');
   const made=video.insertClip({account:owner,project_id:project.id,episode_id:episode.id,shot_ids:[shots[index].id],entrance:'ours',via:'console',job_id:job,
    prompt:'合成镜头',model:{model:'doubao-seedance-2-0-260128',seconds:5,resolution:'480p',ratio:'9:16'},state:'running'});
   video.updateClip(made.id,{state:'done',seconds:5,cost_fen:5,cost_state:'exact',media:{tos_key:'muse-gen/out/'+owner+'/'+job+'/video.mp4'}});
   return made;
  }
  const selected=add(0);
  for(let index=0;index<199;index++)add(1+index%12);
  const loads={projects:0,shots:0,clips:0,clip:0,media:0,gen:0,writes:0},backend='https://synthetic-gateway.invalid';
  const router=createVideoProjectsHttp({store:video,viewers:{canSee:async(who,whose)=>who===viewer&&whose==='B'&&allowed},
   presign:()=>({url:'https://synthetic-media.invalid/scene.mp4',expires_at:Date.now()+60000})});
  const transport=async(target,init)=>{
   const url=new URL(target);
   if(url.origin!==backend||init.method!=='GET'){loads.writes++;throw Error('fixture refuses writes and external transport');}
   if(url.pathname==='/api/muse/credit/me')return Response.json({left_fen:10000,total_fen:10000});
   if(!url.pathname.startsWith('/api/muse/video-projects/')){loads.gen++;throw Error('fixture has no generation endpoint');}
   const parts=url.pathname.split('/');const kind=parts.at(-1)==='media'?'media':parts.includes('clips')?(parts.at(-1)==='clips'?'clips':'clip'):parts.includes('episodes')?'shots':'projects';loads[kind]++;
   const req=Object.assign(Readable.from([]),{url:url.pathname+url.search,method:'GET',headers:{}}),res=new Reply(req);
   await router.handle(req,res,{path:url.pathname,session:{id:viewer}});
   if(omitSummaries&&url.pathname.endsWith('/shots')&&res.statusCode===200){
    const body=JSON.parse(res.text());
    for(const shot of body.shots){delete shot.chosen;delete shot.latest;}
    return Response.json(body);
   }
   return new Response(res.text(),{status:res.statusCode,headers:res.headers});
  };
  const source=createVideoProjectsSource({origin:backend,cookieName:'isolated',fetch:transport});
  const config={basePath:'/console',publicOrigin:'https://synthetic-console.invalid',services:[],loginPath:'/account',signIn:'feishu',roles:{owner:'Z',admins:[]},cookieName:'isolated',stopListFile:null,viewersFile:null};
  const app=createConsole({state,records:()=>records,org,secret:formSecret(state),config,prices:createPrices({version:'synthetic',currency:'CNY',rows:[]}),
   gateway:{viewer:async()=>signedIn?{state:'signed-in',account:{id:viewer,name:'合成A'},gatewayAdmin:false,session:'synthetic-session'}:{state:'anonymous',reason:'expired'}},sources:{videoProjects:source},segments:[]});
  let event=0;const streamReady=Promise.withResolvers();
  const notify=()=>{for(const stream of streams)stream.write('event: change\ndata: '+JSON.stringify({topic:'video',at:++event})+'\n\n');};
  server=createServer((req,res)=>{
   const path=new URL(req.url,'http://fixture').pathname;
   if(path==='/console/live'&&signedIn&&String(req.headers.accept??'').includes('text/event-stream')){
    res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});streams.add(res);res.write('event: hello\ndata: '+JSON.stringify({at:event})+'\n\n');streamReady.resolve();req.on('close',()=>streams.delete(res));return;
   }
   void app(req,res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  return {origin,path:'/console/workbench?p='+encodeURIComponent(name)+'&ep=1',selected,shots,loads,streamReady:streamReady.promise,
   add201(){add(1);notify();},withdraw(){allowed=false;notify();},restore(){allowed=true;notify();},
   expire(){signedIn=false;notify();},signIn(){signedIn=true;},close,
   selectedSummary:()=>video.getEpisode(episode.id).shots[0]};
 }catch(error){await close();throw error;}
}
