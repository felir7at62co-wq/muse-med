/** Real console and gateway rate boundaries with temporary stores and synthetic providers only. */
import {createServer} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createGenRelay,DEFAULT_GEN_MODELS,validateGenModels} from '../muse-accounts/gen-relay.mjs';
import {openGenStore} from '../muse-accounts/gen-store.mjs';
import {createVideoProjectStore} from '../muse-accounts/video-projects-store.mjs';
import {createVideoProjectsHttp} from '../muse-accounts/video-projects-http.mjs';
import {createConsole,STATE_SCHEMAS} from './server.mjs';
import {createGatewayReader} from './gateway.mjs';
import {createVideoProjectsSource} from './video-workbench.mjs';
import {createPrices} from './prices.mjs';
import {openExport} from './export.mjs';
import {openRecords} from './records.mjs';
import {openState,formSecret} from './state.mjs';
const MODEL='doubao-seedance-2-5-260628',COOKIE='synthetic-session',PUBLIC='https://synthetic.invalid',NAME='Synthetic R model-rate';

/**
 * Create an isolated console, real gateway handlers and temporary stores with synthetic providers.
 * @param {{after:(cleanup:()=>Promise<void>)=>void}} t Owner of cleanup.
 * @returns {Promise<object>} Synthetic controls, HTTP readers and counters; no real credentials or network dependencies.
 */
export async function createWorkbenchModelRateFixture(t){
 const dir=mkdtempSync(join(tmpdir(),'muse-workbench-model-rate-'));let server,relay,state,db,records;
 t.after(async()=>{if(server?.listening)await new Promise(resolve=>server.close(resolve));await relay?.close();db?.close();records?.close();state?.close();rmSync(dir,{recursive:true,force:true});});
 let time=Date.now(),forcedRate=false,forcedDelay;const price=10;const now=()=>time,events=[],calls=[],identities=new Map([['member','member'],['other','other']]);
 openExport(join(dir,'export.sqlite')).close();records=openRecords(join(dir,'export.sqlite'));
 state=openState(join(dir,'console.sqlite'),{schemas:STATE_SCHEMAS});db=new DatabaseSync(':memory:');
 const projects=createVideoProjectStore(db,{now}),store=await openGenStore(join(dir,'generations.sqlite'),{now});
 const models=validateGenModels(structuredClone(DEFAULT_GEN_MODELS));
 const owners={};
 for(const account of ['member','other']){
  const project=projects.createProject({owner:account==='member'?'creator':account,members:account==='member'?['member']:[],name:NAME,ratio:'9:16',defaults:{model:MODEL,seconds:5,resolution:'480p',ratio:'9:16'}});
  const episode=projects.createEpisode({project_id:project.id,number:1});
  const shots=Array.from({length:32},(_,n)=>projects.createShot({episode_id:episode.id,seconds:5,prompt:'Synthetic shot '+n}));
  owners[account]={project,episode,shots};
 }
 relay=createGenRelay({store,videoProjects:projects,models,now,tos:{presignGet:()=> 'https://synthetic.invalid/result.mp4'},pricing:{image:()=>({fen:10,basis:'Synthetic price'}),video:()=>({fen:price,capFen:price,basis:'Synthetic quote'})},
  jubian:{configured:()=>true,listModels:async()=>{events.push('catalog');return new Set([MODEL]);},submitVideo:async()=>{events.push('provider');return {taskId:'synthetic-'+events.length};},videoStatus:async()=>({state:'running'})},
  limits:{closeWaitMs:100}});
 const video=createVideoProjectsHttp({store:projects});
 const upstream=async(url,init={})=>{
  const u=new URL(url),token=init.headers?.cookie?.slice(COOKIE.length+1),account=identities.get(token);
  if(u.pathname==='/api/muse/identity')return Response.json(account?{accountId:account,username:'Synthetic viewer'}:{},{status:account?200:401});
  if(u.pathname==='/api/muse/credit/me')return Response.json({mode:'off',left_fen:100000,total_fen:100000});
  if(forcedRate&&u.pathname==='/api/muse/gen/models'){calls.push({account,path:u.pathname,method:'GET',status:429});return Response.json({code:'rate_limited',reason:'Synthetic query limit'},{status:429,headers:forcedDelay===undefined?{}:{'retry-after':String(forcedDelay)}});}
  let code,body;const headers={};
  const req={url:u.pathname+u.search,method:init.method??'GET',headers:init.headers??{},async*[Symbol.asyncIterator](){if(init.body)yield Buffer.from(init.body);}};
  const res={headersSent:false,destroyed:false,writeHead(status,fields={}){code=status;Object.assign(headers,fields);},end(value){body=value;}};
  if(u.pathname.startsWith('/api/muse/gen/'))await relay.handle(req,res,{path:u.pathname,session:{id:account}});
  else if(!await video.handle(req,res,{path:u.pathname,session:{id:account}}))throw Error('Unexpected synthetic route '+u.pathname);
  const call={account,path:u.pathname,method:req.method,status:code};calls.push(call);
  return new Response(body,{status:code,headers});
 };
 const options={origin:'http://synthetic.invalid',cookieName:COOKIE,fetch:upstream};
 const source=createVideoProjectsSource(options),config={basePath:'/console',gatewayOrigin:options.origin,publicOrigin:PUBLIC,cookieName:COOKIE,roles:{owner:'admin',admins:[]}};
 server=createServer(createConsole({config,state,records:()=>records,now,secret:formSecret(state),gateway:createGatewayReader(options),org:{current:()=>null},prices:createPrices({version:'synthetic',currency:'CNY',rows:[]}),sources:{videoProjects:source}}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+server.address().port+'/console';
 const page=(path,account='member')=>fetch(base+path,{headers:{cookie:COOKIE+'='+account},redirect:'manual'});
 const confirm=async(n,account='member')=>{
  const shot=owners[account].shots[n],response=await page('/workbench?'+new URLSearchParams({p:NAME,ep:'1',confirm:shot.id,seconds:'5'}),account),html=await response.text();
  const modal=html.slice(html.indexOf('class="wveil"')),form=modal.match(/<form[^>]*method="post"[^>]*>([\s\S]*?)<\/form>/)?.[1],fields={};
  for(const tag of form?.match(/<input\b[^>]*>/g)??[]){const name=tag.match(/\bname="([^"]*)"/)?.[1],value=tag.match(/\bvalue="([^"]*)"/)?.[1];if(name)fields[name]=value??'';}
  const formId=modal.match(/<form[^>]*method="post"[^>]*>/)?.[0].match(/\bid="([^"]*)"/)?.[1];
  if(formId)for(const select of modal.match(/<select\b[\s\S]*?<\/select>/g)??[]){
   if(select.match(/\bform="([^"]*)"/)?.[1]!==formId)continue;
   const name=select.match(/\bname="([^"]*)"/)?.[1],value=select.match(/<option value="([^"]*)" selected/)?.[1];if(name&&value!==undefined)fields[name]=value;
  }
  return {html,fields,shot};
 };
 const post=(fields,account='member')=>fetch(base+'/workbench',{method:'POST',headers:{cookie:COOKIE+'='+account,origin:PUBLIC,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(fields),redirect:'manual'});
 const accepted=()=>calls.filter(c=>c.path==='/api/muse/gen/video'&&c.status===202).length;
 const modelReads=(account='member')=>calls.filter(c=>c.path==='/api/muse/gen/models'&&c.status===200&&c.account===account).length;
 return {base,source,relay,events,calls,page,confirm,post,accepted,modelReads,submissionCalls:()=>calls.filter(c=>c.path==='/api/muse/gen/video').length,
  forceModelRate:delay=>{forcedRate=true;forcedDelay=delay;},modelResponse:(account='member')=>upstream(options.origin+'/api/muse/gen/models',{method:'GET',headers:{cookie:COOKIE+'='+account}}),
  advance:ms=>{time+=ms;}};
}
