import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createCredit,parseMoneyTree} from './credit.mjs';
import {createCreditHttp} from './credit-http.mjs';
import {openCreditStore,MICROS_PER_YUAN} from './credit-store.mjs';

const FEN=MICROS_PER_YUAN/100;
const now=()=>Date.UTC(2026,11,3,4);

async function setup(t){
 const dir=await mkdtemp(join(tmpdir(),'muse-credit-transfer-')),file=join(dir,'credit.sqlite');
 const person={id:'person',username:'person'},lead={id:'lead',username:'lead'},other={id:'other',username:'other'};
 const owner={id:'owner',username:'owner'};
 const accounts={ownerId:owner.id,get:id=>[owner,person,lead,other].find(item=>item.id===id),list:()=>[owner,person,lead,other]};
 const departments=[{id:'city',parentId:'0',name:'杭州'},{id:'first',parentId:'city',name:'制作部'},{id:'next',parentId:'city',name:'编剧部'}];
 let department='first',revision=1,members=['person'];
 const organization={getSnapshot:()=>({updatedAt:String(revision),departments,accounts:{person:{departmentIds:[department]}}})};
 const tree=()=>parseMoneyTree({version:1,generated_at:now(),groups:{lead:members}});
 let store,credit;
 const open=async()=>{
  store=await openCreditStore(file,{migrate:true,now});
  credit=createCredit({store,accounts,organization,tree,now});
 };
 t.after(async()=>{store?.close();await rm(dir,{recursive:true,force:true});});
 await open();
 return {get store(){return store;},get credit(){return credit;},person,accounts,
  move(){department='next';revision++;},removeFromGroup(){members=[];},
  async restart(){store.close();store=undefined;await open();}};
}

test('a company grant has the same receipt after restart and a department change',async t=>{
 const fixture=await setup(t);
 const grant={actor:'owner',requestId:'reviewed-grant',from:'company',to:'p:person',fen:1234,via:'console',reason:'制作额度',expectedDept:'first'};
 const original=fixture.credit.transfer(grant);
 assert.deepEqual(original,{repeated:false,legs:[{from:'company',to:'d:first',micros:1234*FEN},{from:'d:first',to:'p:person',micros:1234*FEN}]});
 fixture.move();
 await fixture.restart();
 assert.deepEqual(fixture.credit.transfer(grant),{...original,repeated:true});
 assert.throws(()=>fixture.credit.transfer({...grant,expectedDept:'next'}),{code:'request_conflict',status:409});
 assert.throws(()=>fixture.credit.transfer({...grant,fen:2000}),{code:'request_conflict',status:409});
 assert.throws(()=>fixture.credit.transfer({...grant,reason:'另一笔'}),{code:'request_conflict',status:409});
 assert.throws(()=>fixture.credit.transfer({...grant,requestId:'fresh-wrong-dept'}),{code:'placement_changed',status:409});
 fixture.person.disabled=true;
 assert.deepEqual(fixture.credit.transfer(grant),{...original,repeated:true});
 assert.throws(()=>fixture.credit.transfer({...grant,requestId:'fresh-disabled',expectedDept:'next'}),{code:'recipient_unavailable',status:409});
 assert.equal(fixture.store.wallet('p:person').available,1234*FEN);
 assert.equal(fixture.store.transfers({wallet:'p:person'}).length,1);
});

test('a group replay keeps its original expected department and requires current scope',async t=>{
 const fixture=await setup(t);
 fixture.credit.transfer({actor:'owner',requestId:'fund-group',from:'company',to:'g:lead',fen:2000,via:'console'});
 const grant={actor:'lead',requestId:'group-person',from:'g:lead',to:'p:person',fen:400,via:'console',expectedDept:'first'};
 const original=fixture.credit.transfer(grant);
 fixture.move();
 await fixture.restart();
 assert.deepEqual(fixture.credit.transfer(grant),{...original,repeated:true});
 assert.throws(()=>fixture.credit.transfer({...grant,expectedDept:'next'}),{code:'request_conflict',status:409});
 assert.throws(()=>fixture.credit.transfer({...grant,actor:'other'}),{code:'forbidden',status:403});
 fixture.removeFromGroup();
 assert.throws(()=>fixture.credit.transfer(grant),{code:'forbidden',status:403});
 assert.equal(fixture.store.wallet('p:person').available,400*FEN);
});

test('older company receipts use the department recorded in the original ledger legs',async t=>{
 const fixture=await setup(t);
 const grant={actor:'owner',requestId:'old-person',from:'company',to:'p:person',fen:1000,via:'console',expectedDept:'first'};
 const old=fixture.store.transfer({requestKey:'tx:owner:old-person',actor:'owner',via:'console',legs:[
  {from:'company',to:'d:first',micros:1000*FEN},{from:'d:first',to:'p:person',micros:1000*FEN}]});
 fixture.move();
 await fixture.restart();
 assert.deepEqual(fixture.credit.transfer(grant),{...old,repeated:true});
 assert.throws(()=>fixture.credit.transfer({...grant,expectedDept:'next'}),{code:'request_conflict',status:409});
 assert.equal(fixture.store.wallet('p:person').available,1000*FEN);
});

test('a receipt lookup reaches older entries and stays within the signed-in actor and wallet scope',async t=>{
 const fixture=await setup(t),grant={actor:'owner',requestId:'old-grant-number',from:'company',to:'p:person',fen:100,via:'console',expectedDept:'first'};
 fixture.credit.transfer(grant);
 for(let index=0;index<201;index++)fixture.credit.transfer({...grant,requestId:'later-'+index,fen:1});
 const handler=createCreditHttp({credit:fixture.credit,store:fixture.store,accounts:fixture.accounts,now});
 const server=createServer((req,res)=>handler.handle(req,res,{path:new URL(req.url,'http://loopback').pathname,session:{id:req.headers['x-fixture-actor']}}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const root='http://127.0.0.1:'+server.address().port+'/api/muse/credit/transfers?wallet=p%3Aperson&limit=200';
 const read=(actor,requestId)=>fetch(root+(requestId?'&request_id='+requestId:''),{headers:{'x-fixture-actor':actor}});
 const list=await (await read('owner')).json();
 assert.equal(list.items.length,200);
 assert.ok(list.items.every(item=>item.requestKey!=='tx:owner:'+grant.requestId));
 const exact=await (await read('owner',grant.requestId)).json();
 assert.deepEqual(exact.items.map(({actor,from,to,fen})=>[actor,from,to,fen]),[['owner','d:first','p:person',100]]);
 assert.deepEqual((await (await read('person',grant.requestId)).json()).items,[]);
 assert.equal((await read('other',grant.requestId)).status,403);
});
