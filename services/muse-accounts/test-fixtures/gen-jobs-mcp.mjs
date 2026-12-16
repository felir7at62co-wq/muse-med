/** In-process MCP reads of synthetic jobs using native connections, project membership and generation records. */
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createAgentAccessStore} from '../agent-access.mjs';
import {createGenMcp} from '../gen-mcp.mjs';
import {createGenRelay} from '../gen-relay.mjs';
import {openGenStore} from '../gen-store.mjs';
import {createVideoProjectStore} from '../video-projects-store.mjs';

const AT=Date.parse('2026-12-13T12:00:00Z'),now=()=>AT;
const job=n=>'gj_'+String(n).repeat(24);
const version='2026-07-28',clientInfo={name:'test',version:'1'};
const meta={'io.modelcontextprotocol/protocolVersion':version,'io.modelcontextprotocol/clientInfo':clientInfo,'io.modelcontextprotocol/clientCapabilities':{}};

/** Exercise one temporary connection and its live access changes. No listener, polling or submission is started.
 * @param {Function} run Receives a request function, synthetic targets, revocation actions and a read-side effects check.
 * @param {{scope?:string,contributions?:object[]}} options Enabled reads and the permissions granted by this person.
 * @returns {Promise<unknown>} Value returned by the reader, after its stores close.
 */
export async function withRegisteredJobs(run,{scope='gen.read',contributions=[]}={}){
 const dir=await mkdtemp(join(tmpdir(),'mcp-jobs-')),file=join(dir,'generations.sqlite');
 let relay,store,projects,access;
 try{
  store=await openGenStore(file,{now});
  const db=new DatabaseSync(':memory:');
  projects=createVideoProjectStore(db,{now});
  access=createAgentAccessStore(new DatabaseSync(':memory:'),{now});
  const user={id:'ann',revision:1,disabled:false,feishuIdentities:[{appId:'cli_test',openId:'ou_ann'}]};
  const agent=access.registerClient({name:'test agent',redirectUris:['http://127.0.0.1/callback']});
  const token=access.connect(user,agent.id,scope).access;
  const effects=[],refuse=kind=>()=>{effects.push(kind);throw Error('Unexpected '+kind);};
  relay=createGenRelay({store,videoProjects:projects,now,
   jubian:{configured:()=>true,listModels:refuse('catalog'),submitVideo:refuse('submit'),videoStatus:refuse('poll')},
   pricing:{video:refuse('quote')},tos:{presignGet:refuse('link')},credit:{genHold:refuse('hold'),genSettle:refuse('settle')}});
  const handle=createGenMcp({access,accounts:{get:id=>id===user.id?user:undefined},relay,contributions,publicOrigin:'https://muse.test',now});
  const project=projects.createProject({name:'synthetic',owner:'bob',members:[user.id]});
  const episode=projects.createEpisode({project_id:project.id,number:1});
  function seed(n,account,at,progress){
   const shot=projects.createShot({episode_id:episode.id,seconds:5,prompt:'synthetic'});
   const target={project_id:project.id,episode_id:episode.id,shot_ids:[shot.id]};
   store.insert({id:job(n),account_id:account,request_id:'synthetic-'+n,params_hash:'synthetic-'+n,kind:'video',provider:'jubian',model:'synthetic-model',
    status:'running',carded:1,progress,upstream_task_id:'private-'+n,project:project.name,episode:1,units_json:'{}',params_json:'{}',
    cost_state:'unpriced',outputs_json:'[]',attempts_json:'[]',created_at:at,started_at:at,
    provider_observation_json:progress===null?null:JSON.stringify({phase:'running',phase_recorded_at:at,progress_recorded_at:at,recorded_progress:progress})});
   projects.insertClip({...target,entrance:'ours',account,job_id:job(n),state:'running'});
   return target;
  }
  const older=seed(1,user.id,AT-10*86400000,0),recent=seed(2,user.id,AT,null);
  seed(3,'bob',AT,0.9);
  const batch={kind:'video',project_id:project.id,ids:[job(1),job(1),job(3),job(4),job(2)].join(',')};
  let id=0;
  async function request(method,params={},modern=false){
   const headers={authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream'};
   if(modern)Object.assign(headers,{'mcp-protocol-version':version,'mcp-method':method,...method==='tools/call'?{'mcp-name':params.name}:{}});
   const body=JSON.stringify({jsonrpc:'2.0',id:++id,method,params:modern?{...params,_meta:meta}:params});
   const prepared=await handle({method:'POST',headers,body});
   const answer=prepared.beforeReply?.()??prepared;
   return {status:answer.status,body:JSON.parse(answer.body)};
  }
  function snapshot(){
   const reader=new DatabaseSync(file,{readOnly:true});
   try{return {jobs:reader.prepare('SELECT * FROM generations ORDER BY id').all(),projectWrites:db.prepare('SELECT total_changes() AS n').get().n,effects:[...effects]};}
   finally{reader.close();}
  }
  return await run({request,batch,job,older,recent,snapshot,effects,
   revokeProject:()=>projects.updateProject(project.id,projects.getProject(project.id).rev,{members:[]}),
   revokeConnection:()=>access.revokeCredential(token)});
 }finally{
  if(relay)await relay.close();else store?.close();
  projects?.close();access?.close();
  await rm(dir,{recursive:true,force:true});
 }
}
