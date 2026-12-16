import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {registerHooks} from 'node:module';
import {mkdtempSync,readFileSync,readdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {createCreditStore} from './credit-store.mjs';
import {createCredit} from './credit.mjs';
import {createAsrService} from './asr-service.mjs';

// Inject an interruption only in the test module, outside the provider error handler.
async function factory(stage,flash){
 if(!['receipt','booked'].includes(stage))return createAsrService;
 const target=new URL('./asr-service.mjs?'+stage+'-'+flash,import.meta.url);
 const hook=registerHooks({load(url,context,next){
  const entry=next(url,context);
  if(url!==target.href)return entry;
  const source=String(entry.source),cut="throw Error('test interruption');";
  const marker=flash?(stage==='receipt'?'// Settlement and cleanup':'\n  await cleanup(job,job.account,job.id);\n }'):'settled(account,job);';
  assert.ok(source.includes(marker));
  return {...entry,source:source.replaceAll(marker,!flash&&stage==='booked'?marker+cut:cut+marker)};
 }});
 try{return (await import(target.href)).createAsrService;}finally{hook.deregister();}
}

const scenarios=['complete','silent','receipt','booked','rollback','adjust','after','unknown','unknownEmpty'];
for(const version of ['flash','standard-v2','standard-v1']){
 const flash=version==='flash';
 for(const stage of flash?[...scenarios,'cancel','legacyQueue','collision','off','invalid','missing']:version==='standard-v1'?['complete']:scenarios){
  test(version+' '+stage,async t=>{
   const root=mkdtempSync('/tmp/asr-synthetic-'),id=randomUUID(),key='asr:'+id,account='demo';
   const bytes=Buffer.from('demo'),hash=createHash('sha256').update(bytes).digest('hex');
   let db,store,credit,calls=0,recognitions=0,queries=0,last,failure;
   t.after(()=>{db?.close();rmSync(root,{recursive:true,force:true});});
   function connect(migrate){
    db=new DatabaseSync(join(root,'test.sqlite'));
    store=createCreditStore(db,{migrate,now:()=>100000});
    credit=createCredit({store,accounts:{get:()=>({id:account})},mode:()=>stage==='off'?'off':'record'});
   }
   connect(true);
   store.transfer({requestKey:'seed',actor:account,via:'system',legs:[{from:'company',to:'p:demo',micros:1000000}]});
   if(stage==='rollback')db.exec("CREATE TEMP TRIGGER reject_daily BEFORE INSERT ON daily BEGIN SELECT RAISE(ABORT,'synthetic tally failure'); END");
   if(stage==='collision')credit.asrSettle('other',{id,duration:54.8,serviceVersion:'flash'});
   function answer(){
    if(stage==='cancel')throw Object.assign(Error('abort'),{name:'AbortError'});
    if(stage==='invalid')return {status:'complete',segments:[]};
    return stage==='silent'?{status:'silent'}:{status:'complete',segments:[{text:'demo'}]};
   }
   const provider={recognize(){recognitions++;return answer();},submit(){recognitions++;},query(){queries++;return answer();}};
   const noop=async()=>{};
   const options={root,autoStart:false,probe:()=>54.8,maxAudioBytes:1024,maxDurationSeconds:7200,maxDailySeconds:72000,maxDailyJobs:10,maxActiveJobs:1,retentionSeconds:86400,
    storage:{key:id=>id,upload:noop,remove:noop,signedReadUrl:async()=>'https://synthetic.invalid/audio',assertPrivateAndReadable:noop,assertPrivateBeforeUpload:noop},
    providerKind:flash?'flash':'standard',resources:[{poolId:'p',appId:'a',quotaGroup:'g',serviceVersion:version,maxConcurrentJobs:1,provider,
     resourceId:flash?'volc.bigasr.auc_turbo':version==='standard-v2'?'volc.seedasr.auc':'volc.bigasr.auc'}],
    defaultPoolId:'p',quotaGroups:[{id:'g',maxConcurrentJobs:1}],routes:{subtitles:version,screenplay:version},
    asrRate:v=>credit.asrRate(v),readAsrCharge:k=>store.asrUncorrected(k),
    onSettled:stage==='missing'?undefined:(a,j)=>{
     calls++;last=j;
     if(stage==='unknownEmpty')return;
     try{const result=credit.asrSettle(a,j);if(stage==='after')throw Error('post-write');if(stage!=='unknown')return result;}
     catch(e){failure=e;throw e;}
    }};
   let service=(await factory(stage,flash))(options);
   const submit=()=>service.submit(account,id,hash,'zh',Readable.from(bytes),undefined,version);
   await service.ready();await Promise.all([submit(),submit()]);
   const file=join(root,'jobs',readdirSync(join(root,'jobs')).find(n=>n.endsWith('.json')));
   const receipt=()=>JSON.parse(readFileSync(file,'utf8'));
   assert.equal(receipt().flashSettlement,flash?1:undefined);
   if(stage==='legacyQueue'){
    await service.close();const old=receipt();delete old.flashSettlement;writeFileSync(file,JSON.stringify(old));
    service=createAsrService(options);await service.ready();
   }
   await service.start();
   if(['receipt','booked'].includes(stage))await assert.rejects(service.idle(),/test interruption/);
   else{await service.idle();await service.close();}
   if(stage==='rollback')assert.match(failure?.message,/synthetic tally failure/);
   if(stage==='after')assert.match(failure?.message,/post-write/);
   const booked=!['receipt','rollback','unknownEmpty','cancel','legacyQueue','collision','off','invalid','missing'].includes(stage);
   const amount=flash?68500:version==='standard-v2'?12178:35012;
   const expectedCalls=Number(!['receipt','cancel','legacyQueue','off','invalid','missing'].includes(stage));
   assert.equal(calls,expectedCalls);
   if(stage==='complete')credit.asrSettle(account,last);
   if(stage==='adjust'){
    const input={chargeKey:key,correctionId:'reverse',micros:-amount,reason:'test'};
    assert.equal(store.correct(input),-amount);assert.equal(store.correct(input),0);
   }
   const snapshot=readFileSync(file,'utf8');
   for(let i=0;i<2;i++){
    db.close();connect(false);
    const before=db.prepare('SELECT total_changes() AS n').get().n;
    service=createAsrService(options);await service.ready();await service.start();await service.idle();
    const answers=await Promise.all([submit(),service.get(account,id),service.get(account,id)]);
    for(const job of answers){
     assert.equal(job.status,['cancel','invalid'].includes(stage)?'uncertain':stage==='silent'?'silent':'complete');
     // Standard and unmarked legacy receipts retain the original status-based display.
     const state=!flash||stage==='legacyQueue'||booked&&stage!=='adjust'?'charged':'quoted';
     assert.equal(job.cost?.state,stage==='off'?undefined:state);
    }
    await service.close();
    assert.deepEqual([recognitions,queries,calls],[1,Number(!flash),expectedCalls]);
    assert.equal(readFileSync(file,'utf8'),snapshot);
    assert.equal(db.prepare('SELECT total_changes() AS n').get().n,before);
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok');
    assert.equal(store.charges({account}).length,Number(booked));
    if(stage==='collision')assert.equal(store.charge(key).account,'other');
    if(booked)assert.equal(store.charge(key).micros,amount);
    const net=booked&&stage!=='adjust'?amount:0;
    const wallet=store.wallet('p:demo');
    assert.deepEqual([wallet.spent,wallet.available,wallet.held],[net,1000000-net,0]);
    assert.deepEqual(store.spending({account}).byKind,booked?[{kind:'asr',calls:1,micros:net}]:[]);
    assert.equal(db.prepare("SELECT coalesce(sum(micros),0) AS n FROM charge_days WHERE account='demo'").get().n,booked?amount:0);
   }
  });
 }
}
