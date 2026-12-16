import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const script=readFileSync(new URL('./assets/workbench.js',import.meta.url),'utf8');
const KEY='muse-console.workbench.columns';

// The page's outer `.wb`, its live region and three drag handles; measured text and layout are checked in Chrome separately.
function page(stored={}){
 const storage=new Map(Object.entries(stored)),listeners=new Map(),observers=[];
 const attributes=()=>{const map=new Map();return {getAttribute:name=>map.get(name)??null,setAttribute:(name,value)=>map.set(name,String(value)),removeAttribute:name=>map.delete(name),hasAttribute:name=>map.has(name)};};
 const card={clientWidth:1200};
 const handles=[1,2,3].map(n=>{const handle={...attributes(),dataset:{cut:String(n)},focused:false,focus(){this.focused=true;},setPointerCapture(){}};handle.closest=selector=>selector==='.wcut'?handle:selector==='.vc'?card:null;return handle;});
 const vars=new Map(),region={};
 const wb={...attributes(),style:{setProperty:(name,value)=>vars.set(name,value),removeProperty:name=>vars.delete(name)},
  querySelector:selector=>selector==='[data-live-part]'?region:null,
  querySelectorAll:selector=>selector==='.wcut'?handles:[]};
 const document={querySelector:selector=>selector==='.wb'?wb:null,addEventListener:(name,fn)=>listeners.set(name,fn)};
 class MutationObserver{constructor(fn){this.fn=fn;observers.push(this);}observe(target){this.target=target;}}
 const localStorage={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,String(value)),removeItem:key=>storage.delete(key)};
 runInNewContext(script,{document,window:{MutationObserver},MutationObserver,localStorage,requestAnimationFrame:fn=>fn(),JSON,Math,Number});
 const fire=(name,event)=>listeners.get(name)({preventDefault(){},button:0,pointerId:1,...event});
 return {wb,vars,handles,storage,card,observers,fire,
  key:(n,key)=>fire('keydown',{target:handles[n-1],key}),
  drag:(n,from,to)=>{fire('pointerdown',{target:handles[n-1],clientX:from});fire('pointermove',{clientX:to});fire('pointerup',{});},
  dblclick:n=>fire('dblclick',{target:handles[n-1]}),
  saved:()=>JSON.parse(storage.get(KEY)??'null'),
  values:()=>handles.map(handle=>Number(handle.getAttribute('aria-valuenow')))};
}

test('the blocks open at their default widths and the handles show',()=>{
 const tab=page();
 assert.equal(tab.vars.size,0,'the stylesheet defaults stand');
 assert.equal(tab.wb.getAttribute('data-wcols'),'','the handles show only once the script runs');
 assert.deepEqual(tab.values(),[168,236,340]);
 assert.equal(tab.saved(),null);
});

test('a handle moves its two neighbours in steps of 12 by keyboard and by pointer, and the widths are kept for the next page',()=>{
 const tab=page();
 tab.key(2,'ArrowRight');
 assert.deepEqual(Object.fromEntries(tab.vars),{'--wa':'180px','--wv':'224px','--wr':'340px'},'handle 2 trades between the assets and the video');
 assert.deepEqual(tab.saved(),{a:180,v:224,r:340});
 tab.drag(1,500,440);
 assert.equal(tab.vars.get('--wa'),'240px');
 tab.drag(1,500,400);
 assert.equal(tab.vars.get('--wa'),'244px','handle 1 widens the assets out of the prompt, which keeps 320 of a 1200 card');
 assert.equal(tab.handles[0].getAttribute('aria-valuetext'),'244 像素');
 tab.drag(3,0,-1000);
 assert.deepEqual([tab.vars.get('--wv'),tab.vars.get('--wr')],['184px','380px'],'the video stops at its narrowest');
 const next=page(Object.fromEntries(tab.storage));
 assert.deepEqual(Object.fromEntries(next.vars),{'--wa':'244px','--wv':'184px','--wr':'380px'});
 assert.deepEqual(next.values(),[244,184,380]);
});

test('a live update keeps dragged widths and the handles current',()=>{
 const tab=page();
 tab.key(3,'ArrowLeft');
 assert.equal(tab.observers.length,1);
 for(const handle of tab.handles)handle.setAttribute('aria-valuenow','0');
 tab.observers[0].fn([]);
 assert.deepEqual(Object.fromEntries(tab.vars),{'--wa':'168px','--wv':'224px','--wr':'352px'});
 assert.deepEqual(tab.values(),[168,224,352]);
});

test('a double-click goes back to the defaults and forgets the kept widths; a damaged entry is ignored',()=>{
 const tab=page({[KEY]:JSON.stringify({a:200,v:300,r:400})});
 assert.equal(tab.vars.get('--wv'),'300px');
 tab.dblclick(2);
 assert.equal(tab.vars.size,0);
 assert.equal(tab.storage.has(KEY),false);
 for(const damaged of ['{','{"a":"x"}','null'])assert.equal(page({[KEY]:damaged}).vars.size,0);
 assert.deepEqual(Object.fromEntries(page({[KEY]:JSON.stringify({a:1,v:9999,r:300})}).vars),{'--wa':'96px','--wv':'520px','--wr':'300px'},'a kept width outside its range is brought back into it');
});

test('删除本集 asks in place, turns itself off and moves focus to 取消; closing the popover puts it back',()=>{
 const tab=page(),cancel={focused:false,focus(){this.focused=true;}},ask={hidden:true};
 const form={classList:{contains:name=>name==='wepform'},querySelector:selector=>({'.wepask':ask,'.wepcancel':cancel,'.wepdel':button})[selector]};
 const button={disabled:false,form,closest:selector=>selector==='.wepform .wepdel'?button:null};
 let prevented=false;
 tab.fire('click',{target:button,preventDefault(){prevented=true;}});
 assert.deepEqual([prevented,ask.hidden,button.disabled,cancel.focused],[true,false,true,true],'the popover of its own does not open');
 tab.fire('toggle',{target:form,newState:'closed'});
 assert.deepEqual([ask.hidden,button.disabled],[true,false]);
 const made={...button,disabled:true,closest:()=>made};let again=false;
 tab.fire('click',{target:made,preventDefault(){again=true;}});
 assert.equal(again,false,'an episode that has had a clip made has nothing to ask');
});
