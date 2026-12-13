import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {getEventListeners} from 'node:events';

const script=readFileSync(new URL('./assets/live.js',import.meta.url),'utf8');

// The lifecycle tests use controlled headers and body barriers; rendered DOM and media are exercised in Chrome separately.
function client(){
 const media={paused:false,srcObject:{},src:'private.mp4',loads:0,pause(){this.paused=true;},removeAttribute(name){if(name==='src')this.src=null;},querySelectorAll:()=>[],load(){this.loads++;}};
 const element=tag=>({tagName:tag.toUpperCase(),children:[],dataset:{},className:'',
  get textContent(){return this.children.map(child=>typeof child==='string'?child:child.textContent??'').join('');},set textContent(value){this.children=[value];},
  append(child){this.children.push(child);},replaceChildren(...children){this.children=children;},removeAttribute(){},
  querySelectorAll(selector){return selector==='video,audio'&&this.children.includes(media)?[media]:[];}});
 const region=element('div');region.dataset={livePart:'wb',live:'video',liveEvery:'30'};
 const body=element('body');body.children=[media,'private cards and selection'];
 const listeners=new Map(),timers=new Map(),requests=[],streams=[];let serial=0,parsed=0;
 const timer=(fn,ms)=>{const id=++serial;timers.set(id,{fn,ms});return id;};
 const document={body,title:'private project',currentScript:{src:'https://console.test/console/assets/live.js'},hidden:false,
  querySelector:()=>null,querySelectorAll:()=>[region],addEventListener:(name,fn)=>listeners.set(name,fn),
  createElement(tag){
   if(tag!=='template')return element(tag);
   const template={content:{querySelector:()=>null,querySelectorAll:()=>[]}};
   Object.defineProperty(template,'innerHTML',{set(html){parsed++;template.content.querySelector=selector=>selector==='.msg'&&html==='login'?{textContent:'请先登录',href:'/account'}:null;}});
   return template;
  }};
 class Stream{
  static CLOSED=2;
  constructor(){this.listeners=new Map();this.readyState=1;streams.push(this);}
  addEventListener(name,fn){this.listeners.set(name,fn);}
  close(){this.readyState=2;}
 }
 const fetch=(url,options)=>{const pending=Promise.withResolvers();requests.push({url:String(url),options,...pending});return pending.promise;};
 const window=Object.assign(new EventTarget(),{fetch,EventSource:Stream,matchMedia:()=>({matches:true})});
 runInNewContext(script,{document,window,fetch,EventSource:Stream,URL,location:{href:'https://console.test/console/workbench?p=private'},Date,
  setTimeout:timer,clearTimeout:id=>timers.delete(id),setInterval:timer,clearInterval:id=>timers.delete(id)});
 function run(name){const entry=[...timers].find(([,item])=>item.fn.name===name);assert.ok(entry,'scheduled '+name);timers.delete(entry[0]);return entry[1].fn();}
 return {media,body,document,window,requests,streams,timers,parsed:()=>parsed,
  refresh(){listeners.get('muse:changed')({detail:'video'});return run('refresh');},
  poll(){const stream=streams.at(-1);stream.close();stream.listeners.get('error')();return run('poll');},
  visible(){listeners.get('visibilitychange')();}};
}
const answer=(status,body='login')=>({status,ok:status>=200&&status<300,text:async()=>body});
function cleared(page){
 assert.equal(page.media.paused,true);assert.equal(page.media.src,null);assert.equal(page.media.srcObject,null);assert.equal(page.media.loads,1);
 assert.equal(page.body.children.length,1);assert.equal(page.body.children[0].textContent,'请先登录');assert.equal(page.document.title,'请先登录');
 assert.equal(page.timers.size,0);assert.equal(page.streams[0].readyState,2);
}

for(const route of ['refresh','poll'])test('401 from '+route+' removes the previous account page and detaches media',async()=>{
 const page=client(),done=page[route]();page.requests[0].resolve(answer(401));await done;cleared(page);
 assert.equal(page.body.children[0].href,'/account','the existing server sign-in action is retained');
 page.visible();page.streams[0].listeners.get('error')();assert.equal(page.timers.size,0);assert.equal(page.streams.length,1);
});

for(const waitingBody of [false,true])test('a 401 from polling discards a late region '+(waitingBody?'body':'response'),async()=>{
 const page=client(),refresh=page.refresh(),body=Promise.withResolvers();let bodyRead=false;
 if(waitingBody){
  const reading=Promise.withResolvers();
  page.requests[0].resolve({...answer(200),text(){bodyRead=true;reading.resolve();return body.promise;}});await reading.promise;
 }
 const poll=page.poll();assert.equal(page.requests.length,2);page.requests[1].resolve(answer(401));await poll;cleared(page);
 if(waitingBody)body.resolve('private stale region');else page.requests[0].resolve({...answer(200),text(){bodyRead=true;return Promise.resolve('private stale region');}});
 await refresh;cleared(page);assert.equal(page.parsed(),1,'only the login response was parsed');assert.equal(bodyRead,waitingBody);
});

test('a late poll body cannot revive refreshing after a region returns 401',async()=>{
 const page=client(),poll=page.poll(),body=Promise.withResolvers(),reading=Promise.withResolvers();
 page.requests[0].resolve({status:200,ok:true,json(){reading.resolve();return body.promise;}});await reading.promise;
 const refresh=page.refresh();page.requests[1].resolve(answer(401));await refresh;cleared(page);
 body.resolve({at:4,topics:['video']});await poll;cleared(page);assert.equal(page.requests.length,2);
});

test('a 401 clears before its unreadable body and keeps a visible sign-in notice',async()=>{
 const page=client(),done=page.refresh(),body=Promise.withResolvers(),reading=Promise.withResolvers();
 page.requests[0].resolve({...answer(401),text(){reading.resolve();return body.promise;}});await reading.promise;cleared(page);
 body.reject(Error('connection ended'));await done;cleared(page);assert.equal(page.parsed(),0);
});

for(const kind of ['503','offline'])test(kind+' leaves the current account page and media intact for the next refresh',async()=>{
 const page=client(),done=page.refresh();
 if(kind==='503')page.requests[0].resolve(answer(503));else page.requests[0].reject(Error('offline'));
 await done;assert.equal(page.media.paused,false);assert.equal(page.media.src,'private.mp4');assert.ok(page.media.srcObject);
 assert.deepEqual(page.body.children,[page.media,'private cards and selection']);assert.equal(page.document.title,'private project');assert.equal(page.media.loads,0);
 assert.equal(page.timers.size,1);assert.equal(page.parsed(),0);
});

test('history events on an unquoted page preserve the account and media without an automatic read',async()=>{
 const page=client();
 for(const name of ['pageshow','popstate']){
  assert.equal(getEventListeners(page.window,name).length,1,'binds '+name);
  assert.equal(page.window.dispatchEvent(new Event(name)),true);
  assert.equal(page.timers.size,1);
  const [id,task]=[...page.timers][0];assert.equal(task.ms,0);page.timers.delete(id);task.fn();
  assert.equal(page.timers.size,0);assert.equal(page.requests.length,0);assert.equal(page.parsed(),0);
  assert.deepEqual(page.body.children,[page.media,'private cards and selection']);assert.equal(page.document.title,'private project');
  assert.equal(page.media.paused,false);assert.equal(page.media.src,'private.mp4');assert.ok(page.media.srcObject);assert.equal(page.media.loads,0);
  assert.equal(page.streams.length,1);assert.equal(page.streams[0].readyState,1);
 }
 const done=page.refresh();assert.equal(page.requests.length,1);page.requests[0].resolve(answer(503));await done;
 assert.equal(page.timers.size,1);assert.deepEqual(page.body.children,[page.media,'private cards and selection']);assert.equal(page.document.title,'private project');
 assert.equal(page.media.paused,false);assert.equal(page.media.src,'private.mp4');assert.ok(page.media.srcObject);assert.equal(page.media.loads,0);
});
