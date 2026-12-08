/**
 * The feedback box keeps an unsent draft for the tab: its text, its type and the names of its files (assets/feedback.js).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('./assets/feedback.js',import.meta.url),'utf8');

/** A page with the composer, the way the script finds it, and the tab's storage. */
function open({stored={},clientWidth=800}={}){
 const storage=new Map(Object.entries(stored));
 const node=(extra={})=>({style:{},value:'',textContent:'',disabled:false,checked:false,children:[],listeners:{},addEventListener(name,handler){(this.listeners[name]??=[]).push(handler);},
  replaceChildren(...items){this.children=items;},append(){},setAttribute(){},focus(){},...extra});
 const text=node({scrollHeight:60,clientWidth}),note=node(),chips=node(),button=node(),picker=node({files:[],type:'file'}),rid=node({value:'draft'});
 const choice=node({value:'bug',checked:false});
 const form=node({action:'/console/feedback',classList:{add(){},remove(){}},contains:()=>false,querySelector(selector){
  if(selector==='textarea[name=text]')return text;
  if(selector==='input[type=file]')return picker;
  if(selector==='.cmpf')return chips;
  if(selector==='.cmpn')return note;
  if(selector==='button[type=submit]')return button;
  if(selector==='input[name=rid]')return rid;
  if(selector==='input[name=category]:checked')return choice.checked?choice:null;
  if(selector.startsWith('input[name=category][value='))return choice;
  return null;
 }});
 const observers=[];
 const sandbox={location:{pathname:'/console/feedback',search:''},sessionStorage:{getItem:key=>storage.has(key)?storage.get(key):null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},
  document:{querySelector:selector=>selector==='form[data-composer]'?form:null,addEventListener(){},createElement:()=>node(),dispatchEvent(){}},
  window:null,CSS:{escape:value=>value},crypto:{getRandomValues:array=>array},FileReader:class{},fetch:async()=>({}),CustomEvent:class{},URLSearchParams,
  ResizeObserver:class{constructor(callback){observers.push(callback);}observe(){}}};
 sandbox.window=sandbox;
 runInNewContext(source,sandbox);
 return {storage,text,note,choice,chips,observers,sandbox,picker};
}

test('a draft that had files says which ones to add again, with their sizes',()=>{
 const stored=JSON.stringify({text:'没发出去的话',category:'bug',files:[{name:'屏幕截图.png',size:100352},{name:'日志.txt',size:512}]});
 const page=open({stored:{'muse-feedback-draft':stored}});
 assert.equal(page.text.value,'没发出去的话');
 assert.match(page.note.textContent,/^上次没发出去的内容还在，确认后再发。附件不会跟着保存，要重新添加：屏幕截图\.png（98 KB）、日志\.txt（1 KB）。$/);
});

test('a draft without files keeps the plain sentence, and a damaged one starts an empty box',()=>{
 const plain=open({stored:{'muse-feedback-draft':JSON.stringify({text:'只有字',category:'bug'})}});
 assert.equal(plain.note.textContent,'上次没发出去的内容还在，确认后再发。');
 const broken=open({stored:{'muse-feedback-draft':'{坏的'}});
 assert.equal(broken.text.value,'');
 assert.equal(broken.note.textContent,'');
});

test('typing keeps the text and the names of the files, and the box is sized again when its width changes',()=>{
 const page=open({clientWidth:800});
 page.text.value='两行的话';
 for(const handler of page.text.listeners.input)handler();
 const kept=JSON.parse(page.storage.get('muse-feedback-draft'));
 assert.deepEqual([kept.text,kept.category,kept.files],['两行的话','',[]]);
 assert.equal(page.text.style.height,'60px');
 // The window gets narrow: the same words wrap to a second line, so the box needs more height.
 page.text.scrollHeight=96;page.text.clientWidth=420;
 for(const callback of page.observers)callback();
 assert.equal(page.text.style.height,'96px');
 // A resize that leaves the width alone does nothing.
 page.text.scrollHeight=150;
 for(const callback of page.observers)callback();
 assert.equal(page.text.style.height,'96px');
});
