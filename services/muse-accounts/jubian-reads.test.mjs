import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {ConnectorUpstreamError} from './connector-upstreams.mjs';
import {JUBIAN_POST_READ_PATHS,JUBIAN_READ_PATHS,createJubianReads,isJubianPostReadPath,isJubianReadPath} from './jubian-reads.mjs';

const BASE='https://jubian.example/prod-api',TOKEN='tok-jubian';

// A fake 剧变 that records every request and answers from `routes` (path without base → body); unknown paths answer 404.
function fake(routes={},{status=200}={}){
 const sent=[];
 const fetch=async(url,init)=>{
  sent.push({url:String(url),method:init?.method,redirect:init?.redirect,authorization:init?.headers?.authorization??null,body:init?.body});
  const path=String(url).startsWith(BASE)?String(url).slice(BASE.length):String(url);
  const answer=routes[path.split('?')[0]]??routes[path];
  if(answer===undefined)return new Response('{}',{status:404});
  if(answer instanceof Uint8Array)return new Response(answer,{status:200});
  return new Response(JSON.stringify(typeof answer==='function'?answer(path):answer),{status,headers:{'content-type':'application/json'}});
 };
 return {fetch,sent};
}
const reads=(routes,options={})=>{const upstream=fake(routes,options);return {upstream,reads:createJubianReads({base:BASE,minIntervalMs:0,fetch:upstream.fetch,...options})};};

test('only fixed GET read paths are allowed; every write and sign-out path is refused', ()=>{
 for(const path of ['/getInfo','/quota/account/listUser?userId=7&pageNum=1&pageSize=10','/quota/account/userAvailable?userId=7',
  '/aigc/script/list?pageNum=1&pageSize=100','/aigc/episode/list?scriptId=9&pageNum=1&pageSize=100','/aigc/storyboard/list?scriptId=9&pageNum=2&pageSize=100',
  '/admin/aigc/video/task/list?scriptId=9&pageNum=1&pageSize=20','/script/center/pool/list?pageNum=1&pageSize=50',
  '/script/center/pool/detail/12','/script/center/pool/manuscriptFile/12','/aigc/asset/list?scriptId=9&assetType=4&isParent=1&pageNum=1&pageSize=100',
  '/model/charge/getSelectList?taskType=2'])assert.equal(isJubianReadPath(path),true,path);
 for(const path of [
  // Money, quota settings, sign-in and sign-out.
  '/quota/account/transfer?fromUserId=1&toUserId=2&amount=1&description=x','/quota/account/transfer','/quota/user','/quota/company','/quota/deptUser/updateQuotaStatus',
  '/quota/main/dept/addOrUpdateQuotaMainDept','/logout','/login','/register',
  // Generation, edits and deletes the desktop tools know.
  '/aigc/storyboard','/aigc/storyboard/9','/aigc/storyboard/hdConversion','/aigc/storyboard/subtitleEraser','/aigc/asset','/aigc/asset/removeAsset/1?scriptId=2&isParent=1',
  '/aigc/material/confirm/1','/aigc/material/move','/aigc/script','/aigc/share/batchAddShare','/admin/aigc/video/task/retry/5','/script/center/pool/startProduce',
  '/script/center/pool/produceUpload','/script/center/pool/editorUpload',
  // Reads outside the list, and allowed reads with anything added or changed.
  '/system/user/getSelectUserList?dataType=3','/quota/account/listUser?pageNum=1&pageSize=10','/quota/account/listUser?userId=7&pageNum=1&pageSize=10&x=1',
  '/aigc/script/list?pageNum=1&pageSize=100&scriptId=1','/aigc/script/list','/getInfo?x=1','/getInfo/','/script/center/pool/detail/0','/script/center/pool/detail/1/../2',
  '/aigc/storyboard/list?scriptId=-1&pageNum=1&pageSize=1','/aigc/storyboard/list?scriptId=9&pageNum=1&pageSize=1#x','//evil.example/getInfo','getInfo','',
  // Asset lists only as the sync asks: one kind of 1–4, parent assets, in this parameter order.
  '/aigc/asset/list?scriptId=9&pageNum=1&pageSize=100','/aigc/asset/list?scriptId=9&assetType=5&isParent=1&pageNum=1&pageSize=100',
  '/aigc/asset/list?scriptId=9&isParent=1&assetType=1&pageNum=1&pageSize=100','/aigc/asset/list?scriptId=9&assetType=1&isParent=0&pageNum=1&pageSize=100',
  // The model catalogue for images only.
  '/model/charge/getSelectList?taskType=1','/model/charge/getSelectList','/model/charge/getSelectList?taskType=2&x=1',
 ])assert.equal(isJubianReadPath(path),false,path);
 assert.equal(Object.isFrozen(JUBIAN_READ_PATHS),true);
});

test('the module sends GET, and POST only for the one child-results read: no other method is written anywhere in its source', async()=>{
 const source=await readFile(new URL('./jubian-reads.mjs',import.meta.url),'utf8');
 assert.deepEqual([...source.matchAll(/method:\s*'([A-Z]+)'/g)].map(match=>match[1]),['GET']);
 assert.deepEqual([...source.matchAll(/'(POST|PUT|DELETE|PATCH)'/g)].map(match=>match[1]),['POST'],'one POST literal, in the transport');
 assert.doesNotMatch(source,/\b(PUT|DELETE|PATCH)\b/);
 assert.deepEqual([...source.matchAll(/POST_READ_BODY\.test|JSON\.stringify\(\{aigcVideoTaskId/g)].map(match=>match[0]),['POST_READ_BODY.test','JSON.stringify({aigcVideoTaskId'],'the body is made from a task id and checked in the transport');
});

test('the one POST read admits a single path with page parameters only; no GET path and no transfer path rides on it', ()=>{
 assert.equal(isJubianPostReadPath('/admin/aigc/video/task/sub/list?pageNum=1&pageSize=20'),true);
 assert.equal(Object.isFrozen(JUBIAN_POST_READ_PATHS),true);
 assert.equal(JUBIAN_POST_READ_PATHS.length,1);
 for(const path of [
  '/admin/aigc/video/task/sub/list','/admin/aigc/video/task/sub/list?','/admin/aigc/video/task/sub/list?pageNum=1','/admin/aigc/video/task/sub/list?pageSize=20&pageNum=1',
  '/admin/aigc/video/task/sub/list?pageNum=1&pageSize=20&orderBy=desc','/admin/aigc/video/task/sub/list?pageNum=1&pageSize=20&amount=5&toUserId=2',
  '/admin/aigc/video/task/sub/list?pageNum=0&pageSize=20','/admin/aigc/video/task/sub/list?pageNum=1&pageSize=20#x','/admin/aigc/video/task/sub/list/9?pageNum=1&pageSize=20',
  '/admin/aigc/video/task/sub/listing?pageNum=1&pageSize=20','//evil.example/admin/aigc/video/task/sub/list?pageNum=1&pageSize=20',
  // Every GET read, and the money, generation and sign-out paths, stay out of the POST list.
  '/getInfo','/admin/aigc/video/task/list?scriptId=9&pageNum=1&pageSize=20','/quota/account/transfer?pageNum=1&pageSize=1','/quota/account/transfer','/aigc/storyboard/hdConversion',
  '/admin/aigc/video/task/retry/5','/logout','',null,undefined,5,
 ])assert.equal(isJubianPostReadPath(path),false,String(path));
 // And the child-results path is not a GET read either: the GET list has no entry for it.
 assert.equal(isJubianReadPath('/admin/aigc/video/task/sub/list?pageNum=1&pageSize=20'),false);
 for(const path of JUBIAN_READ_PATHS)assert.equal(JUBIAN_POST_READ_PATHS.some(pattern=>pattern.test(path.source)),false);
});

test('the child-results read sends one fixed POST body made from the task id; a caller cannot add to it, and bad ids or pages never leave', async()=>{
 const {upstream,reads:r}=reads({'/admin/aigc/video/task/sub/list':{code:200,total:3,rows:[
  {aigcVideoTaskId:51,storyboardId:'41',modelId:'doubao-seedance-2-5-260628',resolution:'720p',duration:5,genNum:1,taskStatus:'succeeded',videoMaterials:[{videoUrl:'https://tos.example/secret.mp4'}]},
  {aigcVideoTaskId:'51',storyboardId:0,modelId:'',resolution:' ',duration:'4.5',genNum:'x',taskStatus:null},
  {aigcVideoTaskId:52,modelId:'another task'}]}});
 const page=(await r.subtasks(TOKEN,51,1,20,{body:'{"fromUserId":1,"toUserId":2,"amount":5}',method:'PUT'})).value;
 assert.deepEqual(page,{total:3,rows:[
  {task_id:51,storyboard_id:41,status:'succeeded',model:'doubao-seedance-2-5-260628',resolution:'720p',duration:5,gen_num:1},
  {task_id:51,storyboard_id:null,status:null,model:null,resolution:null,duration:4.5,gen_num:null}]},'a row of another task is dropped and the video address is not kept');
 assert.equal(upstream.sent.length,1);
 const [request]=upstream.sent;
 assert.equal(request.method,'POST');
 assert.equal(request.url,BASE+'/admin/aigc/video/task/sub/list?pageNum=1&pageSize=20');
 assert.equal(request.body,'{"aigcVideoTaskId":51}','the body is the one made here, whatever the caller passed');
 assert.equal(request.authorization,'Bearer '+TOKEN);
 assert.equal(request.redirect,'manual');
 for(const bad of [0,-1,1.5,'51',NaN,Infinity,2**60,null,undefined,{}])await assert.rejects(r.subtasks(TOKEN,bad,1,20),/bad 剧变 id/,String(bad));
 for(const [number,size] of [[0,20],[1,0],[1,101],[1.5,20],['1',20]])await assert.rejects(r.subtasks(TOKEN,51,number,size),/bad page/,`${number},${size}`);
 await assert.rejects(r.subtasks('',51,1,20),error=>error instanceof ConnectorUpstreamError&&error.kind==='unauthorized');
 assert.equal(upstream.sent.length,1,'nothing else was sent');
});

test('the child-results read maps 剧变 refusals like the GET reads do', async()=>{
 for(const [routes,options,kind] of [[{},{},'not_found'],[{'/admin/aigc/video/task/sub/list':{code:200,rows:[]}},{status:500},'failed']]){
  const {reads:r}=reads(routes,options);
  await assert.rejects(r.subtasks(TOKEN,51,1,20),error=>error instanceof ConnectorUpstreamError&&error.kind===kind);
 }
 const {reads:expired}=reads({'/admin/aigc/video/task/sub/list':{code:401,msg:'认证失败'}});
 await assert.rejects(expired.subtasks(TOKEN,51,1,20),error=>error instanceof ConnectorUpstreamError&&error.kind==='unauthorized');
});

test('every reader sends only allowed GETs with the token, and a file download sends no token', async()=>{
 const {upstream,reads:r}=reads({
  '/getInfo':{code:200,user:{userId:7,userName:'u7',nickName:'七',dept:{deptName:'曾佳好组'}}},
  '/quota/account/listUser':{code:200,total:1,rows:[{userId:7,totalAmount:'1000',remainingAmount:'300.5',withholdAmount:20,companyName:'公司'}]},
  '/aigc/script/list':{code:200,total:1,rows:[{id:9,scriptName:'误入婚房',manuscriptName:'误入婚房稿',episodeCount:60,userId:7,createBy:'u7',createTime:'2026-11-28 10:00:00',updateTime:'2026-11-29 09:30:00'}]},
  '/aigc/episode/list':{code:200,total:1,rows:[{id:31,episodeCount:1,episodeName:'第1集'}]},
  '/aigc/storyboard/list':{code:200,total:2,rows:[{id:41,scriptId:9,episodeId:31,storyboardName:'EP1-P1',sortOrder:0},{id:42,scriptId:8,episodeId:31,storyboardName:'other project'}]},
  '/admin/aigc/video/task/list':{code:200,total:1,rows:[{id:51,taskName:'镜头1',taskStatus:'succeeded',realCost:'3.2',createTime:'2026-11-29 09:00:00'}]},
  '/aigc/asset/list':{code:200,total:5,rows:[{id:61,scriptId:9,assetType:1,assetName:'林\u0007晚',hsAssetStatus:'Active',assetUrl:'https://tos.example/p.png',isLocal:1,createTime:'2026-11-28 09:00:00'},
   {id:62,scriptId:9,assetName:'阿明',hsAssetId:'hs-62'},{id:63,scriptId:9,assetName:'房间',failReason:'违规'},{id:64,scriptId:9,assetName:'空'},{id:65,scriptId:8,assetName:'other project'}]},
  '/script/center/pool/list':{code:200,total:1,rows:[{id:12,scriptName:'误入婚房稿',episodeCount:60,status:'producing'}]},
  '/script/center/pool/detail/12':{code:200,data:{manuscript:{id:12,scriptName:'误入婚房稿',episodeCount:60}}},
  '/script/center/pool/manuscriptFile/12':{code:200,data:{manuscriptFileName:'稿.docx',manuscriptFileUrl:'https://tos.example/a.docx?sig=1'}},
  'https://tos.example/a.docx?sig=1':new TextEncoder().encode('第1集\n正文'),
 });
 assert.deepEqual((await r.me(TOKEN)).value,{user_id:7,user_name:'u7',nick_name:'七',dept:'曾佳好组'});
 assert.deepEqual((await r.balance(TOKEN,7)).value,{source:'listUser',total:1000,remaining:300.5,withheld:20,available:280.5,company:'公司',main_dept:null,second_dept:null});
 const projects=(await r.projects(TOKEN,1,100)).value;
 assert.equal(projects.total,1);
 assert.deepEqual(projects.rows[0],{script_id:9,name:'误入婚房',manuscript_name:'误入婚房稿',manuscript_id:null,episode_count:60,creator_id:7,creator_name:'u7',
  created_at:Date.UTC(2026,10,28,2,0,0),updated_at:Date.UTC(2026,10,29,1,30,0)});
 assert.equal((await r.episodes(TOKEN,9,1,100)).value.rows[0].episode_id,31);
 // A storyboard row of another project is dropped.
 assert.deepEqual((await r.storyboards(TOKEN,9,1,100)).value.rows.map(row=>row.storyboard_id),[41]);
 assert.equal((await r.tasks(TOKEN,9,1,20)).value.rows[0].real_cost,3.2);
 // Status as the desktop reads it; no preview address, failure text or hosting id; a row of another project is dropped.
 assert.deepEqual((await r.assets(TOKEN,9,1,1,100)).value,{total:5,rows:[
  {asset_id:61,asset_type:1,name:'林 晚',status:'Active',failed:false,is_local:true,created_at:Date.UTC(2026,10,28,1,0,0)},
  {asset_id:62,asset_type:1,name:'阿明',status:'Processing',failed:false,is_local:false,created_at:null},
  {asset_id:63,asset_type:1,name:'房间',status:'Failed',failed:true,is_local:false,created_at:null},
  {asset_id:64,asset_type:1,name:'空',status:null,failed:false,is_local:false,created_at:null}]});
 await assert.rejects(r.assets(TOKEN,9,5,1,100),/bad 剧变 asset type/);
 assert.equal((await r.manuscripts(TOKEN,1,50)).value.rows[0].manuscript_id,12);
 assert.equal((await r.manuscript(TOKEN,12)).value.name,'误入婚房稿');
 const file=(await r.manuscriptFile(TOKEN,12)).value;
 assert.equal(file.url,'https://tos.example/a.docx?sig=1');
 assert.equal((await r.download(file.url)).value.toString('utf8'),'第1集\n正文');
 for(const request of upstream.sent){
  assert.equal(request.method,'GET');
  assert.equal(request.body,undefined);
  if(request.url.startsWith(BASE)){
   assert.equal(isJubianReadPath(request.url.slice(BASE.length)),true,request.url);
   assert.equal(request.authorization,'Bearer '+TOKEN);
   assert.equal(request.redirect,'manual');
  }else{
   assert.equal(request.authorization,null,'a file download never carries the token');
   assert.equal(request.redirect,'error');
  }
 }
});

test('a download to 剧变 itself, plain http or credentials in the address is refused before sending', async()=>{
 const {upstream,reads:r}=reads({});
 for(const url of [BASE+'/getInfo','https://jubian.example/other','http://tos.example/a.docx','https://user:pass@tos.example/a','not a url']){
  await assert.rejects(r.download(url),ConnectorUpstreamError);
 }
 assert.equal(upstream.sent.length,0);
});

test('bad ids, pages and tokens never reach 剧变', async()=>{
 const {upstream,reads:r}=reads({});
 await assert.rejects(r.tasks(TOKEN,0,1,20));
 await assert.rejects(r.tasks(TOKEN,9,1,101));
 await assert.rejects(r.storyboards(TOKEN,9.5,1,1));
 await assert.rejects(r.me('a b'),error=>error.kind==='unauthorized');
 assert.equal(upstream.sent.length,0);
});

test('RuoYi refusals: code 401 is unauthorized, code 403 keeps its code, HTTP 401 is unauthorized', async()=>{
 await assert.rejects(reads({'/getInfo':{code:401,msg:'认证失败'}}).reads.me(TOKEN),error=>error.kind==='unauthorized');
 await assert.rejects(reads({'/getInfo':{code:403,msg:'没有权限'}}).reads.me(TOKEN),error=>error.kind==='failed'&&error.code===403);
 await assert.rejects(reads({'/getInfo':{code:200}},{status:401}).reads.me(TOKEN),error=>error.kind==='unauthorized');
});

test('a balance row refused for permission falls back to the single available amount', async()=>{
 const {upstream,reads:r}=reads({'/quota/account/listUser':{code:403,msg:'没有权限'},'/quota/account/userAvailable':{code:200,data:'88.25'}});
 assert.deepEqual((await r.balance(TOKEN,7)).value,{source:'userAvailable',total:null,remaining:null,withheld:null,available:88.25,company:null,main_dept:null,second_dept:null});
 assert.equal(upstream.sent.length,2);
 // A lapsed token stops at the first read.
 const lapsed=reads({'/quota/account/listUser':{code:401}});
 await assert.rejects(lapsed.reads.balance(TOKEN,7),error=>error.kind==='unauthorized');
 assert.equal(lapsed.upstream.sent.length,1);
});

test('requests of every caller go one at a time, spaced by the interval', async()=>{
 let clock=0;const starts=[];
 const fetch=async()=>{starts.push(clock);await new Promise(resolve=>setTimeout(resolve,5));return new Response(JSON.stringify({code:200,user:{userId:1}}),{status:200});};
 const r=createJubianReads({base:BASE,minIntervalMs:1000,fetch,now:()=>clock,sleep:async ms=>{clock+=ms;}});
 await Promise.all([r.me('a'),r.me('b'),r.me('c')]);
 assert.deepEqual(starts,[0,1000,2000]);
 // A failed request does not stop the queue.
 const failing=createJubianReads({base:BASE,minIntervalMs:0,fetch:async()=>{throw Error('down');}});
 await assert.rejects(failing.me('a'));
 await assert.rejects(failing.me('b'));
});

test('a reply over the byte cap is refused', async()=>{
 const big={code:200,user:{userId:1,nickName:'x'.repeat(2000)}};
 await assert.rejects(reads({'/getInfo':big},{maxBytes:100}).reads.me(TOKEN),error=>error.kind==='failed');
});

test('the base must be https', ()=>{
 assert.throws(()=>createJubianReads({base:'http://web.jubianai.net/prod-api'}));
 assert.throws(()=>createJubianReads({base:'https://web.jubianai.net/prod-api/'}));
});
