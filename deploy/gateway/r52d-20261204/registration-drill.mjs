/**
 * The live registration-credit worker's scan against a staging gateway, for `r52d.py stage`: `runRegistrationCreditScan` from the
 * worker's release, once per the config's `reconcileMs`, with a source resolver that names the staging gateway's files. The
 * worker's own resolver finds its gateway through systemd and reads the gateway's environment, which must also name a Feishu
 * login file that the staging gateway does not have; this resolver checks the staging `store.mjs` against the worker's trusted
 * digests as that resolver does. Prints the worker's scan line per scan. The first failed scan exits 1, as in the worker,
 * reporting only the error's code fields, because messages from the account and config parsers can contain private input.
 * usage: node registration-drill.mjs <worker.mjs> <config.json> <gateway source dir> <accounts.json> <ledger> <gateway pid>
 */
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const [workerFile,configFile,source,accountFile,ledgerFile,pid]=process.argv.slice(2);
if(!workerFile||!configFile||!source||!accountFile||!ledgerFile||!/^[1-9][0-9]*$/.test(pid??''))
 throw Error('usage: node registration-drill.mjs <worker.mjs> <config.json> <gateway source dir> <accounts.json> <ledger> <gateway pid>');
const {runRegistrationCreditScan}=await import(pathToFileURL(workerFile).href);
const config=JSON.parse(await readFile(configFile,'utf8'));
const storeFile=join(source,'store.mjs'),storeSha256=createHash('sha256').update(await readFile(storeFile)).digest('hex');
if(!config.trustedStoreSha256?.includes(storeSha256))throw Error('the staging store.mjs is not one the worker trusts');
const resolveSource=async()=>({store:await import(pathToFileURL(storeFile).href),credit:await import(pathToFileURL(join(source,'credit-store.mjs')).href),
 accountFile,ledgerFile,gatewayPid:Number(pid),source,storeSha256});

let stopped=false;
process.once('SIGTERM',()=>{stopped=true;});
while(!stopped){
 try{
  const result=await runRegistrationCreditScan(config,{resolveSource});
  console.log('[registration-credit] '+JSON.stringify({...result,receipts:undefined,source:undefined}));
 }catch(error){
  console.error('[registration-credit] delivery_failed '+[error?.name,error?.code,error?.errcode,error?.errstr].filter(value=>value!==undefined).join(' '));
  process.exit(1);
 }
 await new Promise(resolve=>setTimeout(resolve,config.reconcileMs));
}
