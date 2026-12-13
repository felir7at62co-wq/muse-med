import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setImmediate} from 'node:timers/promises';
import {JSDOM,VirtualConsole} from 'jsdom';
import {workbenchBody} from './pages/video-workbench.mjs';

const script=readFileSync(new URL('./assets/live.js',import.meta.url),'utf8');
const model='doubao-seedance-2-0-260128',shot='sh_0000000000000001';
function body({csrf='synthetic-token',visible=true,editable=true,context='same-account'}={}){
 const project={id:'pj_0000000000000001',owner:editable?'synthetic-viewer':'someone-else',members:[],ratio:'9:16',defaults:{model,seconds:5,resolution:'720p'},episodes:[{id:'ep_0000000000000001',number:1,shots:1,done:0,making:0,failed:0,seconds:6.1}]};
 const episode={id:project.episodes[0].id,number:1,shots:[{id:shot,rev:1,prompt:'Synthetic scene',seconds:6.1,assets:[],params:{},chosen_clip:null}]};
 const html=workbenchBody({base:'/console',name:'Synthetic project',tab:'video',projectVisible:visible,csrf,viewer:'synthetic-viewer',project,episode,clips:[],assets:new Map(),thumbs:new Map(),now:1,
  confirm:{shot,job:{model,resolution:'720p',ratio:'9:16',duration_sec:5,refs:[]},durations:[4,5,6,7,8,9,10,11,12,13,14,15],requestedSeconds:5,durationLimit:'4–15 秒，整数',quote:{fen:596,cap_fen:656},requestId:'wb-'+'a'.repeat(24)}});
 return html.replace('data-live-part="wb"','data-live-part="wb"'+(context===null?'':' data-live-context="'+context+'"'));
}
function client(t){
 const dom=new JSDOM('<!doctype html><html><body>'+body()+'<script src="/console/assets/live.js"></script></body></html>',{url:'https://console.test/console/workbench?confirm='+shot+'&seconds=5',runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:new VirtualConsole()});
 t.after(()=>dom.window.close());
 const window=dom.window,document=window.document,requests=[],timers=new Map();let serial=0,submits=0;
 window.fetch=(url,options)=>{const request={url,options,...Promise.withResolvers()};requests.push(request);return request.promise;};
 window.EventSource=class{addEventListener(){}close(){}};
 window.matchMedia=()=>({matches:true});
 window.setTimeout=window.setInterval=(fn,ms)=>{const id=++serial;timers.set(id,{fn,ms});return id;};
 window.clearTimeout=window.clearInterval=id=>timers.delete(id);
 Object.defineProperty(document,'currentScript',{value:document.querySelector('script')});
 window.eval(script);
 document.addEventListener('submit',event=>{if(!event.defaultPrevented){submits++;event.preventDefault();}});
 const confirmation=()=>document.querySelector('.wveil[aria-labelledby="wconfirm"]');
 const form=()=>confirmation()?.querySelector('form[method="post"]');
 const choice=()=>confirmation()?.querySelector('select[name="seconds"]');
 return {document,window,requests,confirmation,form,choice,submits:()=>submits,
  async refresh(html=body()){
   document.dispatchEvent(new window.CustomEvent('muse:changed',{detail:'video'}));
   const entry=[...timers].find(([,item])=>item.fn.name==='refresh');assert.ok(entry);timers.delete(entry[0]);
   const done=entry[1].fn();requests.at(-1).resolve({ok:true,status:200,text:async()=>html});await done;
  },
  select(value){choice().value=value;choice().dispatchEvent(new window.Event('change',{bubbles:true}));},
  submit(){form().requestSubmit(form().querySelector('button'));},
  async answer(html=body(),status=200){requests.at(-1).resolve({ok:status===200,status,text:async()=>html});await setImmediate();},
 };
}

test('a stable live refresh keeps the quoted amount, selected seconds and write confirmation beside the repricing action',async t=>{
 const page=client(t),confirmation=page.confirmation(),request=page.form().querySelector('[name="request_id"]').value;
 assert.equal(page.choice().form,page.form());
 await page.refresh();
 assert.equal(page.confirmation(),confirmation);
 assert.equal(page.choice().value,'5');assert.match(confirmation.textContent,/¥5\.96/);assert.match(confirmation.textContent,/¥6\.56/);
 assert.equal(page.form().querySelector('[name="request_id"]').value,request);assert.equal(page.form().querySelector('button').disabled,false);assert.equal(page.submits(),0);
});

for(const [name,options] of [['project unreadable',{visible:false}],['edit permission lost',{editable:false}],['form token changed',{csrf:'new-token'}],['identity changed',{context:'other-account'}],['identity missing',{context:null}]])test(name+' invalidates the old confirmation with separate repricing controls',async t=>{
 const page=client(t);await page.refresh(body(options));assert.equal(page.confirmation(),null);assert.equal(page.submits(),0);
});

test('an unchanged paid confirmation checks the current write token before one form submission',async t=>{
 const page=client(t);page.submit();assert.equal(page.requests.length,1);assert.equal(page.submits(),0);
 await page.answer();assert.equal(page.submits(),1);assert.equal(page.choice().value,'5');
});

test('a changed duration cannot confirm the previous quote and asks to read its fee first',async t=>{
 const page=client(t);page.select('8');
 assert.equal(page.form().querySelector('button').disabled,true);assert.match(page.confirmation().textContent,/先查看费用/);
 page.submit();await setImmediate();assert.equal(page.requests.length,0);assert.equal(page.submits(),0);assert.equal(page.choice().value,'8');
});

test('a duration changed during the final region check cannot submit the old quote',async t=>{
 const page=client(t);page.submit();assert.equal(page.requests.length,1);page.select('8');await page.answer();
 assert.equal(page.submits(),0);assert.equal(page.choice().value,'8');assert.equal(page.form().querySelector('button').disabled,true);
});

test('returning to the quoted duration keeps the original fee and permits its checked confirmation',async t=>{
 const page=client(t);page.select('8');page.select('5');assert.equal(page.form().querySelector('button').disabled,false);
 page.submit();await page.answer();assert.equal(page.submits(),1);assert.match(page.confirmation().textContent,/¥5\.96/);
});
