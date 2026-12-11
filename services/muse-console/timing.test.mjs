import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {timeGateway,SUMMARY_REUSE_MS} from './timing.mjs';

const fakeRes=()=>{
 const res={headersSent:false,headers:{},head:null,setHeader(name,value){this.headers[name]=value;},writeHead(code,extra){this.head={code,...this.headers,...extra};this.headersSent=true;}};
 return res;
};

function ledger(){
 const calls=[];
 return {calls,gateway:{
  async viewer(){calls.push('viewer');return {state:'signed-in'};},
  async credit(session,path,{method='GET'}={}){calls.push(method+' '+path);return {status:200,body:{rows:[{key:'u1',fen:calls.length}]}};},
 }};
}

// A gateway whose answers wait until the test lets them go, read against a clock the test moves.
function held(){
 let time=0;
 const waiting=new Map(),release=name=>{waiting.get(name)();waiting.delete(name);};
 const later=(name,value)=>new Promise(resolve=>waiting.set(name,()=>resolve(value)));
 const gateway={viewer:()=>later('viewer',{state:'signed-in'}),credit:(session,path)=>later(path,{status:200,body:{rows:[]}})};
 const settle=()=>new Promise(resolve=>setImmediate(resolve));
 return {gateway,clock:()=>time,at:ms=>{time=ms;},release,settle};
}

test('a response head says how long each gateway read was in flight, reads made together counted once',async()=>{
 const fake=held(),timing=timeGateway(fake.gateway,{clock:fake.clock}),res=fakeRes();
 const wallets=['/api/muse/credit/wallets','/api/muse/credit/wallets?x=1'],sum='/api/muse/credit/summary?by=account&who=all&from=1&to='+(Date.now()+1);
 const done=timing.serve(res,async()=>{
  await timing.gateway.viewer('cookie');
  await Promise.all([...wallets.map(path=>timing.gateway.credit('s',path)),timing.gateway.credit('s',sum)]);
  fake.at(40);
  res.writeHead(200,{'content-type':'text/html'});
 });
 fake.at(5);fake.release('viewer');await fake.settle();
 fake.at(15);fake.release(wallets[0]);await fake.settle();
 fake.at(25);fake.release(wallets[1]);await fake.settle();
 fake.at(30);fake.release(sum);
 await done;
 assert.equal(res.head['server-timing'],'gw;dur=30.0, gw-viewer;dur=5.0, gw-wallets;dur=20.0, gw-summary;dur=25.0, total;dur=40.0');
 assert.equal(res.head['content-type'],'text/html');
});

test('one session\'s spending totals are reused for 30 seconds, never across sessions, past windows or a money movement',async()=>{
 let clock=1_800_000_000_000;
 const {calls,gateway}=ledger(),timing=timeGateway(gateway,{now:()=>clock});
 const month=at=>'/api/muse/credit/summary?by=account&who=all&from=1700000000000&to='+(at+1);
 const read=(session,path)=>timing.serve(fakeRes(),()=>timing.gateway.credit(session,path)).then(()=>calls.length);
 const asked=()=>calls.filter(call=>call.includes('/summary')).length;
 await read('s',month(clock));
 clock+=10_000;
 const answers=[];
 await timing.serve(fakeRes(),async()=>{answers.push(await timing.gateway.credit('s',month(clock)));answers.push(await timing.gateway.credit('s',month(clock)));});
 assert.equal(asked(),1,'the same window ending now, ten seconds later, is reused');
 answers[0].body.rows[0].fen=-1;
 assert.notEqual(answers[1].body.rows[0].fen,-1,'each reuse is its own copy');
 await read('other',month(clock));
 assert.equal(asked(),2,'another session asks the ledger');
 await read('s','/api/muse/credit/summary?by=account&who=all&from=1700000000000&to=1701000000000');
 await read('s','/api/muse/credit/summary?by=account&who=all&from=1700000000000&to=1702000000000');
 assert.equal(asked(),4,'windows that ended earlier keep their own end');
 clock+=SUMMARY_REUSE_MS;
 await read('s',month(clock));
 assert.equal(asked(),5,'after 30 seconds the ledger is asked again');
 await timing.serve(fakeRes(),()=>timing.gateway.credit('s','/api/muse/credit/transfer',{method:'POST',body:{}}));
 await read('s',month(clock));
 assert.equal(asked(),6,'a money movement drops what was kept');
 const res=fakeRes();
 await timing.serve(res,async()=>{await timing.gateway.credit('s',month(clock));res.writeHead(200);});
 assert.match(res.head['server-timing'],/summary-reused;desc="1"/);
 assert.doesNotMatch(res.head['server-timing'],/gw-summary/,'a reused answer waited for nothing');
});

test('a page leaves one line with its time, the gateway wait and the database time, and nothing that names a person',async()=>{
 const fake=held(),lines=[],db=new DatabaseSync(':memory:');
 const timing=timeGateway(fake.gateway,{clock:fake.clock,log:line=>lines.push(JSON.parse(line))});
 const answer=(method,url)=>Object.assign(new EventEmitter(),fakeRes(),{req:{method,url}});
 const res=answer('GET','/console/records?range=month&kind=language&person=u3');
 const done=timing.serve(res,async()=>{
  await timing.gateway.viewer('cookie');
  // Long enough in SQLite to show in whole milliseconds.
  db.prepare('WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n LIMIT 300000) SELECT sum(x) total FROM n').get();
  res.writeHead(200,{'content-type':'text/html; charset=utf-8'});
 });
 fake.at(40);fake.release('viewer');
 await done;
 fake.at(60);res.emit('finish');
 assert.ok(lines[0].db_ms>=1,'the statement counts');
 assert.deepEqual({...lines[0],db_ms:0},{level:'info',code:'page_time',path:'/console/records',range:'month',kind:'language',status:200,ms:60,gateway_ms:40,db_ms:0});
 for(const [method,type] of [['GET','application/json'],['POST','text/html']]){
  const other=answer(method,'/console/api');
  await timing.serve(other,async()=>other.writeHead(200,{'content-type':type}));
  other.emit('finish');
 }
 assert.equal(lines.length,1,'only a page is logged');
 db.close();
});

test('outside a request nothing is timed or reused',async()=>{
 const {calls,gateway}=ledger(),timing=timeGateway(gateway);
 const path='/api/muse/credit/summary?by=kind&who=all&from=1&to='+(Date.now()+1);
 await timing.gateway.credit('s',path);await timing.gateway.credit('s',path);
 assert.equal(calls.length,2);
});
