import test from 'node:test';
import assert from 'node:assert/strict';
import {createDataSource} from './sources.mjs';

const viewer=(account,role='member')=>({session:'synthetic-'+account,account,name:account,role});
const work=(sourceId,source,extra={})=>({id:'fanqie:'+sourceId,sourceId,platform:'fanqie',kind:'novel',origin:'live',title:'合成小说',
 sourceUrl:'https://fanqienovel.com/page/'+sourceId,observedAt:'2026-11-18T16:00:00Z',topics:[{id:'urban',source,evidence:source==='platform'?'都市':'都市故事'}],...extra});

test('Fanqie topic reads keep original book identity and separate platform tags from text hints',async()=>{
 const calls=[];const data=createDataSource({socketPath:'/synthetic',fetch:async(url,init)=>{calls.push({url:new URL(url),init});return Response.json({page:1,limit:20,total:4,items:[
  work('123','platform'),work('456','text'),work('789','platform',{sourceUrl:'https://example.invalid/page/789',observedAt:null}),
  work('101','platform',{id:'station:101',topics:[]})]});}});
 const found=await data.fanqieTopicWorks(viewer('alice'),{topicId:'urban'});
 assert.deepEqual(found.items.map(({bookId,evidence})=>({bookId,evidence})),[
  {bookId:'123',evidence:'platform'},{bookId:'456',evidence:'text'},{bookId:null,evidence:'platform'},{bookId:null,evidence:null}]);
 assert.equal(found.items[0].observedAt,'2026-11-18T16:00:00Z');assert.equal(found.items[2].observedAt,null);
 assert.equal(calls.length,1);assert.equal(calls[0].url.pathname,'/api/works');
 assert.deepEqual(Object.fromEntries(calls[0].url.searchParams),{platform:'fanqie',origin:'live',tag:'urban',sort:'recent',page:'1',limit:'20'});
 assert.equal(calls[0].init.headers['x-muse-console-account'],'alice');assert.equal(calls[0].init.headers.cookie,undefined);
 for(const bad of ['', '../x','unclassified','A','a'.repeat(121)])await assert.rejects(data.fanqieTopicWorks(viewer('alice'),{topicId:bad}),{code:'invalid'});
 await assert.rejects(data.fanqieTopicWorks(viewer('alice'),{topicId:'urban',limit:51}),{code:'invalid'});
 assert.equal(calls.length,1);
});

test('Fanqie topic reads never share a result across viewers or reuse one after denial',async()=>{
 let deny=false;const calls=[];
 const data=createDataSource({origin:'http://synthetic.invalid',cookieName:'c',fetch:async(_url,init)=>{
  calls.push(init.headers.cookie);if(deny)return new Response('{}',{status:403});
  const id=init.headers.cookie==='c=synthetic-alice'?'123':'456';return Response.json({total:1,page:1,limit:20,items:[work(id,'platform')]});
 }});
 assert.equal((await data.fanqieTopicWorks(viewer('alice'),{topicId:'urban'})).items[0].bookId,'123');
 assert.equal((await data.fanqieTopicWorks(viewer('bob'),{topicId:'urban'})).items[0].bookId,'456');
 assert.equal((await data.fanqieTopicWorks(viewer('alice'),{topicId:'urban'})).items[0].bookId,'123');
 deny=true;await assert.rejects(data.fanqieTopicWorks(viewer('alice'),{topicId:'urban'}),{code:'forbidden'});
 assert.deepEqual(calls,['c=synthetic-alice','c=synthetic-bob','c=synthetic-alice','c=synthetic-alice']);
});

test('Fanqie topic reads reject unrelated platforms and invalid station responses',async()=>{
 let answer={total:1,page:1,limit:20,items:[work('123','platform',{platform:'hongguo'})]};
 const data=createDataSource({origin:'http://synthetic.invalid',cookieName:'c',fetch:async()=>Response.json(answer)});
 await assert.rejects(data.fanqieTopicWorks(viewer('alice'),{topicId:'urban'}),{code:'bad_response'});
 answer={total:1,page:1,limit:20,items:'bad'};
 await assert.rejects(data.fanqieTopicWorks(viewer('alice'),{topicId:'urban'}),{code:'bad_response'});
});
