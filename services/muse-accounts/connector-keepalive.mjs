/** Connector keepalive: one pass over the saved 消耗 (nexus) and 剧壳 (drama-shell) tokens. `muse-connector-keepalive.timer`
 * ([deploy/gateway/connector-keepalive](../../deploy/gateway/connector-keepalive/)) runs it every 15 minutes as `muse-gateway`,
 * from the directory the gateway unit runs in, so it always uses the live release's connector store and upstream calls.
 * - 消耗: one `getInfo` per ready token. RuoYi renews a login that is used inside its last 20 minutes, so a token used every
 *   15 minutes stays signed in.
 * - 剧壳: the login is a JWT with a fixed expiry and 剧壳 has no refresh call; the owner enters a new token when it lapses
 *   (2026-12-04). A token whose own expiry ({@link tokenExpiry}) lies ahead is not sent; one whose expiry has passed or is
 *   unknown is tested once.
 * A 401 marks exactly the tested token expired (revision check), so the console and the morning report show it after the next
 * run. Tokens are sent only to an https base or one that `MUSE_CONNECTOR_PLAINTEXT_ALLOWED` names. Nothing else is written,
 * no call is recorded in `calls.sqlite`, and nothing warns before an expiry: each result is one journal line with the first
 * 6 characters of the account id, never a token.
 */
import {dirname,resolve} from 'node:path';
import {realpathSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {ConnectorUpstreamError,createConnectorUpstreams} from './connector-upstreams.mjs';
import {openConnectorStore,tokenExpiry} from './connector-store.mjs';
import {resolveConnectorOptions} from './connectors-http.mjs';

/** The reason saved with a token the keepalive found refused; the job name follows the gateway's own reason, as other jobs do. */
export const KEEPALIVE_EXPIRED_REASON='对方说 token 无效或已过期（连接器保活）';
const HOUR=3_600_000;
const hours=ms=>Math.round(ms/HOUR*10)/10;

/** Test each ready 消耗 token, and each ready 剧壳 token whose expiry has passed or is unknown, once.
 * @param {object} options `store` from openConnectorStore (configured), `upstreams` from createConnectorUpstreams,
 *  `secure(connector)` telling whether a token may be sent to that connector's base, optional `now` and `log(entry)`.
 * @returns {Promise<{ok:number,valid:number,expired:number,failed:number,skipped:number}>} How many tokens had each result.
 */
export async function keepConnectorsAlive({store,upstreams,secure,now=Date.now,log=()=>{}}){
 const counts={ok:0,valid:0,expired:0,failed:0,skipped:0};
 const report=entry=>{counts[entry.result]++;log(entry);};
 const tests={nexus:token=>upstreams.nexus.test(token),'drama-shell':token=>upstreams.shell.test(token)};
 for(const connector of ['nexus','drama-shell']){
  for(const {account_id:account,state} of store.holders(connector)){
   const who={connector,account:account.slice(0,6)};
   if(state!=='ready'){report({...who,result:'skipped',state});continue;}
   if(!secure(connector)){report({...who,result:'skipped',why:'plaintext'});continue;}
   let credential;
   try{credential=store.credential(account,connector);}
   catch(error){
    void error;// A token sealed under another key cannot be read: it is reported and never sent.
    report({...who,result:'failed',why:'unreadable'});continue;
   }
   if(!credential){report({...who,result:'skipped',state:'none'});continue;}
   let expiry=null;
   if(connector==='drama-shell'){
    expiry=tokenExpiry(credential.token);
    const at=now();
    if(expiry!==null&&at<expiry){report({...who,result:'valid',hoursLeft:hours(expiry-at)});continue;}
   }
   const extra=connector==='drama-shell'?{expiry:expiry===null?'unknown':'passed'}:{};
   const started=now();
   try{await tests[connector](credential.token);report({...who,result:'ok',ms:now()-started,...extra});}
   catch(error){
    const ms=now()-started;
    if(!(error instanceof ConnectorUpstreamError&&error.kind==='unauthorized')){
     report({...who,result:'failed',status:error instanceof ConnectorUpstreamError?error.status:null,ms,...extra});continue;
    }
    const marked=store.setStateIfRevision(account,connector,credential.revision,'expired',KEEPALIVE_EXPIRED_REASON);
    report({...who,result:'expired',marked,ms,...extra});
   }
  }
 }
 return counts;
}

/** Run one pass from the environment, as `muse-connector-keepalive.service` does. Reads the gateway's connector settings through
 * resolveConnectorOptions (`MUSE_CONNECTORS_DIR` or `MUSE_ACCOUNTS_FILE`, `MUSE_CONNECTOR_KEY_FILE`, `MUSE_NEXUS_BASE`,
 * `MUSE_DRAMA_SHELL_BASE`, `MUSE_CONNECTOR_PLAINTEXT_ALLOWED`, `MUSE_CONNECTOR_TIMEOUT_MS`) and writes one
 * `[connector-keepalive] <JSON>` line per token and one summary line to standard output.
 * @param {object} [env] Process environment.
 * @param {object} [options] Optional `fetch` for the upstream calls and `log(line)` (default `console.log`).
 * @returns {Promise<number>} 0 when no call failed, 1 when a call failed or a token could not be read, 2 when the settings are
 *  invalid or the connector store is not configured.
 */
export async function main(env=process.env,{fetch,log=line=>console.log(line)}={}){
 const write=entry=>log('[connector-keepalive] '+JSON.stringify(entry));
 let options;
 try{options=resolveConnectorOptions(env,dirname(resolve(env.MUSE_ACCOUNTS_FILE||'/var/lib/muse/accounts.json')));}
 catch(error){write({result:'bad-settings',why:String(error?.message??error).slice(0,200)});return 2;}
 const store=await openConnectorStore({dir:options.dir,keyFile:options.keyFile});
 if(!store.configured){write({result:'not-configured',why:store.reason});return 2;}
 const bases={nexus:options.nexusBase,'drama-shell':options.shellBase};
 const secure=connector=>bases[connector].startsWith('https://')||options.plaintextAllowed.includes(connector);
 const upstreams=createConnectorUpstreams({bases,timeoutMs:options.timeoutMs,...fetch?{fetch}:{}});
 try{
  const counts=await keepConnectorsAlive({store,upstreams,secure,log:write});
  write({result:'summary',...counts});
  return counts.failed?1:0;
 }finally{await store.close();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href){
 main().then(code=>{process.exitCode=code;},error=>{
  console.log('[connector-keepalive] '+JSON.stringify({result:'crashed',why:String(error?.message??error).slice(0,200)}));
  process.exitCode=1;
 });
}
