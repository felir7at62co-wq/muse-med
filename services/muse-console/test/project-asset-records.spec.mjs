/** Original project assets follow project visibility and keep every available image in each generation. */
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {openExport} from '../export.mjs';
import {generationsSchema} from '../generations.mjs';
import {projectAssetRecords} from '../projects.mjs';
import {createConsole,STATE_SCHEMAS} from '../server.mjs';
import {formSecret,openState} from '../state.mjs';

test('only completed asset images in accessible projects enter the library in source order', t => {
 const db=openExport(':memory:');
 t.after(()=>db.close());
 generationsSchema(db);
 const ref=index=>'go_'+'1'.repeat(24)+'_'+index;
 const scope={all:false,sees:new Set(['author'])},opens=({creator})=>creator==='author';
 const insert=db.prepare(`INSERT INTO generations(id,account_id,kind,provider,model,status,project,purpose,started_at,updated_at,prompt_preview,outputs_json)
  VALUES(?,?,?,'test','test',?,?,?,?,?,'人物设定',?)`);
 const add=(id,author,project,start,{kind='image',status='done',purpose='asset',outputs=[]}={})=>{
  insert.run(id,author,kind,status,project,purpose,start,start,JSON.stringify(outputs));
 };
 add('first','author','可打开',1,{purpose:'shot'});
 const visibleRefs=Array.from({length:7},(_,index)=>ref(index+1));
 add('visible','artist','可打开',5,{outputs:[...visibleRefs.map(id=>({ref:id})),{ref:ref(9),gone:true},{ref:ref(10),kind:'video'}]});
 add('second','author','可打开',2,{outputs:[{ref:ref(8)}]});
 add('other','colleague','不可打开',6,{outputs:[{ref:ref(11)}]});
 add('shot','author','可打开',7,{purpose:'shot',outputs:[{ref:ref(12)}]});
 add('failed','author','可打开',8,{status:'failed',outputs:[{ref:ref(13)}]});
 add('unassigned','author',null,9,{outputs:[{ref:ref(14)}]});
 assert.deepEqual(projectAssetRecords(db,{scope,opens}),[]);
 db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run('generations.exported_at','9');
 const records=projectAssetRecords(db,{scope,opens});
 assert.deepEqual(records,[
  {id:'project:visible',project:'可打开',text:'人物设定',refs:visibleRefs},
  {id:'project:second',project:'可打开',text:'人物设定',refs:[ref(8)]},
 ]);
 assert.deepEqual(projectAssetRecords(db,{scope,opens,offset:1,limit:1}),[records[1]]);
 assert.deepEqual(projectAssetRecords(db,{scope:{all:true,sees:null}}).map(record=>record.id),['project:other','project:visible','project:second']);
});

test('a signed-in member sees original project images alongside imported records only when the gateway signs the original', async t => {
 const db=openExport(':memory:'),state=openState(':memory:',{schemas:STATE_SCHEMAS});
 let server;
 t.after(async()=>{
  try{if(server?.listening)await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
  finally{state.close();db.close();}
 });
 generationsSchema(db);
 db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run('generations.exported_at','1');
 const insert=db.prepare(`INSERT INTO generations(id,account_id,kind,provider,model,status,project,purpose,started_at,updated_at,outputs_json)
  VALUES(?,?,'image','test','test','done',?,'asset',1,1,?)`);
 const ref=index=>'go_'+'2'.repeat(24)+'_'+index;
 insert.run('signed','reader','可见项目',JSON.stringify([{ref:ref(1)}]));
 insert.run('unsigned','reader','可见项目',JSON.stringify([{ref:ref(2)}]));
 insert.run('other','other-account','另组项目',JSON.stringify([{ref:ref(3)}]));
 const account={id:'reader',name:'Reader'},calls=[];
 const origin='https://console.example';
 const app=createConsole({
  config:{basePath:'/console',publicOrigin:origin,loginPath:'/account',roles:{owner:'owner',admins:[]}},
  gateway:{viewer:async cookie=>cookie==='fixture=member'?{state:'signed-in',session:'reader-session',account}:{state:'anonymous'}},
  org:{current:()=>({members:[account],organization:{departments:[]}})},records:()=>db,state,secret:formSecret(state),
  prices:{cost:()=>null},segments:{version:'fixture',undecided:'未定',segments:[]},
  sources:{
   assetLibrary:{rows:async()=>[{id:'imported',text:'飞书素材',tags:[],images:[],notes:[]}]},
   media:{async sign(session,refs,size,context){
    calls.push({session,refs,size,origin:context.origin});
    const links=new Map([[ref(1),{url:'https://media.example/'+size+'/portrait.png'}]]);
    if(size==='thumb')links.set(ref(2),{url:'https://media.example/thumb/unsigned.png'});
    return links;
   }},
  },
 });
 server=createServer(app).listen(0,'127.0.0.1');
 await once(server,'listening');
 const url='http://127.0.0.1:'+server.address().port+'/console/assets';
 assert.equal((await fetch(url,{signal:AbortSignal.timeout(10_000)})).status,401);
 assert.equal(calls.length,0);
 const reply=await fetch(url,{headers:{cookie:'fixture=member'},signal:AbortSignal.timeout(10_000)});
 assert.equal(reply.status,200);
 const html=await reply.text();
 assert.deepEqual([...html.matchAll(/<article[^>]* data-asset-row="([^"]+)"/gu)].map(match=>match[1]),['imported','project:signed']);
 assert.match(html,/<h2 id="asset-group-project">项目资产<\/h2>/u);
 assert.match(html,/<h1 data-asset-title>资产库<\/h1>/u);
 assert.match(html,/href="\/console\/assets\?p=%E5%8F%AF%E8%A7%81%E9%A1%B9%E7%9B%AE"/u);
 assert.match(html,/href="https:\/\/media\.example\/full\/portrait\.png"/u);
 assert.match(html,/src="https:\/\/media\.example\/thumb\/portrait\.png"/u);
 assert.doesNotMatch(html,/unsigned\.png|另组项目/u);
 assert.deepEqual(calls.map(call=>call.size).sort(),['full','thumb']);
 for(const call of calls){
  assert.equal(call.session,'reader-session');
  assert.equal(call.origin,origin);
  assert.deepEqual(call.refs,[ref(1),ref(2)]);
 }
});
