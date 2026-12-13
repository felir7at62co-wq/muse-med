import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM,VirtualConsole} from 'jsdom';
import {workbenchBody} from './pages/video-workbench.mjs';

const script=readFileSync(new URL('./assets/live.js',import.meta.url),'utf8');
const NOW=Date.UTC(2026,11,31,15,59,59),PROVIDER=NOW-60_000,ID='cl_0000000000000001';
function body({visible=true,context='same-account',name='演示项目',progress=45,manual=false}={}){
 const clip={id:ID,project_id:'pj_0000000000000001',episode_id:'ep_0000000000000001',shots:['sh_0000000000000001'],account:'demo',job_id:'gj_'+'a'.repeat(24),entrance:'ours',via:'muse',state:'running',originalState:'running',created_at:PROVIDER,progress,submission:'tracking',provider_observation:{phase:'running',phase_recorded_at:PROVIDER,progress_recorded_at:PROVIDER},model:{model:'muse-video'},quote_fen:37};
 const data={base:'/console',name,tab:'jobs',projectVisible:visible,viewer:'demo',now:NOW,csrf:'synthetic',nameOf:x=>x,
  project:{id:clip.project_id,owner:'demo',members:[],episodes:[{id:clip.episode_id,number:1}]},episode:null,clips:[],assets:new Map(),thumbs:new Map(),me:null,confirm:null,row:null,edit:null,error:visible?null:'当前没有可读取的视频项目',
  originals:{items:[],next:null,error:null,incomplete:false},jobs:{clips:[clip],places:new Map([[ID,{episode:1,span:'1',n:1}]]),byId:new Map([[ID,clip]]),unverified:0,checkable:new Set()},manual:manual?{at:NOW,facts:null,place:null}:null};
 return workbenchBody(data).replace('data-live-part="wb"','data-live-part="wb"'+(context===null?'':' data-live-context="'+context+'"'));
}
function client(t,options={}){
 const dom=new JSDOM('<!doctype html><html><body>'+body(options)+'<script src="/console/assets/live.js"></script></body></html>',{url:'https://console.test/console/workbench?p=demo&w=jobs&ep=1#tr-demo',runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:new VirtualConsole()});
 t.after(()=>dom.window.close());const window=dom.window,document=window.document,requests=[],timers=new Map();let now=NOW,serial=0;
 window.Date.now=()=>now;
 window.fetch=(url,init)=>{const pending={url:String(url),init,...Promise.withResolvers()};requests.push(pending);return pending.promise;};
 window.EventSource=class{addEventListener(){}close(){}};window.matchMedia=()=>({matches:true});
 window.setTimeout=window.setInterval=(fn,ms)=>{const id=++serial;timers.set(id,{fn,ms});return id;};window.clearTimeout=window.clearInterval=id=>timers.delete(id);
 Object.defineProperty(document,'currentScript',{value:document.querySelector('script')});window.eval(script);
 const status=()=>document.querySelector('[data-workbench-read-status]');
 function begin(){document.dispatchEvent(new window.CustomEvent('muse:changed',{detail:'video'}));const entry=[...timers].find(([,x])=>x.fn.name==='refresh');assert(entry);timers.delete(entry[0]);return entry[1].fn();}
 return {window,document,requests,timers,status,clock(value){now=value;},
  async read({status:code=200,html=body(),error=null,textError=null}={}){
   const done=begin(),request=requests.at(-1);
   if(error)request.reject(error);else request.resolve({status:code,ok:code>=200&&code<300,text:async()=>{if(textError)throw textError;return html;}});
   await done;
  }};
}
const visibleText=page=>{const copy=page.document.body.cloneNode(true);for(const node of copy.querySelectorAll('style,script'))node.remove();return copy.textContent;};
const retained=page=>{assert.match(page.document.querySelector('.wobs').textContent,/45%/);assert.match(page.document.querySelector('.wobs').textContent,/12\/31 23:58:59/);};

test('a failed partial response marks retained workbench data with the last successful page read',async t=>{
 const page=client(t);retained(page);const before=page.document.querySelector('.wobs').textContent;
 await page.read({status:503});retained(page);assert.equal(page.document.querySelector('.wobs').textContent,before);
 assert.ok(page.status(),'a retained workbench must disclose failed freshness');assert.match(page.status().textContent,/数据暂未更新/);
 assert.match(page.status().textContent,/页面上次成功读取（北京）/);assert.match(page.status().textContent,/2026\/12\/31 23:59:59/);
 assert.equal(page.status().querySelector('time').dateTime,new Date(NOW).toISOString());assert.equal(page.status().getAttribute('role'),'status');
 assert.equal(page.requests.length,1);assert.match(page.requests[0].url,/p=demo&w=jobs&ep=1/);assert.equal(page.window.location.hash,'#tr-demo');
 assert.equal([...page.timers.values()].find(x=>x.fn.name==='refresh').ms,4000);
});
for(const [name,options]of [['network timeout',{error:Object.assign(Error('synthetic timeout'),{name:'TimeoutError'})}],['body interruption',{textError:Error('body interrupted')}]])test(name+' retains the view with the same page-read notice',async t=>{
 const page=client(t);await page.read(options);retained(page);assert.match(page.status().textContent,/数据暂未更新/);assert.equal(page.requests.length,1);
});
test('a same-context response without the requested workbench is not a successful refresh',async t=>{
 const page=client(t);await page.read({html:'<div data-live-part="other" data-live-context="same-account">unrelated</div>'});
 retained(page);assert.match(page.status().textContent,/数据暂未更新/);assert.equal(page.requests.length,1);
});
test('recovery removes the notice and later failures name the new successful page read across the year',async t=>{
 const page=client(t);await page.read({status:503});const rows=[];
 rows.push({phase:'failed',text:page.status().textContent,at:page.status().querySelector('time').dateTime});
 page.clock(NOW+5000);await page.read({html:body({progress:65})});assert.equal(page.status().textContent,'');assert.match(page.document.querySelector('.wobs').textContent,/65%/);
 rows.push({phase:'recovered',text:page.status().textContent,at:null});
 page.clock(NOW+10_000);await page.read({status:503});assert.match(page.status().textContent,/2027\/01\/01 00:00:04/);
 rows.push({phase:'failed again',text:page.status().textContent,at:page.status().querySelector('time').dateTime});
 assert.deepEqual(rows,JSON.parse(readFileSync(new URL('./test/workbench-refresh-states.json',import.meta.url),'utf8')));
});
test('definitive project withdrawal replaces the old view instead of retaining its notice or progress',async t=>{
 const page=client(t);await page.read({status:503});page.clock(NOW+5000);await page.read({html:body({visible:false})});
 assert.equal(page.status(),null);assert.equal(page.document.querySelector('.wtable'),null);assert.doesNotMatch(visibleText(page),/演示项目|45%|页面上次成功读取/);assert.match(visibleText(page),/当前没有可读取的视频项目/);
});
test('401 clears a failed view and later change events cannot revive its read notice',async t=>{
 const page=client(t);await page.read({status:503});page.clock(NOW+5000);await page.read({status:401,html:'<div class="msg">请先登录</div>'});
 assert.equal(page.status(),null);assert.doesNotMatch(visibleText(page),/演示项目|45%|成功读取/);assert.match(visibleText(page),/请先登录/);
 const requests=page.requests.length;page.document.dispatchEvent(new page.window.CustomEvent('muse:changed',{detail:'video'}));assert.equal(page.requests.length,requests);assert.equal(page.timers.size,0);
});
for(const [name,html]of [['unverified context',body({context:null})],['empty response','']])test(name+' retains the existing stop-and-clear behavior',async t=>{
 const page=client(t);await page.read({status:503});page.clock(NOW+5000);await page.read({html});
 assert.equal(page.status(),null);assert.doesNotMatch(visibleText(page),/演示项目|45%|成功读取/);assert.match(visibleText(page),/页面状态暂时无法核实/);assert.equal(page.timers.size,0);
});
test('a different document starts without the prior project read notice',async t=>{
 const first=client(t);await first.read({status:503});assert.match(first.status().textContent,/暂未更新/);
 const next=client(t,{name:'另一个演示项目'});assert.equal(next.status().textContent,'');assert.match(next.document.body.textContent,/另一个演示项目/);assert.doesNotMatch(next.document.body.textContent,/页面上次成功读取/);
});
test('the static manual-original view has no refresh status or automatic read',t=>{
 const page=client(t,{manual:true});assert.equal(page.status(),null);assert.equal(page.requests.length,0);assert.equal(page.timers.size,0);
});
