import test from 'node:test';
import assert from 'node:assert/strict';
import {createVideoModelSource,videoModelsOf,videoModelName,madeOf,defaultsWith} from './video-models.mjs';

test('the video models are the gateway list\'s, in its order, with whether each can be used and its price',()=>{
 const body={image:{models:[{id:'gpt-image-2.6-sunburst'}]},video:{models:[
  {id:'doubao-seedance-2-0-260128',status:'available',price:{unit:'second',yuan_per_unit:0.8},resolutions:['480p','720p',7]},
  {id:'doubao-seedance-2-5-260628',status:'failing'},
  {id:'kling-2.5',unavailable:{reason:'供应商维护中'}},
  {id:'odd',status:'paused',reason:'x'},
  {id:'bad id with spaces'},
 ]}};
 assert.deepEqual(videoModelsOf(body),[
  {id:'doubao-seedance-2-0-260128',name:'豆包视频 2.0',usable:true,reason:'',price:'¥0.80/秒',resolutions:['480p','720p']},
  {id:'doubao-seedance-2-5-260628',name:'豆包视频 2.5',usable:true,reason:'',price:'',resolutions:null},
  {id:'kling-2.5',name:'kling-2.5',usable:false,reason:'供应商维护中',price:'',resolutions:null},
  {id:'odd',name:'odd',usable:false,reason:'x',price:'',resolutions:null},
 ]);
 assert.deepEqual(videoModelsOf({}),[]);
 assert.equal(videoModelName(null),'—');
});

test('the list is asked with the viewer\'s own cookie',async()=>{
 const seen=[];
 const source=createVideoModelSource({origin:'http://gw.test',cookieName:'muse',fetch:async(url,init)=>{seen.push([url,init.method,init.headers.cookie]);return new Response(JSON.stringify({video:{models:[{id:'m1'}]}}),{status:200});}});
 assert.deepEqual((await source.list('abc')).map(model=>model.id),['m1']);
 assert.deepEqual(seen,[['http://gw.test/api/muse/gen/models','GET','muse=abc']]);
 const refused=createVideoModelSource({origin:'http://gw.test',cookieName:'muse',fetch:async()=>new Response('{}',{status:401})});
 await assert.rejects(refused.list('abc'),{name:'SourceError'});
});

test('what a drama is made with is its video project\'s model and 剧种; 剧种 only where the gateway keeps it',()=>{
 const kept={id:'pj_0000000000000001',rev:3,name:'甲',defaults:{model:'m1',resolution:'720p'},visual_medium:'animation_3d'};
 assert.deepEqual(madeOf([kept],kept),{id:'pj_0000000000000001',rev:3,video:'m1',medium:'animation_3d',mediums:true,defaults:{model:'m1',resolution:'720p'}});
 assert.deepEqual(madeOf([{...kept,visual_medium:null}],null),{id:null,rev:null,video:null,medium:null,mediums:true,defaults:{}});
 const {visual_medium:_,...older}=kept;
 assert.equal(madeOf([older],older).mediums,false);
 assert.equal(madeOf([],null).mediums,false);
});

test('another model keeps the resolution it makes and drops one it does not; 未定 takes the model away',()=>{
 const models=[{id:'a',resolutions:['480p','720p']},{id:'b',resolutions:['480p']},{id:'c',resolutions:null}];
 const defaults={model:'a',resolution:'720p',seconds:5};
 assert.deepEqual(defaultsWith(defaults,'b',models),{seconds:5,model:'b'});
 assert.deepEqual(defaultsWith(defaults,'c',models),{resolution:'720p',seconds:5,model:'c'});
 assert.deepEqual(defaultsWith(defaults,'a',null),{resolution:'720p',seconds:5,model:'a'});
 assert.deepEqual(defaultsWith(defaults,'',models),{resolution:'720p',seconds:5});
});
