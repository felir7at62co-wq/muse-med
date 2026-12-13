import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setImmediate} from 'node:timers/promises';
import {JSDOM,VirtualConsole} from 'jsdom';
import {workbenchBody} from './pages/video-workbench.mjs';

const script=readFileSync(new URL('./assets/live.js',import.meta.url),'utf8');
const model='doubao-seedance-2-0-260128',shot='sh_0000000000000001';
function body({csrf='synthetic-token',visible=true,editable=true,context='same-account',generationModel=model,revision=1,version=1,reference='synthetic/ref-1',preview='https://synthetic.invalid/first.jpg',quote={fen:596,cap_fen:656},requestId='wb-'+'a'.repeat(24),progressObservation=null}={}){
 const project={id:'pj_0000000000000001',owner:editable?'synthetic-viewer':'someone-else',members:[],ratio:'9:16',defaults:{model:generationModel,seconds:5,resolution:'720p'},episodes:[{id:'ep_0000000000000001',number:1,shots:1,done:0,making:0,failed:0,seconds:6.1}]};
 const episode={id:project.episodes[0].id,number:1,shots:[{id:shot,rev:revision,prompt:'Synthetic scene',seconds:6.1,assets:[{asset:'Synthetic actor',version:null}],params:{},chosen_clip:null}]};
 const clips=progressObservation?[{id:'cl_0000000000000001',project_id:project.id,episode_id:episode.id,account:'synthetic-viewer',shots:[shot],state:'running',entrance:'ours',via:'console',created_at:0,model:{model:generationModel},progress:45,submission:'tracking',provider_observation:progressObservation}]:[];
 if(clips.length)episode.shots[0].latest={id:clips[0].id,state:'running'};
 const assets=new Map([['Synthetic actor',{id:'synthetic-card',account:'synthetic-viewer',category:'character',picked:version,versions:version===null?[]:[{n:version,state:'done',ref:reference}]}]]);
 const html=workbenchBody({base:'/console',nameOf:id=>id,name:'Synthetic project',tab:'video',projectVisible:visible,csrf,viewer:'synthetic-viewer',project,episode,clips,thumbs:new Map([[reference,{url:preview}]]),now:1,
  assets,confirm:{shot,job:{model:generationModel,resolution:'720p',ratio:'9:16',duration_sec:5,refs:[]},durations:[4,5,6,7,8,9,10,11,12,13,14,15],requestedSeconds:5,durationLimit:'4–15 秒，整数',quote,requestId}});
 return html.replace('data-live-part="wb"','data-live-part="wb"'+(context===null?'':' data-live-context="'+context+'"'));
}
function client(t,initial={}){
 const dom=new JSDOM('<!doctype html><html><body>'+body(initial)+'<script src="/console/assets/live.js"></script></body></html>',{url:'https://console.test/console/workbench?confirm='+shot+'&seconds=5',runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:new VirtualConsole()});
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
  restore(value,event,{late=false}={}){
   if(!late)choice().value=value;
   window.dispatchEvent(new window.Event(event));
   if(late)choice().value=value;
  },
  settleRestoration(){
   for(const [id,item]of timers)if(item.ms===0){timers.delete(id);item.fn();}
  },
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
 assert.equal(page.form().querySelector('button').textContent,'待重新报价');
 assert.ok([...page.confirmation().querySelectorAll('[data-quote-price]')].every(cell=>cell.hidden));
 assert.ok([...page.confirmation().querySelectorAll('[data-quote-pending]')].every(cell=>!cell.hidden));
 page.submit();await setImmediate();assert.equal(page.requests.length,0);assert.equal(page.submits(),0);assert.equal(page.choice().value,'8');
});

test('a duration changed during the final region check cannot submit the old quote',async t=>{
 const page=client(t);page.submit();assert.equal(page.requests.length,1);page.select('8');await page.answer();
 assert.equal(page.submits(),0);assert.equal(page.choice().value,'8');assert.equal(page.form().querySelector('button').disabled,true);
});

test('returning to the quoted duration keeps the original fee and permits its checked confirmation',async t=>{
 const page=client(t);page.select('8');page.select('5');assert.equal(page.form().querySelector('button').disabled,false);
 assert.equal(page.form().querySelector('button').textContent,'确认');
 assert.ok([...page.confirmation().querySelectorAll('[data-quote-price]')].every(cell=>!cell.hidden));
 assert.ok([...page.confirmation().querySelectorAll('[data-quote-pending]')].every(cell=>cell.hidden));
 page.submit();await page.answer();assert.equal(page.submits(),1);assert.match(page.confirmation().textContent,/¥5\.96/);
});

for(const [name,options]of [['model changed',{generationModel:'doubao-seedance-2-5-260628'}],['asset version changed',{version:2}],['same version picture changed',{reference:'synthetic/ref-2'}],['asset unavailable',{version:null}],['shot revision changed',{revision:2}]])test(name+' invalidates visible prices while retaining the original confirmation and repricing action',async t=>{
 const page=client(t),original=page.confirmation(),request=page.form().querySelector('[name="request_id"]').value;page.select('8');await page.refresh(body(options));
 assert.equal(page.confirmation(),original);assert.equal(page.submits(),0);assert.equal(page.requests.length,1);
 assert.ok([...original.querySelectorAll('[data-quote-price]')].every(cell=>cell.hidden));
 assert.equal(page.form().querySelector('[name="request_id"]').value,request);
 assert.equal(page.form().querySelector('button').disabled,true);assert.equal(page.form().querySelector('button').textContent,'待重新报价');
 assert.equal(original.querySelector('[name="requote"]').disabled,false);assert.equal(page.choice().value,'8');
});

test('refreshing a signed preview URL preserves the same known quotation',async t=>{
 const page=client(t),dialog=page.confirmation();await page.refresh(body({preview:'https://synthetic.invalid/refreshed.jpg'}));
 assert.equal(page.confirmation(),dialog);assert.equal(page.form().querySelector('button').disabled,false);
 assert.match(dialog.querySelector('.amt').textContent,/¥5\.96/);assert.equal(page.submits(),0);
});

test('an unknown or unusable quote renders a pending fee without a generation form',()=>{
 for(const options of [{quote:null},{requestId:null}]){
  const dom=new JSDOM(body(options)),dialog=dom.window.document.querySelector('.wveil');
  assert.equal(dialog.querySelector('form[method="post"]'),null);
  assert.ok([...dialog.querySelectorAll('[data-quote-price]')].every(cell=>cell.hidden));
  assert.ok([...dialog.querySelectorAll('[data-quote-pending]')].every(cell=>!cell.hidden));dom.window.close();
 }
});

test('recorded confirmation displays separate current, expired and restored quote states',t=>{
 const page=client(t),states=[];
 for(const seconds of ['5','8','5']){
  page.select(seconds);const dialog=page.confirmation();states.push({seconds,prices:[...dialog.querySelectorAll('[data-quote-price]')].filter(cell=>!cell.hidden).map(cell=>cell.textContent),
   pending:[...dialog.querySelectorAll('[data-quote-pending]')].filter(cell=>!cell.hidden).map(cell=>cell.textContent),button:page.form().querySelector('button').textContent,disabled:page.form().querySelector('button').disabled});
 }
 assert.deepEqual(states,JSON.parse(readFileSync(new URL('./test/workbench-quote-states.json',import.meta.url),'utf8')));
});


for(const event of ['pageshow','popstate'])for(const late of [false,true])test(event+' reconciles browser-restored seconds '+(late?'after':'before')+' the lifecycle event without requesting a new quote',t=>{
 const page=client(t),dialog=page.confirmation(),request=page.form().querySelector('[name="request_id"]').value;
 page.restore('8',event,{late});page.settleRestoration();
 assert.equal(page.choice().value,'8');assert.equal(page.form().querySelector('button').disabled,true);
 assert.equal(page.form().querySelector('button').textContent,'待重新报价');
 assert.ok([...dialog.querySelectorAll('[data-quote-price]')].every(cell=>cell.hidden));
 assert.ok([...dialog.querySelectorAll('[data-quote-pending]')].every(cell=>!cell.hidden));
 assert.equal(page.requests.length,0);assert.equal(page.submits(),0);
 assert.equal(page.form().querySelector('[name="request_id"]').value,request);
 page.restore('5',event,{late});page.settleRestoration();
 assert.equal(page.form().querySelector('button').disabled,false);assert.equal(page.form().querySelector('button').textContent,'确认');
 assert.ok([...dialog.querySelectorAll('[data-quote-price]')].every(cell=>!cell.hidden));
 assert.equal(page.requests.length,0);
});

test('history restoration cannot revive a confirmation invalidated by changed source inputs',async t=>{
 const page=client(t);await page.refresh(body({version:2}));
 page.restore('5','pageshow');page.settleRestoration();
 assert.equal(page.form().querySelector('button').disabled,true);
 assert.ok([...page.confirmation().querySelectorAll('[data-quote-price]')].every(cell=>cell.hidden));
 assert.equal(page.requests.length,1);assert.equal(page.submits(),0);
});

test('history restoration preserves an in-flight confirmation check and never relabels an original receipt',t=>{
 const page=client(t),form=page.form();form.setAttribute('aria-busy','true');
 page.restore('5','popstate');page.settleRestoration();
 assert.equal(form.querySelector('button').disabled,true);
 const dialog=page.confirmation();dialog.setAttribute('aria-labelledby','wreceipt');form.querySelector('button').textContent='核对原单';
 const before=dialog.outerHTML;page.window.dispatchEvent(new page.window.Event('pageshow'));page.settleRestoration();
 assert.equal(dialog.outerHTML,before);assert.equal(page.requests.length,0);assert.equal(page.submits(),0);
});


test('a phase-only refresh preserves its quoted fee while choosing seven seconds still needs repricing',async t=>{
 const observation={phase:'running',phase_recorded_at:1000,progress_recorded_at:1000},page=client(t,{progressObservation:observation});
 const dialog=page.confirmation(),request=page.form().querySelector('[name="request_id"]').value;
 assert.equal(page.form().querySelector('button').disabled,false);
 await page.refresh(body({progressObservation:{...observation,phase:'queued',phase_recorded_at:2000}}));
 assert.equal(page.confirmation(),dialog);assert.equal(page.form().querySelector('button').disabled,false);
 assert.equal(page.form().querySelector('[name="request_id"]').value,request);assert.match(dialog.textContent,/¥5\.96/);assert.match(dialog.textContent,/¥6\.56/);
 assert.equal(page.document.querySelector('.vc .vring'),null);assert.match(page.document.querySelector('.vc').textContent,/上次进度 45%/);
 page.select('7');assert.equal(page.choice().value,'7');assert.equal(page.form().querySelector('button').disabled,true);
 assert.ok([...dialog.querySelectorAll('[data-quote-price]')].every(cell=>cell.hidden));assert.equal(page.form().querySelector('button').textContent,'待重新报价');
 assert.equal(page.requests.length,1);assert.equal(page.submits(),0);
});
