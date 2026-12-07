/**
 * Concurrent ledger writes on a copy of the live ledger, for `r52g.py stage-check` and for comparing gateway releases. The
 * gateway role opens the copy the way the gateway does (`{migrate:true}`) and holds and settles chat charges as fast as it
 * can; a second process scans the copy the way the registration-credit worker does (the module's default open, one idempotent
 * company grant through `transfer`, close) and, in `lock` mode, also holds the write lock 250 ms at a time. Afterwards the
 * gateway role times one department re-stamp of every account, labelled from each account's newest charge before `cut`, when the
 * module has `restamp`. Prints one JSON line. Writes only the copy.
 * usage: node lock-drill.mjs <credit-store.mjs> <ledger copy> <seconds> <worker|lock> [cut epoch ms]
 */
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath,pathToFileURL} from 'node:url';

const [storeFile,ledger,seconds,mode,cutArg,role]=process.argv.slice(2);
if(!storeFile||!ledger||!/^\d+$/.test(seconds??'')||!['worker','lock'].includes(mode))throw Error('usage: node lock-drill.mjs <credit-store.mjs> <ledger copy> <seconds> <worker|lock> [cut epoch ms]');
const {openCreditStore}=await import(pathToFileURL(storeFile).href);
const until=Date.now()+Number(seconds)*1000,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const tally=(errors,error)=>{const name=[error?.code,error?.errcode,error?.errstr??error?.message].filter(value=>value!==undefined).join(' ').slice(0,120);errors[name]=(errors[name]??0)+1;};

if(role==='holder'){
 let scans=0,locks=0;const errors={},db=new DatabaseSync(ledger);db.exec('PRAGMA busy_timeout=5000');
 while(Date.now()<until){
  try{
   const store=await openCreditStore(ledger);
   try{store.transfer({requestKey:`registration-drill:${process.pid}`,legs:[{from:'company',to:'p:lock-drill',micros:10_000}],actor:'system',via:'system',reason:'lock-drill'});scans++;}
   finally{store.close();}
  }catch(error){tally(errors,error);}
  if(mode==='lock'){
   let open=false;
   try{db.exec('BEGIN IMMEDIATE');open=true;db.exec('UPDATE charges SET basis=basis WHERE basis IS NULL');const end=Date.now()+250;while(Date.now()<end);db.exec('COMMIT');open=false;locks++;}
   catch(error){tally(errors,error);if(open)db.exec('ROLLBACK');}
  }
  await sleep(200);
 }
 db.close();process.send({scans,locks,errors});
}else{
 let started=Date.now();
 const store=await openCreditStore(ledger,{migrate:true});
 const gatewayOpenMs=Date.now()-started,account=(store.wallets('p:')[0]?.id??'p:lock-drill').slice(2);
 const holder=fork(fileURLToPath(import.meta.url),[storeFile,ledger,seconds,mode,cutArg??'','holder']),report=once(holder,'message');
 let ops=0,failures=0,maxOpMs=0,index=0;const errors={};
 while(Date.now()<until){
  const key=`chat:lock-drill-${process.pid}-${index++}`,at=Date.now();
  try{if(!store.hold({key,account,kind:'chat',micros:1000}).ok)throw Error('hold refused');store.settle({key,micros:700});ops++;}
  catch(error){failures++;tally(errors,error);}
  maxOpMs=Math.max(maxOpMs,Date.now()-at);
  await new Promise(resolve=>setImmediate(resolve));
 }
 const [holderResult]=await report;
 let restamp=null;
 if(typeof store.restamp==='function'){
  const read=new DatabaseSync(ledger,{readOnly:true}),cut=Number(cutArg)||Date.now();
  const departments=new Map(read.prepare('SELECT account,dept_id,max(created_at) FROM charges WHERE created_at<? GROUP BY account').all(cut).map(row=>[row.account,row.dept_id]));
  read.close();started=Date.now();
  const changed=store.restamp({rule:'lock-drill-'+Date.now(),departments});
  restamp={accounts:departments.size,changed,ms:Date.now()-started};
 }
 store.close();
 console.log(JSON.stringify({mode,seconds:Number(seconds),gatewayOpenMs,ops,failures,errors,maxOpMs,holder:holderResult,restamp}));
}
