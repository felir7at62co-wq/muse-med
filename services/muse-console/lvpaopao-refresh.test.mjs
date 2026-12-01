import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

test('the login window appears when the first screenshot arrives and form input survives its removal',()=>{
 const picture={hidden:true};
 const img=Object.assign(new EventTarget(),{
  dataset:{source:'/console/data/lvpaopao/screen',refresh:'20'},
  closest:()=>picture,
  hasAttribute:()=>false,
 });
 const cookie={value:''};
 const document={hidden:false,querySelector:()=>img,querySelectorAll:()=>[cookie]};
 let reloads=0, timer;
 const location={href:'https://console.example.test/console/data?view=settings',reload:()=>{reloads+=1;}};
 const script=readFileSync(new URL('./assets/lvpaopao.js',import.meta.url),'utf8');
 runInNewContext(script,{document,location,URL,setInterval:(refresh,period)=>{
  assert.equal(period,20_000);
  timer=refresh;
  return 7;
 },clearInterval:id=>{assert.equal(id,7);timer=undefined;}});

 assert.match(img.src,/^\/console\/data\/lvpaopao\/screen\?t=\d+$/);
 img.dispatchEvent(new Event('error'));
 assert.equal(picture.hidden,true);
 assert.equal(reloads,0);
 timer();
 img.dispatchEvent(new Event('load'));
 assert.equal(picture.hidden,false);

 cookie.value='test-session';
 timer();
 img.dispatchEvent(new Event('error'));
 assert.equal(picture.hidden,true);
 assert.equal(reloads,0);
 assert.equal(cookie.value,'test-session');

 cookie.value='';
 timer();
 img.dispatchEvent(new Event('error'));
 assert.equal(reloads,1);
 assert.equal(timer,undefined);
});
