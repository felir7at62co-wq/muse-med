import test from 'node:test';
import assert from 'node:assert/strict';
import {createAuditLog,answerResult,errorResult,codeOf} from './audit-log.mjs';

function journal(options={}){
 const lines=[],timers=[];
 const log=createAuditLog({write:line=>lines.push(JSON.parse(line)),schedule:(run,ms)=>timers.push({run,ms}),...options});
 return {log,lines,timers,tick:()=>timers.shift().run()};
}

test('401s of one reason, method and path are counted into one line per window, and a new window starts with the next refusal',()=>{
 const {log,lines,timers,tick}=journal();
 for(let i=0;i<5;i++)log.unauthorized({reason:'no_cookie',path:'/console/usage',method:'GET'});
 log.unauthorized({reason:'no_cookie',path:'/console/usage',method:'POST'});
 log.unauthorized({reason:'session_rejected',path:'/console/usage',method:'GET'});
 assert.equal(timers.length,1,'one timer per window');assert.equal(timers[0].ms,60_000);
 tick();
 assert.deepEqual(lines.map(({reason,method,path,count,window_s})=>[reason,method,path,count,window_s]),[
  ['no_cookie','GET','/console/usage',5,60],['no_cookie','POST','/console/usage',1,60],['session_rejected','GET','/console/usage',1,60]]);
 log.unauthorized({reason:'no_cookie',path:'/console/usage',method:'GET'});
 assert.equal(timers.length,1);tick();
 assert.equal(lines.at(-1).count,1);
});

test('a 401 line keeps codes, methods and paths plain and bounded',()=>{
 const {log,lines,tick}=journal({maxKeys:2});
 log.unauthorized({reason:'Session Rejected; drop',path:'/console/'+'x'.repeat(300),method:'DELETE'});
 log.unauthorized({reason:'account_disabled',path:'/console/a',method:'GET'});
 log.unauthorized({reason:'account_disabled',path:'/console/b',method:'GET'});
 log.unauthorized({reason:'account_disabled',path:'/console/c',method:'GET'});
 tick();
 assert.deepEqual(lines.map(({reason,method,path,count})=>[reason,method,path.length>40?path.length:path,count]),[
  ['unknown','OTHER',120,1],['account_disabled','GET','/console/a',1],['account_disabled','GET','(other)',2]]);
});

test('an action line carries ids, the action, its result and fen, and drops anything that is not an id',()=>{
 const {log,lines}=journal();
 log.action({actor:'u0',target:'p:u3',action:'credit_give',result:'ok',from:'d:d1',to:'p:u3',fen:500});
 log.action({actor:'u0',target:'丙 <u3>',action:'Account Disable',result:'refused:forbidden'});
 assert.deepEqual(lines,[
  {level:'info',code:'console_admin_action',actor:'u0',target:'p:u3',action:'credit_give',result:'ok',from:'d:d1',to:'p:u3',fen:500},
  {level:'info',code:'console_admin_action',actor:'u0',target:'unknown',action:'unknown',result:'refused:forbidden'}]);
});

test('a journal that cannot be written loses its line and nothing else',()=>{
 const timers=[];
 const log=createAuditLog({write:()=>{throw Error('journal unavailable');},schedule:run=>timers.push(run)});
 assert.doesNotThrow(()=>log.action({actor:'u0',target:'u3',action:'account_disable',result:'ok'}));
 log.unauthorized({reason:'no_cookie',path:'/console',method:'GET'});
 assert.doesNotThrow(()=>timers[0]());
});

test('results name the gateway\'s code or the thrown one, refused below 500 and failed otherwise',()=>{
 assert.equal(answerResult({status:201,body:{}}),'ok');
 assert.equal(answerResult({status:403,body:{error:{code:'administrator_protected'}}}),'refused:administrator_protected');
 assert.equal(answerResult({status:409,body:{code:'request_conflict'}}),'refused:request_conflict');
 assert.equal(answerResult({status:400,body:{code:'Bad code!'}}),'refused:http_400');
 assert.equal(errorResult(Object.assign(Error('one_lead'),{status:400})),'refused:one_lead');
 assert.equal(errorResult(Object.assign(Error('gateway_unreachable'),{status:502})),'failed:gateway_unreachable');
 assert.equal(errorResult(Error('database is locked')),'failed:unknown');
 assert.equal(codeOf(undefined),'unknown');
});
