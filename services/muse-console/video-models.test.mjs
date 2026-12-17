import test from 'node:test';
import assert from 'node:assert/strict';
import {createVideoModelSource,videoModelsOf,videoModelName,madeOf,defaultsWith,sameDefaults} from './video-models.mjs';

test('the video models are the gateway list\'s, in its order, with whether each can be used, its price and the 清晰度, 尺寸 and 时长 it makes',()=>{
 const body={image:{models:[{id:'gpt-image-2.6-sunburst'}]},video:{models:[
  {id:'doubao-seedance-2-0-260128',status:'available',price:{unit:'second',yuan_per_unit:0.8},resolutions:['480p','720p',7],ratios:['9:16','16:9','tall'],durations:[2,4,5,6.5,61]},
  {id:'doubao-seedance-2-5-260628',status:'failing'},
  {id:'kling-2.5',unavailable:{reason:'供应商维护中'}},
  {id:'odd',status:'paused',reason:'x'},
  {id:'bad id with spaces'},
 ]}};
 assert.deepEqual(videoModelsOf(body),[
  {id:'doubao-seedance-2-0-260128',name:'Seedance 2.0',usable:true,reason:'',price:'¥0.80/秒',resolutions:['480p','720p'],ratios:['9:16','16:9'],durations:[4,5]},
  {id:'doubao-seedance-2-5-260628',name:'Seedance 2.5',usable:true,reason:'',price:'',resolutions:null,ratios:null,durations:null},
  {id:'kling-2.5',name:'kling-2.5',usable:false,reason:'供应商维护中',price:'',resolutions:null,ratios:null,durations:null},
  {id:'odd',name:'odd',usable:false,reason:'x',price:'',resolutions:null,ratios:null,durations:null},
 ]);
 assert.deepEqual(videoModelsOf({}),[]);
 assert.equal(videoModelName(null),'—');
 assert.equal(videoModelName('doubao-seedance-2-5-flash-261115'),'Seedance 2.5 Flash','fast and flash take the word their id carries');
 assert.equal(videoModelName('doubao-seedance-2-0-fast-260128'),'Seedance 2.0 Fast');
 assert.equal(videoModelName('doubao-seedance-3-0-261231'),'doubao-seedance-3-0-261231','a model not in the table shows its id');
});

test('the list is asked with the viewer\'s own cookie',async()=>{
 const seen=[];
 const source=createVideoModelSource({origin:'http://gw.test',cookieName:'muse',fetch:async(url,init)=>{seen.push([url,init.method,init.headers.cookie]);return new Response(JSON.stringify({video:{models:[{id:'m1'}]}}),{status:200});}});
 assert.deepEqual((await source.list('abc')).map(model=>model.id),['m1']);
 assert.deepEqual(seen,[['http://gw.test/api/muse/gen/models','GET','muse=abc']]);
 const refused=createVideoModelSource({origin:'http://gw.test',cookieName:'muse',fetch:async()=>new Response('{}',{status:401})});
 await assert.rejects(refused.list('abc'),{name:'SourceError'});
});

test('what a drama is made with is its video project\'s model, 清晰度, 尺寸 and 时长',()=>{
 const kept={id:'pj_0000000000000001',rev:3,name:'甲',defaults:{model:'m1',resolution:'720p',ratio:'9:16',seconds:5,audio:true}};
 assert.deepEqual(madeOf(kept),{id:'pj_0000000000000001',rev:3,video:'m1',resolution:'720p',ratio:'9:16',seconds:5,
  defaults:{model:'m1',resolution:'720p',ratio:'9:16',seconds:5,audio:true}});
 assert.deepEqual(madeOf(null),{id:null,rev:null,video:null,resolution:null,ratio:null,seconds:null,defaults:{}});
 assert.equal(madeOf({...kept,defaults:{seconds:3}}).seconds,null,'never under 4 seconds');
});

test('the defaults written carry every key not chosen, leave out one made 未定, and drop what the model does not make',()=>{
 const models=[{id:'a',resolutions:['480p','720p'],ratios:['9:16','16:9'],durations:[5,10]},{id:'b',resolutions:['480p'],ratios:['9:16'],durations:[5]},{id:'c',resolutions:null,ratios:null,durations:null}];
 const defaults={model:'a',resolution:'720p',ratio:'16:9',seconds:10,audio:false};
 assert.deepEqual(defaultsWith(defaults,{video:'b'},models),{model:'b',audio:false},'another model drops what it does not make');
 assert.deepEqual(defaultsWith(defaults,{video:'c'},models),{...defaults,model:'c'},'a model whose list says nothing keeps them');
 assert.deepEqual(defaultsWith(defaults,{video:'a'},null),defaults,'and so does an unread list');
 assert.deepEqual(defaultsWith(defaults,{video:''},models),{resolution:'720p',ratio:'16:9',seconds:10,audio:false},'未定 takes the model away');
 assert.deepEqual(defaultsWith(defaults,{resolution:'480p',ratio:'',seconds:5},models),{model:'a',resolution:'480p',seconds:5,audio:false});
 assert.deepEqual(defaultsWith({},{video:'b',resolution:'720p',ratio:'9:16',seconds:5},models),{model:'b',ratio:'9:16',seconds:5});
 assert.ok(sameDefaults({a:1,b:'x'},{b:'x',a:1}));
 assert.ok(!sameDefaults({a:1},{a:1,b:2}));
});
