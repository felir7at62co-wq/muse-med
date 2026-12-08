/** The desktop presence script against a minimal page: when its notice appears, what it says, and that it leaves the page usable. */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import vm from 'node:vm';

const script=await readFile(new URL('./desktop-presence.js',import.meta.url),'utf8');
const flush=()=>new Promise(resolve=>setImmediate(resolve));

/** @param {string} tag Element name. @returns {object} A page element that records what the script gives it. */
function element(tag){
 return {tag,children:[],style:{},attributes:{},hidden:false,textContent:'',
  setAttribute(name,value){this.attributes[name]=value;},
  append(...items){this.children.push(...items);for(const item of items)item.parent=this;},
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(child=>child!==this);this.parent=undefined;},
  addEventListener(){},getBoundingClientRect(){return {bottom:40};}};
}

/**
 * @param {object} t Test context that owns the mocked timers.
 * @param {Array<object|string>} answers Status answers in order, the last one repeating: `{status,json}` or `'fail'` for a network error.
 * @returns {{body:object,notice:()=>object|undefined,tick:(ms:number)=>Promise<void>,fetches:()=>number}} The page and a clock.
 */
function openPage(t,answers){
 t.mock.timers.enable({apis:['setInterval','setTimeout','Date'],now:Date.UTC(2026,11,8,10,0,0)});
 const body=element('body'),head=element('head');let calls=0;
 const document={currentScript:{src:'https://muse.test/desktop/device/desktop-presence.js',dataset:{name:'剪辑电脑'}},head,body,hidden:false,
  createElement:element,querySelector:()=>null,addEventListener(){}};
 const fetch=async()=>{
  const answer=answers[Math.min(calls++,answers.length-1)];
  if(answer==='fail')throw new TypeError('network down');
  return {ok:answer.status===200,status:answer.status,type:'basic',json:async()=>answer.json};
 };
 vm.runInNewContext(script,{document,window:{addEventListener(){}},addEventListener(){},location:{href:'https://muse.test/desktop/device/'},
  MutationObserver:class{observe(){}disconnect(){}},fetch,URL,AbortController,setTimeout,clearTimeout,setInterval,clearInterval,Date});
 const notice=()=>body.children.find(child=>child.attributes?.role==='dialog');
 const tick=async ms=>{t.mock.timers.tick(ms);await flush();};
 return {body,notice,tick,fetches:()=>calls};
}
const online={status:200,json:{state:'online'}},offline={status:200,json:{state:'offline'}};

test('a computer that drops for one check shows nothing, and two checks show a reconnecting bar that leaves the page usable',async t=>{
 const page=openPage(t,[online,offline,offline,online]);await flush();
 assert.equal(page.notice(),undefined);
 await page.tick(5000);assert.equal(page.notice(),undefined,'one offline answer is a blip');
 await page.tick(5000);
 const bar=page.notice();
 assert.ok(bar);assert.equal(bar.attributes['aria-modal'],'false');assert.equal(bar.attributes['aria-label'],'Muse 连接状态');
 assert.match(bar.children[0].textContent,/^正在重新连接 剪辑电脑…（已 5 秒，上次在线 \d{2}:\d{2}）$/u);
 assert.equal(bar.style.position,'fixed');assert.equal(bar.tagName,undefined);assert.equal(bar.tag,'div','a bar, not a modal dialog element');
 await page.tick(3000);assert.match(bar.children[0].textContent,/已 8 秒/u,'the elapsed seconds keep counting');
 await page.tick(2000);assert.equal(page.notice(),undefined,'the bar goes when the computer is online again');
});

test('a computer that has been offline for three minutes is reported as not running',async t=>{
 const page=openPage(t,[online,offline]);await flush();
 await page.tick(5000);await page.tick(5000);assert.match(page.notice().children[0].textContent,/^正在重新连接/u);
 await page.tick(190000);
 const bar=page.notice();
 assert.equal(bar.children[0].textContent,'您的电脑上的 Muse 未启动');
 assert.match(bar.children[1].textContent,/请在 剪辑电脑 上打开 Muse，并登录同一账号.*上次在线 \d{2}:\d{2}。$/u);
});

test('a computer never seen online by the page is reported as not running after two checks',async t=>{
 const page=openPage(t,[offline]);await flush();
 assert.equal(page.notice(),undefined,'the first answer is a blip');
 await page.tick(5000);assert.equal(page.notice().children[0].textContent,'您的电脑上的 Muse 未启动');
});

test('three failed status answers in a row show the unavailable notice and an answer clears it',async t=>{
 const page=openPage(t,[online,'fail','fail','fail',online]);await flush();
 await page.tick(5000);await page.tick(5000);assert.equal(page.notice(),undefined,'two failures are still a blip');
 await page.tick(5000);assert.equal(page.notice().children[0].textContent,'暂时无法连接 Muse，正在重试');
 await page.tick(5000);assert.equal(page.notice(),undefined);
});

test('an expired login shows at once with the sign-in link',async t=>{
 const page=openPage(t,[{status:401,json:{}}]);await flush();
 const bar=page.notice();
 assert.equal(bar.children[0].textContent,'Muse 登录已失效');
 assert.equal(bar.children[2].children[0].hidden,true);assert.equal(bar.children[2].children[1].hidden,false);
});
