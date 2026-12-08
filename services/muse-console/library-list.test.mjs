/**
 * The library list keeps what was searched for the tab, and a script's page leads back to it (assets/library.js).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('./assets/library.js',import.meta.url),'utf8');

/** Run the script on a page, with the storage a tab has and the links the page offers. */
function visit({pathname,search='',stored={},links=[]}){
 const storage=new Map(Object.entries(stored));
 const sandbox={location:{pathname,search},sessionStorage:{getItem:key=>storage.has(key)?storage.get(key):null,setItem:(key,value)=>storage.set(key,value)},
  document:{currentScript:null,querySelectorAll:()=>links}};
 sandbox.window=sandbox;
 runInNewContext(source,sandbox);
 return storage;
}
const link=()=>({attrs:{},setAttribute(name,value){this.attrs[name]=value;}});

test('the list remembers its query and a script page links back to it',()=>{
 const storage=visit({pathname:'/console/scripts',search:'?q=%E7%94%B2&status=final&category=ai'});
 assert.equal(storage.get('muse-scripts-list'),'?q=%E7%94%B2&status=final&category=ai');
 const back=link(),sidebar=link();
 visit({pathname:'/console/scripts/158',stored:Object.fromEntries(storage),links:[back,sidebar]});
 assert.equal(back.attrs.href,'/console/scripts?q=%E7%94%B2&status=final&category=ai');
 assert.equal(sidebar.attrs.href,back.attrs.href,'the sidebar entry goes back to the same search');
});

test('a list opened with nothing searched leaves the links plain, and a stored value that is not a plain query is never used',()=>{
 const empty=visit({pathname:'/console/scripts',search:''});
 const plain=link();
 visit({pathname:'/console/scripts/158',stored:Object.fromEntries(empty),links:[plain]});
 assert.equal(plain.attrs.href,undefined);
 for(const stored of ['?q=<script>','?a=b c','//evil.example/x','?"onmouseover="x']){
  const bad=link();
  visit({pathname:'/console/scripts/158',stored:{'muse-scripts-list':stored},links:[bad]});
  assert.equal(bad.attrs.href,undefined,stored);
 }
});

test('a page that is not the library does nothing and a tab without storage still works',()=>{
 const links=[link()];
 assert.equal(visit({pathname:'/console/tasks',search:'?x=1',links}).size,0);
 assert.equal(links[0].attrs.href,undefined);
 const noStorage={location:{pathname:'/console/scripts/158',search:''},document:{currentScript:null,querySelectorAll:()=>links},sessionStorage:{getItem(){throw new Error('blocked');},setItem(){throw new Error('blocked');}}};
 noStorage.window=noStorage;
 assert.doesNotThrow(()=>runInNewContext(source,noStorage));
});
