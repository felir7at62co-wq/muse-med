import test from 'node:test';
import assert from 'node:assert/strict';
import {workbenchBody} from './pages/video-workbench.mjs';

const NOW=Date.UTC(2026,11,31,15,59,59),ID='cl_0000000000000001';
function view(at,now=NOW){
 const clip={id:ID,account:'demo',job_id:'gj_000000000000000000000001',entrance:'ours',state:'running',originalState:null,
  created_at:at,shots:['sh_0000000000000001'],assets:[],model:{model:'muse-video',seconds:6},seconds:6,quote_fen:37,cost_state:'estimated'};
 return {base:'/console',name:'演示',tab:'jobs',projectVisible:true,viewer:'demo',now,csrf:'synthetic',nameOf:id=>id,
  project:{id:'pj_0000000000000001',owner:'demo',members:[],episodes:[{id:'ep_0000000000000001',number:1}]},
  episode:null,clips:[],assets:new Map(),thumbs:new Map(),me:null,confirm:null,row:null,edit:null,manual:null,error:null,
  originals:{items:[],next:null,error:null,incomplete:false},
  jobs:{clips:[clip],places:new Map([[ID,{episode:1,span:'1',n:1}]]),byId:new Map([[ID,clip]]),unverified:0,checkable:new Set()}};
}
const rowTime=html=>html.match(/<tr data-key="cl_0000000000000001"><td>([^<]*)<\/td>/)?.[1];
const traceTime=html=>html.match(/<dt>谁<\/dt><dd>Muse 替demo出的 · ([^<]*)<\/dd>/)?.[1];
function expectTimes(at,now,want){const html=workbenchBody(view(at,now));assert.equal(rowTime(html),want);assert.equal(traceTime(html),want);}

test('rows and traces preserve unknown or zero timestamps without evaluating an absent clock',()=>{
 for(const at of [null,undefined,NaN,0]){expectTimes(at,NOW,'—');const data=view(at);delete data.now;const html=workbenchBody(data);assert.equal(rowTime(html),'—');assert.equal(traceTime(html),'—');}
});
test('the same instant is rendered afresh across Beijing midnight and the year boundary',()=>{
 const at=Date.UTC(2026,11,31,15,59,59),next=Date.UTC(2026,11,31,16);
 expectTimes(at,at,'23:59');expectTimes(at,next,'12/31 23:59');expectTimes(next,at,'1/1 00:00');expectTimes(at,at,'23:59');
});
test('leap dates and the first epoch millisecond keep the existing date and minute text',()=>{
 expectTimes(Date.UTC(2024,1,29,4,5,6),NOW,'2/29 12:05');expectTimes(1,NOW,'1/1 08:00');
});
test('manual reads preserve full Beijing dates, seconds and epoch zero',()=>{
 for(const [at,want] of [[0,'1970/01/01 08:00:00'],[NOW,'2026/12/31 23:59:59'],[Date.UTC(2026,11,31,16),'2027/01/01 00:00:00']]){
  const data=view(0);data.manual={at,facts:null,place:null};const html=workbenchBody(data);
  assert(html.includes('<time datetime="'+new Date(at).toISOString()+'">'+want+'</time>'));
 }
});
test('an invalid manual read timestamp retains the existing error instead of inventing a date',()=>{
 for(const at of [undefined,NaN]){const data=view(0);data.manual={at,facts:null,place:null};assert.throws(()=>workbenchBody(data),{name:'RangeError',message:'Invalid time value'});}
});
test('溯源 and its time are on 生成任务; the video cards carry no trace drawers',()=>{
 const data=view(NOW);data.tab='video';data.episode={id:'ep_0000000000000001',number:1,shots:[]};data.clips=data.jobs.clips;
 assert.equal(traceTime(workbenchBody(data)),undefined);
 assert.equal(traceTime(workbenchBody(view(NOW))),'23:59');
});
test('workbench timestamps avoid per-row native Date locale formatting',()=>{
 const methods=['toLocaleTimeString','toLocaleDateString','toLocaleString'],original=new Map(),calls=[];
 for(const name of methods){const descriptor=Object.getOwnPropertyDescriptor(Date.prototype,name);original.set(name,descriptor);Object.defineProperty(Date.prototype,name,{...descriptor,value:function(...args){calls.push(name);return Reflect.apply(descriptor.value,this,args);}});}
 try{
  const data=view(NOW);workbenchBody(data);const manual=view(0);manual.manual={at:NOW,facts:null,place:null};workbenchBody(manual);
 }finally{for(const [name,descriptor] of original)Object.defineProperty(Date.prototype,name,descriptor);}
 assert.deepEqual(calls,[]);
});
