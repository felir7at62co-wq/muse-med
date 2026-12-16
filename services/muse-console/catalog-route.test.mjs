import test from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable,Writable} from 'node:stream';
import {once} from 'node:events';
import {openExport,rebuildDaily,COLUMNS} from './export.mjs';
import {jubianSchema} from './jubian.mjs';
import {putAssetCard} from './asset-cards.mjs';
import {generationsSchema} from './generations.mjs';
import {openRecords} from './records.mjs';
import {createPrices} from './prices.mjs';
import {createConsole,STATE_SCHEMAS,contextOf} from './server.mjs';
import {layout} from './html.mjs';
import {claimDrama,assignDrama,releaseDrama,shelveDrama,withdrawFinal,editScriptEpisode,createTaskRow,changeTag,canEditScript} from './actions.mjs';
import {createGatewayReader,cookieValue} from './gateway.mjs';
import {createAuditLog} from './audit-log.mjs';
import {openState,formSecret,changes} from './state.mjs';
import {createOrganizationStore} from './org.mjs';
import {formToken} from './forms.mjs';
import {setLeadDepartment,viewersDocument} from './access.mjs';
import {writeViewers,quotaTick} from './cycle.mjs';
import {setQuota,setDepartmentQuota,setGroupQuota} from './quota.mjs';
import {loadConfig} from './config.mjs';
import {callsSchema} from './connectors.mjs';
import {SourceError,createAgentConnectionsSource} from './sources.mjs';
import {RANK_OPTIONS} from './test/rank-options.mjs';
import {handIn,addVersion,claimOfScript,getScript,getEpisodes,lineageReader} from './scripts.mjs';
import {backfillOrigins,guessAll,setTags,fillCategory,choicesOf,markOf} from './script-origins.mjs';
import {listProjects,projectDetail} from './projects.mjs';
import {createTask,saveTask,getTask,deleteTask} from './tasks.mjs';
import {addPick} from './reserve.mjs';
import {reconcileDisabledMembers} from './deactivate.mjs';
import {saveCandidates} from './candidates.mjs';
import {createFakeLedger,CREDIT_PEOPLE} from './test/credit-fake.mjs';
import {parseKnowledgeSources,docId,createKnowledgePages} from './knowledge-pages.mjs';
import {createLiveBus} from './live.mjs';
import {writeSamplePages,SAMPLE_PAGES} from './test/knowledge-graph-sample.mjs';
import {knowledgeReads} from './knowledge.mjs';
import {addExam,addGrader,examNote} from './exams.mjs';

const addGraderFor=(state,bot)=>addGrader({state,scope:{role:'owner'},me:{id:'u0'},now:Date.now()},{bot});

const prices=createPrices({version:'t1',currency:'CNY',rows:[{provider:'deepseek-official',model:'*',inputMissPerMillion:1,inputHitPerMillion:0.02,outputPerMillion:4}]});
const PUBLIC='https://muse.test';
const answer={administrator:true,organization:{status:'ready',departments:[{id:'d1',name:'制作部 / 一组'},{id:'d2',name:'制作部 / 二组'}]},members:[
 {id:'u0',name:'主人',username:'o',departmentPaths:[]},
 {id:'u1',name:'管理员甲',username:'a',departmentPaths:[]},
 {id:'u2',name:'组长乙',username:'b',departmentPaths:[[{id:'d0',name:'制作部'},{id:'d1',name:'一组'}]]},
 {id:'u3',name:'<丙>',username:'c',departmentPaths:[[{id:'d0',name:'制作部'},{id:'d1',name:'一组'}]]},
 {id:'u4',name:'丁',username:'d',departmentPaths:[[{id:'d0',name:'制作部'},{id:'d2',name:'二组'}]]}]};
const accounts={own:'u0',adm:'u1',lead:'u2',c:'u3',d:'u4'};

async function serve({defaultCategory=null,scriptsDepartments=null,connectors=null,computers=null,agentConnections=null,media=null,data=null,characters=null,videoProjects=null,delivery=null,images=null,videoModels=null,jobs=[],downloadRoot=null,download=null,jubian=false,ledger=createFakeLedger(),feedbackItems=null,market=null,knowledgeSources=null,knowledgeTtl=null,live=null,unitStates=async()=>null,signIn='feishu',audit=null,production=null}={}){
 const dir=mkdtempSync(join(tmpdir(),'muse-console-server-'));
 const path=join(dir,'export.sqlite'),db=openExport(path);
 const add=row=>db.prepare(`INSERT INTO requests(${COLUMNS.join(',')}) VALUES(${COLUMNS.map(()=>'?').join(',')})`).run(...COLUMNS.map(column=>row[column]??null));
 const now=Date.now(),base={provider:'deepseek-official',model:'m1',entry:'desktop',usage_state:'reported',outcome:'completed',http_status:200};
 add({...base,id:'r1',account_id:'u3',started_at:now-3000,finished_at:now-2000,input_tokens:10_000_000,output_tokens:1_000_000});
 add({...base,id:'r2',account_id:'u4',started_at:now-2000,finished_at:now-1000,input_tokens:1000,output_tokens:10});
 add({...base,id:'r3',account_id:'u2',provider:'=cmd',started_at:now-900,outcome:'failed',http_status:402});
 rebuildDaily(db,now-86_400_000);
 // Paid generation is what counts toward quota (owner 11-28): u3 made one ¥20 image today.
 generationsSchema(db);
 db.prepare("INSERT INTO generations(id,account_id,kind,provider,model,status,cost_fen,cost_state,outputs_json,started_at,finished_at,updated_at) VALUES('gq','u3','image','jubian','gpt-image-2.6','done',2000,'exact','[]',?,?,?)").run(now-500,now-400,now-400);
 const job=db.prepare("INSERT INTO generations(id,account_id,kind,provider,model,status,project,purpose,episode,prompt_preview,cost_fen,cost_micros,cost_state,outputs_json,started_at,finished_at,updated_at) VALUES(?,?,?,'jubian',?,?,?,?,?,?,?,?,?,?,?,?,?)");
 for(const item of jobs)job.run(item.id,item.account,item.kind??'image',item.model??'gpt-image-2.6',item.status??'done',item.project??null,item.purpose??null,item.episode??null,item.prompt??'',item.fen===null?null:item.fen??40,item.micros??null,item.fen===null?'unpriced':'exact',JSON.stringify(item.outputs??[]),now-item.ago,now-item.ago+1000,now-item.ago+1000);
 db.prepare("INSERT INTO meta(key,value) VALUES('generations.exported_at',?)").run(String(now));
 callsSchema(db);
 const call=db.prepare('INSERT INTO connector_calls(id,account_id,connector,endpoint,query_json,at,result,rows,bytes,ms,cached) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
 call.run('k1','u3','nexus','nexus/day','{"date":"2026-11-27"}',now-5000,'ok',12,300,40,0);call.run('k2','u4','drama-shell','drama-shell/search','{"keyword":"丁的剧"}',now-4000,'failed',null,null,900,0);
 db.prepare("INSERT INTO meta(key,value) VALUES('calls.exported_at',?)").run(String(now));
 if(jubian){
  // 剧变 copy: 丙 (u3) and 丁 (u4) saved tokens; project 9 was made by 丙 and is seen by both, project 10 only by 丁.
  jubianSchema(db);
  const person=db.prepare('INSERT INTO jubian_people(account_id,jubian_user_id,nick_name,total,remaining,withheld,available,balance_source,synced_at) VALUES(?,?,?,?,?,?,?,?,?)');
  person.run('u3',7,'丙在剧变',1000,400,50,350,'listUser',now-120_000);person.run('u4',8,'丁在剧变',null,null,null,12.5,'userAvailable',now-120_000);
  const project=db.prepare('INSERT INTO jubian_projects(script_id,name,creator_id,storyboard_total,task_total,active_at,last_task_at,updated_at,probed_at,listed_at) VALUES(?,?,?,?,?,?,?,?,?,?)');
  project.run(9,'<误入婚房>',7,2,3,now-3600_000,now-3600_000,now-3600_000,now-60_000,now);project.run(10,'丁的剧变项目',8,0,0,null,null,now-9*86_400_000,now-60_000,now);
  const sees=db.prepare('INSERT INTO jubian_project_viewers(script_id,account_id,seen_at) VALUES(?,?,?)');sees.run(9,'u3',now);sees.run(9,'u4',now);sees.run(10,'u4',now);
  const day=new Date(now+8*3600_000).toISOString().slice(0,10);
  db.prepare('INSERT INTO jubian_project_days(script_id,day,storyboards,tasks,new_tasks,new_cost) VALUES(9,?,2,3,2,6.5)').run(day);
  db.prepare("INSERT INTO jubian_episodes(episode_id,script_id,number,name,seen_at) VALUES(31,9,1,'第1集',?)").run(now);
  db.prepare("INSERT INTO jubian_storyboards(storyboard_id,script_id,episode_id,name,sort,seen_at) VALUES(601,9,31,'EP1-P1',0,?)").run(now);
  db.prepare("INSERT INTO jubian_tasks(task_id,script_id,name,status,real_cost,created_at,seen_at) VALUES(501,9,'镜头一','succeeded',2.5,?,?)").run(now-3600_000,now);
  db.prepare("INSERT INTO meta(key,value) VALUES('jubian.copied_at',?)").run(String(now-30_000));
 }
 db.close();
 const records=openRecords(path),state=openState(join(dir,'state.sqlite'),{schemas:STATE_SCHEMAS});
 const org=createOrganizationStore({path:join(dir,'org.json')});org.update(answer,now);
 setLeadDepartment(state,{lead:'u2',department:'d1',assign:true,actor:'u0',now});
 const config={basePath:'/console',loginPath:'/account',signIn,services:[],publicOrigin:PUBLIC,roles:{owner:'u0',admins:['u1']},scriptsDepartments,defaultCategory,
  stopListFile:join(dir,'blocked.json'),viewersFile:join(dir,'viewers.json'),cookieName:'__Host-muse',...(downloadRoot?{downloadRoot}:{}),
  ...(knowledgeSources?{knowledgeSources:parseKnowledgeSources({version:1,sources:knowledgeSources(dir)})}:{})};
 const gateway={credit:ledger.credit,viewer:async cookie=>{const value=cookieValue(cookie,'__Host-muse');const id=accounts[value];return id?{state:'signed-in',account:{id,name:value},gatewayAdmin:id==='u0',session:value}:{state:'anonymous',reason:value?'session_rejected':'no_cookie'};}};
 const secret=formSecret(state);
 const feedbackItem={id:'f'.repeat(32),ownerId:'u3',status:'new',category:'bug',title:'<坏了>',body:'x',createdAt:new Date(now).toISOString(),revision:1,username:'c',
  attachments:[{name:'diagnostic.log',type:'application/octet-stream',size:30,file:'0.bin'}],
  history:[{at:new Date(now).toISOString(),by:'c',status:'new',reply:''},
   {at:new Date(now).toISOString(),by:'<管理员>',status:'planned',reply:'先记着',via:'muse'},
   {at:new Date(now).toISOString(),by:'管理员',status:'planned',reply:'',action:'archive'}]};
 const created=[];
 // The gateway lists one viewer's entries, newest first, 100 at most per request; the console pages through it to search.
 const feedback={list:async(cookie,{offset=0,limit=30,status,view='all'}={})=>{
   const admin=cookie==='own'||cookie==='adm';
   const all=[...created.map(entry=>entry.item),...(feedbackItems??[]),feedbackItem]
    .filter(item=>admin||item.ownerId===undefined||item.ownerId===accounts[cookie]);
   const states=status==='unresolved'?['new','reviewing','planned']:[status];
   const matching=all.filter(item=>(!status||states.includes(item.status))&&(view==='all'||Boolean(item.archivedAt)===(view==='archived')));
   return {total:matching.length,items:matching.slice(offset,offset+limit)};
  },get:async()=>null,update:async()=>({ok:true,ownerId:'u3'}),
  create:async(cookie,entry,context)=>{if(entry.requestId==='console-'+'9'.repeat(24))throw new SourceError('rate_limited',429);if(entry.requestId==='console-'+'8'.repeat(24))throw Object.assign(new SourceError('rate_limited',429),{reason:'今天已提交 20 条意见，请明天再试'});const item={id:String(created.length+1).padStart(32,'e'),ownerId:accounts[cookie],username:cookie,status:'new',revision:1,createdAt:new Date(now).toISOString(),attachments:[],history:[],...entry};created.push({cookie,entry,context,item});return item;},
  attachmentPath:(id,index)=>`/api/muse.feedback/${id}/attachments/${index}`};
 // `knowledgeTtl` reads the knowledge pages again that often (0: every request), so a test can add pages while it runs.
 const handler=createConsole({config,prices,gateway,records:()=>records,state,org,secret,unitStates,...download?{download}:{},...live?{live}:{},...audit?{audit}:{},...production?{production}:{},
  ...knowledgeTtl!==null&&config.knowledgeSources?{knowledgePages:createKnowledgePages({sources:config.knowledgeSources,ttlMs:knowledgeTtl})}:{},sources:{feedback,...market?{market}:{},...connectors?{connectors}:{},...computers?{computers}:{},...agentConnections?{agentConnections}:{},...media?{media}:{},...characters?{characters}:{},...data?{data}:{},...videoProjects?{videoProjects}:{},...delivery?{delivery}:{},...images?{images}:{},...videoModels?{videoModels}:{}}});
 const get=async(who,path,init={})=>{
  const req=Readable.from(init.body?[init.body]:[]);
  req.url=path;req.method=init.method??'GET';req.headers={...init.headers,...who?{cookie:'__Host-muse='+who}:{}};
  req.socket={remoteAddress:'127.0.0.1',encrypted:false};
  const chunks=[],headers=new Headers();
  const res=new Writable({write(chunk,_encoding,done){chunks.push(Buffer.from(chunk));done();}});
  res.req=req;res.headersSent=false;res.statusCode=200;
  res.setHeader=(name,value)=>{headers.set(name,String(value));return res;};
  res.getHeader=name=>headers.get(name);
  res.writeHead=function(code,fields){this.statusCode=code;for(const [key,value] of Object.entries(fields??{}))headers.set(key,String(value));this.headersSent=true;return this;};
  const finished=once(res,'finish');await handler(req,res);await finished;
  return new Response(Buffer.concat(chunks),{status:res.statusCode,headers});
 };
 const post=(who,path,fields,{token=formToken(secret,who),from=PUBLIC}={})=>get(who,path,{method:'POST',headers:{origin:from,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({...fields,...token?{csrf:token}:{}}).toString()});
 return {dir,config,state,org,records,get,post,created,secret,ledger,close:async()=>{records.close();state.close();}};
}

const observed='2026-12-03T10:00:00.000Z';
const catalogTopic=(windowDays)=>({platform:'hongguo',origin:'live',population:'collected',board:'综合热播榜',windowDays,
 metric:{key:'heat',label:'热度'},catalogCount:51,catalogHeatSampleCount:2,untagged:3,latestCatalogObservationAt:observed,
 boardUpdatedAt:observed,generatedAt:observed,days:['2026-12-01','2026-12-03'],themes:[{id:'urban',label:'合成都市',group:'setting',
 catalogCount:51,catalogHeatSampleCount:2,onBoardCount:1,heatSampleCount:1,heat:100,change:null,since:null,
 series:[{date:'2026-12-01',onBoardCount:1,heatSampleCount:1,heat:90},{date:'2026-12-03',onBoardCount:1,heatSampleCount:1,heat:100}]}]});
const catalogWork=id=>({id:`hongguo:${id}`,sourceId:id,title:'合成同名',firstCollectedAt:observed,observedAt:observed,
 catalogHeat:34,catalogHeatObservedAt:observed,catalogHeatSourceBoard:null,inBoard:false,rank:null,heat:null,heatObservedAt:null});

test('catalog route keeps old links, pages, windows and other platforms separate',async()=>{
 const calls=[];
 const data={catalogThemes:async(viewer,query)=>{calls.push(['catalog',viewer.session,query.windowDays]);return catalogTopic(query.windowDays);},
  catalogThemeWorks:async(viewer,query)=>{calls.push(['works',viewer.session,query.topicId,query.page]);return {topicId:query.topicId,total:query.topicId==='unclassified'?3:51,page:query.page,limit:50,boardUpdatedAt:observed,
   items:query.page===1?[catalogWork('1'),catalogWork('2')]:[catalogWork('3')]};},
  themes:async(viewer,query)=>{calls.push(['legacy',viewer.session,query.platform,query.windowDays]);return {platform:query.platform,board:'合成旧榜',
   origin:'live',windowDays:query.windowDays,days:['2026-12-03'],metric:{key:'heat',label:'热度'},works:1,untagged:0,updatedAt:observed,generatedAt:observed,
   themes:[{id:'old',label:'合成旧题材',count:1,heat:10,change:null,since:null,series:[{date:'2026-12-03',heat:10,count:1}],works:[]}]};}};
 const app=await serve({data});
 try{
  addVersion(app.state,{scriptKey:'folder:synthetic',meta:{title:'合成同名',workId:'hongguo:1',status:'final',kind:'transcribe'},
   episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'});
  const response=await app.get('c','/console/data?view=topics&platform=hongguo&basis=all&open=urban');
  assert.equal(response.status,200);const html=await response.text();
  assert.deepEqual(calls.slice(0,3),[['catalog','c',8],['legacy','c','hongguo',8],['works','c','urban',1]]);
  assert.match(html,/本站红果全部收录 51 部/);assert.match(html,/综合热播榜样本/);assert.match(html,/aria-expanded="true">合成都市/);
  assert.match(html,/topicPage=2/);assert.equal((html.match(/合成同名/g)??[]).length,2);
  assert.match(html,/有剧本/);assert.match(html,/剧本待核/,'same title alone does not make the other work our script');
  const second=await (await app.get('c','/console/data?view=topics&platform=hongguo&basis=all&open=urban&topicPage=2&win=30&sort=count')).text();
  assert.ok(calls.some(call=>call[0]==='catalog'&&call[2]===31));
  assert.ok(calls.some(call=>call[0]==='works'&&call[3]===2));assert.match(second,/30 天走势/);assert.match(second,/第 2 \/ 2 页/);
  const unknown=await (await app.get('c','/console/data?view=topics&platform=hongguo&open=unclassified')).text();
  assert.ok(calls.some(call=>call[0]==='works'&&call[2]==='unclassified'));assert.match(unknown,/未分类 3 部/);assert.match(unknown,/合成同名/);
  const other=await (await app.get('c','/console/data?view=topics&platform=douyin')).text();
  assert.ok(calls.some(call=>call[0]==='legacy'&&call[2]==='douyin'));assert.match(other,/合成旧榜 · 热度是每部剧的热度加总/);
  assert.doesNotMatch(other,/本站红果全部收录/);
 }finally{await app.close();}
});

test('Hongguo topic links preserve the complete 120-character ID',async()=>{
 const id='a'.repeat(120),calls=[];
 const data={catalogThemes:async()=>({...catalogTopic(8),themes:[{...catalogTopic(8).themes[0],id}]}),
  catalogThemeWorks:async(_viewer,query)=>{calls.push(query.topicId);return {topicId:id,total:0,page:1,limit:50,boardUpdatedAt:observed,items:[]};}};
 const app=await serve({data});
 try{
  const response=await app.get('c',`/console/data?view=topics&platform=hongguo&open=${id}`);
  assert.equal(response.status,200);assert.deepEqual(calls,[id]);
 }finally{await app.close();}
});

test('old or forbidden catalog interface never relabels the legacy board as the whole catalog',async()=>{
 let legacy=0;
 const old={catalogThemes:async()=>null,themes:async()=>{legacy++;return {board:'合成旧榜',updatedAt:observed,themes:[{id:'urban',label:'合成旧榜题材',count:1,heat:10,change:null,since:null}]};}};
 const app=await serve({data:old});
 try{
  const response=await app.get('c','/console/data?view=topics&platform=hongguo&basis=all&open=urban');
  assert.equal(response.status,200);const html=await response.text();assert.match(html,/红果全部收录的题材数据暂不可用/);
  assert.doesNotMatch(html,/综合热播榜 · 热度是/);assert.equal(legacy,1);assert.match(html,/原榜 合成旧榜/);assert.doesNotMatch(html,/本站红果全部收录 \d/);
 }finally{await app.close();}
 const denied=await serve({data:{catalogThemes:async()=>{throw new SourceError('forbidden',403);}}});
 try{
  const response=await denied.get('c','/console/data?view=topics&platform=hongguo');
  assert.notEqual(response.status,200);assert.doesNotMatch(await response.text(),/本站红果全部收录 \d/);
 }finally{await denied.close();}
});

test('topic page reads ADX summaries once, opens only the selected details and keeps identities separate',async()=>{
 const calls=[],summary=JSON.parse(readFileSync(new URL('./test/adx-themes-summary.synthetic.json',import.meta.url),'utf8'));
 const sample=JSON.parse(readFileSync(new URL('./test/adx-themes-works.synthetic.json',import.meta.url),'utf8'));
 summary.themes[0].directionHits=[{direction:'年代文',evidenceTag:'八零年代',distinctWorks:1}];
 const data={catalogThemes:async(viewer,query)=>{calls.push(['red',viewer.account,query.windowDays]);return catalogTopic(query.windowDays);},
  catalogThemeWorks:async(viewer,query)=>{calls.push(['red-works',viewer.account,query.topicId]);return {topicId:query.topicId,total:51,page:1,limit:50,boardUpdatedAt:observed,items:[]};},
  adxThemes:async(viewer,query)=>{calls.push(['adx',viewer.account,query]);return {...structuredClone(summary),page:query.page,limit:query.limit};},
  adxThemeWorks:async(viewer,query)=>{calls.push(['adx-works',viewer.account,query.topicId]);return {...structuredClone(sample),page:query.page,limit:query.limit};},
  fanqieTopicWorks:async(viewer,query)=>{calls.push(['books',viewer.account,query.topicId]);return {total:1,page:1,limit:20,items:[{title:'合成番茄书',evidence:'platform',bookId:'123'}]};}};
 const app=await serve({data});
 try{
  assert.equal((await app.get(null,'/console/data?view=topics&platform=hongguo')).status,401);assert.equal(calls.length,0);
  let response=await app.get('c','/console/data?view=topics&platform=hongguo');assert.equal(response.status,200);
  let html=await response.text();assert.match(html,/合成都市/);assert.match(html,/家庭伦理/);assert.match(html,/仅 ADX 有线索/);
  assert(calls.some(call=>call[0]==='adx'&&call[1]==='u3'&&call[2].windowDays===7));
  assert(!calls.some(call=>['red-works','adx-works','books'].includes(call[0])));
  calls.length=0;response=await app.get('c','/console/data?view=topics&platform=hongguo&open=family');html=await response.text();
  assert.equal(response.status,200);assert.match(html,/ADX 上榜作品/);assert.match(html,/合成示例甲/);assert.match(html,/合成番茄书/);
  assert.match(html,/同剧原标签示例 八零年代/);assert.match(html,/不代表改编或授权/);
  assert(!calls.some(call=>call[0]==='red-works'));assert.deepEqual(calls.filter(call=>['adx-works','books'].includes(call[0])).map(call=>call[2]),['family','family']);
  calls.length=0;html=await (await app.get('c','/console/data?view=topics&platform=hongguo&open=urban')).text();
  assert.match(html,/本窗口未找到这个题材的明确 ADX/);assert(calls.some(call=>call[0]==='red-works'&&call[2]==='urban'));
  assert(!calls.some(call=>call[0]==='adx-works'));assert(calls.some(call=>call[0]==='books'&&call[2]==='urban'));
  calls.length=0;html=await (await app.get('c','/console/data?view=topics&platform=hongguo&direction=hit')).text();
  assert.doesNotMatch(html,/合成都市/);assert.match(html,/家庭伦理/);assert.match(html,/不等于不适合/);
  assert(calls.some(call=>call[0]==='adx'&&call[2].direction==='hit'));
  response=await app.get('c','/console/data?view=topics&platform=hongguo&endDate=2026-02-30');assert.equal(response.status,400);
 }finally{await app.close();}
});

test('a failed ADX read leaves the red-fruit topic page and its direction fallback available',async()=>{
 const data={catalogThemes:async(_viewer,query)=>catalogTopic(query.windowDays),adxThemes:async()=>{throw new SourceError('unreachable');}};
 const app=await serve({data});
 try{
  const response=await app.get('c','/console/data?view=topics&platform=hongguo&direction=hit');
  assert.equal(response.status,200);const html=await response.text();assert.match(html,/合成都市/);assert.match(html,/ADX 题材暂不可用/);assert.match(html,/<p class="notice" role="status">ADX 方向筛选暂未生效，题材保持全部显示。<\/p>/);
 }finally{await app.close();}
});

test('a later ADX or Fanqie denial cannot reuse the earlier topic page results',async()=>{
 let denied=false;
 const summary=JSON.parse(readFileSync(new URL('./test/adx-themes-summary.synthetic.json',import.meta.url),'utf8'));
 const data={catalogThemes:async(_viewer,query)=>catalogTopic(query.windowDays),
  catalogThemeWorks:async()=>({topicId:'urban',total:0,page:1,limit:50,boardUpdatedAt:observed,items:[]}),
  adxThemes:async(_viewer,query)=>{if(denied)throw new SourceError('forbidden',403);return {...summary,page:query.page,limit:query.limit};},
  fanqieTopicWorks:async()=>{if(denied)throw new SourceError('forbidden',403);return {total:1,page:1,limit:20,items:[{title:'合成原先候选',evidence:'platform',bookId:'123'}]};}};
 const app=await serve({data});
 try{
  const path='/console/data?view=topics&platform=hongguo&open=urban';
  let response=await app.get('c',path),html=await response.text();
  assert.equal(response.status,200);assert.match(html,/合成原先候选/);assert.match(html,/ADX 2026-12-09 至 2026-12-15/);
  denied=true;response=await app.get('c',path);html=await response.text();
  assert.equal(response.status,200);assert.match(html,/ADX 题材暂不可用/);assert.match(html,/番茄候选暂不可用/);
  assert.doesNotMatch(html,/合成原先候选/);assert.match(html,/合成都市/);
 }finally{await app.close();}
});

test('an unmatched ADX original tag never triggers a cross-platform book lookup',async()=>{
 const id='adx-tag-'+'a'.repeat(64),calls=[];
 const summary=JSON.parse(readFileSync(new URL('./test/adx-themes-summary.synthetic.json',import.meta.url),'utf8'));
 const sample=JSON.parse(readFileSync(new URL('./test/adx-themes-works.synthetic.json',import.meta.url),'utf8'));
 summary.themes[0]={...summary.themes[0],id,kind:'source-tag',label:'合成原始标签'};
 const data={catalogThemes:async(_viewer,query)=>catalogTopic(query.windowDays),adxThemes:async(_viewer,query)=>({...summary,page:query.page,limit:query.limit}),
  adxThemeWorks:async(_viewer,query)=>({...sample,topic:{id,kind:'source-tag',label:'合成原始标签',group:'source-tag'},page:query.page,limit:query.limit}),
  fanqieTopicWorks:async()=>{calls.push('must-not-call');return null;}};
 const app=await serve({data});
 try{const response=await app.get('c',`/console/data?view=topics&platform=hongguo&open=${id}`);const html=await response.text();
  assert.equal(response.status,200);assert.match(html,/不能据此关联番茄题材/);assert.deepEqual(calls,[]);
 }finally{await app.close();}
});


test('「我们」 on the Hongguo topic page counts finished scripts among the board works as the board page does, and says 待核 only when it cannot',async()=>{
 const catalog=windowDays=>{const value=catalogTopic(windowDays),urban=value.themes[0];
  return {...value,themes:[urban,{...urban,id:'family',label:'合成家庭',catalogCount:7,catalogHeatSampleCount:0,onBoardCount:null,heatSampleCount:null,heat:null,series:[]}]};};
 let mode='works';
 const shared={board:'综合热播榜',updatedAt:observed,themes:[{id:'urban',label:'合成都市',heat:900,change:null,since:null,count:3,
  works:[{id:'hongguo:1',title:'盛夏',rank:1},{id:'hongguo:2',title:'还在写',rank:2},{id:'hongguo:3',title:'没有剧本',rank:3}]}]};
 const frozen=JSON.stringify(shared);
 const data={catalogThemes:async(_viewer,query)=>catalog(query.windowDays),
  themes:async()=>{if(mode==='denied')throw new SourceError('forbidden',403);
   return mode==='works'?shared:{...shared,themes:shared.themes.map(({works,...topic})=>topic)};}};
 const app=await serve({data});
 const ours=(html,label)=>{const row=html.match(new RegExp(`aria-expanded="false">${label}</a></b></span>[^]*?</div>\n`));assert.ok(row,label);return row[0].match(/(<span[^>]*>[^<]*<\/span>)<\/div>\n$/)[1];};
 try{
  addVersion(app.state,{scriptKey:'folder:盛夏',meta:{title:'盛夏',workId:'hongguo:1',status:'final',kind:'transcribe'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'});
  addVersion(app.state,{scriptKey:'folder:还在写',meta:{title:'还在写',workId:'hongguo:2',status:'writing',kind:'transcribe'},episodes:[{order:1,title:'',content:'x'}],submittedAt:1,source:'folder'});
  let html=await (await app.get('c','/console/data?view=topics&platform=hongguo')).text();
  assert.equal(ours(html,'合成都市'),'<span>1 部</span>','only the finished script on the board counts');
  assert.equal(ours(html,'合成家庭'),'<span class="note">—</span>','no board works in the window: none of ours, as the board page shows it');
  assert.equal(JSON.stringify(shared),frozen,'the cached station answer is never changed');
  mode='bare';html=await (await app.get('c','/console/data?view=topics&platform=hongguo')).text();
  assert.equal(ours(html,'合成都市'),'<span class="note">待核</span>','a board answer without works cannot be counted');
  mode='denied';html=await (await app.get('c','/console/data?view=topics&platform=hongguo')).text();
  assert.equal(ours(html,'合成都市'),'<span class="note">待核</span>');assert.equal(ours(html,'合成家庭'),'<span class="note">待核</span>');
 }finally{await app.close();}
});

test('the original board trend is read freshly and each point opens its topic with separate navigation',async()=>{
 let denied=false;const seen=[];
 const data={catalogThemes:async(_viewer,query)=>catalogTopic(query.windowDays),
  catalogThemeWorks:async()=>({topicId:'urban',total:0,page:1,limit:50,boardUpdatedAt:observed,items:[]}),
  themes:async(viewer,query)=>{seen.push({viewer,query});if(denied)throw new SourceError('forbidden',403);return {board:'合成旧榜',updatedAt:observed,themes:[
   {id:'urban',label:'合成原榜都市',heat:900,change:0.4,since:'2026-11-26',count:2},
   {id:'unknown',label:'合成原榜待补',heat:80,change:null,since:null,count:1},
  ]};}};
 const app=await serve({data});
 try{
  let response=await app.get('c','/console/data?view=topics&platform=hongguo'),html=await response.text();
  assert.equal(response.status,200);assert.match(html,/原榜 合成旧榜/);assert.match(html,/合成原榜都市：在榜 2 部，热度 900/);
  assert.match(html,/<a[^>]*href="\/console\/tasks"[^>]*>[^]*?任务表<\/a>/);assert.match(html,/<a[^>]*href="\/console\/projects"[^>]*>[^]*?项目<\/a>/);
  assert.doesNotMatch(html,/任务项目/);assert.equal(seen[0].viewer.account,'u3');assert.equal(seen[0].query.fresh,true);
  const href=html.match(/<a href="([^"]+)" aria-label="合成原榜都市：/)[1].replaceAll('&amp;','&');
  response=await app.get('c',href);html=await response.text();assert.equal(response.status,200);assert.match(html,/合成都市/);assert.match(html,/aria-expanded="true"/);
  denied=true;html=await (await app.get('c','/console/data?view=topics&platform=hongguo')).text();
  assert.doesNotMatch(html,/合成原榜都市/);assert.match(html,/合成都市/);
 }finally{await app.close();}
});
