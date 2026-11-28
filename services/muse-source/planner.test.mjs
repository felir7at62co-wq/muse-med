import test from 'node:test';
import assert from 'node:assert/strict';
import {RequestError,createRequest,dayOf,describeRequest,parseRequest} from './planner.mjs';
import {T0,DAY,memoryStore} from './fixtures.mjs';

const alice={id:'acc-alice',name:'alice'};
const bob={id:'acc-bob',name:'bob'};
const input={platform:'hongguo',workId:'770',quality:'auto',purpose:'view'};
const view={now:T0,link:key=>`https://tos.example/${key}`,linkSeconds:3600};

function stored(store,episode,extra={}){
 return store.addObject({platform:'hongguo',workId:'770',episode,width:720,height:1280,shortEdge:720,bytes:10,sha256:`h${episode}`.padEnd(64,'0'),tosKey:`k/${episode}`,
  createdAt:T0,expiresAt:T0+30*DAY,...extra});
}

test('parseRequest accepts a whole work and a sorted episode list and rejects everything else', ()=>{
 assert.deepEqual(parseRequest({workId:'770'},300),{platform:'hongguo',workId:'770',episodes:null,quality:'auto',purpose:'view'});
 assert.deepEqual(parseRequest({workId:'770',episodes:[3,1,2],quality:'720p',purpose:'transcribe'},300).episodes,[1,2,3]);
 for(const bad of [null,[],{workId:'x1'},{workId:'7',episodes:[]},{workId:'7',episodes:[1,1]},{workId:'7',episodes:[0]},{workId:'7',quality:'4k'},{workId:'7',platform:'douyin'},
  {workId:'7',purpose:'x'},{workId:'7',extra:1},{workId:'7',episodes:Array.from({length:4},(_,i)=>i+1)}]){
  assert.throws(()=>parseRequest(bad,3),error=>error instanceof RequestError&&error.status===400,JSON.stringify(bad));
 }
});

test('dayOf resets at midnight China time', ()=>{
 assert.equal(dayOf(Date.UTC(2026,10,28,15,59,59)),'2026-11-28');
 assert.equal(dayOf(Date.UTC(2026,10,28,16,0,0)),'2026-11-29');
});

test('stored episodes are free, running ones are joined, new ones count against the allowance', ()=>{
 const store=memoryStore();
 stored(store,1);
 store.addWant({platform:'hongguo',workId:'770',episode:2,quality:'auto',priority:0,account:bob.id,at:T0});
 const made=createRequest(store,{account:alice,input,episodes:[1,2,3,4],title:'T',now:T0});
 assert.deepEqual({hits:made.hits,joined:made.joined,queued:made.queued,skipped:made.skipped},{hits:1,joined:1,queued:2,skipped:0});
 assert.equal(store.usedOn(alice.id,dayOf(T0)),2);
 const described=describeRequest(store,store.request(made.id),view);
 assert.deepEqual(described.episodes.map(e=>e.state),['ready','queued','queued','queued']);
 assert.equal(described.episodes[0].url,'https://tos.example/k/1');
 assert.equal(described.state,'preparing');
});

test('the daily allowance skips the rest in order, and hits never count', ()=>{
 const store=memoryStore();
 store.setSetting('perPersonDaily',2,'admin',T0);
 stored(store,1);
 const made=createRequest(store,{account:alice,input,episodes:[1,2,3,4,5],title:null,now:T0});
 assert.deepEqual({hits:made.hits,queued:made.queued,skipped:made.skipped},{hits:1,queued:2,skipped:2});
 const again=createRequest(store,{account:alice,input,episodes:[3,4,5],title:null,now:T0});
 assert.equal(again.queued,0);
 assert.equal(again.joined,1);
 assert.equal(again.skipped,2);
 const tomorrow=createRequest(store,{account:alice,input,episodes:[4,5],title:null,now:T0+DAY});
 assert.equal(tomorrow.queued,2);
 const states=describeRequest(store,store.request(made.id),view).episodes.map(e=>e.state);
 assert.deepEqual(states,['ready','queued','queued','skipped','skipped']);
});

test('Bot accounts use their own allowance and queue first', ()=>{
 const store=memoryStore();
 store.setSetting('botAccounts',[bob.id],'admin',T0);
 store.setSetting('perPersonDaily',1,'admin',T0);
 const person=createRequest(store,{account:alice,input,episodes:[1,2],title:null,now:T0});
 const bot=createRequest(store,{account:bob,input:{...input,workId:'771'},episodes:[1,2,3],title:null,now:T0});
 assert.equal(person.queued,1);
 assert.equal(bot.queued,3);
 assert.equal(store.want('hongguo','771',1,'auto').priority,100);
 assert.equal(store.want('hongguo','770',1,'auto').priority,0);
});

test('a Bot joining a person\'s running download raises its priority', ()=>{
 const store=memoryStore();
 store.setSetting('botAccounts',[bob.id],'admin',T0);
 createRequest(store,{account:alice,input,episodes:[1],title:null,now:T0});
 createRequest(store,{account:bob,input,episodes:[1],title:null,now:T0});
 assert.equal(store.want('hongguo','770',1,'auto').priority,100);
});

test('quality: a 720p file serves auto and 720p but not 1080p; an auto want is not served by nothing', ()=>{
 const store=memoryStore();
 stored(store,1);
 const auto=createRequest(store,{account:alice,input:{...input,quality:'auto'},episodes:[1],title:null,now:T0});
 const p720=createRequest(store,{account:alice,input:{...input,quality:'720p'},episodes:[1],title:null,now:T0});
 const p1080=createRequest(store,{account:alice,input:{...input,quality:'1080p'},episodes:[1],title:null,now:T0});
 assert.equal(auto.hits,1);
 assert.equal(p720.hits,1);
 assert.equal(p1080.hits,0);
 assert.equal(p1080.queued,1);
});

test('expired objects are not reused and a final failure is shown with its code', ()=>{
 const store=memoryStore();
 stored(store,1,{expiresAt:T0-1});
 const made=createRequest(store,{account:alice,input,episodes:[1],title:null,now:T0});
 assert.equal(made.hits,0);
 store.failWant(store.want('hongguo','770',1,'auto'),{code:'source_unavailable',message:'no source',retryAt:null});
 const described=describeRequest(store,store.request(made.id),view);
 assert.deepEqual(described.episodes[0],{episode:1,state:'failed',code:'source_unavailable',error:'no source'});
 assert.equal(described.state,'partial');
});

test('a request whose episodes all got skipped says so', ()=>{
 const store=memoryStore();
 store.setSetting('perPersonDaily',0,'admin',T0);
 const made=createRequest(store,{account:alice,input,episodes:[1,2],title:null,now:T0});
 assert.equal(describeRequest(store,store.request(made.id),view).state,'skipped');
});
