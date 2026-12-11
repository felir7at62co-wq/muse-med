/** Original project assets follow project visibility and keep every available image in each generation. */
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {openExport} from '../export.mjs';
import {generationsSchema} from '../generations.mjs';
import {projectAssetRecords} from '../projects.mjs';
import {createConsole,STATE_SCHEMAS} from '../server.mjs';
import {formToken} from '../forms.mjs';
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

test('project images stay out of the asset library until somebody picks them in', async t => {
 const db=openExport(':memory:'),state=openState(':memory:',{schemas:STATE_SCHEMAS});
 let server;
 t.after(async()=>{
  try{if(server?.listening)await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
  finally{state.close();db.close();}
 });
 generationsSchema(db);
 db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run('generations.exported_at','1');
 db.prepare(`INSERT INTO generations(id,account_id,kind,provider,model,status,project,purpose,started_at,updated_at,outputs_json)
  VALUES('mine','reader','image','test','test','done','可见项目','asset',1,1,?)`).run(JSON.stringify([{ref:'go_'+'2'.repeat(24)+'_1'}]));
 const account={id:'reader',name:'Reader'},calls=[];
 const app=createConsole({
  config:{basePath:'/console',loginPath:'/account',roles:{owner:'owner',admins:[]}},
  gateway:{viewer:async cookie=>cookie==='fixture=member'?{state:'signed-in',session:'reader-session',account}:{state:'anonymous'}},
  org:{current:()=>({members:[account],organization:{departments:[]}})},records:()=>db,state,secret:formSecret(state),
  prices:{cost:()=>null},segments:{version:'fixture',undecided:'未定',segments:[]},
  sources:{media:{async sign(...args){calls.push(args);return new Map();}}},
 });
 server=createServer(app).listen(0,'127.0.0.1');
 await once(server,'listening');
 const url='http://127.0.0.1:'+server.address().port+'/console/assets';
 const reply=await fetch(url,{headers:{cookie:'fixture=member'},signal:AbortSignal.timeout(10_000)});
 assert.equal(reply.status,200);
 const html=await reply.text();
 assert.doesNotMatch(html,/data-asset-row=/u);
 assert.match(html,/资产库里还没有图/u);
 assert.equal(calls.length,0);
});

test('a person who opens a project picks its pictures into the library from the project page, once, and nobody picks from a project they cannot open', async t => {
 const db=openExport(':memory:'),state=openState(':memory:',{schemas:STATE_SCHEMAS});
 let server;
 t.after(async()=>{
  try{if(server?.listening)await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
  finally{state.close();db.close();}
 });
 generationsSchema(db);
 db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run('generations.exported_at','1');
 const ref=index=>'go_'+'4'.repeat(24)+'_'+index;
 db.prepare(`INSERT INTO generations(id,account_id,kind,provider,model,status,project,purpose,started_at,updated_at,outputs_json)
  VALUES('mine','reader','image','test','test','done','可见项目','asset',1,1,?)`).run(JSON.stringify([{ref:ref(1)}]));
 db.prepare(`INSERT INTO generations(id,account_id,kind,provider,model,status,project,purpose,started_at,updated_at,outputs_json)
  VALUES('theirs','stranger','image','test','test','done','别人的项目','asset',1,1,?)`).run(JSON.stringify([{ref:ref(2)}]));
 const accounts={reader:{id:'reader',name:'Reader'},stranger:{id:'stranger',name:'Stranger'}},secret=formSecret(state);
 const app=createConsole({
  config:{basePath:'/console',loginPath:'/account',roles:{owner:'owner',admins:[]}},
  gateway:{viewer:async cookie=>accounts[cookie?.slice(8)]?{state:'signed-in',session:cookie.slice(8),account:accounts[cookie.slice(8)]}:{state:'anonymous'}},
  org:{current:()=>({members:Object.values(accounts),organization:{departments:[]}})},records:()=>db,state,secret,
  prices:{cost:()=>null},segments:{version:'fixture',undecided:'未定',segments:[]},
  sources:{media:{async sign(session,refs,size){return new Map(refs.map(item=>[item,{url:'https://media.example/'+size+'/'+item+'.png'}]));}}},
 });
 server=createServer(app).listen(0,'127.0.0.1');
 await once(server,'listening');
 const origin='http://127.0.0.1:'+server.address().port;
 const get=(path,as='reader')=>fetch(origin+'/console'+path,{headers:{cookie:'fixture='+as},redirect:'manual',signal:AbortSignal.timeout(10_000)});
 const post=(fields,as='reader')=>fetch(origin+'/console/assets/add',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(10_000),
  headers:{cookie:'fixture='+as,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({csrf:formToken(secret,as),...fields})});
 const project='/assets?p='+encodeURIComponent('可见项目');
 const page=await (await get(project)).text();
 assert.match(page,/action="\/console\/assets\/add"/u);
 assert.match(page,/name="refs" value="go_4{24}_1"/u);
 assert.match(page,/加入资产库/u);
 assert.match(page,/<select name="category"[^>]*><option value="">分类<\/option><option value="角色">/u,'the category is picked from the list');
 const fields={project:'可见项目',refs:ref(1),caption:'林小满',category:'角色',tags:'古风 主角',back:'/console'+project};
 assert.match(page,/<select name="category"[^>]* required>/u);
 assert.match(page,/<input type="text" name="tags"[^>]* required>/u);
 for(const missing of [{category:''},{tags:' '}]){
  const bare=await post({...fields,...missing});
  assert.equal(bare.headers.get('location'),'/console'+project+'&e=undescribed','nothing goes in without a category and a tag');
 }
 const picked=await post(fields);
 assert.equal(picked.status,303);
 assert.equal(picked.headers.get('location'),'/console'+project+'&did=added');
 assert.match(await (await get(project+'&did=added')).text(),/已加进资产库/u);
 assert.match(await (await get(project)).text(),/已在资产库里/u);
 assert.equal((await post(fields)).headers.get('location'),'/console'+project+'&did=same','the same picture is not put in twice');
 const library=await (await get('/assets','stranger')).text();
 assert.deepEqual([...library.matchAll(/<article[^>]* data-asset-row="([^"]+)"/gu)].map(match=>match[1]),['pick:'+ref(1)],'everyone signed in sees it');
 assert.match(library,/href="https:\/\/media\.example\/full\/go_4{24}_1\.png"/u);
 assert.match(library,/林小满/u);
 assert.match(library,/<span>古风<\/span><span>主角<\/span>/u);
 const refused=await post({...fields,project:'别人的项目',refs:ref(2)});
 assert.match(refused.headers.get('location'),/e=not_found$/u);
 assert.equal((await post({...fields,refs:ref(2)})).headers.get('location').endsWith('e=invalid'),true,'a picture of another project is not this project\'s');
});
