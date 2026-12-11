import test from 'node:test';
import assert from 'node:assert/strict';
import {createDeliverySource,packagePath,noDelivery} from './delivery-source.mjs';
import {SourceError} from './sources.mjs';

const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
function fake(handler){const calls=[];const fetch=async(url,init)=>{calls.push({url:new URL(url),init});return handler(calls.at(-1));};return {fetch,calls};}
const PJ='pj_'+'1'.repeat(16),DF='df_'+'2'.repeat(16),ROOT='/api/muse/video-projects/';

test('交付 calls carry the viewer cookie, writes the public origin, and every id is checked before it reaches the gateway',async()=>{
 const {fetch,calls}=fake(({url,init})=>{
  if(url.pathname.endsWith('/delivery/items'))return json({items:[{key:'film'},'x']});
  if(url.pathname.endsWith('/delivery'))return json({items:[{key:'film',files:[]}],rev:'4'});
  if(url.pathname.endsWith('/uploads'))return json({upload_id:'up_1',url:'https://muse.tos-cn-beijing.volces.com/k',headers:{'x-tos-acl':'private','bad header':'x','content-length':5},expires_at:9},201);
  if(url.pathname.endsWith('/choose'))return json({code:'stale',reason:'别人刚改过'},409);
  if(url.pathname.endsWith('/media'))return json({url:'http://tos.test/a'});
  if(init.method==='DELETE')return json({ok:true});
  return json({id:DF,name:'01'});
 });
 const source=createDeliverySource({origin:'http://127.0.0.1:1',cookieName:'__Host-muse',fetch});
 assert.deepEqual(await source.items('tok'),[{key:'film'}]);
 assert.equal(calls[0].url.pathname,ROOT+'delivery/items');
 assert.equal(calls[0].init.headers.cookie,'__Host-muse=tok');
 assert.deepEqual(await source.delivery('tok',PJ),{items:[{key:'film',files:[]}],rev:4});
 assert.equal(calls[1].url.pathname+calls[1].url.search,ROOT+'projects/'+PJ+'/delivery?links=1','the signed links come in the same read');
 const link=await source.upload('tok',PJ,{item:'assets',name:'图',filename:'图.png',content_type:'image/png',size:5},'https://m.test');
 assert.deepEqual(link,{upload_id:'up_1',url:'https://muse.tos-cn-beijing.volces.com/k',headers:{'x-tos-acl':'private'},expires_at:9},'only plain string headers reach the browser');
 assert.equal(calls[2].init.headers.origin,'https://m.test','the gateway refuses a write without its public Origin');
 assert.deepEqual(JSON.parse(calls[2].init.body),{item:'assets',name:'图',filename:'图.png',content_type:'image/png',size:5});
 assert.equal((await source.finish('tok','up_1','https://m.test')).id,DF);
 assert.equal(calls[3].url.pathname,ROOT+'delivery/uploads/up_1/finish');
 await source.text('tok',PJ,{item:'script',name:'简介',text:'一句'},'https://m.test');
 await source.ref('tok',PJ,{item:'poster',name:'1x1',ref:'go_1'},'https://m.test');
 assert.deepEqual(calls.slice(4,6).map(call=>call.url.pathname),[ROOT+'projects/'+PJ+'/delivery/text',ROOT+'projects/'+PJ+'/delivery/refs']);
 await assert.rejects(source.choose('tok',DF,{n:1,rev:2},'https://m.test'),{code:'conflict',reason:'别人刚改过'});
 assert.deepEqual(await source.remove('tok',DF,{rev:2},'https://m.test'),{ok:true});
 assert.equal(calls.at(-1).init.method,'DELETE');
 await assert.rejects(source.media('tok',DF,1),{code:'bad_response'},'only https links are passed on');
 const before=calls.length;
 await assert.rejects(source.delivery('tok','../x'),{code:'invalid'});
 await assert.rejects(source.choose('tok','df_x',{n:1,rev:1},'o'),{code:'invalid'});
 await assert.rejects(source.finish('tok','a/b','o'),{code:'invalid'});
 await assert.rejects(source.media('tok',DF,0),{code:'invalid'});
 await assert.rejects(source.items('bad;cookie'),{code:'signin'});
 assert.equal(calls.length,before,'nothing went out');
 assert.equal(packagePath(PJ),ROOT+'projects/'+PJ+'/delivery.zip');
 assert.throws(()=>packagePath('x'),{code:'invalid'});
});

test('an upload link that is not https, or a file answer without its id, is a bad answer',async()=>{
 const {fetch}=fake(({url})=>url.pathname.endsWith('/uploads')?json({upload_id:'up_1',url:'http://tos.test/k'}):json({name:'01'}));
 const source=createDeliverySource({origin:'http://127.0.0.1:1',cookieName:'c',fetch});
 await assert.rejects(source.upload('t',PJ,{},'o'),{code:'bad_response'});
 await assert.rejects(source.finish('t','up_1','o'),{code:'bad_response'});
});

test('only the gateway\'s own 「没有这个地址」 means it keeps no 交付 yet',()=>{
 assert.ok(noDelivery(Object.assign(new SourceError('not_found',404),{reason:'没有这个地址'})));
 assert.ok(!noDelivery(Object.assign(new SourceError('not_found',404),{reason:'没有这个项目'})),'a project gone is not an old gateway');
 assert.ok(!noDelivery(new SourceError('unavailable',502)));
 assert.ok(!noDelivery(new Error('x')));
});

test('the company\'s 协议 uploads outside any project, and an upload may go to the gateway on this site instead of storage',async()=>{
 const {fetch,calls}=fake(()=>json({upload_id:'up_2',url:'/api/muse/video-projects/delivery/uploads/up_2/bytes',headers:{}}));
 const source=createDeliverySource({origin:'http://127.0.0.1:1',cookieName:'c',fetch});
 assert.equal((await source.upload('t',null,{item:'agreement',name:'协议'},'o')).url,'/api/muse/video-projects/delivery/uploads/up_2/bytes');
 assert.equal(calls[0].url.pathname,ROOT+'delivery/company/uploads');
});

